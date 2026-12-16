import webPush from "web-push";
import { reminderShouldNotifyAt } from "@/lib/reminder";
import { reminderNotificationCopy } from "@/lib/reminder-copy";
import { createAdminClient } from "@/lib/supabase/admin";
import { zonedClock } from "@/lib/zoned-clock";
import { morningDigestLines } from "@/lib/push/digest";

export type ReminderCronResult = {
  checked: number;
  sent: number;
  skipped: number;
  gone: number;
  reason?: string;
};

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

export async function runReminderCron(
  now = new Date(),
  /** Taipei hour of this run (20/21/22): only users who picked that time. */
  slotHour?: number,
): Promise<ReminderCronResult> {
  const empty: ReminderCronResult = { checked: 0, sent: 0, skipped: 0, gone: 0 };
  const admin = createAdminClient();
  if (!admin) return { ...empty, reason: "no-admin" };
  if (!configureVapid()) return { ...empty, reason: "no-vapid" };

  const { data: prefs, error: prefError } = await admin
    .from("reminder_prefs")
    .select("user_id, enabled, time, timezone, notified_on, dismissed_on")
    .eq("enabled", true);
  if (prefError) return { ...empty, reason: prefError.message };
  // The free plan's daily job can drift ±1h, so match the picked hour, not minutes.
  const rows = ((prefs ?? []) as PrefRow[]).filter(
    (pref) => slotHour === undefined || Number(String(pref.time).slice(0, 2)) === slotHour,
  );
  if (rows.length === 0) return empty;

  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("user_id, endpoint, p256dh, auth");
  const byUser = new Map<string, SubRow[]>();
  for (const row of (subs ?? []) as SubRow[]) {
    const list = byUser.get(row.user_id) ?? [];
    list.push(row);
    byUser.set(row.user_id, list);
  }

  const result = { ...empty, checked: rows.length };

  for (const pref of rows) {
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
    if (!due) {
      result.skipped += 1;
      continue;
    }

    const todayCount = await countToday(admin, pref.user_id, clock.dateKey);
    if (todayCount > 0) {
      result.skipped += 1;
      continue;
    }

    const budgetUsedPct = await budgetUsedPctFor(
      admin,
      pref.user_id,
      clock.year,
      clock.month,
    );
    const copy = reminderNotificationCopy({ todayCount, budgetUsedPct });
    const devices = byUser.get(pref.user_id) ?? [];
    if (devices.length === 0) {
      result.skipped += 1;
      continue;
    }

    let delivered = 0;
    for (const device of devices) {
      try {
        await webPush.sendNotification(
          {
            endpoint: device.endpoint,
            keys: { p256dh: device.p256dh, auth: device.auth },
          },
          JSON.stringify({
            title: copy.title,
            body: copy.body,
            url: "/#quick-add",
          }),
        );
        delivered += 1;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await admin
            .from("push_subscriptions")
            .delete()
            .eq("endpoint", device.endpoint);
          result.gone += 1;
        }
      }
    }

    if (delivered === 0) {
      result.skipped += 1;
      continue;
    }

    await admin
      .from("reminder_prefs")
      .update({
        notified_on: clock.dateKey,
        updated_at: now.toISOString(),
      })
      .eq("user_id", pref.user_id);
    result.sent += 1;
  }

  return result;
}

async function countToday(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  userId: string,
  dateKey: string,
) {
  const { count } = await admin
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("date", dateKey)
    .is("deleted_at", null)
    .neq("type", "transfer");
  return count ?? 0;
}

async function budgetUsedPctFor(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  userId: string,
  year: number,
  month: number,
) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const endMonth = month === 12 ? 1 : month + 1;
  const endYear = month === 12 ? year + 1 : year;
  const end = `${endYear}-${String(endMonth).padStart(2, "0")}-01`;

  const { data: budgets } = await admin
    .from("budgets")
    .select("book_id, amount")
    .eq("user_id", userId)
    .eq("year", year)
    .eq("month", month)
    .is("category_id", null)
    .is("deleted_at", null);

  const rows = (budgets ?? []) as { book_id: string | null; amount: number }[];
  if (rows.length === 0) return null;

  const { data: expenses } = await admin
    .from("transactions")
    .select("book_id, amount")
    .eq("user_id", userId)
    .eq("type", "expense")
    .is("deleted_at", null)
    .gte("date", start)
    .lt("date", end);

  const usedByBook = new Map<string, number>();
  for (const row of (expenses ?? []) as { book_id: string | null; amount: number }[]) {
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

/**
 * Morning push (≈08:30 Taipei): one notification listing what to act on
 * today — 0050 buy day, VOO deposit / 確認實扣, card bill and due date.
 * Sent only to users with reminders on and a push device; quiet days send
 * nothing. Reads only stock rows and card-related rows per user.
 */
export async function runDigestCron(now = new Date()): Promise<ReminderCronResult> {
  const empty: ReminderCronResult = { checked: 0, sent: 0, skipped: 0, gone: 0 };
  const admin = createAdminClient();
  if (!admin) return { ...empty, reason: "no-admin" };
  if (!configureVapid()) return { ...empty, reason: "no-vapid" };

  // select("*"): works before migration 031 adds the digest column.
  const { data: prefRows, error } = await admin.from("reminder_prefs").select("*");
  if (error) return { ...empty, reason: error.message };
  type DigestPref = { user_id: string; timezone: string; enabled: boolean; digest?: { stocks?: boolean; voo?: boolean; cards?: boolean } | null };
  const prefs = ((prefRows ?? []) as DigestPref[])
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
    const { data: devices } = await admin
      .from("push_subscriptions")
      .select("user_id, endpoint, p256dh, auth")
      .eq("user_id", pref.user_id);
    if (!devices?.length) {
      result.skipped += 1;
      continue;
    }
    const today = zonedClock(now, pref.timezone || "Asia/Taipei").dateKey;
    const [books, holdings, trades, accounts] = await Promise.all([
      admin.from("books").select("id, name, deleted_at").eq("user_id", pref.user_id).is("deleted_at", null),
      admin.from("holdings").select("*").eq("user_id", pref.user_id).eq("kind", "stock").is("deleted_at", null),
      admin.from("stock_trades").select("*").eq("user_id", pref.user_id).is("deleted_at", null),
      admin.from("accounts").select("*").eq("user_id", pref.user_id).eq("type", "credit").is("deleted_at", null),
    ]);
    const creditIds = (accounts.data ?? []).map((row) => row.id as string);
    let cardRows: Record<string, unknown>[] = [];
    if (creditIds.length > 0) {
      const list = creditIds.join(",");
      const { data } = await admin
        .from("transactions")
        .select("id, book_id, type, amount, account_id, transfer_account_id, date, deleted_at, borrowed_from, borrowed_settled")
        .eq("user_id", pref.user_id)
        .is("deleted_at", null)
        .or(`account_id.in.(${list}),transfer_account_id.in.(${list})`);
      cardRows = data ?? [];
    }
    const lines = morningDigestLines({
      today,
      books: (books.data ?? []) as never,
      holdings: (holdings.data ?? []).map((row) => ({ ...row, shares: num(row.shares), market_price: num(row.market_price) })) as never,
      trades: (trades.data ?? []).map((row) => ({
        ...row,
        shares: num(row.shares),
        price: num(row.price),
        total_amount: num(row.total_amount),
      })) as never,
      accounts: (accounts.data ?? []).map((row) => ({
        ...row,
        opening_balance: Number(row.opening_balance ?? 0),
        card_unbilled_amount: num(row.card_unbilled_amount),
      })) as never,
      cardTransactions: cardRows.map((row) => ({ ...row, amount: Number(row.amount) })) as never,
      options: pref.options,
    });
    if (lines.length === 0) {
      result.skipped += 1;
      continue;
    }

    let delivered = 0;
    for (const device of devices as SubRow[]) {
      try {
        await webPush.sendNotification(
          { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
          JSON.stringify({
            title: lines.length === 1 ? "記帳本提醒" : `記帳本：今天 ${lines.length} 件事`,
            body: lines.map((line) => `・${line}`).join("\n"),
            url: "/",
          }),
        );
        delivered += 1;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await admin.from("push_subscriptions").delete().eq("endpoint", device.endpoint);
          result.gone += 1;
        }
      }
    }
    if (delivered > 0) result.sent += 1;
    else result.skipped += 1;
  }
  return result;
}
