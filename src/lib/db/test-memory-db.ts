/**
 * Test helper: an in-memory stand-in for the Dexie tables, so the real write
 * functions (crud, stock-trades, recurring-post) run under tsx without
 * IndexedDB. It keeps the Dexie rules those functions rely on: a failed
 * transaction rolls back, transactions run one at a time, a nested one may not
 * use a table its parent left out, and rows are copied in and out.
 * When IndexedDB exists (e.g. a fake-indexeddb preload) real Dexie is used.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import Dexie from "dexie";
import { laterEditStamp } from "./edit-stamp";
import { db } from "./schema";

type Row = Record<string, unknown> & { id: string; updated_at?: string; sync_status?: string };
type Scope = { tables: Set<string> };

const scope = new AsyncLocalStorage<Scope>();
const NAMES = [
  "books", "accounts", "categories", "transactions", "budgets", "templates",
  "holdings", "recurring_rules", "stock_trades", "receipts", "sync_state",
];

/** IndexedDB key order for the strings, numbers and Dexie.min/maxKey used here. */
function compareKeys(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const order = compareKeys(a[i], b[i]);
      if (order !== 0) return order;
    }
    return a.length - b.length;
  }
  if (a === b) return 0;
  if (a === Dexie.minKey || Array.isArray(b)) return -1;
  if (b === Dexie.minKey || Array.isArray(a)) return 1;
  return (a as string) < (b as string) ? -1 : 1;
}

function keyOf(row: Row, index: string): unknown {
  return index.startsWith("[")
    ? index.slice(1, -1).split("+").map((part) => row[part])
    : row[index];
}

class MemoryCollection {
  constructor(private read: () => Promise<Row[]>) {}
  private then_(fn: (rows: Row[]) => Row[]) {
    return new MemoryCollection(async () => fn(await this.read()));
  }
  filter(test: (row: Row) => boolean) { return this.then_((rows) => rows.filter(test)); }
  reverse() { return this.then_((rows) => [...rows].reverse()); }
  limit(count: number) { return this.then_((rows) => rows.slice(0, count)); }
  toArray() { return this.read(); }
  async first() { return (await this.read())[0]; }
  async count() { return (await this.read()).length; }
  async primaryKeys() { return (await this.read()).map((row) => row.id); }
  async sortBy(key: string) {
    return (await this.read()).sort((a, b) => compareKeys(a[key], b[key]));
  }
}

class MemoryTable {
  rows = new Map<string, Row>();
  constructor(readonly name: string) {}
  private async enter() {
    // A real request always resolves later, which is what lets writes interleave.
    await new Promise((resolve) => setImmediate(resolve));
    const active = scope.getStore();
    if (active && !active.tables.has(this.name)) {
      throw new Error(`NotFoundError: ${this.name} is not part of this transaction`);
    }
  }
  private select(index: string, test: (key: unknown) => boolean) {
    return new MemoryCollection(async () => {
      await this.enter();
      return [...this.rows.values()]
        .filter((row) => test(keyOf(row, index)))
        .sort((a, b) => compareKeys(keyOf(a, index), keyOf(b, index)) || compareKeys(a.id, b.id))
        .map((row) => structuredClone(row));
    });
  }
  where(index: string) {
    return {
      equals: (key: unknown) => this.select(index, (value) => compareKeys(value, key) === 0),
      anyOf: (keys: unknown[]) => this.select(index, (value) => keys.includes(value)),
      between: (low: unknown, high: unknown, withLow = true, withHigh = false) =>
        this.select(index, (value) => {
          const fromLow = compareKeys(value, low);
          const fromHigh = compareKeys(value, high);
          return (withLow ? fromLow >= 0 : fromLow > 0) && (withHigh ? fromHigh <= 0 : fromHigh < 0);
        }),
    };
  }
  toCollection() { return this.select("id", () => true); }
  orderBy(index: string) { return this.select(index, () => true); }
  filter(test: (row: Row) => boolean) { return this.toCollection().filter(test); }
  toArray() { return this.toCollection().toArray(); }
  count() { return this.toCollection().count(); }
  async get(id: string) {
    await this.enter();
    const row = this.rows.get(id);
    return row && structuredClone(row);
  }
  async bulkGet(ids: string[]) { return Promise.all(ids.map((id) => this.get(id))); }
  async add(row: Row) {
    await this.enter();
    if (this.rows.has(row.id)) throw new Error("ConstraintError: key already exists");
    this.rows.set(row.id, structuredClone(row));
    return row.id;
  }
  /** The "updating" hook schema.ts puts on the real tables. */
  private store(old: Row | undefined, next: Row) {
    const updated_at = old && laterEditStamp(next, old);
    this.rows.set(next.id, structuredClone(updated_at ? { ...next, updated_at } : next));
  }
  async put(row: Row) {
    await this.enter();
    this.store(this.rows.get(row.id), row);
    return row.id;
  }
  async delete(id: string) {
    await this.enter();
    this.rows.delete(id);
  }
  async bulkAdd(rows: Row[]) { for (const row of rows) await this.add(row); }
  async bulkPut(rows: Row[]) { for (const row of rows) await this.put(row); }
  async update(id: string, patch: Partial<Row>) {
    await this.enter();
    const row = this.rows.get(id);
    if (!row) return 0;
    this.store(row, { ...row, ...patch });
    return 1;
  }
}

/** Point `db` at empty tables. Call before each scenario. */
export async function resetTestDb(): Promise<void> {
  if (typeof indexedDB !== "undefined") {
    await db.delete();
    await db.open();
    return;
  }
  const tables = new Map(NAMES.map((name) => [name, new MemoryTable(name)]));
  let queue: Promise<unknown> = Promise.resolve();

  const transaction = async (_mode: string, ...args: unknown[]) => {
    const body = args.pop() as () => Promise<unknown>;
    const names = new Set((args.flat() as { name: string }[]).map((table) => table.name));
    const parent = scope.getStore();
    if (parent) {
      for (const name of names) {
        if (!parent.tables.has(name)) {
          throw new Error(`SubTransactionError: ${name} not included in parent transaction`);
        }
      }
      return body();
    }
    const run = queue.then(async () => {
      const before = [...tables.values()].map((table) => [table, new Map(table.rows)] as const);
      try {
        return await scope.run({ tables: names }, body);
      } catch (error) {
        for (const [table, rows] of before) table.rows = rows;
        throw error;
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  for (const [name, table] of tables) {
    Object.defineProperty(db, name, { value: table, configurable: true, writable: true });
  }
  Object.defineProperty(db, "transaction", { value: transaction, configurable: true, writable: true });
}
