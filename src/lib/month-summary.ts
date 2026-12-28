import { borrowedAmount, isBorrowedPending } from "@/lib/borrowed";
import { roundMoney } from "@/lib/calculator";
import {
  expenseDisplayAmount,
  holdRefundIncomeIds,
  isHoldRefundIncome,
} from "@/lib/reimbursement";
import type { PeriodSummary, Transaction } from "@/lib/types";

/** Totals of one period. Its own file: the evening push counts spending on the server. */
export function monthSummary(transactions: Transaction[]): PeriodSummary {
  const refundIds = holdRefundIncomeIds(transactions);

  let income = 0;
  let expense = 0;
  let held = 0;
  let heldOutstanding = 0;
  let reimbursablePending = 0;
  let reimbursableReceived = 0;
  let borrowedPending = 0;
  let borrowedPendingSpend = 0;
  let splitSettled = 0;
  for (const tx of transactions) {
    const isPendingBorrowedExpense = isBorrowedPending(tx);
    if (tx.type === "income") {
      if (isHoldRefundIncome(tx, refundIds)) continue;
      income += tx.amount;
    }
    if (tx.type === "expense") {
      if (isPendingBorrowedExpense) {
        // It is a real personal expense/liability, but not a cash outflow yet.
        borrowedPending += borrowedAmount(tx);
        // Net of received reimbursement / settled splits, same as categoryBreakdown.
        borrowedPendingSpend += expenseDisplayAmount(tx);
      } else {
        expense += tx.amount;
      }
      if (tx.reimbursable_amount != null && tx.reimbursable_amount > 0) {
        if (tx.reimbursement_status === "pending") {
          reimbursablePending += tx.reimbursable_amount;
        } else if (tx.reimbursement_status === "received" && !isPendingBorrowedExpense) {
          reimbursableReceived += tx.reimbursable_amount;
        }
      }
      if (tx.splits?.length && !isPendingBorrowedExpense) {
        for (const share of tx.splits) {
          if (share.settled && share.amount > 0) {
            splitSettled += share.amount;
          }
        }
      }
    }
    // Count every hold in-period so later「已退回」does not erase that month's 花費.
    if (tx.type === "hold") {
      held += tx.amount;
      if ((tx.hold_status ?? "held") === "held") heldOutstanding += tx.amount;
    }
  }
  const roundedIncome = roundMoney(income);
  const roundedExpense = roundMoney(expense);
  const roundedHeld = roundMoney(held);
  const roundedHeldOutstanding = roundMoney(heldOutstanding);
  const roundedReimbPending = roundMoney(reimbursablePending);
  const roundedBorrowedPending = roundMoney(borrowedPending);
  const selfPay = roundMoney(
    Math.max(0, roundedExpense - reimbursableReceived - splitSettled) + borrowedPendingSpend,
  );
  return {
    income: roundedIncome,
    expense: roundedExpense,
    held: roundedHeld,
    heldOutstanding: roundedHeldOutstanding,
    outflow: roundMoney(selfPay + roundedHeld),
    // Net uses full cash expense so salary/補助 income is not double-counted.
    net: roundMoney(roundedIncome - roundedExpense),
    reimbursablePending: roundedReimbPending,
    reimbursableReceived: roundMoney(reimbursableReceived),
    borrowedPending: roundedBorrowedPending,
    selfPay,
  };
}
