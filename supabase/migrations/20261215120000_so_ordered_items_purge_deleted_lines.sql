-- Order lines deleted/replaced in Acumatica must leave the visible so_ordered_items table.
-- They are logged in so_ordered_items_deleted instead.
create table if not exists public.so_ordered_items_deleted (like public.so_ordered_items including defaults);
alter table public.so_ordered_items_deleted
  add column if not exists deleted_at timestamptz not null default now(),
  add column if not exists deleted_reason text;
alter table public.so_ordered_items_deleted enable row level security;
create index if not exists so_ordered_items_deleted_order_idx on public.so_ordered_items_deleted (order_nbr, line_nbr);
comment on table public.so_ordered_items_deleted is 'Lines removed from so_ordered_items because Acumatica no longer returns them (deleted or replaced on the sales order). Written by purge_stale_so_lines(); service role only. synced_at is when the line was last seen in Acumatica.';

create or replace function public.purge_stale_so_lines(p_run_started timestamptz)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  with stale as (
    delete from public.so_ordered_items l
    where l.synced_at < p_run_started
      and exists (select 1 from public.so_ordered_items x
                  where x.order_nbr = l.order_nbr and x.order_type = l.order_type
                    and x.synced_at >= p_run_started)
    returning l.*
  )
  insert into public.so_ordered_items_deleted
  select s.*, now(), 'line no longer in Acumatica' from stale s;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.purge_stale_so_lines(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_stale_so_lines(timestamptz) to service_role;

-- One-off clean-up of lines already left behind on recently refreshed orders (34 lines on 2026-12-15).
with stale as (
  delete from public.so_ordered_items l
  using (select order_type, order_nbr, max(synced_at) m from public.so_ordered_items group by 1,2) mx
  where mx.order_type = l.order_type and mx.order_nbr = l.order_nbr
    and mx.m > now() - interval '1 day'
    and l.synced_at < mx.m - interval '1 hour'
  returning l.*
)
insert into public.so_ordered_items_deleted
select s.*, now(), 'one-off clean-up: line no longer in Acumatica' from stale s;
