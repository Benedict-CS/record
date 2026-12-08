-- 026_fees_and_stocks.sql: Support transaction fee tracking and stock portfolio/trades.

alter table public.transactions
  add column if not exists fee_amount numeric;

alter table public.holdings
  add column if not exists ticker text,
  add column if not exists shares numeric(16, 4) not null default 0,
  add column if not exists cost_basis numeric(14, 2) not null default 0,
  add column if not exists market_price numeric(14, 4),
  add column if not exists realized_pnl numeric(14, 2) not null default 0;

create table if not exists public.stock_trades (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id uuid not null references public.books (id),
  holding_id uuid not null references public.holdings (id),
  bank_holding_id uuid references public.holdings (id) on delete set null,
  action text not null check (action in ('buy', 'sell', 'dividend')),
  trade_date date not null,
  settlement_date date,
  settlement_status text not null default 'settled' check (settlement_status in ('settled', 'pending')),
  shares numeric(16, 4) not null default 0 check (shares >= 0),
  price numeric(14, 4) not null default 0 check (price >= 0),
  fee numeric(14, 2) not null default 0 check (fee >= 0),
  tax numeric(14, 2) not null default 0 check (tax >= 0),
  total_amount numeric(14, 2) not null default 0 check (total_amount >= 0),
  source_tx_id uuid references public.transactions (id) on delete set null,
  note text not null default '',
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  client_id text not null
);

create index if not exists stock_trades_user_updated_idx
  on public.stock_trades (user_id, updated_at);

create index if not exists stock_trades_book_date_idx
  on public.stock_trades (book_id, trade_date);

create index if not exists stock_trades_holding_idx
  on public.stock_trades (holding_id);

alter table public.stock_trades enable row level security;

drop policy if exists "stock_trades_select_own" on public.stock_trades;
create policy "stock_trades_select_own"
  on public.stock_trades for select
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock' and h.deleted_at is null
    )
  );

drop policy if exists "stock_trades_insert_own" on public.stock_trades;
create policy "stock_trades_insert_own"
  on public.stock_trades for insert
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock'
    )
    and (bank_holding_id is null or exists (
      select 1 from public.holdings b
      where b.id = stock_trades.bank_holding_id and b.book_id = stock_trades.book_id and b.user_id = auth.uid()
        and b.kind = 'savings'
    ))
  );

drop policy if exists "stock_trades_update_own" on public.stock_trades;
create policy "stock_trades_update_own"
  on public.stock_trades for update
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock'
    )
  )
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock'
    )
    and (bank_holding_id is null or exists (
      select 1 from public.holdings b
      where b.id = stock_trades.bank_holding_id and b.book_id = stock_trades.book_id and b.user_id = auth.uid()
        and b.kind = 'savings'
    ))
  );

drop policy if exists "stock_trades_delete_own" on public.stock_trades;
create policy "stock_trades_delete_own"
  on public.stock_trades for delete
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock'
    )
  );

notify pgrst, 'reload schema';
