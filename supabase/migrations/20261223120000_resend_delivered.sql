-- 2026-12-23. Clear resends from the queue (Joel).
--
-- Nothing ever set invoice_resends.status = 'delivered', so a resend on a load stayed in the Exceptions queue for good
-- and blocked the same invoice from being queued again. A supervisor now marks it delivered. It keeps its load_id,
-- so _lm_load_items still lists it on that load's sheets and driver copy.
--
-- Rollback: drop function public.dispatch_resend_delivered(bigint); restore _lm_load_items from 20261203220000;
-- the two columns can stay.

alter table public.invoice_resends
  add column delivered_by_name text,
  add column delivered_at timestamptz;

create or replace function public._lm_load_items(p_load_id bigint)
returns table (shipment_nbr text, invoice_ref text, src_load_id bigint, is_resend boolean)
language sql stable security definer set search_path = public as $$
  select ls.shipment_nbr, null::text, ls.load_id, false
    from load_shipments ls where ls.load_id = p_load_id
  union all
  select r.shipment_nbr, r.invoice_ref,
         coalesce((select x.load_id from load_shipments x where x.env = r.env and x.shipment_nbr = r.shipment_nbr), p_load_id),
         true
    from invoice_resends r
   where r.load_id = p_load_id and r.status in ('loaded', 'delivered') and r.shipment_nbr is not null
     and not exists (select 1 from load_shipments y where y.load_id = p_load_id and y.shipment_nbr = r.shipment_nbr)
$$;

-- Only once the trucker is locked in. exceptions.html shows the button for the same load statuses.
create function public.dispatch_resend_delivered(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _resend_entry_require();
  update invoice_resends r set status = 'delivered', delivered_by_name = dispatch_actor_name(), delivered_at = now()
    from loads l
   where r.id = p_id and r.status = 'loaded' and l.id = r.load_id
     and l.status in ('confirmed', 'writing', 'done', 'partial');
  if not found then raise exception 'That load has not been confirmed yet, or the resend is no longer on it'; end if;
end $$;

revoke all on function public.dispatch_resend_delivered(bigint) from public, anon;
grant execute on function public.dispatch_resend_delivered(bigint) to authenticated;
