import { marketToday } from "@/lib/quotes/market-close";
import { normaliseTwCodes } from "@/lib/quotes/twse";
import {
  isTwEtfCode,
  parseTpexExDividends,
  parseTwseEtfDividends,
  parseTwseExDividends,
  TPEX_EX_DIVIDEND_URL,
  TWSE_EX_DIVIDEND_URL,
  twseEtfDividendUrl,
  type ExDividendEvent,
} from "@/lib/quotes/twse-dividends";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/** ETFs already ex are listed too: a bit longer than the home card keeps them. */
const PAST_DAYS = 80;

const daysFrom = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Null when the source could not be read. */
async function readEvents(url: string, parse: (body: unknown) => ExDividendEvent[] | null) {
  try {
    const upstream = await fetch(url, {
      cache: "no-store",
      headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (Record app)" },
      signal: AbortSignal.timeout(10_000),
    });
    return upstream.ok ? parse(await upstream.json()) : null;
  } catch {
    return null;
  }
}

/**
 * GET /api/dividends/tw?codes=0050,2330 → ex-dividend dates and cash per share.
 * 證交所: announced ones for stocks, announced and recent ones with their pay date
 * for ETFs (one table each, only the one needed is asked). 櫃買中心: one small table
 * for both, always asked, because a code does not tell where it trades.
 * Announcements change at most daily, so the CDN shares one answer for 6 hours.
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
  const etfs = codes.filter(isTwEtfCode);
  const stocks = codes.filter((code) => !isTwEtfCode(code));
  const from = daysFrom(marketToday("TW"), -PAST_DAYS);
  const found = await Promise.all([
    readEvents(TPEX_EX_DIVIDEND_URL, (body) => parseTpexExDividends(body, codes)),
    ...(stocks.length ? [readEvents(TWSE_EX_DIVIDEND_URL, (body) => parseTwseExDividends(body, stocks))] : []),
    ...(etfs.length
      ? [readEvents(twseEtfDividendUrl(from, daysFrom(from, 2 * PAST_DAYS)), (body) => parseTwseEtfDividends(body, etfs, from))]
      : []),
  ]);
  if (found.every((events) => events === null)) {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
  const complete = found.every((events) => events !== null);
  return Response.json(
    { events: found.flatMap((events) => events ?? []), complete, source: "TWSE+TPEx", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": complete ? "public, s-maxage=21600, stale-while-revalidate=43200" : "public, s-maxage=1800" } },
  );
}
