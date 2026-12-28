import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { claimChunkReload, RELOAD_KEY } from "./chunk-reload";
import { START_RELOAD_SCRIPT } from "./start-reload";

type FakeFile = { tagName?: string; rel?: string; src?: string; href?: string };
type FakeStyle = { sheet: { cssRules: unknown[] } | null; href?: string; media?: string; onload?: () => void };
type FakeButton = {
  style: object;
  textContent?: string;
  parentNode?: unknown;
  setAttribute: (name: string) => void;
  marks: string[];
};
type Page = { styles?: FakeStyle[]; startingScreen?: boolean; noBody?: boolean; unpainted?: boolean };

/** One phone: the time and sessionStorage survive a reload; every open() is a new page load. */
function phone() {
  const store = new Map<string, string>();
  const state = {
    now: 1_800_000_000_000,
    reloads: 0,
    online: true,
    storageBlocked: false,
    storageForgets: false,
    focus: "BODY",
    noFetch: false,
    fontLoads: 0,
  };
  /** What it asked the network for, and every reload, in order. */
  const asked: string[] = [];
  const storage = {
    getItem(k: string) {
      if (state.storageBlocked) throw new Error("blocked");
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      if (state.storageBlocked) throw new Error("blocked");
      if (!state.storageForgets) store.set(k, v);
    },
  };
  function open(page: Page = {}) {
    const listeners: Record<string, Array<(e: unknown) => void>> = {};
    const taps: Array<(e: unknown) => void> = [];
    let timers: Array<{ id: number; at: number; run: () => void; every?: number }> = [];
    let nextId = 1;
    const buttons: FakeButton[] = [];
    const on = (type: string, run: (e: unknown) => void) => void (listeners[type] ??= []).push(run);
    const off = (type: string, run: (e: unknown) => void) => {
      listeners[type] = (listeners[type] ?? []).filter((x) => x !== run);
    };
    const clear = (id: number) => { timers = timers.filter((t) => t.id !== id); };
    const body = {
      appendChild(el: FakeButton) { el.parentNode = body; buttons.push(el); },
      removeChild(el: FakeButton) { buttons.splice(buttons.indexOf(el), 1); },
      contains: (el: FakeButton) => buttons.includes(el),
    };
    const document = {
      get body() { return page.noBody ? null : body; },
      readyState: "interactive",
      get activeElement() { return { tagName: state.focus }; },
      createElement(): FakeButton {
        const marks: string[] = [];
        return { style: {}, marks, setAttribute: (name) => void marks.push(name) };
      },
      querySelector: (selector: string) => (selector === "[data-starting]" && page.startingScreen ? {} : null),
      querySelectorAll: () => page.styles ?? [{ sheet: { cssRules: [{}] } }],
      addEventListener: on,
      fonts: [1, 2].map(() => ({
        load() { state.fontLoads += 1; return Promise.reject(new TypeError("offline")); },
      })),
    };
    const context = vm.createContext({
      Date: { now: () => state.now },
      navigator: { get onLine() { return state.online; } },
      location: { reload() { state.reloads += 1; asked.push("reload"); } },
      performance: { getEntriesByType: () => (page.unpainted ? [] : [{ name: "first-contentful-paint" }]) },
      fetch(url: string, init: { cache: string }) {
        if (state.noFetch) throw new TypeError("fetch is not available");
        asked.push(`${init.cache} ${url}`);
        return Promise.reject(new TypeError("offline"));
      },
      sessionStorage: storage,
      setTimeout(run: () => void, ms: number) { timers.push({ id: nextId, at: state.now + ms, run }); return nextId++; },
      setInterval(run: () => void, ms: number) { timers.push({ id: nextId, at: state.now + ms, run, every: ms }); return nextId++; },
      clearInterval: clear,
      window: {
        addEventListener(type: string, run: (e: unknown) => void, capture?: boolean) {
          if (type !== "click") on(type, run);
          else if (capture) taps.push(run);
        },
        removeEventListener: off,
      },
      document,
    });
    // The layout renders it twice; only the first one to run counts.
    vm.runInContext(START_RELOAD_SCRIPT, context);
    vm.runInContext(START_RELOAD_SCRIPT, context);
    const emit = (type: string, event: unknown = {}) => [...(listeners[type] ?? [])].forEach((run) => run(event));
    return {
      page,
      buttons,
      fail: (el: FakeFile) => emit("error", { target: el }),
      // While the page is starting React stops a tap at the document, before it
      // reaches the button: only a capturing listener on window hears it.
      tap: (target: unknown = buttons[0]) => taps.forEach((run) => run({ target })),
      showBody() { page.noBody = false; emit("DOMContentLoaded"); },
      load() { document.readyState = "complete"; emit("load"); },
      wait(ms: number) {
        const end = state.now + ms;
        for (;;) {
          const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
          if (!next) break;
          state.now = next.at;
          if (next.every) next.at += next.every;
          else clear(next.id);
          next.run();
        }
        state.now = end;
      },
    };
  }
  /** ErrorBoundary asks this before it reloads by itself. */
  const errorBoundaryReloads = () =>
    claimChunkReload(
      Object.assign(new Error("Loading chunk 1 failed."), { name: "ChunkLoadError" }),
      () => storage,
      state.now,
    );
  return { state, storage, asked, open, errorBoundaryReloads };
}

const SCRIPT = { tagName: "SCRIPT", src: "https://app.test/_next/static/chunks/a.js" };
const STYLE = { tagName: "LINK", rel: "stylesheet", href: "https://app.test/_next/static/css/a.css" };

// A normal start: nothing happens.
{
  const p = phone();
  const page = p.open();
  page.load();
  page.wait(120_000);
  assert.equal(p.state.reloads, 0);
  assert.equal(page.buttons.length, 0);
}

for (const missing of [SCRIPT, STYLE]) {
  // First failure: reloads by itself after a moment, without bothering the user.
  const p = phone();
  const first = p.open();
  first.fail(missing);
  first.fail(missing);
  first.wait(1_900);
  assert.equal(p.state.reloads, 0, "waits a moment, a release may still be settling");
  first.wait(100);
  assert.equal(p.state.reloads, 1);
  assert.equal(first.buttons.length, 0);
  // It asks for the missing file first: some browsers keep the failed answer over a reload.
  const ask = `reload ${"src" in missing ? missing.src : missing.href}`;
  assert.deepEqual(p.asked, [ask, "reload"]);

  // Missing again: the button at once, and one last automatic try after 8 seconds.
  const second = p.open();
  second.fail(missing);
  assert.equal(second.buttons.length, 1);
  second.wait(7_900);
  assert.equal(p.state.reloads, 1);
  second.wait(100);
  assert.equal(p.state.reloads, 2);

  // Still missing: only the button, and only a tap on it reloads again.
  const third = p.open();
  third.fail(missing);
  third.load();
  third.wait(40_000);
  assert.equal(p.state.reloads, 2, "no reload loop");
  assert.equal(third.buttons.length, 1);
  assert.match(third.buttons[0].textContent ?? "", /重新載入/);
  // React may replace the whole page with an error text: the button comes back.
  third.buttons.length = 0;
  third.wait(500);
  assert.equal(third.buttons.length, 1);
  third.tap({});
  assert.equal(p.state.reloads, 2, "taps elsewhere do nothing");
  third.tap();
  assert.equal(p.state.reloads, 3);
  assert.deepEqual(p.asked.slice(-2), [ask, "reload"]);

  // A minute later the next start may fix itself again.
  p.state.now += 61_000;
  const later = p.open();
  later.fail(missing);
  later.wait(2_000);
  assert.equal(p.state.reloads, 4);
}

// A style file that failed before the script ran: empty, or an error when read (Safari).
const unreadable = { get cssRules(): never { throw new Error("SecurityError"); } };
for (const sheet of [null, { cssRules: [] }, unreadable]) {
  const p = phone();
  const page = p.open({ styles: [{ sheet: { cssRules: [{}] }, href: "/a.css" }, { sheet, href: "/b.css" }] });
  page.load();
  page.wait(2_000);
  assert.deepEqual(p.asked, ["reload /b.css", "reload"]);
}

// It reloads even where it cannot ask for the file first.
{
  const p = phone();
  p.state.noFetch = true;
  const page = p.open();
  page.fail(SCRIPT);
  page.wait(2_000);
  assert.equal(p.state.reloads, 1);
}

// Files the app does not need to start are ignored.
{
  const p = phone();
  const page = p.open();
  page.fail({ tagName: "IMG", src: "https://app.test/_next/static/media/a.png" });
  page.fail({ tagName: "LINK", rel: "preload", href: "https://app.test/_next/static/chunks/a.js" });
  page.fail({ tagName: "SCRIPT", src: "https://other.test/x.js" });
  page.fail({});
  page.load();
  page.wait(5_000);
  assert.equal(p.state.reloads, 0);
  assert.equal(page.buttons.length, 0);
}

// Offline, typing, or storage that is blocked or forgets: no automatic reload, a button instead.
for (const change of [{ online: false }, { focus: "INPUT" }, { storageBlocked: true }, { storageForgets: true }]) {
  const p = phone();
  Object.assign(p.state, change);
  const page = p.open();
  page.fail(SCRIPT);
  page.wait(2_000);
  assert.equal(p.state.reloads, 0);
  assert.equal(page.buttons.length, 1);
}

// Failures after everything loaded are left to ErrorBoundary.
{
  const p = phone();
  const page = p.open();
  page.load();
  page.fail(SCRIPT);
  page.wait(60_000);
  assert.equal(p.state.reloads, 0);
  assert.equal(page.buttons.length, 0);
}

// ErrorBoundary may see the same missing file. Together they stop after two reloads in a minute.
{
  // It reloads first, while this script still waits its 2 seconds: no second reload of the same page.
  const p = phone();
  const first = p.open();
  first.fail(SCRIPT);
  assert.ok(p.errorBoundaryReloads());
  first.wait(5_000);
  assert.equal(p.state.reloads, 0);
  // The next page still misses the file: one last try from here, none from ErrorBoundary.
  const second = p.open();
  second.fail(SCRIPT);
  assert.ok(!p.errorBoundaryReloads());
  assert.equal(second.buttons.length, 1);
  second.wait(8_000);
  assert.equal(p.state.reloads, 1);
  const third = p.open();
  third.fail(SCRIPT);
  assert.ok(!p.errorBoundaryReloads());
  third.wait(40_000);
  assert.equal(p.state.reloads, 1);

  // This script reloads first: ErrorBoundary does not add one.
  const q = phone();
  const page = q.open();
  page.fail(SCRIPT);
  page.wait(2_000);
  assert.equal(q.state.reloads, 1);
  q.state.now += 1_000;
  assert.ok(!q.errorBoundaryReloads());

  // A record written by the version before this one has no count: it stands for one reload.
  const old = phone();
  old.storage.setItem(RELOAD_KEY, String(old.state.now));
  const next = old.open();
  next.fail(SCRIPT);
  assert.equal(next.buttons.length, 1);
  next.wait(8_000);
  assert.equal(old.state.reloads, 1);
  assert.ok(!old.errorBoundaryReloads());
}

// Files or the start screen still loading after 20 seconds: a button, gone once it is done.
{
  const p = phone();
  const page = p.open();
  page.wait(19_900);
  assert.equal(page.buttons.length, 0);
  page.wait(100);
  assert.equal(page.buttons.length, 1);
  page.load();
  page.wait(1_000);
  assert.equal(page.buttons.length, 0);

  // A style file that never answers keeps even the button from being painted:
  // stop waiting for it, and apply it when it does arrive.
  const loaded: FakeStyle = { sheet: { cssRules: [{}] } };
  const pending: FakeStyle = { sheet: null };
  p.open({ styles: [loaded, pending] }).wait(20_000);
  assert.equal(loaded.media, undefined);
  assert.equal(pending.media, "print");
  pending.onload?.();
  assert.equal(pending.media, "all");

  // The body may not exist yet at that point: stop waiting first, the button follows.
  const early = p.open({ styles: [{ sheet: null }], noBody: true });
  early.wait(20_000);
  assert.equal(early.page.styles?.[0].media, "print");
  assert.equal(early.buttons.length, 0);
  early.showBody();
  assert.equal(early.buttons.length, 1);

  const waiting = p.open({ startingScreen: true });
  waiting.load();
  waiting.wait(20_000);
  assert.equal(waiting.buttons.length, 1);
  waiting.wait(10_000);
  assert.equal(waiting.buttons.length, 1);
  waiting.page.startingScreen = false;
  waiting.wait(1_000);
  assert.equal(waiting.buttons.length, 0);
  assert.equal(p.state.reloads, 0, "slow is not broken, so no automatic reload");

  // Safari paints the page, and with it the button, only after every web font was asked for.
  assert.equal(p.state.fontLoads, 0, "not needed once something is painted");
  const blank = p.open({ unpainted: true });
  blank.wait(20_000);
  assert.equal(blank.buttons.length, 1);
  assert.equal(p.state.fontLoads, 2);
}

// It goes into the HTML uncompiled: old syntax only, and it must not end the script tag.
assert.doesNotMatch(START_RELOAD_SCRIPT, /=>|\b(?:const|let|async)\b|\?\.|\?\?|`|<\/script/);

// Both forms belong in <head>, and the start screen carries its mark.
const read = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");
const head = /<head>([\s\S]*)<\/head>\s*<body/.exec(read("app/layout.tsx"))?.[1] ?? "";
assert.match(head, /<script type="module" async dangerouslySetInnerHTML=\{\{ __html: START_RELOAD_SCRIPT \}\} \/>/);
assert.match(head, /<script dangerouslySetInnerHTML=\{\{ __html: START_RELOAD_SCRIPT \}\} \/>/);
assert.match(read("components/AppShell.tsx"), /data-starting=\{ready \? undefined : true\}/);

// The error card has a reload button of its own, so this one hides while the card shows.
{
  const page = phone().open();
  page.wait(20_000);
  assert.deepEqual(page.buttons[0].marks, ["data-start-reload"]);
  assert.match(read("components/ErrorBoundary.tsx"), /<main\s+data-error-card\s/);
  assert.match(
    read("app/globals.css"),
    /body:has\(\[data-error-card\]\) > \[data-start-reload\] \{\s*display: none;/,
  );
}

console.log("start-reload tests passed");
