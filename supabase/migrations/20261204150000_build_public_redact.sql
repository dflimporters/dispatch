-- 1. The camera and access-point positions in the stored site model were estimates and are not accurate: take them
--    (and the tie-beams the access points hung from) out. The progress percentages for those items are unaffected.
-- 2. The share link serves a redacted model: no staging fences or gate, so the public view shows the building,
--    racking and doors but nothing about security layout.
update public.build_site set data = data - 'cams' - 'aps' - 'beams', updated_at = now() where id = 1;

create or replace function public.build_public(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_token is null or length(p_token) <> 32
     or not exists (select 1 from build_share where token = p_token and revoked_at is null) then
    return null;
  end if;
  return jsonb_build_object(
    'site', (select data - 'fence' - 'gate' - 'cams' - 'aps' - 'beams' from build_site where id = 1),
    'updated', (select max(updated_at) from build_items),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'kind', i.kind, 'unit', i.unit, 'target', i.target,
               'done', i.done, 'due', i.due,
               'checks', coalesce((select jsonb_agg(jsonb_build_object('label', c.label, 'done', c.done) order by c.sort, c.id)
                                     from build_checks c where c.item_id = i.id), '[]'::jsonb))
             order by i.sort, i.id)
        from build_items i where not i.archived), '[]'::jsonb));
end $$;

-- Rollback (by hand): re-run 20261204120000_build_dashboard.sql's build_public and re-insert the cams / aps / beams keys.
