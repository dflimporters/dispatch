// Stock count counter app (docs/stock-count-spec.md). Rules that matter:
// every action goes into IndexedDB before the screen says it is saved, then is sent in order;
// each action has its own uuid so sending twice does nothing; blank is never zero.
'use strict';
const URL_ = 'https://hzagwndglwhcepsirafi.supabase.co';
const KEY = 'sb_publishable_5rAinfDT1K9kwEQnqYwlOA_-C5tk_6h';
const IDLE_MS = 30 * 60 * 1000;

const S = { client: null, token: null, event: null, people: [], state: null, catalog: null, queue: [], photos: [], modes: {},
  screen: null, bayId: null, filter: 'todo', q: '', lq: '', sort: 'recent', sending: false, offline: false, lastTouch: Date.now(), err: '' };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const num = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
// crypto.randomUUID needs https; this also works when testing over a LAN address.
const uuid = () => ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));

// ---------------------------------------------------------------- storage
let db;
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('sc-count', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('kv'); d.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true }); d.createObjectStore('photos', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode), out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : undefined); t.onerror = t.onabort = () => rej(t.error);
  });
}
const kvGet = k => tx('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const allOf = store => tx(store, 'readonly', s => s.getAll());

// ---------------------------------------------------------------- server
async function rpc(fn, args) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) });
  const body = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((body && body.message) || 'Server error ' + r.status); e.code = body && body.code; throw e; }
  return body;
}

async function enqueue(events) {
  const at = new Date().toISOString();
  const rows = events.map(e => ({ ev: { uid: uuid(), at, people: S.people.slice(), ...e } }));
  await tx('queue', 'readwrite', s => { rows.forEach(r => s.add(r)); });
  S.queue = await allOf('queue');
  paintTop(); setTimeout(sync, 50);
}

// Send, then fetch the new picture, and only then drop what was sent, so nothing flickers off the screen.
async function sync() {
  if (S.sending || !S.token) return;
  S.sending = true;
  try {
    let sent = [];
    if (S.queue.length && S.state && S.state.device && S.state.device.approved) {
      const batch = S.queue.slice(0, 50);
      const r = await rpc('sc_sync', { p_token: S.token, p_events: batch.map(x => x.ev) });
      const ok = new Set(r.done);
      sent = batch.filter(x => ok.has(x.ev.uid)).map(x => x.seq);
    }
    const state = await rpc('sc_state', { p_token: S.token, p_people: S.people, p_unsent: S.queue.length - sent.length + S.photos.length });
    if (sent.length) await tx('queue', 'readwrite', s => { sent.forEach(k => s.delete(k)); });
    S.queue = await allOf('queue');
    S.state = state; S.offline = false; S.err = '';
    if (state.device.team) { S.people = state.device.people; await kvSet('people', S.people); }
    (state.requests || []).forEach(q => {
      const k = q.bay + '|' + q.n + '|' + q.kind, name = ((state.bays || []).find(b => b.id === q.bay) || {}).name;
      if (S.seen[k] === 'pending' && q.status !== 'pending') toast(q.status === 'approved' ? `The desk approved bay ${name}. Tap it to start.` : `The desk said no to bay ${name}.`, q.status !== 'approved');
      S.seen[k] = q.status;
    });
    if (state.event) { S.event = state.event; await kvSet('state', state); await kvSet('event', state.event); }
    if (state.device.approved && !state.device.revoked && !S.catalog) await loadCatalog();
    await uploadPhotos();
    if (S.queue.length && sent.length) setTimeout(sync, 200);
  } catch (e) {
    if (e.code === 'SC001') { S.token = null; await kvSet('token', null); S.screen = 'join'; $('sheet').hidden = true; render(); toast('This tablet was signed out of the count. Join again.', true); }
    else { S.offline = true; S.err = e.message; }
  } finally { S.sending = false; }
  paintTop();
  const sig = JSON.stringify([S.state, S.queue.length, S.photos.length, S.offline, S.screen, !!S.catalog, !!S.token]);
  if (sig !== S.sig && render(true) !== false) S.sig = sig;
}

async function loadCatalog() {
  const c = await rpc('sc_catalog', { p_token: S.token });
  await kvSet('catalog', c);
  S.catalog = prepCatalog(c);
}

async function uploadPhotos() {
  for (const p of S.photos.slice()) {
    if (S.queue.some(x => x.ev.unknown_id === p.unknown_id && x.ev.type === 'unknown')) continue; // register the item first
    try {
      const r = await fetch(`${URL_}/functions/v1/sc-upload`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'image/jpeg', 'x-sc-token': S.token, 'x-sc-photo': p.id, 'x-sc-unknown': p.unknown_id }, body: p.blob });
      if (!r.ok) continue;
      await tx('photos', 'readwrite', s => s.delete(p.id));
      S.photos = await allOf('photos');
    } catch (e) { return; }
  }
}

// ---------------------------------------------------------------- search
function norm(s) {
  return String(s || '').toLowerCase().replace(/½/g, '1/2').replace(/¼/g, '1/4').replace(/[”“″]|''|"/g, 'in ')
    .replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1x').replace(/(\d)\s+(oz|ml|cl|l|g|kg|lb|lbs|cm|mm|in|pk|ply)\b/g, '$1$2')
    .replace(/[^a-z0-9/.]+/g, ' ').replace(/\.(?!\d)/g, ' ').trim();
}
function prepCatalog(c) {
  const alias = {};
  (c.aliases || []).forEach(([id, t]) => { alias[id] = (alias[id] || '') + ' ' + t; });
  const items = c.items.map(([id, desc, status]) => { const h = norm(desc + ' ' + (alias[id] || '')); return { id, desc, status, hay: h, words: h.split(/[\s/]+/) }; });
  return { items, byId: new Map(items.map(i => [i.id, i])), stocked: Object.fromEntries(Object.entries(c.stocked || {}).map(([k, v]) => [k, new Set(v)])) };
}
function search(q, bay) {
  const terms = norm(q).split(' ').filter(Boolean);
  if (!terms.length || !S.catalog) return [];
  const hints = new Set(bay.hints || []), counted = new Set((S.state && S.state.counted) || []), stocked = S.catalog.stocked[bay.site] || new Set();
  const out = [];
  for (const it of S.catalog.items) {
    const ok = terms.every(t => it.words.some(w => w.startsWith(t)) || (/\d/.test(t) && (it.hay.includes(t) || it.id.includes(t))));
    if (!ok) continue;
    out.push([(hints.has(it.id) ? 4 : 0) + (counted.has(it.id) ? 2 : 0) + (stocked.has(it.id) ? 1 : 0), it]);
  }
  const all = out.sort((a, b) => b[0] - a[0] || a[1].desc.localeCompare(b[1].desc)).map(x => x[1]);
  // Active first, everything else at the bottom. Each has its own limit so non-active matches are never crowded out.
  return all.filter(isActive).slice(0, 60).concat(all.filter(it => !isActive(it)).slice(0, 30));
}
const isActive = it => it.status === 'Active';
const statusTag = it => `<span class="tag ${isActive(it) ? 'on' : 'no'}">${esc(it.status || 'No status')}</span>`;
const SIZE = /(\([^)]*\d[^)]*\)|\b\d+(?:\.\d+)?\s?(?:oz|ml|kg|g|lbs?|cm|mm|pk|c\/s|cs|ply|in)\b|\b\d+(?:\.\d+)?\s?[x×]\s?\d+(?:\s?[x×]\s?\d+)?\b|\d+\s?(?:"|”))/gi;
const bold = d => esc(d).replace(/&quot;/g, '"').replace(SIZE, '<mark>$1</mark>');
const descOf = x => x.item ? ((S.catalog && S.catalog.byId.get(x.item)) || { desc: x.item }).desc : (x.label || 'Unidentified item');
const nameHtml = x => {
  const it = x.item && S.catalog && S.catalog.byId.get(x.item);
  return `<div class="desc">${x.tag ? `<span class="tag">${esc(x.tag)}</span>` : ''}${bold(descOf(x))}</div><div class="sub">${x.item ? 'ID ' + esc(x.item) : 'Photo sent to the office'} ${it && !isActive(it) ? statusTag(it) : ''}</div>`;
};

// ---------------------------------------------------------------- the bay as this tablet sees it
function view(b) {
  const q = S.queue.map(x => x.ev).filter(e => e.bay_id === b.id);
  const voided = new Set(S.queue.filter(x => x.ev.type === 'void').map(x => x.ev.entry_id));
  const n = b.n;
  const have = new Set(b.entries.map(e => e.id));
  const unknown = {};
  S.queue.forEach(x => { if (x.ev.type === 'unknown') unknown['U:' + x.ev.unknown_id] = x.ev.label; });
  const entries = b.entries.filter(e => !voided.has(e.id)).concat(q.filter(e => e.type === 'entry' && e.n === n && !have.has(e.id) && !voided.has(e.id)).map(e => {
    const l = b.list.find(x => x.key === e.key), prev = b.entries.find(x => x.key === e.key), isU = e.key.startsWith('U:');
    return { id: e.id, key: e.key, item: isU ? null : e.key, tag: (l || prev || {}).tag || (isU ? 'NEW' : null), label: unknown[e.key] || (l || prev || {}).label,
             qty: e.qty, damaged: e.damaged, not_here: e.not_here, note: e.note, mine: true, unsent: true };
  }));
  return { n, entries, submitted: q.some(e => e.type === 'submit' && e.n === n) };
}
function bayState(b) {
  const v = view(b);
  if (v.submitted) return { cls: 'sent', text: 'Sent, waiting for signal', todo: false, v };
  if (b.n == null) return { cls: 'done', text: 'Done', todo: false, v };
  const what = b.recount ? 'Count again' : 'Count ' + b.n;
  if (b.active.length) return { cls: 'busy', text: what + ' · ' + b.active.join(', '), todo: true, v };
  if (v.entries.length) return { cls: 'busy', text: what + ' · started', todo: true, v };
  if (b.recount) return { cls: 'again', text: 'Please count again', todo: true, v };
  return { cls: b.n > 1 ? 'ready' : 'todo', text: what, todo: true, v };
}
const curBay = () => S.state && S.state.bays && S.state.bays.find(b => b.id === S.bayId);
const modeFor = b => S.modes[b.id + '|' + b.n] || 'fresh';
const base = b => ({ bay_id: b.id, n: b.n, mode: modeFor(b) });
const entryEv = (b, key, qty, extra) => ({ type: 'entry', id: uuid(), key, qty, ...base(b), ...(extra || {}) });

// ---------------------------------------------------------------- chrome
function toast(msg, bad) {
  $('toast').innerHTML = `<div class="${bad ? 'bad' : ''}">${esc(msg)}</div>`;
  clearTimeout(toast.t); toast.t = setTimeout(() => { $('toast').innerHTML = ''; }, bad ? 5000 : 2200);
}
function paintTop() {
  const n = S.queue.length + S.photos.length, s = $('sync'), w = $('who');
  s.hidden = w.hidden = !S.token;
  // The desk shows a "Back to counting" button on a device that is signed in to the count.
  try { S.token ? localStorage.setItem('sc-counter', '1') : localStorage.removeItem('sc-counter'); } catch (e) {}
  $('report').hidden = !(S.token && S.state && S.state.device && S.state.device.approved && !S.state.device.revoked);
  s.textContent = n ? `${n} not sent yet` : (S.offline ? 'No signal' : 'All sent');
  s.className = 'pill' + (n || S.offline ? ' warn' : '');
  w.textContent = S.people.join(', ') || "Who's counting?";
  $('title').textContent = (S.event ? (S.event.kind === 'rehearsal' ? 'REHEARSAL · ' : '') + S.event.name : 'Stock Count');
}

function sheet(html) { const el = $('sheet'); el.innerHTML = `<div class="in">${html}</div>`; el.hidden = false; el.scrollTop = 0; return el; }
function closeSheet() { $('sheet').hidden = true; $('sheet').innerHTML = ''; render(); }
const head = t => `<div class="head"><h1>${t}</h1><button class="btn small" data-a="close">Close</button></div>`;
// A yes/no question in the sheet; resolves false when closed.
function ask(title, body, yes, no) {
  return new Promise(res => {
    const el = sheet(`${head(title)}${body}<button class="btn primary wide" data-y>${yes}</button><button class="btn wide" data-n>${no || 'Go back'}</button>`);
    el.querySelector('[data-y]').onclick = () => { closeSheet(); res(true); };
    el.querySelector('[data-n]').onclick = el.querySelector('[data-a=close]').onclick = () => { closeSheet(); res(false); };
  });
}

// ---------------------------------------------------------------- screens
function render(background) {
  if (background && (!$('sheet').hidden || (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)))) return false;
  paintTop();
  const app = $('app');
  if (!S.token) return renderJoin();
  const d = S.state && S.state.device;
  if (!d) { app.innerHTML = '<p class="lead">Connecting…</p>'; return; }
  if (d.revoked) {
    app.innerHTML = '<h1>Signed out by the desk</h1><p class="lead">Ask the desk, then sign in again.</p><button class="btn primary wide" id="again">Sign in again</button>';
    $('again').onclick = signOutTablet; return;
  }
  if (!d.approved) { app.innerHTML = `<h1>Waiting for the desk</h1><p class="lead">Ask the desk to approve this tablet. Show them these names:</p><div class="card"><b>${esc(S.people.join(', '))}</b></div>`; return; }
  if (!S.catalog) { app.innerHTML = '<p class="lead">Downloading the item list…</p>'; return; }
  if (S.screen === 'bay' && curBay()) return renderBay(curBay());
  S.screen = 'bays'; renderBays();
}

function renderJoin() {
  const app = $('app');
  if (S.screen === 'join' && app.querySelector('#jcode')) return;
  S.screen = 'join';
  const url = new URLSearchParams(location.search), code = url.get('code') || '';
  if (url.get('by') === 'names') S.joinMode = 'names'; else if (url.get('code')) S.joinMode = 'pin';   // what the desk's QR code says
  const names = S.joinMode === 'names' ? S.people.slice() : [];
  const byPin = S.joinMode !== 'names';
  app.innerHTML = `<h1>Join the count</h1>
    <label for="jcode">Count code from the desk</label><input id="jcode" value="${esc(code || S.code || '')}" autocomplete="off" autocapitalize="characters">
    ${byPin ? '<label for="jpin">Your team PIN</label><input id="jpin" class="qty" inputmode="numeric" maxlength="4" autocomplete="off">'
      : `<label for="jname">Who is on this tablet? Add each person.</label>
    <div class="row"><input id="jname" class="grow" autocomplete="off" placeholder="First name and initial"><button class="btn" id="jadd">Add</button></div>
    <div class="chips" id="jchips"></div>`}
    <button class="btn primary wide" id="jgo">Start counting</button><div id="jerr"></div>
    <button class="btn wide" id="jswap">${byPin ? 'Desk said use names instead' : 'Use a team PIN instead'}</button>`;
  $('jswap').onclick = () => { S.joinMode = byPin ? 'names' : 'pin'; S.code = $('jcode').value.trim(); S.screen = ''; history.replaceState(null, '', location.pathname); renderJoin(); };
  const paint = () => { if (!byPin) $('jchips').innerHTML = names.map((n, i) => `<span class="chip">${esc(n)}<button data-i="${i}" aria-label="Remove">×</button></span>`).join(''); };
  const add = () => { if (byPin) return; const v = $('jname').value.trim(); if (v && !names.some(n => n.toLowerCase() === v.toLowerCase())) names.push(v); $('jname').value = ''; paint(); $('jname').focus(); };
  if (!byPin) {
    $('jadd').onclick = add;
    $('jname').onkeydown = e => { if (e.key === 'Enter') add(); };
    $('jchips').onclick = e => { const i = e.target.dataset.i; if (i !== undefined) { names.splice(+i, 1); paint(); } };
  } else $('jpin').onkeydown = e => { if (e.key === 'Enter') $('jgo').click(); };
  $('jgo').onclick = async () => {
    add();
    const err = m => { $('jerr').innerHTML = `<div class="banner bad" style="margin-top:10px">${esc(m)}</div>`; };
    const typed = $('jcode').value.trim();
    if (!typed) return err('Type the count code.');
    if (byPin && !/^\d{4}$/.test($('jpin').value.trim())) return err('Type your 4-digit team PIN.');
    if (!byPin && !names.length) return err('Add the names of the people on this tablet.');
    try {
      const r = byPin ? await rpc('sc_join_pin', { p_code: typed, p_client: S.client, p_pin: $('jpin').value.trim() })
        : await rpc('sc_join', { p_code: typed, p_client: S.client, p_people: names });
      if (!r.ok) {
        if (r.mode && r.mode !== (byPin ? 'pin' : 'names')) { S.joinMode = r.mode; S.code = typed; S.screen = ''; await kvSet('joinMode', r.mode); renderJoin(); }
        return $('jerr').innerHTML = `<div class="banner ${r.mode ? 'info' : 'bad'}" style="margin-top:10px">${esc(r.error)}</div>`;
      }
      // Practice figures are thrown away rather than blocking the tablet (the rehearsal may have been deleted).
      if (S.event && S.event.id !== r.event.id && S.event.kind === 'rehearsal') {
        await tx('queue', 'readwrite', s => { s.clear(); }); await tx('photos', 'readwrite', s => { s.clear(); });
        S.queue = []; S.photos = [];
      }
      if (S.queue.length && S.event && S.event.id !== r.event.id) return err('This tablet still has unsent counts from another count. Ask the desk before joining a new one.');
      if (!S.event || S.event.id !== r.event.id) { S.catalog = null; await kvSet('catalog', null); }
      // Whoever signs in now starts clean: no bay or approval is carried over from the last team.
      S.state = null; S.modes = {}; S.seen = {}; await kvSet('state', null); await kvSet('modes', {});
      const people = byPin ? r.people : names;
      S.token = r.token; S.event = r.event; S.people = people; S.screen = 'bays'; S.code = typed;
      await kvSet('token', r.token); await kvSet('event', r.event); await kvSet('people', people); await kvSet('code', typed);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      history.replaceState(null, '', location.pathname);
      paintTop(); render(); sync();
    } catch (e) { err("Can't reach the server. Check the Wi-Fi and try again."); }
  };
  paint();
}

// Signed out or removed: get back to the join screen. Unsent counts stay on the tablet.
async function signOutTablet() {
  S.token = null; S.state = null; S.screen = ''; await kvSet('token', null); await kvSet('state', null); render();
}

function renderBays() {
  const bays = S.state.bays || [];
  const rows = bays.map(b => ({ b, s: bayState(b) }));
  const q = S.q.trim().toLowerCase(), sites = S.state.sites, siteName = id => (sites.find(s => s.id === id) || {}).name || '';
  if (!sites.some(s => s.id === S.wh)) S.wh = null;
  const here = rows.filter(r => !S.wh || r.b.site === S.wh);
  const shown = here.filter(r => (q ? bayMatches(r.b.name, siteName(r.b.site), q) : S.filter === 'all' || r.s.todo));
  const groups = {};
  shown.forEach(r => { const k = (S.state.sites.length > 1 ? (S.state.sites.find(s => s.id === r.b.site) || {}).name + ' · ' : '') + aisleName(r.b.aisle); (groups[k] = groups[k] || []).push(r); });
  const wanted = bays.flatMap(b => b.photo_wanted.map(p => ({ b, p })));
  const left = here.filter(r => r.s.todo).length;
  $('app').innerHTML = `
    ${S.state.event.closed ? '<div class="banner warn">The desk has closed this count.</div>' : ''}
    ${S.state.device.supervisor ? '<a class="btn wide" href="../stockcount.html">Open the desk</a>' : ''}
    ${wanted.map(({ b, p }) => `<div class="banner warn row"><span class="grow">Another photo needed: ${esc(p.tag)} in bay ${esc(b.name)}</span><button class="btn small" data-a="retake" data-u="${esc(p.id)}" data-b="${b.id}">Take photo</button></div>`).join('')}
    ${sites.length > 1 ? `<div class="whs">${[{ id: null, name: 'All' }, ...sites].map(s => `<button class="wh ${S.wh === s.id ? 'on' : ''}" data-a="wh" data-s="${s.id || ''}">${esc(s.name)}</button>`).join('')}</div>` : ''}
    <div class="row"><input id="bq" class="grow" placeholder="${sites.length > 1 ? 'Find a bay or warehouse' : 'Find a bay'}" value="${esc(S.q)}">
      <button class="btn small" data-a="filter">${S.filter === 'todo' ? 'Show all' : 'Only to count'}</button></div>
    ${S.state.device.warehouse ? `<h2>${esc(S.state.device.warehouse)}</h2>` : ''}
    <p class="lead">${left} of ${here.length} bays still to count</p>
    ${Object.entries(groups).map(([k, list]) => `<h2>${esc(k)}</h2><div class="bays">${list.map(({ b, s }) => `<button class="bay ${s.cls}" data-a="bay" data-b="${b.id}"><b>${esc(b.name)}</b><span>${esc(askText(b) || s.text)}</span></button>`).join('')}</div>`).join('') || '<p class="lead">Nothing to show.</p>'}`;
  const inp = $('bq');
  inp.oninput = () => { S.q = inp.value; renderBays(); const n = $('bq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
}

// Every word typed must be in the bay name, or start a word of the warehouse name.
function bayMatches(name, warehouse, q) {
  const n = name.toLowerCase(), w = warehouse.toLowerCase().split(/\s+/);
  return q.split(/\s+/).filter(Boolean).every(t => n.includes(t) || (t.length > 1 && w.some(x => x.startsWith(t))));
}

const aisleName = a => !a || a === 'Other' ? 'Other' : a === 'LO' ? 'Lower racks' : a === 'UP' ? 'Upper racks' : 'Aisle ' + a;
const askFor = (b, kind) => ((S.state && S.state.requests) || []).find(r => r.bay === b.id && r.n === b.n && (!kind || r.kind === kind));
const askText = b => { const r = b.n != null && !S.modes[b.id + '|' + b.n] && askFor(b); return !r ? '' : r.status === 'approved' ? 'Approved. Tap to open' : r.status === 'pending' ? 'Waiting for the desk' : 'Desk said no'; };

// The desk has to say yes. Returns true once it has; otherwise asks and returns false.
async function needDesk(b, kind, title, body) {
  const r = askFor(b, kind);
  if (r && r.status === 'approved') return true;
  if (r && r.status === 'pending') { toast('Still waiting for the desk'); return false; }
  if (!await ask(title, body + (r ? '<div class="banner bad">The desk said no last time.</div>' : ''), 'Ask the desk', 'Pick another bay')) return false;
  try {
    await rpc('sc_request', { p_token: S.token, p_bay: b.id, p_n: b.n, p_kind: kind });
    toast('Sent to the desk. Open the bay once it is approved.'); sync();
  } catch (e) { toast('This needs signal to reach the desk. Try again.', true); }
  return false;
}

async function openBay(id) {
  const b = S.state.bays.find(x => x.id === id), s = bayState(b);
  if (s.v.submitted) return toast(s.text);
  // Their own count, submitted in the last 15 minutes: offer to add to it before anything else.
  const started = S.modes[b.id + '|' + b.n] && view(b).entries.some(e => e.mine), okd = (askFor(b) || {}).status === 'approved';
  if (b.reopen && b.n !== b.reopen && !started && !okd) {
    const pick = await askReopen(b);
    if (!pick) return;
    if (pick === 'reopen') return reopen(b);
  }
  if (b.n == null) return toast(s.text);
  const key = b.id + '|' + b.n;
  if (!S.modes[key]) {
    const mine = b.mine || b.entries.some(e => e.mine), boss = S.state.device.supervisor, rule = S.state.event.overlap_rule;
    if (b.n > 1 && !mine) {
      const me = S.people.map(p => p.toLowerCase()), again = b.before.filter(p => me.includes(p.toLowerCase()));
      if (b.did && !again.length) again.push(...S.people);
      const who = `<p class="lead">${esc(again.join(', '))} counted bay ${esc(b.name)} already.</p>`;
      if (again.length && rule === 'block') return toast(`${again.join(', ')} already counted this bay. Someone else must do this count.`, true);
      if (again.length && rule === 'approve' && !await needDesk(b, 'again', 'Counted by you before', who)) return;
      if (again.length && rule === 'flag' && !await ask('Same person twice?', who + '<p class="lead">A different person should do the next count.</p>', 'Count it anyway')) return;
    }
    if (!mine && b.active.length) {
      const who = `<p class="lead">Counting now: <b>${esc(b.active.join(', '))}</b></p>`;
      if (boss) { if (!await ask('Being counted', who, 'Help them', 'Pick another bay')) return; }
      else if (!await needDesk(b, 'join', 'Being counted', who)) return;
      S.modes[key] = 'help';
    } else if (!mine && b.entries.length) {
      if (!await ask('Already started', `<p class="lead">Someone started bay ${esc(b.name)} and left it. What they counted is kept.</p>`, 'Carry on')) return;
      S.modes[key] = 'help';
    } else S.modes[key] = mine ? 'help' : 'fresh';
    await kvSet('modes', S.modes);
  }
  S.bayId = id; S.bayN = b.n; S.screen = 'bay'; S.lq = '';
  if (!b.mine) { await enqueue([{ type: 'open', ...base(b) }]); b.mine = true; }
  window.scrollTo(0, 0); render();
}

function askReopen(b) {
  return new Promise(res => {
    const el = sheet(`${head('Bay ' + esc(b.name) + ' was submitted')}<p class="lead">You submitted count ${b.reopen} a few minutes ago.</p>
      <button class="btn primary wide" data-r="reopen">Add to count ${b.reopen}</button>${b.n == null ? '' : `<button class="btn wide" data-r="next">Start count ${b.n}</button>`}<button class="btn wide" data-r="">Go back</button>`);
    el.querySelectorAll('[data-r]').forEach(x => x.onclick = () => { closeSheet(); res(x.dataset.r); });
    el.querySelector('[data-a=close]').onclick = () => { closeSheet(); res(''); };
  });
}
async function reopen(b) {
  let n;
  try { n = await rpc('sc_reopen', { p_token: S.token, p_bay: b.id }); }
  catch (e) { return toast(e.code ? e.message : 'This needs signal. Try again.', true); }
  delete S.modes[b.id + '|' + (n + 1)];
  S.modes[b.id + '|' + n] = 'help'; await kvSet('modes', S.modes);
  while (S.sending) await new Promise(r => setTimeout(r, 200));
  await sync();
  const now = S.state.bays.find(x => x.id === b.id);
  if (now && now.n === n) return openBay(b.id);
  toast('Reopened. Tap the bay to carry on.');
}

function piles(list) {
  return `<div class="piles">${list.map(e => `<span class="pile ${e.not_here ? 'nh' : ''}">${e.not_here ? 'Not here' : num(e.qty) + ' cases'}${Number(e.damaged) ? ' (' + num(e.damaged) + ' damaged)' : ''}<button data-a="void" data-e="${e.id}" aria-label="Remove">×</button></span>`).join('')}</div>${list.filter(e => e.note).map(e => `<div class="sub">Note: ${esc(e.note)}</div>`).join('')}`;
}

// A to Z by item name, or newest first. Items still to be answered have no "newest", so they stay on top.
function sortItems(items, keyOf, itemOf, last) {
  const name = x => String(descOf(itemOf(x)) || '');
  const at = x => last.has(keyOf(x)) ? last.get(keyOf(x)) : Infinity;
  return [...items].sort(S.sort === 'az' ? (a, c) => name(a).localeCompare(name(c)) : (a, c) => at(a) === at(c) ? 0 : at(c) - at(a));
}

const siteOf = b => { const s = S.state.sites.find(x => x.id === b.site); return s ? `<small>${esc(s.name)}</small>` : ''; };

function renderBay(b) {
  const v = view(b);
  if (b.n == null || v.submitted || b.n !== S.bayN) {
    // Somebody else finished this count while we were in it: back to the list, never silently into the next one.
    if (b.n !== S.bayN && !v.submitted) toast(`Bay ${b.name} has been submitted`);
    S.screen = 'bays'; return renderBays();
  }
  const byKey = new Map();
  v.entries.forEach(e => { if (!byKey.has(e.key)) byKey.set(e.key, []); byKey.get(e.key).push(e); });
  const listKeys = new Set(b.list.map(x => x.key));
  const extra = [...byKey.keys()].filter(k => !listKeys.has(k));
  // Entries arrive oldest first, so the later the position the more recently it was added.
  const last = new Map(v.entries.map((e, i) => [e.key, i]));
  const list = sortItems(b.list, x => x.key, x => x, last), added = sortItems(extra, k => k, k => byKey.get(k)[0], last);
  const missing = b.list.filter(x => !byKey.has(x.key)).length;
  const title = b.recount ? 'Please count these again' : 'Count ' + b.n;
  const active = b.active.length ? `<div class="banner info">Also counting: ${esc(b.active.join(', '))}</div>` : '';
  $('app').innerHTML = `
    <div class="bayhead"><div class="grow">${siteOf(b)}<h1>Bay ${esc(b.name)}</h1></div><button class="btn small" data-a="back">All bays</button></div>
    <p class="lead">${title}. Count in <b>cases</b>.</p>${active}
    <div class="adds"><button class="btn primary" data-a="add">+ Add item</button><button class="btn warn" data-a="unknown">Can't find this item</button></div>
    ${new Set([...listKeys, ...byKey.keys()]).size > 4 ? `<input id="lq" type="search" autocomplete="off" placeholder="Search the items in this bay" value="${esc(S.lq)}"><p class="lead" id="lqnone" hidden>Not on this bay's list. Use + Add item.</p>` : ''}
    ${b.list.length ? `<h2>${b.recount ? 'Count these' : 'On the list'}${missing ? ` · ${missing} to answer` : ''}</h2>` : ''}
    ${new Set([...listKeys, ...byKey.keys()]).size > 1 ? `<div class="whs">${[['recent', 'Recently added'], ['az', 'A to Z']].map(([k, l]) => `<button class="wh ${S.sort === k ? 'on' : ''}" data-a="sort" data-k="${k}">${l}</button>`).join('')}</div>` : ''}
    ${list.map(x => { const es = byKey.get(x.key); return `<div class="card ${es ? 'answered' : ''}">${nameHtml(x)}${es ? piles(es) : ''}
      <div class="acts"><button class="btn small primary" data-a="qty" data-k="${esc(x.key)}">${es ? 'Add a pile' : 'Enter cases'}</button>
      ${es ? '' : `<button class="btn small" data-a="nothere" data-k="${esc(x.key)}">Not here</button>`}</div></div>`; }).join('')}
    ${extra.length ? `<h2>${b.n > 1 ? 'Added by you' : 'Counted'}</h2>` : ''}
    ${added.map(k => { const es = byKey.get(k); return `<div class="card answered">${nameHtml(es[0])}${piles(es)}<div class="acts"><button class="btn small" data-a="qty" data-k="${esc(k)}">Add a pile</button></div></div>`; }).join('')}
    <div class="bar"><div class="row"><button class="btn" data-a="leave">Leave bay</button>
      <button class="btn primary" data-a="submit">${!v.entries.length && !b.list.length ? 'This bay is empty' : 'Submit bay'}</button></div></div>`;
  const lq = $('lq');
  if (lq) { lq.oninput = () => { S.lq = lq.value; filterList(); }; filterList(); } else S.lq = '';
}

// Narrows the cards in an open bay to the words typed: "12oz cup" finds "12 oz ... Cup".
function filterList() {
  const words = S.lq.toLowerCase().split(/\s+/).filter(Boolean), cards = [...document.querySelectorAll('#app .card')];
  let shown = 0;
  cards.forEach(c => { const t = c.textContent.toLowerCase().replace(/\s+/g, ''); c.hidden = !words.every(w => t.includes(w)); if (!c.hidden) shown++; });
  if ($('lqnone')) $('lqnone').hidden = !words.length || shown > 0;
}

// ---------------------------------------------------------------- item search and quantity
function searchSheet(title, pick) {
  const b = curBay();
  const el = sheet(`${head(title)}<input id="sq" placeholder="Type words from the label, e.g. cup 12oz" autocomplete="off"><div id="sres" style="margin-top:10px"></div>`);
  const res = el.querySelector('#sres'), inp = el.querySelector('#sq');
  const draw = () => {
    const q = inp.value.trim();
    const list = q ? search(q, b) : (b.hints || []).map(id => S.catalog.byId.get(id)).filter(Boolean);
    res.innerHTML = (q ? '' : list.length ? '<h2>Seen here last year</h2>' : '') + (list.map(it => `<button class="res ${isActive(it) ? '' : 'off'}" data-id="${esc(it.id)}"><div class="desc">${bold(it.desc)}</div><div class="sub">ID ${esc(it.id)} ${statusTag(it)}</div></button>`).join('') || (q ? '<p class="lead">No match. Try fewer words, or close this and tap "Can\'t find this item".</p>' : ''));
  };
  inp.oninput = draw;
  res.onclick = e => { const r = e.target.closest('[data-id]'); if (r) pick(r.dataset.id); };
  el.querySelector('[data-a=close]').onclick = closeSheet;
  draw(); inp.focus();
}

// Shared quantity box. onSave gets {qty, damaged, note}.
function qtyForm(intro, onSave) {
  const el = sheet(`${head('How many cases?')}${intro}
    <label for="qv">Cases</label><input id="qv" class="qty" inputmode="numeric" pattern="[0-9]*" autocomplete="off">
    <details style="margin-top:12px"><summary>Damaged cases or a note</summary>
      <label for="qd">How many of those are damaged?</label><input id="qd" inputmode="numeric" pattern="[0-9]*"><label for="qn">Note</label><input id="qn" maxlength="200"></details>
    <button class="btn primary wide" data-save>Save</button>`);
  const go = () => {
    const raw = el.querySelector('#qv').value.trim(), d = el.querySelector('#qd').value.trim();
    if (!/^\d+$/.test(raw)) return toast('Type a whole number of cases', true);
    if (d && (!/^\d+$/.test(d) || +d > +raw)) return toast('Damaged must be a whole number, no more than the cases', true);
    const limit = Number(S.state.event.qty_confirm_over) || 2000;
    if (+raw > limit && el.dataset.sure !== raw) { el.dataset.sure = raw; return toast(`${num(raw)} cases is a lot. Tap Save again if it is right.`, true); }
    onSave({ qty: +raw, damaged: d ? +d : 0, note: el.querySelector('#qn').value.trim() || undefined });
  };
  el.querySelector('[data-save]').onclick = go;
  el.querySelector('#qv').onkeydown = e => { if (e.key === 'Enter') go(); };
  el.querySelector('[data-a=close]').onclick = closeSheet;
  el.querySelector('#qv').focus();
}

function quantity(key, after) {
  const b = curBay(), v = view(b);
  const have = v.entries.filter(e => e.key === key);
  const x = key.startsWith('U:') ? (have[0] || b.list.find(l => l.key === key) || {}) : { item: key };
  const notice = have.length ? `<div class="banner warn">Already in this bay: ${num(have.reduce((s, e) => s + Number(e.qty), 0))} cases. This adds another pile.</div>` : '';
  qtyForm(`<div class="card">${nameHtml(x)}</div>${notice}`, async q => {
    await enqueue([entryEv(b, key, q.qty, { damaged: q.damaged, note: q.note })].concat(after || []));
    S.lq = ''; closeSheet(); toast(`Saved ${num(q.qty)} cases`);
  });
}

// ---------------------------------------------------------------- photos and unknown items
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u); c.toBlob(b => b ? res(b) : rej(new Error('photo')), 'image/jpeg', 0.75);
    };
    img.onerror = () => rej(new Error('photo'));
    img.src = u;
  });
}
function photoSheet(title, body, onSave) {
  const blobs = [];
  const el = sheet(`${head(title)}<label for="pf">Photo of the label (required)</label><input id="pf" type="file" accept="image/*" capture="environment"><div id="pv"></div>${body}<button class="btn primary wide" data-save>Save</button>`);
  el.querySelector('#pf').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const blob = await shrink(f); blobs.push(blob); el.querySelector('#pv').insertAdjacentHTML('beforeend', `<img class="preview" src="${URL.createObjectURL(blob)}">`); }
    catch (x) { toast("Couldn't read that photo", true); }
  };
  el.querySelector('[data-save]').onclick = () => { if (!blobs.length) return toast('Take a photo first', true); onSave(el, blobs); };
  el.querySelector('[data-a=close]').onclick = closeSheet;
}
async function keepPhotos(unknownId, blobs) {
  await tx('photos', 'readwrite', s => { blobs.forEach(blob => s.put({ id: uuid(), unknown_id: unknownId, blob })); });
  S.photos = await allOf('photos');
}
function unknownItem() {
  const b = curBay();
  photoSheet("Can't find this item", `<label for="ul">What does the label say?</label><textarea id="ul" rows="2"></textarea><label for="uq">Cases</label><input id="uq" class="qty" inputmode="numeric">`, async (el, blobs) => {
    const label = el.querySelector('#ul').value.trim(), q = el.querySelector('#uq').value.trim();
    if (!label) return toast('Type what the label says', true);
    if (!/^\d+$/.test(q)) return toast('Type a whole number of cases', true);
    const id = uuid();
    await keepPhotos(id, blobs);
    await enqueue([{ type: 'unknown', unknown_id: id, label, ...base(b) }, entryEv(b, 'U:' + id, +q)]);
    closeSheet(); toast('Saved. The office will identify it.');
  });
}

// ---------------------------------------------------------------- actions
async function action(a, el) {
  const b = curBay();
  if (a === 'filter') { S.filter = S.filter === 'todo' ? 'all' : 'todo'; return render(); }
  if (a === 'bay') return openBay(+el.dataset.b);
  if (a === 'sort') { S.sort = el.dataset.k; await kvSet('sort', S.sort); return render(); }
  if (a === 'wh') { S.wh = +el.dataset.s || null; return render(); }
  if (a === 'retake') {
    const bay = S.state.bays.find(x => x.id === +el.dataset.b), u = el.dataset.u;
    return photoSheet('Another photo', '', async (_, blobs) => {
      await keepPhotos(u, blobs);
      await enqueue([{ type: 'photo_reply', bay_id: bay.id, unknown_id: u }]);
      bay.photo_wanted = bay.photo_wanted.filter(p => p.id !== u); closeSheet(); toast('Photo saved');
    });
  }
  if (!b) return;
  // Backing out with nothing counted is the same as leaving, so the bay does not stay "being counted".
  if (a === 'back' && view(b).entries.length) { S.screen = 'bays'; return render(); }
  if (a === 'add') return searchSheet('Add item', id => quantity(id));
  if (a === 'qty') return quantity(el.dataset.k);
  if (a === 'unknown') return unknownItem();
  if (a === 'void') {
    if (!await ask('Remove this figure?', '<p class="lead">It will be taken out of the count.</p>', 'Remove')) return;
    await enqueue([{ type: 'void', entry_id: el.dataset.e, bay_id: b.id }]); return render();
  }
  if (a === 'nothere') { await enqueue([entryEv(b, el.dataset.k, 0, { not_here: true })]); render(); return toast('Marked not here'); }
  if (a === 'leave' || a === 'back') {
    await enqueue([{ type: 'leave', ...base(b) }]);
    delete S.modes[b.id + '|' + b.n]; await kvSet('modes', S.modes);
    b.mine = false; S.screen = 'bays'; return render();
  }
  if (a === 'submit') {
    const v = view(b), keys = new Set(v.entries.map(e => e.key));
    const missing = b.list.filter(x => !keys.has(x.key));
    if (missing.length) return toast(`Answer every item first (${missing.length} left): enter cases or tap Not here`, true);
    const lines = [...keys].map(k => { const es = v.entries.filter(e => e.key === k); return `<div class="card">${nameHtml(es[0])}<b>${num(es.reduce((s, e) => s + Number(e.qty), 0))} cases</b></div>`; }).join('');
    const ok = await ask(`Submit bay ${esc(b.name)}?`, `<div class="bayhead"><div class="grow">${siteOf(b)}<h1>Bay ${esc(b.name)}</h1></div></div>` + (b.n > 1 ? '<div class="banner warn">Is there anything in this bay that is not on this list? Add it first.</div>' : '') + (lines || '<div class="banner info">You are saying this bay is empty.</div>'),
      lines ? (b.n > 1 ? 'Nothing else. Submit' : 'Submit') : 'Yes, it is empty');
    if (!ok) return;
    await enqueue([{ type: 'submit', ...base(b) }]);
    S.screen = 'bays'; window.scrollTo(0, 0); render(); return toast(`Bay ${b.name} submitted`);
  }
}

function peopleSheet(prompt) {
  if (S.state && S.state.device && S.state.device.team) return teamSheet(prompt);
  const names = S.people.slice(), used = (S.state && S.state.people_used) || [];
  const el = sheet(`${head(prompt ? 'Still counting?' : "Who's counting?")}<p class="lead">Add or remove people on this tablet.</p>
    <div class="row"><input id="pn" class="grow" list="pl" placeholder="Name"><datalist id="pl">${used.map(n => `<option value="${esc(n)}">`).join('')}</datalist><button class="btn" data-add>Add</button></div>
    <div class="chips" id="pc"></div><button class="btn primary wide" data-ok>${prompt ? 'Yes, carry on' : 'Done'}</button>`);
  const paint = () => { el.querySelector('#pc').innerHTML = names.map((n, i) => `<span class="chip">${esc(n)}<button data-i="${i}">×</button></span>`).join(''); };
  const add = () => { const i = el.querySelector('#pn'), v = i.value.trim(); if (v && !names.some(n => n.toLowerCase() === v.toLowerCase())) names.push(v); i.value = ''; paint(); };
  el.querySelector('[data-add]').onclick = add;
  el.querySelector('#pn').onkeydown = e => { if (e.key === 'Enter') add(); };
  el.querySelector('#pc').onclick = e => { const i = e.target.dataset.i; if (i !== undefined) { names.splice(+i, 1); paint(); } };
  el.querySelector('[data-ok]').onclick = async () => {
    add(); if (!names.length) return toast('Add at least one name', true);
    S.people = names; await kvSet('people', names); closeSheet(); sync();
  };
  el.querySelector('[data-a=close]').onclick = closeSheet;
  paint();
}

function teamSheet(prompt) {
  const el = sheet(`${head(prompt ? 'Still counting?' : 'Your team')}<p class="lead"><b>${esc(S.people.join(' and '))}</b></p><p class="lead">The desk changes who is in a team.</p>
    <button class="btn primary wide" data-ok>${prompt ? 'Yes, carry on' : 'Done'}</button><button class="btn wide" data-out>Sign out of this tablet</button>`);
  el.querySelector('[data-ok]').onclick = el.querySelector('[data-a=close]').onclick = closeSheet;
  el.querySelector('[data-out]').onclick = async () => { closeSheet(); await signOutTablet(); };
}

const ISSUES = ['Bay missing or mislabelled', "Can't reach stock", 'Send a supervisor', 'Other'];
function issueSheet() {
  const b = S.screen === 'bay' ? curBay() : null;
  const el = sheet(`${head('Issue Reporting')}<p class="lead">${b ? 'About bay ' + esc(b.name) + '. ' : ''}For an item you cannot find on the list, use "Can't find this item" inside the bay.</p>
    ${ISSUES.map(k => `<button class="btn wide pick" data-kind="${esc(k)}">${esc(k)}</button>`).join('')}
    <label for="in">Details</label><textarea id="in" rows="3" maxlength="300"></textarea><button class="btn primary wide" data-send>Send to the desk</button>`);
  let kind = null;
  el.querySelectorAll('[data-kind]').forEach(x => x.onclick = () => { kind = x.dataset.kind; el.querySelectorAll('[data-kind]').forEach(y => y.classList.toggle('primary', y === x)); });
  el.querySelector('[data-a=close]').onclick = closeSheet;
  el.querySelector('[data-send]').onclick = async () => {
    const note = el.querySelector('#in').value.trim();
    if (!kind) return toast('Pick what it is about', true);
    if (kind === 'Other' && !note) return toast('Type a few words about it', true);
    await enqueue([{ type: 'issue', id: uuid(), kind, note, bay_id: b ? b.id : undefined }]);
    closeSheet(); toast(S.offline ? 'Saved. It sends when there is signal.' : 'Sent to the desk');
  };
}

function unsentSheet() {
  const bays = new Map(((S.state && S.state.bays) || []).map(b => [b.id, b.name]));
  const rows = S.queue.map(x => x.ev).filter(e => e.type === 'entry' || e.type === 'submit').map(e => e.type === 'submit'
    ? `<div class="card">Bay ${esc(bays.get(e.bay_id) || e.bay_id)} · count ${e.n} submitted</div>`
    : `<div class="card">Bay ${esc(bays.get(e.bay_id) || e.bay_id)} · count ${e.n}<div class="desc">${esc(e.key.startsWith('U:') ? 'Unidentified item' : e.key + ' ' + (((S.catalog && S.catalog.byId.get(e.key)) || {}).desc || ''))}</div><b>${num(e.qty)} cases</b></div>`);
  const el = sheet(`${head('Sending')}<p class="lead">${S.queue.length} actions and ${S.photos.length} photos waiting. They are safe on this tablet and send when there is signal.${S.err ? ' Last error: ' + esc(S.err) : ''}</p><button class="btn primary wide" data-now>Send now</button>${rows.join('')}`);
  el.querySelector('[data-now]').onclick = () => { closeSheet(); sync(); };
  el.querySelector('[data-a=close]').onclick = closeSheet;
}

document.addEventListener('click', e => { const t = e.target.closest('#app [data-a]'); if (t) action(t.dataset.a, t); });
$('who').onclick = () => peopleSheet(false);
$('sync').onclick = unsentSheet;
$('report').onclick = issueSheet;
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => {
  const idle = Date.now() - S.lastTouch > IDLE_MS; S.lastTouch = Date.now();
  if (idle && S.token && $('sheet').hidden) setTimeout(() => peopleSheet(true), 300);
}, true));
window.addEventListener('online', sync);
window.addEventListener('beforeunload', e => { if (S.queue.length || S.photos.length) { e.preventDefault(); e.returnValue = ''; } });

(async function start() {
  db = await openDb();
  S.client = await kvGet('client');
  if (!S.client) { S.client = uuid(); await kvSet('client', S.client); }
  S.token = await kvGet('token'); S.event = await kvGet('event'); S.people = (await kvGet('people')) || [];
  S.state = await kvGet('state'); S.sort = (await kvGet('sort')) || 'recent'; S.modes = (await kvGet('modes')) || {};
  S.joinMode = (await kvGet('joinMode')) || 'pin'; S.code = (await kvGet('code')) || ''; S.seen = {};
  const c = await kvGet('catalog'); if (c) S.catalog = prepCatalog(c);
  S.queue = await allOf('queue'); S.photos = await allOf('photos');
  if (new URLSearchParams(location.search).get('code') && !S.queue.length) S.token = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  render(); sync();
  setInterval(() => { if (!document.hidden) sync(); }, 5000);
})();
