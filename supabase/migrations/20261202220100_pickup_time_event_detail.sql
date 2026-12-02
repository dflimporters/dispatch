-- admin_load_detail: return load_events.detail too, so the Load query history can show a pickup time change
-- as "old -> new" (Joel, 2026-12-02; follows 20261202220000_pickup_time.sql).
-- Rollback: re-apply the previous admin_load_detail without ", detail" in the events select.

do $$
declare d text; old text := 'select kind, outcome, ship_via, contractor, note, actor_name, created_at';
begin
  d := pg_get_functiondef('public.admin_load_detail(bigint)'::regprocedure);
  if position(old in d) = 0 then raise exception 'admin_load_detail: events clause not found'; end if;
  execute replace(d, old, 'select kind, outcome, ship_via, contractor, note, detail, actor_name, created_at');
end $$;
