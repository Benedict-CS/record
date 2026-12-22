import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. No query-string
 * secret (URLs end up in access logs), and no secret configured means no
 * access: the x-vercel-cron header is spoofable.
 */
export function cronAuthorized(request: Request, secret = process.env.CRON_SECRET): boolean {
  const header = request.headers.get("authorization");
  if (!secret || !header) return false;
  // Equal-length digests, so the comparison time says nothing about the secret.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/** 503 = not configured, 500 = a run that failed (shows red in the Vercel cron log). */
export function cronStatus(result: { reason?: string; failed: number }): number {
  if (result.reason === "no-admin" || result.reason === "no-vapid") return 503;
  return result.reason || result.failed > 0 ? 500 : 200;
}
