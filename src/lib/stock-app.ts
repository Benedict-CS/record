/**
 * 「帶到股票練習本」: hands the stock trades to the owner's stock app.
 *
 * The rows travel in the link itself, after the #. Browsers never send that
 * part to a server, so no backend (ours or theirs) sees them. Only stocks are
 * included: no accounts, balances, spending or notes.
 */
import type { Book, Holding, StockTrade, Transaction } from "@/lib/types";

export interface StockAppRows {
  books: Book[];
  holdings: Holding[];
  trades: StockTrade[];
  /** `invest` transactions; only those without a filled-in trade are sent. */
  contributions: Transaction[];
}

/** Same shape as the JSON backup, cut down to what the stock app reads. */
export function stockAppPayload({ books, holdings, trades, contributions }: StockAppRows) {
  const liveBooks = new Set(books.filter((row) => !row.deleted_at).map((row) => row.id));
  const stocks = holdings.filter(
    (row) => row.kind === "stock" && !row.deleted_at && liveBooks.has(row.book_id),
  );
  const stockBooks = books.filter((book) => stocks.some((row) => row.book_id === book.id));
  // Short ids keep the link short. Trades keep their own id, so sending them
  // again updates the rows over there instead of adding copies.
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

/**
 * Short fingerprint of the buys and sells, to notice when the stock app has
 * not been given the latest ones. Left out: dividends (it has its own), quotes
 * and `updated_at`, which change without a new trade. "" = nothing to send.
 */
export function stockAppMark(payload: ReturnType<typeof stockAppPayload>): string {
  const rows = payload.stock_trades
    .filter((row) => row.action === "buy" || row.action === "sell")
    .map((row) => JSON.stringify([
      row.id, row.action, row.trade_date, row.shares, row.price, row.fee, row.total_amount, row.settlement_status,
    ]))
    .sort();
  if (!rows.length) return "";
  let hash = 7;
  for (const char of rows.join()) hash = (hash * 131 + char.charCodeAt(0)) % 35184372088832;
  return `${rows.length}-${hash.toString(36)}`;
}

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null; // Safari before 16.4 cannot compress.
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `#rec-1…` = deflate-raw + base64url, `#rec-0…` = base64url only. */
export async function stockAppHref(
  base: string,
  payload: ReturnType<typeof stockAppPayload>,
): Promise<string> {
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const packed = await deflate(plain);
  return `${base.replace(/\/+$/, "")}/#rec-${packed ? 1 : 0}${base64Url(packed ?? plain)}`;
}
