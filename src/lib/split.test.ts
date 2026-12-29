import {
  deductionsOverAmount,
  parseSplits,
  splitPendingTotal,
  splitSelfPay,
  splitSettledTotal,
  splitsOverAmount,
  splitsSummary,
  splitTotal,
} from "./split";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

assert(parseSplits(null) === null, "null stays null");
assert(parseSplits("nope") === null, "junk json is ignored");
assert(parseSplits([{ name: " 阿明 ", amount: 120 }])?.[0].name === "阿明", "trims names");
assert(parseSplits([{ name: "x", amount: 0 }]) === null, "zero shares drop");
assert(
  parseSplits([{ name: "a", amount: 50, settled: true }])?.[0].settled === true,
  "preserves settled status",
);
assert(
  JSON.stringify(parseSplits([
    { name: "a", amount: 100.1 }, { name: "b", amount: 5 }, { name: " a", amount: 50.2 },
    { name: "a", amount: 20, settled: true },
  ])) === JSON.stringify([
    { name: "a", amount: 150.3 }, { name: "b", amount: 5 }, { name: "a", amount: 20, settled: true },
  ]),
  "two open shares of one person become one; what was paid back stays apart",
);
assert(splitTotal(parseSplits([{ name: "a", amount: 40 }, { name: "b", amount: 60 }])) === 100, "sums shares");
assert(
  splitSettledTotal(
    parseSplits([
      { name: "a", amount: 40, settled: true },
      { name: "b", amount: 60, settled: false },
    ]),
  ) === 40,
  "settled total",
);
assert(
  splitPendingTotal(
    parseSplits([
      { name: "a", amount: 40, settled: true },
      { name: "b", amount: 60, settled: false },
    ]),
  ) === 60,
  "pending total",
);
assert(splitSelfPay(300, parseSplits([{ name: "a", amount: 100 }])) === 200, "self keeps the rest");
assert(splitsOverAmount(100, parseSplits([{ name: "a", amount: 120 }])) === true, "over the bill");
assert(
  deductionsOverAmount(1000, 600, parseSplits([{ name: "a", amount: 500 }])) === true,
  "combined reimbursement + split over paid amount",
);
assert(
  deductionsOverAmount(1000, 600, parseSplits([{ name: "a", amount: 400 }])) === false,
  "combined reimbursement + split equal to paid amount is allowed",
);

assert(
  splitsSummary(300, parseSplits([{ name: "阿明", amount: 100 }])) ===
    "分帳待還 $100 (阿明) · 自己 $200",
  "one friend pending summary",
);
assert(
  splitsSummary(300, parseSplits([{ name: "阿明", amount: 100, settled: true }])) ===
    "分帳已全還 · 自己 $200",
  "all settled summary",
);
assert(
  splitsSummary(
    500,
    parseSplits([
      { name: "阿明", amount: 100, settled: true },
      { name: "小華", amount: 150, settled: false },
    ]),
  ) === "待還 $150 (小華) · 已還 $100 · 自己 $250",
  "partial settled summary",
);
assert(
  splitsSummary(12000, parseSplits([{ name: "阿明", amount: 3000 }])) ===
    "分帳待還 $3,000 (阿明) · 自己 $9,000",
  "large amounts have separators like every other amount",
);
assert(
  splitsSummary(100, parseSplits([{ name: "阿明", amount: 23.6 }]), "MYR") ===
    "分帳待還 RM 23.60 (阿明) · 自己 RM 76.40".replaceAll("RM ", "RM\u00a0"),
  "amounts carry the ledger's currency",
);

console.log("split.test.ts ok");
