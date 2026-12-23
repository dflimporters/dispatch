-- 2026-12-16 (Joel, for Sales Support). When the checker zeroes EVERY line of a shipment and presses Confirm, the shipment
-- used to be left untouched in Acumatica ("delete or cancel it there"). dispatch-acu check_confirm now deletes it itself
-- (Acumatica can't cancel a shipment, only delete it), so the sales order goes back to open and can be re-processed.
-- Only when the whole shipment is zero: any line with quantity left means the normal lower-and-confirm path.
--
-- Unlike cancel_shipment this runs inside Confirm, so the load is 'confirming' (the cancel check would refuse), and nothing
-- needs to come off the truck (the checker counted zero), so it is not flagged in load_gone_shipments (that would block
-- Confirm for the rest of the load until a supervisor cleared it). The load log gets a 'shipment_released' event.
-- Service role only. Rollback at the bottom.

create or replace function public._release_zeroed_check(p_env text, p_nbr text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l loads;
begin
  select l2.* into l from load_shipments ls join loads l2 on l2.id = ls.load_id where ls.env = p_env and ls.shipment_nbr = p_nbr;
  if not found then raise exception 'Shipment % isn''t on a load here', p_nbr; end if;
  if l.check_status = 'confirmed' then raise exception '% is already confirmed', l.load_nbr; end if;
  if exists (select 1 from check_lines c where c.load_id = l.id and c.shipment_nbr = p_nbr and c.final_qty > 0)
     or not exists (select 1 from check_lines c where c.load_id = l.id and c.shipment_nbr = p_nbr and c.shipped_qty > 0) then
    raise exception 'Shipment % is not fully zeroed by the checker', p_nbr; end if;
  return jsonb_build_object('load_id', l.id, 'load_nbr', l.load_nbr);
end $$;
revoke all on function public._release_zeroed_check(text, text) from public, anon, authenticated;
grant execute on function public._release_zeroed_check(text, text) to service_role;

-- After Acumatica has deleted it: log it, take it off the load and out of the mirror.
create or replace function public._release_zeroed_done(p_env text, p_nbr text, p_actor text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c jsonb; l loads; v_ord text; v_cust text; v_lines jsonb;
begin
  c := _release_zeroed_check(p_env, p_nbr);
  select * into l from loads where id = (c->>'load_id')::bigint for update;
  select max(order_nbr) into v_ord from shipment_lines where env = p_env and shipment_nbr = p_nbr;
  select customer_name into v_cust from sales_orders where order_nbr = v_ord limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('inventory_id', inventory_id, 'description', description, 'uom', uom, 'qty', shipped_qty)
                            order by line_nbr), '[]'::jsonb)
    into v_lines from shipment_lines where env = p_env and shipment_nbr = p_nbr and shipped_qty > 0;
  perform _dispatch_log(l, 'shipment_released',
    'Shipment ' || p_nbr || coalesce(' (SO ' || v_ord || coalesce(', ' || v_cust, '') || ')', '')
      || ' deleted in Acumatica: the checker found none of it available. The order is open again.',
    jsonb_build_object('shipment', p_nbr, 'order', v_ord, 'lines', v_lines));
  delete from load_shipments where load_id = l.id and shipment_nbr = p_nbr;
  delete from shipment_lines where env = p_env and shipment_nbr = p_nbr;
  if p_env = 'live' then delete from shipments where shipment_nbr = p_nbr;
  else delete from shipments_test where shipment_nbr = p_nbr; end if;
  update loads set sheet_stale_at = now() where id = l.id;
  return jsonb_build_object('load_id', l.id, 'order_nbr', v_ord);
end $$;
revoke all on function public._release_zeroed_done(text, text, text) from public, anon, authenticated;
grant execute on function public._release_zeroed_done(text, text, text) to service_role;

-- Rollback (by hand): drop function public._release_zeroed_done(text, text, text), public._release_zeroed_check(text, text);
--   and revert the check_confirm change in dispatch-acu (git).
