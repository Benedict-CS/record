import { roundMoney } from "@/lib/calculator";
import { heldMarketValue } from "@/lib/stock-trade-draft";
import {
  openContributions,
  pendingStockCashNet,
  summarizeStockPortfolio,
  withQuotePrices,
} from "@/lib/stocks";
import type { Holding, StockTrade } from "@/lib/types";

/** What one ledger owns, in its own currency. The total is always made of these four. */
export interface AssetParts {
  /** 活存、定存 and every other holding that is not a stock. */
  cash: number;
  /** 股票現值 after selling costs, as the 存款 page shows it, plus `unfilled`. */
  stock: number;
  /** 待交割: money still to leave the bank for shares already counted (negative = still to arrive). */
  pending: number;
  /** Every dollar owed on credit cards, billed or not. */
  card: number;
}

export function assetTotal(parts: AssetParts): number {
  return roundMoney(parts.cash + parts.stock - parts.pending - parts.card);
}

/** Used by the page for today and by the server at month end, so both always agree. */
export function assetParts(input: {
  holdings: readonly Holding[];
  trades: readonly StockTrade[];
  /** 定期定額 rows paid into stocks. */
  contributions: Parameters<typeof openContributions>[2];
  /** Latest prices by ticker; a stock without one keeps its stored price. */
  quotes: ReadonlyMap<string, { close: number }>;
  /** USD/TWD the stored amounts were written at, and the one to value at now. */
  storedRate: number;
  rate: number;
  cardDebt: number;
}): AssetParts & {
  /** Part of `stock`: 定期定額 already deducted whose shares are not filled in yet. */
  unfilled: number;
} {
  const live = input.holdings.filter((holding) => !holding.deleted_at);
  const stocks = live.filter((holding) => holding.kind === "stock");
  const stored = summarizeStockPortfolio(stocks, input.trades, input.storedRate);
  const now = summarizeStockPortfolio(withQuotePrices(stocks, input.quotes), input.trades, input.rate);
  // Taken from the stored price: against a new, lower price the stored amount
  // would look like extra money and hide the drop. Never more than was paid in.
  const unfilled = roundMoney(
    stored.positions.reduce(
      (sum, position) =>
        sum + Math.min(
          position.unpricedContribution,
          openContributions(position.holding.id, input.trades, input.contributions),
        ),
      0,
    ),
  );
  const held = now.positions.reduce((sum, position) => sum + heldMarketValue(position), 0);
  return {
    cash: roundMoney(
      live.filter((holding) => holding.kind !== "stock").reduce((sum, holding) => sum + holding.amount, 0),
    ),
    stock: roundMoney(held + unfilled),
    pending: pendingStockCashNet(now),
    card: input.cardDebt,
    unfilled,
  };
}
