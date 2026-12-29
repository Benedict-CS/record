"use client";

import { formatMoney, formatRate } from "@/lib/format";
import { holdingKindLabel } from "@/lib/holding-kinds";
import { getMaturityBadge } from "@/lib/holding-maturity";
import { holdingInterest } from "@/lib/interest";
import type { Holding } from "@/lib/types";

const softGreen = "min-h-11 rounded-lg border border-[#A7DCC7] bg-[#F0F8F4] px-3 text-xs font-medium text-[#08785C] transition hover:bg-[#E9F5F0] active:scale-95";

/** One 活存／定存／其他 row: balance, optional 可用 breakdown, interest actions. */
export function SavingsHoldingCard({
  holding,
  currency,
  today,
  available,
  onEdit,
  onPreview,
  onRecordInterest,
  onDelete,
}: {
  holding: Holding;
  currency: string;
  today: string;
  /** 可用 after 待繳卡費 and 待交割; null when this holding funds neither. */
  available: number | null;
  onEdit: (holding: Holding) => void;
  onPreview: (holding: Holding) => void;
  onRecordInterest: (holding: Holding, period: "month" | "year") => void;
  onDelete: (holding: Holding) => void;
}) {
  const interest = holdingInterest(holding);
  const maturityBadge = getMaturityBadge(holding.maturity_date, today);
  const meta = [
    holdingKindLabel(holding.kind),
    holding.institution,
    holding.annual_rate > 0 ? formatRate(holding.annual_rate) : "",
  ].filter(Boolean).join(" · ");

  return (
    <li className="flex flex-col rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3">
      <button
        type="button"
        onClick={() => onEdit(holding)}
        aria-label={`編輯 ${holding.name}`}
        className="relative block w-full rounded-lg text-left after:absolute after:inset-x-0 after:-inset-y-1.5"
      >
        <span className="flex items-start gap-3">
          <span
            className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: holding.color || "#0f7a5f" }}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-[var(--ink)]">{holding.name}</span>
            <span className="mt-0.5 block text-xs text-[var(--muted)]">{meta}</span>
            {maturityBadge ? (
              <span className="mt-1 block">
                <span
                  className={[
                    "inline-block rounded-md px-1.5 py-0.5 text-[11px] tabular-nums",
                    maturityBadge.isUrgent
                      ? maturityBadge.status === "overdue"
                        ? "border border-[#FECDD3] bg-[#FFF1F2] font-semibold text-[#E11D48]"
                        : maturityBadge.status === "today"
                          ? "border border-[#BFDBFE] bg-[#F0F7FF] font-semibold text-[#2563EB]"
                          : "border border-[#DBEAFE] bg-white font-medium text-[#1D4ED8]"
                      : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]",
                  ].join(" ")}
                >
                  {maturityBadge.label}
                </span>
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-right">
            {available != null ? <span className="block text-[11px] text-[var(--muted)]">可用餘額</span> : null}
            <span className={`block text-sm font-semibold tabular-nums ${(available ?? 0) < 0 ? "text-rose-700" : "text-[var(--ink)]"}`}>
              {formatMoney(available ?? holding.amount, currency)}
            </span>
            {available != null ? (
              <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                帳戶餘額 {formatMoney(holding.amount, currency)}
              </span>
            ) : null}
            {interest.monthly > 0 ? (
              <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                約月息 {formatMoney(interest.monthly, currency)}
              </span>
            ) : null}
          </span>
        </span>
        {available != null ? (
          <span className="mt-2 block rounded-lg bg-[var(--paper)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
            可用已預留待繳卡費與待交割；下期卡費結帳後才預留。
          </span>
        ) : null}
      </button>
      <div className="mt-auto pt-2.5">
        <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-[var(--line)] pt-2.5">
          <button type="button" onClick={() => onPreview(holding)} className={softGreen}>利息明細</button>
          {interest.monthly > 0 ? (
            <>
              <button type="button" onClick={() => onRecordInterest(holding, "month")} className={softGreen}>記入月息</button>
              <button type="button" onClick={() => onRecordInterest(holding, "year")} className={softGreen}>記入年息</button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => onDelete(holding)}
            className="min-h-11 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs font-medium text-[#556377] transition hover:text-[#E11D48] active:scale-95"
          >
            刪除
          </button>
        </div>
      </div>
    </li>
  );
}
