import assert from "node:assert/strict";
import {
  createBook,
  createHolding,
  createTransaction,
  duplicateTransaction,
  listAccounts,
  listCategories,
  markBorrowedSettled,
  markReimbursementReceived,
  payCreditCardBill,
  recordHoldingInterest,
  releaseHold,
  restoreDeletedPair,
  restoreHolding,
  settleAllSplits,
  settleSplitShare,
  softDeleteAccount,
  softDeleteCategory,
  softDeleteHolding,
  softDeleteTransaction,
  undoBorrowedSettled,
  undoReimbursementReceived,
  unsettleAllSplits,
  updateHolding,
  updateTransaction,
} from "./crud";
import { createRecurringRule, postDueRecurring, softDeleteRecurringRule } from "./recurring-post";
import { db } from "./schema";
import {
  assignStockTradeBank,
  confirmUsStockTrade,
  createStockHolding,
  createStockTrade,
  settleDueStockTrades,
  settleStockTrade,
  softDeleteStockTrade,
  unsettleStockTrade,
  updateStockTradeFeeAndPrice,
  updateStockUsdTwdRate,
} from "./stock-trades";
import { resetTestDb } from "./test-memory-db";
import { assetParts, assetTotal } from "../assets/parts";
import { creditCardDebtSummary } from "../credit-card";
import { canCopyEntry, expenseDisplayAmount, HOLD_REFUND_NOTE_PREFIX } from "../reimbursement";
import type { Holding, StockTrade, Transaction } from "../types";

/**
 * Every kind of write in any order, on two ledgers. After each step the stored
 * balances are compared with a sum made here from the live rows alone.
 */
const RUNS = Number(process.env.RUNS ?? 150);
const STEPS = Number(process.env.STEPS ?? 30);
const FIRST = Number(process.env.SEED ?? 1);
const TODAY = "2026-12-30";

function random(seed: number) {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TABLES = ["books", "accounts", "categories", "transactions", "holdings", "stock_trades", "recurring_rules"] as const;
const NOISE = new Set(["updated_at", "client_id", "sync_status", "edited_at", "moved_from", "edits", "edit_stamp"]);
type Row = Record<string, unknown> & { id: string };

async function snapshot() {
  const out: Record<string, Row> = {};
  for (const table of TABLES) {
    for (const row of (await db[table].toArray()) as unknown as Row[]) {
      out[`${table}:${row.id}`] = Object.fromEntries(
        Object.entries(row).filter(([key]) => !NOISE.has(key)),
      ) as Row;
    }
  }
  return structuredClone(out);
}

const cents = (value: number) => Math.round(value * 100);

/** Cents each holding has received from live rows. */
function movements(transactions: Transaction[], trades: StockTrade[]) {
  const sum = new Map<string, number>();
  const add = (id: string | null | undefined, value: number) => {
    if (id) sum.set(id, (sum.get(id) ?? 0) + cents(value));
  };
  for (const tx of transactions) {
    if (tx.deleted_at) continue;
    if (tx.type === "expense" || tx.type === "transfer") add(tx.holding_id, -tx.amount);
    if (tx.type === "income") add(tx.holding_id, tx.amount);
    if (tx.type === "invest") {
      add(tx.holding_id, -tx.amount);
      add(tx.target_holding_id, tx.amount);
    }
    if (tx.type === "expense" && tx.reimbursement_status === "received") {
      add(tx.reimbursement_holding_id, tx.reimbursable_amount ?? 0);
    }
  }
  for (const trade of trades) {
    if (trade.deleted_at || trade.source_tx_id || trade.settlement_status !== "settled") continue;
    add(trade.bank_holding_id, trade.action === "buy" ? -trade.total_amount : trade.total_amount);
  }
  return sum;
}

function checkNumbers(rows: Record<string, Row>) {
  const twoDecimals = new Set(["amount", "total_amount", "fee", "tax", "fee_twd", "tax_twd", "cost_basis", "realized_pnl", "reimbursable_amount", "borrowed_amount", "discount_amount", "fee_amount", "opening_balance"]);
  for (const [key, row] of Object.entries(rows)) {
    for (const [field, value] of Object.entries(row)) {
      if (typeof value !== "number") continue;
      assert.ok(Number.isFinite(value), `${key} ${field} is ${value}`);
      assert.ok(!Object.is(value, -0), `${key} ${field} is negative zero`);
      if (twoDecimals.has(field)) {
        assert.ok(Math.abs(value * 100 - Math.round(value * 100)) < 1e-4, `${key} ${field} has too many decimals: ${value}`);
      }
    }
  }
}

async function run(seed: number, log: string[]) {
  const next = random(seed);
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const chance = (p: number) => next() < p;
  const money = (max: number) => (chance(0.3) ? int(1, max * 100) / 100 : int(1, max));
  const day = () => `2026-${String(int(10, 12)).padStart(2, "0")}-${String(int(1, 28)).padStart(2, "0")}`;

  await resetTestDb();
  const books = [
    await createBook({ name: "台灣", currency: "TWD" }),
    await createBook({ name: "馬來西亞", currency: "MYR" }),
  ];
  for (const book of books) {
    await createHolding(book.id, { name: "國泰", kind: "savings", amount: int(0, 9000) });
    await createHolding(book.id, { name: "台新", kind: "savings", amount: int(0, 3000) });
    await createHolding(book.id, { name: "定存", kind: "deposit", amount: 5000, annual_rate: 1.5 });
    await createHolding(book.id, { name: "基金", kind: "fund", amount: 0 });
    await createStockHolding(book.id, { name: "甲股", ticker: "1111", market: "TW" });
    await createStockHolding(book.id, { name: "乙股", ticker: "ABC", market: "US" });
  }

  const base = new Map<string, number>();
  const balances = async (rebase: boolean, touchedByHand = new Set<string>()) => {
    const holdings = await db.holdings.toArray();
    const sums = movements(await db.transactions.toArray(), await db.stock_trades.toArray());
    for (const holding of holdings) {
      if (holding.kind === "stock") continue;
      const start = cents(holding.amount) - (sums.get(holding.id) ?? 0);
      // A deleted holding is frozen, and one edited by hand gets a new start.
      if (rebase || !base.has(holding.id) || holding.deleted_at || touchedByHand.has(holding.id)) {
        base.set(holding.id, start);
      } else {
        assert.equal(start, base.get(holding.id), `${holding.name} differs from its rows by ${(start - base.get(holding.id)!) / 100}`);
      }
    }
  };
  await balances(true);

  for (let step = 0; step < STEPS; step += 1) {
    const book = pick(books);
    const accounts = await listAccounts(book.id);
    const holdings = (await db.holdings.where("book_id").equals(book.id).toArray()).filter((row) => !row.deleted_at);
    const banks = holdings.filter((row) => row.kind === "savings" || row.kind === "deposit");
    const savings = holdings.filter((row) => row.kind === "savings");
    const stocks = holdings.filter((row) => row.kind === "stock");
    const bankAccount = accounts.find((row) => row.type === "bank");
    const card = accounts.find((row) => row.type === "credit");
    const rows = (await db.transactions.where("book_id").equals(book.id).toArray()).filter((row) => !row.deleted_at);
    const trades = (await db.stock_trades.where("book_id").equals(book.id).toArray()).filter((row) => !row.deleted_at);
    const byHand = new Set<string>();
    if (accounts.length === 0) break;

    const entry = (type: "expense" | "income" | "hold") => {
      const amount = money(1500);
      const part = () => Math.max(0.01, Math.floor(amount * 50) / 100);
      const account = pick(accounts);
      const borrowed = type === "expense" && chance(0.2) && account.type !== "credit";
      return {
        type,
        amount,
        date: day(),
        note: chance(0.5) ? "午餐" : "",
        account_id: account.id,
        category_id: null,
        holding_id: account.type === "bank" && banks.length > 0 && chance(0.85) ? pick(banks).id : null,
        reimbursable_amount: type === "expense" && chance(0.25) ? (chance(0.5) ? amount : part()) : null,
        splits: type === "expense" && chance(0.15) ? [{ name: "小明", amount: part() / 2, settled: chance(0.3) }] : null,
        borrowed_from: borrowed ? "小華" : null,
        borrowed_amount: borrowed ? (chance(0.5) ? amount : part()) : null,
        borrowed_settled: borrowed ? chance(0.3) : null,
        discount_amount: type === "expense" && chance(0.2) ? money(50) : null,
        discount_source: "點數",
        fee_amount: type !== "income" && chance(0.2) ? 0.5 : null,
      };
    };

    const before = await snapshot();
    const ops: Array<[string, () => Promise<unknown>]> = [
      ["add", () => createTransaction(book.id, entry(pick(["expense", "expense", "income", "hold"] as const)))],
      ["add", () => createTransaction(book.id, entry(pick(["expense", "income"] as const)))],
      ["interest", async () => banks.length && recordHoldingInterest(pick(banks).id, pick(["month", "year"] as const))],
      ["hand", async () => {
        if (!banks.length) return;
        const bank = pick(banks);
        byHand.add(bank.id);
        await updateHolding(bank.id, { amount: money(9000) });
      }],
    ];
    if (bankAccount && card && banks.length) {
      ops.push(["pay card", () => payCreditCardBill(book.id, {
        creditAccountId: card.id, bankAccountId: bankAccount.id, holdingId: pick(banks).id, amount: money(1500), date: day(),
      })]);
    }
    if (rows.length > 0) {
      const tx = pick(rows);
      ops.push(["edit", async () => {
        if (tx.type === "invest" || tx.type === "transfer") return updateTransaction(tx.id, { note: "改" });
        if (tx.type === "hold" && tx.hold_status === "released") return;
        if (tx.note.startsWith(HOLD_REFUND_NOTE_PREFIX)) return updateTransaction(tx.id, { amount: money(900), date: day() });
        return updateTransaction(tx.id, entry(pick(["expense", "income", "hold"] as const)));
      }]);
      ops.push(["edit amount", async () => {
        if (tx.type === "invest" || (tx.type === "hold" && tx.hold_status === "released")) return;
        return updateTransaction(tx.id, { amount: Math.max(money(1500), tx.reimbursable_amount ?? 0) });
      }]);
      ops.push(["copy", async () => canCopyEntry(tx) && duplicateTransaction(tx.id, TODAY)]);
      for (let index = 0; index < 2; index += 1) {
        ops.push(["delete", async () => {
          // A purchase whose fund or stock is gone gives nothing back (invest-move.ts).
          if (tx.type === "invest" && tx.holding_id && !holdings.some((row) => row.id === tx.target_holding_id)) byHand.add(tx.holding_id);
          const result = await softDeleteTransaction(tx.id);
          if (chance(0.5)) return;
          log.push("undo delete");
          // An investment that cannot be taken back fully from the fund is
          // refunded in full (see write-path.test.ts), so undo is not exact.
          const target = tx.target_holding_id ? (before[`holdings:${tx.target_holding_id}`] as unknown as Holding) : null;
          const short = target ? target.amount < tx.amount : false;
          await restoreDeletedPair(result);
          if (!short) assert.deepEqual(await snapshot(), before, "undo differs from the state before");
          else if (target) byHand.add(target.id);
        }]);
      }
      const expenses = rows.filter((row) => row.type === "expense");
      if (expenses.length) {
        const spent = pick(expenses);
        ops.push(["received", () => markReimbursementReceived(spent.id)]);
        ops.push(["received back", () => undoReimbursementReceived(spent.id)]);
        ops.push(["settled", () => (spent.borrowed_from ? markBorrowedSettled(spent.id) : settleAllSplits(spent.id))]);
        ops.push(["share", () => settleSplitShare(spent.id, "小明")]);
        ops.push(["settled back", () => (spent.borrowed_from ? undoBorrowedSettled(spent.id) : unsettleAllSplits(spent.id))]);
      }
      const holds = rows.filter((row) => row.type === "hold");
      if (holds.length) ops.push(["release", () => releaseHold(pick(holds).id, day())]);
    }
    if (stocks.length && savings.length) {
      const stock = pick(stocks);
      const us = stock.market === "US";
      const fresh = (action: "buy" | "sell" | "dividend") => {
        const shares = us ? int(1, 300000) / 100000 : int(1, 20);
        const price = int(100, 9000) / 100;
        const total = Math.max(1, Math.round(shares * price * (us ? 31.5 : 1)));
        return {
          holding_id: stock.id, bank_holding_id: chance(0.9) ? pick(savings).id : null, action, trade_date: day(),
          settlement_date: pick(["2026-12-29", "2027-01-04"]),
          settlement_status: pick(["pending", "settled"] as const),
          shares, price, fee: 1, tax: action === "sell" ? 1 : 0, total_amount: total,
          native_amount: shares * price, fx_rate: us ? 31.5 : 1,
        };
      };
      for (let index = 0; index < 2; index += 1) ops.push(["buy", () => createStockTrade(book.id, fresh("buy"))]);
      ops.push(["sell", () => createStockTrade(book.id, fresh("sell"))]);
      ops.push(["dividend", () => createStockTrade(book.id, fresh("dividend"))]);
      ops.push(["rate", () => updateStockUsdTwdRate(book.id, int(3000, 3300) / 100)]);
      ops.push(["due", () => settleDueStockTrades(book.id, TODAY)]);
      const target = holdings.filter((row) => row.kind === "stock" || row.kind === "fund");
      ops.push(["monthly", async () => {
        const kind = pick(["expense", "income", "invest"] as const);
        const rule = await createRecurringRule(book.id, {
          name: "每月", kind, amount: money(800), dayOfMonth: int(1, 31), startMonth: pick(["2026-11", "2026-12"]), endMonth: null,
          reimbursableAmount: null, heldAmount: null, heldName: null,
          accountId: bankAccount?.id ?? accounts[0].id, categoryId: null, holdingId: pick(banks).id,
          targetHoldingId: kind === "invest" ? pick(target).id : null,
        });
        await postDueRecurring(book.id, TODAY, rule.id);
        await softDeleteRecurringRule(rule.id);
      }]);
      const invests = rows.filter((row) => row.type === "invest" && row.target_holding_id === stock.id);
      if (invests.length) {
        const source = pick(invests);
        ops.push(["fill in", () => createStockTrade(book.id, {
          ...fresh("buy"), bank_holding_id: null, settlement_status: "settled", source_tx_id: source.id,
          total_amount: Math.max(0.01, Math.floor(source.amount * 90) / 100),
        })]);
      }
      if (trades.length) {
        const trade = pick(trades);
        ops.push(["settle", () => settleStockTrade(trade.id, pick(savings).id)]);
        ops.push(["unsettle", () => unsettleStockTrade(trade.id)]);
        ops.push(["bank", () => assignStockTradeBank(trade.id, pick(savings).id)]);
        ops.push(["confirm", async () => stocks.find((row) => row.id === trade.holding_id)?.market === "US" &&
          confirmUsStockTrade(trade.id, money(3000), pick(savings).id)]);
        ops.push(["edit trade", () => updateStockTradeFeeAndPrice(trade.id, {
          shares: trade.action === "dividend" ? 0 : chance(0.5) ? trade.shares : int(1, 20),
          price: int(100, 9000) / 100, total_amount: money(2000), trade_date: day(),
        })]);
        ops.push(["delete trade", () => softDeleteStockTrade(trade.id)]);
      }
    }
    if (chance(0.15)) {
      ops.push(["delete holding", async () => {
        const holding = pick(holdings);
        await softDeleteHolding(holding.id);
        if (chance(0.7)) {
          await restoreHolding(holding.id);
          assert.deepEqual(await snapshot(), before, "undo of a holding differs");
        }
      }]);
      ops.push(["delete account", () => softDeleteAccount(pick(accounts).id)]);
      ops.push(["delete category", async () => softDeleteCategory(pick(await listCategories(book.id, "expense")).id)]);
    }

    const [name, act] = pick(ops);
    log.push(name);
    try {
      await act();
    } catch (error) {
      if (error instanceof assert.AssertionError || !/[一-鿿]/.test(String((error as Error).message))) throw error;
      log.push(`  refused: ${(error as Error).message}`);
      const after = await snapshot();
      if (name === "monthly") {
        for (const key of Object.keys(after)) if (key.startsWith("recurring_rules:")) { delete after[key]; delete before[key]; }
      }
      if (log.at(-2) !== "undo delete") assert.deepEqual(after, before, "a refused write changed something");
    }

    // A fund cannot go below zero; its bank still gets everything back.
    for (const holding of holdings) if (holding.kind === "fund") byHand.add(holding.id);
    await balances(false, byHand);
    const after = await snapshot();
    checkNumbers(after);
    for (const other of books) {
      if (other.id === book.id) continue;
      const ofOther = (state: Record<string, Row>) =>
        Object.fromEntries(Object.entries(state).filter(([, row]) => row.book_id === other.id || row.id === other.id));
      assert.deepEqual(ofOther(after), ofOther(before), "the other ledger changed");
    }
    await checkTotals(book.id);
  }
}

async function checkTotals(bookId: string) {
  const all = await db.transactions.where("book_id").equals(bookId).toArray();
  const live = all.filter((row) => !row.deleted_at);
  const accounts = await listAccounts(bookId);
  const holdings = await db.holdings.where("book_id").equals(bookId).toArray();
  const trades = (await db.stock_trades.where("book_id").equals(bookId).toArray()).filter((row) => !row.deleted_at);
  const summary = creditCardDebtSummary(accounts, live, TODAY);
  let debt = 0;
  for (const card of accounts.filter((row) => row.type === "credit")) {
    let balance = cents(card.opening_balance);
    for (const tx of live) {
      if (tx.type === "transfer" && tx.transfer_account_id === card.id) balance += cents(tx.amount);
      if (tx.account_id !== card.id || (tx.borrowed_from && !tx.borrowed_settled)) continue;
      if (tx.type === "income") balance += cents(tx.amount);
      if (tx.type === "expense" || tx.type === "hold" || tx.type === "transfer") balance -= cents(tx.amount);
    }
    debt += Math.max(0, -balance);
  }
  assert.equal(cents(summary.totalUnpaidDebt + summary.nextCycleAccrued), debt, "card debt differs from its entries");

  const book = await db.books.get(bookId);
  const rate = book?.stock_usd_twd_rate ?? 0;
  const invests = live.filter((row) => row.type === "invest");
  const parts = assetParts({ holdings, trades, contributions: invests, quotes: new Map(), storedRate: rate, rate, cardDebt: debt / 100 });
  const cash = holdings.filter((row) => !row.deleted_at && row.kind !== "stock").reduce((sum, row) => sum + cents(row.amount), 0);
  assert.equal(cents(parts.cash), cash, "cash part");
  assert.equal(cents(assetTotal(parts)), cents(parts.cash) + cents(parts.stock) - cents(parts.pending) - debt, "總資產");
  const liveStocks = new Set(holdings.filter((row) => !row.deleted_at && row.kind === "stock").map((row) => row.id));
  // A sale without a chosen bank is not expected anywhere yet (the form always asks for one).
  const pending = trades
    .filter((row) => (row.action === "buy" || row.bank_holding_id) && row.settlement_status === "pending" && row.action !== "dividend" && !row.source_tx_id && liveStocks.has(row.holding_id))
    .reduce((sum, row) => sum + (row.action === "buy" ? 1 : -1) * cents(row.total_amount), 0);
  assert.equal(cents(parts.pending), pending, "待交割");
  // What was paid in and not turned into shares yet, also the rest of a partly filled one.
  const open = invests.filter((row) => liveStocks.has(row.target_holding_id ?? "")).reduce((sum, row) => {
    const used = trades.filter((trade) => trade.source_tx_id === row.id).reduce((total, trade) => total + cents(trade.total_amount), 0);
    return sum + Math.max(0, cents(row.amount) - used);
  }, 0);
  assert.ok(cents(parts.unfilled) <= open, `unfilled cash ${parts.unfilled} is more than was paid in ${open / 100}`);
  for (const holding of holdings.filter((row) => liveStocks.has(row.id))) {
    const shares = trades
      .filter((row) => row.holding_id === holding.id && row.action !== "dividend")
      .reduce((sum, row) => sum + (row.action === "buy" ? row.shares : -row.shares), 0);
    assert.ok(Math.abs((holding.shares ?? 0) - shares) < 1e-4, `shares ${holding.shares} instead of ${shares}`);
  }
  for (const tx of live) assert.ok(expenseDisplayAmount(tx) >= 0 && expenseDisplayAmount(tx) <= tx.amount);
}

async function main() {
  const failures = new Map<string, number>();
  for (let seed = FIRST; seed < FIRST + RUNS; seed += 1) {
    const log: string[] = [];
    try {
      await run(seed, log);
    } catch (error) {
      const message = (error as Error).message.split("\n")[0];
      const kind = message.replace(/[-\d.]+/g, "#");
      failures.set(kind, (failures.get(kind) ?? 0) + 1);
      if (failures.get(kind)! <= 2) {
        console.error(`FAIL seed ${seed}, step ${log.length}: ${(error as Error).message.slice(0, 900)}\n  after: ${log.slice(-6).join(" > ")}`);
      }
    }
  }
  if (failures.size > 0) {
    console.error([...failures]);
    process.exit(1);
  }
  console.log(`random writes: ${RUNS} runs passed`);
  process.exit(0);
}

void main();
