import assert from "node:assert/strict";
import { isUsTradingDay, monthlyUsBuyDate, usMarketHolidays, usSettlementDate } from "./us-market-day";

// Known NYSE holidays.
const h2026 = usMarketHolidays(2026);
for (const day of ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]) {
  assert.ok(h2026.has(day), `2026 holiday ${day}`);
}
const h2027 = usMarketHolidays(2027);
for (const day of ["2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"]) {
  assert.ok(h2027.has(day), `2027 holiday ${day}`);
}
// 2022-01-01 was a Saturday: NYSE did not close on Friday 2021-12-31.
assert.ok(!usMarketHolidays(2022).has("2021-12-31"));

assert.equal(isUsTradingDay("2026-12-15"), true);
assert.equal(isUsTradingDay("2026-12-19"), false); // Saturday
// 2027-02-15 is Presidents' Day (Monday): the 15th buy moves to Tuesday.
assert.equal(monthlyUsBuyDate(2027, 2, 15), "2027-02-16");
// 2026-11-15 is a Sunday -> Monday 11/16.
assert.equal(monthlyUsBuyDate(2026, 11, 15), "2026-11-16");
assert.equal(monthlyUsBuyDate(2026, 12, 15), "2026-12-15");

// T+1 deduction: 12/15 trade -> 12/16.
assert.equal(usSettlementDate("2026-12-15"), "2026-12-16");
// Friday before Presidents' Day: 2027-02-12 -> Tuesday 2/16.
assert.equal(usSettlementDate("2027-02-12"), "2027-02-16");
// 12/24 trade: 12/25 US + TW holiday, weekend -> Monday 12/28.
assert.equal(usSettlementDate("2026-12-24"), "2026-12-28");

console.log("us market day tests passed");
