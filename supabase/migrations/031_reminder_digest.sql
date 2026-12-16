-- Morning push topics chosen in 帳號設定 → 通知 (0050 / VOO / 信用卡).
-- Additive only; existing rows default to every topic on.
alter table public.reminder_prefs
  add column if not exists digest jsonb not null default '{"stocks": true, "voo": true, "cards": true}'::jsonb;

notify pgrst, 'reload schema';
