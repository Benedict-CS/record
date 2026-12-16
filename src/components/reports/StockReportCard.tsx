"use client";

import { MINUS, formatMoney, type MoneyCurrency } from "@/lib/format";
import type { TwQuote } from "@/lib/quotes/twse";
import { formatShares, formatStockPrice, type StockPeriodSummary } from "@/lib/stocks";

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
      const value = Math.round(row.currentShares * quote.close * (row.market === "US" ? usdTwdRate : 1));
      return { id: row.holding.id, quote, value, pnl: value - row.costBasis, cost: row.costBasis };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const valuedById = new Map(valued.map((item) => [item.id, item]));
  const quoteDate = valued[0]?.quote.date;

  // 台股 / 美股 subtotals plus the overall total, so the split is easy to read.
  const marketOf = (row: (typeof tickers)[number]) => (row.market === "US" ? "US" : "TW");
  const totalCost = tickers.reduce((sum, row) => sum + row.costBasis, 0);
  const groupSummary = (rows: typeof tickers, label: string) => {
    const owned = rows.filter((row) => row.currentShares > 0 || row.costBasis > 0);
    const cost = owned.reduce((sum, row) => sum + row.costBasis, 0);
    const priced = owned.every((row) => valuedById.has(row.holding.id));
    const value = priced ? owned.reduce((sum, row) => sum + (valuedById.get(row.holding.id)?.value ?? 0), 0) : null;
    return { label, count: owned.length, cost, share: totalCost > 0 ? cost / totalCost : 0, value, pnl: value === null ? null : value - cost };
  };
  const twRows = tickers.filter((row) => marketOf(row) === "TW");
  const usRows = tickers.filter((row) => marketOf(row) === "US");
  const marketRows = [groupSummary(twRows, "台股"), groupSummary(usRows, "美股")].filter((row) => row.count > 0);
  const overall = groupSummary(tickers, "全部");
  const showMarkets = marketRows.length > 1;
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
              {valued.length > 0 || showMarkets ? (
                <div className="mt-2 overflow-hidden rounded-xl bg-[var(--paper)] text-[11px] tabular-nums">
                  <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] gap-x-2 px-3 pt-2 text-[10px] text-[var(--muted)]">
                    <span />
                    <span className="text-right">成本（占比）</span>
                    <span className="text-right">現值</span>
                    <span className="text-right">損益</span>
                  </div>
                  {[...(showMarkets ? marketRows : []), overall].map((row) => (
                    <div
                      key={row.label}
                      className={`grid grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] items-baseline gap-x-2 px-3 py-1.5 ${row.label === "全部" ? "border-t border-[var(--line)] font-semibold" : ""}`}
                    >
                      <span className="text-[var(--ink)]">{row.label}</span>
                      <span className="text-right text-[var(--ink)]">
                        {formatMoney(row.cost, currency)}
                        {row.label !== "全部" ? <span className="ml-0.5 font-normal text-[var(--muted)]">{Math.round(row.share * 100)}%</span> : null}
                      </span>
                      <span className="text-right text-[var(--ink)]">{row.value === null ? "—" : formatMoney(row.value, currency)}</span>
                      <span className={`text-right ${row.pnl === null ? "text-[var(--muted)]" : pnlTone(row.pnl)}`}>
                        {row.pnl === null ? "—" : (
                          <>
                            {signed(row.pnl, currency)}
                            <span className="ml-0.5 font-normal">{row.cost > 0 ? pct((row.pnl / row.cost) * 100) : ""}</span>
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                  {quoteDate ? (
                    <p className="px-3 pb-2 text-[10px] text-[var(--muted)]">
                      現值用 {Number(quoteDate.slice(5, 7))}/{Number(quoteDate.slice(8, 10))} 收盤價{usRows.length > 0 ? "，美股以參考匯率換算" : ""}
                    </p>
                  ) : <div className="pb-1.5" />}
                </div>
              ) : null}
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
                    row.boughtShares > 0 ? `買 ${shareCount(row.boughtShares)}` : "",
                    row.soldShares > 0 ? `賣 ${shareCount(row.soldShares)}` : "",
                    row.dividendAmount > 0 ? `股利 ${formatMoney(row.dividendAmount, currency)}` : "",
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
                              收盤 {item.quote.close.toFixed(2)}{" "}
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
      )}
    </section>
  );
}

function Stat({ label, value, count }: { label: string; value: string; count?: number }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-[var(--muted)]">
        {label}
        {count ? <span className="ml-1 tabular-nums">{count} 筆</span> : null}
      </dt>
      <dd className="mt-0.5 truncate font-semibold tabular-nums text-[var(--ink)]">{value}</dd>
    </div>
  );
}
