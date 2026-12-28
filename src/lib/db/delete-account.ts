import { clearRestoreSnapshot, getRestoreSnapshot } from "@/lib/backup/snapshot";
import { safeStorage } from "@/lib/safe-storage";
import { activeBookStorageKey, assetHistoryKey } from "@/lib/db/owner";
import { db } from "@/lib/db/schema";

/** Ledger tables stamped with user_id. Logged-out rows (null) stay. */
const OWNED_TABLES = [
  "books",
  "accounts",
  "categories",
  "transactions",
  "budgets",
  "templates",
  "holdings",
  "recurring_rules",
  "stock_trades",
] as const;

export function syncStateId(userId: string) {
  return `user:${userId}`;
}

/** Drop this account's rows on this device. Does not touch the cloud. */
export async function removeLocalAccount(userId: string): Promise<void> {
  if (!userId) return;
  const tables = OWNED_TABLES.map((name) => db.table(name));
  await db.transaction("rw", [...tables, db.receipts, db.sync_state], async () => {
    // Receipt photos share the transaction id and carry no user_id.
    const receiptIds = await db.transactions.where("user_id").equals(userId).primaryKeys();
    await db.receipts.bulkDelete(receiptIds);
    for (const name of OWNED_TABLES) {
      await db.table(name).where("user_id").equals(userId).delete();
    }
    await db.sync_state.delete(syncStateId(userId));
  });
  // The copy kept for「復原上一次還原」holds the whole ledger too.
  if (await getRestoreSnapshot(userId)) await clearRestoreSnapshot();
  if (typeof localStorage !== "undefined") {
    safeStorage.remove(activeBookStorageKey(userId));
    safeStorage.remove(assetHistoryKey(userId));
  }
}
