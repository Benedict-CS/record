/**
 * Run `fn` while holding a Web Lock shared by every tab of this origin, so two
 * open tabs (or a tab plus the installed PWA) do not run the same job at once.
 *
 * Browsers without `navigator.locks` (old Safari, insecure origins) just run
 * `fn`. If the lock cannot be acquired within `waitMs` (another tab is stuck),
 * `fn` runs anyway rather than never.
 */
export async function withTabLock<T>(
  name: string,
  fn: () => Promise<T>,
  waitMs = 60_000,
): Promise<T> {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks || typeof locks.request !== "function") return fn();

  let started = false;
  let signal: AbortSignal | undefined;
  try {
    signal =
      typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
        ? AbortSignal.timeout(waitMs)
        : undefined;
  } catch {
    signal = undefined;
  }
  try {
    return (await locks.request(name, signal ? { signal } : {}, async () => {
      started = true;
      return fn();
    })) as T;
  } catch (error) {
    // Errors thrown by fn itself must surface; only lock failures fall back.
    if (started) throw error;
    return fn();
  }
}
