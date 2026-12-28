/** API routes against a stubbed fetch: no request leaves this process. */
import assert from "node:assert/strict";
import { GET as dividends } from "./dividends/tw/route";
import { GET as usDividends } from "./dividends/us/route";
import { GET as backupStatus } from "./backup/status/route";
import { GET as fx } from "./fx/usdtwd/route";
import { GET as tw } from "./quotes/tw/route";
import { GET as us } from "./quotes/us/route";
import { GET as stockCode, POST as stockTrades } from "./stock-app/route";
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

  stub((url) => url.includes("openapi")
    ? Response.json([{ Date: "1151216", Code: "0050", Name: "x", ClosingPrice: "86.50", Change: "1.5" }])
    : new Response("<html>blocked</html>", { status: 403 }));
  response = await tw(get("/api/quotes/tw?codes=0050"));
  assert.equal((await response.json()).quotes[0].close, 86.5);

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

  console.log("api route tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
