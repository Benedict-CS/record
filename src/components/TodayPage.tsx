"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { useBook } from "@/components/BookProvider";
import { TransactionEditor } from "@/components/TransactionEditor";
import { TransactionList } from "@/components/TransactionList";
import { monthSummary } from "@/lib/db/crud";
import { formatDayHeading, formatMoney, signedMoney } from "@/lib/format";
import {
  isUnread,
  useAccounts,
  useCategories,
  useDateTransactions,
  useSeedReady,
} from "@/lib/hooks/useLedgerData";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { periodBalance, periodSpend } from "@/lib/summary-display";
import type { Transaction } from "@/lib/types";

export function TodayPage() {
  const ready = useSeedReady();
  const { book } = useBook();
  const currency = book?.currency;
  const today = useTodayLocal();
  const transactions = useDateTransactions(today);
  const accounts = useAccounts();
  const categories = useCategories();
  const [editing, setEditing] = useState<Transaction | null>(null);
  const summary = useMemo(() => monthSummary(transactions), [transactions]);

  return (
    <AppShell title="今天" backHref="/">
      {!ready || isUnread(transactions) ? (
        <p className="text-sm text-[var(--muted)]">載入本機資料…</p>
      ) : (
        <div className="space-y-3">
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3">
            <h2 className="text-sm font-medium text-[var(--ink)]">
              {formatDayHeading(today)}
            </h2>
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <div className="min-w-0 rounded-xl bg-[var(--paper)] px-2 py-2">
                <p className="text-[11px] text-[var(--muted)]">支出</p>
                <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-rose-700">
                  {formatMoney(periodSpend(summary), currency)}
                </p>
              </div>
              <div className="min-w-0 rounded-xl bg-[var(--paper)] px-2 py-2">
                <p className="text-[11px] text-[var(--muted)]">收入</p>
                <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-emerald-700">
                  {formatMoney(summary.income, currency)}
                </p>
              </div>
              <div className="min-w-0 rounded-xl bg-[var(--paper)] px-2 py-2">
                <p className="text-[11px] text-[var(--muted)]">結餘</p>
                <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-[var(--ink)]">
                  {signedMoney(periodBalance(summary), currency)}
                </p>
              </div>
            </div>
            {summary.held > 0 ? (
              <p className="mt-2 border-t border-[var(--line)]/60 pt-2 text-xs tabular-nums text-blue-600">
                扣住：
                <strong className="font-semibold text-blue-700">
                  {formatMoney(summary.held, currency)}
                </strong>
                <span className="ml-1 text-[11px] text-[var(--muted)]">
                  （不計入支出）
                </span>
              </p>
            ) : null}
          </section>

          <div className="grid grid-cols-2 gap-2">
            <Link
              href="/#quick-add"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] font-semibold shadow-2xs hover:bg-[#D1FAE5] active:scale-[0.99] px-3 text-sm transition"
            >
              記一筆
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-medium text-[var(--accent)]"
            >
              開首頁
            </Link>
          </div>

          <TransactionList
            transactions={transactions}
            accounts={accounts}
            categories={categories}
            onEdit={setEditing}
            framed
            emptyMessage="今天還沒記"
          />

          <p className="text-xs text-[var(--muted)]">
            可將此頁加入主畫面，快速查看今天
          </p>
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
