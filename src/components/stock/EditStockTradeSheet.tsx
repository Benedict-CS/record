"use client";

import { useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/ToastProvider";
import { defaultFundingHoldingId, fieldClass, labelClass, settlementDateFor, undoPill } from "@/components/stock/styles";
import { roundMoney } from "@/lib/calculator";
import {
  settleStockTrade,
  softDeleteStockTrade,
  unsettleStockTrade,
  updateStockTradeFeeAndPrice,
} from "@/lib/db/stock-trades";
import { formatMoney, formatMonthDay, todayLocal } from "@/lib/format";
import { formatUsdAmount } from "@/lib/stock-trade-draft";
import { computeTradeTotal, roundStockPrice } from "@/lib/stocks";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTrade } from "@/lib/types";

/** Edit or delete one recorded trade. Mount with key={trade.id}. */
export function EditStockTradeSheet({
  trade,
  holding,
  bankHoldings,
  onClose,
}: {
  trade: StockTrade;
  holding: Holding | undefined;
  bankHoldings: Holding[];
  onClose: () => void;
}) {
  const { book } = useBook();
  const { show } = useToast();
  const confirm = useConfirm();
  const currency = book?.currency ?? "TWD";
  const today = todayLocal();
  const isUs = holding?.market === "US";
  const defaultBankId = defaultFundingHoldingId(bankHoldings);
  const bankNameOf = (id: string | null | undefined) =>
    bankHoldings.find((bank) => bank.id === id)?.name ?? "存款";

  const [editShares, setEditShares] = useState(String(trade.shares));
  const [editPrice, setEditPrice] = useState(
    trade.action === "dividend" && isUs ? "" : roundStockPrice(trade.price).toFixed(2),
  );
  const [editFee, setEditFee] = useState(String(trade.fee));
  const [editTax, setEditTax] = useState(String(trade.action === "sell" ? trade.tax : 0));
  const [editNativeAmount, setEditNativeAmount] = useState(
    Number(trade.native_amount ?? (trade.action === "dividend" ? trade.price : trade.shares * trade.price)).toFixed(2),
  );
  const [editNativeTax, setEditNativeTax] = useState(String(trade.native_tax ?? 0));
  const [editActualTwd, setEditActualTwd] = useState(String(trade.total_amount));
  const [editDate, setEditDate] = useState(trade.trade_date);
  // The settlement day moves with the trade day until it is set by hand. Dividends and
  // US trades recorded with the real amount have one day for both.
  const storedSettlementDate = trade.settlement_date ?? trade.trade_date;
  const settlementAfter = (date: string) =>
    storedSettlementDate === trade.trade_date ? date : settlementDateFor(holding, date);
  const [editSettlementDate, setEditSettlementDate] = useState(storedSettlementDate);
  const [ownSettlementDate, setOwnSettlementDate] = useState(
    () => settlementAfter(trade.trade_date) !== storedSettlementDate,
  );
  const [editFundedByDividend, setEditFundedByDividend] = useState(Boolean(trade.funded_by_dividend));
  const editFx = trade.fx_rate ?? book?.stock_usd_twd_rate ?? 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const editSharesValue = Number(editShares || 0);
  const editPriceValue = Number(editPrice || 0);
  const editFeeValue = Number(editFee || 0);
  const editTaxValue = Number(editTax || 0);
  const editNativeTaxValue = Number(editNativeTax || 0);
  // Keep the stored USD amount (e.g. 600.00) unless shares or price change:
  // shares × price is off by a few cents after rounding.
  const sharesOrPriceChanged =
    editSharesValue !== trade.shares || editPriceValue !== roundStockPrice(trade.price);
  const editUsdGross = trade.action === "dividend" ? Number(editNativeAmount || 0) : sharesOrPriceChanged || trade.native_amount == null
      ? editSharesValue * editPriceValue
      : trade.native_amount;
  const editUsdTax = trade.action === "dividend" ? Number(editNativeTax || 0) : editTaxValue;
  const editNativeNet = trade.action === "buy"
    ? editUsdGross + editFeeValue
    : trade.action === "sell"
      ? Math.max(0, editUsdGross - editFeeValue - editTaxValue)
      : Math.max(0, editUsdGross - editUsdTax);
  const editFxValue = isUs && Number(editActualTwd) > 0 && editNativeNet > 0
    ? Number(editActualTwd) / editNativeNet
    : editFx;
  const editTotal = isUs
    ? Number(editActualTwd || 0)
    : trade.action === "dividend"
      ? Number(editPrice || 0)
      : computeTradeTotal({ action: trade.action, shares: editSharesValue, price: editPriceValue, fee: editFeeValue, tax: editTaxValue });

  // Read-only settlement status for the edit sheet; auto-settlement owns the flag.
  const editStatusText = (() => {
    if (trade.action === "dividend") return "";
    const due = editSettlementDate || trade.trade_date;
    if (trade.settlement_status === "settled") {
      if (due > today) {
        return isUs
          ? `儲存後改回圈存中，${formatMonthDay(due)} 再確認實際金額`
          : `儲存後改回待交割，${formatMonthDay(due)} 自動交割`;
      }
      return `已交割 ${formatMonthDay(due)}`;
    }
    // US 圈存 trades only settle through 確認實扣 with the real amount.
    if (isUs) return `圈存中 · ${formatMonthDay(due)} ${trade.action === "sell" ? "入帳後到「圈存中」按「確認入帳」" : "扣款後到「圈存中」按「確認實扣」"}`;
    if (due <= today) return "交割日已到，儲存後立即交割";
    if (!trade.bank_holding_id && !trade.source_tx_id) {
      return `${formatMonthDay(due)} 交割 · 尚未指定${trade.action === "sell" ? "入帳" : "扣款"}帳戶`;
    }
    return `${formatMonthDay(due)} 自動交割`;
  })();

  async function submitTradeEdit(event: FormEvent) {
    event.preventDefault();
    const tradeIsDividend = trade.action === "dividend";
    const nativeAmount = isUs ? editUsdGross : tradeIsDividend ? Number(editPrice || 0) : editSharesValue * editPriceValue;
    const feeTwd = isUs ? roundMoney(editFeeValue * editFxValue) : editFeeValue;
    const taxTwd = isUs ? tradeIsDividend ? 0 : roundMoney(editTaxValue * editFxValue) : editTaxValue;
    if (!tradeIsDividend && (!Number.isFinite(editSharesValue) || editSharesValue <= 0 || !Number.isFinite(editPriceValue) || editPriceValue <= 0)) {
      setError("請輸入有效的股數和成交價");
      return;
    }
    if (!isUs && !tradeIsDividend && !Number.isInteger(editSharesValue)) {
      setError("台股股數請輸入整數");
      return;
    }
    if (isUs && (editTotal <= 0 || editFxValue <= 0)) {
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
      await updateStockTradeFeeAndPrice(trade.id, {
        shares: tradeIsDividend ? 0 : editSharesValue,
        price: tradeIsDividend && isUs ? nativeAmount : editPriceValue,
        fee: isUs ? editFeeValue : feeTwd,
        tax: isUs ? 0 : editTaxValue,
        fee_twd: feeTwd,
        tax_twd: taxTwd,
        total_amount: editTotal,
        native_amount: nativeAmount,
        native_fee: isUs ? editFeeValue : feeTwd,
        native_tax: isUs ? tradeIsDividend ? Number(editNativeTax || 0) : editTaxValue : editTaxValue,
        fx_rate: isUs ? editFxValue : 1,
        funded_by_dividend: editFundedByDividend,
        trade_date: editDate,
        settlement_date: editSettlementDate,
      });
      if (!tradeIsDividend) {
        const due = editSettlementDate || editDate;
        const now = todayLocal();
        if (trade.settlement_status === "settled" && due > now) {
          // Settlement moved into the future: hand the trade back to auto-settlement.
          await unsettleStockTrade(trade.id);
        } else if (trade.settlement_status === "pending" && due <= now && !isUs) {
          // US 圈存 trades settle only through 確認實扣 with the real amount.
          const fundedAlready = Boolean(trade.bank_holding_id || trade.source_tx_id);
          if (fundedAlready || defaultBankId) {
            await settleStockTrade(trade.id, fundedAlready ? undefined : defaultBankId);
          }
        }
      }
      void runSync();
      show(`已更新交易紀錄，交易金額 ${formatMoney(editTotal, currency)}`, { variant: "success" });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新交易失敗");
    } finally {
      setBusy(false);
    }
  }

  async function deleteEditingTrade() {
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
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "刪除交易失敗");
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={`編輯交易 · ${holding?.ticker || holding?.name || "股票"}`}
      description="儲存後會重算持股、成本與損益；已交割的差額會退回或扣回存款。"
    >
      <form onSubmit={(event) => void submitTradeEdit(event)} className="space-y-3">
      {trade.action === "dividend" ? (
        isUs ? (
          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
            <label className={`block ${labelClass}`}>
              美金稅前股息（USD）
              <input type="number" inputMode="decimal" min="0.01" step="0.01" value={editNativeAmount} onChange={(event) => setEditNativeAmount(event.target.value)} className={`${fieldClass} mt-1`} />
            </label>
            <label className={`block ${labelClass}`}>
              美股預扣稅（USD）
              <input type="number" inputMode="decimal" min="0" step="0.01" value={editNativeTax} onChange={(event) => setEditNativeTax(event.target.value)} className={`${fieldClass} mt-1`} />
            </label>
            <p className="text-xs text-[var(--muted)]">稅後 {formatUsdAmount(Math.max(0, Number(editNativeAmount || 0) - editNativeTaxValue))}</p>
          </div>
        ) : (
          <label className={`block ${labelClass}`}>
            股利金額（TWD）
            <input type="number" inputMode="decimal" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} />
          </label>
        )
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <label className={labelClass}>
            股數
            <input
              type="number"
                inputMode="decimal"
              min={isUs ? "0.00001" : "1"}
              step={isUs ? "0.00001" : "1"}
              value={editShares}
              onChange={(event) => setEditShares(event.target.value)}
              className={`${fieldClass} mt-1`}
            />
          </label>
          <label className={labelClass}>
            單價（{isUs ? "USD" : "TWD"}）
            <input type="number" inputMode="decimal" min="0.01" step="0.01" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} className={`${fieldClass} mt-1`} />
          </label>
        </div>
      )}

      {isUs ? (
        <label className={`block ${labelClass}`}>
          {trade.settlement_status === "pending" ? "圈存／預估台幣" : "實際台幣"}{trade.action === "sell" || trade.action === "dividend" ? "入帳" : "扣款"}金額（TWD）
          <input type="number" inputMode="decimal" min="0.01" step="0.01" value={editActualTwd} onChange={(event) => setEditActualTwd(event.target.value)} className={`${fieldClass} mt-1`} />
        </label>
      ) : null}

      {trade.action !== "dividend" ? (
        <div className="grid grid-cols-2 gap-2">
          <label className={labelClass}>
            實際手續費（{isUs ? "USD" : "TWD"}）
            <input
              type="number"
                inputMode="decimal"
              min="0"
              step={isUs ? "0.01" : "1"}
              value={editFee}
              onChange={(event) => setEditFee(event.target.value)}
              className={`${fieldClass} mt-1`}
            />
          </label>
          {trade.action === "sell" && !isUs ? (
            <label className={labelClass}>
              證交稅（TWD）
              <input type="number" inputMode="decimal" min="0" step="1" value={editTax} onChange={(event) => setEditTax(event.target.value)} className={`${fieldClass} mt-1`} />
            </label>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <label className={labelClass}>
          {trade.action === "dividend" ? "入帳日期" : "成交日期"}
          <input
            type="date"
            required
            max={trade.trade_date > today ? trade.trade_date : today}
            value={editDate}
            onChange={(event) => {
              setEditDate(event.target.value);
              if (!ownSettlementDate) setEditSettlementDate(settlementAfter(event.target.value));
            }}
            className={`${fieldClass} mt-1`}
          />
        </label>
        {trade.action !== "dividend" ? (
          <label className={labelClass}>
            交割日期
            <input
              type="date"
              required
              value={editSettlementDate}
              onChange={(event) => {
                setOwnSettlementDate(true);
                setEditSettlementDate(event.target.value);
              }}
              className={`${fieldClass} mt-1`}
            />
          </label>
        ) : null}
      </div>

      {editStatusText ? (
        <p className="px-1 text-[11px] text-[var(--muted)]">{editStatusText}</p>
      ) : null}

      {trade.action === "buy" ? (
        <label className="flex min-h-11 items-center gap-2 text-xs text-[var(--muted)]">
          <input type="checkbox" className="h-5 w-5 accent-[var(--accent)]" checked={editFundedByDividend} onChange={(event) => setEditFundedByDividend(event.target.checked)} />
          使用股息再投入
        </label>
      ) : null}

      <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs text-[var(--muted)]">
        {isUs ? `換算匯率 ${editFxValue > 0 ? editFxValue.toFixed(4) : "—"} · ` : "更新後台幣金額 "}
        <strong className="text-[var(--ink)]">{formatMoney(editTotal, currency)}</strong>
        {isUs ? ` · 手續費約 ${formatMoney(editFeeValue * editFxValue, currency)}` : ""}
      </p>

      {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
      <button disabled={busy} className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-[0.99] disabled:opacity-60">
        {busy ? "儲存中…" : "儲存交易修改"}
      </button>
      <div className="flex justify-center">
        <button type="button" disabled={busy} onClick={() => void deleteEditingTrade()} className={undoPill}>
          刪除這筆交易
        </button>
      </div>
    </form>
    </BottomSheet>
  );
}
