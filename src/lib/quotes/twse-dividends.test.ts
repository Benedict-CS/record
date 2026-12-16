import assert from "node:assert/strict";
import { parseTwseExDividends, sharesEntitled } from "./twse-dividends";

// Shape of the real TWT48U_ALL response.
const rows = [
  { Date: "1160121", Code: "0050", Name: "元大台灣50", Exdividend: "息", CashDividend: "1.000000" },
  { Date: "1160116", Code: "0056", Name: "元大高股息", Exdividend: "息", CashDividend: "0.866000" },
  { Date: "1160120", Code: "2330", Name: "台積電", Exdividend: "息", CashDividend: "5.000000" },
  { Date: "1160122", Code: "9999", Name: "只除權", Exdividend: "權", CashDividend: "" },
];
const events = parseTwseExDividends(rows, ["0050", "0056", "9999"]);
assert.deepEqual(events.map((e) => [e.code, e.exDate, e.cashDividend]), [
  ["0050", "2027-01-21", 1],
  ["0056", "2027-01-16", 0.866],
]);
assert.deepEqual(parseTwseExDividends(null, ["0050"]), []);

const trades = [
  { holding_id: "h", action: "buy", trade_date: "2026-12-08", shares: 50 },
  { holding_id: "h", action: "buy", trade_date: "2026-12-09", shares: 55 },
  { holding_id: "h", action: "sell", trade_date: "2026-12-11", shares: 55 },
  { holding_id: "h", action: "buy", trade_date: "2027-01-21", shares: 55 }, // on ex date: not entitled
  { holding_id: "h", action: "buy", trade_date: "2026-12-20", shares: 10, deleted_at: "x" },
  { holding_id: "other", action: "buy", trade_date: "2026-12-01", shares: 999 },
];
assert.equal(sharesEntitled(trades, "h", "2027-01-21"), 50);

console.log("twse dividend tests passed");
