-- psql -v ON_ERROR_STOP=1 on an empty scratch database: stub, then the migration, then this file.
\set QUIET 1
set role authenticated;
select set_config('t.uid','00000000-0000-0000-0000-000000000002',false) \g /dev/null
select sku_add_barcode('1001',' 1001 ','case', now());
select sku_add_barcode('1001','1001','case', now());          -- repeat is harmless
do $$ begin perform sku_add_barcode('1002','1001','case', now()); raise 'FAIL duplicate barcode accepted';
  exception when others then if sqlerrm not like '%already on item%' then raise; end if; end $$;
do $$ begin perform sku_save_measurement(gen_random_uuid(),'1001',1,1,1,now()); raise 'FAIL picker measured';
  exception when others then if sqlerrm not like 'Only a supervisor%' then raise; end if; end $$;
do $$ begin perform 1 from sku_measurements; raise 'FAIL table readable';
  exception when insufficient_privilege then null; end $$;
select set_config('t.uid','00000000-0000-0000-0000-000000000001',false) \g /dev/null
select sku_save_measurement('11111111-1111-1111-1111-111111111111','1001',12,12,12, now() - interval '1 day');
select sku_save_measurement('11111111-1111-1111-1111-111111111111','1001',12,12,12, now());   -- resend, ignored
select sku_save_measurement('22222222-2222-2222-2222-222222222222','1001',24,12,12, now());
do $$ declare c jsonb := sku_catalog(); i jsonb; begin
  select x into i from jsonb_array_elements(c) x where x->>'id' = '1001';
  assert jsonb_array_length(c) = 2, 'inactive item with no stock is left out';
  assert (i->'m'->>'cube')::numeric = 2, 'newest measurement wins';
  assert (i->>'old')::numeric = 2 and (i->>'ash')::numeric = 4 and (i->>'key')::boolean, 'item details';
  assert jsonb_array_length(i->'codes') = 1, 'one barcode';
  assert jsonb_array_length(sku_history('1001')) = 2, 'history kept, resend not doubled';
  perform sku_remove_barcode(((i->'codes'->0)->>'id')::bigint);
  perform sku_add_barcode('1002','1001','case', now());        -- free again once removed
end $$;
select set_config('t.uid','00000000-0000-0000-0000-000000000003',false) \g /dev/null
do $$ begin perform sku_catalog(); raise 'FAIL projects role read the catalogue';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end $$;
reset role;
\echo ALL SKU CAPTURE TESTS PASSED
