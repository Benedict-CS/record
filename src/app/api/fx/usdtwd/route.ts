export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/** 期交所 open data (no key): each business day's USD/NTD closing rate, last ~39 days. */
const TAIFEX = "https://openapi.taifex.com.tw/v1/DailyForeignExchangeRates";
/** Used only when 期交所 is unavailable; free daily reference rate (no key). */
const FALLBACK = "https://open.er-api.com/v6/latest/USD";

/**
 * 國泰 values US holdings at its bank's buying rate from the last business day
 * before today, in cents. That is 期交所's close less about 0.085. Checked against
 * 國泰's app (台幣現值 ÷ 美元現值): 12/16 close 33.098 → 33.01, 12/23 33.096 → 33.01,
 * 12/24 33.043 → 32.96. If VOO 台幣現值 drifts, re-measure with that division.
 */
const TAIFEX_SPREAD = 0.085;
const FALLBACK_SPREAD = 0.09;

const inRange = (rate: number) => rate > 20 && rate < 60;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

async function getJson(url: string): Promise<unknown> {
  const upstream = await fetch(url, {
    cache: "no-store",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });
  return upstream.ok ? upstream.json() : null;
}

/** Latest close strictly before today in Taipei: 國泰 switches a day later. */
async function fromTaifex(now: number) {
  const rows = (await getJson(TAIFEX)) as { Date?: string; "USD/NTD"?: string }[] | null;
  if (!Array.isArray(rows)) return null;
  const day = (ms: number) => new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 10).replaceAll("-", "");
  const today = day(now);
  // 農曆年 closes for up to ~10 days; anything older means the feed has stopped.
  const oldest = day(now - 14 * 86_400_000);
  let latest: { date: string; rate: number } | null = null;
  for (const row of rows) {
    const date = String(row?.Date ?? "");
    const rate = Number(row?.["USD/NTD"]);
    if (!/^\d{8}$/.test(date) || date >= today || date < oldest || !inRange(rate)) continue;
    if (!latest || date > latest.date) latest = { date, rate };
  }
  return latest && {
    rate: Math.round((latest.rate - TAIFEX_SPREAD) * 100) / 100,
    date: `${latest.date.slice(0, 4)}-${latest.date.slice(4, 6)}-${latest.date.slice(6)}`,
    source: "taifex",
  };
}

async function fromFallback() {
  const body = (await getJson(FALLBACK)) as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number } | null;
  const rate = Number(body?.rates?.TWD);
  if (body?.result !== "success" || !inRange(rate)) return null;
  return {
    rate: Math.round((rate - FALLBACK_SPREAD) * 10000) / 10000,
    date: body.time_last_update_unix ? new Date(body.time_last_update_unix * 1000).toISOString().slice(0, 10) : null,
    source: "open.er-api.com",
  };
}

/**
 * GET /api/fx/usdtwd → { rate, date, source } the rate 國泰 values US holdings at.
 * CDN-cached up to 3h and never past midnight in Taipei, when the day's rate changes.
 */
export async function GET(request: Request) {
  if (new URL(request.url).search) {
    return Response.json({ error: "no parameters" }, { status: 400 });
  }
  const now = Date.now();
  const found = (await fromTaifex(now).catch(() => null)) ?? (await fromFallback().catch(() => null));
  if (!found) return Response.json({ error: "unavailable" }, { status: 502 });
  const untilMidnight = 86_400 - (Math.floor((now + TAIPEI_OFFSET_MS) / 1000) % 86_400);
  const maxAge = Math.min(found.source === "taifex" ? 3 * 60 * 60 : 30 * 60, untilMidnight);
  return Response.json(found, { headers: { "Cache-Control": `public, s-maxage=${maxAge}` } });
}
