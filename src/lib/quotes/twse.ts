/**
 * Taiwan Stock Exchange daily closing quotes (證交所 OpenAPI STOCK_DAY_ALL).
 * Free, no key, end-of-day only: the latest trading day's close and change.
 */
export const TWSE_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
/**
 * Same official after-trading file on the TWSE website. It is published on
 * the trading day itself, while the OpenAPI copy above often lags until the
 * next day, so it is tried first.
 */
export const TWSE_DAY_ALL_CSV_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=csv";

const LINE_BREAK = /\r?\n/;

/**
 * Parse the CSV export (header 日期,證券代號,證券名稱,…,收盤價,漲跌價差,成交筆數)
 * into the OpenAPI row shape so parseTwseRows handles both.
 */
export function parseTwseCsv(text: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  const lines = text.split(LINE_BREAK);
  const header = (lines[0] ?? "").split(",").map((cell) => cell.replace(/"/g, "").trim());
  const col = (name: string) => header.indexOf(name);
  const iDate = col("日期");
  const iCode = col("證券代號");
  const iName = col("證券名稱");
  const iClose = col("收盤價");
  const iChange = col("漲跌價差");
  if ([iDate, iCode, iClose].some((index) => index < 0)) return rows;
  for (const line of lines.slice(1)) {
    if (!line.startsWith('"')) continue;
    const cells = line.split('","').map((cell) => cell.replace(/^"|"$/g, ""));
    rows.push({
      Date: cells[iDate] ?? "",
      Code: cells[iCode] ?? "",
      Name: iName >= 0 ? cells[iName] ?? "" : "",
      ClosingPrice: cells[iClose] ?? "",
      Change: iChange >= 0 ? cells[iChange] ?? "" : "",
    });
  }
  return rows;
}

export interface TwQuote {
  code: string;
  name: string;
  /** Trading date, ISO yyyy-mm-dd. */
  date: string;
  close: number;
  /** Price change vs the previous close (TWD). */
  change: number;
  /** Change in percent of the previous close. */
  changePct: number;
}

/** "1151215" (民國 115 年) → "2026-12-15". */
export function rocDateToIso(value: string): string | null {
  const match = /^(\d{2,3})(\d{2})(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]) + 1911;
  return `${year}-${match[2]}-${match[3]}`;
}

function toNumber(value: unknown): number {
  const parsed = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** Only codes that look like TW tickers (0050, 2330, 00878, 006208, 00679B). */
export function normaliseTwCodes(raw: string | null | undefined, limit = 20): string[] {
  return [...new Set(
    String(raw ?? "")
      .split(",")
      .map((code) => code.trim().toUpperCase())
      .filter((code) => /^[0-9]{4,6}[A-Z]?$/.test(code)),
  )].slice(0, limit);
}

export function parseTwseRows(rows: unknown, codes: readonly string[]): TwQuote[] {
  if (!Array.isArray(rows)) return [];
  const wanted = new Set(codes);
  const quotes: TwQuote[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const code = String(record.Code ?? "").trim().toUpperCase();
    if (!wanted.has(code)) continue;
    const close = toNumber(record.ClosingPrice);
    const change = toNumber(record.Change);
    const date = rocDateToIso(String(record.Date ?? ""));
    if (!date || !(close > 0)) continue;
    const safeChange = Number.isFinite(change) ? change : 0;
    const previous = close - safeChange;
    quotes.push({
      code,
      name: String(record.Name ?? "").trim(),
      date,
      close,
      change: safeChange,
      changePct: previous > 0 ? (safeChange / previous) * 100 : 0,
    });
  }
  return quotes;
}
