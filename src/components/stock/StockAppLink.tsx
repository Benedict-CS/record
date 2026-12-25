"use client";

import { liveQuery, type Subscription } from "dexie";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { softBlue } from "@/components/stock/styles";
import { readStockAppRows } from "@/lib/db/stock-app";
import { stockAppHref, stockAppPayload } from "@/lib/stock-app";
import { whenInitialSyncSettled } from "@/lib/sync/engine";

/** Not set = no second app, so no button. */
export const STOCK_APP_URL = process.env.NEXT_PUBLIC_STOCK_APP_URL ?? "";

/**
 * 「帶到股票練習本」. The link is built ahead and stays a plain <a>: opening a
 * page after async work is blocked by some browsers and by installed apps.
 */
export function StockAppLink() {
  const { user } = useAuth();
  const [href, setHref] = useState<string>();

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
          void stockAppHref(STOCK_APP_URL, stockAppPayload(rows)).then((next) => {
            if (alive && turn === latest) setHref(next);
          });
        },
        error: () => setHref(undefined),
      });
    });
    return () => {
      alive = false;
      subscription?.unsubscribe();
    };
  }, [user?.id]);

  if (!STOCK_APP_URL) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      aria-disabled={!href}
      className={`${softBlue} inline-flex shrink-0 items-center gap-1 ${href ? "" : "opacity-60"}`}
    >
      帶到股票練習本
      <svg aria-hidden className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 17 17 7M9 7h8v8" />
      </svg>
    </a>
  );
}
