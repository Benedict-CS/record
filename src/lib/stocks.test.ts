import assert from "node:assert/strict";
import {
  adjustedStockScheduleDate,
  addBusinessDays,
  computeTradeTotal,
  estimateTaiwanStockFee,
  estimateTaiwanStockTax,
  formatStockPrice,
  formatShares,
  isEtfTicker,
  roundShares,
  roundStockPrice,
  recomputeStockPosition,
  summarizeStockPortfolio,
  taiwanStockGrossAmount,
} from "./stocks";
import { groupStockSettlementTrades, listStockSettlementMovements } from "./stock-settlement-movements";
import type { Holding, StockTrade } from "./types";

// 2026-12-08 is Tuesday -> T+2 is Thursday 2026-12-10
assert.equal(addBusinessDays("2026-12-08", 2), "2026-12-10");
// 2026-12-11 is Friday -> T+2 skips Sat/Sun -> Tuesday 2026-12-15
assert.equal(addBusinessDays("2026-12-11", 2), "2026-12-15");

assert.equal(isEtfTicker("0050"), true);
assert.equal(isEtfTicker("0056 元大高股息"), true);
assert.equal(isEtfTicker("2330"), false);
assert.equal(roundShares(50.123456), 50.12346);
assert.equal(formatShares(0.90123), "0.90123 股");
assert.equal(roundStockPrice(46.340001), 46.34);
assert.equal(roundStockPrice(91.2), 91.2);
assert.equal(adjustedStockScheduleDate(2026, 12, 5), "2026-12-07");
assert.equal(adjustedStockScheduleDate(2026, 9, 31), "2026-09-30");
assert.match(formatStockPrice(91.8), /91\.80/);
assert.match(formatStockPrice(46.39), /46\.39/);

assert.equal(estimateTaiwanStockFee(2000, { discount: 0.28, minFee: 1 }), 1);
assert.equal(estimateTaiwanStockFee(100000, { discount: 0.28, minFee: 1 }), 39);
assert.equal(estimateTaiwanStockFee(4590, { discount: 0.28, minFee: 1 }), 1);
assert.equal(estimateTaiwanStockFee(4639, { discount: 0.28, minFee: 1 }), 1);
assert.equal(estimateTaiwanStockFee(5012, { discount: 0.28, minFee: 1 }), 1);
assert.equal(estimateTaiwanStockFee(5013, { discount: 0.28, minFee: 1 }), 2);
assert.equal(estimateTaiwanStockFee(100000), 142);
assert.equal(estimateTaiwanStockTax(100000, true), 100);
assert.equal(estimateTaiwanStockTax(100000, false), 300);

assert.equal(
  computeTradeTotal({ action: "buy", shares: 10, price: 200, fee: 1, tax: 0 }),
  2001,
);
assert.equal(computeTradeTotal({ action: "buy", shares: 50, price: 91.2, fee: 1, tax: 0 }), 4561);
assert.equal(computeTradeTotal({ action: "buy", shares: 100, price: 46.34, fee: 1, tax: 0 }), 4635);
assert.equal(taiwanStockGrossAmount(55, 86.3), 4746);
assert.equal(computeTradeTotal({ action: "buy", shares: 55, price: 86.3, fee: 1, tax: 0 }), 4747);
assert.equal(
  computeTradeTotal({ action: "sell", shares: 10, price: 220, fee: 1, tax: 2 }),
  2197,
);

const stock: Holding = {
  id: "s1",
  user_id: "u1",
  book_id: "b1",
  name: "0050 元大台灣50",
  kind: "stock",
  institution: "國泰證券",
  amount: 0,
  annual_rate: 0,
  compounding: "none",
  start_date: "2026-12-08",
  maturity_date: null,
  note: "",
  color: "#0f7a5f",
  icon: "chart",
  sort_order: 0,
  ticker: "0050",
  shares: 0,
  cost_basis: 0,
  market_price: 210,
  realized_pnl: 0,
  updated_at: "2026-12-08T00:00:00Z",
  deleted_at: null,
  client_id: "c1",
  sync_status: "synced",
};

const trades: StockTrade[] = [
  {
    id: "t1",
    user_id: "u1",
    book_id: "b1",
    holding_id: "s1",
    bank_holding_id: "bank1",
    action: "buy",
    trade_date: "2026-12-08",
    settlement_date: "2026-12-10",
    settlement_status: "pending",
    shares: 10,
    price: 200,
    fee: 1,
    tax: 0,
    total_amount: 2001,
    note: "首次買入",
    updated_at: "2026-12-08T01:00:00Z",
    deleted_at: null,
    client_id: "c1",
    sync_status: "synced",
  },
  {
    id: "t2",
    user_id: "u1",
    book_id: "b1",
    holding_id: "s1",
    bank_holding_id: "bank1",
    action: "dividend",
    trade_date: "2026-12-20",
    settlement_date: "2026-12-20",
    settlement_status: "settled",
    shares: 10,
    price: 5,
    fee: 0,
    tax: 0,
    total_amount: 50,
    note: "現金股利",
    updated_at: "2026-12-20T01:00:00Z",
    deleted_at: null,
    client_id: "c1",
    sync_status: "synced",
  },
];

const pos = recomputeStockPosition(stock, trades);
assert.equal(pos.shares, 10);
assert.equal(pos.costBasis, 2001);
assert.equal(pos.marketValue, 2100);
assert.equal(pos.unrealizedPnl, 99);
assert.equal(pos.dividendsTotal, 50);
assert.equal(pos.totalReturn, 149);
assert.equal(pos.pendingBuyAmount, 2001);

const portfolio = summarizeStockPortfolio([stock], trades);
assert.equal(portfolio.totalMarketValue, 2100);
assert.equal(portfolio.pendingBuyTotal, 2001);
assert.equal(portfolio.pendingBuyUnreservedTotal, 0);
const unreservedPortfolio = summarizeStockPortfolio([stock], [
  { ...trades[0], bank_holding_id: null },
]);
assert.equal(unreservedPortfolio.pendingBuyUnreservedTotal, 2001);
assert.equal(portfolio.pendingTrades.length, 1);

const settlementBank: Holding = { ...stock, id: "bank1", name: "國泰", kind: "savings", ticker: null };
const sameDayBuy: StockTrade = {
  ...trades[0], id: "same-day-buy", trade_date: "2026-12-11", settlement_date: "2026-12-15",
  settlement_status: "pending", shares: 55, price: 86.6, total_amount: 4764,
};
const sameDaySell: StockTrade = {
  ...sameDayBuy, id: "same-day-sell", action: "sell", shares: 55, price: 86.8, total_amount: 4769,
};
const pendingNet = groupStockSettlementTrades([sameDayBuy, sameDaySell], [stock, settlementBank], "pending");
assert.equal(pendingNet.length, 1);
assert.equal(pendingNet[0].amount, 5);
assert.equal(pendingNet[0].direction, "in");
assert.match(pendingNet[0].title, /買賣交割淨額/);
const settledNet = listStockSettlementMovements(
  [{ ...sameDayBuy, settlement_status: "settled" }, { ...sameDaySell, settlement_status: "settled" }],
  [stock, settlementBank],
  "2026-12-15",
);
assert.equal(settledNet.length, 1);
assert.equal(settledNet[0].amount, 5);

const stock56 = {
  ...stock,
  id: "s2",
  name: "0056",
  ticker: "0056",
  shares: 100,
  cost_basis: 4640,
  amount: 4639,
  market_price: 46.39,
};
const trade56 = {
  ...trades[0],
  id: "t3",
  holding_id: "s2",
  shares: 100,
  price: 46.39,
  total_amount: 4640,
};
const separatePositions = summarizeStockPortfolio(
  [stock, stock56],
  [...trades, trade56],
);
assert.equal(separatePositions.positions.length, 2);
assert.deepEqual(
  separatePositions.positions.map((position) => position.shares),
  [10, 100],
);

const usStock: Holding = {
  ...stock,
  id: "us1",
  ticker: "VOO",
  name: "Vanguard S&P 500 ETF",
  market: "US",
  currency: "USD",
  market_price: 668,
};
const usTrade: StockTrade = {
  ...trades[0],
  id: "us-trade-1",
  holding_id: "us1",
  settlement_status: "settled",
  shares: 0.90123,
  price: 665,
  fee: 0.1,
  total_amount: 19800,
  native_amount: 0.90123 * 665,
  native_fee: 0.1,
  fx_rate: 33.02,
  fee_twd: 3.3,
  tax_twd: 0,
};
const usPosition = recomputeStockPosition(usStock, [usTrade], 33.04);
assert.equal(usPosition.shares, 0.90123);
assert.equal(usPosition.currentPrice, 668);
assert.equal(usPosition.fxRate, 33.04);
assert.equal(usPosition.marketValue, Math.round(0.90123 * 668 * 33.04 * 100) / 100);
assert.equal(usPosition.costBasis, 19800);
assert.notEqual(usPosition.unrealizedPnl, usPosition.marketValue - usPosition.nativeCostBasis);

console.log("stocks.test.ts passed");
