"use client";

import { useState, type FormEvent } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { roundMoney } from "@/lib/calculator";
import { statementDueDate, type CreditCardAccountDebt } from "@/lib/credit-card";
import { setCreditCardPendingDebt } from "@/lib/db/crud";
import { formatMoney, formatMonthDay } from "@/lib/format";
import { runSync } from "@/lib/sync/engine";

/** 校正卡費: match 本期待繳 and 下期累積 with the bank, without touching the savings balance. */
export function SetCreditDebtSheet({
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
  // The field shows the app's own figure. Only a figure that was typed is the bank's:
  // stored as such, it would hide a card entry that is deleted later.
  const [nextTyped, setNextTyped] = useState(false);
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
      const saved = await setCreditCardPendingDebt(
        bookId,
        selectedCard.account.id,
        parsedDebt,
        undefined,
        nextTyped ? parsedNext : undefined,
      );
      void runSync();
      const more = nextTyped && saved.nextCycleAccrued > parsedNext;
      onUpdated(
        `已更新「${selectedCard.account.name}」：本期待繳 ${formatMoney(saved.unpaidDebt, currency)}、下期累積 ${formatMoney(saved.nextCycleAccrued, currency)}（${more ? "已記的消費比填的多，" : ""}存款未扣）`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "更新待繳卡費失敗");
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
                setNextTyped(false);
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
              setNextTyped(true);
              setError(null);
            }}
            placeholder="0"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-base font-semibold tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
            結帳日一到，下期累積會自動變成待繳。已記在這張卡的消費會算進去，不會重複。
          </p>
        </label>

        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}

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
