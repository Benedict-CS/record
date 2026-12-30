"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useBook } from "@/components/BookProvider";
import { HoldStepButton } from "@/components/HoldStepButton";
import { PeriodJump } from "@/components/PeriodJump";
import { CardSkeleton, ListSkeleton } from "@/components/Skeleton";
import { useToast } from "@/components/ToastProvider";
import {
  calculateMonthlyAllowance,
  resolveEffectiveMonthBudget,
  resolveEffectiveYearBudget,
  wouldCarryBudget,
  type EffectiveBudget,
} from "@/lib/budget-calc";
import {
  budgetPacing,
  formatPercentUsed,
  monthTimeProgress,
  yearTimeProgress,
} from "@/lib/budget-pacing";
import { sortCategories } from "@/lib/category-order";
import {
  categoryBreakdown,
  monthSummary,
  softDeleteBudget,
  upsertBudget,
} from "@/lib/db/crud";
import { formatMoney, shiftYearMonth, throughToday, todayLocal } from "@/lib/format";
import { parseAmountText } from "@/lib/parse-amount";
import { clampLedgerPeriod } from "@/lib/period-jump";
import {
  isUnread,
  useBudgetsThroughYear,
  useCategories,
  useLedgerEndYear,
  useMonthTransactions,
  useSeedReady,
  useYearTransactions,
} from "@/lib/hooks/useLedgerData";
import { runSync } from "@/lib/sync/engine";

type BudgetScope = "month" | "year";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function ProgressBar({
  spent,
  budget,
  timeRatio,
}: {
  spent: number;
  budget: number;
  timeRatio?: number;
}) {
  const ratio = budget > 0 ? Math.min(spent / budget, 1.25) : 0;
  const over = budget > 0 && spent > budget;
  const width = `${Math.min(ratio * 100, 100)}%`;

  return (
    <div className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-[var(--line)]/60">
      <div
        className={[
          "h-full rounded-full transition-[width]",
          over ? "bg-rose-500" : "bg-[var(--accent)]",
        ].join(" ")}
        style={{ width }}
      />
      {timeRatio !== undefined && timeRatio > 0 && timeRatio < 1 ? (
        <div
          className="absolute top-0 bottom-0 w-1 -ml-0.5 rounded-full bg-amber-500 shadow-xs"
          style={{ left: `${Math.min(timeRatio * 100, 100)}%` }}
          title={`時間進度 ${Math.round(timeRatio * 100)}%`}
        />
      ) : null}
    </div>
  );
}

export function BudgetsPage() {
  const { book, bookId } = useBook();
  const currency = book?.currency;
  const ready = useSeedReady();
  const { show } = useToast();
  const today = todayLocal();
  const currentYear = Number(today.slice(0, 4));
  const currentMonthNum = Number(today.slice(5, 7));
  const [scope, setScope] = useState<BudgetScope>("year");
  const [year, setYear] = useState(() => currentYear);
  const [month, setMonth] = useState(() => currentMonthNum);
  const [showUnset, setShowUnset] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const s = params.get("scope");
    if (s === "month" || s === "year") {
      // The query string exists only in the browser; keep initial render matching SSR.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScope(s);
    }
  }, []);

  const targetMonth = scope === "year" ? 0 : month;
  // Earlier years too: a year without its own amount uses the last one.
  const budgets = useBudgetsThroughYear(year);
  // Next year opens in December, so its budget can be set before it starts.
  const endYear = Math.max(
    useLedgerEndYear() ?? currentYear,
    currentMonthNum === 12 ? currentYear + 1 : currentYear,
  );
  const rawCategories = useCategories("expense");
  const categories = useMemo(
    () => sortCategories(rawCategories),
    [rawCategories],
  );
  const monthTransactions = useMonthTransactions(year, month, scope === "month");
  const yearTransactions = useYearTransactions(year, scope === "year");
  const transactions = scope === "year" ? yearTransactions : monthTransactions;

  const effectiveCategoryBudgets = useMemo(() => {
    const map: Record<string, EffectiveBudget> = {};
    for (const cat of categories) {
      const query = { categoryId: cat.id, budgets, year, currency };
      map[cat.id] =
        scope === "month"
          ? resolveEffectiveMonthBudget({ ...query, month })
          : resolveEffectiveYearBudget(query);
    }
    return map;
  }, [categories, scope, budgets, year, month, currency]);

  const categoryBudgetsSum = useMemo(() => {
    return Object.values(effectiveCategoryBudgets).reduce(
      (sum, b) => sum + (b.amount > 0 ? b.amount : 0),
      0,
    );
  }, [effectiveCategoryBudgets]);

  const effectiveOverallBudget = useMemo(() => {
    const query = { categoryId: null, budgets, year, categoryBudgetsSum, currency };
    return scope === "month"
      ? resolveEffectiveMonthBudget({ ...query, month })
      : resolveEffectiveYearBudget(query);
  }, [scope, budgets, year, month, categoryBudgetsSum, currency]);

  const isCurrentPeriod =
    scope === "year"
      ? year === currentYear
      : year === currentYear && month === currentMonthNum;

  const activeTimeProgress = useMemo(() => {
    if (scope === "year") {
      return yearTimeProgress(year, today);
    }
    return monthTimeProgress(year, month, today);
  }, [scope, year, month, today]);

  const activeTimeRatio = isCurrentPeriod
    ? activeTimeProgress.timeRatio
    : undefined;

  const countedTransactions = useMemo(
    () => (isCurrentPeriod ? throughToday(transactions, today) : transactions),
    [isCurrentPeriod, transactions, today],
  );
  const summary = useMemo(
    () => monthSummary(countedTransactions),
    [countedTransactions],
  );
  // As in the summary of the same period: a month shows every deposit dated in
  // it (扣住), a year only what has not come back yet (仍扣住).
  const heldShown = scope === "year" ? summary.heldOutstanding : summary.held;
  const breakdown = useMemo(
    () => categoryBreakdown(countedTransactions, categories, "expense"),
    [countedTransactions, categories],
  );
  const spentByCategory = useMemo(
    () =>
      Object.fromEntries(
        breakdown.map((item) => [item.categoryId ?? "", item.amount]),
      ),
    [breakdown],
  );
  const treatByCategory = useMemo(
    () =>
      Object.fromEntries(
        breakdown.map((item) => [item.categoryId ?? "", item.treatAmount ?? 0]),
      ),
    [breakdown],
  );

  const overallAllowance = useMemo(() => {
    if (scope !== "year" || effectiveOverallBudget.amount <= 0) return null;
    return calculateMonthlyAllowance({
      annualBudgetAmount: effectiveOverallBudget.amount,
      spentSoFar: summary.selfPay,
      year,
      currentYear,
      currentMonth: currentMonthNum,
      currency,
    });
  }, [
    scope,
    effectiveOverallBudget.amount,
    summary.selfPay,
    year,
    currentYear,
    currentMonthNum,
    currency,
  ]);

  const overallPacing = useMemo(() => {
    if (effectiveOverallBudget.amount <= 0) {
      return null;
    }
    return budgetPacing(
      summary.selfPay,
      effectiveOverallBudget.amount,
      activeTimeProgress.timeRatio,
      currency,
    );
  }, [
    effectiveOverallBudget.amount,
    summary.selfPay,
    activeTimeProgress.timeRatio,
    currency,
  ]);

  function draftKey(categoryId: string | null) {
    return categoryId ?? "__overall__";
  }

  /** The amount in the field: this period's own, or the one carried into this year. */
  function savedAmount(categoryId: string | null) {
    const effective = categoryId
      ? effectiveCategoryBudgets[categoryId]
      : effectiveOverallBudget;
    return effective?.source === "explicit" || effective?.source === "carried"
      ? effective.amount
      : undefined;
  }

  function currentDraft(categoryId: string | null, fallback?: number) {
    const key = draftKey(categoryId);
    if (key in drafts) return drafts[key];
    return fallback !== undefined && fallback > 0 ? String(fallback) : "";
  }

  // Categories without a budget hide behind a toggle so the page stays short.
  const setCategories = categories.filter(
    (category) =>
      (effectiveCategoryBudgets[category.id]?.amount ?? 0) > 0 ||
      currentDraft(category.id) !== "",
  );
  const unsetCount = categories.length - setCategories.length;

  /** True when the row has an edited value that differs from what is saved. */
  function isDirty(categoryId: string | null, saved?: number) {
    const key = draftKey(categoryId);
    if (!(key in drafts)) return false;
    const savedText = saved !== undefined && saved > 0 ? String(saved) : "";
    return drafts[key].trim() !== savedText;
  }

  function commitOnBlur(categoryId: string | null, saved?: number) {
    const key = draftKey(categoryId);
    if (savingKey === key || !(key in drafts)) return;
    if (isDirty(categoryId, saved)) {
      void saveBudget(categoryId);
    } else {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  function setDraft(categoryId: string | null, value: string) {
    setDrafts((prev) => ({ ...prev, [draftKey(categoryId)]: value }));
  }

  function changeScope(nextScope: BudgetScope) {
    setScope(nextScope);
    setDrafts({});
  }

  async function saveBudget(categoryId: string | null, overrideValue?: string) {
    if (!bookId) {
      show("尚未選擇帳本，無法儲存預算", { variant: "error" });
      return;
    }
    const key = draftKey(categoryId);
    const labelPrefix = scope === "year" ? "年度" : "";
    const name = categoryId
      ? (categories.find((item) => item.id === categoryId)?.name ?? "分類")
      : `${labelPrefix}總預算`;
    const saved = savedAmount(categoryId);
    const raw =
      overrideValue !== undefined
        ? overrideValue
        : currentDraft(categoryId, saved);
    const parsed = parseAmountText(raw);
    setSavingKey(key);

    try {
      const trimmed = raw.trim();
      if (!trimmed || overrideValue === "") {
        if (saved !== undefined) {
          if (scope === "year" && wouldCarryBudget(budgets, categoryId, year)) {
            // 0 = 今年不設. Without a row the earlier year's amount would come back.
            await upsertBudget(bookId, {
              year,
              month: 0,
              category_id: categoryId,
              amount: 0,
            });
          } else {
            // Clear every copy of this slot, or an older duplicate reappears.
            const copies = budgets.filter(
              (b) =>
                b.year === year &&
                b.month === targetMonth &&
                b.category_id === categoryId,
            );
            for (const copy of copies) await softDeleteBudget(copy.id);
          }
          show(`已清除${name}${categoryId ? "預算" : ""}`, { variant: "success" });
          void runSync();
        }
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        return;
      }

      if (!Number.isFinite(parsed) || parsed <= 0) {
        show("請輸入大於 0 的金額", { variant: "error" });
        return;
      }

      await upsertBudget(bookId, {
        year,
        month: targetMonth,
        category_id: categoryId,
        amount: parsed,
      });
      show(`已儲存${name}${categoryId ? "預算" : ""} ${formatMoney(parsed, currency)}`, {
        variant: "success",
      });
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      void runSync();
    } catch (error) {
      show(errorMessage(error, "儲存預算失敗"), { variant: "error" });
    } finally {
      setSavingKey(null);
    }
  }

  function jumpTo(nextYear: number, nextMonth: number) {
    const next = clampLedgerPeriod(nextYear, nextMonth, endYear);
    setYear(next.year);
    if (scope === "month") setMonth(next.month);
    setDrafts({});
  }

  function shiftPeriod(delta: number) {
    if (scope === "year") {
      const next = clampLedgerPeriod(year + delta, month, endYear);
      setYear(next.year);
      setDrafts({});
    } else {
      const next = shiftYearMonth(year, month, delta);
      jumpTo(next.year, next.month);
    }
  }

  return (
    <AppShell title="預算" backHref="/more">
      {!ready || isUnread(rawCategories) || isUnread(budgets) ? (
        <div className="space-y-4">
          <CardSkeleton lines={1} />
          <ListSkeleton rows={4} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-1">
            {(
              [
                { id: "year", label: "年預算" },
                { id: "month", label: "月預算" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => changeScope(option.id)}
                aria-pressed={scope === option.id}
                className={[
                  "min-h-11 rounded-xl px-2 py-2 text-sm font-medium transition",
                  scope === option.id
                    ? "bg-white text-[#1E293B] border-2 border-[#1E293B]/70 shadow-2xs font-bold"
                    : "bg-white/80 text-[#556377] border border-[#E2E8F0] hover:text-[#1E293B]",
                ].join(" ")}
              >
                {option.label}
              </button>
            ))}
          </div>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4 text-[var(--ink)]">
            <div className="mb-3 flex items-center justify-between gap-1">
              <HoldStepButton
                ariaLabel={scope === "year" ? "上一年" : "上一個月"}
                title={scope === "year" ? "上一年，長按跳五年" : "上一個月，長按跳一年"}
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)] active:scale-[0.98]"
                onStep={() => shiftPeriod(-1)}
                onHold={() => shiftPeriod(scope === "year" ? -5 : -12)}
              >
                ‹
              </HoldStepButton>
              <PeriodJump
                year={year}
                month={month}
                scope={scope}
                lastYear={endYear}
                onChange={jumpTo}
                />
              <HoldStepButton
                ariaLabel={scope === "year" ? "下一年" : "下一個月"}
                title={scope === "year" ? "下一年，長按跳五年" : "下一個月，長按跳一年"}
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)] active:scale-[0.98]"
                onStep={() => shiftPeriod(1)}
                onHold={() => shiftPeriod(scope === "year" ? 5 : 12)}
              >
                ›
              </HoldStepButton>
            </div>
            <p className="text-xs text-[var(--muted)]">
              {scope === "year"
                ? `${year} 年`
                : year === currentYear
                  ? `${month} 月`
                  : `${year} 年 ${month} 月`}
              實際花掉（不含扣住）
            </p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-2xl font-semibold tabular-nums text-[var(--ink)]">
              <span>{formatMoney(summary.selfPay, currency)}</span>
              {effectiveOverallBudget.amount > 0 ? (
                <span className="text-sm font-normal text-[var(--muted)]">
                  / {formatMoney(effectiveOverallBudget.amount, currency)}
                  {effectiveOverallBudget.badgeText ? (
                    <span className="ml-1 inline-flex items-center rounded-md bg-[var(--line)]/60 px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)]">
                      {effectiveOverallBudget.badgeText}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </p>
            {heldShown > 0 ? (
              <p className="mt-1 text-xs text-[var(--muted)]">
                {scope === "year" ? "另外仍扣住" : "另外扣住"}{" "}
                <span className="font-semibold tabular-nums text-blue-600">
                  {formatMoney(heldShown, currency)}
                </span>
                ，不計入預算
              </p>
            ) : null}
            {effectiveOverallBudget.amount > 0 ? (
              <ProgressBar
                spent={summary.selfPay}
                budget={effectiveOverallBudget.amount}
                timeRatio={activeTimeRatio}
              />
            ) : null}
            {effectiveOverallBudget.amount > 0 && overallPacing ? (
              <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5 text-xs">
                <div className="flex flex-wrap items-baseline justify-between gap-1">
                  <span className="text-[var(--muted)]">
                    {isCurrentPeriod ? (
                      <>
                        時間已過{" "}
                        <span className="font-semibold text-[#B45309] tabular-nums">
                          {overallPacing.timePct}%
                        </span>
                        {" · 預算已用 "}
                        <span className="font-semibold text-[var(--ink)] tabular-nums">
                          {overallPacing.spentPctText}
                        </span>
                      </>
                    ) : (
                      <>
                        預算已用{" "}
                        <span className="font-semibold text-[var(--ink)] tabular-nums">
                          {overallPacing.spentPctText}
                        </span>
                      </>
                    )}
                  </span>
                  <span
                    className={[
                      "font-semibold tabular-nums",
                      overallPacing.isOver
                        ? "text-rose-700"
                        : "text-emerald-700",
                    ].join(" ")}
                  >
                    {overallPacing.statusText}
                  </span>
                </div>
                {scope === "year" && year === currentYear && overallAllowance ? (
                  <div className="mt-1.5 border-t border-[var(--line)]/50 pt-1.5 text-[11px] text-[var(--muted)]">
                    {overallAllowance.text}
                  </div>
                ) : null}
                {scope === "month" && effectiveOverallBudget.noteText ? (
                  <div className="mt-1.5 border-t border-[var(--line)]/50 pt-1.5 text-[11px] text-[var(--muted)]">
                    {effectiveOverallBudget.noteText}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--ink)]">
                  {scope === "year" ? "年度總預算" : "總預算"}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {scope !== "year"
                    ? "每月支出上限，清空即可移除。"
                    : effectiveOverallBudget.source === "carried"
                      ? "沿用之前的金額，要改直接輸入；清空就是這年不設。"
                      : "整年度支出上限，清空即可移除。"}
                </p>
                {effectiveOverallBudget.isFallback && effectiveOverallBudget.noteText ? (
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    目前狀態：
                    <span className="font-medium text-[var(--ink)]">
                      {effectiveOverallBudget.noteText}
                    </span>
                  </p>
                ) : null}
              </div>
              {effectiveOverallBudget.isFallback &&
              effectiveOverallBudget.amount > 0 &&
              !currentDraft(null) ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null, String(effectiveOverallBudget.amount));
                    requestAnimationFrame(() => {
                      document.getElementById("budget-input-overall")?.focus();
                    });
                  }}
                  className="tap-area inline-flex min-h-9 shrink-0 items-center rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 text-xs text-[var(--muted)] hover:text-[var(--ink)] active:scale-95"
                >
                  帶入 {formatMoney(effectiveOverallBudget.amount, currency)}
                </button>
              ) : null}
            </div>
            <div className="flex gap-2">
              <input
                id="budget-input-overall"
                inputMode="decimal"
                aria-label={scope === "year" ? "年度總預算金額" : "總預算金額"}
                value={currentDraft(null, savedAmount(null))}
                onChange={(event) => setDraft(null, event.target.value)}
                onBlur={() => commitOnBlur(null, savedAmount(null))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                placeholder={
                  effectiveOverallBudget.isFallback &&
                  effectiveOverallBudget.amount > 0
                    ? `${formatMoney(effectiveOverallBudget.amount, currency)}（${effectiveOverallBudget.badgeText}）`
                    : "0"
                }
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 outline-none transition focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/30 text-sm"
              />
              {isDirty(null, savedAmount(null)) ||
              savingKey === draftKey(null) ? (
                <button
                  id="save-budget-overall"
                  type="button"
                  disabled={savingKey === draftKey(null)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void saveBudget(null)}
                  aria-label={scope === "year" ? "儲存年度總預算" : "儲存總預算"}
                  className="tap-area inline-flex min-h-9 shrink-0 items-center self-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 text-xs font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
                >
                  {savingKey === draftKey(null) ? "…" : "儲存"}
                </button>
              ) : null}
            </div>
          </section>

          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ink)]">
                {scope === "year" ? "年度分類預算" : "分類預算"}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                {scope !== "year"
                  ? "依支出分類設定上限，並對照該月已花金額。"
                  : categories.some((cat) => effectiveCategoryBudgets[cat.id]?.source === "carried")
                    ? "標著「沿用」的是之前的金額，要改直接輸入；清空就是這年不設。"
                    : "依支出分類設定全年度上限，並對照該年已花金額。"}
              </p>
            </div>
            <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {(showUnset ? categories : setCategories).map((category) => {
                const effective = effectiveCategoryBudgets[category.id] ?? {
                  amount: 0,
                  source: "none",
                  isFallback: false,
                };
                const saved = savedAmount(category.id);
                const spent = spentByCategory[category.id] ?? 0;
                const treat = treatByCategory[category.id] ?? 0;
                const key = draftKey(category.id);

                const allowance =
                  scope === "year" && effective.amount > 0
                    ? calculateMonthlyAllowance({
                        annualBudgetAmount: effective.amount,
                        spentSoFar: spent,
                        year,
                        currentYear,
                        currentMonth: currentMonthNum,
                        currency,
                      })
                    : null;

                return (
                  <li
                    key={category.id}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-medium text-[var(--ink)]">
                            {category.name}
                          </p>
                          {effective.badgeText ? (
                            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-md bg-[var(--line)]/60 px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)]">
                              {effective.badgeText}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--muted)] tabular-nums">
                          已花 {formatMoney(spent, currency)}
                          {effective.amount > 0 ? (
                            <>
                              {" · 預算 "}
                              {formatMoney(effective.amount, currency)}
                              {" · 已用 "}
                              <span
                                className={
                                  spent > effective.amount
                                    ? "font-semibold text-rose-700"
                                    : ""
                                }
                              >
                                {formatPercentUsed(spent, effective.amount)}
                              </span>
                              {spent > effective.amount ? (
                                <span className="ml-1 inline-block whitespace-nowrap font-semibold text-rose-700">
                                  （超支 {formatMoney(spent - effective.amount, currency)}）
                                </span>
                              ) : (
                                <span className="ml-1 inline-block whitespace-nowrap text-[var(--muted)]">
                                  （剩 {formatMoney(effective.amount - spent, currency)}）
                                </span>
                              )}
                            </>
                          ) : (
                            " · 尚未設定"
                          )}
                        </p>
                        {treat > 0 ? (
                          <p className="mt-0.5 text-xs font-medium text-rose-700">
                            含請客 {formatMoney(treat, currency)}
                          </p>
                        ) : null}
                        {allowance ? (
                          <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                            {allowance.text}
                          </p>
                        ) : null}
                        {scope === "month" && effective.noteText ? (
                          <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                            {effective.noteText}
                          </p>
                        ) : null}
                      </div>
                      {effective.isFallback &&
                      effective.amount > 0 &&
                      !currentDraft(category.id) ? (
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(category.id, String(effective.amount));
                            requestAnimationFrame(() => {
                              document.getElementById(`budget-input-${category.id}`)?.focus();
                            });
                          }}
                          className="tap-area inline-flex min-h-9 shrink-0 items-center rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-xs text-[var(--muted)] hover:text-[var(--ink)] active:scale-95"
                        >
                          帶入 {formatMoney(effective.amount, currency)}
                        </button>
                      ) : null}
                    </div>
                    {effective.amount > 0 ? (
                      <ProgressBar
                        spent={spent}
                        budget={effective.amount}
                        timeRatio={activeTimeRatio}
                      />
                    ) : null}
                    <div className="mt-2 flex gap-2">
                      <input
                        id={`budget-input-${category.id}`}
                        inputMode="decimal"
                        aria-label={`${category.name} ${scope === "year" ? "年度" : ""}預算金額`}
                        value={currentDraft(category.id, saved)}
                        onChange={(event) =>
                          setDraft(category.id, event.target.value)
                        }
                        onBlur={() => commitOnBlur(category.id, saved)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                        placeholder={
                          effective.isFallback && effective.amount > 0
                            ? `${formatMoney(effective.amount, currency)}（${effective.badgeText}）`
                            : "預算金額"
                        }
                        className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 outline-none transition focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/30 text-sm"
                      />
                      {isDirty(category.id, saved) || savingKey === key ? (
                        <button
                          id={`save-budget-${category.id}`}
                          type="button"
                          disabled={savingKey === key}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void saveBudget(category.id)}
                          aria-label={`儲存 ${category.name} ${scope === "year" ? "年度" : ""}預算`}
                          className="tap-area inline-flex min-h-9 shrink-0 items-center self-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 text-xs font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
                        >
                          {savingKey === key ? "…" : "儲存"}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
            {unsetCount > 0 ? (
              <button
                type="button"
                onClick={() => setShowUnset((value) => !value)}
                aria-expanded={showUnset}
                className="flex min-h-11 w-full items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] transition hover:text-[var(--ink)] active:scale-[0.99]"
              >
                {showUnset
                  ? "收起未設定預算的分類"
                  : `設定其他分類預算（${unsetCount} 個未設定）`}
                <span aria-hidden className={`transition-transform ${showUnset ? "-rotate-90" : "rotate-90"}`}>›</span>
              </button>
            ) : null}
            {categories.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-sm text-[var(--muted)]">
                還沒有支出分類，請先到「分類」新增。
              </p>
            ) : null}
          </section>
        </div>
      )}
    </AppShell>
  );
}
