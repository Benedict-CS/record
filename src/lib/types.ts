export type SyncStatus = "synced" | "pending" | "conflict";

export type TransactionType = "income" | "expense" | "transfer" | "hold" | "invest";

/** Only for type === "hold": money locked until refunded. */
export type HoldStatus = "held" | "released";

/** Expense only: company will reimburse part of this spend later. */
export type ReimbursementStatus = "pending" | "received";

export type CategoryKind = "income" | "expense";

export type BookCurrency = "TWD" | "MYR";

export interface SyncMeta {
  id: string;
  user_id: string | null;
  updated_at: string;
  deleted_at: string | null;
  client_id: string;
  sync_status: SyncStatus;
}

export interface Book extends SyncMeta {
  name: string;
  currency: BookCurrency;
  sort_order: number;
  /** Shared display rate for US stock market values in this book (TWD per USD). */
  stock_usd_twd_rate?: number | null;
}

export interface Account extends SyncMeta {
  book_id: string;
  name: string;
  type: "cash" | "bank" | "credit" | "other";
  currency: string;
  sort_order: number;
  opening_balance: number;
  /**
   * Credit cards only: the bank's 未出帳 (next statement) total entered by
   * hand, as of card_unbilled_as_of. Treated as one charge on that date, so
   * it rolls into 待繳 when the next statement closes. Not spending.
   */
  card_unbilled_amount?: number | null;
  card_unbilled_as_of?: string | null;
}

export interface Category extends SyncMeta {
  book_id: string;
  name: string;
  kind: CategoryKind;
  icon: string;
  color: string;
  sort_order: number;
}

export interface Transaction extends SyncMeta {
  book_id: string;
  type: TransactionType;
  amount: number;
  date: string;
  note: string;
  account_id: string;
  category_id: string | null;
  transfer_account_id: string | null;
  /** null for normal rows; held/released for type=hold */
  hold_status: HoldStatus | null;
  /** Income tx created when marking 已退回 */
  release_transaction_id: string | null;
  /** Expense only: amount expected back from company (null = none). */
  reimbursable_amount: number | null;
  /** Expense only: pending until marked received with salary. */
  reimbursement_status: ReimbursementStatus | null;
  /** Savings holding where a received reimbursement was deposited. */
  reimbursement_holding_id?: string | null;
  /**
   * Bank expense or income: 存款 holding this row moves.
   * Cash rows stay null so holdings are not changed.
   */
  holding_id: string | null;
  /**
   * Optional expense mark such as 請客. Not a second category:
   * reports, budgets, and the period total ignore it.
   */
  tag: string | null;
  /**
   * Invest rows only: fund or stock holding that received the purchase.
   * Expense rows leave this null.
   */
  target_holding_id: string | null;
  /**
   * Photo of the slip. `local:{id}` while only on this device;
   * a Storage path after upload.
   */
  receipt_path?: string | null;
  /** Who else is on this bill. Null / empty means not split. */
  splits?: SplitShare[] | null;
  /** Expense only: someone paid on my behalf and I owe them (payer name). */
  borrowed_from?: string | null;
  /** Amount borrowed/advanced by someone else. If null, equals amount. */
  borrowed_amount?: number | null;
  /** True once this debt has been repaid to the payer. False/null = pending. */
  borrowed_settled?: boolean | null;
  /** Expense only: point/coupon discount amount (amount stays the actual cash/bank paid). */
  discount_amount?: number | null;
  /** Expense only: point/coupon source, e.g. 全支付, PX Pay, 國泰小樹點, 優惠券. */
  discount_source?: string | null;
  /** Transaction fee included inside `amount` (e.g. bank transfer fee 15 in 9515). */
  fee_amount?: number | null;
}

/** One person on a split expense. Amounts are that person's share. */
export type SplitShare = {
  name: string;
  amount: number;
  /** True once this friend has repaid their share. Deducts from transaction expense display. */
  settled?: boolean;
};

export interface ReceiptBlob {
  /** Same id as the transaction. */
  id: string;
  mime: string;
  data_url: string;
  updated_at: string;
}

/** Monthly bill or dollar-cost purchase. One row posts at most once per month. */
export interface RecurringRule extends SyncMeta {
  book_id: string;
  name: string;
  kind: "expense" | "income" | "invest";
  amount: number;
  /** 1–31. Shorter months use the last day. */
  day_of_month: number;
  /** First month that may post, YYYY-MM. Earlier months are never backfilled. */
  start_month: string;
  /**
   * Last month that may post, YYYY-MM. Null means open-ended. Months post
   * once each due day arrives and stop after end_month.
   */
  end_month: string | null;
  /**
   * Expense rules only. Each posted month is pending reimbursement for this
   * amount. Null means the charge is not reimbursable.
   */
  reimbursable_amount: number | null;
  /**
   * Expense rules only. This much of `amount` is posted as 扣住 (not an
   * expense) each month. Null means the whole amount is an expense.
   * Equal to `amount` means the whole charge is held, the way rent can be.
   */
  held_amount: number | null;
  /** Name shown on the held row, such as 電費預繳. Null uses the rule name. */
  held_name: string | null;
  /** Latest YYYY-MM already posted, or null. */
  last_posted: string | null;
  last_error: string | null;
  account_id: string;
  category_id: string | null;
  /** Bank card to deduct. Required for invest; required for a bank expense. */
  holding_id: string | null;
  /** Invest only: stock or fund that receives the amount. */
  target_holding_id: string | null;
  sort_order: number;
}

export interface Budget extends SyncMeta {
  book_id: string;
  year: number;
  /** 1-12 for monthly budget; 0 for annual budget. */
  month: number;
  category_id: string | null;
  amount: number;
}

export interface Template extends SyncMeta {
  book_id: string;
  name: string;
  type: TransactionType;
  amount: number;
  note: string;
  account_id: string;
  category_id: string | null;
  transfer_account_id: string | null;
  holding_id?: string | null;
  sort_order: number;
}

export interface SyncState {
  id: string;
  last_pulled_at: string | null;
  last_pushed_at: string | null;
  /** Missing on devices that synced before paged pulls. Forces one full download. */
  pull_version?: number;
  /** Start time of the last full (non-incremental) pull. Drives the daily full pull. */
  last_full_pull_at?: string | null;
}

export type CloudBook = Omit<Book, "sync_status">;
export type CloudAccount = Omit<Account, "sync_status">;
export type CloudCategory = Omit<Category, "sync_status">;
export type CloudTransaction = Omit<Transaction, "sync_status">;
export type CloudBudget = Omit<Budget, "sync_status">;
export type CloudTemplate = Omit<Template, "sync_status">;
export type CloudRecurringRule = Omit<RecurringRule, "sync_status">;

export type SyncUiStatus = "offline" | "syncing" | "synced" | "error" | "local";

export interface CategoryBreakdownItem {
  categoryId: string | null;
  name: string;
  color: string;
  icon: string;
  amount: number;
  percent: number;
  /** Tagged 請客 amount already included in amount. Absent when this list is not expenses. */
  treatAmount?: number;
}

export interface DayBucket {
  date: string;
  income: number;
  expense: number;
  held: number;
  transactions: Transaction[];
}

export interface PeriodSummary {
  income: number;
  /** Full cash expenses (excludes 扣住). Used for account net. */
  expense: number;
  /**
   * Holds dated in this period (押金／預繳), including later-released rows.
   * Outstanding-only totals use outstandingHeldTotal() for net worth.
   */
  held: number;
  /** Holds in this period that are still 暫時扣住. */
  heldOutstanding: number;
  /**
   * Display「花費」= selfPay + held (after 銷帳, reimbursed portion is excluded).
   */
  outflow: number;
  /** income − full cash expense (not selfPay). */
  net: number;
  /** Pending reimbursable amounts still awaiting 銷帳. */
  reimbursablePending: number;
  /** Reimbursement already received and deducted from reported spend. */
  reimbursableReceived: number;
  /** Amount still owed to another person for expenses they advanced. */
  borrowedPending: number;
  /**
   * Personal spend includes expenses someone else advanced until repaid,
   * and subtracts received reimbursements and repaid split shares.
   */
  selfPay: number;
  /**
   *「自付」: `selfPay` without 待報銷 and 我欠別人. Taken off entry by entry, so
   * one that is both (someone paid it first, the company refunds it) counts once.
   */
  ownPay: number;
}

export interface SummaryComparison {
  incomeDelta: number;
  expenseDelta: number;
  /** The two spending amounts behind `expenseDelta`: 支出 without 待報銷. */
  currentExpense: number;
  previousExpense: number;
  /** One of them left out some 待報銷, so the shown text has to say it. */
  excludesPending: boolean;
  incomePercent: number;
  expensePercent: number;
}

export interface DailyTrendPoint {
  date: string;
  income: number;
  expense: number;
}

export interface AccountBalance {
  account: Account;
  balance: number;
}

export type HoldingKind =
  | "cash"
  | "savings"
  | "deposit"
  | "fund"
  | "ewallet"
  | "stock"
  | "other";

export type InterestCompounding = "none" | "simple" | "monthly" | "yearly";

export interface Holding extends SyncMeta {
  book_id: string;
  name: string;
  kind: HoldingKind;
  institution: string;
  amount: number;
  annual_rate: number;
  compounding: InterestCompounding;
  start_date: string;
  maturity_date: string | null;
  note: string;
  color: string;
  icon: string;
  sort_order: number;
  /** Stock only: symbol/ticker like 0050, 0056. */
  ticker?: string | null;
  /** Stock only: total held shares (supports fractional / odd lots). */
  shares?: number | null;
  /** Stock only: total cost basis including buy fees. */
  cost_basis?: number | null;
  /** Stock only: latest market price per share. */
  market_price?: number | null;
  /** Stock only: cumulative realized gain/loss + dividends. */
  realized_pnl?: number | null;
  /** Stock only. Existing stock rows default to TW/TWD. */
  market?: StockMarket;
  currency?: "TWD" | "USD";
  /** Cost basis expressed in the stock's quote currency. */
  native_cost_basis?: number | null;
  /** Per-stock monthly buy schedule and target budget. */
  buy_schedule_days?: number[];
  monthly_budget?: number;
  /** This device only, while a balance waits for its upload: see balanceStart(). */
  moved_from?: string | null;
}

export type CloudHolding = Omit<Holding, "sync_status">;

export type StockTradeAction = "buy" | "sell" | "dividend";
export type SettlementStatus = "settled" | "pending";
export type StockMarket = "TW" | "US";

export interface StockTrade extends SyncMeta {
  book_id: string;
  holding_id: string;
  bank_holding_id: string | null;
  action: StockTradeAction;
  trade_date: string;
  settlement_date: string | null;
  settlement_status: SettlementStatus;
  shares: number;
  price: number;
  fee: number;
  tax: number;
  total_amount: number;
  /** Links a recurring `invest` transaction whose shares/price were later filled in. */
  source_tx_id?: string | null;
  note: string;
  /** Principal or gross dividend amount in the stock's quote currency. */
  native_amount?: number;
  /** Local currency values for USD securities; TWD for TW securities. */
  native_fee?: number;
  native_tax?: number;
  /** Actual TWD/USD trade settlement rate. */
  fx_rate?: number | null;
  /** TWD equivalent used by the shared reports fee summary. */
  fee_twd?: number;
  tax_twd?: number;
  funded_by_dividend?: boolean;
}

export type CloudStockTrade = Omit<StockTrade, "sync_status">;

export interface HoldingInterest {
  holding: Holding;
  monthly: number;
  yearly: number;
  accrued: number;
}
