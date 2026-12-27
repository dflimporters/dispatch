-- SKU capture (measure.html): case barcodes and case dimensions in inches.
--
-- Additive only: two new tables and five new functions. Nothing existing changes, nothing is written
-- to Acumatica, and the item volume used by load building is NOT replaced.
--   Barcodes: anyone with a dispatch role. Removing one, and measurements: supervisor / manager / admin.
--   Every measurement is kept; the newest (by measured_at) is the current one.
--
-- Rollback: drop function public.sku_catalog(), public.sku_save_measurement(uuid,text,numeric,numeric,numeric,timestamptz),
--   public.sku_add_barcode(text,text,text,timestamptz), public.sku_remove_barcode(bigint), public.sku_history(text);
--   drop table public.sku_measurements, public.sku_barcodes;

create table public.sku_measurements (
  id            uuid primary key,          -- made on the device, so a resend is not a second entry
  inventory_id  text not null,
  length_in     numeric(7,3) not null check (length_in > 0 and length_in <= 240),
  width_in      numeric(7,3) not null check (width_in  > 0 and width_in  <= 240),
  height_in     numeric(7,3) not null check (height_in > 0 and height_in <= 240),
  cube_ft3      numeric generated always as (round(length_in * width_in * height_in / 1728, 4)) stored,
  measured_by   uuid not null,
  measured_name text,
  measured_at   timestamptz not null,
  received_at   timestamptz not null default now()
);
create index sku_measurements_item on public.sku_measurements (inventory_id, measured_at desc);

create table public.sku_barcodes (
  id            bigint generated always as identity primary key,
  barcode       text not null check (barcode <> ''),
  inventory_id  text not null,
  kind          text not null check (kind in ('case','unit')),
  captured_by   uuid not null,
  captured_name text,
  captured_at   timestamptz not null,
  removed_at    timestamptz,
  removed_by    text
);
create unique index sku_barcodes_live on public.sku_barcodes (upper(barcode)) where removed_at is null;
create index sku_barcodes_item on public.sku_barcodes (inventory_id) where removed_at is null;

alter table public.sku_measurements enable row level security;
alter table public.sku_barcodes enable row level security;
revoke all on public.sku_measurements, public.sku_barcodes from anon, authenticated;

-- Active or stocked items, plus anything already captured. One JSON value, so no row limit applies.
create function public.sku_catalog() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not dispatch_has_role() then raise exception 'Not allowed'; end if;
  return (
    with items as (
      select s.inventory_id,
             max(s.description) as description,
             bool_or(s.key_item = 'Yes') as key_item,
             bool_or(s.item_status in ('Active','No Sales')) as active,
             coalesce(sum(s.on_hand), 0) as on_hand,
             coalesce(sum(s.on_hand) filter (where s.warehouse = 'ASHENHIEM'), 0) as on_hand_ash
        from stock_items_raw s
       where s.inventory_id is not null
       group by s.inventory_id
    ), vols as (
      select distinct on (inventory_id) inventory_id, volume
        from so_ordered_items where volume > 0
       order by inventory_id, order_date desc nulls last
    ), m as (
      select distinct on (inventory_id) inventory_id, length_in, width_in, height_in, cube_ft3, measured_name, measured_at
        from sku_measurements
       order by inventory_id, measured_at desc, received_at desc
    ), b as (
      select inventory_id, jsonb_agg(jsonb_build_object('id', id, 'code', barcode, 'kind', kind) order by id) as codes
        from sku_barcodes where removed_at is null group by inventory_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.inventory_id, 'desc', coalesce(i.description, ''), 'key', coalesce(i.key_item, false),
             'ash', i.on_hand_ash, 'old', v.volume,
             'm', case when m.inventory_id is null then null else jsonb_build_object(
                    'l', m.length_in, 'w', m.width_in, 'h', m.height_in, 'cube', m.cube_ft3,
                    'by', m.measured_name, 'at', m.measured_at) end,
             'codes', coalesce(b.codes, '[]'::jsonb))), '[]'::jsonb)
      from items i
      left join vols v on v.inventory_id = i.inventory_id
      left join m on m.inventory_id = i.inventory_id
      left join b on b.inventory_id = i.inventory_id
     where i.active or i.on_hand > 0 or m.inventory_id is not null or b.inventory_id is not null
  );
end $$;

create function public.sku_save_measurement(p_id uuid, p_inventory_id text, p_length numeric, p_width numeric, p_height numeric, p_measured_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (dispatch_has_role('supervisor') or dispatch_has_role('manager') or dispatch_has_role('admin')) then
    raise exception 'Only a supervisor, manager or admin can record measurements';
  end if;
  if not exists (select 1 from stock_items_raw where inventory_id = p_inventory_id) then
    raise exception 'Unknown item %', p_inventory_id;
  end if;
  insert into sku_measurements (id, inventory_id, length_in, width_in, height_in, measured_by, measured_name, measured_at)
  values (p_id, p_inventory_id, p_length, p_width, p_height, auth.uid(), dispatch_actor_name(), least(coalesce(p_measured_at, now()), now()))
  on conflict (id) do nothing;
end $$;

create function public.sku_add_barcode(p_inventory_id text, p_barcode text, p_kind text, p_captured_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare v_code text := btrim(coalesce(p_barcode, '')); v_item text; v_kind text;
begin
  if not dispatch_has_role() then raise exception 'Not allowed'; end if;
  if v_code = '' or length(v_code) > 64 then raise exception 'That barcode is empty or too long'; end if;
  if not exists (select 1 from stock_items_raw where inventory_id = p_inventory_id) then
    raise exception 'Unknown item %', p_inventory_id;
  end if;
  select inventory_id, kind into v_item, v_kind from sku_barcodes where upper(barcode) = upper(v_code) and removed_at is null;
  if found then
    if v_item = p_inventory_id and v_kind = p_kind then return; end if;   -- already recorded
    raise exception 'Barcode % is already on item % (%)', v_code, v_item, v_kind;
  end if;
  insert into sku_barcodes (barcode, inventory_id, kind, captured_by, captured_name, captured_at)
  values (v_code, p_inventory_id, p_kind, auth.uid(), dispatch_actor_name(), least(coalesce(p_captured_at, now()), now()));
end $$;

create function public.sku_remove_barcode(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (dispatch_has_role('supervisor') or dispatch_has_role('manager') or dispatch_has_role('admin')) then
    raise exception 'Only a supervisor, manager or admin can remove a barcode';
  end if;
  update sku_barcodes set removed_at = now(), removed_by = dispatch_actor_name() where id = p_id and removed_at is null;
end $$;

create function public.sku_history(p_inventory_id text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not dispatch_has_role() then raise exception 'Not allowed'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('l', length_in, 'w', width_in, 'h', height_in, 'cube', cube_ft3,
                   'by', measured_name, 'at', measured_at) order by measured_at desc, received_at desc), '[]'::jsonb)
            from sku_measurements where inventory_id = p_inventory_id);
end $$;

revoke all on function public.sku_catalog(), public.sku_save_measurement(uuid,text,numeric,numeric,numeric,timestamptz),
  public.sku_add_barcode(text,text,text,timestamptz), public.sku_remove_barcode(bigint), public.sku_history(text) from public, anon;
grant execute on function public.sku_catalog(), public.sku_save_measurement(uuid,text,numeric,numeric,numeric,timestamptz),
  public.sku_add_barcode(text,text,text,timestamptz), public.sku_remove_barcode(bigint), public.sku_history(text) to authenticated;
