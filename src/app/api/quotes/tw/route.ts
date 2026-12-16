import { normaliseTwCodes, parseTwseRows, TWSE_DAY_ALL_URL } from "@/lib/quotes/twse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/quotes/tw?codes=0050,0056 → latest TWSE closing quotes.
 * End-of-day data only, so the CDN may serve the same answer for 30 minutes;
 * no Supabase access and no secrets involved.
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
  try {
    const upstream = await fetch(TWSE_DAY_ALL_URL, {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) {
      return Response.json({ error: "upstream", status: upstream.status }, { status: 502 });
    }
    const quotes = parseTwseRows(await upstream.json(), codes);
    // Never cache an empty answer for 30 minutes (e.g. before TWSE publishes).
    const cache = quotes.length > 0 ? "public, s-maxage=1800, stale-while-revalidate=3600" : "no-store";
    return Response.json(
      { quotes, source: "TWSE", fetchedAt: new Date().toISOString() },
      { headers: { "Cache-Control": cache } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
