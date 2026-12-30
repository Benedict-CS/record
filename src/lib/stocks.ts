import { roundMoney } from "./calculator";
import { TAIWAN_HOLIDAYS } from "./taiwan-business-day";
import type { Holding, StockMarket, StockTrade, StockTradeAction, Transaction } from "./types";

export const TAIWAN_ONE_DOLLAR_FEE_LIMIT = 5012;

/** Clamp dates for short months and move a weekend buy date to the next Monday. */
export function adjustedStockScheduleDate(year: number, month: number, day: number): string {
  const lastDay = new Date(year, month, 0).getDate();
  const date = new Date(year, month - 1, Math.min(day, lastDay));
  while (date.getDay() === 0 || date.getDay() === 6) date.setDate(date.getDate() + 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * Add N trading/business days (skipping Saturday/Sunday) to an ISO date string.
 * Taiwan equities settle on T+2 business days (e.g. Tue 12/08 -> Thu 12/10).
 */
export function addBusinessDays(isoDate: string, days: number): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return isoDate;
  }
  const [y, m, d] = parts;
  const cursor = new Date(Date.UTC(y, m - 1, d));
  let remaining = Math.max(0, Math.floor(days));
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const weekday = cursor.getUTCDay();
    // Settlement follows bank business days: skip weekends and Taiwan holidays.
    if (weekday !== 0 && weekday !== 6 && !TAIWAN_HOLIDAYS.has(cursor.toISOString().slice(0, 10))) {
      remaining -= 1;
    }
  }
  const yy = cursor.getUTCFullYear();
  const mm = String(cursor.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(cursor.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function defaultSettlementDate(tradeDate: string): string {
  return addBusinessDays(tradeDate, 2);
}

/** Taiwan ETFs typically start with "00" (e.g. 0050, 0056, 00878, 006208). */
export function isEtfTicker(tickerOrName: string): boolean {
  const trimmed = tickerOrName.trim();
  return /^00\d{2,4}[A-Za-z]?/.test(trimmed);
}

/**
 * Tax on a sale: 0.3% for a stock, 0.1% for an ETF. Bond ETFs are free until the
 * end of 2036 (code ending in B; actively managed ones, D, from 2027), but not
 * leveraged and inverse ones (L, R).
 */
export function taiwanSellTaxRate(tickerOrName: string): number {
  if (/^00\d{2,4}[BD](?![A-Za-z])/i.test(tickerOrName.trim())) return 0;
  return isEtfTicker(tickerOrName) ? 0.001 : 0.003;
}

/** Common US-listed ETFs. 國泰 charges an ETF sale a flat fee, a stock sale a percentage. */
const US_ETF_TICKERS = new Set((
  "VOO IVV SPY SPYM VTI VT QQQ QQQM VEA VWO VXUS VEU VUG VTV VYM VIG VB VO VGT VNQ " +
  "SCHD SCHG SCHB SCHX SCHF DIA IWM IJH IJR IEFA IEMG EFA EEM ACWI EWT SOXX SMH XLK " +
  "XLF XLE XLV RSP QUAL MTUM USMV AVUV DGRO HDV JEPI JEPQ ARKK BND AGG TLT IEF SHY " +
  "SGOV BIL LQD HYG VCIT GLD IAU SLV"
).split(" "));

/** Not listed and no "ETF" in its name (Netflix is not one) = treated as a stock. */
export function isUsEtf(holding: { ticker?: string | null; name: string }): boolean {
  const ticker = (holding.ticker || holding.name).trim().toUpperCase();
  return US_ETF_TICKERS.has(ticker) || /(^|[^A-Za-z])ETF([^A-Za-z]|$)/.test(holding.name);
}

/**
 * 國泰複委託 online sell fee in USD (rates offered until 2027/12/31): US$3 per
 * ETF sale, 0.08% without a minimum for a stock. The SEC fee (0.00206%, about
 * one cent per US$600) is left out.
 * https://www.cathaysec.com.tw/cathaysec/Products/TradeFee/USS.aspx
 */
export function estimateUsSellFee(grossUsd: number, isEtf: boolean): number {
  if (isEtf) return 3;
  return Number.isFinite(grossUsd) && grossUsd > 0 ? roundMoney(grossUsd * 0.0008) : 0;
}

export function roundShares(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100000) / 100000;
}

export function roundPrice(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000000) / 1000000;
}

/** Equity quotes are entered and shown to cents; USD/TWD exchange rates keep their own precision. */
export function roundStockPrice(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundNative(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000000) / 1000000;
}

/** Keep the per-share precision visible even when the book uses whole-dollar currency formatting. */
export function formatStockPrice(value: number, currency = "TWD"): string {
  const code = currency === "MYR" ? "MYR" : currency === "TWD" ? "TWD" : currency;
  const amount = new Intl.NumberFormat(code === "MYR" ? "ms-MY" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return `${code === "MYR" ? "RM " : "$"}${amount}`;
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(value);
}

/**
 * Estimate Taiwan stock broker commission.
 * Apply Taiwan's listed-stock statutory rate with an optional brokerage discount.
 * The order's actual fee may vary by broker and promotion, so callers should
 * label this as an estimate and let the user replace it with the contract amount.
 */
export function estimateTaiwanStockFee(
  grossAmount: number,
  options: { discount?: number; minFee?: number } = {},
): number {
  if (!Number.isFinite(grossAmount) || grossAmount <= 0) return 0;
  const discount = options.discount ?? 1;
  const minFee = options.minFee ?? 0;
  const raw = Math.floor(grossAmount * 0.001425 * discount);
  return Math.max(minFee, raw);
}

/**
 * Broker fee discount used for the "if sold today" estimate. Matches 國泰's
 * 庫存 figures (12/16: 0050 18,597 → fee 3; 0056 4,417 → fee 1).
 */
export const TW_SELL_FEE_DISCOUNT = 0.1;

/**
 * 國泰-style value of a Taiwan holding after the estimated selling cost
 * (transaction tax + discounted fee, min 1), rounded down like the broker.
 */
export function netTaiwanValue(grossValue: number, taxRate: number): number {
  if (!Number.isFinite(grossValue) || grossValue <= 0) return 0;
  const tax = estimateTaiwanStockTax(grossValue, taxRate);
  const fee = Math.max(1, Math.round(grossValue * 0.001425 * TW_SELL_FEE_DISCOUNT));
  return Math.max(0, Math.floor(grossValue - tax - fee));
}

/** Estimate Taiwan Securities Transaction Tax on sell orders (see taiwanSellTaxRate). */
export function estimateTaiwanStockTax(
  grossAmount: number,
  taxRate: number,
): number {
  if (!Number.isFinite(grossAmount) || grossAmount <= 0) return 0;
  return Math.floor(grossAmount * taxRate);
}

/** Taiwan trade principal is recorded in whole TWD; drop fractional dollars before fees/tax. */
export function taiwanStockGrossAmount(shares: number, price: number): number {
  const gross = Math.max(0, shares) * Math.max(0, price);
  return Math.floor(gross + Number.EPSILON * Math.max(1, gross));
}

export function computeTradeTotal(input: {
  action: StockTradeAction;
  shares: number;
  price: number;
  fee: number;
  tax: number;
  dividendAmount?: number;
}): number {
  if (input.action === "dividend") {
    return roundMoney(Math.max(0, input.dividendAmount ?? input.price));
  }
  const gross = taiwanStockGrossAmount(input.shares, input.price);
  const fee = roundMoney(Math.max(0, input.fee));
  const tax = roundMoney(Math.max(0, input.tax));
  if (input.action === "buy") {
    return roundMoney(gross + fee);
  }
  return roundMoney(Math.max(0, gross - fee - tax));
}

export interface StockPosition {
  holding: Holding;
  shares: number;
  costBasis: number;
  nativeCostBasis: number;
  avgCost: number;
  currentPrice: number;
  fxRate: number;
  marketValue: number;
  unpricedContribution: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  realizedCapitalPnl: number;
  dividendsTotal: number;
  realizedPnl: number;
  totalReturn: number;
  totalReturnPct: number;
  /** Value after estimated selling costs (台股, like the broker's 庫存); = marketValue for US. */
  netMarketValue: number;
  /** netMarketValue − costBasis (unpriced contributions excluded). */
  netUnrealizedPnl: number;
  /**
   * 台股 成交均價 like the broker: Σ floor(shares × price) of the lots still
   * held ÷ shares, fees excluded (0 for US, which keeps avgCost incl. fee).
   */
  avgTradePrice: number;
  totalFees: number;
  totalTaxes: number;
  pendingBuyAmount: number;
  pendingSellAmount: number;
}

/** Same-day order: buys first, so a same-day sell never runs short of shares. */
const ACTION_ORDER: Record<StockTradeAction, number> = { buy: 0, sell: 1, dividend: 2 };

interface CostLot {
  shares: number;
  cost: number;
  native: number;
  /** Per-share price; Taiwan lots are split the broker's way (see consumeFifo). */
  price: number;
  wholeDollar: boolean;
}

/**
 * Remove `sellShares` from the oldest lots first (先進先出, as Taiwan brokers
 * report 庫存成本 and 已實現損益). Returns the TWD and native cost taken out.
 */
function consumeFifo(lots: CostLot[], sellShares: number): { cost: number; native: number } {
  let remaining = sellShares;
  let cost = 0;
  let native = 0;
  while (remaining > 0.000001 && lots.length > 0) {
    const lot = lots[0];
    const take = Math.min(lot.shares, remaining);
    const ratio = lot.shares > 0 ? take / lot.shares : 0;
    // 國泰 splits a Taiwan lot as floor(shares × price) and leaves the lot's
    // fee with the shares still held (e.g. 5 of 55 @90.55 → 452, rest 4,529).
    const lotCost = take >= lot.shares - 0.000001
      ? lot.cost
      : lot.wholeDollar && lot.price > 0
        ? Math.min(lot.cost, Math.floor(take * lot.price + 1e-9))
        : lot.cost * ratio;
    const lotNative = lot.native * ratio;
    cost += lotCost;
    native += lotNative;
    lot.shares = roundShares(lot.shares - take);
    lot.cost -= lotCost;
    lot.native -= lotNative;
    remaining = roundShares(remaining - take);
    if (lot.shares <= 0.000001) lots.shift();
  }
  return { cost, native };
}

/**
 * First sell that would exceed the shares held at that point (same order as
 * recomputeStockPosition), or null. Edits and deletes must not create one:
 * the position math would clamp it and overstate 已實現損益.
 */
export function findOversoldSell(trades: readonly StockTrade[]): StockTrade | null {
  const ordered = trades
    .filter((t) => !t.deleted_at)
    .slice()
    .sort(
      (a, b) =>
        a.trade_date.localeCompare(b.trade_date) ||
        ACTION_ORDER[a.action] - ACTION_ORDER[b.action] ||
        a.updated_at.localeCompare(b.updated_at) ||
        a.id.localeCompare(b.id),
    );
  let shares = 0;
  for (const t of ordered) {
    if (t.action === "buy") shares = roundShares(shares + Math.max(0, t.shares));
    else if (t.action === "sell") {
      if (t.shares > shares + 0.000001) return t;
      shares = roundShares(shares - Math.max(0, t.shares));
    }
  }
  return null;
}

/**
 * Recompute shares, FIFO cost basis, market value, and realized/unrealized P&L
 * from chronological StockTrade rows for a single stock Holding.
 */
export function recomputeStockPosition(
  holding: Holding,
  trades: readonly StockTrade[],
  usdTwdRate = 1,
): StockPosition {
  const ordered = trades
    .filter((t) => !t.deleted_at && t.holding_id === holding.id)
    .slice()
    .sort(
      (a, b) =>
        a.trade_date.localeCompare(b.trade_date) ||
        ACTION_ORDER[a.action] - ACTION_ORDER[b.action] ||
        a.updated_at.localeCompare(b.updated_at) ||
        a.id.localeCompare(b.id),
    );

  const lots: CostLot[] = [];
  let shares = 0;
  let costBasis = 0;
  let nativeCostBasis = 0;
  let realizedCapitalPnl = 0;
  let dividendsTotal = 0;
  let totalFees = 0;
  let totalTaxes = 0;
  let pendingBuyAmount = 0;
  let pendingSellAmount = 0;

  for (const t of ordered) {
    const fee = Number.isFinite(t.fee_twd ?? t.fee) ? Math.max(0, t.fee_twd ?? t.fee) : 0;
    const tax = Number.isFinite(t.tax_twd ?? t.tax) ? Math.max(0, t.tax_twd ?? t.tax) : 0;
    totalFees = roundMoney(totalFees + fee);
    totalTaxes = roundMoney(totalTaxes + tax);

    if (t.action === "buy") {
      const lotShares = Math.max(0, t.shares);
      const lotCost = Math.max(0, t.total_amount);
      const lotNative =
        Math.max(0, t.native_amount ?? t.shares * t.price) + Math.max(0, t.native_fee ?? t.fee);
      if (lotShares > 0) {
        lots.push({
          shares: lotShares,
          cost: lotCost,
          native: lotNative,
          price: Math.max(0, t.price),
          wholeDollar: holding.market !== "US",
        });
      }
      shares = roundShares(shares + lotShares);
      costBasis = roundMoney(costBasis + lotCost);
      nativeCostBasis = roundNative(nativeCostBasis + lotNative);
      if (t.settlement_status === "pending") {
        pendingBuyAmount = roundMoney(pendingBuyAmount + t.total_amount);
      }
    } else if (t.action === "sell") {
      const sellShares = Math.min(shares, Math.max(0, t.shares));
      const sold = consumeFifo(lots, sellShares);
      const soldCost = roundMoney(sold.cost);
      realizedCapitalPnl = roundMoney(
        realizedCapitalPnl + (t.total_amount - soldCost),
      );
      shares = roundShares(Math.max(0, shares - sellShares));
      costBasis = shares <= 0 ? 0 : roundMoney(Math.max(0, costBasis - soldCost));
      nativeCostBasis = shares <= 0 ? 0 : roundNative(Math.max(0, nativeCostBasis - sold.native));
      if (t.settlement_status === "pending") {
        pendingSellAmount = roundMoney(pendingSellAmount + t.total_amount);
      }
    } else if (t.action === "dividend") {
      dividendsTotal = roundMoney(dividendsTotal + Math.max(0, t.total_amount));
    }
  }

  // Fallback when a stock holding was entered manually without individual trades yet.
  const hasTrades = ordered.length > 0;
  if (!hasTrades) {
    shares = roundShares(Math.max(0, holding.shares ?? 0));
    costBasis = roundMoney(
      Math.max(0, holding.cost_basis ?? (shares > 0 ? holding.amount : 0)),
    );
    nativeCostBasis = roundNative(Math.max(0, holding.native_cost_basis ?? costBasis));
    realizedCapitalPnl = roundMoney(holding.realized_pnl ?? 0);
  }

  const market: StockMarket = holding.market === "US" ? "US" : "TW";
  const historicalFx = nativeCostBasis > 0 ? costBasis / nativeCostBasis : 0;
  const fxRate = market === "US"
    ? (usdTwdRate > 0 ? usdTwdRate : historicalFx || 1)
    : 1;
  const avgCost = shares > 0 ? roundPrice(nativeCostBasis / shares) : 0;
  const currentPrice = roundStockPrice(
    holding.market_price != null && holding.market_price > 0
      ? holding.market_price
      : avgCost,
  );
  const tradedMarketValue =
    shares > 0
      ? roundMoney(shares * currentPrice * fxRate)
      : hasTrades
        ? 0
        : roundMoney(holding.amount);
  // Monthly contributions already move into the stock holding before the user
  // fills in the broker's executed shares. Keep that unpriced cash visible
  // until one of those contribution rows is reconciled to an actual trade.
  // The stored amount for US holdings was written at an older exchange rate, so
  // compare against the value at both rates: an FX move is not unpriced cash.
  const tradedAtBuyRate = market === "US" && historicalFx > 0
    ? roundMoney(shares * currentPrice * historicalFx)
    : tradedMarketValue;
  const unpricedContribution = hasTrades
    ? roundMoney(Math.max(0, holding.amount - Math.max(tradedMarketValue, tradedAtBuyRate)))
    : 0;
  const marketValue = roundMoney(tradedMarketValue + unpricedContribution);
  // 國泰 values each buy lot still held on its own (tax + fee, min 1 per lot)
  // and adds them up: 12/17 0050 = 4,492 + 3 × 4,942 = 19,318.
  const taxRate = taiwanSellTaxRate(holding.ticker || holding.name);
  const netTraded = market === "TW" && shares > 0
    ? hasTrades && lots.length > 0
      ? lots.reduce((sum, lot) => sum + netTaiwanValue(lot.shares * currentPrice, taxRate), 0)
      : netTaiwanValue(tradedMarketValue, taxRate)
    : tradedMarketValue;
  const netMarketValue = roundMoney(netTraded + unpricedContribution);
  const netUnrealizedPnl = roundMoney(netTraded - costBasis);
  const heldTradeValue = lots.reduce((sum, lot) => sum + Math.floor(lot.shares * lot.price + 1e-9), 0);
  const avgTradePrice = market === "TW" && shares > 0 && hasTrades
    ? Math.round((heldTradeValue / shares) * 100) / 100
    : 0;
  const unrealizedPnl = roundMoney(tradedMarketValue - costBasis);
  const unrealizedPct = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;
  const realizedPnl = roundMoney(realizedCapitalPnl + dividendsTotal);
  const totalReturn = roundMoney(unrealizedPnl + realizedPnl);
  const totalInvested = ordered
    .filter((t) => t.action === "buy")
    .reduce((sum, t) => sum + t.total_amount, 0);
  const denominator = totalInvested > 0 ? totalInvested : costBasis;
  const totalReturnPct = denominator > 0 ? (totalReturn / denominator) * 100 : 0;

  return {
    holding,
    shares,
    costBasis,
    nativeCostBasis,
    avgCost,
    currentPrice,
    fxRate,
    marketValue,
    unpricedContribution,
    unrealizedPnl,
    unrealizedPct,
    realizedCapitalPnl,
    dividendsTotal,
    realizedPnl,
    totalReturn,
    totalReturnPct,
    netMarketValue,
    netUnrealizedPnl,
    avgTradePrice,
    totalFees,
    totalTaxes,
    pendingBuyAmount,
    pendingSellAmount,
  };
}

/**
 * 定期定額 paid into one stock and not turned into recorded shares yet, counted
 * from the rows. `unpricedContribution` above is only a guess from the stored
 * amount, which can also be too high because another device wrote it with fewer
 * trades or at another exchange rate: never count more than this.
 */
export function openContributions(
  holdingId: string,
  trades: readonly StockTrade[],
  contributions: readonly Pick<Transaction, "id" | "type" | "amount" | "target_holding_id" | "deleted_at">[],
): number {
  const filled = new Map<string, number>();
  for (const trade of trades) {
    if (trade.deleted_at || !trade.source_tx_id) continue;
    filled.set(trade.source_tx_id, (filled.get(trade.source_tx_id) ?? 0) + trade.total_amount);
  }
  return roundMoney(
    contributions
      .filter((row) => !row.deleted_at && row.type === "invest" && row.target_holding_id === holdingId)
      .reduce((sum, row) => sum + Math.max(0, row.amount - (filled.get(row.id) ?? 0)), 0),
  );
}

/**
 * Holdings with each stock's market_price replaced by its latest quote (in
 * memory only), so 現值／損益 follow new prices without writing them.
 */
export function withQuotePrices<T extends Holding>(
  holdings: readonly T[],
  quotes: ReadonlyMap<string, { close: number }>,
): T[] {
  if (quotes.size === 0) return holdings as T[];
  return holdings.map((holding) => {
    if (holding.kind !== "stock" || !holding.ticker) return holding;
    const quote = quotes.get(holding.ticker.toUpperCase());
    return quote && quote.close > 0 && quote.close !== holding.market_price
      ? { ...holding, market_price: quote.close }
      : holding;
  });
}

export interface StockPortfolioSummary {
  positions: StockPosition[];
  totalMarketValue: number;
  /** After estimated selling costs (台股), as the broker shows 總現值. */
  totalNetMarketValue: number;
  netUnrealizedPnl: number;
  netUnrealizedPct: number;
  totalCostBasis: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  realizedPnl: number;
  dividendsTotal: number;
  totalReturn: number;
  pendingBuyTotal: number;
  pendingBuyUnreservedTotal: number;
  pendingSellTotal: number;
  pendingTrades: StockTrade[];
}

export function summarizeStockPortfolio(
  holdings: readonly Holding[],
  trades: readonly StockTrade[],
  usdTwdRate = 1,
): StockPortfolioSummary {
  const stocks = holdings.filter((h) => !h.deleted_at && h.kind === "stock");
  const positions = stocks.map((h) => recomputeStockPosition(h, trades, usdTwdRate));

  const totalMarketValue = roundMoney(
    positions.reduce((sum, p) => sum + p.marketValue, 0),
  );
  const totalCostBasis = roundMoney(
    positions.reduce((sum, p) => sum + p.costBasis, 0),
  );
  const unrealizedPnl = roundMoney(
    positions.reduce((sum, position) => sum + position.unrealizedPnl, 0),
  );
  const unrealizedPct =
    totalCostBasis > 0 ? (unrealizedPnl / totalCostBasis) * 100 : 0;
  const realizedPnl = roundMoney(
    positions.reduce((sum, p) => sum + p.realizedPnl, 0),
  );
  const dividendsTotal = roundMoney(
    positions.reduce((sum, p) => sum + p.dividendsTotal, 0),
  );
  const totalReturn = roundMoney(unrealizedPnl + realizedPnl);
  const totalNetMarketValue = roundMoney(positions.reduce((sum, p) => sum + p.netMarketValue, 0));
  const netUnrealizedPnl = roundMoney(positions.reduce((sum, p) => sum + p.netUnrealizedPnl, 0));
  const netUnrealizedPct = totalCostBasis > 0 ? (netUnrealizedPnl / totalCostBasis) * 100 : 0;

  const stockIds = new Set(stocks.map((s) => s.id));
  const pendingTrades = trades
    .filter(
      (t) =>
        !t.deleted_at &&
        stockIds.has(t.holding_id) &&
        t.settlement_status === "pending" &&
        (t.action === "buy" || t.action === "sell"),
    )
    .slice()
    .sort((a, b) =>
      (a.settlement_date ?? a.trade_date).localeCompare(
        b.settlement_date ?? b.trade_date,
      ),
    );

  // Only bank-funded trades reserve cash. DCA fill-ins (source_tx_id) already
  // moved their cash through the invest transaction, so counting them would
  // reserve the same money twice.
  const reservesBankCash = (t: StockTrade) => Boolean(t.bank_holding_id) && !t.source_tx_id;
  const pendingBuyTotal = roundMoney(
    pendingTrades
      .filter((t) => t.action === "buy" && reservesBankCash(t))
      .reduce((sum, t) => sum + t.total_amount, 0),
  );
  const pendingBuyUnreservedTotal = roundMoney(
    pendingTrades
      .filter((t) => t.action === "buy" && !t.bank_holding_id && !t.source_tx_id)
      .reduce((sum, t) => sum + t.total_amount, 0),
  );
  const pendingSellTotal = roundMoney(
    pendingTrades
      .filter((t) => t.action === "sell" && reservesBankCash(t))
      .reduce((sum, t) => sum + t.total_amount, 0),
  );

  return {
    positions,
    totalMarketValue,
    totalNetMarketValue,
    netUnrealizedPnl,
    netUnrealizedPct,
    totalCostBasis,
    unrealizedPnl,
    unrealizedPct,
    realizedPnl,
    dividendsTotal,
    totalReturn,
    pendingBuyTotal,
    pendingBuyUnreservedTotal,
    pendingSellTotal,
    pendingTrades,
  };
}

/**
 * Cash still owed (positive) or still incoming (negative) for unsettled stock
 * trades, to take off 可用. Buys with no funding bank are reserved too: the
 * money has to come from somewhere. DCA fill-ins (source_tx_id) stay out, since
 * their cash already moved through the invest transaction.
 */
export function pendingStockCashNet(
  summary: Pick<
    StockPortfolioSummary,
    "pendingBuyTotal" | "pendingBuyUnreservedTotal" | "pendingSellTotal"
  >,
): number {
  return roundMoney(
    summary.pendingBuyTotal +
      summary.pendingBuyUnreservedTotal -
      summary.pendingSellTotal,
  );
}

export function formatShares(shares: number): string {
  const rounded = roundShares(shares);
  if (Number.isInteger(rounded)) {
    return `${rounded.toLocaleString("zh-Hant")} 股`;
  }
  return `${rounded.toLocaleString("zh-Hant", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 5,
  })} 股`;
}

/**
 * Pending trades whose settlement date has arrived. Settlement happens at the
 * bank automatically, so the app settles them too. Trades without a funding
 * bank (and not linked to a recurring contribution) still need user input.
 */
export function dueStockSettlements(
  trades: readonly StockTrade[],
  today: string,
  usHoldingIds: ReadonlySet<string> = new Set(),
): StockTrade[] {
  return trades.filter(
    (trade) =>
      !trade.deleted_at &&
      trade.action !== "dividend" &&
      trade.settlement_status === "pending" &&
      (trade.settlement_date ?? trade.trade_date) <= today &&
      Boolean(trade.bank_holding_id || trade.source_tx_id) &&
      // 複委託: the bank only reveals the real TWD amount at settlement, so the
      // user confirms it (確認實扣) instead of settling on an estimate.
      !usHoldingIds.has(trade.holding_id),
  );
}

/**
 * A US trade recorded before the bank deducted TWD: total_amount is only the
 * 圈存／預估 amount until the user confirms the real figure.
 */
export function awaitsTwdConfirmation(
  trade: Pick<StockTrade, "action" | "settlement_status" | "deleted_at">,
  holding: Pick<Holding, "market"> | undefined,
): boolean {
  return (
    !trade.deleted_at &&
    trade.action !== "dividend" &&
    trade.settlement_status === "pending" &&
    holding?.market === "US"
  );
}

export interface StockStatementSummary {
  trades: StockTrade[];
  received: number;
  paid: number;
  net: number;
  fees: number;
  taxes: number;
}

/** Broker-style monthly statement (by trade date): money in/out, fees and transaction tax in TWD. */
export function summarizeStockStatement(
  trades: readonly StockTrade[],
  monthKey: string,
): StockStatementSummary {
  const rows = trades.filter(
    (trade) => !trade.deleted_at && trade.trade_date.startsWith(`${monthKey}-`),
  );
  let received = 0;
  let paid = 0;
  let fees = 0;
  let taxes = 0;
  for (const trade of rows) {
    if (trade.action === "buy") paid += trade.total_amount;
    else received += trade.total_amount;
    if (trade.action !== "dividend") {
      fees += trade.fee_twd ?? trade.fee;
      taxes += trade.tax_twd ?? trade.tax;
    }
  }
  return {
    trades: rows,
    received: roundMoney(received),
    paid: roundMoney(paid),
    net: roundMoney(received - paid),
    fees: roundMoney(fees),
    taxes: roundMoney(taxes),
  };
}

export interface StockPeriodTicker {
  holding: Holding;
  /** Ticker (or holding name when no ticker is set). */
  symbol: string;
  /** Holding name without the leading ticker, e.g. "元大台灣50". */
  label: string;
  market: StockMarket;
  /** Current position, independent of the report period. */
  currentShares: number;
  /** Average cost per share in the quote currency (USD for US stocks). */
  avgCost: number;
  /** Current cost basis in TWD. */
  costBasis: number;
  /** Share of total current cost basis, 0–1. */
  weight: number;
  boughtShares: number;
  soldShares: number;
  dividendAmount: number;
  /** Average price of this period's buys: 台股 Σfloor(shares×price)/shares (fees excluded), US in USD incl. fee. */
  periodAvgBuyPrice: number;
  /** Realized capital gain/loss from this period's sells (FIFO, TWD). */
  periodRealized: number;
  /** Value of the shares held after estimated selling costs (per lot, like the broker), TWD. */
  netHeldValue: number;
}

export interface StockPeriodSummary {
  tickers: StockPeriodTicker[];
  buyAmount: number;
  sellAmount: number;
  dividendAmount: number;
  /** Fees plus transaction tax on buys/sells in the period (TWD). */
  feesAndTaxes: number;
  buyCount: number;
  sellCount: number;
  dividendCount: number;
  /** Money put in minus money taken back out: buys − sales − dividends. */
  netInvested: number;
  totalCostBasis: number;
  tradeCount: number;
  /** Realized capital gain/loss from sells in the period (FIFO, TWD, dividends excluded). */
  realizedPnl: number;
}

/**
 * Report-period stock activity (by trade date, TWD) plus each ticker's current
 * position. `start` is inclusive, `endExclusive` exclusive, and `through`
 * (inclusive) drops trades dated after it, e.g. today. Omitted bounds are open.
 */
export function summarizeStockPeriod(
  holdings: readonly Holding[],
  trades: readonly StockTrade[],
  period: { start?: string; endExclusive?: string; through?: string } = {},
  usdTwdRate = 0,
): StockPeriodSummary {
  const portfolio = summarizeStockPortfolio(holdings, trades, usdTwdRate);
  const inPeriod = trades.filter(
    (trade) =>
      !trade.deleted_at &&
      (!period.start || trade.trade_date >= period.start) &&
      (!period.endExclusive || trade.trade_date < period.endExclusive) &&
      (!period.through || trade.trade_date <= period.through),
  );
  const byHolding = new Map<string, { bought: number; sold: number; dividends: number; buyValue: number }>();
  let buyAmount = 0;
  let sellAmount = 0;
  let dividendAmount = 0;
  let feesAndTaxes = 0;
  let buyCount = 0;
  let sellCount = 0;
  let dividendCount = 0;
  const stockIds = new Set(portfolio.positions.map((p) => p.holding.id));
  for (const trade of inPeriod) {
    if (!stockIds.has(trade.holding_id)) continue;
    const row = byHolding.get(trade.holding_id) ?? { bought: 0, sold: 0, dividends: 0, buyValue: 0 };
    if (trade.action === "dividend") {
      dividendAmount += trade.total_amount;
      dividendCount += 1;
      row.dividends += trade.total_amount;
    } else {
      const fee = trade.fee_twd ?? trade.fee;
      const tax = trade.tax_twd ?? trade.tax;
      feesAndTaxes += (Number.isFinite(fee) ? Math.max(0, fee) : 0) + (Number.isFinite(tax) ? Math.max(0, tax) : 0);
      if (trade.action === "buy") {
        buyAmount += trade.total_amount;
        buyCount += 1;
        row.bought += trade.shares;
        const isUs = portfolio.positions.find((p) => p.holding.id === trade.holding_id)?.holding.market === "US";
        row.buyValue += isUs
          ? Math.max(0, trade.native_amount ?? trade.shares * trade.price) + Math.max(0, trade.native_fee ?? trade.fee)
          : Math.floor(Math.max(0, trade.shares) * Math.max(0, trade.price) + 1e-9);
      } else {
        sellAmount += trade.total_amount;
        sellCount += 1;
        row.sold += trade.shares;
      }
    }
    byHolding.set(trade.holding_id, row);
  }

  // Realized in the period = realized through its end − realized before its start.
  const beforeStart = (t: StockTrade) => !t.deleted_at && Boolean(period.start) && t.trade_date < (period.start as string);
  const throughEnd = (t: StockTrade) =>
    !t.deleted_at &&
    (!period.endExclusive || t.trade_date < period.endExclusive) &&
    (!period.through || t.trade_date <= period.through);
  const periodRealizedOf = (holding: Holding) => {
    const own = trades.filter((t) => t.holding_id === holding.id);
    const end = recomputeStockPosition(holding, own.filter(throughEnd), usdTwdRate).realizedCapitalPnl;
    const start = period.start
      ? recomputeStockPosition(holding, own.filter(beforeStart), usdTwdRate).realizedCapitalPnl
      : 0;
    return roundMoney(end - start);
  };
  let realizedPnl = 0;

  const totalCostBasis = portfolio.totalCostBasis;
  const tickers = portfolio.positions
    .filter((p) => p.shares > 0 || byHolding.has(p.holding.id))
    .map((p): StockPeriodTicker => {
      const symbol = (p.holding.ticker || p.holding.name).trim();
      const stripped = p.holding.ticker
        ? p.holding.name.replace(p.holding.ticker, "").trim()
        : "";
      const activity = byHolding.get(p.holding.id);
      const periodRealized = (activity?.sold ?? 0) > 0 ? periodRealizedOf(p.holding) : 0;
      realizedPnl += periodRealized;
      const bought = activity?.bought ?? 0;
      const periodAvgBuyPrice = bought > 0
        ? Math.round(((activity?.buyValue ?? 0) / bought) * (p.holding.market === "US" ? 1_000_000 : 100)) /
          (p.holding.market === "US" ? 1_000_000 : 100)
        : 0;
      return {
        holding: p.holding,
        symbol,
        label: stripped,
        market: p.holding.market === "US" ? "US" : "TW",
        currentShares: p.shares,
        // 台股 shows the broker's 成交均價 (fees excluded); US keeps cost incl. fee.
        avgCost: p.avgTradePrice > 0 ? p.avgTradePrice : p.avgCost,
        netHeldValue: roundMoney(p.netMarketValue - p.unpricedContribution),
        costBasis: p.costBasis,
        weight: totalCostBasis > 0 ? p.costBasis / totalCostBasis : 0,
        boughtShares: roundShares(activity?.bought ?? 0),
        soldShares: roundShares(activity?.sold ?? 0),
        dividendAmount: roundMoney(activity?.dividends ?? 0),
        periodAvgBuyPrice,
        periodRealized,
      };
    })
    .sort((a, b) => b.costBasis - a.costBasis || a.symbol.localeCompare(b.symbol));

  return {
    tickers,
    buyAmount: roundMoney(buyAmount),
    sellAmount: roundMoney(sellAmount),
    dividendAmount: roundMoney(dividendAmount),
    feesAndTaxes: roundMoney(feesAndTaxes),
    buyCount,
    sellCount,
    dividendCount,
    netInvested: roundMoney(buyAmount - sellAmount - dividendAmount),
    totalCostBasis,
    tradeCount: buyCount + sellCount + dividendCount,
    realizedPnl: roundMoney(realizedPnl),
  };
}
