import Dexie from "dexie";
import {
  isPinnedLastCategory,
  sortCategories,
} from "@/lib/category-order";
import { getClientId } from "@/lib/client-id";
import { getOwnerId, sameOwner } from "@/lib/db/owner";
import {
  compareMonthTransactions,
  compareSameDayTransactions,
} from "@/lib/day-order";
import { roundMoney } from "@/lib/calculator";
import {
  creditCardDebtSummary,
  lastStatementDate,
  manualUnbilledCharge,
  manualUnbilledOf,
  openingBalanceForTargetDebt,
  type ManualUnbilled,
} from "@/lib/credit-card";
import { db } from "@/lib/db/schema";
import { seedBookContents } from "@/lib/db/seed";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import { parseSplits } from "@/lib/split";
import {
  hasDiscount,
  normalizeDiscountAmount,
  normalizeDiscountSource,
} from "@/lib/discount";
import { normalizeFeeAmount } from "@/lib/fee";
import {
  NO_HOLDING_LINK,
  holdingBalanceDeltas,
  holdingLinkNeedsLiveTarget,
  isSpendableBankHolding,
  nextHoldingBalances,
  nextHoldingSpend,
  storedHoldingSpend,
} from "@/lib/holding-spend";
import { monthlyInterest, yearlyInterest } from "@/lib/interest";
import {
  normalizeTransactionTag,
  tagSearchText,
  TREAT_TAG,
} from "@/lib/transaction-tag";
import {
  applyInvestMove,
  assertInvestNotFilled,
  reverseInvestMove,
} from "@/lib/db/invest-move";
import { isOpenItem } from "@/lib/open-items";
import {
  expenseDisplayAmount,
  findReimbursementHolding,
  HOLD_REFUND_NOTE_PREFIX,
  holdRefundIncomeIds,
  isHoldRefundIncome,
  reimbursementCredit,
  reimbursementCreditMoves,
  REIMBURSEMENT_HOLDING_MISSING,
} from "@/lib/reimbursement";
import { borrowedAmount, isBorrowedPending, normalizeBorrowedName } from "@/lib/borrowed";
import type {
  Account,
  AccountBalance,
  Book,
  BookCurrency,
  Budget,
  Category,
  CategoryBreakdownItem,
  CategoryKind,
  DailyTrendPoint,
  DayBucket,
  Holding,
  HoldingKind,
  HoldStatus,
  InterestCompounding,
  PeriodSummary,
  ReimbursementStatus,
  SummaryComparison,
  Template,
  Transaction,
  TransactionType,
} from "@/lib/types";

function nowIso() {
  return new Date().toISOString();
}

/** Local calendar date as YYYY-MM-DD (never UTC-shifted). */
function todayIso() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function baseMeta() {
  return {
    id: crypto.randomUUID(),
    user_id: getOwnerId(),
    updated_at: nowIso(),
    deleted_at: null as string | null,
    client_id: getClientId(),
    sync_status: "pending" as const,
  };
}

function touchMeta() {
  return {
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending" as const,
  };
}

function centsOf(amount: number) {
  return Math.round(amount * 100);
}

/**
 * Move 存款 balances to match a bank expense or income link.
 * Must run inside a read-write transaction that includes holdings and accounts.
 * Returns the holding id to store (null when this row should not touch a holding).
 */
async function commitHoldingSpend(input: {
  bookId: string;
  previous: Transaction | null;
  next: {
    type: string;
    amount: number;
    account_id: string;
    holding_id: string | null | undefined;
    deleted: boolean;
    borrowedPending?: boolean;
  };
}): Promise<string | null> {
  const account = input.next.deleted
    ? undefined
    : await db.accounts.get(input.next.account_id);
  const nextLink = nextHoldingSpend({
    type: input.next.type,
    amount: input.next.amount,
    holdingId: input.next.holding_id,
    accountType: account?.type ?? null,
    deleted: input.next.deleted,
    borrowedPending: input.next.borrowedPending,
  });
  const previousLink = input.previous
    ? storedHoldingSpend({
        type: input.previous.type,
        amount: input.previous.amount,
        holdingId: input.previous.holding_id,
        deleted: Boolean(input.previous.deleted_at),
        borrowedPending: isBorrowedPending(input.previous),
      })
    : NO_HOLDING_LINK;

  if (holdingLinkNeedsLiveTarget(previousLink, nextLink) && nextLink.holdingId) {
    const holding = await db.holdings.get(nextLink.holdingId);
    const missing =
      !holding || holding.deleted_at || holding.book_id !== input.bookId;
    const crediting = nextLink.sign > 0;
    if (missing) {
      throw new Error(
        crediting ? "找不到要入帳的銀行存款" : "找不到要扣款的銀行存款",
      );
    }
    if (holding && !isSpendableBankHolding(holding.kind)) {
      throw new Error(
        crediting ? "只能入到活存或定存" : "只能從活存或定存扣款",
      );
    }
  }

  const deltas = holdingBalanceDeltas(previousLink, nextLink);
  if (!deltas.length) return nextLink.holdingId;

  const ids = [...new Set(deltas.map((row) => row.holdingId))];
  const rows = await db.holdings.bulkGet(ids);
  const currentCents: Record<string, number> = {};
  rows.forEach((row, index) => {
    if (!row || row.deleted_at || row.book_id !== input.bookId) return;
    currentCents[ids[index]] = centsOf(row.amount);
  });

  // A deleted holding cannot give money back or take a credit back.
  // Dropping that delta lets the ledger row still change.
  const applicable = deltas.filter((delta) => delta.holdingId in currentCents);
  const result = nextHoldingBalances(currentCents, applicable);
  if (result.missingId) {
    throw new Error(
      nextLink.sign > 0 ? "找不到要入帳的銀行存款" : "找不到要扣款的銀行存款",
    );
  }
  if (result.shortfallId) {
    const holding = rows.find((row) => row?.id === result.shortfallId);
    const name = holding?.name ?? "存款";
    throw new Error(
      `「${name}」餘額不足，目前 ${formatMoney(holding?.amount ?? 0)}`,
    );
  }

  const stamp = touchMeta();
  for (const [id, cents] of Object.entries(result.balances)) {
    if (currentCents[id] === cents) continue;
    await db.holdings.update(id, {
      amount: cents / 100,
      ...stamp,
    });
  }
  return nextLink.holdingId;
}

/** Whole-book slice of the [book_id+date] index, ordered by date ascending. */
function bookTransactions(bookId: string) {
  return db.transactions
    .where("[book_id+date]")
    .between([bookId, Dexie.minKey], [bookId, Dexie.maxKey]);
}

/** Same order bookTransactions() yields: date ascending, then id (index tie-break). */
function compareBookIndexOrder(a: Transaction, b: Transaction) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Live rows in this book whose account_id is one of `accountIds`, plus live
 * transfers whose transfer_account_id is one of them. Reads the account_id and
 * type indexes instead of the whole book, so a phone with years of history
 * does not load every row (and a write to an unrelated account does not wake
 * the liveQuery). Callers must only rely on transfer_account_id for
 * type === "transfer" rows. Result is in bookTransactions() order.
 */
async function transactionsTouchingAccounts(
  bookId: string,
  accountIds: readonly string[],
): Promise<Transaction[]> {
  if (accountIds.length === 0) return [];
  const idSet = new Set(accountIds);
  const [direct, transfersIn] = await Promise.all([
    db.transactions
      .where("account_id")
      .anyOf([...accountIds])
      .filter(
        (row) =>
          row.book_id === bookId &&
          !row.deleted_at &&
          typeof row.date === "string",
      )
      .toArray(),
    db.transactions
      .where("type")
      .equals("transfer")
      .filter(
        (row) =>
          row.book_id === bookId &&
          !row.deleted_at &&
          typeof row.date === "string" &&
          !!row.transfer_account_id &&
          idSet.has(row.transfer_account_id) &&
          !idSet.has(row.account_id),
      )
      .toArray(),
  ]);
  return [...direct, ...transfersIn].sort(compareBookIndexOrder);
}

function monthRange(year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const endMonth = month === 12 ? 1 : month + 1;
  const endYear = month === 12 ? year + 1 : year;
  const end = `${endYear}-${String(endMonth).padStart(2, "0")}-01`;
  return { start, end };
}

function uniqueById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

function uniqueByKey<T>(rows: T[], keyOf: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = keyOf(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function listBooks(): Promise<Book[]> {
  const ownerId = getOwnerId();
  const rows = await db.books.orderBy("sort_order").toArray();
  const live = uniqueById(
    rows.filter(
      (row) => !row.deleted_at && sameOwner(row.user_id, ownerId),
    ),
  );

  // When duplicate currency+name books exist, keep the one with the most txs.
  const best = new Map<string, Book>();
  for (const book of live) {
    const key = `${book.currency}:${book.name.trim()}`;
    const current = best.get(key);
    if (!current) {
      best.set(key, book);
      continue;
    }
    const [a, b] = await Promise.all([
      db.transactions
        .where("book_id")
        .equals(current.id)
        .filter((row) => !row.deleted_at)
        .count(),
      db.transactions
        .where("book_id")
        .equals(book.id)
        .filter((row) => !row.deleted_at)
        .count(),
    ]);
    if (b > a) best.set(key, book);
  }
  return [...best.values()].sort((a, b) => a.sort_order - b.sort_order);
}

export async function createBook(input: {
  name: string;
  currency: BookCurrency;
}): Promise<Book> {
  const maxSort = await db.books.count();
  const book: Book = {
    ...baseMeta(),
    name: input.name.trim(),
    currency: input.currency,
    sort_order: maxSort,
  };
  await db.transaction("rw", db.books, db.accounts, db.categories, async () => {
    await db.books.add(book);
    await seedBookContents(book);
  });
  return book;
}

export async function listAccounts(bookId: string): Promise<Account[]> {
  const rows = await db.accounts.where("book_id").equals(bookId).sortBy("sort_order");
  return uniqueByKey(
    rows.filter((row) => !row.deleted_at),
    (row) => `${row.type}:${row.name.trim()}`,
  );
}

export async function listCategories(
  bookId: string,
  kind?: CategoryKind,
): Promise<Category[]> {
  const collection = kind
    ? db.categories.where("[book_id+kind]").equals([bookId, kind])
    : db.categories
        .where("[book_id+kind]")
        .between([bookId, Dexie.minKey], [bookId, Dexie.maxKey]);
  const rows = await collection.filter((row) => !row.deleted_at).sortBy("sort_order");
  return sortCategories(
    uniqueByKey(rows, (row) => `${row.kind}:${row.name.trim()}`),
  );
}

export async function listTransactionsForMonth(
  bookId: string,
  year: number,
  month: number,
): Promise<Transaction[]> {
  const { start, end } = monthRange(year, month);

  const rows = await db.transactions
    .where("[book_id+date]")
    .between([bookId, start], [bookId, end], true, false)
    .filter((row) => !row.deleted_at)
    .reverse()
    .toArray();

  const categories = await listCategories(bookId);
  const names = new Map(categories.map((row) => [row.id, row.name]));
  const nameOf = (categoryId: string | null) =>
    categoryId ? names.get(categoryId) : null;

  return rows.sort((a, b) => compareMonthTransactions(a, b, nameOf));
}

/** Newest year that already has a live transaction, or null when the book is empty. */
export async function findLatestBookedYear(
  bookId: string,
): Promise<number | null> {
  const row = await db.transactions
    .where("[book_id+date]")
    .between([bookId, ""], [bookId, "\uffff"])
    .reverse()
    .filter((item) => !item.deleted_at && Boolean(item.date))
    .first();
  if (!row?.date) return null;
  const year = Number(row.date.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : null;
}

/** Latest calendar month that still has live transactions (for empty-home jump). */
export async function findLatestTransactionMonth(
  bookId: string,
): Promise<{ year: number; month: number } | null> {
  // Walk the [book_id+date] index from the newest date instead of loading the book.
  const row = await db.transactions
    .where("[book_id+date]")
    .between([bookId, ""], [bookId, "\uffff"])
    .reverse()
    .filter((item) => !item.deleted_at && item.type !== "transfer" && Boolean(item.date))
    .first();
  if (!row) return null;
  const [yearText, monthText] = row.date.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  if (!year || !month) return null;
  return { year, month };
}

export async function listTransactionsForYear(
  bookId: string,
  year: number,
): Promise<Transaction[]> {
  const start = `${year}-01-01`;
  const end = `${year + 1}-01-01`;
  return listTransactionsBetween(bookId, start, end);
}

export async function listTransactionsBetween(
  bookId: string,
  start: string,
  endExclusive: string,
): Promise<Transaction[]> {
  const rows = await db.transactions
    .where("[book_id+date]")
    .between([bookId, start], [bookId, endExclusive], true, false)
    .filter((row) => !row.deleted_at)
    .reverse()
    .toArray();
  return rows;
}

export async function listTransactionsForDate(
  bookId: string,
  date: string,
): Promise<Transaction[]> {
  const rows = await db.transactions
    .where("[book_id+date]")
    .equals([bookId, date])
    .filter((row) => !row.deleted_at)
    .toArray();

  const categories = await listCategories(bookId);
  const names = new Map(categories.map((row) => [row.id, row.name]));
  const nameOf = (categoryId: string | null) =>
    categoryId ? names.get(categoryId) : null;

  return rows.sort((a, b) => compareSameDayTransactions(a, b, nameOf));
}

/** Keyword search stops after this many hits so a common word does not build a huge list. */
export const SEARCH_MATCH_CAP = 1000;

export type SearchTransactionsOptions = {
  startDate?: string;
  endDateExclusive?: string;
  type?: TransactionType;
  categoryIds?: string[];
  accountIds?: string[];
  amountMin?: number | null;
  amountMax?: number | null;
};

export async function searchTransactions(
  bookId: string,
  query: string,
  options: SearchTransactionsOptions = {},
): Promise<Transaction[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const [categories, accounts] = await Promise.all([
    listCategories(bookId),
    listAccounts(bookId),
  ]);
  const categoryMap = new Map(
    categories.map((category) => [category.id, category.name.toLowerCase()]),
  );
  const accountMap = new Map(
    accounts.map((account) => [account.id, account.name.toLowerCase()]),
  );

  const startKey = options.startDate || Dexie.minKey;
  const hasEnd = Boolean(options.endDateExclusive);
  const endKey = options.endDateExclusive || Dexie.maxKey;
  const categorySet =
    options.categoryIds && options.categoryIds.length > 0
      ? new Set(options.categoryIds)
      : null;
  const accountSet =
    options.accountIds && options.accountIds.length > 0
      ? new Set(options.accountIds)
      : null;
  const minAmount =
    options.amountMin != null && Number.isFinite(options.amountMin)
      ? options.amountMin
      : null;
  const maxAmount =
    options.amountMax != null && Number.isFinite(options.amountMax)
      ? options.amountMax
      : null;

  // Newest first, then stop. Active bounds/filters narrow the scan before the cap.
  return db.transactions
    .where("[book_id+date]")
    .between([bookId, startKey], [bookId, endKey], true, !hasEnd)
    .reverse()
    .filter((row) => {
      if (row.deleted_at) return false;
      if (options.type && row.type !== options.type) return false;
      if (categorySet && (!row.category_id || !categorySet.has(row.category_id))) {
        return false;
      }
      if (accountSet) {
        const matchedAccount =
          accountSet.has(row.account_id) ||
          (row.transfer_account_id
            ? accountSet.has(row.transfer_account_id)
            : false);
        if (!matchedAccount) return false;
      }
      if (minAmount !== null && row.amount < minAmount) return false;
      if (maxAmount !== null && row.amount > maxAmount) return false;
      const note = row.note.toLowerCase();
      const cat = row.category_id
        ? (categoryMap.get(row.category_id) ?? "")
        : "";
      const tag = tagSearchText(row.tag).toLowerCase();
      const borrowed = row.borrowed_from ? row.borrowed_from.toLowerCase() : "";
      const borrowedKeywords = row.borrowed_from
        ? (row.borrowed_settled ? "他人代墊 已還款" : "他人代墊 待還款 欠款")
        : "";
      const splitNames = row.splits?.length
        ? row.splits.map((s) => s.name.toLowerCase()).join(" ")
        : "";
      const discountSource = row.discount_source
        ? row.discount_source.toLowerCase()
        : "";
      const discountKeywords = hasDiscount(row) ? "折抵 點數 優惠券 折扣" : "";
      const transferKeywords =
        row.type === "transfer"
          ? [
              "繳卡費 轉帳 信用卡 不計入支出",
              accountMap.get(row.account_id) ?? "",
              row.transfer_account_id
                ? (accountMap.get(row.transfer_account_id) ?? "")
                : "",
            ].join(" ")
          : "";
      return (
        note.includes(q) ||
        cat.includes(q) ||
        tag.includes(q) ||
        borrowed.includes(q) ||
        borrowedKeywords.includes(q) ||
        splitNames.includes(q) ||
        discountSource.includes(q) ||
        discountKeywords.includes(q) ||
        transferKeywords.includes(q) ||
        String(row.amount).includes(q) ||
        row.date.includes(q)
      );
    })
    .limit(SEARCH_MATCH_CAP)
    .toArray();
}

export async function createAccount(
  bookId: string,
  input: {
    name: string;
    type: Account["type"];
    currency?: string;
    opening_balance?: number;
  },
): Promise<Account> {
  const trimmedName = input.name.trim();
  const duplicate = await db.accounts
    .where("book_id")
    .equals(bookId)
    .filter(
      (row) =>
        !row.deleted_at &&
        row.type === input.type &&
        row.name.trim() === trimmedName,
    )
    .first();
  if (duplicate) {
    throw new Error("已有相同名稱和類型的帳戶");
  }
  const maxSort = await db.accounts.where("book_id").equals(bookId).count();
  const book = await db.books.get(bookId);
  const account: Account = {
    ...baseMeta(),
    book_id: bookId,
    name: trimmedName,
    type: input.type,
    currency: input.currency ?? book?.currency ?? "TWD",
    sort_order: maxSort,
    opening_balance: input.opening_balance ?? 0,
  };
  await db.accounts.add(account);
  return account;
}

export async function updateAccount(
  id: string,
  patch: Partial<
    Pick<
      Account,
      | "name"
      | "type"
      | "currency"
      | "sort_order"
      | "opening_balance"
      | "card_unbilled_amount"
      | "card_unbilled_as_of"
    >
  >,
): Promise<void> {
  const existing = await db.accounts.get(id);
  if (!existing || existing.deleted_at) return;
  const nextName =
    patch.name !== undefined ? patch.name.trim() : existing.name.trim();
  const nextType = patch.type ?? existing.type;
  if (patch.name !== undefined || patch.type !== undefined) {
    const duplicate = await db.accounts
      .where("book_id")
      .equals(existing.book_id)
      .filter(
        (row) =>
          !row.deleted_at &&
          row.id !== id &&
          row.type === nextType &&
          row.name.trim() === nextName,
      )
      .first();
    if (duplicate) {
      throw new Error("已有相同名稱和類型的帳戶");
    }
  }
  await db.accounts.update(id, {
    ...patch,
    ...(patch.name !== undefined ? { name: nextName } : {}),
    ...touchMeta(),
  });
}

export async function softDeleteAccount(id: string): Promise<void> {
  const existing = await db.accounts.get(id);
  if (!existing || existing.deleted_at) return;
  await db.accounts.update(id, {
    deleted_at: nowIso(),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}

export async function createCategory(
  bookId: string,
  input: {
    name: string;
    kind: CategoryKind;
    icon?: string;
    color?: string;
  },
): Promise<Category> {
  const trimmedName = input.name.trim();
  const sameKind = await db.categories
    .where("book_id")
    .equals(bookId)
    .filter((row) => row.kind === input.kind && !row.deleted_at)
    .toArray();
  if (sameKind.some((row) => row.name.trim() === trimmedName)) {
    throw new Error("已有相同名稱的分類");
  }
  const pinned = sameKind.find((row) => isPinnedLastCategory(row));
  // Keep 其他支出 / 其他收入 at the end: insert before the pinned catch-all.
  const sort_order = pinned
    ? pinned.sort_order
    : sameKind.filter((row) => !isPinnedLastCategory(row)).length;
  const category: Category = {
    ...baseMeta(),
    book_id: bookId,
    name: trimmedName,
    kind: input.kind,
    icon: input.icon ?? "dots",
    color: input.color ?? "#0f7a5f",
    sort_order,
  };
  await db.categories.add(category);
  if (pinned) {
    await db.categories.update(pinned.id, {
      sort_order: sort_order + 1,
      updated_at: nowIso(),
      client_id: getClientId(),
      sync_status: "pending",
    });
  }
  return category;
}

export async function updateCategory(
  id: string,
  patch: Partial<
    Pick<Category, "name" | "kind" | "icon" | "color" | "sort_order">
  >,
): Promise<void> {
  const existing = await db.categories.get(id);
  if (!existing || existing.deleted_at) return;
  const nextName =
    patch.name !== undefined ? patch.name.trim() : existing.name.trim();
  const nextKind = patch.kind ?? existing.kind;
  if (patch.name !== undefined || patch.kind !== undefined) {
    const duplicate = await db.categories
      .where("book_id")
      .equals(existing.book_id)
      .filter(
        (row) =>
          !row.deleted_at &&
          row.id !== id &&
          row.kind === nextKind &&
          row.name.trim() === nextName,
      )
      .first();
    if (duplicate) {
      throw new Error("已有相同名稱的分類");
    }
  }
  await db.categories.update(id, {
    ...patch,
    ...(patch.name !== undefined ? { name: nextName } : {}),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}

export async function softDeleteCategory(id: string): Promise<void> {
  const existing = await db.categories.get(id);
  if (!existing || existing.deleted_at) return;
  await db.categories.update(id, {
    deleted_at: nowIso(),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}

export async function createTransaction(
  bookId: string,
  input: {
    type: TransactionType;
    amount: number;
    date: string;
    note?: string;
    account_id: string;
    category_id?: string | null;
    transfer_account_id?: string | null;
    hold_status?: HoldStatus | null;
    release_transaction_id?: string | null;
    reimbursable_amount?: number | null;
    reimbursement_status?: ReimbursementStatus | null;
    holding_id?: string | null;
    tag?: string | null;
    receipt_path?: string | null;
    splits?: Transaction["splits"];
    borrowed_from?: string | null;
    borrowed_amount?: number | null;
    borrowed_settled?: boolean | null;
    discount_amount?: number | null;
    discount_source?: string | null;
    fee_amount?: number | null;
    id?: string;
  },
): Promise<Transaction> {
  if (input.id) {
    const existing = await db.transactions.get(input.id);
    if (existing && !existing.deleted_at) return existing;
  }
  if (!isIsoDate(input.date)) {
    throw new Error("請選擇日期");
  }
  const isHold = input.type === "hold";
  const isExpense = input.type === "expense";
  const reimbursable =
    isExpense &&
    input.reimbursable_amount != null &&
    input.reimbursable_amount > 0
      ? roundMoney(input.reimbursable_amount)
      : null;
  const discountAmount = isExpense
    ? normalizeDiscountAmount(input.discount_amount)
    : null;
  const discountSource =
    discountAmount != null ? normalizeDiscountSource(input.discount_source) : null;
  const supportsFee =
    input.type === "expense" || input.type === "transfer" || input.type === "hold";
  const feeAmount = supportsFee ? normalizeFeeAmount(input.fee_amount) : null;
  const tx: Transaction = {
    ...baseMeta(),
    ...(input.id ? { id: input.id } : {}),
    book_id: bookId,
    type: input.type,
    amount: roundMoney(Math.abs(input.amount)),
    date: input.date,
    note: input.note?.trim() ?? "",
    account_id: input.account_id,
    category_id: input.category_id ?? null,
    transfer_account_id: input.transfer_account_id ?? null,
    hold_status: isHold ? (input.hold_status ?? "held") : null,
    release_transaction_id: isHold
      ? (input.release_transaction_id ?? null)
      : null,
    reimbursable_amount: reimbursable,
    reimbursement_status: reimbursable
      ? (input.reimbursement_status ?? "pending")
      : null,
    reimbursement_holding_id: null,
    holding_id: null,
    tag: normalizeTransactionTag(input.type, input.tag),
    target_holding_id: null,
    receipt_path: input.receipt_path ?? null,
    splits: input.type === "expense" ? parseSplits(input.splits) : null,
    borrowed_from:
      input.type === "expense" && input.borrowed_from?.trim()
        ? normalizeBorrowedName(input.borrowed_from)
        : null,
    borrowed_amount:
      input.type === "expense" && input.borrowed_from?.trim()
        ? input.borrowed_amount != null && input.borrowed_amount > 0
          ? roundMoney(input.borrowed_amount)
          : roundMoney(Math.abs(input.amount))
        : null,
    borrowed_settled:
      input.type === "expense" && input.borrowed_from?.trim()
        ? Boolean(input.borrowed_settled)
        : null,
    discount_amount: discountAmount,
    discount_source: discountSource,
    fee_amount: feeAmount,
  };
  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      const borrowedPending = isBorrowedPending(tx);
      if (input.id) {
        const inTx = await db.transactions.get(input.id);
        if (inTx && !inTx.deleted_at) {
          Object.assign(tx, inTx);
          return;
        }
        if (inTx && inTx.deleted_at) {
          tx.holding_id = await commitHoldingSpend({
            bookId,
            previous: null,
            next: {
              type: tx.type,
              amount: tx.amount,
              account_id: tx.account_id,
              holding_id: borrowedPending ? null : input.holding_id,
              deleted: false,
              borrowedPending,
            },
          });
          await db.transactions.update(input.id, tx);
          return;
        }
      }
      tx.holding_id = await commitHoldingSpend({
        bookId,
        previous: null,
        next: {
          type: tx.type,
          amount: tx.amount,
          account_id: tx.account_id,
          holding_id: borrowedPending ? null : input.holding_id,
          deleted: false,
          borrowedPending,
        },
      });
      await db.transactions.add(tx);
    },
  );
  return tx;
}

export async function payCreditCardBill(
  bookId: string,
  input: {
    creditAccountId: string;
    bankAccountId: string;
    holdingId: string;
    amount: number;
    date: string;
    note?: string;
  },
): Promise<Transaction> {
  const amount = roundMoney(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("繳款金額需大於 0");
  }
  if (!isIsoDate(input.date)) {
    throw new Error("請選擇日期");
  }
  if (!input.holdingId) {
    throw new Error("請選擇要扣款的銀行存款");
  }

  const [creditAccount, bankAccount] = await Promise.all([
    db.accounts.get(input.creditAccountId),
    db.accounts.get(input.bankAccountId),
  ]);
  if (
    !creditAccount ||
    creditAccount.deleted_at ||
    creditAccount.book_id !== bookId ||
    creditAccount.type !== "credit"
  ) {
    throw new Error("找不到要繳款的信用卡帳戶");
  }
  if (
    !bankAccount ||
    bankAccount.deleted_at ||
    bankAccount.book_id !== bookId ||
    bankAccount.type !== "bank"
  ) {
    throw new Error("找不到要扣款的銀行帳戶");
  }

  return createTransaction(bookId, {
    type: "transfer",
    amount,
    date: input.date,
    note: input.note?.trim() || "繳信用卡費",
    account_id: input.bankAccountId,
    transfer_account_id: input.creditAccountId,
    holding_id: input.holdingId,
    category_id: null,
  });
}

/**
 * Update a credit card account's 待繳 (closed statement, not yet paid)
 * directly without deducting any bank holdings or adding fake expense rows.
 * Spending dated after the last statement closing date stays 下期累積.
 */
export async function setCreditCardPendingDebt(
  bookId: string,
  creditAccountId: string,
  targetDebt: number,
  asOf: string = todayLocal(),
  /** 下期累積 the bank shows now (未出帳). Omit to keep the stored one. */
  nextCycleTotal?: number,
): Promise<void> {
  const safeDebt = roundMoney(targetDebt);
  if (!Number.isFinite(safeDebt) || safeDebt < 0) {
    throw new Error("待繳卡費金額不能小於 0");
  }
  const creditAccount = await db.accounts.get(creditAccountId);
  if (
    !creditAccount ||
    creditAccount.deleted_at ||
    creditAccount.book_id !== bookId ||
    creditAccount.type !== "credit"
  ) {
    throw new Error("找不到對應的信用卡帳戶");
  }
  const transactions = await db.transactions
    .where("book_id")
    .equals(bookId)
    .filter((row) => !row.deleted_at)
    .toArray();
  const closing = lastStatementDate(asOf);
  // Stored as the bank's 未出帳 total; the summary derives the virtual charge.
  let stored: ManualUnbilled | null;
  if (nextCycleTotal !== undefined) {
    const safeNext = roundMoney(nextCycleTotal);
    if (!Number.isFinite(safeNext) || safeNext < 0) {
      throw new Error("下期累積金額不能小於 0");
    }
    stored = safeNext > 0 ? { amount: safeNext, asOf } : null;
  } else {
    // A stored 未出帳 that has since been billed is now part of 待繳, which
    // this call sets directly: drop it so it is not counted twice.
    const previous = manualUnbilledOf(creditAccount);
    const charge = manualUnbilledCharge(creditAccountId, previous, transactions);
    stored = previous && charge && charge.asOf > closing ? previous : null;
  }
  const nextOpening = openingBalanceForTargetDebt(
    creditAccountId,
    safeDebt,
    transactions,
    asOf,
    manualUnbilledCharge(creditAccountId, stored, transactions),
  );
  await updateAccount(creditAccountId, {
    opening_balance: nextOpening,
    card_unbilled_amount: stored?.amount ?? null,
    card_unbilled_as_of: stored?.asOf ?? null,
  });
}

/** Live rows that touch a credit account (charges, refunds, payments). */
export async function listCreditCardTransactions(
  bookId: string,
): Promise<Transaction[]> {
  const accounts = await listAccounts(bookId);
  const creditIds = new Set(
    accounts
      .filter((account) => !account.deleted_at && account.type === "credit")
      .map((account) => account.id),
  );
  if (creditIds.size === 0) return [];
  // Index reads instead of a whole-book scan. Consumers (creditCardDebtSummary,
  // cardStatementDetails) only read transfer_account_id on transfers.
  return transactionsTouchingAccounts(bookId, [...creditIds]);
}

export async function updateTransaction(
  id: string,
  patch: Partial<
    Pick<
      Transaction,
      | "type"
      | "amount"
      | "date"
      | "note"
      | "account_id"
      | "category_id"
      | "transfer_account_id"
      | "hold_status"
      | "release_transaction_id"
      | "reimbursable_amount"
      | "reimbursement_status"
      | "holding_id"
      | "tag"
      | "receipt_path"
      | "splits"
      | "borrowed_from"
      | "borrowed_amount"
      | "borrowed_settled"
      | "discount_amount"
      | "discount_source"
      | "fee_amount"
    >
  >,
): Promise<void> {
  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      const existing = await db.transactions.get(id);
      if (!existing || existing.deleted_at) return;
      if (patch.date !== undefined && !isIsoDate(patch.date)) {
        throw new Error("請選擇日期");
      }
      const nextType = patch.type ?? existing.type;
      const isHold = nextType === "hold";
      const isExpense = nextType === "expense";
      const nextAmount =
        patch.amount !== undefined
          ? roundMoney(Math.abs(patch.amount))
          : existing.amount;

      let reimbursable_amount: number | null = null;
      let reimbursement_status: Transaction["reimbursement_status"] = null;
      if (isExpense) {
        const raw =
          patch.reimbursable_amount !== undefined
            ? patch.reimbursable_amount
            : existing.reimbursable_amount;
        if (raw != null && raw > 0) {
          reimbursable_amount = roundMoney(raw);
          reimbursement_status =
            patch.reimbursement_status !== undefined
              ? patch.reimbursement_status
              : (existing.reimbursement_status ?? "pending");
        }
      }
      const reimbursement_holding_id =
        reimbursement_status === "received"
          ? existing.reimbursement_holding_id ?? null
          : null;
      const reimbursementMoves = reimbursementCreditMoves(
        reimbursementCredit(existing),
        reimbursementCredit({
          type: nextType,
          reimbursable_amount,
          reimbursement_status,
          reimbursement_holding_id,
        }),
      );
      // Money in before the spend, money out after it, so an exact balance does
      // not read as a shortfall in between.
      for (const move of reimbursementMoves.filter((row) => row.delta > 0)) {
        await applyReimbursementBalance(existing.book_id, move.holdingId, move.delta);
      }

      let borrowed_from: string | null = null;
      let borrowed_amount: number | null = null;
      let borrowed_settled: boolean | null = null;
      if (isExpense) {
        const rawFrom =
          patch.borrowed_from !== undefined
            ? patch.borrowed_from
            : existing.borrowed_from;
        if (rawFrom?.trim()) {
          borrowed_from = normalizeBorrowedName(rawFrom);
          const rawAmt =
            patch.borrowed_amount !== undefined
              ? patch.borrowed_amount
              : existing.borrowed_amount;
          borrowed_amount =
            rawAmt != null && rawAmt > 0
              ? roundMoney(rawAmt)
              : nextAmount;
          borrowed_settled =
            patch.borrowed_settled !== undefined
              ? Boolean(patch.borrowed_settled)
              : Boolean(existing.borrowed_settled);
        }
      }

      let discount_amount: number | null = null;
      let discount_source: string | null = null;
      if (isExpense) {
        const rawDiscountAmt =
          patch.discount_amount !== undefined
            ? patch.discount_amount
            : existing.discount_amount;
        discount_amount = normalizeDiscountAmount(rawDiscountAmt);
        if (discount_amount != null) {
          const rawDiscountSrc =
            patch.discount_source !== undefined
              ? patch.discount_source
              : existing.discount_source;
          discount_source = normalizeDiscountSource(rawDiscountSrc);
        }
      }

      const supportsFee =
        nextType === "expense" || nextType === "transfer" || nextType === "hold";
      const fee_amount = supportsFee
        ? normalizeFeeAmount(
            patch.fee_amount !== undefined
              ? patch.fee_amount
              : existing.fee_amount,
          )
        : null;

      const borrowedPending = Boolean(borrowed_from) && !borrowed_settled;
      const holding_id = await commitHoldingSpend({
        bookId: existing.book_id,
        previous: existing,
        next: {
          type: nextType,
          amount: nextAmount,
          account_id: patch.account_id ?? existing.account_id,
          holding_id: borrowedPending
            ? null
            : patch.holding_id !== undefined
              ? patch.holding_id
              : existing.holding_id,
          deleted: false,
          borrowedPending,
        },
      });
      for (const move of reimbursementMoves.filter((row) => row.delta < 0)) {
        await applyReimbursementBalance(existing.book_id, move.holdingId, move.delta);
      }

      await db.transactions.update(id, {
        ...patch,
        amount: nextAmount,
        hold_status: isHold
          ? (patch.hold_status ?? existing.hold_status ?? "held")
          : null,
        release_transaction_id: isHold
          ? (patch.release_transaction_id !== undefined
              ? patch.release_transaction_id
              : existing.release_transaction_id)
          : null,
        reimbursable_amount,
        reimbursement_status,
        reimbursement_holding_id,
        // commitHoldingSpend ignores invest rows; keep the bank they drew from,
        // or a later delete could not return the money.
        holding_id:
          nextType === "invest" && existing.type === "invest"
            ? existing.holding_id
            : holding_id,
        target_holding_id:
          nextType === "invest" ? existing.target_holding_id : null,
        tag: normalizeTransactionTag(
          nextType,
          patch.tag !== undefined ? patch.tag : existing.tag,
        ),
        splits:
          nextType === "expense"
            ? parseSplits(
                patch.splits !== undefined ? patch.splits : existing.splits,
              )
            : null,
        borrowed_from,
        borrowed_amount,
        borrowed_settled,
        discount_amount,
        discount_source,
        fee_amount,
        updated_at: nowIso(),
        client_id: getClientId(),
        sync_status: "pending",
      });
    },
  );
}

export type SoftDeleteResult = {
  deletedIds: string[];
  /** Hold that was reopened because its refund income was deleted. */
  reopenedHoldId?: string;
};

export async function softDeleteTransaction(
  id: string,
): Promise<SoftDeleteResult> {
  const existing = await db.transactions.get(id);
  if (!existing || existing.deleted_at) return { deletedIds: [] };

  const stamp = nowIso();
  const tombstone = {
    deleted_at: stamp,
    updated_at: stamp,
    client_id: getClientId(),
    sync_status: "pending" as const,
  };
  const result: SoftDeleteResult = { deletedIds: [] };

  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    db.stock_trades,
    async () => {
    const row = await db.transactions.get(id);
    if (!row || row.deleted_at) return;
    if (row.type === "invest") await assertInvestNotFilled(row);

    await commitHoldingSpend({
      bookId: row.book_id,
      previous: row,
      next: {
        type: row.type,
        amount: row.amount,
        account_id: row.account_id,
        holding_id: row.holding_id,
        deleted: true,
      },
    });
    // The received reimbursement leaves with the expense, after its own refund
    // so an exact balance does not read as a shortfall in between.
    await moveReimbursement(row, { ...row, deleted_at: stamp }, true);
    if (
      row.type === "invest" &&
      row.holding_id &&
      row.target_holding_id
    ) {
      await reverseInvestMove({
        bookId: row.book_id,
        sourceId: row.holding_id,
        targetId: row.target_holding_id,
        amount: row.amount,
        lenient: true,
      });
    }

    // Keep hold ↔ release income paired so account balances stay consistent.
    if (row.type === "hold" && row.release_transaction_id) {
      const income = await db.transactions.get(row.release_transaction_id);
      if (income && !income.deleted_at) {
        await commitHoldingSpend({
          bookId: income.book_id,
          previous: income,
          next: {
            type: income.type,
            amount: income.amount,
            account_id: income.account_id,
            holding_id: income.holding_id,
            deleted: true,
          },
        });
        await db.transactions.update(income.id, tombstone);
        result.deletedIds.push(income.id);
      }
    } else if (
      row.type === "income" &&
      row.note.startsWith(HOLD_REFUND_NOTE_PREFIX)
    ) {
      // Removing the refund reopens the hold instead of erasing the deposit.
      // release_transaction_id is not indexed; the note prefix keeps this scan rare.
      const hold = await bookTransactions(row.book_id)
        .filter(
          (tx) =>
            !tx.deleted_at &&
            tx.type === "hold" &&
            tx.release_transaction_id === row.id,
        )
        .first();
      if (hold) {
        await db.transactions.update(hold.id, {
          hold_status: "held",
          release_transaction_id: null,
          updated_at: stamp,
          client_id: getClientId(),
          sync_status: "pending",
        });
        result.reopenedHoldId = hold.id;
      }
    }

    await db.transactions.update(row.id, tombstone);
    result.deletedIds.push(row.id);
  },
  );
  return result;
}

export async function getTransaction(
  id: string,
): Promise<Transaction | undefined> {
  const row = await db.transactions.get(id);
  if (!row || row.deleted_at) return undefined;
  return row;
}

export async function restoreTransaction(id: string): Promise<void> {
  await db.transaction(
    "rw",
    db.transactions,
    db.holdings,
    db.accounts,
    async () => {
      const existing = await db.transactions.get(id);
      if (!existing) return;
      if (existing.deleted_at) {
        const account = await db.accounts.get(existing.account_id);
        const borrowedPending = isBorrowedPending(existing);
        const bank = existing.holding_id
          ? await db.holdings.get(existing.holding_id)
          : undefined;
        const bankIsLive =
          !!bank && !bank.deleted_at && bank.book_id === existing.book_id;
        // Deleting skipped a bank that is gone, so undo must skip it too. The
        // reimbursement goes back first: it may be what covers the expense.
        await moveReimbursement(existing, { ...existing, deleted_at: null }, true);
        await commitHoldingSpend({
          bookId: existing.book_id,
          previous: existing,
          next: {
            type: existing.type,
            amount: existing.amount,
            account_id: existing.account_id,
            holding_id:
              !borrowedPending && bankIsLive && account?.type === "bank"
                ? existing.holding_id
                : null,
            deleted: false,
            borrowedPending,
          },
        });
        if (
          existing.type === "invest" &&
          existing.holding_id &&
          existing.target_holding_id
        ) {
          await applyInvestMove({
            bookId: existing.book_id,
            sourceId: existing.holding_id,
            targetId: existing.target_holding_id,
            amount: existing.amount,
            lenient: true,
          });
        }
      }
      await db.transactions.update(id, {
        deleted_at: null,
        ...touchMeta(),
      });
    },
  );
}

/** Undo a delete, including the paired hold / refund income if that was tombstoned too. */
export async function restoreDeletedPair(
  result: SoftDeleteResult,
): Promise<void> {
  for (const id of result.deletedIds) {
    await restoreTransaction(id);
  }
  if (!result.reopenedHoldId) return;
  const incomeId = result.deletedIds[0];
  if (!incomeId) return;
  const hold = await db.transactions.get(result.reopenedHoldId);
  const income = await db.transactions.get(incomeId);
  if (!hold || hold.deleted_at || !income || income.deleted_at) return;
  await db.transactions.update(hold.id, {
    hold_status: "released",
    release_transaction_id: income.id,
    ...touchMeta(),
  });
}

/**
 * Delete several rows. A refused row is reported instead of stopping the rest,
 * so the caller always gets what it needs to undo the ones that were deleted.
 */
export async function softDeleteTransactions(ids: string[]): Promise<{
  deleted: SoftDeleteResult[];
  failures: Array<{ id: string; message: string }>;
}> {
  const deleted: SoftDeleteResult[] = [];
  const failures: Array<{ id: string; message: string }> = [];
  for (const id of ids) {
    try {
      deleted.push(await softDeleteTransaction(id));
    } catch (error) {
      failures.push({ id, message: error instanceof Error ? error.message : "刪除失敗" });
    }
  }
  return { deleted, failures };
}

/** Undo softDeleteTransactions(), last first. Every row is tried before a failure is thrown. */
export async function restoreDeletedPairs(deleted: SoftDeleteResult[]): Promise<void> {
  const errors: unknown[] = [];
  for (const pair of [...deleted].reverse()) {
    try {
      await restoreDeletedPair(pair);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}

export async function duplicateTransaction(
  id: string,
  date = todayIso(),
): Promise<Transaction | undefined> {
  const existing = await getTransaction(id);
  if (!existing) return undefined;
  return createTransaction(existing.book_id, {
    type: existing.type,
    amount: existing.amount,
    date,
    note: existing.note,
    account_id: existing.account_id,
    category_id: existing.category_id,
    transfer_account_id: existing.transfer_account_id,
    hold_status: existing.type === "hold" ? "held" : null,
    reimbursable_amount:
      existing.type === "expense" ? existing.reimbursable_amount : null,
    reimbursement_status:
      existing.type === "expense" && existing.reimbursable_amount
        ? "pending"
        : null,
    holding_id: existing.holding_id,
    tag: existing.tag,
    splits:
      existing.type === "expense" && existing.splits?.length
        ? existing.splits.map((s) => ({ name: s.name, amount: s.amount }))
        : null,
    borrowed_from:
      existing.type === "expense" ? existing.borrowed_from : null,
    borrowed_amount:
      existing.type === "expense" ? existing.borrowed_amount : null,
    borrowed_settled:
      existing.type === "expense" && existing.borrowed_from?.trim()
        ? false
        : null,
    discount_amount:
      existing.type === "expense" ? (existing.discount_amount ?? null) : null,
    discount_source:
      existing.type === "expense" && existing.discount_amount
        ? (existing.discount_source ?? null)
        : null,
    fee_amount: existing.fee_amount ?? null,
  });
}

/** Take back or re-deposit a received reimbursement when its row is deleted or restored. */
async function moveReimbursement(
  previous: Transaction,
  next: Transaction,
  skipMissingHolding = false,
) {
  for (const move of reimbursementCreditMoves(
    reimbursementCredit(previous),
    reimbursementCredit(next),
  )) {
    if (skipMissingHolding) {
      const holding = await db.holdings.get(move.holdingId);
      if (!holding || holding.deleted_at) continue;
    }
    await applyReimbursementBalance(previous.book_id, move.holdingId, move.delta);
  }
}

async function applyReimbursementBalance(
  bookId: string,
  holdingId: string,
  delta: number,
) {
  const holding = await db.holdings.get(holdingId);
  if (!holding || holding.deleted_at || holding.book_id !== bookId || holding.kind !== "savings") {
    throw new Error("找不到報銷入帳的活存帳戶");
  }
  const next = centsOf(holding.amount) + centsOf(delta);
  if (next < 0) {
    throw new Error(`「${holding.name}」餘額不足，無法撤銷這筆報銷入帳`);
  }
  await db.holdings.update(holding.id, {
    amount: next / 100,
    ...touchMeta(),
  });
}

/** Mark a reimbursement received and deposit it into the Cathay savings holding. */
export async function markReimbursementReceived(id: string): Promise<void> {
  await db.transaction("rw", db.transactions, db.holdings, async () => {
    const existing = await db.transactions.get(id);
    if (
      !existing || existing.deleted_at || existing.type !== "expense" ||
      !existing.reimbursable_amount ||
      (existing.reimbursement_status !== "pending" &&
        !(existing.reimbursement_status === "received" && !existing.reimbursement_holding_id))
    ) return;

    // Reimbursements are only ever received into the 國泰 savings account.
    const holdings = await db.holdings.where("book_id").equals(existing.book_id).toArray();
    const destination = findReimbursementHolding(holdings, existing.book_id);
    if (!destination) throw new Error(REIMBURSEMENT_HOLDING_MISSING);

    await applyReimbursementBalance(existing.book_id, destination.id, existing.reimbursable_amount);
    await db.transactions.update(id, {
      reimbursement_status: "received",
      reimbursement_holding_id: destination.id,
      ...touchMeta(),
    });
  });
}

/** Undo a received reimbursement and reverse its bank deposit. */
export async function undoReimbursementReceived(id: string): Promise<void> {
  await db.transaction("rw", db.transactions, db.holdings, async () => {
    const existing = await db.transactions.get(id);
    if (
      !existing || existing.deleted_at || existing.type !== "expense" ||
      !existing.reimbursable_amount || existing.reimbursement_status !== "received"
    ) return;

    // Older received rows were status-only. They have no stored bank movement.
    if (existing.reimbursement_holding_id) {
      await applyReimbursementBalance(
        existing.book_id,
        existing.reimbursement_holding_id,
        -existing.reimbursable_amount,
      );
    }
    await db.transactions.update(id, {
      reimbursement_status: "pending",
      reimbursement_holding_id: null,
      ...touchMeta(),
    });
  });
}

/**
 * Mark a borrowed/advanced expense as settled (repaid to payer).
 */
export async function markBorrowedSettled(id: string): Promise<void> {
  const existing = await getTransaction(id);
  if (
    !existing ||
    existing.type !== "expense" ||
    !existing.borrowed_from?.trim() ||
    existing.borrowed_settled === true
  ) {
    return;
  }
  await updateTransaction(id, { borrowed_settled: true });
}

/**
 * Undo mark borrowed settled: back to pending repayment.
 * Uses updateTransaction so any linked bank holding deduction is refunded too.
 */
export async function undoBorrowedSettled(id: string): Promise<void> {
  const existing = await getTransaction(id);
  if (
    !existing ||
    existing.type !== "expense" ||
    !existing.borrowed_from?.trim() ||
    !existing.borrowed_settled
  ) {
    return;
  }
  await updateTransaction(id, { borrowed_settled: false });
}

/** Mark one friend's share in a split expense as settled (paid back). */
export async function settleSplitShare(
  txId: string,
  personName: string,
): Promise<void> {
  const existing = await db.transactions.get(txId);
  if (!existing || !existing.splits?.length) return;
  const nextSplits = existing.splits.map((s) =>
    s.name === personName ? { ...s, settled: true } : s,
  );
  await updateTransaction(txId, { splits: nextSplits });
}

/** Revert one friend's share in a split expense back to unsettled. */
export async function unsettleSplitShare(
  txId: string,
  personName: string,
): Promise<void> {
  const existing = await db.transactions.get(txId);
  if (!existing || !existing.splits?.length) return;
  const nextSplits = existing.splits.map((s) =>
    s.name === personName ? { ...s, settled: false } : s,
  );
  await updateTransaction(txId, { splits: nextSplits });
}

/** Mark all friends' shares in a split expense as settled. */
export async function settleAllSplits(txId: string): Promise<void> {
  const existing = await db.transactions.get(txId);
  if (!existing || !existing.splits?.length) return;
  const nextSplits = existing.splits.map((s) => ({ ...s, settled: true }));
  await updateTransaction(txId, { splits: nextSplits });
}

/** Revert all friends' shares in a split expense back to unsettled. */
export async function unsettleAllSplits(txId: string): Promise<void> {
  const existing = await db.transactions.get(txId);
  if (!existing || !existing.splits?.length) return;
  const nextSplits = existing.splits.map((s) => ({ ...s, settled: false }));
  await updateTransaction(txId, { splits: nextSplits });
}

/** Mark a hold as refunded: creates matching income and links it. */
export async function releaseHold(
  id: string,
  releaseDate = todayIso(),
): Promise<Transaction | undefined> {
  let income: Transaction | undefined;

  await db.transaction("rw", db.transactions, async () => {
    const existing = await db.transactions.get(id);
    if (
      !existing ||
      existing.deleted_at ||
      existing.type !== "hold" ||
      (existing.hold_status ?? "held") !== "held"
    ) {
      return;
    }

    const note = existing.note.trim()
      ? `${HOLD_REFUND_NOTE_PREFIX}${existing.note.trim()}`
      : `${HOLD_REFUND_NOTE_PREFIX}扣住款項`;

    income = {
      ...baseMeta(),
      book_id: existing.book_id,
      type: "income",
      amount: existing.amount,
      date: releaseDate,
      note,
      account_id: existing.account_id,
      category_id: null,
      transfer_account_id: null,
      hold_status: null,
      release_transaction_id: null,
      reimbursable_amount: null,
      reimbursement_status: null,
      holding_id: null,
      tag: null,
      target_holding_id: null,
    };
    await db.transactions.add(income);
    await db.transactions.update(existing.id, {
      hold_status: "released",
      release_transaction_id: income.id,
      updated_at: nowIso(),
      client_id: getClientId(),
      sync_status: "pending",
    });
  });

  return income;
}

export async function listTransactionsForAccount(
  bookId: string,
  accountId: string,
): Promise<Transaction[]> {
  // Dollar-cost rows move holdings, not this cash-flow account.
  const rows = (await transactionsTouchingAccounts(bookId, [accountId]))
    .filter((row) => row.type !== "invest")
    .reverse();

  const categories = await listCategories(bookId);
  const names = new Map(categories.map((row) => [row.id, row.name]));
  const nameOf = (categoryId: string | null) =>
    categoryId ? names.get(categoryId) : null;

  return rows
    .sort((a, b) => compareMonthTransactions(a, b, nameOf))
    .slice(0, 300);
}

export function computeAccountFlowTotals(
  rows: readonly Transaction[],
  accountId: string,
): {
  income: number;
  expense: number;
  expenseCash: number;
  held: number;
  transferIn: number;
  transferOut: number;
} {
  let income = 0;
  let expense = 0;
  let expenseCash = 0;
  let held = 0;
  let transferIn = 0;
  let transferOut = 0;
  for (const tx of rows) {
    if (tx.deleted_at || tx.type === "invest") continue;
    if (isBorrowedPending(tx)) continue;
    if (tx.type === "income" && tx.account_id === accountId) {
      income += tx.amount;
    }
    if (tx.type === "expense" && tx.account_id === accountId) {
      expense += expenseDisplayAmount(tx);
      expenseCash += tx.amount;
    }
    if (tx.type === "hold" && tx.account_id === accountId) {
      held += tx.amount;
    }
    if (tx.type === "transfer") {
      if (tx.account_id === accountId) {
        transferOut += tx.amount;
      }
      if (tx.transfer_account_id === accountId) {
        transferIn += tx.amount;
      }
    }
  }
  return {
    income: roundMoney(income),
    expense: roundMoney(expense),
    expenseCash: roundMoney(expenseCash),
    held: roundMoney(held),
    transferIn: roundMoney(transferIn),
    transferOut: roundMoney(transferOut),
  };
}

/** Untruncated 流入／實際花掉／扣住／轉帳 for an account, independent of the 300-row list. */
export async function accountFlowTotals(
  bookId: string,
  accountId: string,
): Promise<{
  income: number;
  expense: number;
  expenseCash: number;
  held: number;
  transferIn: number;
  transferOut: number;
}> {
  // computeAccountFlowTotals skips invest rows and only reads
  // transfer_account_id on transfers, so the indexed slice is enough.
  const rows = await transactionsTouchingAccounts(bookId, [accountId]);
  return computeAccountFlowTotals(rows, accountId);
}

export async function listBudgets(
  bookId: string,
  year: number,
  month: number,
): Promise<Budget[]> {
  return db.budgets
    .where("[book_id+year+month]")
    .equals([bookId, year, month])
    .filter((row) => !row.deleted_at)
    .toArray();
}

export async function listYearBudgets(
  bookId: string,
  year: number,
): Promise<Budget[]> {
  return listBudgets(bookId, year, 0);
}

export async function listAllBudgetsForYear(
  bookId: string,
  year: number,
): Promise<Budget[]> {
  return db.budgets
    .where("[book_id+year+month]")
    .between([bookId, year, 0], [bookId, year, 12], true, true)
    .filter((row) => !row.deleted_at)
    .toArray();
}

export async function upsertBudget(
  bookId: string,
  input: {
    year: number;
    month: number;
    category_id: string | null;
    amount: number;
  },
): Promise<Budget> {
  const existing = await db.budgets
    .where("[book_id+year+month]")
    .equals([bookId, input.year, input.month])
    .filter(
      (row) => !row.deleted_at && row.category_id === input.category_id,
    )
    .first();

  const amount = roundMoney(Math.abs(input.amount));

  if (existing) {
    await db.budgets.update(existing.id, {
      amount,
      ...touchMeta(),
    });
    return { ...existing, amount };
  }

  const budget: Budget = {
    ...baseMeta(),
    book_id: bookId,
    year: input.year,
    month: input.month,
    category_id: input.category_id,
    amount,
  };
  await db.budgets.add(budget);
  return budget;
}

export async function softDeleteBudget(id: string): Promise<void> {
  const existing = await db.budgets.get(id);
  if (!existing || existing.deleted_at) return;
  await db.budgets.update(id, {
    deleted_at: nowIso(),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}

export async function listTemplates(bookId: string): Promise<Template[]> {
  return db.templates
    .where("[book_id+sort_order]")
    .between([bookId, Dexie.minKey], [bookId, Dexie.maxKey])
    .filter((row) => !row.deleted_at)
    .toArray();
}

export async function createTemplate(
  bookId: string,
  input: {
    name: string;
    type: TransactionType;
    amount: number;
    note?: string;
    account_id: string;
    category_id?: string | null;
    transfer_account_id?: string | null;
    holding_id?: string | null;
    sort_order?: number;
  },
): Promise<Template> {
  const maxSort = await db.templates.where("book_id").equals(bookId).count();
  const template: Template = {
    ...baseMeta(),
    book_id: bookId,
    name: input.name.trim(),
    type: input.type,
    amount: roundMoney(Math.abs(input.amount)),
    note: input.note?.trim() ?? "",
    account_id: input.account_id,
    category_id: input.category_id ?? null,
    transfer_account_id: input.transfer_account_id ?? null,
    holding_id: input.holding_id ?? null,
    sort_order: input.sort_order ?? maxSort,
  };
  await db.templates.add(template);
  return template;
}

export async function updateTemplate(
  id: string,
  patch: Partial<
    Pick<
      Template,
      | "name"
      | "type"
      | "amount"
      | "note"
      | "account_id"
      | "category_id"
      | "transfer_account_id"
      | "holding_id"
      | "sort_order"
    >
  >,
): Promise<void> {
  const existing = await db.templates.get(id);
  if (!existing || existing.deleted_at) return;
  await db.templates.update(id, {
    ...patch,
    amount:
      patch.amount !== undefined
        ? roundMoney(Math.abs(patch.amount))
        : existing.amount,
    ...touchMeta(),
  });
}

export async function softDeleteTemplate(id: string): Promise<void> {
  const existing = await db.templates.get(id);
  if (!existing || existing.deleted_at) return;
  await db.templates.update(id, {
    deleted_at: nowIso(),
    ...touchMeta(),
  });
}

/** One-tap reuse: turn a template into a real transaction (defaults to today). */
export async function applyTemplate(
  templateId: string,
  date?: string,
): Promise<Transaction> {
  const template = await db.templates.get(templateId);
  if (!template || template.deleted_at) {
    throw new Error("找不到這個範本");
  }
  const account = await db.accounts.get(template.account_id);
  if (!account || account.deleted_at) {
    throw new Error("這個範本的帳戶已刪除，請先改範本");
  }
  if (template.category_id) {
    const category = await db.categories.get(template.category_id);
    if (!category || category.deleted_at) {
      throw new Error("這個範本的分類已刪除，請先改範本");
    }
  }
  const movesBank =
    account.type === "bank" &&
    (template.type === "expense" ||
      template.type === "income" ||
      template.type === "transfer");
  const holdingId = movesBank ? (template.holding_id ?? null) : null;
  if (holdingId) {
    const holding = await db.holdings.get(holdingId);
    if (!holding || holding.deleted_at || holding.book_id !== template.book_id) {
      throw new Error("這個範本的銀行存款已刪除，請先改範本");
    }
  }
  return createTransaction(template.book_id, {
    type: template.type,
    amount: template.amount,
    date: date ?? todayIso(),
    note: template.note,
    account_id: template.account_id,
    category_id: template.category_id,
    transfer_account_id: template.transfer_account_id,
    holding_id: holdingId,
  });
}

export async function createTemplateFromTransaction(
  transactionId: string,
  name: string,
): Promise<Template> {
  const tx = await db.transactions.get(transactionId);
  if (!tx || tx.deleted_at) {
    throw new Error("找不到這筆交易");
  }
  return createTemplate(tx.book_id, {
    name,
    type: tx.type,
    amount: tx.amount,
    note: tx.note,
    account_id: tx.account_id,
    category_id: tx.category_id,
    transfer_account_id: tx.transfer_account_id,
    holding_id: tx.holding_id,
  });
}

export async function accountBalances(
  bookId: string,
): Promise<AccountBalance[]> {
  const [accounts, transactions] = await Promise.all([
    listAccounts(bookId),
    bookTransactions(bookId)
      .filter((row) => !row.deleted_at)
      .toArray(),
  ]);

  const deltas = new Map<string, number>();
  const add = (accountId: string | null, amount: number) => {
    if (!accountId) return;
    deltas.set(accountId, roundMoney((deltas.get(accountId) ?? 0) + amount));
  };

  for (const tx of transactions) {
    if (isBorrowedPending(tx)) continue;
    if (tx.type === "income") {
      add(tx.account_id, tx.amount);
    } else if (tx.type === "expense" || tx.type === "hold") {
      add(tx.account_id, -tx.amount);
    } else if (tx.type === "transfer") {
      add(tx.account_id, -tx.amount);
      add(tx.transfer_account_id, tx.amount);
    }
  }

  return accounts.map((account) => ({
    account,
    balance: roundMoney(
      (account.opening_balance ?? 0) + (deltas.get(account.id) ?? 0),
    ),
  }));
}

/** Pending 核銷 and unreleased 扣住, oldest first. Not limited to one month. */
export async function listOpenItems(bookId: string): Promise<Transaction[]> {
  const rows = await bookTransactions(bookId)
    .filter((row) => !row.deleted_at && isOpenItem(row))
    .toArray();
  return rows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.note.localeCompare(b.note, "zh-Hant"),
  );
}

/** Sum of live 扣住 rows that have not been refunded yet. */
export async function outstandingHeldTotal(bookId: string): Promise<number> {
  // The type index reads only 扣住 rows instead of the whole book.
  const rows = await db.transactions
    .where("type")
    .equals("hold")
    .filter(
      (row) =>
        row.book_id === bookId &&
        typeof row.date === "string" &&
        !row.deleted_at &&
        (row.hold_status ?? "held") === "held",
    )
    .toArray();
  rows.sort(compareBookIndexOrder);
  return roundMoney(rows.reduce((sum, row) => sum + row.amount, 0));
}

/**
 * Live 定期定額 (invest) rows for this book, newest first — the same order
 * listTransactionsBetween() returns. Reads the type index so the stock panel
 * does not load the whole book just to find unfilled DCA contributions.
 */
export async function listInvestTransactions(
  bookId: string,
): Promise<Transaction[]> {
  const rows = await db.transactions
    .where("type")
    .equals("invest")
    .filter(
      (row) =>
        row.book_id === bookId &&
        typeof row.date === "string" &&
        !row.deleted_at,
    )
    .toArray();
  return rows.sort(compareBookIndexOrder).reverse();
}

export async function bookTotals(
  bookId: string,
): Promise<{ total: number; accounts: number; holdings: number; held: number }> {
  const [balances, holdings, held, accountRows, cardRows] = await Promise.all([
    accountBalances(bookId),
    listHoldings(bookId),
    outstandingHeldTotal(bookId),
    listAccounts(bookId),
    listCreditCardTransactions(bookId),
  ]);
  const accounts = roundMoney(
    balances.reduce((sum, item) => sum + item.balance, 0),
  );
  const holdingSum = roundMoney(
    holdings.reduce((sum, item) => sum + item.amount, 0),
  );
  // All card debt (closed statement + next cycle, incl. hand-entered 未出帳):
  // net worth counts every dollar owed, even the part 可用 does not reserve yet.
  const creditDebt = creditCardDebtSummary(accountRows, cardRows, todayLocal()).totalDebt;
  return {
    accounts,
    holdings: holdingSum,
    held,
    // Wealth headline = deposits minus unpaid credit card debt.
    total: roundMoney(holdingSum - creditDebt),
  };
}

export async function listHoldings(bookId: string): Promise<Holding[]> {
  const rows = await db.holdings.where("book_id").equals(bookId).sortBy("sort_order");
  return rows.filter((row) => !row.deleted_at);
}

export async function createHolding(
  bookId: string,
  input: {
    name: string;
    kind: HoldingKind;
    institution?: string;
    amount: number;
    annual_rate?: number;
    compounding?: InterestCompounding;
    start_date?: string;
    maturity_date?: string | null;
    note?: string;
    color?: string;
    icon?: string;
    ticker?: string | null;
    shares?: number | null;
    cost_basis?: number | null;
    market_price?: number | null;
    realized_pnl?: number | null;
    market?: Holding["market"];
    currency?: Holding["currency"];
    native_cost_basis?: number | null;
    buy_schedule_days?: number[];
    monthly_budget?: number;
  },
): Promise<Holding> {
  const maxSort = await db.holdings.where("book_id").equals(bookId).count();
  const holding: Holding = {
    ...baseMeta(),
    book_id: bookId,
    name: input.name.trim(),
    kind: input.kind,
    institution: input.institution?.trim() ?? "",
    amount: roundMoney(Math.max(0, input.amount)),
    annual_rate: Math.max(0, input.annual_rate ?? 0),
    compounding: input.compounding ?? (input.annual_rate ? "simple" : "none"),
    start_date: input.start_date ?? todayIso(),
    maturity_date: input.maturity_date ?? null,
    note: input.note?.trim() ?? "",
    color: input.color ?? "#0f7a5f",
    icon: input.icon ?? "wallet",
    sort_order: maxSort,
    ticker: input.ticker ?? null,
    shares: input.shares ?? 0,
    cost_basis: input.cost_basis ?? 0,
    market_price: input.market_price ?? null,
    realized_pnl: input.realized_pnl ?? 0,
    market: input.kind === "stock" ? input.market ?? "TW" : undefined,
    currency: input.kind === "stock" ? input.currency ?? "TWD" : undefined,
    native_cost_basis: input.native_cost_basis ?? input.cost_basis ?? 0,
    buy_schedule_days: input.buy_schedule_days ?? [],
    monthly_budget: input.monthly_budget ?? 0,
  };
  await db.holdings.add(holding);
  return holding;
}

export async function updateHolding(
  id: string,
  patch: Partial<
    Pick<
      Holding,
      | "name"
      | "kind"
      | "institution"
      | "amount"
      | "annual_rate"
      | "compounding"
      | "start_date"
      | "maturity_date"
      | "note"
      | "color"
      | "icon"
      | "sort_order"
      | "ticker"
      | "shares"
      | "cost_basis"
      | "market_price"
      | "realized_pnl"
      | "market"
      | "currency"
      | "native_cost_basis"
      | "buy_schedule_days"
      | "monthly_budget"
    >
  >,
): Promise<void> {
  const existing = await db.holdings.get(id);
  if (!existing || existing.deleted_at) return;
  const next: Partial<Holding> = { ...patch, ...touchMeta() };
  if (patch.amount !== undefined) {
    next.amount = roundMoney(Math.max(0, patch.amount));
  }
  if (patch.annual_rate !== undefined) {
    next.annual_rate = Math.max(0, patch.annual_rate);
  }
  await db.holdings.update(id, next);
}

export async function softDeleteHolding(id: string): Promise<void> {
  const existing = await db.holdings.get(id);
  if (!existing || existing.deleted_at) return;
  await db.holdings.update(id, {
    deleted_at: nowIso(),
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending",
  });
}

export async function restoreHolding(id: string): Promise<void> {
  const existing = await db.holdings.get(id);
  if (!existing) return;
  await db.holdings.update(id, {
    deleted_at: null,
    ...touchMeta(),
  });
}

/**
 * Books an income transaction for estimated interest. Principal on the
 * holding is unchanged — this is a normal income row, not a balance rewrite.
 */
export async function recordHoldingInterest(
  holdingId: string,
  period: "month" | "year",
): Promise<Transaction> {
  const holding = await db.holdings.get(holdingId);
  if (!holding || holding.deleted_at) {
    throw new Error("找不到這筆存款");
  }
  const amount =
    period === "year"
      ? yearlyInterest(holding.amount, holding.annual_rate, holding.compounding)
      : monthlyInterest(holding.amount, holding.annual_rate);
  if (amount <= 0) {
    throw new Error("這筆存款沒有可記入的利息");
  }

  const accounts = await listAccounts(holding.book_id);
  const account =
    accounts.find((row) => row.type === "bank") ?? accounts[0];
  if (!account) {
    throw new Error("請先新增一個帳戶再記入利息");
  }

  const categories = await listCategories(holding.book_id, "income");
  const preferred =
    holding.kind === "fund" || holding.kind === "stock" ? "投資收益" : "定存利息";
  const category =
    categories.find((row) => row.name === preferred) ??
    categories.find(
      (row) => row.name.includes("利息") || row.name.includes("投資"),
    ) ??
    categories[0] ??
    null;

  const periodLabel = period === "year" ? "年利息" : "月利息";
  return createTransaction(holding.book_id, {
    type: "income",
    amount,
    date: todayIso(),
    note: `${holding.name} ${periodLabel}`,
    account_id: account.id,
    category_id: category?.id ?? null,
  });
}

export function monthSummary(transactions: Transaction[]): PeriodSummary {
  const refundIds = holdRefundIncomeIds(transactions);

  let income = 0;
  let expense = 0;
  let held = 0;
  let heldOutstanding = 0;
  let reimbursablePending = 0;
  let reimbursableReceived = 0;
  let borrowedPending = 0;
  let borrowedPendingSpend = 0;
  let splitSettled = 0;
  for (const tx of transactions) {
    const isPendingBorrowedExpense = isBorrowedPending(tx);
    if (tx.type === "income") {
      if (isHoldRefundIncome(tx, refundIds)) continue;
      income += tx.amount;
    }
    if (tx.type === "expense") {
      if (isPendingBorrowedExpense) {
        // It is a real personal expense/liability, but not a cash outflow yet.
        borrowedPending += borrowedAmount(tx);
        // Net of received reimbursement / settled splits, same as categoryBreakdown.
        borrowedPendingSpend += expenseDisplayAmount(tx);
      } else {
        expense += tx.amount;
      }
      if (tx.reimbursable_amount != null && tx.reimbursable_amount > 0) {
        if (tx.reimbursement_status === "pending") {
          reimbursablePending += tx.reimbursable_amount;
        } else if (tx.reimbursement_status === "received" && !isPendingBorrowedExpense) {
          reimbursableReceived += tx.reimbursable_amount;
        }
      }
      if (tx.splits?.length && !isPendingBorrowedExpense) {
        for (const share of tx.splits) {
          if (share.settled && share.amount > 0) {
            splitSettled += share.amount;
          }
        }
      }
    }
    // Count every hold in-period so later「已退回」does not erase that month's 花費.
    if (tx.type === "hold") {
      held += tx.amount;
      if ((tx.hold_status ?? "held") === "held") heldOutstanding += tx.amount;
    }
  }
  const roundedIncome = roundMoney(income);
  const roundedExpense = roundMoney(expense);
  const roundedHeld = roundMoney(held);
  const roundedHeldOutstanding = roundMoney(heldOutstanding);
  const roundedReimbPending = roundMoney(reimbursablePending);
  const roundedBorrowedPending = roundMoney(borrowedPending);
  const selfPay = roundMoney(
    Math.max(0, roundedExpense - reimbursableReceived - splitSettled) + borrowedPendingSpend,
  );
  return {
    income: roundedIncome,
    expense: roundedExpense,
    held: roundedHeld,
    heldOutstanding: roundedHeldOutstanding,
    outflow: roundMoney(selfPay + roundedHeld),
    // Net uses full cash expense so salary/補助 income is not double-counted.
    net: roundMoney(roundedIncome - roundedExpense),
    reimbursablePending: roundedReimbPending,
    reimbursableReceived: roundMoney(reimbursableReceived),
    borrowedPending: roundedBorrowedPending,
    selfPay,
  };
}

export function categoryBreakdown(
  transactions: Transaction[],
  categories: Category[],
  type: "income" | "expense" = "expense",
): CategoryBreakdownItem[] {
  const map = new Map<
    string | null,
    { amount: number; treatAmount: number }
  >();
  const refundIds =
    type === "income" ? holdRefundIncomeIds(transactions) : new Set<string>();
  for (const tx of transactions) {
    if (tx.type !== type) continue;
    if (type === "income" && isHoldRefundIncome(tx, refundIds)) continue;
    const key = tx.category_id;
    const amount =
      type === "expense" ? expenseDisplayAmount(tx) : tx.amount;
    const bucket = map.get(key) ?? {
      amount: 0,
      treatAmount: 0,
    };
    bucket.amount = roundMoney(bucket.amount + amount);
    if (type === "expense" && tx.tag === TREAT_TAG) {
      bucket.treatAmount = roundMoney(bucket.treatAmount + amount);
    }
    map.set(key, bucket);
  }

  const total = roundMoney(
    [...map.values()].reduce((sum, bucket) => sum + bucket.amount, 0),
  );
  const categoryMap = Object.fromEntries(
    categories.map((category) => [category.id, category]),
  );

  return [...map.entries()]
    .map(([categoryId, bucket]) => {
      const category = categoryId ? categoryMap[categoryId] : undefined;
      return {
        categoryId,
        name: category?.name ?? "未分類",
        color: category?.color ?? "#7f8c8d",
        icon: category?.icon ?? "dots",
        amount: bucket.amount,
        percent: total > 0 ? (bucket.amount / total) * 100 : 0,
        treatAmount: bucket.treatAmount,
      };
    })
    .sort((a, b) => b.amount - a.amount);
}

export function groupTransactionsByDay(
  transactions: Transaction[],
): DayBucket[] {
  const map = new Map<string, DayBucket>();
  const refundIds = holdRefundIncomeIds(transactions);
  for (const tx of transactions) {
    const bucket = map.get(tx.date) ?? {
      date: tx.date,
      income: 0,
      expense: 0,
      held: 0,
      transactions: [],
    };
    if (tx.type === "income" && !isHoldRefundIncome(tx, refundIds)) {
      bucket.income = roundMoney(bucket.income + tx.amount);
    }
    if (tx.type === "expense") {
      bucket.expense = roundMoney(bucket.expense + expenseDisplayAmount(tx));
    }
    if (tx.type === "hold") {
      bucket.held = roundMoney(bucket.held + tx.amount);
    }
    bucket.transactions.push(tx);
    map.set(tx.date, bucket);
  }
  return [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/** One row per year from `startYear` through `endYear`, including years with no rows. */
export function yearlyTotals(
  transactions: Transaction[],
  startYear: number,
  endYear: number,
) {
  const span = Math.max(0, endYear - startYear + 1);
  const years = Array.from({ length: span }, (_, index) => ({
    year: startYear + index,
    income: 0,
    expense: 0,
  }));
  const refundIds = holdRefundIncomeIds(transactions);
  for (const tx of transactions) {
    const year = Number(tx.date.slice(0, 4));
    const row = years[year - startYear];
    if (!row) continue;
    if (tx.type === "income") {
      if (isHoldRefundIncome(tx, refundIds)) continue;
      row.income = roundMoney(row.income + tx.amount);
    }
    if (tx.type === "expense") {
      row.expense = roundMoney(row.expense + expenseDisplayAmount(tx));
    }
  }
  return years;
}

export function monthlyTotalsForYear(transactions: Transaction[]) {
  const months = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    income: 0,
    expense: 0,
  }));
  // Match monthSummary: a hold refund is not earnings.
  const refundIds = holdRefundIncomeIds(transactions);
  for (const tx of transactions) {
    const month = Number(tx.date.slice(5, 7));
    if (!month || month < 1 || month > 12) continue;
    if (tx.type === "income" && !isHoldRefundIncome(tx, refundIds)) {
      months[month - 1].income = roundMoney(months[month - 1].income + tx.amount);
    }
    if (tx.type === "expense") {
      months[month - 1].expense = roundMoney(
        months[month - 1].expense + expenseDisplayAmount(tx),
      );
    }
  }
  return months;
}

export function dailyAverageExpense(
  transactions: Transaction[],
  daysInPeriod: number,
): number {
  if (daysInPeriod <= 0) return 0;
  let expense = 0;
  for (const tx of transactions) {
    if (tx.type === "expense") {
      expense += expenseDisplayAmount(tx);
    }
  }
  return expense / daysInPeriod;
}

export function compareSummaries(
  current: PeriodSummary,
  previous: PeriodSummary,
): SummaryComparison {
  const incomeDelta = roundMoney(current.income - previous.income);
  // Reimbursement-pending amounts are not personal spend. Compare the same
  // out-of-pocket measure on both periods, while leaving the cash expense
  // summary untouched until the reimbursement is actually received.
  const currentOutOfPocket = roundMoney(Math.max(0, current.selfPay - current.reimbursablePending));
  const previousOutOfPocket = roundMoney(Math.max(0, previous.selfPay - previous.reimbursablePending));
  const expenseDelta = roundMoney(currentOutOfPocket - previousOutOfPocket);
  return {
    incomeDelta,
    expenseDelta,
    incomePercent:
      previous.income === 0 ? 0 : (incomeDelta / previous.income) * 100,
    expensePercent:
      previousOutOfPocket === 0 ? 0 : (expenseDelta / previousOutOfPocket) * 100,
  };
}

export function dailyTrend(transactions: Transaction[]): DailyTrendPoint[] {
  const map = new Map<string, DailyTrendPoint>();
  const refundIds = holdRefundIncomeIds(transactions);
  for (const tx of transactions) {
    const point = map.get(tx.date) ?? {
      date: tx.date,
      income: 0,
      expense: 0,
    };
    if (tx.type === "income" && !isHoldRefundIncome(tx, refundIds)) {
      point.income = roundMoney(point.income + tx.amount);
    }
    if (tx.type === "expense") {
      point.expense = roundMoney(point.expense + expenseDisplayAmount(tx));
    }
    map.set(tx.date, point);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function transactionsToCsv(
  transactions: Transaction[],
  accounts: Account[],
  categories: Category[],
): string {
  const accountMap = Object.fromEntries(
    accounts.map((account) => [account.id, account.name]),
  );
  const categoryMap = Object.fromEntries(
    categories.map((category) => [category.id, category.name]),
  );
  const header = [
    "date",
    "type",
    "amount",
    "display_amount",
    "category",
    "account",
    "note",
    "hold_status",
    "reimbursable_amount",
    "reimbursement_status",
    "tag",
    "borrowed_from",
    "borrowed_amount",
    "borrowed_settled",
    "discount_amount",
    "discount_source",
    "fee_amount",
  ];
  const lines = transactions.map((tx) =>
    [
      csvCell(tx.date),
      csvCell(tx.type),
      csvCell(tx.amount),
      csvCell(
        tx.type === "expense" ? expenseDisplayAmount(tx) : tx.amount,
      ),
      csvCell(tx.category_id ? (categoryMap[tx.category_id] ?? "") : ""),
      csvCell(accountMap[tx.account_id] ?? ""),
      csvCell(tx.note),
      csvCell(tx.hold_status),
      csvCell(tx.reimbursable_amount),
      csvCell(tx.reimbursement_status),
      csvCell(tx.tag),
      csvCell(tx.borrowed_from),
      csvCell(tx.borrowed_amount),
      csvCell(tx.borrowed_settled != null ? String(tx.borrowed_settled) : ""),
      csvCell(tx.discount_amount),
      csvCell(tx.discount_source),
      csvCell(tx.fee_amount),
    ].join(","),
  );
  return [header.map(csvCell).join(","), ...lines].join("\n");
}
