"use client";

import { useEffect, useState } from "react";
import { isBackupLate, type AutoBackupStatus as Status } from "@/lib/backup/status";
import { formatMonthDay } from "@/lib/format";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { createClient } from "@/lib/supabase/client";

const APPS = [
  ["sleep", "睡眠"],
  ["health", "健康"],
  ["workout", "健身"],
] as const;

async function load(): Promise<Status | null> {
  try {
    const { data } = await createClient().auth.getSession();
    if (!data.session) return null;
    const response = await fetch("/api/backup/status", {
      headers: { authorization: `Bearer ${data.session.access_token}` },
    });
    return response.ok ? ((await response.json()) as Status) : null;
  } catch {
    return null;
  }
}

function Row({ label, date, today, none }: { label: string; date: string | null; today: string; none: string }) {
  const late = date !== null && isBackupLate(date, today);
  return (
    <li className="flex items-baseline justify-between gap-3">
      <span className="text-[var(--muted)]">{label}</span>
      <span className={`text-right font-medium tabular-nums ${late ? "text-rose-700" : date ? "text-[#15803D]" : "text-[var(--muted)]"}`}>
        {date === null ? none : late ? `停在 ${formatMonthDay(date)}，超過 8 天沒有新備份` : `${formatMonthDay(date)}，成功`}
      </span>
    </li>
  );
}

/** Weekly server backups, asked once each time the backup page opens. */
export function AutoBackupStatus() {
  const today = useTodayLocal();
  const [status, setStatus] = useState<Status | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    void load().then((next) => {
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5 text-xs">
      <p className="font-medium text-[var(--ink)]">
        上次自動備份<span className="font-normal text-[var(--muted)]">（每週一清晨）</span>
      </p>
      {status ? (
        <ul className="mt-1.5 space-y-1">
          <Row label="記帳本" date={status.record} today={today} none="還沒有，下週一會備份" />
          {status.apps !== undefined
            ? APPS.map(([key, label]) => (
                <Row key={key} label={label} date={status.apps?.[key] ?? null} today={today} none="暫時查不到" />
              ))
            : null}
        </ul>
      ) : (
        <p className="mt-1.5 text-[var(--muted)]">{status === undefined ? "讀取中…" : "暫時查不到，請稍後再看。"}</p>
      )}
    </div>
  );
}
