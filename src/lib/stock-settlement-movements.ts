import { formatMoney } from "@/lib/format";
import type { Holding, SettlementStatus, StockTrade } from "@/lib/types";
import { INVESTMENT_START_DATE } from "@/lib/taiwan-business-day";

export type StockSettlementMovement = {
  id: string;
  date: string;
  title: string;
  detail: string;
  amount: number;
  direction: "in" | "out";
  trades: StockTrade[];
  stockName: string;
  bankName: string;
  quoteCurrency: "TWD" | "USD";
};

/** Where the money is counted, since it is not part of 收入／支出. */
export function movementNote(movement: Pick<StockSettlementMovement, "trades">): string {
  return movement.trades.every((trade) => trade.action === "dividend")
    ? "算在股票的股利，不算收入"
    : "資金異動，不計入收支";
}

/** Group trades that settle together for the same stock and bank account. */
export function groupStockSettlementTrades(
  trades: StockTrade[],
  holdings: Holding[],
  status?: SettlementStatus,
): StockSettlementMovement[] {
  const holdingById = new Map(holdings.map((holding) => [holding.id, holding]));
  const groups = new Map<string, StockSettlementMovement & { net: number; buyAmount: number; sellAmount: number }>();

  for (const trade of trades) {
    const date = trade.settlement_date ?? trade.trade_date;
    const bankId = trade.bank_holding_id;
    if (
      trade.deleted_at ||
      trade.source_tx_id ||
      !bankId ||
      (status && trade.settlement_status !== status) ||
      date < INVESTMENT_START_DATE
    ) continue;

    const stock = holdingById.get(trade.holding_id);
    const bank = holdingById.get(bankId);
    const stockName = stock?.ticker || stock?.name || "股票";
    const bankName = bank?.name || "存款";
    // Keep dividends separate from buy/sell netting even when they settle on the same day.
    const kind = trade.action === "dividend" ? "dividend" : "trade";
    const id = `stock-settlement-${date}-${bankId}-${trade.holding_id}-${kind}`;
    const group = groups.get(id) ?? {
      id,
      date,
      title: `${stockName} 交割入帳`,
      detail: "",
      amount: 0,
      direction: "in",
      trades: [],
      stockName,
      bankName,
      quoteCurrency: stock?.market === "US" ? "USD" : "TWD",
      net: 0,
      buyAmount: 0,
      sellAmount: 0,
    };
    group.trades.push(trade);
    if (trade.action === "buy") {
      group.net -= trade.total_amount;
      group.buyAmount += trade.total_amount;
    } else {
      group.net += trade.total_amount;
      if (trade.action === "sell") group.sellAmount += trade.total_amount;
    }
    groups.set(id, group);
  }

  return [...groups.values()]
    .map((group) => {
      const net = Math.round((group.net + Number.EPSILON) * 100) / 100;
      const hasBuy = group.trades.some((trade) => trade.action === "buy");
      const hasSell = group.trades.some((trade) => trade.action === "sell");
      const isDividend = group.trades.every((trade) => trade.action === "dividend");
      const title = isDividend
        ? `${group.stockName} 股利入帳`
        : hasBuy && hasSell
          ? `${group.stockName} 買賣交割淨額`
          : hasBuy
            ? `${group.stockName} 買進交割`
            : `${group.stockName} 賣出入帳`;
      const parts = [
        group.buyAmount > 0 ? `買進 ${formatMoney(group.buyAmount, "TWD")}` : "",
        group.sellAmount > 0 ? `賣出 ${formatMoney(group.sellAmount, "TWD")}` : "",
      ].filter(Boolean);
      const detail = isDividend
        ? `入 ${group.bankName}`
        : net > 0
          ? `${group.bankName} 淨入帳${parts.length ? ` · ${parts.join(" · ")}` : ""}`
          : net < 0
            ? `從 ${group.bankName} 淨扣款${parts.length ? ` · ${parts.join(" · ")}` : ""}`
            : `${group.bankName} 買賣相抵`;
      return {
        id: group.id,
        date: group.date,
        title,
        detail,
        amount: Math.abs(net),
        direction: net < 0 ? "out" as const : "in" as const,
        trades: group.trades.sort((a, b) => a.trade_date.localeCompare(b.trade_date)),
        stockName: group.stockName,
        bankName: group.bankName,
        quoteCurrency: group.quoteCurrency,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Settled cash movements only; linked recurring rows already appear in the ledger. */
export function listStockSettlementMovements(
  trades: StockTrade[],
  holdings: Holding[],
  date?: string,
): StockSettlementMovement[] {
  return groupStockSettlementTrades(trades, holdings, "settled")
    .filter((movement) => !date || movement.date === date);
}
