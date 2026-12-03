/** How many years before this year stay one tap away. */
const PAST_YEARS = 15;
/** Bookkeeping starts in 2020. Earlier years stay out of the jump sheet. */
export const LEDGER_START_YEAR = 2020;

export const SEARCH_RANGE_START = "2000-01-01";
export const SEARCH_RANGE_END = "2100-01-01";

/**
 * Last year the jump sheet and the arrows may open.
 * Future years stay hidden until a transaction is already dated there.
 */
export function ledgerEndYear(
  nowYear: number,
  latestBookedYear: number | null,
): number {
  if (latestBookedYear != null && latestBookedYear > nowYear) {
    return latestBookedYear;
  }
  return nowYear;
}

/** Years in the jump sheet, newest first. Never lists a year before 2020. */
export function pickerYears(
  selected: number,
  nowYear: number,
  latestBookedYear: number | null = null,
): number[] {
  const end = Math.max(ledgerEndYear(nowYear, latestBookedYear), LEDGER_START_YEAR);
  const start = Math.max(LEDGER_START_YEAR, Math.min(selected, nowYear - PAST_YEARS));
  const years: number[] = [];
  for (let year = end; year >= start; year -= 1) years.push(year);
  return years;
}

/** Keep the open month inside the years the ledger shows. */
export function clampLedgerPeriod(
  year: number,
  month: number,
  endYear = new Date().getFullYear(),
) {
  if (year < LEDGER_START_YEAR) return { year: LEDGER_START_YEAR, month: 1 };
  if (year > endYear) return { year: endYear, month: 12 };
  return { year, month };
}

/** The calendar day after `YYYY-MM-DD`. */
export function dayAfter(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day + 1);
  const nextMonth = String(date.getMonth() + 1).padStart(2, "0");
  const nextDay = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${nextMonth}-${nextDay}`;
}

/**
 * Inclusive date filters become an IndexedDB range. Empty ends mean the whole
 * ledger, not the last few years.
 */
export function searchBounds(
  dateFrom: string,
  dateTo: string,
): { start: string; endExclusive: string } {
  let from = dateFrom;
  let to = dateTo;
  if (from && to && from > to) {
    [from, to] = [to, from];
  }
  return {
    start: from || SEARCH_RANGE_START,
    endExclusive: to ? dayAfter(to) : SEARCH_RANGE_END,
  };
}
