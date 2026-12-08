"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { useToast } from "@/components/ToastProvider";
import { formatMoney, todayLocal } from "@/lib/format";
import { useAccounts, useRecurringRules } from "@/lib/hooks/useLedgerData";
import { nextUpcomingCharge, upcomingChargeLabel } from "@/lib/recurring";
import { postDueRecurring } from "@/lib/db/recurring-post";
import { db } from "@/lib/db/schema";
import { runSync } from "@/lib/sync/engine";
import type { RecurringRule } from "@/lib/types";

export function UpcomingRecurring() {
  const { book, bookId } = useBook();
  const rules = useRecurringRules();
  const accounts = useAccounts();
  const { show } = useToast();
  const today = todayLocal();
  const currency = book?.currency;
  const [postingId, setPostingId] = useState<string | null>(null);

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.name])),
    [accounts],
  );

  const upcoming = useMemo(() => {
    return rules
      .map((rule) => {
        const next = nextUpcomingCharge({
          startMonth: rule.start_month,
          endMonth: rule.end_month,
          dayOfMonth: rule.day_of_month,
          lastPosted: rule.last_posted,
          today,
        });
        if (!next) return null;
        return { rule, next };
      })
      .filter((row): row is NonNullable<typeof row> => row != null)
      // Show overdue, today, and tomorrow (1 day before)
      .filter(({ next }) => next.daysUntil <= 1)
      .sort((a, b) => a.next.daysUntil - b.next.daysUntil)
      .slice(0, 4);
  }, [rules, today]);

  // Auto-post only due items (today or overdue) when detected
  useEffect(() => {
    if (!bookId) return;
    const hasDue = upcoming.some(({ next }) => next.daysUntil <= 0);
    if (!hasDue) return;
    let cancelled = false;
    void postDueRecurring(bookId, today).then((count) => {
      if (!cancelled && count > 0) void runSync();
    });
    return () => {
      cancelled = true;
    };
  }, [bookId, today, upcoming]);

  const handlePostNow = useCallback(
    async (
      event: React.MouseEvent,
      item: { rule: RecurringRule; next: { date: string; daysUntil: number } },
    ) => {
      event.preventDefault();
      event.stopPropagation();
      const { rule, next } = item;
      if (!bookId || postingId) return;
      setPostingId(rule.id);
      try {
        // If due tomorrow, pass next.date to post ahead of time for that period
        const postDate = next.daysUntil > 0 ? next.date : today;
        const count = await postDueRecurring(bookId, postDate, rule.id);
        const updated = await db.recurring_rules.get(rule.id);
        void runSync();
        if (updated?.last_error) {
          show(updated.last_error, { variant: "error" });
        } else if (count > 0) {
          show(
            next.daysUntil > 0
              ? `已提前入帳 ${rule.name}`
              : `已入帳 ${rule.name}`,
            { variant: "success" },
          );
        } else if (next.daysUntil > 0) {
          show(
            `${rule.name} 尚未到扣款日（${next.date.slice(5).replace("-", "/")}）`,
            { variant: "info" },
          );
        } else {
          show(`${rule.name} 本期已入帳過`, { variant: "info" });
        }
      } catch (err) {
        show(err instanceof Error ? err.message : "入帳失敗", {
          variant: "error",
        });
      } finally {
        setPostingId(null);
      }
    },
    [bookId, today, postingId, show],
  );

  if (upcoming.length === 0) return null;

  const allTomorrow = upcoming.every(({ next }) => next.daysUntil === 1);
  const hasTomorrow = upcoming.some(({ next }) => next.daysUntil === 1);
  const headerTitle = allTomorrow
    ? "明日固定項目提醒"
    : hasTomorrow
      ? "固定項目提醒（含明日）"
      : "今日固定項目";

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              allTomorrow
                ? "bg-amber-500 animate-pulse"
                : "bg-[var(--accent)] animate-pulse"
            }`}
          />
          <p className="text-xs font-semibold text-[var(--ink)]">
            {headerTitle}
          </p>
        </div>
        <Link
          href="/recurring"
          className="min-h-9 inline-flex items-center text-[11px] font-medium text-[var(--accent)] hover:underline active:scale-95"
        >
          每月固定 ›
        </Link>
      </div>

      {allTomorrow ? (
        <p className="mt-0.5 text-[11px] text-[var(--muted)]">
          明日預計自動入帳／扣款，可先確認帳戶餘額：
        </p>
      ) : null}

      <ul className="mt-2 space-y-2">
        {upcoming.map(({ rule, next }) => {
          const kindLabel =
            rule.kind === "income"
              ? "入帳"
              : rule.kind === "invest"
                ? "定期定額"
                : "扣款";
          const [, m, d] = next.date.split("-");
          const shortDate = `${Number(m)}/${Number(d)}`;
          const isTomorrow = next.daysUntil === 1;
          const isToday = next.daysUntil === 0;
          const statusLabel = isTomorrow
            ? `明天 (${shortDate}) 預計${kindLabel}`
            : isToday
              ? `今天 (${shortDate}) 預計${kindLabel}`
              : `${upcomingChargeLabel(next.daysUntil)} (${shortDate})`;
          const accountName = accountMap.get(rule.account_id);

          return (
            <li
              key={rule.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-medium text-[var(--ink)]">
                    {rule.name}
                  </span>
                  <span className="shrink-0 tabular-nums font-semibold text-[var(--ink)]">
                    {formatMoney(rule.amount, currency)}
                  </span>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium border ${
                      isTomorrow
                        ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/40 dark:bg-amber-950/40 dark:text-amber-300"
                        : isToday
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/40 dark:bg-emerald-950/40 dark:text-emerald-300"
                          : "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/40 dark:bg-rose-950/40 dark:text-rose-300"
                    }`}
                  >
                    {isTomorrow ? "明日提醒" : isToday ? "今日扣款" : "待入帳"}
                  </span>
                </div>
                {rule.last_error ? (
                  <p className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-400 truncate">
                    ⚠️ {rule.last_error}
                  </p>
                ) : (
                  <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                    <span>{statusLabel}</span>
                    {accountName ? <span> · {accountName}</span> : null}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={postingId === rule.id}
                onClick={(e) => void handlePostNow(e, { rule, next })}
                className={`shrink-0 min-h-9 min-w-[76px] rounded-xl px-3 py-1.5 text-center text-xs font-medium shadow-2xs transition active:scale-95 disabled:opacity-60 ${
                  isTomorrow
                    ? "border border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    : "bg-[var(--accent)] text-white hover:opacity-90"
                }`}
              >
                {postingId === rule.id
                  ? "處理中…"
                  : rule.last_error
                    ? "重試"
                    : isTomorrow
                      ? "提前入帳"
                      : "立即入帳"}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
