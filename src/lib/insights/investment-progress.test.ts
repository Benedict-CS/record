import assert from "node:assert/strict";
import { monthlyInvestmentProgress } from "./investment-progress";
import type { Holding, StockTrade } from "../types";

const base = {
  user_id: "u1", book_id: "b1", updated_at: "2026-12-01T00:00:00Z", deleted_at: null,
  client_id: "c1", sync_status: "synced",
} as const;
const tw = { ...base, id: "h0050", name: "元大台灣50", ticker: "0050", kind: "stock", market: "TW" } as unknown as Holding;
const voo = { ...base, id: "hvoo", name: "VOO", ticker: "VOO", kind: "stock", market: "US" } as unknown as Holding;
const trade = (holding_id: string, trade_date: string, shares = 55, total_amount = 4747, action = "buy") =>
  ({ ...base, id: `${holding_id}-${trade_date}-${action}`, holding_id, action, trade_date, shares, total_amount }) as unknown as StockTrade;

// Before the investment start date: nothing.
assert.equal(monthlyInvestmentProgress({ holdings: [tw, voo], trades: [], today: "2026-12-07" }), null);
// No relevant holdings: nothing.
assert.equal(monthlyInvestmentProgress({ holdings: [], trades: [], today: "2026-12-16" }), null);

// December 2026: 12/1 and 12/6(→12/7) are before the 12/08 start, so 4 slots: 11, 16, 21, 28 (26 is Sat → 28).
let p = monthlyInvestmentProgress({
  holdings: [tw, voo],
  trades: [
    trade("h0050", "2026-12-08", 55, 4747), // off-schedule (shifted 12/7 day); must not complete any slot
    trade("h0050", "2026-12-11", 55, 4764),
    trade("h0050", "2026-12-11", 55, 4769, "sell"), // sells ignored
    trade("hvoo", "2026-12-15", 1, 19000),
  ],
  today: "2026-12-16",
});
assert.ok(p && p.tw && p.voo);
assert.deepEqual(p.tw.slots.map((s) => s.date), ["2026-12-11", "2026-12-16", "2026-12-21", "2026-12-28"]);
assert.deepEqual(p.tw.slots.map((s) => s.status), ["bought", "today", "upcoming", "upcoming"]);
assert.equal(p.tw.buyDays, 2);
assert.equal(p.tw.shares, 110);
assert.equal(p.tw.amount, 9511);
assert.equal(p.voo.date, "2026-12-15");
assert.equal(p.voo.recorded, true);

// Missed slot + VOO not yet recorded; deleted trades ignored.
p = monthlyInvestmentProgress({
  holdings: [tw, voo],
  trades: [{ ...trade("h0050", "2026-12-11"), deleted_at: "2026-12-12T00:00:00Z" } as StockTrade],
  today: "2026-12-17",
});
assert.ok(p && p.tw && p.voo);
assert.deepEqual(p.tw.slots.map((s) => s.status), ["missed", "missed", "upcoming", "upcoming"]);
assert.equal(p.tw.buyDays, 0);
assert.equal(p.voo.recorded, false);

// Only VOO held → tw null. A full month (Jan 2027) has 6 slots for 0050.
p = monthlyInvestmentProgress({ holdings: [voo], trades: [], today: "2027-01-05" });
assert.ok(p && !p.tw && p.voo);
p = monthlyInvestmentProgress({ holdings: [tw], trades: [], today: "2027-01-05" });
assert.ok(p && p.tw && !p.voo);
assert.equal(p.tw.slots.length, 6);
assert.equal(p.tw.slots[0].date, "2027-01-04"); // 1/1 holiday, 1/2–3 weekend

console.log("investment-progress tests passed");
