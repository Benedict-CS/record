import {
  backupMonthKey,
  describeLastBackup,
  readBackupState,
  shouldRemindBackup,
  type BackupState,
} from "./backup-nudge";
import { throughToday } from "./format";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const october = new Date(2026, 9, 4);
assert(backupMonthKey(october) === "2026-10", "October is 2026-10");
assert(backupMonthKey(new Date(2026, 0, 1)) === "2026-01", "January is zero-padded");

const never: BackupState = { lastAt: null, countAt: null, snoozeUntil: null };
const iso = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();

assert(shouldRemindBackup(null, 50, october) === false, "the server snapshot stays hidden");
assert(shouldRemindBackup(never, null, october) === false, "unknown record count stays hidden");
assert(shouldRemindBackup(never, 3, october) === false, "a nearly empty ledger is not nagged");
assert(shouldRemindBackup(never, 20, october) === true, "never backed up with real data reminds");

const septBackup: BackupState = { lastAt: iso(2026, 9, 1), countAt: 100, snoozeUntil: null };
assert(shouldRemindBackup(septBackup, 110, october) === true, "33 days and new records reminds");
assert(shouldRemindBackup(septBackup, 100, october) === false, "no new records since: the old file is still complete");

const recent: BackupState = { lastAt: iso(2026, 9, 25), countAt: 100, snoozeUntil: null };
assert(shouldRemindBackup(recent, 150, october) === false, "9 days, 50 new: wait for the month");
assert(shouldRemindBackup(recent, 200, october) === true, "9 days, 100 new: burst reminds early");
const veryRecent: BackupState = { lastAt: iso(2026, 10, 1), countAt: 100, snoozeUntil: null };
assert(shouldRemindBackup(veryRecent, 500, october) === false, "never twice within a week");

const snoozed: BackupState = { ...septBackup, snoozeUntil: iso(2026, 10, 10) };
assert(shouldRemindBackup(snoozed, 500, october) === false, "× snoozes the card");
assert(shouldRemindBackup(snoozed, 500, new Date(2026, 9, 11)) === true, "snooze expires");

const legacy = readBackupState((key) => (key === "ledger:backup-done-month" ? "2026-10" : null));
assert(legacy.lastAt === iso(2026, 10, 1), "legacy month key becomes a backup on the 1st");
assert(shouldRemindBackup(legacy, 50, october) === false, "legacy this-month key keeps the card hidden");
assert(shouldRemindBackup(legacy, 50, new Date(2026, 10, 2)) === true, "legacy key reminds next month");
const junk = readBackupState(() => "not a date");
assert(junk.lastAt === null && junk.snoozeUntil === null && junk.countAt === null, "junk storage is ignored");

assert(describeLastBackup(null, october) === null, "never backed up has no label");
assert(describeLastBackup(iso(2026, 10, 4), october) === "今天", "same day is 今天");
assert(describeLastBackup(iso(2026, 10, 3), october) === "昨天", "one day is 昨天");
assert(describeLastBackup(iso(2026, 9, 28), october) === "6 天前", "days ago");
assert(describeLastBackup(iso(2026, 8, 2), october) === "2026/08/02", "older shows the date");

const dated = throughToday(
  [
    { date: "2026-10-05", amount: 1 },
    { date: "2026-11-15", amount: 2 },
    { date: "2026-10-04", amount: 3 },
  ],
  "2026-10-05",
);
assert(
  dated.map((row) => row.date).join(",") === "2026-10-05,2026-10-04",
  "year totals drop dates after today",
);

console.log("backup-nudge.test.ts ok");
