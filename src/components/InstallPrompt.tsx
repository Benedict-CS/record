"use client";

import { safeStorage } from "@/lib/safe-storage";
import { useCallback, useEffect, useRef, useState } from "react";

const DISMISS_KEY = "ledger:install-prompt-dismissed";
/** Chromium fires beforeinstallprompt right after load; wait before assuming iOS. */
const IOS_HINT_DELAY = 1500;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // iOS Safari predates display-mode and exposes its own flag.
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIosSafari() {
  const ua = navigator.userAgent;
  const iOS = /iPad|iPhone|iPod/.test(ua) ||
    // iPadOS 13+ reports itself as a Mac.
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  // Chrome / Firefox on iOS cannot install to the home screen.
  return iOS && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

function readDismissed() {
  try {
    return safeStorage.get(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed() {
  try {
    safeStorage.set(DISMISS_KEY, "1");
  } catch {
    // Private mode / blocked storage: the hint simply comes back next visit.
  }
}

/**
 * Invites the user to install the app. Uses the native `beforeinstallprompt`
 * flow where available and falls back to describing iOS Safari's 分享 →
 * 加入主畫面 steps. Renders nothing when already installed or once dismissed.
 */
export function InstallPrompt() {
  const [mode, setMode] = useState<"native" | "ios" | null>(null);
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isStandalone() || readDismissed()) return;

    const onBeforeInstallPrompt = (event: Event) => {
      // Keep the event so the banner's button can open the native dialog.
      event.preventDefault();
      deferredRef.current = event as BeforeInstallPromptEvent;
      setMode("native");
    };

    const onInstalled = () => {
      deferredRef.current = null;
      setMode(null);
      writeDismissed();
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);

    // iOS has no install event, so show the manual hint once instead.
    const timer = window.setTimeout(() => {
      if (!deferredRef.current && isIosSafari()) {
        setMode("ios");
      }
    }, IOS_HINT_DELAY);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      window.clearTimeout(timer);
    };
  }, []);

  const dismiss = useCallback(() => {
    setMode(null);
    writeDismissed();
  }, []);

  const install = useCallback(async () => {
    const deferred = deferredRef.current;
    if (!deferred) return;
    deferredRef.current = null;
    setMode(null);
    try {
      await deferred.prompt();
      await deferred.userChoice;
    } catch {
      // Dialog already consumed or refused; nothing useful to recover.
    }
    // Either way the browser won't offer this event again for a while.
    writeDismissed();
  }, []);

  if (!mode) return null;

  return (
    <div
      className="pointer-events-auto flex min-h-11 items-center gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3"
      role="complementary"
      aria-label="安裝提示"
    >
      <p className="min-w-0 flex-1 truncate text-sm text-[var(--ink)]">
        {mode === "ios" ? "分享 → 加入主畫面" : "加入主畫面，離線也能記帳"}
      </p>
      {mode === "native" ? (
        <button
          type="button"
          onClick={install}
          className="shrink-0 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] shadow-2xs hover:bg-[#D1FAE5] tap-area min-h-9 px-3 text-xs font-semibold transition active:scale-[0.98]"
        >
          加入
        </button>
      ) : null}
      <button
        type="button"
        onClick={dismiss}
        aria-label="關閉安裝提示"
        className="touch-target -mr-2 inline-flex shrink-0 items-center justify-center rounded-lg text-base leading-none text-[var(--muted)]"
      >
        ×
      </button>
    </div>
  );
}
