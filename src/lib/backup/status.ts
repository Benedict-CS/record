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

/** Newest backup date in this account's folder (`record/<name>-<first 8 of id>/`). */
export function latestBackupDate(paths: readonly string[], userId: string): string | null {
  const id = userId.slice(0, 8);
  if (id.length < 8) return null;
  const dates = paths.flatMap((path) => {
    const match = /^record\/[^/]+-([^/-]{8})\/backup-(\d{4}-\d{2}-\d{2})\.json$/.exec(path);
    return match && match[1] === id ? [match[2]] : [];
  });
  return dates.sort().at(-1) ?? null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The workout app's answer, reduced to known names and real dates. */
export function parseAppDates(body: unknown): AppBackupDates | null {
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  const date = (value: unknown) => (typeof value === "string" && ISO_DATE.test(value) ? value : null);
  return { sleep: date(row.sleep), health: date(row.health), workout: date(row.workout) };
}

export function isBackupLate(date: string, today: string): boolean {
  return (Date.parse(today) - Date.parse(date)) / 86_400_000 > LATE_AFTER_DAYS;
}
