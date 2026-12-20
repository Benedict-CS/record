import { isBorrowedPending } from "./borrowed";
import { roundMoney } from "./calculator";
import {
  CREDIT_CARD_CYCLE,
  monthlyTaiwanBusinessDay,
  toTaiwanDateKey,
} from "./taiwan-business-day";
import type { Account, AccountBalance, Transaction } from "./types";

type CreditAccountLike = Pick<
  Account,
  "id" | "type" | "opening_balance" | "deleted_at"
> &
  Partial<Pick<Account, "card_unbilled_amount" | "card_unbilled_as_of">>;

type CreditTxLike = Pick<
  Transaction,
  | "type"
  | "amount"
  | "account_id"
  | "transfer_account_id"
  | "deleted_at"
  | "borrowed_from"
  | "borrowed_settled"
> &
  Partial<Pick<Transaction, "date">>;

/**
 * Credit card debt model (statement aware).
 *
 * The card balance is split at the most recent statement closing date
 * (CREDIT_CARD_CYCLE.statementDay, closing day inclusive):
 *
 * - "closed" side: opening_balance (the manual 待繳 anchor), every charge /
 *   refund dated on or before the closing date, and every payment into the
 *   card dated on or before asOf (a payment always settles the oldest debt
 *   first). A payment dated after asOf is scheduled, not paid yet: it is left
 *   out until its date arrives.
 * - "open" side: charges / refunds dated after the closing date. These are
 *   next statement's spending (下期累積), not money the bank is asking for yet.
 *
 * Overpayment on the closed side carries into the open side; net refunds on
 * the open side reduce the closed statement. So
 * `unpaidDebt + nextCycleAccrued === totalDebt === max(0, -balance)`.
 */
export interface CreditCardAccountDebt<
  TAccount extends CreditAccountLike = Account,
> {
  account: TAccount;
  /** Signed card balance, all rows (negative = owed). */
  balance: number;
  /** 待繳: closed statement amount not yet paid. Pay this by the due date. */
  unpaidDebt: number;
  /** 下期累積: spending after the last closing date, billed next statement. */
  nextCycleAccrued: number;
  /** Everything owed on this card = unpaidDebt + nextCycleAccrued. */
  totalDebt: number;
}

export interface CreditCardDebtSummary<
  TAccount extends CreditAccountLike = Account,
> {
  /** 待繳卡費: closed statements not yet paid, summed across live cards. */
  totalUnpaidDebt: number;
  /** 下期累積: post-closing spending not yet on a statement. */
  nextCycleAccrued: number;
  /** All card debt = totalUnpaidDebt + nextCycleAccrued (old totalUnpaidDebt). */
  totalDebt: number;
  /**
   * Cash to hold back for cards when computing 可用 (available) balance.
   * Only the closed statement still owed (= totalUnpaidDebt) is held back.
   * Next cycle's spending is paid from a later paycheck, so it is reserved
   * only once its statement closes and becomes 待繳.
   */
  reservedForCards: number;
  /** Most recent closing date on or before asOf (null when summary is undated). */
  statementDate: string | null;
  /** Due date (Taiwan business day) for the statement closed on statementDate. */
  dueDate: string | null;
  /** Next closing date; nextCycleAccrued becomes 待繳 on this day. */
  nextStatementDate: string | null;
  accounts: CreditCardAccountDebt<TAccount>[];
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function shiftMonth(year: number, month: number, delta: number) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** Most recent statement closing date on or before `asOf` (YYYY-MM-DD). */
export function lastStatementDate(
  asOf: string,
  statementDay: number = CREDIT_CARD_CYCLE.statementDay,
): string {
  const [year, month, day] = asOf.split("-").map(Number);
  // A day-31 cycle closes on the 30th in a 30-day month (and the 28th/29th in
  // February), so compare against this month's clamped closing day.
  const closesThisMonth = Math.min(statementDay, new Date(year, month, 0).getDate());
  const target = day >= closesThisMonth ? { year, month } : shiftMonth(year, month, -1);
  const lastDay = new Date(target.year, target.month, 0).getDate();
  return toTaiwanDateKey(target.year, target.month, Math.min(statementDay, lastDay));
}

/** The closing date after the one that is current at `asOf`. */
export function nextStatementDate(
  asOf: string,
  statementDay: number = CREDIT_CARD_CYCLE.statementDay,
): string {
  const [year, month] = lastStatementDate(asOf, statementDay).split("-").map(Number);
  const next = shiftMonth(year, month, 1);
  const lastDay = new Date(next.year, next.month, 0).getDate();
  return toTaiwanDateKey(next.year, next.month, Math.min(statementDay, lastDay));
}

/** Payment due date (holiday-shifted) for a statement that closed on `statementDate`. */
export function statementDueDate(statementDate: string): string {
  const [year, month] = statementDate.split("-").map(Number);
  const due =
    CREDIT_CARD_CYCLE.dueDay > CREDIT_CARD_CYCLE.statementDay
      ? { year, month }
      : shiftMonth(year, month, 1);
  return monthlyTaiwanBusinessDay(due.year, due.month, CREDIT_CARD_CYCLE.dueDay);
}

/** Signed delta of one row on one card, and whether it is a card payment. */
function cardDelta(
  tx: CreditTxLike,
  accountId: string,
): { delta: number; payment: boolean } {
  if (tx.type === "income" && tx.account_id === accountId) {
    return { delta: tx.amount, payment: false };
  }
  if ((tx.type === "expense" || tx.type === "hold") && tx.account_id === accountId) {
    return { delta: -tx.amount, payment: false };
  }
  if (tx.type === "transfer") {
    let delta = 0;
    if (tx.account_id === accountId) delta -= tx.amount;
    if (tx.transfer_account_id === accountId) delta += tx.amount;
    // Money moved into the card is a payment; money moved out (cash advance)
    // behaves like a charge.
    return { delta, payment: tx.transfer_account_id === accountId && delta > 0 };
  }
  return { delta: 0, payment: false };
}

interface CardSides {
  /** opening + closed-side rows (negative = owed). */
  closed: number;
  /** open-cycle rows only. */
  open: number;
}

function cardSides(
  accountId: string,
  transactions: readonly CreditTxLike[],
  closingDate: string | null,
  asOf: string | null = null,
): CardSides {
  let closed = 0;
  let open = 0;
  for (const tx of transactions) {
    if (tx.deleted_at) continue;
    if (isBorrowedPending(tx)) continue;
    const { delta, payment } = cardDelta(tx, accountId);
    if (delta === 0) continue;
    // A payment dated after asOf has not happened yet: do not count it as paid.
    if (payment && asOf !== null && !!tx.date && tx.date > asOf) continue;
    const afterClosing =
      closingDate !== null && !payment && !!tx.date && tx.date > closingDate;
    if (afterClosing) open = roundMoney(open + delta);
    else closed = roundMoney(closed + delta);
  }
  return { closed, open };
}

/** A virtual card charge: `amount` dated `asOf`. */
export interface ManualUnbilled {
  amount: number;
  asOf: string;
}

/** The stored bank 未出帳 total and the day it was read. */
export function manualUnbilledOf(
  account: Partial<Pick<Account, "card_unbilled_amount" | "card_unbilled_as_of">>,
): ManualUnbilled | null {
  const amount = roundMoney(Number(account.card_unbilled_amount ?? 0));
  const asOf = account.card_unbilled_as_of ?? null;
  return amount > 0 && asOf ? { amount, asOf } : null;
}

function dayAfter(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The bank's 未出帳 total becomes one virtual charge for the part not already
 * recorded on the card. Recomputed every time, so a charge back-entered
 * later (dated within that cycle up to the read day) is not counted twice.
 * Read on the closing day itself, it belongs to the next statement.
 */
export function manualUnbilledCharge(
  accountId: string,
  stored: ManualUnbilled | null,
  transactions: readonly CreditTxLike[],
): ManualUnbilled | null {
  if (!stored) return null;
  const closing = lastStatementDate(stored.asOf);
  let recorded = 0;
  for (const tx of transactions) {
    if (tx.deleted_at || isBorrowedPending(tx)) continue;
    if (!tx.date || tx.date <= closing || tx.date > stored.asOf) continue;
    const { delta, payment } = cardDelta(tx, accountId);
    if (payment || delta === 0) continue;
    recorded = roundMoney(recorded + delta);
  }
  const amount = roundMoney(Math.max(0, stored.amount + recorded));
  if (amount <= 0) return null;
  return { amount, asOf: stored.asOf > closing ? stored.asOf : dayAfter(closing) };
}

function withManualUnbilled(
  accountId: string,
  transactions: readonly CreditTxLike[],
  unbilled: ManualUnbilled | null,
): readonly CreditTxLike[] {
  if (!unbilled) return transactions;
  return [
    ...transactions,
    {
      type: "expense",
      amount: unbilled.amount,
      account_id: accountId,
      transfer_account_id: null,
      deleted_at: null,
      borrowed_from: null,
      borrowed_settled: null,
      date: unbilled.asOf,
    },
  ];
}

/** 下期累積 from recorded card rows only (no manual 未出帳). */
export function recordedNextCycleDebt(
  creditAccountId: string,
  transactions: readonly CreditTxLike[],
  asOf: string,
): number {
  const sides = cardSides(creditAccountId, transactions, lastStatementDate(asOf), asOf);
  return Math.max(0, roundMoney(-sides.open));
}

function splitDebt(closedBalance: number, openBalance: number) {
  let closed = closedBalance;
  let open = openBalance;
  if (closed > 0) {
    open = roundMoney(open + closed);
    closed = 0;
  }
  if (open > 0) {
    closed = roundMoney(closed + open);
    open = 0;
  }
  return {
    unpaidDebt: normalizeZero(Math.max(0, roundMoney(-closed))),
    nextCycleAccrued: normalizeZero(Math.max(0, roundMoney(-open))),
  };
}

function summarize<TAccount extends CreditAccountLike>(
  accounts: CreditCardAccountDebt<TAccount>[],
  statementDate: string | null,
): CreditCardDebtSummary<TAccount> {
  const sum = (pick: (item: CreditCardAccountDebt<TAccount>) => number) =>
    normalizeZero(roundMoney(accounts.reduce((total, item) => total + pick(item), 0)));
  const totalDebt = sum((item) => item.totalDebt);
  return {
    totalUnpaidDebt: sum((item) => item.unpaidDebt),
    nextCycleAccrued: sum((item) => item.nextCycleAccrued),
    totalDebt,
    reservedForCards: sum((item) => item.unpaidDebt),
    statementDate,
    dueDate: statementDate ? statementDueDate(statementDate) : null,
    nextStatementDate: statementDate
      ? nextStatementDate(statementDate)
      : null,
    accounts,
  };
}

/**
 * Undated fallback from plain balances: no cycle split is possible, so all
 * debt is reported as 待繳. Prefer creditCardDebtSummary(…, asOf).
 */
export function creditCardDebtSummaryFromBalances<
  TAccount extends CreditAccountLike = Account,
>(
  balances: readonly { account: TAccount; balance: number }[],
): CreditCardDebtSummary<TAccount> {
  const accounts = balances
    .filter((item) => !item.account.deleted_at && item.account.type === "credit")
    .map((item) => {
      const balance = normalizeZero(roundMoney(item.balance));
      const unpaidDebt = normalizeZero(Math.max(0, roundMoney(-balance)));
      return {
        account: item.account,
        balance,
        unpaidDebt,
        nextCycleAccrued: 0,
        totalDebt: unpaidDebt,
      };
    });
  return summarize(accounts, null);
}

/**
 * Per-card debt split into 待繳 (closed statement, unpaid) and 下期累積
 * (spending after the last closing date). `asOf` is today's YYYY-MM-DD;
 * omit it to treat every row as closed (legacy, undated behaviour).
 */
export function creditCardDebtSummary<
  TAccount extends CreditAccountLike = Account,
>(
  accounts: readonly TAccount[],
  transactions: readonly CreditTxLike[],
  asOf?: string,
): CreditCardDebtSummary<TAccount> {
  const closingDate = asOf ? lastStatementDate(asOf) : null;
  const rows = accounts
    .filter((account) => !account.deleted_at && account.type === "credit")
    .map((account) => {
      const rows = withManualUnbilled(
        account.id,
        transactions,
        manualUnbilledCharge(account.id, manualUnbilledOf(account), transactions),
      );
      const sides = cardSides(account.id, rows, closingDate, asOf ?? null);
      const closed = roundMoney((account.opening_balance ?? 0) + sides.closed);
      const balance = normalizeZero(roundMoney(closed + sides.open));
      const { unpaidDebt, nextCycleAccrued } = splitDebt(closed, sides.open);
      return {
        account,
        balance,
        unpaidDebt,
        nextCycleAccrued,
        totalDebt: normalizeZero(roundMoney(unpaidDebt + nextCycleAccrued)),
      };
    });
  return summarize(rows, closingDate);
}

/**
 * opening_balance that makes the card's 待繳 (closed, unpaid statement)
 * equal `targetDebt`, without touching bank holdings or adding fake rows.
 * With `asOf`, spending after the last closing date stays as 下期累積;
 * without it every row counts as closed (legacy behaviour).
 */
export function openingBalanceForTargetDebt(
  creditAccountId: string,
  targetDebt: number,
  transactions: readonly CreditTxLike[],
  asOf?: string,
  unbilled: ManualUnbilled | null = null,
): number {
  const safeDebt = Math.max(0, roundMoney(targetDebt));
  const closingDate = asOf ? lastStatementDate(asOf) : null;
  const rows = withManualUnbilled(creditAccountId, transactions, unbilled);
  const sides = cardSides(creditAccountId, rows, closingDate, asOf ?? null);
  // Net refunds after closing would spill into the closed side; pre-offset them.
  const spill = sides.open > 0 ? sides.open : 0;
  return normalizeZero(roundMoney(-safeDebt - sides.closed - spill));
}

export function isCreditCardPayment(
  tx: Pick<Transaction, "type" | "transfer_account_id">,
  accounts: readonly Pick<Account, "id" | "type">[],
): boolean {
  if (tx.type !== "transfer" || !tx.transfer_account_id) return false;
  return accounts.some(
    (account) =>
      account.id === tx.transfer_account_id && account.type === "credit",
  );
}

export type CreditCardBalanceRow = AccountBalance;
