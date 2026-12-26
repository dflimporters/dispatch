-- The Admin page sends all of a person's roles back on save, but admin_set_roles did not accept
-- 'projects' or 'projects_team', so saving anyone who had one failed with "Unknown role".
-- Changes only the accepted list; nobody's roles change.
do $patch$
declare d text;
begin
  select pg_get_functiondef('public.admin_set_roles(text,text[])'::regprocedure) into d;
  if position('''projects''' in d) = 0 then
    d := replace(d, '''stockcount_admin''];', '''stockcount_admin'', ''projects'', ''projects_team''];');
    if position('''projects''' in d) = 0 then raise exception 'admin_set_roles: allowed list not found'; end if;
    execute d;
  end if;
end $patch$;
