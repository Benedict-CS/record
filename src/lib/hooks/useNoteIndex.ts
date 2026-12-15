"use client";

/**
 * Note (備註) history for the add/edit forms: every non-deleted note in the
 * current book, read from IndexedDB only (no Supabase egress).
 *
 * The index is rebuilt by liveQuery when transactions change and cached per
 * owner+book at module level, so reopening the add sheet shows suggestions
 * immediately instead of waiting for a fresh scan.
 */
import { liveQuery } from "dexie";
import { useEffect, useState } from "react";
import { db } from "@/lib/db/schema";
import { getOwnerId, sameOwner } from "@/lib/db/owner";
import {
  buildNoteIndex,
  EMPTY_NOTE_INDEX,
  type NoteIndex,
} from "@/lib/note-suggest";
import { HOLD_REFUND_NOTE_PREFIX } from "@/lib/reimbursement";

const cache = new Map<string, NoteIndex>();

function cacheKey(bookId: string) {
  return `${getOwnerId() ?? "local"}:${bookId}`;
}

async function loadNoteIndex(bookId: string): Promise<NoteIndex> {
  const ownerId = getOwnerId();
  const rows = await db.transactions
    .where("[book_id+date]")
    .between([bookId, ""], [bookId, "￿"])
    .filter(
      (row) =>
        !row.deleted_at &&
        row.type !== "transfer" &&
        Boolean(row.note?.trim()) &&
        sameOwner(row.user_id, ownerId),
    )
    .toArray();
  return buildNoteIndex(rows, { skipPrefix: HOLD_REFUND_NOTE_PREFIX });
}

export function useNoteIndex(bookId: string | null | undefined): NoteIndex {
  const [state, setState] = useState<{ key: string; index: NoteIndex }>(() => {
    const key = bookId ? cacheKey(bookId) : "";
    return { key, index: (key && cache.get(key)) || EMPTY_NOTE_INDEX };
  });

  const key = bookId ? cacheKey(bookId) : "";
  if (state.key !== key) {
    setState({ key, index: (key && cache.get(key)) || EMPTY_NOTE_INDEX });
  }

  useEffect(() => {
    if (!bookId) return;
    const k = cacheKey(bookId);
    const subscription = liveQuery(() => loadNoteIndex(bookId)).subscribe({
      next: (index) => {
        cache.set(k, index);
        setState({ key: k, index });
      },
      error: () => {},
    });
    return () => subscription.unsubscribe();
  }, [bookId]);

  return state.key === key ? state.index : EMPTY_NOTE_INDEX;
}
