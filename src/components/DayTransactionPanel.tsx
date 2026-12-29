"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { TransactionForm } from "@/components/TransactionForm";
import { TransactionList } from "@/components/TransactionList";
import { useToast } from "@/components/ToastProvider";
import {
  formatCalendarDayTitle,
  moneySummaryParts,
} from "@/lib/calendar-markers";
import { formatDayHeading, formatMoney } from "@/lib/format";
import {
  expenseDisplayAmount,
  holdRefundIncomeIds,
  isHoldRefundIncome,
} from "@/lib/reimbursement";
import { useDiscardGuard } from "@/lib/hooks/useDiscardGuard";
import type { Account, Category, Transaction } from "@/lib/types";
import type { LedgerMovementEntry } from "@/components/TransactionList";

export function DayTransactionPanel({
  date,
  transactions,
  movementEntries = [],
  accounts,
  categories,
  onEdit,
  children,
}: {
  date: string | null;
  transactions: Transaction[];
  movementEntries?: LedgerMovementEntry[];
  accounts: Account[];
  categories: Category[];
  onEdit?: (transaction: Transaction) => void;
  /** Day-specific cards (reminders, reserve) shown between the header and the list. */
  children?: ReactNode;
}) {
  const headingId = useId();
  const { book } = useBook();
  const currency = book?.currency;
  const [addOpen, setAddOpen] = useState(false);
  const { show } = useToast();
  const { onDirtyChange, requestClose } = useDiscardGuard(() => setAddOpen(false));

  const totals = useMemo(() => {
    const refundIds = holdRefundIncomeIds(transactions);
    let expense = 0;
    let income = 0;
    let held = 0;
    for (const tx of transactions) {
      if (tx.type === "expense") {
        expense += expenseDisplayAmount(tx);
      } else if (tx.type === "income" && !isHoldRefundIncome(tx, refundIds)) {
        income += tx.amount;
      } else if (tx.type === "hold") held += tx.amount;
    }
    return { expense, income, held };
  }, [transactions]);

  const summary = moneySummaryParts(totals, (value) =>
    formatMoney(value, currency),
  );
  const rowCount = transactions.length + movementEntries.length;

  if (!date) {
    return (
      <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-6 text-center text-sm text-[var(--muted)]">
        點選日期查看當日明細
      </p>
    );
  }

  return (
    <section
      id="day-panel"
      className="space-y-3"
      aria-labelledby={headingId}
      aria-live="polite"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={headingId}
            className="text-base font-semibold text-[var(--ink)]"
          >
            {formatCalendarDayTitle(date)}
          </h2>
          {rowCount > 0 ? (
            <p className="mt-0.5 text-xs tabular-nums text-[var(--muted)]">
              {[
                ...summary.map((part) => (
                  <span key={part.key} className={SUMMARY_TONE[part.key]}>
                    {part.text}
                  </span>
                )),
                <span key="count">{rowCount} 筆</span>,
              ].flatMap((part, index) =>
                index === 0
                  ? [part]
                  : [<span key={`sep-${index}`}> · </span>, part],
              )}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D] shadow-2xs transition hover:bg-[#DCFCE7] active:scale-95"
        >
          <span aria-hidden className="text-sm leading-none">
            +
          </span>
          記一筆
        </button>
      </div>

      {children}

      {rowCount === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--line)] bg-[var(--surface)] px-4 py-5 text-center">
          <p className="text-sm text-[var(--muted)]">這天沒有收支紀錄</p>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="tap-area mt-2.5 inline-flex min-h-9 items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--accent)] hover:border-[var(--accent)]"
          >
            + 記這一天
          </button>
        </div>
      ) : (
        <TransactionList
          transactions={transactions}
          accounts={accounts}
          categories={categories}
          onEdit={onEdit}
          movementEntries={movementEntries}
          framed
          emptyMessage="這天沒有收支紀錄"
        />
      )}

      <BottomSheet
        open={addOpen}
        onClose={() => void requestClose()}
        title={`${formatDayHeading(date)} 記一筆`}
      >
        <TransactionForm
          key={`${addOpen ? "open" : "closed"}-${date}`}
          bare
          defaultDate={date}
          onDirtyChange={onDirtyChange}
          accounts={accounts}
          categories={categories}
          onSaved={() => {
            setAddOpen(false);
            show("已記一筆", { variant: "success" });
          }}
        />
      </BottomSheet>
    </section>
  );
}

const SUMMARY_TONE = {
  expense: "text-rose-700",
  held: "font-medium text-blue-600",
  income: "text-emerald-700",
} as const;
