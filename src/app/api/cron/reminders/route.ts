import { runReminderCron } from "@/lib/push/dispatch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization");
  // Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. No query-string
  // secret: URLs end up in access logs.
  // No secret configured means no access: the x-vercel-cron header is spoofable.
  return Boolean(secret) && header === `Bearer ${secret}`;
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runReminderCron();
  const status = result.reason === "no-admin" || result.reason === "no-vapid" ? 503 : 200;
  return Response.json(result, { status });
}
