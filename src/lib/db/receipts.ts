import { db } from "@/lib/db/schema";
import { localReceiptPath } from "@/lib/receipt";
import type { ReceiptBlob } from "@/lib/types";

export async function getReceipt(id: string): Promise<ReceiptBlob | undefined> {
  return db.receipts.get(id);
}

export async function putReceipt(input: {
  id: string;
  mime: string;
  dataUrl: string;
}): Promise<string> {
  const row: ReceiptBlob = {
    id: input.id,
    mime: input.mime,
    data_url: input.dataUrl,
    updated_at: new Date().toISOString(),
  };
  await db.receipts.put(row);
  return localReceiptPath(input.id);
}

/** What a save does to the photo of an entry; null leaves it alone. */
export type ReceiptChange = { mime: string; dataUrl: string } | "remove" | null;

/**
 * Store an entry and its photo together. When the entry is refused (the bank
 * holds too little, for example), the photo it had stays as well.
 */
export async function saveWithReceipt(
  id: string,
  change: ReceiptChange,
  save: () => Promise<unknown>,
): Promise<void> {
  await db.transaction("rw", db.receipts, db.transactions, db.holdings, db.accounts, async () => {
    await save();
    if (change === "remove") await deleteReceipt(id);
    else if (change) await putReceipt({ id, ...change });
  });
}

export async function deleteReceipt(id: string): Promise<void> {
  await db.receipts.delete(id);
}
