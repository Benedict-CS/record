"use client";

import { useEffect, useMemo, useState } from "react";
import { db } from "@/lib/db/schema";
import { updateStockMarketPrice, updateStockUsdTwdRate } from "@/lib/db/stock-trades";
import type { StockQuote } from "@/lib/quotes/finnhub";
import { latestTwCloseDate, latestUsCloseDate, shouldRefetchQuotes } from "@/lib/quotes/market-close";
import { runSync, whenInitialSyncSettled } from "@/lib/sync/engine";
import type { Holding } from "@/lib/types";


interface StoredQuotes {
  fetchedAt: number;
  codes: string;
  quotes: StockQuote[];
}

function readStored(key: string): StoredQuotes | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as StoredQuotes) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: StoredQuotes) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked (private mode): quotes just refetch next time.
  }
}

/** Fetch one market's quotes, served from localStorage while fresh. */
function useMarketQuotes(
  storageKey: string,
  endpoint: string,
  param: string,
  codes: string,
  latestCloseDate: () => string,
) {
  const [quotes, setQuotes] = useState<StockQuote[]>([]);
  useEffect(() => {
    if (!codes) return;
    let cancelled = false;
    const stored = readStored(storageKey);
    const sameCodes = stored?.codes === codes;
    // Fetch only once a newer close should exist (after 台股 15:00 / 美股 close),
    // so a normal day is one request per market, right after the close.
    const fresh = Boolean(stored && sameCodes) && !shouldRefetchQuotes({
      cachedDates: stored?.quotes.map((quote) => quote.date) ?? [],
      fetchedAt: stored?.fetchedAt ?? null,
      expectedDate: latestCloseDate(),
    });
    if (stored && sameCodes) {
      window.requestAnimationFrame(() => {
        if (!cancelled) setQuotes(stored.quotes);
      });
    }
    if (fresh || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return () => {
        cancelled = true;
      };
    }
    void fetch(`${endpoint}?${param}=${encodeURIComponent(codes)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { quotes?: StockQuote[] } | null) => {
        if (cancelled || !body?.quotes || body.quotes.length === 0) return;
        writeStored(storageKey, { fetchedAt: Date.now(), codes, quotes: body.quotes });
        setQuotes(body.quotes);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [storageKey, endpoint, param, codes, latestCloseDate]);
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
  const tw = useMarketQuotes("record_tw_quotes_v1", "/api/quotes/tw", "codes", twCodes, latestTwCloseDate);
  const us = useMarketQuotes("record_us_quotes_v1", "/api/quotes/us", "symbols", usCodes, latestUsCloseDate);
  const byCode = useMemo(() => new Map([...tw, ...us].map((q) => [q.code.toUpperCase(), q])), [tw, us]);

  // Persist new closes; skipped when the stored price already matches.
  useEffect(() => {
    if (byCode.size === 0) return;
    const stale = stocks.filter((h) => {
      const quote = byCode.get(String(h.ticker).toUpperCase());
      return quote && Math.abs((h.market_price ?? 0) - quote.close) >= 0.005;
    });
    if (stale.length === 0) return;
    void (async () => {
      // Price writes touch the whole holding row: only after the first pull.
      await whenInitialSyncSettled();
      for (const holding of stale) {
        const quote = byCode.get(String(holding.ticker).toUpperCase());
        if (quote) await updateStockMarketPrice(holding.id, quote.close).catch(() => {});
      }
      void runSync();
    })();
  }, [byCode, stocks]);

  // Value US holdings at the market USD/TWD (like the broker's 昨收匯率);
  // each real deduction keeps its own rate on the trade. At most twice a day.
  const usBookId = stocks.find((h) => h.market === "US")?.book_id ?? null;
  useEffect(() => {
    if (!usBookId) return;
    const key = "record_fx_usdtwd_v1";
    let stored: { fetchedAt: number } | null = null;
    try {
      stored = JSON.parse(window.localStorage.getItem(key) ?? "null");
    } catch {
      stored = null;
    }
    if (stored && Date.now() - stored.fetchedAt < 12 * 60 * 60 * 1000) return;
    let cancelled = false;
    void fetch("/api/fx/usdtwd")
      .then((response) => (response.ok ? response.json() : null))
      .then(async (body: { rate?: number } | null) => {
        if (cancelled || !body?.rate) return;
        try {
          window.localStorage.setItem(key, JSON.stringify({ fetchedAt: Date.now(), rate: body.rate }));
        } catch {
          // Storage blocked: refetch next time.
        }
        await whenInitialSyncSettled();
        const book = await db.books.get(usBookId);
        if (!book || Math.abs((book.stock_usd_twd_rate ?? 0) - body.rate) < 0.005) return;
        await updateStockUsdTwdRate(usBookId, body.rate);
        void runSync();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [usBookId]);

  return byCode;
}
