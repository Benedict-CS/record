import { readBackupStatus } from "@/lib/backup/read-status";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/**
 * GET /api/backup/status (signed in) → when the weekly backup last saved this
 * account. The owner of the other apps (APPS_OWNER_ID, at
 * least the first 8 characters of the user id) also gets their dates.
 */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  const admin = createAdminClient();
  if (!admin) return Response.json({ error: "not configured" }, { status: 503, headers });
  try {
    const { data } = await admin.auth.getUser(token);
    const userId = data.user?.id;
    if (!userId) return Response.json({ error: "unauthorized" }, { status: 401, headers });
    return Response.json(await readBackupStatus(userId), { headers });
  } catch (error) {
    console.error("[backup-status]", error instanceof Error ? error.message : error);
    return Response.json({ error: "unavailable" }, { status: 502, headers });
  }
}
