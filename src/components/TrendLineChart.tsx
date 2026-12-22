"use client";

import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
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
import type { TrendPoint } from "@/lib/report-trend";

export function TrendLineChart({
  points,
  currency,
  emptyLabel = "此期間尚無收支資料",
}: {
  points: TrendPoint[];
  currency?: MoneyCurrency;
  emptyLabel?: string;
}) {
  const [hidden, setHidden] = useState<ChartSeriesKey | null>(null);
  const hasData = points.some((point) => point.expense > 0 || point.income > 0);

  if (!hasData) {
    return (
      <p className="px-4 py-10 text-center text-sm text-[var(--muted)]">
        {emptyLabel}
      </p>
    );
  }

  // Axis labels are unique per period, so a plain map is enough for tooltips.
  const fullLabels = new Map(
    points.map((point) => [point.label, point.fullLabel ?? point.label]),
  );

  // Keep at most ~7 ticks so a 31-day month stays readable at 375px.
  const tickInterval = Math.max(0, Math.ceil(points.length / 7) - 1);

  return (
    <div>
      <div className="h-[200px] min-w-0 w-full sm:h-[230px] md:h-[260px]">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart
            data={points}
            margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
          >
            <CartesianGrid
              stroke="var(--line)"
              strokeDasharray="3 3"
              vertical={false}
            />
            <XAxis
              dataKey="label"
              {...CHART_X_AXIS}
              interval={tickInterval}
              minTickGap={4}
            />
            <YAxis {...CHART_Y_AXIS} />
            <Tooltip
              {...CHART_TOOLTIP}
              formatter={chartTooltipValue(currency)}
              labelFormatter={(label) =>
                fullLabels.get(String(label)) ?? String(label)
              }
            />
            {(Object.keys(CHART_SERIES) as ChartSeriesKey[]).map((key) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                name={key}
                hide={hidden === key}
                stroke={CHART_SERIES[key].line}
                strokeWidth={2}
                dot={points.length === 1 ? { r: 4 } : false}
                activeDot={{ r: 3.5 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {/* At most one series is hidden, so the chart never ends up blank. */}
      <ChartLegend
        tone="line"
        hidden={hidden}
        onToggle={(key) => setHidden(hidden === key ? null : key)}
      />
    </div>
  );
}
