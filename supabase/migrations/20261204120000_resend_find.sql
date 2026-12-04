-- 2026-12-04. One search box on the Exceptions page: an invoice number OR a load number (Joel).
--
-- Load numbers are accepted however they are typed: L-1202-AM-01, l1202am01, 1202-AM-01, 1202AM01. Both sides are
-- reduced to letters and digits, and a missing leading L is added. If the same L-MMDD-AM-NN exists in more than one
-- year the newest wins.
--
-- A load result lists the load's invoices (one per shipment) so the supervisor can queue the whole load or just
-- some customers' invoices in one go (dispatch_resend_add_many; all or nothing).
--
-- Rollback: drop function public.dispatch_resend_find(text, text); drop function public.dispatch_resend_add_many(text, text[], text);

create function public.dispatch_resend_find(p_env text, p_q text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text; n text; inv jsonb; l loads;
begin
  perform _resend_entry_require();
  q := btrim(coalesce(p_q, ''));
  if q = '' then return jsonb_build_object('kind', 'none'); end if;

  inv := dispatch_resend_lookup(p_env, q);
  if (inv->>'found')::boolean then return inv || jsonb_build_object('kind', 'invoice'); end if;

  n := regexp_replace(upper(q), '[^A-Z0-9]', '', 'g');
  if n !~ '^L' then n := 'L' || n; end if;
  select * into l from loads
   where env = p_env and regexp_replace(upper(load_nbr), '[^A-Z0-9]', '', 'g') = n
   order by load_date desc, id desc limit 1;
  if not found then return jsonb_build_object('kind', 'none'); end if;

  return jsonb_build_object(
    'kind', 'load',
    'load', jsonb_build_object('id', l.id, 'load_nbr', l.load_nbr, 'load_date', l.load_date, 'wave', l.wave,
                               'status', l.status, 'ship_via', l.ship_via, 'contractor', l.contractor, 'truck_type', l.truck_type),
    'invoices', coalesce((
      select jsonb_agg(row_to_json(t)::jsonb order by t.customer_name, t.shipment_nbr)
        from (
          select ls.shipment_nbr, s.customer_id, s.customer_name, x.ref as invoice_ref, i.invoice_amount,
                 (select q2.status from invoice_resends q2 where q2.env = p_env and q2.invoice_ref = x.ref
                     and q2.status in ('queued', 'loaded') limit 1) as queued_status
            from load_shipments ls
            join lateral (select * from _dispatch_shipments(p_env) z where z.shipment_nbr = ls.shipment_nbr) s on true
            left join lateral (select coalesce(
                    (select v.reference_number from invoice_shipments v where v.shipment_nbr = ls.shipment_nbr
                      order by v.synced_at desc limit 1),
                    nullif(split_part(coalesce(_lm_invoice_nbrs(ls.shipment_nbr, l.load_date), ''), ', ', 1), '')) as ref) x on true
            left join so_invoices i on i.reference_number = x.ref
           where ls.load_id = l.id and ls.env = p_env) t), '[]'::jsonb));
end $$;

-- Queue several invoices with one reason. All or nothing: the first one that can't be queued stops the lot.
create function public.dispatch_resend_add_many(p_env text, p_invoices text[], p_reason text) returns int
language plpgsql security definer set search_path = public as $$
declare r text; n int := 0;
begin
  perform _resend_entry_require();
  if coalesce(array_length(p_invoices, 1), 0) = 0 then raise exception 'Tick at least one invoice'; end if;
  foreach r in array p_invoices loop
    perform dispatch_resend_add(p_env, r, p_reason);
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.dispatch_resend_find(text, text) from public, anon;
revoke all on function public.dispatch_resend_add_many(text, text[], text) from public, anon;
grant execute on function public.dispatch_resend_find(text, text) to authenticated;
grant execute on function public.dispatch_resend_add_many(text, text[], text) to authenticated;
