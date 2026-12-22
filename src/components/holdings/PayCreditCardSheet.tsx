"use client";

import { useMemo, useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { roundMoney } from "@/lib/calculator";
import type { CreditCardAccountDebt } from "@/lib/credit-card";
import { payCreditCardBill } from "@/lib/db/crud";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import { preferredStoredId, rememberHolding, useRememberedHolding } from "@/lib/last-account";
import { runSync } from "@/lib/sync/engine";
import type { Account, Holding } from "@/lib/types";

/** 繳信用卡費: move the paid amount from a bank holding to the card. */
export function PayCreditCardSheet({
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
      setError(err instanceof Error && err.message ? err.message : "繳信用卡費失敗");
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
              className="min-h-11 rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-[11px] font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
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
          <p className="text-sm text-rose-600" role="alert">{error}</p>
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
