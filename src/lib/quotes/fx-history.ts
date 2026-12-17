/**
 * 國泰 values US holdings at the 昨收匯率 (previous close), so the app keeps a
 * short history of the daily reference rate and values at the entry before the
 * newest one. Nothing extra is fetched: the daily rate fetch fills the history.
 */
export type FxHistory = Record<string, number>;

const KEEP_DAYS = 10;

/** Add a day's rate (keyed by the source's date) and keep only the latest days. */
export function recordFxRate(history: FxHistory, date: string, rate: number): FxHistory {
  if (!date || !(rate > 0)) return history;
  const next = { ...history, [date]: rate };
  const dates = Object.keys(next).sort();
  for (const old of dates.slice(0, Math.max(0, dates.length - KEEP_DAYS))) delete next[old];
  return next;
}

/**
 * Rate to value with: the newest entry dated before `latestDate`
 * (the previous day's), or the newest entry when no earlier day is known yet.
 */
export function valuationRate(history: FxHistory, latestDate: string): number | null {
  const dates = Object.keys(history).sort();
  const earlier = dates.filter((date) => date < latestDate);
  const pick = earlier.length > 0 ? earlier[earlier.length - 1] : dates[dates.length - 1];
  return pick ? history[pick] ?? null : null;
}
