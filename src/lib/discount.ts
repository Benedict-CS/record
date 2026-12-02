import { roundMoney } from "./calculator";
import type { Transaction } from "./types";

export const DISCOUNT_SOURCE_MAX = 24;

export const DISCOUNT_SOURCE_PRESETS = [
  "全支付",
  "PX Pay",
  "國泰小樹點",
  "優惠券",
  "LINE POINTS",
] as const;

/** Normalize a discount source label; empty/whitespace returns null. */
export function normalizeDiscountSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, DISCOUNT_SOURCE_MAX);
  return trimmed.length > 0 ? trimmed : null;
}

/** Normalize a discount amount; non-positive or non-finite returns null. */
export function normalizeDiscountAmount(value: unknown): number | null {
  if (value == null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rounded = roundMoney(num);
  return rounded > 0 ? rounded : null;
}

/** True when an expense transaction records a point or coupon discount. */
export function hasDiscount(
  tx: Pick<Transaction, "type" | "discount_amount">,
): tx is Pick<Transaction, "type" | "discount_amount"> & { discount_amount: number } {
  return (
    tx.type === "expense" &&
    tx.discount_amount != null &&
    Number.isFinite(tx.discount_amount) &&
    tx.discount_amount > 0
  );
}

/** Original price before discount: actual paid amount + discount amount. */
export function originalExpenseAmount(
  tx: Pick<Transaction, "type" | "amount" | "discount_amount">,
): number {
  const paid = Number.isFinite(tx.amount) ? tx.amount : 0;
  if (!hasDiscount(tx)) return roundMoney(paid);
  return roundMoney(paid + tx.discount_amount);
}

export interface DiscountSourceBreakdown {
  source: string;
  amount: number;
  count: number;
  percent: number;
}

export interface DiscountSummary {
  total: number;
  count: number;
  originalTotal: number;
  bySource: DiscountSourceBreakdown[];
}

/** Aggregate discount totals and per-source breakdown for a list of transactions. */
export function summarizeDiscounts(
  transactions: readonly Pick<
    Transaction,
    "type" | "amount" | "discount_amount" | "discount_source"
  >[],
): DiscountSummary {
  let total = 0;
  let count = 0;
  let originalTotal = 0;
  const map = new Map<string, { amount: number; count: number }>();

  for (const tx of transactions) {
    if (!hasDiscount(tx)) continue;
    const discount = roundMoney(tx.discount_amount);
    const source = normalizeDiscountSource(tx.discount_source) ?? "其他折抵";
    total = roundMoney(total + discount);
    count += 1;
    originalTotal = roundMoney(originalTotal + originalExpenseAmount(tx));
    const bucket = map.get(source) ?? { amount: 0, count: 0 };
    bucket.amount = roundMoney(bucket.amount + discount);
    bucket.count += 1;
    map.set(source, bucket);
  }

  const bySource: DiscountSourceBreakdown[] = [...map.entries()]
    .map(([source, bucket]) => ({
      source,
      amount: bucket.amount,
      count: bucket.count,
      percent: total > 0 ? (bucket.amount / total) * 100 : 0,
    }))
    .sort((a, b) => b.amount - a.amount || b.count - a.count || a.source.localeCompare(b.source));

  return {
    total,
    count,
    originalTotal,
    bySource,
  };
}
