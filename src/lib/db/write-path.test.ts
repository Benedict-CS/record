import assert from "node:assert/strict";
import {
  createHolding,
  createTransaction,
  listCreditCardTransactions,
  markReimbursementReceived,
  restoreDeletedPair,
  restoreDeletedPairs,
  restoreHolding,
  setCreditCardPendingDebt,
  softDeleteHolding,
  softDeleteTransaction,
  softDeleteTransactions,
  updateTransaction,
} from "./crud";
import {
  createRecurringRule,
  postDueRecurring,
  softDeleteRecurringRule,
  updateRecurringRule,
} from "./recurring-post";
import { saveWithReceipt } from "./receipts";
import { db } from "./schema";
import {
  createStockHolding,
  createStockTrade,
  softDeleteStockTrade,
} from "./stock-trades";
import { resetTestDb } from "./test-memory-db";
import { creditCardDebtSummary } from "../credit-card";
import type { Account, Book } from "../types";

const BOOK = "book";
const BANK = "acc-bank";
const meta = {
  user_id: null,
  updated_at: "2026-01-01T00:00:00.000Z",
  deleted_at: null,
  client_id: "test",
  sync_status: "synced" as const,
};

async function setup(bankAmount: number) {
  await resetTestDb();
  await db.books.add({ ...meta, id: BOOK, name: "台灣帳本", currency: "TWD", sort_order: 0 } as Book);
  await db.accounts.add({
    ...meta, id: BANK, book_id: BOOK, name: "銀行帳戶", type: "bank",
    currency: "TWD", sort_order: 0, opening_balance: 0,
  } as Account);
  return createHolding(BOOK, { name: "國泰", kind: "savings", amount: bankAmount });
}

const amountOf = async (id: string) => (await db.holdings.get(id))?.amount;
const isLive = async (id: string) => {
  const row = await db.transactions.get(id);
  return Boolean(row && !row.deleted_at);
};

const rule = (over: Partial<Parameters<typeof createRecurringRule>[1]>) => ({
  name: "房租", kind: "expense" as const, amount: 1000, dayOfMonth: 5,
  startMonth: "2026-01", endMonth: "2026-06", reimbursableAmount: null,
  heldAmount: null, heldName: null, accountId: BANK, categoryId: null,
  holdingId: null, targetHoldingId: null, ...over,
});

async function contribute(bankId: string, targetId: string, months: number) {
  const created = await createRecurringRule(BOOK, rule({
    name: "0050", kind: "invest", amount: 5000, holdingId: bankId, targetHoldingId: targetId,
  }));
  await postDueRecurring(BOOK, `2026-0${months}-10`);
  const rows = await db.transactions.where("type").equals("invest").toArray();
  assert.equal(rows.length, months);
  return { created, rows: rows.sort((a, b) => a.date.localeCompare(b.date)) };
}

const cases: Record<string, () => Promise<void>> = {
  "an edit is never stamped earlier than the row it changes": async () => {
    const bank = await setup(1000);
    const tx = await createTransaction(BOOK, {
      type: "expense", amount: 100, date: "2026-02-01", account_id: BANK, holding_id: bank.id,
    });
    // Saved last by a device whose clock is an hour ahead of this one.
    const ahead = new Date(Date.now() + 3600_000).toISOString();
    await db.transactions.update(tx.id, { updated_at: ahead, sync_status: "synced" });
    await updateTransaction(tx.id, { note: "新的備註" });
    const row = await db.transactions.get(tx.id);
    assert.equal(row?.note, "新的備註");
    assert.ok(Date.parse(row!.updated_at) > Date.parse(ahead), `${row!.updated_at} > ${ahead}`);
    // A copy taken from the cloud keeps the cloud's stamp.
    await db.transactions.update(tx.id, { updated_at: meta.updated_at, sync_status: "synced" });
    assert.equal((await db.transactions.get(tx.id))?.updated_at, meta.updated_at);
  },

  "a 定期定額 rule can be edited after its fund fell below one contribution": async () => {
    const bank = await setup(10000);
    const fund = await createHolding(BOOK, { name: "基金", kind: "fund", amount: 0 });
    const { created } = await contribute(bank.id, fund.id, 1);
    await db.holdings.update(fund.id, { amount: 4900 });
    const draft = rule({
      name: "改名", kind: "invest", amount: 5000, holdingId: bank.id, targetHoldingId: fund.id,
    });
    await updateRecurringRule(created.id, draft);
    assert.deepEqual([await amountOf(bank.id), await amountOf(fund.id)], [5000, 4900]);
    await updateRecurringRule(created.id, { ...draft, amount: 3000 });
    assert.deepEqual([await amountOf(bank.id), await amountOf(fund.id)], [7000, 2900]);
    await assert.rejects(updateRecurringRule(created.id, { ...draft, amount: 10001 }), /國泰.*餘額不足/);
    assert.deepEqual([await amountOf(bank.id), await amountOf(fund.id)], [7000, 2900]);
    const other = await createHolding(BOOK, { name: "新基金", kind: "fund", amount: 0 });
    await updateRecurringRule(created.id, { ...draft, amount: 3000, targetHoldingId: other.id });
    assert.deepEqual(
      [await amountOf(bank.id), await amountOf(fund.id), await amountOf(other.id)], [7000, 0, 3000],
    );
  },

  "a refused row in a batch delete does not lose the undo of the others": async () => {
    const bank = await setup(20000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const { rows } = await contribute(bank.id, stock.id, 1);
    await createStockTrade(BOOK, {
      holding_id: stock.id, action: "buy", trade_date: "2026-01-05", shares: 50, price: 100,
      source_tx_id: rows[0].id,
    });
    const spend = (amount: number) => createTransaction(BOOK, {
      type: "expense", amount, date: "2026-02-01", account_id: BANK, holding_id: bank.id,
    });
    const first = await spend(300);
    const last = await spend(200);
    assert.equal(await amountOf(bank.id), 14500);

    const result = await softDeleteTransactions([first.id, rows[0].id, last.id]);
    assert.deepEqual(result.failures.map((row) => row.id), [rows[0].id]);
    assert.match(result.failures[0].message, /已補記成交股數/);
    assert.deepEqual([await isLive(first.id), await isLive(rows[0].id), await isLive(last.id)], [false, true, false]);
    assert.equal(await amountOf(bank.id), 15000);

    await restoreDeletedPairs(result.deleted);
    assert.deepEqual([await isLive(first.id), await isLive(last.id)], [true, true]);
    assert.equal(await amountOf(bank.id), 14500);

    // One row that cannot come back must not keep the others deleted.
    const again = await softDeleteTransactions([first.id, last.id]);
    await db.holdings.update(bank.id, { amount: 250 });
    await assert.rejects(restoreDeletedPairs([again.deleted[1], again.deleted[0]]), /餘額不足/);
    assert.deepEqual([await isLive(first.id), await isLive(last.id)], [false, true]);
  },

  "correcting only this statement leaves 下期累積 to the card's own entries": async () => {
    await setup(0);
    const card = "acc-card";
    await db.accounts.add({
      ...meta, id: card, book_id: BOOK, name: "信用卡", type: "credit",
      currency: "TWD", sort_order: 1, opening_balance: 0,
    } as Account);
    const buy = (amount: number, date: string) =>
      createTransaction(BOOK, { type: "expense", amount, date, account_id: card });
    const shown = async () => {
      const rows = await listCreditCardTransactions(BOOK);
      const { accounts } = creditCardDebtSummary([(await db.accounts.get(card))!], rows, "2026-12-29");
      return [accounts[0].unpaidDebt, accounts[0].nextCycleAccrued];
    };
    await buy(2000, "2026-12-01");
    await buy(800, "2026-12-20");
    const twice = await buy(200, "2026-12-21");
    await setCreditCardPendingDebt(BOOK, card, 1900, "2026-12-29");
    assert.deepEqual(await shown(), [1900, 1000]);
    await softDeleteTransaction(twice.id);
    assert.deepEqual(await shown(), [1900, 800]);
    // What is reported back is what the page shows, also when less was typed than is recorded.
    for (const typed of [500, 950]) {
      const saved = await setCreditCardPendingDebt(BOOK, card, 1900, "2026-12-29", typed);
      assert.deepEqual([saved.unpaidDebt, saved.nextCycleAccrued], [1900, Math.max(typed, 800)]);
      assert.deepEqual(await shown(), [1900, Math.max(typed, 800)]);
    }
  },

  "a balance that is too low is shown in the ledger's currency": async () => {
    const twd = await setup(100);
    await db.books.add({ ...meta, id: "my", name: "馬來西亞", currency: "MYR", sort_order: 1 } as Book);
    await db.accounts.add({
      ...meta, id: "my-bank", book_id: "my", name: "銀行", type: "bank",
      currency: "MYR", sort_order: 0, opening_balance: 0,
    } as Account);
    const myr = await createHolding("my", { name: "Maybank", kind: "savings", amount: 12.35 });
    const spend = (book: string, account_id: string, holding_id: string) =>
      createTransaction(book, { type: "expense", amount: 200.5, date: "2026-02-01", account_id, holding_id });
    await assert.rejects(spend("my", "my-bank", myr.id), /「Maybank」餘額不足，目前 RM\s?12\.35$/);
    await assert.rejects(spend(BOOK, BANK, twd.id), /「國泰」餘額不足，目前 \$100$/);
  },

  "undo brings back an expense whose bank was deleted": async () => {
    const bank = await setup(1000);
    const tx = await createTransaction(BOOK, {
      type: "expense", amount: 300, date: "2026-02-01", account_id: BANK, holding_id: bank.id,
    });
    await softDeleteHolding(bank.id);
    await restoreDeletedPair(await softDeleteTransaction(tx.id));
    assert.equal(await isLive(tx.id), true);
    assert.equal(await amountOf(bank.id), 700);
  },

  "undo and edit work when a received reimbursement covers the expense": async () => {
    const bank = await setup(1000);
    const tx = await createTransaction(BOOK, {
      type: "expense", amount: 1000, date: "2026-02-01", account_id: BANK, holding_id: bank.id,
      reimbursable_amount: 1000,
    });
    await markReimbursementReceived(tx.id);
    await createTransaction(BOOK, {
      type: "expense", amount: 1000, date: "2026-02-02", account_id: BANK, holding_id: bank.id,
    });
    assert.equal(await amountOf(bank.id), 0);
    await restoreDeletedPair(await softDeleteTransaction(tx.id));
    assert.equal(await isLive(tx.id), true);
    assert.equal(await amountOf(bank.id), 0);
    await updateTransaction(tx.id, { amount: 500, reimbursable_amount: 500 });
    assert.equal(await amountOf(bank.id), 0);
    await updateTransaction(tx.id, { amount: 800, reimbursable_amount: 800 });
    assert.equal(await amountOf(bank.id), 0);
  },

  "deleting a contribution refunds the bank after the fund fell": async () => {
    const bank = await setup(10000);
    const fund = await createHolding(BOOK, { name: "基金", kind: "fund", amount: 0 });
    const { rows } = await contribute(bank.id, fund.id, 1);
    await db.holdings.update(fund.id, { amount: 4900 });
    const deleted = await softDeleteTransaction(rows[0].id);
    assert.equal(await amountOf(bank.id), 10000);
    assert.equal(await amountOf(fund.id), 0);
    await restoreDeletedPair(deleted);
    assert.equal(await amountOf(bank.id), 5000);
    assert.equal(await amountOf(fund.id), 5000);
  },

  "undo brings back a contribution whose fund was deleted": async () => {
    const bank = await setup(10000);
    const fund = await createHolding(BOOK, { name: "基金", kind: "fund", amount: 0 });
    const { rows } = await contribute(bank.id, fund.id, 1);
    await softDeleteHolding(fund.id);
    await restoreDeletedPair(await softDeleteTransaction(rows[0].id));
    assert.equal(await isLive(rows[0].id), true);
    assert.equal(await amountOf(bank.id), 5000);
  },

  "the first fill-in keeps the other contributions": async () => {
    const bank = await setup(20000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const { rows } = await contribute(bank.id, stock.id, 2);
    assert.equal(await amountOf(stock.id), 10000);
    const fill = await createStockTrade(BOOK, {
      holding_id: stock.id, action: "buy", trade_date: "2026-01-05", shares: 50, price: 100,
      source_tx_id: rows[0].id,
    });
    // 5,000 now in shares + 5,000 still waiting for its share count.
    assert.equal(await amountOf(stock.id), 10000);
    await softDeleteStockTrade(fill.id);
    assert.equal(await amountOf(stock.id), 10000);
    // A separate buy paid from the bank adds to them.
    await createStockTrade(BOOK, {
      holding_id: stock.id, bank_holding_id: bank.id, action: "buy", trade_date: "2026-02-06",
      shares: 10, price: 100,
    });
    assert.equal(await amountOf(stock.id), 11000);
    assert.equal(await amountOf(bank.id), 9000);
  },

  "a stock value typed by hand is still replaced by its first trade": async () => {
    const bank = await setup(20000);
    const stock = await createHolding(BOOK, { name: "0050", kind: "stock", amount: 5000 });
    await createStockTrade(BOOK, {
      holding_id: stock.id, bank_holding_id: bank.id, action: "buy", trade_date: "2026-02-06",
      shares: 10, price: 100,
    });
    assert.equal(await amountOf(stock.id), 1000);
  },

  "a contribution with recorded shares cannot be refunded underneath them": async () => {
    const bank = await setup(20000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const other = await createHolding(BOOK, { name: "基金", kind: "fund", amount: 0 });
    const { created, rows } = await contribute(bank.id, stock.id, 1);
    const fill = await createStockTrade(BOOK, {
      holding_id: stock.id, action: "buy", trade_date: "2026-01-05", shares: 50, price: 100,
      source_tx_id: rows[0].id,
    });
    const base = { name: "0050", amount: 5000, holdingId: bank.id };
    await assert.rejects(softDeleteTransaction(rows[0].id), /股票交易/);
    // Another amount, fund, bank or kind of rule is for the months to come.
    const post = await createHolding(BOOK, { name: "郵局", kind: "savings", amount: 9000 });
    for (const change of [
      { kind: "invest" as const, targetHoldingId: other.id },
      { kind: "expense" as const },
      { kind: "invest" as const, targetHoldingId: stock.id, holdingId: post.id },
      { kind: "invest" as const, targetHoldingId: stock.id, amount: 3000 },
      { kind: "invest" as const, targetHoldingId: stock.id, amount: 6000, dayOfMonth: 20 },
    ]) {
      await updateRecurringRule(created.id, rule({ ...base, ...change }));
      const row = (await db.transactions.get(rows[0].id))!;
      assert.deepEqual(
        [row.type, row.amount, row.date, row.holding_id, row.target_holding_id],
        ["invest", 5000, "2026-01-05", bank.id, stock.id],
      );
      assert.deepEqual(
        await Promise.all([bank, stock, other, post].map((row) => amountOf(row.id))), [15000, 5000, 0, 9000],
      );
    }
    // Renaming the rule leaves the money where it is.
    await updateRecurringRule(created.id, rule({ ...base, name: "台灣50", kind: "invest", targetHoldingId: stock.id }));
    assert.equal(await amountOf(bank.id), 15000);
    // Once the stock itself is deleted its trades are out of reach: allow it.
    await softDeleteHolding(stock.id);
    await restoreDeletedPair(await softDeleteTransaction(rows[0].id));
    assert.equal(await amountOf(bank.id), 15000);
    await restoreHolding(stock.id);
    await softDeleteStockTrade(fill.id);
    await softDeleteTransaction(rows[0].id);
    assert.equal(await amountOf(bank.id), 20000);
    assert.equal(await amountOf(stock.id), 0);
  },

  "a sell dated before its buy is refused": async () => {
    const bank = await setup(20000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const trade = { holding_id: stock.id, bank_holding_id: bank.id, shares: 10, price: 100 };
    await createStockTrade(BOOK, { ...trade, action: "buy", trade_date: "2026-03-10" });
    await assert.rejects(createStockTrade(BOOK, { ...trade, action: "sell", trade_date: "2026-03-09" }), /持股/);
    assert.equal(await amountOf(bank.id), 19000);
    await createStockTrade(BOOK, { ...trade, action: "sell", trade_date: "2026-03-10" });
    const after = await db.holdings.get(stock.id);
    assert.equal(after?.shares, 0);
    assert.equal(after?.realized_pnl, 0);
    assert.equal(await amountOf(bank.id), 20000);
  },

  "two sells saved at once leave no phantom value": async () => {
    const bank = await setup(20000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const trade = { holding_id: stock.id, bank_holding_id: bank.id, trade_date: "2026-03-10", price: 100 };
    await createStockTrade(BOOK, { ...trade, action: "buy", shares: 10 });
    await Promise.all([
      createStockTrade(BOOK, { ...trade, action: "sell", shares: 5 }),
      createStockTrade(BOOK, { ...trade, action: "sell", shares: 5 }),
    ]);
    assert.equal(await amountOf(stock.id), 0);
  },

  "deleting a settled sell never creates money": async () => {
    const bank = await setup(1000);
    const stock = await createStockHolding(BOOK, { name: "元大台灣50", ticker: "0050" });
    const trade = { holding_id: stock.id, bank_holding_id: bank.id, trade_date: "2026-03-10", shares: 10, price: 100 };
    await createStockTrade(BOOK, { ...trade, action: "buy" });
    const sell = await createStockTrade(BOOK, { ...trade, action: "sell" });
    await createTransaction(BOOK, {
      type: "expense", amount: 900, date: "2026-03-11", account_id: BANK, holding_id: bank.id,
    });
    await assert.rejects(softDeleteStockTrade(sell.id), /餘額不足/);
    assert.equal(await amountOf(bank.id), 100);
    assert.equal((await db.holdings.get(stock.id))?.shares, 0);
  },

  "editing a monthly rule keeps the months that were corrected by hand": async () => {
    const bank = await setup(100000);
    const other = await createHolding(BOOK, { name: "郵局", kind: "savings", amount: 5000 });
    const draft = rule({
      amount: 1000, holdingId: bank.id, reimbursableAmount: 400, heldAmount: 200, heldName: "電費",
      categoryId: "home",
    });
    const created = await createRecurringRule(BOOK, draft);
    await postDueRecurring(BOOK, "2026-04-10");
    const row = async (month: string, type = "expense") =>
      (await db.transactions.toArray()).find(
        (tx) => !tx.deleted_at && tx.type === type && tx.date.startsWith(`2026-${month}`),
      )!;
    assert.equal(await amountOf(bank.id), 100000 - 4 * 800);
    // February: another amount, note, day and category. March: paid from another bank.
    await updateTransaction((await row("02")).id, {
      amount: 950, note: "房租含水費", date: "2026-02-07", category_id: "water",
    });
    await updateTransaction((await row("03")).id, { holding_id: other.id });
    // April: kept as a deposit instead of an expense.
    await updateTransaction((await row("04")).id, { type: "hold", holding_id: null });
    assert.deepEqual([await amountOf(bank.id), await amountOf(other.id)], [100000 - 800 - 950, 4200]);

    // A new name alone moves no money.
    await updateRecurringRule(created.id, { ...draft, name: "租金", categoryId: "rent" });
    assert.deepEqual([await amountOf(bank.id), await amountOf(other.id)], [100000 - 800 - 950, 4200]);
    const february = await row("02");
    assert.deepEqual(
      [february.amount, february.note, february.date, february.category_id, february.reimbursable_amount],
      [950, "房租含水費", "2026-02-07", "water", 400],
    );
    const january = await row("01");
    assert.deepEqual([january.amount, january.note, january.category_id], [800, "租金", "rent"]);

    // A new amount reaches the untouched months; March still leaves the other bank.
    await updateRecurringRule(created.id, {
      ...draft, name: "租金", categoryId: "rent", amount: 1300, dayOfMonth: 6, reimbursableAmount: 500,
    });
    assert.deepEqual([await amountOf(bank.id), await amountOf(other.id)], [100000 - 1100 - 950, 3900]);
    assert.deepEqual([(await row("01")).amount, (await row("01")).date], [1100, "2026-01-06"]);
    assert.deepEqual([(await row("02")).amount, (await row("02")).reimbursable_amount], [950, 500]);
    assert.equal((await row("03")).holding_id, other.id);
    assert.equal((await db.transactions.toArray()).filter((tx) => tx.type === "expense").length, 3);

    // Another kind of rule replaces the entry as a whole.
    await updateRecurringRule(created.id, {
      ...draft, name: "租金", kind: "income", categoryId: "pay", amount: 1300, heldAmount: null,
      heldName: null, reimbursableAmount: null,
    });
    const income = await row("02", "income");
    assert.deepEqual([income.amount, income.category_id], [1300, "pay"]);
  },

  "months paid from a bank deleted since stay as they are when the rule gets a new bank": async () => {
    const bank = await setup(100000);
    const next = await createHolding(BOOK, { name: "郵局", kind: "savings", amount: 5000 });
    const fund = await createHolding(BOOK, { name: "基金", kind: "fund", amount: 0 });
    const cash = rule({ amount: 1000, holdingId: bank.id });
    const invest = rule({
      name: "0050", kind: "invest", amount: 300, holdingId: bank.id, targetHoldingId: fund.id,
    });
    const rent = await createRecurringRule(BOOK, cash);
    const buys = await createRecurringRule(BOOK, invest);
    await postDueRecurring(BOOK, "2026-03-10");
    await softDeleteHolding(bank.id);
    await postDueRecurring(BOOK, "2026-04-10");
    assert.match((await db.recurring_rules.get(rent.id))!.last_error!, /請編輯改選存款/);

    // What the message asks for. January to March were paid by the old bank.
    await updateRecurringRule(rent.id, { ...cash, holdingId: next.id, amount: 1100, name: "租金" });
    await updateRecurringRule(buys.id, { ...invest, holdingId: next.id, name: "定期" });
    assert.deepEqual([await amountOf(next.id), await amountOf(fund.id)], [5000, 900]);
    await postDueRecurring(BOOK, "2026-04-10");
    assert.deepEqual([await amountOf(next.id), await amountOf(fund.id)], [5000 - 1100 - 300, 1200]);
    const rows = (await db.transactions.toArray()).sort((a, b) => a.date.localeCompare(b.date));
    assert.deepEqual(
      rows.filter((row) => row.type === "expense").map((row) => [row.amount, row.note, row.holding_id]),
      [...Array(3).fill([1000, "租金", bank.id]), [1100, "租金", next.id]],
    );
    assert.deepEqual(
      rows.filter((row) => row.type === "invest").map((row) => [row.note, row.holding_id]),
      [...Array(3).fill(["定期", bank.id]), ["定期", next.id]],
    );
  },

  "a refused save leaves the photo of the entry alone": async () => {
    const bank = await setup(100);
    const spend = (amount: number) => ({
      type: "expense" as const, amount, date: "2026-02-01", account_id: BANK, holding_id: bank.id,
    });
    const photo = (dataUrl: string) => ({ mime: "image/jpeg", dataUrl });
    const stored = async (id: string) => (await db.receipts.get(id))?.data_url;
    await saveWithReceipt("one", photo("old"), () => createTransaction(BOOK, { ...spend(40), id: "one" }));
    assert.deepEqual([await stored("one"), await amountOf(bank.id)], ["old", 60]);
    for (const change of [photo("new"), "remove"] as const) {
      await assert.rejects(
        saveWithReceipt("one", change, () => updateTransaction("one", spend(500))), /餘額不足/,
      );
      assert.equal(await stored("one"), "old");
    }
    await assert.rejects(
      saveWithReceipt("two", photo("x"), () => createTransaction(BOOK, { ...spend(500), id: "two" })), /餘額不足/,
    );
    assert.equal(await stored("two"), undefined);
    await saveWithReceipt("one", photo("new"), () => updateTransaction("one", spend(50)));
    assert.deepEqual([await stored("one"), await amountOf(bank.id)], ["new", 50]);
    await saveWithReceipt("one", "remove", () => updateTransaction("one", spend(50)));
    assert.equal(await stored("one"), undefined);
  },

  "a rule without a start month is refused instead of dropping what it posted": async () => {
    const bank = await setup(10000);
    const draft = rule({ amount: 1000, holdingId: bank.id });
    const created = await createRecurringRule(BOOK, draft);
    await postDueRecurring(BOOK, "2026-03-10");
    for (const startMonth of ["", "2026/1", "2026-1"]) {
      await assert.rejects(updateRecurringRule(created.id, { ...draft, startMonth }), /請選擇開始月份/);
      await assert.rejects(createRecurringRule(BOOK, { ...draft, startMonth }), /請選擇開始月份/);
    }
    assert.equal(await amountOf(bank.id), 7000);
    assert.equal((await db.transactions.toArray()).filter((row) => !row.deleted_at).length, 3);
  },

  "months cut off by an end date come back when it is moved again": async () => {
    const bank = await setup(10000);
    const today = "2026-04-10";
    const draft = rule({ holdingId: bank.id, heldAmount: 200, heldName: "電費" });
    const created = await createRecurringRule(BOOK, draft);
    await postDueRecurring(BOOK, today);
    assert.equal(await amountOf(bank.id), 6800);
    const live = async () => (await db.transactions.toArray()).filter((row) => !row.deleted_at);
    // The user removes February on purpose; it must stay removed.
    const february = (await live()).filter((row) => row.date === "2026-02-05");
    for (const row of february) await softDeleteTransaction(row.id);

    await updateRecurringRule(created.id, { ...draft, endMonth: "2026-02" });
    assert.equal(await amountOf(bank.id), 9200);
    await updateRecurringRule(created.id, { ...draft, amount: 1200 });
    await postDueRecurring(BOOK, today);
    assert.deepEqual(
      (await live()).map((row) => `${row.date} ${row.type} ${row.amount}`).sort(),
      ["01", "03", "04"].flatMap((m) => [`2026-${m}-05 expense 1000`, `2026-${m}-05 hold 200`]),
    );
    assert.equal(await amountOf(bank.id), 7000);

    await updateRecurringRule(created.id, { ...draft, startMonth: "2026-04" });
    assert.equal((await live()).length, 2);
    await updateRecurringRule(created.id, draft);
    await postDueRecurring(BOOK, today);
    assert.equal((await live()).filter((row) => row.date === "2026-03-05").length, 2);
    await softDeleteRecurringRule(created.id);
  },
};

async function main() {
  let failed = 0;
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run();
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}\n  ${error instanceof Error ? error.message : error}`);
    }
  }
  if (failed) process.exit(1);
  console.log("write-path tests passed");
  process.exit(0);
}

void main();
