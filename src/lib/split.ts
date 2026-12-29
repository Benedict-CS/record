import { roundMoney } from "./calculator";
import { formatMoney, type MoneyCurrency } from "./format";
import type { SplitShare } from "./types";

export const SPLIT_NAME_MAX = 20;
export const SPLIT_MAX_PEOPLE = 8;

export function normalizeSplitName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, SPLIT_NAME_MAX);
}

export function parseSplits(value: unknown): SplitShare[] | null {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return parseSplits(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const rows: SplitShare[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const name = normalizeSplitName((row as SplitShare).name);
    const amount = roundMoney(Number((row as SplitShare).amount));
    if (!name || !(amount > 0)) continue;
    const settled = Boolean((row as SplitShare).settled);
    // Shares are listed and settled by name, so one person has one open share.
    const same = rows.find((item) => item.name === name && Boolean(item.settled) === settled);
    if (same) {
      same.amount = roundMoney(same.amount + amount);
      continue;
    }
    rows.push(settled ? { name, amount, settled: true } : { name, amount });
    if (rows.length >= SPLIT_MAX_PEOPLE) break;
  }
  return rows.length > 0 ? rows : null;
}

export function splitTotal(splits: SplitShare[] | null | undefined): number {
  if (!splits?.length) return 0;
  return roundMoney(splits.reduce((sum, row) => sum + row.amount, 0));
}

/** Total amount of shares marked as settled (paid back). */
export function splitSettledTotal(splits: SplitShare[] | null | undefined): number {
  if (!splits?.length) return 0;
  return roundMoney(
    splits.reduce((sum, row) => sum + (row.settled ? row.amount : 0), 0),
  );
}

/** Total amount of shares still pending repayment. */
export function splitPendingTotal(splits: SplitShare[] | null | undefined): number {
  if (!splits?.length) return 0;
  return roundMoney(
    splits.reduce((sum, row) => sum + (row.settled ? 0 : row.amount), 0),
  );
}

/** What you still cover after others' shares. */
export function splitSelfPay(
  amount: number,
  splits: SplitShare[] | null | undefined,
): number {
  return roundMoney(Math.max(0, amount - splitTotal(splits)));
}

export function splitsOverAmount(
  amount: number,
  splits: SplitShare[] | null | undefined,
): boolean {
  return splitTotal(splits) > amount + 0.001;
}

/** True when pending/settled reimbursements plus split shares exceed the paid amount. */
export function deductionsOverAmount(
  amount: number,
  reimbursable: number | null | undefined,
  splits: SplitShare[] | null | undefined,
): boolean {
  const reimb = reimbursable != null && reimbursable > 0 ? roundMoney(reimbursable) : 0;
  return roundMoney(reimb + splitTotal(splits)) > roundMoney(amount) + 0.001;
}

/** `amount`: what was paid, less a reimbursement that has arrived. */
export function splitsSummary(
  amount: number,
  splits: SplitShare[] | null | undefined,
  currency?: MoneyCurrency,
): string | null {
  if (!splits?.length) return null;
  const self = formatMoney(splitSelfPay(amount, splits), currency);
  const pending = splits.filter((row) => !row.settled);
  const settled = splits.filter((row) => row.settled);

  if (pending.length === 0) {
    return `分帳已全還 · 自己 ${self}`;
  }
  if (settled.length === 0) {
    const names = pending.map((row) => row.name).join("、");
    return `分帳待還 ${formatMoney(splitPendingTotal(splits), currency)} (${names}) · 自己 ${self}`;
  }
  const pendingNames = pending.map((row) => row.name).join("、");
  return `待還 ${formatMoney(splitPendingTotal(splits), currency)} (${pendingNames}) · 已還 ${formatMoney(splitSettledTotal(splits), currency)} · 自己 ${self}`;
}
