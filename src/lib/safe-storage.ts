/**
 * localStorage that never throws: private mode, blocked cookies or a full
 * quota make the real calls throw, and a throw inside sync or a render would
 * take the page down. A failed write just means the value is not remembered.
 */
function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export const safeStorage = {
  get(key: string): string | null {
    try {
      return store()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      store()?.setItem(key, value);
      return store() !== null;
    } catch {
      return false;
    }
  },
  remove(key: string): void {
    try {
      store()?.removeItem(key);
    } catch {
      // Nothing to clean up if storage is unavailable.
    }
  },
};
