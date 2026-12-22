"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { dueStockBuyReminders, stockBuyHref } from "@/lib/stock-reminders";
import type { Holding, StockTrade } from "@/lib/types";

/** Home card: today's 0050 / VOO buy reminders with a one-tap link to record the trade. */
export function StockBuyReminderCard({
  holdings,
  trades,
}: {
  holdings: Holding[];
  trades: StockTrade[];
}) {
  const today = useTodayLocal();
  const reminders = useMemo(
    () => dueStockBuyReminders({ holdings, trades, today }),
    [holdings, trades, today],
  );
  if (reminders.length === 0) return null;

  return (
    <section className="space-y-2" aria-label="股票買進提醒">
      {reminders.map((reminder) => (
        <div
          key={reminder.id}
          className="flex items-center gap-3 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] px-3.5 py-3"
        >
          <span className="flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#2563EB]" aria-hidden>
            <svg className="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 17l5-5 4 4 7-8M15 8h5v5" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-[#1E3A8A]">{reminder.title}</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#475569]">{reminder.detail}</p>
          </div>
          <Link
            href={stockBuyHref(reminder.holdingId, today)}
            className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-[#BFDBFE] bg-white px-3 text-xs font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95"
          >
            記錄買進
          </Link>
        </div>
      ))}
    </section>
  );
}
