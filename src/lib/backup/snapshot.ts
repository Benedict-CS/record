import Dexie, { type EntityTable } from "dexie";

/**
 * One automatic "before restore" copy, kept on this device only so a restore
 * can be undone even if the safety download was blocked or lost.
 * Separate IndexedDB database so the main `ledger_db` schema is untouched.
 */
interface RestoreSnapshot {
  id: "latest";
  created_at: string;
  owner_id: string | null;
  json: string;
}

class SnapshotDB extends Dexie {
  snapshots!: EntityTable<RestoreSnapshot, "id">;
  constructor() {
    super("record_restore_snapshot");
    this.version(1).stores({ snapshots: "id" });
  }
}

let instance: SnapshotDB | null = null;
function snapshotDb(): SnapshotDB {
  instance ??= new SnapshotDB();
  return instance;
}

export async function saveRestoreSnapshot(json: string, ownerId: string | null): Promise<void> {
  // The older copy goes first. If this one does not fit on the device, 復原上一次還原
  // must not bring back a state from before an earlier restore.
  await clearRestoreSnapshot();
  await snapshotDb().snapshots.put({
    id: "latest",
    created_at: new Date().toISOString(),
    owner_id: ownerId,
    json,
  });
}

export async function getRestoreSnapshot(
  ownerId: string | null,
): Promise<{ createdAt: string; json: string } | null> {
  try {
    const row = await snapshotDb().snapshots.get("latest");
    if (!row || (row.owner_id ?? null) !== ownerId) return null;
    return { createdAt: row.created_at, json: row.json };
  } catch {
    return null;
  }
}

export async function clearRestoreSnapshot(): Promise<void> {
  try {
    await snapshotDb().snapshots.delete("latest");
  } catch {
    // Nothing to clear.
  }
}
