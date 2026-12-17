"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { InvestmentProgressCard } from "@/components/insights/InvestmentProgressCard";
import { StockMarketSplit, marketSplitRows } from "@/components/StockMarketSplit";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { useInvestTransactions, useStockTrades } from "@/lib/hooks/useLedgerData";
import {
  assignStockTradeBank,
  confirmUsStockTrade,
  createStockTrade,
  findOrCreateStockHolding,
  resyncStockHoldings,
  settleStockTrade,
  softDeleteStockTrade,
  unsettleStockTrade,
  updateStockTradeFeeAndPrice,
  updateStockUsdTwdRate,
} from "@/lib/db/stock-trades";
import {
  awaitsTwdConfirmation,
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
import { MINUS, formatMoney, shiftYearMonth, todayLocal } from "@/lib/format";
import { roundMoney } from "@/lib/calculator";
import { usSettlementDate } from "@/lib/us-market-day";
import { groupStockSettlementTrades } from "@/lib/stock-settlement-movements";
import { useToast } from "@/components/ToastProvider";
import { runSync, whenInitialSyncSettled } from "@/lib/sync/engine";
import type { TwQuote } from "@/lib/quotes/twse";
import type { Holding, StockTrade, StockTradeAction } from "@/lib/types";

const fieldClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums text-[var(--ink)]";
const labelClass = "text-xs text-[var(--muted)]";
const softBlue = "min-h-10 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95";
const softRose = "min-h-10 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 text-xs font-semibold text-[#BE123C] transition hover:bg-[#FFE4E6] active:scale-95";
const softGreen = "min-h-10 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D] transition hover:bg-[#DCFCE7] active:scale-95";
const undoPill = "min-h-9 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[11px] font-medium text-[#556377] shadow-2xs transition hover:text-[#0F172A] active:scale-95 disabled:opacity-60";
const tabSelected = "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs";
const tabUnselected = "border border-[#E2E8F0] bg-white/80 font-medium text-[#556377] hover:text-[#1E293B]";

function shiftMonthKey(monthKey: string, delta: number) {
  const next = shiftYearMonth(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), delta);
  return `${next.year}-${String(next.month).padStart(2, "0")}`;
}

function shortDate(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** "12/17 交割日自動從 國泰 扣款" / "12/17 交割日自動入帳到 國泰". */
/** 複委託 (US) settles in TWD the next business day; Taiwan stocks are T+2. */
function settlementDateFor(holding: Pick<Holding, "market"> | null | undefined, tradeDate: string) {
  return holding?.market === "US" ? usSettlementDate(tradeDate) : defaultSettlementDate(tradeDate);
}

function settlementCopy(action: StockTradeAction, settlementDate: string, bankName: string) {
  return action === "sell"
    ? `${shortDate(settlementDate)} 交割日自動入帳到 ${bankName}`
    : `${shortDate(settlementDate)} 交割日自動從 ${bankName} 扣款`;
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
      : "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]";
  const pending = trade.action !== "dividend" && trade.settlement_status === "pending";
  const estimate = awaitsTwdConfirmation(trade, holding);
  const sub = [
    trade.action !== "dividend"
      ? `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, tradeCurrency)}${tradeCurrency === "USD" ? " USD" : ""}`
      : "現金股利",
    pending ? `${shortDate(trade.settlement_date ?? trade.trade_date)} ${estimate ? "扣款" : "交割"}` : "",
    // Actual USD/TWD of each 複委託 deduction, so months can be compared.
    tradeCurrency === "USD" && !estimate && trade.fx_rate ? `匯率 ${trade.fx_rate.toFixed(2)}` : "",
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
          {pending ? (
            <span className="shrink-0 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#B45309]">{estimate ? "圈存中" : "待交割"}</span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-[11px] tabular-nums text-[var(--muted)]">{sub}</span>
      </span>
      <span className={`shrink-0 text-sm font-semibold tabular-nums ${isBuy ? "text-[var(--ink)]" : "text-[#15803D]"}`}>
        {estimate ? "≈" : ""}{isBuy ? MINUS : "+"}{formatMoney(trade.total_amount, currency)}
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
  onEditHolding,
  quotes,
}: {
  holdings: Holding[];
  bankHoldings: Holding[];
  onEditHolding?: (holding: Holding) => void;
  /** Latest TWSE closes by ticker (台股 only). */
  quotes?: ReadonlyMap<string, TwQuote>;
}) {
  const { bookId, book } = useBook();
  const trades = useStockTrades();
  // Only invest rows are needed (unfilled DCA); never load the whole book here.
  const investTransactions = useInvestTransactions();
  const { show } = useToast();
  const confirm = useConfirm();
  const currency = book?.currency ?? "TWD";
  const usdTwdRate = book?.stock_usd_twd_rate ?? 0;
  const today = todayLocal();
  const summary = useMemo(() => summarizeStockPortfolio(holdings, trades, usdTwdRate), [holdings, trades, usdTwdRate]);
  // 複委託 trades wait for the real TWD amount; they get their own 確認實扣 rows.
  const usPendingTrades = useMemo(
    () => trades
      .filter((trade) => awaitsTwdConfirmation(trade, holdings.find((row) => row.id === trade.holding_id)))
      .sort((a, b) => (a.settlement_date ?? a.trade_date).localeCompare(b.settlement_date ?? b.trade_date)),
    [holdings, trades],
  );
  const pendingMovements = useMemo(() => {
    const usIds = new Set(usPendingTrades.map((trade) => trade.id));
    // Bank holdings are needed so each row can name the funding account.
    return groupStockSettlementTrades(
      trades.filter((trade) => !usIds.has(trade.id)),
      [...holdings, ...bankHoldings],
      "pending",
    ).sort((a, b) => a.date.localeCompare(b.date));
  }, [bankHoldings, holdings, trades, usPendingTrades]);
  const unfundedPending = useMemo(
    () => trades.filter((trade) =>
      trade.action !== "dividend" &&
      trade.settlement_status === "pending" &&
      !trade.bank_holding_id &&
      !trade.source_tx_id &&
      !usPendingTrades.includes(trade),
    ),
    [trades, usPendingTrades],
  );

  // Stored cost fields follow the FIFO method (matches the broker's 庫存成本).
  useEffect(() => {
    if (!bookId) return;
    void whenInitialSyncSettled()
      .then(() => resyncStockHoldings(bookId))
      .then((changed) => {
        if (changed > 0) void runSync();
      })
      .catch(() => {});
  }, [bookId]);
  const defaultBankId = defaultFundingHoldingId(bankHoldings);
  const defaultBank = bankHoldings.find((bank) => bank.id === defaultBankId);
  const bankNameOf = (id: string | null | undefined) =>
    bankHoldings.find((bank) => bank.id === id)?.name ?? "存款";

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
  const [editFundedByDividend, setEditFundedByDividend] = useState(false);
  const currentMonth = today.slice(0, 7);
  const [statementMonth, setStatementMonth] = useState(currentMonth);
  const statement = useMemo(() => summarizeStockStatement(trades, statementMonth), [trades, statementMonth]);
  // One block per stock (台股 first, then 美股), each with its own subtotal.
  const statementGroups = useMemo(() => {
    const byHolding = new Map<string, StockTrade[]>();
    for (const trade of statement.trades) {
      byHolding.set(trade.holding_id, [...(byHolding.get(trade.holding_id) ?? []), trade]);
    }
    return [...byHolding.entries()]
      .map(([holdingId, rows]) => ({
        holding: holdings.find((row) => row.id === holdingId),
        rows,
        summary: summarizeStockStatement(rows, statementMonth),
      }))
      .sort((a, b) =>
        Number(a.holding?.market === "US") - Number(b.holding?.market === "US") ||
        String(a.holding?.ticker ?? "").localeCompare(String(b.holding?.ticker ?? "")),
      );
  }, [holdings, statement.trades, statementMonth]);
  const firstTradeMonth = trades.at(-1)?.trade_date.slice(0, 7) ?? currentMonth;
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [tax, setTax] = useState("");
  const [usdAmount, setUsdAmount] = useState("600");
  const [actualTwd, setActualTwd] = useState("");
  const [dividendGrossUsd, setDividendGrossUsd] = useState("");
  const [date, setDate] = useState(today);
  const [settlementDate, setSettlementDate] = useState(defaultSettlementDate(today));
  const [bankId, setBankId] = useState(() => defaultFundingHoldingId(bankHoldings));
  const [busy, setBusy] = useState(false);
  const [sourceTransactionId, setSourceTransactionId] = useState<string | null>(null);
  const [fundedByDividend, setFundedByDividend] = useState(false);
  const [detailsPref, setDetailsPref] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  // 複委託: true = the bank has only 圈存 the money; the real TWD comes later.
  const [usPending, setUsPending] = useState(true);
  const [confirmTrade, setConfirmTrade] = useState<StockTrade | null>(null);
  const [confirmTwd, setConfirmTwd] = useState("");
  const [confirmError, setConfirmError] = useState("");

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
  const taxValue = isUs ? 0 : tax === "" ? taxEstimate : Number(tax);
  const numericShares = isUs && tradeMode === "usd" && priceValue > 0
    ? roundShares(Number(usdAmount || 0) / priceValue)
    : enteredShares;
  const nativeGross = action === "dividend"
    ? Number(dividendGrossUsd || 0)
    : isUs && tradeMode === "usd"
      ? Number(usdAmount || 0)
      : isUs
        ? roundMoney(numericShares * priceValue)
        : roundPrice(numericShares * priceValue);
  const usAwaiting = isUs && action !== "dividend" && usPending && !sourceTransactionId;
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
  // 國泰複委託台幣交割：圈存 = (申購金額 + 手續費) × 美元參考匯率 × 1.05
  const holdEstimateTwd = isUs && usdTwdRate > 0 ? Math.round(usNetNative * usdTwdRate * 1.05) : 0;
  const tradeTotal = isUs
    ? actualTwdValue || estimatedTwd
    : action === "dividend"
      ? roundPrice(priceValue)
      : computeTradeTotal({ action, shares: numericShares, price: priceValue, fee: feeValue, tax: taxValue });

  const selectedBank = bankHoldings.find((bank) => bank.id === bankId);
  const selectedBankName = selectedBank?.name ?? "存款";
  const isTwTrade = !isUs && action !== "dividend";
  const hasOverride =
    fee !== "" ||
    tax !== "" ||
    fundedByDividend ||
    (isTwTrade && settlementDate !== defaultSettlementDate(date)) ||
    (!sourceTransactionId && bankId !== defaultBankId);
  // Only surface the bank picker when there is a real choice that matters:
  // a buy that the default bank can't cover.
  const bankChoiceMatters =
    bankHoldings.length > 1 &&
    !sourceTransactionId &&
    action === "buy" &&
    tradeTotal > 0 &&
    (selectedBank?.amount ?? 0) < tradeTotal;
  const detailsOpen = detailsPref ?? (hasOverride || bankChoiceMatters);

  const holdingIds = new Set(holdings.map((holding) => holding.id));
  const filledSourceIds = new Set(
    trades
      .filter((trade) => trade.source_tx_id && !trade.deleted_at)
      .map((trade) => trade.source_tx_id),
  );
  const unfilledDca = investTransactions.filter((transaction) =>
    transaction.type === "invest" &&
    !!transaction.target_holding_id &&
    holdingIds.has(transaction.target_holding_id) &&
    !filledSourceIds.has(transaction.id),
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
    setSettlementDate(settlementDateFor(holding, todayLocal()));
    setBankId(defaultFundingHoldingId(bankHoldings));
    setSourceTransactionId(null);
    setFundedByDividend(false);
    setUsPending(true);
    setDetailsPref(null);
    setError("");
  }

  function openDcaFill(holding: Holding, transactionId: string, tradeDate: string) {
    openTrade(holding, "buy");
    const contribution = investTransactions.find((item) => item.id === transactionId);
    setSourceTransactionId(transactionId);
    setDate(tradeDate);
    setSettlementDate(settlementDateFor(holding, tradeDate));
    setBankId("");
    if (contribution) setActualTwd(String(contribution.amount));
  }

  async function submitTrade(event: FormEvent) {
    event.preventDefault();
    if (!bookId || !tradeHolding) return;
    if (!bankId && !sourceTransactionId) {
      setError("請選擇要扣款／入帳的台幣存款");
      setDetailsPref(true);
      return;
    }
    if (action !== "dividend" && (!Number.isFinite(numericShares) || numericShares <= 0 || !Number.isFinite(priceValue) || priceValue <= 0)) {
      setError("請輸入有效的股數和成交價");
      return;
    }
    if (tradeHolding.market !== "US" && action !== "dividend" && !Number.isInteger(numericShares)) {
      setError("台股股數請輸入整數");
      return;
    }
    if (action === "dividend" && ((!isUs && priceValue <= 0) || (isUs && nativeGross <= 0))) {
      setError("請輸入有效的股利金額");
      return;
    }
    if (isUs && (!Number.isFinite(actualTwdValue) || actualTwdValue <= 0 || effectiveFx <= 0)) {
      setError(
        usAwaiting
          ? "請輸入圈存或預估的台幣金額（銀行 App 的圈存金額，或券商顯示的台幣成本）"
          : "請輸入實際台幣交割金額；也可先設定 USD/TWD 參考匯率",
      );
      return;
    }
    if (!Number.isFinite(feeValue) || feeValue < 0 || !Number.isFinite(taxValue) || taxValue < 0) {
      setError("費用金額無效");
      setDetailsPref(true);
      return;
    }
    if (sourceTransactionId) {
      const contribution = investTransactions.find((item) => item.id === sourceTransactionId);
      if (!contribution || tradeTotal > contribution.amount) {
        setError("成交台幣金額不可超過原定期定額金額");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const usDividend = isUs && action === "dividend";
      const usTaxTwd = usDividend ? 0 : taxValue * (isUs ? effectiveFx : 1);
      const localFeeTwd = isUs ? feeValue * effectiveFx : feeValue;
      // DCA fill-ins already moved their cash through the invest transaction,
      // so they never wait for settlement.
      // US: settled now only when the user already has the real TWD amount.
      const settledNow = usAwaiting
        ? false
        : action === "dividend" || isUs || Boolean(sourceTransactionId) || settlementDate <= todayLocal();
      await createStockTrade(bookId, {
        holding_id: tradeHolding.id,
        bank_holding_id: bankId || null,
        action,
        trade_date: date,
        settlement_date: usAwaiting ? settlementDate : action === "dividend" || isUs ? date : settlementDate,
        settlement_status: settledNow ? "settled" : "pending",
        shares: action === "dividend" ? 0 : numericShares,
        price: action === "dividend" && isUs ? nativeGross : priceValue,
        fee: feeValue,
        tax: isUs ? 0 : taxValue,
        total_amount: tradeTotal,
        source_tx_id: sourceTransactionId,
        note: usDividend
          ? `USD 稅前股息 ${formatUsd(nativeGross)} · 預扣 ${formatUsd(usWithholding)}`
          : action === "dividend" ? "股利" : "",
        native_amount: isUs ? nativeGross : action === "dividend" ? priceValue : numericShares * priceValue,
        native_fee: feeValue,
        native_tax: usDividend ? usWithholding : taxValue,
        fx_rate: isUs ? effectiveFx : 1,
        fee_twd: localFeeTwd,
        tax_twd: isUs ? usTaxTwd : taxValue,
        funded_by_dividend: action === "buy" && fundedByDividend,
      });
      // Each real deduction becomes the new reference rate (a 圈存 amount carries
      // a ×1.05 buffer, so it never does). Dividends keep the rate untouched.
      if (isUs && !usAwaiting && action !== "dividend" && actualTwdValue > 0 && effectiveFx > 0) {
        await updateStockUsdTwdRate(bookId, effectiveFx);
      }
      void runSync();
      const message = action === "dividend"
        ? `已記錄股利，入帳到 ${selectedBankName}`
        : sourceTransactionId
          ? "已補記定期定額成交"
          : usAwaiting
            ? `已記錄${action === "buy" ? "買進" : "賣出"}（圈存中），${shortDate(settlementDate)} 扣款後按「確認實扣」`
            : settledNow
            ? action === "buy"
              ? `已記錄買進，從 ${selectedBankName} 扣款 ${formatMoney(tradeTotal, currency)}`
              : `已記錄賣出，入帳到 ${selectedBankName} ${formatMoney(tradeTotal, currency)}`
            : `已記錄${action === "buy" ? "買進" : "賣出"}，${settlementCopy(action, settlementDate, selectedBankName)}`;
      show(message, { variant: "success" });
      setTradeHolding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "儲存交易失敗");
    } finally {
      setBusy(false);
    }
  }

  async function fundPendingTrade(trade: StockTrade) {
    if (!defaultBankId) {
      show("請先新增一個活存帳戶", { variant: "error" });
      return;
    }
    const due = trade.settlement_date ?? trade.trade_date;
    const bankName = defaultBank?.name ?? "存款";
    const isSell = trade.action === "sell";
    try {
      if (due > todayLocal()) {
        // Settlement hasn't happened at the bank yet: just pick the account and
        // let auto-settlement move the money on the settlement date.
        await assignStockTradeBank(trade.id, defaultBankId);
        show(
          isSell
            ? `已指定入帳到 ${bankName}，${shortDate(due)} 自動交割`
            : `已指定從 ${bankName} 扣款，${shortDate(due)} 自動交割`,
          { variant: "success" },
        );
      } else {
        await settleStockTrade(trade.id, defaultBankId);
        show(isSell ? `已交割，入帳到 ${bankName}` : `已從 ${bankName} 交割`, { variant: "success" });
      }
      void runSync();
    } catch (cause) {
      show(cause instanceof Error ? cause.message : "更新交割狀態失敗", { variant: "error" });
    }
  }

  function openConfirm(trade: StockTrade) {
    setConfirmTrade(trade);
    setConfirmTwd("");
    setConfirmError("");
  }

  async function submitConfirm(event: FormEvent) {
    event.preventDefault();
    if (!confirmTrade) return;
    const value = Number(confirmTwd || 0);
    if (!Number.isFinite(value) || value <= 0) {
      setConfirmError("請輸入銀行實際扣款的台幣金額");
      return;
    }
    setBusy(true);
    setConfirmError("");
    try {
      await confirmUsStockTrade(confirmTrade.id, value, confirmTrade.bank_holding_id || defaultBankId || undefined);
      const nativeAmount = confirmTrade.native_amount ?? 0;
      const nativeFee = confirmTrade.native_fee ?? 0;
      const nativeNet = confirmTrade.action === "buy"
        ? nativeAmount + nativeFee
        : Math.max(0, nativeAmount - nativeFee - (confirmTrade.native_tax ?? 0));
      // The latest actual deduction is the best USD/TWD for valuing US holdings.
      if (bookId && nativeNet > 0) await updateStockUsdTwdRate(bookId, value / nativeNet);
      void runSync();
      const diff = roundMoney(confirmTrade.total_amount - value);
      show(
        diff === 0
          ? `已確認扣款 ${formatMoney(value, currency)}`
          : `已確認扣款 ${formatMoney(value, currency)}（比圈存${diff > 0 ? "少" : "多"} ${formatMoney(Math.abs(diff), currency)}）`,
        { variant: "success" },
      );
      setConfirmTrade(null);
    } catch (cause) {
      setConfirmError(cause instanceof Error ? cause.message : "確認扣款失敗");
    } finally {
      setBusy(false);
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
    setEditFundedByDividend(Boolean(trade.funded_by_dividend));
    setError("");
  }, [book, holdings]);

  useEffect(() => {
    const tradeId = new URLSearchParams(window.location.search).get("editStockTrade");
    if (!tradeId) return;
    const trade = trades.find((row) => row.id === tradeId);
    if (!trade) return;
    // The param is consumed right away, so never cancel this frame on cleanup.
    window.requestAnimationFrame(() => openEditTrade(trade));
    const url = new URL(window.location.href);
    url.searchParams.delete("editStockTrade");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    // Keep the edit flow inside this panel so movement links can open it directly.
  }, [trades, holdings, openEditTrade]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const holdingId = params.get("buyStock");
    if (!holdingId) return;
    // Accept a holding id or a ticker such as VOO / 0050.
    const found =
      holdings.find((row) => row.id === holdingId) ??
      holdings.find((row) => row.ticker?.toUpperCase() === holdingId.toUpperCase());
    // `market=US` links (e.g. the first VOO buy) may create the stock first.
    const createUs = !found && params.get("market") === "US" && /^[A-Za-z.]{1,6}$/.test(holdingId) && bookId;
    if (!found && !createUs) return;
    const requested = params.get("date") ?? "";
    const tradeDate = /^\d{4}-\d{2}-\d{2}$/.test(requested) && requested <= todayLocal() ? requested : todayLocal();
    const numberParam = (key: string) => {
      const raw = params.get(key);
      return raw && Number.isFinite(Number(raw)) && Number(raw) > 0 ? raw : "";
    };
    const prefill = {
      shares: numberParam("shares"),
      price: numberParam("price"),
      fee: numberParam("fee"),
      twd: numberParam("twd"),
    };
    const url = new URL(window.location.href);
    const stockName = params.get("name") ?? "";
    for (const key of ["buyStock", "date", "shares", "price", "fee", "twd", "market", "name"]) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    const open = (holding: Holding) => {
      // No cancel on cleanup: the params are already consumed, so a holdings
      // refresh before this frame must not drop the sheet.
      window.requestAnimationFrame(() => openWithPrefill(holding));
    };
    if (found) {
      open(found);
    } else if (bookId) {
      void findOrCreateStockHolding(bookId, {
        ticker: holdingId,
        name: stockName,
        market: "US",
        institution: "國泰證券",
      })
        .then((holding) => {
          void runSync();
          open(holding);
        })
        .catch((cause) => show(cause instanceof Error ? cause.message : "新增股票失敗", { variant: "error" }));
    }
    function openWithPrefill(holding: Holding) {
      openTrade(holding, "buy");
      setDate(tradeDate);
      setSettlementDate(settlementDateFor(holding, tradeDate));
      if (prefill.shares) {
        setTradeMode("shares");
        setShares(prefill.shares);
      }
      if (prefill.price) setPrice(prefill.price);
      if (prefill.fee) setFee(prefill.fee);
      if (prefill.twd) setActualTwd(prefill.twd);
    }
    // openTrade only reads current props; run once when holdings are available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings]);

  // 記錄股利 link from the home dividend notice: /holdings?dividendStock=0050&amount=160
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticker = params.get("dividendStock");
    if (!ticker) return;
    const holding = holdings.find((row) => row.ticker?.toUpperCase() === ticker.toUpperCase());
    if (!holding) return;
    const amount = Number(params.get("amount"));
    const url = new URL(window.location.href);
    for (const key of ["dividendStock", "amount"]) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    window.requestAnimationFrame(() => {
      openTrade(holding, "dividend");
      if (Number.isFinite(amount) && amount > 0) setPrice(String(amount));
    });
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
  const editNativeNet = editingTrade?.action === "buy"
    ? editUsdGross + editFeeValue
    : editingTrade?.action === "sell"
      ? Math.max(0, editUsdGross - editFeeValue - editTaxValue)
      : Math.max(0, editUsdGross - editUsdTax);
  const editFxValue = editingIsUs && Number(editActualTwd) > 0 && editNativeNet > 0
    ? Number(editActualTwd) / editNativeNet
    : Number(editFx || 0);
  const editTotal = editingIsUs
    ? Number(editActualTwd || 0)
    : editingTrade?.action === "dividend"
      ? Number(editPrice || 0)
      : editingTrade
        ? computeTradeTotal({ action: editingTrade.action, shares: editSharesValue, price: editPriceValue, fee: editFeeValue, tax: editTaxValue })
        : 0;

  // Read-only settlement status for the edit sheet; auto-settlement owns the flag.
  const editStatusText = (() => {
    if (!editingTrade || editingTrade.action === "dividend") return "";
    const due = editSettlementDate || editingTrade.trade_date;
    if (editingTrade.settlement_status === "settled") {
      if (due > today) return `儲存後改回待交割，${shortDate(due)} 自動交割`;
      return `已交割 ${shortDate(due)}`;
    }
    // US 圈存 trades only settle through 確認實扣 with the real amount.
    if (editingIsUs) return `圈存中 · ${shortDate(due)} 扣款後到「圈存中」按「確認實扣」`;
    if (due <= today) return "交割日已到，儲存後立即交割";
    if (!editingTrade.bank_holding_id && !editingTrade.source_tx_id) {
      return `${shortDate(due)} 交割 · 尚未指定${editingTrade.action === "sell" ? "入帳" : "扣款"}帳戶`;
    }
    return `${shortDate(due)} 自動交割`;
  })();

  async function submitTradeEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingTrade) return;
    const tradeIsDividend = editingTrade.action === "dividend";
    const nativeAmount = editingIsUs ? editUsdGross : tradeIsDividend ? Number(editPrice || 0) : editSharesValue * editPriceValue;
    const feeTwd = editingIsUs ? roundMoney(editFeeValue * editFxValue) : editFeeValue;
    const taxTwd = editingIsUs ? tradeIsDividend ? 0 : roundMoney(editTaxValue * editFxValue) : editTaxValue;
    if (!tradeIsDividend && (!Number.isFinite(editSharesValue) || editSharesValue <= 0 || !Number.isFinite(editPriceValue) || editPriceValue <= 0)) {
      setError("請輸入有效的股數和成交價");
      return;
    }
    if (editingHolding?.market !== "US" && !tradeIsDividend && !Number.isInteger(editSharesValue)) {
      setError("台股股數請輸入整數");
      return;
    }
    if (editingIsUs && (editTotal <= 0 || editFxValue <= 0)) {
      setError("請輸入實際台幣交割金額與有效匯率");
      return;
    }
    if (tradeIsDividend && nativeAmount <= 0) {
      setError("股利金額需大於 0");
      return;
    }
    if (![editFeeValue, editTaxValue, editNativeTaxValue].every((value) => Number.isFinite(value) && value >= 0)) {
      setError("費用／稅額需為大於或等於 0");
      return;
    }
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
      });
      if (!tradeIsDividend) {
        const due = editSettlementDate || editDate;
        const now = todayLocal();
        if (editingTrade.settlement_status === "settled" && due > now) {
          // Settlement moved into the future: hand the trade back to auto-settlement.
          await unsettleStockTrade(editingTrade.id);
        } else if (editingTrade.settlement_status === "pending" && due <= now && !editingIsUs) {
          // US 圈存 trades settle only through 確認實扣 with the real amount.
          const fundedAlready = Boolean(editingTrade.bank_holding_id || editingTrade.source_tx_id);
          if (fundedAlready || defaultBankId) {
            await settleStockTrade(editingTrade.id, fundedAlready ? undefined : defaultBankId);
          }
        }
      }
      void runSync();
      show(`已更新交易紀錄，交易金額 ${formatMoney(editTotal, currency)}`, { variant: "success" });
      setEditingTrade(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新交易失敗");
    } finally {
      setBusy(false);
    }
  }

  async function deleteEditingTrade() {
    if (!editingTrade) return;
    const trade = editingTrade;
    const movesBank = trade.settlement_status === "settled" && Boolean(trade.bank_holding_id) && !trade.source_tx_id;
    const bankName = bankNameOf(trade.bank_holding_id);
    const ok = await confirm({
      title: "刪除這筆交易",
      message: movesBank
        ? trade.action === "buy"
          ? `會把 ${formatMoney(trade.total_amount, currency)} 退回 ${bankName}，並重算持股與成本。`
          : `會從 ${bankName} 扣回 ${formatMoney(trade.total_amount, currency)}，並重算持股與成本。`
        : "刪除後會重算這檔的持股與成本。",
      confirmLabel: "刪除",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await softDeleteStockTrade(trade.id);
      void runSync();
      show("已刪除交易", { variant: "success" });
      setEditingTrade(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "刪除交易失敗");
    } finally {
      setBusy(false);
    }
  }

  const tradeTitle = `${action === "buy" ? "買進" : action === "sell" ? "賣出" : "記錄股利"}${tradeHolding ? ` · ${tradeHolding.name}` : ""}`;
  const tradeDescription = isUs
    ? "美股價格以 USD 輸入，實際扣款／入帳以 TWD 記錄。"
    : action === "buy"
      ? undefined
      : action === "sell"
        ? "依成交通知輸入股數、單價與日期。"
        : undefined;
  const usdModeReadOnly = isUs && action === "buy" && tradeMode === "usd";

  // One-line summary: "扣款 $4,747（手續費 $1 · 12/17 交割）".
  const summaryLabel = usAwaiting
    ? action === "buy" ? "圈存／預估扣款" : "預估入帳"
    : action === "buy" ? "扣款" : "入帳";
  const summaryParts = [
    action !== "dividend" && feeValue > 0
      ? `手續費 ${isUs ? formatUsd(feeValue) : formatMoney(feeValue, currency)}`
      : "",
    action === "sell" && !isUs && taxValue > 0 ? `證交稅 ${formatMoney(taxValue, currency)}` : "",
    isUs ? `USD/TWD ${effectiveFx > 0 ? effectiveFx.toFixed(4) : "待輸入"}` : "",
    isUs && action === "dividend" ? `稅後 ${formatUsd(Math.max(0, nativeGross - usWithholding))}` : "",
    isTwTrade ? `${shortDate(settlementDate)} 交割` : "",
  ].filter(Boolean);
  const settlementLine = sourceTransactionId
    ? "已從定期定額移入股票資產，這次補記不會重複扣款。"
    : usAwaiting
      ? `先從可用金額預留；${shortDate(settlementDate)} ${selectedBankName} 扣款後，按「確認實扣」輸入實際金額。`
      : action === "dividend" || isUs || settlementDate <= today
      ? `儲存後直接${action === "buy" ? `從 ${selectedBankName} 扣款` : `入帳到 ${selectedBankName}`}`
      : settlementCopy(action, settlementDate, selectedBankName);

  return (
    <div className="space-y-3">
      {summary.positions.some((position) => position.shares > 0) ? (
        <section className="space-y-1.5" aria-label="持股總覽">
          <h3 className="px-1 text-xs font-semibold text-[var(--muted)]">持股總覽</h3>
          <StockMarketSplit
            rows={marketSplitRows(
              summary.positions
                .filter((position) => position.shares > 0)
                .map((position) => ({
                  market: position.holding.market === "US" ? "US" : "TW",
                  cost: position.costBasis,
                  value: position.netMarketValue,
                })),
            )}
            currency={currency}
            note={`現值用最新價（開盤時每 5 分鐘更新，收盤後為收盤價），台股已扣預估賣出手續費與交易稅（同國泰庫存）${summary.positions.some((p) => p.holding.market === "US" && p.shares > 0) && usdTwdRate > 0 ? `，美股以前一日匯率 ${usdTwdRate.toFixed(2)} 換算（國泰用昨收匯率）` : ""}`}
          />
        </section>
      ) : null}
      <InvestmentProgressCard holdings={holdings} trades={trades} />
      <ul className={`grid grid-cols-1 gap-2 ${summary.positions.length > 1 ? "md:grid-cols-2" : ""}`}>
        {summary.positions.map((position) => {
          const holding = position.holding;
          return (
            <li key={holding.id} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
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
                      {holding.name}
                      {holding.ticker && holding.ticker !== holding.name ? (
                        <span className="font-normal text-[var(--muted)]"> · {holding.ticker}</span>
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
                      ? ` · 均價 ${holding.market === "US" ? `${formatStockPrice(position.avgCost, "USD")} USD` : formatStockPrice(position.avgTradePrice || position.avgCost, currency)}`
                      : ""}
                  </span>
                  {Math.abs(position.realizedPnl) >= 0.5 ? (
                    // 已實現 (sells, FIFO like the broker) + dividends received.
                    <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                      已實現{" "}
                      <span className={position.realizedPnl > 0 ? "text-[#DC2626]" : "text-[#15803D]"}>
                        {position.realizedPnl > 0 ? "+" : MINUS}{formatMoney(Math.abs(position.realizedPnl), currency)}
                      </span>
                      {position.dividendsTotal > 0 ? `（含股利 ${formatMoney(position.dividendsTotal, currency)}）` : ""}
                    </span>
                  ) : null}
                </button>
                <div className="shrink-0 text-right">
                  <p className="text-[10px] text-[var(--muted)]">投入成本</p>
                  <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(position.costBasis, currency)}</p>
                </div>
              </div>
              {(() => {
                const quote = holding.ticker ? quotes?.get(holding.ticker.toUpperCase()) : undefined;
                if (!quote || position.shares <= 0) return null;
                // 台股慣例：漲紅跌綠 (same colours as the broker app).
                const tone = (value: number) => (value > 0 ? "text-[#DC2626]" : value < 0 ? "text-[#15803D]" : "text-[var(--muted)]");
                const sign = (value: number) => (value > 0 ? "+" : value < 0 ? MINUS : "");
                return (
                  <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-xl bg-[var(--paper)] px-2.5 py-1.5 text-[11px] tabular-nums">
                    <span className="text-[var(--muted)]">
                      {quote.live ? `盤中 ${quote.time ?? ""}${holding.market === "US" ? "（美東）" : ""}` : `${shortDate(quote.date)} 收盤`} <span className="font-semibold text-[var(--ink)]">{quote.close.toFixed(2)}</span>{" "}
                      <span className={tone(quote.change)}>
                        {quote.change > 0 ? "▲" : quote.change < 0 ? "▼" : ""}{Math.abs(quote.change).toFixed(2)}（{Math.abs(quote.changePct).toFixed(2)}%）
                      </span>
                    </span>
                    <span className="text-[var(--muted)]">
                      現值 {holding.market === "US" ? <span>US${(position.shares * position.currentPrice).toFixed(2)} ≈ </span> : null}<span className="font-semibold text-[var(--ink)]">{formatMoney(position.netMarketValue, currency)}</span>{" "}
                      <span className={`font-semibold ${tone(position.netUnrealizedPnl)}`}>
                        {sign(position.netUnrealizedPnl)}{formatMoney(Math.abs(position.netUnrealizedPnl), currency)}
                      </span>
                    </span>
                  </div>
                );
              })()}
              <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                <button type="button" className={softBlue} onClick={() => openTrade(holding, "buy")}>買進</button>
                <button type="button" className={softRose} onClick={() => openTrade(holding, "sell")}>賣出</button>
                <button type="button" className={softGreen} onClick={() => openTrade(holding, "dividend")}>股利</button>
              </div>
            </li>
          );
        })}
      </ul>

      {unfilledDca.length ? (
        <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3">
          <div>
            <h3 className="text-xs font-semibold text-[#1D4ED8]">定期定額待補成交股數</h3>
            <p className="mt-0.5 text-[10px] leading-relaxed text-[#475569]">固定扣款已移入股票資產；成交後補記股數、價格及實際台幣金額，不會重複扣款。</p>
          </div>
          {unfilledDca.map((transaction) => {
            const holding = holdings.find((row) => row.id === transaction.target_holding_id);
            if (!holding) return null;
            return (
              <div key={transaction.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-[var(--ink)]">{transaction.date} · {holding.name}</p>
                  <p className="text-[10px] text-[var(--muted)]">已轉入 {formatMoney(transaction.amount, currency)} · {transaction.note}</p>
                </div>
                <button type="button" className={softBlue} onClick={() => openDcaFill(holding, transaction.id, transaction.date)}>補記成交</button>
              </div>
            );
          })}
        </section>
      ) : null}

      {usPendingTrades.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-3" aria-label="圈存中">
          <div>
            <h3 className="text-xs font-semibold text-[#92400E]">圈存中 · 等銀行扣款</h3>
            <p className="mt-0.5 text-[10px] leading-relaxed text-[#475569]">股數已記入持股；金額先從可用預留。扣款後按「確認實扣」，存款才會扣實際金額。</p>
          </div>
          {usPendingTrades.map((trade) => {
            const holding = holdings.find((row) => row.id === trade.holding_id);
            const due = trade.settlement_date ?? trade.trade_date;
            const nativeNet = (trade.native_amount ?? trade.shares * trade.price) + (trade.native_fee ?? trade.fee);
            return (
              <div key={trade.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--ink)]">
                    {holding?.ticker || holding?.name} {trade.action === "sell" ? "賣出" : "買進"} {formatShares(trade.shares)}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] tabular-nums text-[var(--muted)]">
                    {formatUsd(roundMoney(nativeNet))} · 預估 {formatMoney(trade.total_amount, currency)} · {shortDate(due)} {due <= today ? "已到扣款日" : "扣款"}
                  </p>
                </div>
                <button type="button" className={softBlue} onClick={() => openConfirm(trade)}>確認實扣</button>
              </div>
            );
          })}
        </section>
      ) : null}

      <BottomSheet
        open={Boolean(confirmTrade)}
        onClose={() => setConfirmTrade(null)}
        title="確認實際扣款"
        description="輸入銀行存摺或通知上的台幣金額，App 會用它算出實際匯率。"
      >
        {confirmTrade ? (
          <form onSubmit={(event) => void submitConfirm(event)} className="space-y-3">
            <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">
              <p>
                {holdings.find((row) => row.id === confirmTrade.holding_id)?.ticker ?? "股票"}{" "}
                {formatShares(confirmTrade.shares)} · {formatUsd(roundMoney((confirmTrade.native_amount ?? 0) + (confirmTrade.native_fee ?? 0)))}
              </p>
              <p className="mt-0.5">圈存／預估 {formatMoney(confirmTrade.total_amount, currency)} · 從 {bankNameOf(confirmTrade.bank_holding_id || defaultBankId)} 扣款</p>
            </div>
            <label className={`block ${labelClass}`}>
              實際{confirmTrade.action === "sell" ? "入帳" : "扣款"}台幣（TWD）
              <input
                autoFocus
                required
                type="number"
                inputMode="decimal"
                min="0.01"
                step="any"
                placeholder={String(confirmTrade.total_amount)}
                value={confirmTwd}
                onChange={(event) => setConfirmTwd(event.target.value)}
                className={`${fieldClass} mt-1`}
              />
            </label>
            {Number(confirmTwd) > 0 ? (
              <p className="text-[11px] tabular-nums text-[var(--muted)]">
                實際匯率約 {(Number(confirmTwd) / Math.max(0.000001, (confirmTrade.native_amount ?? 0) + (confirmTrade.native_fee ?? 0))).toFixed(4)}
              </p>
            ) : null}
            {confirmError ? <p className="text-xs text-[#DC2626]">{confirmError}</p> : null}
            <button type="submit" disabled={busy} className={`${softBlue} w-full min-h-11 text-sm`}>
              {busy ? "…" : "確認實扣"}
            </button>
          </form>
        ) : null}
      </BottomSheet>

      {pendingMovements.length > 0 || unfundedPending.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3" aria-label="待交割">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#1D4ED8]">待交割</h3>
            <p className="text-[10px] text-[#475569]">交割日自動扣款／入帳</p>
          </div>
          {pendingMovements.map((movement) => (
            <div key={movement.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[var(--ink)]">{shortDate(movement.date)} · {movement.title}</p>
                <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">{movement.detail}</p>
              </div>
              <p className={`shrink-0 text-sm font-semibold tabular-nums ${movement.direction === "in" ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
                {movement.amount === 0 ? "±" : movement.direction === "in" ? "+" : MINUS}{formatMoney(movement.amount, currency)}
              </p>
            </div>
          ))}
          {unfundedPending.map((trade) => {
            const holding = holdings.find((row) => row.id === trade.holding_id);
            const due = trade.settlement_date ?? trade.trade_date;
            return (
              <div key={trade.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--ink)]">
                    {shortDate(due)} · {holding?.ticker || holding?.name} {trade.action === "sell" ? "賣出" : "買進"}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">
                    還沒選{trade.action === "sell" ? "入帳" : "扣款"}存款 · {formatMoney(trade.total_amount, currency)}
                  </p>
                </div>
                <button
                  type="button"
                  className={softBlue}
                  onClick={() => void fundPendingTrade(trade)}
                  title={`${trade.action === "sell" ? "指定入帳帳戶" : "指定扣款帳戶"}：${defaultBank?.name ?? "存款"}`}
                >
                  {due > today
                    ? `交割用 ${defaultBank?.name ?? "存款"}`
                    : trade.action === "sell"
                      ? `交割入${defaultBank?.name ?? "存款"}`
                      : `從${defaultBank?.name ?? "存款"}交割`}
                </button>
              </div>
            );
          })}
        </section>
      ) : null}

      <section className="space-y-2" aria-label="對帳單">
        <div className="flex items-center justify-between gap-2 px-1">
          <h3 className="text-xs font-semibold text-[var(--muted)]">對帳單</h3>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="上個月"
              disabled={statementMonth <= firstTradeMonth}
              onClick={() => setStatementMonth((value) => shiftMonthKey(value, -1))}
              className="flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] disabled:opacity-35"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => setStatementMonth(currentMonth)}
              className="min-h-9 min-w-[5.5rem] rounded-lg px-2 text-xs font-semibold tabular-nums text-[var(--ink)]"
            >
              {statementMonth === currentMonth ? "本月" : `${Number(statementMonth.slice(0, 4))}/${Number(statementMonth.slice(5, 7))}`}
            </button>
            <button
              type="button"
              aria-label="下個月"
              disabled={statementMonth >= currentMonth}
              onClick={() => setStatementMonth((value) => shiftMonthKey(value, 1))}
              className="flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--muted)] disabled:opacity-35"
            >
              ›
            </button>
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
          <p className="text-[11px] text-[var(--muted)]">淨收付金額</p>
          <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${statement.net > 0 ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
            {statement.net > 0 ? "+" : statement.net < 0 ? MINUS : ""}{formatMoney(Math.abs(statement.net), currency)}
          </p>
          <dl className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-[var(--line)] pt-2.5 text-xs min-[420px]:grid-cols-2">
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">總付</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.paid, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">總收</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.received, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">手續費</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.fees, currency)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--muted)]">交易稅</dt><dd className="font-medium tabular-nums text-[var(--ink)]">{formatMoney(statement.taxes, currency)}</dd></div>
          </dl>
        </div>
        {statement.trades.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-6 text-center text-xs text-[var(--muted)]">
            {trades.length === 0 ? "還沒有交易。按上方「買進」記第一筆。" : "這個月沒有交易。"}
          </p>
        ) : (
          <div className="space-y-2">
            {statementGroups.map(({ holding, rows, summary: group }) => {
              const parts = [
                group.paid > 0 ? `買 ${formatMoney(group.paid, currency)}` : "",
                group.received > 0 ? `賣 ${formatMoney(group.received, currency)}` : "",
                group.fees > 0 ? `手續費 ${formatMoney(group.fees, currency)}` : "",
                group.taxes > 0 ? `交易稅 ${formatMoney(group.taxes, currency)}` : "",
              ].filter(Boolean);
              return (
                <div key={holding?.id ?? rows[0].holding_id} className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
                  <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] bg-[var(--paper)] px-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[var(--ink)]">
                        {holding?.ticker || holding?.name || "股票"}
                        {holding?.ticker && holding.name !== holding.ticker ? (
                          <span className="ml-1 text-[11px] font-normal text-[var(--muted)]">{holding.name}</span>
                        ) : null}
                        <span className="ml-1.5 rounded-md border border-[var(--line)] bg-white px-1 py-px text-[10px] font-medium text-[var(--muted)]">
                          {holding?.market === "US" ? "美股" : "台股"} · {rows.length} 筆
                        </span>
                      </p>
                      {parts.length ? (
                        <p className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">{parts.join(" · ")}</p>
                      ) : null}
                    </div>
                    <p className={`shrink-0 text-sm font-semibold tabular-nums ${group.net > 0 ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
                      {group.net > 0 ? "+" : group.net < 0 ? MINUS : ""}{formatMoney(Math.abs(group.net), currency)}
                    </p>
                  </div>
                  {rows.map((trade) => (
                    <TradeRow
                      key={trade.id}
                      trade={trade}
                      holding={holding}
                      currency={currency}
                      onOpen={openEditTrade}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <BottomSheet
        open={Boolean(tradeHolding)}
        onClose={() => setTradeHolding(null)}
        title={tradeTitle}
        description={tradeDescription}
      >
        {tradeHolding ? (
          <form onSubmit={(event) => void submitTrade(event)} className="space-y-3">
            {isUs && action === "buy" ? (
              <div className="grid grid-cols-2 gap-2">
                {([["usd", "申購 USD"], ["shares", "成交股數"]] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTradeMode(value)}
                    className={`min-h-10 rounded-xl text-xs transition ${tradeMode === value ? tabSelected : tabUnselected}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}

            {usdModeReadOnly ? (
              <label className={`block ${labelClass}`}>
                申購美金金額
                <input type="number" min="0.01" step="0.01" value={usdAmount} onChange={(event) => setUsdAmount(event.target.value)} className={`${fieldClass} mt-1`} />
              </label>
            ) : null}

            {action !== "dividend" ? (
              <div className="grid grid-cols-2 gap-2">
                <label className={labelClass}>
                  {usdModeReadOnly ? "換算股數" : "股數"}
                  <input
                    required
                    type="number"
                    inputMode={isUs ? "decimal" : "numeric"}
                    min={isUs ? "0.00001" : "1"}
                    step={isUs ? "any" : "1"}
                    value={usdModeReadOnly ? numericShares || "" : shares}
                    readOnly={usdModeReadOnly}
                    onChange={(event) => setShares(event.target.value)}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
                <label className={labelClass}>
                  單價（{isUs ? "USD" : "TWD"}）
                  <input
                    required
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    step={isUs ? "any" : "0.01"}
                    value={price}
                    onChange={(event) => setPrice(event.target.value)}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
              </div>
            ) : !isUs ? (
              <label className={`block ${labelClass}`}>
                股利金額（TWD）
                <input required type="number" inputMode="decimal" min="0.01" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className={`${fieldClass} mt-1`} />
              </label>
            ) : null}

            {isUs && action === "dividend" ? (
              <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                <label className={`block ${labelClass}`}>
                  美金稅前股息（USD）
                  <input type="number" min="0.01" step="0.01" value={dividendGrossUsd} onChange={(event) => setDividendGrossUsd(event.target.value)} className={`${fieldClass} mt-1`} />
                </label>
                <p className="text-xs text-[var(--muted)]">
                  預扣稅 30%：{formatUsd(usWithholding)} · 稅後實領 {formatUsd(Math.max(0, nativeGross - usWithholding))}
                </p>
              </div>
            ) : null}

            {isUs && action !== "dividend" && !sourceTransactionId ? (
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="台幣扣款狀態">
                {([[true, "還沒扣款（圈存中）"], [false, "已扣款"]] as const).map(([value, label]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={usPending === value}
                    onClick={() => setUsPending(value)}
                    className={`min-h-10 rounded-xl text-xs transition ${usPending === value ? tabSelected : tabUnselected}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}

            {isUs ? (
              <div className="space-y-1">
                <label className={`block ${labelClass}`}>
                  {usAwaiting
                    ? `圈存／預估台幣（TWD）`
                    : `實際${action === "sell" || action === "dividend" ? "入帳" : "扣款"}台幣金額（TWD）`}
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder={estimatedTwd ? estimatedTwd.toFixed(2) : "請輸入對帳實際金額"}
                    value={actualTwd}
                    onChange={(event) => setActualTwd(event.target.value)}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
                {usAwaiting && holdEstimateTwd > 0 && !actualTwd ? (
                  <button type="button" className="min-h-9 rounded-lg px-3 text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(String(holdEstimateTwd))}>
                    帶入圈存試算 {formatMoney(holdEstimateTwd, currency)}（匯率 × 1.05）
                  </button>
                ) : !usAwaiting && estimatedTwd > 0 && !actualTwd ? (
                  <button type="button" className="min-h-9 rounded-lg px-3 text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(estimatedTwd.toFixed(2))}>
                    帶入參考匯率試算 {formatMoney(estimatedTwd, currency)}
                  </button>
                ) : null}
                {usAwaiting ? (
                  <p className="text-[11px] leading-relaxed text-[var(--muted)]">
                    填銀行 App 被圈存的金額（帳戶餘額減可用餘額），扣款後再按「確認實扣」改成實際金額，多圈的會自動還回可用。
                  </p>
                ) : null}
              </div>
            ) : null}


            <label className={`block ${labelClass}`}>
              {action === "dividend" ? "入帳日期" : "成交日期"}
              <input
                required
                type="date"
                max={today}
                value={date}
                onChange={(event) => {
                  setDate(event.target.value);
                  setSettlementDate(settlementDateFor(tradeHolding, event.target.value));
                }}
                className={`${fieldClass} mt-1`}
              />
            </label>

            {usAwaiting ? (
              <label className={`block ${labelClass}`}>
                扣款日（銀行撥扣日）
                <input
                  required
                  type="date"
                  value={settlementDate}
                  onChange={(event) => setSettlementDate(event.target.value)}
                  className={`${fieldClass} mt-1`}
                />
              </label>
            ) : null}

            <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">
              <p>
                {summaryLabel} <strong className="tabular-nums text-[var(--ink)]">{tradeTotal > 0 ? formatMoney(tradeTotal, currency) : "—"}</strong>
                {summaryParts.length ? `（${summaryParts.join(" · ")}）` : ""}
              </p>
              <p className="mt-0.5 text-[11px]">{settlementLine}</p>
            </div>

            <details
              open={detailsOpen}
              onToggle={(event) => setDetailsPref(event.currentTarget.open)}
              className="group rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3"
            >
              <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between text-xs font-medium text-[var(--muted)] [&::-webkit-details-marker]:hidden">
                調整費用與交割
                <span aria-hidden className="text-sm transition-transform group-open:rotate-90">›</span>
              </summary>
              <div className="space-y-3 pb-3">
                {!sourceTransactionId ? (
                  <label className={`block ${labelClass}`}>
                    交割存款
                    <select value={bankId} onChange={(event) => setBankId(event.target.value)} className={`${fieldClass} mt-1`}>
                      {bankHoldings.map((bank) => (
                        <option key={bank.id} value={bank.id}>
                          {bank.name}（餘額 {formatMoney(bank.amount, currency)}）
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {action !== "dividend" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <label className={labelClass}>
                      手續費（{isUs ? "USD" : "TWD"}）
                      <input
                        type="number"
                        min="0"
                        step={isUs ? "0.01" : "1"}
                        value={fee === "" ? feeEstimate || "" : fee}
                        onChange={(event) => setFee(event.target.value)}
                        className={`${fieldClass} mt-1`}
                      />
                    </label>
                    {action === "sell" && !isUs ? (
                      <label className={labelClass}>
                        證交稅（TWD）
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={tax === "" ? taxEstimate || "" : tax}
                          onChange={(event) => setTax(event.target.value)}
                          className={`${fieldClass} mt-1`}
                        />
                      </label>
                    ) : null}
                    {isTwTrade ? (
                      <label className={labelClass}>
                        交割日（T+2）
                        <input
                          required
                          type="date"
                          value={settlementDate}
                          onChange={(event) => setSettlementDate(event.target.value)}
                          className={`${fieldClass} mt-1`}
                        />
                      </label>
                    ) : null}
                  </div>
                ) : null}

                {isTwTrade ? (
                  <p className="text-[11px] text-[var(--muted)]">
                    金額 ≤ {formatMoney(TAIWAN_ONE_DOLLAR_FEE_LIMIT, currency)} 時，手續費只收 1 元
                  </p>
                ) : null}

                {action === "buy" && !sourceTransactionId ? (
                  <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]">
                    <input type="checkbox" checked={fundedByDividend} onChange={(event) => setFundedByDividend(event.target.checked)} />
                    使用股息再投入
                  </label>
                ) : null}
              </div>
            </details>

            {error ? <p className="text-sm text-rose-600">{error}</p> : null}
            <button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] text-sm font-semibold text-[#15803D]">
              {busy ? "儲存中…" : "儲存交易"}
            </button>
          </form>
        ) : null}
      </BottomSheet>

      <BottomSheet
        open={Boolean(editingTrade)}
        onClose={() => setEditingTrade(null)}
        title={`編輯交易${editingTrade ? ` · ${editingHolding?.ticker || editingHolding?.name || "股票"}` : ""}`}
        description="修改後會重算該檔持股、成本與損益；已交割的金額差額也會回補或扣回存款。"
      >
        {editingTrade ? (
          <form onSubmit={(event) => void submitTradeEdit(event)} className="space-y-3">
            {editingTrade.action === "dividend" ? (
              editingIsUs ? (
                <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
                  <label className={`block ${labelClass}`}>
                    美金稅前股息（USD）
                    <input type="number" min="0.01" step="0.01" value={editNativeAmount} onChange={(event) => setEditNativeAmount(event.target.value)} className={`${fieldClass} mt-1`} />
                  </label>
                  <label className={`block ${labelClass}`}>
                    美股預扣稅（USD）
                    <input type="number" min="0" step="0.01" value={editNativeTax} onChange={(event) => setEditNativeTax(event.target.value)} className={`${fieldClass} mt-1`} />
                  </label>
                  <p className="text-xs text-[var(--muted)]">稅後 USD {formatUsd(Math.max(0, Number(editNativeAmount || 0) - editNativeTaxValue))}</p>
                </div>
              ) : (
                <label className={`block ${labelClass}`}>
                  股利金額（TWD）
                  <input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} />
                </label>
              )
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <label className={labelClass}>
                  股數
                  <input
                    type="number"
                    min={editingIsUs ? "0.00001" : "1"}
                    step={editingIsUs ? "0.00001" : "1"}
                    value={editShares}
                    onChange={(event) => setEditShares(event.target.value)}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
                <label className={labelClass}>
                  單價（{editingIsUs ? "USD" : "TWD"}）
                  <input type="number" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} />
                </label>
              </div>
            )}

            {editingIsUs ? (
              <label className={`block ${labelClass}`}>
                實際台幣{editingTrade.action === "sell" || editingTrade.action === "dividend" ? "入帳" : "扣款"}金額（TWD）
                <input type="number" min="0.01" step="0.01" value={editActualTwd} onChange={(event) => setEditActualTwd(event.target.value)} className={`${fieldClass} mt-1`} />
              </label>
            ) : null}

            {editingTrade.action !== "dividend" ? (
              <div className="grid grid-cols-2 gap-2">
                <label className={labelClass}>
                  實際手續費（{editingIsUs ? "USD" : "TWD"}）
                  <input
                    type="number"
                    min="0"
                    step={editingIsUs ? "0.01" : "1"}
                    value={editFee}
                    onChange={(event) => setEditFee(event.target.value)}
                    className={`${fieldClass} mt-1`}
                  />
                </label>
                {editingTrade.action === "sell" && !editingIsUs ? (
                  <label className={labelClass}>
                    證交稅（TWD）
                    <input type="number" min="0" step="1" value={editTax} onChange={(event) => setEditTax(event.target.value)} className={`${fieldClass} mt-1`} />
                  </label>
                ) : null}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <label className={labelClass}>
                成交日期
                <input type="date" required value={editDate} onChange={(event) => setEditDate(event.target.value)} className={`${fieldClass} mt-1`} />
              </label>
              {editingTrade.action !== "dividend" ? (
                <label className={labelClass}>
                  交割日期
                  <input type="date" value={editSettlementDate} onChange={(event) => setEditSettlementDate(event.target.value)} className={`${fieldClass} mt-1`} />
                </label>
              ) : null}
            </div>

            {editStatusText ? (
              <p className="px-1 text-[11px] text-[var(--muted)]">{editStatusText}</p>
            ) : null}

            {editingTrade.action === "buy" ? (
              <label className="flex min-h-9 items-center gap-2 text-xs text-[var(--muted)]">
                <input type="checkbox" checked={editFundedByDividend} onChange={(event) => setEditFundedByDividend(event.target.checked)} />
                使用股息再投入
              </label>
            ) : null}

            <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">
              {editingIsUs ? `隱含 USD/TWD ${editFxValue > 0 ? editFxValue.toFixed(6) : "—"} · ` : "更新後台幣金額 "}
              <strong className="text-[var(--ink)]">{formatMoney(editTotal, currency)}</strong>
              {editingIsUs ? ` · 匯率換算手續費 ${formatMoney(editFeeValue * editFxValue, currency)}` : ""}
            </p>

            {error ? <p className="text-sm text-rose-600">{error}</p> : null}
            <button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]">
              {busy ? "儲存中…" : "儲存交易修改"}
            </button>
            <div className="flex justify-center">
              <button type="button" disabled={busy} onClick={() => void deleteEditingTrade()} className={undoPill}>
                刪除這筆交易
              </button>
            </div>
          </form>
        ) : null}
      </BottomSheet>
    </div>
  );
}
