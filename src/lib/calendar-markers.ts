/**
 * Calendar month-grid markers. Day cells show no amounts — only a few tiny,
 * legend-explained markers. Amounts live in the aria-label and the day panel.
 */

export type CalendarReminderKind = "card-close" | "card-due" | "tw-stock" | "us-stock";

/** Marker groups shown in the grid and legend, in display order. */
export type CalendarMarkerKind = "record" | "stock" | "card" | "reserve" | "done";

export const CALENDAR_MARKER_ORDER: readonly CalendarMarkerKind[] = [
  "record",
  "stock",
  "card",
  "reserve",
  "done",
];

export const CALENDAR_MARKER_LABEL: Record<CalendarMarkerKind, string> = {
  record: "有記帳",
  stock: "股票",
  card: "卡費",
  reserve: "備款",
  done: "已完成",
};

/** Soft, light-palette colours (no neon yellow, no lavender). */
export const CALENDAR_MARKER_COLOR: Record<CalendarMarkerKind, string> = {
  record: "#94A3B8",
  stock: "#2563EB",
  card: "#EA580C",
  reserve: "#0D9488",
  done: "#16A34A",
};

export function reminderMarkerKind(kind: CalendarReminderKind): "stock" | "card" {
  return kind === "card-close" || kind === "card-due" ? "card" : "stock";
}

/**
 * Markers for one day. A reminder group whose reminders are all completed
 * collapses into a single shared「已完成」check so done days look done.
 */
export function calendarDayMarkers(input: {
  hasRecords: boolean;
  hasSettlement: boolean;
  reminders: ReadonlyArray<{ kind: CalendarReminderKind; completed: boolean }>;
  isReserveDay: boolean;
}): CalendarMarkerKind[] {
  const kinds = new Set<CalendarMarkerKind>();
  if (input.hasRecords || input.hasSettlement) kinds.add("record");
  if (input.hasSettlement) kinds.add("stock");
  const pending = new Set<CalendarMarkerKind>();
  const completed = new Set<CalendarMarkerKind>();
  for (const reminder of input.reminders) {
    const group = reminderMarkerKind(reminder.kind);
    (reminder.completed ? completed : pending).add(group);
  }
  for (const group of pending) kinds.add(group);
  if (input.isReserveDay) kinds.add("reserve");
  if ([...completed].some((group) => !pending.has(group))) kinds.add("done");
  return CALENDAR_MARKER_ORDER.filter((kind) => kinds.has(kind));
}

/** "支出 $X · 扣住 $Y · 收入 $Z" parts, omitting zero amounts. */
export function moneySummaryParts(
  totals: { expense: number; held: number; income: number },
  format: (value: number) => string,
): Array<{ key: "expense" | "held" | "income"; text: string }> {
  const parts: Array<{ key: "expense" | "held" | "income"; text: string }> = [];
  if (totals.expense > 0) parts.push({ key: "expense", text: `支出 ${format(totals.expense)}` });
  if (totals.held > 0) parts.push({ key: "held", text: `扣住 ${format(totals.held)}` });
  if (totals.income > 0) parts.push({ key: "income", text: `收入 ${format(totals.income)}` });
  return parts;
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"] as const;

/** "2026-12-15" → "12月15日 週二". */
export function formatCalendarDayTitle(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  return `${month}月${day}日 週${WEEKDAY[new Date(year, month - 1, day).getDay()]}`;
}
