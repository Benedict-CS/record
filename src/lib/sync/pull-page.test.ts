import {
  FULL_PULL_VERSION,
  PULL_PAGE_SIZE,
  PULL_FRESH_MS,
  FULL_PULL_INTERVAL_MS,
  autoWriteNeedsPull,
  fullPullIsDue,
  incrementalSince,
  needsFullCloudPull,
  pullIsFresh,
  takePullPage,
} from "./pull-page";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const seen = new Set<string>();
const full = Array.from({ length: PULL_PAGE_SIZE }, (_, index) => ({
  id: `row-${index}`,
}));
const first = takePullPage(full, seen);
assert(first.rows.length === PULL_PAGE_SIZE && !first.done, "a full page continues");

const repeated = takePullPage(full, seen);
assert(repeated.rows.length === 0 && repeated.done, "a repeated page is dropped");

const seenAgain = new Set<string>();
const tail = [{ id: "last" }];
const last = takePullPage(tail, seenAgain);
assert(last.rows.length === 1 && last.done, "a short page ends the pull");

const empty = takePullPage([], new Set<string>());
assert(empty.rows.length === 0 && empty.done, "an empty page ends the pull");

const caughtUp = {
  since: "2026-10-08T06:00:00.000Z",
  localCount: 800,
  pullVersion: FULL_PULL_VERSION,
};
assert(!needsFullCloudPull(caughtUp), "a current cursor stays incremental");
assert(
  needsFullCloudPull({ ...caughtUp, pullVersion: 1 }),
  "an older pull version downloads everything",
);
assert(
  needsFullCloudPull({ ...caughtUp, pullVersion: undefined }),
  "a cursor from before paged pulls downloads everything",
);

const now = Date.parse("2026-12-16T10:00:00.000Z");
const fresh = {
  last_pulled_at: new Date(now - 5_000).toISOString(),
  pull_version: FULL_PULL_VERSION,
};
assert(pullIsFresh(fresh, now), "a pull five seconds ago is fresh");
assert(
  !pullIsFresh({ ...fresh, last_pulled_at: new Date(now - PULL_FRESH_MS).toISOString() }, now),
  "a pull at the window edge is stale",
);
assert(!pullIsFresh({ ...fresh, pull_version: 1 }, now), "an old pull version is never fresh");
assert(!pullIsFresh(null, now), "no state is not fresh");
assert(
  !pullIsFresh({ ...fresh, last_pulled_at: new Date(now + 60_000).toISOString() }, now),
  "a cursor in the future (clock went back) is stale",
);
assert(
  incrementalSince("2026-12-16T10:00:00.000Z", 60_000) === "2026-12-16T09:59:00.000Z",
  "incremental cursor backs off by the overlap",
);
assert(incrementalSince(null) === null, "no cursor means no incremental window");
assert(incrementalSince("garbage") === null, "a corrupt cursor falls back to no window");

assert(fullPullIsDue(null, now), "never pulled in full means a full pull is due");
assert(fullPullIsDue("garbage", now), "a corrupt stamp means a full pull is due");
assert(
  !fullPullIsDue(new Date(now - 60_000).toISOString(), now),
  "a full pull a minute ago is not due again",
);
assert(
  fullPullIsDue(new Date(now - FULL_PULL_INTERVAL_MS).toISOString(), now),
  "a full pull a day ago is due again",
);
assert(
  fullPullIsDue(new Date(now + 60_000).toISOString(), now),
  "a stamp in the future (clock jumped back) is due",
);
assert(needsFullCloudPull({ ...caughtUp, fullPullDue: true }), "a due daily full pull forces full");

console.log("pull-page tests ok");

{
  const nowMs = Date.parse("2026-12-15T08:00:00.000Z");
  const base = {
    signedIn: true,
    online: true,
    dueKeys: ["rule:rent:2026-12"],
    askedKeys: new Set<string>(),
    state: { last_pulled_at: "2026-12-12T08:00:00.000Z", pull_version: FULL_PULL_VERSION },
    nowMs,
  };
  const fresh = { ...base.state, last_pulled_at: "2026-12-15T07:59:00.000Z" };
  assert(autoWriteNeedsPull(base), "a phone asleep for three days pulls before posting rent");
  assert(autoWriteNeedsPull({ ...base, state: undefined }), "a device that never pulled pulls first");
  assert(!autoWriteNeedsPull({ ...base, state: fresh }), "a pull a minute ago is enough");
  assert(!autoWriteNeedsPull({ ...base, dueKeys: [] }), "nothing due, no request");
  assert(!autoWriteNeedsPull({ ...base, signedIn: false }), "a local ledger has nothing to pull");
  assert(!autoWriteNeedsPull({ ...base, online: false }), "offline posting still works");
  assert(
    !autoWriteNeedsPull({ ...base, askedKeys: new Set(base.dueKeys) }),
    "an item that keeps failing does not pull every minute",
  );
}

console.log("auto write freshness tests passed");
