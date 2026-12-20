import {
  buildNoteIndex,
  dominantCategoryForNote,
  normalizeNoteKey,
  rankNotes,
  suggestNotes,
} from "./note-suggest";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const rows = [
  { type: "expense", category_id: "food", note: "家樂福", date: "2026-10-01" },
  { type: "expense", category_id: "food", note: "家樂福", date: "2026-10-08" },
  { type: "expense", category_id: "food", note: "便當", date: "2026-10-07" },
  { type: "expense", category_id: "bike", note: "加油", date: "2026-10-06" },
  { type: "income", category_id: "salary", note: "薪水", date: "2026-10-05" },
  { type: "income", category_id: "other", note: "退回：宿舍押金", date: "2026-10-04" },
  { type: "hold", category_id: null, note: "  ", date: "2026-10-03" },
];

const ranked = rankNotes(rows, {
  type: "expense",
  categoryId: "food",
  skipPrefix: "退回：",
});
assert(ranked[0] === "家樂福", "same category + newer date wins, duplicates collapse");
assert(ranked[1] === "便當", "other notes in that category come next");
assert(ranked.indexOf("加油") > ranked.indexOf("便當"), "same type, other category still appears later");
assert(ranked.indexOf("薪水") > ranked.indexOf("加油"), "other types wait behind same-type notes");
assert(!ranked.includes("退回：宿舍押金"), "hold refund notes are skipped");
assert(!ranked.some((note) => !note.trim()), "blank notes are skipped");

const filtered = rankNotes(rows, { query: "家" });
assert(filtered.length === 1 && filtered[0] === "家樂福", "query filters by substring");

console.log("note-suggest tests ok");

// ---- full-history index ----

assert(normalizeNoteKey("　Ｃｏｓｔｃｏ　好市多 ") === "costco 好市多", "full-width folds");

const history = [
  // old but frequent: 家樂福 x4 in food
  { type: "expense", category_id: "food", note: "家樂福", date: "2024-01-03" },
  { type: "expense", category_id: "food", note: "家樂福", date: "2024-03-03" },
  { type: "expense", category_id: "food", note: "家樂福 ", date: "2024-05-03" },
  { type: "expense", category_id: "food", note: "家樂福", date: "2025-01-03" },
  // recent but once, contains 家 not prefix
  { type: "expense", category_id: "home", note: "回家車票", date: "2026-10-09" },
  // prefix match, other category
  { type: "expense", category_id: "home", note: "家具", date: "2026-09-01" },
  { type: "expense", category_id: "bike", note: "加油", date: "2026-10-06" },
  { type: "expense", category_id: "bike", note: "加油", date: "2026-10-01" },
  { type: "expense", category_id: "food", note: "加油站咖啡", date: "2026-08-01" },
  { type: "income", category_id: "salary", note: "薪水", date: "2026-10-05" },
  { type: "income", category_id: "other", note: "退回：宿舍押金", date: "2026-10-04" },
  { type: "transfer", category_id: null, note: "繳卡費", date: "2026-10-04" },
  { type: "expense", category_id: "food", note: "Costco", date: "2026-07-01" },
];

const index = buildNoteIndex(history, { skipPrefix: "退回：" });
const keys = index.entries.map((e) => e.key);
assert(keys.filter((k) => k === "家樂福").length === 1, "trailing spaces collapse to one entry");
assert(!keys.includes("退回：宿舍押金"), "refund notes skipped");
assert(!keys.includes("繳卡費"), "transfers skipped");
assert(index.entries.find((e) => e.key === "家樂福")?.count === 4, "old history counts");

const fam = suggestNotes(index, { query: "家", type: "expense", categoryId: "food" });
assert(fam[0]?.note === "家樂福", "prefix + frequent + same category first, even if old");
assert(fam[1]?.note === "家具", "prefix match beats contains match");
assert(fam.map((e) => e.note).includes("回家車票"), "contains matches still listed");

const homeFam = suggestNotes(index, { query: "家", type: "expense", categoryId: "home" });
assert(homeFam[0]?.note === "家具", "category boost reorders prefix matches");

const fullWidth = suggestNotes(index, { query: "ｃｏｓ", type: "expense" });
assert(fullWidth[0]?.note === "Costco", "full-width/case-insensitive query");

const exact = suggestNotes(index, { query: "家樂福", type: "expense" });
assert(!exact.some((e) => e.note === "家樂福"), "exact current text is not suggested again");

const emptyBike = suggestNotes(index, { type: "expense", categoryId: "bike" });
assert(emptyBike.length === 1 && emptyBike[0].note === "加油", "empty query: only this category's notes");

const emptyFood = suggestNotes(index, { type: "expense", categoryId: "food", limit: 2 });
assert(emptyFood[0]?.note === "加油站咖啡" && emptyFood.length === 2, "empty query: recent routine beats notes unused for a year");

// Recent beats frequent: yesterday's one-off outranks a staple last used three weeks ago.
const habit = buildNoteIndex([
  ...Array.from({ length: 60 }, (_, i) => ({ type: "expense", category_id: null, note: "全家", date: `2026-11-${String((i % 28) + 1).padStart(2, "0")}` })),
  { type: "expense", category_id: null, note: "藥局", date: "2026-12-19" },
]);
const recentFirst = suggestNotes(habit, { type: "expense", today: "2026-12-20", limit: 2 });
assert(recentFirst[0]?.note === "藥局", "a note used yesterday beats a staple unused for three weeks");

const incomeQuery = suggestNotes(index, { query: "加", type: "income" });
assert(incomeQuery.length === 2, "other-type notes still match a query");

const gas = index.entries.find((e) => e.key === "加油")!;
assert(dominantCategoryForNote(gas, "expense") === "bike", "single-category note maps to it");
assert(dominantCategoryForNote(gas, "income") === null, "no mapping for unused type");
const mixed = buildNoteIndex([
  { type: "expense", category_id: "a", note: "x", date: "2026-01-01" },
  { type: "expense", category_id: "a", note: "x", date: "2026-01-02" },
  { type: "expense", category_id: "a", note: "x", date: "2026-01-03" },
  { type: "expense", category_id: "b", note: "x", date: "2026-01-04" },
]).entries[0];
assert(dominantCategoryForNote(mixed, "expense") === null, "75% is below the 80% threshold");

console.log("note index tests ok");
