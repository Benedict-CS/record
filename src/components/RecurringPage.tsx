"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { FormSheet } from "@/components/FormSheet";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { ListSkeleton } from "@/components/Skeleton";
import { useToast } from "@/components/ToastProvider";
import {
  createRecurringRule,
  listRecurringRules,
  postDueRecurring,
  softDeleteRecurringRule,
  updateRecurringRule,
} from "@/lib/db/recurring-post";
import { db } from "@/lib/db/schema";
import { formatMoney, formatMonthDay, todayLocal } from "@/lib/format";
import {
  isMonth,
  MAX_SCHEDULED_MONTHS,
  monthsToCatchUp,
  nextUpcomingCharge,
  scheduledMonthCount,
  upcomingChargeLabel,
} from "@/lib/recurring";
import { parseAmountText } from "@/lib/parse-amount";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import {
  preferredStoredId,
  rememberAccount,
  rememberHolding,
  useRememberedAccount,
  useRememberedHolding,
} from "@/lib/last-account";
import {
  useAccounts,
  useCategories,
  useHoldings,
} from "@/lib/hooks/useLedgerData";
import { liveQuery } from "dexie";
import { runSync } from "@/lib/sync/engine";
import type { RecurringRule } from "@/lib/types";

function NextDueLine({ rule }: { rule: RecurringRule }) {
  const next = nextUpcomingCharge({
    startMonth: rule.start_month,
    endMonth: rule.end_month,
    dayOfMonth: rule.day_of_month,
    lastPosted: rule.last_posted,
    today: todayLocal(),
  });
  if (!next) return null;
  return (
    <p className="mt-1 text-xs tabular-nums text-[var(--ink)]">
      下次 {formatMonthDay(next.date)} · {upcomingChargeLabel(next.daysUntil)}
    </p>
  );
}

/** "2026-12" → "2026 年 12 月", kept on one line; anything else passes through unchanged. */
function formatMonth(value: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match ? `${match[1]}\u00a0年\u00a0${Number(match[2])}\u00a0月` : value;
}

/** Due now and not yet posted for the current period. */
function isCatchUpDue(rule: RecurringRule): boolean {
  const next = nextUpcomingCharge({
    startMonth: rule.start_month,
    endMonth: rule.end_month,
    dayOfMonth: rule.day_of_month,
    lastPosted: rule.last_posted,
    today: todayLocal(),
  });
  return next != null && next.daysUntil <= 0;
}

function useRules(bookId: string | null) {
  const [rules, setRules] = useState<RecurringRule[] | null>(null);
  useEffect(() => {
    if (!bookId) return;
    const sub = liveQuery(() => listRecurringRules(bookId)).subscribe({
      next: (rows) => setRules(rows),
      error: () => setRules([]),
    });
    return () => sub.unsubscribe();
  }, [bookId]);
  return rules;
}

export function RecurringPage({
  initialDay,
}: {
  /** Prefill the day of month for new rules. */
  initialDay?: number;
} = {}) {
  const { book, bookId } = useBook();
  const accounts = useAccounts();
  const expenseCategories = useCategories("expense");
  const incomeCategories = useCategories("income");
  const holdings = useHoldings();
  const rules = useRules(bookId);
  const confirm = useConfirm();
  const { show } = useToast();
  const currency = book?.currency;
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const [name, setName] = useState("");
  const [kind, setKind] = useState<RecurringRule["kind"]>("expense");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(
    String(
      initialDay != null && initialDay >= 1 && initialDay <= 31
        ? initialDay
        : now.getDate(),
    ),
  );
  const [startMonth, setStartMonth] = useState(defaultMonth);
  const [endMonth, setEndMonth] = useState("");
  const [reimbursableOn, setReimbursableOn] = useState(false);
  const [reimbursableAmount, setReimbursableAmount] = useState("");
  const [holdOn, setHoldOn] = useState(false);
  const [holdAmount, setHoldAmount] = useState("");
  const [holdName, setHoldName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [holdingId, setHoldingId] = useState("");
  const [holdingTouched, setHoldingTouched] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [postingRuleId, setPostingRuleId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prevBookId, setPrevBookId] = useState(bookId);

  if (prevBookId !== bookId) {
    setPrevBookId(bookId);
    // On a fresh load the book arrives after the first render. That is not a
    // switch, and resetting then closed the sheet that ?new=1 had just opened.
    if (prevBookId !== null) {
      setSheetOpen(false);
      clearForm();
    }
  }

  // /recurring?new=1 (optionally &day=15) opens the create sheet directly,
  // e.g. from the home add sheet. The query is dropped afterwards so a
  // refresh or back navigation does not reopen it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") !== "1") return;
    const dayParam = Number(params.get("day"));
    // The query string exists only in the browser; open after hydration.
    if (Number.isInteger(dayParam) && dayParam >= 1 && dayParam <= 31) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
      setDay(String(dayParam));
    }
    setSheetOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    url.searchParams.delete("day");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;
    void postDueRecurring(bookId).then((count) => {
      if (!cancelled && count > 0) void runSync();
    });
    return () => {
      cancelled = true;
    };
  }, [bookId]);

  async function handlePostSingle(rule: RecurringRule) {
    if (!bookId || postingRuleId) return;
    setPostingRuleId(rule.id);
    try {
      const today = todayLocal();
      const posted = await postDueRecurring(bookId, today, rule.id);
      const updated = await db.recurring_rules.get(rule.id);
      void runSync();
      if (updated?.last_error) {
        show(updated.last_error, { variant: "error" });
      } else if (posted > 0) {
        show(`已入帳 ${rule.name}`, { variant: "success" });
      } else {
        const next = nextUpcomingCharge({
          startMonth: rule.start_month,
          endMonth: rule.end_month,
          dayOfMonth: rule.day_of_month,
          lastPosted: updated?.last_posted ?? rule.last_posted,
          today,
        });
        if (next && next.daysUntil > 0) {
          show(
            `${rule.name} 尚未到扣款日（${formatMonthDay(next.date)}）`,
            { variant: "info" },
          );
        } else {
          show(`${rule.name} 本期已入帳過`, { variant: "info" });
        }
      }
    } catch (err) {
      show(err instanceof Error ? err.message : "入帳失敗", { variant: "error" });
    } finally {
      setPostingRuleId(null);
    }
  }
  const rememberedAccount = useRememberedAccount(bookId);
  const rememberedHolding = useRememberedHolding(bookId);
  const chosenAccountId = preferredStoredId(
    accountId,
    rememberedAccount,
    accounts.map((row) => row.id),
  );

  const account = accounts.find((row) => row.id === chosenAccountId);
  const parsedAmount = parseAmountText(amount);
  const parsedHold = holdOn ? parseAmountText(holdAmount || amount) : NaN;
  const wholeHeld =
    kind === "expense" &&
    holdOn &&
    parsedAmount > 0 &&
    Number.isFinite(parsedHold) &&
    parsedHold >= parsedAmount;
  const bankLinked =
    account?.type === "bank" &&
    (kind === "income" || (kind === "expense" && !wholeHeld));
  const categories = kind === "income" ? incomeCategories : expenseCategories;
  // A category deleted after the rule was made: show and save the same one.
  const chosenCategoryId = categories.some((row) => row.id === categoryId)
    ? categoryId
    : categories[0]?.id ?? "";
  const editingRule = editingId ? rules?.find((row) => row.id === editingId) : undefined;
  const sources = holdings.filter((row) => isSpendableBankHolding(row.kind));
  const targets = holdings.filter((row) => row.kind === "fund" || row.kind === "stock");
  const sourceIds = sources.map((row) => row.id);
  const selectedHoldingId = holdingTouched
    ? holdingId && sourceIds.includes(holdingId)
      ? holdingId
      : ""
    : preferredStoredId("", rememberedHolding, sourceIds);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!bookId) return;
    const parsed = parsedAmount;
    const dayOfMonth = parseAmountText(day);
    if (!name.trim()) {
      setError("請寫名稱，例如房貸或 0050");
      return;
    }
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("金額需大於 0");
      return;
    }
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      setError("扣款日要在 1 到 31 之間");
      return;
    }
    if (!isMonth(startMonth)) {
      setError("請選擇開始月份");
      return;
    }
    if (endMonth) {
      const span = scheduledMonthCount(startMonth, endMonth);
      if (span == null || span < 1) {
        setError("結束月份不能早於開始月份");
        return;
      }
      const backlog = monthsToCatchUp({
        startMonth, endMonth, today: todayLocal(), stored: editingRule,
      });
      if (backlog > MAX_SCHEDULED_MONTHS) {
        setError(`一次最多先記 ${MAX_SCHEDULED_MONTHS} 個月`);
        return;
      }
    }
    let held: number | null = null;
    if (kind === "expense" && holdOn) {
      held = parseAmountText(holdAmount || amount);
      if (!Number.isFinite(held) || held <= 0) {
        setError("扣住金額需大於 0");
        return;
      }
      if (held > parsed) {
        setError("扣住金額不能大於扣款金額");
        return;
      }
      if (!holdName.trim()) {
        setError("請寫扣住名稱，例如電費預繳");
        return;
      }
    }
    const spent = parsed - (held ?? 0);
    let reimbursable: number | null = null;
    if (kind === "expense" && reimbursableOn) {
      if (spent <= 0) {
        setError("整筆都扣住時，不能再填可報銷");
        return;
      }
      reimbursable = parseAmountText(reimbursableAmount || amount);
      if (!Number.isFinite(reimbursable) || reimbursable <= 0) {
        setError("可報銷金額需大於 0");
        return;
      }
      if (reimbursable > spent) {
        setError("可報銷金額不能大於扣掉扣住之後的支出");
        return;
      }
    }
    const chosenAccount = chosenAccountId;
    if (!chosenAccount) {
      setError("請先建立帳戶");
      return;
    }
    if (kind === "expense" && expenseCategories.length === 0) {
      setError("請先建立支出分類");
      return;
    }
    if (kind === "income" && incomeCategories.length === 0) {
      setError("請先建立收入分類");
      return;
    }
    const sourceId = selectedHoldingId;
    if (kind === "invest" && !sourceId) {
      setError(
        sources.length === 0
          ? "請先到存款新增活存或定存"
          : "請選擇扣款銀行",
      );
      return;
    }
    if (kind === "invest" && !targetId) {
      setError(targets.length === 0 ? "請先到存款新增股票或基金，例如 0050" : "請選擇買進的股票或基金");
      return;
    }
    setSaving(true);
    try {
      const draft = {
        name: name.trim(),
        kind,
        amount: parsed,
        dayOfMonth,
        startMonth,
        endMonth: endMonth || null,
        reimbursableAmount: reimbursable,
        heldAmount: held,
        heldName: holdOn ? holdName.trim() : null,
        accountId: chosenAccount,
        categoryId:
          kind === "expense" || kind === "income"
            ? chosenCategoryId || null
            : null,
        holdingId: kind === "invest" || bankLinked ? sourceId || null : null,
        targetHoldingId: kind === "invest" ? targetId : null,
      };
      const created = editingId
        ? await updateRecurringRule(editingId, draft)
        : await createRecurringRule(bookId, draft);
      const posted = await postDueRecurring(bookId);
      const saved = (await listRecurringRules(bookId)).find((row) => row.id === created.id);
      rememberAccount(bookId, chosenAccount);
      if (sourceId) rememberHolding(bookId, sourceId);
      void runSync();
      if (saved?.last_error) {
        show(saved.last_error, { variant: "error" });
      } else if (editingId) {
        show(saved?.last_posted ? "已更新，入帳的月份也改好了" : "已更新", { variant: "success" });
      } else if (posted > 0 && endMonth) {
        show(`已設定，${posted} 期已入帳`, { variant: "success" });
      } else {
        show(posted > 0 ? "已設定，這期已入帳" : "已設定，到了扣款日會自動入帳", {
          variant: "success",
        });
      }
      clearForm();
      setSheetOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "無法建立");
    } finally {
      setSaving(false);
    }
  }

  function clearForm() {
    const now = new Date();
    setEditingId(null);
    setName("");
    setAmount("");
    setKind("expense");
    setDay(
      String(
        initialDay != null && initialDay >= 1 && initialDay <= 31
          ? initialDay
          : now.getDate(),
      ),
    );
    setStartMonth(
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
    );
    setEndMonth("");
    setReimbursableOn(false);
    setReimbursableAmount("");
    setHoldOn(false);
    setHoldAmount("");
    setHoldName("");
    setAccountId("");
    setCategoryId("");
    setHoldingId("");
    setHoldingTouched(false);
    setTargetId("");
    setError(null);
  }

  function beginEdit(rule: RecurringRule) {
    setEditingId(rule.id);
    setName(rule.name);
    setKind(rule.kind);
    setAmount(String(rule.amount));
    setDay(String(rule.day_of_month));
    setStartMonth(rule.start_month);
    setEndMonth(rule.end_month ?? "");
    setHoldOn(rule.held_amount != null && rule.held_amount > 0);
    setHoldAmount(rule.held_amount != null ? String(rule.held_amount) : "");
    setHoldName(rule.held_name ?? "");
    setReimbursableOn(rule.reimbursable_amount != null && rule.reimbursable_amount > 0);
    setReimbursableAmount(
      rule.reimbursable_amount != null ? String(rule.reimbursable_amount) : "",
    );
    setAccountId(rule.account_id);
    setCategoryId(rule.category_id ?? "");
    setHoldingId(rule.holding_id ?? "");
    setHoldingTouched(true);
    setTargetId(rule.target_holding_id ?? "");
    setError(null);
    setSheetOpen(true);
  }

  function openCreate() {
    clearForm();
    setSheetOpen(true);
  }

  function closeSheet() {
    setSheetOpen(false);
    clearForm();
  }

  async function onDelete(rule: RecurringRule) {
    const ok = await confirm({
      title: `停止「${rule.name}」？`,
      message: "之後的月份不再自動入帳。已經記下的不會刪掉。",
      confirmLabel: "停止",
      destructive: true,
    });
    if (!ok) return;
    try {
      await softDeleteRecurringRule(rule.id);
      void runSync();
      show(`已停止「${rule.name}」`, { variant: "success" });
    } catch (err) {
      show(err instanceof Error && err.message ? err.message : "停止失敗", {
        variant: "error",
      });
    }
  }

  const form = (
        <form
          onSubmit={onSubmit}
          className="space-y-3"
        >
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["expense", "固定支出"],
                ["income", "固定收入"],
                ["invest", "定期定額"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value);
                  setCategoryId("");
                }}
                className={[
                  "min-h-11 rounded-xl px-1 text-xs font-medium transition sm:text-sm",
                  kind === value
                    ? value === "expense"
                      ? "border-2 border-[#FCA5A5] bg-[#FEF2F2] font-semibold text-[#DC2626] shadow-2xs"
                      : value === "income"
                        ? "border-2 border-[#86EFAC] bg-[#F0FDF4] font-semibold text-[#15803D] shadow-2xs"
                        : "border-2 border-[#93C5FD] bg-[#F0F7FF] font-semibold text-[#2563EB] shadow-2xs"
                    : "border border-[#E2E8F0] bg-white/80 text-[#556377] hover:text-[#1E293B]",
                ].join(" ")}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--muted)]">名稱</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={
                kind === "invest"
                  ? "例如 0050"
                  : kind === "income"
                    ? "例如 薪水"
                    : "例如 房貸、房租、電話費"
              }
              className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block min-w-0">
              <span className="mb-1 block text-xs text-[var(--muted)]">金額</span>
              <input
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0"
                className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs text-[var(--muted)]">每月幾號</span>
              <input
                inputMode="numeric"
                value={day}
                onChange={(event) => setDay(event.target.value)}
                className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block min-w-0">
              <span className="mb-1 block text-xs text-[var(--muted)]">開始月份</span>
              <input
                type="month"
                value={startMonth}
                onChange={(event) => setStartMonth(event.target.value)}
                className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="block min-w-0">
              <span className="mb-1 block text-xs text-[var(--muted)]">結束月份</span>
              <input
                type="month"
                value={endMonth}
                onChange={(event) => setEndMonth(event.target.value)}
                className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            結束月份可留空，會一直每月記帳。
          </p>

          {kind === "expense" || kind === "income" ? (
            <>
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--muted)]">分類</span>
                <select
                  value={chosenCategoryId}
                  onChange={(event) => setCategoryId(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm"
                >
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--muted)]">帳戶</span>
                <select
                  value={chosenAccountId}
                  onChange={(event) => setAccountId(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm"
                >
                  {accounts.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
              {kind === "expense" ? (
              <>
              <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={holdOn}
                  onChange={(event) => {
                    const on = event.target.checked;
                    setHoldOn(on);
                    if (on && !holdAmount) setHoldAmount(amount);
                  }}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                扣住
              </label>
              {holdOn ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--muted)]">
                    扣住金額
                  </span>
                  <input
                    inputMode="decimal"
                    value={holdAmount}
                    onChange={(event) => setHoldAmount(event.target.value)}
                    placeholder={amount || "0"}
                    className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                    這段不算支出、之後可退回；整筆扣住就填跟金額一樣。
                  </p>
                </label>
              ) : null}
              {holdOn ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--muted)]">
                    扣住名稱
                  </span>
                  <input
                    value={holdName}
                    onChange={(event) => setHoldName(event.target.value)}
                    placeholder="例如電費預繳"
                    className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
                  />
                </label>
              ) : null}
              <label className="flex min-h-11 items-center gap-2 text-sm text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={reimbursableOn}
                  onChange={(event) => {
                    const on = event.target.checked;
                    setReimbursableOn(on);
                    if (on && !reimbursableAmount) setReimbursableAmount(amount);
                  }}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                可報銷
              </label>
              {reimbursableOn ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--muted)]">
                    每期可報銷金額
                  </span>
                  <input
                    inputMode="decimal"
                    value={reimbursableAmount}
                    onChange={(event) => setReimbursableAmount(event.target.value)}
                    placeholder={amount || "0"}
                    className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                    每期都會標成待報銷，入帳後在那一筆按「已收到」。
                  </p>
                </label>
              ) : null}
              </>
              ) : null}
            </>
          ) : null}

          {kind === "invest" || bankLinked ? (
            <label className="block">
              <span className="mb-1 block text-xs text-[var(--muted)]">
                {kind === "income" ? "入到哪張銀行" : "從哪張銀行扣"}
              </span>
              {sources.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">
                  還沒有活存或定存。
                  <Link href="/holdings" className="ml-1 text-[var(--accent)]">
                    到存款新增
                  </Link>
                </p>
              ) : (
                <select
                  value={selectedHoldingId}
                  onChange={(event) => {
                    setHoldingTouched(true);
                    setHoldingId(event.target.value);
                  }}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm"
                >
                  <option value="">
                    {kind === "invest" ? "請選擇" : "不更動存款（僅記帳）"}
                  </option>
                  {sources.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}（{formatMoney(row.amount, currency)}）
                    </option>
                  ))}
                </select>
              )}
            </label>
          ) : null}

          {kind === "invest" ? (
            <label className="block">
              <span className="mb-1 block text-xs text-[var(--muted)]">買進哪一檔</span>
              {targets.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">
                  還沒有股票或基金。
                  <Link href="/holdings" className="ml-1 text-[var(--accent)]">
                    到存款新增
                  </Link>
                </p>
              ) : (
                <select
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm"
                >
                  <option value="">請選擇</option>
                  {targets.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}（{formatMoney(row.amount, currency)}）
                    </option>
                  ))}
                </select>
              )}
            </label>
          ) : null}

          {editingRule?.last_posted ? (
            <p className="text-xs leading-relaxed text-[var(--muted)]">
              已入帳的月份會一起改，{kind === "invest" ? "已補記股數" : "自己改過"}的除外。只想改之後的：把結束月份設成上個月，再新增一筆。
            </p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-rose-600">{error}</p> : null}
          <button
            type="submit"
            disabled={saving}
            className="min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
          >
            {saving ? "儲存中…" : editingId ? "儲存修改" : "設定每月固定"}
          </button>
        </form>
  );

  const list = (
        <section className="space-y-2">
          {rules === null ? (
            <ListSkeleton rows={3} />
          ) : rules.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-6 text-center text-sm text-[var(--muted)]">
              還沒有每月固定
            </p>
          ) : (
            rules.map((rule) => (
              <article
                key={rule.id}
                className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[var(--ink)]">
                      {rule.name}
                    </p>
                    <p className="mt-1 text-xs text-[var(--muted)]">
                      {rule.kind === "invest"
                        ? "定期定額"
                        : rule.kind === "income"
                          ? "固定收入"
                          : "固定支出"}
                      {" · 每月 "}
                      {rule.day_of_month} 號 · {formatMoney(rule.amount, currency)}
                      {rule.held_amount
                        ? rule.held_amount >= rule.amount
                          ? ` · 整筆扣住${rule.held_name ? ` ${rule.held_name}` : ""}`
                          : ` · 扣住${rule.held_name ? ` ${rule.held_name}` : ""} ${formatMoney(rule.held_amount, currency)}`
                        : ""}
                      {rule.reimbursable_amount
                        ? ` · 可報銷 ${formatMoney(rule.reimbursable_amount, currency)}`
                        : ""}
                    </p>
                    <p className="mt-1 text-xs text-[var(--muted)]">
                      {formatMonth(rule.start_month)} 開始
                      {rule.end_month ? `，${formatMonth(rule.end_month)} 結束` : "，沒有結束"}
                      {rule.last_posted ? ` · 已入帳至 ${formatMonth(rule.last_posted)}` : " · 尚未入帳"}
                    </p>
                    <NextDueLine rule={rule} />
                    {rule.last_error ? (
                      <p className="mt-1 text-xs text-rose-700">⚠️ {rule.last_error}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--line)]/60 pt-1 sm:border-t-0 sm:pt-0">
                    {rule.last_error || isCatchUpDue(rule) ? (
                      <button
                        type="button"
                        onClick={() => void handlePostSingle(rule)}
                        disabled={postingRuleId === rule.id}
                        className="min-h-10 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-1.5 text-xs font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-95 disabled:opacity-60"
                      >
                        {postingRuleId === rule.id ? "入帳中…" : "補記這期"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => beginEdit(rule)}
                      aria-label={`編輯 ${rule.name}`}
                      className="touch-target rounded-lg px-2 text-xs font-medium text-[var(--accent)] hover:bg-[var(--paper)] active:scale-95"
                    >
                      編輯
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDelete(rule)}
                      aria-label={`停止 ${rule.name}`}
                      className="touch-target rounded-lg px-2 text-xs font-medium text-rose-700 hover:bg-[var(--paper)] active:scale-95"
                    >
                      停止
                    </button>
                  </div>
                </div>
              </article>
            ))
          )}
        </section>
  );

  const body = (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-[var(--muted)]">
        到了每月那天會自動記帳。
      </p>
      <button
        type="button"
        onClick={openCreate}
        className="min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99]"
      >
        ＋ 新增每月固定
      </button>
      {list}
      <FormSheet
        open={sheetOpen}
        onClose={closeSheet}
        title={editingId ? "編輯每月固定" : "新增每月固定"}
      >
        {form}
      </FormSheet>
    </div>
  );

  return <AppShell title="每月固定" backHref="/more">{body}</AppShell>;
}
