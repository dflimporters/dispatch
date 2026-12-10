-- 2026-12-10. Close out the ORIGINAL order line when a substitution is done (sales support supervisor's gap).
--
-- Until now the substitution made a new SO + shipment for the replacement item and never touched the original order.
-- The original line stayed open: a single-line order sat in Shipping until someone deleted the shipment by hand, then fell
-- back to Open (or the line went to Back Order) and could be shipped a second time.
--
-- dispatch-sub now runs a close-out after the substitute joins the load: the whole original line is closed whatever
-- quantity was substituted (a partial substitution does not leave the rest open); if it was the only line and nothing
-- shipped on it the whole original order is cancelled. It is tracked apart from the substitution's own state so a
-- close-out failure never un-does a finished substitution; run the same substitution again to retry it.
-- Rollback at the bottom.

alter table public.substitutions
  add column close_state  text not null default 'pending' check (close_state in ('pending', 'done', 'failed')),
  add column close_action text,          -- line_completed | order_cancelled | already_closed
  add column close_note   text,          -- what was done on the original order, or why it failed
  add column closed_at    timestamptz;

-- Substitutions that are done but whose original order was not closed: the list for the supervisor's team.
create view public.substitutions_unclosed with (security_invoker = on) as
  select s.id, s.env, s.load_id, l.load_nbr, s.customer_id, s.customer_name, s.orig_order_type, s.orig_order_nbr,
         s.orig_order_line, s.orig_shipment_nbr, s.source_inventory_id, s.sub_inventory_id, s.qty,
         s.new_order_nbr, s.new_shipment_nbr, s.close_state, s.close_note, s.created_at
    from public.substitutions s join public.loads l on l.id = s.load_id
   where s.state = 'done' and s.close_state <> 'done';
grant select on public.substitutions_unclosed to authenticated;

-- Rollback:
-- drop view public.substitutions_unclosed;
-- alter table public.substitutions drop column close_state, drop column close_action, drop column close_note, drop column closed_at;
