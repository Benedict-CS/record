import { rocDateToIso } from "./twse";

/** 證交所「上市股票除權除息預告表」: upcoming ex-dividend dates (no key). */
export const TWSE_EX_DIVIDEND_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL";

export interface ExDividendEvent {
  code: string;
  name: string;
  /** 除息交易日 (ISO). Shares held the day before receive the dividend. */
  exDate: string;
  /** 每股現金股利 (TWD). */
  cashDividend: number;
}

export function parseTwseExDividends(rows: unknown, codes: readonly string[]): ExDividendEvent[] {
  if (!Array.isArray(rows)) return [];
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
