/** Download and restore with the real functions on an in-memory database. */
import assert from "node:assert/strict";
import { BACKUP_TABLES, parseBackup } from "../backup/format";
import { exportBackup, importBackup, previewRestore } from "./backup";
import { db } from "./schema";
import { resetTestDb } from "./test-memory-db";

type Row = Record<string, unknown> & { id: string };
const table = (key: (typeof BACKUP_TABLES)[number]) =>
  db[key] as unknown as { bulkAdd(rows: Row[]): Promise<unknown>; toArray(): Promise<Row[]>; update(id: string, patch: object): Promise<number> };
const meta = { user_id: null, updated_at: "2026-12-01T00:00:00.000Z", deleted_at: null, client_id: "phone", sync_status: "synced" };

async function fill() {
  await resetTestDb();
  for (const key of BACKUP_TABLES) {
    await table(key).bulkAdd([
      { ...meta, id: `${key}-1`, book_id: "books-1", amount: 12.5, a_later_column: { kept: [1, null, "字"] } },
      { ...meta, id: `${key}-2`, book_id: "books-1", deleted_at: meta.updated_at },
    ]);
  }
  // A photo that is not in the cloud yet.
  await table("transactions").update("transactions-1", { receipt_path: "local:transactions-1" });
  await db.receipts.put({ id: "transactions-1", mime: "image/jpeg", data_url: "data:image/jpeg;base64,AA==", updated_at: meta.updated_at });
}

const business = (rows: Row[]) =>
  rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "sync_status")))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const everything = async () =>
  Object.fromEntries(await Promise.all(BACKUP_TABLES.map(async (key) => [key, business(await table(key).toArray())])));

async function main() {
  // A table added to the app later must not be forgotten here.
  assert.deepEqual(
    db.tables.map((entry) => entry.name).filter((name) => name !== "receipts" && name !== "sync_state").sort(),
    [...BACKUP_TABLES].sort(),
  );

  // Every table and every field comes back on an empty device, deleted rows and photo included.
  await fill();
  const before = await everything();
  const file = await exportBackup();
  await resetTestDb();
  await importBackup(file, "merge");
  assert.deepEqual(await everything(), before);
  assert.equal(await db.receipts.count(), 1);
  assert.ok((await table("books").toArray()).every((row) => !("note" in row)), "the cloud has no note in books");

  // The same file again, either way: nothing to do.
  for (const mode of ["merge", "restore"] as const) {
    const { plan } = await previewRestore(file, mode, true);
    assert.equal(plan.totals.added + plan.totals.updated + plan.totals.deleted, 0, mode);
    assert.equal((await importBackup(file, mode, { deleteExtras: true })).imported, 0, mode);
  }

  // Changed, deleted and added since: 還原 brings the file back, newer than the cloud copies.
  await table("holdings").update("holdings-1", { amount: 99, updated_at: "2026-12-20T00:00:00.000Z" });
  await table("stock_trades").update("stock_trades-1", { deleted_at: "2026-12-20T00:00:00.000Z", updated_at: "2026-12-20T00:00:00.000Z" });
  await table("transactions").bulkAdd([{ ...meta, id: "later", book_id: "books-1" }]);
  await importBackup(file, "restore", { deleteExtras: true });
  const holding = (await table("holdings").toArray()).find((row) => row.id === "holdings-1")!;
  assert.equal(holding.amount, 12.5);
  assert.ok(String(holding.updated_at) > "2026-12-20");
  assert.equal((await table("stock_trades").toArray()).find((row) => row.id === "stock_trades-1")!.deleted_at, null);
  assert.ok((await table("transactions").toArray()).find((row) => row.id === "later")!.deleted_at);

  // A cut-off file is refused before anything is written.
  const state = await everything();
  await assert.rejects(() => importBackup(file.slice(0, -40), "restore"), /不是有效的 JSON/);
  await assert.rejects(() => importBackup(JSON.stringify({ ...JSON.parse(file), holdings: [{ id: "x" }] }), "restore"), /updated_at/);
  assert.deepEqual(await everything(), state);
  assert.equal(parseBackup(file).receipts.length, 1);

  console.log("backup and restore tests passed");
  process.exit(0);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
