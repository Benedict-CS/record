import {
  calculateMonthlyAllowance,
  latestBudgetPerSlot,
  monthBudgetTotal,
  resolveEffectiveMonthBudget,
  resolveEffectiveYearBudget,
  wouldCarryBudget,
} from "./budget-calc";
import type { Budget } from "./types";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

function mockBudget(partial: Partial<Budget>): Budget {
  return {
    id: "b-1",
    book_id: "book-1",
    user_id: "u-1",
    year: 2026,
    month: 11,
    category_id: null,
    amount: 1000,
    client_id: "c-1",
    sync_status: "synced",
    updated_at: "2026-11-14T00:00:00.000Z",
    deleted_at: null,
    ...partial,
  };
}

// 1. Month View: explicit monthly budget takes precedence
const explicitMonth = resolveEffectiveMonthBudget({
  categoryId: "cat-dining",
  budgets: [
    mockBudget({ category_id: "cat-dining", amount: 6000 }),
    mockBudget({ category_id: "cat-dining", month: 0, amount: 100000 }),
  ],
  year: 2026,
  month: 11,
  currency: "TWD",
});
assert(explicitMonth.amount === 6000, "explicit month budget is used");
assert(explicitMonth.source === "explicit", "source is explicit");
assert(explicitMonth.isFallback === false, "isFallback is false");
assert(explicitMonth.noteText?.includes("72,000"), "annualized note is shown");

// 2. Month View: fallback from annual budget (annual / 12)
const fallbackMonth = resolveEffectiveMonthBudget({
  categoryId: "cat-fun",
  budgets: [mockBudget({ category_id: "cat-fun", month: 0, amount: 50000 })], // no month budget set
  year: 2026,
  month: 11,
  currency: "TWD",
});
assert(fallbackMonth.amount === 4167, "50000 / 12 = 4167");
assert(fallbackMonth.source === "derived_from_year", "source is derived_from_year");
assert(fallbackMonth.isFallback === true, "isFallback is true");
assert(fallbackMonth.badgeText === "年折算", "badge text is 年折算");
assert(
  fallbackMonth.noteText === "由年預算 $50,000 折算（平均 $4,167/月）",
  "noteText formats correctly without double dollar sign",
);

// 3. Month View: overall budget fallback from category sum
const categorySumMonth = resolveEffectiveMonthBudget({
  categoryId: null,
  budgets: [],
  year: 2026,
  month: 11,
  categoryBudgetsSum: 35000,
  currency: "TWD",
});
assert(categorySumMonth.amount === 35000, "category sum is used for overall month");
assert(categorySumMonth.source === "category_sum", "source is category_sum");
assert(categorySumMonth.badgeText === "分類加總", "badge text is 分類加總");

// 4. Year View: explicit annual budget takes precedence
const explicitYear = resolveEffectiveYearBudget({
  categoryId: "cat-fun",
  budgets: [
    mockBudget({ category_id: "cat-fun", month: 0, amount: 50000 }),
    mockBudget({ category_id: "cat-fun", month: 11, amount: 10000 }),
  ],
  year: 2026,
  currency: "TWD",
});
assert(explicitYear.amount === 50000, "explicit year budget is used");
assert(explicitYear.source === "explicit", "source is explicit");
assert(explicitYear.isFallback === false, "isFallback is false");

// 5. Year View: fallback from monthly budgets (month * 12)
const fallbackYear = resolveEffectiveYearBudget({
  categoryId: "cat-breakfast",
  budgets: [mockBudget({ category_id: "cat-breakfast", month: 11, amount: 4500 })], // no annual budget
  year: 2026,
  currency: "TWD",
});
assert(fallbackYear.amount === 54000, "4500 * 12 = 54000");
assert(fallbackYear.source === "derived_from_month", "source is derived_from_month");
assert(fallbackYear.badgeText === "月推算", "badge text is 月推算");

// 6. Year View: overall budget fallback from category sum
const categorySumYear = resolveEffectiveYearBudget({
  categoryId: null,
  budgets: [],
  year: 2026,
  categoryBudgetsSum: 420000,
  currency: "TWD",
});
assert(categorySumYear.amount === 420000, "category sum is used for overall year");
assert(categorySumYear.source === "category_sum", "source is category_sum");
assert(categorySumYear.badgeText === "分類加總", "badge text is 分類加總");

// 6b. Year View: category sum takes precedence over annualized monthly overall budget
const categorySumWinsOverMonthExtrapolation = resolveEffectiveYearBudget({
  categoryId: null,
  // Suppose there is a monthly overall budget of 45,000 in November (which would be 540,000 if annualized)
  budgets: [mockBudget({ category_id: null, month: 11, amount: 45000 })],
  year: 2026,
  categoryBudgetsSum: 378300,
  currency: "TWD",
});
assert(
  categorySumWinsOverMonthExtrapolation.amount === 378300,
  "category sum 378300 must take precedence over month extrapolation 540000",
);
assert(
  categorySumWinsOverMonthExtrapolation.source === "category_sum",
  "source must be category_sum",
);
assert(
  categorySumWinsOverMonthExtrapolation.badgeText === "分類加總",
  "badge must be 分類加總",
);

// 7. Monthly allowance calculation for current year
const allowanceCurrent = calculateMonthlyAllowance({
  annualBudgetAmount: 50000,
  spentSoFar: 234,
  year: 2026,
  currentYear: 2026,
  currentMonth: 11,
  currency: "TWD",
});
assert(allowanceCurrent !== null, "allowance is not null");
assert(allowanceCurrent.baseMonthly === 4167, "base monthly is 4167");
assert(allowanceCurrent.remainingMonths === 2, "remaining months is 2 (Nov & Dec)");
assert(allowanceCurrent.remainingBudget === 49766, "remaining budget is 49766");
assert(allowanceCurrent.remainingMonthly === 24883, "remaining monthly is 24883");
assert(allowanceCurrent.text.includes("4,167"), "includes base monthly");
assert(allowanceCurrent.text.includes("24,883"), "includes dynamic remaining monthly");

// 8. Monthly allowance calculation for December
const allowanceDec = calculateMonthlyAllowance({
  annualBudgetAmount: 50000,
  spentSoFar: 30000,
  year: 2026,
  currentYear: 2026,
  currentMonth: 12,
  currency: "TWD",
});
assert(allowanceDec !== null, "dec allowance not null");
assert(allowanceDec.remainingMonths === 1, "remaining months is 1");
assert(allowanceDec.remainingMonthly === 20000, "remaining is 20000");
assert(allowanceDec.text.includes("本月可花 $20,000/月"), "shows 本月可花 for December");

// 9. Monthly allowance calculation when over budget
const allowanceOver = calculateMonthlyAllowance({
  annualBudgetAmount: 50000,
  spentSoFar: 55000,
  year: 2026,
  currentYear: 2026,
  currentMonth: 11,
  currency: "TWD",
});
assert(allowanceOver !== null, "allowance not null");
assert(allowanceOver.remainingMonthly === 0, "remaining is 0 when over");
assert(allowanceOver.text.includes("年度已超支"), "indicates over budget");

// 10. Monthly allowance calculation for past year
const allowancePast = calculateMonthlyAllowance({
  annualBudgetAmount: 60000,
  spentSoFar: 40000,
  year: 2025,
  currentYear: 2026,
  currentMonth: 11,
  currency: "TWD",
});
assert(allowancePast !== null, "past year allowance not null");
assert(allowancePast.baseMonthly === 5000, "base monthly is 5000");
assert(allowancePast.remainingMonths === 0, "remaining months is 0 for past year");

// 11. Duplicate rows for the same slot (two devices, before sync) keep the newest
const dupes = [
  mockBudget({ id: "old", month: 3, category_id: "cat-food", amount: 3000, updated_at: "2026-03-01T00:00:00.000Z" }),
  mockBudget({ id: "new", month: 3, category_id: "cat-food", amount: 5000, updated_at: "2026-03-02T00:00:00.000Z" }),
  mockBudget({ id: "other", month: 4, category_id: "cat-food", amount: 4000 }),
];
const kept = latestBudgetPerSlot(dupes);
assert(kept.length === 2, "one row per month+category");
assert(kept.some((b) => b.id === "new") && !kept.some((b) => b.id === "old"), "newest duplicate wins");

// 12. Year derived from month budgets does not double-count duplicates
const derivedNoDupes = resolveEffectiveYearBudget({
  categoryId: "cat-food",
  budgets: dupes,
  year: 2026,
  currency: "TWD",
});
assert(
  derivedNoDupes.amount === Math.round(((5000 + 4000) / 2) * 12),
  `duplicate month rows are not summed twice (got ${derivedNoDupes.amount})`,
);

// 13. Month view picks the newest of two duplicate explicit rows
const explicitDupe = resolveEffectiveMonthBudget({
  categoryId: "cat-food",
  budgets: dupes,
  year: 2026,
  month: 3,
  currency: "TWD",
});
assert(explicitDupe.amount === 5000, "newest explicit month budget is used");

// 14. A year without its own amount uses the last earlier one
const annual = (year: number, category_id: string | null, amount: number, extra: Partial<Budget> = {}) =>
  mockBudget({ year, month: 0, category_id, amount, ...extra });
const yearOf = (budgets: Budget[], year: number, categoryId: string | null = "food", categoryBudgetsSum = 0) =>
  resolveEffectiveYearBudget({ categoryId, budgets, year, categoryBudgetsSum, currency: "TWD" });
const monthOf = (budgets: Budget[], year: number, month: number, categoryId: string | null = "food") =>
  resolveEffectiveMonthBudget({ categoryId, budgets, year, month, currency: "TWD" });

const food2026 = annual(2026, "food", 54000);
const next = yearOf([food2026], 2027);
assert(next.amount === 54000 && next.source === "carried", "2027 uses 2026's amount");
assert(next.badgeText === "沿用 2026 年" && !next.isFallback, "the badge names the year");
assert(yearOf([food2026], 2026).source === "explicit", "2026 itself is unchanged");
assert(yearOf([food2026], 2029).badgeText === "沿用 2026 年", "it keeps going until it is replaced");
assert(yearOf([food2026], 2027, "other").source === "none", "other categories stay unset");
assert(yearOf([food2026], 2025).source === "none", "never back into an earlier year");

// A new amount replaces it from that year on, and leaves the old year alone.
const changed = [food2026, annual(2027, "food", 60000)];
assert(yearOf(changed, 2027).amount === 60000 && yearOf(changed, 2027).source === "explicit", "own amount wins");
assert(yearOf(changed, 2028).amount === 60000 && yearOf(changed, 2028).badgeText === "沿用 2027 年", "the newest is carried");
assert(yearOf(changed, 2026).amount === 54000, "2026 keeps its own");

// 0 = 今年不設: nothing comes back, this year or later.
const cleared = [food2026, annual(2027, "food", 0)];
assert(yearOf(cleared, 2027).source === "none" && yearOf(cleared, 2028).source === "none", "cleared stays cleared");
assert(monthOf(cleared, 2027, 1).source === "none", "also in the month view");
assert(yearOf([...cleared, annual(2028, "food", 1200)], 2029).amount === 1200, "until a new amount is set");
assert(
  yearOf([...cleared, mockBudget({ year: 2027, month: 2, category_id: "food", amount: 100 })], 2027).source === "derived_from_month",
  "months set by hand in that year still count",
);
// The newest of two devices' rows decides, whichever was cleared.
assert(
  yearOf([food2026, annual(2027, "food", 60000), annual(2027, "food", 0, { id: "b-2", updated_at: "2027-01-02T00:00:00.000Z" })], 2027).source === "none",
  "a newer 0 beats an older duplicate",
);

// Clearing needs the 0 only when something would come back.
assert(wouldCarryBudget(changed, "food", 2027), "2026's amount would come back");
assert(!wouldCarryBudget(changed, "food", 2026) && !wouldCarryBudget(changed, "fun", 2027), "nothing to come back");
assert(!wouldCarryBudget([annual(2027, "food", 0)], "food", 2028), "a cleared year has nothing to give");

// Budgets of years before the app are history: they never move forward.
const old = [annual(2025, "food", 9000)];
assert(yearOf(old, 2025).amount === 9000, "2025 shows its own");
assert(yearOf(old, 2026).source === "none" && yearOf(old, 2027).source === "none", "2025 is not carried");

// Months: 1/12 of the carried year, unless the month has its own.
const january = monthOf([food2026], 2027, 1);
assert(january.amount === 4500 && january.source === "derived_from_year", "54000 / 12");
assert(january.noteText === "由 2026 年的年預算 $54,000 折算（平均 $4,500/月）", `says which year (${january.noteText})`);
assert(monthOf([food2026, mockBudget({ year: 2027, month: 1, category_id: "food", amount: 700 })], 2027, 1).amount === 700, "own month wins");
assert(monthOf([mockBudget({ month: 1, category_id: "food", amount: 700 })], 2027, 1).amount === 700, "2026 had months only: 700 a month goes on");

// A year with month amounts only is carried as the yearly amount it showed.
const monthsOnly = [mockBudget({ month: 11, category_id: "food", amount: 4000 }), mockBudget({ month: 12, category_id: "food", amount: 5000 })];
assert(yearOf(monthsOnly, 2026).badgeText === "月推算", "2026 still says 月推算");
assert(yearOf(monthsOnly, 2027).amount === 54000 && yearOf(monthsOnly, 2027).badgeText === "沿用 2026 年", "4500 x 12");
assert(monthOf(monthsOnly, 2026, 10).source === "none", "other months of the same year stay unset, as before");

// Overall: the carried overall amount, else the categories (carried ones included).
const overall = [food2026, annual(2026, null, 400000)];
assert(yearOf(overall, 2027, null, 54000).amount === 400000, "carried overall beats the sum");
assert(yearOf([food2026], 2027, null, 54000).source === "category_sum", "no overall: the sum");
assert(yearOf([...overall, annual(2027, null, 0)], 2027, null, 54000).source === "category_sum", "cleared overall: the sum");

// 15. The whole month, as the page and both reminders count it
const monthTotal = (budgets: Budget[], year: number, month: number) =>
  monthBudgetTotal({ budgets, categoryIds: ["food", "fun"], year, month });
assert(monthTotal([food2026, annual(2026, "fun", 12000)], 2027, 1) === 5500, "4500 + 1000");
assert(monthTotal([food2026, annual(2026, null, 120000)], 2027, 1) === 10000, "the overall amount wins");
assert(monthTotal([food2026, annual(2026, "deleted", 99999)], 2027, 1) === 4500, "a deleted category does not count");
assert(monthTotal([], 2027, 1) === 0, "nothing set");

console.log("budget-calc tests passed");
