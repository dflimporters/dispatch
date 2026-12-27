-- Stock count: large variance check, alert timings, rename, and delete for rehearsal counts.
alter table public.sc_events
  add column var_value_limit numeric not null default 50000 check (var_value_limit >= 0),   -- J$, 0 = off
  add column idle_minutes int not null default 30 check (idle_minutes between 1 and 600),
  add column silent_minutes int not null default 15 check (silent_minutes between 1 and 600);

-- Large variances the desk has looked at. The flag returns if the figure changes.
create table public.sc_var_ok (
  site_id bigint not null references sc_sites on delete cascade,
  inventory_id text not null,
  final numeric not null,
  by_name text,
  at timestamptz not null default now(),
  primary key (site_id, inventory_id)
);
alter table public.sc_var_ok enable row level security;
revoke all on public.sc_var_ok from anon, authenticated;

create function public.sc_var_accept(p_site bigint, p_item text, p_final numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  insert into sc_var_ok (site_id, inventory_id, final, by_name) values (p_site, p_item, p_final, dispatch_actor_name())
    on conflict (site_id, inventory_id) do update set final = excluded.final, by_name = excluded.by_name, at = now();
  perform _sc_log('variance', p_item, 'Large variance accepted at ' || p_final);
end $$;

create function public.sc_var_accepted(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(jsonb_build_array(v.site_id, v.inventory_id, v.final)), '[]'::jsonb)
            from sc_var_ok v join sc_sites s on s.id = v.site_id where s.event_id = p_event);
end $$;

create function public.sc_event_options(p_event bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_admin();
  update sc_events set
    var_value_limit = coalesce((p->>'var_value_limit')::numeric, var_value_limit),
    idle_minutes = coalesce((p->>'idle_minutes')::int, idle_minutes),
    silent_minutes = coalesce((p->>'silent_minutes')::int, silent_minutes)
   where id = p_event;
  perform _sc_log('settings', p_event::text, p::text);
end $$;

create function public.sc_event_delete(p_event bigint) returns void
language plpgsql security definer set search_path = public as $$
declare e sc_events;
begin
  perform _sc_need_admin();
  select * into e from sc_events where id = p_event for update;
  if not found then raise exception 'No such count'; end if;
  if e.kind <> 'rehearsal' then raise exception 'A live count cannot be deleted'; end if;
  delete from sc_rejects where device_id in (select id from sc_devices where event_id = p_event);
  delete from sc_events where id = p_event;
  perform _sc_log('event', p_event::text, 'Rehearsal count "' || e.name || '" deleted');
end $$;

revoke all on function public.sc_var_accept(bigint, text, numeric), public.sc_var_accepted(bigint), public.sc_event_options(bigint, jsonb), public.sc_event_delete(bigint) from public, anon, authenticated;
grant execute on function public.sc_var_accept(bigint, text, numeric), public.sc_var_accepted(bigint), public.sc_event_options(bigint, jsonb), public.sc_event_delete(bigint) to authenticated;
