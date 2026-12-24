"use client";

import { liveQuery } from "dexie";
import { useEffect, useMemo, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { statementDueDate, type CreditCardDebtSummary } from "@/lib/credit-card";
import { listCreditCardTransactions } from "@/lib/db/crud";
import { MINUS, formatMoney, formatMonthDay, type MoneyCurrency } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { cardStatementDetails } from "@/lib/insights/card-statement-detail";
import type { Account, Transaction } from "@/lib/types";

/** Loads card rows only while the panel is open (collapsed = no query). */
function useCardTransactions(bookId: string | null, enabled: boolean) {
  const [rows, setRows] = useState<Transaction[] | null>(null);
  useEffect(() => {
    if (!enabled || !bookId) return;
    const subscription = liveQuery(() => listCreditCardTransactions(bookId)).subscribe({
      next: (next) => setRows(next),
      error: () => setRows([]),
    });
    return () => subscription.unsubscribe();
  }, [bookId, enabled]);
  return rows;
}

/** Holdings: collapsible per-card 待繳 statement and 下期累積 breakdown. */
export function CardStatementDetail({
  summary,
  currency,
}: {
  summary: CreditCardDebtSummary<Account>;
  currency: MoneyCurrency;
}) {
  const { bookId } = useBook();
  const today = useTodayLocal();
  const [open, setOpen] = useState(false);
  const rows = useCardTransactions(bookId, open);
  const details = useMemo(
    () => (rows ? cardStatementDetails(summary, rows, today) : []),
    [summary, rows, today],
  );
  if (summary.accounts.length === 0 || !summary.statementDate) return null;

  return (
    <div className="text-xs">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-my-2 -ml-1 inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-xs font-medium text-[#2563EB] transition hover:text-[#1D4ED8] active:scale-95"
      >
        {open ? "收起卡費明細" : "看明細"}
        <span aria-hidden className={`transition-transform ${open ? "rotate-90" : ""}`}>›</span>
      </button>
      {open ? (
        <div className="mt-2 space-y-2">
          {rows === null ? (
            <p className="text-[11px] text-[var(--muted)]">載入中…</p>
          ) : (
            details.map((card) => (
              <div key={card.accountId} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2">
                <p className="truncate font-semibold text-[var(--ink)]">{card.name}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">
                    {formatMonthDay(summary.statementDate)} 帳單 → {formatMonthDay(summary.dueDate)} 截止
                  </span>
                  {card.status === "unpaid" ? (
                    <span className="shrink-0 font-semibold tabular-nums text-[#B45309]">
                      待繳 {MINUS}{formatMoney(card.unpaidDebt, currency)}
                    </span>
                  ) : card.status === "paid" ? (
                    <span className="shrink-0 font-semibold text-[#15803D]">
                      已繳 {formatMoney(card.paidSinceClosing, currency)} ✓
                    </span>
                  ) : (
                    <span className="shrink-0 text-[var(--muted)]">無待繳</span>
                  )}
                </div>
                {card.status === "unpaid" && card.paidSinceClosing > 0 ? (
                  <p className="mt-0.5 text-right text-[11px] text-[var(--muted)]">
                    已先繳 {formatMoney(card.paidSinceClosing, currency)}
                  </p>
                ) : null}
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">
                    下期累積（{formatMonthDay(summary.nextStatementDate)} 結帳、{summary.nextStatementDate ? formatMonthDay(statementDueDate(summary.nextStatementDate)) : ""} 扣款）· {card.nextCycleCount > 0 ? `${card.nextCycleCount} 筆` : card.nextCycleAccrued > 0 ? "銀行未出帳" : "0 筆"}
                  </span>
                  <span className="shrink-0 tabular-nums text-[var(--ink)]">
                    {card.nextCycleAccrued > 0 ? `${MINUS}${formatMoney(card.nextCycleAccrued, currency)}` : formatMoney(0, currency)}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
