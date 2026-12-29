import { categoryBreakdown, compareSummaries, monthSummary, monthlyTotalsForYear } from "@/lib/db/crud";
import { shiftYearMonth } from "@/lib/format";
import { comparisonNote, periodBalance, periodSpend } from "@/lib/summary-display";
import type { Category, Transaction } from "@/lib/types";

/** A finished month, or a finished year when `month` is absent. */
export type ReviewPeriod = { year: number; month?: number };

/** localStorage: the month (YYYY-MM) whose review card was already closed on this device. */
export const REVIEW_SEEN_KEY = "record_review_seen";

const pad2 = (value: number) => String(value).padStart(2, "0");

/** The last finished month; the last finished year when `scope` is year. */
function lastFinished(today: string, scope: "month" | "year"): ReviewPeriod {
  const year = Number(today.slice(0, 4));
  if (scope === "year") return { year: year - 1 };
  return shiftYearMonth(year, Number(today.slice(5, 7)), -1);
}

/** Cards for the first visit of a month. January shows the year, with December beside it. */
export function dueReviews(today: string, seen: string | null): ReviewPeriod[] {
  if (seen === today.slice(0, 7)) return [];
  const month = lastFinished(today, "month");
  return month.month === 12 ? [{ year: month.year }, month] : [month];
}

/** The selected report period once it is over, otherwise the last one that is. */
export function finishedReview(period: ReviewPeriod, today: string): ReviewPeriod {
  return reviewBounds(period).endExclusive <= today
    ? period
    : lastFinished(today, period.month ? "month" : "year");
}

export function reviewBounds({ year, month }: ReviewPeriod) {
  if (!month) return { previousStart: `${year - 1}-01-01`, start: `${year}-01-01`, endExclusive: `${year + 1}-01-01` };
  const first = (delta: number) => {
    const shifted = shiftYearMonth(year, month, delta);
    return `${shifted.year}-${pad2(shifted.month)}-01`;
  };
  return { previousStart: first(-1), start: first(0), endExclusive: first(1) };
}

export const reviewLabel = ({ year, month }: ReviewPeriod) => (month ? `${year} 年 ${month} 月` : `${year} 年`);

/** `transactions`: everything from `previousStart` up to `endExclusive`. */
export function buildReview(period: ReviewPeriod, transactions: Transaction[], categories: Category[]) {
  const { previousStart, start, endExclusive } = reviewBounds(period);
  const entries = transactions.filter((tx) => tx.type === "expense" || tx.type === "income");
  const current = transactions.filter((tx) => tx.date >= start && tx.date < endExclusive);
  const previous = transactions.filter((tx) => tx.date >= previousStart && tx.date < start);
  const summary = monthSummary(current);
  const comparison = compareSummaries(summary, monthSummary(previous));
  const hasPrevious = entries.some((tx) => tx.date < start);
  // Recording that began halfway through the earlier period would make this one look expensive.
  const fullPrevious = entries.some(
    (tx) => tx.date < (period.month ? `${previousStart.slice(0, 8)}08` : `${period.year - 1}-02-01`),
  );
  const spendDays = new Set(current.filter((tx) => tx.type === "expense").map((tx) => tx.date)).size;
  const months = period.month
    ? []
    : monthlyTotalsForYear(current)
        .filter((row) => row.expense > 0)
        .sort((a, b) => b.expense - a.expense);
  return {
    count: entries.filter((tx) => tx.date >= start && tx.date < endExclusive).length,
    spend: periodSpend(summary),
    income: summary.income,
    balance: periodBalance(summary),
    /** Same measure as 與上期比較 on the report; null without a complete earlier period that has spending. */
    spendDelta: fullPrevious && comparison.previousExpense > 0 ? comparison.expenseDelta : null,
    spendDeltaNote: comparisonNote(comparison),
    top: categoryBreakdown(current, categories, "expense").filter((row) => row.amount > 0).slice(0, 3),
    /** Days without spending; unknown when recording only started this month. */
    quietDays:
      period.month && hasPrevious
        ? new Date(period.year, period.month, 0).getDate() - spendDays
        : null,
    mostMonth: months.length >= 3 ? months[0] : null,
    leastMonth: months.length >= 3 ? months[months.length - 1] : null,
  };
}
