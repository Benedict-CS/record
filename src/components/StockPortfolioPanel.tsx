"use client";

import { useMemo, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useStockTrades, useTransactionsBetween } from "@/lib/hooks/useLedgerData";
import { updateHolding } from "@/lib/db/crud";
import {
  createStockTrade,
  settleStockTrade,
  updateStockMarketPrice,
  updateStockTradeFeeAndPrice,
  updateStockUsdTwdRate,
} from "@/lib/db/stock-trades";
import {
  adjustedStockScheduleDate,
  computeTradeTotal,
  defaultSettlementDate,
  estimateTaiwanStockFee,
  estimateTaiwanStockTax,
  formatShares,
  formatStockPrice,
  formatUsd,
  isEtfTicker,
  roundPrice,
  roundShares,
  roundStockPrice,
  settlementHint,
  summarizeStockPortfolio,
  TAIWAN_ONE_DOLLAR_FEE_LIMIT,
} from "@/lib/stocks";
import { formatMoney, todayLocal } from "@/lib/format";
import { roundMoney } from "@/lib/calculator";
import { useToast } from "@/components/ToastProvider";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTrade, StockTradeAction } from "@/lib/types";

const fieldClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums text-[var(--ink)]";
const softBlue = "min-h-10 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB]";
const softGreen = "min-h-10 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D]";

function isoParts(isoDate: string) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return { year, month, day };
}

function isTodayBuyDate(holding: Holding, today: string) {
  const days = holding.buy_schedule_days ?? [];
  if (!days.length) return false;
  const { year, month } = isoParts(today);
  return days.some((day) => adjustedStockScheduleDate(year, month, day) === today);
}

export function StockPortfolioPanel({
  holdings,
  bankHoldings,
}: {
  holdings: Holding[];
  bankHoldings: Holding[];
}) {
  const { bookId, book } = useBook();
  const trades = useStockTrades();
  const investTransactions = useTransactionsBetween("2000-01-01", "2100-01-01", true);
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";
  const usdTwdRate = book?.stock_usd_twd_rate ?? 0;
  const summary = useMemo(() => summarizeStockPortfolio(holdings, trades, usdTwdRate), [holdings, trades, usdTwdRate]);

  const [tradeHolding, setTradeHolding] = useState<Holding | null>(null);
  const [action, setAction] = useState<StockTradeAction>("buy");
  const [tradeMode, setTradeMode] = useState<"usd" | "shares">("usd");
  const [marketHolding, setMarketHolding] = useState<Holding | null>(null);
  const [editingTrade, setEditingTrade] = useState<StockTrade | null>(null);
  const [editShares, setEditShares] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [editFee, setEditFee] = useState("");
  const [editTax, setEditTax] = useState("");
  const [editNativeAmount, setEditNativeAmount] = useState("");
  const [editNativeTax, setEditNativeTax] = useState("");
  const [editActualTwd, setEditActualTwd] = useState("");
  const [editFx, setEditFx] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editSettlementDate, setEditSettlementDate] = useState("");
  const [editSettled, setEditSettled] = useState(false);
  const [editFundedByDividend, setEditFundedByDividend] = useState(false);
  const [showAllTrades, setShowAllTrades] = useState(false);
  const [scheduleHolding, setScheduleHolding] = useState<Holding | null>(null);
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [tax, setTax] = useState("");
  const [usdAmount, setUsdAmount] = useState("600");
  const [actualTwd, setActualTwd] = useState("");
  const [dividendGrossUsd, setDividendGrossUsd] = useState("");
  const [date, setDate] = useState(todayLocal());
  const [settlementDate, setSettlementDate] = useState(defaultSettlementDate(todayLocal()));
  const [bankId, setBankId] = useState(bankHoldings[0]?.id ?? "");
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [marketPrice, setMarketPrice] = useState("");
  const [marketFx, setMarketFx] = useState("");
  const [scheduleDays, setScheduleDays] = useState("");
  const [scheduleBudget, setScheduleBudget] = useState("");
  const [sourceTransactionId, setSourceTransactionId] = useState<string | null>(null);
  const [fundedByDividend, setFundedByDividend] = useState(false);
  const [error, setError] = useState("");

  const priceValue = Number(price || 0);
  const enteredShares = Number(shares || 0);
  const isUs = tradeHolding?.market === "US";
  const feeEstimate = !tradeHolding || action === "dividend"
    ? 0
    : isUs
      ? action === "buy" ? 0.1 : 0
      : estimateTaiwanStockFee(Math.round(enteredShares * priceValue), { discount: 0.28, minFee: 1 });
  const taxEstimate = tradeHolding && action === "sell" && !isUs
    ? estimateTaiwanStockTax(Math.round(enteredShares * priceValue), isEtfTicker(tradeHolding.ticker || tradeHolding.name))
    : 0;
  const feeValue = fee === "" ? feeEstimate : Number(fee);
  const taxValue = tax === "" ? taxEstimate : Number(tax);
  const numericShares = isUs && tradeMode === "usd" && priceValue > 0
    ? roundShares(Number(usdAmount || 0) / priceValue)
    : enteredShares;
  const nativeGross = action === "dividend"
    ? Number(dividendGrossUsd || 0)
    : roundPrice(numericShares * priceValue);
  const usWithholding = isUs && action === "dividend" ? roundMoney(nativeGross * 0.3) : 0;
  const usNetNative = action === "buy"
    ? nativeGross + feeValue
    : action === "sell"
      ? Math.max(0, nativeGross - feeValue - taxValue)
      : Math.max(0, nativeGross - usWithholding);
  const actualTwdValue = Number(actualTwd || 0);
  const effectiveFx = isUs && actualTwdValue > 0 && usNetNative > 0
    ? actualTwdValue / usNetNative
    : usdTwdRate;
  const estimatedTwd = isUs && effectiveFx > 0 ? Math.round(usNetNative * effectiveFx) : 0;
  const tradeTotal = isUs
    ? actualTwdValue || estimatedTwd
    : action === "dividend"
      ? roundPrice(priceValue)
      : computeTradeTotal({ action, shares: numericShares, price: priceValue, fee: feeValue, tax: taxValue });

  const unfilledDca = investTransactions.filter((transaction) =>
    transaction.type === "invest" &&
    holdings.some((holding) => holding.id === transaction.target_holding_id) &&
    !trades.some((trade) => trade.source_tx_id === transaction.id && !trade.deleted_at),
  );

  function latestBuy(holding: Holding): StockTrade | undefined {
    return trades.filter((trade) => trade.holding_id === holding.id && trade.action === "buy" && !trade.deleted_at)
      .sort((a, b) => b.trade_date.localeCompare(a.trade_date) || b.updated_at.localeCompare(a.updated_at))[0];
  }

  function openTrade(holding: Holding, nextAction: StockTradeAction) {
    const previous = latestBuy(holding);
    const isUsHolding = holding.market === "US";
    setTradeHolding(holding);
    setAction(nextAction);
    setTradeMode("usd");
    setShares(nextAction === "buy" ? String(previous?.shares ?? "") : "");
    const startingPrice = holding.market_price || previous?.price || 0;
    setPrice(startingPrice ? roundStockPrice(startingPrice).toFixed(2) : "");
    setFee("");
    setTax("");
    setUsdAmount("600");
    setActualTwd("");
    setDividendGrossUsd("");
    setDate(todayLocal());
    setSettlementDate(defaultSettlementDate(todayLocal()));
    setBankId(bankHoldings[0]?.id ?? "");
    setSettled(isUsHolding || nextAction === "dividend");
    setSourceTransactionId(null);
    setFundedByDividend(false);
    setError("");
  }

  function openDcaFill(holding: Holding, transactionId: string, tradeDate: string) {
    openTrade(holding, "buy");
    const contribution = investTransactions.find((item) => item.id === transactionId);
    setSourceTransactionId(transactionId);
    setDate(tradeDate);
    setSettlementDate(defaultSettlementDate(tradeDate));
    setBankId("");
    if (contribution) setActualTwd(String(contribution.amount));
  }

  async function submitTrade(event: FormEvent) {
    event.preventDefault();
    if (!bookId || !tradeHolding) return;
    if (!bankId && !sourceTransactionId) { setError("請選擇要扣款／入帳的台幣存款"); return; }
    if (action !== "dividend" && (!Number.isFinite(numericShares) || numericShares <= 0 || !Number.isFinite(priceValue) || priceValue <= 0)) { setError("請輸入有效的股數和成交價"); return; }
    if (tradeHolding.market !== "US" && action !== "dividend" && !Number.isInteger(numericShares)) { setError("台股股數請輸入整數"); return; }
    if (action === "dividend" && ((!isUs && priceValue <= 0) || (isUs && nativeGross <= 0))) { setError("請輸入有效的股利金額"); return; }
    if (isUs && (!Number.isFinite(actualTwdValue) || actualTwdValue <= 0 || effectiveFx <= 0)) { setError("請輸入實際台幣交割金額；也可先設定 USD/TWD 參考匯率"); return; }
    if (!Number.isFinite(feeValue) || feeValue < 0 || !Number.isFinite(taxValue) || taxValue < 0) { setError("費用金額無效"); return; }
    if (sourceTransactionId) {
      const contribution = investTransactions.find((item) => item.id === sourceTransactionId);
      if (!contribution || tradeTotal > contribution.amount) { setError("成交台幣金額不可超過原定期定額金額"); return; }
    }
    setBusy(true);
    setError("");
    try {
      const usDividend = isUs && action === "dividend";
      const usTaxTwd = usDividend ? 0 : taxValue * (isUs ? effectiveFx : 1);
      const localFeeTwd = isUs ? feeValue * effectiveFx : feeValue;
      await createStockTrade(bookId, {
        holding_id: tradeHolding.id,
        bank_holding_id: bankId || null,
        action,
        trade_date: date,
        settlement_date: action === "dividend" ? date : isUs ? date : settlementDate,
        settlement_status: action === "dividend" || settled || isUs ? "settled" : "pending",
        shares: action === "dividend" ? 0 : numericShares,
        price: action === "dividend" && isUs ? nativeGross : priceValue,
        fee: isUs ? feeValue : feeValue,
        tax: isUs ? 0 : taxValue,
        total_amount: tradeTotal,
        source_tx_id: sourceTransactionId,
        note: usDividend ? `USD 稅前股息 ${formatUsd(nativeGross)} · 預扣 ${formatUsd(usWithholding)}` : action === "dividend" ? "股利" : "",
        native_amount: isUs ? nativeGross : action === "dividend" ? priceValue : numericShares * priceValue,
        native_fee: isUs ? feeValue : feeValue,
        native_tax: usDividend ? usWithholding : isUs ? taxValue : taxValue,
        fx_rate: isUs ? effectiveFx : 1,
        fee_twd: localFeeTwd,
        tax_twd: isUs ? usTaxTwd : taxValue,
        funded_by_dividend: action === "buy" && fundedByDividend,
      });
      if (isUs && usdTwdRate === 0) await updateStockUsdTwdRate(bookId, effectiveFx);
      void runSync();
      show(action === "buy" ? `已記錄買進，台幣扣款 ${formatMoney(tradeTotal, currency)}` : action === "dividend" ? "已記錄股利並更新台幣存款" : "已記錄股票交易", { variant: "success" });
      setTradeHolding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "儲存交易失敗");
    } finally { setBusy(false); }
  }

  async function markSettled(tradeId: string) {
    try {
      await settleStockTrade(tradeId, bankId || undefined);
      void runSync();
      show("已標記交割完成", { variant: "success" });
    } catch (cause) {
      show(cause instanceof Error ? cause.message : "更新交割狀態失敗", { variant: "error" });
    }
  }

  function openEditTrade(trade: StockTrade) {
    const holding = holdings.find((row) => row.id === trade.holding_id);
    const isUsTrade = holding?.market === "US";
    setEditingTrade(trade);
    setEditShares(String(trade.shares));
    setEditPrice(trade.action === "dividend" && isUsTrade ? "" : roundStockPrice(trade.price).toFixed(2));
    setEditFee(String(trade.fee));
    setEditTax(String(trade.action === "sell" ? trade.tax : 0));
    setEditNativeAmount(Number(trade.native_amount ?? (trade.action === "dividend" ? trade.price : trade.shares * trade.price)).toFixed(2));
    setEditNativeTax(String(trade.native_tax ?? 0));
    setEditActualTwd(String(trade.total_amount));
    setEditFx(String(trade.fx_rate ?? book?.stock_usd_twd_rate ?? ""));
    setEditDate(trade.trade_date);
    setEditSettlementDate(trade.settlement_date ?? trade.trade_date);
    setEditSettled(trade.settlement_status === "settled");
    setEditFundedByDividend(Boolean(trade.funded_by_dividend));
    setError("");
  }

  const editingHolding = editingTrade ? holdings.find((row) => row.id === editingTrade.holding_id) : undefined;
  const editingIsUs = editingHolding?.market === "US";
  const editSharesValue = Number(editShares || 0);
  const editPriceValue = Number(editPrice || 0);
  const editFeeValue = Number(editFee || 0);
  const editTaxValue = Number(editTax || 0);
  const editNativeTaxValue = Number(editNativeTax || 0);
  const editUsdGross = editingTrade?.action === "dividend" ? Number(editNativeAmount || 0) : editSharesValue * editPriceValue;
  const editUsdTax = editingTrade?.action === "dividend" ? Number(editNativeTax || 0) : editTaxValue;
  const editNativeNet = editingTrade?.action === "buy" ? editUsdGross + editFeeValue : editingTrade?.action === "sell" ? Math.max(0, editUsdGross - editFeeValue - editTaxValue) : Math.max(0, editUsdGross - editUsdTax);
  const editFxValue = editingIsUs && Number(editActualTwd) > 0 && editNativeNet > 0 ? Number(editActualTwd) / editNativeNet : Number(editFx || 0);
  const editTotal = editingIsUs
    ? Number(editActualTwd || 0)
    : editingTrade?.action === "dividend"
      ? Number(editPrice || 0)
      : editingTrade
        ? computeTradeTotal({ action: editingTrade.action, shares: editSharesValue, price: editPriceValue, fee: editFeeValue, tax: editTaxValue })
        : 0;

  async function submitTradeEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingTrade) return;
    const tradeIsDividend = editingTrade.action === "dividend";
    const nativeAmount = editingIsUs ? editUsdGross : tradeIsDividend ? Number(editPrice || 0) : editSharesValue * editPriceValue;
    const feeTwd = editingIsUs ? roundMoney(editFeeValue * editFxValue) : editFeeValue;
    const taxTwd = editingIsUs ? tradeIsDividend ? 0 : roundMoney(editTaxValue * editFxValue) : editTaxValue;
    if (!tradeIsDividend && (!Number.isFinite(editSharesValue) || editSharesValue <= 0 || !Number.isFinite(editPriceValue) || editPriceValue <= 0)) { setError("請輸入有效的股數和成交價"); return; }
    if (editingHolding?.market !== "US" && !tradeIsDividend && !Number.isInteger(editSharesValue)) { setError("台股股數請輸入整數"); return; }
    if (editingIsUs && (editTotal <= 0 || editFxValue <= 0)) { setError("請輸入實際台幣交割金額與有效匯率"); return; }
    if (tradeIsDividend && nativeAmount <= 0) { setError("股利金額需大於 0"); return; }
    if (![editFeeValue, editTaxValue, editNativeTaxValue].every((value) => Number.isFinite(value) && value >= 0)) { setError("費用／稅額需為大於或等於 0"); return; }
    setBusy(true);
    setError("");
    try {
      await updateStockTradeFeeAndPrice(editingTrade.id, {
        shares: tradeIsDividend ? 0 : editSharesValue,
        price: tradeIsDividend && editingIsUs ? nativeAmount : editPriceValue,
        fee: editingIsUs ? editFeeValue : feeTwd,
        tax: editingIsUs ? 0 : editTaxValue,
        fee_twd: feeTwd,
        tax_twd: taxTwd,
        total_amount: editTotal,
        native_amount: nativeAmount,
        native_fee: editingIsUs ? editFeeValue : feeTwd,
        native_tax: editingIsUs ? tradeIsDividend ? Number(editNativeTax || 0) : editTaxValue : editTaxValue,
        fx_rate: editingIsUs ? editFxValue : 1,
        funded_by_dividend: editFundedByDividend,
        trade_date: editDate,
        settlement_date: editSettlementDate,
        settlement_status: editSettled ? "settled" : "pending",
      });
      void runSync();
      show(`已更新交易紀錄，交易金額 ${formatMoney(editTotal, currency)}`, { variant: "success" });
      setEditingTrade(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "更新交易失敗"); }
    finally { setBusy(false); }
  }

  async function submitMarketPrice(event: FormEvent) {
    event.preventDefault();
    if (!marketHolding || !bookId) return;
    const rate = marketHolding.market === "US" ? Number(marketFx || 0) : 0;
    if (marketHolding.market === "US" && (!Number.isFinite(rate) || rate <= 0)) { setError("請輸入有效的 USD/TWD 匯率"); return; }
    setBusy(true);
    setError("");
    try {
      await updateStockMarketPrice(marketHolding.id, Number(marketPrice));
      if (marketHolding.market === "US") await updateStockUsdTwdRate(bookId, rate);
      void runSync();
      show("已更新股價與參考匯率", { variant: "success" });
      setMarketHolding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新股價失敗");
    } finally { setBusy(false); }
  }

  async function saveSchedule(event: FormEvent) {
    event.preventDefault();
    if (!scheduleHolding) return;
    const days = scheduleDays.split(/[，,\s]+/).filter(Boolean).map(Number);
    if (days.some((day) => !Number.isInteger(day) || day < 1 || day > 31)) { setError("日期請填 1 到 31，以逗號分隔"); return; }
    const budget = Number(scheduleBudget || 0);
    if (!Number.isFinite(budget) || budget < 0) { setError("每月預算需大於或等於 0"); return; }
    setBusy(true);
    try {
      await updateHolding(scheduleHolding.id, { buy_schedule_days: [...new Set(days)].sort((a, b) => a - b), monthly_budget: budget });
      void runSync();
      show("已儲存買進排程", { variant: "success" });
      setScheduleHolding(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "儲存排程失敗"); }
    finally { setBusy(false); }
  }

  const today = todayLocal();
  const thisMonth = today.slice(0, 7);
  const currentLastBuy = tradeHolding ? latestBuy(tradeHolding) : undefined;
  const scheduleAlerts = summary.positions.filter(({ holding }) => isTodayBuyDate(holding, today) && !trades.some((trade) => trade.holding_id === holding.id && trade.action === "buy" && trade.trade_date === today && !trade.deleted_at));

  return (
    <div className="space-y-3">
      {summary.positions.some((position) => position.holding.market === "US") ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
          <span className="text-xs text-[var(--muted)]">美股共用參考匯率</span>
          <span className="text-xs font-semibold tabular-nums text-[var(--ink)]">{usdTwdRate > 0 ? `USD/TWD ${usdTwdRate.toFixed(4)}` : "尚未設定"}</span>
        </div>
      ) : null}
      {scheduleAlerts.length ? <div className="rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 py-2 text-xs text-[#1D4ED8]">今日買進日：{scheduleAlerts.map(({ holding }) => holding.ticker || holding.name).join("、")}。買進已順延到今天（台灣時間）。</div> : null}
      <section className="grid grid-cols-2 gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3 text-center">
        <div><p className="text-[11px] text-[var(--muted)]">股票市值</p><p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.totalMarketValue, currency)}</p></div>
        <div><p className="text-[11px] text-[var(--muted)]">未實現損益</p><p className={`mt-1 text-sm font-semibold tabular-nums ${summary.unrealizedPnl < 0 ? "text-rose-700" : "text-emerald-700"}`}>{summary.unrealizedPnl > 0 ? "+" : ""}{formatMoney(summary.unrealizedPnl, currency)} ({summary.unrealizedPct.toFixed(2)}%)</p></div>
        <div><p className="text-[11px] text-[var(--muted)]">各檔持股</p><div className="mt-1 space-y-0.5 text-sm font-semibold tabular-nums text-[var(--ink)]">{summary.positions.map((position) => <p key={position.holding.id} className="flex justify-between gap-2"><span>{position.holding.ticker || position.holding.name}</span><span>{formatShares(position.shares)}</span></p>)}</div></div>
        <div><p className="text-[11px] text-[var(--muted)]">待交割買進</p><p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.pendingBuyTotal, currency)}</p></div>
      </section>
      <p className="text-[11px] leading-relaxed text-[var(--muted)]">台股依國泰零股費率估算，手續費可手動修正。美股以 USD 記錄、按實際台幣扣款及匯率計算台幣成本和損益；股價與匯率需手動更新。</p>
      <ul className="space-y-2">
        {summary.positions.map((position) => {
          const holding = position.holding;
          const isUsHolding = holding.market === "US";
          const monthlyBuys = trades.filter((trade) => trade.holding_id === holding.id && trade.action === "buy" && trade.trade_date.startsWith(thisMonth) && !trade.deleted_at);
          const monthlyTotal = monthlyBuys.reduce((sum, trade) => sum + trade.total_amount, 0);
          const expectedCount = holding.buy_schedule_days?.length ?? 0;
          const lastBuy = latestBuy(holding);
          return (
            <li key={holding.id} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0"><p className="truncate text-sm font-semibold text-[var(--ink)]">{holding.name}{holding.ticker && holding.ticker !== holding.name ? <span className="font-normal text-[var(--muted)]"> · {holding.ticker}</span> : null}</p><p className="mt-1 text-xs text-[var(--muted)]">{isUsHolding ? `${formatShares(position.shares)} 股 · 含費均價 ${formatStockPrice(position.avgCost, "USD")} USD (匯率 ${position.fxRate.toFixed(4)}) · 現價 ${formatStockPrice(position.currentPrice, "USD")} USD` : `${formatShares(position.shares)} · 含費均價 ${formatStockPrice(position.avgCost, "TWD")} · 現價 ${formatStockPrice(position.currentPrice, "TWD")}`}</p></div>
                <div className="shrink-0 text-right"><p className="text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(position.marketValue, currency)}</p><p className={`mt-1 text-xs tabular-nums ${position.unrealizedPnl < 0 ? "text-rose-700" : "text-emerald-700"}`}>{position.unrealizedPnl > 0 ? "+" : ""}{formatMoney(position.unrealizedPnl, currency)}</p></div>
              </div>
              {expectedCount || holding.monthly_budget ? <div className="mt-2 space-y-1"><div className="flex justify-between gap-2 text-[10px] text-[var(--muted)]"><span>本月已買 {monthlyBuys.length} / {expectedCount} 次</span><span>{formatMoney(monthlyTotal, currency)} / {formatMoney(holding.monthly_budget ?? 0, currency)}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-[#E8E3D8]"><div className="h-full rounded-full bg-[#5B9B81]" style={{ width: `${holding.monthly_budget ? Math.min(100, monthlyTotal / holding.monthly_budget * 100) : expectedCount ? Math.min(100, monthlyBuys.length / expectedCount * 100) : 0}%` }} /></div><p className="text-[10px] text-[var(--muted)]">排程日 {holding.buy_schedule_days?.join("、") || "未設定"}{isUsHolding ? " · 美股日期依券商扣款日" : " · 遇週末順延至週一"}</p></div> : null}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button className={softBlue} onClick={() => openTrade(holding, "buy")}>買進</button>
                <button className={softBlue} onClick={() => openTrade(holding, "sell")}>賣出</button>
                <button className={softGreen} onClick={() => openTrade(holding, "dividend")}>記股利</button>
                <button className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--muted)]" onClick={() => { setMarketHolding(holding); setMarketPrice(holding.market_price == null ? "" : roundStockPrice(holding.market_price).toFixed(2)); setMarketFx(String(usdTwdRate || "")); setError(""); }}>更新股價</button>
                <button className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--muted)]" onClick={() => { setScheduleHolding(holding); setScheduleDays(holding.buy_schedule_days?.join(", ") ?? ""); setScheduleBudget(String(holding.monthly_budget ?? "")); setError(""); }}>排程／預算</button>
              </div>
              {lastBuy ? <p className="mt-1 text-[10px] text-[var(--muted)]">上次買進 {lastBuy.trade_date} · {formatShares(lastBuy.shares)} 股 × {formatStockPrice(lastBuy.price, isUsHolding ? "USD" : "TWD")}</p> : null}
            </li>
          );
        })}
      </ul>
      {summary.pendingTrades.length ? <section className="space-y-2"><h3 className="text-xs font-semibold text-[var(--muted)]">待交割</h3>{summary.pendingTrades.map((trade) => { const holding = holdings.find((row) => row.id === trade.holding_id); return <div key={trade.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2"><div className="min-w-0"><p className="truncate text-xs font-medium text-[var(--ink)]">{holding?.ticker || holding?.name} · {trade.action === "buy" ? "買進" : "賣出"} {formatMoney(trade.total_amount, currency)}</p><p className="mt-0.5 text-[10px] text-[var(--muted)]">{settlementHint(trade, today)}</p></div><div className="flex shrink-0 gap-1"><button className={softBlue} onClick={() => openEditTrade(trade)}>編輯</button><button className={softBlue} onClick={() => void markSettled(trade.id)}>已交割</button></div></div>; })}</section> : null}
      {unfilledDca.length ? <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3"><div><h3 className="text-xs font-semibold text-[#1D4ED8]">定期定額待補成交股數</h3><p className="mt-0.5 text-[10px] leading-relaxed text-[#475569]">固定扣款已移入股票資產；成交後補記股數、價格及實際台幣金額，不會重複扣款。</p></div>{unfilledDca.map((transaction) => { const holding = holdings.find((row) => row.id === transaction.target_holding_id); return holding ? <div key={transaction.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-white px-3 py-2"><div className="min-w-0"><p className="truncate text-xs font-medium text-[var(--ink)]">{transaction.date} · {holding.name}</p><p className="text-[10px] text-[var(--muted)]">已轉入 {formatMoney(transaction.amount, currency)} · {transaction.note}</p></div><button className={softBlue} onClick={() => openDcaFill(holding, transaction.id, transaction.date)}>補記成交</button></div> : null; })}</section> : null}
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold text-[var(--muted)]">{showAllTrades ? "全部交易" : "最近交易"}</h3>{trades.length > 8 ? <button className="text-xs font-medium text-[#2563EB]" onClick={() => setShowAllTrades((value) => !value)}>{showAllTrades ? "收合" : `查看全部 ${trades.length} 筆`}</button> : null}</div>
        {(showAllTrades ? trades : trades.slice(0, 8)).map((trade) => { const holding = holdings.find((row) => row.id === trade.holding_id); const tradeCurrency = holding?.market === "US" ? "USD" : "TWD"; return <div key={trade.id} className="flex items-center justify-between gap-2 border-b border-[var(--line)] py-2 text-xs"><span className="min-w-0 truncate text-[var(--muted)]">{trade.trade_date} · {holding?.ticker || holding?.name} · {trade.action === "buy" ? "買進" : trade.action === "sell" ? "賣出" : "股利"} {trade.action !== "dividend" ? `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, tradeCurrency)}${tradeCurrency === "USD" ? " USD" : ""}` : ""}{trade.funded_by_dividend ? " · 股息再投入" : ""} · {formatMoney(trade.total_amount, currency)}</span><button className={softBlue} onClick={() => openEditTrade(trade)}>編輯</button></div>; })}
      </section>

      <BottomSheet open={Boolean(tradeHolding)} onClose={() => setTradeHolding(null)} title={`${action === "buy" ? "買進" : action === "sell" ? "賣出" : "記錄股利"}${tradeHolding ? ` · ${tradeHolding.name}` : ""}`} description={isUs ? "美股價格以 USD 輸入，實際扣款／入帳以 TWD 記錄。" : action === "buy" ? "買進先從台幣存款預扣，台股一般於 T+2 交割。" : "依成交通知輸入成交價、費用與日期。"}>
        {tradeHolding ? <form onSubmit={(event) => void submitTrade(event)} className="space-y-3">
          {isUs && action === "buy" ? <div className="grid grid-cols-2 gap-2">{([ ["usd", "申購 USD"], ["shares", "成交股數"] ] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setTradeMode(value)} className={`min-h-10 rounded-xl border text-xs font-medium ${tradeMode === value ? "border-[#A7DCC7] bg-[#E9F5F0] text-[#08785C]" : "border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]"}`}>{label}</button>)}</div> : null}
          {isUs && action === "buy" && tradeMode === "usd" ? <label className="block text-xs text-[var(--muted)]">申購美金金額<input type="number" min="0.01" step="0.01" value={usdAmount} onChange={(event) => setUsdAmount(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">{isUs && action === "buy" && tradeMode === "usd" ? "換算成交股數" : "成交股數"}<input required type="number" min={isUs ? "0.00001" : "1"} step={isUs ? "0.00001" : "1"} value={isUs && action === "buy" && tradeMode === "usd" ? numericShares || "" : shares} readOnly={isUs && action === "buy" && tradeMode === "usd"} onChange={(event) => setShares(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="text-xs text-[var(--muted)]">成交單價（{isUs ? "USD" : "TWD"}）<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label></div> : !isUs ? <label className="block text-xs text-[var(--muted)]">股利金額（TWD）<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {isUs && action === "dividend" ? <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3"><label className="block text-xs text-[var(--muted)]">美金稅前股息（USD）<input type="number" min="0.01" step="0.01" value={dividendGrossUsd} onChange={(event) => setDividendGrossUsd(event.target.value)} className={`${fieldClass} mt-1`} /></label><p className="text-xs text-[var(--muted)]">預扣稅 30%：{formatUsd(usWithholding)} · 稅後實領 {formatUsd(Math.max(0, nativeGross - usWithholding))}</p></div> : null}
          {isUs ? <div className="space-y-1"><label className="block text-xs text-[var(--muted)]">實際{action === "sell" || action === "dividend" ? "入帳" : "扣款"}台幣金額（TWD）<input required type="number" min="0.01" step="0.01" placeholder={estimatedTwd ? estimatedTwd.toFixed(2) : "請輸入對帳實際金額"} value={actualTwd} onChange={(event) => setActualTwd(event.target.value)} className={`${fieldClass} mt-1`} /></label>{estimatedTwd > 0 && !actualTwd ? <button type="button" className="text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(estimatedTwd.toFixed(2))}>帶入參考匯率試算 {formatMoney(estimatedTwd, currency)}</button> : null}</div> : null}
          {!sourceTransactionId ? <label className="block text-xs text-[var(--muted)]">台幣交割存款<select value={bankId} onChange={(event) => setBankId(event.target.value)} className={`${fieldClass} mt-1`}>{bankHoldings.map((bank) => <option key={bank.id} value={bank.id}>{bank.name}（餘額 {formatMoney(bank.amount, currency)}）</option>)}</select></label> : <p className="rounded-xl bg-[#F0F7FF] px-3 py-2 text-xs text-[#1D4ED8]">已從定期定額移入台幣資產，這次補記不會重複扣款。</p>}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">{isUs ? "手續費（USD）" : "估算手續費（TWD）"}<input type="number" min="0" step={isUs ? "0.01" : "1"} value={fee === "" ? feeEstimate || "" : fee} onChange={(event) => setFee(event.target.value)} className={`${fieldClass} mt-1`} /></label>{action === "sell" ? <label className="text-xs text-[var(--muted)]">{isUs ? "證交稅（USD）" : "估算證交稅（TWD）"}<input type="number" min="0" step={isUs ? "0.01" : "1"} value={tax === "" ? taxEstimate || "" : tax} onChange={(event) => setTax(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          {action === "buy" && !sourceTransactionId ? <>{!isUs ? <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{Math.round(numericShares * priceValue) <= TAIWAN_ONE_DOLLAR_FEE_LIMIT ? `成交金額 ${formatMoney(Math.round(numericShares * priceValue), currency)}，在 ${formatMoney(TAIWAN_ONE_DOLLAR_FEE_LIMIT, currency)} 內，鎖定 1 元手續費；距上限剩 ${formatMoney(Math.max(0, TAIWAN_ONE_DOLLAR_FEE_LIMIT - Math.round(numericShares * priceValue)), currency)}。` : "超過 5,012 元，依 0.1425% × 2.8 無條件捨去估算；仍可按對帳單修正。"}</p> : null}<label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={fundedByDividend} onChange={(event) => setFundedByDividend(event.target.checked)} />使用股息再投入</label></> : null}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交日期<input required type="date" value={date} onChange={(event) => { setDate(event.target.value); setSettlementDate(defaultSettlementDate(event.target.value)); }} className={`${fieldClass} mt-1`} /></label>{!isUs ? <label className="text-xs text-[var(--muted)]">預計交割日<input required type="date" value={settlementDate} onChange={(event) => setSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          {action !== "dividend" && !isUs ? <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={settled} onChange={(event) => setSettled(event.target.checked)} />已交割</label> : null}
          <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{isUs ? `實際 USD/TWD ${effectiveFx > 0 ? effectiveFx.toFixed(6) : "待輸入"} · ` : "台幣"}{action === "dividend" ? "入帳" : action === "buy" ? "預扣／扣款" : "賣出入帳"} <strong className="text-[var(--ink)]">{formatMoney(tradeTotal, currency)}</strong>{isUs && action === "dividend" ? ` · 稅後 ${formatUsd(Math.max(0, nativeGross - usWithholding))}` : ""}</div>
          {action === "buy" ? <div className="flex flex-wrap gap-2"><button type="button" className={softBlue} onClick={() => { if (currentLastBuy) setShares(String(currentLastBuy.shares)); if (isUs) setTradeMode("shares"); }}>帶入上次股數{currentLastBuy ? ` ${formatShares(currentLastBuy.shares)}` : ""}</button><button type="button" className={softBlue} onClick={() => { const currentPrice = tradeHolding.market_price ?? currentLastBuy?.price; if (currentPrice != null) setPrice(roundStockPrice(currentPrice).toFixed(2)); }}>自動帶入目前現價</button></div> : null}
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] text-sm font-semibold text-[#15803D]">{busy ? "儲存中…" : "儲存交易"}</button>
        </form> : null}
      </BottomSheet>

      <BottomSheet open={Boolean(marketHolding)} onClose={() => setMarketHolding(null)} title={`更新股價${marketHolding ? ` · ${marketHolding.name}` : ""}`}>
        <form onSubmit={(event) => void submitMarketPrice(event)} className="space-y-3"><label className="block text-xs text-[var(--muted)]">最新現價（{marketHolding?.market === "US" ? "USD" : "TWD"}）<input autoFocus required type="number" min="0.01" step="0.01" value={marketPrice} onChange={(event) => setMarketPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label>{marketHolding?.market === "US" ? <label className="block text-xs text-[var(--muted)]">全帳本共用 USD/TWD 參考匯率<input required type="number" min="0.000001" step="0.000001" value={marketFx} onChange={(event) => setMarketFx(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}{error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]">更新股價／匯率</button></form>
      </BottomSheet>

      <BottomSheet open={Boolean(scheduleHolding)} onClose={() => setScheduleHolding(null)} title={`買進排程${scheduleHolding ? ` · ${scheduleHolding.name}` : ""}`}>
        <form onSubmit={(event) => void saveSchedule(event)} className="space-y-3"><label className="block text-xs text-[var(--muted)]">每月買進日（逗號分隔）<input inputMode="numeric" placeholder="1, 6, 11, 16, 21, 26" value={scheduleDays} onChange={(event) => setScheduleDays(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="block text-xs text-[var(--muted)]">每月目標投入預算（TWD）<input type="number" min="0" step="1" value={scheduleBudget} onChange={(event) => setScheduleBudget(event.target.value)} className={`${fieldClass} mt-1`} /></label><p className="text-xs text-[var(--muted)]">台股遇週末順延至下週一；買進日會在股票頁提示。本月進度按成交筆數與實際台幣投入計算。</p>{error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBD0] bg-[#E9F5F0] text-sm font-semibold text-[#08785C]">儲存排程</button></form>
      </BottomSheet>

      <BottomSheet open={Boolean(editingTrade)} onClose={() => setEditingTrade(null)} title={`編輯交易${editingTrade ? ` · ${editingHolding?.ticker || editingHolding?.name || "股票"}` : ""}`} description="修改後會重算該檔持股、成本與損益；台幣交割金額差額也會回補或扣回存款。">
        {editingTrade ? <form onSubmit={(event) => void submitTradeEdit(event)} className="space-y-3">
          {editingTrade.action === "dividend" ? editingIsUs ? <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3"><label className="block text-xs text-[var(--muted)]">美金稅前股息（USD）<input type="number" min="0.01" step="0.01" value={editNativeAmount} onChange={(event) => setEditNativeAmount(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="block text-xs text-[var(--muted)]">美股預扣稅（USD）<input type="number" min="0" step="0.01" value={editNativeTax} onChange={(event) => setEditNativeTax(event.target.value)} className={`${fieldClass} mt-1`} /></label><p className="text-xs text-[var(--muted)]">稅後 USD {formatUsd(Math.max(0, Number(editNativeAmount || 0) - editNativeTaxValue))}</p></div> : <label className="block text-xs text-[var(--muted)]">股利金額（TWD）<input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label> : <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交股數<input type="number" min={editingIsUs ? "0.00001" : "1"} step={editingIsUs ? "0.00001" : "1"} value={editShares} onChange={(event) => setEditShares(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="text-xs text-[var(--muted)]">成交單價（{editingIsUs ? "USD" : "TWD"}）<input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label></div>}
          {editingIsUs ? <label className="block text-xs text-[var(--muted)]">實際台幣{editingTrade.action === "sell" || editingTrade.action === "dividend" ? "入帳" : "扣款"}金額（TWD）<input type="number" min="0.01" step="0.01" value={editActualTwd} onChange={(event) => setEditActualTwd(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {editingTrade.action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">實際手續費（{editingIsUs ? "USD" : "TWD"}）<input type="number" min="0" step={editingIsUs ? "0.01" : "1"} value={editFee} onChange={(event) => setEditFee(event.target.value)} className={`${fieldClass} mt-1`} /></label>{editingTrade.action === "sell" ? <label className="text-xs text-[var(--muted)]">{editingIsUs ? "證交稅（USD）" : "證交稅（TWD）"}<input type="number" min="0" step={editingIsUs ? "0.01" : "1"} value={editTax} onChange={(event) => setEditTax(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交日期<input type="date" required value={editDate} onChange={(event) => setEditDate(event.target.value)} className={`${fieldClass} mt-1`} /></label>{editingTrade.action !== "dividend" ? <label className="text-xs text-[var(--muted)]">交割日期<input type="date" value={editSettlementDate} onChange={(event) => setEditSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div>
          {editingTrade.action !== "dividend" ? <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={editSettled} onChange={(event) => setEditSettled(event.target.checked)} />已交割</label> : null}
          {editingTrade.action === "buy" ? <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={editFundedByDividend} onChange={(event) => setEditFundedByDividend(event.target.checked)} />使用股息再投入</label> : null}
          <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{editingIsUs ? `隱含 USD/TWD ${editFxValue > 0 ? editFxValue.toFixed(6) : "—"} · ` : "更新後台幣金額 "}<strong className="text-[var(--ink)]">{formatMoney(editTotal, currency)}</strong>{editingIsUs ? ` · 匯率換算手續費 ${formatMoney(editFeeValue * editFxValue, currency)}` : ""}</p>
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]">{busy ? "儲存中…" : "儲存交易修改"}</button>
        </form> : null}
      </BottomSheet>
    </div>
  );
}
