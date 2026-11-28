import {
  borrowedAmount,
  borrowedPayer,
  isBorrowed,
  isBorrowedPending,
  isBorrowedSettled,
  normalizeBorrowedName,
} from "./borrowed";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

assert(normalizeBorrowedName("  小明  ") === "小明", "trims name");
assert(
  normalizeBorrowedName("Alex Lin") === "Alex Lin",
  "preserves internal spaces",
);
assert(
  normalizeBorrowedName("abcdefghijklmnopqrstuvwxyz") ===
    "abcdefghijklmnopqrst",
  "limits name length",
);

assert(
  isBorrowed({ type: "expense", borrowed_from: "小明" }),
  "expense with borrowed_from is borrowed",
);
assert(
  !isBorrowed({ type: "expense", borrowed_from: "   " }),
  "blank name is not borrowed",
);
assert(
  !isBorrowed({ type: "expense", borrowed_from: null }),
  "null name is not borrowed",
);
assert(
  !isBorrowed({ type: "income", borrowed_from: "小明" }),
  "income cannot be borrowed",
);

assert(
  isBorrowedPending({
    type: "expense",
    borrowed_from: "小明",
    borrowed_settled: false,
  }),
  "unsettled is pending",
);
assert(
  isBorrowedPending({
    type: "expense",
    borrowed_from: "小明",
    borrowed_settled: null,
  }),
  "null settled is pending",
);
assert(
  !isBorrowedPending({
    type: "expense",
    borrowed_from: "小明",
    borrowed_settled: true,
  }),
  "settled is not pending",
);

assert(
  isBorrowedSettled({
    type: "expense",
    borrowed_from: "小明",
    borrowed_settled: true,
  }),
  "settled true is settled",
);
assert(
  !isBorrowedSettled({
    type: "expense",
    borrowed_from: "小明",
    borrowed_settled: false,
  }),
  "settled false is not settled",
);

assert(
  borrowedAmount({ amount: 500, borrowed_amount: 300 }) === 300,
  "uses borrowed_amount when set",
);
assert(
  borrowedAmount({ amount: 500, borrowed_amount: null }) === 500,
  "falls back to amount when borrowed_amount is null",
);
assert(
  borrowedAmount({ amount: 500, borrowed_amount: 0 }) === 500,
  "falls back to amount when borrowed_amount is zero",
);
assert(
  isBorrowed({ type: "expense", borrowed_from: "他人" }),
  "default 他人 payer counts as borrowed",
);
assert(
  borrowedPayer({ borrowed_from: "媽媽" }) === "媽媽",
  "returns payer name",
);
assert(
  borrowedPayer({ borrowed_from: "" }) === "他人",
  "falls back to 他人",
);

console.log("borrowed tests passed");
