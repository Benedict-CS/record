"use client";

import { useCallback, useRef } from "react";
import { useConfirm } from "@/components/ConfirmProvider";

/**
 * A tap outside a sheet must not throw away a half-typed record. The form
 * reports whether it holds input; closing then asks first.
 */
export function useDiscardGuard(close: () => void) {
  const confirm = useConfirm();
  const dirty = useRef(false);

  const onDirtyChange = useCallback((next: boolean) => {
    dirty.current = next;
  }, []);

  const requestClose = useCallback(async () => {
    if (dirty.current) {
      const ok = await confirm({
        title: "還沒儲存，要放棄嗎？",
        message: "關閉後，剛才輸入的內容不會保留。",
        confirmLabel: "放棄",
        cancelLabel: "繼續編輯",
        destructive: true,
      });
      if (!ok) return;
    }
    close();
  }, [close, confirm]);

  return { onDirtyChange, requestClose };
}
