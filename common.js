// Shared by batcher.html and clerk.html: Supabase client, Microsoft sign-in,
// role check, header, the TEST/live switch, and the load maths.
//
// Everything a page changes goes through the dispatch_* database functions
// (role and status checks live there) or the dispatch-acu edge function (the
// only thing that talks to Acumatica). See supabase/ in this repo.

const SUPABASE_URL = 'https://hzagwndglwhcepsirafi.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_5rAinfDT1K9kwEQnqYwlOA_-C5tk_6h';
// Named `sb`, never `supabase`: the CDN script defines `supabase` as the library.
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'dfl-dispatch-auth' },
});

const MAX_DROPS = 10;
const JM_OFFSET_H = -5;          // Jamaica, no DST
const AM_CUTOFF_UTC_H = 13;      // 8am Jamaica: on hand before this goes on the AM run
const POOL_DAYS_BACK = 14;       // older open shipments still show, flagged
const STALE_MIN = 15;
// The Test / Live switch is shown. Each device remembers its choice; Test is
// the default until someone picks Live. Live writes still need the server
// switches (DISPATCH_LIVE_WRITEBACK, DISPATCH_LIVE_CHECKER) in dispatch-acu.
const LIVE_ENABLED = true;

const ROLE_NAMES = { batcher: 'Logistics Coordinator', clerk: 'Trucker Liaison', picker: 'Picker', checker: 'Checker',
  supervisor: 'Supervisor', manager: 'Operations Manager', security: 'Security', admin: 'Admin', invoicer: 'Invoicing Clerk', projects: 'Projects', projects_team: 'Project team',
  stockcount: 'Stock Count', stockcount_admin: 'Stock count admin' };

const D = { env: 'test', me: null, truckTypes: [], codes: [], acuStatus: null,
  lines: new Map(),       // shipment_nbr -> its line items (shipment_lines)
  openShips: new Set(),   // shipments expanded to show their items
  openDetails: new Set(), // <details data-keep=key> the user has opened
};

// Pages redraw by replacing HTML, which would close every <details>. Ones
// marked with keep(key) remember being open across redraws.
function keep(key) { return `data-keep="${esc(key)}" ${D.openDetails.has(key) ? 'open' : ''}`; }
document.addEventListener('toggle', e => {
  const k = e.target && e.target.dataset && e.target.dataset.keep;
  if (k) e.target.open ? D.openDetails.add(k) : D.openDetails.delete(k);
}, true);

// ------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
function vol(r) { return Number(r && r.shipped_volume) || 0; }
function qty(r) { return Number(r && r.shipped_qty) || 0; }
function val(r) { return Number(r && r.shipment_value) || 0; }
// J$ with thousands; 1.25M style past a million so it fits a column.
function money(n) {
  n = Number(n) || 0;
  if (Math.abs(n) >= 1e6) return 'J$' + (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + 'M';
  return 'J$' + Math.round(n).toLocaleString('en-US');
}
function isBatch(v) { return !!v && /^BATCH/i.test(v); }
function jmDate(offsetDays) {
  const d = new Date(Date.now() + JM_OFFSET_H * 3600e3);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().split('T')[0];
}
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().split('T')[0];
}
function niceDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' });
}
function stamp(iso) {
  return iso ? new Date(iso).toLocaleString('en-GB', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }) : '';
}
// Batch focus: today's batching is every order placed before 2pm (Jamaica) on the previous working day
// (Monday looks back to Friday). Returns 'now' (batch today), 'later' (next cycle) or null (time unknown).
function batchFocusCut() {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Jamaica' }).format(new Date());
  const d = new Date(ymd + 'T12:00:00Z');
  do { d.setUTCDate(d.getUTCDate() - 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return new Date(d.toISOString().slice(0, 10) + 'T14:00:00-05:00');
}
function batchFocusOf(createdOn) {
  if (!createdOn) return null;
  return new Date(createdOn).getTime() <= batchFocusCut().getTime() ? 'now' : 'later';
}
function enteredAt(iso) {
  return iso ? new Date(iso).toLocaleString('en-GB', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', timeZone:'America/Jamaica' }) : '';
}
function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }
// opts: { action: { label, fn }, ms }. Errors stay up longer; an action (Retry / Undo) longer still.
function toast(msg, bad, opts) {
  opts = opts || {};
  let host = document.getElementById('toasts');
  if (!host) { host = document.createElement('div'); host.id = 'toasts'; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  const t = document.createElement('span'); t.textContent = msg; el.appendChild(t);
  const close = () => el.remove();
  if (opts.action) {
    const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = opts.action.label;
    b.onclick = () => { close(); opts.action.fn(); };
    el.appendChild(b);
  }
  host.appendChild(el);
  while (host.children.length > 3) host.firstChild.remove();
  setTimeout(close, opts.ms || (opts.action ? 8000 : bad ? 6000 : 2500));
}
// Raw errors in words a picker can act on. Messages the database raises on purpose
// (business rules) pass through; transport and auth failures are rewritten.
function errMsg(e) {
  const m = String((e && (e.message || e.error_description || e.error)) || e || 'Something went wrong');
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(m) || (typeof navigator !== 'undefined' && navigator.onLine === false)) return "Can't reach the server. Check the wifi and try again.";
  if (/jwt|refresh token|not authenticated/i.test(m) && /expired|invalid|missing|not found|not authenticated/i.test(m)) return 'Your sign-in expired. Reload the page and sign in again.';
  if (/^dispatch-acu \d+$/.test(m)) return `Acumatica didn't answer (${m.split(' ')[1]}). Try again in a moment.`;
  if (/^5\d\d\b|gateway|timed? ?out/i.test(m)) return 'The server is busy. Try again in a moment.';
  return m;
}

// ------------------------------------------------------------------
// In-app boxes in place of the browser's own pop-ups: big buttons, readable, and they match the app.
//   if (!await askConfirm('Delete it?', { ok: 'Delete', danger: true })) return;
//   const why = await askText('Why?');          // null if cancelled
// opts: ok / cancel = button labels, danger = red button (and Cancel gets the focus).
// ------------------------------------------------------------------
function askBox(msg, opts, input) {
  opts = opts || {};
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'ask';
    const [head, ...rest] = String(msg).split('\n\n');
    d.innerHTML = `<form method="dialog"><div class="ask-h">${esc(head)}</div>
      ${rest.length ? `<div class="ask-b">${esc(rest.join('\n\n'))}</div>` : ''}
      ${input ? `<input class="ask-in" type="text" value="${esc(input.value || '')}" autocomplete="off" enterkeyhint="done" aria-label="${esc(head)}">` : ''}
      <div class="ask-btns">${opts.cancel === false ? '' : `<button type="button" class="btn" value="no">${esc(opts.cancel || 'Cancel')}</button>`}
        <button type="submit" class="btn primary${opts.danger ? ' red' : ''}" value="yes">${esc(opts.ok || 'OK')}</button></div></form>`;
    document.body.appendChild(d);
    const field = d.querySelector('.ask-in');
    let answer = input ? null : false;
    d.querySelector('form').addEventListener('submit', e => { e.preventDefault(); answer = input ? field.value : true; d.close(); });
    const no = d.querySelector('[value=no]');
    if (no) no.onclick = () => d.close();
    d.addEventListener('close', () => { d.remove(); resolve(answer); });
    d.showModal();
    (field || (opts.danger && no) || d.querySelector('[value=yes]')).focus();
    if (field) field.select();
  });
}
const asking = () => !!document.querySelector('dialog.ask[open]');
function askConfirm(msg, opts) { return askBox(msg, opts); }
function askText(msg, value, opts) { return askBox(msg, opts, { value }); }
function tell(msg) { return askBox(msg, { cancel: false }); }

// ------------------------------------------------------------------
// States: skeleton loaders, empty states, errors with retry, "updated" and "saved" chips
// ------------------------------------------------------------------
function skeleton(n) {
  return `<div class="skel-wrap" aria-busy="true" aria-label="Loading">${Array.from({ length: n || 3 }, () =>
    '<div class="skel-card"><div class="skel w40"></div><div class="skel w70"></div><div class="skel w55"></div></div>').join('')}</div>`;
}
// What's empty and what to do next. next = { label, id } renders a button with data-next=id.
function emptyState(msg, hint, next) {
  return `<div class="empty-state"><div class="es-ico">${ICON.inbox}</div><div class="es-msg">${msg}</div>${hint ? `<div class="es-hint">${hint}</div>` : ''}${next ? `<button class="btn primary" data-next="${esc(next.id)}">${esc(next.label)}</button>` : ''}</div>`;
}
// A failed load, in words, with a button that runs the page's refresh() (or reloads).
function errBox(e, what) {
  console.error('[load]', e);
  return `<div class="err-state" role="alert"><div class="es-msg">${esc(what || "Couldn't load this page")}</div><div class="es-hint">${esc(errMsg(e))}</div><button class="btn primary" data-retry-load>Try again</button></div>`;
}
document.addEventListener('click', e => {
  if (!e.target.closest || !e.target.closest('[data-retry-load]')) return;
  const m = document.getElementById('main'); if (m) m.innerHTML = skeleton(3);
  if (typeof refresh === 'function') refresh(); else location.reload();
});

// "Live" / "Updated 40s ago" chip in the header, amber when the data is stale.
// markFresh() is called whenever data is (re)read.
const FRESH = { at: 0 };
function markFresh() { FRESH.at = Date.now(); paintFresh(); }
function paintFresh() {
  const el = document.getElementById('freshchip'); if (!el || !FRESH.at) return;
  const secs = Math.round((Date.now() - FRESH.at) / 1000), stale = secs > 120;
  el.className = 'fresh' + (stale ? ' stale' : '');
  el.title = 'Last refreshed ' + new Date(FRESH.at).toLocaleTimeString('en-GB');
  el.innerHTML = `<i></i>${stale ? 'Updated ' + Math.round(secs / 60) + ' min ago' : secs < 10 ? 'Just updated' : 'Updated ' + secs + 's ago'}`;
}
setInterval(paintFresh, 5000);
// Brief "Saved" tick beside the chip after a write goes through.
function flashSaved() {
  const el = document.getElementById('savedchip'); if (!el) return;
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
}

// Haptic + optional sound on pick / check actions. Haptic on by default (phones only);
// sound is off until someone turns it on; both remembered per device.
// Theme: light by default; the header toggle switches to dark for this device.
function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'dark' ? '#0b1220' : '#0f2044'; }
try { applyTheme(localStorage.getItem('dispatch-theme') === 'dark' ? 'dark' : 'light'); } catch (e) {}
const FB = { sound: false, haptic: true };
try { FB.sound = localStorage.getItem('dispatch-sound') === '1'; FB.haptic = localStorage.getItem('dispatch-haptic') !== '0'; } catch (e) {}
let _ac = null;
function feedback(kind) {   // 'ok' | 'bad'
  try { if (FB.haptic && navigator.vibrate) navigator.vibrate(kind === 'bad' ? [60, 40, 60] : 25); } catch (e) {}
  if (!FB.sound) return;
  try {
    _ac = _ac || new (window.AudioContext || window.webkitAudioContext)();
    const o = _ac.createOscillator(), g = _ac.createGain();
    o.frequency.value = kind === 'bad' ? 220 : 880; g.gain.value = .08;
    o.connect(g); g.connect(_ac.destination); o.start(); o.stop(_ac.currentTime + (kind === 'bad' ? .25 : .09));
  } catch (e) {}
}
function setSound(on) { FB.sound = on; try { localStorage.setItem('dispatch-sound', on ? '1' : '0'); } catch (e) {} }

// Small inline icons (stroke = currentColor).
const ICON = {
  filter: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v5l-4 2v-7z"/></svg>',
  sun:    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon:   '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  inbox:  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13l3-8h12l3 8v6H3zM3 13h5l1 3h6l1-3h5"/></svg>',
  moon2:  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  speaker:'<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7"/></svg>',
  grid:   '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>',
  chev:   '<svg class="ico chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};
function waveTag(w, title) {
  if (w === 'ACU') return '<span class="tag acu" title="Ship Via was set in Acumatica">ACU</span>';
  return `<span class="tag ${w === 'PM' ? 'pm' : 'am'}" title="${esc(title || (w === 'PM' ? 'Evening run' : 'Morning run'))}">${w === 'PM' ? ICON.moon : ICON.sun}${w}</span>`;
}
// Extra tags for loads that didn't come from the clerk, or are left over from an earlier day.
function loadOriginTags(l) {
  return (l.source === 'acumatica' ? '<span class="tag" title="The Ship Via was set directly in Acumatica">From Acumatica</span> ' : '') +
    (l.source === 'invoice' ? '<span class="tag" title="Built from invoices; picked outside the portal">Picked outside portal</span> ' : '') +
    (l.closed_at ? `<span class="tag" title="${esc(l.closed_reason || '')}">Closed</span> ` : '') +
    (l.carried ? `<span class="tag old" title="Not finished on its own day">Carried over from ${esc(niceDate(l.load_date))}</span> ` : '');
}

// All / AM / PM filter, remembered per device and page.
function waveFilterHtml(cur) {
  return `<div class="seg wavef" role="group" aria-label="Filter by run"><span class="seg-ico" title="Filter">${ICON.filter}</span>${
    [['all', 'All', ''], ['AM', 'AM', ICON.sun], ['PM', 'PM', ICON.moon]].map(([k, l, i]) =>
      `<button data-wave="${k}" class="${cur === k ? 'on' : ''}">${i}${l}</button>`).join('')}</div>`;
}
function loadWaveFilter(page) {
  try { const w = localStorage.getItem('dispatch-wave-' + page); return ['all', 'AM', 'PM'].includes(w) ? w : 'all'; }
  catch (e) { return 'all'; }
}
function saveWaveFilter(page, w) { try { localStorage.setItem('dispatch-wave-' + page, w); } catch (e) {} }

// ------------------------------------------------------------------
// Environment: 'test' pairs with shipments_test + the Acumatica TEST
// tenant; 'live' with shipments + production. Remembered per device.
// ------------------------------------------------------------------
function loadEnv() {
  if (!LIVE_ENABLED) { D.env = 'test'; return; }
  try { const e = localStorage.getItem('dispatch-env'); if (e === 'live' || e === 'test') D.env = e; } catch (e) {}
}
function setEnv(e) {
  if (D.me && !D.me.roles.includes('admin')) return;   // non-admins stay on Live
  D.env = e;
  try { localStorage.setItem('dispatch-env', e); } catch (x) {}
}
function shipTable() { return D.env === 'test' ? 'shipments_test' : 'shipments'; }

// ------------------------------------------------------------------
// Sign-in gate + header
// ------------------------------------------------------------------
const LMS_NAME = 'Logistics Management System';
const MS_LOGO = '<svg class="ms-logo" viewBox="0 0 21 21" aria-hidden="true"><path fill="#f25022" d="M1 1h9v9H1z"/><path fill="#7fba00" d="M11 1h9v9h-9z"/><path fill="#00a4ef" d="M1 11h9v9H1z"/><path fill="#ffb900" d="M11 11h9v9h-9z"/></svg>';

// Full-screen card: DFL logo above the system name, then the message.
function gate(html) {
  document.body.classList.add('is-gate');
  document.body.classList.remove('has-side', 'menu-open');
  const old = document.getElementById('chrome'); if (old) old.remove();
  document.getElementById('app').innerHTML = `<div class="gate-wrap"><div class="gate">
    <div class="gbrand"><img src="assets/dfl-logo-color.png" alt="DFL Importers"><span>${LMS_NAME}</span></div>
    ${html}</div></div>`;
}

function initials(name) {
  const p = String(name || '?').split(/[\s@.]+/).filter(Boolean);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[1][0] : '')).toUpperCase();
}

// Every page in the menu, grouped by where it sits in the day: [href, label, role(s), page key].
// The menu shows only what the signed-in person's roles allow.
const MENU = [
  ['Plan', [['batcher.html', 'Coordinator', 'batcher', 'batcher'], ['salesorders.html', 'Sales Orders', 'batcher', 'salesorders'], ['transfers.html', 'Transfers', 'batcher', 'transfers']]],
  // Trucker Liaison (clerk.html) is hidden: the same work is on each load's Trucker tab in Coordinator.
  ['Dispatch', [['tower.html', 'Control Tower', ['supervisor', 'manager'], 'tower'],
    ['loadsheet.html', 'Load Sheets', ['supervisor', 'manager', 'invoicer', 'checker'], 'loadsheet'],
    ['security.html', 'Security Check', ['security', 'supervisor', 'manager'], 'security'],
    ['contacts.html', 'Contacts', ['supervisor', 'manager'], 'contacts'],
    ['returns.html', 'Returns', ['supervisor', 'manager'], 'returns']]],
  ['Warehouse', [['picking.html', 'Picking', 'picker', 'picker'], ['checker.html', 'Checking', 'checker', 'checker'],
    ['stockcount.html', 'Stock Count', ['stockcount', 'stockcount_admin'], 'stockcount']]],
  ['Projects', [['build.html', 'Build Progress', ['projects', 'projects_team', 'admin'], 'build']]],
  ['Finish and Monitor', [['invoicing.html', 'Invoicing', ['supervisor', 'invoicer'], 'supervisor'],
    ['dashboard.html', 'Dashboard', ['manager', 'supervisor'], 'dashboard'],
    ['exceptions.html', 'Exceptions', ['supervisor', 'manager', 'admin', 'batcher'], 'exceptions'],
    ['admin.html', 'Admin', ['admin', 'supervisor'], 'admin']]],
];
// Tools: small jobs that open in a panel over whatever screen you are on, so closing it puts you straight back.
// Add the next one to TOOLS. SKU capture (measure.html) is the first.
const TOOLS = [
  { href: 'measure.html', label: 'SKU Capture', key: 'measure', hint: 'Scan case barcodes and record case sizes',
    roles: ['batcher', 'clerk', 'picker', 'checker', 'supervisor', 'manager', 'security', 'admin', 'invoicer'] },
];
const toolsFor = roles => TOOLS.filter(t => t.roles.some(r => (roles || []).includes(r)));
// Inside a tool panel the page shows without its own top bar and menu.
const EMBED = !!(window.PREVIEW && window.PREVIEW.embed) || /[?&]embed=1\b/.test(location.search);

function openTool(tool) {
  const d = document.createElement('dialog');
  d.className = 'toolpanel';
  d.innerHTML = `<div class="tool-h"><b>${esc(tool.label)}</b><button class="btn" type="button">Close</button></div><iframe title="${esc(tool.label)}" allow="camera"></iframe>`;
  document.body.appendChild(d);
  const f = d.querySelector('iframe');
  // Removing the panel doesn't warn by itself, so check for typed but unsaved measurements first.
  const close = async () => {
    let typed = false;
    try { typed = [...f.contentDocument.querySelectorAll('[data-dim]')].some(i => i.value.trim()); } catch (e) {}
    if (typed && !await askConfirm('Close without saving these measurements?', { ok: 'Close', cancel: 'Keep measuring', danger: true })) return;
    d.close();
  };
  d.querySelector('.tool-h button').onclick = close;
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.addEventListener('close', () => d.remove());
  f.addEventListener('load', () => { try { f.contentWindow.focus(); } catch (e) {} });   // so a Bluetooth scanner types into it
  if (window.PREVIEW && window.PREVIEW.toolHtml) f.srcdoc = window.PREVIEW.toolHtml(tool.href);
  else f.src = tool.href + '?embed=1';
  d.showModal();
}

function menuFor(roles) {
  const tools = toolsFor(roles);
  // A tool's full page is in the menu too, for long sessions.
  const all = tools.length ? MENU.map(([g, items]) => [g, g === 'Warehouse' ? items.concat(tools.map(t => [t.href, t.label, t.roles, t.key])) : items]) : MENU;
  return all.map(([g, items]) => [g, items.filter(([, , r]) => [].concat(r).some(x => (roles || []).includes(x)))]).filter(([, items]) => items.length);
}
const SEARCH_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>';
const TOOL_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6.5a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3l8.5-8.5M14.5 6.5L17 4a4 4 0 0 0-5.5 4.5"/></svg>';
const MENU_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';

// Top bar, menu and page title. Drawn into #chrome, a sibling above .page, so it spans the full width.
// The menu is a side column on wide screens (side !== false) and slides out on tablets and phones.
// `page` marks the current menu entry; `nav` is an optional tab strip within a page, [[href, label, on]].
function drawChrome({ title, nav, name, roles, page, side }) {
  let el = document.getElementById('chrome');
  if (!el) { el = document.createElement('div'); el.id = 'chrome'; el.className = 'hdr'; document.body.insertBefore(el, document.body.firstChild); }
  document.body.classList.remove('is-gate');
  document.body.classList.toggle('embed', EMBED);
  if (EMBED) side = false;
  const tools = EMBED ? [] : toolsFor(roles);
  const groups = menuFor(roles);
  const count = groups.reduce((n, [, items]) => n + items.length, 0);
  const hasSide = side !== false && count > 1;
  document.body.classList.toggle('has-side', hasSide);
  const tabs = nav && nav.length ? `<div class="lms-tabs"><nav class="lms-tabs-in" aria-label="Sections">${
    nav.map(([href, label, on]) => `<a href="${href}" class="${on ? 'on' : ''}"${on ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav></div>` : '';
  const dark = () => document.documentElement.getAttribute('data-theme') === 'dark';
  // Search reads dispatch loads, which the project roles can't see.
  const canSearch = (roles || []).some(r => !['projects', 'projects_team'].includes(r));
  el.innerHTML = `
    <div class="lms-pin"><div class="lms-top"><div class="lms-top-in">
      <button class="hbtn menubtn" id="menubtn" aria-label="Menu" aria-expanded="false" aria-controls="lmsMenu">${MENU_ICON}</button>
      <a class="lms-brand" href="index.html" title="${LMS_NAME}"><img src="assets/dfl-logo-white.png" alt="DFL Importers"><span>${LMS_NAME}</span></a>
      <div class="lms-who">${tools.length ? `<div class="toolwrap"><button class="hbtn toolbtn" id="toolbtn" aria-haspopup="true" aria-expanded="false">${TOOL_ICON}<span>Tools</span></button>
        <div class="toolmenu" id="toolmenu" hidden>${tools.map((t, i) => `<button type="button" data-tool="${i}"><b>${esc(t.label)}</b><span>${esc(t.hint)}</span></button>`).join('')}</div></div>` : ''}${canSearch ? `<button class="hbtn" id="searchbtn" title="Search loads" aria-label="Search loads">${SEARCH_ICON}</button>` : ''}<button class="hbtn thm" id="thmbtn" title="Dark mode" aria-label="Toggle dark mode">${ICON.moon2}</button><button class="hbtn snd${FB.sound ? ' on' : ''}" id="sndbtn" title="Sound on pick and check" aria-label="Sound feedback" aria-pressed="${FB.sound}">${ICON.speaker}</button><div class="av" title="${esc(name)}">${esc(initials(name))}</div><div class="nm"><b>${esc(name)}</b></div><button class="btn small" id="signout">Sign out</button></div>
    </div></div>
    ${tabs}</div>
    <div class="lms-shade" id="lmsShade"></div>
    <aside class="lms-menu" id="lmsMenu" aria-label="Pages">
      <div class="lms-menu-who"><div class="av">${esc(initials(name))}</div><b>${esc(name)}</b></div>
      <nav>
        <a class="mi" href="index.html?all=1"${title ? '' : ' aria-current="page"'}>Home</a>
        ${groups.map(([g, items]) => `<div class="mg">${esc(g)}</div>${items.map(([href, label, , key]) => `<a class="mi" href="${href}"${key === page ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}`).join('')}
      </nav>
      <div class="lms-menu-foot"><button class="btn" data-menu="thm">Light / dark</button><button class="btn" data-menu="snd">Sound on / off</button><button class="btn" data-menu="out">Sign out</button></div>
    </aside>
    ${title ? `<div class="lms-title"><h1>${esc(title)}</h1><div class="chips-r"><span class="saved" id="savedchip" aria-live="polite">✓ Saved</span><span class="fresh" id="freshchip"></span></div></div>` : ''}`;
  if (title) document.title = title + ' — ' + LMS_NAME;
  paintFresh();
  // Pin the top bar; the side menu and pages that stick things below it read --pin-h.
  const pin = el.querySelector('.lms-pin');
  const setPin = () => document.documentElement.style.setProperty('--pin-h', (pin ? pin.offsetHeight : 0) + 'px');
  setPin(); window.addEventListener('resize', setPin);

  const menubtn = document.getElementById('menubtn');
  const openMenu = open => {
    document.body.classList.toggle('menu-open', open);
    menubtn.setAttribute('aria-expanded', open);
    if (open) el.querySelector('.lms-menu a').focus({ preventScroll: true });
  };
  menubtn.onclick = () => openMenu(!document.body.classList.contains('menu-open'));
  document.getElementById('lmsShade').onclick = () => openMenu(false);
  el.onkeydown = e => { if (e.key === 'Escape' && document.body.classList.contains('menu-open')) { openMenu(false); menubtn.focus(); } };
  openMenu(false);

  const snd = document.getElementById('sndbtn');
  const flipTheme = () => { const t = dark() ? 'light' : 'dark'; applyTheme(t); try { localStorage.setItem('dispatch-theme', t); } catch (e) {} };
  const flipSound = () => { setSound(!FB.sound); snd.classList.toggle('on', FB.sound); snd.setAttribute('aria-pressed', FB.sound); toast(FB.sound ? 'Sound on' : 'Sound off'); if (FB.sound) feedback('ok'); };
  document.getElementById('thmbtn').onclick = flipTheme;
  const toolbtn = document.getElementById('toolbtn');
  if (toolbtn) {
    const list = document.getElementById('toolmenu');
    const show = open => { list.hidden = !open; toolbtn.setAttribute('aria-expanded', open); };
    toolbtn.onclick = e => { e.stopPropagation(); show(list.hidden); };
    list.onclick = e => { const b = e.target.closest('[data-tool]'); if (b) { show(false); openTool(tools[Number(b.dataset.tool)]); } };
    document.addEventListener('click', e => { if (!list.contains(e.target)) show(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') show(false); });
  }
  const searchbtn = document.getElementById('searchbtn');
  if (searchbtn) searchbtn.onclick = () => openSearch(roles);
  snd.onclick = flipSound;
  document.getElementById('signout').onclick = signOut;
  el.querySelector('.lms-menu-foot').onclick = e => {
    const b = e.target.closest('[data-menu]');
    if (b) ({ thm: flipTheme, snd: flipSound, out: signOut })[b.dataset.menu]();
  };
  // A tab strip scrolls sideways on a phone; keep the current tab in view.
  const on = el.querySelector('.lms-tabs a.on'), strip = el.querySelector('.lms-tabs-in');
  if (on && strip) strip.scrollLeft = on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2;
}

async function signIn() {
  const redirectTo = location.origin + location.pathname;
  const { error } = await sb.auth.signInWithOAuth({ provider: 'azure', options: { scopes: 'email openid profile', redirectTo } });
  if (error) toast("Couldn't start sign-in: " + errMsg(error), true);
}

async function signOut() {
  await sb.auth.signOut();
  location.reload();
}

// Signs in, checks the role, draws the header, then hands over to the page.
async function startPage({ page, role, title, onReady, onEnvChange }) {
  loadEnv();
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    gate(`<h2>${esc(title)}</h2>
      <p>Sign in with your DFL Microsoft account.</p>
      <button class="btn primary ms" id="signin">${MS_LOGO}Sign in with Microsoft</button>`);
    document.getElementById('signin').onclick = signIn;
    return;
  }
  const { data: me, error } = await sb.rpc('dispatch_me');
  if (error) { gate(`<h2>Something went wrong</h2><p>${esc(errMsg(error))}</p><button class="btn" onclick="signOut()">Sign out</button>`); return; }
  D.me = me;
  if (!me.roles.includes('admin')) D.env = 'live';   // Test is admin-only: everyone else is pinned to Live
  const needs = [].concat(role);   // a page can allow more than one role
  if (!needs.some(r => me.roles.includes(r))) {
    const roleName = needs.map(r => ROLE_NAMES[r] || r).join(' or ');
    gate(`<h2>No ${esc(roleName)} access</h2>
      <p>You're signed in as <b>${esc(session.user.email)}</b>, but this account doesn't have the ${esc(roleName)} role for dispatch. Ask Joel to add it.</p>
      <button class="btn" onclick="signOut()">Sign out</button>`);
    return;
  }

  drawChrome({ title, page, name: me.name || session.user.email, roles: me.roles });
  document.getElementById('app').innerHTML = `
    <div id="envbar"></div>
    <div id="main">${skeleton(3)}</div>`;
  renderEnvBar(onEnvChange);

  try { await Promise.all([withRetry(loadTruckTypes, 'tt'), withRetry(loadCodes, 'codes')]); }
  catch (e) { document.getElementById('main').innerHTML = errBox(e, "Couldn't load setup data"); return; }
  onReady();
}

function renderEnvBar(onEnvChange) {
  const el = document.getElementById('envbar');
  if (!D.me || !D.me.roles.includes('admin')) { el.innerHTML = ''; return; }   // no Test/Live bar for non-admins
  const test = D.env === 'test';
  el.innerHTML = `<div class="envbar ${test ? 'test' : 'live'}">
    ${test
      ? '<span><b>TEST</b> · Shipments from the Acumatica test system. Writing a load changes test only.</span>'
      : '<span><b>LIVE</b> · Production shipments. Anything written goes to live Acumatica (once switched on there).</span>'}
    ${LIVE_ENABLED ? `<div class="seg"><button data-env="test" class="${test ? 'on' : ''}">Test</button><button data-env="live" class="${test ? '' : 'on'}">Live</button></div>` : ''}
  </div>`;
  const seg = el.querySelector('.seg');
  if (seg) seg.onclick = e => {
    const b = e.target.closest('button[data-env]');
    if (!b || b.dataset.env === D.env) return;
    setEnv(b.dataset.env);
    renderEnvBar(onEnvChange);
    onEnvChange();
  };
}

// ------------------------------------------------------------------
// Data
// ------------------------------------------------------------------
// The database is shared and sometimes busy (statement timeouts). Retry transient
// failures with backoff; if it still fails, use the copy this device last loaded OK
// (truck types and ship-via codes change rarely) rather than blocking the page.
async function withRetry(fn, cacheKey) {
  const ck = 'dfl-setup-' + cacheKey;
  let last;
  for (let i = 0; i < 3; i++) {
    try { await fn(); try { localStorage.setItem(ck, JSON.stringify(cacheKey === 'tt' ? D.truckTypes : D.codes)); } catch (_) {} return; }
    catch (e) { last = e; if (i < 2) await new Promise(r => setTimeout(r, 800 * (i + 1) + Math.random() * 400)); }
  }
  try {
    const c = JSON.parse(localStorage.getItem(ck) || 'null');
    if (Array.isArray(c) && c.length) { if (cacheKey === 'tt') D.truckTypes = c; else D.codes = c; console.warn('[load] using cached', cacheKey, last); return; }
  } catch (_) {}
  throw last;
}
async function loadTruckTypes() {
  const { data, error } = await sb.from('truck_types').select('name, capacity_volume').eq('active', true).order('capacity_volume');
  if (error) throw error;
  D.truckTypes = (data || []).map(t => ({ ...t, capacity_volume: Number(t.capacity_volume) }));
}
async function loadCodes() {
  // Most active truckers over the last year first (dispatch_ship_via_ranked).
  const { data, error } = await sb.rpc('dispatch_ship_via_ranked');
  if (error) throw error;
  D.codes = (data || []).filter(c => !isBatch(c.ship_via));
}
function codeInfo(v) { return D.codes.find(c => c.ship_via === v) || null; }

// ship_via_codes is synced from production. TEST is an older copy, so in Test
// mode the clerk only gets long-standing truckers seen on TEST shipments.
const TEST_TRUCKERS = ['CJACKTRK01', 'DWRIGHTTRK02', 'DWRIGHTTRK03', 'LEONANDERSONTRK',
  'LINVALWALFORD5T', 'ROBBIETRK01', 'ROBERTLEETRK01', 'RSIMMS TRK1'];
function shipViaChoices() {
  return D.env === 'test' ? D.codes.filter(c => TEST_TRUCKERS.includes(c.ship_via)) : D.codes;
}
function truck(name) { return D.truckTypes.find(t => t.name === name) || null; }

const SHIP_COLS = 'shipment_nbr,status,shipment_date,customer_id,customer_name,shipping_zone,ship_via,shipped_volume,shipped_qty,shipment_value,created_on,order_nbr,operation,order_type,synced_at';

// Rows by shipment number, in chunks (PostgREST URLs have a length limit).
async function shipmentsByNbr(nbrs) {
  const chunks = [];
  for (let i = 0; i < nbrs.length; i += 150) chunks.push(nbrs.slice(i, i + 150));
  const res = await Promise.all(chunks.map(c => sb.from(shipTable()).select(SHIP_COLS).in('shipment_nbr', c)));
  return res.flatMap(r => { if (r.error) throw r.error; return r.data || []; });
}

// Loads for a date with their shipments, shipment rows and history.
// opts.carry: when `date` is today or earlier, also include unconfirmed loads from the
// previous 7 days (l.carried = true), so a load not finished by midnight doesn't vanish.
async function fetchLoads(date, opts) {
  const carry = opts && opts.carry && date <= jmDate(0);
  const from = new Date(Date.parse(date + 'T00:00:00Z') - 7 * 86400e3).toISOString().split('T')[0];
  const [cur, old] = await Promise.all([
    sb.from('loads').select('*').eq('env', D.env).eq('load_date', date).order('seq').order('wave'),
    carry ? sb.from('loads').select('*').eq('env', D.env).gte('load_date', from).lt('load_date', date)
      .in('status', ['done', 'partial']).or('check_status.is.null,check_status.neq.confirmed')
      .order('load_date').order('seq').order('wave') : Promise.resolve({ data: [] }),
  ]);
  if (cur.error) throw cur.error;
  if (old.error) throw old.error;
  // resends: the coordinator and liaison size a truck from these totals, so resend invoices count. Picking and
  // checking use fetchLoadsView, which leaves them out: a resend is already picked and checked.
  return hydrateLoads((old.data || []).map(l => ({ ...l, carried: true })).concat(cur.data || []), { ...opts, resends: true });
}
async function hydrateLoads(loads, opts) {
  const ids = loads.map(l => l.id);
  let ls = [], evs = [];
  if (ids.length) {
    // History is only drawn on a load's own screen; the picker doesn't need it.
    const [a, b] = await Promise.all([
      sb.from('load_shipments').select('*').in('load_id', ids),
      opts && opts.events === false ? { data: [] } : sb.from('load_events').select('*').in('load_id', ids).order('created_at', { ascending: false }),
    ]);
    if (a.error) throw a.error;
    if (b.error) throw b.error;
    ls = a.data || []; evs = b.data || [];
  }
  let rs = [];
  if (ids.length && opts && opts.resends) {   // a failure here must not stop the loads showing
    const r = await sb.from('invoice_resends').select('load_id,shipment_nbr,customer_id,invoice_amount').in('load_id', ids).in('status', ['loaded', 'delivered']);
    rs = r.error ? [] : (r.data || []);
  }
  const nbrs = [...new Set(ls.concat(rs).map(x => x.shipment_nbr).filter(Boolean))];
  const rows = nbrs.length ? await shipmentsByNbr(nbrs) : [];
  const byNbr = new Map(rows.map(r => [r.shipment_nbr, r]));
  markFresh();
  return (loads || []).map(l => {
    const mine = ls.filter(x => x.load_id === l.id).map(x => ({ ...x, row: byNbr.get(x.shipment_nbr) || null }));
    const own = mine.map(x => x.row).filter(Boolean);
    // As on the load sheet, a resend of a shipment already on this load isn't counted twice.
    const extra = rs.filter(r => r.load_id === l.id && !mine.some(x => x.shipment_nbr === r.shipment_nbr))
      .map(r => byNbr.get(r.shipment_nbr) || { shipment_nbr: r.shipment_nbr, customer_id: r.customer_id, shipment_value: r.invoice_amount });
    // count stays the shipments alone: it is what gets written to Acumatica.
    return { ...l, ships: mine, events: evs.filter(e => e.load_id === l.id), ...loadStats(own.concat(extra)), count: own.length, resendCount: extra.length };
  });
}

// Picker / Checker view: the loads CREATED on `day` (an ISO date), i.e. the ones whose number starts
// L-DDMM- for that day, whatever their shipment date. That is how the guys pick and check: today's
// list is the loads made today (usually for tomorrow's trucks) and numbering restarts at 01 each day.
// No carry-over; pick another creation day with the date box.
const VIEW_BOTH = 'both'; // legacy value, treated as today
async function fetchLoadsView(day, opts) {
  if (!day || day === VIEW_BOTH) day = jmDate(0);
  const prefix = 'L-' + day.slice(8, 10) + day.slice(5, 7) + '-';
  const since = new Date(Date.parse(day + 'T00:00:00Z') - 3 * 86400e3).toISOString(); // DDMM repeats yearly
  const r = await sb.from('loads').select('*').eq('env', D.env).like('load_nbr', prefix + '%').gte('created_at', since)
    .order('seq').order('wave');
  if (r.error) throw r.error;
  const loads = await hydrateLoads(r.data || [], opts);
  markFresh();
  return loads;
}
// Small tag on a card whose shipment date isn't today (loads made today for tomorrow's trucks).
function shipsTag(l) {
  return l.load_date && l.load_date !== jmDate(0) ? `<span class="tag" title="Shipment date">Ships ${esc(niceDate(l.load_date))}</span>` : '';
}

// ------------------------------------------------------------------
// Pickup time (loads.pickup_at, set on the coordinator's Trucker tab). One real timestamp per load, so a Friday
// load collected on Sunday is just a later date. It only sorts and warns, never blocks. Jamaica time throughout.
// ------------------------------------------------------------------
const PICKUP_SOON_MIN = 120;   // warn from this many minutes before the pickup time
const JM_TZ = 'America/Jamaica';
function pickupYmd(iso) { return new Intl.DateTimeFormat('en-CA', { timeZone: JM_TZ }).format(new Date(iso)); }
function pickupClock(iso) { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: JM_TZ }); }
// "Today 3:30 PM" / "Tomorrow 3:30 PM" / "Sun, 7 Dec 10:00 AM". short drops "Today ".
function pickupLabel(iso, short) {
  if (!iso) return '';
  const d = pickupYmd(iso), t = pickupClock(iso);
  if (d === jmDate(0)) return short ? t : 'Today ' + t;
  if (d === jmDate(1)) return 'Tomorrow ' + t;
  return niceDate(d) + ' ' + t;
}
function pickupDur(min) { min = Math.abs(Math.round(min)); return min < 60 ? min + ' min' : Math.floor(min / 60) + ' h' + (min % 60 ? ' ' + (min % 60) + ' min' : ''); }
// k: none (no time yet) | here (truck is in the bay: BAY scan or by hand) | late | soon (within PICKUP_SOON_MIN) | ok (later today) | later (another day). mins: minutes until pickup.
function pickupState(l) {
  if (!l || !l.pickup_at) return { k: 'none', mins: null };
  const mins = (Date.parse(l.pickup_at) - Date.now()) / 60000;
  if (l.bay_arrived_at) return { k: 'here', mins };   // truck is in the bay (QR scan or marked by hand): nothing is late any more
  const k = mins < 0 ? 'late' : mins <= PICKUP_SOON_MIN ? 'soon' : pickupYmd(l.pickup_at) !== jmDate(0) ? 'later' : 'ok';
  return { k, mins };
}
// Badge for a load. finished = the work is done (picked and checked), so no warning colours, just the time.
function pickupTag(l, finished) {
  const s = pickupState(l);
  if (s.k === 'none') return '<span class="pill done" title="Ask the trucker what time they are coming">No pickup time</span>';
  const lab = pickupLabel(l.pickup_at, true);
  if (s.k === 'here') return `<span class="pill ok" title="Truck scanned in at the loading bay">Due ${esc(lab)} · ${l.bay_left_at ? 'left ' + esc(pickupClock(l.bay_left_at)) : 'here ' + esc(pickupClock(l.bay_arrived_at))}</span>`;
  if (finished || s.k === 'ok') return `<span class="pill ${finished ? 'done' : 'ok'}">Due ${esc(lab)}</span>`;
  if (s.k === 'later') return `<span class="pill info">${esc(pickupLabel(l.pickup_at))}</span>`;
  if (s.k === 'late') return `<span class="pill bad">Due ${esc(lab)} · ${pickupDur(s.mins)} overdue</span>`;
  return `<span class="pill warn">Due ${esc(lab)} · in ${pickupDur(s.mins)}</span>`;
}
// Sort: today's and overdue pickups by time, then pickups on later days, then loads with no time. Ties keep load order.
// Arrival badge for a load with no pickup time: "Truck here 10:42" / "Left 11:20". Empty until the truck has scanned in.
function bayTag(l) {
  if (!l || !l.bay_arrived_at) return '';
  return l.bay_left_at ? `<span class="pill done" title="Arrived ${esc(pickupClock(l.bay_arrived_at))}">Left ${esc(pickupClock(l.bay_left_at))}</span>`
    : `<span class="pill ok" title="Scanned in at the loading bay">Truck here ${esc(pickupClock(l.bay_arrived_at))}</span>`;
}
function pickupRank(l) { const s = pickupState(l); return s.k === 'none' ? 2 : s.k === 'later' ? 1 : 0; }
function pickupCmp(a, b) {
  return pickupRank(a) - pickupRank(b)
    || (a.pickup_at && b.pickup_at ? Date.parse(a.pickup_at) - Date.parse(b.pickup_at) : 0)
    || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) || (a.id - b.id);
}
// Rail section heading when the sorted list moves from today's pickups into later days / no time. Pass the previous load (or null).
function pickupHeading(prev, l) {
  const r = pickupRank(l);
  if (r === 0 || (prev && pickupRank(prev) === r)) return '';
  return `<div class="rh">${r === 1 ? 'Later pickups' : 'No pickup time yet'}</div>`;
}
// Checker / picker nudge: the pickup is close or past and work is left. left = number of items still to do.
function pickupNudge(l, left, what) {
  const s = pickupState(l);
  if (!left || (s.k !== 'late' && s.k !== 'soon' && s.k !== 'here')) return '';
  const lab = pickupLabel(l.pickup_at, true);
  if (s.k === 'here') return l.bay_left_at ? '' : `<div class="warnbox bad">Truck arrived at ${esc(pickupClock(l.bay_arrived_at))} and is waiting. ${plural(left, 'item')} still to ${what}.</div>`;
  return s.k === 'late'
    ? `<div class="warnbox bad">Pickup was due ${esc(lab)}, ${pickupDur(s.mins)} ago. ${plural(left, 'item')} still to ${what}.</div>`
    : `<div class="warnbox">Pickup due ${esc(lab)} (in ${pickupDur(s.mins)}). ${plural(left, 'item')} still to ${what}.</div>`;
}

// ------------------------------------------------------------------
// Pickup / donation / promotion customers (dispatch_customer_kinds: PROMOTION class plus a
// hand-kept list). Shipments on a PICKUP* ship via count as pickup whatever the customer.
// If the lookup fails the pages still work; only the ship-via rule applies.
// ------------------------------------------------------------------
const KINDS = { pickup: 'Pickup', donation: 'Donation', promotion: 'Promotion', office: 'DFL Office' };
const _kinds = { map: new Map(), at: 0 };
async function loadKinds() {
  if (Date.now() - _kinds.at < 5 * 60e3) return;
  try {
    const { data, error } = await sb.rpc('dispatch_customer_kinds');
    if (error) throw error;
    _kinds.map = new Map((data || []).map(r => [r.customer_id, r.kind]));
    _kinds.at = Date.now();
  } catch (e) { console.warn('[kinds]', e); _kinds.at = Date.now() - 4 * 60e3; }
}
// Delivery address per customer (dispatch_customer_addresses), for the coordinator and Sales Orders screens.
const _addrs = { map: new Map(), at: 0 };
async function loadAddrs() {
  if (Date.now() - _addrs.at < 10 * 60e3) return;
  try {
    // The API returns at most 1000 rows per call and there are ~10k customers, so page through them.
    const data = [];
    for (let from = 0; ; from += 1000) {
      const { data: page, error } = await sb.rpc('dispatch_customer_addresses').order('customer_id').range(from, from + 999);
      if (error) throw error;
      data.push(...(page || []));
      if (!page || page.length < 1000) break;
    }
    _addrs.map = new Map(data.map(r => [r.customer_id, [r.address, r.city].filter(Boolean).join(', ')]));
    _addrs.at = Date.now();
  } catch (e) { console.warn('[addrs]', e); _addrs.at = Date.now() - 9 * 60e3; }
}
function addrOf(customerId) { return _addrs.map.get(customerId) || ''; }
function addrHtml(customerId) { const a = addrOf(customerId); return a ? `<div class="muted addr" title="${esc(a)}">${esc(a)}</div>` : ''; }
// Kind of a customer id / shipment row ({customer_id, ship_via}), or null for a normal delivery.
function kindOf(r) {
  if (!r) return null;
  return _kinds.map.get(r.customer_id) || (/^PICKUP/i.test(r.ship_via || '') ? 'pickup' : null);
}
function kindTag(k) {
  return k ? `<span class="tag kind kind-${k}" title="${KINDS[k]} customer: handle ahead of normal deliveries">${KINDS[k]}</span> ` : '';
}
// Distinct kinds among a load's shipments, in a stable order.
function loadKinds_(l) {
  const s = new Set((l.ships || []).map(x => kindOf(x.row)).filter(Boolean));
  if (/^PICKUP/i.test(l.ship_via || '')) s.add('pickup');
  return Object.keys(KINDS).filter(k => s.has(k));
}
function loadKindTags(l) { return loadKinds_(l).map(kindTag).join(''); }
const isSpecialLoad = l => loadKinds_(l).length > 0;
// Delivery | Pickup/Donation/Promotion tab switch. counts = {delivery, special}.
function kindTabsHtml(cur, counts) {
  return `<div class="seg kindtabs" role="tablist" aria-label="Order type">
    <button role="tab" data-ktab="delivery" class="${cur === 'delivery' ? 'on' : ''}">Delivery · ${counts.delivery}</button>
    <button role="tab" data-ktab="special" class="${cur === 'special' ? 'on' : ''}" aria-label="Pickup, donation and promotion: ${counts.special}"><span class="lg">Pickup / Donation / Promotion</span><span class="sm">Pickup &amp; other</span> · ${counts.special}</button></div>`;
}
// Sales Orders tab switch: Delivery plus one tab per kind. counts = {delivery, pickup, donation, promotion, office}.
const SO_TABS = ['all', ...Object.keys(KINDS)];
function kindTabs5Html(cur, counts) {
  return `<div class="seg kindtabs" role="tablist" aria-label="Order type">${SO_TABS.map(k =>
    `<button role="tab" data-ktab="${k}" class="${cur === k ? 'on' : ''}">${k === 'all' ? 'All' : KINDS[k]} · ${counts[k] || 0}</button>`).join('')}</div>`;
}
function loadSoTab() { try { const t = localStorage.getItem('dispatch-sotab'); return SO_TABS.includes(t) ? t : 'all'; } catch (e) { return 'all'; } }
function saveSoTab(t) { try { localStorage.setItem('dispatch-sotab', t); } catch (e) {} }
function loadKindTab() { try { return localStorage.getItem('dispatch-kindtab') === 'special' ? 'special' : 'delivery'; } catch (e) { return 'delivery'; } }
function saveKindTab(t) { try { localStorage.setItem('dispatch-kindtab', t); } catch (e) {} }

// Search box on the picker / checker lists: every word has to appear in the load's number,
// ship via, trucker, truck, zones, or any of its shipments' customer, zone or number.
// Load numbers are found with or without dashes and spaces: "L-1030-PM-05", "l 1030 pm 05", "1030pm05".
function compactNbr(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function nbrMatches(nbr, q) { const c = compactNbr(q); return c.length >= 3 && compactNbr(nbr).includes(c); }
function loadMatches(l, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  if (nbrMatches(l.load_nbr, q)) return true;
  if (!l._hay) {
    l._hay = [l.load_nbr, l.ship_via, l.contractor, l.truck_type, (l.zones || []).join(' '),
      ...l.ships.map(s => [s.shipment_nbr, s.row && s.row.customer_name, s.row && s.row.customer_id, s.row && s.row.shipping_zone].join(' '))
    ].join(' ').toLowerCase();
  }
  return words.every(w => l._hay.includes(w));
}
function searchBox(q) {
  return `<input type="search" id="q" class="searchbox" value="${esc(q)}" placeholder="Search load number, ship via, zone or customer" aria-label="Search loads" autocomplete="off">`;
}
// Item search inside one load (checker / picker): matches item code or description, every word must appear.
function itemSearchBox(q) {
  return `<input type="search" id="iq" class="searchbox" value="${esc(q)}" placeholder="Find an item" aria-label="Find an item on this load" autocomplete="off" style="flex:1 1 140px;min-width:120px">`;
}
function itemMatches(x, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = (String(x.inventory_id || '') + ' ' + String(x.description || '')).toLowerCase();
  return words.every(w => hay.includes(w));
}
// A full load number typed in the search ("L-1118-...") belongs to a particular day: returns that day (YYYY-MM-DD), else null.
// The year isn't in the number, so it is the latest year that doesn't put the date in the future.
function loadNbrDay(q) {
  const m = /^\s*l[-\s]?(\d{2})(\d{2})[-\s]/i.exec(String(q || ''));
  if (!m) return null;
  const dd = Number(m[1]), mm = Number(m[2]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const today = jmDate(0);
  let y = Number(today.slice(0, 4));
  const iso = yy => yy + '-' + m[2] + '-' + m[1];
  if (iso(y) > today) y--;
  const d = iso(y);
  return new Date(d + 'T00:00:00Z').getUTCDate() === dd ? d : null;
}
// Who is getting an item on a load: small name chips under the item. list = [{name, qty}].
function custChips(list) {
  if (!list || !list.length) return '';
  const many = list.length > 1;
  return `<div class="custs" aria-label="Customers getting this item">${list.map(c => `<span class="cust">${esc(c.name)}${many ? ` <b>${fmt(c.qty)}</b>` : ''}</span>`).join('')}</div>`;
}
function custIndex(rows) {
  return new Map((rows || []).map(r => [r.load_id + '|' + r.inventory_id, r.list]));
}
// A shipment that was deleted in Acumatica after it went on a load (migration 20261123140000_shipment_gone_guard.sql).
// list = [{load_id, shipment_nbr, order_nbr, customer_name, touched, lines: [{inventory_id, description, uom, qty}]}].
// opts.ack adds the supervisor's "Goods dealt with" button (handled by goneAckClick).
function goneBanner(list, opts) {
  if (!list || !list.length) return '';
  return list.map(g => `<div class="warnbox bad" role="alert" style="font-size:14px;padding:10px 12px">
    <b>Shipment ${esc(g.shipment_nbr)} was deleted in Acumatica</b>${g.order_nbr ? ` · SO ${esc(g.order_nbr)}` : ''}${g.customer_name ? ` · ${esc(g.customer_name)}` : ''}
    <div style="margin:4px 0">${g.touched ? '<b>Some of it may already be picked or on the truck. Take these back off and return them to stock:</b>' : 'Nothing had been picked for it. Don\'t pick these:'}</div>
    <ul style="margin:0 0 6px 18px;padding:0">${(g.lines || []).map(x => `<li><b>${fmt(x.qty)}</b> × ${esc(x.description || x.inventory_id)} <span class="muted">${esc(x.inventory_id)}${x.uom ? ' · ' + esc(x.uom) : ''}</span></li>`).join('')}</ul>
    ${opts && opts.ack ? `<button class="btn small" data-gone-ack="${esc(g.load_id)}|${esc(g.shipment_nbr)}">Goods dealt with…</button> <span class="muted">Confirm stays blocked until you clear this.</span>`
                       : '<span class="muted">Tell a supervisor. Confirm in Acumatica is blocked until they clear it.</span>'}
  </div>`).join('');
}
// Click handler for the button above. Returns true if it handled the click. then() runs after a successful clear.
async function goneAckClick(target, then) {
  const b = target.closest && target.closest('[data-gone-ack]');
  if (!b) return false;
  const [loadId, nbr] = b.dataset.goneAck.split('|');
  const why = await askText(`Shipment ${nbr} was deleted in Acumatica.\n\nWhat happened to the goods (returned to stock, taken off the truck, re-shipped...)? This takes the shipment off the load.`);
  if (why == null) return true;
  if (why.trim().length < 3) { toast('Say what happened to the goods', true); return true; }
  try {
    const { error } = await sb.rpc('dispatch_gone_ack', { p_load_id: Number(loadId), p_shipment_nbr: nbr, p_note: why.trim() });
    if (error) throw error;
    toast(`Shipment ${nbr} taken off the load`);
    if (then) await then();
  } catch (e) { toast(errMsg(e), true); }
  return true;
}
// Re-draws after a keystroke without losing the caret in the search box.
function keepSearchFocus(draw) {
  const had = document.activeElement && document.activeElement.id === 'q';
  draw();
  if (!had) return;
  const el = document.getElementById('q');
  if (el) { el.focus(); const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) {} }
}

// Draws `html` into `root` by updating the DOM that's already there instead of replacing it.
// A full innerHTML swap throws away the focused box (the tablet keyboard closes), the scroll
// position and any tap in flight; this changes only what differs and never touches the value of
// the box being typed in. Rows / cards with a data-item / data-open key are matched by key.
function morphHTML(root, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphKids(root, tpl.content);
}
function morphKey(n) {
  return n.nodeType === 1 ? (n.dataset.item != null ? 'i:' + n.dataset.item : n.dataset.open != null ? 'o:' + n.dataset.open : null) : null;
}
function morphKids(from, to) {
  const want = [...to.childNodes];
  const keyed = new Map();
  [...from.childNodes].forEach(n => { const k = morphKey(n); if (k && !keyed.has(k)) keyed.set(k, n); });
  want.forEach((nw, i) => {
    const k = morphKey(nw);
    let m = k ? keyed.get(k) : null;
    const at = from.childNodes[i] || null;
    if (!m && at && !morphKey(at) && at.nodeType === nw.nodeType && (at.nodeType !== 1 || at.tagName === nw.tagName)) m = at;
    if (!m) { from.insertBefore(nw, at); return; }
    if (m !== at) from.insertBefore(m, at);
    morphNode(m, nw);
  });
  while (from.childNodes.length > want.length) from.removeChild(from.lastChild);
}
function morphNode(a, b) {
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  [...a.attributes].forEach(at => { if (!b.hasAttribute(at.name) && !(a.tagName === 'INPUT' && at.name === 'value')) a.removeAttribute(at.name); });
  [...b.attributes].forEach(at => { if (a.getAttribute(at.name) !== at.value && !(a.tagName === 'INPUT' && at.name === 'value')) a.setAttribute(at.name, at.value); });
  if (a.tagName === 'INPUT') {
    if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
    else if (a !== document.activeElement && a.value !== (b.getAttribute('value') || '')) a.value = b.getAttribute('value') || '';
    return;
  }
  morphKids(a, b);
}

// Keeps a page current: re-reads when another screen saves (realtime on the pick / check
// tables), when the tab comes back to the front, and on a slow timer as the safety net.
// skip() says the user is typing; the refresh is held until they leave the box.
function keepFresh(refresh, skip, tables) {
  let timer = null, held = false, last = 0;
  const run = async () => {
    timer = null;
    if (document.hidden) return;
    if (skip() || asking()) { held = true; return; }
    held = false; last = Date.now();
    await refresh(); markFresh();
  };
  const soon = ms => { if (!timer) timer = setTimeout(run, ms); };
  try {
    let ch = sb.channel('fresh-' + location.pathname);
    (tables || []).forEach(t => { ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => soon(300)); });
    ch.subscribe();
  } catch (e) { console.warn('[realtime]', e); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(50); });
  document.addEventListener('focusout', () => { if (held) soon(400); });
  setInterval(() => { if (Date.now() - last > 9000) soon(0); }, 10000);
}

async function lastSync() {
  const { data } = await sb.from(shipTable()).select('synced_at').order('synced_at', { ascending: false }).limit(1);
  return data && data[0] ? new Date(data[0].synced_at) : null;
}
function syncText(when) {
  if (!when) return '<span class="sync">Not synced yet</span>';
  const mins = Math.round((Date.now() - when.getTime()) / 60000);
  const stale = D.env === 'live' && mins > STALE_MIN;
  return `<span class="sync ${stale ? 'stale' : ''}">${D.env === 'test' ? 'TEST data pulled' : 'Synced from Acumatica'} ${mins < 1 ? 'just now' : mins < 120 ? mins + ' min ago' : stamp(when.toISOString())}</span>`;
}

// Call the dispatch-acu edge function as the signed-in user.
async function callAcu(action, body) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Signed out; reload and sign in again');
  const res = await fetch(`${SUPABASE_URL}/functions/v1/dispatch-acu`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action, ...(body || {}) }),
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  if (!res.ok && !(json && 'ok' in json)) throw new Error(`dispatch-acu ${res.status}`);
  return json;
}

// Pull production's shipments and their line items now, rather than waiting for
// the 5-minute cron: sync-shipments (headers, ~10s), then dispatch-acu
// sync_live_lines (items for Open / On Hold shipments). Both are the same jobs
// cron runs. Returns { shipments, lines } counts; throws if the shipment pull fails.
async function syncLiveNow() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Signed out; reload and sign in again');
  const res = await fetch(`${SUPABASE_URL}/functions/v1/sync-shipments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}` },
    body: '{}',
  });
  let j = null;
  try { j = await res.json(); } catch (e) {}
  if (!res.ok || !(j && j.success)) throw new Error((j && j.error) || `Shipment pull failed (${res.status})`);
  let lines = null;
  try { const r = await callAcu('sync_live_lines'); lines = r.ok ? r.lines : null; if (!r.ok) toast("Shipments refreshed, but items didn't: " + (r.error || ''), true); }
  catch (e) { toast("Shipments refreshed, but items didn't: " + errMsg(e), true); }
  return { shipments: j.upserted, lines };
}

// ------------------------------------------------------------------
// Shipment line items (expandable shipment rows)
// ------------------------------------------------------------------
// Loads the items for these shipments into D.lines (in chunks; a day is a few
// hundred shipments, ~10 lines each). Shipments with no lines get [].
async function loadLines(nbrs) {
  const want = [...new Set(nbrs)];
  const got = new Map(want.map(n => [n, []]));
  const chunks = [];
  for (let i = 0; i < want.length; i += 100) chunks.push(want.slice(i, i + 100));
  const res = await Promise.all(chunks.map(c => sb.from('shipment_lines')
    .select('shipment_nbr,line_nbr,inventory_id,description,uom,ordered_qty,shipped_qty,line_value,location_id')
    .eq('env', D.env).in('shipment_nbr', c).order('line_nbr').range(0, 4999)));
  res.forEach(r => { if (r.error) throw r.error; (r.data || []).forEach(l => got.get(l.shipment_nbr).push(l)); });
  got.forEach((v, k) => D.lines.set(k, v));
}
// Lines that went out short of what was ordered (stock not available).
function shortLines(nbr) {
  return (D.lines.get(nbr) || []).filter(l => l.ordered_qty != null && Number(l.shipped_qty) < Number(l.ordered_qty));
}
// The chevron that opens a shipment, plus a "short" tag when lines went out short.
function shipToggle(nbr) {
  const open = D.openShips.has(nbr);
  const short = shortLines(nbr).length;
  return `<button class="stog ${open ? 'open' : ''}" data-ship-toggle="${esc(nbr)}" title="${open ? 'Hide' : 'Show'} items" aria-expanded="${open}">${ICON.chev}</button>` +
    `${esc(nbr)}${short ? ` <span class="tag old" title="${plural(short, 'line')} shipped short of the order">${short} short</span>` : ''}`;
}
// The expanded row under a shipment: its items.
function linesRow(nbr, colspan) {
  if (!D.openShips.has(nbr)) return '';
  const lines = D.lines.get(nbr);
  const body = !lines ? '<div class="muted">Loading items…</div>'
    : !lines.length ? `<div class="muted">${D.env === 'live' ? "Item detail isn't synced for live shipments yet." : 'No items found for this shipment. Pull fresh TEST data.'}</div>`
    : `<table class="items"><thead><tr><th>Item</th><th>Description</th><th>UOM</th><th class="r">Ordered</th><th class="r">Shipped</th><th class="r">Value</th><th class="hide-m">Location</th></tr></thead>
      <tbody>${lines.map(l => {
        const short = l.ordered_qty != null && Number(l.shipped_qty) < Number(l.ordered_qty);
        return `<tr class="${short ? 'short' : ''}"><td class="num">${esc(l.inventory_id || '')}</td><td>${esc(l.description || '')}</td><td>${esc(l.uom || '')}</td>
          <td class="r num">${fmt(l.ordered_qty)}</td><td class="r num">${fmt(l.shipped_qty)}${short ? ` <span class="tag old">−${fmt(Number(l.ordered_qty) - Number(l.shipped_qty))}</span>` : ''}</td>
          <td class="r num">${l.line_value == null ? '<span class="muted">—</span>' : money(l.line_value)}</td><td class="hide-m">${esc(l.location_id || '')}</td></tr>`;
      }).join('')}</tbody></table>`;
  return `<tr class="lines-row"><td colspan="${colspan}">${body}</td></tr>`;
}
// Opening a shipment: toggle it, fetch its items if we don't have them, redraw.
function onShipToggle(rerender) {
  document.getElementById('app').addEventListener('click', async e => {
    const b = e.target.closest('[data-ship-toggle]');
    if (!b) return;
    e.stopPropagation();
    const nbr = b.dataset.shipToggle;
    D.openShips.has(nbr) ? D.openShips.delete(nbr) : D.openShips.add(nbr);
    rerender();
    if (D.openShips.has(nbr) && !D.lines.has(nbr)) {
      try { await loadLines([nbr]); } catch (err) { D.lines.set(nbr, []); toast(errMsg(err), true); }
      rerender();
    }
  }, true);
}

// ------------------------------------------------------------------
// Load maths
// ------------------------------------------------------------------
function loadStats(rows) {
  const customers = new Set(rows.map(r => r.customer_id || r.shipment_nbr));
  const zones = [...new Set(rows.map(r => r.shipping_zone || 'No zone'))].sort();
  return {
    vol: rows.reduce((s, r) => s + vol(r), 0), qty: rows.reduce((s, r) => s + qty(r), 0),
    value: rows.reduce((s, r) => s + val(r), 0), drops: customers.size, zones, count: rows.length,
  };
}

// AM if it was on hand before the 8am run on the load date (or is from an
// earlier date), otherwise PM. Only a suggestion; the batcher sets the wave.
function suggestWave(r, loadDate) {
  if (r.shipment_date && r.shipment_date < loadDate) return 'AM';
  if (!r.created_on) return 'AM';
  const [y, m, d] = loadDate.split('-').map(Number);
  return new Date(r.created_on) < new Date(Date.UTC(y, m - 1, d, AM_CUTOFF_UTC_H)) ? 'AM' : 'PM';
}

// Fewest trucks carrying `volume` and `drops` stops (max MAX_DROPS each);
// among equal counts, the smallest total capacity. Same rule as the Overview.
// Returns [{ type, count }] largest first, or null.
function bestFit(volume, drops) {
  const types = D.truckTypes;
  if (!types.length) return null;
  const maxCap = types[types.length - 1].capacity_volume;
  const minK = Math.max(1, Math.ceil(drops / MAX_DROPS), Math.ceil(volume / maxCap));
  for (let k = minK; k <= minK + 20; k++) {
    let best = null;
    const counts = new Array(types.length).fill(0);
    (function walk(i, left, cap) {
      if (i === types.length - 1) {
        const total = cap + left * types[i].capacity_volume;
        if (total >= volume && (!best || total < best.total)) { counts[i] = left; best = { total, counts: counts.slice() }; }
        counts[i] = 0;
        return;
      }
      for (let c = 0; c <= left; c++) { counts[i] = c; walk(i + 1, left - c, cap + c * types[i].capacity_volume); }
      counts[i] = 0;
    })(0, k, 0);
    if (best) return best.counts.map((count, i) => ({ type: types[i], count })).filter(x => x.count > 0).reverse();
  }
  return null;
}
function fitLabel(fit) {
  return fit ? fit.map(x => (x.count > 1 ? x.count + ' × ' : '') + x.type.name).join(' + ') : '—';
}
// Smallest truck that holds `volume`, else the biggest.
function smallestTruckFor(volume) {
  return D.truckTypes.find(t => t.capacity_volume >= volume) || D.truckTypes[D.truckTypes.length - 1] || null;
}

// Suggested loads for a set of free shipments: per wave, per zone, the
// best-fit truck mix, then stops (one per customer, largest first) placed
// into the truck with the most room left that still has a drop free.
// Each truck is then shrunk to the smallest type that holds what it got.
function suggestLoads(rows, loadDate) {
  const out = [];
  const byKey = new Map();
  for (const r of rows) {
    const k = suggestWave(r, loadDate) + '|' + (r.shipping_zone || 'No zone');
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  for (const [k, zrows] of [...byKey.entries()].sort()) {
    const [wave, zone] = k.split('|');
    const stops = new Map();
    for (const r of zrows) {
      const c = r.customer_id || r.shipment_nbr;
      if (!stops.has(c)) stops.set(c, { vol: 0, rows: [] });
      const s = stops.get(c); s.vol += vol(r); s.rows.push(r);
    }
    const stopList = [...stops.values()].sort((a, b) => b.vol - a.vol);
    const total = stopList.reduce((s, x) => s + x.vol, 0);
    const fit = bestFit(total, stopList.length) || [];
    const trucks = fit.flatMap(f => Array.from({ length: f.count }, () => ({ cap: f.type.capacity_volume, vol: 0, drops: 0, rows: [] })));
    if (!trucks.length) trucks.push({ cap: Infinity, vol: 0, drops: 0, rows: [] });
    for (const s of stopList) {
      const open = trucks.filter(t => t.drops < MAX_DROPS);
      const pool = open.length ? open : trucks;
      const t = pool.reduce((a, b) => (b.cap - b.vol) > (a.cap - a.vol) ? b : a);
      t.vol += s.vol; t.drops++; t.rows.push(...s.rows);
    }
    for (const t of trucks.filter(t => t.rows.length)) {
      const tt = smallestTruckFor(t.vol);
      out.push({ wave, zone, truck_type: tt ? tt.name : null, vol: t.vol, drops: t.drops, nbrs: t.rows.map(r => r.shipment_nbr) });
    }
  }
  return out;
}

function capBar(l) {
  const t = truck(l.truck_type);
  const incl = l.resendCount ? ` <span class="muted">incl. ${plural(l.resendCount, 'resend')}</span>` : '';
  if (!t) return `<span class="muted">${fmt(l.vol)} volume · no truck picked</span>${incl}`;
  const pct = t.capacity_volume ? (l.vol / t.capacity_volume) * 100 : 0;
  const cls = pct > 100 ? 'over' : pct < 50 ? 'low' : '';
  return `<span class="cap"><span class="bar"><span class="${cls}" style="width:${Math.min(100, pct)}%"></span></span><span class="num">${fmt(l.vol)} / ${fmt(t.capacity_volume)}</span></span>${incl}`;
}
function loadWarnings(l) {
  const w = [];
  const t = truck(l.truck_type);
  if (l.drops > MAX_DROPS) w.push(`${l.drops} drops, over the ${MAX_DROPS}-drop limit.`);
  if (t && l.vol > t.capacity_volume) w.push(`${fmt(l.vol)} volume won't fit a ${esc(t.name)} (${fmt(t.capacity_volume)}).`);
  const missing = l.ships.filter(s => !s.row).length;
  if (missing) w.push(`${plural(missing, 'shipment')} no longer in the ${D.env === 'test' ? 'TEST' : 'Acumatica'} data.`);
  return w.length ? `<div class="warnbox">${w.join(' ')}</div>` : '';
}
function statusPill(s) {
  return {
    draft:     '<span class="pill done">Draft</span>',
    ready:     '<span class="pill info">Needs trucker</span>',
    confirmed: '<span class="pill warn">Trucker confirmed · not written</span>',
    writing:   '<span class="pill warn">Writing to Acumatica…</span>',
    done:      '<span class="pill ok">Trucker locked in</span>',
    partial:   '<span class="pill bad">Partly written</span>',
  }[s] || esc(s);
}
// A load waiting in the Acumatica queue (dispatch-acu drains it in the background).
// Pickers and checkers hold the old paper when the trucker changes mid-job: flag those loads with the change
// (latest 'reassign' event: from -> to). Call on the loads you are about to draw; draw with truckerChgPill.
async function markTruckerChanges(loads) {
  if (!loads.length) return;
  const r = await sb.from('load_events').select('load_id,detail,created_at').eq('kind', 'reassign')
    .in('load_id', loads.map(l => l.id)).order('created_at', { ascending: false });
  if (r.error) { console.error('[trucker changes]', r.error); return; }
  loads.forEach(l => {
    const e = (r.data || []).find(x => x.load_id === l.id && x.detail && x.detail.mode === 'full');
    l.tchg = e ? `${e.detail.from_via || '—'} → ${e.detail.to_via || '—'}` : '';
  });
}
function truckerChgPill(l) { return l.tchg ? `<span class="pill warn" title="Trucker changed: ${esc(l.tchg)}. Use the new sheet.">Trucker changed: ${esc(l.tchg)}</span>` : ''; }
function writeQueued(l) { return ['confirmed', 'partial'].includes(l.status) && !!l.write_requested_at; }
function confirmQueued(l) { return ['checking', 'partial'].includes(l.check_status) && !!l.confirm_requested_at; }

// "Writing 3 of 6" with a bar. done = shipments through so far.
function progressBox(label, done, total, note) {
  const pct = total ? Math.round(100 * done / total) : 0;
  return `<div class="prog"><div class="prog-top"><b>${esc(label)}</b><span>${done} of ${total}</span></div>
    <div class="prog-bar ${done ? '' : 'wait'}"><i style="width:${pct}%"></i></div>${note ? `<div class="prog-note">${esc(note)}</div>` : ''}</div>`;
}

function resultPill(s) {
  if (!s.result) return '';
  return { applied: '<span class="pill ok">Applied</span>', refused: '<span class="pill warn">Refused</span>', failed: '<span class="pill bad">Failed</span>', skipped: '<span class="pill done">Skipped</span>' }[s.result];
}
function eventList(evs, key) {
  if (!evs.length) return '';
  const label = e => ({ create:'Created', edit:'Edited', move:'Shipments', send:'Ready for trucker', pull_back:'Pulled back', return:'Sent back to draft',
    call: e.outcome || 'Call', confirm:'Trucker confirmed', unconfirm:'Confirmation undone', writeback:'Acumatica', unstick:'Marked stuck', delete:'Deleted',
    pick_done:'Picked', pick_reopen:'Pick reopened', check_save:'Split saved', check_done:'Check finished', check_reopen:'Check reopened', check_confirm:'Confirmed in Acumatica',
    sub_flag:'Substitute needed', sub_unflag:'Substitute flag removed', sub_resolve:'Substitution complete', sub_reopen:'Substitution reopened', sub_override:'Printed past substitution warning',
    shipment_gone:'Shipment deleted in Acumatica', shipment_cancel:'Shipment cancelled', gone_ack:'Deleted shipment cleared', pickup:'Pickup time' }[e.kind] || e.kind);
  const pk = e => e.kind === 'pickup' && e.detail ? ` · ${e.detail.from ? esc(pickupLabel(e.detail.from)) : 'none'} → ${e.detail.to ? esc(pickupLabel(e.detail.to)) : 'cleared'}` : '';
  return `<details ${key ? keep(key) : ''}><summary>History (${evs.length})</summary><ul class="evs">${evs.map(e => `<li><b>${esc(label(e))}</b>${pk(e)}${e.ship_via ? ' · ' + esc(e.ship_via) : ''}${e.contractor ? ' · ' + esc(e.contractor) : ''}${e.note ? ' — ' + esc(e.note) : ''}
    <span style="float:right">${esc(e.actor_name || '')}, ${esc(stamp(e.created_at))}</span></li>`).join('')}</ul></details>`;
}

// The load list on Picking and Checker. A side column on tablets and desktops; on phones it sits behind a
// drop-down button that shows the load you are on. `current` is that load's row content, `rows` the whole list.
function loadListHtml(current, rows, count) {
  return `<div class="railbox ${D.railOpen ? 'open' : ''}">
    <button class="rl railtog" aria-expanded="${!!D.railOpen}" aria-label="Choose a load">${current}<span class="more">${plural(count, 'load')}${ICON.chev}</span></button>
    <nav class="rail" aria-label="Loads">${rows}</nav></div>`;
}
// Capture phase, so the page's own click handler redraws with the list already closed.
document.addEventListener('click', e => {
  const box = document.querySelector('.railbox');
  if (!box || !e.target.closest) return;
  D.railOpen = e.target.closest('.railtog') ? !D.railOpen : !!D.railOpen && !e.target.closest('.rail [data-open]') && !!e.target.closest('.railbox');
  box.classList.toggle('open', D.railOpen);
  box.querySelector('.railtog').setAttribute('aria-expanded', D.railOpen);
}, true);
// Shipping zones of a load, for its row in the list.
function zoneLine(l) { return `<span class="zn">${l.zones.length ? esc(l.zones.join(', ')) : 'No zone'}</span>`; }

// ------------------------------------------------------------------
// No sideways scrolling: a table too wide for its space is re-drawn as stacked blocks, each value labelled
// with its column heading (CSS: table.stack). Pages just draw ordinary tables. Coordinator, Sales Orders and
// the item lists have their own layouts and are left alone; so is anything marked class="nostack".
// ------------------------------------------------------------------
function stackTables() {
  document.querySelectorAll('table:not(.ships):not(.items):not(.so):not(.nostack), table.resend').forEach(t => {
    t.classList.remove('stack');
    const box = t.parentElement;
    if (!box || !t.offsetParent) return;
    const cs = getComputedStyle(box);
    const room = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (t.offsetWidth <= room + 1 && !(window.innerWidth <= 640 && t.rows[0] && t.rows[0].cells.length > 3)) return;
    const head = t.tHead ? t.tHead.rows[0] : (t.rows[0] && t.rows[0].querySelector('th') ? t.rows[0] : null);
    if (head) {
      const names = [];
      [...head.cells].forEach(th => { for (let i = 0; i < th.colSpan; i++) names.push(th.textContent.trim()); });
      // Headings with a tick box, button or sorting stay on screen; plain ones become the labels below.
      head.classList.add('stack-head');
      [...head.cells].forEach(th => th.classList.toggle('keep', !!th.querySelector('input,button,select') || th.matches('[data-sort],[data-k],.sortable')));
      [...t.rows].forEach(tr => {
        if (tr === head) return;
        let col = 0;
        [...tr.cells].forEach(td => { if (td.tagName === 'TD' && td.colSpan === 1 && names[col]) td.dataset.label = names[col]; col += td.colSpan; });
      });
    }
    t.classList.add('stack');
  });
}
(() => {
  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; stackTables(); }); };
  new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('resize', later);
  document.addEventListener('toggle', later, true);   // a table inside a <details> has no size until it opens
  document.addEventListener('click', later);
})();

// Item sort shared by Picking and Checker: by item ID or A-Z by description. One button flips it, and the choice is kept per tablet.
function sortMode() { try { return localStorage.getItem('dispatch-sort') === 'name' ? 'name' : 'id'; } catch (e) { return 'id'; } }
function toggleSort() { const m = sortMode() === 'id' ? 'name' : 'id'; try { localStorage.setItem('dispatch-sort', m); } catch (e) {} return m; }
function itemSorter() {
  const c = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
  return sortMode() === 'name'
    ? (a, b) => c(a.description || a.inventory_id, b.description || b.inventory_id) || c(a.inventory_id, b.inventory_id)
    : (a, b) => c(a.inventory_id, b.inventory_id);
}
function sortButton() { return `<button class="btn small" id="sortBtn" title="Change the order of the lines">Sort: ${sortMode() === 'name' ? 'A–Z' : 'Item ID'}</button>`; }

// ------------------------------------------------------------------
// Search shared by Load sheets and Invoicing: load / shipment / order number, customer, invoice number or item,
// over loads of the last 48 hours (dispatch_search). The panel sits above #main so page redraws leave it alone.
// opts.onPick(row) runs when a result is clicked (null: the row just links to Control Tower).
// ------------------------------------------------------------------
function mountSearch(opts) {
  const main = document.getElementById('main');
  if (!main || document.getElementById('gsearch')) return;
  const box = document.createElement('div');
  box.id = 'gsearch';
  box.className = 'card';
  box.style.cssText = 'padding:12px 14px;margin-bottom:14px';
  main.parentNode.insertBefore(box, main);
  searchPanel(box, 'gs', opts);
}
// The search dialog opened from the magnifier in the top bar.
function openSearch(roles) {
  let d = document.getElementById('topsearch');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'topsearch';
    d.className = 'ask wide';
    d.innerHTML = '<div id="topsearch-box"></div><div class="ask-btns"><button type="button" class="btn">Close</button></div>';
    document.body.appendChild(d);
    d.querySelector('.ask-btns button').onclick = () => d.close();
    searchPanel(d.querySelector('#topsearch-box'), 'ts', { tower: (roles || []).some(r => r === 'supervisor' || r === 'manager') });
  }
  d.showModal();
  d.querySelector('input').select();
}
// Draws the search box and results into `box`. `id` keeps two on one page apart.
function searchPanel(box, id, opts) {
  const tower = !opts || opts.tower !== false;
  box.classList.add('gsearch');
  box.innerHTML = `<style>.gsearch .mono{font-family:ui-monospace,Consolas,monospace}.gsearch table{border-collapse:collapse}.gsearch th{text-align:left;font-size:12px;padding:4px 8px}.gsearch td{padding:5px 8px;border-top:1px solid rgba(128,128,128,.25);vertical-align:top}.gsearch .r{text-align:right;white-space:nowrap}</style><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <b>Search</b><input class="txt" id="${id}q" type="search" autocomplete="off" style="flex:1 1 240px;min-width:0"
        placeholder="Load, shipment or order number, customer, invoice number or item">
      <span class="muted">Loads from the last 48 hours</span></div><div class="gsres"></div>`;
  const input = box.querySelector('input'), out = box.querySelector('.gsres');
  let timer = null, seq = 0, rows = [];
  const KIND = { load: 'Load', shipment: 'Shipment', order: 'Order', customer: 'Customer', invoice: 'Invoice', item: 'Item' };
  const draw = (q, state) => {
    if (state === 'busy') { out.innerHTML = '<div class="muted" style="margin-top:8px">Searching…</div>'; return; }
    if (state === 'short') { out.innerHTML = ''; return; }
    if (state === 'err') { out.innerHTML = '<div class="warnbox bad" style="margin-top:8px">Search failed. Try again.</div>'; return; }
    if (!rows.length) { out.innerHTML = `<div class="muted" style="margin-top:8px">Nothing found for "${esc(q)}" on loads from the last 48 hours.</div>`; return; }
    out.innerHTML = `<div class="muted" style="margin:8px 0 4px">${rows.length}${rows.length >= 200 ? '+' : ''} found${rows.length >= 200 ? ' (showing the first 200: narrow it down)' : ''}</div>
      <div style="overflow-x:auto"><table style="width:100%"><thead><tr><th>Load</th><th>Shipment</th><th>Customer</th><th>Order</th><th>Invoice</th><th>Matched</th><th></th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td><b class="mono">${esc(r.load_nbr)}</b>${r.closed_at ? ' <span class="pill info">Closed</span>' : ''}<div class="muted" style="font-size:12px">${esc(niceDate(r.load_date))} · ${esc(r.ship_via || '—')}</div></td>
        <td class="mono">${esc(r.shipment_nbr || '—')}</td><td>${esc(r.customer_name || r.customer_id || '')}</td><td class="mono">${esc(r.order_nbr || '')}</td>
        <td class="mono">${esc((r.invoices || []).join(', '))}</td>
        <td>${(r.matched || []).map(k => `<span class="pill info">${esc(KIND[k] || k)}</span>`).join(' ')}${r.item ? `<div class="muted" style="font-size:12px">${esc(r.item)}</div>` : ''}</td>
        <td class="r">${opts && opts.onPick ? `<button class="btn small" data-gs="${i}">Show</button> ` : ''}${tower ? `<a class="btn small" href="tower.html#load=${r.load_id}">Tower</a>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  };
  const run = async () => {
    const q = input.value.trim(), my = ++seq;
    if (q.length < 2) { rows = []; draw(q, 'short'); return; }
    draw(q, 'busy');
    const { data, error } = await sb.rpc('dispatch_search', { p_env: D.env, p_q: q });
    if (my !== seq) return;                       // a newer search has started
    if (error) { console.error('[search]', error); draw(q, 'err'); return; }
    rows = data || [];
    draw(q);
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 300); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
  out.addEventListener('click', e => {
    const b = e.target.closest('[data-gs]');
    if (b && opts && opts.onPick) opts.onPick(rows[Number(b.dataset.gs)]);
  });
}

// iPhone and iPad splash screens (assets/splash), for a home-screen shortcut made from any page. index.html has its own.
if (!document.querySelector('link[rel="apple-touch-startup-image"]')) {
  const meta = document.createElement('meta'); meta.name = 'apple-mobile-web-app-capable'; meta.content = 'yes'; document.head.appendChild(meta);
  [[375,667,2,"p","750x1334.png"],[414,896,2,"p","828x1792.png"],[375,812,3,"p","1125x2436.png"],[390,844,3,"p","1170x2532.png"],[393,852,3,"p","1179x2556.png"],[402,874,3,"p","1206x2622.png"],[414,896,3,"p","1242x2688.png"],[428,926,3,"p","1284x2778.png"],[430,932,3,"p","1290x2796.png"],[440,956,3,"p","1320x2868.png"],[744,1133,2,"p","1488x2266.png"],[744,1133,2,"l","2266x1488.png"],[768,1024,2,"p","1536x2048.png"],[768,1024,2,"l","2048x1536.png"],[810,1080,2,"p","1620x2160.png"],[810,1080,2,"l","2160x1620.png"],[820,1180,2,"p","1640x2360.png"],[820,1180,2,"l","2360x1640.png"],[834,1194,2,"p","1668x2388.png"],[834,1194,2,"l","2388x1668.png"],[1024,1366,2,"p","2048x2732.png"],[1024,1366,2,"l","2732x2048.png"]].forEach(([w, h, r, o, file]) => {
    const l = document.createElement('link'); l.rel = 'apple-touch-startup-image'; l.href = 'assets/splash/' + file;
    l.media = `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: ${o === 'p' ? 'portrait' : 'landscape'})`;
    document.head.appendChild(l);
  });
}
