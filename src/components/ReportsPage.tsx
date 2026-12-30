"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useBook } from "@/components/BookProvider";
import { CategoryDetailSheet } from "@/components/CategoryDetailSheet";
import { HoldStepButton } from "@/components/HoldStepButton";
import { PeriodJump } from "@/components/PeriodJump";
import { SimpleSummary } from "@/components/SimpleSummary";
import { RangePickerSheet } from "@/components/RangePickerSheet";
import { CardSkeleton, ListSkeleton, Skeleton } from "@/components/Skeleton";
import {
  defaultCustomRange,
  getRangeBounds,
  monthlyTotalsForRange,
  type CustomRange,
} from "@/lib/custom-range";
import {
  categoryBreakdown,
  compareSummaries,
  dailyTrend,
  monthSummary,
  monthlyTotalsForYear,
  yearlyTotals,
} from "@/lib/db/crud";
import { summarizeDiscounts } from "@/lib/discount";
import { summarizeStockPeriod, withQuotePrices } from "@/lib/stocks";
import { AssetCard } from "@/components/reports/AssetCard";
import { ReviewSheet } from "@/components/reports/ReviewSheet";
import { StockReportCard } from "@/components/reports/StockReportCard";
import { finishedReview, reviewLabel, type ReviewPeriod } from "@/lib/period-review";
import { useTwQuotes } from "@/lib/hooks/useTwQuotes";
import {
  calendarDateInYear,
  MINUS,
  formatMoney,
  shiftYearMonth,
  throughToday,
  todayLocal,
  type MoneyCurrency,
} from "@/lib/format";
import { clampLedgerPeriod, LEDGER_START_YEAR } from "@/lib/period-jump";
import { comparisonNote, laterNote } from "@/lib/summary-display";
import {
  dateRangeSeries,
  fromFirstRecord,
  monthDailySeries,
  withoutFuture,
  type TrendPoint,
} from "@/lib/report-trend";
import {
  isUnread,
  useCategories,
  useHoldings,
  useLedgerEndYear,
  useMonthTransactions,
  useSeedReady,
  useTransactionsBetween,
  useYearTransactions,
  useStockTrades,
} from "@/lib/hooks/useLedgerData";
import type { CategoryBreakdownItem, CategoryKind } from "@/lib/types";

// Recharts is by far the largest part of this page, so the totals above the
// charts do not wait for it. Placeholders match the chart plus its legend.
const TrendLineChart = dynamic(
  () => import("@/components/TrendLineChart").then((mod) => mod.TrendLineChart),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[244px] w-full sm:h-[274px] md:h-[304px]" />,
  },
);
const YearBarChart = dynamic(
  () => import("@/components/YearBarChart").then((mod) => mod.YearBarChart),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[264px] w-full sm:h-[294px] md:h-[314px]" />,
  },
);
const CategoryPieChart = dynamic(
  () => import("@/components/CategoryPieChart").then((mod) => mod.CategoryPieChart),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-3">
        <Skeleton className="h-[220px] w-full rounded-2xl sm:h-[250px] md:h-[280px]" />
        <ListSkeleton rows={4} />
      </div>
    ),
  },
);

type ReportScope = "month" | "year" | "range" | "all";

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

export function ReportsPage() {
  const { book } = useBook();
  const currency = book?.currency;
  const ready = useSeedReady();
  const today = todayLocal();
  const nowYear = Number(today.slice(0, 4));
  const nowMonth = Number(today.slice(5, 7));
  const [scope, setScope] = useState<ReportScope>("month");
  const [year, setYear] = useState(nowYear);
  const [month, setMonth] = useState(nowMonth);
  const [customRange, setCustomRange] = useState<CustomRange>(() =>
    defaultCustomRange(),
  );
  const [rangePickerOpen, setRangePickerOpen] = useState(false);
  const [review, setReview] = useState<ReviewPeriod | null>(null);
  const [pieKind, setPieKind] = useState<CategoryKind>("expense");
  const [detail, setDetail] = useState<
    (CategoryBreakdownItem & { kind: CategoryKind }) | null
  >(null);

  // The charts mount once the entries are read; their code can come meanwhile.
  useEffect(() => {
    void import("@/components/TrendLineChart").catch(() => undefined);
    void import("@/components/CategoryPieChart").catch(() => undefined);
  }, []);

  const categories = useCategories();
  const holdings = useHoldings();
  const twQuotes = useTwQuotes(holdings);
  const stockTrades = useStockTrades();
  const endYear = useLedgerEndYear();
  const rangeBounds = useMemo(
    () => getRangeBounds(customRange),
    [customRange],
  );
  const monthTransactions = useMonthTransactions(
    year,
    month,
    scope === "month",
  );
  const yearTransactions = useYearTransactions(year, scope === "year");
  const rangeTransactions = useTransactionsBetween(
    rangeBounds.start,
    rangeBounds.endExclusive,
    scope === "range",
  );
  const historyTransactions = useTransactionsBetween(
    `${LEDGER_START_YEAR}-01-01`,
    "2100-01-01",
    scope === "all",
  );

  const previousMonthRef = useMemo(
    () => shiftYearMonth(year, month, -1),
    [year, month],
  );
  const previousMonthTransactions = useMonthTransactions(
    previousMonthRef.year,
    previousMonthRef.month,
    scope === "month",
  );
  const previousYearTransactions = useYearTransactions(
    year - 1,
    scope === "year",
  );

  const isCurrentMonth = year === nowYear && month === nowMonth;
  const isCurrentYear = year === nowYear;
  const periodTransactions =
    scope === "month"
      ? monthTransactions
      : scope === "year"
        ? yearTransactions
        : scope === "range"
          ? rangeTransactions
          : historyTransactions;
  const monthCounted = useMemo(
    () =>
      isCurrentMonth
        ? throughToday(monthTransactions, today)
        : monthTransactions,
    [isCurrentMonth, monthTransactions, today],
  );
  // A year or range that has begun counts up to today. One that lies wholly
  // ahead shows what is entered already, like its months and its budget do.
  const notBegun =
    (scope === "year" && year > nowYear) ||
    (scope === "range" && rangeBounds.start > today);
  const scopedCounted = useMemo(
    () => (notBegun ? periodTransactions : throughToday(periodTransactions, today)),
    [notBegun, periodTransactions, today],
  );
  const activeTransactions =
    scope === "month" ? monthCounted : scopedCounted;
  const previousMonthCutoffDay = Math.min(
    Number(today.slice(8, 10)),
    daysInMonth(previousMonthRef.year, previousMonthRef.month),
  );
  const previousMonthCutoff = `${previousMonthRef.year}-${pad2(previousMonthRef.month)}-${pad2(previousMonthCutoffDay)}`;
  const previousYearCutoff = calendarDateInYear(year - 1, today);
  const previousTransactions = useMemo(
    () =>
      scope === "month"
        ? isCurrentMonth
          ? previousMonthTransactions.filter(
              (tx) => tx.date <= previousMonthCutoff,
            )
          : previousMonthTransactions
        : isCurrentYear
          ? previousYearTransactions.filter(
              (tx) => tx.date <= previousYearCutoff,
            )
          : previousYearTransactions,
    [
      scope,
      isCurrentMonth,
      previousMonthTransactions,
      previousMonthCutoff,
      isCurrentYear,
      previousYearTransactions,
      previousYearCutoff,
    ],
  );
  const later = laterNote(periodTransactions.length - activeTransactions.length);

  const summary = useMemo(
    () => monthSummary(activeTransactions),
    [activeTransactions],
  );
  const previousSummary = useMemo(
    () => monthSummary(previousTransactions),
    [previousTransactions],
  );
  const comparison = useMemo(
    () => compareSummaries(summary, previousSummary),
    [summary, previousSummary],
  );
  const discountSummary = useMemo(
    () => summarizeDiscounts(activeTransactions),
    [activeTransactions],
  );
  const stockPeriod = useMemo(() => {
    const next = shiftYearMonth(year, month, 1);
    const bounds =
      scope === "month"
        ? { start: `${year}-${pad2(month)}-01`, endExclusive: `${next.year}-${pad2(next.month)}-01` }
        : scope === "year"
          ? { start: `${year}-01-01`, endExclusive: `${year + 1}-01-01` }
          : scope === "range"
            ? { start: rangeBounds.start, endExclusive: rangeBounds.endExclusive }
            : {};
    return summarizeStockPeriod(
      withQuotePrices(holdings, twQuotes),
      stockTrades,
      { ...bounds, through: today },
      book?.stock_usd_twd_rate ?? 0,
    );
  }, [book?.stock_usd_twd_rate, holdings, stockTrades, scope, year, month, rangeBounds, today, twQuotes]);
  const expenseBreakdown = useMemo(
    () => categoryBreakdown(activeTransactions, categories, "expense"),
    [activeTransactions, categories],
  );
  const breakdown = useMemo(
    () => categoryBreakdown(activeTransactions, categories, pieKind),
    [activeTransactions, categories, pieKind],
  );
  const monthlyTotals = useMemo(
    () => monthlyTotalsForYear(scope === "year" ? activeTransactions : yearTransactions),
    [scope, activeTransactions, yearTransactions],
  );
  const historyYears = useMemo(
    () =>
      yearlyTotals(
        scope === "all" ? activeTransactions : [],
        LEDGER_START_YEAR,
        nowYear,
      ),
    [scope, activeTransactions, nowYear],
  );
  const rangeMonths = useMemo(() => {
    if (scope !== "range" || customRange.mode !== "month") return [];
    return monthlyTotalsForRange(
      activeTransactions,
      customRange.startYear,
      customRange.startMonth,
      customRange.endYear,
      customRange.endMonth,
    );
  }, [scope, customRange, activeTransactions]);

  const rangeYears = useMemo(() => {
    if (scope !== "range" || customRange.mode !== "year") return [];
    return yearlyTotals(
      activeTransactions,
      customRange.startYear,
      customRange.endYear,
    );
  }, [scope, customRange, activeTransactions]);

  const trendPoints = useMemo<TrendPoint[]>(() => {
    const yearPoint = (row: { year: number; income: number; expense: number }) => ({
      label: String(row.year),
      fullLabel: `${row.year} 年`,
      income: row.income,
      expense: row.expense,
    });
    if (scope === "month") {
      return monthDailySeries(dailyTrend(activeTransactions), year, month, today);
    }
    if (scope === "all") return fromFirstRecord(historyYears).map(yearPoint);
    if (scope === "year") {
      return withoutFuture(
        monthlyTotals.map((row) => ({ ...row, year })),
        today,
      ).map((row) => ({
        label: `${row.month}月`,
        fullLabel: `${year} 年 ${row.month} 月`,
        income: row.income,
        expense: row.expense,
      }));
    }
    // scope === "range"
    if (customRange.mode === "year") {
      return withoutFuture(rangeYears, today).map(yearPoint);
    }
    if (customRange.mode === "month") {
      if (rangeMonths.length === 1) {
        const [only] = rangeMonths;
        return monthDailySeries(
          dailyTrend(activeTransactions),
          only.year,
          only.month,
          today,
        );
      }
      return withoutFuture(rangeMonths, today).map((row) => ({
        label: row.label,
        fullLabel: `${row.year} 年 ${row.month} 月`,
        income: row.income,
        expense: row.expense,
      }));
    }
    return dateRangeSeries(
      dailyTrend(activeTransactions),
      customRange.dateFrom,
      customRange.dateTo,
      today,
    );
  }, [
    scope,
    activeTransactions,
    today,
    monthlyTotals,
    historyYears,
    rangeMonths,
    rangeYears,
    customRange.mode,
    customRange.dateFrom,
    customRange.dateTo,
    year,
    month,
  ]);

  const topExpense = expenseBreakdown[0];
  const topExpenseTitle =
    scope === "month"
      ? `${month} 月消費最多`
      : scope === "year"
        ? `${year} 年消費最多`
        : scope === "range"
          ? "區間消費最多"
          : "全部消費最多";
  const periodWord = scope === "month" ? "本月" : scope === "year" ? "本年" : "此期";
  const scopeWord = scope === "all" ? "累計" : periodWord;

  // /reports?scope=year&year=2025 (the year line on Home) or ?scope=month&year=2026&month=12 (the review card).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wantedScope = params.get("scope");
    if (wantedScope !== "year" && wantedScope !== "month") return;
    const wanted = Number(params.get("year"));
    const wantedMonth = Number(params.get("month"));
    // The query string exists only in the browser; keep the first render matching SSR.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setScope(wantedScope);
    if (wantedMonth >= 1 && wantedMonth <= 12) setMonth(wantedMonth);
    if (Number.isInteger(wanted) && wanted >= LEDGER_START_YEAR && wanted <= nowYear) {
      setYear(wanted);
    }
  }, [nowYear]);

  /** Drill into one month or year; the new report starts from its top. */
  function openPeriod(nextYear: number, nextMonth?: number) {
    setYear(nextYear);
    if (nextMonth) setMonth(nextMonth);
    setScope(nextMonth ? "month" : "year");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function shiftPeriod(delta: number) {
    if (scope === "month") {
      const shifted = shiftYearMonth(year, month, delta);
      const next = clampLedgerPeriod(shifted.year, shifted.month, endYear);
      setYear(next.year);
      setMonth(next.month);
      return;
    }
    setYear((value) => clampLedgerPeriod(value + delta, 1, endYear).year);
  }

  const hasPreviousPeriod =
    scope === "all" || scope === "range"
      ? false
      : scope === "month"
        ? previousMonthRef.year >= LEDGER_START_YEAR
        : year - 1 >= LEDGER_START_YEAR;

  const reviewTarget =
    scope === "month" || scope === "year"
      ? finishedReview({ year, month: scope === "month" ? month : undefined }, today)
      : null;

  const periodLabel =
    scope === "month"
      ? `${year} 年 ${month} 月`
      : scope === "year"
        ? `${year} 年`
        : scope === "range"
          ? rangeBounds.label
          : `${LEDGER_START_YEAR} 年至今`;
  const previousLabel =
    scope === "month"
      ? isCurrentMonth
        ? `${previousMonthRef.year} 年 ${previousMonthRef.month} 月 1–${previousMonthCutoffDay} 日`
        : `${previousMonthRef.year} 年 ${previousMonthRef.month} 月`
      : isCurrentYear
        ? `${year - 1} 年 1 月 1 日–${Number(previousYearCutoff.slice(5, 7))} 月 ${Number(previousYearCutoff.slice(8, 10))} 日`
        : `${year - 1} 年`;

  return (
    <AppShell title="報表">
      {review ? <ReviewSheet periods={[review]} onClose={() => setReview(null)} /> : null}
      {!ready ? (
        <div className="space-y-4">
          <CardSkeleton lines={2} />
          <ListSkeleton rows={4} />
        </div>
      ) : (
        <div className="space-y-4">
          <AssetCard quotes={twQuotes} />

          <div className="grid grid-cols-4 gap-1 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-1">
            {(
              [
                { id: "month", label: "月報表" },
                { id: "year", label: "年報表" },
                { id: "range", label: "區間" },
                { id: "all", label: "全部" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setScope(option.id)}
                aria-pressed={scope === option.id}
                className={[
                  "min-h-11 rounded-xl px-2 py-2 text-xs transition sm:text-sm",
                  scope === option.id
                    ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs"
                    : "border border-[#E2E8F0] bg-white/80 text-[#556377] hover:text-[#1E293B] font-medium",
                ].join(" ")}
              >
                {option.label}
              </button>
            ))}
          </div>

          {/* Investments first: the user checks them before the period totals. */}
          <StockReportCard
            summary={stockPeriod}
            scopeWord={scopeWord}
            currency={currency}
            quotes={twQuotes}
            usdTwdRate={book?.stock_usd_twd_rate ?? 0}
          />

          {isUnread(periodTransactions) ? (
            <ListSkeleton rows={4} />
          ) : (
          <>
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4">
            {scope === "all" ? (
              <div className="mb-3 text-center">
                <p className="text-sm font-semibold tracking-wide text-[var(--ink)]">
                  {periodLabel}
                </p>
                <p className="text-[11px] text-[var(--muted)]">從開始記帳到今天</p>
                {later ? (
                  <p className="text-[11px] text-[var(--muted)]">{later}</p>
                ) : null}
              </div>
            ) : scope === "range" ? (
              <div className="mb-3 text-center">
                <button
                  type="button"
                  onClick={() => setRangePickerOpen(true)}
                  aria-label="調整報表區間"
                  className="inline-flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 min-h-11 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3.5 py-1.5 text-sm font-semibold tracking-wide text-[var(--ink)] shadow-xs active:bg-[var(--surface)]"
                >
                  <span>{periodLabel}</span>
                  <span className="text-[11px] text-[var(--accent)] font-medium">調整區間 ▾</span>
                </button>
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 px-1">
                  {[
                    {
                      label: "今年至今",
                      range: {
                        mode: "date" as const,
                        startYear: nowYear,
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: nowMonth,
                        dateFrom: `${nowYear}-01-01`,
                        dateTo: today,
                      },
                    },
                    {
                      label: "上半年",
                      range: {
                        mode: "month" as const,
                        startYear: nowYear,
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: 6,
                        dateFrom: `${nowYear}-01-01`,
                        dateTo: `${nowYear}-06-30`,
                      },
                    },
                    {
                      label: "下半年",
                      range: {
                        mode: "month" as const,
                        startYear: nowYear,
                        startMonth: 7,
                        endYear: nowYear,
                        endMonth: 12,
                        dateFrom: `${nowYear}-07-01`,
                        dateTo: `${nowYear}-12-31`,
                      },
                    },
                    {
                      label: "近 3 個月",
                      range: {
                        mode: "month" as const,
                        startYear: nowMonth >= 3 ? nowYear : nowYear - 1,
                        startMonth: nowMonth >= 3 ? nowMonth - 2 : 12 + (nowMonth - 2),
                        endYear: nowYear,
                        endMonth: nowMonth,
                        dateFrom: "",
                        dateTo: "",
                      },
                    },
                    {
                      label: "近 6 個月",
                      range: {
                        mode: "month" as const,
                        startYear: nowMonth >= 6 ? nowYear : nowYear - 1,
                        startMonth: nowMonth >= 6 ? nowMonth - 5 : 12 + (nowMonth - 5),
                        endYear: nowYear,
                        endMonth: nowMonth,
                        dateFrom: "",
                        dateTo: "",
                      },
                    },
                    {
                      label: "近 3 年",
                      range: {
                        mode: "year" as const,
                        startYear: Math.max(LEDGER_START_YEAR, nowYear - 2),
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: 12,
                        dateFrom: "",
                        dateTo: "",
                      },
                    },
                  ].map((chip) => {
                    const isSelected =
                      chip.range.mode === customRange.mode &&
                      (chip.range.mode === "year"
                        ? customRange.startYear === chip.range.startYear &&
                          customRange.endYear === chip.range.endYear
                        : chip.range.mode === "date"
                          ? customRange.dateFrom === chip.range.dateFrom &&
                            customRange.dateTo === chip.range.dateTo
                          : customRange.startYear === chip.range.startYear &&
                            customRange.startMonth === chip.range.startMonth &&
                            customRange.endYear === chip.range.endYear &&
                            customRange.endMonth === chip.range.endMonth);
                    return (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={() => setCustomRange(chip.range)}
                        aria-pressed={isSelected}
                        className={[
                          "tap-area inline-flex min-h-9 items-center rounded-lg px-3 text-xs transition active:opacity-80",
                          isSelected
                            ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs"
                            : "border border-[#E2E8F0] bg-white/80 text-[#556377] hover:text-[#1E293B] font-medium",
                        ].join(" ")}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>
                {later ? (
                  <p className="mt-1 text-[11px] text-[var(--muted)]">{later}</p>
                ) : null}
              </div>
            ) : (
            <div className="mb-3 flex items-start justify-between gap-1">
              <HoldStepButton
                ariaLabel={scope === "month" ? "上一個月" : "上一年"}
                title={scope === "month" ? "上一個月，長按跳一年" : "上一年，長按跳五年"}
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)]"
                onStep={() => shiftPeriod(-1)}
                onHold={() => shiftPeriod(scope === "month" ? -12 : -5)}
              >
                ‹
              </HoldStepButton>
              <div className="min-w-0 text-center">
                <PeriodJump
                  year={year}
                  month={month}
                  scope={scope}
                  onChange={(nextYear, nextMonth) => {
                    const next = clampLedgerPeriod(nextYear, nextMonth, endYear);
                    setYear(next.year);
                    if (scope === "month") setMonth(next.month);
                  }}
                />
                {scope === "month" && !isCurrentMonth ? (
                  <button
                    type="button"
                    onClick={() => {
                      setYear(nowYear);
                      setMonth(nowMonth);
                    }}
                    className="tap-area inline-flex min-h-9 items-center px-3 text-[11px] text-[var(--accent)] underline-offset-2 hover:underline"
                  >
                    回到本月
                  </button>
                ) : null}
                {scope === "year" && !isCurrentYear ? (
                  <button
                    type="button"
                    onClick={() => setYear(nowYear)}
                    className="tap-area inline-flex min-h-9 items-center px-3 text-[11px] text-[var(--accent)] underline-offset-2 hover:underline"
                  >
                    回到今年
                  </button>
                ) : null}
                {later ? (
                  <p className="text-[11px] text-[var(--muted)]">{later}</p>
                ) : null}
              </div>
              <HoldStepButton
                ariaLabel={scope === "month" ? "下一個月" : "下一年"}
                title={scope === "month" ? "下一個月，長按跳一年" : "下一年，長按跳五年"}
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)]"
                onStep={() => shiftPeriod(1)}
                onHold={() => shiftPeriod(scope === "month" ? 12 : 5)}
              >
                ›
              </HoldStepButton>
            </div>
            )}
            <SimpleSummary
              summary={summary}
              currency={currency}
              heldMode={scope === "month" ? "period" : "outstanding"}
              periodLabel={periodWord}
            />
            {reviewTarget && reviewTarget.year >= LEDGER_START_YEAR ? (
              <button
                type="button"
                onClick={() => setReview(reviewTarget)}
                className="mt-3 min-h-11 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]"
              >
                看 {reviewLabel(reviewTarget)}回顧
              </button>
            ) : null}
          </section>

          {/* Same heading-above-card shape on both sides, so the pair lines up on wide screens. */}
          <div className="grid gap-4 md:grid-cols-2">
          {hasPreviousPeriod ? (
            <section className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-sm font-semibold text-[var(--ink)]">
                  與上期比較
                </h2>
                <p className="text-[11px] text-[var(--muted)]">
                  對比 {previousLabel}
                </p>
              </div>
              <div className="grid flex-1 grid-cols-2 gap-2">
                <DeltaCard
                  label={`支出${comparisonNote(comparison)}`}
                  delta={comparison.expenseDelta}
                  percent={comparison.expensePercent}
                  hasCurrent={summary.selfPay > 0}
                  previous={comparison.previousExpense}
                  positiveIsGood={false}
                  currency={currency}
                />
                <DeltaCard
                  label="收入"
                  delta={comparison.incomeDelta}
                  percent={comparison.incomePercent}
                  hasCurrent={summary.income > 0}
                  previous={previousSummary.income}
                  positiveIsGood
                  currency={currency}
                />
              </div>
            </section>
          ) : null}

          <section className={`flex flex-col gap-2 ${hasPreviousPeriod ? "" : "md:col-span-2"}`}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold text-[var(--ink)]">
                {periodWord}折抵
              </h2>
              <p className="text-right text-[11px] tabular-nums text-[var(--muted)]">
                {discountSummary.count > 0
                  ? `共 ${discountSummary.count} 筆 · 原價 ${formatMoney(discountSummary.originalTotal, currency)}`
                  : "尚無折抵紀錄"}
              </p>
            </div>
            <div className="flex flex-1 flex-col justify-center rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
            <p className="text-lg font-semibold tabular-nums text-[#15803D]">
              {formatMoney(discountSummary.total, currency)}
            </p>
            {discountSummary.bySource.length > 0 ? (
              <ul className="mt-3 space-y-2 border-t border-[var(--line)] pt-2.5">
                {discountSummary.bySource.map((item) => (
                  <li key={item.source} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-[var(--ink)]">
                        {item.source}
                        <span className="ml-1.5 text-[11px] font-normal text-[var(--muted)]">
                          {item.count} 筆
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-[#15803D]">
                        {formatMoney(item.amount, currency)}
                        <span className="ml-1 text-[10px] font-normal text-[var(--muted)]">
                          ({item.percent.toFixed(0)}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--paper)]">
                      <div
                        className="h-full rounded-full bg-[#16A34A]"
                        style={{ width: `${Math.max(item.percent, 3)}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            </div>
          </section>
          </div>

          {topExpense ? (
            <button
              type="button"
              onClick={() => setDetail({ ...topExpense, kind: "expense" })}
              aria-label={`${topExpenseTitle}：${topExpense.name}，看明細`}
              className="w-full rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4 text-left transition hover:bg-white active:bg-[var(--paper)]"
            >
              <p className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--accent)]">
                <span>{topExpenseTitle}</span>
                <svg aria-hidden className="h-3.5 w-3.5 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
              </p>
              <div className="mt-2 flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-lg font-semibold text-[var(--ink)]">
                    {topExpense.name}
                  </p>
                  <p className="mt-1 text-sm text-[var(--muted)]">
                    占支出 {topExpense.percent.toFixed(1)}%
                  </p>
                  {topExpense.treatAmount ? (
                    <p className="mt-1 text-xs font-medium text-rose-700">
                      含請客 {formatMoney(topExpense.treatAmount, currency)}
                    </p>
                  ) : null}
                </div>
                <p className="shrink-0 text-lg font-semibold tabular-nums text-rose-700">
                  {formatMoney(topExpense.amount, currency)}
                </p>
              </div>
            </button>
          ) : null}

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-[var(--ink)]">收支趨勢</h2>
            <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-2 py-3 sm:px-3">
              <TrendLineChart
                points={trendPoints}
                currency={currency}
                emptyLabel={
                  scope === "month"
                    ? "此月份尚無收支資料"
                    : scope === "year"
                      ? "此年度尚無收支資料"
                      : "尚無收支資料"
                }
              />
            </div>
          </section>

          {scope === "all" ? (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">各年收支</h2>
              <YearTotalsList
                rows={historyYears}
                currency={currency}
                onSelect={(selected) => openPeriod(selected)}
              />
            </section>
          ) : null}

          {scope === "year" ? (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">各月收支</h2>
              <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-2 py-3 sm:px-3">
                <YearBarChart months={monthlyTotals} currency={currency} />
                <div className="mt-3 grid grid-cols-4 gap-1.5 px-1 sm:grid-cols-6">
                  {monthlyTotals.map((row) => (
                    <button
                      type="button"
                      key={row.month}
                      onClick={() => openPeriod(year, row.month)}
                      className="flex min-h-11 items-center justify-center rounded-lg border border-[var(--line)]/60 bg-[var(--paper)]/60 text-xs font-medium text-[var(--ink)] transition active:bg-[var(--paper)]"
                      aria-label={`查看 ${year} 年 ${row.month} 月報表`}
                    >
                      {row.month}月
                    </button>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          {scope === "range" && customRange.mode === "month" && rangeMonths.length > 1 ? (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">各月收支</h2>
              <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-2 py-3 sm:px-3">
                <YearBarChart months={rangeMonths} currency={currency} />
                <div className="mt-3 flex flex-wrap gap-1.5 px-1">
                  {rangeMonths.map((row) => (
                    <button
                      type="button"
                      key={`${row.year}-${row.month}`}
                      onClick={() => openPeriod(row.year, row.month)}
                      className="flex min-h-11 items-center justify-center rounded-lg border border-[var(--line)]/60 bg-[var(--paper)]/60 px-3 text-xs font-medium text-[var(--ink)] transition active:bg-[var(--paper)]"
                      aria-label={`查看 ${row.label} 報表`}
                    >
                      {row.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          {scope === "range" && customRange.mode === "year" ? (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">各年收支</h2>
              <YearTotalsList
                rows={rangeYears}
                currency={currency}
                onSelect={(selected) => openPeriod(selected)}
              />
            </section>
          ) : null}

          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-[var(--ink)]">分類占比</h2>
              <div className="flex gap-1.5">
                {(
                  [
                    { id: "expense", label: "支出" },
                    { id: "income", label: "收入" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setPieKind(option.id)}
                    aria-pressed={pieKind === option.id}
                    className={[
                      "tap-area min-h-9 rounded-lg px-3.5 text-xs transition",
                      pieKind === option.id
                        ? option.id === "expense"
                          ? "border-2 border-[#FCA5A5] bg-[#FEF2F2] font-bold text-[#DC2626] shadow-2xs"
                          : "border-2 border-[#86EFAC] bg-[#F0FDF4] font-bold text-[#15803D] shadow-2xs"
                        : "border border-[#E2E8F0] bg-white/80 text-[#556377] hover:text-[#1E293B] font-medium",
                    ].join(" ")}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <CategoryPieChart
              items={breakdown}
              currency={currency}
              totalLabel={pieKind === "expense" ? "總支出" : "總收入"}
              onSelect={(item) => setDetail({ ...item, kind: pieKind })}
              emptyLabel={
                pieKind === "expense"
                  ? "此期間尚無支出分類資料"
                  : "此期間尚無收入分類資料"
              }
            />
          </section>
          </>
          )}
        </div>
      )}

      {detail ? (
        <CategoryDetailSheet
          categoryId={detail.categoryId}
          categoryName={detail.name}
          color={detail.color}
          kind={detail.kind}
          categories={categories}
          transactions={activeTransactions}
          currency={currency}
          periodLabel={periodLabel}
          onClose={() => setDetail(null)}
        />
      ) : null}

      <RangePickerSheet
        open={rangePickerOpen}
        range={customRange}
        onClose={() => setRangePickerOpen(false)}
        onChange={(next) => setCustomRange(next)}
      />
    </AppShell>
  );
}

function DeltaCard({
  label,
  delta,
  percent,
  hasCurrent,
  previous,
  positiveIsGood,
  currency,
}: {
  label: string;
  delta: number;
  percent: number;
  hasCurrent: boolean;
  previous: number;
  positiveIsGood: boolean;
  currency?: MoneyCurrency;
}) {
  const flat = Math.abs(delta) < 0.005;
  const up = delta > 0;
  const noCurrent = !hasCurrent;
  const noPrevious = previous <= 0;
  const good = positiveIsGood ? up : !up;
  const tone =
    noPrevious || noCurrent || flat
      ? "text-[var(--muted)]"
      : good
        ? "text-emerald-700"
        : "text-rose-700";
  // With no previous period the delta is just this period's total, so a
  // leading mark reads like a change. Show no marker then, nor when flat.
  const arrow = noPrevious || noCurrent || flat ? null : up ? "▲" : "▼";

  return (
    <div className="flex min-w-0 flex-col justify-center rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3">
      <p className="text-[11px] text-[var(--muted)]">{label}</p>
      <p className={`mt-1 flex items-baseline gap-1 text-sm font-semibold ${tone}`}>
        {arrow ? <span aria-hidden>{arrow}</span> : null}
        <span className="truncate tabular-nums">
          {formatMoney(Math.abs(delta), currency)}
        </span>
      </p>
      <p className="mt-1 text-[11px] text-[var(--muted)]">
        {noCurrent ? (
          "尚無本期資料"
        ) : noPrevious ? (
          "上期無資料"
        ) : (
          <span className="tabular-nums">
            {flat ? "持平" : `${up ? "+" : MINUS}${Math.abs(percent).toFixed(1)}%`}
          </span>
        )}
      </p>
    </div>
  );
}

function YearTotalsList({
  rows,
  currency,
  onSelect,
}: {
  rows: { year: number; income: number; expense: number }[];
  currency?: MoneyCurrency;
  onSelect: (year: number) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
      <div className="flex items-center gap-3 border-b border-[var(--line)] bg-[var(--paper)]/50 px-4 py-1.5 text-[11px] text-[var(--muted)]">
        <span className="w-14 shrink-0">年度</span>
        <span className="flex-1 text-right">支出</span>
        <span className="flex-1 text-right">收入</span>
        <span className="w-3.5 shrink-0" aria-hidden />
      </div>
      <ul>
        {[...rows].reverse().map((row) => (
          <li key={row.year} className="border-t border-[var(--line)] first:border-t-0">
            <button
              type="button"
              onClick={() => onSelect(row.year)}
              aria-label={`查看 ${row.year} 年報表`}
              className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left transition hover:bg-white active:bg-[var(--paper)]"
            >
              <span className="w-14 shrink-0 text-sm font-medium tabular-nums text-[var(--ink)]">
                {row.year}
              </span>
              <span className="min-w-0 flex-1 truncate text-right text-sm tabular-nums text-rose-700">
                {formatMoney(row.expense, currency)}
              </span>
              <span className="min-w-0 flex-1 truncate text-right text-sm tabular-nums text-emerald-700">
                {formatMoney(row.income, currency)}
              </span>
              <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
