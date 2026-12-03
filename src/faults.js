// The map-fault reporter (user request 2026-10-03: "a random tree in the middle of the street... pin exactly where the
// fault is, store it, prompt me for what's wrong").
//   K (or F8) pause, capture exactly what's on screen, pin the spot (raycast; click the picture to pin another pixel),
//             ask what's wrong (category, severity) -> saved to the project's faults/ folder by the recorder
//   Shift+K   the list: thumbnails, distance, Go there (player + the exact camera view), delete; pins on/off
// Where reports go: POST /api/faults on the game's own server (server.mjs), else the standalone recorder on
// http://127.0.0.1:8791 (node tools/faults/recorder.mjs), and always a copy in this browser's IndexedDB (sent later when
// a recorder answers; "Export all" in the list downloads them). tools/faults/README.md has the file format.
// For the coordinator (headless): __game.faults.list(), await __game.faults.goto('f0007'), __game.faults.shot(),
// __game.faults.release(); ?fault=f0007 in the URL starts the game straight into that view.
// Test-only: ?faultRecorder=<port> points the fallback at http://127.0.0.1:<port> instead of 8791; ?faultOwn=0 skips the
// game server's own /api/faults route (tools/faults/check_game.mjs: the "no recorder answers" case while server.mjs has it).
// Pins (open reports only) are OFF by default for players; the list's "pins in the world" box (or setPins(true)) shows them.
import * as THREE from '../vendor/three/three.module.js';
import { CONFIG } from './config.js';

export const CATEGORIES = ['Tree / prop in the road', 'Floating or broken object', 'Building', 'Road / footpath', 'Water', 'NPC / people',
  'Vehicle / traffic', 'Lighting / visuals', 'Other'];
const SEVERITIES = [['minor', 'Minor'], ['bad', 'Bad'], ['game-breaking', 'Game-breaking']];
const SEV_COLOR = { minor: '#f2c418', bad: '#ff8a1e', 'game-breaking': '#ff2a2a' };
const MAX_W = 1920, JPEG_Q = 0.85, THUMB_W = 240;
const DEFAULT_PORT = 8791;
const DB_NAME = 'brisvegas-faults', STORE = 'reports';
const r1 = v => Math.round(v * 10) / 10, r3 = v => Math.round(v * 1000) / 1000, r6 = v => Math.round(v * 1e6) / 1e6, r7 = v => Math.round(v * 1e7) / 1e7;
const DEG = 180 / Math.PI;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * G: window.__game (renderer, scene, camera, player, cam, W, world, pause/unpause, render, tick, teleport, ...)
 * ctx: { isStarted() } (the game's `started`), { bigMapOpen() }
 * -> { holdView(camera), drawMinimap(g, px, pz, scale), drawBigMap(g, X, Z), api }; also sets G.faults = api
 */
export function createFaults(G, ctx = {}) {
  if (!CONFIG.faultReporter) return null;      // public build: no reporter, no K / F8 (src/config.js)
  const isStarted = ctx.isStarted || (() => !!document.getElementById('title')?.classList.contains('hidden'));
  const qs = new URLSearchParams(location.search);
  const testPort = /^\d{4,5}$/.test(qs.get('faultRecorder') || '') ? +qs.get('faultRecorder') : null;
  let fallbackBase = `http://127.0.0.1:${testPort && testPort > 1023 && testPort < 65536 ? testPort : DEFAULT_PORT}`;
  let goodBase = null;                          // the recorder that answered last ('' = the game's own server)
  const ownRoute = qs.get('faultOwn') !== '0';    // (test-only: ?faultOwn=0 = never ask the game server itself)
  let pinsOn = false;                           // (off unless switched on in the list: 'faults.pins.v2'; the old key defaulted to on)
  try { pinsOn = localStorage.getItem('faults.pins.v2') === '1'; } catch { /* storage off */ }

  // ---------------------------------------------------------------- the DOM: button, toast, report box, list
  injectCss();
  const root = document.createElement('div'); root.id = 'fr-root';
  root.innerHTML = `
    <button id="fr-btn" class="hidden" title="Report a map fault: screenshot + pin + what's wrong (K). Shift+K: the list">Report fault (K)</button>
    <div id="fr-toast"></div>
    <div id="fr-modal" class="hidden" role="dialog" aria-label="Report a map fault"><div class="fr-card">
      <div class="fr-head"><b>Report a map fault</b><span class="fr-where"></span></div>
      <div class="fr-shotwrap"><div class="fr-shot"><img alt="what was on screen"><div class="fr-mark"></div></div></div>
      <div class="fr-pin"></div>
      <textarea maxlength="4000" rows="3" placeholder="What's wrong? e.g. a tree in the middle of the road, a bin floating in the air, a building missing its walls"></textarea>
      <div class="fr-row"><span class="fr-lbl">What is it</span><div class="fr-chips fr-cats"></div></div>
      <div class="fr-row"><span class="fr-lbl">How bad</span><div class="fr-chips fr-sevs"></div></div>
      <div class="fr-actions"><span class="fr-hint">Enter save · Shift+Enter new line · Esc cancel</span><button class="fr-cancel">Cancel</button><button class="fr-save">Save fault</button></div>
    </div></div>
    <div id="fr-list" class="hidden" role="dialog" aria-label="Map faults"><div class="fr-card fr-wide">
      <div class="fr-head"><b>Map faults</b><span class="fr-count"></span>
        <label class="fr-check"><input type="checkbox" class="fr-pins"> pins in the world</label>
        <button class="fr-refresh">Refresh</button><button class="fr-export" title="Download every report kept in this browser, pictures included (.json)">Export all</button><button class="fr-close">Close (Esc)</button></div>
      <div class="fr-src"></div>
      <div class="fr-rows"></div>
    </div></div>`;
  document.body.append(root);
  const $ = s => root.querySelector(s);
  const btn = $('#fr-btn'), toastEl = $('#fr-toast'), modal = $('#fr-modal'), list = $('#fr-list');
  const shotImg = $('.fr-shot img'), mark = $('.fr-mark'), pinLine = $('.fr-pin'), text = $('#fr-modal textarea');
  const cats = $('.fr-cats'), sevs = $('.fr-sevs');
  for (const c of CATEGORIES) { const b = document.createElement('button'); b.textContent = c; b.dataset.v = c; cats.append(b); }
  for (const [v, l] of SEVERITIES) { const b = document.createElement('button'); b.textContent = l; b.dataset.v = v; b.style.setProperty('--sev', SEV_COLOR[v]); sevs.append(b); }
  root.addEventListener('wheel', e => e.stopPropagation());          // (scrolling the list must not zoom the camera)
  root.addEventListener('contextmenu', e => e.stopPropagation());

  let toastT = 0;
  function toast(msg, secs = 2.5) {
    toastEl.textContent = msg; toastEl.classList.toggle('on', !!msg);
    clearTimeout(toastT); if (msg) toastT = setTimeout(() => toastEl.classList.remove('on'), secs * 1000);
  }
  // the button shows with the HUD (not on the title screen, not in photo mode)
  setInterval(() => {
    const hud = document.getElementById('hud');
    const on = isStarted() && hud && !hud.classList.contains('hidden') && hud.style.visibility !== 'hidden' && !modalOpen && !listOpen;
    btn.classList.toggle('hidden', !on);
  }, 400);
  btn.addEventListener('click', e => { e.stopPropagation(); openReport(); });

  // ---------------------------------------------------------------- keys: K / Shift+K (and F8 / Shift+F8); nothing reaches the game while open
  let modalOpen = false, listOpen = false;
  // K (or F8): report; Shift+K (Shift+F8): the list. Not with Ctrl / Alt / Meta (Ctrl+Alt+K is ambient occlusion)
  const isReportKey = e => (e.code === 'KeyK' || e.code === 'F8') && !e.ctrlKey && !e.altKey && !e.metaKey;
  const typingElsewhere = () => {
    if (G.npcAI?.typing) return true;              // (the T talk box)
    const ae = document.activeElement;
    return !!ae && ae !== document.body && !root.contains(ae) && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable);
  };
  function onKey(e) {
    if (modalOpen || listOpen) {
      e.stopImmediatePropagation();                 // (window capture: before main.js and the missions; typing still types)
      if (e.type !== 'keydown') return;
      if (modalOpen) {
        if (e.key === 'Escape') { e.preventDefault(); closeReport('esc'); } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); } else if (e.code === 'F8') e.preventDefault();
        else if (document.activeElement !== text && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1 && !(e.key === ' ' && document.activeElement?.tagName === 'BUTTON')) text.focus();   // (a letter always lands in the box)
      } else if (e.key === 'Escape' || (isReportKey(e) && e.shiftKey)) { e.preventDefault(); closeList(e.key === 'Escape' ? 'esc' : 'key'); }
      return;
    }
    if (e.type !== 'keydown' || !isReportKey(e) || typingElsewhere()) return;
    e.preventDefault(); e.stopImmediatePropagation();   // (the game never sees it; no 'k' typed into the box it opens)
    if (e.repeat || !isStarted()) return;
    if (e.shiftKey) openList(); else openReport();
  }
  for (const t of ['keydown', 'keyup', 'keypress']) addEventListener(t, onKey, true);
  const clearKeys = () => { for (const k in G.keys) G.keys[k] = false; };
  const lockPointer = () => { try { const p = G.renderer.domElement.requestPointerLock?.(); if (p?.catch) p.catch(() => {}); } catch { /* needs a gesture */ } };
  const gfxEl = () => document.getElementById('gfx');
  function pauseForUi() {
    const wasPaused = G.paused;
    G.pause(); clearKeys();
    const gx = gfxEl(); if (gx) gx.style.visibility = 'hidden';     // (the Esc menu would sit on top of the picture)
    if (document.pointerLockElement) document.exitPointerLock?.();
    return wasPaused;
  }
  function resumeFromUi(wasPaused, how) {
    const gx = gfxEl(); if (gx) gx.style.visibility = '';
    clearKeys();
    // Esc leaves it paused (the pointer can't be locked again from Esc: click the game, or Resume, to carry on)
    if (!wasPaused && how !== 'esc') { G.unpause(); lockPointer(); }
  }

  // ---------------------------------------------------------------- capture + the pin
  const raycaster = new THREE.Raycaster();
  const pins = new THREE.Group(); pins.name = 'FaultPins'; pins.visible = pinsOn;
  G.scene.add(pins);
  /** render now and read the canvas in the same task (no preserveDrawingBuffer needed) -> { url, w, h } */
  function grab() {
    const was = pins.visible; pins.visible = false;
    const cv = G.renderer.domElement;
    G.render();
    let url, w = cv.width, h = cv.height;
    if (w > MAX_W) {
      const c2 = document.createElement('canvas'); c2.width = MAX_W; c2.height = Math.round(h * MAX_W / w);
      c2.getContext('2d').drawImage(cv, 0, 0, c2.width, c2.height);
      url = c2.toDataURL('image/jpeg', JPEG_Q); w = c2.width; h = c2.height;
    } else url = cv.toDataURL('image/jpeg', JPEG_Q);
    pins.visible = was;
    return { url, w, h, canvas: [cv.width, cv.height] };
  }
  /** the camera as it is now: enough to put it back exactly (position + quaternion + fov), and in __game.photo terms */
  function viewOf(camera) {
    camera.updateMatrixWorld();
    const p = camera.position, q = camera.quaternion, d = camera.getWorldDirection(new THREE.Vector3());
    const yaw = (Math.atan2(d.x, -d.z) * DEG + 360) % 360, pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)) * DEG;
    const hfov = 2 * Math.atan(Math.tan(camera.fov / 2 / DEG) * camera.aspect) * DEG;
    return {
      x: r3(p.x), y: r3(p.y), z: r3(p.z), yaw: r3(yaw), pitch: r3(pitch), fov: r3(camera.fov), hfov: r3(hfov), aspect: r6(camera.aspect),
      quat: [r6(q.x), r6(q.y), r6(q.z), r6(q.w)], dir: [r6(d.x), r6(d.y), r6(d.z)],
      follow: { yaw: r6(G.cam.yaw), pitch: r6(G.cam.pitch), dist: r3(G.cam.dist) },   // (the game's follow camera)
      pov: !!G.pov?.state?.().active || !!hold?.pov,   // (taken in first person, main.js POV: the camera at your eyes - goto keeps your body out of it. Or K on a held first-person view: still those eyes)
      photo: [r3(p.x), r3(p.z), r3(yaw), r3(-pitch), r3(hfov), 0, r3(p.y)],             // (__game.photo(...these): the same view, no player)
    };
  }
  const playerParts = () => {
    const p = G.player, out = [];
    if (G.pHuman?.root) out.push(G.pHuman.root);
    if (p.driving?.mesh) out.push(p.driving.mesh);
    if (p.riding) out.push(p.riding.root || p.riding.mesh || p.riding.g);
    return out.filter(Boolean);
  };
  function rayOK(o) {
    if (!o.isMesh) return false;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    return ms.some(okMat);
  }
  const okMat = m => !!m && m.visible !== false && m.colorWrite !== false && m.blending !== THREE.AdditiveBlending && !(m.transparent && m.opacity < 0.1);
  /** every hit along the ray through (ndcX, ndcY) of `cam`, nearest first: visible meshes only (three's own raycast
   *  doesn't skip hidden ones), not the sky, the pins, glows or fully transparent things; skipPlayer: not you / your ride */
  function castRay(cam, ndcX, ndcY, skipPlayer) {
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), cam);
    raycaster.near = 0; raycaster.far = 4000;
    const skip = new Set([pins, G.sky, ...(skipPlayer ? playerParts() : [])]);
    const hits = [];
    const walk = o => {
      if (!o.visible || skip.has(o)) return;
      if (rayOK(o)) { try { o.raycast(raycaster, hits); } catch { /* an odd geometry */ } }
      for (let i = 0, ch = o.children; i < ch.length; i++) walk(ch[i]);
    };
    walk(G.scene);
    hits.sort((a, b) => a.distance - b.distance);
    return hits.filter(h => okMat(Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex ?? 0] : h.object.material));
  }
  let kitKeys = null, kitFor = null;          // material -> its name in the city's material kit (world.M): 'dc_leaves', 'f_look'...
  function kitKeyOf(m) {
    const M = G.world?.M;
    if (!M || !m) return '';
    if (kitFor !== M) { kitKeys = new Map(); for (const [k, v] of Object.entries(M)) if (v?.isMaterial && !kitKeys.has(v)) kitKeys.set(v, k); kitFor = M; }
    return kitKeys.get(m) || '';
  }
  const label = o => o.type + (o.name ? ` "${o.name}"` : '');
  function chainOf(o) { const out = []; for (let p = o; p && out.length < 12; p = p.parent) out.push(label(p)); return out; }
  /** primitive userData from the object and its parents (OSM ids, kinds, models), nothing heavy */
  function userDataOf(o) {
    const out = {};
    let n = 0;
    for (let p = o, depth = 0; p && depth < 6; p = p.parent, depth++) {
      for (const [k, v] of Object.entries(p.userData || {})) {
        if (n > 40 || k in out) continue;
        if (v == null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') { out[k] = typeof v === 'string' ? v.slice(0, 120) : v; n++; }
        else if (Array.isArray(v) && v.length <= 8 && v.every(x => typeof x !== 'object')) { out[k] = v; n++; }
        else if (k === 'vehicle' || k === 'busRoute') { try { out[k] = JSON.parse(JSON.stringify(v)); n++; } catch { /* not plain */ } }
      }
    }
    return out;
  }
  function vehicleOf(o) {
    for (let p = o; p; p = p.parent) {
      const u = p.userData || {};
      if (u.vehicle || (u.model && (u.len || u.wheels))) return { model: u.vehicle?.model || u.model || '', type: u.vehicle?.type || '', kind: u.vehicle?.kind || '', route: u.busRoute ? `${u.busRoute.num || ''} ${u.busRoute.dest || ''}`.trim() : undefined };
    }
    return null;
  }
  function guessKind(h) {
    if (h.vehicle) return 'vehicle';
    const s = [h.object.kitKey, h.object.name, h.object.material.name, ...h.object.chain].join(' ').toLowerCase();
    if (h.object.type === 'SkinnedMesh' || /human|person|ped\b|crowd|rider/.test(s)) return 'person';
    if (/leaf|leaves|tree|trunk|bark|palm|frond|shrub|hedge|lomandra|plant|canopy|foliage|grass/.test(s)) return 'tree / plant';
    if (/water|river|lagoon/.test(s)) return 'water';
    if (/(^|\W)f_|facade|window|roof|wall|crown|building|backdrop|shop|glass/.test(s)) return 'building';
    if (/road|asphalt|kerb|curb|foot|pave|paving|marking|ground|deck|bridge|tile|concrete|kgs|plaza|mall/.test(s)) return 'road / ground';
    return 'prop / other';
  }
  const _m4 = new THREE.Matrix4(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
  function describeHit(h) {
    const o = h.object, mat = Array.isArray(o.material) ? o.material[h.face?.materialIndex ?? 0] : o.material;
    const out = {
      x: r3(h.point.x), y: r3(h.point.y), z: r3(h.point.z), dist: r3(h.distance),
      object: {
        name: o.name || '', type: o.type, kitKey: kitKeyOf(mat),
        material: { name: mat?.name || '', type: mat?.type || '', color: mat?.color ? '#' + mat.color.getHexString() : null, map: mat?.map?.name || mat?.map?.image?.src?.split('/').pop()?.slice(0, 80) || null, transparent: !!mat?.transparent },
        chain: chainOf(o), userData: userDataOf(o), triangles: o.geometry?.index ? o.geometry.index.count / 3 : (o.geometry?.attributes?.position?.count || 0) / 3,
      },
    };
    if (h.face) { _v.copy(h.face.normal); if (h.instanceId != null && o.isInstancedMesh) { o.getMatrixAt(h.instanceId, _m4); _v.transformDirection(_m4); } _v.transformDirection(o.matrixWorld); out.normal = [r3(_v.x), r3(_v.y), r3(_v.z)]; }
    if (h.faceIndex != null) out.object.faceIndex = h.faceIndex;
    if (h.instanceId != null && o.isInstancedMesh) {
      o.getMatrixAt(h.instanceId, _m4); _m4.premultiply(o.matrixWorld); _v.setFromMatrixPosition(_m4);
      out.object.instanceId = h.instanceId; out.object.instanceAt = [r3(_v.x), r3(_v.y), r3(_v.z)]; out.object.instances = o.count;
    }
    if (h.batchId != null) out.object.batchId = h.batchId;
    const v = vehicleOf(o); if (v) out.vehicle = v;
    out.kindGuess = guessKind(out);
    return out;
  }
  /** the named objects nearest a point (distance to their bounds), and the nearest single instances of instanced props */
  function nearbyObjects(p, skipSet) {
    const named = [], inst = [];
    const sph = new THREE.Sphere(), box = new THREE.Box3();
    const walk = o => {
      if (!o.visible || skipSet.has(o)) return;
      if (o.isInstancedMesh && o.count > 0) {
        if (!o.boundingSphere) { try { o.computeBoundingSphere(); } catch { /* */ } }
        sph.copy(o.boundingSphere || new THREE.Sphere(new THREE.Vector3(), 1e9)).applyMatrix4(o.matrixWorld);
        if (sph.distanceToPoint(p) < 40) {
          let best = -1, bd = 12;
          for (let i = 0, n = Math.min(o.count, 30000); i < n; i++) { o.getMatrixAt(i, _m4); _v.setFromMatrixPosition(_m4).applyMatrix4(o.matrixWorld); const d = _v.distanceTo(p); if (d < bd) { bd = d; best = i; _v2.copy(_v); } }
          const m = Array.isArray(o.material) ? o.material[0] : o.material;
          if (best >= 0) inst.push({ name: o.name || '', kitKey: kitKeyOf(m), material: m?.name || (m?.color ? m.type + ' #' + m.color.getHexString() : m?.type || ''), geometry: o.geometry?.type || '', instanceId: best, dist: r1(bd), at: [r3(_v2.x), r3(_v2.y), r3(_v2.z)] });
        }
      } else if (o.name) {
        let d, rad = 0;
        if (o.geometry) {                            // (distance to its box: a big building's sphere would swallow the square in front)
          const g = o.geometry; if (!g.boundingBox) { try { g.computeBoundingBox(); } catch { /* */ } }
          if (g.boundingBox) { box.copy(g.boundingBox).applyMatrix4(o.matrixWorld); box.getBoundingSphere(sph); rad = sph.radius; d = box.distanceToPoint(p); _v2.copy(sph.center); }
        }
        if (d == null) { o.getWorldPosition(_v2); d = _v2.distanceTo(p); }
        if (rad < 300 && d < 200) named.push({ name: o.name, type: o.type, dist: r1(d), at: [r1(_v2.x), r1(_v2.y), r1(_v2.z)], radius: r1(rad) });
      }
      for (let i = 0, ch = o.children; i < ch.length; i++) walk(ch[i]);
    };
    walk(G.scene);
    named.sort((a, b) => a.dist - b.dist || a.radius - b.radius);
    inst.sort((a, b) => a.dist - b.dist);
    return { nearestNamed: named.slice(0, 5), nearestInstances: inst.slice(0, 6) };
  }
  // ---- the OSM data at a spot: surface, street (OSM way), building, OSM points (trees, benches...), lat/lon
  let bIndex = null;
  function buildingAt(x, z) {
    const W = G.W; if (!W?.buildings) return null;
    if (!bIndex) bIndex = W.buildings.map(b => { const r = b.poly?.[0] || []; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; } return [x0, z0, x1, z1]; });
    let inside = null, near = null, nd = 6;
    W.buildings.forEach((b, i) => {
      const bb = bIndex[i]; if (x < bb[0] - 6 || x > bb[2] + 6 || z < bb[1] - 6 || z > bb[3] + 6) return;
      const desc = { id: b.id, name: b.name || '', kind: b.kind || '', h: b.h, minh: b.minh || 0, part: !!b.part };
      if (W.pointInPolyHoles(b.poly, x, z)) { const a = (bb[2] - bb[0]) * (bb[3] - bb[1]); if (!inside || a < inside.a) inside = { ...desc, a }; return; }
      const ring = b.poly[0];
      for (let k = 0; k < ring.length; k++) {
        const A = ring[k], B = ring[(k + 1) % ring.length], dx = B[0] - A[0], dz = B[1] - A[1], L = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - A[0]) * dx + (z - A[1]) * dz) / L)), d = Math.hypot(A[0] + t * dx - x, A[1] + t * dz - z);
        if (d < nd) { nd = d; near = { ...desc, dist: r1(d) }; }
      }
    });
    if (inside) { delete inside.a; return { inside: true, ...inside }; }
    return near ? { inside: false, ...near } : null;
  }
  /** the nearest OSM road that has a name, within 150 m (the nearest road itself is often an unnamed lane or footway) */
  function namedStreet(x, z) {
    let best = '', bd = 150;
    for (const r of G.W?.roads || []) {
      if (!r.name || !r.pts?.length) continue;
      const pts = r.pts;
      for (let k = 0; k + 1 < pts.length; k++) {
        const A = pts[k], B = pts[k + 1];
        if (Math.min(A[0], B[0]) - bd > x || Math.max(A[0], B[0]) + bd < x || Math.min(A[1], B[1]) - bd > z || Math.max(A[1], B[1]) + bd < z) continue;
        const dx = B[0] - A[0], dz = B[1] - A[1], L = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - A[0]) * dx + (z - A[1]) * dz) / L));
        const d = Math.hypot(A[0] + t * dx - x, A[1] + t * dz - z);
        if (d < bd) { bd = d; best = r.name; }
      }
    }
    return best;
  }
  function worldAt(x, z) {
    const W = G.W; if (!W) return {};
    const out = {};
    try {
      const code = W.surfaceAt(x, z); out.surface = Object.keys(W.CODES || {}).find(k => W.CODES[k] === code) || String(code);
      const any = W.nearestRoad(x, z, 60, false), car = W.nearestRoad(x, z, 120, true);
      if (any) out.road = { osmWay: any.road.id, name: any.road.name || '', highway: any.road.hw, dist: r1(any.dist), layer: any.road.layer || 0 };
      if (car && car.road !== any?.road) out.carRoad = { osmWay: car.road.id, name: car.road.name || '', highway: car.road.hw, dist: r1(car.dist) };
      out.street = (car?.road.name) || (any?.road.name) || namedStreet(x, z) || '';
      out.place = W.placeName(x, z);
      const a = W.areaAt?.(x, z); if (a) out.area = a.label || a.name;
      const [lat, lon] = W.xzToLatLon(x, z); out.lat = r7(lat); out.lon = r7(lon);
      out.osm = `https://www.openstreetmap.org/?mlat=${out.lat}&mlon=${out.lon}#map=20/${out.lat}/${out.lon}`;
      const b = buildingAt(x, z); if (b) out.building = b;
      const pts = [];
      for (const p of W.points || []) { const d = Math.hypot(p.x - x, p.z - z); if (d < 15) pts.push({ kind: p.k, osmNode: p.id, dist: r1(d), x: r1(p.x), z: r1(p.z) }); }
      out.osmPoints = pts.sort((a, b) => a.dist - b.dist).slice(0, 8);
    } catch (err) { out.error = String(err?.message || err); }
    return out;
  }
  /** where the ray through screen point (u, v in 0..1) meets the world, and what's there. skipPlayer: through you and
   *  your ride (always for the centre; a click too when the view was first person - your body wasn't in the picture) */
  function pinAt(cam, u, v, source, skipPlayer = false) {
    const hits = castRay(cam, u * 2 - 1, -(v * 2 - 1), source === 'centre' || skipPlayer);
    const hit = hits[0] ? describeHit(hits[0]) : null;
    let p;
    if (hit) p = new THREE.Vector3(hit.x, hit.y, hit.z);
    else {                                        // (sky: where the ray comes down to the ground, else nowhere)
      const o = raycaster.ray.origin, d = raycaster.ray.direction;
      for (let t = 1; t < 600 && !p; t += 1) { _v.copy(o).addScaledVector(d, t); if (_v.y < (G.W?.groundY?.(_v.x, _v.z) ?? 0)) p = _v.clone(); }
    }
    const pin = { source, screen: { u: r6(u), v: r6(v) }, hit, hitsBehind: hits.slice(1, 4).map(h => ({ dist: r3(h.distance), object: label(h.object), kitKey: kitKeyOf(Array.isArray(h.object.material) ? h.object.material[0] : h.object.material) })) };
    if (p) {
      Object.assign(pin, { x: r3(p.x), y: r3(p.y), z: r3(p.z), onGround: !hit }, worldAt(p.x, p.z));
      Object.assign(pin, nearbyObjects(p, new Set([pins, G.sky])));
    } else {
      const P = G.player; Object.assign(pin, { x: r3(P.x), y: r3(P.y), z: r3(P.z), atPlayer: true }, worldAt(P.x, P.z));
    }
    return pin;
  }
  function playerNow() {
    const p = G.player, W = G.W;
    const mode = p.driving ? 'driving' : p.riding ? (p.riding.ebike ? 'riding an e-bike' : 'riding a scooter') : 'walking';
    const u = p.driving?.mesh?.userData;
    const vehicle = p.driving ? { type: p.driving.type || '', model: u?.vehicle?.model || u?.model || '', police: !!p.driving.police, speed: r1(Math.abs(p.driving.v || 0) * 3.6) + ' km/h' }
      : p.riding ? { type: p.riding.ebike ? 'e-bike' : 'scooter', speed: r1((p.riding.v || 0) * 3.6) + ' km/h' } : null;
    const out = { x: r3(p.x), y: r3(p.y), z: r3(p.z), heading: r6(p.heading), mode, vehicle, hp: Math.round(p.hp) };
    if (W) { try { const [lat, lon] = W.xzToLatLon(p.x, p.z); Object.assign(out, { lat: r7(lat), lon: r7(lon), place: W.placeName(p.x, p.z) }); } catch { /* */ } }
    return out;
  }
  function contextNow(wasPaused, shot) {
    const gm = G.gameMinutes, hh = Math.floor(gm / 60) % 24, mi = Math.floor(gm % 60);
    const clock = document.getElementById('clock')?.textContent || '';
    return {
      gameTime: `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`, gameMinutes: r1(gm), clock, weather: clock.split(' · ').slice(1).join(' · '),
      url: location.href, query: location.search, page: location.pathname,
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, canvas: shot?.canvas, image: shot ? [shot.w, shot.h] : null },
      gfx: { preset: G.gfx?.resolved?.name || G.gfx?.settings?.preset || null, dpr: G.gfx?.dpr ?? null, gtao: !!G.gfx?.resolved?.gtao, bloom: !!G.gfx?.resolved?.bloom },
      wanted: G.crime?.S?.wanted ?? 0, wasPaused: !!wasPaused, simTime: r3(G.time || 0),
      timestamp: new Date().toISOString(), localTime: new Date().toString(), userAgent: navigator.userAgent,
    };
  }

  // ---------------------------------------------------------------- the report box
  let draft = null;
  function openReport() {
    if (modalOpen || listOpen || !isStarted()) return;
    // (a held view - goto - is captured as it is on screen, then let go: released first, the shot of a view held from
    //  first person had your body drawn round the camera at its eyes, and was recorded as third person - viewOf .pov,
    //  povHid: a pin clicked on it landed on you)
    const heldPov = !!hold?.pov;
    const wasPaused = pauseForUi();
    let shot;
    try { shot = grab(); } catch (err) { releaseHold(); console.warn('fault capture failed', err); toast('Could not capture the screen: ' + err.message, 4); resumeFromUi(wasPaused, 'key'); return; }
    const cam = G.camera.clone();                  // (frozen: a click on the picture casts from exactly this view)
    cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
    const view = viewOf(G.camera);
    releaseHold();
    draft = { clientId: 'c' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), shot, cam, view, player: playerNow(), povHid: !!G.pov?.state?.().bodyHidden || heldPov,
      context: contextNow(wasPaused, shot), wasPaused, category: null, severity: 'bad', centre: null, pin: null, pinBusy: null };
    shotImg.src = shot.url;
    text.value = '';
    for (const b of cats.children) b.classList.remove('on');
    for (const b of sevs.children) b.classList.toggle('on', b.dataset.v === draft.severity);
    const pl = draft.player;
    $('.fr-where').textContent = [pl.place, draft.context.clock.split(' · ')[0], pl.mode + (pl.vehicle?.model ? ` (${pl.vehicle.model})` : '')].filter(Boolean).join(' · ');
    setMark(0.5, 0.5);
    pinLine.textContent = 'Pinning the centre of the view…  Click the picture to pin the exact spot.';
    modal.classList.remove('hidden'); modalOpen = true;
    text.focus(); setTimeout(() => { if (modalOpen && document.activeElement !== text) text.focus(); }, 0);
    // the centre pick after the box is up (a city-wide raycast can take a moment)
    const d = draft;
    d.pinBusy = new Promise(res => setTimeout(() => {
      try { d.centre = pinAt(d.cam, 0.5, 0.5, 'centre'); if (!d.pin) d.pin = d.centre; } catch (err) { console.warn('fault pin failed', err); }
      if (draft === d && d.pin === d.centre) showPin(d.pin);
      res();
    }, 30));
  }
  function setMark(u, v) { mark.style.left = (u * 100) + '%'; mark.style.top = (v * 100) + '%'; }
  function showPin(p) {
    if (!p) { pinLine.textContent = 'No pin (nothing under that point).'; return; }
    const h = p.hit, what = h ? `${h.kindGuess}${h.object.kitKey ? ` (${h.object.kitKey})` : h.object.name ? ` (${h.object.name})` : ''} · ${r1(h.dist)} m away` : p.atPlayer ? 'nothing there: pinned where you stand' : 'the sky: pinned where that line meets the ground';
    pinLine.textContent = `Pinned (${p.source === 'click' ? 'your click' : 'centre of view'}): ${what} · ${[p.street, p.place].filter((s, i, a) => s && a.indexOf(s) === i).join(' · ')}   — click the picture to move the pin`;
  }
  shotImg.addEventListener('click', e => {
    if (!draft) return;
    const r = shotImg.getBoundingClientRect();
    const u = THREE.MathUtils.clamp((e.clientX - r.left) / r.width, 0, 1), v = THREE.MathUtils.clamp((e.clientY - r.top) / r.height, 0, 1);
    setMark(u, v); pinLine.textContent = 'Pinning that spot…';
    const d = draft;
    d.pinBusy = (d.pinBusy || Promise.resolve()).then(() => new Promise(res => setTimeout(() => {
      try { d.pin = pinAt(d.cam, u, v, 'click', d.povHid); } catch (err) { console.warn('fault pin failed', err); }
      if (draft === d) showPin(d.pin);
      res();
    }, 0)));
    text.focus();
  });
  cats.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !draft) return; draft.category = draft.category === b.dataset.v ? null : b.dataset.v; for (const x of cats.children) x.classList.toggle('on', x.dataset.v === draft.category); text.focus(); });
  sevs.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !draft) return; draft.severity = b.dataset.v; for (const x of sevs.children) x.classList.toggle('on', x === b); text.focus(); });
  $('.fr-cancel').addEventListener('click', () => closeReport('button'));
  $('.fr-save').addEventListener('click', () => save());
  function closeReport(how) {
    if (!modalOpen) return;
    modalOpen = false; modal.classList.add('hidden');
    const d = draft; draft = null;
    shotImg.removeAttribute('src');
    resumeFromUi(d?.wasPaused, how);
    if (how === 'esc') toast('Report cancelled. Click the game (or Resume) to carry on.', 2.5);
  }
  async function save() {
    const d = draft;
    if (!d || d.saving) return;
    d.saving = true;
    const description = text.value.trim();
    closeReport('save');
    toast('Saving the fault…', 20);
    try { await d.pinBusy; } catch { /* the pin stays empty */ }
    const pin = d.pin || d.centre;
    const report = {
      clientId: d.clientId, description, category: d.category || 'Other', severity: d.severity,
      place: pin?.place || d.player.place || '', street: pin?.street || '',
      player: d.player, camera: d.view, pin, centre: d.pin !== d.centre ? d.centre : undefined, context: d.context,
    };
    // a dev view may add its own fields (G.faultExtras(pin, centre) -> { key: value }); never one the report already has
    try {
      const extra = typeof G.faultExtras === 'function' ? G.faultExtras(pin, d.pin !== d.centre ? d.centre : null) : null;
      if (extra) for (const k of Object.keys(extra)) if (!(k in report) && extra[k] !== undefined) report[k] = extra[k];
    } catch (err) { console.warn('fault extras failed', err); }
    const local = { clientId: d.clientId, report, image: d.shot.url, thumb: await thumbOf(d.shot.url), savedAt: new Date().toISOString(), synced: false, serverId: null, n: null, deleted: false };
    await idb.put(local);
    upsertItem(itemFromLocal(local));
    const r = await send('POST', '/api/faults', { image: d.shot.url, report }, 15000);
    if (r.ok) {
      Object.assign(local, { synced: true, serverId: r.data.id, n: r.data.n });
      await idb.put(local);
      upsertItem(itemFromLocal(local));
      toast(`Fault #${r.data.n} saved`, 2.5);
      syncPending();                              // (anything kept from a time the recorder wasn't running)
    } else if (r.offline) toast('Fault kept in this browser only: no recorder is running.\nIt is sent when one is (or Shift+K, Export all).', 6);
    else toast(`The recorder refused it (${r.status}: ${r.error || 'error'}). Kept in this browser.`, 6);
    lastSave = { ok: !!r.ok, id: r.data?.id || null, n: r.data?.n || null, clientId: d.clientId, offline: !!r.offline, status: r.status || null };
    rebuildPins();
    return lastSave;
  }
  let lastSave = null;
  function thumbOf(url) {
    return new Promise(res => {
      const im = new Image();
      im.onload = () => { try { const c = document.createElement('canvas'); c.width = THUMB_W; c.height = Math.round(im.height * THUMB_W / im.width); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.7)); } catch { res(null); } };
      im.onerror = () => res(null); im.src = url;
    });
  }

  // ---------------------------------------------------------------- talking to the recorder (own server first, then :8791)
  /** -> { ok, data, base } | { ok: false, status, error } (a recorder said no) | { ok: false, offline: true } */
  async function send(method, p, body = null, timeout = 5000) {
    const order = ownRoute ? ['', fallbackBase] : [fallbackBase];
    const bases = goodBase != null ? [goodBase, ...order.filter(b => b !== goodBase)] : order;
    for (const base of bases) {
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeout);
      try {
        const r = await fetch(base + p, { method, signal: ac.signal, cache: 'no-store', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
        let j = null; try { j = await r.json(); } catch { /* not the recorder */ }
        if (!j?.recorder) continue;                 // (the game server without the route: 404 from its file server)
        goodBase = base;
        return r.ok ? { ok: true, data: j, base } : { ok: false, status: r.status, error: j.error, base };
      } catch { /* not running / refused / timed out */ } finally { clearTimeout(t); }
    }
    return { ok: false, offline: true };
  }
  const imageUrl = id => goodBase === '' || goodBase == null ? `/faults/${id}.jpg` : `${goodBase}/api/faults/${id}.jpg`;
  let syncing = null;
  /** sends every report this browser kept while no recorder answered (the recorder drops repeats by clientId) */
  function syncPending() {
    if (syncing) return syncing;
    syncing = (async () => {
      let sent = 0;
      for (const l of await idb.all()) {
        if (l.synced || l.deleted || !l.image) continue;
        const r = await send('POST', '/api/faults', { image: l.image, report: l.report }, 15000);
        if (!r.ok) { if (r.offline) break; continue; }
        Object.assign(l, { synced: true, serverId: r.data.id, n: r.data.n }); await idb.put(l); upsertItem(itemFromLocal(l)); sent++;
      }
      if (sent) { toast(`${sent} kept fault${sent > 1 ? 's' : ''} sent to the recorder`, 3); rebuildPins(); }
      return sent;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  // ---------------------------------------------------------------- IndexedDB: a copy of every report in this browser
  const idb = (() => {
    const mem = new Map();                         // (when IndexedDB is unavailable: at least for this session)
    let dbp = null;
    const open = () => dbp ||= new Promise((res, rej) => {
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(STORE)) rq.result.createObjectStore(STORE, { keyPath: 'clientId' }); };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); rq.onblocked = () => rej(new Error('blocked'));
    });
    const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const tx = db.transaction(STORE, mode), st = tx.objectStore(STORE), rq = fn(st); tx.oncomplete = () => res(rq?.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); };
    return {
      async put(rec) { mem.set(rec.clientId, rec); try { await run('readwrite', st => st.put(rec)); } catch (err) { console.warn('faults: IndexedDB put failed (kept in memory)', err); } },
      async all() { try { const a = await run('readonly', st => st.getAll()); for (const r of a || []) mem.set(r.clientId, r); } catch { /* memory only */ } return [...mem.values()]; },
    };
  })();

  // ---------------------------------------------------------------- the reports we know of (recorder + this browser), pins
  const items = new Map();                          // key: clientId || id
  function itemFromServer(f) {
    return { key: f.clientId || f.id, id: f.id, n: f.n, clientId: f.clientId, status: f.status || 'open', severity: f.severity, category: f.category, description: f.description || '',
      pin: f.pin, player: f.player, camera: f.camera, context: f.context, street: f.street || f.pin?.street || '', place: f.place || f.pin?.place || '', created: f.created, local: false, thumb: null, record: f };
  }
  function itemFromLocal(l) {
    const r = l.report;
    return { key: l.clientId, id: l.serverId, n: l.n, clientId: l.clientId, status: l.deleted ? 'deleted' : 'open', severity: r.severity, category: r.category, description: r.description || '',
      pin: r.pin, player: r.player, camera: r.camera, context: r.context, street: r.street, place: r.place, created: l.savedAt, local: !l.synced, thumb: l.thumb, record: { ...r, id: l.serverId, n: l.n } };
  }
  function upsertItem(it) {
    const old = items.get(it.key) || (it.id ? [...items.values()].find(x => x.id === it.id) : null);
    if (old) { if (!it.thumb) it.thumb = old.thumb; items.delete(old.key); }
    items.set(it.key, it);
  }
  let source = { kind: 'unknown' };
  /** the recorder's list (the truth for what it has) + this browser's copies (pictures for the list; the unsent ones) */
  async function refresh() {
    const [r, locals] = await Promise.all([send('GET', '/api/faults?status=all', null, 4000), idb.all()]);
    if (r.ok) {                                     // (the recorder's list is the truth: a copy it no longer has isn't shown, but stays in Export all)
      const thumbs = new Map(locals.map(l => [l.clientId, l.thumb]));
      items.clear();
      for (const f of r.data.faults || []) { const it = itemFromServer(f); it.thumb = thumbs.get(f.clientId) || null; items.set(it.key, it); }
      for (const l of locals) if (!l.synced && !l.deleted && !items.has(l.clientId)) upsertItem(itemFromLocal(l));
    } else for (const l of locals) if (!l.synced || !items.has(l.clientId)) upsertItem(itemFromLocal(l));
    source = r.ok ? { kind: 'recorder', base: r.base } : { kind: 'offline' };
    rebuildPins();
    return source;
  }
  let liveCache = [];
  const live = () => [...items.values()].filter(it => it.status !== 'deleted' && Number.isFinite(it.pin?.x));
  const headMats = {}, stickMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const headGeo = new THREE.SphereGeometry(0.22, 14, 10), stickGeo = new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6).translate(0, 0.75, 0);
  function rebuildPins() {
    for (const c of [...pins.children]) pins.remove(c);
    liveCache = live().filter(it => it.status !== 'fixed' && it.status !== 'deleted');   // (only faults still open show in the world / on the maps)
    for (const it of liveCache) {
      const col = SEV_COLOR[it.severity] || SEV_COLOR.minor;
      const m = headMats[col] ||= new THREE.MeshBasicMaterial({ color: col, fog: false });
      const g = new THREE.Group(); g.name = 'FaultPin ' + (it.id || it.clientId);
      const head = new THREE.Mesh(headGeo, m); head.position.y = 1.6;
      const st = new THREE.Mesh(stickGeo, it.status === 'fixed' ? headMats['#3c3'] ||= new THREE.MeshBasicMaterial({ color: '#3c3', fog: false }) : stickMat);
      g.add(st, head); g.position.set(it.pin.x, it.pin.y, it.pin.z);
      g.userData.fault = it.id || it.clientId;
      for (const o of [g, st, head]) { o.castShadow = false; o.receiveShadow = false; }
      pins.add(g);
    }
    pins.visible = pinsOn;
  }
  function setPins(on) { pinsOn = !!on; pins.visible = pinsOn; try { localStorage.setItem('faults.pins.v2', pinsOn ? '1' : '0'); } catch { /* */ } $('.fr-pins').checked = pinsOn; }

  // ---------------------------------------------------------------- the list (Shift+K)
  let listWasPaused = false;
  async function openList() {
    if (modalOpen || listOpen) return;
    releaseHold();
    listWasPaused = pauseForUi();
    list.classList.remove('hidden'); listOpen = true;
    $('.fr-pins').checked = pinsOn;
    $('.fr-rows').innerHTML = '<div class="fr-empty">Loading…</div>';
    await syncPending();
    await refresh();
    renderList();
  }
  function closeList(how) {
    if (!listOpen) return;
    listOpen = false; list.classList.add('hidden');
    resumeFromUi(listWasPaused, how);
  }
  function renderList() {
    const all = live(), P = G.player;
    all.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')) || (b.n || 0) - (a.n || 0));   // (newest first)
    const open = all.filter(i => i.status === 'open').length, kept = all.filter(i => i.local).length;
    $('.fr-count').textContent = `${all.length} reported · ${open} open${kept ? ` · ${kept} only in this browser` : ''}`;
    $('.fr-src').textContent = source.kind === 'recorder' ? `Saved by the recorder at ${source.base === '' ? 'this game server' : source.base} into the project's faults/ folder.`
      : 'No recorder is answering: reports are kept in this browser until one runs (node tools/faults/recorder.mjs). Export all keeps a copy.';
    const rows = $('.fr-rows');
    if (!all.length) { rows.innerHTML = '<div class="fr-empty">No faults yet. Press K where something looks wrong.</div>'; return; }
    rows.innerHTML = all.map(it => {
      const d = Math.round(Math.hypot(it.pin.x - P.x, it.pin.z - P.z));
      const img = it.thumb || (it.id ? imageUrl(it.id) : '');
      return `<div class="fr-item" data-key="${esc(it.key)}">
        <img class="fr-thumb" ${img ? `src="${esc(img)}"` : ''} alt="" loading="lazy">
        <div class="fr-info"><div class="fr-t"><b>${it.n ? '#' + it.n : 'not sent yet'}</b> · ${esc(it.category)} · <span class="fr-sev" style="color:${SEV_COLOR[it.severity] || '#fff'}">${esc(it.severity)}</span>${it.status !== 'open' ? ` · <i>${esc(it.status)}</i>` : ''}${it.local ? ' · <i>only in this browser</i>' : ''}</div>
          <div class="fr-d">${esc(it.description || '(no description)')}</div>
          <div class="fr-m">${esc([it.street, it.place].filter((s, i, a) => s && a.indexOf(s) === i).join(' · '))} · ${d} m from you${it.id ? ' · ' + esc(it.id) : ''}</div></div>
        <div class="fr-acts"><button class="fr-go">Go there</button><button class="fr-del">Delete</button></div></div>`;
    }).join('');
    for (const im of rows.querySelectorAll('img.fr-thumb')) im.addEventListener('error', () => { const k = im.closest('.fr-item').dataset.key, it = items.get(k); if (it?.id && !im.dataset.retry) { im.dataset.retry = 1; im.src = `${fallbackBase}/api/faults/${it.id}.jpg`; } else im.style.visibility = 'hidden'; }, { once: false });
  }
  list.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('fr-close')) return closeList('button');
    if (b.classList.contains('fr-refresh')) { await syncPending(); await refresh(); return renderList(); }
    if (b.classList.contains('fr-export')) return exportAll();
    const row = b.closest('.fr-item'), it = row && items.get(row.dataset.key);
    if (!it) return;
    if (b.classList.contains('fr-go')) {
      closeList('button');
      try { await goto(it, { time: false }); toast(`Fault ${it.n ? '#' + it.n : ''}: ${it.description.slice(0, 70)}`, 3); } catch (err) { toast('Could not go there: ' + err.message, 3); }
      return;
    }
    if (b.classList.contains('fr-del')) {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Sure?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Delete'; } }, 3000); return; }
      await remove(it);
      renderList();
    }
  });
  $('.fr-pins').addEventListener('change', e => setPins(e.target.checked));
  /** marks a report deleted (the recorder keeps the line and the picture; the list and the pins drop it) */
  async function remove(it) {
    if (it.id) { const r = await send('POST', `/api/faults/${it.id}`, { status: 'deleted' }); if (!r.ok && !it.local) { toast(r.offline ? 'No recorder is running: could not delete it there.' : `The recorder said no (${r.status})`, 3); return false; } }
    if (it.clientId) { const l = (await idb.all()).find(x => x.clientId === it.clientId); if (l) { l.deleted = true; await idb.put(l); } }
    it.status = 'deleted'; rebuildPins();
    return true;
  }
  async function exportData() {
    const a = await idb.all();
    return { kind: 'brisvegas-faults', version: 1, exported: new Date().toISOString(), page: location.href,
      note: 'Reports kept in this browser (pictures as data URLs). node tools/faults/list.mjs --import <this file> adds them to faults/.',
      reports: a.map(l => ({ clientId: l.clientId, savedAt: l.savedAt, synced: l.synced, serverId: l.serverId, n: l.n, deleted: !!l.deleted, report: l.report, image: l.image })) };
  }
  async function exportAll() {
    const data = await exportData();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `brisvegas-faults-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`Exported ${data.reports.length} report${data.reports.length === 1 ? '' : 's'}`, 2.5);
  }

  // ---------------------------------------------------------------- Go there: the player back, the camera held exactly
  let hold = null;
  function holdView(camera) {
    if (!hold) return false;
    camera.position.copy(hold.pos); camera.quaternion.copy(hold.quat);
    if (camera.fov !== hold.fov) { camera.fov = hold.fov; camera.updateProjectionMatrix(); }
    return true;
  }
  function releaseHold() {
    if (!hold) return false;
    const c = G.camera, h = hold; hold = null;
    G.cam.x = h.pos.x; G.cam.y = h.pos.y; G.cam.z = h.pos.z;     // (the follow camera carries on from here)
    if (h.pov) G.cam.snap = true;   // (but not out of your head: a view held from first person - the follow camera cuts back)
    if (c.fov !== h.prevFov) { c.fov = h.prevFov; c.updateProjectionMatrix(); }
    return true;
  }
  // any input of yours hands the camera back to the game
  addEventListener('keydown', e => { if (hold && !modalOpen && !listOpen && !isReportKey(e) && !/^(Shift|Control|Alt|Meta)/.test(e.code)) releaseHold(); });
  addEventListener('mousemove', e => { if (hold && document.pointerLockElement && (e.movementX || e.movementY)) releaseHold(); });
  addEventListener('wheel', () => { if (hold && !modalOpen && !listOpen) releaseHold(); });
  G.renderer.domElement.addEventListener('mousedown', () => { if (hold) releaseHold(); });

  async function find(ref) {
    if (ref && typeof ref === 'object') return ref.record ? ref : itemFromServer(ref);
    const id = String(ref).replace(/^#/, '');
    const look = () => [...items.values()].find(x => x.id === id || x.clientId === id || (x.n != null && String(x.n) === id));
    let it = look();
    if (it) return it;
    await refresh(); it = look();
    if (it) return it;
    const r = await send('GET', `/api/faults/${encodeURIComponent(id)}`, null, 4000);
    if (r.ok && r.data.fault) { it = itemFromServer(r.data.fault); upsertItem(it); return it; }
    const l = (await idb.all()).find(x => x.serverId === id || x.clientId === id);
    return l ? itemFromLocal(l) : null;
  }
  /** player + the exact camera view of a report; opts.time: the game clock too (default on); settle: ticks after */
  async function goto(ref, { time = true, settle = 1 } = {}) {
    const it = await find(ref);
    if (!it) throw new Error(`no fault ${ref}`);
    const p = it.player || {}, c = it.camera;
    if (G.player.driving) G.crime?.exitCar?.(true);
    releaseHold();
    const px = Number.isFinite(p.x) ? p.x : it.pin.x, pz = Number.isFinite(p.z) ? p.z : it.pin.z;
    G.teleport(px, pz, Number.isFinite(p.heading) ? p.heading : G.player.heading, Number.isFinite(p.y) ? p.y : null);   // (p.y: up on a deck)
    // (a first-person view's pitch can look further up than the follow camera may, -0.35: main.js POV. Kept, it put the
    //  follow camera under you after the release)
    if (c?.follow) { G.cam.yaw = c.follow.yaw; G.cam.pitch = c.pov ? Math.max(-0.35, c.follow.pitch) : c.follow.pitch; G.cam.dist = c.follow.dist; }
    if (time && Number.isFinite(it.context?.gameMinutes)) G.gameMinutes = it.context.gameMinutes;
    if (c?.quat) hold = { pos: new THREE.Vector3(c.x, c.y, c.z), quat: new THREE.Quaternion(...c.quat).normalize(), fov: c.fov, prevFov: G.camera.fov, id: it.id || it.clientId, pov: !!c.pov };
    if (settle > 0) G.tick(settle);
    const cam = G.camera;
    const out = { id: it.id, n: it.n, description: it.description, category: it.category, severity: it.severity, street: it.street, place: it.place,
      player: { x: r3(G.player.x), y: r3(G.player.y), z: r3(G.player.z), moved: r3(Math.hypot(G.player.x - px, G.player.z - pz)) }, held: !!hold };
    if (c?.quat) out.view = { posError: r6(cam.position.distanceTo(_v.set(c.x, c.y, c.z))), angleError: r6(cam.quaternion.angleTo(new THREE.Quaternion(...c.quat).normalize()) * DEG), fov: cam.fov, aspectNow: r6(cam.aspect), aspectThen: c.aspect };
    return out;
  }

  // ---------------------------------------------------------------- maps
  function drawMinimap(g, px, pz, s, c = 110) {   // (c: the round map's centre / radius in canvas px - 110 small, 220 enlarged on a phone: main.js)
    if (!pinsOn || !liveCache.length) return;
    const lim = c - 6;
    for (let i = 0; i < liveCache.length; i++) {
      const it = liveCache[i], dx = (it.pin.x - px) * s, dz = (it.pin.z - pz) * s;
      if (dx * dx + dz * dz > lim * lim) continue;
      const x = c + dx, y = c + dz;
      g.fillStyle = SEV_COLOR[it.severity] || '#fff'; g.strokeStyle = '#222'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - 3.5, y - 6); g.arc(x, y - 7.5, 3.6, Math.PI * 0.85, Math.PI * 2.15); g.closePath(); g.fill(); g.stroke();
    }
  }
  function drawBigMap(g, X, Z) {
    if (!pinsOn || !liveCache.length) return;
    g.save();
    g.font = 'bold 11px Arial'; g.textAlign = 'center';
    for (const it of liveCache) {                 // (open reports only, as the world and the minimap)
      const x = X(it.pin.x), y = Z(it.pin.z);
      g.fillStyle = SEV_COLOR[it.severity] || '#fff'; g.strokeStyle = '#222'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - 5, y - 9); g.arc(x, y - 11, 5.2, Math.PI * 0.85, Math.PI * 2.15); g.closePath(); g.fill(); g.stroke();
      if (it.n) { g.lineWidth = 3; g.strokeStyle = '#fff'; g.strokeText('#' + it.n, x, y - 19); g.fillStyle = '#222'; g.fillText('#' + it.n, x, y - 19); }
    }
    g.restore();
  }

  // ---------------------------------------------------------------- the API, ?fault=<id>, first sync
  const api = {
    report: openReport, openList, closeList: () => closeList('api'),
    /** the reports the game knows of (recorder + this browser), as plain records */
    async list({ all = false } = {}) { await refresh(); return [...items.values()].filter(i => all || i.status !== 'deleted').map(i => ({ id: i.id, n: i.n, status: i.status, severity: i.severity, category: i.category, description: i.description, street: i.street, place: i.place, pin: i.pin && { x: i.pin.x, y: i.pin.y, z: i.pin.z }, local: i.local })); },
    async get(id) { const it = await find(id); return it?.record || null; },
    goto, release: releaseHold, get holding() { return hold ? hold.id : null; },
    /** the held view was taken in first person: main.js renderNow leaves your body out of it (the camera is at your eyes) */
    get holdingPov() { return !!hold?.pov; },
    /** a JPEG data URL of the view right now (render + read in one go), as K captures it */
    shot: () => grab().url,
    /** what's under a screen point (u, v in 0..1) of the current view, as a report would pin it */
    pick: (u = 0.5, v = 0.5) => { const c = G.camera.clone(); c.updateMatrixWorld(true); return pinAt(c, u, v, u === 0.5 && v === 0.5 ? 'centre' : 'click', !!G.pov?.state?.().bodyHidden || !!hold?.pov); },
    sync: syncPending, refresh, exportData, setPins, get pinsOn() { return pinsOn; },
    setRecorder(port) { if (Number.isInteger(port) && port > 1023 && port < 65536) { fallbackBase = `http://127.0.0.1:${port}`; goodBase = null; } return fallbackBase; },
    get recorder() { return { own: goodBase === '', base: goodBase, fallback: fallbackBase }; },
    get lastSave() { return lastSave; }, get open() { return modalOpen ? 'report' : listOpen ? 'list' : null; },
    _debug: { get draft() { return draft; }, save, closeReport, items },
  };
  G.faults = api;
  // pins for the reports already made, once the city is up; then anything kept from an offline session goes out
  (async () => {
    for (let i = 0; i < 2400 && !(G.W && G.world); i++) await sleep(500);
    try { await refresh(); await syncPending(); } catch (err) { console.warn('faults: first refresh failed', err); }
  })();
  const want = qs.get('fault');
  if (want && /^[\w#-]{1,80}$/.test(want)) (async () => {
    const sb = document.getElementById('startBtn');
    for (let i = 0; i < 2400 && !(sb && !sb.disabled && G.W && G.world); i++) await sleep(250);
    if (!isStarted()) G.start();
    await sleep(50);
    try { const r = await goto(want); toast(`Fault ${r.n ? '#' + r.n : want}: ${String(r.description || '').slice(0, 80)}`, 4); api.loaded = r; } catch (err) { toast(`Fault ${want}: ${err.message}`, 4); api.loaded = { error: err.message }; }
  })();
  return { holdView, drawMinimap, drawBigMap, api };
}

function injectCss() {
  if (document.getElementById('fr-css')) return;
  const st = document.createElement('style'); st.id = 'fr-css';
  st.textContent = `
#fr-root { font-family: "Segoe UI", Arial, sans-serif; color: #fff; }
#fr-root button { margin: 0; padding: 6px 12px; font-size: 13px; font-weight: 700; border: 1px solid rgba(255,255,255,.25); border-radius: 8px; background: rgba(255,255,255,.08); color: #fff; cursor: pointer; }
#fr-root button:hover { background: rgba(255,255,255,.18); }
#fr-btn { position: fixed; top: 18px; right: 250px; z-index: 45; padding: 4px 9px !important; font-size: 11px !important; opacity: .55; background: rgba(0,0,0,.45) !important; }
#fr-btn:hover { opacity: 1; }
#fr-toast { position: fixed; left: 50%; top: 24%; transform: translateX(-50%); z-index: 80; padding: 10px 18px; border-radius: 10px; background: rgba(0,0,0,.72);
  font-size: 18px; font-weight: 700; color: #f2c418; text-align: center; white-space: pre-line; pointer-events: none; opacity: 0; transition: opacity .35s; }
#fr-toast.on { opacity: 1; }
#fr-modal, #fr-list { position: fixed; inset: 0; z-index: 70; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.55); }
#fr-root .fr-card { width: min(1180px, 96vw); max-height: 96vh; overflow: auto; padding: 14px 16px; border-radius: 12px; background: rgba(18,22,28,.97); border: 1px solid rgba(255,255,255,.15); box-shadow: 0 12px 50px rgba(0,0,0,.6); text-align: left; }
#fr-root .fr-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; font-size: 18px; }
#fr-root .fr-head .fr-where, #fr-root .fr-head .fr-count { font-size: 13px; opacity: .7; flex: 1; }
#fr-root .fr-shotwrap { text-align: center; }
#fr-root .fr-shot { position: relative; display: inline-block; line-height: 0; cursor: crosshair; }
#fr-root .fr-shot img { max-width: 100%; max-height: 56vh; border-radius: 6px; border: 1px solid rgba(255,255,255,.2); }
#fr-root .fr-mark { position: absolute; width: 26px; height: 26px; margin: -13px 0 0 -13px; border: 3px solid #ff2a2a; border-radius: 50%; box-shadow: 0 0 0 2px #fff, 0 0 10px #000; pointer-events: none; }
#fr-root .fr-mark::after { content: ""; position: absolute; left: 50%; top: 50%; width: 4px; height: 4px; margin: -2px; border-radius: 50%; background: #ff2a2a; }
#fr-root .fr-pin { margin: 6px 0 8px; font-size: 12.5px; opacity: .8; min-height: 1.2em; }
#fr-root textarea { width: 100%; padding: 8px 10px; font: 15px/1.35 "Segoe UI", Arial, sans-serif; color: #fff; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.3); border-radius: 8px; resize: vertical; }
#fr-root textarea:focus { outline: 2px solid #f2c418; }
#fr-root .fr-row { display: flex; align-items: flex-start; gap: 10px; margin-top: 8px; }
#fr-root .fr-lbl { min-width: 74px; padding-top: 5px; font-size: 12px; opacity: .7; }
#fr-root .fr-chips { display: flex; flex-wrap: wrap; gap: 6px; }
#fr-root .fr-chips button { padding: 4px 10px; font-size: 12.5px; font-weight: 600; border-radius: 14px; }
#fr-root .fr-chips button.on { background: #f2c418; color: #111; border-color: #f2c418; }
#fr-root .fr-sevs button.on { background: var(--sev); border-color: var(--sev); color: #111; }
#fr-root .fr-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 12px; }
#fr-root .fr-hint { flex: 1; font-size: 12px; opacity: .6; }
#fr-root .fr-save { background: #2ecc40 !important; color: #111 !important; border-color: #2ecc40 !important; }
#fr-root .fr-check { font-size: 13px; display: flex; align-items: center; gap: 5px; cursor: pointer; }
#fr-root .fr-src { font-size: 12px; opacity: .65; margin-bottom: 8px; }
#fr-root .fr-rows { display: flex; flex-direction: column; gap: 6px; }
#fr-root .fr-item { display: flex; gap: 12px; align-items: center; padding: 6px; border-radius: 8px; background: rgba(255,255,255,.05); }
#fr-root .fr-thumb { width: 150px; height: 84px; object-fit: cover; border-radius: 5px; background: #222; flex: none; }
#fr-root .fr-info { flex: 1; min-width: 0; font-size: 13px; }
#fr-root .fr-d { margin: 2px 0; font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
#fr-root .fr-m { opacity: .65; font-size: 12px; }
#fr-root .fr-acts { display: flex; flex-direction: column; gap: 6px; }
#fr-root .fr-go { background: #2f7de1 !important; border-color: #2f7de1 !important; }
#fr-root .fr-empty { padding: 30px; text-align: center; opacity: .7; }
`;
  document.head.append(st);
}
