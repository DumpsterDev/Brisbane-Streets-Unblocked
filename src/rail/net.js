// The city trains' network at run time (stage 1, 2026-10-28): pure path queries over data/rail/network.json (built by
// tools/rail/build_rail.mjs; the contract is src/rail/README.md). No three.js, no allocation in the queries (they fill
// an `out` object the caller keeps), so the timetable, the fleet, the hazards and tools/test_rail.mjs share them.
//
//   const net = createNet(json)                 // once (after Play, on an idle tick: about 0.3 MB of typed arrays)
//   net.tracks / net.track('xr-s')              // the four line tracks: { id, line, dir, n, len, step, x, z, y (Float32Array),
//                                               //   S (Float64Array: s of each vertex), hid (Uint8Array), draw (Uint8Array),
//                                               //   kmh (Float32Array), stops, portals, crossings, structure }
//   net.extras                                  // the drawn-only tracks (sidings, the yard, the platforms' far tracks): same shape
//   net.station('roma_street')                  // stations, platforms (+ floor rectangles), access points, street exits
//   pathAt(T, s, out)                           // -> out { x, y, z, yaw, pitch, i, hidden, draw } at s m along T (clamped:
//                                               //    past an end it runs on along the end's direction)
//   poseCar(T, sFront, car, out)                // a car whose front end is at sFront: from its two bogie centres on the rail
//                                               //    -> out { x, y, z (the midpoint of the bogies, rail top), yaw, pitch,
//                                               //    hidden (both bogies hidden), draw, clip (a portal it straddles, or null) }
//   poseTrain(T, sFront, cars, outs)            // every car of a train, front to back (cars: net.ngr.cars)
//   carBox(T, sFront, car, ngr, out)            // a car as an oriented box (contacts)
//   doorPoint(T, sTrainFront, cars, carIdx, door, side, ngr, out)   // a door's sill on side L / R: x, y (floor), z, outward n
//   nearestTrack(net, x, z, maxD, out, opts)    // -> out { T, s, d (+ = left of T's travel), x, y, z, hidden } or null
//   isRail(net, x, z, pad)                      // on a track's danger strip (|d| <= DANGER + pad) where a train can be seen
//   hiddenAt(T, s) / drawAt(T, s) / sOf(T, x, z) / speedAt(T, s) / stopOf(T, station)
//   keepOffTest(net, groundY)                   // -> { at(x, z), line(seg), near(box) }: the crowd keeps off the tracks at street level
// Conventions: metres; x east, z south, y up; yaw = atan2(dx, dz) (a model built facing +z: rotation.y = yaw); pitch is
// nose-up positive (rotation.set(-pitch, yaw, 0, 'YXZ') for a model facing +z).

export const DANGER = 1.6;          // m either side of a track centre that counts as "on the tracks" (the train's half width + a bit)
import { THROAT_D } from './throat.js';
export const THROAT = 30;           // m into a hidden span from a portal where cars are still drawn (clipped at the mouth)

const EMPTY = Object.freeze([]);
const hyp = Math.hypot;

function unRle(rle, n, Arr, map = v => v) {
  const a = new Arr(n);
  for (let r = 0; r < rle.length; r++) { const i0 = rle[r][0], i1 = r + 1 < rle.length ? rle[r + 1][0] : n, v = map(rle[r][1]); for (let i = i0; i < i1; i++) a[i] = v; }
  return a;
}
/** what a track and a path both have: the drawn flags, the portals (T has n, S, hid). A portal with a modelled mouth (p.mouth: the
 *  structure's index, 2026-11-08) is moved onto the mouth's face: s where its track crosses the face (p.sm; p.sHid where the hidden
 *  span starts), the plane through the structure's centre facing into the hidden side (p.px, p.pz, p.nx, p.nz), the throat as deep as
 *  the line model's (the structure's depth) - the train is cut and darkened, and the view goes underground, where the model is */
function prepPortals(T, t, structures) {
  const n = T.n;
  T.draw = new Uint8Array(n);
  for (let i = 0; i < n; i++) T.draw[i] = T.hid[i] ? 0 : 1;
  T.portals = (t.portals || EMPTY).map(p => ({ ...p }));
  for (const p of T.portals) {
    const st = p.mouth !== undefined ? structures[p.mouth] : null;
    p.sHid = p.s;
    if (st) {
      p.s = p.sm ?? p.s; p.px = st.x; p.pz = st.z; p.depth = st.depth ?? THROAT_D;
      p.nx = -Math.sin(st.yaw); p.nz = -Math.cos(st.yaw);       // (the structure's yaw faces out of the hidden span)
    } else {
      // mouth plane: through the portal, its normal along the track pointing into the hidden side
      const sx = Math.sin(p.yaw), sz = Math.cos(p.yaw), sg = p.enter ? 1 : -1;
      p.nx = sx * sg; p.nz = sz * sg; p.px = p.x; p.pz = p.z; p.depth = 0;
    }
    for (let i = 0; i < n; i++) if (T.hid[i] && (Math.abs(T.S[i] - p.s) <= THROAT || Math.abs(T.S[i] - p.sHid) <= THROAT)) T.draw[i] = 1;
  }
}
/** Riding through a tunnel (2026-11-08): the hidden runs were never seen, so where a route's pieces meet in one (Central P2 / P4's links,
 *  Roma St's crossovers) the line doubled back on itself - 104-173 deg in a metre - and under Upper Roma St it stepped 1.7 m up in one; the
 *  train you ride (whole underground, src/rail/tunnel.js) folded its cars through each other and pitched 59 deg. Inside a hidden run, more
 *  than HIDDEN_KEEP m from its ends (the mouths' throats are drawn), each such spot is replaced by a smooth curve over HIDDEN_EASE m either
 *  side (a cubic Hermite from the line's place and heading at one end to the other's, the height too). s is kept: the stops and the
 *  timetable read it. The same on every screen: it runs on the data, here. */
export const HIDDEN_KEEP = 30, HIDDEN_EASE = 40, HIDDEN_BEND = 45;   // (HIDDEN_BEND: m from a throat's grade into a tunnel's even one, below)
function smoothHidden(T, portals = EMPTY, structures = EMPTY) {
  const n = T.n, X = T.x, Z = T.z, Y = T.y, S = T.S;
  const X0 = Float64Array.from(X), Z0 = Float64Array.from(Z), Y0 = Float64Array.from(Y);
  const at = (s, o) => { let i = 0, lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; } i = lo; const L = S[i + 1] - S[i], t = L > 0 ? Math.max(0, Math.min(1, (s - S[i]) / L)) : 0; o.x = X0[i] + (X0[i + 1] - X0[i]) * t; o.z = Z0[i] + (Z0[i + 1] - Z0[i]) * t; o.y = Y0[i] + (Y0[i + 1] - Y0[i]) * t; return o; };
  const A = {}, A2 = {}, B = {}, B2 = {};
  let fixed = 0;
  for (let i0 = 0; i0 < n; ) {
    if (!T.hid[i0]) { i0++; continue; }
    let i1 = i0; while (i1 + 1 < n && T.hid[i1 + 1]) i1++;
    // (kept: what is drawn from outside - a mouth's throat, from its face (p.sm) as deep as its model, and 2 m more; HIDDEN_KEEP where no mouth)
    const keep = (sEnd, enter) => { const p = portals.find(q => q.enter === enter && Math.abs(q.s - sEnd) < 6); const st = p && p.mouth !== undefined ? structures[p.mouth] : null; return st ? Math.abs((p.sm ?? p.s) - sEnd) + (st.depth ?? 16) + 2 : HIDDEN_KEEP; };
    const lo = i0 === 0 ? S[0] : S[i0] + keep(S[i0], true), hi = i1 === n - 1 ? S[n - 1] : S[i1] - keep(S[i1], false);
    // the spots, sampled a metre apart (a joint of two pieces repeats its point): a turn sharper than 2.5 deg a metre (R < 23 m), or the
    // grade changing by more than 3 % in a metre
    const wins = [], P0 = {}, P1 = {}, P2 = {};
    for (let sk = lo + 1; sk <= hi - 1; sk += 1) {
      at(sk - 1, P0); at(sk, P1); at(sk + 1, P2);
      const ax = P1.x - P0.x, az = P1.z - P0.z, bx = P2.x - P1.x, bz = P2.z - P1.z;
      const turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)), dg = Math.abs((P2.y - P1.y) - (P1.y - P0.y));
      if (turn > 0.044 || dg > 0.03) { const w0 = Math.max(lo, sk - HIDDEN_EASE), w1 = Math.min(hi, sk + HIDDEN_EASE), l = wins[wins.length - 1]; if (l && w0 <= l[1]) l[1] = Math.max(l[1], w1); else wins.push([w0, w1]); }
    }
    // (wide enough for a smooth curve: from its start, its end at least 4 times as far ahead as it is to the side - a line that doubles
    //  back on itself needs the window past the doubling)
    for (const w of wins) for (let g = 0; g < 40; g++) {
      at(w[0], A); at(Math.max(S[0], w[0] - 2), A2); at(w[1], B);
      const la = Math.hypot(A.x - A2.x, A.z - A2.z) || 1, ux = (A.x - A2.x) / la, uz = (A.z - A2.z) / la, dx = B.x - A.x, dz = B.z - A.z;
      if (dx * ux + dz * uz >= 4 * Math.abs(dx * uz - dz * ux) + 10 || (w[0] <= lo && w[1] >= hi)) break;
      w[0] = Math.max(lo, w[0] - 10); w[1] = Math.min(hi, w[1] + 10);
    }
    for (const [w0, w1] of wins) {
      if (w1 - w0 < 4) continue;
      at(w0, A); at(Math.max(S[0], w0 - 2), A2); at(w1, B); at(Math.min(S[n - 1], w1 + 2), B2);
      const D = w1 - w0, la = Math.hypot(A.x - A2.x, A.z - A2.z) || 1, lb = Math.hypot(B2.x - B.x, B2.z - B.z) || 1;
      const tax = (A.x - A2.x) / la, taz = (A.z - A2.z) / la, tbx = (B2.x - B.x) / lb, tbz = (B2.z - B.z) / lb;
      const ga = (A.y - A2.y) / Math.max(1e-3, w0 - Math.max(S[0], w0 - 2)), gb = (B2.y - B.y) / Math.max(1e-3, Math.min(S[n - 1], w1 + 2) - w1);
      // (as long as the s it covers: a shorter curve squeezed the cars' bogies together - their ends overlapping - so its tangents are drawn out
      //  until it is; each point placed by its share of the curve's length)
      const L = Math.hypot(B.x - A.x, B.z - A.z), M = 64, arc = new Float64Array(M + 1);
      const hx = (u, m) => { const u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * A.x + (u3 - 2 * u2 + u) * tax * m + (-2 * u3 + 3 * u2) * B.x + (u3 - u2) * tbx * m; };
      const hz = (u, m) => { const u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * A.z + (u3 - 2 * u2 + u) * taz * m + (-2 * u3 + 3 * u2) * B.z + (u3 - u2) * tbz * m; };
      const lenOf = m => { let l = 0; for (let j = 1; j <= M; j++) { l += Math.hypot(hx(j / M, m) - hx((j - 1) / M, m), hz(j / M, m) - hz((j - 1) / M, m)); arc[j] = l; } return l; };
      let m = L, lo2 = L, hi2 = 4 * L;
      // (only a corner cut: an s far longer than the way - a gap in a route's data - would loop)
      if (lenOf(m) < D && lenOf(m) > D * 0.8) { for (let it = 0; it < 30; it++) { const mid = (lo2 + hi2) / 2; if (lenOf(mid) < D) lo2 = mid; else hi2 = mid; } m = (lo2 + hi2) / 2; }
      const Lc = lenOf(m);
      for (let k = 0; k < n; k++) {
        if (S[k] <= w0 || S[k] >= w1) continue;
        const f = (S[k] - w0) / D * Lc; let j = 1; while (j < M && arc[j] < f) j++;
        const u = (j - 1 + (f - arc[j - 1]) / Math.max(1e-9, arc[j] - arc[j - 1])) / M, uy = (S[k] - w0) / D, u2 = uy * uy, u3 = u2 * uy;
        X[k] = hx(u, m); Z[k] = hz(u, m);
        Y[k] = (2 * u3 - 3 * u2 + 1) * A.y + (u3 - 2 * u2 + uy) * ga * D + (-2 * u3 + 3 * u2) * B.y + (u3 - u2) * gb * D;
      }
      fixed++;
    }
    // (a tunnel with a mouth at each end climbs or falls between its throats as one even grade, as a real one does: the hidden profile
    //  broke its grade by 7 % between two cars under Upper Roma St. From each throat's grade into the one grade g over HIDDEN_BEND m, held,
    //  and out of it over HIDDEN_BEND m into the other throat's - g what lands on the far throat's height. 2026-11-09: it was two vertical
    //  curves meeting half way - the least bend, but twice the even grade at the middle: 10-15 % under Upper Roma St, 6-8.5 deg aboard)
    if (i0 > 0 && i1 < n - 1 && hi - lo > 20) {
      at(lo, A); at(lo - 2, A2); at(hi, B); at(hi + 2, B2);
      const D = hi - lo, E = Math.min(HIDDEN_BEND, D / 3), ga = (A.y - A2.y) / 2, gb = (B2.y - B.y) / 2, g = (B.y - A.y - (ga + gb) * E / 2) / (D - E);
      const yAt = x => x <= E ? A.y + ga * x + (g - ga) * x * x / (2 * E)
        : x >= D - E ? B.y - gb * (D - x) - (g - gb) * (D - x) * (D - x) / (2 * E)
        : A.y + ga * E + (g - ga) * E / 2 + g * (x - E);
      for (let k = i0; k <= i1; k++) { if (S[k] <= lo || S[k] >= hi) continue; Y[k] = yAt(S[k] - lo); }
    }
    i0 = i1 + 1;
  }
  T.smoothed = fixed;
}

/** a path's hidden segments longer than `max` m get points between their ends (a piece run back along itself left one 37 m chord at a
 *  joint: the smoothing moves points, it needs some there) */
function densifyHidden(T, max = 2.5) {
  const n = T.n; let extra = 0;
  for (let i = 0; i + 1 < n; i++) if (T.hid[i] && T.hid[i + 1] && T.S[i + 1] - T.S[i] > max) extra += Math.ceil((T.S[i + 1] - T.S[i]) / max) - 1;
  if (!extra) return;
  const m = n + extra, x = new Float32Array(m), z = new Float32Array(m), y = new Float32Array(m), S = new Float64Array(m), hid = new Uint8Array(m), kmh = new Float32Array(m);
  let k = 0;
  for (let i = 0; i < n; i++) {
    x[k] = T.x[i]; z[k] = T.z[i]; y[k] = T.y[i]; S[k] = T.S[i]; hid[k] = T.hid[i]; kmh[k] = T.kmh[i]; k++;
    if (i + 1 < n && T.hid[i] && T.hid[i + 1] && T.S[i + 1] - T.S[i] > max) {
      const c = Math.ceil((T.S[i + 1] - T.S[i]) / max);
      for (let j = 1; j < c; j++) { const t = j / c; x[k] = T.x[i] + (T.x[i + 1] - T.x[i]) * t; z[k] = T.z[i] + (T.z[i + 1] - T.z[i]) * t; y[k] = T.y[i] + (T.y[i + 1] - T.y[i]) * t; S[k] = T.S[i] + (T.S[i + 1] - T.S[i]) * t; hid[k] = 1; kmh[k] = T.kmh[i + 1]; k++; }
    }
  }
  T.n = m; T.x = x; T.z = z; T.y = y; T.S = S; T.hid = hid; T.kmh = kmh;
}

/** a path (the real platforms, 2026-11-06: tools/rail/links.mjs): pieces of tracks and links in a row, in either direction, its own arrays */
function prepPath(P, byId, structures) {
  const n = P.n, x = new Float32Array(n), z = new Float32Array(n), y = new Float32Array(n), S = new Float64Array(n), parts = [];
  let k = 0;
  for (const [id, i0, i1, s0] of P.pieces) {
    const U = byId.get(id), dir = i1 >= i0 ? 1 : -1, S0 = U.S[i0];
    parts.push({ id, a: Math.min(S0, U.S[i1]), b: Math.max(S0, U.S[i1]), S0, s0, dir, len: Math.abs(U.S[i1] - S0) });
    for (let i = i0; ; i += dir) { x[k] = U.x[i]; z[k] = U.z[i]; y[k] = U.y[i]; S[k] = s0 + Math.abs(U.S[i] - S0); k++; if (i === i1) break; }
  }
  if (k !== n) throw new Error(`rail: path ${P.id} has ${k} vertices, not ${n}`);
  const T = { id: P.id, n, x, z, y, S, step: 0, len: S[n - 1], parts, constraints: P.constraints || EMPTY, crossings: EMPTY };
  T.hid = unRle(P.hidden, n, Uint8Array); T.kmh = unRle(P.kmh, n, Float32Array);
  densifyHidden(T);
  smoothHidden(T, P.portals || EMPTY, structures);
  prepPortals(T, P, structures);
  return T;
}
function prepTrack(t, uniform, structures) {
  const n = t.n, T = { ...t, x: Float32Array.from(t.x), z: Float32Array.from(t.z), y: Float32Array.from(t.y) };
  T.S = new Float64Array(n);
  if (uniform) { for (let i = 0; i < n; i++) T.S[i] = i < n - 1 ? i * t.step : t.len; T.step = t.step; }
  else { for (let i = 1; i < n; i++) T.S[i] = T.S[i - 1] + hyp(T.x[i] - T.x[i - 1], T.z[i] - T.z[i - 1]); T.step = 0; }
  T.len = T.S[n - 1];
  T.hid = unRle(t.hidden, n, Uint8Array);
  T.kmh = t.kmh ? unRle(t.kmh, n, Float32Array) : null;
  if (uniform) smoothHidden(T, t.portals || EMPTY, structures);   // (the line tracks: routes over a whole one are it)
  // drawn: in view, or in a portal's throat (a car straddling the mouth is clipped there, never popped)
  prepPortals(T, t, structures);
  T.stops = (t.stops || EMPTY).map(st => ({ ...st })); T.crossings = t.crossings || EMPTY;
  return T;
}

export function createNet(data) {
  if (!data || !Array.isArray(data.tracks)) throw new Error('rail: not a network.json');
  const ST = data.structures || EMPTY;
  const tracks = data.tracks.map(t => prepTrack(t, true, ST));
  const extras = (data.extras || EMPTY).map(t => prepTrack(t, false, ST));
  const all = [...tracks, ...extras];
  const byId = new Map(all.map(T => [T.id, T]));
  const stations = data.stations || EMPTY, byKey = new Map(stations.map(s => [s.key, s]));
  for (const T of tracks) for (const st of T.stops) st.T = T;
  // the routes (a train's way through the city: a path, its stops, where it gets on and off). A route over a whole line track is that track
  const paths = new Map();
  for (const P of data.paths || EMPTY) paths.set(P.id, prepPath(P, byId, ST));
  const routes = [];
  for (const R of data.routes || EMPTY) {
    const B = byId.get(R.path) || paths.get(R.path);
    if (!B) throw new Error('rail: no path ' + R.path);
    const T = R.id === B.id ? B : { ...B, id: R.id };
    T.path = R.path; T.family = R.family; T.line = R.line; T.dir = R.dir; T.ref = R.ref; T.s0 = R.s0; T.len = R.s1; T.startTurn = !!R.startTurn; T.endTurn = !!R.endTurn; T.combo = R.combo;
    if (T !== B) { T.stops = R.stops.map(st => ({ ...st })); for (const st of T.stops) st.T = T; }
    T.parts = T.parts || [{ id: B.id, a: 0, b: B.S[B.n - 1], S0: 0, s0: 0, dir: 1, len: B.S[B.n - 1] }];
    T.ri = routes.length;
    routes.push(T); byId.set(T.id, T);
  }
  for (const T of tracks) if (T.ri === undefined) { T.family = T.family || T.id; T.s0 = 0; T.ri = routes.length; T.parts = [{ id: T.id, a: 0, b: T.S[T.n - 1], S0: 0, s0: 0, dir: 1, len: T.S[T.n - 1] }]; T.ref = T.ref || null; routes.push(T); }
  const shared = new Map();
  /** where two routes share rail, the same way: [[a0, a1 (on A), d (s on B - s on A)]...] (for the signals: a train stands short of what's ahead of it on any route) */
  const sharedOf = (A, B) => {
    const key = A.ri * 1000 + B.ri; let L = shared.get(key);
    if (L) return L;
    L = [];
    for (const p of A.parts) for (const q of B.parts) {
      if (p.id !== q.id || p.dir !== q.dir) continue;
      const a = Math.max(p.a, q.a), b = Math.min(p.b, q.b); if (b <= a) continue;
      const toA = v => p.s0 + Math.abs(v - p.S0), toB = v => q.s0 + Math.abs(v - q.S0);
      const a0 = Math.min(toA(a), toA(b)), a1 = Math.max(toA(a), toA(b));
      L.push(a0, a1, toB(a) - toA(a));
    }
    shared.set(key, L);
    return L;
  };
  // the segment grid (16 m cells): [track index, vertex index] of every segment, for nearestTrack / isRail
  const C = 16, cells = new Map();
  all.forEach((T, ti) => {
    T.index = ti;
    for (let i = 1; i < T.n; i++) {
      const x0 = Math.min(T.x[i - 1], T.x[i]) - DANGER - 2, x1 = Math.max(T.x[i - 1], T.x[i]) + DANGER + 2;
      const z0 = Math.min(T.z[i - 1], T.z[i]) - DANGER - 2, z1 = Math.max(T.z[i - 1], T.z[i]) + DANGER + 2;
      for (let a = Math.floor(x0 / C); a <= Math.floor(x1 / C); a++) for (let b = Math.floor(z0 / C); b <= Math.floor(z1 / C); b++) {
        const k = a * 100003 + b; let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(ti, i);
      }
    }
  });
  for (const [k, l] of cells) cells.set(k, Int32Array.from(l));
  return {
    data, consts: data.consts, ngr: data.ngr, lines: data.lines,
    tracks, extras, all, routes, sharedOf, stations, structures: data.structures || EMPTY, signals: data.signals || EMPTY, conflicts: data.conflicts || EMPTY,
    track: id => byId.get(id) || null,
    station: key => byKey.get(key) || null,
    cells, cell: C,
  };
}

/** the vertex segment [i, i + 1] that holds s (binary search for the non-uniform drawn-only tracks) */
function segOf(T, s) {
  const n = T.n;
  if (s <= 0) return 0;
  if (s >= T.len) return n - 2;
  if (T.step) { const i = Math.floor(s / T.step); return i > n - 2 ? n - 2 : i; }
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T.S[m] <= s) lo = m; else hi = m; }
  return lo;
}
/** the point s m along track T -> out { x, y, z, yaw, pitch, i, hidden, draw } */
export function pathAt(T, s, out) {
  const i = segOf(T, s), j = i + 1, L = T.S[j] - T.S[i];
  const t = L > 0 ? (s - T.S[i]) / L : 0;                 // (< 0 or > 1 past the ends: straight on along the end segment)
  const dx = T.x[j] - T.x[i], dz = T.z[j] - T.z[i], dy = T.y[j] - T.y[i];
  out.x = T.x[i] + dx * t; out.z = T.z[i] + dz * t;
  out.y = T.y[i] + dy * (t < 0 ? 0 : t > 1 ? 1 : t);
  out.yaw = Math.atan2(dx, dz); out.pitch = Math.atan2(dy, hyp(dx, dz) || 1);
  out.i = i;
  const k = t < 0.5 ? i : j;
  out.hidden = T.hid[k] === 1; out.draw = T.draw[k] === 1;
  return out;
}
const nearV = (T, s) => { const i = segOf(T, s); return s - T.S[i] < (T.S[i + 1] - T.S[i]) / 2 ? i : i + 1; };
export const hiddenAt = (T, s) => T.hid[nearV(T, s)] === 1;
export const drawAt = (T, s) => T.draw[nearV(T, s)] === 1;
export const speedAt = (T, s) => (T.kmh ? T.kmh[Math.min(T.n - 1, segOf(T, s) + 1)] / 3.6 : Infinity);
export const stopOf = (T, station) => { for (const st of T.stops) if (st.station === station) return st; return null; };

const _a = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
const _b = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
/** a car whose front end is sFront m along T, set on its two bogie centres (car: { len, bogies: [front, rear] } from its
 *  front end) -> out { x, y, z, yaw, pitch, hidden, draw, clip, sFront, sRear } */
export function poseCar(T, sFront, car, out) {
  const f = pathAt(T, sFront - car.bogies[0], _a), r = pathAt(T, sFront - car.bogies[1], _b);
  const dx = f.x - r.x, dz = f.z - r.z;
  out.x = (f.x + r.x) / 2; out.y = (f.y + r.y) / 2; out.z = (f.z + r.z) / 2;
  out.yaw = Math.atan2(dx, dz); out.pitch = Math.atan2(f.y - r.y, hyp(dx, dz) || 1);
  out.sFront = sFront; out.sRear = sFront - car.len;
  out.hidden = f.hidden && r.hidden && hiddenAt(T, sFront) && hiddenAt(T, out.sRear);
  out.draw = drawAt(T, sFront) || drawAt(T, out.sRear) || f.draw || r.draw;
  // a portal between the car's ends: the fleet clips the car at its mouth plane (p.x, p.z, p.nx, p.nz: hidden beyond)
  // (a modelled throat: the car is drawn on into it, darkening, and cut at its back - from the mouth to the back the car is clipped)
  out.clip = null;
  for (const p of T.portals) {
    const d = p.depth || 0, a = p.enter ? p.s : p.s - d, b = p.enter ? p.s + d : p.s;
    if (b > out.sRear - 0.5 && a < sFront + 0.5) { out.clip = p; break; }
  }
  return out;
}
const _c = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
/** a car's body as an oriented box for contacts (src/vehicle-contact.js style): out { x, y (floor of the box: rail top),
 *  z (the car's middle), yaw, hw (half width), hl (half length), h (height) } */
export function carBox(T, sFront, car, ngr, out) {
  const p = pathAt(T, sFront - car.len / 2, _c);
  out.x = p.x; out.y = p.y; out.z = p.z; out.yaw = p.yaw;
  out.hw = ngr.width / 2; out.hl = car.len / 2; out.h = ngr.roof;
  return out;
}
/** where a door of a standing / moving train is: the door `door` (0 or 1, from the car's front) of car `carIdx` on side
 *  'L' / 'R' (of the track's travel) -> out { x, y (the car floor), z, yaw (the car's), nx, nz (outward, unit) } */
export function doorPoint(T, sTrainFront, cars, carIdx, door, side, ngr, out) {
  let s = sTrainFront; for (let k = 0; k < carIdx; k++) s -= cars[k].len;
  const p = pathAt(T, s - cars[carIdx].doors[door], _c), sg = side === 'L' ? 1 : -1;
  const lx = Math.cos(p.yaw) * sg, lz = -Math.sin(p.yaw) * sg;          // (left of travel = (dz, -dx))
  out.x = p.x + lx * ngr.width / 2; out.z = p.z + lz * ngr.width / 2; out.y = p.y + ngr.floor; out.yaw = p.yaw; out.nx = lx; out.nz = lz;
  return out;
}
/** every car of a train (contiguous, front to back) -> outs[k] as poseCar; returns the number of cars */
export function poseTrain(T, sFront, cars, outs) {
  let s = sFront;
  for (let k = 0; k < cars.length; k++) { poseCar(T, s, cars[k], outs[k]); s -= cars[k].len; }
  return cars.length;
}
/** s of the point of T nearest (x, z) (a full scan: tools and one-off lookups, not every frame) */
export function sOf(T, x, z) {
  let best = Infinity, bs = 0;
  for (let i = 1; i < T.n; i++) {
    const ax = T.x[i - 1], az = T.z[i - 1], dx = T.x[i] - ax, dz = T.z[i] - az, L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + dx * t - x, ez = az + dz * t - z, d2 = ex * ex + ez * ez;
    if (d2 < best) { best = d2; bs = T.S[i - 1] + t * (T.S[i] - T.S[i - 1]); }
  }
  return bs;
}
/** a person near a route's stretch [s0, s1]: the s they stand beside, or NaN (a route isn't in the segment grid: it walks its own stretch). out gets y, hidden */
export function sNear(T, x, z, s0, s1, maxD, out) {
  const i0 = segOf(T, Math.max(s0, 0)), i1 = segOf(T, Math.min(s1, T.len));
  let best = maxD * maxD, hit = NaN;
  for (let i = i0; i <= i1; i++) {
    const ax = T.x[i], az = T.z[i], dx = T.x[i + 1] - ax, dz = T.z[i + 1] - az, L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = x - ax - dx * t, ez = z - az - dz * t, d2 = ex * ex + ez * ez;
    if (d2 <= best) { best = d2; hit = T.S[i] + t * (T.S[i + 1] - T.S[i]); out.y = T.y[i] + (T.y[i + 1] - T.y[i]) * t; out.hidden = T.hid[t < 0.5 ? i : i + 1] === 1; }
  }
  return hit;
}
/** the nearest track centreline within maxD of (x, z) -> out { T, s, d (signed: + left of the track's travel), x, y, z,
 *  hidden } or null. opts: { lines: true (line tracks only), visible: true (skip hidden stretches), track: T (only that one) } */
export function nearestTrack(net, x, z, maxD, out, opts) {
  const C = net.cell, all = net.all, lines = opts && opts.lines, vis = opts && opts.visible, only = (opts && opts.track) || null;
  let best = maxD * maxD, hit = false;
  for (let a = Math.floor((x - maxD) / C); a <= Math.floor((x + maxD) / C); a++) for (let b = Math.floor((z - maxD) / C); b <= Math.floor((z + maxD) / C); b++) {
    const l = net.cells.get(a * 100003 + b); if (!l) continue;
    for (let q = 0; q < l.length; q += 2) {
      const T = all[l[q]], i = l[q + 1];
      if (lines && T.index >= net.tracks.length) continue;
      if (only !== null && T !== only) continue;
      if (vis && T.hid[i] && T.hid[i - 1]) continue;
      const ax = T.x[i - 1], az = T.z[i - 1], dx = T.x[i] - ax, dz = T.z[i] - az, L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t, pz = az + dz * t, ex = x - px, ez = z - pz, d2 = ex * ex + ez * ez;
      if (d2 <= best) {
        best = d2; hit = true;
        out.T = T; out.s = T.S[i - 1] + t * (T.S[i] - T.S[i - 1]); out.x = px; out.z = pz; out.y = T.y[i - 1] + (T.y[i] - T.y[i - 1]) * t;
        const L = Math.sqrt(L2) || 1;
        out.d = (ex * dz - ez * dx) / L;                // (left of travel = (dz, -dx): + on the left)
        out.hidden = T.hid[t < 0.5 ? i - 1 : i] === 1;
      }
    }
  }
  return hit ? out : null;
}
const _n = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
/** on the tracks: within DANGER + pad of a track centre where the track is in view (not a tunnel / covered span) */
export function isRail(net, x, z, pad = 0) {
  return nearestTrack(net, x, z, DANGER + pad, _n, { visible: true }) !== null && !_n.hidden;
}
/** the crowd's keep-off test (src/rail/index.js -> src/osm/peds.js keepOff): at(x, z) is on a danger strip in view (+ pad)
 *  with the rail top within `level` m of groundY(x, z) - at street level, not a viaduct over you or a bridge you are on;
 *  line(x0, z0, x1, z1) the same for any point of a straight line (segment against segment over the cells it crosses: no
 *  sampling); near(x0, z0, x1, z1): any track in view (+ 8 m) in the 64 m cells that box touches - the cheap test first */
export const KEEP_OFF = Object.freeze({ pad: 0.4, level: 2 });
export function keepOffTest(net, groundY, pad = KEEP_OFF.pad, level = KEEP_OFF.level) {
  const q = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false }, R = DANGER + pad, R2 = R * R, C = net.cell, cells = net.cells, all = net.all;
  const cl = v => (v < 0 ? 0 : v > 1 ? 1 : v);
  const G = 64, coarse = new Set();         // (64 m cells with a track in view within 8 m: every vertex is <= 8 m from the next)
  for (const T of all) for (let i = 0; i < T.n; i++) {
    if (T.hid[i] && (i === 0 || T.hid[i - 1]) && (i === T.n - 1 || T.hid[i + 1])) continue;
    for (let ox = -8; ox <= 8; ox += 16) for (let oz = -8; oz <= 8; oz += 16) coarse.add(Math.floor((T.x[i] + ox) / G) * 100003 + Math.floor((T.z[i] + oz) / G));
  }
  return {
    at: (x, z) => nearestTrack(net, x, z, R, q, { visible: true }) !== null && !q.hidden && Math.abs(q.y - groundY(x, z)) < level,
    line(x0, z0, x1, z1) {
      const ex = x1 - x0, ez = z1 - z0, a = ex * ex + ez * ez;
      const a1 = Math.floor((Math.max(x0, x1) + R) / C), b0 = Math.floor((Math.min(z0, z1) - R) / C), b1 = Math.floor((Math.max(z0, z1) + R) / C);
      for (let ca = Math.floor((Math.min(x0, x1) - R) / C); ca <= a1; ca++) for (let cb = b0; cb <= b1; cb++) {
        const l = cells.get(ca * 100003 + cb); if (!l) continue;
        for (let j = 0; j < l.length; j += 2) {
          const T = all[l[j]], i = l[j + 1];
          if (T.hid[i] && T.hid[i - 1]) continue;
          // (the closest points of the two segments: u along this line, v along the track's - Ericson 5.1.9)
          const fx = T.x[i] - T.x[i - 1], fz = T.z[i] - T.z[i - 1], e = fx * fx + fz * fz, rx = x0 - T.x[i - 1], rz = z0 - T.z[i - 1], f = fx * rx + fz * rz;
          let u = 0, v = 0;
          if (a <= 1e-9) v = e > 1e-9 ? cl(f / e) : 0;
          else {
            const c = ex * rx + ez * rz;
            if (e <= 1e-9) u = cl(-c / a);
            else {
              const b = ex * fx + ez * fz, den = a * e - b * b;
              u = den > 1e-9 ? cl((b * f - c * e) / den) : 0;
              v = (b * u + f) / e;
              if (v < 0) { v = 0; u = cl(-c / a); } else if (v > 1) { v = 1; u = cl((b - c) / a); }
            }
          }
          const px = x0 + ex * u, pz = z0 + ez * u, dx = px - (T.x[i - 1] + fx * v), dz = pz - (T.z[i - 1] + fz * v);
          if (dx * dx + dz * dz > R2 || T.hid[v < 0.5 ? i - 1 : i] === 1) continue;
          if (Math.abs(T.y[i - 1] + (T.y[i] - T.y[i - 1]) * v - groundY(px, pz)) < level) return true;
        }
      }
      return false;
    },
    near(x0, z0, x1, z1) {
      const a1 = Math.floor((Math.max(x0, x1) + R) / G), b0 = Math.floor((Math.min(z0, z1) - R) / G), b1 = Math.floor((Math.max(z0, z1) + R) / G);
      for (let a = Math.floor((Math.min(x0, x1) - R) / G); a <= a1; a++) for (let b = b0; b <= b1; b++) if (coarse.has(a * 100003 + b)) return true;
      return false;
    },
  };
}
/** the rail top under (x, z) (NaN off the tracks) */
export function railY(net, x, z, pad = 0) {
  return nearestTrack(net, x, z, DANGER + pad, _n, { visible: true }) !== null ? _n.y : NaN;
}
