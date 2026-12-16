import { nextTaiwanBusinessDay } from "./taiwan-business-day";

const isTaiwanBusinessDay = (date: string) => nextTaiwanBusinessDay(date) === date;

/**
 * NYSE full-day holidays computed by rule, so every year works without a
 * hand-kept list. Saturday holidays are observed on Friday, Sunday ones on
 * Monday — except New Year's Day on a Saturday, which NYSE does not move.
 */
function iso(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function weekday(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** n-th (1-based) given weekday of a month; n = -1 for the last one. */
function nthWeekday(year: number, month: number, dow: number, n: number) {
  if (n > 0) {
    const first = weekday(year, month, 1);
    return 1 + ((dow - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = weekday(year, month, lastDay);
  return lastDay - ((last - dow + 7) % 7);
}

/** Gregorian Easter Sunday (Anonymous Gregorian algorithm). */
function easter(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function observed(year: number, month: number, day: number, allowFriday = true): string | null {
  const dow = weekday(year, month, day);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (dow === 6) {
    if (!allowFriday) return null;
    date.setUTCDate(date.getUTCDate() - 1);
  } else if (dow === 0) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return date.toISOString().slice(0, 10);
}

const cache = new Map<number, Set<string>>();

export function usMarketHolidays(year: number): Set<string> {
  const hit = cache.get(year);
  if (hit) return hit;
  const e = easter(year);
  const goodFriday = new Date(Date.UTC(year, e.month - 1, e.day - 2)).toISOString().slice(0, 10);
  const days = [
    observed(year, 1, 1, false),
    iso(year, 1, nthWeekday(year, 1, 1, 3)), // Martin Luther King Jr. Day
    iso(year, 2, nthWeekday(year, 2, 1, 3)), // Washington's Birthday
    goodFriday,
    iso(year, 5, nthWeekday(year, 5, 1, -1)), // Memorial Day
    observed(year, 6, 19), // Juneteenth
    observed(year, 7, 4), // Independence Day
    iso(year, 9, nthWeekday(year, 9, 1, 1)), // Labor Day
    iso(year, 11, nthWeekday(year, 11, 4, 4)), // Thanksgiving
    observed(year, 12, 25), // Christmas
  ].filter((day): day is string => Boolean(day));
  const set = new Set(days);
  cache.set(year, set);
  return set;
}

export function isUsTradingDay(date: string): boolean {
  const [y, m, d] = date.split("-").map(Number);
  const dow = weekday(y, m, d);
  return dow !== 0 && dow !== 6 && !usMarketHolidays(y).has(date);
}

function addDays(date: string, days: number) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function nextUsTradingDayOnOrAfter(date: string): string {
  let cursor = date;
  for (let i = 0; i < 14 && !isUsTradingDay(cursor); i += 1) cursor = addDays(cursor, 1);
  return cursor;
}

/** 國泰美股定期定額: the 5th/15th/25th, moved to the next US trading day. */
export function monthlyUsBuyDate(year: number, month: number, day: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return nextUsTradingDayOnOrAfter(iso(year, month, Math.min(day, lastDay)));
}

/**
 * 複委託 T+1: the first day after the trade that is a US trading day, then
 * moved to a Taiwan bank business day for the TWD deduction.
 */
export function usSettlementDate(tradeDate: string): string {
  let cursor = addDays(tradeDate, 1);
  for (let i = 0; i < 14; i += 1) {
    if (isUsTradingDay(cursor) && isTaiwanBusinessDay(cursor)) return cursor;
    cursor = addDays(cursor, 1);
  }
  return cursor;
}
