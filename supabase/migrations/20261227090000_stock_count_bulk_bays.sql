-- Stock count: add and remove many bays at once from the desk.
create function public.sc_bays_add(p_site bigint, p_names text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare nm text; b sc_bays; added int := 0; reopened int := 0; skipped int := 0;
begin
  perform _sc_need_desk();
  if not exists (select 1 from sc_sites where id = p_site and uses_bays and closed_at is null) then raise exception 'That site does not take bays'; end if;
  if cardinality(p_names) > 500 then raise exception 'Add at most 500 bays at a time'; end if;
  foreach nm in array p_names loop
    nm := left(btrim(nm), 40);
    continue when coalesce(nm, '') = '';
    select * into b from sc_bays where site_id = p_site and not hidden and lower(name) = lower(nm) order by closed_at nulls first limit 1;
    if not found then
      insert into sc_bays (site_id, name, aisle, sort) values (p_site, nm, _sc_aisle(nm), coalesce(substring(nm from '[0-9]{1,6}')::int, 0));
      added := added + 1;
    elsif b.closed_at is not null then
      update sc_bays set closed_at = null, closed_reason = null where id = b.id;
      perform _sc_settle_bay(b.id);
      reopened := reopened + 1;
    else
      skipped := skipped + 1;
    end if;
  end loop;
  perform _sc_log('bay', p_site::text, added || ' bays added, ' || reopened || ' restored');
  return jsonb_build_object('added', added, 'reopened', reopened, 'skipped', skipped);
end $$;

-- A bay nobody has put a figure in is deleted. One with figures is only closed (left out of totals, can be restored).
create function public.sc_bays_remove(p_ids bigint[], p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b sc_bays; deleted int := 0; closed int := 0; names text[] := '{}';
begin
  perform _sc_need_desk();
  for b in select * from sc_bays where id = any (p_ids) and not hidden and closed_at is null for update loop
    if exists (select 1 from sc_entries e join sc_rounds r on r.id = e.round_id where r.bay_id = b.id)
       or exists (select 1 from sc_unknowns where bay_id = b.id) or exists (select 1 from sc_reports where bay_id = b.id) then
      update sc_bays set closed_at = now(), closed_reason = coalesce(nullif(btrim(p_reason), ''), 'Removed at the desk') where id = b.id;
      closed := closed + 1;
    else
      delete from sc_bays where id = b.id;
      deleted := deleted + 1;
    end if;
    names := names || b.name;
  end loop;
  perform _sc_log('bay', null, 'Removed ' || array_to_string(names, ', ') || ' (' || deleted || ' deleted, ' || closed || ' closed)');
  return jsonb_build_object('deleted', deleted, 'closed', closed);
end $$;

revoke all on function public.sc_bays_add(bigint, text[]), public.sc_bays_remove(bigint[], text) from public, anon, authenticated;
grant execute on function public.sc_bays_add(bigint, text[]), public.sc_bays_remove(bigint[], text) to authenticated;
