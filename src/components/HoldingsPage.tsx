"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { CategoryPieChart } from "@/components/CategoryPieChart";
import { useConfirm } from "@/components/ConfirmProvider";
import {
  HoldingFormSheet,
  type HoldingFormValues,
} from "@/components/HoldingFormSheet";
import { MaturityNoticeCard } from "@/components/MaturityNoticeCard";
import { StockPortfolioPanel } from "@/components/StockPortfolioPanel";
import { ListSkeleton } from "@/components/Skeleton";
import { useToast } from "@/components/ToastProvider";
import { roundMoney } from "@/lib/calculator";
import {
  createHolding,
  payCreditCardBill,
  recordHoldingInterest,
  restoreHolding,
  setCreditCardPendingDebt,
  softDeleteHolding,
  updateHolding,
} from "@/lib/db/crud";
import { formatMoney, formatRate, isIsoDate, todayLocal } from "@/lib/format";
import {
  getMaturingHoldings,
  getMaturityBadge,
} from "@/lib/holding-maturity";
import {
  COMPOUNDING_OPTIONS,
  HOLDING_KINDS,
  compoundingLabel,
  holdingKindLabel,
} from "@/lib/holding-kinds";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import {
  preferredStoredId,
  rememberHolding,
  useRememberedHolding,
} from "@/lib/last-account";
import {
  holdingInterest,
  holdingsInterestSummary,
  monthlyProjection,
} from "@/lib/interest";
import {
  useCreditCardSummaryQuery,
  useHoldingsQuery,
  useSeedReady,
  useStockTradesQuery,
} from "@/lib/hooks/useLedgerData";
import { summarizeStockPortfolio } from "@/lib/stocks";
import { getSyncStatus, runSync, subscribeSyncStatus } from "@/lib/sync/engine";
import type { CreditCardAccountDebt } from "@/lib/credit-card";
import type {
  Account,
  CategoryBreakdownItem,
  Holding,
  HoldingKind,
} from "@/lib/types";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function HoldingProjectionSheet({
  holding,
  currency,
  open,
  onClose,
}: {
  holding: Holding | null;
  currency: string;
  open: boolean;
  onClose: () => void;
}) {
  const rows = holding ? monthlyProjection(holding, 12) : [];
  const interest = holding ? holdingInterest(holding) : null;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={holding ? `${holding.name} 利息` : "利息"}
    >
      {holding && interest ? (
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {holdingKindLabel(holding.kind)}
            {holding.institution ? ` · ${holding.institution}` : ""}
            {holding.annual_rate > 0
              ? ` · 年利率 ${formatRate(holding.annual_rate)} · ${compoundingLabel(holding.compounding)}`
              : " · 無利息"}
          </p>
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-xl bg-[var(--paper)] px-2 py-2">
              <p className="text-[10px] text-[var(--muted)]">約月息</p>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                {formatMoney(interest.monthly, currency)}
              </p>
            </div>
            <div className="rounded-xl bg-[var(--paper)] px-2 py-2">
              <p className="text-[10px] text-[var(--muted)]">約年息</p>
              <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                {formatMoney(interest.yearly, currency)}
              </p>
            </div>
          </div>
          {interest.monthly > 0 ? (
            <div className="overflow-hidden rounded-xl border border-[var(--line)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--paper)] text-[var(--muted)]">
                  <tr>
                    <th className="px-3 py-2 font-medium">月份</th>
                    <th className="px-3 py-2 font-medium">利息</th>
                    <th className="px-3 py-2 text-right font-medium">餘額</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.index}
                      className="border-t border-[var(--line)]"
                    >
                      <td className="px-3 py-1.5 tabular-nums text-[var(--muted)]">
                        第 {row.index} 月
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-[var(--ink)]">
                        {formatMoney(row.interest, currency)}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-[var(--ink)]">
                        {formatMoney(row.balance, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-[var(--muted)]">
              填上年利率後，這裡會顯示未來 12 個月的預估利息。
            </p>
          )}
        </div>
      ) : null}
    </BottomSheet>
  );
}

function PayCreditCardSheet({
  open,
  onClose,
  bookId,
  currency,
  creditCards,
  holdings,
  accounts,
  onPaid,
}: {
  open: boolean;
  onClose: () => void;
  bookId: string | null;
  currency: string;
  creditCards: CreditCardAccountDebt[];
  holdings: Holding[];
  accounts: Account[];
  onPaid: (message: string) => void;
}) {
  const defaultCard = useMemo(() => {
    if (creditCards.length === 0) return null;
    return [...creditCards].sort((a, b) => b.unpaidDebt - a.unpaidDebt)[0];
  }, [creditCards]);

  const spendableHoldings = useMemo(
    () =>
      holdings
        .filter((holding) => isSpendableBankHolding(holding.kind))
        .sort(
          (a, b) =>
            a.sort_order - b.sort_order ||
            a.name.localeCompare(b.name, "zh-Hant"),
        ),
    [holdings],
  );

  const bankAccounts = useMemo(
    () => accounts.filter((account) => account.type === "bank"),
    [accounts],
  );
  const [bankAccountId, setBankAccountId] = useState(
    bankAccounts[0]?.id ?? "",
  );
  const bankAccount =
    bankAccounts.find((account) => account.id === bankAccountId) ??
    bankAccounts[0] ??
    null;

  const [creditAccountId, setCreditAccountId] = useState(
    defaultCard?.account.id ?? "",
  );
  const [amountText, setAmountText] = useState(
    defaultCard && defaultCard.unpaidDebt > 0
      ? String(defaultCard.unpaidDebt)
      : "",
  );
  const [holdingId, setHoldingId] = useState(
    () => spendableHoldings.find((holding) => /國泰/.test(`${holding.name}${holding.institution}`))?.id ?? "",
  );
  const rememberedHolding = useRememberedHolding(bookId);
  const effectiveHoldingId = preferredStoredId(
    holdingId,
    rememberedHolding,
    spendableHoldings.map((holding) => holding.id),
  );
  const [date, setDate] = useState(todayLocal);
  const [note, setNote] = useState("繳信用卡費");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedCard =
    creditCards.find((item) => item.account.id === creditAccountId) ??
    defaultCard;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!bookId) {
      setError("尚未選擇帳本，請稍後再試");
      return;
    }
    if (!selectedCard) {
      setError("請選擇信用卡帳戶");
      return;
    }
    if (!bankAccount) {
      setError("找不到銀行類型帳戶，請先在帳戶頁建立銀行帳戶");
      return;
    }
    if (!effectiveHoldingId) {
      setError("請選擇要扣款的銀行存款");
      return;
    }
    const parsedAmount = roundMoney(Number(amountText));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("請輸入大於 0 的繳款金額");
      return;
    }
    if (!isIsoDate(date)) {
      setError("請選擇繳款日期");
      return;
    }

    setSubmitting(true);
    try {
      await payCreditCardBill(bookId, {
        creditAccountId: selectedCard.account.id,
        bankAccountId: bankAccount.id,
        holdingId: effectiveHoldingId,
        amount: parsedAmount,
        date,
        note,
      });
      rememberHolding(bookId, effectiveHoldingId);
      void runSync();
      onPaid(
        `已繳「${selectedCard.account.name}」${formatMoney(parsedAmount, currency)}`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err, "繳信用卡費失敗"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="繳信用卡費"
      description="⚠️ 僅在銀行已經實際扣款時使用；送出後會直接從所選存款扣掉這筆金額"
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3.5">
        <p className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs leading-relaxed text-[#92400E]">
          還沒被銀行扣款時請勿按這裡，請改用「設定待繳卡費（不扣存款）」。
        </p>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            信用卡帳戶
          </span>
          <select
            value={selectedCard?.account.id ?? ""}
            onChange={(event) => {
              const nextId = event.target.value;
              setCreditAccountId(nextId);
              const nextCard = creditCards.find(
                (item) => item.account.id === nextId,
              );
              if (nextCard) {
                setAmountText(
                  nextCard.unpaidDebt > 0 ? String(nextCard.unpaidDebt) : "",
                );
              }
              setError(null);
            }}
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          >
            {creditCards.map((item) => (
              <option key={item.account.id} value={item.account.id}>
                {item.account.name}（待繳 {formatMoney(item.unpaidDebt, currency)}）
              </option>
            ))}
          </select>
          {selectedCard ? (
            <p className="mt-1 text-[11px] tabular-nums text-[var(--muted)]">
              目前待繳金額：{formatMoney(selectedCard.unpaidDebt, currency)}
            </p>
          ) : null}
        </label>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--muted)]">繳款金額</span>
            <button
              type="button"
              disabled={!selectedCard || selectedCard.unpaidDebt <= 0}
              onClick={() => {
                if (selectedCard && selectedCard.unpaidDebt > 0) {
                  setAmountText(String(selectedCard.unpaidDebt));
                  setError(null);
                }
              }}
              className="rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
            >
              帶入全部待繳
            </button>
          </div>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amountText}
            onChange={(event) => {
              setAmountText(event.target.value);
              setError(null);
            }}
            placeholder="輸入繳款金額"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base font-semibold tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        {bankAccounts.length > 1 ? (
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              扣款銀行帳戶
            </span>
            <select
              value={bankAccount?.id ?? ""}
              onChange={(event) => {
                setBankAccountId(event.target.value);
                setError(null);
              }}
              className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            >
              {bankAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            從哪張銀行存款扣
          </span>
          {spendableHoldings.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-3 text-xs leading-relaxed text-[var(--muted)]">
              目前沒有可扣款的活存或定存，請先新增一筆銀行存款。
            </p>
          ) : (
            <select
              value={effectiveHoldingId}
              onChange={(event) => {
                setHoldingId(event.target.value);
                setError(null);
              }}
              className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            >
              {spendableHoldings.map((holding) => {
                const institution = holding.institution.trim();
                const label = institution
                  ? `${holding.name} · ${institution}`
                  : holding.name;
                return (
                  <option key={holding.id} value={holding.id}>
                    {label}（{formatMoney(holding.amount, currency)}）
                  </option>
                );
              })}
            </select>
          )}
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              繳款日期
            </span>
            <input
              type="date"
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                setError(null);
              }}
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              備註
            </span>
            <input
              type="text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="繳信用卡費"
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
        </div>

        {!bankAccount ? (
          <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            找不到銀行類型帳戶，請先在帳戶頁建立一個銀行帳戶後再繳款。
          </p>
        ) : null}

        {error ? (
          <p className="text-sm text-rose-600">{error}</p>
        ) : null}

        <button
          type="submit"
          disabled={
            submitting || !bankAccount || spendableHoldings.length === 0
          }
          className="min-h-12 w-full rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-4 py-2.5 text-sm font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
        >
          {submitting ? "處理中…" : "確認銀行已扣款"}
        </button>
      </form>
    </BottomSheet>
  );
}

function SetCreditDebtSheet({
  open,
  onClose,
  bookId,
  currency,
  creditCards,
  onUpdated,
}: {
  open: boolean;
  onClose: () => void;
  bookId: string | null;
  currency: string;
  creditCards: CreditCardAccountDebt[];
  onUpdated: (message: string) => void;
}) {
  const defaultCard =
    creditCards.find((item) => item.unpaidDebt > 0) ?? creditCards[0] ?? null;
  const [creditAccountId, setCreditAccountId] = useState(
    defaultCard?.account.id ?? "",
  );
  const [debtText, setDebtText] = useState(() =>
    defaultCard && defaultCard.unpaidDebt > 0
      ? String(defaultCard.unpaidDebt)
      : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedCard =
    creditCards.find((item) => item.account.id === creditAccountId) ??
    defaultCard;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!bookId) {
      setError("尚未選擇帳本，請稍後再試");
      return;
    }
    if (!selectedCard) {
      setError("找不到信用卡帳戶");
      return;
    }
    const parsedDebt = debtText.trim() === "" ? 0 : roundMoney(Number(debtText));
    if (!Number.isFinite(parsedDebt) || parsedDebt < 0) {
      setError("請輸入 0 或正數的待繳金額");
      return;
    }

    setSubmitting(true);
    try {
      await setCreditCardPendingDebt(
        bookId,
        selectedCard.account.id,
        parsedDebt,
      );
      void runSync();
      onUpdated(
        `已記錄「${selectedCard.account.name}」待繳卡費 ${formatMoney(parsedDebt, currency)}（銀行存款未扣）`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err, "更新待繳卡費失敗"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="設定待繳信用卡卡費"
      description="只記錄目前還沒扣款的待繳卡費，完全不會扣掉銀行存款"
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3.5">
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            信用卡帳戶
          </span>
          <select
            value={selectedCard?.account.id ?? ""}
            onChange={(event) => {
              const nextId = event.target.value;
              setCreditAccountId(nextId);
              const nextCard = creditCards.find(
                (item) => item.account.id === nextId,
              );
              if (nextCard) {
                setDebtText(
                  nextCard.unpaidDebt > 0 ? String(nextCard.unpaidDebt) : "",
                );
              }
              setError(null);
            }}
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          >
            {creditCards.map((item) => (
              <option key={item.account.id} value={item.account.id}>
                {item.account.name}（目前記錄 {formatMoney(item.unpaidDebt, currency)}）
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            目前待繳卡費（尚未從銀行扣款）
          </span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={debtText}
            onChange={(event) => {
              setDebtText(event.target.value);
              setError(null);
            }}
            placeholder="輸入待繳卡費金額，例：14143（填 0 代表無待繳）"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base font-semibold tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
            這個數字只用來顯示「待繳卡費」與試算扣完卡費後剩餘，不會更改你的銀行存款餘額。
          </p>
        </label>

        {error ? <p className="text-sm text-rose-600">{error}</p> : null}

        <button
          type="submit"
          disabled={submitting || !selectedCard}
          className="min-h-12 w-full rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-sm font-semibold text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
        >
          {submitting ? "儲存中…" : "儲存待繳金額（不扣存款）"}
        </button>
      </form>
    </BottomSheet>
  );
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
  const [syncStatus, setSyncStatus] = useState(() => getSyncStatus().status);
  useEffect(
    () => subscribeSyncStatus((status) => setSyncStatus(status)),
    [],
  );
  const loadingLedgerData =
    holdingsQuery.loading ||
    stockTradesQuery.loading ||
    creditSummaryQuery.loading ||
    syncStatus === "syncing";
  const confirm = useConfirm();
  const { show } = useToast();
  const currency = book?.currency ?? "TWD";

  const [kindFilter, setKindFilter] = useState<HoldingKind | "all">("all");
  const [allocMode, setAllocMode] = useState<"kind" | "item">("kind");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [debtSheetOpen, setDebtSheetOpen] = useState(false);
  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [editing, setEditing] = useState<Holding | null>(null);
  const [preview, setPreview] = useState<Holding | null>(null);

  const summary = useMemo(
    () => holdingsInterestSummary(holdings),
    [holdings],
  );
  const stockSummary = useMemo(
    () => summarizeStockPortfolio(holdings, stockTrades, book?.stock_usd_twd_rate ?? 0),
    [holdings, stockTrades, book?.stock_usd_twd_rate],
  );
  const liquidAssets = useMemo(
    () => holdings.filter((holding) => !holding.deleted_at && (holding.kind === "savings" || holding.kind === "deposit")),
    [holdings],
  );
  const liquidBalance = roundMoney(
    liquidAssets
      .reduce((sum, holding) => sum + holding.amount, 0),
  );
  const liquidTotal = roundMoney(
    liquidBalance - stockSummary.pendingBuyTotal - creditSummary.totalUnpaidDebt,
  );
  const cathaySavings = liquidAssets
    .filter((holding) => holding.kind === "savings" && /國泰/.test(`${holding.name}${holding.institution}`))
    .sort((a, b) => a.sort_order - b.sort_order)[0];
  const cathayAvailable = cathaySavings
    ? roundMoney(cathaySavings.amount - creditSummary.totalUnpaidDebt - stockSummary.pendingBuyTotal)
    : null;
  const allocationHoldings = liquidAssets;

  const allocation = useMemo((): CategoryBreakdownItem[] => {
    const total = roundMoney(allocationHoldings.reduce((sum, row) => sum + row.amount, 0) + stockSummary.totalCostBasis);
    if (total <= 0) return [];

    if (allocMode === "item") {
      const items = [...allocationHoldings]
        .filter((row) => row.amount > 0)
        .sort((a, b) => b.amount - a.amount)
        .map((row) => ({
          categoryId: row.id,
          name: row.name,
          color: row.color || "#7f8c8d",
          icon: row.icon || "dots",
          amount: row.amount,
          percent: (row.amount / total) * 100,
        }));
      if (stockSummary.totalCostBasis > 0) items.push({
        categoryId: "long-term-stock",
        name: "股票（長期投資）",
        color: "#5B9B81",
        icon: "chart",
        amount: stockSummary.totalCostBasis,
        percent: (stockSummary.totalCostBasis / total) * 100,
      });
      return items;
    }

    const byKind = new Map<HoldingKind, { amount: number; color: string; icon: string }>();
    for (const row of allocationHoldings) {
      if (row.amount <= 0) continue;
      const prev = byKind.get(row.kind);
      if (prev) prev.amount += row.amount;
      else byKind.set(row.kind, { amount: row.amount, color: row.color || "#7f8c8d", icon: row.icon || "dots" });
    }
    if (stockSummary.totalCostBasis > 0) {
      byKind.set("stock", { amount: stockSummary.totalCostBasis, color: "#5B9B81", icon: "chart" });
    }

    return [...byKind.entries()]
      .map(([kind, value]) => ({
        categoryId: kind,
        name: holdingKindLabel(kind),
        color: value.color,
        icon: value.icon,
        amount: value.amount,
        percent: (value.amount / total) * 100,
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [allocationHoldings, allocMode, stockSummary.totalCostBasis]);

  const today = todayLocal();
  const maturingHoldings = useMemo(
    () => getMaturingHoldings(holdings, today),
    [holdings, today],
  );

  const visible = useMemo(() => {
    const rows =
      kindFilter === "all"
        ? holdings
        : holdings.filter((item) => item.kind === kindFilter);
    return [...rows].sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "zh-Hant"),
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
          amount: roundMoney(items.reduce((sum, item) => sum + (item.kind === "stock" ? item.cost_basis ?? 0 : item.amount), 0)),
        };
      }).filter((group) => group.count > 0),
    [holdings],
  );

  function openCreate() {
    setEditing(null);
    setSheetOpen(true);
  }

  function openEdit(holding: Holding) {
    setEditing(holding);
    setSheetOpen(true);
  }

  function closeSheet() {
    setSheetOpen(false);
    setEditing(null);
  }

  async function handleSubmit(values: HoldingFormValues) {
    try {
      if (editing) {
        await updateHolding(editing.id, {
          ...values,
          amount: values.kind === "stock" ? editing.amount : values.amount,
          ticker: values.ticker,
          market: editing.market ?? "TW",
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
            void restoreHolding(holding.id).then(() => {
              void runSync();
            });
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
          <p className="text-sm leading-relaxed text-[var(--muted)]">
            活存與定存計入流動資金；股票獨立列為長期投資，按成交成本與持股股數記錄。
          </p>

          <MaturityNoticeCard
            items={maturingHoldings}
            currency={currency}
            onSelectHolding={openEdit}
          />

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--muted)]">可用流動資金（活存＋定存－股票交割－信用卡）</p>
            </div>
            <p
              className={[
                "mt-1 text-2xl font-semibold tabular-nums",
                liquidTotal < 0
                  ? "text-rose-700"
                  : "text-[var(--ink)]",
              ].join(" ")}
            >
              {formatMoney(
                liquidTotal,
                currency,
              )}
            </p>
            {creditSummary.accounts.length > 0 || stockSummary.pendingBuyTotal > 0 || liquidAssets.length > 0 ? (
              <div className="mt-3 space-y-2 border-t border-[var(--line)] pt-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">活存＋定存餘額</span>
                  <span className="font-semibold tabular-nums text-[var(--ink)]">{formatMoney(liquidBalance, currency)}</span>
                </div>
                {stockSummary.pendingBuyTotal > 0 ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--muted)]">待交割股票款（先從可用資金保留）</span>
                    <span className="font-semibold tabular-nums text-[#B45309]">-{formatMoney(stockSummary.pendingBuyTotal, currency)}</span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-[var(--muted)]">
                    待繳信用卡卡費（尚未扣款）
                  </span>
                  <span
                    className={[
                      "font-semibold tabular-nums",
                      creditSummary.totalUnpaidDebt > 0
                        ? "text-[#B45309]"
                        : "text-emerald-700",
                    ].join(" ")}
                  >
                    {creditSummary.totalUnpaidDebt > 0
                      ? `-${formatMoney(creditSummary.totalUnpaidDebt, currency)}`
                      : formatMoney(0, currency)}
                  </span>
                </div>
                {stockSummary.pendingBuyTotal > 0 ? <p className="text-[10px] leading-relaxed text-[var(--muted)]">股票款先從可用資金保留，到交割日才從國泰活存扣除。</p> : null}
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDebtSheetOpen(true)}
                    className="flex min-h-11 items-center justify-center rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95"
                  >
                    設定待繳（不扣款）
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaySheetOpen(true)}
                    className="flex min-h-11 items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95"
                  >
                    繳信用卡費
                  </button>
                </div>
              </div>
            ) : null}
            <div
              className={[
                "mt-3 grid grid-cols-2 gap-2 text-center",
                creditSummary.accounts.length > 0
                  ? "border-t border-[var(--line)] pt-3"
                  : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <div>
                <p className="text-[10px] text-[var(--muted)]">約月息</p>
                <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                  {formatMoney(summary.monthly, currency)}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-[var(--muted)]">約年息</p>
                <p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">
                  {formatMoney(summary.yearly, currency)}
                </p>
              </div>
            </div>
          </section>

          {liquidBalance > 0 || stockSummary.totalCostBasis > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-[var(--ink)]">
                  資產配置（股票按投入成本）
                </h2>
                <div className="flex gap-1 rounded-xl bg-[var(--paper)] p-0.5">
                  {(
                    [
                      ["kind", "依種類"],
                      ["item", "依項目"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setAllocMode(id)}
                      className={[
                        "min-h-9 rounded-lg px-2.5 text-xs font-medium",
                        allocMode === id
                          ? "border border-[#BFDBFE] bg-[#F0F7FF] text-[#2563EB]"
                          : "border border-transparent text-[var(--muted)]",
                      ].join(" ")}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <CategoryPieChart
                items={allocation}
                currency={currency}
                emptyLabel="尚無存款資料"
              />
            </section>
          ) : null}

          <button
            type="button"
            onClick={openCreate}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-[#A7DCC7] bg-[#E9F5F0] px-4 py-3 text-sm font-semibold text-[#08785C]"
          >
            <span aria-hidden className="text-lg leading-none">
              +
            </span>
            新增存款／股票
          </button>

          {kindFilter === "all" ? (
            <section className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--ink)]">資產種類</h2>
                <span className="text-[11px] text-[var(--muted)]">共 {holdings.length} 項</span>
              </div>
              {kindGroups.length > 0 ? (
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {kindGroups.map((group) => (
                    <li key={group.id}>
                      <button
                        type="button"
                        onClick={() => setKindFilter(group.id)}
                        className="flex min-h-20 w-full items-center gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-left transition hover:bg-white active:scale-[0.99]"
                      >
                        <span
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0F7A5F]"
                          aria-hidden
                        >
                          <svg className="h-4 w-4 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            {group.id === "stock" ? (
                              <path d="M4 18V6m0 12h16M7 14l4-4 3 3 5-6" />
                            ) : group.id === "deposit" ? (
                              <path d="M7 4h10M7 20h10M8 4c0 5 8 5 8 8s-8 3-8 8m8-16c0 5-8 5-8 8s8 3 8 8" />
                            ) : group.id === "savings" ? (
                              <path d="M3 10h18M5 10v9m4-9v9m6-9v9m4-9v9M3 20h18M12 4l9 4H3l9-4Z" />
                            ) : (
                              <path d="M4 7h16v12H4zM8 7V5h8v2m-5 4h2m-7 8h12" />
                            )}
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[var(--ink)]">
                            {group.id === "stock" ? "長期投資" : group.label}
                          </span>
                          <span className="mt-0.5 block truncate text-[11px] text-[var(--muted)]">
                            {group.hint} · {group.count} 項
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-sm font-semibold tabular-nums text-[var(--ink)]">
                            {formatMoney(group.amount, currency)}
                          </span>
                          <span className="text-[11px] text-[var(--muted)]">查看明細 ›</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface)]/60 px-3 py-8 text-center text-sm text-[var(--muted)]">
                  還沒有資產，先新增現金、存款或股票。
                </p>
              )}
            </section>
          ) : (
            <section className="space-y-2">
              <button
                type="button"
                onClick={() => setKindFilter("all")}
                className="min-h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--muted)] transition hover:text-[var(--ink)]"
              >
                ‹ 全部資產種類
              </button>
              <h2 className="text-sm font-semibold text-[var(--ink)]">
                {kindFilter === "stock" ? "長期投資" : HOLDING_KINDS.find((item) => item.id === kindFilter)?.label} · {kindCounts.get(kindFilter) ?? 0} 項
              </h2>
            </section>
          )}

          {kindFilter === "all" ? null : kindFilter === "stock" ? (
            <StockPortfolioPanel
              holdings={visible}
              bankHoldings={holdings
                .filter((item) => item.kind === "savings")
                .sort((a, b) => a.sort_order - b.sort_order)}
            />
          ) : visible.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--surface)]/60 px-3 py-8 text-center text-sm text-[var(--muted)]">
              這個種類還沒有存款。可自己新增，例如定存、ShopeePay、Touch n Go。
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {visible.map((holding) => {
                const interest = holdingInterest(holding);
                const maturityBadge = getMaturityBadge(holding.maturity_date, today);
                const availableAmount = cathaySavings?.id === holding.id ? cathayAvailable : null;

                return (
                  <li
                    key={holding.id}
                    className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 py-3"
                  >
                    <button
                      type="button"
                      onClick={() => openEdit(holding)}
                      aria-label={`編輯 ${holding.name}`}
                      className="flex w-full items-start gap-3 text-left"
                    >
                      <span
                        className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: holding.color || "#0f7a5f" }}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-[var(--ink)]">
                          {holding.name}
                        </span>
                        <span className="mt-0.5 block text-xs text-[var(--muted)]">
                          {holdingKindLabel(holding.kind)}
                          {holding.institution
                            ? ` · ${holding.institution}`
                            : ""}
                          {holding.annual_rate > 0
                            ? ` · ${formatRate(holding.annual_rate)}`
                            : ""}
                        </span>
                        {maturityBadge ? (
                          <span className="mt-1 block">
                            <span
                              className={[
                                "inline-block rounded-md px-1.5 py-0.5 text-[10px] tabular-nums",
                                maturityBadge.isUrgent
                                  ? maturityBadge.status === "overdue"
                                    ? "bg-rose-100 font-semibold text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                                    : maturityBadge.status === "today"
                                      ? "bg-sky-600 font-semibold text-white"
                                      : "bg-sky-100 dark:bg-sky-950/40 font-medium text-sky-900 dark:text-sky-200 border border-sky-200 dark:border-sky-800"
                                  : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]",
                              ].join(" ")}
                            >
                              ⏳ {maturityBadge.label}
                            </span>
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-semibold tabular-nums text-[var(--ink)]">
                          {formatMoney(holding.amount, currency)}
                        </span>
                        {availableAmount != null ? (
                          <span className="mt-0.5 block text-[11px] font-medium tabular-nums text-[#08785C]">
                            可用 {formatMoney(availableAmount, currency)}
                          </span>
                        ) : null}
                        {interest.monthly > 0 ? (
                          <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                            約月 {formatMoney(interest.monthly, currency)}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
                      {holding.kind !== "stock" ? <button
                        type="button"
                        onClick={() => setPreview(holding)}
                        className="min-h-11 rounded-xl px-2 text-xs text-[var(--accent)]"
                      >
                        利息明細
                      </button> : null}
                      {interest.monthly > 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRecordInterest(holding, "month")
                            }
                            className="min-h-11 rounded-xl px-2 text-xs text-[var(--accent)]"
                          >
                            記入月息
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRecordInterest(holding, "year")
                            }
                            className="min-h-11 rounded-xl px-2 text-xs text-[var(--accent)]"
                          >
                            記入年息
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleDelete(holding)}
                        className="min-h-11 rounded-xl px-2 text-xs text-[var(--muted)] hover:text-rose-600"
                      >
                        刪除
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            約月息／約年息依你填的年利率估算（本金 × 年利率）。實際入帳可能一年一次或不同規則，僅供參考。計息方式：
            {COMPOUNDING_OPTIONS.map((item) => item.label).join("、")}。
          </p>
        </div>
      )}

      <HoldingFormSheet
        key={sheetOpen ? (editing?.id ?? "new") : "closed"}
        open={sheetOpen}
        holding={editing}
        onClose={closeSheet}
        onSubmit={handleSubmit}
      />
      <HoldingProjectionSheet
        holding={preview}
        currency={currency}
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
      />
      <SetCreditDebtSheet
        key={debtSheetOpen ? "debt-open" : "debt-closed"}
        open={debtSheetOpen}
        onClose={() => setDebtSheetOpen(false)}
        bookId={bookId}
        currency={currency}
        creditCards={creditSummary.accounts}
        onUpdated={(message) => show(message, { variant: "success" })}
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
