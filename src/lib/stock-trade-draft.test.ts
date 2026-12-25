import assert from "node:assert/strict";
import {
  computeTradeDraft,
  formatUsdAmount,
  fxLooksWrong,
  hasMarketPrice,
  heldMarketValue,
  signedPct,
  statementParts,
  tradeNativeNet,
  type TradeDraftInput,
} from "./stock-trade-draft";
import { isUsEtf } from "./stocks";
import type { Holding, StockTrade } from "./types";

const base: TradeDraftInput = {
  holding: { market: "TW", ticker: "0050", name: "元大台灣50" },
  action: "buy", tradeMode: "usd", shares: "", price: "", fee: "", tax: "",
  usdAmount: "600", dividendGrossUsd: "", actualTwd: "", usdTwdRate: 33,
};
const voo = { market: "US" as const, ticker: "VOO", name: "VOO" };

// 台股買進: floor(gross) + estimated fee (min 1), T+2 handled by the form.
const tw = computeTradeDraft({ ...base, shares: "55", price: "87.9" });
assert.equal(tw.shares, 55);
assert.equal(tw.fee, 1);
assert.equal(tw.total, 4835);
assert.equal(computeTradeDraft({ ...base, shares: "55", price: "87.9", fee: "20" }).total, 4854);
// A fee typed as 0 is respected; only an empty field falls back to the estimate.
assert.equal(computeTradeDraft({ ...base, shares: "55", price: "87.9", fee: "0" }).total, 4834);

// 台股賣出: ETF tax 0.1%.
const twSell = computeTradeDraft({ ...base, action: "sell", shares: "100", price: "90" });
assert.equal(twSell.tax, 9);
assert.equal(twSell.total, 9000 - 3 - 9);

// 美股買進 by USD amount derives shares.
const usBuy = computeTradeDraft({ ...base, holding: voo, price: "644.64" });
assert.equal(usBuy.byUsdAmount, true);
assert.equal(usBuy.shares, 0.93075);
assert.equal(usBuy.usNet, 600.1);
assert.equal(usBuy.holdEstimateTwd, Math.round(600.1 * 33 * 1.05));

// Regression: 美股賣出 used the 600 USD order amount (0.92308 股), not the typed shares.
const usSell = computeTradeDraft({ ...base, holding: voo, action: "sell", shares: "0.2", price: "650", actualTwd: "4191" });
assert.equal(usSell.byUsdAmount, false);
assert.equal(usSell.shares, 0.2);
assert.equal(usSell.nativeGross, 130);
// Regression: the sell fee defaulted to 0, but 國泰 takes US$3 from every ETF sale.
assert.equal(usSell.fee, 3);
assert.equal(usSell.usNet, 127);
assert.equal(usSell.fx, 33);
const usSellInput = { ...base, holding: voo, action: "sell" as const, shares: "0.2", price: "650" };
assert.equal(computeTradeDraft(usSellInput).total, 127 * 33);
assert.equal(computeTradeDraft({ ...usSellInput, fee: "0" }).usNet, 130);
assert.equal(computeTradeDraft({ ...usSellInput, fee: "3.01" }).usNet, 126.99);
// Less than the fee: nothing comes back, never a negative amount.
assert.equal(computeTradeDraft({ ...usSellInput, shares: "0.001" }).usNet, 0);
// A US stock pays 0.08% instead; an empty form shows no fee for it yet.
const apple = { market: "US" as const, ticker: "AAPL", name: "Apple" };
assert.equal(computeTradeDraft({ ...usSellInput, holding: apple, shares: "10", price: "250" }).fee, 2);
assert.equal(computeTradeDraft({ ...usSellInput, holding: apple, shares: "", price: "" }).fee, 0);
assert.equal(isUsEtf({ ticker: "voo", name: "" }), true);
assert.equal(isUsEtf({ ticker: null, name: "SCHD" }), true);
assert.equal(isUsEtf({ ticker: "XYZ", name: "某某500ETF" }), true);
assert.equal(isUsEtf({ ticker: "NFLX", name: "NETFLIX" }), false);

// 美股股利: 30% withheld.
const usDividend = computeTradeDraft({ ...base, holding: voo, action: "dividend", dividendGrossUsd: "10" });
assert.equal(usDividend.usWithholding, 3);
assert.equal(usDividend.total, 231);

const trade = (patch: Partial<StockTrade>) => ({
  action: "buy", shares: 1, price: 100, fee: 0.1, tax: 0, total_amount: 0, ...patch,
}) as StockTrade;
// A sell receives gross − fee (it used to be shown and rated as gross + fee).
assert.equal(tradeNativeNet(trade({ native_amount: 600, native_fee: 0.1 })), 600.1);
assert.equal(tradeNativeNet(trade({ action: "sell", native_amount: 65, native_fee: 0.1 })), 64.9);

assert.equal(fxLooksWrong(33.4, 33), false);
assert.equal(fxLooksWrong(3.3, 33), true);
assert.equal(fxLooksWrong(33, 0), false);

assert.equal(heldMarketValue({ netMarketValue: 12000, unpricedContribution: 5000 }), 7000);

const position = (market_price: number | null, avgCost: number) =>
  ({ holding: { market_price } as Holding, avgCost });
assert.equal(hasMarketPrice(position(null, 90), false), false);
assert.equal(hasMarketPrice(position(90, 90.001), false), false);
assert.equal(hasMarketPrice(position(88.35, 90), false), true);
assert.equal(hasMarketPrice(position(90, 90), true), true);

assert.equal(
  statementParts(
    [trade({ total_amount: 4635 }), trade({ action: "sell", total_amount: 443 }), trade({ action: "dividend", total_amount: 79 })],
    { fees: 2, taxes: 0 },
    "TWD",
  ),
  "買 $4,635 · 賣 $443 · 股利 $79 · 手續費 $2",
);

assert.equal(formatUsdAmount(1234.5), "US$1,234.50");
assert.equal(signedPct(-1.25).startsWith("−"), true);
assert.equal(signedPct(0), "0.0%");

console.log("stock-trade-draft.test.ts passed");
