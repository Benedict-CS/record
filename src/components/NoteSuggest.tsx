"use client";

import { useId, useMemo, useRef, useState } from "react";
import {
  suggestNotes,
  type NoteIndex,
  type NoteIndexEntry,
} from "@/lib/note-suggest";
import { todayLocal } from "@/lib/format";

type NoteSuggestProps = {
  value: string;
  onChange: (value: string) => void;
  /** Full-history note index for this book (see useNoteIndex). Null = no chips. */
  index: NoteIndex | null;
  /** Current transaction type and category, used to rank suggestions. */
  type?: string;
  categoryId?: string | null;
  /** Called after a chip is picked (e.g. to prefill the category). */
  onPick?: (entry: NoteIndexEntry) => void;
  placeholder: string;
  label: string;
};

const TYPING_LIMIT = 5;
const EMPTY_LIMIT = 5;

export function NoteSuggest({
  value,
  onChange,
  index,
  type,
  categoryId,
  onPick,
  placeholder,
  label,
}: NoteSuggestProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  /** The note just picked; chips stay hidden while the field still holds it. */
  const [pickedNote, setPickedNote] = useState<string | null>(null);
  const query = value.trim();
  const justPicked = pickedNote !== null && pickedNote === value;

  const chips = useMemo(() => {
    if (!index || justPicked) return [];
    if (!query) {
      return suggestNotes(index, { type, categoryId, limit: EMPTY_LIMIT, today: todayLocal() });
    }
    if (!focused) return [];
    return suggestNotes(index, { query, type, categoryId, limit: TYPING_LIMIT, today: todayLocal() });
  }, [index, justPicked, query, focused, type, categoryId]);

  function pick(entry: NoteIndexEntry) {
    onChange(entry.note);
    setPickedNote(entry.note);
    inputRef.current?.blur();
    onPick?.(entry);
  }

  return (
    <div className="block">
      <label htmlFor={inputId} className="mb-1 block text-xs text-[var(--muted)]">
        {label}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          // Enter closes the keyboard instead of submitting the form
          // (and never fires mid-IME composition, e.g. 注音/拼音).
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (!event.nativeEvent.isComposing) inputRef.current?.blur();
        }}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="done"
        className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3 text-base outline-none focus:border-[var(--accent)]"
      />
      {chips.length > 0 ? (
        <div
          className="mt-2 flex flex-wrap gap-1.5"
          role="group"
          aria-label={query ? "符合的備註" : "常用備註"}
        >
          {chips.map((entry) => (
            <button
              key={entry.key}
              type="button"
              // Keep the input focused so the tap is not lost to blur.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(entry)}
              className="min-h-10 max-w-full truncate rounded-full border border-[var(--line)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] text-[var(--ink)] transition active:scale-95 active:bg-[var(--paper)]"
            >
              {entry.note}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
