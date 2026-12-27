// UI preview only: invented data for the Admin and Dashboard screens. Nothing here is real.
(function () {
  const F = window.FAKE;
  if (!F) return;
  const { today, at, nowIso, ddmm } = F;
  const R = F.rpcs;
  const lnbr = (wave, seq) => `L-${ddmm}-${wave}-${String(seq).padStart(2, '0')}`;
  const P = ['Pat Picker', 'Marlon Example-Thompson', 'Alexandria Constantine-Featherstonehaugh Sample', 'Jo Demo'];
  const C = ['Chris Checker', 'Dana Placeholder'];
  const B = ['Sam Sample', 'Bernadette Mockingbird-Harrington'];

  // ---- Users ----
  const users = [
    ['u1', 'Sam Sample', 'sam.sample@example.com', ['admin', 'manager', 'supervisor', 'batcher'], -4],
    ['u2', 'Pat Picker', 'pat.picker@example.com', ['picker'], -35],
    ['u3', 'Alexandria Constantine-Featherstonehaugh Sample', 'alexandria.constantine-featherstonehaugh@example.com', ['picker', 'checker', 'stockcount', 'stockcount_admin', 'projects_team'], -1500],
    ['u4', 'Chris Checker', 'chris.checker@example.com', ['checker'], -90],
    ['u5', 'Bernadette Mockingbird-Harrington', 'bernadette.mh@example.com', ['batcher', 'clerk'], -12],
    ['u6', 'Dana Placeholder', 'dana@example.com', ['supervisor', 'security', 'invoicer'], -9000],
    ['u7', null, 'new.starter.without.a.name@example.com', ['picker'], null],
  ].map(([user_id, name, email, roles, m]) => ({ user_id, name, email, roles, last_sign_in_at: m == null ? null : at(m) }));
  const invites = [{ email: 'future.colleague@example.com', roles: ['checker', 'picker'], created_at: at(-2900) }];
  R.admin_users = () => ({ users: users.map(u => ({ ...u, roles: [...u.roles] })), invites: invites.map(i => ({ ...i })) });
  R.admin_set_roles = a => {
    const u = users.find(x => x.email === a.p_email), i = invites.findIndex(x => x.email === a.p_email);
    if (u) { if (a.p_roles.length) u.roles = a.p_roles; else users.splice(users.indexOf(u), 1); }
    else if (i >= 0) { if (a.p_roles.length) invites[i].roles = a.p_roles; else invites.splice(i, 1); }
    else if (a.p_roles.length) invites.push({ email: a.p_email, roles: a.p_roles, created_at: nowIso() });
    return { changed: true };
  };

  // ---- Audit ----
  const audit = [
    ['user.roles', 'Sam Sample', { entity: 'user', after: { email: 'alexandria.constantine-featherstonehaugh@example.com' }, note: 'picker, checker → picker, checker, stockcount' }],
    ['load.ship_via', 'Bernadette Mockingbird-Harrington', { load_id: 2, load_nbr: lnbr('AM', 2), note: 'DEMO TRK A → DEMO TRK B' }],
    ['shipment.ship_via', null, { load_id: 1, load_nbr: lnbr('AM', 1), shipment_nbr: 'DEMO50110', note: 'Changed in Acumatica: DEMO TRK C → DEMO TRK A' }],
    ['load.release', 'Dana Placeholder', { load_id: 3, load_nbr: lnbr('AM', 3), note: 'Goods left yesterday evening, invoices already done (sample reason that runs long enough to wrap)' }],
    ['load.sheet_reprint', 'Chris Checker', { load_id: 1, load_nbr: lnbr('AM', 1), note: 'Reprint after trucker change' }],
    ['user.invited', 'Sam Sample', { entity: 'user', after: { email: 'future.colleague@example.com' }, note: 'checker, picker' }],
    ['sync.run_now', 'Sam Sample', { note: 'sync-shipments' }],
    ['return.status', 'Dana Placeholder', { note: 'Return 14 received' }],
  ].map(([action, actor_name, x], i) => ({ id: 100 - i, at: at(-12 - i * 47), action, actor_name, ...x }));
  R.admin_audit = a => audit.filter(r => (!a.p_action || r.action.startsWith(a.p_action)) && (!a.p_q || JSON.stringify(r).toLowerCase().includes(a.p_q.toLowerCase())) && !a.p_before);

  // ---- Load query ----
  const loadList = () => F.loads.map(l => ({ id: l.id, load_nbr: l.load_nbr, load_date: l.load_date, env: 'live', status: l.status, ship_via: l.ship_via, pickup_at: l.pickup_at,
    shipments: F.loadShips.filter(x => x.load_id === l.id).length, closed_at: l.id === 2 ? at(-10) : null }));
  R.admin_load_find = a => {
    const q = String(a.p_q).toLowerCase();
    return loadList().filter(l => l.load_nbr.toLowerCase().includes(q) || F.loadShips.some(x => x.load_id === l.id && x.shipment_nbr.toLowerCase().includes(q)));
  };
  const shipsOf = id => F.loadShips.filter(x => x.load_id === id).map(x => F.shipments.find(s => s.shipment_nbr === x.shipment_nbr)).filter(Boolean);
  const linesOf = id => shipsOf(id).flatMap(s => F.lines.filter(l => l.shipment_nbr === s.shipment_nbr));
  R.admin_load_lines = a => ({
    first_pick_at: at(-95),
    lines: linesOf(a.p_load_id).map((l, i) => ({ shipment_nbr: l.shipment_nbr, inventory_id: l.inventory_id, description: l.description, uom: l.uom, area: l.area,
      ordered: l.ordered_qty, qty: l.shipped_qty, picked: i % 6 === 5 ? null : l.shipped_qty + (i === 1 ? -2 : i === 4 ? 3 : 0), picked_by: i % 6 === 5 ? null : P[i % P.length], picked_at: at(-60),
      pick_note: i === 1 ? 'Two cases crushed on the bottom of the pallet' : null, checked: i % 3 === 0 ? l.shipped_qty : i === 1 ? l.shipped_qty - 2 : i === 2 ? 0 : null, gone: false })),
  });
  R.admin_load_detail = a => {
    const l = F.loads.find(x => x.id === a.p_load_id) || F.loads[0], ships = shipsOf(l.id), ls = linesOf(l.id);
    const required = ls.reduce((t, x) => t + x.shipped_qty, 0);
    return {
      load: { ...l, env: 'live', sent_at: at(-180), applied_at: l.ship_via ? at(-55) : null, check_status: l.status === 'done' ? 'checking' : null, checked_at: null, confirm_requested_at: null,
        checker_done_at: null, closed_at: null, pickup_set_name: 'Bernadette Mockingbird-Harrington', bay_arrived_at: l.id === 1 ? at(-15) : null, sheet_stale_at: l.id === 1 ? at(-20) : null },
      pick: { items: ls.length, picked_items: Math.max(0, ls.length - 2), picked: required - 9, required, short_items: 1, last_pick_at: at(-40),
        areas_done: [{ area: 1, by: 'Pat Picker', at: at(-80) }, { area: 2, by: 'Marlon Example-Thompson', at: at(-66) }], areas_staged: [{ area: 1, by: 'Pat Picker', at: at(-50) }] },
      check: { status: l.status === 'done' ? 'checking' : null, done_by: null, lines_saved: 5, lines_lowered: 1 },
      claim: l.ship_via ? { claimed_name: 'Delroy Invented-Driver', status: 'claimed', claimed_at: at(-20) } : null,
      shipments: ships.map((s, i) => ({ shipment_nbr: s.shipment_nbr, order_nbr: s.order_nbr, customer_id: s.customer_id, customer_name: s.customer_name, ship_via: l.ship_via,
        ship_via_before: i === 0 && l.ship_via ? 'DEMO TRK D' : null, in_data: true, status: i === 3 ? 'Confirmed' : i === 2 ? 'On Hold' : 'Open',
        invoices: i === 3 ? [{ nbr: 'DINV04411', status: 'Open', deliver_via: 'DEMO TRK A', deliver_state: 'written' }] : [],
        invoicing: i === 1 ? { state: 'failed', detail: 'Customer is on credit hold (sample)' } : null,
        write_result: l.ship_via ? (i === 1 && l.status === 'partial' ? 'failed' : 'applied') : null, write_detail: i === 1 && l.status === 'partial' ? 'Acumatica did not answer (sample)' : null,
        check_result: null, check_detail: null })),
      audit: audit.filter(x => /ship_via|reassign/.test(x.action)),
      events: [
        { kind: 'pickup', detail: { from: null, to: l.pickup_at || at(90) }, actor_name: 'Bernadette Mockingbird-Harrington', created_at: at(-70) },
        { kind: 'confirm', ship_via: l.ship_via, actor_name: 'Bernadette Mockingbird-Harrington', created_at: at(-75) },
        { kind: 'send', note: 'Please book early, the customer closes at three (sample note)', actor_name: 'Sam Sample', created_at: at(-180) },
        { kind: 'create', actor_name: 'Sam Sample', created_at: at(-200) },
      ],
    };
  };

  // ---- Overview ----
  const row = (id, wave, seq, stage, mins, o) => ({ id, load_nbr: lnbr(wave, seq), status: 'done', ship_via: 'DEMO TRK ' + 'ABCD'[id % 4], contractor: 'Demo Trucker ' + 'ABCD'[id % 4],
    stage, stage_since: at(-mins), pickup_at: at(200), cap: 400, truck_type: '5 Ton', vol: 312, drops: 4, ships: 5, items: 18, picked_items: 9, areas: 4, areas_done: 2,
    pickers: [P[id % P.length]], checker: null, batcher: B[id % 2], zeroed: 0, lowered: 0, short_items: 0, spot: null, ...o });
  const board = [
    row(5, 'PM', 5, 'picking', 210, { status: 'partial', pickup_at: at(45), pickers: [P[2], P[1]], short_items: 2 }),
    row(4, 'PM', 4, 'batching', 30, { status: 'draft', ship_via: null, contractor: null, pickup_at: null, items: 0, picked_items: 0, areas: 0, areas_done: 0, pickers: [], vol: 120, ships: 2, drops: 2 }),
    row(3, 'AM', 3, 'ready', 75, { status: 'ready', ship_via: null, contractor: null, pickup_at: null, cap: 800, truck_type: '10 Ton', vol: 870, drops: 9, ships: 12, picked_items: 0, areas_done: 0, pickers: [] }),
    row(2, 'AM', 2, 'checking', 40, { pickup_at: at(-25), picked_items: 18, areas_done: 4, checker: C[1], zeroed: 1, lowered: 3, spot: { id: 2, live: true } }),
    row(1, 'AM', 1, 'done', 15, { pickup_at: at(-90), bay_arrived_at: at(-100), picked_items: 18, areas_done: 4, checker: C[0], vol: 160, spot: { id: 1, outcome: 'fail', status: 'done' } }),
    row(6, 'AM', 6, 'waiting', 55, { pickup_at: at(100), picked_items: 0, areas_done: 0, pickers: [], cap: 900, truck_type: '12 Ton', vol: 610 }),
    row(7, 'AM', 7, 'confirming', 12, { picked_items: 18, areas_done: 4, checker: C[0], cap: null, truck_type: null }),
  ];
  R.admin_overview = a => ({
    date: a.p_date || today, today, generated_at: nowIso(), loads: board,
    exceptions: [
      { sev: 'critical', kind: 'write_partial', load_id: 5, load_nbr: lnbr('PM', 5), detail: 'DEMO50152 was not written: Acumatica did not answer (sample)', at: at(-33) },
      { sev: 'critical', kind: 'pickup_late', load_id: 2, load_nbr: lnbr('AM', 2), detail: 'Pickup overdue, still being checked', at: at(-25) },
      { sev: 'warn', kind: 'qty_zero', load_id: 2, load_nbr: lnbr('AM', 2), detail: 'SAM-4001 Mock Toilet Tissue 4 roll x 12: picked 14, checker counted 0', at: at(-22) },
      { sev: 'warn', kind: 'overfull', load_id: 3, load_nbr: lnbr('AM', 3), detail: '870 volume on a 10 Ton (800)', at: at(-70) },
      { sev: 'info', kind: 'ship_via', load_id: 2, load_nbr: lnbr('AM', 2), detail: 'DEMO TRK A → DEMO TRK B', at: at(-120) },
    ],
    spot_open: [{ id: 2, load_nbr: lnbr('AM', 2), by: 'Sam Sample' }],
    pickers: P.map((name, i) => ({ name, lines: 64 - i * 13, loads: 5 - i, first: at(-260 + i * 7), last: at(-9 - i * 11) })),
    checkers: C.map((name, i) => ({ name, loads: 3 - i, lines: 51 - i * 20, lowered: i * 3, zeroed: i })),
    batchers: B.map((name, i) => ({ name, loads: 4 - i, avg_fill: 81 - i * 9, overfull: i, underfull: 1 - i })),
    spot_people: [{ name: P[0], role: 'picker', checks: 6, fails: 1 }, { name: P[2], role: 'picker', checks: 3, fails: 0 }, { name: C[0], role: 'checker', checks: 5, fails: 2 }],
  });

  // ---- Spot checks ----
  const spots = [
    { id: 2, load_id: 2, load_nbr: lnbr('AM', 2), kind: 'bay', status: 'open', outcome: null, differ: 1, lines: 6, uncounted: 3, pickers: [P[0], P[1]], checker: C[1], by: 'Sam Sample', started_at: at(-8) },
    { id: 1, load_id: 1, load_nbr: lnbr('AM', 1), kind: 'bay', status: 'done', outcome: 'fail', differ: 2, lines: 14, uncounted: 0, pickers: [P[2]], checker: C[0], by: 'Sam Sample', started_at: at(-95), finished_at: at(-70) },
    { id: 3, load_id: 5, load_nbr: lnbr('PM', 5), kind: 'desk', status: 'done', outcome: 'pass', differ: 0, lines: 9, uncounted: 0, pickers: [P[3]], checker: null, by: 'Dana Placeholder', started_at: at(-1500), finished_at: at(-1480) },
    { id: 4, load_id: 3, load_nbr: lnbr('AM', 3), kind: 'bay', status: 'cancelled', outcome: null, differ: 0, lines: 8, uncounted: 8, pickers: [], checker: null, by: 'Sam Sample', started_at: at(-2900) },
  ];
  const spotLines = {};
  const linesFor = id => spotLines[id] || (spotLines[id] = F.items.slice(0, 6).map((it, i) => ({ inventory_id: it[0], description: it[1], extra: i === 5, required: 12 + i, picked: 12 + i, checked: i === 1 ? 11 : 12 + i,
    expected: i === 1 ? 11 : i === 5 ? 0 : 12 + i, counted: i === 0 ? 12 : i === 1 ? 9 : i === 5 ? 2 : null, note: i === 1 ? 'Two missing from the back of the pallet' : '' })));
  R.admin_spot_list = () => spots.map(s => ({ ...s }));
  R.admin_spot_get = a => {
    const s = spots.find(x => x.id === a.p_id) || spots[0], l = F.loads.find(x => x.id === s.load_id) || F.loads[0];
    return { check: { ...s, started_name: s.by, note: s.status === 'done' && s.outcome === 'fail' ? 'Two cases short of Sample Crackers; picker told (sample)' : null },
      load: { ...l, check_status: 'checking', checker_done_name: s.checker, checker_done_at: at(-35), bay_arrived_at: at(-15) }, pickers: s.pickers, lines: linesFor(s.id).map(x => ({ ...x })) };
  };
  R.admin_spot_start = a => { const open = spots.find(x => x.load_id === a.p_load_id && x.status === 'open'); if (open) return open.id;
    const id = spots.length + 1, l = F.loads.find(x => x.id === a.p_load_id);
    spots.unshift({ id, load_id: a.p_load_id, load_nbr: l ? l.load_nbr : lnbr('AM', a.p_load_id), kind: a.p_kind, status: 'open', outcome: null, differ: 0, lines: 6, uncounted: 6, pickers: [P[0]], checker: null, by: 'Sam Sample', started_at: nowIso() });
    spotLines[id] = linesFor(id).map(x => ({ ...x, counted: null, note: '' })); return id; };
  R.admin_spot_random = () => 3;
  R.admin_spot_count = a => { const x = linesFor(a.p_id).find(y => y.inventory_id === a.p_inventory_id); if (x) { x.counted = a.p_counted; x.note = a.p_note; } };
  R.admin_spot_add_line = a => { linesFor(a.p_id).push({ inventory_id: a.p_inventory_id, description: 'Added item', extra: true, required: 0, expected: 0, counted: a.p_counted, note: '' }); };
  R.admin_spot_finish = a => { const s = spots.find(x => x.id === a.p_id); const left = linesFor(a.p_id).filter(x => x.counted == null).length;
    if (!a.p_outcome && left) throw new Error(left + ' lines not counted yet');
    Object.assign(s, { status: 'done', outcome: a.p_outcome || 'pass', finished_at: nowIso() }); return { outcome: s.outcome }; };
  R.admin_spot_cancel = a => { spots.find(x => x.id === a.p_id).status = 'cancelled'; };
  R.admin_spot_beat = R.admin_review_beat = R.admin_review_end = () => null;

  // ---- Sync health ----
  R.admin_sync_health = () => ({
    queue: { writes_waiting: 2, confirms_waiting: 1, invoices_queued: 4, leases: [{ target: 'live', job: 'sync_live_lines' }] },
    http_last_hour: { ok: 42, failed: 3 },
    fresh: { shipments: at(-3), shipment_lines: at(-4), invoices: at(-48), so_ordered_items: at(-6), ship_via_codes: at(-70), customers: at(-2000) },
    attention: [
      { at: at(-33), kind: 'write_failed', load_id: 5, load_nbr: lnbr('PM', 5), note: 'DEMO50152: Acumatica did not answer (sample)' },
      { at: at(-140), kind: 'invoice_waiting', shipment_nbr: 'DEMO50113', note: 'Queued for more than two hours; the customer is on credit hold in this made-up example' },
    ],
    http_failures: [
      { at: at(-12), status: 504, body: '{"error":"upstream_request_timeout","detail":"The made-up server took longer than 150 seconds to answer this sample request"}' },
      { at: at(-55), timed_out: true, error: 'Timeout of 5000 ms reached' },
      { at: at(-190), status: 500, body: 'InternalServerError_sample_with_one_very_long_unbroken_token_0123456789012345678901234567890123456789' },
    ],
    jobs: [
      ['dispatch-sync-shipments', '*/5 10-23 * * *', true, -3, 'succeeded'], ['dispatch-sync-shipment-lines', '2-57/5 10-23 * * *', true, -4, 'succeeded'],
      ['dispatch-sync-invoices', '*/5 10-23,0-1 * * *', true, -48, 'failed'], ['dispatch-sync-so-ordered-items', '*/5 * * * *', true, -6, 'succeeded'],
      ['dispatch-sync-ship-via-codes', '17 * * * *', true, -70, 'succeeded'], ['dispatch-old-nightly-job', '0 6 * * *', false, -9000, null],
    ].map(([name, schedule, active, m, last_status]) => ({ name, schedule, active, last_start: at(m), last_status, last_message: last_status === 'failed' ? 'ERROR: canceling statement due to statement timeout (sample)' : '' })),
  });
  R.admin_run_sync = () => null;
  R.dispatch_release_unchecked = a => { const l = F.loads.find(x => x.id === a.p_load_id); if (l) Object.assign(l, { released_at: nowIso(), released_name: 'Sam Sample', released_reason: a.p_reason }); };

  // ---- Loading bay ----
  const bay = { enabled: true, lat: 1.23456, lng: -2.34567, radius_m: 120, max_accuracy_m: 100, calibrated_accuracy_m: 12, calibrated_by: 'Sam Sample', calibrated_at: at(-4000) };
  F.tables.bay_settings = [bay];
  F.tables.bay_scans = [
    ['arrival', 'qr', 'DEMO TRK A', 'Delroy Invented-Driver', 34, true], ['departure', 'manual', 'DEMO TRK B', null, null, true],
    ['departure', 'qr', 'DEMO TRK C', 'Winsome Made-Up-Person', 61, true, 'no_arrival'], ['arrival', 'qr', 'DEMO TRK D', 'Errol Sample', 940, false],
  ].map(([kind, source, ship_via, driver_name, distance_m, accepted, flag], i) => ({ kind, source, ship_via, driver_name, actor_name: driver_name ? null : 'Dana Placeholder', distance_m, accepted, flag, at: at(-18 - i * 41), reject_reason: accepted ? null : 'Too far from the bay' }));
  R.bay_mark = a => { const l = F.loads.find(x => x.id === a.p_load); if (l) l[a.p_kind === 'arrival' ? 'bay_arrived_at' : 'bay_left_at'] = a.p_clear ? null : nowIso(); };
  R.bay_set = a => { if (a.p_enabled != null) bay.enabled = a.p_enabled; if (a.p_radius != null) bay.radius_m = a.p_radius; };
  R.bay_calibrate = a => Object.assign(bay, { lat: a.p_lat, lng: a.p_lng, calibrated_accuracy_m: a.p_accuracy, calibrated_at: nowIso() });
  R.bay_test = () => ({ distance_m: 18, radius_m: bay.radius_m, inside: true });
  // The shared stand-in has no .single(); add it for bay_settings. The QR library comes from a CDN, so draw a
  // placeholder pattern if it can't load (it replaces this when it does).
  const make = window.supabase.createClient;
  window.supabase.createClient = (...args) => {
    const c = make(...args), from = c.from;
    c.from = name => {
      const q = from(name);
      if (name === 'bay_settings') q.single = () => ({ then: (ok, bad) => q.then(r => ({ data: r.data[0], error: null })).then(ok, bad) });
      return q;
    };
    return c;
  };
  if (!window.qrcode) window.qrcode = () => ({ addData() {}, make() {}, createSvgTag() {
    let d = '';
    for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) if ((x * 7 + y * 11 + x * y) % 3 === 0) d += `M${x} ${y}h1v1h-1z`;
    return `<svg viewBox="0 0 21 21" width="100%" aria-label="Sample QR"><path d="${d}" fill="#000"/></svg>`;
  } });
  // Links that only change the tab on the Admin screen (#load=3) stay on the screen.
  if (/^Admin/.test(document.title)) window.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (a) { e.preventDefault(); e.stopPropagation(); location.hash = a.getAttribute('href'); }
  }, true);

  // ---- Dashboard ----
  const dash = [
    [1, 'AM', 'done', 'DEMO TRK A', 6, 6, 'confirmed', 22, 22, 4, 4, 0, 6, 0], [2, 'AM', 'done', 'DEMO TRK B', 5, 2, 'confirmed', 18, 18, 4, 4, 1, 5, 2],
    [3, 'AM', 'done', 'DEMO TRK C', 7, 0, 'checking', 25, 25, 4, 4, 2, 0, 0], [4, 'AM', 'partial', 'DEMO TRK D', 4, 0, 'partial', 12, 12, 3, 3, 0, 2, 0],
    [5, 'PM', 'done', 'DEMO TRK A', 5, 0, null, 19, 8, 4, 1, 0, 0, 0], [6, 'PM', 'done', 'DEMO TRK B', 3, 0, null, 11, 0, 3, 0, 0, 0, 0],
    [7, 'PM', 'writing', 'DEMO TRK C', 2, 0, null, 0, 0, 0, 0, 0, 0, 0], [8, 'PM', 'ready', null, 4, 0, null, 0, 0, 0, 0, 0, 0, 0], [9, 'PM', 'draft', null, 3, 0, null, 0, 0, 0, 0, 0, 0, 0],
  ].map(([id, wave, status, ship_via, shipments, invoiced, check_status, items, picked, areas, areas_done, short, confirmed, invoice_queued]) =>
    ({ id, load_nbr: lnbr(wave, id), wave, status, ship_via, truck_type: id % 3 ? '5 Ton' : '10 Ton', shipments, invoiced, check_status, items, picked, areas, areas_done, short, confirmed, invoice_queued }));
  R.dispatch_ops_summary = () => ({
    orders: { new_today: 68, completed_today: 21, by_status: [['Open', 142], ['Shipping', 37], ['Back Order', 19], ['On Hold', 6], ['Credit Hold', 3], ['Completed', 21]].map(([status, orders]) => ({ status, orders })) },
    shipments: { older_active: 14, by_status: [['Open', 31], ['On Hold', 4], ['Confirmed', 18], ['Completed', 9], ['Invoiced', 12], ['Cancelled', 1]].map(([status, n]) => ({ status, n })) },
    loads: dash, free: 8,
  });
  const done = i => dash[i - 1];
  R.dispatch_ops_detail = () => ({
    issues: [{ kind: 'write', load_nbr: lnbr('AM', 4), shipment_nbr: 'DEMO50141', detail: 'Acumatica did not answer (sample)' },
      { kind: 'invoice', load_nbr: lnbr('AM', 2), shipment_nbr: 'DEMO50122', detail: 'Customer is on credit hold, so the invoice could not be prepared (sample)' }],
    loads: [1, 2, 3, 4, 5, 6].map(i => ({ id: done(i).id, locked_at: at(-320 + i * 20), first_pick_at: i < 6 ? at(-290 + i * 22) : null, last_pick_at: i < 6 ? at(-240 + i * 25) : null,
      checked_at: i < 4 ? at(-160 + i * 20) : null, confirmed_at: i < 3 ? at(-100 + i * 15) : null, invoiced_at: i === 1 ? at(-20) : null })),
    queue: { oldest: at(-9), writes: 1, confirms: 1, invoices: 2 }, syncs: { shipments_at: at(-3) },
    areas: [1, 2, 3, 4, 0].map((area, i) => ({ area, items: 31 - i * 5, picked: 28 - i * 6, units: 420 - i * 70, units_picked: 390 - i * 90, loads: 6 - i, short: i === 1 ? 2 : i === 2 ? 1 : 0 })),
    pickers: P.map((name, i) => ({ name, items: 41 - i * 9, units: 530 - i * 110, last_at: at(-6 - i * 14) })),
    truckers: [['DEMO TRK A', 'Demo Trucker A', 38], ['DEMO TRK B', 'Demonstration Haulage and Distribution Company Limited', 31], ['DEMO TRK C', 'Demo Trucker C', 22], ['DEMO TRK D', 'Demo Trucker D', 9]]
      .map(([ship_via, description, loads]) => ({ ship_via, description, loads, shipments: loads * 5, customers: loads * 3, volume: loads * 311, value: loads * 812345 })),
  });

  // The Cancel shipment / Cancel load buttons: answer "done", with something to take back.
  const acu = F.functions['dispatch-acu'];
  F.functions['dispatch-acu'] = b => b.action === 'cancel_shipment'
    ? { ok: true, touched: true, lines: [{ qty: 6, description: 'Sample Crackers Original 12 x 200g', inventory_id: 'SAM-1001' }, { qty: 2, description: 'Placeholder Cooking Oil 12 x 1L', inventory_id: 'SAM-5001' }] }
    : acu && acu(b);
})();
