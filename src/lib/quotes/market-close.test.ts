import assert from "node:assert/strict";
import { latestTwCloseDate, latestUsCloseDate, shouldRefetchQuotes } from "./market-close";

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

console.log("market close tests passed");
