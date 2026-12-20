"use client";

import { MINUS, formatMoney, type MoneyCurrency } from "@/lib/format";
import { StockMarketSplit, marketSplitRows } from "@/components/StockMarketSplit";
import type { TwQuote } from "@/lib/quotes/twse";
import { formatShares, formatStockPrice, isEtfTicker, netTaiwanValue, type StockPeriodSummary } from "@/lib/stocks";

/** 台股慣例：漲紅跌綠 (same as the broker app). */
function pnlTone(value: number) {
  return value > 0 ? "text-[#DC2626]" : value < 0 ? "text-[#15803D]" : "text-[var(--muted)]";
}

function signed(value: number, currency?: MoneyCurrency) {
  return `${value > 0 ? "+" : value < 0 ? MINUS : ""}${formatMoney(Math.abs(value), currency)}`;
}

function pct(value: number) {
  return `${value < 0 ? MINUS : value > 0 ? "+" : ""}${Math.abs(value).toFixed(1)}%`;
}

/** Soft, distinct allocation colours from the light palette (no lavender, no neon yellow). */
const ALLOCATION_COLORS = [
  "#0F7A5F", // app green
  "#3B82F6", // soft blue
  "#E07A5F", // terracotta
  "#D97706", // amber
  "#0891B2", // teal
  "#DB2777", // rose
  "#64748B", // slate
];

function shareCount(value: number) {
  return formatShares(value).replace(/\s*股$/, "");
}

export function StockReportCard({
  summary,
  scopeWord,
  currency,
  quotes,
  usdTwdRate = 0,
}: {
  summary: StockPeriodSummary;
  /** 本月 / 本年 / 此期 / 全部 */
  scopeWord: string;
  currency?: MoneyCurrency;
  /** Latest closes by ticker (TWSE for 台股, Finnhub for US). */
  quotes?: ReadonlyMap<string, TwQuote>;
  /** USD/TWD reference rate; US rows are only valued when it is known. */
  usdTwdRate?: number;
}) {
  const { tickers } = summary;
  if (tickers.length === 0 && summary.tradeCount === 0) return null;
  const quoteOf = (row: (typeof tickers)[number]) =>
    row.holding.ticker && row.currentShares > 0 && (row.market !== "US" || usdTwdRate > 0)
      ? quotes?.get(row.holding.ticker.toUpperCase())
      : undefined;
  const valued = tickers
    .map((row) => {
      const quote = quoteOf(row);
      if (!quote) return null;
      const gross = row.currentShares * quote.close * (row.market === "US" ? usdTwdRate : 1);
      // 台股 like the broker's 庫存: after estimated selling fee and tax.
      // 台股: per-lot value after selling costs (same as the 存款 page); the
      // stored price is this close once quotes have been saved.
      const value = row.market === "US"
        ? Math.round(gross)
        : Math.abs((row.holding.market_price ?? 0) - quote.close) < 0.005 && row.netHeldValue > 0
          ? row.netHeldValue
          : netTaiwanValue(gross, isEtfTicker(row.holding.ticker || row.holding.name));
      return { id: row.holding.id, quote, value, pnl: value - row.costBasis, cost: row.costBasis };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const valuedById = new Map(valued.map((item) => [item.id, item]));
  const quoteDate = valued[0]?.quote.date;

  // 台股 / 美股 / 全部 split (shared with the 存款 stock page).
  const marketOf = (row: (typeof tickers)[number]) => (row.market === "US" ? "US" : "TW");
  const twRows = tickers.filter((row) => marketOf(row) === "TW");
  const usRows = tickers.filter((row) => marketOf(row) === "US");
  const splitRows = marketSplitRows(
    tickers
      .filter((row) => row.currentShares > 0 || row.costBasis > 0)
      .map((row) => ({
        market: marketOf(row),
        cost: row.costBasis,
        value: valuedById.get(row.holding.id)?.value ?? null,
      })),
  );
  // List 台股 first, then 美股 (each keeps its weight order).
  const orderedTickers = [...twRows, ...usRows];
  const colorOf = (index: number) => ALLOCATION_COLORS[index % ALLOCATION_COLORS.length];
  const held = tickers.filter((row) => row.costBasis > 0);

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4" aria-label="股票投資">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-[var(--ink)]">股票投資</h2>
        <span className="rounded-md border border-[var(--line)] bg-[var(--paper)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
          {scopeWord}
        </span>
      </div>

      {summary.tradeCount === 0 ? (
        <p className="mt-2 text-xs text-[var(--muted)]">{scopeWord}沒有股票交易</p>
      ) : (
        <>
          {(() => {
            // One line answering 「這段時間股票總共賺／賠多少」.
            const unrealized = valued.reduce((sum, item) => sum + item.pnl, 0);
            const hasUnrealized = valued.length > 0;
            if (summary.realizedPnl === 0 && summary.dividendAmount === 0 && !hasUnrealized) return null;
            const total = summary.realizedPnl + summary.dividendAmount + (hasUnrealized ? unrealized : 0);
            return (
              <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-[var(--muted)]">{scopeWord}股票總損益</span>
                  <span className={`text-xl font-semibold tabular-nums ${pnlTone(total)}`}>{signed(total, currency)}</span>
                </div>
                <dl className="mt-1.5 grid grid-cols-3 gap-x-2 text-[11px]">
                  <Stat label="已實現" value={signed(summary.realizedPnl, currency)} tone={pnlTone(summary.realizedPnl)} />
                  <Stat label="股利" value={signed(summary.dividendAmount, currency)} tone={pnlTone(summary.dividendAmount)} />
                  <Stat label="持股未實現" value={hasUnrealized ? signed(unrealized, currency) : "—"} tone={hasUnrealized ? pnlTone(unrealized) : undefined} />
                </dl>
                <p className="mt-1 text-[10px] text-[var(--muted)]">已實現與股利為{scopeWord}內；持股未實現是目前全部持股（賣出費用已扣）</p>
              </div>
            );
          })()}
        <div className="mt-3 md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-6">
          <div>
            <p className="text-[11px] text-[var(--muted)]">{scopeWord}淨投入</p>
            <p className="mt-0.5 text-2xl font-semibold tabular-nums text-[var(--ink)]">
              {summary.netInvested < 0 ? MINUS : ""}
              {formatMoney(Math.abs(summary.netInvested), currency)}
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[var(--line)] pt-3 text-xs">
              <Stat label="買進" count={summary.buyCount} value={formatMoney(summary.buyAmount, currency)} />
              <Stat label="賣出" count={summary.sellCount} value={formatMoney(summary.sellAmount, currency)} />
              <Stat label="股利" count={summary.dividendCount} value={formatMoney(summary.dividendAmount, currency)} />
              <Stat label="手續費＋稅" value={formatMoney(summary.feesAndTaxes, currency)} />
              {summary.sellCount > 0 || summary.realizedPnl !== 0 ? (
                // 已實現 = sells in this period, FIFO like the broker (dividends shown above).
                <Stat label="已實現損益" value={signed(summary.realizedPnl, currency)} tone={pnlTone(summary.realizedPnl)} />
              ) : null}
              {summary.dividendAmount > 0 || summary.realizedPnl !== 0 ? (
                <Stat
                  label="已實現＋股利"
                  value={signed(summary.realizedPnl + summary.dividendAmount, currency)}
                  tone={pnlTone(summary.realizedPnl + summary.dividendAmount)}
                />
              ) : null}
            </dl>
          </div>

          {tickers.length > 0 ? (
            <div className="mt-4 border-t border-[var(--line)] pt-3 md:mt-0 md:border-t-0 md:pt-0">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold text-[var(--muted)]">目前持股</h3>
                <span className="text-[11px] tabular-nums text-[var(--muted)]">
                  投入成本 {formatMoney(summary.totalCostBasis, currency)}
                </span>
              </div>
              <div className="mt-2">
                <StockMarketSplit
                  rows={splitRows}
                  currency={currency}
                  note={quoteDate ? `現值用${valued.some((item) => item.quote.live) ? "盤中最新價" : ` ${Number(quoteDate.slice(5, 7))}/${Number(quoteDate.slice(8, 10))} 收盤價`}，台股已扣預估賣出費用${usRows.length > 0 ? "，美股以參考匯率換算" : ""}` : undefined}
                />
              </div>
              {held.length > 1 ? (
                <div
                  className="mt-2 flex h-2 overflow-hidden rounded-full bg-[var(--paper)]"
                  role="img"
                  aria-label={held.map((row) => `${row.symbol} ${(row.weight * 100).toFixed(0)}%`).join("、")}
                >
                  {orderedTickers.map((row) =>
                    row.weight > 0 ? (
                      <span
                        key={row.holding.id}
                        className="h-full border-r-2 border-[var(--surface)] last:border-r-0"
                        style={{ width: `${row.weight * 100}%`, backgroundColor: colorOf(tickers.indexOf(row)) }}
                      />
                    ) : null,
                  )}
                </div>
              ) : null}
              <ul className="mt-2 divide-y divide-[var(--line)]">
                {orderedTickers.map((row) => {
                  const index = tickers.indexOf(row);
                  const period = [
                    row.boughtShares > 0
                      ? `買 ${shareCount(row.boughtShares)}${row.periodAvgBuyPrice > 0 ? `（均 ${row.market === "US" ? `${formatStockPrice(row.periodAvgBuyPrice, "USD")} USD` : formatStockPrice(row.periodAvgBuyPrice)}）` : ""}`
                      : "",
                    row.soldShares > 0 ? `賣 ${shareCount(row.soldShares)}` : "",
                    row.dividendAmount > 0 ? `股利 ${formatMoney(row.dividendAmount, currency)}` : "",
                    row.periodRealized !== 0 ? `已實現 ${signed(row.periodRealized, currency)}` : "",
                  ].filter(Boolean).join(" · ");
                  return (
                    <li key={row.holding.id} className="py-2">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            aria-hidden
                            className="inline-block h-2.5 w-2.5 shrink-0 translate-y-px rounded-full"
                            style={{ backgroundColor: row.costBasis > 0 ? colorOf(index) : "var(--line)" }}
                          />
                          <span className="shrink-0 text-sm font-semibold text-[var(--ink)]">{row.symbol}</span>
                          {row.label ? (
                            <span className="truncate text-[11px] text-[var(--muted)]">{row.label}</span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--ink)]">
                          <span className="mr-1 text-[10px] font-normal text-[var(--muted)]">成本</span>
                          {formatMoney(row.costBasis, currency)}
                          {held.length > 1 && row.weight > 0 ? (
                            <span className="ml-1 text-[10px] font-normal text-[var(--muted)]">
                              占 {(row.weight * 100).toFixed(0)}%
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 pl-4 text-[11px] tabular-nums text-[var(--muted)]">
                        <span>
                          {formatShares(row.currentShares)}
                          {row.currentShares > 0 && row.avgCost > 0
                            ? ` · 均價 ${row.market === "US" ? `${formatStockPrice(row.avgCost, "USD")} USD` : formatStockPrice(row.avgCost)}`
                            : ""}
                        </span>
                        {period ? <span>{scopeWord} {period}</span> : null}
                      </div>
                      {(() => {
                        const item = valuedById.get(row.holding.id);
                        if (!item) return null;
                        return (
                          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 pl-4 text-[11px] tabular-nums">
                            <span className="text-[var(--muted)]">
                              {item.quote.live ? `盤中 ${item.quote.time ?? ""}` : "收盤"} {item.quote.close.toFixed(2)}{" "}
                              <span className={pnlTone(item.quote.change)}>
                                {item.quote.change > 0 ? "▲" : item.quote.change < 0 ? "▼" : ""}{Math.abs(item.quote.change).toFixed(2)}
                              </span>
                            </span>
                            <span className="text-[var(--muted)]">
                              現值 {formatMoney(item.value, currency)}{" "}
                              <span className={`font-semibold ${pnlTone(item.pnl)}`}>
                                {signed(item.pnl, currency)}{item.cost > 0 ? `（${pct((item.pnl / item.cost) * 100)}）` : ""}
                              </span>
                            </span>
                          </div>
                        );
                      })()}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, count, tone }: { label: string; value: string; count?: number; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-[var(--muted)]">
        {label}
        {count ? <span className="ml-1 tabular-nums">{count} 筆</span> : null}
      </dt>
      <dd className={`mt-0.5 truncate font-semibold tabular-nums ${tone ?? "text-[var(--ink)]"}`}>{value}</dd>
    </div>
  );
}
