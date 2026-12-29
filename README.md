# Record — simple personal money app (PWA)

English name: **Record** (Chinese UI: **記帳本**).  
Offline-first: Next.js + Dexie (browser storage) + Supabase Auth/Postgres. Syncs when you sign in and go online. Deploy on Vercel.

| Doc | What it is |
|-----|------------|
| [SETUP.md](SETUP.md) | How to set up Supabase + Vercel (Traditional Chinese, step-by-step) |
| [AUTH.md](AUTH.md) | Login / register / sync behaviour |
| [AGENTS.md](AGENTS.md) | Notes for AI coding agents (Next.js rules + this project) |

Live site: https://record.benedicttiong.site

## Features

- **TWD / MYR book switcher** — separate money books per currency
- Account-name login (`benedict`) + password; cloud sync when signed in
- Income / expense / **hold（扣住）** offline. Transfer exists only as old rows; new entries are not transfers
- Accounts and categories (expense + income; defaults include meals, 運動, 機車, 請客, 水果; **其他支出 / 其他收入** stay last)
- Soft-delete categories stay deleted across seed + sync
- **Holdings / 存款** — cash, savings, deposits, funds, e-wallets; annual rate with interest preview; pie chart
- Bank expenses can debit a chosen holding
- **Net worth** = holdings only (day-to-day accounts are cash flow; outstanding holds shown as a footnote)
- **待報銷** on expenses; 銷帳 from 待處理. Treat tag (`請客`) is a flag, not a second category
- **每月固定** — salary, rent, subscriptions, and 定期定額 into a fund; optional end month
- Month summary: 花費 / 被扣住 / 實際花掉 / 結餘 (holds stay in that month’s 花費 even after 已退回; refund income does not inflate 結餘)
- Reports: month, year (YTD vs the same day last year), and **全部** from 2020 through today
- **總資產** at the top of Reports: savings + stocks − unsettled trades − unpaid card bills, with a line of every month end since 2026-12 (kept automatically for signed-in accounts)
- Home list from 2020; jump any month; year arrows skip a year; future years stay hidden until a booking exists
- Calendar day view; search notes and amounts（更多 → 搜尋）
- 待處理 inbox for open holds and unreimbursed expenses (not on the home list)
- Annual and monthly budgets. A year without its own amount uses the last one（標「沿用 2026 年」）, and December already opens next year; amount keypad (amount **0** allowed, e.g. 請客)
- CSV export; JSON backup; weekly automatic backup of signed-in accounts; import 豬豬記帳 history into the TWD book (through 2025; occupied months skipped)
- Privacy page + delete signed-in account (`/privacy`, `/delete-account`)
- Daily reminder at a chosen time: home card「今天記了沒」plus an optional system notification. Signed-in devices can also get Web Push with the app closed: a morning digest (buy days, card bill) and the evening reminder at 20:00, 21:00 or 22:00. A free Vercel cron can be up to an hour off
- Receipt photo on a booking (local first; Storage upload after `018`)
- Split an expense with named shares
- Compact `/today` page + PWA shortcut (not a real iOS home-screen widget)
- **Stocks** — 台股 and US holdings with FIFO cost, settlement, dividends, and daily or intraday quotes; an optional button connects a separate stock app, which then reads the stock trades (only those, read-only) each time it opens
- Installable PWA · light UI only (**no dark mode**)

## Local setup

1. Install dependencies:

```bash
npm install
```

2. Copy env and fill Supabase values (optional for local-only):

```bash
cp .env.example .env.local
```

3. In the [Supabase SQL Editor](https://supabase.com/dashboard), run migrations **in order** `001` → `033` (see [SETUP.md](SETUP.md)).

4. Enable **Email** auth in Supabase. Add redirect URL:

- Local: `http://localhost:3000/auth/callback`
- Production: `https://YOUR_DOMAIN/auth/callback`

5. Start:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). You can record money without signing in; data stays in the browser.

## Release

Push to `main` once. The Git integration builds and publishes production; do not push feature branches or also run `npm run deploy`, which would create a second production deployment. Before pushing:

```bash
npm test
npx tsc --noEmit -p .
npm run lint
npm run build
```

Env vars are listed in [SETUP.md](SETUP.md#53-環境變數一定要加). Only the two Supabase ones are required.

## Server routes

Everything else runs in the browser. All routes are free-tier friendly: answers are cached on the CDN, and the app asks only when a newer price should exist.

| Route | Source | CDN cache |
|-------|--------|-----------|
| `/api/quotes/tw?codes=` | TWSE after-trading file (OpenAPI copy as fallback) | 30 min; 10 min while today's close is still to come; 5 min if a code is missing |
| `/api/quotes/tw?codes=&live=1` | TWSE intraday | 60 s |
| `/api/quotes/us?symbols=` | Finnhub (`FINNHUB_API_KEY`) | same as above; 60 s while New York trades |
| `/api/dividends/us?symbols=` | Yahoo Finance chart data (no key) | 12 h |
| `/api/fx/usdtwd` | 期交所 OpenAPI (fallback open.er-api.com) | up to 3 h, never past midnight in Taipei |
| `/api/dividends/tw?codes=` | TWSE ex-dividend notices (stocks) and distributions (ETFs) | 6 h |
| `/api/cron/digest`, `/api/cron/reminders?slot=` | Vercel Cron, `Authorization: Bearer $CRON_SECRET` only | none |

Parameters must be sorted and exact, otherwise the answer is 400 (a variant would bypass the CDN cache).

## Offline and updates

- Pages are static shells; the data is in IndexedDB. `worker/index.js` downloads the main pages with every release and swaps them in when the new worker activates, so offline pages always match the stored scripts.
- Page requests try the network first and use the stored copy after 4 seconds. `/api/`, `/auth/` and Supabase are never cached by the worker.
- A new version activates by itself; the open page then shows「有新版本已就緒」and reloads only when tapped.
- If a script or style file fails to load while the app opens, the page reloads itself, at most twice a minute. If that does not help, or it is still loading after 20 seconds, a「點一下重新載入」button appears (`src/lib/start-reload.ts`).
- Icons come from `node scripts/generate-icons.mjs`.

## Sync model

- Writes go to the browser first (`sync_status: pending`).
- When online and signed in: pull remote changes, then push pending rows.
- Soft deletes use `deleted_at`. Pending local deletes are not overwritten by older live remote rows.
- Conflict rule: last-write-wins via `updated_at`.
- Pulls are paged so history past the first thousand rows still downloads. After a schema change that widens the window, the client may full-sync once.

## Scripts

```bash
npm run dev
npm run build
npm run start
npm run lint
npm run test
npm run health   # tests + TypeScript, one line per file
```
