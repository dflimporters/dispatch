-- 2026-12-03. Post-invoicing resends (Joel's notes).
--
-- An invoice that never went out, or came back, has to go out again on a NEW load, usually a day or more after
-- the original load left. Whole invoices only (never split by line); a customer can be split off the original
-- load onto another truck.
--
-- Outbound supervisors type the invoice number on exceptions.html (supervisor / manager / admin). The invoice goes
-- into a queue. Coordinators (batchers) see the queue and add queued invoices to their DRAFT loads, like any
-- other stop.
--
-- Why a separate table: load_shipments allows a shipment on one load only, and the original shipment is already
-- confirmed and invoiced. A resend must not touch Acumatica (no Ship Via writeback, no confirm, no new invoice),
-- so it is kept apart and the lock-in / checker code never sees it.
--
-- Status: queued -> loaded (on a draft/any load) -> delivered | cancelled. Deleting the load puts it back to queued.
--
-- Rollback at the bottom.

create table public.invoice_resends (
  id             bigint generated always as identity primary key,
  env            text not null check (env in ('live', 'test')),
  invoice_ref    text not null,
  shipment_nbr   text,
  customer_id    text,
  customer_name  text,
  invoice_amount numeric,
  reason         text not null check (length(btrim(reason)) > 0),
  status         text not null default 'queued' check (status in ('queued', 'loaded', 'delivered', 'cancelled')),
  load_id        bigint references public.loads(id) on delete set null,
  orig_load_nbr  text,
  requested_by   uuid default auth.uid(),
  requested_name text,
  requested_at   timestamptz not null default now(),
  loaded_by_name text,
  loaded_at      timestamptz
);
create unique index invoice_resends_one_active on public.invoice_resends (env, invoice_ref) where status in ('queued', 'loaded');
create index invoice_resends_load on public.invoice_resends (load_id);
alter table public.invoice_resends enable row level security;
create policy invoice_resends_read on public.invoice_resends for select to authenticated using (public.dispatch_has_role());
revoke all on public.invoice_resends from anon, authenticated;
grant select on public.invoice_resends to authenticated;

-- Deleting a load frees its resends.
create function public._resend_load_deleted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update invoice_resends set status = 'queued', load_id = null, loaded_by_name = null, loaded_at = null
   where load_id = old.id and status = 'loaded';
  return old;
end $$;
create trigger resend_load_deleted before delete on public.loads
  for each row execute function public._resend_load_deleted();

create function public._resend_entry_require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not (dispatch_has_role('supervisor') or dispatch_has_role('manager') or dispatch_has_role('admin')) then
    raise exception 'Only a supervisor can queue invoices for resend' using errcode = '42501';
  end if;
end $$;

-- Find an invoice and its shipment / original load. Read-only; used before adding.
create function public.dispatch_resend_lookup(p_env text, p_invoice text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare inv record; sh text; r jsonb;
begin
  perform _resend_entry_require();
  p_invoice := btrim(p_invoice);
  select * into inv from so_invoices i where i.reference_number = p_invoice
     and coalesce(i.status, '') not in ('Canceled', 'Cancelled', 'Voided') limit 1;
  if not found then return jsonb_build_object('found', false); end if;
  select l.shipment_nbr into sh from invoice_shipments l where l.reference_number = inv.reference_number
   order by l.synced_at desc limit 1;
  if sh is null then
    select s.shipment_nbr into sh from _dispatch_shipments(p_env) s
     where inv.order_number is not null and inv.order_number = any (string_to_array(replace(coalesce(s.order_nbr, ''), ' ', ''), ','))
     order by s.shipment_date desc limit 1;
  end if;
  r := jsonb_build_object('found', true, 'invoice_ref', inv.reference_number, 'customer_id', inv.customer_id,
        'customer_name', inv.customer_name, 'invoice_amount', inv.invoice_amount, 'invoice_date', inv.invoice_date,
        'shipment_nbr', sh,
        'orig_load_nbr', (select l.load_nbr from load_shipments ls join loads l on l.id = ls.load_id
                           where ls.env = p_env and ls.shipment_nbr = sh limit 1),
        'queued', (select jsonb_build_object('id', q.id, 'status', q.status) from invoice_resends q
                    where q.env = p_env and q.invoice_ref = inv.reference_number and q.status in ('queued', 'loaded')));
  return r;
end $$;

create function public.dispatch_resend_add(p_env text, p_invoice text, p_reason text) returns bigint
language plpgsql security definer set search_path = public as $$
declare f jsonb; nid bigint;
begin
  perform _resend_entry_require();
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'Say why it is being resent'; end if;
  f := dispatch_resend_lookup(p_env, p_invoice);
  if not (f->>'found')::boolean then raise exception 'Invoice % not found', p_invoice; end if;
  if jsonb_typeof(f->'queued') = 'object' then raise exception 'Invoice % is already queued for resend', p_invoice; end if;
  insert into invoice_resends (env, invoice_ref, shipment_nbr, customer_id, customer_name, invoice_amount, reason,
                               orig_load_nbr, requested_name)
  values (p_env, f->>'invoice_ref', f->>'shipment_nbr', f->>'customer_id', f->>'customer_name',
          nullif(f->>'invoice_amount', '')::numeric, btrim(p_reason), f->>'orig_load_nbr', dispatch_actor_name())
  returning id into nid;
  return nid;
end $$;

-- Queued only. Once on a load, the coordinator takes it off first.
create function public.dispatch_resend_cancel(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _resend_entry_require();
  update invoice_resends set status = 'cancelled' where id = p_id and status = 'queued';
  if not found then raise exception 'Only a queued resend can be cancelled (take it off its load first)'; end if;
end $$;

-- Coordinator: add queued resends to a draft load.
create function public.dispatch_resend_assign(p_ids bigint[], p_load bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l loads; n int;
begin
  perform _dispatch_require('batcher');
  l := _dispatch_lock(p_load, array['draft']);
  update invoice_resends set status = 'loaded', load_id = l.id, loaded_by_name = dispatch_actor_name(), loaded_at = now()
   where id = any (p_ids) and status = 'queued' and env = l.env;
  get diagnostics n = row_count;
  if n <> coalesce(array_length(p_ids, 1), 0) then raise exception 'Some of those resends are no longer queued'; end if;
  perform _dispatch_log(l, 'move', 'Added resend invoices',
    jsonb_build_object('resends', (select jsonb_agg(invoice_ref) from invoice_resends where id = any (p_ids))));
end $$;

-- Coordinator: take resends off a draft load (back to the queue).
create function public.dispatch_resend_unassign(p_ids bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare lid bigint; l loads;
begin
  perform _dispatch_require('batcher');
  for lid in select distinct load_id from invoice_resends where id = any (p_ids) and status = 'loaded' loop
    l := _dispatch_lock(lid, array['draft']);
    update invoice_resends set status = 'queued', load_id = null, loaded_by_name = null, loaded_at = null
     where id = any (p_ids) and load_id = lid;
    perform _dispatch_log(l, 'move', 'Removed resend invoices', jsonb_build_object('resends', p_ids));
  end loop;
end $$;

revoke all on function public._resend_load_deleted() from public, anon, authenticated;
revoke all on function public._resend_entry_require() from public, anon, authenticated;
revoke all on function public.dispatch_resend_lookup(text, text) from public, anon;
revoke all on function public.dispatch_resend_add(text, text, text) from public, anon;
revoke all on function public.dispatch_resend_cancel(bigint) from public, anon;
revoke all on function public.dispatch_resend_assign(bigint[], bigint) from public, anon;
revoke all on function public.dispatch_resend_unassign(bigint[]) from public, anon;
grant execute on function public.dispatch_resend_lookup(text, text) to authenticated;
grant execute on function public.dispatch_resend_add(text, text, text) to authenticated;
grant execute on function public.dispatch_resend_cancel(bigint) to authenticated;
grant execute on function public.dispatch_resend_assign(bigint[], bigint) to authenticated;
grant execute on function public.dispatch_resend_unassign(bigint[]) to authenticated;

-- Rollback:
--   drop trigger resend_load_deleted on public.loads;
--   drop function public._resend_load_deleted(), public._resend_entry_require(), public.dispatch_resend_lookup(text, text),
--     public.dispatch_resend_add(text, text, text), public.dispatch_resend_cancel(bigint),
--     public.dispatch_resend_assign(bigint[], bigint), public.dispatch_resend_unassign(bigint[]);
--   drop table public.invoice_resends;
