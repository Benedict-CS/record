"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getBackupDoneServerSnapshot,
  getBackupDoneSnapshot,
  parseBackupSnapshot,
  subscribeBackupDone,
  type BackupState,
} from "@/lib/backup-nudge";
import { countTransactions } from "@/lib/db/backup";

/** Last-backup state from localStorage (null during SSR). */
export function useBackupState(): BackupState | null {
  const raw = useSyncExternalStore(
    subscribeBackupDone,
    getBackupDoneSnapshot,
    getBackupDoneServerSnapshot,
  );
  return parseBackupSnapshot(raw);
}

/** One-shot transaction count (refreshed when the backup state changes). */
export function useRecordCount(refreshKey: unknown): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void countTransactions().then((value) => {
      if (alive) setCount(value);
    });
    return () => {
      alive = false;
    };
  }, [refreshKey]);
  return count;
}
