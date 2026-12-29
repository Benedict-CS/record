import type { SupabaseClient } from "@supabase/supabase-js";
import { backupsOf } from "@/lib/backup/status";
import { blobStore, type FileStore } from "@/lib/blob-store";
import { creditCardDebtSummary } from "@/lib/credit-card";
import { monthEndDue, parseMonthAssets, type BookAssets, type MonthAssets } from "@/lib/assets/history";
import { assetParts } from "@/lib/assets/parts";
import { normaliseUsSymbols } from "@/lib/quotes/finnhub";
import { fetchTwCloses, fetchUsQuotes } from "@/lib/quotes/latest";
import { normaliseTwCodes } from "@/lib/quotes/twse";
import { fetchUsdTwdRate } from "@/lib/quotes/usd-twd";
import { createAdminClient } from "@/lib/supabase/admin";
import { readMoneyRows, type MoneyRows } from "@/lib/supabase/money-rows";
import { allRowsOf } from "@/lib/supabase/rows";
import type { Book, Holding } from "@/lib/types";

/**
 * Month-end totals: one small private file per account and month, written by
 * the existing evening job and never changed. Balances are only stored as they
 * are now, so a month that is not kept cannot be worked out later.
 */
const FOLDER = "assets/";
const folderOf = (userId: string) => `${FOLDER}${userId}/`;
const pathOf = (userId: string, month: string) => `${folderOf(userId)}${month}.json`;

interface Prices {
  /** Latest price by ticker; what could not be fetched is simply missing. */
  quotes: ReadonlyMap<string, { close: number }>;
  usdTwd: number | null;
}

/** Test seam: the real run uses the service-role client, Vercel Blob and the exchanges. */
export interface MonthEndDeps {
  admin: SupabaseClient;
  store: Pick<FileStore, "list" | "create">;
  prices: (holdings: readonly Holding[]) => Promise<Prices>;
}

export interface MonthEndResult {
  /** The month being kept, null on every other day. */
  month: string | null;
  saved: number;
  /** Accounts that already had this month. */
  kept: number;
  failed: number;
  reason?: string;
}

async function latestPrices(holdings: readonly Holding[]): Promise<Prices> {
  const tickers = (us: boolean) =>
    holdings
      .filter((row) => row.kind === "stock" && row.ticker && (row.market === "US") === us)
      .map((row) => row.ticker)
      .join(",");
  const symbols = normaliseUsSymbols(tickers(true), 30);
  const key = process.env.FINNHUB_API_KEY;
  const [tw, us, rate] = await Promise.all([
    fetchTwCloses(normaliseTwCodes(tickers(false), 200)),
    key ? fetchUsQuotes(symbols, key) : [],
    symbols.length > 0 ? fetchUsdTwdRate() : null,
  ]);
  return {
    quotes: new Map([...tw, ...us].map((quote) => [quote.code.toUpperCase(), quote])),
    usdTwd: rate?.rate ?? null,
  };
}

function bookAssets(book: Book, rows: MoneyRows, prices: Prices, today: string): BookAssets {
  const inBook = <T extends { book_id: string }>(list: readonly T[]) =>
    list.filter((row) => row.book_id === book.id);
  const storedRate = book.stock_usd_twd_rate ?? 0;
  const { cash, stock, pending, card } = assetParts({
    holdings: inBook(rows.holdings),
    trades: inBook(rows.trades),
    contributions: inBook(rows.contributions),
    quotes: prices.quotes,
    storedRate,
    rate: prices.usdTwd ?? storedRate,
    cardDebt: creditCardDebtSummary(inBook(rows.accounts), inBook(rows.cardTransactions), today).totalDebt,
  });
  return { id: book.id, currency: book.currency, cash, stock, pending, card };
}

/**
 * Keeps this month's totals for every account that does not have them yet.
 * Does nothing except on the days monthEndDue() names. One account that cannot
 * be read is left for the next run instead of being saved wrong.
 */
export async function recordMonthEnd(now = new Date(), injected?: MonthEndDeps): Promise<MonthEndResult> {
  const due = monthEndDue(now);
  const result: MonthEndResult = { month: due?.month ?? null, saved: 0, kept: 0, failed: 0 };
  if (!due) return result;
  try {
    const admin = injected?.admin ?? createAdminClient();
    if (!admin) return { ...result, reason: "no-admin" };
    const store = injected?.store ?? (await blobStore());
    const [paths, books] = await Promise.all([
      store.list(FOLDER),
      allRowsOf<{ user_id: string }>((from, to) =>
        admin.from("books").select("id, user_id").is("deleted_at", null).order("id").range(from, to),
      ),
    ]);
    const done = new Set(paths);
    const users = [...new Set(books.map((row) => row.user_id))];
    const missing = users.filter((user) => !done.has(pathOf(user, due.month)));
    result.kept = users.length - missing.length;

    const read: { user: string; rows: MoneyRows }[] = [];
    for (const user of missing) {
      try {
        read.push({ user, rows: await readMoneyRows(admin, user, { cards: true, contributions: true }) });
      } catch (error) {
        console.warn("[month-end] read failed", (error as Error).message);
        result.failed += 1;
      }
    }
    if (read.length === 0) return result;
    // Asked once for everyone. A source that is down leaves the stored price in use.
    const prices = await (injected?.prices ?? latestPrices)(read.flatMap((item) => item.rows.holdings));
    for (const { user, rows } of read) {
      try {
        const record: MonthAssets = {
          month: due.month,
          on: due.on,
          books: rows.books.map((book) => bookAssets(book, rows, prices, due.on)),
        };
        if (!parseMonthAssets(record)) throw new Error("not a number");
        await store.create(pathOf(user, due.month), JSON.stringify(record));
        result.saved += 1;
      } catch (error) {
        console.warn("[month-end] save failed", (error as Error).message);
        result.failed += 1;
      }
    }
    return result;
  } catch (error) {
    return { ...result, reason: (error as Error).message };
  }
}

/** One account's kept months later than `after` (YYYY-MM, or "" for all), oldest first. */
export async function readAssetMonths(
  userId: string,
  after: string,
  injected?: Pick<FileStore, "list" | "get">,
): Promise<MonthAssets[]> {
  const store = injected ?? (await blobStore());
  const folder = folderOf(userId);
  const months = (await store.list(folder))
    .map((path) => path.slice(folder.length).replace(/\.json$/, ""))
    .filter((month) => month > after)
    .sort();
  const files = await Promise.all(months.map((month) => store.get(pathOf(userId, month))));
  return files.flatMap((file) => {
    try {
      const month = parseMonthAssets(JSON.parse(file ?? "null"));
      return month ? [month] : [];
    } catch {
      return [];
    }
  });
}

/** Everything kept outside Supabase for one account: month-end totals and weekly backups. */
export async function removeAccountFiles(
  userId: string,
  injected?: Pick<FileStore, "list" | "remove">,
): Promise<number> {
  const store = injected ?? (await blobStore());
  const [totals, backups] = await Promise.all([store.list(folderOf(userId)), store.list("record/")]);
  const paths = [...totals, ...backupsOf(backups, userId).map((file) => file.path)];
  if (paths.length > 0) await store.remove(paths);
  return paths.length;
}
