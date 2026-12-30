import Dexie from "dexie";
import { roundMoney } from "@/lib/calculator";
import { getClientId } from "@/lib/client-id";
import { getOwnerId } from "@/lib/db/owner";
import { db } from "@/lib/db/schema";
import { pullBeforeAutoWrites } from "@/lib/sync/engine";
import { formatMoney, isIsoDate, todayLocal } from "@/lib/format";
import {
  computeTradeTotal,
  defaultSettlementDate,
  dueStockSettlements,
  findOversoldSell,
  openContributions,
  recomputeStockPosition,
  roundPrice,
  roundStockPrice,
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
    .toArray();
  // Filtered here: Dexie's filter() would walk the trades row by row.
  return rows.filter((row) => !row.deleted_at).reverse().sort(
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
  options: { latestPriceHint?: number; unpricedContributionHint?: number } = {},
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
      ? roundStockPrice(options.latestPriceHint)
      : holding.market_price;
  const book = await db.books.get(holding.book_id);
  const fxRate = book?.stock_usd_twd_rate ?? 0;
  const pos = recomputeStockPosition(
    { ...holding, market_price: nextMarketPrice },
    trades,
    fxRate,
  );
  const amount = options.unpricedContributionHint == null
    ? pos.marketValue
    : roundMoney(pos.marketValue - pos.unpricedContribution + Math.max(0, options.unpricedContributionHint));
  await db.holdings.update(holdingId, {
    shares: pos.shares,
    cost_basis: pos.costBasis,
    native_cost_basis: pos.nativeCostBasis,
    market_price: nextMarketPrice ?? (pos.currentPrice > 0 ? pos.currentPrice : null),
    realized_pnl: pos.realizedPnl,
    amount,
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
  // Pending trades are reserved in the liquidity summary. Move the bank balance
  // only when T+2 is marked settled.
  return trade.settlement_status === "settled";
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
    native_amount?: number;
    native_fee?: number;
    native_tax?: number;
    fx_rate?: number | null;
    fee_twd?: number;
    tax_twd?: number;
    funded_by_dividend?: boolean;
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
  if (stock.market !== "US" && !Number.isInteger(shares)) {
    throw new Error("台股股數請輸入整數；美股才支援小數股數");
  }
  const price = roundStockPrice(Math.max(0, input.price));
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
  const tradeFx = stock.market === "US" ? Math.max(0, input.fx_rate ?? 0) : 1;
  const feeTwd = roundMoney(input.fee_twd ?? (stock.market === "US" ? fee * tradeFx : fee));
  const taxTwd = roundMoney(input.tax_twd ?? (stock.market === "US" ? tax * tradeFx : tax));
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
    native_amount: Math.max(0, input.native_amount ?? (input.action === "dividend" ? price : shares * price)),
    native_fee: Math.max(0, input.native_fee ?? fee),
    native_tax: Math.max(0, input.native_tax ?? tax),
    fx_rate: stock.market === "US" ? tradeFx || null : 1,
    fee_twd: feeTwd,
    tax_twd: taxTwd,
    funded_by_dividend: input.funded_by_dividend ?? false,
    updated_at: nowIso(),
    deleted_at: null,
    client_id: getClientId(),
    sync_status: "pending",
  };

  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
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
    const existingTrades = await db.stock_trades
        .where("holding_id")
        .equals(trade.holding_id)
        .filter((row) => !row.deleted_at)
        .toArray();
    const book = await db.books.get(bookId);
    // Read again: another save may have changed the value since the check above.
    const current = await db.holdings.get(trade.holding_id);
    if (!current || current.deleted_at) throw new Error("找不到這檔股票");
    const before = recomputeStockPosition(current, existingTrades, book?.stock_usd_twd_rate ?? 0);
    if (trade.action === "sell") {
      const pos = before;
      if (trade.shares > pos.shares + 0.0001) {
        throw new Error(`賣出股數不可超過目前持股（目前 ${pos.shares} 股）`);
      }
      // A back-dated sell also has to fit the shares held on its own date.
      const withSell = [...existingTrades, { ...trade, shares: Math.min(trade.shares, pos.shares) }];
      if (findOversoldSell(withSell) && !findOversoldSell(existingTrades)) {
        throw new Error("這個成交日的持股不夠賣出，請檢查日期或先補記買進");
      }
    }
    const unpricedBefore = existingTrades.length > 0
      ? await unfilledCash(current, existingTrades, book?.stock_usd_twd_rate ?? 0)
      : await contributionsWithoutTrades(current);

    if (trade.bank_holding_id && !trade.source_tx_id && affectsAvailableCash(trade)) {
      await applyBankDelta(bookId, trade.bank_holding_id, bankDeltaForTrade(trade));
    }

    await db.stock_trades.add(trade);
    await syncStockHoldingFromTrades(trade.holding_id, {
      // A DCA fill-in turns that much unpriced contribution into shares.
      unpricedContributionHint: trade.source_tx_id
        ? Math.max(0, unpricedBefore - trade.total_amount)
        : unpricedBefore,
    });
  });

  return trade;
}

/**
 * Monthly contributions sitting in a stock that has no trades yet. The position
 * math reports none then (the stored value may have been typed in by hand), so
 * the first trade would wipe out every contribution it does not fill in.
 */
async function contributionsWithoutTrades(holding: Holding): Promise<number> {
  return Math.min(Math.max(0, holding.amount), await openContributionsOf(holding.id, []));
}

async function openContributionsOf(holdingId: string, trades: readonly StockTrade[]): Promise<number> {
  const rows = await db.transactions
    .where("type")
    .equals("invest")
    .filter((row) => !row.deleted_at && row.target_holding_id === holdingId)
    .toArray();
  return openContributions(holdingId, trades, rows);
}

/**
 * Cash in a stock with trades whose shares are not filled in yet, to carry over
 * a rewrite of its amount. A stored amount that is too high for another reason
 * must not be taken for cash, or it would stay in the total for good.
 */
async function unfilledCash(
  holding: Holding,
  trades: readonly StockTrade[],
  usdTwdRate: number,
): Promise<number> {
  const guess = recomputeStockPosition(holding, trades, usdTwdRate).unpricedContribution;
  return guess > 0 ? Math.min(guess, await openContributionsOf(holding.id, trades)) : 0;
}

/** Settle a pending T+2 trade, moving the bank holding balance now. */
export async function settleStockTrade(
  tradeId: string,
  bankHoldingIdOverride?: string,
): Promise<void> {
  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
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

/**
 * Attach a funding bank to a pending trade without moving money yet; the
 * auto-settlement on the settlement date then debits/credits that bank.
 */
export async function assignStockTradeBank(
  tradeId: string,
  bankHoldingId: string,
): Promise<void> {
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    const trade = await db.stock_trades.get(tradeId);
    if (!trade || trade.deleted_at) throw new Error("找不到這筆交易");
    if (trade.settlement_status === "settled") return;
    const bank = await db.holdings.get(bankHoldingId);
    if (!bank || bank.deleted_at || bank.book_id !== trade.book_id || bank.kind !== "savings") {
      throw new Error("請選擇活存帳戶作為交割存款");
    }
    await db.stock_trades.update(tradeId, {
      bank_holding_id: bankHoldingId,
      ...touchMeta(),
    });
  });
}

/** Settle every pending trade whose settlement date is today or earlier. */
export async function settleDueStockTrades(
  bookId: string,
  today: string,
): Promise<number> {
  const due = await listDueStockSettlements(bookId, today);
  await pullBeforeAutoWrites(due.map((trade) => `trade:${trade.id}`));
  let settled = 0;
  // Read again: the pull may show another device has settled them already.
  for (const trade of due.length === 0 ? [] : await listDueStockSettlements(bookId, today)) {
    try {
      await settleStockTrade(trade.id);
      settled += 1;
    } catch {
      // Leave it pending; the user can still settle or edit it manually.
    }
  }
  return settled;
}

/** Pending trades the automatic settlement would move money for now. */
async function listDueStockSettlements(
  bookId: string,
  today: string,
): Promise<StockTrade[]> {
  const trades = await db.stock_trades.where("book_id").equals(bookId).toArray();
  const usHoldingIds = new Set(
    (await db.holdings.where("book_id").equals(bookId).toArray())
      .filter((holding) => holding.kind === "stock" && holding.market === "US")
      .map((holding) => holding.id),
  );
  return dueStockSettlements(trades, today, usHoldingIds);
}

/** Undo a settlement: restore the pre-settlement bank balance and keep the trade on record. */
export async function unsettleStockTrade(tradeId: string): Promise<void> {
  await db.transaction("rw", db.stock_trades, db.holdings, async () => {
    const trade = await db.stock_trades.get(tradeId);
    if (!trade || trade.deleted_at) throw new Error("找不到這筆交易");
    if (trade.action === "dividend") throw new Error("股利沒有交割狀態");
    if (trade.settlement_status === "pending") return;
    if (!trade.source_tx_id && trade.bank_holding_id) {
      await applyBankDelta(trade.book_id, trade.bank_holding_id, -bankDeltaForTrade(trade));
    }
    await db.stock_trades.update(tradeId, {
      settlement_status: "pending",
      ...touchMeta(),
    });
  });
}

/**
 * 複委託: the bank has deducted (or credited) the real TWD amount. Replace the
 * 圈存／預估 amount with it, derive the actual USD/TWD rate, and settle so the
 * funding bank moves by exactly that amount.
 */
export async function confirmUsStockTrade(
  tradeId: string,
  actualTwd: number,
  bankHoldingId?: string,
): Promise<void> {
  const actual = roundMoney(actualTwd);
  if (!Number.isFinite(actual) || actual <= 0) {
    throw new Error("請輸入實際扣款／入帳的台幣金額");
  }
  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
    const trade = await db.stock_trades.get(tradeId);
    if (!trade || trade.deleted_at) throw new Error("找不到這筆交易");
    if (trade.settlement_status === "settled") return;
    const bankId = bankHoldingId || trade.bank_holding_id;
    if (!bankId && !trade.source_tx_id) {
      throw new Error("請先選擇要扣款／入帳的銀行存款");
    }
    const holdingBefore = await db.holdings.get(trade.holding_id);
    const bookBefore = holdingBefore ? await db.books.get(holdingBefore.book_id) : undefined;
    const rowsBefore = await db.stock_trades.where("holding_id").equals(trade.holding_id).filter((row) => !row.deleted_at).toArray();
    // Measured before total_amount changes, or the estimate gap reads as unpriced cash.
    const unpricedBefore = holdingBefore
      ? await unfilledCash(holdingBefore, rowsBefore, bookBefore?.stock_usd_twd_rate ?? 0)
      : 0;
    const nativeAmount = Math.max(0, trade.native_amount ?? trade.shares * trade.price);
    const nativeFee = Math.max(0, trade.native_fee ?? trade.fee);
    const nativeTax = Math.max(0, trade.native_tax ?? trade.tax);
    const nativeNet = trade.action === "buy"
      ? nativeAmount + nativeFee
      : Math.max(0, nativeAmount - nativeFee - nativeTax);
    const fx = nativeNet > 0 ? Math.round((actual / nativeNet) * 1_000_000) / 1_000_000 : null;
    await db.stock_trades.update(tradeId, {
      total_amount: actual,
      fx_rate: fx,
      fee_twd: roundMoney(nativeFee * (fx ?? 0)),
      tax_twd: roundMoney(nativeTax * (fx ?? 0)),
      ...touchMeta(),
    });
    await settleStockTrade(tradeId, bankId ?? undefined);
    if (holdingBefore) {
      await syncStockHoldingFromTrades(holdingBefore.id, { unpricedContributionHint: unpricedBefore });
    }
  });
}

/**
 * Bring stored stock fields (shares / cost_basis / realized_pnl) in line with
 * the current cost method. Only writes holdings whose numbers changed, so it
 * is a no-op (and no sync traffic) once everything matches.
 */
export async function resyncStockHoldings(bookId: string): Promise<number> {
  return db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
    const book = await db.books.get(bookId);
    const rate = book?.stock_usd_twd_rate ?? 0;
    const stocks = await db.holdings
      .where("book_id")
      .equals(bookId)
      .filter((row) => row.kind === "stock" && !row.deleted_at)
      .toArray();
    let changed = 0;
    for (const holding of stocks) {
      const rows = await db.stock_trades.where("holding_id").equals(holding.id).filter((row) => !row.deleted_at).toArray();
      if (rows.length === 0) continue;
      const pos = recomputeStockPosition(holding, rows, rate);
      const same =
        Math.abs((holding.cost_basis ?? 0) - pos.costBasis) < 0.01 &&
        Math.abs((holding.realized_pnl ?? 0) - pos.realizedPnl) < 0.01 &&
        // holdings.shares keeps 4 decimals in Postgres (trades keep 5): 0.93075 is stored as 0.9308.
        Math.abs((holding.shares ?? 0) - pos.shares) < 0.0001;
      if (same) continue;
      await syncStockHoldingFromTrades(holding.id, {
        unpricedContributionHint: await unfilledCash(holding, rows, rate),
      });
      changed += 1;
    }
    return changed;
  });
}

export async function updateStockMarketPrice(
  holdingId: string,
  marketPrice: number,
): Promise<void> {
  const safePrice = roundStockPrice(marketPrice);
  if (!Number.isFinite(safePrice) || safePrice <= 0) {
    throw new Error("請輸入大於 0 的股價");
  }
  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
    const holding = await db.holdings.get(holdingId);
    if (!holding) return;
    // Another device may have stored this close since the caller looked.
    if (Math.abs((holding.market_price ?? 0) - safePrice) < 0.005) return;
    const trades = await db.stock_trades.where("holding_id").equals(holdingId).filter((row) => !row.deleted_at).toArray();
    const book = await db.books.get(holding.book_id);
    await syncStockHoldingFromTrades(holdingId, {
      latestPriceHint: safePrice,
      unpricedContributionHint: await unfilledCash(holding, trades, book?.stock_usd_twd_rate ?? 0),
    });
  });
}

/** Persist a shared US reference rate and refresh every US holding's TWD market value. */
export async function updateStockUsdTwdRate(bookId: string, rate: number): Promise<void> {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("請輸入有效的 USD/TWD 匯率");
  await db.transaction("rw", db.books, db.holdings, db.stock_trades, db.transactions, async () => {
    const book = await db.books.get(bookId);
    if (!book || book.deleted_at) throw new Error("找不到目前帳本");
    await db.books.update(bookId, {
      stock_usd_twd_rate: Math.round(rate * 1_000_000) / 1_000_000,
      ...touchMeta(),
    });
    const usHoldings = await db.holdings.where("book_id").equals(bookId)
      .filter((row) => row.kind === "stock" && row.market === "US" && !row.deleted_at)
      .toArray();
    for (const holding of usHoldings) {
      const trades = await db.stock_trades.where("holding_id").equals(holding.id).filter((row) => !row.deleted_at).toArray();
      await syncStockHoldingFromTrades(holding.id, {
        unpricedContributionHint: await unfilledCash(holding, trades, book.stock_usd_twd_rate ?? 0),
      });
    }
  });
}

export async function updateStockTradeFeeAndPrice(
  tradeId: string,
  patch: {
    shares?: number;
    price?: number;
    fee?: number;
    tax?: number;
    fee_twd?: number;
    tax_twd?: number;
    total_amount?: number;
    native_amount?: number;
    native_fee?: number;
    native_tax?: number;
    fx_rate?: number | null;
    funded_by_dividend?: boolean;
    settlement_status?: SettlementStatus;
    note?: string;
    trade_date?: string;
    settlement_date?: string | null;
  },
): Promise<void> {
  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
    const existing = await db.stock_trades.get(tradeId);
    if (!existing || existing.deleted_at) return;
    const existingHolding = await db.holdings.get(existing.holding_id);
    const existingBook = existingHolding ? await db.books.get(existingHolding.book_id) : undefined;
    const oldTrades = await db.stock_trades.where("holding_id").equals(existing.holding_id).filter((row) => !row.deleted_at).toArray();
    const unpricedContribution = existingHolding ? await unfilledCash(existingHolding, oldTrades, existingBook?.stock_usd_twd_rate ?? 0) : 0;
    const shares =
      patch.shares !== undefined ? roundShares(patch.shares) : existing.shares;
    const price =
      patch.price !== undefined ? roundStockPrice(patch.price) : existing.price;
    const fee =
      patch.fee !== undefined ? roundMoney(Math.max(0, patch.fee)) : existing.fee;
    const tax =
      existing.action === "sell"
        ? patch.tax !== undefined
          ? roundMoney(Math.max(0, patch.tax))
          : existing.tax
        : 0;
    const settlementStatus = patch.settlement_status ?? existing.settlement_status;
    if (existing.action === "sell" && existingHolding) {
      const positionBefore = recomputeStockPosition(existingHolding, oldTrades, existingBook?.stock_usd_twd_rate ?? 0);
      const maxSellShares = positionBefore.shares + existing.shares;
      if (shares > maxSellShares + 0.000001) {
        throw new Error(`賣出股數不可超過可持有股數（最多 ${maxSellShares} 股）`);
      }
    }
    if (existing.source_tx_id) {
      const source = await db.transactions.get(existing.source_tx_id);
      if (!source || source.deleted_at || nextTradeAmountWouldExceedSource(source.amount, patch.total_amount ?? existing.total_amount)) {
        throw new Error("修正後金額不可超過原定期定額轉入金額");
      }
    }
    const nextTotal = patch.total_amount != null
      ? roundMoney(Math.max(0, patch.total_amount))
      : computeTradeTotal({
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
    const nextTrade = { ...existing, action: existing.action, total_amount: nextTotal, settlement_status: settlementStatus };
    const newDelta =
      affectsAvailableCash(nextTrade) &&
      existing.bank_holding_id &&
      !existing.source_tx_id
        ? bankDeltaForTrade(nextTrade)
        : 0;
    const nextTradeDate = patch.trade_date && isIsoDate(patch.trade_date) ? patch.trade_date : existing.trade_date;
    const oversold = findOversoldSell(
      oldTrades.map((row) => (row.id === existing.id ? { ...row, shares, trade_date: nextTradeDate } : row)),
    );
    if (oversold) {
      throw new Error(`這樣改會讓 ${oversold.trade_date} 的賣出超過當時持股，請先調整那筆賣出`);
    }
    const diff = roundMoney(newDelta - oldDelta);
    if (diff !== 0 && existing.bank_holding_id) {
      await applyBankDelta(existing.book_id, existing.bank_holding_id, diff);
    }
    await db.stock_trades.update(tradeId, {
      shares,
      price,
      fee,
      tax,
      fee_twd: patch.fee_twd ?? (existingHolding?.market === "US" ? roundMoney(fee * (patch.fx_rate ?? existing.fx_rate ?? 0)) : fee),
      tax_twd: patch.tax_twd ?? (existingHolding?.market === "US" ? roundMoney(tax * (patch.fx_rate ?? existing.fx_rate ?? 0)) : tax),
      native_amount: patch.native_amount ?? (existing.action === "dividend" ? existing.native_amount : roundPrice(shares * price)),
      native_fee: patch.native_fee ?? fee,
      native_tax: patch.native_tax ?? tax,
      fx_rate: patch.fx_rate !== undefined ? patch.fx_rate : existing.fx_rate,
      funded_by_dividend: patch.funded_by_dividend ?? existing.funded_by_dividend ?? false,
      settlement_status: settlementStatus,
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
    // A DCA fill-in's amount is converted contribution: keep the remainder unpriced.
    const hint = existing.source_tx_id
      ? Math.max(0, unpricedContribution - (nextTotal - existing.total_amount))
      : unpricedContribution;
    await syncStockHoldingFromTrades(existing.holding_id, { unpricedContributionHint: hint });
  });
}

function nextTradeAmountWouldExceedSource(sourceAmount: number, tradeAmount: number) {
  return tradeAmount > sourceAmount + 0.01;
}

export async function softDeleteStockTrade(tradeId: string): Promise<void> {
  await db.transaction("rw", db.books, db.stock_trades, db.holdings, db.transactions, async () => {
    const existing = await db.stock_trades.get(tradeId);
    if (!existing || existing.deleted_at) return;
    const existingHolding = await db.holdings.get(existing.holding_id);
    const existingBook = existingHolding ? await db.books.get(existingHolding.book_id) : undefined;
    const oldTrades = await db.stock_trades.where("holding_id").equals(existing.holding_id).filter((row) => !row.deleted_at).toArray();
    const priorUnpriced = existingHolding ? await unfilledCash(existingHolding, oldTrades, existingBook?.stock_usd_twd_rate ?? 0) : 0;
    // Deleting a DCA fill-in turns its shares back into unpriced contribution.
    const unpricedContribution = existing.source_tx_id ? priorUnpriced + existing.total_amount : priorUnpriced;
    if (existing.action === "buy") {
      const oversold = findOversoldSell(oldTrades.filter((row) => row.id !== existing.id));
      if (oversold) {
        throw new Error(`刪掉這筆買進會讓 ${oversold.trade_date} 的賣出超過持股，請先刪除或修改那筆賣出`);
      }
    }
    if (
      affectsAvailableCash(existing) &&
      existing.bank_holding_id &&
      !existing.source_tx_id
    ) {
      const bank = await db.holdings.get(existing.bank_holding_id);
      if (bank && !bank.deleted_at && bank.book_id === existing.book_id) {
        const reverseDelta = -bankDeltaForTrade(existing);
        const nextCents = centsOf(bank.amount) + centsOf(reverseDelta);
        if (nextCents < 0) {
          throw new Error(
            `「${bank.name}」餘額不足，無法收回這筆入帳，目前 ${formatMoney(bank.amount)}`,
          );
        }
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
          amount: roundMoney(unpricedContribution),
          shares: 0,
          cost_basis: 0,
          realized_pnl: 0,
          native_cost_basis: 0,
          ...touchMeta(),
        });
      }
    } else {
      await syncStockHoldingFromTrades(existing.holding_id, { unpricedContributionHint: unpricedContribution });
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
    market?: "TW" | "US";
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
    start_date: todayLocal(),
    maturity_date: null,
    note: input.note?.trim() ?? "",
    color: input.color ?? "#2563eb",
    icon: "chart",
    sort_order: maxSort,
    ticker,
    shares: 0,
    cost_basis: 0,
    market_price: input.market_price ?? null,
    market: input.market ?? "TW",
    currency: input.market === "US" ? "USD" : "TWD",
    native_cost_basis: 0,
    buy_schedule_days: [],
    monthly_budget: 0,
    realized_pnl: 0,
    updated_at: nowIso(),
    deleted_at: null,
    client_id: getClientId(),
    sync_status: "pending",
  };
  await db.holdings.add(holding);
  return holding;
}

/** Find a live stock by ticker in this book, or create it (used by deep links). */
export async function findOrCreateStockHolding(
  bookId: string,
  input: { ticker: string; name?: string; market: "TW" | "US"; institution?: string },
): Promise<Holding> {
  const ticker = input.ticker.trim().toUpperCase();
  const existing = await db.holdings
    .where("book_id")
    .equals(bookId)
    .filter((row) => row.kind === "stock" && !row.deleted_at && row.ticker?.toUpperCase() === ticker)
    .first();
  if (existing) return existing;
  return createStockHolding(bookId, {
    ticker,
    name: input.name?.trim() || ticker,
    market: input.market,
    institution: input.institution ?? "",
  });
}
