import assert from "node:assert/strict";
import { buildReview, dueReviews, finishedReview, reviewBounds } from "./period-review";
import type { Category, Transaction } from "./types";

// --- first visit of a month
assert.deepEqual(dueReviews("2027-02-03", null), [{ year: 2027, month: 1 }]);
assert.deepEqual(dueReviews("2027-02-28", "2027-01"), [{ year: 2027, month: 1 }], "not only on the 1st");
assert.deepEqual(dueReviews("2027-02-28", "2027-02"), []);
assert.deepEqual(dueReviews("2027-01-01", "2026-12"), [{ year: 2026 }, { year: 2026, month: 12 }]);

// --- only finished periods
assert.deepEqual(finishedReview({ year: 2026, month: 12 }, "2026-12-31"), { year: 2026, month: 11 });
assert.deepEqual(finishedReview({ year: 2026, month: 12 }, "2027-01-01"), { year: 2026, month: 12 });
assert.deepEqual(finishedReview({ year: 2027, month: 1 }, "2027-01-20"), { year: 2026, month: 12 });
assert.deepEqual(finishedReview({ year: 2027 }, "2027-01-20"), { year: 2026 });
assert.deepEqual(finishedReview({ year: 2025 }, "2027-01-20"), { year: 2025 });
assert.deepEqual(reviewBounds({ year: 2027, month: 1 }), { previousStart: "2026-12-01", start: "2027-01-01", endExclusive: "2027-02-01" });

// --- numbers
const categories = [{ id: "food", name: "吃飯" }, { id: "fun", name: "娛樂" }] as Category[];
let id = 0;
const tx = (date: string, amount: number, extra: Partial<Transaction> = {}) =>
  ({ id: String(++id), date, amount, type: "expense", category_id: "food", note: "", ...extra }) as Transaction;
const rows = [
  tx("2027-01-02", 500),
  tx("2027-02-01", 100),
  tx("2027-02-01", 50),
  tx("2027-02-28", 200, { category_id: "fun" }),
  tx("2027-02-10", 1000, { type: "income", category_id: null }),
  tx("2027-02-11", 9999, { type: "transfer", category_id: null }),
];
const february = buildReview({ year: 2027, month: 2 }, rows, categories);
assert.equal(february.spend, 350);
assert.equal(february.income, 1000);
assert.equal(february.balance, 650);
assert.equal(february.spendDelta, -150);
assert.equal(february.count, 4, "transfers are not entries");
assert.equal(february.quietDays, 26);
assert.deepEqual(february.top.map((row) => [row.name, row.amount]), [["娛樂", 200], ["吃飯", 150]]);
assert.equal(february.mostMonth, null);

assert.equal(february.spendDeltaNote, "");
const awaiting = buildReview(
  { year: 2027, month: 2 },
  [...rows, tx("2027-02-05", 90, { reimbursable_amount: 90, reimbursement_status: "pending" })],
  categories,
);
assert.equal(awaiting.spend, 440);
assert.equal(awaiting.spendDelta, -150, "same measure as the report");
assert.equal(awaiting.spendDeltaNote, "（不含待報銷）", "440 is not 150 less than January's 500");

const late = buildReview({ year: 2027, month: 2 }, [tx("2027-01-20", 5), ...rows.slice(1)], categories);
assert.equal(late.spendDelta, null, "January was only half recorded");

const onlyIncome = buildReview({ year: 2027, month: 2 }, [tx("2027-01-02", 5, { type: "income" }), ...rows.slice(1)], categories);
assert.equal(onlyIncome.spendDelta, null, "January had no spending, so 多花 would compare with nothing (as on Home)");

const first = buildReview({ year: 2027, month: 1 }, rows.slice(0, 1), categories);
assert.equal(first.spendDelta, null, "nothing to compare with");
assert.equal(first.quietDays, null);

const year = buildReview({ year: 2027 }, [...rows, tx("2027-05-05", 80)], categories);
assert.equal(year.spend, 930);
assert.deepEqual([year.mostMonth?.month, year.leastMonth?.month], [1, 5]);
assert.equal(buildReview({ year: 2026 }, [], categories).count, 0);

console.log("period review tests passed");
