// Stock count control desk. See docs/stock-count-spec.md.
'use strict';
const X = { events: [], ev: null, admin: false, st: null, items: null, itemMap: null, checked: new Set(), people: new Map(), varOk: new Map(), linePeople: new Map(), sort: {}, filt: {}, issue: 'counts', x: { staff: [], teams: [], counting: {}, requests: [], issues: [] }, knownReq: null, vsite: null, bymode: 'bay', bfilter: 'all', open: new Set(), more: 1, zsel: new Set(), showRemoved: false, tab: 'board', bsite: null, bshow: 'all', bq: '', rsite: null, itype: { products: '', counts: '' }, isel: new Set(), paper: { site: null, bay: null, col: 1, extra: {} }, vq: '', vonly: 'all', bayFilter: '',
  baySite: null, bayText: '', sel: new Set(),
  zeros: true, backup: false, lastBackup: 0, busy: false, photoUrls: {} };
const TABS = [['board', 'Board'], ['approvals', 'Approvals'], ['teams', 'Teams'], ['variance', 'Counts & variance'], ['issues', 'Issues'], ['paper', 'Paper Entry'], ['setup', 'Settings'], ['finish', 'Finish']];
const ST = { not_started: 'Not started', counting: 'Counting', ready: 'Ready for count 2', recount: 'Recount', supervisor: 'Supervisor', done: 'Done', closed: 'Closed' };
const $ = id => document.getElementById(id);
const rpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args || {}); if (error) throw error; return data; };
const n2 = n => n == null ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const signed = (n, f) => `<span class="${n < 0 ? 'neg' : n > 0 ? 'pos' : ''}">${n > 0 ? '+' : ''}${(f || n2)(n)}</span>`;
const jd = n => (n < 0 ? '-' : '') + 'J$' + Math.round(Math.abs(n)).toLocaleString('en-US');
const ago = iso => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 90 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };

// ---------------------------------------------------------------- data
async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    gate(`<h2>Stock Count</h2><p>Sign in with your DFL Microsoft account.</p><button class="btn primary ms" id="signin">${MS_LOGO}Sign in with Microsoft</button>`);
    $('signin').onclick = signIn; return;
  }
  const { data: me, error } = await sb.rpc('dispatch_me');
  if (error) { gate(`<h2>Something went wrong</h2><p>${esc(errMsg(error))}</p>`); return; }
  if (!me.roles.some(r => r === 'stockcount' || r === 'stockcount_admin')) {
    gate(`<h2>No stock count access</h2><p>You're signed in as <b>${esc(session.user.email)}</b>. Ask an administrator for the Stock count role.</p><button class="btn" onclick="signOut()">Sign out</button>`); return;
  }
  D.me = me;
  drawChrome({ title: 'Stock Count', page: 'stockcount', name: me.name || session.user.email, roles: me.roles });
  $('app').innerHTML = '<div id="main">' + skeleton(3) + '</div>';
  try { await loadEvents(); await refresh(true); } catch (e) { $('main').innerHTML = errBox(e, "Couldn't load the count"); return; }
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  setInterval(() => { if (X.backup && X.st && Date.now() - X.lastBackup > 3600e3) exportFull(true).catch(() => {}); }, 60000);
  X.lastBackup = Date.now();
  try { X.backup = localStorage.getItem('sc-backup') === '1'; } catch (e) {}
  if (X.tab === 'finish') render();
}
async function loadEvents() {
  const r = await rpc('sc_desk_events');
  X.events = r.events; X.admin = r.admin;
  let saved = null; try { saved = +localStorage.getItem('sc-event'); } catch (e) {}
  X.ev = (X.events.find(e => e.id === saved) || X.events.find(e => !e.closed) || X.events[0] || {}).id || null;
}
async function refresh(force) {
  if (!X.ev) { render(); return; }
  if (!force && (X.busy || $('dlg').open || (document.activeElement && document.activeElement.id !== 'bsearch' && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)))) return;
  if (!force && X.loading) return;
  X.loading = true;
  try {
    const st = await rpc('sc_desk_state', { p_event: X.ev });
    if (!X.items || X.itemsFor !== X.ev + '|' + st.event.snapshot_at) {
      X.items = await rpc('sc_desk_items', { p_event: X.ev });
      X.itemMap = new Map(X.items.map(i => [i[0], { id: i[0], desc: i[1], status: i[2], cost: Number(i[3]), cls: i[4] }]));
      X.itemsFor = X.ev + '|' + st.event.snapshot_at;
    }
    const [checked, people, varOk, extra, dismissed] = await Promise.all([rpc('sc_checked_items', { p_event: X.ev }), rpc('sc_bay_people', { p_event: X.ev }), rpc('sc_var_accepted', { p_event: X.ev }), rpc('sc_desk_extra', { p_event: X.ev }), rpc('sc_dismissed_keys', { p_event: X.ev })]);
    X.dismissed = new Set(dismissed);
    X.x = extra;
    X.varOk = new Map(varOk.map(([s, i, f]) => [s + '|' + i, Number(f)]));
    X.checked = new Set(checked); X.people = new Map(); X.linePeople = new Map();
    people.forEach(([b, n, p, line]) => { addNames(X.people, b + '|' + n, p); addNames(X.linePeople, line, p); });
    X.st = st; prepare(); announce();
    // A tablet's "last seen" moves on every check-in; compare it to the minute.
    const sig = JSON.stringify([X.ev, { ...st, devices: st.devices.map(d => ({ ...d, last_seen: String(d.last_seen).slice(0, 16) })) }, checked, people, varOk, extra]);
    if (force || sig !== X.sig) { X.sig = sig; render(); }
    else { const u = $('updated'); if (u) u.textContent = updatedText(); }
  } catch (e) {
    if (/No such count/.test(e.message || '')) { await reloadEvents(); }   // someone else deleted it
    else { if (force) throw e; toast(errMsg(e), true); }
  }
  finally { X.loading = false; }
}
// Indexes used by every tab.
function prepare() {
  const s = X.st;
  X.siteById = new Map(s.sites.map(x => [x.id, x]));
  X.bayById = new Map(s.bays.map(x => [x.id, x]));
  X.lineById = new Map(s.lines.map(x => [x.id, x]));
  X.bookBy = new Map(s.book.map(([w, i, q]) => [w + '|' + i, Number(q)]));
  X.linesByBay = new Map();
  s.lines.forEach(l => { if (!X.linesByBay.has(l.bay)) X.linesByBay.set(l.bay, []); X.linesByBay.get(l.bay).push(l); });
  X.zeroSet = new Set(s.zeros.map(z => z.site_id + '|' + z.inventory_id));
}
const item = id => X.itemMap.get(id) || { id, desc: id, cost: 0, status: '' };
const lineName = l => l.item ? item(l.item).desc : `${l.tag}: ${l.label || 'unidentified'}`;
const bayName = b => { const s = X.siteById.get(b.site_id); return b.hidden ? s.name : `${b.name}${X.st.sites.filter(x => x.uses_bays).length > 1 ? ' (' + s.name + ')' : ''}`; };
const lineCost = l => { const v = Object.values(l.vals).map(Number); return v.length ? (Math.max(...v) - Math.min(...v, v.length < 2 ? 0 : Infinity)) * (l.item ? item(l.item).cost : 0) : 0; };

// Per item per site: book, final (sum over bays), whether anything is still unsettled.
function rollup() {
  const out = new Map();
  const get = id => { if (!out.has(id)) out.set(id, { id, sites: new Map() }); return out.get(id); };
  const cell = (id, site) => { const r = get(id); if (!r.sites.has(site.id)) r.sites.set(site.id, { site, book: X.bookBy.get(site.code + '|' + id) || 0, final: 0, pending: false, lines: [] }); return r.sites.get(site.id); };
  X.st.sites.forEach(site => X.st.book.forEach(([w, i, q]) => { if (w === site.code && Number(q) !== 0) cell(i, site); }));
  X.st.lines.forEach(l => {
    if (!l.item || l.status === 'excluded') return;
    const b = X.bayById.get(l.bay); if (b.closed_at) return;
    const c = cell(l.item, X.siteById.get(b.site_id));
    c.lines.push(l);
    if (l.status === 'done') c.final += Number(l.final); else c.pending = true;
  });
  out.forEach(r => {
    r.book = 0; r.final = 0; r.var = 0; r.pending = false; r.counted = false; let up = false, down = false;
    r.sites.forEach(c => {
      c.zero = X.zeroSet.has(c.site.id + '|' + r.id);
      c.known = !c.pending && (c.lines.length > 0 || c.zero);
      r.book += c.book;
      if (c.pending) r.pending = true;
      if (c.known) { r.counted = true; r.final += c.final; c.var = c.final - c.book; r.var += c.var; if (c.var > 0) up = true; if (c.var < 0) down = true; }
    });
    r.cost = item(r.id).cost; r.value = r.var * r.cost; r.offset = up && down;
  });
  // Stock the system holds in warehouses nobody counts. It is all to be zeroed.
  const others = otherBook();
  others.forEach(o => o.items.forEach(([i, q]) => { const r = get(i); if (!r.other) r.other = []; r.other.push({ w: o.w, qty: q }); }));
  out.forEach(r => {
    if (!r.other) r.other = [];
    if (r.cost === undefined) Object.assign(r, { cost: item(r.id).cost, book: 0, final: 0, var: 0, value: 0, pending: false, counted: false, offset: false });
    // Against the entire book: every warehouse, and anything nobody counted is zero.
    const book = r.book + r.other.reduce((a, o) => a + o.qty, 0), v = r.final - book;
    r.all = { book, final: r.final, var: v, value: v * r.cost, settled: !r.pending };
  });
  return [...out.values()];
}
// Book stock by warehouse for those that are not one of the counted sites.
function otherBook() {
  const counted = new Set(X.st.sites.map(s => s.code)), by = new Map();
  X.st.book.forEach(([w, i, q]) => {
    if (counted.has(w) || Number(q) === 0) return;
    if (!by.has(w)) by.set(w, []);
    by.get(w).push([i, Number(q)]);
  });
  return [...by].map(([w, items]) => ({ w, items })).sort((a, b) => a.w.localeCompare(b.w));
}
// Book against count for every warehouse the system holds stock in.
function bookByWarehouse(rows) {
  const by = new Map(), get = w => by.get(w) || by.set(w, { book: 0, count: 0, bookValue: 0, countValue: 0 }).get(w);
  X.st.book.forEach(([w, i, q]) => { if (Number(q) !== 0) { const t = get(w); t.book += Number(q); t.bookValue += Number(q) * item(i).cost; } });
  rows.forEach(r => r.sites.forEach(c => { if (c.final) { const t = get(c.site.code); t.count += c.final; t.countValue += c.final * r.cost; } }));
  const counted = w => X.st.sites.some(s => s.code === w);
  const list = [...by].sort((a, b) => b[1].bookValue - a[1].bookValue), total = { book: 0, count: 0, bookValue: 0, countValue: 0 };
  list.forEach(([, t]) => Object.keys(total).forEach(k => { total[k] += t[k]; }));
  const cells = t => `<td class="r">${n2(t.book)}</td><td class="r">${n2(t.count)}</td><td class="r">${signed(t.count - t.book)}</td><td class="r">${jd(t.bookValue)}</td><td class="r">${jd(t.countValue)}</td><td class="r">${signed(t.countValue - t.bookValue, jd)}</td>`;
  return `<div class="card panel scroll"><h3>Warehouse Variance summary</h3><table class="t"><tr><th>Warehouse</th><th class="r">Book qty</th><th class="r">Count qty</th><th class="r">Qty variance</th><th class="r">Book value</th><th class="r">Count value</th><th class="r">Value variance</th><th></th></tr>
    ${list.map(([w, t]) => `<tr><td>${esc(w)}</td>${cells(t)}<td>${counted(w) ? '<span class="pill ok">Counted</span>' : '<span class="pill warn">To be zeroed</span>'}</td></tr>`).join('')}
    <tr style="font-weight:700"><td>Total</td>${cells(total)}<td></td></tr></table></div>`;
}
function notFound() {
  const have = new Set();
  X.st.lines.forEach(l => { if (l.item && l.status !== 'excluded') have.add(X.bayById.get(l.bay).site_id + '|' + l.item); });
  const rows = [];
  X.st.sites.forEach(site => X.st.book.forEach(([w, i, q]) => {
    if (w === site.code && Number(q) > 0 && !have.has(site.id + '|' + i) && !X.zeroSet.has(site.id + '|' + i))
      rows.push({ site, id: i, qty: Number(q), value: Number(q) * item(i).cost });
  }));
  return rows.sort((a, b) => b.value - a.value);
}

// The list of counts changed (renamed or deleted); move to another one if this one is gone.
async function reloadEvents() {
  const r = await rpc('sc_desk_events'); X.events = r.events; X.admin = r.admin;
  if (X.events.some(e => e.id === X.ev)) return render();
  X.ev = (X.events.find(e => !e.closed) || X.events[0] || {}).id || null;
  X.st = null; X.items = null; X.open = new Set(); X.zsel = new Set(); X.sel = new Set(); X.vsite = null; X.loading = false;
  await refresh(true);
}

// ---------------------------------------------------------------- approvals
// Tablets waiting on the desk: bay requests, and new devices when joining by name.
const waiting = () => X.x.requests.length + X.st.devices.filter(d => !d.approved && !d.revoked).length;
function announce() {
  const ids = X.x.requests.map(r => 'r' + r.id).concat(X.st.devices.filter(d => !d.approved && !d.revoked).map(d => 'd' + d.id));
  if (X.knownReq && ids.some(i => !X.knownReq.has(i))) toast('A team is waiting for approval');
  X.knownReq = new Set(ids);
  document.title = (ids.length ? `(${ids.length}) ` : '') + 'Stock count';
}

// ---------------------------------------------------------------- needs attention
// Over or short by more than the set value and not yet accepted. A bay warehouse looks short until every bay is
// done, so shortages there wait until then; anything over is raised at once.
function largeVars() {
  const limit = Number(X.st.event.var_value_limit);
  if (!limit) return [];
  const finished = new Map(X.st.sites.map(s => {
    if (!s.uses_bays) return [s.id, true];
    const bays = X.st.bays.filter(b => b.site_id === s.id && !b.closed_at && !b.hidden);
    return [s.id, bays.length > 0 && bays.every(b => b.status === 'done')];
  }));
  const out = [];
  rollup().forEach(r => r.sites.forEach(c => {
    if (!c.known || c.zero || c.site.closed_at) return;
    const value = c.var * r.cost;
    if (Math.abs(value) <= limit || (c.var < 0 && !finished.get(c.site.id))) return;
    if (X.varOk.get(c.site.id + '|' + r.id) === c.final) return;
    out.push({ id: r.id, site: c.site, c, value });
  }));
  return out.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}
function bigVarDialog(siteId, id) {
  const v = largeVars().find(x => x.site.id === siteId && x.id === id);
  if (!v) return toast('That one is no longer flagged');
  const d = dialog(`<h2>${esc(item(id).desc)}</h2><p><span class="muted">ID ${esc(id)} · ${esc(v.site.name)}</span></p>
    <p>Book ${n2(v.c.book)}, counted ${n2(v.c.final)}: ${signed(v.c.var)} cases, ${signed(v.value, jd)}.</p>
    <table class="t">${v.c.lines.map(l => `<tr class="click" data-line="${l.id}"><td>${X.bayById.get(l.bay).hidden ? 'Count lines' : 'Bay ' + esc(X.bayById.get(l.bay).name)}</td><td class="r">${n2(l.final)}</td></tr>`).join('')}</table>
    <div class="btns"><button class="btn" data-a="recount" data-item="${esc(id)}" data-site="${siteId}">Send for recount</button><button class="btn primary" id="okvar">The figure is right</button><button class="btn" data-x>Close</button></div>`);
  d.querySelectorAll('[data-line]').forEach(tr => tr.onclick = () => lineDialog(+tr.dataset.line));
  d.querySelector('#okvar').onclick = () => run('sc_var_accept', { p_site: siteId, p_item: id, p_final: v.c.final }, 'Accepted');
}

// Items that are not Active, have cases counted, and nobody at the desk has confirmed.
function nonActive() {
  const out = new Map();
  X.st.lines.forEach(l => {
    if (!l.item || l.status === 'excluded' || X.checked.has(l.item) || item(l.item).status === 'Active') return;
    if (!(Number(l.final) > 0 || Object.values(l.vals).some(v => Number(v) > 0))) return;
    if (!out.has(l.item)) out.set(l.item, []);
    out.get(l.item).push(l);
  });
  return [...out];
}
function nonActiveDialog(id) {
  const lines = (nonActive().find(x => x[0] === id) || [id, []])[1], it = item(id);
  const d = dialog(`<h2>${esc(it.desc)}</h2><p><span class="pill bad">${esc(it.status || 'No status')}</span> <span class="muted">ID ${esc(id)}</span></p>
    <p class="muted">Check the team picked the right item. It may need to be made active in Acumatica before the upload. If it is the wrong item, open the bay line and void the figure.</p>
    <table class="t">${lines.map(l => `<tr class="click" data-line="${l.id}"><td>${esc(bayName(X.bayById.get(l.bay)))}</td><td class="r">${Object.entries(l.vals).map(([n, q]) => `count ${n}: ${n2(q)}`).join(', ')}</td></tr>`).join('')}</table>
    <div class="btns"><button class="btn primary" id="okitem">Yes, this item is correct</button><button class="btn" data-x>Close</button></div>`);
  d.querySelectorAll('[data-line]').forEach(tr => tr.onclick = () => lineDialog(+tr.dataset.line));
  d.querySelector('#okitem').onclick = () => run('sc_item_check', { p_event: X.ev, p_item: id }, 'Confirmed');
}

function attention() {
  const s = X.st, out = [];
  // Anything about which product it is goes to the Products list; the rest is about the counting.
  const add = (rank, type, key, title, sub, btn, data, bulk, sites = null) => out.push({ rank, type, key, title, sub, btn, data, bulk, sites, products: /data-a="(nonactive|report)"/.test(data) });
  const at = (...bays) => { const ids = bays.map(id => (X.bayById.get(+id) || {}).site_id).filter(Boolean); return ids.length ? [...new Set(ids)] : null; };
  // Some buttons clear the whole count, whichever warehouse is picked, and have to say so.
  const everywhere = X.rsite ? ' (every warehouse)' : '';
  X.x.issues.forEach(i => { const b = X.bayById.get(i.bay); add(i.kind === 'Send a supervisor' ? 0 : 1, i.kind, 'issue:' + i.id, `${i.kind}${b ? ': bay ' + bayName(b) : ''}`,
    `${i.note ? i.note + ' · ' : ''}${i.people.join(', ')} · ${ago(i.at)}`, 'Done', `data-a="resolve" data-id="${i.id}"`, { kind: 'resolve', id: i.id }, at(i.bay)); });
  s.held.forEach(h => add(1, 'Two tablets', `held:${h.round}:${h.device}`, `Two tablets counted bay ${bayName(X.bayById.get(h.bay))} (count ${h.n}) without seeing each other`, `${h.people.join(', ')} · ${h.entries} figures on hold`, 'Sort out', `data-a="held" data-round="${h.round}" data-dev="${h.device}"`, undefined, at(h.bay)));
  s.rejects.forEach((r, i) => add(1, 'Not saved', 'reject:' + i, `An action from ${r.device || 'a tablet'} could not be saved`, `${r.error} · ${JSON.stringify({ type: r.payload.type, key: r.payload.key, qty: r.payload.qty, bay: (X.bayById.get(+r.payload.bay_id) || {}).name })}`, 'Dismiss all' + everywhere, 'data-a="ack" data-w="rejects"', { kind: 'ack', id: 'rejects' }, at(r.payload.bay_id)));
  s.lines.filter(l => l.status === 'supervisor').forEach(l => add(2, 'No two counts agree', 'line:' + l.id, `No two counts agree: ${lineName(l)}`, `Bay ${bayName(X.bayById.get(l.bay))} · counts ${Object.values(l.vals).join(', ')}`, 'Decide', `data-a="line" data-id="${l.id}"`, undefined, at(l.bay)));
  nonActive().forEach(([id, lines]) => add(3, 'Non-active item', 'na:' + id, `Non-active: ${item(id).desc}`,
    `${item(id).status || 'No status'} · ${[...new Set(lines.map(l => bayName(X.bayById.get(l.bay))))].join(', ')}`, 'Check', `data-a="nonactive" data-id="${esc(id)}"`, { kind: 'check', id }, at(...lines.map(l => l.bay))));
  largeVars().forEach(v => add(3, 'Large variance', `var:${v.site.id}:${v.id}:${v.c.final}`, `Large variance: ${item(v.id).desc}`,
    `${v.site.name} · book ${n2(v.c.book)}, counted ${n2(v.c.final)} · ${jd(v.value)}`, 'Review', `data-a="bigvar" data-site="${v.site.id}" data-id="${esc(v.id)}"`, { kind: 'dismiss' }, [v.site.id]));
  s.reports.forEach(r => { const b = X.bayById.get(r.bay_id); add(3, 'Wrong item', 'report:' + r.id, `Wrong item reported in bay ${bayName(b)}`, `Listed: ${r.from_key.startsWith('U:') ? 'unidentified' : item(r.from_key).desc} → team says: ${item(r.to_key).desc}`, 'Review', `data-a="report" data-id="${r.id}"`, undefined, at(r.bay_id)); });
  if (s.late.length) add(3, 'Late figures', 'late', `${s.late.length} figure(s) arrived after a bay was submitted`, 'They are included. Check the bay: ' + [...new Set(s.late.map(x => bayName(X.bayById.get(x.bay))))].join(', '), 'Seen' + everywhere, 'data-a="ack" data-w="late"', { kind: 'ack', id: 'late' }, at(...s.late.map(x => x.bay)));
  s.lines.filter(l => l.status === 'recount').sort((a, b) => lineCost(b) - lineCost(a)).forEach(l => add(4, 'Recount', 'recount:' + l.id, `Recount: ${lineName(l)}`, `Bay ${bayName(X.bayById.get(l.bay))} · counts ${Object.values(l.vals).join(', ')} · about ${jd(lineCost(l))} apart`, 'Open', `data-a="line" data-id="${l.id}"`, { kind: 'print', id: l.id }, at(l.bay)));
  s.bays.filter(b => b.overlap.length && !b.closed_at).forEach(b => add(5, 'Same person twice', `overlap:${b.id}:${b.overlap.join(',')}`, `Same person in two counts: bay ${bayName(b)}`, b.overlap.join(', '), 'Open', `data-a="bay" data-id="${b.id}"`, { kind: 'dismiss' }, [b.site_id]));
  s.bays.filter(b => b.status === 'counting' && !b.hidden && b.last && Date.now() - new Date(b.last) > s.event.idle_minutes * 60000).forEach(b => add(5, 'Idle bay', `idle:${b.id}:${b.last}`, `Bay ${bayName(b)} has been idle`, `Last figure ${ago(b.last)}`, 'Open', `data-a="bay" data-id="${b.id}"`, { kind: 'dismiss' }, [b.site_id]));
  s.devices.filter(d => d.approved && !d.revoked && Date.now() - new Date(d.last_seen) > s.event.silent_minutes * 60000).forEach(d => add(6, 'Silent tablet', `silent:${d.id}:${d.last_seen}`, `${d.name || d.people.join(', ')} has not reported since ${ago(d.last_seen)}`, d.unsent ? `${d.unsent} not sent at last contact` : '', 'Device', `data-a="device" data-id="${d.id}"`, { kind: 'dismiss' }, teamSites(d.id)));
  return out.filter(a => !(a.bulk && a.bulk.kind === 'dismiss' && X.dismissed.has(a.key))).sort((a, b) => a.rank - b.rank);
}

// ---------------------------------------------------------------- render
const tickBox = key => `<input type="checkbox" class="ik" data-key="${esc(key)}" aria-label="Tick" ${X.isel.has(key) ? 'checked' : ''}>`;
const attRow = a => `<div class="att">${a.bulk ? tickBox(a.key) : '<span class="nk"></span>'}<div class="grow"><b>${esc(a.title)}</b><div class="muted">${esc(a.sub)}</div></div>${
  a.bulk && a.bulk.kind === 'dismiss' ? `<button class="btn small" data-a="dismiss" data-key="${esc(a.key)}">Done</button>` : ''}<button class="btn small" ${a.data}>${a.btn}</button></div>`;

// ---------------------------------------------------------------- issue lists: filter by type, act on the ticked ones
const UNKNOWN = 'Could not find';
// The Issues page warehouse filter (X.rsite). Anything not tied to one warehouse shows under all of them.
// The bulk buttons work on what is shown, so they follow it too.
const inSite = siteId => !X.rsite || siteId === X.rsite;
const rowInSite = a => !X.rsite || !a.sites || a.sites.includes(X.rsite);
const bayInSite = bayId => inSite((X.bayById.get(bayId) || {}).site_id);
const teamSites = device => { const t = X.x.teams.find(x => x.device === device); return t && t.site ? [t.site] : null; };
const openUnknowns = () => X.st.unknowns.filter(u => u.status !== 'matched' && u.status !== 'not_stock' && bayInSite(u.bay_id));
// What is on screen for this list and type, in the shape the bulk buttons work on.
function issueRows(tab, att = attention()) {
  const type = X.itype[tab], rows = att.filter(a => rowInSite(a) && a.products === (tab === 'products') && (!type || a.type === type));
  const unk = tab === 'products' && (!type || type === UNKNOWN) ? openUnknowns().map(u => ({ key: 'unk:' + u.id, bulk: { kind: 'notstock', id: u.id } })) : [];
  return rows.concat(unk);
}
function typeChips(tab, list) {
  const counts = new Map(); list.forEach(a => counts.set(a.type, (counts.get(a.type) || 0) + 1));
  if (tab === 'products' && openUnknowns().length) counts.set(UNKNOWN, openUnknowns().length);
  if (X.itype[tab] && !counts.has(X.itype[tab])) X.itype[tab] = '';
  const total = [...counts.values()].reduce((a, n) => a + n, 0);
  return counts.size ? `<div class="bfilters"><span class="muted">Type:</span>${[['', 'All', total], ...[...counts].map(([k, n]) => [k, k, n])].map(([k, l, n]) => `<button class="chip ${X.itype[tab] === k ? 'on' : ''}" data-a="itype" data-k="${esc(k)}">${esc(l)} (${n})</button>`).join('')}</div>` : '';
}
const BULK = [['resolve', 'ack', 'dismiss', 'Mark done'], ['check', 'Confirm items correct'], ['print', 'Print recount sheet'], ['notstock', 'Not our stock']];
const ticked = tab => issueRows(tab).filter(r => r.bulk && X.isel.has(r.key));
function bulkBar(tab) {
  const can = issueRows(tab).filter(r => r.bulk);
  if (!can.length) return '';
  const sel = can.filter(r => X.isel.has(r.key));
  return `<div class="bar2"><label class="muted"><input type="checkbox" class="ikall" ${sel.length === can.length ? 'checked' : ''}> Tick all shown</label><span class="muted">${sel.length} ticked</span>${
    BULK.map(g => { const label = g[g.length - 1], kinds = g.slice(0, -1), n = sel.filter(r => kinds.includes(r.bulk.kind)).length;
      return n ? `<button class="btn small primary" data-a="bulk" data-k="${kinds[0]}">${label} (${n})</button>` : ''; }).join('')}</div>`;
}
async function bulkAct(what) {
  const tab = X.issue, group = BULK.find(g => g[0] === what), rows = ticked(tab).filter(r => group.slice(0, -1).includes(r.bulk.kind));
  if (!rows.length) return;
  if (what === 'print') return printRecounts(false, new Set(rows.map(r => r.bulk.id)));
  let reason = null;
  if (what === 'notstock') { reason = prompt(`Why are these ${rows.length} item(s) not our stock?`); if (!reason) return; }
  else if (!confirm(`${group[group.length - 1]}: ${rows.length} item(s)?`)) return;
  const of = k => rows.filter(r => r.bulk.kind === k);
  const ok = await act(async () => {
    for (const r of of('resolve')) await rpc('sc_issue_resolve', { p_id: r.bulk.id });
    for (const w of new Set(of('ack').map(r => r.bulk.id))) await rpc('sc_ack', { p_what: w, p_event: X.ev });
    if (of('dismiss').length) await rpc('sc_dismiss', { p_event: X.ev, p_keys: of('dismiss').map(r => r.key) });
    for (const r of of('check')) await rpc('sc_item_check', { p_event: X.ev, p_item: r.bulk.id });
    for (const r of of('notstock')) await rpc('sc_unknown_resolve', { p_unknown: r.bulk.id, p_how: 'not_stock', p_reason: reason });
  }, 'Done');
  if (ok) { rows.forEach(r => X.isel.delete(r.key)); render(); }
}
const whSelect = (id, cur) => `<select id="${id}" class="inline" aria-label="Warehouse"><option value="">Any warehouse</option>${X.st.sites.filter(x => x.uses_bays).map(x => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
// QR and code a tablet or phone needs to join; shown on Teams and Settings.
function joinCard() {
  const e = X.st.event, url = location.href.replace(/stockcount\.html.*$/, 'count/?code=' + e.code + (e.login_mode === 'names' ? '&by=names' : ''));
  let qr = ''; if (window.qrcode) { const q = qrcode(0, 'M'); q.addData(url); q.make(); qr = `<span class="qr">${q.createSvgTag(4, 0)}</span>`; }
  return `<div class="card panel"><h3>Join this count</h3><div class="bar2">${qr}<div><div>Code <span class="code">${esc(e.code)}</span></div>${e.login_mode === 'pin' ? '<div class="muted">Then each lead types their team PIN (Teams tab).</div>' : `<div>PIN <span class="code">${esc(e.pin)}</span></div>`}<div class="muted">${esc(url)}</div></div></div></div>`;
}
function teamDialog(id) {
  const t = X.x.teams.find(x => x.id === id);
  const d = dialog(`<h2>Change team</h2><label>Count lead</label><input id="el" list="staff" value="${esc(t.lead)}" maxlength="40"><label>Partner</label><input id="ep" list="staff" value="${esc(t.partner || '')}" maxlength="40">
    <label>Warehouse</label>${whSelect('ew', t.site)}
    <label><input type="checkbox" id="es" ${t.supervisor ? 'checked' : ''}> Supervisor (no approval to help on a busy bay)</label><p class="muted">The PIN stays the same. The tablet shows the new names within a few seconds.</p>
    <div class="btns"><button class="btn primary" id="ok">Save</button><button class="btn" data-x>Close</button></div>`);
  d.querySelector('#ok').onclick = () => run('sc_team_save', { p_event: X.ev, p: { id, lead: d.querySelector('#el').value, partner: d.querySelector('#ep').value, supervisor: d.querySelector('#es').checked, site: d.querySelector('#ew').value } }, 'Saved');
}
const updatedText = () => 'Updated ' + new Date().toLocaleTimeString('en-GB');
const setting = (name, help, control) => `<div class="setting"><div class="grow"><b>${name}</b><p class="muted">${help}</p></div>${control}</div>`;
const kindPill = k => k === 'live' ? '<span class="pill bad">LIVE COUNT</span>' : '<span class="pill warn">REHEARSAL</span>';
const aisleName = a => !a || a === 'Other' ? 'Other' : a === 'LO' ? 'Lower racks' : a === 'UP' ? 'Upper racks' : 'Aisle ' + a;
function render() {
  const m = $('main');
  const picker = `<div class="bar2"><select class="inline" id="evsel" ${X.events.length ? '' : 'hidden'}>${X.events.map(e => `<option value="${e.id}" ${e.id === X.ev ? 'selected' : ''}>${e.kind === 'live' ? 'LIVE' : 'REHEARSAL'} · ${esc(e.name)}${e.closed ? ' (closed)' : ''}</option>`).join('')}</select>
    ${X.ev ? kindPill((X.events.find(e => e.id === X.ev) || {}).kind) : ''}${X.admin ? '<button class="btn small" data-a="newevent">New count</button>' : ''}<span class="grow"></span><span class="muted" id="updated">${updatedText()}</span><button class="btn small" data-a="refresh">Refresh</button></div>`;
  if (!X.ev) { m.innerHTML = picker + emptyState('No count set up yet', 'Create one to start.'); bind(); return; }
  if (!X.st) return;
  const att = attention(), unk = X.st.unknowns.filter(u => u.status === 'open').length;
  const badge = { approvals: waiting(), issues: att.length + unk };
  const y = window.scrollY, typing = document.activeElement && document.activeElement.id === 'bsearch' ? document.activeElement.selectionStart : null;
  m.innerHTML = picker + `<div class="seg tabs">${TABS.map(([k, l]) => `<button data-a="tab" data-k="${k}" class="${X.tab === k ? 'on' : ''}">${l}${badge[k] ? `<span class="n">${badge[k]}</span>` : ''}</button>`).join('')}</div>
    <div id="view">${VIEWS[X.tab](att)}</div>${backToCount()}`;
  bind(); window.scrollTo(0, y);
  if (typing !== null && $('bsearch')) { $('bsearch').focus(); $('bsearch').setSelectionRange(typing, typing); }
}
function bind() {
  const sel = $('evsel');
  if (sel) sel.onchange = async () => { X.ev = +sel.value; X.bsite = null; X.bq = ''; X.bshow = 'all'; X.rsite = null; X.isel = new Set(); X.itype = { products: '', counts: '' }; X.st = null; X.items = null; X.open = new Set(); X.zsel = new Set(); X.sel = new Set(); X.vsite = null; X.more = 1; try { localStorage.setItem('sc-event', X.ev); } catch (e) {} await act(() => refresh(true)); };
  const vq = $('vq'); if (vq) vq.oninput = () => { X.vq = vq.value; X.more = 1; $('vbody').innerHTML = gridBody(); };
  document.querySelectorAll('[data-col]').forEach(el => { el[el.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { filters_()[el.dataset.col] = el.value; X.more = 1; $('vbody').innerHTML = gridBody(); }; });
  const bs = $('bsearch'); if (bs) bs.oninput = () => { X.bq = bs.value; $('bgrid').innerHTML = boardGrid(); };
  const rm = $('removed'); if (rm) rm.ontoggle = () => { X.showRemoved = rm.open; };
  if (X.tab === 'paper') bindPaper();
  const bt = $('baytext');
  if (bt) {
    bt.oninput = () => { X.bayText = bt.value; const p = bayPreview(); $('baypreview').innerHTML = p.html; $('bayadd').disabled = !p.fresh.length; };
    bt.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addBays(); } };
  }
}

// ---------------------------------------------------------------- recount list
// One row per bay that has items to count again, in warehouse and bay order.
function recountBays(siteId) {
  return X.st.bays.filter(b => !b.closed_at && (!siteId || b.site_id === siteId))
    .map(b => ({ b, lines: (X.linesByBay.get(b.id) || []).filter(l => l.status === 'recount' || l.status === 'supervisor').sort((a, c) => lineName(a).localeCompare(lineName(c))) }))
    .filter(r => r.lines.length);
}
const countsText = l => Object.entries(l.vals).map(([n, q]) => `count ${n}: <b>${n2(q)}</b>`).join(', ');
function printRecounts(figures, only) {
  const list = only ? recountBays().map(r => ({ b: r.b, lines: r.lines.filter(l => only.has(l.id)) })).filter(r => r.lines.length) : recountBays(X.rsite);
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print', true);
  w.document.write(`<!DOCTYPE html><title>Recount list</title><style>body{font:12px Arial;margin:14px}h1{font-size:18px;margin:0 0 8px}h2{font-size:22px;margin:16px 0 4px}h2 small{font-size:12px;font-weight:400}section{break-inside:avoid}table{width:100%;border-collapse:collapse}td,th{border:1px solid #555;padding:5px;height:20px}th{background:#eee;text-align:left}@page{margin:12mm}</style>
    <h1>Recount list${figures ? ' · with figures (desk copy)' : ''}</h1>
    ${list.map(r => `<section><h2>Bay ${esc(r.b.name)} <small>${esc(X.siteById.get(r.b.site_id).name)} · Counted by: ______________________</small></h2>
      <table><tr><th style="width:75px">ID</th><th>Item</th>${figures ? '<th style="width:220px">Counts so far</th>' : ''}<th style="width:90px">Cases</th></tr>
      ${r.lines.map(l => `<tr><td>${esc(l.item || l.tag)}</td><td>${esc(lineName(l))}</td>${figures ? `<td>${countsText(l)}</td>` : ''}<td></td></tr>`).join('')}</table></section>`).join('')}`);
  w.document.close(); w.focus(); w.print();
}

// ---------------------------------------------------------------- board
const BOARD_SHOW = [['all', 'Everything'], ['not_started', 'Not started'], ['counting', 'Counting'], ['ready', 'Ready for count 2'], ['recount', 'Recount'], ['done', 'Finished']];
const SEGMENTS = [['done', 'Finished'], ['ready', 'Ready for count 2'], ['recount', 'Recount'], ['counting', 'Counting'], ['not_started', 'Not started']];
const pct = (have, need) => !need ? 0 : have >= need ? 100 : Math.min(99, Math.round(have / need * 100));
const bayStatus = b => b.status === 'supervisor' ? 'recount' : b.status;
// Where one warehouse stands. A bay that needs two counts is worth two in the score; one set to a single count is worth one.
function siteProgress(site) {
  const bays = X.st.bays.filter(b => b.site_id === site.id && !b.closed_at && (!site.uses_bays || !b.hidden));
  const reqOf = b => b.counts_required || site.counts_required;
  const of = Array.from({ length: Math.max(site.counts_required, ...bays.map(reqOf)) }, (_, i) => bays.filter(b => reqOf(b) > i).length);
  const by = of.map(() => 0), st = {};
  bays.forEach(b => {
    b.rounds.forEach(r => { if (r.submitted && r.n <= reqOf(b)) by[r.n - 1]++; });
    st[bayStatus(b)] = (st[bayStatus(b)] || 0) + 1;
  });
  return { site, bays: bays.length, by, of, st, have: by.reduce((a, n) => a + n, 0), need: of.reduce((a, n) => a + n, 0) };
}
function boardSummary() {
  const all = X.st.sites.map(siteProgress), sum = f => all.reduce((a, p) => a + f(p), 0);
  const have = sum(p => p.have), need = sum(p => p.need), re = sum(p => p.st.recount || 0);
  const row = (label, n, of) => `<div class="prow"><span>${label}</span><div class="mini"><i style="width:${of ? n / of * 100 : 0}%"></i></div><b>${n} / ${of}</b></div>`;
  const card = p => `<div class="card panel wh"><div class="hd"><h3>${esc(p.site.name)}</h3><span class="pc">${pct(p.have, p.need)}%</span></div>
    <div class="segbar">${SEGMENTS.map(([k]) => p.st[k] ? `<i class="seg-${k}" style="flex:${p.st[k]}"></i>` : '').join('')}</div>
    ${p.by.map((n, i) => p.of[i] || !i ? row('Count ' + (i + 1), n, p.of[i]) : '').join('')}
    ${!p.of[1] ? '<div class="prow na"><span>Count 2</span><em>Not needed here</em></div>' : ''}
    <div class="prow"><span>To recount</span><em class="${p.st.recount ? 'neg' : ''}">${p.st.recount || 0} bays</em></div>
    ${row('Finished', p.st.done || 0, p.bays)}${p.site.closed_at ? '<div class="muted">CLOSED</div>' : ''}</div>`;
  return `<div class="card panel overall"><div><div class="muted">Whole count</div><div class="score">${pct(have, need)}%</div></div>
      <div class="grow"><div class="prog"><i style="width:${need ? have / need * 100 : 0}%"></i></div><div class="muted">${have} of ${need} bay counts done. A bay that needs two counts is counted twice here.</div></div>
      <div class="kp"><b>${sum(p => p.st.done || 0)} / ${sum(p => p.bays)}</b>bays finished</div><div class="kp"><b class="${re ? 'neg' : ''}">${re}</b>to recount</div></div>
    <div class="whs">${all.map(card).join('')}</div>
    <div class="legend">${SEGMENTS.map(([k, l]) => `<span><i class="seg-${k}"></i>${l}</span>`).join('')}</div>`;
}
function boardFilters() {
  const sites = X.st.sites.filter(x => x.uses_bays);
  if (!sites.some(x => x.id === X.bsite)) X.bsite = null;
  return `<div class="bfilters">${sites.length > 1 ? [{ id: null, name: 'All' }, ...sites].map(x => `<button class="chip ${X.bsite === x.id ? 'on' : ''}" data-a="bsite" data-id="${x.id || ''}">${esc(x.name)}</button>`).join('') : ''}
      <input id="bsearch" class="searchbox" placeholder="Find a bay or warehouse" autocomplete="off" value="${esc(X.bq)}"></div>
    <div class="bfilters"><span class="muted">Show:</span>${BOARD_SHOW.map(([k, l]) => `<button class="chip ${X.bshow === k ? 'on' : ''}" data-a="bshow" data-k="${k}">${l}</button>`).join('')}</div>`;
}
// Every word typed must be in the bay name, or start a word of the warehouse name.
function bayMatches(name, warehouse, q) {
  const n = name.toLowerCase(), w = warehouse.toLowerCase().split(/\s+/);
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(t => n.includes(t) || (t.length > 1 && w.some(x => x.startsWith(t))));
}
function boardGrid() {
  const s = X.st;
  if (!s.bays.some(b => !b.hidden)) return '<p class="muted">No bays yet. Add them in Settings, under Bays.</p>';
  return s.sites.filter(x => x.uses_bays && (!X.bsite || x.id === X.bsite)).map(site => {
    const groups = {};
    s.bays.filter(b => b.site_id === site.id && !b.hidden && (X.bshow === 'all' || bayStatus(b) === X.bshow) && bayMatches(b.name, site.name, X.bq))
      .forEach(b => (groups[b.aisle || 'Other'] = groups[b.aisle || 'Other'] || []).push(b));
    return Object.entries(groups).map(([a, list]) => `<div class="muted" style="margin:6px 0 4px"><b>${esc(site.name)} · ${esc(aisleName(a))}</b></div><div class="grid">${list.map(b =>
      `<button class="bay st-${b.status}" data-a="bay" data-id="${b.id}"><b>${esc(b.name)}</b><span>${ST[b.status]}${b.status === 'counting' || b.status === 'recount' ? ' · count ' + b.n : ''}</span><span>${esc(b.active.join(', '))}</span></button>`).join('')}</div>`).join('');
  }).join('') || '<p class="muted">No bays match.</p>';
}

// On a phone or tablet that is also counting, one tap back to the count screen.
function backToCount() {
  let on = false; try { on = !!localStorage.getItem('sc-counter'); } catch (e) {}
  return on ? '<div class="backgap"></div><a class="backcount" href="count/">← Back to counting</a>' : '';
}

const VIEWS = {
  board() {
    const s = X.st;
    const pend = s.devices.filter(d => !d.approved && !d.revoked);
    return `${pend.length ? `<div class="warnbox">${pend.map(d => `New device: <b>${esc(d.people.join(', '))}</b> <button class="btn small primary" data-a="device" data-id="${d.id}">Approve</button>`).join(' &nbsp; ')}</div>` : ''}
      ${boardSummary()}${boardFilters()}<div id="bgrid">${boardGrid()}</div>
      <div class="card panel"><h3>Tablets and phones</h3><div class="scroll"><table class="t"><tr><th>Device</th><th>People</th><th>Counting now</th><th>Last contact</th><th class="r">Not sent</th><th></th></tr>
      ${s.devices.map(d => `<tr><td>${esc(d.name || '(unnamed)')} ${d.revoked ? '<span class="pill bad">Removed</span>' : d.approved ? '' : '<span class="pill warn">Waiting</span>'}</td><td>${esc(d.people.join(', '))}</td><td>${esc(X.x.counting[d.id] || '')}</td><td>${ago(d.last_seen)}</td><td class="r">${d.unsent || ''}</td><td><button class="btn small" data-a="device" data-id="${d.id}">${d.approved ? 'Edit' : 'Approve'}</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No devices have joined yet.</td></tr>'}</table></div></div>`;
  },
  issues(all) {
    const att = all.filter(rowInSite), products = att.filter(a => a.products), counts = att.filter(a => !a.products);
    const unk = openUnknowns().filter(u => u.status === 'open').length, nf = notFound().filter(r => inSite(r.site.id)).length;
    const subs = [['products', 'Products', unk + products.length], ['counts', 'Counts', counts.length], ['recounts', 'Recount list', recountBays(X.rsite).length], ['notfound', 'Not found yet', nf]];
    const sites = X.st.sites.length > 1 ? `<div class="bar2 subtabs">${[{ id: null, name: 'All warehouses' }, ...X.st.sites].map(x => `<button class="chip ${X.rsite === x.id ? 'on' : ''}" data-a="rsite" data-id="${x.id || ''}">${esc(x.name)}</button>`).join('')}</div>` : '';
    return `${sites}<div class="bar2 subtabs">${subs.map(([k, l, n]) => `<button class="chip ${X.issue === k ? 'on' : ''}" data-a="issue" data-k="${k}">${l}${n ? ' (' + n + ')' : ''}</button>`).join('')}</div>${
      X.issue === 'products' ? VIEWS.products(products) : X.issue === 'counts' ? VIEWS.counts(counts) : X.issue === 'recounts' ? VIEWS.recounts() : VIEWS.notfound()}`;
  },
  recounts() {
    const list = recountBays(X.rsite);
    return `<div class="bar2"><span class="grow"></span>${list.length ? '<button class="btn small primary" data-a="rprint">Print for teams</button><button class="btn small" data-a="rprint" data-k="figures">Print with figures</button>' : ''}</div>
      <p class="muted" style="margin-bottom:8px">Bays with items whose counts do not match. The team copy leaves the figures off.</p>
      ${list.map(r => `<div class="card panel"><h3><button class="chip" data-a="bay" data-id="${r.b.id}">${esc(bayName(r.b))}</button> ${r.lines.length} item(s)${r.b.status === 'counting' ? ' <span class="pill info">Being counted</span>' : ''}</h3>
        <div class="scroll"><table class="t"><tr><th>ID</th><th>Item</th><th>Counts so far</th></tr>${r.lines.map(l => `<tr class="click" data-line="${l.id}"><td>${esc(l.item || l.tag)}</td><td>${esc(lineName(l))}</td><td>${countsText(l)}</td></tr>`).join('')}</table></div></div>`).join('') || '<p class="muted">Nothing to recount.</p>'}`;
  },
  products(list) {
    const type = X.itype.products, chips = typeChips('products', list), shown = list.filter(a => !type || a.type === type);
    return `${chips}${bulkBar('products')}${shown.length ? `<div class="card panel">${shown.map(attRow).join('')}</div>` : ''}${
      !type || type === UNKNOWN ? `<h3 class="sech">Items teams could not find</h3>${VIEWS.unknown()}` : ''}`;
  },
  counts(list) {
    const ready = X.st.bays.filter(b => b.status === 'ready' && !b.hidden && inSite(b.site_id));
    const chips = typeChips('counts', list), type = X.itype.counts, shown = list.filter(a => !type || a.type === type);
    return `${chips}${bulkBar('counts')}<div class="card panel">${shown.map(attRow).join('') || '<p class="muted">Nothing needs attention.</p>'}</div>
      <div class="card panel"><h3>Ready for Count 2 (${ready.length})</h3>${ready.map(b => `<button class="chip" data-a="bay" data-id="${b.id}">${esc(bayName(b))}</button>`).join(' ') || '<span class="muted">None</span>'}</div>`;
  },
  approvals() {
    const devs = X.st.devices.filter(d => !d.approved && !d.revoked);
    const rows = X.x.requests.map(r => {
      const b = X.bayById.get(r.bay);
      return `<div class="att ask"><div class="grow"><b>${esc(r.people.join(' and '))}</b> ${r.people.length > 1 ? 'want' : 'wants'} to ${r.kind === 'join' ? 'join' : 'count'} <b>bay ${esc(b ? bayName(b) : '?')}</b> (count ${r.n})
        <div class="muted">${r.kind === 'join' ? 'Being counted by ' + esc(r.others.join(', ') || 'nobody now') : 'They have counted this bay before'} · asked ${ago(r.at)}</div></div>
        <button class="btn primary" data-a="decide" data-id="${r.id}" data-ok="1">Approve</button><button class="btn" data-a="decide" data-id="${r.id}">Decline</button></div>`;
    }).concat(devs.map(d => `<div class="att ask"><div class="grow"><b>${esc(d.people.join(', '))}</b> is waiting to start<div class="muted">New tablet</div></div><button class="btn primary" data-a="device" data-id="${d.id}">Approve</button></div>`));
    return `<div class="card panel">${rows.join('') || '<p class="muted">Nobody is waiting.</p>'}</div>`;
  },
  teams() {
    const t = X.x.teams, dev = id => X.st.devices.find(d => d.id === id);
    return `<datalist id="staff">${X.x.staff.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      ${joinCard()}
      ${X.st.event.login_mode === 'names' ? '<div class="warnbox">Tablets are set to join with typed names (Settings), so these PINs are not being asked for.</div>' : ''}
      <div class="card panel"><h3>Add a team</h3><div class="bar2"><input id="tlead" class="inline" list="staff" placeholder="Count lead" maxlength="40" autocomplete="off">
        <input id="tpartner" class="inline" list="staff" placeholder="Partner" maxlength="40" autocomplete="off">
        ${whSelect('twh')}
        <label class="muted"><input type="checkbox" id="tsup"> Supervisor (no approval to help on a busy bay)</label><button class="btn primary" data-a="addteam">Add team</button>
        ${t.length ? '' : '<span class="grow"></span><button class="btn small" data-a="copyteams">Copy teams from the last count</button>'}</div></div>
      <div class="card panel scroll"><table class="t"><tr><th>PIN</th><th>Lead</th><th>Partner</th><th>Warehouse</th><th>Tablet</th><th>Counting now</th><th></th></tr>
      ${t.map(x => { const d = dev(x.device); return `<tr><td><span class="code">${esc(x.pin)}</span></td><td>${esc(x.lead)} ${x.supervisor ? '<span class="pill info">Supervisor</span>' : ''}</td><td>${esc(x.partner || '')}</td><td>${x.supervisor ? 'All' : esc((X.st.sites.find(w => w.id === x.site) || {}).name || 'Any')}</td>
        <td>${d ? `${esc(d.name || 'Signed in')}<div class="muted">${ago(d.last_seen)}${d.unsent ? ' · ' + d.unsent + ' not sent' : ''}</div>` : '<span class="muted">Not signed in</span>'}</td>
        <td>${esc(X.x.counting[x.device] || '')}</td>
        <td class="r"><button class="btn small" data-a="editteam" data-id="${x.id}">Change</button> ${d ? `<button class="btn small" data-a="signout" data-id="${d.id}">Sign out</button>` : ''}
          <button class="btn small" data-a="newpin" data-id="${x.id}">New PIN</button> <button class="btn small danger" data-a="rmteam" data-id="${x.id}">Remove</button></td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">No teams yet. Add one and give the lead the PIN.</td></tr>'}</table></div>`;
  },
  unknown() {
    const list = X.st.unknowns.filter(u => bayInSite(u.bay_id));
    return `<div class="card panel">${list.map(u => `<div class="att">${u.status === 'matched' || u.status === 'not_stock' ? '<span class="nk"></span>' : tickBox('unk:' + u.id)}<div class="grow"><b>${esc(u.tag)} · ${esc(u.label_text)}</b><div class="muted">Bay ${esc(bayName(X.bayById.get(u.bay_id)))} · ${esc(u.people.join(', '))} · ${u.photos.length} photo(s)</div></div>
      <span class="pill ${u.status === 'open' ? 'warn' : u.status === 'matched' ? 'ok' : 'info'}">${u.status === 'matched' ? 'Matched: ' + esc(item(u.matched_id).desc) : u.status === 'not_stock' ? 'Not our stock' : u.status === 'photo_requested' ? 'Waiting for photo' : 'Open'}</span>
      ${u.status === 'matched' || u.status === 'not_stock' ? '' : `<button class="btn small primary" data-a="unknown" data-id="${u.id}">Identify</button>`}</div>`).join('') || '<p class="muted">No unknown items.</p>'}</div>`;
  },
  variance() {
    if (X.vsite !== 'all' && !X.st.sites.some(s => s.id === X.vsite)) X.vsite = X.st.sites[0] ? X.st.sites[0].id : 'all';
    const site = siteTab(), byBay = site && site.uses_bays && X.bymode === 'bay';
    const rows = site ? [] : rollup(), all = rows.filter(r => r.all.settled);
    const here = site ? siteRows(site).filter(x => x.settled) : [];
    const known = site ? here.map(x => ({ var: x.diff, value: x.value })) : all.map(r => r.all);
    const net = known.reduce((a, r) => a + r.value, 0);
    const over = known.reduce((a, r) => a + Math.max(r.value, 0), 0), short = known.reduce((a, r) => a + Math.min(r.value, 0), 0);
    const filters = byBay ? [['all', 'All'], ['todo', 'Not done'], ['recount', 'Recounts'], ['done', 'Done']] : [['all', 'All'], ['var', 'Variances'], ['pending', 'Unsettled']];
    return `<div class="bar2 subtabs">${X.st.sites.map(s => `<button class="chip ${site && s.id === site.id ? 'on' : ''}" data-a="vsite" data-id="${s.id}">${esc(s.name)}</button>`).join('')}<button class="chip ${site ? '' : 'on'}" data-a="vsite" data-id="all">All warehouses</button></div>
      <div class="tiles"><div class="card panel"><h3>Net variance</h3><div class="big">${jd(net)}</div><div class="muted">${site ? `Over minus short against this warehouse's whole book. Items nobody has found are taken as zero (${jd(here.filter(x => x.nf).reduce((a, x) => a + x.value, 0))} of this). Unsettled items are left out.` : `Against the entire book, all warehouses. Items nobody counted are taken as zero (${jd(all.filter(r => !r.counted).reduce((a, r) => a + r.all.value, 0))} of this). Unsettled items are left out.`}</div></div>
        <div class="card panel"><h3>Items with a variance</h3><div class="big">${known.filter(r => r.var !== 0).length}</div>
          <div>Value over book: ${signed(over, jd)}</div><div>Value short of book: ${signed(short, jd)}</div></div></div>
      ${site ? '' : bookByWarehouse(rows)}
      <div class="bar2">
        ${site && site.uses_bays ? `<div class="seg">${[['bay', 'By bay'], ['item', 'By item']].map(([k, l]) => `<button data-a="bymode" data-k="${k}" class="${X.bymode === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
        <input id="vq" class="inline" placeholder="Search bay, item, ID or counter" value="${esc(X.vq)}" style="min-width:260px">
        <div class="seg">${filters.map(([k, l]) => `<button data-a="${byBay ? 'bfilter' : 'vonly'}" data-k="${k}" class="${(byBay ? X.bfilter : X.vonly) === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${site && site.uses_bays ? '<span class="grow"></span><button class="btn small" data-a="openall">Expand all</button><button class="btn small" data-a="closeall">Collapse all</button>' : ''}</div>
      <div class="muted gridhint">Click a heading to sort. Type in the box under it to filter: words, or for numbers <code>&gt;10</code>, <code>&lt;0</code>, <code>=5</code>.${Object.values(filters_()).some(Boolean) || X.sort[viewKey()] ? ' <button class="btn small" data-a="clearcols">Clear sort and filters</button>' : ''}</div>
      <div class="card panel scroll"><table class="t grid2"><thead>${gridHead()}</thead><tbody id="vbody">${gridBody()}</tbody></table></div>`;
  },
  notfound() {
    const rows = notFound().filter(r => inSite(r.site.id)), zeros = X.st.zeros.filter(z => inSite(z.site_id));
    return `<p class="muted" style="margin-bottom:8px">Items with stock on the books that nobody has counted at that site: ${rows.length}, worth ${jd(rows.reduce((a, r) => a + r.value, 0))}. Find them, or confirm they are zero.</p>
      ${X.admin && rows.length ? '<div class="bar2"><button class="btn small" data-a="zero">Confirm ticked as zero</button><label class="muted"><input type="checkbox" data-a="all"> Tick all</label></div>' : ''}
      <div class="card panel scroll"><table class="t"><tr><th></th><th>Site</th><th>Item</th><th class="r">Book</th><th class="r">Value</th></tr>
      ${rows.map(r => `<tr><td>${X.admin ? `<input type="checkbox" class="zk" data-key="${r.site.id}|${esc(r.id)}" ${X.zsel.has(r.site.id + '|' + r.id) ? 'checked' : ''}>` : ''}</td><td>${esc(r.site.name)}</td><td>${esc(item(r.id).desc)}<div class="muted">${esc(r.id)}</div></td><td class="r">${n2(r.qty)}</td><td class="r">${jd(r.value)}</td></tr>`).join('')}</table></div>
      ${zeros.length ? `<div class="card panel"><h3>Confirmed zero (${zeros.length})</h3>${zeros.map(z => `<div class="att"><div class="grow">${esc(item(z.inventory_id).desc)} <span class="muted">${esc(X.siteById.get(z.site_id).name)} · ${esc(z.reason)} · ${esc(z.by_name)}</span></div>${X.admin ? `<button class="btn small" data-a="unzero" data-site="${z.site_id}" data-item="${esc(z.inventory_id)}">Undo</button>` : ''}</div>`).join('')}</div>` : ''}`;
  },
  paper() {
    const sites = X.st.sites;
    const site = X.siteById.get(X.paper.site) || sites.find(s => !s.uses_bays) || sites[0];
    X.paper.site = site.id;
    const bays = X.st.bays.filter(b => b.site_id === site.id && !b.closed_at);
    const bay = bays.find(b => b.id === X.paper.bay) || bays[0];
    X.paper.bay = bay ? bay.id : null;
    let who = {}; try { who = JSON.parse(localStorage.getItem('sc-who-' + X.paper.bay)) || {}; } catch (e) {}
    const lines = bay ? (X.linesByBay.get(bay.id) || []) : [];
    const maxN = Math.max(site.counts_required, ...lines.flatMap(l => Object.keys(l.vals).map(Number)), ...lines.filter(l => l.status === 'recount' || l.status === 'supervisor').map(l => Object.keys(l.vals).length + 1), 1);
    X.paper.cols = Array.from({ length: maxN }, (_, i) => i + 1);
    const done = new Set((bay ? bay.rounds : []).filter(r => r.submitted).map(r => r.n));
    X.paper.col = X.paper.cols.find(n => !done.has(n)) || 1;
    // Rows picked on this screen that have no line on the server yet (or not fetched back).
    const extra = bay ? (X.paper.extra[bay.id] || []).filter(id => !lines.some(l => l.key === id)) : [];
    return `<div class="bar2"><select class="inline" id="psite">${sites.map(s => `<option value="${s.id}" ${s.id === site.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        ${site.uses_bays ? `<select class="inline" id="pbay">${bays.map(b => `<option value="${b.id}" ${bay && b.id === bay.id ? 'selected' : ''}>Bay ${esc(b.name)}</option>`).join('')}</select>` : ''}
        <span class="grow"></span><button class="btn small" data-a="print" data-n="1">Print count sheet</button><button class="btn small" data-a="print" data-n="2">Print recount sheet</button><button class="btn small" data-a="paste">Paste from Excel</button></div>
      ${!bay ? '<p class="muted">No bays yet.</p>' : `<div class="card panel paper scroll">
        <p class="muted">Type part of the item name and press Enter, type the cases, press Enter again. Then type the next item. Sums like 128+64 work.</p>
        <table class="t"><tr><th>Item</th>${X.paper.cols.map(n => `<th class="r">Count ${n}${done.has(n) ? ' ✓' : ''}<br><input class="inline" style="width:110px" data-who="${n}" placeholder="counted by" value="${esc(who[n] || '')}"></th>`).join('')}<th>Result</th><th></th></tr>
        ${lines.map(l => paperRow(l.key, lineName(l), l)).join('')}${extra.map(id => paperRow(id, item(id).desc)).join('')}
        </table>
        <div style="margin-top:12px;max-width:640px"><b>Add an item</b><input id="padd" class="inline" placeholder="Type words or the ID, then Enter" autocomplete="off"><div class="hits" id="phits" hidden></div></div>
        <div class="bar2" style="margin-top:12px">${X.paper.cols.map(n => `<button class="btn ${done.has(n) ? '' : 'primary'}" data-a="finishn" data-n="${n}">${done.has(n) ? 'Count ' + n + ' finished' : 'Finish Count ' + n}</button>`).join('')}
        <span class="muted">Nothing is compared until a count is finished. A blank box is not zero: type 0.</span></div></div>`}`;
  },
  setup() {
    const e = X.st.event;
    const dis = X.admin ? '' : 'disabled';
    return `${joinCard()}
      ${bayManager()}
      <div class="card panel"><h3>Book stock snapshot</h3><p>Taken ${e.snapshot_at ? stamp(e.snapshot_at) : 'never'} · Acumatica stock synced ${e.stock_synced_at ? stamp(e.stock_synced_at) : 'unknown'}</p>
        <button class="btn primary" data-a="snapshot" ${dis}>Get fresh stock and take snapshot</button> <span class="muted">Do this once closeouts and transfers are posted. Counts are not affected.</span></div>
      <div class="card panel"><h3>Settings</h3>
        ${setting('Count name', 'Shown in the list at the top of this page and on the tablets.', `<input class="inline" style="width:220px" maxlength="60" data-set="name" value="${esc(e.name)}" ${dis}>`)}
        ${setting('Tablets sign in with', 'Team PIN: the lead types the PIN from the Teams tab and both names come with it. Typed names: the fallback, where each tablet types its own names.',
          `<select class="inline" data-opt="login_mode" ${dis}><option value="pin" ${e.login_mode === 'pin' ? 'selected' : ''}>Team PIN</option><option value="names" ${e.login_mode === 'names' ? 'selected' : ''}>Typed names</option></select>`)}
        ${setting('Approve new devices', 'Only used with typed names. Yes: a new tablet waits under Approvals. A team PIN never needs this.',
          `<select class="inline" data-set="device_approval" ${dis}><option value="true" ${e.device_approval ? 'selected' : ''}>Yes</option><option value="false" ${e.device_approval ? '' : 'selected'}>No</option></select>`)}
        ${setting('Same person counts twice', 'What happens when someone starts the next count of a bay they already counted. Desk approval: they ask and the desk decides. Warn and flag: they carry on and it shows under Issues. Block: not allowed. Joining a bay another team is counting always needs desk approval.',
          `<select class="inline" data-set="overlap_rule" ${dis}><option value="approve" ${e.overlap_rule === 'approve' ? 'selected' : ''}>Desk approval</option><option value="flag" ${e.overlap_rule === 'flag' ? 'selected' : ''}>Warn and flag</option><option value="block" ${e.overlap_rule === 'block' ? 'selected' : ''}>Block</option></select>`)}
        ${setting('Counts agree within (cases)', 'How far apart two counts of an item can be and still agree. 0 means they must match exactly. At 1, counts of 40 and 41 agree and the later one is used. Changing this re-checks everything already counted.',
          `<input class="inline" style="width:90px" inputmode="decimal" data-set="tolerance" value="${esc(e.tolerance)}" ${dis}>`)}
        ${setting('Double-check big numbers (cases)', 'A tablet asks the counter to tap Save twice when a figure is above this. It catches typing slips and never blocks the figure.',
          `<input class="inline" style="width:90px" inputmode="numeric" data-set="qty_confirm_over" value="${esc(e.qty_confirm_over)}" ${dis}>`)}
        ${setting('Large variance check (J$)', 'An item over or short by more than this value at a warehouse is listed under Issues, to be recounted or accepted before closing. Shortages in a bay warehouse show once all its bays are done. 0 turns it off.',
          `<input class="inline" style="width:110px" inputmode="numeric" data-opt="var_value_limit" value="${esc(e.var_value_limit)}" ${dis}>`)}
        ${setting('Quiet bay alert (minutes)', 'A bay being counted with no new figure for this long is listed under Issues.',
          `<input class="inline" style="width:90px" inputmode="numeric" data-opt="idle_minutes" value="${esc(e.idle_minutes)}" ${dis}>`)}
        ${setting('Silent tablet alert (minutes)', 'A tablet that has not been in contact for this long is listed under Issues.',
          `<input class="inline" style="width:90px" inputmode="numeric" data-opt="silent_minutes" value="${esc(e.silent_minutes)}" ${dis}>`)}
        ${e.kind === 'rehearsal' ? setting('Delete this rehearsal count', 'Removes this practice count with its bays and figures, so nobody joins it by mistake. Live counts cannot be deleted.',
          `<button class="btn small danger" data-a="delevent" ${dis}>Delete rehearsal</button>`)
          : setting('Delete this count', 'This is a LIVE count. It cannot be deleted.', '')}
      </div>
      <div class="card panel scroll"><h3>Sites</h3><p class="muted"><b>How</b>: "By bay" counts each bay separately; "No bays" is one list for the whole warehouse. <b>Counts</b>: 2 means every item is counted twice and the two must agree; 1 takes the first figure.</p><table class="t"><tr><th>Warehouse</th><th>Name</th><th>How</th><th>Counts</th></tr>
        ${X.st.sites.map(s => `<tr><td>${esc(s.code)}</td><td>${esc(s.name)}</td><td><select class="inline" data-site="${s.id}" data-f="uses_bays" ${dis}><option value="true" ${s.uses_bays ? 'selected' : ''}>By bay</option><option value="false" ${s.uses_bays ? '' : 'selected'}>No bays</option></select></td><td><select class="inline" data-site="${s.id}" data-f="counts_required" ${dis}><option ${s.counts_required === 1 ? 'selected' : ''}>1</option><option ${s.counts_required === 2 ? 'selected' : ''}>2</option></select></td></tr>`).join('')}</table></div>
      <div class="card panel"><h3>Activity log</h3><button class="btn small" data-a="log">Show</button></div>`;
  },
  finish() {
    const s = X.st;
    const LABEL = { bays: 'bays not done', lines: 'lines unsettled', unknowns: 'unknown items open', not_found: 'items not found', unsent: 'devices with unsent counts', held: 'figures on hold', reports: 'wrong-item reports' };
    X.st.sites.forEach(site => rpc('sc_site_blockers', { p_site: site.id }).then(b => {
      const el = $('blk' + site.id); if (!el) return;
      const bad = Object.entries(b).filter(([, v]) => v > 0);
      el.innerHTML = bad.map(([k, v]) => `<span class="pill bad">${v} ${LABEL[k]}</span>`).join('') || '<span class="pill ok">Ready to close</span>';
      const big = largeVars().filter(v => v.site.id === site.id).length;
      if (big) el.insertAdjacentHTML('beforeend', `<span class="pill warn">${big} large variance${big > 1 ? 's' : ''} to review (Issues)</span>`);
      const btn = $('cls' + site.id); if (btn && !site.closed_at) btn.disabled = !!bad.length;
    }).catch(() => {}));
    return `${s.other_stock.length ? `<div class="warnbox">Stock is still on the books in warehouses that are not being counted: ${s.other_stock.map(o => `<b>${esc(o.warehouse)}</b> ${n2(o.units)} units (${o.items} items)`).join(', ')}. The upload file sets these to zero.</div>` : ''}
      <div class="card panel">${s.sites.map(site => `<div class="att"><div class="grow"><b>${esc(site.name)}</b> ${site.closed_at ? `<span class="pill done">Closed by ${esc(site.closed_by)}</span>` : ''}<div class="blockers" id="blk${site.id}">Checking…</div></div>
        ${X.admin ? (site.closed_at ? `<button class="btn small" data-a="reopen" data-id="${site.id}">Reopen</button>` : `<button class="btn small primary" id="cls${site.id}" data-a="close" data-id="${site.id}" disabled>Close site</button>`) : ''}</div>`).join('')}</div>
      <div class="card panel"><h3>Exports</h3><div class="bar2"><button class="btn primary" data-a="upload">Acumatica upload file</button>
        <label class="muted"><input type="checkbox" data-a="zeros" ${X.zeros ? 'checked' : ''}> Include zeros (items on the books but counted as 0)</label></div>
        <div class="bar2"><button class="btn" data-a="full">Full workbook</button><label class="muted"><input type="checkbox" data-a="backup" ${X.backup ? 'checked' : ''}> Download a backup every hour while this page is open</label></div>
        <p class="muted">Sites that are not closed are marked DRAFT.</p></div>`;
  },
};

// ---------------------------------------------------------------- bay manager
// "A01-A07, 1LO-4LO, MT, Bay Yard" -> names. A range needs the same letters on both ends.
function parseBays(text) {
  const names = [], bad = [], seen = new Set();
  const add = n => { const k = n.toLowerCase(); if (!seen.has(k)) { seen.add(k); names.push(n); } };
  text.split(/[\n,;]+/).map(t => t.trim().replace(/\s+/g, ' ')).filter(Boolean).forEach(t => {
    const m = t.match(/^(\D*?)(\d+)(\D*?)\s*(?:-|–|\bto\b)\s*(\D*?)(\d+)(\D*)$/i);
    if (!m) return add(t);
    const [, p1, d1, s1, p2, d2, s2] = m, same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
    if ((p2 && !same(p1, p2)) || (s1 && s2 && !same(s1, s2)) || +d2 < +d1 || +d2 - +d1 > 99) return bad.push(t);
    const width = d1.startsWith('0') || d2.startsWith('0') ? Math.max(d1.length, d2.length) : 0;
    for (let i = +d1; i <= +d2; i++) add(p1 + String(i).padStart(width, '0') + (s1 || s2));
  });
  return { names, bad };
}
const baySite = () => { const list = X.st.sites.filter(s => s.uses_bays); return list.find(s => s.id === X.baySite) || list[0]; };
function bayPreview() {
  const { names, bad } = parseBays(X.bayText), site = baySite();
  const have = new Set(X.st.bays.filter(b => b.site_id === site.id && !b.closed_at && !b.hidden).map(b => b.name.toLowerCase()));
  const fresh = names.filter(n => !have.has(n.toLowerCase()));
  const shown = fresh.slice(0, 30).map(esc).join(', ') + (fresh.length > 30 ? ` … ${esc(fresh[fresh.length - 1])}` : '');
  return { fresh, html: `${fresh.length ? `Will add <b>${fresh.length}</b>: ${shown}` : names.length ? 'Those bays are already there.' : ''}${names.length > fresh.length && fresh.length ? ` (${names.length - fresh.length} already there)` : ''}${bad.length ? `<div class="neg">Can't read: ${bad.map(esc).join(', ')}. A range needs the same letters on both ends, up to 100 bays.</div>` : ''}` };
}
function bayManager() {
  const site = baySite();
  if (!site) return '<div class="card panel"><h3>Bays</h3><p class="muted">No site is set to be counted by bay.</p></div>';
  const all = X.st.bays.filter(b => b.site_id === site.id && !b.hidden);
  const open = all.filter(b => !b.closed_at), closed = all.filter(b => b.closed_at);
  X.sel = new Set([...X.sel].filter(id => open.some(b => b.id === id)));
  const groups = {}; open.forEach(b => (groups[b.aisle || 'Other'] = groups[b.aisle || 'Other'] || []).push(b));
  const sites = X.st.sites.filter(s => s.uses_bays), p = bayPreview();
  return `<div class="card panel" id="baymgr"><h3>Bays · ${esc(site.name)} (${open.length})</h3>
    ${sites.length > 1 ? `<div class="bar2">${sites.map(s => `<button class="chip ${s.id === site.id ? 'on' : ''}" data-a="baysite" data-id="${s.id}">${esc(s.name)}</button>`).join('')}</div>` : ''}
    <label class="muted" for="baytext">Add one bay or many. Separate with commas; use a dash for a run.</label>
    <div class="bar2"><textarea id="baytext" class="inline grow" rows="2" placeholder="A08   or   A01-A07, B01-B08, 1LO-4LO, MT, Bay Yard">${esc(X.bayText)}</textarea>
      <button class="btn primary" data-a="baysadd" id="bayadd" ${p.fresh.length ? '' : 'disabled'}>Add bays</button></div>
    <div class="muted" id="baypreview">${p.html}</div>
    ${open.length ? `<div class="bar2" style="margin-top:14px"><button class="btn small" data-a="selall">Tick all</button><button class="btn small" data-a="selnone">Clear ticks</button>
      <button class="btn small danger" data-a="baysremove" id="bayrm" ${X.sel.size ? '' : 'disabled'}>Remove ticked (${X.sel.size})</button></div>` : '<p class="muted">No bays yet.</p>'}
    ${Object.entries(groups).map(([a, list]) => `<div class="baygroup"><label class="grp"><input type="checkbox" data-grp="${esc(a)}" ${list.every(b => X.sel.has(b.id)) ? 'checked' : ''}> ${esc(aisleName(a))} (${list.length})</label>
      <div class="baychips">${list.map(b => `<span class="baychip ${X.sel.has(b.id) ? 'on' : ''}"><input type="checkbox" data-bay="${b.id}" ${X.sel.has(b.id) ? 'checked' : ''} aria-label="Tick ${esc(b.name)}"><button class="nm" data-a="bay" data-id="${b.id}" title="Rename, merge">${esc(b.name)}</button>${b.status === 'not_started' ? '' : `<i title="${ST[b.status]}">•</i>`}<button class="x" data-a="bayone" data-id="${b.id}" title="Remove ${esc(b.name)}">×</button></span>`).join('')}</div></div>`).join('')}
    ${closed.length ? `<details id="removed" style="margin-top:12px" ${X.showRemoved ? 'open' : ''}><summary class="muted">Removed bays that had counts (${closed.length})</summary>${closed.map(b => `<div class="att"><div class="grow">${esc(b.name)} <span class="muted">${esc(b.closed_reason || '')}</span></div><button class="btn small" data-a="bayrestore" data-id="${b.id}">Restore</button></div>`).join('')}</details>` : ''}</div>`;
}
async function addBays() {
  const { fresh } = bayPreview();
  if (!fresh.length) return;
  const site = baySite();
  $('baytext').blur();
  if (await act(() => rpc('sc_bays_add', { p_site: site.id, p_names: fresh }), `Added ${fresh.length} bay${fresh.length > 1 ? 's' : ''}`)) {
    X.bayText = ''; render(); $('baytext').focus();
  }
}
async function removeBays(ids) {
  const bays = ids.map(id => X.bayById.get(id));
  const counted = bays.filter(b => b.rounds.length);
  const what = bays.length === 1 ? `bay ${bays[0].name}` : `${bays.length} bays`;
  if (!confirm(`Remove ${what}?` + (counted.length ? `\n\n${counted.length} of them already had counting. Any figures are kept but left out of the totals, and you can restore the bay.` : ''))) return;
  await act(() => rpc('sc_bays_remove', { p_ids: ids, p_reason: null }), 'Removed');
}

function newEventDialog() {
  const d = dialog(`<h2>New count</h2><label for="evn">Name</label><input id="evn" placeholder="For example: Year-end December" maxlength="60">
    <div class="kinds"><button class="btn kind" data-kind="rehearsal"><b>Create REHEARSAL count</b><span>For practice. Kept apart from the real figures.</span></button>
      <button class="btn kind live" data-kind="live"><b>Create LIVE count</b><span>The real count. These figures go to Acumatica.</span></button></div>
    <div class="btns"><button class="btn" data-x>Cancel</button></div>`);
  d.querySelectorAll('[data-kind]').forEach(b => b.onclick = async () => {
    const name = d.querySelector('#evn').value.trim();
    if (!name) { toast('Give the count a name', true); return d.querySelector('#evn').focus(); }
    d.querySelectorAll('button').forEach(x => { x.disabled = true; });
    d.close();
    await act(async () => { X.ev = await rpc('sc_event_create', { p_name: name, p_kind: b.dataset.kind }); X.st = null; X.items = null; X.sel = new Set(); const r = await rpc('sc_desk_events'); X.events = r.events; try { localStorage.setItem('sc-event', X.ev); } catch (x) {} }, 'Created');
  });
}

// ---------------------------------------------------------------- counts and variance grid
const LIMIT = 300;
const siteTab = () => X.st.sites.find(s => s.id === X.vsite) || null;   // null = all warehouses
const siteLines = site => X.st.lines.filter(l => { const b = X.bayById.get(l.bay); return b.site_id === site.id && !b.closed_at && l.status !== 'excluded'; });
function countNs(site) {
  const m = Math.max(site.counts_required, ...siteLines(site).flatMap(l => Object.keys(l.vals).map(Number)));
  return Array.from({ length: m }, (_, i) => i + 1);
}
const sumN = (lines, n) => { const v = lines.filter(l => l.vals[n] != null); return v.length ? v.reduce((a, l) => a + Number(l.vals[n]), 0) : null; };
const nonActivePill = id => item(id).status === 'Active' ? '' : `<span class="pill bad">${esc(item(id).status || 'No status')}</span>`;
const lineResult = l => l.status === 'done' ? n2(l.final) + (l.override != null ? ' <span class="pill info">override</span>' : '')
  : `<span class="pill ${l.status === 'open' ? 'info' : 'bad'}">${l.status === 'open' ? 'waiting' : l.status}</span>`;
const lineCells = (l, ns) => ns.map(n => `<td class="r">${n2(l.vals[n])}</td>`).join('') + `<td class="r">${lineResult(l)}</td>`;
const arrow = key => `<span class="tw">${X.open.has(key) ? '▾' : '▸'}</span>`;
const moreRow = (total, cols) => total > LIMIT * X.more ? `<tr><td colspan="${cols}"><button class="btn small" data-a="more">Show more (${total - LIMIT * X.more} left)</button></td></tr>` : '';
const emptyRow = cols => `<tr><td colspan="${cols}" class="muted">Nothing to show.</td></tr>`;

function addNames(map, key, names) { map.set(key, [...new Set((map.get(key) || []).concat(names))]); }
const viewKey = () => { const s = siteTab(); return !s ? 'all' : s.uses_bays && X.bymode === 'bay' ? 'bay' : 'item'; };
const filters_ = () => (X.filt[viewKey()] = X.filt[viewKey()] || {});
const words = () => X.vq.trim().toLowerCase().split(/\s+/).filter(Boolean);
const has = (text, w) => { const t = text.toLowerCase(); return w.every(x => t.includes(x)); };
// Everything a line can be searched by: bay, item, ID and who counted it.
function lineText(l) {
  const b = X.bayById.get(l.bay);
  return `${b.hidden ? '' : b.name} ${lineName(l)} ${l.item || ''} ${(X.linePeople.get(l.id) || []).join(' ')}`;
}
const namesOf = lines => [...new Set(lines.flatMap(l => X.linePeople.get(l.id) || []))].sort().join(', ');

// Column: [key, heading, type]. type 'n' = number, 's' = pick from a list, '' = text.
function columns() {
  const site = siteTab(), view = viewKey(), ns = site ? countNs(site).map(n => ['c' + n, 'Count ' + n, 'n']) : [];
  if (view === 'bay') return [['bay', 'Bay', ''], ['status', 'Status', 's'], ['items', 'Items', 'n'], ...ns, ['final', 'Final', 'n'], ['who', 'Counted by', '']];
  if (view === 'item') return [['name', 'Item', ''], ['book', 'Book', 'n'], ...ns, ['final', 'Final', 'n'], ['var', 'Variance', 'n'], ['value', 'Value', 'n'], ['who', 'Counted by', '']];
  return [['name', 'Item', ''], ['book', 'Book', 'n'], ['final', 'Counted', 'n'], ['var', 'Variance', 'n'], ['value', 'Value', 'n'], ['sites', 'By site', '']];
}
function gridHead() {
  const cols = columns(), sort = X.sort[viewKey()], f = filters_(), extra = viewKey() === 'bay' ? '' : '<th></th>';
  const options = viewKey() === 'bay' ? [...new Set(bayData(siteTab()).map(r => r.v.status))].sort() : [];
  return `<tr>${cols.map(([k, label, type]) => `<th class="${type === 'n' ? 'r ' : ''}sortable" data-a="sort" data-sort="${k}" ${type === 'n' ? 'data-num="1"' : ''}>${label} ${sort && sort.col === k ? (sort.dir > 0 ? '▲' : '▼') : '<span class="dim">↕</span>'}</th>`).join('')}${extra}</tr>
    <tr class="filters">${cols.map(([k, label, type]) => `<th>${type === 's'
      ? `<select data-col="${k}" aria-label="Filter ${label}"><option value="">All</option>${options.map(o => `<option ${f[k] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input data-col="${k}" aria-label="Filter ${label}" class="${type === 'n' ? 'r' : ''}" value="${esc(f[k] || '')}">`}</th>`).join('')}${extra}</tr>`;
}
// Apply the boxes under the headings, then the chosen sort. Blanks always sort last.
function arrange(rows) {
  const cols = columns(), f = filters_(), sort = X.sort[viewKey()];
  const tests = cols.filter(([k]) => (f[k] || '').trim()).map(([k, , type]) => {
    const q = f[k].trim().toLowerCase();
    if (type === 's') return v => String(v[k]).toLowerCase() === q;
    if (type !== 'n') return v => String(v[k] || '').toLowerCase().includes(q);
    const m = q.replace(/,/g, '').match(/^(<=|>=|<|>|=)?\s*(-?\d*\.?\d+)$/);
    if (!m) return () => true;   // half-typed, e.g. just ">"
    const n = +m[2], op = m[1] || '=';
    return v => v[k] != null && (op === '<' ? v[k] < n : op === '>' ? v[k] > n : op === '<=' ? v[k] <= n : op === '>=' ? v[k] >= n : v[k] === n);
  });
  const out = rows.filter(r => tests.every((t, i) => t(r.v)));
  if (!sort || !cols.some(c => c[0] === sort.col)) return out;
  const k = sort.col, blank = x => x == null || x === '';
  return out.sort((a, b) => {
    const x = a.v[k], y = b.v[k];
    if (blank(x) || blank(y)) return blank(x) - blank(y);
    return sort.dir * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true }));
  });
}
function gridBody() {
  const site = siteTab();
  return !site ? allRows() : viewKey() === 'bay' ? bayRows(site) : itemRows(site);
}

// One row per bay; open it to see its items.
function bayData(site) {
  const ns = countNs(site);
  return X.st.bays.filter(b => b.site_id === site.id && !b.closed_at && !b.hidden).map(b => {
    const lines = (X.linesByBay.get(b.id) || []).filter(l => l.status !== 'excluded');
    const bad = lines.filter(l => l.status === 'recount' || l.status === 'supervisor').length;
    const final = lines.length && lines.every(l => l.status === 'done') ? lines.reduce((a, l) => a + Number(l.final), 0) : null;
    const byCount = ns.concat(ns.length + 1).map(n => [n, X.people.get(b.id + '|' + n)]).filter(x => x[1]);
    const v = { bay: b.name, status: bad ? 'To recount' : ST[b.status], items: lines.length || null, final, who: byCount.map(([n, p]) => `${n}: ${p.join(', ')}`).join(' · ') };
    // A recount covers only the disputed items, so a total there would not compare.
    ns.forEach(n => { v['c' + n] = n <= b.required ? sumN(lines, n) : null; });
    return { b, lines, bad, v };
  });
}
function bayRows(site) {
  const ns = countNs(site), cols = ns.length + 5, w = words();
  const rows = bayData(site).filter(r => {
    r.hits = [];
    if (!w.length) return X.bfilter === 'todo' ? r.b.status !== 'done' : X.bfilter === 'recount' ? r.bad : X.bfilter === 'done' ? r.b.status === 'done' : true;
    if (has(r.b.name, w)) return true;   // the bay itself: show all of it
    r.hits = r.lines.filter(l => has(lineText(l), w));
    return r.hits.length || has(`${r.b.name} ${r.v.who}`, w);
  });
  return arrange(rows).map(({ b, lines, bad, hits, v }) => {
    const key = 'b:' + b.id, open = X.open.has(key) || hits.length > 0;
    const cells = ns.map(n => { const k = lines.filter(l => l.vals[n] != null).length; return `<td class="r">${n <= b.required ? n2(v['c' + n]) : k ? `<span class="muted">${k} item${k > 1 ? 's' : ''}</span>` : ''}</td>`; }).join('');
    const row = `<tr class="click bayrow" data-a="toggle" data-k="${key}"><td>${arrow(key)}<b>${esc(b.name)}</b> <button class="btn small" data-a="bay" data-id="${b.id}">Open</button></td>
      <td><span class="pill ${bad ? 'bad' : b.status === 'done' ? 'ok' : b.status === 'not_started' ? 'done' : 'info'}">${bad ? bad + ' to recount' : ST[b.status]}</span></td>
      <td class="r">${lines.length || ''}</td>${cells}<td class="r">${n2(v.final)}</td><td class="muted">${esc(v.who)}</td></tr>`;
    return row + (open ? (hits.length ? hits : lines).map(l => `<tr class="click sub" data-a="line" data-id="${l.id}"><td colspan="3">${esc(lineName(l))} <span class="muted">${esc(l.item || '')}</span> ${l.item ? nonActivePill(l.item) : ''}${Number(l.damaged) ? ` <span class="pill warn">${n2(l.damaged)} damaged</span>` : ''}</td>${lineCells(l, ns)}<td class="muted">${esc(namesOf([l]))}</td></tr>`).join('')
      || `<tr class="sub"><td colspan="${cols}" class="muted">Nothing counted yet.</td></tr>` : '');
  }).join('') || emptyRow(cols);
}

// This warehouse's items against its book stock.
function siteRows(site) {
  return rollup().map(r => ({ r, c: r.sites.get(site.id) })).filter(x => x.c).map(x => {
    const nf = !x.c.known && !x.c.pending && x.c.book !== 0, settled = x.c.known || nf, diff = nf ? -x.c.book : x.c.var;
    return { ...x, nf, settled, diff, value: settled ? diff * x.r.cost : 0 };
  })
    .sort((a, b) => (b.settled - a.settled) || Math.abs(b.value) - Math.abs(a.value) || b.c.book * b.r.cost - a.c.book * a.r.cost);
}
// Search an item: by its own name and ID, or through any line (bay or counter). Returns null when it does not match.
function itemHits(id, lines, w) {
  if (!w.length || has(`${item(id).desc} ${id}`, w)) return [];
  const hits = lines.filter(l => has(lineText(l), w));
  return hits.length ? hits : null;
}
const alsoIn = (r, site) => {
  const t = X.st.sites.filter(s => s.id !== site.id).map(s => [s.code, X.bookBy.get(s.code + '|' + r.id) || 0]).concat(r.other.map(o => [o.w, o.qty])).filter(x => x[1] !== 0);
  return t.length ? `<div class="muted">Book also in: ${t.map(([w, q]) => `${esc(w)} ${n2(q)}`).join(', ')}</div>` : '';
};
function itemRows(site) {
  const ns = countNs(site), cols = ns.length + 7, w = words();
  const rows = siteRows(site).map(x => {
    const { r, c, value, settled, diff } = x, v = { name: `${item(r.id).desc} ${r.id}`, book: c.book, final: c.known ? c.final : null, var: settled ? diff : null, value: settled ? value : null, who: namesOf(c.lines) };
    ns.forEach(n => { v['c' + n] = sumN(c.lines, n); });
    return { ...x, v, hits: itemHits(r.id, c.lines, w) };
  }).filter(({ c, hits, settled, diff }) => w.length ? hits : X.vonly === 'all' || (X.vonly === 'pending' ? c.pending : settled && diff !== 0));
  const out = arrange(rows);
  return out.slice(0, LIMIT * X.more).map(({ r, c, v, value, hits, nf, settled, diff }) => {
    const key = 'i:' + site.id + ':' + r.id, can = c.lines.some(l => l.status === 'done' && l.override == null);
    const open = site.uses_bays && (X.open.has(key) || hits.length > 0);
    const click = !c.lines.length ? '' : site.uses_bays ? `class="click" data-a="toggle" data-k="${esc(key)}"` : `class="click" data-a="line" data-id="${c.lines[0].id}"`;
    const row = `<tr ${click}><td>${site.uses_bays && c.lines.length ? arrow(key) : ''}${esc(item(r.id).desc)}<div class="muted">${esc(r.id)} ${nonActivePill(r.id)} ${c.pending ? '<span class="pill bad">Unsettled</span>' : ''} ${c.zero ? '<span class="pill done">Confirmed zero</span>' : ''} ${nf ? '<span class="pill warn">Not found</span>' : ''}</div>${alsoIn(r, site)}</td>
      <td class="r">${n2(c.book)}</td>${ns.map(n => `<td class="r">${n2(v['c' + n])}</td>`).join('')}<td class="r">${c.known ? n2(c.final) : '—'}</td>
      <td class="r">${settled ? signed(diff) : ''}</td><td class="r">${settled ? signed(value, jd) : ''}</td><td class="muted">${esc(v.who)}</td>
      <td>${can ? `<button class="btn small" data-a="recount" data-item="${esc(r.id)}" data-site="${site.id}">Recount</button>` : ''}</td></tr>`;
    return row + (open ? (hits.length ? hits : c.lines).map(l => `<tr class="click sub" data-a="line" data-id="${l.id}"><td colspan="2">Bay ${esc(X.bayById.get(l.bay).name)}</td>${lineCells(l, ns)}<td colspan="2"></td><td class="muted">${esc(namesOf([l]))}</td><td></td></tr>`).join('') : '');
  }).join('') + moreRow(out.length, cols) || emptyRow(cols);
}

// Every warehouse together, including items short in one place and over in another.
function allRows() {
  const w = words();
  const rows = rollup().map(r => {
    const lines = [...r.sites.values()].flatMap(c => c.lines);
    const a = r.all;
    return { r, hits: itemHits(r.id, lines, w), v: { name: `${item(r.id).desc} ${r.id}`, book: a.book, final: a.settled ? a.final : null, var: a.settled ? a.var : null, value: a.settled ? a.value : null,
      sites: [...r.sites.values()].map(c => `${c.site.code} ${c.site.name} ${c.lines.map(l => X.bayById.get(l.bay)).filter(b => !b.hidden).map(b => b.name).join(' ')}`).concat(r.other.map(o => o.w)).join(' ') } };
  }).filter(({ r, hits }) => w.length ? hits : X.vonly === 'all' || (X.vonly === 'pending' ? r.pending : r.all.settled && r.all.var !== 0))
    .sort((a, b) => (b.r.all.settled - a.r.all.settled) || Math.abs(b.r.all.value) - Math.abs(a.r.all.value) || b.r.all.book * b.r.cost - a.r.all.book * a.r.cost);
  const out = arrange(rows);
  return out.slice(0, LIMIT * X.more).map(({ r }) => `<tr><td>${esc(item(r.id).desc)}<div class="muted">${esc(r.id)} ${nonActivePill(r.id)} ${r.offset ? '<span class="pill warn">Offset between sites</span>' : ''} ${r.pending ? '<span class="pill bad">Unsettled</span>' : !r.counted ? '<span class="pill warn">Not counted</span>' : [...r.sites.values()].some(c => !c.known) ? '<span class="pill warn">Part counted</span>' : ''}</div></td>
      <td class="r">${n2(r.all.book)}</td><td class="r">${r.all.settled ? n2(r.all.final) : '…'}</td><td class="r">${r.all.settled ? signed(r.all.var) : ''}</td><td class="r">${r.all.settled ? signed(r.all.value, jd) : ''}</td>
      <td>${[...r.sites.values()].map(c => `<div class="muted">${esc(c.site.code)}: ${n2(c.book)} → ${c.known ? n2(c.final) : c.pending ? '…' : '?'} ${c.lines.filter(l => !X.bayById.get(l.bay).hidden).map(l => `<a href="#" data-a="line" data-id="${l.id}">${esc(X.bayById.get(l.bay).name)}</a>`).join(' ')}${c.lines.filter(l => X.bayById.get(l.bay).hidden).map(l => `<a href="#" data-a="line" data-id="${l.id}">detail</a>`).join('')}</div>`).join('')}${r.other.map(o => `<div class="muted">${esc(o.w)}: ${n2(o.qty)} → 0 <span class="pill warn">to be zeroed</span></div>`).join('')}</td>
      <td>${[...r.sites.values()].some(c => c.lines.some(l => l.status === 'done' && l.override == null)) ? `<button class="btn small" data-a="recount" data-item="${esc(r.id)}">Recount</button>` : ''}</td></tr>`).join('')
    + moreRow(out.length, 7) || emptyRow(7);
}

// ---------------------------------------------------------------- dialogs
function dialog(html) {
  const d = $('dlg'); d.innerHTML = `<div class="dlg"><button type="button" class="dx" data-x aria-label="Close">×</button>${html}</div>`;
  clickAway(d); delete d.dataset.dirty;
  if (!d.open) d.showModal();
  d.querySelectorAll('[data-x]').forEach(b => b.onclick = () => d.close());
  return d;
}
// Clicking outside a pop-up closes it, unless something in it has been typed or picked.
function clickAway(d) {
  if (d.dataset.away) return;
  d.dataset.away = '1';
  const outside = e => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
  let began = false;   // a text selection dragged out of the box must not close it
  d.addEventListener('pointerdown', e => { began = outside(e); });
  d.addEventListener('click', e => { if (began && outside(e) && !d.dataset.dirty) d.close(); began = false; });
  ['input', 'change'].forEach(t => d.addEventListener(t, e => { if (!e.target.matches('[data-search]')) d.dataset.dirty = '1'; }));
}
const closeBtn = '<div class="btns"><button class="btn" data-x>Close</button></div>';
async function act(fn, ok) {
  X.busy = true;
  try { await fn(); if (ok) toast(ok); X.busy = false; await refresh(true); return true; }
  catch (e) { X.busy = false; toast(errMsg(e), true); return false; }
}
const run = async (fn, args, ok) => { if (await act(() => rpc(fn, args), ok)) $('dlg').close(); };

const findText = s => s.toLowerCase().replace(/(\d)\s+(oz|ml|g|kg|lb|cm|mm|in)\b/g, '$1$2').replace(/(\d)\s*x\s*(?=\d)/g, '$1x');
function itemPicker(input, box, pick) {
  const norm = findText;
  const draw = () => {
    const t = norm(input.value).split(/\s+/).filter(Boolean);
    const found = t.length ? X.items.filter(i => { const h = norm(i[1] + ' ' + i[0]); return t.every(w => h.includes(w)); }) : [];
    const list = found.filter(i => i[2] === 'Active').slice(0, 30).concat(found.filter(i => i[2] !== 'Active').slice(0, 15));
    box.hidden = !list.length;
    box.innerHTML = list.map((i, k) => `<button type="button" data-id="${esc(i[0])}" class="${k ? '' : 'on'} ${i[2] === 'Active' ? '' : 'off'}">${esc(i[1])} <span class="muted">${esc(i[0])}</span> <span class="pill ${i[2] === 'Active' ? 'ok' : 'bad'}">${esc(i[2] || 'No status')}</span></button>`).join('');
  };
  input.oninput = draw;
  input.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = [...box.querySelectorAll('button')], k = all.findIndex(b => b.classList.contains('on'));
      const next = all[Math.max(0, Math.min(all.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) { if (all[k]) all[k].classList.remove('on'); next.classList.add('on'); next.scrollIntoView({ block: 'nearest' }); }
      e.preventDefault();
    }
    if (e.key === 'Enter') { const b = box.querySelector('button.on') || box.querySelector('button'); if (b) pick(b.dataset.id); e.preventDefault(); }
  };
  box.onclick = e => { const b = e.target.closest('[data-id]'); if (b) pick(b.dataset.id); };
}

// One line per team per count. A team that added pile by pile shows its total; tap the line to see the piles.
function entryRows(es, shown) {
  const groups = new Map();
  es.forEach(e => {
    const k = [e.n, e.device || e.source, ...e.people].join('|');
    if (!groups.has(k)) groups.set(k, { k, n: e.n, list: [] });
    groups.get(k).list.push(e);
  });
  const all = [...groups.values()].sort((a, b) => a.n - b.n);
  const sum = (list, f) => Math.round(list.reduce((t, e) => t + Number(e[f] || 0), 0) * 1000) / 1000;
  const flags = list => (list.some(e => e.held) ? ' <span class="pill warn">held</span>' : '') + (list.some(e => e.late) ? ' <span class="pill warn">late</span>' : '');
  const voidCell = e => e.voided ? esc(e.voided_by || '') : `<button class="btn small" data-void="${e.id}">Void</button>`;
  const struck = 'text-decoration:line-through;opacity:.55';
  return all.map((g, i) => {
    const live = g.list.filter(e => !e.voided), first = g.list[0], one = g.list.length === 1, open = shown.has(g.k), dmg = sum(live, 'damaged');
    const notes = [...new Set(live.map(e => e.note).filter(Boolean))];
    const peers = all.filter(x => x.n === g.n);
    const line = `<tr class="${one ? '' : 'click'}" ${one ? '' : `data-grp="${i}" data-key="${esc(g.k)}"`} style="${live.length ? '' : struck}">
      <td>${g.n}${first.submitted ? '' : ' (open)'}</td>
      <td class="r"><b>${n2(sum(live.length ? live : g.list, 'qty'))}</b>${live.length && live.every(e => e.not_here) ? ' not here' : ''}${dmg ? ` (${n2(dmg)} dmg)` : ''}</td>
      <td>${esc(first.people.join(', '))}${live.length > 1 ? `<div class="muted">${live.map(e => n2(e.qty)).join(' + ')}</div>` : ''}${notes.map(t => `<div class="muted">${esc(t)}</div>`).join('')}${flags(live)}</td>
      <td>${esc(first.device || first.source)}</td>
      <td>${stamp(g.list.reduce((m, e) => e.at > m ? e.at : m, first.at))}</td>
      <td>${one ? voidCell(first) : `<button class="btn small">${g.list.length} entries ${open ? '▴' : '▾'}</button>`}</td></tr>`;
    const parts = one ? '' : g.list.map(e => `<tr data-part="${i}" ${open ? '' : 'hidden'} style="${e.voided ? struck : ''}"><td></td><td class="r muted">${n2(e.qty)}${e.not_here ? ' not here' : ''}${Number(e.damaged) ? ` (${n2(e.damaged)} dmg)` : ''}</td><td class="muted">${esc(e.note || '')}${flags([e])}</td><td></td><td class="muted">${stamp(e.at)}</td><td>${voidCell(e)}</td></tr>`).join('');
    const total = peers.length > 1 && peers[peers.length - 1] === g ? `<tr><td><b>${g.n}</b></td><td class="r"><b>${n2(sum(peers.flatMap(x => x.list).filter(e => !e.voided && !e.held), 'qty'))}</b></td><td colspan="4"><b>Count ${g.n}, ${peers.length} teams together</b></td></tr>` : '';
    return line + parts + total;
  }).join('');
}

async function lineDialog(id, shown = new Set()) {
  const l = X.lineById.get(id), b = X.bayById.get(l.bay);
  const es = await rpc('sc_line_detail', { p_line: id });
  const d = dialog(`<h2>${esc(lineName(l))}</h2><p class="muted">${esc(l.item || '')} · ${b.hidden ? '' : 'Bay '}${esc(bayName(b))} · ${l.status}${l.final != null ? ' · final ' + n2(l.final) : ''}${l.override != null ? ' · override by ' + esc(l.override_by) + ': ' + esc(l.override_reason) : ''}</p>
    <table class="t"><tr><th>Count</th><th class="r">Cases</th><th>Who</th><th>Device</th><th>When</th><th></th></tr>${entryRows(es, shown)}</table>
    ${X.admin ? `<label>Override final (cases)</label><input id="oq" inputmode="decimal" value="${l.override == null ? '' : esc(l.override)}"><label>Reason</label><input id="or" value="${esc(l.override_reason || '')}">` : ''}
    ${b.hidden ? '' : `<label>Move this line to another bay</label><select id="mv"><option value="">—</option>${X.st.bays.filter(x => x.site_id === b.site_id && x.id !== b.id && !x.closed_at).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>`}
    <div class="btns">${l.status === 'done' && l.override == null ? '<button class="btn" id="rc">Ask for a recount</button>' : ''}${X.admin && l.override != null ? '<button class="btn" id="oc">Clear override</button>' : ''}${X.admin ? '<button class="btn primary" id="os">Save override</button>' : ''}<button class="btn" data-x>Close</button></div>`);
  d.querySelectorAll('[data-void]').forEach(btn => btn.onclick = async () => { if (await act(() => rpc('sc_void_entry', { p_entry: btn.dataset.void }), 'Removed')) lineDialog(id, shown); });
  d.querySelectorAll('[data-grp]').forEach(tr => tr.onclick = () => {
    const open = !shown.has(tr.dataset.key); if (open) shown.add(tr.dataset.key); else shown.delete(tr.dataset.key);
    d.querySelectorAll(`[data-part="${tr.dataset.grp}"]`).forEach(x => { x.hidden = !open; });
    const n = d.querySelectorAll(`[data-part="${tr.dataset.grp}"]`).length;
    tr.querySelector('button').textContent = `${n} entries ${open ? '▴' : '▾'}`;
  });
  const on = (i, f) => { const el = d.querySelector(i); if (el) el.onclick = f; };
  on('#os', () => { const q = d.querySelector('#oq').value.trim(); if (q === '' || isNaN(q)) return toast('Type the quantity', true); run('sc_override', { p_line: id, p_qty: +q, p_reason: d.querySelector('#or').value }, 'Override saved'); });
  on('#oc', () => run('sc_override', { p_line: id, p_qty: null, p_reason: null }, 'Override cleared'));
  on('#rc', () => run('sc_recount', { p_lines: [id] }, 'Recount requested'));
  const mv = d.querySelector('#mv'); if (mv) mv.onchange = () => mv.value && confirm('Move this line?') && run('sc_line_move', { p_line: id, p_bay: +mv.value }, 'Moved');
}

function bayDialog(id) {
  const b = X.bayById.get(id), lines = X.linesByBay.get(id) || [];
  const open = b.rounds.filter(r => !r.submitted);
  const d = dialog(`<h2>${b.hidden ? '' : 'Bay '}${esc(bayName(b))}</h2><p class="muted">${ST[b.status]}${b.n ? ' · next is count ' + b.n : ''}${b.active.length ? ' · now: ' + esc(b.active.join(', ')) : ''}${b.overlap.length ? ' · same person twice: ' + esc(b.overlap.join(', ')) : ''}${b.closed_reason ? ' · ' + esc(b.closed_reason) : ''}</p>
    ${lines.length ? '<input id="bq" type="search" data-search style="margin:8px 0" placeholder="Search items by words or ID" autocomplete="off">' : ''}
    <table class="t"><tr><th>Item</th>${b.rounds.map(r => `<th class="r">Count ${r.n}</th>`).join('')}<th class="r">Final</th></tr>
    ${lines.map(l => `<tr class="click" data-line="${l.id}" data-find="${esc(findText(lineName(l) + ' ' + (l.item || l.tag || '')))}"><td>${esc(lineName(l))}</td>${b.rounds.map(r => `<td class="r">${l.vals[r.n] == null ? '' : n2(l.vals[r.n])}</td>`).join('')}<td class="r">${l.status === 'done' ? n2(l.final) : `<span class="pill ${l.status === 'open' ? 'info' : 'bad'}">${l.status}</span>`}</td></tr>`).join('') || '<tr><td class="muted">Nothing counted.</td></tr>'}</table><p class="muted" id="bq0" hidden>No item here matches.</p>
    <div class="btns">${open.map(r => `<button class="btn" data-sub="${r.n}">Submit count ${r.n} for them</button>`).join('')}${b.active.length ? '<button class="btn" id="rel">Release bay</button>' : ''}</div>
    ${b.hidden ? '' : `<label>Name</label><input id="bn" value="${esc(b.name)}"><label>Aisle (group)</label><input id="ba" value="${esc(b.aisle)}"><label>Order within the group (lower comes first)</label><input id="bs" inputmode="numeric" value="${b.sort}">
    ${X.admin ? `<label>Counts required</label><select id="bc"><option value="">Site default</option><option value="1" ${b.counts_required === 1 ? 'selected' : ''}>1</option><option value="2" ${b.counts_required === 2 ? 'selected' : ''}>2</option></select>` : ''}
    <label>Merge this bay into</label><select id="bm"><option value="">—</option>${X.st.bays.filter(x => x.site_id === b.site_id && x.id !== b.id && !x.closed_at).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>`}
    <div class="btns">${b.hidden ? '' : `${!lines.length && !b.rounds.length ? '<button class="btn danger" id="del">Delete</button>' : ''}<button class="btn" id="cl">${b.closed_at ? 'Reopen' : 'Close bay (exclude)'}</button><button class="btn primary" id="sv">Save</button>`}<button class="btn" data-x>Done</button></div>`);
  d.querySelectorAll('[data-line]').forEach(tr => tr.onclick = () => lineDialog(+tr.dataset.line));
  const bq = d.querySelector('#bq');
  if (bq) bq.oninput = () => {
    const words = findText(bq.value).split(/\s+/).filter(Boolean);
    let n = 0;
    d.querySelectorAll('tr[data-find]').forEach(tr => { tr.hidden = !words.every(w => tr.dataset.find.includes(w)); if (!tr.hidden) n++; });
    d.querySelector('#bq0').hidden = n > 0;
  };
  d.querySelectorAll('[data-sub]').forEach(x => x.onclick = () => confirm('Treat what has been entered as the finished count?') && run('sc_submit_round', { p_bay: id, p_n: +x.dataset.sub }, 'Submitted'));
  const on = (i, f) => { const el = d.querySelector(i); if (el) el.onclick = f; };
  on('#rel', () => run('sc_release_bay', { p_bay: id }, 'Released'));
  on('#sv', () => { const p = { id, name: d.querySelector('#bn').value, aisle: d.querySelector('#ba').value, sort: parseInt(d.querySelector('#bs').value, 10) || 0 }; const c = d.querySelector('#bc'); if (c && (c.value ? +c.value : null) !== b.counts_required) p.counts_required = c.value ? +c.value : null; run('sc_bay_save', { p }, 'Saved'); });
  on('#del', () => confirm('Delete this bay?') && run('sc_bay_delete', { p_bay: id }, 'Deleted'));
  on('#cl', () => { if (b.closed_at) return run('sc_bay_save', { p: { id, closed: false } }, 'Reopened'); const r = prompt('Why is this bay being closed?'); if (r) run('sc_bay_save', { p: { id, closed: true, reason: r } }, 'Closed'); });
  const bm = d.querySelector('#bm'); if (bm) bm.onchange = () => bm.value && confirm('Move everything into that bay and close this one?') && run('sc_bay_merge', { p_from: id, p_into: +bm.value }, 'Merged');
}

function deviceDialog(id) {
  const v = X.st.devices.find(x => x.id === id);
  const d = dialog(`<h2>${v.approved ? 'Device' : 'Approve this device'}</h2><p>People: <b>${esc(v.people.join(', '))}</b></p><label>Device name</label><input id="dn" value="${esc(v.name || 'Tablet ' + (X.st.devices.indexOf(v) + 1))}">
    <div class="btns">${v.revoked ? '<button class="btn" id="un">Allow again</button>' : '<button class="btn danger" id="rv">Remove</button>'}<button class="btn primary" id="ok">${v.approved ? 'Save' : 'Approve'}</button><button class="btn" data-x>Close</button></div>`);
  const name = () => d.querySelector('#dn').value;
  d.querySelector('#ok').onclick = () => run('sc_device_set', { p_device: id, p_name: name(), p_approve: true, p_revoke: null }, 'Saved');
  const rv = d.querySelector('#rv'); if (rv) rv.onclick = () => run('sc_device_set', { p_device: id, p_name: name(), p_approve: false, p_revoke: true }, 'Removed');
  const un = d.querySelector('#un'); if (un) un.onclick = () => run('sc_device_set', { p_device: id, p_name: name(), p_approve: false, p_revoke: false }, 'Allowed');
}

async function unknownDialog(id) {
  const u = X.st.unknowns.find(x => x.id === id);
  let urls = [];
  if (u.photos.length) { const { data } = await sb.storage.from('sc-photos').createSignedUrls(u.photos, 3600); urls = (data || []).map(x => x.signedUrl).filter(Boolean); }
  const lines = X.st.lines.filter(l => l.key === 'U:' + id);
  const d = dialog(`<h2>${esc(u.tag)} · ${esc(u.label_text)}</h2><p class="muted">Bay ${esc(bayName(X.bayById.get(u.bay_id)))} · ${esc(u.people.join(', '))} · ${lines.map(l => Object.entries(l.vals).map(([n, q]) => `count ${n}: ${q}`).join(', ')).join(' | ')}</p>
    <div class="photos">${urls.map(x => `<a href="${x}" target="_blank" rel="noopener"><img src="${x}" alt="label photo"></a>`).join('') || '<p class="muted">No photo has arrived yet.</p>'}</div>
    <label>It is this item</label><input id="uq" placeholder="Search by words or ID" autocomplete="off"><div class="hits" id="uh" hidden></div>
    <div class="btns"><button class="btn" id="up">Ask for another photo</button><button class="btn danger" id="un">Not our stock</button><button class="btn" data-x>Close</button></div>`);
  itemPicker(d.querySelector('#uq'), d.querySelector('#uh'), x => confirm(`Move these counts to:\n${item(x).desc}?`) && run('sc_unknown_resolve', { p_unknown: id, p_how: 'match', p_item: x }, 'Matched'));
  d.querySelector('#up').onclick = () => run('sc_unknown_resolve', { p_unknown: id, p_how: 'photo' }, 'The tablets will ask for a photo');
  d.querySelector('#un').onclick = () => { const r = prompt('Why is it not our stock?'); if (r) run('sc_unknown_resolve', { p_unknown: id, p_how: 'not_stock', p_reason: r }, 'Excluded'); };
}

function heldDialog(round, dev) {
  const h = X.st.held.find(x => x.round === round && x.device === dev), b = X.bayById.get(h.bay);
  const d = dialog(`<h2>Bay ${esc(bayName(b))}, count ${h.n}</h2><p>${esc(h.name || 'A second tablet')} (${esc(h.people.join(', '))}) entered ${h.entries} figure(s) without knowing someone else was counting. What happened?</p>
    <div class="btns" style="flex-direction:column;align-items:stretch"><button class="btn" data-h="add">They were helping: add the figures together</button><button class="btn" data-h="separate">It was a separate count: keep it as the next count</button><button class="btn danger" data-h="discard">Throw their figures away</button><button class="btn" data-x>Close</button></div>`);
  d.querySelectorAll('[data-h]').forEach(x => x.onclick = () => run('sc_resolve_held', { p_round: round, p_device: dev, p_how: x.dataset.h }, 'Sorted'));
}
function reportDialog(id) {
  const r = X.st.reports.find(x => x.id === id);
  const d = dialog(`<h2>Wrong item in bay ${esc(bayName(X.bayById.get(r.bay_id)))}</h2><p>Listed as <b>${esc(r.from_key.startsWith('U:') ? 'unidentified item' : item(r.from_key).desc)}</b>.<br>${esc(r.people.join(', '))} say it is <b>${esc(item(r.to_key).desc)}</b>.</p>
    <div class="btns"><button class="btn" id="no">Reject: recount both</button><button class="btn primary" id="yes">Accept: move the earlier counts</button><button class="btn" data-x>Close</button></div>`);
  d.querySelector('#yes').onclick = () => run('sc_report_resolve', { p_report: id, p_accept: true }, 'Accepted');
  d.querySelector('#no').onclick = () => run('sc_report_resolve', { p_report: id, p_accept: false }, 'Sent for recount');
}

// ---------------------------------------------------------------- paper
function bindPaper() {
  const ps = $('psite'); if (ps) ps.onchange = () => { X.paper.site = +ps.value; X.paper.bay = null; render(); };
  const pb = $('pbay'); if (pb) pb.onchange = () => { X.paper.bay = +pb.value; render(); };
  const view = $('view');
  view.querySelectorAll('input[data-who]').forEach(i => i.onchange = saveWho);
  view.querySelectorAll('input.n').forEach(bindCell);
  view.querySelectorAll('tr[data-row]').forEach(bindRow);
  const add = $('padd');
  if (add) itemPicker(add, $('phits'), id => {
    add.value = ''; $('phits').hidden = true;
    let tr = paperTr(id);
    if (!tr) {
      (X.paper.extra[X.paper.bay] = X.paper.extra[X.paper.bay] || []).push(id);
      const table = view.querySelector('.paper table');
      table.tBodies[table.tBodies.length - 1].insertAdjacentHTML('beforeend', paperRow(id, item(id).desc));
      tr = paperTr(id);
      tr.querySelectorAll('input.n').forEach(bindCell); bindRow(tr);
    }
    const t = tr.querySelector(`input.n[data-n="${X.paper.col}"]`);
    t.dataset.back = '1'; t.focus(); t.scrollIntoView({ block: 'center' });
  });
}
function paperRow(key, name, l) {
  const id = l ? l.item : key;
  return `<tr data-row="${esc(key)}"><td>${esc(name)}<div class="muted">${esc(id || '')}</div></td>${X.paper.cols.map(n => `<td class="r"><input class="n${!l || l.vals[n] == null ? '' : ' saved'}" inputmode="decimal" data-line="${l ? l.id : ''}" data-key="${esc(key)}" data-n="${n}" value="${!l || l.vals[n] == null ? '' : esc(l.vals[n])}"></td>`).join('')}
    <td>${!l || l.status === 'open' ? '<span class="muted">—</span>' : l.status === 'done' ? '<span class="pill ok">' + n2(l.final) + '</span>' : '<span class="pill bad">Recount</span>'}</td>
    <td class="acts">${id ? '<button type="button" class="btn small" data-change>Change item</button> <button type="button" class="btn small" data-remove>Remove</button>' : ''}</td></tr>`;
}
const paperTr = key => [...document.querySelectorAll('.paper tr[data-row]')].find(t => t.dataset.row === key);
function bindCell(inp) {
  inp.onfocus = () => inp.select();
  inp.onchange = () => savePaper(inp);
  inp.onkeydown = e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // A row just added goes back to the search box; otherwise move down the column.
    const col = [...document.querySelectorAll(`.paper input.n[data-n="${inp.dataset.n}"]`)];
    const next = inp.dataset.back ? null : col[col.indexOf(inp) + 1];
    delete inp.dataset.back;
    (next || $('padd')).focus();
  };
}
function bindRow(tr) {
  const c = tr.querySelector('[data-change]'); if (c) c.onclick = () => changeItem(tr);
  const r = tr.querySelector('[data-remove]'); if (r) r.onclick = () => removeRow(tr);
}
function saveWho() { const o = {}; document.querySelectorAll('input[data-who]').forEach(i => { o[i.dataset.who] = i.value.trim(); }); try { localStorage.setItem('sc-who-' + X.paper.bay, JSON.stringify(o)); } catch (e) {} }
const whoFor = n => { const i = document.querySelector(`input[data-who="${n}"]`); return i ? i.value.trim() : ''; };
const paperSave = (key, n, qty, who) => rpc('sc_paper_save', { p_bay: X.paper.bay, p_item: key, p_n: n, p_qty: qty, p_who: who || whoFor(n) });
// Live figures on a row, from the server: tablet figures cannot be edited here, only paper ones.
async function rowEntries(key) {
  const find = list => list.find(x => x.bay === X.paper.bay && x.key === key);
  const l = find(X.st.lines) || find((await rpc('sc_desk_state', { p_event: X.ev })).lines);
  return l ? (await rpc('sc_line_detail', { p_line: l.id })).filter(e => !e.voided) : [];
}
const tabletMsg = 'This was counted on a tablet. Change it in Counts & variance.';
// "128+64" and "1,230" are accepted. Returns null for blank, NaN for anything else.
function paperQty(text) {
  const v = text.replace(/[,\s]/g, '');
  if (v === '') return null;
  return /^(\d+(\.\d+)?|\.\d+)(\+(\d+(\.\d+)?|\.\d+))*$/.test(v) ? Math.round(v.split('+').reduce((a, x) => a + Number(x), 0) * 1000) / 1000 : NaN;
}
// Saves one box without redrawing the grid, so typing carries on; results refresh when focus leaves.
async function savePaper(inp) {
  const q = paperQty(inp.value);
  if (Number.isNaN(q)) { toast('Numbers only', true); inp.value = inp.defaultValue; inp.focus(); return; }
  try {
    if (inp.defaultValue !== '' && (await rowEntries(inp.dataset.key)).some(e => e.source !== 'paper' && e.n === +inp.dataset.n)) {
      inp.value = inp.defaultValue; return toast(tabletMsg, true);
    }
    await paperSave(inp.dataset.key, +inp.dataset.n, q);
    inp.value = inp.defaultValue = q === null ? '' : String(q);
    inp.classList.add('saved');
  } catch (e) { toast(errMsg(e), true); inp.classList.remove('saved'); }
}
const dropExtra = key => { X.paper.extra[X.paper.bay] = (X.paper.extra[X.paper.bay] || []).filter(x => x !== key); };
async function removeRow(tr) {
  const key = tr.dataset.row;
  const filled = [...tr.querySelectorAll('input.n')].filter(i => i.value.trim() !== '' || i.defaultValue !== '');
  if (!filled.length) { dropExtra(key); tr.remove(); return $('padd').focus(); }
  try {
    const es = await rowEntries(key);
    if (es.some(e => e.source !== 'paper')) return toast(tabletMsg, true);
    if (!confirm(`Remove this item from the sheet?\n\n${item(key).desc}`)) return;
    await act(async () => { for (const n of new Set(es.map(e => e.n))) await paperSave(key, n, null); dropExtra(key); tr.remove(); }, 'Removed');
  } catch (e) { toast(errMsg(e), true); }
}
function changeItem(tr) {
  const from = tr.dataset.row;
  const d = dialog(`<h2>Change item</h2><p>Now: <b>${esc(item(from).desc)}</b></p><label>Should be</label><input id="cq" placeholder="Search by words or ID" autocomplete="off"><div class="hits" id="ch" hidden></div><div class="btns"><button class="btn" data-x>Cancel</button></div>`);
  d.querySelector('#cq').focus();
  itemPicker(d.querySelector('#cq'), d.querySelector('#ch'), async to => {
    if (to === from) return d.close();
    try {
      const es = await rowEntries(from), target = await rowEntries(to);
      const counts = [...new Set(es.map(e => e.n))];
      if (es.some(e => e.source !== 'paper') || target.some(e => e.source !== 'paper' && counts.includes(e.n))) return toast(tabletMsg, true);
      const sum = (list, n) => list.filter(e => e.n === n).reduce((a, e) => a + Number(e.qty), 0);
      if (target.some(e => counts.includes(e.n)) && !confirm(`${item(to).desc} is already on this sheet. Add the two figures together?`)) return;
      const ok = await act(async () => {
        for (const n of counts) {
          const who = whoFor(n) || es.find(e => e.n === n).people.join(', ');
          await paperSave(to, n, sum(es, n) + sum(target, n), who);
          await paperSave(from, n, null);
        }
        const list = X.paper.extra[X.paper.bay] = X.paper.extra[X.paper.bay] || [];
        const k = list.indexOf(from);
        if (k >= 0) list.splice(k, 1, to); else if (!counts.length) list.push(to);
        d.close();
      }, 'Item changed');
      if (ok) { const t = paperTr(to); t && t.scrollIntoView({ block: 'center' }); }
    } catch (e) { toast(errMsg(e), true); }
  });
}
function printSheet(n) {
  const site = X.siteById.get(X.paper.site), b = X.bayById.get(X.paper.bay);
  let ids;
  if (n === 1) ids = site.uses_bays ? [] : X.st.book.filter(([w, , q]) => w === site.code && Number(q) > 0).map(x => x[1]);
  else ids = (X.linesByBay.get(b.id) || []).filter(l => l.item && (l.status === 'recount' || l.status === 'supervisor' || (site.counts_required > 1 && l.status === 'open'))).map(l => l.item);
  ids.sort((a, c) => item(a).desc.localeCompare(item(c).desc));
  const rows = ids.map(i => `<tr><td>${esc(i)}</td><td>${esc(item(i).desc)}</td><td></td><td></td></tr>`).join('') + '<tr><td></td><td></td><td></td><td></td></tr>'.repeat(site.uses_bays && n === 1 ? 26 : 20);
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print', true);
  w.document.write(`<!DOCTYPE html><title>Count sheet</title><style>body{font:12px Arial;margin:14px}h1{font-size:18px;margin:0 0 4px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #555;padding:5px;height:18px}th{background:#eee;text-align:left}thead{display:table-header-group}.f{margin:6px 0 10px}@page{margin:12mm}</style>
    <table><thead><tr><th colspan="4" style="background:#fff;border:0"><h1>${esc(site.name)}${b.hidden ? '' : ' · Bay ' + esc(b.name)} · ${n === 1 ? 'Count sheet' : 'Recount sheet'}</h1><div class="f">Count number: ____ &nbsp; Counted by: _______________________ &nbsp; Time: ________ &nbsp; Count in CASES. Write 0 if none.</div></th></tr>
    <tr><th style="width:75px">ID</th><th>Item</th><th style="width:90px">Cases</th><th style="width:110px">Note</th></tr></thead><tbody>${rows}</tbody></table>`);
  w.document.close(); w.focus(); w.print();
}
function pasteDialog() {
  const d = dialog(`<h2>Paste from Excel</h2><p class="muted">Columns: Inventory ID, Count 1, Count 2 (Count 2 optional). One item per row.</p><textarea id="pt" rows="10"></textarea><div id="pp"></div><div class="btns"><button class="btn" id="pv">Preview</button><button class="btn primary" id="ps" disabled>Save</button><button class="btn" data-x>Close</button></div>`);
  let rows = [];
  d.querySelector('#pv').onclick = () => {
    const bad = []; rows = [];
    d.querySelector('#pt').value.split(/\r?\n/).filter(x => x.trim()).forEach(line => {
      const c = line.split(/\t|;|,(?=\s*\d)/).map(x => x.trim());
      const vals = [c[1], c[2]].map(x => x === undefined || x === '' ? null : +x);
      if (!X.itemMap.has(c[0]) || vals.some(v => v !== null && (isNaN(v) || v < 0)) || vals.every(v => v === null)) bad.push(line); else rows.push([c[0], vals]);
    });
    d.querySelector('#pp').innerHTML = `<p>${rows.length} rows ready.</p>${bad.length ? `<div class="warnbox">These do not match and will be skipped:<br>${bad.map(esc).join('<br>')}</div>` : ''}`;
    d.querySelector('#ps').disabled = !rows.length;
  };
  d.querySelector('#ps').onclick = async () => {
    const who = [whoFor(1), whoFor(2)];
    if (await act(async () => { for (const [id, vals] of rows) for (let k = 0; k < 2; k++) if (vals[k] !== null) await rpc('sc_paper_save', { p_bay: X.paper.bay, p_item: id, p_n: k + 1, p_qty: vals[k], p_who: who[k] }); }, 'Saved ' + rows.length + ' rows')) d.close();
  };
}

// ---------------------------------------------------------------- export
let excelLoading;
function excel() {
  if (window.ExcelJS) return Promise.resolve();
  return excelLoading || (excelLoading = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'assets/exceljs.min.js'; s.onload = res; s.onerror = () => { excelLoading = null; rej(new Error("Couldn't load the Excel library")); }; document.head.appendChild(s); }));
}
async function download(wb, name) {
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const stampName = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const idCell = id => (/^\d+$/.test(id) ? Number(id) : id);
function sheetOf(wb, name, head, rows, widths) {
  const ws = wb.addWorksheet(name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  ws.addRow(head).font = { bold: true }; rows.forEach(r => ws.addRow(r));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  head.forEach((h, i) => { ws.getColumn(i + 1).width = (widths && widths[i]) || Math.max(12, String(h).length + 2); });
  return ws;
}
// One sheet per warehouse, built only from finals.
async function exportUpload() {
  await excel(); await refresh(true);
  const wb = new ExcelJS.Workbook(), rows = rollup();
  let draft = false;
  X.st.sites.forEach(site => {
    const out = []; let pending = 0;
    rows.forEach(r => {
      const c = r.sites.get(site.id); if (!c) return;
      if (c.pending) { pending++; return; }
      const counted = c.lines.length > 0 || c.zero;
      const q = counted ? c.final : 0;
      if (!counted && !(c.book > 0)) return;
      if (q === 0 && (!X.zeros || !(c.book > 0))) return;
      if (!counted && !site.closed_at) return;   // not counted yet: never send a zero from a draft
      const it = item(r.id);
      out.push([idCell(r.id), it.desc, it.status, q]);
    });
    if (!site.closed_at) draft = true;
    sheetOf(wb, (site.closed_at ? '' : 'DRAFT ') + site.code, ['Inventory ID', 'Description', 'Item Status', 'Count'], out.sort((a, b) => a[1].localeCompare(b[1])), [14, 70, 12, 10]);
    if (pending) toast(`${site.name}: ${pending} unsettled item(s) left out`, true);
  });
  // Warehouses that are not counted are to end up empty.
  otherBook().forEach(o => {
    const out = o.items.map(([id]) => { const it = item(id); return [idCell(id), it.desc, it.status, 0]; });
    sheetOf(wb, (draft ? 'DRAFT ' : '') + o.w, ['Inventory ID', 'Description', 'Item Status', 'Count'], out.sort((a, b) => a[1].localeCompare(b[1])), [14, 70, 12, 10]);
  });
  await download(wb, `${draft ? 'DRAFT-' : ''}stock-count-upload-${stampName()}.xlsx`);
}
async function exportFull(quiet) {
  await excel();
  if (!quiet) await refresh(true);
  const ex = await rpc('sc_export', { p_event: X.ev });
  const wb = new ExcelJS.Workbook(), s = X.st, sites = s.sites, others = otherBook().map(o => o.w);
  const summary = rollup().sort((a, b) => item(a.id).desc.localeCompare(item(b.id).desc)).map(r => {
    const it = item(r.id), cells = sites.map(x => r.sites.get(x.id)), a = r.all;
    return [idCell(r.id), it.desc, it.status, it.cls || '', it.cost, ...sites.map(x => x.code).concat(others).map(w => X.bookBy.get(w + '|' + r.id) || 0), a.book, ...cells.map(c => c && c.known ? c.final : ''), a.settled ? a.var : '', a.settled ? Math.round(a.value * 100) / 100 : '', r.pending ? 'Unsettled' : r.counted ? '' : 'Not counted'];
  });
  sheetOf(wb, 'Summary', ['Inventory ID', 'Description', 'Item Status', 'Item Class', 'Avg Cost', ...sites.map(x => x.code).concat(others).map(w => `On Hand (${w})`), 'On Hand (all)', ...sites.map(x => `Final (${x.code})`), 'Variance Qty', 'Variance $', 'Note'], summary, [14, 60]);
  const maxN = Math.max(2, ...s.lines.flatMap(l => Object.keys(l.vals).map(Number)));
  const ns = Array.from({ length: maxN }, (_, i) => i + 1);
  const who = (l, n) => [...new Set(ex.entries.filter(e => e.line === l.id && e.n === n && !e.voided).flatMap(e => e.people))].join(', ');
  sheetOf(wb, 'Lines', ['Site', 'Bay', 'Inventory ID', 'Description', ...ns.map(n => 'Count ' + n), 'Final', 'Status', 'Damaged', 'Override by', 'Reason', ...ns.map(n => 'Count ' + n + ' by')],
    s.lines.map(l => { const b = X.bayById.get(l.bay); return [X.siteById.get(b.site_id).code, b.hidden ? '' : b.name, l.item ? idCell(l.item) : l.tag, lineName(l), ...ns.map(n => l.vals[n] == null ? '' : Number(l.vals[n])), l.final == null ? '' : Number(l.final), l.status, Number(l.damaged) || '', l.override_by || '', l.override_reason || '', ...ns.map(n => who(l, n))]; }), [8, 10, 14, 55]);
  sheetOf(wb, 'Entries', ['Site', 'Bay', 'Item', 'Count', 'Cases', 'Damaged', 'Note', 'People', 'Device', 'Source', 'When', 'Held', 'Voided'],
    ex.entries.map(e => { const l = X.lineById.get(e.line); const b = l && X.bayById.get(l.bay); return [b ? X.siteById.get(b.site_id).code : '', b && !b.hidden ? b.name : '', l ? lineName(l) : '(removed)', e.n, Number(e.qty), Number(e.damaged) || '', e.note || '', e.people.join(', '), e.device || '', e.source, new Date(e.at), e.held ? 'yes' : '', e.voided ? 'yes' : '']; }), [8, 10, 55]);
  sheetOf(wb, 'Unknown items', ['Tag', 'Bay', 'Label', 'Status', 'Matched to', 'Reason', 'Found by'], s.unknowns.map(u => [u.tag, bayName(X.bayById.get(u.bay_id)), u.label_text, u.status, u.matched_id || '', u.reason || '', u.people.join(', ')]), [8, 12, 50]);
  sheetOf(wb, 'Confirmed zero', ['Site', 'Inventory ID', 'Description', 'Reason', 'By'], s.zeros.map(z => [X.siteById.get(z.site_id).code, idCell(z.inventory_id), item(z.inventory_id).desc, z.reason, z.by_name]), [8, 14, 55, 40]);
  sheetOf(wb, 'Log', ['When', 'Who', 'Action', 'Id', 'Note'], ex.log.map(x => [new Date(x.at), x.who, x.action, x.id, x.note]), [20, 28, 24, 10, 70]);
  await download(wb, `stock-count-${quiet ? 'backup' : 'full'}-${s.event.kind}-${stampName()}.xlsx`);
  X.lastBackup = Date.now();
}

async function snapshot() {
  if (!confirm('Fetch fresh stock from Acumatica and take a new book snapshot?')) return;
  X.busy = true;
  try {
    const t0 = await rpc('sc_stock_refresh');
    toast('Fetching stock from Acumatica. This takes a minute or two.');
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) { await new Promise(r => setTimeout(r, 5000)); ok = new Date(await rpc('sc_stock_synced_at')) >= new Date(new Date(t0) - 5000); }
    if (!ok && !confirm('Fresh stock did not arrive. Take the snapshot with the older stock figures anyway?')) { X.busy = false; return; }
    const r = await rpc('sc_snapshot', { p_event: X.ev });
    toast(`Snapshot taken: ${r.rows} rows`);
  } catch (e) { toast(errMsg(e), true); }
  X.busy = false; X.items = null; await refresh(true);
}

// ---------------------------------------------------------------- clicks
document.addEventListener('click', async e => {
  const t = e.target.closest('#main [data-a]'); if (!t) return;
  const a = t.dataset.a, d = t.dataset;
  if (t.tagName === 'A') e.preventDefault();
  try {
    if (a === 'tab') { X.tab = d.k; render(); window.scrollTo(0, 0); }
    else if (a === 'refresh') await refresh(true);
    else if (a === 'vonly') { X.vonly = d.k; X.more = 1; render(); }
    else if (a === 'bfilter') { X.bfilter = d.k; render(); }
    else if (a === 'bsite') { X.bsite = +d.id || null; render(); }
    else if (a === 'bshow') { X.bshow = d.k; render(); }
    else if (a === 'rsite') { X.rsite = +d.id || null; render(); }
    else if (a === 'rprint') printRecounts(d.k === 'figures');
    else if (a === 'sort') {
      const k = viewKey(), now = X.sort[k], first = d.num ? -1 : 1, col = d.sort;   // numbers start biggest first
      if (!now || now.col !== col) X.sort[k] = { col, dir: first }; else if (now.dir === first) now.dir = -first; else delete X.sort[k];
      render();
    }
    else if (a === 'clearcols') { delete X.sort[viewKey()]; delete X.filt[viewKey()]; render(); }
    else if (a === 'vsite') { X.vsite = d.id === 'all' ? 'all' : +d.id; X.vq = ''; X.more = 1; render(); }
    else if (a === 'bymode') { X.bymode = d.k; X.vq = ''; X.more = 1; render(); }
    else if (a === 'issue') { X.issue = d.k; render(); }
    else if (a === 'itype') { X.itype[X.issue] = d.k; render(); }
    else if (a === 'bulk') await bulkAct(d.k);
    else if (a === 'dismiss') await act(() => rpc('sc_dismiss', { p_event: X.ev, p_keys: [d.key] }), 'Cleared');
    else if (a === 'more') { X.more++; render(); }
    else if (a === 'toggle') { X.open.has(d.k) ? X.open.delete(d.k) : X.open.add(d.k); render(); }
    else if (a === 'openall') {
      const site = siteTab();
      siteLines(site).forEach(l => X.open.add(X.bymode === 'bay' ? 'b:' + l.bay : 'i:' + site.id + ':' + l.item)); render();
    }
    else if (a === 'closeall') { X.open = new Set(); render(); }
    else if (a === 'bay') bayDialog(+d.id);
    else if (a === 'line') await lineDialog(+d.id);
    else if (a === 'device') deviceDialog(d.id);
    else if (a === 'unknown') await unknownDialog(d.id);
    else if (a === 'nonactive') nonActiveDialog(d.id);
    else if (a === 'decide') await act(() => rpc('sc_request_decide', { p_id: +d.id, p_ok: !!d.ok }), d.ok ? 'Approved' : 'Declined');
    else if (a === 'resolve') await act(() => rpc('sc_issue_resolve', { p_id: d.id }), 'Cleared');
    else if (a === 'addteam') {
      const p = { lead: $('tlead').value, partner: $('tpartner').value, supervisor: $('tsup').checked, site: $('twh').value };
      if (await act(() => rpc('sc_team_save', { p_event: X.ev, p }), 'Team added')) $('tlead').focus();
    }
    else if (a === 'editteam') teamDialog(+d.id);
    else if (a === 'copyteams') await act(() => rpc('sc_teams_copy', { p_event: X.ev }), 'Teams copied, same PINs');
    else if (a === 'newpin') { if (confirm('Give this team a new PIN? Their tablet is signed out.')) await act(() => rpc('sc_team_reset', { p_team: +d.id, p_remove: false }), 'New PIN made'); }
    else if (a === 'rmteam') { if (confirm('Remove this team? Their tablet is signed out. What they counted stays.')) await act(() => rpc('sc_team_reset', { p_team: +d.id, p_remove: true }), 'Team removed'); }
    else if (a === 'signout') { if (confirm('Sign this tablet out? Anything already counted on it is still accepted.')) await act(() => rpc('sc_device_set', { p_device: d.id, p_name: null, p_approve: false, p_revoke: true }), 'Signed out'); }
    else if (a === 'bigvar') bigVarDialog(+d.site, d.id);
    else if (a === 'delevent') {
      const ev = X.events.find(e => e.id === X.ev);
      if (confirm(`Delete the rehearsal count "${ev.name}"? All its bays and counts go for good.`) && await act(() => rpc('sc_event_delete', { p_event: X.ev }).then(() => { X.ev = null; X.st = null; }), 'Deleted')) await reloadEvents();
    }
    else if (a === 'held') heldDialog(+d.round, d.dev);
    else if (a === 'report') reportDialog(d.id);
    else if (a === 'ack') await act(() => rpc('sc_ack', { p_what: d.w, p_event: X.ev }));
    else if (a === 'recount') {
      const ids = X.st.lines.filter(l => l.item === d.item && l.status === 'done' && l.override == null && (!d.site || X.bayById.get(l.bay).site_id === +d.site)).map(l => l.id);
      if (confirm(`Recount this item in ${ids.length} bay(s)?`)) await act(() => rpc('sc_recount', { p_lines: ids }), 'Recount requested');
    }
    else if (a === 'all') document.querySelectorAll('.zk').forEach(c => { c.checked = t.checked; t.checked ? X.zsel.add(c.dataset.key) : X.zsel.delete(c.dataset.key); });
    else if (a === 'zero') {
      const still = new Set(notFound().filter(r => inSite(r.site.id)).map(r => r.site.id + '|' + r.id)), picked = [...X.zsel].filter(k => still.has(k));
      if (!picked.length) return toast('Tick some items first', true);
      const reason = prompt(`Confirm ${picked.length} item(s) as zero. Reason:`); if (!reason) return;
      const by = {}; picked.forEach(k => { const [site, id] = k.split('|'); (by[site] = by[site] || []).push(id); });
      if (await act(async () => { for (const [s, items] of Object.entries(by)) await rpc('sc_zero', { p_site: +s, p_items: items, p_reason: reason }); }, 'Confirmed')) { X.zsel = new Set(); render(); }
    }
    else if (a === 'unzero') await act(() => rpc('sc_zero', { p_site: +d.site, p_items: [d.item], p_reason: null, p_undo: true }), 'Undone');
    else if (a === 'print') printSheet(+d.n);
    else if (a === 'paste') pasteDialog();
    else if (a === 'finishn') { saveWho(); await act(() => rpc('sc_submit_round', { p_bay: X.paper.bay, p_n: +d.n }), `Count ${d.n} finished`); }
    else if (a === 'snapshot') await snapshot();
    else if (a === 'baysadd') await addBays();
    else if (a === 'baysremove') await removeBays([...X.sel]);
    else if (a === 'bayone') await removeBays([+d.id]);
    else if (a === 'bayrestore') { const b = X.bayById.get(+d.id); await act(() => rpc('sc_bay_save', { p: { id: b.id, closed: false } }), 'Restored'); }
    else if (a === 'baysite') { X.baySite = +d.id; X.sel = new Set(); render(); }
    else if (a === 'selall') { X.st.bays.filter(b => b.site_id === baySite().id && !b.closed_at && !b.hidden).forEach(b => X.sel.add(b.id)); render(); }
    else if (a === 'selnone') { X.sel = new Set(); render(); }
    else if (a === 'newevent') newEventDialog();
    else if (a === 'log') { const ex = await rpc('sc_export', { p_event: X.ev }); dialog(`<h2>Activity log</h2><table class="t">${ex.log.slice().reverse().slice(0, 300).map(x => `<tr><td>${stamp(x.at)}</td><td>${esc(x.who)}</td><td>${esc(x.action.replace('stockcount.', ''))}</td><td>${esc(x.note)}</td></tr>`).join('') || '<tr><td>Nothing yet.</td></tr>'}</table>${closeBtn}`); }
    else if (a === 'close') { const big = largeVars().filter(v => v.site.id === +d.id).length; if (confirm((big ? `${big} large variance(s) have not been reviewed. ` : '') + 'Close this site? Counting stops there.')) await act(() => rpc('sc_site_close', { p_site: +d.id, p_close: true }), 'Closed'); }
    else if (a === 'reopen') { const r = prompt('Why reopen it?'); if (r) await act(() => rpc('sc_site_close', { p_site: +d.id, p_close: false, p_reason: r }), 'Reopened'); }
    else if (a === 'upload') await exportUpload();
    else if (a === 'full') await exportFull(false);
    else if (a === 'zeros') X.zeros = t.checked;
    else if (a === 'backup') { X.backup = t.checked; X.lastBackup = Date.now(); try { localStorage.setItem('sc-backup', t.checked ? '1' : '0'); } catch (e) {} }
  } catch (err) { toast(errMsg(err), true); }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.classList.contains('ik')) { t.checked ? X.isel.add(t.dataset.key) : X.isel.delete(t.dataset.key); t.blur(); render(); }
  else if (t.classList.contains('ikall')) { issueRows(X.issue).filter(r => r.bulk).forEach(r => t.checked ? X.isel.add(r.key) : X.isel.delete(r.key)); t.blur(); render(); }
  else if (t.classList.contains('zk')) { t.checked ? X.zsel.add(t.dataset.key) : X.zsel.delete(t.dataset.key); }
  else if (t.dataset.set) { if (await act(() => rpc('sc_event_save', { p_event: X.ev, p: { [t.dataset.set]: t.value } }), 'Saved') && t.dataset.set === 'name') await reloadEvents(); }
  else if (t.dataset.opt) await act(() => rpc('sc_event_options', { p_event: X.ev, p: { [t.dataset.opt]: t.value.replace(/,/g, '') } }), 'Saved');
  else if (t.dataset.site && t.dataset.f) await act(() => rpc('sc_site_save', { p_event: X.ev, p: { id: t.dataset.site, [t.dataset.f]: t.value } }), 'Saved');
  else if (t.dataset.bay) { t.checked ? X.sel.add(+t.dataset.bay) : X.sel.delete(+t.dataset.bay); t.blur(); render(); }
  else if (t.dataset.grp) { X.st.bays.filter(b => b.site_id === baySite().id && !b.closed_at && !b.hidden && (b.aisle || 'Other') === t.dataset.grp).forEach(b => t.checked ? X.sel.add(b.id) : X.sel.delete(b.id)); t.blur(); render(); }
});
// Results on the paper grid catch up once typing stops and focus leaves it.
document.addEventListener('focusout', () => setTimeout(() => { if (X.tab === 'paper' && !(document.activeElement && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) && !$('dlg').open) refresh(); }, 600));

start();
