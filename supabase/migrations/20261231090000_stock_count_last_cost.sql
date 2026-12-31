-- Stock count: where an item has no average cost, value it at last cost instead.
-- The figures are loaded into sc_last_cost by hand and are never committed. A trigger applies
-- them, so they survive a new stock snapshot (which reloads sc_items from stock_items_raw).
create table public.sc_last_cost (
  inventory_id text primary key,
  last_cost    numeric not null check (last_cost > 0)
);
alter table public.sc_last_cost enable row level security;
revoke all on public.sc_last_cost from anon, authenticated;

create function public._sc_cost_fallback() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.avg_cost, 0) = 0 then
    new.avg_cost := coalesce((select last_cost from sc_last_cost where inventory_id = new.inventory_id), 0);
  end if;
  return new;
end $$;
revoke all on function public._sc_cost_fallback() from public, anon, authenticated;

create trigger sc_items_cost_fallback before insert or update on public.sc_items
for each row execute function public._sc_cost_fallback();
