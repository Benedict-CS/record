import assert from "node:assert/strict";
import {
  assetAxis,
  assetPoints,
  historyRequest,
  latestAssetMonth,
  mergeMonths,
  monthEndDue,
  nextAsk,
  parseMonthAssets,
  type MonthAssets,
} from "./history";
import { assetParts, assetTotal } from "./parts";
import { summarizeStockPortfolio } from "@/lib/stocks";
import type { Holding, StockTrade, Transaction } from "@/lib/types";

const holding = (id: string, extra: Partial<Holding>) =>
  ({ id, book_id: "bk", name: id, kind: "savings", amount: 0, deleted_at: null, sort_order: 0, ...extra }) as Holding;
const trade = (id: string, holding_id: string, extra: Partial<StockTrade>) =>
  ({
    id, holding_id, book_id: "bk", action: "buy", trade_date: "2026-12-01", settlement_status: "settled",
    bank_holding_id: "bank", source_tx_id: null, shares: 0, price: 0, fee: 0, tax: 0, total_amount: 0,
    updated_at: "2026-12-01T00:00:00.000Z", deleted_at: null, ...extra,
  }) as StockTrade;
const none = new Map<string, { close: number }>();
/** One month of 定期定額 paid into a stock. */
const paidIn = (id: string, target: string, amount: number) =>
  ({ id, type: "invest", target_holding_id: target, amount, deleted_at: null }) as Transaction;
const base = {
  trades: [] as StockTrade[], contributions: [] as Transaction[], quotes: none, storedRate: 0, rate: 0, cardDebt: 0,
};

// --- the four parts
{
  const holdings = [
    holding("bank", { amount: 100_000.5 }),
    holding("fixed", { kind: "deposit", amount: 50_000 }),
    holding("gone", { amount: 999, deleted_at: "2026-12-01" }),
  ];
  const parts = assetParts({ ...base, holdings, cardDebt: 3_000 });
  assert.deepEqual(parts, { cash: 150_000.5, stock: 0, pending: 0, card: 3_000, unfilled: 0 });
  assert.equal(assetTotal(parts), 147_000.5);
}

// A US stock (no selling cost in its value), to keep the numbers plain.
const voo = (extra: Partial<Holding>) =>
  holding("voo", { kind: "stock", ticker: "VOO", market: "US", shares: 2, market_price: 600, amount: 36_000, ...extra });
const vooBuy = trade("t", "voo", { shares: 2, price: 500, native_amount: 1_000, native_fee: 0, total_amount: 30_000 });

// A new price and rate count at once, up and down.
for (const [close, rate, value] of [[650, 30, 39_000], [500, 30, 30_000], [600, 31, 37_200]] as const) {
  const parts = assetParts({
    ...base, holdings: [voo({})], trades: [vooBuy], storedRate: 30, rate, quotes: new Map([["VOO", { close }]]),
  });
  assert.equal(parts.stock, value, `${close} x 2 x ${rate}`);
  assert.equal(parts.unfilled, 0, "a lower price is not unfilled money");
}
// No new price: the stored one.
assert.equal(assetParts({ ...base, holdings: [voo({})], trades: [vooBuy], storedRate: 30, rate: 30 }).stock, 36_000);

// 定期定額 already deducted, shares not filled in: still the person's money, whatever the price does.
{
  const parts = assetParts({
    ...base, holdings: [voo({ amount: 36_000 + 5_000 })], trades: [vooBuy], storedRate: 30, rate: 30,
    contributions: [paidIn("m1", "voo", 5_000), paidIn("m2", "other", 9_000)],
    quotes: new Map([["VOO", { close: 500 }]]),
  });
  assert.equal(parts.unfilled, 5_000);
  assert.equal(parts.stock, 35_000, "30,000 of shares + 5,000 waiting");
}

// A stored amount can be too high without any such cash: another device wrote it
// before it knew of a sale, or at yesterday's exchange rate. That is not money.
{
  const sold = trade("s", "voo", { action: "sell", trade_date: "2026-12-02", shares: 1, price: 600, native_amount: 600, native_fee: 0, native_tax: 0, total_amount: 18_000 });
  const stale = assetParts({ ...base, holdings: [voo({})], trades: [vooBuy, sold], storedRate: 30, rate: 30 });
  assert.deepEqual([stale.stock, stale.unfilled], [18_000, 0], "one share left, not one share and 18,000 of cash");
  const oldRate = assetParts({ ...base, holdings: [voo({ amount: 2 * 600 * 31 })], trades: [vooBuy], storedRate: 30.5, rate: 30.5 });
  assert.deepEqual([oldRate.stock, oldRate.unfilled], [36_600, 0]);
  // A month already turned into recorded shares is not waiting any more.
  const filled = { ...vooBuy, source_tx_id: "m1" };
  const parts = assetParts({
    ...base, holdings: [voo({ amount: 45_000 })], trades: [filled], storedRate: 30, rate: 30,
    contributions: [paidIn("m1", "voo", 30_000), paidIn("m2", "voo", 5_000)],
  });
  assert.deepEqual([parts.stock, parts.unfilled], [41_000, 5_000]);
}

// 台股 is worth what selling it would bring, exactly like the 存款 page.
{
  const etf = holding("etf", { kind: "stock", ticker: "0050", market: "TW", shares: 100, market_price: 90, amount: 9_000 });
  const trades = [trade("e", "etf", { shares: 100, price: 80, total_amount: 8_011 })];
  const parts = assetParts({ ...base, holdings: [etf], trades });
  assert.equal(parts.stock, summarizeStockPortfolio([etf], trades).totalNetMarketValue);
  assert.ok(parts.stock > 8_900 && parts.stock < 9_000);

  // Bought but not paid for yet: the shares count, so the money that will leave must not.
  const pending = assetParts({ ...base, holdings: [holding("bank", { amount: 20_000 }), etf], trades: [{ ...trades[0], settlement_status: "pending" }] });
  assert.equal(pending.pending, 8_011);
  assert.equal(assetTotal(pending), 20_000 + parts.stock - 8_011);
}

// --- when a month is kept
const at = (time: string) => new Date(`${time}+08:00`);
const due = (time: string) => {
  const row = monthEndDue(at(time));
  return row ? `${row.month} on ${row.on}` : null;
};
assert.equal(due("2026-12-31T22:00:00"), "2026-12 on 2026-12-31");
assert.equal(due("2026-12-31T22:59:00"), "2026-12 on 2026-12-31");
assert.equal(due("2026-12-31T21:59:00"), null, "too early in the evening");
assert.equal(due("2026-12-30T22:30:00"), null, "not the last day");
assert.equal(due("2027-02-28T22:30:00"), "2027-02 on 2027-02-28");
assert.equal(due("2028-02-28T22:30:00"), null, "2028 has a 29 February");
assert.equal(due("2028-02-29T22:30:00"), "2028-02 on 2028-02-29");
assert.equal(due("2027-01-01T08:30:00"), "2026-12 on 2027-01-01", "the morning after fills a gap");
assert.equal(due("2027-01-05T08:59:00"), "2026-12 on 2027-01-05");
assert.equal(due("2027-01-06T08:30:00"), null, "later it would no longer be the month end");
assert.equal(due("2027-01-01T13:00:00"), null);
assert.equal(due("2026-12-01T08:30:00"), null, "nothing before the first month");

assert.equal(latestAssetMonth(at("2026-12-28T12:00:00")), null);
assert.equal(latestAssetMonth(at("2026-12-31T22:30:00")), null, "the run may still be working");
assert.equal(latestAssetMonth(at("2026-12-31T23:00:00")), "2026-12");
assert.equal(latestAssetMonth(at("2027-01-01T00:01:00")), "2026-12");
assert.equal(latestAssetMonth(at("2027-01-31T23:10:00")), "2027-01");

// --- what a device asks for
const month = (key: string, total: number, extra: Partial<MonthAssets> = {}): MonthAssets => ({
  month: key, on: `${key}-28`, books: [{ id: "bk", currency: "TWD", cash: total, stock: 0, pending: 0, card: 0 }], ...extra,
});
/** What is asked at `now` by a device whose last request, at `asked`, did (or did not) get an answer. */
const ask = (months: MonthAssets[], asked: string | null, now: string, answered = true) =>
  historyRequest({ months, askAfter: asked ? nextAsk(at(asked), answered) : 0 }, at(now));
assert.equal(ask([], null, "2026-12-28T12:00:00"), null, "no request before the first month exists");
assert.equal(ask([], null, "2027-01-01T00:05:00"), "", "a new device: everything");
assert.equal(ask([month("2026-12", 1)], null, "2027-01-20T12:00:00"), null, "up to date");
assert.equal(ask([month("2026-12", 1)], "2027-01-01T00:05:00", "2027-02-01T09:00:00"), "2026-12", "one new month");
assert.equal(ask([month("2026-12", 1)], "2027-01-20T09:00:00", "2027-01-31T23:00:00"), "2026-12", "the evening it is written");
// Not there yet: a late run may still add it, so twice a day until the 5th.
assert.equal(ask([], "2027-01-01T00:05:00", "2027-01-01T11:00:00"), null);
assert.equal(ask([], "2027-01-01T00:05:00", "2027-01-01T12:06:00"), "");
assert.equal(ask([], "2026-12-31T23:10:00", "2027-01-01T09:00:00"), null);
assert.equal(ask([], "2026-12-31T23:10:00", "2027-01-01T11:11:00"), "");
// A new account, or a month that was missed: nothing can change before the next month end.
assert.equal(ask([], "2027-01-06T00:05:00", "2027-01-31T22:59:00"), null);
assert.equal(ask([], "2027-01-06T00:05:00", "2027-01-31T23:00:00"), "");
// No answer at all: soon again, but not on every visit.
assert.equal(ask([], "2027-01-20T09:00:00", "2027-01-20T09:09:00", false), null);
assert.equal(ask([], "2027-01-20T09:00:00", "2027-01-20T09:11:00", false), "");
assert.equal(ask([], "2030-01-01T00:00:00", "2027-01-02T00:00:00"), "", "a clock that was wrong does not block it for years");

assert.deepEqual(
  mergeMonths([month("2027-01", 2)], [month("2026-12", 1), month("2027-01", 3)]).map((row) => [row.month, row.books[0].cash]),
  [["2026-12", 1], ["2027-01", 3]],
);

// --- files and storage are checked before use
assert.deepEqual(parseMonthAssets(JSON.parse(JSON.stringify(month("2026-12", 5)))), month("2026-12", 5));
for (const bad of [null, 1, "x", [], {}, { ...month("2026-12", 1), month: "2026-13" }, { ...month("2026-12", 1), on: "soon" },
  { ...month("2026-12", 1), books: [{ id: "bk", cash: null, stock: 0, pending: 0, card: 0 }] },
  { ...month("2026-12", 1), books: [null] }]) {
  assert.equal(parseMonthAssets(bad), null, JSON.stringify(bad));
}

// --- points of one ledger
{
  const months = [
    month("2026-12", 100, { on: "2027-01-02" }),
    { ...month("2027-01", 200), books: [] },
    month("2027-02", 300),
  ];
  assert.deepEqual(assetPoints(months, "bk"), [
    { key: "2026-12", label: "2026/12", title: "2026 年 12 月底（1/2 記）", total: 100 },
    { key: "2027-02", label: "2027/2", title: "2027 年 2 月底", total: 300 },
  ]);
  assert.deepEqual(assetPoints(months, "other"), []);
}

// --- chart limits: round, everything inside, small changes stay small
for (const values of [[500_000], [500_000, 500_200], [0, 0], [123_456, 987_654, 456_789], [-20_000, 5_000], [1_990_000, 2_310_000]]) {
  const { domain: [low, high], ticks } = assetAxis(values);
  const label = JSON.stringify(values);
  assert.ok(low <= Math.min(...values) && high >= Math.max(...values), label);
  assert.ok(high > low, label);
  assert.ok(ticks.length >= 2 && ticks.length <= 7, `${label} ${ticks}`);
  assert.equal(ticks[0], low);
  assert.equal(ticks.at(-1), high);
  if (Math.min(...values) >= 0) assert.ok(low >= 0, label);
}
{
  const { domain } = assetAxis([500_000, 500_200]);
  assert.ok(200 / (domain[1] - domain[0]) < 0.01, "a 0.04% change is a flat line");
}

console.log("asset tests passed");
