-- Store where an acknowledged reimbursement was credited so 撤銷 can reverse it.
alter table public.transactions
  add column if not exists reimbursement_holding_id uuid references public.holdings (id) on delete set null;

create index if not exists transactions_reimbursement_holding_id_idx
  on public.transactions (reimbursement_holding_id)
  where reimbursement_holding_id is not null;

notify pgrst, 'reload schema';
