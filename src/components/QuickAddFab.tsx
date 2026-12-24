"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { BottomSheet } from "@/components/BottomSheet";
import { TransactionForm } from "@/components/TransactionForm";
import { useToast } from "@/components/ToastProvider";
import { useAccounts, useCategories } from "@/lib/hooks/useLedgerData";
import { useDiscardGuard } from "@/lib/hooks/useDiscardGuard";
import { todayLocal } from "@/lib/format";

/**
 * Floating + control. Home owns its own FAB with day-jump support;
 * on other pages, this FAB opens the entry sheet in-place without navigating away.
 */
export function QuickAddFab() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const accounts = useAccounts();
  const categories = useCategories();
  const { show } = useToast();
  const { onDirtyChange, requestClose } = useDiscardGuard(() => setOpen(false));

  const hiddenPrefixes = [
    "/login",
    "/settings",
    "/privacy",
    "/offline",
    "/delete-account",
    "/auth",
    // Calendar has its own per-day add button; this FAB always uses today.
    "/calendar",
    // Management pages: the round + sat on top of their rows and inputs, next to
    // their own 「新增」 button.
    "/categories",
    "/budgets",
    "/recurring",
    "/notifications",
    "/backup",
  ];
  if (
    pathname === "/" ||
    hiddenPrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="quick-add-fab fixed z-50 flex h-14 w-14 items-center justify-center rounded-full border border-[#A7F3D0] bg-[#ECFDF5] text-3xl font-light leading-none text-[#0F7A5F] shadow-lg shadow-[rgba(15,122,95,0.22)] hover:bg-[#D1FAE5] transition active:scale-95"
        aria-label="記一筆"
        title="記一筆"
      >
        +
      </button>

      <BottomSheet
        open={open}
        onClose={() => void requestClose()}
        title="記一筆"
      >
        <TransactionForm
          key={open ? "open" : "closed"}
          bare
          defaultDate={todayLocal()}
          onDirtyChange={onDirtyChange}
          accounts={accounts}
          categories={categories}
          onSaved={() => {
            setOpen(false);
            show("已記一筆", { variant: "success" });
          }}
        />
      </BottomSheet>
    </>
  );
}
