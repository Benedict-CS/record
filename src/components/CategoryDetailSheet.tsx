"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useBodyScrollLock, useFocusTrap } from "@/components/BottomSheet";
import { TransactionEditor } from "@/components/TransactionEditor";
import { borrowedPayer, isBorrowed, isBorrowedPending } from "@/lib/borrowed";
import { compareSameDayTransactions } from "@/lib/day-order";
import { breakdownCategoryId } from "@/lib/db/crud";
import { MINUS, formatMoney, type MoneyCurrency } from "@/lib/format";
import {
  expenseDisplayAmount,
  holdRefundIncomeIds,
  isHoldRefundIncome,
} from "@/lib/reimbursement";
import { useAccounts } from "@/lib/hooks/useLedgerData";
import { TREAT_TAG } from "@/lib/transaction-tag";
import type { Category, CategoryKind, Transaction } from "@/lib/types";

/** Rows mounted per 「顯示更多」 step (全部 scope can hold years of rows). */
const DETAIL_PAGE_SIZE = 200;

function rowAmount(tx: Transaction) {
  return tx.type === "expense" ? expenseDisplayAmount(tx) : tx.amount;
}

type Props = {
  /** null = 未分類: entries without a category and those whose category was deleted. */
  categoryId: string | null;
  categoryName: string;
  color: string;
  kind: CategoryKind;
  /** The live categories the clicked breakdown was made with. */
  categories: Category[];
  /** Transactions for the selected period; rows are filtered locally. */
  transactions: Transaction[];
  currency?: MoneyCurrency;
  /** Optional period caption, e.g. "2026 年 9 月". */
  periodLabel?: string;
  onClose: () => void;
};

export function CategoryDetailSheet({
  categoryId,
  categoryName,
  color,
  kind,
  categories,
  transactions,
  currency,
  periodLabel,
  onClose,
}: Props) {
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const accounts = useAccounts();

  useBodyScrollLock(true);
  useFocusTrap(sheetRef, true, onClose);

  const rows = useMemo(() => {
    const refundIds =
      kind === "income" ? holdRefundIncomeIds(transactions) : new Set<string>();
    const nameOf = () => categoryName;
    const liveIds = new Set(categories.map((category) => category.id));
    return transactions
      .filter((tx) => {
        if (tx.type !== kind) return false;
        if (breakdownCategoryId(tx, liveIds) !== categoryId) return false;
        if (kind === "income" && isHoldRefundIncome(tx, refundIds)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return compareSameDayTransactions(a, b, nameOf);
      });
  }, [transactions, categories, categoryId, categoryName, kind]);

  const [shownCount, setShownCount] = useState(DETAIL_PAGE_SIZE);
  const shownRows = rows.length > shownCount ? rows.slice(0, shownCount) : rows;
  const countedRows = rows;
  const total = countedRows.reduce((sum, tx) => sum + rowAmount(tx), 0);
  const average = countedRows.length > 0 ? total / countedRows.length : 0;
  const treatRows = countedRows.filter((tx) => tx.tag === TREAT_TAG);
  const treatTotal = treatRows.reduce((sum, tx) => sum + rowAmount(tx), 0);
  const restCount = countedRows.length - treatRows.length;
  const restAverage = restCount > 0 ? (total - treatTotal) / restCount : 0;
  const isIncome = kind === "income";
  const amountColor = isIncome ? "text-emerald-700" : "text-rose-700";

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-4">
      <button
        type="button"
        aria-label="關閉"
        tabIndex={-1}
        className="absolute inset-0 bg-[var(--ink)]/40"
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="sheet-enter relative z-10 flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-3xl border border-[var(--line)] bg-[var(--surface)] shadow-xl outline-none md:max-h-[85dvh] md:max-w-lg md:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
              aria-hidden
            />
            <div className="min-w-0">
              <h2
                id={titleId}
                className="truncate text-lg font-semibold text-[var(--ink)]"
              >
                {categoryName}
              </h2>
              {periodLabel ? (
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {periodLabel}
                </p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 min-w-11 shrink-0 rounded-full text-sm text-[var(--muted)] hover:bg-[var(--paper)]"
          >
            關閉
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 border-b border-[var(--line)] px-4 py-3 text-center">
          <div>
            <p className="text-[11px] text-[var(--muted)]">合計</p>
            <p
              className={`mt-1 text-sm font-semibold tabular-nums ${amountColor}`}
            >
              {formatMoney(total, currency)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[var(--muted)]">筆數</p>
            <p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">
              {countedRows.length}
              {countedRows.length < rows.length ? (
                <span className="ml-1 text-[10px] font-normal text-[var(--muted)]">
                  (+{rows.length - countedRows.length} 待還)
                </span>
              ) : null}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[var(--muted)]">平均</p>
            <p className="mt-1 text-sm font-semibold tabular-nums text-[var(--ink)]">
              {formatMoney(average, currency)}
            </p>
          </div>
        </div>
        {treatTotal > 0 ? (
          <p className="border-b border-[var(--line)] px-4 py-2 text-xs text-rose-700">
            請客 {formatMoney(treatTotal, currency)} · {treatRows.length} 筆
            {restCount > 0
              ? `，其餘平均 ${formatMoney(restAverage, currency)}`
              : "，這幾筆都是請客"}
          </p>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4">
          {rows.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-sm text-[var(--muted)]">
              此期間沒有這個分類的紀錄
            </p>
          ) : (
            <ul className="space-y-2">
              {shownRows.map((tx) => (
                <li key={tx.id}>
                  <button
                    type="button"
                    onClick={() => setEditingTx(tx)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5 text-left active:bg-[var(--surface)]"
                    aria-label={`修改${tx.tag === TREAT_TAG ? "，請客" : ""}${tx.note ? `：${tx.note}` : ""}`}
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-medium tabular-nums text-[var(--ink)]">
                        <span>{tx.date}</span>
                        {tx.tag === TREAT_TAG ? (
                          <span className="rounded-md border border-rose-200/60 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                            請客
                          </span>
                        ) : null}
                        {isBorrowed(tx) ? (
                          isBorrowedPending(tx) ? (
                            <span className="rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#B45309]">
                              待還 · {borrowedPayer(tx)}
                            </span>
                          ) : (
                            <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 text-[10px] font-medium text-[#556377]">
                              已還 · {borrowedPayer(tx)}
                            </span>
                          )
                        ) : null}
                      </p>
                      {tx.note ? (
                        <p className="mt-0.5 truncate text-xs text-[var(--muted)]">
                          {tx.note}
                        </p>
                      ) : null}
                    </div>
                    <p
                      className={`shrink-0 text-sm font-semibold tabular-nums ${
                        tx.type === "income"
                          ? "text-emerald-700"
                          : "text-rose-700"
                      }`}
                    >
                      {tx.type === "income" ? "+" : MINUS}
                      {formatMoney(rowAmount(tx), currency)}
                    </p>
                  </button>
                </li>
              ))}
              {rows.length > shownRows.length ? (
                <li>
                  <button
                    type="button"
                    onClick={() => setShownCount((count) => count + DETAIL_PAGE_SIZE)}
                    className="flex min-h-11 w-full items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-medium text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95"
                  >
                    顯示更多（還有 {rows.length - shownRows.length} 筆）
                  </button>
                </li>
              ) : null}
            </ul>
          )}
        </div>
      </div>

      {editingTx ? (
        <TransactionEditor
          transaction={editingTx}
          accounts={accounts}
          categories={categories}
          onClose={() => setEditingTx(null)}
        />
      ) : null}
    </div>
  );
}
