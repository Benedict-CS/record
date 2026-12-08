"use client";

import { useMemo, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useStockTrades, useTransactionsBetween } from "@/lib/hooks/useLedgerData";
import {
  createStockTrade,
  settleStockTrade,
  updateStockMarketPrice,
} from "@/lib/db/stock-trades";
import { estimateTaiwanStockFee, estimateTaiwanStockTax, computeTradeTotal, defaultSettlementDate, formatShares, formatStockPrice, isEtfTicker, settlementHint, summarizeStockPortfolio } from "@/lib/stocks";
import { formatMoney, todayLocal } from "@/lib/format";
import { useToast } from "@/components/ToastProvider";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTradeAction } from "@/lib/types";

const fieldClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums text-[var(--ink)]";
const softBlue = "min-h-10 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB]";

export function StockPortfolioPanel({ holdings, bankHoldings }: { holdings: Holding[]; bankHoldings: Holding[] }) {
  const { bookId, book } = useBook();
  const trades = useStockTrades();
  const investTransactions = useTransactionsBetween("2000-01-01", "2100-01-01", true);
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";
  const summary = useMemo(() => summarizeStockPortfolio(holdings, trades), [holdings, trades]);
  const [tradeHolding, setTradeHolding] = useState<Holding | null>(null);
  const [action, setAction] = useState<StockTradeAction>("buy");
  const [marketHolding, setMarketHolding] = useState<Holding | null>(null);
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [tax, setTax] = useState("");
  const [date, setDate] = useState(todayLocal());
  const [settlementDate, setSettlementDate] = useState(defaultSettlementDate(todayLocal()));
  const [bankId, setBankId] = useState(bankHoldings[0]?.id ?? "");
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [marketPrice, setMarketPrice] = useState("");
  const [sourceTransactionId, setSourceTransactionId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const numericShares = Number(shares || 0);
  const numericPrice = Number(price || 0);
  const gross = Math.round(numericShares * numericPrice);
  const feeEstimate = tradeHolding && action !== "dividend"
    ? sourceTransactionId ? 1 : estimateTaiwanStockFee(gross, { discount: 0.28, minFee: 1 })
    : 0;
  const taxEstimate = tradeHolding && action === "sell" && isEtfTicker(tradeHolding.ticker || tradeHolding.name)
    ? estimateTaiwanStockTax(gross, true)
    : tradeHolding && action === "sell" ? estimateTaiwanStockTax(gross, false) : 0;
  const actualFee = fee === "" ? feeEstimate : Number(fee);
  const actualTax = tax === "" ? taxEstimate : Number(tax);
  const total = tradeHolding ? computeTradeTotal({ action, shares: numericShares, price: numericPrice, fee: actualFee, tax: actualTax, dividendAmount: numericPrice }) : 0;
  const unfilledDca = investTransactions.filter((transaction) =>
    transaction.type === "invest" &&
    holdings.some((holding) => holding.id === transaction.target_holding_id) &&
    !trades.some((trade) => trade.source_tx_id === transaction.id && !trade.deleted_at),
  );

  function openTrade(holding: Holding, nextAction: StockTradeAction) {
    setTradeHolding(holding);
    setAction(nextAction);
    setShares("");
    setPrice("");
    setFee("");
    setTax("");
    setDate(todayLocal());
    setSettlementDate(defaultSettlementDate(todayLocal()));
    setBankId(bankHoldings[0]?.id ?? "");
    setSettled(false);
    setSourceTransactionId(null);
    setError("");
  }

  function openDcaFill(holding: Holding, transactionId: string, tradeDate: string) {
    openTrade(holding, "buy");
    setSourceTransactionId(transactionId);
    setDate(tradeDate);
    setSettlementDate(defaultSettlementDate(tradeDate));
    setBankId("");
  }

  async function submitTrade(event: FormEvent) {
    event.preventDefault();
    if (!bookId || !tradeHolding) return;
    if (!bankId && !sourceTransactionId) { setError("請先在存款新增活存帳戶，買進會先從可用餘額預扣。"); return; }
    if (!Number.isFinite(actualFee) || actualFee < 0 || !Number.isFinite(actualTax) || actualTax < 0) { setError("手續費與證交稅需為有效金額"); return; }
    if (sourceTransactionId) {
      const contribution = investTransactions.find((item) => item.id === sourceTransactionId);
      if (!contribution || total > contribution.amount) {
        setError("成交價金加手續費不可超過這筆定期定額已轉入的金額");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const tradeDate = date;
      await createStockTrade(bookId, {
        holding_id: tradeHolding.id,
        bank_holding_id: bankId || null,
        action,
        trade_date: tradeDate,
        settlement_date: action === "dividend" ? tradeDate : settlementDate,
        settlement_status: action === "dividend" || settled ? "settled" : "pending",
        shares: action === "dividend" ? 0 : numericShares,
        price: numericPrice,
        fee: actualFee,
        tax: actualTax,
        source_tx_id: sourceTransactionId,
        note: action === "dividend" ? "股利" : "",
      });
      void runSync();
      show(action === "buy" ? `已記錄買進，先預扣 ${formatMoney(total, currency)}` : "已記錄股票交易", { variant: "success" });
      setTradeHolding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "儲存交易失敗");
    } finally { setBusy(false); }
  }

  async function markSettled(tradeId: string) {
    try {
      await settleStockTrade(tradeId, bankId || undefined);
      void runSync();
      show("已更新交割狀態", { variant: "success" });
    } catch (cause) {
      show(cause instanceof Error ? cause.message : "更新交割失敗", { variant: "error" });
    }
  }

  async function submitMarketPrice(event: FormEvent) {
    event.preventDefault();
    if (!marketHolding) return;
    setBusy(true);
    try {
      await updateStockMarketPrice(marketHolding.id, Number(marketPrice));
      void runSync();
      show("已更新參考股價", { variant: "success" });
      setMarketHolding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新股價失敗");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <section className="grid grid-cols-2 gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3 text-center">
        <div><p className="text-[11px] text-[var(--muted)]">股票市值</p><p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.totalMarketValue, currency)}</p></div>
        <div><p className="text-[11px] text-[var(--muted)]">未實現損益</p><p className={`mt-1 text-sm font-semibold tabular-nums ${summary.unrealizedPnl < 0 ? "text-rose-700" : "text-emerald-700"}`}>{summary.unrealizedPnl > 0 ? "+" : ""}{formatMoney(summary.unrealizedPnl, currency)} ({summary.unrealizedPct.toFixed(2)}%)</p></div>
        <div>
          <p className="text-[11px] text-[var(--muted)]">各檔持股</p>
          <div className="mt-1 space-y-0.5 text-sm font-semibold tabular-nums text-[var(--ink)]">
            {summary.positions.map((position) => (
              <p key={position.holding.id} className="flex justify-between gap-2">
                <span>{position.holding.ticker || position.holding.name}</span>
                <span>{formatShares(position.shares)}</span>
              </p>
            ))}
          </div>
        </div>
        <div><p className="text-[11px] text-[var(--muted)]">待交割買進</p><p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.pendingBuyTotal, currency)}</p></div>
      </section>
      <p className="text-[11px] leading-relaxed text-[var(--muted)]">股價需手動更新。買進會立即從選定存款預扣，T+2 到帳後再標記完成；費用先用一般費率估算，請依國泰成交通知修正。</p>
      {summary.positions.length === 0 ? <p className="rounded-xl border border-dashed border-[var(--line)] px-4 py-7 text-center text-sm text-[var(--muted)]">還沒有股票，按「新增存款」並選擇股票即可建立。</p> : null}
      <ul className="space-y-2">
        {summary.positions.map((position) => (
          <li key={position.holding.id} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="truncate text-sm font-semibold text-[var(--ink)]">{position.holding.name}{position.holding.ticker && position.holding.ticker !== position.holding.name ? <span className="font-normal text-[var(--muted)]"> · {position.holding.ticker}</span> : null}</p><p className="mt-1 text-xs text-[var(--muted)]">{formatShares(position.shares)} · 含費均價 {formatStockPrice(position.avgCost, currency)} · 現價 {formatStockPrice(position.currentPrice, currency)}</p></div>
              <div className="shrink-0 text-right"><p className="text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(position.marketValue, currency)}</p><p className={`mt-1 text-xs tabular-nums ${position.unrealizedPnl < 0 ? "text-rose-700" : "text-emerald-700"}`}>{position.unrealizedPnl > 0 ? "+" : ""}{formatMoney(position.unrealizedPnl, currency)}</p></div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button className={softBlue} onClick={() => openTrade(position.holding, "buy")}>買進</button>
              <button className={softBlue} onClick={() => openTrade(position.holding, "sell")}>賣出</button>
              <button className="min-h-10 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D]" onClick={() => openTrade(position.holding, "dividend")}>記股利</button>
              <button className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--muted)]" onClick={() => { setMarketHolding(position.holding); setMarketPrice(String(position.currentPrice || "")); setError(""); }}>更新股價</button>
            </div>
          </li>
        ))}
      </ul>
      {summary.pendingTrades.length ? <section className="space-y-2"><h3 className="text-xs font-semibold text-[var(--muted)]">待交割</h3>{summary.pendingTrades.map((trade) => { const holding = holdings.find((row) => row.id === trade.holding_id); return <div key={trade.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2"><div className="min-w-0"><p className="truncate text-xs font-medium text-[var(--ink)]">{holding?.name} · {trade.action === "buy" ? "買進" : "賣出"} {formatMoney(trade.total_amount, currency)}</p><p className="mt-0.5 text-[10px] text-[var(--muted)]">{settlementHint(trade, todayLocal())}</p></div><button className={softBlue} onClick={() => void markSettled(trade.id)}>已交割</button></div>; })}</section> : null}
      {unfilledDca.length > 0 ? <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3"><div><h3 className="text-xs font-semibold text-[#1D4ED8]">定期定額待補成交股數</h3><p className="mt-0.5 text-[10px] leading-relaxed text-[#475569]">固定扣款已從存款移入股票資產；成交後補上實際股數與價格，這一步不會重複扣款。</p></div>{unfilledDca.map((transaction) => { const holding = holdings.find((row) => row.id === transaction.target_holding_id); return holding ? <div key={transaction.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-white px-3 py-2"><div className="min-w-0"><p className="truncate text-xs font-medium text-[var(--ink)]">{transaction.date} · {holding.name}</p><p className="text-[10px] text-[var(--muted)]">已轉入 {formatMoney(transaction.amount, currency)} · {transaction.note}</p></div><button className={softBlue} onClick={() => openDcaFill(holding, transaction.id, transaction.date)}>補記成交</button></div> : null; })}</section> : null}
      <section className="space-y-1.5"><h3 className="text-xs font-semibold text-[var(--muted)]">最近交易</h3>{trades.slice(0, 8).map((trade) => { const holding = holdings.find((row) => row.id === trade.holding_id); return <div key={trade.id} className="flex items-center justify-between gap-2 border-b border-[var(--line)] py-2 text-xs"><span className="min-w-0 truncate text-[var(--muted)]">{trade.trade_date} · {holding?.ticker || holding?.name} · {trade.action === "buy" ? "買進" : trade.action === "sell" ? "賣出" : "股利"} {trade.action !== "dividend" ? `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, currency)}` : ""}</span><span className="shrink-0 tabular-nums text-[var(--ink)]">{formatMoney(trade.total_amount, currency)}</span></div>; })}</section>

      <BottomSheet open={Boolean(tradeHolding)} onClose={() => setTradeHolding(null)} title={`${action === "buy" ? "買進" : action === "sell" ? "賣出" : "記錄股利"}${tradeHolding ? ` · ${tradeHolding.name}` : ""}`} description={action === "buy" ? "買進後立刻預留款項；T+2 交割時確認實際金額。" : "填成交通知上的成交價、費用與日期。"}>
        {tradeHolding ? <form onSubmit={(event) => void submitTrade(event)} className="space-y-3">
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">股數<input required type="number" min="0.0001" step="0.0001" value={shares} onChange={(event) => setShares(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="text-xs text-[var(--muted)]">成交單價<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label></div> : <label className="block text-xs text-[var(--muted)]">股利金額<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label>}
          {!sourceTransactionId ? <label className="block text-xs text-[var(--muted)]">{action === "dividend" ? "入帳存款" : "交割存款"}<select value={bankId} onChange={(event) => setBankId(event.target.value)} className={`${fieldClass} mt-1`}>{bankHoldings.map((bank) => <option key={bank.id} value={bank.id}>{bank.name}（餘額 {formatMoney(bank.amount, currency)}）</option>)}</select></label> : <p className="rounded-xl bg-[#F0F7FF] px-3 py-2 text-xs text-[#1D4ED8]">已從存款扣過，補記成交不會再扣一次。</p>}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">估算手續費<input type="number" min="0" step="1" value={fee || feeEstimate || ""} onChange={(event) => setFee(event.target.value)} className={`${fieldClass} mt-1`} /></label>{action === "sell" ? <label className="text-xs text-[var(--muted)]">估算證交稅<input type="number" min="0" step="1" value={tax || taxEstimate || ""} onChange={(event) => setTax(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交／配息日期<input required type="date" value={date} onChange={(event) => { setDate(event.target.value); setSettlementDate(defaultSettlementDate(event.target.value)); }} className={`${fieldClass} mt-1`} /></label>{action !== "dividend" ? <label className="text-xs text-[var(--muted)]">預估交割日<input required type="date" value={settlementDate} onChange={(event) => setSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div>
          {action !== "dividend" ? <label className="flex min-h-10 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={settled} onChange={(event) => setSettled(event.target.checked)} />已經交割（直接入帳／扣款）</label> : null}
          <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{action === "dividend" ? "入帳" : action === "buy" ? "預扣" : "預計入帳"} <strong className="text-[var(--ink)]">{formatMoney(action === "dividend" ? numericPrice : total, currency)}</strong>{action !== "dividend" ? `（${sourceTransactionId ? "定期定額手續費暫估 NT$1" : "一般手續費暫估 NT$20 起"}；可改成成交通知金額）` : ""}</div>
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] text-sm font-semibold text-[#15803D]">{busy ? "儲存中…" : "儲存交易"}</button>
        </form> : null}
      </BottomSheet>
      <BottomSheet open={Boolean(marketHolding)} onClose={() => setMarketHolding(null)} title={`更新股價${marketHolding ? ` · ${marketHolding.name}` : ""}`}><form onSubmit={(event) => void submitMarketPrice(event)} className="space-y-3"><label className="block text-xs text-[var(--muted)]">每股參考價<input autoFocus type="number" min="0.01" step="0.01" value={marketPrice} onChange={(event) => setMarketPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label>{error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]">儲存股價</button></form></BottomSheet>
    </div>
  );
}
