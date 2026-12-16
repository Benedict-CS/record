import { normaliseTwCodes, parseTwseRows, TWSE_DAY_ALL_URL } from "@/lib/quotes/twse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/quotes/tw?codes=0050,0056 → latest TWSE closing quotes.
 * End-of-day data only, so the CDN may serve the same answer for 30 minutes;
 * no Supabase access and no secrets involved.
 */
export async function GET(request: Request) {
  const codes = normaliseTwCodes(new URL(request.url).searchParams.get("codes"));
  if (codes.length === 0) {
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
    return Response.json(
      { quotes, source: "TWSE", fetchedAt: new Date().toISOString() },
      { headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
