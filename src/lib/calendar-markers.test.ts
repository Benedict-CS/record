import assert from "node:assert/strict";
import {
  calendarDayMarkers,
  formatCalendarDayTitle,
  moneySummaryParts,
} from "./calendar-markers";

const none = { hasRecords: false, hasSettlement: false, reminders: [], isReserveDay: false };

assert.deepEqual(calendarDayMarkers(none), []);
assert.deepEqual(calendarDayMarkers({ ...none, hasRecords: true }), ["record"]);
// A settlement is a recorded movement and a stock event.
assert.deepEqual(calendarDayMarkers({ ...none, hasSettlement: true }), ["record", "stock"]);
// 15th: card due (pending) + reserve.
assert.deepEqual(
  calendarDayMarkers({ ...none, reminders: [{ kind: "card-due", completed: false }], isReserveDay: true }),
  ["card", "reserve"],
);
// Completed buy collapses to the shared check.
assert.deepEqual(
  calendarDayMarkers({ ...none, hasRecords: true, reminders: [{ kind: "tw-stock", completed: true }] }),
  ["record", "done"],
);
// One pending + one completed stock reminder → still pending, no check.
assert.deepEqual(
  calendarDayMarkers({
    ...none,
    reminders: [{ kind: "tw-stock", completed: true }, { kind: "us-stock", completed: false }],
  }),
  ["stock"],
);
// Pending stock + finished card payment.
assert.deepEqual(
  calendarDayMarkers({
    ...none,
    reminders: [{ kind: "us-stock", completed: false }, { kind: "card-due", completed: true }],
  }),
  ["stock", "done"],
);

const fmt = (value: number) => `$${value.toLocaleString("en-US")}`;
assert.deepEqual(
  moneySummaryParts({ expense: 223, held: 0, income: 1000 }, fmt).map((part) => part.text),
  ["支出 $223", "收入 $1,000"],
);
assert.deepEqual(moneySummaryParts({ expense: 0, held: 0, income: 0 }, fmt), []);

assert.equal(formatCalendarDayTitle("2026-12-15"), "12月15日 週二");
assert.equal(formatCalendarDayTitle("2026-12-20"), "12月20日 週日");

console.log("calendar-markers.test.ts: ok");
