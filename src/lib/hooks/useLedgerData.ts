"use client";

/**
 * Live-query hooks for Record (記帳本) local data.
 * File name still says LedgerData for older imports; product name is Record.
 */
import { liveQuery } from "dexie";
import { useEffect, useMemo, useState } from "react";
import { useBook } from "@/components/BookProvider";
import {
  accountBalances,
  findLatestBookedYear,
  listAccounts,
  listBudgets,
  listYearBudgets,
  listAllBudgetsForYear,
  listCategories,
  listCreditCardTransactions,
  listTemplates,
  listTransactionsForDate,
  listTransactionsForMonth,
  listTransactionsForYear,
  listTransactionsBetween,
  listTransactionsForAccount,
  accountFlowTotals,
  listHoldings,
  listInvestTransactions,
  listOpenItems,
  outstandingHeldTotal,
  searchTransactions,
  type SearchTransactionsOptions,
} from "@/lib/db/crud";
import { listRecurringRules } from "@/lib/db/recurring-post";
import { listStockTrades } from "@/lib/db/stock-trades";
import {
  creditCardDebtSummary,
  type CreditCardDebtSummary,
} from "@/lib/credit-card";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { ledgerEndYear } from "@/lib/period-jump";
import type {
  Account,
  AccountBalance,
  Book,
  Budget,
  Category,
  CategoryKind,
  Holding,
  RecurringRule,
  StockTrade,
  Template,
  Transaction,
} from "@/lib/types";

function useLiveQueryList<T>(
  factory: () => Promise<T[]>,
  deps: unknown[],
  scopeKey?: unknown,
): { items: T[]; loading: boolean } {
  const key = JSON.stringify(deps);
  const scope = scopeKey === undefined ? "" : JSON.stringify(scopeKey);
  const [state, setState] = useState<{
    items: T[];
    loading: boolean;
    key: string;
    scope: string;
  }>({ items: [], loading: true, key, scope });
  if (state.key !== key || state.scope !== scope) {
    setState({
      items: state.scope !== scope ? [] : state.items,
      loading: true,
      key,
      scope,
    });
  }

  useEffect(() => {
    let cancelled = false;
    const observable = liveQuery(() => factory());
    const subscription = observable.subscribe({
      next: (value) => {
        if (cancelled) return;
        setState({ items: value, loading: false, key, scope });
      },
      error: () => {
        if (cancelled) return;
        setState({ items: [], loading: false, key, scope });
      },
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { items: state.items, loading: state.loading };
}

function useLiveList<T>(
  factory: () => Promise<T[]>,
  deps: unknown[],
  scopeKey?: unknown,
) {
  return useLiveQueryList<T>(factory, deps, scopeKey).items;
}

export function useSeedReady() {
  const { ready } = useBook();
  return ready;
}

/** Undefined until the first read. Null when this book has no transactions. */
export function useLatestBookedYear(): number | null | undefined {
  const { bookId } = useBook();
  const [year, setYear] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    if (!bookId) return;
    const subscription = liveQuery(() => findLatestBookedYear(bookId)).subscribe({
      next: (value) => setYear(value),
      error: () => setYear(null),
    });
    return () => subscription.unsubscribe();
  }, [bookId]);

  if (!bookId) return null;
  return year;
}

/** Current year, or a later year that already has a transaction. Undefined until read. */
export function useLedgerEndYear(): number | undefined {
  const latest = useLatestBookedYear();
  if (latest === undefined) return undefined;
  return ledgerEndYear(new Date().getFullYear(), latest);
}

export function useAccounts() {
  return useAccountsQuery().items;
}

export function useAccountsQuery() {
  const { bookId } = useBook();
  return useLiveQueryList(
    () => (bookId ? listAccounts(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useCategories(kind?: CategoryKind) {
  const { bookId } = useBook();
  return useLiveList(
    () => (bookId ? listCategories(bookId, kind) : Promise.resolve([])),
    [bookId, kind],
    bookId,
  );
}

export function useMonthTransactions(
  year: number,
  month: number,
  enabled = true,
) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      enabled && bookId
        ? listTransactionsForMonth(bookId, year, month)
        : Promise.resolve([]),
    [bookId, year, month, enabled],
    bookId,
  );
}

export function useMonthTransactionsQuery(year: number, month: number) {
  const { bookId } = useBook();
  return useLiveQueryList<Transaction>(
    () =>
      bookId
        ? listTransactionsForMonth(bookId, year, month)
        : Promise.resolve([]),
    [bookId, year, month],
    bookId,
  );
}

export function useOpenItems() {
  const { bookId } = useBook();
  return useLiveList(
    () => (bookId ? listOpenItems(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useYearTransactions(year: number, enabled = true) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      enabled && bookId
        ? listTransactionsForYear(bookId, year)
        : Promise.resolve([]),
    [bookId, year, enabled],
    bookId,
  );
}

/** Live 定期定額 (invest) rows, newest first. Indexed read, not a whole-book scan. */
export function useInvestTransactions() {
  const { bookId } = useBook();
  return useLiveList<Transaction>(
    () => (bookId ? listInvestTransactions(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useTransactionsBetween(
  start: string,
  endExclusive: string,
  enabled = true,
) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      enabled && bookId
        ? listTransactionsBetween(bookId, start, endExclusive)
        : Promise.resolve([]),
    [bookId, start, endExclusive, enabled],
    bookId,
  );
}

export function useBudgets(year: number, month: number) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      bookId ? listBudgets(bookId, year, month) : Promise.resolve([]),
    [bookId, year, month],
    bookId,
  );
}

export function useYearBudgets(year: number) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      bookId ? listYearBudgets(bookId, year) : Promise.resolve([]),
    [bookId, year],
    bookId,
  );
}

export function useAllBudgetsForYear(year: number) {
  const { bookId } = useBook();
  return useLiveList(
    () =>
      bookId ? listAllBudgetsForYear(bookId, year) : Promise.resolve([]),
    [bookId, year],
    bookId,
  );
}

export function useSearchTransactions(
  query: string,
  filters?: SearchTransactionsOptions,
) {
  const { bookId } = useBook();
  const filterKey = filters ? JSON.stringify(filters) : "";
  return useLiveList(
    () =>
      bookId
        ? searchTransactions(bookId, query, filters)
        : Promise.resolve([]),
    [bookId, query, filterKey],
    bookId,
  );
}

export function useTemplates() {
  const { bookId } = useBook();
  return useLiveList<Template>(
    () => (bookId ? listTemplates(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useHoldings() {
  return useHoldingsQuery().items;
}

export function useHoldingsQuery() {
  const { bookId } = useBook();
  return useLiveQueryList<Holding>(
    () => (bookId ? listHoldings(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useRecurringRules() {
  const { bookId } = useBook();
  return useLiveList<RecurringRule>(
    () => (bookId ? listRecurringRules(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useAccountBalances() {
  return useAccountBalancesQuery().items;
}

export function useAccountBalancesQuery() {
  const { bookId } = useBook();
  return useLiveQueryList<AccountBalance>(
    () => (bookId ? accountBalances(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export function useCreditCardSummary(): CreditCardDebtSummary {
  return useCreditCardSummaryQuery().summary;
}

/**
 * Statement-aware card debt (see creditCardDebtSummary):
 * - totalUnpaidDebt: 待繳 — closed statement not yet paid
 * - nextCycleAccrued: 下期累積 — spending after the last closing date
 * - reservedForCards: what 可用 cash should hold back (= 待繳 only; 下期 joins at closing)
 */
export function useCreditCardSummaryQuery() {
  const { bookId } = useBook();
  const accountsQuery = useAccountsQuery();
  const creditTxQuery = useLiveQueryList<Transaction>(
    () => (bookId ? listCreditCardTransactions(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
  // Updates at local midnight, so a tab open across the closing day re-splits.
  const today = useTodayLocal();
  const summary = useMemo(
    () => creditCardDebtSummary(accountsQuery.items, creditTxQuery.items, today),
    [accountsQuery.items, creditTxQuery.items, today],
  );
  return {
    accounts: accountsQuery.items,
    summary,
    loading: accountsQuery.loading || creditTxQuery.loading,
  };
}

function useLiveValue<T>(factory: () => Promise<T>, fallback: T, deps: unknown[]) {
  const [value, setValue] = useState<T>(fallback);

  useEffect(() => {
    const observable = liveQuery(() => factory());
    const subscription = observable.subscribe({
      next: (next) => setValue(next),
      error: () => setValue(fallback),
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return value;
}

/** Outstanding 扣住 amount (not yet refunded). */
export function useOutstandingHeld() {
  const { bookId } = useBook();
  return useLiveValue(
    () => (bookId ? outstandingHeldTotal(bookId) : Promise.resolve(0)),
    0,
    [bookId],
  );
}

export function useAccountTransactions(accountId: string | null) {
  const { bookId } = useBook();
  return useLiveList<Transaction>(
    () =>
      bookId && accountId
        ? listTransactionsForAccount(bookId, accountId)
        : Promise.resolve([]),
    [bookId, accountId],
    bookId,
  );
}

export function useAccountFlowTotals(accountId: string | null) {
  const { bookId } = useBook();
  return useLiveValue(
    () =>
      bookId && accountId
        ? accountFlowTotals(bookId, accountId)
        : Promise.resolve({
            income: 0,
            expense: 0,
            expenseCash: 0,
            held: 0,
            transferIn: 0,
            transferOut: 0,
          }),
    {
      income: 0,
      expense: 0,
      expenseCash: 0,
      held: 0,
      transferIn: 0,
      transferOut: 0,
    },
    [bookId, accountId],
  );
}

export function useDateTransactions(date: string) {
  return useDateTransactionsQuery(date).items;
}

export function useDateTransactionsQuery(date: string) {
  const { bookId } = useBook();
  return useLiveQueryList<Transaction>(
    () =>
      bookId && date
        ? listTransactionsForDate(bookId, date)
        : Promise.resolve([]),
    [bookId, date],
    bookId,
  );
}

/** Books are already tracked by BookProvider, so reuse its live list. */
export function useBooks() {
  const { books } = useBook();
  return books;
}

export function useAccountsMap(accounts: Account[]) {
  return useMemo(
    () => Object.fromEntries(accounts.map((account) => [account.id, account])),
    [accounts],
  );
}

export function useCategoriesMap(categories: Category[]) {
  return useMemo(
    () =>
      Object.fromEntries(categories.map((category) => [category.id, category])),
    [categories],
  );
}

export function useStockTrades() {
  return useStockTradesQuery().items;
}

export function useStockTradesQuery() {
  const { bookId } = useBook();
  return useLiveQueryList<StockTrade>(
    () => (bookId ? listStockTrades(bookId) : Promise.resolve([])),
    [bookId],
    bookId,
  );
}

export type {
  Account,
  AccountBalance,
  Book,
  Budget,
  Category,
  Holding,
  RecurringRule,
  StockTrade,
  Template,
  Transaction,
};
