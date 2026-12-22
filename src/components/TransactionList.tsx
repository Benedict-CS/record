"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BottomSheet } from "@/components/BottomSheet";
import { CategoryIcon } from "@/components/CategoryIcon";
import { useBook } from "@/components/BookProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/ToastProvider";
import {
  duplicateTransaction,
  markBorrowedSettled,
  markReimbursementReceived,
  releaseHold,
  restoreDeletedPair,
  settleAllSplits,
  settleSplitShare,
  softDeleteTransaction,
  undoBorrowedSettled,
  undoReimbursementReceived,
  unsettleAllSplits,
} from "@/lib/db/crud";
import {
  borrowedAmount,
  borrowedPayer,
  isBorrowed,
  isBorrowedPending,
  isBorrowedSettled,
} from "@/lib/borrowed";
import { isCreditCardPayment } from "@/lib/credit-card";
import { hasDiscount, originalExpenseAmount } from "@/lib/discount";
import { compareSameDayTransactions } from "@/lib/day-order";
import {
  formatDayHeading,
  formatMoney,
  signedMoney,
  todayLocal,
} from "@/lib/format";
import {
  expenseDisplayAmount,
  findReimbursementHolding,
  HOLD_REFUND_NOTE_PREFIX,
  holdRefundIncomeIds,
  isHoldRefundIncome,
} from "@/lib/reimbursement";
import { useHoldings } from "@/lib/hooks/useLedgerData";
import { ReceiptThumb } from "@/components/ReceiptThumb";
import {
  splitPendingTotal,
  splitSettledTotal,
  splitsSummary,
} from "@/lib/split";
import { TREAT_TAG } from "@/lib/transaction-tag";
import { runSync } from "@/lib/sync/engine";
import { formatShares, formatStockPrice } from "@/lib/stocks";
import type { StockSettlementMovement } from "@/lib/stock-settlement-movements";
import type { Account, Category, Transaction } from "@/lib/types";

const TYPE_LABEL: Record<Transaction["type"], string> = {
  income: "收入",
  expense: "支出",
  transfer: "轉帳",
  hold: "扣住",
  invest: "定期定額",
};

function IconPlus({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      className={className}
      aria-hidden
    >
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

function IconEdit({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function IconMore({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden
    >
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

function IconCopyToday({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M4 16V6a2 2 0 0 1 2-2h10" />
    </svg>
  );
}

function IconTrash({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

const actionBtn =
  "-my-1 inline-flex h-11 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] transition-colors active:bg-[var(--paper)]";

const menuItem =
  "flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-[var(--ink)] active:bg-[var(--paper)]";
const menuItemMuted =
  "flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-[var(--muted)] active:bg-[var(--paper)]";

export type LedgerMovementEntry = StockSettlementMovement;

export function TransactionList({
  transactions,
  accounts,
  categories,
  onEdit,
  onAddForDate,
  dayHref,
  movementEntries = [],
  emptyMessage = "這個月還沒有紀錄，離線也能先記一筆。",
  groupByDay = false,
  /** One shared card with dividers (use for a single-day panel). */
  framed = false,
  selectable = false,
  selectedIds,
  onToggleSelect,
}: {
  transactions: Transaction[];
  accounts: Account[];
  categories: Category[];
  onEdit?: (transaction: Transaction) => void;
  /** Opens create-for-this-day. Shown on each day card when grouping by day. */
  onAddForDate?: (date: string) => void;
  /** Optional route for opening the home ledger on a transaction's date. */
  dayHref?: (date: string) => string;
  /** Informational cash movements shown inside their date's ledger card. */
  movementEntries?: LedgerMovementEntry[];
  emptyMessage?: string;
  groupByDay?: boolean;
  framed?: boolean;
  selectable?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
}) {
  const { book } = useBook();
  const currency = book?.currency;
  const confirm = useConfirm();
  const { show } = useToast();

  const [menuId, setMenuId] = useState<string | null>(null);
  const [menuUp, setMenuUp] = useState(false);
  const [movementDetail, setMovementDetail] = useState<LedgerMovementEntry | null>(null);
  const holdings = useHoldings();
  const accountMap = useMemo(
    () =>
      Object.fromEntries(
        accounts.map((account) => [account.id, account.name]),
      ),
    [accounts],
  );
  const holdingName = useMemo(
    () =>
      Object.fromEntries(
        holdings.map((holding) => [holding.id, holding.name]),
      ),
    [holdings],
  );
  // Same savings account markReimbursementReceived deposits into (null = none yet).
  const reimbHolding = useMemo(
    () => findReimbursementHolding(holdings, book?.id),
    [holdings, book?.id],
  );
  const reimbDestName = reimbHolding?.name ?? "";
  const categoryMap = useMemo(
    () =>
      Object.fromEntries(
        categories.map((category) => [category.id, category]),
      ),
    [categories],
  );

  // Grouping and the per-day sort touch every row; only redo it when the rows change.
  const groups = useMemo(() => {
    const categoryNameOf = (categoryId: string | null) =>
      categoryId ? categoryMap[categoryId]?.name : null;
    const result = groupByDay
      ? (() => {
          const byDate = new Map<
            string,
            { date: string; items: Transaction[]; movements: LedgerMovementEntry[] }
          >();
          for (const tx of transactions) {
            const group = byDate.get(tx.date) ?? { date: tx.date, items: [], movements: [] };
            group.items.push(tx);
            byDate.set(tx.date, group);
          }
          for (const movement of movementEntries) {
            const group = byDate.get(movement.date) ?? { date: movement.date, items: [], movements: [] };
            group.movements.push(movement);
            byDate.set(movement.date, group);
          }
          return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
        })()
      : [{ date: "", items: [...transactions], movements: [...movementEntries] }];
    if (groupByDay) {
      for (const group of result) {
        group.items.sort((a, b) => compareSameDayTransactions(a, b, categoryNameOf));
      }
    }
    return result;
  }, [transactions, movementEntries, groupByDay, categoryMap]);

  useEffect(() => {
    if (!menuId) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-row-menu]")) return;
      setMenuId(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuId(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuId]);

  function toggleMenu(id: string, button: HTMLElement) {
    // Open upward when the menu would end up behind the bottom bar.
    const rect = button.getBoundingClientRect();
    setMenuUp(window.innerHeight - rect.bottom < 280 && rect.top > 240);
    setMenuId((current) => (current === id ? null : id));
  }

  async function onDuplicate(tx: Transaction) {
    if (tx.type === "invest") return;
    try {
      const copy = await duplicateTransaction(tx.id, todayLocal());
      if (!copy) return;
      setMenuId(null);
      void runSync();
      show("已複製到今天", { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "複製失敗", { variant: "error" });
    }
  }

  async function onRelease(tx: Transaction) {
    const ok = await confirm({
      title: "標記已退回？",
      message: "會在今天記入一筆同額收入，帳戶餘額加回，且不再算「暫時扣住」。",
      confirmLabel: "已退回",
    });
    if (!ok) return;
    try {
      const income = await releaseHold(tx.id, todayLocal());
      if (!income) {
        show("這筆已退回或無法退回", { variant: "error" });
        return;
      }
      void runSync();
      show("已退回", { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "退回失敗", { variant: "error" });
    }
  }

  async function onMarkReimbursed(tx: Transaction) {
    setMenuId(null);
    if (!reimbHolding) {
      show("請先新增國泰活存", { variant: "error" });
      return;
    }
    const isLegacyReceived = tx.reimbursement_status === "received" && !tx.reimbursement_holding_id;
    const dest = reimbDestName;
    const ok = await confirm({
      title: isLegacyReceived ? "補入已收報銷款？" : "報銷款已收到？",
      message:
        isLegacyReceived
          ? `這筆以前只標記已報銷，還沒連動存款。確認把 ${formatMoney(tx.reimbursable_amount ?? 0, currency)} 補入${dest}？`
          : `確認補助或退稅已收到？收到後會把 ${formatMoney(tx.reimbursable_amount ?? 0, currency)} 加入${dest}，不另記收入；取消報銷時會從同一存款扣回。`,
      confirmLabel: isLegacyReceived ? "補入存款" : "已收到",
    });
    if (!ok) return;
    try {
      await markReimbursementReceived(tx.id);
      void runSync();
      show(isLegacyReceived ? `已補入${dest}` : `已收到報銷，存入${dest}`, { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "報銷入帳失敗", { variant: "error" });
    }
  }

  async function onUndoReimbursed(tx: Transaction) {
    setMenuId(null);
    const ok = await confirm({
      title: "取消報銷？",
      message: tx.reimbursement_holding_id
        ? `會回到「待報銷」，並從入帳存款扣回 ${formatMoney(tx.reimbursable_amount ?? 0, currency)}。`
        : "這筆舊資料尚未連動存款，只會改回「待報銷」狀態。",
      confirmLabel: "取消報銷",
    });
    if (!ok) return;
    try {
      await undoReimbursementReceived(tx.id);
      void runSync();
      show("已改回待報銷", { variant: "info" });
    } catch (err) {
      show(err instanceof Error ? err.message : "取消失敗", { variant: "error" });
    }
  }

  async function onSettleSplit(tx: Transaction, personName: string) {
    const share = tx.splits?.find((s) => s.name === personName);
    const ok = await confirm({
      title: `收到「${personName}」的錢了？`,
      message: `確認已收到 ${personName} 還我的 ${formatMoney(share?.amount ?? 0, currency)}。將從原支出中扣除。`,
      confirmLabel: "收到了",
    });
    if (!ok) return;
    try {
      await settleSplitShare(tx.id, personName);
      void runSync();
      show(`已收到「${personName}」的錢`, { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "標記失敗", { variant: "error" });
    }
  }

  async function onSettleAllSplits(tx: Transaction) {
    const pendingTotal = splitPendingTotal(tx.splits);
    const ok = await confirm({
      title: "全部收到了？",
      message: `確認已收到所有朋友款項共 ${formatMoney(pendingTotal, currency)}。將從原支出中扣除。`,
      confirmLabel: "全部收到了",
    });
    if (!ok) return;
    try {
      await settleAllSplits(tx.id);
      void runSync();
      show("已全部收到", { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "標記失敗", { variant: "error" });
    }
  }

  async function onResetAllSplits(tx: Transaction) {
    const ok = await confirm({
      title: "改回別人欠我？",
      message: "所有分帳會改回「別人欠我」，並列入待處理項目。",
      confirmLabel: "改回別人欠我",
    });
    if (!ok) return;
    try {
      await unsettleAllSplits(tx.id);
      void runSync();
      show("已改回別人欠我", { variant: "info" });
    } catch (err) {
      show(err instanceof Error ? err.message : "重設失敗", { variant: "error" });
    }
  }

  async function onMarkBorrowed(tx: Transaction) {
    const person = borrowedPayer(tx);
    const amt = borrowedAmount(tx);
    const ok = await confirm({
      title: `已還給「${person}」？`,
      message: `確認已將 ${formatMoney(amt, currency)} 還給 ${person}。`,
      confirmLabel: `已還給 ${person}`,
    });
    if (!ok) return;
    try {
      await markBorrowedSettled(tx.id);
      void runSync();
      show(`已還給「${person}」`, { variant: "success" });
    } catch (err) {
      show(err instanceof Error ? err.message : "標記失敗", { variant: "error" });
    }
  }

  async function onUndoBorrowed(tx: Transaction) {
    const person = borrowedPayer(tx);
    const ok = await confirm({
      title: "改回我欠別人？",
      message: `會改回「待還給 ${person}」。`,
      confirmLabel: "改回我欠別人",
    });
    if (!ok) return;
    try {
      await undoBorrowedSettled(tx.id);
      void runSync();
      show("已改回我欠別人", { variant: "info" });
    } catch (err) {
      show(err instanceof Error ? err.message : "取消失敗", { variant: "error" });
    }
  }

  async function onDelete(tx: Transaction) {
    const isRefund =
      tx.type === "income" && tx.note.startsWith(HOLD_REFUND_NOTE_PREFIX);
    const ok = await confirm({
      title: "刪除這筆紀錄？",
      message:
        tx.type === "hold" && tx.release_transaction_id
          ? "這筆扣住的退回收入會一起刪除。刪除後幾秒內可按「復原」。"
          : isRefund
            ? "刪除退回後，原本的扣住會回到「暫時扣住」。刪除後幾秒內可按「復原」。"
            : "刪除後幾秒內可按「復原」，之後會同步到其他裝置。",
      confirmLabel: "刪除",
      destructive: true,
    });
    if (!ok) return;
    setMenuId(null);
    try {
      const deleted = await softDeleteTransaction(tx.id);
      void runSync();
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
      show(err instanceof Error ? err.message : "刪除失敗", { variant: "error" });
    }
  }

  if (transactions.length === 0 && movementEntries.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-sm text-[var(--muted)]">
        {emptyMessage}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {groups.map((group) => {
        const dayExpense = group.items
          .filter((tx) => tx.type === "expense")
          .reduce((sum, tx) => sum + expenseDisplayAmount(tx), 0);
        const dayHeld = group.items
          .filter((tx) => tx.type === "hold")
          .reduce((sum, tx) => sum + tx.amount, 0);
        const refundIds = holdRefundIncomeIds(group.items);
        const dayIncome = group.items
          .filter(
            (tx) => tx.type === "income" && !isHoldRefundIncome(tx, refundIds),
          )
          .reduce((sum, tx) => sum + tx.amount, 0);
        const asCard = groupByDay || framed;

        return (
          <section
            key={group.date || "all"}
            id={groupByDay && group.date ? `day-${group.date}` : undefined}
            className={
              asCard
                ? "scroll-mt-3 rounded-2xl border border-[var(--line)] bg-[var(--surface)]"
                : "space-y-2"
            }
          >
            {groupByDay ? (
              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-t-2xl border-b border-[var(--line)] bg-[var(--surface)] py-1 pl-3 pr-1.5">
                <p className="min-w-0 text-xs font-medium text-[var(--ink)]">
                  {formatDayHeading(group.date)}
                  <span className="ml-1.5 font-normal text-[var(--muted)]">
                    {group.items.length + group.movements.length} 筆
                  </span>
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <p className="text-[11px] tabular-nums text-[var(--muted)]">
                    {dayExpense > 0 ? (
                      <span>支出 {formatMoney(dayExpense, currency)}</span>
                    ) : null}
                    {dayExpense > 0 && dayHeld > 0 ? " · " : null}
                    {dayHeld > 0 ? (
                      <span className="font-medium text-blue-600">
                        扣住 {formatMoney(dayHeld, currency)}
                      </span>
                    ) : null}
                    {(dayExpense > 0 || dayHeld > 0) && dayIncome > 0 ? " · " : null}
                    {dayIncome > 0 ? (
                      <span className="font-medium text-emerald-700">
                        收入 {formatMoney(dayIncome, currency)}
                      </span>
                    ) : null}
                  </p>
                  {onAddForDate ? (
                    <button
                      type="button"
                      className="relative inline-flex h-8 w-8 shrink-0 after:absolute after:-inset-1.5 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-sm font-medium text-[var(--accent)] transition-transform active:scale-90 hover:bg-[color-mix(in_srgb,var(--accent)_22%,transparent)]"
                      aria-label={`在 ${formatDayHeading(group.date)} 記一筆`}
                      title="記這一天"
                      onClick={() => onAddForDate(group.date)}
                    >
                      <IconPlus className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <ul className={asCard ? "divide-y divide-[var(--line)]" : "space-y-2"}>
              {group.items.map((tx) => {
                const isTransfer = tx.type === "transfer";
                const isCreditPayment = isCreditCardPayment(tx, accounts);
                const isHold = tx.type === "hold";
                const holdReleased =
                  isHold && tx.hold_status === "released";
                const reimbAmount =
                  tx.type === "expense" &&
                  tx.reimbursable_amount != null &&
                  tx.reimbursable_amount > 0
                    ? tx.reimbursable_amount
                    : null;
                const reimbPending =
                  reimbAmount != null &&
                  tx.reimbursement_status === "pending";
                const reimbReceived =
                  reimbAmount != null &&
                  tx.reimbursement_status === "received";
                const selfPay =
                  reimbAmount != null
                    ? Math.max(0, tx.amount - reimbAmount)
                    : null;
                const isSplit = tx.type === "expense" && Boolean(tx.splits?.length);
                const splitSettled = isSplit ? splitSettledTotal(tx.splits) : 0;
                const splitPendingRows = isSplit
                  ? tx.splits!.filter((s) => !s.settled && s.amount > 0)
                  : [];
                const isBorrowedTx = isBorrowed(tx);
                const borrowedPending = isBorrowedPending(tx);
                const borrowedSettled = isBorrowedSettled(tx);
                const borrowedAmt = isBorrowedTx ? borrowedAmount(tx) : 0;
                const borrowedPayerName = borrowedPayer(tx);
                const discounted = hasDiscount(tx);
                const discountSrc = discounted
                  ? tx.discount_source?.trim() || null
                  : null;
                // Pending: full cash. After 報銷 / 分帳收回: self-pay.
                const displayAmount = expenseDisplayAmount(tx);
                const amountDirection: "in" | "out" | undefined =
                  tx.type === "income"
                    ? "in"
                    : tx.type === "expense" || isHold
                      ? "out"
                      : undefined;
                const amountText = amountDirection
                  ? signedMoney(displayAmount, currency, amountDirection)
                  : formatMoney(displayAmount, currency);
                const color = holdReleased
                  ? "text-[var(--muted)] line-through"
                  : tx.type === "income"
                    ? "text-emerald-700"
                    : tx.type === "expense"
                      ? "text-rose-700"
                      : isHold
                        ? "text-blue-600 font-semibold"
                        : isCreditPayment
                          ? "text-sky-700"
                          : "text-[var(--ink)]";
                const category = tx.category_id
                  ? categoryMap[tx.category_id]
                  : undefined;
                const transferSourceName =
                  (tx.holding_id ? holdingName[tx.holding_id] : null) ||
                  accountMap[tx.account_id] ||
                  "銀行存款";
                const transferTargetName =
                  accountMap[tx.transfer_account_id ?? ""] ?? "帳戶";
                const title = isTransfer
                  ? isCreditPayment
                    ? tx.note.trim() || "繳信用卡費"
                    : `${transferSourceName} → ${transferTargetName}`
                  : isHold
                    ? tx.note.trim() || "暫時扣住"
                    : tx.type === "invest"
                      ? tx.note.trim() || "定期定額"
                      : category?.name ?? TYPE_LABEL[tx.type];

                const note = isHold ? "" : tx.note.trim();
                const accountName = accountMap[tx.account_id] ?? "帳戶";
                const investMove =
                  tx.type === "invest"
                    ? [tx.holding_id, tx.target_holding_id]
                        .map((id) => (id ? holdingName[id] : ""))
                        .filter(Boolean)
                        .join(" → ")
                    : "";
                const subtitleParts = isTransfer
                  ? [
                      !groupByDay && !framed ? tx.date : null,
                      isCreditPayment
                        ? `從 ${transferSourceName} 繳卡費 · 不計入支出`
                        : "不計入支出",
                      !isCreditPayment && note ? note : null,
                    ].filter(Boolean)
                  : [
                      !groupByDay && !framed ? tx.date : null,
                      // Title already reads 定期定額 / 暫時扣住 when there is no note.
                      tx.type === "invest" && title !== "定期定額" ? "定期定額" : null,
                      // The note is what people look for, so it is never the clipped part.
                      tx.type === "invest" ? null : note || null,
                      tx.type === "invest" ? investMove || null : accountName,
                      holdReleased
                        ? "已退回"
                        : isHold && title !== "暫時扣住"
                          ? "暫時扣住"
                          : null,
                      reimbPending && reimbAmount != null
                        ? `待報銷 ${formatMoney(reimbAmount, currency)}${reimbHolding ? "" : " · 請先新增國泰活存"}`
                        : null,
                      reimbReceived && reimbAmount != null
                        ? `已報銷 ${formatMoney(reimbAmount, currency)}${tx.reimbursement_holding_id ? ` · 入 ${holdingName[tx.reimbursement_holding_id] ?? "存款"}` : ""}`
                        : null,
                      borrowedPending
                        ? `待還給 ${borrowedPayerName} ${formatMoney(borrowedAmt, currency)}`
                        : null,
                      borrowedSettled
                        ? `已還給 ${borrowedPayerName}`
                        : null,
                      discountSrc ? `${discountSrc}折抵` : null,
                      splitsSummary(tx.amount, tx.splits ?? null),
                    ].filter(Boolean);

                // One pending action inline; everything else (incl. undo) lives in ⋯.
                const inlineAction: "release" | "reimburse" | "split" | "borrowed" | null =
                  isHold && !holdReleased
                    ? "release"
                    : reimbPending
                      ? "reimburse"
                      : splitPendingRows.length > 0
                        ? "split"
                        : borrowedPending
                          ? "borrowed"
                          : null;
                const isSelected = selectedIds?.has(tx.id) ?? false;
                const row = (
                  <div
                    className={[
                      "flex items-center gap-2 px-3 py-2 transition-colors",
                      selectable ? "cursor-pointer" : "",
                      isSelected ? "bg-[var(--accent)]/10" : "",
                    ].join(" ")}
                    onClick={selectable ? () => onToggleSelect?.(tx.id) : undefined}
                  >
                    {selectable ? (
                      <span
                        className={[
                          "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                          isSelected
                            ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                            : "border-[var(--line)] bg-[var(--paper)] text-transparent",
                        ].join(" ")}
                        aria-hidden
                      >
                        <svg
                          className="h-3 w-3 stroke-current stroke-[2.5]"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M5 13l4 4L19 7"
                          />
                        </svg>
                      </span>
                    ) : null}
                    {isTransfer ? (
                      <span
                        className={[
                          "inline-flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full text-white shadow-2xs",
                          isCreditPayment ? "bg-sky-500" : "bg-slate-500",
                        ].join(" ")}
                        aria-hidden
                        title={isCreditPayment ? "信用卡繳款" : "轉帳"}
                      >
                        <svg
                          className="h-3.5 w-3.5 stroke-current stroke-2"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"
                          />
                        </svg>
                      </span>
                    ) : isHold ? (
                      <span
                        className={[
                          "inline-flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full shadow-2xs transition-colors",
                          holdReleased
                            ? "border border-blue-200 bg-blue-100 text-blue-600"
                            : "bg-blue-600 text-white",
                        ].join(" ")}
                        aria-hidden
                        title={holdReleased ? "扣住已退回" : "暫時扣住"}
                      >
                        {holdReleased ? (
                          <svg
                            className="h-3.5 w-3.5 stroke-current stroke-[2.2]"
                            fill="none"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M5 13l4 4L19 7"
                            />
                          </svg>
                        ) : (
                          <svg
                            className="h-3.5 w-3.5 stroke-current stroke-2"
                            fill="none"
                            viewBox="0 0 24 24"
                          >
                            <rect x="5" y="11" width="14" height="10" rx="2" />
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M8 11V7a4 4 0 0 1 8 0v4"
                            />
                          </svg>
                        )}
                      </span>
                    ) : (
                      <CategoryIcon
                        icon={category?.icon ?? "dots"}
                        color={category?.color ?? "#7f8c8d"}
                        size="sm"
                        className="!h-7 !w-7"
                      />
                    )}
                    <ReceiptThumb
                      transactionId={tx.id}
                      receiptPath={tx.receipt_path ?? null}
                    />
                    <button
                      type="button"
                      className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 text-left"
                      aria-pressed={selectable ? isSelected : undefined}
                      onClick={() => {
                        // While selecting, the click bubbles to the row, which
                        // toggles it; toggling here too would undo that.
                        if (!selectable) onEdit?.(tx);
                      }}
                      disabled={!selectable && !onEdit}
                    >
                      <span className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className="min-w-0 truncate text-sm text-[var(--ink)]">
                          {title}
                        </span>
                        {tx.tag === TREAT_TAG ? (
                          <span className="shrink-0 rounded-md border border-rose-200/60 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                            請客
                          </span>
                        ) : null}
                        {discounted ? (
                          <span className="shrink-0 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] px-1.5 py-0.5 text-[10px] font-medium text-[#15803D]">
                            折 {formatMoney(tx.discount_amount, currency)}
                          </span>
                        ) : null}
                      </span>
                      <span
                        className={`flex shrink-0 flex-col items-end text-right ${color}`}
                      >
                        <span className="text-sm font-semibold tabular-nums">
                          {amountText}
                        </span>
                        {reimbReceived && selfPay != null ? (
                          <span className="text-[10px] font-normal tabular-nums text-[var(--muted)] no-underline">
                            實付 {formatMoney(tx.amount, currency)}
                          </span>
                        ) : splitSettled > 0 ? (
                          <span className="text-[10px] font-normal tabular-nums text-[var(--muted)] no-underline">
                            原付 {formatMoney(tx.amount, currency)}
                          </span>
                        ) : discounted ? (
                          <span className="text-[10px] font-normal tabular-nums text-[var(--muted)] no-underline">
                            原 {formatMoney(originalExpenseAmount(tx), currency)}
                          </span>
                        ) : null}
                      </span>
                      {subtitleParts.length > 0 ? (
                        <span className="col-span-2 min-w-0 line-clamp-2 text-[11px] leading-snug text-[var(--muted)]">
                          {subtitleParts.join(" · ")}
                        </span>
                      ) : null}
                    </button>
                    {!selectable ? (
                      <div className="flex shrink-0 items-center">
                        {dayHref ? (
                          <Link
                            href={dayHref(tx.date)}
                            aria-label={`查看 ${tx.date} 當日記帳`}
                            title="查看當日記帳"
                            className="relative mr-1 inline-flex min-h-9 items-center after:absolute after:-inset-1 rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-2 text-[11px] font-medium text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95"
                          >
                            當日
                          </Link>
                        ) : null}
                        {inlineAction === "release" ? (
                          <button
                            type="button"
                            className="relative mr-1 inline-flex min-h-9 items-center after:absolute after:-inset-1 rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-2.5 text-xs font-semibold text-[#2563EB] shadow-2xs transition hover:bg-[#DBEAFE] active:scale-95"
                            aria-label="已退回"
                            title="標記已退回"
                            onClick={() => void onRelease(tx)}
                          >
                            退回
                          </button>
                        ) : inlineAction === "reimburse" ? (
                          <button
                            type="button"
                            className="relative mr-1 inline-flex min-h-9 items-center after:absolute after:-inset-1 rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] px-2.5 text-xs font-semibold text-[#0369A1] shadow-2xs transition hover:bg-[#E0F2FE] active:scale-95 disabled:opacity-50 disabled:active:scale-100"
                            disabled={!reimbHolding}
                            aria-label={
                              reimbHolding
                                ? `報銷款已收到，存入${reimbDestName}`
                                : "已收到（請先新增國泰活存）"
                            }
                            title={
                              reimbHolding
                                ? `報銷款已收到，存入${reimbDestName}`
                                : "請先新增國泰活存"
                            }
                            onClick={() => void onMarkReimbursed(tx)}
                          >
                            已收到
                          </button>
                        ) : inlineAction === "split" ? (
                          <button
                            type="button"
                            className="relative mr-1 inline-flex min-h-9 items-center after:absolute after:-inset-1 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 text-xs font-semibold text-[#15803D] shadow-2xs transition hover:bg-[#DCFCE7] active:scale-95"
                            aria-label={
                              splitPendingRows.length === 1
                                ? `收到 ${splitPendingRows[0].name} 的錢了`
                                : "全部收到了"
                            }
                            title={
                              splitPendingRows.length === 1
                                ? `收到 ${splitPendingRows[0].name} 的錢了`
                                : "全部收到了"
                            }
                            onClick={() =>
                              void (splitPendingRows.length === 1
                                ? onSettleSplit(tx, splitPendingRows[0].name)
                                : onSettleAllSplits(tx))
                            }
                          >
                            {splitPendingRows.length === 1 ? "收到了" : "全部收到了"}
                          </button>
                        ) : inlineAction === "borrowed" ? (
                          <button
                            type="button"
                            className="relative mr-1 inline-flex min-h-9 items-center after:absolute after:-inset-1 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 text-xs font-semibold text-[#15803D] shadow-2xs transition hover:bg-[#DCFCE7] active:scale-95"
                            aria-label={`已還給 ${borrowedPayerName}`}
                            title={`已還給 ${borrowedPayerName}`}
                            onClick={() => void onMarkBorrowed(tx)}
                          >
                            已還給 {borrowedPayerName}
                          </button>
                        ) : null}
                        <div className="relative" data-row-menu>
                          <button
                            type="button"
                            className={`${actionBtn} hover:text-[var(--ink)]`}
                            aria-label="更多動作"
                            aria-haspopup="menu"
                            aria-expanded={menuId === tx.id}
                            title="更多"
                            onClick={(event) => toggleMenu(tx.id, event.currentTarget)}
                          >
                            <IconMore className="h-4 w-4" />
                          </button>
                          {menuId === tx.id ? (
                            <div
                              role="menu"
                              className={[
                                "absolute right-0 z-[60] min-w-36 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-lg",
                                menuUp ? "bottom-full mb-1" : "top-full mt-1",
                              ].join(" ")}
                            >
                              {onEdit ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-[var(--ink)] active:bg-[var(--paper)]"
                                  onClick={() => {
                                    setMenuId(null);
                                    onEdit(tx);
                                  }}
                                >
                                  <IconEdit className="h-4 w-4 text-[var(--muted)]" />
                                  編輯
                                </button>
                              ) : null}
                              {reimbPending && inlineAction !== "reimburse" && reimbHolding ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItem}
                                  onClick={() => void onMarkReimbursed(tx)}
                                >
                                  已收到（存入{reimbDestName}）
                                </button>
                              ) : null}
                              {reimbReceived && !tx.reimbursement_holding_id && reimbHolding ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItem}
                                  onClick={() => void onMarkReimbursed(tx)}
                                >
                                  補入{reimbDestName}
                                </button>
                              ) : null}
                              {splitPendingRows.length > 0 &&
                              !(inlineAction === "split" && splitPendingRows.length > 1) ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItem}
                                  onClick={() => {
                                    setMenuId(null);
                                    void onSettleAllSplits(tx);
                                  }}
                                >
                                  全部收到了
                                </button>
                              ) : null}
                              {borrowedPending && inlineAction !== "borrowed" ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItem}
                                  onClick={() => {
                                    setMenuId(null);
                                    void onMarkBorrowed(tx);
                                  }}
                                >
                                  已還給 {borrowedPayerName}
                                </button>
                              ) : null}
                              {reimbReceived ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItemMuted}
                                  onClick={() => void onUndoReimbursed(tx)}
                                >
                                  取消報銷
                                </button>
                              ) : null}
                              {isSplit && splitSettled > 0 ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItemMuted}
                                  onClick={() => {
                                    setMenuId(null);
                                    void onResetAllSplits(tx);
                                  }}
                                >
                                  改回別人欠我
                                </button>
                              ) : null}
                              {borrowedSettled ? (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className={menuItemMuted}
                                  onClick={() => {
                                    setMenuId(null);
                                    void onUndoBorrowed(tx);
                                  }}
                                >
                                  改回我欠別人
                                </button>
                              ) : null}
                              {tx.type === "invest" ? null : (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-[var(--ink)] active:bg-[var(--paper)]"
                                  onClick={() => void onDuplicate(tx)}
                                >
                                  <IconCopyToday className="h-4 w-4 text-[var(--muted)]" />
                                  複製到今天
                                </button>
                              )}
                              <button
                                type="button"
                                role="menuitem"
                                className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-rose-700 active:bg-rose-50"
                                onClick={() => void onDelete(tx)}
                              >
                                <IconTrash className="h-4 w-4" />
                                刪除
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );

                return asCard ? (
                  <li key={tx.id}>{row}</li>
                ) : (
                  <li
                    key={tx.id}
                    className="rounded-xl border border-[var(--line)] bg-[var(--surface)]"
                  >
                    {row}
                  </li>
                );
              })}
              {group.movements.map((movement) => (
                <li key={`movement-${movement.id}`}>
                  <div className="flex items-center gap-2 px-3 py-2">
                    <span className="inline-flex !h-7 !w-7 shrink-0 items-center justify-center rounded-full bg-[#2563EB] text-white shadow-2xs" aria-hidden title="股票資金異動">
                      <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 17l5-5 4 4 7-8M15 8h5v5" />
                      </svg>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-[var(--ink)]">{movement.title}</span>
                      <span className="mt-0.5 block truncate text-[11px] text-[var(--muted)]">{movement.detail} · 資金異動 · 不計入收支</span>
                    </span>
                    <span className={`shrink-0 text-sm font-semibold tabular-nums ${movement.direction === "in" ? "text-emerald-700" : "text-[var(--ink)]"}`}>
                      {movement.amount === 0
                        ? formatMoney(0, currency)
                        : signedMoney(movement.amount, currency, movement.direction === "in" ? "in" : "out")}
                    </span>
                    <div className="relative shrink-0" data-row-menu>
                      <button type="button" aria-label={`更多：${movement.title}`} aria-expanded={menuId === `movement-${movement.id}`} onClick={(event) => toggleMenu(`movement-${movement.id}`, event.currentTarget)} className={actionBtn}>
                        <IconMore className="h-4 w-4" />
                      </button>
                      {menuId === `movement-${movement.id}` ? (
                        <div role="menu" className={`absolute right-0 z-[60] min-w-36 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] py-1 shadow-lg ${menuUp ? "bottom-full mb-1" : "top-full mt-1"}`}>
                          <button type="button" role="menuitem" className="w-full px-3 py-2.5 text-left text-sm text-[var(--ink)] active:bg-[var(--paper)]" onClick={() => { setMenuId(null); setMovementDetail(movement); }}>查看明細</button>
                          {movement.trades.length === 1 ? <Link role="menuitem" href={`/holdings?editStockTrade=${encodeURIComponent(movement.trades[0].id)}`} className="block w-full px-3 py-2.5 text-sm text-[var(--ink)] active:bg-[var(--paper)]" onClick={() => setMenuId(null)}>編輯交易</Link> : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <BottomSheet open={movementDetail !== null} onClose={() => setMovementDetail(null)} title="股票資金異動">
        {movementDetail ? (
          <div className="space-y-3 pb-2 text-sm">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <p className="font-semibold text-[var(--ink)]">{movementDetail.title}</p>
              <p className="mt-1 text-xs text-[var(--muted)]">{movementDetail.date} · 資金異動，不計入收支</p>
              <p className="mt-3 text-lg font-semibold tabular-nums text-[var(--ink)]">{signedMoney(movementDetail.amount, currency, movementDetail.direction === "out" ? "out" : "in")}</p>
            </div>
            <dl className="grid grid-cols-2 gap-y-2 text-xs">
              <dt className="text-[var(--muted)]">標的</dt><dd className="text-right text-[var(--ink)]">{movementDetail.stockName}</dd>
              <dt className="text-[var(--muted)]">交割日</dt><dd className="text-right text-[var(--ink)]">{movementDetail.date}</dd>
              <dt className="text-[var(--muted)]">資金來源</dt><dd className="text-right text-[var(--ink)]">{movementDetail.bankName}</dd>
            </dl>
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[var(--muted)]">交易明細</p>
              {movementDetail.trades.map((trade) => (
                <div key={trade.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
                  <div className="min-w-0 text-xs">
                    <p className="truncate font-medium text-[var(--ink)]">{trade.action === "buy" ? "買進" : trade.action === "sell" ? "賣出" : "股利"}{trade.action === "dividend" ? "" : ` ${formatShares(trade.shares)} × ${formatStockPrice(trade.price, movementDetail.quoteCurrency)}${movementDetail.quoteCurrency === "USD" ? " USD" : ""}`}</p>
                    <p className="mt-0.5 text-[var(--muted)]">金額 {formatMoney(trade.total_amount, currency)} · 費用 {formatMoney(trade.fee_twd ?? trade.fee, currency)}</p>
                  </div>
                  <Link href={`/holdings?editStockTrade=${encodeURIComponent(trade.id)}`} className="inline-flex min-h-9 shrink-0 items-center rounded-lg border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB]" onClick={() => setMovementDetail(null)}>編輯</Link>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </BottomSheet>
    </div>
  );
}
