"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import {
  historyRequest,
  mergeMonths,
  nextAsk,
  parseMonthAssets,
  type KeptHistory,
  type MonthAssets,
} from "@/lib/assets/history";
import { assetHistoryKey } from "@/lib/db/owner";
import { safeStorage } from "@/lib/safe-storage";
import { createClient } from "@/lib/supabase/client";

/** Also in memory, so blocked storage does not turn every visit into a request. */
const held = new Map<string, KeptHistory>();

const goodMonths = (value: unknown): MonthAssets[] =>
  Array.isArray(value)
    ? value.map(parseMonthAssets).filter((row): row is MonthAssets => row !== null)
    : [];

function readKept(userId: string): KeptHistory {
  const inMemory = held.get(userId);
  if (inMemory) return inMemory;
  try {
    const raw = JSON.parse(safeStorage.get(assetHistoryKey(userId)) ?? "null") as Partial<KeptHistory> | null;
    return { months: goodMonths(raw?.months), askAfter: Number(raw?.askAfter) || 0 };
  } catch {
    return { months: [], askAfter: 0 };
  }
}

function keep(userId: string, next: KeptHistory) {
  held.set(userId, next);
  safeStorage.set(assetHistoryKey(userId), JSON.stringify(next));
}

/** New month-ends from the server, or null when there was nothing to ask or no answer. */
async function fetchNewMonths(userId: string): Promise<MonthAssets[] | null> {
  const kept = readKept(userId);
  const after = historyRequest(kept, new Date());
  if (after === null || navigator.onLine === false) return null;
  try {
    const { data } = await createClient().auth.getSession();
    if (data.session?.user.id !== userId) return null;
    // Noted before the answer: a server that is down must not be asked on every visit.
    keep(userId, { ...kept, askAfter: nextAsk(new Date(), false) });
    const response = await fetch(`/api/assets${after ? `?after=${after}` : ""}`, {
      headers: { authorization: `Bearer ${data.session.access_token}` },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { months?: unknown };
    const months = mergeMonths(kept.months, goodMonths(body.months));
    keep(userId, { months, askAfter: nextAsk(new Date(), true) });
    return months;
  } catch {
    return null;
  }
}

/** Month-end totals of the signed-in account, oldest first; null when signed out or not read yet. */
export function useAssetHistory(): MonthAssets[] | null {
  const { user } = useAuth();
  const userId = user?.id;
  const [state, setState] = useState<{ userId: string; months: MonthAssets[] } | null>(null);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    const show = (months: MonthAssets[] | null) => {
      if (alive && months) setState({ userId, months });
    };
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void fetchNewMonths(userId).then(show);
    };
    void Promise.resolve(readKept(userId).months).then(show);
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [userId]);

  return state && state.userId === userId ? state.months : null;
}
