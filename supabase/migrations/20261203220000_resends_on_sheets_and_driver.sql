-- 2026-12-03. Resend invoices on the check-off sheets, the load sheet and the driver app (Joel).
--
-- A resend is a whole invoice for a shipment that is already picked, checked and sitting in the bay. It joins a
-- load through invoice_resends (not load_shipments), so nothing is written to Acumatica for it. For everything the
-- trucker and driver see, though, it has to look like one more invoice on the load. One helper,
-- _lm_load_items(load), lists a load's shipments plus its loaded resends; the four functions below read it instead
-- of load_shipments:
--   _lm_stop_rows   customers (stops) of the load; a resend joins its customer's stop, or makes a new one
--   _lm_snapshot    the driver app's stops / invoices / lines, copied at claim. A resend takes its line quantities
--                   from the ORIGINAL load's checker result (what really went out), and its invoice number from
--                   the resend row.
--   lm_check_sheet  trucker check-off (summary + detailed); each resend invoice is flagged "resend" with its
--                   original load number
--   lm_sheet        load sheet (QR page): stops, invoices, units
--
-- Rules added to the resend functions:
--   * A resend needs a shipment (the invoice's lines come from it): dispatch_resend_add refuses an invoice whose
--     shipment can't be found.
--   * Once a driver has claimed the load (lm_stops exist) the driver's copy is fixed, so resends can no longer be
--     added to or removed from it.
--   * Adding / removing a resend marks the printed sheet stale (loads.sheet_stale_at): "reprint".
--
-- Everything else in these four functions is unchanged (definitions copied from the live database).
-- Rollback: restore the four functions from 20261022210000_lm_claim.sql / 20261111120000_sheets_real_invoice_numbers.sql /
-- 20261123140000_shipment_gone_guard.sql, the resend functions from 20261203200000/20261203210000; drop _lm_load_items.

create function public._lm_load_items(p_load_id bigint)
returns table (shipment_nbr text, invoice_ref text, src_load_id bigint, is_resend boolean)
language sql stable security definer set search_path = public as $$
  select ls.shipment_nbr, null::text, ls.load_id, false
    from load_shipments ls where ls.load_id = p_load_id
  union all
  select r.shipment_nbr, r.invoice_ref,
         coalesce((select x.load_id from load_shipments x where x.env = r.env and x.shipment_nbr = r.shipment_nbr), p_load_id),
         true
    from invoice_resends r
   where r.load_id = p_load_id and r.status = 'loaded' and r.shipment_nbr is not null
     and not exists (select 1 from load_shipments y where y.load_id = p_load_id and y.shipment_nbr = r.shipment_nbr)
$$;
revoke all on function public._lm_load_items(bigint) from public, anon, authenticated;

create or replace function public._lm_stop_rows(p_load_id bigint)
returns table (customer_id text, customer_name text, address text, city text, phone text, zone text, seq int)
language sql stable security definer set search_path = public as $$
  select y.customer_id, y.customer_name, y.address, y.city, y.phone, y.zone,
         (row_number() over (order by y.zone nulls last, y.city nulls last, y.customer_name, y.customer_id))::int
    from (
      select coalesce(s.customer_id, '?') customer_id,
             max(coalesce(c.customer_name, s.customer_name)) customer_name,
             max(nullif(btrim(concat_ws(', ', c.address_line1, c.address_line2)), '')) address,
             max(nullif(btrim(c.city), '')) city,
             max(coalesce(nullif(btrim(c.phone1), ''), nullif(btrim(c.phone2), ''))) phone,
             max(coalesce(nullif(btrim(s.shipping_zone), ''), nullif(btrim(c.shipping_zone), ''))) zone
        from loads l
        join _lm_load_items(l.id) ls on true
        join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
        left join lateral (select * from customers cc where cc.customer_id = s.customer_id limit 1) c on true
       where l.id = p_load_id
       group by coalesce(s.customer_id, '?')) y
$$;

create or replace function public._lm_snapshot(p_load_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare l loads;
begin
  select * into l from loads where id = p_load_id;
  if not found then raise exception 'Load not found'; end if;
  if exists (select 1 from lm_stops where load_id = p_load_id) then return; end if;

  insert into lm_stops (load_id, customer_id, customer_name, address, city, phone, zone, seq_suggested, seq_final)
  select p_load_id, r.customer_id, r.customer_name, r.address, r.city, r.phone, r.zone, r.seq, r.seq
    from _lm_stop_rows(p_load_id) r;

  insert into lm_stop_invoices (stop_id, shipment_nbr, invoice_nbr)
  select st.id, ls.shipment_nbr, ls.invoice_ref
    from _lm_load_items(p_load_id) ls
    join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
    join lm_stops st on st.load_id = p_load_id and st.customer_id = coalesce(s.customer_id, '?');

  insert into lm_stop_lines (stop_id, shipment_nbr, line_nbr, inventory_id, description, uom, expected_qty)
  select st.id, sl.shipment_nbr, sl.line_nbr, sl.inventory_id, sl.description, sl.uom,
         coalesce(cl.final_qty, sl.shipped_qty)
    from _lm_load_items(p_load_id) ls
    join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
    join lm_stops st on st.load_id = p_load_id and st.customer_id = coalesce(s.customer_id, '?')
    join shipment_lines sl on sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr
    left join check_lines cl on cl.load_id = ls.src_load_id and cl.shipment_nbr = sl.shipment_nbr and cl.line_nbr = sl.line_nbr
   where coalesce(cl.final_qty, sl.shipped_qty) > 0;
end $$;

create or replace function public.lm_check_sheet(p_load_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l loads;
begin
  if auth.uid() is null or not dispatch_has_role() then
    raise exception 'Your account doesn''t have a dispatch role' using errcode = '42501';
  end if;
  select * into l from loads where id = p_load_id;
  if not found then raise exception 'Load not found'; end if;
  return jsonb_build_object(
    'load_nbr', l.load_nbr, 'load_date', l.load_date, 'wave', l.wave, 'env', l.env,
    'ship_via', l.ship_via, 'trucker', (select description from ship_via_codes where ship_via = l.ship_via),
    'truck_type', l.truck_type, 'check_status', l.check_status,
    'has_shipments', exists (select 1 from load_shipments where load_id = l.id),
    'gone', coalesce((select jsonb_agg(jsonb_build_object('shipment_nbr', g.shipment_nbr, 'order_nbr', g.order_nbr,
                                                           'customer_name', g.customer_name, 'lines', g.lines, 'touched', g.touched) order by g.flagged_at)
                        from load_gone_shipments g where g.load_id = l.id and g.ack_at is null), '[]'::jsonb),
    'recon', coalesce((
      select jsonb_agg(jsonb_build_object('inventory_id', t.inv, 'description', t.descr, 'uom', t.u, 'sheet', t.sheet, 'counted', t.counted) order by t.inv)
        from (select ci.inventory_id inv, max(sl.description) descr, max(sl.uom) u,
                     sum(coalesce(cl.final_qty, sl.shipped_qty)) sheet, max(ci.checked_qty) counted
                from check_items ci
                join load_shipments ls on ls.load_id = l.id
                join shipment_lines sl on sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr and sl.inventory_id = ci.inventory_id
                left join check_lines cl on cl.load_id = l.id and cl.shipment_nbr = sl.shipment_nbr and cl.line_nbr = sl.line_nbr
               where ci.load_id = l.id and ci.checked_qty is not null
                 and exists (select 1 from _dispatch_shipments(l.env) s where s.shipment_nbr = ls.shipment_nbr)
                 and not exists (select 1 from load_gone_shipments g where g.load_id = l.id and g.shipment_nbr = ls.shipment_nbr)
               group by ci.inventory_id
              having sum(coalesce(cl.final_qty, sl.shipped_qty)) <> max(ci.checked_qty)) t), '[]'::jsonb),
    'farthest', (select jsonb_build_object('zone', d.zone, 'label', d.label, 'km', d.km)
                   from _lm_stop_rows(p_load_id) r join zone_distance d on d.zone = upper(btrim(r.zone))
                  order by d.km desc, d.zone limit 1),
    'stops', coalesce((
      select jsonb_agg(jsonb_build_object(
               'seq', r.seq, 'customer_id', r.customer_id, 'customer_name', r.customer_name,
               'address', r.address, 'city', r.city, 'phone', r.phone, 'zone', r.zone,
               'shipments', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'shipment_nbr', ls.shipment_nbr,
                          'resend', ls.is_resend,
                          'orig_load_nbr', case when ls.is_resend then (select o.load_nbr from loads o where o.id = ls.src_load_id and o.id <> l.id) end,
                          'invoice_nbr', coalesce(
                              ls.invoice_ref,
                              (select i.invoice_nbr from lm_stop_invoices i join lm_stops st on st.id = i.stop_id
                                where st.load_id = l.id and i.shipment_nbr = ls.shipment_nbr and i.invoice_nbr is not null limit 1),
                              _lm_invoice_nbrs(ls.shipment_nbr, l.load_date)),
                          'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                                             'line_nbr', sl.line_nbr, 'inventory_id', sl.inventory_id, 'description', sl.description,
                                             'uom', sl.uom, 'qty', coalesce(cl.final_qty, sl.shipped_qty)) order by sl.line_nbr), '[]'::jsonb)
                                      from shipment_lines sl
                                      left join check_lines cl on cl.load_id = ls.src_load_id and cl.shipment_nbr = sl.shipment_nbr and cl.line_nbr = sl.line_nbr
                                     where sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr
                                       and coalesce(cl.final_qty, sl.shipped_qty) > 0)
                        ) order by ls.is_resend, ls.shipment_nbr), '[]'::jsonb)
                   from _lm_load_items(l.id) ls
                   join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
                  where coalesce(s.customer_id, '?') = r.customer_id))
             order by r.seq)
        from _lm_stop_rows(p_load_id) r), '[]'::jsonb));
end $$;

create or replace function public.lm_sheet(p_load_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare code text; l loads; units numeric;
begin
  code := lm_ensure_load(p_load_id);
  update loads set sheet_stale_at = null where id = p_load_id and sheet_stale_at is not null;
  select * into l from loads where id = p_load_id;
  select coalesce(sum(coalesce(cl.final_qty, sl.shipped_qty)), 0) into units
    from _lm_load_items(l.id) ls
    join shipment_lines sl on sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr
    left join check_lines cl on cl.load_id = ls.src_load_id and cl.shipment_nbr = sl.shipment_nbr and cl.line_nbr = sl.line_nbr
   where coalesce(cl.final_qty, sl.shipped_qty) > 0;
  return jsonb_build_object(
    'code', code, 'load_nbr', l.load_nbr, 'load_date', l.load_date, 'wave', l.wave, 'env', l.env,
    'ship_via', l.ship_via, 'trucker', (select description from ship_via_codes where ship_via = l.ship_via),
    'truck_type', l.truck_type, 'units', units,
    'stops', coalesce((
      select jsonb_agg(jsonb_build_object(
               'seq', r.seq, 'customer_id', r.customer_id, 'customer_name', r.customer_name, 'city', r.city, 'zone', r.zone,
               'shipments', (select coalesce(jsonb_agg(ls.shipment_nbr order by ls.is_resend, ls.shipment_nbr), '[]'::jsonb)
                               from _lm_load_items(l.id) ls
                               join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
                              where coalesce(s.customer_id, '?') = r.customer_id),
               'invoices', (select coalesce(jsonb_agg(coalesce(ls.invoice_ref, _lm_invoice_nbrs(ls.shipment_nbr, l.load_date)) order by ls.is_resend, ls.shipment_nbr), '[]'::jsonb)
                               from _lm_load_items(l.id) ls
                               join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
                              where coalesce(s.customer_id, '?') = r.customer_id),
               'resends', (select coalesce(jsonb_agg(ls.invoice_ref order by ls.invoice_ref), '[]'::jsonb)
                             from _lm_load_items(l.id) ls
                             join lateral (select * from _dispatch_shipments(l.env) x where x.shipment_nbr = ls.shipment_nbr) s on true
                            where ls.is_resend and coalesce(s.customer_id, '?') = r.customer_id))
             order by r.seq)
        from _lm_stop_rows(p_load_id) r), '[]'::jsonb));
end $$;

-- Resend rules ---------------------------------------------------------------------------------------------------
create or replace function public.dispatch_resend_add(p_env text, p_invoice text, p_reason text) returns bigint
language plpgsql security definer set search_path = public as $$
declare f jsonb; nid bigint;
begin
  perform _resend_entry_require();
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Say why it is being resent'; end if;
  f := dispatch_resend_lookup(p_env, p_invoice);
  if not (f->>'found')::boolean then raise exception 'Invoice % not found', p_invoice; end if;
  if jsonb_typeof(f->'queued') = 'object' then raise exception 'Invoice % is already queued for resend', p_invoice; end if;
  if nullif(f->>'shipment_nbr', '') is null then
    raise exception 'Found invoice %, but not its shipment, so the items can''t go on a load sheet', p_invoice;
  end if;
  insert into invoice_resends (env, invoice_ref, shipment_nbr, customer_id, customer_name, invoice_amount, reason,
                               orig_load_nbr, requested_name)
  values (p_env, f->>'invoice_ref', f->>'shipment_nbr', f->>'customer_id', f->>'customer_name',
          nullif(f->>'invoice_amount', '')::numeric, btrim(p_reason), f->>'orig_load_nbr', dispatch_actor_name())
  returning id into nid;
  return nid;
end $$;

create or replace function public.dispatch_resend_assign(p_ids bigint[], p_load bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n int;
begin
  perform _dispatch_require('batcher');
  l := _dispatch_lock(p_load, array['draft', 'ready', 'confirmed', 'writing', 'done', 'partial']);
  if exists (select 1 from lm_stops where load_id = l.id) then
    raise exception '% has already been collected by a driver; put the resend on another load', l.load_nbr;
  end if;
  update invoice_resends set status = 'loaded', load_id = l.id, loaded_by_name = dispatch_actor_name(), loaded_at = now()
   where id = any (p_ids) and status = 'queued' and env = l.env;
  get diagnostics n = row_count;
  if n <> coalesce(array_length(p_ids, 1), 0) then raise exception 'Some of those resends are no longer queued'; end if;
  update loads set sheet_stale_at = now() where id = l.id and exists (select 1 from lm_loads where load_id = l.id);
  perform _dispatch_log(l, 'move', 'Added resend invoices',
    jsonb_build_object('resends', (select jsonb_agg(invoice_ref) from invoice_resends where id = any (p_ids))));
end $$;

create or replace function public.dispatch_resend_unassign(p_ids bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare lid bigint; l loads;
begin
  perform _dispatch_require('batcher');
  for lid in select distinct load_id from invoice_resends where id = any (p_ids) and status = 'loaded' loop
    l := _dispatch_lock(lid, array['draft', 'ready', 'confirmed', 'writing', 'done', 'partial']);
    if exists (select 1 from lm_stops where load_id = l.id) then
      raise exception '% has already been collected by a driver; its resends can''t be taken off', l.load_nbr;
    end if;
    update invoice_resends set status = 'queued', load_id = null, loaded_by_name = null, loaded_at = null
     where id = any (p_ids) and load_id = lid;
    update loads set sheet_stale_at = now() where id = l.id and exists (select 1 from lm_loads where load_id = l.id);
    perform _dispatch_log(l, 'move', 'Removed resend invoices', jsonb_build_object('resends', p_ids));
  end loop;
end $$;
