"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { CHART_TOOLTIP } from "@/components/chart-parts";
import { formatMoney, type MoneyCurrency } from "@/lib/format";
import type { CategoryBreakdownItem } from "@/lib/types";

export function CategoryPieChart({
  items,
  currency,
  emptyLabel = "此期間尚無分類資料",
  totalLabel,
  onSelect,
}: {
  items: CategoryBreakdownItem[];
  currency?: MoneyCurrency;
  emptyLabel?: string;
  /** Caption above the total in the middle of the ring. */
  totalLabel?: string;
  /** Open category detail (same as tapping TOP ranking). */
  onSelect?: (item: CategoryBreakdownItem) => void;
}) {
  if (items.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-10 text-center text-sm text-[var(--muted)]">
        {emptyLabel}
      </p>
    );
  }

  function pickItem(index: number) {
    if (!onSelect) return;
    const item = items[index];
    if (item) onSelect(item);
  }

  const total = items.reduce((sum, item) => sum + item.amount, 0);

  return (
    <div className="space-y-3">
      {onSelect ? (
        <p className="text-[11px] text-[var(--muted)]">
          點圓餅或分類，可看這個期間每筆明細
        </p>
      ) : null}
      {/* md+: chart on the left, list on the right, so wide screens aren't half empty. */}
      <div className="space-y-3 md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:items-start md:gap-6 md:space-y-0">
      <div className="relative h-[220px] min-w-0 w-full sm:h-[250px] md:sticky md:top-4 md:h-[280px]">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart>
            <Pie
              data={items}
              dataKey="amount"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius="58%"
              outerRadius="92%"
              startAngle={90}
              endAngle={-270}
              paddingAngle={items.length > 1 ? 1 : 0}
              stroke="var(--surface)"
              strokeWidth={2}
              isAnimationActive={false}
              style={onSelect ? { cursor: "pointer" } : undefined}
              onClick={(_, index) => pickItem(index)}
            >
              {items.map((item) => (
                <Cell
                  key={item.categoryId ?? item.name}
                  fill={item.color}
                />
              ))}
            </Pie>
            <Tooltip
              formatter={(value) => formatMoney(Number(value ?? 0), currency)}
              {...CHART_TOOLTIP}
            />
          </PieChart>
        </ResponsiveContainer>
        {totalLabel ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-[11px] text-[var(--muted)]">{totalLabel}</span>
            <span className="text-base font-semibold tabular-nums text-[var(--ink)]">
              {formatMoney(total, currency)}
            </span>
          </div>
        ) : null}
      </div>

      <ul className="space-y-2">
        {items.map((item) => {
          const row = (
            <>
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm text-[var(--ink)]">
                    {item.name}
                  </span>
                  {item.treatAmount ? (
                    <span className="block truncate text-[10px] font-medium text-rose-700">
                      含請客 {formatMoney(item.treatAmount, currency)}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2 text-right">
                <div>
                  <p className="text-sm font-medium tabular-nums text-[var(--ink)]">
                    {formatMoney(item.amount, currency)}
                  </p>
                  <p className="text-[11px] tabular-nums text-[var(--muted)]">
                    {item.percent.toFixed(1)}%
                  </p>
                </div>
                {onSelect ? (
                  <span className="text-[var(--muted)]" aria-hidden>
                    ›
                  </span>
                ) : null}
              </div>
            </>
          );

          return (
            <li key={item.categoryId ?? item.name}>
              {onSelect ? (
                <button
                  type="button"
                  onClick={() => onSelect(item)}
                  aria-label={`查看 ${item.name} 明細`}
                  className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 text-left transition active:bg-[var(--paper)]"
                >
                  {row}
                </button>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5">
                  {row}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      </div>
    </div>
  );
}
