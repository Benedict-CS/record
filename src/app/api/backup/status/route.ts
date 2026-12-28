import { readBackupStatus } from "@/lib/backup/read-status";
import { forSignedIn } from "@/lib/supabase/signed-in";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;

/**
 * GET /api/backup/status (signed in) → when the weekly backup last saved this
 * account. The owner of the other apps (APPS_OWNER_ID, at
 * least the first 8 characters of the user id) also gets their dates.
 */
export async function GET(request: Request) {
  return forSignedIn(request, "backup-status", (user) => readBackupStatus(user.id));
}
