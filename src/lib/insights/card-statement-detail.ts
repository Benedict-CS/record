import { isBorrowedPending } from "@/lib/borrowed";
import { roundMoney } from "@/lib/calculator";
import type { CreditCardDebtSummary } from "@/lib/credit-card";
import type { Account, Transaction } from "@/lib/types";

type DetailTx = Pick<
  Transaction,
  | "type"
  | "amount"
  | "account_id"
  | "transfer_account_id"
  | "deleted_at"
  | "borrowed_from"
  | "borrowed_settled"
  | "date"
>;

/**
 * - unpaid: the closed statement still has money due
 * - paid: nothing due, and a payment was recorded since the closing date
 * - none: nothing due and nothing paid this cycle (no bill / already settled)
 */
export type ClosedStatementStatus = "unpaid" | "paid" | "none";

export interface CardStatementDetail {
  accountId: string;
  name: string;
  /** 待繳 still owed on the statement that closed on statementDate. */
  unpaidDebt: number;
  /** Payments into this card dated after statementDate, up to asOf. */
  paidSinceClosing: number;
  status: ClosedStatementStatus;
  /** 下期累積 amount (from creditCardDebtSummary). */
  nextCycleAccrued: number;
  /** Charges / refunds on this card dated after statementDate. */
  nextCycleCount: number;
}

/**
 * Per-card breakdown for the Holdings 「看明細」 panel. Amounts come from the
 * statement-aware creditCardDebtSummary; this only adds the payment total and
 * row count for display — it never recomputes the debt split.
 */
export function cardStatementDetails<TAccount extends Pick<Account, "id" | "name" | "type" | "opening_balance" | "deleted_at">>(
  summary: CreditCardDebtSummary<TAccount>,
  transactions: readonly DetailTx[],
  asOf: string,
): CardStatementDetail[] {
  const closing = summary.statementDate;
  return summary.accounts.map((item) => {
    const id = item.account.id;
    let paid = 0;
    let count = 0;
    for (const tx of transactions) {
      if (tx.deleted_at || !tx.date || !closing || tx.date <= closing) continue;
      if (tx.type === "transfer" && tx.transfer_account_id === id && tx.account_id !== id) {
        if (tx.date <= asOf) paid = roundMoney(paid + tx.amount);
        continue;
      }
      if (tx.account_id !== id) continue;
      if (isBorrowedPending(tx)) continue;
      if (tx.type === "expense" || tx.type === "hold" || tx.type === "income" || tx.type === "transfer") {
        count += 1;
      }
    }
    const status: ClosedStatementStatus =
      item.unpaidDebt > 0 ? "unpaid" : paid > 0 ? "paid" : "none";
    return {
      accountId: id,
      name: item.account.name,
      unpaidDebt: item.unpaidDebt,
      paidSinceClosing: paid,
      status,
      nextCycleAccrued: item.nextCycleAccrued,
      nextCycleCount: count,
    };
  });
}
