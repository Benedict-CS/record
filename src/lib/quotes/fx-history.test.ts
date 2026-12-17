import assert from "node:assert/strict";
import { recordFxRate, valuationRate } from "./fx-history";

let h = recordFxRate({}, "2026-12-17", 33.0897);
// Only one day known → use it.
assert.equal(valuationRate(h, "2026-12-17"), 33.0897);
// Next day arrives → value at the previous day's rate.
h = recordFxRate(h, "2026-12-18", 33.2);
assert.equal(valuationRate(h, "2026-12-18"), 33.0897);
// Same day recorded again overwrites, never shifts the previous day.
h = recordFxRate(h, "2026-12-18", 33.21);
assert.equal(valuationRate(h, "2026-12-18"), 33.0897);
// Weekend gap: Monday uses Friday's.
h = recordFxRate(recordFxRate(h, "2026-12-19", 33.3), "2026-12-21", 33.4);
assert.equal(valuationRate(h, "2026-12-21"), 33.3);
// Bad input ignored; old days trimmed.
assert.equal(recordFxRate(h, "", 33), h);
let long = {};
for (let d = 1; d <= 20; d += 1) long = recordFxRate(long, `2026-11-${String(d).padStart(2, "0")}`, 33 + d / 100);
assert.equal(Object.keys(long).length, 10);
console.log("fx history tests passed");
