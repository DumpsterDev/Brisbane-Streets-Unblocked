// The shared wild world's events (sync-wild, 2026-10-30; ambient:wildlife_events, docs/online/SHARED_WORLD.md 4.2): pure,
// no three.js - what solo's src/wildlife/swoop.js, theft.js and possums.js do with Math.random, as functions of the room's
// seed, the world tick and the map data, so every screen in a room draws the same thing at the same moment:
//   possums       buildPossumPlan(W, seed) / possumAt(seed, P, i, tick, out): a possum per canonical possum tree (the
//                 OSM trees an iPhone plants too, in lawn / garden cover), its night in 40 s segments by hash - out on a
//                 branch, down the trunk, pottering under it, across to a neighbour tree and up - asleep in the hollow by
//                 day (a few curled on a branch in the open). Its hiss at a player too close is a pose, never a move.
//   swoops        the nesting magpie of each territory (plan.territories; its branch nestPerch) runs passes at a target:
//                 swoopShape(seed, terr, tick, passes, tx, tz, nest) / swoopAt(run, nest, tick, target, out). A run on a
//                 passer-by is the room's schedule (walkerSwoopIn: a window per territory, the walker the presenter finds
//                 nearest the nest then); a run on a player is that player's game's (WILD SWOOP: territory, passes, the
//                 player, the tick) - everyone draws the same passes from its tick at where they draw the target.
//   lunch thieves mealIn(seed, seat, k): a meal window on a bench sitter's seat (people.js seatKey); theftPlan(...) /
//                 thiefAt(T, tick, shoo, out): the bird that comes for it - flies in from a tree, sneaks up, eyes it off,
//                 snatches it and flies off to eat it, then away - unless a player walked up on it first (a WILD FLUSH of
//                 thiefId: off it goes, the meal saved).
// Positions are + - * / sqrt and literal directions (DIR12) where a decision depends on them; sin / cos only for what is
// drawn (an angle's place), which every engine gives to the last bit anyway for these magnitudes.
import { hash32, hash01, rngOf, DOMAIN, fingerprint, strHash } from './worldseed.js';
import { canonicalTrees, greenShareH } from './wildsched.js';
import { standOk } from '../wildlife/habitat.js';
import { worldHours } from './walkers.js';

const TAU = Math.PI * 2;
const NS = Object.freeze({ possum: 0x7055, nest: 0x5a00, swoop: 0x5a01, walker: 0x5a02, meal: 0x3ea1, theft: 0x7ef7, thiefId: 0x7ef8 });
const smooth = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const d2 = (ax, az, bx, bz) => (ax - bx) * (ax - bx) + (az - bz) * (az - bz);
const dist = (ax, az, bx, bz) => Math.sqrt(d2(ax, az, bx, bz));
const ri = (seed, a, b, c, lo, hi) => lo + hash32(seed, DOMAIN.bird, a, b, c) % (hi - lo + 1);
const rf = (seed, a, b, c) => hash01(seed, DOMAIN.bird, a, b, c);

// ---------------------------------------------------------------- possums
export const POS = Object.freeze({
  n: 22, sep: 28, green: 0.55,          // possum trees: a spread of lawn / garden trees (habitat.js HAB.possums)
  nbr: 32, nbrMax: 4,                   // m: the trees it scurries across to
  branchH: 3.4, branchR: 1.4, trunkR: 0.45,
  seg: 1200,                            // ticks: a night segment (40 s): where it is by its end
  climb: 0.85, walk: 0.55, run: 2.6,    // m/s
  out: [17.75, 19.5], back: [4.6, 5.6], // h: out of the hollow / back in by
  sleepers: 0.15,                       // share curled on a branch in the open by day
  hiss: 3.2, hissUp: 2.0,               // m: a player this close and it rears and hisses (a pose: it stays put)
});
const possumCache = new WeakMap();
/** the canonical possums for a room -> { N, TX, TZ, A, SLEEP, NB (neighbour tree indices into trees), trees, fp } */
export function buildPossumPlan(W, seed) {
  const it = possumPlanSteps(W, seed);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}
/** the same, a slice at a time (a generator: next() until done - the presenter spends ~2 ms a frame on it, so the scan of
 *  every canonical tree's lawn never lands in one frame of a phone's) */
export function* possumPlanSteps(W, seed, slice = 192) {
  seed >>>= 0;
  let bySeed = possumCache.get(W); if (!bySeed) possumCache.set(W, bySeed = new Map());
  if (bySeed.has(seed)) return bySeed.get(seed);
  const trees = canonicalTrees(W), R = rngOf(seed, DOMAIN.bird, NS.possum);
  yield null;
  const cands = [];
  for (let i = 0; i < trees.length; i++) {
    if (i % slice === slice - 1) yield null;
    const t = trees[i];
    if (W.isRoad(t.x, t.z)) continue;
    const g = greenShareH(W, t.x, t.z, 8);
    if (g < POS.green) continue;
    cands.push({ i, x: t.x, z: t.z, score: g + (t.park ? 0.4 : 0) + R() * 0.3 });
  }
  cands.sort((a, b) => b.score - a.score || a.i - b.i);
  const pick = [], s2 = POS.sep * POS.sep;
  for (const c of cands) { if (pick.length >= POS.n) break; if (pick.every(o => d2(o.x, o.z, c.x, c.z) >= s2)) pick.push(c); }
  const N = pick.length, P = { seed, N, TX: new Float64Array(N), TZ: new Float64Array(N), A: new Float64Array(N), SLEEP: new Uint8Array(N), NB: [], trees, W };
  for (let k = 0; k < N; k++) {
    const c = pick[k];
    P.TX[k] = c.x; P.TZ[k] = c.z; P.A[k] = rf(seed, NS.possum, k, 1) * TAU; P.SLEEP[k] = rf(seed, NS.possum, k, 2) < POS.sleepers ? 1 : 0;
    const nb = [];
    for (let j = 0; j < trees.length; j++) { if (j === c.i) continue; const dd = d2(trees[j].x, trees[j].z, c.x, c.z); if (dd < POS.nbr * POS.nbr && dd > 4) nb.push({ j, dd }); }
    nb.sort((a, b) => a.dd - b.dd || a.j - b.j);
    P.NB.push(Int32Array.from(nb.slice(0, POS.nbrMax), o => o.j));
  }
  const q = a => Int32Array.from(a, v => Math.round(v * 100));
  P.fp = fingerprint(q(P.TX), q(P.TZ), P.SLEEP);
  bySeed.set(seed, P);
  return P;
}
const possumAwakeAt = (seed, i, h) => {
  // (out from a hashed time each evening, back in by a hashed time the next morning)
  const day = Math.floor(h / 24), hr = h - day * 24;
  const outH = d => POS.out[0] + rf(seed, NS.possum, i, (d * 8 + 3) >>> 0) * (POS.out[1] - POS.out[0]);
  const backH = d => POS.back[0] + rf(seed, NS.possum, i, (d * 8 + 4) >>> 0) * (POS.back[1] - POS.back[0]);
  return hr >= outH(day) || hr < backH(day - 1);
};
/** possum i awake (out of its hollow) at world tick t (hours: the room's clock - a test's own may stand in, with a night) */
export const possumAwake = (seed, i, tick, hours = worldHours) => possumAwakeAt(seed >>> 0, i, hours(tick));
const LOC = { tree: 0, branch: true, a: 0, gx: 0, gz: 0 }, LOC0 = { tree: 0, branch: true, a: 0, gx: 0, gz: 0 };
function treeXZ(P, i, tree) { return tree < 0 ? [P.TX[i], P.TZ[i]] : [P.trees[tree].x, P.trees[tree].z]; }
/** where segment m leaves possum i (into L): its tree (-1 home, else an index into P.trees), on a branch or on the ground */
function locOf(P, i, m, L) {
  const seed = P.seed, hrs = P.hours || worldHours, last = !possumAwake(seed, i, (m + 1) * POS.seg, hrs);
  L.tree = -1; L.branch = true; L.a = P.A[i]; L.gx = P.TX[i]; L.gz = P.TZ[i];
  if (last || !possumAwake(seed, i, m * POS.seg, hrs)) return L;            // (its first and last segments: home, on the branch by the hollow)
  const nb = P.NB[i], u = rf(seed, NS.possum, i, (m * 8 + 5) >>> 0);
  if (nb.length && u > 0.55) L.tree = nb[hash32(seed, DOMAIN.bird, NS.possum, i, (m * 8 + 6) >>> 0) % nb.length];
  L.branch = rf(seed, NS.possum, i, (m * 8 + 7) >>> 0) < 0.45;
  L.a = rf(seed, NS.possum, i, (m * 8 + 1) >>> 0) * TAU;
  const [tx, tz] = treeXZ(P, i, L.tree), r = 1.2 + rf(seed, NS.possum, i, (m * 8 + 2) >>> 0) * 4.5;
  L.gx = tx + Math.cos(L.a) * r; L.gz = tz + Math.sin(L.a) * r;
  if (!L.branch && P.W && !standOk(P.W, L.gx, L.gz)) { L.gx = tx + Math.cos(L.a) * (POS.trunkR + 0.4); L.gz = tz + Math.sin(L.a) * (POS.trunkR + 0.4); }
  return L;
}
const LEGS = [];
for (let k = 0; k < 6; k++) LEGS.push({ mode: '', x0: 0, z0: 0, h0: 0, x1: 0, z1: 0, h1: 0, dur: 0 });
/** possum i at world tick t -> out { vis, x, z, h (m above the ground), heading, pitch, mode } */
export function possumAt(seed, P, i, tick, out = {}) {
  seed >>>= 0;
  const t = Math.floor(tick), m = Math.floor(t / POS.seg);
  out.vis = false; out.pitch = 0; out.mode = 'den'; out.i = i;
  if (!possumAwake(seed, i, m * POS.seg, P.hours || worldHours)) {   // (by its segment's start: out of the hollow a whole segment, home on its branch by the end of the last)
    if (!P.SLEEP[i]) return out;
    const a = P.A[i];
    out.vis = true; out.mode = 'sleep'; out.x = P.TX[i] + Math.cos(a) * POS.branchR; out.z = P.TZ[i] + Math.sin(a) * POS.branchR; out.h = POS.branchH;
    out.heading = Math.atan2(out.x - P.TX[i], out.z - P.TZ[i]) + 1.2; out.tree = -1; out.a = a;
    return out;
  }
  const L0 = locOf(P, i, m - 1, LOC0), L1 = locOf(P, i, m, LOC);
  // the way from L0 to L1: along the branch to the trunk, down it, across (walking under its own tree, running to another),
  // up the next trunk and out along its branch - each leg a straight line in (x, z, h) at its own speed
  let n = 0;
  const leg = (mode, x0, z0, h0, x1, z1, h1, v) => { const L = LEGS[n++]; L.mode = mode; L.x0 = x0; L.z0 = z0; L.h0 = h0; L.x1 = x1; L.z1 = z1; L.h1 = h1; L.dur = Math.max(1, Math.ceil(Math.sqrt(d2(x0, z0, x1, z1) + (h1 - h0) * (h1 - h0)) / v * 30)); };
  const [ax, az] = treeXZ(P, i, L0.tree), [bx, bz] = treeXZ(P, i, L1.tree);
  const same = L0.tree === L1.tree;
  let cx, cz;   // (where it is on the ground after leaving L0)
  if (L0.branch) {
    const px = ax + Math.cos(L0.a) * POS.branchR, pz = az + Math.sin(L0.a) * POS.branchR, kx = ax + Math.cos(L0.a) * POS.trunkR, kz = az + Math.sin(L0.a) * POS.trunkR;
    if (same && L1.branch && L1.a === L0.a) { leg('branch', px, pz, POS.branchH, px, pz, POS.branchH, 1); n = 0; }
    else { leg('branch', px, pz, POS.branchH, kx, kz, POS.branchH, POS.walk); leg('climbDown', kx, kz, POS.branchH, kx, kz, 0, POS.climb); }
    cx = kx; cz = kz;
  } else { cx = L0.gx; cz = L0.gz; }
  if (n || !L0.branch) {
    if (L1.branch) {
      const kx = bx + Math.cos(L1.a) * POS.trunkR, kz = bz + Math.sin(L1.a) * POS.trunkR, px = bx + Math.cos(L1.a) * POS.branchR, pz = bz + Math.sin(L1.a) * POS.branchR;
      leg(same ? 'ground' : 'cross', cx, cz, 0, kx, kz, 0, same ? POS.walk : POS.run); leg('climbUp', kx, kz, 0, kx, kz, POS.branchH, POS.climb); leg('branch', kx, kz, POS.branchH, px, pz, POS.branchH, POS.walk);
    } else leg(same ? 'ground' : 'cross', cx, cz, 0, L1.gx, L1.gz, 0, same ? POS.walk : POS.run);
  }
  let e = t - m * POS.seg, mode = L1.branch ? 'branch' : 'ground';
  let x = L1.branch ? bx + Math.cos(L1.a) * POS.branchR : L1.gx, z = L1.branch ? bz + Math.sin(L1.a) * POS.branchR : L1.gz, h = L1.branch ? POS.branchH : 0, hd = null, pitch = 0;
  for (let k = 0; k < n; k++) {
    const L = LEGS[k];
    if (e < L.dur) {
      const u = (e + (tick - t)) / L.dur;
      x = L.x0 + (L.x1 - L.x0) * u; z = L.z0 + (L.z1 - L.z0) * u; h = L.h0 + (L.h1 - L.h0) * u; mode = L.mode;
      if (L.mode === 'climbDown' || L.mode === 'climbUp') {   // (down its old tree's trunk head first; up the new one's)
        const up = L.mode === 'climbUp', tx = up ? bx : ax, tz = up ? bz : az;
        hd = up ? Math.atan2(tx - x, tz - z) : Math.atan2(x - tx, z - tz); pitch = (up ? -1 : 1) * Math.PI / 2 * 0.92;
      }
      else if (L.x1 !== L.x0 || L.z1 !== L.z0) hd = Math.atan2(L.x1 - L.x0, L.z1 - L.z0);
      break;
    }
    e -= L.dur;
  }
  if (hd === null) hd = L1.branch ? Math.atan2(x - bx, z - bz) : L1.a + 1.3;   // (sat out on the branch facing out; pottering about)
  out.vis = true; out.x = x; out.z = z; out.h = h; out.heading = hd; out.pitch = pitch; out.mode = mode; out.tree = L1.tree; out.a = L1.a;
  return out;
}

// ---------------------------------------------------------------- the nesting magpies' swoops
export const SWP = Object.freeze({
  r: 26, leave: 12,                     // m round the nest tree: the patch (swoop.js SW.r / leave)
  perchR: 1.4, perchH: 5.0,             // the nester's branch
  watch: [30, 78],                      // ticks on the branch watching (and warbling) before it goes
  dive: 32,                             // ticks the dive takes (1.05 s)
  gap: [36, 90],                        // ticks circling between passes
  loop: 30,                             // ticks of the run-up back in behind the target after circling
  runV: 8.5, retV: 7,                   // m/s: out to the run-up point; back to the branch
  behind: 9, up: 2.8,                   // m behind the target and over its head each dive starts from
  rest: [750, 1650],                    // ticks the nest rests after a run (anyone)
  passes: [2, 4], passesPed: [2, 3], passesHelmet: 2,
  win: 2700, pWalk: 0.3,                // ticks: a window of the room's passer-by swoops per territory; the share that has one
  maxLen: 1200,                         // ticks: the longest a run lasts (a player's never starts within this + the rest of one due)
  offSeason: 2,                         // territories 0..1 swoop all year round (swoop.js SW.offSeason)
  months: [8, 9, 10], hours: [6.5, 18.5],
});
/** territory t's nest branch -> out { x, z, h (m above the ground), heading } */
export function nestPerch(seed, plan, t, out = {}) {
  const T = plan.territories[t], a = rf(seed >>> 0, NS.nest, t, 1) * TAU;
  out.x = T.x + Math.cos(a) * SWP.perchR; out.z = T.z + Math.sin(a) * SWP.perchR; out.h = SWP.perchH; out.heading = a + Math.PI / 2;
  return out;
}
/** a run's timing: { terr, tick, passes, W, U0, end, restEnd, tD[], gap[] } (the target's place when it began: tx, tz) */
export function swoopShape(seed, terr, tick, passes, tx, tz, nest, from = 0) {
  seed >>>= 0; tick = Math.floor(tick);
  const W = ri(seed, NS.swoop, terr, (tick * 4 + 1) >>> 0, SWP.watch[0], SWP.watch[1]);
  const U0 = Math.max(30, Math.min(150, Math.ceil((dist(nest.x, nest.z, tx, tz) + SWP.behind) / SWP.runV * 30)));
  const run = { terr, tick, passes: Math.max(1, Math.min(4, passes | 0)), W, U0, from, tD: [], gap: [], tx, tz, end: 0, restEnd: 0, R: 0 };
  return reshape(seed, run);
}
/** (passes changed - a give-up: the timing again from the same hashes) */
export function reshape(seed, run) {
  seed >>>= 0;
  run.tD.length = 0; run.gap.length = 0;
  let t = run.tick + run.W + run.U0;
  for (let k = 0; k < run.passes; k++) {
    run.tD.push(t);
    const g = ri(seed, NS.swoop, run.terr, (run.tick * 4 + 2 + k * 16) >>> 0, SWP.gap[0], SWP.gap[1]);
    run.gap.push(g);
    t += SWP.dive + (k < run.passes - 1 ? g + SWP.loop : 0);
  }
  run.R = Math.ceil((10 + SWP.perchH) / SWP.retV * 30) + 20;
  run.end = t + run.R;
  run.restEnd = run.end + ri(seed, NS.swoop, run.terr, (run.tick * 4 + 3) >>> 0, SWP.rest[0], SWP.rest[1]);
  return run;
}
/** the room's passer-by swoop of territory terr in window k: { tick, passes } | null (the presenter finds the walker) */
export function walkerSwoopIn(seed, terr, k) {
  seed >>>= 0;
  if (rf(seed, NS.walker, terr, (k * 4 + 1) >>> 0) >= SWP.pWalk) return null;
  return { k, tick: k * SWP.win + 60 + hash32(seed, DOMAIN.bird, NS.walker, terr, (k * 4 + 2) >>> 0) % (SWP.win - SWP.maxLen - 120), passes: ri(seed, NS.walker, terr, (k * 4 + 3) >>> 0, SWP.passesPed[0], SWP.passesPed[1]) };
}
// (the run as keyframes in time - the branch, then per pass the run-up point behind them, the point just behind and over
//  the head half way through the dive, out ahead and up, and round to one side; back to the branch at the end - each placed
//  off where the target is now, and joined by a cubic Hermite whose velocities are the neighbours' (Catmull-Rom on their
//  times; still on the branch at both ends): one smooth path, no corner where a dive starts or ends - a corner is a speed
//  wobble on every screen)
const KT = new Float64Array(24), KX = new Float64Array(24), KY = new Float64Array(24), KZ = new Float64Array(24), KP = new Uint8Array(24), KK = new Uint8Array(24);
const PH = ['watch', 'runup', 'dive', 'dive', 'circle', 'return'];
/** run's nester at tick, the target where this screen draws it (T: { x, z, head (absolute y), hd: the way it dives }), the
 *  branch nest { x, y (absolute), z } -> out { x, y, z, phase ('watch' | 'runup' | 'dive' | 'circle' | 'return' | 'perch'),
 *  pass, u (through the dive) } */
export function swoopAt(run, nest, tick, T, out = {}) {
  const fx = Math.sin(T.hd), fz = Math.cos(T.hd);
  out.pass = 0; out.u = 0;
  const tW = run.tick + run.W;
  if (tick < run.tick || tick >= run.end) { out.x = nest.x; out.y = nest.y; out.z = nest.z; out.phase = 'perch'; return out; }
  if (tick < tW) { out.x = nest.x; out.y = nest.y; out.z = nest.z; out.phase = 'watch'; return out; }
  let n = 0;
  const key = (t, x, y, z, ph, k) => { KT[n] = t; KX[n] = x; KY[n] = y; KZ[n] = z; KP[n] = ph; KK[n] = k; n++; };
  key(tW, nest.x, nest.y, nest.z, 1, 0);
  for (let k = 0; k < run.passes; k++) {
    const tD = run.tD[k], side = (k + 1) % 2 ? 1 : -1;
    key(tD, T.x - fx * SWP.behind, T.head + SWP.up, T.z - fz * SWP.behind, 2, k);
    key(tD + SWP.dive / 2, T.x - fx * 0.35, T.head + 0.3, T.z - fz * 0.35, 3, k);
    key(tD + SWP.dive, T.x + fx * 7, T.head + 4, T.z + fz * 7, k < run.passes - 1 ? 4 : 5, k);
    if (k < run.passes - 1) key(tD + SWP.dive + (run.tD[k + 1] - tD - SWP.dive) / 2, T.x + fz * side * 10, T.head + 5, T.z - fx * side * 10, 4, k);
  }
  key(run.end, nest.x, nest.y, nest.z, 0, run.passes - 1);
  let j = 0; while (j < n - 2 && tick >= KT[j + 1]) j++;
  const t0 = KT[j], t1 = KT[j + 1], h = t1 - t0, f = Math.max(0, Math.min(1, (tick - t0) / h));
  const tan = (A, i) => (i <= 0 || i >= n - 1 ? 0 : (A[i + 1] - A[i - 1]) / (KT[i + 1] - KT[i - 1]) * h);
  const f2 = f * f, f3 = f2 * f, h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
  out.x = h00 * KX[j] + h10 * tan(KX, j) + h01 * KX[j + 1] + h11 * tan(KX, j + 1);
  out.y = h00 * KY[j] + h10 * tan(KY, j) + h01 * KY[j + 1] + h11 * tan(KY, j + 1);
  out.z = h00 * KZ[j] + h10 * tan(KZ, j) + h01 * KZ[j + 1] + h11 * tan(KZ, j + 1);
  out.phase = PH[KP[j]]; out.pass = KK[j];
  if (out.phase === 'dive') out.u = (tick - run.tD[KK[j]]) / SWP.dive;
  return out;
}
/** is territory t in season on this real date (Brisbane's August - October, UTC+10: the same day for every screen) */
export const swoopSeason = (t, nowMs = Date.now()) => t < SWP.offSeason || SWP.months.includes(new Date(nowMs + 10 * 3600e3).getUTCMonth() + 1);

// ---------------------------------------------------------------- lunch on a bench, and its thief
export const MEALS = Object.freeze({
  win: 3600,                            // ticks: a seat's window (one meal at most in it)
  p: 0.3,                               // the share of windows a sitter has lunch in
  dur: [40, 90], tryAt: [6, 22],        // s: how long a meal lasts; when into it a bird has a go
  chance: 0.6,                          // the share of meals a bird has a go at (theft.js MEAL.chance)
  eye: [33, 60], eat: [150, 270],       // ticks: eyeing it off at their feet; pecking at the loot
  carry: [18, 34],                      // m it flies off with it
  shoo: 2.2,                            // m: a player this close to the thief and it's off (the meal saved)
  hours: [7, 19.5], kinds: ['sandwich', 'chips'],
  flyV: 7.5, from: 30, fromH: 6,
});
/** a seat's id on the wire's hashes: people.js seatKey -> u32 */
export const seatHash = key => strHash(key);
/** the meal on seat sh in window k: { k, t0, t1, kind, tryT (-1: no bird goes for it) } | null */
export function mealIn(seed, sh, k) {
  seed >>>= 0;
  if (rf(seed, NS.meal, sh, (k * 8 + 1) >>> 0) >= MEALS.p) return null;
  const dur = 30 * ri(seed, NS.meal, sh, (k * 8 + 2) >>> 0, MEALS.dur[0], MEALS.dur[1]);
  const t0 = k * MEALS.win + hash32(seed, DOMAIN.bird, NS.meal, sh, (k * 8 + 3) >>> 0) % (MEALS.win - dur);
  const h = worldHours(t0) % 24;
  if (h < MEALS.hours[0] || h >= MEALS.hours[1]) return null;
  const tries = rf(seed, NS.meal, sh, (k * 8 + 4) >>> 0) < MEALS.chance;
  return { k, sh, t0, t1: t0 + dur, kind: MEALS.kinds[hash32(seed, DOMAIN.bird, NS.meal, sh, (k * 8 + 5) >>> 0) % MEALS.kinds.length], tryT: tries ? t0 + 30 * ri(seed, NS.meal, sh, (k * 8 + 6) >>> 0, MEALS.tryAt[0], MEALS.tryAt[1]) : -1 };
}
/** the FLUSH id a player sends when they walk up on meal (sh, k)'s thief (never a bird group: plan.G is far below 0x80000) */
export const thiefId = (seed, sh, k) => (0x80000 | (hash32(seed >>> 0, DOMAIN.bird, NS.thiefId, sh, k >>> 0) & 0x7ffff)) >>> 0;
const WALKV = { ibis: 0.42, magpie: 0.9, crow: 1.0, currawong: 0.9, gull: 0.8 };
/** meal m's thief at the seat (x, z, facing hd): its species, the way in, the snatch and the getaway (ticks) - or null when
 *  no bird goes for it, or the meal is over before it could. W: the map (its raster); perches: [{ x, z, h }] near the seat
 *  (the canonical trees the birds perch in) */
export function theftPlan(seed, m, seat, W, perches = []) {
  seed >>>= 0;
  if (!m || m.tryT < 0) return null;
  const sh = m.sh, k = m.k, H = (p, lo, hi) => ri(seed, NS.theft, sh, (k * 32 + p) >>> 0, lo, hi), F = p => rf(seed, NS.theft, sh, (k * 32 + p) >>> 0);
  const sb = !!W.inSouthBank?.(seat.x, seat.z);
  const u = F(1), species = sb ? (u < 0.6 ? 'gull' : 'ibis') : u < 0.5 ? 'ibis' : u < 0.7 ? 'magpie' : u < 0.9 ? 'crow' : 'currawong';
  const ok = (x, z) => standOk(W, x, z);
  // from: one of the four nearest perches within 45 m (by hash), else 30 m off in a hashed way, 6 m up
  const near = perches.map((p, i) => ({ p, i, dd: d2(p.x, p.z, seat.x, seat.z) })).filter(o => o.dd < 45 * 45 && o.dd > 9).sort((a, b) => a.dd - b.dd || a.i - b.i).slice(0, 4);
  let S;
  if (near.length) { const p = near[H(2, 0, near.length - 1)].p; S = { x: p.x, z: p.z, h: p.h }; }
  else { const a = F(3) * TAU; S = { x: seat.x + Math.cos(a) * MEALS.from, z: seat.z + Math.sin(a) * MEALS.from, h: MEALS.fromH }; }
  // where it lands a few metres off, on its side; then the spot just in front of them (their feet), a little to one side
  const aIn = Math.atan2(S.x - seat.x, S.z - seat.z), r0 = 3 + F(4) * 2.5;
  let L = null;
  for (let q = 0; q < 6 && !L; q++) { const a = aIn + (F(5 + q) - 0.5) * 1.2 * q, x = seat.x + Math.sin(a) * r0, z = seat.z + Math.cos(a) * r0; if (ok(x, z)) L = { x, z }; }
  const side = F(11) < 0.5 ? -1 : 1, hd = seat.hd || 0;
  const at = { x: seat.x + Math.sin(hd) * 0.75 + Math.cos(hd) * side * 0.25, z: seat.z + Math.cos(hd) * 0.75 - Math.sin(hd) * side * 0.25 };
  L = L || { x: at.x + Math.sin(aIn) * 2, z: at.z + Math.cos(aIn) * 2 };
  // the getaway: off away from them with it, where it can stand, to eat it; then up and away to another tree
  const away = Math.atan2(at.x - seat.x, at.z - seat.z) + (F(12) - 0.5) * 1.4, dc = MEALS.carry[0] + F(13) * (MEALS.carry[1] - MEALS.carry[0]);
  let D = null;
  for (let q = 0; q < 8 && !D; q++) { const a = away + (q % 2 ? 1 : -1) * q * 0.35, x = seat.x + Math.sin(a) * dc, z = seat.z + Math.cos(a) * dc; if (ok(x, z)) D = { x, z }; }
  D = D || { x: L.x, z: L.z };
  const far = perches.map((p, i) => ({ p, i, dd: d2(p.x, p.z, D.x, D.z) })).filter(o => o.dd < 60 * 60 && o.dd > 64).sort((a, b) => a.dd - b.dd || a.i - b.i);
  let E;
  if (far.length) { const p = far[H(14, 0, Math.min(3, far.length - 1))].p; E = { x: p.x, z: p.z, h: p.h }; }
  else { const a = Math.atan2(D.x - seat.x, D.z - seat.z); E = { x: D.x + Math.sin(a) * MEALS.from, z: D.z + Math.cos(a) * MEALS.from, h: MEALS.fromH + 2 }; }
  const fl = (a, b) => 20 + Math.ceil(dist(a.x, a.z, b.x, b.z) / MEALS.flyV * 30);
  const T0 = m.tryT, F1 = fl(S, L), Wk = Math.max(6, Math.ceil(dist(L.x, L.z, at.x, at.z) / ((WALKV[species] || 0.8) * 0.9) * 30)), Ey = H(15, MEALS.eye[0], MEALS.eye[1]);
  const tS = T0 + F1 + Wk + Ey;
  if (tS >= m.t1) return null;                                     // (lunch was over before it got there)
  const F2 = fl(at, D), Q = H(16, MEALS.eat[0], MEALS.eat[1]), F3 = fl(D, E);
  return { key: `${sh}:${k}`, sh, k, id: thiefId(seed, sh, k), species, S, L, at, D, E, face: { x: seat.x, z: seat.z }, T0, tL: T0 + F1, tA: T0 + F1 + Wk, tS, tD: tS + F2, tE: tS + F2 + Q, end: tS + F2 + Q + F3, kind: m.kind, meal: m, seat };
}
/** the arc of a flight of length L m: up to 0.6 + L/4 m (max 4.5) over the line, highest half way */
const arc = (L, u) => Math.min(4.5, 0.6 + L * 0.25) * 4 * u * (1 - u);
const P0 = { x: 0, z: 0, h: 0 };
/** theft T's thief at tick (shoo: the tick a player walked up on it, or Infinity) -> out { vis, x, z, h (m above the ground),
 *  act ('fly' | 'walk' | 'hold' | 'eat'), loot (carrying it), dx, dz (its way), u (through a flight) } */
export function thiefAt(T, tick, shoo = Infinity, out = {}) {
  out.vis = false; out.loot = false; out.u = 0; out.dx = 0; out.dz = 0;
  if (tick < T.T0 || tick >= T.end) return out;
  // (a flight eases up to speed off the branch and down to a stop for the landing - a bird that hit the ground at full
  //  speed and stood was a stall on every screen)
  const fly = (a, ah, b, bh, t0, t1) => { const u = Math.min(1, Math.max(0, (tick - t0) / Math.max(1, t1 - t0))), k = smooth(u), L = dist(a.x, a.z, b.x, b.z); out.x = a.x + (b.x - a.x) * k; out.z = a.z + (b.z - a.z) * k; out.h = ah + (bh - ah) * k + arc(L, u); out.dx = b.x - a.x; out.dz = b.z - a.z; out.u = u; out.act = 'fly'; };
  if (shoo < T.tS && tick >= shoo) {
    // walked up on: up and away to its tree from where it was then (the meal saved)
    const was = thiefAt(T, shoo, Infinity, {}), F = 20 + Math.ceil(dist(was.x, was.z, T.E.x, T.E.z) / MEALS.flyV * 30);
    if (tick >= shoo + F) return out;
    P0.x = was.x; P0.z = was.z; fly(P0, was.h, T.E, T.E.h, shoo, shoo + F); out.vis = true; out.shooed = true;
    return out;
  }
  out.vis = true; out.shooed = false;
  if (tick < T.tL) fly(T.S, T.S.h, T.L, 0, T.T0, T.tL);
  else if (tick < T.tA) { const u = (tick - T.tL) / (T.tA - T.tL); out.x = T.L.x + (T.at.x - T.L.x) * u; out.z = T.L.z + (T.at.z - T.L.z) * u; out.h = 0; out.dx = T.at.x - T.L.x; out.dz = T.at.z - T.L.z; out.act = 'walk'; }
  else if (tick < T.tS) { out.x = T.at.x; out.z = T.at.z; out.h = 0; out.dx = T.face.x - T.at.x; out.dz = T.face.z - T.at.z; out.act = 'hold'; }
  else if (tick < T.tD) { fly(T.at, 0, T.D, 0, T.tS, T.tD); out.loot = true; }
  else if (tick < T.tE) { out.x = T.D.x; out.z = T.D.z; out.h = 0; out.dx = T.D.x - T.at.x; out.dz = T.D.z - T.at.z; out.act = 'eat'; out.loot = true; }
  else fly(T.D, 0, T.E, T.E.h, T.tE, T.end);
  return out;
}
