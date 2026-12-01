-- Admin load detail: the shipment lines on a load, with what was picked and checked for each,
-- and when picking started (for the timeline). Read-only; admin or supervisor, like admin_load_detail.
-- Picked qty is per item for the whole load (that is how picking works), so it repeats on each
-- line of the same item; checked qty is per shipment line.
create function public.admin_load_lines(p_load_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l loads;
begin
  perform _admin_read_require();
  select * into l from loads where id = p_load_id;
  if not found then raise exception 'Load not found'; end if;
  return jsonb_build_object(
    'first_pick_at', (select min(picked_at) from pick_lines where load_id = l.id),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'shipment_nbr', sl.shipment_nbr, 'line_nbr', sl.line_nbr, 'inventory_id', sl.inventory_id,
               'description', sl.description, 'uom', sl.uom, 'ordered', sl.ordered_qty, 'qty', sl.shipped_qty,
               'area', coalesce(pick_area_of(sl.inventory_id), 0),
               'picked', p.picked_qty, 'picked_by', p.picker_name, 'picked_at', p.picked_at, 'pick_note', p.note,
               'checked', c.final_qty,
               'gone', exists (select 1 from load_gone_shipments g where g.load_id = l.id and g.shipment_nbr = sl.shipment_nbr))
             order by sl.shipment_nbr, sl.line_nbr)
        from load_shipments ls
        join shipment_lines sl on sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr
        left join pick_lines p on p.load_id = l.id and p.inventory_id = sl.inventory_id
        left join check_lines c on c.load_id = l.id and c.shipment_nbr = sl.shipment_nbr and c.line_nbr = sl.line_nbr
       where ls.load_id = l.id), '[]'::jsonb));
end $$;
revoke all on function public.admin_load_lines(bigint) from public, anon;
grant execute on function public.admin_load_lines(bigint) to authenticated;
