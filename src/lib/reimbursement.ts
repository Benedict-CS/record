import { roundMoney } from "./calculator";
import type { Holding, SplitShare, Transaction } from "@/lib/types";

/**
 * Amount shown on expense rows and in "花" day totals.
 * Full cash out until 銷帳/還款; after received, deduct company reimbursements
 * and friends' repaid split shares (報帳/分帳扣除).
 * Account balances and month net always use the full transaction.amount.
 */
export function expenseDisplayAmount(tx: Pick<
  Transaction,
  "type" | "amount" | "reimbursable_amount" | "reimbursement_status"
> & { splits?: SplitShare[] | null }): number {
  if (tx.type !== "expense") return tx.amount;
  let deduct = 0;
  const reimb = tx.reimbursable_amount;
  if (
    reimb != null &&
    reimb > 0 &&
    tx.reimbursement_status === "received"
  ) {
    deduct += reimb;
  }
  if (tx.splits?.length) {
    for (const share of tx.splits) {
      if (share.settled && share.amount > 0) {
        deduct += share.amount;
      }
    }
  }
  return roundMoney(Math.max(0, tx.amount - deduct));
}

/** Note prefix releaseHold() writes on the refund income. */
export const HOLD_REFUND_NOTE_PREFIX = "退回：";

/**
 * Ids of refund incomes that belong to a hold in the same list.
 * Pair with isHoldRefundIncome so every aggregation skips the same rows.
 */
export function holdRefundIncomeIds(
  transactions: readonly Pick<Transaction, "type" | "release_transaction_id">[],
): Set<string> {
  const ids = new Set<string>();
  for (const tx of transactions) {
    if (tx.type === "hold" && tx.release_transaction_id) {
      ids.add(tx.release_transaction_id);
    }
  }
  return ids;
}

/**
 * A hold refund is cash coming back, not earnings. Same-period refunds are
 * matched by id; a refund booked in a later month is matched by note prefix.
 */
export function isHoldRefundIncome(
  tx: Pick<Transaction, "id" | "type" | "note">,
  refundIds: ReadonlySet<string>,
): boolean {
  if (tx.type !== "income") return false;
  return refundIds.has(tx.id) || tx.note.startsWith(HOLD_REFUND_NOTE_PREFIX);
}

/**
 * Copying makes sense for entries of their own. A card payment, a 定期定額 buy
 * and a hold refund belong to something else, and a copied refund would never
 * count as income.
 */
export function canCopyEntry(tx: Pick<Transaction, "type" | "note">): boolean {
  if (tx.type === "transfer" || tx.type === "invest") return false;
  return tx.type !== "income" || !tx.note.startsWith(HOLD_REFUND_NOTE_PREFIX);
}

export function isReimbursementPending(
  tx: Pick<
    Transaction,
    "type" | "reimbursable_amount" | "reimbursement_status"
  >,
): boolean {
  return (
    tx.type === "expense" &&
    tx.reimbursable_amount != null &&
    tx.reimbursable_amount > 0 &&
    tx.reimbursement_status === "pending"
  );
}

export function isReimbursementReceived(
  tx: Pick<
    Transaction,
    "type" | "reimbursable_amount" | "reimbursement_status"
  >,
): boolean {
  return (
    tx.type === "expense" &&
    tx.reimbursable_amount != null &&
    tx.reimbursable_amount > 0 &&
    tx.reimbursement_status === "received"
  );
}

/** Deposit a received reimbursement currently has sitting in a savings holding. */
export interface ReimbursementCredit {
  holdingId: string | null;
  amount: number;
}

/**
 * Money this row has put into a savings holding. A deleted row holds nothing,
 * and older received rows without a stored holding never moved money.
 */
export function reimbursementCredit(
  tx: Pick<Transaction, "type" | "reimbursable_amount" | "reimbursement_status"> &
    Partial<Pick<Transaction, "reimbursement_holding_id" | "deleted_at">>,
): ReimbursementCredit {
  const amount = tx.reimbursable_amount ?? 0;
  if (
    tx.deleted_at ||
    tx.type !== "expense" ||
    tx.reimbursement_status !== "received" ||
    !tx.reimbursement_holding_id ||
    amount <= 0
  ) {
    return { holdingId: null, amount: 0 };
  }
  return { holdingId: tx.reimbursement_holding_id, amount };
}

/** Balance moves for a change of credit. Empty when nothing has to be written. */
export function reimbursementCreditMoves(
  previous: ReimbursementCredit,
  next: ReimbursementCredit,
): { holdingId: string; delta: number }[] {
  const moves =
    previous.holdingId === next.holdingId
      ? [{ holdingId: next.holdingId, delta: roundMoney(next.amount - previous.amount) }]
      : [
          { holdingId: previous.holdingId, delta: -previous.amount },
          { holdingId: next.holdingId, delta: next.amount },
        ];
  return moves.filter(
    (move): move is { holdingId: string; delta: number } =>
      Boolean(move.holdingId) && move.delta !== 0,
  );
}

/** Reimbursements are only ever paid into the 國泰 (Cathay) savings account. */
export const REIMBURSEMENT_BANK_PATTERN = /國泰/;

export const REIMBURSEMENT_HOLDING_MISSING =
  "找不到國泰活存，請先在「存款」新增國泰活存";

/**
 * The savings holding that receives reimbursements: live, kind "savings",
 * name or institution contains 國泰. Lowest sort_order wins when several
 * match. Returns null when none exists (callers should surface
 * REIMBURSEMENT_HOLDING_MISSING instead of skipping silently).
 */
export function findReimbursementHolding<
  T extends Pick<Holding, "kind" | "name" | "institution" | "deleted_at"> &
    Partial<Pick<Holding, "sort_order" | "book_id">>,
>(holdings: readonly T[], bookId?: string): T | null {
  const matches = holdings.filter(
    (holding) =>
      !holding.deleted_at &&
      holding.kind === "savings" &&
      (bookId === undefined || holding.book_id === undefined || holding.book_id === bookId) &&
      REIMBURSEMENT_BANK_PATTERN.test(`${holding.name ?? ""}${holding.institution ?? ""}`),
  );
  if (matches.length === 0) return null;
  return [...matches].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))[0];
}
