import Dexie from "dexie";
import { roundMoney } from "@/lib/calculator";
import { getClientId } from "@/lib/client-id";
import { getOwnerId } from "@/lib/db/owner";
import { db } from "@/lib/db/schema";
import { formatMoney, isIsoDate } from "@/lib/format";
import {
  computeTradeTotal,
  defaultSettlementDate,
  recomputeStockPosition,
  roundPrice,
  roundShares,
} from "@/lib/stocks";
import type {
  Holding,
  SettlementStatus,
  StockTrade,
  StockTradeAction,
} from "@/lib/types";

function nowIso() {
  return new Date().toISOString();
}

function centsOf(amount: number) {
  return Math.round(amount * 100);
}

function touchMeta() {
  return {
    updated_at: nowIso(),
    client_id: getClientId(),
    sync_status: "pending" as const,
  };
}

export async function listStockTrades(bookId: string): Promise<StockTrade[]> {
  const rows = await db.stock_trades
    .where("[book_id+trade_date]")
    .between([bookId, Dexie.minKey], [bookId, Dexie.maxKey])
    .filter((row) => !row.deleted_at)
    .reverse()
    .toArray();
  return rows.sort(
    (a, b) =>
      b.trade_date.localeCompare(a.trade_date) ||
      b.updated_at.localeCompare(a.updated_at),
  );
}

/**
 * Recompute shares, cost_basis, realized_pnl, and market value (`amount`) on a
 * stock Holding from all its live StockTrade rows. Must be called inside an
 * active rw transaction covering `holdings` and `stock_trades`.
 */
export async function syncStockHoldingFromTrades(
  holdingId: string,
  options: { latestPriceHint?: number } = {},
): Promise<void> {
  const holding = await db.holdings.get(holdingId);
  if (!holding || holding.deleted_at || holding.kind !== "stock") return;
  const trades = await db.stock_trades
    .where("holding_id")
    .equals(holdingId)
    .filter((row) => !row.deleted_at)
    .toArray();
  const nextMarketPrice =
    options.latestPriceHint != null && options.latestPriceHint > 0
      ? roundPrice(options.latestPriceHint)
      : holding.market_price;
  const pos = recomputeStockPosition(
    { ...holding, market_price: nextMarketPrice },
    trades,
  );
  await db.holdings.update(holdingId, {
    shares: pos.shares,
    cost_basis: pos.costBasis,
    market_price: nextMarketPrice ?? (pos.currentPrice > 0 ? pos.currentPrice : null),
    realized_pnl: pos.realizedPnl,
    amount: pos.marketValue,
    ...touchMeta(),
  });
}

async function applyBankDelta(
  bookId: string,
  bankHoldingId: string,
  deltaAmount: number,
): Promise<void> {
  const deltaCents = centsOf(deltaAmount);
  if (deltaCents === 0) return;
  const bank = await db.holdings.get(bankHoldingId);
  if (!bank || bank.deleted_at || bank.book_id !== bookId) {
    throw new Error("找不到要連動的銀行存款");
  }
  if (bank.kind !== "savings") {
    throw new Error("股票交割只能連結活存帳戶，避免動用定存");
  }
  const nextCents = centsOf(bank.amount) + deltaCents;
  if (nextCents < 0) {
    throw new Error(
      `「${bank.name}」餘額不足，目前 ${formatMoney(bank.amount)}`,
    );
  }
  await db.holdings.update(bank.id, {
    amount: nextCents / 100,
    ...touchMeta(),
  });
}

function bankDeltaForTrade(trade: Pick<StockTrade, "action" | "total_amount">): number {
  if (trade.action === "buy") return -roundMoney(trade.total_amount);
  return roundMoney(trade.total_amount);
}

function affectsAvailableCash(
  trade: Pick<StockTrade, "action" | "settlement_status">,
): boolean {
  // Reserve buys as soon as they are recorded. Sale proceeds are unavailable
  // until settlement, so only settled sells change the spendable balance.
  return trade.action === "buy" || trade.settlement_status === "settled";
}

export async function createStockTrade(
  bookId: string,
  input: {
    holding_id: string;
    bank_holding_id?: string | null;
    action: StockTradeAction;
    trade_date: string;
    settlement_date?: string | null;
    settlement_status?: SettlementStatus;
    shares: number;
    price: number;
    fee?: number;
    tax?: number;
    total_amount?: number;
    source_tx_id?: string | null;
    note?: string;
  },
): Promise<StockTrade> {
  if (!isIsoDate(input.trade_date)) {
    throw new Error("請選擇成交／配息日期");
  }
  const stock = await db.holdings.get(input.holding_id);
  if (!stock || stock.deleted_at || stock.book_id !== bookId || stock.kind !== "stock") {
    throw new Error("找不到這檔股票");
  }

  const shares = input.action === "dividend" ? roundShares(Math.max(0, input.shares)) : roundShares(input.shares);
  const price = roundPrice(Math.max(0, input.price));
  const fee = roundMoney(Math.max(0, input.fee ?? 0));
  const tax = input.action === "sell" ? roundMoney(Math.max(0, input.tax ?? 0)) : 0;

  if (input.action !== "dividend" && (shares <= 0 || price <= 0)) {
    throw new Error("請輸入大於 0 的股數與成交單價");
  }

  const total_amount =
    input.total_amount != null && input.total_amount > 0
      ? roundMoney(input.total_amount)
      : computeTradeTotal({
          action: input.action,
          shares,
          price,
          fee,
          tax,
          dividendAmount: price,
        });
  if (total_amount <= 0) {
    throw new Error("金額需大於 0");
  }

  const settlement_status: SettlementStatus =
    input.action === "dividend" ? "settled" : (input.settlement_status ?? "settled");
  const settlement_date =
    input.action === "dividend"
      ? input.trade_date
      : input.settlement_date && isIsoDate(input.settlement_date)
        ? input.settlement_date
        : defaultSettlementDate(input.trade_date);

  const bankHoldingId = input.bank_holding_id || null;
  if (settlement_status === "settled" && !bankHoldingId && !input.source_tx_id) {
    // Allow unlinked manual historical entries, or require only if user chose one.
  }

  const trade: StockTrade = {
    id: crypto.randomUUID(),
    user_id: getOwnerId(),
    book_id: bookId,
    holding_id: input.holding_id,
    bank_holding_id: bankHoldingId,
    action: input.action,
    trade_date: input.trade_date,
    settlement_date,
    settlement_status,
    shares,
    price,
    fee,
    tax,
    total_amount,
    source_tx_id: input.source_tx_id ?? null,
    note: input.note?.trim() ?? "",
    updated_at: nowIso(),
    deleted_at: null,
    client_id: getClientId(),
    sync_status: "pending",
  };

  await db.transaction("rw", db.stock_trades, db.holdings, db.transactions, async () => {
    if (trade.source_tx_id) {
      const source = await db.transactions.get(trade.source_tx_id);
      if (
        !source || source.deleted_at || source.book_id !== bookId ||
        source.type !== "invest" || source.target_holding_id !== trade.holding_id
      ) {
        throw new Error("找不到對應的定期定額入帳");
      }
      const alreadyRecorded = await db.stock_trades
        .filter((row) => row.source_tx_id === trade.source_tx_id && !row.deleted_at)
        .first();
      if (alreadyRecorded) throw new Error("這筆定期定額已記入成交股數");
    }
    if (trade.action === "sell") {
      const existingTrades = await db.stock_trades
        .where("holding_id")
        .equals(trade.holding_id)
        .filter((row) => !row.deleted_at)
        .toArray();
      const pos = recomputeStockPosition(stock, existingTrades);
      if (trade.shares > pos.shares + 0.0001) {
        throw new Error(`賣出股數不可超過目前持股（目前 ${pos.shares} 股）`);
      }
    }

    if (trade.bank_holding_id && !trade.source_tx_id && affectsAvailableCash(trade)) {
      await applyBankDelta(bookId, trade.bank_holding_id, bankDeltaForTrade(trade));
    }

    await db.stock_trades.add(trade);
    await syncStockHoldingFromTrades(trade.holding_id, {
      latestPriceHint: trade.action !== "dividend" ? trade.price : undefined,
    });
  });

  return trade;
}

/** Settle a pending T+2 trade, moving the bank holding balance now. */
export async function settleStockTrade(
  tradeId: string,
  bankHoldingIdOverride?: string,
): Promise<void> {
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    const trade = await db.stock_trades.get(tradeId);
    if (!trade || trade.deleted_at) {
      throw new Error("找不到這筆交易");
    }
    if (trade.settlement_status === "settled") return;
    const bankId = bankHoldingIdOverride || trade.bank_holding_id;
    if (!bankId && !trade.source_tx_id) {
      throw new Error("請先選擇要扣款／入帳的銀行存款");
    }
    if (
      !trade.source_tx_id &&
      bankId &&
      trade.action !== "buy" &&
      bankDeltaForTrade(trade) !== 0
    ) {
      await applyBankDelta(trade.book_id, bankId, bankDeltaForTrade(trade));
    }
    await db.stock_trades.update(tradeId, {
      bank_holding_id: trade.source_tx_id ? null : bankId,
      settlement_status: "settled",
      ...touchMeta(),
    });
  });
}

export async function updateStockMarketPrice(
  holdingId: string,
  marketPrice: number,
): Promise<void> {
  const safePrice = roundPrice(marketPrice);
  if (!Number.isFinite(safePrice) || safePrice <= 0) {
    throw new Error("請輸入大於 0 的股價");
  }
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    await syncStockHoldingFromTrades(holdingId, { latestPriceHint: safePrice });
  });
}

export async function updateStockTradeFeeAndPrice(
  tradeId: string,
  patch: {
    shares?: number;
    price?: number;
    fee?: number;
    tax?: number;
    note?: string;
    trade_date?: string;
    settlement_date?: string | null;
  },
): Promise<void> {
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    const existing = await db.stock_trades.get(tradeId);
    if (!existing || existing.deleted_at) return;
    const shares =
      patch.shares !== undefined ? roundShares(patch.shares) : existing.shares;
    const price =
      patch.price !== undefined ? roundPrice(patch.price) : existing.price;
    const fee =
      patch.fee !== undefined ? roundMoney(Math.max(0, patch.fee)) : existing.fee;
    const tax =
      existing.action === "sell"
        ? patch.tax !== undefined
          ? roundMoney(Math.max(0, patch.tax))
          : existing.tax
        : 0;
    const nextTotal = computeTradeTotal({
      action: existing.action,
      shares,
      price,
      fee,
      tax,
      dividendAmount: price,
    });
    const oldDelta =
      affectsAvailableCash(existing) &&
      existing.bank_holding_id &&
      !existing.source_tx_id
        ? bankDeltaForTrade(existing)
        : 0;
    const newDelta =
      affectsAvailableCash(existing) &&
      existing.bank_holding_id &&
      !existing.source_tx_id
        ? bankDeltaForTrade({ action: existing.action, total_amount: nextTotal })
        : 0;
    const diff = roundMoney(newDelta - oldDelta);
    if (diff !== 0 && existing.bank_holding_id) {
      await applyBankDelta(existing.book_id, existing.bank_holding_id, diff);
    }
    await db.stock_trades.update(tradeId, {
      shares,
      price,
      fee,
      tax,
      total_amount: nextTotal,
      note: patch.note !== undefined ? patch.note.trim() : existing.note,
      trade_date:
        patch.trade_date && isIsoDate(patch.trade_date)
          ? patch.trade_date
          : existing.trade_date,
      settlement_date:
        patch.settlement_date !== undefined
          ? patch.settlement_date
          : existing.settlement_date,
      ...touchMeta(),
    });
    await syncStockHoldingFromTrades(existing.holding_id);
  });
}

export async function softDeleteStockTrade(tradeId: string): Promise<void> {
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    const existing = await db.stock_trades.get(tradeId);
    if (!existing || existing.deleted_at) return;
    if (
      affectsAvailableCash(existing) &&
      existing.bank_holding_id &&
      !existing.source_tx_id
    ) {
      const bank = await db.holdings.get(existing.bank_holding_id);
      if (bank && !bank.deleted_at && bank.book_id === existing.book_id) {
        const reverseDelta = -bankDeltaForTrade(existing);
        const nextCents = Math.max(0, centsOf(bank.amount) + centsOf(reverseDelta));
        await db.holdings.update(bank.id, {
          amount: nextCents / 100,
          ...touchMeta(),
        });
      }
    }
    const stamp = nowIso();
    await db.stock_trades.update(tradeId, {
      deleted_at: stamp,
      updated_at: stamp,
      client_id: getClientId(),
      sync_status: "pending",
    });
    const remaining = await db.stock_trades
      .where("holding_id")
      .equals(existing.holding_id)
      .filter((row) => !row.deleted_at)
      .count();
    if (remaining === 0) {
      const holding = await db.holdings.get(existing.holding_id);
      if (holding && !holding.deleted_at) {
        await db.holdings.update(holding.id, {
          amount: 0,
          shares: 0,
          cost_basis: 0,
          realized_pnl: 0,
          ...touchMeta(),
        });
      }
    } else {
      await syncStockHoldingFromTrades(existing.holding_id);
    }
  });
}

export async function createStockHolding(
  bookId: string,
  input: {
    name: string;
    ticker: string;
    institution?: string;
    market_price?: number | null;
    note?: string;
    color?: string;
  },
): Promise<Holding> {
  const maxSort = await db.holdings.where("book_id").equals(bookId).count();
  const ticker = input.ticker.trim().toUpperCase();
  const name = input.name.trim() || ticker;
  const holding: Holding = {
    id: crypto.randomUUID(),
    user_id: getOwnerId(),
    book_id: bookId,
    name,
    kind: "stock",
    institution: input.institution?.trim() ?? "",
    amount: 0,
    annual_rate: 0,
    compounding: "none",
    start_date: nowIso().slice(0, 10),
    maturity_date: null,
    note: input.note?.trim() ?? "",
    color: input.color ?? "#2563eb",
    icon: "chart",
    sort_order: maxSort,
    ticker,
    shares: 0,
    cost_basis: 0,
    market_price: input.market_price ?? null,
    realized_pnl: 0,
    updated_at: nowIso(),
    deleted_at: null,
    client_id: getClientId(),
    sync_status: "pending",
  };
  await db.holdings.add(holding);
  return holding;
}
