// Real-Brisbane world data (OpenStreetMap, CBD + South Bank) and the spatial queries every module uses.
// Owner: core. Format and coordinates: data/CONTRACT.md.
//   x = east, z = south (north is -z), y = up, metres; origin = centroid of Brisbane City Hall.
//
// Browser:  const W = await loadWorld();
// Node:     const W = buildWorld(JSON.parse(fs.readFileSync(json)), zlib.inflateSync(fs.readFileSync(bin)));
// buildWorld() is pure (no DOM, no fetch) so tools/test_data.mjs runs the exact same query layer.
//
// All per-frame queries are allocation-free: they read typed arrays and return numbers, booleans,
// cached strings or frozen shared objects. nearestRoad() allocates only when no `out` object is passed.
// Map data (c) OpenStreetMap contributors, ODbL.

import { planRiverBridges } from './riverbridges.js';
import { planBoundary } from './boundary_plan.js';
import { edgeIndex } from './surfedge.js';
// The construction fence round the edge of play (src/osm/boundary_plan.js, 2026-10-05). Load the game with ?boundary=0
// to build without it (A/B checks); buildWorld(json, bytes, { boundary: false }) or BOUNDARY=0 does the same in Node.
const BOUNDARY_ON = !(typeof location !== 'undefined' && /[?&]boundary=0(&|$)/.test(location.search || '')) &&
  !(typeof process !== 'undefined' && process.env && process.env.BOUNDARY === '0');   // (Node A/B: BOUNDARY=0 node tools/test_x.mjs)

// ------------------------------------------------------------------ constants
export const CODES = Object.freeze({ void: 0, water: 1, road: 2, foot: 3, plaza: 4, grass: 5, building: 6, bridge: 7, busway: 8, sand: 9, lagoon: 10, path: 11, mall: 12, garden: 13 });
export const CODE_NAMES = ['void', 'water', 'road', 'foot', 'plaza', 'grass', 'building', 'bridge', 'busway', 'sand', 'lagoon', 'path', 'mall', 'garden'];
export const FOOT_Y = 0.12, ROAD_Y = 0, WATER_Y = -1.8, LAGOON_FLOOR_Y = -1.2;
// River side of a point (W.side): the Brisbane River splits the play area into three banks.
export const SIDE = Object.freeze({ none: 0, north: 1, south: 2, east: 3 });   // north = CBD, south = South Brisbane/South Bank, east = Kangaroo Point
export const CAR_TYPES = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'residential', 'unclassified', 'service', 'living_street', 'busway', 'road']);
export const PED_TYPES = new Set(['pedestrian', 'footway', 'cycleway', 'path', 'steps', 'corridor', 'track']);

// e-scooter rules (shared frozen objects: compare with ===, never mutate). cap in m/s.
export const ZONES = Object.freeze({
  noride: Object.freeze({ cap: 0, name: 'NO-RIDE ZONE · Queen St Mall', cls: 'noride' }),
  slow: Object.freeze({ cap: 10 / 3.6, name: 'SLOW ZONE · South Bank 10 km/h', cls: 'slow' }),
  path: Object.freeze({ cap: 12 / 3.6, name: 'SHARED PATH · 12 km/h', cls: 'path' }),
  road: Object.freeze({ cap: 25 / 3.6, name: 'ROAD · 25 km/h max', cls: 'road' }),
  foot: Object.freeze({ cap: 12 / 3.6, name: 'FOOTPATH · 12 km/h (QLD rules)', cls: 'path' }),
});

// Default minimap colours per surface code (W.surfaceRGBA).
export const SURFACE_PALETTE = [
  [0, 0, 0, 0], [70, 110, 150, 255], [58, 60, 64, 255], [214, 208, 196, 255], [226, 214, 186, 255], [128, 170, 96, 255],
  [150, 126, 116, 255], [190, 190, 196, 255], [150, 60, 55, 255], [233, 214, 160, 255], [70, 200, 210, 255],
  [205, 196, 170, 255], [241, 207, 122, 255], [96, 140, 70, 255]];

// road flag bits
const F_CAR = 1, F_PED = 2, F_ELEV = 4, F_NAMED = 8, F_CORNER = 16, F_LABEL = 32, F_BRIDGE = 64;
const RANK = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, busway: 5, residential: 4, unclassified: 4, road: 4,
  living_street: 3, service: 2, motorway_link: 1, trunk_link: 1, primary_link: 1, secondary_link: 1, tertiary_link: 1 };
const NO_CORNER = new Set(['motorway', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'busway']);
const BAD_LABEL = /parking|layover|building|public walkway|tunnel|bus station|^south bank( \d+)?$|^stairs to|^ramp to/i;

const SEG_CELL = 20;       // road segment grid (m)
const CG = 4;              // coarse grid (m): river side + South Bank precinct
const AREA_CELL = 50;      // named-area bucket grid (m)
const CORNER_DIST = 14, ROAD_LABEL_DIST = 25, SB_MARGIN = 20;

// ------------------------------------------------------------------ small pure helpers (exported for tools/tests)
const ABBR = { Street: 'St', Road: 'Rd', Terrace: 'Tce', Parade: 'Pde', Place: 'Pl', Drive: 'Dr', Avenue: 'Ave', Crescent: 'Cres',
  Close: 'Cl', Court: 'Ct', Boulevard: 'Bvd', Highway: 'Hwy', Esplanade: 'Esp' };
/** "Adelaide Street" -> "Adelaide St", "Saint Pauls Terrace" -> "St Pauls Tce". */
export function shortRoadName(name) {
  if (!name) return '';
  let n = name.replace(/^Saint /, 'St ');
  const i = n.lastIndexOf(' ');
  if (i > 0) { const last = n.slice(i + 1); if (ABBR[last]) n = n.slice(0, i + 1) + ABBR[last]; }
  return n;
}
/** Even-odd point-in-polygon for a ring [[x,z],...] (open or closed). */
export function pointInRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    const zi = a[1], zj = b[1];
    if ((zi > z) !== (zj > z) && x < (b[0] - a[0]) * (z - zi) / (zj - zi) + a[0]) inside = !inside;
  }
  return inside;
}
/**
 * Brisbane City Hall's solid footprint (map fault f0021, 2026-10-04). Only the portico (the steps and colonnade that
 * project in front of the facade) is open; the rest of the outline is solid to its walls. It used to leave a 6 m band
 * along the WHOLE front open, which ran 0.5-2.8 m into the wings beside the portico: you walked into the wall there and
 * the camera saw the empty inside of the model (it has no interior). -> { ring, portico: { uc, hw, lim }, open(x, z) }
 * ring: the footprint with the portico's vertices pulled back to its back line (the colliders), open(x, z): in the portico.
 */
export const CH_GATES = 1.1;   // m: the portico's bronze gates behind the front of City Hall's outline (see cityHallSolid)
export const CH_DOOR_T = [-4.11, 0, 4.11], CH_DOOR_W = 2.2, CH_FOYER = { back: 17.0, half: 9.5 };   // (its three doors and the foyer behind them: tools/blocks/king_george_square/spec.py)
export function cityHallSolid(c) {
  const ring0 = c.poly && Array.isArray(c.poly[0] && c.poly[0][0]) ? c.poly[0] : c.poly;
  if (!ring0 || ring0.length < 3 || !c.facing) return null;
  const fx = c.facing[0], fz = c.facing[1], ux = -fz, uz = fx;
  const d = p => (p[0] - c.x) * fx + (p[1] - c.z) * fz, u = p => (p[0] - c.x) * ux + (p[1] - c.z) * uz;
  let dMax = -Infinity; for (const p of ring0) dMax = Math.max(dMax, d(p));
  let u0 = Infinity, u1 = -Infinity;                    // the portico: the front-most run of the outline
  for (const p of ring0) if (d(p) > dMax - 1.5) { u0 = Math.min(u0, u(p)); u1 = Math.max(u1, u(p)); }
  const uc = (u0 + u1) / 2, hw = (u1 - u0) / 2 + 0.3;
  let lim = Infinity;                                   // its back line: where its sides meet the facade
  for (const p of ring0) if (Math.abs(u(p) - uc) <= hw && d(p) < dMax - 1.5 && d(p) > dMax - 8) lim = Math.min(lim, d(p));
  if (!isFinite(lim)) lim = dMax - 6;
  // ... but the model's portico is shallow: its bronze gates close the colonnade CH_GATES m behind the outline's front
  // (assets/cityhall.glb: gates at d 42.41-42.52, front 43.58; tools/test_levels.mjs checks it against the model). The OSM
  // back line is the facade 4.4 m further in: that strip behind the gates was open, and it is the inside of the building
  // (the City Hall report, 2026-10-06: "I could go inside"). Open: only the steps and the colonnade in front of the gates.
  lim = Math.max(lim, dMax - CH_GATES);
  lim -= 0.05;
  const pulled = ring0.map(p => { const k = d(p) - lim; return Math.abs(u(p) - uc) <= hw && k > 0 ? [p[0] - fx * k, p[1] - fz * k] : [p[0], p[1]]; });
  // the foyer (tools/blocks/king_george_square, 2026-11-05: the real doors open): the outline runs round it, the door walls between its three doors are the block's own solids (data/overrides/king_george_square.json)
  const back = dMax - CH_FOYER.back, P = (dd, uu) => [c.x + fx * dd + ux * uu, c.z + fz * dd + uz * uu], inPortico = p => Math.abs(u(p) - uc) <= hw && Math.abs(d(p) - lim) < 0.01;
  const i0 = pulled.findIndex(inPortico); let i1 = i0;
  while (i1 + 1 < pulled.length && inPortico(pulled[i1 + 1])) i1++;
  const dir = i0 >= 0 && u(pulled[i1]) < u(pulled[i0]) ? -1 : 1;
  const ring = i0 < 0 ? pulled : [...pulled.slice(0, i0 + 1), P(lim, uc - dir * CH_FOYER.half), P(back, uc - dir * CH_FOYER.half), P(back, uc + dir * CH_FOYER.half), P(lim, uc + dir * CH_FOYER.half), ...pulled.slice(i1)];
  const portico = { uc, hw, lim };
  return { ring, portico,
    open: (x, z) => { const q = [x, z], dd = d(q), uu = Math.abs(u(q) - uc); return (dd > lim && uu <= hw) || (dd > back && uu <= CH_FOYER.half); },
    doorGap: (x, z) => { const q = [x, z], dd = d(q); if (dd < lim - 0.6 || dd > dMax + 0.5) return false; const uu = u(q) - uc; for (let i = 0; i < CH_DOOR_T.length; i++) if (Math.abs(uu - CH_DOOR_T[i]) < CH_DOOR_W / 2) return true; return false; } };
}
/** Polygon with holes: poly = [outer, hole, hole...]. */
export function pointInPolyHoles(poly, x, z) {
  if (!poly || !poly.length || !pointInRing(poly[0], x, z)) return false;
  for (let h = 1; h < poly.length; h++) if (pointInRing(poly[h], x, z)) return false;
  return true;
}
export function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}
export function ringBBox(ring) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of ring) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
  return [x0, z0, x1, z1];
}
/** A point guaranteed inside the ring (area centroid if inside, else the middle of the widest scanline span). */
export function interiorPoint(ring) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) > 1e-9) { cx /= 3 * a; cz /= 3 * a; if (pointInRing(ring, cx, cz)) return [cx, cz]; }
  const bb = ringBBox(ring);
  let best = null, bw = -1;
  for (let k = 1; k < 8; k++) {
    const z = bb[1] + (bb[3] - bb[1]) * k / 8, xs = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const A = ring[i], B = ring[j];
      if ((A[1] > z) !== (B[1] > z)) xs.push(A[0] + (B[0] - A[0]) * (z - A[1]) / (B[1] - A[1]));
    }
    xs.sort((p, q) => p - q);
    for (let s = 0; s + 1 < xs.length; s += 2) if (xs[s + 1] - xs[s] > bw) { bw = xs[s + 1] - xs[s]; best = [(xs[s] + xs[s + 1]) / 2, z]; }
  }
  return best || [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2];
}
function circleRing(x, z, r, n = 20) {
  const out = [];
  for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; out.push([+(x + Math.cos(a) * r).toFixed(2), +(z + Math.sin(a) * r).toFixed(2)]); }
  return out;
}
function simplifyLine(pts, tol) {          // Douglas-Peucker
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const [ax, az] = pts[i0], [bx, bz] = pts[i1];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    let md = -1, mi = -1;
    for (let i = i0 + 1; i < i1; i++) { const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; stack.push([i0, mi], [mi, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function bufferLine(pts, hw) {             // flat caps, mitred joins -> one ring
  const n = pts.length, L = [], R = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let d0x = p[0] - a[0], d0z = p[1] - a[1], d1x = b[0] - p[0], d1z = b[1] - p[1];
    const l0 = Math.hypot(d0x, d0z), l1 = Math.hypot(d1x, d1z);
    if (l0 > 1e-6) { d0x /= l0; d0z /= l0; } else { d0x = d1x / (l1 || 1); d0z = d1z / (l1 || 1); }
    if (l1 > 1e-6) { d1x /= l1; d1z /= l1; } else { d1x = d0x; d1z = d0z; }
    let nx = -(d0z + d1z), nz = d0x + d1x; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
    const cos = nx * -d1z + nz * d1x, m = hw / Math.max(0.5, cos);
    L.push([+(p[0] + nx * m).toFixed(2), +(p[1] + nz * m).toFixed(2)]);
    R.push([+(p[0] - nx * m).toFixed(2), +(p[1] - nz * m).toFixed(2)]);
  }
  return L.concat(R.reverse());
}
function lineLength(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; }
function subLine(pts, s0, s1) {            // the part of a polyline between arc lengths s0..s1
  const out = []; let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t0 = (s0 - acc) / l, t1 = (s1 - acc) / l;
    if (t1 >= 0 && t0 <= 1 && l > 0) {
      const u0 = Math.max(0, t0), u1 = Math.min(1, t1);
      if (!out.length) out.push([a[0] + (b[0] - a[0]) * u0, a[1] + (b[1] - a[1]) * u0]);
      out.push([a[0] + (b[0] - a[0]) * u1, a[1] + (b[1] - a[1]) * u1]);
    }
    acc += l;
  }
  return out;
}
function pointAtLen(pts, s) {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + l >= s && l > 0) { const t = (s - acc) / l; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
    acc += l;
  }
  return pts[pts.length - 1];
}
/** Join ways that share end nodes into chains of [[x,z]...] (used for the Queen Street Mall). */
function chainWays(ways) {
  const segs = ways.map(r => ({ nodes: r.nodes.slice(), pts: r.pts.map(p => [p[0], p[1]]) }));
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < segs.length; i++) for (let j = 0; j < segs.length; j++) {
      if (i === j) continue;
      const A = segs[i], B = segs[j];
      const aEnd = A.nodes[A.nodes.length - 1];
      let bn = null, bp = null;
      if (B.nodes[0] === aEnd) { bn = B.nodes; bp = B.pts; }
      else if (B.nodes[B.nodes.length - 1] === aEnd) { bn = B.nodes.slice().reverse(); bp = B.pts.slice().reverse(); }
      if (bn) { A.nodes.push(...bn.slice(1)); A.pts.push(...bp.slice(1)); segs.splice(j, 1); merged = true; break outer; }
    }
  }
  return segs.map(s => s.pts);
}

// ------------------------------------------------------------------ build-time kernels
// (small top-level functions so V8 optimises each hot loop on its own instead of re-compiling buildWorld)

/** CSR grid of road centreline segments for roads whose flags include `mask`. */
function makeSegIndex(roads, roadFlags, mask, GX0, GZ0, GW, GH) {
  const NR = roads.length;
  let n = 0;
  for (let i = 0; i < NR; i++) if ((roadFlags[i] & mask) && roads[i].pts.length > 1) n += roads[i].pts.length - 1;
  const ax = new Float64Array(n), az = new Float64Array(n), bx = new Float64Array(n), bz = new Float64Array(n);
  const rid = new Int32Array(n), si = new Int32Array(n);
  const c0a = new Int32Array(n), c1a = new Int32Array(n), r0a = new Int32Array(n), r1a = new Int32Array(n);
  const NC = GW * GH, start = new Int32Array(NC + 1);
  let s = 0;
  for (let i = 0; i < NR; i++) {
    if (!(roadFlags[i] & mask)) continue;
    const p = roads[i].pts;
    for (let k = 0; k + 1 < p.length; k++, s++) {
      const x0 = p[k][0], z0 = p[k][1], x1 = p[k + 1][0], z1 = p[k + 1][1];
      ax[s] = x0; az[s] = z0; bx[s] = x1; bz[s] = z1; rid[s] = i; si[s] = k;
      const c0 = Math.max(0, Math.floor(((x0 < x1 ? x0 : x1) - GX0) / SEG_CELL)), c1 = Math.min(GW - 1, Math.floor(((x0 > x1 ? x0 : x1) - GX0) / SEG_CELL));
      const r0 = Math.max(0, Math.floor(((z0 < z1 ? z0 : z1) - GZ0) / SEG_CELL)), r1 = Math.min(GH - 1, Math.floor(((z0 > z1 ? z0 : z1) - GZ0) / SEG_CELL));
      c0a[s] = c0; c1a[s] = c1; r0a[s] = r0; r1a[s] = r1;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) start[r * GW + c + 1]++;
    }
  }
  for (let c = 1; c <= NC; c++) start[c] += start[c - 1];
  const fill = start.slice(0, NC), items = new Int32Array(start[NC]);
  for (s = 0; s < n; s++) for (let r = r0a[s]; r <= r1a[s]; r++) for (let c = c0a[s]; c <= c1a[s]; c++) items[fill[r * GW + c]++] = s;
  return { n, ax, az, bx, bz, rid, si, start, items, seen: new Uint32Array(n), stamp: 0 };
}

/** Coarse land mask: 1 unless the centre pixel of the CGxCG block is void, river or a bridge deck (bridges are
 *  barriers so each river bank becomes its own component; the river is rasterised from one unioned polygon). */
function coarseLand(surf, SW, SH, CW, CH) {
  const land = new Uint8Array(CW * CH), h = CG >> 1;
  for (let j = 0; j < CH; j++) {
    const z = Math.min(SH - 1, j * CG + h), row = z * SW;
    for (let i = 0; i < CW; i++) {
      const c = surf[row + Math.min(SW - 1, i * CG + h)];
      land[j * CW + i] = c === 0 || c === 1 || c === 7 ? 0 : 1;
    }
  }
  return land;
}

/** 4-connected components of `land`. -> {comp: Int32Array (-1 = not land), sizes: number[], sumI: number[], sumJ: number[]} */
function labelComponents(land, CW, CH) {
  const CN = CW * CH, comp = new Int32Array(CN).fill(-1), queue = new Int32Array(CN);
  const sizes = [], sumI = [], sumJ = [];
  for (let s = 0; s < CN; s++) {
    if (!land[s] || comp[s] >= 0) continue;
    const id = sizes.length;
    let qh = 0, qt = 0, si = 0, sj = 0;
    comp[s] = id; queue[qt++] = s;
    while (qh < qt) {
      const c = queue[qh++], ci = c % CW;
      si += ci; sj += (c - ci) / CW;
      if (ci > 0 && land[c - 1] && comp[c - 1] < 0) { comp[c - 1] = id; queue[qt++] = c - 1; }
      if (ci < CW - 1 && land[c + 1] && comp[c + 1] < 0) { comp[c + 1] = id; queue[qt++] = c + 1; }
      if (c >= CW && land[c - CW] && comp[c - CW] < 0) { comp[c - CW] = id; queue[qt++] = c - CW; }
      if (c < CN - CW && land[c + CW] && comp[c + CW] < 0) { comp[c + CW] = id; queue[qt++] = c + CW; }
    }
    sizes.push(qt); sumI.push(si); sumJ.push(sj);
  }
  return { comp, sizes, sumI, sumJ };
}

/** Grow non-zero labels of `grid` over the zero cells (multi-source 4-connected BFS: nearest label wins),
 *  at most maxSteps cells out. */
function growLabels(grid, CW, CH, maxSteps = 1e9) {
  const CN = CW * CH, queue = new Int32Array(CN);
  let qt = 0;
  for (let s = 0; s < CN; s++) if (grid[s]) queue[qt++] = s;
  let qh = 0;
  for (let step = 0; qh < qt && step < maxSteps; step++) {
    const layerEnd = qt;
    while (qh < layerEnd) {
      const c = queue[qh++], ci = c % CW, v = grid[c];
      if (ci > 0 && !grid[c - 1]) { grid[c - 1] = v; queue[qt++] = c - 1; }
      if (ci < CW - 1 && !grid[c + 1]) { grid[c + 1] = v; queue[qt++] = c + 1; }
      if (c >= CW && !grid[c - CW]) { grid[c - CW] = v; queue[qt++] = c - CW; }
      if (c < CN - CW && !grid[c + CW]) { grid[c + CW] = v; queue[qt++] = c + CW; }
    }
  }
}

/** out[s] = table[comp[s]] for labelled cells. */
function mapLabels(comp, table, out) {
  for (let s = 0, n = comp.length; s < n; s++) { const c = comp[s]; if (c >= 0) out[s] = table[c]; }
}
/** South-bank cells east of x = mx(z) become SIDE.east. */
function splitEast(grid, CW, CH, X0, Z0, mx) {
  for (let j = 0; j < CH; j++) {
    const lim = mx(Z0 + (j + 0.5) * CG), row = j * CW;
    for (let i = 0; i < CW; i++) if (grid[row + i] === SIDE.south && X0 + (i + 0.5) * CG > lim) grid[row + i] = SIDE.east;
  }
}
/** flags[s] |= bit where mask[s] && side[s] === want. */
function maskFlag(flags, mask, side, want, bit) {
  for (let s = 0, n = flags.length; s < n; s++) if (mask[s] && side[s] === want) flags[s] |= bit;
}
/** Paint City Hall's footprint as building (6), except its portico (`open`: cityHallSolid) which stays walkable. */
function paintCityHall(surf, SW, SH, X0, Z0, ring, open) {
  const bb = ringBBox(ring);
  for (let z = Math.floor(bb[1]); z <= bb[3]; z++) for (let x = Math.floor(bb[0]); x <= bb[2]; x++) {
    const ix = x - X0, iz = z - Z0;
    if (ix < 0 || iz < 0 || ix >= SW || iz >= SH) continue;
    const px = x + 0.5, pz = z + 0.5, i = iz * SW + ix, c = surf[i];
    if ((c === 3 || c === 4 || c === 5 || c === 11 || c === 13) && !open(px, pz) && pointInRing(ring, px, pz)) surf[i] = 6;
  }
}

/** x of the Pacific Motorway centre line as a function of z (20 m bins, linear inside, linearly extrapolated), or null. */
function motorwaySplit(roads) {
  const bins = new Map();
  for (const r of roads) if (r.name === 'Pacific Motorway' && r.hw === 'motorway') for (const p of r.pts) {
    const k = Math.round(p[1] / 20); let b = bins.get(k); if (!b) bins.set(k, b = [0, 0]); b[0] += p[0]; b[1]++;
  }
  if (bins.size < 4) return null;
  const ks = [...bins.keys()].sort((a, b) => a - b), zs = ks.map(k => k * 20), xs = ks.map(k => bins.get(k)[0] / bins.get(k)[1]);
  const n = zs.length, e = Math.min(n - 1, 8);
  return (z) => {
    if (z <= zs[0]) return xs[0] + (xs[e] - xs[0]) / (zs[e] - zs[0]) * (z - zs[0]);
    if (z >= zs[n - 1]) return xs[n - 1] + (xs[n - 1] - xs[n - 1 - e]) / (zs[n - 1] - zs[n - 1 - e]) * (z - zs[n - 1]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (zs[m] <= z) lo = m; else hi = m; }
    return xs[lo] + (xs[hi] - xs[lo]) * (z - zs[lo]) / (zs[hi] - zs[lo]);
  };
}

/** Scanline-fill a ring into a grid: cell centres inside the ring get `value` (only cells whose current value v has
 *  bit (1 << v) set in allowMask, when allowMask is given). */
function fillRing(grid, CW, CH, X0, Z0, cell, ring, value, allowMask = -1) {
  const bb = ringBBox(ring), xs = [];
  const j0 = Math.max(0, Math.floor((bb[1] - Z0) / cell)), j1 = Math.min(CH - 1, Math.floor((bb[3] - Z0) / cell));
  for (let j = j0; j <= j1; j++) {
    const z = Z0 + (j + 0.5) * cell;
    xs.length = 0;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const A = ring[a], B = ring[b];
      if ((A[1] > z) !== (B[1] > z)) xs.push(A[0] + (B[0] - A[0]) * (z - A[1]) / (B[1] - A[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - X0) / cell - 0.5)), i1 = Math.min(CW - 1, Math.floor((xs[k + 1] - X0) / cell - 0.5));
      if (allowMask === -1) for (let i = i0; i <= i1; i++) grid[j * CW + i] = value;
      else for (let i = i0; i <= i1; i++) { const o = j * CW + i; if (allowMask & (1 << grid[o])) grid[o] = value; }
    }
  }
}

// ------------------------------------------------------------------ loading
async function inflateInBrowser(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/**
 * Fetch data/brisbane.json + data/surface.bin (zlib) and build the world.
 * opts.base: URL of the data folder (default: <site>/data/, resolved from this module).
 * Also fetches the optional data/brisbane_extra.json (tools/build_street_extra.py: OSM bike-lane tags) as W.extra.
 */
/** Is Fortitude Valley in this map's play area? The main site's map has the CBD and South Bank and the line's strip but not the Valley (the owner, 2026-11-05 and 2026-11-06): it is
 *  grey and "coming soon" there. Only the Valley's box reaches north of the CBD's edge (z -874.5). */
export const valleyInPlay = W => !!(W.meta.playBoxes || []).some(b => b[1] < -874.6);

export async function loadWorld(opts = {}) {
  const base = opts.base ? new URL(opts.base, typeof location !== 'undefined' ? location.href : undefined) : new URL('../../data/', import.meta.url);
  const get = async (name) => { const r = await fetch(new URL(name, base)); if (!r.ok) throw new Error(`loadWorld: ${name} HTTP ${r.status}`); return r; };
  const [json, bin, extra] = await Promise.all([get('brisbane.json').then(r => r.json()), get('surface.bin').then(r => r.arrayBuffer()),
    get('brisbane_extra.json').then(r => r.json()).catch(() => null)]);
  const bytes = await inflateInBrowser(bin);
  const W = buildWorld(json, bytes, opts);
  W.extra = extra || {};
  return W;
}
// City look pass (2026-09-29: street trees, shopfront glass, bike lanes / bike boxes / arrows). Load the game with
// ?city=0 to build the streets without it, for side-by-side look and performance checks.
export const CITY_PASS = !(typeof location !== 'undefined' && /[?&]city=0(&|$)/.test(location.search || ''));

// ------------------------------------------------------------------ the world
/**
 * Pure: builds W from the parsed json and the inflated surface raster (Uint8Array w*h).
 * W keeps every raw json field (W.meta, W.roads, W.buildings, ...) and adds the query API below.
 */
export function buildWorld(json, surfaceBytes, opts = {}) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const t0 = now(), timings = {};
  let tPrev = t0;
  const mark = (k) => { const t = now(); timings[k] = +(t - tPrev).toFixed(1); tPrev = t; };
  const W = json;
  const meta = W.meta, S = meta.surface;
  const SX0 = S.x0, SZ0 = S.z0, SW = S.w, SH = S.h;
  const surf = surfaceBytes instanceof Uint8Array ? surfaceBytes : new Uint8Array(surfaceBytes);
  if (surf.length !== SW * SH) throw new Error(`surface.bin has ${surf.length} cells, expected ${SW * SH}`);
  const [PX0, PZ0, PX1, PZ1] = meta.play;
  const [WX0, WZ0, WX1, WZ1] = meta.world;

  // ---------------------------------------------------------------- raster queries
  // The kerb line inside the raster (src/osm/surfedge.js, set at the end of the city build: setSurfEdge): a cell a drawn
  // kerb crosses answers by the side of that line, so road / footpath and the 12 cm step follow the kerb, not the 1 m
  // staircase. EB: its bit per cell (null: none, the raw raster).
  let EB = null, EDGE = null;
  /** raster cell i's code at (x, z): the cell's own, or the side of its kerb line */
  function codeAt(i, ix, iz, x, z) {
    if (EB === null || ((EB[i >>> 5] >>> (i & 31)) & 1) === 0) return surf[i];
    const e = edgeIndex(EDGE, i), N = EDGE.nrm, c = EDGE.code[e];
    const s = N[e * 2] * (x - (SX0 + ix + 0.5)) + N[e * 2 + 1] * (z - (SZ0 + iz + 0.5)) - EDGE.d[e] * 0.127;   // (x 127: n is stored x 127, d in mm)
    return s >= 0 ? c & 15 : c >> 4;
  }
  function surfaceAt(x, z) {
    const ix = Math.floor(x) - SX0, iz = Math.floor(z) - SZ0;
    if (!(ix >= 0 && ix < SW && iz >= 0 && iz < SH)) return 0;
    const i = iz * SW + ix;
    return EB === null ? surf[i] : codeAt(i, ix, iz, x, z);
  }
  /** the kerb lines (src/osm/surfedge.js buildSurfEdge, or the baked gameplay data's copy); null: the raw raster */
  function setSurfEdge(E) { EDGE = E && E.n ? E : null; EB = EDGE ? EDGE.bits : null; W.surfEdge = EDGE; }
  /** the kerb line of the raster cell under (x, z) -> out { nx, nz, d (s = n.(p - centre) - d >= 0: pos), cx, cz, pos, neg }
   *  | null (dev views and tests draw it) */
  function surfEdgeAt(x, z, out = {}) {
    const ix = Math.floor(x) - SX0, iz = Math.floor(z) - SZ0;
    if (EB === null || !(ix >= 0 && ix < SW && iz >= 0 && iz < SH)) return null;
    const i = iz * SW + ix;
    if (((EB[i >>> 5] >>> (i & 31)) & 1) === 0) return null;
    const e = edgeIndex(EDGE, i), N = EDGE.nrm, c = EDGE.code[e];
    out.nx = N[e * 2] / 127; out.nz = N[e * 2 + 1] / 127; out.d = EDGE.d[e] / 1000;
    out.cx = SX0 + ix + 0.5; out.cz = SZ0 + iz + 0.5; out.pos = c & 15; out.neg = c >> 4;
    return out;
  }
  /** Steps (1..4) from lagoon cell (ix,iz) to the nearest non-lagoon cell (Chebyshev rings; <= 80 reads). */
  function lagoonSteps(ix, iz) {
    for (let r = 1; r <= 4; r++) {
      for (let d = -r; d <= r; d++) {
        if (codeAtCell(ix + d, iz - r) !== 10 || codeAtCell(ix + d, iz + r) !== 10 || codeAtCell(ix - r, iz + d) !== 10 || codeAtCell(ix + r, iz + d) !== 10) return r;
      }
    }
    return 5;
  }
  function codeAtCell(ix, iz) { return ix >= 0 && ix < SW && iz >= 0 && iz < SH ? surf[iz * SW + ix] : 0; }
  // the river bridges' raised spans (src/osm/riverbridges.js, planned at the end of buildWorld): on their decks the ground
  // is the deck, walkway or roadway, at its height over the river (the raster still says deck / road there)
  let RB = null;
  const _rbo = {};
  // the deck cells (7) of the raster that are a flat road bridge's carriageway (planned after the roads, planDeckRoad):
  // src/osm/ground.js draws them at road level (C_ROAD / C_ROADW, LEVEL 0), so a walker there stands at ROAD_Y, not
  // on a footpath 12 cm over the asphalt (the whole-map F6 sweep, 2026-10-24: William Jolly, Victoria, Grey St...)
  let deckRoad = null;
  // Floating floors over the water that are not in the raster (the ferry terminals' piers, gangways and pontoons:
  // src/ferry/model.js terminalFloors, set by src/ferry/index.js with W.setFloors): oriented rectangles, the height
  // linear along their length. On one the ground is its top and you may walk; off its edge the raster rules as ever.
  const floors = [];
  function floorY(x, z) {
    for (let i = 0; i < floors.length; i++) {
      const f = floors[i];
      if (x < f.x0 || x > f.x1 || z < f.z0 || z > f.z1) continue;
      const dx = x - f.cx, dz = z - f.cz, u = dx * f.ux + dz * f.uz, v = dz * f.ux - dx * f.uz;
      if (u < -f.hu || u > f.hu || v < -f.hv || v > f.hv) continue;
      const s = (u + f.hu) / (2 * f.hu);
      if (f.q) { const q = f.q, w = (v + f.hv) / (2 * f.hv); return (q[0] + (q[1] - q[0]) * s) * (1 - w) + (q[2] + (q[3] - q[2]) * s) * w; }
      return f.y0 + (f.y1 - f.y0) * s;
    }
    return NaN;
  }
  /** set an owner's floors (replacing what it set before; [] removes them): [{ cx, cz, ux, uz (unit, along), hu, hv
   *  (half length / width), y0, y1 (height at -hu / +hu) }], or q: [the heights at (-hu,-hv), (+hu,-hv), (-hu,+hv), (+hu,+hv)]
   *  in place of y0 / y1 (bilinear: a ramp with a cross-fall that fades out, src/osm/veloramp.js). Earlier floors win
   *  where they overlap. */
  function setFloors(key, list) {
    for (let i = floors.length - 1; i >= 0; i--) if (floors[i].key === key) floors.splice(i, 1);
    for (const f of list || []) {
      const r = Math.hypot(f.hu, f.hv);
      floors.push({ ...f, key, x0: f.cx - r, x1: f.cx + r, z0: f.cz - r, z1: f.cz + r });
    }
  }
  function groundY(x, z) {
    if (floors.length !== 0) { const y = floorY(x, z); if (y === y) return y; }
    const ix = Math.floor(x) - SX0, iz = Math.floor(z) - SZ0;
    if (!(ix >= 0 && ix < SW && iz >= 0 && iz < SH)) return FOOT_Y;
    const i = iz * SW + ix, c = EB === null ? surf[i] : codeAt(i, ix, iz, x, z);
    if (RB !== null && c !== 0 && c !== 10 && RB.maskAt(x, z)) {
      // (a river cell of the raster under the drawn deck - a sliver where the deck outline and the raster disagree - only
      //  inside the deck itself)
      if (c !== 1) { const y = RB.deckY(x, z); if (y === y) return y; }
      else { const o = RB.locate(x, z, _rbo, true); if (o) return o.top; }
    }
    if (c === 2 || c === 8 || (c === 7 && deckRoad !== null && deckRoad.has(i))) return ROAD_Y;
    if (c === 10) {                // wading: a beach slope from the edge down to -1.2 m about 3.5 m in
      // (the cells' ring distances blended between the cell centres - a smooth slope, not a 45 cm stair a metre: the
      //  whole-map F6 sweep 2026-10-24; a cell that isn't water counts as the edge)
      const fx = x - SX0 - 0.5, fz = z - SZ0 - 0.5, jx = Math.floor(fx), jz = Math.floor(fz), tx = fx - jx, tz = fz - jz;
      const st = (a, b) => (codeAtCell(a, b) === 10 ? lagoonSteps(a, b) : 0.5);
      const r = (st(jx, jz) * (1 - tx) + st(jx + 1, jz) * tx) * (1 - tz) + (st(jx, jz + 1) * (1 - tx) + st(jx + 1, jz + 1) * tx) * tz;
      const y = FOOT_Y - (r - 0.5) * 0.45;
      return y < LAGOON_FLOOR_Y ? LAGOON_FLOOR_Y : y;
    }
    return FOOT_Y;
  }
  // Kangaroo Point is scenery, not play (the user's call, 2026-10-02): still drawn in full, but its land (the east bank,
  // off the bridge decks) is not walkable or drivable and nothing is spawned or placed there. The bridges over the river
  // stay open to their landings. Set once the river sides are known (cutEast below).
  let cutEast = false;
  // ... and the land under a motorway's landing on Kangaroo Point's side goes with it (map faults f0026 / f0027,
  // 2026-10-06). OSM brings the Pacific Motorway's two carriageways down to the street ~13 m past Lower River Tce, so for
  // their last LANDING.len m they are lower than a car or a person needs (ground.js deckHeights: the motorway grade from
  // that landing): Lower River Tce's traffic and the crowd went in under them, half sunk into the deck, and only the
  // carriageway east of the split line was closed. The land under a motorway landing within LANDING.near m of Kangaroo
  // Point is cut too: the fence (src/osm/boundary_plan.js) closes the street in front of it, and both carriageways on the
  // deck where they come down over it (deckClosuresOf).
  const LANDING = { len: 85, pad: 3, near: 30 };
  let landing = null;                    // { cells: Set of 1 m cell keys, x0, z0, x1, z1 } | null
  const landingAt = (x, z) => {
    const L = landing;
    if (L === null || x < L.x0 || x > L.x1 || z < L.z0 || z > L.z1) return false;
    return L.cells.has((Math.floor(z) - SZ0) * SW + (Math.floor(x) - SX0));
  };
  const cut = (x, z, c) => cutEast && c !== 1 && ((c !== 7 && side(x, z) === SIDE.east) || landingAt(x, z));
  function planLandings() {
    const ground = new Set();
    for (const r of roads) if (CAR_TYPES.has(r.hw) && !r.area && !(r.bridge && (r.layer || 0) >= 1) && r.nodes) for (const id of r.nodes) ground.add(id);
    const nearEast = (x, z) => {
      for (let rr = 0; rr <= LANDING.near; rr += 5) for (let a = 0; a < 16; a++) {
        const px = x + Math.sin(a / 16 * 6.283) * rr, pz = z + Math.cos(a / 16 * 6.283) * rr;
        if (side(px, pz) === SIDE.east && surfaceAt(px, pz) !== 1) return true;
      }
      return false;
    };
    const cells = new Set();
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const r of roads) {
      if (!(r.bridge && (r.layer || 0) >= 1) || !(r.hw === 'motorway' || r.hw === 'trunk') || !r.nodes || !r.pts || r.pts.length < 2) continue;
      for (const end of [0, r.pts.length - 1]) {
        if (!ground.has(r.nodes[end]) || !nearEast(r.pts[end][0], r.pts[end][1])) continue;
        // its last LANDING.len m from that end, as wide as the deck + pad
        const pts = end === 0 ? r.pts : r.pts.slice().reverse(), half = (r.w || 7) / 2 + LANDING.pad;
        let left = LANDING.len;
        for (let k = 1; k < pts.length && left > 0; k++) {
          const ax = pts[k - 1][0], az = pts[k - 1][1], l = Math.hypot(pts[k][0] - ax, pts[k][1] - az) || 1e-6, t1 = Math.min(1, left / l);
          const bx = ax + (pts[k][0] - ax) * t1, bz = az + (pts[k][1] - az) * t1, dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
          left -= l;
          for (let z = Math.floor(Math.min(az, bz) - half); z <= Math.ceil(Math.max(az, bz) + half); z++) {
            for (let x = Math.floor(Math.min(ax, bx) - half); x <= Math.ceil(Math.max(ax, bx) + half); x++) {
              const px = x + 0.5, pz = z + 0.5;
              let t = ((px - ax) * dx + (pz - az) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
              if (Math.hypot(ax + dx * t - px, az + dz * t - pz) > half) continue;
              const ix = x - SX0, iz = z - SZ0;
              if (ix < 0 || iz < 0 || ix >= SW || iz >= SH) continue;
              cells.add(iz * SW + ix);
              if (px < x0) x0 = px; if (px > x1) x1 = px; if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
            }
          }
        }
      }
    }
    return cells.size ? { cells, x0: x0 - 1, z0: z0 - 1, x1: x1 + 1, z1: z1 + 1 } : null;
  }
  // the edge of play (src/osm/boundary_plan.js, set last): behind the fence is not play, its back strip not walkable
  let BND = null;
  function walkable(x, z) {
    if (floors.length !== 0 && floorY(x, z) === floorY(x, z)) return true;   // (a floor through the fence line: the Veloway ramp)
    return walkRaw(x, z) && (BND === null || !BND.shut(x, z));
  }
  /** walkable() before the fence at the edge of play: the ground itself (src/osm/boundary_plan.js plans on it) */
  function walkRaw(x, z) {
    if (floors.length !== 0 && floorY(x, z) === floorY(x, z)) return true;
    const c = surfaceAt(x, z);
    if (c === 1 && RB !== null && RB.maskAt(x, z) && RB.locate(x, z, _rbo, true)) return true;   // (a river cell under a raised deck: its deck)
    if (c === 0 || c === 1 || c === 6 || cut(x, z, c)) return false;
    // a deck cell of the raster beside a river bridge's raised span, off its deck: thin air over the river now
    if (RB !== null && c === 7 && RB.maskAt(x, z) && RB.inBand(x, z, 6) && RB.deckY(x, z) !== RB.deckY(x, z) && RB.liftAt(x, z) > 0.3) return false;
    // a deck cell of the raster out over the river with no deck drawn there (src/osm/ground.js openWater: beside / under
    // the Kurilpa and other raised footbridges): the river, not a floor at footpath height (map faults f0067, f0071, f0072)
    if (c === 7 && W.openWater && W.openWater(x, z) && !(RB !== null && RB.maskAt(x, z) && RB.locate(x, z, _rbo, true))) return false;
    // ... and beside a river bridge's raised span, past its railing (no deck there: map faults f0061 Neville Bonner, f0066)
    if (RB !== null && c === 7 && RB.maskAt(x, z) && RB.inBand(x, z, 6) && RB.liftAt(x, z) > 0.3 && !RB.locate(x, z, _rbo, true)) return false;
    return true;
  }
  // Water, for people: the river (1) and the ponds / pools (10) are in the raster; water drawn over other ground (the
  // Streets Beach lagoon and the King George Square fountain, which decor builds) is added with addWater once it is
  // known (W.waterVersion counts the additions). walkable() still allows the shallow water - the player wades into
  // the ponds and the lagoon - but the crowd never walks, waits, spawns or is sent anywhere isWater is true.
  const extraWater = [];
  function isWater(x, z) {
    const c = surfaceAt(x, z);
    if (c === 1 || c === 10) return true;
    for (let i = 0; i < extraWater.length; i++) {
      const w = extraWater[i], b = w.bb;
      if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && w.test(x, z)) return true;
    }
    return false;
  }
  /** the river itself (too deep to wade: someone in it swims) */
  function deepWater(x, z) { return surfaceAt(x, z) === 1; }
  /** more water people stay out of: test(x, z) -> bool inside bb [x0, z0, x1, z1] */
  function addWater(name, test, bb) {
    if (typeof test !== 'function' || !bb) return;
    extraWater.push({ name, test, bb });
    W.waterVersion = (W.waterVersion || 0) + 1;
  }
  function isRoad(x, z) { const c = surfaceAt(x, z); return c === 2 || c === 8; }
  function inMall(x, z) { return surfaceAt(x, z) === 12; }
  function onBridge(x, z) { return surfaceAt(x, z) === 7; }
  function inLagoon(x, z) { return surfaceAt(x, z) === 10; }
  const PLAY_BOXES = meta.playBoxes || [meta.play];     // (the CBD and South Bank, and the Valley: not the whole box round them, which would take in Kangaroo Point)
  function inPlay(x, z) { for (const b of PLAY_BOXES) if (x >= b[0] && x < b[2] && z >= b[1] && z < b[3]) return true; return false; }
  /** inPlay and not on Kangaroo Point's land: where people, traffic, spawns and map labels may go (inPlay alone also
   *  covers the scenery that is still drawn there). */
  function playable(x, z) { return inPlay(x, z) && !cut(x, z, surfaceAt(x, z)) && (BND === null || !BND.closed(x, z)); }

  // ---------------------------------------------------------------- roads: flags, names, segment grid
  const roads = W.roads;
  const NR = roads.length;
  const roadById = new Map();
  const roadFlags = new Uint8Array(NR), roadNameId = new Int32Array(NR).fill(-1), roadRank = new Uint8Array(NR);
  const names = [], nameIndex = new Map();          // interned short names
  const nameInfo = [];                              // {short, base, sfx}
  for (let i = 0; i < NR; i++) {
    const r = roads[i];
    roadById.set(r.id, r);
    let f = 0;
    if (CAR_TYPES.has(r.hw)) f |= F_CAR; else if (PED_TYPES.has(r.hw)) f |= F_PED;
    if (r.bridge) f |= F_BRIDGE;
    if (r.bridge && r.layer >= 1) f |= F_ELEV;
    if (r.name) {
      f |= F_NAMED;
      const sn = shortRoadName(r.name);
      let id = nameIndex.get(sn);
      if (id === undefined) {
        id = names.length; names.push(sn); nameIndex.set(sn, id);
        const k = sn.lastIndexOf(' '), sfx = k > 0 ? sn.slice(k + 1) : '';
        const isSfx = ['St', 'Rd', 'Tce', 'Pde', 'Pl', 'Dr', 'Ave', 'Cres', 'Cl', 'Ct', 'Bvd', 'Hwy', 'Esp', 'Lane', 'Quay', 'Way'].includes(sfx);
        nameInfo.push({ short: sn, base: isSfx ? sn.slice(0, k) : sn, sfx: isSfx ? sfx : '' });
      }
      roadNameId[i] = id;
      const okName = !BAD_LABEL.test(r.name);
      if (okName && !(f & F_ELEV) && r.foot !== 'crossing' && r.hw !== 'steps' && r.hw !== 'corridor' && !r.area) f |= F_LABEL;
      if ((f & F_CAR) && (f & F_LABEL) && !NO_CORNER.has(r.hw) && r.svc !== 'parking_aisle' && r.svc !== 'driveway') f |= F_CORNER;
    }
    roadFlags[i] = f;
    roadRank[i] = RANK[r.hw] || 0;
  }

  const GX0 = Math.floor(Math.min(WX0, PX0)) - SEG_CELL, GZ0 = Math.floor(Math.min(WZ0, PZ0)) - SEG_CELL;
  const GW = Math.ceil((Math.max(WX1, PX1) - GX0) / SEG_CELL) + 2, GH = Math.ceil((Math.max(WZ1, PZ1) - GZ0) / SEG_CELL) + 2;
  const carIdx = makeSegIndex(roads, roadFlags, F_CAR, GX0, GZ0, GW, GH);
  const pedIdx = makeSegIndex(roads, roadFlags, F_PED, GX0, GZ0, GW, GH);
  mark('roadIndex');

  // Result of the last successful segment search. Doubles live in a Float64Array so storing them never boxes
  // (closure `let` doubles would allocate a HeapNumber per write). A failed search leaves H/hS untouched.
  const H = new Float64Array(4);          // [d2, px, pz, t]
  const Q = new Float64Array(2);          // query point: doubles cross call boundaries through Q, not as boxed args
  let hS = -1;                            // segment index (small int, no boxing)
  const LIM_MAX = 0, LIM_PREV = 1, LIM_PREV_CLOSE = 2;
  /**
   * Nearest segment of index ix within maxDist whose road flags contain `need` and none of `reject`
   * (nameId >= 0: only that road name). limMode: LIM_MAX = within maxDist; LIM_PREV = must beat the previous hit;
   * LIM_PREV_CLOSE = must be within min(prev/2, 8 m) (a named path beating a street).
   */
  function searchNearest(ix, maxDist, need, reject, nameId, limMode) {
    const x = Q[0], z = Q[1];
    let bestD2 = maxDist * maxDist;
    if (limMode === LIM_PREV) bestD2 = H[0];
    else if (limMode === LIM_PREV_CLOSE) bestD2 = Math.min(H[0] * 0.25, 64);
    if (++ix.stamp === 0xffffffff) { ix.seen.fill(0); ix.stamp = 1; }
    const st = ix.stamp, seen = ix.seen, items = ix.items, start = ix.start, rid = ix.rid;
    const AX = ix.ax, AZ = ix.az, BX = ix.bx, BZ = ix.bz;
    const c0 = Math.max(0, Math.floor((x - maxDist - GX0) / SEG_CELL)), c1 = Math.min(GW - 1, Math.floor((x + maxDist - GX0) / SEG_CELL));
    const r0 = Math.max(0, Math.floor((z - maxDist - GZ0) / SEG_CELL)), r1 = Math.min(GH - 1, Math.floor((z + maxDist - GZ0) / SEG_CELL));
    let bs = -1, bx = 0, bz = 0, bt = 0;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const cell = r * GW + c;
      for (let k = start[cell], e = start[cell + 1]; k < e; k++) {
        const s = items[k];
        if (seen[s] === st) continue;
        seen[s] = st;
        const ri = rid[s], f = roadFlags[ri];
        if ((f & need) !== need || (f & reject) !== 0) continue;
        if (nameId >= 0 && roadNameId[ri] !== nameId) continue;
        const ax = AX[s], az = AZ[s], dx = BX[s] - ax, dz = BZ[s] - az;
        const L2 = dx * dx + dz * dz;
        let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax + dx * t, pz = az + dz * t, d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (d2 < bestD2) { bestD2 = d2; bs = s; bx = px; bz = pz; bt = t; }
      }
    }
    if (bs < 0) return false;
    hS = bs; H[0] = bestD2; H[1] = bx; H[2] = bz; H[3] = bt;
    return true;
  }
  function fillHit(ix, out) {
    const x = Q[0], z = Q[1], s = hS, ri = ix.rid[s];
    const dx = ix.bx[s] - ix.ax[s], dz = ix.bz[s] - ix.az[s], L = Math.sqrt(dx * dx + dz * dz) || 1;   // (Math.hypot boxes)
    const dist = Math.sqrt(H[0]), hx = H[1], hz = H[2];
    let nx = x - hx, nz = z - hz;
    if (dist > 1e-6) { nx /= dist; nz /= dist; } else { nx = -dz / L; nz = dx / L; }
    const r = roads[ri];
    out.road = r; out.dist = dist; out.x = hx; out.z = hz; out.dirx = dx / L; out.dirz = dz / L;
    out.seg = ix.si[s]; out.t = H[3]; out.nx = nx; out.nz = nz; out.half = r.w / 2;
    out.side = (dx * (z - hz) - dz * (x - hx)) >= 0 ? 1 : -1;
    return out;
  }
  /**
   * Nearest road centreline point. -> {road, dist, x, z, dirx, dirz, seg, t, nx, nz, half, side} | null
   *   dirx/dirz: unit direction of the segment in pts order; nx/nz: unit vector from the centreline towards (x,z);
   *   half = road.w/2 (kerb = x + nx*half); side = sign of cross(dir, point - centre).
   * carOnly=false searches footways/paths too. Elevated decks (bridge && layer>=1) are skipped unless includeElevated.
   * Pass `out` (any object) in hot loops to avoid allocation; without it a new object is returned.
   */
  function nearestRoad(x, z, maxDist = 40, carOnly = true, out = null, includeElevated = false) {
    const rej = includeElevated ? 0 : F_ELEV;
    let ix = null;
    Q[0] = x; Q[1] = z;
    if (searchNearest(carIdx, maxDist, 0, rej, -1, LIM_MAX)) ix = carIdx;
    if (!carOnly && searchNearest(pedIdx, maxDist, 0, rej, -1, ix ? LIM_PREV : LIM_MAX)) ix = pedIdx;
    return ix ? fillHit(ix, out || {}) : null;
  }
  /** Nearest point on any road with this (full or short) name, e.g. 'Ann Street'. Same result shape as nearestRoad. */
  const nameIdOf = new Map();             // full or short name -> interned id (no string work per query)
  function nearestNamedRoad(x, z, name, maxDist = 100, out = null) {
    let id = nameIdOf.get(name);
    if (id === undefined) { id = nameIndex.get(shortRoadName(name)); nameIdOf.set(name, id === undefined ? -1 : id); }
    if (id === undefined || id < 0) return null;
    let ix = null;
    Q[0] = x; Q[1] = z;
    if (searchNearest(carIdx, maxDist, 0, 0, id, LIM_MAX)) ix = carIdx;
    if (searchNearest(pedIdx, maxDist, 0, 0, id, ix ? LIM_PREV : LIM_MAX)) ix = pedIdx;
    return ix ? fillHit(ix, out || {}) : null;
  }
  const _roadAt = {};
  /** The car road whose carriageway contains (x,z) (surface code 2/8), else null. Replaces layout.js roadAt. */
  function roadAt(x, z) {
    if (!isRoad(x, z)) return null;
    const h = nearestRoad(x, z, 25, true, _roadAt);
    return h ? h.road : null;
  }

  // ---------------------------------------------------------------- City Hall footprint is solid
  // The OSM outline was dropped from buildings[] (the Blender model replaces it), which left footpath (3) in the
  // raster. Mark it building (6) so walkable() is false inside, except the portico (steps and colonnade: cityHallSolid).
  const CH_STEPS = 6;
  if (W.cityhall && W.cityhall.poly && W.cityhall.facing) {
    const c = W.cityhall, CS = cityHallSolid(c);
    if (CS) { paintCityHall(surf, SW, SH, SX0, SZ0, c.poly, CS.open); c.portico = CS.portico; }
    c.stepsDepth = CH_STEPS;
  }

  // ---------------------------------------------------------------- Queen Street Mall fix-up
  // OSM names the main mall way "Queen Street" (highway=pedestrian); only a 30 m stub is "Queen Street Mall",
  // so the builder's mall[] polygon and raster code 12 cover almost nothing. Rebuild the corridor from the ways:
  // chain -> trim the ends off the George/Edward St carriageways -> simplify -> 25 m wide polygon.
  W.mallRaw = W.mall;
  const MALL_HALF = 12.5;
  const mallWays = roads.filter(r => r.hw === 'pedestrian' && r.play && !r.area && (r.name === 'Queen Street Mall' || r.name === 'Queen Street'));
  const mallPolys = [], mallLines = [];
  for (const chain of chainWays(mallWays)) {
    const len = lineLength(chain);
    if (len < 40) continue;
    // cut each end just past the last carriageway cell within 25 m of it (the ways run across George St / end
    // on the Edward St centreline), so the paving stops at the kerb
    const onRoadAt = (s) => { const p = pointAtLen(chain, s); const c = surfaceAt(p[0], p[1]); return c === 2 || c === 8; };
    let s0 = 0, s1 = len;
    for (let s = 0; s <= Math.min(25, len / 3); s += 0.5) if (onRoadAt(s)) s0 = s + 1;
    for (let s = 0; s <= Math.min(25, len / 3); s += 0.5) if (onRoadAt(len - s)) s1 = len - s - 1;
    if (s1 - s0 < 30) continue;
    const line = simplifyLine(subLine(chain, s0, s1), 2.5);
    mallLines.push(line);
    mallPolys.push([bufferLine(line, MALL_HALF)]);
  }
  if (mallPolys.length) {
    const rawArea = (W.mallRaw || []).reduce((a, p) => a + ringArea(p[0]), 0);
    const newArea = mallPolys.reduce((a, p) => a + ringArea(p[0]), 0);
    if (newArea > rawArea * 1.2) W.mall = mallPolys;
    // repaint the raster: footpath / plaza / path cells inside the corridor become code 12
    for (const poly of mallPolys) fillRing(surf, SW, SH, SX0, SZ0, 1, poly[0], 12, (1 << 3) | (1 << 4) | (1 << 11));
  }
  W.mallLines = mallLines;
  mark('mall');

  // ---------------------------------------------------------------- coarse grid: river side + South Bank precinct
  const CW = Math.ceil(SW / CG), CH = Math.ceil(SH / CG), CN = CW * CH;
  const sideGrid = new Uint8Array(CN), flagGrid = new Uint8Array(CN);
  const components = [];
  {
    const land = coarseLand(surf, SW, SH, CW, CH);
    const { comp, sizes, sumI, sumJ } = labelComponents(land, CW, CH);
    for (let id = 0; id < sizes.length; id++) {
      components.push({ id, cells: sizes[id], cx: SX0 + (sumI[id] / sizes[id] + 0.5) * CG, cz: SZ0 + (sumJ[id] / sizes[id] + 0.5) * CG, side: 0 });
    }
    const compAt = (x, z) => {             // component of the nearest land coarse cell within ~60 m
      const ci = Math.floor((x - SX0) / CG), cj = Math.floor((z - SZ0) / CG);
      for (let r = 0; r < 16; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const i = ci + di, j = cj + dj;
        if (i >= 0 && j >= 0 && i < CW && j < CH && comp[j * CW + i] >= 0) return comp[j * CW + i];
      }
      return -1;
    };
    const chall = W.cityhall || { x: 0, z: 0 };
    const north = compAt(chall.x, chall.z);
    const sbSeed = (W.places || []).find(p => p.name === 'South Bank Parklands') || (W.places || []).find(p => /Queensland Performing Arts Centre|Cultural Centre/.test(p.name));
    const south = sbSeed ? compAt(sbSeed.x, sbSeed.z) : -1;
    if (north >= 0) components[north].side = SIDE.north;
    if (south >= 0 && south !== north) components[south].side = SIDE.south;
    let east = -1;
    for (const c of components) if (!c.side && c.cells > 1000 && (east < 0 || c.cells > components[east].cells)) east = c.id;
    if (east >= 0) components[east].side = SIDE.east;
    // label the big banks, then grow them over everything else (water, bridges, slivers): nearest bank wins
    const compSide = new Uint8Array(components.length);
    for (const c of components) compSide[c.id] = c.side;
    mapLabels(comp, compSide, sideGrid);
    // South Brisbane and Kangaroo Point share the south bank (joined by land at the bottom of the play box):
    // split it along the Pacific Motorway / Captain Cook Bridge line, Kangaroo Point being east of it.
    const mx = motorwaySplit(roads);
    if (mx) splitEast(sideGrid, CW, CH, SX0, SZ0, mx);
    growLabels(sideGrid, CW, CH);
  }
  cutEast = true;
  landing = globalThis.__noLanding ? null : planLandings();                // (the motorway landings next to Kangaroo Point: cut too, see `cut`)
  W._landing = landing;
  mark('sides');
  function side(x, z) {
    const i = Math.floor((x - SX0) / CG), j = Math.floor((z - SZ0) / CG);
    if (!(i >= 0 && i < CW && j >= 0 && j < CH)) return 0;
    return sideGrid[j * CW + i];
  }
  // South Bank precinct: South Bank Parklands + the Cultural Centre buildings (QPAC, Museum, Art Gallery, GOMA, SLQ,
  // Cultural Centre station), grown by 20 m, restricted to the south bank of the river.
  const sbParkCover = (W.cover || []).find(c => c.name === 'South Bank Parklands');
  const sbPlace = (W.places || []).find(p => p.name === 'South Bank Parklands' && p.poly);
  W.southBankPoly = sbParkCover ? sbParkCover.polys[0][0] : sbPlace ? sbPlace.poly : null;
  const precinctRings = [];
  if (W.southBankPoly) precinctRings.push(W.southBankPoly);
  const CULTURAL = /^(Queensland Performing Arts Centre|Queensland Museum|Queensland Art Gallery|Gallery of Modern Art|State Library of Queensland|Cultural Centre)$/;
  for (const p of W.places || []) if (p.poly && CULTURAL.test(p.name)) precinctRings.push(p.poly);
  for (const b of W.buildings || []) if (b.name && b.play && CULTURAL.test(b.name)) precinctRings.push(b.poly[0]);
  W.southBank = { rings: precinctRings, margin: SB_MARGIN };
  {
    const pre = new Uint8Array(CN);
    for (const ring of precinctRings) fillRing(pre, CW, CH, SX0, SZ0, CG, ring, 1);
    growLabels(pre, CW, CH, Math.round(SB_MARGIN / CG));
    maskFlag(flagGrid, pre, sideGrid, SIDE.south, 2);
  }
  mark('southBank');
  function inSouthBank(x, z) {
    const i = Math.floor((x - SX0) / CG), j = Math.floor((z - SZ0) / CG);
    if (!(i >= 0 && i < CW && j >= 0 && j < CH) || !(flagGrid[j * CW + i] & 2)) return false;
    const c = surfaceAt(x, z);
    return c !== 1 && c !== 0;
  }

  // ---------------------------------------------------------------- e-scooter zones
  function zoneAt(x, z) {
    const c = surfaceAt(x, z);
    if (c === 12) return ZONES.noride;
    if (inSouthBank(x, z)) return ZONES.slow;
    if (c === 7 || c === 11) return ZONES.path;
    if (c === 2 || c === 8) return ZONES.road;
    return ZONES.foot;
  }

  // ---------------------------------------------------------------- named areas (for placeName / place)
  const RENAME = {
    'Brisbane City Botanic Gardens': 'City Botanic Gardens', 'Roma Street Parklands': 'Roma Street Parkland',
    'Nepalese Pagoda': 'Nepal Peace Pagoda', 'Cathedral of Saint Stephen': "St Stephen's Cathedral",
    'Saint Stephens Cathedral Grounds': "St Stephen's Cathedral", 'Saint Johns Cathedral': "St John's Cathedral",
    'Brisbane City Hall Clock Tower': 'Brisbane City Hall', 'Victoria Bridge Abutment': 'Victoria Bridge',
    'The Wheel of Brisbane Ticket Office': 'The Wheel of Brisbane', 'Roma Street busway station': 'Roma Street Station',
  };
  function displayName(name, kind) {
    if (RENAME[name]) return RENAME[name];
    if (/^Central(,| station,) platform/i.test(name)) return 'Central Station';
    if (/^Roma Street (station|busway)[, ]/i.test(name)) return 'Roma Street Station';
    if (/^South Brisbane station/i.test(name)) return 'South Brisbane Station';
    if (/^Cultural Centre Platform/i.test(name) || (name === 'Cultural Centre' && /bus_station/.test(kind || ''))) return 'Cultural Centre Station';
    return name;
  }
  const areas = [];
  const areaKeys = new Set();
  function addArea(name, kind, poly, src, x, z) {
    if (!poly || !poly[0] || poly[0].length < 3) return null;
    const disp = displayName(name, kind);
    const area = ringArea(poly[0]) - poly.slice(1).reduce((a, h) => a + ringArea(h), 0);
    if (area < 20) return null;
    const key = disp + '|' + Math.round(area / 50);
    if (areaKeys.has(key)) return null;
    areaKeys.add(key);
    let px = x, pz = z;
    if (px === undefined || !pointInPolyHoles(poly, px, pz)) [px, pz] = interiorPoint(poly[0]);
    const park = src === 'cover' || /leisure=park|leisure=garden/.test(kind || '');
    const a = { name: disp, raw: name, kind, src, area, poly, bbox: ringBBox(poly[0]), x: px, z: pz, label: disp, parent: null, park };
    areas.push(a);
    return a;
  }
  // derived: Queen Street Mall corridor
  for (let k = 0; k < mallPolys.length; k++) {
    const mid = pointAtLen(mallLines[k], lineLength(mallLines[k]) / 2);
    addArea('Queen Street Mall', 'pedestrian=mall', mallPolys[k], 'derived', mid[0], mid[1]);
  }
  // derived: King George Square = the paved block between City Hall's facade, Albert St, Ann St and Adelaide St
  const ch = W.cityhall;
  if (ch && ch.facing) {
    const fx = ch.facing[0], fz = ch.facing[1], px = -fz, pz = fx;
    const uF = (ch.depth || 80) / 2;
    const sx = ch.x + fx * (uF + 15), sz = ch.z + fz * (uF + 15);
    const U = (qx, qz) => (qx - ch.x) * fx + (qz - ch.z) * fz, V = (qx, qz) => (qx - ch.x) * px + (qz - ch.z) * pz;
    const al = nearestNamedRoad(sx, sz, 'Albert Street', 80), an = nearestNamedRoad(sx, sz, 'Ann Street', 120), ad = nearestNamedRoad(sx, sz, 'Adelaide Street', 120);
    let uA = uF + 45, vN = -45, vD = 45;
    if (al) { const u = U(al.x, al.z) + al.half; if (u > uF + 12 && u < uF + 120) uA = u; }
    if (an) { const v = V(an.x, an.z); const k = v - Math.sign(v) * an.half; if (Math.abs(v) > 15 && Math.abs(v) < 130) vN = k; }
    if (ad) { const v = V(ad.x, ad.z); const k = v - Math.sign(v) * ad.half; if (Math.abs(v) > 15 && Math.abs(v) < 130 && Math.sign(v) !== Math.sign(vN)) vD = k; }
    const P = (u, v) => [+(ch.x + fx * u + px * v).toFixed(2), +(ch.z + fz * u + pz * v).toFixed(2)];
    const quad = [P(uF, vN), P(uA, vN), P(uA, vD), P(uF, vD)];
    const cu = (uF + uA) / 2, cv = (vN + vD) / 2, c = P(cu, cv);
    addArea('King George Square', 'place=square', [quad], 'derived', c[0], c[1]);
    if (!ch.square) ch.square = quad;
    if (!ch.squareCentreRaw) { ch.squareCentreRaw = ch.squareCentre; ch.squareCentre = c; }
  }
  // Streets Beach: the lagoon is not mapped in this extract; use the beach sand next to the node + a 35 m disc
  const sbNode = (W.places || []).find(p => p.name === 'Streets Beach');
  if (sbNode) {
    addArea('Streets Beach', 'tourism=attraction', [circleRing(sbNode.x, sbNode.z, 35)], 'derived', sbNode.x, sbNode.z);
    for (const c of W.cover || []) if (c.k === 'sand') for (const poly of c.polys) {
      const [ix, iz] = interiorPoint(poly[0]);
      if (Math.hypot(ix - sbNode.x, iz - sbNode.z) < 90) addArea('Streets Beach', 'natural=beach', poly, 'derived');
    }
  }
  const wheel = (W.places || []).find(p => p.name === 'The Wheel of Brisbane');
  if (wheel) addArea('The Wheel of Brisbane', 'tourism=attraction', [circleRing(wheel.x, wheel.z, 22)], 'derived', wheel.x, wheel.z);
  // OSM places with outlines, named bridges, named parks & lawns, a few landmark buildings
  for (const p of W.places || []) if (p.poly && !/^highway=/.test(p.kind || '')) addArea(p.name, p.kind, [p.poly], 'places', p.x, p.z);
  for (const b of W.bridges || []) if (b.name) addArea(b.name, 'man_made=bridge', b.poly, 'bridges');
  for (const c of W.cover || []) if (c.name) for (const poly of c.polys) addArea(c.name, 'cover=' + c.k, poly, 'cover');
  const LANDMARK = /^(Nepalese Pagoda|Cathedral of Saint Stephen|Saint Johns Cathedral|Old Government House|Queensland Art Gallery|The Mansions|Queensland Museum|State Library of Queensland|Gallery of Modern Art|Elizabeth Arcade)$/;
  for (const b of W.buildings || []) if (b.name && b.play && !b.part && LANDMARK.test(b.name)) {
    const a = addArea(b.name, 'building=' + b.kind, b.poly, 'buildings');
    if (a && b.name === 'Nepalese Pagoda') addArea('Nepalese Pagoda', 'landmark', [circleRing(a.x, a.z, 14)], 'derived', a.x, a.z);
  }
  areas.sort((a, b) => a.area - b.area);
  // "Kidney Lawn, City Botanic Gardens": small named lawns/gardens inside a big park carry the park name
  const bigParks = areas.filter(a => a.area > 50000 && /park|garden/.test(a.kind || ''));
  for (const a of areas) {
    if (a.area > 25000 || a.src !== 'cover' || a.area >= 50000) continue;
    const parent = bigParks.find(p => p !== a && p.name !== a.name && pointInPolyHoles(p.poly, a.x, a.z));
    if (parent) { a.parent = parent; a.label = `${a.name}, ${parent.name}`; }
  }
  // bucket areas into a coarse grid (lists stay sorted by area, smallest first)
  const AX0 = GX0, AZ0 = GZ0, AW = Math.ceil((GW * SEG_CELL) / AREA_CELL) + 1, AH = Math.ceil((GH * SEG_CELL) / AREA_CELL) + 1;
  const aCounts = new Int32Array(AW * AH + 1);
  const aRange = (a) => [Math.max(0, Math.floor((a.bbox[0] - AX0) / AREA_CELL)), Math.min(AW - 1, Math.floor((a.bbox[2] - AX0) / AREA_CELL)),
    Math.max(0, Math.floor((a.bbox[1] - AZ0) / AREA_CELL)), Math.min(AH - 1, Math.floor((a.bbox[3] - AZ0) / AREA_CELL))];
  for (const a of areas) { const [c0, c1, r0, r1] = aRange(a); for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) aCounts[r * AW + c + 1]++; }
  for (let c = 1; c <= AW * AH; c++) aCounts[c] += aCounts[c - 1];
  const aStart = aCounts, aFill = aStart.slice(0, AW * AH), aItems = new Int32Array(aStart[AW * AH]);
  areas.forEach((a, k) => { const [c0, c1, r0, r1] = aRange(a); for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) aItems[aFill[r * AW + c]++] = k; });
  mark('areas');
  /** Smallest named area containing (x,z) (see W.areas), or null. skipParks ignores parks/lawns/gardens. */
  function areaAt(x, z, skipParks = false) {
    const c = Math.floor((x - AX0) / AREA_CELL), r = Math.floor((z - AZ0) / AREA_CELL);
    if (!(c >= 0 && c < AW && r >= 0 && r < AH)) return null;
    const cell = r * AW + c;
    for (let k = aStart[cell], e = aStart[cell + 1]; k < e; k++) {
      const a = areas[aItems[k]], b = a.bbox;
      if (skipParks && a.park) continue;
      if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      if (pointInPolyHoles(a.poly, x, z)) return a;
    }
    return null;
  }

  // ---------------------------------------------------------------- placeName
  const SUBURB = ['Brisbane', 'Brisbane City', 'South Brisbane', 'Kangaroo Point'];
  const roadLabels = new Map(), cornerLabels = new Map();
  function roadLabel(nid, sd) {
    const key = nid * 4 + sd;
    let s = roadLabels.get(key);
    if (s === undefined) { s = `${names[nid]}, ${SUBURB[sd]}`; roadLabels.set(key, s); }
    return s;
  }
  const nameRank = new Uint8Array(names.length);
  for (let i = 0; i < NR; i++) if (roadNameId[i] >= 0 && roadRank[i] > nameRank[roadNameId[i]]) nameRank[roadNameId[i]] = roadRank[i];
  function cornerLabel(a, b) {
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    let s = cornerLabels.get(key);
    if (s === undefined) {
      let A = nameInfo[a], B = nameInfo[b];
      if (nameRank[b] > nameRank[a] || (nameRank[b] === nameRank[a] && B.short < A.short)) { const t = A; A = B; B = t; }
      s = A.sfx && A.sfx === B.sfx ? `Cnr ${A.base} & ${B.base} ${A.sfx}` : `Cnr ${A.short} & ${B.short}`;
      cornerLabels.set(key, s);
    }
    return s;
  }
  // two nearest distinct named car roads within CORNER_DIST (allocation-free)
  let cN1 = -1, cN2 = -1;
  function findCorner(x, z) {
    const ix = carIdx;
    if (++ix.stamp === 0xffffffff) { ix.seen.fill(0); ix.stamp = 1; }
    const st = ix.stamp, R = CORNER_DIST, lim = R * R;
    const c0 = Math.max(0, Math.floor((x - R - GX0) / SEG_CELL)), c1 = Math.min(GW - 1, Math.floor((x + R - GX0) / SEG_CELL));
    const r0 = Math.max(0, Math.floor((z - R - GZ0) / SEG_CELL)), r1 = Math.min(GH - 1, Math.floor((z + R - GZ0) / SEG_CELL));
    let n1 = -1, d1 = Infinity, n2 = -1, d2 = Infinity;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const cell = r * GW + c;
      for (let k = ix.start[cell], e = ix.start[cell + 1]; k < e; k++) {
        const s = ix.items[k];
        if (ix.seen[s] === st) continue;
        ix.seen[s] = st;
        const ri = ix.rid[s];
        if (!(roadFlags[ri] & F_CORNER)) continue;
        const ax = ix.ax[s], az = ix.az[s], dx = ix.bx[s] - ax, dz = ix.bz[s] - az, L2 = dx * dx + dz * dz;
        let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + dx * t - x, ez = az + dz * t - z, d = ex * ex + ez * ez;
        if (d > lim) continue;
        const nid = roadNameId[ri];
        if (nid === n1) { if (d < d1) d1 = d; }
        else if (nid === n2) { if (d < d2) { d2 = d; if (d2 < d1) { const tn = n1, td = d1; n1 = n2; d1 = d2; n2 = tn; d2 = td; } } }
        else if (d < d1) { n2 = n1; d2 = d1; n1 = nid; d1 = d; }
        else if (d < d2) { n2 = nid; d2 = d; }
      }
    }
    cN1 = n1; cN2 = n2;
    return n2 >= 0;
  }
  /**
   * Human place label for the HUD. Priority: named area containing the point (smallest first: Queen Street Mall,
   * King George Square, Anzac Square, Streets Beach, bridges, parks...) -> 'Brisbane River' -> 'Cnr A & B St'
   * (two named car roads within 14 m) -> '<Road>, Brisbane City|South Brisbane|Kangaroo Point' (nearest named road
   * within 25 m) -> 'Brisbane CBD' | 'South Bank' | 'South Brisbane' | 'Kangaroo Point'.
   */
  function placeName(x, z) {
    const code = surfaceAt(x, z);
    const a = areaAt(x, z, code === 2 || code === 8);     // on a carriageway the street beats the park around it
    if (a) return a.label;
    if (code === 1) return 'Brisbane River';
    const sd = side(x, z);
    if (findCorner(x, z)) return cornerLabel(cN1, cN2);
    let nid = -1;
    Q[0] = x; Q[1] = z;
    if (searchNearest(carIdx, ROAD_LABEL_DIST, F_LABEL, 0, -1, LIM_MAX)) nid = roadNameId[carIdx.rid[hS]];
    // a named path/walkway wins only when clearly closer than the street
    if (searchNearest(pedIdx, ROAD_LABEL_DIST, F_LABEL, 0, -1, nid >= 0 ? LIM_PREV_CLOSE : LIM_MAX)) nid = roadNameId[pedIdx.rid[hS]];
    if (nid >= 0) return roadLabel(nid, sd);
    if (code === 2 || code === 8) { const p = areaAt(x, z, false); if (p) return p.label; }
    if (sd === SIDE.south) return inSouthBank(x, z) ? 'South Bank' : 'South Brisbane';
    if (sd === SIDE.east) return 'Kangaroo Point';
    return 'Brisbane CBD';
  }

  // ---------------------------------------------------------------- place lookup, points, misc helpers
  const placeCache = new Map();
  function asPlace(o) { return { name: o.name, x: o.x, z: o.z, poly: o.poly ? (Array.isArray(o.poly[0][0]) ? o.poly[0] : o.poly) : null, kind: o.kind || '', area: o.area || 0 }; }
  /** First place whose name contains `q` (case-insensitive; "Street"/"St", "Saint"/"St" and apostrophes ignored):
   *  exact names first (derived areas, then the largest outline), then outlined areas, then OSM place points. */
  const norm = (t) => (t || '').toLowerCase().replace(/[\u2019']/g, '').replace(/\bstreet\b/g, 'st').replace(/\bsaint\b/g, 'st').replace(/\s+/g, ' ').trim();
  function place(q) {
    if (!q) return null;
    if (placeCache.has(q)) return placeCache.get(q);
    const ql = norm(q);
    // derived areas first (their x,z is the real centre: KGS, the Mall, Streets Beach, the Wheel), then the largest outline
    const byArea = [...areas].sort((a, b) => (b.src === 'derived') - (a.src === 'derived') || b.area - a.area);
    const plist = W.places || [];
    const is = (t) => norm(t) === ql, has = (t) => norm(t).includes(ql);
    const res = byArea.find(a => is(a.name) || is(a.raw)) || plist.find(p => is(p.name) && p.poly) || plist.find(p => is(p.name))
      || byArea.find(a => has(a.name) || has(a.raw)) || plist.find(p => has(p.name));
    const out = res ? asPlace(res) : null;
    placeCache.set(q, out);
    return out;
  }
  const pointsByKind = new Map();
  for (const p of W.points || []) { let l = pointsByKind.get(p.k); if (!l) pointsByKind.set(p.k, l = []); l.push(p); }
  const EMPTY = Object.freeze([]);
  /** points[] of one kind ('tree', 'bench', 'busstop', 'signal', ...). Shared array: do not mutate. */
  function pointsOf(kind) { return pointsByKind.get(kind) || EMPTY; }
  const roadsByName = new Map();
  for (const r of roads) if (r.name) { let l = roadsByName.get(r.name); if (!l) roadsByName.set(r.name, l = []); l.push(r); }
  /** All road records with this exact OSM name ('Adelaide Street') or short name ('Adelaide St'). */
  function roadsNamed(name) {
    const l = roadsByName.get(name);
    if (l) return l;
    const id = nameIndex.get(shortRoadName(name));
    if (id === undefined) return EMPTY;
    const out = [];
    for (let i = 0; i < NR; i++) if (roadNameId[i] === id) out.push(roads[i]);
    roadsByName.set(name, out);
    return out;
  }
  /** lat/lon <-> world (meta projection). */
  function latLonToXZ(lat, lon, out) { const x = (lon - meta.lon0) * meta.kx, z = -(lat - meta.lat0) * meta.kz; if (out) { out[0] = x; out[1] = z; return out; } return [x, z]; }
  function xzToLatLon(x, z) { return [meta.lat0 - z / meta.kz, meta.lon0 + x / meta.kx]; }
  /** Nearest walkable cell centre within maxR m (road cells skipped unless allowRoad; dry: no water either, isWater).
   *  -> out {x,z} | null */
  function snapWalkable(x, z, maxR = 20, out = null, allowRoad = false, dry = false) {
    const cx = Math.floor(x), cz = Math.floor(z);
    const good = (c, px, pz) => c !== 0 && c !== 1 && c !== 6 && (allowRoad || (c !== 2 && c !== 8)) && !(dry && isWater(px, pz)) && (BND === null || !BND.closed(px, pz));
    if (good(surfaceAt(x, z), x, z)) { out = out || {}; out.x = x; out.z = z; return out; }
    for (let r = 1; r <= maxR; r++) {
      let bd = Infinity, bx = 0, bz = 0;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        if (!good(surfaceAt(cx + dx + 0.5, cz + dz + 0.5), cx + dx + 0.5, cz + dz + 0.5)) continue;
        const px = cx + dx + 0.5, pz = cz + dz + 0.5, d = (px - x) * (px - x) + (pz - z) * (pz - z);
        if (d < bd) { bd = d; bx = px; bz = pz; }
      }
      if (bd < Infinity) { out = out || {}; out.x = bx; out.z = bz; return out; }
    }
    return null;
  }
  /** RGBA image of the surface raster for a minimap: 1 pixel = `step` m, row 0 = z0 (north up). */
  function surfaceRGBA(palette = SURFACE_PALETTE, step = 2) {
    const w = Math.ceil(SW / step), h = Math.ceil(SH / step), data = new Uint8ClampedArray(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const c = surf[Math.min(SH - 1, j * step) * SW + Math.min(SW - 1, i * step)], col = palette[c] || palette[0], o = (j * w + i) * 4;
      data[o] = col[0]; data[o + 1] = col[1]; data[o + 2] = col[2]; data[o + 3] = col[3] === undefined ? 255 : col[3];
    }
    return { width: w, height: h, data, x0: SX0, z0: SZ0, step };
  }

  Object.assign(W, {
    // raster
    surf, S, CODES, surfaceAt, setSurfEdge, surfEdgeAt, surfEdge: null, groundY, walkable, isRoad, inMall, onBridge, inLagoon, inPlay, playable, inSouthBank, side, zoneAt,
    isWater, deepWater, addWater, waterVersion: 0, setFloors, floorY, floorSets: () => { const m = {}; for (const f of floors) { const { key, x0, x1, z0, z1, ...rest } = f; (m[key] ||= []).push(rest); } return m; },   // (every owner's floors as set: tools/bake/sim_runtime.mjs hands them to the online room)
    // roads
    roadById, roadAt, nearestRoad, nearestNamedRoad, roadsNamed, shortRoadName,
    // places
    placeName, place, areas, areaAt, pointsOf,
    // geometry helpers
    pointInPoly: pointInRing, pointInRing, pointInPolyHoles, ringArea, ringBBox, interiorPoint,
    latLonToXZ, xzToLatLon, snapWalkable, surfaceRGBA,
    bbox: { x0: PX0, z0: PZ0, x1: PX1, z1: PZ1 }, worldBox: { x0: WX0, z0: WZ0, x1: WX1, z1: WZ1 },
    WATER_Y, FOOT_Y, ROAD_Y, LAGOON_FLOOR_Y, ZONES, SIDE,
    _debug: { components, carSegs: carIdx.n, pedSegs: pedIdx.n, names: names.length, areas: areas.length },
  });
  mark('rest');
  {
    const set = new Set(), o = {};
    for (let iz = 0; iz < SH; iz++) for (let ix = 0; ix < SW; ix++) {
      const i = iz * SW + ix; if (surf[i] !== 7) continue;
      const h = nearestRoad(ix + SX0 + 0.5, iz + SZ0 + 0.5, 20, true, o);
      if (h && h.road.bridge && h.dist <= h.half + 0.25) set.add(i);
    }
    deckRoad = set.size ? set : null;
    mark('deckRoad');
  }
  // the river bridges raised over the river (after everything else: they read W.water, W.land, W.pedBridges, W.roads)
  RB = W._riverBridges = planRiverBridges(W);
  W.riverBridges = RB;
  mark('riverBridges');
  // the fence round the edge of play (last: it reads walkable() with the river bridges' decks, before it is applied)
  // (outside play for the fence: Kangaroo Point's land, and the decks on its side off a river bridge's raised span - the
  //  Green Bridge's landing ramp and the riverwalk below the cliffs; the Green Bridge itself is closed at its landing)
  W._cutAt = (x, z) => { const c = surfaceAt(x, z); return cut(x, z, c) || (c === 7 && side(x, z) === SIDE.east && !(RB !== null && RB.maskAt(x, z))); };
  if (BOUNDARY_ON && opts.boundary !== false) { BND = W.boundary = planBoundary(W, { cutAt: W._cutAt, sideGrid, walk: walkRaw }); mark('boundary'); }
  else W.boundary = null;
  W._debug.timings = timings;
  W._debug.buildMs = +(now() - t0).toFixed(1);
  return W;
}
