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
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** 台股 regular session 09:00–13:30 Taipei on a trading day (+5 min for the closing auction). */
export function isTwMarketOpen(at: Date = new Date()): boolean {
  const { date, minutes } = partsIn("Asia/Taipei", at);
  return isTwTradingDay(date) && minutes >= 9 * 60 && minutes < 13 * 60 + 35;
}

/** US regular session 09:30–16:00 New York on a trading day. */
export function isUsMarketOpen(at: Date = new Date()): boolean {
  const { date, minutes } = partsIn("America/New_York", at);
  return isUsTradingDay(date) && minutes >= 9 * 60 + 30 && minutes < 16 * 60 + 5;
}

export type Market = "TW" | "US";

/** Today's date where the market trades. */
export function marketToday(market: Market, at: Date = new Date()): string {
  return partsIn(market === "TW" ? "Asia/Taipei" : "America/New_York", at).date;
}

/**
 * Only a price traded today is 盤中. On an unplanned closure (typhoon day)
 * the live feeds answer with the last session, which is simply its close.
 */
export function markLiveToday<T extends { date: string; live?: boolean; time?: string }>(
  quotes: readonly T[],
  market: Market,
  at: Date = new Date(),
): T[] {
  const today = marketToday(market, at);
  return quotes.map((quote) => {
    if (quote.date === today) return quote;
    const close = { ...quote };
    delete close.live;
    delete close.time;
    return close;
  });
}

/** Session over (台股 13:30, 美股 16:00) but this quote is from an earlier one. */
export function isCloseOverdue(newestDate: string, market: Market, at: Date = new Date()): boolean {
  const { date, minutes } = partsIn(market === "TW" ? "Asia/Taipei" : "America/New_York", at);
  const closed = minutes >= (market === "TW" ? 13 * 60 + 30 : 16 * 60);
  const expected = latestCloseDate(date, closed ? 1 : 0, 1, market === "TW" ? isTwTradingDay : isUsTradingDay);
  return newestDate < expected;
}

/**
 * CDN lifetime of a closing-price answer. Complete and current: 30 minutes.
 * While the new close is still to come: 10 minutes and never served stale,
 * or the app would be handed yesterday's price again. Incomplete: 5 minutes,
 * enough to protect the source from repeated requests.
 */
export function closeCacheControl(input: { complete: boolean; overdue: boolean }): string {
  if (!input.complete) return "public, s-maxage=300";
  if (input.overdue) return "public, s-maxage=600";
  return "public, s-maxage=1800, stale-while-revalidate=3600";
}

/**
 * Per stock the newer price; on the same day the new answer, because the official
 * close replaces the last trade. The two 台股 exchanges publish at different times,
 * so an answer with today's close of one can still hold yesterday's of the other.
 */
export function newestPerStock<T extends { code: string; date: string }>(
  previous: readonly T[],
  next: readonly T[],
): T[] {
  const newest = new Map(previous.map((quote) => [quote.code, quote]));
  for (const quote of next) {
    const known = newest.get(quote.code);
    if (!known || quote.date >= known.date) newest.set(quote.code, quote);
  }
  return [...newest.values()];
}

/** Intraday answers are shared for a minute, complete or not. */
export const LIVE_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=60";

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
