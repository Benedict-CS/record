# 完整設定指南（Supabase + Vercel + 本機）

本文件逐步說明 **Record（記帳本）** 要怎麼接雲端與部署：**要點哪裡、要複製哪個值、要貼到哪裡**。照著做即可完成雲端同步與部署。

英文專案名：**Record**（簡單好記；不要用 Ledger 這種難字）。中文介面名稱是「記帳本」。

---

## 目錄

1. [Supabase 專案與 API 金鑰](#1-supabase-專案與-api-金鑰)
2. [執行 SQL 遷移（資料表）](#2-執行-sql-遷移資料表)
3. [啟用 Email 登入與 Redirect URL](#3-啟用-email-登入與-redirect-url)
4. [本機 `.env.local`](#4-本機-envlocal)
5. [Vercel 部署](#5-vercel-部署)
6. [把 Vercel 網域加回 Supabase](#6-把-vercel-網域加回-supabase)
7. [之後如何重新部署](#7-之後如何重新部署)
8. [可選：不設 Supabase（僅離線）](#8-可選不設-supabase僅離線)

---

## 1. Supabase 專案與 API 金鑰

### 1.1 建立專案

1. 開啟瀏覽器，前往：**https://supabase.com**
2. 登入（可用 GitHub / 信箱）。
3. 進入 Dashboard 後，點 **New project**（新增專案）。
4. 填寫：
   - **Name**：專案名稱（例如 `record`）
   - **Database Password**：請自己設定並**妥善保存**（本 App 平常不需要這個密碼）
   - **Region**：選離你較近的區域
5. 點 **Create new project**，等待專案建立完成（約 1–2 分鐘）。

### 1.2 取得 Project URL（對應 `NEXT_PUBLIC_SUPABASE_URL`）

1. 在左側選單點 **Project Settings**（齒輪圖示，通常在左下角）。
2. 在設定頁左側點 **API**。
3. 在 **Project URL** 區塊，複製整串網址，形如：

   ```text
   https://xxxxxxxx.supabase.co
   ```

4. 這個值稍後會填入環境變數：`NEXT_PUBLIC_SUPABASE_URL`。

### 1.3 取得 anon public key（對應 `NEXT_PUBLIC_SUPABASE_ANON_KEY`）

仍在同一頁：**Project Settings → API**。

1. 找到 **Project API keys** 區塊。
2. 複製標示為 **`anon` `public`** 的那一把 key（長字串，通常以 `eyJ...` 開頭）。
3. 這個值稍後會填入：`NEXT_PUBLIC_SUPABASE_ANON_KEY`。

> **重要：** 請使用 **anon / public** key。  
> **不要**複製 **`service_role`** key。`service_role` 擁有完整權限，絕不可放進前端或 `NEXT_PUBLIC_*` 環境變數。

---

## 2. 執行 SQL 遷移（資料表）

必須依**順序**執行 SQL 遷移。每一份都是：打開檔案 → 全選複製 → 貼到 SQL Editor → Run。

### 2.1 打開 SQL Editor

1. 在 Supabase 專案左側選單點 **SQL Editor**。
2. 點 **New query**（新增查詢）。

### 2.2 依序執行這些檔案

在本專案目錄中，檔案位置為：

| 順序 | 檔案路徑 |
|------|----------|
| 1 | `supabase/migrations/001_init.sql` |
| 2 | `supabase/migrations/002_category_color_and_budgets.sql` |
| 3 | `supabase/migrations/003_books.sql` |
| 4 | `supabase/migrations/004_templates_and_balances.sql` |
| 5 | `supabase/migrations/005_holdings.sql` |
| 6 | `supabase/migrations/006_hold_transactions.sql` |
| 7 | `supabase/migrations/007_reimbursable_expense.sql` |
| 8 | `supabase/migrations/008_transaction_holding.sql` |
| 9 | `supabase/migrations/009_username_account.sql` |
| 10 | `supabase/migrations/010_transaction_tag.sql` |
| 11 | `supabase/migrations/011_recurring_rules.sql` |
| 12 | `supabase/migrations/012_recurring_span.sql` |
| 13 | `supabase/migrations/013_recurring_held_amount.sql` |
| 14 | `supabase/migrations/014_recurring_held_name.sql` |
| 15 | `supabase/migrations/015_recurring_income.sql` |
| 16 | `supabase/migrations/016_delete_own_account.sql` |
| 17 | `supabase/migrations/017_push_reminders.sql` |
| 18 | `supabase/migrations/018_receipts_splits.sql` |
| 19 | `supabase/migrations/019_haircut_tag.sql` |
| 20 | `supabase/migrations/020_laundry_tag.sql` |
| 21 | `supabase/migrations/021_haircut_laundry_categories.sql` |
| 22 | `supabase/migrations/022_annual_budgets.sql` |
| 23 | `supabase/migrations/023_borrowed_debt.sql` |
| 24 | `supabase/migrations/024_transaction_discount.sql` |
| 25 | `supabase/migrations/025_template_holding.sql` |
| 26 | `supabase/migrations/026_fees_and_stocks.sql` |
| 27 | `supabase/migrations/027_stock_markets_and_usd.sql` |
| 28 | `supabase/migrations/028_reimbursement_holding.sql` |
| 29 | `supabase/migrations/029_stale_write_guard.sql` |
| 30 | `supabase/migrations/030_card_unbilled.sql` |
| 31 | `supabase/migrations/031_reminder_digest.sql` |
| 32 | `supabase/migrations/032_allow_invest_transactions.sql` |
| 33 | `supabase/migrations/033_read_trades_of_deleted_stocks.sql` |

**每個檔案的操作步驟：**

1. 用編輯器打開該 `.sql` 檔。
2. `Ctrl+A` 全選 → `Ctrl+C` 複製。
3. 回到 Supabase **SQL Editor**，貼上內容。
4. 點右下角（或上方）**Run**（執行）。
5. 確認右下角顯示成功（Success / 無錯誤）。
6. 再開一個 **New query**，對下一份檔案重複同樣步驟。

執行完成後應有：`accounts`、`categories`、`transactions`、`budgets`、`books`、`templates`、`holdings`、`recurring_rules`，以及各表的 RLS 政策；`003` 會替子表加上 `book_id`；`005` 是存款／資產（定存、基金、電子錢包）；`006` 為交易「扣住（hold）」欄位（`hold_status`、`release_transaction_id`）；`007` 為待報銷；`008` 為銀行支出連動存款的 `transactions.holding_id`。如果專案早已跑過前面幾份，只要補跑尚未執行的遷移即可。銀行支出選活存／定存扣款之前，必須先跑 `008`，否則這類交易上傳會失敗。`009` 把既有的 Email 帳號改成帳號名稱 `benedict`（同一個人、同一本帳、密碼不變）。請在任何人用「benedict」註冊之前跑完，否則名稱會被佔走。`010` 為支出的請客標籤 `transactions.tag`。沒跑之前，標籤只留在這台裝置，同步會略過這個欄位。`011` 為每月固定扣款與定期定額。`012`–`015` 補結束月份、扣住金額／名稱、以及每月固定收入。沒跑這些之前，規則只留在這台裝置，其他帳目仍會照常同步。`016` 讓登入者可以刪除自己的雲端帳號。沒跑之前，App 裡的「刪除帳號」會失敗，雲端資料還在。`017` 存提醒時間與 Web Push 訂閱；沒跑之前，關掉 App 後的雲端推播不會生效，本機卡片與通知仍可用。`018` 為收據照片與分帳；沒跑之前照片只留在這台裝置，分帳同步會略過。`019`–`020` 為剪頭髮與洗衣交易標籤。`021` 將剪頭髮與洗衣升級為獨立分類，並將過往紀錄自動對應與遷移。`022` 支援整年年預算（放寬 `budgets.month` 允許 `0` 代表年預算）。`023` 他人先墊待還；`024` 折扣；`025` 範本連動存款；`026`–`027` 手續費、股票交易、美股與匯率；`028` 報銷入帳的活存；`029` 雲端擋掉較舊的覆寫；`030` 信用卡未出帳金額；`031` 早上推播的主題選擇。

> `027` 不能重跑：第二次會出現 `constraint "holdings_stock_market_check" already exists`，代表已經執行過，跳過即可。

---

## 3. 啟用 Email 登入與 Redirect URL

### 3.1 啟用 Email Provider

1. 左側選單點 **Authentication**。
2. 點上方或左側的 **Providers**。
3. 找到 **Email**，確認為 **Enabled**（啟用）。
4. 若有關閉 Email，請打開並 **Save**。App 畫面上填的是帳號名稱（例如 `benedict`），底層仍用 Email provider。
5. **Confirm email 必須關閉。** 帳號名稱沒有信箱可收驗證信，開著的話新帳號無法登入。
6. **Allow new users to sign up** 建好自己的帳號後關閉；要加人見 `AUTH.md`。

### 3.2 設定 Site URL 與 Redirect URLs

1. 仍在 **Authentication**，點 **URL Configuration**（有的介面在 Authentication → Settings）。
2. **Site URL**：
   - 本機開發可先填：`http://localhost:3000`
   - 部署到 Vercel 後，建議改成你的正式網域，例如：`https://your-app.vercel.app`
3. **Redirect URLs**（允許的回調網址）— **逐行新增**以下（把網域換成你的）：

   ```text
   http://localhost:3000/auth/callback
   http://localhost:3000/**
   https://YOUR_VERCEL_DOMAIN.vercel.app/auth/callback
   https://YOUR_VERCEL_DOMAIN.vercel.app/**
   ```

4. 點 **Save** 儲存。

> 若暫時還沒有 Vercel 網域，可先只加 localhost；部署後再回來補上（見第 6 節）。

---

## 4. 本機 `.env.local`

### 4.1 建立檔案

在專案根目錄（與 `package.json` 同層）建立檔案：`.env.local`。

也可從範例複製：

```bash
cp .env.example .env.local
```

（Windows PowerShell 可用：`Copy-Item .env.example .env.local`）

### 4.2 檔案內容範例

把下方兩行改成你在第 1 節複製的真實值：

```env
NEXT_PUBLIC_SUPABASE_URL=https://xxxxxxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.xxxxx
```

- `NEXT_PUBLIC_SUPABASE_URL` = Project Settings → API → **Project URL**
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` = Project Settings → API → **anon public** key

### 4.3 啟動本機

```bash
npm install
npm run dev
```

瀏覽器開啟：http://localhost:3000

修改 `.env.local` 後需要**重啟** `npm run dev` 才會生效。

---

## 5. Vercel 部署

前提：程式碼已推到 **GitHub**（或 GitLab / Bitbucket，Vercel 支援的來源）。

### 5.1 匯入專案

1. 開啟：**https://vercel.com** 並登入。
2. 點 **Add New…** → **Project**。
3. 從 Git 列表選你的 repo，點 **Import**。

### 5.2 Framework 設定

1. **Framework Preset** 選 **Next.js**（通常會自動偵測）。
2. Root Directory 維持預設即可（除非 monorepo）。
3. Build / Output 使用預設即可。

### 5.3 環境變數（一定要加）

在 Import 畫面的 **Environment Variables**（或之後 Project → Settings → Environment Variables）：

| Name | Value | 環境 |
|------|--------|------|
| `NEXT_PUBLIC_SUPABASE_URL` | 與本機相同的 Project URL | Production **與** Preview 都勾選 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 與本機相同的 anon public key | Production **與** Preview 都勾選 |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | `npx web-push generate-vapid-keys` 的 Public Key（可選，關掉 App 也要推播才需要） | Production **與** Preview |
| `VAPID_PRIVATE_KEY` | 同一組的 Private Key（不要放前端） | Production **與** Preview |
| `VAPID_SUBJECT` | `mailto:你的信箱` 或網站 URL | Production **與** Preview |
| `SUPABASE_SERVICE_ROLE_KEY` | Project Settings → API → **service_role**（只放 Vercel，不要 `NEXT_PUBLIC_`） | Production **與** Preview |
| `CRON_SECRET` | 自訂一串亂數，保護 `/api/cron/*`；沒設定時一律拒絕 | Production |
| `FINNHUB_API_KEY` | finnhub.io 免費金鑰（可選，美股報價才需要；不要 `NEXT_PUBLIC_`） | Production **與** Preview |
| `NEXT_PUBLIC_STOCK_APP_URL` | 另一個股票 App 的網址（可選，有設定才會出現「開股票練習本」按鈕） | Production |
| `STOCK_APP_SECRET` | 自訂至少 32 個字的亂數，簽「連線碼」用（可選，跟上一個一起設；只放 Vercel）。沒設定時按鈕只會打開網站，不會連接。**換掉它，所有已連接的裝置會一起斷線**，要各自重新按一次 | Production |

請勾選 **Production** 與 **Preview**，避免 Preview 部署無法登入／同步。  
Web Push 還要在 Supabase 跑 `017`。排程寫在 `vercel.json`：早上約 08:30 的待辦一次，晚上 20:00／21:00／22:00 各一次，只通知選了那個時間的人。Hobby 的 cron 每個排程一天一次，時間可能差到 1 小時。

每週一約 04:00（台灣）`/api/cron/backup` 會把每個帳號的完整備份（含已上傳的收據照片，最多 20 MB）存到 Vercel Blob 的私有空間 `record-backups`，各留 12 份。需要環境變數 `BLOB_READ_WRITE_TOKEN`（連結 Blob 空間時自動建立）。檔案可直接在 App 的還原畫面使用。

同一個空間也放每個月底記下的總資產（`assets/`），不用另外設定。

「備份」頁會顯示上次自動備份的日期（`/api/backup/status`，登入後開頁才查一次）；超過 8 天沒有新檔案會變紅字。可選：設定 `APPS_BACKUP_STATUS_URL`（另一個 App 公開的備份日期網址）與 `APPS_OWNER_ID`（帳號 id 前 8 碼以上），該帳號會一併看到睡眠、健康、健身的備份日期。

### 5.4 部署並複製網域

1. 點 **Deploy**。
2. 等待建置完成。
3. 在專案頁面複製網域，例如：`https://your-app.vercel.app`  
   （也可在 Project → Settings → Domains 查看。）

---

## 6. 把 Vercel 網域加回 Supabase

部署完成後，必須讓 Supabase 接受從 Vercel 回來的登入回調：

1. 回到 Supabase → **Authentication** → **URL Configuration**。
2. **Site URL** 可改為：`https://YOUR_VERCEL_DOMAIN.vercel.app`
3. 在 **Redirect URLs** 新增（若尚未加入）：

   ```text
   https://YOUR_VERCEL_DOMAIN.vercel.app/auth/callback
   https://YOUR_VERCEL_DOMAIN.vercel.app/**
   ```

4. **Save**。

之後在正式網域用 Email 登入，魔法連結才會正確導回 App。

---

## 7. 之後如何重新部署

### 平常上線：push `main` 一次

1. 先在本機確認全部通過：

   ```bash
   npm test
   npx tsc --noEmit -p .
   npm run lint
   npm run build
   ```

2. commit 後 push 到 `main` **一次**。Vercel 會由 Git 自動建置並上線。
3. Vercel → Deployments 看到 **Ready** 即完成。手機上的 App 會跳出「有新版本已就緒」。

不要另外 push 功能分支，也不要再跑 `npm run deploy`：兩者都會多出重複的部署。`npm run deploy` 只留給 Git 自動部署故障時手動使用。

### 只改環境變數

若只改了環境變數、沒改程式：

1. Vercel → Project → **Settings** → **Environment Variables** 更新後儲存。
2. 再到 **Deployments**，對最新一筆點 **⋯** → **Redeploy**，讓新變數生效。

---

## 8. 可選：不設 Supabase（僅離線）

若**不建立** `.env.local`，或留下空白／不填這兩個變數：

- App 仍可正常使用：記帳、帳戶、分類、帳簿切換等資料存在瀏覽器 **IndexedDB**。
- 不會連上雲端；登入／跨裝置同步不可用。
- 介面可能顯示「尚未設定 Supabase」或類似本機狀態，屬預期行為。

之後若要開啟同步，再依本文件第 1–4 節補上金鑰與 migration，登入後即可開始 pull / push。

---

## 快速檢查清單

- [ ] Supabase 專案已建立  
- [ ] 已複製 **Project URL** 與 **anon public**（不是 service_role）  
- [ ] SQL Editor 已依序執行 `001` → `033`
- [ ] Authentication → Providers → Email 已啟用  
- [ ] Redirect URLs 含 localhost 與正式網域 `/auth/callback`  
- [ ] 本機 `.env.local` 已填兩行 `NEXT_PUBLIC_*`  
- [ ] Vercel 已設定相同兩行環境變數（Production + Preview）  
- [ ] 部署後已把正式網域加回 Supabase Redirect URLs  
- [ ] push `main` 一次，Vercel Deployments 顯示 Ready 
