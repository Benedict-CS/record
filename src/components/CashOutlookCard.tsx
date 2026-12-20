"use client";

import { useMemo } from "react";
import { cashOutlook } from "@/lib/cash-outlook";
import { MINUS, formatMoney, formatMonthDay } from "@/lib/format";
import type { RecurringRule } from "@/lib/types";

/** 「到 1/24 之前」: scheduled money in/out until the next card due date. */
export function CashOutlookCard({
  available,
  availableLabel = "現在可用",
  rules,
  today,
  horizon,
  nextCard,
  currency,
}: {
  available: number;
  /** What `available` covers, e.g. 國泰活存可用 (定存 and small other banks left out). */
  availableLabel?: string;
  rules: readonly RecurringRule[];
  today: string;
  horizon: string | null;
  nextCard: number;
  currency?: string;
}) {
  const outlook = useMemo(
    () => (horizon ? cashOutlook({ available, rules, today, horizon, nextCard }) : null),
    [available, rules, today, horizon, nextCard],
  );
  if (!outlook) return null;
  if (outlook.income.length === 0 && outlook.outgoing.length === 0 && nextCard <= 0) return null;

  const row = (label: string, value: number, tone: "in" | "out") => (
    <div key={label} className="flex items-center justify-between gap-2 text-xs">
      <span className="min-w-0 truncate text-[var(--muted)]">{label}</span>
      <span className={`shrink-0 font-semibold tabular-nums ${tone === "in" ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
        {tone === "in" ? "+" : MINUS}{formatMoney(value, currency)}
      </span>
    </div>
  );

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
      <h2 className="text-sm font-semibold text-[var(--ink)]">到 {formatMonthDay(outlook.horizon)} 之前</h2>
      <p className="mt-0.5 text-[11px] text-[var(--muted)]">只算已排定的固定收支和目前累積的卡費，還沒花的不猜</p>
      <div className="mt-2 space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-[var(--muted)]">{availableLabel}</span>
          <span className="font-semibold tabular-nums text-[var(--ink)]">{formatMoney(available, currency)}</span>
        </div>
        {outlook.income.map((item) => row(`${item.name}（${formatMonthDay(item.date)}）`, item.amount, "in"))}
        {outlook.outgoing.map((item) => row(`${item.name}（${formatMonthDay(item.date)}）`, item.amount, "out"))}
        {nextCard > 0 ? row(`下期卡費（${formatMonthDay(outlook.horizon)} 扣款）`, nextCard, "out") : null}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs">
          <span className="font-medium text-[var(--ink)]">預估到時剩</span>
          <span className={`text-sm font-semibold tabular-nums ${outlook.projected < 0 ? "text-rose-700" : "text-[var(--ink)]"}`}>
            {formatMoney(outlook.projected, currency)}
          </span>
        </div>
      </div>
    </section>
  );
}
