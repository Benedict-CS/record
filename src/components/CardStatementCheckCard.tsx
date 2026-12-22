"use client";

import { safeStorage } from "@/lib/safe-storage";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useBook } from "@/components/BookProvider";
import { formatMoney, formatMonthDay } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";

const DONE_KEY = "record_card_check_done_v1";
/** Ask during the first two weeks after closing, before the due date. */
const ASK_DAYS = 14;

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function readDone(): string[] {
  try {
    const raw = safeStorage.get(DONE_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * Home card after each statement closes (8th): compare the app's 待繳 with
 * the bank's bill once, so a wrong figure is caught before the due date.
 */
export function CardStatementCheckCard({
  statementDate,
  dueDate,
  unpaid,
  hasCards,
  fallback = null,
}: {
  statementDate: string | null;
  dueDate: string | null;
  unpaid: number;
  hasCards: boolean;
  /** Shown instead when there is nothing to check (e.g. the 待繳卡費 pill). */
  fallback?: ReactNode;
}) {
  const { bookId, book } = useBook();
  const today = useTodayLocal();
  const [done, setDone] = useState<string[] | null>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDone(readDone()));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  if (!hasCards || !bookId || !statementDate || !dueDate || done === null) return <>{fallback}</>;
  const key = `${bookId}_${statementDate}`;
  const age = daysBetween(statementDate, today);
  // Nothing left to compare once the bill is paid (the pill shows the next bill).
  if (unpaid <= 0 || done.includes(key) || age < 0 || age > ASK_DAYS || today > dueDate) return <>{fallback}</>;

  function confirmSame() {
    const next = [...new Set([...(done ?? []), key])].slice(-24);
    setDone(next);
    try {
      safeStorage.set(DONE_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the card shows again next visit, which is harmless.
    }
  }

  return (
    <section
      className="flex items-center gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 sm:col-span-2"
      aria-label="卡費帳單核對"
    >
      <span className="flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#D97706]" aria-hidden>
        <svg className="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 10h18M7 15h4" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-[#92400E]">
          {formatMonthDay(statementDate)} 卡費帳單核對
        </p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-[#475569]">
          App 記錄待繳卡費 {formatMoney(unpaid, book?.currency)}（{formatMonthDay(dueDate)} 截止），和銀行帳單一樣嗎？
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-stretch gap-1 md:flex-row md:items-center">
        <button
          type="button"
          onClick={confirmSame}
          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#BBF7D0] bg-white px-3 text-xs font-semibold text-[#15803D] shadow-2xs transition hover:bg-[#F0FDF4] active:scale-95"
        >
          一樣
        </button>
        <Link
          href="/holdings?updateCardDebt=1"
          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#FDE68A] bg-white px-3 text-xs font-semibold text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95"
        >
          不一樣
        </Link>
      </div>
    </section>
  );
}
