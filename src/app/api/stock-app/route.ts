import { stockAppPayload } from "@/lib/stock-app";
import { makeStockAppCode, readStockAppCode, stockAppSecret } from "@/lib/stock-app-code";
import { readStockAppRows } from "@/lib/stock-app-rows";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/** The code in the link stops working after a day; the one it is swapped for does not. */
const LINK_CODE_MS = 24 * 60 * 60 * 1000;

function stockAppOrigin(): string | null {
  try {
    return new URL(process.env.NEXT_PUBLIC_STOCK_APP_URL ?? "").origin;
  } catch {
    return null;
  }
}

async function codeIn(request: Request): Promise<unknown> {
  try {
    const text = await request.text();
    return text.length > 200 ? null : (JSON.parse(text) as { code?: unknown } | null)?.code;
  } catch {
    return null;
  }
}

/** GET /api/stock-app (signed in) → a connection code for the link to the stock app. */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  const admin = createAdminClient();
  const secret = stockAppSecret();
  if (!admin || !secret) return Response.json({ error: "not configured" }, { status: 503, headers });
  try {
    const { data } = await admin.auth.getUser(token);
    const userId = data.user?.id;
    if (!userId) return Response.json({ error: "unauthorized" }, { status: 401, headers });
    const expiresAt = Date.now() + LINK_CODE_MS;
    return Response.json({ code: makeStockAppCode(userId, secret, expiresAt), expires_at: expiresAt }, { headers });
  } catch (error) {
    console.error("[stock-app] code", error instanceof Error ? error.message : error);
    return Response.json({ error: "unavailable" }, { status: 502, headers });
  }
}

/**
 * POST /api/stock-app {code} → the stock trades of that account, read-only.
 * Called by the stock app's page: a plain-text body needs no preflight, and the
 * code stays out of the URL. A code from the link is answered with a lasting one.
 */
export async function POST(request: Request) {
  const origin = stockAppOrigin();
  const secret = stockAppSecret();
  const admin = createAdminClient();
  const headers: Record<string, string> = { "Cache-Control": "private, no-store" };
  if (!origin || !secret || !admin) return Response.json({ error: "not configured" }, { status: 503, headers });
  headers["Access-Control-Allow-Origin"] = origin;
  const asked = readStockAppCode(await codeIn(request), secret);
  if (!asked) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  try {
    const payload = stockAppPayload(await readStockAppRows(admin, asked.userId));
    const code = asked.temporary ? makeStockAppCode(asked.userId, secret) : undefined;
    return Response.json({ ...payload, code }, { headers });
  } catch (error) {
    console.error("[stock-app] trades", error instanceof Error ? error.message : error);
    return Response.json({ error: "unavailable" }, { status: 502, headers });
  }
}
