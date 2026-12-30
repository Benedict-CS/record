"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BottomSheet } from "@/components/BottomSheet";
import { PendingHomeLink } from "@/components/PendingList";
import { UpcomingRecurring } from "@/components/UpcomingRecurring";
import { StockBuyReminderCard } from "@/components/StockBuyReminderCard";
import { BackupNudge } from "@/components/BackupNudge";
import { useBook } from "@/components/BookProvider";
import { MonthSummary } from "@/components/MonthSummary";
import { TransactionEditor } from "@/components/TransactionEditor";
import { TransactionForm } from "@/components/TransactionForm";
import { TransactionList } from "@/components/TransactionList";
import type { LedgerMovementEntry } from "@/components/TransactionList";
import { listStockSettlementMovements } from "@/lib/stock-settlement-movements";
import { useToast } from "@/components/ToastProvider";
import {
  findLatestTransactionMonth,
  listTransactionsForMonth,
} from "@/lib/db/crud";
import { postDueRecurring } from "@/lib/db/recurring-post";
import { formatDayHeading, formatMoney, formatMonthDay } from "@/lib/format";
import { clampLedgerPeriod } from "@/lib/period-jump";
import { INVESTMENT_START_MONTH } from "@/lib/taiwan-business-day";
import {
  useAccounts,
  useCategories,
  useCreditCardSummary,
  useHoldings,
  useLedgerEndYear,
  useMonthTransactionsQuery,
  useSeedReady,
  useStockTrades,
} from "@/lib/hooks/useLedgerData";
import { useDiscardGuard } from "@/lib/hooks/useDiscardGuard";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import type { Transaction } from "@/lib/types";
import { statementDueDate } from "@/lib/credit-card";
import { CardStatementCheckCard } from "@/components/CardStatementCheckCard";
import { DividendNoticeCard } from "@/components/DividendNoticeCard";
import { ReviewPopup } from "@/components/reports/ReviewPopup";
import { whenInitialSyncSettled } from "@/lib/sync/engine";

/** Stable empty list, so filtering does not regroup the ledger every render. */
const NO_MOVEMENTS: LedgerMovementEntry[] = [];

export function HomePage() {
  const ready = useSeedReady();
  const { book, bookId } = useBook();
  const today = useTodayLocal();
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));
  const [year, setYear] = useState(currentYear);
  const [month, setMonth] = useState(currentMonth);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  /** When set, the add sheet is for this day. Null means today (the FAB). */
  const [addDate, setAddDate] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<
    "all" | "expense" | "income" | "hold"
  >("all");
  /** Day to bring into view after a jump or a save. */
  const [scrollDate, setScrollDate] = useState<string | null>(null);
  const { show } = useToast();
  const openedForBook = useRef<string | null>(null);
  const pinnedPeriod = useRef(false);

  const accounts = useAccounts();
  const categories = useCategories();
  const holdings = useHoldings();
  const stockTrades = useStockTrades();
  const creditSummary = useCreditCardSummary();
  const { items: transactions, loading: txLoading } = useMonthTransactionsQuery(
    year,
    month,
  );
  // Until the first month is read, the page would show $0 and「還沒有紀錄」.
  const [openedBook, setOpenedBook] = useState<string | null>(null);
  if (ready && bookId && !txLoading && openedBook !== bookId) setOpenedBook(bookId);
  const opened = ready && openedBook !== null && openedBook === bookId;
  const endYear = useLedgerEndYear();

  // /?y=2025&m=12 opens that month (year report). Done before the empty-month jump.
  useEffect(() => {
    if (endYear == null) return;
    const params = new URLSearchParams(window.location.search);
    const nextYear = Number(params.get("y"));
    const nextMonth = Number(params.get("m"));
    if (!nextYear || nextMonth < 1 || nextMonth > 12) return;
    const period = clampLedgerPeriod(nextYear, nextMonth, endYear);
    pinnedPeriod.current = true;
    // The query string exists only in the browser, so the server render stays on this month.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    setYear(period.year);
    setMonth(period.month);
    const url = new URL(window.location.href);
    url.searchParams.delete("y");
    url.searchParams.delete("m");
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, "", next);
  }, [endYear]);

  // Deep link /#quick-add (reminder, other pages) opens the add sheet.
  useEffect(() => {
    function openFromHash() {
      if (window.location.hash === "#quick-add") {
        setAddDate(null);
        setAddOpen(true);
      }
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  useEffect(() => {
    if (!ready || txLoading) return;
    const match = window.location.hash.match(/^#day-(\d{4}-\d{2}-\d{2})$/);
    if (!match) return;
    const isoDate = match[1];
    if (
      Number(isoDate.slice(0, 4)) !== year ||
      Number(isoDate.slice(5, 7)) !== month ||
      !transactions.some((transaction) => transaction.date === isoDate)
    ) {
      return;
    }
    const timeout = window.setTimeout(() => {
      document
        .getElementById(`day-${isoDate}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    return () => window.clearTimeout(timeout);
  }, [ready, txLoading, transactions, year, month]);

  // Scroll to a day once its month has loaded (another month takes longer).
  useEffect(() => {
    if (!scrollDate || txLoading) return;
    const timeout = window.setTimeout(() => {
      document
        .getElementById(`day-${scrollDate}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      setScrollDate(null);
    }, 80);
    return () => window.clearTimeout(timeout);
  }, [scrollDate, txLoading, transactions]);

  // Ensure due recurring transactions are posted whenever user lands on home
  useEffect(() => {
    if (!ready || !bookId) return;
    void whenInitialSyncSettled().then(() => postDueRecurring(bookId));
  }, [ready, bookId]);

  // If this month is empty, open the latest month that still has data
  // (once per book). Stay on the real current month when the book is empty.
  useEffect(() => {
    if (!ready || !bookId) return;
    if (pinnedPeriod.current) {
      openedForBook.current = bookId;
      return;
    }
    if (txLoading) return;
    if (transactions.length > 0) {
      openedForBook.current = bookId;
      return;
    }
    if (openedForBook.current === bookId) return;
    let cancelled = false;
    void (async () => {
      const current = await listTransactionsForMonth(
        bookId,
        currentYear,
        currentMonth,
      );
      if (cancelled) return;
      if (current.length > 0) {
        openedForBook.current = bookId;
        return;
      }
      const latest = await findLatestTransactionMonth(bookId);
      if (cancelled) return;
      openedForBook.current = bookId;
      if (
        latest &&
        (latest.year !== currentYear || latest.month !== currentMonth)
      ) {
        const next = clampLedgerPeriod(latest.year, latest.month, endYear);
        setYear(next.year);
        setMonth(next.month);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, bookId, currentYear, currentMonth, txLoading, transactions.length, endYear]);

  const visibleTransactions = useMemo(() => {
    if (typeFilter === "all") return transactions;
    return transactions.filter((tx) => tx.type === typeFilter);
  }, [transactions, typeFilter]);

  const settledStockMovements = useMemo(() => {
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    if (monthKey < INVESTMENT_START_MONTH) return [];
    return listStockSettlementMovements(stockTrades, holdings)
      .filter((movement) => movement.date.startsWith(`${monthKey}-`));
  }, [stockTrades, holdings, year, month]);

  const isCurrentMonth = year === currentYear && month === currentMonth;
  const visibleMovements = typeFilter === "all" ? settledStockMovements : NO_MOVEMENTS;
  const visibleCount = visibleTransactions.length + visibleMovements.length;
  const todayHasRows =
    visibleTransactions.some((tx) => tx.date === today) ||
    visibleMovements.some((movement) => movement.date === today);

  function jumpTo(nextYear: number, nextMonth: number) {
    const next = clampLedgerPeriod(nextYear, nextMonth, endYear);
    setYear(next.year);
    setMonth(next.month);
  }

  function shiftMonth(delta: number) {
    const date = new Date(year, month - 1 + delta, 1);
    jumpTo(date.getFullYear(), date.getMonth() + 1);
  }

  function goToCurrentMonth() {
    jumpTo(currentYear, currentMonth);
  }

  function openAdd(date?: string) {
    setAddDate(date ?? null);
    setAddOpen(true);
  }

  function jumpToDate(isoDate: string) {
    const nextYear = Number(isoDate.slice(0, 4));
    const nextMonth = Number(isoDate.slice(5, 7));
    if (!nextYear || !nextMonth) return;
    jumpTo(nextYear, nextMonth);
    setScrollDate(isoDate);
  }

  const addDay = addDate ? Number(addDate.slice(8, 10)) : undefined;
  const newRecurringHref = addDay
    ? `/recurring?new=1&day=${addDay}`
    : "/recurring?new=1";

  function closeAddSheet() {
    setAddOpen(false);
    setAddDate(null);
    if (window.location.hash === "#quick-add") {
      history.replaceState(null, "", window.location.pathname);
    }
  }

  const { onDirtyChange, requestClose } = useDiscardGuard(closeAddSheet);

  const shellTitle = isCurrentMonth ? "本月記帳" : `${year} 年 ${month} 月`;

  return (
    <AppShell title={shellTitle}>
      {!opened ? (
        <p className="text-sm text-[var(--muted)]">載入本機資料…</p>
      ) : null}
      {ready ? <ReviewPopup today={today} /> : null}
      {ready ? (
        <div className="space-y-3" hidden={!opened}>
          <MonthSummary
            year={year}
            month={month}
            transactions={transactions}
            onPrev={() => shiftMonth(-1)}
            onNext={() => shiftMonth(1)}
            onJump={jumpTo}
            onGoCurrent={!isCurrentMonth ? goToCurrentMonth : undefined}
          />
          {/* A card without a neighbour takes the full row instead of leaving half empty. */}
          <div className="grid grid-cols-1 gap-2 empty:hidden sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2">
            {/* Reads the whole book, so it waits for the month. */}
            {opened ? <PendingHomeLink /> : null}
            {/* During the bill-check window the check card replaces the 卡費 pill. */}
            <CardStatementCheckCard
              statementDate={creditSummary.statementDate}
              dueDate={creditSummary.dueDate}
              unpaid={creditSummary.totalUnpaidDebt}
              hasCards={creditSummary.accounts.length > 0}
              fallback={creditSummary.totalUnpaidDebt > 0 ? (
              <Link
                href="/holdings"
                className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-3 transition hover:bg-[#FEF3C7] active:scale-[0.99]"
              >
                <span className="truncate text-xs font-medium text-[#92400E]">
                  待繳卡費{creditSummary.dueDate ? `（${formatMonthDay(creditSummary.dueDate)} 截止）` : ""}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold tabular-nums text-[#B45309]">
                  {formatMoney(creditSummary.totalUnpaidDebt, book?.currency)}
                  <span aria-hidden>›</span>
                </span>
              </Link>
            ) : creditSummary.nextCycleAccrued > 0 && creditSummary.nextStatementDate ? (
              // This bill is paid: point at the next one instead of showing nothing.
              <Link
                href="/holdings"
                className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 transition hover:bg-white active:scale-[0.99]"
              >
                <span className="truncate text-xs font-medium text-[var(--muted)]">
                  下期卡費（{formatMonthDay(statementDueDate(creditSummary.nextStatementDate))} 截止）累積中
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold tabular-nums text-[var(--ink)]">
                  {formatMoney(creditSummary.nextCycleAccrued, book?.currency)}
                  <span aria-hidden>›</span>
                </span>
              </Link>
            ) : null}
            />
          </div>
          <StockBuyReminderCard holdings={holdings} trades={stockTrades} />
          <DividendNoticeCard holdings={holdings} trades={stockTrades} usdTwdRate={book?.stock_usd_twd_rate ?? 0} />
          <BackupNudge />
          <UpcomingRecurring />
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-[var(--ink)]">
                明細
              </h2>
              <div className="flex items-center gap-2">
                {isCurrentMonth && todayHasRows ? (
                  <button
                    type="button"
                    onClick={() => jumpToDate(today)}
                    className="min-h-11 rounded-xl px-2 text-xs font-medium text-[var(--accent)]"
                  >
                    今天
                  </button>
                ) : null}
                <span className="text-xs tabular-nums text-[var(--muted)]">
                  {visibleCount} 筆
                </span>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  ["all", "全部"],
                  ["expense", "支出"],
                  ["income", "收入"],
                  ["hold", "扣住"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={typeFilter === id}
                  onClick={() => setTypeFilter(id)}
                  className={[
                    "min-h-11 rounded-xl text-xs font-semibold transition active:scale-95",
                    typeFilter === id
                      ? id === "hold"
                        ? "bg-[#F0F7FF] text-[#2563EB] border-2 border-[#93C5FD] shadow-2xs font-bold"
                        : id === "expense"
                          ? "bg-[#FEF2F2] text-[#DC2626] border-2 border-[#FCA5A5] shadow-2xs font-bold"
                          : id === "income"
                            ? "bg-[#F0FDF4] text-[#15803D] border-2 border-[#86EFAC] shadow-2xs font-bold"
                            : "bg-white text-[#1E293B] border-2 border-[#1E293B]/70 shadow-2xs font-bold"
                      : "bg-white/80 text-[#556377] border border-[#E2E8F0] hover:text-[#1E293B]",
                  ].join(" ")}
                >
                  {label}
                </button>
              ))}
            </div>
            {typeFilter !== "all" && visibleTransactions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-6 text-center">
                <p className="text-sm text-[var(--muted)]">
                  這個篩選目前沒有紀錄
                </p>
                <button
                  type="button"
                  onClick={() => setTypeFilter("all")}
                  className="mt-3 min-h-10 rounded-xl border border-[#E2E8F0] bg-white px-4 text-xs font-semibold text-[#1E293B] shadow-2xs transition hover:bg-[#F8FAFC] active:scale-95"
                >
                  看全部
                </button>
              </div>
            ) : (
              <TransactionList
                transactions={visibleTransactions}
                accounts={accounts}
                categories={categories}
                onEdit={setEditing}
                onAddForDate={openAdd}
                movementEntries={visibleMovements}
                groupByDay
                emptyMessage="這個月還沒有紀錄，點下方 + 開始。"
              />
            )}
          </section>
        </div>
      ) : null}

      <BottomSheet
        open={addOpen}
        onClose={() => void requestClose()}
        title={addDate ? `記一筆 · ${formatDayHeading(addDate)}` : "記一筆"}
        description="記一筆支出、收入或扣住"
      >
        <TransactionForm
          key={`${addOpen ? "open" : "closed"}-${addDate ?? "today"}`}
          bare
          defaultDate={addDate ?? undefined}
          onDirtyChange={onDirtyChange}
          accounts={accounts}
          categories={categories}
          onSaved={(saved) => {
            closeAddSheet();
            jumpToDate(saved.date);
            show("已記一筆", { variant: "success" });
          }}
        />
        <Link
          href={newRecurringHref}
          onClick={closeAddSheet}
          className="mt-3 flex min-h-11 items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-white/80 px-3 text-xs text-[#556377] transition hover:text-[#1E293B] active:scale-[0.99]"
        >
          <span className="min-w-0 truncate">房租、薪水、訂閱這類每月都有的？</span>
          <span className="shrink-0 font-semibold text-[var(--accent)]">
            設成每月固定 <span aria-hidden>›</span>
          </span>
        </Link>
      </BottomSheet>

      {editing ? (
        <TransactionEditor
          transaction={editing}
          accounts={accounts}
          categories={categories}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <button
        type="button"
        onClick={() => openAdd()}
        aria-label="記一筆"
        title="記一筆"
        className="quick-add-fab fixed z-50 flex h-14 w-14 items-center justify-center rounded-full border border-[#A7F3D0] bg-[#ECFDF5] text-3xl font-light leading-none text-[#0F7A5F] shadow-lg shadow-[rgba(15,122,95,0.22)] hover:bg-[#D1FAE5] transition active:scale-95"
      >
        +
      </button>
    </AppShell>
  );
}
