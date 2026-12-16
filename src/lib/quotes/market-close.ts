import { nextTaiwanStockTradingDay } from "../taiwan-business-day";
import { isUsTradingDay } from "../us-market-day";

/**
 * When does each market's newest closing price become available?
 * - 台股 closes 13:30 Taipei; the TWSE OpenAPI daily file is ready by about 15:00.
 * - 美股 closes 16:00 New York (05:00 Taipei in winter, 04:00 in summer).
 * Quotes are fetched only when a newer close than the cached one should exist,
 * so a normal day costs one fetch per market instead of polling.
 */
export const TW_CLOSE_READY_HOUR = 15;
export const US_CLOSE_READY_HOUR = 16;

function partsIn(timeZone: string, at: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

function previousDay(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function latestCloseDate(
  today: string,
  hour: number,
  readyHour: number,
  isTradingDay: (date: string) => boolean,
): string {
  let cursor = isTradingDay(today) && hour >= readyHour ? today : previousDay(today);
  for (let i = 0; i < 14 && !isTradingDay(cursor); i += 1) cursor = previousDay(cursor);
  return cursor;
}

const isTwTradingDay = (date: string) => nextTaiwanStockTradingDay(date) === date;

/** Trading date of the newest 台股 close that should be published at `at`. */
export function latestTwCloseDate(at: Date = new Date()): string {
  const { date, hour } = partsIn("Asia/Taipei", at);
  return latestCloseDate(date, hour, TW_CLOSE_READY_HOUR, isTwTradingDay);
}

/** Trading date (New York) of the newest US close available at `at`. */
export function latestUsCloseDate(at: Date = new Date()): string {
  const { date, hour } = partsIn("America/New_York", at);
  return latestCloseDate(date, hour, US_CLOSE_READY_HOUR, isUsTradingDay);
}

/**
 * Refetch only when the cache is older than the newest close that should
 * exist, and not more than once per `retryMs` while the source catches up.
 */
export function shouldRefetchQuotes(input: {
  cachedDates: readonly string[];
  fetchedAt: number | null;
  expectedDate: string;
  now?: number;
  retryMs?: number;
}): boolean {
  const { cachedDates, fetchedAt, expectedDate, now = Date.now(), retryMs = 60 * 60 * 1000 } = input;
  if (fetchedAt === null || cachedDates.length === 0) return true;
  const oldest = [...cachedDates].sort()[0];
  if (oldest >= expectedDate) return false;
  return now - fetchedAt >= retryMs;
}
