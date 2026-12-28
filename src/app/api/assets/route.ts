import { MONTH_KEY } from "@/lib/assets/history";
import { readAssetMonths } from "@/lib/assets/server";
import { forSignedIn } from "@/lib/supabase/signed-in";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/**
 * GET /api/assets?after=2026-12 (signed in) → this account's month-end totals
 * later than that month. A device keeps what it has and asks about once a month.
 */
export async function GET(request: Request) {
  const after = new URL(request.url).searchParams.get("after") ?? "";
  if (after && !MONTH_KEY.test(after)) {
    return Response.json({ error: "after must be YYYY-MM" }, { status: 400 });
  }
  return forSignedIn(request, "assets", async (user) => ({ months: await readAssetMonths(user.id, after) }));
}
