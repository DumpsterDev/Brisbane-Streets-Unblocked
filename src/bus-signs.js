import { SharedResourceCache } from './memory/cache.js';
import { MemoryBudgetError } from './memory/budget.js';
// Route displays and fleet numbers on the Brisbane buses (BusLab's Scania, assets/scania_bus.glb). Vehicle art only.
//
// tools/scania_livery.py blanked the printed destination display, the window route numbers and the "G 664" fleet
// numbers out of the bus texture and wrote assets/bus_signs.json: the place of each sign on the body (a few points in the
// bus's Exterior node frame, 4 mm proud of the paint). Here every bus gets two small overlay meshes on that node:
//   LED   the front destination display (route number + destination, a "via" line when there is one) and the route
//         number behind the side and rear windows: green dot-matrix LEDs on a dark panel, unlit, so they glow by night
//   fleet the fleet number, white on the blue (front, rear) and dark on the white band (both sides, twice)
// Their textures are small canvases drawn once per route / per fleet number and shared by every bus showing the same.
// Cost per bus: 2 extra draw calls, ~100 triangles.
//
// API (src/assets.js re-exports it, and registers it as src/bus-routes.js busDisplay.hook, so traffic buses show the
// route src/bus-routes.js applyRoute() gives them):
//   setBusDisplay(busMesh, route)   route = { num: '199', dest: 'West End', via: 'New Farm', fleet: 'BT 1234' } (the
//                                   object bus-routes.js pickRoute() returns; every field optional), or a string such
//                                   as '199 West End'. Missing fleet: the bus keeps the number it has. Returns true when
//                                   the bus has signs (a Scania); the procedural fallback bus has none (false).
//   busDisplayOf(busMesh)           what the bus shows now ({ num, dest, via, fleet }) or null
// A new bus shows DEFAULT_ROUTE (route 199, West End: the hijack HUD's route) or, for a CityGlider, route 60.
//
// The Brisbane Metro (src/metro/model.js) has its own set (assets/metro_signs.json, tools/metro/paint_metro.py: the
// display at the top of its windscreen, fleet numbers on the front and high on each section's sides), prepared under
// the key 'metro' and drawn in the Metro's style: white LEDs, the destination then the route ("UQ Lakes  M2"), white
// fleet numbers. Its signs ride on the bus's skeleton (each sign's section: the overlay meshes are skinned to it).
import * as THREE from '../vendor/three/three.module.js';
import { LITE } from './device.js';

export const DEFAULT_ROUTE = Object.freeze({ num: '199', dest: 'West End', via: 'New Farm', fleet: 'G 664' });
export const DEFAULT_GLIDER = Object.freeze({ num: '60', dest: 'West End', via: 'CityGlider', fleet: 'G 664' });
export const DEFAULT_METRO = Object.freeze({ num: 'M2', dest: 'UQ Lakes', via: '', fleet: '9026' });
const LED_ON = '#78c40e', LED_OFF = '#1b2112', PANEL = '#15161b';
const LED_STYLE = { metro: { on: '#eef3ff', off: '#191b21' } };
// canvas layouts (px): the slots keep each sign's own aspect (bus_signs.json w / h)
const LED_W = 512, LED_H = 160, SLOT = { front: [0, 0, 512, 91], side: [0, 96, 96, 63], rear: [112, 96, 90, 63] };
const FL_W = 256, FL_H = 256, FSLOT = { fleetW: [0, 0, 256, 90], fleetD: [0, 128, 256, 100] };
const LED_KINDS = new Set(['front', 'side', 'rear']);

let SIGNS = null;   // { led: BufferGeometry, fleet: BufferGeometry, node } in the Exterior node's frame
const SIGN_SETS = {};   // other models' sets by key ('metro')

/** assets/bus_signs.json -> the two overlay geometries (src/assets.js loadAssets calls this once). key: another model's
 *  set (the Metro's: 'metro'); a sign with a section (sec) gets skin attributes: bone 1 + sec, the Metro's rig */
export function prepBusSigns(json, key = 'scania') {
  if (key !== 'scania') { const S = json?.signs?.length ? prepSet(json) : null; SIGN_SETS[key] = S; return S; }
  if (!json?.signs?.length) return (SIGNS = null);
  return (SIGNS = prepSet(json));
}
function prepSet(json) {
  const build = (pred, slots, W, H) => {
    const pos = [], nrm = [], uv = [], idx = [], skin = [];
    for (const s of json.signs) {
      if (!pred(s.kind)) continue;
      const [sx, sy, sw, sh] = slots[s.kind], base = pos.length / 3, nu = s.nu, nv = s.nv;
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        const k = (j * (nu + 1) + i) * 3;
        pos.push(s.pos[k], s.pos[k + 1], s.pos[k + 2]); nrm.push(s.nrm[k], s.nrm[k + 1], s.nrm[k + 2]);
        if (s.sec != null) skin.push(1 + s.sec);
        uv.push((sx + sw * i / nu) / W, 1 - (sy + sh * j / nv) / H);   // (row 0 = the sign's top edge)
      }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const a = base + j * (nu + 1) + i, b = a + 1, c = a + nu + 2, d = a + nu + 1;
        idx.push(a, d, c, a, c, b);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (skin.length) {
      const n = skin.length, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) { si[i * 4] = skin[i]; sw[i * 4] = 1; }
      g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    }
    g.setIndex(idx); g.computeBoundingSphere();
    return g;
  };
  return { led: build(k => LED_KINDS.has(k), SLOT, LED_W, LED_H), fleet: build(k => !LED_KINDS.has(k), FSLOT, FL_W, FL_H),
    node: json.signs[0].node || 'Exterior', style: json.style || '' };
}

// ------------------------------------------------------------------ canvases
const canvas = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
};
let maskCv = null;
/** text -> a dot mask (cols x rows): drawn at dot resolution, squeezed to fit, thresholded */
function dots(text, cols, rows, bold) {
  maskCv ||= canvas(256, 64);
  const c = maskCv.getContext('2d', { willReadFrequently: true });
  c.clearRect(0, 0, 256, 64);
  c.fillStyle = '#fff'; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  const desc = /[gjpqy,]/.test(text);   // (descenders: smaller capitals, the baseline raised)
  const size = Math.round(rows * (desc ? 1.1 : 1.36));
  c.font = `${bold ? 'bold ' : ''}${size}px Arial, Helvetica, sans-serif`;
  const w = Math.min(cols, Math.ceil(c.measureText(text).width));
  const asc = desc ? Math.round(rows * 0.78) : rows;
  c.fillText(text, 0, asc, cols);
  const d = c.getImageData(0, 0, cols, rows).data, m = new Uint8Array(cols * rows);
  let used = 0;
  for (let i = 0; i < cols * rows; i++) if (d[i * 4 + 3] > 96) { m[i] = 1; used = Math.max(used, i % cols + 1); }
  return { m, cols, rows, width: Math.min(w, used || w) };
}
/** dot-matrix panel: items [{ text, col, row, cols, rows, bold, align }] in dot units */
function ledPanel(ctx, x, y, w, h, rows, items, style) {
  const L = LED_STYLE[style] || { on: LED_ON, off: LED_OFF };
  const p = h / rows, cols = Math.floor(w / p), ox = x + (w - cols * p) / 2;
  ctx.fillStyle = PANEL; ctx.fillRect(x, y, w, h);
  const lit = new Uint8Array(cols * rows);
  for (const it of items) {
    if (!it.text) continue;
    const t = dots(it.text, it.cols, it.rows, it.bold);
    const c0 = it.col + (it.align === 'center' ? Math.floor((it.cols - t.width) / 2) : it.align === 'right' ? it.cols - t.width : 0);
    for (let r = 0; r < t.rows; r++) for (let c = 0; c < t.cols; c++) {
      if (!t.m[r * t.cols + c]) continue;
      const R = it.row + r, C = c0 + c;
      if (R >= 0 && R < rows && C >= 0 && C < cols) lit[R * cols + C] = 1;
    }
  }
  const rad = p * 0.4;
  for (const on of [0, 1]) {
    ctx.fillStyle = on ? L.on : L.off; ctx.beginPath();
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (lit[r * cols + c] !== on) continue;
      const cx = ox + (c + 0.5) * p, cy = y + (r + 0.5) * p;
      ctx.moveTo(cx + rad, cy); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}
function ledCanvas(num, dest, via, style) {
  const cv = canvas(LED_W, LED_H), ctx = cv.getContext('2d');
  ctx.fillStyle = PANEL; ctx.fillRect(0, 0, LED_W, LED_H);
  if (style === 'metro') {   // the Metro's: the destination, then the route number at the right ("UQ Lakes  M2")
    const [fx, fy, fw, fh] = SLOT.front, rows = 18, cols = Math.floor(fw / (fh / rows));
    const n = num ? dots(num, 40, 14, true).width : 0;
    ledPanel(ctx, fx, fy, fw, fh, rows, [{ text: dest, col: 3, row: 2, cols: cols - n - 12, rows: 14, bold: true, align: 'center' },
      { text: num, col: cols - n - 4, row: 2, cols: n + 1, rows: 14, bold: true }], style);
    return cv;
  }
  // front: 22 rows; the route number on the left, the destination (and a "via" line) beside it
  const [fx, fy, fw, fh] = SLOT.front, rows = 22, cols = Math.floor(fw / (fh / rows));
  const n = num ? dots(num, 48, 18, true).width : 0;
  const x0 = n ? n + 5 : 2, dc = cols - x0 - 2;
  const items = [{ text: num, col: 2, row: 2, cols: 48, rows: 18, bold: true }];
  if (via) items.push({ text: dest, col: x0, row: 1, cols: dc, rows: 11, bold: true, align: 'center' },
    { text: via, col: x0, row: 13, cols: dc, rows: 9, bold: true, align: 'center' });
  else items.push({ text: dest, col: x0, row: 4, cols: dc, rows: 14, bold: true, align: 'center' });
  ledPanel(ctx, fx, fy, fw, fh, rows, items);
  for (const k of ['side', 'rear']) {   // the route number alone, behind the glass
    const [x, y, w, h] = SLOT[k], r = 12, c = Math.floor(w / (h / r));
    ledPanel(ctx, x, y, w, h, r, [{ text: num || '', col: 1, row: 1, cols: c - 2, rows: 10, bold: true, align: 'center' }]);
  }
  return cv;
}
function fleetCanvas(fleet, style) {
  const cv = canvas(FL_W, FL_H), ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, FL_W, FL_H); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const [k, col, bold] of [['fleetW', '#f4f5f6', true], ['fleetD', style === 'metro' ? '#f4f5f6' : '#111214', style === 'metro']]) {
    const [x, y, w, h] = FSLOT[k];
    ctx.font = `${bold ? 'bold ' : ''}${Math.round(h * 0.78)}px Arial, Helvetica, sans-serif`;
    ctx.fillStyle = col; ctx.fillText(fleet, x + w / 2, y + h * 0.54, w * 0.94);
  }
  return cv;
}
const texOf = cv => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
const CAP = LITE ? 16 : 48;
function disposeSign(m) {
  const image = m.map?.image;
  m.map?.dispose(); m.dispose();
  if (image && typeof image.getContext === 'function') image.width = image.height = 1;
}
// Account CPU canvas + RGBA GPU texture with mipmaps. Leases, never scene traversal, own shared signs.
const signBytes = (w, h) => Math.ceil(w * h * 4 * (1 + 4 / 3));
const ledMats = new SharedResourceCache({ maxEntries: CAP, limitBytes: CAP * signBytes(512, 160), dispose: disposeSign });
const fleetMats = new SharedResourceCache({ maxEntries: CAP, limitBytes: CAP * signBytes(256, 256), dispose: disposeSign });
export const busSignStats = () => ({ led: ledMats.entries.size, fleet: fleetMats.entries.size,
  textures: ledMats.entries.size + fleetMats.entries.size, destination: ledMats.stats(), numbers: fleetMats.stats() });
const ledMaterial = (num, dest, via, style) => ledMats.acquire(`${style ? style + '|' : ''}${num}|${dest}|${via}`, () =>
  new THREE.MeshBasicMaterial({ map: texOf(ledCanvas(num, dest, via, style)), side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), signBytes(512, 160));
const fleetMaterial = (fleet, style) => fleetMats.acquire((style ? style + '|' : '') + fleet, () =>
  new THREE.MeshStandardMaterial({ map: texOf(fleetCanvas(fleet, style)), alphaTest: 0.5, roughness: 0.45, metalness: 0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), signBytes(256, 256));
function displays(num, dest, via, fleet, style = '') {
  let led;
  try { led = ledMaterial(num, dest, via, style); return { led, fleet: fleetMaterial(fleet, style) }; }
  catch (e) { led?.release(); if (e instanceof MemoryBudgetError) return null; throw e; }
}

/** Puts the overlay signs on a freshly cloned Scania (its inner scene); glider: a CityGlider. key / skeleton: another
 *  model's set (prepBusSigns key) on that bus's group (inner), its signs skinned to the bus's skeleton (the Metro). */
export function attachBusSigns(g, inner, glider = false, key = 'scania', skeleton = null) {
  const S = key === 'scania' ? SIGNS : SIGN_SETS[key];
  if (!S) return false;
  const node = key === 'scania' ? inner.getObjectByName(S.node) : inner;
  if (!node) return false;
  const style = S.style || '';
  const leases = displays('', '', '', '', style); if (!leases) return false;
  const M = skeleton ? THREE.SkinnedMesh : THREE.Mesh;
  const led = new M(S.led, leases.led.value), fleet = new M(S.fleet, leases.fleet.value);
  led.name = 'bus_led_signs'; fleet.name = 'bus_fleet_numbers';
  for (const m of [led, fleet]) {
    m.castShadow = false; m.receiveShadow = false; node.add(m);
    if (skeleton) { m.bind(skeleton, new THREE.Matrix4()); m.boundingSphere = g.userData.metro?.body?.boundingSphere?.clone() || null; }
  }
  g.userData.busSigns = { led, fleet, leases, shown: null, released: false, style };
  setBusDisplay(g, style === 'metro' ? DEFAULT_METRO : glider ? DEFAULT_GLIDER : DEFAULT_ROUTE);
  return true;
}

function parse(route) {
  if (typeof route === 'string') { const m = /^\s*(\S+)\s+(.*)$/.exec(route) || [null, route, '']; return { num: m[1], dest: m[2] }; }
  return route || {};
}
/** Shows a route on a bus (see the API note at the top). */
export function setBusDisplay(mesh, route) {
  const s = mesh?.userData?.busSigns;
  if (!s || s.released) return false;
  const r = parse(route), cur = s.shown || {};
  const num = String(r.num ?? cur.num ?? ''), dest = String(r.dest ?? cur.dest ?? ''), via = r.via != null ? String(r.via) : (r.num != null ? '' : cur.via || '');
  const fleet = String(r.fleet ?? cur.fleet ?? DEFAULT_ROUTE.fleet);
  const leases = displays(num, dest, via && !/^city$/i.test(dest) ? (/^via\b/i.test(via) || /glider/i.test(via) ? via : 'via ' + via) : '', fleet, s.style || '');
  if (!leases) return false; // All entries pinned: keep the existing sign rather than allocate beyond the cap.
  s.led.material = leases.led.value; s.fleet.material = leases.fleet.value;
  s.leases.led.release(); s.leases.fleet.release(); s.leases = leases;
  s.shown = { num, dest, via, fleet };
  return true;
}
export const busDisplayOf = mesh => mesh?.userData?.busSigns?.shown || null;

/** A bus removed permanently: release its display bindings exactly once (shared cache entries remain valid). */
export function releaseBusSigns(mesh) {
  const s = mesh?.userData?.busSigns;
  if (!s || s.released) return;
  s.released = true; s.leases.led.release(); s.leases.fleet.release();
}
