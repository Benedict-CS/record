import assert from "node:assert/strict";
import { setOwnerId } from "./db/owner";
import { db } from "./db/schema";
import { readStockAppRows } from "./db/stock-app";
import { resetTestDb } from "./db/test-memory-db";
import { stockAppHref, stockAppMark, stockAppPayload } from "./stock-app";

const meta = (user_id: string | null = "me") => ({
  user_id,
  updated_at: "2026-12-01T00:00:00.000Z",
  deleted_at: null as string | null,
  client_id: "PRIVATE-client",
  sync_status: "synced" as const,
});
const gone = { deleted_at: "2026-12-02T00:00:00.000Z" };

async function decode(href: string): Promise<unknown> {
  const data = href.split("#rec-")[1];
  const bytes = Uint8Array.from(atob(data.slice(1).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  return data[0] === "1"
    ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).json()
    : new Response(bytes).json();
}

async function main() {
  await resetTestDb();
  setOwnerId("me");
  // Rows are cut to what matters here; the casts keep the fixtures short.
  const book = (id: string, extra = {}) => ({ ...meta(), id, name: "PRIVATE-book", currency: "TWD", sort_order: 0, ...extra });
  const holding = (id: string, extra = {}) => ({
    ...meta(), id, book_id: "b1", name: `${id} name`, kind: "stock", institution: "PRIVATE-bank", amount: 1000,
    note: "PRIVATE-note", market: "TW", ticker: id, shares: 10, cost_basis: 1000, ...extra,
  });
  const trade = (id: string, holding_id: string, extra = {}) => ({
    ...meta(), id, book_id: "b1", holding_id, bank_holding_id: "PRIVATE-savings", action: "buy", trade_date: "2026-12-01",
    settlement_date: "2026-12-03", settlement_status: "settled", shares: 10, price: 100, fee: 1, tax: 0, total_amount: 1001,
    source_tx_id: null, note: "PRIVATE-note", ...extra,
  });
  const invest = (id: string, target: string | null, extra = {}) => ({
    ...meta(), id, book_id: "b1", type: "invest", amount: 5000, date: "2026-12-05", note: "PRIVATE-note",
    account_id: "PRIVATE-account", target_holding_id: target, ...extra,
  });
  await db.books.bulkAdd([book("b1"), book("b2", { currency: "MYR" }), book("b-gone", gone), book("b-empty")] as never[]);
  await db.holdings.bulkAdd([
    holding("0050"),
    holding("VOO", { market: "US", book_id: "b2", shares: 0.93075 }),
    holding("9999", gone),
    holding("8888", { book_id: "b-gone" }),
    holding("7777", { user_id: "someone else" }),
    holding("savings", { kind: "savings", name: "PRIVATE-savings" }),
  ] as never[]);
  await db.stock_trades.bulkAdd([
    trade("t1", "0050", { source_tx_id: "i-filled" }),
    trade("t2", "0050", { action: "sell", updated_at: "2026-12-01T00:00:01.000Z" }),
    trade("t3", "0050", { action: "dividend" }),
    trade("t4", "VOO", { book_id: "b2", settlement_status: "pending", fee: 3, native_fee: 0.1 }),
    trade("t5", "0050", gone),
    trade("t6", "9999"),
    trade("t7", "8888"),
    trade("t8", "7777", { user_id: "someone else" }),
  ] as never[]);
  await db.transactions.bulkAdd([
    invest("i-filled", "0050"),
    invest("i-open", "0050", { amount: 4000 }),
    invest("i-gone", "0050", gone),
    invest("i-savings", "savings"),
    invest("i-none", null),
    invest("i-other", "0050", { user_id: "someone else" }),
    { ...invest("spend", "0050"), type: "expense" },
  ] as never[]);

  const payload = stockAppPayload(await readStockAppRows());
  const text = JSON.stringify(payload);

  // Every live stock of every live book, nothing else.
  assert.deepEqual(payload.holdings.map((row) => row.ticker), ["0050", "VOO"]);
  assert.deepEqual(payload.stock_trades.map((row) => row.id).sort(), ["t1", "t2", "t3", "t4"]);
  assert.ok(!/PRIVATE|someone else|"me"/.test(text), "no bank, account, note, book or user data in the link");
  // Book names stay here; the currency tells TWD amounts from others.
  assert.deepEqual(payload.books, [{ id: "0", currency: "TWD" }, { id: "1", currency: "MYR" }]);
  assert.deepEqual(payload.holdings.map((row) => row.book_id), ["0", "1"]);
  const byTicker = new Map(payload.holdings.map((row) => [row.ticker, row.id]));
  const voo = payload.stock_trades.find((row) => row.id === "t4");
  assert.equal(voo?.holding_id, byTicker.get("VOO"));
  assert.equal(voo?.fee, 0.1, "US trades carry the fee in US dollars");
  assert.equal(voo?.settlement_status, "pending");
  // Only contributions that still miss their shares.
  assert.deepEqual(payload.transactions, [
    { id: "0", type: "invest", target_holding_id: byTicker.get("0050"), amount: 4000 },
  ]);

  // The reminder: only a changed buy or sell counts as something new to send.
  const change = (id: string, extra: object) => stockAppMark({
    ...payload,
    stock_trades: payload.stock_trades.map((row) => (row.id === id ? { ...row, ...extra } : row)),
  });
  const mark = stockAppMark(payload);
  assert.equal(change("t1", { updated_at: "2027-01-01T00:00:00.000Z" }), mark);
  assert.equal(change("t3", { total_amount: 5 }), mark, "a dividend is not sent");
  assert.equal(stockAppMark({ ...payload, stock_trades: [...payload.stock_trades].reverse() }), mark);
  assert.notEqual(change("t1", { shares: 11 }), mark);
  assert.notEqual(change("t4", { settlement_status: "settled" }), mark);
  assert.notEqual(stockAppMark({ ...payload, stock_trades: payload.stock_trades.slice(1) }), mark);
  assert.equal(stockAppMark({ ...payload, stock_trades: [] }), "");

  // The link: data only after the #, and it reads back the same.
  const href = await stockAppHref("https://stock.example/", payload);
  assert.match(href, /^https:\/\/stock\.example\/#rec-1[\w-]+$/);
  assert.deepEqual(await decode(href), JSON.parse(text));
  assert.ok(href.length < text.length, "compressed");

  // Browsers without compression still get a working link.
  const original = globalThis.CompressionStream;
  Object.defineProperty(globalThis, "CompressionStream", { value: undefined, configurable: true, writable: true });
  const plain = await stockAppHref("https://stock.example", payload);
  Object.defineProperty(globalThis, "CompressionStream", { value: original, configurable: true, writable: true });
  assert.match(plain, /^https:\/\/stock\.example\/#rec-0[\w-]+$/);
  assert.deepEqual(await decode(plain), JSON.parse(text));

  // Ten years at 7 trades a month stays far below what browsers accept in a link.
  const many = stockAppPayload({
    ...(await readStockAppRows()),
    trades: Array.from({ length: 840 }, (_, i) => trade(crypto.randomUUID(), "0050", {
      trade_date: `20${27 + Math.floor(i / 84)}-${String((Math.floor(i / 7) % 12) + 1).padStart(2, "0")}-0${(i % 7) + 1}`,
      updated_at: new Date(Date.UTC(2027, 0, 1) + i * 312_345_678).toISOString(),
      shares: 40 + (i % 17), price: 90 + i / 7, total_amount: 5000 + (i * 37) % 900,
    })) as never[],
  });
  const long = await stockAppHref("https://stock.example", many);
  assert.ok(long.length < 100_000, `840 trades make a link of ${long.length} characters`);
  assert.deepEqual(await decode(long), JSON.parse(JSON.stringify(many)));
  console.log(`stock-app tests passed (840 trades: ${long.length} characters)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
