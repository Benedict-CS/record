import { safeStorage } from "@/lib/safe-storage";
/**
 * Backup reminder. Everything lives in localStorage on this device:
 *  - when the last full JSON backup was downloaded,
 *  - how many transactions existed then (a cheap "new records" counter),
 *  - a snooze set by ×.
 * The card shows at most once a month, or sooner only after a burst of new
 * records, and never for an empty ledger — a nudge, not a nag.
 */

const LAST_AT_KEY = "ledger:backup-last-at";
const COUNT_AT_KEY = "ledger:backup-count-at";
const SNOOZE_KEY = "ledger:backup-snooze-until";
/** Pre-2026-12 key: YYYY-MM of the last download *or* dismiss. */
const LEGACY_DONE_KEY = "ledger:backup-done-month";

const DAY_MS = 24 * 60 * 60 * 1000;
export const REMIND_AFTER_DAYS = 30;
export const BURST_RECORDS = 100;
export const BURST_MIN_DAYS = 7;
export const FIRST_BACKUP_RECORDS = 20;
export const SNOOZE_DAYS = 14;

export interface BackupState {
  /** ISO time of the last full backup download, null if never. */
  lastAt: string | null;
  /** Transaction count at that time, null if unknown. */
  countAt: number | null;
  /** ISO time until which the card stays hidden. */
  snoozeUntil: string | null;
}

type Listener = () => void;
const listeners = new Set<Listener>();

/** YYYY-MM in the user's local calendar. */
export function backupMonthKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}`;
}

function isBrowser() {
  return typeof window !== "undefined";
}

function read(key: string): string | null {
  if (!isBrowser()) return null;
  try {
    return safeStorage.get(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    safeStorage.set(key, value);
  } catch {
    // Storage blocked: the reminder simply shows again next time.
  }
}

/** Parse stored values; the legacy month key counts as "backed up that month". */
export function readBackupState(get: (key: string) => string | null): BackupState {
  let lastAt = get(LAST_AT_KEY);
  if (lastAt && !Number.isFinite(Date.parse(lastAt))) lastAt = null;
  let snoozeUntil = get(SNOOZE_KEY);
  if (snoozeUntil && !Number.isFinite(Date.parse(snoozeUntil))) snoozeUntil = null;
  if (!lastAt) {
    const legacy = get(LEGACY_DONE_KEY);
    const match = legacy?.match(/^(\d{4})-(\d{2})$/);
    if (match) {
      // Could have been a dismiss; treat as a backup on the 1st of that month.
      lastAt = new Date(Number(match[1]), Number(match[2]) - 1, 1).toISOString();
    }
  }
  const countRaw = get(COUNT_AT_KEY);
  const count = countRaw == null ? NaN : Number(countRaw);
  return { lastAt, countAt: Number.isFinite(count) ? count : null, snoozeUntil };
}

/**
 * Pure rule. `state` null = server render, `recordCount` null = not loaded
 * yet; both stay hidden.
 */
export function shouldRemindBackup(
  state: BackupState | null,
  recordCount: number | null,
  now: Date = new Date(),
): boolean {
  if (!state || recordCount == null) return false;
  if (state.snoozeUntil && Date.parse(state.snoozeUntil) > now.getTime()) return false;
  if (!state.lastAt) return recordCount >= FIRST_BACKUP_RECORDS;
  const days = (now.getTime() - Date.parse(state.lastAt)) / DAY_MS;
  // Unknown baseline (legacy key): assume something changed.
  const newSince = state.countAt == null ? 1 : recordCount - state.countAt;
  if (newSince <= 0) return false; // nothing new since the last file
  if (days >= REMIND_AFTER_DAYS) return true;
  return newSince >= BURST_RECORDS && days >= BURST_MIN_DAYS;
}

/** 「今天」「3 天前」「2026/11/02」or null if never. */
export function describeLastBackup(lastAt: string | null, now: Date = new Date()): string | null {
  if (!lastAt) return null;
  const at = new Date(lastAt);
  if (!Number.isFinite(at.getTime())) return null;
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(at)) / DAY_MS);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  const mm = String(at.getMonth() + 1).padStart(2, "0");
  const dd = String(at.getDate()).padStart(2, "0");
  return `${at.getFullYear()}/${mm}/${dd}`;
}

function notify() {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

/** Call after a full JSON backup was downloaded. */
export function markBackupDone(now: Date = new Date(), recordCount?: number): void {
  if (!isBrowser()) return;
  write(LAST_AT_KEY, now.toISOString());
  if (typeof recordCount === "number") write(COUNT_AT_KEY, String(recordCount));
  write(LEGACY_DONE_KEY, backupMonthKey(now));
  notify();
}

/** × on the card: quiet for SNOOZE_DAYS. */
export function snoozeBackupReminder(now: Date = new Date()): void {
  if (!isBrowser()) return;
  write(SNOOZE_KEY, new Date(now.getTime() + SNOOZE_DAYS * DAY_MS).toISOString());
  notify();
}

let snapshot: string | null = null;

function onStorage(event: StorageEvent) {
  if (
    event.key === null ||
    event.key === LAST_AT_KEY ||
    event.key === COUNT_AT_KEY ||
    event.key === SNOOZE_KEY ||
    event.key === LEGACY_DONE_KEY
  ) {
    notify();
  }
}

export function subscribeBackupDone(listener: Listener): () => void {
  listeners.add(listener);
  if (isBrowser() && listeners.size === 1) {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (isBrowser() && listeners.size === 0) {
      window.removeEventListener("storage", onStorage);
    }
  };
}

/** Stable string snapshot for useSyncExternalStore; parse with parseBackupSnapshot. */
export function getBackupDoneSnapshot(): string {
  if (snapshot == null) snapshot = JSON.stringify(readBackupState(read));
  return snapshot;
}

export function getBackupDoneServerSnapshot(): null {
  return null;
}

export function parseBackupSnapshot(value: string | null): BackupState | null {
  if (value == null) return null;
  try {
    return JSON.parse(value) as BackupState;
  } catch {
    return null;
  }
}
