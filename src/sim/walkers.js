// Shared walkers (2026-10-29, the shared world's people: docs/online/SHARED_WORLD.md 4.1). Pure: no three.js, no
// Math.random, no clock of its own - the room can run it too. Online, every person on foot that nobody has touched is a
// pure function of (the room's seed, the world tick, the walk graph): two screens - a desktop and a phone, standing
// anywhere, sampling at any rate, joining at any time - compute the same people in the same places doing the same thing.
//   walkGraph(W, net, RN)   the graph they walk, from data only (the raster and the footway graph - never the collision
//                           world or decor, which differ by device): indoor and water edges out by the raster, the
//                           unsignalised road crossings out (phase 1: the room's cars don't know about walkers), node
//                           positions rounded to the centimetre, canonical order, typed arrays and a fingerprint (fp)
//   createWalkers({ graph, seed, walkState })   the schedule:
//     near(x, z, r, tick, out, opts)   the walkers within r m of (x, z) at world tick `tick`, into a pooled list
//     evalId(id, tick, out)            one walker by id (detach, bus stops, moments, tests) -> out | null
//     at(w, tick)                      a walker near() handed out, moved on to a later (fractional) tick on its own cursor:
//                                      where its body is drawn on a displayed frame between two near() calls -> w | null
// How a walker lives (all decisions on integers and hashes; floats only for where the body is drawn):
//   births    each 64 m cell, each 20 s window k: n = floor(lambda_c + hash01) people, lambda_c from how busy the cell's
//             footpaths are (sqrt of peds.js _spawnW x length, at the desktop-High density); each born at a footway node of the
//             cell (doorways - nodes beside a building - three times as likely), at a hashed tick in the window, with a
//             hashed speed (110-160 cm/s) and life (90-240 s); a 0.8 s fade in and out. id = cell << 20 | k << 8 | j
//   legs      at each node the next edge by hash among the live ones (straight on three times as likely as a turn; the
//             way back only at a dead end; never further than 160 m from where they were born); a leg lasts
//             ceil(len_cm * 30 / speed) ticks; a signalised crossing starts at the first tick its walk light is 'G' on the
//             room's clock (RN.walkState) - the lights the room's traffic stops at
//   dwells    now and then (by hash) they stop at a node for 3-19 s: a shop window, a look at the phone
//   on the phone  in 30 s windows, by hash (src/overheard.js shows it; everyone sees the phone at the ear)
//   presentation  a lateral offset on the footpath (keep left; on the Mall and the plazas a lane of their own across the
//             width), eased from leg to leg - pure too, from the raster's room either side of each edge
// near() keeps a forward-only cursor per walker (a clock that glides backwards recomputes from birth); cells are expanded
// at most opts.maxExpand a call; walkers that can't be within r before a later tick aren't evaluated until then (a
// bound on how far they can go, so the answer is the same: sampling only). Pooled: nothing allocated per call once warm.
import { KING_GEORGE_SQUARE as KGS } from '../blocks/king_george_square.js';
import { hash32, hash01, cellOf, cellCentre, CELL, DOMAIN, fingerprint, rankOf, WORLD_EPOCH_MS } from './worldseed.js';
// cos / sin of k * PI / 8 (k 0..15) written out: Math.cos and Math.sin are not bit-equal across engines (V8, the iPhone's
// JavaScriptCore), and these offsets decide stay / nroom - the loiter spots, the crackheads' homes. The literals are V8's
// values to the last bit (the d40 / d100 graph's fp unchanged); a literal parses to the same double everywhere
export const DIR16_C = [1, 0.9238795325112867, 0.7071067811865476, 0.38268343236508984, 6.123233995736766e-17, -0.3826834323650897, -0.7071067811865475, -0.9238795325112867, -1, -0.9238795325112868, -0.7071067811865477, -0.38268343236509034, -1.8369701987210297e-16, 0.38268343236509, 0.7071067811865474, 0.9238795325112865];
export const DIR16_S = [0, 0.3826834323650898, 0.7071067811865475, 0.9238795325112867, 1, 0.9238795325112867, 0.7071067811865476, 0.3826834323650899, 1.2246467991473532e-16, -0.38268343236508967, -0.7071067811865475, -0.9238795325112865, -1, -0.9238795325112866, -0.7071067811865477, -0.3826834323650904];
import { minuteAt, CYCLE_S } from './clock.js';
import { RAIL_KEEP, RAIL_KEEP_R, RAIL_KEEP_PITS } from './rail_keep.js';

export const WALK = Object.freeze({
  HZ: 30, WINDOW: 600, LIFE_MIN: 2700, LIFE_SPAN: 4500, SPEED_MIN: 110, SPEED_SPAN: 50, FADE: 24,
  LEASH_CM: 16000,            // a walker never takes a leg further than 160 m from where it was born
  DWELL_P: 0.07, DWELL_MIN: 90, DWELL_SPAN: 480,
  PHONE_TICKS: 900, PHONE_P: 0.1,
  DENSITY: 0.178,             // births per 20 s window per sqrt(metres of footpath x busy weight) in a cell: today's desktop High
                              // (~73 people within 100 m of you anywhere in the centre - tools/test_walkers.mjs); the square root keeps
                              // the Mall from swamping and the parks from emptying, as peds.js's crowd caps do
  MAX_BIRTHS: 200,            // j < 200 (200-255: kept for seats and bus-stop births)
  NEAR: 35,                   // m: a phone draws everyone this close, and a ranked subset beyond
  SPEED_MAX_CM: 160, LAT_MAX_CM: 700,
});
/** the room's clock in hours since the world's epoch at world tick t (src/sim/clock.js: game days of CYCLE_S real seconds;
 *  whole days counted, the hour of the day as the room's sky has it) - the same on every screen, unlike a save's day count */
export function worldHours(t) {
  const secs = WORLD_EPOCH_MS / 1000 + t / WALK.HZ;
  return Math.floor(secs / CYCLE_S) * 24 + minuteAt(secs) / 60;
}
export const WALKER_STATE = Object.freeze({ walk: 0, wait: 1, dwell: 2, sit: 3 });
const LIFE_MAX = WALK.LIFE_MIN + WALK.LIFE_SPAN, SKIP_PAD = 20;
const OPEN_BAD = new Set([0, 1, 2, 6, 8, 10]);   // (void, water, road, building, busway, lagoon: no room to walk there)

/** busy weight x 100 of the ground at (x, z) (peds.js _spawnW: the Mall and the plazas busier per metre of their line) */
export function busyAt(W, x, z) {
  const c = W.surfaceAt(x, z);
  return c === 12 ? 300 : c === 4 ? 150 : c === 3 || c === 7 ? 35 : c === 11 ? 25 : 15;
}

/** King George Square's solid things where its footway lines run: the planters, plinths, seats, the beer garden, the deck (tools/blocks/king_george_square). The crowd keeps out on every device:
 *  they go in as water, as its fountain's basin did, because the room's world has no block colliders. -> a test */
// the city trains' tracks at street level and the stations' pits (2026-11-08: "I see people walking in it"): nobody's footway
// runs within RAIL_KEEP_R of one (tools/rail/build_rail_room.mjs makes the list). Integer centimetres and squares: no engine's maths
let keepGrid = null;
const KEEP_CELL = 6400;
function keepCells() {
  if (keepGrid) return keepGrid;
  keepGrid = new Map();
  for (let i = 0; i < RAIL_KEEP.length; i += 4) {
    const x0 = Math.min(RAIL_KEEP[i], RAIL_KEEP[i + 2]) - RAIL_KEEP_R, x1 = Math.max(RAIL_KEEP[i], RAIL_KEEP[i + 2]) + RAIL_KEEP_R;
    const z0 = Math.min(RAIL_KEEP[i + 1], RAIL_KEEP[i + 3]) - RAIL_KEEP_R, z1 = Math.max(RAIL_KEEP[i + 1], RAIL_KEEP[i + 3]) + RAIL_KEEP_R;
    for (let a = Math.floor(x0 / KEEP_CELL); a <= Math.floor(x1 / KEEP_CELL); a++) for (let b = Math.floor(z0 / KEEP_CELL); b <= Math.floor(z1 / KEEP_CELL); b++) {
      const k = a * 100003 + b; let l = keepGrid.get(k); if (!l) keepGrid.set(k, l = []); l.push(i);
    }
  }
  return keepGrid;
}
/** (x, z in metres) within RAIL_KEEP_R of a track at street level, or in a station's pit */
export function onRailKeep(x, z) {
  for (const P of RAIL_KEEP_PITS) { const dx = x - P[0], dz = z - P[1], s = dx * P[2] + dz * P[3], t = dx * P[4] + dz * P[5]; if (s >= P[6] && s <= P[7] && t >= P[8] && t <= P[9]) return true; }
  const cx = Math.round(x * 100), cz = Math.round(z * 100), l = keepCells().get(Math.floor(cx / KEEP_CELL) * 100003 + Math.floor(cz / KEEP_CELL));
  if (!l) return false;
  for (const i of l) {
    const ax = RAIL_KEEP[i], az = RAIL_KEEP[i + 1], dx = RAIL_KEEP[i + 2] - ax, dz = RAIL_KEEP[i + 3] - az, L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((cx - ax) * dx + (cz - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - cx, ez = az + dz * t - cz;
    if (ex * ex + ez * ez <= RAIL_KEEP_R * RAIL_KEEP_R) return true;
  }
  return false;
}
const noWalk = (x, z) => {
  const L = KGS.noWalk;
  for (let i = 0; i < L.length; i++) { const r = L[i], dx = x - r.cx, dz = z - r.cz; if (Math.abs(dx * r.ux + dz * r.uz) <= r.hu && Math.abs(-dx * r.uz + dz * r.ux) <= r.hv) return true; }
  return false;
};
/** the same in W's water list, for a browser's world and the room's alike (the name stays the fountain's: server/security.mjs doesn't count it as water to swim in) */
export function addKgsWater(W) {
  if (!W.addWater || W._kgsWater) return; W._kgsWater = 1;
  const x0 = Math.min(...KGS.noWalk.map(r => r.cx)) - 12, x1 = Math.max(...KGS.noWalk.map(r => r.cx)) + 12, z0 = Math.min(...KGS.noWalk.map(r => r.cz)) - 12, z1 = Math.max(...KGS.noWalk.map(r => r.cz)) + 12;
  W.addWater('King George Square fountain', noWalk, [x0, z0, x1, z1]);
}

/** a world with no decor (the room's pack world: server/people.mjs) gets the water decor gives a browser's - King George
 *  Square's solids and the Streets Beach lagoon (the pack's patch) - before its footway graph is built, so the graph
 *  is built as a phone's is. lagoon: { test(x, z), ring } (server/world.mjs: A.inLagoonRing and the pack's patch). */
export function addWalkWater(W, lagoon = null) {
  addKgsWater(W);
  if (lagoon && lagoon.ring && W.addWater) {
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of lagoon.ring) { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], z); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], z); }
    W.addWater('Streets Beach lagoon', lagoon.test, bb);
  }
}

/**
 * The walk graph from a footway graph (RN.pedNet: src/osm/roadnet.js buildPedNet) and the raster. Only data the same on
 * every device goes in: W's raster (identical for d40 / d70 / d100 and the room's pack: tools/test_walkers.mjs), the
 * water tests, the junctions' walk lights.
 * -> { n, m, nx, nz (Int32 cm), ea, eb, elen (cm), ej (junction, -1 none), eg, ebusy, eroomL, eroomR (dm), adj0, adjE,
 *      cells: Map cell -> { nodes: Int32Array, cum: Uint32Array, lambda }, fp, stats }
 */
export function walkGraph(W, net) {
  const it = walkGraphSteps(W, net);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}
/** the same, a slice at a time (the game builds it over frames: src/multiplayer/walkers.js): yields every few hundred
 *  edges or nodes; the generator's return value is the graph */
export function* walkGraphSteps(W, net) {
  const N0 = net.nodes, E0 = net.edges;
  const iw = typeof W.isWater === 'function' ? W.isWater : null, ow = typeof W.openWater === 'function' ? W.openWater : null;
  const wet = (x, z) => (iw && iw(x, z)) || (ow && ow(x, z)) || noWalk(x, z) || onRailKeep(x, z);
  const S = { indoor: 0, water: 0, plainCross: 0, longCross: 0, road: 0, small: 0 };
  // 1. the edges people may walk, as centimetre end points
  const keep = [];
  for (let i = 0; i < E0.length; i++) {
    if ((i & 63) === 63) yield 1;     // (a slice a frame on a phone: 256 nodes made 35-50 ms slices at 4x throttle - the review, 2026-10-29)
    const e = E0[i];
    if (!e || e.dead) continue;
    const A = N0[e.a], B = N0[e.b];
    const ax = Math.round(A.x * 100), az = Math.round(A.z * 100), bx = Math.round(B.x * 100), bz = Math.round(B.z * 100);
    if (ax === bx && az === bz) continue;
    const cr = e.cross;
    if (cr && !(cr.sig && cr.j >= 0)) { S.plainCross++; continue; }       // (phase 1: only where a walk light stops the room's cars)
    const L = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)) / 100, n = Math.max(2, Math.ceil(L / 0.25));
    if (cr && L > 40) { S.longCross++; continue; }                         // (no street is that wide: a way mapped oddly)
    let bad = 0;
    for (let k = 0; k <= n && !bad; k++) {
      const x = (ax + (bx - ax) * k / n) / 100, z = (az + (bz - az) * k / n) / 100;
      if (wet(x, z)) bad = 1;
      else if (!cr) { const c = W.surfaceAt(x, z); if (c === 6) bad = 2; else if ((c === 2 || c === 8) && k > 0 && k < n) bad = 3; }   // (an end may be at the kerb)
    }
    if (bad === 1) { S.water++; continue; }
    if (bad === 2) { S.indoor++; continue; }
    if (bad === 3) { S.road++; continue; }
    keep.push([ax, az, bx, bz, cr ? cr.j : -1, cr ? cr.g | 0 : 0]);
  }
  // (a footpath that ends in the road anywhere but at a crossing's kerb: a way snapped short - nobody walks through it)
  {
    const kerb = new Set(), key = (x, z) => x + ',' + z;
    for (const k of keep) if (k[4] >= 0) { kerb.add(key(k[0], k[1])); kerb.add(key(k[2], k[3])); }
    const inRoad = (x, z) => { const c = W.surfaceAt(x / 100, z / 100); return c === 2 || c === 8; };
    for (let i = keep.length - 1; i >= 0; i--) {
      const k = keep[i];
      if (k[4] < 0 && ((inRoad(k[0], k[1]) && !kerb.has(key(k[0], k[1]))) || (inRoad(k[2], k[3]) && !kerb.has(key(k[2], k[3]))))) { keep.splice(i, 1); S.road++; }
    }
  }
  yield 1;
  // 2. canonical nodes (sorted by x then z, the same point once) and edges (sorted by ends, the same pair once)
  const pts = new Map();
  for (const k of keep) { pts.set(k[0] + ',' + k[1], [k[0], k[1]]); pts.set(k[2] + ',' + k[3], [k[2], k[3]]); }
  yield 1;
  const P = [...pts.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  yield 1;
  const idx = new Map(); P.forEach((p, i) => idx.set(p[0] + ',' + p[1], i));
  let ed = keep.map(k => { let a = idx.get(k[0] + ',' + k[1]), b = idx.get(k[2] + ',' + k[3]); if (a > b) { const t = a; a = b; b = t; } return [a, b, k[4], k[5]]; });
  yield 1;
  ed.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2] || p[3] - q[3]);
  yield 1;
  ed = ed.filter((e, i) => i === 0 || e[0] !== ed[i - 1][0] || e[1] !== ed[i - 1][1]);
  // 3. components: only those of 30 nodes or more (nobody born on a scrap of path)
  const par = new Int32Array(P.length); for (let i = 0; i < par.length; i++) par[i] = i;
  const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  for (const e of ed) { const a = find(e[0]), b = find(e[1]); if (a !== b) par[Math.max(a, b)] = Math.min(a, b); }
  const size = new Map(); for (let i = 0; i < P.length; i++) { const r = find(i); size.set(r, (size.get(r) || 0) + 1); }
  const live = new Int32Array(P.length).fill(-1); let n = 0;
  for (let i = 0; i < P.length; i++) if (size.get(find(i)) >= 30) live[i] = n++; else S.small++;
  ed = ed.filter(e => live[e[0]] >= 0);
  const m = ed.length;
  const G = { n, m, nx: new Int32Array(n), nz: new Int32Array(n), ea: new Uint32Array(m), eb: new Uint32Array(m), elen: new Uint32Array(m),
    ej: new Int16Array(m), eg: new Uint8Array(m), ebusy: new Uint16Array(m), eroomL: new Uint8Array(m), eroomR: new Uint8Array(m), ekA: new Uint16Array(m), ekB: new Uint16Array(m),
    adj0: new Uint32Array(n + 1), adjE: new Uint32Array(2 * m), portal: new Uint8Array(n), stay: new Uint8Array(n), xnode: new Uint8Array(n), inroad: new Uint8Array(n), nroom: new Uint8Array(n), cells: new Map(), fp: 0, stats: S };
  for (let i = 0; i < P.length; i++) if (live[i] >= 0) { G.nx[live[i]] = P[i][0]; G.nz[live[i]] = P[i][1]; }
  const deg = new Uint32Array(n);
  yield 1;
  for (let i = 0; i < m; i++) {
    if ((i & 1023) === 1023) yield 1;
    const a = live[ed[i][0]], b = live[ed[i][1]];
    G.ea[i] = a; G.eb[i] = b; G.ej[i] = ed[i][2]; G.eg[i] = ed[i][3];
    const dx = G.nx[b] - G.nx[a], dz = G.nz[b] - G.nz[a];
    G.elen[i] = Math.max(1, Math.round(Math.sqrt(dx * dx + dz * dz)));
    G.ebusy[i] = busyAt(W, (G.nx[a] + G.nx[b]) / 200, (G.nz[a] + G.nz[b]) / 200);
    deg[a]++; deg[b]++;
  }
  for (let i = 0; i < n; i++) G.adj0[i + 1] = G.adj0[i] + deg[i];
  const fill = G.adj0.slice(0, n);
  for (let i = 0; i < m; i++) { G.adjE[fill[G.ea[i]]++] = i; G.adjE[fill[G.eb[i]]++] = i; }   // (each node's edges in edge order)
  // 4. room either side of each edge (decimetres; for where a body is drawn across the footpath)
  const open = (x, z) => !OPEN_BAD.has(W.surfaceAt(x, z)) && !wet(x, z);
  for (let i = 0; i < m; i++) {
    if ((i & 15) === 15) yield 2;
    const ax = G.nx[G.ea[i]] / 100, az = G.nz[G.ea[i]] / 100, bx = G.nx[G.eb[i]] / 100, bz = G.nz[G.eb[i]] / 100;
    const L = G.elen[i] / 100, ux = (bx - ax) / L, uz = (bz - az) / L, lx = uz, lz = -ux;
    const mc = W.surfaceAt((ax + bx) / 2, (az + bz) / 2), max = mc === 12 || mc === 4 ? 6 : 1.5;
    for (const s of [1, -1]) {
      let room = 0;
      for (let off = 0.5; off <= max + 1e-9; off += 0.5) {
        let ok = true;
        const o = off + 0.25;   // (a quarter metre clear of the edge of the footpath)
        for (let q = 1, nq = Math.max(4, Math.ceil(L * 2)); q < nq && ok; q++) { const t = q / nq; if (!open(ax + (bx - ax) * t + lx * o * s, az + (bz - az) * t + lz * o * s)) ok = false; }
        if (!ok) break;
        room = off;
      }
      (s > 0 ? G.eroomL : G.eroomR)[i] = Math.round(room * 10);
    }
  }
  // 5. doorways (a node with a building within 1.5 m) and each cell's births: its nodes weighted by the footpath
  //    beside them (x3 at a doorway), lambda from the cell's footpath x busy weight
  const nodeW = new Float64Array(n);
  for (let i = 0; i < m; i++) { const w = G.elen[i] * G.ebusy[i]; nodeW[G.ea[i]] += w; nodeW[G.eb[i]] += w; }
  const byCell = new Map();
  for (let i = 0; i < n; i++) {
    if ((i & 511) === 511) yield 3;
    const x = G.nx[i] / 100, z = G.nz[i] / 100;
    for (let k = 0; k < 8 && !G.portal[i]; k++) { const dx = [1, 0.7, 0, -0.7, -1, -0.7, 0, 0.7][k], dz = [0, 0.7, 1, 0.7, 0, -0.7, -1, -0.7][k]; if (W.surfaceAt(x + dx * 1.5, z + dz * 1.5) === 6 || W.surfaceAt(x + dx * 0.9, z + dz * 0.9) === 6) G.portal[i] = 1; }
    if (G.adj0[i + 1] === G.adj0[i]) continue;
    let xa = false; for (let q = G.adj0[i]; q < G.adj0[i + 1]; q++) if (G.ej[G.adjE[q]] >= 0) xa = true;
    const sc = W.surfaceAt(x, z);
    if (xa || sc === 2 || sc === 8) continue;                    // (nobody is born at the kerb of a crossing, or in the road)
    const c = cellOf(x, z);
    let L = byCell.get(c); if (!L) byCell.set(c, L = { nodes: [], w: [], sum: 0 });
    const wi = Math.floor(nodeW[i] / 2000) * (G.portal[i] ? 3 : 1) + 1;   // (an integer: the same on every engine)
    L.nodes.push(i); L.w.push(wi); L.sum += nodeW[i];
  }
  // (each cell a dense index too, in cell order: a walker's id carries it in 12 bits - the kernel's cell ids are u16)
  G.cellIds = new Uint16Array(byCell.size); G.denseOf = new Int16Array(65536).fill(-1); G.cellv = [];
  let ci = 0;
  for (const [c, L] of [...byCell].sort((a, b) => a[0] - b[0])) {
    G.cellIds[ci] = c; G.denseOf[c] = ci++;
    const cum = new Uint32Array(L.w.length); let s = 0; for (let k = 0; k < L.w.length; k++) { s += L.w[k]; cum[k] = s; }
    // (half of each edge's weight went to each end: sum / 2 is the cell's footpath x busy, in cm x busy100)
    G.cellv.push({ cell: c, nodes: Int32Array.from(L.nodes), cum, lambda: WALK.DENSITY * Math.sqrt(L.sum / 2 / 10000) });
    G.cells.set(c, G.cellv[G.cellv.length - 1]);   // (sqrt: correctly rounded everywhere)
  }
  // 6. where someone may stop for a while (a dwell): open footpath a metre round, not at the end of a crossing (the kerb
  //    is the road's); and on each edge, how far back from either end the footpath starts (cm; 0xffff: none within 4 m) -
  //    where they wait for the walk light
  for (let i = 0; i < n; i++) {
    if ((i & 63) === 63) yield 5;     // (the open() rings: the heaviest stage, 64 nodes a slice)
    let cross = false; for (let q = G.adj0[i]; q < G.adj0[i + 1]; q++) if (G.ej[G.adjE[q]] >= 0) cross = true;
    const x = G.nx[i] / 100, z = G.nz[i] / 100;
    let room = open(x, z);
    for (let k = 0; k < 16 && room; k += 2) { if (!open(x + DIR16_C[k], z + DIR16_S[k])) room = false; }
    const c = W.surfaceAt(x, z);
    G.stay[i] = !cross && room ? 1 : 0; G.xnode[i] = cross ? 1 : 0; G.inroad[i] = c === 2 || c === 8 ? 1 : 0;
    // (how far off the node someone may be, all round it - where one leg's lateral meets the next's)
    let nr = 0;
    if (open(x, z)) for (let r = 0.25; r <= 6 + 1e-9; r += 0.25) { let all = true; for (let k = 0; k < 16 && all; k++) { if (!open(x + DIR16_C[k] * (r + 0.25), z + DIR16_S[k] * (r + 0.25))) all = false; } if (!all) break; nr = r; }
    G.nroom[i] = Math.round(nr * 10);
  }
  for (let i = 0; i < m; i++) {
    if ((i & 511) === 511) yield 4;
    const L = G.elen[i];
    for (const end of [0, 1]) {
      const a = end ? G.eb[i] : G.ea[i], b = end ? G.ea[i] : G.eb[i], ax = G.nx[a], az = G.nz[a], bx = G.nx[b], bz = G.nz[b];
      let k = 0xffff;
      for (let d = 0; d <= Math.min(L, 400); d += 25) { const t = d / L; if (open((ax + (bx - ax) * t) / 100, (az + (bz - az) * t) / 100)) { k = d; break; } }
      (end ? G.ekB : G.ekA)[i] = k;
    }
  }
  G.fp = fingerprint(G.nx, G.nz, G.ea, G.eb, G.elen, G.ej, G.eg, G.ebusy, G.eroomL, G.eroomR, G.ekA, G.ekB, G.portal, G.stay, G.xnode, G.inroad, G.nroom, G.cellIds);
  G.bytes = [G.nx, G.nz, G.ea, G.eb, G.elen, G.ej, G.eg, G.ebusy, G.eroomL, G.eroomR, G.adj0, G.adjE, G.ekA, G.ekB, G.portal, G.stay, G.xnode, G.inroad, G.nroom].reduce((s, a) => s + a.byteLength, 0);
  return G;
}

/** a bench's sitter (B3's lunch thefts, B2's moments): seat s in window k is taken when hash01(seed, seat, s, k) < p;
 *  they sit from a hashed tick in the window for 10-20 s... -> { id, from, to } | null (not sitting at `tick`) */
export function seatOccupant(seed, s, tick, p = 0.35) {
  const k = Math.floor(tick / WALK.WINDOW);
  for (let kk = k; kk >= k - 1; kk--) {   // (a sitter of the window before may still be there)
    if (hash01(seed, DOMAIN.seat, s, kk) >= p) continue;
    const h = hash32(seed, DOMAIN.seat, s, kk, 1), from = kk * WALK.WINDOW + (h % 300), to = from + 300 + ((h >>> 9) % 600);
    if (tick >= from && tick < to) return { id: (0xF0000000 | ((s & 0xffff) << 12) | (kk & 0xfff)) >>> 0, from, to };
  }
  return null;
}

/** the parts of a walker id */
export const idCell = id => id >>> 20, idWindow = id => (id >>> 8) & 4095, idSlot = id => id & 255;

/**
 * The schedule. graph: walkGraph(...); seed: the room's; walkState(j, g, seconds): the walk lights (RN.walkState).
 */
export function createWalkers({ graph: G, seed, walkState }) {
  seed >>>= 0;
  const cache = new Map();          // window * 4096 + cell -> { list: [walker], used }
  const pool = [], listPool = [];
  let calls = 0;
  const stats = { expanded: 0, evaluated: 0, skipped: 0, rebirths: 0, legs: 0 };
  const cellSet = new Uint8Array(65536), cellList = [], cellD = new Float64Array(1024), _cc = { x: 0, z: 0 };

  function nextGreen(j, g, T) {
    if (walkState(j, g, T / WALK.HZ) === 'G') return T;
    for (let s = 15; s <= 1290; s += 15) {
      if (walkState(j, g, (T + s) / WALK.HZ) !== 'G') continue;
      while (s > 0 && walkState(j, g, (T + s - 1) / WALK.HZ) === 'G') s--;
      return T + s;
    }
    return T;                       // (no walk phase found: a junction without one - go)
  }
  function make() { return pool.pop() || { id: 0, t0: 0, end: 0, speed: 0, n0: 0, bx: 0, bz: 0, spread: 0, rank: 0,
    i: 0, node: 0, prev: -1, pedge: -1, go: 0, A: 0, Wt: 0, Dend: 0, edge: -1, to: 0, B: 0, sx: 0, sz: 0, ox: 0, oz: 0, ex: 0, ez: 0, lat: 0,
    x: 0, z: 0, heading: 0, state: 0, alpha: 0, phone: false, skipFrom: -1, skipUntil: -1, qx: 0, qz: 0, qr: 0 }; }
  /** walker j of cell c's window k (its fixed draws) into w; false if there is no such birth */
  function born(w, c, k, j) {
    const C = G.cellv[c]; if (!C) return false;   // (c: the cell's dense index)
    const id = ((c << 20) | ((k & 4095) << 8) | j) >>> 0;
    const h0 = hash32(seed, DOMAIN.born, id, k, 1), h1 = hash32(seed, DOMAIN.born, id, k, 2), h2 = hash32(seed, DOMAIN.born, id, k, 3);
    const tot = C.cum[C.cum.length - 1], u = h0 % tot;
    let lo = 0, hi = C.cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (C.cum[mid] <= u) lo = mid + 1; else hi = mid; }
    w.id = id; w.n0 = C.nodes[lo]; w.bx = G.nx[w.n0]; w.bz = G.nz[w.n0];
    w.t0 = k * WALK.WINDOW + (h1 % WALK.WINDOW);
    w.end = w.t0 + WALK.LIFE_MIN + (h2 % (WALK.LIFE_SPAN + 1));
    w.speed = WALK.SPEED_MIN + ((h1 >>> 12) % (WALK.SPEED_SPAN + 1));
    w.spread = hash01(seed, DOMAIN.route, id, 0xffff);
    w.rank = rankOf(seed, DOMAIN.born, id);
    rewind(w);
    return true;
  }
  function birthsOf(c, k) { const C = G.cellv[c]; if (!C) return 0; return Math.min(WALK.MAX_BIRTHS, Math.floor(C.lambda + hash01(seed, DOMAIN.born, c, k))); }
  // the cursor back to birth: leg 0 from the birth node
  function rewind(w) { w.i = 0; w.node = w.n0; w.prev = -1; w.pedge = -1; w.A = w.t0; w.sx = 0; w.sz = 0; w.skipFrom = -1; w.skipUntil = -1; plan(w); }
  // leg w.i from w.node (arrived at tick w.A): the dwell, the edge, the wait for the light, the walk
  function plan(w) {
    stats.legs++;
    const node = w.node, a0 = G.adj0[node], a1 = G.adj0[node + 1], id = w.id;
    let D = 0;
    if (w.i > 0 && G.stay[node]) { const hd = hash32(seed, DOMAIN.route, id, w.i, 1); if (hd / 4294967296 < WALK.DWELL_P) D = WALK.DWELL_MIN + ((hd >>> 8) % (WALK.DWELL_SPAN + 1)); }
    w.Dend = w.A + D;
    // the next edge: never back the way they came unless it's a dead end; straight on (x3) over a turn; inside the leash
    let pass = 0, sum = 0;
    for (; pass < 3; pass++) { sum = 0; for (let q = a0; q < a1; q++) sum += weight(w, pass, G.adjE[q], node); if (sum > 0) break; }
    let pick = G.adjE[a0];
    if (sum > 0) {
      let u = hash32(seed, DOMAIN.route, id, w.i, 0) % sum;
      for (let q = a0; q < a1; q++) { const wt = weight(w, pass, G.adjE[q], node); if (u < wt) { pick = G.adjE[q]; break; } u -= wt; }
    }
    w.edge = pick; w.to = G.ea[pick] === node ? G.eb[pick] : G.ea[pick];
    // (on a crossing already - its next piece, the same light: straight on, no stopping in the road for it)
    const onIt = w.pedge >= 0 && G.ej[w.pedge] >= 0 && G.ej[w.pedge] === G.ej[pick] && G.eg[w.pedge] === G.eg[pick];
    w.Wt = G.ej[pick] >= 0 && !onIt ? nextGreen(G.ej[pick], G.eg[pick], w.Dend) : w.Dend;
    w.go = onIt ? w.go : w.Wt;                       // (the tick they stepped off the kerb onto this crossing)
    w.B = w.Wt + Math.max(1, Math.ceil(G.elen[pick] * WALK.HZ / w.speed));
    // where across the footpath they walk this leg (cm, left of the way they go): their own lane on a wide space
    const fwd = G.ea[pick] === node, rl = (fwd ? G.eroomL[pick] : G.eroomR[pick]) * 10, rr = (fwd ? G.eroomR[pick] : G.eroomL[pick]) * 10;
    let lat;
    if (G.ej[pick] >= 0) lat = 0;                 // (on the crossing's line: an island at its end is only as wide as the ramp)
    else if (G.xnode[w.to]) lat = 0;                // (to the kerb of a crossing: on the footpath's line, where the kerb ramp is)
    else if (rl >= 250 && rr >= 250) lat = -rr * 0.85 + (rl + rr) * 0.85 * (0.15 + 0.75 * w.spread);
    else lat = Math.min(rl * 0.9, 20 + 50 * w.spread);
    const nx = G.nx[node], nz = G.nz[node], L = G.elen[pick], ux = (G.nx[w.to] - nx) / L, uz = (G.nz[w.to] - nz) / L;
    w.ox = uz * lat; w.oz = -ux * lat; w.lat = lat;
    // (at the far node no further off it than it has room all round: the next leg starts from there)
    const rn = G.nroom[w.to] * 10, k = Math.abs(lat) > rn ? rn / Math.abs(lat) : 1;
    w.ex = w.ox * k; w.ez = w.oz * k;
  }
  // pass 0: no U-turn (but at a dead end), inside the leash; pass 1: the leash let go; pass 2: anything
  function weight(w, pass, e, node) {
    const o = G.ea[e] === node ? G.eb[e] : G.ea[e], deg = G.adj0[node + 1] - G.adj0[node];
    if (o === w.prev && deg > 1 && pass < 2) return 0;
    // (in the road between two crossings with different lights - a refuge the raster calls road: on across the one they
    //  are on, or back - never stopping there for the other light)
    if (G.inroad[node] && G.ej[e] >= 0 && w.pedge >= 0 && G.ej[w.pedge] >= 0 && (G.ej[e] !== G.ej[w.pedge] || G.eg[e] !== G.eg[w.pedge])) return 0;
    const nx = G.nx[node], nz = G.nz[node], ox = G.nx[o], oz = G.nz[o];
    if (pass === 0) {
      const dO = (ox - w.bx) * (ox - w.bx) + (oz - w.bz) * (oz - w.bz), dH = (nx - w.bx) * (nx - w.bx) + (nz - w.bz) * (nz - w.bz);
      if (dO > WALK.LEASH_CM * WALK.LEASH_CM && dO > dH) return 0;
    }
    if (w.prev < 0) return 1;
    return (nx - G.nx[w.prev]) * (ox - nx) + (nz - G.nz[w.prev]) * (oz - nz) > 0 ? 3 : 1;   // (straight on or a turn: exact on integers)
  }
  // the cursor on to the leg that holds tick t (forward only; a clock gone back: from birth again)
  function advance(w, t) {
    if (t < w.A) { stats.rebirths++; rewind(w); }
    while (t >= w.B && w.i < 4000) {
      w.sx = w.ex; w.sz = w.ez;
      w.prev = w.node; w.node = w.to; w.A = w.B; w.i++; w.pedge = w.edge;
      plan(w);
    }
  }
  /** walker w at tick t (alive): x, z (m), heading, state, alpha, phone */
  function evaluate(w, t) {
    stats.evaluated++;
    advance(w, t);
    const a = w.node, b = w.to, ax = G.nx[a], az = G.nz[a];
    if (t < w.Wt) {                 // standing at the node: dwelling, or waiting for the walk light
      w.x = (ax + w.sx) / 100; w.z = (az + w.sz) / 100;
      if (t >= w.Dend && w.prev >= 0 && G.ej[w.edge] >= 0 && !(w.pedge >= 0 && G.ej[w.pedge] >= 0)) {   // (waiting for the walk light: back on the footpath they came along, off the kerb - from a crossing, where it left them: an island)
        let pe = -1; for (let q = G.adj0[a]; q < G.adj0[a + 1]; q++) { const e = G.adjE[q]; if ((G.ea[e] === a && G.eb[e] === w.prev) || (G.eb[e] === a && G.ea[e] === w.prev)) { pe = e; break; } }
        const kb = pe < 0 ? 0xffff : G.ea[pe] === a ? G.ekA[pe] : G.ekB[pe];
        if (kb !== 0xffff) { const px = G.nx[w.prev], pz = G.nz[w.prev], f = Math.min(1, (kb + 40) / G.elen[pe]); w.x += (px - ax) * f / 100; w.z += (pz - az) * f / 100; }
      }
      w.state = t < w.Dend ? WALKER_STATE.dwell : WALKER_STATE.wait;
      w.heading = Math.atan2(G.nx[b] - ax, G.nz[b] - az);
    } else {
      // (across the footpath: from where the last leg left them to this leg's lane over the first metre and a half,
      //  and on to what the next node has room for over the last)
      const f = (t - w.Wt) / (w.B - w.Wt), L = G.elen[w.edge], d = f * L, e = Math.min(150, L / 3);
      let ox, oz;
      if (d < e) { const k = d / e; ox = w.sx + (w.ox - w.sx) * k; oz = w.sz + (w.oz - w.sz) * k; }
      else if (d > L - e) { const k = (d - (L - e)) / e; ox = w.ox + (w.ex - w.ox) * k; oz = w.oz + (w.ez - w.oz) * k; }
      else { ox = w.ox; oz = w.oz; }
      w.x = (ax + (G.nx[b] - ax) * f + ox) / 100; w.z = (az + (G.nz[b] - az) * f + oz) / 100;
      w.state = WALKER_STATE.walk;
      w.heading = Math.atan2(G.nx[b] - ax, G.nz[b] - az);
    }
    w.alpha = Math.min(1, (t - w.t0) / WALK.FADE, (w.end - t) / WALK.FADE);
    w.phone = hash01(seed, DOMAIN.phone, w.id, Math.floor(t / WALK.PHONE_TICKS)) < WALK.PHONE_P;
    return w;
  }
  function entry(c, k) {
    const key = k * 4096 + c;
    let E = cache.get(key);
    if (E) return E;
    E = { list: listPool.pop() || [], used: calls, k, c };
    const n = birthsOf(c, k);
    for (let j = 0; j < n; j++) { const w = make(); if (born(w, c, k, j)) E.list.push(w); else pool.push(w); }
    cache.set(key, E); stats.expanded++;
    return E;
  }
  function release(key, E) { for (const w of E.list) pool.push(w); E.list.length = 0; listPool.push(E.list); cache.delete(key); }
  /**
   * The walkers within r m of (x, z) at world tick `tick`, appended to `out` (cleared first): the walker objects
   * themselves (read only - x, z, heading, state, alpha, phone, rank, id). opts.maxExpand: new cells this call (default
   * all); opts.fraction / opts.near: a phone's ranked subset (everyone within near m, beyond that rank < fraction).
   * -> number of cells still waiting to be expanded
   */
  function near(x, z, r, tick, out, opts = null) {
    calls++;
    out.length = 0;
    const maxExpand = opts && opts.maxExpand != null ? opts.maxExpand : Infinity, frac = opts && opts.fraction != null ? opts.fraction : 1, nr = opts && opts.near != null ? opts.near : WALK.NEAR;
    const R = r + WALK.LEASH_CM / 100 + CELL, kLo = Math.floor((tick - LIFE_MAX) / WALK.WINDOW), kHi = Math.floor(tick / WALK.WINDOW);
    // the cells whose people can reach the circle
    cellList.length = 0;
    for (let gx = x - R; gx <= x + R + CELL; gx += CELL / 2) for (let gz = z - R; gz <= z + R + CELL; gz += CELL / 2) {
      const c = cellOf(Math.min(gx, x + R), Math.min(gz, z + R));
      if (!cellSet[c]) { cellSet[c] = 1; cellList.push(c); }
    }
    // nearest cells first (insertion sort on their centres' distance: a short list, no allocation), so a capped call
    // fills in round you first
    for (let i = 0; i < cellList.length; i++) { const c = cellList[i]; cellCentre(c, _cc); cellD[i] = (_cc.x - x) * (_cc.x - x) + (_cc.z - z) * (_cc.z - z); }
    for (let i = 1; i < cellList.length; i++) {
      const c = cellList[i], d = cellD[i]; let j = i - 1;
      while (j >= 0 && cellD[j] > d) { cellList[j + 1] = cellList[j]; cellD[j + 1] = cellD[j]; j--; }
      cellList[j + 1] = c; cellD[j + 1] = d;
    }
    let pending = 0, expanded = 0;
    // (a walker's footpath line moves at most vmax m a tick, and its body is at most LAT_MAX off that line: one more than
    //  SKIP_PAD + 2 x LAT_MAX past the circle can't be inside it for (d - those) / vmax ticks - for any circle inside the
    //  padded one it was worked out for)
    const r2 = r * r, nr2 = nr * nr, vmax = WALK.SPEED_MAX_CM / 100 / WALK.HZ, lat2 = 2 * WALK.LAT_MAX_CM / 100;
    for (const cc of cellList) {
      cellSet[cc] = 0;
      const c = G.denseOf[cc];
      if (c < 0) continue;
      let fresh = false;                // (a cell's windows are expanded together: opts.maxExpand counts cells)
      for (let k = kLo; k <= kHi; k++) {
        const key = k * 4096 + c;
        let E = cache.get(key);
        if (!E) { if (!fresh && expanded >= maxExpand) { pending++; continue; } E = entry(c, k); if (!fresh) { fresh = true; expanded++; } }
        E.used = calls;
        for (const w of E.list) {
          if (tick < w.t0 || tick >= w.end) continue;
          if (tick >= w.skipFrom && tick < w.skipUntil && Math.sqrt((x - w.qx) * (x - w.qx) + (z - w.qz) * (z - w.qz)) + r <= w.qr) { stats.skipped++; continue; }
          evaluate(w, tick);
          const dx = w.x - x, dz = w.z - z, d2 = dx * dx + dz * dz;
          if (d2 > r2) {
            const d = Math.sqrt(d2) - r - SKIP_PAD - lat2;
            if (d > 0) { w.skipFrom = tick; w.skipUntil = tick + Math.floor(d / vmax); w.qx = x; w.qz = z; w.qr = r + SKIP_PAD; }
            continue;
          }
          w.skipFrom = -1;
          if (frac < 1 && d2 > nr2 && w.rank >= frac) continue;
          out.push(w);
        }
      }
    }
    // let go of windows nobody can still be alive in, and cells not asked about for a while
    if ((calls & 31) === 0) for (const [key, E] of cache) if (E.k < kLo - 1 || E.k > kHi + 1 || calls - E.used > 64) release(key, E);
    out.sort(byId);
    return pending;
  }
  const byId = (a, b) => a.id - b.id;
  const one = make();
  /** walker `id` at tick t into out (or a scratch object) -> it, or null when there is no such walker alive then */
  function evalId(id, t, out = null) {
    const c = id >>> 20, k = (id >>> 8) & 4095, j = id & 255;
    const kk = Math.floor(t / WALK.WINDOW), kFull = kk - ((kk - k) & 4095);   // (the window: the newest one with these low 12 bits)
    if (j >= birthsOf(c, kFull)) return null;
    const w = one;
    if (!born(w, c, kFull, j)) return null;
    if (t < w.t0 || t >= w.end) return null;
    evaluate(w, t);
    if (!out) return w;
    out.id = w.id; out.x = w.x; out.z = w.z; out.heading = w.heading; out.state = w.state; out.alpha = w.alpha; out.phone = w.phone; out.rank = w.rank; out.t0 = w.t0; out.end = w.end; out.edge = w.edge; out.i = w.i;
    return out;
  }
  /** walker w (one near() returned, still alive at tick t) evaluated at t - its own cursor, forward only: the place of a
   *  displayed frame with no step since the last near() (src/multiplayer/walkers.js present) -> w, or null past its life */
  function at(w, t) {
    if (!w || !(t >= w.t0) || t >= w.end) return null;
    return evaluate(w, t);
  }
  return { near, evalId, at, stats, seed, graph: G, get cached() { let n = 0; for (const E of cache.values()) n += E.list.length; return n; }, clear() { for (const [key, E] of cache) release(key, E); } };
}
