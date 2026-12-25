import { getOwnerId, sameOwner } from "@/lib/db/owner";
import { db } from "@/lib/db/schema";
import type { StockAppRows } from "@/lib/stock-app";

/** Every book of the visible ledger: the stock app replaces what it had. */
export async function readStockAppRows(): Promise<StockAppRows> {
  const ownerId = getOwnerId();
  const mine = (row: { user_id: string | null }) => sameOwner(row.user_id, ownerId);
  const [books, holdings, trades, contributions] = await Promise.all([
    db.books.toArray(),
    db.holdings.where("kind").equals("stock").toArray(),
    db.stock_trades.toArray(),
    db.transactions.where("type").equals("invest").toArray(),
  ]);
  return {
    books: books.filter(mine),
    holdings: holdings.filter(mine),
    trades: trades.filter(mine),
    contributions: contributions.filter(mine),
  };
}
