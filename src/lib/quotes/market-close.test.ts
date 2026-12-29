import assert from "node:assert/strict";
import { newestPerStock } from "./market-close";

// 證交所 has today's close, 櫃買中心 still yesterday's: today's last trade stays until its close is out.
{
  const quote = (code: string, date: string, close: number, live?: true) => ({ code, date, close, ...(live ? { live } : {}) });
  const session = [quote("0050", "2026-12-29", 101, true), quote("6488", "2026-12-29", 580, true)];
  const early = newestPerStock(session, [quote("0050", "2026-12-29", 100.5), quote("6488", "2026-12-28", 551)]);
  assert.deepEqual(early, [quote("0050", "2026-12-29", 100.5), quote("6488", "2026-12-29", 580, true)]);
  const evening = newestPerStock(early, [quote("0050", "2026-12-29", 100.5), quote("6488", "2026-12-29", 578)]);
  assert.deepEqual(evening.map((q) => [q.close, q.live]), [[100.5, undefined], [578, undefined]]);
  // A stock without a new price keeps the one it has; a new stock is added.
  assert.deepEqual(newestPerStock(evening, [quote("0056", "2026-12-29", 44)]).map((q) => q.code), ["0050", "6488", "0056"]);
}
import {
  closeCacheControl,
  isCloseOverdue,
  latestTwCloseDate,
  latestUsCloseDate,
  markLiveToday,
  shouldRefetchQuotes,
} from "./market-close";

// Taipei times (UTC+8).
const tpe = (iso: string) => new Date(`${iso}+08:00`);

// 台股: Wed 2026-12-16 before 15:00 → Tue's close; after 15:00 → today's.
assert.equal(latestTwCloseDate(tpe("2026-12-16T10:00:00")), "2026-12-15");
assert.equal(latestTwCloseDate(tpe("2026-12-16T15:30:00")), "2026-12-16");
// Saturday → Friday's close.
assert.equal(latestTwCloseDate(tpe("2026-12-19T09:00:00")), "2026-12-18");
// Monday morning → previous Friday.
assert.equal(latestTwCloseDate(tpe("2026-12-21T09:00:00")), "2026-12-18");

// 美股 (EST, UTC−5): Taipei Thu 2026-12-17 06:00 = NY Wed 17:00 → Wed's close is in.
assert.equal(latestUsCloseDate(tpe("2026-12-17T06:00:00")), "2026-12-16");
// Taipei Thu 03:00 = NY Wed 14:00, still open → Tue's close.
assert.equal(latestUsCloseDate(tpe("2026-12-17T03:00:00")), "2026-12-15");
// Christmas (closed) → previous trading day.
assert.equal(latestUsCloseDate(tpe("2026-12-26T10:00:00")), "2026-12-24");

const hour = 60 * 60 * 1000;
const now = Date.parse("2026-12-16T08:00:00Z");
assert.equal(shouldRefetchQuotes({ cachedDates: [], fetchedAt: null, expectedDate: "2026-12-16", now }), true);
assert.equal(shouldRefetchQuotes({ cachedDates: ["2026-12-16"], fetchedAt: now - 20 * hour, expectedDate: "2026-12-16", now }), false);
assert.equal(shouldRefetchQuotes({ cachedDates: ["2026-12-15"], fetchedAt: now - 2 * hour, expectedDate: "2026-12-16", now }), true);
// Source not updated yet: retry at most hourly.
assert.equal(shouldRefetchQuotes({ cachedDates: ["2026-12-15"], fetchedAt: now - 10 * 60 * 1000, expectedDate: "2026-12-16", now }), false);

// Typhoon day: the live feed repeats yesterday's last price → a close, not 盤中.
const live = (date: string) => ({ code: "0050", date, close: 90, live: true, time: "13:30" });
assert.deepEqual(markLiveToday([live("2026-12-15")], "TW", tpe("2026-12-16T10:00:00")), [{ code: "0050", date: "2026-12-15", close: 90 }]);
assert.deepEqual(markLiveToday([live("2026-12-16")], "TW", tpe("2026-12-16T10:00:00")), [live("2026-12-16")]);
// Taipei 01:00 on the 17th is still the 16th in New York.
assert.equal(markLiveToday([live("2026-12-16")], "US", tpe("2026-12-17T01:00:00"))[0].live, true);

// Yesterday's close is current until 13:30, overdue after it, and fine all weekend.
assert.equal(isCloseOverdue("2026-12-15", "TW", tpe("2026-12-16T13:00:00")), false);
assert.equal(isCloseOverdue("2026-12-15", "TW", tpe("2026-12-16T13:40:00")), true);
assert.equal(isCloseOverdue("2026-12-16", "TW", tpe("2026-12-16T14:10:00")), false);
assert.equal(isCloseOverdue("2026-12-18", "TW", tpe("2026-12-20T20:00:00")), false);
assert.equal(isCloseOverdue("2026-12-16", "US", tpe("2026-12-17T06:00:00")), false);
assert.equal(isCloseOverdue("2026-12-15", "US", tpe("2026-12-17T06:00:00")), true);
// An overdue answer must never be served stale; every answer is cached a little.
assert.ok(!closeCacheControl({ complete: true, overdue: true }).includes("stale"));
assert.match(closeCacheControl({ complete: true, overdue: false }), /s-maxage=1800/);
assert.match(closeCacheControl({ complete: false, overdue: false }), /s-maxage=300/);

console.log("market close tests passed");

import { isTwMarketOpen, isUsMarketOpen } from "./market-close";
import { parseTwseLive } from "./twse";
{
  assert.equal(isTwMarketOpen(tpe("2026-12-17T10:00:00")), true);
  assert.equal(isTwMarketOpen(tpe("2026-12-17T13:34:00")), true);
  assert.equal(isTwMarketOpen(tpe("2026-12-17T13:40:00")), false);
  assert.equal(isTwMarketOpen(tpe("2026-12-17T08:59:00")), false);
  assert.equal(isTwMarketOpen(tpe("2026-12-19T10:00:00")), false); // Saturday
  // US (EST): Taipei 23:00 = NY 10:00 → open; Taipei 06:00 = NY 17:00 → closed.
  assert.equal(isUsMarketOpen(tpe("2026-12-17T23:00:00")), true);
  assert.equal(isUsMarketOpen(tpe("2026-12-18T06:00:00")), false);
  assert.equal(isUsMarketOpen(tpe("2026-12-25T23:00:00")), false); // Christmas

  // Shape of the real 證交所即時行情 response.
  const live = parseTwseLive({ msgArray: [
    { c: "0050", n: "元大台灣50", z: "89.9500", y: "86.5000", d: "20261217", t: "10:35:12" },
    { c: "0056", n: "元大高股息", z: "-", y: "44.1700", d: "20261217", t: "09:00:00" },
    { c: "", z: "-" },
  ] }, ["0050", "0056"]);
  assert.equal(live.length, 1); // no trade yet for 0056 → keep the previous price
  assert.deepEqual([live[0].code, live[0].date, live[0].close, live[0].change, live[0].live, live[0].time], ["0050", "2026-12-17", 89.95, 3.45, true, "10:35"]);
  console.log("market hours + live quote tests passed");
}
