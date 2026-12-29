"use client";

import { monthlyUsBuyDate } from "@/lib/us-market-day";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/components/AuthProvider";
import { useBook } from "@/components/BookProvider";
import { DayTransactionPanel } from "@/components/DayTransactionPanel";
import type { LedgerMovementEntry } from "@/components/TransactionList";
import { HoldStepButton } from "@/components/HoldStepButton";
import { PeriodJump } from "@/components/PeriodJump";
import { CalendarSkeleton, ListSkeleton } from "@/components/Skeleton";
import { TransactionEditor } from "@/components/TransactionEditor";
import { isCreditCardPayment } from "@/lib/credit-card";
import { groupTransactionsByDay } from "@/lib/db/crud";
import {
  useAccounts,
  useCategories,
  useHoldings,
  useLedgerEndYear,
  useMonthTransactionsQuery,
  useSeedReady,
  useStockTrades,
} from "@/lib/hooks/useLedgerData";
import { CalendarLegend, CalendarMarker } from "@/components/calendar/CalendarMarkers";
import {
  CALENDAR_MARKER_COLOR,
  CALENDAR_MARKER_LABEL,
  calendarDayMarkers,
  moneySummaryParts,
  reminderMarkerKind,
  type CalendarReminderKind,
} from "@/lib/calendar-markers";
import { formatMoney, shiftYearMonth, signedMoney, todayLocal } from "@/lib/format";
import { formatShares, formatStockPrice } from "@/lib/stocks";
import { clampLedgerPeriod, shiftLedgerDate } from "@/lib/period-jump";
import { setMonthlyRentReserveTwd, useMonthlyRentReserveTwd } from "@/lib/rent-reserve";
import { listStockSettlementMovements } from "@/lib/stock-settlement-movements";
import { stockBuyHref } from "@/lib/stock-reminders";
import { laterNote } from "@/lib/summary-display";
import {
  CREDIT_CARD_CYCLE,
  INVESTMENT_START_DATE,
  INVESTMENT_START_MONTH,
  monthlyTaiwanBusinessDay,
  monthlyTaiwanStockTradingDay,
  nextTaiwanCalendarDay,
  TW_0050_SCHEDULE,
  US_VOO_SCHEDULE,
  vooScheduleDay,
} from "@/lib/taiwan-business-day";
import type { Transaction } from "@/lib/types";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function toDateKey(year: number, month: number, day: number) {
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

type CalendarReminder = {
  id: string;
  date: string;
  kind: CalendarReminderKind;
  title: string;
  detail: string;
  completed: boolean;
  href?: string;
};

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
  const { book, bookId } = useBook();
  const currency = book?.currency;
  // 0050, VOO and the money set aside for them and the rent are planned in New
  // Taiwan dollars. In another currency's ledger the amounts would read as RM.
  const hasPlan = currency === "TWD";
  const ready = useSeedReady();
  const today = todayLocal();
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  const [month, setMonth] = useState(() => Number(today.slice(5, 7)));
  const [selectedDate, setSelectedDate] = useState(today);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const { user } = useAuth();
  const rentReserveTwd = useMonthlyRentReserveTwd(user);
  // 0050, VOO and the money set aside for them and the rent are planned in New
  // Taiwan dollars. In another currency's ledger the amounts would read as RM.
  const hasPlan = currency === "TWD";
  /** Row to open from /calendar?date=…&tx=…, once its month has loaded. */
  const [pendingEditId, setPendingEditId] = useState<string | null>(null);

  const accounts = useAccounts();
  const categories = useCategories();
  const holdings = useHoldings();
  const stockTrades = useStockTrades();
  const { items: transactions, loading: monthLoading } =
    useMonthTransactionsQuery(year, month);
  const endYear = useLedgerEndYear();

  const reminders = useMemo(() => {
    const monthPrefix = `${year}-${String(month).padStart(2, "0")}-`;
    const rows: CalendarReminder[] = [];
    const creditCards = accounts.filter((account) => account.type === "credit" && !account.deleted_at);
    const dueDate = monthlyTaiwanBusinessDay(year, month, CREDIT_CARD_CYCLE.dueDay);
    const debitDate = nextTaiwanCalendarDay(dueDate);
    const paymentByCard = new Map<string, number>();
    for (const tx of transactions) {
      // Only payments after this month's closing pay this month's bill; an
      // early-month payment settles last month's statement.
      const closing = `${monthPrefix}${String(CREDIT_CARD_CYCLE.statementDay).padStart(2, "0")}`;
      if (isCreditCardPayment(tx, accounts) && tx.transfer_account_id && tx.date > closing && tx.date <= debitDate) {
        paymentByCard.set(tx.transfer_account_id, (paymentByCard.get(tx.transfer_account_id) ?? 0) + tx.amount);
      }
    }
    if (monthPrefix.slice(0, 7) >= INVESTMENT_START_MONTH && creditCards.length > 0) {
      const closeDate = `${monthPrefix}${String(CREDIT_CARD_CYCLE.statementDay).padStart(2, "0")}`;
      for (const card of creditCards) {
        rows.push({
          id: `card-close-${card.id}`,
          date: closeDate,
          kind: "card-close",
          title: `${card.name} 帳單結帳日`,
          detail: `每月 ${CREDIT_CARD_CYCLE.statementDay} 日結帳`,
          completed: false,
        });
        const paid = paymentByCard.get(card.id) ?? 0;
        rows.push({
          id: `card-due-${card.id}`,
          date: dueDate,
          kind: "card-due",
          title: `${card.name} 繳款截止日`,
          detail: paid > 0
            ? `本月已記繳款 ${formatMoney(paid, currency)}`
            : `每月 ${CREDIT_CARD_CYCLE.dueDay} 日截止${dueDate.endsWith(`-${String(CREDIT_CARD_CYCLE.dueDay).padStart(2, "0")}`) ? "" : " · 假日順延"} · 次日扣款`,
          completed: paid > 0,
        });
      }
    }

    if (!hasPlan || monthPrefix.slice(0, 7) < INVESTMENT_START_MONTH) return rows;

    const holding0050 = holdings.find((holding) =>
      holding.kind === "stock" && (holding.ticker === "0050" || holding.name.includes("0050")),
    );
    const actual0050Buys = stockTrades.filter((trade) =>
      holding0050 &&
      trade.holding_id === holding0050.id &&
      trade.action === "buy" &&
      trade.trade_date >= INVESTMENT_START_DATE &&
      trade.trade_date.startsWith(monthPrefix),
    );
    for (const trade of actual0050Buys) {
      rows.push({
        id: `tw-0050-actual-${trade.id}`,
        date: trade.trade_date,
        kind: "tw-stock",
        title: "0050 已買",
        detail: `${formatShares(trade.shares)} × ${formatStockPrice(trade.price, "TWD")} · 含費 ${formatMoney(trade.total_amount, currency)}`,
        completed: true,
      });
    }

    const scheduleDates = TW_0050_SCHEDULE.days
      .map((day) => monthlyTaiwanStockTradingDay(year, month, day))
      .filter((date) => date >= INVESTMENT_START_DATE);
    for (const date of scheduleDates) {
      if (actual0050Buys.some((trade) => trade.trade_date === date)) continue;
      rows.push({
        id: `tw-0050-${date}`,
        date,
        kind: "tw-stock",
        title: "0050 買進提醒",
        href: stockBuyHref(holding0050?.id, date),
        detail: `${TW_0050_SCHEDULE.sharesLabel} · 單次上限 ${formatMoney(TW_0050_SCHEDULE.maxAmountTwd, currency)}${TW_0050_SCHEDULE.days.some((day) => date.endsWith(`-${String(day).padStart(2, "0")}`)) ? "" : " · 休市順延"}`,
        completed: false,
      });
    }

    const vooDate = monthlyUsBuyDate(year, month, vooScheduleDay(year, month));
    const vooHoldingIds = new Set(holdings
      .filter((holding) => holding.kind === "stock" && holding.market === "US" && (holding.ticker?.toUpperCase() === "VOO" || holding.name.toUpperCase().includes("VOO")))
      .map((holding) => holding.id));
    const vooBought = stockTrades.some((trade) =>
      vooHoldingIds.has(trade.holding_id) && trade.action === "buy" && trade.trade_date.startsWith(monthPrefix),
    );
    rows.push({
      id: `us-voo-${vooDate}`,
      date: vooDate,
      kind: "us-stock",
      title: `VOO 定期定額${vooBought ? " · 已記錄" : "提醒"}`,
      href: stockBuyHref([...vooHoldingIds][0], vooDate),
      detail: `US$${US_VOO_SCHEDULE.usd} · 交割戶預留 ${formatMoney(US_VOO_SCHEDULE.reserveTwd, currency)}${vooDate.endsWith(`-${String(vooScheduleDay(year, month)).padStart(2, "0")}`) ? "" : " · 休市順延"}`,
      completed: vooBought,
    });
    const uniqueRows = new Map<string, CalendarReminder>();
    for (const row of rows) {
      const existing = uniqueRows.get(row.id);
      uniqueRows.set(row.id, existing
        ? { ...existing, completed: existing.completed || row.completed }
        : row);
    }
    return [...uniqueRows.values()];
  }, [accounts, currency, hasPlan, holdings, month, stockTrades, transactions, year]);

  const remindersByDate = useMemo(() => {
    const map = new Map<string, CalendarReminder[]>();
    for (const reminder of reminders) {
      const rows = map.get(reminder.date) ?? [];
      rows.push(reminder);
      map.set(reminder.date, rows);
    }
    return map;
  }, [reminders]);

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
    if (txId) setPendingEditId(txId);
  }, [endYear]);

  useEffect(() => {
    // Without a book the query answers "no rows" at once; that is not a miss.
    if (!pendingEditId || !bookId || !ready || monthLoading) return;
    const tx = transactions.find((item) => item.id === pendingEditId);
    // The rows and the wanted id arrive separately, so this waits for both.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    setPendingEditId(null);
    if (tx) setEditing(tx);
    if (window.location.search) {
      window.history.replaceState(null, "", "/calendar");
    }
  }, [pendingEditId, bookId, ready, monthLoading, transactions]);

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

  // The running month counts up to today, like Home and the report.
  const isCurrentMonth = today.startsWith(`${year}-${String(month).padStart(2, "0")}-`);
  const { monthTotals, counted } = useMemo(() => {
    const totals = { expense: 0, held: 0, income: 0 };
    let rows = 0;
    for (const [date, bucket] of dayMap) {
      if (isCurrentMonth && date > today) continue;
      rows += bucket.transactions.length;
      totals.expense += bucket.expense;
      totals.held += bucket.held;
      totals.income += bucket.income;
    }
    return { monthTotals: totals, counted: rows };
  }, [dayMap, isCurrentMonth, today]);
  const monthSummary = moneySummaryParts(monthTotals, (value) => formatMoney(value, currency));
  const later = laterNote(transactions.length - counted);

  const panelTransactions = useMemo(() => {
    if (!selectedDate) return [];
    const bucket = dayMap.get(selectedDate);
    if (bucket) return bucket.transactions;
    return transactions.filter((tx) => tx.date === selectedDate);
  }, [selectedDate, dayMap, transactions]);
  const panelMovements = useMemo(() => listStockSettlementMovements(stockTrades, holdings, selectedDate)
    .map((movement) => movement satisfies LedgerMovementEntry), [stockTrades, holdings, selectedDate]);
  const stockMovementsByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const movement of listStockSettlementMovements(stockTrades, holdings)) {
      const signed = movement.direction === "out" ? -movement.amount : movement.amount;
      map.set(movement.date, (map.get(movement.date) ?? 0) + signed);
    }
    return map;
  }, [stockTrades, holdings]);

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

  function moveSelectedDateByDays(delta: number) {
    const dateKey = shiftLedgerDate(selectedDate, delta, endYear);
    const [nextYear, nextMonth] = dateKey.split("-").map(Number);
    setYear(nextYear);
    setMonth(nextMonth);
    setSelectedDate(dateKey);
    window.requestAnimationFrame(() => {
      document.getElementById(`calendar-date-${dateKey}`)?.focus();
    });
  }

  function selectDate(dateKey: string) {
    setSelectedDate(dateKey);
    // Single-column layouts: bring the day panel into view. On lg the panel
    // sits beside the grid, so scrolling would only be disorienting.
    if (window.matchMedia("(min-width: 1024px)").matches) return;
    window.requestAnimationFrame(() => {
      document
        .getElementById("day-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  const selectedReminders = remindersByDate.get(selectedDate) ?? [];
  // 資金準備: rent is set aside on the 15th; VOO money on the VOO buy day
  // (12/15 in 2026-12, then the 5th) so it is in the bank before the 圈存.
  const RENT_RESERVE_DAY = 15;
  const vooReserveDateOf = (y: number, m: number) => monthlyUsBuyDate(y, m, vooScheduleDay(y, m));
  const rentReserveDateOf = (y: number, m: number) =>
    `${y}-${String(m).padStart(2, "0")}-${String(RENT_RESERVE_DAY).padStart(2, "0")}`;
  const monthVooReserveDate = vooReserveDateOf(year, month);
  const monthRentReserveDate = rentReserveDateOf(year, month);
  const selectedYear = Number(selectedDate.slice(0, 4));
  const selectedMonth = Number(selectedDate.slice(5, 7));
  const inInvestmentPeriod = hasPlan && selectedDate.slice(0, 7) >= INVESTMENT_START_MONTH;
  const selectedRentReserve = inInvestmentPeriod && selectedDate === rentReserveDateOf(selectedYear, selectedMonth);
  const selectedVooReserve = inInvestmentPeriod && selectedDate === vooReserveDateOf(selectedYear, selectedMonth);
  const selectedIsReserveDay = selectedRentReserve || selectedVooReserve;
  const selectedReserveTotal =
    (selectedRentReserve ? rentReserveTwd : 0) + (selectedVooReserve ? US_VOO_SCHEDULE.reserveTwd : 0);

  return (
    <AppShell title="日曆">
      {!ready ? (
        <div className="space-y-4">
          <CalendarSkeleton />
          <ListSkeleton rows={3} />
        </div>
      ) : (
        <div className="space-y-4 lg:grid lg:grid-cols-[22rem_minmax(0,1fr)] lg:items-start lg:gap-5 lg:space-y-0">
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3 lg:sticky lg:top-4">
            <div className="mb-1 flex items-center justify-between gap-1">
              <HoldStepButton
                ariaLabel="上一個月"
                title="上一個月，長按跳一年"
                className="touch-target inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-lg text-[var(--ink)] active:scale-[0.98]"
                onStep={() => shiftMonth(-1)}
                onHold={() => shiftMonth(-12)}
              >
                ‹
              </HoldStepButton>
              <div className="flex min-w-0 flex-wrap items-center justify-center">
                <PeriodJump year={year} month={month} onChange={jumpTo} />
                {/* Beside the month and only for other months, so the grid never
                    moves under the finger. */}
                {year !== Number(today.slice(0, 4)) ||
                month !== Number(today.slice(5, 7)) ? (
                  <button
                    type="button"
                    onClick={() => jumpTo(Number(today.slice(0, 4)), Number(today.slice(5, 7)))}
                    className="min-h-11 px-2 text-xs font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                  >
                    回到今天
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

            <p className="mb-2 text-center text-xs tabular-nums text-[var(--muted)]">
              {monthSummary.length > 0 ? (
                <>
                  <span className="mr-1">本月</span>
                  {monthSummary.map((part, index) => (
                    <span key={part.key}>
                      {index > 0 ? " · " : null}
                      <span className={SUMMARY_TONE[part.key]}>{part.text}</span>
                    </span>
                  ))}
                </>
              ) : counted > 0 ? (
                // Only transfers, or spending that was reimbursed in full.
                `本月支出 ${formatMoney(0, currency)} · 收入 ${formatMoney(0, currency)}`
              ) : (
                "本月還沒有收支紀錄"
              )}
              {later ? <span className="block text-[11px]">{later}</span> : null}
            </p>

            <div className="mb-1 grid grid-cols-7 gap-1" aria-hidden>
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
                      className="h-12 md:h-14 lg:h-12"
                      aria-hidden
                    />
                  );
                }

                const dateKey = toDateKey(year, month, day);
                const bucket = dayMap.get(dateKey);
                const stockMovementAmount = stockMovementsByDate.get(dateKey) ?? 0;
                const hasStockMovement = stockMovementsByDate.has(dateKey);
                const dayReminders = remindersByDate.get(dateKey) ?? [];
                const isToday = dateKey === today;
                const isSelected = dateKey === selectedDate;
                const isRentReserveDay = dateKey === monthRentReserveDate;
                const isVooReserveDay = dateKey === monthVooReserveDate;
                const isReserveReminderDay = hasPlan && (isRentReserveDay || isVooReserveDay) && dateKey.slice(0, 7) >= INVESTMENT_START_MONTH;
                // Amounts stay in the accessible name only; the cell itself shows markers.
                const labelParts = [`${year} 年 ${month} 月 ${day} 日`];
                if (isToday) labelParts.push("今天");
                for (const reminder of dayReminders) {
                  labelParts.push(`${reminder.title}${reminder.completed ? "（已完成）" : ""}，${reminder.detail}`);
                }
                if (isReserveReminderDay) {
                  labelParts.push(
                    isRentReserveDay && isVooReserveDay ? "房租與 VOO 資金準備提醒" : isRentReserveDay ? "房租資金準備提醒" : "VOO 資金準備提醒",
                  );
                }
                if (bucket && bucket.expense > 0) {
                  labelParts.push(`實際花掉 ${formatMoney(bucket.expense, currency)}`);
                }
                if (bucket && bucket.held > 0) {
                  labelParts.push(`扣住 ${formatMoney(bucket.held, currency)}`);
                }
                if (bucket && bucket.income > 0) {
                  labelParts.push(`收入 ${formatMoney(bucket.income, currency)}`);
                }
                if (hasStockMovement) labelParts.push(`股票交割 ${signedMoney(stockMovementAmount, currency)}`);
                if (bucket && bucket.transactions.length > 0) {
                  labelParts.push(`${bucket.transactions.length} 筆紀錄`);
                }
                const markers = calendarDayMarkers({
                  hasRecords: Boolean(bucket && bucket.transactions.length > 0),
                  hasSettlement: hasStockMovement,
                  reminders: dayReminders,
                  isReserveDay: isReserveReminderDay,
                });

                return (
                  <button
                    key={dateKey}
                    id={`calendar-date-${dateKey}`}
                    type="button"
                    tabIndex={isSelected ? 0 : -1}
                    onKeyDown={(event) => {
                      const delta = {
                        ArrowLeft: -1,
                        ArrowRight: 1,
                        ArrowUp: -7,
                        ArrowDown: 7,
                      }[event.key];
                      if (delta == null) return;
                      event.preventDefault();
                      moveSelectedDateByDays(delta);
                    }}
                    onClick={() => selectDate(dateKey)}
                    aria-label={labelParts.join("，")}
                    aria-pressed={isSelected}
                    className={[
                      "flex h-12 min-w-0 flex-col items-center justify-start gap-1 rounded-xl border pt-1 transition md:h-14 md:pt-1.5 lg:h-12 lg:pt-1",
                      isSelected
                        ? "border-[var(--accent)] bg-[var(--accent)]/10"
                        : "border-transparent hover:border-[var(--line)] hover:bg-[var(--paper)]",
                    ].join(" ")}
                  >
                    <span
                      className={[
                        "inline-flex h-6 w-6 items-center justify-center rounded-full text-[13px] tabular-nums",
                        isToday
                          ? "border border-[var(--accent)] bg-white font-bold text-[var(--accent)]"
                          : isSelected
                            ? "font-semibold text-[var(--ink)]"
                            : "font-medium text-[var(--ink)]",
                      ].join(" ")}
                    >
                      {day}
                    </span>
                    <span className="flex h-2.5 items-center justify-center gap-[3px]" aria-hidden>
                      {markers.map((kind) => (
                        <CalendarMarker key={kind} kind={kind} />
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>

            <CalendarLegend />
          </section>

          <DayTransactionPanel
            date={selectedDate}
            transactions={panelTransactions}
            movementEntries={panelMovements}
            accounts={accounts}
            categories={categories}
            onEdit={setEditing}
          >
            {selectedReminders.length > 0 || selectedIsReserveDay ? (
              <div className="space-y-2" aria-label="當日提醒" role="group">
                {selectedReminders.map((reminder) => {
                  const group = reminderMarkerKind(reminder.kind);
                  const showAction =
                    !reminder.completed &&
                    (reminder.kind === "card-due" ||
                      ((reminder.kind === "tw-stock" || reminder.kind === "us-stock") && reminder.date <= today));
                  return (
                    <div
                      key={reminder.id}
                      className={`rounded-2xl border px-3.5 py-2.5 ${reminder.completed ? "border-[var(--line)] bg-[var(--paper)]/60" : "border-[var(--line)] bg-[var(--surface)]"}`}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-[5px] inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                          <CalendarMarker kind={reminder.completed ? "done" : group} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <h3 className={`text-sm font-semibold ${reminder.completed ? "text-[var(--muted)]" : "text-[var(--ink)]"}`}>
                              {reminder.title}
                            </h3>
                            <span
                              className="shrink-0 text-[11px] font-medium"
                              style={{ color: CALENDAR_MARKER_COLOR[reminder.completed ? "done" : group] }}
                            >
                              {reminder.completed ? "已完成" : CALENDAR_MARKER_LABEL[group]}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--muted)]">{reminder.detail}</p>
                          {showAction ? (
                            <Link
                              href={reminder.href ?? "/holdings"}
                              className="tap-area mt-2 inline-flex min-h-9 items-center rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB] active:scale-95"
                            >
                              {reminder.kind === "card-due" ? "前往繳信用卡費" : reminder.kind === "tw-stock" ? "記錄 0050 買進" : "記錄 VOO 買進"}
                            </Link>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {selectedIsReserveDay ? (
                  <div className="rounded-2xl border border-[#A7DCC7] bg-[#F0F8F4] px-3.5 py-2.5" aria-label="每月資金準備提醒" role="group">
                    <div className="flex items-start gap-2.5">
                      <span className="mt-[5px] inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                        <CalendarMarker kind="reserve" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="text-sm font-semibold text-[#08785C]">
                            資金準備（{[selectedRentReserve ? "房租" : "", selectedVooReserve ? "VOO" : ""].filter(Boolean).join("＋")}）
                          </h3>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--ink)]">
                            {formatMoney(selectedReserveTotal, currency)}
                          </span>
                        </div>
                        <div className="mt-2 space-y-1.5 border-t border-[#CFE1D7] pt-2 text-xs text-[var(--muted)]">
                          {selectedRentReserve ? (
                          <label className="flex items-center justify-between gap-2">
                            <span>房租預留（可調整）</span>
                            <span className="inline-flex items-center gap-1">
                              <input
                                key={rentReserveTwd}
                                defaultValue={rentReserveTwd}
                                onBlur={(event) => {
                                  const amount = Number(event.currentTarget.value);
                                  if (Number.isSafeInteger(amount) && amount >= 0 && amount <= 1_000_000) {
                                    setMonthlyRentReserveTwd(amount);
                                  } else {
                                    event.currentTarget.value = String(rentReserveTwd);
                                  }
                                }}
                                aria-label="每月房租預留金額"
                                type="number"
                                inputMode="numeric"
                                min="0"
                                max="1000000"
                                step="100"
                                className="w-24 rounded-lg border border-[#CFE1D7] bg-white px-2 py-1 text-right text-base tabular-nums text-[var(--ink)]"
                              />
                              <span>元</span>
                            </span>
                          </label>
                          ) : null}
                          {selectedVooReserve ? (
                            <>
                              <p className="flex justify-between gap-2">
                                <span>VOO 定期定額 US${US_VOO_SCHEDULE.usd}</span>
                                <span className="tabular-nums">預留 {formatMoney(US_VOO_SCHEDULE.reserveTwd, currency)}</span>
                              </p>
                              <p className="leading-relaxed">美金實際扣款依匯率與手續費變動，VOO 預留可當緩衝。</p>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </DayTransactionPanel>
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

const SUMMARY_TONE = {
  expense: "text-rose-700",
  held: "font-medium text-blue-600",
  income: "text-emerald-700",
} as const;
