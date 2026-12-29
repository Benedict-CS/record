import { formatMonthDay } from "@/lib/format";
import { defaultSettlementDate } from "@/lib/stocks";
import { usSettlementDate } from "@/lib/us-market-day";
import type { Holding, StockTradeAction } from "@/lib/types";

/** Shared look of the stock panel's fields and buttons (light base, 1px border). */
export const fieldClass = "min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums text-[var(--ink)]";
export const labelClass = "text-xs text-[var(--muted)]";
export const softBlue = "min-h-11 rounded-xl border border-[#BFDBFE] bg-[#F0F7FF] px-3 text-xs font-semibold text-[#2563EB] transition hover:bg-[#DBEAFE] active:scale-95";
export const softRose = "min-h-11 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 text-xs font-semibold text-[#BE123C] transition hover:bg-[#FFE4E6] active:scale-95";
export const softGreen = "min-h-11 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 text-xs font-semibold text-[#15803D] transition hover:bg-[#DCFCE7] active:scale-95";
export const undoPill = "min-h-11 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[11px] font-medium text-[#556377] shadow-2xs transition hover:text-[#0F172A] active:scale-95 disabled:opacity-60";
export const tabSelected = "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs";
export const tabUnselected = "border border-[#E2E8F0] bg-white/80 font-medium text-[#556377] hover:text-[#1E293B]";

/** 複委託 (US) settles in TWD the next business day; Taiwan stocks are T+2. */
export function settlementDateFor(holding: Pick<Holding, "market"> | null | undefined, tradeDate: string) {
  if (!tradeDate) return ""; // The date field was cleared.
  return holding?.market === "US" ? usSettlementDate(tradeDate) : defaultSettlementDate(tradeDate);
}

/** "12/17 交割日自動從 國泰 扣款" / "12/17 交割日自動入帳到 國泰". */
export function settlementCopy(action: StockTradeAction, settlementDate: string, bankName: string) {
  return action === "sell"
    ? `${formatMonthDay(settlementDate)} 交割日自動入帳到 ${bankName}`
    : `${formatMonthDay(settlementDate)} 交割日自動從 ${bankName} 扣款`;
}

/** Stock cash moves through 國泰活存 unless there is none. */
export function defaultFundingHoldingId(bankHoldings: Holding[]) {
  return bankHoldings.find((holding) => /國泰/.test(`${holding.name}${holding.institution}`))?.id
    ?? bankHoldings[0]?.id
    ?? "";
}
