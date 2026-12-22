"use client";

import { BottomSheet } from "@/components/BottomSheet";
import { formatMoney, formatRate } from "@/lib/format";
import { compoundingLabel, holdingKindLabel } from "@/lib/holding-kinds";
import { holdingInterest, monthlyProjection } from "@/lib/interest";
import type { Holding } from "@/lib/types";

/** 利息明細: estimated interest for the next 12 months. */
export function HoldingProjectionSheet({
  holding,
  currency,
  open,
  onClose,
}: {
  holding: Holding | null;
  currency: string;
  open: boolean;
  onClose: () => void;
}) {
  const rows = holding ? monthlyProjection(holding, 12) : [];
  const interest = holding ? holdingInterest(holding) : null;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={holding ? `${holding.name} 利息` : "利息"}
    >
      {holding && interest ? (
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {holdingKindLabel(holding.kind)}
            {holding.institution ? ` · ${holding.institution}` : ""}
            {holding.annual_rate > 0
              ? ` · 年利率 ${formatRate(holding.annual_rate)} · ${compoundingLabel(holding.compounding)}`
              : " · 無利息"}
          </p>
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-xl bg-[var(--paper)] px-2 py-2">
              <p className="text-[10px] text-[var(--muted)]">約月息</p>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                {formatMoney(interest.monthly, currency)}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--paper)] px-2 py-2">
              <p className="text-[10px] text-[var(--muted)]">約年息</p>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                {formatMoney(interest.yearly, currency)}
              </p>
            </div>
          </div>
          {interest.monthly > 0 ? (
            <div className="overflow-hidden rounded-xl border border-[var(--line)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--paper)] text-[var(--muted)]">
                  <tr>
                    <th className="px-3 py-2 font-medium">月份</th>
                    <th className="px-3 py-2 font-medium">利息</th>
                    <th className="px-3 py-2 text-right font-medium">餘額</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.index}
                      className="border-t border-[var(--line)]"
                    >
                      <td className="px-3 py-1.5 tabular-nums text-[var(--muted)]">
                        第 {row.index} 月
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-[var(--ink)]">
                        {formatMoney(row.interest, currency)}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-[var(--ink)]">
                        {formatMoney(row.balance, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-[var(--muted)]">
              填上年利率後，這裡會顯示未來 12 個月的預估利息。
            </p>
          )}
        </div>
      ) : null}
    </BottomSheet>
  );
}
