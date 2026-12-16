import assert from "node:assert/strict";
import { morningDigestLines } from "./digest";
import type { Account, Holding, StockTrade, Transaction } from "../types";

const meta = { user_id: "u", updated_at: "2026-12-01T00:00:00Z", deleted_at: null, client_id: "c", sync_status: "synced" } as const;
const books = [{ id: "b", name: "台灣帳本", deleted_at: null }];
const h0050 = { ...meta, id: "h0050", book_id: "b", kind: "stock", ticker: "0050", name: "0050", market: "TW" } as unknown as Holding;
const voo = { ...meta, id: "hvoo", book_id: "b", kind: "stock", ticker: "VOO", name: "VOO", market: "US" } as unknown as Holding;
const card = { ...meta, id: "cc", book_id: "b", name: "信用卡", type: "credit", currency: "TWD", sort_order: 0, opening_balance: 0 } as unknown as Account;
const charge = { ...meta, id: "t1", book_id: "b", type: "expense", amount: 5000, account_id: "cc", transfer_account_id: null, date: "2027-01-03" } as unknown as Transaction;
const base = { books, holdings: [h0050, voo], trades: [] as StockTrade[], accounts: [card], cardTransactions: [charge] };

// 2027-01-04: day before VOO (1/5) → deposit reminder.
assert.ok(morningDigestLines({ ...base, today: "2027-01-04" }).some((l) => l.startsWith("明天 VOO")));
// 2027-01-06 is a 0050 day (1/6) and VOO not recorded since 1/5.
const jan6 = morningDigestLines({ ...base, today: "2027-01-06" });
assert.ok(jan6.includes("今天是 0050 買進日"), jan6.join("|"));
assert.ok(jan6.includes("本月 VOO 還沒記錄"), jan6.join("|"));
// 1/9: statement closed 1/8 with 5000 → bill check.
assert.ok(morningDigestLines({ ...base, today: "2027-01-09" }).some((l) => l.startsWith("卡費帳單已出：待繳 $5,000")));
// 1/25 is the due date (1/24 is a Sunday) → 2 days before = 1/23, and the day itself.
assert.ok(morningDigestLines({ ...base, today: "2027-01-23" }).some((l) => l.includes("後天截止")));
assert.ok(morningDigestLines({ ...base, today: "2027-01-25" }).some((l) => l.includes("今天截止")));
// US 圈存 past its deduction date.
const pending = { ...meta, id: "tv", book_id: "b", holding_id: "hvoo", action: "buy", trade_date: "2027-01-05", settlement_date: "2027-01-06", settlement_status: "pending", shares: 0.9, price: 650, fee: 0.1, tax: 0, total_amount: 21000 } as unknown as StockTrade;
assert.ok(morningDigestLines({ ...base, trades: [pending], today: "2027-01-07" }).some((l) => l.includes("確認實扣")));
// A quiet day → nothing.
assert.deepEqual(morningDigestLines({ ...base, holdings: [], accounts: [], today: "2027-01-13" }), []);

// Topic switches: cards off hides the bill line; stocks off hides 0050.
assert.ok(!morningDigestLines({ ...base, today: "2027-01-09", options: { stocks: true, voo: true, cards: false } }).some((l) => l.startsWith("卡費")));
const onlyVoo = morningDigestLines({ ...base, today: "2027-01-06", options: { stocks: false, voo: true, cards: true } });
assert.ok(!onlyVoo.includes("今天是 0050 買進日") && onlyVoo.includes("本月 VOO 還沒記錄"));

console.log("morning digest tests passed");
