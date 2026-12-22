import { FINNHUB_QUOTE_URL, normaliseUsSymbols, parseFinnhubQuote, type StockQuote } from "@/lib/quotes/finnhub";
import {
  closeCacheControl,
  isCloseOverdue,
  isUsMarketOpen,
  LIVE_CACHE_CONTROL,
  markLiveToday,
} from "@/lib/quotes/market-close";

/** Current New York time "HH:MM" for the 盤中 label. */
function nyTime() {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

async function fetchQuote(symbol: string, key: string): Promise<StockQuote | null> {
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

/**
 * GET /api/quotes/us?symbols=VOO → latest US quotes via Finnhub.
 * The key stays on the server (FINNHUB_API_KEY); the CDN shares one answer
 * for 30 minutes, far inside Finnhub's free 60 calls/minute.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const raw = url.searchParams.get("symbols") ?? "";
  const symbols = normaliseUsSymbols(raw);
  // Exact sorted form only: cache-busting variants would each spend Finnhub calls.
  const live = url.searchParams.get("live");
  if (
    symbols.length === 0 ||
    [...url.searchParams.keys()].some((key) => key !== "symbols" && key !== "live") ||
    (live !== null && live !== "1") ||
    raw !== [...symbols].sort().join(",")
  ) {
    return Response.json({ error: "symbols required" }, { status: 400 });
  }
  // While New York trades, Finnhub's price is intraday: mark it live, cache 60s.
  const open = isUsMarketOpen();
  const key = process.env.FINNHUB_API_KEY;
  if (!key) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }
  // At most 5 symbols, so asking for them together stays far below 60/minute.
  const found = (await Promise.all(symbols.map((symbol) => fetchQuote(symbol, key))))
    .filter((quote): quote is StockQuote => quote !== null);
  if (found.length === 0) {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  const quotes = open
    ? markLiveToday(found.map((quote) => ({ ...quote, live: true, time: nyTime() })), "US")
    : found;
  const cache = open
    ? LIVE_CACHE_CONTROL
    : closeCacheControl({
        complete: quotes.length === symbols.length,
        overdue: isCloseOverdue(quotes.reduce((max, q) => (q.date > max ? q.date : max), ""), "US"),
      });
  return Response.json(
    { quotes, source: "Finnhub", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": cache } },
  );
}
