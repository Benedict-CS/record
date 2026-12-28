import assert from "node:assert/strict";
import { isBackupLate, latestBackupDate, parseAppDates } from "./status";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const paths = [
  "record/ann-aaaaaaaa/backup-2026-12-28.json",
  "record/ann-aaaaaaaa/backup-2027-01-04.json",
  "record/ann-aaaaaaaa/backup-2027-01-11.json.tmp",
  "record/user-bbbbbbbb/backup-2027-02-01.json",
  "record/aaaaaaaa-cccccccc/backup-2027-02-01.json",
];
assert.equal(latestBackupDate(paths, A), "2027-01-04", "own files only");
assert.equal(latestBackupDate(paths, "dddddddd-1111"), null);
assert.equal(latestBackupDate(paths, ""), null);

assert.deepEqual(parseAppDates({ sleep: "2026-12-28", health: "<b>", extra: 1 }), {
  sleep: "2026-12-28", health: null, workout: null,
});
assert.equal(parseAppDates("x"), null);

assert.equal(isBackupLate("2026-12-28", "2027-01-05"), false, "8 days is still fine");
assert.equal(isBackupLate("2026-12-28", "2027-01-06"), true);

console.log("backup status tests passed");
