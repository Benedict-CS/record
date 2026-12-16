"use client";

import { useState, useSyncExternalStore } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ToastProvider";
import {
  getNotificationPermission,
  getNotificationPermissionServerSnapshot,
  getReminderSettingsServerSnapshot,
  getReminderSettingsSnapshot,
  requestNotificationPermission,
  setReminderSettings,
  subscribeNotificationPermission,
  subscribeReminderSettings,
} from "@/lib/reminder";
import { syncPushSubscription } from "@/lib/push/cloud";

/**
 * Evening reminder time. The daily server job runs around 21:00 Taipei on the
 * free plan (±1h), so 20:00 guarantees it is already due when the job runs.
 */
const EVENING_TIME = "20:00";

const softGreen = "min-h-11 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60";
const softPlain = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 text-sm font-medium text-[var(--muted)] transition hover:text-[var(--ink)] active:scale-[0.99]";

/** 帳號設定 → 通知: one switch for phone push (morning digest + evening nudge). */
export function NotificationPanel() {
  const { user } = useAuth();
  const { show } = useToast();
  const settings = useSyncExternalStore(
    subscribeReminderSettings,
    getReminderSettingsSnapshot,
    getReminderSettingsServerSnapshot,
  );
  const permission = useSyncExternalStore(
    subscribeNotificationPermission,
    getNotificationPermission,
    getNotificationPermissionServerSnapshot,
  );
  const [busy, setBusy] = useState(false);
  const on = settings.enabled && permission === "granted";

  async function enable() {
    setBusy(true);
    try {
      const outcome = await requestNotificationPermission();
      if (outcome !== "granted") {
        show(
          outcome === "unsupported"
            ? "這個瀏覽器不支援通知；iPhone 請先「加入主畫面」再從主畫面打開"
            : "通知被封鎖了，請到手機設定 → 通知，允許記帳本",
          { variant: "error" },
        );
        return;
      }
      setReminderSettings({ enabled: true, time: EVENING_TIME });
      const synced = await syncPushSubscription();
      show(
        synced ? "已開啟通知" : user ? "已開啟，雲端推播稍後同步" : "已開啟（登入後才會收到關掉 App 時的推播）",
        { variant: "success" },
      );
    } finally {
      setBusy(false);
    }
  }

  function disable() {
    setReminderSettings({ enabled: false, time: settings.time || EVENING_TIME });
    show("已關閉通知", { variant: "success" });
  }

  return (
    <section className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4" aria-label="通知">
      <div>
        <h2 className="text-sm font-semibold text-[var(--ink)]">通知</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
          {on ? "已開啟，" : ""}關掉 App 也會收到（每天最多兩則）：
        </p>
        <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-[var(--muted)]">
          <li>・早上 8:30 左右：今天要買 0050、明天 VOO 要備款、美股要確認實扣、卡費帳單與截止日（沒事就不發）</li>
          <li>・晚上 9 點左右：今天還沒記帳才提醒</li>
        </ul>
      </div>
      {on ? (
        <button type="button" onClick={disable} className={softPlain}>
          關閉通知
        </button>
      ) : (
        <button type="button" onClick={() => void enable()} disabled={busy} className={softGreen}>
          {busy ? "…" : "開啟通知"}
        </button>
      )}
      {permission === "denied" ? (
        <p className="text-[11px] text-[#B45309]">通知目前被封鎖：請到手機設定 → 通知 → 允許記帳本，再回來按一次。</p>
      ) : null}
    </section>
  );
}
