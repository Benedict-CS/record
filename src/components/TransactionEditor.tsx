"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AmountKeypad } from "@/components/AmountKeypad";
import { BankHoldingField } from "@/components/BankHoldingField";
import { useBodyScrollLock, useFocusTrap } from "@/components/BottomSheet";
import { useBook } from "@/components/BookProvider";
import { CategoryPickerGrid } from "@/components/CategoryPickerGrid";
import { DiscountField } from "@/components/DiscountField";
import { FeeField } from "@/components/FeeField";
import { NoteSuggest } from "@/components/NoteSuggest";
import { ReceiptField } from "@/components/ReceiptField";
import { SplitField } from "@/components/SplitField";
import { TreatTagField } from "@/components/TreatTagField";
import { BorrowedField } from "@/components/BorrowedField";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/ToastProvider";
import { formatCalcNumber } from "@/lib/calculator";
import { db } from "@/lib/db/schema";
import { getReceipt, saveWithReceipt, type ReceiptChange } from "@/lib/db/receipts";
import {
  normalizeDiscountAmount,
  normalizeDiscountSource,
} from "@/lib/discount";
import {
  duplicateTransaction,
  markReimbursementReceived,
  releaseHold,
  restoreDeletedPair,
  softDeleteTransaction,
  undoReimbursementReceived,
  updateTransaction,
} from "@/lib/db/crud";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import { totalWithFee } from "@/lib/fee";
import { isSpendableBankHolding } from "@/lib/holding-spend";
import { rememberAccount, rememberHolding, rememberTxType } from "@/lib/last-account";
import { preferredCategoryId, rememberCategory } from "@/lib/last-category";
import { compressReceiptFile, localReceiptPath } from "@/lib/receipt";
import { recordHasAdvancedValue } from "@/lib/advanced-fields";
import {
  canCopyEntry,
  findReimbursementHolding,
  HOLD_REFUND_NOTE_PREFIX,
} from "@/lib/reimbursement";
import { deductionsOverAmount, parseSplits, splitsOverAmount } from "@/lib/split";
import { TREAT_TAG } from "@/lib/transaction-tag";
import { useDiscardGuard } from "@/lib/hooks/useDiscardGuard";
import { useHoldings } from "@/lib/hooks/useLedgerData";
import { useNoteIndex } from "@/lib/hooks/useNoteIndex";
import { runSync } from "@/lib/sync/engine";
import type { Account, Category, SplitShare, Transaction, TransactionType } from "@/lib/types";

type FormType = "income" | "expense" | "hold";
type KeypadTarget = "amount" | "reimbursable" | "discount" | "fee";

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
    Number.isFinite(transaction.amount)
      ? Math.max(0, transaction.amount - (transaction.type === "expense" || transaction.type === "hold" ? transaction.fee_amount ?? 0 : 0))
      : null,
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
  /** Category picked per type, so switching 支出／收入 and back loses nothing. */
  const [categoryStash, setCategoryStash] = useState<
    Partial<Record<FormType, string>>
  >({});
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
  const [discountAmount, setDiscountAmount] = useState<number | null>(
    normalizeDiscountAmount(transaction.discount_amount),
  );
  const [discountSource, setDiscountSource] = useState(
    transaction.discount_source ?? "",
  );
  const [feeAmount, setFeeAmount] = useState<number | null>(
    transaction.fee_amount != null && transaction.fee_amount > 0
      ? transaction.fee_amount
      : null,
  );
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [clearReceipt, setClearReceipt] = useState(false);
  const [linkedHoldRefundTxId, setLinkedHoldRefundTxId] = useState<string | null>(
    null,
  );
  const [deletedAccountMap, setDeletedAccountMap] = useState<
    Record<string, Account>
  >({});
  const [deletedCategoryLookup, setDeletedCategoryLookup] = useState<{
    id: string;
    category: Category | null;
  } | null>(null);
  const [keypadTarget, setKeypadTarget] = useState<KeypadTarget | null>(null);
  /** Frozen at load: open when the record already used an advanced field. */
  const [moreChoice, setMoreChoice] = useState<boolean>(() =>
    recordHasAdvancedValue(transaction),
  );
  /** Closed panel stays mounted, so half-typed rows and the photo survive. */
  const [moreMounted, setMoreMounted] = useState(false);
  const [reimbExpanded, setReimbExpanded] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const investDialogRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [marking, setMarking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [seededFrom, setSeededFrom] = useState(transaction);
  const isTransfer = transaction.type === "transfer";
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

  if (seededFrom !== transaction) {
    setSeededFrom(transaction);
    setType(toFormType(transaction.type));
    setAmount(
      Number.isFinite(transaction.amount)
        ? Math.max(0, transaction.amount - (transaction.type === "expense" || transaction.type === "hold" ? transaction.fee_amount ?? 0 : 0))
        : null,
    );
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
    setDiscountAmount(normalizeDiscountAmount(transaction.discount_amount));
    setDiscountSource(transaction.discount_source ?? "");
    setFeeAmount(transaction.fee_amount != null && transaction.fee_amount > 0 ? transaction.fee_amount : null);
    setReceiptPreview(null);
    setReceiptFile(null);
    setClearReceipt(false);
    setMoreChoice(recordHasAdvancedValue(transaction));
    setMoreMounted(false);
    setCategoryStash({});
    setReimbExpanded(false);
    setError(null);
  }

  // Unsaved edits: compare what would be saved with what the sheet opened with.
  const snapshot = JSON.stringify([
    type, amount, reimbursable, date, note, accountId, holdingId, categoryId,
    treat, borrowedEnabled, borrowedFrom, borrowedAmount, borrowedSettled,
    splits, discountAmount, discountSource, feeAmount, clearReceipt,
  ]);
  const [baseline, setBaseline] = useState({ transaction, snapshot });
  if (baseline.transaction !== transaction && seededFrom === transaction) {
    setBaseline({ transaction, snapshot });
  }
  const dirty = snapshot !== baseline.snapshot || receiptFile !== null;
  const { onDirtyChange, requestClose } = useDiscardGuard(onClose);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  /** The quick actions work on the stored record and close the sheet. */
  function blockedByEdits(): boolean {
    if (!dirty) return false;
    setError("有修改還沒儲存，請先按「儲存」再操作");
    return true;
  }

  useBodyScrollLock(true);
  useFocusTrap(
    transaction.type === "invest" ? investDialogRef : formRef,
    true,
    () => void requestClose(),
  );

  const filteredCategories = useMemo(
    () => categories.filter((category) => category.kind === type),
    [categories, type],
  );

  const effectiveAccountId = accountId || accounts[0]?.id || "";
  const isPreservedDeletedAccount =
    Boolean(effectiveAccountId) &&
    !accounts.some((account) => account.id === effectiveAccountId);
  const missingTransferTargetId =
    isTransfer &&
    transaction.transfer_account_id &&
    !accounts.some((account) => account.id === transaction.transfer_account_id)
      ? transaction.transfer_account_id
      : null;

  useEffect(() => {
    const idsToFetch = [
      isPreservedDeletedAccount ? effectiveAccountId : null,
      missingTransferTargetId,
    ].filter((id): id is string => Boolean(id));
    if (idsToFetch.length === 0) return;
    let cancelled = false;
    void Promise.all(idsToFetch.map((id) => db.accounts.get(id))).then(
      (rows) => {
        if (cancelled) return;
        const next: Record<string, Account> = {};
        for (const row of rows) {
          if (row) next[row.id] = row;
        }
        if (Object.keys(next).length > 0) {
          setDeletedAccountMap((prev) => ({ ...prev, ...next }));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isPreservedDeletedAccount, effectiveAccountId, missingTransferTargetId]);

  const selectedAccount =
    accounts.find((account) => account.id === effectiveAccountId) ??
    (effectiveAccountId ? deletedAccountMap[effectiveAccountId] ?? null : null);
  const transferTargetAccount =
    isTransfer && transaction.transfer_account_id
      ? (accounts.find(
          (account) => account.id === transaction.transfer_account_id,
        ) ??
        deletedAccountMap[transaction.transfer_account_id] ??
        null)
      : null;
  const spendableHoldings = holdings.filter((holding) =>
    isSpendableBankHolding(holding.kind),
  );
  const borrowedPending =
    !isTransfer && type === "expense" && borrowedEnabled && !borrowedSettled;
  const bankMove =
    (isTransfer || type === "expense" || type === "income") &&
    selectedAccount?.type === "bank";
  const cashMove =
    !isTransfer &&
    (type === "expense" || type === "income") &&
    selectedAccount?.type === "cash";
  const availableCategoryIds = filteredCategories.map((row) => row.id);
  const isPreservedDeletedCategory =
    type !== "hold" &&
    Boolean(categoryId) &&
    !availableCategoryIds.includes(categoryId);
  const isLinkedHoldRefund =
    transaction.type === "income" && linkedHoldRefundTxId === transaction.id;
  const deletedCategory =
    isPreservedDeletedCategory && deletedCategoryLookup?.id === categoryId
      ? deletedCategoryLookup.category
      : null;
  const effectiveCategoryId =
    type === "hold"
      ? categoryId && availableCategoryIds.includes(categoryId)
        ? categoryId
        : null
      : isPreservedDeletedCategory
        ? categoryId
        : isLinkedHoldRefund && !categoryId
          ? ""
          : preferredCategoryId(categoryId, "", availableCategoryIds);

  useEffect(() => {
    if (transaction.type !== "income") return;
    let cancelled = false;
    // Type index: scan only 扣住 rows, not every row in the book.
    void db.transactions
      .where("type")
      .equals("hold")
      .filter(
        (tx) =>
          tx.book_id === transaction.book_id &&
          !tx.deleted_at &&
          tx.release_transaction_id === transaction.id,
      )
      .first()
      .then((linked) => {
        if (!cancelled) {
          setLinkedHoldRefundTxId(linked ? transaction.id : null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [transaction.id, transaction.type, transaction.book_id]);

  useEffect(() => {
    if (!isPreservedDeletedCategory || !categoryId) return;
    let cancelled = false;
    void db.categories.get(categoryId).then((row) => {
      if (!cancelled) {
        setDeletedCategoryLookup({ id: categoryId, category: row ?? null });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isPreservedDeletedCategory, categoryId]);

  useEffect(() => {
    if (!transaction.receipt_path || clearReceipt || receiptFile) {
      return;
    }
    let cancelled = false;
    void getReceipt(transaction.id).then((row) => {
      if (!cancelled) setReceiptPreview(row?.data_url ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [transaction.id, transaction.receipt_path, clearReceipt, receiptFile]);

  const noteIndex = useNoteIndex(book?.id);
  /** The exact savings holding that receives reimbursements (null = none yet). */
  const reimbHolding = useMemo(
    () => findReimbursementHolding(holdings, transaction.book_id),
    [holdings, transaction.book_id],
  );
  const reimbDestName = reimbHolding?.name ?? "";
  /** Where an already-received reimbursement was deposited (undo deducts from it). */
  const linkedReimbName =
    (transaction.reimbursement_holding_id
      ? holdings.find((h) => h.id === transaction.reimbursement_holding_id)?.name
      : null) ||
    reimbDestName ||
    "入帳存款";

  const totalAmount = totalWithFee(
    amount,
    !isTransfer && (type === "expense" || type === "hold") ? feeAmount : null,
  );

  const estimatedSelfPay =
    type === "expense" &&
    totalAmount != null &&
    reimbursable != null &&
    reimbursable > 0
      ? Math.max(0, totalAmount - reimbursable)
      : null;

  /** Re-tapping the current type changes nothing; each type keeps its own category. */
  function switchType(next: FormType) {
    if (next === type) return;
    setCategoryStash((prev) => ({ ...prev, [type]: categoryId }));
    setCategoryId(categoryStash[next] ?? "");
    setType(next);
  }

  async function onRelease() {
    if (blockedByEdits()) return;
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
    if (!reimbHolding || blockedByEdits()) return;
    const reimbAmount = formatMoney(transaction.reimbursable_amount ?? 0, book?.currency);
    const ok = await confirm({
      title: isReimbursed ? "補入已收報銷款？" : "報銷款已收到？",
      message: isReimbursed
        ? `這筆以前只標記已報銷，還沒連動存款。確認把 ${reimbAmount} 補入${reimbDestName}？`
        : `收到後會把 ${reimbAmount} 加入${reimbDestName}，不另記收入；取消報銷時會從同一存款扣回。`,
      confirmLabel: isReimbursed ? "補入存款" : "已收到",
    });
    if (!ok) return;
    setError(null);
    setMarking(true);
    try {
      await markReimbursementReceived(transaction.id);
      void runSync();
      show(
        isReimbursed
          ? `已補入${reimbDestName}`
          : `已報銷，報銷款已加入${reimbDestName}`,
        { variant: "success" },
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "報銷失敗");
    } finally {
      setMarking(false);
    }
  }


  async function onUndoReimbursed() {
    if (blockedByEdits()) return;
    const ok = await confirm({
      title: "取消報銷？",
      message: transaction.reimbursement_holding_id
        ? `會回到「待報銷」，並從${linkedReimbName}扣回 ${formatMoney(transaction.reimbursable_amount ?? 0, book?.currency)}。`
        : "這筆舊資料尚未連動存款，只會改回「待報銷」狀態。",
      confirmLabel: "取消報銷",
      cancelLabel: "先不要",
    });
    if (!ok) return;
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
    if (blockedByEdits()) return;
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
    if (isTransfer && amount <= 0) {
      setError("繳款／轉帳金額需大於 0");
      return;
    }
    if (!isTransfer && type === "hold" && amount <= 0) {
      setError("扣住金額需大於 0");
      return;
    }
    if (!effectiveAccountId) {
      setError("請先建立帳戶");
      return;
    }
    if (
      transferTargetAccount?.type === "credit" &&
      date > todayLocal() &&
      date !== transaction.date
    ) {
      // As in 繳信用卡費: the bank has paid already, but the bill would stay unpaid until then.
      setError("繳款日期不能是未來；預約扣款請等扣款當天再記");
      return;
    }
    if (
      isTransfer &&
      bankMove &&
      spendableHoldings.length > 0 &&
      (Boolean(transaction.holding_id) ||
        transferTargetAccount?.type === "credit") &&
      !holdingId
    ) {
      setError("請選擇要扣款的銀行存款");
      return;
    }
    if (isLinkedHoldRefund) {
      if (type !== "income") {
        setError("扣住退回紀錄只能維持收入類型");
        return;
      }
      if (!note.trim().startsWith(HOLD_REFUND_NOTE_PREFIX)) {
        setError(`扣住退回紀錄的備註需保留「${HOLD_REFUND_NOTE_PREFIX}」開頭`);
        return;
      }
    }
    if (!isTransfer && type === "hold" && !note.trim()) {
      setError("請寫明扣住項目，例如：宿舍押金");
      return;
    }
    if (
      !isTransfer &&
      type !== "hold" &&
      !isLinkedHoldRefund &&
      !effectiveCategoryId
    ) {
      setError("請選擇分類");
      return;
    }
    if (
      !isTransfer &&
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
      !isTransfer &&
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
      borrowedPending &&
      selectedAccount?.type === "credit" &&
      accounts.some((a) => a.type !== "credit")
    ) {
      setMoreChoice(true);
      setError("別人先幫我付的還沒還，請改選現金或銀行帳戶（勿選信用卡，以免計入待繳卡費）");
      return;
    }

    if (!isTransfer && type === "expense" && splits && splitsOverAmount(totalAmount ?? 0, splits)) {
      setMoreChoice(true);
      setError("別人的份額加起來超過這筆總金額");
      return;
    }
    if (
      !isTransfer &&
      type === "expense" &&
      deductionsOverAmount(totalAmount ?? 0, reimbursable, splits)
    ) {
      setMoreChoice(true);
      setError("待報銷加上分帳金額不可大於實付金額");
      return;
    }

    setSaving(true);
    try {
      let receipt_path = transaction.receipt_path ?? null;
      let photo: ReceiptChange = null;
      if (clearReceipt) {
        receipt_path = null;
        photo = "remove";
      } else if (receiptFile) {
        photo = await compressReceiptFile(receiptFile).catch(() => {
          throw new Error("這張收據照片無法讀取，請換一張或移除後再儲存");
        });
        receipt_path = localReceiptPath(transaction.id);
      }

      if (isTransfer) {
        await saveWithReceipt(transaction.id, photo, () => updateTransaction(transaction.id, {
          type: "transfer",
          amount,
          date,
          note: note.trim(),
          account_id: effectiveAccountId,
          category_id: null,
          transfer_account_id: transaction.transfer_account_id,
          hold_status: null,
          receipt_path,
          splits: null,
          reimbursable_amount: null,
          reimbursement_status: null,
          holding_id: bankMove && !borrowedPending && holdingId ? holdingId : null,
          tag: null,
          borrowed_from: null,
          borrowed_amount: null,
          borrowed_settled: null,
          discount_amount: null,
          discount_source: null,
          fee_amount: transaction.fee_amount ?? null,
        }));
        if (book?.id && effectiveAccountId) rememberAccount(book.id, effectiveAccountId);
        if (book?.id && bankMove && holdingId) rememberHolding(book.id, holdingId);
        void runSync();
        onClose();
        return;
      }

      await saveWithReceipt(transaction.id, photo, () => updateTransaction(transaction.id, {
        type,
        amount: totalAmount ?? 0,
        date,
        note: note.trim(),
        account_id: effectiveAccountId,
        category_id: effectiveCategoryId ? String(effectiveCategoryId) : null,
        transfer_account_id: null,
        hold_status: type === "hold" ? (transaction.hold_status ?? "held") : null,
        receipt_path,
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
        holding_id: bankMove && !borrowedPending && holdingId ? holdingId : null,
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
      }));
      rememberTxType(type);
      if ((type === "expense" || type === "income") && effectiveCategoryId) {
        rememberCategory(type, String(effectiveCategoryId));
      }
      if (book?.id && effectiveAccountId) rememberAccount(book.id, effectiveAccountId);
      if (book?.id && bankMove && !borrowedPending && holdingId) rememberHolding(book.id, holdingId);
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

  const hasReimbursable = reimbursable != null && reimbursable > 0;
  const reimbOpen = reimbExpanded || hasReimbursable;
  // Panel state is frozen at load (see recordHasAdvancedValue); clearing a
  // field inside the panel must never snap it shut.
  const moreOpen = moreChoice;
  const moreItems =
    !isTransfer && type === "expense"
      ? "折抵、手續費、待報銷、請客、別人先幫我付、分帳、收據"
      : !isTransfer && type === "hold"
        ? "手續費、收據"
        : "收據";

  if (transaction.type === "invest") {
    return (
      <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-4">
        <button
          type="button"
          aria-label="關閉"
          tabIndex={-1}
          className="absolute inset-0 bg-[var(--ink)]/40"
          onClick={onClose}
        />
        <div
          ref={investDialogRef}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          className="sheet-enter relative z-10 w-full max-w-lg rounded-t-3xl border border-[var(--line)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl outline-none md:max-w-lg md:rounded-2xl md:pb-4"
        >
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
              className="min-h-11 flex-1 rounded-xl border border-rose-200 bg-rose-50 text-sm font-medium text-rose-800 transition active:bg-rose-100 disabled:opacity-50"
            >
              {deleting ? "刪除中…" : "刪除這筆紀錄"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 flex-1 rounded-xl border border-[var(--line)] bg-white/80 text-sm font-medium text-[#475569] transition hover:text-[#1E293B] active:scale-[0.99]"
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
      <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-4">
        <button
          type="button"
          aria-label="關閉"
          tabIndex={-1}
          className="absolute inset-0 bg-[var(--ink)]/40"
          onClick={() => void requestClose()}
        />
        <form
          ref={formRef}
          role="dialog"
          aria-modal="true"
          aria-label="編輯這筆"
          tabIndex={-1}
          onSubmit={onSubmit}
          className="sheet-enter relative z-10 max-h-[90dvh] w-full max-w-lg scroll-pb-28 overflow-y-auto overscroll-contain rounded-t-3xl border border-[var(--line)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl outline-none md:max-h-[85dvh] md:max-w-lg md:rounded-2xl md:pb-4"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-[var(--ink)]">編輯這筆</h2>
            <button
              type="button"
              onClick={() => void requestClose()}
              className="touch-target rounded-full px-3 text-sm text-[var(--muted)] hover:bg-[var(--paper)] hover:text-[var(--ink)]"
            >
              關閉
            </button>
          </div>

          <div className="space-y-3">
            {isReleasedHold ? (
              <p className="rounded-xl border border-blue-200/60 bg-blue-50/80 px-3 py-2 text-xs leading-relaxed text-blue-950">
                這筆扣住已退回。金額與類型已鎖定；帳戶餘額已透過退回紀錄還原。
              </p>
            ) : null}
            {isLinkedHoldRefund ? (
              <p className="rounded-xl border border-emerald-200/70 bg-emerald-50/80 px-3 py-2 text-xs leading-relaxed text-emerald-950">
                這筆是扣住款項的退回紀錄。類型固定為收入，備註需保留「{HOLD_REFUND_NOTE_PREFIX}」開頭。
              </p>
            ) : null}

            {isTransfer ? (
              <div className="rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 py-2 text-xs leading-relaxed text-[#1E40AF]">
                <p className="font-semibold">信用卡繳款／轉帳 · 不計入支出</p>
                {transferTargetAccount ? (
                  <p className="mt-0.5 text-[11px] text-[#2563EB]">
                    轉入帳戶：{transferTargetAccount.name}
                  </p>
                ) : null}
              </div>
            ) : (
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
                    disabled={isReleasedHold || (isLinkedHoldRefund && value !== "income")}
                    aria-pressed={type === value}
                    onClick={() => switchType(value)}
                    className={[
                      "min-h-11 rounded-xl px-2 py-2 text-sm transition active:scale-95 disabled:opacity-50 disabled:active:scale-100",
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
            )}

            {!isTransfer && type === "hold" && !isReleasedHold ? (
              <p className="text-[11px] leading-relaxed text-[var(--muted)]">
                押金、預繳等之後會退回的錢，不計入支出。
              </p>
            ) : null}

            <div className="block">
              <span className="mb-1 block text-xs text-[var(--muted)]">金額</span>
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

            {!isTransfer && type !== "hold" ? (
              <div className="block">
                <span className="mb-1.5 block text-xs text-[var(--muted)]">分類</span>
                {isPreservedDeletedCategory ? (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)] bg-[rgba(15,122,95,0.08)] px-3 py-2 text-xs text-[var(--ink)]">
                    <span>
                      原分類：{deletedCategory?.name ?? "原分類"}（已刪除，儲存時會保留）
                    </span>
                    <span className="shrink-0 font-medium text-[var(--accent)]">
                      保留中
                    </span>
                  </div>
                ) : null}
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
              </div>
            ) : null}

            <NoteSuggest
              label={!isTransfer && type === "hold" ? "扣住項目" : "備註"}
              value={note}
              onChange={setNote}
              index={isTransfer ? null : noteIndex}
              type={type}
              categoryId={type === "hold" ? null : effectiveCategoryId || null}
              placeholder={
                isTransfer
                  ? "例：繳信用卡費"
                  : type === "hold"
                    ? "例：宿舍押金、電費預繳"
                    : "例：便當、家樂福"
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
                <span className="mb-1 block text-xs text-[var(--muted)]">
                  {isTransfer ? "轉出帳戶" : "帳戶"}
                </span>
                <select
                  value={effectiveAccountId}
                  disabled={isTransfer}
                  onChange={(event) => setAccountId(event.target.value)}
                  className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)] disabled:opacity-70"
                >
                  {isPreservedDeletedAccount ? (
                    <option value={effectiveAccountId}>
                      {deletedAccountMap[effectiveAccountId]
                        ? `${deletedAccountMap[effectiveAccountId].name}（已刪除）`
                        : "原帳戶（已刪除）"}
                    </option>
                  ) : null}
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {bankMove && !borrowedPending ? (
              <BankHoldingField
                holdings={holdings}
                value={holdingId}
                onChange={setHoldingId}
                currency={book?.currency}
                purpose={!isTransfer && type === "income" ? "income" : "expense"}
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
                  {!isTransfer && type === "expense" ? (
                    <DiscountField
                      key={`discount-${transaction.id}`}
                      paidAmount={totalAmount}
                      discountAmount={discountAmount}
                      onDiscountAmountChange={setDiscountAmount}
                      discountSource={discountSource}
                      onDiscountSourceChange={setDiscountSource}
                      onOpenKeypad={() => setKeypadTarget("discount")}
                      currency={book?.currency}
                    />
                  ) : null}

                  {!isTransfer && (type === "expense" || type === "hold") ? (
                    <FeeField
                      key={`fee-${transaction.id}`}
                      amount={amount}
                      feeAmount={feeAmount}
                      onFeeAmountChange={setFeeAmount}
                      onOpenKeypad={() => setKeypadTarget("fee")}
                      currency={book?.currency}
                    />
                  ) : null}

                  {!isTransfer && type === "expense" ? (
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
                              {isReimbursed ? " · 已報銷" : ""}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {!isTransfer && type === "expense" ? (
                    <>
                      <TreatTagField checked={treat} onChange={setTreat} />
                      <BorrowedField
                        key={`borrowed-${transaction.id}`}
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
                        isEdit
                      />
                      <SplitField
                        key={`split-${transaction.id}`}
                        amount={totalAmount}
                        currency={book?.currency}
                        value={splits}
                        onChange={setSplits}
                      />
                    </>
                  ) : null}

                  <ReceiptField
                    transactionId={transaction.id}
                    previewUrl={clearReceipt ? null : receiptPreview}
                    disabled={isReleasedHold}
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
                disabled={marking || !reimbHolding}
                onClick={() => void onMarkReimbursed()}
                className="min-h-12 w-full rounded-xl bg-[#F0F9FF] text-[#0369A1] border border-[#BAE6FD] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#E0F2FE] active:scale-95 disabled:opacity-60 transition"
              >
                {marking
                  ? "處理中…"
                  : reimbHolding
                    ? `已收到（存入${reimbDestName}）`
                    : "已收到"}
              </button>
            ) : null}

            {isReimbursed && !transaction.reimbursement_holding_id && reimbHolding ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onMarkReimbursed()}
                className="min-h-12 w-full rounded-xl bg-[#E9F5F0] text-[#08785C] border border-[#A7DCC7] px-4 py-2.5 text-sm font-semibold shadow-2xs hover:bg-[#DDF0E8] active:scale-95 disabled:opacity-60 transition"
              >
                {marking ? "處理中…" : `補入${reimbDestName}`}
              </button>
            ) : null}

            {(canMarkReimbursed ||
              (isReimbursed && !transaction.reimbursement_holding_id)) &&
            !reimbHolding ? (
              <p className="text-center text-xs text-[var(--muted)]">
                請先新增國泰活存
              </p>
            ) : null}

            {isReimbursed ? (
              <button
                type="button"
                disabled={marking}
                onClick={() => void onUndoReimbursed()}
                className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 py-2.5 text-sm font-medium text-[var(--ink)] disabled:opacity-60"
              >
                {marking ? "處理中…" : "取消報銷（改回待報銷）"}
              </button>
            ) : null}


            {isReleasedHold ? (
              <p className="text-center text-xs text-[var(--muted)]">這筆已退回</p>
            ) : null}

            {isReimbursed ? (
              <p className="text-center text-xs text-[var(--muted)]">
                {transaction.reimbursement_holding_id
                  ? `報銷款已加入${linkedReimbName}；列表主數字顯示扣除報銷後的自付金額。取消報銷會從該存款扣回。`
                  : reimbHolding
                    ? `這筆舊資料只標記已報銷，尚未連動存款；可按上方「補入${reimbDestName}」。`
                    : "這筆舊資料只標記已報銷，尚未連動存款。"}
              </p>
            ) : null}

            <div className="sticky bottom-[calc(-1*max(1rem,env(safe-area-inset-bottom)))] z-10 -mx-4 space-y-2 border-t border-[var(--line)] bg-[var(--surface)] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-bottom-4 md:pb-3">
              {error ? (
                <p role="alert" className="text-sm text-rose-600">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={saving || isReleasedHold || deleting || duplicating}
                className="min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-sm font-semibold text-[#0F7A5F] shadow-2xs transition hover:bg-[#D1FAE5] active:scale-[0.99] disabled:opacity-60"
              >
                {saving ? "儲存中…" : isReleasedHold ? "僅供查看" : "儲存"}
              </button>
            </div>

            <div className="flex items-center gap-2 pt-1">
              {!isReleasedHold && canCopyEntry(transaction) ? (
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
                  "flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 transition active:bg-rose-100 disabled:opacity-50",
                  !isReleasedHold && !isTransfer ? "flex-1" : "w-full",
                ].join(" ")}
              >
                <svg
                  className="h-4 w-4 text-rose-700"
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
