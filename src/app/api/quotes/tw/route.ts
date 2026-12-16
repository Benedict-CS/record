import {
  normaliseTwCodes,
  parseTwseCsv,
  parseTwseRows,
  TWSE_DAY_ALL_CSV_URL,
  TWSE_DAY_ALL_URL,
  type TwQuote,
} from "@/lib/quotes/twse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function fromWebsiteCsv(codes: string[]): Promise<TwQuote[]> {
  const response = await fetch(TWSE_DAY_ALL_CSV_URL, {
    cache: "no-store",
    headers: { accept: "text/csv,text/plain", "user-agent": "Mozilla/5.0 (Record app)" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];
  return parseTwseRows(parseTwseCsv(await response.text()), codes);
}

async function fromOpenApi(codes: string[]): Promise<TwQuote[]> {
  const response = await fetch(TWSE_DAY_ALL_URL, {
    cache: "no-store",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];
  return parseTwseRows(await response.json(), codes);
}

const newest = (quotes: TwQuote[]) => quotes.reduce((max, q) => (q.date > max ? q.date : max), "");

/**
 * GET /api/quotes/tw?codes=0050,0056 → latest TWSE closing quotes.
 * The website file has the same day's close by mid-afternoon; the OpenAPI
 * copy is the fallback. CDN-cached 30 minutes; no Supabase access, no secrets.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const raw = url.searchParams.get("codes") ?? "";
  const codes = normaliseTwCodes(raw);
  // Only the exact sorted form the app sends: a random extra parameter or
  // order would miss the CDN cache and hit the upstream on every request.
  if (codes.length === 0 || [...url.searchParams.keys()].some((key) => key !== "codes") || raw !== [...codes].sort().join(",")) {
    return Response.json({ error: "codes required" }, { status: 400 });
  }
  let quotes: TwQuote[] = [];
  try {
    quotes = await fromWebsiteCsv(codes);
  } catch {
    quotes = [];
  }
  if (quotes.length < codes.length) {
    try {
      const fallback = await fromOpenApi(codes);
      if (fallback.length > quotes.length || newest(fallback) > newest(quotes)) quotes = fallback;
    } catch {
      // Keep whatever the website returned.
    }
  }
  if (quotes.length === 0) {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  // Never cache a partial answer for 30 minutes.
  const cache = quotes.length === codes.length ? "public, s-maxage=1800, stale-while-revalidate=3600" : "no-store";
  return Response.json(
    { quotes, source: "TWSE", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": cache } },
  );
}
