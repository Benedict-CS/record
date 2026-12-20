import {
  creditCardDebtSummary,
  creditCardDebtSummaryFromBalances,
  isCreditCardPayment,
  lastStatementDate,
  nextStatementDate,
  openingBalanceForTargetDebt,
  recordedNextCycleDebt,
  manualUnbilledCharge,
  statementDueDate,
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

// 8. Statement cycle dates (closes on the 8th, due on the 24th)
assert(lastStatementDate("2026-12-16") === "2026-12-08", "12/16 -> last close 12/08");
assert(lastStatementDate("2026-12-08") === "2026-12-08", "closing day is inclusive");
assert(lastStatementDate("2026-12-07") === "2026-11-08", "12/07 -> last close 11/08");
assert(lastStatementDate("2027-01-03") === "2026-12-08", "January rolls back to December");
assert(nextStatementDate("2026-12-16") === "2027-01-08", "next close after 12/16 is 1/08");
assert(statementDueDate("2026-12-08") === "2026-12-24", "12/08 statement due 12/24");

const TODAY = "2026-12-16";

// 9. Bill paid: closed statement fully paid, post-closing charges are next cycle
const paidSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 4000, account_id: "cc-1", date: "2026-11-20" }),
    makeTx({ type: "expense", amount: 1000, account_id: "cc-1", date: "2026-12-08" }),
    makeTx({
      type: "transfer",
      amount: 5000,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      date: "2026-12-12",
    }),
    makeTx({ type: "expense", amount: 456, account_id: "cc-1", date: "2026-12-10" }),
    makeTx({ type: "expense", amount: 200, account_id: "cc-1", date: "2026-12-15" }),
  ],
  TODAY,
);
assert(paidSummary.totalUnpaidDebt === 0, `paid bill -> 待繳 0, got ${paidSummary.totalUnpaidDebt}`);
assert(paidSummary.nextCycleAccrued === 656, `post-closing charges -> 下期累積 656, got ${paidSummary.nextCycleAccrued}`);
assert(paidSummary.totalDebt === 656, "totalDebt = 待繳 + 下期累積");
assert(paidSummary.reservedForCards === 0, "next-cycle spending is not reserved until its statement closes");
assert(paidSummary.statementDate === "2026-12-08", "summary exposes statement date");
assert(paidSummary.dueDate === "2026-12-24", "summary exposes due date");
assert(paidSummary.nextStatementDate === "2027-01-08", "summary exposes next statement date");
assert(paidSummary.accounts[0].balance === -656, "balance is unchanged by the split");

// 10. Unpaid closed statement: 待繳 = statement amount, later charges separate
const unpaidSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 3200, account_id: "cc-1", date: "2026-11-30" }),
    makeTx({ type: "income", amount: 200, account_id: "cc-1", date: "2026-12-02" }),
    makeTx({ type: "expense", amount: 656, account_id: "cc-1", date: "2026-12-09" }),
  ],
  TODAY,
);
assert(unpaidSummary.totalUnpaidDebt === 3000, `unpaid statement -> 待繳 3000, got ${unpaidSummary.totalUnpaidDebt}`);
assert(unpaidSummary.nextCycleAccrued === 656, "charges after closing stay next cycle");
assert(unpaidSummary.totalDebt === 3656, "totalDebt sums both");

// 11. Partial payment reduces 待繳 only
const partialSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 3000, account_id: "cc-1", date: "2026-12-01" }),
    makeTx({
      type: "transfer",
      amount: 1000,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      date: "2026-12-14",
    }),
    makeTx({ type: "expense", amount: 500, account_id: "cc-1", date: "2026-12-13" }),
  ],
  TODAY,
);
assert(partialSummary.totalUnpaidDebt === 2000, `partial payment -> 待繳 2000, got ${partialSummary.totalUnpaidDebt}`);
assert(partialSummary.nextCycleAccrued === 500, "partial payment leaves next cycle untouched");

// 12. Overpayment spills into next cycle; post-closing refund reduces next cycle
const overpaidSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 1000, account_id: "cc-1", date: "2026-12-01" }),
    makeTx({
      type: "transfer",
      amount: 1300,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      date: "2026-12-14",
    }),
    makeTx({ type: "expense", amount: 500, account_id: "cc-1", date: "2026-12-13" }),
    makeTx({ type: "income", amount: 50, account_id: "cc-1", date: "2026-12-15" }),
  ],
  TODAY,
);
assert(overpaidSummary.totalUnpaidDebt === 0, "overpaid statement -> 待繳 0");
assert(overpaidSummary.nextCycleAccrued === 150, `overpayment + refund offset next cycle, got ${overpaidSummary.nextCycleAccrued}`);

// 13. Manual 更新待繳卡費 override sets the closed statement, keeps next cycle
const cycleTxs = [
  makeTx({ type: "expense", amount: 143, account_id: "cc-1", date: "2026-12-03" }),
  makeTx({ type: "expense", amount: 656, account_id: "cc-1", date: "2026-12-11" }),
];
const cycleOpening = openingBalanceForTargetDebt("cc-1", 5000, cycleTxs, TODAY);
const overrideSummary = creditCardDebtSummary(
  [{ id: "cc-1", type: "credit", opening_balance: cycleOpening, deleted_at: null }],
  cycleTxs,
  TODAY,
);
assert(overrideSummary.totalUnpaidDebt === 5000, `override sets 待繳 5000, got ${overrideSummary.totalUnpaidDebt}`);
assert(overrideSummary.nextCycleAccrued === 656, "override keeps 下期累積");
const clearedOpening = openingBalanceForTargetDebt("cc-1", 0, cycleTxs, TODAY);
const clearedSummary = creditCardDebtSummary(
  [{ id: "cc-1", type: "credit", opening_balance: clearedOpening, deleted_at: null }],
  cycleTxs,
  TODAY,
);
assert(clearedSummary.totalUnpaidDebt === 0, "override to 0 clears 待繳");
assert(clearedSummary.nextCycleAccrued === 656, "override to 0 keeps 下期累積");
// After the next closing date the accrued spending becomes the new 待繳.
const rolledSummary = creditCardDebtSummary(
  [{ id: "cc-1", type: "credit", opening_balance: clearedOpening, deleted_at: null }],
  cycleTxs,
  "2027-01-08",
);
assert(rolledSummary.totalUnpaidDebt === 656, "next closing turns 下期累積 into 待繳");
assert(rolledSummary.nextCycleAccrued === 0, "nothing accrued after the new closing");

// 14. Undated fallback keeps legacy totals
assert(fromBalances.nextCycleAccrued === 0, "fromBalances has no cycle split");
assert(fromBalances.totalDebt === 14449, "fromBalances totalDebt equals legacy total");

// 15. A payment dated after asOf is scheduled, not paid: 待繳 stays
const futurePaymentSummary = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 3000, account_id: "cc-1", date: "2026-12-01" }),
    makeTx({
      type: "transfer",
      amount: 3000,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      date: "2026-12-24",
    }),
  ],
  TODAY,
);
assert(
  futurePaymentSummary.totalUnpaidDebt === 3000,
  `future-dated payment is not paid yet -> 待繳 3000, got ${futurePaymentSummary.totalUnpaidDebt}`,
);
assert(futurePaymentSummary.reservedForCards === 3000, "future payment still reserved");
const paidOnDueDate = creditCardDebtSummary(
  [bank, cardA],
  [
    makeTx({ type: "expense", amount: 3000, account_id: "cc-1", date: "2026-12-01" }),
    makeTx({
      type: "transfer",
      amount: 3000,
      account_id: "bank-1",
      transfer_account_id: "cc-1",
      date: "2026-12-24",
    }),
  ],
  "2026-12-24",
);
assert(paidOnDueDate.totalUnpaidDebt === 0, "payment counts once its date arrives");

// 16. statementDay past the month length closes on the month's last day
assert(lastStatementDate("2026-11-30", 31) === "2026-11-30", "day-31 cycle closes 11/30 in November");
assert(lastStatementDate("2026-11-29", 31) === "2026-10-31", "before 11/30 the last close is 10/31");
assert(lastStatementDate("2026-02-28", 30) === "2026-02-28", "day-30 cycle closes 2/28 in February");
assert(lastStatementDate("2026-12-31", 31) === "2026-12-31", "day 31 in a 31-day month");
assert(lastStatementDate("2026-12-30", 31) === "2026-11-30", "12/30 -> last close 11/30");

// 15. The user's real case: 12/8 bill 15,361 paid early on 12/10; the bank
// now shows 8,089 未出帳. That is next cycle (1/8 close, 1/24 due), not 待繳.
{
  const txs = [
    makeTx({ type: "expense", amount: 120, account_id: "cc-1", date: "2026-12-04" }),
    makeTx({ type: "transfer", amount: 15361, account_id: "bank", transfer_account_id: "cc-1", date: "2026-12-10" }),
  ];
  const unbilled = { amount: 8089, asOf: "2026-12-16" };
  const opening = openingBalanceForTargetDebt("cc-1", 0, txs, "2026-12-16", unbilled);
  const card = {
    id: "cc-1", type: "credit" as const, opening_balance: opening, deleted_at: null,
    card_unbilled_amount: unbilled.amount, card_unbilled_as_of: unbilled.asOf,
  };
  const now = creditCardDebtSummary([card], txs, "2026-12-16");
  assert(now.totalUnpaidDebt === 0, `paid statement -> 待繳 0, got ${now.totalUnpaidDebt}`);
  assert(now.nextCycleAccrued === 8089, `未出帳 -> 下期累積 8089, got ${now.nextCycleAccrued}`);
  assert(now.reservedForCards === 0, "可用 does not reserve the next cycle yet");
  // After 1/8 closes, the 8,089 becomes the bill due 1/24.
  const after = creditCardDebtSummary([card], txs, "2027-01-09");
  assert(after.totalUnpaidDebt === 8089, `rolled into 待繳, got ${after.totalUnpaidDebt}`);
  assert(after.nextCycleAccrued === 0, "nothing left in next cycle");
  assert(after.reservedForCards === 8089, "reserved once it is the bill due 1/24");
  // Recorded card rows after closing are counted, so the manual part shrinks.
  const withRow = [...txs, makeTx({ type: "expense", amount: 89, account_id: "cc-1", date: "2026-12-12" })];
  assert(recordedNextCycleDebt("cc-1", withRow, "2026-12-16") === 89, "recorded next-cycle rows");
}

// 16. 未出帳 read on the closing day (the 8th) belongs to the NEXT statement.
{
  const card = (opening: number) => ({
    id: "cc-1", type: "credit" as const, opening_balance: opening, deleted_at: null,
    card_unbilled_amount: 3000, card_unbilled_as_of: "2026-12-08",
  });
  const charge = manualUnbilledCharge("cc-1", { amount: 3000, asOf: "2026-12-08" }, []);
  assert(charge?.asOf === "2026-12-09", `closing-day read dated next day, got ${charge?.asOf}`);
  const opening = openingBalanceForTargetDebt("cc-1", 0, [], "2026-12-08", charge);
  const s8 = creditCardDebtSummary([card(opening)], [], "2026-12-08");
  assert(s8.totalUnpaidDebt === 0 && s8.nextCycleAccrued === 3000, `12/8 entry: 待繳 0 / 下期 3000, got ${s8.totalUnpaidDebt}/${s8.nextCycleAccrued}`);
  const jan = creditCardDebtSummary([card(opening)], [], "2027-01-09");
  assert(jan.totalUnpaidDebt === 3000, "rolls into 待繳 at the next closing");
}

// 17. A charge back-entered later (dated before the read day) is not counted twice.
{
  const later = [makeTx({ type: "expense", amount: 500, account_id: "cc-1", date: "2026-12-14" })];
  const card = {
    id: "cc-1", type: "credit" as const, opening_balance: 0, deleted_at: null,
    card_unbilled_amount: 3000, card_unbilled_as_of: "2026-12-16",
  };
  const sum = creditCardDebtSummary([card], later, "2026-12-20");
  assert(sum.nextCycleAccrued === 3000, `bank total stays 3000, got ${sum.nextCycleAccrued}`);
  // A charge after the read day is new spending on top.
  const after = [...later, makeTx({ type: "expense", amount: 200, account_id: "cc-1", date: "2026-12-18" })];
  assert(creditCardDebtSummary([card], after, "2026-12-20").nextCycleAccrued === 3200, "post-read charge adds");
}
console.log("credit card tests ok");
