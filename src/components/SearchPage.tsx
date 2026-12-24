"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { CategoryPickerGrid } from "@/components/CategoryPickerGrid";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/ToastProvider";
import { TransactionEditor } from "@/components/TransactionEditor";
import { TransactionList } from "@/components/TransactionList";
import { formatMoney } from "@/lib/format";
import { searchBounds } from "@/lib/period-jump";
import {
  SEARCH_MATCH_CAP,
  restoreDeletedPairs,
  softDeleteTransactions,
  updateTransaction,
} from "@/lib/db/crud";
import { runSync } from "@/lib/sync/engine";
import {
  expenseDisplayAmount,
  holdRefundIncomeIds,
  isHoldRefundIncome,
} from "@/lib/reimbursement";
import {
  compareMonthTransactions,
  compareSameDayTransactions,
} from "@/lib/day-order";
import {
  useAccounts,
  useCategories,
  useSearchTransactions,
  useSeedReady,
  useTransactionsBetween,
} from "@/lib/hooks/useLedgerData";
import {
  isComposingText,
  normalizeSearchQuery,
  parseAmountRange,
} from "@/lib/search-query";
import { rememberSearch, useRecentSearches } from "@/lib/recent-search";
import type { Transaction, TransactionType } from "@/lib/types";

type TypeFilter = "all" | TransactionType;

/** Result rows mounted per 「顯示更多」 step. */
const SEARCH_PAGE_SIZE = 200;
type SortKey = "date-desc" | "date-asc" | "amount-desc" | "amount-asc";

const TYPE_OPTIONS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "expense", label: "支出" },
  { id: "income", label: "收入" },
  { id: "hold", label: "扣住" },
  { id: "transfer", label: "繳卡費/轉帳" },
];

const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: "date-desc", label: "日期新→舊" },
  { id: "date-asc", label: "日期舊→新" },
  { id: "amount-desc", label: "金額大→小" },
  { id: "amount-asc", label: "金額小→大" },
];

function toggleId(list: string[], id: string) {
  return list.includes(id)
    ? list.filter((value) => value !== id)
    : [...list, id];
}

export function SearchPage() {
  const ready = useSeedReady();
  const { book } = useBook();
  const currency = book?.currency;
  const accounts = useAccounts();
  const categories = useCategories();

  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const recentSearches = useRecentSearches();
  const [showFilters, setShowFilters] = useState(false);
  const [type, setType] = useState<TypeFilter>("all");
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [amountMin, setAmountMin] = useState("");
  const [amountMax, setAmountMax] = useState("");
  const [sort, setSort] = useState<SortKey>("date-desc");
  const [editing, setEditing] = useState<Transaction | null>(null);

  const confirm = useConfirm();
  const { show } = useToast();
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const [batchTargetCategory, setBatchTargetCategory] = useState<string>("");
  const [batchUpdating, setBatchUpdating] = useState(false);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      // Half-typed 注音 never matches; keep the last results until it is done.
      if (!isComposingText(input)) setQuery(normalizeSearchQuery(input));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [input]);

  const activeFilterCount =
    (type === "all" ? 0 : 1) +
    (categoryIds.length > 0 ? 1 : 0) +
    (accountIds.length > 0 ? 1 : 0) +
    (dateFrom || dateTo ? 1 : 0) +
    (amountMin.trim() || amountMax.trim() ? 1 : 0);
  const hasFilters = activeFilterCount > 0;
  const usingFallback = !query && hasFilters;
  const bounds = useMemo(
    () => searchBounds(dateFrom, dateTo),
    [dateFrom, dateTo],
  );
  const [normalizedFrom, normalizedTo] = useMemo(() => {
    if (dateFrom && dateTo && dateFrom > dateTo) return [dateTo, dateFrom];
    return [dateFrom, dateTo];
  }, [dateFrom, dateTo]);
  const searchOptions = useMemo(() => {
    const { min, max } = parseAmountRange(amountMin, amountMax);
    return {
      startDate: dateFrom || dateTo ? bounds.start : undefined,
      endDateExclusive: dateFrom || dateTo ? bounds.endExclusive : undefined,
      type: type === "all" ? undefined : type,
      categoryIds: categoryIds.length > 0 ? categoryIds : undefined,
      accountIds: accountIds.length > 0 ? accountIds : undefined,
      amountMin: min,
      amountMax: max,
    };
  }, [
    dateFrom,
    dateTo,
    bounds.start,
    bounds.endExclusive,
    type,
    categoryIds,
    accountIds,
    amountMin,
    amountMax,
  ]);

  const keywordResults = useSearchTransactions(query, searchOptions);
  const rangedResults = useTransactionsBetween(
    bounds.start,
    bounds.endExclusive,
    usingFallback,
  );

  const base = useMemo(
    () => (query ? keywordResults : hasFilters ? rangedResults : []),
    [query, keywordResults, hasFilters, rangedResults],
  );

  const results = useMemo(() => {
    const { min, max } = parseAmountRange(amountMin, amountMax);
    const categorySet = new Set(categoryIds);
    const accountSet = new Set(accountIds);

    const rows = base.filter((tx) => {
      if (type !== "all" && tx.type !== type) return false;
      if (categorySet.size > 0) {
        if (!tx.category_id || !categorySet.has(tx.category_id)) return false;
      }
      if (accountSet.size > 0) {
        const matched =
          accountSet.has(tx.account_id) ||
          (tx.transfer_account_id
            ? accountSet.has(tx.transfer_account_id)
            : false);
        if (!matched) return false;
      }
      if (normalizedFrom && tx.date < normalizedFrom) return false;
      if (normalizedTo && tx.date > normalizedTo) return false;
      if (min !== null && tx.amount < min) return false;
      if (max !== null && tx.amount > max) return false;
      return true;
    });

    const names = new Map(categories.map((row) => [row.id, row.name]));
    const nameOf = (categoryId: string | null) =>
      categoryId ? names.get(categoryId) : undefined;

    return rows.sort((a, b) => {
      switch (sort) {
        case "date-asc":
          if (a.date !== b.date) return a.date.localeCompare(b.date);
          return compareSameDayTransactions(a, b, nameOf);
        case "amount-desc":
          return b.amount - a.amount;
        case "amount-asc":
          return a.amount - b.amount;
        default:
          return compareMonthTransactions(a, b, nameOf);
      }
    });
  }, [
    base,
    type,
    categoryIds,
    accountIds,
    normalizedFrom,
    normalizedTo,
    amountMin,
    amountMax,
    sort,
    categories,
  ]);

  const totals = useMemo(() => {
    const refundIds = holdRefundIncomeIds(results);
    let income = 0;
    let expense = 0;
    let held = 0;
    for (const tx of results) {
      if (tx.type === "income" && !isHoldRefundIncome(tx, refundIds)) {
        income += tx.amount;
      }
      if (tx.type === "expense") {
        expense += expenseDisplayAmount(tx);
      }
      if (tx.type === "hold") held += tx.amount;
    }
    return { income, expense, held };
  }, [results]);

  // Remember a search once typing has paused and it found something, so the
  // chips hold whole words instead of every half-typed step.
  const foundCount = results.length;
  useEffect(() => {
    const term = input.trim();
    if (term.length < 2 || foundCount === 0) return;
    if (normalizeSearchQuery(term) !== query) return;
    const timer = window.setTimeout(() => rememberSearch(term), 1200);
    return () => window.clearTimeout(timer);
  }, [input, query, foundCount]);

  // Filter-only searches can match years of rows; render them in pages so a
  // phone never mounts thousands of list rows at once. Totals still
  // cover every result. A new search starts again from the first page.
  const resultsKey = JSON.stringify([query, searchOptions, sort, hasFilters]);
  const [page, setPage] = useState({ key: resultsKey, count: SEARCH_PAGE_SIZE });
  if (page.key !== resultsKey) {
    setPage({ key: resultsKey, count: SEARCH_PAGE_SIZE });
  }
  const shownCount = page.key === resultsKey ? page.count : SEARCH_PAGE_SIZE;
  const shownResults = useMemo(
    () => (results.length > shownCount ? results.slice(0, shownCount) : results),
    [results, shownCount],
  );

  const visibleSelectedRows = useMemo(
    () => results.filter((r) => selectedIds.has(r.id)),
    [results, selectedIds],
  );
  const visibleSelectedIds = useMemo(
    () => new Set(visibleSelectedRows.map((r) => r.id)),
    [visibleSelectedRows],
  );
  const batchCategories = useMemo(() => {
    const hasExpense = visibleSelectedRows.some((r) => r.type === "expense");
    const hasIncome = visibleSelectedRows.some((r) => r.type === "income");
    if (hasExpense && !hasIncome) {
      return categories.filter((c) => c.kind === "expense");
    }
    if (hasIncome && !hasExpense) {
      return categories.filter((c) => c.kind === "income");
    }
    if (!hasExpense && !hasIncome) return [];
    return categories;
  }, [categories, visibleSelectedRows]);

  function clearFilters() {
    setType("all");
    setCategoryIds([]);
    setAccountIds([]);
    setDateFrom("");
    setDateTo("");
    setAmountMin("");
    setAmountMax("");
  }

  function handleSelectAll() {
    // Only rows on screen: never select (and batch-delete) rows hidden behind 「顯示更多」.
    if (shownResults.length > 0 && shownResults.every((r) => visibleSelectedIds.has(r.id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(shownResults.map((r) => r.id)));
    }
  }

  async function handleBatchDelete() {
    if (visibleSelectedRows.length === 0) return;
    // Delete holds before refund incomes so paired deletions stay atomic, and
    // restore in reverse order on Undo so holds are always live before re-linking.
    const orderedRows = [...visibleSelectedRows].sort(
      (a, b) => (a.type === "hold" ? 0 : 1) - (b.type === "hold" ? 0 : 1),
    );
    const targetIds = orderedRows.map((r) => r.id);
    const count = targetIds.length;
    const ok = await confirm({
      title: `刪除選取的 ${count} 筆紀錄？`,
      message: "刪除後幾秒內可按「復原」，之後會同步到其他裝置。",
      confirmLabel: "刪除",
      destructive: true,
    });
    if (!ok) return;

    try {
      const { deleted, failures } = await softDeleteTransactions(targetIds);
      if (deleted.length === 0) {
        show(failures[0]?.message ?? "刪除失敗", { variant: "error" });
        return;
      }
      void runSync();
      // Refused rows stay selected, so it is clear which ones are left.
      setSelectedIds(new Set(failures.map((row) => row.id)));
      setSelecting(failures.length > 0);
      const partial = failures.length > 0;
      const summary = partial
        ? `已刪除 ${deleted.length} 筆，${failures.length} 筆未刪除：${failures[0].message}`
        : `已刪除 ${count} 筆紀錄`;
      show(summary, {
        variant: partial ? "error" : "info",
        duration: partial ? 10000 : 5000,
        action: {
          label: "復原",
          onClick: () => {
            void (async () => {
              try {
                await restoreDeletedPairs(deleted);
              } finally {
                void runSync();
              }
            })().catch((err: unknown) => {
              show(err instanceof Error ? err.message : "復原失敗", {
                variant: "error",
              });
            });
          },
        },
      });
    } catch (err) {
      show(err instanceof Error ? err.message : "刪除失敗", {
        variant: "error",
      });
    }
  }

  async function handleBatchCategoryChange(categoryId: string) {
    if (batchUpdating || visibleSelectedRows.length === 0 || !categoryId) return;
    const targetCat = categories.find((c) => c.id === categoryId);
    const eligibleRows = targetCat
      ? visibleSelectedRows.filter((row) => row.type === targetCat.kind)
      : visibleSelectedRows.filter(
          (row) => row.type === "expense" || row.type === "income",
        );
    if (eligibleRows.length === 0) {
      show("選取的紀錄類型與此分類不符", { variant: "error" });
      return;
    }
    setBatchUpdating(true);
    try {
      for (const row of eligibleRows) {
        await updateTransaction(row.id, { category_id: categoryId });
      }
      void runSync();
      const count = eligibleRows.length;
      const skipped = visibleSelectedRows.length - count;
      setSelectedIds(new Set());
      setSelecting(false);
      setBatchTargetCategory("");
      setCategorySheetOpen(false);
      show(
        skipped > 0
          ? `已將 ${count} 筆紀錄修改為「${targetCat?.name ?? "新分類"}」（略過 ${skipped} 筆不同類型）`
          : `已將 ${count} 筆紀錄修改為「${targetCat?.name ?? "新分類"}」`,
        {
          variant: "success",
          duration: 5000,
          action: {
            label: "復原",
            onClick: () => {
              void (async () => {
                for (const row of eligibleRows) {
                  await updateTransaction(row.id, { category_id: row.category_id });
                }
                void runSync();
              })().catch((err: unknown) => {
                show(err instanceof Error ? err.message : "復原失敗", {
                  variant: "error",
                });
              });
            },
          },
        },
      );
    } catch (err) {
      show(err instanceof Error ? err.message : "修改分類失敗", {
        variant: "error",
      });
    } finally {
      setBatchUpdating(false);
    }
  }

  const searching = Boolean(query) || hasFilters;

  return (
    <AppShell title="搜尋" backHref="/">
      {!ready ? (
        <p className="text-sm text-[var(--muted)]">載入本機資料…</p>
      ) : (
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              搜尋備註、分類、金額或日期
            </span>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              type="search"
              inputMode="search"
              autoComplete="off"
              autoFocus
              placeholder="例如：午餐、咖啡、500、2026-09"
              className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
          {!input.trim() && recentSearches.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {recentSearches.map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => setInput(term)}
                  className="min-h-10 max-w-full truncate rounded-full border border-[var(--line)] bg-[var(--surface)] px-3.5 py-1 text-xs text-[var(--ink)] transition active:scale-95"
                >
                  {term}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((value) => !value)}
              aria-expanded={showFilters}
              className="flex min-h-11 flex-1 items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--ink)]"
            >
              <span className="flex items-center gap-2">
                篩選
                {activeFilterCount > 0 ? (
                  <span className="rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[11px] font-semibold text-[#0F7A5F]">
                    {activeFilterCount}
                  </span>
                ) : null}
              </span>
              <span aria-hidden className="text-xs text-[var(--muted)]">
                {showFilters ? "收合" : "展開"}
              </span>
            </button>
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="min-h-11 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--muted)]"
              >
                清除篩選
              </button>
            ) : null}
          </div>

          {showFilters ? (
            <div className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3.5">
              <div>
                <span className="mb-1.5 block text-xs text-[var(--muted)]">
                  類型
                </span>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                  {TYPE_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setType(option.id)}
                      aria-pressed={type === option.id}
                      className={[
                        "min-h-11 rounded-xl px-2 text-xs font-medium whitespace-nowrap transition",
                        type === option.id
                          ? option.id === "expense"
                            ? "bg-[#FEF2F2] text-[#DC2626] border-2 border-[#FCA5A5] shadow-2xs font-bold"
                            : option.id === "income"
                              ? "bg-[#F0FDF4] text-[#15803D] border-2 border-[#86EFAC] shadow-2xs font-bold"
                              : option.id === "hold"
                                ? "bg-[#F0F7FF] text-[#2563EB] border-2 border-[#93C5FD] shadow-2xs font-bold"
                                : "bg-white text-[#1E293B] border-2 border-[#1E293B]/70 shadow-2xs font-bold"
                          : "bg-white/80 text-[#556377] border border-[#E2E8F0] hover:text-[#1E293B]",
                      ].join(" ")}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-xs text-[var(--muted)]">
                  分類
                  {categoryIds.length > 0 ? `（${categoryIds.length}）` : ""}
                </span>
                {categories.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">尚無分類</p>
                ) : (
                  <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
                    {categories.map((category) => {
                      const selected = categoryIds.includes(category.id);
                      return (
                        <button
                          key={category.id}
                          type="button"
                          onClick={() =>
                            setCategoryIds((list) =>
                              toggleId(list, category.id),
                            )
                          }
                          aria-pressed={selected}
                          className={[
                            "flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs transition",
                            selected
                              ? "border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]"
                              : "border-[var(--line)] bg-[var(--paper)] text-[var(--ink)]",
                          ].join(" ")}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: category.color }}
                            aria-hidden
                          />
                          {category.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <span className="mb-1.5 block text-xs text-[var(--muted)]">
                  帳戶{accountIds.length > 0 ? `（${accountIds.length}）` : ""}
                </span>
                {accounts.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">尚無帳戶</p>
                ) : (
                  <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
                    {accounts.map((account) => {
                      const selected = accountIds.includes(account.id);
                      return (
                        <button
                          key={account.id}
                          type="button"
                          onClick={() =>
                            setAccountIds((list) => toggleId(list, account.id))
                          }
                          aria-pressed={selected}
                          className={[
                            "min-h-11 rounded-full border px-3 text-xs transition",
                            selected
                              ? "border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]"
                              : "border-[var(--line)] bg-[var(--paper)] text-[var(--ink)]",
                          ].join(" ")}
                        >
                          {account.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <span className="mb-1.5 block text-xs text-[var(--muted)]">
                  日期範圍
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    value={dateFrom}
                    max={dateTo || undefined}
                    onChange={(event) => setDateFrom(event.target.value)}
                    aria-label="開始日期"
                    className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="date"
                    value={dateTo}
                    min={dateFrom || undefined}
                    onChange={(event) => setDateTo(event.target.value)}
                    aria-label="結束日期"
                    className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-xs text-[var(--muted)]">
                  金額範圍
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    value={amountMin}
                    onChange={(event) => setAmountMin(event.target.value)}
                    placeholder="最小"
                    aria-label="最小金額"
                    className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    value={amountMax}
                    onChange={(event) => setAmountMax(event.target.value)}
                    placeholder="最大"
                    aria-label="最大金額"
                    className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            </div>
          ) : null}

          <div>
            <span className="mb-1.5 block text-xs text-[var(--muted)]">
              排序
            </span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setSort(option.id)}
                  aria-pressed={sort === option.id}
                  className={[
                    "min-h-11 rounded-xl px-2 text-xs transition",
                    // Same selected style as every other segmented control.
                    sort === option.id
                      ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs"
                      : "border border-[#E2E8F0] bg-white/80 font-medium text-[#556377] hover:text-[#1E293B]",
                  ].join(" ")}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-medium text-[var(--ink)]">
                {searching ? `結果（${results.length}）` : "搜尋結果"}
              </h2>
              {searching && results.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  {selecting ? (
                    <>
                      <button
                        type="button"
                        onClick={handleSelectAll}
                        className="inline-flex min-h-11 items-center rounded-xl px-2 text-xs text-[var(--accent)] hover:bg-[var(--accent)]/10"
                      >
                        {shownResults.length > 0 && shownResults.every((r) => visibleSelectedIds.has(r.id))
                          ? "取消全選"
                          : results.length > shownResults.length
                            ? `全選這 ${shownResults.length} 筆`
                            : "全選"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelecting(false);
                          setSelectedIds(new Set());
                        }}
                        className="inline-flex min-h-11 items-center rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 text-xs text-[var(--muted)] hover:text-[var(--ink)]"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelecting(true)}
                      className="inline-flex min-h-11 items-center rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 text-xs text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                      選取
                    </button>
                  )}
                </div>
              ) : null}
            </div>

            {searching && results.length > 0 ? (
              <div className="grid grid-cols-3 gap-2">
                <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
                  <p className="text-[11px] text-[var(--muted)]">支出</p>
                  <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-rose-700">
                    {formatMoney(totals.expense, currency)}
                  </p>
                </div>
                <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
                  <p className="text-[11px] text-[var(--muted)]">收入</p>
                  <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-emerald-700">
                    {formatMoney(totals.income, currency)}
                  </p>
                </div>
                <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2.5 sm:px-3">
                  <p className="text-[11px] text-[var(--muted)]">扣住<span className="hidden sm:inline">（不計入支出）</span></p>
                  <p className="mt-0.5 truncate text-sm font-semibold tabular-nums text-blue-600">
                    {formatMoney(totals.held, currency)}
                  </p>
                </div>
              </div>
            ) : null}

            {query && keywordResults.length >= SEARCH_MATCH_CAP ? (
              <p className="text-[11px] text-[var(--muted)]">
                關鍵字結果最多顯示 {SEARCH_MATCH_CAP} 筆，可加上日期縮小範圍
              </p>
            ) : null}

            {!searching ? (
              <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-sm text-[var(--muted)]">
                輸入關鍵字，或只開篩選也可以搜（關鍵字可留空）
              </p>
            ) : results.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-sm text-[var(--muted)]">
                {hasFilters
                  ? "找不到符合條件的紀錄，試著放寬篩選"
                  : "找不到符合的紀錄"}
              </p>
            ) : (
              <>
                <TransactionList
                  transactions={shownResults}
                  accounts={accounts}
                  categories={categories}
                  onEdit={setEditing}
                  dayHref={(date) => `/?y=${date.slice(0, 4)}&m=${date.slice(5, 7)}#day-${date}`}
                  selectable={selecting}
                  selectedIds={visibleSelectedIds}
                  onToggleSelect={toggleSelect}
                  emptyMessage="找不到符合的紀錄"
                />
                {results.length > shownResults.length ? (
                  <button
                    type="button"
                    onClick={() =>
                      setPage({ key: resultsKey, count: shownCount + SEARCH_PAGE_SIZE })
                    }
                    className="flex min-h-11 w-full items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-medium text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95"
                  >
                    顯示更多（還有 {results.length - shownResults.length} 筆）
                  </button>
                ) : null}
              </>
            )}
          </section>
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

      {selecting && visibleSelectedIds.size > 0 ? (
        <div className="fixed inset-x-0 bottom-[calc(var(--bottom-nav-height)+var(--safe-bottom)+0.5rem)] z-[55] mx-auto max-w-lg px-4 md:max-w-3xl lg:left-[var(--side-nav-width)] xl:max-w-5xl">
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)]/95 p-2.5 shadow-xl backdrop-blur-md">
            <span className="pl-1.5 text-xs font-medium text-[var(--ink)]">
              已選{" "}
              <strong className="tabular-nums text-[var(--accent)]">
                {visibleSelectedIds.size}
              </strong>{" "}
              筆
            </span>
            <div className="flex items-center gap-2">
              {batchCategories.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setCategorySheetOpen(true)}
                  className="inline-flex min-h-11 items-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 text-xs font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-95"
                >
                  批次改分類
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleBatchDelete()}
                className="inline-flex min-h-11 items-center rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-3 text-xs font-semibold text-[#DC2626] transition hover:bg-[#FEE2E2] active:scale-95"
              >
                批次刪除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <BottomSheet
        open={categorySheetOpen}
        onClose={() => setCategorySheetOpen(false)}
        title={`批次修改分類（${visibleSelectedIds.size} 筆）`}
      >
        <div className="space-y-3 pb-2">
          <p className="text-xs text-[var(--muted)]">
            請點選要套用給這 {visibleSelectedIds.size} 筆紀錄的新分類：
          </p>
          <CategoryPickerGrid
            categories={batchCategories}
            value={batchTargetCategory}
            onChange={(catId) => {
              setBatchTargetCategory(catId);
              void handleBatchCategoryChange(catId);
            }}
          />
          {batchUpdating ? (
            <p className="text-center text-xs text-[var(--muted)]">更新中…</p>
          ) : null}
        </div>
      </BottomSheet>
    </AppShell>
  );
}
