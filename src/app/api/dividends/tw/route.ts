import { normaliseTwCodes } from "@/lib/quotes/twse";
import { parseTwseExDividends, TWSE_EX_DIVIDEND_URL } from "@/lib/quotes/twse-dividends";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/**
 * GET /api/dividends/tw?codes=0050,0056 → announced upcoming ex-dividend
 * dates and cash per share from TWSE. Announcements change at most daily,
 * so the CDN shares one answer for 6 hours.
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
    const upstream = await fetch(TWSE_EX_DIVIDEND_URL, {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) {
      return Response.json({ error: "upstream", status: upstream.status }, { status: 502 });
    }
    const events = parseTwseExDividends(await upstream.json(), codes);
    return Response.json(
      { events, source: "TWSE", fetchedAt: new Date().toISOString() },
      { headers: { "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=43200" } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
