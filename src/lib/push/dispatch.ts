import webPush from "web-push";
import { monthBudgetTotal, type BudgetRow } from "@/lib/budget-calc";
import { monthSummary } from "@/lib/month-summary";
import { reminderShouldNotifyAt } from "@/lib/reminder";
import { maxBudgetUsedPct, reminderNotificationCopy } from "@/lib/reminder-copy";
import { createAdminClient } from "@/lib/supabase/admin";
import { readMoneyRows } from "@/lib/supabase/money-rows";
import { allRowsOf, rowsOf } from "@/lib/supabase/rows";
import { zonedClock } from "@/lib/zoned-clock";
import { morningDigestLines } from "@/lib/push/digest";
import { isAppsOwner, readBackupStatus } from "@/lib/backup/read-status";
import { backupProblems, type AutoBackupStatus } from "@/lib/backup/status";

export type ReminderCronResult = {
  checked: number;
  sent: number;
  skipped: number;
  /** Expired push subscriptions removed. */
  gone: number;
  /** Users not handled because a query or every push failed. */
  failed: number;
  reason?: string;
};

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;

type PrefRow = {
  user_id: string;
  enabled: boolean;
  time: string;
  timezone: string;
  notified_on: string | null;
  dismissed_on: string | null;
};

type SubRow = {
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

type PushMessage = { title: string; body: string; url: string; tag: string };

type SendPush = (
  device: Pick<SubRow, "endpoint" | "p256dh" | "auth">,
  payload: string,
  options: { TTL: number; urgency: "high"; topic: string; timeout: number },
) => Promise<unknown>;

/** Test seam: the real cron always uses the service-role client and web-push. */
export type CronDeps = { admin: Admin; send: SendPush };

/** The evening tag is shared with the page and the service worker. */
export const EVENING_TAG = "ledger-daily-reminder";
/** Own tag, so the evening push no longer silently replaces the morning one. */
export const DIGEST_TAG = "record-morning-digest";
export const BACKUP_TAG = "record-backup-late";

/** Both messages are about today: a phone that was off must not get them tomorrow. */
const EVENING_TTL_SECONDS = 2 * 60 * 60;
const DIGEST_TTL_SECONDS = 12 * 60 * 60;

function configureVapid() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return false;
  webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:record@users.record",
    publicKey,
    privateKey,
  );
  return true;
}

/** Accounts write their push address themselves, so the server only calls real push services. */
const PUSH_SERVICES =
  /^https:\/\/(fcm\.googleapis\.com|[a-z0-9-]+\.google\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\//;
export const isPushAddress = (endpoint: string) => PUSH_SERVICES.test(endpoint);

function resolveDeps(deps?: CronDeps): CronDeps | "no-admin" | "no-vapid" {
  if (deps) return deps;
  const admin = createAdminClient();
  if (!admin) return "no-admin";
  if (!configureVapid()) return "no-vapid";
  return {
    admin,
    send: async (device, payload, options) => {
      if (!isPushAddress(device.endpoint)) throw new Error("not a push service");
      return webPush.sendNotification(
        { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
        payload,
        options,
      );
    },
  };
}

/** Push to every device of one user; expired subscriptions are removed. */
async function pushToDevices(
  { admin, send }: CronDeps,
  devices: readonly SubRow[],
  message: PushMessage,
  ttl: number,
) {
  let delivered = 0;
  let gone = 0;
  for (const device of devices) {
    try {
      await send(device, JSON.stringify(message), {
        TTL: ttl,
        urgency: "high",
        topic: message.tag,
        timeout: 10_000,
      });
      delivered += 1;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await admin.from("push_subscriptions").delete().eq("endpoint", device.endpoint);
        gone += 1;
      } else {
        console.warn("[cron] push failed", status ?? "no response");
      }
    }
  }
  return { delivered, gone };
}

export async function runReminderCron(
  now = new Date(),
  /** Taipei hour of this run (20/21/22): only users who picked that time. */
  slotHour?: number,
  injected?: CronDeps,
): Promise<ReminderCronResult> {
  const empty: ReminderCronResult = { checked: 0, sent: 0, skipped: 0, gone: 0, failed: 0 };
  const deps = resolveDeps(injected);
  if (typeof deps === "string") return { ...empty, reason: deps };
  const { admin } = deps;

  let rows: PrefRow[];
  const byUser = new Map<string, SubRow[]>();
  try {
    const prefs = await rowsOf<PrefRow>(
      admin
        .from("reminder_prefs")
        .select("user_id, enabled, time, timezone, notified_on, dismissed_on")
        .eq("enabled", true),
    );
    // The free plan's daily job can drift ±1h, so match the picked hour, not minutes.
    rows = prefs.filter(
      (pref) => slotHour === undefined || Number(String(pref.time).slice(0, 2)) === slotHour,
    );
    if (rows.length === 0) return empty;
    const subs = await rowsOf<SubRow>(
      admin.from("push_subscriptions").select("user_id, endpoint, p256dh, auth"),
    );
    for (const row of subs) {
      const list = byUser.get(row.user_id) ?? [];
      list.push(row);
      byUser.set(row.user_id, list);
    }
  } catch (error) {
    return { ...empty, reason: (error as Error).message };
  }

  const result = { ...empty, checked: rows.length };

  for (const pref of rows) {
    try {
      const devices = byUser.get(pref.user_id) ?? [];
      const clock = zonedClock(now, pref.timezone);
      const due = reminderShouldNotifyAt({
        enabled: pref.enabled,
        time: pref.time,
        lastEntryDate: null,
        notifiedOn: pref.notified_on,
        dismissedOn: pref.dismissed_on,
        dateKey: clock.dateKey,
        minutes: slotHour === undefined ? clock.minutes : 24 * 60,
      });
      // No device: skip before spending any query on this user.
      if (!due || devices.length === 0 || (await countToday(admin, pref.user_id, clock.dateKey)) > 0) {
        result.skipped += 1;
        continue;
      }

      const budgetUsedPct = await budgetUsedPctFor(admin, pref.user_id, clock.dateKey);
      const copy = reminderNotificationCopy({ todayCount: 0, budgetUsedPct });
      const { delivered, gone } = await pushToDevices(
        deps,
        devices,
        { title: copy.title, body: copy.body, url: "/#quick-add", tag: EVENING_TAG },
        EVENING_TTL_SECONDS,
      );
      result.gone += gone;
      if (delivered === 0) {
        if (gone === devices.length) result.skipped += 1;
        else result.failed += 1;
        continue;
      }

      result.sent += 1;
      await admin
        .from("reminder_prefs")
        .update({
          notified_on: clock.dateKey,
          updated_at: now.toISOString(),
        })
        .eq("user_id", pref.user_id);
    } catch (error) {
      // One user's failure must not stop the others.
      console.warn("[cron] reminder failed", (error as Error).message);
      result.failed += 1;
    }
  }

  return result;
}

async function countToday(admin: Admin, userId: string, dateKey: string) {
  const { count, error } = await admin
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("date", dateKey)
    .is("deleted_at", null)
    .neq("type", "transfer");
  // Unknown is not zero: do not claim 今天還沒記 when the count failed.
  if (error || count == null) throw new Error(error?.message || "count failed");
  return count;
}

/** This month's budget and spending counted as the app counts them; the ledger with the highest %. */
async function budgetUsedPctFor(admin: Admin, userId: string, today: string) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const budgets = await allRowsOf<BudgetRow & { book_id: string }>((from, to) =>
    admin
      .from("budgets")
      .select("book_id, year, month, category_id, amount, updated_at")
      .eq("user_id", userId)
      .lte("year", year)
      .is("deleted_at", null)
      .order("id")
      .range(from, to),
  );
  if (budgets.length === 0) return null;

  const [categories, expenses] = await Promise.all([
    rowsOf<{ id: string; book_id: string }>(
      admin
        .from("categories")
        .select("id, book_id")
        .eq("user_id", userId)
        .eq("kind", "expense")
        .is("deleted_at", null),
    ),
    allRowsOf<Row>((from, to) =>
      admin
        .from("transactions")
        .select(
          "id, book_id, type, amount, reimbursable_amount, reimbursement_status, splits, borrowed_from, borrowed_amount, borrowed_settled",
        )
        .eq("user_id", userId)
        .eq("type", "expense")
        .is("deleted_at", null)
        .gte("date", `${today.slice(0, 7)}-01`)
        .lte("date", today)
        .order("id")
        .range(from, to),
    ),
  ]);

  return maxBudgetUsedPct(
    [...new Set(budgets.map((row) => row.book_id))].map((bookId) => ({
      used: monthSummary(
        expenses
          .filter((row) => row.book_id === bookId)
          .map((row) => ({
            ...row,
            amount: Number(row.amount),
            reimbursable_amount: num(row.reimbursable_amount),
            borrowed_amount: num(row.borrowed_amount),
          })) as never,
      ).selfPay,
      budget: monthBudgetTotal({
        budgets: budgets
          .filter((row) => row.book_id === bookId)
          .map((row) => ({ ...row, amount: Number(row.amount) })),
        categoryIds: categories.filter((row) => row.book_id === bookId).map((row) => row.id),
        year,
        month,
      }),
    })),
  );
}

const num = (value: unknown) => (value == null ? value : Number(value));

type Row = Record<string, unknown>;

/**
 * Morning push (≈08:30 Taipei): one notification listing what to act on
 * today — 0050 buy day, VOO deposit / 確認實扣, card bill and due date.
 * Sent only to users with reminders on and a push device; quiet days send
 * nothing. Reads only stock rows and card-related rows per user.
 */
export async function runDigestCron(now = new Date(), injected?: CronDeps): Promise<ReminderCronResult> {
  const empty: ReminderCronResult = { checked: 0, sent: 0, skipped: 0, gone: 0, failed: 0 };
  const deps = resolveDeps(injected);
  if (typeof deps === "string") return { ...empty, reason: deps };
  const { admin } = deps;

  type DigestPref = { user_id: string; timezone: string; enabled: boolean; digest?: { stocks?: boolean; voo?: boolean; cards?: boolean } | null };
  let prefRows: DigestPref[];
  try {
    // select("*"): works before migration 031 adds the digest column.
    prefRows = await rowsOf<DigestPref>(admin.from("reminder_prefs").select("*"));
  } catch (error) {
    return { ...empty, reason: (error as Error).message };
  }
  const prefs = prefRows
    .map((row) => ({
      ...row,
      // No digest column yet: the old single switch meant every topic.
      options: row.digest
        ? { stocks: row.digest.stocks === true, voo: row.digest.voo === true, cards: row.digest.cards === true }
        : { stocks: row.enabled, voo: row.enabled, cards: row.enabled },
    }))
    .filter((row) => row.options.stocks || row.options.voo || row.options.cards);
  const result = { ...empty, checked: prefs.length };

  for (const pref of prefs) {
    try {
      const devices = await rowsOf<SubRow>(
        admin
          .from("push_subscriptions")
          .select("user_id, endpoint, p256dh, auth")
          .eq("user_id", pref.user_id),
      );
      if (devices.length === 0) {
        result.skipped += 1;
        continue;
      }
      const today = zonedClock(now, pref.timezone || "Asia/Taipei").dateKey;
      const lines = await digestLinesFor(admin, pref.user_id, today, pref.options);
      if (lines.length === 0) {
        result.skipped += 1;
        continue;
      }

      const { delivered, gone } = await pushToDevices(
        deps,
        devices,
        {
          title: lines.length === 1 ? "記帳本提醒" : `記帳本：今天 ${lines.length} 件事`,
          body: lines.map((line) => `・${line}`).join("\n"),
          url: "/",
          tag: DIGEST_TAG,
        },
        DIGEST_TTL_SECONDS,
      );
      result.gone += gone;
      if (delivered > 0) result.sent += 1;
      else if (gone === devices.length) result.skipped += 1;
      else result.failed += 1;
    } catch (error) {
      console.warn("[cron] digest failed", (error as Error).message);
      result.failed += 1;
    }
  }
  return result;
}

/**
 * Backups are saved early on Monday, so a missed one is late from Wednesday.
 * Looking on Wednesday and Thursday only gives two reminders a week, not seven.
 */
const BACKUP_CHECK_DAYS = [3, 4];

/** Tells the owner of the apps when a weekly backup stopped. Healthy weeks send nothing. */
export async function runBackupAlert(
  now = new Date(),
  injected?: CronDeps,
  isOwner = isAppsOwner,
  readStatus: (userId: string) => Promise<AutoBackupStatus> = readBackupStatus,
): Promise<ReminderCronResult> {
  const empty: ReminderCronResult = { checked: 0, sent: 0, skipped: 0, gone: 0, failed: 0 };
  const today = zonedClock(now, "Asia/Taipei").dateKey;
  if (!BACKUP_CHECK_DAYS.includes(new Date(`${today}T00:00:00Z`).getUTCDay())) return empty;
  const deps = resolveDeps(injected);
  if (typeof deps === "string") return { ...empty, reason: deps };
  try {
    const subs = await rowsOf<SubRow>(
      deps.admin.from("push_subscriptions").select("user_id, endpoint, p256dh, auth"),
    );
    const devices = subs.filter((row) => isOwner(row.user_id));
    if (devices.length === 0) return empty;
    const status = await readStatus(devices[0].user_id).catch(() => null);
    const problems = backupProblems(status, today);
    if (problems.length === 0) return { ...empty, checked: 1, skipped: 1 };
    const { delivered, gone } = await pushToDevices(
      deps,
      devices,
      {
        title: "自動備份好像停了",
        body: problems.map((line) => `・${line}`).join("\n"),
        url: "/backup",
        tag: BACKUP_TAG,
      },
      DIGEST_TTL_SECONDS,
    );
    return { ...empty, checked: 1, gone, sent: delivered > 0 ? 1 : 0, failed: delivered > 0 ? 0 : 1 };
  } catch (error) {
    console.warn("[cron] backup alert failed", (error as Error).message);
    return { ...empty, checked: 1, failed: 1 };
  }
}

async function digestLinesFor(
  admin: Admin,
  userId: string,
  today: string,
  options: { stocks: boolean; voo: boolean; cards: boolean },
) {
  const rows = await readMoneyRows(admin, userId, { cards: options.cards });
  return morningDigestLines({
    ...rows,
    today,
    holdings: rows.holdings.filter((row) => row.kind === "stock"),
    options,
  });
}
