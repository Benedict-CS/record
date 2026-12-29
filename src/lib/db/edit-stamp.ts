type Stamped = { updated_at?: string; sync_status?: string };
type Balance = Stamped & { moved_from?: string | null };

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

/**
 * An unsent balance keeps the cloud version it started from, so that the sync
 * notices when another device moved it meanwhile (see sync/balance-merge.ts).
 * A balance typed by hand is saved with `moved_from: null`.
 */
export function balanceStart(changes: Balance, row: Balance): Pick<Balance, "moved_from"> | undefined {
  if (changes.sync_status === "synced") return { moved_from: undefined };
  if (changes.sync_status !== "pending" || row.sync_status !== "synced") return undefined;
  return changes.moved_from === undefined ? { moved_from: row.updated_at } : undefined;
}

/** The "updating" hook of every synced table: what to store besides the changes themselves. */
export function editHook(table: string, changes: Balance, row: Balance): Partial<Balance> {
  const updated_at = laterEditStamp(changes, row);
  return {
    ...(updated_at ? { updated_at } : {}),
    ...(table === "holdings" ? balanceStart(changes, row) : {}),
  };
}
