-- 定期定額 rows are stored as type = 'invest', which the check from 006 refuses,
-- so they never reached the cloud. Only widens the check; safe to run again.
alter table public.transactions
  drop constraint if exists transactions_type_check;

alter table public.transactions
  add constraint transactions_type_check
  check (type in ('income', 'expense', 'transfer', 'hold', 'invest'));

notify pgrst, 'reload schema';
