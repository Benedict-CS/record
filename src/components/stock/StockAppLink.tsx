"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { softBlue } from "@/components/stock/styles";
import { createClient } from "@/lib/supabase/client";

/** Not set = no second app, so no button. */
export const STOCK_APP_URL = (process.env.NEXT_PUBLIC_STOCK_APP_URL ?? "").replace(/\/+$/, "");

type LinkCode = { userId: string; code: string; expires_at: number };

const RENEW_BEFORE_MS = 12 * 60 * 60 * 1000;
let held: LinkCode | null = null;

/** The code that connects the stock app. It lasts a day, so once per app start is enough. */
async function loadLinkCode(userId: string): Promise<LinkCode | null> {
  if (held?.userId === userId && held.expires_at - Date.now() > RENEW_BEFORE_MS) return held;
  try {
    const { data } = await createClient().auth.getSession();
    if (data.session?.user.id !== userId) return null;
    const response = await fetch("/api/stock-app", {
      headers: { authorization: `Bearer ${data.session.access_token}` },
    });
    if (!response.ok) return null;
    held = { userId, ...((await response.json()) as Omit<LinkCode, "userId">) };
    return held;
  } catch {
    return null;
  }
}

const openedKey = (userId: string) => `record_stock_app_opened:${userId}`;

export interface StockAppLinkState {
  href: string;
  /** The connecting link has not been pressed on this device yet. */
  isNew: boolean;
  onOpen: () => void;
}

/**
 * The link is ready before it is pressed: opening a page after async work is
 * blocked by some browsers and by installed apps. Without a code (offline, not
 * signed in) it still opens the stock app, just without connecting it.
 */
export function useStockAppLink(): StockAppLinkState {
  const { user } = useAuth();
  const userId = user?.id;
  const [link, setLink] = useState<LinkCode | null>(null);
  const [isNew, setIsNew] = useState(false);

  useEffect(() => {
    if (!STOCK_APP_URL || !userId) return;
    let alive = true;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void loadLinkCode(userId).then((next) => {
        if (!alive || !next) return;
        setLink(next);
        try {
          setIsNew(localStorage.getItem(openedKey(userId)) === null);
        } catch {}
      });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [userId]);

  const code = link && link.userId === userId ? link.code : null;
  const onOpen = useCallback(() => {
    if (!userId || !code) return;
    setIsNew(false);
    try {
      localStorage.setItem(openedKey(userId), "1");
    } catch {}
  }, [userId, code]);

  return {
    // After the #, so the code is never sent to the server of the page.
    href: code ? `${STOCK_APP_URL}/#rec-2${code}` : STOCK_APP_URL,
    isNew: isNew && code !== null,
    onOpen,
  };
}

/** 「開股票練習本」: opens the stock app and connects it, after which it reads new trades by itself. */
export function StockAppLink({ link }: { link: StockAppLinkState }) {
  if (!STOCK_APP_URL) return null;
  return (
    <a
      href={link.href}
      target="_blank"
      rel="noopener"
      onClick={link.onOpen}
      className={`${softBlue} inline-flex shrink-0 items-center gap-1`}
    >
      開股票練習本
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M7 17 17 7M9 7h8v8" />
      </svg>
    </a>
  );
}
