// Made-up data for Invoicing, Exceptions and Transfers. Every name and number is invented.
(function () {
  const F = window.FAKE;
  const { tables: T, rpcs: R, functions: Fn, at, nowIso, today, ddmm, customers: C, items: I } = F;
  const pad = n => String(n).padStart(2, '0');
  const add = (name, rows) => { (T[name] = T[name] || []).push(...rows); };
  const PAGE = /Invoicing/.test(document.title) ? 'inv' : /Exceptions/.test(document.title) ? 'exc' : /Transfer/.test(document.title) ? 'tr' : '';

  // Resend queue (also read by the coordinator screens, so kept small).
  add('invoice_resends', [
    ['1059201', 0, 4200 * 31, 'Customer closed when the truck got there', 'queued', null, -90],
    ['1059177', 5, 4200 * 12, 'Returned undelivered: receiving clerk had left for the day and nobody else could sign', 'queued', null, -1500],
    ['1059150', 6, 4200 * 54, 'Left off the truck', 'loaded', 1, -1800],
    ['1059122', 10, 4200 * 8, 'Damaged case, whole invoice brought back', 'loaded', 2, -2900],
  ].map(([ref, c, amt, reason, status, load_id, mins], i) => ({ id: i + 1, env: 'live', invoice_ref: ref, shipment_nbr: 'DEMO4' + (9000 + i), customer_id: C[c][0], customer_name: C[c][1],
    invoice_amount: amt, reason, status, load_id, orig_load_nbr: i === 1 ? null : 'L-0101-AM-0' + (i + 1), requested_name: i % 2 ? 'Alexandria Placeholder-Fitzgerald' : 'Sam Sample', requested_at: at(mins) })));
  if (!PAGE) return;

  // fake.js has no .is() / .not(); add them for these screens.
  const make = window.supabase.createClient;
  window.supabase.createClient = (...a) => {
    const c = make(...a), from = c.from;
    c.from = name => {
      const q = from(name);
      if (!q.is) {
        const preds = [], then = q.then;
        q.is = (col, v) => { preds.push(r => (r[col] ?? null) === v); return q; };
        q.not = (col, op, v) => { preds.push(r => (r[col] ?? null) !== v); return q; };
        q.then = (ok, bad) => then(res => ({ ...res, data: res.data.filter(r => preds.every(p => p(r))) })).then(ok, bad);
      }
      return q;
    };
    return c;
  };
  const find = q => I.filter(i => (i[0] + ' ' + i[1]).toLowerCase().includes(String(q || '').toLowerCase().trim().split(/\s+/)[0]))
    .map(i => ({ inventory_id: i[0], description: i[1], uom: i[2] }));
  R.sub_item_search = a => find(a.p_q);

  if (PAGE === 'exc') {
    const loadResult = () => ({ kind: 'load', load: { load_nbr: `L-${ddmm}-AM-01`, status: 'done', load_date: today, ship_via: 'DEMO TRK A', contractor: 'Demo Trucker A', truck_type: '10 Ton' },
      invoices: [2, 4, 5, 7, 8].map((c, i) => ({ invoice_ref: i === 3 ? null : String(1059300 + i), customer_id: C[c][0], customer_name: C[c][1], shipment_nbr: 'DEMO' + (60100 + i), invoice_amount: i === 3 ? null : 38500 + i * 91230, queued_status: i === 4 ? 'queued' : null })) });
    R.dispatch_resend_find = a => {
      const q = a.p_q.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (/^\d{6,8}$/.test(q)) return { kind: 'invoice', invoice_ref: q, customer_id: C[5][0], customer_name: C[5][1], invoice_amount: 184250, shipment_nbr: 'DEMO60200', orig_load_nbr: `L-${ddmm}-PM-02` };
      return /(am|pm)/.test(q) ? loadResult() : { kind: 'none' };
    };
    R.dispatch_resend_add_many = a => { a.p_invoices.forEach(ref => T.invoice_resends.unshift({ id: T.invoice_resends.length + 10, env: 'live', invoice_ref: ref, customer_name: C[5][1], reason: a.p_reason, status: 'queued', requested_name: 'Sam Sample', requested_at: nowIso() })); return a.p_invoices.length; };
    R.dispatch_resend_delivered = a => { T.invoice_resends.find(r => r.id === a.p_id).status = 'delivered'; };
    R.dispatch_resend_cancel = a => { T.invoice_resends.find(r => r.id === a.p_id).status = 'cancelled'; };
    return;
  }

  if (PAGE === 'tr') {
    const stock = [ // demand, on hand 71, on hand Ashenheim, other warehouses, per pallet
      [420, 30, 900, 120, 60], [180, 0, 75, 0, 60], [96, 12, 0, 340, 48], [64, 4, 0, 0, 40], [250, 40, 1200, 0, 50],
      [72, 0, 500, 15, 0], [36, 2, 410, 0, 24], [140, 20, 0, 0, 0], [88, 8, 260, 0, 56], [1250, 110, 3400, 800, 75]];
    const base = I.map((it, i) => {
      const [demand, h71, ash, other, cp] = stock[i], need = demand - h71;
      return { inventory_id: it[0], description: i === 4 ? it[1] + ' Lemon Fresh Value Pack (promotional sleeve)' : it[1], orders: 2 + i, demand, on_hand_71: h71, on_hand_ash: ash,
        bumped: need, suggested: Math.ceil(need * 1.1), cases_per_pallet: cp, in_transit: i === 6 ? `TR-${ddmm}-01` : null, far_orders: i === 8 ? 2 : 0 };
    });
    const otherOf = id => { const i = I.findIndex(x => x[0] === id); return i < 0 ? 0 : stock[i][3]; };
    const list = (id, nbr, status, mins, extra) => ({ id, env: 'live', list_nbr: nbr, status, built_at: at(mins), built_name: 'Sam Sample', cutoff_from: at(mins - 1440), cutoff_to: at(mins - 5), extra_pct: 10, horizon_hours: 48, ...extra });
    T.transfer_lists = [
      list(3, `TR-${ddmm}-01`, 'sent', -300, { sent_at: at(-280), sent_name: 'Sam Sample', note: 'Two trips expected: send the juice and corned beef first please', acu_state: 'failed', acu_error: 'Acumatica did not answer in time (sample message for the preview)' }),
      list(2, 'TR-0101-02', 'received', -1700, { sent_at: at(-1650), sent_name: 'Sam Sample', received_at: at(-900), received_name: 'Alexandria Placeholder-Fitzgerald', acu_state: 'created', acu_ref: 'TR000123', acu_name: 'Sam Sample' }),
      list(1, 'TR-0101-01', 'received', -3100, { sent_at: at(-3000), sent_name: 'Sam Sample', received_at: at(-2300), received_name: 'Pat Picker' }),
    ];
    const linesOf = id => base.slice(0, id === 1 ? 6 : 10).map((r, i) => ({ ...r, list_id: id, section: i === 9 ? 'manual' : 'computed', included: ![3, 7].includes(i), send_qty: i === 1 ? 150 : r.suggested }));
    const ordersOf = id => Array.from({ length: 9 }, (_, i) => ({ list_id: id, order_nbr: 'DSO' + (8100 + i), customer_name: C[(i * 5) % C.length][1], created_on: at(-600 - i * 70), sched_shipment: today, counted: i !== 7, far_dated: i === 7 || i === 8, late: i === 2 }));
    T.transfer_lines = [1, 2, 3].flatMap(linesOf);
    T.transfer_list_orders = [1, 2, 3].flatMap(ordersOf);
    R.dispatch_so_synced_at = () => at(-24);
    R.dispatch_transfer_window = a => ({ from: at(-600), to: at(-24), since: `TR-${ddmm}-01`, orders: 31, far_orders: 3,
      far_list: [0, 3, 5].map(i => ({ order_nbr: 'DSO' + (8300 + i), customer: C[i][1], ship_on: today })), late_orders: 2,
      late_list: [7, 10].map(i => ({ order_nbr: 'DSO' + (8400 + i), customer: C[i][1], created_on: at(-700) })) });
    R.dispatch_transfer_preview = () => base.map(r => ({ ...r }));
    R.dispatch_transfer_stock_other = a => a.p_ids.map(id => ({ inventory_id: id, on_hand_other: otherOf(id) }));
    R.dispatch_transfer_item_info = a => base.filter(r => r.inventory_id === a.p_inventory_id);
    R.dispatch_transfer_build = a => {
      const id = T.transfer_lists.length + 1;
      T.transfer_lists.unshift(list(id, `TR-${ddmm}-${pad(id - 2)}`, 'draft', 0, {}));
      a.p_lines.forEach(l => T.transfer_lines.push({ ...base.find(r => r.inventory_id === l.inventory_id), ...l, list_id: id, section: l.manual ? 'manual' : 'computed' }));
      T.transfer_list_orders.push(...ordersOf(id));
      return id;
    };
    R.dispatch_transfer_line_set = a => { const x = T.transfer_lines.find(l => l.list_id === a.p_list_id && l.inventory_id === a.p_inventory_id); Object.assign(x, { send_qty: a.p_send_qty, included: a.p_included }); };
    R.dispatch_transfer_add_item = a => { T.transfer_lines.push({ ...base.find(r => r.inventory_id === a.p_inventory_id), list_id: a.p_list_id, section: 'manual', included: true, send_qty: a.p_qty }); };
    R.dispatch_transfer_action = a => {
      const i = T.transfer_lists.findIndex(l => l.id === a.p_list_id);
      if (a.p_action === 'delete') { T.transfer_lists.splice(i, 1); return; }
      Object.assign(T.transfer_lists[i], a.p_action === 'send' ? { status: 'sent', sent_at: nowIso(), sent_name: 'Sam Sample' } : { status: 'received', received_at: nowIso(), received_name: 'Sam Sample' });
    };
    Fn['acu-transfer-write'] = b => { Object.assign(T.transfer_lists.find(l => l.id === b.list_id), { acu_state: 'created', acu_ref: 'TR000124', acu_name: 'Sam Sample' }); return { ok: true, ref: 'TR000124' }; };
    return;
  }

  // ---------------- Invoicing ----------------
  const picks = [], checkItems = [], gone = [], invNo = new Map(), odates = new Map();
  let nextId = 900, nextShip = 70000;
  function invLoad(seq, wave, status, custs, extra) {
    const id = nextId++;
    const load = { id, env: 'live', load_nbr: `L-${ddmm}-${wave}-${pad(seq)}`, load_date: today, wave, seq, status: 'done', truck_type: seq % 2 ? '10 Ton' : '5 Ton',
      ship_via: 'DEMO TRK ' + 'ABCD'[seq % 4], contractor: 'Demo Trucker ' + 'ABCD'[seq % 4], pickup_at: at(seq * 40 - 100), bay_arrived_at: seq === 1 ? at(-35) : null, bay_left_at: null,
      check_status: status, checker_done_at: at(-60), closed_at: null, confirm_requested_at: null, ...extra };
    F.loads.push(load);
    const ships = custs.map((c, k) => {
      const nbr = 'DEMO' + nextShip++, order = 'DSO' + (nextShip - 60000);
      const lines = [0, 1].map(j => { const it = I[(c + j * 3) % I.length], n = 6 + ((c * 3 + j * 5) % 14); return { env: 'live', shipment_nbr: nbr, line_nbr: j + 1, inventory_id: it[0], description: it[1], uom: it[2], area: it[3], ordered_qty: n, shipped_qty: n, line_value: n * 3450 }; });
      F.lines.push(...lines);
      const ship = { shipment_nbr: nbr, status: status === 'confirmed' ? 'Confirmed' : 'Open', operation: 'Issue', order_type: 'SO', shipment_date: today, customer_id: C[c][0], customer_name: C[c][1], shipping_zone: C[c][2],
        ship_via: load.ship_via, shipped_volume: 40, shipped_qty: lines[0].shipped_qty + lines[1].shipped_qty, shipment_value: (lines[0].line_value + lines[1].line_value), order_nbr: order, created_on: at(-2000), synced_at: at(-3) };
      F.shipments.push(ship);
      odates.set(order, today.slice(0, 8) + pad(1 + k));
      F.loadShips.push({ load_id: id, shipment_nbr: nbr, env: 'live', loads: load, check_result: status === 'partial' ? (k === 0 ? 'failed' : 'applied') : status === 'confirming' && k === 0 ? 'applied' : null,
        check_detail: status === 'partial' && k === 0 ? 'Acumatica did not answer in time (sample)' : null });
      return { ship, lines };
    });
    const by = new Map();
    ships.forEach(s => s.lines.forEach(l => { const p = by.get(l.inventory_id) || { load_id: id, inventory_id: l.inventory_id, description: l.description, uom: l.uom, area: l.area, required: 0 }; p.required += l.shipped_qty; by.set(l.inventory_id, p); }));
    picks.push(...by.values());
    return { load, ships, by };
  }
  // Waiting to be confirmed: one with shortages, one part confirmed, one running, one with a deleted shipment.
  const short = invLoad(1, 'AM', 'checking', [5, 4, 8], {});
  const first = [...short.by.values()][0], second = [...short.by.values()][1];
  checkItems.push({ load_id: short.load.id, inventory_id: first.inventory_id, checked_qty: first.required - 4, sub_needed: true, sub_note: 'Only the lemon one on the shelf' },
    { load_id: short.load.id, inventory_id: second.inventory_id, checked_qty: second.required - 1 });
  invLoad(2, 'AM', 'partial', [6, 7], {});
  invLoad(3, 'AM', 'confirming', [9, 11, 0], { confirm_requested_at: at(-2) });
  const del = invLoad(4, 'PM', 'checking', [1, 2], {});
  gone.push({ load_id: del.load.id, shipment_nbr: 'DEMO70999', order_nbr: 'DSO7999', customer_name: C[10][1], touched: true, lines: [{ inventory_id: I[8][0], description: I[8][1], uom: 'CASE', qty: 6 }] });

  // Confirmed, waiting to be invoiced.
  const ready = [invLoad(5, 'AM', 'confirmed', [0, 5, 4, 3], {}), invLoad(6, 'PM', 'confirmed', [10, 8, 11], {})];
  const si = (nbr, state, detail, mins) => ({ env: 'live', shipment_nbr: nbr, state, detail: detail || null, updated_at: at(mins), finished_at: at(mins) });
  const invoicing = [
    si(ready[0].ships[1].ship.shipment_nbr, 'failed', 'Customer is on credit hold in Acumatica (sample)', -20),
    si(ready[1].ships[0].ship.shipment_nbr, 'refused', 'Already has an invoice', -30),
    si(ready[1].ships[2].ship.shipment_nbr, 'queued', null, -1),
  ];
  // Prepared, waiting to be printed.
  const printed = [invLoad(7, 'AM', 'confirmed', [1, 5, 9], {}), invLoad(8, 'AM', 'confirmed', [10, 2], {})];
  const prints = [], marks = [];
  printed.forEach((p, i) => p.ships.forEach((s, k) => {
    s.ship.status = 'Completed';
    invoicing.push(si(s.ship.shipment_nbr, 'done', null, -120 - i * 60 - k));
    invNo.set(s.ship.shipment_nbr, String(1059400 + invNo.size));
    if (i === 1 && k === 0) prints.push({ id: 1, env: 'live', shipment_nbr: s.ship.shipment_nbr, print_no: 2, printed_at: at(-50), printed_name: 'Alexandria Placeholder-Fitzgerald', voided_at: null });
  }));
  T.shipment_invoicing = invoicing; T.invoice_prints = prints; T.invoice_load_marks = marks;

  // Substitutions the checker flagged.
  const ctx = ships => ships.map((s, k) => ({ customer: s.ship.customer_name, customer_id: s.ship.customer_id, order_type: 'SO', order_nbr: s.ship.order_nbr, order_line: k + 1, shipment: s.ship.shipment_nbr, qty: s.lines[0].shipped_qty }));
  const subRow = (load, p, note, lines) => ({ load_id: load.id, inventory_id: p.inventory_id, checked_qty: Math.max(0, p.required - 4), sub_needed: true, sub_resolved_at: null, sub_note: note, sub_by_name: 'Casey Checker', sub_at: at(-55),
    sub_context: { description: p.description, uom: p.uom, required: p.required, lines }, 'loads.env': 'live', 'loads.checker_done_at': load.checker_done_at, loads: load });
  T.check_items = [subRow(short.load, first, 'Only the lemon one on the shelf', ctx(short.ships.slice(0, 2))),
    subRow(ready[0].load, [...ready[0].by.values()][0], null, ctx(ready[0].ships.slice(0, 1)))];
  T.substitutions = [];

  const prevBundle = R.dispatch_pick_bundle;
  R.dispatch_pick_bundle = a => a.p_load_ids.some(id => id >= 900)
    ? { picks: picks.filter(p => a.p_load_ids.includes(p.load_id)), items: checkItems.filter(x => a.p_load_ids.includes(x.load_id)), checks: [], gone, done: [], staged: [], customers: [] }
    : prevBundle(a);
  R.dispatch_order_dates = a => a.p_orders.map(o => ({ order_nbr: o, order_date: odates.get(o) || today }));
  R.invoice_print_for_shipments = a => a.p_items.filter(x => invNo.has(x.shipment_nbr)).map(x => ({ shipment_nbr: x.shipment_nbr, reference_number: invNo.get(x.shipment_nbr) }));
  R.invoice_print_fetch = a => a.p_refs.map(ref => {
    const nbr = [...invNo].find(([, r]) => r === ref)?.[0] || F.shipments.at(-1).shipment_nbr;
    const s = F.shipments.find(x => x.shipment_nbr === nbr);
    const lines = F.lines.filter(l => l.shipment_nbr === nbr).map((l, i) => ({ n: i + 1, item: l.inventory_id, descr: l.description, qty: l.shipped_qty, uom: l.uom, unit_price: 3450, amount: l.line_value, tax_cat: 'NONTAXABLE' }));
    const total = lines.reduce((t, l) => t + l.amount, 0);
    return { ref, shipment_nbr: nbr, date: today, due_date: today, customer_id: s.customer_id, so_number: s.order_nbr, ship_via: s.ship_via, bill: { name: s.customer_name, lines: ['Sample address'] }, ship: { name: s.customer_name, lines: ['Sample address'] }, lines, sales_total: total, tax_total: 0, discount_total: 0, total };
  });
  R.invoice_print_record = a => a.p_items.map((x, i) => {
    const n = 1 + Math.max(0, ...prints.filter(p => p.shipment_nbr === x.shipment_nbr && !p.voided_at).map(p => p.print_no)), id = prints.length + 2 + i;
    prints.push({ id, env: 'live', shipment_nbr: x.shipment_nbr, print_no: n, printed_at: nowIso(), printed_name: 'Sam Sample', voided_at: null });
    return { id, shipment_nbr: x.shipment_nbr, print_no: n, reprint: n > 1 };
  });
  R.invoice_print_void = a => { prints.forEach(p => { if (a.p_ids.includes(p.id)) p.voided_at = nowIso(); }); };
  R.invoice_load_mark_printed = a => { const i = marks.findIndex(m => m.load_id === a.p_load_id); if (i >= 0) marks.splice(i, 1); if (a.p_marked) marks.push({ env: 'live', load_id: a.p_load_id }); };
  R.dispatch_sub_resolve = a => { const c = T.check_items.find(x => x.load_id === a.p_load_id && x.inventory_id === a.p_inventory_id); if (c) c.sub_resolved_at = a.p_resolved ? nowIso() : null; };
  Fn['sync-invoice-print'] = () => ({ success: true, not_found: [] });
  Fn['dispatch-orders'] = () => ({ ok: true, files: [], attached: 0 });
  Fn['dispatch-sub'] = () => ({ ok: false, error: 'Preview only: nothing is created' });
  const acu = Fn['dispatch-acu'];
  Fn['dispatch-acu'] = b => {
    if (b.action === 'invoice_request') { b.shipments.forEach(n => invoicing.push(si(n, 'queued', null, 0))); return { ok: true, queued: b.shipments.length, skipped: 0 }; }
    if (b.action === 'check_confirm') { const l = F.loads.find(x => x.id === b.load_id); Object.assign(l, { check_status: 'confirming', confirm_requested_at: nowIso() }); return { ok: true }; }
    return acu && acu(b);
  };
})();
