import type { DailyTrendPoint } from "@/lib/types";

export type TrendPoint = {
  /** Short, unique axis label (e.g. "5" for a day, "3月" for a month). */
  label: string;
  /** Longer label shown in the tooltip (e.g. "2026 年 9 月 5 日"). */
  fullLabel?: string;
  income: number;
  expense: number;
};

/** Longest custom range drawn day by day, and longest drawn month by month. */
const MAX_DAILY_POINTS = 45;
const MAX_MONTHLY_POINTS = 24;

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function daysBetween(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
}

function addDays(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** One point per calendar day from start to end, with zeros on empty days. */
export function dailySeries(
  daily: readonly DailyTrendPoint[],
  start: string,
  end: string,
  labelOf: (month: number, day: number) => string,
): TrendPoint[] {
  const byDate = new Map(daily.map((point) => [point.date, point]));
  const length = Math.max(0, daysBetween(start, end) + 1);
  return Array.from({ length }, (_, index) => {
    const date = addDays(start, index);
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    const point = byDate.get(date);
    return {
      label: labelOf(month, day),
      fullLabel: `${date.slice(0, 4)} 年 ${month} 月 ${day} 日`,
      income: point?.income ?? 0,
      expense: point?.expense ?? 0,
    };
  });
}

/** Days of one month; the current month stops today instead of dropping to 0. */
export function monthDailySeries(
  daily: readonly DailyTrendPoint[],
  year: number,
  month: number,
  today: string,
): TrendPoint[] {
  const prefix = `${year}-${pad2(month)}`;
  const last = `${prefix}-${pad2(new Date(year, month, 0).getDate())}`;
  const end = today.startsWith(prefix) ? today : last;
  return dailySeries(daily, `${prefix}-01`, end, (_, day) => String(day));
}

/**
 * Months or years that have not started yet hold no data. Drawing them as 0
 * makes the line look like spending collapsed. A period lying wholly in the
 * future is left alone.
 */
export function withoutFuture<T extends { year: number; month?: number }>(
  rows: readonly T[],
  today: string,
): T[] {
  const kept = rows.filter(
    (row) =>
      (row.month ? `${row.year}-${pad2(row.month)}` : String(row.year)) <=
      today.slice(0, row.month ? 7 : 4),
  );
  return kept.length > 0 ? kept : [...rows];
}

/** Drops the empty years before the first record; they only squeeze the line. */
export function fromFirstRecord<T extends { income: number; expense: number }>(
  rows: readonly T[],
): T[] {
  const first = rows.findIndex((row) => row.income > 0 || row.expense > 0);
  return first > 0 ? rows.slice(first) : [...rows];
}

/** Custom date range: per day, per month or per year depending on its length. */
export function dateRangeSeries(
  daily: readonly DailyTrendPoint[],
  dateFrom: string,
  dateTo: string,
  today: string,
): TrendPoint[] {
  const dates = daily.map((point) => point.date).sort();
  const start = dateFrom || dates[0];
  const wantedEnd = dateTo || today;
  const end = wantedEnd > today && (!start || start <= today) ? today : wantedEnd;
  if (!start || start > end) return [];

  if (daysBetween(start, end) < MAX_DAILY_POINTS) {
    return dailySeries(daily, start, end, (month, day) => `${month}/${day}`);
  }

  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  const firstMonth = startYear * 12 + Number(start.slice(5, 7)) - 1;
  const lastMonth = endYear * 12 + Number(end.slice(5, 7)) - 1;
  const byYear = lastMonth - firstMonth + 1 > MAX_MONTHLY_POINTS;

  const totals = new Map<string, { income: number; expense: number }>();
  for (const point of daily) {
    const key = point.date.slice(0, byYear ? 4 : 7);
    const row = totals.get(key) ?? { income: 0, expense: 0 };
    row.income += point.income;
    row.expense += point.expense;
    totals.set(key, row);
  }

  if (byYear) {
    return Array.from({ length: endYear - startYear + 1 }, (_, index) => {
      const year = startYear + index;
      const row = totals.get(String(year));
      return {
        label: String(year),
        fullLabel: `${year} 年`,
        income: row?.income ?? 0,
        expense: row?.expense ?? 0,
      };
    });
  }
  return Array.from({ length: lastMonth - firstMonth + 1 }, (_, index) => {
    const year = Math.floor((firstMonth + index) / 12);
    const month = ((firstMonth + index) % 12) + 1;
    const row = totals.get(`${year}-${pad2(month)}`);
    return {
      label: startYear === endYear ? `${month}月` : `${year}/${month}`,
      fullLabel: `${year} 年 ${month} 月`,
      income: row?.income ?? 0,
      expense: row?.expense ?? 0,
    };
  });
}

/** Compact axis amount: 1500 → "1.5k", so neighbouring ticks never read the same. */
export function axisAmount(value: number): string {
  const short = (scaled: number, unit: string) =>
    `${Number(scaled.toFixed(Math.abs(scaled) < 10 ? 2 : 1))}${unit}`;
  const size = Math.abs(value);
  if (size >= 1_000_000) return short(value / 1_000_000, "M");
  if (size >= 1000) return short(value / 1000, "k");
  return String(value);
}
