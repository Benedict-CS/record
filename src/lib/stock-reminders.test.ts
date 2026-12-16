import assert from "node:assert/strict";
import { dueStockBuyReminders, stockBuyHref } from "./stock-reminders";
import { vooScheduleDay } from "./taiwan-business-day";
import type { Holding, StockTrade } from "./types";

const base = {
  user_id: "u1", book_id: "b1", updated_at: "2026-12-01T00:00:00Z", deleted_at: null,
  client_id: "c1", sync_status: "synced",
} as const;
const tw = { ...base, id: "h0050", name: "元大台灣50", ticker: "0050", kind: "stock", market: "TW" } as unknown as Holding;
const voo = { ...base, id: "hvoo", name: "VOO", ticker: "VOO", kind: "stock", market: "US" } as unknown as Holding;
const buy = (holding_id: string, trade_date: string) =>
  ({ ...base, id: `${holding_id}-${trade_date}`, holding_id, action: "buy", trade_date }) as unknown as StockTrade;

// 2026-12-16 is a scheduled 0050 day; VOO date 12/15 has passed without a buy.
let rows = dueStockBuyReminders({ holdings: [tw, voo], trades: [], today: "2026-12-16" });
assert.deepEqual(rows.map((row) => row.kind), ["tw-stock", "us-stock"]);
assert.equal(rows[1].title, "本月 VOO 還沒記錄");
// Amounts use the shared formatMoney style ("$5,000"), never a hard-coded "NT$".
for (const row of rows) assert.ok(!row.detail.includes("NT$") && /\$[\d,]+/.test(row.detail), row.detail);

// Recorded buys clear both reminders.
rows = dueStockBuyReminders({
  holdings: [tw, voo],
  trades: [buy("h0050", "2026-12-16"), buy("hvoo", "2026-12-15")],
  today: "2026-12-16",
});
assert.equal(rows.length, 0);

// Not a 0050 day and before VOO date: nothing.
assert.equal(dueStockBuyReminders({ holdings: [tw, voo], trades: [], today: "2026-12-14" }).length, 0);
// VOO day itself.
assert.equal(dueStockBuyReminders({ holdings: [voo], trades: [], today: "2026-12-15" })[0].title, "今天是 VOO 定期定額日");
// Before investment start: nothing.
assert.equal(dueStockBuyReminders({ holdings: [tw, voo], trades: [], today: "2026-12-01" }).length, 0);

assert.equal(stockBuyHref("h0050", "2026-12-16"), "/holdings?buyStock=h0050&date=2026-12-16");
assert.equal(stockBuyHref(null, "2026-12-16"), "/holdings");

console.log("stock-reminders tests passed");

// VOO moved to the 5th from 2027-01 (only 2026-12 was on the 15th).
{

  assert.equal(vooScheduleDay(2026, 12), 15);
  assert.equal(vooScheduleDay(2027, 1), 5);
  const janVoo = { ...voo };
  const jan = dueStockBuyReminders({ holdings: [janVoo], trades: [], today: "2027-01-05" });
  assert.equal(jan[0]?.date, "2027-01-05");
  assert.equal(jan[0]?.title, "今天是 VOO 定期定額日");
  assert.equal(dueStockBuyReminders({ holdings: [janVoo], trades: [], today: "2027-01-04" }).length, 0);
  console.log("voo schedule tests passed");
}
