import webPush from "web-push";
import { reminderShouldNotifyAt } from "@/lib/reminder";
import { reminderNotificationCopy } from "@/lib/reminder-copy";
import { createAdminClient } from "@/lib/supabase/admin";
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

/** PostgREST returns at most 1000 rows per request. */
const PAGE_SIZE = 1000;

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

function resolveDeps(deps?: CronDeps): CronDeps | "no-admin" | "no-vapid" {
  if (deps) return deps;
  const admin = createAdminClient();
  if (!admin) return "no-admin";
  if (!configureVapid()) return "no-vapid";
  return {
    admin,
    send: (device, payload, options) =>
      webPush.sendNotification(
        { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
        payload,
        options,
      ),
  };
}

/** Rows of a query, or a throw: a failed read must never look like "no rows". */
async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

/** Every page of a query. `page` must apply a stable order and the given range. */
async function allRowsOf<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const next = await rowsOf<T>(page(rows.length, rows.length + PAGE_SIZE - 1));
    rows.push(...next);
    if (next.length < PAGE_SIZE) return rows;
  }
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

      const budgetUsedPct = await budgetUsedPctFor(admin, pref.user_id, clock.year, clock.month);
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

async function budgetUsedPctFor(admin: Admin, userId: string, year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const endMonth = month === 12 ? 1 : month + 1;
  const endYear = month === 12 ? year + 1 : year;
  const end = `${endYear}-${String(endMonth).padStart(2, "0")}-01`;

  const rows = await rowsOf<{ book_id: string | null; amount: number }>(
    admin
      .from("budgets")
      .select("book_id, amount")
      .eq("user_id", userId)
      .eq("year", year)
      .eq("month", month)
      .is("category_id", null)
      .is("deleted_at", null),
  );
  if (rows.length === 0) return null;

  const expenses = await allRowsOf<{ book_id: string | null; amount: number }>((from, to) =>
    admin
      .from("transactions")
      .select("book_id, amount")
      .eq("user_id", userId)
      .eq("type", "expense")
      .is("deleted_at", null)
      .gte("date", start)
      .lt("date", end)
      .order("id")
      .range(from, to),
  );

  const usedByBook = new Map<string, number>();
  for (const row of expenses) {
    const key = row.book_id ?? "";
    usedByBook.set(key, (usedByBook.get(key) ?? 0) + Number(row.amount ?? 0));
  }

  let max: number | null = null;
  for (const budget of rows) {
    const used = usedByBook.get(budget.book_id ?? "") ?? 0;
    const amount = Number(budget.amount ?? 0);
    if (!(amount > 0)) continue;
    const pct = Math.round((used / amount) * 100);
    if (max == null || pct > max) max = pct;
  }
  return max;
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
  const [books, holdings, trades, accounts] = await Promise.all([
    rowsOf<Row>(admin.from("books").select("id, name, deleted_at").eq("user_id", userId).is("deleted_at", null)),
    rowsOf<Row>(admin.from("holdings").select("*").eq("user_id", userId).eq("kind", "stock").is("deleted_at", null)),
    allRowsOf<Row>((from, to) =>
      admin.from("stock_trades").select("*").eq("user_id", userId).is("deleted_at", null).order("id").range(from, to),
    ),
    rowsOf<Row>(admin.from("accounts").select("*").eq("user_id", userId).eq("type", "credit").is("deleted_at", null)),
  ]);
  let cardRows: Row[] = [];
  if (options.cards && accounts.length > 0) {
    const list = accounts.map((row) => row.id as string).join(",");
    // The unpaid bill is a running total, so it needs every card row, not the first 1000.
    cardRows = await allRowsOf<Row>((from, to) =>
      admin
        .from("transactions")
        .select("id, book_id, type, amount, account_id, transfer_account_id, date, deleted_at, borrowed_from, borrowed_settled")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .or(`account_id.in.(${list}),transfer_account_id.in.(${list})`)
        .order("id")
        .range(from, to),
    );
  }
  return morningDigestLines({
    today,
    books: books as never,
    holdings: holdings.map((row) => ({ ...row, shares: num(row.shares), market_price: num(row.market_price) })) as never,
    trades: trades.map((row) => ({
      ...row,
      shares: num(row.shares),
      price: num(row.price),
      total_amount: num(row.total_amount),
    })) as never,
    accounts: accounts.map((row) => ({
      ...row,
      opening_balance: Number(row.opening_balance ?? 0),
      card_unbilled_amount: num(row.card_unbilled_amount),
    })) as never,
    cardTransactions: cardRows.map((row) => ({ ...row, amount: Number(row.amount) })) as never,
    options,
  });
}
