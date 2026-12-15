"use client";

import { useMemo, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { listTransactionsBetween, transactionsToCsv } from "@/lib/db/crud";
import { downloadCsv } from "@/lib/format";
import {
  useAccounts,
  useCategories,
  useMonthTransactions,
  useYearTransactions,
} from "@/lib/hooks/useLedgerData";

type ExportScope = "month" | "year" | "all";

const SCOPES: [ExportScope, string][] = [
  ["month", "這個月"],
  ["year", "今年"],
  ["all", "全部"],
];

/**
 * CSV of the current book's transactions (readable in Excel / Numbers).
 * Not a restorable backup — that is the JSON file.
 */
export function ExportCsvButton({
  year: yearProp,
  month: monthProp,
  className,
  bare = false,
}: {
  year?: number;
  month?: number;
  className?: string;
  /** Render without the card frame (when nested inside another card). */
  bare?: boolean;
}) {
  const now = new Date();
  const year = yearProp ?? now.getFullYear();
  const month = monthProp ?? now.getMonth() + 1;
  const { book, bookId } = useBook();
  const [scope, setScope] = useState<ExportScope>("month");
  const [busy, setBusy] = useState(false);
  const accounts = useAccounts();
  const categories = useCategories();
  const monthTx = useMonthTransactions(year, month, scope === "month");
  const yearTx = useYearTransactions(year, scope === "year");
  const mm = String(month).padStart(2, "0");

  const transactions = scope === "month" ? monthTx : scope === "year" ? yearTx : null;
  const label = useMemo(() => {
    if (scope === "month") return `匯出 ${year}-${mm} CSV`;
    if (scope === "year") return `匯出 ${year} 年 CSV`;
    return "匯出全部紀錄 CSV";
  }, [scope, year, mm]);

  async function onExport() {
    if (!bookId) return;
    setBusy(true);
    try {
      const rows =
        transactions ?? (await listTransactionsBetween(bookId, "0000-01-01", "9999-12-32"));
      const csv = transactionsToCsv(rows, accounts, categories);
      const prefix = book?.name ? `記帳-${book.name}` : "記帳";
      const filename =
        scope === "month"
          ? `${prefix}-${year}-${mm}.csv`
          : scope === "year"
            ? `${prefix}-${year}.csv`
            : `${prefix}-全部.csv`;
      downloadCsv(filename, csv);
    } finally {
      setBusy(false);
    }
  }

  const empty = transactions !== null && transactions.length === 0;

  return (
    <div
      className={[
        bare
          ? "space-y-2"
          : "space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4",
        className ?? "",
      ].join(" ")}
    >
      <p className="text-sm font-medium text-[var(--ink)]">匯出 CSV</p>
      <p className="text-xs leading-relaxed text-[var(--muted)]">
        {book?.name ? `「${book.name}」` : "目前帳本"}的交易明細，可用 Excel 開啟；只能看，不能拿來還原。
      </p>
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="匯出範圍">
        {SCOPES.map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={scope === value}
            onClick={() => setScope(value)}
            className={[
              "min-h-11 rounded-xl px-2 py-2 text-sm transition active:scale-95",
              scope === value
                ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs"
                : "border border-[#E2E8F0] bg-white/80 text-[#64748B] hover:text-[#1E293B]",
            ].join(" ")}
          >
            {text}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => void onExport()}
        disabled={empty || busy || !bookId}
        className="min-h-11 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-50"
      >
        {empty ? "這段期間沒有紀錄" : busy ? "正在匯出…" : label}
      </button>
    </div>
  );
}
