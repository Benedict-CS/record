import { fetchTwCloses, newestQuoteDate } from "@/lib/quotes/latest";
import {
  closeCacheControl,
  isCloseOverdue,
  LIVE_CACHE_CONTROL,
  markLiveToday,
} from "@/lib/quotes/market-close";
import { normaliseTwCodes, parseTwseLive, twseLiveUrl } from "@/lib/quotes/twse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * GET /api/quotes/tw?codes=0050,0056 → latest TWSE closing quotes.
 * CDN-cached (see closeCacheControl); no Supabase access, no secrets.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const raw = url.searchParams.get("codes") ?? "";
  const codes = normaliseTwCodes(raw);
  // Only the exact sorted form the app sends: a random extra parameter or
  // order would miss the CDN cache and hit the upstream on every request.
  const live = url.searchParams.get("live");
  if (
    codes.length === 0 ||
    [...url.searchParams.keys()].some((key) => key !== "codes" && key !== "live") ||
    (live !== null && live !== "1") ||
    raw !== [...codes].sort().join(",")
  ) {
    return Response.json({ error: "codes required" }, { status: 400 });
  }
  if (live === "1") {
    // 盤中: last trades from 證交所即時行情, shared by everyone for 60s.
    try {
      const response = await fetch(twseLiveUrl(codes), {
        cache: "no-store",
        headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (Record app)" },
        // Mid-session answers can take 4 to 8 seconds; the page does not wait for them.
        signal: AbortSignal.timeout(20_000),
      });
      const quotes = response.ok ? markLiveToday(parseTwseLive(await response.json(), codes), "TW") : [];
      if (quotes.length === 0) return Response.json({ error: "unavailable" }, { status: 502 });
      return Response.json(
        { quotes, source: "TWSE-live", fetchedAt: new Date().toISOString() },
        { headers: { "Cache-Control": LIVE_CACHE_CONTROL } },
      );
    } catch {
      return Response.json({ error: "unavailable" }, { status: 502 });
    }
  }
  const quotes = await fetchTwCloses(codes);
  if (quotes.length === 0) {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  const cache = closeCacheControl({
    complete: quotes.length === codes.length,
    overdue: isCloseOverdue(newestQuoteDate(quotes), "TW"),
  });
  return Response.json(
    { quotes, source: "TWSE", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": cache } },
  );
}
