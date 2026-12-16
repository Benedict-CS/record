import type { Category, Template, Transaction } from "./types";

export interface TemplateSuggestion {
  key: string;
  name: string;
  type: "expense" | "income";
  amount: number;
  note: string;
  account_id: string;
  category_id: string | null;
  count: number;
  lastDate: string;
}

type SuggestTx = Pick<
  Transaction,
  "id" | "type" | "amount" | "note" | "account_id" | "category_id" | "date" | "deleted_at"
> &
  Partial<Pick<Transaction, "splits" | "borrowed_from" | "reimbursable_amount" | "holding_id">>;

const normaliseNote = (note: string | null | undefined) => String(note ?? "").trim().replace(/\s+/g, " ");

/**
 * Entries recorded the same way at least `minCount` times recently (same
 * type, account, category, amount and note) that are not a template yet —
 * candidates for a one-tap 一鍵複用 button. Rows with splits, borrowed money
 * or reimbursements are skipped: a template could not reproduce them.
 */
export function suggestTemplates(input: {
  transactions: readonly SuggestTx[];
  templates: readonly Pick<Template, "type" | "amount" | "note" | "account_id" | "category_id" | "deleted_at">[];
  categories: readonly Pick<Category, "id" | "name">[];
  dismissed?: readonly string[];
  minCount?: number;
  limit?: number;
}): TemplateSuggestion[] {
  const { transactions, templates, categories, dismissed = [], minCount = 3, limit = 2 } = input;
  const keyOf = (row: { type: string; amount: number; note: string | null | undefined; account_id: string; category_id: string | null }) =>
    [row.type, row.account_id, row.category_id ?? "", Math.round(row.amount * 100), normaliseNote(row.note)].join("|");
  const existing = new Set(templates.filter((t) => !t.deleted_at).map(keyOf));
  const skip = new Set(dismissed);
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const groups = new Map<string, TemplateSuggestion>();

  for (const tx of transactions) {
    if (tx.deleted_at || (tx.type !== "expense" && tx.type !== "income")) continue;
    if (!(tx.amount > 0) || (tx.splits && tx.splits.length > 0)) continue;
    if (tx.borrowed_from || (tx.reimbursable_amount ?? 0) > 0 || tx.holding_id) continue;
    const key = keyOf(tx);
    if (existing.has(key) || skip.has(key)) continue;
    const current = groups.get(key);
    if (current) {
      current.count += 1;
      if (tx.date > current.lastDate) current.lastDate = tx.date;
      continue;
    }
    const note = normaliseNote(tx.note);
    const category = tx.category_id ? categoryName.get(tx.category_id) ?? "" : "";
    groups.set(key, {
      key,
      name: (note || category || "常用").slice(0, 12),
      type: tx.type,
      amount: tx.amount,
      note,
      account_id: tx.account_id,
      category_id: tx.category_id ?? null,
      count: 1,
      lastDate: tx.date,
    });
  }

  return [...groups.values()]
    .filter((group) => group.count >= minCount)
    .sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate))
    .slice(0, limit);
}
