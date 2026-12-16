"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { accountLabel } from "@/lib/account-name";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/components/AuthProvider";
import { todayLocal } from "@/lib/format";
import { getMaturingHoldings } from "@/lib/holding-maturity";
import { useHoldings } from "@/lib/hooks/useLedgerData";
import { getSyncStatus, subscribeSyncStatus } from "@/lib/sync/engine";
import type { SyncUiStatus } from "@/lib/types";

interface MoreLinkItem {
  href: string;
  title: string;
  description: string;
  badge?: string;
  badgeColor?: string;
}

interface MoreSection {
  title: string;
  items: MoreLinkItem[];
}

const SYNC_BADGE_MAP: Record<
  SyncUiStatus,
  { label: string; color: string } | null
> = {
  offline: { label: "離線", color: "text-zinc-600" },
  syncing: { label: "同步中", color: "text-sky-700" },
  synced: { label: "已同步", color: "text-[var(--accent)]" },
  error: { label: "同步失敗", color: "text-rose-600" },
  local: null,
};

export function MorePage() {
  const { user } = useAuth();
  const holdings = useHoldings();
  const today = todayLocal();
  const [syncStatus, setSyncStatus] = useState<SyncUiStatus>(
    () => getSyncStatus().status,
  );

  useEffect(() => {
    return subscribeSyncStatus((status) => {
      setSyncStatus(status);
    });
  }, []);

  const syncBadge = user ? SYNC_BADGE_MAP[syncStatus] : null;

  const maturingHoldings = useMemo(
    () => getMaturingHoldings(holdings, today),
    [holdings, today],
  );

  const sections: MoreSection[] = [
    {
      title: "常用管理",
      items: [
        {
          href: "/categories",
          title: "分類",
          description: "收入與支出分類與自訂排序",
        },
        {
          href: "/budgets",
          title: "預算",
          description: "年度與每月支出上限",
        },
        {
          href: "/recurring",
          title: "每月固定",
          description: "薪水、房租、訂閱等自動記帳",
        },
      ],
    },
    {
      title: "帳號與系統",
      items: [
        {
          href: "/notifications",
          title: "通知",
          description: "早上股票與卡費提醒、晚上記帳提醒",
        },
        {
          href: "/backup",
          title: "備份",
          description: "下載完整備份、從備份還原、匯出 CSV",
        },
        {
          href: "/settings",
          title: user ? "帳號設定" : "登入設定",
          description: user
            ? `已登入 ${accountLabel(user)} · 密碼修改、雲端同步`
            : "開啟跨裝置雲端同步",
          badge: syncBadge?.label,
          badgeColor: syncBadge?.color,
        },
      ],
    },
  ];

  return (
    <AppShell title="更多">
      <div className="space-y-4">
        {maturingHoldings.length > 0 ? (
          <Link
            href="/holdings"
            className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-sky-200/80 bg-sky-50/80 px-4 py-3 text-left transition active:bg-sky-100"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="inline-flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-sky-500 text-white shadow-2xs"
                aria-hidden
              >
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-sky-950">
                  定存／合約到期提醒（{maturingHoldings.length} 筆）
                </p>
                <p className="truncate text-[11px] text-sky-800/90">
                  {maturingHoldings[0].holding.name} {maturingHoldings[0].label}
                </p>
              </div>
            </div>
            <span className="shrink-0 text-xs font-medium text-sky-900">
              前往存款 ›
            </span>
          </Link>
        ) : null}

        {sections.map((section) => (
          <div key={section.title} className="space-y-1.5">
            <h2 className="px-1 text-xs font-medium text-[var(--muted)]">
              {section.title}
            </h2>
            <ul className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
              {section.items.map((item, index) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className={[
                      "flex min-h-14 items-center justify-between gap-3 px-4 py-3 transition active:bg-[var(--paper)]",
                      index > 0 ? "border-t border-[var(--line)]" : "",
                    ].join(" ")}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[var(--ink)]">
                        {item.title}
                        {item.badge ? (
                          <span
                            className={`ml-2 rounded-md px-1.5 py-0.5 text-xs font-normal ${
                              item.badgeColor ?? "text-[var(--accent)]"
                            }`}
                          >
                            {item.badge}
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--muted)]">
                        {item.description}
                      </p>
                    </div>
                    <span className="text-[var(--muted)]" aria-hidden>
                      ›
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </AppShell>
  );
}
