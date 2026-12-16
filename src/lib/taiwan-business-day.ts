/** Taiwan banking / exchange day calendar used for visible due-date reminders. */
export const TAIWAN_HOLIDAYS = new Set([
  // 2026 remaining holidays
  "2026-12-25",
  // 2027 dates supplied for this household's Taiwan calendar
  "2027-01-01",
  "2027-02-04",
  "2027-02-05",
  "2027-02-08",
  "2027-02-09",
  "2027-02-10",
  "2027-03-01",
  "2027-04-05",
  "2027-04-06",
  "2027-04-30",
  "2027-06-09",
  "2027-09-15",
  "2027-09-28",
  "2027-10-11",
  "2027-10-25",
  "2027-12-24",
  "2027-12-31",
]);

/** TWSE closes for trading while the banks still process settlement. */
export const TAIWAN_STOCK_MARKET_CLOSED_DAYS = new Set([
  "2027-02-02",
  "2027-02-03",
]);

export const CREDIT_CARD_CYCLE = {
  statementDay: 8,
  dueDay: 24,
} as const;

export const TW_0050_SCHEDULE = {
  days: [1, 6, 11, 16, 21, 26],
  sharesLabel: "50～55 股",
  maxAmountTwd: 5000,
} as const;

export const US_VOO_SCHEDULE = {
  /** 國泰美股定期定額 buy day from 2027-01 on (月初資金較多). */
  day: 5,
  usd: 600,
  reserveTwd: 21000,
} as const;

/** The first VOO buy (2026-12) was on the 15th; every month after is the 5th. */
export function vooScheduleDay(year: number, month: number): number {
  return year * 100 + month <= 202612 ? 15 : US_VOO_SCHEDULE.day;
}

export const INVESTMENT_START_MONTH = "2026-12";
export const INVESTMENT_START_DATE = "2026-12-08";
export const MONTHLY_RENT_RESERVE_TWD = 10500;

export function toTaiwanDateKey(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function nextTaiwanBusinessDay(dateKey: string) {
  return nextDayMatching(dateKey, (key) => TAIWAN_HOLIDAYS.has(key));
}

export function nextTaiwanStockTradingDay(dateKey: string) {
  return nextDayMatching(
    dateKey,
    (key) => TAIWAN_HOLIDAYS.has(key) || TAIWAN_STOCK_MARKET_CLOSED_DAYS.has(key),
  );
}

function nextDayMatching(dateKey: string, isHoliday: (key: string) => boolean) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  while (date.getDay() === 0 || date.getDay() === 6 || isHoliday(toTaiwanDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate()))) {
    date.setDate(date.getDate() + 1);
  }
  return toTaiwanDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function nextTaiwanCalendarDay(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day + 1);
  return toTaiwanDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function monthlyTaiwanBusinessDay(year: number, month: number, day: number) {
  const lastDay = new Date(year, month, 0).getDate();
  return nextTaiwanBusinessDay(toTaiwanDateKey(year, month, Math.min(day, lastDay)));
}

export function monthlyTaiwanStockTradingDay(year: number, month: number, day: number) {
  const lastDay = new Date(year, month, 0).getDate();
  return nextTaiwanStockTradingDay(toTaiwanDateKey(year, month, Math.min(day, lastDay)));
}
