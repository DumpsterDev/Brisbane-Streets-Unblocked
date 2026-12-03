// The construction fence round the edge of play, drawn and made solid (the plan: src/osm/boundary_plan.js, W.boundary).
//
//   const BF = buildBoundary({ W, G, DK, col, scene })      (src/osm/index.js, after the decks)
//   BF.focus(x, z)        each frame with the camera: per-tile culling, the small props and the shadows only near
//   BF.update(t, dt)      the amber lamps blink
//   BF.night              0..1, set through world.nightGlow (main.js updateDayNight: lit * k): the lamps glow brighter
//   BF.stats              { panels, deckPanels, roadPanels, fenceLen, signs, barriers, cones, lamps, colliders, tiles, draws }
//
// What it looks like (the user's reference photo, 2026-10-05): Australian temporary construction fencing - galvanised
// 2.4 x 2.1 m welded-mesh panels on concrete feet with couplers - a big yellow ROAD CLOSED sign on every closed street,
// the white DANGER / CONSTRUCTION SITE / UNAUTHORISED PERSONS KEEP OUT sign and the blue PPE sign along the runs,
// orange / white water-filled barriers in front of the road closures with flashing amber lamps (emissive only, no
// lights), cones at their ends and yellow barrier blocks behind. Generic safety signs: no logo, no brand.
//
// Draws: per 400 m tile one BatchedMesh (frames, feet, barriers, cones) and an InstancedMesh each for the mesh, the signs
// and the lamps: 4 draws a tile; tiles further
// than DRAW m from the camera are hidden, the feet / cones / lamps beyond NEAR, and only tiles within SHADOW cast shadows.
// Solid: Collision polygons along every fence line (0.3 m thick, 2.3 m tall) and round every water barrier; the fences
// across the elevated decks are deck colliders (o.deck) at deck height. People, traffic and riders never get there
// anyway: src/osm/data.js playable() is false behind the fence and roadnet.js ends the lanes in front of it.
import * as THREE from '../../vendor/three/three.module.js';
import { BOUNDARY, deckClosuresOf } from './boundary_plan.js';
import { onVeloRamp } from './veloramp.js';

const PW = BOUNDARY.panel, PH = 2.1;           // nominal panel width / mesh height
const TILE = 400, DRAW = 450, NEAR = 130, SHADOW = 110;
const SIGNS = { road: 0, danger: 1, ppe: 2 };
const SIGN_SIZE = [[1.05, 1.25], [0.62, 0.62], [0.92, 0.62]];   // w, h (m)

// ------------------------------------------------------------------ textures
function canvas(w, h) {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return null;
}
/** the welded mesh: one 0.3 x 0.3 m tile, 4 verticals and 2 horizontals, alpha = wire */
function meshTexture() {
  const c = canvas(64, 64); if (!c) return null;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 64, 64);
  g.fillStyle = '#d9dcdf';
  for (let k = 0; k < 4; k++) g.fillRect(k * 16, 0, 2, 64);
  for (let k = 0; k < 2; k++) g.fillRect(0, k * 32, 64, 2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
/** the sign atlas: 4 cells of 512 x 512 - ROAD CLOSED, DANGER, PPE, the plain grey back */
function signTexture() {
  const c = canvas(2048, 512); if (!c) return null;
  const g = c.getContext('2d');
  const F = (w, s) => `${w} ${s}px "Arial Black", "Segoe UI Black", Arial, sans-serif`;
  const cell = (k, dw, dh, paint) => {      // paint a dw x dh design, squeezed into cell k
    g.save(); g.translate(k * 512, 0); g.scale(512 / dw, 512 / dh); paint(dw, dh); g.restore();
  };
  const fit = (text, font, size, maxW) => { let s = size; g.font = font(s); while (g.measureText(text).width > maxW && s > 8) { s -= 2; g.font = font(s); } return s; };
  // ROAD CLOSED: yellow, a black border, two lines of black capitals (portrait, 1.05 x 1.25 m)
  cell(0, 420, 500, (w, h) => {
    g.fillStyle = '#f2c200'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#141414'; g.lineWidth = 14; g.strokeRect(20, 20, w - 40, h - 40);
    g.fillStyle = '#141414'; g.textAlign = 'center'; g.textBaseline = 'middle';
    fit('CLOSED', s => F('900', s), 150, w - 80);
    g.fillText('ROAD', w / 2, h * 0.33); g.fillText('CLOSED', w / 2, h * 0.66);
  });
  // DANGER: white, the red oval on a black band, CONSTRUCTION SITE, UNAUTHORISED PERSONS KEEP OUT
  cell(1, 500, 500, (w, h) => {
    g.fillStyle = '#f7f7f4'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#141414'; g.fillRect(14, 14, w - 28, 150);
    g.fillStyle = '#e01b22'; g.beginPath(); g.ellipse(w / 2, 89, 205, 62, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#f7f7f4'; g.lineWidth = 8; g.beginPath(); g.ellipse(w / 2, 89, 190, 52, 0, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#f7f7f4'; g.textAlign = 'center'; g.textBaseline = 'middle';
    fit('DANGER', s => F('900', s), 76, 330); g.fillText('DANGER', w / 2, 92);
    g.fillStyle = '#141414';
    fit('CONSTRUCTION', s => F('900', s), 66, w - 60); g.fillText('CONSTRUCTION', w / 2, 238);
    fit('SITE', s => F('900', s), 66, w - 60); g.fillText('SITE', w / 2, 312);
    fit('UNAUTHORISED PERSONS', s => F('bold', s), 34, w - 50); g.fillText('UNAUTHORISED PERSONS', w / 2, 392);
    g.fillText('KEEP OUT', w / 2, 438);
    g.strokeStyle = '#141414'; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
  });
  // PPE: white, THIS PROTECTIVE EQUIPMENT, four blue mandatory circles (hard hat, hi-vis vest, boots, glasses: plain
  // pictograms), MUST BE WORN IN THIS AREA (landscape, 0.92 x 0.62 m)
  cell(2, 600, 404, (w, h) => {
    g.fillStyle = '#f7f7f4'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#1b3f95'; g.lineWidth = 8; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = '#141414'; g.textAlign = 'center'; g.textBaseline = 'middle';
    fit('THIS PROTECTIVE EQUIPMENT', s => F('900', s), 40, w - 50); g.fillText('THIS PROTECTIVE EQUIPMENT', w / 2, 52);
    const R = 52, cy = 168;
    for (let k = 0; k < 4; k++) {
      const cx = w / 2 + (k - 1.5) * 128;
      g.fillStyle = '#1b5fc0'; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ffffff'; g.strokeStyle = '#ffffff'; g.lineWidth = 7;
      if (k === 0) { g.beginPath(); g.arc(cx, cy + 10, 30, Math.PI, 0); g.fill(); g.fillRect(cx - 40, cy + 8, 80, 10); }                 // hard hat
      else if (k === 1) { g.fillRect(cx - 24, cy - 26, 48, 56); g.fillStyle = '#1b5fc0'; g.fillRect(cx - 6, cy - 26, 12, 30); g.fillStyle = '#ffffff'; g.fillRect(cx - 24, cy + 4, 48, 6); }   // vest
      else if (k === 2) { g.fillRect(cx - 22, cy - 28, 22, 44); g.fillRect(cx - 22, cy + 6, 50, 18); }                                     // boot
      else { g.beginPath(); g.arc(cx - 17, cy, 14, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(cx + 17, cy, 14, 0, Math.PI * 2); g.stroke(); g.fillRect(cx - 4, cy - 3, 8, 6); }   // glasses
    }
    g.fillStyle = '#141414';
    fit('MUST BE WORN', s => F('900', s), 58, w - 60); g.fillText('MUST BE WORN', w / 2, 278);
    fit('IN THIS AREA', s => F('900', s), 58, w - 60); g.fillText('IN THIS AREA', w / 2, 344);
  });
  // the back: galvanised grey
  g.fillStyle = '#9a9c9e'; g.fillRect(1536, 0, 512, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// ------------------------------------------------------------------ geometry
const col3 = (g, rgb) => {
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[3 * i] = rgb[0]; a[3 * i + 1] = rgb[1]; a[3 * i + 2] = rgb[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};
function merge(list) {
  let nv = 0, ni = 0;
  for (const g of list) { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
  const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), C = new Float32Array(nv * 3), U = new Float32Array(nv * 2), I = new Uint32Array(ni);
  let ov = 0, oi = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    P.set(g.attributes.position.array, ov * 3); N.set(g.attributes.normal.array, ov * 3);
    if (g.attributes.color) C.set(g.attributes.color.array, ov * 3); else C.fill(1, ov * 3, (ov + n) * 3);
    if (g.attributes.uv) U.set(g.attributes.uv.array, ov * 2);
    if (g.index) for (let k = 0; k < g.index.count; k++) I[oi++] = g.index.array[k] + ov;
    else for (let k = 0; k < n; k++) I[oi++] = k + ov;
    ov += n;
  }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.BufferAttribute(P, 3)); m.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  m.setAttribute('color', new THREE.BufferAttribute(C, 3)); m.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  m.setIndex(new THREE.BufferAttribute(I, 1));
  return m;
}
const box = (w, h, d, x, y, z, rgb) => col3(new THREE.BoxGeometry(w, h, d).translate(x, y, z), rgb);
const GALV = [0.74, 0.76, 0.78], CONC = [0.56, 0.55, 0.53], CLAMP = [0.62, 0.63, 0.64];
/** one panel's frame (local x 0..PW along the fence, y up, z = into play): posts, rails and the couplers at x = 0 */
function frameGeometry() {
  const T = 0.034, y0 = 0.16, y1 = y0 + PH;
  return merge([
    box(T, PH, T, 0.03, (y0 + y1) / 2, 0, GALV), box(T, PH, T, PW - 0.03, (y0 + y1) / 2, 0, GALV),   // posts
    box(PW, T, T, PW / 2, y1 - 0.02, 0, GALV), box(PW, T, T, PW / 2, y0 + 0.02, 0, GALV),               // top / bottom rails
    box(0.012, PH - 0.05, 0.012, PW / 2, (y0 + y1) / 2, 0, GALV),                                         // the middle stay
    box(0.09, 0.07, 0.07, 0, y1 - 0.3, 0, CLAMP), box(0.09, 0.07, 0.07, 0, y0 + 0.35, 0, CLAMP),         // couplers
  ]);
}
/** the mesh infill: one quad (two faces), uv in 0.3 m tiles */
function meshGeometry() {
  const y0 = 0.18, y1 = 0.16 + PH - 0.03, g = new THREE.PlaneGeometry(PW - 0.06, y1 - y0).translate(PW / 2, (y0 + y1) / 2, 0);
  const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (PW - 0.06) / 0.3, uv.getY(i) * (y1 - y0) / 0.3);
  return g;
}
/** a concrete-filled foot under each joint, the two posts' holes in it */
function footGeometry() { return merge([box(0.62, 0.13, 0.22, 0, 0.065, 0, CONC), box(0.5, 0.04, 0.16, 0, 0.145, 0, [0.5, 0.49, 0.47])]); }
/** sign: a unit quad facing +z (front: atlas cell aCell) and its back (uv.x 2..3: the grey cell) */
function signGeometry() {
  const f = new THREE.PlaneGeometry(1, 1), b = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI).translate(0, 0, -0.012);
  const u = b.attributes.uv; for (let i = 0; i < u.count; i++) u.setX(i, 2 + u.getX(i));
  return merge([f, b]);
}
/** water-filled barrier, 1.2 m long, 0.9 m high (local x along it), tapered, with its fill-cap and fork pockets */
function barrierGeometry() {
  const L = 1.2, g = new THREE.BufferGeometry(), P = [], I = [];
  // a prism of a 6-point profile (z, y) extruded along x
  const prof = [[-0.24, 0], [0.24, 0], [0.22, 0.22], [0.13, 0.84], [-0.13, 0.84], [-0.22, 0.22]];
  const n = prof.length;
  for (const x of [-L / 2, L / 2]) for (const [z, y] of prof) P.push(x, y, z);
  for (let k = 0; k < n; k++) { const a = k, b = (k + 1) % n; I.push(a, b, n + b, a, n + b, n + a); }   // sides
  for (let k = 1; k < n - 1; k++) { I.push(0, k + 1, k); I.push(n, n + k, n + k + 1); }                // ends
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I);
  const ng = g.toNonIndexed(); ng.computeVertexNormals(); ng.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(ng.attributes.position.count * 2), 2));
  col3(ng, [1, 1, 1]);
  const cap = box(0.16, 0.05, 0.16, 0.3, 0.865, 0, [0.95, 0.95, 0.95]);
  const top = box(L - 0.1, 0.06, 0.2, 0, 0.87, 0, [1, 1, 1]);
  return merge([ng, top, cap]);
}
function coneGeometry() {
  const c = new THREE.CylinderGeometry(0.035, 0.16, 0.66, 10, 4, true).translate(0, 0.37, 0);
  const n = c.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const y = c.attributes.position.getY(i), w = y > 0.38 && y < 0.53; a[3 * i] = w ? 0.95 : 0.98; a[3 * i + 1] = w ? 0.95 : 0.35; a[3 * i + 2] = w ? 0.95 : 0.06; }
  c.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return merge([c, box(0.38, 0.04, 0.38, 0, 0.02, 0, [0.12, 0.12, 0.12])]);
}
function lampGeometry() { return merge([box(0.03, 0.12, 0.03, 0, 0.06, 0, [0.2, 0.2, 0.2]), box(0.19, 0.17, 0.09, 0, 0.2, 0, [1, 0.62, 0.08])]); }

// ------------------------------------------------------------------ build
/**
 * @param o { W (with W.boundary), G (ground: elevated decks), DK (decks: support / topBelow), col (Collision), scene }
 */
function newFence(stats = { panels: 0, deckPanels: 0, roadPanels: 0, fenceLen: 0, signs: 0, barriers: 0, cones: 0, lamps: 0, yellow: 0, colliders: 0, tiles: 0, draws: 0, skippedUnderDeck: 0 }) {
  const group = new THREE.Group(); group.name = 'boundaryFence';
  const BF = { group, stats, night: 0, tiles: [], items: null, focus() {}, update() {}, warm() {} };
  // main.js updateDayNight writes `lit * k` into world.nightGlow entries' mat.emissiveIntensity: this one keeps it
  BF.nightGlow = { mat: { set emissiveIntensity(v) { BF.night = v; }, get emissiveIntensity() { return BF.night; } }, k: 1 };
  return BF;
}
/** the bake's side (src/stream/gamedata.js): the fence as data (its colliders are in the collision world) */
export function fenceData(BF) { return { items: BF.items, stats: BF.stats }; }
/** the phone's side: the fence from its data - the same meshes, focus and lamps as buildBoundary's */
export function fenceFromData(d, scene) {
  const BF = newFence(d.stats);
  if (!d.items) return BF;
  BF.items = d.items;
  return scene ? fenceScene(BF, scene) : BF;
}

export function buildBoundary({ W, G = null, DK = null, col = null, scene = null } = {}) {
  const P = W && W.boundary;
  const BF = newFence(), stats = BF.stats;
  if (!P) return BF;
  const gy = (x, z) => W.groundY(x, z);
  // ---- the items: panels (start x/z, yaw, length, base y), feet, signs, barriers, cones, lamps, yellow blocks
  const panels = [], feet = [], signs = [], barriers = [], cones = [], lamps = [], skipped = [];
  const addPanel = (x0, z0, x1, z1, nx, nz, y, road, deck) => {
    // local +z must point into play: run the panel the other way if it doesn't
    let ux = x1 - x0, uz = z1 - z0; const L = Math.hypot(ux, uz); if (L < 0.05) return null;
    ux /= L; uz /= L;
    if (-uz * nx + ux * nz < 0) { [x0, z0, x1, z1] = [x1, z1, x0, z0]; ux = -ux; uz = -uz; }
    const it = { x: x0, z: z0, x1, z1, yaw: Math.atan2(-uz, ux), L, y, ux, uz, nx: -uz, nz: ux, road, deck };
    panels.push(it); return it;
  };
  // ground panels
  const runEnds = new Map();
  for (const p of P.panels) {
    const mx = (p.x0 + p.x1) / 2, mz = (p.z0 + p.z1) / 2;
    // (a low elevated deck over it - a ramp foot: the deck's own closure stands up there, nothing under it)
    if (DK && DK.topBelow && DK.topBelow(mx, mz, 2.6) > 0.6) { stats.skippedUnderDeck++; skipped.push(p); continue; }
    // (the Veloway ramp goes through the fence line: its own walls close the sides - src/osm/veloramp.js)
    if (onVeloRamp(mx, mz, 0.3)) { stats.skippedVeloRamp = (stats.skippedVeloRamp || 0) + 1; continue; }
    const y = Math.min(gy(p.x0 + (p.x1 - p.x0) * 0.1, p.z0 + (p.z1 - p.z0) * 0.1), gy(mx, mz), gy(p.x1 - (p.x1 - p.x0) * 0.1, p.z1 - (p.z1 - p.z0) * 0.1));
    const it = addPanel(p.x0, p.z0, p.x1, p.z1, p.nx, p.nz, y, p.road, false);
    if (!it) continue;
    it.run = p.run;
    // (a deck surface at about street level here - a ramp's foot, a river bridge's landing: its collider holds a mover
    //  up on that deck too)
    it.onDeck = !!(DK && DK.topBelow && DK.topBelow(mx, mz, 2.6) > -1);
    let e = runEnds.get(p.run); if (!e) runEnds.set(p.run, e = []); e.push(it);
  }
  // deck closures (the elevated decks that leave play): straight across the deck at its height
  const DC = deckClosuresOf(W, G);
  for (const d of DC) {
    const ax = -d.dz, az = d.dx, hl = d.left ?? d.half, hr = d.right ?? d.half, n = Math.max(1, Math.ceil((hl + hr) / PW));
    const nx = d.dx * d.inSign, nz = d.dz * d.inSign;            // into play: back along the deck
    let runIt = [];
    for (let k = 0; k < n; k++) {
      const a = -hr + (hl + hr) * k / n, b = -hr + (hl + hr) * (k + 1) / n;
      const it = addPanel(d.x + ax * a, d.z + az * a, d.x + ax * b, d.z + az * b, nx, nz, d.y, true, true);
      if (it) { it.run = 'deck' + d.id + ':' + d.s.toFixed(0); runIt.push(it); stats.deckPanels++; }
    }
    runEnds.set(runIt.length ? runIt[0].run : 'x', runIt);
  }
  // feet: one under every joint (a set of rounded positions per run)
  const footKey = new Set();
  const addFoot = (x, z, y, yaw) => { const k = Math.round(x * 10) + ':' + Math.round(z * 10); if (footKey.has(k)) return; footKey.add(k); feet.push({ x, z, y, yaw }); };
  for (const p of panels) { addFoot(p.x, p.z, p.y, p.yaw); addFoot(p.x1, p.z1, p.y, p.yaw); }
  // signs, barriers, cones, lamps, the yellow blocks behind
  let bi = 0;
  const sign = (p, kind, f = 0.5, side = 1) => {
    const [w, h] = SIGN_SIZE[kind], cy = kind === SIGNS.road ? 1.58 : 1.5;   // (ROAD CLOSED clear over the 0.9 m barriers)
    const x = p.x + p.ux * p.L * f + p.nx * 0.05 * side, z = p.z + p.uz * p.L * f + p.nz * 0.05 * side;
    signs.push({ x, z, y: p.y + cy, yaw: p.yaw + (side < 0 ? Math.PI : 0), w: Math.min(w, p.L - 0.1), h, kind });
  };
  for (const [, list] of runEnds) {
    if (!list.length) continue;
    // contiguous road stretches of the run: the closures
    const groups = []; let cur = null;
    list.forEach((p, i) => { if (p.road) { if (!cur) groups.push(cur = []); cur.push(p); } else cur = null; });
    for (const grp of groups) {
      stats.roadPanels += grp.length;
      let len = 0; for (const p of grp) len += p.L;
      const nSign = Math.max(1, Math.round(len / 12));
      for (let k = 0; k < nSign; k++) {
        const at = Math.min(grp.length - 1, Math.floor((k + 0.5) * grp.length / nSign)), p = grp[at];
        sign(p, SIGNS.road);
        const q = grp[at + 1] || grp[at - 1];
        if (q && q.L > 0.9) sign(q, (k & 1) ? SIGNS.ppe : SIGNS.danger);
      }
      // the water-filled barriers 1.3 m in front, alternating orange / white, a lamp on every third
      for (const p of grp) {
        // (end to end along the panel: 1.0-1.4 m each; only on the carriageway at street level)
        const nb = Math.max(1, Math.round(p.L / 1.2)), step = p.L / nb;
        for (let k = 0; k < nb; k++) {
          const f = (k + 0.5) * step, x = p.x + p.ux * f + p.nx * 1.3, z = p.z + p.uz * f + p.nz * 1.3;
          if (!p.deck && !W.isRoad(x, z)) continue;
          const y = p.deck ? p.y : gy(x, z);
          barriers.push({ x, z, y, yaw: p.yaw, orange: (bi & 1) === 0, ux: p.ux, uz: p.uz, nx: p.nx, nz: p.nz, len: Math.min(1.45, step - 0.04) });
          if (bi % 3 === 1) lamps.push({ x: x + p.ux * 0.3, z: z + p.uz * 0.3, y: y + 0.9, yaw: p.yaw });
          bi++;
        }
      }
      // cones past each end of the row, and two yellow blocks behind the fence
      const a = grp[0], b = grp[grp.length - 1];
      for (const [p, f, s] of [[a, 0, -1], [b, b.L, 1]]) for (const k of [0.7, 1.5]) {
        const x = p.x + p.ux * (f + s * k) + p.nx * (1.0 + k * 0.6), z = p.z + p.uz * (f + s * k) + p.nz * (1.0 + k * 0.6);
        cones.push({ x, z, y: p.deck ? p.y : gy(x, z), yaw: p.yaw + k });
      }
      if (!a.deck) for (const [p, f] of [[grp[Math.floor(grp.length * 0.3)], 0.3], [grp[Math.floor(grp.length * 0.7)], 0.7]]) {
        const x = p.x + p.ux * p.L * f - p.nx * 1.6, z = p.z + p.uz * p.L * f - p.nz * 1.6;
        if (W.isRoad(x, z) || W.walkable(x, z)) barriers.push({ x, z, y: p.y, yaw: p.yaw + 0.15, yellow: true, behind: true });
      }
    }
    // the rest of the run: DANGER / PPE every 6th panel (a short run gets one DANGER)
    let k = 0, any = false;
    for (const p of list) {
      if (p.road) { any = true; continue; }
      if (k % 6 === 3 && p.L > 1.0) { sign(p, (Math.floor(k / 6) & 1) ? SIGNS.ppe : SIGNS.danger); any = true; }
      k++;
    }
    if (!any) { const p = list.reduce((m, q) => (q.L > m.L ? q : m), list[0]); if (p.L > 0.9) sign(p, SIGNS.danger); }
  }
  stats.panels = panels.length; stats.signs = signs.length; stats.barriers = barriers.filter(b => !b.yellow).length; stats.yellow = barriers.length - stats.barriers;
  stats.cones = cones.length; stats.lamps = lamps.length;
  for (const p of panels) stats.fenceLen += p.L;
  stats.fenceLen = +stats.fenceLen.toFixed(1);
  BF.items = { panels, feet, signs, barriers, cones, lamps, skipped };

  // ---- colliders: the fence lines (per straight piece, from the panels) and the barriers in front
  if (col) {
    const quad = (ax, az, bx, bz, hw, y0, y1, deck) => {
      const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1, px = -dz / L * hw, pz = dx / L * hw;
      const o = col.addPoly([[ax - px, az - pz], [bx - px, bz - pz], [bx + px, bz + pz], [ax + px, az + pz]], y1, y0);
      if (o) { o.fence = 1; if (deck) o.deck = true; stats.colliders++; }
      return o;
    };
    for (const p of panels) quad(p.x - p.ux * 0.05, p.z - p.uz * 0.05, p.x1 + p.ux * 0.05, p.z1 + p.uz * 0.05, 0.15, p.y - (p.deck ? 0.6 : 1.5), p.y + 2.35, p.deck || p.onDeck);
    for (const b of barriers) if (!b.behind) { const h = (b.len || 1.2) / 2; quad(b.x - b.ux * h, b.z - b.uz * h, b.x + b.ux * h, b.z + b.uz * h, 0.24, b.y - 0.5, b.y + 0.9, false); }
  }

  // ---- meshes, per tile
  if (!scene) return BF;
  return fenceScene(BF, scene);
}

/** A fence (buildBoundary's BF: its items, stats, group) -> its meshes, per tile, added to the scene, with the per-frame
 *  focus / update / warm. The baked gameplay data makes BF from the data (fenceFromData) and comes here too. */
function fenceScene(BF, scene) {
  const { group, stats } = BF, { panels, feet, signs, barriers, cones, lamps } = BF.items;
  const meshTex = meshTexture(), signTex = signTexture();
  const solidMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
  const meshMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: meshTex, transparent: true, alphaTest: 0.04, depthWrite: false, side: THREE.DoubleSide, roughness: 0.45, metalness: 0.5 });
  meshMat.forceSinglePass = true;
  if (!meshTex) { meshMat.opacity = 0.25; }
  // (retroreflective: they read at night - a little of their own colour, more after dark: BF.update)
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: signTex ? 0xffffff : 0x000000, emissiveIntensity: 0.04, roughness: 0.6, metalness: 0.0, side: THREE.FrontSide });
  signMat.onBeforeCompile = sh => {
    const cellUv = 'uv.x >= 1.5 ? vec2( 0.75 + ( uv.x - 2.0 ) * 0.25, uv.y ) : vec2( ( aCell + uv.x ) * 0.25, uv.y )';
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCell;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>\n#ifdef USE_MAP\n  vMapUv = ${cellUv};\n#endif\n#ifdef USE_EMISSIVEMAP\n  vEmissiveMapUv = ${cellUv};\n#endif`);
  };
  signMat.customProgramCacheKey = () => 'boundarySign';
  const lampMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, emissive: 0xffa21a, emissiveIntensity: 0 });
  const geo = { frame: frameGeometry(), mesh: meshGeometry(), foot: footGeometry(), sign: signGeometry(), barrier: barrierGeometry(), cone: coneGeometry(), lamp: lampGeometry() };
  const tiles = new Map();
  const tileOf = (x, z) => {
    const k = Math.floor(x / TILE) + ':' + Math.floor(z / TILE);
    let t = tiles.get(k); if (!t) tiles.set(k, t = { cx: (Math.floor(x / TILE) + 0.5) * TILE, cz: (Math.floor(z / TILE) + 0.5) * TILE, lists: { frame: [], mesh: [], foot: [], sign: [], barrier: [], cone: [], lamp: [] } });
    return t;
  };
  for (const p of panels) { const t = tileOf((p.x + p.x1) / 2, (p.z + p.z1) / 2); t.lists.frame.push(p); t.lists.mesh.push(p); }
  for (const f of feet) tileOf(f.x, f.z).lists.foot.push(f);
  for (const s of signs) tileOf(s.x, s.z).lists.sign.push(s);
  for (const b of barriers) tileOf(b.x, b.z).lists.barrier.push(b);
  for (const c of cones) tileOf(c.x, c.z).lists.cone.push(c);
  for (const l of lamps) tileOf(l.x, l.z).lists.lamp.push(l);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s3 = new THREE.Vector3();
  const cOr = new THREE.Color(0xf26a10), cWh = new THREE.Color(0xf2f2ee), cYe = new THREE.Color(0xf2c300), cOne = new THREE.Color(1, 1, 1);
  // per tile: ONE BatchedMesh for the solid parts (frames, feet, barriers, cones: one material, vertex colours, the
  // barriers' colour per instance), an InstancedMesh each for the mesh infill (transparent), the signs (atlas cells) and
  // the lamps (emissive): 4 draws a tile, the feet / cones / lamps only near the camera
  const SOLID = ['frame', 'foot', 'barrier', 'cone'], NEAR_ONLY = new Set(['foot', 'cone', 'lamp']);
  let nV = 0, nI = 0;
  for (const k of SOLID) { nV += geo[k].attributes.position.count; nI += geo[k].index.count; }
  for (const [, t] of tiles) {
    t.meshes = []; t.nearIds = []; t.nearOn = true;
    const n = SOLID.reduce((a2, k) => a2 + t.lists[k].length, 0);
    if (n) {
      const bm = new THREE.BatchedMesh(n, nV, nI, solidMat);
      bm.perObjectFrustumCulled = false; bm.sortObjects = false;
      const gid = {}; for (const k of SOLID) gid[k] = bm.addGeometry(geo[k]);
      for (const k of SOLID) for (const it of t.lists[k]) {
        const id = bm.addInstance(gid[k]);
        e.set(0, it.yaw, 0); q.setFromEuler(e); v.set(it.x, it.y, it.z);
        s3.set(k === 'frame' ? it.L / PW : it.len ? it.len / 1.2 : 1, 1, 1);
        bm.setMatrixAt(id, m4.compose(v, q, s3));
        bm.setColorAt(id, k === 'barrier' ? (it.yellow ? cYe : it.orange ? cOr : cWh) : cOne);
        if (NEAR_ONLY.has(k)) t.nearIds.push(id);
      }
      bm.computeBoundingSphere(); bm.computeBoundingBox();
      bm.castShadow = false; bm.receiveShadow = true;
      bm.name = 'boundary_solid'; bm.userData.kind = 'solid'; bm.userData.shadow = true; t.solid = bm;
      group.add(bm); t.meshes.push(bm); stats.draws++;
    }
    for (const kind of ['mesh', 'sign', 'lamp']) {
      const L = kind === 'mesh' ? t.lists.frame : t.lists[kind]; if (!L.length) continue;
      const g = kind === 'sign' ? geo.sign.clone() : geo[kind];
      const im = new THREE.InstancedMesh(g, kind === 'mesh' ? meshMat : kind === 'sign' ? signMat : lampMat, L.length);
      const cell = kind === 'sign' ? new Float32Array(L.length) : null;
      L.forEach((it, i) => {
        e.set(0, it.yaw, 0); q.setFromEuler(e); v.set(it.x, it.y, it.z);
        if (kind === 'mesh') s3.set(it.L / PW, 1, 1); else if (kind === 'sign') { s3.set(it.w, it.h, 1); cell[i] = it.kind; } else s3.set(1, 1, 1);
        im.setMatrixAt(i, m4.compose(v, q, s3));
      });
      if (cell) g.setAttribute('aCell', new THREE.InstancedBufferAttribute(cell, 1));
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = false; im.receiveShadow = kind !== 'mesh';
      im.name = 'boundary_' + kind; im.userData.kind = kind; im.userData.near = NEAR_ONLY.has(kind); im.userData.shadow = false;
      group.add(im); t.meshes.push(im); stats.draws++;
    }
    BF.tiles.push(t);
  }
  stats.tiles = BF.tiles.length;
  scene.add(group);
  BF.materials = { solidMat, meshMat, signMat, lampMat };
  // ---- per frame
  let lastFX = 1e9, lastFZ = 1e9;
  BF.focus = (x, z, force = false) => {
    if (!force && Math.abs(x - lastFX) < 4 && Math.abs(z - lastFZ) < 4) return;
    lastFX = x; lastFZ = z;
    let vis = 0;
    for (const t of BF.tiles) {
      const dx = Math.max(0, Math.abs(x - t.cx) - TILE / 2), dz = Math.max(0, Math.abs(z - t.cz) - TILE / 2), d = Math.hypot(dx, dz);
      for (const m of t.meshes) {
        m.visible = d < (m.userData.near ? NEAR : DRAW);
        m.castShadow = m.userData.shadow && d < SHADOW;
        if (m.visible) vis++;
      }
      const nearOn = d < NEAR;
      if (t.solid && nearOn !== t.nearOn) { t.nearOn = nearOn; for (const id of t.nearIds) t.solid.setVisibleAt(id, nearOn); }
    }
    BF.visibleDraws = vis;
  };
  /** main.js warmShaders: every part shown (and casting) while the programs are built, then back to the camera's */
  BF.warm = on => {
    if (on) for (const m of group.children) { m.visible = true; m.castShadow = m.userData.shadow; }
    else BF.focus(lastFX, lastFZ, true);
  };
  BF.update = (time) => {
    // the amber lamps: a 1 Hz flash (0.45 s on), brighter after dark; the signs catch the light at night
    const on = (time % 1) < 0.45 ? 1 : 0;
    lampMat.emissiveIntensity = on * (0.6 + 2.4 * BF.night);
    signMat.emissiveIntensity = 0.04 + 0.3 * BF.night;
  };
  return BF;
}
