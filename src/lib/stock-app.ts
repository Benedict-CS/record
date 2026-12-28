/**
 * What the stock app (股票練習本) gets from /api/stock-app: the stock trades and
 * what is needed to count them. No accounts, balances, spending, notes or book
 * names.
 */
import type { Book, Holding, StockTrade, Transaction } from "@/lib/types";

export interface StockAppRows {
  books: Pick<Book, "id" | "currency" | "deleted_at">[];
  holdings: Pick<
    Holding,
    "id" | "book_id" | "kind" | "market" | "ticker" | "name" | "amount" | "shares" | "cost_basis" | "deleted_at"
  >[];
  trades: Pick<
    StockTrade,
    | "id" | "holding_id" | "action" | "trade_date" | "updated_at" | "shares" | "price" | "fee" | "native_fee"
    | "total_amount" | "settlement_status" | "source_tx_id" | "deleted_at"
  >[];
  /** `invest` transactions; only those without a filled-in trade are sent. */
  contributions: Pick<Transaction, "id" | "type" | "target_holding_id" | "amount" | "deleted_at">[];
}

/** Same shape as the JSON backup, cut down to what the stock app reads. */
export function stockAppPayload({ books, holdings, trades, contributions }: StockAppRows) {
  const liveBooks = new Set(books.filter((row) => !row.deleted_at).map((row) => row.id));
  const stocks = holdings.filter(
    (row) => row.kind === "stock" && !row.deleted_at && liveBooks.has(row.book_id),
  );
  const stockBooks = books.filter((book) => stocks.some((row) => row.book_id === book.id));
  // Trades keep their own id, so the stock app can tell new from changed ones.
  // The other ids mean nothing there, so they stay here.
  const bookId = new Map(stockBooks.map((row, index) => [row.id, String(index)]));
  const shortId = new Map(stocks.map((row, index) => [row.id, String(index)]));
  const liveTrades = trades.filter((row) => !row.deleted_at && shortId.has(row.holding_id));
  const filled = new Set(liveTrades.map((row) => row.source_tx_id).filter(Boolean));
  return {
    app: "record",
    // The stock app counts in TWD, so it has to know a MYR book when it sees one.
    books: stockBooks.map((row) => ({ id: bookId.get(row.id), currency: row.currency })),
    holdings: stocks.map((row) => ({
      id: shortId.get(row.id),
      book_id: bookId.get(row.book_id),
      kind: row.kind,
      market: row.market ?? "TW",
      ticker: row.ticker ?? null,
      name: row.name,
      amount: row.amount,
      shares: row.shares ?? null,
      cost_basis: row.cost_basis ?? null,
    })),
    stock_trades: liveTrades.map((row) => ({
      id: row.id,
      holding_id: shortId.get(row.holding_id),
      action: row.action,
      trade_date: row.trade_date,
      // Orders trades of the same day, which decides the FIFO cost.
      updated_at: row.updated_at,
      shares: row.shares,
      price: row.price,
      fee: row.native_fee ?? row.fee,
      total_amount: row.total_amount,
      settlement_status: row.settlement_status,
    })),
    transactions: contributions
      .filter((row) =>
        row.type === "invest" &&
        !row.deleted_at &&
        !!row.target_holding_id &&
        shortId.has(row.target_holding_id) &&
        !filled.has(row.id))
      .map((row, index) => ({
        id: String(index),
        type: row.type,
        target_holding_id: shortId.get(row.target_holding_id ?? ""),
        amount: row.amount,
      })),
  };
}
