"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useBook } from "@/components/BookProvider";
import { DayTransactionPanel } from "@/components/DayTransactionPanel";
import { HoldStepButton } from "@/components/HoldStepButton";
import { PeriodJump } from "@/components/PeriodJump";
import { CalendarSkeleton, ListSkeleton } from "@/components/Skeleton";
import { TransactionEditor } from "@/components/TransactionEditor";
import { groupTransactionsByDay } from "@/lib/db/crud";
import {
  useAccounts,
  useCategories,
  useLedgerEndYear,
  useMonthTransactionsQuery,
  useSeedReady,
} from "@/lib/hooks/useLedgerData";
import { formatMoney, shiftYearMonth, todayLocal } from "@/lib/format";
import { clampLedgerPeriod } from "@/lib/period-jump";
import type { Transaction } from "@/lib/types";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function toDateKey(year: number, month: number, day: number) {
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function compactMoney(value: number, currency?: string) {
  return formatMoney(value, currency).replace(/^[^\d-]+/, "").trim();
}

function buildCalendarCells(year: number, month: number) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  // Monday-first: Sun=0 → 6, Mon=1 → 0, …
  const leadingBlanks = (firstWeekday + 6) % 7;
  const cells: Array<number | null> = Array.from(
    { length: leadingBlanks },
    () => null,
  );
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(day);
  }
  while (cells.length % 7 !== 0) {
    cells.push(null);
  }
  return cells;
}

export function CalendarPage() {
  const { book } = useBook();
  const currency = book?.currency;
  const ready = useSeedReady();
  const today = todayLocal();
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  const [month, setMonth] = useState(() => Number(today.slice(5, 7)));
  const [selectedDate, setSelectedDate] = useState(today);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const pendingEditId = useRef<string | null>(null);

  const accounts = useAccounts();
  const categories = useCategories();
  const { items: transactions, loading: monthLoading } =
    useMonthTransactionsQuery(year, month);
  const endYear = useLedgerEndYear();

  // Report rows link here as /calendar?date=YYYY-MM-DD&tx=<id>.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const date = params.get("date");
    const txId = params.get("tx");
    if (endYear == null) return;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m] = date.split("-").map(Number);
      if (y && m) {
        const next = clampLedgerPeriod(y, m, endYear);
        // The query string exists only in the browser. Setting it during render
        // would disagree with the server HTML.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
        setYear(next.year);
        setMonth(next.month);
        setSelectedDate(
          next.year === y && next.month === m
            ? date
            : toDateKey(next.year, next.month, 1),
        );
      }
    }
    if (txId) pendingEditId.current = txId;
  }, [endYear]);

  useEffect(() => {
    const id = pendingEditId.current;
    if (!id || !ready || monthLoading) return;
    const tx = transactions.find((item) => item.id === id);
    pendingEditId.current = null;
    if (tx) setEditing(tx);
    if (window.location.search) {
      window.history.replaceState(null, "", "/calendar");
    }
  }, [ready, monthLoading, transactions]);

  const dayMap = useMemo(() => {
    const map = new Map<
      string,
      {
        income: number;
        expense: number;
        held: number;
        transactions: typeof transactions;
      }
    >();
    for (const bucket of groupTransactionsByDay(transactions)) {
      map.set(bucket.date, bucket);
    }
    return map;
  }, [transactions]);

  const cells = useMemo(
    () => buildCalendarCells(year, month),
    [year, month],
  );

  const panelTransactions = useMemo(() => {
    if (!selectedDate) return [];
    const bucket = dayMap.get(selectedDate);
    if (bucket) return bucket.transactions;
    return transactions.filter((tx) => tx.date === selectedDate);
  }, [selectedDate, dayMap, transactions]);

  function shiftMonth(delta: number) {
    const next = shiftYearMonth(year, month, delta);
    jumpTo(next.year, next.month);
  }

  function jumpTo(nextYear: number, nextMonth: number) {
    const next = clampLedgerPeriod(nextYear, nextMonth, endYear);
    setYear(next.year);
    setMonth(next.month);
    const prefix = `${next.year}-${String(next.month).padStart(2, "0")}`;
    if (today.startsWith(prefix)) {
      setSelectedDate(today);
    } else {
      setSelectedDate(toDateKey(next.year, next.month, 1));
    }
  }

  return (
    <AppShell title="日曆">
      {!ready ? (
        <div className="space-y-4">
          <CalendarSkeleton />
          <ListSkeleton rows={3} />
        </div>
      ) : (
        <div className="space-y-4">
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3">
            <div className="mb-3 flex items-center justify-between gap-1">
              <HoldStepButton
                ariaLabel="上一個月"
                title="上一個月，長按跳一年"
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)] active:scale-[0.98]"
                onStep={() => shiftMonth(-1)}
                onHold={() => shiftMonth(-12)}
              >
                ‹
              </HoldStepButton>
              <div className="flex min-w-0 flex-col items-center">
                <PeriodJump year={year} month={month} onChange={jumpTo} />
                {year !== Number(today.slice(0, 4)) ||
                month !== Number(today.slice(5, 7)) ||
                selectedDate !== today ? (
                  <button
                    type="button"
                    onClick={() => jumpTo(Number(today.slice(0, 4)), Number(today.slice(5, 7)))}
                    className="text-[11px] text-[var(--accent)] underline-offset-2 hover:underline"
                  >
                    今天
                  </button>
                ) : null}
              </div>
              <HoldStepButton
                ariaLabel="下一個月"
                title="下一個月，長按跳一年"
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)] active:scale-[0.98]"
                onStep={() => shiftMonth(1)}
                onHold={() => shiftMonth(12)}
              >
                ›
              </HoldStepButton>
            </div>

            <div className="mb-1 grid grid-cols-7 gap-1">
              {WEEKDAYS.map((label) => (
                <div
                  key={label}
                  className="py-1 text-center text-[11px] text-[var(--muted)]"
                >
                  {label}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {cells.map((day, index) => {
                if (day === null) {
                  return (
                    <div
                      key={`blank-${index}`}
                      className="min-h-[4.25rem] rounded-xl md:min-h-[5.25rem]"
                      aria-hidden
                    />
                  );
                }

                const dateKey = toDateKey(year, month, day);
                const bucket = dayMap.get(dateKey);
                const isToday = dateKey === today;
                const isSelected = dateKey === selectedDate;
                const isReserveReminderDay = day === 15;
                const labelParts = [`${year} 年 ${month} 月 ${day} 日`];
                if (isToday) labelParts.push("今天");
                if (isReserveReminderDay) labelParts.push("資金準備提醒：預留 32,000 元");
                if (bucket && bucket.expense > 0) {
                  labelParts.push(
                    `實際花掉 ${formatMoney(bucket.expense, currency)}`,
                  );
                }
                if (bucket && bucket.held > 0) {
                  labelParts.push(
                    `扣住 ${formatMoney(bucket.held, currency)}`,
                  );
                }
                if (bucket && bucket.income > 0) {
                  labelParts.push(
                    `收入 ${formatMoney(bucket.income, currency)}`,
                  );
                }

                return (
                  <button
                    key={dateKey}
                    type="button"
                    onClick={() => {
                      setSelectedDate(dateKey);
                      // Bring the day panel into view after selecting a cell.
                      window.requestAnimationFrame(() => {
                        document
                          .getElementById("day-panel")
                          ?.scrollIntoView({ behavior: "smooth", block: "start" });
                      });
                    }}
                    aria-label={labelParts.join("，")}
                    aria-pressed={isSelected}
                    className={[
                      "flex min-h-[4.25rem] min-w-0 flex-col items-stretch overflow-hidden rounded-xl border px-1 py-1.5 text-left transition md:min-h-[5.25rem] md:px-2 md:py-2",
                      isSelected
                        ? "border-[var(--accent)] bg-[var(--accent)]/10"
                        : isToday
                          ? "border-[var(--accent)]/50 bg-[var(--paper)]"
                          : "border-transparent bg-[var(--paper)]/60 hover:border-[var(--line)]",
                    ].join(" ")}
                  >
                    <span
                      className={[
                        "inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium",
                        isToday
                          ? "bg-[var(--ink)] text-[var(--paper)]"
                          : "text-[var(--ink)]",
                      ].join(" ")}
                    >
                      {day}
                    </span>
                    <span className="mt-auto space-y-0.5 px-0.5 pb-0.5">
                      {bucket && bucket.expense > 0 ? (
                        <span className="block truncate text-[10px] tabular-nums leading-tight text-rose-700 dark:text-rose-400 md:text-xs">
                          -{compactMoney(bucket.expense, currency)}
                        </span>
                      ) : null}
                      {bucket && bucket.held > 0 ? (
                        <span className="block truncate text-[10px] tabular-nums leading-tight font-medium text-blue-600 dark:text-blue-400 md:text-xs">
                          扣{compactMoney(bucket.held, currency)}
                        </span>
                      ) : null}
                      {bucket && bucket.income > 0 ? (
                        <span className="block truncate text-[10px] tabular-nums leading-tight text-emerald-700 dark:text-emerald-400 md:text-xs">
                          +{compactMoney(bucket.income, currency)}
                        </span>
                      ) : null}
                      {isReserveReminderDay ? (
                        <span className="block truncate rounded bg-[#E9F5F0] px-1 text-[9px] font-medium leading-4 text-[#08785C] md:text-[10px]">
                          備款提醒
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {selectedDate.endsWith("-15") ? (
            <section className="rounded-2xl border border-[#A7DCC7] bg-[#F0F8F4] px-4 py-3" aria-label="每月資金準備提醒">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#08785C]">每月 15 日｜資金準備提醒</h2>
                  <p className="mt-1 text-xs text-[var(--muted)]">你希望至少預留</p>
                </div>
                <p className="shrink-0 text-lg font-semibold tabular-nums text-[var(--ink)]">{formatMoney(32000, currency)}</p>
              </div>
              <div className="mt-3 space-y-1 border-t border-[#A7DCC7] pt-2 text-xs text-[var(--muted)]">
                <p className="flex justify-between gap-2"><span>房租</span><span className="tabular-nums">約 {formatMoney(15000, currency)}</span></p>
                <p className="flex justify-between gap-2"><span>美股定期定額</span><span className="tabular-nums">US$600，約 {formatMoney(21000, currency)}</span></p>
                <p className="mt-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 leading-relaxed text-[#92400E]">
                  兩筆目前估計合計約 {formatMoney(36000, currency)}；你提到的 {formatMoney(32000, currency)} 可能少約 {formatMoney(4000, currency)}。美金實際扣款會隨匯率與費用變動。
                </p>
              </div>
            </section>
          ) : null}

          <DayTransactionPanel
            date={selectedDate}
            transactions={panelTransactions}
            accounts={accounts}
            categories={categories}
            onEdit={setEditing}
          />
        </div>
      )}
      {editing ? (
        <TransactionEditor
          transaction={editing}
          accounts={accounts}
          categories={categories}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </AppShell>
  );
}
