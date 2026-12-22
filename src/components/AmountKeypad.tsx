"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock, useFocusTrap } from "@/components/BottomSheet";
import {
  applyKey,
  evaluateExpression,
  formatCalcNumber,
  toAmountValue,
  type CalcKey,
} from "@/lib/calculator";

type AmountKeypadProps = {
  open: boolean;
  /** Which amount is being typed, e.g. 折抵金額. */
  title?: string;
  /** Seed expression when the sheet opens (e.g. existing amount). */
  initialExpression?: string;
  onConfirm: (amount: number) => void;
  onClose: () => void;
};

const OP_KEYS = new Set<CalcKey>(["+", "-", "*", "/", "equals"]);

const KEY_ROWS: Array<Array<{ key: CalcKey; label: string; name?: string; wide?: boolean }>> = [
  [
    { key: "7", label: "7" },
    { key: "8", label: "8" },
    { key: "9", label: "9" },
    { key: "/", label: "÷" },
  ],
  [
    { key: "4", label: "4" },
    { key: "5", label: "5" },
    { key: "6", label: "6" },
    { key: "*", label: "×" },
  ],
  [
    { key: "1", label: "1" },
    { key: "2", label: "2" },
    { key: "3", label: "3" },
    { key: "-", label: "−" },
  ],
  [
    { key: "0", label: "0" },
    { key: ".", label: "." },
    { key: "backspace", label: "⌫", name: "退格" },
    { key: "+", label: "+" },
  ],
  [
    { key: "clear", label: "C", name: "清除" },
    { key: "equals", label: "=", wide: true },
  ],
];

function displayExpression(expression: string): string {
  return expression
    .replace(/\*/g, "×")
    .replace(/\//g, "÷")
    .replace(/-/g, "−");
}

export function AmountKeypad({
  open,
  title = "輸入金額",
  initialExpression = "",
  onConfirm,
  onClose,
}: AmountKeypadProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [expression, setExpression] = useState(initialExpression);
  // Remember the seed inputs so the expression can be re-seeded during render
  // rather than from an effect. Re-seeding fires whenever `open` flips or the
  // caller supplies a different expression, which is what the sheet needs so
  // that every time it opens it starts from the incoming value.
  const [seed, setSeed] = useState({ open, initialExpression });

  if (seed.open !== open || seed.initialExpression !== initialExpression) {
    setSeed({ open, initialExpression });
    if (open) {
      setExpression(initialExpression);
    }
  }

  function handleConfirm() {
    const amount = toAmountValue(expression);
    if (amount === null) return;
    onConfirm(amount);
  }

  /** A stray tap outside keeps a finished amount; 關閉 and Escape discard it. */
  function handleBackdrop() {
    if (expression !== initialExpression && toAmountValue(expression) !== null) {
      handleConfirm();
      return;
    }
    onClose();
  }

  function handleKey(key: CalcKey) {
    if (key === "equals") {
      const amount = toAmountValue(expression);
      if (amount !== null) {
        onConfirm(amount);
        return;
      }
      setExpression((prev) => applyKey(prev, key));
      return;
    }
    setExpression((prev) => applyKey(prev, key));
  }

  useBodyScrollLock(open);
  useFocusTrap(dialogRef, open, onClose);

  useEffect(() => {
    if (!open) return;

    const mapKeyboardKey = (event: KeyboardEvent): CalcKey | null => {
      if (event.key === "Enter" || event.key === "=") return "equals";
      if (event.key === "Backspace") return "backspace";
      if (event.key === "Delete" || event.key === "Clear") return "clear";

      const digit = event.code.startsWith("Numpad")
        ? event.code.replace("Numpad", "")
        : event.key;

      if (digit >= "0" && digit <= "9") return digit as CalcKey;
      if (
        event.key === "." ||
        event.key === "Decimal" ||
        event.code === "NumpadDecimal"
      ) {
        return ".";
      }
      if (event.key === "+" || event.code === "NumpadAdd") return "+";
      if (event.key === "-" || event.code === "NumpadSubtract") return "-";
      if (event.key === "*" || event.code === "NumpadMultiply") return "*";
      if (event.key === "/" || event.code === "NumpadDivide") return "/";
      return null;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // Leave browser shortcuts such as Ctrl+- alone.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      const mapped = mapKeyboardKey(event);
      if (!mapped) return;
      event.preventDefault();

      if (mapped === "equals") {
        setExpression((prev) => {
          const amount = toAmountValue(prev);
          if (amount !== null) {
            // Confirm on the next tick so we don't update state during the
            // functional updater while still reading the latest expression.
            queueMicrotask(() => onConfirm(amount));
            return prev;
          }
          return applyKey(prev, "equals");
        });
        return;
      }

      setExpression((prev) => applyKey(prev, mapped));
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, onConfirm]);

  if (!open) return null;

  const live = evaluateExpression(expression);
  const liveLabel = live === null ? "—" : formatCalcNumber(live);
  const canConfirm = toAmountValue(expression) !== null;

  // Portal: inside an animated sheet, `fixed` is confined to that sheet, and a
  // tap above the keypad would hit the sheet's own backdrop and close it all.
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center md:items-center md:p-4">
      <button
        type="button"
        aria-label="關閉金額鍵盤"
        tabIndex={-1}
        className="absolute inset-0 bg-black/40"
        onClick={handleBackdrop}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="sheet-enter relative z-10 flex max-h-[92dvh] w-full max-w-lg flex-col overflow-y-auto overscroll-contain rounded-t-2xl border border-[var(--line)] bg-[var(--surface)] pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-xl outline-none md:max-w-md md:rounded-2xl md:pb-3"
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <div className="flex items-baseline gap-2">
            <h2 id={titleId} className="text-base font-medium text-[var(--ink)]">
              {title}
            </h2>
            <span className="hidden text-[11px] text-[var(--muted)] md:inline">
              支援鍵盤輸入
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-manipulation min-h-11 min-w-11 rounded-xl px-3 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
          >
            關閉
          </button>
        </div>

        <div className="space-y-1 px-4 py-3">
          <p className="min-h-7 break-all text-right text-lg tabular-nums text-[var(--ink)]">
            {expression ? displayExpression(expression) : "0"}
          </p>
          <p className="text-right text-sm text-[var(--muted)]">
            結果{" "}
            <span className="font-semibold tabular-nums text-[var(--ink)]">
              {liveLabel}
            </span>
          </p>
        </div>

        <div className="grid grid-cols-4 gap-2 px-3 pb-2">
          {KEY_ROWS.flatMap((row) =>
            row.map(({ key, label, name, wide }) => (
              <button
                key={key}
                type="button"
                aria-label={name}
                onClick={() => handleKey(key)}
                className={[
                  "touch-manipulation select-none min-h-12 rounded-xl border border-[var(--line)] text-xl font-medium text-[var(--ink)] active:scale-[0.98]",
                  wide ? "col-span-3" : "",
                  key === "clear"
                    ? "bg-[var(--paper)] text-rose-700"
                    : OP_KEYS.has(key)
                      ? "bg-[var(--paper)] text-[var(--accent)]"
                      : "bg-[var(--paper)]",
                ].join(" ")}
              >
                {label}
              </button>
            )),
          )}
        </div>

        <div className="px-3 pb-2">
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => handleConfirm()}
            className="touch-manipulation min-h-12 w-full rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] text-[#0F7A5F] font-semibold shadow-2xs hover:bg-[#D1FAE5] active:scale-[0.99] text-base transition disabled:opacity-50"
          >
            完成
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
