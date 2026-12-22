import type { Holding } from "@/lib/types";

/**
 * The one-shot clean-ups in the sync engine remember "done" in localStorage,
 * so every new phone or cleared browser runs them again on a full download.
 * They were written for rows left by builds up to 2026-09-20 (empty seeded
 * deposits, demo rows, the first transfer feature). A row edited later is the
 * user's own and must never be deleted by them.
 */
export const LEGACY_CLEANUP_BEFORE = "2026-09-21T00:00:00.000Z";

/** Monthly charges posted ahead of their due date, a bug fixed on 2026-11-08. */
export const EARLY_POST_CLEANUP_BEFORE = "2026-11-09T00:00:00.000Z";

export function lastEditedBefore(
  row: { updated_at: string },
  cutoff: string = LEGACY_CLEANUP_BEFORE,
): boolean {
  const at = Date.parse(row.updated_at);
  return Number.isFinite(at) && at < Date.parse(cutoff);
}

/**
 * Empty $0 copies sitting next to another holding with the same book, kind,
 * name and institution. Two deposits that merely share a name (two 定存 at the
 * same bank) both hold money, so they are never duplicates.
 */
export function emptyTwinHoldings<
  T extends Pick<
    Holding,
    "id" | "book_id" | "kind" | "name" | "institution" | "amount" | "updated_at"
  >,
>(live: readonly T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const row of live) {
    const key = JSON.stringify([
      row.book_id,
      row.kind,
      row.name.trim(),
      (row.institution ?? "").trim(),
    ]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const extras: T[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [, ...rest] = [...group].sort(
      (a, b) =>
        Number(b.amount) - Number(a.amount) ||
        b.updated_at.localeCompare(a.updated_at) ||
        a.id.localeCompare(b.id),
    );
    extras.push(...rest.filter((row) => Number(row.amount) === 0));
  }
  return extras;
}
