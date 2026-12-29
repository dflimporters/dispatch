-- A bay that was opened and backed out of with nothing counted goes back to where it was.
-- A count is only "in progress" while a device is still in it, or it holds a figure.

create or replace function public._sc_next_n(p_bay bigint) returns int
language plpgsql stable security definer set search_path = public as $$
declare o int; m int;
begin
  select min(n) into o from sc_rounds r where r.bay_id = p_bay and r.submitted_at is null
     and (exists (select 1 from sc_round_devices d where d.round_id = r.id and not d.held and d.left_at is null)
       or exists (select 1 from sc_entries e where e.round_id = r.id and e.voided_at is null and not e.held));
  if o is not null then return o; end if;
  select coalesce(max(n), 0) into m from sc_rounds where bay_id = p_bay and submitted_at is not null;
  if m = 0 then return 1; end if;
  if m < _sc_required(p_bay) then return m + 1; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status in ('recount','supervisor')) then return m + 1; end if;
  return null;
end $$;

create or replace function public._sc_bay_status(p_bay bigint) returns text
language plpgsql stable security definer set search_path = public as $$
declare b sc_bays; nx int; m int; o boolean;
begin
  select * into b from sc_bays where id = p_bay;
  if b.closed_at is not null then return 'closed'; end if;
  nx := _sc_next_n(p_bay);
  select coalesce(max(n), 0) into m from sc_rounds where bay_id = p_bay and submitted_at is not null;
  select exists (select 1 from sc_rounds r where r.bay_id = p_bay and r.submitted_at is null and r.n = nx
     and (exists (select 1 from sc_round_devices d where d.round_id = r.id and not d.held and d.left_at is null)
       or exists (select 1 from sc_entries e where e.round_id = r.id and e.voided_at is null and not e.held))) into o;
  if o then return 'counting'; end if;
  if m = 0 then return 'not_started'; end if;
  if m < _sc_required(p_bay) then return 'ready'; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status = 'supervisor') then return 'supervisor'; end if;
  if exists (select 1 from sc_lines where bay_id = p_bay and status = 'recount') then return 'recount'; end if;
  return 'done';
end $$;
