// The people at the stations (2026-11-07, the owner: "people walking inside the station, walking the platform normal, going inside, waiting for the train, just normal"). No state of their own and nothing
// sent: each train's stop has its passengers (src/rail/passengers.js), and each of them is a pure function of the service's clock, on every screen and from whenever you came: they come in from the street, along the
// concourse and down the stairs (data/rail/people.json, tools/rail/build_people_paths.mjs: walked routes and lines clear of every solid, the same on a phone's bake and a desktop's), wait behind the yellow line near where
// their door will stop, or on a bench, and get on when the door opens, after those getting off. Those getting off walk to the stairs and out. Nobody leaves those lines, so nobody walks on a track.
//   const F = createFlow({ net, svc, paths, Q, lookOf, phone, lite })
//   F.update(px, pz)                     twice a second or so: which trains' stops are near you
//   F.onEvents(events)                   each step: the service's events
//   F.collect(D, cam, bodies, at)        each frame: everyone in reach to src/rail/peopledraw.js (bodies: [x, y, z...], who they step round; at: the frame's own moment on the service's clock, which moves in 30 Hz steps)
//   F.hit(key, t, fx, fz) / F.nearest(x, z, r, y)    someone struck: they stagger and run for the way out (online: RAIL hit, every screen)
//   F.counts() -> { visits, active, onPlatform, walking, waiting, sitting }
// Pure: tools/test_rail_people.mjs runs a day of it.
import { hash3, PAX } from './passengers.js';
import { doorTimes } from './doors.js';
import { pathAt } from './net.js';

export const FLOW = Object.freeze({
  lead: 300,          // s before their train the earliest come onto the platform
  after: 210,         // s a stop stays looked at after the train has gone (the last ones walking out)
  range: 300,         // m from a station its people are worked out
  walk: [1.12, 1.5],  // m/s
  stairs: 0.45,       // a stair takes this much longer per unit of slope
  benchShare: 0.3, pairShare: 0.14, pauseShare: 0.2,
  flee: 3.7,          // m/s, running off
  share: { peak: 0.62, day: 0.42, night: 0.8 },   // how many of a train's people you see walking in and out: thirteen trains' people are about at any time at Roma St, all of them would be a crush at noon
  shareBy: { south_bank: 1.5, south_brisbane: 1.5 },   // (two tracks, not four to six: at the same share their platforms stood empty between trains. ESTIMATED; South Bank's real 60,000 a week comes to about this)
  clipBlend: 0.25,
  watch: 22,          // s before it stops those waiting look up the line for it
});

// ---- polylines: x, z, y, the distance walked d and the time-weighted distance t (a stair is slower), with a remembered segment so a walk along one is no search
function makePath(raw) {
  // (a corner of the line rounded: people walk round a turn, they don't pivot on the spot and set off the new way)
  const flat = [raw[0], raw[1], raw[2]], N0 = raw.length / 3;
  for (let i = 1; i < N0 - 1; i++) {
    const x = raw[i * 3], y = raw[i * 3 + 1], z = raw[i * 3 + 2], ax = x - raw[i * 3 - 3], az = z - raw[i * 3 - 1], bx = raw[i * 3 + 3] - x, bz = raw[i * 3 + 5] - z, la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    const turn = la > 0.2 && lb > 0.2 ? 1 - (ax * bx + az * bz) / (la * lb) : 0;
    if (turn < 0.03) { flat.push(x, y, z); continue; }
    const r = Math.min(0.9, la * 0.45, lb * 0.45), ya = y + (raw[i * 3 - 2] - y) * r / la, yb = y + (raw[i * 3 + 4] - y) * r / lb;
    const sx = x - ax / la * r, sz = z - az / la * r, ex = x + bx / lb * r, ez = z + bz / lb * r;
    for (let k = 0; k <= 4; k++) { const u = k / 4, v = 1 - u; flat.push(v * v * sx + 2 * u * v * x + u * u * ex, v * v * ya + 2 * u * v * y + u * u * yb, v * v * sz + 2 * u * v * z + u * u * ez); }
  }
  flat.push(raw[N0 * 3 - 3], raw[N0 * 3 - 2], raw[N0 * 3 - 1]);
  const n = flat.length / 3, x = new Float32Array(n), z = new Float32Array(n), y = new Float32Array(n), d = new Float32Array(n), t = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = flat[i * 3]; y[i] = flat[i * 3 + 1]; z[i] = flat[i * 3 + 2]; if (i) { const l = Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]); d[i] = d[i - 1] + l; t[i] = t[i - 1] + l * (1 + FLOW.stairs * Math.min(1.2, Math.abs(y[i] - y[i - 1]) / (l || 1))); } }
  return { n, x, z, y, d, t, len: d[n - 1] || 0, tlen: t[n - 1] || 0, seg: 0 };
}
function atT(P, tw, o) {             // tw: along the weighted length -> o.x, o.y, o.z, o.d
  let i = P.seg, t = P.t;
  if (tw <= 0) { o.x = P.x[0]; o.y = P.y[0]; o.z = P.z[0]; o.d = 0; return o; }
  if (tw >= P.tlen) { const e = P.n - 1; o.x = P.x[e]; o.y = P.y[e]; o.z = P.z[e]; o.d = P.len; return o; }
  while (i > 0 && t[i] > tw) i--;
  while (i < P.n - 2 && t[i + 1] < tw) i++;
  P.seg = i;
  const u = (tw - t[i]) / ((t[i + 1] - t[i]) || 1);
  o.x = P.x[i] + (P.x[i + 1] - P.x[i]) * u; o.y = P.y[i] + (P.y[i + 1] - P.y[i]) * u; o.z = P.z[i] + (P.z[i + 1] - P.z[i]) * u; o.d = P.d[i] + (P.d[i + 1] - P.d[i]) * u;
  return o;
}
function atD(P, dd, o) {             // by distance (the look ahead)
  if (dd >= P.len) { const e = P.n - 1; o.x = P.x[e]; o.z = P.z[e]; return o; }
  let lo = 0, hi = P.n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P.d[m] <= dd) lo = m; else hi = m; }
  const u = (dd - P.d[lo]) / ((P.d[hi] - P.d[lo]) || 1);
  o.x = P.x[lo] + (P.x[hi] - P.x[lo]) * u; o.z = P.z[lo] + (P.z[hi] - P.z[lo]) * u;
  return o;
}
const _a = { x: 0, y: 0, z: 0, d: 0 }, _b = { x: 0, z: 0 };

export function createFlow({ net, svc, paths, Q, lookOf, phone = false, lite = false, range = 0 }) {
  const cars = net.ngr.cars;
  const faces = new Map();           // 'station/ref' -> a face with its spine's lengths worked out
  for (const [key, S] of Object.entries(paths || {})) for (const [ref, F] of Object.entries(S.faces)) {
    const cum = [0]; for (let i = 0; i + 1 < F.spine.length; i++) cum.push(cum[i] + Math.hypot(F.spine[i + 1][0] - F.spine[i][0], F.spine[i + 1][1] - F.spine[i][1]));
    const wl = {}; for (const w of F.ways) { const W = S.ways[w]; let L = 0; for (let i = 0; i + 1 < W.length; i++) L += Math.hypot(W[i + 1][0] - W[i][0], W[i + 1][1] - W[i][1]); wl[w] = L; }
    faces.set(key + '/' + ref, { ...F, key, cum, wl, W: S.ways, len: cum[cum.length - 1] });
  }
  const R_DRAW = range || (lite ? 45 : phone ? 60 : 110);
  const stations = Object.keys(paths || {}).map(k => net.station(k)).filter(Boolean);
  const visits = new Map();
  const hits = new Map();            // person key -> { t, fx, fz }
  let px = 0, pz = 0;

  // ---- walking along a face: its spine from arc c0 to c1, a lane to the left of the way you're going (people keep left, so those coming the other way are on the other side)
  function spineInto(F, c0, c1, lane, out) {
    const S = F.spine, cum = F.cum, fwd = c1 >= c0, s = fwd ? 1 : -1;
    const lat = (i, dx, dz) => {
      // room this side: [x, z, left, right] along the spine's own direction; walking back along it, left is its right
      const w = fwd ? S[i][2] : S[i][3], o = Math.min(lane, Math.max(0, w - 0.1)), L = Math.hypot(dx, dz) || 1;
      return [dz / L * o, -dx / L * o];
    };
    const n = S.length;
    // the vertices strictly between c0 and c1
    const idx = [];
    if (fwd) { for (let i = 0; i < n; i++) if (cum[i] > c0 + 0.05 && cum[i] < c1 - 0.05) idx.push(i); }
    else for (let i = n - 1; i >= 0; i--) if (cum[i] < c0 - 0.05 && cum[i] > c1 + 0.05) idx.push(i);
    const point = c => { let i = 0; while (i < n - 2 && cum[i + 1] < c) i++; const u = (c - cum[i]) / ((cum[i + 1] - cum[i]) || 1); return [S[i][0] + (S[i + 1][0] - S[i][0]) * u, S[i][1] + (S[i + 1][1] - S[i][1]) * u, i]; };
    const A = point(c0), B = point(c1);
    const pts = [[A[0], A[1], A[2]], ...idx.map(i => [S[i][0], S[i][1], i]), [B[0], B[1], B[2]]];
    for (let q = 0; q < pts.length; q++) {
      const a = pts[Math.max(0, q - 1)], b = pts[Math.min(pts.length - 1, q + 1)], [ox, oz] = lat(pts[q][2], b[0] - a[0], b[1] - a[1]);
      out.push(pts[q][0] + ox, F.y, pts[q][1] + oz);
    }
    return s;
  }
  function wayInto(F, name, rev, lane, out) {
    const W = F.W[name], n = W.length;
    for (let q = 0; q < n; q++) {
      const v = W[rev ? n - 1 - q : q], a = W[rev ? n - 1 - Math.max(0, q - 1) : Math.max(0, q - 1)], b = W[rev ? n - 1 - Math.min(n - 1, q + 1) : Math.min(n - 1, q + 1)];
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, room = rev ? v[4] : v[3], o = Math.min(lane, Math.max(0, room - 0.08));
      out.push(v[0] + dz / L * o, v[2], v[1] - dx / L * o);
    }
  }
  /** from the street to a place on the face at arc c, the place last */
  function pathIn(F, way, c, x, z, y, lane) {
    const out = [];
    wayInto(F, way, false, lane, out);
    const land = F.land.pts; for (let i = 1; i < land.length; i++) out.push(land[i][0], F.y, land[i][1]);
    spineInto(F, F.land.c, c, lane, out);
    out.push(x, y, z);
    return makePath(out);
  }
  /** from a place on the face at arc c to the street */
  function pathOut(F, way, c, x, z, y, lane) {
    const out = [x, y, z];
    spineInto(F, c, F.land.c, lane, out);
    const land = F.land.pts; for (let i = land.length - 1; i >= 1; i--) out.push(land[i][0], F.y, land[i][1]);
    wayInto(F, way, true, lane, out);
    return makePath(out);
  }
  function pathTo(F, c0, x0, z0, y0, c1, x1, z1, y1, lane) {
    const out = [x0, y0, z0];
    if (Math.abs(c1 - c0) > 0.3) spineInto(F, c0, c1, lane, out);
    out.push(x1, y1, z1);
    return makePath(out);
  }

  // a train on a route (the real platforms: tr.T is its route, src/rail/net.js routes) stands where the line track's own stop is on a face it
  // shares with it: its people are that track's (the paths are made per line track: tools/rail/build_people_paths.mjs). Only where the two
  // stop marks are within a metre - a turn-back standing elsewhere on the face has none (2026-11-08: South Bank had nobody, its trains all routes)
  const keyMemo = new Map(), _ra = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false }, _rb = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  function stopKey(F, T, stop) {
    if (F.stops[T.id]) return T.id;
    const mk = T.id + '/' + stop.station + '/' + stop.platform;
    if (keyMemo.has(mk)) return keyMemo.get(mk);
    let key = null;
    for (const id of Object.keys(F.stops)) {
      const L = net.track(id), ls = L?.stops?.find(q => q.station === stop.station && q.platform === stop.platform);
      if (!ls) continue;
      pathAt(T, stop.s, _ra); pathAt(L, ls.s, _rb);
      if (Math.hypot(_ra.x - _rb.x, _ra.z - _rb.z) < 1) { key = id; break; }
    }
    keyMemo.set(mk, key);
    return key;
  }
  // keeping left, so those coming the other way are a good half metre across; how far over is their own (not their pace: the same pace in the same lane walks in step through each other for a hundred metres)
  const laneOf = (hs, id) => 0.26 + 0.6 * hash3(id, 3, 45);
  // ---- one train's stop: its people
  function makeVisit(tr, j) {
    const stop = tr.P.stops[j], F = faces.get(stop.station + '/' + stop.platform), key = F ? stopKey(F, tr.T, stop) : null;
    if (!key) return null;
    const list = F.stops[key], V = { lineId: key, key: tr.id * 16 + j, id: tr.id, j, tr, T: tr.T, F, st: stop.station, A0: tr.arr[j], D: tr.D, dw: tr.dwell[j], times: doorTimes(tr.dwell[j]), people: [], done: false };
    const taken = new Set(), benches = new Set();
    const share = (tr.peak ? FLOW.share.peak : (tr.hour ?? 12) >= 20 || (tr.hour ?? 12) < 6 ? FLOW.share.night : FLOW.share.day) * (FLOW.shareBy[stop.station] ?? 1);
    const cls = Math.floor(tr.arr[j] / 150) % 4;      // (a train's people wait on spots of their own: the next train's, there at the same time, are on others)
    const spots = F.spots;
    const spotNear = (s, skip) => {
      // the nearest free spot to s (spots sorted by s)
      let lo = 0, hi = spots.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (spots[m][3] < s) lo = m + 1; else hi = m; }
      for (let r = skip; r < spots.length; r++) {
        const a = spots[lo + r], b = spots[lo - r - 1];
        if (a && ((lo + r) % 4) === cls && !taken.has(lo + r)) { taken.add(lo + r); return a; }
        if (b && ((lo - r - 1 + 400) % 4) === cls && !taken.has(lo - r - 1)) { taken.add(lo - r - 1); return b; }
      }
      return null;
    };
    const benchNear = (x, z, r) => { let best = -1, bd = r; for (let i = 0; i < F.seats.length; i++) { if (benches.has(i) || i % 4 !== cls) continue; const q = F.seats[i], d = Math.hypot(q[0] - x, q[1] - z); if (d < bd) { bd = d; best = i; } } if (best >= 0) benches.add(best); return best >= 0 ? F.seats[best] : null; };
    for (let k = 0; k < cars.length; k++) {
      const P = Q.plan(tr, j, k);
      for (const m of P.on) {
        const door = list[k * 2 + m.door]; if (!door || door[2] < 0) continue;
        const id = pid(tr.id, j, k, m.i, m.stand), h = hash3(id % 65536, id / 65536 | 0, 41), hs = hash3(id % 65536, id / 65536 | 0, 43);
        if (hash3(id % 65536, id / 65536 | 0, 73) > share) continue;
        const p = { V, id, kind: 0, k, m, door, look: lookOf(tr, id), speed: FLOW.walk[0] + (FLOW.walk[1] - FLOW.walk[0]) * hs, lane: laneOf(hs, id), P1: null, P2: null, P3: null };
        p.way = F.ways[Math.floor(hash3(id, 5, 47) * F.ways.length) % F.ways.length];
        p.lead = 25 + (FLOW.lead - 25) * h * h;       // (more of them close to the train than long before it)
        const bench = hash3(id, 7, 49) < FLOW.benchShare && p.lead > 80 ? benchNear(door[0], door[1], 16) : null;
        if (bench) { p.bench = bench; p.c = bench[5]; }
        else {
          const sp = spotNear(sOfDoor(F, door), 0); if (!sp) continue;
          p.spot = sp; p.c = sp[2];
        }
        p.yaw = hash3(id, 11, 51) * 0.7 - 0.35;
        p.pause = hash3(id, 13, 53) < FLOW.pauseShare ? 6 + hash3(id, 15, 55) * 10 : 0;
        // (a crowded platform's last spot can be a walk from their door: they're there soon enough to walk it, the same on every screen)
        { const px0 = p.bench ? p.bench[3] : p.spot[0], pz0 = p.bench ? p.bench[4] : p.spot[1]; p.lead = Math.max(p.lead, Math.hypot(px0 - door[0], pz0 - door[1]) * 2 / 1.32 - m.t + 3); }
        const est = F.wl[p.way] + Math.abs(p.c - F.land.c) + (F.land.pts.length - 1) * 2;
        p.t1 = V.A0 - p.lead; p.t0 = p.t1 - est / p.speed - p.pause;
        // (the one who runs for it: on the platform with a few seconds to go, flat out from the street. The door stops on them, src/rail/doors.js)
        if (m.late) { p.pause = 0; p.bench = null; if (!p.spot) { const sp = spotNear(sOfDoor(F, door), 0); if (!sp) continue; p.spot = sp; p.c = sp[2]; } p.t1 = V.A0 + m.t - Math.hypot(p.spot[0] - door[0], p.spot[1] - door[1]) * 1.4 / FLOW.flee - 0.2; p.t0 = p.t1 - est / FLOW.flee; }
        V.people.push(p);
      }
      for (const m of P.off) {
        const door = list[k * 2 + m.door]; if (!door || door[2] < 0) continue;
        const id = pid(tr.id, j, k, m.i, m.stand), hs = hash3(id, 17, 57);
        if (hash3(id % 65536, id / 65536 | 0, 73) > share) continue;
        V.people.push({ V, id, kind: 1, k, m, door, look: lookOf(tr, id), speed: FLOW.walk[0] + (FLOW.walk[1] - FLOW.walk[0]) * hs + 0.05, lane: laneOf(hs, id), way: F.ways[Math.floor(hash3(id, 21, 61) * F.ways.length) % F.ways.length], P3: null, c: door[2] });
      }
    }
    // (now and then two of them wait together, side by side and talking)
    let prev = null;
    for (const p of V.people) {
      if (p.kind !== 0 || !p.spot || p.m.late) continue;
      if (prev && prev.m.door === p.m.door && prev.k === p.k && hash3(p.id, 23, 63) < FLOW.pairShare * 2) {
        // (the spot next to their mate's, whoever's class it is, and both a little towards each other: the middle of two clear spots is clear)
        const a = prev.spot; let q = null, qd = 2.3, qi = -1;
        for (let i = 0; i < spots.length; i++) { const c = spots[i]; if (c === a || taken.has(i)) continue; const d = Math.hypot(c[0] - a[0], c[1] - a[1]); if (d < qd) { qd = d; q = c; qi = i; } }
        if (q) {
          taken.add(qi);
          const f = Math.max(0, (qd - 0.85) / 2) / qd;
          prev.spot = [a[0] + (q[0] - a[0]) * f, a[1] + (q[1] - a[1]) * f, a[2], a[3]];
          p.spot = [q[0] + (a[0] - q[0]) * f, q[1] + (a[1] - q[1]) * f, q[2], q[3]]; p.c = q[2];
          p.t1 = prev.t1; p.t0 = prev.t0; p.way = prev.way; p.friend = prev; prev.friend = p;
          p.pause = prev.pause; p.speed = prev.speed; prev.lane = 0.8; p.lane = 0.3;   // (they came together: side by side, at one pace, not one through the other)
          prev = null;
          continue;
        }
      }
      prev = p;
    }
    return V;
  }
  const sOfDoor = (F, door) => { if (door[5] !== undefined) return door[5]; let best = 0, bd = Infinity; for (const s of F.spots) { const d = Math.hypot(s[0] - door[0], s[1] - door[1]); if (d < bd) { bd = d; best = s[3]; } } door[5] = best; return best; };
  /** a person's number: the same on every screen, the same on the platform as in the seat */
  function pid(tid, j, k, i, stand) { return tid * 4096 + (k * 2 + (stand ? 1 : 0)) * 128 + i; }

  /** the trains' events: a trip retired still has its stop's people walking out (a screen that came late gets these in its first step: the same people) */
  function onEvents(events) {
    if (!events) return;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]; if (ev.kind !== 'retire') continue;
      const tr = ev.trip;
      for (let j = 0; j < tr.nStops; j++) {
        const stop = tr.P.stops[j]; if (stop.hidden) continue;
        const st = net.station(stop.station); if (!st || !paths?.[stop.station] || Math.hypot(px - st.x, pz - st.z) >= FLOW.range) continue;
        const key = tr.id * 16 + j; if (visits.has(key)) continue;
        if (svc.now > tr.arr[j] + tr.D + tr.dwell[j] + FLOW.after) continue;
        const V = makeVisit(tr, j); if (V) visits.set(key, V);
      }
    }
  }
  function update(x, z) {
    px = x; pz = z;
    const now = svc.now;
    for (const st of stations) {
      const near = Math.hypot(x - st.x, z - st.z) < FLOW.range;
      if (!near) { for (const [k, V] of visits) if (V.st === st.key) visits.delete(k); continue; }
      for (const tr of svc.trips) {
        for (let j = 0; j < tr.nStops; j++) {
          const stop = tr.P.stops[j];
          if (stop.station !== st.key || stop.hidden) continue;
          const key = tr.id * 16 + j;
          if (visits.has(key)) continue;
          const A = tr.arr[j] + tr.D;
          if (now < A - FLOW.lead - 200 || now > A + tr.dwell[j] + FLOW.after) continue;
          const V = makeVisit(tr, j); if (V) visits.set(key, V);
        }
      }
    }
    for (const [k, V] of visits) {
      // (solo, a train held or skipped: its stop moves with it. Online D is fixed when it's planned)
      if (V.tr.live && V.tr.id === V.id) V.D = V.tr.D;
      if (now > V.A0 + V.D + V.dw + FLOW.after) visits.delete(k);
    }
  }

  // ---- where one person is now -> false if they're not on the station's floors now (not come yet, on the train, gone)
  const O = { x: 0, y: 0, z: 0, h: 0, clip: 'Walk', phase: 0, clipB: null, phaseB: 0, wB: 0, speed: 0, pose: 'walk', act: 0 };
  function walkOn(P, tw, speed, o, id) {
    atT(P, tw, _a);
    o.x = _a.x; o.y = _a.y; o.z = _a.z; o.speed = speed; o.pose = 'walk';
    atD(P, _a.d + 0.7, _b);
    const dx = _b.x - o.x, dz = _b.z - o.z;
    if (dx * dx + dz * dz > 1e-4) o.h = Math.atan2(dx, dz);
    else if (P.n > 1) o.h = Math.atan2(P.x[P.n - 1] - P.x[P.n - 2], P.z[P.n - 1] - P.z[P.n - 2]);
    o.clip = speed > 2.5 ? 'Run' : 'Walk'; o.phase = (_a.d / (speed > 2.5 ? 2.64 : 1.08) + (id % 97) / 97) % 1;
    o.clipB = null; o.wB = 0;
  }
  function stand(o, x, y, z, h, id, t) { o.x = x; o.y = y; o.z = z; o.h = h; o.speed = 0; o.pose = 'walk'; o.clip = 'Idle'; o.phase = (t / 2 * (0.82 + (id % 37) / 37 * 0.36) + (id % 89) / 89) % 1; o.clipB = null; o.wB = 0; }
  function evalPerson(p, now, o) {
    const V = p.V, A = V.A0 + V.D, F = V.F, door = p.door;
    const H = hits.size ? hits.get(p.id) : null;
    if (p.kind === 1) {
      const tOut = A + p.m.t;
      if (now < tOut) return false;
      if (H && !p.flee) startFlee(p, H);
      if (p.flee) return evalFlee(p, now, o);
      if (!p.P3) p.P3 = pathOut(F, p.way, door[2], door[0] - door[3] * 0.62, door[1] - door[4] * 0.62, F.y, p.lane);
      const tw = (now - tOut) * p.speed;
      if (tw >= p.P3.tlen) return false;
      walkOn(p.P3, tw, p.speed, o, p.id);
      return true;
    }
    // ---- a passenger for this train
    if (now < p.t0) return false;
    if (H && !p.flee) startFlee(p, H);
    if (p.flee) return evalFlee(p, now, o);
    const tIn = A + p.m.t;
    const sx = p.bench ? p.bench[3] : p.spot[0], sz = p.bench ? p.bench[4] : p.spot[1];
    const dep = A + V.dw;
    if (p.m.left || p.missed) {
      // not getting on this one: when it has gone, off they go
      const tLeave = dep + 5 + hash3(p.id, 29, 67) * 18;
      if (now >= tLeave) {
        if (!p.P3) p.P3 = pathOut(F, p.way, p.c, sx, sz, F.y, p.lane);
        const tw = (now - tLeave) * p.speed; if (tw >= p.P3.tlen) return false;
        walkOn(p.P3, tw, p.speed, o, p.id); return true;
      }
    }
    if (now < p.t1 + 0.001) {
      // on the way there
      if (!p.P1) { p.P1 = pathIn(F, p.way, p.c, sx, sz, F.y, p.lane); p.pauseAt = p.pause ? pauseIn(p.P1) : -1; }
      const walkT = p.t1 - p.t0 - p.pause, rate = p.P1.tlen / Math.max(1, walkT);
      let tw = (now - p.t0) * rate;
      if (p.pause && p.pauseAt >= 0) {
        const tp = p.pauseAt;
        if (tw >= tp) {
          if (tw < tp + p.pause * rate) { atT(p.P1, tp, _a); atD(p.P1, _a.d + 0.7, _b); stand(o, _a.x, _a.y, _a.z, Math.atan2(_b.x - _a.x, _b.z - _a.z), p.id, now); blendFrom(o, 'Walk', now - p.t0 - tp / rate); o.act = 2; return true; }
          tw -= p.pause * rate;
        }
      }
      walkOn(p.P1, tw, rate, o, p.id);
      return true;
    }
    // walking to the door: the time it takes, so they're at it on their turn. (Solo, the train you skipped in early: there's no time, they'll get the next one)
    if (!p.m.left && !p.missed && !p.P2) {
      p.P2 = pathTo(F, p.c, sx, sz, F.y, door[2], door[0], door[1], F.y, p.lane);
      if (!p.m.late && tIn - (p.P2.tlen + 0.62) / 1.32 < p.t1) { p.missed = true; p.P2 = null; }
    }
    const pace = p.m.late ? FLOW.flee : 1.32;
    let tGo = Infinity;
    if (!p.m.left && !p.missed) { tGo = tIn - (p.P2.tlen + 0.62) / pace; if (tGo < p.t1) tGo = p.t1; }
    if (now >= tGo) {
      if (now >= tIn) return false;                                         // (through the door: src/rail/riders.js has them now)
      const u = (now - tGo) * pace;
      if (u >= p.P2.tlen) {                                                 // (the last step: over the sill)
        const v = Math.min(0.62, u - p.P2.tlen);
        o.x = door[0] - door[3] * v; o.z = door[1] - door[4] * v; o.y = F.y; o.h = Math.atan2(-door[3], -door[4]); o.speed = pace; o.pose = 'walk'; o.clip = pace > 2.5 ? 'Run' : 'Walk'; o.phase = ((p.P2.len + v) / (pace > 2.5 ? 2.64 : 1.08) + (p.id % 97) / 97) % 1; o.clipB = null; o.wB = 0;
        return true;
      }
      walkOn(p.P2, u, pace, o, p.id);
      if (now - tGo < FLOW.clipBlend) blendFrom(o, p.bench ? 'Sit' : 'Idle', now - tGo);
      return true;
    }
    // waiting
    if (p.bench) {
      const atSeat = p.t1 + 1.2;                                            // (a step from the bench's front, sit)
      if (now < atSeat) { const u = (now - p.t1) / 1.2; o.x = p.bench[3] + (p.bench[0] - p.bench[3]) * u; o.z = p.bench[4] + (p.bench[1] - p.bench[4]) * u; o.y = F.y; o.h = p.bench[2]; o.speed = 0; o.pose = 'walk'; o.clip = 'Idle'; o.phase = 0; blendFrom(o, 'Walk', now - p.t1); return true; }
      o.x = p.bench[0]; o.z = p.bench[1]; o.y = F.y; o.h = p.bench[2]; o.speed = 0; o.pose = 'sit'; o.clip = 'Sit'; o.phase = (now / 2 + (p.id % 89) / 89) % 1; o.clipB = null; o.wB = 0;
      if (now - atSeat < FLOW.clipBlend) blendFrom(o, 'Idle', now - atSeat);
      o.act = 1;
      return true;
    }
    // facing the track, or the way their train comes once it's near, or their mate
    stand(o, sx, F.y, sz, Math.atan2(-door[3], -door[4]) + (p.friend ? 0 : p.yaw), p.id, now);
    if (p.friend) o.h = Math.atan2(p.friend.spot[0] - sx, p.friend.spot[1] - sz);
    if (now - p.t1 < FLOW.clipBlend) blendFrom(o, 'Walk', now - p.t1);
    o.act = p.friend ? 3 : 1;
    // (their train's coming: heads up and towards it)
    if (!p.friend && now > A - FLOW.watch && now < A + 3) {
      const L0 = V.F.stops[V.lineId], tx = L0[0][0] - L0[10][0], tz = L0[0][1] - L0[10][1], lx = Math.cos(o.h), lz = -Math.sin(o.h);
      o.act = 5; o.side = -(tx * lx + tz * lz) > 0 ? 1 : -1;
    }
    return true;
  }
  function blendFrom(o, clip, dt) { if (dt >= FLOW.clipBlend) return; o.clipB = clip; o.phaseB = 0.2; o.wB = 1 - dt / FLOW.clipBlend; }
  /** the last level ground before their stairs: where someone stops to read the boards */
  function pauseIn(P) {
    let i = 1; while (i < P.n && (Math.abs(P.y[i] - P.y[i - 1]) < 0.05 || P.d[i] < 12)) i++;
    if (i >= P.n) return Math.min(P.tlen * 0.6, 30);
    return Math.max(0, P.t[i - 1] - 2.5);
  }

  // ---- struck: they stagger, then run for the street: on along the way they were going out, back along the way they were coming in, or from where they stood. The same from the hit's time on every screen
  /** the path P from distance d to its end (rev: back to its start) */
  function partOf(P, d, rev, q) {
    const out = [q.x, q.y, q.z];
    if (rev) { for (let i = P.n - 1; i >= 0; i--) if (P.d[i] < d - 0.05) out.push(P.x[i], P.y[i], P.z[i]); }
    else for (let i = 0; i < P.n; i++) if (P.d[i] > d + 0.05) out.push(P.x[i], P.y[i], P.z[i]);
    if (out.length < 6) out.push(q.x, q.y, q.z);
    return makePath(out);
  }
  function startFlee(p, H) {
    const q = { x: 0, y: 0, z: 0, h: 0, speed: 0, act: 0 };
    const hv = hits.get(p.id); hits.delete(p.id);
    const ok = evalPerson(p, H.t, q);
    if (hv) hits.set(p.id, hv);
    if (!ok) { p.flee = { P: null, t: H.t }; return; }
    const F = p.V.F, d = _a.d;
    let P;
    if (p.kind === 1 && q.speed > 0.2 && p.P3) P = partOf(p.P3, d, false, q);
    else if (p.kind === 0 && H.t < p.t1 && p.P1) P = partOf(p.P1, d, true, q);
    else P = pathOut(F, p.way, p.c, q.x, q.z, q.y, p.lane);
    p.flee = { P, t: H.t + 0.9, x: q.x, y: q.y, z: q.z, h: q.h, t0: H.t };
  }
  function evalFlee(p, now, o) {
    const f = p.flee;
    if (!f.P) return false;
    if (now < f.t) { stand(o, f.x, f.y, f.z, f.h, p.id, now); o.hitAt = f.t0; return true; }
    const tw = (now - f.t) * FLOW.flee;
    if (tw >= f.P.tlen) return false;
    walkOn(f.P, tw, FLOW.flee, o, p.id);
    return true;
  }

  // ---- each frame
  const list = [];
  function collect(D, cam, bodies, at) {
    const now = at ?? svc.now, cx = cam.x, cz = cam.z, R2 = R_DRAW * R_DRAW;
    list.length = 0;
    let onP = 0, walking = 0, waiting = 0, sitting = 0;
    for (const V of visits.values()) {
      for (let i = 0; i < V.people.length; i++) {
        const p = V.people[i];
        if (p.gone) continue;
        // (not here yet, or long gone, or a good way off: no sums. As far off as they are, they can't be in reach for a while: a station's hundreds of people cost a phone the few in reach)
        if (p.kind === 0 && now < p.t0) continue;
        if (now < (p.skipTo || 0) && !hits.size) continue;
        O.act = 0; O.hitAt = 0; O.side = 0;
        if (!evalPerson(p, now, O)) { if (now > V.A0 + V.D + p.m.t + 1) { p.gone = true; p.P1 = p.P2 = p.P3 = null; } continue; }
        onP++;
        if (O.speed > 0.2) walking++; else if (O.pose === 'sit') sitting++; else waiting++;
        const dx = O.x - cx, dz = O.z - cz, d2 = dx * dx + dz * dz;
        if (d2 > R2) { const over = Math.sqrt(d2) - R_DRAW; if (over > 8) p.skipTo = now + (over - 4) / FLOW.flee; continue; }
        // (a body in the way: they step round it, each screen seeing the bodies it draws)
        if (bodies) for (let b = 0; b + 2 < bodies.length; b += 3) {
          const ex = O.x - bodies[b], ez = O.z - bodies[b + 2], e = Math.hypot(ex, ez);
          if (e < 0.8 && Math.abs(O.y - bodies[b + 1]) < 1.4 && O.pose !== 'sit') {   // (exactly on it too: a side, a way back of their own)
            // (walking: round it, sideways, to the side it isn't on; eased with the distance. Standing: a step straight back)
            const u = 1 - e / 0.8, k = 0.55 * u * u * (3 - 2 * u);
            if (O.speed > 0.2) { const fx = Math.sin(O.h), fz = Math.cos(O.h); let side = Math.max(-1, Math.min(1, (fz * ex - fx * ez) / 0.12)); if (Math.abs(side) < 0.25) side = p.id & 1 ? 1 : -1; O.x += fz * side * k; O.z -= fx * side * k; }   // (ex, ez: from the body to them; their left is (fz, -fx). Head on - straight at you, through the door you stand in - a side of their own: 2026-11-09, they walked through the camera)
            else { O.x += (e > 0.001 ? ex / e : 1) * k; O.z += (e > 0.001 ? ez / e : 0) * k; }
          }
        }
        D.add(p.id, O.x, O.y, O.z, O.h, p.look, O.clip, O.phase, O.clipB, O.phaseB, O.wB, O.speed, O.pose, O.act, O.hitAt, O.side);
      }
    }
    stats.onPlatform = onP; stats.walking = walking; stats.waiting = waiting; stats.sitting = sitting; stats.visits = visits.size;
  }
  const stats = { onPlatform: 0, walking: 0, waiting: 0, sitting: 0, visits: 0, hits: 0 };
  /** everyone within r of (x, z), in reach of a blow: fn(id, x, y, z, h, look) */
  const _q = { x: 0, y: 0, z: 0, h: 0, clip: '', phase: 0, clipB: null, phaseB: 0, wB: 0, speed: 0, pose: 'walk', act: 0 };
  function eachNear(x, z, r, fn) {
    const now = svc.now;
    for (const V of visits.values()) for (let i = 0; i < V.people.length; i++) {
      const p = V.people[i]; if (p.gone || (p.kind === 0 && now < p.t0)) continue;
      if (hits.has(p.id) || !evalPerson(p, now, _q)) continue;
      if (Math.hypot(_q.x - x, _q.z - z) > r) continue;
      fn(p.id, _q.x, _q.y, _q.z, _q.h, p.look);
    }
  }
  function hit(id, t, fx, fz) { if (hits.has(id)) return false; hits.set(id, { t, fx, fz }); stats.hits++; if (hits.size > 64) hits.delete(hits.keys().next().value); return true; }
  return { update, onEvents, collect, hit, eachNear, stats, counts: () => ({ ...stats }), visits, _test: { evalPerson, makeVisit, faces } };
}
