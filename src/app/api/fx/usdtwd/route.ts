import { fetchUsdTwdRate, TAIPEI_OFFSET_MS } from "@/lib/quotes/usd-twd";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/**
 * GET /api/fx/usdtwd → { rate, date, source } the rate 國泰 values US holdings at.
 * CDN-cached up to 3h and never past midnight in Taipei, when the day's rate changes.
 */
export async function GET(request: Request) {
  if (new URL(request.url).search) {
    return Response.json({ error: "no parameters" }, { status: 400 });
  }
  const now = Date.now();
  const found = await fetchUsdTwdRate(now);
  if (!found) return Response.json({ error: "unavailable" }, { status: 502 });
  const untilMidnight = 86_400 - (Math.floor((now + TAIPEI_OFFSET_MS) / 1000) % 86_400);
  const maxAge = Math.min(found.source === "taifex" ? 3 * 60 * 60 : 30 * 60, untilMidnight);
  return Response.json(found, { headers: { "Cache-Control": `public, s-maxage=${maxAge}` } });
}
