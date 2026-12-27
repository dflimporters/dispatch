// Made-up data for SKU capture.
(function () {
  const { rpcs, at, nowIso } = window.FAKE;
  const cube = (l, w, h) => l * w * h / 1728;
  const names = ['Sample Crackers Original 12 x 200g', 'Sample Crackers Wheat 12 x 200g', 'Demo Orange Juice 24 x 250ml', 'Demo Fruit Punch 12 x 1L',
    'Example Dish Liquid 12 x 500ml', 'Example Laundry Powder 20 x 400g', 'Mock Toilet Tissue 4 roll x 12', 'Mock Paper Towel 2 roll x 12',
    'Placeholder Cooking Oil 12 x 1L', 'Placeholder Corned Beef 24 x 340g', 'Invented Family Size Breakfast Cereal with a Very Long Name 14 x 500g', 'Sample Baby Wipes 24 x 72'];
  const items = names.map((desc, i) => {
    const m = i % 4 === 2 ? { l: 14, w: 10.5, h: 9, cube: cube(14, 10.5, 9), by: 'Sam Sample', at: at(-200 - i * 30) } : null;
    return { id: 'SAM-' + (1001 + i), desc, key: i % 3 === 0, ash: i % 2 ? 40 + i * 7 : 0, m, codes: i % 3 === 1 ? [{ id: i + 1, code: '00000000' + (1000 + i), kind: 'case' }] : [] };
  });
  const find = id => items.find(x => x.id === id);
  Object.assign(rpcs, {
    sku_catalog: () => JSON.parse(JSON.stringify(items)),
    sku_save_measurement: a => { const x = find(a.p_inventory_id); if (x) x.m = { l: a.p_length, w: a.p_width, h: a.p_height, cube: cube(a.p_length, a.p_width, a.p_height), by: 'Sam Sample', at: nowIso() }; },
    sku_add_barcode: a => { const x = find(a.p_inventory_id); if (x) x.codes.push({ id: Date.now(), code: a.p_barcode, kind: a.p_kind }); },
    sku_remove_barcode: a => items.forEach(x => { x.codes = x.codes.filter(c => c.id !== a.p_id); }),
    sku_history: a => { const x = find(a.p_inventory_id); return x && x.m ? [x.m] : []; },
  });
})();
