/**
 * Custom Record service-worker hooks (compiled into the generated SW).
 *
 * Periodic Background Sync is best-effort on installed Chromium PWAs and is
 * not an exact daily alarm. iOS never runs this event.
 */

const CLOCK_DB = "ledger_reminder";
const CLOCK_STORE = "clock";
const CLOCK_KEY = "current";
const REMINDER_TAG = "ledger-daily-reminder";
const REMINDER_TITLE = "今天記了沒";
const REMINDER_BODY = "花十秒補上今天的花費。";
const REMINDER_URL = "/#quick-add";

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function minutesOfTime(time) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? ""));
  if (!match) return 21 * 60;
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return hours * 60 + minutes;
}

function reminderShouldNotify(clock, now) {
  if (!clock || clock.enabled !== true) return false;
  const today = localDateKey(now);
  if (clock.lastEntryDate === today) return false;
  if (clock.dismissedOn === today) return false;
  if (clock.notifiedOn === today) return false;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return nowMinutes >= minutesOfTime(clock.time);
}

function openClockDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CLOCK_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CLOCK_STORE)) {
        db.createObjectStore(CLOCK_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("clock db"));
  });
}

async function readClock() {
  const db = await openClockDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db
        .transaction(CLOCK_STORE, "readonly")
        .objectStore(CLOCK_STORE)
        .get(CLOCK_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function writeClock(clock) {
  const db = await openClockDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db
        .transaction(CLOCK_STORE, "readwrite")
        .objectStore(CLOCK_STORE)
        .put(clock, CLOCK_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function maybeNotifyFromClock() {
  const clock = await readClock();
  const now = new Date();
  if (!reminderShouldNotify(clock, now)) return;
  await self.registration.showNotification(REMINDER_TITLE, {
    body: REMINDER_BODY,
    tag: REMINDER_TAG,
    icon: "/icons/icon-192.png",
    data: { url: REMINDER_URL },
  });
  await writeClock({ ...clock, notifiedOn: localDateKey(now) });
}

self.addEventListener("periodicsync", (event) => {
  if (event.tag === REMINDER_TAG) {
    event.waitUntil(maybeNotifyFromClock());
  }
});

/** The reminder clock must know the push already told the user today. */
async function markNotifiedToday() {
  const clock = await readClock();
  if (!clock) return;
  await writeClock({ ...clock, notifiedOn: localDateKey(new Date()) });
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = (event.data && event.data.json()) || {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const tag = payload.tag || REMINDER_TAG;
  event.waitUntil(
    self.registration
      .showNotification(payload.title || REMINDER_TITLE, {
        body: payload.body || REMINDER_BODY,
        tag,
        // Yesterday's unread notification has the same tag: alert again
        // instead of swapping its text silently.
        renotify: true,
        icon: "/icons/icon-192.png",
        data: { url: payload.url || REMINDER_URL },
      })
      .then(() => (tag === REMINDER_TAG ? markNotifiedToday().catch(() => undefined) : undefined)),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || REMINDER_URL,
    self.location.origin,
  ).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const client =
        windows.find((item) => item.focused) ||
        windows.find((item) => item.visibilityState === "visible") ||
        windows[0];
      if (!client) return self.clients.openWindow ? self.clients.openWindow(target) : undefined;
      // Already there: a reload would only throw away what is on screen.
      if (client.url === target || !client.navigate) return client.focus();
      // navigate() rejects for a window this worker does not control.
      const next = await client.navigate(target).catch(() => null);
      return (next || client).focus();
    })(),
  );
});

/* ------------------------------------------------------------------ *
 * Offline copies of the main pages
 *
 * Page HTML names the script files of its own build. When a new worker
 * activates, workbox drops the old build's scripts, so HTML cached by the
 * old build would open as a blank page offline. Each new worker therefore
 * downloads the main pages while installing and swaps them in when it takes
 * over. One request per page per release, all static files from the CDN.
 * ------------------------------------------------------------------ */

const PAGES_CACHE = "pages";
const NEXT_PAGES_CACHE = "pages-next";
/** Caches that can hold HTML / RSC of the previous build, or old API answers. */
const STALE_CACHES = [PAGES_CACHE, "pages-rsc", "pages-rsc-prefetch", "start-url", "apis"];
const SHELL_PAGES = [
  "/",
  "/calendar",
  "/holdings",
  "/reports",
  "/more",
  "/today",
  "/pending",
  "/search",
  "/budgets",
  "/recurring",
  "/categories",
  "/settings",
  "/notifications",
  "/backup",
];

async function downloadShellPages() {
  await caches.delete(NEXT_PAGES_CACHE);
  const cache = await caches.open(NEXT_PAGES_CACHE);
  await Promise.all(
    SHELL_PAGES.map(async (path) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(path, { cache: "no-cache", signal: controller.signal });
        if (response.ok && !response.redirected) await cache.put(path, response);
      } catch {
        // Offline copy missing for this page only; a visit stores it later.
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

async function swapShellPages() {
  await Promise.all(STALE_CACHES.map((name) => caches.delete(name)));
  const next = await caches.open(NEXT_PAGES_CACHE);
  const pages = await caches.open(PAGES_CACHE);
  for (const request of await next.keys()) {
    const response = await next.match(request);
    if (response) await pages.put(request, response);
  }
  await caches.delete(NEXT_PAGES_CACHE);
}

// Neither step may block the update itself.
self.addEventListener("install", (event) => {
  event.waitUntil(downloadShellPages().catch(() => undefined));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(swapShellPages().catch(() => undefined));
});
