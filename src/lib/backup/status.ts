/** When each app's weekly automatic backup last left a file. Dates only. */
export type AppBackupDates = Partial<Record<"sleep" | "health" | "workout", string | null>>;

export interface AutoBackupStatus {
  /** YYYY-MM-DD of this account's newest file, null = none yet. */
  record: string | null;
  /** The owner's other apps; absent for everyone else, null = could not be read. */
  apps?: AppBackupDates | null;
}

/** Backups run weekly; one day of slack before calling it late. */
export const LATE_AFTER_DAYS = 8;

/** This account's own files, all in `record/<name>-<first 8 of id>/`. */
export function backupsOf(paths: readonly string[], userId: string): { path: string; date: string }[] {
  const id = userId.slice(0, 8);
  if (id.length < 8) return [];
  return paths.flatMap((path) => {
    const match = /^record\/[^/]+-([^/-]{8})\/backup-(\d{4}-\d{2}-\d{2})\.json$/.exec(path);
    return match && match[1] === id ? [{ path, date: match[2] }] : [];
  });
}

/** Date of this account's newest backup. */
export function latestBackupDate(paths: readonly string[], userId: string): string | null {
  return backupsOf(paths, userId).map((file) => file.date).sort().at(-1) ?? null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The workout app's answer, reduced to known names and real dates. */
export function parseAppDates(body: unknown): AppBackupDates | null {
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  const date = (value: unknown) => (typeof value === "string" && ISO_DATE.test(value) ? value : null);
  return { sleep: date(row.sleep), health: date(row.health), workout: date(row.workout) };
}

const APP_NAMES = { record: "記帳本", sleep: "睡眠", health: "健康", workout: "健身" } as const;

/**
 * One line per app whose weekly backup is late or cannot be found.
 * Empty = everything is fine.
 */
export function backupProblems(status: AutoBackupStatus | null, today: string): string[] {
  if (!status) return ["查不到備份狀態，請打開備份頁看看"];
  const line = (name: string, date: string | null | undefined) =>
    !date
      ? [`${name}：查不到備份`]
      : isBackupLate(date, today)
        ? [`${name}：最後一次是 ${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`]
        : [];
  const { record, apps } = status;
  return [
    ...line(APP_NAMES.record, record),
    ...(apps === undefined
      ? []
      : apps === null
        ? ["睡眠、健康、健身：查不到備份狀態"]
        : (["sleep", "health", "workout"] as const).flatMap((key) => line(APP_NAMES[key], apps[key]))),
  ];
}

export function isBackupLate(date: string, today: string): boolean {
  return (Date.parse(today) - Date.parse(date)) / 86_400_000 > LATE_AFTER_DAYS;
}
