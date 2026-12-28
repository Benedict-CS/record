import assert from "node:assert/strict";
import { estimateUsDividend, parseYahooDividends } from "./us-dividends";

// Shape of the real chart answer; the key is the month, `date` is the ex date.
const body = {
  chart: { result: [{ meta: { symbol: "VOO" }, events: { dividends: {
    "1796101200": { amount: 2.044, date: 1797863400 },
    "1788235200": { amount: 1.823, date: 1790602200 },
    "1": { amount: 0, date: 1790602200 },
  } } }] },
};
assert.deepEqual(parseYahooDividends("VOO", body)?.map((e) => [e.code, e.exDate, e.cashDividend]), [
  ["VOO", "2026-09-28", 1.823],
  ["VOO", "2026-12-21", 2.044],
]);
assert.deepEqual(parseYahooDividends("BRK.B", { chart: { result: [{ meta: {} }] } }), [], "pays nothing");
for (const bad of [null, {}, { chart: { result: null, error: { code: "Not Found" } } }]) {
  assert.equal(parseYahooDividends("VOO", bad), null);
}

assert.deepEqual(estimateUsDividend(1.5, 2, 32), { grossUsd: 3, twd: 67 });
assert.deepEqual(estimateUsDividend(1.5, 2, 0), { grossUsd: 3, twd: 0 }, "no rate yet");

console.log("us dividend tests passed");
