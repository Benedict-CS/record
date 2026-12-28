import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Answers a route for the account behind `Authorization: Bearer <access
 * token>`; anyone else gets 401. Failures are logged here and reach the page
 * as a plain 502.
 */
export async function forSignedIn(
  request: Request,
  label: string,
  answer: (user: { id: string; token: string; admin: SupabaseClient }) => Promise<unknown>,
): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store" };
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  const admin = createAdminClient();
  if (!admin) return Response.json({ error: "not configured" }, { status: 503, headers });
  try {
    const { data } = await admin.auth.getUser(token);
    const id = data.user?.id;
    if (!id) return Response.json({ error: "unauthorized" }, { status: 401, headers });
    return Response.json(await answer({ id, token, admin }), { headers });
  } catch (error) {
    console.error(`[${label}]`, error instanceof Error ? error.message : error);
    return Response.json({ error: "unavailable" }, { status: 502, headers });
  }
}
