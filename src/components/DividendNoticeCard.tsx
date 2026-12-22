"use client";

import { safeStorage } from "@/lib/safe-storage";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { formatMoney, formatMonthDay } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { sharesEntitled, type ExDividendEvent } from "@/lib/quotes/twse-dividends";
import { formatShares } from "@/lib/stocks";
import type { Holding, StockTrade } from "@/lib/types";

const STORE_KEY = "record_tw_dividends_v1";
const DONE_KEY = "record_tw_dividends_done_v1";
/** Announcements change at most daily. */
const REFRESH_MS = 12 * 60 * 60 * 1000;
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

/**
 * Home card: 0050 / 0056 ex-dividend notices from TWSE. Before the ex date it
 * shows the expected cash and yield; afterwards it asks to record the dividend
 * once paid, until a 股利 trade dated on/after the ex date exists.
 */
export function DividendNoticeCard({
  holdings,
  trades,
}: {
  holdings: Holding[];
  trades: StockTrade[];
}) {
  const today = useTodayLocal();
  const twStocks = useMemo(
    () => holdings.filter((h) => h.kind === "stock" && !h.deleted_at && h.market !== "US" && h.ticker),
    [holdings],
  );
  const codes = useMemo(
    () => [...new Set(twStocks.map((h) => String(h.ticker).toUpperCase()))].sort().join(","),
    [twStocks],
  );
  const [events, setEvents] = useState<ExDividendEvent[]>([]);
  const [done, setDone] = useState<string[]>([]);

  useEffect(() => {
    if (!codes) return;
    let cancelled = false;
    const stored = readJson<Store>(STORE_KEY);
    const keepFrom = addDays(today, -KEEP_DAYS);
    const kept = (stored?.events ?? []).filter((e) => e.exDate >= keepFrom);
    window.requestAnimationFrame(() => {
      if (cancelled) return;
      setEvents(kept);
      setDone(readJson<string[]>(DONE_KEY) ?? []);
    });
    const fresh = stored && stored.codes === codes && Date.now() - stored.fetchedAt < REFRESH_MS;
    if (fresh || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return () => {
        cancelled = true;
      };
    }
    void fetch(`/api/dividends/tw?codes=${encodeURIComponent(codes)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { events?: ExDividendEvent[] } | null) => {
        if (cancelled || !body?.events) return;
        const merged = new Map(kept.map((e) => [eventKey(e), e]));
        for (const event of body.events) merged.set(eventKey(event), event);
        const next = [...merged.values()].sort((a, b) => a.exDate.localeCompare(b.exDate));
        writeJson(STORE_KEY, { fetchedAt: Date.now(), codes, events: next } satisfies Store);
        setEvents(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [codes, today]);

  const notices = useMemo(() => {
    const doneSet = new Set(done);
    return events.flatMap((event) => {
      if (doneSet.has(eventKey(event))) return [];
      if (today > addDays(event.exDate, KEEP_DAYS)) return [];
      const holding = twStocks.find((h) => String(h.ticker).toUpperCase() === event.code);
      if (!holding) return [];
      const shares = sharesEntitled(trades, holding.id, event.exDate);
      if (shares <= 0) return [];
      const recorded = trades.some(
        (t) => !t.deleted_at && t.holding_id === holding.id && t.action === "dividend" && t.trade_date >= event.exDate,
      );
      if (recorded) return [];
      const amount = Math.round(shares * event.cashDividend);
      const price = holding.market_price ?? 0;
      const yieldPct = price > 0 ? (event.cashDividend / price) * 100 : 0;
      return [{ event, holding, shares, amount, yieldPct, upcoming: today < event.exDate }];
    });
  }, [done, events, today, trades, twStocks]);

  if (notices.length === 0) return null;

  function dismiss(key: string) {
    const next = [...new Set([...done, key])];
    setDone(next);
    writeJson(DONE_KEY, next);
  }

  return (
    <section className="space-y-2" aria-label="股利提醒">
      {notices.map(({ event, holding, shares, amount, yieldPct, upcoming }) => (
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
              {upcoming
                ? `每股 $${event.cashDividend} · ${formatShares(shares)} 預估 ${formatMoney(amount, "TWD")}${yieldPct > 0 ? ` · 單次殖利率 ${yieldPct.toFixed(2)}%` : ""}`
                : `預估 ${formatMoney(amount, "TWD")}（${formatShares(shares)}）· 入帳後按「記錄股利」`}
            </p>
          </div>
          {upcoming ? null : (
            <div className="flex shrink-0 flex-col items-end gap-1">
              <Link
                href={`/holdings?dividendStock=${encodeURIComponent(String(holding.ticker))}&amount=${amount}`}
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
