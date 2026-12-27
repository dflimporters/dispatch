-- The minimum of the live database that the SKU capture migration relies on. Scratch Postgres only.
create role anon; create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true),'')::uuid $$;
grant usage on schema public, auth to anon, authenticated;
create table public.dispatch_roles(user_id uuid, role text);
create function public.dispatch_has_role(p_role text default null) returns boolean language sql stable security definer as $$
  select exists (select 1 from dispatch_roles where user_id = auth.uid()
    and ((p_role is null and role not in ('projects','projects_team','stockcount','stockcount_admin')) or role = p_role)) $$;
create function public.dispatch_actor_name() returns text language sql stable as $$ select 'user ' || right(auth.uid()::text, 1) $$;
create table public.stock_items_raw(inventory_id text, description text, item_status text, warehouse text, on_hand numeric, key_item text);
create table public.so_ordered_items(inventory_id text, volume numeric, order_date date);
insert into dispatch_roles values ('00000000-0000-0000-0000-000000000001','supervisor'), ('00000000-0000-0000-0000-000000000002','picker'),
  ('00000000-0000-0000-0000-000000000003','projects');
insert into stock_items_raw values ('1001','Cup 12oz','Active','71',10,'Yes'), ('1001','Cup 12oz','Active','ASHENHIEM',4,'Yes'),
  ('1002','Cup 16oz','Active','71',0,null), ('1004','Old wrap','Inactive','71',0,null);
insert into so_ordered_items values ('1001',1,'2026-01-01'), ('1001',2,'2026-02-01');
