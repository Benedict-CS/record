import { roundMoney } from "./calculator";
import type { StockTrade, Transaction } from "./types";

export const FEE_PRESETS = [1, 12, 15, 20] as const;

/** The amount recorded against cash/card includes the base purchase plus its fee. */
export function totalWithFee(baseAmount: number | null, feeAmount: number | null): number | null {
  if (baseAmount == null || !Number.isFinite(baseAmount)) return null;
  const fee = feeAmount != null && Number.isFinite(feeAmount) && feeAmount > 0
    ? feeAmount
    : 0;
  return roundMoney(baseAmount + fee);
}

/** Normalize a fee amount; non-positive or non-finite returns null. */
export function normalizeFeeAmount(value: unknown): number | null {
  if (value == null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rounded = roundMoney(num);
  return rounded > 0 ? rounded : null;
}

/** True when a transaction records a fee included inside `amount`. */
export function hasFee(
  tx: Pick<Transaction, "type" | "fee_amount">,
): tx is Pick<Transaction, "type" | "fee_amount"> & { fee_amount: number } {
  return (
    (tx.type === "expense" || tx.type === "transfer" || tx.type === "hold") &&
    tx.fee_amount != null &&
    Number.isFinite(tx.fee_amount) &&
    tx.fee_amount > 0
  );
}

/** Base amount before fee (`amount - fee_amount`), clamped to >= 0. */
export function baseAmountWithoutFee(
  tx: Pick<Transaction, "type" | "amount" | "fee_amount">,
): number {
  const total = Number.isFinite(tx.amount) ? tx.amount : 0;
  if (!hasFee(tx)) return roundMoney(total);
  return roundMoney(Math.max(0, total - tx.fee_amount));
}

export interface FeeSummary {
  /** Sum of transaction fees + stock trade fees & taxes. */
  total: number;
  txFeeTotal: number;
  txCount: number;
  stockFeeTotal: number;
  stockTaxTotal: number;
  stockCount: number;
}

/** Aggregate transaction fees and stock trading fees/taxes for a period. */
export function summarizeFees(
  transactions: readonly Pick<Transaction, "type" | "amount" | "fee_amount">[],
  stockTrades: readonly (Pick<StockTrade, "fee" | "tax"> & Partial<Pick<StockTrade, "fee_twd" | "tax_twd">>)[] = [],
): FeeSummary {
  let txFeeTotal = 0;
  let txCount = 0;
  for (const tx of transactions) {
    if (!hasFee(tx)) continue;
    txFeeTotal = roundMoney(txFeeTotal + tx.fee_amount);
    txCount += 1;
  }

  let stockFeeTotal = 0;
  let stockTaxTotal = 0;
  let stockCount = 0;
  for (const trade of stockTrades) {
    const feeValue = trade.fee_twd ?? trade.fee;
    const taxValue = trade.tax_twd ?? trade.tax;
    const fee = Number.isFinite(feeValue) && feeValue > 0 ? roundMoney(feeValue) : 0;
    const tax = Number.isFinite(taxValue) && taxValue > 0 ? roundMoney(taxValue) : 0;
    if (fee > 0 || tax > 0) {
      stockFeeTotal = roundMoney(stockFeeTotal + fee);
      stockTaxTotal = roundMoney(stockTaxTotal + tax);
      stockCount += 1;
    }
  }

  return {
    total: roundMoney(txFeeTotal + stockFeeTotal + stockTaxTotal),
    txFeeTotal,
    txCount,
    stockFeeTotal,
    stockTaxTotal,
    stockCount,
  };
}
