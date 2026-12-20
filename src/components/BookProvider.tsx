"use client";

import { safeStorage } from "@/lib/safe-storage";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { liveQuery } from "dexie";
import { listBooks } from "@/lib/db/crud";
import { postDueRecurring } from "@/lib/db/recurring-post";
import { settleDueStockTrades } from "@/lib/db/stock-trades";
import { todayLocal } from "@/lib/format";
import { runSync, subscribeSyncStatus, whenInitialSyncSettled } from "@/lib/sync/engine";
import { withTabLock } from "@/lib/sync/tab-lock";
import { getOwnerId, readActiveBookId, writeActiveBookId } from "@/lib/db/owner";
import { ensureSeedData } from "@/lib/db/seed";
import type { Book } from "@/lib/types";

type BookContextValue = {
  ready: boolean;
  books: Book[];
  book: Book | null;
  bookId: string | null;
  setBookId: (id: string) => void;
};

const BookContext = createContext<BookContextValue | null>(null);

/**
 * Honor an explicit user preference whenever that book is still live.
 * Otherwise default to TWD — never auto-steal to max-tx (that flipped TWD→MYR).
 */
function pickBookId(rows: Book[], preferred: string | null) {
  if (preferred && rows.some((row) => row.id === preferred)) {
    return preferred;
  }
  const twd = rows.find((row) => row.currency === "TWD");
  return twd?.id ?? rows[0]?.id ?? null;
}

export function BookProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [books, setBooks] = useState<Book[]>([]);
  const [bookId, setBookIdState] = useState<string | null>(null);
  const [ownerId, setOwnerIdState] = useState<string | null>(getOwnerId());
  const userPicked = useRef(false);
  const pickGen = useRef(0);

  useEffect(() => {
    let cancelled = false;
    // One-shot: clear sticky MYR preference written by the old max-tx picker.
    if (typeof window !== "undefined") {
      if (safeStorage.get("ledger_book_pref_v2") !== "1") {
        safeStorage.remove("ledger_active_book_id");
        safeStorage.set("ledger_book_pref_v2", "1");
      }
    }
    // Logged in: the account's books arrive with the first cloud pull and the
    // sync engine seeds defaults only if the account has none. Seeding the
    // device ledger here too would create a second, unused set of rows.
    const boot = getOwnerId() ? Promise.resolve() : ensureSeedData();
    void boot.then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready || ownerId) return;
    // Logged out: make sure this device still has its own ledger to write into.
    void ensureSeedData();
  }, [ready, ownerId]);

  useEffect(() => {
    const onOwner = () => {
      userPicked.current = false;
      setOwnerIdState(getOwnerId());
    };
    window.addEventListener("ledger-owner-changed", onOwner);
    return () => window.removeEventListener("ledger-owner-changed", onOwner);
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const observable = liveQuery(() => listBooks());
    const sub = observable.subscribe({
      next: (rows) => {
        if (cancelled) return;
        setBooks(rows);
        const gen = ++pickGen.current;
        const stored = readActiveBookId(ownerId);

        // Prefer in-memory selection after the user explicitly switched.
        setBookIdState((current) => {
          if (cancelled || gen !== pickGen.current) return current;

          const preferred =
            userPicked.current && current && rows.some((r) => r.id === current)
              ? current
              : stored;

          const next = pickBookId(rows, preferred);
          if (!next || current === next) {
            // Still persist when preferred was invalid (soft-deleted twin).
            if (next && stored !== next) {
              writeActiveBookId(next, ownerId);
            }
            return current ?? next;
          }
          writeActiveBookId(next, ownerId);
          return next;
        });
      },
      error: () => {
        if (!cancelled) setBooks([]);
      },
    });

    // Sync engine may adopt KEEP after collapse in the same tab.
    const onAdopt = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id || cancelled) return;
      userPicked.current = false;
      setBookIdState(id);
    };
    window.addEventListener("ledger-active-book", onAdopt);

    return () => {
      cancelled = true;
      sub.unsubscribe();
      window.removeEventListener("ledger-active-book", onAdopt);
    };
  }, [ready, ownerId]);

  useEffect(() => {
    if (!ready || !bookId) return;
    let cancelled = false;

    // Focus and visibilitychange fire together, and every sync ends with a
    // "synced" event. Run one pass at a time, fold triggers that land during a
    // pass into one follow-up, and sync once per pass that actually wrote.
    let running = false;
    let again = false;
    let lastStartedAt = 0;

    const runPass = async () => {
      running = true;
      lastStartedAt = Date.now();
      try {
        // Never post or settle on stale local data: wait for the first pull.
        await whenInitialSyncSettled();
        if (cancelled) return;
        do {
          again = false;
          const [posted, settled] = await Promise.allSettled([
            postDueRecurring(bookId),
            withTabLock(`record-stock-settle:${bookId}`, () =>
              settleDueStockTrades(bookId, todayLocal()),
            ),
          ]);
          let wrote = 0;
          for (const result of [posted, settled]) {
            if (result.status === "fulfilled") wrote += result.value;
            else console.warn("自動入帳失敗", result.reason);
          }
          if (!cancelled && wrote > 0) void runSync();
        } while (again && !cancelled);
      } finally {
        running = false;
      }
    };

    /** `throttle` skips a trigger that comes within 10s of the last pass. */
    const triggerPost = (throttle = false) => {
      if (cancelled) return;
      if (running) {
        again = true;
        return;
      }
      if (throttle && Date.now() - lastStartedAt < 10_000) return;
      void runPass();
    };

    // 1. Initial run on book ready
    triggerPost();

    // 2. Window focus and visibility changes (e.g. mobile PWA wakes up from background)
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerPost(true);
      }
    };
    const onFocus = () => triggerPost(true);
    const onOnline = () => triggerPost(true);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);

    // 3. Cloud sync listener: when cloud sync completes pulling rules, auto-post due items
    const unsubSync = subscribeSyncStatus((status) => {
      if (status === "synced") {
        triggerPost();
      }
    });

    // 4. Periodic check every 60s for day rollover while keeping the app open
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") triggerPost(true);
    }, 60_000);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      unsubSync();
      window.clearInterval(interval);
    };
  }, [ready, bookId]);

  const setBookId = useCallback((id: string) => {
    userPicked.current = true;
    writeActiveBookId(id, getOwnerId());
    setBookIdState(id);
  }, []);

  const book = useMemo(
    () => books.find((row) => row.id === bookId) ?? null,
    [books, bookId],
  );

  const value = useMemo(
    () => ({ ready, books, book, bookId, setBookId }),
    [ready, books, book, bookId, setBookId],
  );

  return <BookContext.Provider value={value}>{children}</BookContext.Provider>;
}

export function useBook() {
  const ctx = useContext(BookContext);
  if (!ctx) {
    throw new Error("useBook must be used within BookProvider");
  }
  return ctx;
}
