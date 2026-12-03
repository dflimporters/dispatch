-- Warehouse build progress page (Joel, 2026-12-03). Dry-run in a rolled-back transaction, then applied to
-- live Supabase on 2026-12-03 (recorded there as migration 'build_progress').
--
-- build.html tracks the racking / fencing / doors / cameras / WiFi build for the project manager
-- (anthony.clarke@dflimporters.com), who edits progress and sees nothing else in dispatch.
--
-- 1. New role 'projects' on dispatch_roles / dispatch_role_invites.
--    SAFETY: dispatch_has_role() with no argument means "any dispatch role", and ~47 read policies
--    and functions use it (shipments, loads, customers, values, truckers ...). It is redefined here so
--    that "any role" no longer includes 'projects'. The other role checks in this database list their
--    roles explicitly (lm_staff, _lm_security_ok, _admin_ok, pickup and bay functions) and never
--    include 'projects'. Admin is not changed (admin still counts as any role).
-- 2. build_items / build_checks / build_log. RLS on, no policies, no grants: every read and write goes
--    through the build_* security-definer functions, which require 'projects' or 'admin'.
-- 3. Private storage bucket 'build-files' (plans PDFs, 3D model) readable only by projects / admin.
--    Upload with the Supabase dashboard or `supabase storage cp`; nothing is public.
-- 4. Seed: Racking (108 bays), Fencing (442 ft), Loading doors (6 doors: cut + installed),
--    Cameras, Networking / WiFi (targets blank until known).
-- 5. Invite for anthony.clarke@dflimporters.com (applied when his account is first created).
--
-- Rollback at the bottom.

-- ------------------------------------------------------------------
-- 1. Role
-- ------------------------------------------------------------------
alter table public.dispatch_roles drop constraint dispatch_roles_role_check;
alter table public.dispatch_roles add constraint dispatch_roles_role_check
  check (role in ('batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'security', 'admin', 'invoicer', 'projects'));
alter table public.dispatch_role_invites drop constraint dispatch_role_invites_role_check;
alter table public.dispatch_role_invites add constraint dispatch_role_invites_role_check
  check (role in ('batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'security', 'admin', 'invoicer', 'projects'));

create or replace function public.dispatch_has_role(p_role text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from dispatch_roles
                  where user_id = auth.uid()
                    and ((p_role is null and role <> 'projects') or role = p_role));
$$;

create function public._build_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from dispatch_roles
                                             where user_id = auth.uid() and role in ('projects', 'admin'));
$$;
-- Storage policies run as the caller, so authenticated needs execute. It only answers about the caller.
revoke all on function public._build_ok() from public, anon;
grant execute on function public._build_ok() to authenticated;

create function public._build_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not _build_ok() then raise exception 'Build page access only' using errcode = '42501'; end if;
end $$;
revoke all on function public._build_require() from public, anon, authenticated;

-- ------------------------------------------------------------------
-- 2. Tables
-- ------------------------------------------------------------------
create table public.build_items (
  id         bigint generated always as identity primary key,
  name       text not null check (length(btrim(name)) > 0),
  kind       text not null check (kind in ('count', 'checklist', 'percent')),
  unit       text,                       -- count only: 'bays', 'ft', 'cameras'
  target     numeric check (target is null or target >= 0),   -- count only; null = not set yet
  done       numeric not null default 0 check (done >= 0),    -- count: units done; percent: 0 to 100
  owner      text,
  due        date,
  notes      text,
  sort       integer not null default 0,
  archived   boolean not null default false,
  created_at timestamptz not null default now(),
  created_by text,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table public.build_checks (
  id       bigint generated always as identity primary key,
  item_id  bigint not null references public.build_items (id) on delete cascade,
  label    text not null check (length(btrim(label)) > 0),
  done     boolean not null default false,
  done_at  timestamptz,
  done_by  text,
  sort     integer not null default 0
);
create index build_checks_item on public.build_checks (item_id, sort);

create table public.build_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  item_id bigint references public.build_items (id) on delete cascade,
  actor   text,
  note    text not null
);
create index build_log_at on public.build_log (at desc);

alter table public.build_items  enable row level security;
alter table public.build_checks enable row level security;
alter table public.build_log    enable row level security;
revoke all on public.build_items, public.build_checks, public.build_log from anon, authenticated;

-- ------------------------------------------------------------------
-- Functions (the only way in)
-- ------------------------------------------------------------------
create function public.build_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _build_require();
  return jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) || jsonb_build_object('checks', coalesce((
               select jsonb_agg(to_jsonb(c) order by c.sort, c.id) from build_checks c where c.item_id = i.id), '[]'::jsonb))
             order by i.sort, i.id)
        from build_items i where not i.archived), '[]'::jsonb),
    'archived', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
                            from build_items where archived), '[]'::jsonb),
    'log', coalesce((select jsonb_agg(x order by x.at desc) from (
               select l.at, l.actor, l.note, i.name as item
                 from build_log l left join build_items i on i.id = l.item_id
                order by l.at desc limit 60) x), '[]'::jsonb));
end $$;

-- Create (p_id null) or edit an item. Kind can't change after creation. p_checks seeds a checklist.
create function public.build_save_item(p_id bigint, p_name text, p_kind text, p_unit text, p_target numeric,
                                       p_owner text, p_due date, p_notes text, p_checks text[] default '{}') returns bigint
language plpgsql security definer set search_path = public as $$
declare who text := dispatch_actor_name(); iid bigint; lbl text; n int := 0;
begin
  perform _build_require();
  if p_name is null or btrim(p_name) = '' then raise exception 'Give the item a name'; end if;
  if p_target is not null and p_target < 0 then raise exception 'Target can''t be negative'; end if;
  if p_id is null then
    if p_kind not in ('count', 'checklist', 'percent') then raise exception 'Unknown item type'; end if;
    insert into build_items (name, kind, unit, target, owner, due, notes, sort, created_by, updated_by)
    values (btrim(p_name), p_kind,
            case when p_kind = 'count' then nullif(btrim(p_unit), '') end,
            case when p_kind = 'count' then p_target end,
            nullif(btrim(p_owner), ''), p_due, nullif(btrim(p_notes), ''),
            coalesce((select max(sort) from build_items), 0) + 10, who, who)
    returning id into iid;
    if p_kind = 'checklist' then
      foreach lbl in array coalesce(p_checks, '{}') loop
        if btrim(lbl) <> '' then n := n + 10; insert into build_checks (item_id, label, sort) values (iid, btrim(lbl), n); end if;
      end loop;
    end if;
    insert into build_log (item_id, actor, note) values (iid, who, 'Added "' || btrim(p_name) || '"');
    return iid;
  end if;
  update build_items set name = btrim(p_name),
         unit   = case when kind = 'count' then nullif(btrim(p_unit), '') else unit end,
         target = case when kind = 'count' then p_target else target end,
         owner  = nullif(btrim(p_owner), ''), due = p_due, notes = nullif(btrim(p_notes), ''),
         updated_at = now(), updated_by = who
   where id = p_id returning id into iid;
  if iid is null then raise exception 'That item no longer exists'; end if;
  insert into build_log (item_id, actor, note) values (iid, who, 'Edited details');
  return iid;
end $$;

-- Count items: units done (0 to target when a target is set). Percent items: 0 to 100.
create function public.build_set_done(p_id bigint, p_done numeric, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare i build_items; who text := dispatch_actor_name();
begin
  perform _build_require();
  select * into i from build_items where id = p_id for update;
  if not found then raise exception 'That item no longer exists'; end if;
  if i.kind = 'checklist' then raise exception 'Tick the checklist lines instead'; end if;
  if p_done is null or p_done < 0 then raise exception 'Enter a number of 0 or more'; end if;
  if i.kind = 'percent' and p_done > 100 then raise exception 'Percent can''t be over 100'; end if;
  if i.kind = 'count' and i.target is not null and p_done > i.target then
    raise exception 'That is more than the target of % (change the target first if the plan grew)', i.target;
  end if;
  update build_items set done = p_done, updated_at = now(), updated_by = who where id = p_id;
  insert into build_log (item_id, actor, note)
  values (p_id, who, i.name || ': ' || trim_scale(i.done)::text || ' to ' || trim_scale(p_done)::text
                     || case when i.kind = 'percent' then '%' else coalesce(' ' || i.unit, '') end
                     || case when nullif(btrim(p_note), '') is not null then ' (' || btrim(p_note) || ')' else '' end);
end $$;

create function public.build_set_check(p_check_id bigint, p_done boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c build_checks; nm text; who text := dispatch_actor_name();
begin
  perform _build_require();
  select * into c from build_checks where id = p_check_id for update;
  if not found then raise exception 'That line no longer exists'; end if;
  update build_checks set done = p_done, done_at = case when p_done then now() end,
         done_by = case when p_done then who end where id = p_check_id;
  select name into nm from build_items where id = c.item_id;
  update build_items set updated_at = now(), updated_by = who where id = c.item_id;
  insert into build_log (item_id, actor, note)
  values (c.item_id, who, nm || ': ' || c.label || (case when p_done then ' done' else ' un-ticked' end)
                          || case when nullif(btrim(p_note), '') is not null then ' (' || btrim(p_note) || ')' else '' end);
end $$;

create function public.build_add_check(p_item_id bigint, p_label text) returns void
language plpgsql security definer set search_path = public as $$
declare i build_items; who text := dispatch_actor_name();
begin
  perform _build_require();
  select * into i from build_items where id = p_item_id;
  if not found or i.kind <> 'checklist' then raise exception 'That isn''t a checklist'; end if;
  if p_label is null or btrim(p_label) = '' then raise exception 'Give the line a name'; end if;
  insert into build_checks (item_id, label, sort)
  values (p_item_id, btrim(p_label), coalesce((select max(sort) from build_checks where item_id = p_item_id), 0) + 10);
  insert into build_log (item_id, actor, note) values (p_item_id, who, i.name || ': added "' || btrim(p_label) || '"');
end $$;

create function public.build_remove_check(p_check_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare c build_checks; nm text; who text := dispatch_actor_name();
begin
  perform _build_require();
  delete from build_checks where id = p_check_id returning * into c;
  if not found then return; end if;
  select name into nm from build_items where id = c.item_id;
  insert into build_log (item_id, actor, note) values (c.item_id, who, nm || ': removed "' || c.label || '"');
end $$;

create function public.build_archive_item(p_id bigint, p_archived boolean) returns void
language plpgsql security definer set search_path = public as $$
declare nm text; who text := dispatch_actor_name();
begin
  perform _build_require();
  update build_items set archived = p_archived, updated_at = now(), updated_by = who where id = p_id returning name into nm;
  if nm is null then raise exception 'That item no longer exists'; end if;
  insert into build_log (item_id, actor, note) values (p_id, who, case when p_archived then 'Archived "' else 'Restored "' end || nm || '"');
end $$;

create function public.build_note(p_id bigint, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  perform _build_require();
  if p_note is null or btrim(p_note) = '' then raise exception 'Write a note first'; end if;
  select name into nm from build_items where id = p_id;
  if nm is null then raise exception 'That item no longer exists'; end if;
  insert into build_log (item_id, actor, note) values (p_id, dispatch_actor_name(), nm || ': ' || btrim(p_note));
end $$;

revoke all on function public.build_list(), public.build_save_item(bigint, text, text, text, numeric, text, date, text, text[]),
  public.build_set_done(bigint, numeric, text), public.build_set_check(bigint, boolean, text),
  public.build_add_check(bigint, text), public.build_remove_check(bigint), public.build_archive_item(bigint, boolean),
  public.build_note(bigint, text) from public, anon;
grant execute on function public.build_list(), public.build_save_item(bigint, text, text, text, numeric, text, date, text, text[]),
  public.build_set_done(bigint, numeric, text), public.build_set_check(bigint, boolean, text),
  public.build_add_check(bigint, text), public.build_remove_check(bigint), public.build_archive_item(bigint, boolean),
  public.build_note(bigint, text) to authenticated;

-- ------------------------------------------------------------------
-- 3. Private files (plans PDF, 3D model)
-- ------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('build-files', 'build-files', false) on conflict (id) do nothing;
create policy build_files_read on storage.objects for select to authenticated
  using (bucket_id = 'build-files' and public._build_ok());
-- No insert / update / delete policy: files are uploaded with the dashboard or CLI (service role).

-- ------------------------------------------------------------------
-- 4. Seed (counts come from the Rev B model: 108 rack bays, 442 ft of fence, 6 road doors)
-- ------------------------------------------------------------------
do $$
declare iid bigint; d int;
begin
  if exists (select 1 from build_items) then return; end if;
  insert into build_items (name, kind, unit, target, sort, created_by) values
    ('Racking', 'count', 'bays', 108, 10, 'seed'),
    ('Fencing', 'count', 'ft', 442, 20, 'seed');
  insert into build_items (name, kind, sort, created_by) values ('Loading doors', 'checklist', 30, 'seed') returning id into iid;
  for d in 1..6 loop
    insert into build_checks (item_id, label, sort) values (iid, 'Door ' || d || ': doorway cut', d * 20 - 10), (iid, 'Door ' || d || ': door installed', d * 20);
  end loop;
  insert into build_items (name, kind, unit, target, sort, created_by) values
    ('Cameras', 'count', 'cameras', null, 40, 'seed'),
    ('Networking / WiFi', 'count', 'points', null, 50, 'seed');
end $$;

-- ------------------------------------------------------------------
-- 5. Invite (granted when his account is first created; granted now if it already exists)
-- ------------------------------------------------------------------
insert into public.dispatch_role_invites (email, role) values ('anthony.clarke@dflimporters.com', 'projects')
on conflict do nothing;
insert into public.dispatch_roles (user_id, role)
select u.id, 'projects' from auth.users u where lower(u.email) = 'anthony.clarke@dflimporters.com'
on conflict do nothing;

-- ------------------------------------------------------------------
-- Rollback (by hand)
-- ------------------------------------------------------------------
-- delete from public.dispatch_roles where role = 'projects';
-- delete from public.dispatch_role_invites where role = 'projects';
-- drop policy build_files_read on storage.objects;
-- delete from storage.buckets where id = 'build-files';   -- empty the bucket first
-- drop function public.build_list(), public.build_save_item(bigint, text, text, text, numeric, text, date, text, text[]),
--   public.build_set_done(bigint, numeric, text), public.build_set_check(bigint, boolean, text),
--   public.build_add_check(bigint, text), public.build_remove_check(bigint), public.build_archive_item(bigint, boolean),
--   public.build_note(bigint, text), public._build_require(), public._build_ok();
-- drop table public.build_log, public.build_checks, public.build_items;
-- put the role checks back without 'projects', and dispatch_has_role back to:
--   exists (select 1 from dispatch_roles where user_id = auth.uid() and (p_role is null or role = p_role))
