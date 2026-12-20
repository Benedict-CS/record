export type NoteSource = {
  type: string;
  category_id: string | null;
  note: string;
  date: string;
};

const DEFAULT_LIMIT = 8;

/**
 * Comparable form of a note: NFKC folds full-width letters/digits and the
 * full-width space (U+3000) to their ASCII forms; whitespace collapses and
 * case is ignored.
 */
export function normalizeNoteKey(note: string): string {
  return note.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Rank unique notes: same category first, then same type, then recency.
 * Skip empty notes and hold-refund incomes (those start with skipPrefix).
 * Kept for `listRecentNotes()`; the forms use `buildNoteIndex()` instead.
 */
export function rankNotes(
  rows: readonly NoteSource[],
  options: {
    type?: string;
    categoryId?: string | null;
    query?: string;
    limit?: number;
    skipPrefix?: string;
  } = {},
): string[] {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const query = (options.query ?? "").trim().toLowerCase();
  const skip = options.skipPrefix ?? "";
  const seen = new Set<string>();
  const scored: { note: string; score: number; date: string }[] = [];
  const newestFirst = [...rows].sort((a, b) => b.date.localeCompare(a.date));

  for (const row of newestFirst) {
    const note = row.note.trim();
    if (!note) continue;
    if (skip && note.startsWith(skip)) continue;
    const key = note.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (query && !key.includes(query)) continue;
    let score = 0;
    if (options.type && row.type === options.type) score += 2;
    if (options.categoryId && row.category_id === options.categoryId) score += 3;
    scored.push({ note, score, date: row.date });
  }

  scored.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date));
  return scored.slice(0, limit).map((row) => row.note);
}

/* ------------------------------------------------------------------ */
/* Full-history note index                                             */
/* ------------------------------------------------------------------ */

export type NoteIndexEntry = {
  /** Display text: the most recently used spelling. */
  note: string;
  key: string;
  count: number;
  lastDate: string;
  /** Uses per type, e.g. { expense: 12 }. */
  byType: Record<string, number>;
  /** Uses per `${type}|${categoryId}`. */
  byTypeCategory: Record<string, number>;
};

export type NoteIndex = {
  entries: NoteIndexEntry[];
  /** Newest date in the history; recency is measured from here. */
  latestDate: string;
};

export const EMPTY_NOTE_INDEX: NoteIndex = { entries: [], latestDate: "" };

/**
 * One pass over every row of a book. Rows may come in any order.
 * Skips blank notes, transfers and notes starting with skipPrefix.
 */
export function buildNoteIndex(
  rows: readonly NoteSource[],
  options: { skipPrefix?: string } = {},
): NoteIndex {
  const skip = options.skipPrefix ?? "";
  const map = new Map<string, NoteIndexEntry>();
  let latestDate = "";

  for (const row of rows) {
    if (row.type === "transfer") continue;
    const note = (row.note ?? "").trim();
    if (!note) continue;
    if (skip && note.startsWith(skip)) continue;
    const key = normalizeNoteKey(note);
    if (!key) continue;
    if (row.date > latestDate) latestDate = row.date;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        note,
        key,
        count: 0,
        lastDate: "",
        byType: {},
        byTypeCategory: {},
      };
      map.set(key, entry);
    }
    entry.count += 1;
    if (row.date >= entry.lastDate) {
      entry.lastDate = row.date;
      entry.note = note;
    }
    entry.byType[row.type] = (entry.byType[row.type] ?? 0) + 1;
    if (row.category_id) {
      const tc = `${row.type}|${row.category_id}`;
      entry.byTypeCategory[tc] = (entry.byTypeCategory[tc] ?? 0) + 1;
    }
  }

  return { entries: [...map.values()], latestDate };
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 365;
  return Math.max(0, (b - a) / 86_400_000);
}

export type SuggestNotesOptions = {
  query?: string;
  type?: string;
  categoryId?: string | null;
  limit?: number;
  /** Defaults to the newest date in the index. */
  today?: string;
};

/**
 * Suggestions for the note field.
 *
 * With a query: notes that start with (strongly preferred) or contain the
 * query, case/width-insensitive. The exact current text is left out.
 * Without a query: the most used notes for the selected type + category
 * (or the type alone when there is no category).
 *
 * Within a match tier, score = recency (strongest) + frequency that fades
 * with age + a boost when the note was used with the selected type/category.
 */
export function suggestNotes(
  index: NoteIndex,
  options: SuggestNotesOptions = {},
): NoteIndexEntry[] {
  const limit = options.limit ?? 5;
  const query = normalizeNoteKey(options.query ?? "");
  const today = options.today ?? index.latestDate;
  const type = options.type;
  const tc = type && options.categoryId ? `${type}|${options.categoryId}` : "";

  const scored: { entry: NoteIndexEntry; score: number }[] = [];
  for (const entry of index.entries) {
    let tier = 0;
    if (query) {
      if (entry.key === query) continue;
      if (entry.key.startsWith(query)) tier = 2;
      else if (entry.key.includes(query)) tier = 1;
      else continue;
    }

    const sameTc = tc ? entry.byTypeCategory[tc] ?? 0 : 0;
    const sameType = type ? entry.byType[type] ?? 0 : entry.count;

    if (!query) {
      // Empty field: only notes that belong to this context.
      if (tc ? sameTc === 0 : sameType === 0) continue;
    }

    const contextCount = tc ? sameTc : sameType;
    // Favour the current routine: recent use counts most, and how often a
    // note was used fades once it has not been used for months.
    const age = daysBetween(entry.lastDate, today);
    // Recently used comes first; frequency only breaks ties among recent notes
    // and is nearly gone after two months.
    const freq = 4 * Math.log2(1 + (query ? entry.count : contextCount)) * Math.exp(-age / 60);
    const recency = 50 * Math.exp(-age / 10) + 12 * Math.exp(-age / 90);
    let context = 0;
    if (sameTc > 0) context += 10 + 2 * Math.log2(1 + sameTc);
    if (type) context += sameType > 0 ? 4 : -12;

    scored.push({ entry, score: tier * 100 + freq + recency + context });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.entry.lastDate.localeCompare(a.entry.lastDate) ||
      a.entry.key.localeCompare(b.entry.key),
  );
  return scored.slice(0, limit).map((row) => row.entry);
}

/**
 * The category a note almost always goes with for this type
 * (≥ threshold of its uses with that type), or null.
 */
export function dominantCategoryForNote(
  entry: NoteIndexEntry,
  type: string,
  threshold = 0.8,
): string | null {
  const total = entry.byType[type] ?? 0;
  if (total <= 0) return null;
  const prefix = `${type}|`;
  let best: string | null = null;
  let bestCount = 0;
  for (const [tc, count] of Object.entries(entry.byTypeCategory)) {
    if (!tc.startsWith(prefix)) continue;
    if (count > bestCount) {
      best = tc.slice(prefix.length);
      bestCount = count;
    }
  }
  return best && bestCount / total >= threshold ? best : null;
}
