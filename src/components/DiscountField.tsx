"use client";

import { useState } from "react";
import {
  DISCOUNT_SOURCE_MAX,
  DISCOUNT_SOURCE_PRESETS,
} from "@/lib/discount";
import { formatMoney } from "@/lib/format";

export function DiscountField({
  paidAmount,
  discountAmount,
  onDiscountAmountChange,
  discountSource,
  onDiscountSourceChange,
  onOpenKeypad,
  currency,
}: {
  paidAmount: number | null;
  discountAmount: number | null;
  onDiscountAmountChange: (value: number | null) => void;
  discountSource: string;
  onDiscountSourceChange: (value: string) => void;
  onOpenKeypad: () => void;
  currency?: string;
}) {
  const hasValue =
    (discountAmount != null && discountAmount > 0) ||
    discountSource.trim().length > 0;
  const [expanded, setExpanded] = useState(hasValue);
  const open = expanded || hasValue;

  const trimmedSource = discountSource.trim();
  const originalAmount =
    discountAmount != null &&
    discountAmount > 0 &&
    paidAmount != null &&
    Number.isFinite(paidAmount)
      ? paidAmount + discountAmount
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
            if (!next) {
              onDiscountAmountChange(null);
              onDiscountSourceChange("");
            }
          }}
          className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-medium text-[var(--ink)]">
              點數／優惠折抵
            </span>
            {discountAmount != null && discountAmount > 0 ? (
              <span className="rounded-md border border-[#BBF7D0] bg-[#F0FDF4] px-1.5 py-0.5 text-[10px] font-medium text-[#15803D]">
                折 {formatMoney(discountAmount, currency)}
              </span>
            ) : null}
          </div>
          <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--muted)]">
            全支付、PX Pay、國泰小樹點、優惠券等折抵金額，只統計省下多少，不扣帳戶餘額。
          </span>
        </div>
      </label>

      {open ? (
        <div className="mt-3 space-y-2.5 border-t border-[var(--line)] pt-3">
          <div>
            <div className="mb-1 flex items-center justify-between text-xs text-[var(--muted)]">
              <span>折抵金額</span>
              {discountAmount != null && discountAmount > 0 ? (
                <button
                  type="button"
                  onClick={() => onDiscountAmountChange(null)}
                  className="tap-area text-[var(--accent)] hover:underline"
                >
                  清除金額
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onOpenKeypad}
              className={[
                "flex min-h-11 w-full items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-left outline-none focus:border-[var(--accent)]",
                discountAmount == null || discountAmount <= 0
                  ? "text-[var(--muted)]"
                  : "text-[var(--ink)]",
              ].join(" ")}
            >
              <span className="text-base font-semibold tabular-nums">
                {discountAmount != null && discountAmount > 0
                  ? formatMoney(discountAmount, currency)
                  : "點擊輸入折抵金額"}
              </span>
              <span className="text-xs text-[var(--muted)]">計算機</span>
            </button>
          </div>

          <div>
            <span className="mb-1.5 block text-xs text-[var(--muted)]">
              折抵來源（選填）
            </span>
            <div className="flex flex-wrap gap-1.5">
              {DISCOUNT_SOURCE_PRESETS.map((preset) => {
                const selected = trimmedSource === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      onDiscountSourceChange(selected ? "" : preset)
                    }
                    className={[
                      "min-h-10 rounded-lg px-3 py-1 text-xs transition active:scale-95",
                      selected
                        ? "border border-[#86EFAC] bg-[#F0FDF4] font-semibold text-[#15803D] shadow-2xs"
                        : "border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--ink)]",
                    ].join(" ")}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              aria-label="其他折抵來源"
              autoComplete="off"
              value={discountSource}
              maxLength={DISCOUNT_SOURCE_MAX}
              placeholder="或輸入其他來源，例：街口幣、折價券"
              onChange={(event) =>
                onDiscountSourceChange(
                  event.target.value.slice(0, DISCOUNT_SOURCE_MAX),
                )
              }
              className="mt-2 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          {discountAmount != null && discountAmount > 0 ? (
            <p className="text-[11px] leading-relaxed tabular-nums text-[#15803D]">
              {originalAmount != null
                ? `原價 ${formatMoney(originalAmount, currency)}｜${trimmedSource || "點數／優惠"}折 ${formatMoney(discountAmount, currency)}｜實付 ${formatMoney(paidAmount!, currency)}`
                : `${trimmedSource || "點數／優惠"}折 ${formatMoney(discountAmount, currency)}`}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
