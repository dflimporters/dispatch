-- Build page: assign people to items and steps (Joel, 2026-12-03). Dry-run in a rolled-back transaction, then
-- applied to live Supabase on 2026-12-03 (recorded there as migration 'build_assignments').
--
-- Joel's decisions: no emailing. @ is mostly for people who HAVE a login (they tick off their own part);
-- people without a login are ticked off by the PM. The PM decides when an item or step is done; an
-- assignee's tick only marks THEIR part. Assign on whole items and on single steps.
--
-- 1. New role 'projects_team' ("Project team"): can see the whole build page (progress, 3D model, plans),
--    add notes and tick their own assignments. Nothing else. 'projects' (the PM) and 'admin' still edit.
--    dispatch_has_role() with no argument excludes projects_team exactly as it excludes projects.
-- 2. build_people: contractors and others with no login (name, company, phone). The PM adds them.
--    People WITH a login are not stored here: they are everyone holding projects, projects_team or admin.
-- 3. build_assign: who is on which item (check_id null) or step, and whether their part is done.
-- 4. Functions: build_people_save, build_assign_set, build_assign_done. build_list now also returns
--    me, can_edit, team, people and assign. build_note is open to the project team.
-- 5. Permission helpers: _build_ok() = may view (projects, projects_team, admin; used by the storage
--    policy), _build_edit_ok() = may edit (projects, admin). _build_require() now means edit;
--    _build_view_require() means view.
--
-- Rollback at the bottom.

-- ------------------------------------------------------------------
-- 1. Role and helpers
-- ------------------------------------------------------------------
alter table public.dispatch_roles drop constraint dispatch_roles_role_check;
alter table public.dispatch_roles add constraint dispatch_roles_role_check
  check (role in ('batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'security', 'admin', 'invoicer', 'projects', 'projects_team'));
alter table public.dispatch_role_invites drop constraint dispatch_role_invites_role_check;
alter table public.dispatch_role_invites add constraint dispatch_role_invites_role_check
  check (role in ('batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'security', 'admin', 'invoicer', 'projects', 'projects_team'));

create or replace function public.dispatch_has_role(p_role text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from dispatch_roles
                  where user_id = auth.uid()
                    and ((p_role is null and role not in ('projects', 'projects_team')) or role = p_role));
$$;

create or replace function public._build_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from dispatch_roles
                                             where user_id = auth.uid() and role in ('projects', 'projects_team', 'admin'));
$$;

create function public._build_edit_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from dispatch_roles
                                             where user_id = auth.uid() and role in ('projects', 'admin'));
$$;
revoke all on function public._build_edit_ok() from public, anon, authenticated;

create or replace function public._build_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not _build_edit_ok() then raise exception 'Only the project manager can change this' using errcode = '42501'; end if;
end $$;

create function public._build_view_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not _build_ok() then raise exception 'Build page access only' using errcode = '42501'; end if;
end $$;
revoke all on function public._build_view_require() from public, anon, authenticated;

-- ------------------------------------------------------------------
-- 2 and 3. Tables
-- ------------------------------------------------------------------
create table public.build_people (
  id         bigint generated always as identity primary key,
  name       text not null check (length(btrim(name)) > 0),
  company    text,
  phone      text,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  created_by text
);

create table public.build_assign (
  id        bigint generated always as identity primary key,
  item_id   bigint not null references public.build_items (id) on delete cascade,
  check_id  bigint references public.build_checks (id) on delete cascade,   -- null = the whole item
  user_id   uuid,                                                           -- a person with a login
  person_id bigint references public.build_people (id),                     -- a person without one
  done      boolean not null default false,
  done_at   timestamptz,
  done_by   text,
  added_at  timestamptz not null default now(),
  added_by  text,
  check (num_nonnulls(user_id, person_id) = 1)
);
create unique index build_assign_uq on public.build_assign
  (item_id, coalesce(check_id, 0), coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(person_id, 0));
create index build_assign_user on public.build_assign (user_id) where user_id is not null;

alter table public.build_people enable row level security;
alter table public.build_assign enable row level security;
revoke all on public.build_people, public.build_assign from anon, authenticated;

-- ------------------------------------------------------------------
-- 4. Functions
-- ------------------------------------------------------------------
create or replace function public.build_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _build_view_require();
  return jsonb_build_object(
    'me', auth.uid(),
    'can_edit', _build_edit_ok(),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) || jsonb_build_object('checks', coalesce((
               select jsonb_agg(to_jsonb(c) order by c.sort, c.id) from build_checks c where c.item_id = i.id), '[]'::jsonb))
             order by i.sort, i.id)
        from build_items i where not i.archived), '[]'::jsonb),
    'archived', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
                            from build_items where archived), '[]'::jsonb),
    'team', coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(nullif(btrim(p.full_name), ''), u.email), 'email', u.email)
                       order by lower(coalesce(nullif(btrim(p.full_name), ''), u.email)))
        from auth.users u left join profiles p on p.id = u.id
       where exists (select 1 from dispatch_roles r where r.user_id = u.id and r.role in ('projects', 'projects_team', 'admin'))), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'company', company, 'phone', phone) order by lower(name))
                          from build_people where active), '[]'::jsonb),
    'assign', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'check_id', a.check_id, 'user_id', a.user_id,
                                          'person_id', a.person_id, 'done', a.done, 'done_at', a.done_at, 'done_by', a.done_by,
                                          'name', coalesce(bp.name, nullif(btrim(pr.full_name), ''), u.email, 'Unknown'))
                       order by a.id)
        from build_assign a
        join build_items bi on bi.id = a.item_id and not bi.archived
        left join build_people bp on bp.id = a.person_id
        left join auth.users u on u.id = a.user_id
        left join profiles pr on pr.id = a.user_id), '[]'::jsonb),
    'log', coalesce((select jsonb_agg(x order by x.at desc) from (
               select l.at, l.actor, l.note, i.name as item
                 from build_log l left join build_items i on i.id = l.item_id
                order by l.at desc limit 60) x), '[]'::jsonb));
end $$;

-- Notes are open to the project team too.
create or replace function public.build_note(p_id bigint, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  perform _build_view_require();
  if p_note is null or btrim(p_note) = '' then raise exception 'Write a note first'; end if;
  select name into nm from build_items where id = p_id;
  if nm is null then raise exception 'That item no longer exists'; end if;
  insert into build_log (item_id, actor, note) values (p_id, dispatch_actor_name(), nm || ': ' || btrim(p_note));
end $$;

-- A person without a login: create (p_id null) or edit; p_active false hides them.
create function public.build_people_save(p_id bigint, p_name text, p_company text, p_phone text, p_active boolean default true) returns bigint
language plpgsql security definer set search_path = public as $$
declare who text := dispatch_actor_name(); pid bigint;
begin
  perform _build_require();
  if p_name is null or btrim(p_name) = '' then raise exception 'Give the person a name'; end if;
  if p_id is null then
    insert into build_people (name, company, phone, created_by)
    values (btrim(p_name), nullif(btrim(p_company), ''), nullif(btrim(p_phone), ''), who) returning id into pid;
    insert into build_log (actor, note) values (who, 'Added ' || btrim(p_name) || ' to the people list');
  else
    update build_people set name = btrim(p_name), company = nullif(btrim(p_company), ''), phone = nullif(btrim(p_phone), ''),
           active = coalesce(p_active, true) where id = p_id returning id into pid;
    if pid is null then raise exception 'That person no longer exists'; end if;
  end if;
  return pid;
end $$;

-- Replace who is assigned to an item (p_check_id null) or to one step. Existing assignees keep their done tick.
create function public.build_assign_set(p_item_id bigint, p_check_id bigint, p_users uuid[], p_people bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare i build_items; c build_checks; who text := dispatch_actor_name(); u uuid; pid bigint; names text; target text;
begin
  perform _build_require();
  p_users := coalesce(p_users, '{}'); p_people := coalesce(p_people, '{}');
  select * into i from build_items where id = p_item_id;
  if not found then raise exception 'That item no longer exists'; end if;
  if p_check_id is not null then
    select * into c from build_checks where id = p_check_id and item_id = p_item_id;
    if not found then raise exception 'That step no longer exists'; end if;
  end if;
  foreach u in array p_users loop
    if not exists (select 1 from dispatch_roles where user_id = u and role in ('projects', 'projects_team', 'admin')) then
      raise exception 'That person isn''t on the project team (ask Joel to give them the Project team role)';
    end if;
  end loop;
  foreach pid in array p_people loop
    if not exists (select 1 from build_people where id = pid and active) then raise exception 'That person is no longer on the list'; end if;
  end loop;

  delete from build_assign
   where item_id = p_item_id and check_id is not distinct from p_check_id
     and not (coalesce(user_id = any (p_users), false) or coalesce(person_id = any (p_people), false));
  foreach u in array p_users loop
    insert into build_assign (item_id, check_id, user_id, added_by) values (p_item_id, p_check_id, u, who) on conflict do nothing;
  end loop;
  foreach pid in array p_people loop
    insert into build_assign (item_id, check_id, person_id, added_by) values (p_item_id, p_check_id, pid, who) on conflict do nothing;
  end loop;

  select string_agg(coalesce(bp.name, nullif(btrim(pr.full_name), ''), us.email, '?'), ', ' order by a.id) into names
    from build_assign a left join build_people bp on bp.id = a.person_id
    left join auth.users us on us.id = a.user_id left join profiles pr on pr.id = a.user_id
   where a.item_id = p_item_id and a.check_id is not distinct from p_check_id;
  target := i.name || case when c.id is not null then ': ' || c.label else '' end;
  insert into build_log (item_id, actor, note)
  values (p_item_id, who, target || case when names is null then ': no one assigned' else ': assigned to ' || names end);
end $$;

-- Tick (or un-tick) an assignee's own part. The PM / admin can do it for anyone; a team member only for themselves.
create function public.build_assign_done(p_assign_id bigint, p_done boolean) returns void
language plpgsql security definer set search_path = public as $$
declare a build_assign; who text := dispatch_actor_name(); nm text; target text; mine boolean;
begin
  perform _build_view_require();
  select * into a from build_assign where id = p_assign_id for update;
  if not found then raise exception 'That assignment no longer exists'; end if;
  mine := a.user_id is not null and a.user_id = auth.uid();
  if not (mine or _build_edit_ok()) then raise exception 'Only the project manager can tick this for someone else' using errcode = '42501'; end if;
  update build_assign set done = p_done, done_at = case when p_done then now() end, done_by = case when p_done then who end
   where id = p_assign_id;
  select coalesce(bp.name, nullif(btrim(pr.full_name), ''), us.email, '?') into nm
    from (select 1) z left join build_people bp on bp.id = a.person_id
    left join auth.users us on us.id = a.user_id left join profiles pr on pr.id = a.user_id;
  select i.name || coalesce(': ' || c.label, '') into target
    from build_items i left join build_checks c on c.id = a.check_id where i.id = a.item_id;
  insert into build_log (item_id, actor, note)
  values (a.item_id, who, target || ': ' || nm || '''s part ' || case when p_done then 'done' else 'un-ticked' end
                          || case when mine then '' else ' (ticked by ' || who || ')' end);
end $$;

revoke all on function public.build_people_save(bigint, text, text, text, boolean), public.build_assign_set(bigint, bigint, uuid[], bigint[]),
  public.build_assign_done(bigint, boolean) from public, anon;
grant execute on function public.build_people_save(bigint, text, text, text, boolean), public.build_assign_set(bigint, bigint, uuid[], bigint[]),
  public.build_assign_done(bigint, boolean) to authenticated;

-- ------------------------------------------------------------------
-- Rollback (by hand)
-- ------------------------------------------------------------------
-- delete from public.dispatch_roles where role = 'projects_team';
-- delete from public.dispatch_role_invites where role = 'projects_team';
-- drop function public.build_people_save(bigint, text, text, text, boolean), public.build_assign_set(bigint, bigint, uuid[], bigint[]),
--   public.build_assign_done(bigint, boolean), public._build_view_require(), public._build_edit_ok();
-- drop table public.build_assign, public.build_people;
-- then put back, from 20261203150000_build_progress.sql: dispatch_has_role, _build_ok, _build_require, build_list, build_note,
-- and the two role check constraints without 'projects_team'.
