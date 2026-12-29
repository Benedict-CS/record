const MAX_CATCH_UP = 12;
/** Maximum past-due months caught up at once when an end month is set. */
export const MAX_SCHEDULED_MONTHS = 24;

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** Calendar date for a monthly charge. Day 31 in February becomes the last day. */
export function dueDate(year: number, month: number, dayOfMonth: number): string {
  const day = Math.min(Math.max(1, dayOfMonth), daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function monthIndex(value: string): number | null {
  const [year, month] = value.split("-").map(Number);
  if (!year || !month || month < 1 || month > 12) return null;
  return year * 12 + month;
}

/** Inclusive list of months from startMonth to endMonth (e.g. 2026-07 to 2026-10). */
export function monthSpan(startMonth: string, endMonth: string): string[] {
  const start = monthIndex(startMonth);
  const end = monthIndex(endMonth);
  if (start == null || end == null || end < start) return [];
  const list: string[] = [];
  for (let cursor = start; cursor <= end; cursor++) {
    const year = Math.floor((cursor - 1) / 12);
    const month = cursor - year * 12;
    list.push(`${year}-${String(month).padStart(2, "0")}`);
  }
  return list;
}

/** True for YYYY-MM. A cleared month field gives "", an old browser any text. */
export function isMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** Inclusive month count, or null when either side is not YYYY-MM. */
export function scheduledMonthCount(startMonth: string, endMonth: string): number | null {
  const start = monthIndex(startMonth);
  const end = monthIndex(endMonth);
  if (start == null || end == null) return null;
  return end - start + 1;
}

/**
 * How many months saving this range would record at once. Later months wait for
 * their day, and months the rule has already posted are not written again.
 */
export function monthsToCatchUp(input: {
  startMonth: string;
  endMonth: string;
  today: string;
  /** The rule as it is stored, when it is being edited. */
  stored?: { start_month: string; last_posted: string | null };
}): number {
  const thisMonth = input.today.slice(0, 7);
  const { stored } = input;
  const posted = new Set(
    stored?.last_posted ? monthSpan(stored.start_month, stored.last_posted) : [],
  );
  const last = input.endMonth < thisMonth ? input.endMonth : thisMonth;
  return monthSpan(input.startMonth, last).filter((month) => !posted.has(month)).length;
}

/**
 * Months that should get a row, oldest first.
 * A month is only included once its due day has arrived (today >= due date).
 * With an end month, months after endMonth are skipped.
 * Months before startMonth, and months already in lastPosted, are skipped.
 */
export function periodsDue(input: {
  startMonth: string;
  endMonth?: string | null;
  dayOfMonth: number;
  lastPosted: string | null;
  today: string;
  /** Override the default 12-month catch-up / 24-month scheduled cap. */
  cap?: number;
}): string[] {
  const start = monthIndex(input.startMonth);
  if (start == null) return [];

  const [ty, tm, td] = input.today.split("-").map(Number);
  if (!ty || !tm || !td) return [];

  let endYear = ty;
  let endMonth = tm;
  if (td < Math.min(input.dayOfMonth, daysInMonth(ty, tm))) {
    endMonth -= 1;
    if (endMonth < 1) {
      endMonth = 12;
      endYear -= 1;
    }
  }
  let end = endYear * 12 + endMonth;

  if (input.endMonth) {
    const scheduledEnd = monthIndex(input.endMonth);
    if (scheduledEnd != null) {
      end = Math.min(end, scheduledEnd);
    }
  }

  if (end < start) return [];

  const cap =
    input.cap ?? (input.endMonth ? MAX_SCHEDULED_MONTHS : MAX_CATCH_UP);

  const periods: string[] = [];
  let cursor = start;
  if (input.lastPosted) {
    const posted = monthIndex(input.lastPosted);
    if (posted != null) cursor = Math.max(cursor, posted + 1);
  }
  while (cursor <= end && periods.length < cap) {
    const year = Math.floor((cursor - 1) / 12);
    const month = cursor - year * 12;
    const key = `${year}-${String(month).padStart(2, "0")}`;
    periods.push(key);
    cursor += 1;
  }
  return periods;
}

/** True when a posted expense period is missing one or more generated rows. */
export function recurringExpenseRowsMissing(input: {
  amount: number;
  heldAmount: number | null;
  mainRowExists: boolean;
  holdRowExists: boolean;
}): boolean {
  const totalCents = Math.round(Math.abs(input.amount) * 100);
  const heldCents = Math.min(
    totalCents,
    input.heldAmount != null && input.heldAmount > 0
      ? Math.round(input.heldAmount * 100)
      : 0,
  );
  const spentCents = totalCents - heldCents;
  return (
    (spentCents > 0 && !input.mainRowExists) ||
    (heldCents > 0 && !input.holdRowExists)
  );
}

export function recurringRowExists(input: {
  exists: boolean;
  deleted: boolean;
  restoreDeleted: boolean;
}): boolean {
  return input.exists && (!input.restoreDeleted || !input.deleted);
}

function dateDiffDays(from: string, to: string): number {
  const start = Date.UTC(
    Number(from.slice(0, 4)),
    Number(from.slice(5, 7)) - 1,
    Number(from.slice(8, 10)),
  );
  const end = Date.UTC(
    Number(to.slice(0, 4)),
    Number(to.slice(5, 7)) - 1,
    Number(to.slice(8, 10)),
  );
  return Math.round((end - start) / 86_400_000);
}

export function upcomingChargeLabel(daysUntil: number): string {
  if (daysUntil === 0) return "今天";
  if (daysUntil === 1) return "明天";
  if (daysUntil === -1) return "昨天到期";
  if (daysUntil < 0) return `${-daysUntil} 天前到期`;
  return `還有 ${daysUntil} 天`;
}

/** Next month this rule will post, for home / the rule list. */
export function nextUpcomingCharge(input: {
  startMonth: string;
  endMonth?: string | null;
  dayOfMonth: number;
  lastPosted: string | null;
  today: string;
}): { period: string; date: string; daysUntil: number } | null {
  const start = monthIndex(input.startMonth);
  if (start == null || !/^\d{4}-\d{2}-\d{2}$/.test(input.today)) return null;
  const endLimit = input.endMonth ? monthIndex(input.endMonth) : null;
  if (input.endMonth && endLimit == null) return null;

  const [ty, tm] = input.today.split("-").map(Number);
  const todayIndex = ty * 12 + tm;
  let cursor = start;
  if (input.lastPosted) {
    const posted = monthIndex(input.lastPosted);
    if (posted != null) cursor = Math.max(cursor, posted + 1);
  }
  cursor = Math.max(cursor, todayIndex - 1);

  for (let step = 0; step < 14; step += 1) {
    if (endLimit != null && cursor > endLimit) return null;
    if (cursor >= start) {
      const year = Math.floor((cursor - 1) / 12);
      const month = cursor - year * 12;
      const period = `${year}-${String(month).padStart(2, "0")}`;
      const date = dueDate(year, month, input.dayOfMonth);
      return { period, date, daysUntil: dateDiffDays(input.today, date) };
    }
    cursor += 1;
  }
  return null;
}

/** Stable id so two devices posting the same month collapse to one row. */
export function recurringTransactionId(ruleId: string, period: string): string {
  let h0 = 0x811c9dc5;
  let h1 = 0x01000193;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  const input = `record-recurring:${ruleId}:${period}`;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h0 = Math.imul(h0 ^ code, 0x01000193);
    h1 = Math.imul(h1 ^ code, 0x85ebca6b);
    h2 = Math.imul(h2 ^ code, 0xc2b2ae35);
    h3 = Math.imul(h3 ^ code, 0x27d4eb2f);
  }
  const hex = [h0, h1, h2, h3]
    .map((value) => (value >>> 0).toString(16).padStart(8, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
