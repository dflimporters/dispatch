-- Stock count: a team can be given a warehouse; its tablet then lists only that warehouse's bays.
alter table public.sc_teams add column site_id bigint references sc_sites on delete set null;

create or replace function public.sc_state(p_token text, p_people text[] default null, p_unsent int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); e sc_events; ppl text[]; t sc_teams; only_site bigint; keep bigint[];
begin
  select * into e from sc_events where id = d.event_id;
  if d.team_id is not null then
    select * into t from sc_teams where id = d.team_id;
    ppl := _sc_team_people(d.team_id);        -- the desk decides who is in a team
  else
    select coalesce(array_agg(left(btrim(x), 40)), '{}') into ppl from unnest(p_people) x where btrim(x) <> '';
  end if;
  update sc_devices set last_seen = now(), unsent = greatest(coalesce(p_unsent, 0), 0),
         people = case when cardinality(ppl) > 0 then ppl else people end where id = d.id returning * into d;
  if d.approved_at is null or d.revoked_at is not null then
    return jsonb_build_object('device', jsonb_build_object('approved', d.approved_at is not null, 'revoked', d.revoked_at is not null, 'name', d.name));
  end if;
  -- A team given a warehouse sees only that one, plus any bay it still has open elsewhere.
  if not coalesce(t.supervisor, false) then only_site := t.site_id; end if;
  select coalesce(array_agg(r.bay_id), '{}') into keep from sc_round_devices rd join sc_rounds r on r.id = rd.round_id
   where rd.device_id = d.id and rd.left_at is null and r.submitted_at is null;
  return jsonb_build_object(
    'device', jsonb_build_object('approved', true, 'revoked', false, 'name', d.name, 'id', d.id,
                                 'team', d.team_id is not null, 'supervisor', coalesce(t.supervisor, false), 'people', to_jsonb(d.people),
                                 'warehouse', (select name from sc_sites where id = only_site)),
    'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'closed', e.closed_at is not null,
                                'overlap_rule', e.overlap_rule, 'qty_confirm_over', e.qty_confirm_over),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('bay', bay_id, 'n', n, 'kind', kind, 'status', status)), '[]'::jsonb)
                   from sc_requests where device_id = d.id),
    'people_used', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_devices x, unnest(x.people) p where x.event_id = e.id),
    'counted', (select coalesce(jsonb_agg(distinct l.inventory_id), '[]'::jsonb) from sc_lines l join sc_bays b on b.id = l.bay_id
                  join sc_sites s on s.id = b.site_id where s.event_id = e.id and l.inventory_id is not null),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort, id), '[]'::jsonb)
                from sc_sites where event_id = e.id and uses_bays and closed_at is null
                  and (only_site is null or id = only_site or id in (select site_id from sc_bays where id = any(keep)))),
    'bays', (select coalesce(jsonb_agg(_sc_counter_bay(b.id, d.id) order by s.sort, b.aisle, b.sort, b.name), '[]'::jsonb)
               from sc_bays b join sc_sites s on s.id = b.site_id
              where s.event_id = e.id and s.uses_bays and s.closed_at is null and b.closed_at is null and not b.hidden
                and (only_site is null or s.id = only_site or b.id = any(keep))));
end $$;

create or replace function public.sc_desk_extra(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return jsonb_build_object(
    'staff', (select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from sc_staff where event_id = p_event),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'lead', l.name, 'partner', p.name, 'pin', t.pin, 'supervisor', t.supervisor, 'site', t.site_id,
                 'device', (select id from sc_devices x where x.team_id = t.id and x.revoked_at is null order by last_seen desc limit 1)) order by l.name), '[]'::jsonb)
                from sc_teams t join sc_staff l on l.id = t.lead_id left join sc_staff p on p.id = t.partner_id
               where t.event_id = p_event and t.removed_at is null),
    'counting', (select coalesce(jsonb_object_agg(device_id, bays), '{}'::jsonb) from (
                   select rd.device_id, string_agg(b.name || ' (count ' || r.n || ')', ', ' order by b.name) bays
                     from sc_round_devices rd join sc_rounds r on r.id = rd.round_id join sc_bays b on b.id = r.bay_id
                     join sc_sites s on s.id = b.site_id
                    where s.event_id = p_event and rd.left_at is null and r.submitted_at is null and not b.hidden
                    group by rd.device_id) x),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'kind', q.kind, 'bay', q.bay_id, 'n', q.n, 'people', q.people, 'at', q.asked_at,
                    'others', (select coalesce(jsonb_agg(distinct pp), '[]'::jsonb) from sc_rounds r join sc_round_devices rd on rd.round_id = r.id and rd.left_at is null
                                 join sc_devices x on x.id = rd.device_id, unnest(x.people) pp
                                where r.bay_id = q.bay_id and r.n = q.n and rd.device_id <> q.device_id)) order by q.asked_at), '[]'::jsonb)
                  from sc_requests q join sc_devices dv on dv.id = q.device_id
                 where q.event_id = p_event and q.status = 'pending' and dv.revoked_at is null),
    'issues', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'bay', bay_id, 'kind', kind, 'note', note, 'people', people, 'at', at) order by at), '[]'::jsonb)
                 from sc_issues where event_id = p_event and resolved_at is null));
end $$;

create or replace function public.sc_team_save(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare tid bigint := (p->>'id')::bigint; l bigint; pt bigint; busy text; wh bigint := nullif(p->>'site', '')::bigint;
begin
  perform _sc_need_desk();
  l := _sc_staff_id(p_event, p->>'lead'); pt := _sc_staff_id(p_event, p->>'partner');
  if l is null then raise exception 'A team needs a lead'; end if;
  if l = pt then raise exception 'The lead and partner must be two different people'; end if;
  select s.name into busy from sc_teams t join sc_staff s on s.id in (t.lead_id, t.partner_id)
   where t.event_id = p_event and t.removed_at is null and t.id is distinct from tid and s.id in (l, pt) limit 1;
  if busy is not null then raise exception '% is already in another team', busy; end if;
  if wh is not null and not exists (select 1 from sc_sites where id = wh and event_id = p_event) then raise exception 'Warehouse not found'; end if;
  if tid is null then
    insert into sc_teams (event_id, lead_id, partner_id, pin, supervisor, site_id)
    values (p_event, l, pt, _sc_new_pin(p_event), coalesce((p->>'supervisor')::boolean, false), wh);
  else
    update sc_teams set lead_id = l, partner_id = pt, supervisor = coalesce((p->>'supervisor')::boolean, supervisor),
      site_id = case when p ? 'site' then wh else site_id end
     where id = tid and event_id = p_event;
    update sc_devices set people = _sc_team_people(tid) where team_id = tid;
  end if;
  perform _sc_log('team', coalesce(tid::text, ''), (p->>'lead') || ' / ' || coalesce(p->>'partner', ''));
end $$;

create or replace function public.sc_teams_copy(p_event bigint) returns int
language plpgsql security definer set search_path = public as $$
declare src bigint; t record; cnt int := 0;
begin
  perform _sc_need_desk();
  if exists (select 1 from sc_teams where event_id = p_event and removed_at is null) then raise exception 'This count already has teams'; end if;
  select event_id into src from sc_teams where event_id <> p_event and removed_at is null order by event_id desc limit 1;
  if src is null then raise exception 'No other count has teams to copy'; end if;
  for t in select x.*, l.name lead, p.name partner,
                  (select n.id from sc_sites o join sc_sites n on n.code = o.code and n.event_id = p_event where o.id = x.site_id) new_site
             from sc_teams x join sc_staff l on l.id = x.lead_id left join sc_staff p on p.id = x.partner_id
            where x.event_id = src and x.removed_at is null loop
    insert into sc_teams (event_id, lead_id, partner_id, pin, supervisor, site_id)
    values (p_event, _sc_staff_id(p_event, t.lead), _sc_staff_id(p_event, t.partner), t.pin, t.supervisor, t.new_site);
    cnt := cnt + 1;
  end loop;
  return cnt;
end $$;
