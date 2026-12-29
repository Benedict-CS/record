import { formatMoney, type MoneyCurrency } from "./format";
import type { Budget } from "./types";

export type BudgetSource =
  | "explicit"
  | "carried"
  | "derived_from_year"
  | "derived_from_month"
  | "category_sum"
  | "none";

export interface EffectiveBudget {
  amount: number;
  source: BudgetSource;
  isFallback: boolean;
  sourceAmount?: number;
  badgeText?: string;
  noteText?: string;
}

export interface MonthlyAllowanceInfo {
  baseMonthly: number;
  remainingMonths: number;
  remainingBudget: number;
  remainingMonthly: number | null;
  text: string;
}

/**
 * A year without its own amount uses the latest earlier one, from this year
 * on. Budgets typed in for older years were history and are never carried.
 */
export const BUDGET_CARRY_FROM_YEAR = 2026;

/**
 * Two devices can each create the same budget (same year, month and
 * category) before they sync; both rows survive with different ids. Keep only
 * the newest per slot so lookups are stable and month sums do not double.
 */
export function latestBudgetPerSlot<
  T extends Pick<Budget, "category_id" | "year" | "month" | "updated_at">,
>(budgets: readonly T[]): T[] {
  const bySlot = new Map<string, T>();
  for (const row of budgets) {
    const key = `${row.year}|${row.month}|${row.category_id ?? ""}`;
    const kept = bySlot.get(key);
    if (!kept || Date.parse(row.updated_at) > Date.parse(kept.updated_at)) {
      bySlot.set(key, row);
    }
  }
  return [...bySlot.values()];
}

/** The columns the calculations need; the server reads only these. */
export type BudgetRow = Pick<Budget, "category_id" | "year" | "month" | "amount" | "updated_at">;

interface BudgetQuery {
  categoryId: string | null;
  /** Live rows of `year` and the years before it. */
  budgets: readonly BudgetRow[];
  year: number;
  categoryBudgetsSum?: number;
  currency?: MoneyCurrency;
}

interface YearAmount {
  amount: number;
  year: number;
}

const appliesTo = (rowYear: number, year: number) =>
  rowYear === year || (rowYear < year && rowYear >= BUDGET_CARRY_FROM_YEAR);

/**
 * The latest annual row that applies to `year`. Amount 0 is a row too:「今年
 * 不設」, saved when a carried amount is cleared, so it does not come back.
 */
function annualRow(rows: readonly BudgetRow[], categoryId: string | null, year: number) {
  let latest: BudgetRow | null = null;
  for (const row of rows) {
    if (row.month !== 0 || row.category_id !== categoryId || !appliesTo(row.year, year)) continue;
    if (!latest || row.year > latest.year) latest = row;
  }
  return latest;
}

/** One year's month amounts, annualized. */
function yearFromMonths(
  rows: readonly BudgetRow[],
  categoryId: string | null,
  year: number,
): YearAmount | null {
  const months = rows.filter(
    (row) => row.year === year && row.month > 0 && row.category_id === categoryId && row.amount > 0,
  );
  if (months.length === 0) return null;
  const sum = months.reduce((total, row) => total + row.amount, 0);
  return { amount: months.length === 12 ? sum : Math.round((sum / months.length) * 12), year };
}

/** The same from the latest earlier year that had month amounts. */
function earlierYearFromMonths(
  rows: readonly BudgetRow[],
  categoryId: string | null,
  year: number,
): YearAmount | null {
  for (let earlier = year - 1; earlier >= BUDGET_CARRY_FROM_YEAR; earlier -= 1) {
    const found = yearFromMonths(rows, categoryId, earlier);
    if (found) return found;
  }
  return null;
}

/**
 * Resolves the effective monthly budget for a category (or overall):
 * 1. Explicit monthly budget (if set)
 * 2. Annual budget / 12, this year's or the one carried from an earlier year
 * 3. Overall only: sum of effective category monthly budgets
 */
export function resolveEffectiveMonthBudget(
  params: BudgetQuery & { month: number },
): EffectiveBudget {
  const { categoryId, year, month, categoryBudgetsSum, currency } = params;
  const rows = latestBudgetPerSlot(params.budgets);

  const explicit = rows.find(
    (row) => row.year === year && row.month === month && row.category_id === categoryId && row.amount > 0,
  );
  if (explicit) {
    return {
      amount: explicit.amount,
      source: "explicit",
      isFallback: false,
      noteText: `折合整年約 ${formatMoney(explicit.amount * 12, currency)}`,
    };
  }

  const fromYear = (annual: YearAmount): EffectiveBudget => {
    const derived = Math.round(annual.amount / 12);
    return {
      amount: derived,
      source: "derived_from_year",
      isFallback: true,
      sourceAmount: annual.amount,
      badgeText: "年折算",
      noteText: `由${annual.year === year ? "" : ` ${annual.year} 年的`}年預算 ${formatMoney(annual.amount, currency)} 折算（平均 ${formatMoney(derived, currency)}/月）`,
    };
  };

  const annual = annualRow(rows, categoryId, year);
  if (annual && annual.amount > 0) return fromYear(annual);

  if (categoryId === null && categoryBudgetsSum && categoryBudgetsSum > 0) {
    return {
      amount: categoryBudgetsSum,
      source: "category_sum",
      isFallback: true,
      badgeText: "分類加總",
      noteText: `由各分類月預算加總`,
    };
  }

  const earlier = annual ? null : earlierYearFromMonths(rows, categoryId, year);
  if (earlier) return fromYear(earlier);

  return { amount: 0, source: "none", isFallback: false };
}

/**
 * Resolves the effective annual budget for a category (or overall):
 * 1. Annual budget (month = 0), this year's or the one carried from an earlier year
 * 2. Overall only: sum of effective category annual budgets (beats single-month extrapolation)
 * 3. Annualized from the month budgets of this year, else of an earlier year
 */
export function resolveEffectiveYearBudget(params: BudgetQuery): EffectiveBudget {
  const { categoryId, year, categoryBudgetsSum, currency } = params;
  const rows = latestBudgetPerSlot(params.budgets);

  const carried = (from: YearAmount): EffectiveBudget => ({
    amount: from.amount,
    source: "carried",
    isFallback: false,
    badgeText: `沿用 ${from.year} 年`,
  });

  const annual = annualRow(rows, categoryId, year);
  if (annual && annual.amount > 0) {
    return annual.year === year
      ? { amount: annual.amount, source: "explicit", isFallback: false }
      : carried(annual);
  }

  if (categoryId === null && categoryBudgetsSum && categoryBudgetsSum > 0) {
    return {
      amount: categoryBudgetsSum,
      source: "category_sum",
      isFallback: true,
      badgeText: "分類加總",
      noteText: `由各分類年預算加總`,
    };
  }

  const derived = yearFromMonths(rows, categoryId, year);
  if (derived) {
    const avgMonthly = Math.round(derived.amount / 12);
    return {
      amount: derived.amount,
      source: "derived_from_month",
      isFallback: true,
      sourceAmount: avgMonthly,
      badgeText: "月推算",
      noteText: `由月預算推算（平均 ${formatMoney(avgMonthly, currency)}/月 × 12）`,
    };
  }

  const earlier = annual ? null : earlierYearFromMonths(rows, categoryId, year);
  if (earlier) return carried(earlier);

  return { amount: 0, source: "none", isFallback: false };
}

/** Whether an earlier year's amount would show if `year` had no row of its own. */
export function wouldCarryBudget(
  budgets: readonly BudgetRow[],
  categoryId: string | null,
  year: number,
): boolean {
  const earlier = budgets.filter((row) => row.year < year);
  return resolveEffectiveYearBudget({ categoryId, budgets: earlier, year }).source === "carried";
}

/** The whole month's budget: what the budget page shows and the reminders compare with. */
export function monthBudgetTotal(params: {
  budgets: readonly BudgetRow[];
  /** Live expense categories. */
  categoryIds: readonly string[];
  year: number;
  month: number;
}): number {
  const { categoryIds, ...query } = params;
  const categoryBudgetsSum = categoryIds.reduce(
    (sum, categoryId) => sum + resolveEffectiveMonthBudget({ ...query, categoryId }).amount,
    0,
  );
  return resolveEffectiveMonthBudget({ ...query, categoryId: null, categoryBudgetsSum }).amount;
}

/**
 * Calculates monthly allowance and remaining monthly pace for annual budget.
 */
export function calculateMonthlyAllowance(params: {
  annualBudgetAmount: number;
  spentSoFar: number;
  year: number;
  currentYear: number;
  currentMonth: number;
  currency?: MoneyCurrency;
}): MonthlyAllowanceInfo | null {
  const { annualBudgetAmount, spentSoFar, year, currentYear, currentMonth, currency } = params;

  if (annualBudgetAmount <= 0) return null;

  const baseMonthly = Math.round(annualBudgetAmount / 12);
  const remainingBudget = annualBudgetAmount - spentSoFar;

  if (year !== currentYear) {
    return {
      baseMonthly,
      remainingMonths: 0,
      remainingBudget,
      remainingMonthly: null,
      text: `折合每月約 ${formatMoney(baseMonthly, currency)}`,
    };
  }

  const remainingMonths = Math.max(1, 12 - currentMonth + 1);

  if (remainingBudget > 0) {
    const remainingMonthly = Math.round(remainingBudget / remainingMonths);
    const left = formatMoney(remainingMonthly, currency);
    const pace =
      remainingMonths === 1 ? `本月可花 ${left}` : `今年剩 ${remainingMonths} 個月，平均可花 ${left}/月`;
    return {
      baseMonthly,
      remainingMonths,
      remainingBudget,
      remainingMonthly,
      text: `折合每月約 ${formatMoney(baseMonthly, currency)} · ${pace}`,
    };
  }

  return {
    baseMonthly,
    remainingMonths,
    remainingBudget,
    remainingMonthly: 0,
    text: `折合每月約 ${formatMoney(baseMonthly, currency)} · 年度已超支，無剩餘月配額`,
  };
}
