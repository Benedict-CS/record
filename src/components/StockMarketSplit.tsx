"use client";

import { MINUS, formatMoney, type MoneyCurrency } from "@/lib/format";

export interface MarketSplitRow {
  label: string;
  cost: number;
  /** Share of total cost (0–1); omitted on the 全部 row. */
  share?: number;
  /** null when a holding in the group has no price yet. */
  value: number | null;
}

/** 台股慣例：漲紅跌綠 (same as the broker app). */
function tone(value: number) {
  return value > 0 ? "text-[#DC2626]" : value < 0 ? "text-[#15803D]" : "text-[var(--muted)]";
}

function signed(value: number, currency?: MoneyCurrency) {
  return `${value > 0 ? "+" : value < 0 ? MINUS : ""}${formatMoney(Math.abs(value), currency)}`;
}

function pct(value: number) {
  return `${value < 0 ? MINUS : value > 0 ? "+" : ""}${Math.abs(value).toFixed(1)}%`;
}

/**
 * 台股 / 美股 / 全部: cost (share), value and P&L in one small table, so the
 * allocation between markets is readable at a glance. The last row is the total.
 */
export function StockMarketSplit({
  rows,
  currency,
  note,
}: {
  rows: MarketSplitRow[];
  currency?: MoneyCurrency;
  note?: string;
}) {
  if (rows.length === 0) return null;
  // Market split by current value (like the broker's 台 / 海外股 bar).
  const marketRows = rows.length > 1 ? rows.slice(0, -1) : [];
  const valueTotal = marketRows.reduce((sum, row) => sum + (row.value ?? 0), 0);
  const showBar = marketRows.length > 1 && marketRows.every((row) => row.value !== null) && valueTotal > 0;
  const barColors = ["#2F7FB5", "#3FA37A", "#B7791F"];
  const grid = "grid grid-cols-[2.5rem_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] items-baseline gap-x-2 px-3";
  return (
    <div className="overflow-hidden rounded-xl bg-[var(--paper)] text-[11px] tabular-nums">
      {showBar ? (
        <div className="px-3 pt-2.5">
          <div className="flex h-2 overflow-hidden rounded-full bg-white" role="img" aria-label={marketRows.map((row) => `${row.label} ${(((row.value ?? 0) / valueTotal) * 100).toFixed(1)}%`).join("、")}>
            {marketRows.map((row, index) => (
              <span
                key={row.label}
                className="h-full border-r-2 border-[var(--paper)] last:border-r-0"
                style={{ width: `${((row.value ?? 0) / valueTotal) * 100}%`, backgroundColor: barColors[index % barColors.length] }}
              />
            ))}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 text-[10px] text-[var(--muted)]">
            {marketRows.map((row, index) => (
              <span key={row.label} className="inline-flex items-center gap-1">
                <span aria-hidden className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: barColors[index % barColors.length] }} />
                {row.label} {(((row.value ?? 0) / valueTotal) * 100).toFixed(1)}%
              </span>
            ))}
            <span>（依現值）</span>
          </div>
        </div>
      ) : null}
      <div className={`${grid} pt-2 text-[10px] text-[var(--muted)]`}>
        <span />
        <span className="text-right">成本（占比）</span>
        <span className="text-right">現值</span>
        <span className="text-right">損益</span>
      </div>
      {rows.map((row, index) => {
        const total = index === rows.length - 1 && rows.length > 1;
        const pnl = row.value === null ? null : Math.round(row.value) - Math.round(row.cost);
        return (
          <div key={row.label} className={`${grid} py-1.5 ${total ? "border-t border-[var(--line)] font-semibold" : ""}`}>
            <span className="text-[var(--ink)]">{row.label}</span>
            <span className="text-right text-[var(--ink)]">
              {formatMoney(row.cost, currency)}
              {row.share !== undefined ? (
                <span className="ml-0.5 font-normal text-[var(--muted)]">{Math.round(row.share * 100)}%</span>
              ) : null}
            </span>
            <span className="text-right text-[var(--ink)]">{row.value === null ? "—" : formatMoney(row.value, currency)}</span>
            <span className={`text-right ${pnl === null ? "text-[var(--muted)]" : tone(pnl)}`}>
              {pnl === null ? "—" : (
                <>
                  {signed(pnl, currency)}
                  <span className="ml-0.5 font-normal">{row.cost > 0 ? pct((pnl / row.cost) * 100) : ""}</span>
                </>
              )}
            </span>
          </div>
        );
      })}
      {note ? <p className="px-3 pb-2 text-[10px] text-[var(--muted)]">{note}</p> : <div className="pb-1.5" />}
    </div>
  );
}

/** Build 台股 / 美股 / 全部 rows; the market rows only appear when both exist. */
export function marketSplitRows(
  items: readonly { market: "TW" | "US"; cost: number; value: number | null }[],
): MarketSplitRow[] {
  const totalCost = items.reduce((sum, item) => sum + item.cost, 0);
  const group = (label: string, list: typeof items, withShare: boolean): MarketSplitRow => ({
    label,
    cost: list.reduce((sum, item) => sum + item.cost, 0),
    share: withShare && totalCost > 0 ? list.reduce((sum, item) => sum + item.cost, 0) / totalCost : undefined,
    value: list.every((item) => item.value !== null)
      ? list.reduce((sum, item) => sum + (item.value ?? 0), 0)
      : null,
  });
  const tw = items.filter((item) => item.market !== "US");
  const us = items.filter((item) => item.market === "US");
  const markets = [tw.length ? group("台股", tw, true) : null, us.length ? group("美股", us, true) : null]
    .filter((row): row is MarketSplitRow => row !== null);
  const total = group("全部", items, false);
  return markets.length > 1 ? [...markets, total] : [total];
}
