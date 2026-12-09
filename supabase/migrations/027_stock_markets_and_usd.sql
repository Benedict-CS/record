-- Extend stock records for TW equities and USD quoted US equities settled in TWD.

alter table public.books
  add column if not exists stock_usd_twd_rate numeric(12, 6);

alter table public.holdings
  alter column market_price type numeric(18, 6),
  add column if not exists market text not null default 'TW',
  add column if not exists currency text not null default 'TWD',
  add column if not exists native_cost_basis numeric(18, 6) not null default 0,
  add column if not exists buy_schedule_days smallint[] not null default '{}',
  add column if not exists monthly_budget numeric(14, 2) not null default 0;

alter table public.holdings
  add constraint holdings_stock_market_check check (market in ('TW', 'US')),
  add constraint holdings_stock_currency_check check (currency in ('TWD', 'USD'));

update public.holdings
set market = 'TW', currency = 'TWD', native_cost_basis = cost_basis
where kind = 'stock' and market = 'TW' and currency = 'TWD' and native_cost_basis = 0 and cost_basis > 0;

alter table public.stock_trades
  alter column shares type numeric(16, 5),
  alter column price type numeric(18, 6),
  add column if not exists native_amount numeric(18, 6) not null default 0,
  add column if not exists native_fee numeric(18, 6) not null default 0,
  add column if not exists native_tax numeric(18, 6) not null default 0,
  add column if not exists fx_rate numeric(12, 6),
  add column if not exists fee_twd numeric(14, 2) not null default 0,
  add column if not exists tax_twd numeric(14, 2) not null default 0,
  add column if not exists funded_by_dividend boolean not null default false;

update public.stock_trades
set native_amount = case when action = 'dividend' then total_amount else shares * price end,
    native_fee = fee,
    native_tax = tax,
    fee_twd = fee,
    tax_twd = tax
where native_amount = 0 and (total_amount > 0 or shares > 0);

notify pgrst, 'reload schema';
