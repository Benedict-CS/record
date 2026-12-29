import { FINNHUB_QUOTE_URL, parseFinnhubQuote, type StockQuote } from "@/lib/quotes/finnhub";
import {
  parseTpexDayAll,
  parseTwseCsv,
  parseTwseRows,
  TPEX_DAY_ALL_URL,
  TPEX_OPENAPI_URL,
  TWSE_DAY_ALL_CSV_URL,
  TWSE_DAY_ALL_URL,
  type TwQuote,
} from "@/lib/quotes/twse";

/** Server only: asks the exchanges directly. The app goes through /api/quotes, which the CDN caches. */

/** Every row of one daily file; none when the source does not answer with it. */
async function rowsFrom(url: string, read: (response: Response) => Promise<unknown[]>, timeoutMs: number) {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: { "user-agent": "Mozilla/5.0 (Record app)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? await read(response) : [];
  } catch {
    return [];
  }
}

const twseWebsite = () => rowsFrom(TWSE_DAY_ALL_CSV_URL, async (r) => parseTwseCsv(await r.text()), 10_000);
const twseOpenApi = () => rowsFrom(TWSE_DAY_ALL_URL, async (r) => (await r.json()) as unknown[], 10_000);
const tpexWebsite = () => rowsFrom(TPEX_DAY_ALL_URL, async (r) => parseTpexDayAll(await r.json()), 8_000);
const tpexOpenApi = () => rowsFrom(TPEX_OPENAPI_URL, async (r) => parseTpexDayAll(await r.json()), 10_000);

export const newestQuoteDate = (quotes: readonly TwQuote[]) =>
  quotes.reduce((max, q) => (q.date > max ? q.date : max), "");
export const oldestQuoteDate = (quotes: readonly TwQuote[]) =>
  quotes.reduce((min, q) => (!min || q.date < min ? q.date : min), "");

/**
 * Latest 台股 closes. A code does not tell where it trades: 證交所 is asked first,
 * 櫃買中心 only for the codes missing there. Both websites have the same day's close
 * by mid-afternoon; their OpenAPI copies are the fallback. Empty when all are down.
 */
export async function fetchTwCloses(codes: readonly string[]): Promise<TwQuote[]> {
  const found = new Map<string, TwQuote>();
  for (const files of [[twseWebsite], [tpexWebsite], [twseOpenApi, tpexOpenApi]]) {
    const missing = codes.filter((code) => !found.has(code));
    if (missing.length === 0) break;
    for (const rows of await Promise.all(files.map((file) => file()))) {
      for (const quote of parseTwseRows(rows, missing)) found.set(quote.code, quote);
    }
  }
  return [...found.values()];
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
