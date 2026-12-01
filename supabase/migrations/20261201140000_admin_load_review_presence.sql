-- An admin with a load open in the admin page counts as "reviewing" it (Joel, 2026-12-01).
-- The page calls admin_review_beat every 30 s while the load is open and admin_review_end when it
-- leaves. dispatch_audit_active() (Coordinator and Checker screens) now returns loads with an open spot
-- check OR a recent review beat. Still ids only: staff never see who.
create table public.load_reviews (
  load_id bigint not null references public.loads(id) on delete cascade,
  user_id uuid   not null default auth.uid(),
  beat_at timestamptz not null default now(),
  primary key (load_id, user_id)
);
alter table public.load_reviews enable row level security;   -- no policies: functions only
revoke all on public.load_reviews from anon, authenticated;

create function public.admin_review_beat(p_load_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  delete from load_reviews where beat_at < now() - interval '1 day';
  insert into load_reviews (load_id, user_id) values (p_load_id, auth.uid())
  on conflict (load_id, user_id) do update set beat_at = now();
end $$;

create function public.admin_review_end(p_load_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  delete from load_reviews where load_id = p_load_id and user_id = auth.uid();
end $$;

create or replace function public.dispatch_audit_active() returns bigint[]
language plpgsql stable security definer set search_path = public as $$
begin
  if not dispatch_has_role() then raise exception 'Your account has no dispatch role' using errcode = '42501'; end if;
  return coalesce((select array_agg(distinct x.load_id) from (
                     select load_id from spot_checks where status = 'open' and heartbeat_at > now() - interval '2 minutes'
                     union all
                     select load_id from load_reviews where beat_at > now() - interval '2 minutes') x), '{}');
end $$;

revoke all on function public.admin_review_beat(bigint), public.admin_review_end(bigint) from public, anon;
grant execute on function public.admin_review_beat(bigint), public.admin_review_end(bigint) to authenticated;
