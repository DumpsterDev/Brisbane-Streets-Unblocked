// The river craft's schedule online (sync-world2, 2026-10-30; docs/online/SHARED_WORLD.md 4.3 "River craft"): every
// screen in a room puts the same kayaks, paddleboards, rowing crews, tinnies, runabouts, cruisers, jet skis, sailing
// boats, party boats and paddlewheelers in the same places on the Brisbane River, computed from the room's seed and
// world clock - nothing sent. Pure: no three.js, no Math.random (tools/test_river_sched.mjs runs it in Node).
//
//   const L = buildRiverLanes(net, play, seed, avoid)   net: src/ferry/route.js buildFerryNet's (open / clear: the water raster's own
//                                          distance field - the same on every device and in the room, whatever the bake);
//                                          play: W.meta.play; avoid: [{ x, z, r }] kept clear (the berths, where a
//                                          CityCat lies; the marina rows) -> { ok, center, tracks, fp }
//   craftAt(L, seed, t, x, z, r, out)      the scheduled craft within r m of (x, z) at world second t -> out (an array,
//                                          filled with pooled records { sid, type, variant, x, z, h, v, keep, tint, crew })
//   statics: the moorings (yachts swinging on their buoys) are part of the list (v 0)
//
// How: the river through the play area is one reach (a U from the William Jolly end round South Bank and Kangaroo Point
// to the Story Bridge end). Its centre line is traced once along the distance field's ridge. A TRACK is a loop: down the
// river at a fraction f of the half-width to one side of the centre (keeping to the right - starboard - the way it
// goes), round at the end, back up on the other side, round again. Each track has its own speed (one type or a few of
// alike speed), and its craft are spaced along the loop by hash (never closer than the track's gap), so craft on one
// track never meet and two tracks are far enough apart for the widest of their craft. The CityCats' channel down the
// middle (|f| < CHANNEL) is kept for the room's boats. A craft's place is (its offset along the loop + speed x world
// seconds) mod the loop's length: the same on every screen, at every frame rate, for a late joiner too.
// Integers decide (which craft, its type, its spacing: hashes); floats only place them (+ - * / sqrt).
import { hash32, hash01, DOMAIN, fingerprint } from './worldseed.js';

export const CHANNEL = 0.24;   // the middle |f| < this is the CityCats' (src/ferry: they run down the middle between terminals)
export const LANE_STEP = 8;    // m between the centre line's points
const PAD = 70;                // m in from the play area's edge the centre line ends (room for the turn round)


/** the tracks: [f (of the half-width, one side), speed (m/s), the types and their weights, the gap between two (m), the
 *  number of craft on the loop (the canonical desktop count; a phone draws a ranked subset)] */
export const TRACKS = Object.freeze([
  { f: 0.90, v: 1.0, types: { sup: 1 }, gap: 30, n: 40 },
  { f: 0.82, v: 1.55, types: { kayak: 3, kayak2: 1 }, gap: 26, n: 52 },
  { f: 0.73, v: 2.4, types: { dinghy: 2, houseboat: 1 }, gap: 60, n: 18 },
  { f: 0.64, v: 4.0, types: { eight: 1, four: 1 }, gap: 140, n: 8 },
  { f: 0.55, v: 4.8, types: { tinny: 5, rescue: 1 }, gap: 45, n: 40 },
  { f: 0.46, v: 2.9, types: { sailboat: 2, party: 1, tug: 1, heritage: 1 }, gap: 90, n: 18 },
  { f: 0.38, v: 9.0, types: { runabout: 3, jetski: 2 }, gap: 70, n: 28 },
  { f: 0.30, v: 5.2, types: { cruiser: 3, cruise: 1 }, gap: 110, n: 15 },
]);
// the tints (as src/river/traffic.js's palettes)
const HULL = [[0.95, 0.35, 0.12], [0.98, 0.78, 0.12], [0.16, 0.5, 0.86], [0.85, 0.14, 0.16], [0.18, 0.62, 0.36], [0.95, 0.95, 0.93], [0.1, 0.65, 0.7], [0.55, 0.25, 0.6]];
const BOAT = [[0.12, 0.2, 0.42], [0.1, 0.3, 0.55], [0.35, 0.4, 0.42], [0.16, 0.42, 0.28], [0.62, 0.12, 0.12], [0.82, 0.84, 0.86], [0.05, 0.05, 0.06]];
const SHELL = [[0.95, 0.95, 0.93], [0.98, 0.85, 0.2], [0.85, 0.85, 0.88]];
const PADDLE = new Set(['kayak', 'kayak2', 'sup']), ROW = new Set(['eight', 'four']);

/** the reach's centre line along the distance field's ridge -> [x0, z0, x1, z1, ...] (Float64Array), or null */
function traceCentre(net, play) {
  // a coarse grid (G m) over the play area less PAD: each water cell's clear water (m)
  const G = 8, gx0 = play[0] + PAD, gz0 = play[1] + PAD, GW = Math.floor((play[2] - PAD - gx0) / G), GH = Math.floor((play[3] - PAD - gz0) / G);
  if (GW < 4 || GH < 4) return null;
  const cl = new Float64Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) { const x = gx0 + (i + 0.5) * G, z = gz0 + (j + 0.5) * G; cl[j * GW + i] = net.open(x, z) ? net.clear(x, z) : 0; }
  // the ends: the widest water on the west column (the William Jolly end) and on the east one (the Story Bridge end)
  const widest = i => { let b = -1, bc = 4; for (let j = 0; j < GH; j++) if (cl[j * GW + i] > bc) { bc = cl[j * GW + i]; b = j * GW + i; } return b; };
  const s = widest(0), g = widest(GW - 1);
  if (s < 0 || g < 0) return null;
  // the cheapest way from one to the other, a step costing more the nearer the bank (1 + (40 / clear)^2): the middle
  // of the river - Dijkstra on a binary heap, ties by the cell's number (the same order on every engine)
  const N = GW * GH, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), hk = [], hv = [];
  const push = (k, v) => { let i = hk.length; hk.push(k); hv.push(v); while (i) { const p = (i - 1) >> 1; if (hk[p] < hk[i] || (hk[p] === hk[i] && hv[p] <= hv[i])) break; const tk = hk[p]; hk[p] = hk[i]; hk[i] = tk; const tv = hv[p]; hv[p] = hv[i]; hv[i] = tv; i = p; } };
  const pop = () => { const top = hv[0], lk = hk.pop(), lv = hv.pop(); if (hk.length) { hk[0] = lk; hv[0] = lv; let i = 0; const n = hk.length; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < n && (hk[l] < hk[m] || (hk[l] === hk[m] && hv[l] < hv[m]))) m = l; if (r < n && (hk[r] < hk[m] || (hk[r] === hk[m] && hv[r] < hv[m]))) m = r; if (m === i) break; const tk = hk[m]; hk[m] = hk[i]; hk[i] = tk; const tv = hv[m]; hv[m] = hv[i]; hv[i] = tv; i = m; } } return top; };
  dist[s] = 0; push(0, s);
  const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
  while (hk.length) {
    const d0 = hk[0], c = pop(); if (d0 > dist[c]) continue; if (c === g) break;
    const ci = c % GW, cj = (c - ci) / GW;
    for (let k = 0; k < 8; k++) {
      const i = ci + DI[k], j = cj + DJ[k]; if (i < 0 || j < 0 || i >= GW || j >= GH) continue;
      const q = j * GW + i, w = cl[q]; if (w < 2) continue;
      const r = 40 / w, nd = d0 + DL[k] * (1 + r * r);
      if (nd < dist[q]) { dist[q] = nd; prev[q] = c; push(nd, q); }
    }
  }
  if (prev[g] < 0) return null;
  const path = []; for (let c = g; c >= 0; c = prev[c]) path.push(c);
  path.reverse();
  // smoothed (+-4 cells), then resampled every LANE_STEP m
  const raw = path.map(c => [gx0 + ((c % GW) + 0.5) * G, gz0 + (Math.floor(c / GW) + 0.5) * G]);
  const sm = raw.map((_, i) => { let x = 0, z = 0, n = 0; for (let k = Math.max(0, i - 4); k <= Math.min(raw.length - 1, i + 4); k++) { x += raw[k][0]; z += raw[k][1]; n++; } return [x / n, z / n]; });
  const out = [sm[0][0], sm[0][1]]; let carry = 0;
  for (let i = 1; i < sm.length; i++) {
    const ax = sm[i - 1][0], az = sm[i - 1][1], dx = sm[i][0] - ax, dz = sm[i][1] - az, l = Math.sqrt(dx * dx + dz * dz);
    let u = LANE_STEP - carry;
    while (u <= l) { out.push(ax + dx * u / l, az + dz * u / l); u += LANE_STEP; }
    carry = l - (u - LANE_STEP);
  }
  return out.length >= 40 ? Float64Array.from(out) : null;
}

/** a loop: down the centre line at +f of the half-width (to the right of the way down), round, back up at the other
 *  side, round -> { p: Float64Array [x, z, ...], cum: Float64Array, len } */
function buildLoop(net, C, f, avoid) {
  const n = C.length / 2, side = [], back = [];
  const halfW = new Float64Array(n);
  for (let i = 0; i < n; i++) halfW[i] = net.clear(C[i * 2], C[i * 2 + 1]);
  // the half-width smoothed along the line (a pier beside the centre line is a dip, not the river narrowing)
  const hw = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0, k = 0; for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) { s += halfW[j]; k++; } hw[i] = s / k; }
  const RX = new Float64Array(n), RZ = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let tx = C[b * 2] - C[a * 2], tz = C[b * 2 + 1] - C[a * 2 + 1]; const l = Math.sqrt(tx * tx + tz * tz) || 1; tx /= l; tz /= l;
    RX[i] = tz; RZ[i] = -tx;   // (the right of the way down: heading atan2(tx, tz), its right (cos h, -sin h) = (tz, -tx))
  }
  // the offsets: f of the half-width less 6 m (so the tracks keep their order and spacing where the river narrows), held
  // in towards the middle where the water is not open (a pier) or a berth / a marina row is (avoid: [{ x, z, r }] - a
  // CityCat lying at its pontoon), then smoothed (a gentle swing out round them, not a kink)
  const offs = sgn => {
    const o = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let v = f * Math.max(0, hw[i] - 6);
      for (let k = 0; k < 24; k++) {
        const x = C[i * 2] + RX[i] * v * sgn, z = C[i * 2 + 1] + RZ[i] * v * sgn;
        let bad = !net.open(x, z) || net.clear(x, z) < 3;
        for (let q = 0; q < avoid.length && !bad; q++) { const A = avoid[q], dx = x - A.x, dz = z - A.z; if (dx * dx + dz * dz < A.r * A.r) bad = true; }
        if (!bad) break;
        v *= 0.9;
      }
      o[i] = v;
    }
    // (smoothed by the least of each window: in round a berth from 6 points either side, eased)
    const m = new Float64Array(n), s = new Float64Array(n);
    for (let i = 0; i < n; i++) { let v = o[i]; for (let j = Math.max(0, i - 6); j <= Math.min(n - 1, i + 6); j++) if (o[j] < v) v = o[j]; m[i] = v; }
    for (let i = 0; i < n; i++) { let t = 0, k = 0; for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) { t += m[j]; k++; } s[i] = t / k; }
    return s;
  };
  const oR = offs(1), oL = offs(-1);
  for (let i = 0; i < n; i++) side.push(C[i * 2] + RX[i] * oR[i], C[i * 2 + 1] + RZ[i] * oR[i]);
  for (let i = n - 1; i >= 0; i--) back.push(C[i * 2] - RX[i] * oL[i], C[i * 2 + 1] - RZ[i] * oL[i]);
  // the turn at each end: a half circle about the centre line's end, ahead of it
  const turn = (i, from, to, out) => {
    const cx = C[i * 2], cz = C[i * 2 + 1], ax = from[0] - cx, az = from[1] - cz, bx = to[0] - cx, bz = to[1] - cz;
    const r = Math.sqrt(ax * ax + az * az);
    let tx = i ? C[i * 2] - C[i * 2 - 2] : C[0] - C[2], tz = i ? C[i * 2 + 1] - C[i * 2 - 1] : C[1] - C[3]; const tl = Math.sqrt(tx * tx + tz * tz) || 1; tx /= tl; tz /= tl;
    // (t: the end's own way out - on from the line's last point, back from its first)
    // how far ahead the turn may reach (the whole half circle on open water): r, less while it is not
    let k2 = 1;
    for (let q = 0; q < 8; q++) {
      let okAll = true;
      for (let k = 1; k < 12 && okAll; k++) { const th = Math.PI * k / 12, x = cx + (ax * (1 + Math.cos(th)) + bx * (1 - Math.cos(th))) * 0.5 + tx * r * Math.sin(th) * k2, z = cz + (az * (1 + Math.cos(th)) + bz * (1 - Math.cos(th))) * 0.5 + tz * r * Math.sin(th) * k2; if (!net.open(x, z) || net.clear(x, z) < 3) okAll = false; }
      if (okAll) break;
      k2 *= 0.7;
    }
    for (let k = 1; k < 12; k++) {
      const th = Math.PI * k / 12;
      out.push(cx + (ax * (1 + Math.cos(th)) + bx * (1 - Math.cos(th))) * 0.5 + tx * r * Math.sin(th) * k2, cz + (az * (1 + Math.cos(th)) + bz * (1 - Math.cos(th))) * 0.5 + tz * r * Math.sin(th) * k2);
    }
  };
  const p = [];
  for (let i = 0; i < side.length; i++) p.push(side[i]);
  turn(n - 1, [side[side.length - 2], side[side.length - 1]], [back[0], back[1]], p);
  for (let i = 0; i < back.length; i++) p.push(back[i]);
  turn(0, [back[back.length - 2], back[back.length - 1]], [side[0], side[1]], p);
  const P = Float64Array.from(p), m = P.length / 2, cum = new Float64Array(m + 1);
  for (let i = 1; i <= m; i++) { const a = (i - 1) % m, b = i % m, dx = P[b * 2] - P[a * 2], dz = P[b * 2 + 1] - P[a * 2 + 1]; cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dz * dz); }
  return { p: P, cum, len: cum[m], n: m };
}

/** the craft of track T: their offsets along the loop (m) and kinds, by hash of (seed, track, slot) - never closer than the
 *  gap: each slot's share of the loop with its place jittered inside it */
function dealTrack(seed, ti, T, loop) {
  const out = [], n = Math.min(T.n, Math.floor(loop.len / T.gap));
  const share = loop.len / n, names = Object.keys(T.types); let tw = 0; for (const k of names) tw += T.types[k];
  for (let j = 0; j < n; j++) {
    const h = hash32(seed, DOMAIN.river, ti, j);
    const jit = (hash01(seed, DOMAIN.river, ti, j, 1) * (share - T.gap)) || 0;
    let w = (h % 1000) / 1000 * tw, type = names[names.length - 1];
    for (const k of names) { if (w < T.types[k]) { type = k; break; } w -= T.types[k]; }
    const pal = PADDLE.has(type) ? HULL : ROW.has(type) ? SHELL : BOAT, c = pal[(h >>> 10) % pal.length];
    out.push({ sid: (ti << 8) | j, type, s0: j * share + jit, tint: { r: c[0], g: c[1], b: c[2] }, alt: (h >>> 16) & 1, rank: hash01(seed, DOMAIN.rank, DOMAIN.river, (ti << 8) | j) });
  }
  return out;
}

/** the reach's centre line and the tracks' loops, once (a few ms) -> { ok, center, tracks: [{ f, v, loop, craft }], fp } */
export function buildRiverLanes(net, play, seed = 0, avoid = []) {
  const center = net ? traceCentre(net, play) : null;
  if (!center) return { ok: false, center: null, tracks: [], fp: 0 };
  const tracks = TRACKS.map((T, ti) => { const loop = buildLoop(net, center, T.f, avoid); return { ...T, ti, loop, craft: dealTrack(seed, ti, T, loop) }; });
  const fp = fingerprint(center.length, ...tracks.map(t => Math.round(t.loop.len * 10)));
  return { ok: true, center, tracks, fp, seed };
}
/** deal the tracks' craft again for another room seed (the lanes stay) */
export function reseed(L, seed) { if (!L.ok || L.seed === seed) return L; L.seed = seed; for (const T of L.tracks) T.craft = dealTrack(seed, T.ti, T, T.loop); return L; }

/** where on loop at arc s: into o { x, z, h (heading, to draw), seg } (binary search; h from the segment) */
function at(loop, s, o) {
  const len = loop.len; s = s - Math.floor(s / len) * len;
  const c = loop.cum; let lo = 0, hi = loop.n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
  const a = lo % loop.n, b = (lo + 1) % loop.n, P = loop.p, seg = c[lo + 1] - c[lo] || 1, u = (s - c[lo]) / seg;
  const dx = P[b * 2] - P[a * 2], dz = P[b * 2 + 1] - P[a * 2 + 1];
  o.x = P[a * 2] + dx * u; o.z = P[a * 2 + 1] + dz * u; o.h = Math.atan2(dx, dz);
  return o;
}
/** heading at s, eased over a few metres either side (the drawn turn - a polyline's corners would snap) */
function headAt(loop, s, o, tmp) {
  at(loop, s + 3, tmp); const fx = tmp.x, fz = tmp.z; at(loop, s - 3, tmp);
  o.h = Math.atan2(fx - tmp.x, fz - tmp.z);
  return o;
}

const _tmp = { x: 0, z: 0, h: 0 }, POOL = [];
/** the scheduled craft within r m of (x, z) at world second t (fraction: a phone's share beyond `near` m) -> out */
export function craftAt(L, t, x, z, r, out, fraction = 1, near = 35) {
  for (const c of out) POOL.push(c);
  out.length = 0;
  if (!L?.ok) return out;
  const r2 = r * r;
  for (const T of L.tracks) {
    const loop = T.loop, run = T.v * t;
    for (const k of T.craft) {
      const o = POOL.pop() || {};
      at(loop, k.s0 + run, o);
      const dx = o.x - x, dz = o.z - z, d2 = dx * dx + dz * dz;
      if (d2 > r2 || (k.rank >= fraction && d2 > near * near)) { POOL.push(o); continue; }
      headAt(loop, k.s0 + run, o, _tmp);
      o.sid = k.sid; o.type = k.type; o.alt = k.alt; o.v = T.v; o.tint = k.tint; o.track = T.ti; o.d = Math.sqrt(d2); o.floatFrom = undefined;   // (floatFrom: src/river/traffic.js puts its capsized records in this list, and they come back through the pool)
      out.push(o);
    }
  }
  return out;
}
/** one craft's place at world second t (for a frame between steps) -> o */
export function placeOf(L, sid, t, o) {
  const T = L.tracks[sid >> 8], k = T?.craft[sid & 255];
  if (!k) return null;
  at(T.loop, k.s0 + T.v * t, o); headAt(T.loop, k.s0 + T.v * t, o, _tmp);
  o.v = T.v;
  return o;
}

// ---------------------------------------------------------------- a rammed craft (STREET CAPSIZE: src/multiplayer/wild.js river)
// A player on a jet ski rams a craft: its crew go in. From the capsize's world second tc the craft floats empty where it
// was (every screen the same: placeOf(tc)) for FLOAT_S, then it is gone until it would next come round the loop's start
// (the turn at the William Jolly end, out past the play area's paddlers): back on its lane there, crewed again.
export const FLOAT_S = 75;
/** -> 'float' | 'gone' | null (on its lane) for craft sid capsized at tc, at world second t */
export function capsizeState(L, sid, tc, t) {
  if (!(tc <= t)) return null;
  if (t - tc < FLOAT_S) return 'float';
  const T = L.tracks[sid >> 8], k = T?.craft[sid & 255]; if (!k) return null;
  const len = T.loop.len, s1 = k.s0 + T.v * (tc + FLOAT_S), wrap = (Math.floor(s1 / len) + 1) * len;   // (the next pass of the loop's start after it floated)
  return k.s0 + T.v * t < wrap ? 'gone' : null;
}
