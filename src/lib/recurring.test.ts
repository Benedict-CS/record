import {
  dueDate,
  monthSpan,
  monthsToCatchUp,
  nextUpcomingCharge,
  periodsDue,
  recurringExpenseRowsMissing,
  recurringRowExists,
  recurringTransactionId,
  upcomingChargeLabel,
} from "./recurring";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

assert(dueDate(2026, 2, 31) === "2026-02-28", "February clamps day 31");
assert(dueDate(2024, 2, 31) === "2024-02-29", "leap February clamps day 31");
assert(dueDate(2026, 10, 1) === "2026-10-01", "day 1 stays the first");

const catchUpCount = (startMonth: string, endMonth: string, last_posted: string | null = null) =>
  monthsToCatchUp({
    startMonth, endMonth, today: "2026-12-29", stored: { start_month: "2024-01", last_posted },
  });
assert(catchUpCount("2026-12", "2029-11") === 1, "36 instalments from this month record one now");
assert(catchUpCount("2024-01", "2026-12") === 36, "three past years at once are 36 months");
assert(catchUpCount("2024-01", "2026-11", "2026-12") === 0, "an old rule can be given an end month");
assert(catchUpCount("2023-06", "2026-12", "2026-12") === 7, "only the months added in front count");

const waiting = periodsDue({
  startMonth: "2026-10",
  dayOfMonth: 15,
  lastPosted: null,
  today: "2026-10-01",
});
assert(waiting.length === 0, "a later day this month has not come due");

const dueNow = periodsDue({
  startMonth: "2026-10",
  dayOfMonth: 1,
  lastPosted: null,
  today: "2026-10-01",
});
assert(dueNow.length === 1 && dueNow[0] === "2026-10", "today's due day posts this month");

const catchUp = periodsDue({
  startMonth: "2026-08",
  dayOfMonth: 5,
  lastPosted: "2026-08",
  today: "2026-10-05",
});
assert(
  catchUp.join(",") === "2026-09,2026-10",
  "missed months after the last post are filled in order",
);

const future = periodsDue({
  startMonth: "2026-12",
  dayOfMonth: 1,
  lastPosted: null,
  today: "2026-10-20",
});
assert(future.length === 0, "a future start month posts nothing yet");

const spannedWaiting = periodsDue({
  startMonth: "2026-10",
  endMonth: "2026-12",
  dayOfMonth: 15,
  lastPosted: null,
  today: "2026-10-01",
});
assert(
  spannedWaiting.length === 0,
  "an end month still waits for each month's due day before posting",
);

const spannedDue = periodsDue({
  startMonth: "2026-10",
  endMonth: "2026-12",
  dayOfMonth: 15,
  lastPosted: null,
  today: "2026-10-15",
});
assert(
  spannedDue.join(",") === "2026-10",
  "only the month whose due day has arrived is posted",
);

assert(
  monthSpan("2026-07", "2026-10").join(",") === "2026-07,2026-08,2026-09,2026-10",
  "monthSpan returns inclusive range",
);

const stopped = periodsDue({
  startMonth: "2026-01",
  endMonth: "2026-03",
  dayOfMonth: 1,
  lastPosted: null,
  today: "2026-10-20",
});
assert(
  stopped.join(",") === "2026-01,2026-02,2026-03",
  "posting stops at the end month",
);

const resumed = periodsDue({
  startMonth: "2026-01",
  endMonth: "2026-03",
  dayOfMonth: 1,
  lastPosted: "2026-01",
  today: "2026-10-20",
});
assert(resumed.join(",") === "2026-02,2026-03", "posted months are not repeated");

assert(
  periodsDue({
    startMonth: "2026-06",
    endMonth: "2026-05",
    dayOfMonth: 1,
    lastPosted: null,
    today: "2026-10-01",
  }).length === 0,
  "an end month before the start posts nothing",
);

const longSpan = periodsDue({
  startMonth: "2024-01",
  endMonth: "2026-12",
  dayOfMonth: 1,
  lastPosted: null,
  today: "2026-10-01",
});
assert(longSpan.length === 24, "a long span posts at most 24 months at once");

const aligned = periodsDue({
  startMonth: "2020-01",
  endMonth: "2026-09",
  dayOfMonth: 1,
  lastPosted: null,
  today: "2026-10-01",
  cap: Number.POSITIVE_INFINITY,
});
assert(aligned.length === 81, "aligning an old rule walks every posted month");

const idA = recurringTransactionId("rule-1", "2026-10");
const idB = recurringTransactionId("rule-1", "2026-10");
const idC = recurringTransactionId("rule-1", "2026-11");
assert(idA === idB, "the same rule and month always use the same id");
assert(idA !== idC, "another month is a different row");
assert(
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(idA),
  "id is a uuid",
);

const upcoming = nextUpcomingCharge({
  startMonth: "2026-01",
  dayOfMonth: 15,
  lastPosted: "2026-09",
  today: "2026-10-09",
});
assert(upcoming?.date === "2026-10-15", "next charge is this month's due day");
assert(upcoming?.daysUntil === 6, "days until the 15th from the 9th");
assert(upcomingChargeLabel(6) === "還有 6 天", "upcoming label");
assert(upcomingChargeLabel(0) === "今天", "due today");

const afterPost = nextUpcomingCharge({
  startMonth: "2026-01",
  dayOfMonth: 15,
  lastPosted: "2026-10",
  today: "2026-10-16",
});
assert(afterPost?.date === "2026-11-15", "after posting, look at next month");

assert(
  recurringExpenseRowsMissing({
    amount: 10500,
    heldAmount: 1000,
    mainRowExists: false,
    holdRowExists: true,
  }),
  "repair a missing rent expense while preserving the existing hold row",
);
assert(
  !recurringExpenseRowsMissing({
    amount: 10500,
    heldAmount: 1000,
    mainRowExists: true,
    holdRowExists: true,
  }),
  "do not duplicate complete recurring expense rows",
);
assert(
  !recurringExpenseRowsMissing({
    amount: 10500,
    heldAmount: null,
    mainRowExists: true,
    holdRowExists: false,
  }),
  "do not require a hold row when the rule has no held amount",
);
assert(
  recurringRowExists({
    exists: true,
    deleted: true,
    restoreDeleted: false,
  }),
  "automatic posting respects a user-deleted recurring row",
);
assert(
  !recurringRowExists({
    exists: true,
    deleted: true,
    restoreDeleted: true,
  }),
  "manual posting can restore a deleted recurring row",
);
assert(
  recurringRowExists({
    exists: true,
    deleted: false,
    restoreDeleted: true,
  }),
  "manual posting does not treat an active recurring row as missing",
);

const ended = nextUpcomingCharge({
  startMonth: "2026-01",
  endMonth: "2026-09",
  dayOfMonth: 1,
  lastPosted: "2026-09",
  today: "2026-10-09",
});
assert(ended === null, "a finished rule has no next charge");

console.log("recurring tests ok");
