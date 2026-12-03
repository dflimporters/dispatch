-- Loading-bay arrival / departure scan (Joel, 2026-12-03).
--
-- A QR code posted in the loading bay opens driver/bay.html. The trucker picks their name (Ship Via) from
-- the list of truckers with a load today, taps Arrival or Departure, and the phone's position is checked
-- against the bay circle (STRICT: outside the radius, or no good fix, is rejected and the screen says to
-- ask the checker or supervisor, who can mark it by hand). No driver accounts, same as the driver app.
--
--   loads.bay_arrived_at / bay_left_at      first arrival / departure for the load. Written by the scan (every
--                                          open, not-yet-collected load of that trucker) or by staff by hand.
--   bay_scans                              one row per press: kind, trucker, name, device, position, distance to
--                                          the bay, accepted/rejected, flag (departure with no arrival), source.
--   bay_settings                           single row: feature flag (enabled), bay centre, radius (500 m to start),
--                                          set by the admin "Calibrate bay" button.
--   bay_candidates() / bay_scan()          anon (driver phone). Both do nothing while bay_settings.enabled is false.
--   bay_mark(load, kind, clear)            staff by hand (checker, picker, batcher, clerk, supervisor, manager,
--                                          admin). Logged as a load_events row (kind 'bay').
--   bay_calibrate / bay_set / bay_test     admin only.
--   admin_overview                         pickup_late no longer flags a load once it has bay_arrived_at, and
--                                          (only while the bay feature is enabled) also flags a finished load
--                                          whose truck has not arrived.
--
-- Plates are NOT in this migration (master list comes later). Departure without an arrival is accepted and
-- flagged, never blocked. Not-scanned-out loads give no warning (driver app is not rolled out yet).
--
-- Rollback: drop function public.bay_candidates(), public.bay_scan(text, text, uuid, text, double precision, double precision, real),
--   public.bay_mark(bigint, text, boolean), public.bay_calibrate(double precision, double precision, real),
--   public.bay_set(boolean, integer), public.bay_test(double precision, double precision), public._bay_distance(double precision, double precision);
--   drop table public.bay_scans, public.bay_settings;
--   alter table public.loads drop column bay_arrived_at, drop column bay_left_at;
--   and re-apply the previous admin_overview definition.

alter table public.loads
  add column bay_arrived_at timestamptz,
  add column bay_left_at    timestamptz;

create table public.bay_settings (
  id            boolean primary key default true check (id),
  enabled       boolean not null default false,
  lat           double precision,
  lng           double precision,
  radius_m      integer not null default 500 check (radius_m between 20 and 5000),
  max_accuracy_m integer not null default 100,   -- a fix worse than this is refused (can't tell where they are)
  calibrated_at timestamptz,
  calibrated_by text,
  calibrated_accuracy_m real
);
insert into public.bay_settings (id) values (true);

create table public.bay_scans (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  kind         text not null check (kind in ('arrival', 'departure')),
  source       text not null default 'scan' check (source in ('scan', 'manual')),
  trucker_key  text,
  ship_via     text,
  driver_name  text,
  device       uuid,
  lat          double precision,
  lng          double precision,
  accuracy_m   real,
  distance_m   integer,
  accepted     boolean not null,
  reject_reason text,
  flag         text,              -- 'no_arrival' = departure with no arrival logged
  load_ids     bigint[] not null default '{}',
  actor_name   text               -- staff who marked it by hand
);
create index bay_scans_at on public.bay_scans (at desc);

alter table public.bay_settings enable row level security;
alter table public.bay_scans    enable row level security;
-- Staff read; nobody writes except through the functions below.
create policy bay_settings_read on public.bay_settings for select to authenticated using (true);
create policy bay_scans_read    on public.bay_scans    for select to authenticated using (true);
revoke all on public.bay_settings, public.bay_scans from anon;
grant select on public.bay_settings, public.bay_scans to authenticated;

-- Metres between two points (haversine).
create function public._bay_distance(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

-- Today in Jamaica.
create function public._bay_today() returns date language sql stable as $$
  select (now() at time zone 'America/Jamaica')::date;
$$;

-- Open loads of a trucker that a bay scan applies to: live, trucker confirmed, not closed, not yet collected by
-- the driver app, dated yesterday or later (an overnight or weekend load still counts).
create function public._bay_loads(p_trucker_key text) returns setof public.loads
language sql stable security definer set search_path = public as $$
  select l.* from loads l
   where l.env = 'live' and l.closed_at is null and l.ship_via is not null
     and l.status in ('confirmed', 'writing', 'done', 'partial')
     and l.load_date >= _bay_today() - 1
     and lm_trucker_key(l.ship_via) = p_trucker_key
     and not exists (select 1 from lm_loads m where m.load_id = l.id and m.status <> 'ready');
$$;

-- The names a trucker picks from: Ship Vias with an open load, one entry per trucker.
create function public.bay_candidates() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s bay_settings;
begin
  select * into s from bay_settings;
  if not s.enabled then return jsonb_build_object('enabled', false, 'truckers', '[]'::jsonb); end if;
  return jsonb_build_object(
    'enabled', true,
    'radius_m', s.radius_m,
    'truckers', coalesce((
      select jsonb_agg(jsonb_build_object('key', k, 'name', nm, 'loads', n) order by nm)
        from (select lm_trucker_key(l.ship_via) k, min(l.ship_via) nm, count(*) n
                from loads l
               where l.env = 'live' and l.closed_at is null and l.ship_via is not null
                 and l.status in ('confirmed', 'writing', 'done', 'partial')
                 and l.load_date >= _bay_today() - 1
               group by 1) t), '[]'::jsonb));
end $$;

create function public.bay_scan(p_kind text, p_trucker_key text, p_device uuid, p_name text,
                                p_lat double precision, p_lng double precision, p_accuracy real) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s bay_settings; dist int; why text; ids bigint[]; flg text; lo loads; nm text;
begin
  if p_kind not in ('arrival', 'departure') then raise exception 'Unknown kind'; end if;
  select * into s from bay_settings;
  if not s.enabled then raise exception 'Bay check-in is not switched on yet' using errcode = 'LM409'; end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then raise exception 'Enter your name first' using errcode = 'LM409'; end if;
  if p_device is null then raise exception 'No device id' using errcode = 'LM409'; end if;

  select min(l.ship_via) into nm from loads l where l.env = 'live' and lm_trucker_key(l.ship_via) = p_trucker_key
     and l.closed_at is null and l.load_date >= _bay_today() - 1;

  -- Strict geofence.
  if s.lat is null then why := 'The bay has not been calibrated yet. Ask the checker or supervisor to mark you.';
  elsif p_lat is null or p_lng is null then why := 'Your phone did not share a location. Allow location, or ask the checker or supervisor to mark you.';
  elsif p_accuracy is null or p_accuracy > s.max_accuracy_m then why := 'Your location is not accurate enough (' || coalesce(round(p_accuracy)::text, '?') || ' m). Move into the open and try again, or ask the checker or supervisor to mark you.';
  else
    dist := round(_bay_distance(p_lat, p_lng, s.lat, s.lng));
    if dist > s.radius_m then why := 'You are ' || dist || ' m from the loading bay. Scan again when you are at the bay.'; end if;
  end if;

  if why is not null then
    insert into bay_scans (kind, trucker_key, ship_via, driver_name, device, lat, lng, accuracy_m, distance_m, accepted, reject_reason)
    values (p_kind, p_trucker_key, nm, p_name, p_device, p_lat, p_lng, p_accuracy, dist, false, why);
    return jsonb_build_object('ok', false, 'reason', why, 'distance_m', dist);
  end if;

  ids := '{}';
  if p_kind = 'arrival' then
    for lo in select * from _bay_loads(p_trucker_key) where bay_arrived_at is null loop
      update loads set bay_arrived_at = now() where id = lo.id returning * into lo;
      perform _dispatch_log(lo, 'bay', null, jsonb_build_object('kind', 'arrival', 'source', 'scan', 'driver', p_name, 'distance_m', dist));
      ids := ids || lo.id;
    end loop;
  else
    -- Departure: also covers loads already collected in the driver app (they are leaving with them).
    for lo in select l.* from loads l
               where l.env = 'live' and l.closed_at is null and l.ship_via is not null
                 and l.load_date >= _bay_today() - 1 and lm_trucker_key(l.ship_via) = p_trucker_key
                 and l.status in ('confirmed', 'writing', 'done', 'partial') and l.bay_left_at is null loop
      if lo.bay_arrived_at is null then flg := 'no_arrival'; end if;
      update loads set bay_left_at = now() where id = lo.id returning * into lo;
      perform _dispatch_log(lo, 'bay', null, jsonb_build_object('kind', 'departure', 'source', 'scan', 'driver', p_name, 'distance_m', dist,
                                                               'no_arrival', flg is not null));
      ids := ids || lo.id;
    end loop;
  end if;

  insert into bay_scans (kind, trucker_key, ship_via, driver_name, device, lat, lng, accuracy_m, distance_m, accepted, flag, load_ids)
  values (p_kind, p_trucker_key, nm, p_name, p_device, p_lat, p_lng, p_accuracy, dist, true, flg, ids);

  return jsonb_build_object('ok', true, 'loads', coalesce(array_length(ids, 1), 0), 'flag', flg, 'distance_m', dist,
                            'note', case when coalesce(array_length(ids, 1), 0) = 0 then 'Logged, but there is no open load to attach it to.' end);
end $$;

-- Staff by hand: mark a load arrived/left (or clear the mark). Fallback for no phone, no signal, weak GPS.
create function public.bay_mark(p_load bigint, p_kind text, p_clear boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n loads;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not exists (select 1 from dispatch_roles where user_id = auth.uid()
                  and role in ('batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'admin')) then
    raise exception 'Your account can''t mark arrivals' using errcode = '42501';
  end if;
  if p_kind not in ('arrival', 'departure') then raise exception 'Unknown kind'; end if;
  select * into l from loads where id = p_load for update;
  if not found then raise exception 'Load not found'; end if;
  if p_kind = 'arrival' then
    update loads set bay_arrived_at = case when p_clear then null else coalesce(bay_arrived_at, now()) end where id = p_load returning * into n;
  else
    update loads set bay_left_at = case when p_clear then null else coalesce(bay_left_at, now()) end where id = p_load returning * into n;
  end if;
  perform _dispatch_log(n, 'bay', null, jsonb_build_object('kind', p_kind, 'source', 'manual', 'cleared', p_clear,
                                                          'no_arrival', p_kind = 'departure' and l.bay_arrived_at is null));
  insert into bay_scans (kind, source, trucker_key, ship_via, accepted, flag, load_ids, actor_name)
  values (p_kind, 'manual', lm_trucker_key(l.ship_via), l.ship_via, not p_clear,
          case when p_kind = 'departure' and l.bay_arrived_at is null and not p_clear then 'no_arrival' end,
          array[p_load], dispatch_actor_name());
end $$;

-- Admin: calibrate (stand in the bay), switch the feature on/off, change the radius, test a position.
create function public.bay_calibrate(p_lat double precision, p_lng double precision, p_accuracy real) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  if p_lat is null or p_lng is null then raise exception 'No position'; end if;
  if p_accuracy is null or p_accuracy > 30 then raise exception 'Position is not accurate enough (%). Wait for a better fix, ideally 30 m or less.', coalesce(round(p_accuracy)::text, '?'); end if;
  update bay_settings set lat = p_lat, lng = p_lng, calibrated_at = now(), calibrated_by = dispatch_actor_name(), calibrated_accuracy_m = p_accuracy where id;
end $$;

create function public.bay_set(p_enabled boolean, p_radius integer) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  if p_enabled and (select lat from bay_settings) is null then raise exception 'Calibrate the bay before switching it on'; end if;
  update bay_settings set enabled = coalesce(p_enabled, enabled), radius_m = coalesce(p_radius, radius_m) where id;
end $$;

create function public.bay_test(p_lat double precision, p_lng double precision) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s bay_settings; d int;
begin
  perform _admin_require();
  select * into s from bay_settings;
  if s.lat is null then return jsonb_build_object('calibrated', false); end if;
  d := round(_bay_distance(p_lat, p_lng, s.lat, s.lng));
  return jsonb_build_object('calibrated', true, 'distance_m', d, 'radius_m', s.radius_m, 'inside', d <= s.radius_m);
end $$;

revoke all on function public._bay_distance(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function public._bay_today() from public, anon, authenticated;
revoke all on function public._bay_loads(text) from public, anon, authenticated;
revoke all on function public.bay_candidates() from public;
revoke all on function public.bay_scan(text, text, uuid, text, double precision, double precision, real) from public;
revoke all on function public.bay_mark(bigint, text, boolean) from public, anon;
revoke all on function public.bay_calibrate(double precision, double precision, real) from public, anon;
revoke all on function public.bay_set(boolean, integer) from public, anon;
revoke all on function public.bay_test(double precision, double precision) from public, anon;
grant execute on function public.bay_candidates() to anon, authenticated;
grant execute on function public.bay_scan(text, text, uuid, text, double precision, double precision, real) to anon, authenticated;
grant execute on function public.bay_mark(bigint, text, boolean) to authenticated;
grant execute on function public.bay_calibrate(double precision, double precision, real) to authenticated;
grant execute on function public.bay_set(boolean, integer) to authenticated;
grant execute on function public.bay_test(double precision, double precision) to authenticated;

-- Admin RPCs: return the arrival/departure, and pickup_late stops once the truck has arrived.
do $$
declare d text; old text; new text;
begin
  d := pg_get_functiondef('public.admin_overview(text, date)'::regprocedure);

  old := '''pickup_at'', x.pickup_at,';
  new := old || ' ''bay_arrived_at'', x.bay_arrived_at, ''bay_left_at'', x.bay_left_at,';
  if position(old in d) = 0 then raise exception 'admin_overview: pickup_at clause not found'; end if;
  d := replace(d, old, new);

  -- pickup_late: not once arrived; finished loads count too while the bay feature is on (a truck that never came).
  old := 'where lx.pickup_at < now() and lx.closed_at is null and lx.stage in (''ready'', ''waiting'', ''picking'', ''checking'', ''confirming'')';
  new := 'where lx.pickup_at < now() and lx.closed_at is null and lx.bay_arrived_at is null'
      || ' and (lx.stage in (''ready'', ''waiting'', ''picking'', ''checking'', ''confirming'')'
      || ' or (lx.stage = ''done'' and exists (select 1 from bay_settings bs where bs.enabled)))';
  if position(old in d) = 0 then raise exception 'admin_overview: pickup_late clause not found'; end if;
  d := replace(d, old, new);
  execute d;

  d := pg_get_functiondef('public.admin_spot_get(bigint)'::regprocedure);
  old := '''pickup_at'', l.pickup_at,';
  new := old || ' ''bay_arrived_at'', l.bay_arrived_at, ''bay_left_at'', l.bay_left_at,';
  if position(old in d) = 0 then raise exception 'admin_spot_get: clause not found'; end if;
  execute replace(d, old, new);

  d := pg_get_functiondef('public.admin_load_find(text)'::regprocedure);
  old := 'l.ship_via, l.pickup_at, l.closed_at,';
  new := 'l.ship_via, l.pickup_at, l.bay_arrived_at, l.bay_left_at, l.closed_at,';
  if position(old in d) = 0 then raise exception 'admin_load_find: clause not found'; end if;
  execute replace(d, old, new);
end $$;
