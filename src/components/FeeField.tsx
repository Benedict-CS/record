"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/format";

export function FeeField({
  amount,
  feeAmount,
  onFeeAmountChange,
  onOpenKeypad,
  currency,
}: {
  amount: number | null;
  feeAmount: number | null;
  onFeeAmountChange: (value: number | null) => void;
  onOpenKeypad: () => void;
  currency?: string;
}) {
  const hasValue = feeAmount != null && feeAmount > 0;
  const [expanded, setExpanded] = useState(hasValue);
  const open = expanded || hasValue;
  const total = amount != null && Number.isFinite(amount)
    ? amount + (feeAmount ?? 0)
    : null;

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={open}
          onChange={(event) => {
            const next = event.target.checked;
            setExpanded(next);
            if (!next) onFeeAmountChange(null);
          }}
          className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-medium text-[var(--ink)]">
            另加手續費／服務費
            {hasValue ? (
              <span className="rounded-md border border-[#BFDBFE] bg-[#F0F7FF] px-1.5 py-0.5 text-[10px] font-medium text-[#2563EB]">
                +{formatMoney(feeAmount, currency)}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--muted)]">
            輸入原本金額，費用會自動加進實際支出。
          </span>
        </span>
      </label>

      {open ? (
        <div className="mt-3 space-y-2 border-t border-[var(--line)] pt-3">
          <button
            type="button"
            onClick={onOpenKeypad}
            className="flex min-h-11 w-full items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-left"
          >
            <span className="text-sm font-semibold tabular-nums text-[var(--ink)]">
              {hasValue ? formatMoney(feeAmount, currency) : "輸入手續費金額"}
            </span>
            <span className="text-xs text-[var(--muted)]">計算機</span>
          </button>
          {hasValue && total != null ? (
            <p className="text-[11px] leading-relaxed tabular-nums text-[#2563EB]">
              {formatMoney(amount ?? 0, currency)} + {formatMoney(feeAmount, currency)} = 實際支出 {formatMoney(total, currency)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
