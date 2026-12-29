import assert from "node:assert/strict";
import { normaliseTwCodes, parseTpexDayAll, parseTwseCsv, parseTwseLive, parseTwseRows, rocDateToIso } from "./twse";

assert.equal(rocDateToIso("1151215"), "2026-12-15");
assert.equal(rocDateToIso("991231"), "2010-12-31");
assert.equal(rocDateToIso("bad"), null);

assert.deepEqual(normaliseTwCodes("0050, 0056,0050,VOO,00679b,;drop"), ["0050", "0056", "00679B"]);

// Shape of the real STOCK_DAY_ALL response (12/15 close).
const rows = [
  { Date: "1151215", Code: "0050", Name: "元大台灣50", ClosingPrice: "85.00", Change: "-2.0500" },
  { Date: "1151215", Code: "0056", Name: "元大高股息", ClosingPrice: "43.30", Change: "-1.2200" },
  { Date: "1151215", Code: "2330", Name: "台積電", ClosingPrice: "1,450.00", Change: "10.0000" },
  { Date: "1151215", Code: "9999", Name: "停牌", ClosingPrice: "", Change: "" },
];
const quotes = parseTwseRows(rows, ["0050", "0056", "9999"]);
assert.equal(quotes.length, 2);
assert.deepEqual(
  { code: quotes[0].code, date: quotes[0].date, close: quotes[0].close, change: quotes[0].change },
  { code: "0050", date: "2026-12-15", close: 85, change: -2.05 },
);
assert.ok(Math.abs(quotes[0].changePct - (-2.05 / 87.05) * 100) < 1e-9);
assert.equal(parseTwseRows(rows, ["2330"])[0].close, 1450);
assert.deepEqual(parseTwseRows(null, ["0050"]), []);

console.log("twse quote tests passed");

// Website CSV export (same day's close, earlier than the OpenAPI copy).
{
  const csv = [
    "日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數",
    '"1151216","0050","元大台灣50","279012288","23462720669","84.10","86.50","82.05","86.50","1.5000","297594"',
    '"1151216","0056","元大高股息","76322182","3238909532","42.64","44.17","41.44","44.17","0.8700","69305"',
    '"1151216","2330","台積電","1","1","1,440.00","1,460.00","1,430.00","1,450.00","-5.0000","1"',
    "",
  ].join("\r\n");
  const fromCsv = parseTwseRows(parseTwseCsv(csv), ["0050", "0056", "2330"]);
  assert.deepEqual(fromCsv.map((q) => [q.code, q.date, q.close, q.change]), [
    ["0050", "2026-12-16", 86.5, 1.5],
    ["0056", "2026-12-16", 44.17, 0.87],
    ["2330", "2026-12-16", 1450, -5],
  ]);
  assert.deepEqual(parseTwseCsv("not a csv"), []);
  console.log("twse csv tests passed");
}

// 櫃買中心: the website's table and its OpenAPI copy (12/29 close, shapes of the real answers).
{
  const table = {
    date: "20261229",
    stat: "ok",
    tables: [{
      title: "上櫃股票每日收盤行情(不含定價)",
      date: "115/12/29",
      fields: ["代號", "名稱", "收盤 ", "漲跌", "開盤 ", "最高 ", "最低"],
      data: [
        ["00679B", "元大美債20年", "26.08", "-0.17", "26.21", "26.24", "26.07"],
        ["5274", "信驊", "9,995.00", "+390.00", "9,700.00", "10,150.00", "9,700.00"],
        ["6488", "環球晶", "578.00", "除息", "551.00", "578.00", "548.00"],
        ["2947", "沒有成交", "----", "---", "----", "----", "----"],
      ],
    }],
  };
  const codes = ["00679B", "5274", "6488", "2947"];
  const wanted = [
    ["00679B", "2026-12-29", 26.08, -0.17],
    ["5274", "2026-12-29", 9995, 390],
    // No change against yesterday is given on an ex-dividend day.
    ["6488", "2026-12-29", 578, 0],
  ];
  const read = (body: unknown) => parseTwseRows(parseTpexDayAll(body), codes).map((q) => [q.code, q.date, q.close, q.change]);
  assert.deepEqual(read(table), wanted);
  assert.deepEqual(
    read(table.tables[0].data.map(([code, name, close, change]) => ({
      Date: "1151229", SecuritiesCompanyCode: code, CompanyName: name, Close: close.replace(",", ""), Change: change,
    }))),
    wanted,
  );
  // A holiday, an error page, another shape: nothing, never a wrong price.
  for (const body of [{ stat: "ok", tables: [{ date: "115/12/27", fields: table.tables[0].fields, data: [] }] }, { tables: [] }, { tables: [{ fields: ["x"], data: [["6488"]] }] }, [null], null, "x"]) {
    assert.deepEqual(read(body), []);
  }
  console.log("tpex quote tests passed");
}

// Live answers (getStockInfo.jsp).
{
  const live = (fields: Record<string, unknown>) =>
    parseTwseLive({ msgArray: [{ c: "0050", n: "元大台灣50", d: "20261215", t: "10:05:30", y: "100.0000", v: "1200", ...fields }] }, ["0050"]);
  const trade = { z: "101.5000", t: "10:04:58", v: 1 };

  // A trade in this very snapshot wins.
  assert.deepEqual(live({ z: "102.0000", trade }), [
    { code: "0050", name: "元大台灣50", date: "2026-12-15", close: 102, change: 2, changePct: 2, live: true, time: "10:05" },
  ]);
  // None in this snapshot: the last trade, with its own time.
  assert.deepEqual(live({ z: "-", trade }), [
    { code: "0050", name: "元大台灣50", date: "2026-12-15", close: 101.5, change: 1.5, changePct: 1.5, live: true, time: "10:04" },
  ]);
  // Nothing traded yet today: an older trade is not a price of today.
  assert.deepEqual(live({ z: "-", v: "0", trade }), []);
  assert.deepEqual(live({ z: "-", v: "-", trade }), []);
  // No trade at all, or not in the expected shape.
  assert.deepEqual(live({ z: "-" }), []);
  assert.deepEqual(live({ z: "-", trade: null }), []);
  assert.deepEqual(live({ z: "-", trade: { z: "-", t: "-" } }), []);
  assert.deepEqual(live({ z: "102.0000", d: "" }), []);
  assert.deepEqual(parseTwseLive(null, ["0050"]), []);
  // Both markets are asked, the wrong one comes back empty.
  assert.deepEqual(
    parseTwseLive({ msgArray: [{}, { c: "6488", d: "20261215", z: "-", v: "5", y: "50", trade }, { c: "0050", d: "20261215", z: "9" }] }, ["6488"])
      .map((q) => [q.code, q.close]),
    [["6488", 101.5]],
  );
  console.log("twse live tests passed");
}
