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
  // ?slot=20|21|22: one daily job per evening time the user can pick.
  const slot = Number(new URL(request.url).searchParams.get("slot"));
  const result = await runReminderCron(new Date(), [20, 21, 22].includes(slot) ? slot : undefined);
  const status = result.reason === "no-admin" || result.reason === "no-vapid" ? 503 : 200;
  return Response.json(result, { status });
}
