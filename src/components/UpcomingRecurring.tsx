"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { useToast } from "@/components/ToastProvider";
import { formatMoney, formatMonthDay, todayLocal } from "@/lib/format";
import { useAccounts, useRecurringRules } from "@/lib/hooks/useLedgerData";
import { nextUpcomingCharge, upcomingChargeLabel } from "@/lib/recurring";
import { postDueRecurring } from "@/lib/db/recurring-post";
import { db } from "@/lib/db/schema";
import { runSync, whenInitialSyncSettled } from "@/lib/sync/engine";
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
    void whenInitialSyncSettled()
      .then(() => (cancelled ? 0 : postDueRecurring(bookId, today)))
      .then((count) => {
        if (!cancelled && count > 0) void runSync();
      })
      .catch((error: unknown) => {
        console.warn("自動入帳失敗", error);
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
        // Only a write needs uploading; a no-op tap should not hit the cloud.
        if (count > 0 || updated?.sync_status === "pending") void runSync();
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
            `${rule.name} 尚未到扣款日（${formatMonthDay(next.date)}）`,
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

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-[var(--ink)]">每月固定</p>
        <Link
          href="/recurring"
          className="tap-area min-h-9 inline-flex items-center text-[11px] font-medium text-[var(--accent)] hover:underline active:scale-95"
        >
          每月固定 ›
        </Link>
      </div>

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
          const statusLabel =
            next.daysUntil >= 0
              ? `${upcomingChargeLabel(next.daysUntil)} ${shortDate} ${kindLabel}`
              : `${shortDate} ${kindLabel} · ${upcomingChargeLabel(next.daysUntil)}`;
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
                </div>
                {rule.last_error ? (
                  <p className="mt-0.5 truncate text-[11px] text-rose-600">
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
                className={`tap-area shrink-0 min-h-9 min-w-[76px] rounded-xl px-3 py-1.5 text-center text-xs font-medium shadow-2xs transition active:scale-95 disabled:opacity-60 ${
                  isTomorrow
                    ? "border border-[#E2E8F0] bg-[#F8FAFC] text-[#556377] hover:text-[#0F172A]"
                    : "border border-[#BBF7D0] bg-[#F0FDF4] font-semibold text-[#15803D] hover:bg-[#DCFCE7]"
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
