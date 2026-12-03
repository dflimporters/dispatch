-- Any item can be switched to a step checklist (or between count / percent / checklist) from Edit details.
-- Only build_save_item changes: the update path now honours p_kind. Same signature, so create or replace.
create or replace function public.build_save_item(p_id bigint, p_name text, p_kind text, p_unit text, p_target numeric,
                                       p_owner text, p_due date, p_notes text, p_checks text[] default '{}') returns bigint
language plpgsql security definer set search_path = public as $$
declare who text := dispatch_actor_name(); iid bigint; lbl text; n int := 0; cur text;
begin
  perform _build_require();
  if p_name is null or btrim(p_name) = '' then raise exception 'Give the item a name'; end if;
  if p_target is not null and p_target < 0 then raise exception 'Target can''t be negative'; end if;
  if p_kind is not null and p_kind not in ('count', 'checklist', 'percent') then raise exception 'Unknown item type'; end if;
  if p_id is null then
    if p_kind is null then raise exception 'Unknown item type'; end if;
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

  select kind into cur from build_items where id = p_id for update;
  if cur is null then raise exception 'That item no longer exists'; end if;
  if p_kind is null then p_kind := cur; end if;

  update build_items set name = btrim(p_name), kind = p_kind,
         unit   = case when p_kind = 'count' then nullif(btrim(p_unit), '') else null end,
         target = case when p_kind = 'count' then p_target else null end,
         done   = case when p_kind <> cur then 0 else done end,
         owner  = nullif(btrim(p_owner), ''), due = p_due, notes = nullif(btrim(p_notes), ''),
         updated_at = now(), updated_by = who
   where id = p_id returning id into iid;

  if p_kind = 'checklist' then
    n := coalesce((select max(sort) from build_checks where item_id = iid), 0);
    foreach lbl in array coalesce(p_checks, '{}') loop
      if btrim(lbl) <> '' then n := n + 10; insert into build_checks (item_id, label, sort) values (iid, btrim(lbl), n); end if;
    end loop;
  end if;
  insert into build_log (item_id, actor, note)
  values (iid, who, case when p_kind <> cur then 'Switched to ' || p_kind else 'Edited details' end);
  return iid;
end $$;
