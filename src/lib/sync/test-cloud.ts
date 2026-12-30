/**
 * Test helper: the real sync engine and the real Supabase client run against
 * an in-memory PostgREST/Storage (a fetch stub) and in-memory local tables.
 * Nothing here touches the network or IndexedDB.
 */
import { editHook } from "@/lib/db/edit-stamp";
import { db } from "@/lib/db/schema";
import { createClient } from "@/lib/supabase/client";

export type Row = Record<string, unknown> & { id: string };

export const USER = "11111111-1111-4111-8111-111111111111";
export const TABLES = [
  "books", "accounts", "categories", "transactions", "budgets", "templates",
  "holdings", "recurring_rules", "stock_trades",
] as const;
type TableName = (typeof TABLES)[number] | "receipts" | "sync_state";

export function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

/* ---------- local tables ---------- */

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

class Collection {
  constructor(
    private table: MemoryTable,
    private test: (row: Row) => boolean,
  ) {}
  private rows() {
    return [...this.table.rows.values()].filter(this.test);
  }
  filter(test: (row: Row) => boolean) {
    return new Collection(this.table, (row) => this.test(row) && test(row));
  }
  async toArray() {
    await tick();
    return this.rows().map((row) => structuredClone(row));
  }
  async first() { return (await this.toArray())[0]; }
  async count() { return (await this.toArray()).length; }
  async modify(change: (row: Row) => void) {
    await tick();
    for (const row of this.rows()) {
      const next = structuredClone(row);
      change(next);
      this.table.change(row, next);
    }
  }
}

class MemoryTable {
  rows = new Map<string, Row>();
  constructor(private name = "") {}
  /** Stores a change of an existing row, with the "updating" hook of schema.ts. */
  change(row: Row, next: Row) {
    // Like Dexie: the hook sees what differs, a missing field as undefined.
    const changes = Object.fromEntries(
      [...new Set([...Object.keys(row), ...Object.keys(next)])]
        .filter((key) => JSON.stringify(row[key]) !== JSON.stringify(next[key]))
        .map((key) => [key, next[key]]),
    );
    const extra = TABLES.includes(this.name as never) ? editHook(this.name, changes, row as object) : {};
    this.rows.set(row.id, structuredClone({ ...next, ...extra }));
  }
  where(index: string) {
    return {
      equals: (key: unknown) => new Collection(this, (row) => row[index] === key),
      anyOf: (keys: unknown[]) => new Collection(this, (row) => keys.includes(row[index])),
    };
  }
  filter(test: (row: Row) => boolean) { return new Collection(this, test); }
  toArray() { return this.filter(() => true).toArray(); }
  count() { return this.filter(() => true).count(); }
  async get(id: string) {
    await tick();
    const row = this.rows.get(id);
    return row && structuredClone(row);
  }
  bulkGet(ids: string[]) { return Promise.all(ids.map((id) => this.get(id))); }
  async put(row: Row) {
    await tick();
    const old = this.rows.get(row.id);
    if (old) this.change(old, row);
    else this.rows.set(row.id, structuredClone(row));
  }
  add(row: Row) { return this.put(row); }
  async bulkPut(rows: Row[]) { for (const row of rows) await this.put(row); }
  bulkAdd(rows: Row[]) { return this.bulkPut(rows); }
  async update(id: string, patch: Partial<Row>) {
    await tick();
    const row = this.rows.get(id);
    if (!row) return 0;
    this.change(row, { ...row, ...patch });
    return 1;
  }
  async delete(id: string) {
    await tick();
    this.rows.delete(id);
  }
}

let localTables: Record<string, MemoryTable> = {};

export function local(name: TableName) {
  return localTables[name].rows;
}

/** Another device, or the same one: swap in a different set of local tables. */
export function newDevice() {
  localTables = Object.fromEntries(
    [...TABLES, "receipts", "sync_state"].map((name) => [name, new MemoryTable(name)]),
  );
  return switchDevice(localTables);
}

export function switchDevice(tables: Record<string, MemoryTable>) {
  localTables = tables;
  for (const [name, value] of Object.entries(tables)) {
    Object.defineProperty(db, name, { value, configurable: true, writable: true });
  }
  Object.defineProperty(db, "transaction", {
    value: (...args: unknown[]) => (args.at(-1) as () => unknown)(),
    configurable: true,
    writable: true,
  });
  return tables;
}

/* ---------- cloud ---------- */

export type Reply = { status: number; body: unknown };
export const cloud = {
  tables: {} as Record<string, Map<string, Row>>,
  files: new Map<string, string>(),
  signedIn: true,
  /** One entry per request, e.g. "GET transactions" or "UPLOAD <path>". */
  requests: [] as string[],
  /** Runs when a table request arrives, before it is answered. */
  before: null as null | (() => void),
  /** Runs after each request was answered (another device acting mid-sync). */
  after: null as null | ((request: string) => void | Promise<void>),
  /** A row the database would refuse; returns a PostgREST error body. */
  refuse: null as null | ((table: string, row: Row) => Reply | null),
  /** Migration 026 hid the trades of a deleted stock; false = 033 was run. */
  hideDeletedStockTrades: true,
};

export function resetCloud() {
  cloud.tables = Object.fromEntries(TABLES.map((name) => [name, new Map<string, Row>()]));
  cloud.files = new Map();
  cloud.signedIn = true;
  cloud.requests = [];
  cloud.before = null;
  cloud.after = null;
  cloud.refuse = null;
  cloud.hideDeletedStockTrades = true;
  storage.clear();
}

const cmp = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

/** 026: a trade is only visible while its stock holding is live. */
function visible(table: string, row: Row) {
  if (table !== "stock_trades" || !cloud.hideDeletedStockTrades) return true;
  const holding = cloud.tables.holdings.get(String(row.holding_id));
  return Boolean(holding && !holding.deleted_at);
}

function select(table: string, url: URL): Reply {
  // RLS: without a session every policy is false, which reads as no rows.
  let rows = cloud.signedIn ? [...cloud.tables[table].values()] : [];
  rows = rows.filter((row) => visible(table, row));
  for (const [key, raw] of url.searchParams) {
    if (["select", "order", "offset", "limit"].includes(key)) continue;
    const dot = raw.indexOf(".");
    const op = raw.slice(0, dot);
    const value = raw.slice(dot + 1);
    rows = rows.filter((row) => {
      if (op === "eq") return String(row[key]) === value;
      if (op === "gt") return Date.parse(String(row[key])) > Date.parse(value);
      if (op === "in") return value.slice(1, -1).replaceAll('"', "").split(",").includes(String(row[key]));
      throw new Error(`filter not supported: ${key}=${raw}`);
    });
  }
  const order = (url.searchParams.get("order") ?? "id.asc").split(",").map((part) => part.split(".")[0]);
  rows.sort((a, b) => order.reduce((acc, key) => acc || cmp(a[key], b[key]), 0));
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Math.min(1000, Number(url.searchParams.get("limit") ?? 1000));
  return { status: 200, body: structuredClone(rows.slice(offset, offset + limit)) };
}

const RLS: Reply = {
  status: 403,
  body: { code: "42501", message: "new row violates row-level security policy" },
};

/** One statement: any refused row rolls the whole request back. */
function upsert(table: string, rows: Row[]): Reply {
  if (!cloud.signedIn) return RLS;
  const stored: Row[] = [];
  for (const row of rows) {
    const refused = cloud.refuse?.(table, row);
    if (refused) return refused;
    // ON CONFLICT … RETURNING applies the SELECT policy and raises, not hides.
    if (!visible(table, row)) return RLS;
    const old = cloud.tables[table].get(row.id);
    // 029 skip_stale_update
    if (old && Date.parse(String(row.updated_at)) < Date.parse(String(old.updated_at))) continue;
    stored.push({ ...old, ...row });
  }
  for (const row of stored) cloud.tables[table].set(row.id, structuredClone(row));
  return { status: 201, body: stored.map(({ id }) => ({ id })) };
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol === "data:") return realFetch(input, init);
  const method = init?.method ?? "GET";
  await tick();
  if (url.pathname.startsWith("/storage/")) {
    const path = url.pathname.split("/receipts/")[1];
    if (method === "GET") {
      const file = cloud.files.get(path);
      const response =
        file === undefined
          ? new Response(JSON.stringify({ message: "not found" }), { status: 404 })
          : new Response(new Blob([file], { type: "image/jpeg" }));
      cloud.requests.push(`DOWNLOAD ${path}`);
      await cloud.after?.(`DOWNLOAD ${path}`);
      return response;
    }
    const form = init?.body as FormData;
    const blob = [...form.values()].find((value) => typeof value !== "string") as Blob;
    cloud.files.set(path, await blob.text());
    cloud.requests.push(`UPLOAD ${path}`);
    await cloud.after?.(`UPLOAD ${path}`);
    return Response.json({ Key: path, Id: path });
  }
  const table = url.pathname.split("/").pop() as string;
  const name = `${method} ${table}`;
  cloud.before?.();
  const reply = method === "GET" ? select(table, url) : upsert(table, JSON.parse(String(init?.body)));
  cloud.requests.push(name);
  await cloud.after?.(name);
  return Response.json(reply.body, { status: reply.status });
}

/* ---------- browser ---------- */

const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
};
export const network = { onLine: true };
export const events = new EventTarget();
const realFetch = globalThis.fetch;

function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

define("window", Object.assign(events, { localStorage, location: new URL("http://localhost/") }));
define("localStorage", localStorage);
const page = Object.assign(new EventTarget(), { cookie: "", visibilityState: "visible" });
define("document", page);
Object.assign(events, { document: page }); // How @supabase/ssr recognises a browser.
define("navigator", network);
define("fetch", fakeFetch);
define(
  "FileReader",
  class {
    result = "";
    onload = () => undefined;
    readAsDataURL(blob: Blob) {
      void blob.text().then((text) => {
        this.result = photo(text);
        this.onload();
      });
    }
  },
);
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://cloud.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

const client = createClient(); // The singleton the engine also gets.
const session = () => (cloud.signedIn ? { access_token: "token", user: { id: USER } } : null);
client.auth.getSession = (async () => ({ data: { session: session() }, error: null })) as never;
client.auth.getUser = (async () => ({ data: { user: session()?.user ?? null }, error: null })) as never;

/* ---------- rows ---------- */

export const BOOK = "b0000000-0000-4000-8000-000000000001";
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
export const photo = (text: string) => `data:image/jpeg;base64,${btoa(text)}`;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export function row(id: string, updated_at: string, patch: Record<string, unknown> = {}): Row {
  return { id, user_id: USER, book_id: BOOK, updated_at, deleted_at: null, client_id: "test", ...patch };
}

export function tx(id: string, updated_at: string, patch: Record<string, unknown> = {}): Row {
  return row(id, updated_at, {
    type: "expense", amount: 100, date: "2026-12-20", note: "", account_id: uuid(1),
    receipt_path: null, ...patch,
  });
}

/** An account whose book, defaults and one transaction already exist in the cloud. */
export function seedCloud() {
  const old = ago(48 * HOUR);
  const put = (name: string, item: Row) => cloud.tables[name].set(item.id, item);
  put("books", row(BOOK, old, { name: "台灣帳本", currency: "TWD", sort_order: 0 }));
  put("accounts", row(uuid(1), old, { name: "現金", type: "cash", sort_order: 0 }));
  put("categories", row(uuid(2), old, { name: "剪頭髮", icon: "scissors", kind: "expense", sort_order: 0 }));
  put("categories", row(uuid(3), old, { name: "洗衣", icon: "shirt", kind: "expense", sort_order: 1 }));
  put("transactions", tx(uuid(4), old));
}

/** Pretend the last pull is older than the push-only window, but not a day old. */
export function pulledAgo(ms: number) {
  const state = local("sync_state").get(`user:${USER}`);
  assert(state, "the device has synced before");
  state.last_pulled_at = ago(ms);
}
