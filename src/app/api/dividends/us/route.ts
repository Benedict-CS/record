import { normaliseUsSymbols } from "@/lib/quotes/finnhub";
import { parseYahooDividends, yahooDividendUrl } from "@/lib/quotes/us-dividends";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

async function fetchDividends(symbol: string) {
  try {
    const upstream = await fetch(yahooDividendUrl(symbol), {
      cache: "no-store",
      headers: { accept: "application/json", "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8_000),
    });
    return upstream.ok ? parseYahooDividends(symbol, await upstream.json()) : null;
  } catch {
    return null;
  }
}

/**
 * GET /api/dividends/us?symbols=VOO → dividends of the last 6 months (ex date
 * and USD per share before tax). They come quarterly, so the CDN shares one
 * answer for 12 hours.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const raw = url.searchParams.get("symbols") ?? "";
  const symbols = normaliseUsSymbols(raw);
  // Exact sorted form only, so variants cannot get past the CDN cache.
  if (symbols.length === 0 || [...url.searchParams.keys()].some((key) => key !== "symbols") || raw !== [...symbols].sort().join(",")) {
    return Response.json({ error: "symbols required" }, { status: 400 });
  }
  const found = await Promise.all(symbols.map(fetchDividends));
  if (found.every((events) => events === null)) {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  const complete = found.every((events) => events !== null);
  return Response.json(
    { events: found.flatMap((events) => events ?? []), complete, source: "Yahoo Finance", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": complete ? "public, s-maxage=43200, stale-while-revalidate=43200" : "public, s-maxage=1800" } },
  );
}
