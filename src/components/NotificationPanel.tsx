"use client";

import { useState, useSyncExternalStore } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ToastProvider";
import {
  DIGEST_NONE,
  anyDigest,
  getNotificationPermission,
  getNotificationPermissionServerSnapshot,
  getReminderSettingsServerSnapshot,
  getReminderSettingsSnapshot,
  requestNotificationPermission,
  setReminderSettings,
  subscribeNotificationPermission,
  subscribeReminderSettings,
  type DigestOptions,
  type ReminderSettings,
} from "@/lib/reminder";
import { syncPushSubscription } from "@/lib/push/cloud";

/** One daily server job per slot (free plan), so the evening time is a choice of three. */
const EVENING_TIMES = ["20:00", "21:00", "22:00"] as const;

const TOPICS: { key: keyof DigestOptions; label: string; hint: string }[] = [
  { key: "stocks", label: "0050 買進日", hint: "排程買進日早上提醒" },
  { key: "voo", label: "VOO", hint: "前一天提醒備款、還沒記錄、到扣款日要確認實扣" },
  { key: "cards", label: "信用卡", hint: "帳單出來（9 號）、截止前 2 天與當天" },
];

const softGreen = "min-h-11 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60";

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition ${checked ? "border-[#A7F3D0] bg-[#D1FAE5]" : "border-[var(--line)] bg-[var(--paper)]"}`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full shadow-2xs transition ${checked ? "translate-x-6 bg-[#0F7A5F]" : "translate-x-1 bg-white"}`}
      />
    </button>
  );
}

/** 帳號設定 → 通知: morning topics and the evening 記帳 reminder, chosen separately. */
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
  const digest = settings.digest ?? DIGEST_NONE;
  const granted = permission === "granted";
  const time = (EVENING_TIMES as readonly string[]).includes(settings.time) ? settings.time : "21:00";

  /** Ask for permission the first time something is switched on. */
  async function save(next: ReminderSettings) {
    const turningOn = next.enabled || anyDigest(next.digest);
    if (turningOn && !granted) {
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
      } finally {
        setBusy(false);
      }
    }
    setReminderSettings(next);
    if (turningOn) {
      const synced = await syncPushSubscription();
      if (!synced && !user) show("已儲存；登入後關掉 App 也會收到推播", { variant: "success" });
    }
  }

  return (
    <section className="space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-4" aria-label="通知">
      <div>
        <h2 className="text-sm font-semibold text-[var(--ink)]">通知</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">關掉 App 也會收到。沒事的日子不會發。</p>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-semibold text-[var(--ink)]">早上 8:30 左右</p>
        <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--paper)]">
          {TOPICS.map((topic) => (
            <li key={topic.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <span className="min-w-0">
                <span className="block text-sm text-[var(--ink)]">{topic.label}</span>
                <span className="block text-[11px] leading-snug text-[var(--muted)]">{topic.hint}</span>
              </span>
              <Switch
                label={`早上提醒：${topic.label}`}
                checked={granted && digest[topic.key]}
                onChange={(next) => void save({ ...settings, digest: { ...digest, [topic.key]: next } })}
              />
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-[var(--ink)]">晚上記帳提醒</span>
            <span className="block text-[11px] leading-snug text-[var(--muted)]">今天還沒記任何一筆才提醒</span>
          </span>
          <Switch
            label="晚上記帳提醒"
            checked={granted && settings.enabled}
            onChange={(next) => void save({ ...settings, enabled: next, time })}
          />
        </div>
        {granted && settings.enabled ? (
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="晚上提醒時間">
            {EVENING_TIMES.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={time === option}
                onClick={() => void save({ ...settings, enabled: true, time: option })}
                className={`min-h-10 rounded-xl text-xs tabular-nums transition ${time === option ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs" : "border border-[#E2E8F0] bg-white/80 font-medium text-[#556377]"}`}
              >
                {option}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {!granted ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void save({ ...settings, enabled: true, time, digest: { stocks: true, voo: true, cards: true } })}
          className={softGreen}
        >
          {busy ? "…" : "全部開啟"}
        </button>
      ) : null}
      {permission === "denied" ? (
        <p className="text-[11px] text-[#B45309]">通知目前被封鎖：請到手機設定 → 通知 → 允許記帳本，再回來開啟。</p>
      ) : null}
      <p className="text-[11px] leading-relaxed text-[var(--muted)]">時間是大約時間：免費方案的伺服器排程可能前後差幾十分鐘。</p>
    </section>
  );
}
