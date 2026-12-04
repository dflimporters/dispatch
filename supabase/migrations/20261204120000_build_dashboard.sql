-- Build dashboard: the site model data, plus a secret-link read-only view for management.
--   build_site          one row of jsonb: the plinth, building, racks, staging fences, doors, cameras, access points (estimated, in feet).
--                       Kept in the database (not in the public repo) so the layout is only served to signed-in
--                       project people and to holders of a share link.
--   build_share         share tokens. A token is 32 hex characters (128 bits). Admins create / replace / revoke.
--   build_public(token) anon-callable. Returns progress and the site model only: no names, notes, owners or log.
create table if not exists public.build_site (
  id   integer primary key check (id = 1),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.build_share (
  token      text primary key,
  created_at timestamptz not null default now(),
  created_by text,
  revoked_at timestamptz
);
alter table public.build_site  enable row level security;
alter table public.build_share enable row level security;
revoke all on public.build_site, public.build_share from anon, authenticated;

insert into public.build_site (id, data) values (1, $site${"v":2,"note":"feet; x along building (road end x=186), z across (z=0 yard/SE wall), y up. Estimated from Rev B model and aerial photo","plinth":{"x0":-50,"x1":255,"z0":-40,"z1":118,"r":12},"bld":{"x0":0,"x1":186,"z0":0,"z1":88,"eave":16,"ridge":30},"old":{"x0":-60,"x1":0,"z0":0,"z1":88,"eave":16,"ridge":30},"bays":[{"x0":186,"x1":231,"z0":0,"z1":14.67},{"x0":186,"x1":231,"z0":14.67,"z1":29.33},{"x0":186,"x1":231,"z0":29.33,"z1":44},{"x0":186,"x1":231,"z0":44,"z1":58.67},{"x0":186,"x1":231,"z0":58.67,"z1":73.33},{"x0":186,"x1":231,"z0":73.33,"z1":88}],"doors":[{"x":186,"z":7.33,"w":10,"h":12},{"x":186,"z":22,"w":10,"h":12},{"x":186,"z":36.67,"w":10,"h":12},{"x":186,"z":51.33,"w":10,"h":12},{"x":186,"z":66,"w":10,"h":12},{"x":186,"z":80.67,"w":10,"h":12}],"pads":[{"cx":169.2,"cz":-12,"len":40,"wid":9},{"cx":121.8,"cz":-22,"len":40,"wid":9}],"racks":[{"x0":3.25,"x1":52.75,"z0":14,"z1":18,"h":14},{"x0":61,"x1":127,"z0":14,"z1":18,"h":14},{"x0":3.25,"x1":52.75,"z0":18.5,"z1":22.5,"h":14},{"x0":61,"x1":127,"z0":18.5,"z1":22.5,"h":14},{"x0":3.25,"x1":52.75,"z0":23,"z1":27,"h":14},{"x0":61,"x1":127,"z0":23,"z1":27,"h":14},{"x0":3.25,"x1":52.75,"z0":27.5,"z1":31.5,"h":14},{"x0":61,"x1":127,"z0":27.5,"z1":31.5,"h":14},{"x0":3.25,"x1":52.75,"z0":45.5,"z1":49.5,"h":14},{"x0":61,"x1":127,"z0":45.5,"z1":49.5,"h":14},{"x0":3.25,"x1":52.75,"z0":50,"z1":54,"h":14},{"x0":61,"x1":127,"z0":50,"z1":54,"h":14},{"x0":19.75,"x1":52.75,"z0":54.5,"z1":58.5,"h":14},{"x0":61,"x1":127,"z0":54.5,"z1":58.5,"h":14},{"x0":19.75,"x1":52.75,"z0":59,"z1":63,"h":14},{"x0":61,"x1":127,"z0":59,"z1":63,"h":14}],"fence":[[140,0,176,0],[140,14.67,176,14.67],[140,29.33,176,29.33],[140,44,176,44],[140,58.67,176,58.67],[140,73.33,176,73.33],[140,88,176,88],[140,0,140,88],[176,0,176,88]],"beams":[20,60,100,140,176],"cams":[[34,13,86],[93,13,86],[152,13,86],[2,13,44],[184,13,10],[184,13,78],[2,13,86]],"aps":[[30,15,22],[30,15,66],[90,15,22],[90,15,66],[150,15,22],[150,15,66]],"trees":[[-38.076680384087794,108.36473765432099,0.8577374828532236],[-8.048182441700959,107.65925925925926,1.0531914437585734],[22.62846364883402,110.27322530864197,1.094710219478738],[57.28659122085048,106.70663580246914,1.1906271433470508],[91.25953360768176,105.45949074074075,1.049275548696845],[119.88062414266118,109.03179012345679,0.878988768861454],[154.4831961591221,107.92353395061728,0.8881001371742113],[182.4005829903978,110.63472222222222,1.28494298696845],[214.96611796982168,107.6653549382716,1.2778506515775034],[-32.48686556927298,-32.16152263374486,0.9201251714677641],[19.37496570644719,-32.438348765432096,0.7681550068587105],[69.8849451303155,-32.10869341563786,0.7930366941015089],[114.3764060356653,-32.339223251028805,0.7614368998628257],[164.1826817558299,-32.29660493827161,0.8400222908093278],[206.63710562414266,-31.147505144032923,0.7954595336076817]],"gate":{"z":40,"w":26}}$site$::jsonb)
on conflict (id) do nothing;

create or replace function public.build_site_get() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _build_view_require();
  return (select data from build_site where id = 1);
end $$;

create or replace function public._build_admin_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not dispatch_has_role('admin') then raise exception 'Only an admin can manage the share link'; end if;
end $$;

create or replace function public.build_share_get() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  perform _build_admin_require();
  return (select token from build_share where revoked_at is null order by created_at desc limit 1);
end $$;

-- Replaces any current link with a new one (the old link stops working at once).
create or replace function public.build_share_make() returns text
language plpgsql security definer set search_path = public as $$
declare t text := replace(gen_random_uuid()::text, '-', '');
begin
  perform _build_admin_require();
  update build_share set revoked_at = now() where revoked_at is null;
  insert into build_share (token, created_by) values (t, dispatch_actor_name());
  insert into build_log (item_id, actor, note) values (null, dispatch_actor_name(), 'Created a new read-only share link');
  return t;
end $$;

create or replace function public.build_share_revoke() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _build_admin_require();
  update build_share set revoked_at = now() where revoked_at is null;
  insert into build_log (item_id, actor, note) values (null, dispatch_actor_name(), 'Turned off the read-only share link');
end $$;

create or replace function public.build_public(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_token is null or length(p_token) <> 32
     or not exists (select 1 from build_share where token = p_token and revoked_at is null) then
    return null;
  end if;
  return jsonb_build_object(
    'site', (select data from build_site where id = 1),
    'updated', (select max(updated_at) from build_items),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'kind', i.kind, 'unit', i.unit, 'target', i.target,
               'done', i.done, 'due', i.due,
               'checks', coalesce((select jsonb_agg(jsonb_build_object('label', c.label, 'done', c.done) order by c.sort, c.id)
                                     from build_checks c where c.item_id = i.id), '[]'::jsonb))
             order by i.sort, i.id)
        from build_items i where not i.archived), '[]'::jsonb));
end $$;

revoke all on function public._build_admin_require(), public.build_site_get(), public.build_share_get(),
  public.build_share_make(), public.build_share_revoke(), public.build_public(text) from public, anon, authenticated;
grant execute on function public.build_site_get(), public.build_share_get(), public.build_share_make(),
  public.build_share_revoke() to authenticated;
grant execute on function public.build_public(text) to anon, authenticated;

-- Rollback (by hand): drop function public.build_public(text), public.build_share_revoke(), public.build_share_make(),
--   public.build_share_get(), public.build_site_get(), public._build_admin_require();
--   drop table public.build_share, public.build_site;
