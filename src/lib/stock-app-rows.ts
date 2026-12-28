import type { SupabaseClient } from "@supabase/supabase-js";
import type { StockAppRows } from "@/lib/stock-app";
import { allRowsOf, rowsOf } from "@/lib/supabase/rows";

const number = (value: unknown) => Number(value ?? 0);
const numberOrNull = (value: unknown) => (value == null ? null : Number(value));

/**
 * Server only: the stock rows of one account, and only the columns the stock
 * app needs. Throws when any table cannot be read, so half an answer never
 * looks like deleted trades over there.
 */
export async function readStockAppRows(admin: SupabaseClient, userId: string): Promise<StockAppRows> {
  const mine = (table: string, columns: string) =>
    admin.from(table).select(columns).eq("user_id", userId).is("deleted_at", null);
  const [books, holdings, trades, contributions] = await Promise.all([
    rowsOf<StockAppRows["books"][number]>(mine("books", "id, currency, deleted_at")),
    rowsOf<StockAppRows["holdings"][number]>(
      mine("holdings", "id, book_id, kind, market, ticker, name, amount, shares, cost_basis, deleted_at").eq("kind", "stock"),
    ),
    allRowsOf<StockAppRows["trades"][number]>((from, to) =>
      mine(
        "stock_trades",
        "id, holding_id, action, trade_date, updated_at, shares, price, fee, native_fee, total_amount, settlement_status, source_tx_id, deleted_at",
      ).order("id").range(from, to),
    ),
    allRowsOf<StockAppRows["contributions"][number]>((from, to) =>
      mine("transactions", "id, type, target_holding_id, amount, deleted_at").eq("type", "invest").order("id").range(from, to),
    ),
  ]);
  return {
    books,
    holdings: holdings.map((row) => ({
      ...row,
      amount: number(row.amount),
      shares: numberOrNull(row.shares),
      cost_basis: numberOrNull(row.cost_basis),
    })),
    trades: trades.map((row) => ({
      ...row,
      shares: number(row.shares),
      price: number(row.price),
      fee: number(row.fee),
      native_fee: row.native_fee == null ? undefined : Number(row.native_fee),
      total_amount: number(row.total_amount),
    })),
    contributions: contributions.map((row) => ({ ...row, amount: number(row.amount) })),
  };
}
