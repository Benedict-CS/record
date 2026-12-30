import assert from "node:assert/strict";
import { bookRowsWhere, listCreditCardTransactions, listTransactionsBetween } from "./crud";
import { db } from "./schema";
import { resetTestDb } from "./test-memory-db";
import type { Account, Transaction } from "../types";

/** Reads of several years go year by year: no row may be lost, doubled or out of order. */
async function main() {
  await resetTestDb();
  const dates = [
    "2019-12-31", "2020-01-01", "2020-12-31", "2021-01-01", "2023-06-15",
    "2025-12-31", "2026-01-01", "2026-12-31", "2027-01-01", "2031-03-04",
  ];
  const rows = dates.flatMap((date, day) =>
    ["b", "a", "c"].map((letter, i) => ({
      id: `${letter}${day}`,
      book_id: i === 2 && day % 3 === 0 ? "other" : "book",
      date,
      type: day % 4 === 0 ? "transfer" : "expense",
      account_id: day % 2 ? "card1" : "bank",
      transfer_account_id: day % 4 === 0 ? "card2" : null,
      amount: day + 1,
      deleted_at: i === 1 && day % 4 === 1 ? "2026-01-01T00:00:00.000Z" : null,
    })),
  ) as unknown as Transaction[];
  await db.transactions.bulkAdd(rows);
  await db.accounts.bulkAdd(
    ["card1", "card2"].map((id) => ({ id, book_id: "book", type: "credit", name: id, sort_order: 0 })) as unknown as Account[],
  );

  const live = rows
    .filter((row) => row.book_id === "book" && !row.deleted_at)
    .sort((a, b) => (`${a.date}${a.id}` < `${b.date}${b.id}` ? -1 : 1));
  const ids = (list: Transaction[]) => list.map((row) => row.id);

  assert.deepEqual(ids(await bookRowsWhere("book", (row) => !row.deleted_at)), ids(live));
  const ranges = [
    ["0000-01-01", "9999-12-32"], ["2020-01-01", "2027-01-01"], ["2026-01-01", "2027-01-01"],
    ["2025-12-31", "2026-01-02"], ["2026-12-01", "2027-01-01"], ["2028-01-01", "2032-01-01"],
  ];
  for (const [start, end] of ranges) {
    assert.deepEqual(
      ids(await listTransactionsBetween("book", start, end)),
      ids(live.filter((row) => row.date >= start && row.date < end)).reverse(),
      `${start} to ${end}`,
    );
  }
  assert.deepEqual(
    ids(await listCreditCardTransactions("book")),
    ids(live.filter((row) => row.account_id === "card1" || row.type === "transfer")),
  );
  console.log("book-reads tests passed");
  process.exit(0);
}

void main();
