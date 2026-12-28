import { FINNHUB_QUOTE_URL, parseFinnhubQuote, type StockQuote } from "@/lib/quotes/finnhub";
import {
  parseTwseCsv,
  parseTwseRows,
  TWSE_DAY_ALL_CSV_URL,
  TWSE_DAY_ALL_URL,
  type TwQuote,
} from "@/lib/quotes/twse";

/** Server only: asks the exchanges directly. The app goes through /api/quotes, which the CDN caches. */

async function fromWebsiteCsv(codes: readonly string[]): Promise<TwQuote[]> {
  const response = await fetch(TWSE_DAY_ALL_CSV_URL, {
    cache: "no-store",
    headers: { accept: "text/csv,text/plain", "user-agent": "Mozilla/5.0 (Record app)" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];
  return parseTwseRows(parseTwseCsv(await response.text()), codes);
}

async function fromOpenApi(codes: readonly string[]): Promise<TwQuote[]> {
  const response = await fetch(TWSE_DAY_ALL_URL, {
    cache: "no-store",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];
  return parseTwseRows(await response.json(), codes);
}

export const newestQuoteDate = (quotes: readonly TwQuote[]) =>
  quotes.reduce((max, q) => (q.date > max ? q.date : max), "");

/**
 * Latest 台股 closes. The website file has the same day's close by
 * mid-afternoon; the OpenAPI copy is the fallback. Empty when both are down.
 */
export async function fetchTwCloses(codes: readonly string[]): Promise<TwQuote[]> {
  if (codes.length === 0) return [];
  let quotes: TwQuote[] = [];
  try {
    quotes = await fromWebsiteCsv(codes);
  } catch {
    quotes = [];
  }
  if (quotes.length < codes.length) {
    try {
      const fallback = await fromOpenApi(codes);
      if (fallback.length > quotes.length || newestQuoteDate(fallback) > newestQuoteDate(quotes)) quotes = fallback;
    } catch {
      // Keep whatever the website returned.
    }
  }
  return quotes;
}

async function fetchUsQuote(symbol: string, key: string): Promise<StockQuote | null> {
  try {
    const upstream = await fetch(`${FINNHUB_QUOTE_URL}?symbol=${encodeURIComponent(symbol)}`, {
      cache: "no-store",
      // Header auth keeps the key out of upstream URL logs.
      headers: { accept: "application/json", "X-Finnhub-Token": key },
      signal: AbortSignal.timeout(8_000),
    });
    return upstream.ok ? parseFinnhubQuote(symbol, await upstream.json()) : null;
  } catch {
    // Skip this symbol; the others can still be priced.
    return null;
  }
}

/** Latest US prices, one Finnhub call per symbol (free plan: 60 a minute). */
export async function fetchUsQuotes(symbols: readonly string[], key: string): Promise<StockQuote[]> {
  return (await Promise.all(symbols.map((symbol) => fetchUsQuote(symbol, key))))
    .filter((quote): quote is StockQuote => quote !== null);
}
