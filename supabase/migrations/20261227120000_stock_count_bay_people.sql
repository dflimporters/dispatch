-- Stock count: who counted each bay, per count number, for the desk's grid.
create function public.sc_bay_people(p_event bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _sc_need_desk();
  return (select coalesce(jsonb_agg(jsonb_build_array(bay_id, n, people)), '[]'::jsonb) from (
    select r.bay_id, r.n, jsonb_agg(distinct p) people
      from sc_entries e join sc_rounds r on r.id = e.round_id join sc_bays b on b.id = r.bay_id
      join sc_sites s on s.id = b.site_id, unnest(e.people) p
     where s.event_id = p_event and e.voided_at is null and not e.held
     group by r.bay_id, r.n) x);
end $$;
revoke all on function public.sc_bay_people(bigint) from public, anon, authenticated;
grant execute on function public.sc_bay_people(bigint) to authenticated;
