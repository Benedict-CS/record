import assert from "node:assert/strict";
import { cronAuthorized, cronStatus } from "./cron-auth";
import { BACKUP_TAG, DIGEST_TAG, EVENING_TAG, isPushAddress, runBackupAlert, runDigestCron, runReminderCron, type CronDeps } from "./dispatch";

type Row = Record<string, unknown>;

/** Enough of the Supabase query builder to run the cron against plain arrays. */
function fakeAdmin(tables: Record<string, Row[]>, failing: string[] = []) {
  const log = { queries: [] as string[], updates: [] as Row[], deleted: [] as unknown[] };
  const from = (table: string) => {
    log.queries.push(table);
    const filters: ((row: Row) => boolean)[] = [];
    let mode: "select" | "update" | "delete" = "select";
    let head = false;
    let range: [number, number] | null = null;
    const q = {
      select(_columns: string, options?: { head?: boolean }) {
        head = options?.head === true;
        return q;
      },
      update(values: Row) {
        mode = "update";
        log.updates.push(values);
        return q;
      },
      delete() {
        mode = "delete";
        return q;
      },
      eq(key: string, value: unknown) {
        if (mode === "delete") log.deleted.push(value);
        filters.push((row) => row[key] === value);
        return q;
      },
      neq(key: string, value: unknown) {
        filters.push((row) => row[key] !== value);
        return q;
      },
      is(key: string) {
        filters.push((row) => row[key] == null);
        return q;
      },
      gte(key: string, value: string | number) {
        filters.push((row) => (row[key] as string | number) >= value);
        return q;
      },
      lte(key: string, value: string | number) {
        filters.push((row) => (row[key] as string | number) <= value);
        return q;
      },
      or: () => q,
      order: () => q,
      range(start: number, end: number) {
        range = [start, end];
        return q;
      },
      then(resolve: (value: unknown) => unknown) {
        if (failing.includes(table)) return Promise.resolve(resolve({ data: null, count: null, error: { message: `${table} down` } }));
        const rows = (tables[table] ?? []).filter((row) => filters.every((test) => test(row)));
        // PostgREST never returns more than 1000 rows in one response.
        const page = (range ? rows.slice(range[0], range[1] + 1) : rows).slice(0, 1000);
        return Promise.resolve(resolve({ data: head ? null : page, count: rows.length, error: null }));
      },
    };
    return q;
  };
  return { admin: { from } as unknown as CronDeps["admin"], log };
}

const device = (user_id: string, endpoint: string) => ({ user_id, endpoint, p256dh: "p", auth: "a" });
const pref = (user_id: string, extra: Row = {}) => ({
  user_id, enabled: true, time: "21:00", timezone: "Asia/Taipei", notified_on: null, dismissed_on: null, ...extra,
});
const evening = new Date("2027-01-09T21:05:00+08:00");
const morning = new Date("2027-01-09T08:35:00+08:00");

async function main() {
  // --- cron auth
  const request = (authorization?: string) => new Request("https://x.test/api/cron/digest", { headers: authorization ? { authorization } : {} });
  assert.equal(cronAuthorized(request("Bearer s3cret"), "s3cret"), true);
  assert.equal(cronAuthorized(request("Bearer nope"), "s3cret"), false);
  assert.equal(cronAuthorized(request(), "s3cret"), false);
  assert.equal(cronAuthorized(request("Bearer undefined"), undefined), false);
  assert.equal(cronAuthorized(request("Bearer "), ""), false);
  assert.equal(cronStatus({ failed: 0 }), 200);
  assert.equal(cronStatus({ failed: 1 }), 500);
  assert.equal(cronStatus({ failed: 0, reason: "no-admin" }), 503);
  assert.equal(cronStatus({ failed: 0, reason: "timeout" }), 500);

  // --- an account writes its own push address: only push services are called
  for (const url of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://jmt17.google.com/fcm/send/abc",
    "https://web.push.apple.com/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-sg2p.notify.windows.com/w/?token=abc",
  ]) assert.equal(isPushAddress(url), true, url);
  for (const url of [
    "https://example.com/hook",
    "http://fcm.googleapis.com/abc",
    "https://fcm.googleapis.com.example.com/abc",
    "https://fcm.googleapis.com@example.com/abc",
    "https://example.com/#.push.apple.com/",
  ]) assert.equal(isPushAddress(url), false, url);

  // --- evening reminder: only the picked hour, not when something was recorded
  {
    const { admin, log } = fakeAdmin({
      reminder_prefs: [pref("a"), pref("b"), pref("c", { time: "22:00" }), pref("nodevice")],
      push_subscriptions: [device("a", "ea"), device("b", "eb"), device("c", "ec")],
      transactions: [{ id: 1, user_id: "b", date: "2027-01-09", type: "expense", deleted_at: null }],
    });
    const sent: { to: string; payload: Row; ttl: number }[] = [];
    const result = await runReminderCron(evening, 21, {
      admin,
      send: async (to, payload, options) => sent.push({ to: to.endpoint, payload: JSON.parse(payload), ttl: options.TTL }),
    });
    assert.deepEqual(result, { checked: 3, sent: 1, skipped: 2, gone: 0, failed: 0 });
    assert.deepEqual(sent.map((s) => s.to), ["ea"]);
    assert.equal(sent[0].payload.tag, EVENING_TAG);
    assert.ok(sent[0].ttl <= 3 * 3600, "an evening reminder must not arrive the next day");
    assert.equal(log.updates[0].notified_on, "2027-01-09");
  }

  // --- the evening push counts the budget as the app does: last year's amount
  // carried over, reimbursed money and future rows left out, highest ledger first
  {
    const row = (id: string, extra: Row) => ({ id, user_id: "a", book_id: "bk", deleted_at: null, ...extra });
    const spent = (id: string, date: string, amount: number, extra: Row = {}) =>
      row(id, { type: "expense", date, amount, ...extra });
    const annual = (id: string, category_id: string | null, amount: number, extra: Row = {}) =>
      row(id, { year: 2026, month: 0, category_id, amount, updated_at: "2026-11-01T00:00:00.000Z", ...extra });
    const body = async (tables: Record<string, Row[]>, failing: string[] = []) => {
      const { admin } = fakeAdmin({
        reminder_prefs: [pref("a")],
        push_subscriptions: [device("a", "ea")],
        categories: [row("food", { kind: "expense" }), row("gone", { kind: "expense", deleted_at: "2026-12-01" })],
        ...tables,
      }, failing);
      const sent: string[] = [];
      const result = await runReminderCron(evening, 21, {
        admin,
        send: async (_to, payload) => sent.push(JSON.parse(payload).body),
      });
      return sent[0] ?? `failed ${result.failed}`;
    };
    const transactions = [
      spent("1", "2027-01-02", 900, { reimbursable_amount: 100, reimbursement_status: "received" }),
      spent("2", "2026-12-31", 5000),
      spent("3", "2027-01-20", 5000),
      spent("4", "2027-01-05", 5000, { user_id: "b" }),
    ];
    assert.equal(await body({ transactions, budgets: [annual("b1", "food", 12000)] }), "今天 0 筆，本月預算已用 80%。");
    assert.equal(
      await body({ transactions, budgets: [annual("b1", "food", 12000), annual("b2", "gone", 90000)] }),
      "今天 0 筆，本月預算已用 80%。",
      "a deleted category adds nothing",
    );
    assert.equal(
      await body({ transactions, budgets: [annual("b1", "food", 12000), annual("b2", "food", 0, { year: 2027 })] }),
      "今天 0 筆。花十秒補上。",
      "cleared for this year",
    );
    assert.equal(
      await body({
        transactions: [...transactions, spent("5", "2027-01-05", 950, { book_id: "bk2" })],
        budgets: [annual("b1", "food", 12000), annual("b2", null, 12000, { book_id: "bk2" })],
      }),
      "今天 0 筆，本月預算已用 95%。",
      "the tighter ledger",
    );
    assert.equal(await body({ transactions }), "今天 0 筆。花十秒補上。");
    assert.equal(await body({ transactions, budgets: [annual("b1", "food", 12000)] }, ["categories"]), "failed 1");
  }

  // --- a failed count is not "nothing recorded today"
  {
    const { admin } = fakeAdmin({ reminder_prefs: [pref("a")], push_subscriptions: [device("a", "ea")] }, ["transactions"]);
    let pushes = 0;
    const result = await runReminderCron(evening, 21, { admin, send: async () => { pushes += 1; } });
    assert.equal(pushes, 0);
    assert.equal(result.failed, 1);
  }

  // --- expired devices are removed, the working one still gets the push
  {
    const { admin, log } = fakeAdmin({ reminder_prefs: [pref("a")], push_subscriptions: [device("a", "old"), device("a", "new")] });
    const result = await runReminderCron(evening, 21, {
      admin,
      send: async (to) => { if (to.endpoint === "old") throw Object.assign(new Error("gone"), { statusCode: 410 }); },
    });
    assert.equal(result.sent, 1);
    assert.equal(result.gone, 1);
    assert.deepEqual(log.deleted, ["old"]);
  }

  // --- a stopped backup: owner only, Wednesday and Thursday only
  {
    const { admin } = fakeAdmin({ push_subscriptions: [device("a", "ea"), device("b", "eb")] });
    const late = { record: "2026-12-28", apps: { sleep: "2027-01-04", health: "2027-01-04", workout: "2027-01-04" } };
    const sent: { to: string; payload: Row }[] = [];
    const run = (day: string, status: () => Promise<typeof late>) =>
      runBackupAlert(
        new Date(`${day}T08:35:00+08:00`),
        { admin, send: async (to, payload) => sent.push({ to: to.endpoint, payload: JSON.parse(payload) }) },
        (id) => id === "a",
        status,
      );
    assert.equal((await run("2027-01-05", async () => late)).checked, 0, "Tuesday: not yet");
    assert.equal((await run("2027-01-06", async () => ({ ...late, record: "2027-01-04" }))).skipped, 1);
    assert.equal(sent.length, 0);
    assert.equal((await run("2027-01-06", async () => late)).sent, 1);
    assert.deepEqual(sent.map((s) => s.to), ["ea"]);
    assert.equal(sent[0].payload.body, "・記帳本：最後一次是 12/28");
    assert.equal(sent[0].payload.tag, BACKUP_TAG);
    assert.equal((await run("2027-01-07", async () => { throw new Error("down"); })).sent, 1, "unknown is reported too");
  }

  // --- morning digest: the card bill counts rows past the first 1000
  const digestTables = {
    reminder_prefs: [pref("a", { digest: { stocks: true, voo: true, cards: true } })],
    push_subscriptions: [device("a", "ea")],
    books: [{ id: "bk", name: "台灣帳本", user_id: "a", deleted_at: null }],
    accounts: [{ id: "cc", user_id: "a", book_id: "bk", name: "卡", type: "credit", currency: "TWD", opening_balance: 0, sort_order: 0, deleted_at: null }],
    transactions: Array.from({ length: 1500 }, (_, i) => ({
      id: String(i).padStart(5, "0"), user_id: "a", book_id: "bk", type: "expense", amount: 10,
      account_id: "cc", transfer_account_id: null, date: "2027-01-03", deleted_at: null,
    })),
  };
  {
    const { admin } = fakeAdmin(digestTables);
    const sent: Row[] = [];
    const result = await runDigestCron(morning, { admin, send: async (_to, payload) => sent.push(JSON.parse(payload)) });
    assert.equal(result.sent, 1);
    assert.match(String(sent[0].body), /待繳 \$15,000/);
    assert.equal(sent[0].tag, DIGEST_TAG);
    assert.notEqual(DIGEST_TAG, EVENING_TAG);
  }

  // --- a failed read sends nothing rather than a wrong reminder
  {
    const { admin } = fakeAdmin(digestTables, ["stock_trades"]);
    let pushes = 0;
    const result = await runDigestCron(morning, { admin, send: async () => { pushes += 1; } });
    assert.equal(pushes, 0);
    assert.equal(result.failed, 1);
  }

  console.log("push dispatch tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
