export type MoneyCurrency = "TWD" | "MYR" | string;

/** Typographic minus used for every outgoing amount (never an ASCII hyphen). */
export const MINUS = "−";

export function formatMoney(
  value: number,
  currency: MoneyCurrency = "TWD",
) {
  const code = currency === "MYR" ? "MYR" : currency === "TWD" ? "TWD" : currency;
  return new Intl.NumberFormat(code === "MYR" ? "ms-MY" : "zh-TW", {
    style: "currency",
    currency: code,
    maximumFractionDigits: code === "MYR" ? 2 : 0,
  }).format(value).replace("-", MINUS);
}

/**
 * Money with an explicit sign: "+$1,200" / "−$1,200" / "$0".
 * Pass a signed value, or an absolute value with a forced direction.
 */
export function signedMoney(
  value: number,
  currency: MoneyCurrency = "TWD",
  direction?: "in" | "out",
) {
  const sign = direction ?? (value > 0 ? "in" : value < 0 ? "out" : undefined);
  const body = formatMoney(Math.abs(value), currency);
  if (!sign || value === 0) return body;
  return `${sign === "in" ? "+" : MINUS}${body}`;
}

export function currencyLabel(currency: MoneyCurrency) {
  if (currency === "TWD") return "新台幣";
  if (currency === "MYR") return "馬幣";
  return currency;
}

/** Display an annual rate such as `1.6%`; zero or invalid rates stay empty. */
export function formatRate(rate: number) {
  if (!Number.isFinite(rate) || rate <= 0) return "";
  const rounded = Math.round(rate * 10000) / 10000;
  return `${rounded}%`;
}

/** Drop rows dated after `today`. Year totals use this so pre-posted months stay out. */
export function throughToday<T extends { date: string }>(
  rows: T[],
  today = todayLocal(),
): T[] {
  return rows.filter((row) => row.date <= today);
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

/** Same month/day in `year`, clamping 29 Feb onto 28 Feb in common years. */
export function calendarDateInYear(year: number, isoDate: string): string {
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  if (!month || !day) return `${year}-12-31`;
  const clamped = Math.min(day, daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`;
}

export function todayLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;

/** `2026-08-27` → `8/27 週四`. Invalid input is returned unchanged. */
export function formatDayHeading(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  const weekday = new Date(year, month - 1, day).getDay();
  return `${month}/${day} 週${WEEKDAY_LABELS[weekday]}`;
}

export function shiftYearMonth(year: number, month: number, delta: number) {
  const date = new Date(year, month - 1 + delta, 1);
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
  };
}

/** Trigger browser download for UTF-8 CSV string with BOM for Excel compatibility. */
export function downloadCsv(filename: string, csv: string) {
  if (typeof window === "undefined") return;
  const blob = new Blob(["\uFEFF" + csv], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // Revoke later: some mobile browsers start the download asynchronously.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "2026-12-24" → "12/24"; empty string for null/invalid. */
export function formatMonthDay(iso: string | null | undefined) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return "";
  return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
}
