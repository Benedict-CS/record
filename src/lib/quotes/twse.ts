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

/**
 * 櫃買中心 daily closes, for what 證交所 does not list: 上櫃 stocks (6488) and
 * most bond ETFs (00679B). Its website and its OpenAPI copy, latest day.
 */
export const TPEX_DAY_ALL_URL = "https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?type=EW&response=json";
export const TPEX_OPENAPI_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes";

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

/** Either answer of 櫃買中心 in the row shape parseTwseRows reads. */
export function parseTpexDayAll(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) {
    return body.map((row) => ({
      Date: row?.Date,
      Code: row?.SecuritiesCompanyCode,
      Name: row?.CompanyName,
      ClosingPrice: row?.Close,
      Change: row?.Change,
    }));
  }
  const table = (body as { tables?: { date?: unknown; fields?: unknown; data?: unknown }[] } | null)?.tables?.[0];
  if (!table || !Array.isArray(table.fields) || !Array.isArray(table.data)) return [];
  const titles = table.fields.map((field) => String(field).trim());
  const [code, name, close, change] = ["代號", "名稱", "收盤", "漲跌"].map((title) => titles.indexOf(title));
  if (code < 0 || close < 0) return [];
  // "115/12/29"
  const date = String(table.date ?? "").replace(/\D/g, "");
  return table.data
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => ({ Date: date, Code: row[code], Name: row[name], ClosingPrice: row[close], Change: row[change] }));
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
  /** true = intraday price (not the official close); shown, never stored. */
  live?: boolean;
  /** Price time "HH:MM" (Taipei for 台股, local exchange time otherwise). */
  time?: string;
}

/** 證交所即時行情 (盤中, ~20s delay): last trade per code. */
export function twseLiveUrl(codes: readonly string[]) {
  // Ask for both markets; the wrong one just comes back empty.
  const channels = codes.flatMap((code) => [`tse_${code}.tw`, `otc_${code}.tw`]).join("|");
  return `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(channels)}&json=1&delay=0`;
}

/**
 * Parse getStockInfo.jsp: y = previous close, v = volume today, z = trade in this very
 * snapshot. z is "-" whenever that snapshot had none, also in the middle of a session
 * (0050: 11 of 11 looks on 2026-12-29); the last trade is then in `trade` ({ z, t }).
 */
export function parseTwseLive(body: unknown, codes: readonly string[]): TwQuote[] {
  const list = (body as { msgArray?: unknown[] } | null)?.msgArray;
  if (!Array.isArray(list)) return [];
  const wanted = new Set(codes);
  const quotes: TwQuote[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const code = String(m.c ?? "").trim().toUpperCase();
    if (!wanted.has(code) || quotes.some((q) => q.code === code)) continue;
    // Nothing traded yet today: `trade` may still hold an older price.
    const earlier = toNumber(m.v) > 0 ? (m.trade as Record<string, unknown> | null | undefined) : null;
    const source = toNumber(m.z) > 0 ? m : earlier;
    const last = toNumber(source?.z);
    const previous = toNumber(m.y);
    const day = String(m.d ?? "");
    if (!(last > 0) || !/^\d{8}$/.test(day)) continue;
    const change = previous > 0 ? Math.round((last - previous) * 10000) / 10000 : 0;
    quotes.push({
      code,
      name: String(m.n ?? "").trim(),
      date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`,
      close: last,
      change,
      changePct: previous > 0 ? (change / previous) * 100 : 0,
      live: true,
      time: String(source?.t ?? "").slice(0, 5),
    });
  }
  return quotes;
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
