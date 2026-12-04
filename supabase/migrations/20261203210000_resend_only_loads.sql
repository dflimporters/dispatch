-- 2026-12-03. Resends on any load, and resend-only loads (Joel).
--
-- Joel: a resend can be (a) a whole load of its own with no normal loading to add it to, (b) invoices that join a
-- load that already exists today, or (c) wait in the queue for a batcher. The goods are already picked and sit in
-- the loading bay, so there is no picking, checking or Acumatica writeback for a resend.
--
-- 1. dispatch_load_action 'send': a load may be sent with resends only (no shipments).
-- 2. dispatch_confirm_load: a load with no shipments has nothing to write to Acumatica, so locking in the trucker
--    finishes it: status 'done', check_status 'confirmed' (so it never shows up in the picking / checker queues).
--    The pages skip the dispatch-acu "apply" call for such a load.
-- 3. dispatch_resend_assign / unassign: allowed on a load in any status (draft, with the liaison, confirmed,
--    written), not only drafts. A resend never changes what is written to Acumatica.
--
-- Rollback: re-run the older definitions in 20260928120000_dispatch_loads.sql (send check = shipments only,
-- confirm without the no-shipment branch) and the draft-only resend functions in 20261203200000_invoice_resends.sql.

create or replace function public.dispatch_load_action(p_id bigint, p_action text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare l loads;
begin
  if p_action = 'send' then
    perform _dispatch_require('batcher');
    l := _dispatch_lock(p_id, array['draft']);
    if not exists (select 1 from load_shipments where load_id = p_id)
       and not exists (select 1 from invoice_resends where load_id = p_id and status = 'loaded') then
      raise exception '% has no shipments or resend invoices', l.load_nbr;
    end if;
    if l.truck_type is null then raise exception 'Pick a truck type for % first', l.load_nbr; end if;
    update loads set status = 'ready', sent_by = auth.uid(), sent_at = now(), returned_note = null where id = p_id;
  elsif p_action = 'pull_back' then
    perform _dispatch_require('batcher');
    l := _dispatch_lock(p_id, array['ready']);
    update loads set status = 'draft' where id = p_id;
  elsif p_action = 'return' then
    perform _dispatch_require('clerk');
    l := _dispatch_lock(p_id, array['ready']);
    if coalesce(trim(p_note), '') = '' then raise exception 'Say why it''s going back to the batcher'; end if;
    update loads set status = 'draft', returned_note = trim(p_note) where id = p_id;
  elsif p_action = 'unconfirm' then
    perform _dispatch_require('clerk');
    l := _dispatch_lock(p_id, array['confirmed']);
    if exists (select 1 from load_shipments where load_id = p_id and result is not null) then
      raise exception '% has already been partly written to Acumatica', l.load_nbr;
    end if;
    update loads set status = 'ready', confirmed_by = null, confirmed_at = null where id = p_id;
    update load_shipments set ship_via_before = null where load_id = p_id;
  elsif p_action = 'unstick' then
    perform _dispatch_require('clerk');
    l := _dispatch_lock(p_id, array['writing']);
    if l.updated_at > now() - interval '5 minutes' then raise exception '% is still being written; wait a few minutes', l.load_nbr; end if;
    update loads set status = 'partial' where id = p_id;
  else
    raise exception 'Unknown action %', p_action;
  end if;
  perform _dispatch_log(l, p_action, p_note);
end $$;

create or replace function public.dispatch_confirm_load(p_id bigint, p_ship_via text, p_contractor text, p_notes text) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n loads; bad text;
begin
  perform _dispatch_require('clerk');
  l := _dispatch_lock(p_id, array['ready']);
  p_ship_via := nullif(trim(p_ship_via), '');
  if p_ship_via is null then raise exception 'Pick the trucker''s Ship Via'; end if;
  if p_ship_via ilike 'BATCH%' then raise exception '% is a placeholder, not a trucker', p_ship_via; end if;
  if not exists (select 1 from ship_via_codes where ship_via = p_ship_via) then
    raise exception '% isn''t a Ship Via code in Acumatica', p_ship_via;
  end if;

  select string_agg(ls.shipment_nbr || coalesce(' (' || s.status || ')', ' (not found)'), ', ') into bad
    from load_shipments ls
    left join _dispatch_shipments(l.env) s on s.shipment_nbr = ls.shipment_nbr
   where ls.load_id = p_id
     and (s.shipment_nbr is null or s.status not in ('On Hold', 'Open'));
  if bad is not null then raise exception 'Send it back to the batcher; these aren''t open any more: %', bad; end if;

  update load_shipments ls set ship_via_before = s.ship_via
    from _dispatch_shipments(l.env) s
   where ls.load_id = p_id and s.shipment_nbr = ls.shipment_nbr;

  update loads set status = 'confirmed', ship_via = p_ship_via, contractor = nullif(trim(p_contractor), ''),
                   notes = nullif(trim(p_notes), ''), confirmed_by = auth.uid(), confirmed_at = now()
   where id = p_id returning * into n;

  -- Resends only: nothing to write to Acumatica, nothing to pick or check. Locking in the trucker finishes it.
  if not exists (select 1 from load_shipments where load_id = p_id) then
    update loads set status = 'done', applied_at = now(), check_status = 'confirmed'
     where id = p_id returning * into n;
  end if;

  perform _dispatch_log(n, 'confirm', n.notes,
    jsonb_build_object('shipments', (select jsonb_agg(shipment_nbr) from load_shipments where load_id = p_id),
                       'resends', (select jsonb_agg(invoice_ref) from invoice_resends where load_id = p_id and status = 'loaded')),
    null, n.ship_via, n.contractor);
end $$;

create or replace function public.dispatch_resend_assign(p_ids bigint[], p_load bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n int;
begin
  perform _dispatch_require('batcher');
  l := _dispatch_lock(p_load, array['draft', 'ready', 'confirmed', 'writing', 'done', 'partial']);
  update invoice_resends set status = 'loaded', load_id = l.id, loaded_by_name = dispatch_actor_name(), loaded_at = now()
   where id = any (p_ids) and status = 'queued' and env = l.env;
  get diagnostics n = row_count;
  if n <> coalesce(array_length(p_ids, 1), 0) then raise exception 'Some of those resends are no longer queued'; end if;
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
    update invoice_resends set status = 'queued', load_id = null, loaded_by_name = null, loaded_at = null
     where id = any (p_ids) and load_id = lid;
    perform _dispatch_log(l, 'move', 'Removed resend invoices', jsonb_build_object('resends', p_ids));
  end loop;
end $$;
