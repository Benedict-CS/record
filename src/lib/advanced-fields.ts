import { normalizeDiscountAmount } from "@/lib/discount";
import { parseSplits } from "@/lib/split";
import { TREAT_TAG } from "@/lib/transaction-tag";
import type { Transaction } from "@/lib/types";

/**
 * Whether a saved record uses any field that lives under 更多選項
 * (折抵、手續費、待報銷、請客、別人先幫我付、分帳、收據).
 * Used once when a form loads so the panel starts open for such records;
 * later edits inside the panel never collapse it.
 */
export function recordHasAdvancedValue(
  tx: Transaction | null | undefined,
): boolean {
  if (!tx) return false;
  const isExpense = tx.type === "expense";
  if (isExpense) {
    if (normalizeDiscountAmount(tx.discount_amount) != null) return true;
    if (tx.reimbursable_amount != null && tx.reimbursable_amount > 0) return true;
    if (tx.tag === TREAT_TAG) return true;
    if (tx.borrowed_from) return true;
    if ((parseSplits(tx.splits)?.length ?? 0) > 0) return true;
  }
  if ((isExpense || tx.type === "hold") && tx.fee_amount != null && tx.fee_amount > 0) {
    return true;
  }
  return Boolean(tx.receipt_path);
}
