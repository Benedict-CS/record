"use client";

import { safeStorage } from "@/lib/safe-storage";
import { useSyncExternalStore } from "react";
import { MONTHLY_RENT_RESERVE_TWD } from "./taiwan-business-day";

const STORAGE_KEY = "record:monthly-rent-reserve-twd";
const CHANGE_EVENT = "record:monthly-rent-reserve-change";
let cachedValue = MONTHLY_RENT_RESERVE_TWD;

function readValue() {
  if (typeof window === "undefined") return MONTHLY_RENT_RESERVE_TWD;
  try {
    const stored = safeStorage.get(STORAGE_KEY);
    const amount = stored == null ? cachedValue : Number(stored);
    if (Number.isSafeInteger(amount) && amount >= 0 && amount <= 1_000_000) {
      cachedValue = amount;
    }
  } catch {
    // Keep the in-memory/default amount if browser storage is unavailable.
  }
  return cachedValue;
}

function subscribe(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", listener);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

export function useMonthlyRentReserveTwd() {
  return useSyncExternalStore(
    subscribe,
    readValue,
    () => MONTHLY_RENT_RESERVE_TWD,
  );
}

export function setMonthlyRentReserveTwd(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000) return;
  cachedValue = amount;
  if (typeof window !== "undefined") {
    try {
      safeStorage.set(STORAGE_KEY, String(amount));
    } catch {
      // The setting still applies to the current session.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}
