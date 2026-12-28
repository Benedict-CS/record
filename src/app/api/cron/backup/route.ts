import { runWeeklyBackup } from "@/lib/backup/weekly";
import { cronAuthorized } from "@/lib/push/cron-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** Weekly copy of every ledger to private Vercel Blob storage. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return Response.json(await runWeeklyBackup());
  } catch (error) {
    console.error("[weekly-backup]", error instanceof Error ? error.message : error);
    return Response.json({ error: "backup failed" }, { status: 500 });
  }
}
