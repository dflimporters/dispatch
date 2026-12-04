/* Warehouse build: a miniature 3D model of the fit-out building that fills in as it is built.
   Used by build-dashboard.html (signed in) and build-dashboard.html?k=... (read-only share link).
   Needs three.js r128 and OrbitControls loaded first. All geometry comes from the `site` object the database
   returns (build_site_get / build_public): plinth, building, racks, staging fences, doors, cameras, access points.
   This file holds no layout data, only drawing code. Units are feet: x runs along the building (road end at
   x = 186), z across it (z = 0 is the yard side), y up.
   Look of a part:  done = real colours,  in progress = real colours with an amber glow,  not started = ghosted. */
(function (global) {
  'use strict';

  const LAYERS = [
    { k: 'racking', label: 'Racking',         re: /rack/i },
    { k: 'fencing', label: 'Fencing & gates', re: /fenc|gate/i },
    { k: 'doors',   label: 'Loading doors',   re: /door|dock/i },
    { k: 'cameras', label: 'Cameras',         re: /camera|cctv/i },
    { k: 'network', label: 'Network & WiFi',  re: /network|wi-?fi|internet|access point/i }
  ];
  const ICONS = {
    racking: '<path d="M4 3v18M20 3v18M4 7h16M4 12h16M4 17h16"/>',
    fencing: '<path d="M5 20V8l2-2 2 2v12M11 20V8l2-2 2 2v12M17 20V8l2-2 2 2v12M3 12h18M3 17h18"/>',
    doors:   '<path d="M4 21V8l8-5 8 5v13M8 21v-8h8v8M8 15h8"/>',
    cameras: '<path d="M3 8h12v8H3zM15 11l6-3v8l-6-3M6 20h6"/>',
    network: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 20h.01"/>'
  };
  const layerOf = name => (LAYERS.find(l => l.re.test(name || '')) || {}).k || null;

  // Progress 0..1, or null when nothing can be measured yet.
  function frac(i) {
    const checks = i.checks || [];
    if (i.kind === 'percent') return Math.min(1, Number(i.done) / 100);
    if (i.kind === 'checklist') return checks.length ? checks.filter(c => c.done).length / checks.length : null;
    return Number(i.target) > 0 ? Math.min(1, Number(i.done) / Number(i.target)) : null;
  }
  // UI colours for dots and bars (the 3D model itself fills in rather than changing colour)
  const COL = { none: 0x94a3b8, part: 0xf59e0b, done: 0x16a34a, untracked: 0x94a3b8 };

  function layerInfo(items) {
    return LAYERS.map(l => {
      const its = (items || []).filter(i => layerOf(i.name) === l.k);
      const fr = its.map(frac).filter(f => f != null);
      return { k: l.k, label: l.label, items: its, p: fr.length ? fr.reduce((a, b) => a + b, 0) / fr.length : null };
    });
  }
  const pct = p => p == null ? '–' : Math.round(p * 100) + '%';

  const css = `
.site3d{position:relative;width:100%;height:100%;min-height:380px;overflow:hidden;background:radial-gradient(120% 90% at 50% 20%,#f4f7fb 0%,#e6ecf4 60%,#dbe3ee 100%)}
.site3d canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab}
.site3d .sl{position:absolute;transform:translate(-50%,-100%);font:600 11.5px/1 Inter,system-ui,sans-serif;color:#1e293b;background:rgba(255,255,255,.92);padding:6px 10px;border-radius:99px;box-shadow:0 2px 10px rgba(15,32,68,.16);white-space:nowrap;pointer-events:none;display:flex;align-items:center;gap:6px;border:1px solid rgba(15,32,68,.06)}
.site3d .sl.dim{opacity:.7;font-weight:500;font-size:11px;padding:4px 8px}
.site3d .sl.pill{pointer-events:auto;cursor:pointer;transition:transform .12s,box-shadow .12s}
.site3d .sl.pill:hover,.site3d .sl.pill.on{box-shadow:0 4px 16px rgba(15,32,68,.28);background:#fff}
.site3d .sl.pill svg{width:15px;height:15px;fill:none;stroke:#0f2044;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
.site3d .sl.pill em{font-style:normal;font-weight:700;font-variant-numeric:tabular-nums;color:#475569}
.site3d .sl.pill i{width:8px;height:8px;border-radius:50%;flex:none}
.site3d .nope{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:20px;color:#475569;font:500 14px Inter,system-ui,sans-serif}
.site3d .hint{position:absolute;left:14px;bottom:12px;font:500 12px Inter,system-ui,sans-serif;color:#334155;background:rgba(255,255,255,.85);padding:5px 11px;border-radius:99px;pointer-events:none;transition:opacity .2s}`;

  function mount(el, site, opts) {
    opts = opts || {};
    if (!document.getElementById('site3d-css')) { const s = document.createElement('style'); s.id = 'site3d-css'; s.textContent = css; document.head.appendChild(s); }
    el.classList.add('site3d'); el.innerHTML = '';
    if (!global.THREE) { el.innerHTML = '<div class="nope">The 3D view could not load. Check your connection and refresh.</div>'; return stub(); }
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
    catch (e) { el.innerHTML = '<div class="nope">This device cannot show the 3D view (WebGL is off). The progress cards still work.</div>'; return stub(); }
    renderer.setPixelRatio(Math.min(2, global.devicePixelRatio || 1));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);
    const overlay = document.createElement('div'); overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden'; el.appendChild(overlay);
    const hint = document.createElement('div'); hint.className = 'hint'; hint.textContent = 'Hover the building (or tap it) to pull it apart'; el.appendChild(hint);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(27, 1, 20, 4000);
    const bld = site.bld, old = site.old, pl = site.plinth;
    const ctr = new THREE.Vector3((bld.x0 + bld.x1) / 2 + 12, 4, (bld.z0 + bld.z1) / 2 + 4);
    const HOME = { pos: ctr.clone().add(new THREE.Vector3(200, 205, -262)), tgt: ctr.clone() };
    camera.position.copy(HOME.pos);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.copy(HOME.tgt); controls.enableDamping = true; controls.dampingFactor = 0.09;
    controls.minPolarAngle = 0.25; controls.maxPolarAngle = Math.PI * 0.46; controls.minDistance = 160; controls.maxDistance = 900; controls.screenSpacePanning = false;
    controls.update();

    // ---- light ------------------------------------------------------------------------------
    const C = h => new THREE.Color(h).convertSRGBToLinear();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c3d1, 0.75));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.05);
    sun.position.set(280, 340, 170); sun.target.position.set(80, 0, 40);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -240, right: 240, top: 240, bottom: -240, near: 50, far: 900 });
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.6;
    scene.add(sun, sun.target);

    const M = (hex, o) => new THREE.MeshStandardMaterial(Object.assign({ color: C(hex), roughness: 0.82, metalness: 0.02 }, o || {}));
    const add = (obj, parent) => { (parent || scene).add(obj); return obj; };
    const mesh = (geo, mat, parent, cast, recv) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cast !== false; m.receiveShadow = !!recv; return add(m, parent); };
    const box = (x0, x1, y0, y1, z0, z1, mat, parent, cast, recv) => {
      const m = mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), mat, parent, cast, recv);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); return m;
    };
    const dummy = new THREE.Object3D();
    function inst(geo, mat, mats, parent) {   // mats: array of [x,y,z]
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length)); im.castShadow = true; im.receiveShadow = true;
      mats.forEach((p, i) => { dummy.position.set(p[0], p[1], p[2]); dummy.rotation.set(0, 0, 0); dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix); });
      im.count = mats.length; im.instanceMatrix.needsUpdate = true; return add(im, parent);
    }
    function ribbed(hex, rep) {   // corrugated sheet texture
      const c = document.createElement('canvas'); c.width = 64; c.height = 8; const g = c.getContext('2d');
      g.fillStyle = hex; g.fillRect(0, 0, 64, 8); g.fillStyle = 'rgba(0,0,0,.10)'; for (let x = 0; x < 64; x += 8) g.fillRect(x, 0, 2, 8);
      g.fillStyle = 'rgba(255,255,255,.18)'; for (let x = 2; x < 64; x += 8) g.fillRect(x, 0, 1, 8);
      const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, 1); t.encoding = THREE.sRGBEncoding; t.anisotropy = 4; return t;
    }

    // ---- diorama base: soft shadow, plinth, tarmac, verges ------------------------------------------
    const pw = pl.x1 - pl.x0, pd = pl.z1 - pl.z0, pcx = (pl.x0 + pl.x1) / 2, pcz = (pl.z0 + pl.z1) / 2;
    {
      const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
      const gr = g.createRadialGradient(64, 64, 20, 64, 64, 64); gr.addColorStop(0, 'rgba(30,41,59,.38)'); gr.addColorStop(1, 'rgba(30,41,59,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(pw * 1.5, pd * 1.7), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
      sh.rotation.x = -Math.PI / 2; sh.position.set(pcx + 12, -9, pcz + 14); scene.add(sh);
    }
    function rrect(x0, z0, x1, z1, r) {
      const s = new THREE.Shape(); s.moveTo(x0 + r, z0); s.lineTo(x1 - r, z0); s.quadraticCurveTo(x1, z0, x1, z0 + r); s.lineTo(x1, z1 - r);
      s.quadraticCurveTo(x1, z1, x1 - r, z1); s.lineTo(x0 + r, z1); s.quadraticCurveTo(x0, z1, x0, z1 - r); s.lineTo(x0, z0 + r); s.quadraticCurveTo(x0, z0, x0 + r, z0); return s;
    }
    function slab(shape, depth, mat, y) {   // top face at y, extruded downward
      const m = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }), mat);
      m.rotation.x = Math.PI / 2; m.position.y = y; m.receiveShadow = true; scene.add(m); return m;
    }
    slab(rrect(pl.x0, pl.z0, pl.x1, pl.z1, pl.r), 8, M(0x3b4658, { roughness: 1 }), -0.4);          // plinth side
    slab(rrect(pl.x0 + 0.4, pl.z0 + 0.4, pl.x1 - 0.4, pl.z1 - 0.4, pl.r), 0.5, M(0x858d99, { roughness: 0.95 }), 0.1); // tarmac
    const grass = (x0, x1, z0, z1) => box(x0, x1, -0.4, 0.5, z0, z1, M(0x7fb069, { roughness: 1 }), scene, false, true);
    grass(pl.x0 + 5, pl.x1 - 5, 100, pl.z1 - 5);                          // back verge
    grass(pl.x0 + 5, pl.x1 - 5, pl.z0 + 5, pl.z0 + 11);                          // yard-side verge
    // bay markings on the apron
    const white = M(0xf1f5f9, { roughness: 0.9 }), yellow = M(0xfacc15, { roughness: 0.9 });
    (site.bays || []).forEach((b, i) => {
      box(b.x0 + 1, b.x1, 0.55, 0.62, b.z0 - 0.25, b.z0 + 0.25, white, scene, false, true);
      if (i === site.bays.length - 1) box(b.x0 + 1, b.x1, 0.55, 0.62, b.z1 - 0.25, b.z1 + 0.25, white, scene, false, true);
      box(b.x1 - 3, b.x1 - 2.4, 0.55, 0.62, b.z0 + 1, b.z1 - 1, yellow, scene, false, true);
    });
    // container spots: purple pads, one with a container on it
    (site.pads || []).forEach((p, i) => {
      box(p.cx - p.len / 2, p.cx + p.len / 2, 0.55, 0.62, p.cz - p.wid / 2, p.cz + p.wid / 2, M(0x7e3fb8, { transparent: true, opacity: 0.55 }), scene, false, true);
      if (i === 0) {
        const ct = M(0xffffff, { roughness: 0.6, map: ribbedBox() });
        box(p.cx - 19.5, p.cx + 19.5, 0.62, 9, p.cz - 4, p.cz + 4, ct, scene, true, true);
      }
    });
    function ribbedBox() { return ribbed('#4a86c9', 26); }

    // ---- perimeter fence (decoration) and trees --------------------------------------------------------
    const fenceMat = M(0x3f6b4f), panelMat = new THREE.MeshStandardMaterial({ color: C(0x7bb08a), roughness: 0.7, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false });
    function fenceRun(x0, z0, x1, z1, parent, mats) {
      const L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(L / 8)), alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
      const pm = mats ? mats.post : fenceMat, pn = mats ? mats.panel : panelMat, H = 7;
      const posts = []; for (let i = 0; i <= n; i++) posts.push([x0 + (x1 - x0) * i / n, H / 2, z0 + (z1 - z0) * i / n]);
      inst(new THREE.BoxGeometry(0.5, H, 0.5), pm, posts, parent);
      const pan = new THREE.Mesh(new THREE.BoxGeometry(alongX ? L : 0.12, H - 1.4, alongX ? 0.12 : L), pn);
      pan.position.set((x0 + x1) / 2, H / 2 - 0.2, (z0 + z1) / 2); pan.castShadow = false; add(pan, parent);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(alongX ? L : 0.3, 0.3, alongX ? 0.3 : L), pm); rail.position.set((x0 + x1) / 2, H, (z0 + z1) / 2); rail.castShadow = true; add(rail, parent);
      return { posts: pm, panel: pn };
    }
    {
      const g = new THREE.Group(); scene.add(g);
      const zz0 = pl.z0 + 4, zz1 = pl.z1 - 4, xr = pl.x1 - 4;
      fenceRun(pl.x0 + 4, zz0, xr, zz0, g); fenceRun(pl.x0 + 4, zz1, xr, zz1, g);
      const gt = site.gate || { z: 40, w: 26 };
      fenceRun(xr, zz0, xr, gt.z - gt.w / 2, g); fenceRun(xr, gt.z + gt.w / 2, xr, zz1, g);
      [gt.z - gt.w / 2, gt.z + gt.w / 2].forEach(z => box(xr - 0.9, xr + 0.9, 0, 9, z - 0.9, z + 0.9, M(0xfacc15), g));
    }
    (site.trees || []).forEach(t => {
      const g = new THREE.Group(), s = t[2]; g.position.set(t[0], 0, t[1]); g.scale.setScalar(s);
      mesh(new THREE.CylinderGeometry(0.9, 1.3, 7, 8), M(0x7a5638), g).position.y = 3.5;
      mesh(new THREE.IcosahedronGeometry(7, 1), M(0x5f9f58, { flatShading: true }), g).position.set(0, 12, 0);
      mesh(new THREE.IcosahedronGeometry(5, 1), M(0x7ab86a, { flatShading: true }), g).position.set(2.5, 17, 1);
      scene.add(g);
    });

    // ---- the building: floor, walls (yard-side wall cut down), existing-building stub ---------------------
    const T = 1.3, wallTex = ribbed('#e8ecf1', 40);
    const wallMat = M(0xffffff, { map: wallTex, roughness: 0.75 }), capMat = M(0xcdd4de);
    const ghostMat = () => M(0xdfe5ee, { transparent: true, opacity: 0.4, depthWrite: false });
    box(bld.x0, bld.x1, -0.3, 0.3, bld.z0, bld.z1, M(0xd3d8df, { roughness: 0.95 }), scene, false, true);
    const walls = new THREE.Group(); scene.add(walls);
    const CUT = 5;
    box(bld.x0, bld.x1, 0, CUT, bld.z0 - T, bld.z0, wallMat, walls);                      // yard side: cut away
    box(bld.x0, bld.x1, CUT, CUT + 0.4, bld.z0 - T - 0.2, bld.z0 + 0.2, capMat, walls);
    box(bld.x0, bld.x1, 0, bld.eave, bld.z1, bld.z1 + T, wallMat, walls);                  // back side
    box(bld.x0, bld.x1, bld.eave, bld.eave + 0.5, bld.z1 - 0.2, bld.z1 + T + 0.2, capMat, walls);
    box(bld.x0 - T, bld.x0, 0, bld.eave, bld.z0 - T, bld.z1 + T, wallMat, walls);          // far end (joins existing building)
    box(bld.x0 - T - 0.2, bld.x0 + 0.2, bld.eave, bld.eave + 0.5, bld.z0 - T, bld.z1 + T, capMat, walls);
    box(bld.x1, bld.x1 + T, 0, bld.eave, bld.z0 - T, bld.z1 + T, wallMat, walls);          // road end: the doors
    box(bld.x1 - 0.2, bld.x1 + T + 0.2, bld.eave, bld.eave + 0.5, bld.z0 - T, bld.z1 + T, capMat, walls);
    // existing building: ghosted outline only
    if (old) {
      const gm = ghostMat(); box(old.x0, old.x1, -0.3, 0.3, old.z0, old.z1, M(0xd8dde5, { transparent: true, opacity: 0.55 }), scene, false, true);
      box(old.x0, old.x1, 0, old.eave, old.z1, old.z1 + 0.6, gm, scene, false); box(old.x0, old.x1, 0, 5, old.z0 - 0.6, old.z0, gm, scene, false);
      box(old.x0 - 0.6, old.x0, 0, old.eave, old.z0, old.z1, gm, scene, false);
    }
    // ghost roof, shown only while the building is pulled apart
    const roofG = new THREE.Group(); scene.add(roofG);
    const roofMat = M(0x8fa3bd, { transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    {
      const w = bld.z1 - bld.z0 + 2 * T, len = bld.x1 - bld.x0 + 2 * T, th = 0.9;
      const rs = new THREE.Shape([[-w / 2, bld.eave], [0, bld.ridge], [w / 2, bld.eave], [w / 2, bld.eave - th], [0, bld.ridge - th], [-w / 2, bld.eave - th]].map(p => new THREE.Vector2(p[0], p[1])));
      const r = new THREE.Mesh(new THREE.ExtrudeGeometry(rs, { depth: len, bevelEnabled: false }), roofMat);
      r.rotation.y = Math.PI / 2; r.position.set(bld.x0 - T, -bld.eave, (bld.z0 + bld.z1) / 2); roofG.add(r); roofG.visible = false;
    }
    // steel tie-beams the access points hang from
    const steel = M(0x8a95a5, { roughness: 0.6, metalness: 0.4 });
    (site.beams || []).forEach(x => box(x - 0.4, x + 0.4, bld.eave - 1.2, bld.eave - 0.4, bld.z0, bld.z1, steel, walls));

    // ---- styleable layers ---------------------------------------------------------------------------
    // Each entry: { layer, mats:[{m, c, o}], state:'none'|'part'|'done', w } . paint() sets how it looks.
    const ents = [];
    const G = {}; LAYERS.forEach(l => { G[l.k] = new THREE.Group(); scene.add(G[l.k]); });
    const GHOST = C(0xa9b9cf);
    const track = (m) => ({ m, c: m.color.clone(), o: m.opacity, t: m.transparent });
    function entry(layer, mats, w, extra) { const e = Object.assign({ layer, mats: mats.map(track), state: 'none', w: w || 1 }, extra || {}); ents.push(e); return e; }
    function paint(e, dim) {
      const f = dim ? 0.16 : 1;
      e.mats.forEach(x => {
        const m = x.m;
        if (e.state === 'none') { m.color.copy(GHOST); m.transparent = true; m.opacity = 0.34 * f; m.depthWrite = false; if (m.emissive) m.emissive.setHex(0); }
        else { m.color.copy(x.c); m.transparent = x.t || f < 1; m.opacity = x.o * f; m.depthWrite = !m.transparent || x.o >= 0.95 && f === 1; if (m.emissive) m.emissive.setHex(e.state === 'part' ? 0x6b4300 : 0); }
        m.needsUpdate = false;
      });
      if (e.door) {
        e.door.outline.visible = e.state === 'none' || e.doorSt === 'none';
        e.door.hole.visible = e.doorSt !== 'none'; e.door.panel.visible = e.doorSt === 'done';
        e.door.hole.material.opacity = 0.92 * f; e.door.outline.material.opacity = 0.75 * f;
      }
      if (e.dot) { e.dot.visible = e.state !== 'none'; e.dot.material.color.copy(C(e.state === 'done' ? 0x2dd4bf : 0xfbbf24)); e.dot.material.opacity = f; e.dot.material.transparent = f < 1; }
    }

    // racking: posts, beams and pallet decks, one bay at a time
    const rackPost = M(0xf59a1f, { roughness: 0.5, metalness: 0.15 }), rackBeam = M(0xe0601a, { roughness: 0.5, metalness: 0.15 }), rackDeck = M(0xc4cbd4, { roughness: 0.7 });
    (site.racks || []).slice().sort((a, b) => b.x1 - a.x1 || a.z0 - b.z0).forEach(r => {
      const mp = rackPost.clone(), mb = rackBeam.clone(), md = rackDeck.clone(), g = new THREE.Group(); G.racking.add(g);
      const len = r.x1 - r.x0, n = Math.max(1, Math.round(len / 8.25)), bl = len / n, dz = r.z1 - r.z0, lv = [3, 7, 11];
      const posts = [], beams = [], decks = [];
      for (let i = 0; i <= n; i++) [r.z0 + 0.4, r.z1 - 0.4].forEach(z => posts.push([r.x0 + i * bl, r.h / 2, z]));
      for (let i = 0; i < n; i++) lv.forEach(y => { [r.z0 + 0.35, r.z1 - 0.35].forEach(z => beams.push([r.x0 + (i + 0.5) * bl, y, z])); decks.push([r.x0 + (i + 0.5) * bl, y + 0.35, (r.z0 + r.z1) / 2]); });
      inst(new THREE.BoxGeometry(0.6, r.h, 0.6), mp, posts, g);
      inst(new THREE.BoxGeometry(bl - 0.5, 0.55, 0.35), mb, beams, g);
      inst(new THREE.BoxGeometry(bl - 0.45, 0.16, dz - 0.9), md, decks, g);
      entry('racking', [mp, mb, md], len * dz);
    });
    // staging fences
    (site.fence || []).forEach(f => {
      const g = new THREE.Group(); G.fencing.add(g);
      const mp = fenceMat.clone(), mn = panelMat.clone(); mn.opacity = 0.55;
      fenceRun(f[0], f[1], f[2], f[3], g, { post: mp, panel: mn });
      entry('fencing', [mp, mn], Math.hypot(f[2] - f[0], f[3] - f[1]));
    });
    // road doors (the wall stays solid; a cut doorway shows dark, an installed door shows the roller panel)
    const rollerMat = M(0xaeb6c2, { roughness: 0.55, metalness: 0.3 }), frameMat = M(0x4b5563);
    (site.doors || []).forEach((d, i) => {
      const g = new THREE.Group(); G.doors.add(g); const x = d.x + T + 0.06;
      const hole = new THREE.Mesh(new THREE.PlaneGeometry(d.w, d.h), new THREE.MeshBasicMaterial({ color: C(0x1c2330), transparent: true, opacity: 0.92 }));
      hole.rotation.y = Math.PI / 2; hole.position.set(x, d.h / 2, d.z); g.add(hole);
      const out = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[0, 0], [d.w, 0], [d.w, d.h], [0, d.h]].map(p => new THREE.Vector3(x + 0.02, p[1], d.z - d.w / 2 + p[0]))), new THREE.LineBasicMaterial({ color: C(0x7b8ba3), transparent: true, opacity: 0.75 })); g.add(out);
      const panel = new THREE.Group(); g.add(panel);
      const pm = rollerMat.clone(); box(x, x + 0.5, 0.3, d.h - 0.2, d.z - d.w / 2 + 0.3, d.z + d.w / 2 - 0.3, pm, panel);
      for (let y = 1.8; y < d.h - 0.5; y += 1.7) box(x + 0.5, x + 0.62, y, y + 0.12, d.z - d.w / 2 + 0.3, d.z + d.w / 2 - 0.3, frameMat, panel);
      const fm = frameMat.clone(); box(x, x + 0.7, 0, d.h + 0.8, d.z - d.w / 2 - 0.5, d.z - d.w / 2 + 0.3, fm, panel); box(x, x + 0.7, 0, d.h + 0.8, d.z + d.w / 2 - 0.3, d.z + d.w / 2 + 0.5, fm, panel); box(x, x + 0.7, d.h - 0.2, d.h + 0.8, d.z - d.w / 2 - 0.5, d.z + d.w / 2 + 0.5, fm, panel);
      entry('doors', [pm, fm], 1, { door: { hole, outline: out, panel }, doorSt: 'none', i });
      // yellow bollards (always there) and a dock bumper
      [-1, 1].forEach(s => { const b = mesh(new THREE.CylinderGeometry(0.75, 0.75, 4, 12), M(0xfacc15), scene); b.position.set(d.x + T + 7, 2, d.z + s * (d.w / 2 + 1.7)); });
      box(d.x + T, d.x + T + 0.9, 3, 4.6, d.z - 3, d.z + 3, M(0x1f2937), scene);
    });
    // cameras
    const camBody = M(0xf3f6fa, { roughness: 0.4 }), camDark = M(0x1f2937, { roughness: 0.4 });
    (site.cams || []).forEach(c => {
      const g = new THREE.Group(); g.position.set(c[0], c[1], c[2]); G.cameras.add(g);
      const mb = camBody.clone(); const body = mesh(new THREE.BoxGeometry(2.6, 1.7, 4.2), mb, g); body.position.set(0, 0, 0);
      mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.6, 14), camDark, g).rotation.x = Math.PI / 2;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), new THREE.MeshBasicMaterial({ color: C(0x2dd4bf) })); dot.position.set(0, 0.2, 2.2); g.add(dot);
      const arm = mesh(new THREE.BoxGeometry(0.6, 2.6, 0.6), camDark, g); arm.position.set(0, 1.9, -1.2);
      g.lookAt(95, c[1] - 4, 44);
      entry('cameras', [mb], 1, { dot });
    });
    // access points, hung from the tie-beams
    const apBody = M(0xf3f6fa, { roughness: 0.4 });
    (site.aps || []).forEach(a => {
      const g = new THREE.Group(); g.position.set(a[0], a[1], a[2]); G.network.add(g);
      const mb = apBody.clone(); mesh(new THREE.CylinderGeometry(2.6, 2.9, 0.9, 24), mb, g);
      const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.2, 10), new THREE.MeshBasicMaterial({ color: C(0x2dd4bf) })); dot.position.y = -0.5; g.add(dot);
      const rod = mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.8, 6), steel, g); rod.position.y = 1.8;
      entry('network', [mb], 1, { dot });
    });

    // invisible volume for hover; grows while the building is pulled apart so the layers stay inside it
    const hit = new THREE.Mesh(new THREE.BoxGeometry(bld.x1 - bld.x0 + 4, 1, bld.z1 - bld.z0 + 4), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.position.set((bld.x0 + bld.x1) / 2, 0, (bld.z0 + bld.z1) / 2); scene.add(hit);

    // ---- labels: layer pills (click to focus) and place names -----------------------------------------
    const labels = [], pills = {};
    const anchors = { racking: [48, 26, 34], fencing: [158, 15, 24], doors: [193, 21, 44], cameras: [93, 24, 88], network: [118, 36, 62] };
    function mkLabel(html, cls, x, y, z, lift) { const d = document.createElement('div'); d.className = 'sl ' + cls; d.innerHTML = html; overlay.appendChild(d); const l = { d, p: new THREE.Vector3(x, y, z), lift: lift || 0 }; labels.push(l); return l; }
    LAYERS.forEach(L => {
      const a = anchors[L.k], l = mkLabel('', 'pill', a[0], a[1], a[2], L.k);
      l.d.dataset.k = L.k; l.d.onclick = ev => { ev.stopPropagation(); if (opts.onPick) opts.onPick(L.k); };
      pills[L.k] = l;
    });
    mkLabel('Existing building', 'dim', (old.x0 + old.x1) / 2, 12, (old.z0 + old.z1) / 2);
    mkLabel('6 loading bays', 'dim', 215, 2, 44);
    if (site.pads && site.pads[1]) mkLabel('Container spot', 'dim', site.pads[1].cx, 2, site.pads[1].cz);
    function pillHtml(L) {
      const col = L.p == null ? '#94a3b8' : L.p >= 1 ? '#16a34a' : L.p > 0 ? '#f59e0b' : '#94a3b8';
      return `<svg viewBox="0 0 24 24">${ICONS[L.k]}</svg>${L.label}<em>${pct(L.p)}</em><i style="background:${col}"></i>`;
    }

    // ---- state ------------------------------------------------------------------------------------
    let items = [], info = layerInfo([]), focus = null, dirty = true;
    function recolour() {
      info = layerInfo(items);
      info.forEach(L => {
        pills[L.k].d.innerHTML = pillHtml(L); pills[L.k].d.title = L.items.length ? '' : 'No item for this yet';
        const es = ents.filter(e => e.layer === L.k);
        if (L.k === 'doors') {
          es.forEach(e => {
            const re = new RegExp('door\\s*' + (e.i + 1) + '\\b', 'i');
            const cs = L.items.flatMap(i => i.checks || []).filter(c => re.test(c.label));
            if (cs.length) { const n = cs.filter(c => c.done).length; e.doorSt = n === cs.length ? 'done' : n ? 'cut' : 'none'; }
            else e.doorSt = L.p == null ? 'none' : L.p >= (e.i + 1) / es.length - 1e-9 ? 'done' : L.p > e.i / es.length ? 'cut' : 'none';
            e.state = e.doorSt === 'done' ? 'done' : e.doorSt === 'cut' ? 'part' : 'none';
          });
          return;
        }
        // weighted by size so a long fence run counts for more than a short one
        const tot = es.reduce((a, x) => a + x.w, 0); let acc = 0;
        es.forEach(e => {
          if (L.p == null) e.state = 'none';
          else { const done = L.p * tot; e.state = acc + e.w <= done + 1e-6 ? 'done' : acc < done ? 'part' : 'none'; }
          acc += e.w;
        });
      });
      Object.values(pills).forEach(l => l.d.classList.toggle('on', l.d.dataset.k === focus));
      dirty = true;
    }

    // ---- pulling the building apart ----------------------------------------------------------------
    const LIFT = { racking: 0, fencing: 14, doors: 0, cameras: 28, network: 46 };
    let e = 0, eT = 0;
    function applyExplode() {
      roofG.position.y = 78 * e; roofMat.opacity = 0.42 * e; roofG.visible = e > 0.02;
      LAYERS.forEach(l => { G[l.k].position.y = LIFT[l.k] * e; });
      ents.forEach(x => paint(x, focus && focus !== x.layer));
      hit.scale.y = 36 + 90 * e; hit.position.y = hit.scale.y / 2;
    }
    function setExplode(on) { eT = on ? 1 : 0; hint.style.opacity = on ? 0 : 1; dirty = true; }

    // ---- pointer ----------------------------------------------------------------------------------
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    let over = false, downAt = null;
    function pick(ev) {
      const r = renderer.domElement.getBoundingClientRect();
      ptr.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ptr, camera); return ray.intersectObject(hit).length > 0;
    }
    renderer.domElement.addEventListener('pointermove', ev => {
      if (ev.pointerType !== 'mouse' || ev.buttons || focus) return;
      const h = pick(ev); if (h !== over) { over = h; setExplode(h); renderer.domElement.style.cursor = h ? 'pointer' : 'grab'; }
    });
    renderer.domElement.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse' && !focus && over) { over = false; setExplode(false); } });
    renderer.domElement.addEventListener('pointerdown', ev => { downAt = [ev.clientX, ev.clientY]; });
    renderer.domElement.addEventListener('pointerup', ev => {
      if (ev.pointerType === 'mouse' || !downAt) return;
      if (Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) < 8) { const h = pick(ev); setExplode(h ? eT < 0.5 : false); }
    });

    // ---- loop -------------------------------------------------------------------------------------
    function resize() {
      const w = el.clientWidth || 600, h = el.clientHeight || 400;
      renderer.setSize(w, h, false); camera.aspect = w / h;
      camera.fov = w / h < 0.9 ? 60 : 27;                 // portrait: pull back so the whole building fits
      camera.updateProjectionMatrix(); dirty = true;
    }
    const ro = global.ResizeObserver ? new ResizeObserver(resize) : null; if (ro) ro.observe(el); else global.addEventListener('resize', resize);
    controls.addEventListener('change', () => { dirty = true; });
    let alive = true, fly = null;
    const v = new THREE.Vector3();
    function frame() {
      if (!alive) return;
      requestAnimationFrame(frame);
      if (fly) {
        const k = Math.min(1, (performance.now() - fly.t0) / 700), s = k * k * (3 - 2 * k);
        camera.position.lerpVectors(fly.p0, fly.p1, s); controls.target.lerpVectors(fly.a0, fly.a1, s); if (k >= 1) fly = null; dirty = true;
      }
      if (Math.abs(eT - e) > 0.002) { e += (eT - e) * 0.13; dirty = true; } else if (e !== eT) { e = eT; dirty = true; }
      controls.update();
      if (!dirty) return;
      dirty = false; applyExplode();
      renderer.render(scene, camera);
      const w = el.clientWidth, h = el.clientHeight;
      labels.forEach(l => {
        v.copy(l.p); if (l.lift) v.y += LIFT[l.lift] * e;
        v.project(camera);
        const show = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
        l.d.style.display = show ? '' : 'none';
        l.sx = (v.x + 1) / 2 * w; l.sy = (1 - v.y) / 2 * h; l.show = show;
      });
      declutter();
      labels.forEach(l => { l.d.style.left = l.sx + 'px'; l.d.style.top = l.sy + 'px'; });
    }
    // nudge overlapping labels apart on screen (pills first, so they keep their spot)
    function declutter() {
      const placed = [];
      labels.slice().sort((a, b) => (b.d.classList.contains('pill') ? 1 : 0) - (a.d.classList.contains('pill') ? 1 : 0)).forEach(l => {
        if (!l.show) return;
        const bw = l.d.offsetWidth || 120, bh = 30;
        l.sx = Math.max(bw / 2 + 4, Math.min(el.clientWidth - bw / 2 - 4, l.sx));
        for (let n = 0; n < 8; n++) {
          const hit2 = placed.find(p => Math.abs(p.sx - l.sx) < (p.bw + bw) / 2 + 4 && Math.abs(p.sy - l.sy) < bh);
          if (!hit2) break; l.sy = hit2.sy - bh - 2;
        }
        placed.push({ sx: l.sx, sy: l.sy, bw });
      });
    }
    resize(); recolour(); frame();

    return {
      setItems(list) { items = list || []; recolour(); },
      layers() { return info; },
      explode(on) { setExplode(on); },
      toggleExplode() { setExplode(eT < 0.5); return eT > 0.5; },
      isExploded() { return eT > 0.5; },
      snapshot() { applyExplode(); renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
      focus(k) { focus = k || null; if (focus) setExplode(true); else setExplode(over); recolour(); },
      reset() { focus = null; setExplode(false); recolour(); fly = { t0: performance.now(), p0: camera.position.clone(), p1: HOME.pos.clone(), a0: controls.target.clone(), a1: HOME.tgt.clone() }; dirty = true; },
      dispose() { alive = false; if (ro) ro.disconnect(); renderer.dispose(); el.innerHTML = ''; }
    };
  }
  function stub() { return { setItems() {}, layers() { return []; }, explode() {}, toggleExplode() { return false; }, isExploded() { return false; }, snapshot() { return ''; }, focus() {}, reset() {}, dispose() {} }; }

  global.BuildSite = { mount, LAYERS, ICONS, layerOf, frac, layerInfo, COL };
})(window);
