-- Year-end stock count (docs/stock-count-spec.md).
--
-- Additive except: two new roles (stockcount, stockcount_admin) on the dispatch_roles / invites check
-- constraints, dispatch_has_role() excludes them from "any role", and admin_set_roles accepts them.
-- Everything sits in sc_* tables with RLS on and no grants; all access is through the sc_* functions.
--   Counter (anon, device token): sc_join, sc_catalog, sc_state, sc_sync, sc_file_authorize (service role).
--   Desk (signed in): sc_desk_*, sc_* actions; overrides / zeros / close / settings / snapshot need stockcount_admin.
--
-- Rollback: drop every public.sc_* and public._sc_* function (NOT sc_rep_norm, which belongs to the sales hub) and sc_* table, delete the two roles from
-- dispatch_roles / dispatch_role_invites, restore the two check constraints, dispatch_has_role and
-- admin_set_roles to their previous definitions, and remove the sc-photos bucket.

-- ------------------------------------------------------------------
-- Roles
-- ------------------------------------------------------------------
alter table public.dispatch_roles drop constraint dispatch_roles_role_check;
alter table public.dispatch_roles add constraint dispatch_roles_role_check
  check (role in ('batcher','clerk','picker','checker','supervisor','manager','security','admin','invoicer','projects','projects_team','stockcount','stockcount_admin'));
alter table public.dispatch_role_invites drop constraint if exists dispatch_role_invites_role_check;
alter table public.dispatch_role_invites add constraint dispatch_role_invites_role_check
  check (role in ('batcher','clerk','picker','checker','supervisor','manager','security','admin','invoicer','projects','projects_team','stockcount','stockcount_admin'));

create or replace function public.dispatch_has_role(p_role text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from dispatch_roles
                  where user_id = auth.uid()
                    and ((p_role is null and role not in ('projects','projects_team','stockcount','stockcount_admin')) or role = p_role));
$$;

-- Patch only the allowed list, keeping whatever else the live function does.
do $patch$
declare d text;
begin
  select pg_get_functiondef('public.admin_set_roles(text,text[])'::regprocedure) into d;
  if position('stockcount' in d) = 0 then
    d := replace(d, '''admin'', ''invoicer''];', '''admin'', ''invoicer'', ''stockcount'', ''stockcount_admin''];');
    if position('stockcount' in d) = 0 then raise exception 'admin_set_roles: allowed list not found'; end if;
    execute d;
  end if;
end $patch$;

-- ------------------------------------------------------------------
-- Tables
-- ------------------------------------------------------------------
create table public.sc_events (
  id          bigint generated always as identity primary key,
  name        text not null,
  kind        text not null default 'rehearsal' check (kind in ('live','rehearsal')),
  code        text not null unique,
  pin         text not null unique,
  tolerance   numeric not null default 0 check (tolerance >= 0),
  overlap_rule text not null default 'flag' check (overlap_rule in ('flag','block')),
  device_approval boolean not null default true,
  qty_confirm_over numeric not null default 2000,
  closed_at   timestamptz,
  snapshot_at timestamptz,
  stock_synced_at timestamptz,
  created_at  timestamptz not null default now()
);
create table public.sc_sites (
  id            bigint generated always as identity primary key,
  event_id      bigint not null references sc_events on delete cascade,
  code          text not null,                 -- Acumatica warehouse id
  name          text not null,
  uses_bays     boolean not null default false,
  counts_required int not null default 2 check (counts_required between 1 and 2),
  sort          int not null default 0,
  closed_at     timestamptz,
  closed_by     text,
  unique (event_id, code)
);
create table public.sc_bays (
  id          bigint generated always as identity primary key,
  site_id     bigint not null references sc_sites on delete cascade,
  name        text not null,
  aisle       text not null default '',
  sort        int not null default 0,
  counts_required int check (counts_required between 1 and 2),
  hidden      boolean not null default false,  -- the one 'ALL' bay of a site counted without bays
  closed_at   timestamptz,
  closed_reason text,
  unique (site_id, name)
);
create table public.sc_bay_hints (bay_id bigint not null references sc_bays on delete cascade, inventory_id text not null, primary key (bay_id, inventory_id));
create table public.sc_items (
  event_id     bigint not null references sc_events on delete cascade,
  inventory_id text not null,
  description  text not null default '',
  item_class   text,
  item_status  text,
  avg_cost     numeric not null default 0,
  primary key (event_id, inventory_id)
);
create table public.sc_book (
  event_id     bigint not null references sc_events on delete cascade,
  snapshot_at  timestamptz not null,
  warehouse_id text not null,
  inventory_id text not null,
  qty          numeric not null,
  primary key (event_id, snapshot_at, warehouse_id, inventory_id)
);
create table public.sc_devices (
  id          uuid primary key default gen_random_uuid(),
  event_id    bigint not null references sc_events on delete cascade,
  client_id   uuid not null,
  token       text not null unique,            -- sha256 of the token the device holds
  name        text,
  approved_at timestamptz,
  revoked_at  timestamptz,
  people      text[] not null default '{}',
  last_seen   timestamptz not null default now(),
  unsent      int not null default 0,
  created_at  timestamptz not null default now(),
  unique (event_id, client_id)
);
create table public.sc_join_fails (at timestamptz not null default now(), client_id uuid);
create table public.sc_rounds (
  id           bigint generated always as identity primary key,
  bay_id       bigint not null references sc_bays on delete cascade,
  n            int not null check (n >= 1),
  opened_at    timestamptz not null default now(),
  submitted_at timestamptz,
  unique (bay_id, n)
);
create table public.sc_round_devices (
  round_id  bigint not null references sc_rounds on delete cascade,
  device_id uuid not null references sc_devices on delete cascade,
  held      boolean not null default false,
  held_submitted boolean not null default false,
  joined_at timestamptz not null default now(),
  left_at   timestamptz,
  primary key (round_id, device_id)
);
create table public.sc_unknowns (
  id          uuid primary key,
  event_id    bigint not null references sc_events on delete cascade,
  bay_id      bigint not null references sc_bays on delete cascade,
  tag         text not null,
  label_text  text not null default '',
  status      text not null default 'open' check (status in ('open','photo_requested','matched','not_stock')),
  matched_id  text,
  reason      text,
  people      text[] not null default '{}',
  created_at  timestamptz not null default now()
);
create table public.sc_lines (
  id           bigint generated always as identity primary key,
  bay_id       bigint not null references sc_bays on delete cascade,
  key          text not null,                  -- inventory id, or 'U:<unknown uuid>'
  inventory_id text,
  unknown_id   uuid references sc_unknowns on delete cascade,
  final        numeric,
  status       text not null default 'open' check (status in ('open','recount','supervisor','done','excluded','void')),
  override_qty numeric,
  override_by  text,
  override_reason text,
  recount_after int,                           -- recount requested: only counts after this one
  recount_prior numeric,
  excluded     boolean not null default false,
  unique (bay_id, key)
);
create table public.sc_entries (
  id          uuid primary key,
  round_id    bigint not null references sc_rounds on delete cascade,
  line_id     bigint not null references sc_lines on delete cascade,
  qty         numeric not null check (qty >= 0),
  damaged     numeric not null default 0 check (damaged >= 0),
  not_here    boolean not null default false,
  note        text,
  people      text[] not null default '{}',
  device_id   uuid references sc_devices on delete set null,
  source      text not null default 'app' check (source in ('app','paper')),
  held        boolean not null default false,
  late        boolean not null default false,
  late_seen   boolean not null default false,
  counted_at  timestamptz not null default now(),
  received_at timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   text
);
create index sc_entries_line on sc_entries (line_id);
create index sc_entries_round on sc_entries (round_id);
create table public.sc_reports (           -- "wrong item" raised while counting
  id        uuid primary key,
  bay_id    bigint not null references sc_bays on delete cascade,
  n         int not null,
  from_key  text not null,
  to_key    text not null,
  status    text not null default 'open' check (status in ('open','accepted','rejected')),
  people    text[] not null default '{}',
  created_at timestamptz not null default now()
);
create table public.sc_photos (
  id          uuid primary key,
  event_id    bigint not null references sc_events on delete cascade,
  unknown_id  uuid references sc_unknowns on delete cascade,
  inventory_id text,
  path        text not null,
  uploaded_at timestamptz,
  device_id   uuid,
  created_at  timestamptz not null default now()
);
create table public.sc_aliases (inventory_id text not null, label_text text not null, photo_path text, created_at timestamptz not null default now(), primary key (inventory_id, label_text));
create table public.sc_zeros (
  site_id bigint not null references sc_sites on delete cascade, inventory_id text not null,
  reason text not null, by_name text, at timestamptz not null default now(), primary key (site_id, inventory_id)
);
create table public.sc_seen (uid uuid primary key, at timestamptz not null default now());  -- sync events already applied
create table public.sc_rejects (id bigint generated always as identity primary key, device_id uuid, payload jsonb, error text, at timestamptz not null default now(), cleared boolean not null default false);

do $$ declare t text; begin
  foreach t in array array['sc_events','sc_sites','sc_bays','sc_bay_hints','sc_items','sc_book','sc_devices','sc_join_fails','sc_rounds',
    'sc_round_devices','sc_unknowns','sc_lines','sc_entries','sc_reports','sc_photos','sc_aliases','sc_zeros','sc_seen','sc_rejects'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ------------------------------------------------------------------
-- Settlement: the one place a line's final quantity is decided
-- ------------------------------------------------------------------
create function public._sc_required(p_bay bigint) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(b.counts_required, s.counts_required) from sc_bays b join sc_sites s on s.id = b.site_id where b.id = p_bay;
$$;

create function public._sc_settle(p_line bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  l sc_lines; req int; tol numeric; m int; after int; v numeric[]; cnt int; f numeric; st text; i int; j int; any_live boolean;
begin
  select * into l from sc_lines where id = p_line for update;
  if not found then return; end if;
  select exists (select 1 from sc_entries where line_id = p_line and voided_at is null) into any_live;
  if l.excluded then
    update sc_lines set status = 'excluded', final = null where id = p_line; return;
  end if;
  if l.override_qty is not null then
    update sc_lines set status = 'done', final = l.override_qty where id = p_line; return;
  end if;
  if not any_live then
    update sc_lines set status = 'void', final = null where id = p_line; return;
  end if;
  req := _sc_required(l.bay_id);
  select e.tolerance into tol from sc_events e join sc_sites s on s.event_id = e.id join sc_bays b on b.site_id = s.id where b.id = l.bay_id;
  select coalesce(max(n), 0) into m from sc_rounds where bay_id = l.bay_id and submitted_at is not null;
  after := coalesce(l.recount_after, 0);
  -- One value per submitted count, in count order. A count with no entry for the item is blank, not 0.
  select coalesce(array_agg(q order by n), '{}') into v from (
    select r.n, sum(e.qty) q from sc_entries e join sc_rounds r on r.id = e.round_id
     where e.line_id = p_line and e.voided_at is null and not e.held and r.submitted_at is not null and r.n > after
     group by r.n) x;
  cnt := coalesce(array_length(v, 1), 0);
  f := null;
  if l.recount_after is not null then
    if cnt >= 1 and abs(v[1] - l.recount_prior) <= tol then f := v[1]; end if;
  elsif req = 1 then
    if cnt >= 1 then f := v[1]; end if;
  end if;
  if f is null and (req = 2 or l.recount_after is not null) then
    <<agree>>
    for i in 2..cnt loop
      for j in 1..i-1 loop
        if abs(v[i] - v[j]) <= tol then f := v[i]; exit agree; end if;
      end loop;
    end loop;
  end if;
  if f is not null then st := 'done';
  elsif l.recount_after is null and m < req then st := 'open';
  elsif l.recount_after is not null and cnt = 0 then st := 'recount';
  elsif cnt >= 4 then st := 'supervisor';
  else st := 'recount';
  end if;
  update sc_lines set status = st, final = f where id = p_line;
end $$;

-- Bay grouping from its name: A07 -> A, 9UP -> UP, anything else -> Other. The desk can change it.
create function public._sc_aisle(p_name text) returns text language sql immutable as $$
  select coalesce(upper(coalesce(substring(p_name from '^([A-Za-z])[0-9]'), substring(p_name from '^[0-9]+(LO|UP|lo|up)$'))), 'Other');
$$;

create function public._sc_settle_bay(p_bay bigint) returns void
language plpgsql security definer set search_path = public as $$
declare x bigint;
begin
  for x in select id from sc_lines where bay_id = p_bay order by id loop perform _sc_settle(x); end loop;
end $$;

-- The count a team would do next on this bay, or null when there is nothing left to count.
create function public._sc_next_n(p_bay bigint) returns int
language plpgsql stable security definer set search_path = public as $$
declare o int; m int;
begin
  select min(n) into o from sc_rounds r where r.bay_id = p_bay and r.submitted_at is null
     and (exists (select 1 from sc_round_devices d where d.round_id = r.id and not d.held)
       or exists (select 1 from sc_entries e where e.round_id = r.id and e.voided_at is null and not e.held));
  if o is not null then return o; end if;
  select coalesce(max(n), 0) into m from sc_rounds where bay_id = p_bay and submitted_at is not null;
  if m = 0 then return 1; end if;
  if m < _sc_required(p_bay) then return m + 1; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status in ('recount','supervisor')) then return m + 1; end if;
  return null;
end $$;

create function public._sc_bay_status(p_bay bigint) returns text
language plpgsql stable security definer set search_path = public as $$
declare b sc_bays; nx int; m int; o boolean;
begin
  select * into b from sc_bays where id = p_bay;
  if b.closed_at is not null then return 'closed'; end if;
  nx := _sc_next_n(p_bay);
  select coalesce(max(n), 0) into m from sc_rounds where bay_id = p_bay and submitted_at is not null;
  select exists (select 1 from sc_rounds r where r.bay_id = p_bay and r.submitted_at is null and r.n = nx) into o;
  if o then return 'counting'; end if;
  if m = 0 then return 'not_started'; end if;
  if m < _sc_required(p_bay) then return 'ready'; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status = 'supervisor') then return 'supervisor'; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status = 'recount') then return 'recount'; end if;
  return 'done';
end $$;

-- ------------------------------------------------------------------
-- Counter side (no accounts; a device token)
-- ------------------------------------------------------------------
create function public._sc_hash(p text) returns text language sql immutable as $$ select encode(sha256(convert_to(coalesce(p,''), 'UTF8')), 'hex') $$;

create function public._sc_device(p_token text) returns public.sc_devices
language plpgsql security definer set search_path = public as $$
declare d sc_devices;
begin
  select * into d from sc_devices where token = _sc_hash(p_token);
  if not found then raise exception 'This device needs to join again' using errcode = 'SC001'; end if;
  return d;
end $$;

create function public.sc_join(p_code text, p_client uuid, p_people text[]) returns jsonb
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
  select coalesce(array_agg(left(btrim(x), 40)), '{}') into ppl from unnest(p_people) x where btrim(x) <> '';
  if cardinality(ppl) = 0 then return jsonb_build_object('ok', false, 'error', 'Add the names of the people on this tablet.'); end if;
  tok := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into sc_devices (event_id, client_id, token, people, approved_at)
  values (e.id, p_client, _sc_hash(tok), ppl, case when e.device_approval then null else now() end)
  on conflict (event_id, client_id) do update set token = excluded.token, people = excluded.people, last_seen = now()
  returning * into d;
  return jsonb_build_object('ok', true, 'token', tok, 'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind));
end $$;

-- Item list for search. Descriptions only: never a quantity or a cost.
create function public.sc_catalog(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); e sc_events;
begin
  if d.approved_at is null then raise exception 'Waiting for the desk to approve this device' using errcode = 'SC002'; end if;
  select * into e from sc_events where id = d.event_id;
  return jsonb_build_object(
    'items', (select coalesce(jsonb_agg(jsonb_build_array(inventory_id, description, item_status) order by description), '[]'::jsonb)
                from sc_items where event_id = e.id),
    'stocked', (select coalesce(jsonb_object_agg(site_id, ids), '{}'::jsonb) from (
                  select s.id site_id, jsonb_agg(b.inventory_id) ids from sc_sites s
                    join sc_book b on b.event_id = e.id and b.snapshot_at = e.snapshot_at and b.warehouse_id = s.code and b.qty > 0
                   where s.event_id = e.id and s.uses_bays group by s.id) x),
    'aliases', (select coalesce(jsonb_agg(jsonb_build_array(inventory_id, label_text)), '[]'::jsonb) from sc_aliases));
end $$;

create function public.sc_state(p_token text, p_people text[] default null, p_unsent int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); e sc_events; ppl text[];
begin
  select * into e from sc_events where id = d.event_id;
  select coalesce(array_agg(left(btrim(x), 40)), '{}') into ppl from unnest(p_people) x where btrim(x) <> '';
  update sc_devices set last_seen = now(), unsent = greatest(coalesce(p_unsent, 0), 0),
         people = case when cardinality(ppl) > 0 then ppl else people end where id = d.id returning * into d;
  if d.approved_at is null or d.revoked_at is not null then
    return jsonb_build_object('device', jsonb_build_object('approved', d.approved_at is not null, 'revoked', d.revoked_at is not null, 'name', d.name));
  end if;
  return jsonb_build_object(
    'device', jsonb_build_object('approved', true, 'revoked', false, 'name', d.name, 'id', d.id),
    'event', jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'closed', e.closed_at is not null,
                                'overlap_rule', e.overlap_rule, 'qty_confirm_over', e.qty_confirm_over),
    'people_used', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_devices x, unnest(x.people) p where x.event_id = e.id),
    'counted', (select coalesce(jsonb_agg(distinct l.inventory_id), '[]'::jsonb) from sc_lines l join sc_bays b on b.id = l.bay_id
                  join sc_sites s on s.id = b.site_id where s.event_id = e.id and l.inventory_id is not null),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort, id), '[]'::jsonb)
                from sc_sites where event_id = e.id and uses_bays and closed_at is null),
    'bays', (select coalesce(jsonb_agg(_sc_counter_bay(b.id, d.id) order by s.sort, b.aisle, b.sort, b.name), '[]'::jsonb)
               from sc_bays b join sc_sites s on s.id = b.site_id
              where s.event_id = e.id and s.uses_bays and s.closed_at is null and b.closed_at is null and not b.hidden));
end $$;

-- What a counter may see of one bay. Quantities only from the count they are doing now.
create function public._sc_counter_bay(p_bay bigint, p_device uuid) returns jsonb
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
    'active', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_round_devices rd join sc_devices x on x.id = rd.device_id, unnest(x.people) p
                where rd.round_id = rid and rd.left_at is null and rd.device_id <> p_device),
    'before', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_entries en join sc_rounds r on r.id = en.round_id, unnest(en.people) p
                where r.bay_id = p_bay and r.n < nx and en.voided_at is null),
    'hints', (select coalesce(jsonb_agg(inventory_id), '[]'::jsonb) from sc_bay_hints where bay_id = p_bay),
    'photo_wanted', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'tag', tag, 'label', label_text)), '[]'::jsonb)
                       from sc_unknowns where bay_id = p_bay and status = 'photo_requested'));
end $$;

create function public._sc_line(p_bay bigint, p_key text) returns bigint
language plpgsql security definer set search_path = public as $$
declare x bigint; u uuid; inv text;
begin
  select id into x from sc_lines where bay_id = p_bay and key = p_key;
  if found then return x; end if;
  if p_key like 'U:%' then
    u := substr(p_key, 3)::uuid;
    if not exists (select 1 from sc_unknowns where id = u) then raise exception 'Unknown item not registered'; end if;
    -- Already matched by the desk: late piles go to the real item.
    select matched_id into inv from sc_unknowns where id = u and status = 'matched';
    if inv is not null then return _sc_line(p_bay, inv); end if;
  else
    inv := p_key; u := null;
    if not exists (select 1 from sc_items i join sc_sites s on s.event_id = i.event_id join sc_bays b on b.site_id = s.id
                    where b.id = p_bay and i.inventory_id = p_key) then raise exception 'Unknown inventory id %', p_key; end if;
  end if;
  insert into sc_lines (bay_id, key, inventory_id, unknown_id) values (p_bay, p_key, inv, u)
  on conflict (bay_id, key) do update set key = excluded.key returning id into x;
  return x;
end $$;

-- A device joining a count. "help" adds to whatever is there; "fresh" (it saw nobody) is held for the
-- desk if somebody else was in fact already counting it, so two offline tablets never add up silently.
create function public._sc_participate(p_bay bigint, p_n int, p_device uuid, p_mode text) returns public.sc_round_devices
language plpgsql security definer set search_path = public as $$
declare r sc_rounds; rd sc_round_devices; h boolean;
begin
  insert into sc_rounds (bay_id, n) values (p_bay, p_n) on conflict (bay_id, n) do nothing;
  select * into r from sc_rounds where bay_id = p_bay and n = p_n for update;
  select * into rd from sc_round_devices where round_id = r.id and device_id = p_device;
  if found then
    update sc_round_devices set left_at = null where round_id = r.id and device_id = p_device returning * into rd;
    return rd;
  end if;
  h := coalesce(p_mode, 'fresh') <> 'help' and (r.submitted_at is not null or exists (
         select 1 from sc_round_devices o where o.round_id = r.id and not o.held
            and (o.left_at is null or exists (select 1 from sc_entries e where e.round_id = r.id and e.device_id = o.device_id and e.voided_at is null))));
  insert into sc_round_devices (round_id, device_id, held) values (r.id, p_device, h) returning * into rd;
  return rd;
end $$;

create function public._sc_apply(d public.sc_devices, ev jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  t text := ev->>'type'; bay sc_bays; s sc_sites; rd sc_round_devices; r sc_rounds; lid bigint; ppl text[]; at_ timestamptz;
  u uuid; nn int; n_ int := (ev->>'n')::int; closed boolean; en sc_entries;
begin
  select coalesce(array_agg(left(x, 40)), '{}') into ppl from jsonb_array_elements_text(coalesce(ev->'people', '[]')) x;
  if cardinality(ppl) = 0 then ppl := d.people; end if;
  at_ := least(coalesce((ev->>'at')::timestamptz, now()), now());
  if t = 'void' then
    select e.* into en from sc_entries e join sc_rounds rr on rr.id = e.round_id join sc_bays b on b.id = rr.bay_id
      join sc_sites st on st.id = b.site_id where e.id = (ev->>'entry_id')::uuid and st.event_id = d.event_id;
    if found and en.voided_at is null then
      update sc_entries set voided_at = now(), voided_by = array_to_string(ppl, ', ') where id = en.id;
      perform _sc_settle(en.line_id);
    end if;
    return;
  end if;

  select b.* into bay from sc_bays b join sc_sites st on st.id = b.site_id where b.id = (ev->>'bay_id')::bigint and st.event_id = d.event_id;
  if not found then raise exception 'Bay not found'; end if;
  select * into s from sc_sites where id = bay.site_id;
  closed := s.closed_at is not null or bay.closed_at is not null
            or exists (select 1 from sc_events where id = d.event_id and closed_at is not null);

  if t = 'unknown' then
    u := (ev->>'unknown_id')::uuid;
    if not exists (select 1 from sc_unknowns where id = u) then
      perform pg_advisory_xact_lock(hashtext('sc_unknown_tag'));
      select count(*) + 1 into nn from sc_unknowns where event_id = d.event_id;
      insert into sc_unknowns (id, event_id, bay_id, tag, label_text, people)
      values (u, d.event_id, bay.id, 'U-' || lpad(nn::text, 3, '0'), left(coalesce(ev->>'label', ''), 300), ppl);
    end if;
    return;
  end if;
  if t = 'photo_reply' then
    update sc_unknowns set status = 'open', label_text = coalesce(nullif(left(ev->>'label', 300), ''), label_text)
     where id = (ev->>'unknown_id')::uuid and event_id = d.event_id and status = 'photo_requested';
    return;
  end if;
  if n_ is null or n_ < 1 or n_ > 20 then raise exception 'Bad count number'; end if;

  if t = 'open' then
    if not closed then perform _sc_participate(bay.id, n_, d.id, ev->>'mode'); end if;
  elsif t = 'entry' then
    rd := _sc_participate(bay.id, n_, d.id, ev->>'mode');
    select * into r from sc_rounds where id = rd.round_id;
    lid := _sc_line(bay.id, ev->>'key');
    insert into sc_entries (id, round_id, line_id, qty, damaged, not_here, note, people, device_id, held, late, counted_at)
    values ((ev->>'id')::uuid, r.id, lid, (ev->>'qty')::numeric, coalesce((ev->>'damaged')::numeric, 0),
            coalesce((ev->>'not_here')::boolean, false), nullif(left(ev->>'note', 300), ''), ppl, d.id,
            rd.held or closed, r.submitted_at is not null, at_)
    on conflict (id) do nothing;
    perform _sc_settle(lid);
  elsif t = 'wrong' then
    insert into sc_reports (id, bay_id, n, from_key, to_key, people)
    values ((ev->>'id')::uuid, bay.id, n_, ev->>'from_key', ev->>'to_key', ppl) on conflict (id) do nothing;
  elsif t = 'submit' then
    if closed then return; end if;
    rd := _sc_participate(bay.id, n_, d.id, ev->>'mode');
    if rd.held then
      update sc_round_devices set held_submitted = true, left_at = now() where round_id = rd.round_id and device_id = d.id;
    else
      update sc_rounds set submitted_at = coalesce(submitted_at, now()) where id = rd.round_id;
      update sc_round_devices set left_at = coalesce(left_at, now()) where round_id = rd.round_id;
      perform _sc_settle_bay(bay.id);
    end if;
  elsif t = 'leave' then
    update sc_round_devices x set left_at = now() from sc_rounds rr
     where rr.id = x.round_id and rr.bay_id = bay.id and rr.n = n_ and x.device_id = d.id;
  else
    raise exception 'Unknown action';
  end if;
end $$;

-- Idempotent: each action carries its own uuid. A bad one is kept in sc_rejects, never retried forever, never lost.
create function public.sc_sync(p_token text, p_events jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); ev jsonb; done jsonb := '[]'; uid_ uuid; fresh int;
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
        perform _sc_apply(d, ev);
      exception when others then
        insert into sc_rejects (device_id, payload, error) values (d.id, ev, sqlerrm);
      end;
    end if;
    done := done || to_jsonb(uid_);
  end loop;
  update sc_devices set last_seen = now() where id = d.id;
  return jsonb_build_object('done', done);
end $$;

create function public.sc_file_authorize(p_token text, p_photo uuid, p_unknown uuid) returns text
language plpgsql security definer set search_path = public as $$
declare d sc_devices := _sc_device(p_token); path_ text;
begin
  if d.approved_at is null then raise exception 'Not approved'; end if;
  if not exists (select 1 from sc_unknowns where id = p_unknown and event_id = d.event_id) then
    raise exception 'Unknown item not sent yet' using errcode = 'SC404';
  end if;
  path_ := d.event_id || '/' || p_unknown || '/' || p_photo || '.jpg';
  insert into sc_photos (id, event_id, unknown_id, path, device_id) values (p_photo, d.event_id, p_unknown, path_, d.id)
  on conflict (id) do nothing;
  return path_;
end $$;

-- ------------------------------------------------------------------
-- Desk
-- ------------------------------------------------------------------
create function public._sc_is_desk() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from dispatch_roles where user_id = auth.uid() and role in ('stockcount','stockcount_admin'));
$$;
create function public._sc_is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from dispatch_roles where user_id = auth.uid() and role = 'stockcount_admin');
$$;
create function public._sc_need_desk() returns void language plpgsql stable security definer set search_path = public as $$
begin if not _sc_is_desk() then raise exception 'You need the Stock count role'; end if; end $$;
create function public._sc_need_admin() returns void language plpgsql stable security definer set search_path = public as $$
begin if not _sc_is_admin() then raise exception 'Only a stock count admin can do that'; end if; end $$;
create function public._sc_log(p_action text, p_id text, p_note text) returns void language plpgsql security definer set search_path = public as $$
begin perform _audit('stockcount.' || p_action, 'stock_count', p_id, p_note); end $$;

create function public.sc_desk_events() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return jsonb_build_object('admin', _sc_is_admin(),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'closed', closed_at is not null) order by id desc), '[]'::jsonb) from sc_events));
end $$;

create function public.sc_desk_state(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e sc_events;
begin
  perform _sc_need_desk();
  select * into e from sc_events where id = p_event;
  if not found then raise exception 'No such count'; end if;
  return jsonb_build_object(
    'admin', _sc_is_admin(),
    'event', to_jsonb(e),
    'sites', (select coalesce(jsonb_agg(to_jsonb(s) order by s.sort, s.id), '[]'::jsonb) from sc_sites s where s.event_id = e.id),
    'bays', (select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object(
                 'required', coalesce(b.counts_required, s.counts_required),
                 'status', _sc_bay_status(b.id), 'n', _sc_next_n(b.id),
                 'rounds', (select coalesce(jsonb_agg(jsonb_build_object('n', r.n, 'submitted', r.submitted_at) order by r.n), '[]'::jsonb) from sc_rounds r where r.bay_id = b.id),
                 'active', (select coalesce(jsonb_agg(distinct p), '[]'::jsonb) from sc_rounds r join sc_round_devices rd on rd.round_id = r.id and rd.left_at is null
                              join sc_devices x on x.id = rd.device_id, unnest(x.people) p where r.bay_id = b.id and r.submitted_at is null),
                 'overlap', (select coalesce(jsonb_agg(person), '[]'::jsonb) from (
                               select lower(p) person from sc_entries en join sc_rounds r on r.id = en.round_id, unnest(en.people) p
                                where r.bay_id = b.id and en.voided_at is null and en.source = 'app' group by 1 having count(distinct r.n) > 1) o),
                 'last', (select max(en.received_at) from sc_entries en join sc_rounds r on r.id = en.round_id where r.bay_id = b.id))
               order by s.sort, b.aisle, b.sort, b.name), '[]'::jsonb)
               from sc_bays b join sc_sites s on s.id = b.site_id where s.event_id = e.id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'bay', l.bay_id, 'key', l.key, 'item', l.inventory_id, 'tag', u.tag,
                 'label', u.label_text, 'status', l.status, 'final', l.final, 'override', l.override_qty, 'override_by', l.override_by,
                 'override_reason', l.override_reason,
                 'vals', (select coalesce(jsonb_object_agg(n, q), '{}'::jsonb) from (
                            select r.n, sum(en.qty) q from sc_entries en join sc_rounds r on r.id = en.round_id
                             where en.line_id = l.id and en.voided_at is null and not en.held group by r.n) v),
                 'damaged', (select coalesce(max(d), 0) from (select sum(en.damaged) d from sc_entries en where en.line_id = l.id and en.voided_at is null and not en.held group by en.round_id) z))
               order by l.id), '[]'::jsonb)
               from sc_lines l join sc_bays b on b.id = l.bay_id join sc_sites s on s.id = b.site_id left join sc_unknowns u on u.id = l.unknown_id
              where s.event_id = e.id and l.status <> 'void'),
    'book', (select coalesce(jsonb_agg(jsonb_build_array(warehouse_id, inventory_id, qty)), '[]'::jsonb)
               from sc_book where event_id = e.id and snapshot_at = e.snapshot_at),
    'zeros', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from sc_zeros z join sc_sites s on s.id = z.site_id where s.event_id = e.id),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'people', people, 'approved', approved_at is not null,
                  'revoked', revoked_at is not null, 'last_seen', last_seen, 'unsent', unsent) order by created_at), '[]'::jsonb) from sc_devices where event_id = e.id),
    'held', (select coalesce(jsonb_agg(jsonb_build_object('round', r.id, 'device', rd.device_id, 'bay', r.bay_id, 'n', r.n, 'name', x.name,
                  'people', x.people, 'entries', (select count(*) from sc_entries en where en.round_id = r.id and en.device_id = rd.device_id and en.voided_at is null))), '[]'::jsonb)
               from sc_round_devices rd join sc_rounds r on r.id = rd.round_id join sc_devices x on x.id = rd.device_id
              where x.event_id = e.id and (rd.held or exists (select 1 from sc_entries en where en.round_id = r.id and en.device_id = rd.device_id and en.held and en.voided_at is null))
                and exists (select 1 from sc_entries en where en.round_id = r.id and en.device_id = rd.device_id and en.held and en.voided_at is null)),
    'late', (select coalesce(jsonb_agg(jsonb_build_object('line', en.line_id, 'bay', r.bay_id, 'n', r.n, 'at', en.received_at)), '[]'::jsonb)
               from sc_entries en join sc_rounds r on r.id = en.round_id join sc_bays b on b.id = r.bay_id join sc_sites s on s.id = b.site_id
              where s.event_id = e.id and en.late and not en.late_seen and not en.held and en.voided_at is null and en.source = 'app'),
    'unknowns', (select coalesce(jsonb_agg(to_jsonb(u) || jsonb_build_object('photos',
                   (select coalesce(jsonb_agg(path order by created_at), '[]'::jsonb) from sc_photos p where p.unknown_id = u.id and p.uploaded_at is not null)) order by u.created_at), '[]'::jsonb)
                   from sc_unknowns u where u.event_id = e.id),
    'reports', (select coalesce(jsonb_agg(to_jsonb(rp) order by rp.created_at), '[]'::jsonb) from sc_reports rp join sc_bays b on b.id = rp.bay_id
                  join sc_sites s on s.id = b.site_id where s.event_id = e.id and rp.status = 'open'),
    'rejects', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'error', j.error, 'payload', j.payload, 'at', j.at, 'device', x.name)), '[]'::jsonb)
                  from sc_rejects j join sc_devices x on x.id = j.device_id where x.event_id = e.id and not j.cleared),
    'other_stock', (select coalesce(jsonb_agg(jsonb_build_object('warehouse', warehouse_id, 'items', c, 'units', q)), '[]'::jsonb) from (
                      select b.warehouse_id, count(*) c, sum(b.qty) q from sc_book b where b.event_id = e.id and b.snapshot_at = e.snapshot_at and b.qty <> 0
                         and not exists (select 1 from sc_sites s where s.event_id = e.id and s.code = b.warehouse_id) group by 1) o));
end $$;

create function public.sc_desk_items(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(jsonb_build_array(inventory_id, description, item_status, avg_cost, item_class) order by description), '[]'::jsonb)
            from sc_items where event_id = p_event);
end $$;

create function public.sc_line_detail(p_line bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', en.id, 'n', r.n, 'qty', en.qty, 'damaged', en.damaged, 'not_here', en.not_here,
            'note', en.note, 'people', en.people, 'device', x.name, 'source', en.source, 'held', en.held, 'late', en.late,
            'at', en.counted_at, 'voided', en.voided_at is not null, 'voided_by', en.voided_by, 'submitted', r.submitted_at is not null) order by r.n, en.counted_at), '[]'::jsonb)
            from sc_entries en join sc_rounds r on r.id = en.round_id left join sc_devices x on x.id = en.device_id where en.line_id = p_line);
end $$;

create function public.sc_override(p_line bigint, p_qty numeric, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare prev numeric;
begin
  perform _sc_need_admin();
  if p_qty is not null and (p_qty < 0 or btrim(coalesce(p_reason, '')) = '') then raise exception 'Give a quantity and a reason'; end if;
  select final into prev from sc_lines where id = p_line;
  update sc_lines set override_qty = p_qty, override_reason = case when p_qty is null then null else p_reason end,
         override_by = case when p_qty is null then null else dispatch_actor_name() end where id = p_line;
  perform _sc_settle(p_line);
  perform _sc_log('override', p_line::text, case when p_qty is null then 'Override cleared' else coalesce(prev::text, '-') || ' -> ' || p_qty || ': ' || p_reason end);
end $$;

-- Recount the given lines (every bay holding an item, when the desk picks an item).
create function public.sc_recount(p_lines bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare x sc_lines;
begin
  perform _sc_need_desk();
  for x in select * from sc_lines where id = any (p_lines) and status = 'done' and override_qty is null loop
    update sc_lines set recount_after = (select coalesce(max(n), 0) from sc_rounds where bay_id = x.bay_id), recount_prior = x.final where id = x.id;
    perform _sc_settle(x.id);
    perform _sc_log('recount', x.id::text, 'Recount requested (was ' || x.final || ')');
  end loop;
end $$;

create function public.sc_void_entry(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l bigint;
begin
  perform _sc_need_desk();
  update sc_entries set voided_at = now(), voided_by = dispatch_actor_name() where id = p_entry and voided_at is null returning line_id into l;
  if l is not null then perform _sc_settle(l); perform _sc_log('void', l::text, 'Entry voided'); end if;
end $$;

create function public.sc_resolve_held(p_round bigint, p_device uuid, p_how text) returns void
language plpgsql security definer set search_path = public as $$
declare r sc_rounds; rd sc_round_devices; nn int; nid bigint;
begin
  perform _sc_need_desk();
  select * into r from sc_rounds where id = p_round;
  select * into rd from sc_round_devices where round_id = p_round and device_id = p_device;
  if r.id is null or rd.round_id is null then raise exception 'Already sorted out'; end if;
  if p_how = 'add' then
    update sc_entries set held = false where round_id = p_round and device_id = p_device;
    update sc_round_devices set held = false where round_id = p_round and device_id = p_device;
  elsif p_how = 'discard' then
    update sc_entries set voided_at = now(), voided_by = dispatch_actor_name(), held = false where round_id = p_round and device_id = p_device and voided_at is null and held;
    update sc_round_devices set held = false, left_at = coalesce(left_at, now()) where round_id = p_round and device_id = p_device;
  elsif p_how = 'separate' then
    select coalesce(max(n), 0) + 1 into nn from sc_rounds where bay_id = r.bay_id;
    insert into sc_rounds (bay_id, n, submitted_at) values (r.bay_id, nn, case when rd.held_submitted then now() end) returning id into nid;
    insert into sc_round_devices (round_id, device_id, left_at) values (nid, p_device, case when rd.held_submitted then now() end);
    update sc_entries set round_id = nid, held = false where round_id = p_round and device_id = p_device and held;
    delete from sc_round_devices where round_id = p_round and device_id = p_device;
  else raise exception 'Unknown choice';
  end if;
  perform _sc_settle_bay(r.bay_id);
  perform _sc_log('collision', r.bay_id::text, p_how);
end $$;

create function public.sc_release_bay(p_bay bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_round_devices x set left_at = now() from sc_rounds r where r.id = x.round_id and r.bay_id = p_bay and x.left_at is null;
end $$;

-- Finish an open count from the desk (a team walked off without submitting, or paper is typed in).
create function public.sc_submit_round(p_bay bigint, p_n int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_rounds set submitted_at = coalesce(submitted_at, now()) where bay_id = p_bay and n = p_n;
  if not found then raise exception 'Nothing entered for count %', p_n; end if;
  update sc_round_devices x set left_at = coalesce(left_at, now()) from sc_rounds r where r.id = x.round_id and r.bay_id = p_bay and r.n = p_n;
  perform _sc_settle_bay(p_bay);
  perform _sc_log('submit', p_bay::text, 'Count ' || p_n || ' finished from the desk');
end $$;

-- Paper sheets: one typed figure per item per count. Nothing settles until that count is marked finished.
create function public.sc_paper_save(p_bay bigint, p_item text, p_n int, p_qty numeric, p_who text) returns bigint
language plpgsql security definer set search_path = public as $$
declare rid bigint; lid bigint;
begin
  perform _sc_need_desk();
  if p_n < 1 or p_n > 10 then raise exception 'Bad count number'; end if;
  if exists (select 1 from sc_bays b join sc_sites s on s.id = b.site_id where b.id = p_bay and s.closed_at is not null) then raise exception 'That site is closed'; end if;
  insert into sc_rounds (bay_id, n) values (p_bay, p_n) on conflict (bay_id, n) do nothing;
  select id into rid from sc_rounds where bay_id = p_bay and n = p_n;
  lid := _sc_line(p_bay, p_item);
  update sc_entries set voided_at = now(), voided_by = dispatch_actor_name() where line_id = lid and round_id = rid and voided_at is null and source = 'paper';
  if p_qty is not null then
    insert into sc_entries (id, round_id, line_id, qty, people, source)
    values (gen_random_uuid(), rid, lid, p_qty, array[coalesce(nullif(btrim(p_who), ''), dispatch_actor_name())], 'paper');
  end if;
  perform _sc_settle(lid);
  return lid;
end $$;

create function public.sc_device_set(p_device uuid, p_name text, p_approve boolean, p_revoke boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  update sc_devices set name = coalesce(nullif(btrim(p_name), ''), name),
    approved_at = case when p_approve then coalesce(approved_at, now()) else approved_at end,
    revoked_at = case when p_revoke is true then coalesce(revoked_at, now()) when p_revoke is false then null else revoked_at end
   where id = p_device;
  perform _sc_log('device', p_device::text, coalesce(p_name, '') || case when p_revoke then ' removed' when p_approve then ' approved' else '' end);
end $$;

create function public.sc_event_create(p_name text, p_kind text) returns bigint
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_admin();
  return _sc_new_event(p_name, p_kind);
end $$;

create function public._sc_new_event(p_name text, p_kind text) returns bigint
language plpgsql security definer set search_path = public as $$
declare eid bigint; sid bigint; s record;
begin
  insert into sc_events (name, kind, code, pin)
  values (p_name, p_kind, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
          lpad((floor(random() * 1000000))::int::text, 6, '0')) returning id into eid;
  for s in select * from (values ('71','71 Molynes Road',true,2,1), ('ASHENHIEM','Ashenheim Road',false,2,2),
                                 ('HILL RUN','Hill Run',false,2,3), ('BELL','4 Bell Road',false,1,4)) v(code,name,bays,req,sort) loop
    insert into sc_sites (event_id, code, name, uses_bays, counts_required, sort) values (eid, s.code, s.name, s.bays, s.req, s.sort) returning id into sid;
    if not s.bays then insert into sc_bays (site_id, name, hidden) values (sid, 'ALL', true); end if;
  end loop;
  perform _sc_load_items(eid);
  perform _sc_take_snapshot(eid);
  return eid;
end $$;

create function public._sc_load_items(p_event bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into sc_items (event_id, inventory_id, description, item_class, item_status, avg_cost)
  select p_event, inventory_id, coalesce(max(description), ''), max(item_class), max(item_status), coalesce(max(avg_cost), 0)
    from stock_items_raw where inventory_id is not null group by inventory_id
  on conflict (event_id, inventory_id) do update set description = excluded.description, item_class = excluded.item_class,
    item_status = excluded.item_status, avg_cost = excluded.avg_cost;
  insert into sc_items (event_id, inventory_id, description)
  select p_event, inventory_id, coalesce(max(description), '') from stock_by_warehouse group by inventory_id
  on conflict (event_id, inventory_id) do nothing;
end $$;

create function public._sc_take_snapshot(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ts timestamptz := clock_timestamp(); synced timestamptz; k int;
begin
  perform _sc_load_items(p_event);
  insert into sc_book (event_id, snapshot_at, warehouse_id, inventory_id, qty)
  select p_event, ts, warehouse_id, inventory_id, on_hand from stock_by_warehouse;
  get diagnostics k = row_count;
  select max(synced_at) into synced from stock_by_warehouse;
  update sc_events set snapshot_at = ts, stock_synced_at = synced where id = p_event;
  return jsonb_build_object('rows', k, 'synced_at', synced);
end $$;

-- Step 1 of a snapshot: ask Acumatica for fresh stock (same call the cron job makes; runs after commit).
create function public.sc_stock_refresh() returns timestamptz
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_admin();
  perform net.http_post(
    url := 'https://hzagwndglwhcepsirafi.supabase.co/functions/v1/sync-stock-by-warehouse',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
                 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_cron_token')),
    body := '{}'::jsonb, timeout_milliseconds := 150000);
  return now();
end $$;
create function public.sc_stock_synced_at() returns timestamptz
language plpgsql security definer set search_path = public as $$
begin perform _sc_need_admin(); return (select max(synced_at) from stock_by_warehouse); end $$;
create function public.sc_snapshot(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform _sc_need_admin();
  r := _sc_take_snapshot(p_event);
  perform _sc_log('snapshot', p_event::text, 'Book snapshot: ' || (r->>'rows') || ' rows, stock synced ' || (r->>'synced_at'));
  return r;
end $$;

create function public.sc_event_save(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare x bigint;
begin
  perform _sc_need_admin();
  update sc_events set
    name = coalesce(nullif(btrim(p->>'name'), ''), name),
    tolerance = coalesce((p->>'tolerance')::numeric, tolerance),
    overlap_rule = coalesce(p->>'overlap_rule', overlap_rule),
    device_approval = coalesce((p->>'device_approval')::boolean, device_approval),
    qty_confirm_over = coalesce((p->>'qty_confirm_over')::numeric, qty_confirm_over),
    closed_at = case when (p->>'closed')::boolean then coalesce(closed_at, now()) when not (p->>'closed')::boolean then null else closed_at end
   where id = p_event;
  if p ? 'tolerance' then
    for x in select b.id from sc_bays b join sc_sites s on s.id = b.site_id where s.event_id = p_event loop perform _sc_settle_bay(x); end loop;
  end if;
  perform _sc_log('settings', p_event::text, p::text);
end $$;

create function public.sc_site_save(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare s sc_sites; x bigint;
begin
  perform _sc_need_admin();
  if p->>'id' is null then
    insert into sc_sites (event_id, code, name, uses_bays, counts_required, sort)
    values (p_event, upper(btrim(p->>'code')), coalesce(nullif(btrim(p->>'name'), ''), p->>'code'), coalesce((p->>'uses_bays')::boolean, false),
            coalesce((p->>'counts_required')::int, 2), 9) returning * into s;
  else
    update sc_sites set name = coalesce(nullif(btrim(p->>'name'), ''), name), uses_bays = coalesce((p->>'uses_bays')::boolean, uses_bays),
      counts_required = coalesce((p->>'counts_required')::int, counts_required)
     where id = (p->>'id')::bigint and event_id = p_event returning * into s;
  end if;
  if not s.uses_bays then insert into sc_bays (site_id, name, hidden) values (s.id, 'ALL', true) on conflict (site_id, name) do nothing; end if;
  for x in select id from sc_bays where site_id = s.id loop perform _sc_settle_bay(x); end loop;
  perform _sc_log('site', s.id::text, p::text);
end $$;

-- Add / rename / re-aisle / reorder / close / reopen a bay. Bays with counts are closed, never deleted.
create function public.sc_bay_save(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare b sc_bays; nm text := btrim(coalesce(p->>'name', ''));
begin
  perform _sc_need_desk();
  if p->>'id' is null then
    if nm = '' then raise exception 'Name the bay'; end if;
    insert into sc_bays (site_id, name, aisle, sort) values ((p->>'site')::bigint, nm,
      coalesce(nullif(p->>'aisle', ''), _sc_aisle(nm)), coalesce((p->>'sort')::int, 0)) returning * into b;
  else
    if p ? 'counts_required' then perform _sc_need_admin(); end if;
    update sc_bays set name = coalesce(nullif(nm, ''), name), aisle = coalesce(p->>'aisle', aisle), sort = coalesce((p->>'sort')::int, sort),
      counts_required = case when p ? 'counts_required' then (p->>'counts_required')::int else counts_required end,
      closed_at = case when (p->>'closed')::boolean then coalesce(closed_at, now()) when not (p->>'closed')::boolean then null else closed_at end,
      closed_reason = case when (p->>'closed')::boolean then p->>'reason' when not (p->>'closed')::boolean then null else closed_reason end
     where id = (p->>'id')::bigint returning * into b;
    if (p->>'closed')::boolean and btrim(coalesce(p->>'reason', '')) = '' then raise exception 'Give a reason for closing the bay'; end if;
    perform _sc_settle_bay(b.id);
  end if;
  perform _sc_log('bay', b.id::text, p::text);
  return b.id;
end $$;

-- Delete only an untouched bay.
create function public.sc_bay_delete(p_bay bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  if exists (select 1 from sc_lines where bay_id = p_bay) or exists (select 1 from sc_rounds where bay_id = p_bay) then
    raise exception 'This bay has counts. Close it instead.';
  end if;
  delete from sc_bays where id = p_bay and not hidden;
  perform _sc_log('bay', p_bay::text, 'deleted');
end $$;

-- Move a line (and its entries) to another bay; piles add together within each count.
create function public._sc_move(p_line bigint, p_bay bigint, p_key text) returns bigint
language plpgsql security definer set search_path = public as $$
declare l sc_lines; t bigint; en record; rid bigint;
begin
  select * into l from sc_lines where id = p_line;
  t := _sc_line(p_bay, p_key);
  if t = p_line then return t; end if;
  for en in select e.id, r.n, r.submitted_at from sc_entries e join sc_rounds r on r.id = e.round_id where e.line_id = p_line loop
    insert into sc_rounds (bay_id, n, submitted_at) values (p_bay, en.n, en.submitted_at) on conflict (bay_id, n) do nothing;
    select id into rid from sc_rounds where bay_id = p_bay and n = en.n;
    update sc_entries set line_id = t, round_id = rid where id = en.id;
  end loop;
  perform _sc_settle(t);
  perform _sc_settle(p_line);
  return t;
end $$;

create function public.sc_line_move(p_line bigint, p_bay bigint) returns void
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  perform _sc_need_desk();
  select key into k from sc_lines where id = p_line;
  perform _sc_move(p_line, p_bay, k);
  perform _sc_log('move', p_line::text, 'Line moved to bay ' || p_bay);
end $$;

create function public.sc_bay_merge(p_from bigint, p_into bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l record;
begin
  perform _sc_need_desk();
  if p_from = p_into then raise exception 'Pick two different bays'; end if;
  if (select site_id from sc_bays where id = p_from) <> (select site_id from sc_bays where id = p_into) then raise exception 'Both bays must be in the same site'; end if;
  for l in select id, key from sc_lines where bay_id = p_from loop perform _sc_move(l.id, p_into, l.key); end loop;
  insert into sc_bay_hints (bay_id, inventory_id) select p_into, inventory_id from sc_bay_hints where bay_id = p_from on conflict do nothing;
  update sc_bays set closed_at = now(), closed_reason = 'Merged' where id = p_from;
  perform _sc_settle_bay(p_into);
  perform _sc_log('bay', p_from::text, 'merged into ' || p_into);
end $$;

-- Bays (and "seen here last year" items) from a list: [{name, items:[inventory_id]}]. No quantities.
create function public._sc_import(p_site bigint, p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare x jsonb; bid bigint; k int := 0; nm text;
begin
  for x in select * from jsonb_array_elements(p) loop
    nm := btrim(x->>'name'); continue when coalesce(nm, '') = '';
    insert into sc_bays (site_id, name, aisle, sort) values (p_site, nm, coalesce(nullif(x->>'aisle', ''), _sc_aisle(nm)), 0)
    on conflict (site_id, name) do update set name = excluded.name returning id into bid;
    insert into sc_bay_hints (bay_id, inventory_id)
    select bid, v from jsonb_array_elements_text(coalesce(x->'items', '[]')) v on conflict do nothing;
    k := k + 1;
  end loop;
  return k;
end $$;
create function public.sc_import_bays(p_site bigint, p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare k int;
begin
  perform _sc_need_admin();
  k := _sc_import(p_site, p);
  perform _sc_log('import', p_site::text, k || ' bays imported');
  return k;
end $$;

create function public.sc_unknown_resolve(p_unknown uuid, p_how text, p_item text default null, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare u sc_unknowns; l sc_lines; t bigint; ph text;
begin
  perform _sc_need_desk();
  select * into u from sc_unknowns where id = p_unknown;
  if not found or u.status in ('matched','not_stock') then raise exception 'Already dealt with'; end if;
  if p_how = 'match' then
    if not exists (select 1 from sc_items where event_id = u.event_id and inventory_id = p_item) then raise exception 'Pick an item'; end if;
    for l in select * from sc_lines where unknown_id = u.id loop
      t := _sc_move(l.id, l.bay_id, p_item);
    end loop;
    update sc_unknowns set status = 'matched', matched_id = p_item where id = u.id;
    update sc_photos set inventory_id = p_item where unknown_id = u.id;
    select path into ph from sc_photos where unknown_id = u.id and uploaded_at is not null limit 1;
    if btrim(u.label_text) <> '' then
      insert into sc_aliases (inventory_id, label_text, photo_path) values (p_item, u.label_text, ph) on conflict do nothing;
    end if;
  elsif p_how = 'not_stock' then
    if btrim(coalesce(p_reason, '')) = '' then raise exception 'Give a reason'; end if;
    update sc_unknowns set status = 'not_stock', reason = p_reason where id = u.id;
    update sc_lines set excluded = true, status = 'excluded', final = null where unknown_id = u.id;
  elsif p_how = 'photo' then
    update sc_unknowns set status = 'photo_requested' where id = u.id;
  else raise exception 'Unknown choice';
  end if;
  perform _sc_log('unknown', u.tag, p_how || coalesce(' ' || p_item, '') || coalesce(' ' || p_reason, ''));
end $$;

create function public.sc_report_resolve(p_report uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare rp sc_reports; f bigint; t bigint; en record; rid bigint; x bigint;
begin
  perform _sc_need_desk();
  select * into rp from sc_reports where id = p_report and status = 'open';
  if not found then raise exception 'Already dealt with'; end if;
  select id into f from sc_lines where bay_id = rp.bay_id and key = rp.from_key;
  t := _sc_line(rp.bay_id, rp.to_key);
  if p_accept then
    -- Earlier counts named the wrong item: move them across, and drop the "not here" that said so.
    update sc_entries e set line_id = t from sc_rounds r where r.id = e.round_id and e.line_id = f and r.n < rp.n;
    update sc_entries e set voided_at = now(), voided_by = 'wrong item accepted' from sc_rounds r
     where r.id = e.round_id and e.line_id = f and r.n = rp.n and e.not_here and e.voided_at is null;
    perform _sc_settle(f); perform _sc_settle(t);
  else
    for x in select unnest(array[f, t]) loop
      update sc_lines set recount_after = null, recount_prior = null where id = x;
      perform _sc_settle(x);
    end loop;
  end if;
  update sc_reports set status = case when p_accept then 'accepted' else 'rejected' end where id = p_report;
  perform _sc_log('wrong_item', rp.bay_id::text, rp.from_key || ' -> ' || rp.to_key || case when p_accept then ' accepted' else ' rejected' end);
end $$;

create function public.sc_zero(p_site bigint, p_items text[], p_reason text, p_undo boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_admin();
  if p_undo then delete from sc_zeros where site_id = p_site and inventory_id = any (p_items);
  else
    if btrim(coalesce(p_reason, '')) = '' then raise exception 'Give a reason'; end if;
    insert into sc_zeros (site_id, inventory_id, reason, by_name)
    select p_site, x, p_reason, dispatch_actor_name() from unnest(p_items) x
    on conflict (site_id, inventory_id) do update set reason = excluded.reason, by_name = excluded.by_name, at = now();
  end if;
  perform _sc_log('zero', p_site::text, cardinality(p_items) || ' item(s): ' || coalesce(p_reason, 'undone'));
end $$;

create function public.sc_ack(p_what text, p_event bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  if p_what = 'late' then
    update sc_entries e set late_seen = true from sc_rounds r join sc_bays b on b.id = r.bay_id join sc_sites s on s.id = b.site_id
     where r.id = e.round_id and s.event_id = p_event and e.late;
  else
    update sc_rejects j set cleared = true from sc_devices d where d.id = j.device_id and d.event_id = p_event;
  end if;
end $$;

-- Close a site only when nothing is outstanding.
create function public.sc_site_blockers(p_site bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sc_sites; e sc_events;
begin
  perform _sc_need_desk();
  select * into s from sc_sites where id = p_site;
  select * into e from sc_events where id = s.event_id;
  return jsonb_build_object(
    'bays', (select count(*) from sc_bays b where b.site_id = s.id and b.closed_at is null
               and _sc_bay_status(b.id) not in ('done') and not (b.hidden and not exists (select 1 from sc_lines where bay_id = b.id))),
    'lines', (select count(*) from sc_lines l join sc_bays b on b.id = l.bay_id where b.site_id = s.id and b.closed_at is null and l.status in ('open','recount','supervisor')),
    'unknowns', (select count(*) from sc_unknowns u join sc_bays b on b.id = u.bay_id where b.site_id = s.id and u.status in ('open','photo_requested')),
    'not_found', (select count(*) from sc_book k where k.event_id = e.id and k.snapshot_at = e.snapshot_at and k.warehouse_id = s.code and k.qty > 0
                    and not exists (select 1 from sc_lines l join sc_bays b on b.id = l.bay_id where b.site_id = s.id and l.inventory_id = k.inventory_id and l.status not in ('void','excluded'))
                    and not exists (select 1 from sc_zeros z where z.site_id = s.id and z.inventory_id = k.inventory_id)),
    'unsent', case when s.uses_bays then (select count(*) from sc_devices where event_id = e.id and unsent > 0 and revoked_at is null) else 0 end,
    'held', (select count(*) from sc_entries en join sc_rounds r on r.id = en.round_id join sc_bays b on b.id = r.bay_id where b.site_id = s.id and en.held and en.voided_at is null),
    'reports', (select count(*) from sc_reports rp join sc_bays b on b.id = rp.bay_id where b.site_id = s.id and rp.status = 'open'));
end $$;

create function public.sc_site_close(p_site bigint, p_close boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare b jsonb;
begin
  perform _sc_need_admin();
  if p_close then
    b := sc_site_blockers(p_site);
    if exists (select 1 from jsonb_each(b) x where x.value::text::int > 0) then raise exception 'Still outstanding: %', b; end if;
    update sc_sites set closed_at = now(), closed_by = dispatch_actor_name() where id = p_site;
  else
    if btrim(coalesce(p_reason, '')) = '' then raise exception 'Give a reason for reopening'; end if;
    update sc_sites set closed_at = null, closed_by = null where id = p_site;
  end if;
  perform _sc_log('site_close', p_site::text, case when p_close then 'closed' else 'reopened: ' || p_reason end);
end $$;

create function public.sc_export(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return jsonb_build_object(
    'entries', (select coalesce(jsonb_agg(jsonb_build_object('line', en.line_id, 'n', r.n, 'qty', en.qty, 'damaged', en.damaged, 'note', en.note,
                   'people', en.people, 'device', x.name, 'source', en.source, 'at', en.counted_at, 'held', en.held,
                   'voided', en.voided_at is not null) order by en.line_id, r.n, en.counted_at), '[]'::jsonb)
                  from sc_entries en join sc_rounds r on r.id = en.round_id join sc_bays b on b.id = r.bay_id
                  join sc_sites s on s.id = b.site_id left join sc_devices x on x.id = en.device_id where s.event_id = p_event),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('at', at, 'who', actor_name, 'action', action, 'id', entity_id, 'note', note) order by at), '[]'::jsonb)
              from audit_log where entity = 'stock_count'));
end $$;

-- ------------------------------------------------------------------
-- Grants: nothing is callable except what is listed here
-- ------------------------------------------------------------------
do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'sc\_%' or p.proname like '\_sc\_%')
              and p.proname <> 'sc_rep_norm' loop  -- sales hub helper that happens to share the prefix
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('sc_join','sc_catalog','sc_state','sc_sync') then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    elsif f.proname = 'sc_file_authorize' then
      execute format('grant execute on function %s to service_role', f.sig);
    elsif f.proname like 'sc\_%' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
-- Storage policy helper is used inside RLS, so signed-in users must be able to call it.
grant execute on function public._sc_is_desk() to authenticated;

insert into storage.buckets (id, name, public) values ('sc-photos', 'sc-photos', false) on conflict (id) do nothing;
create policy sc_photos_read on storage.objects for select to authenticated using (bucket_id = 'sc-photos' and public._sc_is_desk());
