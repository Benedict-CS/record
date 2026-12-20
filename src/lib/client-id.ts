import { safeStorage } from "@/lib/safe-storage";
const STORAGE_KEY = "ledger_client_id";
// Kept in memory too: with storage blocked the id must still be stable for the session.
let memoryId: string | null = null;

export function getClientId(): string {
  if (typeof window === "undefined") {
    return "server";
  }

  let id = safeStorage.get(STORAGE_KEY) ?? memoryId;
  if (!id) {
    id = crypto.randomUUID();
    safeStorage.set(STORAGE_KEY, id);
  }
  memoryId = id;
  return id;
}
