import {
  BOOK, HOUR, MINUTE, TABLES, USER, ago, assert, cloud, events, local, network, newDevice, photo,
  pulledAgo, resetCloud, row, seedCloud, tx, switchDevice, uuid,
} from "./test-cloud";
import { getSyncStatus, runSync, startSyncListeners, waitForSyncIdle } from "./engine";
import { createTransaction, softDeleteTransaction, updateHolding, updateTransaction } from "@/lib/db/crud";
import { createStockTrade, resyncStockHoldings, updateStockMarketPrice } from "@/lib/db/stock-trades";
import { setOwnerId } from "@/lib/db/owner";
import { postDueRecurring } from "@/lib/db/recurring-post";
import { recurringTransactionId } from "@/lib/recurring";

const T = uuid(4);
const pending = { sync_status: "pending" };
const put = (name: Parameters<typeof local>[0], item: ReturnType<typeof row>) =>
  local(name).set(item.id, item);
const receipt = (text: string, at: string, id = T) => ({
  id, mime: "image/jpeg", data_url: photo(text), updated_at: at,
});

async function sync() {
  await runSync();
  await waitForSyncIdle();
}

/** A fresh cloud and a device that has already synced it once. */
async function start() {
  resetCloud();
  seedCloud();
  const device = newDevice();
  await sync();
  assert(getSyncStatus().status === "synced", `first sync: ${getSyncStatus().message}`);
  cloud.requests = [];
  return device;
}

const scenarios: Record<string, () => Promise<void>> = {
  async "a row edited elsewhere while pages download does not push another row out of the pull"() {
    resetCloud();
    seedCloud();
    for (let i = 0; i < 1500; i += 1) {
      const id = uuid(1000 + i);
      cloud.tables.transactions.set(id, tx(id, ago(HOUR - i * 1000)));
    }
    cloud.after = (request) => {
      if (request !== "GET transactions") return;
      cloud.after = null;
      cloud.tables.transactions.get(uuid(1000))!.updated_at = new Date().toISOString();
    };
    newDevice();
    await sync();
    const missing = [...cloud.tables.transactions.keys()].filter((id) => !local("transactions").has(id));
    assert(missing.length === 0, `${missing.length} row missing after a full pull`);
  },

  async "signing out in another tab during a pull does not count as an empty cloud"() {
    await start();
    pulledAgo(HOUR);
    const cursor = local("sync_state").get(`user:${USER}`)!.last_pulled_at;
    cloud.tables.transactions.set(uuid(9), tx(uuid(9), ago(10 * MINUTE)));
    cloud.before = () => { cloud.signedIn = false; };
    await sync();
    assert(local("sync_state").get(`user:${USER}`)!.last_pulled_at === cursor, "the cursor did not move");
    cloud.before = null;
    cloud.signedIn = true;
    await sync();
    assert(local("transactions").has(uuid(9)), "the row arrives after signing in again");
  },

  async "a first pull cut off by a sign-out does not create default books"() {
    resetCloud();
    seedCloud();
    newDevice();
    cloud.before = () => { cloud.signedIn = false; };
    await sync();
    assert(local("books").size === 0, "no second set of books");
  },

  async "coming back online soon after the last sync uploads the offline edit"() {
    await start();
    const stop = startSyncListeners(); // Uses up the automatic-sync throttle.
    await waitForSyncIdle();
    network.onLine = false;
    events.dispatchEvent(new Event("offline"));
    put("transactions", tx(uuid(9), ago(0), pending));
    await sync();
    network.onLine = true;
    events.dispatchEvent(new Event("online"));
    await waitForSyncIdle();
    stop();
    assert(cloud.tables.transactions.has(uuid(9)), "the offline edit was uploaded");
    assert(getSyncStatus().status === "synced", "the badge no longer says offline");
  },

  async "an offline photo does not bring back an expense deleted on another device"() {
    await start();
    pulledAgo(3 * HOUR);
    put("transactions", tx(T, ago(2 * HOUR), { ...pending, receipt_path: `local:${T}` }));
    put("receipts", receipt("p", ago(2 * HOUR)));
    const deleted = ago(HOUR);
    Object.assign(cloud.tables.transactions.get(T)!, { deleted_at: deleted, updated_at: deleted });
    await sync();
    assert(cloud.tables.transactions.get(T)!.deleted_at === deleted, "still deleted in the cloud");
    assert(local("transactions").get(T)!.deleted_at === deleted, "deleted here too");
  },

  async "an offline photo and a later edit elsewhere are both kept"() {
    await start();
    pulledAgo(3 * HOUR);
    put("transactions", tx(T, ago(2 * HOUR), { ...pending, receipt_path: `local:${T}` }));
    put("receipts", receipt("p", ago(2 * HOUR)));
    Object.assign(cloud.tables.transactions.get(T)!, { amount: 250, updated_at: ago(HOUR) });
    await sync();
    const stored = cloud.tables.transactions.get(T)!;
    assert(stored.amount === 250, "the newer amount wins");
    assert(cloud.files.get(String(stored.receipt_path)) === "p", "the photo is attached");
    assert(local("transactions").get(T)!.amount === 250, "same amount here");
  },

  async "a photo removed or replaced on one device follows on the other"() {
    const phone = await start();
    put("transactions", tx(T, ago(0), { ...pending, receipt_path: `local:${T}` }));
    put("receipts", receipt("first", ago(0)));
    await sync();
    const laptop = newDevice();
    await sync();
    assert(local("receipts").get(T)?.data_url === photo("first"), "the laptop has the photo");

    switchDevice(phone);
    put("transactions", tx(T, new Date().toISOString(), { ...pending, receipt_path: `local:${T}` }));
    put("receipts", receipt("second", new Date().toISOString()));
    await sync();
    switchDevice(laptop);
    pulledAgo(MINUTE);
    await sync();
    assert(local("receipts").get(T)?.data_url === photo("second"), "the laptop shows the new photo");

    switchDevice(phone);
    put("transactions", tx(T, new Date(Date.now() + 5).toISOString(), { ...pending, receipt_path: null }));
    local("receipts").delete(T);
    await sync();
    switchDevice(laptop);
    pulledAgo(MINUTE);
    await sync();
    assert(!cloud.tables.transactions.get(T)!.receipt_path, "the removed photo stays removed");
    assert(!local("transactions").get(T)!.receipt_path, "and is gone on the laptop");
  },

  async "a photo replaced while the old one uploads is uploaded too"() {
    await start();
    put("transactions", tx(T, ago(1000), { ...pending, receipt_path: `local:${T}` }));
    put("receipts", receipt("old", ago(1000)));
    cloud.after = (request) => {
      if (!request.startsWith("UPLOAD")) return;
      cloud.after = null;
      put("receipts", receipt("new", ago(0)));
      put("transactions", tx(T, ago(0), { ...pending, receipt_path: `local:${T}` }));
    };
    await sync();
    await sync();
    const path = String(cloud.tables.transactions.get(T)!.receipt_path);
    assert(cloud.files.get(path) === "new", `the cloud has the new photo, not ${cloud.files.get(path)}`);
  },

  async "a photo chosen while the old one downloads is not overwritten"() {
    await start();
    cloud.files.set(`${USER}/${T}.jpg`, "old");
    Object.assign(cloud.tables.transactions.get(T)!, {
      receipt_path: `${USER}/${T}.jpg`, updated_at: ago(MINUTE),
    });
    pulledAgo(HOUR);
    cloud.after = (request) => {
      if (!request.startsWith("DOWNLOAD")) return;
      cloud.after = null;
      put("receipts", receipt("new", ago(0)));
      put("transactions", tx(T, ago(0), { ...pending, receipt_path: `local:${T}` }));
    };
    await sync();
    assert(local("receipts").get(T)!.data_url === photo("new"), "the chosen photo is kept");
  },

  async "a photo saved just before its expense survives a running sync"() {
    await start();
    put("receipts", receipt("p", ago(0), uuid(9)));
    await sync();
    put("transactions", tx(uuid(9), ago(0), { ...pending, receipt_path: `local:${uuid(9)}` }));
    await sync();
    const path = String(cloud.tables.transactions.get(uuid(9))!.receipt_path);
    assert(cloud.files.get(path) === "p", "the photo was uploaded with the expense");
  },

  async "a trade of a deleted stock does not block the rest of the sync"() {
    await start();
    const at = ago(1000);
    put("holdings", row(uuid(20), at, { ...pending, name: "0050", kind: "stock", amount: 10, deleted_at: at }));
    put("stock_trades", row(uuid(21), at, {
      ...pending, holding_id: uuid(20), action: "buy", shares: 1, price: 10, total_amount: 10,
    }));
    put("recurring_rules", row(uuid(22), at, { ...pending, name: "房租", kind: "expense", amount: 1, day_of_month: 1 }));
    await sync();
    assert(cloud.tables.recurring_rules.has(uuid(22)), `the rule was uploaded: ${getSyncStatus().message}`);
    assert(getSyncStatus().status === "synced", "no permanent error");
    cloud.requests = [];
    await sync();
    assert(cloud.requests.length === 0, `no request is spent on it again: ${cloud.requests}`);
    Object.assign(local("holdings").get(uuid(20))!, { deleted_at: null, updated_at: ago(0), ...pending });
    await sync();
    assert(cloud.tables.stock_trades.has(uuid(21)), "undoing the deletion uploads the trade");
  },

  async "changes to a deleted stock's trades reach the other devices"() {
    await start();
    cloud.hideDeletedStockTrades = false; // Migration 033.
    const at = ago(1000);
    put("holdings", row(uuid(20), at, { ...pending, name: "0050", kind: "stock", amount: 10, deleted_at: at }));
    put("stock_trades", row(uuid(21), at, {
      ...pending, holding_id: uuid(20), action: "buy", shares: 1, price: 10, total_amount: 10,
    }));
    await sync();
    assert(cloud.tables.stock_trades.has(uuid(21)), "the trade is uploaded");
    assert(local("stock_trades").get(uuid(21))!.sync_status === "synced", "and no longer pending");
    Object.assign(cloud.tables.stock_trades.get(uuid(21))!, { note: "另一台改的", updated_at: ago(0) });
    pulledAgo(MINUTE);
    await sync();
    assert(local("stock_trades").get(uuid(21))!.note === "另一台改的", "an edit made elsewhere arrives");
  },

  async "one row the cloud refuses does not hold back every other edit"() {
    await start();
    cloud.refuse = (table, item) =>
      table === "transactions" && item.type === "invest"
        ? { status: 400, body: { code: "23514", message: "violates check constraint" } }
        : null;
    const at = ago(1000);
    for (let i = 0; i < 149; i += 1) put("transactions", tx(uuid(100 + i), at, pending));
    put("transactions", tx(uuid(300), at, { ...pending, type: "invest" }));
    put("holdings", row(uuid(20), at, { ...pending, name: "0050", kind: "stock", amount: 10 }));
    // References the refused row, so it has to wait with it.
    put("stock_trades", row(uuid(21), at, { ...pending, holding_id: uuid(20), source_tx_id: uuid(300) }));
    put("budgets", row(uuid(23), at, { ...pending, amount: 5, year: 2026, month: 0 }));
    await sync();
    assert(cloud.tables.transactions.size === 150, `${cloud.tables.transactions.size} of 150 uploaded`);
    assert(cloud.tables.budgets.has(uuid(23)), "later tables are uploaded");
    assert(!cloud.tables.stock_trades.has(uuid(21)), "a row that needs the refused one waits");
    assert(local("transactions").get(uuid(300))!.sync_status === "pending", "the refused row stays here");
    assert(getSyncStatus().status === "error", "and the badge says so");
    cloud.requests = [];
    await sync();
    assert(cloud.requests.length === 0, `no request is spent on it again: ${cloud.requests}`);
    assert(getSyncStatus().status === "error", "the badge still says so");
    cloud.refuse = null;
    await runSync({ forceFull: true });
    assert(cloud.tables.stock_trades.has(uuid(21)), "a full sync retries it");
    assert(getSyncStatus().status === "synced", "and clears the error");
  },

  async "a new device keeps an old emptied account that rows still use"() {
    resetCloud();
    seedCloud();
    const old = "2026-09-20T01:00:00.000Z";
    for (const id of [uuid(20), uuid(24)]) {
      cloud.tables.holdings.set(id, row(id, old, { name: id, kind: "savings", amount: 0 }));
    }
    cloud.tables.transactions.get(T)!.holding_id = uuid(20);
    newDevice();
    await sync();
    assert(!cloud.tables.holdings.get(uuid(20))!.deleted_at, "the account in use stays");
    assert(cloud.tables.holdings.get(uuid(24))!.deleted_at, "an unused empty one is still cleaned up");
  },

  async "a tag cleared a second after it was set stays cleared"() {
    await start();
    const set = Date.now() - 10_000;
    const at = (ms: number) => new Date(set + ms).toISOString();
    put("transactions", tx(T, at(0), { sync_status: "synced", tag: "treat" }));
    Object.assign(cloud.tables.transactions.get(T)!, { tag: null, updated_at: at(1000) });
    pulledAgo(MINUTE);
    await sync();
    assert(cloud.tables.transactions.get(T)!.tag === null, "the cloud keeps the cleared tag");
    assert(local("transactions").get(T)!.tag === null, "and this device takes it");
  },

  async "a price saved by a page that missed a sale does not turn the sold shares into cash"() {
    resetCloud();
    seedCloud();
    const [STOCK, BANK, BUY] = [uuid(50), uuid(52), uuid(60)];
    const old = ago(48 * HOUR);
    cloud.tables.holdings.set(BANK, row(BANK, old, { name: "活存", kind: "savings", amount: 1000 }));
    cloud.tables.holdings.set(STOCK, row(STOCK, old, {
      name: "0050", ticker: "0050", kind: "stock", market: "TW", shares: 100, cost_basis: 9001,
      native_cost_basis: 9001, market_price: 90, realized_pnl: 0, amount: 9000,
    }));
    cloud.tables.stock_trades.set(BUY, row(BUY, old, {
      holding_id: STOCK, bank_holding_id: BANK, action: "buy", trade_date: "2026-12-01",
      settlement_status: "settled", shares: 100, price: 90, fee: 1, tax: 0, total_amount: 9001, source_tx_id: null,
    }));
    const pc = newDevice();
    await sync();
    const phone = newDevice();
    await sync();
    await createStockTrade(BOOK, {
      holding_id: STOCK, bank_holding_id: BANK, action: "sell", trade_date: "2026-12-29", shares: 50, price: 95,
    });
    await sync();
    switchDevice(pc);
    pulledAgo(10 * MINUTE);
    await updateStockMarketPrice(STOCK, 95);
    await sync();
    switchDevice(phone);
    pulledAgo(10 * MINUTE);
    await sync();
    await resyncStockHoldings(BOOK);
    const stored = local("holdings").get(STOCK);
    assert(stored?.shares === 50 && stored.amount === 50 * 95, `50 shares x 95, got ${stored?.shares} / ${stored?.amount}`);
  },

  async "a monthly entry that arrives after its marker is not taken from the bank twice"() {
    const [bank, account, rent] = [uuid(20), uuid(21), uuid(40)];
    const entry = recurringTransactionId(rent, "2026-12");
    const old = ago(48 * HOUR);
    const rule = (at: string, last_posted: string | null) =>
      row(rent, at, {
        name: "房租", kind: "expense", amount: 1000, day_of_month: 1, start_month: "2026-12",
        end_month: null, account_id: account, category_id: uuid(2), holding_id: bank,
        target_holding_id: null, reimbursable_amount: null, held_amount: null, held_name: null,
        last_posted, last_error: null, sort_order: 0,
      });
    const balance = (at: string, amount: number) => row(bank, at, { name: "活存", kind: "savings", amount });
    const begin = async () => {
      resetCloud();
      seedCloud();
      cloud.tables.accounts.set(account, row(account, old, { name: "銀行", type: "bank", sort_order: 1 }));
      cloud.tables.holdings.set(bank, balance(old, 5000));
      cloud.tables.recurring_rules.set(rent, rule(old, null));
      newDevice();
      await sync();
      pulledAgo(HOUR);
      // Another device posts the rent and uploads while this one is reading: the
      // entries were read just before, the balance and the marker just after.
      cloud.after = (request) => {
        if (request !== "GET transactions") return;
        cloud.after = null;
        const at = ago(0);
        cloud.tables.holdings.set(bank, balance(at, 4000));
        cloud.tables.transactions.set(entry, tx(entry, at, { amount: 1000, account_id: account, holding_id: bank }));
        cloud.tables.recurring_rules.set(rent, rule(at, "2026-12"));
      };
      await sync();
      assert(!local("transactions").has(entry), "the entry itself has not arrived yet");
    };

    setOwnerId(USER);
    await begin();
    await postDueRecurring(BOOK, "2026-12-29");
    await sync();
    assert(local("transactions").has(entry), "the entry is here now");
    assert(local("holdings").get(bank)!.amount === 4000, `bank ${local("holdings").get(bank)!.amount}`);
    assert(cloud.tables.holdings.get(bank)!.amount === 4000, "the cloud's balance is untouched");

    await begin();
    network.onLine = false;
    await postDueRecurring(BOOK, "2026-12-29");
    assert(local("holdings").get(bank)!.amount === 4000, "offline it waits for the entry");
  },

  async "a bank balance keeps what two devices recorded without knowing of each other"() {
    const bank = uuid(20);
    const account = uuid(21);
    const other = uuid(22);
    const devices: Record<string, ReturnType<typeof newDevice>> = {};
    const onDevice = (name: string) => {
      switchDevice(devices[name]);
      localStorage.setItem("ledger_client_id", name);
    };
    const begin = async () => {
      resetCloud();
      seedCloud();
      const old = ago(48 * HOUR);
      cloud.tables.accounts.set(account, row(account, old, { name: "銀行", type: "bank", sort_order: 1 }));
      cloud.tables.holdings.set(bank, row(bank, old, { name: "活存", kind: "savings", amount: 1000 }));
      cloud.tables.holdings.set(other, row(other, old, { name: "另一個活存", kind: "savings", amount: 1000 }));
      for (const name of ["pc", "phone"]) {
        devices[name] = newDevice();
        onDevice(name);
        await sync();
      }
    };
    const spend = (amount: number, type: "expense" | "income" = "expense") =>
      createTransaction(BOOK, {
        type, amount, date: "2026-12-29", note: "", account_id: account, category_id: null, holding_id: bank,
      });
    const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    const settle = async (expected: number, label: string, elsewhere = 1000) => {
      for (const name of ["pc", "phone", "pc", "phone"]) {
        onDevice(name);
        pulledAgo(HOUR);
        await sync();
      }
      for (const name of ["pc", "phone"]) {
        onDevice(name);
        const here = local("holdings").get(bank)!;
        assert(here.amount === expected, `${label}: ${name} ${here.amount}, expected ${expected}`);
        assert(here.sync_status === "synced" && !here.moved_from, `${label}: ${name} has nothing waiting`);
      }
      const there = cloud.tables.holdings.get(bank)!;
      assert(there.amount === expected && !("moved_from" in there), `${label}: cloud ${there.amount}`);
      const amounts = [cloud.tables.holdings.get(other)!.amount];
      for (const name of ["pc", "phone"]) {
        onDevice(name);
        amounts.push(local("holdings").get(other)!.amount);
      }
      assert(amounts.every((amount) => amount === elsewhere), `${label}: other bank ${amounts}, expected ${elsewhere}`);
      const sent = [...cloud.tables.transactions.values()];
      assert(sent.every((entry) => !("moved_from" in entry)), `${label}: the entries carry no device field`);
    };

    for (const [first, second] of [["pc", "phone"], ["phone", "pc"]]) {
      await begin();
      onDevice("pc"); await spend(100); await later();
      onDevice("phone"); await spend(50); await spend(20, "income");
      // The later entry may also be the first to arrive.
      onDevice(first); await sync();
      onDevice(second); await sync();
      await settle(870, `${first} first`);
      // Afterwards both go on as usual.
      onDevice("pc"); await spend(70); await sync();
      await settle(800, "the next entry");
    }

    await begin();
    onDevice("pc"); const mine = (await spend(100))!; await sync();
    await settle(900, "one entry");
    onDevice("phone"); await updateTransaction(mine.id, { amount: 130 }); await later();
    onDevice("pc"); await spend(50); await sync();
    await settle(820, "a corrected entry");
    onDevice("phone"); await softDeleteTransaction(mine.id); await later();
    onDevice("pc"); await spend(10); await sync();
    await settle(940, "a deleted entry");

    // A balance typed from the bank's own figure is the balance.
    onDevice("phone"); await spend(40); await sync(); await later();
    onDevice("pc"); await updateHolding(bank, { amount: 700 }); await sync();
    await settle(700, "typed by hand");

    // One entry corrected on both, and one of them moved it to another bank:
    // the later version stays, and the other bank gets its money back.
    for (const [first, second] of [["pc", "phone"], ["phone", "pc"]]) {
      await begin();
      onDevice("pc"); const shared = (await spend(100))!; await sync();
      await settle(900, "one shared entry");
      onDevice("pc"); await updateTransaction(shared.id, { holding_id: other }); await later();
      onDevice("phone"); await updateTransaction(shared.id, { amount: 130 });
      onDevice(first); await sync();
      onDevice(second); await sync();
      await settle(870, `moved, then corrected, ${first} first`);

      onDevice("pc"); await updateTransaction(shared.id, { amount: 140 }); await later();
      onDevice("phone"); await updateTransaction(shared.id, { holding_id: other });
      onDevice(first); await sync();
      onDevice(second); await sync();
      await settle(1000, `corrected, then moved, ${first} first`, 870);

      onDevice("pc"); await updateTransaction(shared.id, { holding_id: bank }); await later();
      onDevice("phone"); await softDeleteTransaction(shared.id);
      onDevice(first); await sync();
      onDevice(second); await sync();
      await settle(1000, `moved, then deleted, ${first} first`);
    }
  },

  async "an unchanged ledger costs one incremental pull and no writes"() {
    await start();
    await sync();
    assert(!cloud.requests.length, "a fresh pull is reused");
    pulledAgo(MINUTE);
    await sync();
    assert(cloud.requests.length === TABLES.length, `requests: ${cloud.requests}`);
    assert(local("books").has(BOOK) && local("books").size === 1, "still one book");
  },
};

async function main() {
  const failed: string[] = [];
  for (const [name, run] of Object.entries(scenarios)) {
    try {
      await run();
    } catch (error) {
      failed.push(`${name}: ${error instanceof Error ? error.message : error}`);
    } finally {
      await waitForSyncIdle();
      network.onLine = true;
    }
  }
  if (failed.length) throw new Error(`\n- ${failed.join("\n- ")}`);
  console.log(`sync engine tests ok (${Object.keys(scenarios).length})`);
}

main().then(
  () => process.exit(0), // The auth client keeps a refresh timer running.
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
