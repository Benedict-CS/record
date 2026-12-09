import assert from "node:assert/strict";
import {
  baseAmountWithoutFee,
  hasFee,
  normalizeFeeAmount,
  summarizeFees,
  totalWithFee,
} from "./fee";

assert.equal(normalizeFeeAmount(null), null);
assert.equal(normalizeFeeAmount(""), null);
assert.equal(normalizeFeeAmount(0), null);
assert.equal(normalizeFeeAmount(-5), null);
assert.equal(normalizeFeeAmount(15), 15);
assert.equal(normalizeFeeAmount("12.345"), 12.35);
assert.equal(totalWithFee(4590, 1), 4591);
assert.equal(totalWithFee(9500, 15), 9515);
assert.equal(totalWithFee(null, 15), null);

assert.equal(hasFee({ type: "expense", fee_amount: 15 }), true);
assert.equal(hasFee({ type: "income", fee_amount: 15 }), false);
assert.equal(hasFee({ type: "expense", fee_amount: 0 }), false);

assert.equal(
  baseAmountWithoutFee({ type: "expense", amount: 9515, fee_amount: 15 }),
  9500,
);
assert.equal(
  baseAmountWithoutFee({ type: "expense", amount: 9500, fee_amount: null }),
  9500,
);

const summary = summarizeFees(
  [
    { type: "expense", amount: 9515, fee_amount: 15 },
    { type: "expense", amount: 9512, fee_amount: 12 },
    { type: "expense", amount: 120, fee_amount: null },
  ],
  [
    { fee: 1, tax: 0 },
    { fee: 20, tax: 15 },
  ],
);
assert.equal(summary.txFeeTotal, 27);
assert.equal(summary.txCount, 2);
assert.equal(summary.stockFeeTotal, 21);
assert.equal(summary.stockTaxTotal, 15);
assert.equal(summary.stockCount, 2);
assert.equal(summary.total, 63);

const usdStockFees = summarizeFees([], [
  { fee: 0.1, tax: 0, fee_twd: 3.3, tax_twd: 0 },
  { fee: 1, tax: 0, fee_twd: 1, tax_twd: 0 },
]);
assert.equal(usdStockFees.stockFeeTotal, 4.3);
assert.equal(usdStockFees.total, 4.3);

console.log("fee.test.ts passed");
