/** Runs worker/index.js in a sandbox with fake service-worker globals. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DIGEST_TAG, EVENING_TAG } from "./dispatch";

type Handler = (event: Record<string, unknown>) => void;
type Client = { url: string; focused?: boolean; visibilityState?: string; navigate?: (url: string) => Promise<unknown>; focus: () => string };

const source = readFileSync(path.join(process.cwd(), "worker/index.js"), "utf8");

function boot(options: { windows?: Client[]; fetch?: (path: string) => Promise<Response>; caches?: Record<string, Record<string, string>> } = {}) {
  const handlers = new Map<string, Handler>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const store = new Map(Object.entries(options.caches ?? {}).map(([name, rows]) => [
    name, new Map(Object.entries(rows).map(([url, body]) => [url, new Response(body)])),
  ]));
  const sandbox = {
    URL, AbortController, setTimeout, clearTimeout, Promise, Date,
    // No IndexedDB here: the reminder clock is best effort and must not break a push.
    indexedDB: { open: () => { throw new Error("blocked"); } },
    fetch: options.fetch ?? (async (p: string) => new Response(`new ${p}`)),
    caches: {
      delete: async (name: string) => store.delete(name),
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        const cache = store.get(name)!;
        return {
          put: async (key: string, value: Response) => void cache.set(key, value),
          match: async (key: string) => cache.get(key),
          keys: async () => [...cache.keys()],
        };
      },
    },
    self: {
      location: { origin: "https://app.test" },
      addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
      registration: { showNotification: async (title: string, opts: Record<string, unknown>) => void shown.push({ title, options: opts }) },
      clients: { matchAll: async () => options.windows ?? [], openWindow: async (url: string) => opened.push(url) },
    },
  };
  vm.runInNewContext(source, sandbox);
  const fire = async (type: string, event: Record<string, unknown> = {}) => {
    let work: unknown;
    handlers.get(type)!({ ...event, waitUntil: (promise: unknown) => { work = promise; } });
    return work;
  };
  return { fire, shown, opened, store };
}

const push = (payload: unknown) => ({ data: { json: () => payload, text: () => String(payload) } });
const click = (url: string) => ({ notification: { close() {}, data: { url } } });

async function main() {
  // Morning and evening pushes keep separate notifications.
  {
    const sw = boot();
    await sw.fire("push", push({ title: "早", body: "b", url: "/", tag: DIGEST_TAG }));
    await sw.fire("push", push({ title: "晚", body: "b", url: "/#quick-add", tag: EVENING_TAG }));
    await sw.fire("push", push(null));
    assert.deepEqual(sw.shown.map((n) => n.options.tag), [DIGEST_TAG, EVENING_TAG, EVENING_TAG]);
    assert.ok(sw.shown.every((n) => n.options.renotify === true));
    assert.equal(sw.shown[2].title, "今天記了沒");
  }

  // Click: the visible window, no reload when it already shows the target.
  {
    const log: string[] = [];
    const client = (url: string, extra: Partial<Client> = {}): Client => ({
      url, focus: () => { log.push(`focus ${url}`); return url; },
      navigate: async (to) => { log.push(`navigate ${to}`); return null; }, ...extra,
    });
    await boot({ windows: [client("https://app.test/reports"), client("https://app.test/", { visibilityState: "visible" })] }).fire("notificationclick", click("/"));
    assert.deepEqual(log, ["focus https://app.test/"]);
    log.length = 0;
    await boot({ windows: [client("https://app.test/reports", { navigate: async () => { throw new TypeError("uncontrolled"); } })] }).fire("notificationclick", click("/"));
    assert.deepEqual(log, ["focus https://app.test/reports"]);
    const none = boot();
    await none.fire("notificationclick", click("/"));
    assert.deepEqual(none.opened, ["https://app.test/"]);
  }

  // A release replaces every stored page and drops the previous build's copies.
  {
    const sw = boot({
      caches: { pages: { "/": "old /", "/accounts/1": "old" }, "pages-rsc": { "/x": "old" }, "start-url": { "/": "old" }, apis: { "/api/quotes/tw": "old" }, keep: { "/k": "k" } },
      fetch: async (p) => {
        if (p === "/reports") throw new Error("offline");
        if (p === "/search") return new Response("error", { status: 500 });
        return new Response(`new ${p}`);
      },
    });
    await sw.fire("install");
    assert.equal(await sw.store.get("pages")!.get("/")!.clone().text(), "old /", "the running build keeps its pages until activate");
    await sw.fire("activate");
    const pages = sw.store.get("pages")!;
    assert.equal(await pages.get("/")!.text(), "new /");
    assert.ok(!pages.has("/accounts/1") && !pages.has("/reports") && !pages.has("/search"));
    assert.deepEqual([...sw.store.keys()].sort(), ["keep", "pages"]);
  }

  // Every shell page is a real route.
  const shell = /const SHELL_PAGES = \[([\s\S]*?)\]/.exec(source)![1].match(/"([^"]+)"/g)!.map((p) => p.slice(1, -1));
  for (const route of shell) {
    assert.doesNotThrow(() => readFileSync(path.join(process.cwd(), "src/app", route, "page.tsx")), route);
  }

  console.log("service worker tests passed");
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
