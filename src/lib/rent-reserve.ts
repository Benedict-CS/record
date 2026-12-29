"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { User } from "@supabase/supabase-js";
import { getOwnerId } from "@/lib/db/owner";
import { safeStorage } from "@/lib/safe-storage";
import { createClient } from "@/lib/supabase/client";
import { MONTHLY_RENT_RESERVE_TWD } from "./taiwan-business-day";

/**
 * 房租預留 is kept in the data of the sign-in account, so every device and a new
 * phone show the same amount. The app reads that data at each start anyway;
 * only a change costs a request.
 */
const ACCOUNT_FIELD = "rent_reserve_twd";
const STORAGE_KEY = "record:monthly-rent-reserve-twd";
const CHANGE_EVENT = "record:monthly-rent-reserve-change";

export type RentReserve = {
  amount: number;
  /** When the account data this amount was read from had last changed. */
  at?: string;
  /** Typed on this device and not in the account yet. */
  unsent?: boolean;
};

function isAmount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 1_000_000;
}

/** Reads the stored text; versions before 2026-12-30 stored only the number. */
export function parseRentReserve(text: string | null): RentReserve | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    // The old field also stored the usual amount when it was only touched.
    if (isAmount(value)) return value === MONTHLY_RENT_RESERVE_TWD ? null : { amount: value };
    const row = value as Partial<RentReserve> | null;
    return row && isAmount(row.amount) ? (row as RentReserve) : null;
  } catch {
    return null;
  }
}

/** Compares this device with the account: what to keep here, and whether to send it. */
export function matchRentReserve(
  stored: RentReserve | null,
  account: Pick<User, "updated_at" | "user_metadata">,
): { keep: RentReserve | null; send: boolean } {
  const amount: unknown = account.user_metadata?.[ACCOUNT_FIELD];
  if (stored?.unsent && amount !== stored.amount) return { keep: stored, send: true };
  // The sign-in stored on this device can be older than what the server said last time.
  if (stored?.at && Date.parse(account.updated_at ?? "") < Date.parse(stored.at)) {
    return { keep: stored, send: false };
  }
  if (!isAmount(amount)) return { keep: stored, send: stored !== null };
  return { keep: { amount, at: account.updated_at }, send: false };
}

const storageKey = () => {
  const owner = getOwnerId();
  return owner ? `${STORAGE_KEY}:${owner}` : STORAGE_KEY;
};
/** Used while the browser refuses to store anything. */
const inMemory = new Map<string, string>();

function read(): RentReserve | null {
  const key = storageKey();
  return parseRentReserve(
    inMemory.get(key) ?? safeStorage.get(key) ?? safeStorage.get(STORAGE_KEY),
  );
}

function write(reserve: RentReserve) {
  const key = storageKey();
  const text = JSON.stringify(reserve);
  if ((inMemory.get(key) ?? safeStorage.get(key)) === text) return;
  if (safeStorage.set(key, text)) {
    inMemory.delete(key);
    // The amount from before belongs to this account now, not to the next one.
    if (key !== STORAGE_KEY) safeStorage.remove(STORAGE_KEY);
  } else {
    inMemory.set(key, text);
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

let sending = false;
/** Amounts the account took since the app started; never sent twice by itself. */
const sent = new Set<string>();

async function sendRentReserve() {
  const owner = getOwnerId();
  if (!owner || sending) return;
  sending = true;
  try {
    const auth = createClient().auth;
    // Ask first: another device may have changed it since this one signed in.
    let user = (await auth.getUser()).data.user;
    for (let round = 0; round < 3 && user && user.id === owner && owner === getOwnerId(); round += 1) {
      const { keep, send } = matchRentReserve(read(), user);
      if (keep) write(keep);
      if (!keep || !send) return;
      const { data, error } = await auth.updateUser({ data: { [ACCOUNT_FIELD]: keep.amount } });
      if (error) return; // Still marked as unsent: tried again at the next start.
      sent.add(`${owner}:${keep.amount}`);
      user = data.user;
    }
  } catch {
    // Offline. The amount stays on this device until the next start.
  } finally {
    sending = false;
  }
}

function subscribe(listener: () => void) {
  const events = ["storage", CHANGE_EVENT, "ledger-owner-changed"];
  events.forEach((name) => window.addEventListener(name, listener));
  return () => events.forEach((name) => window.removeEventListener(name, listener));
}

export function useMonthlyRentReserveTwd(user: User | null) {
  useEffect(() => {
    if (!user || user.id !== getOwnerId()) return;
    const { keep, send } = matchRentReserve(read(), user);
    if (send && keep) {
      if (!sent.has(`${user.id}:${keep.amount}`)) void sendRentReserve();
    } else if (keep) {
      write(keep);
    }
  }, [user]);
  return useSyncExternalStore(
    subscribe,
    () => read()?.amount ?? MONTHLY_RENT_RESERVE_TWD,
    () => MONTHLY_RENT_RESERVE_TWD,
  );
}

export function setMonthlyRentReserveTwd(amount: number) {
  const stored = read();
  if (!isAmount(amount) || amount === (stored?.amount ?? MONTHLY_RENT_RESERVE_TWD)) return;
  write({ amount, at: stored?.at, unsent: getOwnerId() !== null });
  void sendRentReserve();
}
