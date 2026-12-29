import type { EntityTable } from "dexie";
import { markBackupDone } from "@/lib/backup-nudge";
import {
  BACKUP_APP,
  BACKUP_TABLES,
  BACKUP_VERSION,
  parseBackup,
  planRestore,
  planWriteCount,
  summariseBackup,
  type BackupReceipt,
  type BackupSummary,
  type BackupTable,
  type LocalRow,
  type RestoreMode,
  type RestorePlan,
} from "@/lib/backup/format";
import { clearRestoreSnapshot, getRestoreSnapshot, saveRestoreSnapshot } from "@/lib/backup/snapshot";
import { getClientId } from "@/lib/client-id";
import { getOwnerId, sameOwner } from "@/lib/db/owner";
import { db } from "@/lib/db/schema";
import { isLocalReceiptPath } from "@/lib/receipt";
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
  SyncMeta,
} from "@/lib/types";

export { BACKUP_VERSION };
export type { BackupSummary, RestoreMode, RestorePlan };

export interface RecordBackup {
  app: typeof BACKUP_APP;
  version: number;
  exported_at: string;
  books: CloudBook[];
  accounts: CloudAccount[];
  categories: CloudCategory[];
  transactions: CloudTransaction[];
  budgets: CloudBudget[];
  templates: CloudTemplate[];
  holdings: CloudHolding[];
  /** Absent on backups exported before monthly rules existed. */
  recurring_rules?: CloudRecurringRule[];
  /** Absent on backups exported before stock trades existed. */
  stock_trades?: CloudStockTrade[];
  /**
   * v5+: receipt photos not yet uploaded to cloud Storage (or the device is
   * signed out). Uploaded photos are re-downloaded by sync, so they are left
   * out to keep the file small.
   */
  receipts?: BackupReceipt[];
}

function tableOf(key: BackupTable): EntityTable<SyncMeta, "id"> {
  return db[key] as unknown as EntityTable<SyncMeta, "id">;
}

const SYNC_TABLES = () => BACKUP_TABLES.map(tableOf);

function stripSyncStatus<T extends { sync_status?: unknown }>(row: T) {
  const { sync_status, ...rest } = row;
  void sync_status; // Pulled out of the object only to discard it.
  return rest;
}

async function readOwnedRows(ownerId: string | null): Promise<Record<BackupTable, SyncMeta[]>> {
  const lists = await Promise.all(
    BACKUP_TABLES.map((key) =>
      tableOf(key)
        .toArray()
        .then((rows) => rows.filter((row) => sameOwner(row.user_id, ownerId))),
    ),
  );
  const rows = Object.fromEntries(BACKUP_TABLES.map((key, i) => [key, lists[i]])) as Record<
    BackupTable,
    SyncMeta[]
  >;
  // Only the next upload of this device needs it.
  for (const row of rows.holdings as Array<{ moved_from?: unknown }>) delete row.moved_from;
  return rows;
}

/**
 * Full local snapshot of the visible ledger (every book). Soft-deleted rows
 * are included so tombstones survive a restore; `sync_status` is dropped
 * because it is a device-local concern.
 */
export async function exportBackup(): Promise<string> {
  const ownerId = getOwnerId();
  const rows = await readOwnedRows(ownerId);

  const liveTx = new Map(
    rows.transactions
      .filter((row) => !row.deleted_at)
      .map((row) => [row.id, row as unknown as CloudTransaction]),
  );
  const receipts = (await db.receipts.toArray())
    .filter((receipt) => {
      const tx = liveTx.get(receipt.id);
      return Boolean(tx && (!tx.receipt_path || isLocalReceiptPath(tx.receipt_path)));
    })
    .map(({ id, mime, data_url, updated_at }) => ({ id, mime, data_url, updated_at }));

  // Row shapes are the Cloud* types minus sync_status; `never[]` fits each.
  const strip = (key: BackupTable) => rows[key].map(stripSyncStatus) as never[];
  const payload: RecordBackup = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exported_at: new Date().toISOString(),
    books: strip("books"),
    accounts: strip("accounts"),
    categories: strip("categories"),
    transactions: strip("transactions"),
    budgets: strip("budgets"),
    templates: strip("templates"),
    holdings: strip("holdings"),
    recurring_rules: strip("recurring_rules"),
    stock_trades: strip("stock_trades"),
    receipts,
  };

  return JSON.stringify(payload);
}

/** Transactions on this device; the nudge uses it as a rough activity counter. */
export async function countTransactions(): Promise<number> {
  try {
    return await db.transactions.count();
  } catch {
    return 0;
  }
}

/** Remember a successful full backup download for the reminder card. */
export async function recordBackupDone(): Promise<void> {
  markBackupDone(new Date(), await countTransactions());
}

function buildPlan(
  json: string,
  local: Record<BackupTable, SyncMeta[]>,
  receiptIds: Set<string>,
  mode: RestoreMode,
  deleteExtras: boolean,
): { plan: RestorePlan; summary: BackupSummary } {
  const backup = parseBackup(json);
  const plan = planRestore(
    backup,
    local as unknown as Record<BackupTable, LocalRow[]>,
    receiptIds,
    { mode, deleteExtras },
    { clientId: getClientId(), ownerId: getOwnerId(), now: new Date().toISOString() },
  );
  return { plan, summary: summariseBackup(backup) };
}

/**
 * Read-only dry run: validates the file and reports what a restore would do.
 * Throws a readable Chinese error when the file is not a Record backup.
 */
export async function previewRestore(
  json: string,
  mode: RestoreMode,
  deleteExtras = false,
): Promise<{ summary: BackupSummary; plan: RestorePlan }> {
  parseBackup(json); // fail fast before reading the whole local database
  const local = await readOwnedRows(getOwnerId());
  const receiptIds = new Set((await db.receipts.toCollection().primaryKeys()) as string[]);
  return buildPlan(json, local, receiptIds, mode, deleteExtras);
}

/**
 * Restore a backup file. `replace` is the pre-v5 name and now means
 * "restore + delete rows that are not in the file" (soft deletes, so the
 * change syncs instead of being undone by the next pull).
 */
export async function importBackup(
  json: string,
  mode: RestoreMode | "replace",
  options: { deleteExtras?: boolean } = {},
): Promise<{ imported: number; plan: RestorePlan }> {
  if (mode !== "merge" && mode !== "restore" && mode !== "replace") {
    throw new Error("匯入模式只能是 merge 或 restore");
  }
  const effectiveMode: RestoreMode = mode === "replace" ? "restore" : mode;
  const deleteExtras = mode === "replace" || Boolean(options.deleteExtras);
  parseBackup(json);
  const ownerId = getOwnerId();

  let result: RestorePlan | null = null;
  await db.transaction("rw", [...SYNC_TABLES(), db.receipts], async () => {
    // Plan inside the transaction so nothing changes between diff and write.
    const local = await readOwnedRows(ownerId);
    const receiptIds = new Set((await db.receipts.toCollection().primaryKeys()) as string[]);
    const { plan } = buildPlan(json, local, receiptIds, effectiveMode, deleteExtras);
    // A restored balance replaces the one in the cloud, like one typed by hand.
    const here = new Set(local.holdings.map((row) => row.id));
    for (const row of plan.writes.holdings) if (here.has(row.id)) row.moved_from = null;
    for (const key of BACKUP_TABLES) {
      const writes = plan.writes[key];
      if (writes.length) await tableOf(key).bulkPut(writes as unknown as SyncMeta[]);
    }
    if (plan.receiptWrites.length) await db.receipts.bulkPut(plan.receiptWrites);
    result = plan;
  });

  const plan = result as unknown as RestorePlan;
  return { imported: planWriteCount(plan), plan };
}

/**
 * Before any restore: export the current state, keep one copy on this device
 * (for「復原上一次還原」) and hand the JSON back so the UI can download it.
 * Returns null when there is nothing worth saving.
 */
export async function createSafetyBackup(): Promise<string | null> {
  const json = await exportBackup();
  const backup = parseBackup(json);
  const hasData = BACKUP_TABLES.some((key) => backup.rows[key].length > 0);
  if (!hasData) {
    // The restore about to run replaces an empty ledger. Drop any older copy
    // so「復原上一次還原」cannot apply a snapshot from before an earlier restore.
    try {
      await clearRestoreSnapshot();
    } catch {
      // Private mode: nothing was stored to clear.
    }
    return null;
  }
  try {
    await saveRestoreSnapshot(json, getOwnerId());
  } catch {
    // Private mode / quota: the download is still the primary safety copy.
  }
  return json;
}

export async function getLastRestoreSnapshot() {
  return getRestoreSnapshot(getOwnerId());
}

/** Put this device back to the automatic copy taken before the last restore. */
export async function undoLastRestore(): Promise<{ imported: number }> {
  const snapshot = await getRestoreSnapshot(getOwnerId());
  if (!snapshot) throw new Error("找不到還原前的自動備份");
  const { imported } = await importBackup(snapshot.json, "restore", { deleteExtras: true });
  await clearRestoreSnapshot();
  return { imported };
}
