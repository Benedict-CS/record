"use client";

import { formatMoney } from "@/lib/format";
import type { MaturingHoldingInfo } from "@/lib/holding-maturity";
import type { Holding } from "@/lib/types";

export function MaturityNoticeCard({
  items,
  currency,
  onSelectHolding,
}: {
  items: MaturingHoldingInfo[];
  currency?: string;
  onSelectHolding?: (holding: Holding) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className="rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3.5 text-[var(--ink)] shadow-2xs sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-semibold text-[#1E3A8A]">
            定存／合約到期提醒
          </h2>
          <span className="rounded-full border border-[#BFDBFE] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#2563EB]">
            {items.length}
          </span>
        </div>
        <p className="text-[11px] text-[#475569]">點選可查看明細</p>
      </div>

      <ul className="mt-2.5 space-y-1.5">
        {items.map(({ holding, status, label }) => {
          const isOverdue = status === "overdue";
          const isToday = status === "today";

          return (
            <li key={holding.id}>
              <button
                type="button"
                onClick={() => onSelectHolding?.(holding)}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-left transition hover:border-[#93C5FD] active:bg-[#F0F7FF]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[var(--ink)]">
                    {holding.name}
                    {holding.institution ? (
                      <span className="ml-1 text-xs font-normal text-[var(--muted)]">
                        · {holding.institution}
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--muted)] tabular-nums">
                    {holding.amount > 0 ? formatMoney(holding.amount, currency) : "未填金額"}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  <span
                    className={[
                      "inline-block rounded-md px-2 py-0.5 text-[11px] font-medium tabular-nums",
                      isOverdue
                        ? "border border-[#FECDD3] bg-[#FFF1F2] font-semibold text-[#E11D48]"
                        : isToday
                          ? "border border-[#BFDBFE] bg-[#F0F7FF] font-semibold text-[#2563EB]"
                          : "border border-[#DBEAFE] bg-white text-[#1D4ED8]",
                    ].join(" ")}
                  >
                    {label}
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
