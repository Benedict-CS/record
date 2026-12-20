import assert from "node:assert/strict";
import { cashOutlook } from "./cash-outlook";
import type { RecurringRule } from "./types";

const rule = (over: Partial<RecurringRule>): RecurringRule => ({
  id: "r", book_id: "b", name: "x", kind: "expense", amount: 100, day_of_month: 1,
  start_month: "2026-01", end_month: null, reimbursable_amount: null, held_amount: null,
  last_posted: null, deleted_at: null, ...over,
} as RecurringRule);

const rules = [
  rule({ id: "salary", name: "薪水", kind: "income", amount: 50000, day_of_month: 31, last_posted: "2026-11" }),
  rule({ id: "rent", name: "房租", amount: 12000, day_of_month: 15, last_posted: "2026-12" }),
  rule({ id: "voo", name: "VOO", kind: "invest", amount: 20000, day_of_month: 5, last_posted: "2026-12" }),
  rule({ id: "ended", name: "已結束", amount: 999, day_of_month: 22, end_month: "2026-11" }),
];
const out = cashOutlook({ available: 34747, rules, today: "2026-12-20", horizon: "2027-01-24", nextCard: 8089 });
// Salary 12/31 (Nov posted), rent 1/15 and VOO 1/5 fall in the window; 12/15 rent is posted already.
assert.deepEqual(out.income.map((i) => [i.name, i.date]), [["薪水", "2026-12-31"]]);
assert.equal(out.incomeTotal, 50000);
assert.deepEqual(out.outgoing.map((i) => i.date), ["2027-01-05", "2027-01-15"]);
assert.equal(out.outgoingTotal, 32000);
assert.equal(out.projected, 34747 + 50000 - 32000 - 8089);
// Nothing scheduled → just available minus the card bill.
assert.equal(cashOutlook({ available: 1000, rules: [], today: "2026-12-20", horizon: "2027-01-24", nextCard: 300 }).projected, 700);
console.log("cash outlook tests passed");
