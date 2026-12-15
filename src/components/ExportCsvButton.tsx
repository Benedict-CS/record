"use client";

import { useMemo, useState } from "react";
import { transactionsToCsv } from "@/lib/db/crud";
import { downloadCsv } from "@/lib/format";
import {
  useAccounts,
  useCategories,
  useMonthTransactions,
  useYearTransactions,
} from "@/lib/hooks/useLedgerData";

type ExportScope = "month" | "year";

export function ExportCsvButton({
  year,
  month,
  className,
}: {
  year: number;
  month: number;
  className?: string;
}) {
  const [scope, setScope] = useState<ExportScope>("month");
  const accounts = useAccounts();
  const categories = useCategories();
  const monthTx = useMonthTransactions(year, month);
  const yearTx = useYearTransactions(year, scope === "year");

  const transactions = scope === "month" ? monthTx : yearTx;
  const label = useMemo(
    () =>
      scope === "month"
        ? `匯出 ${year}-${String(month).padStart(2, "0")} CSV`
        : `匯出 ${year} 年 CSV`,
    [scope, year, month],
  );

  function onExport() {
    const csv = transactionsToCsv(transactions, accounts, categories);
    const filename =
      scope === "month"
        ? `記帳-${year}-${String(month).padStart(2, "0")}.csv`
        : `記帳-${year}.csv`;
    downloadCsv(filename, csv);
  }

  return (
    <div
      className={[
        "space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4",
        className ?? "",
      ].join(" ")}
    >
      <p className="text-sm font-medium text-[var(--ink)]">匯出 CSV</p>
      <p className="text-xs text-[var(--muted)]">
        本機下載目前選擇範圍的交易明細，離線也能用。
      </p>
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ["month", "該月"],
            ["year", "該年"],
          ] as const
        ).map(([value, text]) => (
          <button
            key={value}
            type="button"
            onClick={() => setScope(value)}
            className={[
              "min-h-11 rounded-xl px-2 py-2 text-sm transition active:scale-95",
              scope === value
                ? "border-[var(--accent)] bg-[#ECFDF5] text-[#0F7A5F] font-semibold border"
                : "bg-white/80 text-[#64748B] border border-[#E2E8F0] hover:text-[#1E293B]",
            ].join(" ")}
          >
            {text}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onExport}
        disabled={transactions.length === 0}
        className="min-h-11 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] font-semibold shadow-2xs hover:bg-[#D1FAE5] active:scale-[0.99] px-4 py-2.5 text-sm transition disabled:opacity-50"
      >
        {transactions.length === 0 ? "沒有可匯出的紀錄" : label}
      </button>
    </div>
  );
}
