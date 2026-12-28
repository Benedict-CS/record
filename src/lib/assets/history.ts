import { assetTotal, type AssetParts } from "@/lib/assets/parts";
import { zonedClock } from "@/lib/zoned-clock";

export interface BookAssets extends AssetParts {
  id: string;
  currency: string;
}

/** What one account owned at the end of a month. Written once, never changed. */
export interface MonthAssets {
  /** YYYY-MM */
  month: string;
  /** The day it was read: the last of the month, or a few days later when that run failed. */
  on: string;
  books: BookAssets[];
}

/** Balances were not kept before this month. */
export const FIRST_ASSET_MONTH = "2026-12";

export const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export function previousMonth(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

function taipei(now: Date) {
  const clock = zonedClock(now, "Asia/Taipei");
  return {
    today: clock.dateKey,
    month: clock.dateKey.slice(0, 7),
    day: Number(clock.dateKey.slice(8)),
    lastDay: new Date(Date.UTC(clock.year, clock.month, 0)).getUTCDate(),
    hour: Math.floor(clock.minutes / 60),
    /** 23:00 on the month's last day, when its totals can be asked for. */
    readyAt: Date.UTC(clock.year, clock.month, 0, 23 - 8),
  };
}

/**
 * The month a run at `now` should keep: this one late on its last evening, or
 * the one before on the first five mornings, for what the evening run missed.
 */
export function monthEndDue(now: Date): { month: string; on: string } | null {
  const { today, month, day, lastDay, hour } = taipei(now);
  const due =
    day === lastDay && hour >= 22 ? month : day <= 5 && hour < 12 ? previousMonth(month) : null;
  return due && due >= FIRST_ASSET_MONTH ? { month: due, on: today } : null;
}

/** The newest month that can have been kept by now, or null before the first one. */
export function latestAssetMonth(now: Date): string | null {
  const { month, day, lastDay, hour } = taipei(now);
  // The evening run starts at some minute between 22:00 and 23:00.
  const latest = day === lastDay && hour >= 23 ? month : previousMonth(month);
  return latest >= FIRST_ASSET_MONTH ? latest : null;
}

/** A stored or downloaded month, or null when it is not one. */
export function parseMonthAssets(value: unknown): MonthAssets | null {
  const row = value as Partial<MonthAssets> | null;
  if (!row || typeof row !== "object" || !MONTH_KEY.test(String(row.month)) || !Array.isArray(row.books)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.on))) return null;
  const good = row.books.every(
    (book) =>
      book && typeof book.id === "string" &&
      [book.cash, book.stock, book.pending, book.card].every((amount) => Number.isFinite(amount)),
  );
  return good ? (row as MonthAssets) : null;
}

/** What a device keeps of one account's history, so it asks about once a month. */
export interface KeptHistory {
  /** Oldest first. */
  months: MonthAssets[];
  /** Not before this time, in ms. */
  askAfter: number;
}

const HOUR_MS = 60 * 60 * 1000;

/** The month to ask for everything after ("" = all), or null while nothing new can exist. */
export function historyRequest(kept: KeptHistory, now: Date): string | null {
  const latest = latestAssetMonth(now);
  const newest = kept.months.at(-1)?.month ?? "";
  if (!latest || newest >= latest) return null;
  const wait = kept.askAfter - now.getTime();
  // More than a month was never set here: the device's clock was wrong then.
  return wait > 0 && wait <= 31 * 24 * HOUR_MS ? null : newest;
}

/**
 * When to ask again for a month the answer did not have. A late run can still
 * add it until the 5th; after that nothing changes before the next month end.
 */
export function nextAsk(now: Date, answered: boolean): number {
  if (!answered) return now.getTime() + HOUR_MS / 6;
  const { day, readyAt } = taipei(now);
  return day <= 5 || now.getTime() >= readyAt ? now.getTime() + 12 * HOUR_MS : readyAt;
}

export function mergeMonths(...lists: readonly (readonly MonthAssets[])[]): MonthAssets[] {
  return [...new Map(lists.flat().map((row) => [row.month, row])).values()]
    .sort((a, b) => a.month.localeCompare(b.month));
}

export interface AssetPoint {
  /** YYYY-MM, or "today" for the live number. */
  key: string;
  /** Axis text: 2026/12, 今天. */
  label: string;
  /** Tooltip and list text: 2026 年 12 月底. */
  title: string;
  total: number;
}

/** One ledger's month-ends, in the order given (oldest first). */
export function assetPoints(months: readonly MonthAssets[], bookId: string): AssetPoint[] {
  return months.flatMap((row) => {
    const book = row.books.find((item) => item.id === bookId);
    if (!book) return [];
    const [year, month] = row.month.split("-").map(Number);
    const late = row.on.slice(0, 7) !== row.month;
    return [{
      key: row.month,
      label: `${year}/${month}`,
      title: `${year} 年 ${month} 月底${late ? `（${Number(row.on.slice(5, 7))}/${Number(row.on.slice(8))} 記）` : ""}`,
      total: assetTotal(book),
    }];
  });
}

/**
 * Round limits for the chart. At least a tenth of the total stays in view, so
 * a small change is not drawn as a jump.
 */
export function assetAxis(values: readonly number[]): { domain: [number, number]; ticks: number[] } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, Math.max(Math.abs(min), Math.abs(max)) * 0.1, 100);
  const rough = span / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((size) => size * power >= rough) ?? 10) * power;
  const middle = (min + max) / 2;
  let low = Math.floor((middle - span / 2) / step) * step;
  if (min >= 0) low = Math.max(0, low);
  const high = Math.ceil((middle + span / 2) / step) * step;
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, index) => low + index * step);
  return { domain: [low, high], ticks };
}
