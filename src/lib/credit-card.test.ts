import {
  creditCardDebtSummary,
  creditCardDebtSummaryFromBalances,
  isCreditCardPayment,
  openingBalanceForTargetDebt,
} from "./credit-card";
import type { Account, Transaction } from "./types";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

function makeAccount(
  patch: Partial<Account> & Pick<Account, "id" | "name" | "type">,
): Account {
  return {
    user_id: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    client_id: "test",
    sync_status: "synced",
    book_id: "b1",
    currency: "TWD",
    sort_order: 0,
    opening_balance: 0,
    ...patch,
  };
}

function makeTx(
  patch: Partial<Transaction> & Pick<Transaction, "type" | "amount" | "account_id">,
): Transaction {
  return {
    id: crypto.randomUUID(),
    user_id: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    client_id: "test",
    sync_status: "synced",
    book_id: "b1",
    date: "2026-08-01",
    note: "",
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

const bank = makeAccount({ id: "bank-1", name: "銀行帳戶", type: "bank" });
const cash = makeAccount({ id: "cash-1", name: "現金", type: "cash" });
const cardA = makeAccount({ id: "cc-1", name: "國泰信用卡", type: "credit" });
const cardB = makeAccount({
  id: "cc-2",
  name: "台新信用卡",
  type: "credit",
  opening_balance: -500,
});
const deletedCard = makeAccount({
  id: "cc-del",
  name: "已停用卡",
  type: "credit",
  deleted_at: "2026-07-01T00:00:00.000Z",
});

// 1. Credit expenses increase debt; refunds (income) decrease debt; holds increase debt
const summary1 = creditCardDebtSummary(
  [bank, cash, cardA, cardB, deletedCard],
  [
    makeTx({ type: "expense", amount: 1200.1, account_id: "cc-1" }),
    makeTx({ type: "expense", amount: 300.2, account_id: "cc-1" }),
    makeTx({ type: "hold", amount: 500, account_id: "cc-1" }),
    makeTx({ type: "income", amount: 200.3, account_id: "cc-1" }),
    makeTx({ type: "expense", amount: 999, account_id: "bank-1" }),
    makeTx({ type: "expense", amount: 888, account_id: "cc-del" }),
  ],
);

assert(summary1.accounts.length === 2, "only live credit accounts are included");
assert(summary1.accounts[0].balance === -1800, "cc-1 balance sums expenses, holds, and refunds with roundMoney");
assert(summary1.accounts[0].unpaidDebt === 1800, "cc-1 unpaidDebt is positive magnitude of negative balance");
assert(summary1.accounts[1].balance === -500, "cc-2 preserves negative opening balance");
assert(summary1.accounts[1].unpaidDebt === 500, "cc-2 unpaidDebt reflects opening balance");
assert(summary1.totalUnpaidDebt === 2300, "totalUnpaidDebt sums across live credit accounts");

// 2. Transfer payment from bank to credit decreases debt; soft-deleted rows excluded
const summary2 = creditCardDebtSummary(
  [bank, cardA, cardB],
  [
    makeTx({ type: "expense", amount: 2000, account_id: "cc-1" }),
    makeTx({
      type: "transfer",
      amount: 1400,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      holding_id: "h-1",
    }),
    makeTx({
      type: "transfer",
      amount: 300,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      deleted_at: "2026-08-02T00:00:00.000Z",
    }),
    makeTx({
      type: "expense",
      amount: 700,
      account_id: "cc-1",
      deleted_at: "2026-08-02T00:00:00.000Z",
    }),
  ],
);
assert(summary2.accounts[0].balance === -600, "bank->credit transfer reduces debt and deleted rows are ignored");
assert(summary2.accounts[0].unpaidDebt === 600, "cc-1 unpaidDebt drops after transfer payment");

// 3. Excess payment clamps unpaidDebt to 0
const summary3 = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 1000, account_id: "cc-1" }),
    makeTx({
      type: "transfer",
      amount: 1500,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
    }),
  ],
);
assert(summary3.accounts[0].balance === 500, "excess payment results in positive card balance");
assert(summary3.accounts[0].unpaidDebt === 0, "excess payment clamps unpaidDebt to 0");
assert(summary3.totalUnpaidDebt === 0, "totalUnpaidDebt clamps to 0 when overpaid");

// 4. creditCardDebtSummaryFromBalances matches
const fromBalances = creditCardDebtSummaryFromBalances([
  { account: bank, balance: 50000 },
  { account: cardA, balance: -14449 },
  { account: cardB, balance: 200 },
]);
assert(fromBalances.accounts.length === 2, "fromBalances keeps only credit accounts");
assert(fromBalances.totalUnpaidDebt === 14449, "fromBalances computes total unpaid debt");

// 5. isCreditCardPayment
assert(
  isCreditCardPayment(
    { type: "transfer", transfer_account_id: "cc-1" },
    [bank, cardA],
  ),
  "transfer targeting credit account is a credit card payment",
);
assert(
  !isCreditCardPayment(
    { type: "transfer", transfer_account_id: "bank-1" },
    [bank, cardA],
  ),
  "transfer targeting bank account is not a credit card payment",
);
assert(
  !isCreditCardPayment(
    { type: "expense", transfer_account_id: "cc-1" },
    [bank, cardA],
  ),
  "non-transfer transaction is not a credit card payment",
);

// 6. Setting target unpaid debt computes exact opening_balance cleanly without adding expenses
const targetOpening = openingBalanceForTargetDebt("cc-1", 14143, [
  makeTx({ type: "expense", amount: 143, account_id: "cc-1" }),
]);
assert(
  targetOpening === -14000,
  `expected opening_balance -14000 with 143 expense to reach 14143 debt, got ${targetOpening}`,
);
const adjustedSummary = creditCardDebtSummary(
  [{ id: "cc-1", type: "credit", opening_balance: targetOpening, deleted_at: null }],
  [makeTx({ type: "expense", amount: 143, account_id: "cc-1" })],
);
assert(
  adjustedSummary.totalUnpaidDebt === 14143,
  `adjusted opening_balance produces exact unpaidDebt 14143, got ${adjustedSummary.totalUnpaidDebt}`,
);

// 7. Pending borrowed expense does not add to credit card unpaid debt before repayment
const borrowedPendingSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 1000, account_id: "cc-1" }),
    makeTx({
      type: "expense",
      amount: 600,
      account_id: "cc-1",
      borrowed_from: "小明",
      borrowed_settled: false,
    }),
  ],
);
assert(
  borrowedPendingSummary.totalUnpaidDebt === 1000,
  `pending borrowed expense must not inflate unpaidDebt, got ${borrowedPendingSummary.totalUnpaidDebt}`,
);

const targetOpeningWithBorrowed = openingBalanceForTargetDebt("cc-1", 1000, [
  makeTx({ type: "expense", amount: 400, account_id: "cc-1" }),
  makeTx({
    type: "expense",
    amount: 600,
    account_id: "cc-1",
    borrowed_from: "小明",
    borrowed_settled: false,
  }),
]);
assert(
  targetOpeningWithBorrowed === -600,
  `openingBalanceForTargetDebt ignores pending borrowed expense, got ${targetOpeningWithBorrowed}`,
);

console.log("credit card tests ok");
