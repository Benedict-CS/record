import {
  hasDiscount,
  normalizeDiscountAmount,
  normalizeDiscountSource,
  originalExpenseAmount,
  summarizeDiscounts,
} from "./discount";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

assert(normalizeDiscountSource("  全支付  ") === "全支付", "trims discount source");
assert(normalizeDiscountSource("   ") === null, "blank source becomes null");
assert(normalizeDiscountSource(null) === null, "null source stays null");
assert(
  normalizeDiscountSource("123456789012345678901234567890") ===
    "123456789012345678901234",
  "clamps source length to 24",
);

assert(normalizeDiscountAmount(50) === 50, "keeps positive discount amount");
assert(normalizeDiscountAmount("12.345") === 12.35, "rounds discount amount");
assert(normalizeDiscountAmount(0) === null, "zero discount becomes null");
assert(normalizeDiscountAmount(-10) === null, "negative discount becomes null");
assert(normalizeDiscountAmount("") === null, "empty string becomes null");
assert(normalizeDiscountAmount(NaN) === null, "NaN becomes null");

assert(
  hasDiscount({ type: "expense", discount_amount: 50 }),
  "expense with positive discount hasDiscount",
);
assert(
  !hasDiscount({ type: "income", discount_amount: 50 }),
  "income cannot have discount",
);
assert(
  !hasDiscount({ type: "expense", discount_amount: 0 }),
  "zero discount is not counted",
);
assert(
  !hasDiscount({ type: "expense", discount_amount: null }),
  "null discount is not counted",
);

assert(
  originalExpenseAmount({ type: "expense", amount: 67, discount_amount: 50 }) ===
    117,
  "original amount equals paid + discount",
);
assert(
  originalExpenseAmount({ type: "expense", amount: 67, discount_amount: null }) ===
    67,
  "original amount equals paid when no discount",
);
assert(
  originalExpenseAmount({ type: "income", amount: 100, discount_amount: 50 }) ===
    100,
  "income ignores discount_amount",
);

const summary = summarizeDiscounts([
  {
    type: "expense",
    amount: 67,
    discount_amount: 50,
    discount_source: "全支付",
  },
  {
    type: "expense",
    amount: 120,
    discount_amount: 30,
    discount_source: "國泰小樹點",
  },
  {
    type: "expense",
    amount: 45,
    discount_amount: 20,
    discount_source: "全支付",
  },
  {
    type: "expense",
    amount: 80,
    discount_amount: 10,
    discount_source: null,
  },
  {
    type: "expense",
    amount: 100,
    discount_amount: null,
    discount_source: null,
  },
  {
    type: "income",
    amount: 500,
    discount_amount: 99,
    discount_source: "全支付",
  },
]);

assert(summary.total === 110, "sums all expense discounts");
assert(summary.count === 4, "counts only discounted expenses");
assert(summary.originalTotal === 422, "sums original amounts of discounted rows");
assert(summary.bySource.length === 3, "groups by source with fallback");
assert(
  summary.bySource[0].source === "全支付" &&
    summary.bySource[0].amount === 70 &&
    summary.bySource[0].count === 2,
  "ranks top discount source first",
);
assert(
  summary.bySource[1].source === "國泰小樹點" &&
    summary.bySource[1].amount === 30,
  "includes secondary source",
);
assert(
  summary.bySource[2].source === "其他折抵" &&
    summary.bySource[2].amount === 10,
  "uses fallback label when source is null",
);

console.log("discount tests passed");
