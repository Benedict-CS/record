"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { BottomSheet } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import {
  HoldingFormSheet,
  type HoldingFormValues,
} from "@/components/HoldingFormSheet";
import { MaturityNoticeCard } from "@/components/MaturityNoticeCard";
import { CardStatementDetail } from "@/components/insights/CardStatementDetail";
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
import { MINUS, formatMoney, formatRate, isIsoDate, todayLocal, formatMonthDay } from "@/lib/format";
import {
  getMaturingHoldings,
  getMaturityBadge,
} from "@/lib/holding-maturity";
import {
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
import { pendingStockCashNet, summarizeStockPortfolio } from "@/lib/stocks";
import { getSyncStatus, runSync, subscribeSyncStatus } from "@/lib/sync/engine";
import { useTwQuotes, withQuotePrices } from "@/lib/hooks/useTwQuotes";
import { statementDueDate, type CreditCardAccountDebt } from "@/lib/credit-card";
import type {
  Account,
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
    if (date > todayLocal()) {
      // The bank balance moves now; a future date would also keep the bill
      // "unpaid" until then, reserving the same money twice.
      setError("繳款日期不能是未來；預約扣款請等扣款當天再記");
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
    >
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3.5">
        <p className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs leading-relaxed text-[#92400E]">
          還沒被銀行扣款？請改用「校正卡費」。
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
              className="min-h-9 rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-[11px] font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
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
              max={todayLocal()}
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
  dueDate,
  nextStatementDate,
}: {
  open: boolean;
  onClose: () => void;
  bookId: string | null;
  currency: string;
  creditCards: CreditCardAccountDebt[];
  onUpdated: (message: string) => void;
  /** Due date of the statement that last closed (e.g. 12/24). */
  dueDate: string | null;
  /** Next closing date (e.g. 1/8); its due date follows. */
  nextStatementDate: string | null;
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
  const [nextText, setNextText] = useState(() =>
    defaultCard && defaultCard.nextCycleAccrued > 0
      ? String(defaultCard.nextCycleAccrued)
      : "",
  );
  const nextDue = nextStatementDate ? statementDueDate(nextStatementDate) : null;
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
    const parsedNext = nextText.trim() === "" ? 0 : roundMoney(Number(nextText));
    if (!Number.isFinite(parsedDebt) || parsedDebt < 0 || !Number.isFinite(parsedNext) || parsedNext < 0) {
      setError("請輸入 0 或正數的金額");
      return;
    }

    setSubmitting(true);
    try {
      await setCreditCardPendingDebt(
        bookId,
        selectedCard.account.id,
        parsedDebt,
        undefined,
        parsedNext,
      );
      void runSync();
      onUpdated(
        `已更新「${selectedCard.account.name}」：本期待繳 ${formatMoney(parsedDebt, currency)}、下期累積 ${formatMoney(parsedNext, currency)}（存款未扣）`,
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
      title="校正卡費"
      description="照銀行帳單校正，不會扣存款"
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
                setNextText(
                  nextCard.nextCycleAccrued > 0 ? String(nextCard.nextCycleAccrued) : "",
                );
              }
              setError(null);
            }}
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          >
            {creditCards.map((item) => (
              <option key={item.account.id} value={item.account.id}>
                {item.account.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            本期還沒繳的{dueDate ? `（${formatMonthDay(dueDate)} 截止）` : ""}：已經繳清就填 0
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
            placeholder="0"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base font-semibold tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            下期累積{nextStatementDate && nextDue ? `（${formatMonthDay(nextStatementDate)} 結帳、${formatMonthDay(nextDue)} 扣款）` : ""}：銀行 App 的「未出帳」
          </span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={nextText}
            onChange={(event) => {
              setNextText(event.target.value);
              setError(null);
            }}
            placeholder="0"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base font-semibold tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
            結帳日一到，下期累積會自動變成待繳。已記在這張卡的消費會算進去，不會重複。
          </p>
        </label>

        {error ? <p className="text-sm text-rose-600">{error}</p> : null}

        <button
          type="submit"
          disabled={submitting || !selectedCard}
          className="min-h-12 w-full rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-sm font-semibold text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
        >
          {submitting ? "儲存中…" : "儲存（不扣存款）"}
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
  const [sheetOpen, setSheetOpen] = useState(false);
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
    if (!params.has("editStockTrade") && !params.has("buyStock") && !params.has("dividendStock")) return;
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
  const stockSummary = useMemo(
    () => summarizeStockPortfolio(pricedHoldings, stockTrades, book?.stock_usd_twd_rate ?? 0),
    [pricedHoldings, stockTrades, book?.stock_usd_twd_rate],
  );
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
              <p className="mt-1 text-[11px] leading-snug text-[var(--muted)]">股票成本 · {stockSummary.positions.length} 檔</p>
              {twQuotes.size > 0 && stockSummary.totalCostBasis > 0 ? (
                // 台股慣例：漲紅跌綠 (matches the broker app).
                <p className="mt-0.5 text-[11px] leading-snug tabular-nums text-[var(--muted)]">
                  現值 {formatMoney(stockSummary.totalNetMarketValue, currency)} ·{" "}
                  <span className={stockSummary.netUnrealizedPnl > 0 ? "text-[#DC2626]" : stockSummary.netUnrealizedPnl < 0 ? "text-[#15803D]" : ""}>
                    <span className="whitespace-nowrap">({stockSummary.netUnrealizedPct < 0 ? MINUS : stockSummary.netUnrealizedPct > 0 ? "+" : ""}{Math.abs(stockSummary.netUnrealizedPct).toFixed(1)}%)</span>
                  </span>
                </p>
              ) : null}
            </section>
          </div>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3.5">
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
                  <span className={`font-semibold tabular-nums ${pendingStockNet > 0 ? "text-[#B45309]" : "text-[#15803D]"}`}>{pendingStockNet > 0 ? MINUS : "+"}{formatMoney(Math.abs(pendingStockNet), currency)}</span>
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
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onClick={() => setDebtSheetOpen(true)} className="flex min-h-11 items-center justify-center rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#B45309] shadow-2xs transition hover:bg-[#FEF3C7] active:scale-95">校正卡費</button>
                <button type="button" onClick={() => setPaySheetOpen(true)} className="flex min-h-11 items-center justify-center rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-2.5 py-2 text-center text-xs font-semibold leading-tight text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95">繳信用卡費</button>
              </div>
              {summary.monthly > 0 || summary.yearly > 0 ? (
                <div className="grid grid-cols-2 gap-2 border-t border-[var(--line)] pt-2 text-center">
                  <div><p className="text-[10px] text-[var(--muted)]">約月息</p><p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.monthly, currency)}</p></div>
                  <div><p className="text-[10px] text-[var(--muted)]">約年息</p><p className="mt-0.5 text-xs font-semibold tabular-nums text-[var(--ink)]">{formatMoney(summary.yearly, currency)}</p></div>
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
                        onClick={() => setKindFilter((current) => current === group.id ? "all" : group.id)}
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
              <button type="button" onClick={() => setKindFilter("all")} className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 text-xs font-medium text-[var(--muted)]">收合</button>
            </div>
          ) : null}

          {kindFilter === "all" ? null : kindFilter === "stock" ? (
            <StockPortfolioPanel
              holdings={withQuotePrices(visible, twQuotes)}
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
                                    ? "border border-[#FECDD3] bg-[#FFF1F2] font-semibold text-[#E11D48]"
                                    : maturityBadge.status === "today"
                                      ? "border border-[#BFDBFE] bg-[#F0F7FF] font-semibold text-[#2563EB]"
                                      : "border border-[#DBEAFE] bg-white font-medium text-[#1D4ED8]"
                                  : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]",
                              ].join(" ")}
                            >
                              {maturityBadge.label}
                            </span>
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-right">
                        {availableAmount != null ? (
                          <>
                            <span className="block text-[10px] text-[var(--muted)]">可用餘額</span>
                            <span className={`block text-sm font-semibold tabular-nums ${availableAmount < 0 ? "text-rose-700" : "text-[var(--ink)]"}`}>
                              {formatMoney(availableAmount, currency)}
                            </span>
                            <span className="block text-[11px] text-[var(--muted)]">
                              已預留待繳卡費與待交割（下期卡費結帳後才預留）
                            </span>
                            <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                              帳戶餘額 {formatMoney(holding.amount, currency)}
                            </span>
                          </>
                        ) : (
                          <span className="block text-sm font-semibold tabular-nums text-[var(--ink)]">
                            {formatMoney(holding.amount, currency)}
                          </span>
                        )}
                        {interest.monthly > 0 ? (
                          <span className="mt-0.5 block text-[11px] tabular-nums text-[var(--muted)]">
                            約月 {formatMoney(interest.monthly, currency)}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-[var(--line)] pt-2.5">
                      {holding.kind !== "stock" ? <button
                        type="button"
                        onClick={() => setPreview(holding)}
                        className="min-h-9 rounded-lg border border-[#A7DCC7] bg-[#F0F8F4] px-3 text-xs font-medium text-[#08785C] transition hover:bg-[#E9F5F0] active:scale-95"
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
                            className="min-h-9 rounded-lg border border-[#A7DCC7] bg-[#F0F8F4] px-3 text-xs font-medium text-[#08785C] transition hover:bg-[#E9F5F0] active:scale-95"
                          >
                            記入月息
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRecordInterest(holding, "year")
                            }
                            className="min-h-9 rounded-lg border border-[#A7DCC7] bg-[#F0F8F4] px-3 text-xs font-medium text-[#08785C] transition hover:bg-[#E9F5F0] active:scale-95"
                          >
                            記入年息
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void handleDelete(holding)}
                        className="min-h-9 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs font-medium text-[#556377] transition hover:text-[#E11D48] active:scale-95"
                      >
                        刪除
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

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
