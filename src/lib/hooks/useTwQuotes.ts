"use client";

import { safeStorage } from "@/lib/safe-storage";
import { useEffect, useMemo, useState } from "react";
import { db } from "@/lib/db/schema";
import { updateStockMarketPrice, updateStockUsdTwdRate } from "@/lib/db/stock-trades";
import type { StockQuote } from "@/lib/quotes/finnhub";
import {
  isTwMarketOpen,
  isUsMarketOpen,
  latestTwCloseDate,
  latestUsCloseDate,
  marketToday,
  shouldRefetchQuotes,
} from "@/lib/quotes/market-close";
import { pullBeforeAutoWrites, runSync, whenInitialSyncSettled } from "@/lib/sync/engine";
import type { Holding } from "@/lib/types";


interface StoredQuotes {
  fetchedAt: number;
  codes: string;
  quotes: StockQuote[];
}

function readStored(key: string): StoredQuotes | null {
  try {
    const raw = safeStorage.get(key);
    return raw ? (JSON.parse(raw) as StoredQuotes) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: StoredQuotes) {
  try {
    safeStorage.set(key, JSON.stringify(value));
  } catch {
    // Storage blocked (private mode): quotes just refetch next time.
  }
}

/** While a market is open and the page is visible: one intraday refresh per 5 minutes. */
const LIVE_REFRESH_MS = 5 * 60 * 1000;
/** After the bell: how soon to ask again while the official close is not out yet. */
const CLOSE_RETRY_MS = 10 * 60 * 1000;
/** After an empty or error answer: without this, a down source was asked every minute. */
const FAILED_RETRY_MS = 5 * 60 * 1000;
/** Last failed answer per endpoint + codes, shared by every page of this tab. */
const lastFailure = new Map<string, number>();

/**
 * One market's quotes. Market open + page visible → intraday price every
 * 5 minutes (shown only, never stored). Otherwise → the official close, fetched
 * once it should exist. Nothing runs in the background or while hidden.
 */
function useMarketQuotes(
  storageKey: string,
  endpoint: string,
  param: string,
  codes: string,
  latestCloseDate: () => string,
  isOpen: () => boolean,
) {
  const [quotes, setQuotes] = useState<StockQuote[]>([]);
  useEffect(() => {
    if (!codes) return;
    let cancelled = false;
    let inFlight = false;

    const stored = readStored(storageKey);
    if (stored && stored.codes === codes) {
      window.requestAnimationFrame(() => {
        if (!cancelled) setQuotes(stored.quotes);
      });
    }

    const tick = () => {
      if (cancelled || inFlight || document.hidden) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const current = readStored(storageKey);
      const sameCodes = current?.codes === codes;
      const cachedLive = sameCodes && Boolean(current?.quotes.some((q) => q.live));
      const age = current ? Date.now() - current.fetchedAt : Infinity;
      const open = isOpen();
      let due: boolean;
      if (open) {
        due = !sameCodes || age >= LIVE_REFRESH_MS;
      } else if (cachedLive) {
        // The session ended on an intraday price: get the official close.
        due = age >= CLOSE_RETRY_MS;
      } else {
        // Fetch only once a newer close should exist (after 台股 15:00 / 美股 close).
        due = !sameCodes || shouldRefetchQuotes({
          cachedDates: current?.quotes.map((quote) => quote.date) ?? [],
          fetchedAt: current?.fetchedAt ?? null,
          expectedDate: latestCloseDate(),
        });
      }
      const requestKey = `${endpoint}|${codes}`;
      if (!due || Date.now() - (lastFailure.get(requestKey) ?? 0) < FAILED_RETRY_MS) return;
      inFlight = true;
      void fetch(`${endpoint}?${param}=${encodeURIComponent(codes)}${open ? "&live=1" : ""}`, {
        // A hung request would block every later refresh of this page.
        signal: AbortSignal.timeout?.(35_000),
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { quotes?: StockQuote[] } | null) => {
          const next = body?.quotes ?? [];
          if (next.length === 0) lastFailure.set(requestKey, Date.now());
          else lastFailure.delete(requestKey);
          if (cancelled) return;
          const previous = sameCodes ? current?.quotes ?? [] : [];
          const newest = (list: StockQuote[]) => list.reduce((max, q) => (q.date > max ? q.date : max), "");
          // Older than the price we already show: not news yet.
          if (next.length === 0 || newest(next) < newest(previous)) {
            if (current && sameCodes) writeStored(storageKey, { ...current, fetchedAt: Date.now() });
            return;
          }
          // A code with no trade yet this session keeps its previous price.
          const merged = [...next, ...previous.filter((old) => !next.some((q) => q.code === old.code))];
          writeStored(storageKey, { fetchedAt: Date.now(), codes, quotes: merged });
          setQuotes(merged);
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };

    tick();
    // Cheap clock check each minute; the network is only used when due.
    const timer = window.setInterval(tick, 60_000);
    const onVisible = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [storageKey, endpoint, param, codes, latestCloseDate, isOpen]);
  return quotes;
}

function tickerCodes(stocks: readonly Holding[]) {
  return [...new Set(stocks.map((h) => String(h.ticker).toUpperCase()))].sort().join(",");
}

/**
 * Latest closes for the book's stocks: TWSE for 台股, Finnhub for US (VOO).
 * Also writes each close into the holding's market_price when it changed
 * (about one write per stock per trading day), so 現值／未實現 follow the
 * market everywhere. Keys of the returned map are upper-case tickers.
 */
export function useTwQuotes(holdings: readonly Holding[]): Map<string, StockQuote> {
  const stocks = useMemo(
    () => holdings.filter((h) => h.kind === "stock" && !h.deleted_at && h.ticker),
    [holdings],
  );
  const twCodes = useMemo(() => tickerCodes(stocks.filter((h) => h.market !== "US")), [stocks]);
  const usCodes = useMemo(() => tickerCodes(stocks.filter((h) => h.market === "US")), [stocks]);
  const tw = useMarketQuotes("record_tw_quotes_v1", "/api/quotes/tw", "codes", twCodes, latestTwCloseDate, isTwMarketOpen);
  const us = useMarketQuotes("record_us_quotes_v1", "/api/quotes/us", "symbols", usCodes, latestUsCloseDate, isUsMarketOpen);
  const byCode = useMemo(() => new Map([...tw, ...us].map((q) => [q.code.toUpperCase(), q])), [tw, us]);

  // Persist official closes only (intraday prices are shown, never stored),
  // and only when the stored price differs: about one write per stock per day.
  // Yesterday's close, remembered on this device, must not replace the newer one
  // another device has stored.
  useEffect(() => {
    if (byCode.size === 0) return;
    const newest = { TW: latestTwCloseDate(), US: latestUsCloseDate() };
    const stale = stocks.filter((h) => {
      const quote = byCode.get(String(h.ticker).toUpperCase());
      return quote && !quote.live && quote.date >= newest[h.market === "US" ? "US" : "TW"] &&
        Math.abs((h.market_price ?? 0) - quote.close) >= 0.005;
    });
    if (stale.length === 0) return;
    void (async () => {
      // A price write saves the whole holding row, so on a page that stayed open
      // it would undo a trade or an edit made on another device: pull first.
      await whenInitialSyncSettled();
      await pullBeforeAutoWrites(stale.map((h) => `price:${h.id}:${byCode.get(String(h.ticker).toUpperCase())?.date}`));
      for (const holding of stale) {
        const quote = byCode.get(String(holding.ticker).toUpperCase());
        if (quote) await updateStockMarketPrice(holding.id, quote.close).catch(() => {});
      }
      void runSync();
    })();
  }, [byCode, stocks]);

  // Value US holdings at the broker's rate (it changes once a day in Taipei, see the
  // route); each real deduction keeps its own rate on the trade. At most twice a day.
  const usBookId = stocks.find((h) => h.market === "US")?.book_id ?? null;
  useEffect(() => {
    if (!usBookId) return;
    const key = "record_fx_usdtwd_v3";
    let stored: { fetchedAt: number; rate?: number } | null = null;
    try {
      stored = JSON.parse(safeStorage.get(key) ?? "null");
    } catch {
      stored = null;
    }
    let cancelled = false;
    // Put the rate on the book if this device's copy lacks it (no network).
    const applyRate = async (rate: number) => {
      await whenInitialSyncSettled();
      const isNew = async () => {
        const book = await db.books.get(usBookId);
        return Boolean(book) && Math.abs((book?.stock_usd_twd_rate ?? 0) - rate) >= 0.005;
      };
      if (cancelled || !(await isNew())) return;
      await pullBeforeAutoWrites([`fx:${usBookId}:${rate}`]);
      if (cancelled || !(await isNew())) return;
      await updateStockUsdTwdRate(usBookId, rate);
      void runSync();
    };
    if (
      stored &&
      Date.now() - stored.fetchedAt < 12 * 60 * 60 * 1000 &&
      marketToday("TW", new Date(stored.fetchedAt)) === marketToday("TW")
    ) {
      if (stored.rate && stored.rate > 0) void applyRate(stored.rate).catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    void fetch("/api/fx/usdtwd")
      .then((response) => (response.ok ? response.json() : null))
      .then(async (body: { rate?: number } | null) => {
        if (cancelled || !body?.rate) return;
        await applyRate(body.rate);
        safeStorage.set(key, JSON.stringify({ fetchedAt: Date.now(), rate: body.rate }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [usBookId]);

  return byCode;
}
