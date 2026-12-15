"use client";

import type { BackupSummary, RestoreMode, RestorePlan } from "@/lib/db/backup";
import { BACKUP_TABLES, TABLE_LABELS } from "@/lib/backup/format";

function formatStamp(iso: string | null): string {
  if (!iso) return "未知";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "未知";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MODE_OPTIONS: { value: RestoreMode; label: string; hint: string }[] = [
  {
    value: "merge",
    label: "合併（建議）",
    hint: "補回這台裝置沒有的資料；同一筆兩邊都有時，保留比較新的版本。不會刪除任何東西。",
  },
  {
    value: "restore",
    label: "以備份為準",
    hint: "備份裡的每一筆都改回備份當時的內容（之後的修改會被蓋掉，也會同步到雲端）。備份之後新增的紀錄預設保留。",
  },
];

export function RestorePreview({
  fileName,
  summary,
  plan,
  mode,
  deleteExtras,
  busy,
  onModeChange,
  onDeleteExtrasChange,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  summary: BackupSummary;
  plan: RestorePlan | null;
  mode: RestoreMode;
  deleteExtras: boolean;
  busy: boolean;
  onModeChange: (mode: RestoreMode) => void;
  onDeleteExtrasChange: (value: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const counts = [...BACKUP_TABLES, "receipts" as const]
    .map((key) => [key, summary.counts[key]] as const)
    .filter(([, n]) => typeof n === "number" && n > 0);
  const totals = plan?.totals;
  const nothingToDo =
    plan !== null &&
    totals !== undefined &&
    totals.added + totals.updated + totals.deleted === 0 &&
    plan.receiptWrites.length === 0;

  return (
    <div className="space-y-3 rounded-xl border border-[#BFDBFE] bg-[#F8FBFF] p-3">
      <div>
        <p className="break-all text-sm font-semibold text-[var(--ink)]">{fileName}</p>
        <p className="mt-0.5 text-xs text-[var(--muted)]">
          備份時間 {formatStamp(summary.exportedAt)}
          {summary.firstDate && summary.lastDate
            ? ` · 紀錄 ${summary.firstDate.replaceAll("-", "/")} – ${summary.lastDate.replaceAll("-", "/")}`
            : ""}
        </p>
      </div>

      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-[var(--ink)]">
        {counts.length ? (
          counts.map(([key, n]) => (
            <li key={key} className="flex justify-between gap-2">
              <span className="text-[var(--muted)]">{TABLE_LABELS[key]}</span>
              <span className="tabular-nums">{n}</span>
            </li>
          ))
        ) : (
          <li className="col-span-2 text-[var(--muted)]">這個備份檔沒有任何資料。</li>
        )}
      </ul>
      {summary.missingTables.length ? (
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          舊版備份，沒有{summary.missingTables.map((k) => TABLE_LABELS[k]).join("、")}；這些資料會維持原狀。
        </p>
      ) : null}

      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs text-[var(--muted)]">還原方式</legend>
        {MODE_OPTIONS.map((option) => (
          <label
            key={option.value}
            className={[
              "flex min-h-11 items-start gap-2.5 rounded-lg border bg-white px-3 py-2",
              mode === option.value ? "border-[#93C5FD]" : "border-[var(--line)]",
            ].join(" ")}
          >
            <input
              type="radio"
              name="backup-restore-mode"
              value={option.value}
              checked={mode === option.value}
              onChange={() => onModeChange(option.value)}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
            <span className="min-w-0">
              <span className="block text-sm text-[var(--ink)]">{option.label}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-[var(--muted)]">
                {option.hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === "restore" && totals && totals.localOnly > 0 ? (
        <label className="flex min-h-11 items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2">
          <input
            type="checkbox"
            checked={deleteExtras}
            onChange={(event) => onDeleteExtrasChange(event.target.checked)}
            className="mt-1 h-4 w-4 shrink-0 accent-rose-600"
          />
          <span className="text-xs leading-relaxed text-rose-800">
            同時刪除備份裡沒有的 {totals.localOnly} 筆資料（多半是備份之後新增的）。
          </span>
        </label>
      ) : null}

      {totals ? (
        <p className="rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-xs leading-relaxed text-[var(--ink)]">
          {nothingToDo ? (
            "這台裝置已經有備份裡的所有內容，不需要還原。"
          ) : (
            <>
              會新增 <b>{totals.added}</b> 筆、更新 <b>{totals.updated}</b> 筆
              {totals.deleted ? (
                <>
                  、刪除 <b className="text-rose-700">{totals.deleted}</b> 筆
                </>
              ) : null}
              {plan && plan.receiptWrites.length ? `、補回 ${plan.receiptWrites.length} 張收據照片` : ""}。
              {mode === "merge" && totals.keptLocal
                ? ` 這台裝置上比較新的 ${totals.keptLocal} 筆保留不動。`
                : ""}
              {!deleteExtras && totals.localOnly ? ` 備份之後新增的 ${totals.localOnly} 筆保留。` : ""}
            </>
          )}
        </p>
      ) : (
        <p className="text-xs text-[var(--muted)]">正在比對…</p>
      )}

      <p className="text-xs leading-relaxed text-[var(--muted)]">
        按下還原前，會先自動下載一份目前資料的備份，並在這台裝置保留一份，可隨時復原。
      </p>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="min-h-11 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-sm font-medium text-[#64748B] shadow-2xs transition hover:text-[#0F172A] active:scale-95 disabled:opacity-50"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || !plan || nothingToDo}
          className={
            deleteExtras && mode === "restore"
              ? "min-h-11 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-semibold text-rose-700 shadow-2xs transition hover:bg-rose-100 active:scale-95 disabled:opacity-50"
              : "min-h-11 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-sm font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50"
          }
        >
          {busy ? "正在還原…" : "確認還原"}
        </button>
      </div>
    </div>
  );
}
