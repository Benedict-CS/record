import { roundMoney } from "./calculator";
import type { Transaction } from "./types";

export const BORROWED_NAME_MAX = 20;

export function normalizeBorrowedName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, BORROWED_NAME_MAX);
}

/** Whether a transaction has a borrowed/advanced debt recorded. */
export function isBorrowed(
  tx: Pick<Transaction, "type" | "borrowed_from">,
): boolean {
  return (
    tx.type === "expense" &&
    typeof tx.borrowed_from === "string" &&
    tx.borrowed_from.trim().length > 0
  );
}

/** Whether a borrowed debt is still waiting to be repaid. */
export function isBorrowedPending(
  tx: Pick<Transaction, "type" | "borrowed_from" | "borrowed_settled">,
): boolean {
  return isBorrowed(tx) && !tx.borrowed_settled;
}

/** Whether a borrowed debt has already been repaid. */
export function isBorrowedSettled(
  tx: Pick<Transaction, "type" | "borrowed_from" | "borrowed_settled">,
): boolean {
  return isBorrowed(tx) && Boolean(tx.borrowed_settled);
}

/** Name of the person who fronted the money. */
export function borrowedPayer(
  tx: Pick<Transaction, "borrowed_from">,
): string {
  return tx.borrowed_from?.trim() || "他人";
}

/** Amount borrowed/advanced. Falls back to full transaction amount. */
export function borrowedAmount(
  tx: Pick<Transaction, "amount" | "borrowed_amount">,
): number {
  if (
    tx.borrowed_amount != null &&
    Number.isFinite(tx.borrowed_amount) &&
    tx.borrowed_amount > 0
  ) {
    return roundMoney(tx.borrowed_amount);
  }
  return roundMoney(tx.amount);
}
