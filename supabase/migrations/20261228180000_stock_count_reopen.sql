-- Stock count: a team can reopen the count it submitted, for 15 minutes.

-- The count this device's team may reopen in this bay, or null. Never once a later count has
-- anything in it, and never after a comparison has found a difference (they would know to look).
create function public._sc_reopen_n(p_bay bigint, p_device uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare r sc_rounds; t bigint;
begin
  select * into r from sc_rounds where bay_id = p_bay and submitted_at is not null order by n desc limit 1;
  if not found or r.submitted_at < now() - interval '15 minutes' then return null; end if;
  select team_id into t from sc_devices where id = p_device;
  if not exists (select 1 from sc_round_devices rd join sc_devices x on x.id = rd.device_id
                  where rd.round_id = r.id and not rd.held and (x.id = p_device or x.team_id = t)) then return null; end if;
  if exists (select 1 from sc_rounds l where l.bay_id = p_bay and l.n > r.n
              and (l.submitted_at is not null
                   or exists (select 1 from sc_entries e where e.round_id = l.id)
                   or exists (select 1 from sc_round_devices rd join sc_devices x on x.id = rd.device_id
                               where rd.round_id = l.id and rd.left_at is null and x.id <> p_device and x.team_id is distinct from t))) then return null; end if;
  if r.n > 1 and exists (select 1 from sc_lines where bay_id = p_bay and status in ('recount','supervisor')) then return null; end if;
  if exists (select 1 from sc_bays b join sc_sites s on s.id = b.site_id join sc_events e on e.id = s.event_id
              where b.id = p_bay and (b.closed_at is not null or s.closed_at is not null or e.closed_at is not null)) then return null; end if;
  return r.n;
end $$;

create function public.sc_reopen(p_token text, p_bay bigint) returns int
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); k int; rid bigint;
begin
  if d.approved_at is null or d.revoked_at is not null then raise exception 'This device cannot do that'; end if;
  if not exists (select 1 from sc_bays b join sc_sites s on s.id = b.site_id where b.id = p_bay and s.event_id = d.event_id) then
    raise exception 'Bay not found';
  end if;
  perform 1 from sc_rounds where bay_id = p_bay for update;
  k := _sc_reopen_n(p_bay, d.id);
  if k is null then raise exception 'This count can no longer be reopened. Ask the desk.'; end if;
  -- An empty next count opened by mistake goes away.
  delete from sc_round_devices where round_id in (select id from sc_rounds where bay_id = p_bay and n > k);
  delete from sc_rounds where bay_id = p_bay and n > k;
  select id into rid from sc_rounds where bay_id = p_bay and n = k;
  update sc_rounds set submitted_at = null where id = rid;
  insert into sc_round_devices (round_id, device_id) values (rid, d.id)
  on conflict (round_id, device_id) do update set left_at = null;
  perform _sc_settle_bay(p_bay);
  perform _sc_log('reopen', p_bay::text, 'Count ' || k || ' reopened by ' || array_to_string(d.people, ', '));
  return k;
end $$;

revoke all on function public._sc_reopen_n(bigint, uuid) from public, anon, authenticated;
revoke all on function public.sc_reopen(text, bigint) from public;
grant execute on function public.sc_reopen(text, bigint) to anon, authenticated;

create or replace function public._sc_counter_bay(p_bay bigint, p_device uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b sc_bays; nx int; req int; rid bigint; lst jsonb := '[]'; ents jsonb := '[]'; st text;
begin
  select * into b from sc_bays where id = p_bay;
  nx := _sc_next_n(p_bay); req := _sc_required(p_bay); st := _sc_bay_status(p_bay);
  if nx is not null then
    select id into rid from sc_rounds where bay_id = p_bay and n = nx;
    if nx > 1 then
      select coalesce(jsonb_agg(jsonb_build_object('key', l.key, 'item', l.inventory_id, 'tag', u.tag, 'label', u.label_text) order by l.id), '[]'::jsonb)
        into lst from sc_lines l left join sc_unknowns u on u.id = l.unknown_id
       where l.bay_id = p_bay and not l.excluded
         and case when nx > req then l.status in ('recount','supervisor')
                  else exists (select 1 from sc_entries en join sc_rounds r on r.id = en.round_id
                                where en.line_id = l.id and en.voided_at is null and not en.held and r.n < nx) end;
    end if;
  end if;
  -- This count's piles: everyone helping sees them; held piles are only visible to the device that made them.
  if rid is not null then
    select coalesce(jsonb_agg(jsonb_build_object('id', en.id, 'key', l.key, 'item', l.inventory_id, 'tag', u.tag, 'label', u.label_text,
             'qty', en.qty, 'damaged', en.damaged, 'not_here', en.not_here, 'note', en.note, 'mine', en.device_id = p_device)
             order by en.counted_at), '[]'::jsonb)
      into ents from sc_entries en join sc_lines l on l.id = en.line_id left join sc_unknowns u on u.id = l.unknown_id
     where en.round_id = rid and en.voided_at is null and (not en.held or en.device_id = p_device);
  end if;
  return jsonb_build_object('id', b.id, 'site', b.site_id, 'name', b.name, 'aisle', b.aisle, 'n', nx, 'status', st,
    'recount', nx is not null and nx > req,
    'list', lst, 'entries', ents,
    'mine', exists (select 1 from sc_round_devices where round_id = rid and device_id = p_device and left_at is null),
    'reopen', _sc_reopen_n(p_bay, p_device),
    -- This team was on an earlier count, even one submitted as empty.
    'did', exists (select 1 from sc_round_devices rd join sc_rounds r on r.id = rd.round_id join sc_devices x on x.id = rd.device_id
                    join sc_devices me on me.id = p_device
                    where r.bay_id = p_bay and r.n < nx and r.submitted_at is not null and not rd.held
                      and (x.id = me.id or x.team_id = me.team_id)),
    'active', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_round_devices rd join sc_devices x on x.id = rd.device_id, unnest(x.people) p
                where rd.round_id = rid and rd.left_at is null and rd.device_id <> p_device),
    'before', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_entries en join sc_rounds r on r.id = en.round_id, unnest(en.people) p
                where r.bay_id = p_bay and r.n < nx and en.voided_at is null),
    'hints', (select coalesce(jsonb_agg(inventory_id), '[]'::jsonb) from sc_bay_hints where bay_id = p_bay),
    'photo_wanted', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'tag', tag, 'label', label_text)), '[]'::jsonb)
                       from sc_unknowns where bay_id = p_bay and status = 'photo_requested'));
end $$;
