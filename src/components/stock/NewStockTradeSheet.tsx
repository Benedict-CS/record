"use client";

import { useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useToast, type ToastAction } from "@/components/ToastProvider";
import {
  defaultFundingHoldingId,
  fieldClass,
  labelClass,
  settlementCopy,
  settlementDateFor,
  tabSelected,
  tabUnselected,
  undoPill,
} from "@/components/stock/styles";
import { createStockTrade, updateStockUsdTwdRate } from "@/lib/db/stock-trades";
import { formatMoney, formatMonthDay, todayLocal } from "@/lib/format";
import { computeTradeDraft, formatUsdAmount, fxLooksWrong } from "@/lib/stock-trade-draft";
import { TAIWAN_ONE_DOLLAR_FEE_LIMIT, defaultSettlementDate, formatShares, formatUsd } from "@/lib/stocks";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTradeAction, Transaction } from "@/lib/types";

/** What to open the form with. A new `key` always starts a fresh form. */
export interface NewTradeRequest {
  key: number;
  holding: Holding;
  action: StockTradeAction;
  /** 定期定額 row being filled in: its cash has already left the bank. */
  contribution?: Transaction;
  date?: string;
  shares?: string;
  price?: string;
  fee?: string;
  twd?: string;
  /** 美股股利: USD before tax. */
  grossUsd?: string;
  tradeMode?: "usd" | "shares";
}

/** 買進／賣出／記錄股利. Mount with key={request.key}; its state starts from the request. */
export function NewStockTradeSheet({
  request,
  bankHoldings,
  heldShares,
  onClose,
  tradeSavedAction,
}: {
  request: NewTradeRequest;
  bankHoldings: Holding[];
  /** Shares held now, for 賣出. */
  heldShares: number;
  onClose: () => void;
  /** Button in the message after a buy or sell is saved. */
  tradeSavedAction?: ToastAction;
}) {
  const { bookId, book } = useBook();
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";
  const usdTwdRate = book?.stock_usd_twd_rate ?? 0;
  const today = todayLocal();
  const { holding, action, contribution } = request;
  const sourceTransactionId = contribution?.id ?? null;

  const [tradeMode, setTradeMode] = useState<"usd" | "shares">(request.tradeMode ?? "usd");
  const [shares, setShares] = useState(request.shares ?? "");
  const [price, setPrice] = useState(request.price ?? "");
  const [fee, setFee] = useState(request.fee ?? "");
  const [tax, setTax] = useState("");
  const [usdAmount, setUsdAmount] = useState("600");
  const [actualTwd, setActualTwd] = useState(request.twd ?? "");
  const [dividendGrossUsd, setDividendGrossUsd] = useState(request.grossUsd ?? "");
  const [date, setDate] = useState(request.date ?? today);
  const [settlementDate, setSettlementDate] = useState(() => settlementDateFor(holding, request.date ?? today));
  const defaultBankId = defaultFundingHoldingId(bankHoldings);
  const [bankId, setBankId] = useState(sourceTransactionId ? "" : defaultBankId);
  const [busy, setBusy] = useState(false);
  const [fundedByDividend, setFundedByDividend] = useState(false);
  const [detailsPref, setDetailsPref] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  // 複委託: true = the bank has only 圈存 the money; the real TWD comes later.
  const [usPending, setUsPending] = useState(true);

  const draft = computeTradeDraft({
    holding, action, tradeMode, shares, price, fee, tax, usdAmount, dividendGrossUsd, actualTwd, usdTwdRate,
  });
  const {
    isUs, byUsdAmount, feeEstimate, taxEstimate, nativeGross, usWithholding, usNet, estimatedTwd, holdEstimateTwd,
  } = draft;
  const priceValue = draft.price;
  const feeValue = draft.fee;
  const taxValue = draft.tax;
  const shareCount = draft.shares;
  const actualTwdValue = draft.actualTwd;
  const effectiveFx = draft.fx;
  const tradeTotal = draft.total;
  const usAwaiting = isUs && action !== "dividend" && usPending && !sourceTransactionId;
  const fxWarning = isUs && actualTwdValue > 0 && fxLooksWrong(effectiveFx, usdTwdRate)
    ? `換算匯率 ${effectiveFx.toFixed(2)}，和參考匯率 ${usdTwdRate.toFixed(2)} 差很多，請再確認金額。`
    : "";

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

  async function submitTrade(event: FormEvent) {
    event.preventDefault();
    if (!bookId) return;
    if (!bankId && !sourceTransactionId) {
      setError(bankHoldings.length === 0 ? "請先新增一個活存帳戶，交易才能扣款／入帳" : "請選擇要扣款／入帳的台幣存款");
      setDetailsPref(true);
      return;
    }
    if (action !== "dividend" && (!Number.isFinite(shareCount) || shareCount <= 0 || !Number.isFinite(priceValue) || priceValue <= 0)) {
      setError("請輸入有效的股數和成交價");
      return;
    }
    if (holding.market !== "US" && action !== "dividend" && !Number.isInteger(shareCount)) {
      setError("台股股數請輸入整數");
      return;
    }
    if (action === "dividend" && ((!isUs && !(priceValue > 0)) || (isUs && !(nativeGross > 0)))) {
      setError("請輸入有效的股利金額");
      return;
    }
    if (isUs && (!Number.isFinite(actualTwdValue) || actualTwdValue <= 0 || effectiveFx <= 0)) {
      setError(
        usAwaiting
          ? "請輸入圈存或預估的台幣金額（銀行 App 的圈存金額，或券商顯示的台幣成本）"
          : "請輸入實際扣款／入帳的台幣金額",
      );
      return;
    }
    if (!Number.isFinite(feeValue) || feeValue < 0 || !Number.isFinite(taxValue) || taxValue < 0) {
      setError("費用金額無效");
      setDetailsPref(true);
      return;
    }
    if (sourceTransactionId) {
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
        holding_id: holding.id,
        bank_holding_id: bankId || null,
        action,
        trade_date: date,
        settlement_date: usAwaiting ? settlementDate : action === "dividend" || isUs ? date : settlementDate,
        settlement_status: settledNow ? "settled" : "pending",
        shares: action === "dividend" ? 0 : shareCount,
        price: action === "dividend" && isUs ? nativeGross : priceValue,
        fee: feeValue,
        tax: isUs ? 0 : taxValue,
        total_amount: tradeTotal,
        source_tx_id: sourceTransactionId,
        note: usDividend
          ? `USD 稅前股息 ${formatUsd(nativeGross)} · 預扣 ${formatUsd(usWithholding)}`
          : action === "dividend" ? "股利" : "",
        native_amount: isUs ? nativeGross : action === "dividend" ? priceValue : shareCount * priceValue,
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
            ? action === "buy"
              ? `已記錄買進（圈存中），${formatMonthDay(settlementDate)} 扣款後按「確認實扣」`
              : `已記錄賣出，${formatMonthDay(settlementDate)} 入帳後按「確認入帳」`
            : settledNow
            ? action === "buy"
              ? `已記錄買進，從 ${selectedBankName} 扣款 ${formatMoney(tradeTotal, currency)}`
              : `已記錄賣出，入帳到 ${selectedBankName} ${formatMoney(tradeTotal, currency)}`
            : `已記錄${action === "buy" ? "買進" : "賣出"}，${settlementCopy(action, settlementDate, selectedBankName)}`;
      show(message, action !== "dividend" && tradeSavedAction
        ? { variant: "success", action: tradeSavedAction, duration: 8000 }
        : { variant: "success" });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "儲存交易失敗");
    } finally {
      setBusy(false);
    }
  }

  const tradeTitle = `${action === "buy" ? "買進" : action === "sell" ? "賣出" : "記錄股利"}${` · ${holding.name}`}`;
  const tradeDescription = isUs
    ? "美股價格以 USD 輸入，實際扣款／入帳以 TWD 記錄。"
    : action === "buy"
      ? undefined
      : action === "sell"
        ? "依成交通知輸入股數、單價與日期。"
        : undefined;

  // One-line summary: "扣款 $4,747（手續費 $1 · 12/17 交割）".
  const summaryLabel = usAwaiting
    ? action === "buy" ? "圈存／預估扣款" : "預估入帳"
    : action === "buy" ? "扣款" : "入帳";
  const summaryParts = [
    action !== "dividend" && feeValue > 0
      ? `手續費 ${isUs ? formatUsdAmount(feeValue) : formatMoney(feeValue, currency)}`
      : "",
    action === "sell" && !isUs && taxValue > 0 ? `證交稅 ${formatMoney(taxValue, currency)}` : "",
    isUs ? `USD/TWD ${effectiveFx > 0 ? effectiveFx.toFixed(4) : "待輸入"}` : "",
    isUs && action === "dividend" ? `稅後 ${formatUsdAmount(usNet)}` : "",
    isTwTrade ? `${formatMonthDay(settlementDate)} 交割` : "",
  ].filter(Boolean);
  const settlementLine = sourceTransactionId
    ? "已從定期定額移入股票資產，這次補記不會重複扣款。"
    : usAwaiting
      ? action === "buy"
        ? `先從可用金額預留；${formatMonthDay(settlementDate)} ${selectedBankName} 扣款後，按「確認實扣」輸入實際金額。`
        : `${formatMonthDay(settlementDate)} 入帳到 ${selectedBankName} 後，按「確認入帳」輸入實際金額。`
      : action === "dividend" || isUs || settlementDate <= today
      ? `儲存後直接${action === "buy" ? `從 ${selectedBankName} 扣款` : `入帳到 ${selectedBankName}`}`
      : settlementCopy(action, settlementDate, selectedBankName);

  return (
    <BottomSheet open onClose={onClose} title={tradeTitle} description={tradeDescription}>
      <form onSubmit={(event) => void submitTrade(event)} className="space-y-3">
        {isUs && action === "buy" ? (
          <div className="grid grid-cols-2 gap-2">
            {([["usd", "申購 USD"], ["shares", "成交股數"]] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={tradeMode === value}
                onClick={() => setTradeMode(value)}
                className={`min-h-11 rounded-xl text-xs transition ${tradeMode === value ? tabSelected : tabUnselected}`}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}

        {byUsdAmount ? (
          <label className={`block ${labelClass}`}>
            申購美金金額
            <input type="number" inputMode="decimal" min="0.01" step="0.01" value={usdAmount} onChange={(event) => setUsdAmount(event.target.value)} className={`${fieldClass} mt-1`} />
          </label>
        ) : null}

        {action !== "dividend" ? (
          <div className="grid grid-cols-2 gap-2">
            <label className={labelClass}>
              {byUsdAmount ? "換算股數" : "股數"}
              <input
                required
                type="number"
                inputMode={isUs ? "decimal" : "numeric"}
                min={isUs ? "0.00001" : "1"}
                step={isUs ? "any" : "1"}
                value={byUsdAmount ? shareCount || "" : shares}
                readOnly={byUsdAmount}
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

        {action === "sell" && heldShares > 0 ? (
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
            <span className="tabular-nums">目前持有 {formatShares(heldShares)}</span>
            <button type="button" className={undoPill} onClick={() => setShares(String(heldShares))}>全部賣出</button>
          </div>
        ) : null}

        {isUs && action === "dividend" ? (
          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
            <label className={`block ${labelClass}`}>
              美金稅前股息（USD）
              <input type="number" inputMode="decimal" min="0.01" step="0.01" value={dividendGrossUsd} onChange={(event) => setDividendGrossUsd(event.target.value)} className={`${fieldClass} mt-1`} />
            </label>
            <p className="text-xs text-[var(--muted)]">
              預扣稅 30%：{formatUsdAmount(usWithholding)} · 稅後實領 {formatUsdAmount(usNet)}
            </p>
          </div>
        ) : null}

        {isUs && action !== "dividend" && !sourceTransactionId ? (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="台幣交割狀態">
            {([[true, action === "sell" ? "還沒入帳" : "還沒扣款（圈存中）"], [false, action === "sell" ? "已入帳" : "已扣款"]] as const).map(([value, label]) => (
              <button
                key={String(value)}
                type="button"
                role="radio"
                aria-checked={usPending === value}
                onClick={() => setUsPending(value)}
                className={`min-h-11 rounded-xl text-xs transition ${usPending === value ? tabSelected : tabUnselected}`}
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
                ? action === "sell" ? "預估入帳台幣（TWD）" : "圈存／預估台幣（TWD）"
                : `實際${action === "sell" || action === "dividend" ? "入帳" : "扣款"}台幣金額（TWD）`}
              <input
                required
                type="number"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                placeholder={estimatedTwd ? estimatedTwd.toFixed(2) : "請輸入對帳實際金額"}
                value={actualTwd}
                onChange={(event) => setActualTwd(event.target.value)}
                className={`${fieldClass} mt-1`}
              />
            </label>
            {usAwaiting && action === "buy" && holdEstimateTwd > 0 && !actualTwd ? (
              <button type="button" className="min-h-11 rounded-lg px-3 text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(String(holdEstimateTwd))}>
                帶入圈存試算 {formatMoney(holdEstimateTwd, currency)}（匯率 × 1.05）
              </button>
            ) : (!usAwaiting || action === "sell") && estimatedTwd > 0 && !actualTwd ? (
              <button type="button" className="min-h-11 rounded-lg px-3 text-[11px] font-medium text-[#2563EB]" onClick={() => setActualTwd(estimatedTwd.toFixed(2))}>
                用參考匯率 {usdTwdRate.toFixed(2)} 試算 {formatMoney(estimatedTwd, currency)}
              </button>
            ) : null}
            {fxWarning ? <p className="text-[11px] leading-relaxed text-[#B45309]">{fxWarning}</p> : null}
            {usAwaiting && action === "buy" ? (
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
              setSettlementDate(settlementDateFor(holding, event.target.value));
            }}
            className={`${fieldClass} mt-1`}
          />
        </label>

        {usAwaiting ? (
          <label className={`block ${labelClass}`}>
            {action === "sell" ? "預計入帳日" : "扣款日（銀行撥扣日）"}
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
          className="group rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3"
        >
          <summary
            onClick={(event) => {
              // State owns open/closed; the native toggle would race with typing.
              event.preventDefault();
              setDetailsPref(!detailsOpen);
            }}
            className="flex min-h-11 cursor-pointer list-none items-center justify-between text-xs font-medium text-[var(--muted)] [&::-webkit-details-marker]:hidden">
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
                    inputMode="decimal"
                    min="0"
                    step={isUs ? "0.01" : "1"}
                    placeholder={String(feeEstimate)}
                    value={fee}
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
                      placeholder={String(taxEstimate)}
                      value={tax}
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
              <label className="flex min-h-11 items-center gap-2 text-xs text-[var(--muted)]">
                <input type="checkbox" className="h-5 w-5 accent-[var(--accent)]" checked={fundedByDividend} onChange={(event) => setFundedByDividend(event.target.checked)} />
                使用股息再投入
              </label>
            ) : null}
          </div>
        </details>

        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
        <button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] text-sm font-semibold text-[#15803D] transition hover:bg-[#DCFCE7] active:scale-[0.99] disabled:opacity-60">
          {busy ? "儲存中…" : "儲存交易"}
        </button>
      </form>
    </BottomSheet>
  );
}
