"use client";

import { useId, useState } from "react";
import { formatMoney } from "@/lib/format";
import { BORROWED_NAME_MAX } from "@/lib/borrowed";

export function BorrowedField({
  amount,
  currency,
  enabled,
  onEnabledChange,
  borrowedFrom,
  onBorrowedFromChange,
  borrowedAmount,
  onBorrowedAmountChange,
  borrowedSettled,
  onBorrowedSettledChange,
  isEdit = false,
}: {
  amount: number | null;
  currency?: string;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  borrowedFrom: string;
  onBorrowedFromChange: (name: string) => void;
  borrowedAmount: number | null;
  onBorrowedAmountChange: (amount: number | null) => void;
  borrowedSettled?: boolean;
  onBorrowedSettledChange?: (settled: boolean) => void;
  isEdit?: boolean;
}) {
  const nameId = useId();
  const [customAmount, setCustomAmount] = useState(
    borrowedAmount != null && (amount == null || borrowedAmount !== amount),
  );
  const [amountStr, setAmountStr] = useState<string>(() =>
    borrowedAmount != null && (amount == null || borrowedAmount !== amount)
      ? String(borrowedAmount)
      : "",
  );

  const displayedAmount = customAmount
    ? amountStr
    : amount != null && amount > 0
      ? String(amount)
      : "";

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            const next = e.target.checked;
            onEnabledChange(next);
            if (next) {
              setCustomAmount(false);
              setAmountStr("");
              onBorrowedAmountChange(null);
            }
          }}
          className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-medium text-[var(--ink)]">
              別人先幫我付
            </span>
            {isEdit && enabled ? (
              borrowedSettled ? (
                <span className="rounded-md border border-[#BBF7D0] bg-[#F0FDF4] px-1.5 py-0.5 text-[10px] font-medium text-[#15803D]">
                  已還給 {borrowedFrom.trim() || "他人"}
                </span>
              ) : (
                <span className="rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#B45309]">
                  我欠別人
                </span>
              )
            ) : null}
          </div>
          <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--muted)]">
            朋友或同事代付，首頁待處理會提醒你還。
          </span>
        </div>
      </label>

      {enabled ? (
        <div className="mt-3 space-y-2.5 border-t border-[var(--line)] pt-3">
          <div>
            <label htmlFor={nameId} className="mb-1 block text-xs text-[var(--muted)]">
              誰先代墊的？
            </label>
            <input
              id={nameId}
              type="text"
              autoComplete="off"
              value={borrowedFrom}
              maxLength={BORROWED_NAME_MAX}
              placeholder="例：小明、媽媽、同事（可留空預設「他人」）"
              onChange={(e) =>
                onBorrowedFromChange(e.target.value.slice(0, BORROWED_NAME_MAX))
              }
              className="min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs text-[var(--muted)]">
              <span>代墊金額</span>
              {amount != null && amount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setCustomAmount(false);
                    setAmountStr("");
                    onBorrowedAmountChange(null);
                  }}
                  className="tap-area text-[var(--accent)] hover:underline"
                >
                  同總額 ({formatMoney(amount, currency)})
                </button>
              ) : null}
            </div>
            <input
              type="number"
              inputMode="decimal"
              aria-label="代墊金額"
              step="any"
              min="0"
              value={displayedAmount}
              placeholder={
                amount != null && amount > 0
                  ? String(amount)
                  : "輸入代墊金額"
              }
              onChange={(e) => {
                setCustomAmount(true);
                const text = e.target.value;
                setAmountStr(text);
                const val = parseFloat(text);
                onBorrowedAmountChange(
                  Number.isFinite(val) && val > 0 ? val : null,
                );
              }}
              className="min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-sm tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          {isEdit && onBorrowedSettledChange ? (
            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-[var(--muted)]">還了沒</span>
              <button
                type="button"
                onClick={() => onBorrowedSettledChange(!borrowedSettled)}
                className={`min-h-11 rounded-lg px-3 py-1 text-xs font-semibold shadow-2xs transition active:scale-95 border ${
                  borrowedSettled
                    ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]"
                    : "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309] hover:bg-[#FEF3C7]"
                }`}
              >
                {borrowedSettled ? "改回我欠別人" : `✓ 已還給 ${borrowedFrom.trim() || "他人"}`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
