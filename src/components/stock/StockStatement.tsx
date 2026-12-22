"use client";

import { memo, useMemo, useState } from "react";
import { MINUS, formatMoney, formatMonthDay, shiftYearMonth, signedMoney, todayLocal } from "@/lib/format";
import { statementParts } from "@/lib/stock-trade-draft";
import { awaitsTwdConfirmation, formatShares, formatStockPrice, summarizeStockStatement } from "@/lib/stocks";
import type { Holding, StockTrade } from "@/lib/types";

const ACTION_BADGE = {
  buy: { label: "買進", style: "border-[#BFDBFE] bg-[#F0F7FF] text-[#2563EB]" },
  sell: { label: "賣出", style: "border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]" },
  dividend: { label: "股利", style: "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]" },
} as const;

function shiftMonthKey(monthKey: string, delta: number) {
  const next = shiftYearMonth(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), delta);
  return `${next.year}-${String(next.month).padStart(2, "0")}`;
}

/** One trade inside its stock's block; the ticker is already in the block header. */
function TradeRow({
  trade,
  holding,
  currency,
  onOpen,
}: {
  trade: StockTrade;
  holding: Holding | undefined;
  currency: string;
  onOpen: (trade: StockTrade) => void;
}) {
  const tradeCurrency = holding?.market === "US" ? "USD" : "TWD";
  const isBuy = trade.action === "buy";
  const badge = ACTION_BADGE[trade.action];
  const pending = trade.action !== "dividend" && trade.settlement_status === "pending";
  const estimate = awaitsTwdConfirmation(trade, holding);
  const priceText = trade.action === "dividend"
    ? "現金股利"
    : `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, tradeCurrency)}${tradeCurrency === "USD" ? " USD" : ""}`;
  const sub = [
    pending ? `${formatMonthDay(trade.settlement_date ?? trade.trade_date)} ${estimate ? isBuy ? "扣款" : "入帳" : "交割"}` : "",
    // Actual USD/TWD of each 複委託 deduction, so months can be compared.
    tradeCurrency === "USD" && !estimate && trade.fx_rate ? `匯率 ${trade.fx_rate.toFixed(2)}` : "",
    trade.funded_by_dividend ? "股息再投入" : "",
  ].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={() => onOpen(trade)}
      aria-label={`編輯 ${formatMonthDay(trade.trade_date)} ${holding?.ticker || holding?.name || "股票"} ${badge.label}`}
      className="flex min-h-12 w-full items-center gap-2.5 border-b border-[var(--line)] px-3 py-2 text-left last:border-b-0 transition hover:bg-white active:bg-white"
    >
      <span className="w-9 shrink-0 text-xs tabular-nums text-[var(--muted)]">{formatMonthDay(trade.trade_date)}</span>
      <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${badge.style}`}>{badge.label}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs tabular-nums text-[var(--ink)]">{priceText}</span>
        {pending || sub ? (
          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] tabular-nums text-[var(--muted)]">
            {pending ? (
              <span className="rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-1.5 text-[10px] font-medium text-[#B45309]">{estimate ? isBuy ? "圈存中" : "待入帳" : "待交割"}</span>
            ) : null}
            {sub}
          </span>
        ) : null}
      </span>
      <span className={`shrink-0 text-sm font-semibold tabular-nums ${isBuy ? "text-[var(--ink)]" : "text-[#15803D]"}`}>
        {estimate ? <span className="mr-0.5 text-[10px] font-normal text-[var(--muted)]">約</span> : null}
        {isBuy ? MINUS : "+"}{formatMoney(trade.total_amount, currency)}
      </span>
    </button>
  );
}

/** Broker-style monthly statement: net, totals, then one block per stock (台股 first). */
export const StockStatement = memo(function StockStatement({
  holdings,
  trades,
  currency,
  onOpenTrade,
}: {
  holdings: Holding[];
  trades: StockTrade[];
  currency: string;
  onOpenTrade: (trade: StockTrade) => void;
}) {
  const currentMonth = todayLocal().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const statement = useMemo(() => summarizeStockStatement(trades, month), [trades, month]);
  const groups = useMemo(() => {
    const byHolding = new Map<string, StockTrade[]>();
    for (const trade of statement.trades) {
      const rows = byHolding.get(trade.holding_id);
      if (rows) rows.push(trade);
      else byHolding.set(trade.holding_id, [trade]);
    }
    return [...byHolding.entries()]
      .map(([holdingId, rows]) => ({
        holding: holdings.find((row) => row.id === holdingId),
        rows,
        summary: summarizeStockStatement(rows, month),
      }))
      .sort((a, b) =>
        Number(a.holding?.market === "US") - Number(b.holding?.market === "US") ||
        String(a.holding?.ticker ?? "").localeCompare(String(b.holding?.ticker ?? "")),
      );
  }, [holdings, statement.trades, month]);
  const firstMonth = trades.at(-1)?.trade_date.slice(0, 7) ?? currentMonth;
  const label = month === currentMonth ? "本月" : `${Number(month.slice(0, 4))}/${Number(month.slice(5, 7))}`;
  const arrow = "flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] disabled:opacity-35";
  const totals = [
    ["總付", statement.paid],
    ["總收", statement.received],
    ["手續費", statement.fees],
    ["交易稅", statement.taxes],
  ] as const;

  return (
    <section className="space-y-2" aria-label="對帳單">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="text-xs font-semibold text-[var(--muted)]">對帳單</h3>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="上個月" disabled={month <= firstMonth} onClick={() => setMonth((value) => shiftMonthKey(value, -1))} className={arrow}>‹</button>
          <button
            type="button"
            onClick={() => setMonth(currentMonth)}
            aria-label={month === currentMonth ? "目前顯示本月" : `目前顯示 ${label}，回到本月`}
            className="min-h-11 min-w-[4.5rem] rounded-lg px-2 text-xs font-semibold tabular-nums text-[var(--ink)]"
          >
            {label}
          </button>
          <button type="button" aria-label="下個月" disabled={month >= currentMonth} onClick={() => setMonth((value) => shiftMonthKey(value, 1))} className={arrow}>›</button>
        </div>
      </div>
      {statement.trades.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-6 text-center text-xs text-[var(--muted)]">
          {trades.length === 0 ? "還沒有交易。按上方「買進」記第一筆。" : "這個月沒有交易。"}
        </p>
      ) : (
        <>
          <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
            <p className="text-[11px] text-[var(--muted)]">淨收付金額</p>
            <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${statement.net > 0 ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
              {signedMoney(statement.net, currency)}
            </p>
            <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-[var(--line)] pt-2.5 text-xs min-[380px]:grid-cols-2">
              {totals.map(([name, value]) => (
                <div key={name} className="flex justify-between gap-2">
                  <dt className="text-[var(--muted)]">{name}</dt>
                  <dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(value, currency)}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="space-y-2">
            {groups.map(({ holding, rows, summary: group }) => {
              const parts = statementParts(rows, group, currency);
              return (
                <div key={holding?.id ?? rows[0].holding_id} className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
                  <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] bg-[var(--paper)] px-3 py-2">
                    <div className="min-w-0">
                      <p className="flex min-w-0 items-baseline gap-1.5">
                        <span className="shrink-0 text-sm font-semibold text-[var(--ink)]">{holding?.ticker || holding?.name || "股票"}</span>
                        {holding?.ticker && holding.name !== holding.ticker ? (
                          <span className="truncate text-[11px] text-[var(--muted)]">{holding.name.replace(holding.ticker, "").trim()}</span>
                        ) : null}
                        <span className="shrink-0 text-[11px] text-[var(--muted)]">
                          {holding?.market === "US" ? "美股" : "台股"} · {rows.length} 筆
                        </span>
                      </p>
                      {parts ? <p className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">{parts}</p> : null}
                    </div>
                    <p className={`shrink-0 text-sm font-semibold tabular-nums ${group.net > 0 ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
                      {signedMoney(group.net, currency)}
                    </p>
                  </div>
                  {rows.map((trade) => (
                    <TradeRow key={trade.id} trade={trade} holding={holding} currency={currency} onOpen={onOpenTrade} />
                  ))}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
});
