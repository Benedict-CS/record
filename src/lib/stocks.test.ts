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
  pendingStockCashNet,
  dueStockSettlements,
  awaitsTwdConfirmation,
  findOversoldSell,
  netTaiwanValue,
  taiwanSellTaxRate,
  summarizeStockStatement,
  summarizeStockPeriod,
  taiwanStockGrossAmount,
} from "./stocks";
import { groupStockSettlementTrades, listStockSettlementMovements, movementNote } from "./stock-settlement-movements";
import type { Holding, StockTrade } from "./types";

// 2026-12-08 is Tuesday -> T+2 is Thursday 2026-12-10
assert.equal(addBusinessDays("2026-12-08", 2), "2026-12-10");
// 2026-12-11 is Friday -> T+2 skips Sat/Sun -> Tuesday 2026-12-15
assert.equal(addBusinessDays("2026-12-11", 2), "2026-12-15");
// 2026-12-23 (Wed) -> 12/24, skip 12/25 holiday + weekend -> Monday 2026-12-28
assert.equal(addBusinessDays("2026-12-23", 2), "2026-12-28");
// Lunar New Year 2027: 2027-02-03 (Wed) -> skip 2/4, 2/5, weekend, 2/8-2/10 -> 2/11, 2/12
assert.equal(addBusinessDays("2027-02-03", 2), "2027-02-12");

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
assert.equal(estimateTaiwanStockTax(100000, 0.001), 100);
assert.equal(estimateTaiwanStockTax(100000, 0.003), 300);
for (const [ticker, rate] of [["2330", 0.003], ["0050", 0.001], ["00981A", 0.001], ["00679B", 0], ["00980D", 0], ["00680L", 0.001], ["00981 主動", 0.001]] as const) {
  assert.equal(taiwanSellTaxRate(ticker), rate, ticker);
}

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

// DCA fill-ins (source_tx_id) already moved cash via the invest transaction:
// they must not be reserved again in pendingBuyTotal / pendingSellTotal.
const dcaPortfolio = summarizeStockPortfolio([stock], [
  trades[0],
  { ...trades[0], id: "dca-fill", bank_holding_id: null, source_tx_id: "tx-dca" },
  { ...trades[0], id: "dca-fill-bank", bank_holding_id: "bank1", source_tx_id: "tx-dca-2" },
]);
assert.equal(dcaPortfolio.pendingBuyTotal, 2001);
assert.equal(dcaPortfolio.pendingBuyUnreservedTotal, 0);
const sellOnly = summarizeStockPortfolio([stock], [
  { ...trades[0], settlement_status: "settled" },
  { ...trades[0], id: "sell-bank", action: "sell", shares: 5, total_amount: 1000 },
  { ...trades[0], id: "sell-dca", action: "sell", shares: 1, total_amount: 200, bank_holding_id: null, source_tx_id: "tx-x" },
]);
assert.equal(sellOnly.pendingSellTotal, 1000);
assert.equal(sellOnly.pendingBuyTotal, 0);

// 可用 reserves bank-funded and unfunded pending buys, minus pending sells;
// DCA fill-ins never count.
assert.equal(pendingStockCashNet(portfolio), 2001);
assert.equal(pendingStockCashNet(unreservedPortfolio), 2001);
assert.equal(pendingStockCashNet(dcaPortfolio), 2001);
assert.equal(pendingStockCashNet(sellOnly), -1000);
assert.equal(
  pendingStockCashNet(
    summarizeStockPortfolio([stock], [
      { ...trades[0], id: "bank-buy" },
      { ...trades[0], id: "no-bank-buy", bank_holding_id: null, total_amount: 500 },
      { ...trades[0], id: "dca-buy", bank_holding_id: null, source_tx_id: "tx-dca", total_amount: 700 },
      { ...trades[0], id: "bank-sell", action: "sell", shares: 1, total_amount: 300 },
    ]),
  ),
  2201,
);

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

// Auto-settlement: only pending, non-dividend trades on/after their settlement date with a funding source.
const due = dueStockSettlements(
  [
    sameDayBuy,
    { ...sameDayBuy, id: "future", settlement_date: "2026-12-16" },
    { ...sameDayBuy, id: "no-bank", bank_holding_id: null, source_tx_id: null },
    { ...sameDayBuy, id: "dca", bank_holding_id: null, source_tx_id: "tx1" },
    { ...sameDayBuy, id: "done", settlement_status: "settled" },
    { ...sameDayBuy, id: "gone", deleted_at: "2026-12-12T00:00:00Z" },
  ],
  "2026-12-15",
).map((trade) => trade.id);
assert.deepEqual(due, ["same-day-buy", "dca"]);

// Monthly statement mirrors the broker: 12/11 sell 4,769 in; buys 23,688 out; fees 6; tax 4; net -18,919.
const statement = summarizeStockStatement(
  [
    { ...sameDaySell, total_amount: 4769, fee: 1, tax: 4, fee_twd: 1, tax_twd: 4 },
    { ...sameDayBuy, total_amount: 4764, fee: 1, tax: 0 },
    { ...sameDayBuy, id: "b2", trade_date: "2026-12-08", total_amount: 18924, fee: 4, tax: 0 },
    { ...sameDayBuy, id: "nov", trade_date: "2026-11-30", total_amount: 999, fee: 1, tax: 0 },
  ],
  "2026-12",
);
assert.equal(statement.trades.length, 3);
assert.equal(statement.received, 4769);
assert.equal(statement.paid, 23688);
assert.equal(statement.net, -18919);
assert.equal(statement.fees, 6);
assert.equal(statement.taxes, 4);

// Report period summary: December buys/sells/dividend by trade date, current positions and cost weights.
{
  const tw: Holding = { ...stock, id: "p50", name: "0050 元大台灣50", ticker: "0050" };
  const tw56: Holding = { ...stock, id: "p56", name: "0056 元大高股息", ticker: "0056" };
  const us: Holding = { ...stock, id: "voo", name: "VOO", ticker: "VOO", market: "US", currency: "USD" };
  const base = { ...trades[0], settlement_status: "settled" as const, fee: 1, tax: 0 };
  const rows: StockTrade[] = [
    { ...base, id: "a", holding_id: "p50", trade_date: "2026-12-08", shares: 160, price: 100, total_amount: 16001 },
    { ...base, id: "b", holding_id: "p50", trade_date: "2026-12-11", shares: 55, price: 86.6, total_amount: 4764 },
    { ...base, id: "c", holding_id: "p50", action: "sell", trade_date: "2026-12-11", shares: 55, price: 86.8, total_amount: 4769, tax: 4 },
    { ...base, id: "d", holding_id: "p56", trade_date: "2026-11-20", shares: 100, price: 40, total_amount: 4001 },
    { ...base, id: "e", holding_id: "p56", action: "dividend", trade_date: "2026-12-12", shares: 0, price: 0, fee: 0, total_amount: 100 },
    { ...base, id: "f", holding_id: "voo", trade_date: "2026-12-20", shares: 1, price: 600, total_amount: 19000, fee: 0, native_amount: 600, native_fee: 0, fee_twd: 0 },
    { ...base, id: "g", holding_id: "p50", trade_date: "2027-01-02", shares: 10, price: 90, total_amount: 901, deleted_at: "2027-01-03T00:00:00Z" },
  ];
  const dec = summarizeStockPeriod([tw, tw56, us], rows, { start: "2026-12-01", endExclusive: "2027-01-01", through: "2026-12-15" });
  assert.equal(dec.buyCount, 2);
  assert.equal(dec.sellCount, 1);
  assert.equal(dec.dividendCount, 1);
  assert.equal(dec.buyAmount, 20765);
  assert.equal(dec.sellAmount, 4769);
  assert.equal(dec.dividendAmount, 100);
  assert.equal(dec.feesAndTaxes, 7);
  assert.equal(dec.netInvested, 20765 - 4769 - 100);
  // Current positions use every trade (VOO's 12/20 buy included); weights sum to 1.
  const [first, second, third] = dec.tickers;
  assert.equal(first.symbol, "VOO");
  assert.equal(first.costBasis, 19000);
  assert.equal(first.boughtShares, 0);
  assert.equal(second.symbol, "0050");
  assert.equal(second.label, "元大台灣50");
  assert.equal(second.currentShares, 160);
  assert.equal(second.boughtShares, 215);
  assert.equal(second.soldShares, 55);
  assert.equal(third.symbol, "0056");
  assert.equal(third.dividendAmount, 100);
  assert.ok(Math.abs(dec.tickers.reduce((sum, t) => sum + t.weight, 0) - 1) < 1e-9);
  const none = summarizeStockPeriod([tw], rows, { start: "2026-10-01", endExclusive: "2026-11-01" });
  assert.equal(none.tradeCount, 0);
  assert.equal(none.tickers.length, 1);
}

// FIFO cost matches the broker's 庫存成本 (國泰 12/2026 statement):
// 0050 buys 12/08 50 股 4,561 · 12/09 55 股 4,981 · 12/11 55 股 4,747 + 4,764; 12/11 sell 55 股 +4,769.
// FIFO sells the 12/08 lot + 5 股 of 12/09 → remaining cost 14,040 (+ 0056 4,635 = 18,675).
{
  const base = { ...trades[0], settlement_status: "settled" as const, fee: 0, tax: 0 };
  const fifoTrades: StockTrade[] = [
    { ...base, id: "f1", trade_date: "2026-12-08", shares: 50, price: 91.2, total_amount: 4561 },
    { ...base, id: "f2", trade_date: "2026-12-09", shares: 55, price: 90.5, total_amount: 4981 },
    // Recorded before the buys on the same day: buys still go first.
    { ...base, id: "f5", trade_date: "2026-12-11", action: "sell", shares: 55, price: 86.8, total_amount: 4769, updated_at: "2026-12-11T00:00:00Z" },
    { ...base, id: "f3", trade_date: "2026-12-11", shares: 55, price: 86.3, total_amount: 4747, updated_at: "2026-12-11T01:00:00Z" },
    { ...base, id: "f4", trade_date: "2026-12-11", shares: 55, price: 86.6, total_amount: 4764, updated_at: "2026-12-11T02:00:00Z" },
  ];
  const fifo = recomputeStockPosition({ ...stock, market_price: 84.9 }, fifoTrades);
  assert.equal(fifo.shares, 160);
  assert.equal(fifo.costBasis, 14040); // 國泰: partial lot leaves floor(5 x 90.5)=452, rest 4,529
  assert.equal(Math.round(fifo.realizedCapitalPnl), 4769 - (4561 + 452)); // 已實現 −244
  assert.equal(fifo.costBasis + 4635, 18675);
}

// 複委託 trades wait for the real TWD amount: never auto-settled.
{
  const usPending: StockTrade = { ...sameDayBuy, id: "voo", holding_id: "us1" };
  const dueIds = dueStockSettlements([sameDayBuy, usPending], "2026-12-15", new Set(["us1"])).map((t) => t.id);
  assert.deepEqual(dueIds, ["same-day-buy"]);
  assert.equal(awaitsTwdConfirmation(usPending, usStock), true);
  assert.equal(awaitsTwdConfirmation({ ...usPending, settlement_status: "settled" }, usStock), false);
  assert.equal(awaitsTwdConfirmation(sameDayBuy, stock), false);
}
// Edits/deletes must not leave a sell larger than the shares held then.
{
  const base = { ...trades[0], settlement_status: "settled" as const };
  const buy: StockTrade = { ...base, id: "ob-buy", trade_date: "2026-12-01", shares: 10, total_amount: 1000 };
  const sell: StockTrade = { ...base, id: "ob-sell", action: "sell", trade_date: "2026-12-05", shares: 10, total_amount: 1500 };
  assert.equal(findOversoldSell([buy, sell]), null);
  assert.equal(findOversoldSell([sell])?.id, "ob-sell"); // buy deleted
  assert.equal(findOversoldSell([{ ...buy, shares: 5 }, sell])?.id, "ob-sell"); // buy shrunk
  assert.equal(findOversoldSell([{ ...buy, trade_date: "2026-12-06" }, sell])?.id, "ob-sell"); // buy moved after sell
}
// 國泰 庫存 (12/16 close): value after estimated selling costs.
assert.equal(netTaiwanValue(215 * 86.5, 0.001), 18576); // tax 18, fee 3
assert.equal(netTaiwanValue(100 * 44.17, 0.001), 4412); // tax 4, fee 1
{
  const base = { ...trades[0], settlement_status: "settled" as const, fee: 0, tax: 0 };
  const etf = { ...stock, ticker: "0050", name: "元大台灣50", market_price: 86.5 };
  const pos = recomputeStockPosition(etf, [{ ...base, id: "n1", shares: 215, total_amount: 18696 }]);
  assert.equal(pos.netMarketValue, 18576);
  assert.equal(pos.netUnrealizedPnl, -120);
  assert.equal(pos.marketValue, 18597.5); // gross kept for net worth
}
// 國泰 成交均價 (fees excluded): 0050 lots still held after the 12/11 sell.
{
  const base = { ...trades[0], settlement_status: "settled" as const, fee: 1, tax: 0 };
  const lots: StockTrade[] = [
    { ...base, id: "a1", trade_date: "2026-12-08", shares: 50, price: 91.2, total_amount: 4561 },
    { ...base, id: "a2", trade_date: "2026-12-09", shares: 55, price: 90.55, total_amount: 4981 },
    { ...base, id: "a3", trade_date: "2026-12-11", shares: 55, price: 86.3, total_amount: 4747 },
    { ...base, id: "a4", trade_date: "2026-12-11", shares: 55, price: 86.6, total_amount: 4764 },
    { ...base, id: "a5", trade_date: "2026-12-11", action: "sell", shares: 55, price: 86.8, total_amount: 4769 },
    { ...base, id: "a6", trade_date: "2026-12-16", shares: 55, price: 84.65, total_amount: 4656 },
  ];
  const p50 = recomputeStockPosition({ ...stock, ticker: "0050", market_price: 86.5 }, lots);
  assert.equal(p50.shares, 215);
  assert.equal(p50.costBasis, 18696);
  assert.equal(p50.avgTradePrice, 86.93);
  assert.equal(p50.realizedCapitalPnl, -244);
  // 國泰 庫存 values each lot separately: 12/16 close 86.5 → 18,576 (−120).
  assert.equal(p50.netMarketValue, 18576);
  assert.equal(p50.netUnrealizedPnl, -120);
  // 12/17 close 89.95 → 4,492 + 3 × 4,942 = 19,318; with 0056 4,526 → 23,844.
  const p50b = recomputeStockPosition({ ...stock, ticker: "0050", market_price: 89.95 }, lots);
  assert.equal(p50b.netMarketValue, 19318);
  assert.equal(p50b.netMarketValue + netTaiwanValue(100 * 45.31, 0.001), 23844);
}
// 年度／期間總結: realized and average buy price for the period.
{
  const base = { ...trades[0], settlement_status: "settled" as const, fee: 1, tax: 0 };
  const etf: Holding = { ...stock, id: "p50", ticker: "0050", market_price: 86.5 };
  const rows: StockTrade[] = [
    { ...base, id: "p1", holding_id: "p50", trade_date: "2026-12-08", shares: 50, price: 91.2, total_amount: 4561 },
    { ...base, id: "p2", holding_id: "p50", trade_date: "2026-12-09", shares: 55, price: 90.55, total_amount: 4981 },
    { ...base, id: "p3", holding_id: "p50", trade_date: "2026-12-11", shares: 55, price: 86.3, total_amount: 4747 },
    { ...base, id: "p4", holding_id: "p50", trade_date: "2026-12-11", shares: 55, price: 86.6, total_amount: 4764 },
    { ...base, id: "p5", holding_id: "p50", trade_date: "2026-12-11", action: "sell", shares: 55, price: 86.8, total_amount: 4769 },
    { ...base, id: "p6", holding_id: "p50", trade_date: "2026-12-16", shares: 55, price: 84.65, total_amount: 4656 },
  ];
  const year = summarizeStockPeriod([etf], rows, { start: "2026-01-01", endExclusive: "2027-01-01" });
  assert.equal(year.realizedPnl, -244);
  const t = year.tickers[0];
  assert.equal(t.periodRealized, -244);
  assert.equal(t.boughtShares, 270);
  assert.equal(t.periodAvgBuyPrice, 87.79); // (4560+4980+4746+4763+4655)=23,704 / 270
  // A later year with no sells: nothing realized in it.
  const next = summarizeStockPeriod([etf], rows, { start: "2027-01-01", endExclusive: "2028-01-01" });
  assert.equal(next.realizedPnl, 0);
}
console.log("stocks FIFO + US confirmation tests passed");

assert.match(movementNote({ trades: [{ action: "dividend" }] as never }), /股利/);
assert.match(movementNote({ trades: [{ action: "buy" }] as never }), /不計入收支/);
