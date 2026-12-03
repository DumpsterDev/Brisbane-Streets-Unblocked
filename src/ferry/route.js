// The ferry network on the real Brisbane River (Phase 5): where the boats may go, the terminals' berths, and the paths
// the AI skippers follow. Pure: no three.js, so tools/test_ferry.mjs runs it on the real map in Node.
//
//   const net = buildFerryNet(W, { avoid: [{x, z, r}] })
//   net.open(x, z)           -> true where a ferry may float: open river, or under a bridge deck high enough over it
//   net.clear(x, z)          -> metres to the nearest bank / bridge (0 on land)
//   net.reachAt(x, z)        -> which reach of the river (a connected stretch of navigable water) a point is in (-1: none)
//   net.berths[name]         -> a terminal's berth: the pontoon, the gangway to the bank, the ferry's place alongside
//   net.lines                -> the services: [{ id, name, stops: [berth, ...], seq: [berth, ...] (the order it calls in),
//                               pattern, ferries, cruise, reach }]
//   net.planLeg(pose, from, to, opts) -> the segments an AI skipper follows from a pose (berthed at `from`, or anywhere)
//                               to alongside `to`: back out of the berth, swing round, the channel, the approach
//   net.hullOk(x, z, heading, pad) -> the whole hull (and pad m round it) is on open water
//
// The river bridges stand at their real height over the river now (src/osm/riverbridges.js, 2026-10-05): a CityCat
// passes under every one of them where the deck is high enough over it (HULL.height + AIR_PAD), between the piers. So the
// river through the play area is one reach, the services run the length of it like the real ones (the CityCat calling
// at its terminals in order and back, the CityHopper's loop, the Cross River ferry), and a stolen ferry goes anywhere on
// it. Only the low ends of a span (the ramps down to the banks), its piers and the flat decks still in the river (the
// Go Between Bridge, outside the play area) are walls to a boat; a swimmer or a jet ski passes under any deck.
//
// Grid: 2 m cells over the surface raster; a cell is water when 3 of its 4 metres are river (code 1), or deck over the
// river with room for the hull under it. The reaches are the grid's water components.
//
// Memory (2026-10-19, the iPhone live-heap pass, docs/OPTIMIZATION.md 8c): the grid covers the whole surface map (~1.17 M
// cells) but only ~23% of it is water, and the per-cell arrays (distance, reach, the A* work arrays) were ~26 MB of the
// live heap. Now only the water cells have them: loc (one byte a cell) numbers the water cells within blocks of 128
// cells, base[] holds the first number of each block, so a water cell's dense id is base[i >> 7] + loc[i] (loc 255:
// land). Same values, same types (Float32 distance, Float64 search costs), the same work in the same order: every answer
// as before (tools/test_ferrynet_equality.mjs checks it against a frozen copy of the old net). ~7 MB now.
import { CITYCAT_TERMINALS } from '../osm/roadnet.js';

export const HULL = Object.freeze({ len: 25.0, wid: 6.9, deckY: 1.32, height: 6.1 });   // m; deckY / height above the waterline
const C = 2;
const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

// Ferry terminals in the play area (OSM amenity=ferry_terminal), plus one stop drawn for the game.
export const FERRY_TERMINALS = [
  ...CITYCAT_TERMINALS,
  { name: 'Holman Street', lat: -27.465684, lon: 153.0334817 },
  { name: 'Maritime Museum', lat: -27.4819651, lon: 153.0288302 },
  // the South Bank side of the reach between the Victoria and Neville Bonner bridges, across from North Quay (the real
  // South Bank 3 pontoon; OSM has its pier but not where it is). Found from North Quay's berth: straight across.
  { name: 'South Bank 3', across: 'North Quay' },
];
// The services, as the real ones run through the play area (Translink): the CityCat up and down the river calling at
// its terminals in order (North Quay, South Bank, QUT Gardens Point, Riverside) and back; the free CityHopper round the
// inner-city stops, downstream past the South Bank and Kangaroo Point side and back up the CBD side; the Cross River
// ferry between Riverside (Eagle St) and Holman St. pattern: 'shuttle' (there and back: A B C D C B ...) or 'loop'
// (A B C D A ...). A line whose stops didn't all get a berth in one reach is dropped.
export const FERRY_LINES = [
  // (2026-10-17: five CityCats on the main line, as busy as the real reach looks; the CityHopper and the cross-river run
  //  on the small KittyCat catamarans - src/ferry/kittycat.js, 2026-10-18 from the owner's photos - not on CityCats)
  { id: 'cc', name: 'CityCat', stops: ['North Quay', 'South Bank', 'QUT Gardens Point', 'Riverside'], pattern: 'shuttle', ferries: 4, cruise: 20.0, sign: true },
  { id: 'nq', name: 'CityHopper', stops: ['North Quay', 'South Bank 3', 'Maritime Museum', 'Holman Street', 'Riverside'], pattern: 'loop', ferries: 2, cruise: 15.0, boat: 'kittycat' },
  { id: 'xr', name: 'Cross River', stops: ['Riverside', 'Holman Street'], pattern: 'shuttle', ferries: 1, cruise: 12.0, boat: 'kittycat' },
];
export const AIR_PAD = 0.6;     // m over the hull's height under a bridge deck
// the boat's footprint, sampled: bow tip, the shoulders, the sides, the stern corners (local: +z forward, +x left)
export const HULL_PTS = Object.freeze([[0, 12.5], [2.3, 10.4], [-2.3, 10.4], [3.45, 5], [-3.45, 5], [3.45, -3], [-3.45, -3], [3.45, -12.4], [-3.45, -12.4], [0, -12.5]]);
const HPX = HULL_PTS.map(p => p[0]), HPZ = HULL_PTS.map(p => p[1]), NHP = HULL_PTS.length;   // (hullOk: no iterator a point)

// A*'s eight neighbours: dx, dz, step length (cells)
/** thrown by net.astar / channel / planLeg while a budgeted search is still running (ai.js: try again next step) */
export const PENDING = Object.freeze({ pending: 'ferry route search' });
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  // (the swaps without destructuring: [a, b] = [b, a] made two arrays a step, and the A* below pops ~a million times
  //  a leg - a CityCat leaving a pontoon froze the game for 0.6-0.9 s. Same comparisons, same order as before.)
  push(k, v) { const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v); while (i) { const p = (i - 1) >> 1; if (K[p] <= K[i]) break; const tk = K[p]; K[p] = K[i]; K[i] = tk; const tv = V[p]; V[p] = V[i]; V[i] = tv; i = p; } }
  pop() {
    const K = this.k, V = this.v, top = V[0], lk = K.pop(), lv = V.pop();
    if (K.length) { K[0] = lk; V[0] = lv; let i = 0; const n = K.length; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < n && K[l] < K[m]) m = l; if (r < n && K[r] < K[m]) m = r; if (m === i) break; const tk = K[m]; K[m] = K[i]; K[i] = tk; const tv = V[m]; V[m] = V[i]; V[i] = tv; i = m; } }
    return top;
  }
}

/** polyline helpers: [[x, z], ...] */
export function cumLen(p) { const c = new Float64Array(p.length); for (let i = 1; i < p.length; i++) c[i] = c[i - 1] + hyp(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return c; }
function resample(p, step) {
  const c = cumLen(p), L = c[c.length - 1], n = Math.max(1, Math.ceil(L / step)), out = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const s = L * i / n;
    while (j < p.length - 2 && c[j + 1] < s) j++;
    const l = c[j + 1] - c[j] || 1e-9, t = Math.max(0, Math.min(1, (s - c[j]) / l));
    out.push([p[j][0] + (p[j + 1][0] - p[j][0]) * t, p[j][1] + (p[j + 1][1] - p[j][1]) * t]);
  }
  return out;
}
// moving-average smoothing, ends fixed, the window tapering in near them (a yield a pass: planLegSteps)
function* smoothSteps(p, half, passes) {
  for (let pass = 0; pass < passes; pass++) {
    yield;
    const q = p.map(v => [v[0], v[1]]);
    for (let i = 1; i < p.length - 1; i++) {
      const h = Math.min(half, i, p.length - 1 - i);
      let sx = 0, sz = 0;
      for (let k = -h; k <= h; k++) { sx += p[i + k][0]; sz += p[i + k][1]; }
      q[i] = [sx / (2 * h + 1), sz / (2 * h + 1)];
    }
    p = q;
  }
  return p;
}
// cubic Hermite from a (unit tangent ta) to b (unit tangent tb); k scales the tangents (curve "fullness")
function hermite(ax, az, tax, taz, bx, bz, tbx, tbz, k, step = 2) {
  const d = hyp(bx - ax, bz - az), m = d * k, n = Math.max(2, Math.ceil(d * 1.3 / step)), out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    out.push([h00 * ax + h10 * m * tax + h01 * bx + h11 * m * tbx, h00 * az + h10 * m * taz + h01 * bz + h11 * m * tbz]);
  }
  return out;
}

/** A path segment the AI follows: points every ~2 m, their cumulative length, a speed profile, a gear (+1 ahead, -1 astern) */
export function makePath(pts, gear, vmax, o = {}) {
  const p = pts.length > 2 ? resample(pts, 2) : pts.map(v => [v[0], v[1]]);
  const cum = cumLen(p), n = p.length, len = cum[n - 1];
  const hd = new Float64Array(n), cap = new Float64Array(n), prof = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)];
    hd[i] = Math.atan2(b[0] - a[0], b[1] - a[1]);
  }
  // corner speed: v^2 / R <= latAcc (R from the heading change over ~8 m)
  const latAcc = o.latAcc ?? 0.55, dec = o.dec ?? 0.32, acc = o.acc ?? 0.45;
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 2), i1 = Math.min(n - 1, i + 2), ds = cum[i1] - cum[i0];
    const k = ds > 0.5 ? Math.abs(wrap(hd[i1] - hd[i0])) / ds : 0;
    cap[i] = Math.min(vmax, k > 1e-4 ? Math.sqrt(latAcc / k) : vmax);
  }
  // braking profile: never faster than what stops at the end (stopAtEnd) / slows for the next corner in time
  prof[n - 1] = o.stopAtEnd === false ? cap[n - 1] : 0;
  for (let i = n - 2; i >= 0; i--) prof[i] = Math.min(cap[i], Math.sqrt(prof[i + 1] * prof[i + 1] + 2 * dec * (cum[i + 1] - cum[i])));
  // gear -1: the heading is the reverse of the way it moves
  if (gear < 0) for (let i = 0; i < n; i++) hd[i] = wrap(hd[i] + Math.PI);
  return { kind: 'path', pts: p, cum, len, hd, prof, gear, vmax, acc, dec, stopAtEnd: o.stopAtEnd !== false, tag: o.tag || '' };
}
/** where a path is at distance s: { x, z, h, i } (reused object) */
const _ps = { x: 0, z: 0, h: 0, i: 0, v: 0 };
export function pathAt(P, s, out = _ps) {
  const c = P.cum, n = c.length;
  s = Math.max(0, Math.min(P.len, s));
  let i = out.i < n - 1 && c[out.i] <= s ? out.i : 0;
  while (i < n - 2 && c[i + 1] < s) i++;
  const l = c[i + 1] - c[i] || 1e-9, t = Math.max(0, Math.min(1, (s - c[i]) / l));
  const a = P.pts[i], b = P.pts[Math.min(n - 1, i + 1)];
  out.x = a[0] + (b[0] - a[0]) * t; out.z = a[1] + (b[1] - a[1]) * t;
  out.h = P.hd[i] + wrap(P.hd[Math.min(n - 1, i + 1)] - P.hd[i]) * t;
  out.v = P.prof[i] + (P.prof[Math.min(n - 1, i + 1)] - P.prof[i]) * t;
  out.i = i;
  return out;
}

/** the net in one go (the game, the tests) */
export function buildFerryNet(W, opts = {}) { return drain(buildFerryNetSteps(W, opts)); }
/** a generator run to its end -> what it returns */
export function drain(it) { for (;;) { const r = it.next(); if (r.done) return r.value; } }
/** the same net, a slice at a time (a yield every few dozen rows of the grid, every few terminal candidates): the online
 *  room builds it over its ticks (server/ferries.mjs) - in one go it is a second of work, and a tick must stay a few ms.
 *  The same arithmetic in the same order: the same net (tools/test_ferrynet_equality.mjs) */
export function* buildFerryNetSteps(W, opts = {}) {
  const S = W.meta.surface, GW = Math.floor(S.w / C), GH = Math.floor(S.h / C), N = GW * GH;
  // (loc: 0 marks a water cell while the grid is read, then its number within its 128-cell block; LAND everywhere else)
  const LAND = 255, loc = new Uint8Array(N).fill(LAND);
  // under a river bridge's raised span: water where the deck clears the hull (src/osm/riverbridges.js)
  const RB = W.riverBridges || null, WY = W.WATER_Y ?? -1.8, AIR = HULL.height + AIR_PAD;
  const under = (i, j) => {
    const x = S.x0 + i + 0.5, z = S.z0 + j + 0.5;
    return !!RB && RB.maskAt(x, z) && RB.inBand(x, z, 0.5) && RB.soffitAt(x, z) - WY >= AIR && !RB.onPier(x, z, 1.5);
  };
  let underCells = 0;
  for (let gz = 0; gz < GH; gz++) { if ((gz & 15) === 15) yield; for (let gx = 0; gx < GW; gx++) {
    let n = 0;
    const r0 = gz * C * S.w + gx * C;
    if (W.surf[r0] === 1) n++; if (W.surf[r0 + 1] === 1) n++; if (W.surf[r0 + S.w] === 1) n++; if (W.surf[r0 + S.w + 1] === 1) n++;
    const cx = S.x0 + gx * C + 1, cz = S.z0 + gz * C + 1;
    const inB = !!RB && RB.maskAt(cx, cz) > 0;          // near a raised span: metre by metre
    if (n < 4 && RB && !inB && (W.surf[r0] === 7 || W.surf[r0 + 1] === 7 || W.surf[r0 + S.w] === 7 || W.surf[r0 + S.w + 1] === 7)) {
      // deck cells of the raster over the open river with no deck drawn over them (beside the Neville Bonner Bridge)
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const x = S.x0 + gx * C + di + 0.5, z = S.z0 + gz * C + dj + 0.5;
        if (W.surf[r0 + dj * S.w + di] === 7 && !RB.onWalkway(x, z) && RB.overRiver(x, z)) n++;
      }
    }
    if (inB) {
      n = 0;
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        // (in the band the raster's code doesn't matter: it is all river under the deck - the Goodwill Bridge's shade
        //  canopies are 'building' cells in it)
        const c = W.surf[r0 + dj * S.w + di], x = S.x0 + gx * C + di + 0.5, z = S.z0 + gz * C + dj + 0.5;
        if (RB.onPier(x, z, 1.5)) continue;
        // (beside a span: the river, or a deck / roof cell of the raster over it with nothing drawn there - the Goodwill
        //  Bridge's shade canopies overhang its deck)
        if (RB.inBand(x, z, 0.5) ? under(gx * C + di, gz * C + dj) : (c === 1 || ((c === 7 || c === 6) && RB.overRiver(x, z))) && !RB.onWalkway(x, z)) n++;
      }
      // (under a deck: all four metres clear, never a low corner; the flat ends of a span's decks: walls)
      if (RB.inBand(cx, cz, 1.5) || RB.onPier(cx, cz, 2)) { if (n < 4) n = 0; else underCells++; }
    }
    if (n >= 3) loc[gz * GW + gx] = 0;
  } }
  // the water cells numbered in grid order: dense id = base[i >> 7] + loc[i]
  const base = new Int32Array((N + 127) >> 7);
  let nWet = 0;
  for (let bk = 0; bk < base.length; bk++) {
    if ((bk & 4095) === 4095) yield;
    base[bk] = nWet;
    for (let i = bk << 7, e = Math.min(N, i + 128); i < e; i++) if (loc[i] !== LAND) loc[i] = nWet++ - base[bk];
  }
  /** a grid cell's dense water id (-1: land) */
  const did = i => { const l = loc[i]; return l === LAND ? -1 : base[i >> 7] + l; };
  // chamfer distance to the nearest non-water cell (m), kept for the water cells only (land: 0)
  // (the same two passes over the grid in the same order, land read as 0: the same Float32 values as the full grid)
  const dist = new Float32Array(nWet), INF = 1e9, a = C, b = C * Math.SQRT2;
  dist.fill(INF);
  const dAt = i => { const l = loc[i]; return l === LAND ? 0 : dist[base[i >> 7] + l]; };
  for (let z = 0; z < GH; z++) { if ((z & 31) === 31) yield; for (let x = 0; x < GW; x++) {
    const i = z * GW + x, k = did(i); if (k < 0) continue; let d = dist[k];
    if (x > 0) d = Math.min(d, dAt(i - 1) + a);
    if (z > 0) { d = Math.min(d, dAt(i - GW) + a); if (x > 0) d = Math.min(d, dAt(i - GW - 1) + b); if (x < GW - 1) d = Math.min(d, dAt(i - GW + 1) + b); }
    dist[k] = d;
  } }
  for (let z = GH - 1; z >= 0; z--) { if ((z & 31) === 31) yield; for (let x = GW - 1; x >= 0; x--) {
    const i = z * GW + x, k = did(i); if (k < 0) continue; let d = dist[k];
    if (x < GW - 1) d = Math.min(d, dAt(i + 1) + a);
    if (z < GH - 1) { d = Math.min(d, dAt(i + GW) + a); if (x < GW - 1) d = Math.min(d, dAt(i + GW + 1) + b); if (x > 0) d = Math.min(d, dAt(i + GW - 1) + b); }
    dist[k] = d;
  } }
  // reaches: 4-connected components of water (by dense id; the same scan and stack order: the same reach numbers)
  const comp = new Int32Array(nWet).fill(-1), sizes = [];
  const st = [];
  const unseen = j => { const k = did(j); return k >= 0 && comp[k] < 0 ? k : -1; };
  for (let i = 0; i < N; i++) {
    if ((i & 0xffff) === 0xffff) yield;
    const k0 = did(i);
    if (k0 < 0 || comp[k0] >= 0) continue;
    const id = sizes.length; let n = 0; st.push(i); comp[k0] = id;
    while (st.length) {
      if ((n & 0x3fff) === 0x3fff) yield;   // (the river is one reach of ~270,000 cells: a slice of it at a time)
      const v = st.pop(); n++;
      const x = v % GW, z = (v / GW) | 0;
      let k;
      if (x > 0 && (k = unseen(v - 1)) >= 0) { comp[k] = id; st.push(v - 1); }
      if (x < GW - 1 && (k = unseen(v + 1)) >= 0) { comp[k] = id; st.push(v + 1); }
      if (z > 0 && (k = unseen(v - GW)) >= 0) { comp[k] = id; st.push(v - GW); }
      if (z < GH - 1 && (k = unseen(v + GW)) >= 0) { comp[k] = id; st.push(v + GW); }
    }
    sizes.push(n * C * C);
  }
  /** by grid cell (gz * GW + gx): water (1 / 0), metres to the bank (0 on land), its reach (-1 on land) */
  const wetAt = i => loc[i] !== LAND ? 1 : 0;
  const distAt = dAt;
  const compAt = i => { const l = loc[i]; return l === LAND ? -1 : comp[base[i >> 7] + l]; };
  const cell = (x, z) => { const gx = Math.floor((x - S.x0) / C), gz = Math.floor((z - S.z0) / C); return gx < 0 || gz < 0 || gx >= GW || gz >= GH ? -1 : gz * GW + gx; };
  const open = (x, z) => { const i = cell(x, z); return i >= 0 && loc[i] !== LAND; };
  // bilinear distance (smooth gradients for the bank normal)
  const clear = (x, z) => {
    const fx = (x - S.x0) / C - 0.5, fz = (z - S.z0) / C - 0.5, gx = Math.floor(fx), gz = Math.floor(fz);
    if (gx < 0 || gz < 0 || gx >= GW - 1 || gz >= GH - 1) return 0;
    const tx = fx - gx, tz = fz - gz, i = gz * GW + gx;
    const d = k => Math.min(dAt(k), 400);
    return (d(i) * (1 - tx) + d(i + 1) * tx) * (1 - tz) + (d(i + GW) * (1 - tx) + d(i + GW + 1) * tx) * tz;
  };
  const reachAt = (x, z) => { const i = cell(x, z); return i >= 0 ? compAt(i) : -1; };
  const cellXZ = i => [S.x0 + (i % GW) * C + C / 2, S.z0 + Math.floor(i / GW) * C + C / 2];
  /** the whole hull (grown by pad m) on open water of one reach */
  function hullOk(x, z, h, pad = 0, reach = -2) {
    const s = Math.sin(h), c = Math.cos(h);
    const r0 = reach === -2 ? reachAt(x, z) : reach;
    if (r0 < 0) return false;
    for (let k = 0; k < NHP; k++) {
      const lx0 = HPX[k], lz0 = HPZ[k];
      const lx = lx0 + Math.sign(lx0) * pad, lz = lz0 + Math.sign(lz0) * pad;
      const px = x + lx * c + lz * s, pz = z - lx * s + lz * c;
      const i = cell(px, pz);
      if (i < 0) return false;
      const l = loc[i];
      if (l === LAND || comp[base[i >> 7] + l] !== r0) return false;
    }
    return true;
  }
  const blocked = opts.blocked || (() => false);   // (piers: world.col at the waterline, when the game passes it)

  // ---------------------------------------------------------------- berths
  // the bank's outward normal at (x, z): the distance field's gradient, smoothed over a few metres
  function normalAt(x, z) {
    let gx = 0, gz = 0;
    for (const r of [3, 6]) { gx += clear(x + r, z) - clear(x - r, z); gz += clear(x, z + r) - clear(x, z - r); }
    const l = hyp(gx, gz) || 1;
    return [gx / l, gz / l];
  }
  const avoid = opts.avoid || [];
  const walkStrict = (x, z) => W.walkable(x, z) && (!W.playable || W.playable(x, z)) && !open(x, z);
  // (a bank that is scenery only - Kangaroo Point - still gets its pontoon; nobody steps off there: berth.scenery)
  const landAny = (x, z) => { const c = W.surfaceAt(x, z); return c !== 0 && c !== 1 && c !== 6 && !open(x, z); };
  let walk = walkStrict;
  function* makeBerth(name, tx, tz) {
    const B = yield* makeBerth1(name, tx, tz);
    if (B) return B;
    walk = landAny;
    try { const S2 = yield* makeBerth1(name, tx, tz); if (S2) S2.scenery = true; return S2; } finally { walk = walkStrict; }
  }
  function* makeBerth1(name, tx, tz) {
    // the river cell nearest the terminal with the bank within 3 m and walkable ground on it
    let best = null, bd = Infinity;
    for (let dz = -90; dz <= 90; dz += 2) { yield; for (let dx = -90; dx <= 90; dx += 2) {
      const x = tx + dx, z = tz + dz, d = hyp(dx, dz);
      if (d >= bd || !open(x, z)) continue;
      const cl = clear(x, z); if (cl > 3.5) continue;
      if (avoid.some(o => hyp(o.x - x, o.z - z) < (o.r || 16))) continue;
      const [nx, nz] = normalAt(x + 0, z + 0);
      // land behind (walkable, in play) and water ahead for 45 m
      let land = null; for (let k = 1; k <= 8 && !land; k += 0.5) { const px = x - nx * k, pz = z - nz * k; if (walk(px, pz)) land = [px, pz]; }
      if (!land) continue;
      let deep = true; for (let k = 4; k <= 45 && deep; k += 3) if (!open(x + nx * k, z + nz * k)) deep = false;
      if (!deep) continue;
      bd = d; best = { x, z, nx, nz, land };
    } }
    if (!best) return null;
    let { nx, nz } = best;
    // re-measure the normal a little way out (the bank's general line, not a nick in it)
    [nx, nz] = normalAt(best.x + nx * 6, best.z + nz * 6);
    const tx_ = -nz, tz_ = nx;                               // along the bank
    const PW = 4.2, PL = 22;                                  // pontoon width / length
    const reach = reachAt(best.x + nx * 10, best.z + nz * 10);
    // slide along the bank / out from it until the pontoon and the ferry alongside it fit
    for (const out of [0, 1.5, 3, 4.5, 6]) for (const along of [0, 3, -3, 6, -6, 9, -9, 12, -12, 15, -15]) {
      yield;
      const bx = best.x + tx_ * along + nx * out, bz = best.z + tz_ * along + nz * out;
      // the pontoon: its inner edge ~1 m off the bank line
      const px = bx + nx * (PW / 2 + 0.8), pz = bz + nz * (PW / 2 + 0.8);
      let ok = true;
      for (let u = -PL / 2; u <= PL / 2 && ok; u += 2) for (const v of [-PW / 2 + 0.3, 0, PW / 2 - 0.3]) {
        if (!open(px + tx_ * u + nx * v, pz + tz_ * u + nz * v)) { ok = false; break; }
      }
      if (!ok) continue;
      const fx = px + nx * (PW / 2 + 0.6 + HULL.wid / 2), fz = pz + nz * (PW / 2 + 0.6 + HULL.wid / 2);
      const h = Math.atan2(tx_, tz_);
      if (!hullOk(fx, fz, h, 0.8, reach)) continue;
      if (avoid.some(o => hyp(o.x - px, o.z - pz) < (o.r || 16) || hyp(o.x - fx, o.z - fz) < (o.r || 16) + 2)) continue;
      // the bank end of the gangway: walkable ground behind the pontoon's middle
      let bank = null;
      for (let k = 0.5; k <= 9 && !bank; k += 0.5) { const qx = px - nx * (PW / 2 + k), qz = pz - nz * (PW / 2 + k); if (walk(qx, qz) && walk(qx - nx, qz - nz)) bank = { x: qx - nx * 0.6, z: qz - nz * 0.6 }; }
      if (!bank) continue;
      return {
        name, tx, tz, x: fx, z: fz, nx, nz, ax: tx_, az: tz_, reach,
        pontoon: { x: px, z: pz, len: PL, wid: PW, heading: h },
        bank, gangway: { x0: bank.x, z0: bank.z, x1: px - nx * (PW / 2 - 0.4), z1: pz - nz * (PW / 2 - 0.4) },
        approach: { x: fx + nx * 26, z: fz + nz * 26 },
      };
    }
    return null;
  }
  const berths = {}, unplaced = [];
  for (const t of FERRY_TERMINALS) {
    let tx, tz;
    if (t.across) {
      const B0 = berths[t.across]; if (!B0) { unplaced.push(t.name); continue; }
      // straight across: the far bank along the near berth's normal
      let k = 20; while (k < 600 && open(B0.x + B0.nx * k, B0.z + B0.nz * k)) k += 2;
      if (k >= 600) { unplaced.push(t.name); continue; }
      tx = B0.x + B0.nx * (k + 2); tz = B0.z + B0.nz * (k + 2);
    } else [tx, tz] = W.latLonToXZ(t.lat, t.lon);
    if (W.inPlay && !W.inPlay(tx, tz)) { unplaced.push(t.name); continue; }
    const B = yield* makeBerth(t.name, tx, tz);
    if (B) berths[t.name] = B; else unplaced.push(t.name);
  }

  // ---------------------------------------------------------------- A* through one reach, keeping to mid-river
  // avoidC: [{x, z, r}] circles the path must keep out of (a boat sitting in the way)
  const AS = { gs: null, prev: null, closed: null };
  // Phone hitch pass (2026-10-08): a CityCat leaving a pontoon planned its leg in one go, ~1 M heap pops - 110-340 ms of
  // the main thread on a phone-emulated page, wherever you were in the city (tools/perf/hitch_bench.mjs --trace).
  //   - The path between two cells of a reach (no circles to avoid) is the same every time: kept (PATHS), so the next
  //     trip on the same leg costs nothing (the timetable's legs, planned once at the start, are kept too).
  //   - With a time budget (setBudget(ms), the game: src/ferry/index.js), a search that doesn't finish inside it is
  //     carried on at the next call instead (one search at a time: the work arrays are shared), and astar throws
  //     PENDING meanwhile: planLeg's caller (ai.js startLeg) tries again on the next step. The same path in the end,
  //     a few seconds later. No budget (the default): every search runs to the end, as before.
  //   - The Node tests slice by work, not by the wall clock (setBudget(ms, { pops, now })): `pops` heap pops a call in
  //     place of the ms, and `now` (the simulation's clock, ms) for "nobody asked after it for 3 s". The same search,
  //     the same number of steps every run, however busy the machine is.
  const PATHS = new Map(), PATHS_MAX = 64;
  let budgetMs = Infinity, budgetPops = 0, clockMs = () => performance.now(), job = null;
  const stats = { searches: 0, cached: 0, slices: 0, pending: 0 };
  function astar(ax, az, bx, bz, reach, avoidC = null) {
    const s = cell(ax, az), g = cell(bx, bz);
    if (s < 0 || g < 0) return null;
    const key = avoidC ? null : s + '|' + g + '|' + reach;
    const done = key ? PATHS.get(key) : undefined;
    if (done !== undefined && done !== false) {
      stats.cached++;
      PATHS.delete(key); PATHS.set(key, done);                // (most recently used last)
      return endsAt(done, ax, az, bx, bz);
    }
    if (done === false) { stats.cached++; return null; }     // (no way through: kept too)
    // (with a budget, a search is resumed or started; a different one waits its turn)
    // (a search nobody has asked after for 3 s - its ferry was taken over, towed - gives way)
    if (job && job.key !== key && clockMs() - job.touched < 3000) { stats.pending++; throw PENDING; }
    if (job && job.key !== key) job = null;
    // (the budget is per call, i.e. per simulation step: a slow frame's catch-up steps each get it - kept small for that)
    if (!job) job = startSearch(s, g, reach, avoidC, key, ax, az);
    job.touched = clockMs();
    const out = runSearch(job, key && budgetMs < Infinity ? budgetMs : Infinity, key ? budgetPops : 0);
    if (out === PENDING) { stats.pending++; throw PENDING; }
    job = null; stats.searches++;
    if (key) { PATHS.set(key, out || false); if (PATHS.size > PATHS_MAX) PATHS.delete(PATHS.keys().next().value); }
    return out ? endsAt(out, ax, az, bx, bz) : null;
  }
  function endsAt(cells, ax, az, bx, bz) {
    const out = cells.map(v => cellXZ(v));
    out[0] = [ax, az]; out[out.length - 1] = [bx, bz];
    return out;
  }
  function startSearch(s, g, reach, avoidC, key, ax, az) {
    // (the work arrays: made once and reset, not made again every leg - a new set each time a CityCat left a pontoon was
    //  garbage enough for a 200 ms full GC in play. One slot per water cell (its dense id), and one more at the end for
    //  a start cell on land - a search may start there, as before. prev holds grid cells.)
    const gs = AS.gs ||= new Float64Array(nWet + 1), prev = AS.prev ||= new Int32Array(nWet + 1), closed = AS.closed ||= new Uint8Array(nWet + 1);
    gs.fill(Infinity); prev.fill(-1); closed.fill(0);
    const H = new Heap();
    const sk = did(s) >= 0 ? did(s) : nWet, gk = g === s ? sk : did(g);
    gs[sk] = 0; H.push(0, s);
    return { key, s, g, sk, gk, reach, avoidC, H, ax, az };
  }
  /** expand the search until it reaches the goal (-> its cells, start to goal), runs dry (-> null), or uses up its
   *  budget (-> PENDING) */
  function runSearch(J, ms, pops = 0) {
    const { s, g, sk, gk, reach, avoidC, H, ax, az } = J, gs = AS.gs, prev = AS.prev, closed = AS.closed;
    const gx = g % GW, gz = (g / GW) | 0;
    const minClear = HULL.wid / 2 + 2;
    const sx = s % GW, sz = (s / GW) | 0;
    const t0 = ms < Infinity && !pops ? performance.now() : 0;
    let n = 0, found = false;
    stats.slices++;
    while (H.size) {
      if (pops) { if (++n > pops) return PENDING; }
      else if (ms < Infinity && (++n & 1023) === 0 && performance.now() - t0 > ms) return PENDING;
      const v = H.pop();
      const kv = v === s ? sk : base[v >> 7] + loc[v];         // (every cell pushed but the start is water)
      if (closed[kv]) continue;
      closed[kv] = 1;
      if (v === g) { found = true; break; }
      const gv = gs[kv];
      const vx = v % GW, vz = (v / GW) | 0;
      for (let d = 0; d < 8; d++) {
        const dx = DX[d], dz = DZ[d], l = DL[d];
        const x = vx + dx, z = vz + dz; if (x < 0 || z < 0 || x >= GW || z >= GH) continue;
        const w = z * GW + x, lw = loc[w]; if (lw === LAND) continue;
        const kw = base[w >> 7] + lw; if (comp[kw] !== reach || closed[kw]) continue;
        if (avoidC) {
          const cx = S.x0 + x * C + C / 2, cz = S.z0 + z * C + C / 2;
          let hit = false;
          for (let k = 0; k < avoidC.length; k++) { const o = avoidC[k], ox = cx - o.x, oz = cz - o.z, sx2 = cx - ax, sz2 = cz - az; if (ox * ox + oz * oz < o.r * o.r && sx2 * sx2 + sz2 * sz2 > 100) { hit = true; break; } }
          if (hit) continue;
        }
        const dw = dist[kw];
        // keep off the banks: dear near them, impassable for the hull within minClear (unless at the ends)
        // (Math.sqrt, not Math.hypot: the same distances - whole cells, exact squares - at a fraction of the cost)
        const hx = x - gx, hz = z - gz, hg = Math.sqrt(hx * hx + hz * hz) * C;
        if (dw < minClear && hg > 30 && Math.sqrt((x - sx) * (x - sx) + (z - sz) * (z - sz)) * C > 30) continue;
        const cost = l * C * (1 + 60 / (Math.min(dw, 300) + 6));
        const ng = gv + cost;
        if (ng < gs[kw]) { gs[kw] = ng; prev[kw] = v; H.push(ng + hg, w); }
      }
    }
    if (!found && (gk < 0 || !isFinite(gs[gk]))) return null;
    const out = []; for (let v = g; v >= 0; v = prev[v === s ? sk : base[v >> 7] + loc[v]]) out.push(v);
    return out.reverse();
  }
  /** a smoothed channel path a -> b (both open water of one reach); keepRight m to starboard where there's room */
  function channel(ax, az, bx, bz, reach, keepRight = 0, avoidC = null) { return drain(channelSteps(ax, az, bx, bz, reach, keepRight, avoidC)); }
  function* channelSteps(ax, az, bx, bz, reach, keepRight = 0, avoidC = null) {
    const raw = astar(ax, az, bx, bz, reach, avoidC);
    if (!raw) return null;
    yield;
    let p = resample(raw, 4);
    p = yield* smoothSteps(p, 8, 4);
    if (keepRight > 0 && p.length > 4) {
      const q = p.map(v => [v[0], v[1]]), n = p.length;
      for (let i = 1; i < n - 1; i++) {
        const a0 = p[i - 1], a1 = p[i + 1], dx = a1[0] - a0[0], dz = a1[1] - a0[1], l = hyp(dx, dz) || 1;
        const rx = -dz / l, rz = dx / l;                      // starboard (right of travel): (-fz, fx)
        const room = clear(p[i][0], p[i][1]) - HULL.wid / 2 - 7;
        const ends = Math.min(1, Math.min(i, n - 1 - i) * 4 / 40);   // tapered in over the first / last 40 m
        const off = Math.max(0, Math.min(keepRight, room)) * ends;
        if (open(p[i][0] + rx * off, p[i][1] + rz * off)) q[i] = [p[i][0] + rx * off, p[i][1] + rz * off];
      }
      p = yield* smoothSteps(q, 4, 2);
    }
    return p;
  }

  // ---------------------------------------------------------------- legs
  /**
   * The segments from a pose to alongside berth `to`. from: the berth it lies at (it backs out first), or null (it
   * swings round where it is). opts: { cruise, keepRight }. Returns [segments] or null.
   * Segments: { kind: 'path', ... } (makePath) and { kind: 'pivot', x, z, h0, h1 }.
   */
  function planLeg(pose, from, to, o = {}) { return drain(planLegSteps(pose, from, to, o)); }
  /** the same, a slice at a time (a yield at each easing pass of the run: the online room plans its legs over its ticks,
   *  server/ferries.mjs). A route search still running throws PENDING out of it, as out of planLeg: start it again later */
  function* planLegSteps(pose, from, to, o = {}) {
    const cruise = o.cruise ?? 7, segs = [];
    let x = pose.x, z = pose.z, h = pose.heading;
    const reach = to.reach;
    if (from) {
      // astern out of the berth: straight back, the stern swinging out into the river
      const fx = Math.sin(h), fz = Math.cos(h);
      const ex = x - fx * 15 + from.nx * 13, ez = z - fz * 15 + from.nz * 13;
      let ox = -fx * 0.55 + from.nx * 0.83, oz = -fz * 0.55 + from.nz * 0.83; const ol = hyp(ox, oz); ox /= ol; oz /= ol;
      const back = hermite(x, z, -fx, -fz, ex, ez, ox, oz, 0.9);
      segs.push(makePath(back, -1, 1.7, { tag: 'astern', acc: 0.35, dec: 0.3, latAcc: 0.4 }));
      x = ex; z = ez; h = Math.atan2(-ox, -oz);
    }
    // the approach: from out in the river, a shallow S onto the berth line, alongside the pontoon, the way it's heading
    // (the way it comes in: along the river, not the straight line from here - on a long leg round the bends, from the
    //  channel ~120 m short of the berth: arriving from the other side made the run swing round onto the berth line)
    let toward = Math.atan2(to.x - x, to.z - z);
    if (hyp(to.x - x, to.z - z) > 250) {
      const raw = astar(x, z, to.x + to.nx * 22, to.z + to.nz * 22, reach);
      if (raw && raw.length > 2) {
        let d = 0, i = raw.length - 1;
        while (i > 0 && d < 120) { d += hyp(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]); i--; }
        toward = Math.atan2(to.x - raw[i][0], to.z - raw[i][1]);
      }
    }
    let sgn = Math.sin(toward) * to.ax + Math.cos(toward) * to.az >= 0 ? 1 : -1;
    let tries = [sgn, -sgn], appr = null, qx = 0, qz = 0;
    for (const sg of tries) {
      for (const [out, back] of [[24, 72], [22, 60], [22, 48], [20, 40], [24, 56], [18, 34], [26, 30]]) {
        const px = to.x + to.nx * out - to.ax * sg * back, pz = to.z + to.nz * out - to.az * sg * back;
        if (!open(px, pz) || reachAt(px, pz) !== reach || clear(px, pz) < HULL.wid / 2 + 3) continue;
        // the final run: from the approach point, aimed down the berth line, onto the berth
        const ah = Math.atan2(to.x + to.ax * sg * 10 - px, to.z + to.az * sg * 10 - pz);
        const pts = hermite(px, pz, Math.sin(ah), Math.cos(ah), to.x, to.z, to.ax * sg, to.az * sg, 1.0);
        let ok = true;
        for (let i = 0; i < pts.length - 1 && ok; i++) {
          const a = pts[i], b = pts[i + 1], hh = Math.atan2(b[0] - a[0], b[1] - a[1]);
          const near = hyp(a[0] - to.x, a[1] - to.z) < 14;
          if (!hullOk(a[0], a[1], hh, near ? 0 : 0.5, reach)) ok = false;
        }
        if (!ok) continue;
        appr = pts; qx = px; qz = pz; sgn = sg; break;
      }
      if (appr) break;
    }
    if (!appr) return null;
    // the channel to the approach point
    // channel + approach as one run, stopping alongside; then eased until no bend is tighter than ~35 m (the hull
    // kept on open water at every pass; the head and the last 20 m - lined up on the pontoon - stay put). Going round
    // something (o.avoid): wider each try until the eased run keeps clear of it.
    let p = null;
    for (let k = 0, av = o.avoid; k < 3 && !p; k++, av = av && av.map(c => ({ ...c, r: c.r * 1.5 }))) {
      const ch = yield* channelSteps(x, z, qx, qz, reach, av ? 0 : o.keepRight ?? 12, av);
      yield;
      if (!ch) { if (!av) return null; continue; }
      let q = resample(ch.concat(appr.slice(1)), 2);
      q = yield* easeRunSteps(q, to, reach);
      if (av && !q.every((v, i) => i < 5 || o.avoid.every(c => hyp(v[0] - c.x, v[1] - c.z) > c.r))) continue;
      p = q;
    }
    if (!p) return null;
    // swing round to the run's first direction (a pivot on the water jets), unless it's nearly that way already
    const k0 = Math.min(p.length - 1, 4), h1 = Math.atan2(p[k0][0] - x, p[k0][1] - z);
    if (Math.abs(wrap(h1 - h)) > 0.25 || from) segs.push({ kind: 'pivot', x, z, h0: h, h1: h + wrap(h1 - h), tag: 'swing' });
    segs.push(makePath(p, 1, cruise, { tag: 'run', acc: 1.5, dec: 1.1 }));
    segs.berth = to;
    return segs;
  }
  // the tightest bend of a polyline (points ~2 m apart): radius in m over a 6 m chord
  function minRadius(p, i0 = 1, i1 = p.length - 2) {
    let r = Infinity;
    for (let i = Math.max(3, i0); i <= Math.min(p.length - 4, i1); i++) {
      const a = p[i - 3], m = p[i], b = p[i + 3];
      const h0 = Math.atan2(m[0] - a[0], m[1] - a[1]), h2 = Math.atan2(b[0] - m[0], b[1] - m[1]);
      const dh = Math.abs(wrap(h2 - h0)), ds = hyp(m[0] - a[0], m[1] - a[1]) / 2 + hyp(b[0] - m[0], b[1] - m[1]) / 2;
      if (dh > 1e-4) r = Math.min(r, ds / dh);
    }
    return r;
  }
  function runOk(p, to, reach) {
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1], h = Math.atan2(b[0] - a[0], b[1] - a[1]);
      if (!hullOk(a[0], a[1], h, hyp(a[0] - to.x, a[1] - to.z) < 14 ? 0 : 0.3, reach)) return false;
    }
    return true;
  }
  function* easeRunSteps(p, to, reach, target = 35) {
    const tail = Math.min(5, p.length - 3);
    for (let pass = 0; pass < 60; pass++) {
      if (minRadius(p, 1, p.length - 1 - tail) >= target) break;
      yield;
      const q = p.map(v => [v[0], v[1]]);
      for (let i = 1; i < p.length - 1 - tail; i++) {
        const h = Math.min(4, i, p.length - 1 - i);
        let sx = 0, sz = 0; for (let k = -h; k <= h; k++) { sx += p[i + k][0]; sz += p[i + k][1]; }
        const w = Math.min(1, (p.length - 1 - tail - i) / 12, i / 6);   // (tapered into the fixed head and tail: no kink)
        q[i] = [p[i][0] + (sx / (2 * h + 1) - p[i][0]) * w, p[i][1] + (sz / (2 * h + 1) - p[i][1]) * w];
      }
      if (!runOk(q, to, reach)) {
        // (a long run - the length of the river, past bridge piers - can't ease everywhere at once: the points whose
        //  eased pose would put the hull on a bank or a pier stay put, the rest ease)
        for (let i = 1; i < q.length - 1; i++) {
          const a = q[i - 1], b = q[i + 1], hh = Math.atan2(b[0] - a[0], b[1] - a[1]);
          if (!hullOk(q[i][0], q[i][1], hh, hyp(q[i][0] - to.x, q[i][1] - to.z) < 14 ? 0 : 0.3, reach)) { q[i - 1] = p[i - 1]; q[i] = p[i]; q[i + 1] = p[i + 1]; }
        }
        if (!runOk(q, to, reach)) break;
      }
      p = q;
    }
    return p;
  }
  /** a quick sanity check of a leg: every pose of every path segment keeps the hull on open water */
  function checkLeg(segs, pad = 0, reach) {
    let bad = 0, n = 0;
    for (const sg of segs) {
      if (sg.kind !== 'path') continue;
      for (let s = 0; s <= sg.len; s += 2) {
        const p = pathAt(sg, s, {});
        const near = segs.berth && hyp(p.x - segs.berth.x, p.z - segs.berth.z) < 14;
        n++; if (!hullOk(p.x, p.z, p.h, near ? 0 : pad, reach)) bad++;
      }
    }
    return { bad, n };
  }

  // ---------------------------------------------------------------- lines
  const lines = [];
  for (const L of FERRY_LINES) {
    const stops = L.stops.map(n => berths[n]);
    if (stops.some(s => !s)) continue;
    const reach = stops[0].reach;
    if (stops.some(s => s.reach !== reach)) continue;
    // the order it calls in: a shuttle runs back down its stops (A B C D C B), a loop starts over (A B C D)
    const seq = L.pattern === 'shuttle' && stops.length > 2 ? stops.concat(stops.slice(1, -1).reverse()) : stops.slice();
    lines.push({ ...L, stops, seq, reach });
  }

  return {
    C, GW, GH, x0: S.x0, z0: S.z0, wetAt, distAt, compAt, nWet, sizes, open, clear, reachAt, hullOk, cell, cellXZ, blocked, underCells,
    berths, unplaced, lines, astar, channel, planLeg, planLegSteps, checkLeg, normalAt,
    /** ms of search per call in play (Infinity: every search to the end, in one go); o.pops: that many heap pops a call
     *  instead of the ms, o.now: the clock (ms) a waiting search goes stale by (the tests: deterministic) */
    setBudget(ms, o = {}) { budgetMs = ms > 0 ? ms : Infinity; budgetPops = o.pops > 0 ? o.pops : 0; clockMs = o.now || (() => performance.now()); },
    get searchStats() { return { ...stats, kept: PATHS.size, running: !!job }; },
  };
}

// ---------------------------------------------------------------- the terminals' access (pure: src/ferry/model.js draws it)
// (moved from src/ferry/model.js, 2026-10-28: the online room steps you off a CityCat at the gangway's foot every screen draws)
export const TERMINAL = Object.freeze({ deckRise: 0.62, pierLen: 3.4, pierWid: 3.4, gangWid: 1.9, roofLo: 2.75, roofHi: 3.35 });
/**
 * The access to each terminal, planned once the world is known (src/ferry/index.js, before the mesh and the floors):
 * the river here is ~1.3 m below the riverwalk and the pontoon only a few metres off the bank, so a gangway straight
 * out would be a 1:3 slide. Instead the pier runs out from the riverwalk and the gangway carries on in the same straight
 * line, slanting along the bank down to the pontoon's landward edge at no more than ~1:8 (an accessible gangway at low
 * tide). Sets B.gangway (bank -> onto the pontoon: the boarding walk follows it), B.bank and B.pierLen. W: walkable,
 * groundY. A terminal where no such line fits keeps its old straight gangway.
 */
export function planTerminalAccess(berths, waterY, W) { return drain(planTerminalAccessSteps(berths, waterY, W)); }
/** the same, a terminal at a time (the online room) */
export function* planTerminalAccessSteps(berths, waterY, W) {
  const deckTop = waterY + TERMINAL.deckRise;
  for (const B of Object.values(berths)) {
    yield;
    const P = B.pontoon, ax = Math.sin(P.heading), az = Math.cos(P.heading), nx = B.nx, nz = B.nz, V2 = P.wid / 2;
    let best = null;
    for (const uE of [5, 3, 7, 1, 9]) for (const s of [1, -1]) { if (!best) yield; for (const D of [11, 12, 10, 13, 9, 14, 8, 15, 16]) {
      if (best) break;
      // E: the gangway's foot, on the pontoon's landward edge; it climbs away along -s (u) and in towards the bank
      const ex = P.x + ax * s * uE - nx * (V2 - 0.6), ez = P.z + az * s * uE - nz * (V2 - 0.6);
      // straight back from E: water (no ground) until the bank, then the bank within a few metres
      const dx0 = -ax * s * D, dz0 = -az * s * D;
      for (let k = 1.5; k <= 12 && !best; k += 0.5) {
        const sx = ex + dx0 - nx * k, sz = ez + dz0 - nz * k, L = Math.hypot(sx - ex, sz - ez), ux = (sx - ex) / L, uz = (sz - ez) / L;
        if (!W.walkable(sx, sz) || !W.walkable(sx + ux, sz + uz)) continue;
        let land = -1;                                       // the first ground going back up the line from E
        for (let t = 0.5; t <= L; t += 0.25) if (W.walkable(ex + ux * t, ez + uz * t)) { land = t; break; }
        if (land < 0) continue;
        let solid = true;                                    // and ground from there all the way to the start
        for (let t = land; t <= L && solid; t += 0.25) if (!W.walkable(ex + ux * t, ez + uz * t)) solid = false;
        if (!solid) continue;
        const pierOver = Math.min(2.5, Math.max(0, land - 2)), ramp = land - pierOver;
        const drop = W.groundY(sx, sz) + 0.02 - deckTop;
        if (ramp < Math.max(6, drop * 7)) continue;          // (no steeper than ~1:7)
        // the pier and ramp, both sides, stay clear of the pontoon's other end and its pile
        const g = { x0: sx, z0: sz, x1: ex + nx * 0.4, z1: ez + nz * 0.4 };
        best = { g, pierLen: L - land + pierOver, bank: { x: sx + ux * 0.6, z: sz + uz * 0.6 } };
      }
    } }
    if (!best) continue;
    B.gangway = best.g; B.bank = best.bank; B.pierLen = best.pierLen;
  }
}
