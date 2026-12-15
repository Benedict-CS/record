import { getClientId } from "@/lib/client-id";
import { deleteReceipt, getReceipt, putReceipt } from "@/lib/db/receipts";
import { db } from "@/lib/db/schema";
import { isLocalReceiptPath } from "@/lib/receipt";
import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "receipts";

/**
 * A photo that failed to upload or download (bucket missing, object deleted,
 * policy refused) is not retried on every sync, which would spend a storage
 * request each time. Kept in memory: a reload retries straight away.
 */
const RETRY_AFTER_MS = 30 * 60 * 1000;
const uploadRetryAt = new Map<string, number>();
const downloadRetryAt = new Map<string, number>();

function coolingDown(map: Map<string, number>, key: string, now = Date.now()) {
  const at = map.get(key);
  if (at == null) return false;
  if (now >= at) {
    map.delete(key);
    return false;
  }
  return true;
}

export async function pushLocalReceipts(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  const rows = await db.receipts.toArray();
  for (const row of rows) {
    const tx = await db.transactions.get(row.id);
    if (!tx || tx.deleted_at) {
      await deleteReceipt(row.id);
      continue;
    }
    if (tx.user_id !== userId) continue;
    if (tx.receipt_path && !isLocalReceiptPath(tx.receipt_path)) continue;
    if (coolingDown(uploadRetryAt, row.id)) continue;
    try {
      const blob = await (await fetch(row.data_url)).blob();
      const path = `${userId}/${row.id}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
        upsert: true,
        contentType: row.mime || "image/jpeg",
      });
      if (error) {
        uploadRetryAt.set(row.id, Date.now() + RETRY_AFTER_MS);
        continue;
      }
      uploadRetryAt.delete(row.id);
      await db.transactions.update(row.id, {
        receipt_path: path,
        updated_at: new Date().toISOString(),
        client_id: getClientId(),
        sync_status: "pending",
      });
    } catch {
      // Offline or bucket missing: keep the local photo.
      uploadRetryAt.set(row.id, Date.now() + RETRY_AFTER_MS);
    }
  }
}

export async function pullMissingReceipts(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  const rows = await db.transactions
    .where("user_id")
    .equals(userId)
    .filter(
      (row) =>
        Boolean(row.receipt_path) &&
        !row.deleted_at &&
        !isLocalReceiptPath(row.receipt_path),
    )
    .toArray();
  for (const row of rows) {
    if (await getReceipt(row.id)) continue;
    const path = row.receipt_path;
    if (!path) continue;
    if (coolingDown(downloadRetryAt, path)) continue;
    try {
      const { data, error } = await supabase.storage.from(BUCKET).download(path);
      if (error || !data) {
        downloadRetryAt.set(path, Date.now() + RETRY_AFTER_MS);
        continue;
      }
      downloadRetryAt.delete(path);
      const dataUrl = await blobToDataUrl(data);
      await putReceipt({
        id: row.id,
        mime: data.type || "image/jpeg",
        dataUrl,
      });
    } catch {
      // Fine: the list can still show a 收據 mark without the bytes.
      downloadRetryAt.set(path, Date.now() + RETRY_AFTER_MS);
    }
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(blob);
  });
}
