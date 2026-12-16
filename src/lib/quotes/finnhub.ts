import type { TwQuote } from "./twse";

/** Same shape as the TWSE quote so UI code can treat TW and US alike. */
export type StockQuote = TwQuote;

export const FINNHUB_QUOTE_URL = "https://finnhub.io/api/v1/quote";

/** Only plain US tickers (VOO, BRK.B, QQQM). */
export function normaliseUsSymbols(raw: string | null | undefined, limit = 5): string[] {
  return [...new Set(
    String(raw ?? "")
      .split(",")
      .map((symbol) => symbol.trim().toUpperCase())
      .filter((symbol) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(symbol)),
  )].slice(0, limit);
}

/** Unix seconds → the New York trading date (yyyy-mm-dd). */
export function newYorkDate(unixSeconds: number): string | null {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(unixSeconds * 1000));
  return /^\d{4}-\d{2}-\d{2}$/.test(parts) ? parts : null;
}

/** Finnhub /quote body: { c: close, d: change, dp: change %, t: unix seconds }. */
export function parseFinnhubQuote(symbol: string, body: unknown): StockQuote | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const close = Number(record.c);
  const date = newYorkDate(Number(record.t));
  if (!(close > 0) || !date) return null;
  const change = Number.isFinite(Number(record.d)) ? Number(record.d) : 0;
  const changePct = Number.isFinite(Number(record.dp)) ? Number(record.dp) : 0;
  return { code: symbol, name: symbol, date, close, change, changePct };
}
