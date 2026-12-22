"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CHART_SERIES,
  CHART_TOOLTIP,
  CHART_X_AXIS,
  CHART_Y_AXIS,
  ChartLegend,
  chartTooltipValue,
  type ChartSeriesKey,
} from "@/components/chart-parts";
import type { MoneyCurrency } from "@/lib/format";

export type MonthlyTotal = {
  month: number;
  income: number;
  expense: number;
  label?: string;
};

export function YearBarChart({
  months,
  currency,
  emptyLabel = "此年度尚無收支資料",
}: {
  months: MonthlyTotal[];
  currency?: MoneyCurrency;
  emptyLabel?: string;
}) {
  const [hidden, setHidden] = useState<ChartSeriesKey | null>(null);
  const hasData = months.some((row) => row.income > 0 || row.expense > 0);

  if (!hasData) {
    return (
      <p className="px-4 py-10 text-center text-sm text-[var(--muted)]">
        {emptyLabel}
      </p>
    );
  }

  const data = months.map((row) => ({
    ...row,
    label: row.label ?? `${row.month}月`,
  }));

  return (
    <div>
      <div className="h-[220px] min-w-0 w-full sm:h-[250px] md:h-[270px]">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={data}
            margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            barGap={2}
            barCategoryGap="18%"
          >
            <CartesianGrid
              stroke="var(--line)"
              strokeDasharray="3 3"
              vertical={false}
            />
            {/* Twelve labels do not fit at 360px; skip evenly instead of overlapping. */}
            <XAxis
              dataKey="label"
              {...CHART_X_AXIS}
              interval="equidistantPreserveStart"
              minTickGap={2}
            />
            <YAxis {...CHART_Y_AXIS} />
            <Tooltip
              {...CHART_TOOLTIP}
              cursor={{ fill: "var(--line)", fillOpacity: 0.35 }}
              formatter={chartTooltipValue(currency)}
              labelFormatter={(label) => String(label)}
            />
            {(Object.keys(CHART_SERIES) as ChartSeriesKey[]).map((key) => (
              <Bar
                key={key}
                dataKey={key}
                name={key}
                hide={hidden === key}
                fill={CHART_SERIES[key].bar}
                radius={[3, 3, 0, 0]}
                maxBarSize={18}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend
        tone="bar"
        hidden={hidden}
        onToggle={(key) => setHidden(hidden === key ? null : key)}
      />
    </div>
  );
}
