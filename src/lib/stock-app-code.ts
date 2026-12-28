import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Connection codes for the stock app (server only). A code lets its holder read
 * the stock trades of one account, nothing else.
 *
 * 16 bytes user id + 4 bytes expiry (Unix seconds, 0 = none) + 16 bytes HMAC,
 * written as 48 base64url characters. No code is stored anywhere: a new
 * STOCK_APP_SECRET disconnects every device at once.
 */
const ID_BYTES = 16;
const SIGNED_BYTES = ID_BYTES + 4;
const MAC_BYTES = 16;
const CODE = /^[\w-]{48}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The signing secret, or null when the connection is not set up. */
export function stockAppSecret(): string | null {
  const secret = process.env.STOCK_APP_SECRET ?? "";
  return secret.length >= 32 ? secret : null;
}

function macOf(signed: Buffer, secret: string): Buffer {
  return createHmac("sha256", secret).update("record/stock-app/v1").update(signed).digest().subarray(0, MAC_BYTES);
}

/** `expiresAt` in ms. Without it the code works until the secret changes. */
export function makeStockAppCode(userId: string, secret: string, expiresAt?: number): string {
  if (!UUID.test(userId)) throw new Error("not a user id");
  const signed = Buffer.alloc(SIGNED_BYTES);
  signed.write(userId.replace(/-/g, ""), "hex");
  if (expiresAt !== undefined) signed.writeUInt32BE(Math.max(1, Math.floor(expiresAt / 1000)), ID_BYTES);
  return Buffer.concat([signed, macOf(signed, secret)]).toString("base64url");
}

/** Whose trades the code opens, or null when it is forged, cut off or expired. */
export function readStockAppCode(
  code: unknown,
  secret: string,
  now = Date.now(),
): { userId: string; temporary: boolean } | null {
  if (typeof code !== "string" || !CODE.test(code)) return null;
  const bytes = Buffer.from(code, "base64url");
  const signed = bytes.subarray(0, SIGNED_BYTES);
  if (!timingSafeEqual(bytes.subarray(SIGNED_BYTES), macOf(signed, secret))) return null;
  const expires = signed.readUInt32BE(ID_BYTES);
  if (expires !== 0 && expires * 1000 <= now) return null;
  const userId = signed
    .toString("hex", 0, ID_BYTES)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return { userId, temporary: expires !== 0 };
}
