import type { SupabaseClient } from "@supabase/supabase-js";
import { BACKUP_APP, BACKUP_TABLES, BACKUP_VERSION, type BackupReceipt } from "@/lib/backup/format";
import { isLocalReceiptPath } from "@/lib/receipt";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Server-side weekly backup: one file per user, in the same format as the
 * 「下載備份」 button, so it restores through the normal screen. Stored outside
 * Supabase so losing that project does not take the backups with it.
 */
export const KEEP_COUNT = 12;
/** Free Blob storage is 1 GB; 12 copies of this stay well below it. */
const MAX_RECEIPT_BYTES = 20 * 1024 * 1024;
const PAGE_SIZE = 1000;

export interface BackupStore {
  put(path: string, body: string): Promise<unknown>;
  list(prefix: string): Promise<string[]>;
  remove(paths: string[]): Promise<unknown>;
}

type Row = Record<string, unknown> & { id: string; user_id: string };

export async function blobStore(): Promise<BackupStore> {
  const { put, list, del } = await import("@vercel/blob");
  return {
    put: (path, body) =>
      put(path, body, { access: "private", contentType: "application/json", allowOverwrite: true }),
    list: async (prefix) => (await list({ prefix, limit: 1000 })).blobs.map((blob) => blob.pathname),
    remove: (paths) => del(paths),
  };
}

async function readTable(admin: SupabaseClient, table: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from(table)
      .select("*")
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`read ${table}: ${error.message}`);
    rows.push(...((data ?? []) as Row[]));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** Photos of live expenses, newest first, until the size limit. */
async function readReceipts(admin: SupabaseClient, transactions: Row[]) {
  const receipts: BackupReceipt[] = [];
  let missed = 0;
  let bytes = 0;
  const wanted = transactions
    .filter((tx) => !tx.deleted_at && typeof tx.receipt_path === "string" && tx.receipt_path && !isLocalReceiptPath(tx.receipt_path))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  for (const tx of wanted) {
    if (bytes >= MAX_RECEIPT_BYTES) {
      missed += 1;
      continue;
    }
    const path = tx.receipt_path as string;
    const { data, error } = await admin.storage.from("receipts").download(path);
    if (error || !data) {
      missed += 1; // a lost photo must not stop the ledger itself
      continue;
    }
    const buffer = Buffer.from(await data.arrayBuffer());
    bytes += buffer.length;
    const mime = data.type || "image/jpeg";
    // The middle folder is the photo's own time (see lib/sync/receipts.ts).
    const stamp = Number(path.split("/")[1]);
    receipts.push({
      id: tx.id,
      mime,
      data_url: `data:${mime};base64,${buffer.toString("base64")}`,
      updated_at: new Date(Number.isFinite(stamp) ? stamp : 0).toISOString(),
    });
  }
  return { receipts, missed };
}

/** Monday 04:00 in Taipei is still Sunday in UTC. */
function taipeiDate(now: Date) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function runWeeklyBackup(
  deps?: { admin: SupabaseClient; store: BackupStore },
  now = new Date(),
) {
  const admin = deps?.admin ?? createAdminClient();
  if (!admin) throw new Error("no admin client");
  const store = deps?.store ?? (await blobStore());

  // Everything is read before anything is written: a failed read saves nothing.
  const tables: Record<string, Row[]> = {};
  for (const table of BACKUP_TABLES) tables[table] = await readTable(admin, table);
  const users = [...new Set(tables.transactions.map((row) => row.user_id))];
  if (!users.length) throw new Error("no transactions, nothing saved");

  let rows = 0;
  let photos = 0;
  let missedPhotos = 0;
  for (const user of users) {
    const own = Object.fromEntries(
      BACKUP_TABLES.map((table) => [table, tables[table].filter((row) => row.user_id === user)]),
    );
    const { receipts, missed } = await readReceipts(admin, own.transactions);
    const { data } = await admin.auth.admin.getUserById(user);
    // A readable folder, so the right file is easy to find; the id keeps it unique.
    const name = (data?.user?.email ?? "").split("@")[0].replace(/[^\w.-]/g, "") || "user";
    const folder = `record/${name}-${user.slice(0, 8)}/`;
    await store.put(
      `${folder}backup-${taipeiDate(now)}.json`,
      JSON.stringify({
        app: BACKUP_APP,
        version: BACKUP_VERSION,
        exported_at: now.toISOString(),
        ...own,
        receipts,
      }),
    );
    const stale = (await store.list(folder))
      .filter((path) => /\/backup-\d{4}-\d{2}-\d{2}\.json$/.test(path))
      .sort()
      .reverse()
      .slice(KEEP_COUNT);
    if (stale.length) await store.remove(stale);
    rows += Object.values(own).reduce((sum, list) => sum + list.length, 0);
    photos += receipts.length;
    missedPhotos += missed;
  }
  return { users: users.length, rows, photos, missedPhotos };
}
