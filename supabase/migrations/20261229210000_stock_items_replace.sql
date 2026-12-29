-- sync-stock-items used to empty stock_items_raw before fetching from Acumatica, so a failed
-- fetch (2026-12-29: a changed password) left the portal with no item list. The function now
-- fetches first and hands the whole list to this, which swaps it in one transaction.
-- truncate_stock_items_raw() is left in place, unused.
--
-- Rollback: redeploy the previous sync-stock-items, then drop function public.replace_stock_items_raw(jsonb);

create function public.replace_stock_items_raw(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_old integer; v_new integer := coalesce(jsonb_array_length(p_rows), 0);
begin
  -- Two runs at once would otherwise both insert.
  perform pg_advisory_xact_lock(hashtext('replace_stock_items_raw'));
  select count(*) into v_old from stock_items_raw;
  if v_new = 0 or v_new < v_old / 2 then
    raise exception 'Refusing to replace % item rows with %', v_old, v_new;
  end if;
  -- delete, not truncate: readers keep seeing the old list until this commits.
  delete from stock_items_raw where true;
  insert into stock_items_raw (inventory_id, description, item_status, item_class, warehouse,
                               on_hand, default_price, avg_cost, key_item, last_synced_at)
  select inventory_id, description, item_status, item_class, warehouse,
         on_hand, default_price, avg_cost, key_item, last_synced_at
    from jsonb_populate_recordset(null::stock_items_raw, p_rows);
  return v_new;
end $$;

revoke all on function public.replace_stock_items_raw(jsonb) from public, anon, authenticated;
grant execute on function public.replace_stock_items_raw(jsonb) to service_role;
