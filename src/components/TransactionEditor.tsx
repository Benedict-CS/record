"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AmountKeypad } from "@/components/AmountKeypad";
import { BankHoldingField } from "@/components/BankHoldingField";
import { useBook } from "@/components/BookProvider";
import { CategoryPickerGrid } from "@/components/CategoryPickerGrid";
import { NoteSuggest } from "@/components/NoteSuggest";
import { SplitField } from "@/components/SplitField";
import { TreatTagField } from "@/components/TreatTagField";
import { BorrowedField } from "@/components/BorrowedField";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/ToastProvider";
import { formatCalcNumber } from "@/lib/calculator";
import {
  duplicateTransaction,
  markBorrowedSettled,
  markReimbursementReceived,
  releaseHold,
  restoreDeletedPair,
  softDeleteTransaction,
  undoBorrowedSettled,
  undoReimbursementReceived,
  listRecentNotes,
  updateTransaction,
} from "@/lib/db/crud";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import { rememberAccount, rememberHolding, rememberTxType } from "@/lib/last-account";
import { preferredCategoryId, rememberCategory } from "@/lib/last-category";
import { HOLD_REFUND_NOTE_PREFIX } from "@/lib/reimbursement";
import { parseSplits, splitsOverAmount } from "@/lib/split";
import { TREAT_TAG } from "@/lib/transaction-tag";
import { useHoldings } from "@/lib/hooks/useLedgerData";
import { runSync } from "@/lib/sync/engine";
import type { Account, Category, SplitShare, Transaction, TransactionType } from "@/lib/types";

type FormType = "income" | "expense" | "hold";
type KeypadTarget = "amount" | "reimbursable";

function toFormType(type: TransactionType): FormType {
  if (type === "income") return "income";
  if (type === "hold") return "hold";
  return "expense";
}

export function TransactionEditor({
  transaction,
  accounts,
  categories,
  onClose,
}: {
  transaction: Transaction;
  accounts: Account[];
  categories: Category[];
  onClose: () => void;
}) {
  const { book } = useBook();
  const holdings = useHoldings();
  const { show } = useToast();
  const confirm = useConfirm();
  const [type, setType] = useState<FormType>(toFormType(transaction.type));
  const [amount, setAmount] = useState<number | null>(
    Number.isFinite(transaction.amount) ? transaction.amount : null,
  );
  const [reimbursable, setReimbursable] = useState<number | null>(
    transaction.reimbursable_amount != null &&
      Number.isFinite(transaction.reimbursable_amount) &&
      transaction.reimbursable_amount > 0
      ? transaction.reimbursable_amount
      : null,
  );
  const [date, setDate] = useState(transaction.date);
  const [note, setNote] = useState(transaction.note);
  const [accountId, setAccountId] = useState(transaction.account_id);
  const [holdingId, setHoldingId] = useState(transaction.holding_id ?? "");
  const [categoryId, setCategoryId] = useState(transaction.category_id ?? "");
  const [treat, setTreat] = useState(transaction.tag === TREAT_TAG);
  const [borrowedEnabled, setBorrowedEnabled] = useState(
    Boolean(transaction.borrowed_from),
  );
  const [borrowedFrom, setBorrowedFrom] = useState(
    transaction.borrowed_from ?? "",
  );
  const [borrowedAmount, setBorrowedAmount] = useState<number | null>(
    transaction.borrowed_amount != null &&
      Number.isFinite(transaction.borrowed_amount) &&
      transaction.borrowed_amount !== transaction.amount
      ? transaction.borrowed_amount
      : null,
  );
  const [borrowedSettled, setBorrowedSettled] = useState(
    Boolean(transaction.borrowed_settled),
  );
  const [splits, setSplits] = useState<SplitShare[] | null>(
    parseSplits(transaction.splits),
  );
  const [noteSuggestions, setNoteSuggestions] = useState<string[]>([]);
  const [keypadTarget, setKeypadTarget] = useState<KeypadTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [marking, setMarking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [seededFrom, setSeededFrom] = useState(transaction);
  const canRelease =
    transaction.type === "hold" &&
    (transaction.hold_status ?? "held") === "held";
  const isReleasedHold =
    transaction.type === "hold" &&
    transaction.hold_status === "released";
  const canMarkReimbursed =
    transaction.type === "expense" &&
    transaction.reimbursable_amount != null &&
    transaction.reimbursable_amount > 0 &&
    transaction.reimbursement_status === "pending";
  const isReimbursed =
    transaction.type === "expense" &&
    transaction.reimbursement_status === "received";
  const canMarkBorrowedSettled =
    transaction.type === "expense" &&
    Boolean(transaction.borrowed_from?.trim()) &&
    !transaction.borrowed_settled;
  const isBorrowedSettledTx =
    transaction.type === "expense" &&
    Boolean(transaction.borrowed_from?.trim()) &&
    Boolean(transaction.borrowed_settled);

  if (seededFrom !== transaction) {
    setSeededFrom(transaction);
    setType(toFormType(transaction.type));
    setAmount(Number.isFinite(transaction.amount) ? transaction.amount : null);
    setReimbursable(
      transaction.reimbursable_amount != null &&
        Number.isFinite(transaction.reimbursable_amount) &&
        transaction.reimbursable_amount > 0
        ? transaction.reimbursable_amount
        : null,
    );
    setDate(transaction.date);
    setNote(transaction.note);
    setAccountId(transaction.account_id);
    setCategoryId(transaction.category_id ?? "");
    setHoldingId(transaction.holding_id ?? "");
    setTreat(transaction.tag === TREAT_TAG);
    setBorrowedEnabled(Boolean(transaction.borrowed_from));
    setBorrowedFrom(transaction.borrowed_from ?? "");
    setBorrowedAmount(
      transaction.borrowed_amount != null &&
        Number.isFinite(transaction.borrowed_amount) &&
        transaction.borrowed_amount !== transaction.amount
        ? transaction.borrowed_amount
        : null,
    );
    setBorrowedSettled(Boolean(transaction.borrowed_settled));
    setSplits(parseSplits(transaction.splits));
    setError(null);
  }

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const filteredCategories = useMemo(
    () => categories.filter((category) => category.kind === type),
    [categories, type],
  );

  const effectiveAccountId = accountId || accounts[0]?.id || "";
  const selectedAccount =
    accounts.find((account) => account.id === effectiveAccountId) ?? null;
  const bankMove =
    (type === "expense" || type === "income") && selectedAccount?.type === "bank";
  const cashMove =
    (type === "expense" || type === "income") && selectedAccount?.type === "cash";
  const availableCategoryIds = filteredCategories.map((row) => row.id);
  const effectiveCategoryId =
    type === "hold"
      ? categoryId && availableCategoryIds.includes(categoryId)
        ? categoryId
        : null
      : preferredCategoryId(categoryId, "", availableCategoryIds);

  useEffect(() => {
    if (!book?.id) return;
    let cancelled = false;
    void listRecentNotes(book.id, {
      type,
      categoryId: type === "hold" ? null : effectiveCategoryId || null,
    }).then((notes) => {
      if (!cancelled) setNoteSuggestions(notes);
    });
    return () => {
      cancelled = true;
    };
  }, [book?.id, type, effectiveCategoryId]);

  const estimatedSelfPay =
    type === "expense" &&
    amount != null &&
    reimbursable != null &&
    reimbursable > 0
      ? Math.max(0, amount - reimbursable)
      : null;

  async function onRelease() {
    const ok = await confirm({
      title: "標記已退回？",
      message: "會在今天記入一筆同額收入，帳戶餘額加回，且不再算「暫時扣住」。",
      confirmLabel: "已退回",
    });
    if (!ok) return;
    setError(null);
    setReleasing(true);
    try {
      const income = await releaseHold(transaction.id, todayLocal());
      if (!income) {
        setError("這筆已退回或無法退回");
        return;
      }
      void runSync();
      show("已標記退回，帳戶餘額已還原", { variant: "success" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "退回失敗");
    } finally {
      setReleasing(false);
    }
  }

  async function onMarkReimbursed() {
    setError(null);
    setMarking(true);
    try {
      await markReimbursementReceived(transaction.id);
      void runSync();
      show("已銷帳（不另記收入）", { variant: "success" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "銷帳失敗");
    } finally {
      setMarking(false);
    }
  }

  async function onMarkBorrowedSettled() {
    setError(null);
    setMarking(true);
    try {
      await markBorrowedSettled(transaction.id);
      void runSync();
      show("已標記還款", { variant: "success" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "標記還款失敗");
    } finally {
      setMarking(false);
    }
  }

  async function onUndoBorrowedSettled() {
    setError(null);
    setMarking(true);
    try {
      await undoBorrowedSettled(transaction.id);
      void runSync();
      show("已改回待還款", { variant: "info" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消失敗");
    } finally {
      setMarking(false);
    }
  }

  async function onUndoReimbursed() {
    setError(null);
    setMarking(true);
    try {
      await undoReimbursementReceived(transaction.id);
      void runSync();
      show("已改回待報銷", { variant: "info" });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消失敗");
    } finally {
      setMarking(false);
    }
  }

  async function onDelete() {
    const isRefund =
      transaction.type === "income" &&
      transaction.note.startsWith(HOLD_REFUND_NOTE_PREFIX);
    const ok = await confirm({
      title: "刪除這筆紀錄？",
      message:
        transaction.type === "hold" && transaction.release_transaction_id
          ? "這筆扣住的退回收入會一起刪除。刪除後幾秒內可按「復原」。"
          : isRefund
            ? "刪除退回後，原本的扣住會回到「暫時扣住」。刪除後幾秒內可按「復原」。"
            : "刪除後幾秒內可按「復原」，之後會同步到其他裝置。",
      confirmLabel: "刪除",
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const deleted = await softDeleteTransaction(transaction.id);
      void runSync();
      onClose();
      show("已刪除", {
        variant: "info",
        duration: 5000,
        action: {
          label: "復原",
          onClick: () => {
            void restoreDeletedPair(deleted)
              .then(() => runSync())
              .catch((err: unknown) => {
                show(err instanceof Error ? err.message : "復原失敗", {
                  variant: "error",
                });
              });
          },
        },
      });
    } catch (err) {
      show(err instanceof Error ? err.message : "刪除失敗", {
        variant: "error",
      });
    } finally {
      setDeleting(false);
    }
  }

  async function onDuplicate() {
    if (transaction.type === "invest") return;
    setDuplicating(true);
    try {
      const copy = await duplicateTransaction(transaction.id, todayLocal());
      if (!copy) {
        show("無法複製這筆紀錄", { variant: "error" });
        return;
      }
      void runSync();
      onClose();
      show("已複製到今天", { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "複製失敗", {
        variant: "error",
      });
    } finally {
      setDuplicating(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (isReleasedHold) {
      setError("已退回的扣住只能查看，無法再改金額或類型");
      return;
    }

    if (!isIsoDate(date)) {
      setError("請選擇日期");
      return;
    }
    if (amount === null || !Number.isFinite(amount) || amount < 0) {
      setError("請輸入金額（請客可填 0）");
      return;
    }
    if (type === "hold" && amount <= 0) {
      setError("扣住金額需大於 0");
      return;
    }
    if (!effectiveAccountId) {
      setError("請先建立帳戶");
      return;
    }
    if (type === "hold" && !note.trim()) {
      setError("請寫明扣住項目，例如：宿舍押金");
      return;
    }
    if (type !== "hold" && !effectiveCategoryId) {
      setError("請選擇分類");
      return;
    }
    if (
      type === "expense" &&
      reimbursable != null &&
      reimbursable > 0 &&
      reimbursable > amount
    ) {
      setError("待報銷金額不可大於實付");
      return;
    }

    if (type === "expense" && splits && splitsOverAmount(amount, splits)) {
      setError("別人的份額加起來超過這筆總金額");
      return;
    }

    setSaving(true);
    try {
      await updateTransaction(transaction.id, {
        type,
        amount,
        date,
        note: note.trim(),
        account_id: effectiveAccountId,
        category_id: effectiveCategoryId ? String(effectiveCategoryId) : null,
        transfer_account_id: null,
        hold_status: type === "hold" ? (transaction.hold_status ?? "held") : null,
        splits: type === "expense" ? splits : null,
        reimbursable_amount:
          type === "expense" && reimbursable != null && reimbursable > 0
            ? reimbursable
            : null,
        reimbursement_status:
          type === "expense" && reimbursable != null && reimbursable > 0
            ? (transaction.reimbursement_status === "received"
                ? "received"
                : "pending")
            : null,
        holding_id: bankMove && holdingId ? holdingId : null,
        tag: type === "expense" && treat ? TREAT_TAG : null,
        borrowed_from:
          type === "expense" && borrowedEnabled
            ? borrowedFrom.trim() || "他人"
            : null,
        borrowed_amount:
          type === "expense" && borrowedEnabled
            ? borrowedAmount != null && borrowedAmount > 0
              ? borrowedAmount
              : amount
            : null,
        borrowed_settled:
          type === "expense" && borrowedEnabled
            ? Boolean(borrowedSettled)
            : null,
      });
      rememberTxType(type);
      if ((type === "expense" || type === "income") && effectiveCategoryId) {
        rememberCategory(type, String(effectiveCategoryId));
      }
      if (book?.id && effectiveAccountId) rememberAccount(book.id, effectiveAccountId);
      if (book?.id && bankMove && holdingId) rememberHolding(book.id, holdingId);
      void runSync();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setSaving(false);
    }
  }

  const amountLabel =
    amount === null
      ? "點擊輸入金額"
      : formatMoney(amount, book?.currency);
  const reimbursableLabel =
    reimbursable === null
      ? "選填"
      : formatMoney(reimbursable, book?.currency);

  if (transaction.type === "invest") {
    return (
      <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
        <button
          type="button"
          aria-label="關閉"
          className="absolute inset-0 bg-[var(--ink)]/40"
          onClick={onClose}
        />
        <div className="relative z-10 w-full max-w-lg rounded-t-2xl border border-[var(--line)] bg-[var(--surface)] p-4 shadow-lg sm:mx-4 sm:rounded-2xl">
          <h2 className="text-base font-semibold text-[var(--ink)]">定期定額</h2>
          <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
            {transaction.note || "這筆"}{" "}
            {formatMoney(transaction.amount, book?.currency)}{" "}
            已從銀行換成持股，沒有算進支出。之後每個月請到每月固定調整。
          </p>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => void onDelete()}
              className="min-h-11 flex-1 rounded-xl border border-rose-200 bg-rose-50 text-sm font-medium text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300 transition active:bg-rose-100 disabled:opacity-50"
            >
              {deleting ? "刪除中…" : "刪除這筆紀錄"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 flex-1 rounded-xl bg-[var(--ink)] text-sm font-medium text-[var(--paper)]"
            >
              關閉
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
        <button
          type="button"
          aria-label="關閉"
          className="absolute inset-0 bg-[var(--ink)]/40"
          onClick={onClose}
        />
        <form
          onSubmit={onSubmit}
          className="relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[var(--line)] bg-[var(--surface)] p-4 shadow-lg sm:mx-4 sm:rounded-2xl"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-[var(--ink)]">編輯交易</h2>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 px-2 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
            >
              關閉
            </button>
          </div>

          <div className="space-y-3">
            {isReleasedHold ? (
              <p className="rounded-xl border border-blue-200/60 bg-blue-50/80 px-3 py-2 text-xs leading-relaxed text-blue-950 dark:border-blue-800/40 dark:bg-blue-950/40 dark:text-blue-200">
                這筆扣住已退回。金額與類型已鎖定；帳戶餘額已透過退回紀錄還原。
              </p>
            ) : null}

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["expense", "支出"],
                  ["income", "收入"],
                  ["hold", "扣住"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  disabled={isReleasedHold}
                  onClick={() => {
                    setType(value);
                    setCategoryId("");
                    if (value !== "expense") setReimbursable(null);
                  }}
                  className={[
                    "min-h-11 rounded-xl px-2 py-2 text-sm font-medium transition active:scale-95 disabled:opacity-50 disabled:active:scale-100",
                    type === value
                      ? value === "expense"
                        ? "bg-[#FEF2F2] text-[#DC2626] border-2 border-[#FCA5A5] font-semibold shadow-2xs"
                        : value === "income"
                          ? "bg-[#F0FDF4] text-[#16A34A] border-2 border-[#86EFAC] font-semibold shadow-2xs"
                          : "bg-[#F0F7FF] text-[#2563EB] border-2 border-[#93C5FD] font-semibold shadow-2xs"
                      : "bg-[var(--surface)] text-[var(--muted)] border border-[var(--line)]",
                  ].join(" ")}
                >
                  {label}
                </button>
              ))}
            </div>

            {type === "hold" && !isReleasedHold ? (
              <p className="text-xs leading-relaxed text-[var(--muted)]">
                錢被扣住、之後會退或結算（押金、電費預繳）。不計入支出。
              </p>
            ) : null}

            <div className="block">
              <span className="mb-1 block text-xs text-[var(--muted)]">
                {type === "expense" ? "實付金額" : "金額"}
              </span>
              <button
                type="button"
                disabled={isReleasedHold}
                onClick={() => setKeypadTarget("amount")}
                className={[
                  "flex min-h-14 w-full items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-left outline-none focus:border-[var(--accent)] disabled:opacity-60",
                  amount === null ? "text-[var(--muted)]" : "text-[var(--ink)]",
                ].join(" ")}
              >
                <span className="text-2xl font-semibold tabular-nums">
                  {amountLabel}
                </span>
                <span className="text-xs text-[var(--muted)]">計算機</span>
              </button>
            </div>

            {type === "expense" ? (
              <div className="block">
                <span className="mb-1 block text-xs text-[var(--muted)]">
                  待報銷（公司補助／退稅，選填）
                </span>
                <button
                  type="button"
                  onClick={() => setKeypadTarget("reimbursable")}
                  className={[
                    "flex min-h-12 w-full items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-left outline-none focus:border-[var(--accent)]",
                    reimbursable === null
                      ? "text-[var(--muted)]"
                      : "text-[var(--ink)]",
                  ].join(" ")}
                >
                  <span className="text-lg font-semibold tabular-nums">
                    {reimbursableLabel}
                  </span>
                  <span className="text-xs text-[var(--muted)]">計算機</span>
                </button>
                {estimatedSelfPay != null ? (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                    實付 {formatMoney(amount!, book?.currency)}｜待報銷{" "}
                    {formatMoney(reimbursable!, book?.currency)}｜預估自付{" "}
                    {formatMoney(estimatedSelfPay, book?.currency)}
                    {isReimbursed ? " · 已銷帳" : ""}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--muted)]">日期</span>
                <input
                  type="date"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--muted)]">帳戶</span>
                <select
                  value={effectiveAccountId}
                  onChange={(event) => setAccountId(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                >
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {bankMove ? (
              <BankHoldingField
                holdings={holdings}
                value={holdingId}
                onChange={setHoldingId}
                currency={book?.currency}
                purpose={type === "income" ? "income" : "expense"}
              />
            ) : null}

            {cashMove ? (
              <p className="text-[11px] leading-relaxed text-[var(--muted)]">
                現金不會自動改動存款，請自己到存款頁調整現金。
              </p>
            ) : null}

            <NoteSuggest
              label={type === "hold" ? "扣住項目" : "備註"}
              value={note}
              onChange={setNote}
              suggestions={noteSuggestions}
              placeholder={
                type === "hold" ? "例：宿舍押金、電費預繳" : "例：便當、家樂福"
              }
            />

            {type !== "hold" ? (
              <div className="block">
                <span className="mb-1.5 block text-xs text-[var(--muted)]">分類</span>
                {filteredCategories.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-4 text-center text-xs text-[var(--muted)]">
                    還沒有分類。
                  </p>
                ) : (
                  <CategoryPickerGrid
                    categories={filteredCategories}
                    value={String(effectiveCategoryId)}
                    onChange={setCategoryId}
                  />
                )}
                {type === "expense" ? (
                  <div className="mt-2.5 space-y-2">
                    <TreatTagField checked={treat} onChange={setTreat} />
                    <BorrowedField
                      key={`borrowed-${transaction.id}`}
                      amount={amount}
                      currency={book?.currency}
                      enabled={borrowedEnabled}
                      onEnabledChange={setBorrowedEnabled}
                      borrowedFrom={borrowedFrom}
                      onBorrowedFromChange={setBorrowedFrom}
                      borrowedAmount={borrowedAmount}
                      onBorrowedAmountChange={setBorrowedAmount}
                      borrowedSettled={borrowedSettled}
                      onBorrowedSettledChange={setBorrowedSettled}
                      isEdit
                    />
                    <SplitField
                      key={`split-${transaction.id}`}
                      amount={amount}
                      currency={book?.currency}
                      value={splits}
                      onChange={setSplits}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            {error ? (
              <p className="text-sm text-rose-600 dark:text-rose-400">{error}</p>
            ) : null}

            {canRelease ? (
              <button
                type="button"
                disabled={releasing}
                onClick={() => void onRelease()}
                className="min-h-12 w-full rounded-xl bg-[#F0F7FF] text-[#2563EB] border border-[#BFDBFE] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#DBEAFE] active:scale-95 disabled:opacity-60 transition"
              >
                {releasing ? "處理中…" : "標記退回"}
              </button>
            ) : null}

            {canMarkReimbursed ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onMarkReimbursed()}
                className="min-h-12 w-full rounded-xl bg-[#F0F9FF] text-[#0284C7] border border-[#BAE6FD] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#E0F2FE] active:scale-95 disabled:opacity-60 transition"
              >
                {marking ? "處理中…" : "銷帳（補助／退稅已收到）"}
              </button>
            ) : null}

            {isReimbursed ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onUndoReimbursed()}
                className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 py-2.5 text-sm font-medium text-[var(--ink)] disabled:opacity-60"
              >
                {marking ? "處理中…" : "取消銷帳（改回待報銷）"}
              </button>
            ) : null}

            {canMarkBorrowedSettled ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onMarkBorrowedSettled()}
                className="min-h-12 w-full rounded-xl bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#DCFCE7] active:scale-95 disabled:opacity-60 transition"
              >
                {marking ? "處理中…" : `標記已還款給 ${transaction.borrowed_from ?? "對方"}`}
              </button>
            ) : null}

            {isBorrowedSettledTx ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onUndoBorrowedSettled()}
                className="min-h-12 w-full rounded-xl bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#FEF3C7] active:scale-95 disabled:opacity-60 transition"
              >
                {marking ? "處理中…" : "改回待還款"}
              </button>
            ) : null}

            {isReleasedHold ? (
              <p className="text-center text-xs text-[var(--muted)]">這筆已退回</p>
            ) : null}

            {isReimbursed ? (
              <p className="text-center text-xs text-[var(--muted)]">
                帳戶仍記實付全額；列表主數字是自付。可按上方取消銷帳。
              </p>
            ) : null}

            <button
              type="submit"
              disabled={saving || isReleasedHold || deleting || duplicating}
              className="min-h-12 w-full rounded-xl bg-[var(--ink)] px-4 py-2.5 text-sm font-medium text-[var(--paper)] transition active:scale-[0.99] disabled:opacity-60"
            >
              {saving ? "儲存中…" : isReleasedHold ? "僅供查看" : "儲存變更"}
            </button>

            <div className="flex items-center gap-2 pt-1">
              {!isReleasedHold ? (
                <button
                  type="button"
                  disabled={duplicating || saving || deleting}
                  onClick={() => void onDuplicate()}
                  className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] transition active:bg-[rgba(28,43,36,0.04)] disabled:opacity-50"
                >
                  <svg
                    className="h-4 w-4 text-[var(--muted)]"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                    aria-hidden
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                    />
                  </svg>
                  <span>{duplicating ? "複製中…" : "複製這筆"}</span>
                </button>
              ) : null}

              <button
                type="button"
                disabled={deleting || saving || duplicating}
                onClick={() => void onDelete()}
                className={[
                  "flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300 transition active:bg-rose-100 disabled:opacity-50",
                  !isReleasedHold ? "flex-1" : "w-full",
                ].join(" ")}
              >
                <svg
                  className="h-4 w-4 text-rose-700 dark:text-rose-400"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
                <span>{deleting ? "刪除中…" : "刪除這筆紀錄"}</span>
              </button>
            </div>
          </div>
        </form>
      </div>

      <AmountKeypad
        open={keypadTarget !== null}
        initialExpression={
          keypadTarget === "reimbursable"
            ? reimbursable !== null
              ? formatCalcNumber(reimbursable)
              : ""
            : amount !== null
              ? formatCalcNumber(amount)
              : ""
        }
        onClose={() => setKeypadTarget(null)}
        onConfirm={(value) => {
          if (keypadTarget === "reimbursable") {
            setReimbursable(value > 0 ? value : null);
          } else {
            setAmount(value);
          }
          setKeypadTarget(null);
        }}
      />
    </>
  );
}
