"use client";

import { useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useToast } from "@/components/ToastProvider";
import { defaultFundingHoldingId, fieldClass, labelClass, softBlue } from "@/components/stock/styles";
import { roundMoney } from "@/lib/calculator";
import { confirmUsStockTrade, updateStockUsdTwdRate } from "@/lib/db/stock-trades";
import { formatMoney } from "@/lib/format";
import { formatUsdAmount, fxLooksWrong, tradeNativeNet } from "@/lib/stock-trade-draft";
import { formatShares } from "@/lib/stocks";
import { runSync } from "@/lib/sync/engine";
import type { Holding, StockTrade } from "@/lib/types";

/** 確認實扣／確認入帳: replace a 圈存 estimate with the bank's real TWD amount. Mount with key={trade.id}. */
export function ConfirmUsTradeSheet({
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
  const { bookId, book } = useBook();
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";
  const usdTwdRate = book?.stock_usd_twd_rate ?? 0;
  const [amountText, setAmountText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isSell = trade.action === "sell";
  const verb = isSell ? "入帳" : "扣款";
  const bankId = trade.bank_holding_id || defaultFundingHoldingId(bankHoldings);
  const bankName = bankHoldings.find((bank) => bank.id === bankId)?.name ?? "存款";
  const nativeNet = tradeNativeNet(trade);
  const value = Number(amountText || 0);
  const rate = value > 0 && nativeNet > 0 ? value / nativeNet : 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!Number.isFinite(value) || value <= 0) {
      setError(`請輸入銀行實際${verb}的台幣金額`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await confirmUsStockTrade(trade.id, value, bankId || undefined);
      // 現值 follows the broker's daily rate (useTwQuotes) and this trade keeps its
      // own; a real deduction only stands in while the ledger has no rate at all.
      if (bookId && rate > 0 && !(usdTwdRate > 0)) await updateStockUsdTwdRate(bookId, rate);
      void runSync();
      const diff = roundMoney(trade.total_amount - value);
      show(
        diff === 0
          ? `已確認${verb} ${formatMoney(value, currency)}`
          : `已確認${verb} ${formatMoney(value, currency)}（比${isSell ? "預估" : "圈存"}${diff > 0 ? "少" : "多"} ${formatMoney(Math.abs(diff), currency)}）`,
        { variant: "success" },
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `確認${verb}失敗`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={`確認實際${verb}`}
      description="輸入銀行存摺或通知上的台幣金額，App 會用它算出實際匯率。"
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-3">
        <div className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs tabular-nums text-[var(--muted)]">
          <p className="font-medium text-[var(--ink)]">
            {holding?.ticker || holding?.name || "股票"} {isSell ? "賣出" : "買進"} {formatShares(trade.shares)} · {formatUsdAmount(nativeNet)}
          </p>
          <p className="mt-0.5">
            {isSell ? "預估入帳" : "圈存／預估"} {formatMoney(trade.total_amount, currency)} · {isSell ? `入帳到 ${bankName}` : `從 ${bankName} 扣款`}
          </p>
        </div>
        <label className={`block ${labelClass}`}>
          實際{verb}台幣（TWD）
          <input
            data-autofocus
            required
            type="number"
            inputMode="decimal"
            min="0.01"
            step="any"
            placeholder={`例如 ${Math.round(trade.total_amount)}`}
            value={amountText}
            onChange={(event) => {
              setAmountText(event.target.value);
              setError("");
            }}
            className={`${fieldClass} mt-1`}
          />
        </label>
        {rate > 0 ? (
          <p className={`text-[11px] tabular-nums ${fxLooksWrong(rate, usdTwdRate) ? "text-[#B45309]" : "text-[var(--muted)]"}`}>
            實際匯率約 {rate.toFixed(4)}
            {fxLooksWrong(rate, usdTwdRate) ? `，和參考匯率 ${usdTwdRate.toFixed(2)} 差很多，請再確認金額。` : ""}
          </p>
        ) : null}
        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
        <button type="submit" disabled={busy} className={`${softBlue} w-full min-h-12 text-sm disabled:opacity-60`}>
          {busy ? "儲存中…" : isSell ? "確認入帳" : "確認實扣"}
        </button>
      </form>
    </BottomSheet>
  );
}
