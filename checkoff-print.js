/* Trucker check-off sheets (summary and detailed), shared by loadsheet.html and invoicing.html.
 *
 *   CheckoffPrint.fetch(loadId)         -> { data, chg } | null   reads lm_check_sheet + trucker changes; asks the
 *                                          clerk about a count mismatch / missing invoice numbers; null = cancelled/refused
 *   CheckoffPrint.summaryHtml(data,chg) / detailHtml(data,chg)    one .sheet each
 *   CheckoffPrint.changeInfo / changeBanner / movedTag             trucker-change banner helpers (also used by the load sheet)
 *
 * Needs the page's globals: sb, D, esc, stamp, niceDate, plural, toast (common.js).
 */
(function () {
  const CSS = `.sheet { font-family:'Inter',Arial,sans-serif; color:#000; max-width:190mm; margin:0 auto; padding:0; }
.sheet .sh { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:3px solid #000; padding-bottom:8px; margin-bottom:12px; gap:16px; }
.sheet .sh img { height:46px; }
.sheet .sh .t { font-size:13px; font-weight:800; letter-spacing:1.5px; text-transform:uppercase; text-align:right; }
.sheet .sh .t b { display:block; font-size:26px; letter-spacing:0; margin-top:2px; font-family:ui-monospace,Consolas,monospace; }
.sheet table { width:100%; border-collapse:collapse; font-size:12.5px; }
.sheet th { text-align:left; font-size:10.5px; letter-spacing:.6px; text-transform:uppercase; border-bottom:2px solid #000; padding:4px 5px; }
.sheet td { border-bottom:1px solid #999; padding:5px; vertical-align:top; }
.sheet td.n { width:8mm; font-weight:800; }
.sheet .foot { margin-top:10px; font-size:11px; color:#444; display:flex; justify-content:space-between; }
.sheet .cmeta { display:flex; gap:22px; flex-wrap:wrap; font-size:13px; margin-bottom:10px; }
.sheet .cmeta b { font-size:10.5px; letter-spacing:.6px; text-transform:uppercase; color:#444; margin-right:4px; }
.sheet .cmeta.big { font-size:20px; font-weight:700; gap:12px 34px; margin-bottom:12px; }
.sheet .cmeta.big b { font-size:12px; color:#000; }
.sheet .farthest { border:3px solid #000; padding:6px 12px; margin-bottom:12px; font-size:15px; display:flex; align-items:baseline; gap:12px; }
.sheet .farthest b.l { font-size:11px; letter-spacing:.8px; text-transform:uppercase; }
.sheet .farthest .v { font-size:30px; font-weight:800; text-transform:uppercase; }
.sheet .chg { border:3px solid #000; padding:6px 12px; margin-bottom:12px; font-size:14px; font-weight:700; }
.sheet .chg > b { display:block; font-size:12px; letter-spacing:1px; text-transform:uppercase; background:#000; color:#fff; margin:-6px -12px 5px; padding:3px 12px; }
.sheet .chg .w { font-weight:400; font-size:12px; color:#333; }
.sheet .rsn { border:3px solid #000; padding:6px 12px; margin-bottom:12px; font-size:13px; }
.sheet .rsn b { text-transform:uppercase; letter-spacing:.8px; }
.sheet .rs { display:block; font-size:10.5px; font-weight:800; border:1.5px solid #000; background:#000; color:#fff; border-radius:3px; padding:0 4px; margin-top:2px; width:fit-content; }
.sheet .mvd { display:block; font-size:10.5px; font-weight:700; border:1.5px solid #000; border-radius:3px; padding:0 4px; margin-top:2px; width:fit-content; }
.sheet.cs td.addr { font-size:10.5px; }
.sheet.cs th.r,.sheet.cs td.r { text-align:right; }
.sheet.cs th.b, .sheet.cs td.b { width:19mm; text-align:center; }
.sheet.cs td.cust { font-size:10.5px; }
.sheet.cs td.nt { min-width:24mm; }
.sheet.cs tr.tot td { border-top:2px solid #000; border-bottom:0; }
.sheet.cs td.mono { font-family:ui-monospace,Consolas,monospace; white-space:nowrap; }
.sheet .box { display:inline-block; width:4.5mm; height:4.5mm; border:1.5px solid #000; vertical-align:middle; }
.sheet .stop { break-inside:avoid; margin-bottom:12px; border:1.5px solid #000; border-radius:4px; padding:6px 8px; }
.sheet .stop table { margin-top:4px; }
.sheet .stophd { display:flex; gap:10px; flex-wrap:wrap; align-items:baseline; font-size:13px; }
.sheet .stophd .n { display:inline-block; min-width:7mm; text-align:center; background:#000; color:#fff; font-weight:800; border-radius:3px; padding:0 4px; }
.sheet .stophd .z { font-weight:700; border:1px solid #000; border-radius:3px; padding:0 4px; font-size:11px; }
.sheet .stophd .sp { flex:1; }
.sheet.cs .stophd .mono { font-size:16px; }
.sheet tr.inv td { background:#eee; font-weight:700; font-size:11.5px; border-bottom:1px solid #000; }
.sheet .stopft { display:flex; justify-content:space-between; gap:12px; margin-top:8px; font-size:12px; }
.sheet .csign { display:flex; justify-content:space-between; gap:12px; margin-top:16px; font-size:12.5px; break-inside:avoid; }`;
  let cssDone = false;
  function injectCss() {
    if (cssDone) return;
    const s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
    cssDone = true;
  }
  injectCss();
  // Trucker changes on a load, for the printed documents (Joel, 2026-11-24). Read from the 'reassign' load_events:
  // the whole load changed, shipments moved off this load, or shipments received from another load. The reason
  // stays internal. `moved` maps a shipment number to where it came from, so its customer can be marked.
  async function changeInfo(loadId, loadNbr) {
    const [mine, recv] = await Promise.all([
      sb.from('load_events').select('created_at,actor_name,detail').eq('kind', 'reassign').eq('env', D.env).eq('load_id', loadId),
      sb.from('load_events').select('created_at,actor_name,load_nbr,detail').eq('kind', 'reassign').eq('env', D.env).eq('detail->>to_load', loadNbr),
    ]);
    if (mine.error) throw mine.error;
    if (recv.error) throw recv.error;
    const ev = [], moved = new Map();
    (mine.data || []).forEach(e => {
      const d = e.detail || {};
      if (d.mode === 'full') ev.push({ at: e.created_at, who: e.actor_name, txt: `${d.from_via || '—'} → ${d.to_via || '—'}` });
      else if (d.role === 'source') ev.push({ at: e.created_at, who: e.actor_name, txt: `${plural((d.shipments || []).length, 'shipment')} moved off this load to ${d.to_load || 'another load'} (${d.to_via || '—'})` });
    });
    (recv.data || []).forEach(e => {
      const d = e.detail || {};
      ev.push({ at: e.created_at, who: e.actor_name, txt: `Received ${plural((d.shipments || []).length, 'shipment')} from ${e.load_nbr} (was ${d.from_via || '—'})` });
      (d.shipments || []).forEach(n => moved.set(String(n), { load: e.load_nbr, via: d.from_via }));
    });
    ev.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { ev, moved };
  }
  function changeBanner(c) {
    if (!c || !c.ev.length) return '';
    return `<div class="chg"><b>Trucker changed</b>${c.ev.map(e => `<div>${esc(e.txt)} <span class="w">· ${esc(stamp(e.at))}${e.who ? ' · ' + esc(e.who) : ''}</span></div>`).join('')}</div>`;
  }
  // Tag for a customer whose shipment came from another trucker's load.
  function movedTag(c, nbrs) {
    const m = c && (nbrs || []).map(n => c.moved.get(String(n && n.shipment_nbr || n))).find(Boolean);
    return m ? `<span class="mvd">Changed trucker: was ${esc(m.via || '—')} (${esc(m.load)})</span>` : '';
  }

  // Trucker check-off sheet: what the trucker ticks off while loading and delivering. Summary = one row per stop;
  // detailed = every item line under each customer's invoice. Quantities are what is going out (the checker's final
  // qty), from lm_check_sheet. Works at any stage of the load.
  const qn = n => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  // Resend invoices: whole invoices going out again. The goods were picked and checked on their first load and are
  // waiting in the loading bay, so the trucker collects them there. Flagged per invoice and once at the top.
  const rsTag = i => i && i.resend ? `<span class="rs">RESEND${i.orig_load_nbr ? ' · was ' + esc(i.orig_load_nbr) : ''}</span>` : '';
  const hasResend = s => (s.stops || []).some(st => (st.shipments || []).some(i => i.resend));
  const rsBanner = s => hasResend(s) ? `<div class="rsn"><b>Resend invoices on this load</b> · picked and checked already, waiting in the loading bay. Marked RESEND below.</div>` : '';
  function checkHead(s, title, big, chg) {
    const far = big && s.farthest ? `<div class="farthest"><b class="l">Furthest stop</b><span class="v">${esc(s.farthest.label || s.farthest.zone)}</span></div>` : '';
    return `<div class="sh"><img src="assets/dfl-logo-color.png" alt="DFL Importers"><div class="t">${title}<b>${esc(s.load_nbr)}</b></div></div>
      ${changeBanner(chg)}${rsBanner(s)}${far}<div class="cmeta${big ? ' big' : ''}"><span><b>Trucker</b> ${esc(s.trucker || s.ship_via || '')}</span><span><b>Ship via</b> ${esc(s.ship_via || '')}${s.truck_type ? ' · ' + esc(s.truck_type) : ''}</span>
        <span><b>Date</b> ${esc(niceDate(s.load_date))}${s.wave && s.wave !== 'ACU' ? ' · ' + esc(s.wave) : ''}</span></div>`;
  }
  const stopUnits = st => (st.shipments || []).reduce((t, x) => t + (x.lines || []).reduce((u, l) => u + Number(l.qty || 0), 0), 0);
  // Shipments the checker zeroed out have no lines left and are never invoiced: keep them (and stops that only had
  // them) off the check-off sheets.
  const shippingStops = s => (s.stops || []).map(st => ({ ...st, shipments: (st.shipments || []).filter(x => (x.lines || []).length) })).filter(st => st.shipments.length);
  function checkFoot(s) {
    const rc = (s.recon || []).length ? `<div class="foot"><span><b>Differs from the checker's count:</b> ${s.recon.map(r => `${esc(r.description || r.inventory_id)} (sheet ${qn(r.sheet)}, counted ${qn(r.counted)})`).join('; ')}</span></div>` : '';
    return `${rc}<div class="csign"><span>Checker: ____________________</span><span>Trucker: ____________________</span><span>Loaded at: ________</span></div>
      <div class="foot"><span>${esc(s.has_shipments === false ? 'Resend load: goods were picked and checked on their first load.' : s.check_status === 'confirmed' ? 'Quantities as confirmed by the checker.' : 'Not confirmed by the checker yet: quantities may change. Reprint after confirming.')}</span><span>Printed ${esc(stamp(new Date().toISOString()))}</span></div>`;
  }
  function checkSummaryHtml(s, chg) {
    const stops = shippingStops(s);
    return `<div class="sheet cs">${checkHead(s, 'Trucker check-off: summary', false, chg)}
      <table><thead><tr><th>#</th><th>Customer</th><th>Address</th><th>Area</th><th>Invoices</th><th class="r">Units</th><th class="b">Loaded</th><th class="b">Delivered</th><th>Notes</th></tr></thead><tbody>
        ${stops.map(x => `<tr><td class="n">${x.seq}</td><td><b>${esc(x.customer_name || x.customer_id)}</b>${movedTag(chg, x.shipments)}</td><td class="addr">${esc([x.address, x.city].filter(Boolean).join(', '))}</td><td>${esc(x.zone || x.city || '')}</td>
          <td>${(x.shipments || []).map(i => esc(i.invoice_nbr || 'not invoiced') + rsTag(i)).join(', ')}</td><td class="r">${qn(stopUnits(x))}</td>
          <td class="b"><span class="box"></span></td><td class="b"><span class="box"></span></td><td class="nt"></td></tr>`).join('')}
        <tr class="tot"><td></td><td><b>Total</b></td><td></td><td></td><td>${plural(stops.reduce((t, x) => t + (x.shipments || []).length, 0), 'invoice')}</td><td class="r">${qn(stops.reduce((t, x) => t + stopUnits(x), 0))}</td><td></td><td></td><td></td></tr>
      </tbody></table>${checkFoot(s)}</div>`;
  }
  // Detailed: item first, then each customer taking it. The trucker loads one item for everyone at a time.
  function checkDetailHtml(s, chg) {
    const items = new Map();
    (s.stops || []).forEach(st => (st.shipments || []).forEach(i => (i.lines || []).forEach(l => {
      const k = (l.inventory_id || '') + '|' + (l.uom || '');
      if (!items.has(k)) items.set(k, { id: l.inventory_id, descr: l.description, uom: l.uom, total: 0, rows: [] });
      const it = items.get(k);
      it.total += Number(l.qty || 0);
      it.rows.push({ seq: st.seq, cust: st.customer_name || st.customer_id, zone: st.zone, inv: i.invoice_nbr || 'not invoiced', qty: l.qty, mv: movedTag(chg, [i.shipment_nbr]) + rsTag(i) });
    })));
    const list = [...items.values()].sort((x, y) => String(x.descr || x.id).localeCompare(String(y.descr || y.id), undefined, { numeric: true, sensitivity: 'base' }));
    return `<div class="sheet cs">${checkHead(s, 'Trucker check-off: by item', true, chg)}
      <div class="cmeta"><span><b>Items</b> ${list.length}</span><span><b>Stops</b> ${shippingStops(s).length}</span><span><b>Units</b> ${qn(list.reduce((t, x) => t + x.total, 0))}</span></div>
      ${list.map(it => `<div class="stop"><div class="stophd"><span class="mono"><b>${esc(it.id || '')}</b></span><span><b>${esc(it.descr || '')}</b></span><span class="sp"></span><span>${esc(it.uom || '')}</span><span class="z">Total ${qn(it.total)}</span></div>
        <table><thead><tr><th class="b">Loaded</th><th>#</th><th>Customer</th><th>Area</th><th>Invoice</th><th class="r">Qty</th><th class="b">Delivered</th></tr></thead><tbody>
          ${it.rows.map(r => `<tr><td class="b"><span class="box"></span></td><td class="n">${r.seq}</td><td class="cust">${esc(r.cust)}${r.mv}</td><td>${esc(r.zone || '')}</td><td class="mono">${esc(r.inv)}</td><td class="r"><b>${qn(r.qty)}</b></td><td class="b"><span class="box"></span></td></tr>`).join('')}
        </tbody></table></div>`).join('')}
      ${checkFoot(s)}</div>`;
  }
  // Everything that must be checked before the sheets go to the trucker. Returns null when nothing should print.
  async function fetchSheet(id) {
    const { data, error } = await sb.rpc('lm_check_sheet', { p_load_id: id });
    if (error) throw error;
    // A shipment deleted in Acumatica after picking: the goods may still be on the truck, so no paper until it's cleared.
    if ((data.gone || []).length) {
      toast(`Can't print: shipment ${data.gone.map(g => g.shipment_nbr).join(', ')} was deleted in Acumatica and still needs clearing (Invoicing page).`, true);
      return null;
    }
    // The sheet's total for an item isn't what the checker counted: ask before it goes to the trucker.
    const rc = data.recon || [];
    if (rc.length && !await askConfirm(`This sheet doesn't match the checker's count:\n\n${rc.map(r => `${r.description || r.inventory_id}: sheet ${qn(r.sheet)}, checker counted ${qn(r.counted)}`).join('\n')}\n\nPrint it anyway?`)) return null;
    // Invoices are still being created / have not reached the portal yet: printing now would put "not invoiced" on the
    // sheet. Wait a minute and print again; only an invoiced-nothing sheet (e.g. not confirmed yet) prints without asking.
    const missing = shippingStops(data).flatMap(st => st.shipments.filter(x => !x.invoice_nbr).map(x => x.shipment_nbr));
    if (missing.length && data.check_status === 'confirmed' && !await askConfirm(`${plural(missing.length, 'shipment')} not showing an invoice number yet (${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}).\n\nThe invoices may still be being created. Wait a minute and print again, or press OK to print with "not invoiced" on those lines.`)) return null;
    const chg = await changeInfo(id, data.load_nbr);
    return { data, chg };
  }

  window.CheckoffPrint = { fetch: fetchSheet, summaryHtml: checkSummaryHtml, detailHtml: checkDetailHtml, changeInfo, changeBanner, movedTag };
})();
