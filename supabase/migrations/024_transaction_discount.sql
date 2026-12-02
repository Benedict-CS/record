-- 024_transaction_discount.sql: Support point/coupon discounts on expenses.
-- Tracks discount amount and source while keeping amount as actual paid total.

alter table public.transactions
  add column if not exists discount_amount numeric,
  add column if not exists discount_source text;

notify pgrst, 'reload schema';
