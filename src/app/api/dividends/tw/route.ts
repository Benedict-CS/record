import { normaliseTwCodes } from "@/lib/quotes/twse";
import { parseTwseExDividends, TWSE_EX_DIVIDEND_URL } from "@/lib/quotes/twse-dividends";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/dividends/tw?codes=0050,0056 → announced upcoming ex-dividend
 * dates and cash per share from TWSE. Announcements change at most daily,
 * so the CDN shares one answer for 6 hours.
 */
export async function GET(request: Request) {
  const codes = normaliseTwCodes(new URL(request.url).searchParams.get("codes"));
  if (codes.length === 0) {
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
