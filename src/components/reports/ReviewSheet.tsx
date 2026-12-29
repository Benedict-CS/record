"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { formatMoney, signedMoney } from "@/lib/format";
import { useCategories, useHoldings, useStockTrades, useTransactionsBetween } from "@/lib/hooks/useLedgerData";
import { buildReview, reviewBounds, reviewLabel, type ReviewPeriod } from "@/lib/period-review";
import { summarizeStockPeriod } from "@/lib/stocks";
import { balanceLabel } from "@/lib/summary-display";

/** 月回顧／年回顧 card. Several periods show as tabs; the first one opens. */
export function ReviewSheet({
  periods,
  onClose,
  reportLink = false,
  hideWhenEmpty = false,
}: {
  periods: ReviewPeriod[];
  onClose: () => void;
  /** Adds 看完整報表 (the report page itself does not need it). */
  reportLink?: boolean;
  /** The automatic card stays away when nothing was recorded. */
  hideWhenEmpty?: boolean;
}) {
  const { book } = useBook();
  const currency = book?.currency;
  const [index, setIndex] = useState(0);
  const period = periods[index] ?? periods[0];
  const { previousStart, start, endExclusive } = reviewBounds(period);
  const transactions = useTransactionsBetween(previousStart, endExclusive);
  const categories = useCategories();
  const holdings = useHoldings();
  const trades = useStockTrades();
  const review = useMemo(
    () => buildReview(period, transactions, categories),
    [period, transactions, categories],
  );
  const stock = useMemo(
    () => summarizeStockPeriod(holdings, trades, { start, endExclusive }, book?.stock_usd_twd_rate ?? 0),
    [holdings, trades, start, endExclusive, book?.stock_usd_twd_rate],
  );

  const empty = review.count === 0 && stock.tradeCount === 0;
  // Only before the first tab was shown: switching tabs must not close the card.
  if (hideWhenEmpty && empty && index === 0) return null;

  const isMonth = Boolean(period.month);
  const delta = review.spendDelta;
  const previousWord = isMonth ? "前一個月" : "前一年";

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={`${reviewLabel(period)}回顧`}
      description={review.count > 0 ? `一共記了 ${review.count.toLocaleString("en-US")} 筆` : undefined}
      footer={
        reportLink ? (
          <Link
            href={`/reports?scope=${isMonth ? "month" : "year"}&year=${period.year}${isMonth ? `&month=${period.month}` : ""}`}
            onClick={onClose}
            className="flex min-h-11 items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] text-sm font-semibold text-[#2563EB]"
          >
            看完整報表
          </Link>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {periods.length > 1 ? (
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-1">
            {periods.map((item, i) => (
              <button
                key={reviewLabel(item)}
                type="button"
                aria-pressed={i === index}
                onClick={() => setIndex(i)}
                className={`min-h-11 rounded-xl border text-sm ${
                  i === index
                    ? "border-[#A7F3D0] bg-[#ECFDF5] font-semibold text-[var(--accent)]"
                    : "border-transparent text-[var(--muted)]"
                }`}
              >
                {item.month ? `${item.month} 月` : `${item.year} 整年`}
              </button>
            ))}
          </div>
        ) : null}

        {empty ? (
          <p className="py-6 text-center text-sm text-[var(--muted)]">這段時間沒有收支紀錄</p>
        ) : (
          <>
            <div className="text-center">
              <p className="text-xs text-[var(--muted)]">實際花掉（不含扣住）</p>
              <p className="mt-1 text-3xl font-semibold tabular-nums text-[var(--ink)]">
                {formatMoney(review.spend, currency)}
              </p>
              {delta !== null && delta !== 0 ? (
                <p className={`mt-1 text-sm font-medium tabular-nums ${delta < 0 ? "text-[#15803D]" : "text-[#C2410C]"}`}>
                  比{previousWord}{delta < 0 ? "少" : "多"}花 {formatMoney(Math.abs(delta), currency)}
                  {review.spendDeltaNote}
                </p>
              ) : null}
            </div>

            <dl className="grid grid-cols-2 gap-2 [&>:last-child:nth-child(odd)]:col-span-2">
              <Tile label="收入" value={formatMoney(review.income, currency)} />
              <Tile label={balanceLabel(review.balance)} value={signedMoney(review.balance, currency)} />
              {stock.buyCount > 0 ? (
                <Tile label={`買股票 ${stock.buyCount} 次`} value={formatMoney(stock.buyAmount, currency)} />
              ) : null}
              {stock.dividendAmount > 0 ? (
                <Tile label="領到股利" value={formatMoney(stock.dividendAmount, currency)} />
              ) : null}
              {review.leastMonth ? (
                <Tile
                  label={`最省的月份：${review.leastMonth.month} 月`}
                  value={formatMoney(review.leastMonth.expense, currency)}
                />
              ) : null}
              {review.mostMonth ? (
                <Tile
                  label={`花最多的月份：${review.mostMonth.month} 月`}
                  value={formatMoney(review.mostMonth.expense, currency)}
                />
              ) : null}
              {review.quietDays ? <Tile label="完全沒花錢" value={`${review.quietDays} 天`} /> : null}
            </dl>

            {review.top.length > 0 ? (
              <section>
                <h3 className="text-xs font-semibold text-[var(--muted)]">花最多的分類</h3>
                <ul className="mt-2 space-y-2.5">
                  {review.top.map((row) => (
                    <li key={row.categoryId ?? "none"}>
                      <div className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate text-[var(--ink)]">{row.name}</span>
                        <span className="shrink-0 font-semibold tabular-nums text-[var(--ink)]">
                          {formatMoney(row.amount, currency)}
                          <span className="ml-1.5 text-[11px] font-normal text-[var(--muted)]">
                            {row.percent.toFixed(0)}%
                          </span>
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--paper)]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(row.percent, 3)}%`, backgroundColor: row.color }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
    </BottomSheet>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5">
      <dt className="text-[11px] text-[var(--muted)]">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums text-[var(--ink)]">{value}</dd>
    </div>
  );
}
