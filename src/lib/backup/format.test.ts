import {
  BACKUP_TABLES,
  BACKUP_VERSION,
  parseBackup,
  planRestore,
  planWriteCount,
  sameContent,
  summariseBackup,
  type BackupTable,
  type LocalRow,
} from "./format";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

function throwsWith(fn: () => unknown, needle: string, label: string) {
  try {
    fn();
  } catch (error) {
    assert(error instanceof Error && error.message.includes(needle), `${label}: ${String(error)}`);
    return;
  }
  throw new Error(`${label}: did not throw`);
}

const ctx = { clientId: "this-device", ownerId: "user-1", now: "2026-12-16T00:00:00.000Z" };
const noLocal = () =>
  Object.fromEntries(BACKUP_TABLES.map((k) => [k, []])) as unknown as Record<BackupTable, LocalRow[]>;

// --- validation -----------------------------------------------------------
throwsWith(() => parseBackup("nope"), "JSON", "non-JSON rejected");
throwsWith(() => parseBackup("[]"), "物件", "array rejected");
throwsWith(() => parseBackup('{"books":[]}'), "version", "missing version rejected");
throwsWith(
  () => parseBackup(JSON.stringify({ version: BACKUP_VERSION + 1, books: [] })),
  "比這個 App 新",
  "future version rejected",
);
throwsWith(() => parseBackup('{"version":4}'), "找不到任何資料表", "no tables rejected");
throwsWith(
  () => parseBackup(JSON.stringify({ app: "other", version: 1, books: [] })),
  "不是記帳本",
  "foreign app rejected",
);
throwsWith(
  () => parseBackup(JSON.stringify({ version: 4, books: [{ id: "b", updated_at: "x" }] })),
  "updated_at",
  "bad updated_at rejected",
);

// --- old v3 file without recurring_rules / stock_trades --------------------
const v3 = parseBackup(
  JSON.stringify({
    version: 3,
    books: [{ id: "b1", updated_at: "2026-01-01T00:00:00Z", name: "台灣帳本" }],
    accounts: [],
    categories: [],
    transactions: [
      { id: "t1", updated_at: "2026-01-02T00:00:00Z", date: "2025-03-04", amount: 10 },
      { id: "t2", updated_at: "2026-01-02T00:00:00Z", date: "2026-02-01", amount: 20 },
      { id: "t3", updated_at: "2026-01-02T00:00:00Z", date: "2020-01-01", deleted_at: "2026-01-03T00:00:00Z" },
    ],
    budgets: [],
    templates: [],
    holdings: [],
  }),
);
const summary = summariseBackup(v3);
assert(summary.counts.transactions === 2, "tombstones are not counted");
assert(summary.firstDate === "2025-03-04" && summary.lastDate === "2026-02-01", "date range of live rows");
assert(summary.exportedAt === null, "missing exported_at stays unknown");
assert(
  summary.missingTables.includes("recurring_rules") && summary.missingTables.includes("stock_trades"),
  "older file lists the tables it lacks",
);
assert(summary.counts.recurring_rules === undefined, "absent table is not reported as 0");

// Old file never touches tables it does not contain, even with deleteExtras.
const localRules = noLocal();
localRules.recurring_rules = [{ id: "r1", updated_at: "2026-05-01T00:00:00Z", name: "房租" }];
const v3plan = planRestore(v3, localRules, new Set(), { mode: "restore", deleteExtras: true }, ctx);
assert(v3plan.writes.recurring_rules.length === 0, "absent table left alone");
assert(v3plan.tables.books.added === 1 && v3plan.tables.transactions.added === 2, "adds counted");
assert(v3plan.writes.transactions.length === 3, "tombstone written to keep the deletion");
assert(v3plan.writes.books[0].user_id === "user-1", "rows adopt the current owner");
assert(v3plan.writes.books[0].sync_status === "pending", "rows are queued for sync");

// --- merge never overwrites a newer local edit -----------------------------
const file = parseBackup(
  JSON.stringify({
    app: "record",
    version: BACKUP_VERSION,
    exported_at: "2026-11-01T00:00:00Z",
    transactions: [
      { id: "same", updated_at: "2026-10-01T00:00:00Z", amount: 1, note: "a" },
      { id: "older-here", updated_at: "2026-10-05T00:00:00Z", amount: 2, note: "file" },
      { id: "newer-here", updated_at: "2026-10-01T00:00:00Z", amount: 3, note: "file" },
      { id: "missing", updated_at: "2026-10-01T00:00:00Z", amount: 4, note: "" },
    ],
    receipts: [{ id: "missing", mime: "image/jpeg", data_url: "data:image/jpeg;base64,AA", updated_at: "x" }],
  }),
);
const local = noLocal();
local.transactions = [
  { id: "same", updated_at: "2026-10-09T00:00:00Z", amount: 1, note: "a", sync_status: "synced", client_id: "x" },
  { id: "older-here", updated_at: "2026-10-01T00:00:00Z", amount: 2, note: "old" },
  { id: "newer-here", updated_at: "2026-12-01T00:00:00Z", amount: 3, note: "edited after backup" },
  { id: "after-backup", updated_at: "2026-12-10T00:00:00Z", amount: 9, note: "new" },
  { id: "gone", updated_at: "2026-12-10T00:00:00Z", deleted_at: "2026-12-10T00:00:00Z" },
];

const merge = planRestore(file, local, new Set(), { mode: "merge" }, ctx);
const mt = merge.tables.transactions;
assert(mt.unchanged === 1, "identical content is skipped regardless of updated_at");
assert(mt.updated === 1 && mt.keptLocal === 1, "older local updated, newer local kept");
assert(mt.added === 1 && mt.localOnly === 1 && mt.deleted === 0, "merge keeps rows made after the backup");
const mergeIds = merge.writes.transactions.map((r) => r.id).sort().join(",");
assert(mergeIds === "missing,older-here", `merge writes only what is needed: ${mergeIds}`);
assert(
  merge.writes.transactions.find((r) => r.id === "older-here")?.updated_at === "2026-10-05T00:00:00Z",
  "merge keeps the original timestamp",
);
assert(merge.receiptWrites.length === 1, "missing receipt photo restored");
assert(
  planRestore(file, local, new Set(["missing"]), { mode: "merge" }, ctx).receiptWrites.length === 0,
  "existing receipt photo kept on merge",
);

// Re-importing the same file after a merge is a no-op.
const afterMerge = noLocal();
afterMerge.transactions = [...local.transactions.filter((r) => !mergeIds.includes(r.id)), ...merge.writes.transactions];
assert(
  planWriteCount(planRestore(file, afterMerge, new Set(["missing"]), { mode: "merge" }, ctx)) === 0,
  "second merge writes nothing",
);

// --- restore: file wins, stamped now; extras only deleted when asked ---------
const restore = planRestore(file, local, new Set(), { mode: "restore" }, ctx);
const rt = restore.tables.transactions;
assert(rt.updated === 2 && rt.unchanged === 1 && rt.added === 1, "restore rewrites every differing row");
assert(rt.localOnly === 1 && rt.deleted === 0, "restore keeps newer rows by default");
const reverted = restore.writes.transactions.find((r) => r.id === "newer-here");
assert(reverted?.updated_at === ctx.now && reverted.client_id === "this-device", "restamped so it wins in sync");
assert(reverted.note === "file", "file content restored");

const wipe = planRestore(file, local, new Set(), { mode: "restore", deleteExtras: true }, ctx);
const removed = wipe.writes.transactions.find((r) => r.id === "after-backup");
assert(wipe.tables.transactions.deleted === 1, "deleteExtras counts the rows it removes");
assert(removed?.deleted_at === ctx.now && removed.updated_at === ctx.now, "extras are soft-deleted (syncs)");
assert(!wipe.writes.transactions.some((r) => r.id === "gone"), "already-deleted rows are not touched");
assert(
  planRestore(file, local, new Set(), { mode: "merge", deleteExtras: true }, ctx).tables.transactions.deleted === 0,
  "merge ignores deleteExtras",
);

// --- content comparison ----------------------------------------------------
assert(sameContent({ id: "a", x: null }, { id: "a" }), "null equals missing");
assert(sameContent({ id: "a", note: "MRT top up" }, { id: "a", note: "悠遊卡儲值" }), "note fix-up is not a change");
assert(!sameContent({ id: "a", splits: [{ n: 1 }] }, { id: "a", splits: [{ n: 2 }] }), "nested change detected");
assert(sameContent({ b: 1, a: 2 }, { a: 2, b: 1 }), "key order ignored");

// --- newer fields survive a round trip (stocks, US 圈存, card 未出帳) --------
{
  const newer = parseBackup(
    JSON.stringify({
      app: "record",
      version: BACKUP_VERSION,
      books: [{ id: "b1", updated_at: "2026-12-16T00:00:00Z", name: "台灣帳本", stock_usd_twd_rate: 32.94 }],
      accounts: [{
        id: "card", updated_at: "2026-12-16T00:00:00Z", book_id: "b1", type: "credit", opening_balance: -15241,
        card_unbilled_amount: 8089, card_unbilled_as_of: "2026-12-16",
      }],
      holdings: [{
        id: "voo", updated_at: "2026-12-16T00:00:00Z", book_id: "b1", kind: "stock", ticker: "VOO",
        market: "US", currency: "USD", shares: 0.93075, native_cost_basis: 600.1, market_price: 633.02,
      }],
      stock_trades: [{
        id: "t-voo", updated_at: "2026-12-16T00:00:00Z", book_id: "b1", holding_id: "voo", action: "buy",
        trade_date: "2026-12-15", settlement_date: "2026-12-16", settlement_status: "pending",
        shares: 0.93075, price: 644.64, fee: 0.1, total_amount: 20888, native_amount: 600, native_fee: 0.1, fx_rate: 34.81,
      }],
    }),
  );
  const plan = planRestore(newer, noLocal(), new Set(), { mode: "restore" }, ctx);
  const card = plan.writes.accounts[0];
  assert(card.card_unbilled_amount === 8089 && card.card_unbilled_as_of === "2026-12-16", "card 未出帳 restored");
  const trade = plan.writes.stock_trades[0];
  assert(trade.settlement_status === "pending" && trade.total_amount === 20888 && trade.native_fee === 0.1, "US 圈存 trade restored as pending");
  const voo = plan.writes.holdings[0];
  assert(voo.market === "US" && voo.shares === 0.93075 && voo.market_price === 633.02, "US holding restored");
  assert(plan.writes.books[0].stock_usd_twd_rate === 32.94, "USD reference rate restored");
}
console.log("backup/format.test.ts ok");
