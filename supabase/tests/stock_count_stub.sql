create role anon; create role authenticated; create role service_role;
create schema auth; create schema vault; create schema net; create schema storage;
create table auth.users(id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true),'')::uuid $$;
create table vault.decrypted_secrets(name text, decrypted_secret text);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint language sql as $$ select 1::bigint $$;
create table storage.buckets(id text primary key, name text, public boolean);
create table storage.objects(bucket_id text); alter table storage.objects enable row level security;
create table public.dispatch_roles(user_id uuid, role text, granted_at timestamptz default now(), primary key(user_id,role), constraint dispatch_roles_role_check check (role <> ''));
create table public.dispatch_role_invites(email text, role text, created_at timestamptz default now(), primary key(email,role));
create table public.audit_log(id bigserial, at timestamptz default now(), actor_name text, action text, entity text, entity_id text, note text);
create function public.dispatch_actor_name() returns text language sql stable security definer as $$ select email from auth.users where id=auth.uid() $$;
create function public._audit(p_action text,p_entity text,p_entity_id text default null,p_note text default null) returns void language sql security definer as $$ insert into audit_log(actor_name,action,entity,entity_id,note) values(public.dispatch_actor_name(),p_action,p_entity,p_entity_id,p_note) $$;
create function public.admin_set_roles(p_email text, p_roles text[]) returns jsonb language plpgsql as $$
declare allowed text[] := array['batcher', 'admin', 'invoicer']; begin return null; end $$;
create table public.stock_by_warehouse(inventory_id text, warehouse_id text, description text, on_hand numeric, synced_at timestamptz default now(), primary key(inventory_id,warehouse_id));
create table public.stock_items_raw(inventory_id text, description text, item_class text, item_status text, avg_cost numeric);
grant usage on schema public, auth to anon, authenticated, service_role;
insert into stock_items_raw values ('1001','Covebay 12oz Plastic Cup (40x25)','PLASTIC','Active',100),('1002','Covebay 16oz Plastic Cup (20x50)','PLASTIC','Active',200),
 ('1003','Brown Paper Bag 8lb (1000)','PAPER','Active',50),('1004','Darnel Cling Wrap 12"x200 SD1J12','FOIL','Inactive',10),('1005','Foil Pan Half Size Deep 100c/s','FOIL','Active',300);
insert into stock_by_warehouse(inventory_id,warehouse_id,on_hand) values ('1001','71',10),('1002','71',5),('1005','71',7),('1003','ASHENHIEM',40),('1001','2C',3),('1001','BELL',9);
insert into auth.users(id,email) values ('00000000-0000-0000-0000-000000000001','boss@x.test'),('00000000-0000-0000-0000-000000000002','desk@x.test'),('00000000-0000-0000-0000-000000000003','other@x.test');
