import { monthlyUsBuyDate } from "@/lib/us-market-day";
import { roundMoney } from "@/lib/calculator";
import { roundShares } from "@/lib/stocks";
import { find0050Holding, findVooHoldings } from "@/lib/stock-reminders";
import {
  INVESTMENT_START_DATE,
  monthlyTaiwanStockTradingDay,
  TW_0050_SCHEDULE,
  vooScheduleDay,
} from "@/lib/taiwan-business-day";
import type { Holding, StockTrade } from "@/lib/types";

/**
 * One scheduled 0050 trading day this month.
 * - bought: a buy is recorded on exactly this date (a later buy never
 *   completes an earlier slot — see HANDOFF 2026-12 stock reminders)
 * - missed: the date has passed with no buy that day
 * - today: scheduled for today, not bought yet
 * - upcoming: still in the future
 */
export type BuySlotStatus = "bought" | "missed" | "today" | "upcoming";

export interface BuySlot {
  date: string;
  status: BuySlotStatus;
}

export interface TwInvestmentProgress {
  holdingId: string;
  slots: BuySlot[];
  /** Distinct dates with a recorded 0050 buy this month (on or off schedule). */
  buyDays: number;
  shares: number;
  /** TWD cash paid for those buys (fees included). */
  amount: number;
}

export interface VooInvestmentProgress {
  holdingId: string;
  /** This month's scheduled (business-day shifted) VOO date. */
  date: string;
  recorded: boolean;
}

export interface InvestmentProgress {
  month: string;
  tw: TwInvestmentProgress | null;
  voo: VooInvestmentProgress | null;
}

/**
 * 本月投資進度: 0050 scheduled days vs recorded buy days, and whether VOO
 * was recorded this month. Returns null before the investment start date or
 * when neither holding exists.
 */
export function monthlyInvestmentProgress(input: {
  holdings: readonly Holding[];
  trades: readonly StockTrade[];
  today: string;
}): InvestmentProgress | null {
  const { holdings, trades, today } = input;
  if (today < INVESTMENT_START_DATE) return null;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const monthKey = today.slice(0, 7);
  const buys = trades.filter(
    (trade) =>
      !trade.deleted_at &&
      trade.action === "buy" &&
      trade.trade_date.startsWith(monthKey) &&
      trade.trade_date >= INVESTMENT_START_DATE,
  );

  let tw: TwInvestmentProgress | null = null;
  const holding0050 = find0050Holding(holdings);
  if (holding0050) {
    const scheduled = [
      ...new Set(
        TW_0050_SCHEDULE.days.map((day) => monthlyTaiwanStockTradingDay(year, month, day)),
      ),
    ].filter((date) => date.startsWith(monthKey) && date >= INVESTMENT_START_DATE);
    const twBuys = buys.filter((trade) => trade.holding_id === holding0050.id);
    const buyDates = new Set(twBuys.map((trade) => trade.trade_date));
    if (scheduled.length > 0 || twBuys.length > 0) {
      tw = {
        holdingId: holding0050.id,
        slots: scheduled.map((date) => ({
          date,
          status: buyDates.has(date)
            ? "bought"
            : date < today
              ? "missed"
              : date === today
                ? "today"
                : "upcoming",
        })),
        buyDays: buyDates.size,
        shares: roundShares(twBuys.reduce((sum, trade) => sum + trade.shares, 0)),
        amount: roundMoney(twBuys.reduce((sum, trade) => sum + trade.total_amount, 0)),
      };
    }
  }

  let voo: VooInvestmentProgress | null = null;
  const vooHoldings = findVooHoldings(holdings);
  if (vooHoldings.length > 0) {
    const ids = new Set(vooHoldings.map((holding) => holding.id));
    const date = monthlyUsBuyDate(year, month, vooScheduleDay(year, month));
    const recorded = buys.some((trade) => ids.has(trade.holding_id));
    if (recorded || date >= INVESTMENT_START_DATE) {
      voo = { holdingId: vooHoldings[0].id, date, recorded };
    }
  }

  if (!tw && !voo) return null;
  return { month: monthKey, tw, voo };
}
