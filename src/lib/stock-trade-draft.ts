import { roundMoney } from "./calculator";
import { MINUS, formatMoney, type MoneyCurrency } from "./format";
import {
  computeTradeTotal,
  estimateTaiwanStockFee,
  estimateTaiwanStockTax,
  taiwanSellTaxRate,
  estimateUsSellFee,
  isUsEtf,
  roundPrice,
  roundShares,
  roundStockPrice,
  taiwanStockGrossAmount,
  type StockPosition,
} from "./stocks";
import type { Holding, StockTrade, StockTradeAction } from "./types";

/** 台股慣例：漲紅跌綠 (same as the broker app). */
export function pnlTone(value: number): string {
  return value > 0 ? "text-[#DC2626]" : value < 0 ? "text-[#15803D]" : "text-[var(--muted)]";
}

/** "+1.2%" / "−0.8%" / "0.0%". */
export function signedPct(value: number): string {
  return `${value < 0 ? MINUS : value > 0 ? "+" : ""}${Math.abs(value).toFixed(1)}%`;
}

/** US dollar amounts carry "US$" so they never read as TWD next to "$". */
export function formatUsdAmount(value: number): string {
  return `US$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** USD that actually changes hands: buys pay the fee on top, sells receive the rest after fee and tax. */
export function tradeNativeNet(
  trade: Pick<StockTrade, "action" | "shares" | "price" | "fee" | "tax" | "native_amount" | "native_fee" | "native_tax">,
): number {
  const amount = Math.max(0, trade.native_amount ?? trade.shares * trade.price);
  const fee = Math.max(0, trade.native_fee ?? trade.fee);
  const tax = Math.max(0, trade.native_tax ?? trade.tax);
  return roundMoney(trade.action === "buy" ? amount + fee : Math.max(0, amount - fee - tax));
}

/**
 * True when a typed TWD amount implies a USD/TWD rate more than 10% away from
 * the reference: almost always a missing or extra digit.
 */
export function fxLooksWrong(impliedRate: number, referenceRate: number): boolean {
  if (!(impliedRate > 0) || !(referenceRate > 0)) return false;
  return Math.abs(impliedRate / referenceRate - 1) > 0.1;
}

/** Value of the shares held, without DCA cash whose shares are not filled in yet. */
export function heldMarketValue(position: Pick<StockPosition, "netMarketValue" | "unpricedContribution">): number {
  return roundMoney(position.netMarketValue - position.unpricedContribution);
}

/**
 * False while a stock has never had a market price: the stored price is then
 * only its average cost, so value and P&L would say nothing about the market.
 */
export function hasMarketPrice(
  position: Pick<StockPosition, "holding" | "avgCost">,
  hasQuote: boolean,
): boolean {
  if (hasQuote) return true;
  const price = position.holding.market_price ?? 0;
  return price > 0 && Math.abs(price - roundStockPrice(position.avgCost)) >= 0.005;
}

/** "買 $9,632 · 賣 $443 · 股利 $79 · 手續費 $3 · 交易稅 $1" for one stock's month. */
export function statementParts(
  rows: readonly StockTrade[],
  totals: { fees: number; taxes: number },
  currency?: MoneyCurrency,
): string {
  const sum = (action: StockTradeAction) =>
    roundMoney(rows.filter((row) => row.action === action).reduce((total, row) => total + row.total_amount, 0));
  return ([
    ["買", sum("buy")],
    ["賣", sum("sell")],
    ["股利", sum("dividend")],
    ["手續費", totals.fees],
    ["交易稅", totals.taxes],
  ] as const)
    .filter(([, value]) => value > 0)
    .map(([label, value]) => `${label} ${formatMoney(value, currency)}`)
    .join(" · ");
}

export interface TradeDraftInput {
  holding: Pick<Holding, "market" | "ticker" | "name">;
  action: StockTradeAction;
  /** US buys only: order by USD amount, shares are derived. */
  tradeMode: "usd" | "shares";
  shares: string;
  price: string;
  /** Empty = use the estimate. */
  fee: string;
  /** Empty = use the estimate. */
  tax: string;
  usdAmount: string;
  dividendGrossUsd: string;
  actualTwd: string;
  usdTwdRate: number;
}

/** Every number the 買進／賣出／股利 form shows and saves, from its raw inputs. */
export function computeTradeDraft(input: TradeDraftInput) {
  const { holding, action, usdTwdRate } = input;
  const isUs = holding.market === "US";
  // 申購 USD exists for buys only; a sell always uses the shares typed in.
  const byUsdAmount = isUs && action === "buy" && input.tradeMode === "usd";
  const price = Number(input.price || 0);
  const enteredShares = Number(input.shares || 0);
  const feeEstimate = action === "dividend"
    ? 0
    : isUs
      ? action === "buy" ? 0.1 : estimateUsSellFee(enteredShares * price, isUsEtf(holding))
      : estimateTaiwanStockFee(taiwanStockGrossAmount(enteredShares, price), { discount: 0.28, minFee: 1 });
  const taxEstimate = action === "sell" && !isUs
    ? estimateTaiwanStockTax(taiwanStockGrossAmount(enteredShares, price), taiwanSellTaxRate(holding.ticker || holding.name))
    : 0;
  const fee = input.fee === "" ? feeEstimate : Number(input.fee);
  const tax = isUs ? 0 : input.tax === "" ? taxEstimate : Number(input.tax);
  const usdAmount = Number(input.usdAmount || 0);
  const shares = byUsdAmount ? (price > 0 ? roundShares(usdAmount / price) : 0) : enteredShares;
  const nativeGross = action === "dividend"
    ? Number(input.dividendGrossUsd || 0)
    : byUsdAmount
      ? usdAmount
      : isUs
        ? roundMoney(shares * price)
        : roundPrice(shares * price);
  const usWithholding = isUs && action === "dividend" ? roundMoney(nativeGross * 0.3) : 0;
  const usNet = action === "buy"
    ? nativeGross + fee
    : action === "sell"
      ? Math.max(0, nativeGross - fee - tax)
      : Math.max(0, nativeGross - usWithholding);
  const actualTwd = Number(input.actualTwd || 0);
  const fx = isUs && actualTwd > 0 && usNet > 0 ? actualTwd / usNet : usdTwdRate;
  const estimatedTwd = isUs && fx > 0 ? Math.round(usNet * fx) : 0;
  // 國泰複委託台幣交割：圈存 = (申購金額 + 手續費) × 美元參考匯率 × 1.05
  const holdEstimateTwd = isUs && usdTwdRate > 0 ? Math.round(usNet * usdTwdRate * 1.05) : 0;
  const total = isUs
    ? actualTwd || estimatedTwd
    : action === "dividend"
      ? roundPrice(price)
      : computeTradeTotal({ action, shares, price, fee, tax });
  return {
    isUs, byUsdAmount, price, shares, feeEstimate, taxEstimate, fee, tax,
    nativeGross, usWithholding, usNet, actualTwd, fx, estimatedTwd, holdEstimateTwd, total,
  };
}
