import type { SupabaseClient } from "@supabase/supabase-js";
import { isBorrowedPending } from "@/lib/borrowed";
import { getClientId } from "@/lib/client-id";
import { db } from "@/lib/db/schema";
import { storedHoldingSpend } from "@/lib/holding-spend";
import { reimbursementCredit } from "@/lib/reimbursement";
import type { CloudHolding, Holding, StockTrade, Transaction } from "@/lib/types";

/**
 * A bank balance is one stored number that entries move. When two devices move
 * it without having heard of each other, both entries reach the cloud, but with
 * last-writer-wins on the balance one of the two movements would be gone. So an
 * unsent balance is not uploaded over one that changed elsewhere: this device's
 * own movements are added to the cloud's number.
 *
 * `moved_from` (set by balanceStart in edit-stamp.ts) is the cloud version an
 * unsent balance started from. A number typed by hand or restored has none: it
 * replaces an older balance, as before.
 */

/** Kinds whose amount entries move. A stock's amount follows its trades. */
const MOVED_KINDS = new Set(["savings", "deposit", "fund"]);
const ID_CHUNK = 150;

/** Holding id → cents. */
type Moves = Map<string, number>;

const centsOf = (amount: number) => Math.round(Number(amount) * 100);
const isLater = (a: string, b: string) => Date.parse(a) > Date.parse(b);

function add(moves: Moves, holdingId: string | null | undefined, cents: number) {
  if (holdingId && cents) moves.set(holdingId, (moves.get(holdingId) ?? 0) + cents);
}

/** What a stored entry has done to each balance. */
export function entryMoves(row: Transaction | undefined): Moves {
  const moves: Moves = new Map();
  if (!row || row.deleted_at) return moves;
  const spend = storedHoldingSpend({
    type: row.type,
    amount: row.amount,
    holdingId: row.holding_id,
    deleted: false,
    borrowedPending: isBorrowedPending(row),
  });
  add(moves, spend.holdingId, spend.sign * centsOf(spend.amount));
  if (row.type === "invest" && row.holding_id && row.target_holding_id) {
    add(moves, row.holding_id, -centsOf(row.amount));
    add(moves, row.target_holding_id, centsOf(row.amount));
  }
  const credit = reimbursementCredit(row);
  add(moves, credit.holdingId, centsOf(credit.amount));
  return moves;
}

/** The same for a stock trade. A monthly purchase was paid by its entry, not by the trade. */
export function tradeMoves(row: StockTrade | undefined): Moves {
  const moves: Moves = new Map();
  if (!row || row.deleted_at || row.settlement_status !== "settled" || row.source_tx_id) return moves;
  add(moves, row.bank_holding_id, (row.action === "buy" ? -1 : 1) * centsOf(row.total_amount));
  return moves;
}

async function unsentBalances(): Promise<Holding[]> {
  const rows = await db.holdings.where("sync_status").equals("pending").toArray();
  return rows.filter((row) => !row.deleted_at && row.moved_from && MOVED_KINDS.has(row.kind));
}

/** The cloud holds a version of this balance that this device did not start from or write. */
function changedElsewhere(theirs: CloudHolding | undefined, mine: Holding): theirs is CloudHolding {
  return Boolean(
    theirs && !theirs.deleted_at &&
    theirs.client_id !== getClientId() &&
    Date.parse(theirs.updated_at) !== Date.parse(mine.moved_from ?? ""),
  );
}

/**
 * Entries that arrive while a balance here waits for its upload: that balance
 * is not replaced by the cloud's, so it has to follow them. `merge` stores the
 * entries; call this inside the transaction that covers both tables.
 */
export async function followPulled<T extends { id: string }>(
  table: { bulkGet(ids: string[]): Promise<(T | undefined)[]> },
  pulled: readonly { id: string }[],
  cloudHoldings: readonly CloudHolding[],
  movesOf: (row: T | undefined) => Moves,
  merge: () => Promise<void>,
): Promise<void> {
  const waiting = (await unsentBalances()).filter((mine) =>
    changedElsewhere(cloudHoldings.find((row) => row.id === mine.id), mine),
  );
  if (!waiting.length || !pulled.length) return merge();
  const ids = pulled.map((row) => row.id);
  const before = (await table.bulkGet(ids)).map(movesOf);
  await merge();
  const after = (await table.bulkGet(ids)).map(movesOf);
  for (const { id, amount } of waiting) {
    const moved = ids.reduce((sum, _, i) => sum + (after[i].get(id) ?? 0) - (before[i].get(id) ?? 0), 0);
    if (moved) await db.holdings.update(id, { amount: (centsOf(amount) + moved) / 100 });
  }
}

async function cloudVersions<T extends { id: string }>(
  supabase: SupabaseClient,
  table: string,
  userId: string,
  ids: string[],
): Promise<Map<string, T>> {
  const found = new Map<string, T>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await supabase
      .from(table)
      .select("*")
      .eq("user_id", userId)
      .in("id", ids.slice(i, i + ID_CHUNK));
    if (error) throw Object.assign(error, { __table: table });
    for (const row of (data ?? []) as T[]) found.set(row.id, row);
  }
  return found;
}

/**
 * Call before an upload. Returns false when everything in the cloud has to be
 * read first; `complete` says that was just done. One small request when a
 * moved balance waits, more only when another device changed it meanwhile.
 */
export async function joinBalances(
  supabase: SupabaseClient,
  userId: string,
  complete: boolean,
  takeCloudRow: (row: CloudHolding) => Promise<void>,
): Promise<boolean> {
  const mine = (await unsentBalances()).filter((row) => row.user_id === userId);
  if (!mine.length) return true;
  const found = await cloudVersions<CloudHolding>(supabase, "holdings", userId, mine.map((row) => row.id));
  const elsewhere = mine
    .filter((row) => changedElsewhere(found.get(row.id), row))
    .map((row) => found.get(row.id) as CloudHolding);
  if (!elsewhere.length) return true;

  const unsent = async () => {
    const [entries, trades] = await Promise.all([
      db.transactions.where("sync_status").equals("pending").toArray(),
      db.stock_trades.where("sync_status").equals("pending").toArray(),
    ]);
    return {
      entries: entries.filter((row) => row.user_id === userId),
      trades: trades.filter((row) => row.user_id === userId),
    };
  };
  const asked = await unsent();
  const known = new Set([...asked.entries, ...asked.trades].map((row) => row.id));
  const [entryCopies, tradeCopies] = [
    await cloudVersions<Transaction>(supabase, "transactions", userId, asked.entries.map((row) => row.id)),
    await cloudVersions<StockTrade>(supabase, "stock_trades", userId, asked.trades.map((row) => row.id)),
  ];

  const result = await db.transaction(
    "rw", db.holdings, db.transactions, db.stock_trades,
    async (): Promise<boolean | "again"> => {
      const { entries, trades } = await unsent();
      // Saved while the cloud was asked: ask again, this time with that entry.
      if ([...entries, ...trades].some((row) => !known.has(row.id))) return "again";
      const changes = [
        ...entries.map((row) => ({
          row, copy: entryCopies.get(row.id),
          from: entryMoves(entryCopies.get(row.id)), to: entryMoves(row),
        })),
        ...trades.map((row) => ({
          row, copy: tradeCopies.get(row.id),
          from: tradeMoves(tradeCopies.get(row.id)), to: tradeMoves(row),
        })),
      ];
      for (const theirs of elsewhere) {
        const local = await db.holdings.get(theirs.id);
        if (!local || local.sync_status !== "pending" || local.deleted_at || !local.moved_from) continue;
        let own = 0; // What the unsent entries still add to the cloud's number.
        let recent = 0; // The same, only entries saved later than that number.
        let overruled = 0; // Counted here, but a newer copy in the cloud wins.
        for (const { row, copy, from, to } of changes) {
          const moved = (to.get(theirs.id) ?? 0) - (from.get(theirs.id) ?? 0);
          if (copy && isLater(copy.updated_at, row.updated_at)) {
            overruled += moved;
            continue;
          }
          own += moved;
          if (isLater(row.updated_at, theirs.updated_at)) recent += moved;
        }
        const start = centsOf(theirs.amount);
        // Both numbers agree once each one's movements are known. If not, an
        // entry is still missing here, or the other balance was typed by hand
        // (from the bank's own figure, which has the earlier entries in it).
        const agrees = centsOf(local.amount) - overruled === start + own;
        if (!agrees && !complete) return false;
        const cents = Math.max(0, start + (agrees ? own : recent));
        const theirsIsNewer = isLater(theirs.updated_at, local.updated_at);
        // Nothing to add: the upload yields to the newer cloud row by itself.
        if (theirsIsNewer && cents === start) continue;
        if (theirsIsNewer) {
          // Its name, rate and so on are newer too; only the balance needs both.
          await db.holdings.update(local.id, { sync_status: "synced" });
          await takeCloudRow(theirs);
        }
        await db.holdings.update(local.id, {
          amount: cents / 100,
          moved_from: theirs.updated_at,
          updated_at: new Date().toISOString(),
          client_id: getClientId(),
          sync_status: "pending",
        });
      }
      return true;
    },
  );
  return result === "again" ? joinBalances(supabase, userId, complete, takeCloudRow) : result;
}
