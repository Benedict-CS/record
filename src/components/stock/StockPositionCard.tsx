"use client";

import { softBlue, softGreen, softRose } from "@/components/stock/styles";
import { MINUS, formatMoney, formatMonthDay, signedMoney } from "@/lib/format";
import { latestTwCloseDate, latestUsCloseDate } from "@/lib/quotes/market-close";
import type { TwQuote } from "@/lib/quotes/twse";
import { formatUsdAmount, hasMarketPrice, heldMarketValue, pnlTone } from "@/lib/stock-trade-draft";
import { formatShares, formatStockPrice, type StockPosition } from "@/lib/stocks";
import type { Holding, StockTradeAction } from "@/lib/types";

/** One stock: shares, average price, cost, latest price with P&L, and 買進／賣出／股利. */
export function StockPositionCard({
  position,
  quote,
  currency,
  onEditHolding,
  onTrade,
}: {
  position: StockPosition;
  quote: TwQuote | undefined;
  currency: string;
  onEditHolding?: (holding: Holding) => void;
  onTrade: (holding: Holding, action: StockTradeAction) => void;
}) {
  const holding = position.holding;
  const isUs = holding.market === "US";
  return (
    <li className="flex flex-col rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => onEditHolding?.(holding)}
          disabled={!onEditHolding}
          aria-label={`編輯 ${holding.name}`}
          className="min-w-0 flex-1 rounded-lg text-left transition hover:opacity-80 disabled:hover:opacity-100"
        >
          <span className="flex min-w-0 items-center gap-1 text-sm font-semibold text-[var(--ink)]">
            <span className="truncate">
              {holding.ticker || holding.name}
              {holding.ticker && holding.ticker !== holding.name ? (
                <span className="text-xs font-normal text-[var(--muted)]"> {holding.name.replace(holding.ticker, "").trim()}</span>
              ) : null}
            </span>
            {onEditHolding ? (
              <svg aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 6 6 6-6 6" />
              </svg>
            ) : null}
          </span>
          <span className="mt-1 block text-xs tabular-nums text-[var(--muted)]">
            {formatShares(position.shares)}
            {position.shares > 0 && position.avgCost > 0
              ? ` · 均價 ${isUs ? `${formatStockPrice(position.avgCost, "USD")} USD` : formatStockPrice(position.avgTradePrice || position.avgCost, currency)}`
              : ""}
          </span>
          {Math.abs(position.realizedCapitalPnl) >= 0.5 ? (
            // Sells only, FIFO like the broker.
            <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
              已實現{" "}
              <span className={pnlTone(position.realizedCapitalPnl)}>{signedMoney(position.realizedCapitalPnl, currency)}</span>
            </span>
          ) : null}
          {position.dividendsTotal > 0 ? (
            <span className="mt-0.5 block text-xs tabular-nums text-[var(--muted)]">
              已領股利{" "}
              <span className="font-semibold text-[#15803D]">{signedMoney(position.dividendsTotal, currency)}</span>
            </span>
          ) : null}
        </button>
        <div className="shrink-0 text-right">
          <p className="text-[11px] text-[var(--muted)]">投入成本</p>
          <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(position.costBasis, currency)}</p>
        </div>
      </div>
      {position.shares > 0 ? <PriceLine position={position} quote={quote} currency={currency} /> : null}
      <div className="mt-auto grid grid-cols-3 gap-1.5 pt-2.5">
        <button type="button" className={softBlue} onClick={() => onTrade(holding, "buy")}>買進</button>
        <button type="button" className={softRose} onClick={() => onTrade(holding, "sell")}>賣出</button>
        <button type="button" className={softGreen} onClick={() => onTrade(holding, "dividend")}>股利</button>
      </div>
    </li>
  );
}

function PriceLine({ position, quote, currency }: { position: StockPosition; quote: TwQuote | undefined; currency: string }) {
  const isUs = position.holding.market === "US";
  if (!hasMarketPrice(position, Boolean(quote))) {
    return (
      <p className="mt-2 rounded-xl bg-[var(--paper)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
        還沒有報價，連上網路後會自動更新現值。
      </p>
    );
  }
  const stale = quote && !quote.live && quote.date < (isUs ? latestUsCloseDate() : latestTwCloseDate());
  return (
    <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-xl bg-[var(--paper)] px-2.5 py-1.5 text-[11px] tabular-nums">
      <span className="text-[var(--muted)]">
        {quote ? (
          <>
            {quote.live ? `盤中 ${quote.time ?? ""}${isUs ? "（美東）" : ""}` : `${formatMonthDay(quote.date)} 收盤`}{" "}
            <span className="font-semibold text-[var(--ink)]">{quote.close.toFixed(2)}</span>{" "}
            <span className={pnlTone(quote.change)}>
              {quote.change > 0 ? "▲" : quote.change < 0 ? "▼" : ""}{Math.abs(quote.change).toFixed(2)}（{quote.changePct < 0 ? MINUS : quote.changePct > 0 ? "+" : ""}{Math.abs(quote.changePct).toFixed(2)}%）
            </span>
            {stale ? <span className="text-[#B45309]"> 待更新</span> : null}
          </>
        ) : (
          <>
            上次股價 <span className="font-semibold text-[var(--ink)]">{position.currentPrice.toFixed(2)}</span>
            <span className="text-[#B45309]"> 待更新</span>
          </>
        )}
      </span>
      <span className="text-[var(--muted)]">
        現值 {isUs ? `${formatUsdAmount(position.shares * position.currentPrice)} ≈ ` : ""}
        <span className="font-semibold text-[var(--ink)]">{formatMoney(heldMarketValue(position), currency)}</span>{" "}
        <span className={`font-semibold ${pnlTone(position.netUnrealizedPnl)}`}>
          {signedMoney(position.netUnrealizedPnl, currency)}
        </span>
      </span>
    </div>
  );
}
