"use client";

import Link from "next/link";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { TransactionEditor } from "@/components/TransactionEditor";
import { TransactionForm } from "@/components/TransactionForm";
import { TransactionList } from "@/components/TransactionList";
import { useToast } from "@/components/ToastProvider";
import { formatDayHeading, formatMoney } from "@/lib/format";
import {
  useAccountBalances,
  useAccountFlowTotals,
  useAccountTransactions,
  useAccounts,
  useCategories,
  useSeedReady,
} from "@/lib/hooks/useLedgerData";
import type { Transaction } from "@/lib/types";

export function AccountDetailPage({ accountId }: { accountId: string }) {
  const ready = useSeedReady();
  const { book } = useBook();
  const accounts = useAccounts();
  const categories = useCategories();
  const balances = useAccountBalances();
  const transactions = useAccountTransactions(accountId);
  const summary = useAccountFlowTotals(accountId);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [addDate, setAddDate] = useState<string | null>(null);
  const { show } = useToast();

  const account = accounts.find((item) => item.id === accountId);
  const balance = balances.find((item) => item.account.id === accountId);
  const currency = account?.currency || book?.currency;

  return (
    <AppShell title={account?.name ?? "帳戶明細"} backHref="/accounts">
      {!ready ? (
        <p className="text-sm text-[var(--muted)]">載入本機資料…</p>
      ) : !account ? (
        <div className="space-y-3">
          <p className="text-sm text-[var(--muted)]">找不到這個帳戶。</p>
          <Link href="/accounts" className="text-sm text-[var(--accent)]">
            返回帳戶
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
            <p className="text-xs text-[var(--muted)]">目前餘額</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-[var(--ink)]">
              {formatMoney(balance?.balance ?? 0, currency)}
            </p>
            <p className="mt-1 text-xs text-[var(--muted)]">
              期初 {formatMoney(account.opening_balance ?? 0, currency)}
            </p>
          </section>
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
              <p className="text-[11px] text-[var(--muted)]">流入</p>
              <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatMoney(summary.income, currency)}
              </p>
            </div>
            <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
              <p className="text-[11px] text-[var(--muted)]">實際花掉</p>
              <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-rose-700 dark:text-rose-400">
                {formatMoney(summary.expense, currency)}
              </p>
              {summary.expense < summary.expenseCash ? (
                <p className="mt-0.5 truncate text-[10px] text-[var(--muted)]">
                  實付 {formatMoney(summary.expenseCash, currency)}
                </p>
              ) : null}
            </div>
            <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
              <p className="text-[11px] text-[var(--muted)]">被扣住</p>
              <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                {formatMoney(summary.held, currency)}
              </p>
            </div>
          </div>
          {summary.transferIn > 0 || summary.transferOut > 0 ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 py-2 text-xs text-[#1E40AF]">
              {summary.transferIn > 0 ? (
                <span className="tabular-nums">
                  {account.type === "credit" ? "已繳卡費／轉入" : "轉入"}：
                  <strong className="font-semibold">
                    {formatMoney(summary.transferIn, currency)}
                  </strong>
                  <span className="ml-1 text-[11px] text-[#2563EB]">（不計入收入）</span>
                </span>
              ) : null}
              {summary.transferOut > 0 ? (
                <span className="tabular-nums">
                  {account.type === "bank" ? "繳卡費／轉出" : "轉出"}：
                  <strong className="font-semibold">
                    {formatMoney(summary.transferOut, currency)}
                  </strong>
                  <span className="ml-1 text-[11px] text-[#2563EB]">（不計入支出）</span>
                </span>
              ) : null}
            </div>
          ) : null}
          <TransactionList
            transactions={transactions}
            accounts={accounts}
            categories={categories}
            onEdit={setEditing}
            onAddForDate={setAddDate}
            groupByDay
            emptyMessage="這個帳戶還沒有交易"
          />
          <Link
            href="/accounts"
            className="inline-flex min-h-11 items-center text-sm text-[var(--accent)]"
          >
            返回帳戶列表
          </Link>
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
      <BottomSheet
        open={addDate !== null}
        onClose={() => setAddDate(null)}
        title={addDate ? `記一筆 · ${formatDayHeading(addDate)}` : "記一筆"}
        description="支出／收入／扣住（押金）。請客金額可填 0"
      >
        {addDate ? (
          <TransactionForm
            key={addDate}
            bare
            defaultDate={addDate}
            defaultAccountId={accountId}
            accounts={accounts}
            categories={categories}
            onSaved={() => {
              setAddDate(null);
              show("已記一筆", { variant: "success" });
            }}
          />
        ) : null}
      </BottomSheet>
    </AppShell>
  );
}