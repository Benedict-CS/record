import {
  EARLY_POST_CLEANUP_BEFORE,
  emptyTwinHoldings,
  lastEditedBefore,
} from "./legacy-cleanup";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const row = (id: string, amount: number, patch: Record<string, unknown> = {}) => ({
  id,
  book_id: "b1",
  kind: "deposit" as const,
  name: "國泰定存",
  institution: "國泰",
  amount,
  updated_at: "2026-12-01T00:00:00.000Z",
  ...patch,
});
const ids = (rows: { id: string }[]) => rows.map((item) => item.id).join(",");

assert(
  ids(emptyTwinHoldings([row("a", 100000), row("b", 50000)])) === "",
  "two deposits with the same name both hold money and both stay",
);
assert(
  ids(emptyTwinHoldings([row("a", 100000), row("b", 100000)])) === "",
  "equal amounts are still two deposits",
);
assert(ids(emptyTwinHoldings([row("seed", 0), row("real", 100)])) === "seed", "an empty twin goes");
assert(emptyTwinHoldings([row("a", 0), row("b", 0)]).length === 1, "one of two empty twins stays");
assert(ids(emptyTwinHoldings([row("only", 0)])) === "", "a single empty holding stays");
assert(
  ids(emptyTwinHoldings([row("a", 0), row("b", 9, { institution: "玉山" })])) === "",
  "another bank is not a twin",
);

assert(lastEditedBefore({ updated_at: "2026-09-20T10:00:00+00:00" }), "seed-era rows are legacy");
assert(
  !lastEditedBefore({ updated_at: "2026-12-17T10:00:00+00:00" }),
  "a sold-out stock or emptied account from this month is not legacy",
);
assert(!lastEditedBefore({ updated_at: "" }), "an unreadable stamp is left alone");
assert(
  lastEditedBefore({ updated_at: "2026-11-01T00:00:00Z" }, EARLY_POST_CLEANUP_BEFORE) &&
    !lastEditedBefore({ updated_at: "2026-12-20T00:00:00Z" }, EARLY_POST_CLEANUP_BEFORE),
  "a rent row dated ahead by hand today is kept",
);

console.log("legacy cleanup tests passed");
