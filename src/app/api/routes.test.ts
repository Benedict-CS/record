/** API routes against a stubbed fetch: no request leaves this process. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { DELETE as deleteAccount } from "./account/route";
import { GET as assetMonths } from "./assets/route";
import { GET as digestCron } from "./cron/digest/route";
import { GET as reminderCron } from "./cron/reminders/route";
import { GET as dividends } from "./dividends/tw/route";
import { GET as usDividends } from "./dividends/us/route";
import { GET as backupStatus } from "./backup/status/route";
import { GET as fx } from "./fx/usdtwd/route";
import { GET as tw } from "./quotes/tw/route";
import { GET as us } from "./quotes/us/route";
import { GET as stockCode, POST as stockTrades } from "./stock-app/route";
import { latestTwCloseDate } from "@/lib/quotes/market-close";
import { makeStockAppCode, readStockAppCode } from "@/lib/stock-app-code";

let calls: string[] = [];
function stub(answer: (url: string) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return answer(url);
  }) as typeof fetch;
}
const down = () => stub(() => { throw new Error("network down"); });
const get = (path: string) => new Request(`https://app.test${path}`);
const cache = (response: Response) => response.headers.get("cache-control") ?? "";
const csv = (codes: string[]) => [
  "日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數",
  ...codes.map((code) => `"1151216","${code}","名稱","1","1","84.10","86.50","82.05","86.50","1.5000","1"`),
].join("\r\n");

/** 股票練習本: who may read which trades. The database is a stub, like every other source here. */
async function stockAppTests() {
  const me = "aaaaaaaa-1111-4111-8111-111111111111";
  const secret = "test-secret-test-secret-test-secret";
  const post = (body: unknown) =>
    stockTrades(new Request("https://app.test/api/stock-app", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  const signedIn = (token?: string) =>
    stockCode(new Request("https://app.test/api/stock-app", token ? { headers: { authorization: `Bearer ${token}` } } : undefined));
  const rows: Record<string, unknown[]> = {
    books: [{ id: "b", currency: "TWD", deleted_at: null }],
    holdings: [{ id: "h", book_id: "b", kind: "stock", market: "TW", ticker: "0050", name: "x", amount: 100, shares: 1, cost_basis: 100, deleted_at: null }],
    stock_trades: [{ id: "t", holding_id: "h", action: "buy", trade_date: "2026-12-01", updated_at: "2026-12-01T00:00:00+00:00", shares: 1, price: 99, fee: 1, native_fee: 1, total_amount: 100, settlement_status: "settled", source_tx_id: null, deleted_at: null }],
    transactions: [],
  };
  const database = (broken = "") => stub((url) => {
    const { pathname } = new URL(url);
    if (pathname === "/auth/v1/user") return Response.json({ id: me, aud: "authenticated" });
    const table = pathname.replace("/rest/v1/", "");
    return table === broken ? Response.json({ message: "down" }, { status: 500 }) : Response.json(rows[table]);
  });

  // Not set up: closed, and nothing is asked.
  database();
  assert.equal((await post({ code: makeStockAppCode(me, secret) })).status, 503);
  assert.equal((await signedIn("session")).status, 503);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  process.env.NEXT_PUBLIC_STOCK_APP_URL = "https://stock.test/";
  process.env.STOCK_APP_SECRET = "too short";
  assert.equal((await post({ code: makeStockAppCode(me, "too short") })).status, 503);
  process.env.STOCK_APP_SECRET = secret;

  // Without a valid code nothing is read.
  for (const body of ["", "x", "null", "[]", {}, { code: "" }, { code: "A".repeat(48) }, { code: makeStockAppCode(me, `${secret}!`) },
    { code: makeStockAppCode(me, secret, Date.now() - 1000) }, " ".repeat(300) + JSON.stringify({ code: makeStockAppCode(me, secret) })]) {
    const refused = await post(body);
    assert.equal(refused.status, 401, JSON.stringify(body));
    assert.equal(refused.headers.get("access-control-allow-origin"), "https://stock.test", "the page must be able to tell why");
  }
  assert.equal((await signedIn()).status, 401);
  assert.equal(calls.length, 0);

  // Signed in: a code for a day. The stock app swaps it for a lasting one.
  let response = await signedIn("session");
  assert.equal(response.status, 200);
  assert.equal(cache(response), "private, no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), null, "other sites cannot read a code");
  const link = (await response.json()) as { code: string; expires_at: number };
  assert.ok(Math.abs(link.expires_at - Date.now() - 86_400_000) < 5000);
  assert.deepEqual(readStockAppCode(link.code, secret), { userId: me, temporary: true });
  calls = [];
  response = await post({ code: link.code });
  assert.equal(response.status, 200);
  assert.equal(cache(response), "private, no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), "https://stock.test");
  const { code: lasting, ...trades } = await response.json();
  assert.deepEqual(readStockAppCode(lasting, secret), { userId: me, temporary: false });
  assert.deepEqual(trades.stock_trades.map((row: { id: string }) => row.id), ["t"]);
  assert.equal(calls.length, 4);
  for (const url of calls) {
    const query = new URL(url).searchParams;
    assert.equal(query.get("user_id"), `eq.${me}`, "only rows of the code's own account");
    assert.equal(query.get("deleted_at"), "is.null");
    assert.ok(!query.get("select")?.includes("*"), "only the columns it needs");
  }

  // Later opens use the lasting code, and get no new one.
  assert.deepEqual(await (await post({ code: lasting })).json(), trades);

  // One table down: an error, never a shorter list.
  for (const table of Object.keys(rows)) {
    database(table);
    assert.equal((await post({ code: lasting })).status, 502, table);
  }
  down();
  assert.equal((await post({ code: lasting })).status, 502);
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
}

/** Month-end totals and account deletion: only for the signed-in account. */
async function accountTests() {
  const me = "aaaaaaaa-1111-4111-8111-111111111111";
  const names = ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "VERCEL_OIDC_TOKEN"];
  const saved = names.map((name) => [name, process.env[name]] as const);
  // No store to talk to, so every file call fails here. The made-up login keeps
  // the Blob library from asking this computer's Vercel CLI for a real one.
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  process.env.VERCEL_OIDC_TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString("base64url")}.x`;
  const assets = (query = "", token = "session") => assetMonths(new Request(`https://app.test/api/assets${query}`,
    token ? { headers: { authorization: `Bearer ${token}` } } : undefined));
  const remove = (token = "session") => deleteAccount(new Request("https://app.test/api/account",
    { method: "DELETE", ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) }));
  let seen: { path: string; authorization: string | null; apikey: string | null }[] = [];
  const database = (rpc: () => Response, user: () => Response = () => Response.json({ id: me, aud: "authenticated" })) => {
    seen = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const headers = new Headers(init?.headers);
      seen.push({ path, authorization: headers.get("authorization"), apikey: headers.get("apikey") });
      return path === "/auth/v1/user" ? user() : rpc();
    }) as typeof fetch;
  };
  const gone = () => new Response(null, { status: 204 });

  // Nobody signed in, or a server without its key: nothing is asked.
  database(gone);
  for (const run of [assets, remove] as const) {
    assert.equal((await (run === assets ? assets("", "") : remove(""))).status, 401);
    assert.equal((await run()).status, 503);
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  for (const query of ["?after=2026", "?after=2026-13", "?after=../../x", "?after=2026-12-31"]) {
    assert.equal((await assets(query)).status, 400, query);
  }
  assert.equal(seen.length, 0);

  // A session Supabase does not know.
  database(gone, () => Response.json({ message: "invalid JWT" }, { status: 401 }));
  assert.equal((await assets()).status, 401);
  assert.equal((await remove()).status, 401);
  assert.ok(seen.every((call) => call.path === "/auth/v1/user"), "nothing is deleted for an unknown session");

  // The store is not reachable: an error, never an empty history.
  database(gone);
  let response = await assets("?after=2026-12");
  assert.equal(response.status, 502);
  assert.equal(cache(response), "private, no-store");

  // Deleting runs as the person, never with the service key.
  response = await remove();
  assert.equal(response.status, 200);
  assert.equal(cache(response), "private, no-store");
  assert.deepEqual(await response.json(), { deleted: true, files: null }, "files that stay behind do not undo the deletion");
  const rpc = seen.filter((call) => call.path === "/rest/v1/rpc/delete_own_account");
  assert.deepEqual(rpc, [{ path: "/rest/v1/rpc/delete_own_account", authorization: "Bearer session", apikey: "anon-key" }]);
  assert.ok(seen.every((call) => /^\/(auth\/v1\/user|rest\/v1\/rpc\/delete_own_account)$/.test(call.path)), "nothing else was asked");

  // Supabase refuses: the page gets the reason, and the account is still there.
  database(() => Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 }));
  assert.deepEqual(await (await remove()).json(), { deleted: false, error: "PGRST202 Could not find the function" });

  // --- the two existing jobs keep the month end, and only on its days
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.CRON_SECRET = "cron-secret";
  const cron = async (run: typeof digestCron, path: string, now: string) => {
    mock.timers.enable({ apis: ["Date"], now: new Date(now) });
    try {
      const answer = await run(new Request(`https://app.test${path}`, { headers: { authorization: "Bearer cron-secret" } }));
      return ((await answer.json()) as { assets?: { month: string; reason?: string } }).assets ?? null;
    } finally {
      mock.timers.reset();
    }
  };
  const kept = { month: "2026-12", saved: 0, kept: 0, failed: 0, reason: "no-admin" };
  const lastEvening = "2026-12-31T22:20:00+08:00";
  assert.deepEqual(await cron(reminderCron, "/api/cron/reminders?slot=22", lastEvening), kept);
  assert.equal(await cron(reminderCron, "/api/cron/reminders?slot=21", lastEvening), null, "one of the three evening jobs");
  assert.equal(await cron(reminderCron, "/api/cron/reminders?slot=22", "2026-12-30T22:20:00+08:00"), null);
  assert.deepEqual(await cron(digestCron, "/api/cron/digest", "2027-01-01T08:40:00+08:00"), kept);
  assert.equal(await cron(digestCron, "/api/cron/digest", "2027-01-06T08:40:00+08:00"), null);
  assert.equal((await reminderCron(get("/api/cron/reminders?slot=22"))).status, 401);
  assert.equal((await digestCron(get("/api/cron/digest"))).status, 401);

  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function main() {
  // --- validation happens before any upstream call
  stub(() => Response.json({}));
  for (const path of ["", "?codes=", "?codes=0056,0050", "?codes=0050&x=1", "?codes=0050&live=2", "?codes=VOO", "?codes=0050,0050"]) {
    assert.equal((await tw(get(`/api/quotes/tw${path}`))).status, 400, path);
  }
  for (const path of ["", "?symbols=voo", "?symbols=VOO&t=1", "?symbols=VOO,QQQ"]) {
    assert.equal((await us(get(`/api/quotes/us${path}`))).status, 400, path);
  }
  assert.equal((await dividends(get("/api/dividends/tw?codes=0050&x=1"))).status, 400);
  for (const path of ["", "?symbols=voo", "?symbols=VOO&x=1", "?symbols=VOO,QQQ"]) {
    assert.equal((await usDividends(get(`/api/dividends/us${path}`))).status, 400, path);
  }
  assert.equal((await fx(get("/api/fx/usdtwd?x=1"))).status, 400);
  assert.equal((await backupStatus(get("/api/backup/status"))).status, 401);
  assert.equal(calls.length, 0);

  // --- 台股: website file, then the OpenAPI copy when it is down
  stub(() => new Response(csv(["0050", "0056"])));
  let response = await tw(get("/api/quotes/tw?codes=0050,0056"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quotes.length, 2);
  assert.match(cache(response), /s-maxage=/);
  assert.equal(calls.length, 1);

  stub((url) => url.includes("openapi.twse")
    ? Response.json([{ Date: "1151216", Code: "0050", Name: "x", ClosingPrice: "86.50", Change: "1.5" }])
    : new Response("<html>blocked</html>", { status: 403 }));
  response = await tw(get("/api/quotes/tw?codes=0050"));
  assert.equal((await response.json()).quotes[0].close, 86.5);

  // --- 上櫃: 櫃買中心 is asked only for what 證交所 does not list, and has its own copy to fall back to
  const otcTable = { tables: [{ date: "115/12/16", fields: ["代號", "名稱", "收盤 ", "漲跌"], data: [["6488", "環球晶", "578.00", "+4.00"]] }] };
  stub((url) => (url.includes("tpex") ? Response.json(otcTable) : new Response(csv(["0050"]))));
  response = await tw(get("/api/quotes/tw?codes=0050,6488"));
  assert.deepEqual((await response.json()).quotes.map((q: { code: string; close: number }) => [q.code, q.close]), [["0050", 86.5], ["6488", 578]]);
  assert.equal(calls.length, 2);
  assert.notEqual(cache(response), "public, s-maxage=300", "a complete answer");
  stub((url) => {
    if (url.includes("www.tpex.org.tw/openapi")) return Response.json([{ Date: "1151216", SecuritiesCompanyCode: "6488", CompanyName: "x", Close: "578.00", Change: "+4.00" }]);
    return url.includes("tpex") ? new Response("<html>", { status: 503 }) : url.includes("openapi") ? Response.json([]) : new Response(csv(["0050"]));
  });
  response = await tw(get("/api/quotes/tw?codes=0050,6488"));
  assert.equal((await response.json()).quotes[1].close, 578);
  // One exchange is still at an earlier day: asked again soon, whatever the other one has.
  const todayRoc = (iso: string) => `${Number(iso.slice(0, 4)) - 1911}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const newest = latestTwCloseDate();
  stub((url) => (url.includes("tpex") ? Response.json(otcTable) : new Response(csv(["0050"]).replaceAll("1151216", todayRoc(newest)))));
  response = await tw(get("/api/quotes/tw?codes=0050,6488"));
  assert.equal(cache(response), "public, s-maxage=600");

  // A code TWSE does not know: short shared cache, so it cannot hammer the source.
  stub((url) => (url.includes("openapi") ? Response.json([]) : new Response(csv(["0050"]))));
  response = await tw(get("/api/quotes/tw?codes=0050,9999"));
  assert.equal((await response.json()).quotes.length, 1);
  assert.equal(cache(response), "public, s-maxage=300");

  // --- 盤中 answer whose date is an earlier session is not live
  stub(() => Response.json({ msgArray: [{ c: "0050", n: "x", z: "86.5", y: "85", d: "20201216", t: "13:30:00" }] }));
  response = await tw(get("/api/quotes/tw?codes=0050&live=1"));
  const quote = (await response.json()).quotes[0];
  assert.equal(quote.date, "2020-12-16");
  assert.equal(quote.live, undefined);
  assert.equal(calls.length, 1);
  // A connection that never answers, or an error page: asked once more, not more often.
  const answer = Response.json({ msgArray: [{ c: "0050", n: "x", z: "-", y: "85", v: "9", d: "20201216", t: "10:00:05", trade: { z: "86", t: "10:00:01" } }] });
  for (const first of [() => { throw new DOMException("timeout", "TimeoutError"); }, () => new Response("<html>"), () => new Response("", { status: 503 })]) {
    stub(() => (calls.length === 1 ? first() : answer.clone()));
    response = await tw(get("/api/quotes/tw?codes=0050&live=1"));
    assert.equal((await response.json()).quotes[0].close, 86);
    assert.equal(calls.length, 2);
    stub(first);
    assert.equal((await tw(get("/api/quotes/tw?codes=0050&live=1"))).status, 502);
    assert.equal(calls.length, 2);
  }

  // --- 美股
  delete process.env.FINNHUB_API_KEY;
  assert.equal((await us(get("/api/quotes/us?symbols=VOO"))).status, 503);
  process.env.FINNHUB_API_KEY = "test-key";
  stub((url) => url.includes("QQQ")
    ? new Response("limit", { status: 429 })
    : Response.json({ c: 650, d: 1, dp: 0.2, t: Date.parse("2026-12-16T21:00:00Z") / 1000 }));
  response = await us(get("/api/quotes/us?symbols=QQQ,VOO"));
  assert.deepEqual((await response.json()).quotes.map((q: { code: string }) => q.code), ["VOO"]);
  assert.ok(calls.every((url) => !url.includes("test-key")), "the key must not be in a URL");
  stub(() => new Response("limit", { status: 429 }));
  response = await us(get("/api/quotes/us?symbols=VOO"));
  assert.equal(response.status, 502);
  assert.equal(cache(response), "");

  // --- 美股股利: a symbol that fails keeps the others, for a shorter time
  const chart = Response.json({ chart: { result: [{ meta: {}, events: { dividends: { a: { amount: 2.044, date: 1797863400 } } } }] } });
  stub((url) => (url.includes("QQQ") ? new Response("limit", { status: 429 }) : chart.clone()));
  response = await usDividends(get("/api/dividends/us?symbols=VOO"));
  assert.deepEqual((await response.json()).events, [{ code: "VOO", name: "VOO", exDate: "2026-12-21", cashDividend: 2.044 }]);
  assert.match(cache(response), /s-maxage=43200/);
  response = await usDividends(get("/api/dividends/us?symbols=QQQ,VOO"));
  assert.equal((await response.json()).events.length, 1);
  assert.equal(cache(response), "public, s-maxage=1800");

  // --- 台股股利: ETFs and stocks have a table each, only the one needed is asked; 櫃買中心 has one for both
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const roc = (iso: string) => [Number(iso.slice(0, 4)) - 1911, iso.slice(5, 7), iso.slice(8, 10)];
  const [year, month, day] = roc(soon);
  const etfTable = {
    fields: ["證券代號", "證券簡稱", "除息交易日", "收益分配基準日", "收益分配發放日", "收益分配金額 (每1受益權益單位)"],
    data: [["0050", "元大台灣50", `${year}年${month}月${day}日`, "", "", null], ["0050", "元大台灣50", "110年01月22日", "", "", "3.05"]],
  };
  const stockTable = [{ Date: `${year}${month}${day}`, Code: "2330", Name: "台積電", Exdividend: "息", CashDividend: "5.000000" }];
  const otcDividends = [
    { ExRrightsExDividendDate: `${year}${month}${day}`, SecuritiesCompanyCode: "00679B", CompanyName: "元大美債20年", ExRrightsExDividend: "除息", CashDividend: "0.30000000" },
  ];
  const tables = (...broken: string[]) => stub((url) => broken.some((part) => url.includes(part))
    ? new Response("<html>", { status: 200 })
    : Response.json(url.includes("tpex") ? otcDividends : url.includes("etfDiv") ? etfTable : stockTable));
  tables();
  response = await dividends(get("/api/dividends/tw?codes=0050"));
  assert.deepEqual((await response.json()).events, [{ code: "0050", name: "元大台灣50", exDate: soon, cashDividend: 0 }]);
  assert.match(cache(response), /s-maxage=21600/);
  assert.deepEqual(calls.map((url) => /tpex|etfDiv/.exec(url)?.[0]).sort(), ["etfDiv", "tpex"]);
  tables();
  response = await dividends(get("/api/dividends/tw?codes=0050,2330"));
  assert.deepEqual((await response.json()).events.map((e: { code: string }) => e.code).sort(), ["0050", "2330"]);
  assert.equal(calls.length, 3);
  tables();
  response = await dividends(get("/api/dividends/tw?codes=00679B"));
  assert.deepEqual((await response.json()).events, [{ code: "00679B", name: "元大美債20年", exDate: soon, cashDividend: 0.3, otc: true }]);
  // One table fails: the other still counts, for a shorter time. Nothing read: an error.
  tables("etfDiv");
  response = await dividends(get("/api/dividends/tw?codes=0050,2330"));
  const partly = await response.json();
  assert.deepEqual(partly.events.map((e: { code: string }) => e.code), ["2330"]);
  assert.equal(partly.complete, false, "the app must know that something is missing");
  assert.equal(cache(response), "public, s-maxage=1800");
  tables("etfDiv", "tpex");
  response = await dividends(get("/api/dividends/tw?codes=0050"));
  assert.equal(response.status, 502);
  assert.equal(cache(response), "");

  // --- 匯率: 國泰 uses the last close before today in Taipei (three readings of its app)
  const taipeiDay = (ago: number) =>
    new Date(Date.now() + 8 * 3_600_000 - ago * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
  const closes = (rows: [number, string][]) => stub((url) => url.includes("taifex")
    ? Response.json(rows.map(([ago, rate]) => ({ Date: taipeiDay(ago), "USD/NTD": rate })))
    : Response.json({ result: "success", rates: { TWD: 31.23456 } }));
  for (const [close, shown] of [["33.098", 33.01], ["33.096", 33.01], ["33.043", 32.96]] as const) {
    closes([[2, "33.5"], [1, close], [0, "32.5"]]);
    response = await fx(get("/api/fx/usdtwd"));
    assert.equal((await response.json()).rate, shown, `close ${close}`);
    assert.equal(calls.length, 1, "the fallback is not asked when 期交所 answers");
    const age = Number(/^public, s-maxage=(\d+)$/.exec(cache(response))?.[1]);
    assert.ok(age > 0 && age <= 10_800, "never kept past the day or 3h");
  }
  // Nothing usable from 期交所 (today only, stale feed, bad number): fall back.
  for (const rows of [[[0, "33.1"]], [[20, "33.1"]], [[1, "-"]], []] as [number, string][][]) {
    closes(rows);
    assert.equal((await (await fx(get("/api/fx/usdtwd"))).json()).rate, 31.1446);
  }
  // Out-of-range or failed data is an error, never a rate.
  stub(() => Response.json({ result: "success", rates: { TWD: 31.23456 }, time_last_update_unix: 1797379200 }));
  assert.equal((await (await fx(get("/api/fx/usdtwd"))).json()).rate, 31.1446, "market rate less the broker spread");
  stub(() => Response.json({ result: "success", rates: { TWD: 0.03 } }));
  assert.equal((await fx(get("/api/fx/usdtwd"))).status, 502);
  stub(() => new Response("not json"));
  assert.equal((await fx(get("/api/fx/usdtwd"))).status, 502);

  // --- everything down: 502 from every route, no throw
  down();
  for (const run of [
    tw(get("/api/quotes/tw?codes=0050")),
    tw(get("/api/quotes/tw?codes=0050&live=1")),
    us(get("/api/quotes/us?symbols=VOO")),
    fx(get("/api/fx/usdtwd")),
    dividends(get("/api/dividends/tw?codes=0050")),
    usDividends(get("/api/dividends/us?symbols=VOO")),
  ]) {
    assert.equal((await run).status, 502);
  }

  await stockAppTests();
  await accountTests();

  console.log("api route tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
