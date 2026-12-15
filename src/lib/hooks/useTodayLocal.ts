"use client";

import { useEffect, useState } from "react";
import { todayLocal } from "@/lib/format";

/** Milliseconds until the next local midnight, plus a small margin. */
function msUntilNextLocalMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1_000, next.getTime() - now.getTime() + 1_000);
}

/**
 * Today's local date (YYYY-MM-DD) that updates at midnight, so a tab left open
 * across a day boundary (e.g. the card statement closing day) re-renders.
 * Also re-checks when the tab becomes visible, since timers stall in sleep.
 */
export function useTodayLocal(): string {
  const [today, setToday] = useState(todayLocal);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      setToday((prev) => {
        const next = todayLocal();
        return next === prev ? prev : next;
      });
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextLocalMidnight());
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return today;
}
