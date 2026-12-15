import assert from "node:assert/strict";
import { creditCardDebtSummary } from "../credit-card";
import { cardStatementDetails } from "./card-statement-detail";
import type { Account, Transaction } from "../types";

const card = { id: "c1", name: "國泰卡", type: "credit", opening_balance: 0, deleted_at: null } as unknown as Account;
const card2 = { id: "c2", name: "玉山卡", type: "credit", opening_balance: 0, deleted_at: null } as unknown as Account;
const bank = { id: "b1", name: "國泰活存", type: "bank", opening_balance: 0, deleted_at: null } as unknown as Account;
const tx = (partial: Partial<Transaction>) =>
  ({ deleted_at: null, borrowed_from: null, borrowed_settled: false, transfer_account_id: null, ...partial }) as Transaction;

const today = "2026-12-16"; // closing 12/8, due 12/24
const rows = [
  tx({ type: "expense", amount: 1000, account_id: "c1", date: "2026-12-03" }), // closed
  tx({ type: "expense", amount: 300, account_id: "c1", date: "2026-12-10" }), // next cycle
  tx({ type: "expense", amount: 200, account_id: "c1", date: "2026-12-12" }), // next cycle
  tx({ type: "income", amount: 50, account_id: "c1", date: "2026-12-13" }), // refund, next cycle
  tx({ type: "expense", amount: 80, account_id: "c1", date: "2026-12-14", borrowed_from: "Amy" }), // pending borrowed: skipped
  tx({ type: "expense", amount: 400, account_id: "c2", date: "2026-12-01" }),
  tx({ type: "transfer", amount: 400, account_id: "b1", transfer_account_id: "c2", date: "2026-12-10" }), // paid
  tx({ type: "transfer", amount: 999, account_id: "b1", transfer_account_id: "c1", date: "2026-12-24" }), // scheduled, future
];
const summary = creditCardDebtSummary([card, card2, bank], rows, today);
const details = cardStatementDetails(summary, rows, today);
assert.equal(details.length, 2);
const [a, b] = details;
assert.equal(a.name, "國泰卡");
assert.equal(a.unpaidDebt, 1000);
assert.equal(a.status, "unpaid");
assert.equal(a.paidSinceClosing, 0);
assert.equal(a.nextCycleAccrued, 450);
assert.equal(a.nextCycleCount, 3);
assert.equal(b.status, "paid");
assert.equal(b.paidSinceClosing, 400);
assert.equal(b.unpaidDebt, 0);
assert.equal(b.nextCycleCount, 0);

// No charges, no payments → "none".
const empty = cardStatementDetails(creditCardDebtSummary([card], [], today), [], today);
assert.equal(empty[0].status, "none");

console.log("card-statement-detail tests passed");
