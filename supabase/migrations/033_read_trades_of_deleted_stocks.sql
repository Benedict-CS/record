-- 026 hid the trades of a deleted stock from every read, so other devices never
-- received later changes to them, and uploading one was refused. Only the
-- "stock not deleted" condition goes; rows stay limited to their owner.
-- No data is changed; safe to run again.
drop policy if exists "stock_trades_select_own" on public.stock_trades;
create policy "stock_trades_select_own"
  on public.stock_trades for select
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.holdings h
      where h.id = stock_trades.holding_id and h.book_id = stock_trades.book_id and h.user_id = auth.uid()
        and h.kind = 'stock'
    )
  );

notify pgrst, 'reload schema';
