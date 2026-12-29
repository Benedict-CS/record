"use client";

import { safeStorage } from "@/lib/safe-storage";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { formatMoney, formatMonthDay } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { estimateUsDividend, US_PAY_DELAY_DAYS } from "@/lib/quotes/us-dividends";
import {
  keepKnownEvents,
  recordedExDates,
  sharesEntitled,
  TW_PAY_DELAY_DAYS,
  type ExDividendEvent,
} from "@/lib/quotes/twse-dividends";
import { formatShares } from "@/lib/stocks";
import type { Holding, StockTrade } from "@/lib/types";

type Market = "TW" | "US";
/** One shared answer per market; the server route reads the public source. */
const SOURCES: Record<Market, { storeKey: string; url: string }> = {
  TW: { storeKey: "record_tw_dividends_v1", url: "/api/dividends/tw?codes=" },
  US: { storeKey: "record_us_dividends_v1", url: "/api/dividends/us?symbols=" },
};
const DONE_KEY = "record_tw_dividends_done_v1";
/** Announcements change at most daily. */
const REFRESH_MS = 12 * 60 * 60 * 1000;
/** One of two sources did not answer: ask again soon, not half a day later. */
const INCOMPLETE_REFRESH_MS = 30 * 60 * 1000;
/** Taiwan ETFs pay about a month after the ex date; stop nagging after this. */
const KEEP_DAYS = 75;

interface Store {
  fetchedAt: number;
  codes: string;
  /** Past events are kept here: TWSE drops them from the list after the ex date. */
  events: ExDividendEvent[];
}

function readJson<T>(key: string): T | null {
  try {
    const raw = safeStorage.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    safeStorage.set(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the card simply refetches next time.
  }
}

function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const eventKey = (event: ExDividendEvent) => `${event.code}_${event.exDate}`;

/** Dividends of these stocks: what this device remembers, refreshed at most every 12 hours. */
function useDividendEvents(market: Market, codes: string, today: string) {
  const [events, setEvents] = useState<ExDividendEvent[]>([]);
  useEffect(() => {
    if (!codes) return;
    const { storeKey, url } = SOURCES[market];
    let cancelled = false;
    const stored = readJson<Store>(storeKey);
    const keepFrom = addDays(today, -KEEP_DAYS);
    const kept = (stored?.events ?? []).filter((e) => e.exDate >= keepFrom);
    let answered = false;
    window.requestAnimationFrame(() => {
      // A fast answer can arrive before this frame; do not put the old list back.
      if (!cancelled && !answered) setEvents(kept);
    });
    const fresh = stored && stored.codes === codes && Date.now() - stored.fetchedAt < REFRESH_MS;
    if (fresh || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return () => {
        cancelled = true;
      };
    }
    void fetch(`${url}${encodeURIComponent(codes)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { events?: ExDividendEvent[]; complete?: boolean } | null) => {
        if (cancelled || !body?.events) return;
        answered = true;
        const next = keepKnownEvents(kept, { events: body.events, complete: body.complete }, market, today);
        const fetchedAt = Date.now() - (body.complete === false ? REFRESH_MS - INCOMPLETE_REFRESH_MS : 0);
        writeJson(storeKey, { fetchedAt, codes, events: next } satisfies Store);
        setEvents(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [codes, market, today]);
  return events;
}

const codesOf = (holdings: Holding[], market: Market) =>
  [...new Set(
    holdings.filter((h) => (h.market === "US") === (market === "US")).map((h) => String(h.ticker).toUpperCase()),
  )].sort().join(",");

/**
 * Home card: ex-dividend notices. 台股 (TWSE) show the expected cash and yield
 * before the ex date (an ETF's amount follows later); 美股 appear from the ex
 * date on. Then it asks to record the dividend once paid, until its 股利 trade exists.
 */
export function DividendNoticeCard({
  holdings,
  trades,
  usdTwdRate,
}: {
  holdings: Holding[];
  trades: StockTrade[];
  usdTwdRate: number;
}) {
  const today = useTodayLocal();
  const stocks = useMemo(
    () => holdings.filter((h) => h.kind === "stock" && !h.deleted_at && h.ticker),
    [holdings],
  );
  const twEvents = useDividendEvents("TW", useMemo(() => codesOf(stocks, "TW"), [stocks]), today);
  const usEvents = useDividendEvents("US", useMemo(() => codesOf(stocks, "US"), [stocks]), today);
  const events = useMemo(() => [...twEvents, ...usEvents], [twEvents, usEvents]);
  const [done, setDone] = useState<string[]>([]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDone(readJson<string[]>(DONE_KEY) ?? []));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const notices = useMemo(() => {
    const doneSet = new Set(done);
    const recordedOf = new Map(stocks.map((holding) => [
      holding.id,
      recordedExDates(
        events.filter((event) =>
          event.code === String(holding.ticker).toUpperCase() && sharesEntitled(trades, holding.id, event.exDate) > 0),
        trades
          .filter((t) => !t.deleted_at && t.holding_id === holding.id && t.action === "dividend")
          .map((t) => t.trade_date),
        holding.market === "US" ? US_PAY_DELAY_DAYS : TW_PAY_DELAY_DAYS,
      ),
    ]));
    return events.flatMap((event) => {
      if (doneSet.has(eventKey(event))) return [];
      if (today > addDays(event.exDate, KEEP_DAYS)) return [];
      const holding = stocks.find((h) => String(h.ticker).toUpperCase() === event.code);
      if (!holding) return [];
      const shares = sharesEntitled(trades, holding.id, event.exDate);
      if (shares <= 0) return [];
      if (recordedOf.get(holding.id)?.has(event.exDate)) return [];
      if (holding.market === "US") {
        const { grossUsd, twd } = estimateUsDividend(shares, event.cashDividend, usdTwdRate);
        if (!(grossUsd > 0)) return [];
        const payDate = addDays(event.exDate, US_PAY_DELAY_DAYS);
        const detail = `預估約 ${twd > 0 ? formatMoney(twd, "TWD") : `US$${grossUsd.toFixed(2)}（稅前）`} · ${
          today < payDate ? `大約 ${formatMonthDay(payDate)} 入帳` : "入帳後按「記錄股利」"
        }`;
        return [{ event, holding, prefill: grossUsd.toFixed(2), detail, upcoming: false }];
      }
      const upcoming = today < event.exDate;
      if (!(event.cashDividend > 0)) {
        return [{ event, holding, prefill: "", detail: `${formatShares(shares)} · 每股金額還沒公布`, upcoming }];
      }
      const amount = Math.round(shares * event.cashDividend);
      const price = holding.market_price ?? 0;
      const yieldPct = price > 0 ? (event.cashDividend / price) * 100 : 0;
      const detail = upcoming
        ? `每股 $${event.cashDividend} · ${formatShares(shares)} 預估 ${formatMoney(amount, "TWD")}${yieldPct > 0 ? ` · 單次殖利率 ${yieldPct.toFixed(2)}%` : ""}`
        : `預估 ${formatMoney(amount, "TWD")}（${formatShares(shares)}）· ${
          event.payDate && today < event.payDate ? `${formatMonthDay(event.payDate)} 入帳` : "入帳後按「記錄股利」"
        }`;
      return [{ event, holding, prefill: String(amount), detail, upcoming }];
    });
  }, [done, events, stocks, today, trades, usdTwdRate]);

  if (notices.length === 0) return null;

  function dismiss(key: string) {
    const next = [...new Set([...done, key])];
    setDone(next);
    writeJson(DONE_KEY, next);
  }

  return (
    <section className="space-y-2" aria-label="股利提醒">
      {notices.map(({ event, holding, prefill, detail, upcoming }) => (
        <div
          key={eventKey(event)}
          className="flex items-center gap-3 rounded-2xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-3"
        >
          <span className="flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#16A34A]" aria-hidden>
            <svg className="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v18M17 7.5c0-1.9-2.2-3-5-3s-5 1.1-5 3.2c0 4.8 10 2.3 10 7.3 0 2.1-2.2 3.5-5 3.5s-5-1.3-5-3.3" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-[#14532D]">
              {upcoming
                ? `${event.code} ${formatMonthDay(event.exDate)} 除息`
                : `${event.code} 已除息（${formatMonthDay(event.exDate)}）`}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#475569]">
              {detail}
            </p>
          </div>
          {upcoming ? null : (
            <div className="flex shrink-0 flex-col items-end gap-1">
              <Link
                href={`/holdings?dividendStock=${encodeURIComponent(String(holding.ticker))}&amount=${prefill}`}
                className="inline-flex min-h-11 items-center rounded-lg border border-[#BBF7D0] bg-white px-3 text-xs font-semibold text-[#15803D] shadow-2xs transition hover:bg-[#DCFCE7] active:scale-95"
              >
                記錄股利
              </Link>
              <button
                type="button"
                onClick={() => dismiss(eventKey(event))}
                className="min-h-11 px-2 text-[11px] text-[var(--muted)] hover:text-[var(--ink)]"
              >
                不用提醒
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
