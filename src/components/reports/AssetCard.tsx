"use client";

import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useBook } from "@/components/BookProvider";
import { BottomSheet } from "@/components/BottomSheet";
import { Skeleton } from "@/components/Skeleton";
import { assetAxis, assetPoints, previousMonth, type AssetPoint } from "@/lib/assets/history";
import { assetParts, assetTotal } from "@/lib/assets/parts";
import { formatMoney, signedMoney } from "@/lib/format";
import { useAssetHistory } from "@/lib/hooks/useAssetHistory";
import {
  useCreditCardSummaryQuery,
  useHoldingsQuery,
  useInvestTransactionsQuery,
  useStockTradesQuery,
} from "@/lib/hooks/useLedgerData";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";

const AssetLineChart = dynamic(
  () => import("@/components/reports/AssetLineChart").then((mod) => mod.AssetLineChart),
  { ssr: false, loading: () => <Skeleton className="h-[200px] w-full sm:h-[230px]" /> },
);

/** A negative total reads "−$5", like every other amount in the app. */
function money(value: number, currency?: string) {
  return value < 0 ? signedMoney(value, currency) : formatMoney(value, currency);
}

/** The last year of month-ends and today, without axes: the shape only. */
function Sparkline({ points }: { points: readonly AssetPoint[] }) {
  const width = 88;
  const height = 36;
  const edge = 5;
  const shown = points.slice(-13);
  const [low, high] = assetAxis(shown.map((point) => point.total)).domain;
  const spots = shown.map((point, index) => ({
    x: edge + (index / (shown.length - 1)) * (width - edge * 2),
    y: height - edge - ((point.total - low) / (high - low)) * (height - edge * 2),
  }));
  const last = spots[spots.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0" aria-hidden>
      <polyline
        points={spots.map((spot) => `${spot.x.toFixed(1)},${spot.y.toFixed(1)}`).join(" ")}
        fill="none"
        stroke="#9AA8A1"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="4" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />
    </svg>
  );
}

function Row({ label, hint, value, strong }: { label: string; hint?: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-[var(--line)] pt-2 font-semibold" : ""}`}>
      <dt className={strong ? "text-[var(--ink)]" : "text-[var(--muted)]"}>
        {label}
        {hint ? <span className="mt-0.5 block text-[11px]">{hint}</span> : null}
      </dt>
      <dd className="shrink-0 font-semibold tabular-nums text-[var(--ink)]">{value}</dd>
    </div>
  );
}

/** 總資產 today against the last month-end; opens the line, the parts and the list. */
export function AssetCard({ quotes }: { quotes: ReadonlyMap<string, { close: number }> }) {
  const { user } = useAuth();
  const { book, bookId } = useBook();
  const holdings = useHoldingsQuery();
  const trades = useStockTradesQuery();
  const contributions = useInvestTransactionsQuery();
  const cards = useCreditCardSummaryQuery();
  const history = useAssetHistory();
  const today = useTodayLocal();
  const [open, setOpen] = useState(false);

  const currency = book?.currency;
  const rate = book?.stock_usd_twd_rate ?? 0;
  const cardDebt = cards.summary.totalDebt;
  const parts = useMemo(
    () => assetParts({
      holdings: holdings.items, trades: trades.items, contributions: contributions.items,
      quotes, storedRate: rate, rate, cardDebt,
    }),
    [holdings.items, trades.items, contributions.items, quotes, rate, cardDebt],
  );
  const monthEnds = useMemo(() => assetPoints(history ?? [], bookId ?? ""), [history, bookId]);

  if (holdings.loading || trades.loading || contributions.loading || cards.loading) {
    return <Skeleton className="h-[93px] w-full rounded-2xl sm:h-[97px]" />;
  }
  // Nothing kept in 存款 and no card, now or before: a $0 total would only be noise.
  if (holdings.items.length === 0 && cardDebt === 0 && monthEnds.every((point) => point.total === 0)) return null;

  const total = assetTotal(parts);
  const points = [...monthEnds, { key: "today", label: "今天", title: "今天", total }];
  const thisMonth = today.slice(0, 7);
  const [year, month] = today.split("-").map(Number);
  const nextRecord = `${month}/${new Date(year, month, 0).getDate()}`;
  // On its last evening this month's own record is already there; it says nothing about the change.
  const base = monthEnds.filter((point) => point.key < thisMonth).at(-1);
  const status = base
    ? `比${base.key === previousMonth(thisMonth) ? "上個月底" : ` ${base.title}`} ${signedMoney(total - base.total, currency)}`
    : monthEnds.length > 0
      ? `${month} 月底的已經記下了`
      : user
        ? `每個月底自動記一次，下一次是 ${nextRecord}`
        : "登入後，每個月底會自動記一次";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`總資產 ${money(total, currency)}，${status}，看走勢`}
        className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5 text-left transition hover:bg-white active:bg-[var(--paper)]"
      >
        <span className="min-w-0">
          <span className="block text-xs text-[var(--muted)]">總資產</span>
          <span className="mt-0.5 block truncate text-xl font-semibold tabular-nums text-[var(--ink)] sm:text-2xl">
            {money(total, currency)}
          </span>
          <span className="mt-0.5 block text-[11px] leading-snug tabular-nums text-[var(--muted)]">{status}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {monthEnds.length > 0 ? <Sparkline points={points} /> : null}
          <svg aria-hidden className="h-3.5 w-3.5 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
        </span>
      </button>

      <BottomSheet open={open} onClose={() => setOpen(false)} title="總資產">
        <div className="space-y-4">
          {monthEnds.length > 0 ? <AssetLineChart points={points} currency={currency} /> : null}

          <section aria-label="今天的總資產">
            <dl className="space-y-2 text-sm">
              <Row label="存款" value={money(parts.cash, currency)} />
              {parts.stock !== 0 ? (
                <Row
                  label="股票現值"
                  hint={parts.unfilled > 0 ? `含已扣款、還沒填股數的 ${formatMoney(parts.unfilled, currency)}` : undefined}
                  value={money(parts.stock, currency)}
                />
              ) : null}
              {parts.pending !== 0 ? <Row label="股票待交割" value={signedMoney(-parts.pending, currency)} /> : null}
              {parts.card > 0 ? <Row label="信用卡還沒繳" hint="含還沒出帳的" value={signedMoney(-parts.card, currency)} /> : null}
              <Row label="今天的總資產" value={money(total, currency)} strong />
            </dl>
          </section>

          {monthEnds.length > 0 ? (
            <div className="overflow-hidden rounded-xl border border-[var(--line)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--paper)] text-[var(--muted)]">
                  <tr>
                    <th className="px-3 py-2 font-medium">月底</th>
                    <th className="px-3 py-2 text-right font-medium">總資產</th>
                    <th className="px-3 py-2 text-right font-medium">比前一次</th>
                  </tr>
                </thead>
                <tbody>
                  {monthEnds.map((point, index) => (
                    <tr key={point.key} className="border-t border-[var(--line)]">
                      <td className="px-3 py-1.5 tabular-nums text-[var(--muted)]">{point.title}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-[var(--ink)]">{money(point.total, currency)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-[var(--muted)]">
                        {index > 0 ? signedMoney(point.total - monthEnds[index - 1].total, currency) : "—"}
                      </td>
                    </tr>
                  )).reverse()}
                </tbody>
              </table>
            </div>
          ) : null}

          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {user
              ? `每個月最後一天晚上會自動記一次，${monthEnds.length > 0 ? "" : `下一次是 ${nextRecord}，之後這裡會有走勢圖。`}已經記下的數字不會因為之後補記或改帳而變。`
              : "登入後，每個月最後一天晚上會自動記一次，這裡就會有走勢圖。"}
          </p>
        </div>
      </BottomSheet>
    </>
  );
}
