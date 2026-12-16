-- Server-side last-writer-wins guard for synced tables.
--
-- The client compares edit-time `updated_at` before upserting, but another
-- device can write between that check and the upsert. This trigger makes the
-- rule atomic: an UPDATE whose new `updated_at` is older than the stored one
-- is skipped (the newer row stays). Equal timestamps still apply, so server
-- jobs that update a row without touching `updated_at` keep working.
-- Inserts and deletes are unaffected. No data is changed by this migration.

create or replace function public.skip_stale_update()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at is not null
     and old.updated_at is not null
     and new.updated_at < old.updated_at then
    return null; -- keep the newer stored row
  end if;
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'books', 'accounts', 'categories', 'transactions', 'budgets',
    'templates', 'holdings', 'recurring_rules', 'stock_trades'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists skip_stale_update on public.%I', t);
      execute format(
        'create trigger skip_stale_update before update on public.%I
           for each row execute function public.skip_stale_update()',
        t
      );
    end if;
  end loop;
end;
$$;
