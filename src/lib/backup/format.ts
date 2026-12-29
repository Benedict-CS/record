/**
 * Record JSON backup format: parsing, validation, preview and the restore
 * plan. Pure (no Dexie, no DOM) so it can be unit-tested under tsx.
 *
 * Version history
 *  1–3  books / accounts / categories / transactions / budgets / templates / holdings
 *  4    + recurring_rules, stock_trades
 *  5    + receipts (photos that exist only on this device), `app` marker
 * Every older version still restores; a missing table is treated as
 * "not in this file", never as "empty", so restore leaves that table alone.
 */
import { localReceiptPath } from "@/lib/receipt";
import { remoteWins } from "@/lib/sync/schema-compat";

export const BACKUP_VERSION = 5;
export const BACKUP_APP = "record";

/** Synced tables, in restore order (parents before children). */
export const BACKUP_TABLES = [
  "books",
  "accounts",
  "categories",
  "transactions",
  "budgets",
  "templates",
  "holdings",
  "recurring_rules",
  "stock_trades",
] as const;

export type BackupTable = (typeof BACKUP_TABLES)[number];

export const TABLE_LABELS: Record<BackupTable | "receipts", string> = {
  books: "帳本",
  accounts: "帳戶",
  categories: "分類",
  transactions: "交易",
  budgets: "預算",
  templates: "範本",
  holdings: "資產",
  recurring_rules: "每月固定",
  stock_trades: "股票交易",
  receipts: "收據照片",
};

export type BackupRow = Record<string, unknown> & {
  id: string;
  updated_at: string;
  deleted_at?: string | null;
};

export interface BackupReceipt {
  id: string;
  mime: string;
  data_url: string;
  updated_at: string;
}

export interface ParsedBackup {
  version: number;
  /** null when an old or hand-edited file has no timestamp. */
  exportedAt: string | null;
  present: Set<BackupTable>;
  rows: Record<BackupTable, BackupRow[]>;
  receipts: BackupReceipt[];
}

function invalid(message: string): never {
  throw new Error(`備份檔格式不正確：${message}`);
}

function emptyRows(): Record<BackupTable, BackupRow[]> {
  return Object.fromEntries(BACKUP_TABLES.map((key) => [key, []])) as unknown as Record<
    BackupTable,
    BackupRow[]
  >;
}

export function parseBackup(json: string): ParsedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    invalid("不是有效的 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    invalid("最外層必須是物件");
  }
  const record = parsed as Record<string, unknown>;

  if (record.app !== undefined && record.app !== BACKUP_APP) {
    invalid("這不是記帳本的備份檔");
  }
  if (typeof record.version !== "number" || !Number.isInteger(record.version) || record.version < 1) {
    invalid("缺少 version 欄位");
  }
  if (record.version > BACKUP_VERSION) {
    invalid(`版本 ${record.version} 比這個 App 新，請先重新整理或更新 App`);
  }

  const rows = emptyRows();
  const present = new Set<BackupTable>();
  for (const key of BACKUP_TABLES) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value)) invalid(`${key} 必須是陣列`);
    present.add(key);
    const seen = new Set<string>();
    for (const row of value) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        invalid(`${key} 內含非物件資料`);
      }
      const candidate = row as Record<string, unknown>;
      if (typeof candidate.id !== "string" || !candidate.id) {
        invalid(`${key} 有資料缺少 id`);
      }
      if (typeof candidate.updated_at !== "string" || !Number.isFinite(Date.parse(candidate.updated_at))) {
        invalid(`${key} 有資料缺少或有錯誤的 updated_at`);
      }
      if (seen.has(candidate.id)) continue; // duplicate id: first copy wins
      seen.add(candidate.id);
      rows[key].push(candidate as BackupRow);
    }
  }
  if (!present.size) invalid("找不到任何資料表");

  const receipts: BackupReceipt[] = [];
  if (Array.isArray(record.receipts)) {
    for (const row of record.receipts) {
      if (typeof row !== "object" || row === null) continue;
      const r = row as Record<string, unknown>;
      if (
        typeof r.id === "string" &&
        typeof r.data_url === "string" &&
        r.data_url.startsWith("data:")
      ) {
        receipts.push({
          id: r.id,
          mime: typeof r.mime === "string" ? r.mime : "image/jpeg",
          data_url: r.data_url,
          updated_at: typeof r.updated_at === "string" ? r.updated_at : new Date(0).toISOString(),
        });
      }
    }
  }

  return {
    version: record.version,
    exportedAt:
      typeof record.exported_at === "string" && Number.isFinite(Date.parse(record.exported_at))
        ? record.exported_at
        : null,
    present,
    rows,
    receipts,
  };
}

export interface BackupSummary {
  version: number;
  exportedAt: string | null;
  /** Live rows per table (tombstones excluded). Absent tables are omitted. */
  counts: Partial<Record<BackupTable | "receipts", number>>;
  /** Earliest / latest live transaction date, YYYY-MM-DD. */
  firstDate: string | null;
  lastDate: string | null;
  missingTables: BackupTable[];
}

export function summariseBackup(backup: ParsedBackup): BackupSummary {
  const counts: BackupSummary["counts"] = {};
  for (const key of BACKUP_TABLES) {
    if (!backup.present.has(key)) continue;
    counts[key] = backup.rows[key].filter((row) => !row.deleted_at).length;
  }
  if (backup.receipts.length) counts.receipts = backup.receipts.length;
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  for (const row of backup.rows.transactions) {
    if (row.deleted_at || typeof row.date !== "string") continue;
    if (!firstDate || row.date < firstDate) firstDate = row.date;
    if (!lastDate || row.date > lastDate) lastDate = row.date;
  }
  return {
    version: backup.version,
    exportedAt: backup.exportedAt,
    counts,
    firstDate,
    lastDate,
    missingTables: BACKUP_TABLES.filter((key) => !backup.present.has(key)),
  };
}

/**
 * merge   — add what is missing; for a row on both sides the newer edit wins.
 *           Nothing is deleted, nothing newer on this device is overwritten.
 * restore — every row in the file becomes the current version again (stamped
 *           now so it also wins in the cloud). Rows created after the backup
 *           are kept unless `deleteExtras` is set, which soft-deletes them.
 */
export type RestoreMode = "merge" | "restore";

export interface RestoreOptions {
  mode: RestoreMode;
  deleteExtras?: boolean;
}

export interface TablePlan {
  /** In the file, not on this device. */
  added: number;
  /** On both sides with different content; the file version will be written. */
  updated: number;
  /** On both sides; this device's newer edit is kept (merge only). */
  keptLocal: number;
  unchanged: number;
  /** Live on this device, absent from the file. Kept, or deleted with deleteExtras. */
  localOnly: number;
  deleted: number;
}

export interface RestorePlan {
  tables: Record<BackupTable, TablePlan>;
  writes: Record<BackupTable, BackupRow[]>;
  receiptWrites: BackupReceipt[];
  totals: TablePlan;
}

const META_KEYS = new Set(["updated_at", "sync_status", "client_id", "user_id"]);

/** Same as the export/import note fix-up in older versions. */
export function normaliseNote(note: unknown): unknown {
  return typeof note === "string" && /^mrt\s*(top[- ]?up|儲值)$/i.test(note.trim())
    ? "悠遊卡儲值"
    : note;
}

function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== null && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Business content only: ignores sync bookkeeping and null-vs-missing. */
export function sameContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const strip = (row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (META_KEYS.has(key)) continue;
      out[key] = key === "note" ? normaliseNote(value) : value;
    }
    return out;
  };
  return canonical(strip(a)) === canonical(strip(b));
}

function emptyPlan(): TablePlan {
  return { added: 0, updated: 0, keptLocal: 0, unchanged: 0, localOnly: 0, deleted: 0 };
}

export interface LocalRow {
  id: string;
  updated_at: string;
  deleted_at?: string | null;
  [key: string]: unknown;
}

export function planRestore(
  backup: ParsedBackup,
  local: Record<BackupTable, LocalRow[]>,
  localReceiptIds: Set<string>,
  options: RestoreOptions,
  context: { clientId: string; ownerId: string | null; now: string },
): RestorePlan {
  const { mode } = options;
  const deleteExtras = mode === "restore" && Boolean(options.deleteExtras);
  const tables = Object.fromEntries(BACKUP_TABLES.map((k) => [k, emptyPlan()])) as unknown as Record<
    BackupTable,
    TablePlan
  >;
  const writes = emptyRows();
  const totals = emptyPlan();

  const prepare = (row: BackupRow, restamp: boolean): BackupRow => ({
    ...row,
    // Only where there is one: the cloud refuses a column it does not know, and
    // every upload of the restored books and accounts would need a second try.
    ...("note" in row ? { note: normaliseNote(row.note) } : {}),
    user_id: context.ownerId,
    deleted_at: typeof row.deleted_at === "string" ? row.deleted_at : null,
    updated_at: restamp ? context.now : row.updated_at,
    client_id:
      restamp || typeof row.client_id !== "string" ? context.clientId : row.client_id,
    sync_status: "pending",
  });

  // A photo in the file may be gone from the cloud: mark it so sync uploads it again.
  const photoIds = new Set(backup.receipts.map((receipt) => receipt.id));

  for (const key of BACKUP_TABLES) {
    if (!backup.present.has(key)) continue; // old file without this table: untouched
    const plan = tables[key];
    const localById = new Map(local[key].map((row) => [row.id, row]));
    const fileIds = new Set<string>();

    for (const row of backup.rows[key]) {
      fileIds.add(row.id);
      const mine = localById.get(row.id);
      if (!mine) {
        const added = prepare(row, false);
        if (key === "transactions" && !row.deleted_at && photoIds.has(row.id)) {
          added.receipt_path = localReceiptPath(row.id);
        }
        writes[key].push(added);
        if (!row.deleted_at) plan.added += 1;
        continue;
      }
      if ((mine.deleted_at && row.deleted_at) || sameContent(mine, row)) {
        plan.unchanged += 1;
        continue;
      }
      if (mode === "merge") {
        // Local wins ties so re-importing the same file is a no-op.
        if (remoteWins(mine.updated_at, row.updated_at)) {
          plan.keptLocal += 1;
        } else {
          writes[key].push(prepare(row, false));
          plan.updated += 1;
        }
      } else {
        writes[key].push(prepare(row, true));
        plan.updated += 1;
      }
    }

    for (const row of local[key]) {
      if (fileIds.has(row.id) || row.deleted_at) continue;
      plan.localOnly += 1;
      if (deleteExtras) {
        writes[key].push({
          ...(row as BackupRow),
          deleted_at: context.now,
          updated_at: context.now,
          client_id: context.clientId,
          sync_status: "pending",
        });
        plan.deleted += 1;
      }
    }

    for (const field of Object.keys(totals) as (keyof TablePlan)[]) {
      totals[field] += plan[field];
    }
  }

  const receiptWrites = backup.receipts.filter(
    (receipt) => mode === "restore" || !localReceiptIds.has(receipt.id),
  );

  return { tables, writes, receiptWrites, totals };
}

/** Number of rows a plan will write (soft deletes included). */
export function planWriteCount(plan: RestorePlan): number {
  return BACKUP_TABLES.reduce((sum, key) => sum + plan.writes[key].length, 0);
}
