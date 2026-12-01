-- Admin Overview + spot checks.
--
--   admin_overview(env, date)   one call for the whole board: every load with its stage, fill, pick/check
--                               progress, plus exceptions and per-person numbers. Admin only.
--   spot_checks / lines         an admin counts a load physically in the outbound bay (or reviews it at a desk).
--                               Expected = what the checker confirmed, else what was picked, else what was required.
--   admin_spot_*                start / get / count / add line / beat / finish / cancel / random / list. Admin only.
--   dispatch_audit_active()     load ids with a spot check in progress right now. Any dispatch role, NO names:
--                               batchers see "someone is checking this load", never who (Joel, 2026-12-01).
--
-- A spot check never blocks or changes a load; it only records findings (audit_log + the Overview).

-- ------------------------------------------------------------------
-- 1. Tables (reached only through the functions below)
-- ------------------------------------------------------------------
create table public.spot_checks (
  id           bigint generated always as identity primary key,
  env          text   not null check (env in ('live', 'test')),
  load_id      bigint not null references public.loads(id) on delete cascade,
  load_nbr     text   not null,
  kind         text   not null default 'bay' check (kind in ('bay', 'desk')),   -- bay = counted in the bay, desk = records only
  status       text   not null default 'open' check (status in ('open', 'done', 'cancelled')),
  outcome      text   check (outcome in ('pass', 'fail')),
  started_by   uuid   default auth.uid(),
  started_name text,
  started_at   timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at  timestamptz,
  note         text
);
create index spot_checks_load_idx on public.spot_checks (load_id, started_at desc);
create index spot_checks_open_idx on public.spot_checks (status) where status = 'open';

create table public.spot_check_lines (
  spot_check_id bigint not null references public.spot_checks(id) on delete cascade,
  inventory_id  text   not null,
  description   text,
  required      numeric not null default 0,   -- on the shipments
  picked        numeric,                       -- what the picker recorded
  checked       numeric,                       -- what the checker confirmed
  expected      numeric not null default 0,   -- checked, else picked, else required
  counted       numeric check (counted >= 0),  -- what the admin found; null = not counted yet
  extra         boolean not null default false, -- on the truck but not on the list
  note          text,
  primary key (spot_check_id, inventory_id)
);

alter table public.spot_checks enable row level security;
alter table public.spot_check_lines enable row level security;   -- no policies: functions only
revoke all on public.spot_checks, public.spot_check_lines from anon, authenticated;

-- ------------------------------------------------------------------
-- 2. Spot check functions
-- ------------------------------------------------------------------
create function public.admin_spot_start(p_load_id bigint, p_kind text default 'bay') returns bigint
language plpgsql security definer set search_path = public as $$
declare l loads; sc spot_checks; nid bigint;
begin
  perform _admin_require();
  select * into l from loads where id = p_load_id;
  if not found then raise exception 'Load not found'; end if;
  if p_kind not in ('bay', 'desk') then raise exception 'Unknown kind'; end if;

  -- Resume your own open check on this load instead of stacking a second one.
  select * into sc from spot_checks where load_id = l.id and status = 'open' and started_by = auth.uid() order by id desc limit 1;
  if found then
    update spot_checks set heartbeat_at = now() where id = sc.id;
    return sc.id;
  end if;

  insert into spot_checks (env, load_id, load_nbr, kind, started_name)
  values (l.env, l.id, l.load_nbr, p_kind, dispatch_actor_name()) returning id into nid;

  insert into spot_check_lines (spot_check_id, inventory_id, description, required, picked, checked, expected)
  select nid, r.inventory_id, r.description, r.req, p.picked_qty, c.checked,
         coalesce(c.checked, p.picked_qty, r.req)
    from (select sl.inventory_id, max(sl.description) description, sum(sl.shipped_qty) req
            from load_shipments ls
            join shipment_lines sl on sl.env = l.env and sl.shipment_nbr = ls.shipment_nbr
           where ls.load_id = l.id and sl.shipped_qty > 0
             and not exists (select 1 from load_gone_shipments g where g.load_id = l.id and g.shipment_nbr = ls.shipment_nbr)
           group by sl.inventory_id) r
    left join pick_lines p on p.load_id = l.id and p.inventory_id = r.inventory_id
    left join (select inventory_id, sum(final_qty) checked from check_lines where load_id = l.id group by inventory_id) c
           on c.inventory_id = r.inventory_id;

  perform _audit('spot_check.start', 'load', l.id::text, p_kind || ' spot check started', null, null, l.env, l.id, l.load_nbr);
  return nid;
end $$;

create function public.admin_spot_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sc spot_checks;
begin
  perform _admin_require();
  select * into sc from spot_checks where id = p_id;
  if not found then raise exception 'Spot check not found'; end if;
  return jsonb_build_object(
    'check', to_jsonb(sc),
    'load', (select jsonb_build_object('id', l.id, 'load_nbr', l.load_nbr, 'status', l.status, 'check_status', l.check_status,
                                       'truck_type', l.truck_type, 'ship_via', l.ship_via, 'contractor', l.contractor,
                                       'checker_done_name', l.checker_done_name, 'checker_done_at', l.checker_done_at)
               from loads l where l.id = sc.load_id),
    'pickers', coalesce((select jsonb_agg(distinct p.picker_name) from pick_lines p where p.load_id = sc.load_id and p.picker_name is not null), '[]'::jsonb),
    'lines', coalesce((select jsonb_agg(to_jsonb(x) order by coalesce(pick_area_of(x.inventory_id), 0), x.description)
                         from spot_check_lines x where x.spot_check_id = sc.id), '[]'::jsonb));
end $$;

create function public.admin_spot_count(p_id bigint, p_inventory_id text, p_counted numeric, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  update spot_checks set heartbeat_at = now() where id = p_id and status = 'open';
  if not found then raise exception 'This spot check is no longer open'; end if;
  update spot_check_lines set counted = p_counted, note = nullif(btrim(coalesce(p_note, '')), '')
   where spot_check_id = p_id and inventory_id = p_inventory_id;
  if not found then raise exception 'Item is not on this spot check'; end if;
end $$;

-- Something found on the truck that is not on the list.
create function public.admin_spot_add_line(p_id bigint, p_inventory_id text, p_description text, p_counted numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  update spot_checks set heartbeat_at = now() where id = p_id and status = 'open';
  if not found then raise exception 'This spot check is no longer open'; end if;
  insert into spot_check_lines (spot_check_id, inventory_id, description, expected, counted, extra)
  values (p_id, upper(btrim(p_inventory_id)), nullif(btrim(coalesce(p_description, '')), ''), 0, p_counted, true)
  on conflict (spot_check_id, inventory_id) do update set counted = excluded.counted;
end $$;

create function public.admin_spot_beat(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  update spot_checks set heartbeat_at = now() where id = p_id and status = 'open';
end $$;

-- outcome: 'pass' / 'fail', or null to work it out (every line counted and matching = pass).
create function public.admin_spot_finish(p_id bigint, p_outcome text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sc spot_checks; uncounted int; bad int; res text;
begin
  perform _admin_require();
  select * into sc from spot_checks where id = p_id for update;
  if not found then raise exception 'Spot check not found'; end if;
  if sc.status <> 'open' then raise exception 'Already finished'; end if;
  select count(*) filter (where counted is null and not extra),
         count(*) filter (where counted is not null and counted is distinct from expected)
    into uncounted, bad from spot_check_lines where spot_check_id = p_id;
  if sc.kind = 'bay' and uncounted > 0 and p_outcome is null then
    raise exception '% item(s) not counted yet', uncounted;
  end if;
  res := coalesce(p_outcome, case when bad = 0 then 'pass' else 'fail' end);
  if res not in ('pass', 'fail') then raise exception 'Outcome must be pass or fail'; end if;
  update spot_checks set status = 'done', outcome = res, finished_at = now(), note = nullif(btrim(coalesce(p_note, '')), '') where id = p_id;
  perform _audit('spot_check.' || res, 'load', sc.load_id::text,
                 coalesce(nullif(btrim(coalesce(p_note, '')), ''), bad || ' item(s) differ, ' || uncounted || ' not counted'),
                 null, jsonb_build_object('spot_check', p_id, 'differ', bad, 'uncounted', uncounted), sc.env, sc.load_id, sc.load_nbr);
  return jsonb_build_object('outcome', res, 'differ', bad, 'uncounted', uncounted);
end $$;

create function public.admin_spot_cancel(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  update spot_checks set status = 'cancelled', finished_at = now() where id = p_id and status = 'open';
end $$;

-- A load worth looking at: today's, picked or being checked (not yet confirmed), not spot-checked in the last 6 hours.
create function public.admin_spot_random(p_env text default 'live') returns bigint
language plpgsql stable security definer set search_path = public as $$
declare id bigint;
begin
  perform _admin_require();
  select l.id into id from loads l
   where l.env = p_env and l.status <> 'draft'
     and l.created_at > now() - interval '2 days'
     and exists (select 1 from pick_lines p where p.load_id = l.id)
     and not exists (select 1 from spot_checks s where s.load_id = l.id and s.status in ('open', 'done') and s.started_at > now() - interval '6 hours')
   order by random() limit 1;
  return id;   -- null = nothing eligible
end $$;

create function public.admin_spot_list(p_env text default 'live', p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _admin_require();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', s.id, 'load_id', s.load_id, 'load_nbr', s.load_nbr, 'kind', s.kind, 'status', s.status, 'outcome', s.outcome,
             'by', s.started_name, 'started_at', s.started_at, 'finished_at', s.finished_at, 'heartbeat_at', s.heartbeat_at, 'note', s.note,
             'differ', (select count(*) from spot_check_lines x where x.spot_check_id = s.id and x.counted is distinct from x.expected and (x.counted is not null or x.extra)),
             'uncounted', (select count(*) from spot_check_lines x where x.spot_check_id = s.id and x.counted is null and not x.extra),
             'lines', (select count(*) from spot_check_lines x where x.spot_check_id = s.id),
             'pickers', coalesce((select jsonb_agg(distinct p.picker_name) from pick_lines p where p.load_id = s.load_id and p.picker_name is not null), '[]'::jsonb),
             'checker', (select l.checker_done_name from loads l where l.id = s.load_id))
           order by s.started_at desc)
      from spot_checks s
     where s.env = p_env and s.status <> 'cancelled' and s.started_at > now() - make_interval(days => greatest(1, least(p_days, 90)))), '[]'::jsonb);
end $$;

-- For the batcher screen. Ids only; never who is checking.
create function public.dispatch_audit_active() returns bigint[]
language plpgsql stable security definer set search_path = public as $$
begin
  if not dispatch_has_role() then raise exception 'Your account has no dispatch role' using errcode = '42501'; end if;
  return coalesce((select array_agg(distinct load_id) from spot_checks
                    where status = 'open' and heartbeat_at > now() - interval '2 minutes'), '{}');
end $$;

-- ------------------------------------------------------------------
-- 3. The Overview
-- ------------------------------------------------------------------
-- Loads created on p_date (Jamaica time), plus unfinished loads from the last 7 days when p_date is today.
-- stage: batching -> ready (with the clerk) -> waiting (trucker confirmed, nothing picked) -> picking -> checking
--        -> confirming (checker done, being confirmed in Acumatica) -> done.
create function public.admin_overview(p_env text default 'live', p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := (now() at time zone 'America/Jamaica')::date;
  d date := coalesce(p_date, (now() at time zone 'America/Jamaica')::date);
  day_start timestamptz;
  out jsonb;
begin
  perform _admin_require();
  day_start := (d::text || ' 00:00:00 America/Jamaica')::timestamptz;

  with lo as (
    select l.* from loads l
     where l.env = p_env
       and ((l.created_at at time zone 'America/Jamaica')::date = d
            or (d = today and l.status <> 'draft' and l.check_status is distinct from 'confirmed'
                and l.created_at > now() - interval '7 days'))
  ),
  sh as (
    select ls.load_id, count(*) ships, count(distinct coalesce(s.customer_id, ls.shipment_nbr)) drops,
           coalesce(sum(s.shipped_volume), 0) vol
      from load_shipments ls join lo on lo.id = ls.load_id
      left join _dispatch_shipments(p_env) s on s.shipment_nbr = ls.shipment_nbr
     group by ls.load_id
  ),
  pr as (
    select ls.load_id, sl.inventory_id, sum(sl.shipped_qty) req
      from load_shipments ls join lo on lo.id = ls.load_id
      join shipment_lines sl on sl.env = lo.env and sl.shipment_nbr = ls.shipment_nbr
     where sl.shipped_qty > 0
       and not exists (select 1 from load_gone_shipments g where g.load_id = ls.load_id and g.shipment_nbr = ls.shipment_nbr)
     group by ls.load_id, sl.inventory_id
  ),
  ps as (
    select pr.load_id, count(*) items, count(p.inventory_id) picked_items,
           count(*) filter (where p.picked_qty < pr.req) short_items,
           min(p.picked_at) first_at, max(p.picked_at) last_at,
           count(distinct coalesce(pick_area_of(pr.inventory_id), 0)) areas
      from pr left join pick_lines p on p.load_id = pr.load_id and p.inventory_id = pr.inventory_id
     group by pr.load_id
  ),
  pk as (
    select p.load_id, jsonb_agg(distinct p.picker_name) filter (where p.picker_name is not null) names
      from pick_lines p join lo on lo.id = p.load_id group by p.load_id
  ),
  ad as (select a.load_id, count(*) done from pick_area_status a join lo on lo.id = a.load_id group by a.load_id),
  ck as (
    select c.load_id, count(*) lines,
           count(*) filter (where c.final_qty < c.shipped_qty) lowered,
           count(*) filter (where c.final_qty = 0 and c.shipped_qty > 0) zeroed
      from check_lines c join lo on lo.id = c.load_id group by c.load_id
  ),
  sp as (
    select distinct on (s.load_id) s.load_id, s.id, s.status, s.outcome, s.started_at, s.heartbeat_at
      from spot_checks s join lo on lo.id = s.load_id where s.status <> 'cancelled'
     order by s.load_id, s.started_at desc
  ),
  lr as (
    select lo.*, tt.capacity_volume cap, coalesce(sh.ships, 0) ships, coalesce(sh.drops, 0) drops, coalesce(sh.vol, 0) vol,
           coalesce(ps.items, 0) items, coalesce(ps.picked_items, 0) picked_items, coalesce(ps.short_items, 0) short_items,
           ps.first_at, ps.last_at, coalesce(ps.areas, 0) areas, coalesce(ad.done, 0) areas_done,
           coalesce(pk.names, '[]'::jsonb) pickers, coalesce(ck.lines, 0) ck_lines, coalesce(ck.lowered, 0) lowered, coalesce(ck.zeroed, 0) zeroed,
           (select coalesce(pf.full_name, u.email) from auth.users u left join profiles pf on pf.id = u.id where u.id = lo.created_by) batcher,
           sp.id sp_id, sp.status sp_status, sp.outcome sp_outcome, sp.heartbeat_at sp_beat,
           case
             when lo.check_status = 'confirmed' then 'done'
             when lo.status = 'draft' then 'batching'
             when lo.status = 'ready' then 'ready'
             when lo.checker_done_at is not null or lo.check_status in ('confirming', 'partial') then 'confirming'
             when coalesce(ps.items, 0) > 0 and coalesce(ps.picked_items, 0) >= ps.items then 'checking'
             when coalesce(ps.picked_items, 0) > 0 then 'picking'
             else 'waiting'
           end stage
      from lo
      left join truck_types tt on tt.name = lo.truck_type
      left join sh on sh.load_id = lo.id left join ps on ps.load_id = lo.id left join pk on pk.load_id = lo.id
      left join ad on ad.load_id = lo.id left join ck on ck.load_id = lo.id left join sp on sp.load_id = lo.id
  ),
  lx as (
    select lr.*,
           case lr.stage
             when 'batching' then lr.created_at when 'ready' then coalesce(lr.sent_at, lr.created_at)
             when 'waiting' then coalesce(lr.confirmed_at, lr.sent_at, lr.created_at)
             when 'picking' then coalesce(lr.first_at, lr.created_at) when 'checking' then coalesce(lr.last_at, lr.created_at)
             when 'confirming' then coalesce(lr.checker_done_at, lr.last_at) else coalesce(lr.checked_at, lr.checker_done_at) end stage_since
      from lr
  ),
  ex as (
    select 'critical' sev, 'qty_zero' kind, lx.id load_id, lx.load_nbr, lx.zeroed || ' picked line(s) counted 0 by the checker' detail, lx.checker_done_at "at" from lx where lx.zeroed > 0
    union all
    select 'warn', 'qty_lowered', lx.id, lx.load_nbr, lx.lowered || ' line(s) lowered by the checker', lx.checker_done_at from lx where lx.lowered > 0
    union all
    select 'warn', 'short_pick', lx.id, lx.load_nbr, lx.short_items || ' item(s) picked short of what is on the shipments', lx.last_at from lx where lx.short_items > 0
    union all
    select 'critical', 'overfull', lx.id, lx.load_nbr, 'Volume ' || round(lx.vol) || ' will not fit a ' || lx.truck_type || ' (' || round(lx.cap) || ')', lx.created_at
      from lx where lx.cap is not null and lx.vol > lx.cap
    union all
    select 'info', 'underfull', lx.id, lx.load_nbr, 'Only ' || round(lx.vol / lx.cap * 100) || '% of a ' || lx.truck_type || ' (' || round(lx.vol) || ' of ' || round(lx.cap) || ')', lx.created_at
      from lx where lx.cap > 0 and lx.stage <> 'batching' and lx.vol < lx.cap * 0.5
    union all
    select 'critical', 'write_partial', lx.id, lx.load_nbr, 'Some shipments were refused or failed in Acumatica', lx.applied_at from lx where lx.status = 'partial'
    union all
    select 'warn', 'stuck', lx.id, lx.load_nbr,
           'In ' || lx.stage || ' for ' || (extract(epoch from now() - lx.stage_since) / 60)::int || ' min', lx.stage_since
      from lx
     where lx.stage_since is not null
       and extract(epoch from now() - lx.stage_since) / 60 > case lx.stage when 'batching' then 240 when 'ready' then 60 when 'waiting' then 180
                                                                 when 'picking' then 180 when 'checking' then 90 when 'confirming' then 30 else 1e9 end
    union all
    select case when sc.outcome = 'fail' then 'critical' else 'info' end, 'spot_' || sc.outcome, sc.load_id, sc.load_nbr,
           'Spot check ' || sc.outcome || ' by ' || coalesce(sc.started_name, '?') || coalesce(': ' || sc.note, ''), sc.finished_at
      from spot_checks sc where sc.env = p_env and sc.status = 'done' and sc.finished_at >= day_start
    union all
    select 'warn', replace(a.action, 'load.', ''), a.load_id, a.load_nbr,
           coalesce(a.actor_name, 'system') || ': ' || coalesce(a.note, a.action), a.at
      from audit_log a
     where a.env = p_env and a.at >= day_start and a.action in ('load.release', 'load.ship_via', 'load.reopened', 'load.close_unshipped')
  )
  select jsonb_build_object(
    'date', d, 'today', today, 'generated_at', now(),
    'loads', coalesce((select jsonb_agg(jsonb_build_object(
               'id', x.id, 'load_nbr', x.load_nbr, 'status', x.status, 'check_status', x.check_status, 'stage', x.stage,
               'stage_since', x.stage_since, 'wave', x.wave, 'source', x.source, 'truck_type', x.truck_type,
               'ship_via', x.ship_via, 'contractor', x.contractor, 'batcher', x.batcher, 'created_at', x.created_at,
               'ships', x.ships, 'drops', x.drops, 'vol', x.vol, 'cap', x.cap,
               'items', x.items, 'picked_items', x.picked_items, 'short_items', x.short_items, 'areas', x.areas, 'areas_done', x.areas_done,
               'first_pick_at', x.first_at, 'last_pick_at', x.last_at, 'pickers', x.pickers,
               'checker', x.checker_done_name, 'checker_done_at', x.checker_done_at, 'lowered', x.lowered, 'zeroed', x.zeroed,
               'spot', case when x.sp_id is null then null
                            else jsonb_build_object('id', x.sp_id, 'status', x.sp_status, 'outcome', x.sp_outcome,
                                                    'live', x.sp_status = 'open' and x.sp_beat > now() - interval '2 minutes') end)
               order by x.created_at desc) from lx x), '[]'::jsonb),
    'exceptions', coalesce((select jsonb_agg(to_jsonb(e) order by case e.sev when 'critical' then 0 when 'warn' then 1 else 2 end, e."at" desc nulls last) from ex e), '[]'::jsonb),
    'pickers', coalesce((
        select jsonb_agg(jsonb_build_object('name', t.name, 'lines', t.lines, 'loads', t.loads, 'first', t.first, 'last', t.last) order by t.lines desc)
          from (select p.picker_name name, count(*) lines, count(distinct p.load_id) loads, min(p.picked_at) first, max(p.picked_at) last
                  from pick_lines p join lo on lo.id = p.load_id where p.picker_name is not null group by p.picker_name) t), '[]'::jsonb),
    'checkers', coalesce((
        select jsonb_agg(jsonb_build_object('name', t.name, 'loads', t.loads, 'lines', t.lines, 'lowered', t.lowered, 'zeroed', t.zeroed) order by t.loads desc)
          from (select lx.checker_done_name name, count(*) loads, sum(lx.ck_lines) lines, sum(lx.lowered) lowered, sum(lx.zeroed) zeroed
                  from lx where lx.checker_done_name is not null group by lx.checker_done_name) t), '[]'::jsonb),
    'batchers', coalesce((
        select jsonb_agg(jsonb_build_object('name', t.name, 'loads', t.loads, 'avg_fill', t.avg_fill, 'overfull', t.overfull, 'underfull', t.underfull) order by t.loads desc)
          from (select lx.batcher name, count(*) loads,
                       round(avg(lx.vol / nullif(lx.cap, 0) * 100) filter (where lx.cap > 0)) avg_fill,
                       count(*) filter (where lx.cap > 0 and lx.vol > lx.cap) overfull,
                       count(*) filter (where lx.cap > 0 and lx.vol < lx.cap * 0.5) underfull
                  from lx where lx.batcher is not null group by lx.batcher) t), '[]'::jsonb),
    -- Spot-check results against the people who picked / checked, last 30 days (not tied to the chosen date).
    'spot_people', coalesce((
        select jsonb_agg(jsonb_build_object('name', t.name, 'role', t.role, 'checks', t.checks, 'fails', t.fails) order by t.fails desc, t.checks desc)
          from (select w.name, w.role, count(*) checks, count(*) filter (where s.outcome = 'fail') fails
                  from spot_checks s
                  join (select p.load_id, p.picker_name name, 'picker' role from pick_lines p where p.picker_name is not null group by p.load_id, p.picker_name
                        union all
                        select l2.id, l2.checker_done_name, 'checker' from loads l2 where l2.checker_done_name is not null) w on w.load_id = s.load_id
                 where s.env = p_env and s.status = 'done' and s.started_at > now() - interval '30 days'
                 group by w.name, w.role) t), '[]'::jsonb),
    'spot_open', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'load_id', s.load_id, 'load_nbr', s.load_nbr, 'by', s.started_name))
                             from spot_checks s where s.env = p_env and s.status = 'open' and s.heartbeat_at > now() - interval '2 minutes'), '[]'::jsonb)
  ) into out;
  return out;
end $$;

-- ------------------------------------------------------------------
-- 4. Grants
-- ------------------------------------------------------------------
revoke all on function public.admin_spot_start(bigint, text), public.admin_spot_get(bigint), public.admin_spot_count(bigint, text, numeric, text),
  public.admin_spot_add_line(bigint, text, text, numeric), public.admin_spot_beat(bigint), public.admin_spot_finish(bigint, text, text),
  public.admin_spot_cancel(bigint), public.admin_spot_random(text), public.admin_spot_list(text, int),
  public.dispatch_audit_active(), public.admin_overview(text, date) from public, anon;
grant execute on function public.admin_spot_start(bigint, text), public.admin_spot_get(bigint), public.admin_spot_count(bigint, text, numeric, text),
  public.admin_spot_add_line(bigint, text, text, numeric), public.admin_spot_beat(bigint), public.admin_spot_finish(bigint, text, text),
  public.admin_spot_cancel(bigint), public.admin_spot_random(text), public.admin_spot_list(text, int),
  public.dispatch_audit_active(), public.admin_overview(text, date) to authenticated;
