-- Stock count: team PINs instead of typed names, desk approvals, and issue reports from tablets.
-- login_mode 'names' is the fallback to the old way of joining.
create table public.sc_staff (
  id bigint generated always as identity primary key,
  event_id bigint not null references sc_events on delete cascade,
  name text not null
);
create unique index sc_staff_name on public.sc_staff (event_id, lower(name));
create table public.sc_teams (
  id bigint generated always as identity primary key,
  event_id bigint not null references sc_events on delete cascade,
  lead_id bigint not null references sc_staff on delete cascade,
  partner_id bigint references sc_staff on delete cascade,
  pin text not null,
  supervisor boolean not null default false,     -- needs no approvals
  removed_at timestamptz
);
create unique index sc_teams_pin on public.sc_teams (event_id, pin) where removed_at is null;
create table public.sc_requests (
  id bigint generated always as identity primary key,
  event_id bigint not null references sc_events on delete cascade,
  device_id uuid not null references sc_devices on delete cascade,
  bay_id bigint not null references sc_bays on delete cascade,
  n int not null,
  kind text not null check (kind in ('join','again')),
  people text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','approved','denied')),
  asked_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  unique (device_id, bay_id, n, kind)
);
create table public.sc_issues (
  id uuid primary key,
  event_id bigint not null references sc_events on delete cascade,
  device_id uuid,
  bay_id bigint references sc_bays on delete set null,
  kind text not null,
  note text,
  people text[] not null default '{}',
  at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text
);
alter table public.sc_staff enable row level security;
alter table public.sc_teams enable row level security;
alter table public.sc_requests enable row level security;
alter table public.sc_issues enable row level security;
revoke all on public.sc_staff, public.sc_teams, public.sc_requests, public.sc_issues from anon, authenticated;

alter table public.sc_devices add column team_id bigint references sc_teams on delete set null;
alter table public.sc_events add column login_mode text not null default 'pin' check (login_mode in ('pin','names'));
alter table public.sc_events drop constraint sc_events_overlap_rule_check;
alter table public.sc_events add constraint sc_events_overlap_rule_check check (overlap_rule in ('approve','flag','block'));
alter table public.sc_events alter column overlap_rule set default 'approve';
update public.sc_events set overlap_rule = 'approve' where overlap_rule = 'flag';

create function public._sc_team_people(p_team bigint) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[l.name, p.name], null) from sc_teams t
    join sc_staff l on l.id = t.lead_id left join sc_staff p on p.id = t.partner_id where t.id = p_team;
$$;

-- Typed-name joining, now only when the count is set to it.
create or replace function public.sc_join(p_code text, p_client uuid, p_people text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e sc_events; d sc_devices; tok text; c text := upper(btrim(coalesce(p_code, ''))); ppl text[];
begin
  delete from sc_join_fails where at < now() - interval '10 minutes';
  if (select count(*) from sc_join_fails where client_id = p_client) >= 8 or (select count(*) from sc_join_fails) >= 200 then
    return jsonb_build_object('ok', false, 'error', 'Too many tries. Wait 10 minutes or ask the desk.');
  end if;
  select * into e from sc_events where (upper(code) = c or pin = c) and closed_at is null;
  if not found then
    insert into sc_join_fails (client_id) values (p_client);
    return jsonb_build_object('ok', false, 'error', 'That code or PIN doesn''t match an open count.');
  end if;
  if e.login_mode = 'pin' then return jsonb_build_object('ok', false, 'mode', 'pin', 'error', 'This count uses team PINs. Type your team PIN.'); end if;
  select coalesce(array_agg(left(btrim(x), 40)), '{}') into ppl from unnest(p_people) x where btrim(x) <> '';
  if cardinality(ppl) = 0 then return jsonb_build_object('ok', false, 'error', 'Add the names of the people on this tablet.'); end if;
  tok := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into sc_devices (event_id, client_id, token, people, approved_at)
  values (e.id, p_client, _sc_hash(tok), ppl, case when e.device_approval then null else now() end)
  on conflict (event_id, client_id) do update set token = excluded.token, people = excluded.people, team_id = null, last_seen = now()
  returning * into d;
  return jsonb_build_object('ok', true, 'token', tok, 'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind));
end $$;

-- A team signs in with the PIN the desk gave it. No desk approval: the PIN is the approval.
-- Signing in on a second tablet signs the first one out and carries over any bay in progress.
create function public.sc_join_pin(p_code text, p_client uuid, p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e sc_events; t sc_teams; d sc_devices; old sc_devices; tok text; c text := upper(btrim(coalesce(p_code, ''))); ppl text[];
begin
  delete from sc_join_fails where at < now() - interval '10 minutes';
  if (select count(*) from sc_join_fails where client_id = p_client) >= 8 or (select count(*) from sc_join_fails) >= 200 then
    return jsonb_build_object('ok', false, 'error', 'Too many tries. Wait 10 minutes or ask the desk.');
  end if;
  select * into e from sc_events where (upper(code) = c or pin = c) and closed_at is null;
  if not found then
    insert into sc_join_fails (client_id) values (p_client);
    return jsonb_build_object('ok', false, 'error', 'That code doesn''t match an open count.');
  end if;
  if e.login_mode <> 'pin' then return jsonb_build_object('ok', false, 'mode', 'names', 'error', 'This count uses names. Add the people on this tablet.'); end if;
  select * into t from sc_teams where event_id = e.id and pin = btrim(coalesce(p_pin, '')) and removed_at is null;
  if not found then
    insert into sc_join_fails (client_id) values (p_client);
    return jsonb_build_object('ok', false, 'error', 'That team PIN isn''t right. Ask the desk.');
  end if;
  ppl := _sc_team_people(t.id);
  select * into d from sc_devices where event_id = e.id and client_id = p_client;
  if found and d.team_id is distinct from t.id then
    update sc_round_devices set left_at = now() where device_id = d.id and left_at is null;
  end if;
  tok := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into sc_devices (event_id, client_id, token, people, approved_at, team_id)
  values (e.id, p_client, _sc_hash(tok), ppl, now(), t.id)
  on conflict (event_id, client_id) do update set token = excluded.token, people = excluded.people, team_id = excluded.team_id,
    approved_at = now(), revoked_at = null, last_seen = now()
  returning * into d;
  for old in select * from sc_devices where team_id = t.id and id <> d.id and revoked_at is null loop
    insert into sc_round_devices (round_id, device_id, held)
      select rd.round_id, d.id, rd.held from sc_round_devices rd join sc_rounds r on r.id = rd.round_id
       where rd.device_id = old.id and rd.left_at is null and r.submitted_at is null
      on conflict (round_id, device_id) do update set left_at = null;
    update sc_round_devices set left_at = now() where device_id = old.id and left_at is null;
    update sc_devices set revoked_at = now() where id = old.id;
  end loop;
  return jsonb_build_object('ok', true, 'token', tok, 'people', to_jsonb(ppl), 'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind));
end $$;

create or replace function public.sc_state(p_token text, p_people text[] default null, p_unsent int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); e sc_events; ppl text[]; t sc_teams;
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
  return jsonb_build_object(
    'device', jsonb_build_object('approved', true, 'revoked', false, 'name', d.name, 'id', d.id,
                                 'team', d.team_id is not null, 'supervisor', coalesce(t.supervisor, false), 'people', to_jsonb(d.people)),
    'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'closed', e.closed_at is not null,
                                'overlap_rule', e.overlap_rule, 'qty_confirm_over', e.qty_confirm_over),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('bay', bay_id, 'n', n, 'kind', kind, 'status', status)), '[]'::jsonb)
                   from sc_requests where device_id = d.id),
    'people_used', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_devices x, unnest(x.people) p where x.event_id = e.id),
    'counted', (select coalesce(jsonb_agg(distinct l.inventory_id), '[]'::jsonb) from sc_lines l join sc_bays b on b.id = l.bay_id
                  join sc_sites s on s.id = b.site_id where s.event_id = e.id and l.inventory_id is not null),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort, id), '[]'::jsonb)
                from sc_sites where event_id = e.id and uses_bays and closed_at is null),
    'bays', (select coalesce(jsonb_agg(_sc_counter_bay(b.id, d.id) order by s.sort, b.aisle, b.sort, b.name), '[]'::jsonb)
               from sc_bays b join sc_sites s on s.id = b.site_id
              where s.event_id = e.id and s.uses_bays and s.closed_at is null and b.closed_at is null and not b.hidden));
end $$;

-- A tablet asking the desk to let it into a bay.
create function public.sc_request(p_token text, p_bay bigint, p_n int, p_kind text) returns void
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token);
begin
  if d.approved_at is null or d.revoked_at is not null then raise exception 'This device cannot ask'; end if;
  if not exists (select 1 from sc_bays b join sc_sites s on s.id = b.site_id where b.id = p_bay and s.event_id = d.event_id) then
    raise exception 'Bay not found';
  end if;
  insert into sc_requests (event_id, device_id, bay_id, n, kind, people) values (d.event_id, d.id, p_bay, p_n, p_kind, d.people)
  on conflict (device_id, bay_id, n, kind) do update set status = 'pending', asked_at = now(), people = excluded.people, decided_at = null, decided_by = null
    where sc_requests.status = 'denied';
end $$;

-- Issue reports travel in the same queue as counts, so they survive no signal.
create or replace function public.sc_sync(p_token text, p_events jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); ev jsonb; done jsonb := '[]'; uid_ uuid; fresh int; ppl text[];
begin
  if d.approved_at is null then raise exception 'Waiting for the desk to approve this device' using errcode = 'SC002'; end if;
  if jsonb_array_length(p_events) > 200 then raise exception 'Too many actions in one go'; end if;
  for ev in select * from jsonb_array_elements(p_events) loop
    uid_ := (ev->>'uid')::uuid;
    insert into sc_seen (uid) values (uid_) on conflict do nothing;
    get diagnostics fresh = row_count;
    if fresh = 1 then
      begin
        -- A revoked device may still hand in what it counted before, nothing newer.
        if d.revoked_at is not null and coalesce((ev->>'at')::timestamptz, now()) > d.revoked_at then
          raise exception 'Device was removed by the desk';
        end if;
        if ev->>'type' = 'issue' then
          select coalesce(array_agg(left(x, 40)), '{}') into ppl from jsonb_array_elements_text(coalesce(ev->'people', '[]')) x;
          insert into sc_issues (id, event_id, device_id, bay_id, kind, note, people, at)
          values ((ev->>'id')::uuid, d.event_id, d.id,
                  (select b.id from sc_bays b join sc_sites s on s.id = b.site_id where b.id = (ev->>'bay_id')::bigint and s.event_id = d.event_id),
                  left(coalesce(ev->>'kind', 'Other'), 40), nullif(left(ev->>'note', 300), ''), ppl, least(coalesce((ev->>'at')::timestamptz, now()), now()))
          on conflict (id) do nothing;
        else
          perform _sc_apply(d, ev);
        end if;
      exception when others then
        insert into sc_rejects (device_id, payload, error) values (d.id, ev, sqlerrm);
      end;
    end if;
    done := done || to_jsonb(uid_);
  end loop;
  update sc_devices set last_seen = now() where id = d.id;
  return jsonb_build_object('done', done);
end $$;

-- Desk
create function public.sc_desk_extra(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return jsonb_build_object(
    'staff', (select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from sc_staff where event_id = p_event),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'lead', l.name, 'partner', p.name, 'pin', t.pin, 'supervisor', t.supervisor,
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

create function public.sc_request_decide(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_requests set status = case when p_ok then 'approved' else 'denied' end, decided_at = now(), decided_by = dispatch_actor_name()
   where id = p_id and status = 'pending';
  perform _sc_log('approval', p_id::text, case when p_ok then 'Approved' else 'Declined' end);
end $$;

create function public.sc_issue_resolve(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_issues set resolved_at = now(), resolved_by = dispatch_actor_name() where id = p_id;
end $$;

create function public._sc_staff_id(p_event bigint, p_name text) returns bigint
language plpgsql security definer set search_path = public as $$
declare nm text := left(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), 40); x bigint;
begin
  if nm = '' then return null; end if;
  select id into x from sc_staff where event_id = p_event and lower(name) = lower(nm);
  if not found then insert into sc_staff (event_id, name) values (p_event, nm) returning id into x; end if;
  return x;
end $$;

create function public._sc_new_pin(p_event bigint) returns text
language plpgsql security definer set search_path = public as $$
declare x text;
begin
  loop
    x := lpad(floor(random() * 10000)::int::text, 4, '0');
    exit when not exists (select 1 from sc_teams where event_id = p_event and pin = x and removed_at is null);
  end loop;
  return x;
end $$;

-- Add or change a team. A person can be in one team at a time, which is what makes the two-count rule work.
create function public.sc_team_save(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare tid bigint := (p->>'id')::bigint; l bigint; pt bigint; busy text;
begin
  perform _sc_need_desk();
  l := _sc_staff_id(p_event, p->>'lead'); pt := _sc_staff_id(p_event, p->>'partner');
  if l is null then raise exception 'A team needs a lead'; end if;
  if l = pt then raise exception 'The lead and partner must be two different people'; end if;
  select s.name into busy from sc_teams t join sc_staff s on s.id in (t.lead_id, t.partner_id)
   where t.event_id = p_event and t.removed_at is null and t.id is distinct from tid and s.id in (l, pt) limit 1;
  if busy is not null then raise exception '% is already in another team', busy; end if;
  if tid is null then
    insert into sc_teams (event_id, lead_id, partner_id, pin, supervisor)
    values (p_event, l, pt, _sc_new_pin(p_event), coalesce((p->>'supervisor')::boolean, false));
  else
    update sc_teams set lead_id = l, partner_id = pt, supervisor = coalesce((p->>'supervisor')::boolean, supervisor)
     where id = tid and event_id = p_event;
    update sc_devices set people = _sc_team_people(tid) where team_id = tid;
  end if;
  perform _sc_log('team', coalesce(tid::text, ''), (p->>'lead') || ' / ' || coalesce(p->>'partner', ''));
end $$;

-- New PIN or remove a team. Either way its tablet is signed out.
create function public.sc_team_reset(p_team bigint, p_remove boolean) returns void
language plpgsql security definer set search_path = public as $$
declare t sc_teams;
begin
  perform _sc_need_desk();
  select * into t from sc_teams where id = p_team and removed_at is null;
  if not found then raise exception 'No such team'; end if;
  if p_remove then update sc_teams set removed_at = now() where id = t.id;
  else update sc_teams set pin = _sc_new_pin(t.event_id) where id = t.id; end if;
  update sc_round_devices set left_at = now() where left_at is null and device_id in (select id from sc_devices where team_id = t.id);
  update sc_devices set revoked_at = now() where team_id = t.id and revoked_at is null;
  perform _sc_log('team', t.id::text, case when p_remove then 'Removed' else 'New PIN' end);
end $$;

-- Bring the teams (and their PINs) across from the latest other count, e.g. rehearsal to live.
create function public.sc_teams_copy(p_event bigint) returns int
language plpgsql security definer set search_path = public as $$
declare src bigint; t record; cnt int := 0;
begin
  perform _sc_need_desk();
  if exists (select 1 from sc_teams where event_id = p_event and removed_at is null) then raise exception 'This count already has teams'; end if;
  select event_id into src from sc_teams where event_id <> p_event and removed_at is null order by event_id desc limit 1;
  if src is null then raise exception 'No other count has teams to copy'; end if;
  for t in select x.*, l.name lead, p.name partner from sc_teams x join sc_staff l on l.id = x.lead_id left join sc_staff p on p.id = x.partner_id
            where x.event_id = src and x.removed_at is null loop
    insert into sc_teams (event_id, lead_id, partner_id, pin, supervisor)
    values (p_event, _sc_staff_id(p_event, t.lead), _sc_staff_id(p_event, t.partner), t.pin, t.supervisor);
    cnt := cnt + 1;
  end loop;
  return cnt;
end $$;

create or replace function public.sc_event_options(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_admin();
  update sc_events set
    var_value_limit = coalesce((p->>'var_value_limit')::numeric, var_value_limit),
    idle_minutes = coalesce((p->>'idle_minutes')::int, idle_minutes),
    silent_minutes = coalesce((p->>'silent_minutes')::int, silent_minutes),
    login_mode = coalesce(p->>'login_mode', login_mode)
   where id = p_event;
  perform _sc_log('settings', p_event::text, p::text);
end $$;

revoke all on function public._sc_team_people(bigint), public._sc_staff_id(bigint, text), public._sc_new_pin(bigint),
  public.sc_join_pin(text, uuid, text), public.sc_request(text, bigint, int, text), public.sc_desk_extra(bigint),
  public.sc_request_decide(bigint, boolean), public.sc_issue_resolve(uuid), public.sc_team_save(bigint, jsonb),
  public.sc_team_reset(bigint, boolean), public.sc_teams_copy(bigint) from public, anon, authenticated;
grant execute on function public.sc_join_pin(text, uuid, text), public.sc_request(text, bigint, int, text) to anon, authenticated;
grant execute on function public.sc_desk_extra(bigint), public.sc_request_decide(bigint, boolean), public.sc_issue_resolve(uuid),
  public.sc_team_save(bigint, jsonb), public.sc_team_reset(bigint, boolean), public.sc_teams_copy(bigint) to authenticated;
