"use client";

import { liveQuery, type Subscription } from "dexie";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { softBlue } from "@/components/stock/styles";
import { readStockAppRows } from "@/lib/db/stock-app";
import { stockAppHref, stockAppMark, stockAppPayload } from "@/lib/stock-app";
import { whenInitialSyncSettled } from "@/lib/sync/engine";

/** Not set = no second app, so no button. */
export const STOCK_APP_URL = process.env.NEXT_PUBLIC_STOCK_APP_URL ?? "";

const SENT_KEY = "record_stock_app_sent";

export interface StockAppHandover {
  href?: string;
  /** This device has buys or sells it has not handed to the stock app. */
  pending: boolean;
  markSent: () => void;
}

/**
 * The link is built ahead: opening a page after async work is blocked by some
 * browsers and by installed apps.
 */
export function useStockAppHandover(): StockAppHandover {
  const { user } = useAuth();
  const sentKey = `${SENT_KEY}:${user?.id ?? "local"}`;
  const [link, setLink] = useState<{ href: string; mark: string }>();
  const [sent, setSent] = useState("");

  useEffect(() => {
    if (!STOCK_APP_URL) return;
    let latest = 0;
    let alive = true;
    let subscription: Subscription | undefined;
    // Old local rows would take trades away over there, so pull first.
    void whenInitialSyncSettled().then(() => {
      if (!alive) return;
      subscription = liveQuery(readStockAppRows).subscribe({
        next: (rows) => {
          const turn = ++latest;
          const payload = stockAppPayload(rows);
          void stockAppHref(STOCK_APP_URL, payload).then((href) => {
            if (!alive || turn !== latest) return;
            try {
              setSent(localStorage.getItem(sentKey) ?? "");
            } catch {}
            setLink({ href, mark: stockAppMark(payload) });
          });
        },
        error: () => setLink(undefined),
      });
    });
    return () => {
      alive = false;
      subscription?.unsubscribe();
    };
  }, [sentKey]);

  const mark = link?.mark ?? "";
  const markSent = useCallback(() => {
    setSent(mark);
    try {
      localStorage.setItem(sentKey, mark);
    } catch {}
  }, [mark, sentKey]);

  return useMemo(
    () => ({ href: link?.href, pending: mark !== "" && mark !== sent, markSent }),
    [link?.href, mark, sent, markSent],
  );
}

/** 「帶到股票練習本」: a plain <a>, so every browser lets it open. */
export function StockAppLink({ handover }: { handover: StockAppHandover }) {
  const { href, markSent } = handover;
  if (!STOCK_APP_URL) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      aria-disabled={!href}
      onClick={href ? markSent : undefined}
      className={`${softBlue} inline-flex shrink-0 items-center gap-1 ${href ? "" : "opacity-60"}`}
    >
      帶到股票練習本
      <svg aria-hidden className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 17 17 7M9 7h8v8" />
      </svg>
    </a>
  );
}
