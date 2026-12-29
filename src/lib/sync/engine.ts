import { safeStorage } from "@/lib/safe-storage";
import { dedupeSeedDuplicates, ensureOwnerLedger } from "@/lib/db/seed";
import { todayLocal } from "@/lib/format";
import {
  getOwnerId,
  readActiveBookId,
  sameOwner,
  writeActiveBookId,
} from "@/lib/db/owner";
import { db } from "@/lib/db/schema";
import {
  FULL_PULL_VERSION,
  PULL_PAGE_SIZE,
  autoWriteNeedsPull,
  fullPullIsDue,
  incrementalSince,
  needsFullCloudPull,
  pullIsFresh,
  takePullPage,
} from "@/lib/sync/pull-page";
import { entryMoves, followPulled, joinBalances, tradeMoves } from "@/lib/sync/balance-merge";
import { emptyTwinHoldings, lastEditedBefore } from "@/lib/sync/legacy-cleanup";
import { withTabLockOrSkip } from "@/lib/sync/tab-lock";
import {
  missingColumnName,
  plainSyncFailure,
  preserveUnsyncedField,
  remoteWins,
  withoutColumn,
} from "@/lib/sync/schema-compat";
import { isLocalReceiptPath } from "@/lib/receipt";
import { parseSplits } from "@/lib/split";
import { roundStockPrice } from "@/lib/stocks";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";
import { pullMissingReceipts, pushLocalReceipts } from "@/lib/sync/receipts";
import type {
  CloudAccount,
  CloudBook,
  CloudBudget,
  CloudCategory,
  CloudHolding,
  CloudRecurringRule,
  CloudStockTrade,
  CloudTemplate,
  CloudTransaction,
  SyncStatus,
  SyncUiStatus,
} from "@/lib/types";

type Listener = (status: SyncUiStatus, message?: string) => void;

const listeners = new Set<Listener>();
let currentStatus: SyncUiStatus = "local";
let currentMessage: string | undefined;
let syncing = false;
let syncBlocked = false;
/** The whole current sync chain (including a queued follow-up), if any. */
let inFlight: Promise<void> | null = null;
let rerunQueued = false;
let rerunForceFull = false;

/** Aborted by blockSync so a chain still waiting for the tab lock gives up. */
let lockWaitAbort: AbortController | null = null;

/** Stop new syncs until unblockSync. In-flight work is left to finish. */
export function blockSync() {
  syncBlocked = true;
  lockWaitAbort?.abort();
}

export function unblockSync() {
  syncBlocked = false;
}

/** Upper bound on waitForSyncIdle, so sign-out cannot hang on a stuck request. */
const SYNC_IDLE_WAIT_MS = 20_000;

export function waitForSyncIdle(): Promise<void> {
  if (!inFlight) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SYNC_IDLE_WAIT_MS);
    void inFlight?.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function getSyncStatus() {
  return { status: currentStatus, message: currentMessage };
}

export function resetLocalSyncStatus() {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    setStatus("offline");
    return;
  }
  setStatus("local", "未登入");
}

export function subscribeSyncStatus(listener: Listener) {
  listeners.add(listener);
  listener(currentStatus, currentMessage);
  return () => {
    listeners.delete(listener);
  };
}

let initialSyncSettled = false;
const settledWaiters = new Set<() => void>();

/**
 * Resolves when this session's first sync attempt finished (synced, failed,
 * offline or signed out), or after `timeoutMs` at the latest. Automatic
 * writers wait for it so they never act on stale local data and then
 * overwrite newer cloud rows with a fresh timestamp.
 */
export function whenInitialSyncSettled(timeoutMs = 20_000): Promise<void> {
  if (initialSyncSettled) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      settledWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    settledWaiters.add(done);
  });
}

const autoWriteAsked = new Set<string>();

/**
 * Call right before automatic writes with one key per item that is due.
 * Pulls first when this device's data is old (see autoWriteNeedsPull); gives
 * up waiting after `timeoutMs` so a hung request cannot block posting forever.
 */
export async function pullBeforeAutoWrites(
  dueKeys: readonly string[],
  timeoutMs = 20_000,
): Promise<void> {
  const ownerId = getOwnerId();
  if (!ownerId || !dueKeys.length || !isSupabaseConfigured()) return;
  const keys = dueKeys.map((key) => `${ownerId}:${key}`);
  const needed = autoWriteNeedsPull({
    signedIn: true,
    online: navigator.onLine,
    dueKeys: keys,
    askedKeys: autoWriteAsked,
    state: await db.sync_state.get(syncStateKey(ownerId)),
    nowMs: Date.now(),
  });
  if (!needed) return;
  keys.forEach((key) => autoWriteAsked.add(key));
  // Joining a sync already under way is enough: it started with a pull, and
  // runSync() would queue a second round after it.
  await atMost(inFlight ?? runSync(), timeoutMs);
}

/**
 * For rows whose marker says they were written, but which this device lacks.
 * Tables are read separately, so a marker (and the bank balance that goes with
 * it) can arrive one sync before the row. Writing the row again then would
 * take the money from the bank twice. Reads everything once more, once per key
 * and session unless `again`; true when the rows still missing after that are
 * really gone.
 */
export async function confirmMissingRows(
  missingKeys: readonly string[],
  { again = false, timeoutMs = 20_000 }: { again?: boolean; timeoutMs?: number } = {},
): Promise<boolean> {
  const ownerId = getOwnerId();
  if (!ownerId || !isSupabaseConfigured()) return true;
  const keys = missingKeys.map((key) => `${ownerId}:${key}`);
  if (!navigator.onLine || (!again && keys.every((key) => autoWriteAsked.has(key)))) return false;
  keys.forEach((key) => autoWriteAsked.add(key));
  const startedAt = Date.now();
  await atMost(runSync({ forceFull: true }), timeoutMs);
  const state = await db.sync_state.get(syncStateKey(ownerId));
  return Boolean(state?.last_full_pull_at && Date.parse(state.last_full_pull_at) >= startedAt);
}

async function atMost(work: Promise<unknown>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

function setStatus(status: SyncUiStatus, message?: string) {
  currentStatus = status;
  currentMessage = message;
  if (!initialSyncSettled && status !== "syncing") {
    initialSyncSettled = true;
    settledWaiters.forEach((resolve) => resolve());
  }
  listeners.forEach((listener) => listener(status, message));
}

function formatSyncError(error: unknown, context?: string): string {
  const prefix = context ? `${context}：` : "";
  if (!error || typeof error !== "object") {
    return `${prefix}同步失敗，請稍後再試`;
  }
  const row = error as {
    message?: string;
    details?: string;
    hint?: string;
    code?: string;
  };
  const plain = plainSyncFailure(row);
  if (plain) return plain;
  const parts = [row.message, row.details, row.hint, row.code ? `(${row.code})` : ""]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean);
  if (parts.length) return `${prefix}${parts.join(" ")}`;
  if (error instanceof Error && error.message) {
    return `${prefix}${error.message}`;
  }
  return `${prefix}同步失敗，請稍後再試`;
}

function stripSyncStatus<T extends { sync_status: SyncStatus; moved_from?: string | null }>(
  row: T,
): Omit<T, "sync_status" | "moved_from"> {
  const { sync_status, moved_from, ...rest } = row;
  void sync_status; // Both pulled out of the object only to discard them.
  void moved_from;
  return rest;
}

/**
 * After collapse, if the stored active book is empty (or gone) but another live
 * book of the same currency has txs, adopt that id so web lands on KEEP.
 */
async function preferCanonicalActiveBook() {
  if (typeof localStorage === "undefined") return;
  const ownerId = getOwnerId();
  const activeId = readActiveBookId(ownerId);
  const live = (await db.books.toArray()).filter(
    (row) => !row.deleted_at && sameOwner(row.user_id, ownerId),
  );
  if (live.length === 0) return;

  const active = activeId ? live.find((row) => row.id === activeId) : null;
  const activeCount = active
    ? await db.transactions
        .where("book_id")
        .equals(active.id)
        .filter((row) => !row.deleted_at)
        .count()
    : 0;

  if (active && activeCount > 0) return;

  const currency = active?.currency ?? "TWD";
  const candidates = live.filter((row) => row.currency === currency);
  let best: { id: string; count: number } | null = null;
  for (const book of candidates.length ? candidates : live) {
    const count = await db.transactions
      .where("book_id")
      .equals(book.id)
      .filter((row) => !row.deleted_at)
      .count();
    if (!best || count > best.count) best = { id: book.id, count };
  }
  if (best && best.count > 0 && best.id !== activeId) {
    writeActiveBookId(best.id, ownerId);
    window.dispatchEvent(
      new CustomEvent("ledger-active-book", { detail: best.id }),
    );
  } else if (!active) {
    const twd = live.find((row) => row.currency === "TWD");
    const fallback = twd?.id ?? live[0]?.id;
    if (fallback) {
      writeActiveBookId(fallback, ownerId);
      window.dispatchEvent(
        new CustomEvent("ledger-active-book", { detail: fallback }),
      );
    }
  }
}

/** Keep one book per currency+name; re-point children so push does not fork books. */
async function collapseDuplicateBooks() {
  const books = (await db.books.toArray()).filter((row) => !row.deleted_at);
  const groups = new Map<string, typeof books>();
  for (const book of books) {
    const key = `${book.user_id ?? ""}\0${book.currency}\0${book.name.trim()}`;
    const list = groups.get(key) ?? [];
    list.push(book);
    groups.set(key, list);
  }

  const stamp = new Date().toISOString();
  const clientId = "sync-collapse";

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const scored = await Promise.all(
      group.map(async (book) => {
        const txCount = await db.transactions
          .where("book_id")
          .equals(book.id)
          .filter((row) => !row.deleted_at)
          .count();
        return {
          book,
          txCount,
          synced: book.sync_status === "synced" ? 1 : 0,
        };
      }),
    );
    scored.sort((a, b) => {
      // Rows with real transactions beat sync flags — an empty synced seed twin must not win
      // over the cloud KEEP book that actually has Sep transactions.
      if (b.txCount !== a.txCount) return b.txCount - a.txCount;
      if (b.synced !== a.synced) return b.synced - a.synced;
      return a.book.sort_order - b.book.sort_order;
    });

    const keep = scored[0].book;
    for (const { book: extra } of scored.slice(1)) {
      for (const table of [
        db.accounts,
        db.categories,
        db.transactions,
        db.budgets,
        db.templates,
        db.holdings,
        db.recurring_rules,
        db.stock_trades,
      ] as const) {
        const children = await table
          .where("book_id")
          .equals(extra.id)
          .toArray();
        for (const child of children) {
          await table.update(child.id, {
            book_id: keep.id,
            updated_at: stamp,
            client_id: clientId,
            sync_status: "pending",
          });
        }
      }
      await db.books.update(extra.id, {
        deleted_at: stamp,
        updated_at: stamp,
        client_id: clientId,
        sync_status: "pending",
      });
      if (
        typeof localStorage !== "undefined" &&
        readActiveBookId(extra.user_id) === extra.id
      ) {
        writeActiveBookId(keep.id, extra.user_id);
      }
    }
  }

  await dedupeSeedDuplicates();
}

/** A book without transactions can still carry balances, trades, budgets or monthly rules. */
async function bookHoldsMoneyOrPlans(bookId: string): Promise<boolean> {
  const holding = await db.holdings
    .where("book_id")
    .equals(bookId)
    .filter((row) => !row.deleted_at && (Number(row.amount) !== 0 || Number(row.shares ?? 0) !== 0))
    .first();
  if (holding) return true;
  for (const table of [db.stock_trades, db.recurring_rules, db.budgets, db.templates] as const) {
    const rows: { deleted_at?: string | null }[] = await table.where("book_id").equals(bookId).toArray();
    if (rows.some((row) => !row.deleted_at)) return true;
  }
  return false;
}

/** Holdings that live rows point at. An emptied one is not a leftover shell. */
async function linkedHoldingIds() {
  const linked = new Set<string | null | undefined>();
  for (const row of await db.transactions.toArray()) {
    if (row.deleted_at) continue;
    linked.add(row.holding_id).add(row.target_holding_id).add(row.reimbursement_holding_id);
  }
  for (const row of await db.stock_trades.toArray()) {
    if (!row.deleted_at) linked.add(row.holding_id).add(row.bank_holding_id);
  }
  for (const row of await db.recurring_rules.toArray()) {
    if (!row.deleted_at) linked.add(row.holding_id).add(row.target_holding_id);
  }
  return linked;
}

/** Drop empty seed twins that landed next to a real holding of the same name. */
async function collapseDuplicateHoldings(userId: string) {
  const live = (await db.holdings.toArray()).filter(
    (row) => !row.deleted_at && row.user_id === userId,
  );
  const extras = emptyTwinHoldings(live);
  if (!extras.length) return;

  const linked = await linkedHoldingIds();
  const stamp = new Date().toISOString();
  for (const extra of extras) {
    if (linked.has(extra.id)) continue;
    await db.holdings.update(extra.id, {
      deleted_at: stamp,
      updated_at: stamp,
      sync_status: "pending",
    });
  }
}

async function retireTransfersLocally(userId: string) {
  // One-shot per account: after transfers are gone, skip the full-table scan every sync.
  const flagKey = `ledger_retired_transfers_v1:${userId}`;
  if (
    typeof localStorage !== "undefined" &&
    safeStorage.get(flagKey) === "1"
  ) {
    return;
  }

  const stamp = new Date().toISOString();
  const creditAccountIds = new Set(
    (await db.accounts.filter((row) => row.type === "credit").toArray()).map(
      (row) => row.id,
    ),
  );
  const transfers = await db.transactions
    .filter(
      (row) =>
        !row.deleted_at &&
        row.type === "transfer" &&
        row.user_id === userId &&
        lastEditedBefore(row),
    )
    .toArray();
  for (const row of transfers) {
    if (
      Boolean(row.holding_id) ||
      (row.transfer_account_id && creditAccountIds.has(row.transfer_account_id))
    ) {
      continue;
    }
    await db.transactions.update(row.id, {
      deleted_at: stamp,
      updated_at: stamp,
      sync_status: "pending",
    });
  }
  const transferTemplates = await db.templates
    .filter(
      (row) =>
        !row.deleted_at &&
        row.type === "transfer" &&
        row.user_id === userId &&
        lastEditedBefore(row),
    )
    .toArray();
  for (const row of transferTemplates) {
    await db.templates.update(row.id, {
      deleted_at: stamp,
      updated_at: stamp,
      sync_status: "pending",
    });
  }

  if (typeof localStorage !== "undefined") {
    safeStorage.set(flagKey, "1");
  }
}

/** Soft-delete empty placeholder holdings left by old seed defaults. */
async function purgeEmptyHoldings(userId: string) {
  const flagKey = `ledger_purged_empty_holdings_v1:${userId}`;
  if (
    typeof localStorage !== "undefined" &&
    safeStorage.get(flagKey) === "1"
  ) {
    return;
  }

  const stamp = new Date().toISOString();
  const empties = await db.holdings
    .filter(
      (row) =>
        !row.deleted_at &&
        Number(row.amount) === 0 &&
        row.user_id === userId &&
        lastEditedBefore(row),
    )
    .toArray();
  const linked = empties.length ? await linkedHoldingIds() : null;
  for (const row of empties) {
    if (linked?.has(row.id)) continue;
    await db.holdings.update(row.id, {
      deleted_at: stamp,
      updated_at: stamp,
      sync_status: "pending",
    });
  }

  if (typeof localStorage !== "undefined") {
    safeStorage.set(flagKey, "1");
  }
}

/** Remove invented/demo local rows that cloud cleanup cannot match by id. */
async function purgeInventedLocalData(userId: string) {
  // One-shot migration per account — do not re-wipe on every sync.
  const flagKey = `ledger_purged_demo_v1:${userId}`;
  if (typeof localStorage !== "undefined") {
    if (safeStorage.get(flagKey) === "1") return;
  }

  const stamp = new Date().toISOString();
  const junk = await db.transactions
    .filter((row) => {
      if (row.deleted_at || row.user_id !== userId) return false;
      return row.note.includes("示範") && lastEditedBefore(row);
    })
    .toArray();

  for (const row of junk) {
    await db.transactions.update(row.id, {
      deleted_at: stamp,
      updated_at: stamp,
      sync_status: "pending",
    });
  }

  if (typeof localStorage !== "undefined") {
    safeStorage.set(flagKey, "1");
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteBooks(remoteRows: CloudBook[]) {
  return db.transaction("rw", db.books, () => mergeRemoteBooksRows(remoteRows));
}

async function mergeRemoteBooksRows(remoteRows: CloudBook[]) {
  if (!remoteRows.length) return;
  const locals = await db.books.bulkGet(remoteRows.map((row) => row.id));
  const toPut: CloudBook[] = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const row = remoteRows[i];
    const local = locals[i];
    // A column the server has not added yet must not wipe the local value.
    const hasRate = Object.prototype.hasOwnProperty.call(row, "stock_usd_twd_rate");
    const remote = {
      ...row,
      stock_usd_twd_rate: hasRate
        ? row.stock_usd_twd_rate == null ? null : Number(row.stock_usd_twd_rate)
        : local?.stock_usd_twd_rate ?? null,
    };
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push(remote);
    }
  }
  if (toPut.length) {
    await db.books.bulkPut(
      toPut.map((row) => ({ ...row, sync_status: "synced" as const })),
    );
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteAccounts(remoteRows: CloudAccount[]) {
  return db.transaction("rw", db.accounts, () => mergeRemoteAccountsRows(remoteRows));
}

async function mergeRemoteAccountsRows(remoteRows: CloudAccount[]) {
  if (!remoteRows.length) return;
  const locals = await db.accounts.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudAccount & { opening_balance: number }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    // Until migration 030 runs, the server omits these: keep the local value.
    const has = (key: string) => Object.prototype.hasOwnProperty.call(remote, key);
    const normalised = {
      ...remote,
      opening_balance: Number(remote.opening_balance ?? 0),
      card_unbilled_amount: has("card_unbilled_amount")
        ? remote.card_unbilled_amount == null ? null : Number(remote.card_unbilled_amount)
        : local?.card_unbilled_amount ?? null,
      card_unbilled_as_of: has("card_unbilled_as_of")
        ? remote.card_unbilled_as_of ?? null
        : local?.card_unbilled_as_of ?? null,
    };
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push(normalised);
    }
  }
  if (toPut.length) {
    await db.accounts.bulkPut(
      toPut.map((row) => ({ ...row, sync_status: "synced" as const })),
    );
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteCategories(remoteRows: CloudCategory[]) {
  return db.transaction("rw", db.categories, () => mergeRemoteCategoriesRows(remoteRows));
}

async function mergeRemoteCategoriesRows(remoteRows: CloudCategory[]) {
  if (!remoteRows.length) return;
  const locals = await db.categories.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudCategory & { color: string }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const withColor = {
      ...remote,
      color: remote.color || "#0f7a5f",
    };
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push(withColor);
    }
  }
  if (toPut.length) {
    await db.categories.bulkPut(
      toPut.map((row) => ({ ...row, sync_status: "synced" as const })),
    );
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteTransactions(remoteRows: CloudTransaction[], holdings: CloudHolding[]) {
  return db.transaction("rw", db.transactions, db.receipts, db.holdings, () =>
    followPulled(db.transactions, remoteRows, holdings, entryMoves, () =>
      mergeRemoteTransactionsRows(remoteRows),
    ),
  );
}

async function mergeRemoteTransactionsRows(remoteRows: CloudTransaction[]) {
  if (!remoteRows.length) return;
  const locals = await db.transactions.bulkGet(
    remoteRows.map((row) => row.id),
  );
  const toPut: Array<CloudTransaction & { sync_status: SyncStatus }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    // A database that has not added holding_id omits the key. Keep the local
    // link so a later pull does not wipe which bank card this expense drew from.
    const remoteHasHolding = Object.prototype.hasOwnProperty.call(
      remote,
      "holding_id",
    );
    const remoteHasTag = Object.prototype.hasOwnProperty.call(remote, "tag");
    const remoteHasTarget = Object.prototype.hasOwnProperty.call(
      remote,
      "target_holding_id",
    );
    const remoteHasReceipt = Object.prototype.hasOwnProperty.call(
      remote,
      "receipt_path",
    );
    const remoteHasSplits = Object.prototype.hasOwnProperty.call(remote, "splits");
    const remoteHasBorrowedFrom = Object.prototype.hasOwnProperty.call(
      remote,
      "borrowed_from",
    );
    const remoteHasBorrowedAmount = Object.prototype.hasOwnProperty.call(
      remote,
      "borrowed_amount",
    );
    const remoteHasBorrowedSettled = Object.prototype.hasOwnProperty.call(
      remote,
      "borrowed_settled",
    );
    const remoteHasDiscountAmount = Object.prototype.hasOwnProperty.call(
      remote,
      "discount_amount",
    );
    const remoteHasDiscountSource = Object.prototype.hasOwnProperty.call(
      remote,
      "discount_source",
    );
    const remoteHasFeeAmount = Object.prototype.hasOwnProperty.call(
      remote,
      "fee_amount",
    );
    const remoteHasReimbursementHolding = Object.prototype.hasOwnProperty.call(
      remote,
      "reimbursement_holding_id",
    );
    const fieldTimes = {
      remoteUpdatedAt: remote.updated_at,
      localUpdatedAt: local?.updated_at,
    };
    const holding = preserveUnsyncedField({
      remoteHasKey: remoteHasHolding,
      remoteValue: remote.holding_id,
      localValue: local?.holding_id,
      ...fieldTimes,
    });
    const tag = preserveUnsyncedField({
      remoteHasKey: remoteHasTag,
      remoteValue: remote.tag,
      localValue: local?.tag,
      ...fieldTimes,
    });
    const target = preserveUnsyncedField({
      remoteHasKey: remoteHasTarget,
      remoteValue: remote.target_holding_id,
      localValue: local?.target_holding_id,
      ...fieldTimes,
    });
    const receipt = preserveUnsyncedField({
      remoteHasKey: remoteHasReceipt,
      remoteValue: remote.receipt_path,
      localValue: local?.receipt_path,
      ...fieldTimes,
    });
    const splitField = preserveUnsyncedField({
      remoteHasKey: remoteHasSplits,
      remoteValue: remote.splits ? JSON.stringify(remote.splits) : null,
      localValue: local?.splits ? JSON.stringify(local.splits) : null,
      ...fieldTimes,
    });
    const borrowedFromField = preserveUnsyncedField({
      remoteHasKey: remoteHasBorrowedFrom,
      remoteValue: remote.borrowed_from,
      localValue: local?.borrowed_from,
      ...fieldTimes,
    });
    const borrowedAmountField = preserveUnsyncedField({
      remoteHasKey: remoteHasBorrowedAmount,
      remoteValue:
        remote.borrowed_amount != null
          ? String(remote.borrowed_amount)
          : null,
      localValue:
        local?.borrowed_amount != null
          ? String(local.borrowed_amount)
          : null,
      ...fieldTimes,
    });
    const borrowedSettledField = preserveUnsyncedField({
      remoteHasKey: remoteHasBorrowedSettled,
      remoteValue:
        remote.borrowed_settled != null
          ? String(remote.borrowed_settled)
          : null,
      localValue:
        local?.borrowed_settled != null
          ? String(local.borrowed_settled)
          : null,
      ...fieldTimes,
    });
    const discountAmountField = preserveUnsyncedField({
      remoteHasKey: remoteHasDiscountAmount,
      remoteValue:
        remote.discount_amount != null
          ? String(remote.discount_amount)
          : null,
      localValue:
        local?.discount_amount != null
          ? String(local.discount_amount)
          : null,
      ...fieldTimes,
    });
    const discountSourceField = preserveUnsyncedField({
      remoteHasKey: remoteHasDiscountSource,
      remoteValue: remote.discount_source,
      localValue: local?.discount_source,
      ...fieldTimes,
    });
    const feeAmountField = preserveUnsyncedField({
      remoteHasKey: remoteHasFeeAmount,
      remoteValue:
        remote.fee_amount != null ? String(remote.fee_amount) : null,
      localValue:
        local?.fee_amount != null ? String(local.fee_amount) : null,
      ...fieldTimes,
    });
    const reimbursementHoldingField = preserveUnsyncedField({
      remoteHasKey: remoteHasReimbursementHolding,
      remoteValue: remote.reimbursement_holding_id ?? null,
      localValue: local?.reimbursement_holding_id ?? null,
      ...fieldTimes,
    });
    const needsUpload =
      holding.needsUpload ||
      tag.needsUpload ||
      target.needsUpload ||
      receipt.needsUpload ||
      splitField.needsUpload ||
      borrowedFromField.needsUpload ||
      borrowedAmountField.needsUpload ||
      borrowedSettledField.needsUpload ||
      discountAmountField.needsUpload ||
      discountSourceField.needsUpload ||
      feeAmountField.needsUpload ||
      reimbursementHoldingField.needsUpload;
    const normalised: CloudTransaction & { sync_status: SyncStatus } = {
      ...remote,
      amount: Number(remote.amount),
      hold_status: (remote.hold_status ??
        null) as CloudTransaction["hold_status"],
      release_transaction_id: remote.release_transaction_id ?? null,
      reimbursable_amount:
        remote.reimbursable_amount == null
          ? null
          : Number(remote.reimbursable_amount),
      reimbursement_status: (remote.reimbursement_status ??
        null) as CloudTransaction["reimbursement_status"],
      holding_id: holding.value,
      tag: tag.value,
      target_holding_id: target.value,
      receipt_path: receipt.value,
      splits: parseSplits(splitField.value),
      borrowed_from: borrowedFromField.value,
      borrowed_amount:
        borrowedAmountField.value != null
          ? Number(borrowedAmountField.value)
          : null,
      borrowed_settled:
        borrowedSettledField.value != null
          ? borrowedSettledField.value === "true"
          : null,
      discount_amount:
        discountAmountField.value != null
          ? Number(discountAmountField.value)
          : null,
      discount_source: discountSourceField.value,
      fee_amount:
        feeAmountField.value != null ? Number(feeAmountField.value) : null,
      reimbursement_holding_id: reimbursementHoldingField.value,
      sync_status: needsUpload ? "pending" : "synced",
    };
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      if (
        isLocalReceiptPath(local?.receipt_path) &&
        !normalised.receipt_path &&
        !remote.deleted_at &&
        (await db.receipts.get(remote.id))
      ) {
        // The other device never saw this photo; it is still waiting to upload.
        normalised.receipt_path = local?.receipt_path ?? null;
      } else if (local?.receipt_path && normalised.receipt_path !== local.receipt_path) {
        // Removed or replaced elsewhere. Left here, the old copy would be
        // uploaded again, or hide the new one.
        await db.receipts.delete(remote.id);
      }
      toPut.push(normalised);
    }
  }
  if (toPut.length) {
    await db.transactions.bulkPut(toPut);
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteBudgets(remoteRows: CloudBudget[]) {
  return db.transaction("rw", db.budgets, () => mergeRemoteBudgetsRows(remoteRows));
}

async function mergeRemoteBudgetsRows(remoteRows: CloudBudget[]) {
  if (!remoteRows.length) return;
  const locals = await db.budgets.bulkGet(remoteRows.map((row) => row.id));
  const toPut: CloudBudget[] = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push({ ...remote, amount: Number(remote.amount) });
    }
  }
  if (toPut.length) {
    await db.budgets.bulkPut(
      toPut.map((row) => ({ ...row, sync_status: "synced" as const })),
    );
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteTemplates(remoteRows: CloudTemplate[]) {
  return db.transaction("rw", db.templates, () => mergeRemoteTemplatesRows(remoteRows));
}

async function mergeRemoteTemplatesRows(remoteRows: CloudTemplate[]) {
  if (!remoteRows.length) return;
  const locals = await db.templates.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudTemplate & { sync_status: SyncStatus }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    const remoteHasHolding = Object.prototype.hasOwnProperty.call(
      remote,
      "holding_id",
    );
    const holding = preserveUnsyncedField({
      remoteHasKey: remoteHasHolding,
      remoteValue: remote.holding_id,
      localValue: local?.holding_id,
      remoteUpdatedAt: remote.updated_at,
      localUpdatedAt: local?.updated_at,
    });
    const normalised: CloudTemplate & { sync_status: SyncStatus } = {
      ...remote,
      amount: Number(remote.amount),
      holding_id: holding.value,
      sync_status: holding.needsUpload ? "pending" : "synced",
    };
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push(normalised);
    }
  }
  if (toPut.length) {
    await db.templates.bulkPut(toPut);
  }
}

function isMissingRelation(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: string; message?: string };
  return (
    row.code === "PGRST205" ||
    (row.code === "42P01" && /relation .* does not exist/i.test(row.message ?? ""))
  );
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteRecurring(remoteRows: CloudRecurringRule[]) {
  return db.transaction("rw", db.recurring_rules, () => mergeRemoteRecurringRows(remoteRows));
}

async function mergeRemoteRecurringRows(remoteRows: CloudRecurringRule[]) {
  if (!remoteRows.length) return;
  const locals = await db.recurring_rules.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudRecurringRule & { sync_status: "pending" | "synced" }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      const remoteRecord = remote as unknown as Record<string, unknown>;
      const hasEnd = Object.prototype.hasOwnProperty.call(remoteRecord, "end_month");
      const hasReimbursable = Object.prototype.hasOwnProperty.call(
        remoteRecord,
        "reimbursable_amount",
      );
      const hasHeld = Object.prototype.hasOwnProperty.call(remoteRecord, "held_amount");
      const hasHeldName = Object.prototype.hasOwnProperty.call(remoteRecord, "held_name");
      const endMonth = hasEnd
        ? typeof remoteRecord.end_month === "string" && remoteRecord.end_month
          ? remoteRecord.end_month
          : null
        : (local?.end_month ?? null);
      const remoteReimbursable = Number(remoteRecord.reimbursable_amount);
      const reimbursableAmount = hasReimbursable
        ? Number.isFinite(remoteReimbursable) && remoteReimbursable > 0
          ? remoteReimbursable
          : null
        : (local?.reimbursable_amount ?? null);
      const remoteHeld = Number(remoteRecord.held_amount);
      const heldAmount = hasHeld
        ? Number.isFinite(remoteHeld) && remoteHeld > 0
          ? remoteHeld
          : null
        : (local?.held_amount ?? null);
      const heldName = hasHeldName
        ? typeof remoteRecord.held_name === "string" && remoteRecord.held_name
          ? remoteRecord.held_name
          : null
        : (local?.held_name ?? null);
      const needsUpload =
        (!hasEnd && Boolean(local?.end_month)) ||
        (!hasReimbursable && (local?.reimbursable_amount ?? 0) > 0) ||
        (!hasHeld && (local?.held_amount ?? 0) > 0) ||
        (!hasHeldName && Boolean(local?.held_name));
      toPut.push({
        ...remote,
        amount: Number(remote.amount),
        day_of_month: Number(remote.day_of_month),
        end_month: endMonth,
        reimbursable_amount: reimbursableAmount,
        held_amount: heldAmount,
        held_name: heldName,
        last_posted: remote.last_posted ?? null,
        last_error: remote.last_error ?? null,
        category_id: remote.category_id ?? null,
        holding_id: remote.holding_id ?? null,
        target_holding_id: remote.target_holding_id ?? null,
        sync_status: needsUpload ? "pending" : "synced",
      });
    }
  }
  if (toPut.length) {
    await db.recurring_rules.bulkPut(toPut);
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteHoldings(remoteRows: CloudHolding[]) {
  return db.transaction("rw", db.holdings, () => mergeRemoteHoldingsRows(remoteRows));
}

async function mergeRemoteHoldingsRows(remoteRows: CloudHolding[]) {
  if (!remoteRows.length) return;
  const locals = await db.holdings.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudHolding & { sync_status: SyncStatus }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    const remoteRecord = remote as unknown as Record<string, unknown>;
    const hasTicker = Object.prototype.hasOwnProperty.call(remoteRecord, "ticker");
    const hasShares = Object.prototype.hasOwnProperty.call(remoteRecord, "shares");
    const hasCost = Object.prototype.hasOwnProperty.call(remoteRecord, "cost_basis");
    const hasMarketPrice = Object.prototype.hasOwnProperty.call(
      remoteRecord,
      "market_price",
    );
    const hasRealized = Object.prototype.hasOwnProperty.call(
      remoteRecord,
      "realized_pnl",
    );
    const hasMarket = Object.prototype.hasOwnProperty.call(remoteRecord, "market");
    const hasCurrency = Object.prototype.hasOwnProperty.call(remoteRecord, "currency");
    const hasNativeCost = Object.prototype.hasOwnProperty.call(remoteRecord, "native_cost_basis");
    const hasSchedule = Object.prototype.hasOwnProperty.call(remoteRecord, "buy_schedule_days");
    const hasMonthlyBudget = Object.prototype.hasOwnProperty.call(remoteRecord, "monthly_budget");
    const tickerField = preserveUnsyncedField({
      remoteHasKey: hasTicker,
      remoteValue: remote.ticker,
      localValue: local?.ticker,
      remoteUpdatedAt: remote.updated_at,
      localUpdatedAt: local?.updated_at,
    });
    const normalised: CloudHolding & { sync_status: SyncStatus } = {
      ...remote,
      amount: Number(remote.amount),
      annual_rate: Number(remote.annual_rate),
      ticker: tickerField.value,
      shares: hasShares ? Number(remote.shares ?? 0) : (local?.shares ?? 0),
      cost_basis: hasCost
        ? Number(remote.cost_basis ?? 0)
        : (local?.cost_basis ?? 0),
      market_price: hasMarketPrice
        ? remote.market_price != null
          ? Number(remote.market_price)
          : null
        : (local?.market_price ?? null),
      realized_pnl: hasRealized
        ? Number(remote.realized_pnl ?? 0)
        : (local?.realized_pnl ?? 0),
      market: hasMarket ? (remote.market === "US" ? "US" : "TW") : (local?.market ?? "TW"),
      currency: hasCurrency ? (remote.currency === "USD" ? "USD" : "TWD") : (local?.currency ?? "TWD"),
      native_cost_basis: hasNativeCost ? Number(remote.native_cost_basis ?? 0) : (local?.native_cost_basis ?? Number(remote.cost_basis ?? 0)),
      buy_schedule_days: hasSchedule ? (remote.buy_schedule_days ?? []).map(Number) : (local?.buy_schedule_days ?? []),
      monthly_budget: hasMonthlyBudget ? Number(remote.monthly_budget ?? 0) : (local?.monthly_budget ?? 0),
      sync_status: tickerField.needsUpload ? "pending" : "synced",
    };
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      toPut.push(normalised);
    }
  }
  if (toPut.length) {
    await db.holdings.bulkPut(toPut);
  }
}

/** Read-compare-write in one transaction so a local edit cannot slip in between and be overwritten. */
function mergeRemoteStockTrades(remoteRows: CloudStockTrade[], holdings: CloudHolding[]) {
  return db.transaction("rw", db.stock_trades, db.holdings, () =>
    followPulled(db.stock_trades, remoteRows, holdings, tradeMoves, () =>
      mergeRemoteStockTradesRows(remoteRows),
    ),
  );
}

async function mergeRemoteStockTradesRows(remoteRows: CloudStockTrade[]) {
  if (!remoteRows.length) return;
  const locals = await db.stock_trades.bulkGet(remoteRows.map((row) => row.id));
  const toPut: Array<CloudStockTrade & { sync_status: SyncStatus }> = [];
  for (let i = 0; i < remoteRows.length; i += 1) {
    const remote = remoteRows[i];
    const local = locals[i];
    if (local?.sync_status === "pending") continue;
    if (!local || remoteWins(remote.updated_at, local.updated_at)) {
      const remotePrice = Number(remote.price ?? 0);
      const normalizedPrice = roundStockPrice(remotePrice);
      const priceNeedsNormalization = normalizedPrice !== remotePrice;
      toPut.push({
        ...remote,
        bank_holding_id: remote.bank_holding_id ?? null,
        settlement_date: remote.settlement_date ?? null,
        settlement_status:
          remote.settlement_status === "pending" ? "pending" : "settled",
        shares: Number(remote.shares ?? 0),
        price: normalizedPrice,
        fee: Number(remote.fee ?? 0),
        tax: Number(remote.tax ?? 0),
        total_amount: Number(remote.total_amount ?? 0),
        native_amount: Number(remote.native_amount ?? (remote.action === "dividend" ? remote.total_amount : remote.shares * remote.price)),
        native_fee: Number(remote.native_fee ?? remote.fee ?? 0),
        native_tax: Number(remote.native_tax ?? remote.tax ?? 0),
        fx_rate: remote.fx_rate == null ? null : Number(remote.fx_rate),
        fee_twd: Number(remote.fee_twd ?? remote.fee ?? 0),
        tax_twd: Number(remote.tax_twd ?? remote.tax ?? 0),
        funded_by_dividend: Boolean(remote.funded_by_dividend),
        source_tx_id: remote.source_tx_id ?? null,
        note: remote.note ?? "",
        // Older cloud rows may contain floating-point precision beyond cents.
        // Queue the normalized value for upload so a later pull cannot restore it.
        updated_at: priceNeedsNormalization ? new Date().toISOString() : remote.updated_at,
        sync_status: priceNeedsNormalization ? "pending" : "synced",
      });
    }
  }
  if (toPut.length) {
    await db.stock_trades.bulkPut(toPut);
  }
}

type PullOptions = { forceFull?: boolean };

function syncStateKey(userId: string) {
  return `user:${userId}`;
}

async function pullAll(userId: string, options: PullOptions = {}) {
  const supabase = createClient();
  // Stamp before the fetch: rows written on the server while pages download
  // must fall inside the next incremental window, not before it.
  const pullStartedAt = new Date().toISOString();
  const state = await db.sync_state.get(syncStateKey(userId));
  const since = state?.last_pulled_at;
  const localTxCount = await db.transactions.count();
  // First sync / empty DB / explicit full: download everything.
  // Later syncs only fetch rows newer than last_pulled_at (much faster).
  const storageFlag =
    typeof localStorage !== "undefined" &&
    safeStorage.get("ledger_force_full_pull") === "1";
  // Once a day the pull is full even when the cursor is current: rows keep
  // their edit-time updated_at on upload, so an edit made offline long ago and
  // uploaded later sits before every other device's incremental window. See
  // fullPullIsDue. The stamp lives in sync_state (IndexedDB), shared by tabs.
  const full = needsFullCloudPull({
    forceFull: options.forceFull,
    since,
    localCount: localTxCount,
    pullVersion: state?.pull_version,
    storageFlag,
    fullPullDue: fullPullIsDue(state?.last_full_pull_at, Date.now()),
  });

  if (
    full &&
    typeof localStorage !== "undefined" &&
    safeStorage.get("ledger_force_full_pull") === "1"
  ) {
    safeStorage.remove("ledger_force_full_pull");
  }

  // Overlap so rows stamped near last_pulled_at (clock skew, uploads that
  // landed mid-pull) are not skipped. Echoes are harmless: merge is LWW.
  const sinceWithOverlap = !full ? incrementalSince(since) : null;

  async function fetchTable(table: string, overrideFull = false) {
    const seenFirstIds = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    // 200 pages is 200k rows. Past that, fail the sync so last_pulled_at
    // does not jump forward and hide the rest.
    for (let page = 0; page < 200; page += 1) {
      const from = page * PULL_PAGE_SIZE;
      let query = supabase
        .from(table)
        .select("*")
        .eq("user_id", userId)
        // Not by updated_at: a row edited between two pages would move to the
        // end and shift a row nobody has read yet into the previous page.
        .order("id", { ascending: true })
        .range(from, from + PULL_PAGE_SIZE - 1);
      if (sinceWithOverlap && !overrideFull) {
        query = query.gt("updated_at", sinceWithOverlap);
      }
      const { data, error } = await query;
      if (error) throw error;
      const taken = takePullPage(
        (data ?? []) as Array<{ id?: string | null }>,
        seenFirstIds,
      );
      rows.push(...(taken.rows as Record<string, unknown>[]));
      if (taken.done) return rows;
    }
    throw new Error(`${table} 的雲端資料超過一次同步能拉完的筆數`);
  }

  const stockBootFlag = `ledger_pulled_stock_trades_v1:${userId}`;
  const needStockBootstrap =
    typeof localStorage !== "undefined" &&
    safeStorage.get(stockBootFlag) !== "1";

  // Parallel network pulls across all tables; merge stays sequential by dependency order.
  const [
    books,
    accounts,
    categories,
    transactions,
    budgets,
    templates,
    holdings,
    recurringResult,
    stockTradesResult,
  ] = await Promise.all([
    fetchTable("books"),
    fetchTable("accounts"),
    fetchTable("categories"),
    fetchTable("transactions"),
    fetchTable("budgets"),
    fetchTable("templates"),
    fetchTable("holdings"),
    fetchTable("recurring_rules").catch((error) => {
      if (!isMissingRelation(error)) throw error;
      return null;
    }),
    fetchTable("stock_trades", needStockBootstrap).catch((error) => {
      if (!isMissingRelation(error)) throw error;
      return null;
    }),
  ]);

  // Signed out (or switched account) in another tab meanwhile: requests then
  // go out without this user's session and row security answers "no rows".
  // Treating that as the ledger would skip edits and seed a second set of books.
  const { data: auth } = await supabase.auth.getSession();
  if (auth.session?.user.id !== userId) return null;

  await mergeRemoteBooks(books as CloudBook[]);
  await mergeRemoteAccounts(accounts as CloudAccount[]);
  await mergeRemoteCategories(categories as CloudCategory[]);
  await mergeRemoteTransactions(transactions as CloudTransaction[], holdings as CloudHolding[]);
  await mergeRemoteBudgets(budgets as CloudBudget[]);
  await mergeRemoteTemplates(templates as CloudTemplate[]);
  await mergeRemoteHoldings(holdings as CloudHolding[]);
  if (recurringResult) {
    await mergeRemoteRecurring(recurringResult as CloudRecurringRule[]);
  }
  if (stockTradesResult) {
    await mergeRemoteStockTrades(stockTradesResult as CloudStockTrade[], holdings as CloudHolding[]);
    if (typeof localStorage !== "undefined") {
      safeStorage.set(stockBootFlag, "1");
    }
  }

  // Defer last_pulled_at until push succeeds so a failed push can re-pull.
  return { pulledAt: pullStartedAt, full };
}

/** Why some rows could not be uploaded: a missing column or table, or refused rows. */
type SchemaGap = "column" | "table" | "row" | null;

/** Postgres errors about the values of one row: not null, check, out of range. */
const ROW_REFUSED = new Set(["23502", "23514", "22003"]);
/** Extra requests one push may spend on finding refused rows. */
const MAX_REFUSED_SPLITS = 40;
/**
 * Versions of rows the cloud refused. They stay pending here but are not sent
 * again until edited, a forced full sync or a reload.
 */
const refusedVersions = new Set<string>();

async function pushPending(
  userId: string,
  /** Everything in the cloud was read just now. */
  complete = false,
): Promise<{ schemaGap: SchemaGap; staleSkipped: boolean }> {
  const supabase = createClient();

  // First: the balances read below already contain what other devices moved.
  if (!(await joinBalances(supabase, userId, complete, (row) => mergeRemoteHoldingsRows([row])))) {
    await db.sync_state.update(syncStateKey(userId), { last_full_pull_at: null });
    return { schemaGap: null, staleSkipped: true };
  }

  const [books, accounts, categories, transactions, budgets, templates, holdings, recurringRules, stockTrades] =
    await Promise.all([
      db.books.where("sync_status").equals("pending").toArray(),
      db.accounts.where("sync_status").equals("pending").toArray(),
      db.categories.where("sync_status").equals("pending").toArray(),
      db.transactions.where("sync_status").equals("pending").toArray(),
      db.budgets.where("sync_status").equals("pending").toArray(),
      db.templates.where("sync_status").equals("pending").toArray(),
      db.holdings.where("sync_status").equals("pending").toArray(),
      db.recurring_rules.where("sync_status").equals("pending").toArray(),
      db.stock_trades.where("sync_status").equals("pending").toArray(),
    ]);

  // Never push a live empty seed twin when a synced twin already exists for
  // this user — that is how cloud accumulated dozens of dead 台灣帳本 rows.
  const syncedLiveBooks = (await db.books.toArray()).filter(
    (row) => !row.deleted_at && row.sync_status === "synced" && row.user_id === userId,
  );
  const syncedKeys = new Set(
    syncedLiveBooks.map((row) => `${row.currency}\0${row.name.trim()}`),
  );

  const ownedBooks = (
    await Promise.all(
      books
        .filter((row) => row.user_id === userId)
        .map(async (row) => {
          if (row.deleted_at) return stripSyncStatus(row);
          const key = `${row.currency}\0${row.name.trim()}`;
          if (
            syncedKeys.has(key) &&
            row.sync_status === "pending" &&
            !syncedLiveBooks.some((s) => s.id === row.id)
          ) {
            const txCount = await db.transactions
              .where("book_id")
              .equals(row.id)
              .filter((tx) => !tx.deleted_at)
              .count();
            if (txCount === 0 && !(await bookHoldsMoneyOrPlans(row.id))) {
              // Soft-delete locally instead of uploading a fork.
              const stamp = new Date().toISOString();
              await db.books.update(row.id, {
                deleted_at: stamp,
                updated_at: stamp,
                sync_status: "pending",
              });
              return stripSyncStatus({
                ...row,
                deleted_at: stamp,
                updated_at: stamp,
              });
            }
          }
          return stripSyncStatus(row);
        }),
    )
  );
  const ownedAccounts = accounts
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      opening_balance: Number(row.opening_balance ?? 0),
    }));
  const ownedCategories = categories
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      color: row.color || "#0f7a5f",
    }));
  const ownedTransactions = transactions
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      amount: row.amount,
      hold_status: row.hold_status ?? null,
      release_transaction_id: row.release_transaction_id ?? null,
      reimbursable_amount: row.reimbursable_amount ?? null,
      reimbursement_status: row.reimbursement_status ?? null,
      reimbursement_holding_id: row.reimbursement_holding_id ?? null,
      holding_id: row.holding_id ?? null,
      tag: row.tag ?? null,
      target_holding_id: row.target_holding_id ?? null,
      receipt_path: row.receipt_path ?? null,
      splits: parseSplits(row.splits),
      borrowed_from: row.borrowed_from ?? null,
      borrowed_amount: row.borrowed_amount ?? null,
      borrowed_settled: row.borrowed_settled ?? null,
      discount_amount: row.discount_amount ?? null,
      discount_source: row.discount_source ?? null,
      fee_amount: row.fee_amount ?? null,
    }));
  const ownedBudgets = budgets
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      amount: row.amount,
    }));
  const ownedTemplates = templates
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      amount: row.amount,
    }));
  const ownedHoldings = holdings
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      amount: row.amount,
      annual_rate: row.annual_rate,
      market: row.market ?? "TW",
      currency: row.currency ?? "TWD",
      native_cost_basis: Number(row.native_cost_basis ?? row.cost_basis ?? 0),
      buy_schedule_days: row.kind === "stock" ? row.buy_schedule_days ?? [] : [],
      monthly_budget: Number(row.monthly_budget ?? 0),
    }));

  const UPSERT_CHUNK = 150;
  let schemaGap: SchemaGap = null;
  let splitsLeft = MAX_REFUSED_SPLITS;
  /** Rows not in the cloud after this push; rows with a foreign key to them wait too. */
  const heldBack = new Set<unknown>();
  /** A pending row lost to a newer cloud copy; the next pull must be full. */
  let staleSkipped = false;

  /** id and the updated_at this push read locally (and uploaded unchanged). */
  type PushedRow = { id: string; updated_at: string };

  /**
   * Conflict guard, one small request per chunk: ids whose cloud copy is
   * strictly newer than the local pending copy. Uploading those would let a
   * stale offline edit (or a stale live copy of a row deleted elsewhere)
   * overwrite the newer cloud row, because the upsert is unconditional.
   */
  async function idsNewerInCloud(
    table: string,
    chunk: Record<string, unknown>[],
  ): Promise<Set<string>> {
    const localStamp = new Map(
      chunk.map((row) => [String(row.id), String(row.updated_at ?? "")]),
    );
    const { data, error } = await supabase
      .from(table)
      .select("id,updated_at")
      .eq("user_id", userId)
      .in("id", [...localStamp.keys()]);
    if (error) throw Object.assign(error, { __table: table });
    const newer = new Set<string>();
    for (const remote of (data ?? []) as Array<{ id: string; updated_at: string | null }>) {
      const local = localStamp.get(String(remote.id));
      if (!local || !remote.updated_at) continue;
      const remoteMs = Date.parse(remote.updated_at);
      const localMs = Date.parse(local);
      if (Number.isFinite(remoteMs) && Number.isFinite(localMs) && remoteMs > localMs) {
        newer.add(String(remote.id));
      }
    }
    return newer;
  }

  async function upsertTable(
    table: string,
    rows: Record<string, unknown>[],
    markSynced: (pushed: PushedRow[]) => Promise<void>,
    /** Rows an access policy may refuse as a group: they then wait without an error. */
    options: { policyMayRefuse?: boolean } = {},
  ) {
    // A policy refusal ends when the group changes (the stock is restored), so
    // it is remembered apart from a row the database refuses for its values.
    const group = options.policyMayRefuse ? "policy:" : "";
    const versionOf = (row: Record<string, unknown>) =>
      `${group}${table}:${row.id}:${row.updated_at}`;
    const sendable = rows.filter((row) => {
      const waits =
        refusedVersions.has(versionOf(row)) ||
        heldBack.has(row.book_id) ||
        heldBack.has(row.source_tx_id) ||
        heldBack.has(row.reimbursement_holding_id) ||
        (table === "stock_trades" &&
          (heldBack.has(row.holding_id) || heldBack.has(row.bank_holding_id)));
      if (waits) {
        heldBack.add(row.id);
        if (!options.policyMayRefuse) schemaGap = schemaGap ?? "row";
      }
      return !waits;
    });
    const queue: Array<{ chunk: Record<string, unknown>[]; checked: boolean }> = [];
    for (let i = 0; i < sendable.length; i += UPSERT_CHUNK) {
      queue.push({ chunk: sendable.slice(i, i + UPSERT_CHUNK), checked: false });
    }
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { chunk } = job;
      const newer = job.checked ? new Set<string>() : await idsNewerInCloud(table, chunk);
      if (newer.size) {
        // Do not upload these. Stop treating them as pending (only if not
        // edited again meanwhile) so the pull's last-writer-wins merge can
        // bring the newer cloud copy down, and make the next pull full since
        // the cloud stamp may sit before the incremental window.
        staleSkipped = true;
        // Persist before yielding the rows, so a crash in between still
        // leaves the next sync full.
        await db.sync_state.update(syncStateKey(userId), {
          last_full_pull_at: null,
        });
        await markSynced(
          chunk
            .filter((row) => newer.has(String(row.id)))
            .map((row) => ({ id: String(row.id), updated_at: String(row.updated_at) })),
        );
      }
      // Rows keep their edit-time updated_at. Re-stamping with the upload time
      // would make a stale offline edit win last-writer-wins on every device.
      // Old stamps that incremental pulls miss are covered by the daily full
      // pull (fullPullIsDue).
      const original = chunk.filter((row) => !newer.has(String(row.id)));
      if (!original.length) continue;
      let payload: Record<string, unknown>[] = original;
      let strippedValue = false;
      let refused = false;
      let policyRefused = false;
      let storedIds: Set<string> | null = null;
      for (let attempt = 0; attempt < 16; attempt += 1) {
        // Ask for the ids back: a row the server skipped (a newer copy already
        // exists there) is simply absent from the answer.
        const { data, error } = await supabase.from(table).upsert(payload).select("id");
        if (!error) {
          storedIds = new Set(((data ?? []) as Array<{ id: string }>).map((row) => String(row.id)));
          payload = [];
          break;
        }
        if (options.policyMayRefuse && error.code === "42501") {
          for (const row of original) refusedVersions.add(versionOf(row));
          policyRefused = true;
          break;
        }
        if (ROW_REFUSED.has(error.code) && splitsLeft > 0) {
          // One bad row fails the whole request. Halve it until that row is
          // alone, so the others (and the tables after this one) still upload.
          splitsLeft -= 1;
          refused = true;
          break;
        }
        const column = missingColumnName(error);
        if (!column || !payload.some((row) => column in row)) {
          throw Object.assign(error, { __table: table });
        }
        if (
          payload.some((row) => {
            const value = row[column];
            return value != null && value !== "";
          })
        ) {
          strippedValue = true;
        }
        payload = withoutColumn(payload, column);
      }
      if (policyRefused) continue;
      if (refused) {
        if (original.length === 1) {
          refusedVersions.add(versionOf(original[0]));
          heldBack.add(original[0].id);
          schemaGap = schemaGap ?? "row";
        } else {
          const half = Math.ceil(original.length / 2);
          queue.unshift(
            { chunk: original.slice(0, half), checked: true },
            { chunk: original.slice(half), checked: true },
          );
        }
        continue;
      }
      if (payload.length) {
        throw Object.assign(new Error("同步時略過的欄位仍無法上傳"), {
          __table: table,
        });
      }
      if (storedIds && original.some((row) => !storedIds.has(String(row.id)))) {
        // Lost a race to a newer cloud row: the next pull must be full so the
        // newer copy replaces this one (these rows stop being pending below).
        staleSkipped = true;
        await db.sync_state.update(syncStateKey(userId), { last_full_pull_at: null });
      }
      if (strippedValue) {
        schemaGap = "column";
        continue;
      }
      await markSynced(
        original.map((row) => ({
          id: String(row.id),
          updated_at: String(row.updated_at),
        })),
      );
    }
  }

  async function markLocalSynced<
    T extends { id: string; updated_at: string; sync_status: SyncStatus },
  >(
    table: {
      where: (index: "id") => {
        anyOf: (keys: string[]) => {
          modify: (change: (row: T) => void) => Promise<number>;
        };
      };
    },
    pushed: PushedRow[],
  ) {
    if (!pushed.length) return;
    const pushedStamp = new Map(pushed.map((row) => [row.id, row.updated_at]));
    // modify reads and writes inside one rw transaction, so an edit committed
    // while the upload was in flight (newer updated_at) is never overwritten;
    // it stays pending and the next push carries it.
    await table
      .where("id")
      .anyOf([...pushedStamp.keys()])
      .modify((row) => {
        if (row.updated_at === pushedStamp.get(row.id)) {
          row.sync_status = "synced";
        }
      });
  }

  await upsertTable(
    "books",
    ownedBooks as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.books, pushed),
  );
  await upsertTable(
    "accounts",
    ownedAccounts as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.accounts, pushed),
  );
  await upsertTable(
    "categories",
    ownedCategories as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.categories, pushed),
  );
  // Before transactions: reimbursement_holding_id references holdings, so on a
  // cloud that lacks them (restore after a wipe) the upload would stop there for good.
  const holdingsPayload = ownedHoldings.map((row) => ({
    ...row,
    start_date: row.start_date || todayLocal(),
    maturity_date: row.maturity_date ?? null,
    note: row.note ?? "",
    color: row.color || "#0f7a5f",
    icon: row.icon || "dots",
    compounding: row.compounding || "none",
    amount: Number(row.amount ?? 0),
    annual_rate: Number(row.annual_rate ?? 0),
    ticker: row.ticker ?? null,
    shares: Number(row.shares ?? 0),
    cost_basis: Number(row.cost_basis ?? 0),
    market_price: row.market_price != null ? Number(row.market_price) : null,
    realized_pnl: Number(row.realized_pnl ?? 0),
  }));
  await upsertTable(
    "holdings",
    holdingsPayload as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.holdings, pushed),
  );
  await upsertTable(
    "transactions",
    ownedTransactions as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.transactions, pushed),
  );
  await upsertTable(
    "budgets",
    ownedBudgets as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.budgets, pushed),
  );
  await upsertTable(
    "templates",
    ownedTemplates as Record<string, unknown>[],
    (pushed) => markLocalSynced(db.templates, pushed),
  );

  // Until migration 033 is run, the cloud refuses trades of a deleted stock.
  // They go last and on their own, so a refusal cannot hold anything else back.
  const deletedHoldings = new Set(
    stockTrades.length
      ? await db.holdings.filter((row) => Boolean(row.deleted_at)).toArray()
          .then((rows) => rows.map((row) => row.id))
      : [],
  );
  const ownedStockTrades = stockTrades
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      bank_holding_id: row.bank_holding_id ?? null,
      settlement_date: row.settlement_date ?? null,
      settlement_status: row.settlement_status ?? "settled",
      shares: Number(row.shares ?? 0),
      price: Number(row.price ?? 0),
      fee: Number(row.fee ?? 0),
      tax: Number(row.tax ?? 0),
      total_amount: Number(row.total_amount ?? 0),
      native_amount: Number(row.native_amount ?? (row.action === "dividend" ? row.total_amount : row.shares * row.price)),
      native_fee: Number(row.native_fee ?? row.fee ?? 0),
      native_tax: Number(row.native_tax ?? row.tax ?? 0),
      fx_rate: row.fx_rate ?? null,
      fee_twd: Number(row.fee_twd ?? row.fee ?? 0),
      tax_twd: Number(row.tax_twd ?? row.tax ?? 0),
      funded_by_dividend: Boolean(row.funded_by_dividend),
      source_tx_id: row.source_tx_id ?? null,
      note: row.note ?? "",
    }));
  try {
    const markTrades = (pushed: PushedRow[]) => markLocalSynced(db.stock_trades, pushed);
    await upsertTable(
      "stock_trades",
      ownedStockTrades.filter((row) => !deletedHoldings.has(row.holding_id)) as Record<string, unknown>[],
      markTrades,
    );
    await upsertTable(
      "stock_trades",
      ownedStockTrades.filter((row) => deletedHoldings.has(row.holding_id)) as Record<string, unknown>[],
      markTrades,
      { policyMayRefuse: true },
    );
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    schemaGap = schemaGap ?? "table";
  }
  const ownedRules = recurringRules
    .filter((row) => row.user_id === userId)
    .map((row) => ({
      ...stripSyncStatus(row),
      amount: Number(row.amount),
      day_of_month: Number(row.day_of_month),
      end_month: row.end_month ?? null,
      reimbursable_amount:
        row.reimbursable_amount == null ? null : Number(row.reimbursable_amount),
      held_amount: row.held_amount == null ? null : Number(row.held_amount),
      held_name: row.held_name ?? null,
      last_posted: row.last_posted ?? null,
      last_error: row.last_error ?? null,
      category_id: row.category_id ?? null,
      holding_id: row.holding_id ?? null,
      target_holding_id: row.target_holding_id ?? null,
    }));
  try {
    await upsertTable(
      "recurring_rules",
      ownedRules as Record<string, unknown>[],
      (pushed) => markLocalSynced(db.recurring_rules, pushed),
    );
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    schemaGap = schemaGap ?? "table";
  }

  const state = await db.sync_state.get(syncStateKey(userId));
  await db.sync_state.put({
    id: syncStateKey(userId),
    last_pulled_at: state?.last_pulled_at ?? null,
    last_pushed_at: new Date().toISOString(),
    pull_version: state?.pull_version,
    last_full_pull_at: state?.last_full_pull_at ?? null,
  });
  return {
    schemaGap: schemaGap as SchemaGap,
    staleSkipped: staleSkipped as boolean,
  };
}

export type RunSyncOptions = {
  /** Download every row (ignore last_pulled_at). Use after bulk cloud edits. */
  forceFull?: boolean;
};

const MAINTENANCE_KEY = "ledger_last_sync_maintenance_at";
const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6h
const AUTO_SYNC_MIN_MS = 45_000;
let lastAutoSyncAt = 0;

function needsMaintenance(forceFull: boolean): boolean {
  if (forceFull) return true;
  if (typeof localStorage === "undefined") return true;
  const last = safeStorage.get(MAINTENANCE_KEY);
  if (!last) return true;
  return Date.now() - Date.parse(last) > MAINTENANCE_INTERVAL_MS;
}

const SYNC_LOCK = "record-cloud-sync";
/** Follow-up rounds after the first, so a stream of edits cannot loop forever. */
const MAX_SYNC_ROUNDS = 3;
/** Lock waits skipped in a row before running without the cross-tab lock. */
const MAX_LOCK_SKIPS = 3;
let consecutiveLockSkips = 0;
/** Delay before a follow-up chain for a rerun queued in the last round. */
const FOLLOW_UP_SYNC_DELAY_MS = 2_000;

/** True when this account has local edits waiting to upload. */
async function hasPendingRows(userId: string): Promise<boolean> {
  const tables = [
    db.books,
    db.accounts,
    db.categories,
    db.transactions,
    db.budgets,
    db.templates,
    db.holdings,
    db.recurring_rules,
    db.stock_trades,
  ] as const;
  for (const table of tables) {
    const count = await (
      table as unknown as typeof db.books
    )
      .where("sync_status")
      .equals("pending")
      .filter((row) => row.user_id === userId)
      .count();
    if (count > 0) return true;
  }
  return false;
}

function reportSchemaGap(schemaGap: SchemaGap) {
  if (schemaGap === "column") {
    setStatus("error", "這台已存好，雲端還沒這欄，所以上不去。");
  } else if (schemaGap === "table") {
    setStatus("error", "這台已存好，雲端還沒這張表，所以上不去。");
  } else if (schemaGap === "row") {
    setStatus("error", "這台已存好，雲端還不接受這筆資料，所以上不去。");
  } else {
    setStatus("synced");
  }
}

/**
 * Sync with the cloud. Calls made while a sync is running are coalesced into
 * one follow-up round (usually push-only, because the pull is still fresh),
 * and the returned promise settles once that whole chain is done. Tabs take
 * turns through a Web Lock so two tabs never pull the same rows at once.
 */
export function runSync(options: RunSyncOptions = {}): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (syncBlocked) return Promise.resolve();
  if (inFlight) {
    rerunQueued = true;
    if (options.forceFull) rerunForceFull = true;
    return inFlight;
  }
  const chain = (async () => {
    let next: RunSyncOptions = options;
    /** A rerun queued during the last allowed round; run it a bit later. */
    let leftover: RunSyncOptions | null = null;
    try {
      for (let round = 0; round < MAX_SYNC_ROUNDS; round += 1) {
        rerunQueued = false;
        rerunForceFull = false;
        try {
          // Another tab holding the lock past the wait is syncing already:
          // skip this round rather than pulling the same rows concurrently.
          lockWaitAbort = new AbortController();
          if (consecutiveLockSkips >= MAX_LOCK_SKIPS) {
            // Another tab has held the lock for several rounds (likely hung):
            // run anyway so this tab's pending edits are not stuck forever.
            consecutiveLockSkips = 0;
            await runSyncOnce(next);
          } else {
            const result = await withTabLockOrSkip(SYNC_LOCK, () => runSyncOnce(next), {
              abort: lockWaitAbort.signal,
            });
            consecutiveLockSkips = result.ran ? 0 : consecutiveLockSkips + 1;
          }
        } catch (error) {
          setStatus("error", formatSyncError(error));
        }
        if (!rerunQueued || syncBlocked) break;
        next = { forceFull: rerunForceFull };
        if (round === MAX_SYNC_ROUNDS - 1) leftover = next;
      }
    } finally {
      rerunQueued = false;
      rerunForceFull = false;
      inFlight = null;
    }
    // Do not drop an edit (or a requested full sync) that arrived during the
    // last round: start a fresh chain shortly instead of looping forever here.
    if (leftover && !syncBlocked) {
      const queued = leftover;
      setTimeout(() => {
        void runSync(queued);
      }, FOLLOW_UP_SYNC_DELAY_MS);
    }
  })();
  inFlight = chain;
  return chain;
}

async function runSyncOnce(options: RunSyncOptions): Promise<void> {
  if (syncBlocked) return;
  if (!navigator.onLine) {
    setStatus("offline");
    return;
  }
  if (!isSupabaseConfigured()) {
    setStatus("local", "尚未設定 Supabase");
    return;
  }
  if (syncing) return;

  const forceFull = Boolean(options.forceFull);
  syncing = true;
  if (forceFull) refusedVersions.clear();
  setStatus(
    "syncing",
    forceFull ? "正在完整同步…" : "正在同步…",
  );

  try {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    let user = session?.user ?? null;
    if (!user) {
      const {
        data: { user: fetchedUser },
        error: userError,
      } = await supabase.auth.getUser();
      if (userError) {
        const msg = (userError.message ?? "").toLowerCase();
        if (
          msg.includes("auth session missing") ||
          msg.includes("session missing")
        ) {
          setStatus("local", "未登入");
          return;
        }
        throw userError;
      }
      user = fetchedUser;
    }

    if (!user) {
      setStatus("local", "未登入");
      return;
    }

    // A sync started by a local edit right after a pull only needs to push.
    // Another tab's pull counts too: sync_state lives in IndexedDB.
    const priorState = await db.sync_state.get(syncStateKey(user.id));
    const forceFlag =
      typeof localStorage !== "undefined" &&
      safeStorage.get("ledger_force_full_pull") === "1";
    if (
      !forceFull &&
      !forceFlag &&
      pullIsFresh(priorState, Date.now()) &&
      !fullPullIsDue(priorState?.last_full_pull_at, Date.now())
    ) {
      await pushLocalReceipts(supabase, user.id);
      if (!(await hasPendingRows(user.id))) {
        setStatus("synced");
        return;
      }
      const pushed = await pushPending(user.id);
      // A row lost to a newer cloud copy: pull it down (full) right away.
      if (pushed.staleSkipped) rerunQueued = true;
      reportSchemaGap(pushed.schemaGap);
      return;
    }

    // Do not adopt this device's logged-out ledger, or another account's rows.
    // Each account only pulls and pushes rows stamped with its own user id.
    const pulled = await pullAll(user.id, { forceFull });
    if (!pulled) {
      setStatus("local", "未登入");
      return;
    }
    const { pulledAt, full } = pulled;
    if (full) {
      // Record the full pull right away: if a later step (push, receipts) keeps
      // failing, a due full pull must not repeat on every sync.
      await db.sync_state.update(syncStateKey(user.id), { last_full_pull_at: pulledAt });
    }
    // Cheap no-op once the account has any book; only a brand-new account
    // (nothing came down in the pull) gets the default books here.
    await ensureOwnerLedger(user.id);
    // Cheap when clean; clears empty seed twins that landed next to real holdings.
    await collapseDuplicateHoldings(user.id);
    await purgeEmptyHoldings(user.id);

    if (needsMaintenance(forceFull)) {
      await collapseDuplicateBooks();
      await preferCanonicalActiveBook();
      await retireTransfersLocally(user.id);
      await purgeInventedLocalData(user.id);
      await purgeEmptyHoldings(user.id);
      if (typeof localStorage !== "undefined") {
        safeStorage.set(MAINTENANCE_KEY, new Date().toISOString());
      }
    }

    await pushLocalReceipts(supabase, user.id);
    const { schemaGap, staleSkipped } = await pushPending(user.id, full);
    await pullMissingReceipts(supabase, user.id);
    const syncState = await db.sync_state.get(syncStateKey(user.id));
    await db.sync_state.put({
      id: syncStateKey(user.id),
      last_pulled_at: pulledAt,
      last_pushed_at: syncState?.last_pushed_at ?? new Date().toISOString(),
      pull_version: FULL_PULL_VERSION,
      // A full pull restarts the daily clock, unless the push just yielded a
      // row to a newer cloud copy (then the next pull must be full again).
      last_full_pull_at:
        full && !staleSkipped ? pulledAt : syncState?.last_full_pull_at ?? null,
    });
    if (staleSkipped) rerunQueued = true;
    reportSchemaGap(schemaGap);
  } catch (error) {
    const table =
      error && typeof error === "object" && "__table" in error
        ? String((error as { __table?: string }).__table)
        : undefined;
    setStatus("error", formatSyncError(error, table));
  } finally {
    syncing = false;
  }
}

/** Queue a background sync, throttled for visibility/online auto triggers. */
function scheduleAutoSync() {
  const now = Date.now();
  if (now - lastAutoSyncAt < AUTO_SYNC_MIN_MS) return;
  lastAutoSyncAt = now;
  void runSync();
}

let listenerStop: (() => void) | null = null;
let listenerRefs = 0;

export function startSyncListeners() {
  if (typeof window === "undefined") return () => undefined;

  listenerRefs += 1;
  if (!listenerStop) {
    const onOnline = () => {
      // Not throttled: a dropped event would leave edits made offline waiting,
      // and the badge on "offline". Right after a pull this only pushes.
      lastAutoSyncAt = Date.now();
      void runSync();
    };
    const onOffline = () => setStatus("offline");
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        scheduleAutoSync();
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);

    listenerStop = () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      listenerStop = null;
    };

    if (!navigator.onLine) {
      setStatus("offline");
    } else {
      // AppShell remounts the badge on every route; throttle so tab switches
      // do not each pull every table.
      scheduleAutoSync();
    }
  }

  return () => {
    listenerRefs -= 1;
    if (listenerRefs <= 0) {
      listenerRefs = 0;
      listenerStop?.();
    }
  };
}
