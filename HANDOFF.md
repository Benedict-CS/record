# Record 專案交接紀錄

最後更新：2026-12-30（Asia/Taipei）

接手前先看這一節；下面是依日期的歷史紀錄，當時的「尚未完成」多半已處理。每一輪的細節在 `docs/IMPROVEMENT_LOG.md`。

## 目前狀態

- 上線方式：驗證（`npm test`、`npx tsc --noEmit -p .`、`npm run lint`、`npm run build`）後 push `main` 一次，由 Vercel Git 自動部署。不 push 功能分支，不另外跑 `npm run deploy`。
- Migration 檔案為 `001`–`033`。`001`–`029` 已確認套用在正式資料庫；`030`–`032` 使用者於 2026-12-25 回報已執行。`033` 使用者於 2026-12-28 回報已執行。`027` 不可重跑。
- 推播、cron、美股報價、「開股票練習本」需要的環境變數見 `SETUP.md` 5.3，Production 已設定。
- 每週自動備份（2026-12-28 起）：`/api/cron/backup` 存到 Vercel Blob `record-backups`，程式在 `src/lib/backup/weekly.ts`。
- 月底總資產（2026-12 起）：每月最後一天 22 點的提醒 cron 順便記一次，存在同一個空間的 `assets/<user id>/<YYYY-MM>.json`，寫入後不再改；漏掉的由隔月 1–5 號早上的 cron 補。「還沒換成股數的定期定額」以實際轉入的紀錄為上限（`openContributions`），不能只看持股存的金額。程式在 `src/lib/assets/`。以前的餘額沒有保存，不能事後重算。
- 台股收盤價先問證交所，沒有的再問櫃買中心（上櫃股票、債券 ETF），程式在 `src/lib/quotes/latest.ts`；兩邊公布時間不同，所以每檔各自留較新的一筆（`newestPerStock`）。
- 「房租預留」的金額存在登入帳號的 `user_metadata.rent_reserve_twd`，不用資料表，程式在 `src/lib/rent-reserve.ts`。
- 編輯「每月固定」時，自己改過的月份、已補記股數的定期定額月份都不會被改寫；銀行已刪除的月份金額也不動（`src/lib/db/recurring-post.ts`）。
- 表單視窗用 `FormSheet`（不是 `BottomSheet`），填到一半關掉會先問。
- 刪除帳號走 `/api/account`：先刪雲端帳號，再刪它的自動備份和月底總資產。
- 打開時缺檔會自動重新載入（`src/lib/start-reload.ts`，由 layout 寫進 `<head>`）。`package.json` 的 `overrides` 讓 next-pwa 用已修補的 `serialize-javascript` 和 `semver`；更新 next-pwa 時看能不能拿掉。
- 全部服務都是免費方案：外部 API 一律經過自己的路由與 CDN 快取，不加輪詢。
- 憑證不寫進 Git、文件、終端輸出或部署紀錄；對話中貼過的憑證若仍有效，建議輪替。

# 歷史紀錄

## 2026-12-10 以前的變更

### 報銷入帳與撤銷

- 報銷銷帳會將報銷金額加回「國泰」活存；撤銷銷帳會從同一個活存扣回。
- 交易記錄欄位 `reimbursement_holding_id` 用來記住入帳目的地，並已納入本地 DB CRUD 與同步欄位處理。
- 舊的已報銷記錄若沒有連結存款，不會自動猜測／補帳；UI 提供「補入國泰活存」操作。
- Migration：`supabase/migrations/028_reimbursement_holding.sql`。

### 首頁股票交割紀錄

- 首頁增加「股票交割與入帳」區塊，顯示選定月份中已交割股票交易的現金異動及資金來源。
- 這是資金移動資訊，標示為不計入收支；避免重複算成消費。

### 日曆提醒

- 每張信用卡每月 8 日結帳、24 日繳款；日期遇銀行假日順延。若找到對應的信用卡繳款轉帳，提醒顯示已繳。
- 0050 每月排程日為 1、6、11、16、21、26，單次目標 50–55 股、投入上限 NT$5,000。
- VOO 每月 15 日提醒申購 USD 600，建議預留 NT$21,000。
- 15 日另顯示房租 NT$15,000 + VOO 準備金 NT$21,000，合計準備 NT$36,000。這是提醒金額，不會自動扣款。
- 假日規則整理在 `src/lib/taiwan-business-day.ts`。

## Supabase Migration 狀態與錯誤處理

- 使用者在 SQL Editor 執行 `027_stock_markets_and_usd.sql` 時遇到：
  `ERROR: 42710: constraint "holdings_stock_market_check" for relation "holdings" already exists`
- 原因：027 的欄位使用 `ADD COLUMN IF NOT EXISTS`，但兩個 `ADD CONSTRAINT` 沒有冪等保護。該錯誤表示 `holdings_stock_market_check` 已存在，通常代表 027 曾執行過；**不要再次執行整份 027**。
- 目前應確認資料庫中 027 其餘欄位／constraint 也存在；若 `holdings_stock_market_check` 已建立但整份 migration 曾在同一個 transaction 內失敗回滾，則不應只憑錯誤推斷全份完成。檢查前先查 Supabase Migration History 及 schema。
- 報銷欄位的 migration 是 028：`supabase/migrations/028_reimbursement_holding.sql`。只在確認尚未執行後套用 028；此 migration 用 `ADD COLUMN IF NOT EXISTS` 和 `CREATE INDEX IF NOT EXISTS`，可安全重跑。
- 028 會新增 `transactions.reimbursement_holding_id` 外鍵與部分索引，並要求 PostgREST reload schema。
- 此前 `npx supabase projects list` 回報 `AccessTokenRequired`；目前沒有確認 CLI 登入成功。可由 Supabase Dashboard → SQL Editor 執行 migration。
- Migration 028 尚未確認套用到遠端 DB。部署會讓新程式開始讀寫該欄位；先確認 migration 再部署，避免遠端 schema 缺欄位。

## 接手順序（2026-12-10 當時；已完成）

1. 檢視 `src/lib/taiwan-business-day.ts` 未提交修改，確認 CalendarPage 的 0050 排程使用台股休市日 helper（`monthlyTaiwanStockTradingDay`），信用卡與 VOO 則使用銀行營業日 helper。
2. 更新並執行日曆日期測試；特別覆蓋週末、銀行假日、台股額外休市日。
3. 確認遠端 DB 的 027 套用狀態；只在必要時修復缺少的 constraint／欄位，避免重跑非冪等的 027。
4. 在 Supabase SQL Editor 套用 028，確認 `transactions.reimbursement_holding_id` 存在。
5. 依 repo 的 AGENTS.md 執行 `npm test`、`npm run build`；完成後提交尚未提交修改與本交接檔。
6. Push `codex/stock-portfolio`，確認 Vercel 對應部署環境與資料庫設定後再 deploy；部署後檢查報銷銷帳／撤銷、首頁交割紀錄、日曆提醒。

## 安全提醒

- 不要把 Supabase access token、service-role/secret key、JWT 或其他憑證寫入此檔、Git、終端輸出或部署日誌。
- 使用者曾在對話中貼過憑證；不要把對話內容複製到 repo。若憑證仍有效，建議在 Supabase 將其輪替。

## 2026-12-10 接續更新

- 0050 日曆排程已改用台股交易日 helper。銀行日曆與台股交易日分開處理；2027-02-02、2027-02-03 是額外台股休市日，銀行營業日 helper 不會跳過它們。
- 多個目標日期順延到同一交易日時，首頁日曆會合併相同提醒，並保留任一提醒已完成的狀態。
- `src/lib/taiwan-business-day.test.ts` 新增銀行日／台股交易日差異與 2027 假日案例。提交前仍須執行 `npm test` 與 `npm run build`。
- Supabase CLI 可執行（3.5.0）；初次檢查時沒有 CLI access token，後續使用對話中提供的授權 token 完成 production schema 核對與 migration history repair。Vercel CLI 已安裝並登入，且 repo 已連結 production project `record`。

## 2026-12-10 production database verification

- Follow-up verification used the authorized Supabase CLI access to inspect production project `hdaaaqxximphtjxsweiu` with read-only SQL. Required schema for migrations 023–028 was present: reimbursement column, foreign key and index; 027 stock columns and both market/currency constraints; stock trade columns, indexes, RLS, and policies.
- Remote `supabase_migrations.schema_migrations` history only went through 022 even though 023–028 schema objects were present (they had been run from SQL Editor). Repaired history only: `supabase migration repair 023 024 025 026 027 028 --status applied --remote=hdaaaqxximphtjxsweiu --yes`. No schema migration SQL was rerun.
- This resolves the duplicate `holdings_stock_market_check` trap for future `supabase db push`: migration 027 is now recorded as applied. Do not rerun 027 manually.
- `npm test`, `npm run build`, and `npx tsx src/lib/taiwan-business-day.test.ts` all passed before the final commit.

## Release completed 2026-12-10

- App and calendar changes were committed as `08fbd8b` (`Finalize calendar reminders and document handoff`) and pushed to GitHub `main` (`origin/main`). It is a fast-forward from the previous production head.
- Vercel production deployment `dpl_3cvC9d6A4RAXwiLKF5PppL9z6hwu` reached `READY`; production aliases include `https://record.benedicttiong.site` and `https://record-spinnedict.vercel.app`. `vercel curl` with protection bypass returned HTTP 200 for `/`.
- The Vercel Git-triggered deployment initially remained queued at `Building` (0ms build duration); the explicit `vercel deploy --prod --yes` completed successfully. Do not treat the queued deployment as the production release; use the Ready deployment above.
- Supabase production schema was verified and migration history for 023–028 was repaired as applied. No migration SQL was rerun, and 027 must not be manually rerun.

## User corrections after 08fbd8b

- Rent reserve default corrected from NT$15,000 to NT$10,500. The day-15 calendar card has an editable rent amount saved in this device's local storage; VOO reserve remains NT$21,000 (combined default NT$31,500).
- Credit-card cycle reminders, 0050/VOO reminders, and day-15 reserve card are only shown from 2026-12 onward. Earlier actual transactions remain in the ledger history.
- Settled stock cash movements are now passed into `TransactionList` as informational rows inside the matching date group, beside that day's spending/transfer entries. They count as visible records but do not affect daily income/expense totals. The separate block below the ledger was removed.
- Calendar day buttons support ArrowLeft/Right (one day) and ArrowUp/Down (one week), including month/year changes, with the selected day retaining keyboard focus.
- Follow-up `npm test`, `npm run build`, targeted ESLint, and calendar/period helper tests passed. Commit `13782e6` was pushed to `main` and deployed to production (details below).

### Follow-up deployment

- Commit: `13782e6 Align calendar funding and ledger movements`.
- Vercel deployment: `dpl_BnPBw1PxVE26hCZGBE5UshiHpue9`, status `READY`; aliases include `https://record.benedicttiong.site` and `https://record-spinnedict.vercel.app`.
- `vercel curl /calendar` returned HTTP 200 on the deployed build.
- This follow-up sets rent reserve default to NT$10,500 with a per-device editable calendar amount; reminder start is 2026-12; settlement movements share the daily transaction card; arrow keys move the selected calendar day by one day/week and keep focus.

## 2026-12-10 correction: actual 0050 dates and deployment workflow

- 0050 actual buy markers must use each `stock_trades.trade_date` and display the trade details. Never mark an earlier scheduled reminder complete because a later trade happened in that reminder window (for example, a 12/8 buy must not mark the shifted 12/7 reminder as bought).
- Exact investment start date is 2026-12-08. Hide 0050 reminders and actual investment cash movement before that date; keep later scheduled reminders. December target days 1 and 6 therefore do not appear.
- Duplicate Vercel deployments in this session came from pushing the feature branch and `main`, running explicit `vercel deploy --prod` in addition to Git auto-deploy, then pushing documentation-only commits. User preference for future changes: commit, push directly to `main` once, and wait for the single Git-triggered production deployment. Do not push the feature branch or run a second manual Vercel deploy.

## 2026-12-10: unify stock settlement entries

- Home and Calendar now share `src/lib/stock-settlement-movements.ts` for settled stock cash movements. It filters out linked recurring transactions (to prevent duplicates), includes only movements backed by a savings holding, and starts at the actual investment date (2026-12-08).
- Stock settlement rows in the ledger and selected Calendar day now have a `⋯` menu with details and a direct edit link. The edit link opens the Stock trade editor via `/holdings?editStockTrade=<id>`. Stock movements count as visible rows but remain outside income/expense totals.
- Calendar day cells show a settlement indicator for dates with actual cash movement. The selected-day heading count includes these movements.
- The Reports stock summary now lists each ticker and its held shares only. It no longer presents stale manually entered market values, unrealized P/L, or quote-dependent explanatory text.
- When no explicit market quote exists, stock position math falls back to average cost rather than the last execution price. Creating a trade no longer implicitly overwrites `market_price`; only the explicit price-update action sets a quote.
- No migration or remote database query was needed. The new shared helper uses the already-loaded stock trades and holdings; it adds no network or Supabase egress.
- Validation: targeted ESLint, `npm test`, and `npm run build` passed. First build attempt caught a missing `quoteCurrency` type; this was corrected before the successful build.
- Release status: pending commit and a single push to `main`; let the Git integration create the production deployment. Do not run a second manual Vercel deployment.

## 2026-12-10: report stock activity instead of stale holdings/fee cards

- Replaced the Reports stock holdings count and low-value fee/tax card with a scope-aware stock activity summary.
- Month/year/range/all scopes now show buy investment amount (TWD settlement amount, fees included), buy count, per-ticker shares bought, and—when present—sale proceeds/count and shares sold. Buy/sell volumes remain separated; dividends are excluded from trading volume.
- Removed duplicate unit copy so `formatShares()` is not followed by a second `股`.
- No schema or query changes. Verification and release status to be appended after this change is tested and deployed.

## 2026-12-11: net same-day stock settlement and distinguish sells

- `groupStockSettlementTrades()` groups same stock + bank + settlement date cash flows. Buys are negative cash, sells/dividends positive; same-day buy/sell rows show the net (the 12/11 0050 example settles as +NT$5 from NT$4,769 sale proceeds less NT$4,764 purchase cost).
- Holdings shows a pending net settlement summary when both buy and sell legs share a settlement date, while keeping each original trade and its settle/edit controls visible for reconciliation.
- Liquidity and Cathay available-balance calculations now reserve pending net stock cash flow (`pending buys - pending sells`), so a same-day pair of NT$4,764 buy and NT$4,769 sell reserves only NT$5 instead of NT$4,764. At settlement, the bank balance receives the same +NT$5 and the reservation clears, so it does not create a double gain.
- Home and Calendar now show one net cash movement for grouped settled trades, and the movement detail sheet retains every underlying trade with per-trade edit links. Zero-net events remain visible as records.
- Recent stock trade rows use distinct soft blue buy and soft rose sell badges/backgrounds.
- Reports show period net invested cash (buy amounts minus net sale proceeds), per-ticker period net share count, and current per-ticker holdings. Different stock symbols are never summed into one share total. Sale proceeds remain separate from buy investment.
- Added a unit scenario for the +NT$5 same-day 0050 buy/sell settlement in `src/lib/stocks.test.ts`.
- No migration or Supabase query added. `npm test`, production build, targeted ESLint, and `git diff --check` passed. Release follows by one push to `main`; do not run a separate Vercel deploy.

## 2026-12-11: Taiwan trade principal rounds down to whole TWD

- Taiwan stock notional is now floored to whole TWD before applying commission and tax. Example: 55 × NT$86.30 = NT$4,746.50; principal records as NT$4,746, and a NT$1 buy fee makes the cash total NT$4,747.
- Buy commission estimates, sell tax estimates, the fee-threshold hint, create preview, edit preview, and saved TWD trade totals use the same `taiwanStockGrossAmount()` rule. USD settlement remains based on actual entered TWD amount.
- Stock trade list keeps blue Buy and red Sell badges but no longer tints the entire sell row.
- Added tests for 55 × 86.30 floor and buy total with NT$1 commission. Existing saved trade can be corrected through Edit + Save; the update path applies the amount delta to its linked savings holding.
- Validation and deployment status to follow.

## 2026-12-13: exclude pending reimbursements from spend comparison

- `compareSummaries()` now compares out-of-pocket spending (`selfPay - reimbursablePending`) for both periods, clamped at zero. Pending reimbursements remain visible in the summary split and do not alter cash expense/balance until received.
- Month comparison copy now says「自付支出」to make clear that it excludes reimbursable amounts still awaiting settlement.
- Added a month-summary regression assertion showing pending reimbursement is excluded from the comparison.
- No schema/query changes. Validation/release status to follow.

## 2026-12-14: count unpaid borrowed expenses in spending

- Pending `borrowed_from` expenses now count in personal-spending summaries, category/month/year totals, trends, daily totals, and comparisons. The separate summary line `待還他人` shows the outstanding amount owed to the person who advanced the money.
- Cash expense totals and account balances still exclude these entries until the user records repayment, because no money has left the user's account yet. Reimbursable amounts still awaiting settlement remain excluded from spend comparisons; split shares are deducted only when marked repaid.
- The summary now tracks received reimbursements explicitly instead of deriving them as `expense - selfPay`, which is invalid when personal spend includes an unpaid borrowed expense.
- No database schema, migration, or Supabase query changes; this is local aggregation/UI logic and adds no egress.
- Validation/release status to follow.

## 2026-12-15: repair missing current-month recurring expense rows

- A recurring rule can show `last_posted` for the current month while its generated expense/hold row is absent locally. `postDueRecurring()` now checks the current due month when the rule marker already advanced and repairs only missing generated rows.
- Existing records, including soft-delete tombstones, count as present; this avoids duplicating rows or reviving an entry the user intentionally deleted. For split rent rules, the expense and held rows are checked independently.
- Follow-up `9fa7381`: a manual retry of one rule (`postDueRecurring(bookId, today, rule.id)` from the Recurring page / upcoming card) treats current-period tombstones as missing and restores them. Automatic runs (Home load, BookProvider) still respect tombstones, so an intentionally deleted entry is never revived without the user asking. Covered by `recurringRowExists()` tests.
- Added unit coverage for missing split rows, complete rows, and rules without a held amount. No schema/query changes; validation/release status to follow.

## 2026-12-15: simpler stock panel, auto settlement, one-tap buy reminders

- **Auto settlement**: `settleDueStockTrades()` (BookProvider, on load/focus/online) settles pending trades whose settlement date has arrived, when they have a funding bank or a linked recurring contribution. Selector `dueStockSettlements()` is unit-tested. New trades whose settlement date is already past save as settled. The per-row「已交割／取消交割」buttons are gone; undo lives in the trade editor's「已交割」checkbox (shows a warning that saving returns the money).
- **T+2 bug fixed**: `addBusinessDays()` now skips `TAIWAN_HOLIDAYS` (e.g. 12/23 buy settles 12/28, not the 12/25 holiday).
- **Stock panel layout** (`StockPortfolioPanel`): position cards show shares, average cost, cost basis, and 買進／賣出／股利 buttons (dividend recording existed but had no entry point). A「待交割」block lists pending net movements plus trades missing a funding bank. History is now a broker-style monthly「對帳單」: ‹ month › navigation, summary (淨收付、總付、總收、手續費、交易稅 via `summarizeStockStatement()`, tested against the 12/11 broker statement: net −18,919, fee 6, tax 4), then that month's rows; tapping a row opens the editor. History no longer grows unbounded on screen.
- **Buy reminders**: `src/lib/stock-reminders.ts` (`dueStockBuyReminders`, `stockBuyHref`, tested). Home shows `StockBuyReminderCard` on 0050 trading days without a buy that day, and for VOO from its monthly date until a buy is recorded that month. Calendar stock reminders link to `/holdings?buyStock=<id>&date=<date>`, which opens the buy sheet directly (only for dates up to today).
- Holdings: Cathay savings row now shows 可用餘額 prominently with 帳戶餘額 beneath (bank-app style).
- `npm test` now also runs `stock-reminders.test.ts` and `taiwan-business-day.test.ts`. No schema/migration/Supabase query changes.

## 2026-12-15: app-wide consistency and clarity pass

Audited by area (Home/Calendar, Holdings/Stocks/Reports, forms/settings) and fixed in parallel. No schema/migration changes.

- **Bugs fixed**: DCA fill-ins no longer double-reserve available cash (`summarizeStockPortfolio` pending totals only count bank-funded, non-DCA trades; DCA fills save as settled — tested). 待交割 rows show the real bank name. Calendar 交割 cell nets in/out with a sign (was summing absolute amounts). Calendar 0050 price no longer rounds 86.30 to $86. Reimbursement summary 實付 includes the fee. 15th 備款 marker only from 2026-12. Day summary no longer starts with a stray「·」.
- **Dead ends fixed**: stock trades can be deleted (edit sheet); stock holdings can be renamed/deleted (tap the name on the position card). 「從國泰交割」 before the settlement date now only assigns the bank (`assignStockTradeBank`) and lets auto-settlement move money on the date. Edit sheet's 已交割 checkbox replaced by status text; moving the date future/past unsettles/settles after save.
- **Design rules**: every dark/solid button and selected state replaced with the light styles (primary soft green, destructive soft red, selected tab white with ink border); confirm dialog, sync retry, maturity badges included. All inert `dark:` classes removed.
- **Consistent money**: `signedMoney()` / `MINUS` in `lib/format.ts`; all signed amounts use「−」(U+2212). Inflow green, outflow ink. Hard-coded「NT$」/「元」 replaced by `formatMoney`. Hard-coded「國泰」 copy replaced with the actual bank name.
- **Wording**: 報銷 only (no 核銷/銷帳; action「已收到」). Split vs borrowed are now 別人欠我/收到了 vs 我欠別人/已還他（列表: 收回 / 我已還）. 待繳卡費 everywhere. Day labels 支出 · 扣住 · 收入.
- **Simpler screens**: add/edit transaction forms show 金額 → 分類 → 備註 → 日期/帳戶, with advanced options under one「更多選項」row (auto-open when used); edit form title「編輯這筆」. Stock buy sheet shows 股數/單價/日期 + one summary line, fees/bank/settlement under「調整費用與交割」. Transaction rows show one inline action, undo actions in ⋯. Calendar cells show ≤2 amounts plus reminder dots; QuickAddFab hidden on /calendar. Recurring page lists rules first with「＋ 新增每月固定」sheet;「補記這期」only when needed. Budgets save on blur (no black 儲存 per row). BookSwitcher hidden with one book; AppShell account link removed (/more → 帳號設定 covers it). Reports stock block moved below categories (淨投入 = 買進 − 賣出 − 股利).
- (Resolved 2026-12-16) The Home add sheet no longer embeds the Recurring form; reimbursements go to 國泰 via `findReimbursementHolding()` with a clear error if missing.

## 2026-12-16 night pass (02:30–04:00, autonomous)

Full details: `docs/IMPROVEMENT_LOG.md`.

- **Credit cards are statement-aware** (`src/lib/credit-card.ts`): `totalUnpaidDebt` = closed statement (on/before last 8th) not yet paid; `nextCycleAccrued` = charges after closing (下期累積); `totalDebt`; `reservedForCards` (= totalDebt, used by 可用); `statementDate` / `dueDate` / `nextStatementDate`. Payments pay the closed bill first. Root cause of the stale 「待繳卡費 $656」: the old formula ignored the closing date. 「更新待繳卡費」 now sets the closed-bill amount only. Home card label: 「待繳卡費（12/24 截止）」; Holdings shows 待繳 and 下期累積 rows.
- **Reimbursement**: `findReimbursementHolding()` in `src/lib/reimbursement.ts` (國泰 savings only); throws 「找不到國泰活存…」 if missing.
- **Calendar**: no amounts in cells; markers (有記帳／股票／卡費／備款／已完成) with an always-visible legend; month total line; lg two-column layout (`src/lib/calendar-markers.ts`, `src/components/calendar/CalendarMarkers.tsx`).
- **Note suggestions** from full local history (`buildNoteIndex`/`suggestNotes` in `note-suggest.ts`, `useNoteIndex` hook); may prefill category when a note maps to one category ≥80%. Enter in the note field closes the keyboard (no longer submits).
- **Home add sheet**: recurring form removed; link 「設成每月固定 ›」 → `/recurring?new=1` opens the create sheet.
- **Reports**: new `StockReportCard` (`src/components/reports/`) using `summarizeStockPeriod()`; layout tidy on md+. Holdings: less explanatory text, 36px action buttons; stock 均價 uses `formatStockPrice` (was rounding/TWD-formatting USD).
- **RWD/PWA**: lg+ left side rail nav, wider containers (md 3xl / xl 5xl), BottomSheet centered dialog on md+, `color-scheme: only light`, light theme_color `#f3efe6`, auth pages network-only in SW, offline page restyled. Quick-add button now soft green (no solid fill).
- **Backup**: format v5 with validation, preview, merge vs 以備份為準, automatic safety backup + `record_restore_snapshot` undo, photos not yet in cloud included; nudge mounted on Home (30 days / 100 records rules, 14-day snooze). See the backup design paragraph in `docs/IMPROVEMENT_LOG.md`.
- **Sync / Supabase**: uploads re-stamp `updated_at` with upload time (fixes rows edited offline never reaching other devices); pull overlap 60s; coalesced syncs, push-only within 30s of a pull, cross-tab Web Locks; receipt retry backoff 30 min; recurring error no longer loops/re-uploads; BookProvider triggers throttled (10s). Estimated 70–85% fewer REST requests from edits.
- **Budgets**: duplicate budget rows deduped (`latestBudgetPerSlot`); clearing soft-deletes all copies.
- **Not done / follow-up**: `CRON_SECRET` is not set in Vercel production env — `/api/cron/reminders` then trusts the `x-vercel-cron` header; set a random `CRON_SECRET` in Vercel to harden. Borrowed pending expense in `monthSummary` doesn't subtract received reimbursements/settled splits (minor mismatch with category breakdown).

### Night pass follow-up (397e5ac, 636807d, 6688179)

- **Sync regression fixed (397e5ac)**: f469fc2 had re-stamped `updated_at` with upload time, letting stale offline edits/tombstone-less copies win on every device (live ~15 min). Reverted to edit-time stamps; added a daily full pull per device (`sync_state.last_full_pull_at`, recorded right after a full pull), a pre-upsert conflict guard (1 select per 150-row chunk; skips rows whose cloud copy is newer, then full-pulls), atomic `markLocalSynced`, queued reruns kept, and lock-wait skip with fallback after 3 skips. Remaining limitation: last-writer-wins depends on device clocks; a server-side `BEFORE UPDATE` trigger rejecting older `updated_at` would make it atomic (needs a migration — not done unattended).
- Review/QA fixes, Home 「本月投資進度」 (`src/lib/insights/investment-progress.ts`), Holdings card statement detail (`src/lib/insights/card-statement-detail.ts`), no-interest monthly interest fix, desktop FAB placement, PwaUpdatePrompt snapshot fix.
- Performance (6688179): indexed reads for invest/hold/credit-card rows, 200-row paging in Search and category detail; Search select-all only selects rendered rows.
- The run stopped at ~03:08 on the 5-hour usage limit; three in-flight agents (perf equivalence review, contrast tokens, second visual QA) produced nothing usable. Follow-ups are listed at the end of `docs/IMPROVEMENT_LOG.md`.

## 2026-12-16 morning follow-ups
- Reviewed 6688179 indexed queries: equivalent to the old whole-book scans.
- Visual QA round 2 done (calendar day panel, budgets, search, pending, settings backup, holdings detail, home insights). Fixed: InvestmentProgressCard now shows per-slot date chips + "本月買進 N 次"; BudgetsPage hides unset categories behind a toggle.
- Contrast: `--muted` #52625a; text #64748B→#556377, #16A34A→#15803D, #0284C7→#0369A1, #D97706→#B45309.
- New migration `029_stale_write_guard.sql` (BEFORE UPDATE trigger skipping writes with older `updated_at`). NOT applied yet: CLI has no access token here; apply via `npx supabase login` + `npx supabase db push`, or the SQL Editor.
- `CRON_SECRET` set in Vercel production (Secret). Cron route now only accepts the Bearer header. Note: Vercel has no `SUPABASE_SERVICE_ROLE_KEY` / VAPID env vars, so the reminder cron returns 503 (no-admin) until those are configured.
- Gotcha: piping a value into `vercel env add` from PowerShell leaves a trailing `\r`; Vercel then fails the build with `INVALID_CRON_SECRET`. Set secrets from bash with `node -e 'process.stdout.write(...)' | vercel env update NAME production --sensitive`.

## 2026-12-16 stocks: FIFO + US 圈存 flow
- `recomputeStockPosition` now uses FIFO lots (same-day buys before sells); matches 國泰 庫存成本 (test in stocks.test.ts). `resyncStockHoldings(bookId)` runs on panel mount and rewrites stored cost fields only when they differ.
- US (複委託) trades can be saved as pending 圈存: `total_amount` is the 圈存/estimate; `dueStockSettlements` skips US holdings; `confirmUsStockTrade(tradeId, actualTwd)` sets the real TWD + fx and settles. `awaitsTwdConfirmation(trade, holding)` drives the UI (圈存中 block, ≈ amounts).
- Deep link `buyStock` accepts a ticker and prefill params shares/price/fee/twd. Fixed rAF-cancel bug that dropped deep-linked sheets.

## 2026-12-23 night pass: server routes, service worker, icons, docs

- Cron (`src/lib/push/dispatch.ts`): a failed query used to look like "no rows", so a Supabase error could send 「今天還沒記」 wrongly; now that user is skipped and counted in `failed` (HTTP 500 in the cron log). Card rows and trades are paged past PostgREST's 1000-row limit, otherwise the pushed bill amount would drift once the card has more history. One user's error no longer stops the rest. Pushes expire the same day (TTL).
- Morning and evening pushes have separate tags; the evening one used to replace the unread morning one without alerting.
- Service worker: every release re-downloads the 14 main pages and drops the old build's HTML. Before, HTML from the previous build stayed cached while its scripts were removed, so offline it could open blank. Pages also stay available offline for 30 days instead of 1, and fall back to the stored copy after 4 s on a bad connection. `/api/` is no longer cached by the worker. Cost: 14 static CDN files per device per release.
- Quotes: on an unplanned closure the last session is not labelled 盤中; a failing source is asked every 5 minutes instead of every minute; while today's close is pending the CDN keeps yesterday's for 10 minutes only and never serves it stale.
- Security headers for all responses in `next.config.ts`.
- Icons: same ring mark, centred and anti-aliased; `scripts/generate-icons.mjs` now generates what is actually used.
- Verified with unit tests (stubbed fetch / fake database) and Chrome offline and update runs against a local production build. Real push delivery and the live upstreams were not exercised.

## 2026-12-28 US dividends and automatic backup status

- Home dividend card also covers 美股: `/api/dividends/us` (Yahoo chart data, CDN 12 h; Finnhub's dividends are paid only). Yahoo lists a dividend from its ex date on, so there is no notice before it. TWD is an estimate: shares held before the ex date × dividend × 70% × the book's rate; the arrival day is ex date + 7. 「記錄股利」 prefills the USD before tax (`amount` in the link), the real TWD is typed in.
- Fixed in the same card: a fast answer could be overwritten by the empty stored list, hiding the notice until the next open.
- 「備份」 page shows the last weekly backup (`AutoBackupStatus`, `/api/backup/status`), red after 8 days. The owner also sees sleep / health / workout, read from the workout app's public dates-only endpoint. One Blob list per page open.

## 2026-12-28 backup alert, month and year review

- `runBackupAlert` runs with the morning digest: on Wednesday and Thursday only (backups are saved early Monday) it pushes to the owner (`APPS_OWNER_ID`) when record / sleep / health / workout has no backup for more than 8 days or cannot be read. Healthy weeks send nothing.
- `ReviewPopup` on Home: the first visit of a month shows last month's review; January shows the year with a December tab. Closing it stores `record_review_seen` (YYYY-MM) on that device. It stays away when opened from a reminder (`/#quick-add`) or when there is nothing recorded.
- Reports has 「看 … 回顧」 for month and year (`finishedReview`: a period that is not over shows the last finished one). `/reports?scope=month&year=&month=` works too.
- The comparison is hidden when the earlier period was only partly recorded.
- Dividends were only visible inside a small 「已實現（含股利）」 line: the stock card now has its own 「已領股利」, the overview a total, and the ledger row says where it is counted (`movementNote`).

## 2026-12-28 stock app updates by itself

- Replaces the link that carried the trades and the reminder below. 持股總覽 has 「開股票練習本」: the link carries a connection code valid for a day (`GET /api/stock-app`, signed in). The stock app swaps it for a lasting one and from then on asks `POST /api/stock-app` when it is opened or shown again.
- The answer is `stockAppPayload` of that account only, read with the service role and only the columns it needs. No accounts, balances, spending, notes or book names; nothing can be written. A failed table read is an error (502), never a shorter list.
- Codes are signed, not stored (`src/lib/stock-app-code.ts`): no table, no migration, no database writes. A new `STOCK_APP_SECRET` disconnects every device.
- Only the origin in `NEXT_PUBLIC_STOCK_APP_URL` may read the answer in a browser. If the shape of the link or the answer changes, release the stock app first.
- `rowsOf` / `allRowsOf` moved from `push/dispatch.ts` to `src/lib/supabase/rows.ts`.

## 2026-12-28 stock app reminder (replaced the same day)

- The stock app only updates through the 「帶到股票練習本」 link; nothing is sent by itself. The message after saving a buy or sell now carries that button, and 持股總覽 says when this device has buys or sells it has not handed over (`stockAppMark`, stored per account in `record_stock_app_sent:<user>`; dividends, quotes and `updated_at` do not count).

## 2026-12-29 recovery when a file is missing at start, package advisories

- One script or style file that failed while the app opened left it on the loading screen, and an installed app has no reload button. `start-reload.ts` reloads after 2 s, once more after 8 s, then leaves a button; it also shows the button when a screen marked `data-starting` is still there after 20 s. The layout renders it twice on purpose (Chrome runs the module first, Safari the plain one).
- It shares its count with `chunk-reload.ts` under `record:chunk-reload-at` ("time count"): two automatic reloads a minute at most, also together with ErrorBoundary.
- The second try waits because Vercel serves old and new files mixed for up to 8.5 s after a release (measured on another app of this account).
- `npm audit` is 0: `overrides` for `serialize-javascript` 7 and for `semver` under next-pwa. Both are build tools only.
- Verified with Chrome and WebKit against a local build with dummy addresses: each of the 19 start files missing once, for 8.5 s, always, or never answering, plus normal and offline visits. On the live site: normal, one file missing, offline. A real iPhone and signed-in screens were not exercised.

## 2026-12-29 intraday 台股 price often missing

- 證交所即時行情 only fills `z` when the current snapshot has a trade. Most of the time it is "-" (0050: 11 of 11 looks in mid-session), which was read as "no trade yet": `/api/quotes/tw?live=1` answered 502 and the page kept the previous price. `parseTwseLive` now takes the last trade from the `trade` field, with its own time, once there is volume today. Some connections to the exchange also hang in mid-session (one stayed silent for 20 s while seven others answered in 3 to 4), so the route gives up after 7 s and asks once more.

## 2026-12-29 dividend notices of 台股 ETFs

- 除權除息預告表 (TWT48U) leaves an ETF's amount empty until shortly before the ex date, and rows without an amount were skipped: an ETF such as 0050 would have had no notice. ETFs (codes starting with 00) now come from 證交所「ETF 分配收益」, which also has the pay date and still lists an event after its ex date. Stocks keep using TWT48U.
- `cashDividend: 0` = not announced: the card says 「每股金額還沒公布」 and 「記錄股利」 opens the form without an amount.
- An answer in another shape counts as a failure (502 when nothing could be read), never as "no dividends". The table filters by whole years and is asked once for all ETFs.
- Verified with the live table and, for the card, Chrome with made-up holdings. No real ETF of the user has gone ex since the notice exists.
