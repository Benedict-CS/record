-- Credit cards: the bank's 未出帳 (next statement) total entered by hand.
-- The app treats it as one charge on card_unbilled_as_of, so it rolls into
-- 待繳 when the next statement closes. Additive only; no data changes.

alter table public.accounts
  add column if not exists card_unbilled_amount numeric(14, 2),
  add column if not exists card_unbilled_as_of date;

notify pgrst, 'reload schema';
