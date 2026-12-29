import assert from "node:assert/strict";
import { isTwEtfCode, parseTwseEtfDividends, parseTwseExDividends, sharesEntitled, twseEtfDividendUrl } from "./twse-dividends";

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

// Shape of the real 「ETF 分配收益」 answer (the amount is null until it is announced).
{
  const table = {
    status: "ok",
    fields: ["證券代號", "證券簡稱", "除息交易日", "收益分配基準日", "收益分配發放日", "收益分配金額 (每1受益權益單位)", "收益分配標準 (102年度起啟用)", "公告年度"],
    data: [
      ["0050", "元大台灣50", "116年01月21日", "116年01月27日", "116年02月11日", null, "…", "115"],
      ["0056", "元大高股息", "115年12月21日", "115年12月27日", "116年01月11日", "1.25", "…", "115"],
      ["0056", "元大高股息", "115年07月21日", "115年07月27日", "115年08月10日", "1.35", "…", "115"],
      ["00878", "國泰永續高股息", "116年01月05日", "", "", "0.4", "…", "115"],
      ["00900", "不在清單", "116年01月05日", "116年01月11日", "116年01月28日", "1", "…", "115"],
    ],
  };
  assert.deepEqual(parseTwseEtfDividends(table, ["0050", "0056", "00878"], "2026-10-10"), [
    { code: "0050", name: "元大台灣50", exDate: "2027-01-21", cashDividend: 0, payDate: "2027-02-11" },
    { code: "0056", name: "元大高股息", exDate: "2026-12-21", cashDividend: 1.25, payDate: "2027-01-11" },
    { code: "00878", name: "國泰永續高股息", exDate: "2027-01-05", cashDividend: 0.4 },
  ]);
  // No rows is an answer; another shape is not.
  assert.deepEqual(parseTwseEtfDividends({ ...table, data: [] }, ["0050"], "2026-10-10"), []);
  for (const body of [null, [], {}, { status: "ok" }, { ...table, fields: table.fields.slice(0, 5) }]) {
    assert.equal(parseTwseEtfDividends(body, ["0050"], "2026-10-10"), null);
  }
  assert.deepEqual(["0050", "006208", "00679B", "2330", "1101"].map(isTwEtfCode), [true, true, true, false, false]);
  assert.match(twseEtfDividendUrl("2026-10-10", "2027-03-19"), /startDate=20261010&endDate=20270319&/);
}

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
