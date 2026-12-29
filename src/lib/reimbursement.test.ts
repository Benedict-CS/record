import {
  canCopyEntry,
  expenseDisplayAmount,
  findReimbursementHolding,
  reimbursementCredit,
  reimbursementCreditMoves,
} from "./reimbursement";
import { categoryBreakdown, monthSummary } from "./db/crud";
import type { Category, Transaction } from "./types";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

function tx(
  patch: Partial<Transaction> & Pick<Transaction, "type" | "amount" | "date">,
): Transaction {
  return {
    id: crypto.randomUUID(),
    user_id: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    client_id: "test",
    sync_status: "synced",
    book_id: "b1",
    note: "",
    account_id: "a1",
    category_id: "c-shop",
    transfer_account_id: null,
    hold_status: null,
    release_transaction_id: null,
    reimbursable_amount: null,
    reimbursement_status: null,
    holding_id: null,
    tag: null,
    target_holding_id: null,
    ...patch,
  };
}

for (const [type, note, copies] of [
  ["expense", "晚餐", true], ["income", "薪水", true], ["hold", "押金", true],
  ["income", "退回：押金", false], ["transfer", "繳卡費", false], ["invest", "0050", false],
] as const) {
  assert(canCopyEntry({ type, note }) === copies, `${type} ${note}`);
}

// Gym: pending shows full cash; after 銷帳 shows self-pay.
const gymPending = tx({
  type: "expense",
  amount: 1088,
  date: "2026-09-01",
  category_id: "c-sport",
  reimbursable_amount: 400,
  reimbursement_status: "pending",
});
const gymReceived = {
  ...gymPending,
  id: crypto.randomUUID(),
  reimbursement_status: "received" as const,
};

assert(expenseDisplayAmount(gymPending) === 1088, "pending display = cash");
assert(expenseDisplayAmount(gymReceived) === 688, "received display = self-pay");

// Split expense: full cash until friends repay, then deducts each repaid share.
const dinnerPending = tx({
  type: "expense",
  amount: 1000,
  date: "2026-09-02",
  splits: [
    { name: "Bob", amount: 300, settled: false },
    { name: "Alice", amount: 300, settled: false },
  ],
});
const dinnerPartial = tx({
  type: "expense",
  amount: 1000,
  date: "2026-09-02",
  splits: [
    { name: "Bob", amount: 300, settled: true },
    { name: "Alice", amount: 300, settled: false },
  ],
});
const dinnerAllRepaid = tx({
  type: "expense",
  amount: 1000,
  date: "2026-09-02",
  splits: [
    { name: "Bob", amount: 300, settled: true },
    { name: "Alice", amount: 300, settled: true },
  ],
});
assert(expenseDisplayAmount(dinnerPending) === 1000, "all pending splits = full cash");
assert(expenseDisplayAmount(dinnerPartial) === 700, "one repaid split = deduct 300");
assert(expenseDisplayAmount(dinnerAllRepaid) === 400, "all repaid splits = self pay 400");

// Dehumidifier day header: 花 must sum display amounts.
const dayRows = [
  tx({ type: "expense", amount: 78, date: "2026-08-08", category_id: "c-bf" }),
  tx({ type: "expense", amount: 36, date: "2026-08-08", category_id: "c-bf" }),
  tx({ type: "expense", amount: 78, date: "2026-08-08", category_id: "c-bf" }),
  tx({ type: "expense", amount: 88, date: "2026-08-08", category_id: "c-lunch" }),
  tx({ type: "expense", amount: 89, date: "2026-08-08", category_id: "c-dinner" }),
  tx({
    type: "expense",
    amount: 7666,
    date: "2026-08-08",
    category_id: "c-shop",
    reimbursable_amount: 900,
    reimbursement_status: "received",
  }),
];
const daySpend = dayRows.reduce((s, row) => s + expenseDisplayAmount(row), 0);
assert(daySpend === 7135, `day 花 = 7135, got ${daySpend}`);

const summary = monthSummary([
  ...dayRows,
  tx({ type: "income", amount: 50000, date: "2026-08-25", category_id: "c-salary" }),
  tx({
    type: "income",
    amount: 400,
    date: "2026-08-25",
    category_id: "c-subsidy",
    note: "健身房補助",
  }),
]);
assert(summary.expense === 8035, "cash expense keeps 7666");
assert(summary.selfPay === 7135, "selfPay after 銷帳");
assert(summary.outflow === 7135, "花費 follows selfPay");
assert(summary.net === 50000 + 400 - 8035, "net uses full cash expense");

const categories: Category[] = [
  {
    id: "c-shop",
    user_id: null,
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    client_id: "t",
    sync_status: "synced",
    book_id: "b1",
    name: "購物",
    kind: "expense",
    icon: "cart",
    color: "#000",
    sort_order: 0,
  },
];
const breakdown = categoryBreakdown(dayRows, categories, "expense");
const shop = breakdown.find((item) => item.categoryId === "c-shop");
assert(shop?.amount === 6766, `pie shop = 6766, got ${shop?.amount}`);

const floatRows = [
  tx({ type: "expense", amount: 0.1, date: "2026-08-08", category_id: "c-shop" }),
  tx({ type: "expense", amount: 0.2, date: "2026-08-08", category_id: "c-shop" }),
];
assert(monthSummary(floatRows).selfPay === 0.3, "monthSummary rounds money to cents");
assert(categoryBreakdown(floatRows, categories, "expense")[0].amount === 0.3, "categoryBreakdown rounds money to cents");


// findReimbursementHolding: only a live 國泰 savings holding receives reimbursements
{
  const base = { deleted_at: null, sort_order: 0, book_id: "b1" };
  const holdings = [
    { ...base, id: "esun", kind: "savings" as const, name: "玉山活存", institution: "玉山" },
    { ...base, id: "cathay-deposit", kind: "deposit" as const, name: "國泰定存", institution: "國泰世華" },
    { ...base, id: "cathay-old", kind: "savings" as const, name: "國泰活存", institution: "", deleted_at: "2026-01-01T00:00:00.000Z" },
    { ...base, id: "cathay", kind: "savings" as const, name: "薪轉戶", institution: "國泰世華", sort_order: 2 },
    { ...base, id: "cathay-2", kind: "savings" as const, name: "國泰數位", institution: "", sort_order: 5 },
  ];
  const found = findReimbursementHolding(holdings, "b1");
  if (found?.id !== "cathay") {
    throw new Error(`expected live Cathay savings (institution match, lowest sort), got ${found?.id}`);
  }
  if (findReimbursementHolding(holdings, "other-book") !== null) {
    throw new Error("holdings from another book must not match");
  }
  if (findReimbursementHolding(holdings.filter((h) => h.id === "esun" || h.id === "cathay-deposit")) !== null) {
    throw new Error("non-Cathay savings and Cathay deposits must not receive reimbursements");
  }
}

console.log("reimbursement tests passed");

{
  // Editing, deleting and restoring a row whose reimbursement was received.
  const received = tx({
    type: "expense",
    amount: 1000,
    date: "2026-12-01",
    reimbursable_amount: 800,
    reimbursement_status: "received",
    reimbursement_holding_id: "cathay",
  });
  const credit = reimbursementCredit(received);
  assert(credit.holdingId === "cathay" && credit.amount === 800, "received row holds its credit");
  const moves = (next: Partial<Transaction>) =>
    JSON.stringify(reimbursementCreditMoves(credit, reimbursementCredit({ ...received, ...next })));

  assert(moves({ note: "改備註" }) === "[]", "an unrelated edit writes no balance");
  assert(
    moves({ deleted_at: "2026-12-02T00:00:00.000Z" }) === '[{"holdingId":"cathay","delta":-800}]',
    "deleting the expense takes the reimbursement back out",
  );
  assert(moves({ reimbursable_amount: 500 }) === '[{"holdingId":"cathay","delta":-300}]', "a smaller amount moves the difference");
  assert(moves({ type: "hold" }) === '[{"holdingId":"cathay","delta":-800}]', "a type change drops the credit");
  assert(
    JSON.stringify(
      reimbursementCreditMoves(
        reimbursementCredit({ ...received, deleted_at: "2026-12-02T00:00:00.000Z" }),
        credit,
      ),
    ) === '[{"holdingId":"cathay","delta":800}]',
    "restoring puts it back",
  );
  assert(
    reimbursementCredit({ ...received, reimbursement_holding_id: null }).amount === 0,
    "status-only rows never moved money",
  );
}

console.log("reimbursement credit tests passed");
