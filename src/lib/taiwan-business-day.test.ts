import assert from "node:assert/strict";
import {
  INVESTMENT_START_MONTH,
  MONTHLY_RENT_RESERVE_TWD,
  monthlyTaiwanBusinessDay,
  monthlyTaiwanStockTradingDay,
  nextTaiwanBusinessDay,
  nextTaiwanCalendarDay,
  nextTaiwanStockTradingDay,
} from "./taiwan-business-day";

assert.equal(nextTaiwanBusinessDay("2026-12-26"), "2026-12-28");
assert.equal(nextTaiwanBusinessDay("2026-12-25"), "2026-12-28");
assert.equal(nextTaiwanBusinessDay("2027-12-24"), "2027-12-27");
assert.equal(nextTaiwanBusinessDay("2027-03-01"), "2027-03-02");
assert.equal(monthlyTaiwanBusinessDay(2027, 12, 24), "2027-12-27");
assert.equal(nextTaiwanBusinessDay("2027-02-02"), "2027-02-02");
assert.equal(nextTaiwanStockTradingDay("2027-02-02"), "2027-02-11");
assert.equal(monthlyTaiwanStockTradingDay(2027, 6, 9), "2027-06-10");
assert.equal(monthlyTaiwanBusinessDay(2027, 6, 9), "2027-06-10");
assert.equal(INVESTMENT_START_MONTH, "2026-12");
assert.equal(MONTHLY_RENT_RESERVE_TWD, 10500);
assert.equal(nextTaiwanCalendarDay("2027-12-27"), "2027-12-28");
console.log("Taiwan business day tests passed");
