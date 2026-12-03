// The shared wild world (builder B3, 2026-10-29; docs/online/SHARED_WORLD.md 4.2-4.3): pure, no three.js, no device.
// Online, everything here is a pure function of (the room's seed, the world tick, the map data W, the room's event log),
// so two screens side by side see the same birds in the same places doing the same thing. Solo never uses it.
//
//   buildWildPlan(W, seed) -> the canonical bird habitat (the same on a phone, a desktop and in the room): magpies (the
//       nesting pairs' mates and lawn birds), crows by the plaza bins, currawongs under park trees, gulls along South
//       Bank's water, bin chickens in mobs (colonies) at the BBQs, bins, benches and named squares - at the DESKTOP
//       density (a phone draws a ranked subset: rankOf). Built only from W's data (the raster, bins, benches, BBQs, the
//       OSM trees an iPhone also plants), never the collision world, the decor or the bake tier. Fingerprinted (plan.fp).
//   createBirdSched(plan) -> { at(i, tick, out), flush(ev), unflush(key), near(x, z, r, out), episodeOf(i, tick) }
//       Each bird lives in 6 s beats (BEAT = 180 ticks), grouped into segments of 2-3 beats by species. A segment's target
//       (one of the bird's ground spots, or a perch in a tree) comes from hash(seed, bird, segment); the bird walks there
//       (or flies, when it is far or up a tree) at the start of the segment and forages / perches there for the rest.
//       Decisions are integer ticks and hashes; positions are + - * / and sqrt only (never sin / cos / atan2 / hypot).
//   FLUSH (the WILD event, op 1): every bird of the group flies, from where the schedule had it at the event's tick, to a
//       perch chosen by hash(seed, bird, tick) (or the ground spot furthest from the flusher when it has no tree), stays
//       20-40 s, and flies back to where the schedule has it at the next beat boundary; from then the schedule again.
//       A flush that falls inside a bird's current flush is ignored for it, so the outcome is the same whatever order
//       the events arrive in.
import { hash32, hash01, rngOf, DOMAIN, cellOf, fingerprint } from './worldseed.js';
import { standOk, HAB } from '../wildlife/habitat.js';

export const TICKS = 30;
export const BEAT = 180;                       // ticks: a bird's macro step (6 s)
export const WS = Object.freeze({
  NS: 6, NP: 3,                                // ground spots and perches a bird knows
  perchR: 35,                                  // m: the trees a bird perches in are within this of home
  stay: [600, 1200],                           // ticks: how long a flushed bird stays up (20-40 s)
  retMax: 150,                                 // ticks: the longest flight back after a flush (5 s)
  near: 35, phoneFraction: 0.55,               // the near ring (everyone draws everything) / a phone's share beyond it
  flushR: 30,                                  // m: the room's reach rule for a FLUSH (server/wild.mjs)
  flushGap: 8 * TICKS,                         // ticks: one flush per group per 8 s (the room's rule)
});
export const SPECIES = Object.freeze(['magpie', 'crow', 'currawong', 'ibis', 'gull']);
export const SPECIES_ID = Object.freeze({ magpie: 0, crow: 1, currawong: 2, ibis: 3, gull: 4 });
// walk m/s, fly m/s, beats a segment, share of segments up a tree, home radius m, flush distance m (walking / running)
const SP = [
  { walk: 0.9, fly: 8.5, seg: 2, perch: 0.12, homeR: 12, flush: [2.2, 4.5] },
  { walk: 1.0, fly: 8.0, seg: 2, perch: 0.12, homeR: 14, flush: [2.6, 5] },
  { walk: 0.9, fly: 8.0, seg: 2, perch: 0.22, homeR: 12, flush: [2.6, 5] },
  { walk: 0.42, fly: 7.0, seg: 3, perch: 0.05, homeR: 5, flush: [2.0, 3.6] },
  { walk: 0.8, fly: 7.5, seg: 2, perch: 0, homeR: 10, flush: [2.4, 4.2] },
];
export const speciesInfo = s => SP[s];
/** what a bird is doing (the dump's state, the presenter's pose) */
export const ACT = Object.freeze({ perch: 0, forage: 1, walk: 2, fly: 3 });
export const ACT_NAME = Object.freeze(['perch', 'forage', 'walk', 'fly']);
/** the forager's little moves (cosmetic labels shared by both screens: the same bird pecks on both) */
export const SUB = Object.freeze(['look', 'peck', 'peck', 'preen', 'tilt', 'look', 'peck', 'bin']);
// hash purposes (the c argument of hash32 under DOMAIN.bird / DOMAIN.flush)
const K = Object.freeze({ phase: 1, kind: 2, perch: 3, spot: 4, delay: 5, sub: 6, yaw: 7, fdelay: 11, fdest: 12, fstay: 13 });

// ---------------------------------------------------------------- trig-free helpers (the same bits on every engine)
// 12 directions round the circle (cos / sin of i * 30 degrees, as literals: no Math.cos at load)
const DIR12 = [[1, 0], [0.8660254037844387, 0.5], [0.5, 0.8660254037844386], [0, 1], [-0.5, 0.8660254037844387], [-0.8660254037844387, 0.5],
  [-1, 0], [-0.8660254037844386, -0.5], [-0.5, -0.8660254037844387], [0, -1], [0.5, -0.8660254037844385], [0.8660254037844385, -0.5]];
const DIR8 = [[1, 0], [0.7071067811865476, 0.7071067811865476], [0, 1], [-0.7071067811865476, 0.7071067811865476], [-1, 0], [-0.7071067811865476, -0.7071067811865476], [0, -1], [0.7071067811865476, -0.7071067811865476]];
const d2 = (ax, az, bx, bz) => { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; };
const playOk = (W, x, z) => (W.playable ? W.playable(x, z) : W.inPlay(x, z));
/** share of grass / garden in a disc (36 samples on three rings, as habitat.js greenShare, without trig) */
function greenH(W, x, z, r) {
  let g = 0;
  for (const k of [0.35, 0.7, 1]) for (let i = 0; i < 12; i++) if (HAB.green.has(W.surfaceAt(x + DIR12[i][0] * r * k, z + DIR12[i][1] * r * k))) g++;
  return g / 36;
}
/** a stand-ok spot within r of (cx, cz) by rejection sampling on R (a stream), preferring green; or null */
function spotH(W, cx, cz, r, R, preferGreen = true, tries = 18) {
  let fb = null;
  for (let i = 0; i < tries; i++) {
    const dx = (R() * 2 - 1) * r, dz = (R() * 2 - 1) * r;
    if (dx * dx + dz * dz > r * r) continue;
    const x = cx + dx, z = cz + dz;
    if (!standOk(W, x, z)) continue;
    if (!preferGreen || HAB.green.has(W.surfaceAt(x, z))) return { x, z };
    fb = fb || { x, z };
  }
  return fb;
}
function pickSpread(cands, n, sep) {
  const out = [], s2 = sep * sep;
  // (stable sort: equal scores keep their (deterministic) candidate order)
  for (const c of cands.slice().sort((a, b) => b.score - a.score)) {
    if (out.length >= n) break;
    let ok = true;
    for (const o of out) if (d2(o.x, o.z, c.x, c.z) < s2) { ok = false; break; }
    if (ok) out.push(c);
  }
  return out;
}
// the decor's tree hash and kit.js's LCG (src/osm/decor.js plant): an iPhone plants an OSM tree when the first draw of
// its seeded stream is <= 0.6 - the perches use only those, so a phone never sees a bird sat on a tree it doesn't have
function decorHsh(v) {
  let h = 2166136261 >>> 0;
  const s = String(v);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h >>> 0;
}
export function phonePlantsTree(id) { const s = decorHsh(id) || 1; return ((s * 1664525 + 1013904223) >>> 0) / 4294967296 <= 0.6; }

// ---------------------------------------------------------------- the canonical habitat
const candCache = new WeakMap();   // W -> the seed-free candidates (trees, lawn, bins, gull shore, colony spots)
function candidates(W) {
  let C = candCache.get(W); if (C) return C;
  const R = rngOf(0x7111d, DOMAIN.bird, 0xca4d);   // (seed-free: the candidates are the map's, the picks the room's)
  const trees = [];
  for (const p of W.pointsOf('tree')) {
    if (!W.inPlay(p.x, p.z)) continue;
    const c = W.surfaceAt(p.x, p.z);
    if (c === 0 || c === 1 || c === 2 || c === 6 || c === 8 || c === 10 || W.isRoad(p.x, p.z) || W.isWater?.(p.x, p.z)) continue;
    if (!phonePlantsTree(p.id)) continue;
    trees.push({ x: p.x, z: p.z, id: p.id, park: W.areaAt?.(p.x, p.z)?.park ? W.areaAt(p.x, p.z).label : null });
  }
  const terr = [], lawn = [];
  for (const t of trees) {
    const g12 = greenH(W, t.x, t.z, 12);
    if (g12 >= HAB.terrGreen) terr.push({ x: t.x, z: t.z, park: t.park, g: g12 + (t.park ? 0.5 : 0) + (HAB.cityParks.test(t.park || '') ? 0.6 : 0) });
    const g10 = greenH(W, t.x, t.z, 10);
    if (g10 >= 0.5) { const s = spotH(W, t.x, t.z, 10, R); if (s) lawn.push({ x: s.x, z: s.z, g: g10 }); }
  }
  const bins = W.pointsOf('bin').filter(b => playOk(W, b.x, b.z) && !W.isRoad(b.x, b.z));
  const crowC = [];
  for (const b of bins) {
    const c = W.surfaceAt(b.x, b.z);
    if (!(c === 4 || c === 12 || c === 3) || !standOk(W, b.x, b.z)) continue;
    const s = spotH(W, b.x, b.z, 4, R, false); if (s) crowC.push({ x: s.x, z: s.z, g: c === 4 || c === 12 ? 1 : 0 });
  }
  // gulls: South Bank by the water - a 20 m pass finds South Bank's box, then a 5 m scan of it
  const bb = W.bbox || { x0: -2000, z0: -2000, x1: 2000, z1: 2000 };
  let sx0 = Infinity, sz0 = Infinity, sx1 = -Infinity, sz1 = -Infinity;
  for (let x = bb.x0; x < bb.x1; x += 20) for (let z = bb.z0; z < bb.z1; z += 20) if (W.inSouthBank?.(x, z)) { if (x < sx0) sx0 = x; if (x > sx1) sx1 = x; if (z < sz0) sz0 = z; if (z > sz1) sz1 = z; }
  const gullC = [];
  if (sx0 < Infinity) for (let x = sx0 - 20; x < sx1 + 20; x += 5) for (let z = sz0 - 20; z < sz1 + 20; z += 5) {
    if (!W.inSouthBank(x, z) || !standOk(W, x, z)) continue;
    let wet = false;
    for (let i = 0; i < 8 && !wet; i++) for (const d of [6, 12, 18]) if (W.isWater(x + DIR8[i][0] * d, z + DIR8[i][1] * d)) { wet = true; break; }
    if (wet) { const gx = x + (R() - 0.5) * 3, gz = z + (R() - 0.5) * 3; if (standOk(W, gx, gz)) gullC.push({ x: gx, z: gz }); }
  }
  // the bin chickens' colony spots (habitat.js planIbises at the desktop scale, from data only)
  const colC = [];
  const addC = (x, z, score, why) => { const s = standOk(W, x, z) ? { x, z } : spotH(W, x, z, 3, R, false, 6); if (s) colC.push({ x: s.x, z: s.z, base: score, why }); };
  for (const p of W.pointsOf('bbq')) addC(p.x, p.z, 2.2, 'bbq');
  for (const b of bins) {
    const c = W.surfaceAt(b.x, b.z), sb = !!W.inSouthBank?.(b.x, b.z);
    if (c === 4 || c === 12 || sb) addC(b.x, b.z, (c === 12 ? 2.3 : 1.2) + (sb ? 0.6 : 0), sb ? 'southbank' : c === 12 ? 'mall' : 'plaza');
  }
  const wetNear = (x, z) => { for (let i = 0; i < 8; i++) if (W.isWater?.(x + DIR8[i][0] * 14, z + DIR8[i][1] * 14)) return true; return false; };
  for (const p of W.pointsOf('bench')) {
    if (!playOk(W, p.x, p.z)) continue;
    const c = W.surfaceAt(p.x, p.z);
    if (c === 11 && wetNear(p.x, p.z)) addC(p.x, p.z, 1.1, 'river');
    else if (HAB.green.has(c) || greenH(W, p.x, p.z, 6) > 0.5) addC(p.x, p.z, 0.9, 'park');
  }
  for (const c of lawn.slice(0, 400)) colC.push({ x: c.x, z: c.z, base: 0.5, why: 'lawn' });
  for (const [name, n] of HAB.ibisPlaces) {
    const p = W.place?.(name); if (!p) continue;
    const mall = /Mall/.test(name) && W.inMall;
    for (let i = 0; i < n; i++) {
      let s = null;
      if (mall) for (let t = 0; t < 40 && !s; t++) { const x = p.x + (R() * 2 - 1) * 160, z = p.z + (R() * 2 - 1) * 30; if (W.inMall(x, z) && standOk(W, x, z)) s = { x, z }; }
      else s = spotH(W, p.x, p.z, 25, R, false, 24);
      if (s) colC.push({ x: s.x, z: s.z, base: 3, why: 'place' });
    }
  }
  // every canonical tree on a 40 m grid (perches)
  const tg = new Map(), tk = (i, j) => i * 65536 + j;
  for (const t of trees) { const k = tk(Math.floor(t.x / 40), Math.floor(t.z / 40)); let l = tg.get(k); if (!l) tg.set(k, l = []); l.push(t); }
  C = { trees, terr, lawn, crowC, gullC, colC, treeGrid: tg, tk };
  candCache.set(W, C);
  return C;
}

/** the canonical habitat for the room's seed -> plan (typed arrays; ids are the indices) */
export function buildWildPlan(W, seed) {
  seed >>>= 0;
  const C = candidates(W);
  const R = rngOf(seed, DOMAIN.bird, 0x91a2);
  const sc = list => list.map(c => ({ ...c, score: c.g + R() * 0.3 }));
  // magpie territories: at most two a park, eight, 150 m apart
  const perPark = new Map();
  const territories = pickSpread(sc(C.terr).map(c => ({ ...c, score: c.g + R() * 0.15 })), 64, HAB.territorySep).filter(t => {
    const k = (t.park || '').replace(/^.*, /, ''); const n = perPark.get(k) || 0; if (t.park && n >= 2) return false; perPark.set(k, n + 1); return true;
  }).slice(0, HAB.territories);
  const birds = [];      // { sp, x, z, group }
  let group = 0;
  for (const t of territories) { const s = spotH(W, t.x, t.z, 14, R); if (s) birds.push({ sp: 0, x: s.x, z: s.z, group: group++ }); }
  const far = (c, list, r) => { for (const t of list) if (d2(t.x, t.z, c.x, c.z) < r * r) return false; return true; };
  for (const s of pickSpread(sc(C.lawn).filter(c => far(c, territories, 40)), HAB.magpiesExtra, HAB.magpieSep)) birds.push({ sp: 0, x: s.x, z: s.z, group: group++ });
  for (const s of pickSpread(C.crowC.map(c => ({ ...c, score: c.g + R() })), HAB.crows, HAB.crowSep)) birds.push({ sp: 1, x: s.x, z: s.z, group: group++ });
  for (const s of pickSpread(C.lawn.filter(c => far(c, territories, 60)).map(c => ({ ...c, score: R() })), HAB.currawongs, HAB.currawongSep)) birds.push({ sp: 2, x: s.x, z: s.z, group: group++ });
  for (const s of pickSpread(C.gullC.map(c => ({ ...c, score: R() })), HAB.gulls, HAB.gullSep)) birds.push({ sp: 4, x: s.x, z: s.z, group: group++ });
  // the bin chickens: colonies by quota (desktop), each a mob of 2-5, each mob one group
  const picked = [], quota = {};
  for (const c of C.colC.map(c => ({ ...c, score: c.base + R() * (c.why === 'place' ? 1 : c.why === 'lawn' ? 0.3 : 0.4) })).sort((a, b) => b.score - a.score)) {
    const q = HAB.ibisQuota[c.why] ?? 4;
    if ((quota[c.why] = quota[c.why] || 0) >= q) continue;
    const sep = c.why === 'place' ? 14 : HAB.ibisColonySep;
    if (!far(c, picked, sep)) continue;
    picked.push(c); quota[c.why]++;
  }
  const ibis = [], gwhy = [];
  for (const c of picked) {
    const n = Math.max(1, Math.round(HAB.ibisMob[0] + R() * (HAB.ibisMob[1] - HAB.ibisMob[0])));
    let made = 0;
    for (let i = 0, tries = 0; i < n && tries < n * 6; tries++) {
      const s = i === 0 && standOk(W, c.x, c.z) ? { x: c.x, z: c.z } : spotH(W, c.x, c.z, 2.5 + i * 0.8, R, false, 8);
      if (!s || !far(s, ibis, 0.7)) continue;
      ibis.push(s); birds.push({ sp: 3, x: s.x, z: s.z, group }); i++; made++;
    }
    if (made) { gwhy[group] = c.why; group++; }   // (the colony's kind: your food on show by it - src/wildlife/food.js KIND_AT)
  }
  // ---- the typed tables
  const N = birds.length, NS = WS.NS, NP = WS.NP;
  const plan = {
    seed, N, G: group,
    SPEC: new Uint8Array(N), GROUP: new Int32Array(N), HX: new Float64Array(N), HZ: new Float64Array(N), RANK: new Float64Array(N),
    SX: new Float64Array(N * NS), SZ: new Float64Array(N * NS), NSN: new Uint8Array(N),
    PX: new Float64Array(N * NP), PZ: new Float64Array(N * NP), PH: new Float64Array(N * NP), NPN: new Uint8Array(N),
    G0: null, GN: null, cells: new Map(), territories: territories.map(t => ({ x: t.x, z: t.z, park: t.park })),
    GWHY: gwhy,   // (an ibis group's colony kind: 'bbq' | 'mall' | 'southbank' | ... - not fingerprinted, data only)
  };
  for (let i = 0; i < N; i++) {
    const b = birds[i], S = SP[b.sp];
    plan.SPEC[i] = b.sp; plan.GROUP[i] = b.group; plan.HX[i] = b.x; plan.HZ[i] = b.z; plan.RANK[i] = hash01(seed, DOMAIN.rank, 0xb1d00000 + i);
    // ground spots: home first, then spots in the home patch (a bird's own stream)
    const Rb = rngOf(seed, DOMAIN.bird, i, 0x5b07);
    let ns = 0; plan.SX[i * NS] = b.x; plan.SZ[i * NS] = b.z; ns = 1;
    for (let t = 0; t < 24 && ns < NS; t++) { const s = spotH(W, b.x, b.z, S.homeR, Rb, b.sp !== 1 && b.sp !== 4, 1); if (s) { plan.SX[i * NS + ns] = s.x; plan.SZ[i * NS + ns] = s.z; ns++; } }
    plan.NSN[i] = ns;
    // perches: the nearest canonical trees within perchR (none for the gulls), a branch on a hashed side of each
    if (S.perch > 0) {
      const near = [];
      const r = WS.perchR, i0 = Math.floor((b.x - r) / 40), i1 = Math.floor((b.x + r) / 40), j0 = Math.floor((b.z - r) / 40), j1 = Math.floor((b.z + r) / 40);
      for (let gi = i0; gi <= i1; gi++) for (let gj = j0; gj <= j1; gj++) for (const t of C.treeGrid.get(C.tk(gi, gj)) || []) { const dd = d2(t.x, t.z, b.x, b.z); if (dd <= r * r) near.push({ t, dd }); }
      near.sort((a, c) => a.dd - c.dd || a.t.id - c.t.id);
      let np = 0;
      for (const { t } of near) {
        if (np >= NP) break;
        const dir = DIR12[Rb() * 12 | 0], rr = 1.3 + Rb();
        plan.PX[i * NP + np] = t.x + dir[0] * rr; plan.PZ[i * NP + np] = t.z + dir[1] * rr; plan.PH[i * NP + np] = 5.2 + Rb() * 1.4; np++;
      }
      plan.NPN[i] = np;
    }
    const c = cellOf(b.x, b.z); let l = plan.cells.get(c); if (!l) plan.cells.set(c, l = []); l.push(i);
  }
  // the groups' members (birds are made group by group: a group is a run of indices)
  plan.G0 = new Int32Array(group).fill(-1); plan.GN = new Uint16Array(group);
  for (let i = 0; i < N; i++) { const g = plan.GROUP[i]; if (plan.G0[g] < 0) plan.G0[g] = i; plan.GN[g]++; }
  for (const [k, l] of plan.cells) plan.cells.set(k, Int32Array.from(l));
  const q = a => Int32Array.from(a, v => Math.round(v * 100));
  plan.fp = fingerprint(plan.SPEC, plan.GROUP, q(plan.HX), q(plan.HZ), q(plan.SX), q(plan.SZ), q(plan.PX), q(plan.PZ), plan.NSN, plan.NPN);
  return plan;
}
/** the map's canonical trees (the OSM trees an iPhone plants too: { x, z, id, park }) and the lawn share round a point -
 *  the shared possums' trees (src/sim/wildevents.js) come from the same list as the birds' perches */
export const canonicalTrees = W => candidates(W).trees;
export const greenShareH = (W, x, z, r) => greenH(W, x, z, r);
/** a bird's rank in [0, 1): a device draws it beyond the near ring when rank < its fraction (a phone sees a subset of
 *  exactly the desktop's birds, never different ones) */
export const rankOf = (plan, i) => plan.RANK[i];

// ---------------------------------------------------------------- the schedule
/** -> the scheduler over a plan. out: { x, z, h (m above the ground, before the arc), arc (m), act, sub, dx, dz (the
 *  leg's direction, unnormalised), yaw (a hashed look direction while still), fl (0..1 through a flight), ep (in a flush) } */
export function createBirdSched(plan) {
  const seed = plan.seed, NS = WS.NS, NP = WS.NP;
  const flushes = new Map();   // group -> sorted [{ tick, x, z, from, seq, key }]
  const P0 = { x: 0, z: 0, h: 0 }, P1 = { x: 0, z: 0, h: 0 };
  const segLenOf = i => SP[plan.SPEC[i]].seg * BEAT;
  const phaseOf = i => hash32(seed, DOMAIN.bird, i, 0, K.phase) % segLenOf(i);
  /** segment m's target -> into p ({x, z, h}); returns 1 if it is a perch */
  function target(i, m, p) {
    const sp = SP[plan.SPEC[i]], np = plan.NPN[i];
    if (np > 0 && hash01(seed, DOMAIN.bird, i, m, K.kind) < sp.perch) {
      const k = i * NP + hash32(seed, DOMAIN.bird, i, m, K.perch) % np;
      p.x = plan.PX[k]; p.z = plan.PZ[k]; p.h = plan.PH[k]; return 1;
    }
    const k = i * NS + hash32(seed, DOMAIN.bird, i, m, K.spot) % plan.NSN[i];
    p.x = plan.SX[k]; p.z = plan.SZ[k]; p.h = 0; return 0;
  }
  function fill(out, x, z, h, arc, act, sub, dx, dz, fl, yaw) { out.x = x; out.z = z; out.h = h; out.arc = arc; out.act = act; out.sub = sub; out.dx = dx; out.dz = dz; out.fl = fl; out.yaw = yaw; out.ep = 0; return out; }
  const flightTicks = (dist, v) => 20 + Math.ceil(dist * TICKS / v);
  const arcOf = (dist, u) => Math.min(4.5, 0.6 + dist * 0.25) * 4 * u * (1 - u);
  /** the bird's place on the schedule alone (no flushes), at a tick (fractional ticks draw; decisions use floor) */
  // (a segment, once worked out, is kept per bird - its hashes are most of the cost; a later tick in the same segment
  //  is + - * / only. The cache is only a memo of a pure function: any tick, in any order, gives the same answer.)
  const N = plan.N, PHASE = new Int32Array(N), SEGL = new Int32Array(N);
  for (let i = 0; i < N; i++) { SEGL[i] = segLenOf(i); PHASE[i] = phaseOf(i); }
  const CM = new Float64Array(N).fill(NaN), CF = new Uint8Array(N * 3), CD = new Float64Array(N * 11);   // (CF: from perch, to perch, flies; CD: x0 z0 h0 x1 z1 h1 dep dur dist yaw s0)
  const SUBK = new Float64Array(N).fill(NaN), SUBV = new Uint8Array(N);
  function segment(i, m) {
    if (CM[i] === m) return;
    const L = SEGL[i], s0 = m * L - PHASE[i], sp = SP[plan.SPEC[i]];
    const toPerch = target(i, m, P1), fromPerch = target(i, m - 1, P0);
    const dx = P1.x - P0.x, dz = P1.z - P0.z, dist = Math.sqrt(dx * dx + dz * dz);
    const delay = 1 + hash32(seed, DOMAIN.bird, i, m, K.delay) % 45, room = L - delay - 1;
    let dur = 0, flies = toPerch || fromPerch;
    if (!flies) { dur = Math.ceil(dist * TICKS / sp.walk); if (dur > room) flies = 1; }
    if (flies) dur = Math.min(room, flightTicks(dist, sp.fly));
    const o = i * 11, f = i * 3;
    CD[o] = P0.x; CD[o + 1] = P0.z; CD[o + 2] = P0.h; CD[o + 3] = P1.x; CD[o + 4] = P1.z; CD[o + 5] = P1.h;
    CD[o + 6] = s0 + delay; CD[o + 7] = dur; CD[o + 8] = dist; CD[o + 9] = hash01(seed, DOMAIN.bird, i, m, K.yaw); CD[o + 10] = s0;
    CF[f] = fromPerch; CF[f + 1] = toPerch; CF[f + 2] = flies; CM[i] = m;
  }
  function subOf(i, ti) {
    const k = Math.floor(ti / 60);
    if (SUBK[i] !== k) { SUBK[i] = k; SUBV[i] = hash32(seed, DOMAIN.bird, i, k, K.sub) % SUB.length; }
    return SUB[SUBV[i]];
  }
  function pure(i, tick, out) {
    const ti = Math.floor(tick), m = Math.floor((ti + PHASE[i]) / SEGL[i]);
    segment(i, m);
    const o = i * 11, f = i * 3, sub = subOf(i, ti), yaw = CD[o + 9];
    const x0 = CD[o], z0 = CD[o + 1], h0 = CD[o + 2], x1 = CD[o + 3], z1 = CD[o + 4], h1 = CD[o + 5], dep = CD[o + 6], dur = CD[o + 7], dist = CD[o + 8];
    const fromPerch = CF[f], toPerch = CF[f + 1], flies = CF[f + 2], dx = x1 - x0, dz = z1 - z0;
    if (dist < 0.01 && toPerch === fromPerch) return fill(out, x1, z1, h1, 0, toPerch ? ACT.perch : ACT.forage, sub, 0, 0, 0, yaw);
    if (tick < dep) return fill(out, x0, z0, h0, 0, fromPerch ? ACT.perch : ACT.forage, sub, dx, dz, 0, yaw);
    if (tick >= dep + dur) return fill(out, x1, z1, h1, 0, toPerch ? ACT.perch : ACT.forage, sub, dx, dz, 0, yaw);
    const u = (tick - dep) / dur;
    return fill(out, x0 + dx * u, z0 + dz * u, h0 + (h1 - h0) * u, flies ? arcOf(dist, u) : 0, flies ? ACT.fly : ACT.walk, sub, dx, dz, flies ? u : 0, yaw);
  }
  // ---- flushes
  const EP = { t0: 0, f1: 0, dep2: 0, end: 0, ox: 0, oz: 0, oh: 0, px: 0, pz: 0, ph: 0, rx: 0, rz: 0, rh: 0, ev: null };
  const Q = { x: 0, z: 0, h: 0, arc: 0, act: 0, sub: '', dx: 0, dz: 0, fl: 0, yaw: 0 }, Q2 = { ...Q };
  /** bird i's flush episode for event e -> EP (filled), or null when the bird is not in the plan's group */
  function episode(i, e) {
    const sp = SP[plan.SPEC[i]];
    const t0 = e.tick + hash32(seed, DOMAIN.flush, i, e.tick, K.fdelay) % 8;
    pure(i, t0, Q);
    EP.t0 = t0; EP.ox = Q.x; EP.oz = Q.z; EP.oh = Q.h + Q.arc; EP.ev = e;
    // where to: a perch (not the one it's on), else the ground spot furthest from the flusher
    const np = plan.NPN[i];
    if (np > 0) {
      let k = hash32(seed, DOMAIN.flush, i, e.tick, K.fdest) % np;
      const kk = i * NP + k;
      if (np > 1 && d2(plan.PX[kk], plan.PZ[kk], EP.ox, EP.oz) < 0.01) k = (k + 1) % np;
      EP.px = plan.PX[i * NP + k]; EP.pz = plan.PZ[i * NP + k]; EP.ph = plan.PH[i * NP + k];
    } else {
      let best = 0, bd = -1;
      for (let s = 0; s < plan.NSN[i]; s++) { const dd = d2(plan.SX[i * NS + s], plan.SZ[i * NS + s], e.x, e.z); if (dd > bd) { bd = dd; best = s; } }
      EP.px = plan.SX[i * NS + best]; EP.pz = plan.SZ[i * NS + best]; EP.ph = 0;
    }
    const dx = EP.px - EP.ox, dz = EP.pz - EP.oz;
    EP.f1 = flightTicks(Math.sqrt(dx * dx + dz * dz), sp.fly);
    const stay = WS.stay[0] + hash32(seed, DOMAIN.flush, i, e.tick, K.fstay) % (WS.stay[1] - WS.stay[0] + 1);
    const tr = t0 + EP.f1 + stay;
    EP.end = Math.ceil((tr + WS.retMax) / BEAT) * BEAT;                 // back on the schedule at a beat boundary
    pure(i, EP.end, Q2);
    EP.rx = Q2.x; EP.rz = Q2.z; EP.rh = Q2.h + Q2.arc;
    const rx = EP.rx - EP.px, rz = EP.rz - EP.pz;
    EP.dep2 = EP.end - Math.min(WS.retMax, flightTicks(Math.sqrt(rx * rx + rz * rz), sp.fly));
    return EP;
  }
  /** the flush episode bird i is in at tick (EP) or null - the events of its group in tick order, each one ignored
   *  while an earlier one still holds the bird */
  function episodeOf(i, tick) {
    const list = flushes.get(plan.GROUP[i]); if (!list || !list.length) return null;
    let endPrev = -Infinity, hit = null;
    for (const e of list) {
      if (e.tick > tick) break;
      if (e.tick < endPrev) continue;
      episode(i, e); endPrev = EP.end;
      hit = tick < EP.end ? e : null;
    }
    return hit ? episode(i, hit) : null;
  }
  /** bird i at tick -> out */
  function at(i, tick, out) {
    const ep = episodeOf(i, tick);
    if (!ep || tick < ep.t0) return pure(i, tick, out);
    const yaw = hash01(seed, DOMAIN.flush, i, ep.ev.tick, K.yaw), sub = 'look';
    if (tick < ep.t0 + ep.f1) {
      const u = (tick - ep.t0) / ep.f1, dx = ep.px - ep.ox, dz = ep.pz - ep.oz;
      fill(out, ep.ox + dx * u, ep.oz + dz * u, ep.oh + (ep.ph - ep.oh) * u, arcOf(Math.sqrt(dx * dx + dz * dz), u), ACT.fly, sub, dx, dz, u, yaw);
    } else if (tick < ep.dep2) fill(out, ep.px, ep.pz, ep.ph, 0, ep.ph > 0 ? ACT.perch : ACT.forage, sub, 0, 0, 0, yaw);
    else {
      const f = ep.end - ep.dep2, u = (tick - ep.dep2) / f, dx = ep.rx - ep.px, dz = ep.rz - ep.pz;
      fill(out, ep.px + dx * u, ep.pz + dz * u, ep.ph + (ep.rh - ep.ph) * u, arcOf(Math.sqrt(dx * dx + dz * dz), u), ACT.fly, sub, dx, dz, u, yaw);
    }
    out.ep = 1;
    return out;
  }
  const evKey = e => e.key ?? (e.from + ':' + e.seq + ':' + e.tick);
  return {
    plan, pure, at, episodeOf, segLenOf,
    /** a FLUSH of group e.id at e.tick ({ id, tick, x, z, from, seq, key? }); x / z as they came off the wire (f32).
     *  Re-adding the same key replaces it (the actor's own prediction, then the room's stamped echo). */
    flush(e) {
      if (!(e.id >= 0 && e.id < plan.G)) return false;
      const k = evKey(e), ev = { tick: e.tick >>> 0, x: Math.fround(e.x), z: Math.fround(e.z), from: e.from | 0, seq: e.seq | 0, key: k };
      let list = flushes.get(e.id); if (!list) flushes.set(e.id, list = []);
      const j = list.findIndex(o => o.key === k); if (j >= 0) list.splice(j, 1);
      let p = list.length; while (p > 0 && (list[p - 1].tick > ev.tick || (list[p - 1].tick === ev.tick && list[p - 1].from > ev.from))) p--;
      list.splice(p, 0, ev);
      return true;
    },
    /** take an event back out (a refused flush) */
    unflush(group, key) { const list = flushes.get(group); if (!list) return false; const j = list.findIndex(o => o.key === key); if (j < 0) return false; list.splice(j, 1); return true; },
    /** drop events whose episodes are long over (before tick - keep) */
    prune(tick, keep = 120 * TICKS) { for (const [g, list] of flushes) { while (list.length && list[0].tick < tick - keep) list.shift(); if (!list.length) flushes.delete(g); } },
    /** is any bird of group g in a flush at tick */
    groupBusy(g, tick) { const i0 = plan.G0[g], n = plan.GN[g]; for (let i = i0; i < i0 + n; i++) if (episodeOf(i, tick)) return true; return false; },
    get flushes() { return flushes; },
    /** the birds whose homes are within r (+ their reach) of (x, z) -> out (indices) */
    near(x, z, r, out) {
      out.length = 0;
      const R = r + 60, c0 = cellOf(x - R, z - R), c1 = cellOf(x + R, z + R);
      for (let j = c0 >>> 8; j <= c1 >>> 8; j++) for (let ii = c0 & 255; ii <= (c1 & 255); ii++) {
        const l = plan.cells.get((j << 8) | ii); if (!l) continue;
        for (let k = 0; k < l.length; k++) { const i = l[k]; if (d2(plan.HX[i], plan.HZ[i], x, z) <= R * R) out.push(i); }
      }
      return out;
    },
    /** the flush distance of bird i for a threat at this speed (m) */
    flushDist(i, speed) { const f = SP[plan.SPEC[i]].flush; return speed > 3 ? f[1] : f[0]; },
  };
}

// ---------------------------------------------------------------- kids' takeovers of an intersection (4.3)
// takeoverSites(W, RN): the signal junctions a takeover can hold (on the road, in play, two approaches or more, a clear
// circle of road in the middle), from the road graph alone - the room builds its own RN (no footways, no river) and gets
// the same list (fingerprint). Regions of TAKE.region m each have their own clock: in window k a region holds one
// takeover with probability TAKE.p, at a hashed site and start; it gathers, holds the middle for 30-45 s (the room's
// traffic stops there), and scatters. A SCATTER event (STREET 106) ends the hold early for everyone.
export const TAKE = Object.freeze({ region: 384, window: 300 * TICKS, lead: 25 * TICKS, gather: 20 * TICKS, occupy: [30 * TICKS, 45 * TICKS], scatter: 12 * TICKS, p: 0.8, kids: [5, 10], rMin: 3.5, rMax: 7 });
const TK = Object.freeze({ phase: 1, on: 2, site: 3, start: 4, occ: 5, kids: 6, role: 7, circ: 8 });
const regionOf = (x, z) => { const i = Math.max(0, Math.min(255, Math.floor(x / TAKE.region) + 128)), j = Math.max(0, Math.min(255, Math.floor(z / TAKE.region) + 128)); return (j << 8) | i; };
export function takeoverSites(W, RN) {
  const list = [], byRegion = new Map();
  for (const J of RN.junctions || []) {
    if (!(J.approaches && J.approaches.length >= 2)) continue;
    if (!playOk(W, J.x, J.z) || !W.isRoad(J.x, J.z)) continue;
    let r = 0;
    for (let rr = TAKE.rMax; rr >= TAKE.rMin && !r; rr -= 0.5) {
      let ok = true;
      for (let i = 0; i < 12 && ok; i++) if (!W.isRoad(J.x + DIR12[i][0] * rr, J.z + DIR12[i][1] * rr)) ok = false;
      if (ok) r = rr;
    }
    if (!r) continue;
    const s = { i: list.length, j: J.id, x: J.x, z: J.z, r, region: regionOf(J.x, J.z) };
    list.push(s);
    let l = byRegion.get(s.region); if (!l) byRegion.set(s.region, l = []); l.push(s.i);
  }
  const q = Int32Array.from(list.flatMap(s => [s.j, Math.round(s.x * 100), Math.round(s.z * 100), Math.round(s.r * 10)]));
  return { list, byRegion, fp: fingerprint(q) };
}
/** the takeover of region rg in its window k (or null): { id, site, x, z, r, start, occ (the hold begins), end (it
 *  ends: the scatter begins), gone (the last kid is away), kids } - all ticks */
export function takeoverIn(seed, S, rg, k, out = {}) {
  const l = S.byRegion.get(rg); if (!l) return null;
  if (hash01(seed, DOMAIN.take, rg, k, TK.on) >= TAKE.p) return null;
  const ph = hash32(seed, DOMAIN.take, rg, 0, TK.phase) % TAKE.window;
  const site = S.list[l[hash32(seed, DOMAIN.take, rg, k, TK.site) % l.length]];
  const span = TAKE.lead + TAKE.gather + TAKE.occupy[1] + TAKE.scatter;
  const start = k * TAKE.window - ph + TAKE.lead + hash32(seed, DOMAIN.take, rg, k, TK.start) % (TAKE.window - span);
  const occ = start + TAKE.gather, hold = TAKE.occupy[0] + hash32(seed, DOMAIN.take, rg, k, TK.occ) % (TAKE.occupy[1] - TAKE.occupy[0] + 1);
  out.id = ((rg & 0xffff) << 16 | (k & 0xffff)) >>> 0; out.site = site.i; out.j = site.j; out.x = site.x; out.z = site.z; out.r = site.r;
  out.start = start; out.occ = occ; out.end = occ + hold; out.gone = occ + hold + TAKE.scatter;
  out.kids = TAKE.kids[0] + hash32(seed, DOMAIN.take, rg, k, TK.kids) % (TAKE.kids[1] - TAKE.kids[0] + 1);
  return out;
}
/** -> the phase of takeover T at tick ('gather' | 'occupy' | 'scatter' | null), a SCATTER at scatterTick ending the hold early */
export function takeoverPhase(T, tick, scatterTick = Infinity) {
  if (tick < T.start) return null;
  const end = Math.max(T.occ, Math.min(T.end, scatterTick)), gone = end + TAKE.scatter;
  if (tick >= gone) return null;
  return tick < T.occ ? (scatterTick <= tick ? 'scatter' : 'gather') : tick < end ? 'occupy' : 'scatter';
}
/** the takeovers under way (gather .. scatter) at tick within reach m of (x, z) -> out [] (fresh objects: called a few
 *  times a second, not a frame) */
export function takeoversNear(seed, S, tick, x, z, reach, out = [], scatters = null) {
  out.length = 0;
  const r0 = regionOf(x - reach, z - reach), r1 = regionOf(x + reach, z + reach);
  for (let j = r0 >>> 8; j <= r1 >>> 8; j++) for (let i = r0 & 255; i <= (r1 & 255); i++) {
    const rg = (j << 8) | i; if (!S.byRegion.has(rg)) continue;
    const ph = hash32(seed, DOMAIN.take, rg, 0, TK.phase) % TAKE.window, k0 = Math.floor((tick + ph) / TAKE.window);
    for (const k of [k0 - 1, k0]) {
      const T = takeoverIn(seed, S, rg, k); if (!T) continue;
      const phase = takeoverPhase(T, tick, scatters?.get(T.id) ?? Infinity);
      if (!phase) continue;
      const dx = T.x - x, dz = T.z - z; if (dx * dx + dz * dz > reach * reach) continue;
      T.phase = phase; out.push(T);
    }
  }
  return out;
}
/** kid j of takeover T: its role ('circle' | 'stand') and, holding the middle, where it is at tick (circle: centre,
 *  radius, direction, speed and starting angle from hashes; the angle at a tick is presentation - cos / sin draw it) */
export function takeoverKid(seed, T, j, out = {}) {
  const u = hash01(seed, DOMAIN.take, T.id, j, TK.role);
  out.role = j > 0 && u < 0.3 ? 'stand' : 'circle';
  const v = hash32(seed, DOMAIN.take, T.id, j, TK.circ);
  out.r = T.r * (0.6 + ((v & 255) / 255) * 0.4); out.dir = v & 256 ? 1 : -1; out.v = 3.6 + ((v >>> 9) & 255) / 255 * 1.8;
  out.a0 = ((v >>> 17) & 1023) / 1024 * Math.PI * 2;
  out.cx = T.x + (((v >>> 27) & 7) / 7 - 0.5) * 1.2; out.cz = T.z + (((u * 4096) & 7) / 7 - 0.5) * 1.2;
  return out;
}
/** kid j's place on its circle (or its standing spot) at tick -> out { x, z, heading } (presentation) */
export function takeoverKidAt(K, T, tick, out = {}) {
  if (K.role === 'stand') { const a = K.a0, rr = T.r + 1.6; out.x = T.x + Math.cos(a) * rr; out.z = T.z + Math.sin(a) * rr; out.heading = Math.atan2(T.x - out.x, T.z - out.z); return out; }
  const th = K.a0 + K.dir * K.v / K.r * (tick - T.occ) / TICKS;
  out.x = K.cx + Math.cos(th) * K.r; out.z = K.cz + Math.sin(th) * K.r;
  out.heading = Math.atan2(-Math.sin(th) * K.dir, Math.cos(th) * K.dir);
  return out;
}
