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

/**
 * Goes behind every compared spending amount. The shown 支出 still contains
 * 待報銷, so without these words the difference would not match the two totals.
 */
export function comparisonNote(
  comparison: Pick<SummaryComparison, "excludesPending">,
): string {
  return comparison.excludesPending ? "（不含待報銷）" : "";
}

/** Portion of cash expense already removed from spend by 銷帳. */
export function reimbursedAmount(
  summary: Pick<PeriodSummary, "reimbursableReceived">,
): number {
  return summary.reimbursableReceived;
}
