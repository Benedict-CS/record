import { getClientId } from "@/lib/client-id";
import { db } from "@/lib/db/schema";
import { formatMoney } from "@/lib/format";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import type { Holding } from "@/lib/types";

const INVEST_TARGET_KINDS = ["fund", "stock"] as const;

function centsOf(amount: number) {
  return Math.round(amount * 100);
}

function stamp() {
  return {
    updated_at: new Date().toISOString(),
    client_id: getClientId(),
    sync_status: "pending" as const,
  };
}

/**
 * The bank holds too little. The balance is shown in the ledger's currency, read
 * from an account because books are not part of these write transactions.
 */
export async function shortfallError(bank: Holding): Promise<Error> {
  const account = await db.accounts.where("book_id").equals(bank.book_id).first();
  return new Error(
    `「${bank.name}」餘額不足，目前 ${formatMoney(bank.amount, account?.currency)}`,
  );
}

async function loadPair(
  bookId: string,
  sourceId: string,
  targetId: string,
) {
  if (sourceId === targetId) {
    throw new Error("扣款和買進不能是同一筆存款");
  }
  const [source, target] = await Promise.all([
    db.holdings.get(sourceId),
    db.holdings.get(targetId),
  ]);
  if (!source || source.deleted_at || source.book_id !== bookId) {
    throw new Error("找不到要扣款的銀行存款");
  }
  if (!target || target.deleted_at || target.book_id !== bookId) {
    throw new Error("找不到要買進的股票或基金");
  }
  if (!isSpendableBankHolding(source.kind)) {
    throw new Error("只能從活存或定存扣款");
  }
  if (!(INVEST_TARGET_KINDS as readonly string[]).includes(target.kind)) {
    throw new Error("定期定額只能買進股票或基金");
  }
  return { source, target };
}

/** True once the shares a contribution bought are recorded. Needs stock_trades in scope. */
export async function investIsFilled(tx: {
  id: string;
  target_holding_id: string | null;
}): Promise<boolean> {
  if (!tx.target_holding_id) return false;
  // A deleted stock gives nothing back, and its trades can no longer be opened.
  const target = await db.holdings.get(tx.target_holding_id);
  if (!target || target.deleted_at) return false;
  const fill = await db.stock_trades
    .where("holding_id")
    .equals(tx.target_holding_id)
    .filter((row) => !row.deleted_at && row.source_tx_id === tx.id)
    .first();
  return Boolean(fill);
}

/**
 * Refuse to take a contribution back once its executed shares are recorded: the
 * bank would get the money while the shares stay.
 */
export async function assertInvestNotFilled(
  tx: Parameters<typeof investIsFilled>[0],
): Promise<void> {
  if (await investIsFilled(tx)) {
    throw new Error("這筆定期定額已補記成交股數，請先刪除那筆股票交易");
  }
}

/** Move cash from a bank holding into a stock or fund. Caller holds the write transaction. */
export async function applyInvestMove(input: {
  bookId: string;
  sourceId: string;
  targetId: string;
  amount: number;
  /** Skip missing / deleted holdings, as the delete being undone did. */
  lenient?: boolean;
}): Promise<void> {
  let source;
  let target;
  try {
    ({ source, target } = await loadPair(
      input.bookId,
      input.sourceId,
      input.targetId,
    ));
  } catch (error) {
    if (input.lenient) return;
    throw error;
  }
  const nextSource = centsOf(source.amount) - centsOf(input.amount);
  if (nextSource < 0) {
    throw await shortfallError(source);
  }
  const meta = stamp();
  await db.holdings.update(source.id, { amount: nextSource / 100, ...meta });
  await db.holdings.update(target.id, {
    amount: (centsOf(target.amount) + centsOf(input.amount)) / 100,
    ...meta,
  });
}

type InvestMove = { sourceId: string; targetId: string; amount: number };

/**
 * Change a purchase already made. Only the difference moves, so an edit that
 * leaves the money alone works even when the fund is now worth less than was
 * paid in. Caller holds the write transaction.
 */
export async function replaceInvestMove(input: {
  bookId: string;
  previous: InvestMove;
  next: InvestMove;
}): Promise<void> {
  const { bookId, previous, next } = input;
  const before = await loadPair(bookId, previous.sourceId, previous.targetId);
  const after = await loadPair(bookId, next.sourceId, next.targetId);
  const deltas = new Map<string, number>();
  const move = (id: string, cents: number) => deltas.set(id, (deltas.get(id) ?? 0) + cents);
  move(before.source.id, centsOf(previous.amount));
  move(before.target.id, -centsOf(previous.amount));
  move(after.source.id, -centsOf(next.amount));
  move(after.target.id, centsOf(next.amount));

  const meta = stamp();
  const rows = new Map(
    [before.source, before.target, after.source, after.target].map((row) => [row.id, row]),
  );
  for (const row of rows.values()) {
    const delta = deltas.get(row.id) ?? 0;
    if (delta === 0) continue;
    let cents = centsOf(row.amount) + delta;
    if (cents < 0) {
      if (row.id === next.sourceId) {
        throw await shortfallError(row);
      }
      // The fund fell below what was paid in: it stops at 0, as on delete.
      cents = 0;
    }
    await db.holdings.update(row.id, { amount: cents / 100, ...meta });
  }
}

/** Undo a purchase. Caller holds the write transaction. */
export async function reverseInvestMove(input: {
  bookId: string;
  sourceId: string;
  targetId: string;
  amount: number;
  /**
   * Used on delete: skip missing / deleted holdings instead of throwing, and
   * still refund the bank when the target is now worth less than was paid in.
   */
  lenient?: boolean;
}): Promise<void> {
  let source;
  let target;
  try {
    ({ source, target } = await loadPair(
      input.bookId,
      input.sourceId,
      input.targetId,
    ));
  } catch (error) {
    if (input.lenient) return;
    throw error;
  }
  let nextTarget = centsOf(target.amount) - centsOf(input.amount);
  if (nextTarget < 0 && input.lenient) nextTarget = 0;
  if (nextTarget < 0) {
    throw await shortfallError(target);
  }
  const meta = stamp();
  await db.holdings.update(target.id, { amount: nextTarget / 100, ...meta });
  await db.holdings.update(source.id, {
    amount: (centsOf(source.amount) + centsOf(input.amount)) / 100,
    ...meta,
  });
}
