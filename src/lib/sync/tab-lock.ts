/**
 * Run `fn` while holding a Web Lock shared by every tab of this origin, so two
 * open tabs (or a tab plus the installed PWA) do not run the same job at once.
 *
 * Browsers without `navigator.locks` (old Safari, insecure origins) just run
 * `fn`. If the lock cannot be acquired within `waitMs` (another tab is stuck),
 * `fn` runs anyway rather than never. Use withTabLockOrSkip when running
 * without the lock is worse than skipping a turn.
 */
export async function withTabLock<T>(
  name: string,
  fn: () => Promise<T>,
  waitMs = 60_000,
): Promise<T> {
  const result = await requestTabLock(name, fn, { waitMs, onTimeout: "run" });
  // "run" mode never skips.
  return (result as { ran: true; value: T }).value;
}

/**
 * Like withTabLock, but when the lock is still held by another tab after
 * `waitMs` (or `abort` fires while waiting), `fn` is not run and the call
 * resolves with `{ ran: false }`. The other tab is doing the job already.
 */
export async function withTabLockOrSkip<T>(
  name: string,
  fn: () => Promise<T>,
  options: { waitMs?: number; abort?: AbortSignal } = {},
): Promise<{ ran: true; value: T } | { ran: false }> {
  return requestTabLock(name, fn, {
    waitMs: options.waitMs ?? 60_000,
    onTimeout: "skip",
    abort: options.abort,
  });
}

async function requestTabLock<T>(
  name: string,
  fn: () => Promise<T>,
  options: { waitMs: number; onTimeout: "run" | "skip"; abort?: AbortSignal },
): Promise<{ ran: true; value: T } | { ran: false }> {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks || typeof locks.request !== "function") {
    return { ran: true, value: await fn() };
  }
  if (options.abort?.aborted) {
    if (options.onTimeout === "skip") return { ran: false };
    return { ran: true, value: await fn() };
  }

  // Own timer rather than AbortSignal.timeout, which older browsers lack;
  // without any signal the wait could last forever.
  let controller: AbortController | undefined;
  try {
    controller = new AbortController();
  } catch {
    controller = undefined;
  }
  let timedOut = false;
  const timer = controller
    ? setTimeout(() => {
        timedOut = true;
        controller?.abort();
      }, options.waitMs)
    : undefined;
  const onExternalAbort = () => controller?.abort();
  options.abort?.addEventListener("abort", onExternalAbort);

  let started = false;
  try {
    const value = (await locks.request(
      name,
      controller ? { signal: controller.signal } : {},
      async () => {
        started = true;
        if (timer) clearTimeout(timer);
        return fn();
      },
    )) as T;
    return { ran: true, value };
  } catch (error) {
    // Errors thrown by fn itself must surface.
    if (started) throw error;
    const waitGaveUp = timedOut || Boolean(options.abort?.aborted);
    if (waitGaveUp && options.onTimeout === "skip") return { ran: false };
    // Any other lock failure (or a timeout in "run" mode) runs without it.
    return { ran: true, value: await fn() };
  } finally {
    if (timer) clearTimeout(timer);
    options.abort?.removeEventListener("abort", onExternalAbort);
  }
}
