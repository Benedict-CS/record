import { formatMoney } from "@/lib/format";
import type { Holding, StockTrade } from "@/lib/types";
import { monthlyUsBuyDate } from "@/lib/us-market-day";
import {
  INVESTMENT_START_DATE,
  monthlyTaiwanStockTradingDay,
  TW_0050_SCHEDULE,
  US_VOO_SCHEDULE,
  vooScheduleDay,
} from "@/lib/taiwan-business-day";

export type StockBuyReminder = {
  id: string;
  kind: "tw-stock" | "us-stock";
  date: string;
  title: string;
  detail: string;
  holdingId: string | null;
};

export function find0050Holding(holdings: readonly Holding[]) {
  return holdings.find(
    (holding) =>
      !holding.deleted_at &&
      holding.kind === "stock" &&
      (holding.ticker === "0050" || holding.name.includes("0050")),
  );
}

export function findVooHoldings(holdings: readonly Holding[]) {
  return holdings.filter(
    (holding) =>
      !holding.deleted_at &&
      holding.kind === "stock" &&
      holding.market === "US" &&
      (holding.ticker?.toUpperCase() === "VOO" || holding.name.toUpperCase().includes("VOO")),
  );
}

/** Deep link that opens the buy sheet for one stock on the Holdings page. */
export function stockBuyHref(holdingId: string | null | undefined, date: string) {
  if (!holdingId) return "/holdings";
  return `/holdings?buyStock=${encodeURIComponent(holdingId)}&date=${date}`;
}

/**
 * Buy reminders that need attention today:
 * - 0050 on a scheduled trading day without a recorded buy that day.
 * - VOO from its monthly date until a buy is recorded that month.
 */
export function dueStockBuyReminders(input: {
  holdings: readonly Holding[];
  trades: readonly StockTrade[];
  today: string;
}): StockBuyReminder[] {
  const { holdings, trades, today } = input;
  if (today < INVESTMENT_START_DATE) return [];
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const monthPrefix = today.slice(0, 8);
  const live = trades.filter((trade) => !trade.deleted_at && trade.action === "buy");
  const rows: StockBuyReminder[] = [];

  const holding0050 = find0050Holding(holdings);
  const scheduled0050 = TW_0050_SCHEDULE.days.map((day) =>
    monthlyTaiwanStockTradingDay(year, month, day),
  );
  if (
    holding0050 &&
    scheduled0050.includes(today) &&
    !live.some((trade) => trade.holding_id === holding0050.id && trade.trade_date === today)
  ) {
    rows.push({
      id: `tw-0050-${today}`,
      kind: "tw-stock",
      date: today,
      title: "今天是 0050 買進日",
      detail: `${TW_0050_SCHEDULE.sharesLabel} · 單次上限 ${formatMoney(TW_0050_SCHEDULE.maxAmountTwd, "TWD")}`,
      holdingId: holding0050.id,
    });
  }

  const vooHoldings = findVooHoldings(holdings);
  const vooIds = new Set(vooHoldings.map((holding) => holding.id));
  const vooDate = monthlyUsBuyDate(year, month, vooScheduleDay(year, month));
  if (
    vooHoldings.length > 0 &&
    today >= vooDate &&
    !live.some((trade) => vooIds.has(trade.holding_id) && trade.trade_date.startsWith(monthPrefix))
  ) {
    rows.push({
      id: `us-voo-${vooDate}`,
      kind: "us-stock",
      date: vooDate,
      title: today === vooDate ? "今天是 VOO 定期定額日" : "本月 VOO 還沒記錄",
      detail: `US$${US_VOO_SCHEDULE.usd} · 交割戶預留 ${formatMoney(US_VOO_SCHEDULE.reserveTwd, "TWD")}`,
      holdingId: vooHoldings[0].id,
    });
  }

  return rows;
}
