import {
  breakdownCategoryId,
  categoryBreakdown,
  compareSummaries,
  computeAccountFlowTotals,
  csvCell,
  dailyAverageExpense,
  dailyTrend,
  groupTransactionsByDay,
  monthSummary,
  monthlyTotalsForYear,
  transactionsToCsv,
  yearlyTotals,
} from "./db/crud";
import type { Category, Transaction } from "./types";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

function tx(
  patch: Partial<Transaction> &
    Pick<Transaction, "type" | "amount" | "date">,
): Transaction {
  return {
    id: crypto.randomUUID(),
    user_id: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    client_id: "test",
    sync_status: "synced",
    book_id: "b1",
    note: "",
    account_id: "a1",
    category_id: null,
    transfer_account_id: null,
    hold_status: null,
    release_transaction_id: null,
    reimbursable_amount: null,
    reimbursement_status: null,
    holding_id: null,
    tag: null,
    target_holding_id: null,
    ...patch,
  };
}

const releaseIncomeId = crypto.randomUUID();
const holdId = crypto.randomUUID();

const summary = monthSummary([
  tx({ type: "expense", amount: 100, date: "2026-08-01" }),
  tx({
    id: holdId,
    type: "hold",
    amount: 50,
    date: "2026-08-02",
    hold_status: "released",
    release_transaction_id: releaseIncomeId,
  }),
  tx({ type: "hold", amount: 20, date: "2026-08-03", hold_status: "held" }),
  tx({ type: "income", amount: 200, date: "2026-08-04" }),
  tx({
    id: releaseIncomeId,
    type: "income",
    amount: 50,
    date: "2026-08-05",
    note: "退回：宿舍押金",
  }),
]);

assert(summary.expense === 100, "expense excludes holds");
assert(summary.held === 70, "held includes released holds in-period");
assert(summary.heldOutstanding === 20, "heldOutstanding skips released holds");
assert(summary.outflow === 170, "outflow = selfPay + held");
assert(summary.income === 200, "release income excluded from income");
assert(summary.net === 100, "net ignores release refund income");
assert(summary.reimbursablePending === 0, "no pending reimbursable by default");
assert(summary.selfPay === 100, "selfPay equals expense when no reimbursable");

const withReimb = monthSummary([
  tx({
    type: "expense",
    amount: 1088,
    date: "2026-08-10",
    reimbursable_amount: 400,
    reimbursement_status: "pending",
  }),
  tx({
    type: "expense",
    amount: 500,
    date: "2026-08-11",
    reimbursable_amount: 100,
    reimbursement_status: "received",
  }),
]);
assert(withReimb.reimbursablePending === 400, "only pending reimbursable counted");
assert(withReimb.expense === 1588, "full expense still counted");
assert(withReimb.selfPay === 1488, "selfPay subtracts only received reimbursable");
assert(withReimb.outflow === 1488, "outflow follows selfPay when no holds");
const comparison = compareSummaries(withReimb, monthSummary([
  tx({ type: "expense", amount: 300, date: "2026-07-10" }),
]));
assert(comparison.expenseDelta === 788, "spending comparison excludes pending reimbursements from both periods");
assert(comparison.currentExpense === 1088 && comparison.previousExpense === 300, "the two compared amounts belong to the difference");
assert(comparison.excludesPending, "the text has to say that 待報銷 is left out");
assert(
  !compareSummaries(monthSummary([tx({ type: "expense", amount: 5, date: "2026-08-01" })]), monthSummary([])).excludesPending,
  "without 待報銷 the difference is that of the shown 支出",
);
const onlyPending = monthSummary([
  tx({ type: "expense", amount: 400, date: "2026-07-02", reimbursable_amount: 400, reimbursement_status: "pending" }),
]);
assert(
  compareSummaries(monthSummary([tx({ type: "expense", amount: 300, date: "2026-08-01" })]), onlyPending).previousExpense === 0,
  "a period with only 待報銷 has nothing to compare with",
);

const crossMonth = monthSummary([
  tx({
    type: "income",
    amount: 80,
    date: "2026-09-01",
    note: "退回：電費預繳",
  }),
  tx({ type: "income", amount: 10, date: "2026-09-02", note: "兼職" }),
]);
assert(crossMonth.income === 10, "cross-month release note excluded");

const years = yearlyTotals(
  [
    tx({ type: "income", amount: 10, date: "2020-05-01" }),
    tx({ type: "expense", amount: 4, date: "2026-01-02" }),
  ],
  2020,
  2026,
);
assert(years.length === 7 && years[0].year === 2020, "history spans every bookkeeping year");
assert(years[0].income === 10 && years[0].expense === 0, "2020 income is kept");
assert(years[1].income === 0 && years[1].expense === 0, "an empty year stays in the list");
assert(years[6].expense === 4 && years[6].year === 2026, "2026 expense is kept");

const refundYear = crypto.randomUUID();
const withRefund = yearlyTotals(
  [
    tx({ type: "income", amount: 100, date: "2024-03-01", note: "薪水" }),
    tx({
      id: refundYear,
      type: "income",
      amount: 40,
      date: "2024-04-01",
      note: "退回：押金",
    }),
    tx({
      type: "expense",
      amount: 80,
      date: "2024-05-01",
      reimbursable_amount: 30,
      reimbursement_status: "received",
    }),
  ],
  2024,
  2024,
);
assert(withRefund[0].income === 100, "hold refund is not counted as income");
assert(withRefund[0].expense === 50, "received reimbursement is taken out of spend");

// Every income aggregation must agree with monthSummary on hold refunds.
const linkedRefundId = crypto.randomUUID();
const mixed = [
  tx({ type: "income", amount: 300, date: "2026-03-05", note: "薪水", category_id: "c-salary" }),
  tx({
    type: "hold",
    amount: 120,
    date: "2026-03-06",
    hold_status: "released",
    release_transaction_id: linkedRefundId,
  }),
  tx({ id: linkedRefundId, type: "income", amount: 120, date: "2026-03-20", note: "押金" }),
  tx({ type: "income", amount: 80, date: "2026-04-02", note: "退回：電費預繳" }),
  tx({ type: "expense", amount: 50, date: "2026-04-03" }),
];
const months = monthlyTotalsForYear(mixed);
assert(months[2].income === 300, "year chart drops a linked refund (March)");
assert(months[3].income === 0, "year chart drops a note-prefixed refund (April)");
assert(months[3].expense === 50, "year chart keeps the expense");
const trend = dailyTrend(mixed);
assert(
  trend.find((point) => point.date === "2026-03-20")?.income === 0,
  "daily trend drops a linked refund",
);
assert(
  trend.find((point) => point.date === "2026-04-02")?.income === 0,
  "daily trend drops a note-prefixed refund",
);
const incomeByCategory = categoryBreakdown(mixed, [], "income");
assert(
  incomeByCategory.length === 1 && incomeByCategory[0].amount === 300,
  "income breakdown has no 未分類 bucket from refunds",
);
assert(
  monthSummary(mixed).income === months.reduce((sum, row) => sum + row.income, 0),
  "monthly chart income sums to the summary income",
);

const dayBuckets = groupTransactionsByDay(mixed);
const march20 = dayBuckets.find((bucket) => bucket.date === "2026-03-20");
assert(march20?.income === 0, "calendar day income skips a linked refund");

// Entries of deleted categories and entries without one are a single 未分類.
const orphans = [
  tx({ type: "expense", amount: 10, date: "2026-08-01", category_id: "deleted-1" }),
  tx({ type: "expense", amount: 20, date: "2026-08-01", category_id: "deleted-2", tag: "treat" }),
  tx({ type: "expense", amount: 30, date: "2026-08-01", category_id: null }),
  tx({ type: "expense", amount: 40, date: "2026-08-01", category_id: "live" }),
];
const live = [{ id: "live", name: "午餐", kind: "expense" }] as Category[];
const orphanRows = categoryBreakdown(orphans, live, "expense");
assert(
  orphanRows.map((row) => `${row.name} ${row.amount} ${row.treatAmount}`).join() === "未分類 60 20,午餐 40 0",
  "one 未分類 row, however many categories were deleted",
);
assert(
  orphans.filter((row) => breakdownCategoryId(row, new Set(["live"])) === orphanRows[0].categoryId).length === 3,
  "its detail list finds the same three entries",
);

const quoted = csvCell('午餐, "特餐"');
assert(quoted === '"午餐, ""特餐"""', "csv cells quote commas and inner quotes");
const csv = transactionsToCsv(
  [tx({ type: "expense", amount: 10, date: "2026-01-01", note: "a,b" })],
  [],
  [],
);
assert(csv.includes('"a,b"'), "notes with commas stay in one column");
assert(csv.includes("hold_status"), "csv includes hold and reimbursement columns");
for (const text of ["=1+1", "+886", "-20 元", "@me"]) {
  assert(csvCell(text) === `"'${text}"`, `Excel must not run ${text} as a formula`);
}
assert(csvCell(-5) === '"-5"', "numbers stay numbers");
const splitCsv = transactionsToCsv(
  [tx({ type: "expense", amount: 300, date: "2026-01-01", splits: [{ name: "小明", amount: 100, settled: true }, { name: "小華", amount: 50, settled: false }] })],
  [],
  [],
);
assert(splitCsv.includes('"小明 100 已收到、小華 50"'), "csv shows why display_amount is below amount");

// Transfer (e.g. credit card bill payment) appears in day buckets but never inflates expense/income totals.
const withTransfer = [
  tx({ type: "income", amount: 1000, date: "2026-08-01" }),
  tx({ type: "expense", amount: 300, date: "2026-08-02" }),
  tx({
    type: "transfer",
    amount: 500,
    date: "2026-08-02",
    account_id: "bank-1",
    transfer_account_id: "cc-1",
    note: "繳信用卡費",
  }),
];
const transferSummary = monthSummary(withTransfer);
assert(transferSummary.income === 1000, "transfer excluded from summary income");
assert(transferSummary.expense === 300, "transfer excluded from summary expense");
assert(transferSummary.selfPay === 300, "transfer excluded from summary selfPay");
assert(transferSummary.net === 700, "transfer excluded from summary net");
const transferDays = groupTransactionsByDay(withTransfer);
const aug2 = transferDays.find((d) => d.date === "2026-08-02");
assert(aug2?.transactions.length === 2, "transfer stays visible in day transactions");
assert(aug2?.expense === 300 && aug2?.income === 0, "transfer does not inflate day totals");
assert(
  categoryBreakdown(withTransfer, [], "expense").reduce((s, i) => s + i.amount, 0) === 300,
  "transfer excluded from expense categoryBreakdown",
);
assert(
  monthlyTotalsForYear(withTransfer)[7].expense === 300 &&
    monthlyTotalsForYear(withTransfer)[7].income === 1000,
  "transfer excluded from monthlyTotalsForYear",
);

// Pending borrowed expenses must be isolated consistently across ALL aggregations while staying visible in day buckets.
const withBorrowed = [
  tx({ type: "expense", amount: 250, date: "2026-08-10", category_id: "c-food" }),
  tx({
    type: "expense",
    amount: 800,
    date: "2026-08-10",
    category_id: "c-food",
    borrowed_from: "小明",
    borrowed_settled: false,
  }),
  tx({
    type: "expense",
    amount: 400,
    date: "2026-08-11",
    category_id: "c-food",
    borrowed_from: "小華",
    borrowed_settled: true,
  }),
];
assert(monthSummary(withBorrowed).expense === 650, "pending borrowed is not a cash expense until repaid");
assert(monthSummary(withBorrowed).selfPay === 1450, "pending borrowed still counts as personal spending");
assert(monthSummary(withBorrowed).borrowedPending === 800, "pending amount owed is summarized separately");
assert(monthSummary(withBorrowed).ownPay === 650, "自付 leaves out what I still owe");
// Someone paid 1000 first and the company refunds it: that is not taken off my own 5000 as well.
const own = tx({ type: "expense", amount: 5000, date: "2026-08-12" });
const both = { type: "expense", amount: 1000, date: "2026-08-13", borrowed_from: "哥哥", borrowed_amount: 1000, borrowed_settled: false, reimbursable_amount: 1000 } as const;
assert(monthSummary([own, tx({ ...both, reimbursement_status: "pending" })]).ownPay === 5000, "待報銷 and 我欠別人 on one entry count once");
const refunded = monthSummary([own, tx({ ...both, reimbursement_status: "received" })]);
assert(refunded.ownPay === 5000, "a received refund does not lower 自付 twice");
assert(refunded.selfPay === 5000 && refunded.reimbursableReceived === 1000, "已報銷 also counts an entry someone else paid first");
assert(
  compareSummaries(monthSummary(withBorrowed), monthSummary([
    tx({ type: "expense", amount: 300, date: "2026-07-10" }),
  ])).expenseDelta === 1150,
  "unpaid borrowed expenses count in personal spending comparisons",
);
assert(
  categoryBreakdown(withBorrowed, [], "expense")[0].amount === 1450,
  "categoryBreakdown includes pending borrowed spending",
);
const borrowedDays = groupTransactionsByDay(withBorrowed);
const aug10 = borrowedDays.find((d) => d.date === "2026-08-10");
assert(aug10?.transactions.length === 2, "pending borrowed stays visible in day transactions");
assert(aug10?.expense === 1050, "groupTransactionsByDay includes pending borrowed spending");
assert(
  monthlyTotalsForYear(withBorrowed)[7].expense === 1450,
  "monthlyTotalsForYear includes pending borrowed spending",
);
assert(
  yearlyTotals(withBorrowed, 2026, 2026)[0].expense === 1450,
  "yearlyTotals includes pending borrowed spending",
);
assert(
  dailyTrend(withBorrowed).find((p) => p.date === "2026-08-10")?.expense === 1050,
  "dailyTrend includes pending borrowed spending",
);
assert(
  dailyAverageExpense(withBorrowed, 10) === 145,
  "dailyAverageExpense includes pending borrowed spending",
);

// computeAccountFlowTotals skips pending borrowed and separates transfers cleanly.
const bankFlow = computeAccountFlowTotals(
  [
    ...withBorrowed,
    tx({
      type: "transfer",
      amount: 500,
      date: "2026-08-12",
      account_id: "a1",
      transfer_account_id: "cc-1",
    }),
  ],
  "a1",
);
assert(bankFlow.expense === 650 && bankFlow.expenseCash === 650, "accountFlowTotals skips pending borrowed");
assert(bankFlow.transferOut === 500 && bankFlow.transferIn === 0, "accountFlowTotals tracks transferOut");

const cardFlow = computeAccountFlowTotals(
  [
    tx({ type: "expense", amount: 1200, date: "2026-08-05", account_id: "cc-1" }),
    tx({
      type: "transfer",
      amount: 500,
      date: "2026-08-12",
      account_id: "a1",
      transfer_account_id: "cc-1",
    }),
  ],
  "cc-1",
);
assert(cardFlow.transferIn === 500 && cardFlow.expense === 1200, "card accountFlowTotals tracks transferIn and expense");

// Pending borrowed expense with received reimbursement / settled split:
// selfPay must subtract them exactly like categoryBreakdown does.
const borrowedWithRecoveries = [
  tx({ type: "expense", amount: 300, date: "2026-09-01" }),
  tx({
    type: "expense",
    amount: 1000,
    date: "2026-09-02",
    borrowed_from: "小明",
    borrowed_settled: false,
    reimbursable_amount: 400,
    reimbursement_status: "received",
    splits: [
      { name: "阿華", amount: 200, settled: true },
      { name: "阿美", amount: 100, settled: false },
    ],
  }),
];
const recoveredSummary = monthSummary(borrowedWithRecoveries);
const recoveredBreakdownTotal = categoryBreakdown(borrowedWithRecoveries, [], "expense")
  .reduce((sum, row) => sum + row.amount, 0);
assert(recoveredBreakdownTotal === 700, "categoryBreakdown nets borrowed recoveries (300 + 1000-400-200)");
assert(recoveredSummary.selfPay === 700, "selfPay nets received reimbursement and settled split on pending borrowed");
assert(recoveredSummary.selfPay === recoveredBreakdownTotal, "selfPay matches categoryBreakdown total");
assert(recoveredSummary.expense === 300, "pending borrowed still excluded from cash expense");
assert(recoveredSummary.borrowedPending === 1000, "amount owed to lender unchanged");
assert(recoveredSummary.reimbursableReceived === 400, "已報銷 shows it too; selfPay above proves it is not taken off twice");
assert(recoveredSummary.outflow === 700, "outflow follows netted selfPay");

console.log("month-summary tests passed");
