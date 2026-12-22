import { formatMoney, type MoneyCurrency } from "@/lib/format";
import { axisAmount } from "@/lib/report-trend";

/** Expense first everywhere, matching 支出／收入 order in the rest of the app. */
export const CHART_SERIES = {
  expense: { label: "支出", line: "#e11d48", bar: "#fb7185" },
  income: { label: "收入", line: "#0f9d76", bar: "#34d399" },
} as const;

export type ChartSeriesKey = keyof typeof CHART_SERIES;

export const CHART_X_AXIS = {
  tick: { fill: "var(--muted)", fontSize: 11 },
  axisLine: { stroke: "var(--line)" },
  tickLine: false,
} as const;

export const CHART_Y_AXIS = {
  tick: { fill: "var(--muted)", fontSize: 11 },
  axisLine: false,
  tickLine: false,
  width: 44,
  tickFormatter: axisAmount,
} as const;

export const CHART_TOOLTIP = {
  wrapperStyle: { zIndex: 20, pointerEvents: "none" },
  contentStyle: {
    background: "var(--surface)",
    border: "1px solid var(--line)",
    borderRadius: 10,
    fontSize: 12,
    color: "var(--ink)",
  },
} as const;

export function chartTooltipValue(currency?: MoneyCurrency) {
  return (value: unknown, name: unknown): [string, string] => [
    formatMoney(Number(value ?? 0), currency),
    CHART_SERIES[name as ChartSeriesKey]?.label ?? String(name),
  ];
}

/**
 * Legend that doubles as a filter: one salary flattens every daily expense,
 * so tapping 收入 hides it and the axis rescales to what is left.
 */
export function ChartLegend({
  hidden,
  onToggle,
  tone,
}: {
  hidden: ChartSeriesKey | null;
  onToggle: (key: ChartSeriesKey) => void;
  tone: "line" | "bar";
}) {
  return (
    <div className="flex justify-center gap-1" role="group" aria-label="圖表顯示項目">
      {(Object.keys(CHART_SERIES) as ChartSeriesKey[]).map((key) => {
        const shown = hidden !== key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={shown}
            title={shown ? `隱藏${CHART_SERIES[key].label}` : `顯示${CHART_SERIES[key].label}`}
            onClick={() => onToggle(key)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs transition hover:bg-[var(--paper)] ${
              shown ? "text-[var(--ink)]" : "text-[var(--muted)] line-through"
            }`}
          >
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-full border-2"
              style={{
                borderColor: CHART_SERIES[key][tone],
                backgroundColor: shown ? CHART_SERIES[key][tone] : "transparent",
              }}
            />
            {CHART_SERIES[key].label}
          </button>
        );
      })}
    </div>
  );
}
