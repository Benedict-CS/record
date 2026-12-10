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
  "2027-10-11",
  "2027-10-25",
  "2027-12-24",
  "2027-12-31",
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
  day: 15,
  usd: 600,
  reserveTwd: 21000,
} as const;

export const MONTHLY_RENT_RESERVE_TWD = 15000;

export function toTaiwanDateKey(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function nextTaiwanBusinessDay(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  while (date.getDay() === 0 || date.getDay() === 6 || TAIWAN_HOLIDAYS.has(toTaiwanDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate()))) {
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
