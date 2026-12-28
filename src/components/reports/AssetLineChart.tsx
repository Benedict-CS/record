"use client";

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CHART_TOOLTIP, CHART_X_AXIS, CHART_Y_AXIS } from "@/components/chart-parts";
import { assetAxis, type AssetPoint } from "@/lib/assets/history";
import { formatMoney, type MoneyCurrency } from "@/lib/format";

/** Month-end totals plus today. The list below the chart has the same numbers. */
export function AssetLineChart({ points, currency }: { points: AssetPoint[]; currency?: MoneyCurrency }) {
  const byKey = new Map(points.map((point) => [point.key, point]));
  const { domain, ticks } = assetAxis(points.map((point) => point.total));
  return (
    <div className="h-[200px] w-full min-w-0 sm:h-[230px]" role="img" aria-label="每個月底的總資產走勢，數字列在下面">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="key"
            {...CHART_X_AXIS}
            interval="preserveStartEnd"
            minTickGap={10}
            padding={{ left: 14, right: 14 }}
            tickFormatter={(key) => byKey.get(String(key))?.label ?? ""}
          />
          <YAxis {...CHART_Y_AXIS} domain={domain} ticks={ticks} />
          <Tooltip
            {...CHART_TOOLTIP}
            itemStyle={{ color: "var(--ink)" }}
            formatter={(value) => [formatMoney(Number(value ?? 0), currency), "總資產"]}
            labelFormatter={(key) => byKey.get(String(key))?.title ?? ""}
          />
          <Line
            type="linear"
            dataKey="total"
            stroke="var(--accent)"
            strokeWidth={2}
            dot={points.length <= 13 ? { r: 4, fill: "var(--accent)", stroke: "var(--surface)", strokeWidth: 2 } : false}
            activeDot={{ r: 5, fill: "var(--accent)", stroke: "var(--surface)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
