import assert from "node:assert/strict";
import { newYorkDate, normaliseUsSymbols, parseFinnhubQuote } from "./finnhub";

assert.deepEqual(normaliseUsSymbols("voo, VOO,brk.b,0050,TOOLONGX"), ["VOO", "BRK.B"]);
// 2026-12-15 16:00 New York close.
assert.equal(newYorkDate(1797368400), "2026-12-15");
assert.equal(newYorkDate(0), null);

const quote = parseFinnhubQuote("VOO", { c: 633.02, d: -8, dp: -1.248, t: 1797368400 });
assert.deepEqual(quote, { code: "VOO", name: "VOO", date: "2026-12-15", close: 633.02, change: -8, changePct: -1.248 });
// Unknown symbol: Finnhub answers with zeros.
assert.equal(parseFinnhubQuote("ZZZZ", { c: 0, d: null, dp: null, t: 0 }), null);
assert.equal(parseFinnhubQuote("VOO", null), null);

console.log("finnhub quote tests passed");
