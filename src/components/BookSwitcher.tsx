"use client";

import { useState, type ReactNode } from "react";
import { useBook } from "@/components/BookProvider";
import { BookPickerSheet } from "@/components/BookPickerSheet";
import { currencyLabel } from "@/lib/format";

/** Compact pill in the page header; `fallback` shows when there is only one book. */
export function BookSwitcher({ fallback = null }: { fallback?: ReactNode }) {
  const { books, book } = useBook();
  const [pickerOpen, setPickerOpen] = useState(false);

  // One book: nothing to switch, so keep the header uncluttered.
  if (books.length <= 1) return <>{fallback}</>;

  const label = book
    ? `${book.name} · ${currencyLabel(book.currency)}`
    : "選擇帳本";

  return (
    <>
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        aria-label="切換帳本"
        className="tap-area inline-flex min-h-7 min-w-0 max-w-full items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2.5 py-0.5 text-left transition active:scale-95"
      >
        <span className="min-w-0 truncate text-xs font-medium text-[var(--ink)]">
          {label}
        </span>
        <span className="shrink-0 text-[10px] text-[var(--muted)]" aria-hidden>
          ▾
        </span>
      </button>

      <BookPickerSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
