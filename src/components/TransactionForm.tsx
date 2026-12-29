"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { AmountKeypad } from "@/components/AmountKeypad";
import { BankHoldingField } from "@/components/BankHoldingField";
import { useBook } from "@/components/BookProvider";
import { CategoryPickerGrid } from "@/components/CategoryPickerGrid";
import { DiscountField } from "@/components/DiscountField";
import { FeeField } from "@/components/FeeField";
import { NoteSuggest } from "@/components/NoteSuggest";
import { ReceiptField } from "@/components/ReceiptField";
import { SplitField } from "@/components/SplitField";
import { useToast } from "@/components/ToastProvider";
import { TreatTagField } from "@/components/TreatTagField";
import { BorrowedField } from "@/components/BorrowedField";
import { createTransaction, updateTransaction } from "@/lib/db/crud";
import {
  normalizeDiscountAmount,
  normalizeDiscountSource,
} from "@/lib/discount";
import { getReceipt, saveWithReceipt, type ReceiptChange } from "@/lib/db/receipts";
import { compressReceiptFile, localReceiptPath } from "@/lib/receipt";
import { deductionsOverAmount, parseSplits, splitsOverAmount } from "@/lib/split";
import { formatCalcNumber } from "@/lib/calculator";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import { totalWithFee } from "@/lib/fee";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import {
  preferredStoredId,
  isFormTxType,
  rememberAccount,
  rememberHolding,
  rememberTxType,
  useRememberedAccount,
  useRememberedHolding,
  useRememberedTxType,
} from "@/lib/last-account";
import {
  preferredCategoryId,
  rememberCategory,
  useRememberedCategory,
} from "@/lib/last-category";
import { TREAT_TAG } from "@/lib/transaction-tag";
import { recordHasAdvancedValue } from "@/lib/advanced-fields";
import { useHoldings, useRecurringRules } from "@/lib/hooks/useLedgerData";
import { useNoteIndex } from "@/lib/hooks/useNoteIndex";
import { dominantCategoryForNote } from "@/lib/note-suggest";
import { nextUpcomingCharge } from "@/lib/recurring";
import { runSync } from "@/lib/sync/engine";
import type { Account, Category, SplitShare, Transaction, TransactionType } from "@/lib/types";

type FormType = "income" | "expense" | "hold";
type KeypadTarget = "amount" | "reimbursable" | "discount" | "fee";

function toFormType(type: TransactionType | undefined): FormType {
  if (type === "income") return "income";
  if (type === "hold") return "hold";
  return "expense";
}

export function TransactionForm({
  accounts,
  categories,
  initial,
  onSaved,
  onDirtyChange,
  bare = false,
  defaultDate,
  defaultAccountId,
}: {
  accounts: Account[];
  categories: Category[];
  initial?: Transaction | null;
  onSaved?: (saved: { date: string }) => void;
  /** Reports whether the form holds unsaved input (see useDiscardGuard). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Drop the outer card chrome when the form lives inside a sheet. */
  bare?: boolean;
  /** Prefill date when creating (e.g. calendar day). */
  defaultDate?: string;
  /** Prefill account when creating (e.g. from an account's day card). */
  defaultAccountId?: string;
}) {
  const { book, bookId } = useBook();
  const holdings = useHoldings();
  const { show } = useToast();
  const isEdit = Boolean(initial?.id);

  const [typeChoice, setTypeChoice] = useState<FormType | "">(
    initial ? toFormType(initial.type) : "",
  );
  const rememberedType = useRememberedTxType();
  const type: FormType = typeChoice
    ? typeChoice
    : isFormTxType(rememberedType)
      ? rememberedType
      : "expense";
  const [amount, setAmount] = useState<number | null>(
    initial && Number.isFinite(initial.amount)
      ? Math.max(0, initial.amount - (initial.type === "expense" || initial.type === "hold" ? initial.fee_amount ?? 0 : 0))
      : null,
  );
  const [reimbursable, setReimbursable] = useState<number | null>(
    initial?.reimbursable_amount != null &&
      Number.isFinite(initial.reimbursable_amount) &&
      initial.reimbursable_amount > 0
      ? initial.reimbursable_amount
      : null,
  );
  const [date, setDate] = useState(
    initial?.date ?? defaultDate ?? todayLocal(),
  );
  const [note, setNote] = useState(initial?.note ?? "");
  const [accountId, setAccountId] = useState(
    initial?.account_id ?? defaultAccountId ?? "",
  );
  const [holdingId, setHoldingId] = useState(initial?.holding_id ?? "");
  const [holdingTouched, setHoldingTouched] = useState(Boolean(initial));
  const [categoryId, setCategoryId] = useState(initial?.category_id ?? "");
  /** Category picked per type, so switching 支出／收入 and back loses nothing. */
  const [categoryStash, setCategoryStash] = useState<
    Partial<Record<FormType, string>>
  >({});
  /** The category came from a note chip, so another chip may replace it. */
  const [categoryHinted, setCategoryHinted] = useState(false);
  const [treat, setTreat] = useState(initial?.tag === TREAT_TAG);
  const [borrowedEnabled, setBorrowedEnabled] = useState(
    Boolean(initial?.borrowed_from),
  );
  const [borrowedFrom, setBorrowedFrom] = useState(
    initial?.borrowed_from ?? "",
  );
  const [borrowedAmount, setBorrowedAmount] = useState<number | null>(
    initial?.borrowed_amount != null &&
      Number.isFinite(initial.borrowed_amount) &&
      initial.borrowed_amount !== initial.amount
      ? initial.borrowed_amount
      : null,
  );
  const [borrowedSettled, setBorrowedSettled] = useState(
    Boolean(initial?.borrowed_settled),
  );
  const [splits, setSplits] = useState<SplitShare[] | null>(
    parseSplits(initial?.splits),
  );
  const [discountAmount, setDiscountAmount] = useState<number | null>(
    normalizeDiscountAmount(initial?.discount_amount),
  );
  const [discountSource, setDiscountSource] = useState(
    initial?.discount_source ?? "",
  );
  const [feeAmount, setFeeAmount] = useState<number | null>(
    initial?.fee_amount != null && initial.fee_amount > 0
      ? initial.fee_amount
      : null,
  );
  const [formResetKey, setFormResetKey] = useState(0);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [clearReceipt, setClearReceipt] = useState(false);
  const [keypadTarget, setKeypadTarget] = useState<KeypadTarget | null>(null);
  /** Frozen at load: open when the seeded record already used an advanced field. */
  const [moreChoice, setMoreChoice] = useState<boolean>(() =>
    recordHasAdvancedValue(initial),
  );
  /** Closed panel stays mounted, so half-typed rows and the photo survive. */
  const [moreMounted, setMoreMounted] = useState(false);
  const [reimbExpanded, setReimbExpanded] = useState(false);
  /** Fixed until saved: a repeated submit writes the same row, never a copy. */
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [seededFrom, setSeededFrom] = useState(initial);

  if (seededFrom !== initial) {
    setSeededFrom(initial);
    setFormResetKey((k) => k + 1);
    setMoreChoice(recordHasAdvancedValue(initial));
    setCategoryStash({});
    setCategoryHinted(false);
    setReimbExpanded(false);
    if (initial) {
      setTypeChoice(toFormType(initial.type));
      setAmount(
        Number.isFinite(initial.amount)
          ? Math.max(0, initial.amount - (initial.type === "expense" || initial.type === "hold" ? initial.fee_amount ?? 0 : 0))
          : null,
      );
      setReimbursable(
        initial.reimbursable_amount != null &&
          Number.isFinite(initial.reimbursable_amount) &&
          initial.reimbursable_amount > 0
          ? initial.reimbursable_amount
          : null,
      );
      setDate(initial.date);
      setNote(initial.note);
      setAccountId(initial.account_id);
      setCategoryId(initial.category_id ?? "");
      setHoldingId(initial.holding_id ?? "");
      setHoldingTouched(true);
      setTreat(initial.tag === TREAT_TAG);
      setBorrowedEnabled(Boolean(initial.borrowed_from));
      setBorrowedFrom(initial.borrowed_from ?? "");
      setBorrowedAmount(
        initial.borrowed_amount != null &&
          Number.isFinite(initial.borrowed_amount) &&
          initial.borrowed_amount !== initial.amount
          ? initial.borrowed_amount
          : null,
      );
      setBorrowedSettled(Boolean(initial.borrowed_settled));
      setSplits(parseSplits(initial.splits));
      setDiscountAmount(normalizeDiscountAmount(initial.discount_amount));
      setDiscountSource(initial.discount_source ?? "");
      setFeeAmount(initial.fee_amount != null && initial.fee_amount > 0 ? initial.fee_amount : null);
      setReceiptFile(null);
      setClearReceipt(false);
    } else {
      setSplits(null);
      setDiscountAmount(null);
      setDiscountSource("");
      setFeeAmount(null);
      setBorrowedEnabled(false);
      setBorrowedFrom("");
      setBorrowedAmount(null);
      setBorrowedSettled(false);
      setHoldingId("");
      setHoldingTouched(false);
      setReceiptPreview(null);
      setReceiptFile(null);
      setClearReceipt(false);
    }
  }

  const filteredCategories = useMemo(() => {
    if (type === "hold") {
      return categories.filter((category) => category.kind === "expense");
    }
    return categories.filter((category) => category.kind === type);
  }, [categories, type]);

  const borrowedPending =
    type === "expense" && borrowedEnabled && !borrowedSettled;
  const rememberedAccount = useRememberedAccount(bookId);
  const rememberedHolding = useRememberedHolding(bookId);
  const nonCreditAccounts = accounts.filter(
    (account) => account.type !== "credit",
  );
  const effectiveAccountId = preferredStoredId(
    accountId,
    defaultAccountId || rememberedAccount,
    (borrowedPending && !accountId && nonCreditAccounts.length > 0
      ? nonCreditAccounts
      : accounts
    ).map((account) => account.id),
  );
  const selectedAccount =
    accounts.find((account) => account.id === effectiveAccountId) ?? null;
  const bankMove =
    (type === "expense" || type === "income") && selectedAccount?.type === "bank";
  const cashMove =
    (type === "expense" || type === "income") && selectedAccount?.type === "cash";
  const creditMove =
    (type === "expense" || type === "income") && selectedAccount?.type === "credit";
  const spendableHoldings = holdings.filter((holding) =>
    isSpendableBankHolding(holding.kind),
  );
  const spendableHoldingIds = spendableHoldings.map((holding) => holding.id);
  const effectiveHoldingId = !bankMove
    ? ""
    : holdingTouched
      ? holdingId && (isEdit || spendableHoldingIds.includes(holdingId))
        ? holdingId
        : ""
      : preferredStoredId("", rememberedHolding, spendableHoldingIds);
  const rememberedCategory = useRememberedCategory(type);
  const effectiveCategoryId =
    type === "hold"
      ? categoryId || null
      : preferredCategoryId(
          categoryId,
          rememberedCategory,
          filteredCategories.map((category) => category.id),
        );

  useEffect(() => {
    if (!initial?.id || !initial.receipt_path || clearReceipt || receiptFile) {
      return;
    }
    let cancelled = false;
    void getReceipt(initial.id).then((row) => {
      if (!cancelled) setReceiptPreview(row?.data_url ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [initial?.id, initial?.receipt_path, clearReceipt, receiptFile]);

  const noteIndex = useNoteIndex(bookId);

  // Every record starts with its amount: open the keypad with the new sheet.
  // Deferred so the sheet's own focus trap registers first.
  useEffect(() => {
    if (isEdit) return;
    const timer = window.setTimeout(() => setKeypadTarget("amount"), 0);
    return () => window.clearTimeout(timer);
  }, [isEdit]);

  const dirty =
    !isEdit &&
    (amount !== null || note.trim().length > 0 || receiptFile !== null);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const totalAmount = totalWithFee(
    amount,
    type === "expense" || type === "hold" ? feeAmount : null,
  );

  const estimatedSelfPay =
    type === "expense" &&
    totalAmount != null &&
    reimbursable != null &&
    reimbursable > 0
      ? Math.max(0, totalAmount - reimbursable)
      : null;

  const recurringRules = useRecurringRules();
  const today = todayLocal();
  const tomorrowRecurring = useMemo(() => {
    if (isEdit || type === "hold") return [];
    return recurringRules
      .filter((r) => r.kind === type)
      .map((rule) => {
        const next = nextUpcomingCharge({
          startMonth: rule.start_month,
          endMonth: rule.end_month,
          dayOfMonth: rule.day_of_month,
          lastPosted: rule.last_posted,
          today,
        });
        if (!next || next.daysUntil !== 1) return null;
        return { rule, next };
      })
      .filter((r): r is NonNullable<typeof r> => r != null);
  }, [recurringRules, type, today, isEdit]);

  /** Re-tapping the current type changes nothing; each type keeps its own category. */
  function switchType(next: FormType) {
    if (next === type) return;
    setCategoryStash((prev) => ({ ...prev, [type]: categoryId }));
    setCategoryId(categoryStash[next] ?? "");
    setTypeChoice(next);
  }

  async function handleSave(keepOpen = false) {
    setError(null);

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
      reimbursable > (totalAmount ?? 0)
    ) {
      setMoreChoice(true);
      setError("待報銷金額不可大於實付");
      return;
    }
    if (
      type === "expense" &&
      borrowedEnabled &&
      borrowedAmount != null &&
      amount != null &&
      borrowedAmount > (totalAmount ?? 0)
    ) {
      setMoreChoice(true);
      setError("代墊金額不可大於實付金額");
      return;
    }
    if (
      type === "expense" &&
      splits &&
      amount != null &&
      splitsOverAmount(totalAmount ?? 0, splits)
    ) {
      setMoreChoice(true);
      setError("別人的份額加起來超過這筆金額");
      return;
    }
    if (
      type === "expense" &&
      amount != null &&
      deductionsOverAmount(totalAmount ?? 0, reimbursable, splits)
    ) {
      setMoreChoice(true);
      setError("待報銷加上分帳金額不可大於實付金額");
      return;
    }
    if (
      borrowedPending &&
      selectedAccount?.type === "credit" &&
      nonCreditAccounts.length > 0
    ) {
      setMoreChoice(true);
      setError("別人先幫我付的還沒還，請改選現金或銀行帳戶（勿選信用卡，以免計入待繳卡費）");
      return;
    }
    if (isEdit && initial) {
      // ok
    } else if (!bookId) {
      setError("請先選擇帳本");
      return;
    }

    setSaving(true);
    try {
      const id = isEdit && initial ? initial.id : draftId;
      let receipt_path = initial?.receipt_path ?? null;
      let photo: ReceiptChange = null;
      if (clearReceipt) {
        receipt_path = null;
        photo = "remove";
      } else if (receiptFile) {
        photo = await compressReceiptFile(receiptFile).catch(() => {
          throw new Error("這張收據照片無法讀取，請換一張或移除後再儲存");
        });
        receipt_path = localReceiptPath(id);
      }

      const payload = {
        type,
        amount: totalAmount ?? 0,
        date,
        note: note.trim(),
        account_id: effectiveAccountId,
        category_id: effectiveCategoryId ? String(effectiveCategoryId) : null,
        transfer_account_id: null,
        hold_status: type === "hold" ? ("held" as const) : null,
        reimbursable_amount:
          type === "expense" && reimbursable != null && reimbursable > 0
            ? reimbursable
            : null,
        reimbursement_status:
          type === "expense" && reimbursable != null && reimbursable > 0
            ? (initial?.reimbursement_status === "received"
                ? ("received" as const)
                : ("pending" as const))
            : null,
        holding_id:
          bankMove && !borrowedPending && effectiveHoldingId
            ? effectiveHoldingId
            : null,
        tag: type === "expense" && treat ? TREAT_TAG : null,
        borrowed_from:
          type === "expense" && borrowedEnabled
            ? borrowedFrom.trim() || "他人"
            : null,
        borrowed_amount:
          type === "expense" && borrowedEnabled
            ? borrowedAmount != null && borrowedAmount > 0
              ? borrowedAmount
              : totalAmount ?? 0
            : null,
        borrowed_settled:
          type === "expense" && borrowedEnabled
            ? Boolean(borrowedSettled)
            : null,
        receipt_path,
        splits: type === "expense" ? splits : null,
        discount_amount:
          type === "expense" ? normalizeDiscountAmount(discountAmount) : null,
        discount_source:
          type === "expense" && normalizeDiscountAmount(discountAmount) != null
            ? normalizeDiscountSource(discountSource)
            : null,
        fee_amount:
          (type === "expense" || type === "hold") && feeAmount != null && feeAmount > 0
            ? feeAmount
            : null,
      };

      if (isEdit && initial) {
        await saveWithReceipt(id, photo, () => updateTransaction(initial.id, payload));
      } else {
        await saveWithReceipt(id, photo, () => createTransaction(bookId!, { ...payload, id }));
        setAmount(null);
        setReimbursable(null);
        setNote("");
        setTreat(false);
        setBorrowedEnabled(false);
        setBorrowedFrom("");
        setBorrowedAmount(null);
        setBorrowedSettled(false);
        setSplits(null);
        setDiscountAmount(null);
        setDiscountSource("");
        setFeeAmount(null);
        setFormResetKey((k) => k + 1);
        setDraftId(crypto.randomUUID());
        setMoreChoice(false);
        setMoreMounted(false);
        setReimbExpanded(false);
        setReceiptFile(null);
        setReceiptPreview(null);
        setClearReceipt(false);
        if (!holdingTouched || holdingId !== "") {
          setHoldingTouched(false);
          setHoldingId("");
        }
      }
      if ((type === "expense" || type === "income") && effectiveCategoryId) {
        rememberCategory(type, String(effectiveCategoryId));
      }
      rememberTxType(type);
      if (bookId && effectiveAccountId) rememberAccount(bookId, effectiveAccountId);
      if (bookId && bankMove && !borrowedPending && effectiveHoldingId) {
        rememberHolding(bookId, effectiveHoldingId);
      }
      void runSync();

      if (keepOpen) {
        show("已記一筆，請繼續記下一筆", { variant: "success" });
        setKeypadTarget("amount");
      } else {
        onSaved?.({ date });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setSaving(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void handleSave(false);
  }

  const amountLabel =
    amount === null
      ? "點擊輸入金額"
      : formatMoney(amount, book?.currency);

  const hasReimbursable = reimbursable != null && reimbursable > 0;
  const reimbOpen = reimbExpanded || hasReimbursable;
  // Panel state is frozen at load (see recordHasAdvancedValue); clearing a
  // field inside the panel must never snap it shut.
  const moreOpen = moreChoice;
  const moreItems =
    type === "expense"
      ? "折抵、手續費、待報銷、請客、別人先幫我付、分帳、收據"
      : type === "hold"
        ? "手續費、收據"
        : "收據";

  return (
    <>
      <form
        onSubmit={onSubmit}
        // Focused fields scroll clear of the save bar pinned at the bottom.
        className={
          bare
            ? "space-y-3 [&_input]:scroll-mb-28 [&_select]:scroll-mb-28"
            : "space-y-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4"
        }
      >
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
              aria-pressed={type === value}
              onClick={() => switchType(value)}
              className={[
                "min-h-11 rounded-xl px-2 py-2 text-sm transition active:scale-95",
                type === value
                  ? value === "expense"
                    ? "bg-[#FEF2F2] text-[#DC2626] border-2 border-[#FCA5A5] font-bold shadow-2xs"
                    : value === "income"
                      ? "bg-[#F0FDF4] text-[#15803D] border-2 border-[#86EFAC] font-bold shadow-2xs"
                      : "bg-[#F0F7FF] text-[#2563EB] border-2 border-[#93C5FD] font-bold shadow-2xs"
                  : "bg-white/80 text-[#556377] border border-[#E2E8F0] font-medium hover:text-[#1E293B]",
              ].join(" ")}
            >
              {label}
            </button>
          ))}
        </div>

        {tomorrowRecurring.length > 0 ? (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/80 p-2.5 text-xs text-amber-900">
            <span className="shrink-0 text-sm" aria-hidden>
              ⏰
            </span>
            <p className="min-w-0 flex-1 leading-relaxed">
              明天會自動記：
              {tomorrowRecurring
                .map(
                  (t) =>
                    `「${t.rule.name}」${formatMoney(t.rule.amount, book?.currency)}`,
                )
                .join("、")}
              ，不用手動再記。
            </p>
          </div>
        ) : null}

        {type === "hold" ? (
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            押金、預繳等之後會退回的錢，不計入支出。
          </p>
        ) : null}

        <div className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">金額</span>
          <button
            type="button"
            onClick={() => setKeypadTarget("amount")}
            className={[
              "flex min-h-14 w-full items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-left outline-none focus:border-[var(--accent)]",
              amount === null ? "text-[var(--muted)]" : "text-[var(--ink)]",
            ].join(" ")}
          >
            <span className="text-2xl font-semibold tabular-nums">
              {amountLabel}
            </span>
            <span className="text-xs text-[var(--muted)]">計算機</span>
          </button>
        </div>

        {type !== "hold" ? (
          <div className="block">
            <span className="mb-1.5 block text-xs text-[var(--muted)]">分類</span>
            {filteredCategories.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-4 text-center text-xs text-[var(--muted)]">
                還沒有分類。
                <Link
                  href="/categories"
                  className="ml-1 text-[var(--accent)] underline-offset-2 hover:underline"
                >
                  去新增分類
                </Link>
              </p>
            ) : (
              <CategoryPickerGrid
                categories={filteredCategories}
                value={String(effectiveCategoryId)}
                onChange={(id) => {
                  setCategoryId(id);
                  setCategoryHinted(false);
                }}
              />
            )}
          </div>
        ) : null}

        <NoteSuggest
          label={type === "hold" ? "扣住項目" : "備註"}
          value={note}
          onChange={setNote}
          index={noteIndex}
          type={type}
          // Until a category is picked, offer recent notes from every category:
          // one tap then fills both the note and its usual category.
          categoryId={
            type === "hold" || categoryHinted ? null : categoryId || null
          }
          onPick={(entry) => {
            // Prefill the category only when the user has not picked one and
            // this note nearly always goes with a single category.
            if (type === "hold" || (categoryId && !categoryHinted)) return;
            const hinted = dominantCategoryForNote(entry, type);
            if (hinted && filteredCategories.some((c) => c.id === hinted)) {
              setCategoryId(hinted);
              setCategoryHinted(true);
            }
          }}
          placeholder={
            type === "hold" ? "例：宿舍押金、電費預繳" : "例：便當、家樂福"
          }
        />

        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">日期</span>
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">帳戶</span>
            {accounts.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--line)] px-3 py-3 text-center text-xs text-[var(--muted)]">
                還沒有帳戶。
                <Link
                  href="/accounts"
                  className="ml-1 text-[var(--accent)] underline-offset-2 hover:underline"
                >
                  去新增帳戶
                </Link>
              </p>
            ) : (
              <select
                value={effectiveAccountId}
                onChange={(event) => setAccountId(event.target.value)}
                className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            )}
          </label>
        </div>

        {bankMove && !borrowedPending ? (
          <BankHoldingField
            holdings={holdings}
            value={effectiveHoldingId}
            onChange={(nextId) => {
              setHoldingTouched(true);
              setHoldingId(nextId);
            }}
            currency={book?.currency}
            purpose={type === "income" ? "income" : "expense"}
          />
        ) : null}

        {borrowedPending ? (
          <p className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] leading-relaxed text-[#92400E]">
            別人先付的，還他之前不會扣你的存款或卡費。
          </p>
        ) : null}

        {cashMove && !borrowedPending ? (
          <p className="text-[11px] leading-relaxed text-[var(--muted)]">
            現金餘額請自行到存款頁調整。
          </p>
        ) : null}

        {creditMove && !borrowedPending ? (
          <p className="rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 py-2 text-[11px] leading-relaxed text-[#1E40AF]">
            {type === "expense"
              ? "計入本月花費與待繳卡費，繳卡費時才扣銀行。"
              : "會減少待繳卡費，不加進銀行活存。"}
          </p>
        ) : null}

        <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => {
              setMoreMounted(true);
              setMoreChoice(!moreOpen);
            }}
            className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm text-[var(--ink)]"
          >
            <span className="min-w-0 flex-1">
              <span className="block">更多選項</span>
              <span className="block text-[11px] leading-snug text-[var(--muted)]">
                {moreItems}
              </span>
            </span>
            <svg
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={[
                "h-4 w-4 shrink-0 text-[var(--muted)] transition-transform",
                moreOpen ? "rotate-180" : "",
              ].join(" ")}
              aria-hidden
            >
              <path d="M5 8l5 5 5-5" />
            </svg>
          </button>

          {moreOpen || moreMounted ? (
            <div
              className={[
                "space-y-2 border-t border-[var(--line)] p-2.5",
                moreOpen ? "" : "hidden",
              ].join(" ")}
            >
              {type === "expense" ? (
                <DiscountField
                  key={`discount-${initial?.id ?? "new"}-${formResetKey}`}
                  paidAmount={totalAmount}
                  discountAmount={discountAmount}
                  onDiscountAmountChange={setDiscountAmount}
                  discountSource={discountSource}
                  onDiscountSourceChange={setDiscountSource}
                  onOpenKeypad={() => setKeypadTarget("discount")}
                  currency={book?.currency}
                />
              ) : null}

              {type === "expense" || type === "hold" ? (
                <FeeField
                  key={`fee-${initial?.id ?? "new"}-${formResetKey}`}
                  amount={amount}
                  feeAmount={feeAmount}
                  onFeeAmountChange={setFeeAmount}
                  onOpenKeypad={() => setKeypadTarget("fee")}
                  currency={book?.currency}
                />
              ) : null}

              {type === "expense" ? (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3">
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={reimbOpen}
                      onChange={(event) => {
                        const next = event.target.checked;
                        setReimbExpanded(next);
                        if (!next) setReimbursable(null);
                      }}
                      className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-[var(--ink)]">
                        待報銷
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--muted)]">
                        公司補助或退稅，入帳後按「已收到」。
                      </span>
                    </span>
                  </label>
                  {reimbOpen ? (
                    <div className="mt-3 space-y-2 border-t border-[var(--line)] pt-3">
                      <button
                        type="button"
                        onClick={() => setKeypadTarget("reimbursable")}
                        className="flex min-h-11 w-full items-center justify-between rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-left"
                      >
                        <span
                          className={[
                            "text-sm font-semibold tabular-nums",
                            hasReimbursable
                              ? "text-[var(--ink)]"
                              : "text-[var(--muted)]",
                          ].join(" ")}
                        >
                          {hasReimbursable
                            ? formatMoney(reimbursable, book?.currency)
                            : "輸入待報銷金額"}
                        </span>
                        <span className="text-xs text-[var(--muted)]">計算機</span>
                      </button>
                      {estimatedSelfPay != null && totalAmount != null ? (
                        <p className="text-[11px] leading-relaxed tabular-nums text-[var(--muted)]">
                          實付 {formatMoney(totalAmount, book?.currency)}｜待報銷{" "}
                          {formatMoney(reimbursable ?? 0, book?.currency)}｜預估自付{" "}
                          {formatMoney(estimatedSelfPay, book?.currency)}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {type === "expense" ? (
                <>
                  <TreatTagField checked={treat} onChange={setTreat} />
                  <BorrowedField
                    key={`borrowed-${initial?.id ?? "new"}-${formResetKey}`}
                    amount={totalAmount}
                    currency={book?.currency}
                    enabled={borrowedEnabled}
                    onEnabledChange={setBorrowedEnabled}
                    borrowedFrom={borrowedFrom}
                    onBorrowedFromChange={setBorrowedFrom}
                    borrowedAmount={borrowedAmount}
                    onBorrowedAmountChange={setBorrowedAmount}
                    borrowedSettled={borrowedSettled}
                    onBorrowedSettledChange={setBorrowedSettled}
                    isEdit={isEdit}
                  />
                  <SplitField
                    key={`split-${initial?.id ?? "new"}-${formResetKey}`}
                    amount={totalAmount}
                    currency={book?.currency}
                    value={splits}
                    onChange={setSplits}
                  />
                </>
              ) : null}

              <ReceiptField
                transactionId={initial?.id ?? null}
                previewUrl={clearReceipt ? null : receiptPreview}
                onPick={(file) => {
                  setReceiptFile(file);
                  setClearReceipt(false);
                }}
                onClear={() => {
                  setReceiptFile(null);
                  setReceiptPreview(null);
                  setClearReceipt(true);
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="sticky bottom-[calc(-1*max(1rem,env(safe-area-inset-bottom)))] z-10 -mx-4 space-y-2 border-t border-[var(--line)] bg-[var(--surface)] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-bottom-4 md:pb-3">
          {error ? (
            <p role="alert" className="text-sm text-rose-600">
              {error}
            </p>
          ) : null}

          {!isEdit ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={
                  saving ||
                  accounts.length === 0 ||
                  (type !== "hold" && filteredCategories.length === 0)
                }
                onClick={() => void handleSave(true)}
                className="flex min-h-12 flex-1 items-center justify-center rounded-xl border border-[var(--line)] bg-white/80 px-3 py-2.5 text-sm font-medium text-[#475569] transition hover:text-[#1E293B] active:scale-[0.99] disabled:opacity-50"
              >
                {saving ? "儲存中…" : "儲存並再記一筆"}
              </button>
              <button
                type="submit"
                disabled={
                  saving ||
                  accounts.length === 0 ||
                  (type !== "hold" && filteredCategories.length === 0)
                }
                className="flex min-h-12 flex-1 items-center justify-center rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
              >
                {saving ? "儲存中…" : "儲存"}
              </button>
            </div>
          ) : (
            <button
              type="submit"
              disabled={saving || accounts.length === 0}
              className="min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
            >
              {saving ? "儲存中…" : "儲存"}
            </button>
          )}
        </div>
      </form>

      <AmountKeypad
        open={keypadTarget !== null}
        title={
          keypadTarget === "reimbursable"
            ? "待報銷金額"
            : keypadTarget === "discount"
              ? "折抵金額"
              : keypadTarget === "fee"
                ? "手續費金額"
                : "輸入金額"
        }
        initialExpression={
          keypadTarget === "reimbursable"
            ? reimbursable !== null
              ? formatCalcNumber(reimbursable)
              : ""
            : keypadTarget === "discount"
              ? discountAmount !== null
                ? formatCalcNumber(discountAmount)
                : ""
              : keypadTarget === "fee"
                ? feeAmount !== null
                  ? formatCalcNumber(feeAmount)
                  : ""
                : amount !== null
                ? formatCalcNumber(amount)
                : ""
        }
        onClose={() => setKeypadTarget(null)}
        onConfirm={(value) => {
          if (keypadTarget === "reimbursable") {
            setReimbursable(value > 0 ? value : null);
          } else if (keypadTarget === "discount") {
            setDiscountAmount(value > 0 ? value : null);
          } else if (keypadTarget === "fee") {
            setFeeAmount(value > 0 ? value : null);
          } else {
            setAmount(value);
          }
          setKeypadTarget(null);
        }}
      />
    </>
  );
}
