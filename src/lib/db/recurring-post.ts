import { roundMoney } from "@/lib/calculator";
import { getClientId } from "@/lib/client-id";
import { getOwnerId } from "@/lib/db/owner";
import {
  applyInvestMove,
  assertInvestNotFilled,
  replaceInvestMove,
  reverseInvestMove,
} from "@/lib/db/invest-move";
import { db } from "@/lib/db/schema";
import {
  createTransaction,
  restoreTransaction,
  softDeleteTransaction,
  updateTransaction,
} from "@/lib/db/crud";
import {
  dueDate,
  isMonth,
  monthSpan,
  periodsDue,
  recurringExpenseRowsMissing,
  recurringRowExists,
  recurringTransactionId,
} from "@/lib/recurring";
import { confirmMissingRows, pullBeforeAutoWrites } from "@/lib/sync/engine";
import { withTabLock } from "@/lib/sync/tab-lock";
import type { RecurringRule, Transaction } from "@/lib/types";

function todayIso() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function nowIso() {
  return new Date().toISOString();
}

async function markRule(
  rule: RecurringRule,
  patch: Partial<Pick<RecurringRule, "last_posted" | "last_error">>,
) {
  await db.recurring_rules.update(rule.id, {
    ...patch,
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
  if (patch.last_posted !== undefined) rule.last_posted = patch.last_posted;
  if (patch.last_error !== undefined) rule.last_error = patch.last_error;
}

function cents(value: number) {
  return Math.round(value * 100);
}

function holdNote(rule: RecurringRule) {
  return rule.held_name?.trim() || rule.name;
}

function splitCharge(rule: RecurringRule) {
  if (rule.kind !== "expense") return { spent: 0, held: 0 };
  const total = cents(rule.amount);
  const held = Math.min(
    total,
    rule.held_amount != null && rule.held_amount > 0 ? cents(rule.held_amount) : 0,
  );
  return { spent: (total - held) / 100, held: held / 100 };
}

/** Without a start month a rule covers no month: saving would drop all it posted. */
function assertStartMonth(input: { startMonth: string }) {
  if (!isMonth(input.startMonth)) throw new Error("請選擇開始月份");
}

/** Months already generated for this rule, oldest first. */
function generatedPeriods(
  rule: Pick<RecurringRule, "start_month" | "end_month" | "last_posted">,
) {
  if (!rule.last_posted) return [];
  const end =
    rule.end_month && rule.end_month < rule.last_posted
      ? rule.end_month
      : rule.last_posted;
  return monthSpan(rule.start_month, end);
}

async function writeGenerated(
  rule: RecurringRule,
  input: {
    id: string;
    type: "expense" | "income" | "hold";
    amount: number;
    date: string;
    note: string;
    restoreDeleted?: boolean;
  },
) {
  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      const existing = await db.transactions.get(input.id);
      if (existing && (!existing.deleted_at || !input.restoreDeleted)) return;
      const reimbursable =
        input.type === "expense" &&
        rule.reimbursable_amount != null &&
        rule.reimbursable_amount > 0
          ? roundMoney(Math.min(rule.reimbursable_amount, input.amount))
          : null;
      const movesBank = input.type === "expense" || input.type === "income";

      const acc = await db.accounts.get(rule.account_id);
      if (!acc || acc.deleted_at || acc.book_id !== rule.book_id) {
        throw new Error("這筆固定項目的帳戶已刪除，請編輯改選帳戶");
      }

      const holdingId = movesBank ? rule.holding_id : null;
      if (holdingId) {
        const h = await db.holdings.get(holdingId);
        if (!h || h.deleted_at || h.book_id !== rule.book_id) {
          throw new Error(
            input.type === "income"
              ? "找不到要入帳的銀行存款，請編輯改選存款"
              : "找不到要扣款的銀行存款，請編輯改選存款",
          );
        }
      }

      await createTransaction(rule.book_id, {
        id: input.id,
        type: input.type,
        amount: input.amount,
        date: input.date,
        note: input.note,
        account_id: acc.id,
        category_id: rule.category_id,
        holding_id: holdingId,
        hold_status: input.type === "hold" ? "held" : null,
        reimbursable_amount: reimbursable,
        reimbursement_status: reimbursable ? "pending" : null,
      });
    },
  );
}

async function postExpense(
  rule: RecurringRule,
  period: string,
  restoreDeleted = false,
) {
  const [year, month] = period.split("-").map(Number);
  const date = dueDate(year, month, rule.day_of_month);
  const { spent, held } = splitCharge(rule);
  await db.transaction(
    "rw",
    db.recurring_rules,
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      if (spent > 0) {
        await writeGenerated(rule, {
          id: recurringTransactionId(rule.id, period),
          type: "expense",
          amount: spent,
          date,
          note: rule.name,
          restoreDeleted,
        });
      }
      if (held > 0) {
        await writeGenerated(rule, {
          id: recurringTransactionId(`${rule.id}:hold`, period),
          type: "hold",
          amount: held,
          date,
          note: holdNote(rule),
          restoreDeleted,
        });
      }
      await markRule(rule, { last_posted: period, last_error: null });
    },
  );
}

async function postIncome(rule: RecurringRule, period: string) {
  const [year, month] = period.split("-").map(Number);
  await db.transaction(
    "rw",
    db.recurring_rules,
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      await writeGenerated(rule, {
        id: recurringTransactionId(rule.id, period),
        type: "income",
        amount: rule.amount,
        date: dueDate(year, month, rule.day_of_month),
        note: rule.name,
      });
      await markRule(rule, { last_posted: period, last_error: null });
    },
  );
}

async function postInvest(rule: RecurringRule, period: string) {
  if (!rule.holding_id || !rule.target_holding_id) {
    throw new Error("定期定額要選扣款銀行，以及買進的股票或基金");
  }
  const [year, month] = period.split("-").map(Number);
  const id = recurringTransactionId(rule.id, period);
  await db.transaction(
    "rw",
    db.recurring_rules,
    db.transactions,
    db.holdings,
    // alignInvest opens a nested transaction that includes these; Dexie
    // rejects it unless this parent covers the same tables.
    db.accounts,
    db.stock_trades,
    async () => {
      const existing = await db.transactions.get(id);
      if (!existing) {
        await alignInvest(rule, id, dueDate(year, month, rule.day_of_month));
      }
      await markRule(rule, { last_posted: period, last_error: null });
    },
  );
}

/** One key per month a run would post now. */
async function dueRecurringKeys(
  bookId: string,
  today: string,
): Promise<string[]> {
  const rules = await db.recurring_rules.where("book_id").equals(bookId).toArray();
  return rules
    .filter((rule) => !rule.deleted_at)
    .flatMap((rule) =>
      periodsDue({
        startMonth: rule.start_month,
        endMonth: rule.end_month,
        dayOfMonth: rule.day_of_month,
        lastPosted: rule.last_posted,
        today,
      }).map((period) => `rule:${rule.id}:${period}`),
    );
}

/** True when this month's entries of the rule are due and marked as written. */
function markedThisMonth(rule: RecurringRule, today: string) {
  const period = today.slice(0, 7);
  const [year, month] = period.split("-").map(Number);
  return (
    rule.kind === "expense" &&
    rule.last_posted === period &&
    period >= rule.start_month &&
    (!rule.end_month || period <= rule.end_month) &&
    today >= dueDate(year, month, rule.day_of_month)
  );
}

function entriesOf(rule: RecurringRule, period: string) {
  return db.transactions.bulkGet([
    recurringTransactionId(rule.id, period),
    recurringTransactionId(`${rule.id}:hold`, period),
  ]);
}

/** Rules marked as posted this month whose entry is not here, not even as deleted. */
async function rulesWithoutEntry(bookId: string, today: string): Promise<string[]> {
  const rules = await db.recurring_rules.where("book_id").equals(bookId).toArray();
  const missing: string[] = [];
  for (const rule of rules) {
    if (rule.deleted_at || !markedThisMonth(rule, today)) continue;
    const [mainRow, holdRow] = await entriesOf(rule, today.slice(0, 7));
    if (
      recurringExpenseRowsMissing({
        amount: rule.amount,
        heldAmount: rule.held_amount,
        mainRowExists: Boolean(mainRow),
        holdRowExists: Boolean(holdRow),
      })
    ) {
      missing.push(rule.id);
    }
  }
  return missing;
}

const bookPostingChains = new Map<string, Promise<unknown>>();

async function runPostDueRecurring(
  bookId: string,
  today: string,
  /** Rules whose missing entry is confirmed: the cloud does not have it either. */
  confirmedMissing: ReadonlySet<string>,
  ruleId?: string,
): Promise<number> {
  const rules = (await db.recurring_rules.where("book_id").equals(bookId).toArray())
    .filter((row) => !row.deleted_at && (!ruleId || row.id === ruleId));
  let posted = 0;
  for (const rule of rules) {
    const periods = periodsDue({
      startMonth: rule.start_month,
      endMonth: rule.end_month,
      dayOfMonth: rule.day_of_month,
      lastPosted: rule.last_posted,
      today,
    });
    // The rule marker and its generated transaction rows sync independently.
    // Repair a missing current-month expense row if the marker already advanced.
    // Automatic runs treat tombstones as present, so a user-deleted entry stays
    // deleted; a manual retry of this rule (ruleId) may restore the current period.
    const currentPeriod = today.slice(0, 7);
    if (markedThisMonth(rule, today)) {
      const restoreDeleted = ruleId === rule.id;
      const mayWrite = confirmedMissing.has(rule.id);
      const [mainRow, holdRow] = await entriesOf(rule, currentPeriod);
      if (
        recurringExpenseRowsMissing({
          amount: rule.amount,
          heldAmount: rule.held_amount,
          mainRowExists: recurringRowExists({
            exists: Boolean(mainRow) || !mayWrite,
            deleted: Boolean(mainRow?.deleted_at),
            restoreDeleted,
          }),
          holdRowExists: recurringRowExists({
            exists: Boolean(holdRow) || !mayWrite,
            deleted: Boolean(holdRow?.deleted_at),
            restoreDeleted,
          }),
        }) &&
        !periods.includes(currentPeriod)
      ) {
        periods.push(currentPeriod);
      }
    }
    for (const period of periods) {
      const prevPosted = rule.last_posted;
      const prevError = rule.last_error;
      try {
        if (rule.kind === "invest") await postInvest(rule, period);
        else if (rule.kind === "income") await postIncome(rule, period);
        else {
          await postExpense(
            rule,
            period,
            ruleId === rule.id && period === currentPeriod,
          );
        }
        posted += 1;
      } catch (error) {
        rule.last_posted = prevPosted;
        rule.last_error = prevError;
        const message = error instanceof Error ? error.message : "固定扣款失敗";
        // Same failure as last time: leave the row alone. Rewriting it bumps
        // updated_at, marks it for upload on every sync, and wakes every live
        // query watching rules (UpcomingRecurring re-posts on that, a loop).
        if (message !== prevError) {
          await markRule(rule, { last_error: message });
        }
        break;
      }
    }
  }
  return posted;
}

/**
 * Post every due month for this book's rules. Serialized per bookId within the
 * tab and, through a Web Lock, across tabs; stops a rule on the first failure.
 * Row ids are deterministic, so a race that slips through still collapses.
 */
export function postDueRecurring(
  bookId: string,
  today = todayIso(),
  ruleId?: string,
): Promise<number> {
  const prev = bookPostingChains.get(bookId) ?? Promise.resolve();
  const run = prev
    .catch(() => undefined)
    // Every page can start a run. Refresh old local balances first, so a phone
    // that slept for days does not post rent on last week's bank balance.
    .then(async () => pullBeforeAutoWrites(await dueRecurringKeys(bookId, today)))
    .then(async () => {
      const missing = await rulesWithoutEntry(bookId, today);
      if (!missing.length) return [];
      const keys = missing.map((id) => `missing:${id}:${today.slice(0, 7)}`);
      return (await confirmMissingRows(keys, { again: Boolean(ruleId) })) ? missing : [];
    })
    .then((missing) =>
      withTabLock(`record-recurring-post:${bookId}`, () =>
        runPostDueRecurring(bookId, today, new Set(missing), ruleId),
      ),
    );
  bookPostingChains.set(bookId, run);
  // The caller handles rejection of `run`; this branch must not report it again.
  run
    .finally(() => {
      if (bookPostingChains.get(bookId) === run) {
        bookPostingChains.delete(bookId);
      }
    })
    .catch(() => undefined);
  return run;
}

export async function listRecurringRules(bookId: string): Promise<RecurringRule[]> {
  const rows = await db.recurring_rules.where("book_id").equals(bookId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "zh-Hant"));
}

export async function createRecurringRule(
  bookId: string,
  input: {
    name: string;
    kind: RecurringRule["kind"];
    amount: number;
    dayOfMonth: number;
    startMonth: string;
    endMonth: string | null;
    reimbursableAmount: number | null;
    heldAmount: number | null;
    heldName: string | null;
    accountId: string;
    categoryId: string | null;
    holdingId: string | null;
    targetHoldingId: string | null;
  },
): Promise<RecurringRule> {
  assertStartMonth(input);
  const count = await db.recurring_rules.where("book_id").equals(bookId).count();
  const rule: RecurringRule = {
    id: crypto.randomUUID(),
    user_id: getOwnerId(),
    updated_at: nowIso(),
    deleted_at: null,
    client_id: getClientId(),
    sync_status: "pending",
    book_id: bookId,
    name: input.name.trim(),
    kind: input.kind,
    amount: roundMoney(Math.abs(input.amount)),
    day_of_month: input.dayOfMonth,
    start_month: input.startMonth,
    end_month: input.endMonth,
    reimbursable_amount:
      input.kind === "expense" &&
      input.reimbursableAmount != null &&
      input.reimbursableAmount > 0
        ? roundMoney(input.reimbursableAmount)
        : null,
    held_amount:
      input.kind === "expense" &&
      input.heldAmount != null &&
      input.heldAmount > 0
        ? roundMoney(input.heldAmount)
        : null,
    held_name:
      input.kind === "expense" && input.heldName?.trim()
        ? input.heldName.trim()
        : null,
    last_posted: null,
    last_error: null,
    account_id: input.accountId,
    category_id: input.categoryId,
    holding_id: input.holdingId,
    target_holding_id: input.targetHoldingId,
    sort_order: count,
  };
  await db.recurring_rules.add(rule);
  return rule;
}

type RuleDraft = Parameters<typeof createRecurringRule>[1];

function ruleFromDraft(existing: RecurringRule, input: RuleDraft): RecurringRule {
  const held =
    input.kind === "expense" && input.heldAmount != null && input.heldAmount > 0
      ? roundMoney(input.heldAmount)
      : null;
  return {
    ...existing,
    name: input.name.trim(),
    kind: input.kind,
    amount: roundMoney(Math.abs(input.amount)),
    day_of_month: input.dayOfMonth,
    start_month: input.startMonth,
    end_month: input.endMonth,
    reimbursable_amount:
      input.kind === "expense" &&
      input.reimbursableAmount != null &&
      input.reimbursableAmount > 0
        ? roundMoney(input.reimbursableAmount)
        : null,
    held_amount: held,
    held_name:
      input.kind === "expense" && held && input.heldName?.trim()
        ? input.heldName.trim()
        : null,
    account_id: input.accountId,
    category_id: input.categoryId,
    holding_id: input.holdingId,
    target_holding_id: input.targetHoldingId,
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
    last_error: null,
  };
}

async function dropGenerated(ruleId: string, period: string) {
  const ids = [
    recurringTransactionId(ruleId, period),
    recurringTransactionId(`${ruleId}:hold`, period),
  ];
  for (const id of ids) {
    const row = await db.transactions.get(id);
    if (!row || row.deleted_at) continue;
    if (row.type === "hold" && row.hold_status === "released") continue;
    await softDeleteTransaction(id);
  }
}

/**
 * Months the old range left out had their rows deleted by dropGenerated(), and
 * posting treats a deleted row as removed on purpose. Bring those rows back
 * when the new range covers the month again, or it would stay empty for good.
 */
async function restoreReopenedPeriods(previous: RecurringRule, next: RecurringRule) {
  const thisMonth = todayIso().slice(0, 7);
  const end = next.end_month && next.end_month < thisMonth ? next.end_month : thisMonth;
  for (const period of monthSpan(next.start_month, end)) {
    const wasCovered =
      period >= previous.start_month &&
      (!previous.end_month || period <= previous.end_month);
    if (wasCovered) continue;
    const ids = [
      recurringTransactionId(next.id, period),
      recurringTransactionId(`${next.id}:hold`, period),
    ];
    const dropped = (await db.transactions.bulkGet(ids)).filter((row) => row?.deleted_at);
    for (const row of dropped) if (row) await restoreTransaction(row.id);
    if (dropped.length > 0) await alignPeriod(next, period);
  }
}

type CashRow = {
  type: "expense" | "income" | "hold";
  amount: number;
  date: string;
  note: string;
};

/** The entries a rule writes for one month (定期定額 has its own path). */
function cashRowsOf(rule: RecurringRule, period: string): { main: CashRow; hold: CashRow } | null {
  if (rule.kind === "invest") return null;
  const [year, month] = period.split("-").map(Number);
  const date = dueDate(year, month, rule.day_of_month);
  const { spent, held } = splitCharge(rule);
  return {
    main:
      rule.kind === "income"
        ? { type: "income", amount: rule.amount, date, note: rule.name }
        : { type: "expense", amount: spent, date, note: rule.name },
    hold: { type: "hold", amount: held, date, note: holdNote(rule) },
  };
}

/** The part of a generated entry that repeats what the rule says. */
async function writtenByRule(rule: RecurringRule, row: CashRow) {
  const account = await db.accounts.get(rule.account_id);
  return {
    amount: row.amount,
    date: row.date,
    note: row.note,
    account_id: rule.account_id,
    category_id: rule.category_id,
    holding_id: row.type !== "hold" && account?.type === "bank" ? rule.holding_id : null,
    reimbursable_amount:
      row.type === "expense" &&
      rule.reimbursable_amount != null &&
      rule.reimbursable_amount > 0
        ? roundMoney(Math.min(rule.reimbursable_amount, row.amount))
        : null,
  };
}

/**
 * `previous` is the rule before this edit. A value on the entry that differs
 * from what it had written was corrected by hand, so it is left alone.
 */
async function alignPeriod(rule: RecurringRule, period: string, previous?: RecurringRule) {
  const [year, month] = period.split("-").map(Number);
  const date = dueDate(year, month, rule.day_of_month);
  const mainId = recurringTransactionId(rule.id, period);
  const holdId = recurringTransactionId(`${rule.id}:hold`, period);
  const before = previous ? cashRowsOf(previous, period) : null;

  if (rule.kind === "invest") {
    await dropGeneratedHold(holdId);
    await alignInvest(rule, mainId, date);
    return;
  }

  const { main, hold } = cashRowsOf(rule, period)!;
  if (rule.kind === "income") await dropGeneratedHold(holdId);
  await alignCashRow(rule, { id: mainId, ...main }, previous, before?.main);
  if (rule.kind !== "income") {
    await alignCashRow(rule, { id: holdId, ...hold }, previous, before?.hold);
  }
}

/**
 * The bank or fund of a posted entry was deleted. Its money can no longer move,
 * and charging the bank chosen since would take it out of there once more.
 */
async function moneyIsSettled(row: Transaction): Promise<boolean> {
  const ids = [row.holding_id, row.target_holding_id].filter((id) => id != null);
  const holdings = await db.holdings.bulkGet(ids);
  return holdings.some((holding) => !holding || holding.deleted_at);
}

async function dropGeneratedHold(id: string) {
  const row = await db.transactions.get(id);
  if (!row || row.deleted_at) return;
  if (row.hold_status === "released") return;
  await softDeleteTransaction(id);
}

async function alignInvest(rule: RecurringRule, id: string, date: string) {
  if (!rule.holding_id || !rule.target_holding_id) {
    throw new Error("定期定額要選扣款銀行，以及買進的股票或基金");
  }
  await db.transaction("rw", db.transactions, db.holdings, db.accounts, db.stock_trades, async () => {
    const existing = await db.transactions.get(id);
    if (existing?.deleted_at) return;
    if (existing && (await moneyIsSettled(existing))) {
      if (existing.type === "invest") await updateTransaction(id, { date, note: rule.name });
      return;
    }
    if (existing && existing.type !== "invest") {
      await softDeleteTransaction(id);
    }
    if (
      existing &&
      existing.type === "invest" &&
      existing.holding_id &&
      existing.target_holding_id
    ) {
      if (existing.target_holding_id !== rule.target_holding_id) {
        await assertInvestNotFilled(existing);
      }
      await replaceInvestMove({
        bookId: rule.book_id,
        previous: {
          sourceId: existing.holding_id,
          targetId: existing.target_holding_id,
          amount: existing.amount,
        },
        next: {
          sourceId: rule.holding_id!,
          targetId: rule.target_holding_id!,
          amount: rule.amount,
        },
      });
    } else {
      await applyInvestMove({
        bookId: rule.book_id,
        sourceId: rule.holding_id!,
        targetId: rule.target_holding_id!,
        amount: rule.amount,
      });
    }
    const next = {
      book_id: rule.book_id,
      type: "invest" as const,
      amount: rule.amount,
      date,
      note: rule.name,
      account_id: rule.account_id,
      category_id: null,
      transfer_account_id: null,
      hold_status: null,
      release_transaction_id: null,
      reimbursable_amount: null,
      reimbursement_status: null,
      holding_id: rule.holding_id,
      tag: null,
      target_holding_id: rule.target_holding_id,
      deleted_at: null,
      updated_at: nowIso(),
      client_id: getClientId(),
      sync_status: "pending" as const,
    };
    if (existing) await db.transactions.update(id, next);
    else {
      await db.transactions.add({
        ...next,
        id,
        user_id: getOwnerId(),
      });
    }
  });
}

async function alignCashRow(
  rule: RecurringRule,
  input: CashRow & { id: string },
  previous?: RecurringRule,
  previousRow?: CashRow,
) {
  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    db.stock_trades,
    async () => {
      const existing = await db.transactions.get(input.id);
      if (existing?.deleted_at) return;
      const before =
        existing && previous && previousRow?.type === input.type
          ? await writtenByRule(previous, previousRow)
          : null;
      // Turned into another kind by hand: no longer the rule's entry.
      if (existing && before && existing.type !== input.type) return;
      if (
        existing &&
        existing.type === "hold" &&
        existing.hold_status === "released"
      ) {
        if (before && existing.note !== before.note) return;
        await updateTransaction(input.id, { note: input.note });
        if (existing.release_transaction_id) {
          await updateTransaction(existing.release_transaction_id, {
            note: `退回：${input.note}`,
          });
        }
        return;
      }
      if (input.amount <= 0) {
        if (existing) await softDeleteTransaction(input.id);
        return;
      }
      if (!existing) {
        await writeGenerated(rule, input);
        return;
      }
      const settled = await moneyIsSettled(existing);
      if (settled && existing.type !== input.type) return;
      if (
        existing.type === "invest" &&
        existing.holding_id &&
        existing.target_holding_id
      ) {
        await assertInvestNotFilled(existing);
        await reverseInvestMove({
          bookId: rule.book_id,
          sourceId: existing.holding_id,
          targetId: existing.target_holding_id,
          amount: existing.amount,
          lenient: true,
        });
      }
      const pick = <K extends "amount" | "date" | "note" | "category_id">(
        key: K,
        value: Transaction[K],
      ): Transaction[K] =>
        before && (existing[key] ?? null) !== (before[key] ?? null) ? existing[key] : value;
      const amount = settled ? existing.amount : pick("amount", input.amount);
      // The bank belongs to the account: both follow the rule, or neither does.
      const paidAsWritten =
        !settled &&
        (!before ||
          (existing.account_id === before.account_id &&
            (existing.holding_id ?? null) === (before.holding_id ?? null)));
      const limit =
        before && (existing.reimbursable_amount ?? null) !== before.reimbursable_amount
          ? existing.reimbursable_amount
          : rule.reimbursable_amount;
      const reimbursable =
        input.type === "expense" && limit != null && limit > 0
          ? roundMoney(Math.min(limit, amount))
          : null;
      await updateTransaction(input.id, {
        type: input.type,
        amount,
        date: pick("date", input.date),
        note: pick("note", input.note),
        account_id: paidAsWritten ? rule.account_id : existing.account_id,
        category_id: pick("category_id", rule.category_id),
        holding_id:
          input.type === "hold"
            ? null
            : paidAsWritten
              ? rule.holding_id
              : existing.holding_id,
        hold_status: input.type === "hold" ? "held" : null,
        reimbursable_amount: reimbursable,
        reimbursement_status: reimbursable
          ? existing.reimbursement_status === "received"
            ? "received"
            : "pending"
          : null,
      });
    },
  );
}

/** Save changes onto an existing rule and refresh rows it already posted. */
export async function updateRecurringRule(
  id: string,
  input: RuleDraft,
): Promise<RecurringRule> {
  assertStartMonth(input);
  return db.transaction(
    "rw",
    db.recurring_rules,
    db.transactions,
    db.holdings,
    db.accounts,
    db.stock_trades,
    async () => {
      const existing = await db.recurring_rules.get(id);
      if (!existing || existing.deleted_at) {
        throw new Error("找不到這筆固定扣款");
      }
      const next = ruleFromDraft(existing, input);
      const oldPeriods = generatedPeriods(existing);
      const newPeriods = generatedPeriods(next);
      const keeping = new Set(newPeriods);
      for (const period of oldPeriods) {
        if (!keeping.has(period)) await dropGenerated(existing.id, period);
      }
      await restoreReopenedPeriods(existing, next);
      for (const period of newPeriods) {
        await alignPeriod(next, period, existing);
      }
      next.last_posted = newPeriods.at(-1) ?? null;
      await db.recurring_rules.update(id, {
        name: next.name,
        kind: next.kind,
        amount: next.amount,
        day_of_month: next.day_of_month,
        start_month: next.start_month,
        end_month: next.end_month,
        reimbursable_amount: next.reimbursable_amount,
        held_amount: next.held_amount,
        held_name: next.held_name,
        account_id: next.account_id,
        category_id: next.category_id,
        holding_id: next.holding_id,
        target_holding_id: next.target_holding_id,
        last_posted: next.last_posted,
        last_error: null,
        updated_at: next.updated_at,
        client_id: next.client_id,
        sync_status: "pending",
      });
      return next;
    },
  );
}

export async function softDeleteRecurringRule(id: string): Promise<void> {
  const existing = await db.recurring_rules.get(id);
  if (!existing || existing.deleted_at) return;
  await db.recurring_rules.update(id, {
    deleted_at: nowIso(),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}
