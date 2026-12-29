"use client";

import { useState } from "react";
import { shouldRemindBackup, snoozeBackupReminder } from "@/lib/backup-nudge";
import { backupFilename, downloadJson } from "@/lib/backup/download";
import { exportBackup, recordBackupDone } from "@/lib/db/backup";
import { useBackupState, useRecordCount } from "@/components/backup/useBackupStatus";

/**
 * Small Home card: shows when the last full backup is a month old (and there
 * is something new), or after a burst of new records. × snoozes two weeks.
 */
export function BackupNudge() {
  const state = useBackupState();
  const count = useRecordCount(state?.lastAt ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!shouldRemindBackup(state, count)) return null;

  async function onDownload() {
    setBusy(true);
    setError(null);
    try {
      downloadJson(backupFilename(), await exportBackup());
      await recordBackupDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "匯出失敗，請再試一次。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="備份提醒"
      className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-2.5"
    >
      <p className={`min-w-0 flex-1 truncate text-sm ${error ? "text-rose-700" : "text-[var(--ink)]"}`}>
        {error ?? (state?.lastAt ? "該備份了" : "還沒備份過")}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void onDownload()}
        className="inline-flex min-h-10 shrink-0 items-center rounded-xl px-2 text-sm font-semibold text-[var(--accent)] disabled:opacity-60"
      >
        {busy ? "下載中…" : "下載備份"}
      </button>
      <button
        type="button"
        onClick={() => snoozeBackupReminder()}
        aria-label="兩週後再提醒"
        className="tap-area inline-flex min-h-10 shrink-0 items-center rounded-xl px-2 text-sm text-[var(--muted)]"
      >
        ×
      </button>
    </section>
  );
}
