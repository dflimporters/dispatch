// UI preview only: a stand-in for the Supabase library, with made-up data held in memory.
// Nothing here talks to any server. Every name, number and code below is invented.
(function () {
  const P = window.PREVIEW || { roles: ['batcher'] };
  const pad = n => String(n).padStart(2, '0');
  const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const nowIso = () => new Date().toISOString();
  const at = mins => new Date(Date.now() + mins * 60e3).toISOString();
  const ddmm = today.slice(8, 10) + today.slice(5, 7);

  const customers = [
    ['C001', 'Blue Harbour Mart', 'North Coast', '12 Sample Road, Port Example'],
    ['C002', 'Hillside Wholesale', 'North Coast', '4 Demo Lane, Port Example'],
    ['C003', 'Sunrise Mini Market', 'North Coast', '88 Placeholder Street, Bayview'],
    ['C004', 'Corner Pantry', 'Central', '3 Test Avenue, Midtown'],
    ['C005', 'Green Valley Supermarket', 'Central', '17 Mock Drive, Midtown'],
    ['C006', 'Lighthouse Pharmacy and Variety Store', 'Central', '9 Fiction Way, Old Mill'],
    ['C007', 'Riverbend Traders', 'South', '21 Invented Road, Southfield Demo'],
    ['C008', 'Palm Court Grocers', 'South', '5 Example Plaza, Southfield Demo'],
    ['C009', 'Two Rivers Cash and Carry', 'West', '40 Sample Boulevard, Westend'],
    ['C010', 'Mango Tree Shop', 'West', '2 Demo Crescent, Westend'],
    ['C011', 'Community Helpers Foundation', 'Central', '1 Kindness Road, Midtown'],
    ['C012', 'Cedar Point Stores', 'East', '66 Mock Street, Eastport Demo'],
  ];
  const items = [
    ['SAM-1001', 'Sample Crackers Original 12 x 200g', 'CASE', 1], ['SAM-1002', 'Sample Crackers Wheat 12 x 200g', 'CASE', 1],
    ['SAM-2001', 'Demo Orange Juice 24 x 250ml', 'CASE', 2], ['SAM-2002', 'Demo Fruit Punch 12 x 1L', 'CASE', 2],
    ['SAM-3001', 'Example Dish Liquid 12 x 500ml', 'CASE', 3], ['SAM-3002', 'Example Laundry Powder 20 x 400g', 'CASE', 3],
    ['SAM-4001', 'Mock Toilet Tissue 4 roll x 12', 'BALE', 4], ['SAM-4002', 'Mock Paper Towel 2 roll x 12', 'BALE', 4],
    ['SAM-5001', 'Placeholder Cooking Oil 12 x 1L', 'CASE', 5], ['SAM-5002', 'Placeholder Corned Beef 24 x 340g', 'CASE', 5],
  ];
  const shipments = [], lines = [];
  function ship(i, custIdx, opt) {
    const c = customers[custIdx], nbr = 'DEMO' + (50100 + i);
    let q = 0, v = 0, value = 0;
    for (let k = 0; k < 3 + (i % 3); k++) {
      const it = items[(i + k * 3) % items.length], n = 4 + ((i * 7 + k * 5) % 18);
      const short = k === 0 && i % 7 === 3 ? 2 : 0;
      lines.push({ env: 'live', shipment_nbr: nbr, line_nbr: k + 1, inventory_id: it[0], description: it[1], uom: it[2], area: it[3],
        ordered_qty: n + short, shipped_qty: n, line_value: n * 3450, location_id: 'DEMO-' + it[3] });
      q += n; v += n * 1.6; value += n * 3450;
    }
    shipments.push({ shipment_nbr: nbr, status: 'Open', operation: 'Issue', order_type: 'SO', shipment_date: today, customer_id: c[0], customer_name: c[1],
      shipping_zone: c[2], ship_via: null, shipped_volume: Math.round(v), shipped_qty: q, shipment_value: value,
      created_on: today + 'T07:30:00-05:00', order_nbr: 'DSO' + (7000 + i), synced_at: at(-3), ...opt });
    return nbr;
  }
  const loads = [], loadShips = [], events = [];
  function load(seq, wave, status, via, custs, extra) {
    const id = loads.length + 1;
    loads.push({ id, env: 'live', load_nbr: `L-${ddmm}-${wave}-${pad(seq)}`, load_date: today, wave, seq, status, truck_type: '5 Ton',
      ship_via: via, contractor: via ? 'Demo Trucker ' + via.slice(-1) : null, notes: null, created_at: at(-240 + id * 5), updated_at: at(-30),
      pickup_at: null, confirmed_at: via ? at(-60) : null, ...extra });
    custs.forEach((c, k) => {
      const nbr = ship(id * 10 + k, c);
      loadShips.push({ load_id: id, shipment_nbr: nbr, env: 'live', result: ['done', 'partial'].includes(status) ? (status === 'partial' && k === 0 ? 'failed' : 'applied') : null,
        result_detail: status === 'partial' && k === 0 ? 'Acumatica did not answer (sample)' : null });
    });
    events.push({ load_id: id, kind: 'create', actor_name: 'Sam Sample', created_at: at(-200) });
  }
  load(1, 'AM', 'done', 'DEMO TRK A', [0, 1, 2, 3], { pickup_at: at(75) });
  load(2, 'AM', 'done', 'DEMO TRK B', [4, 5, 6], { pickup_at: at(-25) });
  load(3, 'AM', 'ready', null, [7, 8], { notes: 'Call before 10 (sample note)' });
  load(4, 'PM', 'draft', null, [9, 11], {});
  load(5, 'PM', 'partial', 'DEMO TRK C', [2, 4], { pickup_at: at(260) });
  [0, 1, 3, 4, 6, 7, 8, 9, 10, 11, 5, 2].forEach((c, i) => ship(200 + i, c, i % 5 === 4 ? { created_on: today + 'T11:00:00-05:00' } : {}));

  const pickLines = [], pickDone = [], staged = [], checks = [];
  function pickRows(id) {
    const m = new Map();
    loadShips.filter(x => x.load_id === id).forEach(x => lines.filter(l => l.shipment_nbr === x.shipment_nbr).forEach(l => {
      let r = m.get(l.inventory_id);
      if (!r) m.set(l.inventory_id, r = { load_id: id, inventory_id: l.inventory_id, description: l.description, uom: l.uom, area: l.area, required: 0, ships: new Set(), cust: new Map(), picked_qty: null });
      const who = shipments.find(s => s.shipment_nbr === x.shipment_nbr).customer_name;
      r.required += l.shipped_qty; r.ships.add(x.shipment_nbr); r.cust.set(who, (r.cust.get(who) || 0) + l.shipped_qty);
    }));
    return [...m.values()];
  }
  loads.forEach(l => pickRows(l.id).forEach((r, i) => {
    r.shipments = r.ships.size;
    if (l.id === 1 && i % 3 !== 2) { r.picked_qty = i === 3 ? r.required - 2 : r.required; r.picker_name = 'Pat Picker'; r.picked_at = at(-20); }
    pickLines.push(r);
  }));

  // Sales orders still to be shipped. Zones use the codes the page groups into tabs.
  const orderZones = ['KINGSTON', 'KINGSTON', 'PORTMORE', 'SPANISHTOWN', 'MANDEVILLE', 'MOBAY', 'OCHORIOS', 'MAYPEN'];
  const orders = [], orderLines = [];
  for (let i = 0; i < 24; i++) {
    const c = customers[(i * 5) % customers.length];
    let q = 0, v = 0, total = 0, short = 0;
    for (let k = 0; k < 2 + (i % 3); k++) {
      const it = items[(i * 3 + k) % items.length], n = 3 + ((i * 5 + k * 7) % 20), oh = k === 0 && i % 6 === 2 ? n - 2 : n + 40;
      orderLines.push({ order_type: 'SO', order_nbr: 'DSO' + (8100 + i), line_nbr: k + 1, inventory_id: it[0], line_description: it[1], order_qty: n, open_qty: n, qty_on_hand_71: oh, qty_on_hand_ash: 200 });
      q += n; v += n * 1.6; total += n * 3450; if (n > oh) short++;
    }
    orders.push({ order_nbr: 'DSO' + (8100 + i), status: i % 9 === 4 ? 'Back Order' : i % 11 === 7 ? 'Credit Hold' : 'Open', order_date: today, sched_shipment: today,
      customer_id: c[0], customer_name: c[1], shipping_zone: orderZones[(i * 3) % orderZones.length], order_total: total, open_qty: q, open_volume: Math.round(v),
      short_lines: short, open_shipments: i % 10 === 5 ? 1 : 0, created_on: at(-60 - i * 190) });
  }

  const tables = {
    so_ordered_items: orderLines,
    shipments, shipments_test: shipments, shipment_lines: lines, loads, load_shipments: loadShips, load_events: events,
    invoice_resends: [],
    truck_types: [['Van', 120], ['5 Ton', 400], ['10 Ton', 800], ['12 Ton', 900]].map(([name, capacity_volume]) => ({ name, capacity_volume, active: true })),
  };

  // Just enough of the query builder: filters, order, range / limit.
  function from(name) {
    let rows = (tables[name] || []).slice();
    const same = name === 'shipments_test' || name === 'load_shipments' || name === 'loads';
    const test = (col, fn) => { rows = rows.filter(r => (col === 'env' && same) || r[col] === undefined && col === 'env' ? true : fn(r[col])); return q; };
    const q = {
      select: () => q, or: () => q, like: (c, p) => test(c, v => String(v).startsWith(p.replace(/%$/, ''))),
      eq: (c, x) => test(c, v => v === x), neq: (c, x) => test(c, v => v !== x), in: (c, xs) => test(c, v => xs.includes(v)),
      gte: (c, x) => test(c, v => v >= x), lte: (c, x) => test(c, v => v <= x), lt: (c, x) => test(c, v => v < x),
      order: (c, o) => { rows.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (o && o.ascending === false ? -1 : 1)); return q; },
      range: (a, b) => { rows = rows.slice(a, b + 1); return q; }, limit: n => { rows = rows.slice(0, n); return q; },
      then: (ok, bad) => Promise.resolve({ data: rows.map(r => ({ ...r })), error: null }).then(ok, bad),
    };
    return q;
  }

  const byId = id => loads.find(l => l.id === id);
  let nextSeq = 6;
  const rpcs = {
    dispatch_me: () => ({ name: 'Sam Sample', roles: P.roles }),
    dispatch_ship_via_ranked: () => ['A', 'B', 'C', 'D'].map((x, i) => ({ ship_via: 'DEMO TRK ' + x, description: 'Demo Trucker ' + x, ships: 90 - i * 17 })),
    dispatch_order_created: a => shipments.filter(s => a.p_nbrs.includes(s.order_nbr)).map(s => ({ order_nbr: s.order_nbr, created_on: at(s.created_on.includes('T11') ? -60 : -3 * 1440) })),
    dispatch_transfer_cycle: () => null,
    dispatch_sales_orders: a => orders.filter(o => a.p_statuses.includes(o.status)),
    dispatch_so_synced_at: () => at(-4),
    dispatch_search: a => {
      const q = String(a.p_q).toLowerCase(), out = [];
      loadShips.forEach(x => { const l = loads.find(y => y.id === x.load_id), s = shipments.find(y => y.shipment_nbr === x.shipment_nbr);
        if (!l || !s || !['done', 'partial'].includes(l.status)) return;
        const matched = [['load', l.load_nbr], ['shipment', s.shipment_nbr], ['order', s.order_nbr], ['customer', s.customer_name]].filter(([, v]) => String(v).toLowerCase().includes(q)).map(([k]) => k);
        if (matched.length) out.push({ load_id: l.id, load_nbr: l.load_nbr, load_date: l.load_date, ship_via: l.ship_via, closed_at: null, shipment_nbr: s.shipment_nbr, customer_name: s.customer_name, order_nbr: s.order_nbr, invoices: [], matched }); });
      return out;
    },
    dispatch_customer_kinds: () => [{ customer_id: 'C011', kind: 'donation' }],
    dispatch_customer_addresses: () => customers.map(c => ({ customer_id: c[0], address: c[3], city: '' })),
    dispatch_audit_active: () => [],
    dispatch_pick_bundle: a => ({
      picks: pickLines.filter(x => a.p_load_ids.includes(x.load_id)).map(({ ships, cust, ...r }) => ({ ...r })),
      done: pickDone, staged, gone: [], items: checks.filter(x => a.p_load_ids.includes(x.load_id)).map(x => ({ ...x })),
      customers: pickLines.filter(x => a.p_load_ids.includes(x.load_id)).map(x => ({ load_id: x.load_id, inventory_id: x.inventory_id, list: [...x.cust].map(([name, qty]) => ({ name, qty })) })),
    }),
    dispatch_pick_set: a => { const r = pickLines.find(x => x.load_id === a.p_load_id && x.inventory_id === a.p_inventory_id); if (r) { r.picked_qty = a.p_picked; r.picker_name = 'Sam Sample'; r.picked_at = nowIso(); } },
    dispatch_pick_area_done: a => { const i = pickDone.findIndex(d => d.load_id === a.p_load_id && d.area === a.p_area); if (i >= 0) pickDone.splice(i, 1); if (a.p_done) pickDone.push({ load_id: a.p_load_id, area: a.p_area }); },
    dispatch_stage_area: a => { const i = staged.findIndex(d => d.load_id === a.p_load_id && d.area === a.p_area); if (i >= 0) staged.splice(i, 1); if (a.p_staged) staged.push({ load_id: a.p_load_id, area: a.p_area }); },
    dispatch_check_item: a => { const i = checks.findIndex(x => x.load_id === a.p_load_id && x.inventory_id === a.p_inventory_id); const was = i >= 0 ? checks.splice(i, 1)[0] : {}; if (a.p_qty != null) checks.push({ ...was, load_id: a.p_load_id, inventory_id: a.p_inventory_id, checked_qty: a.p_qty, confirmed: a.p_confirmed, checker_name: a.p_checker || 'Sam Sample', checked_at: nowIso() }); },
    dispatch_check_sub: a => { const c = checks.find(x => x.load_id === a.p_load_id && x.inventory_id === a.p_inventory_id); if (c) Object.assign(c, { sub_needed: a.p_needed, sub_note: a.p_note }); },
    dispatch_check_finish: a => { byId(a.p_load_id).checker_done_at = nowIso(); },
    dispatch_check_reopen: a => { byId(a.p_load_id).checker_done_at = null; },
    dispatch_create_load: a => { const id = Math.max(...loads.map(l => l.id)) + 1; loads.push({ id, env: 'live', load_nbr: `L-${ddmm}-${a.p_wave}-${pad(nextSeq)}`, load_date: a.p_date, wave: a.p_wave, seq: nextSeq++, status: 'draft', truck_type: a.p_truck_type, created_at: nowIso(), updated_at: nowIso() }); a.p_shipments.forEach(n => loadShips.push({ load_id: id, shipment_nbr: n, env: 'live' })); return id; },
    dispatch_move_shipments: a => { a.p_shipments.forEach(n => { const i = loadShips.findIndex(x => x.shipment_nbr === n); if (i >= 0) loadShips.splice(i, 1); if (a.p_to) loadShips.push({ load_id: a.p_to, shipment_nbr: n, env: 'live' }); }); },
    dispatch_delete_load: a => { for (let i = loadShips.length - 1; i >= 0; i--) if (loadShips[i].load_id === a.p_id) loadShips.splice(i, 1); loads.splice(loads.findIndex(l => l.id === a.p_id), 1); },
    dispatch_load_action: a => { const l = byId(a.p_id); l.status = { send: 'ready', pull_back: 'draft', return: 'draft', unconfirm: 'ready' }[a.p_action] || l.status; if (a.p_action === 'return') l.returned_note = a.p_note; },
    dispatch_update_load: a => Object.assign(byId(a.p_id), { wave: a.p_wave, truck_type: a.p_truck_type, notes: a.p_notes }),
    dispatch_set_pickup: a => { byId(a.p_id).pickup_at = a.p_at; },
    dispatch_confirm_load: a => Object.assign(byId(a.p_id), { status: 'done', ship_via: a.p_ship_via, contractor: a.p_contractor, confirmed_at: nowIso() }),
  };
  function rpc(name, args) {
    const data = rpcs[name] ? rpcs[name](args || {}) : null;
    const res = { data: data === undefined ? null : data, error: null };
    const q = { order: () => q, range: (a, b) => { if (Array.isArray(res.data)) res.data = res.data.slice(a, b + 1); return q; }, then: (ok, bad) => Promise.resolve(res).then(ok, bad) };
    return q;
  }
  const channel = () => { const c = { on: () => c, subscribe: () => c }; return c; };
  // preview/data/*.js add to these: tables, rpcs (name -> fn(args)), functions (edge function name -> fn(body)).
  window.FAKE = { tables, rpcs, functions: {}, from, today, at, nowIso, ddmm, customers, items, shipments, lines, loads, loadShips, events, orders };
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'preview', user: { id: 'preview', email: 'sam.sample@example.com' } } } }), signOut: async () => {}, signInWithOAuth: async () => ({}) },
    from, rpc, channel, removeChannel() {}, functions: { invoke: async (name, o) => ({ data: (window.FAKE.functions[name] || (() => ({ ok: true })))((o && o.body) || {}), error: null }) },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }), createSignedUrls: async () => ({ data: [], error: null }) }) },
  }) };
  // The buttons that would call Acumatica just say yes.
  window.fetch = async (url, opts) => {
    const b = JSON.parse((opts && opts.body) || '{}');
    const fn = window.FAKE.functions[String(url).split('/functions/v1/')[1]];
    const own = fn && fn(b);
    if (own) return new Response(JSON.stringify(own), { status: 200 });
    const results = (b.orders || []).map(n => ({ order_nbr: n, state: b.action === 'ship_invoice' ? 'invoiced' : 'created', shipments: ['DEMO-NEW'], detail: 'Preview only' }));
    return new Response(JSON.stringify({ ok: true, success: true, upserted: shipments.length, lines: lines.length, results, files: [] }), { status: 200 });
  };
})();
