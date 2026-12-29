import assert from "node:assert/strict";
import {
  isTwEtfCode, keepKnownEvents, parseTpexExDividends, parseTwseEtfDividends, parseTwseExDividends, recordedExDates, sharesEntitled,
  TW_PAY_DELAY_DAYS, twseEtfDividendUrl, type ExDividendEvent,
} from "./twse-dividends";

// Shape of the real TWT48U_ALL response.
const rows = [
  { Date: "1160121", Code: "0050", Name: "元大台灣50", Exdividend: "息", CashDividend: "1.000000" },
  { Date: "1160116", Code: "0056", Name: "元大高股息", Exdividend: "息", CashDividend: "0.866000" },
  { Date: "1160120", Code: "2330", Name: "台積電", Exdividend: "息", CashDividend: "5.000000" },
  { Date: "1160122", Code: "9999", Name: "只除權", Exdividend: "權", CashDividend: "" },
];
const events = parseTwseExDividends(rows, ["0050", "0056", "9999"])!;
assert.deepEqual(events.map((e) => [e.code, e.exDate, e.cashDividend]), [
  ["0050", "2027-01-21", 1],
  ["0056", "2027-01-16", 0.866],
]);
assert.equal(parseTwseExDividends({}, ["0050"]), null, "another shape is a failure, not 「no dividends」");

// Shape of the real 上櫃除權除息預告表.
{
  const row = (day: string, code: string, kind: string, cash: string) =>
    ({ ExRrightsExDividendDate: day, SecuritiesCompanyCode: code, CompanyName: "名稱", ExRrightsExDividend: kind, CashDividend: cash });
  const table = [
    row("1160105", "5483", "除息", "2.80000000"),
    row("1160104", "00950B", "除息", "尚未公告"),
    row("1160104", "3265", "除權", "0.00000000"),
    row("1160106", "6561", "除息", "6.80000000"),
  ];
  assert.deepEqual(parseTpexExDividends(table, ["5483", "00950B", "3265"]), [
    { code: "5483", name: "名稱", exDate: "2027-01-05", cashDividend: 2.8, otc: true },
    { code: "00950B", name: "名稱", exDate: "2027-01-04", cashDividend: 0, otc: true },
  ]);
  assert.deepEqual(parseTpexExDividends([], ["5483"]), []);
  assert.equal(parseTpexExDividends({ message: "x" }, ["5483"]), null);
}

// Shape of the real 「ETF 分配收益」 answer (the amount is null until it is announced).
{
  const table = {
    status: "ok",
    fields: ["證券代號", "證券簡稱", "除息交易日", "收益分配基準日", "收益分配發放日", "收益分配金額 (每1受益權益單位)", "收益分配標準 (102年度起啟用)", "公告年度"],
    data: [
      ["0050", "元大台灣50", "116年01月21日", "116年01月27日", "116年02月11日", null, "…", "115"],
      ["0056", "元大高股息", "115年12月21日", "115年12月27日", "116年01月11日", "1.25", "…", "115"],
      ["0056", "元大高股息", "115年07月21日", "115年07月27日", "115年08月10日", "1.35", "…", "115"],
      ["00878", "國泰永續高股息", "116年01月05日", "", "", "0.4", "…", "115"],
      ["00900", "不在清單", "116年01月05日", "116年01月11日", "116年01月28日", "1", "…", "115"],
    ],
  };
  assert.deepEqual(parseTwseEtfDividends(table, ["0050", "0056", "00878"], "2026-10-10"), [
    { code: "0050", name: "元大台灣50", exDate: "2027-01-21", cashDividend: 0, payDate: "2027-02-11" },
    { code: "0056", name: "元大高股息", exDate: "2026-12-21", cashDividend: 1.25, payDate: "2027-01-11" },
    { code: "00878", name: "國泰永續高股息", exDate: "2027-01-05", cashDividend: 0.4 },
  ]);
  // No rows is an answer; another shape is not.
  assert.deepEqual(parseTwseEtfDividends({ ...table, data: [] }, ["0050"], "2026-10-10"), []);
  for (const body of [null, [], {}, { status: "ok" }, { ...table, fields: table.fields.slice(0, 5) }]) {
    assert.equal(parseTwseEtfDividends(body, ["0050"], "2026-10-10"), null);
  }
  assert.deepEqual(["0050", "006208", "00679B", "2330", "1101"].map(isTwEtfCode), [true, true, true, false, false]);
  assert.match(twseEtfDividendUrl("2026-10-10", "2027-03-19"), /startDate=20261010&endDate=20270319&/);
}

const trades = [
  { holding_id: "h", action: "buy", trade_date: "2026-12-08", shares: 50 },
  { holding_id: "h", action: "buy", trade_date: "2026-12-09", shares: 55 },
  { holding_id: "h", action: "sell", trade_date: "2026-12-11", shares: 55 },
  { holding_id: "h", action: "buy", trade_date: "2027-01-21", shares: 55 }, // on ex date: not entitled
  { holding_id: "h", action: "buy", trade_date: "2026-12-20", shares: 10, deleted_at: "x" },
  { holding_id: "other", action: "buy", trade_date: "2026-12-01", shares: 999 },
];
assert.equal(sharesEntitled(trades, "h", "2027-01-21"), 50);

// --- which notices are done
{
  // Real dates of a monthly ETF: the first money arrives after the next ex date.
  const monthly = [
    { exDate: "2026-03-03", payDate: "2026-03-27" },
    { exDate: "2026-03-18", payDate: "2026-04-15" },
  ];
  const done = (paid: string[]) => [...recordedExDates(monthly, paid, TW_PAY_DELAY_DAYS)].sort();
  assert.deepEqual(done([]), []);
  assert.deepEqual(done(["2026-03-27"]), ["2026-03-03"], "the newer dividend is still to come");
  assert.deepEqual(done(["2026-04-15"]), ["2026-03-18"], "the older one was never recorded");
  assert.deepEqual(done(["2026-04-15", "2026-03-27"]), ["2026-03-03", "2026-03-18"]);
  assert.deepEqual(done(["2026-04-20", "2026-04-20"]), ["2026-03-03", "2026-03-18"], "both recorded late, on one day");
  assert.deepEqual(done(["2026-03-05"]), ["2026-03-03"], "recorded before the money was there");
  assert.deepEqual(done(["2026-02-11"]), [], "an older dividend");
  // Without a pay date: about four weeks after the ex date.
  assert.deepEqual([...recordedExDates([{ exDate: "2026-07-01" }, { exDate: "2026-07-25" }], ["2026-07-30"], 28)], ["2026-07-01"]);
}

// --- what stays when a new answer arrives
{
  const event = (code: string, exDate: string): ExDividendEvent => ({ code, name: code, exDate, cashDividend: 1 });
  const today = "2027-01-15";
  const known = [event("0050", "2027-01-21"), event("0056", "2026-12-21"), event("2330", "2026-12-17"), event("2330", "2027-01-19")];
  const dates = (market: "TW" | "US", answer: { events: ExDividendEvent[]; complete?: boolean }) =>
    keepKnownEvents(known, answer, market, today).map((row) => `${row.code} ${row.exDate.slice(5)}`);
  // The exchange moved 0050 to the 22nd: one notice, not two. The stock already ex stays.
  assert.deepEqual(dates("TW", { complete: true, events: [event("0050", "2027-01-22"), event("0056", "2026-12-21")] }),
    ["2330 12-17", "0056 12-21", "0050 01-22"]);
  // Part of the answer is missing: nothing known is dropped.
  assert.equal(dates("TW", { complete: false, events: [] }).length, 4);
  assert.equal(dates("US", { complete: true, events: [] }).length, 0);
  // 櫃買中心 drops its ETFs from the list too, weeks before the money arrives.
  const otc = [{ ...event("00679B", "2026-12-21"), otc: true as const }, { ...event("00679B", "2027-02-20"), otc: true as const }];
  assert.deepEqual(
    keepKnownEvents(otc, { complete: true, events: [] }, "TW", today).map((row) => row.exDate),
    ["2026-12-21"],
    "a date still to come that is gone was cancelled",
  );
}

console.log("twse dividend tests passed");
