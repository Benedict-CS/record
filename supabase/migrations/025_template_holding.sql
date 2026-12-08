-- 025_template_holding.sql: Allow templates to specify which bank holding to move.
alter table public.templates
  add column if not exists holding_id uuid;

notify pgrst, 'reload schema';
