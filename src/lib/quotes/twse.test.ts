import assert from "node:assert/strict";
import { normaliseTwCodes, parseTwseCsv, parseTwseRows, rocDateToIso } from "./twse";

assert.equal(rocDateToIso("1151215"), "2026-12-15");
assert.equal(rocDateToIso("991231"), "2010-12-31");
assert.equal(rocDateToIso("bad"), null);

assert.deepEqual(normaliseTwCodes("0050, 0056,0050,VOO,00679b,;drop"), ["0050", "0056", "00679B"]);

// Shape of the real STOCK_DAY_ALL response (12/15 close).
const rows = [
  { Date: "1151215", Code: "0050", Name: "元大台灣50", ClosingPrice: "85.00", Change: "-2.0500" },
  { Date: "1151215", Code: "0056", Name: "元大高股息", ClosingPrice: "43.30", Change: "-1.2200" },
  { Date: "1151215", Code: "2330", Name: "台積電", ClosingPrice: "1,450.00", Change: "10.0000" },
  { Date: "1151215", Code: "9999", Name: "停牌", ClosingPrice: "", Change: "" },
];
const quotes = parseTwseRows(rows, ["0050", "0056", "9999"]);
assert.equal(quotes.length, 2);
assert.deepEqual(
  { code: quotes[0].code, date: quotes[0].date, close: quotes[0].close, change: quotes[0].change },
  { code: "0050", date: "2026-12-15", close: 85, change: -2.05 },
);
assert.ok(Math.abs(quotes[0].changePct - (-2.05 / 87.05) * 100) < 1e-9);
assert.equal(parseTwseRows(rows, ["2330"])[0].close, 1450);
assert.deepEqual(parseTwseRows(null, ["0050"]), []);

console.log("twse quote tests passed");

// Website CSV export (same day's close, earlier than the OpenAPI copy).
{
  const csv = [
    "日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數",
    '"1151216","0050","元大台灣50","279012288","23462720669","84.10","86.50","82.05","86.50","1.5000","297594"',
    '"1151216","0056","元大高股息","76322182","3238909532","42.64","44.17","41.44","44.17","0.8700","69305"',
    '"1151216","2330","台積電","1","1","1,440.00","1,460.00","1,430.00","1,450.00","-5.0000","1"',
    "",
  ].join("\r\n");
  const fromCsv = parseTwseRows(parseTwseCsv(csv), ["0050", "0056", "2330"]);
  assert.deepEqual(fromCsv.map((q) => [q.code, q.date, q.close, q.change]), [
    ["0050", "2026-12-16", 86.5, 1.5],
    ["0056", "2026-12-16", 44.17, 0.87],
    ["2330", "2026-12-16", 1450, -5],
  ]);
  assert.deepEqual(parseTwseCsv("not a csv"), []);
  console.log("twse csv tests passed");
}
