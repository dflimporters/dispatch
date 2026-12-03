-- Pickup time per load (Joel, 2026-12-02).
--
-- The coordinator asks the trucker what time they are coming for the load and enters it on the load's
-- Trucker tab (batcher.html). One real timestamp per load (date + time, so a Friday load collected Sunday
-- is just a later date). The picker and checker sort by it and warn as it gets close; the admin pages,
-- load sheets and Invoicing show it. It only sorts and warns: it never blocks anything.
--
--   loads.pickup_at / pickup_set_by / pickup_set_name / pickup_set_at
--   dispatch_set_pickup(load, timestamp)   batcher, clerk, supervisor, manager or admin; null clears it.
--       Allowed on any load until it is closed. Every change is a load_events row (kind 'pickup', detail
--       from/to), which is the history; nothing else to store.
--   admin_overview / admin_spot_get / admin_load_find now return pickup_at (admin_load_detail already
--       returns the whole load row), and the Overview gets two exceptions:
--         pickup_late  pickup time has passed and the load is still waiting/picking/checking (not drafts, not
--                      finished loads: until the bay-arrival scan exists nothing says the truck has come)
--         pickup_soon  pickup within 2 hours and the load is not yet checked
--
-- Rollback: drop function public.dispatch_set_pickup(bigint, timestamptz);
--           alter table public.loads drop column pickup_at, drop column pickup_set_by, drop column pickup_set_name, drop column pickup_set_at;
--           and re-apply the previous admin_overview / admin_spot_get / admin_load_find definitions.

alter table public.loads
  add column pickup_at       timestamptz,
  add column pickup_set_by   uuid,
  add column pickup_set_name text,
  add column pickup_set_at   timestamptz;

create function public.dispatch_set_pickup(p_id bigint, p_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n loads;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not exists (select 1 from dispatch_roles where user_id = auth.uid()
                  and role in ('batcher', 'clerk', 'supervisor', 'manager', 'admin')) then
    raise exception 'Your account can''t set pickup times' using errcode = '42501';
  end if;
  select * into l from loads where id = p_id for update;
  if not found then raise exception 'Load not found (it may have been deleted)'; end if;
  if l.closed_at is not null then raise exception '% is closed, so its pickup time can''t be changed', l.load_nbr; end if;
  if l.pickup_at is not distinct from p_at then return; end if;

  update loads set pickup_at = p_at,
         pickup_set_by = case when p_at is null then null else auth.uid() end,
         pickup_set_name = case when p_at is null then null else dispatch_actor_name() end,
         pickup_set_at = case when p_at is null then null else now() end
   where id = p_id returning * into n;

  perform _dispatch_log(n, 'pickup', null,
    jsonb_build_object('from', l.pickup_at, 'to', n.pickup_at));
end $$;

revoke all on function public.dispatch_set_pickup(bigint, timestamptz) from public, anon;
grant execute on function public.dispatch_set_pickup(bigint, timestamptz) to authenticated;

-- Admin RPCs: add the field (and the two Overview exceptions) by patching the live definitions.
do $$
declare
  d text; old text; new text;
begin
  -- Overview: pickup_at on each load row.
  d := pg_get_functiondef('public.admin_overview(text, date)'::regprocedure);
  old := '''contractor'', x.contractor,';
  new := old || ' ''pickup_at'', x.pickup_at,';
  if position(old in d) = 0 then raise exception 'admin_overview: loads clause not found'; end if;
  d := replace(d, old, new);

  -- Overview: pickup_late / pickup_soon exceptions, added just before the spot-check one.
  old := E'    union all\n    select case when sc.outcome = ''fail''';
  new := E'    union all\n'
    || E'    select ''warn'', ''pickup_late'', lx.id, lx.load_nbr,\n'
    || E'           ''Pickup was due '' || to_char(lx.pickup_at at time zone ''America/Jamaica'', ''Dy FMHH12:MI AM'') || '', '' || (extract(epoch from now() - lx.pickup_at) / 60)::int || '' min ago and the load is still in '' || lx.stage, lx.pickup_at\n'
    || E'      from lx\n'
    || E'     where lx.pickup_at < now() and lx.closed_at is null and lx.stage in (''ready'', ''waiting'', ''picking'', ''checking'', ''confirming'')\n'
    || E'    union all\n'
    || E'    select ''warn'', ''pickup_soon'', lx.id, lx.load_nbr,\n'
    || E'           ''Pickup due '' || to_char(lx.pickup_at at time zone ''America/Jamaica'', ''Dy FMHH12:MI AM'') || '' (in '' || (extract(epoch from lx.pickup_at - now()) / 60)::int || '' min) and the load is still in '' || lx.stage, lx.pickup_at\n'
    || E'      from lx\n'
    || E'     where lx.pickup_at >= now() and lx.pickup_at < now() + interval ''2 hours'' and lx.closed_at is null and lx.stage in (''ready'', ''waiting'', ''picking'', ''checking'')\n'
    || old;
  if position(old in d) = 0 then raise exception 'admin_overview: exceptions clause not found'; end if;
  execute replace(d, old, new);

  -- Spot check: load header.
  d := pg_get_functiondef('public.admin_spot_get(bigint)'::regprocedure);
  old := '''contractor'', l.contractor,';
  new := old || ' ''pickup_at'', l.pickup_at,';
  if position(old in d) = 0 then raise exception 'admin_spot_get: clause not found'; end if;
  execute replace(d, old, new);

  -- Load query: search results.
  d := pg_get_functiondef('public.admin_load_find(text)'::regprocedure);
  old := 'l.ship_via, l.closed_at,';
  new := 'l.ship_via, l.pickup_at, l.closed_at,';
  if position(old in d) = 0 then raise exception 'admin_load_find: clause not found'; end if;
  execute replace(d, old, new);
end $$;
