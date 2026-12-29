"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { monthBudgetTotal } from "@/lib/budget-calc";
import { monthSummary } from "@/lib/month-summary";
import { throughToday } from "@/lib/format";
import {
  useBudgetsThroughYear,
  useCategories,
  useDateTransactionsQuery,
  useMonthTransactions,
  useSeedReady,
} from "@/lib/hooks/useLedgerData";
import { clampBudgetPct } from "@/lib/reminder-copy";
import {
  getReminderSettingsServerSnapshot,
  getReminderSettingsSnapshot,
  localDateKey,
  notifyIfDue,
  publishReminderClock,
  pullReminderFromCloud,
  registerDailyReminderSync,
  subscribeReminderSettings,
} from "@/lib/reminder";
import { useAuth } from "@/components/AuthProvider";
import { syncPushSubscription } from "@/lib/push/cloud";

/** Re-check once a minute so a notification can fire after the chosen time. */
const TICK_MS = 60_000;

type Listener = () => void;

function subscribeMinuteClock(listener: Listener) {
  const tick = window.setInterval(listener, TICK_MS);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.clearInterval(tick);
    document.removeEventListener("visibilitychange", listener);
  };
}

function getMinuteClockSnapshot() {
  return Math.floor(Date.now() / TICK_MS);
}

function getMinuteClockServerSnapshot() {
  return 0;
}

/**
 * App-wide ticker. Lives in the shell so the daily notification is not
 * limited to the Settings page. Renders nothing.
 */
export function ReminderWatcher() {
  const ready = useSeedReady();
  const minuteBucket = useSyncExternalStore(
    subscribeMinuteClock,
    getMinuteClockSnapshot,
    getMinuteClockServerSnapshot,
  );
  const today = minuteBucket > 0 ? localDateKey(new Date()) : "";
  const year = today ? Number(today.slice(0, 4)) : 0;
  const month = today ? Number(today.slice(5, 7)) : 0;
  const { items, loading } = useDateTransactionsQuery(today);
  const monthTx = useMonthTransactions(year || 2000, month || 1, Boolean(today));
  const budgets = useBudgetsThroughYear(year || 2000);
  const expenseCategories = useCategories("expense");
  const settings = useSyncExternalStore(
    subscribeReminderSettings,
    getReminderSettingsSnapshot,
    getReminderSettingsServerSnapshot,
  );
  const userId = useAuth().user?.id;
  const hasEntryToday = items.length > 0;
  const budgetUsedPct = useMemo(() => {
    if (!today) return null;
    const categoryIds = expenseCategories.map((category) => category.id);
    const spent = monthSummary(throughToday(monthTx, today)).selfPay;
    return clampBudgetPct(spent, monthBudgetTotal({ budgets, categoryIds, year, month }));
  }, [budgets, year, month, expenseCategories, monthTx, today]);

  useEffect(() => {
    if (!ready) return;
    void pullReminderFromCloud();
    void syncPushSubscription();
    // Signing out dropped this device's push address: a new sign-in needs one.
  }, [ready, settings.enabled, userId]);

  useEffect(() => {
    if (!ready || minuteBucket <= 0 || loading || !today) return;

    const now = new Date();
    void publishReminderClock({
      lastEntryDate: hasEntryToday ? today : null,
    });
    notifyIfDue(hasEntryToday, now, {
      todayCount: items.length,
      budgetUsedPct,
    });
    void registerDailyReminderSync();
  }, [
    ready,
    minuteBucket,
    loading,
    hasEntryToday,
    items.length,
    budgetUsedPct,
    today,
    settings.enabled,
    settings.time,
  ]);

  return null;
}
