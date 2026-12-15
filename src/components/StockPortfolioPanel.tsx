"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useStockTrades, useTransactionsBetween } from "@/lib/hooks/useLedgerData";
import {
  createStockTrade,
  settleStockTrade,
  updateStockTradeFeeAndPrice,
  updateStockUsdTwdRate,
} from "@/lib/db/stock-trades";
import {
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
  summarizeStockPortfolio,
  summarizeStockStatement,
  taiwanStockGrossAmount,
  TAIWAN_ONE_DOLLAR_FEE_LIMIT,
} from "@/lib/stocks";
import { formatMoney, shiftYearMonth, todayLocal } from "@/lib/format";
import { roundMoney } from "@/lib/calculator";
import { groupStockSettlementTrades } from "@/lib/stock-settlement-movements";
import { useToast } from "@/components/ToastProvider";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTrade, StockTradeAction } from "@/lib/types";

const fieldClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums text-[var(--ink)]";
const softBlue = "min-h-10 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95";
const softRose = "min-h-10 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 text-xs font-semibold text-[#BE123C] transition hover:bg-[#FFE4E6] active:scale-95";
const softGreen = "min-h-10 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#16A34A] transition hover:bg-[#DCFCE7] active:scale-95";

function shiftMonthKey(monthKey: string, delta: number) {
  const next = shiftYearMonth(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), delta);
  return `${next.year}-${String(next.month).padStart(2, "0")}`;
}

function shortDate(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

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
  const isSell = trade.action === "sell";
  const actionLabel = isBuy ? "買進" : isSell ? "賣出" : "股利";
  const actionStyle = isBuy
    ? "border-[#BFDBFE] bg-[#F0F7FF] text-[#2563EB]"
    : isSell
      ? "border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]"
      : "border-[#BBF7D0] bg-[#F0FDF4] text-[#16A34A]";
  const pending = trade.action !== "dividend" && trade.settlement_status === "pending";
  const sub = [
    trade.action !== "dividend"
      ? `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, tradeCurrency)}${tradeCurrency === "USD" ? " USD" : ""}`
      : "現金股利",
    pending ? `${shortDate(trade.settlement_date ?? trade.trade_date)} 交割` : "",
    trade.funded_by_dividend ? "股息再投入" : "",
  ].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={() => onOpen(trade)}
      aria-label={`編輯 ${trade.trade_date} ${holding?.ticker || holding?.name || "股票"} ${actionLabel}`}
      className="flex w-full items-center gap-3 border-b border-[var(--line)] px-3 py-2.5 text-left last:border-b-0 transition hover:bg-white active:bg-white"
    >
      <span className="w-9 shrink-0 text-xs tabular-nums text-[var(--muted)]">{shortDate(trade.trade_date)}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-medium text-[var(--ink)]">{holding?.ticker || holding?.name || "股票"}</span>
          <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${actionStyle}`}>{actionLabel}</span>
          {pending ? <span className="shrink-0 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#B45309]">待交割</span> : null}
        </span>
        <span className="mt-0.5 block truncate text-[11px] tabular-nums text-[var(--muted)]">{sub}</span>
      </span>
      <span className={`shrink-0 text-sm font-semibold tabular-nums ${isBuy ? "text-[var(--ink)]" : "text-emerald-700"}`}>
        {isBuy ? "−" : "+"}{formatMoney(trade.total_amount, currency)}
      </span>
    </button>
  );
}

function defaultFundingHoldingId(bankHoldings: Holding[]) {
  return bankHoldings.find((holding) => /國泰/.test(`${holding.name}${holding.institution}`))?.id
    ?? bankHoldings[0]?.id
    ?? "";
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
  const pendingMovements = useMemo(
    () => groupStockSettlementTrades(trades, holdings, "pending")
      .sort((a, b) => a.date.localeCompare(b.date)),
    [holdings, trades],
  );
  const unfundedPending = useMemo(
    () => trades.filter((trade) =>
      trade.action !== "dividend" &&
      trade.settlement_status === "pending" &&
      !trade.bank_holding_id &&
      !trade.source_tx_id,
    ),
    [trades],
  );

  const [tradeHolding, setTradeHolding] = useState<Holding | null>(null);
  const [action, setAction] = useState<StockTradeAction>("buy");
  const [tradeMode, setTradeMode] = useState<"usd" | "shares">("usd");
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
  const currentMonth = todayLocal().slice(0, 7);
  const [statementMonth, setStatementMonth] = useState(currentMonth);
  const statement = useMemo(() => summarizeStockStatement(trades, statementMonth), [trades, statementMonth]);
  const firstTradeMonth = trades.at(-1)?.trade_date.slice(0, 7) ?? currentMonth;
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [tax, setTax] = useState("");
  const [usdAmount, setUsdAmount] = useState("600");
  const [actualTwd, setActualTwd] = useState("");
  const [dividendGrossUsd, setDividendGrossUsd] = useState("");
  const [date, setDate] = useState(todayLocal());
  const [settlementDate, setSettlementDate] = useState(defaultSettlementDate(todayLocal()));
  const [bankId, setBankId] = useState(() => defaultFundingHoldingId(bankHoldings));
  const [busy, setBusy] = useState(false);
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
      : estimateTaiwanStockFee(taiwanStockGrossAmount(enteredShares, priceValue), { discount: 0.28, minFee: 1 });
  const taxEstimate = tradeHolding && action === "sell" && !isUs
    ? estimateTaiwanStockTax(taiwanStockGrossAmount(enteredShares, priceValue), isEtfTicker(tradeHolding.ticker || tradeHolding.name))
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
    setTradeHolding(holding);
    setAction(nextAction);
    setTradeMode("usd");
    setShares(nextAction === "buy" ? String(previous?.shares ?? "") : "");
    setPrice("");
    setFee("");
    setTax("");
    setUsdAmount("600");
    setActualTwd("");
    setDividendGrossUsd("");
    setDate(todayLocal());
    setSettlementDate(defaultSettlementDate(todayLocal()));
    setBankId(defaultFundingHoldingId(bankHoldings));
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
        settlement_status: action === "dividend" || isUs || settlementDate <= todayLocal() ? "settled" : "pending",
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
      const trade = trades.find((item) => item.id === tradeId);
      await settleStockTrade(tradeId, trade?.bank_holding_id ? undefined : defaultFundingHoldingId(bankHoldings));
      void runSync();
      show("已標記交割完成", { variant: "success" });
    } catch (cause) {
      show(cause instanceof Error ? cause.message : "更新交割狀態失敗", { variant: "error" });
    }
  }

  const openEditTrade = useCallback((trade: StockTrade) => {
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
  }, [book, holdings]);

  useEffect(() => {
    const tradeId = new URLSearchParams(window.location.search).get("editStockTrade");
    if (!tradeId) return;
    const trade = trades.find((row) => row.id === tradeId);
    if (!trade) return;
    const frame = window.requestAnimationFrame(() => openEditTrade(trade));
    const url = new URL(window.location.href);
    url.searchParams.delete("editStockTrade");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    // Keep the edit flow inside this panel so movement links can open it directly.
    return () => window.cancelAnimationFrame(frame);
  }, [trades, holdings, openEditTrade]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const holdingId = params.get("buyStock");
    if (!holdingId) return;
    const holding = holdings.find((row) => row.id === holdingId);
    if (!holding) return;
    const requested = params.get("date") ?? "";
    const tradeDate = /^\d{4}-\d{2}-\d{2}$/.test(requested) && requested <= todayLocal() ? requested : todayLocal();
    const url = new URL(window.location.href);
    url.searchParams.delete("buyStock");
    url.searchParams.delete("date");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    const frame = window.requestAnimationFrame(() => {
      openTrade(holding, "buy");
      setDate(tradeDate);
      setSettlementDate(defaultSettlementDate(tradeDate));
    });
    return () => window.cancelAnimationFrame(frame);
    // openTrade only reads current props; run once when holdings are available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings]);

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
      const settleAfterSave = editSettled && editingTrade.settlement_status === "pending" && !editingTrade.bank_holding_id && !editingTrade.source_tx_id;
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
        settlement_status: settleAfterSave ? "pending" : editSettled ? "settled" : "pending",
      });
      if (settleAfterSave) {
        await settleStockTrade(editingTrade.id, defaultFundingHoldingId(bankHoldings));
      }
      void runSync();
      show(`已更新交易紀錄，交易金額 ${formatMoney(editTotal, currency)}`, { variant: "success" });
      setEditingTrade(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "更新交易失敗"); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {summary.positions.map((position) => {
          const holding = position.holding;
          return (
            <li key={holding.id} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[var(--ink)]">{holding.name}{holding.ticker && holding.ticker !== holding.name ? <span className="font-normal text-[var(--muted)]"> · {holding.ticker}</span> : null}</p>
                  <p className="mt-1 text-xs tabular-nums text-[var(--muted)]">{formatShares(position.shares)}{position.shares > 0 && position.avgCost > 0 ? ` · 均價 ${formatMoney(position.avgCost, currency)}` : ""}</p>
                </div>
                <div className="shrink-0 text-right"><p className="text-[10px] text-[var(--muted)]">投入成本</p><p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(position.costBasis, currency)}</p></div>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                <button className={softBlue} onClick={() => openTrade(holding, "buy")}>買進</button>
                <button className={softRose} onClick={() => openTrade(holding, "sell")}>賣出</button>
                <button className={softGreen} onClick={() => openTrade(holding, "dividend")}>股利</button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="px-1 text-[11px] leading-relaxed text-[var(--muted)]">股票不計入流動資金。待交割金額先從可用資金保留，交割日到了會自動從存款扣款／入帳。</p>
      {unfilledDca.length ? <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3"><div><h3 className="text-xs font-semibold text-[#1D4ED8]">定期定額待補成交股數</h3><p className="mt-0.5 text-[10px] leading-relaxed text-[#475569]">固定扣款已移入股票資產；成交後補記股數、價格及實際台幣金額，不會重複扣款。</p></div>{unfilledDca.map((transaction) => { const holding = holdings.find((row) => row.id === transaction.target_holding_id); return holding ? <div key={transaction.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-white px-3 py-2"><div className="min-w-0"><p className="truncate text-xs font-medium text-[var(--ink)]">{transaction.date} · {holding.name}</p><p className="text-[10px] text-[var(--muted)]">已轉入 {formatMoney(transaction.amount, currency)} · {transaction.note}</p></div><button className={softBlue} onClick={() => openDcaFill(holding, transaction.id, transaction.date)}>補記成交</button></div> : null; })}</section> : null}
      {pendingMovements.length > 0 || unfundedPending.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3" aria-label="待交割">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#1D4ED8]">待交割</h3>
            <p className="text-[10px] text-[#475569]">到交割日自動入帳</p>
          </div>
          {pendingMovements.map((movement) => (
            <div key={movement.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[var(--ink)]">{shortDate(movement.date)} · {movement.title}</p>
                <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">{movement.detail}</p>
              </div>
              <p className={`shrink-0 text-sm font-semibold tabular-nums ${movement.direction === "in" ? "text-emerald-700" : "text-rose-700"}`}>
                {movement.amount === 0 ? "±" : movement.direction === "in" ? "+" : "−"}{formatMoney(movement.amount, currency)}
              </p>
            </div>
          ))}
          {unfundedPending.map((trade) => {
            const holding = holdings.find((row) => row.id === trade.holding_id);
            return (
              <div key={trade.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--ink)]">{shortDate(trade.settlement_date ?? trade.trade_date)} · {holding?.ticker || holding?.name} {trade.action === "sell" ? "賣出" : "買進"}</p>
                  <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">還沒選扣款存款 · {formatMoney(trade.total_amount, currency)}</p>
                </div>
                <button className={softBlue} onClick={() => void markSettled(trade.id)}>從國泰交割</button>
              </div>
            );
          })}
        </section>
      ) : null}

      <section className="space-y-2" aria-label="對帳單">
        <div className="flex items-center justify-between gap-2 px-1">
          <h3 className="text-xs font-semibold text-[var(--muted)]">對帳單</h3>
          <div className="flex items-center gap-1">
            <button type="button" aria-label="上個月" disabled={statementMonth <= firstTradeMonth} onClick={() => setStatementMonth((value) => shiftMonthKey(value, -1))} className="flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] disabled:opacity-35">‹</button>
            <button type="button" onClick={() => setStatementMonth(currentMonth)} className="min-h-9 min-w-[5.5rem] rounded-lg px-2 text-xs font-semibold tabular-nums text-[var(--ink)]">{statementMonth === currentMonth ? "本月" : `${Number(statementMonth.slice(0, 4))}/${Number(statementMonth.slice(5, 7))}`}</button>
            <button type="button" aria-label="下個月" disabled={statementMonth >= currentMonth} onClick={() => setStatementMonth((value) => shiftMonthKey(value, 1))} className="flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] disabled:opacity-35">›</button>
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
          <p className="text-[11px] text-[var(--muted)]">淨收付金額</p>
          <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${statement.net > 0 ? "text-emerald-700" : "text-[var(--ink)]"}`}>{statement.net > 0 ? "+" : statement.net < 0 ? "−" : ""}{formatMoney(Math.abs(statement.net), currency)}</p>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-[var(--line)] pt-2.5 text-xs">
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">總付（買進）</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.paid, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">總收（賣出＋股利）</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.received, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">手續費</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.fees, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">交易稅</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.taxes, currency)}</dd></div>
          </dl>
        </div>
        {statement.trades.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-6 text-center text-xs text-[var(--muted)]">{trades.length === 0 ? "還沒有交易。按上方「買進」記第一筆。" : "這個月沒有交易。"}</p>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
            {statement.trades.map((trade) => <TradeRow key={trade.id} trade={trade} holding={holdings.find((row) => row.id === trade.holding_id)} currency={currency} onOpen={openEditTrade} />)}
          </div>
        )}
      </section>

      <BottomSheet open={Boolean(tradeHolding)} onClose={() => setTradeHolding(null)} title={`${action === "buy" ? "買進" : action === "sell" ? "賣出" : "記錄股利"}${tradeHolding ? ` · ${tradeHolding.name}` : ""}`} description={isUs ? "美股價格以 USD 輸入，實際扣款／入帳以 TWD 記錄。" : action === "buy" ? "買進款先從可用流動資金保留，台股一般於 T+2 從國泰活存扣款。" : "依成交通知輸入成交價、費用與日期。"}>
        {tradeHolding ? <form onSubmit={(event) => void submitTrade(event)} className="space-y-3">
          {isUs && action === "buy" ? <div className="grid grid-cols-2 gap-2">{([ ["usd", "申購 USD"], ["shares", "成交股數"] ] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setTradeMode(value)} className={`min-h-10 rounded-xl border text-xs font-medium ${tradeMode === value ? "border-[#A7DCC7] bg-[#E9F5F0] text-[#08785C]" : "border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]"}`}>{label}</button>)}</div> : null}
          {isUs && action === "buy" && tradeMode === "usd" ? <label className="block text-xs text-[var(--muted)]">申購美金金額<input type="number" min="0.01" step="0.01" value={usdAmount} onChange={(event) => setUsdAmount(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">{isUs && action === "buy" && tradeMode === "usd" ? "換算成交股數" : "成交股數"}<input required type="number" min={isUs ? "0.00001" : "1"} step={isUs ? "0.00001" : "1"} value={isUs && action === "buy" && tradeMode === "usd" ? numericShares || "" : shares} readOnly={isUs && action === "buy" && tradeMode === "usd"} onChange={(event) => setShares(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="text-xs text-[var(--muted)]">成交單價（{isUs ? "USD" : "TWD"}）<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label></div> : !isUs ? <label className="block text-xs text-[var(--muted)]">股利金額（TWD）<input required type="number" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {isUs && action === "dividend" ? <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3"><label className="block text-xs text-[var(--muted)]">美金稅前股息（USD）<input type="number" min="0.01" step="0.01" value={dividendGrossUsd} onChange={(event) => setDividendGrossUsd(event.target.value)} className={`${fieldClass} mt-1`} /></label><p className="text-xs text-[var(--muted)]">預扣稅 30%：{formatUsd(usWithholding)} · 稅後實領 {formatUsd(Math.max(0, nativeGross - usWithholding))}</p></div> : null}
          {isUs ? <div className="space-y-1"><label className="block text-xs text-[var(--muted)]">實際{action === "sell" || action === "dividend" ? "入帳" : "扣款"}台幣金額（TWD）<input required type="number" min="0.01" step="0.01" placeholder={estimatedTwd ? estimatedTwd.toFixed(2) : "請輸入對帳實際金額"} value={actualTwd} onChange={(event) => setActualTwd(event.target.value)} className={`${fieldClass} mt-1`} /></label>{estimatedTwd > 0 && !actualTwd ? <button type="button" className="text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(estimatedTwd.toFixed(2))}>帶入參考匯率試算 {formatMoney(estimatedTwd, currency)}</button> : null}</div> : null}
          {!sourceTransactionId ? <label className="block text-xs text-[var(--muted)]">台幣交割存款<select value={bankId} onChange={(event) => setBankId(event.target.value)} className={`${fieldClass} mt-1`}>{bankHoldings.map((bank) => <option key={bank.id} value={bank.id}>{bank.name}（餘額 {formatMoney(bank.amount, currency)}）</option>)}</select></label> : <p className="rounded-xl bg-[#F0F7FF] px-3 py-2 text-xs text-[#1D4ED8]">已從定期定額移入台幣資產，這次補記不會重複扣款。</p>}
          {action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">{isUs ? "手續費（USD）" : "估算手續費（TWD）"}<input type="number" min="0" step={isUs ? "0.01" : "1"} value={fee === "" ? feeEstimate || "" : fee} onChange={(event) => setFee(event.target.value)} className={`${fieldClass} mt-1`} /></label>{action === "sell" ? <label className="text-xs text-[var(--muted)]">{isUs ? "證交稅（USD）" : "估算證交稅（TWD）"}<input type="number" min="0" step={isUs ? "0.01" : "1"} value={tax === "" ? taxEstimate || "" : tax} onChange={(event) => setTax(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          {action === "buy" && !sourceTransactionId ? <>{!isUs ? <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{numericShares > 0 && priceValue > 0 ? `${numericShares} × ${formatStockPrice(priceValue, currency)} = ${(numericShares * priceValue).toFixed(2)}，台幣成交本金取整為 ${formatMoney(taiwanStockGrossAmount(numericShares, priceValue), currency)}。${taiwanStockGrossAmount(numericShares, priceValue) <= TAIWAN_ONE_DOLLAR_FEE_LIMIT ? `在 ${formatMoney(TAIWAN_ONE_DOLLAR_FEE_LIMIT, currency)} 內，鎖定 1 元手續費；距上限剩 ${formatMoney(Math.max(0, TAIWAN_ONE_DOLLAR_FEE_LIMIT - taiwanStockGrossAmount(numericShares, priceValue)), currency)}。` : "手續費依 0.1425% × 2.8 無條件捨去估算；仍可按對帳單修正。"}` : `台幣成交本金以股數 × 單價計算，元以下捨去；手續費可按對帳單修正。`}</p> : null}<label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={fundedByDividend} onChange={(event) => setFundedByDividend(event.target.checked)} />使用股息再投入</label></> : null}
          <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">{action === "dividend" ? "入帳日期" : "成交日期"}<input required type="date" max={todayLocal()} value={date} onChange={(event) => { setDate(event.target.value); setSettlementDate(defaultSettlementDate(event.target.value)); }} className={`${fieldClass} mt-1`} /></label>{action !== "dividend" && !isUs ? <label className="text-xs text-[var(--muted)]">交割日（T+2）<input required type="date" value={settlementDate} onChange={(event) => setSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div>
          {action !== "dividend" && !isUs ? <p className="px-1 text-[11px] leading-relaxed text-[var(--muted)]">{settlementDate <= todayLocal() ? "交割日已到，儲存後直接更新存款。" : `${shortDate(settlementDate)} 交割日會自動${action === "sell" ? "入帳" : "扣款"}，之前先從可用資金保留。`}</p> : null}
          <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{isUs ? `實際 USD/TWD ${effectiveFx > 0 ? effectiveFx.toFixed(6) : "待輸入"} · ` : "台幣"}{action === "dividend" ? "入帳" : action === "buy" ? "預扣／扣款" : "賣出入帳"} <strong className="text-[var(--ink)]">{formatMoney(tradeTotal, currency)}</strong>{isUs && action === "dividend" ? ` · 稅後 ${formatUsd(Math.max(0, nativeGross - usWithholding))}` : ""}</div>
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] text-sm font-semibold text-[#15803D]">{busy ? "儲存中…" : "儲存交易"}</button>
        </form> : null}
      </BottomSheet>

      <BottomSheet open={Boolean(editingTrade)} onClose={() => setEditingTrade(null)} title={`編輯交易${editingTrade ? ` · ${editingHolding?.ticker || editingHolding?.name || "股票"}` : ""}`} description="修改後會重算該檔持股、成本與損益；台幣交割金額差額也會回補或扣回存款。">
        {editingTrade ? <form onSubmit={(event) => void submitTradeEdit(event)} className="space-y-3">
          {editingTrade.action === "dividend" ? editingIsUs ? <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3"><label className="block text-xs text-[var(--muted)]">美金稅前股息（USD）<input type="number" min="0.01" step="0.01" value={editNativeAmount} onChange={(event) => setEditNativeAmount(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="block text-xs text-[var(--muted)]">美股預扣稅（USD）<input type="number" min="0" step="0.01" value={editNativeTax} onChange={(event) => setEditNativeTax(event.target.value)} className={`${fieldClass} mt-1`} /></label><p className="text-xs text-[var(--muted)]">稅後 USD {formatUsd(Math.max(0, Number(editNativeAmount || 0) - editNativeTaxValue))}</p></div> : <label className="block text-xs text-[var(--muted)]">股利金額（TWD）<input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label> : <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交股數<input type="number" min={editingIsUs ? "0.00001" : "1"} step={editingIsUs ? "0.00001" : "1"} value={editShares} onChange={(event) => setEditShares(event.target.value)} className={`${fieldClass} mt-1`} /></label><label className="text-xs text-[var(--muted)]">成交單價（{editingIsUs ? "USD" : "TWD"}）<input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} /></label></div>}
          {editingIsUs ? <label className="block text-xs text-[var(--muted)]">實際台幣{editingTrade.action === "sell" || editingTrade.action === "dividend" ? "入帳" : "扣款"}金額（TWD）<input type="number" min="0.01" step="0.01" value={editActualTwd} onChange={(event) => setEditActualTwd(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {editingTrade.action !== "dividend" ? <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">實際手續費（{editingIsUs ? "USD" : "TWD"}）<input type="number" min="0" step={editingIsUs ? "0.01" : "1"} value={editFee} onChange={(event) => setEditFee(event.target.value)} className={`${fieldClass} mt-1`} /></label>{editingTrade.action === "sell" ? <label className="text-xs text-[var(--muted)]">{editingIsUs ? "證交稅（USD）" : "證交稅（TWD）"}<input type="number" min="0" step={editingIsUs ? "0.01" : "1"} value={editTax} onChange={(event) => setEditTax(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div> : null}
          <div className="grid grid-cols-2 gap-2"><label className="text-xs text-[var(--muted)]">成交日期<input type="date" required value={editDate} onChange={(event) => setEditDate(event.target.value)} className={`${fieldClass} mt-1`} /></label>{editingTrade.action !== "dividend" ? <label className="text-xs text-[var(--muted)]">交割日期<input type="date" value={editSettlementDate} onChange={(event) => setEditSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}</div>
          {editingTrade.action !== "dividend" ? <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={editSettled} onChange={(event) => setEditSettled(event.target.checked)} />已交割{editingTrade.settlement_status === "settled" && !editSettled ? <span className="text-[#B45309]">（儲存後會把金額退回存款）</span> : null}</label> : null}
          {editingTrade.action === "buy" ? <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]"><input type="checkbox" checked={editFundedByDividend} onChange={(event) => setEditFundedByDividend(event.target.checked)} />使用股息再投入</label> : null}
          <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">{editingIsUs ? `隱含 USD/TWD ${editFxValue > 0 ? editFxValue.toFixed(6) : "—"} · ` : "更新後台幣金額 "}<strong className="text-[var(--ink)]">{formatMoney(editTotal, currency)}</strong>{editingIsUs ? ` · 匯率換算手續費 ${formatMoney(editFeeValue * editFxValue, currency)}` : ""}</p>
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}<button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]">{busy ? "儲存中…" : "儲存交易修改"}</button>
        </form> : null}
      </BottomSheet>
    </div>
  );
}
