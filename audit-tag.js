// "Being double-checked" marker for the Coordinator (batcher) and Checker pages.
// An admin has the load open in the Overview or is spot-checking it; dispatch_audit_active() returns those
// load ids (no names: staff see THAT someone is looking, never WHO).
//
//   AuditTag.html(id)   the marker if that load is being reviewed, else '' (use inside a card's markup)
//   AuditTag.start()    begin polling (every 20 s); call once the page is ready
//   mark the load number element with data-aud="<load id>" so the marker can be added / removed in place
const AuditTag = (() => {
  const TAG = ' <span class="audit-tag" title="This load is being reviewed. Carry on as normal.">🔍 Under review</span>';
  const st = document.createElement('style');
  st.textContent = '.audit-tag{display:inline-block;font-size:11.5px;font-weight:600;padding:2px 8px;border-radius:999px;background:var(--warn-bg);color:var(--warn-text);margin-left:6px;white-space:nowrap}';
  document.head.appendChild(st);
  let ids = new Set();
  const next = el => el.nextElementSibling && el.nextElementSibling.classList.contains('audit-tag') ? el.nextElementSibling : null;
  function paint() {   // in place, so nothing being typed is disturbed
    document.querySelectorAll('[data-aud]').forEach(el => {
      const has = ids.has(Number(el.dataset.aud)), tag = next(el);
      if (has && !tag) el.insertAdjacentHTML('afterend', TAG);
      else if (!has && tag) tag.remove();
    });
  }
  async function poll() {
    try {
      const { data, error } = await sb.rpc('dispatch_audit_active');
      if (error) throw error;
      const now = new Set((data || []).map(Number));
      if ([...now].sort().join() === [...ids].sort().join()) return;
      ids = now; paint();
    } catch (e) { console.warn('[audit]', e); }
  }
  return {
    html: id => ids.has(Number(id)) ? TAG : '',
    start() { poll(); setInterval(() => { if (!document.hidden) poll(); }, 20000); },
  };
})();
