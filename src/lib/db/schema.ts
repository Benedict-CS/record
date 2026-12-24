import Dexie, { type EntityTable } from "dexie";
import { laterEditStamp } from "@/lib/db/edit-stamp";
import type {
  Account,
  Book,
  Budget,
  Category,
  Holding,
  ReceiptBlob,
  RecurringRule,
  StockTrade,
  SyncState,
  Template,
  Transaction,
} from "@/lib/types";

/** Record app database. IndexedDB name stays `ledger_db` so existing installs keep data. */
export class RecordDB extends Dexie {
  books!: EntityTable<Book, "id">;
  accounts!: EntityTable<Account, "id">;
  categories!: EntityTable<Category, "id">;
  transactions!: EntityTable<Transaction, "id">;
  budgets!: EntityTable<Budget, "id">;
  templates!: EntityTable<Template, "id">;
  holdings!: EntityTable<Holding, "id">;
  recurring_rules!: EntityTable<RecurringRule, "id">;
  stock_trades!: EntityTable<StockTrade, "id">;
  receipts!: EntityTable<ReceiptBlob, "id">;
  sync_state!: EntityTable<SyncState, "id">;

  constructor() {
    super("ledger_db");
    this.version(1).stores({
      accounts: "id, user_id, updated_at, sync_status, deleted_at, sort_order",
      categories:
        "id, user_id, kind, updated_at, sync_status, deleted_at, sort_order",
      transactions:
        "id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type",
      sync_state: "id",
    });
    this.version(2)
      .stores({
        accounts: "id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, user_id, kind, updated_at, sync_status, deleted_at, sort_order",
        transactions:
          "id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type",
        budgets:
          "id, user_id, year, month, category_id, updated_at, sync_status, deleted_at",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const rows = await tx.table("categories").toArray();
        for (const row of rows) {
          if (!row.color) {
            await tx.table("categories").update(row.id, {
              color: "#0f7a5f",
            });
          }
        }
      });
    this.version(3)
      .stores({
        books: "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const stamp = new Date().toISOString();
        const booksTable = tx.table("books");
        const existingBooks = await booksTable.count();
        let twdId: string;

        if (existingBooks === 0) {
          twdId = crypto.randomUUID();
          const myrId = crypto.randomUUID();
          await booksTable.bulkAdd([
            {
              id: twdId,
              user_id: null,
              updated_at: stamp,
              deleted_at: null,
              client_id: "migration",
              sync_status: "pending",
              name: "台灣帳本",
              currency: "TWD",
              sort_order: 0,
            },
            {
              id: myrId,
              user_id: null,
              updated_at: stamp,
              deleted_at: null,
              client_id: "migration",
              sync_status: "pending",
              name: "馬來西亞帳本",
              currency: "MYR",
              sort_order: 1,
            },
          ]);
        } else {
          const twd = (await booksTable.toArray()).find(
            (row) => row.currency === "TWD" && !row.deleted_at,
          );
          twdId = twd?.id ?? (await booksTable.toArray())[0].id;
        }

        for (const tableName of ["accounts", "categories", "transactions", "budgets"] as const) {
          const table = tx.table(tableName);
          const rows = await table.toArray();
          for (const row of rows) {
            if (!row.book_id) {
              await table.update(row.id, { book_id: twdId });
            }
          }
        }
      });
    // Version 4 adds compound indexes (so month/day/category/budget queries no
    // longer scan whole tables), the `templates` table and Account.opening_balance.
    this.version(4)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        // Compound indexes only cover rows where every part is present, so any
        // row still missing book_id has to be adopted by the first book first.
        const books = await tx.table("books").toArray();
        const fallbackBook =
          books.find((row) => !row.deleted_at && row.currency === "TWD") ??
          books.find((row) => !row.deleted_at) ??
          books[0];

        if (fallbackBook) {
          for (const tableName of [
            "accounts",
            "categories",
            "transactions",
            "budgets",
          ] as const) {
            const table = tx.table(tableName);
            const rows = await table.toArray();
            for (const row of rows) {
              if (!row.book_id) {
                await table.update(row.id, { book_id: fallbackBook.id });
              }
            }
          }
        }

        const accounts = tx.table("accounts");
        const accountRows = await accounts.toArray();
        for (const row of accountRows) {
          if (typeof row.opening_balance !== "number") {
            await accounts.update(row.id, { opening_balance: 0 });
          }
        }
      });
    this.version(5).stores({
      books:
        "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
      accounts:
        "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
      categories:
        "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
      transactions:
        "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
      budgets:
        "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
      templates:
        "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
      holdings:
        "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
      sync_state: "id",
    });
    // v6: hold_status / release_transaction_id on transactions (no index change).
    this.version(6)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          const patch: Record<string, unknown> = {};
          if (row.hold_status === undefined) patch.hold_status = null;
          if (row.release_transaction_id === undefined) {
            patch.release_transaction_id = null;
          }
          if (Object.keys(patch).length > 0) {
            await table.update(row.id, patch);
          }
        }
      });
    // v7: reimbursable_amount / reimbursement_status on expenses.
    this.version(7)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          const patch: Record<string, unknown> = {};
          if (row.reimbursable_amount === undefined) {
            patch.reimbursable_amount = null;
          }
          if (row.reimbursement_status === undefined) {
            patch.reimbursement_status = null;
          }
          if (Object.keys(patch).length > 0) {
            await table.update(row.id, patch);
          }
        }
      });
    // v8: holding_id on bank expenses and income (which 存款 card moved).
    this.version(8)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          if (row.holding_id === undefined) {
            await table.update(row.id, { holding_id: null });
          }
        }
      });
    // v9: optional expense tag (請客). Not a second category.
    this.version(9)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          if (row.tag === undefined) {
            await table.update(row.id, { tag: null });
          }
        }
      });
    // v10: monthly bills and 定期定額. Invest rows also name the target holding.
    this.version(10)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          if (row.target_holding_id === undefined) {
            await table.update(row.id, { target_holding_id: null });
          }
        }
      });
    // v11: recurring rules can end, and an expense rule can be reimbursable.
    this.version(11)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("recurring_rules");
        const rows = await table.toArray();
        for (const row of rows) {
          const patch: Record<string, unknown> = {};
          if (row.end_month === undefined) patch.end_month = null;
          if (row.reimbursable_amount === undefined) patch.reimbursable_amount = null;
          if (Object.keys(patch).length > 0) {
            await table.update(row.id, patch);
          }
        }
      });
    // v12: part of a monthly expense can be 扣住 instead of spending.
    this.version(12)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("recurring_rules");
        const rows = await table.toArray();
        for (const row of rows) {
          if (row.held_amount === undefined) {
            await table.update(row.id, { held_amount: null });
          }
        }
      });
    // v13: a held portion of a monthly charge can have its own name.
    this.version(13)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("recurring_rules");
        const rows = await table.toArray();
        for (const row of rows) {
          if (row.held_name === undefined) {
            await table.update(row.id, { held_name: null });
          }
        }
      });
    this.version(14)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        receipts: "id, updated_at",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        const table = tx.table("transactions");
        const rows = await table.toArray();
        for (const row of rows) {
          const patch: Record<string, unknown> = {};
          if (row.receipt_path === undefined) patch.receipt_path = null;
          if (row.splits === undefined) patch.splits = null;
          if (Object.keys(patch).length > 0) {
            await table.update(row.id, patch);
          }
        }
      });
    this.version(15)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        stock_trades:
          "id, book_id, user_id, holding_id, trade_date, settlement_status, updated_at, sync_status, deleted_at, [book_id+trade_date]",
        receipts: "id, updated_at",
        sync_state: "id",
      });
    this.version(16)
      .stores({
        books:
          "id, user_id, currency, updated_at, sync_status, deleted_at, sort_order",
        accounts:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order",
        categories:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        transactions:
          "id, book_id, user_id, date, account_id, category_id, updated_at, sync_status, deleted_at, type, [book_id+date]",
        budgets:
          "id, book_id, user_id, year, month, category_id, updated_at, sync_status, deleted_at, [book_id+year+month]",
        templates:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        holdings:
          "id, book_id, user_id, kind, updated_at, sync_status, deleted_at, sort_order, [book_id+kind]",
        recurring_rules:
          "id, book_id, user_id, updated_at, sync_status, deleted_at, sort_order, [book_id+sort_order]",
        stock_trades:
          "id, book_id, user_id, holding_id, trade_date, settlement_status, updated_at, sync_status, deleted_at, [book_id+trade_date]",
        receipts: "id, updated_at",
        sync_state: "id",
      })
      .upgrade(async (tx) => {
        await tx.table("holdings").toCollection().modify((row: Record<string, unknown>) => {
          if (row.kind === "stock") {
            row.market ??= "TW";
            row.currency ??= "TWD";
            row.native_cost_basis ??= row.cost_basis ?? 0;
            row.buy_schedule_days ??= [];
            row.monthly_budget ??= 0;
          }
        });
        await tx.table("stock_trades").toCollection().modify((row: Record<string, unknown>) => {
          row.native_amount ??= row.action === "dividend" ? Number(row.total_amount) : Number(row.shares) * Number(row.price);
          row.native_fee ??= row.fee ?? 0;
          row.native_tax ??= row.tax ?? 0;
          row.fee_twd ??= row.fee ?? 0;
          row.tax_twd ??= row.tax ?? 0;
          row.funded_by_dividend ??= false;
        });
      });

    for (const name of [
      "books", "accounts", "categories", "transactions", "budgets",
      "templates", "holdings", "recurring_rules", "stock_trades",
    ]) {
      this.table(name).hook("updating", (changes, _id, row) => {
        const updated_at = laterEditStamp(changes, row);
        return updated_at ? { updated_at } : undefined;
      });
    }
  }
}

export const db = new RecordDB();
