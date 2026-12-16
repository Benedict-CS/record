import { FINNHUB_QUOTE_URL, normaliseUsSymbols, parseFinnhubQuote, type StockQuote } from "@/lib/quotes/finnhub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
  if (symbols.length === 0 || [...url.searchParams.keys()].some((key) => key !== "symbols") || raw !== [...symbols].sort().join(",")) {
    return Response.json({ error: "symbols required" }, { status: 400 });
  }
  const key = process.env.FINNHUB_API_KEY;
  if (!key) {
    return Response.json({ error: "not configured" }, { status: 503 });
  }
  const quotes: StockQuote[] = [];
  for (const symbol of symbols) {
    try {
      const url = `${FINNHUB_QUOTE_URL}?symbol=${encodeURIComponent(symbol)}`;
      const upstream = await fetch(url, {
        cache: "no-store",
        // Header auth keeps the key out of upstream URL logs.
        headers: { accept: "application/json", "X-Finnhub-Token": key },
        signal: AbortSignal.timeout(8_000),
      });
      if (!upstream.ok) continue;
      const quote = parseFinnhubQuote(symbol, await upstream.json());
      if (quote) quotes.push(quote);
    } catch {
      // Skip this symbol; the others can still be priced.
    }
  }
  // A partial answer (rate limit, timeout) is not cached for 30 minutes.
  const cache = quotes.length === symbols.length
    ? "public, s-maxage=1800, stale-while-revalidate=3600"
    : "no-store";
  return Response.json(
    { quotes, source: "Finnhub", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": cache } },
  );
}
