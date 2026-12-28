import { createClient } from "@supabase/supabase-js";
import { removeAccountFiles } from "@/lib/assets/server";
import { forSignedIn } from "@/lib/supabase/signed-in";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * DELETE /api/account (signed in) → removes the account and its ledger, then
 * its files outside Supabase (weekly backups, month-end totals). In that order,
 * so a deletion that fails takes nothing with it.
 */
export async function DELETE(request: Request) {
  return forSignedIn(request, "delete-account", async ({ id, token }) => {
    // As the person, not as admin: the function deletes auth.uid().
    const own = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      },
    );
    const { error } = await own.rpc("delete_own_account");
    if (error) return { deleted: false, error: `${error.code ?? ""} ${error.message ?? ""}`.trim() };
    // Tried twice: once the account is gone nobody can ask for this again.
    const files = await removeAccountFiles(id)
      .catch(() => removeAccountFiles(id))
      .catch((reason: unknown) => {
        console.error("[delete-account] files", reason instanceof Error ? reason.message : reason);
        return null;
      });
    return { deleted: true, files };
  });
}
