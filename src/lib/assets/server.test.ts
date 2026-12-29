/** Month-end totals against an in-memory database and store: nothing leaves this process. */
import assert from "node:assert/strict";
import { readAssetMonths, recordMonthEnd, removeAccountFiles, type MonthEndDeps } from "./server";
import type { MonthAssets } from "./history";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;

/** Enough of the Supabase query builder; numbers come as text, as some drivers send them. */
function fakeAdmin(tables: Record<string, Row[]>, failsFor: { table: string; user?: string } | null = null) {
  const asked: string[] = [];
  const from = (table: string) => {
    asked.push(table);
    let user = "";
    let rows = tables[table] ?? [];
    let range: [number, number] = [0, 999];
    const q = {
      select: () => q,
      order: () => q,
      or: () => q,
      eq(key: string, value: unknown) {
        if (key === "user_id") user = String(value);
        rows = rows.filter((row) => row[key] === value);
        return q;
      },
      is(key: string) {
        rows = rows.filter((row) => row[key] == null);
        return q;
      },
      range(start: number, end: number) {
        range = [start, end];
        return q;
      },
      then(resolve: (value: unknown) => unknown) {
        const down = failsFor?.table === table && (!failsFor.user || failsFor.user === user);
        return Promise.resolve(resolve(down
          ? { data: null, error: { message: `${table} down` } }
          : { data: rows.slice(range[0], range[1] + 1), error: null }));
      },
    };
    return q;
  };
  return { admin: { from } as unknown as MonthEndDeps["admin"], asked };
}

function fakeStore(files = new Map<string, string>()) {
  return {
    files,
    store: {
      list: async (prefix: string) => [...files.keys()].filter((key) => key.startsWith(prefix)),
      create: async (path: string, body: string) => {
        if (files.has(path)) throw new Error("already exists");
        files.set(path, body);
      },
      get: async (path: string) => files.get(path) ?? null,
      remove: async (paths: string[]) => paths.forEach((path) => files.delete(path)),
    },
  };
}

const live = (id: string, user_id: string, extra: Row) => ({ id, user_id, deleted_at: null, updated_at: "2026-12-01T00:00:00.000Z", ...extra });
const tables = {
  books: [
    live("bk", A, { name: "台灣", currency: "TWD", stock_usd_twd_rate: "30" }),
    live("my", A, { name: "馬來西亞", currency: "MYR", stock_usd_twd_rate: null }),
    live("old", A, { currency: "TWD", deleted_at: "2026-11-01" }),
    live("bk-b", B, { currency: "TWD", stock_usd_twd_rate: null }),
  ],
  holdings: [
    live("bank", A, { book_id: "bk", kind: "savings", name: "活存", amount: "100000.00" }),
    live("voo", A, { book_id: "bk", kind: "stock", name: "VOO", ticker: "voo", market: "US", shares: "2", market_price: "600", amount: "36000" }),
    live("ringgit", A, { book_id: "my", kind: "savings", name: "MY", amount: "500.25" }),
    live("bank-b", B, { book_id: "bk-b", kind: "savings", name: "活存", amount: "70" }),
  ],
  stock_trades: [
    live("t", A, { book_id: "bk", holding_id: "voo", action: "buy", trade_date: "2026-12-30", settlement_status: "pending", bank_holding_id: "bank", source_tx_id: null, shares: "2", price: "500", native_amount: "1000", native_fee: "0", fee: "0", tax: "0", total_amount: "30000" }),
  ],
  accounts: [live("card", A, { book_id: "bk", name: "卡", type: "credit", opening_balance: "0", card_unbilled_amount: null })],
  transactions: [
    live("c1", A, { book_id: "bk", type: "expense", amount: "1200", account_id: "card", transfer_account_id: null, date: "2026-12-20" }),
  ],
};
const night = new Date("2026-12-31T22:10:00+08:00");
const morning = new Date("2027-01-01T08:35:00+08:00");
const prices: MonthEndDeps["prices"] = async () => ({ quotes: new Map([["VOO", { close: 650 }]]), usdTwd: 31 });
const file = (files: Map<string, string>, user: string) => JSON.parse(files.get(`assets/${user}/2026-12.json`)!) as MonthAssets;

async function main() {
  // --- an ordinary day: nothing is read at all
  {
    const { admin, asked } = fakeAdmin(tables);
    const { store } = fakeStore();
    const result = await recordMonthEnd(new Date("2026-12-28T22:10:00+08:00"), { admin, store, prices });
    assert.deepEqual(result, { month: null, saved: 0, kept: 0, failed: 0 });
    assert.equal(asked.length, 0);
  }

  // --- the last evening: every account, every ledger, today's price and rate
  const { files, store } = fakeStore();
  {
    const { admin } = fakeAdmin(tables);
    let priced: string[] = [];
    const result = await recordMonthEnd(night, {
      admin, store,
      prices: async (holdings) => {
        priced = holdings.map((row) => row.id);
        return prices(holdings);
      },
    });
    assert.deepEqual(result, { month: "2026-12", saved: 2, kept: 0, failed: 0 });
    assert.ok(priced.includes("voo"));
    assert.deepEqual(file(files, A), {
      month: "2026-12",
      on: "2026-12-31",
      books: [
        { id: "bk", currency: "TWD", cash: 100_000, stock: 40_300, pending: 30_000, card: 1_200 },
        { id: "my", currency: "MYR", cash: 500.25, stock: 0, pending: 0, card: 0 },
      ],
    });
    assert.equal(file(files, B).books[0].cash, 70);
    assert.ok(!files.get(`assets/${A}/2026-12.json`)!.includes("活存"), "totals only, no names");
  }

  // --- 定期定額 paid in and not filled in counts; an amount that is only out of date does not
  {
    const kept = fakeStore();
    const { admin } = fakeAdmin({
      ...tables,
      // 2 x 600 x 30 = 36,000 of shares: 5,000 paid in, the other 700 left over from another day's rate.
      holdings: tables.holdings.map((row) => (row.id === "voo" ? { ...row, amount: "41700" } : row)),
      transactions: [
        ...tables.transactions,
        live("dca", A, { book_id: "bk", type: "invest", amount: "5000", account_id: null, transfer_account_id: null, target_holding_id: "voo", date: "2026-12-06" }),
      ],
    });
    await recordMonthEnd(night, { admin, store: kept.store, prices });
    assert.equal(file(kept.files, A).books[0].stock, 45_300);
    assert.equal(file(kept.files, A).books[0].card, 1_200, "not a card row");
  }

  // --- the next morning: already there, so no account is read and no price is asked
  {
    const { admin, asked } = fakeAdmin(tables);
    const before = [...files.entries()];
    const result = await recordMonthEnd(morning, { admin, store, prices: async () => { throw new Error("not needed"); } });
    assert.deepEqual(result, { month: "2026-12", saved: 0, kept: 2, failed: 0 });
    assert.deepEqual(asked, ["books"]);
    assert.deepEqual([...files.entries()], before);
  }

  // --- one account cannot be read: the other is kept, and the morning run fills the gap
  for (const table of ["holdings", "stock_trades", "accounts", "transactions"]) {
    const kept = fakeStore();
    const evening = await recordMonthEnd(night, { admin: fakeAdmin(tables, { table, user: A }).admin, store: kept.store, prices });
    assert.deepEqual(evening, { month: "2026-12", saved: 1, kept: 0, failed: 1 }, table);
    assert.deepEqual([...kept.files.keys()], [`assets/${B}/2026-12.json`], "no file with a missing part");
    const later = await recordMonthEnd(morning, { admin: fakeAdmin(tables).admin, store: kept.store, prices });
    assert.deepEqual(later, { month: "2026-12", saved: 1, kept: 1, failed: 0 });
    assert.equal(file(kept.files, A).on, "2027-01-01", "it says when it was really read");
  }

  // --- the price sources are down: the stored price and rate
  {
    const kept = fakeStore();
    const result = await recordMonthEnd(night, {
      admin: fakeAdmin(tables).admin, store: kept.store, prices: async () => ({ quotes: new Map(), usdTwd: null }),
    });
    assert.equal(result.saved, 2);
    assert.equal(file(kept.files, A).books[0].stock, 36_000);
  }

  // --- the real price sources refuse, or answer with a web page: the same
  {
    const { fetch: realFetch } = globalThis;
    process.env.FINNHUB_API_KEY = "test-key";
    const asked: string[] = [];
    for (const answer of [
      () => { throw new TypeError("fetch failed"); },
      () => new Response("<html>busy</html>"),
      () => new Response("{}", { status: 503 }),
    ]) {
      globalThis.fetch = (async (input: string | URL | Request) => {
        asked.push(String(input));
        return answer();
      }) as typeof fetch;
      const kept = fakeStore();
      const real = { admin: fakeAdmin(tables).admin, store: kept.store } as unknown as MonthEndDeps;
      assert.deepEqual(await recordMonthEnd(night, real), { month: "2026-12", saved: 2, kept: 0, failed: 0 });
      assert.equal(file(kept.files, A).books[0].stock, 36_000);
    }
    globalThis.fetch = realFetch;
    assert.ok(asked.some((url) => url.includes("finnhub")) && !asked.some((url) => url.includes("test-key")));
  }

  // --- a file that appears meanwhile is never replaced
  {
    const kept = fakeStore();
    const result = await recordMonthEnd(night, {
      admin: fakeAdmin(tables).admin, store: kept.store,
      prices: async (holdings) => {
        kept.files.set(`assets/${A}/2026-12.json`, "first");
        return prices(holdings);
      },
    });
    assert.deepEqual(result, { month: "2026-12", saved: 1, kept: 0, failed: 1 });
    assert.equal(kept.files.get(`assets/${A}/2026-12.json`), "first");
  }

  // --- the list of accounts or the store itself is down: a reason for the cron log
  assert.equal((await recordMonthEnd(night, { admin: fakeAdmin(tables, { table: "books" }).admin, store: fakeStore().store, prices })).reason, "books down");
  assert.equal((await recordMonthEnd(night, {
    admin: fakeAdmin(tables).admin, prices, store: { ...store, list: async () => { throw new Error("store down"); } },
  })).reason, "store down");

  // --- reading back: own files only, newer than asked, oldest first, broken ones skipped
  {
    const kept = fakeStore(new Map(files));
    const body = (month: string) => JSON.stringify({ ...file(files, A), month });
    kept.files.set(`assets/${A}/2027-02.json`, body("2027-02"));
    kept.files.set(`assets/${A}/2027-01.json`, body("2027-01"));
    kept.files.set(`assets/${A}/2027-03.json`, "{broken");
    const read = async (after: string, user = A) => (await readAssetMonths(user, after, kept.store)).map((row) => row.month);
    assert.deepEqual(await read(""), ["2026-12", "2027-01", "2027-02"]);
    assert.deepEqual(await read("2026-12"), ["2027-01", "2027-02"]);
    assert.deepEqual(await read("2027-03"), []);
    assert.deepEqual(await read("", B), ["2026-12"]);
    assert.deepEqual(await read("", "cccccccc-1111-4111-8111-111111111111"), []);
    await assert.rejects(readAssetMonths(A, "", { ...kept.store, get: async () => { throw new Error("down"); } }), /down/);

    // --- deleting an account: its totals and backups, nobody else's
    kept.files.set("record/ann-aaaaaaaa/backup-2026-12-28.json", "x");
    kept.files.set("record/ben-bbbbbbbb/backup-2026-12-28.json", "x");
    kept.files.set("record/aaaaaaaa-bbbbbbbb/backup-2027-01-04.json", "x");
    assert.equal(await removeAccountFiles(A, kept.store), 5);
    assert.deepEqual([...kept.files.keys()].sort(), [
      `assets/${B}/2026-12.json`,
      "record/aaaaaaaa-bbbbbbbb/backup-2027-01-04.json",
      "record/ben-bbbbbbbb/backup-2026-12-28.json",
    ]);
    assert.equal(await removeAccountFiles(A, { ...kept.store, remove: async () => { throw new Error("nothing to remove"); } }), 0);
  }

  console.log("month-end tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
