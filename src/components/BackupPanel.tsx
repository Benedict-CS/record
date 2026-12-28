"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import { AutoBackupStatus } from "@/components/backup/AutoBackupStatus";
import { RestorePreview } from "@/components/backup/RestorePreview";
import { useBackupState } from "@/components/backup/useBackupStatus";
import { describeLastBackup } from "@/lib/backup-nudge";
import { backupFilename, downloadJson, safetyBackupFilename } from "@/lib/backup/download";
import {
  createSafetyBackup,
  exportBackup,
  getLastRestoreSnapshot,
  importBackup,
  previewRestore,
  recordBackupDone,
  undoLastRestore,
  type BackupSummary,
  type RestoreMode,
  type RestorePlan,
} from "@/lib/db/backup";
import { importPiggyHistory } from "@/lib/db/piggy-import";
import { isPiggyBackup } from "@/lib/piggy";
import { runSync } from "@/lib/sync/engine";

type Picked = { name: string; text: string };
type Busy = "export" | "read" | "restore" | "undo" | null;

const SECONDARY_BUTTON =
  "inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-4 py-2.5 text-sm font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-[0.99]";

function planKeyOf(mode: RestoreMode, deleteExtras: boolean): string {
  return `${mode}|${deleteExtras}`;
}

function formatShort(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 更多 →「備份」: JSON backup, guarded restore, CSV export. */
export function BackupPanel() {
  const { books } = useBook();
  const { user, configured } = useAuth();
  const confirm = useConfirm();
  const backupState = useBackupState();
  const fileRef = useRef<HTMLInputElement>(null);

  const [picked, setPicked] = useState<Picked | null>(null);
  const [piggy, setPiggy] = useState(false);
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  // The dry run is tagged with the strategy it was computed for; a plan for a
  // different strategy is treated as missing, so 確認還原 stays disabled
  // (「正在比對…」) until the matching plan arrives.
  const [planState, setPlanState] = useState<{ key: string; plan: RestorePlan } | null>(null);
  const [mode, setMode] = useState<RestoreMode>("merge");
  const [deleteExtras, setDeleteExtras] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);

  const plan = planState?.key === planKeyOf(mode, deleteExtras) ? planState.plan : null;
  const signedIn = Boolean(configured && user);
  const lastLabel = describeLastBackup(backupState?.lastAt ?? null);

  useEffect(() => {
    let alive = true;
    void getLastRestoreSnapshot().then((snap) => {
      if (alive) setSnapshotAt(snap?.createdAt ?? null);
    });
    return () => {
      alive = false;
    };
  }, [user?.id]);

  // Recompute the dry run whenever the strategy changes.
  useEffect(() => {
    if (!picked || piggy || !summary) return;
    let alive = true;
    void previewRestore(picked.text, mode, deleteExtras)
      .then((result) => {
        if (alive) setPlanState({ key: planKeyOf(mode, deleteExtras), plan: result.plan });
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : "無法讀取備份檔");
      });
    return () => {
      alive = false;
    };
  }, [picked, piggy, summary, mode, deleteExtras]);

  function resetPick() {
    setPicked(null);
    setPiggy(false);
    setSummary(null);
    setPlanState(null);
    setMode("merge");
    setDeleteExtras(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function onExport() {
    setBusy("export");
    setMessage(null);
    setError(null);
    try {
      downloadJson(backupFilename(), await exportBackup());
      await recordBackupDone();
      setMessage("完整備份已下載，請存到雲端硬碟或電腦等安全的地方。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "匯出失敗，請再試一次。");
    } finally {
      setBusy(null);
    }
  }

  async function onPickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    resetPick();
    setMessage(null);
    setError(null);
    if (!file) return;
    setBusy("read");
    try {
      const text = await file.text();
      setPicked({ name: file.name, text });
      if (isPiggyBackup(text)) {
        setPiggy(true);
        return;
      }
      // Pull the latest cloud rows first (incremental, cheap) so the preview
      // compares against the newest data and merge cannot undo a newer edit.
      if (signedIn) await runSync().catch(() => undefined);
      const result = await previewRestore(text, "merge");
      setSummary(result.summary);
      setPlanState({ key: planKeyOf("merge", false), plan: result.plan });
    } catch (cause) {
      setPicked(null);
      if (fileRef.current) fileRef.current.value = "";
      setError(cause instanceof Error ? cause.message : "無法讀取備份檔");
    } finally {
      setBusy(null);
    }
  }

  async function onConfirmRestore() {
    if (!picked) return;
    if (mode === "restore" && deleteExtras) {
      // Always confirm a destructive restore; recount against the newest
      // local data so the number shown is never stale.
      let deleted = plan?.totals.deleted ?? null;
      try {
        deleted = (await previewRestore(picked.text, mode, deleteExtras)).plan.totals.deleted;
      } catch {
        // Fall back to the last preview's count.
      }
      const ok = await confirm({
        title: deleted ? `刪除 ${deleted} 筆資料？` : "刪除備份裡沒有的資料？",
        message: "備份裡沒有的資料會被刪除，並同步到雲端。還原前會自動備份，之後仍可復原。",
        confirmLabel: "刪除並還原",
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy("restore");
    setMessage(null);
    setError(null);
    try {
      const safety = await createSafetyBackup();
      if (safety) {
        downloadJson(safetyBackupFilename(), safety);
        await recordBackupDone();
      }
      const { plan: done } = await importBackup(picked.text, mode, { deleteExtras });
      const t = done.totals;
      setMessage(
        `已還原：新增 ${t.added} 筆、更新 ${t.updated} 筆${t.deleted ? `、刪除 ${t.deleted} 筆` : ""}${
          done.receiptWrites.length ? `、收據 ${done.receiptWrites.length} 張` : ""
        }。${safety ? "還原前的資料已另存一份。" : ""}`,
      );
      resetPick();
      setSnapshotAt((await getLastRestoreSnapshot())?.createdAt ?? null);
      void runSync();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "還原失敗，資料沒有變動。");
    } finally {
      setBusy(null);
    }
  }

  async function onImportPiggy() {
    if (!picked) return;
    setBusy("restore");
    setMessage(null);
    setError(null);
    try {
      const book = books.find((row) => row.currency === "TWD" && !row.deleted_at) ?? null;
      if (!book) throw new Error("找不到台灣帳本，所以舊帳還沒寫入");
      const result = await importPiggyHistory(book.id, picked.text);
      const span =
        result.firstMonth && result.lastMonth ? `，從 ${result.firstMonth} 到 ${result.lastMonth}` : "";
      const kept = result.skippedMonths.length
        ? `已有紀錄的月份沒有覆寫：${result.skippedMonths.join("、")}。`
        : "";
      setMessage(
        `已寫入 ${result.imported} 筆 2025 年（含）以前的紀錄${span}。2026 的 ${result.skipped2026} 筆沒有匯入。${kept}`,
      );
      resetPick();
      void runSync();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "匯入失敗，請確認檔案。");
    } finally {
      setBusy(null);
    }
  }

  async function onUndo() {
    if (!snapshotAt) return;
    const ok = await confirm({
      title: "復原到上次還原之前？",
      message: `這台裝置會回到 ${formatShort(snapshotAt)} 自動備份時的狀態，之後的變動會被取代。`,
      confirmLabel: "復原",
      destructive: true,
    });
    if (!ok) return;
    setBusy("undo");
    setMessage(null);
    setError(null);
    try {
      const { imported } = await undoLastRestore();
      setSnapshotAt(null);
      setMessage(`已復原（變動 ${imported} 筆）。`);
      void runSync();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "復原失敗");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      id="backup"
      aria-labelledby="backup-heading"
      className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4"
    >
      <div>
        <h2 id="backup-heading" className="text-sm font-semibold text-[var(--ink)]">
          備份與還原
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
          {signedIn
            ? "已登入：資料會自動同步到雲端。備份檔是另外一份由你自己保管的副本。"
            : "目前未登入：資料只存在這台裝置，建議定期下載備份。登入後也會同步到雲端。"}
        </p>
        <p className="mt-1.5 text-xs text-[var(--ink)]">
          上次自己下載：
          <span className={lastLabel ? "font-medium" : "font-medium text-rose-700"}>
            {lastLabel ?? "還沒下載過"}
          </span>
        </p>
      </div>

      {signedIn && user ? <AutoBackupStatus key={user.id} /> : null}

      <div className="space-y-2">
        <button
          type="button"
          onClick={() => void onExport()}
          disabled={busy !== null}
          className="min-h-11 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-50"
        >
          {busy === "export" ? "正在匯出…" : "下載完整備份（JSON）"}
        </button>
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">
          包含所有帳本、帳戶、分類、交易、預算、範本、資產、每月固定、股票交易，以及尚未上傳的收據照片。離線也能下載。
        </p>
      </div>

      <div className="space-y-2 border-t border-[var(--line)] pt-3">
        <label className={`${SECONDARY_BUTTON} ${busy ? "pointer-events-none opacity-50" : ""}`}>
          {busy === "read" ? "正在讀取…" : "從備份還原"}
          <input
            ref={fileRef}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            onChange={(event) => void onPickFile(event)}
            className="sr-only"
          />
        </label>
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">
          選擇記帳本的 .json 備份檔（也可選豬豬記帳的備份）。會先顯示內容與影響，確認後才寫入。
        </p>

        {picked && piggy ? (
          <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
            <p className="text-xs leading-relaxed text-[var(--muted)]">
              這是豬豬記帳的備份。只寫進台灣帳本的現金帳戶，2026 整年不匯入。某一個月已經有紀錄時，那一個月整月跳過。
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={resetPick}
                className="min-h-11 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-sm font-medium text-[#556377] shadow-2xs transition hover:text-[#0F172A] active:scale-95"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void onImportPiggy()}
                disabled={busy !== null}
                className="min-h-11 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-sm font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50"
              >
                {busy === "restore" ? "正在匯入…" : "匯入 2025 以前"}
              </button>
            </div>
          </div>
        ) : null}

        {picked && summary ? (
          <RestorePreview
            fileName={picked.name}
            summary={summary}
            plan={plan}
            mode={mode}
            deleteExtras={deleteExtras}
            busy={busy === "restore"}
            onModeChange={(next) => {
              setMode(next);
              setPlanState(null);
              if (next === "merge") setDeleteExtras(false);
            }}
            onDeleteExtrasChange={(next) => {
              setDeleteExtras(next);
              setPlanState(null);
            }}
            onCancel={resetPick}
            onConfirm={() => void onConfirmRestore()}
          />
        ) : null}

        {snapshotAt && !picked ? (
          <button
            type="button"
            onClick={() => void onUndo()}
            disabled={busy !== null}
            className="inline-flex min-h-11 items-center text-xs text-[#556377] underline-offset-2 hover:text-[#0F172A] hover:underline disabled:opacity-50"
          >
            {busy === "undo" ? "正在復原…" : `復原上一次還原（回到 ${formatShort(snapshotAt)} 之前）`}
          </button>
        ) : null}
      </div>

      {message ? (
        <p role="status" className="text-xs leading-relaxed text-[var(--accent)]">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs leading-relaxed text-rose-600">
          {error}
        </p>
      ) : null}

      <div className="border-t border-[var(--line)] pt-3">
        <ExportCsvButton bare />
      </div>
    </section>
  );
}
