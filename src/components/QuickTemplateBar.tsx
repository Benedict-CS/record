"use client";

import { safeStorage } from "@/lib/safe-storage";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { applyTemplate, createTemplate } from "@/lib/db/crud";
import { formatMoney, MINUS } from "@/lib/format";
import { useCategories, useTemplates, useTransactionsBetween } from "@/lib/hooks/useLedgerData";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { suggestTemplates, type TemplateSuggestion } from "@/lib/template-suggest";
import { runSync } from "@/lib/sync/engine";
import type { Template } from "@/lib/types";

const TYPE_SIGN: Record<Template["type"], string> = {
  income: "+",
  expense: MINUS,
  transfer: "",
  hold: MINUS,
  invest: "",
};

const DISMISSED_KEY = "record_template_suggest_dismissed_v1";
/** Look back this far for entries recorded the same way again and again. */
const LOOKBACK_DAYS = 60;

function shiftDate(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function readDismissed(): string[] {
  try {
    const raw = safeStorage.get(DISMISSED_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

/**
 * One-tap reuse of saved templates, shown above the home entry form, plus up
 * to two suggestions for entries recorded the same way 3+ times recently.
 */
export function QuickTemplateBar({
  onApplied,
}: {
  /** Called after a template was recorded (e.g. to close the add sheet). */
  onApplied?: (template: Template) => void;
} = {}) {
  const { book, bookId } = useBook();
  const templates = useTemplates();
  const today = useTodayLocal();
  const recent = useTransactionsBetween(shiftDate(today, -LOOKBACK_DAYS), shiftDate(today, 1));
  const categories = useCategories();
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDismissed(readDismissed()));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const suggestions = useMemo(
    () =>
      dismissed === null
        ? []
        : suggestTemplates({ transactions: recent, templates, categories, dismissed }),
    [categories, dismissed, recent, templates],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (doneTimer.current) clearTimeout(doneTimer.current);
    },
    [],
  );

  async function onApply(template: Template) {
    setBusyId(template.id);
    setError(null);
    try {
      await applyTemplate(template.id);
      void runSync();
      if (onApplied) {
        onApplied(template);
        return;
      }
      if (doneTimer.current) clearTimeout(doneTimer.current);
      setDoneId(template.id);
      doneTimer.current = setTimeout(() => setDoneId(null), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : "記帳失敗");
    } finally {
      setBusyId(null);
    }
  }

  async function onAdopt(suggestion: TemplateSuggestion) {
    if (!bookId) return;
    setBusyId(suggestion.key);
    setError(null);
    try {
      await createTemplate(bookId, {
        name: suggestion.name,
        type: suggestion.type,
        amount: suggestion.amount,
        note: suggestion.note,
        account_id: suggestion.account_id,
        category_id: suggestion.category_id,
      });
      void runSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : "加入範本失敗");
    } finally {
      setBusyId(null);
    }
  }

  function onDismiss(key: string) {
    const next = [...new Set([...(dismissed ?? []), key])].slice(-50);
    setDismissed(next);
    try {
      safeStorage.set(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the suggestion may show again later, which is harmless.
    }
  }

  if (templates.length === 0 && suggestions.length === 0) return null;

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-[var(--ink)]">範本</h2>
      <div className="no-scrollbar -mx-4 overflow-x-auto px-4 max-[400px]:-mx-3.5 max-[400px]:px-3.5">
        <ul className="flex w-max items-stretch gap-2 pb-0.5">
          {templates.map((template) => {
            const done = doneId === template.id;
            return (
              <li key={template.id}>
                <button
                  type="button"
                  disabled={busyId === template.id}
                  onClick={() => void onApply(template)}
                  aria-label={`用範本記一筆：${template.name}`}
                  className={[
                    "flex min-h-11 flex-col justify-center rounded-full border px-3.5 py-1.5 text-left whitespace-nowrap transition active:scale-95 disabled:opacity-60",
                    done
                      ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] shadow-2xs"
                      : "border-[var(--line)] bg-[var(--surface)] text-[var(--ink)]",
                  ].join(" ")}
                >
                  <span className="text-sm font-medium">
                    {done ? "已記錄 ✓" : template.name}
                  </span>
                  <span
                    className={[
                      "text-xs tabular-nums",
                      done ? "text-[#15803D]" : "text-[var(--muted)]",
                    ].join(" ")}
                  >
                    {TYPE_SIGN[template.type]}
                    {formatMoney(template.amount, book?.currency)}
                  </span>
                </button>
              </li>
            );
          })}
          {suggestions.map((suggestion) => (
            <li key={suggestion.key} className="flex items-stretch">
              <button
                type="button"
                disabled={busyId === suggestion.key}
                onClick={() => void onAdopt(suggestion)}
                aria-label={`加入範本：${suggestion.name}（最近記了 ${suggestion.count} 次）`}
                className="flex min-h-11 flex-col justify-center rounded-l-full border border-r-0 border-dashed border-[#A7DCC7] bg-[#F0F8F4] py-1.5 pl-3.5 pr-2 text-left whitespace-nowrap transition active:scale-95 disabled:opacity-60"
              >
                <span className="text-sm font-medium text-[#0F7A5F]">＋ {suggestion.name}</span>
                <span className="text-xs tabular-nums text-[var(--muted)]">
                  {TYPE_SIGN[suggestion.type]}
                  {formatMoney(suggestion.amount, book?.currency)} · 記了 {suggestion.count} 次
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDismiss(suggestion.key)}
                aria-label={`不要建議 ${suggestion.name}`}
                className="flex min-h-11 min-w-9 items-center justify-center rounded-r-full border border-dashed border-[#A7DCC7] bg-[#F0F8F4] pr-1 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
              >
                ×
              </button>
            </li>
          ))}
          <li>
            <Link
              href="/templates"
              className="flex h-full min-h-11 items-center rounded-full border border-dashed border-[var(--line)] px-3.5 text-xs whitespace-nowrap text-[var(--accent)]"
            >
              管理範本
            </Link>
          </li>
        </ul>
      </div>
      {error ? <p className="text-xs text-rose-600">{error}</p> : null}
    </section>
  );
}
