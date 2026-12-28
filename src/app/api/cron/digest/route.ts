import { cronAuthorized, cronStatus } from "@/lib/push/cron-auth";
import { runBackupAlert, runDigestCron } from "@/lib/push/dispatch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const [result, backup] = await Promise.all([runDigestCron(), runBackupAlert()]);
  return Response.json(
    { ...result, backup },
    { status: Math.max(cronStatus(result), cronStatus(backup)) },
  );
}
