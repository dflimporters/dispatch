-- Desk notices that have no other way to clear (idle bay, silent tablet, same person twice, large variance).
-- The key carries the state it was raised for, so a notice comes back if that changes.
create table public.sc_dismissed (
  event_id bigint not null references public.sc_events(id) on delete cascade,
  key      text not null,
  by_name  text,
  at       timestamptz not null default now(),
  primary key (event_id, key)
);
alter table public.sc_dismissed enable row level security;
revoke all on public.sc_dismissed from anon, authenticated;

create function public.sc_dismiss(p_event bigint, p_keys text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  insert into sc_dismissed (event_id, key, by_name)
  select p_event, left(k, 300), dispatch_actor_name() from unnest(p_keys) k on conflict do nothing;
  perform _sc_log('dismiss', p_event::text, array_length(p_keys, 1) || ' desk notice(s) marked done');
end $$;

create function public.sc_dismissed_keys(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(key), '[]'::jsonb) from sc_dismissed where event_id = p_event);
end $$;

revoke all on function public.sc_dismiss(bigint, text[]), public.sc_dismissed_keys(bigint) from public, anon, authenticated;
grant execute on function public.sc_dismiss(bigint, text[]), public.sc_dismissed_keys(bigint) to authenticated;
