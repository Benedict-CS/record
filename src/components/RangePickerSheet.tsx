"use client";

import { useMemo, useState } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import {
  type CustomRange,
  type RangeMode,
  normalizeRange,
} from "@/lib/custom-range";
import { useLedgerEndYear } from "@/lib/hooks/useLedgerData";
import { LEDGER_START_YEAR, pickerYears } from "@/lib/period-jump";

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function daysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function RangePickerSheet({
  open,
  range,
  onClose,
  onChange,
}: {
  open: boolean;
  range: CustomRange;
  onClose: () => void;
  onChange: (next: CustomRange) => void;
}) {
  const [prevRange, setPrevRange] = useState(range);
  const [draft, setDraft] = useState<CustomRange>(range);

  const [prevOpen, setPrevOpen] = useState(open);

  // Start from the applied range every time, so a cancelled edit is forgotten.
  if (range !== prevRange || open !== prevOpen) {
    setPrevRange(range);
    setPrevOpen(open);
    setDraft(range);
  }
  const nowYear = new Date().getFullYear();
  const nowMonth = new Date().getMonth() + 1;
  const todayStr = `${nowYear}-${pad2(nowMonth)}-${pad2(new Date().getDate())}`;
  const endYear = useLedgerEndYear() ?? nowYear;
  const years = useMemo(
    () =>
      [
        ...new Set([
          ...pickerYears(draft.startYear, nowYear, endYear),
          ...pickerYears(draft.endYear, nowYear, endYear),
        ]),
      ].sort((a, b) => a - b),
    [draft.startYear, draft.endYear, nowYear, endYear],
  );

  function handleModeChange(mode: RangeMode) {
    setDraft((prev) => ({ ...prev, mode }));
  }

  function handleApply() {
    onChange(normalizeRange(draft));
    onClose();
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="選擇報表區間">
      <div className="space-y-4">
        {/* Mode Selector */}
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1">
          {(
            [
              { id: "month", label: "月份區間" },
              { id: "year", label: "年份區間" },
              { id: "date", label: "自選日期" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleModeChange(tab.id)}
              aria-pressed={draft.mode === tab.id}
              className={[
                "min-h-11 rounded-lg text-xs sm:text-sm font-medium transition",
                draft.mode === tab.id
                  ? "bg-white text-[#1E293B] border-2 border-[#1E293B]/70 shadow-2xs font-bold"
                  : "bg-white/80 text-[#556377] border border-[#E2E8F0] hover:text-[#1E293B]",
              ].join(" ")}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Month Mode */}
        {draft.mode === "month" && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  開始月份
                </span>
                <div className="mt-1 flex gap-1.5">
                  <select
                    aria-label="開始年份"
                    value={draft.startYear}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        startYear: Number(e.target.value),
                      }))
                    }
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-xs text-[var(--ink)] sm:text-sm"
                  >
                    {years.map((y) => (
                      <option key={y} value={y}>
                        {y} 年
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="開始月份"
                    value={draft.startMonth}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        startMonth: Number(e.target.value),
                      }))
                    }
                    className="min-h-11 w-24 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-xs text-[var(--ink)] sm:w-20 sm:text-sm"
                  >
                    {MONTHS.map((m) => (
                      <option key={m} value={m}>
                        {m} 月
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  結束月份
                </span>
                <div className="mt-1 flex gap-1.5">
                  <select
                    aria-label="結束年份"
                    value={draft.endYear}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        endYear: Number(e.target.value),
                      }))
                    }
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-xs text-[var(--ink)] sm:text-sm"
                  >
                    {years.map((y) => (
                      <option key={y} value={y}>
                        {y} 年
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="結束月份"
                    value={draft.endMonth}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        endMonth: Number(e.target.value),
                      }))
                    }
                    className="min-h-11 w-24 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 text-xs text-[var(--ink)] sm:w-20 sm:text-sm"
                  >
                    {MONTHS.map((m) => (
                      <option key={m} value={m}>
                        {m} 月
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div>
              <p className="text-xs text-[var(--muted)] mb-1.5">常用快捷</p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  {
                    label: "今年至今",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: nowMonth,
                      })),
                  },
                  {
                    label: "上半年 (1–6月)",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: 6,
                      })),
                  },
                  {
                    label: "下半年 (7–12月)",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 7,
                        endYear: nowYear,
                        endMonth: 12,
                      })),
                  },
                  {
                    label: "Q1",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 1,
                        endYear: nowYear,
                        endMonth: 3,
                      })),
                  },
                  {
                    label: "Q2",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 4,
                        endYear: nowYear,
                        endMonth: 6,
                      })),
                  },
                  {
                    label: "Q3",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 7,
                        endYear: nowYear,
                        endMonth: 9,
                      })),
                  },
                  {
                    label: "Q4",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: nowYear,
                        startMonth: 10,
                        endYear: nowYear,
                        endMonth: 12,
                      })),
                  },
                  {
                    label: "近 3 個月",
                    action: () => {
                      const startM = nowMonth >= 3 ? nowMonth - 2 : 12 + (nowMonth - 2);
                      const startY = nowMonth >= 3 ? nowYear : nowYear - 1;
                      setDraft((p) => ({
                        ...p,
                        startYear: startY,
                        startMonth: startM,
                        endYear: nowYear,
                        endMonth: nowMonth,
                      }));
                    },
                  },
                  {
                    label: "近 6 個月",
                    action: () => {
                      const startM = nowMonth >= 6 ? nowMonth - 5 : 12 + (nowMonth - 5);
                      const startY = nowMonth >= 6 ? nowYear : nowYear - 1;
                      setDraft((p) => ({
                        ...p,
                        startYear: startY,
                        startMonth: startM,
                        endYear: nowYear,
                        endMonth: nowMonth,
                      }));
                    },
                  },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.action}
                    className="min-h-10 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1 text-xs text-[var(--ink)] active:bg-[var(--paper)]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Year Mode */}
        {draft.mode === "year" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  開始年份
                </span>
                <select
                  aria-label="開始年份"
                  value={draft.startYear}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      startYear: Number(e.target.value),
                    }))
                  }
                  className="mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y} 年
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  結束年份
                </span>
                <select
                  aria-label="結束年份"
                  value={draft.endYear}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      endYear: Number(e.target.value),
                    }))
                  }
                  className="mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 text-sm text-[var(--ink)]"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y} 年
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <p className="text-xs text-[var(--muted)] mb-1.5">常用快捷</p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  {
                    label: "近 3 年",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: Math.max(LEDGER_START_YEAR, nowYear - 2),
                        endYear: nowYear,
                      })),
                  },
                  {
                    label: "近 5 年",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: Math.max(LEDGER_START_YEAR, nowYear - 4),
                        endYear: nowYear,
                      })),
                  },
                  {
                    label: "全部年份",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        startYear: LEDGER_START_YEAR,
                        endYear: endYear,
                      })),
                  },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.action}
                    className="min-h-10 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1 text-xs text-[var(--ink)] active:bg-[var(--paper)]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Date Mode */}
        {draft.mode === "date" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  開始日期
                </span>
                <input
                  type="date"
                  aria-label="開始日期"
                  value={draft.dateFrom}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, dateFrom: e.target.value }))
                  }
                  className="mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 text-xs sm:text-sm text-[var(--ink)]"
                />
              </div>

              <div className="min-w-0">
                <span className="block text-xs font-medium text-[var(--muted)]">
                  結束日期
                </span>
                <input
                  type="date"
                  aria-label="結束日期"
                  value={draft.dateTo}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, dateTo: e.target.value }))
                  }
                  className="mt-1 min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2.5 text-xs sm:text-sm text-[var(--ink)]"
                />
              </div>
            </div>

            <div>
              <p className="text-xs text-[var(--muted)] mb-1.5">常用快捷</p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  {
                    label: "近 30 天",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        dateFrom: daysAgo(29),
                        dateTo: todayStr,
                      })),
                  },
                  {
                    label: "近 90 天",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        dateFrom: daysAgo(89),
                        dateTo: todayStr,
                      })),
                  },
                  {
                    label: "今年至今",
                    action: () =>
                      setDraft((p) => ({
                        ...p,
                        dateFrom: `${nowYear}-01-01`,
                        dateTo: todayStr,
                      })),
                  },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.action}
                    className="min-h-10 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1 text-xs text-[var(--ink)] active:bg-[var(--paper)]"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Submit Button */}
        <div className="pt-2">
          <button
            type="button"
            onClick={handleApply}
            className="flex min-h-12 w-full items-center justify-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] font-semibold shadow-2xs hover:bg-[#D1FAE5] active:scale-[0.99] text-sm transition"
          >
            確定套用
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
