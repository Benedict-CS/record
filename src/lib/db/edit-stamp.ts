type Stamped = { updated_at?: string; sync_status?: string };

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
