// Invented data for Control Tower, Load sheets, Security check, Contacts and Returns.
// Every name, number and code here is made up. Only registers itself on those five screens.
(function () {
  if (!/^(Control Tower|Load Sheets|Security check|Contacts|Returns)\b/i.test(document.title)) return;
  const F = window.FAKE;
  const { today, at, nowIso, ddmm, tables, rpcs, items } = F;
  const day = n => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const pad = n => String(n).padStart(2, '0');
  const phone = n => '000 555 ' + String(100 + n).padStart(4, '0');

  const shops = [
    ['C001', 'Blue Harbour Mart', 'North Coast'], ['C002', 'Hillside Wholesale', 'North Coast'],
    ['C006', 'Lighthouse Pharmacy and Variety Store (Old Mill Shopping Centre Branch)', 'Central'],
    ['C005', 'Green Valley Supermarket', 'Central'], ['C009', 'Two Rivers Cash and Carry', 'West'],
    ['C007', 'Riverbend Traders', 'South'], ['C012', 'Cedar Point Stores', 'East'], ['C004', 'Corner Pantry', 'Central'],
    ['C008', 'Palm Court Grocers', 'South'], ['C013', 'The Extraordinarily Long-Named Family Discount Warehouse Limited', 'West'],
    ['C003', 'Sunrise Mini Market', 'North Coast'], ['C010', 'Mango Tree Shop', 'West'],
  ];
  const truckers = [
    ['DEMO TRK A', 'Demo Haulage and Courier Services Limited', 'Devon Demo'],
    ['DEMO TRK B', 'Sample Freight', 'Sasha Sample'],
    ['DEMO TRK C', 'Example Brothers Transport', 'Errol Example'],
    ['DEMO TRK D', 'Placeholder Logistics', 'Paula Placeholder'],
  ];

  // Loads ---------------------------------------------------------------
  [tables.loads, tables.load_shipments, tables.shipments, tables.load_events].forEach(a => a.splice(0));
  const lmLoads = [], stops = [], stopLines = [], files = [], returns = [], returnLines = [], events = [], checks = [], invoices = [];
  let shipN = 0, stopN = 0, lineN = 0, fileN = 0, evN = 0;
  const event = (load_id, stop_id, kind, mins, actor, payload, extra) => events.push({ id: ++evN, load_id, stop_id, kind, source: 'app', actor_name: actor, server_at: at(mins), applied: true, payload: payload || {}, ...extra });
  const photo = (stop_id, kind, uploaded) => { const f = { id: ++fileN, stop_id, kind, storage_path: `demo/${fileN}.jpg`, uploaded_at: uploaded === false ? null : at(-40) }; files.push(f); return f; };

  // o: status (lm status, or null when no sheet), stops: one letter per stop
  // d delivered, p partial, f failed, a arrived, o on the way, . waiting
  function load(id, date, seq, wave, t, o) {
    const [via, contractor, driver] = truckers[t];
    const dm = date.slice(8, 10) + date.slice(5, 7);
    const l = { id, env: 'live', load_nbr: `L-${dm}-${wave}-${pad(seq)}`, load_date: date, wave, seq, truck_type: ['5 Ton', '10 Ton', 'Van', '12 Ton'][t],
      ship_via: via, contractor, status: 'done', check_status: 'confirmed', sheet_stale_at: null, pickup_at: null, bay_arrived_at: null, bay_left_at: null,
      released_at: null, created_at: at(-300), ...o.load };
    tables.loads.push(l);
    const claimed = !!o.status && o.status !== 'ready';
    if (o.status) lmLoads.push({ load_id: id, status: o.status, claimed_at: claimed ? at(-260) : null, claimed_name: claimed ? driver : null,
      claimed_phone: claimed ? phone(id % 90) : null, shortage_note: null, delivering_at: claimed ? at(-245) : null,
      completed_at: ['completed', 'closed'].includes(o.status) ? at(-35) : null, closed_at: o.status === 'closed' ? at(-10) : null,
      aborted_at: o.aborted ? at(-55) : null, abort_reason: o.aborted ? 'breakdown' : null, abort_note: o.aborted ? 'Radiator hose burst past the toll (invented note)' : null, created_at: at(-290) });
    const marks = o.stops || '...';
    const myStops = [...marks].map((m, i) => {
      const shop = shops[(id * 3 + i) % shops.length];
      const nbr = 'DEMO' + (60100 + ++shipN), order = 'DSO' + (7500 + shipN);
      let units = 0;
      const its = [0, 1, 2].map(k => { const it = items[(shipN + k * 3) % items.length], n = 4 + ((shipN * 7 + k * 5) % 18); units += n; return [it, n]; });
      tables.shipments.push({ shipment_nbr: nbr, status: 'Completed', operation: 'Issue', order_type: 'SO', shipment_date: date, customer_id: shop[0], customer_name: shop[1],
        shipping_zone: shop[2], ship_via: via, shipped_volume: Math.round(units * 1.6), shipped_qty: units, shipment_value: units * 3450, created_on: date + 'T07:30:00-05:00', order_nbr: order, synced_at: at(-3) });
      tables.load_shipments.push({ load_id: id, shipment_nbr: nbr, env: 'live', result: 'applied' });
      invoices.push({ reference_number: 'INV' + (90000 + shipN), order_number: order, status: 'Open', invoice_date: date });
      const status = { d: 'delivered', p: 'partial', f: 'failed', a: 'arrived', o: 'on_the_way', '.': 'pending' }[m];
      const done = 'dpf'.includes(m), t0 = -230 + i * 34;
      const s = { id: ++stopN, load_id: id, customer_id: shop[0], customer_name: shop[1], zone: shop[2], seq_suggested: i + 1, seq_final: i + 1, status, nbr, units,
        on_the_way_at: m !== '.' ? at(t0) : null, arrived_at: done ? at(t0 + 18) : m === 'a' ? at(-(o.dwell || 12)) : null,
        completed_at: done ? at(t0 + 30) : null, receiver_name: m === 'd' || m === 'p' ? ['Renee R.', 'Marlon M.', 'Keisha K.', 'Andre A.'][i % 4] : null,
        fail_reason: m === 'f' ? 'closed' : null, fail_note: m === 'f' ? 'Shutters down, nobody answered the phone' : null };
      if (claimed) {
        stops.push(s);
        const gps = { lat: 18.01 + i / 100, lng: -76.8 - i / 100, accuracy_m: 12 };
        if (m !== '.') event(id, s.id, 'on_the_way', t0, driver);
        if (done || m === 'a') event(id, s.id, 'arrived', m === 'a' ? -(o.dwell || 12) : t0 + 18, driver, {}, gps);
        if (done) {
          event(id, s.id, m === 'f' ? 'abort_stop' : 'complete', t0 + 30, driver, m === 'f' ? { reason_code: 'closed', note: s.fail_note }
            : { outcome: status, receiver_name: s.receiver_name, flags: o.noPhoto && i === 0 ? ['no_photo'] : [] }, gps);
          if (!(o.noPhoto && i === 0)) photo(s.id, m === 'f' ? 'abort' : 'pod', !(o.pending && i === 1));
        }
        if (m === 'p' || m === 'f') {
          const ret = { id: s.id + 1000, load_id: id, stop_id: s.id, status: o.status === 'closed' ? 'released' : 'raised', raised_at: at(t0 + 30) };
          returns.push(ret);
          its.slice(0, m === 'f' ? 3 : 2).forEach(([it, n], k) => {
            const reason = m === 'f' ? 'closed' : k === 0 ? 'damaged' : 'short_picked';
            const back = m === 'f' ? n : k === 0 ? 2 : 1;
            const line = { id: ++lineN, stop_id: s.id, shipment_nbr: nbr, line_nbr: k + 1, description: it[1], uom: it[2], expected_qty: n, delivered_qty: n - back,
              result: m === 'f' ? 'refused' : k === 0 ? 'damaged' : 'short', reason_code: reason, note: reason === 'damaged' ? 'Cartons crushed on one corner' : null };
            stopLines.push(line);
            returnLines.push({ id: line.id, return_id: ret.id, stop_line_id: line.id, shipment_nbr: nbr, line_nbr: k + 1, inventory_id: it[0], description: it[1],
              uom: it[2], qty: back, reason_code: reason, file_id: reason === 'damaged' ? photo(s.id, 'damage', !o.pending).id : null, received_qty: null });
          });
        }
      }
      return s;
    });
    return { l, stops: myStops };
  }

  load(101, today, 1, 'AM', 0, { status: 'delivering', stops: 'ddpa..', dwell: 58, load: { pickup_at: at(-270), bay_arrived_at: at(-285) } });
  load(102, today, 2, 'AM', 1, { status: 'completed', stops: 'dpfff', aborted: true, pending: true });
  load(103, today, 3, 'AM', 2, { status: 'completed', stops: 'ddpdfd', noPhoto: true });
  load(104, today, 4, 'AM', 3, { status: 'completed', stops: 'ddpd' });
  load(105, today, 5, 'AM', 1, { status: 'closed', stops: 'dddp' });
  load(106, today, 6, 'PM', 2, { status: 'collected', stops: '.....', load: { sheet_stale_at: at(-15) } });
  load(107, today, 7, 'PM', 0, { status: 'ready', stops: '....', load: { pickup_at: at(25) } });
  load(108, today, 8, 'PM', 3, { status: null, stops: '...', load: { pickup_at: at(190) } });
  load(109, today, 9, 'PM', 1, { status: null, stops: '..', load: { status: 'ready', check_status: null } });
  load(110, today, 10, 'PM', 2, { status: null, stops: '...', load: { check_status: null } });
  load(111, day(-1), 4, 'PM', 3, { status: 'delivering', stops: 'ddddo..' });
  load(112, day(-1), 1, 'AM', 0, { status: 'closed', stops: 'ddd' });
  load(113, day(1), 1, 'AM', 1, { status: null, stops: '....' });
  load(114, day(1), 2, 'AM', 2, { status: 'ready', stops: '...' });
  // A load whose shipments all moved to another load: Load sheets shows it as cancelled.
  tables.loads.push({ ...tables.loads.find(l => l.id === 108), id: 115, load_nbr: `L-${ddmm}-PM-11`, seq: 11, pickup_at: null });
  tables.load_events.push({ load_id: 115, env: 'live', kind: 'reassign', created_at: at(-50), note: null, actor_name: 'Sam Sample',
    detail: { role: 'source', to_load: `L-${ddmm}-PM-08`, reason: 'Truck would not start (invented)', to_via: 'DEMO TRK D', shipments: ['DEMO60199'] } });

  const reasons = [['closed', 'Customer closed', 'customer'], ['damaged', 'Damaged goods', 'damaged'], ['short_picked', 'Short picked', 'internal'],
    ['breakdown', 'Truck breakdown', 'internal'], ['no_money', 'Customer could not pay', 'customer']].map(([code, label, cause]) => ({ code, label, cause }));
  const lmOf = id => lmLoads.find(m => m.load_id === id);
  const loadOf = id => tables.loads.find(l => l.id === id);
  const driverOf = id => (lmOf(id) || {}).claimed_name;

  checks.push({ load_id: 102, result: 'flagged', note: 'Two cases on the sheet were not on the truck', checked_by: 'Gail Guard', checked_at: at(-20), counts: [{ expected: 4, counted: 2 }] });
  checks.push({ load_id: 104, result: 'clear', note: '', checked_by: 'Gail Guard', checked_at: at(-15), counts: [] });
  checks.push({ load_id: 105, result: 'clear', note: '', checked_by: 'Gail Guard', checked_at: at(-30), counts: [] });
  // History extras
  lmLoads.forEach(m => {
    event(m.load_id, null, 'ready', -290, 'Sam Sample');
    if (m.claimed_name) event(m.load_id, null, 'claim', -260, m.claimed_name, { name: m.claimed_name });
    if (m.aborted_at) event(m.load_id, null, 'abort_load', -55, m.claimed_name, { reason_code: 'breakdown', note: m.abort_note, stops_closed: 3 });
    if (m.status === 'closed') event(m.load_id, null, 'close', -10, 'Sam Sample', { note: '' });
  });
  event(106, null, 'shortage', -240, driverOf(106), { note: 'One bale of tissue is not on the truck' });
  event(101, null, 'seq_edit', -250, driverOf(101), { changed: true });
  events.sort((a, b) => (a.server_at < b.server_at ? -1 : 1)).forEach((e, i) => { e.id = i + 1; });

  Object.assign(tables, { lm_loads: lmLoads, lm_stops: stops, lm_stop_lines: stopLines, lm_files: files, lm_returns: returns, lm_return_lines: returnLines,
    lm_events: events, lm_security_checks: checks, lm_reason_codes: reasons, invoices });

  // Control Tower board ------------------------------------------------
  const EXTRA = {
    101: [['warn', 'At one stop for 58 minutes: Corner Pantry']],
    102: [['bad', 'Load stopped by driver: truck breakdown'], ['bad', 'Security flagged this load'], ['warn', '2 photos not uploaded']],
    103: [['warn', '1 stop finished with no photo'], ['bad', '1 stop not delivered']],
    106: [['bad', 'Driver says something is missing: one bale of tissue'], ['warn', 'No activity for 52 minutes']],
    107: [['warn', 'Sheet printed 75 minutes ago and not collected']],
    110: [['bad', 'Acumatica did not accept the confirmation (sample problem)']],
    111: [['info', 'Carried over from yesterday']],
  };
  rpcs.lm_board = a => ({
    generated_at: nowIso(),
    loads: tables.loads.filter(l => l.id !== 115 && (a.p_date === today ? l.load_date === today || l.id === 111 : l.load_date === a.p_date)).map(l => {
      const m = lmOf(l.id), mine = stops.filter(s => s.load_id === l.id), n = x => mine.filter(s => s.status === x).length;
      const cur = mine.find(s => s.status === 'arrived' || s.status === 'on_the_way'), next = mine.find(s => s.status === 'pending');
      const status = l.released_at && !m ? 'no_sheet' : l.id === 109 ? 'picking' : l.id === 110 ? 'invoicing_problem' : m ? m.status : 'no_sheet';
      const rets = returns.filter(r => r.load_id === l.id);
      return { load_id: l.id, load_nbr: l.load_nbr, wave: l.wave, load_date: l.load_date, carried: l.load_date !== a.p_date, status, aborted_at: m && m.aborted_at,
        trucker: l.contractor, ship_via: l.ship_via, truck_type: l.truck_type, claimed_name: m && m.claimed_name, claimed_at: m && m.claimed_at,
        stops_total: mine.length, stops_done: n('delivered') + n('partial') + n('failed'), stops_delivered: n('delivered'), stops_partial: n('partial'), stops_failed: n('failed'),
        current_stop: cur ? { name: cur.customer_name, status: cur.status, since: cur.arrived_at || cur.on_the_way_at } : null, next_stop: next && next.customer_name,
        last_event_at: m && m.claimed_name ? at(l.id === 106 ? -52 : -(l.id % 9) - 2) : null,
        attention: (EXTRA[l.id] || []).map(([level, text]) => ({ level, text })),
        return_lines: returnLines.filter(x => rets.some(r => r.id === x.return_id)).length, return_sheets: rets.length };
    }),
  });
  rpcs.lm_find_invoice = a => {
    const q = String(a.p_nbr).replace(/\D/g, '');
    return stops.filter(s => q && (s.nbr.includes(q) || '60101'.includes(q))).slice(0, 3).map(s => {
      const l = loadOf(s.load_id);
      return { shipment_nbr: s.nbr, invoice_nbr: 'INV9' + s.nbr.slice(-4), env: 'live', load_id: l.id, load_nbr: l.load_nbr, load_date: l.load_date, ship_via: l.ship_via, trucker: l.contractor,
        claimed_name: driverOf(l.id), stop: { ...s, customer: s.customer_name }, arrived_at_gps: s.arrived_at ? { lat: 18.01, lng: -76.8 } : null, finished_at_gps: s.completed_at ? { lat: 18.011, lng: -76.801 } : null,
        lines_not_delivered: stopLines.filter(x => x.stop_id === s.id).length,
        files: files.filter(f => f.stop_id === s.id).map(f => ({ kind: f.kind, storage_path: f.storage_path, uploaded: !!f.uploaded_at, covers_invoice: true })) };
    });
  };
  const setStatus = (id, status) => { const m = lmOf(id); if (m) m.status = status; return {}; };
  rpcs.lm_close_load = a => setStatus(a.p_load_id, 'closed');
  rpcs.lm_complete_load = a => setStatus(a.p_load_id, 'completed');
  rpcs.lm_unassign = a => { const m = lmOf(a.p_load_id); if (m) Object.assign(m, { status: 'ready', claimed_name: null, claimed_at: null, claimed_phone: null }); };
  rpcs.dispatch_release_unchecked = a => { const l = loadOf(a.p_load_id); if (l) l.released_at = nowIso(); };

  // Load sheets --------------------------------------------------------
  const sheetStops = id => tables.load_shipments.filter(x => x.load_id === id).map((x, i) => {
    const s = tables.shipments.find(y => y.shipment_nbr === x.shipment_nbr);
    return { seq: i + 1, customer_id: s.customer_id, customer_name: s.customer_name, zone: s.shipping_zone, shipments: [s.shipment_nbr],
      invoices: invoices.filter(v => v.order_number === s.order_nbr).map(v => v.reference_number), resends: [], units: s.shipped_qty };
  });
  rpcs.lm_sheet = a => {
    const l = loadOf(a.p_load_id), list = sheetStops(l.id);
    if (!lmOf(l.id)) lmLoads.push({ load_id: l.id, status: 'ready', created_at: nowIso() });
    return { code: 'DEMA' + String(1000 + l.id), load_nbr: l.load_nbr, load_date: l.load_date, wave: l.wave, trucker: l.contractor, ship_via: l.ship_via,
      truck_type: l.truck_type, units: list.reduce((n, s) => n + s.units, 0), stops: list };
  };
  rpcs.lm_check_sheet = a => ({ ...rpcs.lm_sheet(a), missing_invoices: [], count_mismatch: null });
  rpcs.lm_reassign_load = a => { const l = loadOf(a.p_load_id); l.ship_via = a.p_ship_via; };
  rpcs.lm_reassign_shipments = a => ({ target_load_nbr: (loadOf(a.p_target_load) || { load_nbr: `L-${ddmm}-PM-12` }).load_nbr, created: !a.p_target_load });
  rpcs.lm_invoice_search = a => !/\d/.test(a.p_nbr) ? { found: false, nbr: a.p_nbr } : ({ found: true, nbr: a.p_nbr, ship_via: 'DEMO TRK B', trucker: 'Sample Freight', invoice_date: today,
    shipments: [0, 1, 2, 3].map(i => ({ shipment_nbr: 'DEMO' + (70010 + i), customer_name: shops[(i * 5 + 2) % shops.length][1], invoice_nbrs: ['INV' + (95010 + i)], units: 14 + i * 9,
      blocked: i === 2 ? 'Item lines not synced yet' : i === 3 ? `Already on L-${ddmm}-AM-02` : '' })) });
  rpcs.lm_build_invoice_load = () => ({ load_id: 107, load_nbr: `L-${ddmm}-PM-07` });
  rpcs.dispatch_search = a => {
    const q = String(a.p_q).toLowerCase(), out = [];
    tables.load_shipments.forEach(x => {
      const s = tables.shipments.find(y => y.shipment_nbr === x.shipment_nbr), l = loadOf(x.load_id);
      const inv = invoices.filter(v => v.order_number === s.order_nbr).map(v => v.reference_number);
      const matched = [['load', l.load_nbr], ['shipment', s.shipment_nbr], ['customer', s.customer_name], ['order', s.order_nbr], ['invoice', inv.join(' ')]].filter(([, v]) => v.toLowerCase().includes(q)).map(([k]) => k);
      if (matched.length) out.push({ load_id: l.id, load_nbr: l.load_nbr, load_date: l.load_date, ship_via: l.ship_via, closed_at: (lmOf(l.id) || {}).closed_at,
        shipment_nbr: s.shipment_nbr, customer_name: s.customer_name, order_nbr: s.order_nbr, invoices: inv, matched });
    });
    return out.slice(0, 40);
  };

  // Security check -----------------------------------------------------
  // Any 8-character code works. Codes starting C show a closed load, Z an unknown code, others the flagged one.
  rpcs.lm_security_lookup = a => {
    const c = a.p_code;
    if (c[0] === 'Z') { const e = new Error('not found'); e.code = 'LM404'; throw e; }
    const id = c[0] === 'C' ? 105 : 102, l = loadOf(id), m = lmOf(id);
    return {
      load: { id, load_nbr: l.load_nbr, load_date: l.load_date, trucker: l.contractor, ship_via: l.ship_via, truck_type: l.truck_type, status: m.status,
        claimed_name: m.claimed_name, claimed_phone: m.claimed_phone, aborted_at: m.aborted_at, open_stops: id === 102 ? 1 : 0 },
      items: [['seal', 'Truck body and doors checked: nothing left inside'], ['damage', 'Damaged goods are separated and set aside for the returns clerk'], ['paper', 'All signed invoices have been handed in']].map(([code, label]) => ({ code, label })),
      handback: returns.filter(r => r.load_id === id).map(r => {
        const s = stops.find(x => x.id === r.stop_id);
        return { customer: s.customer_name, why: s.status === 'failed' ? 'Not delivered: customer closed' : '',
          lines: returnLines.filter(x => x.return_id === r.id).map(x => ({ id: x.id, description: x.description, qty: x.qty, uom: x.uom, why: reasons.find(q => q.code === x.reason_code).label })) };
      }),
      checks: checks.filter(x => x.load_id === id).sort((x, y) => (x.checked_at < y.checked_at ? 1 : -1)),
    };
  };
  rpcs.lm_security_submit = a => {
    const ticked = Object.values(a.p_items).filter(Boolean).length;
    const same = returnLines.filter(x => a.p_counts[x.id] !== undefined).every(x => Number(a.p_counts[x.id]) === x.qty);
    const result = same && ticked >= 3 ? 'clear' : 'flagged';
    checks.push({ load_id: a.p_load_id, result, note: a.p_note, checked_by: 'Sam Sample', checked_at: nowIso(), counts: [] });
    return { result };
  };

  // Contacts -----------------------------------------------------------
  let contactId = 1;
  const contacts = [];
  const contact = (kind, scope, key, name, n) => contacts.push({ id: contactId++, kind, scope, key, name, phone: phone(n) });
  contact('support', 'default', '', 'Demo Sales Support Desk', 1);
  contact('support', 'area', 'North Coast', 'Nadia North', 2);
  contact('support', 'area', 'Central', 'Christopher Centralfield-Sample', 3);
  contact('rep', 'rep', 'REP01', 'Rohan Rep', 11);
  contact('rep', 'rep', 'REP03', 'Alexandria Examplewood-Placeholder', 13);
  contact('rep', 'customer', 'C006', 'Key Account Manager Demo', 21);
  contact('support', 'customer', 'C013', 'Shanice Sample', 22);
  const reps = [['REP01', 'Rohan Rep', 'North Coast', ''], ['REP02', 'Tanya Test', 'Central', phone(12)], ['REP03', 'Alexandria Examplewood-Placeholder', 'South', ''],
    ['REP04', 'Marcus Mock', 'West', ''], ['REP05', 'Ingrid Invented', '', '']].map(([code, name, area, ph]) => ({ code, name, area, phone: ph }));
  rpcs.lm_contacts_list = () => ({ contacts: contacts.map(c => ({ ...c })), reps, areas: ['Central', 'East', 'North Coast', 'South', 'West'] });
  rpcs.lm_contact_save = a => {
    const c = contacts.find(x => x.kind === a.p_kind && x.scope === a.p_scope && x.key === a.p_key);
    if (c) Object.assign(c, { name: a.p_name, phone: a.p_phone });
    else contacts.push({ id: contactId++, kind: a.p_kind, scope: a.p_scope, key: a.p_key, name: a.p_name, phone: a.p_phone });
  };
  rpcs.lm_contact_delete = a => { const i = contacts.findIndex(c => c.id === a.p_id); if (i >= 0) contacts.splice(i, 1); };

  // Gaps in the stand-in that these screens need: maybeSingle(), photo links, and links built from about:srcdoc.
  const create = window.supabase.createClient;
  window.supabase.createClient = (...args) => {
    const c = create(...args), from = c.from;
    c.from = name => { const q = from(name); q.maybeSingle = () => ({ then: (ok, bad) => q.then(r => ({ data: r.data[0] || null, error: null })).then(ok, bad) }); return q; };
    c.storage = { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }) }) };
    return c;
  };
  const RealURL = window.URL;
  window.URL = class extends RealURL { constructor(u, base) { super(u, String(base || '').startsWith('about:') ? 'https://preview.invalid/' : base); } };
})();
