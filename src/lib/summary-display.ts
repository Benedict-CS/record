import type { PeriodSummary, SummaryComparison } from "@/lib/types";

/** Money the person actually spent: expenses after received reimbursements. */
export function periodSpend(summary: Pick<PeriodSummary, "selfPay">): number {
  return summary.selfPay;
}

/**
 * Shown balance: income minus spend.
 * `PeriodSummary.net` stays income minus full cash expense so salary is not double-counted.
 */
export function periodBalance(
  summary: Pick<PeriodSummary, "income" | "selfPay">,
): number {
  return summary.income - summary.selfPay;
}

/** The word for `periodBalance`, the same wherever a month, year or range shows it. */
export function balanceLabel(balance: number): string {
  return balance >= 0 ? "存下" : "透支";
}

/**
 * Goes behind every compared spending amount. The shown 支出 still contains
 * 待報銷, so without these words the difference would not match the two totals.
 */
export function comparisonNote(
  comparison: Pick<SummaryComparison, "excludesPending">,
): string {
  return comparison.excludesPending ? "（不含待報銷）" : "";
}

/**
 * The running month and year count up to today. Entries already dated later are
 * on the same page, so a total without them says how many it leaves out.
 */
export function laterNote(count: number): string {
  return count > 0 ? `不含今天之後先入帳的 ${count} 筆` : "";
}

/** Portion of cash expense already removed from spend by 銷帳. */
export function reimbursedAmount(
  summary: Pick<PeriodSummary, "reimbursableReceived">,
): number {
  return summary.reimbursableReceived;
}
