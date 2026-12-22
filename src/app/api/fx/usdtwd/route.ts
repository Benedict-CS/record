export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/** Free daily reference rates (no key); updated about once a day. */
const SOURCE = "https://open.er-api.com/v6/latest/USD";

/**
 * GET /api/fx/usdtwd → { rate, date } market USD/TWD for valuing US holdings
 * (the broker also values them at the previous close rate). CDN-cached 12h.
 */
export async function GET(request: Request) {
  if (new URL(request.url).search) {
    return Response.json({ error: "no parameters" }, { status: 400 });
  }
  try {
    const upstream = await fetch(SOURCE, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    if (!upstream.ok) return Response.json({ error: "upstream" }, { status: 502 });
    const body = (await upstream.json()) as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number };
    const rate = Number(body.rates?.TWD);
    if (body.result !== "success" || !(rate > 20 && rate < 60)) {
      return Response.json({ error: "bad data" }, { status: 502 });
    }
    const date = body.time_last_update_unix
      ? new Date(body.time_last_update_unix * 1000).toISOString().slice(0, 10)
      : null;
    return Response.json(
      { rate: Math.round(rate * 10000) / 10000, date, source: "open.er-api.com" },
      { headers: { "Cache-Control": "public, s-maxage=43200, stale-while-revalidate=86400" } },
    );
  } catch {
    return Response.json({ error: "unavailable" }, { status: 502 });
  }
}
