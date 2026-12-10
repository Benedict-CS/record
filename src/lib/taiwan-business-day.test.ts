import assert from "node:assert/strict";
import { monthlyTaiwanBusinessDay, nextTaiwanBusinessDay, nextTaiwanCalendarDay } from "./taiwan-business-day";

assert.equal(nextTaiwanBusinessDay("2026-12-26"), "2026-12-28");
assert.equal(nextTaiwanBusinessDay("2026-12-25"), "2026-12-28");
assert.equal(nextTaiwanBusinessDay("2027-12-24"), "2027-12-27");
assert.equal(nextTaiwanBusinessDay("2027-03-01"), "2027-03-02");
assert.equal(monthlyTaiwanBusinessDay(2027, 12, 24), "2027-12-27");
assert.equal(nextTaiwanCalendarDay("2027-12-27"), "2027-12-28");
console.log("Taiwan business day tests passed");
