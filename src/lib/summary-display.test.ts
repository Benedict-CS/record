import {
  balanceLabel,
  comparisonNote,
  laterNote,
  periodBalance,
  periodSpend,
  reimbursedAmount,
} from "./summary-display";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

// Summary keeps received reimbursement explicit because borrowed expenses can exceed cash expenses.
const year = {
  income: 0,
  expense: 140689,
  held: 22000,
  selfPay: 138952,
  reimbursableReceived: 1737,
};

assert(periodSpend(year) === 138952, "spend is self pay");
assert(periodBalance(year) === -138952, "balance equals income minus spend");
assert(reimbursedAmount(year) === 1737, "reimbursed uses the received amount, not cash/spend difference");

const withIncome = { income: 50000, expense: 8035, selfPay: 7135, reimbursableReceived: 900 };
assert(periodBalance(withIncome) === 50000 - 7135, "income reduces the shown balance");
assert(reimbursedAmount(withIncome) === 900, "received reimbursable is not spend");

assert(balanceLabel(5) === "存下" && balanceLabel(0) === "存下" && balanceLabel(-5) === "透支", "one word per direction");
assert(comparisonNote({ excludesPending: false }) === "", "nothing left out, nothing to say");
assert(comparisonNote({ excludesPending: true }) === "（不含待報銷）", "says what the difference leaves out");

assert(laterNote(0) === "", "nothing later, no note");
assert(laterNote(3) === "不含今天之後先入帳的 3 筆", "a total up to today says what it leaves out");

console.log("summary display ok");
