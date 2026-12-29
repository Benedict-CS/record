/** Weekly backup against an in-memory database and store: nothing leaves this process. */
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BACKUP_TABLES, parseBackup, planRestore, type LocalRow } from "./format";
import { runWeeklyBackup } from "./weekly";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
const SAVER = "cccccccc-1111-4111-8111-111111111111";
const VISITOR = "dddddddd-1111-4111-8111-111111111111";
const at = "2026-12-20T00:00:00.000Z";
const row = (id: string, user_id: string, extra = {}) => ({ id, user_id, updated_at: at, deleted_at: null, ...extra });

function fake(tables: Record<string, unknown[]>, failing = "") {
  return {
    from: (table: string) => ({
      select: () => ({
        order: () => ({
          range: async (from: number, to: number) =>
            table === failing
              ? { data: null, error: { message: "down" } }
              : { data: (tables[table] ?? []).slice(from, to + 1), error: null },
        }),
      }),
    }),
    storage: {
      from: () => ({
        download: async (path: string) =>
          path.includes("lost")
            ? { data: null, error: { message: "gone" } }
            : { data: new Blob(["photo"], { type: "image/jpeg" }), error: null },
      }),
    },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: id === A ? { email: "ann@users.record" } : null } }) } },
  } as unknown as SupabaseClient;
}

async function main() {
  const files = new Map<string, string>();
  const folder = "record/ann-aaaaaaaa/";
  for (let i = 10; i < 23; i += 1) files.set(`${folder}backup-2026-01-${i}.json`, "old");
  const store = {
    put: async (path: string, body: string) => void files.set(path, body),
    list: async (prefix: string) => [...files.keys()].filter((key) => key.startsWith(prefix)),
    remove: async (paths: string[]) => paths.forEach((key) => files.delete(key)),
  };
  const stamp = Date.parse(at);
  const tables = {
    books: [row("book", A), row("book-b", B), row("book-c", SAVER), row("book-d", VISITOR)],
    // Only deposits, no expense yet: still something to lose.
    holdings: [row("deposit", SAVER)],
    transactions: [
      ...Array.from({ length: 1500 }, (_, i) => row(`t${i}`, A, { date: "2026-12-01" })),
      row("photo", A, { date: "2026-12-02", receipt_path: `${A}/${stamp}/photo.jpg` }),
      row("lost", A, { date: "2026-12-02", receipt_path: `${A}/${stamp}/lost.jpg` }),
      row("gone", A, { date: "2026-12-02", receipt_path: `${A}/${stamp}/gone.jpg`, deleted_at: at }),
      row("b1", B, { date: "2026-12-01" }),
    ],
  };
  // Sunday evening UTC is Monday in Taipei.
  const now = new Date("2026-12-27T20:00:00.000Z");
  const result = await runWeeklyBackup({ admin: fake(tables), store }, now);
  assert.deepEqual(result, { users: 3, rows: 1508, photos: 1, missedPhotos: 1 });
  assert.equal(parseBackup(files.get("record/user-cccccccc/backup-2026-12-28.json")!).rows.holdings.length, 1);
  assert.ok(![...files.keys()].some((key) => key.includes("dddddddd")), "an account without entries needs no file");
  assert.equal([...files.keys()].filter((key) => key.startsWith(folder)).length, 12);

  // The file goes through the app's own restore; accounts are not mixed.
  const backup = parseBackup(files.get(`${folder}backup-2026-12-28.json`)!);
  assert.equal(backup.rows.transactions.length, 1503);
  assert.ok(backup.rows.transactions.every((tx) => tx.user_id === A));
  assert.equal(parseBackup(files.get("record/user-bbbbbbbb/backup-2026-12-28.json")!).rows.transactions.length, 1);
  assert.equal(backup.receipts[0].data_url, `data:image/jpeg;base64,${Buffer.from("photo").toString("base64")}`);
  assert.equal(backup.receipts[0].updated_at, at);

  // On an empty device the photo is marked for upload again; one that is
  // already there keeps its cloud path and counts as unchanged.
  const none = Object.fromEntries(BACKUP_TABLES.map((key) => [key, []])) as unknown as Record<(typeof BACKUP_TABLES)[number], LocalRow[]>;
  const context = { clientId: "c", ownerId: A, now: now.toISOString() };
  const plan = planRestore(backup, none, new Set(), { mode: "merge" }, context);
  const restored = (id: string) => plan.writes.transactions.find((tx) => tx.id === id)?.receipt_path;
  assert.equal(restored("photo"), "local:photo");
  assert.equal(restored("lost"), `${A}/${stamp}/lost.jpg`);
  assert.equal(plan.receiptWrites.length, 1);
  const same = planRestore(backup, { ...none, transactions: tables.transactions.filter((tx) => tx.user_id === A) }, new Set(["photo"]), { mode: "merge" }, context);
  assert.equal(same.writes.transactions.length, 0);

  // A failed or empty read never replaces a good backup.
  const before = [...files.entries()];
  await assert.rejects(() => runWeeklyBackup({ admin: fake(tables, "stock_trades"), store }, now), /stock_trades/);
  await assert.rejects(() => runWeeklyBackup({ admin: fake({}), store }, now), /nothing saved/);
  assert.deepEqual([...files.entries()], before);
  console.log("weekly backup tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
