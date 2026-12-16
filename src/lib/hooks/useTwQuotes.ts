"use client";

import { useEffect, useMemo, useState } from "react";
import { updateStockMarketPrice } from "@/lib/db/stock-trades";
import type { TwQuote } from "@/lib/quotes/twse";
import { runSync } from "@/lib/sync/engine";
import type { Holding } from "@/lib/types";

const STORAGE_KEY = "record_tw_quotes_v1";
/** End-of-day data: refetching more often than this only burns requests. */
const REFRESH_MS = 2 * 60 * 60 * 1000;

interface StoredQuotes {
  fetchedAt: number;
  codes: string;
  quotes: TwQuote[];
}

function readStored(): StoredQuotes | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredQuotes) : null;
  } catch {
    return null;
  }
}

function writeStored(value: StoredQuotes) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage blocked (private mode): quotes just refetch next time.
  }
}

/**
 * Latest TWSE closes for the book's Taiwan stocks. Also writes the close into
 * each holding's market_price when it changed (about one write per stock per
 * trading day), so 現值／未實現 everywhere follow the market.
 */
export function useTwQuotes(holdings: readonly Holding[]): Map<string, TwQuote> {
  const twStocks = useMemo(
    () => holdings.filter((h) => h.kind === "stock" && !h.deleted_at && h.market !== "US" && h.ticker),
    [holdings],
  );
  const codes = useMemo(
    () => [...new Set(twStocks.map((h) => String(h.ticker).toUpperCase()))].sort().join(","),
    [twStocks],
  );
  const [quotes, setQuotes] = useState<TwQuote[]>([]);

  useEffect(() => {
    if (!codes) return;
    let cancelled = false;
    const stored = readStored();
    const fresh = stored && stored.codes === codes && Date.now() - stored.fetchedAt < REFRESH_MS;
    if (stored && stored.codes === codes) {
      window.requestAnimationFrame(() => {
        if (!cancelled) setQuotes(stored.quotes);
      });
    }
    if (fresh || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return () => {
        cancelled = true;
      };
    }
    void fetch(`/api/quotes/tw?codes=${encodeURIComponent(codes)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { quotes?: TwQuote[] } | null) => {
        if (cancelled || !body?.quotes) return;
        writeStored({ fetchedAt: Date.now(), codes, quotes: body.quotes });
        setQuotes(body.quotes);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [codes]);

  // Persist new closes; skipped when the stored price already matches.
  useEffect(() => {
    if (quotes.length === 0) return;
    const byCode = new Map(quotes.map((q) => [q.code, q]));
    const stale = twStocks.filter((h) => {
      const quote = byCode.get(String(h.ticker).toUpperCase());
      return quote && Math.abs((h.market_price ?? 0) - quote.close) >= 0.005;
    });
    if (stale.length === 0) return;
    void (async () => {
      for (const holding of stale) {
        const quote = byCode.get(String(holding.ticker).toUpperCase());
        if (quote) await updateStockMarketPrice(holding.id, quote.close).catch(() => {});
      }
      void runSync();
    })();
  }, [quotes, twStocks]);

  return useMemo(() => new Map(quotes.map((q) => [q.code, q])), [quotes]);
}
