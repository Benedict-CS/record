"use client";

import { useEffect, type ComponentProps } from "react";
import { BottomSheet } from "@/components/BottomSheet";
import { useDiscardGuard } from "@/lib/hooks/useDiscardGuard";

/**
 * A BottomSheet that holds a form. Once something was typed or picked in one of
 * its fields, a tap outside, Escape and 關閉 ask before the input is thrown
 * away. Saving calls the parent's onClose directly, so it never asks.
 */
export function FormSheet({
  open,
  onClose,
  children,
  ...sheet
}: ComponentProps<typeof BottomSheet>) {
  const { onDirtyChange, requestClose } = useDiscardGuard(onClose);

  // Some parents keep the sheet mounted: every opening starts untouched.
  useEffect(() => {
    onDirtyChange(false);
  }, [open, onDirtyChange]);

  return (
    <BottomSheet {...sheet} open={open} onClose={requestClose}>
      <div onChange={() => onDirtyChange(true)}>{children}</div>
    </BottomSheet>
  );
}
