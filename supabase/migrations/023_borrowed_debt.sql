-- 023_borrowed_debt.sql: Support borrowed expenses (他人代墊 / 待還款).
-- Allows tracking who paid on user's behalf and repayment status.

alter table public.transactions
  add column if not exists borrowed_from text,
  add column if not exists borrowed_amount numeric,
  add column if not exists borrowed_settled boolean;

notify pgrst, 'reload schema';
