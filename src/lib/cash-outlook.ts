import { roundMoney } from "./calculator";
import { dueDate, monthIndex } from "./recurring";
import type { RecurringRule } from "./types";

export interface OutlookItem {
  name: string;
  date: string;
  amount: number;
}

export interface CashOutlook {
  horizon: string;
  /** Scheduled 固定收入 (e.g. salary) that lands after today and by the horizon. */
  income: OutlookItem[];
  /** Scheduled 固定支出 and 定期投資 in the same window. */
  outgoing: OutlookItem[];
  incomeTotal: number;
  outgoingTotal: number;
  /** 下期卡費 already accrued; due on the horizon date. */
  nextCard: number;
  /** 可用 plus scheduled money in, minus scheduled money out and the next card bill. */
  projected: number;
}

/** Monthly rule dates in [today, horizon] that have not posted yet. */
function pendingDates(rule: RecurringRule, today: string, horizon: string): string[] {
  const start = monthIndex(rule.start_month);
  if (start == null) return [];
  const end = rule.end_month ? monthIndex(rule.end_month) : null;
  const posted = rule.last_posted ? monthIndex(rule.last_posted) : null;
  const first = monthIndex(today.slice(0, 7));
  const last = monthIndex(horizon.slice(0, 7));
  if (first == null || last == null) return [];
  const dates: string[] = [];
  for (let cursor = first; cursor <= last; cursor += 1) {
    if (cursor < start || (end != null && cursor > end)) continue;
    if (posted != null && cursor <= posted) continue;
    const year = Math.floor((cursor - 1) / 12);
    const month = cursor - year * 12;
    const date = dueDate(year, month, rule.day_of_month);
    if (date >= today && date <= horizon) dates.push(date);
  }
  return dates;
}

/**
 * What is scheduled to move between now and the next card due date, so the
 * month-end balance does not need mental arithmetic. Spending that has not
 * happened yet is not guessed.
 */
export function cashOutlook(input: {
  available: number;
  rules: readonly RecurringRule[];
  today: string;
  horizon: string;
  nextCard: number;
}): CashOutlook {
  const income: OutlookItem[] = [];
  const outgoing: OutlookItem[] = [];
  for (const rule of input.rules) {
    if (rule.deleted_at || rule.amount <= 0) continue;
    for (const date of pendingDates(rule, input.today, input.horizon)) {
      (rule.kind === "income" ? income : outgoing).push({ name: rule.name, date, amount: rule.amount });
    }
  }
  const byDate = (a: OutlookItem, b: OutlookItem) => a.date.localeCompare(b.date);
  income.sort(byDate);
  outgoing.sort(byDate);
  const sum = (items: OutlookItem[]) => roundMoney(items.reduce((total, item) => total + item.amount, 0));
  const incomeTotal = sum(income);
  const outgoingTotal = sum(outgoing);
  return {
    horizon: input.horizon,
    income,
    outgoing,
    incomeTotal,
    outgoingTotal,
    nextCard: input.nextCard,
    projected: roundMoney(input.available + incomeTotal - outgoingTotal - input.nextCard),
  };
}
