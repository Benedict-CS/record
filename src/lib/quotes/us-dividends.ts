import { newYorkDate } from "./finnhub";
import type { ExDividendEvent } from "./twse-dividends";

/** Finnhub's dividends need a paid plan; Yahoo's chart data carries them for free. */
export const yahooDividendUrl = (symbol: string) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=6mo&interval=1mo&events=div`;

/** US tax kept back from a foreign holder's dividend. */
const US_WITHHOLDING = 0.3;
/** 複委託 credits a US dividend about a week after the ex date; shown as 大約. */
export const US_PAY_DELAY_DAYS = 7;

/** Past dividends only: Yahoo lists one from its ex date on. Null = not a chart answer. */
export function parseYahooDividends(symbol: string, body: unknown): ExDividendEvent[] | null {
  const result = (body as { chart?: { result?: { meta?: unknown; events?: { dividends?: unknown } }[] } } | null)
    ?.chart?.result?.[0];
  if (!result?.meta) return null;
  const rows = Object.values((result.events?.dividends ?? {}) as Record<string, { amount?: unknown; date?: unknown }>);
  return rows
    .flatMap((row) => {
      const exDate = newYorkDate(Number(row?.date));
      const cash = Number(row?.amount);
      return exDate && cash > 0 ? [{ code: symbol, name: symbol, exDate, cashDividend: cash }] : [];
    })
    .sort((a, b) => a.exDate.localeCompare(b.exDate));
}

/** What a US dividend is worth: USD before tax (the form's input) and TWD received. */
export function estimateUsDividend(shares: number, cashDividend: number, usdTwdRate: number) {
  const grossUsd = Math.round(shares * cashDividend * 100) / 100;
  return { grossUsd, twd: Math.round(grossUsd * (1 - US_WITHHOLDING) * usdTwdRate) };
}
