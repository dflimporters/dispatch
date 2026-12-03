-- Fix: bay_calibrate / bay_set failed with "UPDATE requires a WHERE clause" (pg_safeupdate).
-- bay_settings is a single row (id = true); target it explicitly.

create or replace function public.bay_calibrate(p_lat double precision, p_lng double precision, p_accuracy real) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  if p_lat is null or p_lng is null then raise exception 'No position'; end if;
  if p_accuracy is null or p_accuracy > 30 then raise exception 'Position is not accurate enough (%). Wait for a better fix, ideally 30 m or less.', coalesce(round(p_accuracy)::text, '?'); end if;
  update bay_settings set lat = p_lat, lng = p_lng, calibrated_at = now(), calibrated_by = dispatch_actor_name(), calibrated_accuracy_m = p_accuracy where id;
end $$;

create or replace function public.bay_set(p_enabled boolean, p_radius integer) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _admin_require();
  if p_enabled and (select lat from bay_settings) is null then raise exception 'Calibrate the bay before switching it on'; end if;
  update bay_settings set enabled = coalesce(p_enabled, enabled), radius_m = coalesce(p_radius, radius_m) where id;
end $$;
