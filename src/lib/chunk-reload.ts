/**
 * After a release, a tab still running the old build asks for script files
 * that no longer exist. Loading the page again fetches the new build.
 */
/** Holds "<time of the last automatic reload> <how many within a minute>". Shared with start-reload.ts. */
export const RELOAD_KEY = "record:chunk-reload-at";
/** A second failure this soon means reloading does not help. */
const RETRY_AFTER_MS = 10 * 60 * 1000;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "ChunkLoadError" ||
    /Loading (CSS )?chunk .+ failed|dynamically imported module|Importing a module script failed/i.test(
      error.message,
    )
  );
}

type GuardStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Whether to reload by itself now. Records the attempt, so a chunk that stays
 * missing cannot cause a reload loop; without working storage it never reloads.
 */
export function claimChunkReload(
  error: unknown,
  getStorage: () => GuardStorage = () => window.sessionStorage,
  now = Date.now(),
): boolean {
  if (!isChunkLoadError(error)) return false;
  try {
    const storage = getStorage();
    const last = Number((storage.getItem(RELOAD_KEY) ?? "0").split(" ")[0]);
    if (last > 0 && now - last < RETRY_AFTER_MS) return false;
    storage.setItem(RELOAD_KEY, `${now} 1`);
    return storage.getItem(RELOAD_KEY) === `${now} 1`;
  } catch {
    return false;
  }
}
