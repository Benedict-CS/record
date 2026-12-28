"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useBook } from "@/components/BookProvider";
import { InvestmentProgressCard } from "@/components/insights/InvestmentProgressCard";
import { ConfirmUsTradeSheet } from "@/components/stock/ConfirmUsTradeSheet";
import { EditStockTradeSheet } from "@/components/stock/EditStockTradeSheet";
import { NewStockTradeSheet, type NewTradeRequest } from "@/components/stock/NewStockTradeSheet";
import { STOCK_APP_URL, StockAppLink, useStockAppHandover } from "@/components/stock/StockAppLink";
import { StockPositionCard } from "@/components/stock/StockPositionCard";
import { StockStatement } from "@/components/stock/StockStatement";
import { defaultFundingHoldingId, softBlue } from "@/components/stock/styles";
import { StockMarketSplit, marketSplitRows } from "@/components/StockMarketSplit";
import { useToast } from "@/components/ToastProvider";
import {
  assignStockTradeBank,
  findOrCreateStockHolding,
  resyncStockHoldings,
  settleStockTrade,
} from "@/lib/db/stock-trades";
import { MINUS, formatMoney, formatMonthDay, isIsoDate, signedMoney, todayLocal } from "@/lib/format";
import { useInvestTransactions } from "@/lib/hooks/useLedgerData";
import type { TwQuote } from "@/lib/quotes/twse";
import { groupStockSettlementTrades } from "@/lib/stock-settlement-movements";
import { formatUsdAmount, hasMarketPrice, heldMarketValue, tradeNativeNet } from "@/lib/stock-trade-draft";
import { awaitsTwdConfirmation, formatShares, summarizeStockPortfolio } from "@/lib/stocks";
import { runSync, whenInitialSyncSettled } from "@/lib/sync/engine";
import type { Holding, StockTrade, StockTradeAction } from "@/lib/types";

/** Drop consumed deep-link params without a navigation. */
function clearSearchParams(keys: readonly string[]) {
  const url = new URL(window.location.href);
  for (const key of keys) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export function StockPortfolioPanel({
  holdings,
  trades,
  bankHoldings,
  onEditHolding,
  quotes,
}: {
  /** Stock holdings, priced with the latest quotes. Keep the reference stable. */
  holdings: Holding[];
  trades: StockTrade[];
  bankHoldings: Holding[];
  onEditHolding?: (holding: Holding) => void;
  /** Latest quotes by upper-case ticker. */
  quotes?: ReadonlyMap<string, TwQuote>;
}) {
  const { bookId, book } = useBook();
  // Only invest rows are needed (unfilled DCA); never load the whole book here.
  const investTransactions = useInvestTransactions();
  const { show } = useToast();
  const handover = useStockAppHandover();
  // The toast button is pressed after the new trade has changed the link.
  const handoverRef = useRef(handover);
  useEffect(() => {
    handoverRef.current = handover;
  }, [handover]);
  const openStockApp = () => {
    const { href, markSent } = handoverRef.current;
    if (!href) return;
    window.open(href, "_blank", "noopener");
    markSent();
  };
  const currency = book?.currency ?? "TWD";
  const usdTwdRate = book?.stock_usd_twd_rate ?? 0;
  const today = todayLocal();
  const summary = useMemo(() => summarizeStockPortfolio(holdings, trades, usdTwdRate), [holdings, trades, usdTwdRate]);
  const heldPositions = useMemo(() => summary.positions.filter((position) => position.shares > 0), [summary]);
  const quoteOf = (holding: Holding) => (holding.ticker ? quotes?.get(holding.ticker.toUpperCase()) : undefined);

  // 複委託 trades wait for the real TWD amount; they get their own 確認實扣 rows.
  const usPendingTrades = useMemo(
    () => trades
      .filter((trade) => awaitsTwdConfirmation(trade, holdings.find((row) => row.id === trade.holding_id)))
      .sort((a, b) => (a.settlement_date ?? a.trade_date).localeCompare(b.settlement_date ?? b.trade_date)),
    [holdings, trades],
  );
  const twTrades = useMemo(() => {
    const usIds = new Set(usPendingTrades.map((trade) => trade.id));
    return trades.filter((trade) => !usIds.has(trade.id));
  }, [trades, usPendingTrades]);
  const pendingMovements = useMemo(
    // Bank holdings are needed so each row can name the funding account.
    () => groupStockSettlementTrades(twTrades, [...holdings, ...bankHoldings], "pending")
      .sort((a, b) => a.date.localeCompare(b.date)),
    [bankHoldings, holdings, twTrades],
  );
  const unfundedPending = useMemo(
    () => twTrades.filter((trade) =>
      trade.action !== "dividend" &&
      trade.settlement_status === "pending" &&
      !trade.bank_holding_id &&
      !trade.source_tx_id,
    ),
    [twTrades],
  );
  const unfilledDca = useMemo(() => {
    const holdingIds = new Set(holdings.map((holding) => holding.id));
    const filled = new Set(trades.filter((trade) => trade.source_tx_id).map((trade) => trade.source_tx_id));
    return investTransactions.filter((transaction) =>
      transaction.type === "invest" &&
      !!transaction.target_holding_id &&
      holdingIds.has(transaction.target_holding_id) &&
      !filled.has(transaction.id),
    );
  }, [holdings, investTransactions, trades]);

  // Stored cost fields follow the FIFO method (matches the broker's 庫存成本).
  useEffect(() => {
    if (!bookId) return;
    void whenInitialSyncSettled()
      .then(() => resyncStockHoldings(bookId))
      .then((changed) => {
        if (changed > 0) void runSync();
      })
      .catch(() => {});
  }, [bookId]);

  const defaultBankId = defaultFundingHoldingId(bankHoldings);
  const defaultBankName = bankHoldings.find((bank) => bank.id === defaultBankId)?.name ?? "存款";

  const [tradeRequest, setTradeRequest] = useState<NewTradeRequest | null>(null);
  const [editingTrade, setEditingTrade] = useState<StockTrade | null>(null);
  const [confirmTrade, setConfirmTrade] = useState<StockTrade | null>(null);

  function openTrade(holding: Holding, action: StockTradeAction, options: Partial<NewTradeRequest> = {}) {
    // Buys start from the last share count (the DCA habit).
    const previousShares = action === "buy"
      ? trades.find((trade) => trade.holding_id === holding.id && trade.action === "buy")?.shares
      : undefined;
    setTradeRequest((current) => ({
      shares: previousShares ? String(previousShares) : "",
      ...options,
      key: (current?.key ?? 0) + 1,
      holding,
      action,
    }));
  }

  // Deep links. Each param is consumed right away, so its frame is never
  // cancelled on cleanup: a data refresh before it must not drop the sheet.
  useEffect(() => {
    const tradeId = new URLSearchParams(window.location.search).get("editStockTrade");
    const trade = tradeId ? trades.find((row) => row.id === tradeId) : undefined;
    if (!trade) return;
    clearSearchParams(["editStockTrade"]);
    window.requestAnimationFrame(() => setEditingTrade(trade));
  }, [trades]);

  // /holdings?kind=stock (from the stock app) goes straight to 持股總覽, once it is there.
  const showOverview = heldPositions.length > 0 || (Boolean(STOCK_APP_URL) && trades.length > 0);
  useEffect(() => {
    if (!showOverview || new URLSearchParams(window.location.search).get("kind") !== "stock") return;
    clearSearchParams(["kind"]);
    window.requestAnimationFrame(() => document.getElementById("stock-overview")?.scrollIntoView());
  }, [showOverview]);

  // /holdings?buyStock=VOO&date=…&shares=…&price=…&fee=…&twd=… opens a prefilled buy.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const target = params.get("buyStock");
    if (!target) return;
    // Accept a holding id or a ticker such as VOO / 0050.
    const found =
      holdings.find((row) => row.id === target) ??
      holdings.find((row) => row.ticker?.toUpperCase() === target.toUpperCase());
    // `market=US` links (e.g. the first VOO buy) may create the stock first.
    const createUs = !found && params.get("market") === "US" && /^[A-Za-z.]{1,6}$/.test(target) && bookId;
    if (!found && !createUs) return;
    const requested = params.get("date") ?? "";
    const numberParam = (key: string) => {
      const raw = params.get(key);
      return raw && Number.isFinite(Number(raw)) && Number(raw) > 0 ? raw : undefined;
    };
    const shares = numberParam("shares");
    const options: Partial<NewTradeRequest> = {
      date: isIsoDate(requested) && requested <= todayLocal() ? requested : todayLocal(),
      ...(shares ? { shares, tradeMode: "shares" as const } : {}),
      price: numberParam("price"),
      fee: numberParam("fee"),
      twd: numberParam("twd"),
    };
    const stockName = params.get("name") ?? "";
    clearSearchParams(["buyStock", "date", "shares", "price", "fee", "twd", "market", "name"]);
    const open = (holding: Holding) => {
      window.requestAnimationFrame(() => openTrade(holding, "buy", options));
    };
    if (found) {
      open(found);
    } else if (bookId) {
      // Wait for the first pull, or a stock that only exists in the cloud would be created twice.
      void whenInitialSyncSettled()
        .then(() => findOrCreateStockHolding(bookId, {
          ticker: target,
          name: stockName,
          market: "US",
          institution: "國泰證券",
        }))
        .then((holding) => {
          void runSync();
          open(holding);
        })
        .catch((cause) => show(cause instanceof Error ? cause.message : "新增股票失敗", { variant: "error" }));
    }
    // openTrade only reads current props; run once when holdings are available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings]);

  // 記錄股利 link from the home dividend notice: /holdings?dividendStock=0050&amount=160
  // (amount: TWD for 台股, USD before tax for 美股)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticker = params.get("dividendStock");
    const holding = ticker ? holdings.find((row) => row.ticker?.toUpperCase() === ticker.toUpperCase()) : undefined;
    if (!holding) return;
    const amount = Number(params.get("amount"));
    clearSearchParams(["dividendStock", "amount"]);
    const prefill = Number.isFinite(amount) && amount > 0 ? String(amount) : undefined;
    window.requestAnimationFrame(() =>
      openTrade(holding, "dividend", holding.market === "US" ? { grossUsd: prefill } : { price: prefill }));
    // openTrade only reads current props; run once when holdings are available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings]);

  async function fundPendingTrade(trade: StockTrade) {
    if (!defaultBankId) {
      show("請先新增一個活存帳戶", { variant: "error" });
      return;
    }
    const due = trade.settlement_date ?? trade.trade_date;
    const isSell = trade.action === "sell";
    try {
      if (due > todayLocal()) {
        // Settlement hasn't happened at the bank yet: just pick the account and
        // let auto-settlement move the money on the settlement date.
        await assignStockTradeBank(trade.id, defaultBankId);
        show(
          isSell
            ? `已指定入帳到 ${defaultBankName}，${formatMonthDay(due)} 自動交割`
            : `已指定從 ${defaultBankName} 扣款，${formatMonthDay(due)} 自動交割`,
          { variant: "success" },
        );
      } else {
        await settleStockTrade(trade.id, defaultBankId);
        show(isSell ? `已交割，入帳到 ${defaultBankName}` : `已從 ${defaultBankName} 交割`, { variant: "success" });
      }
      void runSync();
    } catch (cause) {
      show(cause instanceof Error ? cause.message : "更新交割狀態失敗", { variant: "error" });
    }
  }

  const holdingOf = (trade: StockTrade) => holdings.find((row) => row.id === trade.holding_id);
  const hasUsShares = heldPositions.some((position) => position.holding.market === "US");
  const missingQuote = heldPositions.some((position) => !quoteOf(position.holding));

  return (
    <div className="space-y-3">
      {showOverview ? (
        <section id="stock-overview" className="scroll-mt-24 space-y-1.5" aria-label="持股總覽">
          <div className="flex items-center justify-between gap-2 px-1">
            <h3 className="text-xs font-semibold text-[var(--muted)]">持股總覽</h3>
            <StockAppLink handover={handover} />
          </div>
          {handover.pending ? (
            <p className="px-1 text-[11px] leading-relaxed text-[#B45309]">
              有買賣還沒帶過去。那邊不會自動更新，要按上面的按鈕。
            </p>
          ) : null}
          {/* Renders nothing when no shares are held. */}
          <StockMarketSplit
            rows={heldPositions.length === 0 ? [] : marketSplitRows(
              heldPositions.map((position) => ({
                market: position.holding.market === "US" ? "US" : "TW",
                cost: position.costBasis,
                value: hasMarketPrice(position, Boolean(quoteOf(position.holding))) ? heldMarketValue(position) : null,
              })),
            )}
            currency={currency}
            note={`${missingQuote ? "部分股票暫時沒有最新報價，先用上次股價" : "現值用最新價（開盤時每 5 分鐘更新）"}；台股已扣預估賣出費用，同國泰庫存${hasUsShares && usdTwdRate > 0 ? `；美股匯率 ${usdTwdRate.toFixed(2)}` : ""}`}
          />
          {summary.dividendsTotal > 0 ? (
            <p className="mt-2 flex items-baseline justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs text-[var(--muted)]">
              <span>累計已領股利（上面的損益沒有算進來）</span>
              <span className="shrink-0 font-semibold tabular-nums text-[#15803D]">{signedMoney(summary.dividendsTotal, currency)}</span>
            </p>
          ) : null}
        </section>
      ) : null}

      {usPendingTrades.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-3" aria-label="圈存中">
          <div>
            <h3 className="text-xs font-semibold text-[#92400E]">圈存中 · 等銀行交割</h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#475569]">股數已記入持股，金額先從可用預留。銀行交割後輸入實際台幣，存款才會變動。</p>
          </div>
          {usPendingTrades.map((trade) => {
            const holding = holdingOf(trade);
            const due = trade.settlement_date ?? trade.trade_date;
            const isSell = trade.action === "sell";
            const verb = isSell ? "入帳" : "扣款";
            return (
              <div key={trade.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[var(--ink)]">
                    {holding?.ticker || holding?.name} {isSell ? "賣出" : "買進"} {formatShares(trade.shares)}
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">
                    {formatUsdAmount(tradeNativeNet(trade))} · 預估 {formatMoney(trade.total_amount, currency)}
                  </p>
                  <p className={`text-[11px] tabular-nums ${due <= today ? "font-medium text-[#B45309]" : "text-[var(--muted)]"}`}>
                    {formatMonthDay(due)} {due <= today ? `已到${verb}日` : verb}
                  </p>
                </div>
                <button type="button" className={`${softBlue} shrink-0`} onClick={() => setConfirmTrade(trade)}>
                  {isSell ? "確認入帳" : "確認實扣"}
                </button>
              </div>
            );
          })}
        </section>
      ) : null}

      {unfilledDca.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3" aria-label="定期定額待補成交股數">
          <div>
            <h3 className="text-xs font-semibold text-[#1D4ED8]">定期定額待補成交股數</h3>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#475569]">錢已從存款移入股票。成交後補記股數與價格，不會重複扣款。</p>
          </div>
          {unfilledDca.map((transaction) => {
            const holding = holdings.find((row) => row.id === transaction.target_holding_id);
            if (!holding) return null;
            return (
              <div key={transaction.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#BFDBFE] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-[var(--ink)]">{formatMonthDay(transaction.date)} · {holding.ticker || holding.name}</p>
                  <p className="text-[11px] tabular-nums text-[var(--muted)]">
                    已轉入 {formatMoney(transaction.amount, currency)}{transaction.note ? ` · ${transaction.note}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className={`${softBlue} shrink-0`}
                  onClick={() => openTrade(holding, "buy", { contribution: transaction, date: transaction.date, twd: String(transaction.amount) })}
                >
                  補記成交
                </button>
              </div>
            );
          })}
        </section>
      ) : null}

      <InvestmentProgressCard holdings={holdings} trades={trades} />

      <ul className={`grid grid-cols-1 gap-2 ${summary.positions.length > 1 ? "md:grid-cols-2" : ""}`}>
        {summary.positions.map((position) => (
          <StockPositionCard
            key={position.holding.id}
            position={position}
            quote={quoteOf(position.holding)}
            currency={currency}
            onEditHolding={onEditHolding}
            onTrade={openTrade}
          />
        ))}
      </ul>

      {pendingMovements.length > 0 || unfundedPending.length > 0 ? (
        <section className="space-y-2 rounded-2xl border border-[#BFDBFE] bg-[#F0F7FF] p-3" aria-label="待交割">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold text-[#1D4ED8]">待交割</h3>
            <p className="text-[11px] text-[#475569]">交割日自動扣款／入帳</p>
          </div>
          {pendingMovements.map((movement) => (
            <div key={movement.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ink)]">{formatMonthDay(movement.date)} · {movement.title}</p>
                <p className="mt-0.5 text-[11px] text-[var(--muted)]">{movement.detail}</p>
              </div>
              <p className={`shrink-0 text-sm font-semibold tabular-nums ${movement.direction === "in" ? "text-[#15803D]" : "text-[var(--ink)]"}`}>
                {movement.amount === 0 ? "±" : movement.direction === "in" ? "+" : MINUS}{formatMoney(movement.amount, currency)}
              </p>
            </div>
          ))}
          {unfundedPending.map((trade) => {
            const holding = holdingOf(trade);
            const due = trade.settlement_date ?? trade.trade_date;
            const isSell = trade.action === "sell";
            return (
              <div key={trade.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#DBEAFE] bg-white px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[var(--ink)]">
                    {formatMonthDay(due)} · {holding?.ticker || holding?.name} {isSell ? "賣出" : "買進"}
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">
                    還沒選{isSell ? "入帳" : "扣款"}存款 · {formatMoney(trade.total_amount, currency)}
                  </p>
                </div>
                <button type="button" className={`${softBlue} shrink-0`} onClick={() => void fundPendingTrade(trade)}>
                  {due > today
                    ? `交割用 ${defaultBankName}`
                    : isSell
                      ? `交割入 ${defaultBankName}`
                      : `從 ${defaultBankName} 交割`}
                </button>
              </div>
            );
          })}
        </section>
      ) : null}

      <StockStatement holdings={holdings} trades={trades} currency={currency} onOpenTrade={setEditingTrade} />

      {tradeRequest ? (
        <NewStockTradeSheet
          key={tradeRequest.key}
          request={tradeRequest}
          bankHoldings={bankHoldings}
          heldShares={summary.positions.find((position) => position.holding.id === tradeRequest.holding.id)?.shares ?? 0}
          onClose={() => setTradeRequest(null)}
          tradeSavedAction={STOCK_APP_URL ? { label: "帶到股票練習本", onClick: openStockApp } : undefined}
        />
      ) : null}
      {editingTrade ? (
        <EditStockTradeSheet
          key={editingTrade.id}
          trade={editingTrade}
          holding={holdingOf(editingTrade)}
          bankHoldings={bankHoldings}
          onClose={() => setEditingTrade(null)}
        />
      ) : null}
      {confirmTrade ? (
        <ConfirmUsTradeSheet
          key={confirmTrade.id}
          trade={confirmTrade}
          holding={holdingOf(confirmTrade)}
          bankHoldings={bankHoldings}
          onClose={() => setConfirmTrade(null)}
        />
      ) : null}
    </div>
  );
}
