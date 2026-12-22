/** PostgREST returns at most this many rows unless the client asks for the next page. */
export const PULL_PAGE_SIZE = 1000;

/**
 * Bump when a device that already synced must download the whole ledger again.
 * Older cursors stop at the first thousand rows and then skip the rest.
 */
export const FULL_PULL_VERSION = 2;

export function needsFullCloudPull(input: {
  forceFull?: boolean;
  since: string | null | undefined;
  localCount: number;
  pullVersion: number | null | undefined;
  storageFlag?: boolean;
  /** From fullPullIsDue: the daily safety-net full pull is owed. */
  fullPullDue?: boolean;
}): boolean {
  return Boolean(
    input.forceFull ||
      !input.since ||
      input.localCount === 0 ||
      input.pullVersion !== FULL_PULL_VERSION ||
      input.storageFlag ||
      input.fullPullDue,
  );
}

/**
 * Daily safety-net full pull. Rows keep their edit-time updated_at when they
 * are uploaded (so last-writer-wins stays honest), which means a row edited
 * offline long ago and uploaded later carries an old stamp. Other devices'
 * incremental pulls (updated_at > cursor - overlap) never see it. One full
 * download per device per day picks those rows up; the ledger is small, so
 * this stays well inside the Supabase free tier.
 */
export const FULL_PULL_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function fullPullIsDue(
  lastFullPullAt: string | null | undefined,
  nowMs: number,
  intervalMs = FULL_PULL_INTERVAL_MS,
): boolean {
  if (!lastFullPullAt) return true;
  const at = Date.parse(lastFullPullAt);
  if (!Number.isFinite(at)) return true;
  const age = nowMs - at;
  // A clock that jumped backwards counts as due rather than never due.
  return age < 0 || age >= intervalMs;
}

type PullRow = { id?: string | null };

/**
 * Keep one page of a cloud pull. A short page is the end. A repeated first id
 * means the server ignored the offset, so the page is dropped instead of
 * appended forever.
 */
export function takePullPage<T extends PullRow>(
  page: readonly T[],
  seenFirstIds: Set<string>,
  pageSize = PULL_PAGE_SIZE,
): { rows: readonly T[]; done: boolean } {
  const firstId = page[0]?.id ?? null;
  if (firstId && seenFirstIds.has(firstId)) {
    return { rows: [], done: true };
  }
  if (firstId) seenFirstIds.add(firstId);
  return { rows: page, done: page.length < pageSize };
}

/**
 * Overlap subtracted from the cursor on incremental pulls. Rows are stamped
 * with the uploading device's clock, so a small skew or an upload that landed
 * while this device was pulling would otherwise fall just before the cursor.
 * Re-downloading a minute of rows is cheap; missing one is permanent.
 */
export const PULL_OVERLAP_MS = 60_000;

/**
 * A pull this recent is fresh enough that a sync triggered by a local edit can
 * push only. Saves nine table reads per edit on the free tier.
 */
export const PULL_FRESH_MS = 30_000;

/** An automatic write may rely on local data pulled within this window. */
export const AUTO_WRITE_FRESH_MS = 2 * 60_000;

/**
 * True when the app must pull before it writes money on its own (a recurring
 * post, a settlement). A phone app left suspended for days, or an account
 * signed in again, wakes with old bank balances; posting on those stamps the
 * stale balance as the newest and it overwrites the cloud. Each due item asks
 * at most once per session, so one that keeps failing never causes polling.
 */
export function autoWriteNeedsPull(input: {
  signedIn: boolean;
  online: boolean;
  dueKeys: readonly string[];
  askedKeys: ReadonlySet<string>;
  state: Parameters<typeof pullIsFresh>[0];
  nowMs: number;
}): boolean {
  if (!input.signedIn || !input.online) return false;
  if (!input.dueKeys.some((key) => !input.askedKeys.has(key))) return false;
  return !pullIsFresh(input.state, input.nowMs, AUTO_WRITE_FRESH_MS);
}

export function incrementalSince(
  since: string | null | undefined,
  overlapMs = PULL_OVERLAP_MS,
): string | null {
  if (!since) return null;
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - overlapMs).toISOString();
}

/** True when the last completed pull is recent and current-version. */
export function pullIsFresh(
  state:
    | { last_pulled_at?: string | null; pull_version?: number | null }
    | null
    | undefined,
  nowMs: number,
  windowMs = PULL_FRESH_MS,
): boolean {
  if (!state?.last_pulled_at) return false;
  if (state.pull_version !== FULL_PULL_VERSION) return false;
  const at = Date.parse(state.last_pulled_at);
  if (!Number.isFinite(at)) return false;
  const age = nowMs - at;
  // A clock that jumped backwards reads as stale, not as fresh forever.
  return age >= 0 && age < windowMs;
}
