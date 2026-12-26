-- Stock count: a non-active item that gets counted is raised in Needs attention until the desk confirms it.
alter table public.sc_items add column checked_by text;

create function public.sc_item_check(p_event bigint, p_item text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_items set checked_by = dispatch_actor_name() where event_id = p_event and inventory_id = p_item;
  if not found then raise exception 'No such item'; end if;
  perform _sc_log('item_check', p_item, 'Non-active item confirmed as counted correctly');
end $$;

create function public.sc_checked_items(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(inventory_id), '[]'::jsonb) from sc_items where event_id = p_event and checked_by is not null);
end $$;

revoke all on function public.sc_item_check(bigint, text), public.sc_checked_items(bigint) from public, anon, authenticated;
grant execute on function public.sc_item_check(bigint, text), public.sc_checked_items(bigint) to authenticated;
