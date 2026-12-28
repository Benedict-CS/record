import { recordMonthEnd } from "@/lib/assets/server";
import { cronAuthorized, cronStatus } from "@/lib/push/cron-auth";
import { runBackupAlert, runDigestCron } from "@/lib/push/dispatch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // On the first mornings of a month recordMonthEnd() fills in what the evening run missed.
  const [result, backup, assets] = await Promise.all([runDigestCron(), runBackupAlert(), recordMonthEnd()]);
  return Response.json(
    { ...result, backup, ...(assets.month ? { assets } : {}) },
    { status: Math.max(cronStatus(result), cronStatus(backup), cronStatus(assets)) },
  );
}
