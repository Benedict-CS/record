import { cronAuthorized, cronStatus } from "@/lib/push/cron-auth";
import { runReminderCron } from "@/lib/push/dispatch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // ?slot=20|21|22: one daily job per evening time the user can pick.
  const slot = Number(new URL(request.url).searchParams.get("slot"));
  const result = await runReminderCron(new Date(), [20, 21, 22].includes(slot) ? slot : undefined);
  return Response.json(result, { status: cronStatus(result) });
}
