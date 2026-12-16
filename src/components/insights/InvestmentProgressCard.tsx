"use client";

import { useMemo } from "react";
import { formatMoney, formatMonthDay } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { monthlyInvestmentProgress, type BuySlotStatus } from "@/lib/insights/investment-progress";
import { formatShares } from "@/lib/stocks";
import type { Holding, StockTrade } from "@/lib/types";

const SLOT_STYLE: Record<BuySlotStatus, string> = {
  bought: "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]",
  missed: "border-[#E2E8F0] bg-[#F8FAFC] text-[#556377]",
  today: "border-[#BFDBFE] bg-[#F0F7FF] text-[#2563EB]",
  upcoming: "border-[var(--line)] bg-white text-[#556377]",
};

const SLOT_LABEL: Record<BuySlotStatus, string> = {
  bought: "已買",
  missed: "未買",
  today: "今天",
  upcoming: "未到",
};

/** Home card: this month's 0050 schedule progress and VOO status. */
export function InvestmentProgressCard({
  holdings,
  trades,
}: {
  holdings: Holding[];
  trades: StockTrade[];
}) {
  const today = useTodayLocal();
  const progress = useMemo(
    () => monthlyInvestmentProgress({ holdings, trades, today }),
    [holdings, trades, today],
  );
  if (!progress) return null;
  const { tw, voo } = progress;

  return (
    <section
      aria-label="本月投資進度"
      className="flex items-start gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3.5 py-3"
    >
      <span className="mt-0.5 flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#16A34A]" aria-hidden>
        <svg className="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
        </svg>
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-xs font-medium text-[var(--muted)]">本月投資進度</p>
        {tw ? (
          <div className="space-y-1">
            <p className="text-sm text-[var(--ink)]">
              <span className="font-semibold">0050 本月買進 {tw.buyDays} 次</span>
              {tw.shares > 0 ? (
                <span className="text-xs tabular-nums text-[var(--muted)]">
                  {" "}· 共 {formatShares(tw.shares)} · {formatMoney(tw.amount, "TWD")}
                </span>
              ) : null}
            </p>
            {tw.slots.length > 0 ? (
              <div className="flex flex-wrap gap-1" role="list" aria-label="0050 本月排程">
                {tw.slots.map((slot) => (
                  <span
                    key={slot.date}
                    role="listitem"
                    className={`inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[11px] tabular-nums ${SLOT_STYLE[slot.status]}`}
                  >
                    {formatMonthDay(slot.date)}
                    {slot.status === "upcoming" ? null : (
                      <span className="font-medium">
                        {slot.status === "bought" ? "✓" : SLOT_LABEL[slot.status]}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {voo ? (
          <p className="text-xs">
            {voo.recorded ? (
              <span className="font-semibold text-[#15803D]">VOO 本月已記錄 ✓</span>
            ) : today < voo.date ? (
              <span className="text-[var(--muted)]">VOO {formatMonthDay(voo.date)} 定期定額</span>
            ) : (
              <span className="font-medium text-[#B45309]">VOO 本月還沒記錄</span>
            )}
          </p>
        ) : null}
      </div>
    </section>
  );
}
