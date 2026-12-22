import {
  axisAmount,
  dateRangeSeries,
  fromFirstRecord,
  monthDailySeries,
  withoutFuture,
} from "./report-trend";

function equal(actual: unknown, expected: unknown, label: string) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
}

const today = "2026-12-23";
const daily = [
  { date: "2026-12-01", income: 0, expense: 100 },
  { date: "2026-12-20", income: 50, expense: 0 },
];

// Empty days stay on the axis, so distances between points are real.
const range = dateRangeSeries(daily, "2026-12-01", "2026-12-20", today);
equal(range.length, 20, "one point per day");
equal(range.map((p) => p.expense).slice(0, 3), [100, 0, 0], "gaps are zero");
equal(range[19], { label: "12/20", fullLabel: "2026 年 12 月 20 日", income: 50, expense: 0 }, "last day");

equal(dateRangeSeries(daily, "2026-12-01", "2026-12-31", today).length, 23, "range stops today");
equal(dateRangeSeries(daily, "", "2026-12-05", today).length, 5, "open start uses the first record");
equal(dateRangeSeries([], "", "", today), [], "no data and no dates");
equal(dateRangeSeries(daily, "2027-01-01", "2027-01-03", today).length, 3, "future range is kept");

const months = dateRangeSeries(daily, "2026-09-10", "2026-12-20", today);
equal(months.map((p) => p.label), ["9月", "10月", "11月", "12月"], "long range by month");
equal(months[3].expense, 100, "month total");
equal(
  dateRangeSeries(daily, "2025-11-01", "2026-02-01", today).map((p) => p.label),
  ["2025/11", "2025/12", "2026/1", "2026/2"],
  "months across years",
);
const years = dateRangeSeries(daily, "2024-01-01", "2026-12-20", today);
equal(years.map((p) => [p.label, p.expense]), [["2024", 0], ["2025", 0], ["2026", 100]], "very long range by year");

equal(monthDailySeries(daily, 2026, 12, today).length, 23, "current month stops today");
equal(monthDailySeries([], 2026, 2, today).length, 28, "past month is complete");
equal(monthDailySeries([], 2024, 2, today).at(-1)?.label, "29", "leap month");

const yearRows = [11, 12].map((month) => ({ year: 2026, month })).concat({ year: 2027, month: 1 });
equal(withoutFuture(yearRows, today).length, 2, "future months dropped");
equal(withoutFuture([{ year: 2026 }, { year: 2027 }], today), [{ year: 2026 }], "future years dropped");
equal(withoutFuture([{ year: 2027, month: 1 }], today).length, 1, "wholly future kept");

const amounts = (values: number[]) => values.map((expense) => ({ income: 0, expense }));
equal(fromFirstRecord(amounts([0, 0, 5, 0, 7])).length, 3, "leading empty years dropped, inner ones kept");
equal(fromFirstRecord(amounts([0, 0])).length, 2, "no records at all");

equal([0, 500, 1000, 1500, 2000].map(axisAmount), ["0", "500", "1k", "1.5k", "2k"], "ticks stay distinct");
equal([2250, 80000, 1_500_000].map(axisAmount), ["2.25k", "80k", "1.5M"], "larger ticks");

console.log("report-trend tests passed");
