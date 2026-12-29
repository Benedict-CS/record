"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import {
  HoldingFormSheet,
  type HoldingFormValues,
} from "@/components/HoldingFormSheet";
import { HoldingProjectionSheet } from "@/components/holdings/HoldingProjectionSheet";
import { PayCreditCardSheet } from "@/components/holdings/PayCreditCardSheet";
import { SavingsHoldingCard } from "@/components/holdings/SavingsHoldingCard";
import { SetCreditDebtSheet } from "@/components/holdings/SetCreditDebtSheet";
import { MaturityNoticeCard } from "@/components/MaturityNoticeCard";
import { CardStatementDetail } from "@/components/insights/CardStatementDetail";
import { StockPortfolioPanel } from "@/components/StockPortfolioPanel";
import { ListSkeleton } from "@/components/Skeleton";
import { useToast } from "@/components/ToastProvider";
import { roundMoney } from "@/lib/calculator";
import {
  createHolding,
  recordHoldingInterest,
  restoreHolding,
  softDeleteHolding,
  updateHolding,
} from "@/lib/db/crud";
import { MINUS, formatMoney, formatMonthDay, signedMoney } from "@/lib/format";
import { getMaturingHoldings } from "@/lib/holding-maturity";
import { HOLDING_KINDS } from "@/lib/holding-kinds";
import { holdingInterest, holdingsInterestSummary } from "@/lib/interest";
import {
  useCreditCardSummaryQuery,
  useHoldingsQuery,
  useSeedReady,
  useStockTradesQuery,
} from "@/lib/hooks/useLedgerData";
import { useTodayLocal } from "@/lib/hooks/useTodayLocal";
import { hasMarketPrice, heldMarketValue, pnlTone, signedPct } from "@/lib/stock-trade-draft";
import { pendingStockCashNet, summarizeStockPortfolio, withQuotePrices } from "@/lib/stocks";
import { getSyncStatus, runSync, subscribeSyncStatus } from "@/lib/sync/engine";
import { useTwQuotes } from "@/lib/hooks/useTwQuotes";
import type { Holding, HoldingKind } from "@/lib/types";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function HoldingsPage() {
  const { book, bookId } = useBook();
  const ready = useSeedReady();
  const holdingsQuery = useHoldingsQuery();
  const stockTradesQuery = useStockTradesQuery();
  const creditSummaryQuery = useCreditCardSummaryQuery();
  const holdings = holdingsQuery.items;
  const stockTrades = stockTradesQuery.items;
  const accounts = creditSummaryQuery.accounts;
  const creditSummary = creditSummaryQuery.summary;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState(() => getSyncStatus().status);
  useEffect(
    () => subscribeSyncStatus((status) => setSyncStatus(status)),
    [],
  );
  // Local data shows at once; a running sync only keeps the placeholder while
  // this device has nothing yet (first sign-in). Hiding the page on every sync
  // would also close an open trade form and lose what was typed.
  const loadingLedgerData =
    holdingsQuery.loading ||
    stockTradesQuery.loading ||
    creditSummaryQuery.loading ||
    (syncStatus === "syncing" && holdings.length === 0 && !sheetOpen);
  const confirm = useConfirm();
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";

  const [kindFilter, setKindFilter] = useState<HoldingKind | "all">("all");
  const [debtSheetOpen, setDebtSheetOpen] = useState(false);
  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [editing, setEditing] = useState<Holding | null>(null);
  const [preview, setPreview] = useState<Holding | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("updateCardDebt") === "1") {
      // From the home 卡費帳單核對 card: open 更新待繳卡費 directly.
      const url = new URL(window.location.href);
      url.searchParams.delete("updateCardDebt");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      window.requestAnimationFrame(() => setDebtSheetOpen(true));
      return;
    }
    const opensStocks = params.get("kind") === "stock" ||
      ["editStockTrade", "buyStock", "dividendStock"].some((key) => params.has(key));
    if (!opensStocks) return;
    const frame = window.requestAnimationFrame(() => setKindFilter("stock"));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const summary = useMemo(
    () => holdingsInterestSummary(holdings),
    [holdings],
  );
  const twQuotes = useTwQuotes(holdings);
  // Latest quotes (盤中 included) priced in memory only.
  const pricedHoldings = useMemo(() => withQuotePrices(holdings, twQuotes), [holdings, twQuotes]);
  const pricedStocks = useMemo(
    () => pricedHoldings
      .filter((holding) => holding.kind === "stock")
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "zh-Hant")),
    [pricedHoldings],
  );
  const stockSummary = useMemo(
    () => summarizeStockPortfolio(pricedHoldings, stockTrades, book?.stock_usd_twd_rate ?? 0),
    [pricedHoldings, stockTrades, book?.stock_usd_twd_rate],
  );
  // 現值 of the shares held; null until every held stock has had a market price.
  const stockValue = useMemo(() => {
    const held = stockSummary.positions.filter((position) => position.shares > 0);
    const priced = held.every((position) =>
      hasMarketPrice(position, twQuotes.has(String(position.holding.ticker ?? "").toUpperCase())));
    return held.length > 0 && priced
      ? roundMoney(held.reduce((sum, position) => sum + heldMarketValue(position), 0))
      : null;
  }, [stockSummary, twQuotes]);
  const liquidAssets = useMemo(
    () => holdings.filter((holding) => !holding.deleted_at && (holding.kind === "savings" || holding.kind === "deposit")),
    [holdings],
  );
  // 活存 is spendable; 定存 is not liquid and is shown on its own line.
  const savingsBalance = roundMoney(
    liquidAssets
      .filter((holding) => holding.kind === "savings")
      .reduce((sum, holding) => sum + holding.amount, 0),
  );
  const depositBalance = roundMoney(
    liquidAssets
      .filter((holding) => holding.kind === "deposit")
      .reduce((sum, holding) => sum + holding.amount, 0),
  );
  // Includes pending buys with no funding bank; DCA fill-ins stay excluded.
  const pendingStockNet = pendingStockCashNet(stockSummary);
  const liquidTotal = roundMoney(
    savingsBalance - pendingStockNet - creditSummary.reservedForCards,
  );
  const cathaySavings = liquidAssets
    .filter((holding) => holding.kind === "savings" && /國泰/.test(`${holding.name}${holding.institution}`))
    .sort((a, b) => a.sort_order - b.sort_order)[0];
  const savingsHoldings = useMemo(
    () => holdings
      .filter((item) => item.kind === "savings" && !item.deleted_at)
      .sort((a, b) => a.sort_order - b.sort_order),
    [holdings],
  );
  const cathayAvailable = cathaySavings
    ? roundMoney(cathaySavings.amount - creditSummary.reservedForCards - pendingStockNet)
    : null;
  const today = useTodayLocal();
  const maturingHoldings = useMemo(
    () => getMaturingHoldings(holdings, today),
    [holdings, today],
  );

  const visible = useMemo(() => {
    const rows =
      kindFilter === "all"
        ? holdings
        : holdings.filter((item) => item.kind === kindFilter);
    const savingsPriority = (holding: Holding) => {
      const name = `${holding.name}${holding.institution}`;
      if (/國泰/.test(name)) return 0;
      if (/台新/.test(name)) return 1;
      if (/永豐/.test(name)) return 2;
      if (/郵局|中華郵政/.test(name)) return 3;
      return 4;
    };
    return [...rows].sort((a, b) =>
      kindFilter === "savings" && savingsPriority(a) !== savingsPriority(b)
        ? savingsPriority(a) - savingsPriority(b)
        : a.sort_order - b.sort_order || a.name.localeCompare(b.name, "zh-Hant"),
    );
  }, [holdings, kindFilter]);

  const kindCounts = useMemo(() => {
    const counts = new Map<HoldingKind, number>();
    for (const item of holdings) {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
    return counts;
  }, [holdings]);

  const kindGroups = useMemo(
    () =>
      HOLDING_KINDS.map((kind) => {
        const items = holdings.filter((item) => item.kind === kind.id);
        return {
          ...kind,
          count: items.length,
          amount: kind.id === "stock"
            ? stockSummary.totalCostBasis
            : roundMoney(items.reduce((sum, item) => sum + item.amount, 0)),
        };
      }).filter((group) => group.count > 0),
    [holdings, stockSummary.totalCostBasis],
  );

  function openCreate() {
    setEditing(null);
    setSheetOpen(true);
  }

  function openEdit(holding: Holding) {
    setEditing(holding);
    setSheetOpen(true);
  }

  function toggleKind(id: typeof kindFilter) {
    const opening = kindFilter !== id;
    setKindFilter(opening ? id : "all");
    if (!opening) return;
    // The details open below the whole list, on a phone out of sight.
    window.requestAnimationFrame(() => {
      const details = document.getElementById("asset-list")?.nextElementSibling;
      const top = details?.getBoundingClientRect().top ?? 0;
      if (top > window.innerHeight * 0.6) window.scrollBy({ top: top - 12 });
    });
  }

  function closeSheet() {
    setSheetOpen(false);
    setEditing(null);
  }

  async function handleSubmit(values: HoldingFormValues) {
    try {
      if (editing) {
        const { amount, ...rest } = values;
        await updateHolding(editing.id, {
          ...rest,
          market: editing.market ?? "TW",
          // Leave the balance alone unless it was edited: a settlement or sync
          // may have moved it while the form was open.
          ...(values.kind !== "stock" && amount !== editing.amount ? { amount } : {}),
        });
        show(`已更新「${values.name}」`, { variant: "success" });
      } else {
        if (!bookId) throw new Error("尚未選擇帳本，請稍後再試");
        await createHolding(bookId, {
          ...values,
          amount: values.kind === "stock" ? 0 : values.amount,
          ticker: values.ticker,
          market: values.market,
          currency: values.market === "US" ? "USD" : "TWD",
          market_price: null,
        });
        show(`已新增「${values.name}」`, { variant: "success" });
      }
      void runSync();
    } catch (error) {
      show(errorMessage(error, "儲存存款失敗"), { variant: "error" });
      throw error;
    }
  }

  async function handleDelete(holding: Holding) {
    const ok = await confirm({
      title: `刪除「${holding.name}」`,
      message: "刪除後這筆不會列入淨資產（存款／資產）。可在提示中復原。",
      confirmLabel: "刪除",
      destructive: true,
    });
    if (!ok) return;
    try {
      await softDeleteHolding(holding.id);
      show(`已刪除「${holding.name}」`, {
        variant: "success",
        action: {
          label: "復原",
          onClick: () => {
            void restoreHolding(holding.id)
              .then(() => void runSync())
              .catch((error) => show(errorMessage(error, "復原失敗"), { variant: "error" }));
          },
        },
      });
      void runSync();
    } catch (error) {
      show(errorMessage(error, "刪除存款失敗"), { variant: "error" });
    }
  }

  async function handleRecordInterest(
    holding: Holding,
    period: "month" | "year",
  ) {
    const interest = holdingInterest(holding);
    const amount = period === "year" ? interest.yearly : interest.monthly;
    if (amount <= 0) {
      show("這筆存款沒有可記入的利息", { variant: "info" });
      return;
    }
    const periodLabel = period === "year" ? "年利息" : "月利息";
    const ok = await confirm({
      title: `記入${periodLabel}`,
      message: `將新增一筆收入 ${formatMoney(amount, currency)}（${holding.name}），本金不會被改動。`,
      confirmLabel: "記入帳本",
    });
    if (!ok) return;
    try {
      await recordHoldingInterest(holding.id, period);
      show(`已記入「${holding.name}」${periodLabel}`, { variant: "success" });
      void runSync();
    } catch (error) {
      show(errorMessage(error, "記入利息失敗"), { variant: "error" });
    }
  }

  return (
    <AppShell title="存款／資產">
      {!ready || loadingLedgerData ? (
        <ListSkeleton rows={6} />
      ) : (
        <div className="space-y-4">
          <MaturityNoticeCard
            items={maturingHoldings}
            currency={currency}
            onSelectHolding={openEdit}
          />

          <div className="grid grid-cols-2 gap-2.5">
            <section className="min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3.5 sm:px-4">
              <p className="text-xs leading-snug text-[var(--muted)]">{cathayAvailable != null ? "國泰活存可用" : "活存可用"}</p>
              <p className={["mt-1 text-xl font-semibold tabular-nums sm:text-2xl", (cathayAvailable ?? liquidTotal) < 0 ? "text-rose-700" : "text-[var(--ink)]"].join(" ")}>
                {formatMoney(cathayAvailable ?? liquidTotal, currency)}
              </p>
              <p className="mt-1 text-[11px] leading-snug text-[var(--muted)]">已扣待繳卡費與待交割</p>
            </section>
            <section className="min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3.5 sm:px-4">
              <p className="text-xs leading-snug text-[var(--muted)]">長期投資</p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-[var(--ink)] sm:text-2xl">
                {formatMoney(stockSummary.totalCostBasis, currency)}
              </p>
              <p className="mt-1 text-[11px] leading-snug text-[var(--muted)]">股票成本 · {stockSummary.positions.filter((position) => position.shares > 0).length} 檔</p>
              {stockValue !== null && stockSummary.totalCostBasis > 0 ? (
                // 台股慣例：漲紅跌綠 (matches the broker app).
                <p className="mt-0.5 text-[11px] leading-snug tabular-nums text-[var(--muted)]">
                  現值 {formatMoney(stockValue, currency)}{" "}
                  <span className={`whitespace-nowrap font-medium ${pnlTone(stockSummary.netUnrealizedPnl)}`}>
                    {signedPct(stockSummary.netUnrealizedPct)}
                  </span>
                </p>
              ) : null}
            </section>
          </div>

          <section id="asset-list" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">資產明細</h2>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--muted)]">活存餘額</span>
                <span className="font-semibold tabular-nums text-[var(--ink)]">{formatMoney(savingsBalance, currency)}</span>
              </div>
              {depositBalance > 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">定存（不算可用）</span>
                  <span className="font-semibold tabular-nums text-[var(--ink)]">{formatMoney(depositBalance, currency)}</span>
                </div>
              ) : null}
              {pendingStockNet !== 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">股票待交割</span>
                  <span className={`font-semibold tabular-nums ${pendingStockNet > 0 ? "text-[#B45309]" : "text-[#15803D]"}`}>{signedMoney(-pendingStockNet, currency)}</span>
                </div>
              ) : null}
              {creditSummary.totalUnpaidDebt > 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">待繳卡費{creditSummary.dueDate ? `（${formatMonthDay(creditSummary.dueDate)} 截止）` : ""}</span>
                  <span className="font-semibold tabular-nums text-[#B45309]">{MINUS}{formatMoney(creditSummary.totalUnpaidDebt, currency)}</span>
                </div>
              ) : null}
              {creditSummary.nextCycleAccrued > 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">信用卡下期累積{creditSummary.nextStatementDate ? `（${formatMonthDay(creditSummary.nextStatementDate)} 結帳後才預留）` : ""}</span>
                  <span className="font-semibold tabular-nums text-[var(--ink)]">{MINUS}{formatMoney(creditSummary.nextCycleAccrued, currency)}</span>
                </div>
              ) : null}
              <CardStatementDetail summary={creditSummary} currency={currency} />
              {creditSummary.accounts.length > 0 ? <div className="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onClick={() => setDebtSheetOpen(true)} className="flex min-h-11 items-center justify-center rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95">校正卡費</button>
                <button type="button" onClick={() => setPaySheetOpen(true)} className="flex min-h-11 items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95">繳信用卡費</button>
              </div> : null}
              {summary.monthly > 0 || summary.yearly > 0 ? (
                <div className="grid grid-cols-2 gap-2 border-t border-[var(--line)] pt-2 text-center">
                  <div><p className="text-[11px] text-[var(--muted)]">約月息</p><p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.monthly, currency)}</p></div>
                  <div><p className="text-[11px] text-[var(--muted)]">約年息</p><p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.yearly, currency)}</p></div>
                </div>
              ) : null}
            </div>
            <div className="mt-4 space-y-2 border-t border-[var(--line)] pt-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--ink)]">活存、定存與股票</h2>
                <span className="text-[11px] text-[var(--muted)]">共 {holdings.length} 項</span>
              </div>
              {kindGroups.length > 0 ? (
                <ul className={`grid grid-cols-1 gap-2 sm:grid-cols-2 ${kindGroups.length >= 3 ? "lg:grid-cols-3" : ""}`}>
                  {kindGroups.map((group) => (
                    <li key={group.id}>
                      <button
                        type="button"
                        aria-expanded={kindFilter === group.id}
                        onClick={() => toggleKind(group.id)}
                        className={`flex min-h-16 w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition hover:bg-white active:scale-[0.99] ${kindFilter === group.id ? "border-[#A7DCC7] bg-[#F0F8F4]" : "border-[var(--line)] bg-[var(--surface)]"}`}
                      >
                        <span className="flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#0F7A5F]" aria-hidden>
                          <svg className="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            {group.id === "deposit" ? <path d="M7 4h10M7 20h10M8 4c0 5 8 5 8 8s-8 3-8 8m8-16c0 5-8 5-8 8s8 3 8 8" /> : group.id === "savings" ? <path d="M3 10h18M5 10v9m4-9v9m6-9v9m4-9v9M3 20h18M12 4l9 4H3l9-4Z" /> : <path d="M4 7h16v12H4zM8 7V5h8v2m-5 4h2m-7 8h12" />}
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[var(--ink)]">{group.label}</span>
                          <span className="mt-0.5 block truncate text-[11px] text-[var(--muted)]">{group.hint} · {group.count} 項</span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-sm font-semibold tabular-nums text-[var(--ink)]">{formatMoney(group.amount, currency)}</span>
                          <svg aria-hidden className={`ml-auto mt-0.5 block h-3.5 w-3.5 text-[var(--muted)] transition-transform ${kindFilter === group.id ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-6 text-center text-sm text-[var(--muted)]">還沒有存款或股票。</p>}
            </div>
          </section>

          {kindFilter !== "all" && kindFilter !== "stock" ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">
                {HOLDING_KINDS.find((item) => item.id === kindFilter)?.label} · {kindCounts.get(kindFilter) ?? 0} 項
              </h2>
              <button type="button" onClick={() => setKindFilter("all")} className="min-h-11 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--muted)]">收合</button>
            </div>
          ) : null}

          {kindFilter === "all" ? null : kindFilter === "stock" ? (
            <StockPortfolioPanel
              holdings={pricedStocks}
              trades={stockTrades}
              quotes={twQuotes}
              onEditHolding={openEdit}
              bankHoldings={savingsHoldings}
            />
          ) : visible.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface)]/60 px-3 py-8 text-center text-sm text-[var(--muted)]">
              這個種類還沒有存款。
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {visible.map((holding) => (
                <SavingsHoldingCard
                  key={holding.id}
                  holding={holding}
                  currency={currency}
                  today={today}
                  available={cathaySavings?.id === holding.id ? cathayAvailable : null}
                  onEdit={openEdit}
                  onPreview={setPreview}
                  onRecordInterest={(item, period) => void handleRecordInterest(item, period)}
                  onDelete={(item) => void handleDelete(item)}
                />
              ))}
            </ul>
          )}

          <button
            type="button"
            onClick={openCreate}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-[#A7DCC7] bg-[#E9F5F0] px-4 py-3 text-sm font-semibold text-[#08785C] transition hover:bg-[#DDF0E8] active:scale-[0.99]"
          >
            <span aria-hidden className="text-lg leading-none">
              +
            </span>
            新增存款／股票
          </button>

          {summary.monthly > 0 ? (
            <p className="px-1 text-[11px] leading-relaxed text-[var(--muted)]">
              利息依年利率估算，僅供參考。
            </p>
          ) : null}
        </div>
      )}

      <HoldingFormSheet
        key={sheetOpen ? (editing?.id ?? "new") : "closed"}
        open={sheetOpen}
        holding={editing}
        onClose={closeSheet}
        onSubmit={handleSubmit}
        onDelete={editing ? async (holding) => {
          closeSheet();
          await handleDelete(holding);
        } : undefined}
      />
      <HoldingProjectionSheet
        holding={preview}
        currency={currency}
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
      />
      <SetCreditDebtSheet
        // Remount once card data has loaded so the fields prefill correctly.
        key={debtSheetOpen ? `debt-open-${creditSummaryQuery.loading ? "loading" : "ready"}` : "debt-closed"}
        open={debtSheetOpen}
        onClose={() => setDebtSheetOpen(false)}
        bookId={bookId}
        currency={currency}
        creditCards={creditSummary.accounts}
        onUpdated={(message) => show(message, { variant: "success" })}
        dueDate={creditSummary.dueDate}
        nextStatementDate={creditSummary.nextStatementDate}
      />
      <PayCreditCardSheet
        key={paySheetOpen ? "pay-open" : "pay-closed"}
        open={paySheetOpen}
        onClose={() => setPaySheetOpen(false)}
        bookId={bookId}
        currency={currency}
        creditCards={creditSummary.accounts}
        holdings={holdings}
        accounts={accounts}
        onPaid={(message) => show(message, { variant: "success" })}
      />
    </AppShell>
  );
}
