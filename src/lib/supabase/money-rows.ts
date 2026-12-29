import type { SupabaseClient } from "@supabase/supabase-js";
import { allRowsOf, rowsOf } from "@/lib/supabase/rows";
import type { Account, Book, Holding, StockTrade, Transaction } from "@/lib/types";

type Row = Record<string, unknown>;

/** Numeric columns may arrive as text; null and missing stay as they are. */
function withNumbers<T>(rows: Row[], columns: readonly string[]): T[] {
  return rows.map((row) => {
    const next = { ...row };
    for (const column of columns) {
      if (next[column] != null) next[column] = Number(next[column]);
    }
    return next as T;
  });
}

export interface MoneyRows {
  books: Book[];
  holdings: Holding[];
  trades: StockTrade[];
  /** Credit cards only. */
  accounts: Account[];
  /** Every row that touches a credit card; empty unless asked for. */
  cardTransactions: Transaction[];
  /** 定期定額 paid into a stock or fund; empty unless asked for. */
  contributions: Transaction[];
}

/**
 * Server only: one account's live savings, stocks and cards in the shape the
 * app's own calculations expect. Throws when any part cannot be read, so a
 * missing table never looks like a zero.
 */
export async function readMoneyRows(
  admin: SupabaseClient,
  userId: string,
  options: { cards: boolean; contributions?: boolean },
): Promise<MoneyRows> {
  const [books, holdings, trades, accounts, contributions] = await Promise.all([
    rowsOf<Row>(
      admin
        .from("books")
        .select("id, name, currency, stock_usd_twd_rate, deleted_at")
        .eq("user_id", userId)
        .is("deleted_at", null),
    ),
    rowsOf<Row>(admin.from("holdings").select("*").eq("user_id", userId).is("deleted_at", null)),
    allRowsOf<Row>((from, to) =>
      admin.from("stock_trades").select("*").eq("user_id", userId).is("deleted_at", null).order("id").range(from, to),
    ),
    rowsOf<Row>(admin.from("accounts").select("*").eq("user_id", userId).eq("type", "credit").is("deleted_at", null)),
    options.contributions
      ? allRowsOf<Row>((from, to) =>
          admin
            .from("transactions")
            .select("id, book_id, type, amount, target_holding_id, deleted_at")
            .eq("user_id", userId)
            .eq("type", "invest")
            .is("deleted_at", null)
            .order("id")
            .range(from, to),
        )
      : [],
  ]);
  let cardRows: Row[] = [];
  if (options.cards && accounts.length > 0) {
    const list = accounts.map((row) => row.id as string).join(",");
    // The unpaid bill is a running total, so it needs every card row, not the first 1000.
    cardRows = await allRowsOf<Row>((from, to) =>
      admin
        .from("transactions")
        .select("id, book_id, type, amount, account_id, transfer_account_id, date, deleted_at, borrowed_from, borrowed_settled")
        .eq("user_id", userId)
        .is("deleted_at", null)
        .or(`account_id.in.(${list}),transfer_account_id.in.(${list})`)
        .order("id")
        .range(from, to),
    );
  }
  return {
    books: withNumbers(books, ["stock_usd_twd_rate"]),
    holdings: withNumbers(holdings, [
      "amount", "shares", "cost_basis", "native_cost_basis", "market_price", "realized_pnl",
    ]),
    trades: withNumbers(trades, [
      "shares", "price", "fee", "tax", "total_amount", "native_amount", "native_fee", "native_tax", "fee_twd", "tax_twd",
    ]),
    accounts: withNumbers(accounts, ["opening_balance", "card_unbilled_amount"]),
    cardTransactions: withNumbers(cardRows, ["amount"]),
    contributions: withNumbers(contributions, ["amount"]),
  };
}
