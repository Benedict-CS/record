import { latestBackupDate, parseAppDates, type AutoBackupStatus } from "@/lib/backup/status";
import { blobStore } from "@/lib/backup/weekly";

async function otherApps() {
  try {
    const upstream = await fetch(process.env.APPS_BACKUP_STATUS_URL!, {
      cache: "no-store",
      signal: AbortSignal.timeout(6_000),
    });
    return upstream.ok ? parseAppDates(await upstream.json()) : null;
  } catch {
    return null;
  }
}

/** The owner of the other apps: APPS_OWNER_ID is at least the first 8 characters of the user id. */
export function isAppsOwner(userId: string): boolean {
  const ownerId = process.env.APPS_OWNER_ID ?? "";
  return Boolean(process.env.APPS_BACKUP_STATUS_URL) && ownerId.length >= 8 && userId.startsWith(ownerId);
}

/** Server only: when the weekly backup last saved this account (and the owner's other apps). */
export async function readBackupStatus(userId: string): Promise<AutoBackupStatus> {
  const [paths, apps] = await Promise.all([
    blobStore().then((store) => store.list("record/")),
    isAppsOwner(userId) ? otherApps() : undefined,
  ]);
  return { record: latestBackupDate(paths, userId), apps };
}
