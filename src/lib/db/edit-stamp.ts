type Stamped = { updated_at?: string; sync_status?: string };
type Versioned = Stamped & { moved_from?: string | null };

/**
 * An edit must never carry an earlier `updated_at` than the row it changes:
 * last-writer-wins would drop it in the cloud, without a word. That happens on
 * a device whose clock is behind the one that saved the row last. Returns the
 * stamp to use instead, or undefined when the edit's own stamp is fine.
 */
export function laterEditStamp(changes: Stamped, row: Stamped): string | undefined {
  if ((changes.sync_status ?? row.sync_status) !== "pending") return undefined;
  if (!changes.updated_at || !row.updated_at || changes.updated_at === row.updated_at) return undefined;
  const next = Date.parse(changes.updated_at);
  const current = Date.parse(row.updated_at);
  if (!Number.isFinite(next) || !Number.isFinite(current) || next > current) return undefined;
  return new Date(current + 1).toISOString();
}

/** Rows that move a bank balance, and the balances themselves. */
const VERSIONED = new Set(["holdings", "transactions", "stock_trades"]);

/**
 * An unsent balance or entry keeps the cloud version it started from, so that
 * the sync notices when another device changed it meanwhile (see
 * sync/balance-merge.ts). A balance typed by hand is saved with `moved_from: null`.
 */
export function startVersion(changes: Versioned, row: Versioned): Pick<Versioned, "moved_from"> | undefined {
  if (changes.sync_status === "synced") return { moved_from: undefined };
  // Written as a whole (a restore) while it still waits: it started where it did.
  if (row.sync_status === "pending") {
    return "moved_from" in changes && changes.moved_from === undefined
      ? { moved_from: row.moved_from }
      : undefined;
  }
  if (changes.sync_status !== "pending" || changes.moved_from === null) return undefined;
  return { moved_from: row.updated_at };
}

/** The "updating" hook of every synced table: what to store besides the changes themselves. */
export function editHook(table: string, changes: Versioned, row: Versioned): Partial<Versioned> {
  const updated_at = laterEditStamp(changes, row);
  return {
    ...(updated_at ? { updated_at } : {}),
    ...(VERSIONED.has(table) ? startVersion(changes, row) : {}),
  };
}
