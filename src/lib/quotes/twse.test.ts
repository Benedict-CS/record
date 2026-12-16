import assert from "node:assert/strict";
import { normaliseTwCodes, parseTwseRows, rocDateToIso } from "./twse";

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
