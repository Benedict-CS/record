import assert from "node:assert/strict";
import { suggestTemplates } from "./template-suggest";

const tx = (id: string, date: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "expense" as const,
  amount: 85,
  note: "蛋餅豆漿",
  account_id: "cash",
  category_id: "breakfast",
  date,
  deleted_at: null,
  ...extra,
});

const transactions = [
  tx("a", "2026-12-01"),
  tx("b", "2026-12-05"),
  tx("c", "2026-12-09", { note: " 蛋餅豆漿 " }), // whitespace-insensitive
  tx("d", "2026-12-10", { amount: 60, note: "捷運", category_id: "transport" }),
  tx("e", "2026-12-11", { amount: 60, note: "捷運", category_id: "transport" }),
  tx("f", "2026-12-12", { amount: 60, note: "捷運", category_id: "transport" }),
  tx("g", "2026-12-13", { amount: 60, note: "捷運", category_id: "transport" }),
  tx("h", "2026-12-14", { amount: 300, note: "聚餐", splits: [{ name: "A", amount: 100 }] }),
  tx("i", "2026-12-14", { amount: 300, note: "聚餐", splits: [{ name: "A", amount: 100 }] }),
  tx("j", "2026-12-14", { amount: 300, note: "聚餐", splits: [{ name: "A", amount: 100 }] }),
  tx("k", "2026-12-15", { deleted_at: "x" }),
];
const categories = [
  { id: "breakfast", name: "早餐" },
  { id: "transport", name: "交通" },
];

const result = suggestTemplates({ transactions, templates: [], categories });
assert.deepEqual(result.map((s) => [s.name, s.amount, s.count]), [
  ["捷運", 60, 4],
  ["蛋餅豆漿", 85, 3],
]);

// Already a template -> not suggested again.
const withTemplate = suggestTemplates({
  transactions,
  templates: [{ type: "expense", amount: 60, note: "捷運", account_id: "cash", category_id: "transport", deleted_at: null }],
  categories,
});
assert.deepEqual(withTemplate.map((s) => s.name), ["蛋餅豆漿"]);

// Dismissed keys stay hidden.
const dismissed = suggestTemplates({ transactions, templates: [], categories, dismissed: [result[0].key] });
assert.deepEqual(dismissed.map((s) => s.name), ["蛋餅豆漿"]);

console.log("template suggestion tests passed");
