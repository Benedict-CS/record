/** What the stock app is given, and the codes that open it. Nothing leaves this process. */
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stockAppPayload } from "./stock-app";
import { makeStockAppCode, readStockAppCode } from "./stock-app-code";
import { readStockAppRows } from "./stock-app-rows";

type Row = Record<string, unknown>;

/** Answers like PostgREST: filters, picks the asked columns, and stops at 1000 rows. */
function fakeAdmin(tables: Record<string, Row[]>, failing = "") {
  return {
    from(table: string) {
      const tests: ((row: Row) => boolean)[] = [];
      let columns: string[] = [];
      let range: [number, number] = [0, 999];
      const query = {
        select(list: string) {
          columns = list.split(",").map((name) => name.trim());
          return query;
        },
        eq(key: string, value: unknown) {
          tests.push((row) => row[key] === value);
          return query;
        },
        is(key: string) {
          tests.push((row) => row[key] == null);
          return query;
        },
        order: () => query,
        range(from: number, to: number) {
          range = [from, to];
          return query;
        },
        then(resolve: (answer: unknown) => unknown) {
          if (table === failing) return Promise.resolve(resolve({ data: null, error: { message: `${table} down` } }));
          const data = (tables[table] ?? [])
            .filter((row) => tests.every((test) => test(row)))
            .slice(range[0], Math.min(range[1] + 1, range[0] + 1000))
            .map((row) => Object.fromEntries(columns.map((name) => [name, row[name]])));
          return Promise.resolve(resolve({ data, error: null }));
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

const meta = (user_id = "me") => ({
  user_id,
  updated_at: "2026-12-01T00:00:00.000Z",
  deleted_at: null as string | null,
  client_id: "PRIVATE-client",
});
const gone = { deleted_at: "2026-12-02T00:00:00.000Z" };
const book = (id: string, extra = {}) => ({ ...meta(), id, name: "PRIVATE-book", currency: "TWD", ...extra });
const holding = (id: string, extra = {}) => ({
  ...meta(), id, book_id: "b1", name: `${id} name`, kind: "stock", institution: "PRIVATE-bank", amount: 1000,
  note: "PRIVATE-note", market: "TW", ticker: id, shares: 10, cost_basis: 1000, ...extra,
});
const trade = (id: string, holding_id: string, extra = {}) => ({
  ...meta(), id, book_id: "b1", holding_id, bank_holding_id: "PRIVATE-savings", action: "buy", trade_date: "2026-12-01",
  settlement_date: "2026-12-03", settlement_status: "settled", shares: 10, price: 100, fee: 1, native_fee: 1, tax: 0,
  total_amount: 1001, source_tx_id: null, note: "PRIVATE-note", ...extra,
});
const invest = (id: string, target: string | null, extra = {}) => ({
  ...meta(), id, book_id: "b1", type: "invest", amount: 5000, date: "2026-12-05", note: "PRIVATE-note",
  account_id: "PRIVATE-account", target_holding_id: target, ...extra,
});

const tables = {
  books: [book("b1"), book("b2", { currency: "MYR" }), book("b-gone", gone), book("b-empty")],
  holdings: [
    holding("0050"),
    holding("VOO", { market: "US", book_id: "b2", shares: "0.93075" }),
    holding("9999", gone),
    holding("8888", { book_id: "b-gone" }),
    holding("7777", { user_id: "someone else" }),
    holding("savings", { kind: "savings", name: "PRIVATE-savings" }),
  ],
  stock_trades: [
    trade("t1", "0050", { source_tx_id: "i-filled" }),
    trade("t2", "0050", { action: "sell", updated_at: "2026-12-01T00:00:01.000Z" }),
    trade("t3", "0050", { action: "dividend" }),
    trade("t4", "VOO", { book_id: "b2", settlement_status: "pending", fee: 3, native_fee: "0.1", price: "600.5" }),
    trade("t5", "0050", gone),
    trade("t6", "9999"),
    trade("t7", "8888"),
    trade("t8", "7777", { user_id: "someone else" }),
  ],
  transactions: [
    invest("i-filled", "0050"),
    invest("i-open", "0050", { amount: 4000 }),
    invest("i-gone", "0050", gone),
    invest("i-savings", "savings"),
    invest("i-none", null),
    invest("i-other", "0050", { user_id: "someone else" }),
    { ...invest("spend", "0050"), type: "expense" },
  ],
};

async function payloadTests() {
  const payload = stockAppPayload(await readStockAppRows(fakeAdmin(tables), "me"));
  const text = JSON.stringify(payload);

  // Every live stock of every live book of this account, nothing else.
  assert.deepEqual(payload.holdings.map((row) => row.ticker), ["0050", "VOO"]);
  assert.deepEqual(payload.stock_trades.map((row) => row.id), ["t1", "t2", "t3", "t4"]);
  assert.ok(!/PRIVATE|someone else|"me"/.test(text), "no bank, account, note, book or user data");
  // Book names stay here; the currency tells TWD amounts from others.
  assert.deepEqual(payload.books, [{ id: "0", currency: "TWD" }, { id: "1", currency: "MYR" }]);
  assert.deepEqual(payload.holdings.map((row) => row.book_id), ["0", "1"]);
  const byTicker = new Map(payload.holdings.map((row) => [row.ticker, row.id]));
  const voo = payload.stock_trades.find((row) => row.id === "t4");
  assert.equal(voo?.holding_id, byTicker.get("VOO"));
  assert.equal(voo?.fee, 0.1, "US trades carry the fee in US dollars, as a number");
  assert.equal(voo?.price, 600.5);
  assert.equal(payload.holdings[1].shares, 0.93075);
  assert.equal(voo?.settlement_status, "pending");
  // Only contributions that still miss their shares.
  assert.deepEqual(payload.transactions, [
    { id: "0", type: "invest", target_holding_id: byTicker.get("0050"), amount: 4000 },
  ]);

  // An account without stocks, or an unknown one: an empty answer, not an error.
  const empty = stockAppPayload(await readStockAppRows(fakeAdmin(tables), "nobody"));
  assert.deepEqual(empty, { app: "record", books: [], holdings: [], stock_trades: [], transactions: [] });

  // More than one page of trades, and no half answers.
  const many = { ...tables, stock_trades: Array.from({ length: 2345 }, (_, i) => trade(`m${i}`, "0050")) };
  assert.equal(stockAppPayload(await readStockAppRows(fakeAdmin(many), "me")).stock_trades.length, 2345);
  for (const table of Object.keys(tables)) {
    await assert.rejects(readStockAppRows(fakeAdmin(tables, table), "me"), new RegExp(`${table} down`));
  }
}

function codeTests() {
  const user = "0a1b2c3d-1111-4111-8111-00ff00ff00ff";
  const secret = "s".repeat(32);
  const now = Date.parse("2026-12-28T12:00:00Z");
  const day = 86_400_000;

  const lasting = makeStockAppCode(user, secret);
  assert.match(lasting, /^[\w-]{48}$/);
  assert.deepEqual(readStockAppCode(lasting, secret, now + 9999 * day), { userId: user, temporary: false });
  assert.equal(makeStockAppCode(user.toUpperCase(), secret), lasting);

  const temporary = makeStockAppCode(user, secret, now + day);
  assert.deepEqual(readStockAppCode(temporary, secret, now), { userId: user, temporary: true });
  assert.deepEqual(readStockAppCode(temporary, secret, now + day - 1), { userId: user, temporary: true });
  assert.equal(readStockAppCode(temporary, secret, now + day), null, "expired");
  assert.equal(readStockAppCode(makeStockAppCode(user, secret, 0), secret, now), null, "0 is long ago, not for ever");

  // Any changed bit, another secret, or anything that is not a code: refused.
  const bytes = Buffer.from(temporary, "base64url");
  for (let i = 0; i < bytes.length * 8; i += 1) {
    const changed = Buffer.from(bytes);
    changed[i >> 3] ^= 1 << (i & 7);
    assert.equal(readStockAppCode(changed.toString("base64url"), secret, now), null, `bit ${i}`);
  }
  assert.equal(readStockAppCode(lasting, "t".repeat(32), now), null);
  for (const bad of [null, undefined, 1, {}, [lasting], "", lasting.slice(1), `${lasting}A`, `${lasting}\n`, "é".repeat(48)]) {
    assert.equal(readStockAppCode(bad, secret, now), null);
  }
  assert.throws(() => makeStockAppCode("not-a-user", secret));
}

async function main() {
  codeTests();
  await payloadTests();
  console.log("stock-app tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
