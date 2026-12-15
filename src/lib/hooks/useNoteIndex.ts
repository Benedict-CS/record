"use client";

/**
 * Note (備註) history for the add/edit forms: every non-deleted note in the
 * current book, read from IndexedDB only (no Supabase egress).
 *
 * The index is rebuilt when transactions change (debounced, so a sync that
 * writes hundreds of rows triggers one scan, not hundreds) and cached per
 * owner+book at module level, so reopening the add sheet shows suggestions
 * immediately instead of waiting for a fresh scan.
 */
import Dexie, { type ObservabilitySet } from "dexie";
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

const REBUILD_DEBOUNCE_MS = 300;

function cacheKey(bookId: string, ownerId: string | null) {
  return `${ownerId ?? "local"}:${bookId}`;
}

function touchesTransactions(parts: ObservabilitySet): boolean {
  // Parts look like "idb://<db>/transactions/<index>".
  return Object.keys(parts).some((part) => part.includes("/transactions/"));
}

async function loadNoteIndex(
  bookId: string,
  ownerId: string | null,
): Promise<NoteIndex> {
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
  const ownerId = getOwnerId();
  const [state, setState] = useState<{ key: string; index: NoteIndex }>(() => {
    const key = bookId ? cacheKey(bookId, ownerId) : "";
    return { key, index: (key && cache.get(key)) || EMPTY_NOTE_INDEX };
  });

  const key = bookId ? cacheKey(bookId, ownerId) : "";
  if (state.key !== key) {
    setState({ key, index: (key && cache.get(key)) || EMPTY_NOTE_INDEX });
  }

  useEffect(() => {
    if (!bookId) return;
    // Owner is part of the key (and deps): switching accounts rebuilds.
    const k = cacheKey(bookId, ownerId);
    let cancelled = false;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const rebuild = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const index = await loadNoteIndex(bookId, ownerId);
        if (!cancelled) {
          cache.set(k, index);
          setState({ key: k, index });
        }
      } catch {
        // Keep the last index; the next change retries.
      } finally {
        running = false;
        if (again && !cancelled) {
          again = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void rebuild();
      }, REBUILD_DEBOUNCE_MS);
    };
    // Fires for this tab's writes and, in Dexie 4, other tabs' writes too.
    const onMutated = (parts: ObservabilitySet) => {
      if (touchesTransactions(parts)) schedule();
    };

    void rebuild();
    Dexie.on.storagemutated.subscribe(onMutated);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      Dexie.on.storagemutated.unsubscribe(onMutated);
    };
  }, [bookId, ownerId]);

  return state.key === key ? state.index : EMPTY_NOTE_INDEX;
}
