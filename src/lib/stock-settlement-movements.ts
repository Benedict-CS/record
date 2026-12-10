import type { Holding, StockTrade } from "@/lib/types";
import { INVESTMENT_START_DATE } from "@/lib/taiwan-business-day";

export type StockSettlementMovement = {
  id: string;
  date: string;
  title: string;
  detail: string;
  amount: number;
  direction: "in" | "out";
  trade: StockTrade;
  stockName: string;
  bankName: string;
  quoteCurrency: "TWD" | "USD";
};

/** Settled cash movements only; linked recurring rows already appear as ledger transactions. */
export function listStockSettlementMovements(
  trades: StockTrade[],
  holdings: Holding[],
  date?: string,
): StockSettlementMovement[] {
  const holdingById = new Map(holdings.map((holding) => [holding.id, holding]));
  return trades
    .filter((trade) => {
      const movementDate = trade.settlement_date ?? trade.trade_date;
      return trade.settlement_status === "settled" &&
        !trade.source_tx_id &&
        Boolean(trade.bank_holding_id) &&
        movementDate >= INVESTMENT_START_DATE &&
        (!date || movementDate === date);
    })
    .map((trade) => {
      const movementDate = trade.settlement_date ?? trade.trade_date;
      const stock = holdingById.get(trade.holding_id);
      const bank = trade.bank_holding_id ? holdingById.get(trade.bank_holding_id) : undefined;
      const stockName = stock?.ticker || stock?.name || "股票";
      const bankName = bank?.name || "存款";
      const action = trade.action === "buy" ? "買進交割" : trade.action === "sell" ? "賣出入帳" : "股利入帳";
      return {
        id: trade.id,
        date: movementDate,
        title: `${stockName} ${action}`,
        detail: trade.action === "buy" ? `從 ${bankName} 扣款` : `入 ${bankName}`,
        amount: trade.total_amount,
        direction: trade.action === "buy" ? "out" as const : "in" as const,
        trade,
        stockName,
        bankName,
        quoteCurrency: stock?.market === "US" ? "USD" as const : "TWD" as const,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.trade.trade_date.localeCompare(a.trade.trade_date));
}
