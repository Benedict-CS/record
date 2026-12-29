import { rocDateToIso } from "./twse";

/** 證交所「上市股票除權除息預告表」: upcoming ex-dividend dates (no key). ETFs have no amount here. */
export const TWSE_EX_DIVIDEND_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL";

export interface ExDividendEvent {
  code: string;
  name: string;
  /** 除息交易日 (ISO). Shares held the day before receive the dividend. */
  exDate: string;
  /** 每股現金股利 (TWD); 0 = not announced yet (an ETF's comes shortly before the ex date). */
  cashDividend: number;
  /** 收益分配發放日 (ISO), known for 台股 ETFs. */
  payDate?: string;
  /** From 櫃買中心, whose list drops a dividend about a week after the ex date. */
  otc?: true;
}

/** 0050, 006208, 00878, 00679B… */
export const isTwEtfCode = (code: string) => code.startsWith("00");

/** 證交所「ETF 分配收益」: every ETF in one answer, whole years, dates in ISO. */
export function twseEtfDividendUrl(from: string, to: string) {
  const [startDate, endDate] = [from, to].map((day) => day.replaceAll("-", ""));
  return `https://www.twse.com.tw/rwd/zh/ETF/etfDiv?stkNo=&startDate=${startDate}&endDate=${endDate}&response=json`;
}

/** ETFs going ex on or after `from`. Null = not the expected table, which is not "no dividends". */
export function parseTwseEtfDividends(body: unknown, codes: readonly string[], from: string): ExDividendEvent[] | null {
  const { fields, data } = (body ?? {}) as { fields?: unknown; data?: unknown };
  if (!Array.isArray(fields) || !Array.isArray(data)) return null;
  const columns = ["證券代號", "證券簡稱", "除息交易日", "收益分配發放日", "收益分配金額"]
    .map((title) => fields.findIndex((field) => String(field).startsWith(title)));
  if (columns.includes(-1)) return null;
  const wanted = new Set(codes);
  return data.flatMap((row) => {
    if (!Array.isArray(row)) return [];
    const [code, name, ex, pay, cash] = columns.map((index) => String(row[index] ?? "").trim());
    // "116年01月21日"
    const [exDate, payDate] = [ex, pay].map((day) => rocDateToIso(day.replace(/\D/g, "")));
    if (!wanted.has(code.toUpperCase()) || !exDate || exDate < from) return [];
    const amount = Number(cash.replace(/,/g, ""));
    return [{ code: code.toUpperCase(), name, exDate, cashDividend: amount > 0 ? amount : 0, ...(payDate ? { payDate } : {}) }];
  });
}

/** 櫃買中心「上櫃股票除權除息預告表」: its stocks and ETFs in one small table (no key). */
export const TPEX_EX_DIVIDEND_URL = "https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost";

/** Null = not the expected table, which is not "no dividends". */
export function parseTpexExDividends(rows: unknown, codes: readonly string[]): ExDividendEvent[] | null {
  if (!Array.isArray(rows)) return null;
  const wanted = new Set(codes);
  return rows.flatMap((row) => {
    const record = (row ?? {}) as Record<string, unknown>;
    const text = (key: string) => String(record[key] ?? "").trim();
    const code = text("SecuritiesCompanyCode").toUpperCase();
    const exDate = rocDateToIso(text("ExRrightsExDividendDate"));
    const cash = text("CashDividend");
    const amount = Number(cash.replace(/,/g, ""));
    // 尚未公告: the amount follows. Zero is a stock-only distribution (除權), nothing to collect.
    if (!wanted.has(code) || !exDate || !(amount > 0 || cash === "尚未公告")) return [];
    return [{ code, name: text("CompanyName"), exDate, cashDividend: amount > 0 ? amount : 0, otc: true as const }];
  });
}

/** Null = not the expected table, which is not "no dividends". */
export function parseTwseExDividends(rows: unknown, codes: readonly string[]): ExDividendEvent[] | null {
  if (!Array.isArray(rows)) return null;
  const wanted = new Set(codes);
  const events: ExDividendEvent[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const code = String(record.Code ?? "").trim().toUpperCase();
    if (!wanted.has(code)) continue;
    const exDate = rocDateToIso(String(record.Date ?? ""));
    const cash = Number(String(record.CashDividend ?? "").replace(/,/g, ""));
    // Stock-only distributions (除權) have no cash amount: nothing to collect.
    if (!exDate || !(cash > 0)) continue;
    events.push({ code, name: String(record.Name ?? "").trim(), exDate, cashDividend: cash });
  }
  return events;
}

/** Days from the ex date to the money, used while the pay date is unknown (台股 17 to 36 days). */
export const TW_PAY_DELAY_DAYS = 28;

/**
 * Ex dates of one stock whose dividend is already recorded. Each payment stands
 * for one dividend, the one paid nearest to it. "Any payment since the ex date"
 * is not enough: an ETF that pays monthly goes ex again before the last money
 * is there, and recording that money would silence the newer notice too.
 */
export function recordedExDates(
  events: readonly Pick<ExDividendEvent, "exDate" | "payDate">[],
  paidOn: readonly string[],
  payDelayDays: number,
): Set<string> {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const dueOn = (event: Pick<ExDividendEvent, "exDate" | "payDate">) =>
    event.payDate ? day(event.payDate) : day(event.exDate) + payDelayDays;
  const recorded = new Set<string>();
  for (const paid of [...paidOn].sort()) {
    const nearest = events
      .filter((event) => event.exDate <= paid && !recorded.has(event.exDate))
      .sort((a, b) => Math.abs(dueOn(a) - day(paid)) - Math.abs(dueOn(b) - day(paid)))[0];
    if (nearest) recorded.add(nearest.exDate);
  }
  return recorded;
}

/**
 * What a device keeps of the notices it knows when a new answer arrives. The
 * lists for 上市 stocks and for everything 上櫃 drop a dividend after its ex date,
 * so those stay. Every other list still has it: a date missing there was moved or
 * cancelled.
 */
export function keepKnownEvents(
  known: readonly ExDividendEvent[],
  answer: { events: readonly ExDividendEvent[]; complete?: boolean },
  market: "TW" | "US",
  today: string,
): ExDividendEvent[] {
  const key = (event: ExDividendEvent) => `${event.code}_${event.exDate}`;
  const kept = known.filter(
    (event) => !answer.complete ||
      (market === "TW" && (event.otc || !isTwEtfCode(event.code)) && event.exDate <= today),
  );
  return [...new Map([...kept, ...answer.events].map((event) => [key(event), event])).values()]
    .sort((a, b) => a.exDate.localeCompare(b.exDate));
}

/** Shares that receive the dividend: held at the close before the ex date. */
export function sharesEntitled(
  trades: readonly { holding_id: string; action: string; trade_date: string; shares: number; deleted_at?: string | null }[],
  holdingId: string,
  exDate: string,
): number {
  let shares = 0;
  for (const trade of trades) {
    if (trade.deleted_at || trade.holding_id !== holdingId || trade.trade_date >= exDate) continue;
    if (trade.action === "buy") shares += trade.shares;
    else if (trade.action === "sell") shares -= trade.shares;
  }
  return Math.max(0, Math.round(shares * 100000) / 100000);
}
