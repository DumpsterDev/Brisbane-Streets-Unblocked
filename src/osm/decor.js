// Street furniture, trees, signal poles, street signs and landmarks on the real (OSM) Brisbane CBD + South Bank.
//   buildDecor(W, RN, scene, M, B, col, place) -> { spawns, updaters, lensMetas, extraObjects, cityHall, wheelRim, ... }
// Everything is deterministic (hashed OSM ids / kit.js srand), static geometry goes through the Batcher B,
// repeated street furniture goes through place() (instanced Blender props), and moving bits (Wheel, fountain jets)
// are a handful of InstancedMeshes updated without allocating.
// Look reference: data/REFERENCE.md (Street View survey) - charcoal tree grates, amber-door bins, blue street blades
// with the yellow "Brisbane Central Traffic Area" plate, KGS granite slabs + corten, Mall canopies with white lace
// screens, Grand Arbour galvanised arches in bougainvillea, Streets Beach palms/pandanus, pink BRISBANE letters.
import * as THREE from '../../vendor/three/three.module.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { box, boxMM, cyl, sphere, beam, signPlane, sr, srand, keepAlphaCoverage } from '../kit.js';
import * as P from '../props.js';
import { CAR_TYPES, shortRoadName, CITY_PASS, WATER_Y, valleyInPlay } from './data.js';
import { KNOCK } from '../knock.js';
import { DETAIL } from '../device.js';   // (phones: fewer leaf cards and fronds, src/device.js)
import { overpassesOf } from './overpass.js';
import { controlLines } from './regsigns.js';
import { QUEEN_MALL_WEST as QW } from '../blocks/queen_mall_west.js';
import { KING_GEORGE_SQUARE as KGS_B } from '../blocks/king_george_square.js';
import { addKgsWater } from '../sim/walkers.js';

const TAU = Math.PI * 2;
const FOOT = 0.12;
const KGS_Y = 0.135;                                  // King George Square granite overlay (just above the 0.12 footpath)
const STREET_HW = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified']);
const LIT_HW = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified']);
const BLADE_HW = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street']);
const RANK = { trunk: 9, primary: 8, secondary: 7, tertiary: 6, residential: 4, unclassified: 4, living_street: 3 };
// Wheel of Brisbane axle bearing, measured off Street View (14_wheel_200 / 10_victoria_bridge_148): the wheel
// faces the river, its plane parallel to the bank (bearing ~145 deg) -> axle along bearing ~55 deg.
const WHEEL_AXLE = [Math.sin(55 * Math.PI / 180), -Math.cos(55 * Math.PI / 180)];
// City Hall model: King George V node sits at this three.js-local offset from the CityHall origin (tools/make_cityhall.py KGV_AT)
const KGV_LOCAL = [31.2, 52.3];

// ------------------------------------------------------------------ small helpers
function hsh(v) {
  let h = 2166136261 >>> 0;
  const s = String(v);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h >>> 0;
}
const u01 = v => hsh(v) / 4294967296;
function prng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const angOf = (fx, fz) => Math.atan2(fx, fz);              // ry that turns local +Z to face (fx, fz)
const alongRy = (dx, dz) => Math.atan2(-dz, dx);           // ry that lays local +X along (dx, dz)

// Uniform grid of discs for overlap tests.
class Grid {
  constructor(cell = 4) { this.c = cell; this.m = new Map(); this.n = 0; }
  _k(i, j) { return (i + 60000) * 131072 + (j + 60000); }
  add(x, z, r = 0, kind = 0, data = null) {
    const o = { x, z, r, kind, data }, c = this.c;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++) {
        const k = this._k(i, j); let a = this.m.get(k); if (!a) this.m.set(k, a = []); a.push(o);
      }
    this.n++;
    return o;
  }
  each(x, z, r, fn) {
    const c = this.c;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++) {
        const a = this.m.get(this._k(i, j));
        if (a) for (const o of a) if (fn(o) === true) return true;
      }
    return false;
  }
  hit(x, z, r, kind = null) {
    return this.each(x, z, r + 8, o => (kind === null || o.kind === kind) && Math.hypot(o.x - x, o.z - z) < r + o.r);
  }
  nearest(x, z, r) {
    let best = null, bd = r;
    this.each(x, z, r, o => { const d = Math.hypot(o.x - x, o.z - z); if (d < bd) { bd = d; best = o; } });
    return best;
  }
}

// Walk a polyline, calling fn(x, z, dx, dz, s) every `step` metres starting at `start`.
function walkLine(pts, step, start, fn) {
  let s = start, acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], az = pts[i][1], bx = pts[i + 1][0], bz = pts[i + 1][1];
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 1e-6) continue;
    const dx = (bx - ax) / L, dz = (bz - az) / L;
    while (s <= acc + L) { const t = s - acc; fn(ax + dx * t, az + dz * t, dx, dz, s); s += step; }
    acc += L;
  }
  return acc;
}
function lineLength(pts) { let L = 0; for (let i = 0; i < pts.length - 1; i++) L += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); return L; }
// Point `d` metres along pts from index i, moving towards higher (dir=+1) or lower (dir=-1) indices.
function alongFrom(pts, i, dir, d) {
  let x = pts[i][0], z = pts[i][1], left = d, k = i, dx = 0, dz = 0;
  while (left > 0) {
    const n = k + dir;
    if (n < 0 || n >= pts.length) break;
    const L = Math.hypot(pts[n][0] - x, pts[n][1] - z);
    if (L < 1e-6) { k = n; continue; }
    dx = (pts[n][0] - x) / L; dz = (pts[n][1] - z) / L;
    if (L >= left) { x += dx * left; z += dz * left; left = 0; break; }
    x = pts[n][0]; z = pts[n][1]; left -= L; k = n;
  }
  if (dx === 0 && dz === 0) {                     // did not move: use the local segment direction
    const n = Math.min(pts.length - 1, Math.max(0, i + dir));
    const L = Math.hypot(pts[n][0] - pts[i][0], pts[n][1] - pts[i][1]) || 1;
    dx = (pts[n][0] - pts[i][0]) / L; dz = (pts[n][1] - pts[i][1]) / L;
  }
  return { x, z, dx, dz, moved: d - left };
}
// Resampled polyline with arc length lookup (for the Mall line and the Grand Arbour).
function makePath(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[cum.length - 1];
  const at = (s, o = {}) => {
    s = Math.max(0, Math.min(L, s));
    let i = 0; while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const seg = cum[i + 1] - cum[i] || 1, t = (s - cum[i]) / seg;
    const ax = pts[i][0], az = pts[i][1], bx = pts[i + 1][0], bz = pts[i + 1][1];
    const dl = Math.hypot(bx - ax, bz - az) || 1;
    o.x = ax + (bx - ax) * t; o.z = az + (bz - az) * t; o.tx = (bx - ax) / dl; o.tz = (bz - az) / dl;
    o.nx = o.tz; o.nz = -o.tx;                   // left normal
    return o;
  };
  return { L, at };
}

// Oriented plate between A and B: `wAxis` gives the box's local X (size sx), Y = Z x X (size sy), Z along A->B.
const _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3(), _bm = new THREE.Matrix4();
function plate(A, B, wAxis, sx, sy) {
  _bz.set(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
  const len = _bz.length() || 1e-3; _bz.multiplyScalar(1 / len);
  _bx.set(wAxis[0], wAxis[1], wAxis[2]); _bx.addScaledVector(_bz, -_bx.dot(_bz)).normalize();
  _by.crossVectors(_bz, _bx);
  const g = new THREE.BoxGeometry(sx, sy, len);
  _bm.makeBasis(_bx, _by, _bz); _bm.setPosition((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2);
  g.applyMatrix4(_bm);
  return g;
}

// Tiny triangle builder with explicit normals; winding is fixed to match the requested normal.
class MB {
  constructor() { this.p = []; this.n = []; this.u = []; }
  tri(a, b, c, n, ua = [0, 0], ub = [1, 0], uc = [0, 1]) {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
    if (cx * n[0] + cy * n[1] + cz * n[2] < 0) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; }
    this.p.push(...a, ...b, ...c); this.n.push(...n, ...n, ...n); this.u.push(...ua, ...ub, ...uc);
  }
  quad(a, b, c, d, n, uv = null) {     // a-b-c-d around the quad
    const U = uv || [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.tri(a, b, c, n, U[0], U[1], U[2]); this.tri(a, c, d, n, U[0], U[2], U[3]);
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    return g;
  }
}
// Closed prism over a convex xz ring from y0 to y1 (top uv via uvFn(x, z) -> [u, v]).
function prismRing(ring, y0, y1, uvFn = null, bottom = false) {
  const mb = new MB(), n = ring.length;
  const uv = (x, z) => uvFn ? uvFn(x, z) : [x / 4, -z / 4];
  for (let i = 1; i < n - 1; i++) {
    const a = ring[0], b = ring[i], c = ring[i + 1];
    mb.tri([a[0], y1, a[1]], [b[0], y1, b[1]], [c[0], y1, c[1]], [0, 1, 0], uv(a[0], a[1]), uv(b[0], b[1]), uv(c[0], c[1]));
    if (bottom) mb.tri([a[0], y0, a[1]], [b[0], y0, b[1]], [c[0], y0, c[1]], [0, -1, 0]);
  }
  let cx = 0, cz = 0; for (const p of ring) { cx += p[0] / n; cz += p[1] / n; }
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    let nx = b[1] - a[1], nz = -(b[0] - a[0]); const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
    if (nx * ((a[0] + b[0]) / 2 - cx) + nz * ((a[1] + b[1]) / 2 - cz) < 0) { nx = -nx; nz = -nz; }
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    mb.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], [nx, 0, nz], [[0, y0], [L / 2, y0], [L / 2, y1], [0, y1]]);
  }
  return mb.geo();
}
// Oriented box: centre (cx, cz), long axis (ux, uz), half length hl, half width hw, y0..y1.
function obox(cx, cz, ux, uz, hl, hw, y0, y1) {
  const vx = -uz, vz = ux;
  return prismRing([[cx - ux * hl - vx * hw, cz - uz * hl - vz * hw], [cx + ux * hl - vx * hw, cz + uz * hl - vz * hw],
    [cx + ux * hl + vx * hw, cz + uz * hl + vz * hw], [cx - ux * hl + vx * hw, cz - uz * hl + vz * hw]], y0, y1);
}
function mergeAll(list) {
  const clean = list.map(g => {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.uv) ng.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(ng.attributes.position.count * 2), 2));
    for (const k of Object.keys(ng.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') ng.deleteAttribute(k);
    return ng;
  });
  return mergeGeometries(clean, false);
}

// ------------------------------------------------------------------ atlases
// dc_atlas (1024 x 2048): street-name blades + the yellow plate in the top 1536 px, bark / pole / lamp-glow cells in
// the bottom 512 px, so every trunk, pole, blade and generated light in a 200 m chunk is one draw call.
const AT = {
  bark: [0, 0.125, 0.25, 0.25], pale: [0.25, 0.125, 0.5, 0.25], fig: [0.5, 0.125, 0.75, 0.25], palm: [0.75, 0.125, 1, 0.25],
  galv: [0, 0, 0.125, 0.125], banner: [0.125, 0, 0.25, 0.125], royal: [0.25, 0, 0.5, 0.125], dark: [0.5, 0, 0.75, 0.125], glow: [0.75, 0, 1, 0.125],
};
// dc_leaves (1024 x 512): alpha-tested leaf-cluster cards, palm fronds and solid swatches for the canopy cores.
const LV = {
  tree: [0, 0.5, 0.25, 1], tree2: [0.25, 0.5, 0.5, 1], fig: [0.5, 0.5, 0.75, 1], jacaranda: [0.75, 0.5, 1, 1],
  bougain: [0, 0, 0.25, 0.5], bottle: [0.25, 0, 0.5, 0.5], frond: [0.5, 0, 0.625, 0.5],
};
const LEAF = {   // hue, sat, lightness range, core colour (darker than the cards: it is the shaded inside of the crown)
  // Brisbane street foliage is a muted olive / grey-green (eucalypts, planes, figs, lilly pillies): the Street View
  // references measure hue 72-117, saturation 8-36 % (04_adelaide_kgs_049, 17_george_st_south_318, 16_creek_st_214). At
  // 45-60 % the crowns rendered as 76 %-saturated lawn-green balls, the most "video game" thing on every street.
  tree: [84, 30, 30, 44, '#3b4a2c'], tree2: [96, 26, 26, 38, '#2f3d27'], fig: [104, 24, 21, 31, '#263423'],
  jacaranda: [265, 45, 55, 70, '#7c64b8'], bougain: [325, 70, 45, 60, '#a5336f'], bottle: [90, 26, 30, 42, '#434f31'],
};
const SWATCH = { tree: [0, 0], tree2: [1, 0], fig: [2, 0], jacaranda: [0, 1], bougain: [1, 1], bottle: [2, 1] };
const swatchUV = k => { const [i, j] = SWATCH[k] || SWATCH.tree; return [0.75 + (i + 0.5) / 3 * 0.25, 0.5 - (j + 0.5) / 2 * 0.5]; };
// squeeze a geometry's 0..1 uvs into an atlas cell (small inset against mip bleeding)
function cellUV(g, cell, inset = 0.04) {
  const uv = g.attributes.uv; if (!uv) return g;
  const [u0, v0, u1, v1] = cell;
  for (let i = 0; i < uv.count; i++) {
    let u = uv.getX(i), v = uv.getY(i);
    u = Math.min(1, Math.max(0, u)); v = Math.min(1, Math.max(0, v));
    uv.setXY(i, u0 + (u1 - u0) * (inset + (1 - 2 * inset) * u), v0 + (v1 - v0) * (inset + (1 - 2 * inset) * v));
  }
  return g;
}

// ------------------------------------------------------------------ canopies (one geometry for all leaf cards)
const _e = new THREE.Euler(), _m4 = new THREE.Matrix4(), _v3 = new THREE.Vector3();
const blobCache = new Map();
function blob(kind, r, x, y, z, sy = 0.75) {
  const key = kind + '|' + r.toFixed(2) + '|' + sy.toFixed(2);
  let t = blobCache.get(key);
  if (!t) {
    t = new THREE.IcosahedronGeometry(r, r < 3 || DETAIL.foliage < 0.6 ? 0 : 1);   // the leaf cards hide the silhouette; smooth normals hide the facets
    t.scale(1, sy, 1);
    const p = t.attributes.position, nrm = t.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const X = p.getX(i) / r, Y = p.getY(i) / r, Z = p.getZ(i) / r;     // lumpy, not a ball
      const k = 1 + Math.sin(X * 5.1 + Z * 3.7) * 0.1 + Math.sin(Y * 6.3 - X * 4.2 + Z * 2.9) * 0.08;
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
    }
    // Smooth ellipsoid normals with a sky bias (like the cards around it): flat per-face normals made every crown read
    // as a cut green gem. Normals depend only on position, so the shared corners of the non-indexed mesh agree.
    for (let i = 0; i < p.count; i++) {
      const nx = p.getX(i), ny = p.getY(i) / (sy * sy) + r * 0.35, nz = p.getZ(i), l = Math.hypot(nx, ny, nz) || 1;
      nrm.setXYZ(i, nx / l, ny / l, nz / l);
    }
    const [su, sv] = swatchUV(kind), uv = t.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, su, sv);
    if (blobCache.size > 4000) blobCache.clear();
    blobCache.set(key, t);
  }
  return t.clone().translate(x, y, z);
}
const CARD_IDX = [0, 2, 1, 2, 3, 1], CARD_UV = [0, 1, 1, 1, 0, 0, 1, 0];
function leafy(B, kind, r, x, y, z, sy = 0.75) {
  // (the baked city - src/stream/hook.js DropBatcher, B.drop: the crowns are in the bake and these pieces would only be
  //  counted and thrown away. The canopies were ~1 GB of the phones' loading garbage (2026-10-18, a sampling heap
  //  profile): here only the same random draws, in the same order, so everything built after them is the same)
  if (B.drop) {
    const n = Math.max(DETAIL.foliage < 1 ? 4 : 10, Math.round(Math.min(28, Math.round(r * r * 2.8)) * DETAIL.foliage));
    B.add('dc_leaves', null);
    for (let i = 0; i < n * 7; i++) sr();          // (per card: u, th, k, h and the three Euler angles)
    B.add('dc_leaves', null);
    return;
  }
  // small shaded core + more cards: a big core read as a smooth green ball (topiary) on the small crowns
  B.add('dc_leaves', blob(kind, +(r * 0.58).toFixed(2), x, y, z, sy));
  // (tri budget: paid for the park groves; a phone draws a third of the cards: the core blob keeps the crown's shape)
  const n = Math.max(DETAIL.foliage < 1 ? 4 : 10, Math.round(Math.min(28, Math.round(r * r * 2.8)) * DETAIL.foliage));
  const pos = new Float32Array(n * 18), nor = new Float32Array(n * 18), uv = new Float32Array(n * 12);
  const [u0, v0, u1, v1] = LV[kind] || LV.tree, du = (u1 - u0) * 0.96, dv = (v1 - v0) * 0.96, ou = u0 + (u1 - u0) * 0.02, ov = v0 + (v1 - v0) * 0.02;
  for (let i = 0; i < n; i++) {
    const u = sr(-0.7, 1), th = sr(0, TAU), rr = Math.sqrt(1 - u * u), k = sr(0.55, 0.95);
    const px = x + Math.cos(th) * rr * r * k, py = y + u * r * sy * k, pz = z + Math.sin(th) * rr * r * k;
    const h = r * sr(0.95, 1.45) / 2;
    _m4.makeRotationFromEuler(_e.set(sr(-1.2, 1.2), sr(0, TAU), sr(-0.5, 0.5), 'ZYX'));
    for (let j = 0; j < 6; j++) {
      const c = CARD_IDX[j];
      _v3.set(c & 1 ? h : -h, c < 2 ? h : -h, 0).applyMatrix4(_m4);
      const X = _v3.x + px, Y = _v3.y + py, Z = _v3.z + pz, o = (i * 6 + j) * 3;
      pos[o] = X; pos[o + 1] = Y; pos[o + 2] = Z;
      const nx = X - x, ny = (Y - y) / Math.max(sy, 0.3) + r * 0.3, nz = Z - z, l = Math.hypot(nx, ny, nz) || 1;
      nor[o] = nx / l; nor[o + 1] = ny / l; nor[o + 2] = nz / l;
      uv[(i * 6 + j) * 2] = ou + CARD_UV[c * 2] * du; uv[(i * 6 + j) * 2 + 1] = ov + CARD_UV[c * 2 + 1] * dv;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  B.add('dc_leaves', g);
}
function solidLeaf(g, kind) {             // opaque foliage-coloured geometry drawn with the leaf atlas
  const [su, sv] = swatchUV(kind), uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, su, sv);
  return g;
}
function frondGeo(w, h, rx, ry, px, py, pz) {
  const g = new THREE.PlaneGeometry(w, h);
  g.translate(0, h / 2, 0); g.rotateX(rx); g.rotateY(ry); g.translate(px, py, pz);
  return cellUV(g, LV.frond, 0.02);
}

// ------------------------------------------------------------------ materials (local keys are prefixed dc_)
function cvs(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function ctex(c, rep = true) {
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8; return t;
}
function paintBarkCells(g) {       // bottom 1024 x 512 of dc_atlas: barks, galvanised, charcoal, lamp glow
  const R = prng(33), SX = 1024, SY = 2048;
  const cell = (k, fn) => { const [u0, v0, u1, v1] = AT[k]; const x = u0 * SX, y = (1 - v1) * SY, w = (u1 - u0) * SX, h = (v1 - v0) * SY; g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); fn(x, y, w, h); g.restore(); };
  const blot = (x, y, w, h, base, cols, n, sx, sy) => { g.fillStyle = base; g.fillRect(x, y, w, h); for (let i = 0; i < n; i++) { g.fillStyle = cols[i % cols.length]; g.beginPath(); g.ellipse(x + R() * w, y + R() * h, sx * (0.4 + R()), sy * (0.4 + R()), 0, 0, TAU); g.fill(); } };
  cell('bark', (x, y, w, h) => blot(x, y, w, h, '#5f4f3f', ['#4a3c2f', '#6e5c49', '#54463a'], 220, 5, 26));
  cell('pale', (x, y, w, h) => blot(x, y, w, h, '#c7bca8', ['#a79f8a', '#dcd3c2', '#9a947f', '#b8ad93', '#8e8a78'], 240, 16, 26));
  cell('fig', (x, y, w, h) => blot(x, y, w, h, '#7b7266', ['#6a6258', '#8a8174', '#71695e'], 200, 12, 34));
  cell('palm', (x, y, w, h) => { g.fillStyle = '#8c7c63'; g.fillRect(x, y, w, h); g.fillStyle = '#6f624e'; for (let yy = y; yy < y + h; yy += 9) g.fillRect(x, yy, w, 3); });
  cell('galv', (x, y, w, h) => { g.fillStyle = '#8e9193'; g.fillRect(x, y, w, h); });
  cell('banner', (x, y, w, h) => {                  // magenta Brisbane Festival pole banner (05b_albert_st_*)
    g.fillStyle = '#d6246e'; g.fillRect(x, y, w, h);
    g.fillStyle = '#f59ac0'; for (let k = 0; k < 5; k++) { g.beginPath(); g.arc(x + w * (0.2 + 0.6 * R()), y + h * (0.15 + 0.7 * R()), 10 + R() * 18, 0, TAU); g.fill(); }
    g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(-Math.PI / 2);
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'bold 34px Arial Narrow, Arial, sans-serif';
    g.fillText('BRISBANE', 0, -22); g.font = 'bold 26px Arial Narrow, Arial, sans-serif'; g.fillText('FESTIVAL', 0, 18);
    g.restore();
  });
  cell('royal', (x, y, w, h) => { g.fillStyle = '#cfccc3'; g.fillRect(x, y, w, h); g.fillStyle = '#b9b5ab'; for (let yy = y; yy < y + h; yy += 12) g.fillRect(x, yy, w, 2); });
  cell('dark', (x, y, w, h) => { g.fillStyle = '#2b2d30'; g.fillRect(x, y, w, h); });
  cell('glow', (x, y, w, h) => { g.fillStyle = '#fff3d0'; g.fillRect(x, y, w, h); });
}
function leafAtlasTex() {         // dc_leaves: leaf-cluster cards (after textures.leafTex), a palm frond, core swatches
  const [c, g] = cvs(1024, 512), R = prng(88);
  const rnd = (a, b) => a + R() * (b - a);
  for (const kind of Object.keys(LEAF)) {
    const [u0, , , v1] = LV[kind], ox = u0 * 1024, oy = (1 - v1) * 512;
    const [hue, sat, l0, l1] = LEAF[kind], flower = kind === 'jacaranda' || kind === 'bougain';
    // a cell spans ~3-4 m of crown: 18-30 px leaves read as 30-40 cm leaves on every street tree (11_grey_st_148 close up).
    // Smaller leaves, three times as many, keep the coverage (keepAlphaCoverage holds it up in the mips).
    for (let k = 0; k < 540; k++) {
      const a = rnd(0, TAU), r = Math.sqrt(R()) * 105, x = ox + 128 + Math.cos(a) * r, y = oy + 128 + Math.sin(a) * r;
      const green = flower && R() < 0.18;
      // one leaf in eight is the pale / yellowed older leaf or a sunlit underside: real crowns are mottled, not one green
      const pale = !flower && R() < 0.12;
      g.fillStyle = green ? `hsl(92,26%,${rnd(28, 38)}%)` : pale ? `hsl(${hue - 18 + rnd(-6, 6)},${sat * 0.8 + rnd(-4, 4)}%,${rnd(l1, l1 + 10)}%)`
        : `hsl(${hue + rnd(-10, 10)},${sat + rnd(-8, 8)}%,${rnd(l0, flower ? l1 + 10 : l1)}%)`;
      g.save(); g.translate(x, y); g.rotate(rnd(0, TAU)); g.beginPath();
      if (flower) g.arc(0, 0, rnd(4, 7), 0, TAU); else { const L = kind === 'fig' ? rnd(7, 10) : rnd(5, 8.5); g.ellipse(0, 0, L, L * 0.42, 0, 0, TAU); }
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.ellipse(-1, -1, 2.5, 1.2, 0, 0, TAU); g.fill();
      g.restore();
    }
  }
  { // palm frond (after textures.frondTex): 128 x 256
    const ox = LV.frond[0] * 1024, oy = 256;
    g.strokeStyle = '#5a6a36'; g.lineWidth = 4; g.beginPath(); g.moveTo(ox + 64, oy); g.lineTo(ox + 64, oy + 256); g.stroke();
    for (let y = 8; y < 250; y += 6) {
      const len = 60 * Math.sin((y / 256) * Math.PI) + 6;
      g.strokeStyle = `hsl(${rnd(78, 96)},32%,${rnd(28, 40)}%)`; g.lineWidth = 3;   // palm fronds: a duller green than lawn
      g.beginPath(); g.moveTo(ox + 64, oy + y); g.lineTo(ox + 64 - len, oy + y + 14); g.moveTo(ox + 64, oy + y); g.lineTo(ox + 64 + len, oy + y + 14); g.stroke();
    }
  }
  for (const [k, [i, j]] of Object.entries(SWATCH)) { g.fillStyle = LEAF[k][4]; g.fillRect(768 + i * 256 / 3, 256 + j * 128, 256 / 3 + 1, 128); }
  return ctex(c, false);
}
function kgsSlabTex() {          // 2.4 x 2.4 m: large flamed light-grey granite slabs 1.2 x 0.6 (REFERENCE: KGS)
  const [c, g] = cvs(512, 512), R = prng(71);
  for (let row = 0; row < 4; row++) for (let col = 0; col < 2; col++) {
    const v = 176 + Math.floor(R() * 14 - 7);
    g.fillStyle = `rgb(${v},${v + 2},${v + 4})`; g.fillRect(col * 256, row * 128, 256, 128);
  }
  const img = g.getImageData(0, 0, 512, 512), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = R(); let k = (R() - 0.5) * 18;
    if (r < 0.05) k -= 55; else if (r < 0.09) k += 40;
    d[i] += k; d[i + 1] += k; d[i + 2] += k;
  }
  g.putImageData(img, 0, 0);
  g.fillStyle = 'rgba(70,72,76,0.75)';
  for (let row = 0; row <= 4; row++) g.fillRect(0, row * 128 - 1, 512, 2);
  for (let col = 0; col <= 2; col++) g.fillRect(col * 256 - 1, 0, 2, 512);
  g.fillStyle = 'rgba(40,42,46,0.8)'; g.fillRect(20, 255, 210, 3);         // a slot drain
  return ctex(c);
}
function grateTex() {            // square charcoal steel tree grate with a round tree hole
  const [c, g] = cvs(128, 128);
  g.fillStyle = '#2b2d30'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#4a4d52';
  for (let y = 10; y < 118; y += 7) g.fillRect(9, y, 110, 3);
  g.strokeStyle = '#3d4044'; g.lineWidth = 9; g.strokeRect(4, 4, 120, 120);
  g.fillStyle = '#2a2016'; g.beginPath(); g.arc(64, 64, 24, 0, TAU); g.fill();
  g.strokeStyle = '#46494e'; g.lineWidth = 4; g.beginPath(); g.arc(64, 64, 26, 0, TAU); g.stroke();
  const R = prng(9); g.fillStyle = '#5a4430';
  for (let i = 0; i < 60; i++) { const a = R() * TAU, r = R() * 22; g.fillRect(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, 2, 2); }
  return ctex(c, false);
}
function laceTex() {             // Queen St Mall: white laser-cut "lace" screens
  // 256 px = 3 m. A fine floral filigree (rosettes of small petal cut-outs on a 32 px ~ 0.37 m grid, pin-holes and
  // leaf slots between them): big random blobs read as brown cow-print with the brick showing through (02_queen_mall_137_canopy).
  const [c, g] = cvs(256, 256), R = prng(1982);
  g.fillStyle = '#f4f4f1'; g.fillRect(0, 0, 256, 256);
  g.globalCompositeOperation = 'destination-out';
  const wrap = (fn, x, y) => { for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) fn(x + ox, y + oy); };
  const petal = (x, y, a, L, w) => { g.beginPath(); g.ellipse(x + Math.cos(a) * L, y + Math.sin(a) * L, L * 0.75, w, a, 0, TAU); g.fill(); };
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const x = i * 32 + (j & 1) * 16 + 8, y = j * 32 + 8, a0 = R() * TAU, np = R() < 0.3 ? 5 : 6, L = 5 + R() * 2.5;
    wrap((X, Y) => {
      for (let k = 0; k < np; k++) petal(X, Y, a0 + k * TAU / np, L, 1.9 + R() * 0.5);
      g.beginPath(); g.arc(X, Y, 1.6, 0, TAU); g.fill();
    }, x, y);
    const lx = x + 16, ly = y + 16, la = R() * TAU;          // a leaf slot + two pin-holes between rosettes
    wrap((X, Y) => {
      g.beginPath(); g.ellipse(X, Y, 5.5, 1.7, la, 0, TAU); g.fill();
      for (const s of [-1, 1]) { g.beginPath(); g.arc(X + Math.cos(la + 1.6) * 7 * s, Y + Math.sin(la + 1.6) * 7 * s, 1.5, 0, TAU); g.fill(); }
    }, lx, ly);
  }
  g.globalCompositeOperation = 'source-over';
  const t = ctex(c); return t;
}
function greenWallTex() {
  const [c, g] = cvs(128, 128), R = prng(5);
  g.fillStyle = '#2f5a26'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 500; i++) { g.fillStyle = `hsl(${95 + R() * 30},${40 + R() * 25}%,${22 + R() * 25}%)`; g.beginPath(); g.ellipse(R() * 128, R() * 128, 2 + R() * 4, 1 + R() * 3, R() * 3, 0, TAU); g.fill(); }
  return ctex(c);
}
// dc_signs (1024 x 512, 8 x 4 cells of 128 px): Queensland regulatory signs (MUTCD Qld shapes, colours and words; no
// logos): GIVE WAY, STOP, NO ENTRY, KEEP LEFT, ONE WAY and the CBD kerb plates (BUS ZONE, LOADING ZONE, TAXI ZONE,
// 2P TICKET), with grey backs of the same outline. Rects in px: [x, y, w, h]; uv from them (alpha-tested outlines).
const SIGN_PX = {
  giveway: [0, 0, 128, 128], stop: [128, 0, 128, 128], noentry: [272, 0, 96, 128], keepleft: [400, 0, 96, 128],
  busZone: [528, 0, 96, 128], loading: [656, 0, 96, 128], taxi: [784, 0, 96, 128], meter: [912, 0, 96, 128],
  oneway: [0, 160, 256, 96],
  giveway_b: [0, 256, 128, 128], stop_b: [128, 256, 128, 128], plate_b: [272, 256, 96, 128], oneway_b: [0, 416, 256, 96],
};
const SIGN_BACK = { giveway: 'giveway_b', stop: 'stop_b', oneway: 'oneway_b' };
function signUV(k) { const [x, y, w, h] = SIGN_PX[k]; return [x / 1024 + 0.001, 1 - (y + h) / 512 + 0.002, (x + w) / 1024 - 0.001, 1 - y / 512 - 0.002]; }
function signAtlasTex() {
  const [c, g] = cvs(1024, 512);
  g.clearRect(0, 0, 1024, 512);
  const RED = '#c8202b', GRN = '#127a3a', BLK = '#161616', WHT = '#f7f7f2', BACK = '#8e9193';
  const font = (px, w = 'bold') => { g.font = `${w} ${px}px Arial Narrow, Arial, sans-serif`; };
  const txt = (s, x, y, px, col) => { font(px); g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y); };
  const tri = (x, y, s, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(x + 4, y + 10); g.lineTo(x + 124, y + 10); g.lineTo(x + 64, y + 122); g.closePath(); g.fill(); };
  const oct = (x, y, r, col) => { g.fillStyle = col; g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; g.lineTo(x + 64 + Math.cos(a) * r, y + 64 + Math.sin(a) * r); } g.closePath(); g.fill(); };
  const plate = (k, col) => { const [x, y, w, h] = SIGN_PX[k]; g.fillStyle = WHT; g.fillRect(x, y, w, h); g.strokeStyle = col; g.lineWidth = 4; g.strokeRect(x + 4, y + 4, w - 8, h - 8); return [x, y, w, h]; };
  const arrows = (x, y, w, col) => {                  // the double-headed arrow under a kerb zone's words
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 5;
    g.beginPath(); g.moveTo(x + 22, y); g.lineTo(x + w - 22, y); g.stroke();
    for (const [tx, d] of [[x + 12, 1], [x + w - 12, -1]]) { g.beginPath(); g.moveTo(tx, y); g.lineTo(tx + 14 * d, y - 9); g.lineTo(tx + 14 * d, y + 9); g.closePath(); g.fill(); }
  };
  // GIVE WAY (R1-2): red triangle, white centre, black words
  tri(0, 0, 128, RED);
  g.fillStyle = WHT; g.beginPath(); g.moveTo(26, 23); g.lineTo(102, 23); g.lineTo(64, 94); g.closePath(); g.fill();
  txt('GIVE', 64, 38, 21, BLK); txt('WAY', 64, 57, 21, BLK);
  // STOP (R1-1): red octagon, white rim and word
  oct(128, 0, 62, WHT); oct(128, 0, 57, RED); txt('STOP', 192, 66, 38, WHT);
  // NO ENTRY (R2-4): red disc with a white bar over the words
  { const [x, y, w] = plate('noentry', BLK); g.fillStyle = RED; g.beginPath(); g.arc(x + w / 2, y + 44, 30, 0, TAU); g.fill(); g.fillStyle = WHT; g.fillRect(x + w / 2 - 22, y + 39, 44, 10); txt('NO', x + w / 2, y + 92, 20, BLK); txt('ENTRY', x + w / 2, y + 112, 20, BLK); }
  // KEEP LEFT (R2-3): black arrow bending down to the left of a disc
  { const [x, y, w] = plate('keepleft', BLK); g.fillStyle = BLK; g.beginPath(); g.arc(x + w * 0.62, y + 48, 13, 0, TAU); g.fill();
    g.strokeStyle = BLK; g.lineWidth = 9; g.beginPath(); g.moveTo(x + w * 0.62, y + 18); g.quadraticCurveTo(x + w * 0.2, y + 40, x + w * 0.3, y + 98); g.stroke();
    g.beginPath(); g.moveTo(x + w * 0.3 - 13, y + 88); g.lineTo(x + w * 0.3 + 13, y + 88); g.lineTo(x + w * 0.3, y + 116); g.closePath(); g.fill(); }
  // kerb zones: restrictive in red, permissive (time-limited parking) in green
  for (const [k, l1, l2, col, t] of [['busZone', 'BUS', 'ZONE', RED, ''], ['loading', 'LOADING', 'ZONE', RED, '7am-6pm'], ['taxi', 'TAXI', 'ZONE', RED, ''], ['meter', '2P', 'TICKET', GRN, '7am-6pm']]) {
    const [x, y, w] = plate(k, col);
    if (k === 'meter') { txt(l1, x + w / 2, y + 36, 46, col); txt(l2, x + w / 2, y + 70, 17, col); }
    else { txt(l1, x + w / 2, y + 30, l1.length > 5 ? 19 : 28, col); txt(l2, x + w / 2, y + 58, 22, col); }
    if (t) txt(t, x + w / 2, y + 88, 14, BLK);
    arrows(x + 6, y + 110, w - 12, col);
  }
  // ONE WAY (R2-1): black plate, white arrow with the words in it
  { const [x, y, w, h] = SIGN_PX.oneway; g.fillStyle = BLK; g.fillRect(x, y + 8, w, h - 16); g.fillStyle = WHT;
    g.beginPath(); g.moveTo(x + 14, y + 34); g.lineTo(x + 186, y + 34); g.lineTo(x + 186, y + 20); g.lineTo(x + 242, y + 48); g.lineTo(x + 186, y + 76); g.lineTo(x + 186, y + 62); g.lineTo(x + 14, y + 62); g.closePath(); g.fill();
    txt('ONE WAY', x + 102, y + 49, 24, BLK); }
  // grey backs, same outlines
  tri(0, 256, 128, BACK); oct(128, 256, 62, BACK);
  { const [x, y, w, h] = SIGN_PX.plate_b; g.fillStyle = BACK; g.fillRect(x, y, w, h); }
  { const [x, y, w, h] = SIGN_PX.oneway_b; g.fillStyle = BACK; g.fillRect(x, y + 8, w, h - 16); }
  const t = ctex(c, false); return t;
}
const BLADE_COLS = 4, BLADE_W = 256, BLADE_H = 48, BLADE_ROWS = 32, ATLAS_H = 2048;
// atlas slot for the i-th street name (slots 0 and 4 = the yellow plate, drawn across two rows of column 0)
const bladeSlot = i => { let k = i + 1; if (k >= 4) k++; return k; };
const BLADE_MAX = BLADE_COLS * BLADE_ROWS - 2;
const PLATE_UV = [0.004, 1 - 2 * BLADE_H / ATLAS_H + 0.001, 0.25 - 0.004, 1 - 0.001];
function paintBlades(g, names) {  // BCC street blades: white capitals on blue with a white keyline + the yellow plate
  g.fillStyle = '#1d4f9c'; g.fillRect(0, 0, BLADE_COLS * BLADE_W, BLADE_ROWS * BLADE_H);
  // yellow "BRISBANE CENTRAL TRAFFIC AREA" plate (07b_eagle_st_261_streetsign, 08_ann_anzac_290_streetsign)
  g.fillStyle = '#f2c418'; g.fillRect(0, 0, BLADE_W, 2 * BLADE_H);
  g.strokeStyle = '#1b1b1b'; g.lineWidth = 3; g.strokeRect(3, 3, BLADE_W - 6, 2 * BLADE_H - 6);
  g.fillStyle = '#1b1b1b'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 27px Arial Narrow, Arial, sans-serif';
  g.fillText('BRISBANE CENTRAL', BLADE_W / 2, 30); g.fillText('TRAFFIC AREA', BLADE_W / 2, 67);
  names.forEach((n, i) => {
    const k = bladeSlot(i), x = (k % BLADE_COLS) * BLADE_W, y = Math.floor(k / BLADE_COLS) * BLADE_H;
    g.fillStyle = '#1d4f9c'; g.fillRect(x, y, BLADE_W, BLADE_H);
    g.strokeStyle = '#ffffff'; g.lineWidth = 2.5; g.strokeRect(x + 4, y + 4, BLADE_W - 8, BLADE_H - 8);
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const t = n.toUpperCase();
    let fs = 30; g.font = `bold ${fs}px Arial Narrow, Arial, sans-serif`;
    while (g.measureText(t).width > BLADE_W - 22 && fs > 14) { fs -= 2; g.font = `bold ${fs}px Arial Narrow, Arial, sans-serif`; }
    g.fillText(t, x + BLADE_W / 2, y + BLADE_H / 2 + 1);
  });
}
// Draw the combined atlas once the street names are known; the glow cell is emissive (synced to M.lampGlow).
function finishAtlas(C) {
  const u = atlasScene(C.M, C.bladeNames || []);
  if (u) C.updaters.push(u);
}
/** the decor atlas (street-name blades, bark, the lamp glow cell) painted into M.dc_atlas -> its night-glow updater */
export function atlasScene(M, bladeNames) {
  const mat = M.dc_atlas;
  if (typeof document === 'undefined' || !mat) return null;
  const [c, g] = cvs(1024, ATLAS_H);
  paintBlades(g, bladeNames);
  paintBarkCells(g);
  const [e, ge] = cvs(64, 128);
  ge.fillStyle = '#000'; ge.fillRect(0, 0, 64, 128);
  ge.fillStyle = '#fff'; ge.fillRect(49, 113, 14, 14);                // glow cell (u 0.75..1, v 0..0.125) at 1/16 scale
  mat.map = ctex(c, false); mat.emissiveMap = ctex(e, false); mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
  mat.color.setHex(0xffffff); mat.emissive.setHex(0xffd890); mat.needsUpdate = true;
  const glow = M.lampGlow;
  return () => { if (glow) mat.emissiveIntensity = glow.emissiveIntensity; };
}
function bladeUV(i) {
  const k = bladeSlot(i), col = k % BLADE_COLS, row = Math.floor(k / BLADE_COLS);
  const u0 = col / BLADE_COLS, u1 = (col + 1) / BLADE_COLS;
  const v1 = 1 - row * BLADE_H / ATLAS_H, v0 = 1 - (row + 1) * BLADE_H / ATLAS_H;
  return [u0 + 0.002, v0 + 0.001, u1 - 0.002, v1 - 0.001];
}

function ensureMaterials(M) {
  const DOM = typeof document !== 'undefined';
  const lam = (c, o = {}) => new THREE.MeshLambertMaterial({ color: c, ...o });
  // shared keys the builders rely on (normally made by kit.makeMaterials; fall back if a key is missing)
  const need = {
    trunk: 0x6b5a48, tree: 0x4d7d35, tree2: 0x3f6d2f, fig: 0x2d5527, jacaranda: 0x8e72cf, bottle: 0x5a8a3c, bougain: 0xd33f8f,
    figTrunk: 0x7b7266, palmTrunk: 0x8c7c63, pole: 0x6f7479, darkGrey: 0x3a3d42, black: 0x1b1d20, white: 0xf3f3f1,
    whiteStone: 0xefe9dc, sandstone: 0xcdb592, bronze: 0x6c5332, timber: 0x8a5e3b, concrete: 0xc9c5bc, steel: 0x7a8288,
    red: 0xc8302a, yellow: 0xf2c418, chrome: 0xd0d4d8, darkConcrete: 0x8d8a84, sand: 0xe7d3a2,
  };
  for (const k in need) if (!M[k]) M[k] = lam(need[k]);
  if (!M.fabric) M.fabric = lam(0xfbfbf6, { side: THREE.DoubleSide });
  if (!M.frond) M.frond = lam(0x5a7a2a, { side: THREE.DoubleSide, alphaTest: 0.5 });
  for (const k of ['tree', 'tree2', 'fig', 'jacaranda', 'bougain', 'bottle']) if (!M['leaf_' + k]) M['leaf_' + k] = lam(M[k].color.getHex(), { side: THREE.DoubleSide });
  if (!M.glass) M.glass = new THREE.MeshStandardMaterial({ color: 0x9fc3d0, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.2, depthWrite: false });
  if (!M.lagoon) M.lagoon = new THREE.MeshStandardMaterial({ color: 0x5fb3a6, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.9 });
  const def = (k, f) => { if (!M[k]) M[k] = f(); };
  def('dc_atlas', () => lam(0x6b5a48, { emissive: 0x000000, emissiveIntensity: 0 }));     // map painted by finishAtlas()
  def('dc_leaves', () => { const m = lam(DOM ? 0xffffff : 0x4d7d35, DOM ? { map: leafAtlasTex(), alphaTest: 0.45, side: THREE.DoubleSide } : { side: THREE.DoubleSide }); return DOM ? keepAlphaCoverage(m, 1024, 512) : m; });
  if (!M.lampGlow) M.lampGlow = lam(0xfff3d0, { emissive: 0x6b6450 });
  def('dc_corten', () => lam(0x7a4f3a));
  def('dc_darkGranite', () => lam(0x3c3e42));
  def('dc_kgs', () => lam(DOM ? 0xffffff : 0xb3b5b6, DOM ? { map: kgsSlabTex(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 } : {}));
  def('dc_grate', () => lam(DOM ? 0xffffff : 0x2e3033, DOM ? { map: grateTex(), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}));
  def('dc_galv', () => lam(0x9a9d9e));
  def('dc_steelDark', () => lam(0x2e3135));
  def('dc_lace', () => lam(0xffffff, DOM ? { map: laceTex(), alphaTest: 0.5, side: THREE.DoubleSide } : { side: THREE.DoubleSide }));
  def('dc_greenWall', () => lam(DOM ? 0xffffff : 0x3a6a2e, DOM ? { map: greenWallTex() } : {}));
  def('dc_soil', () => lam(0x4a3a2c));
  def('dc_pink', () => lam(0xe8468c));
  def('dc_pink2', () => lam(0xd13579));
  def('dc_pagodaTimber', () => lam(0x40271a));
  def('dc_pagodaRoof', () => lam(0x6b645a));
  def('dc_brick', () => lam(0x8c5f4f));
  def('dc_sail', () => lam(0xf1e6b8, { side: THREE.DoubleSide }));
  def('dc_hutRoof', () => lam(0xc9352c));
  def('dc_green', () => lam(0x2f7a45));
  def('dc_signs', () => lam(0xffffff, DOM ? { map: signAtlasTex(), alphaTest: 0.5 } : {}));   // regulatory sign faces (signAtlasTex)
}

// ------------------------------------------------------------------ fallback props (no props.glb)
function fallbackProp(B, name, x, y, z, ry) {
  const c = Math.cos(ry), s = Math.sin(ry);
  const L = (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c];
  const q = (key, w, h, d, lx, ly, lz) => { const [px, pz] = L(lx, lz); B.add(key, box(w, h, d, px, y + ly, pz, ry)); };
  switch (name) {
    case 'signal_pole': case 'mast_arm_pole': {
      B.add('pole', cyl(0.06, 0.07, name === 'mast_arm_pole' ? 7 : 5.2, x, y, z, 6));
      if (name === 'mast_arm_pole') { const [ax, az] = L(2.6, 0); B.add('pole', beam([x, y + 6.2, z], [ax + (ax - x), y + 6.4, az + (az - z)], 0.12)); }
      q('black', 0.36, 1.05, 0.26, name === 'mast_arm_pole' ? 5 : 0, name === 'mast_arm_pole' ? 5.6 : 3.2, 0.2);
      break;
    }
    case 'street_light': {
      B.add('pole', cyl(0.06, 0.1, 8.6, x, y, z, 6));
      const [hx, hz] = L(0, 2.2); B.add('pole', beam([x, y + 8.5, z], [hx, y + 9.1, hz], 0.1));
      q('darkGrey', 0.34, 0.1, 0.78, 0, 9.1, 2.28);
      break;
    }
    case 'bin': case 'bin_recycle': q('chrome', 0.56, 1.0, 0.46, 0, 0.5, 0); q(name === 'bin' ? 'red' : 'yellow', 0.58, 0.12, 0.48, 0, 1.02, 0); break;
    case 'bench':
      for (const dx of [-0.8, 0.8]) q('darkGrey', 0.06, 0.42, 0.5, dx, 0.21, 0);
      q('timber', 1.9, 0.05, 0.45, 0, 0.44, 0); q('timber', 1.9, 0.3, 0.05, 0, 0.7, -0.24);
      break;
    case 'bus_shelter': case 'bus_shelter_grey':
      q('darkGrey', 5.0, 0.06, 1.86, 0.1, 2.52, 0.19); q('glass', 4.5, 2.0, 0.03, 0, 1.14, -0.6);
      for (const dx of [-2.26, -0.76, 0.76, 2.26]) q('darkGrey', 0.07, 2.45, 0.07, dx, 1.22, -0.6);
      q('steel', 2.3, 0.03, 0.36, -0.85, 0.46, -0.37); q('darkGrey', 0.22, 2.06, 1.24, 2.41, 1.25, 0);
      break;
    case 'bus_stop_sign':            // yellow J pole: the arc over the footpath (local -Z), half-disc panel inside it
      B.add('yellow', cyl(0.038, 0.038, 2.6, x, y, z, 8)); q('yellow', 0.07, 0.07, 0.8, 0, 3.0, -0.4); q('blue', 0.02, 0.36, 0.72, 0, 2.78, -0.4);
      break;
    case 'bus_stop_blade': q('blue', 0.1, 2.62, 0.4, 0, 1.41, 0); q('darkGrey', 0.15, 0.1, 0.46, 0, 0.05, 0); break;
    case 'tgsi_warn': case 'tgsi_dir': q('darkGrey', 0.6, 0.008, 0.6, 0, 0.004, 0); break;
    case 'sign_speed40': case 'sign_nostopping': B.add('pole', cyl(0.025, 0.025, 2.8, x, y, z, 6)); q('white', 0.5, 0.7, 0.02, 0, 2.4, 0.04); break;
    case 'bike_rack': for (const dx of [-1.2, -0.4, 0.4, 1.2]) q('chrome', 0.05, 0.75, 0.66, dx, 0.38, 0); break;
    case 'drinking_fountain': q('chrome', 0.2, 1.1, 0.18, 0, 0.55, 0); break;
    case 'electrical_box': q('dc_green', 0.9, 1.2, 0.42, 0, 0.6, 0); break;
    case 'parking_meter': q('darkGrey', 0.3, 1.5, 0.22, 0, 0.75, 0); break;
    case 'bollard': case 'bollard_concrete': B.add(name === 'bollard' ? 'chrome' : 'concrete', cyl(0.08, 0.08, 0.9, x, y, z, 8)); break;
    default: q('darkGrey', 0.4, 0.8, 0.4, 0, 0.4, 0);
  }
}

// ==================================================================================================================
export function buildDecor(W, RN, scene, M, B, col, place) {
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  ensureMaterials(M);
  B = KNOCK.tapBatcher(B);                    // knock.js: remember which batched geometry belongs to a knockable prop
  srand(4000);
  const C = {
    W, RN, scene, M, B, col, place,
    occ: new Grid(4),          // placed things (discs) for overlap tests
    trees: new Grid(8),        // tree trunks
    lamps: new Grid(16),       // street lights
    zones: [],                 // exclusion polygons for generic clutter (landmarks lay out their own furniture)
    stats: {}, trees_by_kind: {},
    spawns: { scooters: [], loiter: [], busStops: [], benches: [], parking: [] },
    updaters: [], extra: [], lensMetas: { signal_pole: [], mast_arm_pole: [] }, landmarks: [],
    junctionPoles: new Map(), grates: [], busZones: new Grid(16), dbgTrees: [], dbgSigns: [],
  };
  // Raised overpasses (src/osm/overpass.js): the furniture is laid out along the kerbs of the street as it was at ground
  // level, so nothing is put under a raised deck or into its embankment (trees keep their crowns clear of it too).
  const OPV = overpassesOf(W), UP = 0.3;
  C.underDeck = (x, z, r = 0) => OPV.deckOver(x, z) > UP || (r > 0 &&
    (OPV.deckOver(x + r, z) > UP || OPV.deckOver(x - r, z) > UP || OPV.deckOver(x, z + r) > UP || OPV.deckOver(x, z - r) > UP));
  C.put = (name, x, y, z, ry, meta) => {
    if (C.underDeck(x, z)) { C.stats.underDeck = (C.stats.underDeck || 0) + 1; return; }
    C.stats[name] = (C.stats[name] || 0) + 1;
    KNOCK.put(name, x, y, z, ry, meta);
    if (place) place(name, x, y, z, ry, meta); else fallbackProp(B, name, x, y, z, ry);
    KNOCK.end();
  };
  C.circ = (x, z, r, h = 3) => { if (col && !C.underDeck(x, z)) KNOCK.collider(col.addCircle(x, z, r, h)); };
  C.rect = (cx, cz, ux, uz, hl, hw, h) => {     // oriented solid rectangle
    if (!col || C.underDeck(cx, cz)) return;
    const vx = -uz, vz = ux;
    if (typeof col.addPoly === 'function') {
      KNOCK.collider(col.addPoly([[cx - ux * hl - vx * hw, cz - uz * hl - vz * hw], [cx + ux * hl - vx * hw, cz + uz * hl - vz * hw],
        [cx + ux * hl + vx * hw, cz + uz * hl + vz * hw], [cx - ux * hl + vx * hw, cz - uz * hl + vz * hw]], h));
      return;
    }
    const r = Math.max(hw, 0.12), n = Math.max(1, Math.ceil(hl / (r * 0.9)));
    for (let k = 0; k <= n; k++) { const t = -hl + (2 * hl * k) / n; KNOCK.collider(col.addCircle(cx + ux * t, cz + uz * t, r, h)); }
  };
  // surface codes as drawn (drawnRoad above): road where the ground mesh draws road, footpath where the raster's 1 m
  // cells ran road a little past the kerb
  const DR = C.road = drawnRoad(W);
  // the hand-made buildings OSM lacks (data/extra_buildings.json, Queen's Wharf: index.js sets W._extraFootprints) are
  // not in the raster: their footprints count as building (a George St bus stop stood inside the hotel's wall)
  const XF = (W._extraFootprints || []).map(p => { const poly = Array.isArray(p[0][0]) ? p : [p]; const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, z] of poly[0]) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], z); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], z); } return { poly, b }; });
  const inExtra = (x, z) => { for (const f of XF) if (x >= f.b[0] && x <= f.b[2] && z >= f.b[1] && z <= f.b[3] && W.pointInPolyHoles(f.poly, x, z)) return true; return false; };
  C.code = (x, z) => {
    const c = W.surfaceAt(x, z), r = DR.at(x, z, c);
    if (XF.length && !r && c !== 6 && inExtra(x, z)) return 6;
    return r ? (c === 2 || c === 8 ? c : 2) : (c === 2 || c === 8 ? 3 : c);
  };
  C.gy = (x, z) => {
    const c = W.surfaceAt(x, z);
    if (c === 2 || c === 8 || c === 7) { if (DR.at(x, z, c)) return 0; if (c !== 7) return FOOT; }
    const y = W.groundY(x, z); return y > -0.5 ? y : FOOT;
  };
  // A spot for a thing of footprint radius r standing on the ground at (x, z): kept clear of the drawn kerb (its
  // footprint plus `clear`) by stepping out across the footpath, away from the nearest road; null when it doesn't fit.
  C.fit = (x, z, r = 0.3, clear = 0.25, maxS = 2.6) => {
    const want = r + clear;
    if (!DR.at(x, z) && DR.gap(x, z, want + 0.01) >= want) return [x, z];
    const k = W.nearestRoad(x, z, 25, true, {});
    let nx, nz;
    if (k) { nx = k.nx; nz = k.nz; } else return null;
    // out from the road first; a short way back too (the middle of a narrow island or median it stood at the edge of)
    let stop = false;
    const ok = (px, pz) => {
      if (DR.at(px, pz) || DR.gap(px, pz, want + 0.01) < want) return false;
      const c = C.code(px, pz);
      if (c === 0 || c === 6 || c === 10 || (c === 1 && !(W.onDrawnDeck && W.onDrawnDeck(px, pz)))) { stop = true; return false; }   // (a walkway deck over the river is fine)
      return true;
    };
    for (let s = 0.1; s <= maxS && !stop; s += 0.1) {
      if (ok(x + nx * s, z + nz * s)) return [x + nx * s, z + nz * s];
      if (stop) return null;
      if (s <= 1.2 && ok(x - nx * s, z - nz * s)) return [x - nx * s, z - nz * s];
      stop = false;
    }
    return null;
  };
  // A fixed prop that ended up on a raster carriageway cell (2 road / 8 busway: C.fit only knows the drawn road, and the
  // raster runs past it under ramps and at landings) steps to the nearest footpath / plaza / verge spot within maxD m,
  // clear of the drawn road by r: null when there is none (leave it out). Off the road already: (x, z) as it was.
  // (the whole-map F6 sweep's props in roads, 2026-10-24)
  // (the raw raster, not C.code: C.code calls raster road off the drawn road footpath, but the game's W.isRoad doesn't;
  //  and on an OSM way's carriageway, which the raster is later made to follow)
  const NRo = {}, rawOk = c => c === 3 || c === 4 || c === 5 || c === 11 || c === 12 || c === 13;
  const inRoad = (x, z) => { const c = W.surfaceAt(x, z); if (c === 2 || c === 8 || DR.at(x, z)) return true; const k = W.nearestRoad(x, z, 12, true, NRo); return !!k && k.dist < k.half && !(k.road.bridge && (k.road.layer || 0) >= 1); };
  C.offRoad = (x, z, r = 0.15, maxD = 4) => {
    if (!inRoad(x, z)) return [x, z];
    const okAt = (px, pz) => rawOk(W.surfaceAt(px, pz)) && C.code(px, pz) !== 6 && !inRoad(px, pz);
    for (let d = 0.25; d <= maxD; d += 0.25) {
      for (let a = 0; a < 24; a++) {
        const px = x + Math.cos(a * 0.2618) * d, pz = z + Math.sin(a * 0.2618) * d;
        if (!okAt(px, pz) || DR.gap(px, pz, r + 0.11) < r + 0.1 || C.underDeck(px, pz)) continue;
        if (!okAt(px + r, pz) || !okAt(px - r, pz) || !okAt(px, pz + r) || !okAt(px, pz - r)) continue;
        C.stats.offRoadMoved = (C.stats.offRoadMoved || 0) + 1;
        return [px, pz];
      }
    }
    C.stats.offRoadLeftOut = (C.stats.offRoadLeftOut || 0) + 1;
    return null;
  };
  C.excluded = (x, z) => { for (const zn of C.zones) if (x > zn.bb[0] && x < zn.bb[2] && z > zn.bb[1] && z < zn.bb[3] && W.pointInPoly(zn.ring, x, z)) return zn.name; return null; };
  C.addZone = (name, ring, pad = 0) => {
    let r = ring;
    if (pad) { let cx = 0, cz = 0; for (const p of ring) { cx += p[0] / ring.length; cz += p[1] / ring.length; } r = ring.map(([x, z]) => { const d = Math.hypot(x - cx, z - cz) || 1; return [x + (x - cx) / d * pad, z + (z - cz) / d * pad]; }); }
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of r) { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], z); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], z); }
    C.zones.push({ name, ring: r, bb });
  };
  // Brunswick St Mall (tools/blocks/valley_mall): its model lays out the real trees and furniture, so no generic clutter here. Frame of src/blocks/valley_mall.js: s -2..162, t -12..12
  if (valleyInPlay(W)) C.addZone('mall', [[-2, -12], [162, -12], [162, 12], [-2, 12]].map(([s, t]) => [1129.9 - 0.7552187299 * s + 0.6554728599 * t, -1157.2 - 0.6554728599 * s - 0.7552187299 * t]));
  // Queen St Mall, Albert St to Edward St (tools/blocks/queen_mall_east): its model lays out the real canopies, trees, benches and kiosks. Frame of src/blocks/queen_mall_east.js: s 221..427, t -17..17
  const QE = { A: [8, 221], U: [0.756004241, -0.6545890379], N: [0.6545890379, 0.756004241] };
  const qeXZ = (s, t) => [QE.A[0] + QE.U[0] * s + QE.N[0] * t, QE.A[1] + QE.U[1] * s + QE.N[1] * t];
  C.queenEast = (x, z) => { const dx = x - QE.A[0], dz = z - QE.A[1], s = dx * QE.U[0] + dz * QE.U[1], t = dx * QE.N[0] + dz * QE.N[1]; return s > 221 && s < 427 && t > -17 && t < 17; };
  C.addZone('queen_mall_east', [[221, -17], [427, -17], [427, 17], [221, 17]].map(([s, t]) => qeXZ(s, t)));
  C.addZone('south_bank_plaza', [[-6, -7], [47, -7], [47, 7], [-6, 7]].map(([s, t]) => [-3.7 - 0.905 * s + 0.425 * t, 1398 + 0.425 * s + 0.905 * t]));   // (tools/stations/south_bank.py)
  C.addZone('south_brisbane_plaza', [[-42, 12], [26, 12], [26, 30], [-42, 30]].map(([s, t]) => [-484.7 + 0.522 * s + 0.853 * t, 687.8 + 0.853 * s - 0.522 * t]));   // (tools/stations/south_brisbane.py)
  C.addZone('central_station', [[-32, -62], [166, -62], [166, 5.5], [-32, 5.5]].map(([s, t]) => [322.1 - 0.7585084 * s + 0.6516633 * t, -385.58 + 0.6516633 * s + 0.7585084 * t]));   // (Central's pit and platforms: tools/stations/central.py)
  C.mark = (name, x, z, extra = {}) => C.landmarks.push({ name, x: +x.toFixed(1), z: +z.toFixed(1), ...extra });
  C.lamp = (hx, hz, y) => { if (y < 7 && C.underDeck(hx, hz)) return; const l = { x: hx, z: hz, y }; P.LAMPS.push(l); C.lamps.add(hx, hz, 0); KNOCK.lamp(l); };
  for (const [s, t] of [[263, 1.6], [306, 2.4], [344, 3.2], [377, 3], [412, 3.6]]) { const [x, z] = qeXZ(s, t); C.lamp(x, z, FOOT); C.occ.add(x, z, 0.6, 'lamp'); }   // (its masts light the street at night: spec.py MASTS)
  for (const [s, t, len] of [[301, -0.6, 4.6], [311, 0.4, 4.6], [338, 0.6, 4.6], [349, -0.6, 4.6], [360, 0.6, 4.6], [371, -0.4, 4.6], [381, 1.2, 4]]) { const [x, z] = qeXZ(s, t + 0.1); C.spawns.benches.push({ x, z, ry: Math.atan2(QE.N[0], QE.N[1]), kind: 'ledge', h: 0.5, fe: 0.22, len }); C.occ.add(x, z, 2.4, 'bench'); }   // (and people sit on its benches: spec.py BENCHES)

  const IDX = roadIndex(C);
  C.IDX = IDX;
  const timings = {};
  const T = (name, fn) => { const a = (typeof performance !== 'undefined' ? performance : Date).now(); fn(); timings[name] = Math.round((typeof performance !== 'undefined' ? performance : Date).now() - a); };

  // Landmarks first: they reserve their areas and lay out their own furniture.
  let cityHall = null, wheelRim = null, hideBuildings = [], groundPatches = [];
  T('kgs', () => { const r = buildKGS(C); if (r) { cityHall = r.cityHall; groundPatches.push(r.patch); } });
  T('mall', () => buildMall(C));
  T('wheel', () => { wheelRim = buildWheel(C); });
  T('brisbaneSign', () => buildBrisbaneSign(C));
  T('streetsBeach', () => { buildStreetsBeach(C); if (C.lagoonRing) groundPatches.push({ name: 'Streets Beach lagoon', ring: C.lagoonRing, mask: C.lagoonMask, y: FOOT + 0.025, water: true }); });
  T('arbour', () => buildGrandArbour(C));
  T('pagoda', () => { hideBuildings = buildPagoda(C); });
  T('eagleFigs', () => buildEagleFigs(C));
  T('gardensEdge', () => buildGardensEdge(C));
  T('gardensTrees', () => buildGardensTrees(C));
  T('mangroves', () => buildMangroves(C));
  T('promenadeFigs', () => buildPromenadeFigs(C));
  // the Wheel's boarding canopy is modelled with the Wheel; its OSM outline (building=roof, 5 m) would be a solid box
  if (C.wheelFrame && W.buildings.some(b => b.id === 1457041360)) hideBuildings.push(1457041360);
  // Crossing landings stay clear of clutter.
  for (const cr of W.crossings || []) for (const p of [cr.a, cr.b]) C.occ.add(p[0], p[1], 1.6, 'crossing');
  T('signals', () => buildSignals(C));
  T('busStops', () => buildBusStops(C));
  T('osmFurniture', () => buildOsmFurniture(C));
  T('osmTrees', () => buildOsmTrees(C));
  T('blades', () => buildStreetBlades(C));
  T('parking', () => buildParking(C));
  T('streetLights', () => buildExtraLights(C));
  T('streetTrees', () => buildExtraTrees(C));
  T('parkTrees', () => buildParkTrees(C));
  T('medianTrees', () => buildMedianTrees(C));
  T('signs', () => buildRoadSigns(C));
  T('controlSigns', () => buildControlSigns(C));
  T('scooters', () => buildScooters(C));
  T('loiter', () => buildLoiter(C));

  buildGrates(C);
  finishAtlas(C);
  for (const o of C.extra) scene?.add?.(o);
  const ms = Math.round((typeof performance !== 'undefined' ? performance : Date).now() - t0);
  return {
    spawns: C.spawns, updaters: C.updaters, lensMetas: C.lensMetas, extraObjects: C.extra,
    cityHall, wheelRim, hideBuildings, groundPatches,
    landmarks: C.landmarks, stats: { props: C.stats, trees: C.trees_by_kind, ms, timings, lamps: P.LAMPS.length },
    _debug: { trees: C.dbgTrees, zones: C.zones.map(z => ({ name: z.name, ring: z.ring })), blades: C.dbgBlades || [], signs: C.dbgSigns },
    // Phase 6A (src/osm/shops.js, src/osm/fill.js): plant / place more after decor, with the same trees, props and checks
    api: { plant: (kind, x, z, seed, opt) => plant(C, kind, x, z, seed, opt), put: C.put, circ: C.circ, excluded: C.excluded,
      free: (x, z, r) => !C.occ.hit(x, z, r) && !C.trees.hit(x, z, r), occupy: (x, z, r, kind = 'fill') => C.occ.add(x, z, r, kind),
      // Phase 6B: the drawn carriageway (not the 1 m raster) and a kerb-safe spot for a footprint of radius r (or null)
      onRoad: (x, z) => C.road.at(x, z), kerbGap: (x, z, maxD = 3) => C.road.gap(x, z, maxD), fit: C.fit },
    // (what the baked gameplay data keeps to make the scene parts and the api again: decorData / decorFromData below)
    _data: { grates: C.grates, bladeNames: C.bladeNames || [], wheel: C.wheelFrame ? { wx: C.wheelFrame.wx, wz: C.wheelFrame.wz } : null,
      occ: C.occ, trees: C.trees, zones: C.zones, road: DR.data },
  };
}
export { Grid as DecorGrid };                   // (the baked gameplay data's class registry: src/stream/gamedata.js)

/** the bake's side (src/stream/gamedata.js): decor's results as data */
export function decorData(D) {
  return { spawns: D.spawns, lensMetas: D.lensMetas, cityHall: D.cityHall, hideBuildings: D.hideBuildings, groundPatches: D.groundPatches,
    landmarks: D.landmarks, stats: D.stats, d: D._data };
}
/**
 * The phone's side: decor's scene parts (the fountain's jets, the Wheel, the tree grates, the atlas), the fountain's water,
 * and the api the game still asks in play (free / occupy / onRoad / kerbGap / excluded: src/characters2026_world.js) -
 * in the order buildDecor makes them. (plant / put / circ / fit build the city: not on the phone.)
 */
export function decorFromData(dd, W, scene, M) {
  ensureMaterials(M);
  const d = dd.d, extra = [], updaters = [];
  addKgsWater(W);
  let wheelRim = null;
  if (d.wheel) { const w = wheelScene(d.wheel.wx, d.wheel.wz); updaters.push(w.update); extra.push(w.root); wheelRim = w.rimMat; }
  if (d.grates.length) extra.push(gratesScene(M, d.grates));
  const au = atlasScene(M, d.bladeNames); if (au) updaters.push(au);
  for (const o of extra) scene?.add?.(o);
  const road = attachDrawnRoad(d.road, W), occ = d.occ, trees = d.trees, zones = d.zones;
  return {
    spawns: dd.spawns, updaters, lensMetas: dd.lensMetas, extraObjects: extra, cityHall: dd.cityHall, wheelRim, hideBuildings: dd.hideBuildings,
    groundPatches: dd.groundPatches, landmarks: dd.landmarks, stats: dd.stats, _debug: { trees: [], zones: [], blades: [], signs: [] },
    api: { excluded: (x, z) => { for (const zn of zones) if (x > zn.bb[0] && x < zn.bb[2] && z > zn.bb[1] && z < zn.bb[3] && W.pointInPoly(zn.ring, x, z)) return zn.name; return null; },
      free: (x, z, r) => !occ.hit(x, z, r) && !trees.hit(x, z, r), occupy: (x, z, r, kind = 'fill') => occ.add(x, z, r, kind),
      onRoad: (x, z) => road.at(x, z), kerbGap: (x, z, maxD = 3) => road.gap(x, z, maxD) },
  };
}

function buildGrates(C) {                 // all tree grates: one InstancedMesh (2 triangles each)
  const n = C.grates.length / 4;
  C.stats.treeGrates = n;
  if (!n) return;
  C.extra.push(gratesScene(C.M, C.grates));
}
/** the tree grates [x, y, z, ry, ...] -> their InstancedMesh (also made from the baked gameplay data) */
export function gratesScene(M, a) {
  const n = a.length / 4;
  const g = new THREE.PlaneGeometry(1.3, 1.3); g.rotateX(-Math.PI / 2);
  const im = new THREE.InstancedMesh(g, M.dc_grate, n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    m.compose(p.set(a[i * 4], a[i * 4 + 1], a[i * 4 + 2]), q.setFromAxisAngle(Y, a[i * 4 + 3]), one);
    im.setMatrixAt(i, m);
  }
  im.castShadow = false; im.receiveShadow = true; im.name = 'TreeGrates';
  im.computeBoundingSphere();
  return im;
}

// ------------------------------------------------------------------ road index: junctions, streets
function roadIndex(C) {
  const { W } = C;
  const car = W.roads.filter(r => r.play && CAR_TYPES.has(r.hw) && !(r.bridge && r.layer >= 1) && (r.layer || 0) >= 0);
  const nodes = new Map();
  for (const r of car) {
    const n = r.nodes.length;
    for (let i = 0; i < n; i++) {
      const id = r.nodes[i];
      let u = nodes.get(id);
      if (!u) nodes.set(id, u = { deg: 0, x: r.pts[i][0], z: r.pts[i][1], refs: [] });
      u.deg += (i > 0) + (i < n - 1);
      u.refs.push(r, i);                         // flat pairs: road, index
    }
  }
  const jgrid = new Grid(20);
  for (const u of nodes.values()) if (u.deg >= 3) jgrid.add(u.x, u.z, 0, 'j', u);
  const streets = car.filter(r => STREET_HW.has(r.hw) && !r.bridge && r.svc !== 'driveway');
  return { car, nodes, jgrid, streets, nearJunction: (x, z, r) => jgrid.hit(x, z, r) };
}

// Kerb frame at (x,z): nearest ground car road -> {road, n (road->point), kerb point, travel dir of the kerb lane}
function kerbFrame(C, x, z, maxD = 25) {
  const r = C.W.nearestRoad(x, z, maxD, true, {});
  if (!r) return null;
  r.kx = r.x + r.nx * r.half; r.kz = r.z + r.nz * r.half;
  const ow = r.road.oneway || 0;
  if (ow) { r.tx = r.dirx * ow; r.tz = r.dirz * ow; } else { r.tx = -r.nz; r.tz = r.nx; }   // left-hand traffic: kerb on the left
  r.gap = r.dist - r.half;
  return r;
}
const PAVED = new Set([3, 4, 12]);
const BAD = new Set([0, 1, 2, 6, 8, 10]);
// a bench (props.glb, ~1.8 x 0.6 m, long axis = local x) as two 0.35 m circles along its seat, like the other benches:
// one 0.5 m circle stopped you 0.2 m short of its front and let its ends poke into you
function benchCols(C, x, z, ry) {
  const ax = Math.cos(ry), az = -Math.sin(ry);
  C.circ(x + ax * 0.55, z + az * 0.55, 0.35, 0.8); C.circ(x - ax * 0.55, z - az * 0.55, 0.35, 0.8);
}

// ================================================================================================= trees
// Trunks/branches go to dc_atlas (bark cells), canopies + fronds to dc_leaves: two draw calls per 200 m chunk.
const TR = (C, g, cell = AT.bark) => C.B.add('dc_atlas', cellUV(g, cell));
function tStreet(C, x, z, y, s) {
  TR(C, cyl(0.14 * s, 0.2 * s, 3.4 * s, x, y, z, 6));
  const leaf = sr() < 0.5 ? 'tree' : 'tree2';
  leafy(C.B, leaf, 2.4 * s, x, y + 5 * s, z);
  leafy(C.B, leaf, 1.8 * s, x + 1.2 * s, y + 4.4 * s, z + 0.6 * s);
  leafy(C.B, leaf, 1.7 * s, x - 1.1 * s, y + 4.6 * s, z - 0.8 * s);
  C.circ(x, z, 0.25 * s, 3);
}
function tPlane(C, x, z, y, s) {           // pale mottled trunk, open broad canopy (Adelaide / Albert St)
  // the big CBD street trees (s > 1.2, see STREET_TREE_S) get five limbs: a wide crown that closes over the footpath
  const h0 = 3.4 * s, a0 = sr(0, TAU), nb = s > 1.2 ? 5 : 3;
  TR(C, cyl(0.13 * s, 0.2 * s, h0, x, y, z, 7), AT.pale);
  for (let k = 0; k < nb; k++) {
    const a = a0 + k * TAU / nb + sr(-0.3, 0.3), reach = (nb > 3 ? sr(1.6, 2.2) : 1.7) * s;
    const ex = x + Math.cos(a) * reach, ez = z + Math.sin(a) * reach, ey = y + h0 + (nb > 3 ? sr(1.9, 2.6) : 2.3) * s;
    if (nb > 3) {                            // a limb rises first, then leans out, with foliage at the elbow: five straight
      const mx = x + Math.cos(a) * reach * 0.4, mz = z + Math.sin(a) * reach * 0.4, my = y + h0 + (ey - y - h0) * 0.62;   // spokes read as a coat hanger
      TR(C, beam([x, y + h0 - 0.25, z], [mx, my, mz], 0.15 * s), AT.pale);
      TR(C, beam([mx, my, mz], [ex, ey, ez], 0.11 * s), AT.pale);
      leafy(C.B, 'tree', sr(1.1, 1.4) * s, (mx + ex) / 2, my + 0.5 * s, (mz + ez) / 2, 0.6);
    } else TR(C, beam([x, y + h0 - 0.25, z], [ex, ey, ez], 0.15 * s), AT.pale);
    leafy(C.B, 'tree', sr(1.8, 2.3) * s, ex, ey + 0.9 * s, ez, 0.6);
  }
  leafy(C.B, 'tree', 2.3 * s, x, y + h0 + 4 * s, z, 0.55);
  C.circ(x, z, 0.22 * s, 3);
}
function tNarrow(C, x, z, y, s) {          // dense dark evergreen crown (Edward St: lilly pilly / tuckeroo)
  TR(C, cyl(0.1 * s, 0.15 * s, 2.6 * s, x, y, z, 6));
  leafy(C.B, 'tree2', 1.75 * s, x, y + 3.9 * s, z, 0.95);
  leafy(C.B, 'tree2', 1.55 * s, x + sr(-0.3, 0.3), y + 5.5 * s, z + sr(-0.3, 0.3), 0.95);
  leafy(C.B, 'tree2', 1.1 * s, x, y + 6.9 * s, z, 0.95);
  C.circ(x, z, 0.18 * s, 3);
}
function tMall(C, x, z, y, s) {            // tall, pale, clear-trunked Mall trees
  const h0 = 6 * s, a0 = sr(0, TAU);
  TR(C, cyl(0.14 * s, 0.24 * s, h0, x, y, z, 7), AT.pale);
  for (let k = 0; k < 3; k++) {
    const a = a0 + k * 2.1, ex = x + Math.cos(a) * 1.6 * s, ez = z + Math.sin(a) * 1.6 * s, ey = y + h0 + 2.6 * s;
    TR(C, beam([x, y + h0 - 0.4, z], [ex, ey, ez], 0.13 * s), AT.pale);
    leafy(C.B, 'tree', sr(1.6, 2.1) * s, ex, ey + 0.8 * s, ez, 0.65);
  }
  leafy(C.B, 'tree', 2.0 * s, x, y + h0 + 4.4 * s, z, 0.6);
}
function tRaintree(C, x, z, y, s) {        // broad umbrella canopy (raintree / poinciana, South Bank lawns)
  const h0 = 2.6 * s, a0 = sr(0, TAU);
  TR(C, cyl(0.28 * s, 0.4 * s, h0, x, y, z, 8));
  for (let k = 0; k < 4; k++) {
    const a = a0 + k * 1.57 + sr(-0.25, 0.25), r = sr(3, 4) * s, ex = x + Math.cos(a) * r, ez = z + Math.sin(a) * r, ey = y + sr(4.6, 5.4) * s;
    TR(C, beam([x, y + h0 - 0.3, z], [ex, ey, ez], 0.26 * s));
    leafy(C.B, 'tree', sr(2.6, 3.1) * s, ex, ey + 1 * s, ez, 0.42);
  }
  leafy(C.B, 'tree', 3.2 * s, x, y + 6.4 * s, z, 0.4);
  C.circ(x, z, 0.42 * s, 3);
}
function tConifer(C, x, z, y, s) {         // hoop pine / kauri: tall straight trunk with tiered tufts (Anzac Square)
  const H = 17 * s;
  TR(C, cyl(0.12 * s, 0.34 * s, H, x, y, z, 7));
  for (let k = 0; k < 6; k++) leafy(C.B, 'tree2', (3.1 - k * 0.42) * s, x + sr(-0.4, 0.4), y + (6 + k * 1.9) * s, z + sr(-0.4, 0.4), 0.3);
  leafy(C.B, 'tree2', 0.9 * s, x, y + H + 0.3, z, 0.9);
  C.circ(x, z, 0.35 * s, 3);
}
// Tapered open 7-sided trunk from a to b (radius r0 at a, r1 at b), uv v along the trunk so the atlas's leaf-scar rings
// wrap round it. The square beam() it replaces read as a stack of boxes with rings running every which way.
const _Y = new THREE.Vector3(0, 1, 0);
function trunkSeg(a, b, r0, r1) {
  const A = new THREE.Vector3(...a), D = new THREE.Vector3(...b).sub(A), len = D.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, 7, 1, true);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_Y, D.divideScalar(len)));
  g.translate(A.x, A.y, A.z);
  return g;
}
function tPalm(C, x, z, y, h) {
  const lean = [sr(-0.8, 0.8), sr(-0.8, 0.8)];
  let px = x, pz = z, py = y;
  for (let i = 1; i <= 5; i++) {
    const t = i / 5, nx = x + lean[0] * t * t * 2, nz = z + lean[1] * t * t * 2, ny = y + h * t;
    TR(C, trunkSeg([px, py, pz], [nx, ny, nz], 0.19 - (t - 0.2) * 0.05, 0.19 - t * 0.05), AT.palm);
    px = nx; py = ny; pz = nz;
  }
  for (let i = 0; i < 9; i++) C.B.add('dc_leaves', frondGeo(1.4, 4.8, Math.PI / 2 + sr(0.05, 0.6), i / 9 * TAU + sr(0, 0.5), px, py, pz));
  TR(C, sphere(0.45, px, py, pz, 0), AT.palm);
  C.circ(x, z, 0.21, 5);                     // the trunk is 0.19 m at the base (0.35 stopped you 0.16 m short)
}
function tRoyalPalm(C, x, z, y, h) {       // Roystonea: straight smooth grey column, green crownshaft
  TR(C, cyl(0.28, 0.36, h * 0.84, x, y, z, 8), AT.royal);
  C.B.add('dc_leaves', solidLeaf(cyl(0.24, 0.28, h * 0.16, x, y + h * 0.84, z, 8), 'tree'));
  for (let i = 0; i < 10; i++) C.B.add('dc_leaves', frondGeo(1.3, 4.6, Math.PI / 2 + sr(-0.35, 0.5), i / 10 * TAU + sr(0, 0.4), x, y + h, z));
  C.circ(x, z, 0.4, 5);
}
function tPandanus(C, x, z, y, s) {        // screw pine: leaning stems on prop roots, spiky crowns
  const n = 2 + Math.floor(sr(0, 2.99));
  for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; TR(C, beam([x + Math.cos(a) * 0.7 * s, y, z + Math.sin(a) * 0.7 * s], [x, y + 1.2 * s, z], 0.07 * s), AT.palm); }
  for (let k = 0; k < n; k++) {
    const a = sr(0, TAU), r = sr(1.2, 2.4) * s, ex = x + Math.cos(a) * r, ez = z + Math.sin(a) * r, ey = y + sr(3, 4.6) * s;
    TR(C, trunkSeg([x, y + 1, z], [ex, ey, ez], 0.12 * s, 0.09 * s), AT.palm);   // round stems (were 22 cm square beams)
    for (let i = 0; i < 12; i++) C.B.add('dc_leaves', frondGeo(0.5 * s, 2.3 * s, sr(0.25, 1.25), i / 12 * TAU + sr(0, 0.4), ex, ey, ez));
  }
  C.circ(x, z, 0.6 * s, 3);
}
function tFig(C, x, z, y, s) {             // Moreton Bay fig: huge, low, buttressed
  TR(C, cyl(0.9 * s, 1.4 * s, 5 * s, x, y, z, 9), AT.fig);
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * TAU;
    TR(C, beam([x + Math.cos(a) * 2.2 * s, y, z + Math.sin(a) * 2.2 * s], [x + Math.cos(a) * 0.5 * s, y + 3 * s, z + Math.sin(a) * 0.5 * s], 0.6 * s, 0.25 * s), AT.fig);
    TR(C, beam([x, y + 4.5 * s, z], [x + Math.cos(a + 0.4) * 5 * s, y + 7.5 * s, z + Math.sin(a + 0.4) * 5 * s], 0.5 * s), AT.fig);
  }
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * TAU, r = sr(3, 6.5) * s;
    leafy(C.B, 'fig', sr(3.1, 4.2) * s, x + Math.cos(a) * r, y + sr(8, 10.5) * s, z + Math.sin(a) * r, 0.55);
  }
  leafy(C.B, 'fig', 5 * s, x, y + 11 * s, z, 0.6);
  // aerial roots: a few prop-root pillars from the limbs down into the ground beside the trunk (hanging free from 1.5 m
  // up they read as a ring of black poles)
  for (let i = 0; i < 3; i++) { const a = sr(0, TAU), r = sr(1.9, 3.2) * s; TR(C, cyl(0.07, 0.11, 6.5 * s, x + Math.cos(a) * r, y, z + Math.sin(a) * r, 5), AT.fig); }
  C.circ(x, z, 1.5 * s, 6);
}
function tJacaranda(C, x, z, y, s) {
  TR(C, cyl(0.18 * s, 0.28 * s, 2.6 * s, x, y, z, 6));
  TR(C, beam([x, y + 2.4 * s, z], [x + 1.4 * s, y + 4.6 * s, z + 0.4 * s], 0.22 * s));
  TR(C, beam([x, y + 2.4 * s, z], [x - 1.2 * s, y + 4.4 * s, z - 0.6 * s], 0.22 * s));
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * TAU + sr(0, 1);
    leafy(C.B, i % 3 === 2 ? 'tree' : 'jacaranda', sr(1.6, 2.3) * s, x + Math.cos(a) * 2 * s, y + sr(4.8, 6) * s, z + Math.sin(a) * 2 * s, 0.55);
  }
  leafy(C.B, 'jacaranda', 2.2 * s, x, y + 6.2 * s, z, 0.5);
  C.circ(x, z, 0.3 * s, 3);
}
function tBottle(C, x, z, y, s) {          // Queensland bottle tree
  const g = new THREE.LatheGeometry([
    new THREE.Vector2(0.01, 0), new THREE.Vector2(0.9, 0), new THREE.Vector2(1.25, 1.2), new THREE.Vector2(1.1, 2.6),
    new THREE.Vector2(0.55, 3.8), new THREE.Vector2(0.3, 4.6), new THREE.Vector2(0.01, 4.8)].map(v => v.multiplyScalar(s)), 10);
  g.translate(x, y, z);
  TR(C, g, AT.pale);                                                    // smooth pale grey-green bark (it read as a dark cocoon)
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * TAU;
    TR(C, beam([x, y + 4.3 * s, z], [x + Math.cos(a) * 1.8 * s, y + 5.8 * s, z + Math.sin(a) * 1.8 * s], 0.14 * s));
    leafy(C.B, 'bottle', 1.2 * s, x + Math.cos(a) * 1.9 * s, y + 6.1 * s, z + Math.sin(a) * 1.9 * s, 0.6);
  }
  C.circ(x, z, 1.1 * s, 4);
}
// Plant a tree of `kind` (deterministic per seed).
function plant(C, kind, x, z, seed, opt = {}) {
  if (C.underDeck && C.underDeck(x, z, 3)) return;   // under / against a raised overpass
  // under / against an elevated deck lower than a tree (map faults f0051: trees through the Riverside Expressway)
  if (opt.y === undefined && C.W && C.W._elevDeckLow && C.W._elevDeckLow(x, z, 3) < 16) { C.stats.treeUnderDeck = (C.stats.treeUnderDeck || 0) + 1; return; }
  // (no crown in a train: 2026-11-08, a plane on the Roma St viaduct, a rain tree on the Merivale approach - the camera rode through the leaves)
  if (C.W && C.W._railClear) { const tc = TREE_CROWN[kind] || TREE_CROWN.street, g0 = opt.y ?? C.gy(x, z); if (C.W._railClear(x, z, g0 + tc.lo, g0 + tc.h, tc.r)) { C.stats.treeOnRail = (C.stats.treeOnRail || 0) + 1; return; } }
  // trunk clear of the drawn kerb (street audit 2026-10-04: street trees by the raster kerb stood in the gutter)
  if (opt.y === undefined && C.fit) {
    // a fig's buttress and prop roots reach ~2.2 x its scale from the trunk (tFig): on a kerbside footpath too narrow
    // for them they ran into the gutter (Creek St, Elizabeth St), so a fig that doesn't fit becomes a narrow street tree
    const big = kind === 'fig' ? 1.9 : kind === 'figSmall' ? 1.2 : 0;
    let f = C.fit(x, z, big || 0.3, 0.35);
    if (!f && big) { kind = 'narrow'; f = C.fit(x, z, 0.3, 0.35); C.stats.figsNarrowed = (C.stats.figsNarrowed || 0) + 1; }
    if (!f) { C.stats.treesOffKerbDropped = (C.stats.treesOffKerbDropped || 0) + 1; return; }
    if (f[0] !== x || f[1] !== z) { C.stats.treesOffKerbMoved = (C.stats.treesOffKerbMoved || 0) + 1; [x, z] = f; }
  }
  srand(hsh(seed) || 1);
  // (an iPhone plants six trees in ten: trees are most of the city's vertices and the tab has ~1.5 GB for everything)
  if (DETAIL.foliage < 0.5 && !opt.keep && sr(0, 1) > 0.6) { C.stats.treesSkippedPhone = (C.stats.treesSkippedPhone || 0) + 1; return; }
  const y = opt.y ?? C.gy(x, z), s = (opt.s ?? sr(0.9, 1.15)) * (opt.mul || 1);
  C.trees_by_kind[kind] = (C.trees_by_kind[kind] || 0) + 1;
  KNOCK.begin('tree', x, y, z, 0, { species: kind, s });
  switch (kind) {
    case 'plane': tPlane(C, x, z, y, s); break;
    case 'narrow': tNarrow(C, x, z, y, s); break;
    case 'mallTree': tMall(C, x, z, y, s); break;
    case 'raintree': tRaintree(C, x, z, y, s * 1.05); break;
    case 'conifer': tConifer(C, x, z, y, s); break;
    case 'palm': tPalm(C, x, z, y, opt.h ?? sr(8, 12.5)); break;
    case 'royalPalm': tRoyalPalm(C, x, z, y, opt.h ?? sr(14, 18)); break;
    case 'pandanus': tPandanus(C, x, z, y, s); break;
    case 'fig': tFig(C, x, z, y, opt.s ?? sr(0.7, 1.0)); break;
    case 'figSmall': tFig(C, x, z, y, opt.s ?? sr(0.45, 0.6)); break;
    case 'jacaranda': tJacaranda(C, x, z, y, s); break;
    case 'bottle': tBottle(C, x, z, y, opt.s ?? sr(0.9, 1.2)); break;
    default: tStreet(C, x, z, y, s);
  }
  KNOCK.end();
  C.trees.add(x, z, 0, kind);
  C.dbgTrees.push([+x.toFixed(1), +z.toFixed(1), kind, +y.toFixed(3)]);   // (y: tools/audit_streets.mjs)
  C.occ.add(x, z, kind === 'fig' ? 2 : 0.8, 'tree');
  // square charcoal tree grate on paved footpaths (REFERENCE: Edward St / Adelaide St): one InstancedMesh for all
  if (opt.grate) C.grates.push(x, y + 0.006, z, alongRy(opt.grate[0], opt.grate[1]));
}
// city pass: the species the Street View references show (04_adelaide_kgs_*, 05b_albert_st_*: pale mottled plane-type
// trunks; 06_edward_st_*: dense dark narrow crowns; 16_creek_st_214, 17_george_st_south_*: open broad crowns). The name
// hash gave Adelaide / Albert the dark crowns and Edward the pale trunks.
const STREET_TREE = { 'Adelaide Street': 'plane', 'Albert Street': 'plane', 'Edward Street': 'narrow', 'Creek Street': 'plane', 'George Street': 'plane' };
// How big the CBD street trees are, by street. Measured against the Street View references: Adelaide (04_adelaide_*) and
// George St south (17_*) have 12-15 m trees whose crowns meet over the road, Edward's (06_*) are tall narrow columns to the
// 4th floor, Creek St (16_creek_st_214) has young slim ones. The old one-size trees were ~9 m with 7 m crowns: the
// references' dappled tunnels read as a bare street lined with lollipops.
const STREET_TREE_S = { 'Adelaide Street': 1.45, 'George Street': 1.4, 'Edward Street': 1.45, 'Albert Street': 1.3, 'Queen Street': 1.3,
  'Elizabeth Street': 1.3, 'Ann Street': 1.3, 'Charlotte Street': 1.3, 'Mary Street': 1.25, 'Margaret Street': 1.3, 'Alice Street': 1.4,
  'Turbot Street': 1.25, 'Wickham Terrace': 1.3, 'William Street': 1.3, 'Creek Street': 1.0 };
const SIZED = new Set(['plane', 'narrow', 'street', 'jacaranda']);
function streetMul(C, road, x, z, kind) {
  if (!CITY_PASS || !SIZED.has(kind) || !road || C.W.side(x, z) !== 1) return 1;
  return STREET_TREE_S[road.name] ?? 1.2;
}
// Street View (street check 2026-10-02): no real street is one species end to end. Queen St east mixes palms and
// figs into its rows, Charlotte St gums and figs, Ann St a bit of everything. A street's own species keeps ~70% of
// its trees; the rest come from its mix (or the default CBD mix), chosen per tree.
const STREET_MIX = {
  'Queen Street': [['palm', 0.3], ['figSmall', 0.2], ['plane', 0.5]],
  'Charlotte Street': [['plane', 0.5], ['figSmall', 0.3], ['narrow', 0.2]],
  'Ann Street': [['narrow', 0.4], ['plane', 0.3], ['palm', 0.15], ['figSmall', 0.15]],
};
const CBD_MIX = [['narrow', 0.35], ['plane', 0.3], ['figSmall', 0.2], ['palm', 0.15]];
function pickMix(mix, u) { let a = 0; for (const [k, w] of mix) { a += w; if (u < a) return k; } return mix[mix.length - 1][0]; }
function streetVariant(C, road, x, z) {
  const side = C.W.side(x, z);
  const h = hsh('sv' + (road && road.name ? road.name : road ? road.id : 0));
  if (!road || !road.name) return (h & 1) ? 'street' : 'narrow';
  if (side === 1 && CITY_PASS) {
    const u = u01('mix' + Math.round(x) + '_' + Math.round(z));
    if (STREET_MIX[road.name]) return pickMix(STREET_MIX[road.name], u);
    if (u < 0.3) return pickMix(CBD_MIX, u / 0.3);
    if (STREET_TREE[road.name]) return STREET_TREE[road.name];
  }
  if (side === 1) return ['plane', 'plane', 'narrow', 'narrow', 'plane', 'street', 'narrow'][h % 7];
  return ['street', 'plane', 'narrow', 'jacaranda', 'street', 'raintree'][h % 6];
}
// a tree's crown, roughly (m: its underside and top over the ground, its reach from the trunk) - for the line's clearance
const TREE_CROWN = Object.freeze({ street: { lo: 2.5, h: 9, r: 2.8 }, narrow: { lo: 2.5, h: 8, r: 1.8 }, plane: { lo: 3, h: 13, r: 4 }, mallTree: { lo: 2.5, h: 8, r: 2.5 },
  raintree: { lo: 3, h: 15, r: 6 }, conifer: { lo: 1, h: 14, r: 2.5 }, palm: { lo: 6, h: 13, r: 3 }, royalPalm: { lo: 12, h: 18, r: 3 }, pandanus: { lo: 1, h: 6, r: 2.5 },
  fig: { lo: 3, h: 18, r: 8 }, figSmall: { lo: 2.5, h: 11, r: 5 }, jacaranda: { lo: 2.5, h: 10, r: 4.5 }, bottle: { lo: 1, h: 8, r: 2.5 } });
/** the line's clearance (data/overrides/rail_clear.json): (x, z, crown underside, top, reach) -> true if that crown would stand in a train's space
 *  (1.45 m either side of a track the trains run on, the rail to 4.6 m over it) */
export function railClearTest(segs) {
  const G = 32, grid = new Map(), n = segs.length / 6;
  for (let i = 0; i < n; i++) { const o = i * 6, x0 = Math.min(segs[o], segs[o + 2]) - 12, x1 = Math.max(segs[o], segs[o + 2]) + 12, z0 = Math.min(segs[o + 1], segs[o + 3]) - 12, z1 = Math.max(segs[o + 1], segs[o + 3]) + 12;
    for (let a = Math.floor(x0 / G); a <= Math.floor(x1 / G); a++) for (let b = Math.floor(z0 / G); b <= Math.floor(z1 / G); b++) { const k = a * 100003 + b; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(o); } }
  return (x, z, lo, hi, r) => {
    const l = grid.get(Math.floor(x / G) * 100003 + Math.floor(z / G)); if (!l) return false;
    for (const o of l) {
      const ax = segs[o], az = segs[o + 1], dx = segs[o + 2] - ax, dz = segs[o + 3] - az, L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) > r + 1.45) continue;
      if (hi > segs[o + 4] - 0.3 && lo < segs[o + 5] + 4.6) return true;
    }
    return false;
  };
}
function treeKind(C, p) {
  const { W } = C;
  const sp = (p.sp || '').toLowerCase();
  if (sp) {
    if (/jacaranda/.test(sp)) return 'jacaranda';
    if (/benjamina/.test(sp)) return 'figSmall';
    if (/ficus|fig/.test(sp)) return 'fig';
    if (/roystonea/.test(sp)) return 'royalPalm';
    if (/archontophoenix|livistona|washingtonia|syagrus|phoenix|cocos|wodyetia|dypsis|howea|caryota|bismarckia|palm/.test(sp)) return 'palm';
    if (/brachychiton/.test(sp)) return 'bottle';
    if (/araucaria|agathis|pinus|podocarpus|callitris/.test(sp)) return 'conifer';
    if (/pandanus/.test(sp)) return 'pandanus';
    if (/delonix|samanea|albizia|peltophorum/.test(sp)) return 'raintree';
    if (/eucalypt|corymbia|platanus|lagerstroemia|angophora/.test(sp)) return 'plane';
    if (/syzygium|waterhousea|cupaniopsis|tristaniopsis|lophostemon|harpullia|buckinghamia/.test(sp)) return 'narrow';
  }
  const u = u01('tk' + p.id), code = W.surfaceAt(p.x, p.z), area = W.areaAt(p.x, p.z), an = area ? area.name : '';
  if (/Anzac Square/.test(an)) return u < 0.45 ? 'bottle' : u < 0.8 ? 'conifer' : 'fig';
  if (/King George Square|Brisbane City Hall/.test(an)) return 'palm';
  if (code === 12) return 'mallTree';
  // the Eagle St figs: huge Moreton Bay figs in the fenced median gardens (07b_eagle_st_*)
  if ((code === 13 || code === 5) && W.nearestNamedRoad(p.x, p.z, 'Eagle Street', 16)) return 'fig';
  if (PAVED.has(code) || code === 11) {
    const r = W.nearestRoad(p.x, p.z, 14, true, {});
    if (r) return streetVariant(C, r.road, p.x, p.z);
  }
  // South Bank parkland: figs and palms (street check, Little Stanley St: the spiky pandanus read as the park's main tree)
  if (W.inSouthBank(p.x, p.z)) return u < 0.28 ? 'palm' : u < 0.32 ? 'pandanus' : u < 0.52 ? 'raintree' : u < 0.8 ? 'fig' : u < 0.9 ? 'jacaranda' : 'street';
  if (code === 5 || code === 13 || (area && area.park)) return u < 0.28 ? 'raintree' : u < 0.44 ? 'fig' : u < 0.6 ? 'jacaranda' : u < 0.78 ? 'street' : u < 0.9 ? 'palm' : 'bottle';
  return u < 0.5 ? 'plane' : 'narrow';
}
function buildOsmTrees(C) {
  const { W } = C;
  for (const p of W.pointsOf('tree')) {
    if (!W.inPlay(p.x, p.z)) continue;
    let x = p.x, z = p.z, c = C.code(x, z);
    if (c === 2 || c === 8 || c === 6 || c === 0) continue;
    if (c === 1 || c === 10) { const s = W.snapWalkable(x, z, 3, {}, false); if (!s) continue; x = s.x; z = s.z; c = C.code(x, z); }
    if (C.trees.hit(x, z, 1.5)) continue;
    const zn = C.excluded(x, z);
    if (zn === 'mall' || zn === 'queen_mall_east' || zn === 'kgs' || zn === 'arbour' || zn === 'wheel' || zn === 'pagoda' || zn === 'sign') continue;
    const kind = treeKind(C, p);
    // furniture went down first: a trunk through a bench, a bin or a shelter roof reads as broken (street audit 2026-10-04)
    if (C.occ.hit(x, z, kind === 'fig' ? 1.6 : kind === 'figSmall' ? 1.0 : 0.45)) { C.stats.osmTreesOnFurniture = (C.stats.osmTreesOnFurniture || 0) + 1; continue; }
    let grate = null, mul = 1;
    if (SIZED.has(kind) && (PAVED.has(c) || c === 11)) { const r = W.nearestRoad(x, z, 14, true, {}); if (r) mul = streetMul(C, r.road, x, z, kind); }
    if ((PAVED.has(c) || (c === 11 && CITY_PASS && !onCycleway(W, x, z))) && kind !== 'mallTree' && kind !== 'fig') {
      const r = W.nearestRoad(x, z, 20, false, {});
      grate = r ? [r.dirx, r.dirz] : [1, 0];
    }
    plant(C, kind, x, z, p.id, { grate, mul });
  }
}
function buildExtraTrees(C) {
  const { W, IDX } = C;
  let n = 0;
  const probe = {};
  for (const r of IDX.streets) {
    if (r.hw === 'service') continue;
    const cbd = W.side(r.pts[0][0], r.pts[0][1]) === 1;
    // CBD rows at ~11 m (REFERENCE: 8-12 m, canopies meeting over two-lane streets; 17 m read as a bare street)
    const step = cbd ? (CITY_PASS ? 11 + (hsh(r.id) % 3) - 1 : 17 + (hsh(r.id) % 5) - 2) : 21 + (hsh(r.id) % 5) - 2;
    for (const sg of [1, -1]) {
      walkLine(r.pts, step, u01('et' + r.id + sg) * step, (x, z, dx, dz) => {
        // real rows have gaps (driveways, awning posts, a tree that died): leave about one slot in six empty
        if (cbd && CITY_PASS && u01('gap' + Math.round(x) + '_' + Math.round(z) + sg) < 0.16) return;
        const nx = dz * sg, nz = -dx * sg;
        // stand 1.1 m back from the painted kerb, not from the OSM half-width: centrelines sit off-centre on the wider
        // carriageways (Adelaide St: 1.5 m to one kerb, 5.5 m to the other), which put every tree on one side in the road
        let kd = -1;
        for (let d = 0.5; d <= r.w / 2 + 8; d += 0.5) { const q = C.code(x + nx * d, z + nz * d); if (q !== 2 && q !== 8) { kd = d; break; } }
        if (kd < 0) return;
        const off = kd + 1.1;
        // a bus stop, light pole, sign or driveway on the exact spot used to drop the tree (gappy rows, e.g. Adelaide St
        // at KGS): slide it up to 6 m along the kerb instead (REFERENCE top 10 #4: near-continuous rows at 8-12 m)
        for (const sh of [0, 3, -3, 6, -6]) {
          const tx = x + nx * off + dx * sh, tz = z + nz * off + dz * sh;
          if (!W.inPlay(tx, tz)) return;
          const c = C.code(tx, tz);
          // 11 = path: the CBD's sidewalks are mapped as separate footways, so most of the kerbside strip rasterised as
          // path and was skipped (913 of 1,700 CBD kerb slots). Take it, except on a cycleway (CityLink on Elizabeth St).
          if (!(c === 3 || c === 4 || c === 5 || c === 13 || (c === 11 && CITY_PASS && !onCycleway(W, tx, tz)))) continue;
          const c2 = C.code(tx + nx * 2.2, tz + nz * 2.2);
          if (c2 === 6 || c2 === 1 || c2 === 0 || c2 === 2 || c2 === 8) continue;       // footpath too narrow for a tree
          if (IDX.nearJunction(tx, tz, 11)) continue;
          if (C.trees.hit(tx, tz, 8)) return;
          if (C.occ.hit(tx, tz, 1.2)) continue;
          if (C.excluded(tx, tz)) continue;
          const k = W.nearestRoad(tx, tz, 20, true, probe);
          if (!k || (k.road !== r && k.dist - k.half < 0.7)) continue;
          const kind = streetVariant(C, r, tx, tz);
          plant(C, kind, tx, tz, 'x' + r.id + '_' + Math.round(tx) + '_' + Math.round(tz), { grate: PAVED.has(c) || (c === 11 && CITY_PASS) ? [dx, dz] : null, mul: streetMul(C, r, tx, tz, kind) });
          n++;
          return;
        }
      });
    }
  }
  C.stats.extraTrees = n;
}
// Is (x,z) on a cycleway ribbon (the raster paints footways and cycleways alike as 11 = path)?
const _cyc = {};
function onCycleway(W, x, z) {
  const h = W.nearestRoad(x, z, 2.5, false, _cyc);
  return !!(h && h.road && h.road.hw === 'cycleway');
}
// Groves in the parks. OSM maps only a fraction of the trees (111 in all of South Bank), so the Parklands read as bare
// lawn and clay paving where the real place is lush (14_wheel_*, 12_streets_beach_*). Scatter trees on lawn and garden
// beds, clustered by a low-frequency noise so open lawns stay open, never on paths, near walls or in the landmark zones.
function buildParkTrees(C) {
  const { W } = C;
  const b = W.bbox, CELL = 10;
  const vnoise = (x, z) => {             // smooth value noise, ~70 m features
    const fx = x / 70, fz = z / 70, ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz;
    const h = (i, j) => u01('pg' + i + '_' + j);
    const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
    return (h(ix, iz) * (1 - sx) + h(ix + 1, iz) * sx) * (1 - sz) + (h(ix, iz + 1) * (1 - sx) + h(ix + 1, iz + 1) * sx) * sz;
  };
  const SB = ['raintree', 'fig', 'narrow', 'narrow', 'street', 'raintree', 'palm', 'pandanus', 'jacaranda', 'figSmall'];
  const PARK = ['raintree', 'fig', 'plane', 'narrow', 'jacaranda', 'street', 'bottle', 'conifer', 'raintree', 'plane'];
  const clear = (x, z, d) => { for (const [ox, oz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) { const c = C.code(x + ox, z + oz); if (c === 6 || c === 2 || c === 8 || c === 1 || c === 10 || c === 0) return false; } return true; };
  // Centenary Place is a park of huge old Moreton Bay figs with wide canopies over the lawn, a few palms (street pass
  // batches 9-10, Queen St s 1309-1423): a fig grove on a 21 m grid where the lawn is clear, before the general groves.
  // Their places are estimated (the views show the kind and the size, not each trunk).
  let figs = 0;
  for (let x = 772; x < 890; x += 21) for (let z = -950; z < -795; z += 21) {
    const jx = x + (u01('cpx' + x + '_' + z) - 0.5) * 8, jz = z + (u01('cpz' + x + '_' + z) - 0.5) * 8;
    const c = C.code(jx, jz);
    if (c !== 5 && c !== 13) continue;
    if (!/Centenary Place/.test((W.areaAt(jx, jz) || {}).name || '')) continue;
    if (!clear(jx, jz, 4.5) || C.trees.hit(jx, jz, 9) || C.occ.hit(jx, jz, 2.5) || C.excluded(jx, jz)) continue;
    const u = u01('cpk' + x + '_' + z);
    plant(C, u < 0.85 ? 'fig' : 'palm', jx, jz, 'cent' + x + '_' + z, { s: 1.2 + u * 0.3 });
    figs++;
  }
  C.stats.centenaryFigs = figs;
  const cand = [];
  for (let gx = Math.floor(b.x0 / CELL); gx * CELL < b.x1; gx++) for (let gz = Math.floor(b.z0 / CELL); gz * CELL < b.z1; gz++) {
    const c0 = C.code((gx + 0.5) * CELL, (gz + 0.5) * CELL);      // cheap reject before hashing (most cells are not lawn)
    if (c0 !== 5 && c0 !== 13) continue;
    const x = (gx + 0.15 + u01('px' + gx + '_' + gz) * 0.7) * CELL, z = (gz + 0.15 + u01('pz' + gx + '_' + gz) * 0.7) * CELL;
    const c = C.code(x, z);
    if (c !== 5 && c !== 13) continue;
    const sb = W.inSouthBank(x, z), area = sb ? null : W.areaAt(x, z);
    if (!sb && !(area && area.park)) continue;
    const dens = vnoise(x, z);
    if (dens < (sb ? 0.42 : 0.52) || u01('pp' + gx + '_' + gz) > (sb ? 0.75 : 0.4)) continue;
    if (!W.inPlay(x, z)) continue;
    cand.push([u01('po' + gx + '_' + gz) * (sb ? 0.5 : 1), x, z, sb, gx, gz]);   // South Bank first, then random order
  }
  cand.sort((a, b) => a[0] - b[0]);
  let n = 0;
  for (const [, x, z, sb, gx, gz] of cand) {
    if (n >= 460) break;              // budget: ~20% more trees city-wide
    if (!clear(x, z, 3.5) || !clear(x, z, 1.6)) continue;
    if (C.trees.hit(x, z, sb ? 8 : 10) || C.occ.hit(x, z, 2) || C.excluded(x, z)) continue;
    const u = u01('pk' + gx + '_' + gz), list = sb ? SB : PARK;
    plant(C, list[Math.floor(u * list.length)], x, z, 'park' + gx + '_' + gz);
    n++;
  }
  C.stats.parkTrees = n; C.stats.parkTreeCandidates = cand.length;
}
// Median trees (city pass): the Grey St boulevard's planted median carries a row of tall, clear-trunked trees
// (11_grey_st_148, 11_grey_st_238). Walk each South Bank median ring (ground.js findMedians, shared as W._cityMedians)
// every 6 m, step half the strip width inwards to its spine and keep a tree every ~12 m there.
function buildMedianTrees(C) {
  const { W } = C, rings = CITY_PASS ? (W._cityMedians || []) : [];
  let n = 0;
  for (let mi = 0; mi < rings.length; mi++) {
    const ring = rings[mi], m = ring.length;
    let A = 0, P = 0, cx = 0, cz = 0;
    for (let i = 0, j = m - 1; i < m; j = i++) { A += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]; P += Math.hypot(ring[i][0] - ring[j][0], ring[i][1] - ring[j][1]); cx += ring[i][0] / m; cz += ring[i][1] / m; }
    A = Math.abs(A / 2);
    const w = 2 * A / P;
    if (A < 120 || w < 3.2 || W.side(cx, cz) !== 2) continue;       // south of the river: Grey St, Vulture St (not the precinct test)
    walkLine(ring.concat([ring[0]]), 6, 3, (x, z, dx, dz) => {
      for (const sg of [1, -1]) {
        const tx = x + dz * sg * w / 2, tz = z - dx * sg * w / 2;
        if (!W.pointInPoly(ring, tx, tz)) continue;
        const c = C.code(tx, tz);
        // 7 m: spaces the row ~12 m along the 6 m walk and ignores the kerbside street trees ~10 m across the carriageway
        if (c === 2 || c === 8 || c === 6 || C.trees.hit(tx, tz, 7) || C.occ.hit(tx, tz, 1.5)) break;
        plant(C, 'mallTree', tx, tz, 'med' + mi + '_' + Math.round(tx) + '_' + Math.round(tz), { s: 0.95 + u01('ms' + mi + '_' + n) * 0.2 });
        C.circ(tx, tz, 0.25, 3);
        n++;
        break;
      }
    });
  }
  C.stats.medianTrees = n;
}

// ================================================================================================= King George Square
function buildKGS(C) {
  const { W, B, M } = C;
  const ch = W.cityhall;
  if (!ch || !ch.facing) return null;
  const [fx, fz] = ch.facing, tx = -fz, tz = fx;
  const ry = Math.atan2(fx, fz);
  const f0x = ch.x + fx * ch.depth / 2, f0z = ch.z + fz * ch.depth / 2;
  const Pt = (u, v) => [f0x + fx * u + tx * v, f0z + fz * u + tz * v];
  // square extent in the facade frame (u out from the facade, v along it: -v = Ann St end, +v = Adelaide St end)
  let u0 = 0, u1 = 32, v0 = -44, v1 = 53;
  const sq = ch.square || W.place('King George Square')?.poly;
  if (sq && sq.length >= 3) {
    u0 = Infinity; u1 = -Infinity; v0 = Infinity; v1 = -Infinity;
    for (const [x, z] of sq) { const dx = x - f0x, dz = z - f0z, u = dx * fx + dz * fz, v = dx * tx + dz * tz; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    u0 = Math.max(u0, 0);
  }
  const ring = [Pt(u0, v0), Pt(u1, v0), Pt(u1, v1), Pt(u0, v1)];
  // granite slab overlay (covers the service lane the raster paints as road; the real square is all granite)
  const uvFn = (x, z) => { const dx = x - f0x, dz = z - f0z; return [(dx * tx + dz * tz) / 2.4, (dx * fx + dz * fz) / 2.4]; };
  B.add('dc_kgs', prismRing(ring, 0.0, KGS_Y, uvFn));
  C.addZone('kgs', ring, 1.5);
  const y = KGS_Y;
  // City Hall glb placement + King George V (the glb's KingGeorgeV node offset, rotated into the world)
  const c = Math.cos(ry), s = Math.sin(ry);
  const kx = ch.x + KGV_LOCAL[0] * c + KGV_LOCAL[1] * s, kz = ch.z - KGV_LOCAL[0] * s + KGV_LOCAL[1] * c;
  const cityHall = { x: ch.x, z: ch.z, ry, footprint: ch.poly, facing: ch.facing, stepsDepth: ch.stepsDepth || 6, kgv: { x: kx, z: kz, ry } };
  C.mark('City Hall', ch.x, ch.z, { ry: +ry.toFixed(3) });
  C.mark('King George V statue', kx, kz);
  C.occ.add(kx, kz, 4, 'statue');
  // the square's own model (tools/blocks/king_george_square, docs/BLOCK_WORKFLOW.md) has the real planting, seats, statues' plinths, lights and bollards, solid on the map; the generic layout below stays out
  {
    const z = KGS_B.zone, Wz = (s0, t0) => [KGS_B.A[0] + KGS_B.U[0] * s0 + KGS_B.N[0] * t0, KGS_B.A[1] + KGS_B.U[1] * s0 + KGS_B.N[1] * t0];
    C.addZone('kgs', [Wz(z.s0, z.t0), Wz(z.s1, z.t0), Wz(z.s1, z.t1), Wz(z.s0, z.t1)]);
    (KGS_B.zones || []).forEach((q, i) => C.addZone('kgs' + i, [Wz(q.s0, q.t0), Wz(q.s1, q.t0), Wz(q.s1, q.t1), Wz(q.s0, q.t1)]));   // (the church forecourts across Ann St and beside the pavilion: clear paving and lawn in the views)
    addKgsWater(W);                                    // (the crowd keeps off the block's solids on every device: src/sim/walkers.js)
    for (const q of KGS_B.seats) C.spawns.benches.push({ x: q.x, z: q.z, ry: q.ry, kind: 'ledge', h: 0.48, fe: 0.3, len: q.len });   // (people sit on the model's seats)
    for (const [lx, lz] of KGS_B.lamps) { C.lamp(lx, lz, y); C.occ.add(lx, lz, 0.5, 'lamp'); }
    for (const [ox, oz, r] of KGS_B.occ) C.occ.add(ox, oz, r, 'block');
    const [lx, lz] = Pt(16, -6), [l2x, l2z] = Pt(20, 30);
    C.spawns.loiter.push({ x: lx, z: lz, name: 'King George Square' }, { x: l2x, z: l2z, name: 'King George Square (Adelaide St)' });
    const [cx, cz] = Pt((u0 + u1) / 2, (v0 + v1) / 2);
    C.mark('King George Square', cx, cz, { u: [+u0.toFixed(1), +u1.toFixed(1)], v: [+v0.toFixed(1), +v1.toFixed(1)] });
    const pet = W.pointsOf('artwork').find(p => /Petrie/i.test(p.name || ''));
    if (pet) { C.mark('Petrie Tableau', pet.x, pet.z); C.occ.add(pet.x, pet.z, 3.2, 'statue'); }
    return { cityHall, patch: { name: 'King George Square', ring, y: KGS_Y } };
  }
}

// ================================================================================================= Queen Street Mall
// Queen St Mall from George St to Albert St has its own detailed model (tools/blocks/queen_mall_west): it lays out the real planters, seats, stage and lights, so the generic mall keeps out of that stretch
const inQueenWest = (x, z) => { const dx = x - QW.A[0], dz = z - QW.A[1], s = dx * QW.U[0] + dz * QW.U[1], t = dx * QW.N[0] + dz * QW.N[1]; return s > QW.zone.s0 && s < QW.zone.s1 && t > QW.zone.t0 && t < QW.zone.t1; };
function buildMall(C) {
  const { W, B } = C;
  const line = W.mallLines && W.mallLines[0];
  if (!line || line.length < 2) return;
  const path = makePath(line), L = path.L, o = {}, o2 = {};
  for (const poly of (W.mall || [])) { const ring = Array.isArray(poly[0][0]) ? poly[0] : poly; C.addZone('mall', ring, 0.5); }
  const y = FOOT;
  { const z = QW.zone, Wz = (s, t) => [QW.A[0] + QW.U[0] * s + QW.N[0] * t, QW.A[1] + QW.U[1] * s + QW.N[1] * t]; C.addZone('queen_mall_west', [Wz(z.s0, z.t0), Wz(z.s1, z.t0), Wz(z.s1, z.t1), Wz(z.s0, z.t1)]); }
  for (const q of QW.seats) C.spawns.benches.push({ x: q.x, z: q.z, ry: q.ry, kind: 'ledge', h: 0.5, fe: 0.22, len: q.len });   // (people sit on the model's seats)
  for (const [lx, lz] of QW.lamps) C.lamp(lx, lz, y);
  const bld = (s, sg, off) => { path.at(s, o); return C.code(o.x + o.nx * sg * off, o.z + o.nz * sg * off) === 6; };
  // --- awning canopies along both building fronts: steel frame, glass roof, white lace screens on top
  let canopies = 0;
  const SEG = 9;
  for (const sg of [1, -1]) {
    for (let s = 3; s + SEG <= L - 3; s += SEG) {
      if (!(bld(s, sg, 13.8) && bld(s + SEG, sg, 13.8) && bld(s + SEG / 2, sg, 13.8))) continue;
      path.at(s, o); path.at(s + SEG, o2);
      if (C.queenEast(o.x, o.z) || C.queenEast(o2.x, o2.z)) continue;
      const P = (q, off) => [q.x + q.nx * sg * off, q.z + q.nz * sg * off];
      const i0 = P(o, 8.6), i1 = P(o2, 8.6), e0 = P(o, 12.6), e1 = P(o2, 12.6);
      if (inQueenWest(i0[0], i0[1]) || inQueenWest(i1[0], i1[1])) continue;
      B.add('glass', prismRing([i0, i1, e1, e0], y + 6.0, y + 6.06));
      B.add('dc_steelDark', plate([i0[0], y + 6.1, i0[1]], [i1[0], y + 6.1, i1[1]], [0, 1, 0], 0.28, 0.16));
      B.add('dc_steelDark', plate([i0[0], y + 6.1, i0[1]], [e0[0], y + 6.1, e0[1]], [0, 1, 0], 0.22, 0.12));
      B.add('dc_steelDark', cyl(0.09, 0.11, 6.05, i0[0], y, i0[1], 8));
      C.circ(i0[0], i0[1], 0.14, 6); C.occ.add(i0[0], i0[1], 0.6, 'post');
      // lace screen above the inner edge
      const mb = new MB(), ln = Math.hypot(i1[0] - i0[0], i1[1] - i0[1]);
      mb.quad([i0[0], y + 6.2, i0[1]], [i1[0], y + 6.2, i1[1]], [i1[0], y + 8.8, i1[1]], [i0[0], y + 8.8, i0[1]], [o.nx * -sg, 0, o.nz * -sg], [[0, 0], [ln / 3, 0], [ln / 3, 0.87], [0, 0.87]]);
      B.add('dc_lace', mb.geo());
      B.add('dc_steelDark', plate([i0[0], y + 8.85, i0[1]], [i1[0], y + 8.85, i1[1]], [0, 1, 0], 0.12, 0.1));
      canopies++;
      // close the run with an end post
      if (!(s + 2 * SEG <= L - 3 && bld(s + 2 * SEG, sg, 13.8))) { B.add('dc_steelDark', cyl(0.09, 0.11, 6.05, i1[0], y, i1[1], 8)); C.circ(i1[0], i1[1], 0.14, 6); }
    }
  }
  C.stats.mallCanopies = canopies;
  // --- charcoal tactile directional strips ~3 m out from the shopfronts on both sides (02_queen_mall_227_paving), in the
  // dc_steelDark batch the canopy frames already use (no extra draw call)
  if (CITY_PASS) {
    // one straight line per side at the typical shopfront distance - 3.1 m (following each recess made it zigzag), drawn
    // as three thin ribs like the real directional TGSI, dropped where the frontage is far off (side streets, arcades)
    const mbT = new MB(), yT = y + 0.012, bdAt = (s, sg) => {
      path.at(s, o);
      for (let d = 6; d <= 16; d += 0.5) if (C.code(o.x + o.nx * sg * d, o.z + o.nz * sg * d) === 6) return d;
      return -1;
    };
    let metres = 0;
    for (const sg of [1, -1]) {
      const all = [];
      for (let s = 2; s <= L - 2; s += 1.5) { const d = bdAt(s, sg); if (d > 7) all.push(d); }
      if (all.length < 10) continue;
      all.sort((p, q) => p - q);
      const bd0 = all[all.length >> 1], off = bd0 - 3.1;
      let prev = null;
      for (let s = 2; s <= L - 2; s += 1.5) {
        const d = bdAt(s, sg), px = o.x + o.nx * sg * off, pz = o.z + o.nz * sg * off;
        const cur = d > 7 && Math.abs(d - bd0) < 2.5 && C.code(px, pz) === 12 && !C.queenEast(px, pz) && !inQueenWest(px, pz) ? { x: px, z: pz, nx: o.nx * sg, nz: o.nz * sg } : null;
        if (cur && prev) {
          for (const r of [-0.11, 0, 0.11]) {
            const a0 = r - 0.025, a1 = r + 0.025;
            mbT.quad([prev.x + prev.nx * a0, yT, prev.z + prev.nz * a0], [prev.x + prev.nx * a1, yT, prev.z + prev.nz * a1],
              [cur.x + cur.nx * a1, yT, cur.z + cur.nz * a1], [cur.x + cur.nx * a0, yT, cur.z + cur.nz * a0], [0, 1, 0]);
          }
          metres += 1.5;
        }
        prev = cur;
      }
    }
    if (mbT.p.length) { B.add('dc_steelDark', mbT.geo()); C.stats.mallTactileM = metres; }
  }
  // --- kiosks: timber-batten boxes with a green wall end
  const kioskS = [0.2, 0.44, 0.66, 0.86].map(f => f * L);
  kioskS.forEach((s, k) => {
    path.at(s, o);
    if (C.queenEast(o.x, o.z)) return;
    if (inQueenWest(o.x, o.z)) return;
    const cx = o.x + o.nx * 3.4, cz = o.z + o.nz * 3.4, ux = o.tx, uz = o.tz, hl = 1.8, hw = 1.35;
    B.add('dc_steelDark', obox(cx, cz, ux, uz, hl + 0.25, hw + 0.25, y + 3.0, y + 3.15));
    B.add('darkGrey', obox(cx, cz, ux, uz, hl - 0.05, hw - 0.05, y, y + 2.95));
    for (let a = -hl + 0.06; a <= hl - 0.06; a += 0.16) for (const sgn of [-1, 1]) {
      const bx = cx + ux * a + o.nx * sgn * hw, bz = cz + uz * a + o.nz * sgn * hw;
      B.add('timber', box(0.07, 2.95, 0.07, bx, y + 1.475, bz, Math.atan2(ux, uz)));
    }
    // stone plinth under the battens, and the green wall as a planted panel set into a timber end frame (02c_queen_mall_
    // kiosk_161): a full-height leaf texture on the whole end read as a solid green cube from down the Mall
    B.add('concrete', obox(cx, cz, ux, uz, hl + 0.08, hw + 0.08, y, y + 0.42));
    B.add('timber', obox(cx + ux * (hl + 0.02), cz + uz * (hl + 0.02), ux, uz, 0.03, hw, y + 0.42, y + 2.95));
    B.add('dc_greenWall', obox(cx + ux * (hl + 0.06), cz + uz * (hl + 0.06), ux, uz, 0.04, hw * 0.55, y + 0.55, y + 2.75));
    B.add('timber', obox(cx - ux * (hl + 0.03), cz - uz * (hl + 0.03), ux, uz, 0.04, hw, y, y + 2.95));
    C.rect(cx, cz, ux, uz, hl, hw, 3.1);
    C.occ.add(cx, cz, 2.6, 'kiosk');
    C.mark('Mall kiosk ' + (k + 1), cx, cz);
  });
  // --- central tree line: tall pale-trunked trees in steel planters with timber seats, white light poles between.
  // Street View (street check 2026-10-02): a tree every ~13 m in big planters overflowing with tropical planting, so the
  // Mall reads as a green tunnel, not a paved strip with the odd tree
  const TREE_GAP = 13;
  let trees = 0;
  for (let s = 8; s < L - 8; s += TREE_GAP) {
    if (kioskS.some(k => Math.abs(k - s) < 5)) continue;
    path.at(s, o);
    const x = o.x - o.nx * 2.2, z = o.z - o.nz * 2.2;
    if (C.code(x, z) !== 12 || C.queenEast(x, z)) continue;
    if (inQueenWest(x, z)) continue;
    const ux = o.tx, uz = o.tz;
    B.add('dc_steelDark', obox(x, z, ux, uz, 1.6, 1.45, y, y + 0.55));
    B.add('dc_soil', obox(x, z, ux, uz, 1.48, 1.33, y + 0.55, y + 0.57));
    B.add('timber', obox(x + o.nx * 1.27, z + o.nz * 1.27, ux, uz, 1.62, 0.22, y + 0.55, y + 0.6));
    B.add('timber', obox(x - o.nx * 1.27, z - o.nz * 1.27, ux, uz, 1.62, 0.22, y + 0.55, y + 0.6));
    C.rect(x, z, ux, uz, 1.6, 1.45, 0.6);
    for (const sg of [1, -1]) C.spawns.benches.push({ x: x + o.nx * sg * 1.27, z: z + o.nz * sg * 1.27, ry: Math.atan2(o.nx * sg, o.nz * sg), kind: 'ledge', h: 0.6, fe: 0.22, len: 3.1 });   // timber planter seats, facing out (people.js SEATS)
    plant(C, 'mallTree', x, z, 'mallTree' + s, { y: y + 0.55, s: 1.3 + u01('ms' + s) * 0.3 });
    // the planter is full: philodendron / monstera / bromeliads round the trunk (02_queen_mall_047), not bare soil
    for (let k = 0; k < 11; k++) {
      const a = k / 11 * TAU + u01('mu' + s + '_' + k) * 0.6, rr = 0.55 + u01('mr' + s + '_' + k) * 0.6;
      leafy(C.B, k % 3 === 1 ? 'tree2' : 'fig', 0.6 + u01('mz' + s + '_' + k) * 0.35, x + Math.cos(a) * rr, y + 1.0, z + Math.sin(a) * rr, 0.7);
    }
    C.occ.add(x, z, 2.1, 'planter');
    trees++;
    // tall white round light pole midway to the next tree
    path.at(s + TREE_GAP / 2, o2);
    const lx = o2.x - o2.nx * 2.2, lz = o2.z - o2.nz * 2.2;
    if (s + TREE_GAP / 2 < L - 6 && C.code(lx, lz) === 12 && !C.occ.hit(lx, lz, 1.5) && !C.queenEast(lx, lz)) {
      KNOCK.begin('mall_light', lx, y, lz, 0);
      B.add('white', cyl(0.09, 0.16, 10, lx, y, lz, 10));
      B.add('white', box(0.5, 0.14, 0.5, lx, y + 10, lz));
      B.add('white', beam([lx, y + 9.4, lz], [lx + o2.nx * 1.2, y + 9.8, lz + o2.nz * 1.2], 0.08));
      B.add('darkGrey', box(0.4, 0.12, 0.4, lx + o2.nx * 1.3, y + 9.75, lz + o2.nz * 1.3));
      C.circ(lx, lz, 0.2, 10); C.occ.add(lx, lz, 0.6, 'lamp'); C.lamp(lx, lz, y);
      KNOCK.end();
      // a bench beside the pole facing across the mall
      const bx = lx + o2.tx * 2.4, bz = lz + o2.tz * 2.4;
      if (!C.occ.hit(bx, bz, 1)) {
        const bry = Math.atan2(o2.nx, o2.nz);
        C.put('bench', bx, y, bz, bry); benchCols(C, bx, bz, bry); C.occ.add(bx, bz, 1, 'bench');
        C.spawns.benches.push({ x: bx, z: bz, ry: bry });
      }
    }
  }
  C.stats.mallTrees = trees;
  // --- black steel bollards across both mall ends
  for (const s of [1.2, L - 1.2]) {
    path.at(s, o);
    for (let a = -10.5; a <= 10.5; a += 1.75) {
      const x = o.x + o.nx * a, z = o.z + o.nz * a;
      const c = C.code(x, z);
      if (c === 6 || c === 2 || C.queenEast(x, z) || inQueenWest(x, z)) continue;
      C.put('bollard', x, y, z, 0); C.circ(x, z, 0.1, 1);
    }
  }
  mallAlbertCrossing(C, path, y);
  path.at(0, o); C.mark('Queen St Mall (George St end)', o.x, o.z);
  path.at(L, o); C.mark('Queen St Mall (Edward St end)', o.x, o.z);
  for (const f of [0.28, 0.52, 0.76]) { path.at(f * L, o); if (C.queenEast(o.x + o.nx * 6, o.z + o.nz * 6)) continue; C.spawns.loiter.push({ x: o.x + o.nx * 6, z: o.z + o.nz * 6, name: 'Queen Street Mall' }); }
  C.mallPath = path;
}

// The Albert St crossing of the Mall (Street View, street check 2026-10-02: Albert St 8, North Burnett Lane): four
// tall angled steel masts leaning in to a high glass canopy over the crossing, and the white lace arch over Albert St
// just north of the Mall. The crossing is where an Albert Street way meets the Mall line.
function mallAlbertCrossing(C, path, y) {
  const { W, B } = C;
  const lines = W.roads.filter(r => r.name === 'Albert Street' && r.pts && r.pts.length > 1);
  let X = null;
  const seg = (a, b, c, d) => {
    const r1x = b[0] - a[0], r1z = b[1] - a[1], r2x = d[0] - c[0], r2z = d[1] - c[1], den = r1x * r2z - r1z * r2x;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c[0] - a[0]) * r2z - (c[1] - a[1]) * r2x) / den, u = ((c[0] - a[0]) * r1z - (c[1] - a[1]) * r1x) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + r1x * t, a[1] + r1z * t, r1x, r1z] : null;
  };
  const mall = W.mallLines && W.mallLines[0];
  for (const r of lines) for (let i = 1; i < r.pts.length && !X; i++) for (let j = 1; j < mall.length && !X; j++) X = seg(r.pts[i - 1], r.pts[i], mall[j - 1], mall[j]);
  if (!X) return;
  const [cx, cz, ax, az] = X, al = Math.hypot(ax, az), ux = ax / al, uz = az / al, vx = -uz, vz = ux;   // u: along Albert St
  const TOP = y + 12.5, H = 8.5;
  // masts: from the footpath corners up and in to the canopy frame
  for (const [su, sv] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const bx = cx + ux * su * 9.5 + vx * sv * 9.5, bz = cz + uz * su * 9.5 + vz * sv * 9.5;
    const tx = cx + ux * su * H + vx * sv * H * 0.55, tz = cz + uz * su * H + vz * sv * H * 0.55;
    B.add('white', beam([bx, y, bz], [tx, TOP, tz], 0.42, 0.42));
    B.add('white', beam([(bx + tx) / 2, y + 6.2, (bz + tz) / 2], [cx + ux * su * H, TOP, cz + uz * su * H], 0.18, 0.18));   // a strut to the frame
    C.circ(bx, bz, 0.35, 3); C.occ.add(bx, bz, 0.9, 'mast');
  }
  // the canopy: a glass roof on a steel frame over the crossing
  const P = (a, b) => [cx + ux * a + vx * b, cz + uz * a + vz * b];
  const ring = [P(-H - 1, -H * 0.6), P(H + 1, -H * 0.6), P(H + 1, H * 0.6), P(-H - 1, H * 0.6)];
  B.add('glass', prismRing(ring, TOP, TOP + 0.08));
  for (let k = 0; k < 4; k++) {
    const p0 = ring[k], p1 = ring[(k + 1) % 4];
    B.add('dc_steelDark', beam([p0[0], TOP - 0.15, p0[1]], [p1[0], TOP - 0.15, p1[1]], 0.35, 0.3));
  }
  for (const f of [-0.5, 0, 0.5]) {                                    // purlins across the frame
    const a = P(-H - 1, f * H * 1.2), b = P(H + 1, f * H * 1.2);
    B.add('dc_steelDark', beam([a[0], TOP - 0.1, a[1]], [b[0], TOP - 0.1, b[1]], 0.2, 0.2));
  }
  C.mark('Albert St crossing canopy', cx, cz);
  C.stats.mallCrossingMasts = 4;
  // the lace arch over Albert St about 28 m north of the Mall (towards Adelaide St)
  const sgn = (W.place('King George Square') && ((W.place('King George Square').x - cx) * ux + (W.place('King George Square').z - cz) * uz) < 0) ? -1 : 1;
  const ox = cx + ux * sgn * 28, oz = cz + uz * sgn * 28, span = 6.2, rise = 9.5, n = 14;
  const pts = [];
  for (let k = 0; k <= n; k++) { const t = k / n, a = Math.PI * t; pts.push([ox + vx * -span * Math.cos(a), y + Math.sin(a) * rise, oz + vz * -span * Math.cos(a)]); }
  for (let k = 1; k <= n; k++) B.add('white', beam(pts[k - 1], pts[k], 0.32, 0.5));
  const mb = new MB();
  for (let k = 1; k <= n; k++) {
    const a = pts[k - 1], b = pts[k];
    mb.quad([a[0], a[1] - 0.25, a[2]], [b[0], b[1] - 0.25, b[2]], [b[0], b[1] - 1.25, b[2]], [a[0], a[1] - 1.25, a[2]], [ux, 0, uz], [[0, 0], [0.5, 0], [0.5, 0.35], [0, 0.35]]);
  }
  B.add('dc_lace', mb.geo());
  for (const s2 of [-1, 1]) { C.circ(ox + vx * s2 * span, oz + vz * s2 * span, 0.3, 3); }
  C.mark('Queen St Mall arch (Albert St)', ox, oz);
}

// ================================================================================================= South Bank
/** The Wheel of Brisbane's model at (wx, wz): -> { root, rimMat (glows at night: main.js), update(t) (it turns) } */
export function wheelScene(wx, wz) {
  const y0 = FOOT, hub = 33, r = 27;
  const [ax, az] = WHEEL_AXLE;
  const root = new THREE.Group();
  root.position.set(wx, y0, wz); root.rotation.y = Math.atan2(-az, ax);            // local +X = axle
  root.name = 'WheelOfBrisbane';
  // static frame: two A-frames of white tubes, axle, boarding platform + canopy
  const fr = [];
  for (const s of [-1, 1]) for (const d of [-13, 13]) fr.push(beam([s * 4.6, 0, d], [s * 1.8, hub, 0], 1.0));
  for (const s of [-1, 1]) fr.push(beam([s * 4.6, 0.6, -13], [s * 4.6, 0.6, 13], 0.5));
  fr.push(beam([-5, hub, 0], [5, hub, 0], 1.3));
  const hubG = new THREE.CylinderGeometry(2, 2, 3.4, 20); hubG.rotateZ(Math.PI / 2); hubG.translate(0, hub, 0); fr.push(hubG);
  fr.push(boxMM(-7, 7, 0, 0.5, -6, 6));
  // curved steel canopy over the boarding platform: half cylinder (z >= 0 half) turned so it arches upwards, axis along the wheel plane
  const canopy = new THREE.CylinderGeometry(6, 6, 12, 16, 1, true, -Math.PI / 2, Math.PI); canopy.rotateX(-Math.PI / 2); canopy.scale(1, 0.35, 1); canopy.translate(0, 3.6, 0); fr.push(canopy);
  const frame = new THREE.Mesh(mergeAll(fr), new THREE.MeshLambertMaterial({ color: 0xf3f3f1, side: THREE.DoubleSide }));
  frame.castShadow = true; frame.receiveShadow = true;
  root.add(frame);
  // rotating rim + spokes (one mesh; rim material glows at night via main.js)
  const rimMat = new THREE.MeshLambertMaterial({ color: 0xf3f3f1, emissive: 0x000000 });
  const wheel = new THREE.Group(); wheel.position.y = hub; root.add(wheel);
  const rg = [];
  for (const sx of [-0.7, 0.7]) { const t = new THREE.TorusGeometry(r, 0.42, 8, 96); t.rotateY(Math.PI / 2); t.translate(sx, 0, 0); rg.push(t); }
  const t2 = new THREE.TorusGeometry(r - 2.4, 0.25, 6, 96); t2.rotateY(Math.PI / 2); rg.push(t2);
  const NG = 42;
  for (let k = 0; k < NG; k++) {
    const a = k / NG * TAU, yy = Math.sin(a), zz = Math.cos(a);
    rg.push(beam([-1.6, 0, 0], [0, yy * (r - 0.4), zz * (r - 0.4)], 0.09));
    rg.push(beam([1.6, 0, 0], [0, yy * (r - 0.4), zz * (r - 0.4)], 0.09));
    rg.push(beam([-0.7, yy * r, zz * r], [0.7, yy * r, zz * r], 0.14));
  }
  const rim = new THREE.Mesh(mergeAll(rg), rimMat); rim.castShadow = true;
  wheel.add(rim);
  // gondolas: two InstancedMeshes (white capsule + tinted glazing), kept upright
  const body = new THREE.CapsuleGeometry(1.1, 1.3, 4, 10); body.rotateZ(Math.PI / 2);
  const win = new THREE.CapsuleGeometry(1.13, 0.95, 4, 10); win.rotateZ(Math.PI / 2); win.scale(1, 0.55, 0.85); win.translate(0, 0.25, 0);
  const gB = new THREE.InstancedMesh(body, new THREE.MeshLambertMaterial({ color: 0xf6f6f2 }), NG);
  const gW = new THREE.InstancedMesh(win, new THREE.MeshPhongMaterial({ color: 0x5f7f99, shininess: 90 }), NG);
  gB.castShadow = true;
  root.add(gB, gW);
  const m = new THREE.Matrix4(), rr = r + 1.2;
  const setG = th => {
    for (let k = 0; k < NG; k++) {
      const a = k / NG * TAU - th;
      m.makeTranslation(0, hub + Math.sin(a) * rr - 0.9, Math.cos(a) * rr);
      gB.setMatrixAt(k, m); gW.setMatrixAt(k, m);
    }
    gB.instanceMatrix.needsUpdate = true; gW.instanceMatrix.needsUpdate = true;
  };
  setG(0);
  gB.computeBoundingSphere(); gW.computeBoundingSphere();
  gB.boundingSphere.set(new THREE.Vector3(0, hub, 0), rr + 3); gW.boundingSphere.set(new THREE.Vector3(0, hub, 0), rr + 3);
  return { root, rimMat, update: t => { const th = t * 0.035; wheel.rotation.x = th; setG(th); } };
}
function buildWheel(C) {
  const { W, M } = C;
  const pl = W.place('The Wheel of Brisbane');
  if (!pl) return null;
  const wx = pl.x, wz = pl.z, y0 = FOOT, hub = 33, r = 27;
  const [ax, az] = WHEEL_AXLE;
  // (the Wheel itself - frame, rim, gondolas and their turning - from its spot: wheelScene, also made from the baked data)
  const { root, rimMat, update } = wheelScene(wx, wz);
  C.updaters.push(update);
  C.extra.push(root);
  // collision: the four leg feet + the platform
  const cr = Math.cos(root.rotation.y), sr_ = Math.sin(root.rotation.y);
  const Lw = (lx, lz) => [wx + lx * cr + lz * sr_, wz - lx * sr_ + lz * cr];
  for (const s of [-1, 1]) for (const d of [-13, 13]) { const [x, z] = Lw(s * 4.6, d); C.circ(x, z, 0.8, hub); }
  C.rect(wx, wz, ax, az, 7, 6, 0.5);
  C.addZone('wheel', [Lw(-9, -16), Lw(9, -16), Lw(9, 16), Lw(-9, 16)]);
  C.mark('Wheel of Brisbane', wx, wz, { axle: WHEEL_AXLE.map(v => +v.toFixed(3)) });
  // e-scooter rank on the plaza (orange Neuron / green Lime rows at the Wheel)
  C.wheelFrame = { wx, wz, ax, az, Lw };
  return rimMat;
}

// Blocky 3D letters: centre-line strokes in a 2.0 x 3.0 cell.
const LETTERS = {
  B: [[[0.25, 0.25], [0.25, 2.75]], [[0.25, 2.75], [1.3, 2.75], [1.7, 2.4], [1.7, 1.95], [1.3, 1.6], [0.25, 1.6]], [[0.25, 1.6], [1.4, 1.6], [1.85, 1.2], [1.85, 0.65], [1.4, 0.25], [0.25, 0.25]]],
  R: [[[0.25, 0.25], [0.25, 2.75]], [[0.25, 2.75], [1.3, 2.75], [1.75, 2.35], [1.75, 1.95], [1.3, 1.55], [0.25, 1.55]], [[0.95, 1.55], [1.8, 0.25]]],
  I: [[[0.3, 0.25], [0.3, 2.75]]],
  S: [[[1.8, 2.45], [1.4, 2.75], [0.6, 2.75], [0.25, 2.4], [0.25, 1.95], [0.6, 1.6], [1.4, 1.45], [1.8, 1.05], [1.8, 0.6], [1.4, 0.25], [0.6, 0.25], [0.2, 0.5]]],
  A: [[[0.2, 0.25], [1.0, 2.75], [1.8, 0.25]], [[0.55, 1.05], [1.45, 1.05]]],
  N: [[[0.25, 0.25], [0.25, 2.75], [1.75, 0.25], [1.75, 2.75]]],
  E: [[[0.25, 0.25], [0.25, 2.75]], [[0.25, 2.75], [1.75, 2.75]], [[0.25, 1.5], [1.5, 1.5]], [[0.25, 0.25], [1.75, 0.25]]],
};
function buildBrisbaneSign(C) {
  const { W, B } = C;
  // Riverside lawn between Victoria Bridge and the Wheel. The letters read from the parkland side, with the river and
  // the CBD skyline behind them for photos (from Victoria Bridge they read mirrored: 10_victoria_bridge_148).
  const target = [-280, 585];
  let best = null;
  for (let r = 0; r <= 40; r += 2) for (let k = 0; k < (r ? 16 : 1); k++) {
    const a = k / 16 * TAU, x = target[0] + Math.cos(a) * r, z = target[1] + Math.sin(a) * r;
    if (C.code(x, z) !== 5) continue;
    // bank normal: inverse-square weighted mean of the directions to the river (smooth, not quantised)
    let wd = Infinity, sx = 0, sz = 0;
    for (let j = 0; j < 64; j++) {
      const b = j / 64 * TAU, dx = Math.cos(b), dz = Math.sin(b);
      for (let d = 2; d < 45; d += 1) if (C.code(x + dx * d, z + dz * d) === 1) { wd = Math.min(wd, d); sx += dx / (d * d); sz += dz / (d * d); break; }
    }
    if (wd < 7 || wd > 32) continue;
    const sl = Math.hypot(sx, sz) || 1, wx = sx / sl, wzz = sz / sl;
    const rx = wzz, rz = -wx;                          // reading direction as seen from the water
    let ok = true;
    for (let s = -11; s <= 11; s += 1) { const c = C.code(x + rx * s, z + rz * s); if (c === 6 || c === 1 || c === 2 || c === 8 || c === 0) { ok = false; break; } }
    if (!ok) continue;
    const score = r + Math.abs(wd - 15) * 0.8;
    if (!best || score < best.score) best = { x, z, fx: -wx, fz: -wzz, rx: -rx, rz: -rz, score };   // face away from the water
  }
  if (!best) return;
  const { x, z, fx, fz, rx, rz } = best;
  const y = C.gy(x, z);
  const word = 'BRISBANE', lw = 2.0, gap = 0.45, H = 3.0 / 3.0, sw = 0.52, depth = 0.5;
  const widths = [...word].map(ch => ch === 'I' ? 0.6 : lw);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (word.length - 1);
  let cur = -total / 2;
  const W3 = (lx, ly) => [x + rx * lx, y + 0.35 + ly * H, z + rz * lx];
  [...word].forEach((ch, i) => {
    const key = i % 2 ? 'dc_pink2' : 'dc_pink';
    for (const stroke of LETTERS[ch]) {
      for (let k = 0; k < stroke.length - 1; k++) {
        const A = W3(cur + stroke[k][0], stroke[k][1]), Bp = W3(cur + stroke[k + 1][0], stroke[k + 1][1]);
        B.add(key, plate(A, Bp, [fx, 0, fz], depth, sw));
      }
      for (const p of stroke) { const Q = W3(cur + p[0], p[1]); const g = new THREE.CylinderGeometry(sw / 2, sw / 2, depth, 10); g.rotateX(Math.PI / 2); g.rotateY(Math.atan2(fx, fz)); g.translate(Q[0], Q[1], Q[2]); B.add(key, g); }
    }
    cur += widths[i] + gap;
  });
  B.add('concrete', obox(x, z, rx, rz, total / 2 + 0.8, 0.9, y, y + 0.35));
  C.rect(x, z, rx, rz, total / 2 + 0.6, 0.6, 3.6);
  C.addZone('sign', [[x - rx * (total / 2 + 2) - fx * 3, z - rz * (total / 2 + 2) - fz * 3], [x + rx * (total / 2 + 2) - fx * 3, z + rz * (total / 2 + 2) - fz * 3],
    [x + rx * (total / 2 + 2) + fx * 3, z + rz * (total / 2 + 2) + fz * 3], [x - rx * (total / 2 + 2) + fx * 3, z - rz * (total / 2 + 2) + fz * 3]]);
  C.mark('BRISBANE sign', x, z, { facing: [+fx.toFixed(2), +fz.toFixed(2)] });
  const lp = W.snapWalkable(x + fx * 5, z + fz * 5, 6, {}, false);        // photo spot in front of the letters
  if (lp) C.spawns.loiter.push({ x: lp.x, z: lp.z, name: 'BRISBANE sign' });
}
function buildStreetsBeach(C) {
  const { W, B } = C;
  const sb = W.areas.find(a => a.name === 'Streets Beach' && a.kind === 'tourism=attraction') || W.place('Streets Beach');
  if (!sb) return;
  // The lagoon itself is not in the OSM extract (the raster is lawn there). Its real footprint is the lawn pocket the
  // two OSM footbridges cross (ways 23297145 / 23297148, the boardwalk of data/reference/12_streets_beach_*), inland
  // of the beach sand, between the Grand Arbour path and the sand. Flood-fill that pocket on a 0.5 m grid from the
  // footbridges (lawn / garden / bridge cells, stopping at paths, sand, buildings), and lay a milky-turquoise water
  // sheet over it, a timber boardwalk over the bridge cells, and sandstone boulders along the lawn edges.
  // Fallback when there are no footbridges: the old 35 m fan over the lawn at the attraction node.
  C.lagoonRing = null; C.lagoonMask = null;
  const G = 0.5, bridges = W.roads.filter(r => r.bridge && (r.hw === 'footway' || r.hw === 'path') && r.pts.some(p => Math.hypot(p[0] - sb.x, p[1] - sb.z) < 110));
  let cx = sb.x, cz = sb.z, R = 35;
  const water = c => c === 5 || c === 13;
  if (bridges.length) {
    let sx = 0, sz = 0, n = 0;
    for (const r of bridges) for (const p of r.pts) { sx += p[0]; sz += p[1]; n++; }
    const ox = sx / n, oz = sz / n, RMAX = 110, REACH = 24;
    // the water reaches at most REACH m from a footbridge (the sand strip has gaps the flood would leak through)
    const segs = [];
    for (const r of bridges) for (let q = 1; q < r.pts.length; q++) segs.push([r.pts[q - 1][0], r.pts[q - 1][1], r.pts[q][0], r.pts[q][1]]);
    const nearBridge = (x, z) => {
      for (const [ax, az, bx, bz] of segs) {
        const vx = bx - ax, vz = bz - az, L2 = vx * vx + vz * vz || 1;
        let t = ((x - ax) * vx + (z - az) * vz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = x - ax - vx * t, dz = z - az - vz * t;
        if (dx * dx + dz * dz < REACH * REACH) return true;
      }
      return false;
    };
    const x0 = Math.floor((ox - RMAX) / G) * G, z0 = Math.floor((oz - RMAX) / G) * G, w = Math.ceil(2 * RMAX / G), h = w;
    const mask = new Uint8Array(w * h);                 // 1 water, 2 boardwalk (bridge cell inside the lagoon)
    const cell = (i, j) => C.code(x0 + (i + 0.5) * G, z0 + (j + 0.5) * G);
    const stack = [];
    for (const r of bridges) walkLine(r.pts, 1, 0, (x, z, dx, dz) => {
      for (const s of [-3, 3]) {                       // lawn either side of the deck
        const i = Math.floor((x + dz * s - x0) / G), j = Math.floor((z - dx * s - z0) / G);
        if (i >= 0 && j >= 0 && i < w && j < h && water(cell(i, j))) stack.push(i + j * w);
      }
    });
    while (stack.length) {
      const k = stack.pop(); if (mask[k]) continue;
      const i = k % w, j = (k - i) / w, x = x0 + (i + 0.5) * G, z = z0 + (j + 0.5) * G;
      if (!nearBridge(x, z)) continue;
      const c = cell(i, j);
      if (!water(c) && c !== 7) continue;
      mask[k] = c === 7 ? 2 : 1;
      if (i > 0) stack.push(k - 1);
      if (i < w - 1) stack.push(k + 1);
      if (j > 0) stack.push(k - w);
      if (j < h - 1) stack.push(k + w);
    }
    let area = 0, ax = 0, az = 0;
    for (let k = 0; k < mask.length; k++) if (mask[k] === 1) { const i = k % w, j = (k - i) / w; area += G * G; ax += x0 + (i + 0.5) * G; az += z0 + (j + 0.5) * G; }
    if (area > 400) {
      cx = ax / (area / (G * G)); cz = az / (area / (G * G)); R = Math.sqrt(area / Math.PI);
      // water surface: marching squares over the cell centres (45-degree chamfers instead of 0.5 m stair steps); the
      // water runs on under the boardwalk
      const wy = FOOT + 0.025, mb = new MB();
      const wet = (i, j) => i >= 0 && j >= 0 && i < w && j < h && mask[i + j * w] > 0;
      const P = [];
      for (let j = -1; j < h; j++) for (let i = -1; i < w; i++) {
        const a = wet(i, j), b = wet(i + 1, j), c = wet(i + 1, j + 1), d = wet(i, j + 1);
        if (!a && !b && !c && !d) continue;
        if (a && b && c && d) {                            // interior: one quad for the whole run of full squares
          let e = i + 1; while (e < w - 1 && wet(e + 1, j) && wet(e + 1, j + 1)) e++;
          const xa = x0 + (i + 0.5) * G, xb = x0 + (e + 0.5) * G, za = z0 + (j + 0.5) * G, zb = za + G;
          mb.quad([xa, wy, za], [xb, wy, za], [xb, wy, zb], [xa, wy, zb], [0, 1, 0], [[xa / 8, -za / 8], [xb / 8, -za / 8], [xb / 8, -zb / 8], [xa / 8, -zb / 8]]);
          i = e - 1; continue;
        }
        const xa = x0 + (i + 0.5) * G, xb = xa + G, za = z0 + (j + 0.5) * G, zb = za + G, xm = xa + G / 2, zm = za + G / 2;
        P.length = 0;                                      // walk the square's perimeter: corners inside + edge crossings
        if (a) P.push([xa, za]); if (a !== b) P.push([xm, za]);
        if (b) P.push([xb, za]); if (b !== c) P.push([xb, zm]);
        if (c) P.push([xb, zb]); if (c !== d) P.push([xm, zb]);
        if (d) P.push([xa, zb]); if (d !== a) P.push([xa, zm]);
        for (let k = 1; k < P.length - 1; k++) {
          const p0 = P[0], p1 = P[k], p2 = P[k + 1];
          mb.tri([p0[0], wy, p0[1]], [p1[0], wy, p1[1]], [p2[0], wy, p2[1]], [0, 1, 0], [p0[0] / 8, -p0[1] / 8], [p1[0] / 8, -p1[1] / 8], [p2[0] / 8, -p2[1] / 8]);
        }
      }
      B.add('lagoon', mb.geo());
      // timber boardwalks along the footbridges (3 m wide, on low piers) with galvanised pool-fence railings
      for (const r of bridges) {
        const bw = Math.max(2.4, Math.min(4, r.w || 3)) / 2, dy = FOOT + 0.07;
        for (let q = 1; q < r.pts.length; q++) {
          const A = r.pts[q - 1], Bp = r.pts[q], L = Math.hypot(Bp[0] - A[0], Bp[1] - A[1]);
          if (L < 0.3) continue;
          const ux = (Bp[0] - A[0]) / L, uz = (Bp[1] - A[1]) / L, mx = (A[0] + Bp[0]) / 2, mz = (A[1] + Bp[1]) / 2;
          B.add('timber', obox(mx, mz, ux, uz, L / 2 + 0.3, bw, FOOT - 0.05, dy));
          for (const sgn of [-1, 1]) {
            const ox2 = -uz * (bw - 0.06) * sgn, oz2 = ux * (bw - 0.06) * sgn;
            B.add('dc_galv', plate([A[0] + ox2, dy + 1.05, A[1] + oz2], [Bp[0] + ox2, dy + 1.05, Bp[1] + oz2], [0, 1, 0], 0.05, 0.05));
            B.add('dc_galv', plate([A[0] + ox2, dy + 0.15, A[1] + oz2], [Bp[0] + ox2, dy + 0.15, Bp[1] + oz2], [0, 1, 0], 0.04, 0.04));
            for (let t = 0; t <= L; t += 1.6) B.add('dc_galv', cyl(0.025, 0.025, 1.05, A[0] + ux * t + ox2, dy + 0.52, A[1] + uz * t + oz2, 5));
            for (let t = 0.2; t <= L; t += 0.16) B.add('dc_galv', plate([A[0] + ux * t + ox2, dy + 0.15, A[1] + uz * t + oz2], [A[0] + ux * t + ox2, dy + 1.03, A[1] + uz * t + oz2], [ux, 0, uz], 0.012, 0.012));
          }
        }
      }
      // sandstone boulders where the water meets lawn / garden (the beach side shelves into the sand instead)
      let nb = 0;
      for (let j = 1; j < h - 1; j += 3) for (let i = 1; i < w - 1; i += 1) {
        const k = i + j * w; if (mask[k] !== 1) continue;
        let edge = 0;
        for (const d of [1, -1, w, -w]) if (!mask[k + d]) { edge = d; break; }
        if (!edge) continue;
        const di = edge === 1 ? 1 : edge === -1 ? -1 : 0, dj = edge === w ? 1 : edge === -w ? -1 : 0;
        const bx = x0 + (i + 0.5 + di) * G, bz = z0 + (j + 0.5 + dj) * G, bc = C.code(bx, bz);
        if (bc === 9 || bc === 7 || u01('sbk' + k) < 0.45) continue;
        const bs = 0.45 + u01('sbs' + k) * 0.55, g = new THREE.IcosahedronGeometry(bs, 0);
        g.scale(1.3, 0.6, 1); g.rotateY(u01('sbr' + k) * TAU); g.translate(bx, C.gy(bx, bz) + bs * 0.2, bz);
        B.add('sandstone', g); C.circ(bx, bz, bs * 0.9, 0.6); nb++;
        i += 5;                                          // roughly every 3 m along a row edge
      }
      C.lagoonMask = { x0, z0, w, h, cell: G, data: mask };
      C.lagoonRing = [[x0, z0], [x0 + w * G, z0], [x0 + w * G, z0 + h * G], [x0, z0 + h * G]];   // bbox (the mask decides)
      C.stats.streetsBeachLagoonM2 = Math.round(area); C.stats.streetsBeachBoulders = nb;
    }
  }
  const zone = [];
  for (let k = 0; k < 24; k++) zone.push([cx + Math.cos(k / 24 * TAU) * R, cz + Math.sin(k / 24 * TAU) * R]);
  C.addZone('streetsBeach', zone, 2);
  const okGround = (x, z) => { const c = C.code(x, z); return c === 5 || c === 9 || c === 13 || c === 3 || c === 4; };
  const inMask = (x, z) => {
    const Mk = C.lagoonMask; if (!Mk) return false;
    const i = Math.floor((x - Mk.x0) / Mk.cell), j = Math.floor((z - Mk.z0) / Mk.cell);
    return i >= 0 && j >= 0 && i < Mk.w && j < Mk.h && Mk.data[i + j * Mk.w] > 0;
  };
  const nearMask = (x, z, r) => inMask(x, z) || inMask(x + r, z) || inMask(x - r, z) || inMask(x, z + r) || inMask(x, z - r);
  // palms and pandanus around the lagoon: along the mask's lawn edge (every ~5 m, 2.5-5 m back from the water) when
  // decor flood-filled it, else on a ring round the centre
  let palms = 0;
  const Mk = C.lagoonMask;
  if (Mk) {
    const { w: mw, h: mh, data } = Mk;
    for (let j = 2; j < mh - 2; j += 4) for (let i = 2; i < mw - 2; i++) {
      const k = i + j * mw; if (data[k] !== 1) continue;
      let ex = 0, ez = 0;
      if (!data[k + 1]) ex = 1; else if (!data[k - 1]) ex = -1; else if (!data[k + mw]) ez = 1; else if (!data[k - mw]) ez = -1;
      if (!ex && !ez) continue;
      const back = 2.5 + u01('sbpb' + k) * 2.5;
      const x = Mk.x0 + (i + 0.5) * Mk.cell + ex * back, z = Mk.z0 + (j + 0.5) * Mk.cell + ez * back;
      i += 6;
      if (!okGround(x, z) || C.code(x, z) === 9 || nearMask(x, z, 1.5) || C.trees.hit(x, z, 4.5) || C.occ.hit(x, z, 1.5)) continue;
      plant(C, u01('sbpk' + k) < 0.45 ? 'pandanus' : 'palm', x, z, 'sbPalm' + k, { h: 6 + u01('sbh' + k) * 7 });
      if (++palms >= 70) break;
    }
  }
  for (let k = 0; k < (Mk ? 0 : 44); k++) {
    const a = k / 44 * TAU + u01('sbp' + k) * 0.1, rr = R + 3 + u01('sbr' + k) * 10;
    const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
    if (!okGround(x, z) || nearMask(x, z, 2) || C.trees.hit(x, z, 4.5) || C.occ.hit(x, z, 1.5)) continue;
    plant(C, k % 4 === 3 ? 'pandanus' : 'palm', x, z, 'sbPalm' + k, { h: 7 + u01('sbh' + k) * 6 });
    palms++;
  }
  if (!C.lagoonMask) {
    // fallback: a star-shaped fan over the lawn at the attraction node, each ray clipped where the lawn ends
    const c0 = C.code(cx, cz);
    if (c0 === 5 || c0 === 13) {
      const N = 96, rays = [];
      for (let k = 0; k < N; k++) {
        const a = k / N * TAU, dx = Math.cos(a), dz = Math.sin(a);
        let r = 0;
        for (let t = 0.5; t <= R - 1; t += 0.5) { const c = C.code(cx + dx * t, cz + dz * t); if (c !== 5 && c !== 13) break; r = t; }
        rays.push(Math.max(0, r - 1.2));
      }
      const sm = rays.map((r, k) => Math.min(r, (rays[(k + N - 2) % N] + rays[(k + N - 1) % N] + r + rays[(k + 1) % N] + rays[(k + 2) % N]) / 5 + 0.8));
      const fan = sm.map((r, k) => [cx + Math.cos(k / N * TAU) * r, cz + Math.sin(k / N * TAU) * r]);
      const wy = FOOT + 0.025, mb = new MB();
      for (let k = 0; k < N; k++) {
        const a = fan[k], b = fan[(k + 1) % N];
        mb.tri([cx, wy, cz], [a[0], wy, a[1]], [b[0], wy, b[1]], [0, 1, 0], [cx / 8, -cz / 8], [a[0] / 8, -a[1] / 8], [b[0] / 8, -b[1] / 8]);
      }
      B.add('lagoon', mb.geo());
      C.lagoonRing = fan;
    }
  }
  // the beach: flags, lifeguard hut and tensile shade umbrellas on the sand closest to the water
  const sand = [];
  for (let dz = -90; dz <= 90; dz += 3) for (let dx = -90; dx <= 90; dx += 3) {
    const x = cx + dx, z = cz + dz;
    if (C.code(x, z) === 9) sand.push([x, z, Math.hypot(dx, dz)]);
  }
  sand.sort((a, b) => a[2] - b[2]);
  if (sand.length) {
    const pickS = sand[Math.min(sand.length - 1, Math.floor(sand.length * 0.08))];   // the middle of the water edge, not a corner
    const [sx, sz] = pickS;
    const nx = (cx - sx) / (pickS[2] || 1), nz = (cz - sz) / (pickS[2] || 1), tx = -nz, tz = nx;
    for (const s of [-7, 7]) {                       // red & yellow lifesaving flags
      const x = sx + tx * s, z = sz + tz * s, y = C.gy(x, z);
      if (inMask(x, z)) continue;
      KNOCK.begin('flagpole', x, y, z, 0);
      B.add('pole', cyl(0.045, 0.05, 4.4, x, y, z, 6));
      B.add('red', plate([x, y + 3.95, z], [x + tx * 1.2, y + 3.95, z + tz * 1.2], [0, 1, 0], 0.02, 0.55));
      B.add('yellow', plate([x, y + 3.4, z], [x + tx * 1.2, y + 3.4, z + tz * 1.2], [0, 1, 0], 0.02, 0.55));
      C.circ(x, z, 0.08, 4);
      KNOCK.end();
    }
    C.mark('Streets Beach flags', sx, sz);
    {                                                // lifeguard hut, on the sand behind the flags
      const x = sx - nx * 5, z = sz - nz * 5, y = C.gy(x, z);
      if (!inMask(x, z)) {
        B.add('white', obox(x, z, tx, tz, 1.5, 1.3, y, y + 2.6));
        B.add('dc_hutRoof', obox(x, z, tx, tz, 1.9, 1.7, y + 2.6, y + 2.85));
        B.add('glass', obox(x + nx * 1.32, z + nz * 1.32, tx, tz, 1.1, 0.02, y + 1.2, y + 2.2));
        C.rect(x, z, tx, tz, 1.5, 1.3, 2.9);
        C.occ.add(x, z, 2.2, 'hut');
        C.mark('Streets Beach lifeguard hut', x, z);
      }
    }
    let umb = 0;
    for (let i = 3; i < sand.length && umb < 6; i += 5) {
      const [x, z] = sand[i];
      if (C.occ.hit(x, z, 3.5) || C.trees.hit(x, z, 3) || inMask(x, z)) continue;
      const y = C.gy(x, z);
      KNOCK.begin('beach_umbrella', x, y, z, 0);
      B.add('pole', cyl(0.05, 0.06, 2.9, x, y, z, 6));
      const g = new THREE.ConeGeometry(2.6, 0.9, 6, 1, true); g.translate(x, y + 2.95, z); B.add('fabric', g);
      C.circ(x, z, 0.08, 3); C.occ.add(x, z, 2.8, 'umbrella'); umb++;
      KNOCK.end();
    }
    C.spawns.loiter.push({ x: sx - nx * 2, z: sz - nz * 2, name: 'Streets Beach' });
  }
  C.stats.streetsBeachPalms = palms;
  C.mark('Streets Beach', cx, cz);
}
function buildGrandArbour(C) {
  const { W, B } = C;
  let lines = W.roadsNamed('Grand Arbour').map(r => r.pts);
  if (!lines.length) {                                // fallback: the longest path through the Parklands
    const cand = W.roads.filter(r => r.play && (r.hw === 'footway' || r.hw === 'pedestrian' || r.hw === 'path') && W.inSouthBank(r.pts[0][0], r.pts[0][1]));
    cand.sort((a, b) => lineLength(b.pts) - lineLength(a.pts));
    if (cand[0]) lines = [cand[0].pts];
  }
  const good = c => c === 3 || c === 4 || c === 5 || c === 9 || c === 11 || c === 13;
  let arches = 0, flowers = 0;
  const half = 2.55, spring = 2.7, apex = 5.7;
  const Rr = ((half) ** 2 + (apex - spring) ** 2) / (2 * half), ccx = -half + Rr;
  const phiEnd = Math.acos(-ccx / Rr);
  const prof = [[-half - 0.22, 0], [-half - 0.08, 1.35], [-half, spring]];
  for (let k = 1; k <= 7; k++) { const ph = Math.PI - (Math.PI - phiEnd) * k / 7; prof.push([ccx + Rr * Math.cos(ph), spring + Rr * Math.sin(ph)]); }
  prof[prof.length - 1][0] = 0;
  lines.forEach((pts, li) => {
    let n = 0;
    // arches every 3 m (street check, south side: Grand Arbour: the real walk is a close-set vine tunnel; at 3.8 m the
    // hoops read as widely spaced)
    walkLine(pts, 3.0, 1.5, (x, z, dx, dz) => {
      const nx = dz, nz = -dx;
      const fl = C.code(x - nx * half, z - nz * half), frr = C.code(x + nx * half, z + nz * half);
      if (!good(fl) || !good(frr) || !W.inPlay(x, z)) return;
      const y = C.gy(x, z);
      const Wp = (a, h) => [x + nx * a, y + h, z + nz * a];
      for (const sg of [-1, 1]) {
        for (let k = 0; k < prof.length - 1; k++) {
          const a0 = prof[k][0] * sg, a1 = prof[k + 1][0] * sg;
          B.add('dc_galv', plate(Wp(a0, prof[k][1]), Wp(a1, prof[k + 1][1]), [dx, 0, dz], 0.11, 0.3));
        }
        C.circ(x + nx * (half + 0.22) * sg, z + nz * (half + 0.22) * sg, 0.16, 5.5);
      }
      // bougainvillea: magenta clusters climbing the ribs and over the crown, some green foliage
      srand(hsh('arb' + li + '_' + n));
      if (CITY_PASS) {
        // city pass (13_grand_arbour_179, 13b_grand_arbour_190): the ribs are clothed in GREEN vine from knee height to the
        // crown, the magenta is patchy; the old clusters read as pink pompoms on bare hoops
        for (const sg of [-1, 1]) for (const k of [1, 4]) {
          const kk = Math.min(prof.length - 2, k + (sr() < 0.5 ? 1 : 0)), pa = prof[kk][0] * sg, ph = prof[kk][1];
          leafy(B, sr() < 0.6 ? 'tree2' : 'bougain', sr(0.8, 1.05), x + nx * pa * 0.93, y + ph, z + nz * pa * 0.93, 0.95);
          flowers++;
        }
        leafy(B, sr() < 0.5 ? 'bougain' : 'tree2', sr(1.1, 1.4), x + nx * sr(-0.9, 0.9), y + apex - 0.3, z + nz * sr(-0.9, 0.9), 0.6);
        leafy(B, sr() < 0.5 ? 'bougain' : 'tree2', sr(0.9, 1.2), x + nx * sr(-1.8, 1.8), y + apex - 0.9, z + nz * sr(-1.8, 1.8), 0.6);   // the canopy closes over
        flowers += 2;
      } else if (sr() < 0.8) {
        const side = sr() < 0.5 ? -1 : 1;
        leafy(B, 'bougain', sr(0.8, 1.15), x + nx * side * (half - 0.1), y + sr(1.6, 2.8), z + nz * side * (half - 0.1), 0.9);
        leafy(B, 'bougain', sr(1.0, 1.35), x + nx * sr(-1.4, 1.4), y + apex - 0.2, z + nz * sr(-1.4, 1.4), 0.6);
        leafy(B, 'tree2', sr(0.8, 1.05), x - nx * side * (half - 0.4), y + sr(3.4, 4.6), z - nz * side * (half - 0.4), 0.8);
        flowers += 3;
      }
      if (n % 7 === 3) {                           // cream shade sail between this arch and the next
        const g = new THREE.BufferGeometry();
        const a = Wp(-1.6, apex - 1.0), b = Wp(1.8, apex - 0.4), c = [x + dx * 3.6 + nx * 0.2, y + apex - 0.7, z + dz * 3.6 + nz * 0.2];
        g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([0, -1, 0, 0, -1, 0, 0, -1, 0], 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
        B.add('dc_sail', g);
      }
      arches++; n++;
    });
    // the tropical garden either side (street check: palms, figs, ferns and bromeliads right up to the arches, not open
    // lawn): understorey clumps beside the posts and a palm or fig now and then behind them, on lawn or garden only
    walkLine(pts, 3.0, 0.7, (x, z, dx, dz) => {
      const nx = dz, nz = -dx;
      for (const sg of [-1, 1]) {
        srand(hsh('arbg' + li + Math.round(x * 3) + '_' + Math.round(z * 3) + sg));
        for (const d of [half + 1.4, half + 2.9]) {
          const ux = x + nx * sg * d + dx * sr(-0.8, 0.8), uz = z + nz * sg * d + dz * sr(-0.8, 0.8), c = C.code(ux, uz);
          if (c !== 5 && c !== 13) continue;
          leafy(B, sr() < 0.5 ? 'fig' : 'tree2', sr(0.8, 1.3), ux, C.gy(ux, uz) + 0.75, uz, 0.75);
          flowers++;
        }
        if (sr() < 0.28) {
          const tx = x + nx * sg * (half + 5.5), tz = z + nz * sg * (half + 5.5), c = C.code(tx, tz);
          if ((c === 5 || c === 13) && !C.trees.hit(tx, tz, 4) && !C.occ.hit(tx, tz, 1.5)) plant(C, sr() < 0.6 ? 'palm' : 'figSmall', tx, tz, 'arbt' + Math.round(tx) + '_' + Math.round(tz));
        }
      }
    });
    // keep generic clutter off the arbour corridor
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / L, uz = (bz - az) / L;
      const vx = -uz * 3.4, vz = ux * 3.4;
      C.addZone('arbour', [[ax - vx, az - vz], [bx - vx, bz - vz], [bx + vx, bz + vz], [ax + vx, az + vz]]);
    }
  });
  C.stats.arbourArches = arches; C.stats.arbourFlowerClusters = flowers;
  if (lines.length) { const p = lines[0][Math.floor(lines[0].length / 2)]; C.mark('Grand Arbour', p[0], p[1], { arches }); }
}
function buildPagoda(C) {
  const { W, B } = C;
  const ids = [23731495, 1460165987, 1460165999];
  const blds = ids.map(id => W.buildings.find(b => b.id === id)).filter(Boolean);
  const hide = blds.map(b => b.id);
  const rectOf = ring => {
    let cx = 0, cz = 0; for (const p of ring) { cx += p[0] / ring.length; cz += p[1] / ring.length; }
    let bi = 0, bl = 0;
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; bi = i; } }
    const a = ring[bi], b = ring[(bi + 1) % ring.length];
    const ux = (b[0] - a[0]) / bl, uz = (b[1] - a[1]) / bl, vx = -uz, vz = ux;
    let hu = 0, hv = 0; for (const p of ring) { hu = Math.max(hu, Math.abs((p[0] - cx) * ux + (p[1] - cz) * uz)); hv = Math.max(hv, Math.abs((p[0] - cx) * vx + (p[1] - cz) * vz)); }
    return { cx, cz, ux, uz, hu, hv };
  };
  const roofG = (cx, cz, ux, uz, hu, hv, y0, h, k) => {        // hipped square roof (frustum), k = top/bottom size
    const g = new THREE.CylinderGeometry(Math.SQRT2 * k, Math.SQRT2, 1, 4, 1); g.rotateY(Math.PI / 4); g.scale(hu, h, hv); g.translate(0, h / 2, 0);
    g.rotateY(Math.atan2(-uz, ux)); g.translate(cx, y0, cz); return g;
  };
  let main = blds[0] ? rectOf(blds[0].poly[0]) : null;
  if (!main) { const pl = W.place('Nepal Peace Pagoda'); if (!pl) return hide; main = { cx: pl.x, cz: pl.z, ux: 1, uz: 0, hu: 5.5, hv: 5.5 }; }
  const tower = (R, big) => {
    const { cx, cz, ux, uz } = R, hu = R.hu, hv = R.hv, y = C.gy(cx, cz);
    B.add('dc_brick', obox(cx, cz, ux, uz, hu + (big ? 1.6 : 0.6), hv + (big ? 1.6 : 0.6), y, y + 0.5));
    const b = y + 0.5, H1 = big ? 3.4 : 2.6;
    B.add('dc_pagodaTimber', obox(cx, cz, ux, uz, hu - 0.5, hv - 0.5, b, b + H1));
    // carved posts and lattice panels
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) B.add('dc_pagodaTimber', cyl(0.16, 0.18, H1 + 0.4, cx + ux * su * (hu - 0.3) - uz * sv * (hv - 0.3), b, cz + uz * su * (hu - 0.3) + ux * sv * (hv - 0.3), 6));
    for (const sgn of [-1, 1]) for (const [ax, az, h1, h2] of [[ux, uz, hu, hv], [-uz, ux, hv, hu]]) {
      const px = cx + (-az) * sgn * (h2 - 0.46), pz = cz + ax * sgn * (h2 - 0.46);
      B.add('black', obox(px, pz, ax, az, h1 * 0.55, 0.05, b + 0.6, b + H1 - 0.5));
    }
    B.add('dc_pagodaRoof', roofG(cx, cz, ux, uz, hu + 1.4, hv + 1.4, b + H1, big ? 1.7 : 1.4, 0.45));
    if (big) {
      const b2 = b + H1 + 1.2;
      B.add('dc_pagodaTimber', obox(cx, cz, ux, uz, (hu + 1.4) * 0.45, (hv + 1.4) * 0.45, b + H1 + 1.0, b2 + 2.2));
      B.add('dc_pagodaRoof', roofG(cx, cz, ux, uz, (hu + 1.4) * 0.7, (hv + 1.4) * 0.7, b2 + 2.2, 1.8, 0.12));
      B.add('yellow', cyl(0.05, 0.28, 1.8, cx, b2 + 3.9, cz, 8));
      B.add('yellow', sphere(0.2, cx, b2 + 4.0, cz, 1));
    } else {
      B.add('yellow', cyl(0.03, 0.14, 0.9, cx, b + H1 + 1.3, cz, 6));
    }
    C.rect(cx, cz, ux, uz, hu, hv, 8);
    C.occ.add(cx, cz, Math.max(hu, hv) + 1, 'pagoda');
  };
  tower(main, true);
  for (const b of blds.slice(1)) tower(rectOf(b.poly[0]), false);
  C.addZone('pagoda', [[main.cx - 12, main.cz - 12], [main.cx + 12, main.cz - 12], [main.cx + 12, main.cz + 12], [main.cx - 12, main.cz + 12]]);
  C.mark('Nepal Peace Pagoda', main.cx, main.cz);
  return hide;
}

// The Eagle St figs: huge Moreton Bay figs in the lawn island between the Eagle St carriageways (07b_eagle_st_019).
function buildEagleFigs(C) {
  const { W } = C;
  const probe = {};
  let sx = 0, sz = 0, n = 0;
  for (let dz = -45; dz <= 45; dz += 1.5) for (let dx = -45; dx <= 45; dx += 1.5) {
    const x = 620 + dx, z = -140 + dz, c = C.code(x, z);
    if (c !== 5 && c !== 13) continue;
    const r = W.nearestNamedRoad(x, z, 'Eagle Street', 30, probe);
    if (!r || r.dist - r.half < 2.5) continue;
    let roads = 0;                                        // an island: carriageway within 20 m on most sides
    for (let k = 0; k < 8; k++) { const a = k / 8 * TAU; for (let d = 2; d < 20; d += 1.5) { if (W.isRoad(x + Math.cos(a) * d, z + Math.sin(a) * d)) { roads++; break; } } }
    if (roads < 6) continue;
    sx += x; sz += z; n++;
  }
  if (n < 20) return;
  const cx = sx / n, cz = sz / n;
  if (C.code(cx, cz) !== 5 && C.code(cx, cz) !== 13) return;
  if (!C.trees.hit(cx, cz, 6)) plant(C, 'fig', cx, cz, 'eagleFig', { s: 1.1 });
  C.mark('Eagle St fig', cx, cz);
}

// The City Botanic Gardens' Alice St edge (Street View, street check 2026-10-02, Alice St 2-8): a black iron palisade
// behind the footpath, with gates where the garden paths come out, and right behind it a dense belt of Moreton Bay figs
// and rain trees with thick understorey and bamboo, their branches arching over the road. The game had open lawn and
// rows of palms with long views across to the skyline. Gardens Point Rd (street check, Gardens Point Rd 9-12): the same
// palisade and fig belt between the road and the Gardens, opposite QUT.
// Street check Area 3: Roma Street Parkland's edge on Parkland Blvd / Crescent is dense layered subtropical planting right
// to the kerb (figs, pines, palms; no fence), and Wickham Park on Wickham Tce is a black palisade behind a clipped hedge
// with a wall of big trees (Robert St 0, Bartley St). Both were open mown lawn.
const PARK_EDGES = [
  { park: 'Brisbane City Botanic Gardens', streets: ['Alice Street', 'Gardens Point Road'], fence: true, hedge: false, trees: ['fig', 'raintree'] },
  { park: 'Roma Street Parklands', streets: ['Parkland Boulevard', 'Parkland Crescent'], fence: false, hedge: false, trees: ['fig', 'conifer', 'palm', 'raintree'] },
  { park: 'Wickham Park', streets: ['Wickham Terrace'], fence: true, hedge: true, trees: ['fig', 'raintree'] },
  // Roma Street Parkland's Wickham Tce side is fenced too (Robert St 0: a black palisade behind a clipped hedge, big trees)
  { park: 'Roma Street Parklands', streets: ['Wickham Terrace'], fence: true, hedge: true, trees: ['fig', 'raintree', 'conifer'] },
];
// Two iron fences on George St's north-east side that players walked through (street pass batch 5's survey, Street View Sep
// 2024; built in batch 6). The Queensland Club, s 1124-1176: a black iron palisade on a white rendered plinth with square
// white piers, along the back of the footpath, the club's garden behind it and its gate at s 1150. The City Botanic Gardens,
// s 1189-1240: the black palisade on a low sandstone kerb wall where the lawn starts. Each is a straight line in world x, z:
// origin o, direction u (normal = (u.z, -u.x), towards the fence), offset t from the line, stretch a0..a1 along it, gates
// as gaps, and the surface codes that must be behind it (paving behind the club, lawn behind the Gardens' fence: gaps
// open themselves where a path comes out). Measured from the map's surface (the footpath ends 10.5 m out at the club, the
// lawn starts 17 m out at the Gardens). Estimated: pier spacing 3.6 m, heights, the club's gate width.
const FENCE_LINES = [
  { name: 'Queensland Club', o: [327.35, 599.93], u: [0.654, 0.757], t: 10.8, a0: 1.5, a1: 47, gaps: [[24.5, 27.5]], behind: [3], plinth: 'whiteStone', plinthH: 0.5, top: 1.9, piers: 3.6 },
  { name: 'City Botanic Gardens, George St', o: [367.36, 645.97], u: [0.651, 0.759], t: 16.7, a0: 3, a1: 55, gaps: [], behind: [5, 13], plinth: 'sandstone', plinthH: 0.3, top: 1.8, piers: 0 },
];
function fenceLines(C, bars) {
  const stone = {};
  let m = 0;
  for (const F of FENCE_LINES) {
    const [ox, oz] = F.o, [ux, uz] = F.u, nx = uz, nz = -ux;
    const at = (a, t) => [ox + ux * a + nx * t, oz + uz * a + nz * t];
    const ok = a => {
      if (F.gaps.some(([g0, g1]) => a >= g0 && a <= g1)) return false;
      const [x, z] = at(a, F.t), [bx, bz] = at(a, F.t + 1.2), c = C.code(x, z);
      return c !== 2 && c !== 6 && F.behind.includes(C.code(bx, bz));
    };
    const runs = [];
    let r0 = null;
    for (let a = F.a0; a <= F.a1 + 1e-6; a += 0.5) {
      if (ok(a)) { if (r0 === null) r0 = a; continue; }
      if (r0 !== null && a - 0.5 - r0 >= 1) runs.push([r0, a - 0.5]);
      r0 = null;
    }
    if (r0 !== null && F.a1 - r0 >= 1) runs.push([r0, F.a1]);
    for (const [a0, a1] of runs) {
      const L = a1 - a0, [cx, cz] = at((a0 + a1) / 2, F.t), y = C.gy(cx, cz), yp = y + F.plinthH;
      (stone[F.plinth] ||= []).push(obox(cx, cz, ux, uz, L / 2, 0.18, y, yp));                       // the plinth / kerb wall
      for (let s = 0.1; s < L; s += 0.18) { const [x, z] = at(a0 + s, F.t); bars.push(obox(x, z, ux, uz, 0.013, 0.013, yp, y + F.top)); }
      for (const yy of [yp + 0.12, y + F.top - 0.22]) bars.push(obox(cx, cz, ux, uz, L / 2, 0.022, yy, yy + 0.05));
      if (F.piers) for (let s = 0; s <= L + 1e-6; s += Math.min(F.piers, L)) {                           // square rendered piers with caps
        const [x, z] = at(a0 + s, F.t);
        stone[F.plinth].push(obox(x, z, ux, uz, 0.22, 0.22, y, y + F.top + 0.15), obox(x, z, ux, uz, 0.27, 0.27, y + F.top + 0.15, y + F.top + 0.25));
      } else for (const s of [0, L]) { const [x, z] = at(a0 + s, F.t); bars.push(obox(x, z, ux, uz, 0.05, 0.05, yp, y + F.top + 0.1)); }
      C.rect(cx, cz, ux, uz, L / 2, 0.2, F.top);
      m += L;
    }
  }
  for (const k in stone) if (stone[k].length) C.B.add(k, mergeAll(stone[k]));
  return m;
}
function buildGardensEdge(C) {
  const bars = [];
  let fenceM = 0, trees = 0, shrubs = 0, hedges = 0;
  for (const E of PARK_EDGES) {
    const n = parkEdge(C, E, bars);
    fenceM += n.fenceM; trees += n.trees; shrubs += n.shrubs; hedges += n.hedges;
  }
  C.stats.georgeStFenceM = Math.round(fenceLines(C, bars));
  if (bars.length) C.B.add('dc_steelDark', mergeAll(bars));
  C.stats.gardensFenceM = Math.round(fenceM); C.stats.gardensEdgeTrees = trees; C.stats.gardensShrubs = shrubs; C.stats.parkHedges = hedges;
}
function parkEdge(C, E, bars) {
  const { W } = C;
  const GARDEN_EDGE = new Set(E.streets);
  const park = W.place(E.park);
  const ring = park && park.poly;
  const res = { fenceM: 0, trees: 0, shrubs: 0, hedges: 0 };
  if (!ring || ring.length < 3) return res;
  const inPark = (x, z) => W.pointInRing(ring, x, z);
  // where the Gardens lawn starts on side (nx, nz) of the street at (x, z): past the carriageway and the footpath, up to
  // 9 m on; -1 at a path, drive or building (a gate) or where the Gardens don't front the street
  const edgeAt = (x, z, nx, nz, r) => {
    let kd = -1;
    for (let d = 0.5; d <= r.w / 2 + 8; d += 0.5) { const q = C.code(x + nx * d, z + nz * d); if (q !== 2 && q !== 8) { kd = d; break; } }
    if (kd < 0) return -1;
    for (let d = kd + 1.2; d <= kd + 9; d += 0.5) {
      const qx = x + nx * d, qz = z + nz * d, q = C.code(qx, qz);
      if ((q === 5 || q === 13) && inPark(qx + nx, qz + nz)) return d;
      if (q === 2 || q === 6 || q === 11) return -1;
    }
    return -1;
  };
  let fenceM = 0, trees = 0, shrubs = 0, hedges = 0;
  for (const r of W.roads) {
    if (!GARDEN_EDGE.has(r.name) || !r.pts || r.pts.length < 2) continue;
    for (const sg of [1, -1]) {
      let run = [];
      const flush = () => {
        for (let i = 1; i < run.length; i++) {
          const a = run[i - 1], b = run[i], L = Math.hypot(b.x - a.x, b.z - a.z);
          if (L > 1.6 || a.gate || b.gate) continue;
          const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L, y = C.gy(a.x, a.z);
          if (E.hedge) for (let t = 0; t < L; t += 1.1) {                          // a clipped hedge just inside the fence
            leafy(C.B, 'tree2', 0.62, a.x + ux * t + a.nx * 0.7, y + 0.75, a.z + uz * t + a.nz * 0.7, 1.2); hedges++;
          }
          if (!E.fence) continue;
          for (let t = 0; t < L; t += 0.2) bars.push(obox(a.x + ux * t, a.z + uz * t, ux, uz, 0.012, 0.012, y, y + 1.8));
          for (const yy of [y + 0.15, y + 1.62]) bars.push(obox((a.x + b.x) / 2, (a.z + b.z) / 2, ux, uz, L / 2, 0.02, yy, yy + 0.05));
          if (i % 3 === 0) bars.push(obox(a.x, a.z, ux, uz, 0.05, 0.05, y, y + 1.95));
          C.rect((a.x + b.x) / 2, (a.z + b.z) / 2, ux, uz, L / 2, 0.06, 1.8);
          fenceM += L;
        }
        run = [];
      };
      walkLine(r.pts, 1, 0.5, (x, z, dx, dz) => {
        const nx = dz * sg, nz = -dx * sg, fd = edgeAt(x, z, nx, nz, r);
        if (fd < 0) { flush(); return; }
        const fx = x + nx * (fd - 0.3), fz = z + nz * (fd - 0.3);              // on the lawn edge, behind the footpath
        run.push({ x: fx, z: fz, gate: false, nx, nz });
      });
      flush();
    }
  }
  // the tree belt and understorey: 4-16 m inside the fence
  for (const r of W.roads) {
    if (!GARDEN_EDGE.has(r.name) || !r.pts || r.pts.length < 2) continue;
    for (const sg of [1, -1]) {
      walkLine(r.pts, 3, 1.5, (x, z, dx, dz) => {
        const nx = dz * sg, nz = -dx * sg, fd = edgeAt(x, z, nx, nz, r);
        if (fd < 0) return;
        const kd = fd - 2.4;                                                    // the old kerb-relative offsets
        const k = Math.round(x * 7 + z * 13);
        const T = E.trees, spots = [[kd + 6.5, T[(k >>> 1) % T.length], 1.05, 0], [kd + 13, T[((k >>> 1) + 1) % T.length], 1.0, 1]];
        for (const [d, kind, sc, row] of spots) {
          if ((k + row) % 2) continue;                                              // a tree every ~6 m per row, staggered
          const tx = x + nx * d + dx * 1.5, tz = z + nz * d + dz * 1.5, c = C.code(tx, tz);
          if (!(c === 5 || c === 13) || !inPark(tx, tz) || C.trees.hit(tx, tz, 5) || C.occ.hit(tx, tz, 1.5)) continue;
          plant(C, kind, tx, tz, 'gdn' + Math.round(tx) + '_' + Math.round(tz), { s: sc * (0.9 + u01('gs' + k) * 0.3) });
          trees++;
        }
        for (const d of [kd + 3.2, kd + 4.6, kd + 9.5]) {                             // understorey clumps
          const ux = x + nx * d + dx * u01('gu' + k + d) * 2, uz = z + nz * d + dz * u01('gv' + k + d) * 2, c = C.code(ux, uz);
          if (!(c === 5 || c === 13) || !inPark(ux, uz)) continue;
          const tall = u01('gb' + k + d) < 0.18;                                    // now and then a bamboo clump
          leafy(C.B, tall ? 'tree2' : 'fig', tall ? 1.4 : 0.8 + u01('gz' + k + d) * 0.5, ux, C.gy(ux, uz) + (tall ? 2.6 : 0.7), uz, tall ? 1.8 : 0.7);
          shrubs++;
        }
      });
    }
  }
  return { fenceM, trees, shrubs, hedges };
}

// The City Botanic Gardens inside (Street View, street check 2026-10-02: Bunya Walk, Central Path): a dense canopy of
// bunya pines, figs, palms and rainforest over the paths, not open lawn. Trees line the named paths in the species their
// names say, and the lawns between get their own denser mix (the city-wide park budget left the Gardens almost bare).
const GARDEN_AVENUES = [[/Bunya/, ['conifer', 'conifer', 'fig']], [/Weeping Fig/, ['fig']], [/Palm Avenue/, ['royalPalm', 'palm']], [/Foxtail/, ['palm']],
  [/Central Path/, ['fig', 'palm', 'raintree']], [/Curator/, ['raintree', 'fig', 'bottle']], [/Mangrove/, ['figSmall']], [/./, ['fig', 'raintree', 'conifer', 'palm']]];
function buildGardensTrees(C) {
  const { W } = C;
  const park = W.place('Brisbane City Botanic Gardens');
  const ring = park && park.poly;
  if (!ring || ring.length < 3) return;
  const inPark = (x, z) => W.pointInRing(ring, x, z);
  const lawn = (x, z) => { const c = C.code(x, z); return c === 5 || c === 13; };
  // lawn all round the trunk, so a fig's buttresses stay off the path (a fig drawn 1 m from the path filled the view)
  const roomy = (x, z, r) => { for (let k = 0; k < 8; k++) if (!lawn(x + Math.cos(k * TAU / 8) * r, z + Math.sin(k * TAU / 8) * r)) return false; return true; };
  const room = kind => (kind === 'fig' ? 3.4 : kind === 'figSmall' || kind === 'bottle' || kind === 'raintree' ? 2.4 : 1.6);
  let avenue = 0, lawnTrees = 0;
  for (const r of W.roads) {
    if (!r.pts || r.pts.length < 2 || !['footway', 'path', 'pedestrian', 'cycleway', 'service'].includes(r.hw)) continue;
    const mid = r.pts[r.pts.length >> 1];
    if (!inPark(mid[0], mid[1])) continue;
    const kinds = (GARDEN_AVENUES.find(([re]) => re.test(r.name || '')) || [0, ['fig']])[1];
    const step = /Palm|Foxtail/.test(r.name || '') ? 6 : r.name ? 9 : 16;          // unnamed paths: a lighter scatter
    for (const sg of [1, -1]) {
      walkLine(r.pts, step, u01('ga' + r.id + sg) * step, (x, z, dx, dz) => {
        const k0 = kinds[Math.floor(u01('gk' + Math.round(x) + '_' + Math.round(z) + sg) * kinds.length)];
        const d = (r.w || 2.5) / 2 + Math.max(3, room(k0) + 0.8), tx = x + dz * sg * d, tz = z - dx * sg * d;
        if (!inPark(tx, tz) || !roomy(tx, tz, room(k0)) || C.trees.hit(tx, tz, step * 0.6) || C.occ.hit(tx, tz, 1.5) || C.excluded(tx, tz)) return;
        const kind = k0;
        plant(C, kind, tx, tz, 'gav' + Math.round(tx) + '_' + Math.round(tz), { s: 0.95 + u01('gw' + Math.round(tx)) * 0.35 });
        avenue++;
      });
    }
  }
  // the lawns: a tree every ~13 m where the noise says grove, leaving open glades
  const xs = ring.map(p => p[0]), zs = ring.map(p => p[1]);
  const MIX = ['fig', 'raintree', 'conifer', 'palm', 'figSmall', 'fig', 'raintree', 'bottle', 'jacaranda'];
  for (let x = Math.min(...xs); x < Math.max(...xs); x += 13) for (let z = Math.min(...zs); z < Math.max(...zs); z += 13) {
    const jx = x + (u01('gx' + x + '_' + z) - 0.5) * 7, jz = z + (u01('gz' + x + '_' + z) - 0.5) * 7;
    if (!inPark(jx, jz) || !lawn(jx, jz) || !lawn(jx + 3, jz) || !lawn(jx - 3, jz) || !lawn(jx, jz + 3) || !lawn(jx, jz - 3)) continue;
    const g = Math.sin(jx / 37) * Math.cos(jz / 29) + Math.sin((jx + jz) / 53);               // groves and glades
    if (g < -0.35 || u01('gl' + x + '_' + z) < 0.25) continue;
    if (C.trees.hit(jx, jz, 9) || C.occ.hit(jx, jz, 2) || C.excluded(jx, jz)) continue;
    const kind = MIX[Math.floor(u01('gm' + x + '_' + z) * MIX.length)];
    if (!roomy(jx, jz, room(kind))) continue;
    plant(C, kind, jx, jz, 'glawn' + Math.round(jx) + '_' + Math.round(jz));
    lawnTrees++;
  }
  C.stats.gardensAvenueTrees = avenue; C.stats.gardensLawnTrees = lawnTrees;
}

// Clem Jones Promenade, South Bank (street check, south side: Clem Jones Promenade 3-13): the riverfront walk runs
// through an avenue of big figs whose canopies meet over it. The game had a few small trees on open lawn. Figs both
// sides every ~10 m, their trunks kept clear of the path and of anything already standing.
function buildPromenadeFigs(C) {
  const { W } = C;
  const ok = c => c === 3 || c === 4 || c === 5 || c === 13;
  const roomy = (x, z, r) => { for (let k = 0; k < 8; k++) { const c = C.code(x + Math.cos(k * TAU / 8) * r, z + Math.sin(k * TAU / 8) * r); if (!ok(c)) return false; } return true; };
  let n = 0;
  for (const r of W.roads) {
    if (r.name !== 'Clem Jones Promenade' || !r.pts || r.pts.length < 2) continue;
    for (const sg of [1, -1]) {
      walkLine(r.pts, 10, u01('cj' + r.id + sg) * 10, (x, z, dx, dz) => {
        const d = (r.w || 4) / 2 + 3.6, tx = x + dz * sg * d, tz = z - dx * sg * d;
        if (!ok(C.code(tx, tz)) || !roomy(tx, tz, 2.6) || C.trees.hit(tx, tz, 6) || C.occ.hit(tx, tz, 2) || C.excluded(tx, tz)) return;
        plant(C, 'fig', tx, tz, 'cj' + Math.round(tx) + '_' + Math.round(tz), { s: 0.95 + u01('cjs' + Math.round(tx)) * 0.3 });
        n++;
      });
    }
  }
  C.stats.promenadeFigs = n;
}

// Mangrove Walk (street check, Phase 2, Mangrove Walk 0-6): the boardwalk runs through a mangrove thicket on its inland
// side, grey mangroves 4-6 m tall with many stems and prop roots standing in the mud right up to the rail, and the river
// open on the other side. The game had a bare water channel against a concrete wall.
// (ax, az): the way out, away from the walk, that the stems lean (the canopy overhangs the rail, the deck stays clear)
function tMangrove(C, x, z, y, s, ax = 0, az = 0) {
  for (let k = 0; k < 6; k++) {                                         // prop roots arching into the mud
    const a = k / 6 * TAU + sr(0, 0.6), r = sr(0.9, 1.5) * s;
    TR(C, trunkSeg([x + Math.cos(a) * r, y, z + Math.sin(a) * r], [x + Math.cos(a) * 0.25 * s, y + sr(1.3, 1.9) * s, z + Math.sin(a) * 0.25 * s], 0.05, 0.04), AT.pale);
  }
  const n = 2 + Math.floor(sr(0, 1.99));
  for (let k = 0; k < n; k++) {                                         // short grey stems, leaning out, a low dense crown
    const a = sr(0, TAU), r = sr(0.3, 0.9) * s, top = [x + Math.cos(a) * r + ax * 0.5 * s, y + sr(3.4, 4.2) * s, z + Math.sin(a) * r + az * 0.5 * s];
    TR(C, trunkSeg([x, y + 1.2 * s, z], top, 0.12 * s, 0.07 * s), AT.pale);
    leafy(C.B, k % 2 ? 'tree' : 'tree2', sr(1.7, 2.2) * s, top[0], top[1] + 0.4 * s, top[2], 0.6);
    leafy(C.B, 'tree2', sr(1.3, 1.7) * s, top[0] + ax * 0.6, top[1] - 0.9 * s, top[2] + az * 0.6, 0.55);
  }
}
function buildMangroves(C) {
  const { W } = C;
  let n = 0;
  for (const r of W.roads) {
    if (r.name !== 'Mangrove Walk' || !r.pts || r.pts.length < 2) continue;
    for (const sg of [1, -1]) {
      walkLine(r.pts, 2.6, 1.3, (x, z, dx, dz) => {
        const nx = dz * sg, nz = -dx * sg, d0 = (r.w || 2.5) / 2 + 2.6;
        let land = -1;                                                   // the inland side: the bank within 26 m
        for (let d = d0; d <= 26; d += 0.5) { const c = C.code(x + nx * d, z + nz * d); if (c !== 1 && c !== 7 && c !== 0) { land = d; break; } }
        if (land < 0) return;
        for (let d = d0; d < land + 2.5; d += 2.3) {
          const j = u01('mg' + Math.round(x * 3) + '_' + Math.round(z * 3) + '_' + Math.round(d));
          const tx = x + nx * d + dx * (j - 0.5) * 1.6, tz = z + nz * d + dz * (j - 0.5) * 1.6, c = C.code(tx, tz);
          srand(hsh('mg' + Math.round(tx * 10) + '_' + Math.round(tz * 10)) || 1);
          if (c === 1) tMangrove(C, tx, tz, WATER_Y - 0.1, 0.8 + j * 0.3, nx, nz);
          else if (d >= land && (c === 3 || c === 4 || c === 5 || c === 13) && !C.occ.hit(tx, tz, 1.2)) tMangrove(C, tx, tz, C.gy(tx, tz) - 1.2, 0.7 + j * 0.25, nx, nz);
          else continue;
          n++;
        }
      });
    }
  }
  C.stats.mangroves = n;
}

// ================================================================================================= signals
function buildSignals(C) {
  const { W, RN } = C;
  let heads = null, fallback = false;
  try { heads = RN && Array.isArray(RN.signalHeads) && RN.signalHeads.length ? RN.signalHeads : null; } catch { heads = null; }
  if (!heads) { heads = deriveSignalHeads(C); fallback = true; }
  const placed = new Grid(4), probe = {};
  let n = 0;
  for (const h0 of heads) {
    if (!W.inPlay(h0.x, h0.z)) continue;
    let h = h0;
    if (C.road.at(h.x, h.z)) {                // a head on the carriageway: step out to the nearest kerb-side footpath
      const k = W.nearestRoad(h.x, h.z, 25, true, probe);
      let moved = null;
      if (k) for (let e = 0.3; e <= 4 && !moved; e += 0.3) {
        const x = h.x + k.nx * e, z = h.z + k.nz * e, c = C.code(x, z);
        if (c === 3 || c === 4 || c === 5 || c === 11 || c === 12 || c === 13 || c === 7) moved = { ...h, x: x + k.nx * 0.4, z: z + k.nz * 0.4 };
      }
      if (moved) h = moved;            // (else C.fit below looks further out: OSM widths narrower than the drawn road)
    }
    if (C.code(h.x, h.z) === 6) {               // a head inside a building's outline: back out towards the road
      const k = W.nearestRoad(h.x, h.z, 25, true, probe);
      for (let s = 0.2; k && s <= 3; s += 0.2) { const x = h.x - k.nx * s, z = h.z - k.nz * s; if (C.code(x, z) !== 6) { h = { ...h, x: x - k.nx * 0.3, z: z - k.nz * 0.3 }; break; } }
    }
    { const f = C.fit(h.x, h.z, 0.12, 0.15, 8); if (!f) { C.stats.signalPolesNoKerb = (C.stats.signalPolesNoKerb || 0) + 1; continue; } if (f[0] !== h.x || f[1] !== h.z) h = { ...h, x: f[0], z: f[1] }; }
    if (C.code(h.x, h.z) === 6) continue;
    { const o = C.offRoad(h.x, h.z, 0.15, 4); if (!o) { C.stats.signalPolesInRoad = (C.stats.signalPolesInRoad || 0) + 1; continue; } if (o[0] !== h.x || o[1] !== h.z) h = { ...h, x: o[0], z: o[1] }; }
    // not in the walking line of a crossing (its kerb ramp): beside it, 0.9 m off the line
    for (const cr of W.crossings || []) {
      const ax = cr.a[0], az = cr.a[1], ex = cr.b[0] - ax, ez = cr.b[1] - az, L = Math.hypot(ex, ez);
      if (!(L > 2 && L < 70) || Math.abs(ax - h.x) > 80 || Math.abs(az - h.z) > 80) continue;
      const ux = ex / L, uz = ez / L, s = (h.x - ax) * ux + (h.z - az) * uz, lat = (h.x - ax) * -uz + (h.z - az) * ux;
      if (s < -1.5 || s > L + 1.5 || Math.abs(lat) >= 0.9) continue;
      const m = (lat >= 0 ? 1 : -1) * (0.9 - Math.abs(lat)), nx2 = h.x - uz * m, nz2 = h.z + ux * m;
      if (C.road.at(nx2, nz2) || C.road.gap(nx2, nz2, 0.3) < 0.2) continue;
      h = { ...h, x: nx2, z: nz2 }; C.stats.signalPolesOffCrossing = (C.stats.signalPolesOffCrossing || 0) + 1;
      break;
    }
    if (placed.hit(h.x, h.z, 1.2)) continue;
    const y = C.gy(h.x, h.z);
    const meta = { junction: h.junction, group: h.group, walk: h.walk ?? h.group };
    if (fallback) meta.off = h.off;
    // mast arm over wide approaches when the arm tip (local +X, 5 m) really is over the carriageway
    const r = W.nearestRoad(h.x, h.z, 20, true, probe);
    const tipx = h.x + Math.cos(h.ry) * 4.6, tipz = h.z - Math.sin(h.ry) * 4.6;
    const wide = r && (r.road.w >= 13 || (r.road.lanes || 0) >= 4);
    const mast = wide && C.road.at(tipx, tipz) && !placed.hit(h.x, h.z, 30, 'mast' + h.junction);
    const name = mast ? 'mast_arm_pole' : 'signal_pole';
    C.put(name, h.x, y, h.z, h.ry, meta);
    C.lensMetas[name].push(meta);
    placed.add(h.x, h.z, 0.2, mast ? 'mast' + h.junction : 'pole');
    C.circ(h.x, h.z, mast ? 0.16 : 0.1, 6);
    C.occ.add(h.x, h.z, 1.0, 'signal');
    let jp = C.junctionPoles.get(h.junction); if (!jp) C.junctionPoles.set(h.junction, jp = []); jp.push(h);
    n++;
  }
  // one signal controller cabinet per junction, set back on the footpath near a pole
  let boxes = 0;
  for (const [j, list] of C.junctionPoles) {
    for (const h of list) {
      const k = kerbFrame(C, h.x, h.z, 20);
      if (!k) continue;
      const px = h.x + k.nx * 1.6 + k.tx * 2.2, pz = h.z + k.nz * 1.6 + k.tz * 2.2, c = C.code(px, pz);
      if (!(c === 3 || c === 4) || C.occ.hit(px, pz, 0.9) || C.excluded(px, pz)) continue;
      const c2 = C.code(px + k.nx * 0.8, pz + k.nz * 0.8);
      if (c2 === 2 || c2 === 8) continue;
      C.put('electrical_box', px, C.gy(px, pz), pz, angOf(-k.nx, -k.nz));
      C.rect(px, pz, k.tx, k.tz, 0.5, 0.26, 1.2); C.occ.add(px, pz, 0.8, 'ebox');
      boxes++;
      break;
    }
  }
  C.stats.signalSource = fallback ? 'derived' : 'RN.signalHeads';
  C.stats.signalJunctions = C.junctionPoles.size;
  C.stats.signalControllers = boxes;
}
// No road network: cluster OSM traffic_signals nodes into junctions and put a pole on the nearside kerb of each
// approach, facing oncoming traffic (left-hand traffic), two phase groups per junction by approach bearing.
function deriveSignalHeads(C) {
  const { W, IDX } = C;
  const sig = W.pointsOf('signal').filter(p => W.inPlay(p.x, p.z));
  const parent = sig.map((_, i) => i), find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const g = new Grid(25);
  sig.forEach((p, i) => g.add(p.x, p.z, 0, 0, i));
  sig.forEach((p, i) => g.each(p.x, p.z, 25, o => { if (Math.hypot(o.x - p.x, o.z - p.z) < 25) { const a = find(i), b = find(o.data); if (a !== b) parent[a] = b; } }));
  const clusters = new Map();
  sig.forEach((p, i) => { const r = find(i); let l = clusters.get(r); if (!l) clusters.set(r, l = []); l.push(p); });
  const heads = [];
  let jn = 0;
  for (const members of clusters.values()) {
    const jid = 'j' + (jn++);
    const cx = members.reduce((a, p) => a + p.x, 0) / members.length, cz = members.reduce((a, p) => a + p.z, 0) / members.length;
    const arms = [];
    let maxW = 0;
    const midBlock = members.every(p => p.c === 'pedestrian_crossing');
    for (const p of members) {
      const u = IDX.nodes.get(p.id);
      if (u) for (let k = 0; k < u.refs.length; k += 2) { const r = u.refs[k]; maxW = Math.max(maxW, r.w); }
    }
    for (const p of members) {
      const u = IDX.nodes.get(p.id);
      const refs = [];
      if (u) for (let k = 0; k < u.refs.length; k += 2) refs.push([u.refs[k], u.refs[k + 1]]);
      if (!refs.length) {                               // node not on a car way: use the nearest carriageway
        const r = W.nearestRoad(p.x, p.z, 20, true, {});
        if (!r) continue;
        const pts = r.road.pts, i = r.t < 0.5 ? r.seg : r.seg + 1;
        refs.push([r.road, i]);
      }
      for (const [r, i] of refs) {
        if (!STREET_HW.has(r.hw) && r.hw !== 'trunk' && r.hw !== 'living_street' && r.hw !== 'service' && r.hw !== 'busway' && !r.hw.endsWith('_link')) continue;
        const d = midBlock || members.length === 1 && refs.length <= 1 ? 3 : Math.max(5, Math.min(14, 3 + maxW / 2));
        for (const dir of [1, -1]) {
          if (i + dir < 0 || i + dir >= r.pts.length) continue;
          // approaching traffic moves against `dir` (towards the node): allowed unless one-way forbids
          if (r.oneway === 1 && dir === 1) continue;
          if (r.oneway === -1 && dir === -1) continue;
          const a = alongFrom(r.pts, i, dir, d);
          const tx = -a.dx, tz = -a.dz;                  // travel direction of approaching traffic
          if (!midBlock && members.length > 1 && (tx * (cx - a.x) + tz * (cz - a.z)) < -2) continue;   // leaving the junction
          const lx = tz, lz = -tx;                       // nearside (left) kerb
          let px = 0, pz = 0, ok = false;
          for (let e = 0.6; e <= 3.2; e += 0.4) {
            px = a.x + lx * (r.w / 2 + e); pz = a.z + lz * (r.w / 2 + e);
            const c = C.code(px, pz);
            if (c === 3 || c === 4 || c === 5 || c === 11 || c === 12 || c === 13 || c === 7) { ok = true; break; }
          }
          if (!ok) continue;
          arms.push({ x: px, z: pz, ry: Math.atan2(-tx, -tz), bear: Math.atan2(tz, tx), w: r.w });
        }
      }
    }
    if (!arms.length) continue;
    arms.sort((a, b) => b.w - a.w);
    const ref = arms[0].bear;
    const off = hsh(jid) % 40;
    for (const a of arms) {
      let d = Math.abs(((a.bear - ref) % Math.PI + Math.PI) % Math.PI);
      d = Math.min(d, Math.PI - d);
      const group = d < Math.PI / 4 ? 0 : 1;
      heads.push({ junction: jid, group, walk: group, x: a.x, z: a.z, ry: a.ry, off });
    }
  }
  return heads;
}
/** Colours the signal lenses of instanceProps() lens sets: returns fn(t). Uses RN.signalState/walkState, or the
 *  fallback 40 s two-phase cycle stored in the metas (meta.off) when there is no road network. */
export function makeLensUpdater(lensSets, RN = null) {
  const cOn = { R: new THREE.Color(0xff2a1a), A: new THREE.Color(0xffa31a), G: new THREE.Color(0x2bff6a) };
  const cOff = new THREE.Color(0x151515), cRedMan = new THREE.Color(0xff3020), cGreenMan = new THREE.Color(0x40ff70);
  const caches = lensSets.map(L => new Int8Array(L.metas.length).fill(-1));
  const fbVeh = (m, t) => { const c = ((t + (m.off || 0)) % 40 + 40) % 40, s = m.group ? c - 20 : c; return s >= 0 && s < 16 ? 'G' : s >= 16 && s < 19 ? 'A' : 'R'; };
  const fbWalk = (m, t) => { const c = ((t + (m.off || 0)) % 40 + 40) % 40, s = m.walk ? c : c - 20; return s >= 0 && s < 9 ? 'G' : s >= 9 && s < 15 ? 'F' : 'R'; };
  const veh = (m, t) => (RN && RN.signalState && m.off === undefined ? RN.signalState(m.junction, m.group, t) : fbVeh(m, t));
  const walk = (m, t) => (RN && RN.walkState && m.off === undefined ? RN.walkState(m.junction, m.walk, t) : fbWalk(m, t));
  let next = -1;
  return t => {
    if (t >= next - 0.3 && t < next) return;
    next = t + 0.25;
    const flash = Math.floor(t * 2) % 2 === 0;
    lensSets.forEach((L, si) => {
      const c = L.key.slice(-1), isVeh = L.key.startsWith('lamp'), cache = caches[si];
      let changed = false;
      for (let i = 0; i < L.metas.length; i++) {
        const m = L.metas[i];
        if (m.junction === undefined) continue;
        let on;
        if (isVeh) on = veh(m, t) === c;
        else { const w = walk(m, t); on = c === 'G' ? w === 'G' : (w === 'R' || (w === 'F' && flash)); }
        const code = on ? 1 : 0;
        if (cache[i] !== code) { cache[i] = code; L.im.setColorAt(i, on ? (isVeh ? cOn[c] : c === 'G' ? cGreenMan : cRedMan) : cOff); changed = true; }
      }
      if (changed && L.im.instanceColor) L.im.instanceColor.needsUpdate = true;
    });
  };
}

// ================================================================================================= bus stops
// Brisbane City Council / TransLink stops (props and references: tools/make_props.py "Brisbane bus stops"):
//  * the sign stands at the boarding point, where traffic.js stops a bus's front door: CBD stops (TransLink names
//    "<Street> Stop <n>", north of the river) get the blue CBD 'bus stop blade' 0.62 m from the kerb, every other
//    stop the yellow 'J' pole 0.75 m from the kerb (BSD-3104), its arc over the footpath. Both print the stop's
//    real name (setupBusStopLenses below).
//  * a glass shelter (Adshel heritage green in the CBD, oOh!media charcoal elsewhere) goes upstream of the sign with
//    its light box towards it when the footpath fits it plus a 1.2 m clear path (BSD-2107/2108); otherwise the stop
//    is sign-only, with a seat against the property line when there is room (e.g. City Hall Adelaide St Stop 17).
//  * tactile ground indicators (BSD-5218): a warning pad at the boarding point and a directional trail from there
//    to the property line.
// BUS_STOP_STYLE forces one sign type everywhere ('blade' | 'jpole'); 'auto' follows the real CBD/suburban split.
export const BUS_STOP_STYLE = 'auto';
// Not every stop that could take a shelter has one (CBD awnings, budget): known ones from the Commons survey, the
// rest keep one ~70% of the time when it fits.
const SHELTER_KNOWN = [[/^Adelaide Street Stop 1[89]\b/, true], [/^Adelaide Street Stop (17|20|39|40|41)\b/, false], [/^Edward Street Stop 142\b/, false],
  [/^Melbourne St at (Manning|Cordelia) Street/, true]];
const SHELTER_ODDS = 0.7;
const STOP_FOOT = new Set([3, 4, 5, 11, 13]);          // surfaces a stop can stand on (foot, plaza, grass, path, garden)
const SHELTER_FOOT = new Set([3, 4, 5, 11]);
const SH = { x0: -2.42, x1: 2.62, zb: -0.74, zf: 1.12 };   // shelter roof footprint, three.js local (+Z = the road side)

// The drawn carriageway. ground.js draws W.roadSurface as road over everything but King George Square; the 1 m raster
// the furniture was laid out by is up to a metre off it at the kerbs, and it paints the bridge decks (7) over the road
// at Cultural Centre and on the William Jolly Bridge. Furniture placed by the raster alone stood in the gutter (benches,
// bins, street trees floating 12 cm over the asphalt) or out in the traffic lanes (signal poles on those two decks).
// Street audit 2026-10-04 (tools/audit_streets.mjs). -> { at(x, z, c?) -> drawn road?, gap(x, z, maxD) -> m to the kerb }
function drawnRoad(W) {
  const CELL = 32, grid = new Map(), polys = [], key = (i, j) => (i + 4096) * 8192 + (j + 4096);
  const EC = 4, edges = new Map(), segs = [];       // (each kerb segment once; the 4 m cells list segment numbers)
  // + the flat road-bridge decks ground.js draws as road (Parkland Blvd over the Parkland, the busway decks)
  const flat = (W._flatDeckRings || []).filter(r => r && r.length > 2).map(r => [r]);
  const FC = 8, flatCells = new Set();       // (the raster doesn't know the decks: always test exactly near one)
  for (const p of (W.roadSurface || []).concat(flat)) {
    if (!p || !p[0] || p[0].length < 3) continue;
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of p[0]) { if (x < b[0]) b[0] = x; if (z < b[1]) b[1] = z; if (x > b[2]) b[2] = x; if (z > b[3]) b[3] = z; }
    const i = polys.length; polys.push({ p, b });
    if (flat.includes(p)) for (let cx = Math.floor((b[0] - 1) / FC); cx <= Math.floor((b[2] + 1) / FC); cx++) for (let cz = Math.floor((b[1] - 1) / FC); cz <= Math.floor((b[3] + 1) / FC); cz++) flatCells.add(key(cx, cz));
    for (let cx = Math.floor(b[0] / CELL); cx <= Math.floor(b[2] / CELL); cx++) for (let cz = Math.floor(b[1] / CELL); cz <= Math.floor(b[3] / CELL); cz++) {
      const k = key(cx, cz); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i);
    }
    for (const ring of p) for (let a = 0, c = ring.length - 1; a < ring.length; c = a++) {
      const P0 = ring[c], P1 = ring[a];
      if (Math.abs(P1[0] - P0[0]) > 200 || Math.abs(P1[1] - P0[1]) > 200) continue;
      const si = segs.length / 4; segs.push(P0[0], P0[1], P1[0], P1[1]);
      for (let cx = Math.floor(Math.min(P0[0], P1[0]) / EC); cx <= Math.floor(Math.max(P0[0], P1[0]) / EC); cx++)
        for (let cz = Math.floor(Math.min(P0[1], P1[1]) / EC); cz <= Math.floor(Math.max(P0[1], P1[1]) / EC); cz++) {
          const k = key(cx, cz); let l = edges.get(k); if (!l) edges.set(k, l = []); l.push(si);
        }
    }
  }
  // (kept for the life of the city - world.decor.api: packed typed arrays, not growable JS arrays: the same numbers in
  //  roughly half the memory; ~40 MB of edge lists before)
  // (2026-10-18: and not one typed array per 4 m cell either - ~300k small Float64Arrays were ~37 MB of array objects
  //  for ~6 MB of numbers, the biggest single thing a phone kept after loading. One sorted key list, one start index per
  //  key, one array of numbers: the same numbers in the same order, so the same answers.)
  const eKeys = new Float64Array([...edges.keys()].sort((a, b) => a - b)), eStart = new Int32Array(eKeys.length + 1);
  { let n = 0; for (let i = 0; i < eKeys.length; i++) { eStart[i] = n; n += edges.get(eKeys[i]).length; } eStart[eKeys.length] = n; }
  // (2026-10-19: a segment crossing several cells is stored once, the cells hold its number - the same numbers read in
  //  the same order, so the same answers; ~16 MB -> ~5 MB kept)
  const eIdx = new Int32Array(eStart[eKeys.length]), eData = new Float64Array(segs);
  for (let i = 0; i < eKeys.length; i++) eIdx.set(edges.get(eKeys[i]), eStart[i]);
  edges.clear(); segs.length = 0;
  for (const [k, a] of grid) grid.set(k, Int32Array.from(a));
  return attachDrawnRoad({ grid, polys, flatCells, eKeys, eStart, eIdx, eData }, W);
}
/** the drawn carriageway's queries over its index (drawnRoad above; the baked gameplay data keeps the index) */
export function attachDrawnRoad(D, W) {
  const CELL = 32, EC = 4, FC = 8, key = (i, j) => (i + 4096) * 8192 + (j + 4096);
  const { grid, polys, flatCells, eKeys, eStart, eIdx, eData } = D;
  const edgeSlot = k => { let lo = 0, hi = eKeys.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1, v = eKeys[m]; if (v === k) return m; if (v < k) lo = m + 1; else hi = m - 1; } return -1; };
  const sq = W.cityhall && W.cityhall.square;
  const exact = (x, z) => {
    const a = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!a || (sq && W.pointInRing(sq, x, z))) return false;
    for (const i of a) { const { p, b } = polys[i]; if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && W.pointInPolyHoles(p, x, z)) return true; }
    return false;
  };
  const RD = c => c === 2 || c === 8;
  const at = (x, z, c = W.surfaceAt(x, z)) => {
    if (c === 0 || c === 1 || c === 6 || c === 10) return false;
    if (c === 7 || (flatCells.size && flatCells.has(key(Math.floor(x / FC), Math.floor(z / FC))))) return exact(x, z);
    // away from a raster kerb (no neighbouring cell of the other kind) the raster is right
    let mixed = false;
    for (let dz = -1; dz <= 1 && !mixed; dz++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dz) continue;
      const q = W.surfaceAt(x + dx, z + dz);
      if (RD(q) !== RD(c) || q === 7) { mixed = true; break; }
    }
    return mixed ? exact(x, z) : RD(c);
  };
  // distance from (x, z) to the nearest kerb line (road-surface edge), capped at maxD
  const gap = (x, z, maxD = 3) => {
    let best = maxD;
    for (let cx = Math.floor((x - maxD) / EC); cx <= Math.floor((x + maxD) / EC); cx++) for (let cz = Math.floor((z - maxD) / EC); cz <= Math.floor((z + maxD) / EC); cz++) {
      const si = edgeSlot(key(cx, cz)); if (si < 0) continue;
      const l = eData;
      for (let n = eStart[si], n1 = eStart[si + 1]; n < n1; n++) {
        const e = eIdx[n] * 4, ax = l[e], az = l[e + 1], dx = l[e + 2] - ax, dz = l[e + 3] - az, L2 = dx * dx + dz * dz || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)), d = Math.hypot(ax + dx * t - x, az + dz * t - z);
        if (d < best) best = d;
      }
    }
    return best;
  };
  return { at, gap, exact, data: D };
}

// Exact kerb from the road-surface polygons (the ground mesh draws its kerbs from the same rings; the 1 m surface
// raster alone puts signs up to half a metre into the gutter or the footpath).
function kerbFinder(W) {
  const CELL = 8, grid = new Map(), key = (i, j) => (i + 4096) * 8192 + (j + 4096);
  for (const poly of W.roadSurface || []) for (const ring of poly) for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const P0 = ring[b], P1 = ring[a];
    const i0 = Math.floor(Math.min(P0[0], P1[0]) / CELL), i1 = Math.floor(Math.max(P0[0], P1[0]) / CELL);
    const j0 = Math.floor(Math.min(P0[1], P1[1]) / CELL), j1 = Math.floor(Math.max(P0[1], P1[1]) / CELL);
    if (i1 - i0 > 40 || j1 - j0 > 40) continue;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = key(i, j); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(P0[0], P0[1], P1[0], P1[1]); }
  }
  // first road-edge crossing along (ox,oz) + (dx,dz) * t, t in [t0, t1] whose far side is not road; -1 if none
  return (C, ox, oz, dx, dz, t0, t1) => {
    const hits = [];
    const xa = ox + dx * t0, za = oz + dz * t0, xb = ox + dx * t1, zb = oz + dz * t1;
    const seen = new Set();
    for (let i = Math.floor(Math.min(xa, xb) / CELL); i <= Math.floor(Math.max(xa, xb) / CELL); i++)
      for (let j = Math.floor(Math.min(za, zb) / CELL); j <= Math.floor(Math.max(za, zb) / CELL); j++) {
        const l = grid.get(key(i, j)); if (!l) continue;
        for (let e = 0; e < l.length; e += 4) {
          const ex = l[e + 2] - l[e], ez = l[e + 3] - l[e + 1], den = dx * ez - dz * ex;
          if (Math.abs(den) < 1e-9) continue;
          const wx = l[e] - ox, wz = l[e + 1] - oz;
          const t = (wx * ez - wz * ex) / den, s = (wx * dz - wz * dx) / den;
          if (s < 0 || s > 1 || t < t0 || t > t1) continue;
          const kk = Math.round(t * 1000); if (seen.has(kk)) continue; seen.add(kk);
          hits.push(t);
        }
      }
    hits.sort((a, b) => a - b);
    for (const t of hits) {
      const q = C.code(ox + dx * (t + 0.45), oz + dz * (t + 0.45));
      if (q !== 2 && q !== 8) return t;
    }
    return -1;
  };
}

// TransLink stop names as the signs print them. Blade (CBD): "Adelaide Street Stop 19 at City Hall" ->
// ['City Hall', 'Adelaide Street', 'Stop 19'].  J pole: "Melbourne St at Manning Street, stop 4" -> 'Manning Street - 4'.
const LONG_ST = s => s.replace(/\bSt\b\.?$/, 'Street').replace(/\bTce\b\.?$/, 'Terrace').replace(/\bRd\b\.?$/, 'Road');
export function busStopLines(name, style) {
  let s = (name || '').replace(/\s+/g, ' ').trim();
  if (!s) return style === 'blade' ? ['Bus Stop'] : ['Bus Stop'];
  s = s.replace(/\s*Hail 'n' Ride\s*$/i, '');
  if (style === 'blade') {
    s = s.replace(/^(.*?)\s*\(Stop (\w+)\)\s*$/i, (m, a, n) => { const k = /\s+(at|near|opp|app)\s+(.+)$/i.exec(a); return k ? `${a.slice(0, k.index)} Stop ${n} ${k[1]} ${k[2]}` : `${a} Stop ${n}`; });
    const m = /^(.+?)\s+stop\s+(\w+)(.*)$/i.exec(s);
    if (!m) return [LONG_ST(s)];
    let street = m[1], at = /\bat\s+(.+)$/i.exec(m[3]);
    const pre = /^(.+?)\s+(at|near)\s+(.+)$/i.exec(street);           // "Wickham Terrace at Chancellor Stop 131"
    if (pre) { street = pre[1]; if (!at && /^at$/i.test(pre[2])) at = [0, pre[3]]; }
    const extra = m[3].replace(/\s+(at|near|opp|app)\s+.+$/i, '').trim();
    const lines = [LONG_ST(street), `Stop ${m[2]}${extra ? ' ' + extra : ''}`];
    if (at) lines.unshift(at[1]);
    return lines;
  }
  // J pole band: "<place> - <n>", the place being what follows at/near (else the street)
  const num = (/,?\s*\bstop\s+(\w+)/i.exec(s) || /\s-\s*(\w+)\s*$/.exec(s) || [])[1];
  const place = (/\b(?:at|near|opp|app)\s+(.+?)(?:,?\s*\bstop\s+\w+|\s+-\s*\w+)?\s*$/i.exec(s) || [])[1]
    || s.replace(/,?\s*\bstop\s+\w+.*$/i, '').replace(/\s+-\s*\w+\s*$/, '');
  return [LONG_ST(place.trim()) + (num ? ' - ' + num : '')];
}

function buildBusStops(C) {
  const { W } = C;
  const stops = [], kerbAt = kerbFinder(W);
  const st = { shelters: 0, signs: 0, blades: 0, jpoles: 0, seats: 0, bins: 0, tgsi: 0, skipped: 0 };
  // OSM trees are planted after the stops without an occupancy test: keep shelters, seats and trails off them
  const trees = new Grid(8);
  for (const t of W.pointsOf('tree')) if (W.inPlay(t.x, t.z)) trees.add(t.x, t.z, 0.9);
  const foot = (x, z, set = STOP_FOOT) => set.has(C.code(x, z));
  // where the buses really halt (src/osm/roadnet.js snaps each stop onto its kerb lane, at least 13 m in from the junction
  // so the whole bus fits; src/osm/traffic.js lines the front door up with that point): the sign stands there, not up to
  // 16 m back at the OSM node (street audit 2026-10-04: buses stopped past the sign at 27 stops)
  const halt = new Map();
  try {
    for (const e of (C.RN && C.RN.edges) || []) if (e.stops) for (const s of e.stops) { const q = C.RN.pointAt(e.pts, s.s); halt.set(s.id, q); }
  } catch { /* no road network (tests): OSM positions */ }
  for (const p of W.pointsOf('busstop')) {
    if (!W.inPlay(p.x, p.z)) continue;
    const name = p.name || '';
    if (/\b(station|busway|platform)\b/i.test(name)) continue;          // busway stations have their own platforms
    const r = W.nearestRoad(p.x, p.z, 14, true, {});
    if (!r || r.road.bridge || r.road.hw === 'busway' || r.road.svc === 'parking_aisle' || r.road.svc === 'driveway') continue;
    let nx = r.nx, nz = r.nz;
    const ow = r.road.oneway || 0;
    if (r.dist < r.half * 0.7) {                      // stop node drawn on the carriageway: use the nearside kerb
      if (ow) { const sx = r.dirx * ow, sz = r.dirz * ow; nx = sz; nz = -sx; }
      else if (r.dist < 0.5) { nx = r.dirz; nz = -r.dirx; }
    }
    const bt = ow ? [r.dirx * ow, r.dirz * ow] : [-nz, nx];          // bus travel direction along this kerb
    // kerb at the boarding point: road-surface edge along the normal (OSM half-width as the fallback)
    let kd = kerbAt(C, r.x, r.z, nx, nz, 0.3, r.half + 6);
    if (kd < 0) kd = r.half;
    let kx = r.x + nx * kd, kz = r.z + nz * kd;
    const k0x = kx, k0z = kz;                     // (the OSM node's kerb: the fallback when the halt's kerb won't take it)
    const hq = halt.get(p.id);
    if (hq) {                                     // the bus's halt point, if it is on this kerb's lane: the kerb beside it
      const ha = (hq[0] - kx) * bt[0] + (hq[1] - kz) * bt[1], ho = (hq[0] - kx) * nx + (hq[1] - kz) * nz;
      const kd2 = ho < 0.5 && ho > -9 && Math.abs(ha) < 24 ? kerbAt(C, hq[0], hq[1], nx, nz, 0.1, 12) : -1;
      if (kd2 >= 0 && foot(hq[0] + nx * (kd2 + 0.8), hq[1] + nz * (kd2 + 0.8))) {
        if (Math.abs(ha) > 1.5) st.aligned = (st.aligned || 0) + 1;
        kx = hq[0] + nx * kd2; kz = hq[1] + nz * kd2;
      }
    }
    const dup = () => stops.some(q => Math.hypot(q.kx - kx, q.kz - kz) < 14 && q.nx * nx + q.nz * nz > 0.3);
    if ((kx !== k0x || kz !== k0z) && dup()) { kx = k0x; kz = k0z; }   // (the halt runs into the next stop's zone)
    if (!foot(kx + nx * 0.8, kz + nz * 0.8)) { st.skipped++; continue; }                     // no footpath at this kerb
    if (dup()) continue;
    // CBD numbering: "<Street> Stop <n>", or a lower-case "stop <n>" >= 9 north of the river (Margaret St stop 93,
    // Turbot St stop 130); the fringe's "…, stop 1-8" / "… - 1" stops are suburban J poles
    const sn = /\bstop (\d+)/i.exec(name);
    const cbd = /\bStop \d/.test(name) || (W.side(kx, kz) === 1 && (sn ? +sn[1] >= 9 : !name));
    const style = BUS_STOP_STYLE === 'auto' ? (cbd ? 'blade' : 'jpole') : BUS_STOP_STYLE;
    const ry = angOf(-nx, -nz), Xx = Math.cos(ry), Xz = -Math.sin(ry), Fx = Math.sin(ry), Fz = Math.cos(ry);
    // kerb frame: a = along the bus's travel, o = out from the kerb across the footpath
    const at = (a, o) => [kx + bt[0] * a + nx * o, kz + bt[1] * a + nz * o];
    // usable footpath depth behind the kerb at along-offset a (to the property line / building / road)
    const depth = a => { let d = 0.3; while (d < 8) { const [x, z] = at(a, d + 0.25); if (!foot(x, z) || C.excluded(x, z)) break; d += 0.25; } return d; };
    // the sign: the boarding point, slid along the kerb off anything already standing there
    const so = style === 'blade' ? 0.62 : 0.75;
    let sa = null;
    for (let pass = 0; pass < 2 && sa === null; pass++) {
      if (pass) { if (kx === k0x && kz === k0z) break; kx = k0x; kz = k0z; }       // no room by the halt: the OSM kerb
      for (const a of [0, 0.8, -0.8, 1.6, -1.6, 2.4]) {
        const [x, z] = at(a, so);
        if (foot(x, z) && !C.occ.hit(x, z, 0.45) && !trees.hit(x, z, 0.3) && !C.excluded(x, z)) { sa = a; break; }
      }
    }
    if (sa === null) { st.skipped++; continue; }
    const [sx, sz] = at(sa, so), lines = busStopLines(name, style);
    C.put(style === 'blade' ? 'bus_stop_blade' : 'bus_stop_sign', sx, C.gy(sx, sz), sz, ry, { busStop: true, style, lines });
    C.circ(sx, sz, style === 'blade' ? 0.2 : 0.06, 3);
    st.signs++; st[style === 'blade' ? 'blades' : 'jpoles']++;
    // shelter: upstream of the sign with 1.4 m clear to it; needs the roof footprint on footpath, clear of other
    // furniture and trees, and a 1.2 m path in front of or behind it
    let shelter = null;
    const known = SHELTER_KNOWN.find(([re]) => re.test(name));
    const wantShelter = known ? known[1] : u01('shelter' + p.id) < SHELTER_ODDS;
    if (wantShelter) for (const ca of [-4.0, -5.2, -6.6]) {
      const cA = sa + ca, D = Math.min(depth(cA - 2.3), depth(cA), depth(cA + 2.3));
      if (D < 3.3) continue;
      // CBD: kerbside, the footpath runs behind it (Adelaide St Stop 19); suburbs: at the back, the footpath runs in
      // front of it (Melbourne St). Roof edge 0.95 m off the kerb .. 0.15 m off the property line.
      const co = cbd && D >= 4.0 ? 2.07 : Math.max(2.07, Math.min(3.2, D - 0.89));
      const [ox, oz] = at(cA, co);
      const Lw = (lx, lz) => [ox + Xx * lx + Fx * lz, oz + Xz * lx + Fz * lz];
      let ok = !C.excluded(ox, oz);
      for (let lx = SH.x0; ok && lx <= SH.x1 + 1e-6; lx += (SH.x1 - SH.x0) / 6) for (const lz of [SH.zb, 0.2, SH.zf]) {
        const [x, z] = Lw(lx, lz);
        if (!foot(x, z, SHELTER_FOOT) || C.occ.hit(x, z, 0.35) || trees.hit(x, z, 0.4)) { ok = false; break; }
      }
      if (!ok) continue;
      shelter = { ox, oz, Lw, cA, co };
      break;
    }
    let wait = at(sa - 1.0, so + 0.5);
    if (shelter) {
      const { ox, oz, Lw } = shelter, cbdGreen = W.side(ox, oz) === 1 && cbd;
      C.put(cbdGreen ? 'bus_shelter' : 'bus_shelter_grey', ox, C.gy(ox, oz), oz, ry, { busStop: true, ad: hsh('ad' + p.id) % BUS_AD_CELLS });
      C.spawns.benches.push({ x: ox, z: oz, ry, kind: 'shelter' });      // people waiting on the slat bench (people.js SEATS)
      // solid back glazing, end screen and light box; the kerb side stays open
      const [b0x, b0z] = Lw(0, -0.6); C.rect(b0x, b0z, Xx, Xz, 2.3, 0.08, 2.5);
      const [e0x, e0z] = Lw(-2.26, 0.0); C.rect(e0x, e0z, Fx, Fz, 0.6, 0.06, 2.5);
      const [l0x, l0z] = Lw(2.41, 0.0); C.rect(l0x, l0z, Fx, Fz, 0.62, 0.12, 2.3);
      for (const lx of [-1.8, -0.6, 0.6, 1.8]) { const [x, z] = Lw(lx, -0.1); C.occ.add(x, z, 0.9, 'busstop'); }
      wait = Lw(-0.85, 0.05);                                              // in front of the bench
      st.shelters++;
    } else {
      // sign-only stop: a seat against the property line upstream of the sign when the footpath allows
      const ba = sa - 2.6, D = depth(ba);
      if (D >= 2.7) {
        const [bx, bz] = at(ba, D - 0.4);
        if (!C.occ.hit(bx, bz, 1.0) && !trees.hit(bx, bz, 0.9) && foot(bx, bz)) {
          C.put('bench', bx, C.gy(bx, bz), bz, ry);
          C.circ(bx + Xx * 0.55, bz + Xz * 0.55, 0.35, 0.8); C.circ(bx - Xx * 0.55, bz - Xz * 0.55, 0.35, 0.8);
          C.occ.add(bx, bz, 1.0, 'busstop');
          C.spawns.benches.push({ x: bx, z: bz, ry });
          wait = [bx - nx * 0.45, bz - nz * 0.45];
          st.seats++;
        }
      }
    }
    // tactile indicators: warning pad (2 x 1 modules of 0.6 m) at the boarding point just upstream of the sign, and a
    // directional trail from it across the footpath towards the property line
    const ta = sa - 0.95, cells = [];
    const [w0x, w0z] = at(ta - 0.3, 0.62), [w1x, w1z] = at(ta + 0.3, 0.62);
    if (foot(w0x, w0z) && foot(w1x, w1z) && !C.occ.hit(w0x, w0z, 0.2) && !C.occ.hit(w1x, w1z, 0.2)) {
      cells.push(['tgsi_warn', w0x, w0z], ['tgsi_warn', w1x, w1z]);
      const reach = Math.min(depth(ta) - 0.3, 4.5);                        // to the property line (forecourts: 4.5 m)
      for (let o = 1.22; o + 0.3 <= reach; o += 0.6) {
        const [x, z] = at(ta, o), [fx, fz] = at(ta, o + 0.55);
        if (!foot(x, z) || !foot(fx, fz) || C.excluded(fx, fz) || C.occ.hit(x, z, 0.25) || trees.hit(x, z, 0.5)) break;
        cells.push(['tgsi_dir', x, z]);
      }
      for (const [nm, x, z] of cells) { C.put(nm, x, C.gy(x, z), z, ry); C.occ.add(x, z, 0.35, 'tgsi'); }
      st.tgsi += cells.length;
    }
    C.occ.add(sx, sz, 0.5, 'busstop');                                     // (after the pad: it sits right beside it)
    // a council bin beside the sign, downstream and clear of the boarding point, about half the time (BSD-2109)
    if (u01('sbin' + p.id) < 0.5) {
      const [bx, bz] = at(sa + 1.25, so + 0.6);
      if (foot(bx, bz) && !C.occ.hit(bx, bz, 0.45) && !trees.hit(bx, bz, 0.5) && !C.excluded(bx, bz)) {
        C.put(cbd && u01('sbk' + p.id) < 0.7 ? 'bin_recycle' : 'bin', bx, C.gy(bx, bz), bz, ry);
        C.circ(bx, bz, 0.35, 1.1); C.occ.add(bx, bz, 0.6, 'bin');
        st.bins++;
      }
    }
    C.busZones.add(kx - nx * 1.5, kz - nz * 1.5, 12, 'busZone');
    // BUS ZONE plate where the zone starts, ~15 m upstream of the sign (Brisbane kerbs: the stop's length is signed)
    for (const za of [-15, -13.5, -16.5, -12]) {
      const [zx, zz] = at(sa + za, 0.45);
      if (!foot(zx, zz) || C.road.at(zx, zz) || C.road.gap(zx, zz, 0.4) < 0.3 || C.occ.hit(zx, zz, 0.6) || trees.hit(zx, zz, 0.6) || C.excluded(zx, zz)) continue;
      postSign(C, 'busZone', zx, zz, -bt[0], -bt[1], 0.33, 0.45, 2.2);
      break;
    }
    const rec = {
      x: kx - nx * 1.6, z: kz - nz * 1.6, kx, kz, nx, nz, dirx: bt[0], dirz: bt[1], ry,
      name, id: p.id, road: r.road.id, street: shortRoadName(r.road.name || ''), shelter: !!shelter, wait,
      sign: [sx, sz], style, lines,
    };
    stops.push(rec);
    C.spawns.busStops.push(rec);
  }
  C.stats.busShelters = st.shelters; C.stats.busStopPoles = st.signs; C.stats.busStopBlades = st.blades;
  C.stats.busStopJPoles = st.jpoles; C.stats.busStopSeats = st.seats; C.stats.busStopBins = st.bins; C.stats.tgsiModules = st.tgsi;
  C.stats.busStopsSkipped = st.skipped; C.stats.busStopsMovedToHalt = st.aligned || 0;
}

// ------------------------------------------------------------------ per-stop sign names and shelter posters
// The 'stopname' lens of bus_stop_sign / bus_stop_blade and the 'adpanel' lens of the shelters (tools/make_props.py)
// are InstancedMeshes whose instance colour carries each instance's atlas cell: rg = the cell's uv origin. One
// runtime atlas holds every stop's name (a single-channel texture: ink on white); the posters come from the glb's
// tex_ads (BUS_AD_CELLS cells, 2 x 2). Returns the poster material for the night glow list (main.js propGlow).
export const BUS_AD_CELLS = 4;
const BUS_LENS = new Set(['stopname', 'adpanel']);
export const isBusLens = L => BUS_LENS.has(L.key);
function cellMaterial(base, uniforms, fragInk) {
  base.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uCell0;\nuniform vec2 uCellScale;')
      .replace('#include <color_vertex>', `#include <color_vertex>
#ifdef USE_INSTANCING_COLOR
  #ifdef USE_MAP
    vMapUv = instanceColor.rg + ( uv - uCell0 ) * uCellScale;
  #endif
  #ifdef USE_EMISSIVEMAP
    vEmissiveMapUv = instanceColor.rg + ( uv - uCell0 ) * uCellScale;
  #endif
  vColor = vec4( 1.0 );
#endif`);
    if (fragInk) sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uInk;')
      .replace('#include <map_fragment>', '#ifdef USE_MAP\n  diffuseColor.rgb *= mix( uInk, vec3( 1.0 ), texture2D( map, vMapUv ).r );\n#endif');
  };
  return base;
}
export function setupBusStopLenses(lensSets) {
  const glow = [];
  if (typeof document === 'undefined') return glow;
  const sets = lensSets.filter(isBusLens);
  const names = sets.filter(L => L.key === 'stopname'), ads = sets.filter(L => L.key === 'adpanel');
  // ---- names atlas: blade cells 3 lines (128 x 107 px ~ 0.36 x 0.30 m), J-pole band cells 1 line (256 x 30 ~ 0.70 x 0.082 m)
  const AW = 1024, spec = { blade: { w: 128, h: 107 }, jpole: { w: 256, h: 30 } };
  const cellsOf = { blade: new Map(), jpole: new Map() };
  for (const L of names) for (const m of L.metas) { const sty = m.style === 'blade' ? 'blade' : 'jpole'; const k = (m.lines || ['Bus Stop']).join('\n'); if (!cellsOf[sty].has(k)) cellsOf[sty].set(k, null); }
  let y = 0;
  const layout = {};
  for (const sty of ['blade', 'jpole']) {
    const { w, h } = spec[sty], per = Math.floor(AW / w), n = cellsOf[sty].size;
    layout[sty] = { y0: y, per };
    let i = 0;
    for (const k of cellsOf[sty].keys()) { cellsOf[sty].set(k, [(i % per) * w, y + Math.floor(i / per) * h]); i++; }
    y += Math.ceil(n / per) * h;
  }
  const AH = Math.max(4, Math.ceil(y / 4) * 4);
  const cv = document.createElement('canvas'); cv.width = AW; cv.height = AH;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, AW, AH);
  g.fillStyle = '#000'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
  const fit = (t, px, maxW, weight = 500) => { let fs = px; g.font = `${weight} ${fs}px ${FONT}`; while (g.measureText(t).width > maxW && fs > 8) { fs -= 1; g.font = `${weight} ${fs}px ${FONT}`; } };
  for (const sty of ['blade', 'jpole']) {
    const { w, h } = spec[sty];
    for (const [k, [cx, cy]] of cellsOf[sty]) {
      const lines = k.split('\n');
      if (sty === 'blade') {
        const lh = h / Math.max(3, lines.length + 0.4), top = cy + (h - lh * lines.length) / 2;
        lines.forEach((t, i) => { fit(t, Math.round(lh * 0.8), w - 8); g.fillText(t, cx + w / 2, top + lh * (i + 0.5)); });
      } else { fit(lines[0], Math.round(h * 0.78), w - 10); g.fillText(lines[0], cx + w / 2, cy + h / 2 + 1); }
    }
  }
  // single channel; glTF-style v runs down the image (the lens UVs came through GLTFLoader), so no row flip
  const src = g.getImageData(0, 0, AW, AH).data, data = new Uint8Array(AW * AH);
  for (let k = 0; k < AW * AH; k++) data[k] = src[k * 4];
  const tex = new THREE.DataTexture(data, AW, AH, THREE.RedFormat, THREE.UnsignedByteType);
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = 4;
  tex.needsUpdate = true;
  const ink = new THREE.Color(0x1b2a63);
  const c = new THREE.Color();
  for (const L of names) {
    const sty = L.metas[0] && L.metas[0].style === 'blade' ? 'blade' : 'jpole', { w, h } = spec[sty];
    const mat = cellMaterial(new THREE.MeshLambertMaterial({ color: 0xffffff, map: tex }), {
      uCell0: { value: new THREE.Vector2(0, 0) }, uCellScale: { value: new THREE.Vector2(w / AW, h / AH) }, uInk: { value: ink },
    }, true);
    mat.customProgramCacheKey = () => 'busStopName';
    mat.name = 'busStopNames_' + sty;
    L.im.mesh.material = mat; L.im.mesh.receiveShadow = true;           // lit like the sign face around it
    L.metas.forEach((m, i) => {
      const cell = cellsOf[sty].get((m.lines || ['Bus Stop']).join('\n')) || [0, layout[sty].y0];
      L.im.setColorAt(i, c.setRGB(cell[0] / AW, cell[1] / AH, 0));
    });
    L.im.instanceColor.needsUpdate = true;
  }
  // ---- posters: glb tex_ads (2 x 2 cells); the lens UVs sit on cell 0, top left (glTF v runs down)
  for (const L of ads) {
    const map = L.srcMat && L.srcMat.map;
    if (!map) continue;
    const cols = 2, rows = BUS_AD_CELLS / cols;
    const mat = cellMaterial(new THREE.MeshLambertMaterial({ color: 0xd8d8d8, map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 1 }), {
      uCell0: { value: new THREE.Vector2(0, 0) }, uCellScale: { value: new THREE.Vector2(1, 1) },
    }, false);
    mat.customProgramCacheKey = () => 'busStopAd';
    mat.name = 'busStopAds';
    L.im.mesh.material = mat; L.im.mesh.receiveShadow = true;
    L.metas.forEach((m, i) => { const k = (m.ad || 0) % BUS_AD_CELLS; L.im.setColorAt(i, c.setRGB((k % cols) / cols, Math.floor(k / cols) / rows, 0)); });
    L.im.instanceColor.needsUpdate = true;
    glow.push(mat);
  }
  return glow;
}

// ================================================================================================= OSM furniture
function buildOsmFurniture(C) {
  const { W } = C;
  const probe = {};
  // r: the thing's footprint radius; it is stepped back off the kerb (C.fit) when OSM or the snap left it in the gutter
  const spot = (p, r = 0.3, snapR = 3) => {
    let x = p.x, z = p.z;
    if (!W.inPlay(x, z)) return null;
    const c = C.code(x, z);
    if (BAD.has(c)) { const s = W.snapWalkable(x, z, snapR, {}, false); if (!s) return null; x = s.x; z = s.z; if (BAD.has(C.code(x, z))) return null; }
    const f = C.fit(x, z, r);
    if (!f) { C.stats.offKerbDropped = (C.stats.offKerbDropped || 0) + 1; return null; }
    // beside a river bridge's raised span, off its deck (a raster deck cell next to it): the deck is metres up now
    const RB = W.riverBridges;
    if (RB && RB.maskAt(f[0], f[1]) && RB.inBand(f[0], f[1], 4) && RB.liftAt(f[0], f[1]) > 0.3 && !RB.locate(f[0], f[1], {}, true)) { C.stats.offRiverDeck = (C.stats.offRiverDeck || 0) + 1; return null; }
    if (f[0] !== x || f[1] !== z) C.stats.offKerbMoved = (C.stats.offKerbMoved || 0) + 1;
    return f;
  };
  const faceNearest = (x, z, maxD, seed) => {         // ry that turns local +Z towards the nearest road or path
    const r = W.nearestRoad(x, z, maxD, false, probe);
    if (!r) return { ry: u01(seed) * TAU, dir: [1, 0], r: null };
    return { ry: angOf(-r.nx, -r.nz), dir: [r.dirx, r.dirz], r };
  };
  // benches
  for (const p of W.pointsOf('bench')) {
    const s = spot(p, 0.45); if (!s) continue;
    const [x, z] = s;
    if (C.occ.hit(x, z, 0.9)) continue;
    const f = faceNearest(x, z, 12, 'b' + p.id);
    let ry = f.ry;
    if (f.r && f.r.dist < 0.9) ry = angOf(f.r.dirz, -f.r.dirx);         // drawn on the path itself: face across it
    const y = C.gy(x, z);
    C.put('bench', x, y, z, ry);
    const ax = Math.cos(ry), az = -Math.sin(ry);
    C.circ(x + ax * 0.55, z + az * 0.55, 0.35, 0.8); C.circ(x - ax * 0.55, z - az * 0.55, 0.35, 0.8);
    C.occ.add(x, z, 1.0, 'bench');
    C.spawns.benches.push({ x, z, ry });
  }
  // bins: CBD stainless boxes with amber doors; South Bank pairs grey waste + yellow recycling
  for (const p of W.pointsOf('bin')) {
    const s = spot(p, 0.35); if (!s) continue;
    const [x, z] = s;
    if (C.occ.hit(x, z, 0.6)) continue;
    const f = faceNearest(x, z, 15, 'bn' + p.id), y = C.gy(x, z);
    if (W.inSouthBank(x, z)) {
      const ax = Math.cos(f.ry), az = -Math.sin(f.ry);
      C.put('bin', x - ax * 0.34, y, z - az * 0.34, f.ry); C.put('bin_recycle', x + ax * 0.34, y, z + az * 0.34, f.ry);
      C.circ(x, z, 0.6, 1.1);
    } else {
      C.put(u01('bk' + p.id) < 0.7 ? 'bin_recycle' : 'bin', x, y, z, f.ry);
      C.circ(x, z, 0.35, 1.1);
    }
    C.occ.add(x, z, 0.7, 'bin');
  }
  // bubblers
  for (const p of W.pointsOf('bubbler')) {
    const s = spot(p, 0.3); if (!s) continue;
    const [x, z] = s;
    if (C.occ.hit(x, z, 0.5)) continue;
    const f = faceNearest(x, z, 12, 'df' + p.id);
    C.put('drinking_fountain', x, C.gy(x, z), z, f.ry);
    C.circ(x, z, 0.28, 1.1); C.occ.add(x, z, 0.6, 'bubbler');
  }
  // bike racks, parallel to the nearest road/path
  C.racks = [];
  for (const p of W.pointsOf('bikerack')) {
    const s = spot(p, 0.4); if (!s) continue;
    const [x, z] = s;
    if (C.occ.hit(x, z, 1.0)) continue;
    const f = faceNearest(x, z, 15, 'br' + p.id), ry = alongRy(f.dir[0], f.dir[1]);
    C.put('bike_rack', x, C.gy(x, z), z, ry);
    C.rect(x, z, f.dir[0], f.dir[1], 1.25, 0.34, 0.9);
    C.occ.add(x, z, 1.4, 'rack');
    C.racks.push({ x, z, dx: f.dir[0], dz: f.dir[1], id: p.id, ry });
  }
  // street lights (OSM), arm out over the nearest road
  let lamps = 0;
  for (const p of W.pointsOf('lamp')) {
    const s = spot(p, 0.15); if (!s) continue;
    let [x, z] = s;
    const k = kerbFrame(C, x, z, 25);
    let ax, az;
    if (k) {
      if (k.gap < 0.4) { x = k.kx + k.nx * 0.6; z = k.kz + k.nz * 0.6; if (BAD.has(C.code(x, z))) continue; const f = C.fit(x, z, 0.15); if (!f) continue; [x, z] = f; }
      ax = -k.nx; az = -k.nz;
    } else {
      const f = W.nearestRoad(x, z, 20, false, probe);
      if (f) { ax = -f.nx; az = -f.nz; } else { const a = u01('lp' + p.id) * TAU; ax = Math.cos(a); az = Math.sin(a); }
    }
    { const o = C.offRoad(x, z, 0.2, 4); if (!o) continue; [x, z] = o; }
    if (C.occ.hit(x, z, 0.4)) continue;
    const y = C.gy(x, z);
    if (W.inSouthBank(x, z) && !k) parkLight(C, x, z, y);
    else { C.put('street_light', x, y, z, angOf(ax, az)); C.circ(x, z, 0.14, 9); C.lamp(x + ax * 2.28, z + az * 2.28, y); }
    C.occ.add(x, z, 0.6, 'lamp');
    lamps++;
  }
  C.stats.osmLamps = lamps;
}
function parkLight(C, x, z, y) {           // South Bank: slim black pole with a flat rectangular LED head
  const { B } = C;
  if (C.fit) { const f = C.fit(x, z, 0.1); if (!f) return; if (f[0] !== x || f[1] !== z) { [x, z] = f; y = C.gy(x, z); } }
  KNOCK.begin('park_light', x, y, z, 0);
  B.add('dc_atlas', cellUV(cyl(0.05, 0.07, 5.2, x, y, z, 6), AT.dark));
  B.add('dc_atlas', cellUV(box(0.7, 0.08, 0.28, x + 0.3, y + 5.24, z), AT.dark));
  B.add('dc_atlas', cellUV(box(0.6, 0.02, 0.2, x + 0.3, y + 5.19, z), AT.glow));
  C.circ(x, z, 0.1, 5); C.lamp(x + 0.3, z, y);
  KNOCK.end();
}
// Galvanised street light (same silhouette as the street_light prop, ~70 triangles) for the generated lights.
function lightPole(C, x, z, y, ax, az, banner = false) {   // (ax, az): unit vector from the pole out over the road
  const { B } = C;
  if (C.underDeck && C.underDeck(x, z, 0.6)) return false;  // under / against a raised overpass
  if (C.fit) { const f = C.fit(x, z, 0.15); if (!f) return false; if (f[0] !== x || f[1] !== z) { [x, z] = f; y = C.gy(x, z); } }
  KNOCK.begin('street_light', x, y, z, Math.atan2(ax, az));
  if (banner) {                              // a pair of festival banners on arms, readable along the street
    const ry = Math.atan2(-az, ax), bx = x + ax * 0.42, bz = z + az * 0.42;   // plane spans pole -> road, faces along the street
    for (const f of [0, Math.PI]) {
      const g = signPlane(0.56, 1.5, AT.banner, bx, y + 5.6, bz, ry + f);
      g.translate(Math.sin(ry + f) * 0.01, 0, Math.cos(ry + f) * 0.01);
      B.add('dc_atlas', g);
    }
    B.add('dc_atlas', cellUV(beam([x, y + 6.38, z], [x + ax * 0.72, y + 6.38, z + az * 0.72], 0.04), AT.galv));
  }
  B.add('dc_atlas', cellUV(cyl(0.058, 0.1, 8.45, x, y, z, 8), AT.galv));
  const ex = x + ax * 0.62, ez = z + az * 0.62;
  B.add('dc_atlas', cellUV(beam([x, y + 8.35, z], [ex, y + 9.02, ez], 0.1), AT.galv));
  B.add('dc_atlas', cellUV(beam([ex, y + 9.02, ez], [x + ax * 2.0, y + 9.12, z + az * 2.0], 0.08), AT.galv));
  const ry = Math.atan2(ax, az), hx = x + ax * 2.28, hz = z + az * 2.28;
  B.add('dc_atlas', cellUV(box(0.34, 0.09, 0.78, hx, y + 9.14, hz, ry), AT.dark));
  B.add('dc_atlas', cellUV(box(0.27, 0.02, 0.62, hx, y + 9.085, hz, ry), AT.glow));
  C.circ(x, z, 0.14, 9);
  C.lamp(hx, hz, y);
  KNOCK.end();
}

// ================================================================================================= street blades
function buildStreetBlades(C) {
  const { W, IDX } = C;
  // junction nodes where two or more differently named streets meet
  const jn = [];
  for (const [id, u] of IDX.nodes) {
    if (u.deg < 3 || !W.inPlay(u.x, u.z)) continue;
    const names = new Map();
    for (let k = 0; k < u.refs.length; k += 2) {
      const r = u.refs[k];
      if (!r.name || !BLADE_HW.has(r.hw) || r.svc === 'driveway') continue;
      const nm = shortRoadName(r.name);
      const e = names.get(nm) || { rank: 0, w: 0, arms: [] };
      e.rank = Math.max(e.rank, RANK[r.hw] || 1); e.w = Math.max(e.w, r.w);
      const i = u.refs[k + 1];
      for (const dir of [1, -1]) if (i + dir >= 0 && i + dir < r.pts.length) { const a = alongFrom(r.pts, i, dir, 6); e.arms.push([a.dx, a.dz]); }
      names.set(nm, e);
    }
    if (names.size >= 2) jn.push({ id, x: u.x, z: u.z, names });
  }
  // cluster dual-carriageway nodes (within 18 m) so each junction is signed once
  const g = new Grid(20), clusters = [];
  for (const j of jn) {
    let hit = null;
    g.each(j.x, j.z, 18, o => { if (Math.hypot(o.x - j.x, o.z - j.z) < 18) { hit = o.data; return true; } return false; });
    if (hit) { hit.members.push(j); continue; }
    const cl = { x: j.x, z: j.z, members: [j] }; clusters.push(cl); g.add(j.x, j.z, 0, 0, cl);
  }
  const probe = {};
  const poles = [];
  for (const cl of clusters) {
    const byName = new Map();
    for (const j of cl.members) for (const [nm, e] of j.names) {
      const b = byName.get(nm) || { rank: 0, w: 0, arms: [], x: j.x, z: j.z };
      b.rank = Math.max(b.rank, e.rank); b.w = Math.max(b.w, e.w); b.arms.push(...e.arms); byName.set(nm, b);
    }
    const top = [...byName.entries()].sort((a, b) => b[1].rank - a[1].rank || b[1].w - a[1].w).slice(0, 2);
    if (top.length < 2) continue;
    const [[nA, A], [nB, Bn]] = top;
    const jx = cl.members.reduce((s, m) => s + m.x, 0) / cl.members.length, jz = cl.members.reduce((s, m) => s + m.z, 0) / cl.members.length;
    // candidate corners: bisectors of every (arm of A, arm of B) pair, most orthogonal first
    const pairs = [];
    for (const a of A.arms) for (const b of Bn.arms) { const dot = a[0] * b[0] + a[1] * b[1]; if (dot > 0.85) continue; pairs.push({ a, b, q: Math.abs(dot) }); }
    pairs.sort((p, q) => p.q - q.q);
    const want = (A.rank >= 6 && Bn.rank >= 6) ? 2 : 1;
    const got = [];
    for (const pr of pairs) {
      if (got.length >= want) break;
      let bx = pr.a[0] + pr.b[0], bz = pr.a[1] + pr.b[1]; const bl = Math.hypot(bx, bz);
      if (bl < 0.2) continue;
      bx /= bl; bz /= bl;
      if (got.some(o => o.bx * bx + o.bz * bz > -0.2)) continue;     // second blade on the opposite corner
      let found = null;
      for (let d = 3; d <= 24; d += 0.5) {
        const x = jx + bx * d, z = jz + bz * d, c = C.code(x, z);
        if (c === 6 || c === 1) break;
        if (!(c === 3 || c === 4 || c === 11 || c === 13 || c === 5)) continue;
        const k = W.nearestRoad(x, z, 25, true, probe);
        if (k && k.dist - k.half < 0.45) continue;
        const x2 = x + bx * 0.4, z2 = z + bz * 0.4, c2 = C.code(x2, z2);
        if (!(c2 === 3 || c2 === 4 || c2 === 11 || c2 === 13 || c2 === 5) || C.occ.hit(x2, z2, 0.45)) continue;
        const k2 = W.nearestRoad(x2, z2, 25, true, probe);
        if (k2 && k2.dist - k2.half < 0.45) continue;
        found = [x2, z2]; break;
      }
      if (!found) continue;
      got.push({ bx, bz });
      poles.push({ x: found[0], z: found[1], a: pr.a, b: pr.b, nA, nB, cbd: W.side(found[0], found[1]) === 1 });
    }
  }
  C.dbgBlades = poles.map(p => ({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), a: p.a, b: p.b, nA: p.nA, nB: p.nB }));
  // atlas of the names actually used
  const names = [];
  for (const p of poles) for (const n of [p.nA, p.nB]) if (!names.includes(n)) names.push(n);
  const max = BLADE_MAX;
  const used = names.slice(0, max);
  const { B } = C;
  let n = 0;
  for (const p of poles) {
    const iA = used.indexOf(p.nA), iB = used.indexOf(p.nB);
    if (iA < 0 || iB < 0) continue;
    const y = C.gy(p.x, p.z);
    KNOCK.begin('street_blade', p.x, y, p.z, 0);
    B.add('dc_atlas', cellUV(cyl(0.045, 0.05, 3.55, p.x, y, p.z, 6), AT.galv));
    B.add('dc_atlas', cellUV(cyl(0.06, 0.06, 0.06, p.x, y + 3.55, p.z, 6), AT.galv));
    const blade = (dir, idx, h) => {
      const ry = alongRy(dir[0], dir[1]), bw = 1.15, bh = 0.215;
      // hang from the pole top, extending over the footpath along the street it names
      const cx = p.x + dir[0] * 0.02, cz = p.z + dir[1] * 0.02;
      B.add('dc_atlas', signPlane(bw, bh, bladeUV(idx), cx, y + h, cz, ry).translate(Math.sin(ry) * 0.012, 0, Math.cos(ry) * 0.012));
      B.add('dc_atlas', signPlane(bw, bh, bladeUV(idx), cx, y + h, cz, ry + Math.PI).translate(-Math.sin(ry) * 0.012, 0, -Math.cos(ry) * 0.012));
      return ry;
    };
    // blade for street A lies along A, blade for B along B (crossed pair on one pole)
    blade(p.a, iA, 3.35);
    blade(p.b, iB, 3.1);
    if (p.cbd) {                                  // yellow "Brisbane Central Traffic Area" plate under the lower blade
      const ryB = alongRy(p.b[0], p.b[1]);
      B.add('dc_atlas', signPlane(0.6, 0.225, PLATE_UV, p.x, y + 2.86, p.z, ryB).translate(Math.sin(ryB) * 0.012, 0, Math.cos(ryB) * 0.012));
      B.add('dc_atlas', signPlane(0.6, 0.225, PLATE_UV, p.x, y + 2.86, p.z, ryB + Math.PI).translate(-Math.sin(ryB) * 0.012, 0, -Math.cos(ryB) * 0.012));
    }
    C.circ(p.x, p.z, 0.06, 3.5); C.occ.add(p.x, p.z, 0.6, 'blade');
    KNOCK.end();
    n++;
  }
  C.stats.streetBladePoles = n; C.stats.streetBladeNames = used.length; C.stats.streetBladeNamesDropped = Math.max(0, names.length - max);
  C.bladeNames = used;
}

// ================================================================================================= parking + meters
function buildParking(C) {
  const { W, IDX } = C;
  const probe = {};
  let bays = 0, meters = 0;
  const hw = new Set(['residential', 'unclassified', 'tertiary', 'secondary']);
  for (const r of IDX.streets) {
    if (!hw.has(r.hw) || r.hw === 'busway') continue;
    const side = W.side(r.pts[0][0], r.pts[0][1]);
    if (r.hw === 'secondary' && side !== 2) continue;
    const ow = r.oneway || 0;
    if (r.w < (ow ? 6.5 : 9.5)) continue;
    if (u01('pk' + r.id) < 0.25) continue;
    const sides = ow && r.w < 8.5 ? [ow > 0 ? 1 : -1] : [1, -1];
    for (const sg of sides) {
      let run = 0, runMax = 3 + (hsh('rm' + r.id + sg) % 4), gapLeft = 0, meterDone = false;
      walkLine(r.pts, 6.3, 8 + u01('ps' + r.id + sg) * 6, (x, z, dx, dz) => {
        if (bays >= 220) return;
        if (gapLeft > 0) { gapLeft--; return; }
        const nx = dz * sg, nz = -dx * sg;
        // bays and kerb furniture from the drawn kerb beside this point (the OSM half-width is up to 2 m off it)
        let kd = r.w / 2 - 2;
        while (kd < r.w / 2 + 6 && C.road.at(x + nx * kd, z + nz * kd)) kd += 0.25;
        const px = x + nx * (kd - 1.15), pz = z + nz * (kd - 1.15);
        const fx = x + nx * (kd + 0.9), fz = z + nz * (kd + 0.9);
        const bad = () => { run = 0; gapLeft = 1 + (hsh('g' + Math.round(px) + Math.round(pz)) % 2); meterDone = false; };
        if (!W.inPlay(px, pz) || !C.road.at(px, pz) || kd < 3 || kd > r.w / 2 + 2) return bad();
        const fc = C.code(fx, fz);
        if (!(fc === 3 || fc === 4 || fc === 5 || fc === 13)) return bad();
        if (IDX.nearJunction(px, pz, 16) || C.occ.hit(px, pz, 1.2) || C.busZones.hit(px, pz, 0) || C.occ.hit(fx, fz, 0.4)) return bad();
        const k = W.nearestRoad(px, pz, 15, true, probe);
        if (k && k.road !== r && k.dist < k.half + 0.5) return bad();
        // parked cars face the traffic on their side: along the way on a one-way street (against it when oneway is -1),
        // else along it on the left side (sg 1, left-hand traffic) and against it on the right
        const fwd = ow ? ow > 0 : sg > 0;
        C.spawns.parking.push({ x: +px.toFixed(2), z: +pz.toFixed(2), ry: Math.atan2(dx, dz) + (fwd ? 0 : Math.PI), road: r.id, side: sg });
        C.occ.add(px, pz, 1.0, 'parking');
        bays++; run++;
        if (run === 1 && side === 1) {                // a 2P TICKET plate at the start of each run of CBD bays
          const sx = x + nx * (kd + 0.45) - dx * 2.5, sz = z + nz * (kd + 0.45) - dz * 2.5, tx = ow ? dx * ow : dx * sg, tz = ow ? dz * ow : dz * sg;
          if (!C.occ.hit(sx, sz, 0.5) && (C.code(sx, sz) === 3 || C.code(sx, sz) === 4) && C.road.gap(sx, sz, 0.4) >= 0.3) postSign(C, 'meter', sx, sz, -tx, -tz, 0.33, 0.45, 2.2);
        }
        if (!meterDone && run === 2) {
          const mx = x + nx * (kd + 0.55), mz = z + nz * (kd + 0.55);
          if (!C.occ.hit(mx, mz, 0.5) && (C.code(mx, mz) === 3 || C.code(mx, mz) === 4) && C.road.gap(mx, mz, 0.5) >= 0.4) {
            C.put('parking_meter', mx, C.gy(mx, mz), mz, angOf(nx, nz));
            C.circ(mx, mz, 0.2, 1.5); C.occ.add(mx, mz, 0.6, 'meter'); meters++; meterDone = true;
          }
        }
        if (run >= runMax) { run = 0; gapLeft = 1 + (hsh('gg' + bays) % 2); meterDone = false; }
      });
    }
  }
  C.stats.parkingBays = bays; C.stats.parkingMeters = meters;
}

// ================================================================================================= extra street lights
function buildExtraLights(C) {
  const { W, IDX } = C;
  const probe = {};
  let n = 0;
  for (const r of IDX.car) {
    if (!LIT_HW.has(r.hw) || r.bridge) continue;
    const cbd = W.side(r.pts[0][0], r.pts[0][1]) === 1 && STREET_HW.has(r.hw);
    const step = 40;                         // per side, staggered: a light every ~20 m alternating sides
    for (const sg of [1, -1]) {
      walkLine(r.pts, step, (sg > 0 ? 0 : step / 2) + u01('lt' + r.id) * 8, (x, z, dx, dz) => {
        const nx = dz * sg, nz = -dx * sg;
        const lx = x + nx * (r.w / 2 + 0.6), lz = z + nz * (r.w / 2 + 0.6);
        if (!W.inPlay(lx, lz)) return;
        const c = C.code(lx, lz);
        if (!(c === 3 || c === 4 || c === 5 || c === 11 || c === 13)) return;
        if (IDX.nearJunction(lx, lz, 9) || C.lamps.hit(lx, lz, 17) || C.occ.hit(lx, lz, 0.9) || C.excluded(lx, lz)) return;
        const k = W.nearestRoad(lx, lz, 15, true, probe);
        if (!k || k.dist - k.half < 0.35) return;
        lightPole(C, lx, lz, C.gy(lx, lz), -nx, -nz, cbd && u01('bn' + Math.round(lx) + ',' + Math.round(lz)) < 0.35);
        C.occ.add(lx, lz, 0.7, 'lamp');
        n++;
      });
    }
  }
  C.stats.extraLights = n;
}

// ================================================================================================= regulatory signs
// A sign on its own galvanised post: face k (SIGN_PX) w x h m with its centre hc m up, its front facing (fx, fz). The post
// joins the dc_atlas batch, the faces one dc_signs batch per chunk (no shadow, culled past 400 m). Knockable like a blade.
function postSign(C, k, x, z, fx, fz, w, h, hc = 2.3) {
  {  // (never in the carriageway: stepped out onto the footpath beside it, or left out - the F6 sweep's props in roads)
    const cc = C.code(x, z);
    if (cc === 2 || cc === 8) { const s = C.fit(x, z, 0.05, 0.25, 3.5); if (!s) return; x = s[0]; z = s[1]; const c2 = C.code(x, z); if (c2 === 2 || c2 === 8) return; }
  }
  const y = C.gy(x, z), ry = Math.atan2(fx, fz);
  KNOCK.begin('street_blade', x, y, z, ry);
  C.B.add('dc_atlas', cellUV(cyl(0.03, 0.03, hc + h / 2 + 0.04, x, y, z, 6), AT.galv));
  C.B.add('dc_signs~ns', signPlane(w, h, signUV(k), x + fx * 0.04, y + hc, z + fz * 0.04, ry));
  C.B.add('dc_signs~ns', signPlane(w, h, signUV(SIGN_BACK[k] || 'plate_b'), x + fx * 0.025, y + hc, z + fz * 0.025, ry + Math.PI));
  C.circ(x, z, 0.05, 2.5); C.occ.add(x, z, 0.5, 'sign');
  KNOCK.end();
  C.stats['sign_' + k] = (C.stats['sign_' + k] || 0) + 1;
  C.dbgSigns.push({ k, x: +x.toFixed(2), z: +z.toFixed(2), fx: +fx.toFixed(3), fz: +fz.toFixed(3) });
}
// a kerbside spot `back` m behind (bx, bz) on the side `sg` (+1 = left of travel (tx, tz)): the drawn kerb + `off`,
// slid along the kerb off whatever stands there; null if there is no footpath
function kerbSpot(C, bx, bz, tx, tz, sg, off = 0.55, maxW = 14) {
  const lx = tz * sg, lz = -tx * sg;
  for (const sl of [0, -1, 1, -2, 2]) {
    const x0 = bx + tx * sl, z0 = bz + tz * sl;
    let d = 0;
    while (d < maxW && C.road.at(x0 + lx * d, z0 + lz * d)) d += 0.25;
    if (d >= maxW) continue;
    const f = C.fit(x0 + lx * (d + off), z0 + lz * (d + off), 0.05, 0.35, 1.5);
    if (!f) continue;
    const c = C.code(f[0], f[1]);
    if (!(c === 3 || c === 4 || c === 5 || c === 11 || c === 13) || C.occ.hit(f[0], f[1], 0.45) || C.trees.hit(f[0], f[1], 0.6) || C.excluded(f[0], f[1])) continue;
    return f;
  }
  return null;
}
// GIVE WAY / STOP signs on the left kerb just before each holding line (src/osm/regsigns.js; ground.js paints the
// lines), and NO ENTRY pairs where a one-way street ends at a junction (both kerbs, facing anyone turning in against it).
function buildControlSigns(C) {
  const { W, IDX } = C;
  for (const L of controlLines(W)) {
    if (L.kind === 'signal' || !W.inPlay(L.x, L.z) || !C.road.at(L.x, L.z)) continue;
    const s = kerbSpot(C, L.x - L.dx * 1.3, L.z - L.dz * 1.3, L.dx, L.dz, 1, 0.6, L.w / 2 + 6);
    if (!s) { C.stats.controlSignsNoKerb = (C.stats.controlSignsNoKerb || 0) + 1; continue; }
    postSign(C, L.kind === 'stop' ? 'stop' : 'giveway', s[0], s[1], -L.dx, -L.dz, 0.75, 0.75, 2.45);
  }
  for (const r of IDX.car) {
    const ow = r.oneway || 0;
    if (!ow || !STREET_HW.has(r.hw) || r.w < 5 || !r.nodes || r.nodes.length !== r.pts.length) continue;
    const end = ow > 0 ? r.pts.length - 1 : 0, u = IDX.nodes.get(r.nodes[end]);
    if (!u || u.deg < 3 || !W.inPlay(u.x, u.z)) continue;
    // the street carries on past this junction (same name): not its end
    let goesOn = false;
    for (let k = 0; k < u.refs.length; k += 2) if (u.refs[k] !== r && u.refs[k].name && u.refs[k].name === r.name) goesOn = true;
    if (goesOn) continue;
    const a = alongFrom(r.pts, end, -ow, 4.5);               // 4.5 m back into the street from the junction
    if (a.moved < 4) continue;
    const tx = -a.dx, tz = -a.dz;                             // its traffic heads out to the junction
    for (const sg of [1, -1]) {
      const s = kerbSpot(C, a.x, a.z, tx, tz, sg, 0.55, r.w / 2 + 5);
      if (s) postSign(C, 'noentry', s[0], s[1], tx, tz, 0.45, 0.6, 2.3);
    }
  }
}

// ================================================================================================= road signs
function buildRoadSigns(C) {
  const { W, IDX } = C;
  const probe = {};
  let nost = 0, speed = 0;
  for (const r of IDX.streets) {
    const cbd = W.side(r.pts[0][0], r.pts[0][1]) === 1;
    if (!cbd) continue;
    const L = lineLength(r.pts), ow = r.oneway || 0;
    for (const sg of [1, -1]) {
      // No Stopping signs along the kerb, facing oncoming traffic in the kerb lane
      walkLine(r.pts, 52, 12 + u01('ns' + r.id + sg) * 20, (x, z, dx, dz) => {
        const nx = dz * sg, nz = -dx * sg;
        // 0.45 m behind the drawn kerb (the OSM half-width put them up to 2 m back, or in the gutter)
        let kd = 0;
        while (kd < r.w / 2 + 6 && C.road.at(x + nx * kd, z + nz * kd)) kd += 0.25;
        const px = x + nx * (kd + 0.45), pz = z + nz * (kd + 0.45);
        const c = C.code(px, pz);
        if (!(c === 3 || c === 4) || IDX.nearJunction(px, pz, 12) || C.occ.hit(px, pz, 1.2) || C.occ.hit(px, pz, 4, 'parking') || C.excluded(px, pz)) return;
        if (C.road.gap(px, pz, 0.4) < 0.3) return;
        // a median or a traffic island (another carriageway just beyond): no kerbside parking signs there
        if (C.road.at(px + nx * 2.5, pz + nz * 2.5) || C.road.at(px + nx * 4, pz + nz * 4)) { C.stats.medianSignsSkipped = (C.stats.medianSignsSkipped || 0) + 1; return; }
        const tx = ow ? dx * ow : -nz, tz = ow ? dz * ow : nx;
        // the CBD kerb isn't all No Stopping (Street View, street check 2026-10-02): loading and taxi zones between
        const u = u01('kz' + Math.round(px) + '_' + Math.round(pz));
        if (u < 0.2) { postSign(C, 'loading', px, pz, -tx, -tz, 0.33, 0.45, 2.2); return; }
        if (u < 0.27) { postSign(C, 'taxi', px, pz, -tx, -tz, 0.33, 0.45, 2.2); return; }
        C.put('sign_nostopping', px, C.gy(px, pz), pz, angOf(-tx, -tz));
        C.circ(px, pz, 0.05, 2.8); C.occ.add(px, pz, 0.5, 'sign');
        nost++;
      });
    }
    // 40 km/h area sign near the start of every third long block, nearside of traffic entering the block
    if (L > 70 && hsh('sp' + r.id) % 3 === 0) {
      const dir = ow < 0 ? -1 : 1, i0 = dir > 0 ? 0 : r.pts.length - 1;
      const a = alongFrom(r.pts, i0, dir, 16);
      const tx = a.dx, tz = a.dz, lx = tz, lz = -tx;               // travel + left kerb
      const s = kerbSpot(C, a.x, a.z, tx, tz, 1, 0.5, r.w / 2 + 5);
      const px = s ? s[0] : 0, pz = s ? s[1] : 0, c = s ? C.code(px, pz) : 0;
      if ((c === 3 || c === 4) && !C.occ.hit(px, pz, 1) && !C.excluded(px, pz)) {
        C.put('sign_speed40', px, C.gy(px, pz), pz, angOf(-tx, -tz));
        C.circ(px, pz, 0.05, 2.8); C.occ.add(px, pz, 0.5, 'sign'); speed++;
      }
    }
  }
  C.stats.noStoppingSigns = nost; C.stats.speedSigns = speed;
}

// ================================================================================================= scooters + loiter
// Lime scooters where Brisbane riders really leave them, densest where the player is: a row in King George Square
// in view of the spawn, the corners outside both ends of the Queen St Mall (never in it: it is a no-parking zone),
// Reddacliff Place, Central and Roma St stations, Post Office Square, Eagle St, the Wheel rank, Cultural Centre,
// Grey St and the Clem Jones Promenade, then bike racks and CBD street corners. The whole footprint must be on
// footpath / plaza / shared path (never road, grass, water, a building or the Mall).
// Entry: { x, z, ry, fallen } (~18% tipped over; the ones that greet you at the spawn always stand).
const SCOOTER_CAP = 70;       // each parked scooter is its own mesh group in main.js (distance-culled and LODed there)
function buildScooters(C) {
  const { W, IDX } = C;
  const out = C.spawns.scooters;
  const PAVE = new Set([3, 4, 11]);
  const paved = (x, z) => PAVE.has(C.code(x, z)) && W.groundY(x, z) > -0.5;
  const mallNear = (x, z) => W.inMall(x, z) || W.inMall(x + 3, z) || W.inMall(x - 3, z) || W.inMall(x, z + 3) || W.inMall(x, z - 3);
  // 1.2 x 0.6 m footprint at heading ry, all on paving, clear of other furniture and the Mall
  const fits = (x, z, ry, clear = 0.45) => {
    const fx = Math.sin(ry), fz = Math.cos(ry);
    if (!W.inPlay(x, z) || !paved(x, z) || !paved(x + fx * 0.7, z + fz * 0.7) || !paved(x - fx * 0.7, z - fz * 0.7)) return false;
    if (!paved(x + fz * 0.45, z - fx * 0.45) || !paved(x - fz * 0.45, z + fx * 0.45)) return false;
    return !mallNear(x, z) && !C.occ.hit(x, z, clear);
  };
  const add = (x, z, ry, up = false) => {
    if (out.length >= SCOOTER_CAP) return false;
    const fallen = !up && u01('sf' + Math.round(x * 10) + ',' + Math.round(z * 10)) < 0.18;
    out.push({ x: +x.toFixed(2), z: +z.toFixed(2), ry: +ry.toFixed(3), fallen });
    C.occ.add(x, z, 0.6, 'scooter');
    return true;
  };
  // n side by side along (ax, az) at 0.85 m, each facing across the row (a Lime parking bay); all or nothing
  const row = (x, z, ax, az, n, key, up) => {
    const face = hsh(key) & 1 ? 1 : -1, ry0 = Math.atan2(az * face, -ax * face), pos = [];
    for (let k = 0; k < n; k++) {
      const o = (k - (n - 1) / 2) * 0.85, px = x + ax * o, pz = z + az * o, ry = ry0 + (u01(key + k) - 0.5) * 0.3;
      if (!fits(px, pz, ry)) return 0;
      pos.push([px, pz, ry]);
    }
    let m = 0;
    for (const [px, pz, ry] of pos) if (add(px, pz, ry, up)) m++;
    return m;
  };
  // Search outwards from (cx, cz) for the first spot where n fit: a row along the nearest kerb / path (or opt.axis),
  // else across it. A single scooter parks parallel to the kerb. opt.zones: landmark zones it may park inside.
  const tmpRoad = {};
  const group = (cx, cz, n, rMax, key, opt = {}) => {
    if (out.length >= SCOOTER_CAP) return 0;
    const a0 = u01(key) * TAU;
    for (let r = 0; r <= rMax; r += 1.5) {
      const steps = r ? Math.max(6, Math.round(r * 1.5)) : 1;
      for (let s = 0; s < steps; s++) {
        const a = a0 + s / steps * TAU, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (!paved(x, z) || mallNear(x, z)) continue;
        const zn = C.excluded(x, z);
        if (zn && !(opt.zones || []).includes(zn)) continue;
        let ax = 1, az = 0;
        if (opt.axis) [ax, az] = opt.axis;
        else { const rd = W.nearestRoad(x, z, 30, false, tmpRoad); if (rd) { ax = rd.dirx; az = rd.dirz; } }
        for (const [bx, bz] of [[ax, az], [-az, ax]]) {
          if (n > 1) { const m = row(x, z, bx, bz, n, key, opt.up); if (m) return m; continue; }
          const ry = Math.atan2(bx, bz) + (u01(key + 'j') - 0.5) * 0.4 + (hsh(key) & 1 ? Math.PI : 0);
          if (fits(x, z, ry) && add(x, z, ry, opt.up)) return 1;
        }
      }
    }
    return 0;
  };
  const at = (name, n, rMax, key, opt) => { const p = W.place(name); return p ? group(p.x, p.z, n, rMax, key, opt) : 0; };

  // 1. King George Square, in view as the game starts. The spawn is src/osm/index.js's: 14 m out from City Hall's
  //    facade, facing it; u = out from the facade, v = along it (-v = Ann St end, +v = Adelaide St end, fountain).
  const ch = W.cityhall;
  if (ch && ch.facing) {
    const [fx, fz] = ch.facing, tx = -fz, tz = fx, sd = (ch.depth || 80) / 2 + 14;
    const P = (du, dv) => [ch.x + fx * (sd + du) + tx * dv, ch.z + fz * (sd + du) + tz * dv];
    const kgs = { zones: ['kgs'], up: true };
    group(...P(-4, -7), 3, 9, 'kgsRow', { ...kgs, axis: [fx, fz] });          // ahead-left, between you and City Hall
    group(...P(-3, 8), 1, 9, 'kgsOne', kgs);                                   // ahead-right
    group(...P(12, -6), 1, 10, 'kgsBack', { zones: ['kgs'] });                 // behind you, towards Albert St
    group(...P(15, 34), 2, 12, 'kgsAdelaide', { zones: ['kgs'] });             // Albert / Adelaide St corner
  }
  // 2. both ends of the Queen St Mall: on the cross-street footpath either side of the mouth, never inside
  for (const line of W.mallLines || []) {
    if (!line || line.length < 2) continue;
    for (const [e, f] of [[line[0], line[1]], [line[line.length - 1], line[line.length - 2]]]) {
      const L = Math.hypot(e[0] - f[0], e[1] - f[1]) || 1, dx = (e[0] - f[0]) / L, dz = (e[1] - f[1]) / L, nx = -dz, nz = dx;
      group(e[0] + nx * 17 - dx * 2, e[1] + nz * 17 - dz * 2, 3, 9, 'mallA' + e[0].toFixed(0));
      group(e[0] - nx * 17 - dx * 2, e[1] - nz * 17 - dz * 2, 2, 9, 'mallB' + e[0].toFixed(0));
    }
  }
  group(-38, 250, 2, 14, 'reddacliff');                                         // Reddacliff Place (top of the Mall)
  // 3. stations and squares
  group(250, -300, 4, 25, 'central');                                           // Central Station forecourt, Ann St
  at('Roma Street Station', 3, 40, 'romaSt');
  at('Emma Miller Place', 2, 30, 'emmaMiller');
  at('Post Office Square', 2, 30, 'postOffice');
  at('Brisbane Square', 2, 30, 'brisSquare');
  at('Riverside Centre', 2, 35, 'riverside');
  // 4. South Bank: the rank beside the Wheel (orange Neuron / green Lime rows, 14_wheel_*)
  if (C.wheelFrame) {
    const { wx, wz, ax, az } = C.wheelFrame;
    for (let d = 16; d < 40; d += 2) {
      if (row(wx + ax * d, wz + az * d, -az, ax, 5, 'wheel' + d, false) || row(wx - ax * d, wz - az * d, -az, ax, 5, 'wheelB' + d, false)) break;
    }
  }
  at('Cultural Centre Station', 3, 40, 'culturalCentre');
  // Grey St (Cultural Centre to Little Stanley St) and the Clem Jones Promenade along the river
  let grey = 0, prom = 0;
  for (const r of W.roads) {
    if (!r.play || !r.pts || r.pts.length < 2) continue;
    if (r.name === 'Grey Street' && /^tertiary/.test(r.hw)) {
      walkLine(r.pts, 90, 25, (x, z, dx, dz) => {
        if (grey >= 4 || z < 600 || z > 1130) return;
        const sg = hsh('gs' + Math.round(x)) & 1 ? 1 : -1;
        grey += group(x + dz * sg * (r.w / 2 + 2.5), z - dx * sg * (r.w / 2 + 2.5), 2, 5, 'grey' + Math.round(x)) ? 1 : 0;
      });
    } else if (r.name === 'Clem Jones Promenade') {
      walkLine(r.pts, 160, 60, (x, z, dx, dz) => {
        if (prom >= 3 || z < 480 || z > 1250) return;
        prom += group(x + dz * 4, z - dx * 4, 2, 6, 'prom' + Math.round(z)) ? 1 : 0;
      });
    }
  }
  at('Streets Beach', 2, 40, 'streetsBeach');
  // 5. beside bike racks in the CBD and South Bank
  const core = (x, z) => (x > -460 && x < 720 && z > -560 && z < 420) || (x > -700 && x < 260 && z >= 420 && z < 1200);
  let racks = 0;
  for (const rk of C.racks || []) {
    if (racks >= 7 || out.length >= SCOOTER_CAP) break;
    if (!core(rk.x, rk.z) || u01('sr' + rk.id) < 0.45) continue;
    const x = rk.x + rk.dx * 1.9 - rk.dz * 0.3, z = rk.z + rk.dz * 1.9 + rk.dx * 0.3;
    const ry = rk.ry + Math.PI / 2 + (u01('sa' + rk.id) - 0.5) * 0.5;
    if (fits(x, z, ry, 0.2) && add(x, z, ry)) racks++;
  }
  // 6. CBD street corners (every few junctions), fill up to the cap
  const js = [];
  for (const [id, u] of IDX.nodes) if (u.deg >= 3 && u.x > -260 && u.x < 560 && u.z > -440 && u.z < 330 && !(hsh('jc' + id) % 3)) js.push([id, u]);
  js.sort((a, b) => Math.hypot(a[1].x - 40, a[1].z + 30) - Math.hypot(b[1].x - 40, b[1].z + 30));   // nearest City Hall first
  for (const [id, u] of js) {
    if (out.length >= SCOOTER_CAP) break;
    const a = (hsh('ja' + id) % 4) * (TAU / 4) + TAU / 8;
    group(u.x + Math.cos(a) * 12, u.z + Math.sin(a) * 12, 1, 5, 'corner' + id);
  }
  C.stats.scooters = out.length;
  C.stats.scootersFallen = out.filter(s => s.fallen).length;
}
function buildLoiter(C) {
  const { W } = C;
  const out = C.spawns.loiter;
  const want = [
    ['Anzac Square', 'Anzac Square'], ['Roma Street', 'Roma Street Station'],
    ['Cultural Centre Station', 'Cultural Centre'],
    ['Post Office Square', 'Post Office Square'], ['Emma Miller Place', 'Emma Miller Place'], ['Brisbane Square', 'Brisbane Square Library'],
    ["Queen's Gardens", "Queen's Gardens"], ['King Edward Park', 'King Edward Park'],
    ['Riverside Centre', 'Eagle St Pier / Riverside'], ['Wintergarden', 'Wintergarden (Queen St Mall)'],
  ];
  const tmp = {};
  const near = (x, z, name) => {
    const q = W.snapWalkable(x, z, 30, tmp, false);
    if (q && !out.some(o => Math.hypot(o.x - q.x, o.z - q.z) < 20)) out.push({ x: +q.x.toFixed(1), z: +q.z.toFixed(1), name });
  };
  // Cultural Forecourt (the big plaza outside QPAC, 15_cultural_forecourt) and the Wheel plaza (land side of the wheel)
  near(-345, 618, 'Cultural Forecourt');
  if (C.wheelFrame) near(C.wheelFrame.wx - C.wheelFrame.ax * 20, C.wheelFrame.wz - C.wheelFrame.az * 20, 'Wheel of Brisbane plaza');
  for (const [q, name] of want) {
    const p = W.place(q); if (!p) continue;
    const s = W.snapWalkable(p.x, p.z, 45, tmp, false); if (!s) continue;
    if (out.some(o => Math.hypot(o.x - s.x, o.z - s.z) < 20)) continue;
    out.push({ x: +s.x.toFixed(1), z: +s.z.toFixed(1), name });
  }
  // Reddacliff Place: the plaza at the top of the Mall (George St / Queen St), in front of Brisbane Square
  near(-38, 250, 'Reddacliff Place');
  // Central Station forecourt on Ann St (Grand Central Hotel / Anzac Square side)
  near(250, -300, 'Central Station (Ann St)');
  C.stats.loiter = out.length;
}
