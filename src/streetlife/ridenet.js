// Where the street riders ride, and how a rider moves (src/streetlife/*). Pure: no three.js, works in Node
// (tools/test_streetlife.mjs).
//
// THE NETWORK
//   - footpaths: the footway graph the crowd walks (RN.pedNet from src/osm/roadnet.js buildPedNet: mapped footpaths,
//     shared paths and cycleways, plazas, crossings, generated sidewalks; water already pruned), with what a wheel can't
//     do marked once (flags): steps (OSM highway=steps, matched by geometry), indoor corridors and edges through walls
//     (src/osm/peds.js indoor), edges whose middle isn't rideable ground, Kangaroo Point (W.playable), and the Queen St
//     Mall (MALL: Lime's geofence - a Lime crawls there, so Lime riders keep out; kids don't care)
//   - roads: the kerb lanes of the lane graph (lane 0, ~0.8 m off the kerb), car lanes only, never a motorway, a
//     busway or a raised overpass (its lanes have heights: a rider down here would ride under the deck)
// HOW A RIDER MOVES (a: {x, z, heading, v, mode, ...}; every mode keeps the body on ground a wheel can be on:
// okSpot() - not a building, water, the void or a collider at knee height)
//   path    along footway edges (ei, from -> to, s along it, a keep-left offset lat): steered at a point a little
//           ahead on the route (pure pursuit, so corners are ridden round, not snapped), slowing for bends; at each node
//           the next edge is picked (mostly straight on; a goal biases it), never a flagged one
//   lane    along kerb lanes exactly (le, ls, llat: as the delivery riders in src/delivery.js), lights, the car ahead
//   leg     straight to a point (a hop off the road onto the footpath, onto the road, across it), then path / lane
//   circle  round a centre (kids taking over an intersection)
//   stop    braking to a standstill where they are
// steer() turns the heading toward a target at a rate a rider can (lean ~0.4 g), moves on, and refuses any step onto
// ground that isn't rideable (the step is taken back and they slow down: blocked).
export const F = { BAD: 1, MALL: 2, CROSS: 4, SIG: 8, ROADY: 16 };
const SURF_BAD = [true, true, false, false, false, false, true, false, false, false, true, false, false, false];   // void water building lagoon
const ROADS = [false, false, true, false, false, false, false, true, true, false, false, false, false, false];       // road, bridge, busway
const TAU = Math.PI * 2;
export const wrapA = a => a - TAU * Math.round(a / TAU);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LAT_A = 3.6;            // m/s2 of cornering (~0.37 g)
const KERB_GAP = 0.85;
// A cell grid built as a Map of growable lists, kept packed (2026-10-19, the phone's live heap): one sorted key list, a
// start per key, one typed array of the values - the same values in the same order per cell, so the same answers.
// cell(key) -> the start..end range of the cell's values in .data (-1 when the cell is empty)
function packGrid(map, Ctor) {
  const keys = Float64Array.from([...map.keys()].sort((a, b) => a - b)), start = new Int32Array(keys.length + 1);
  let n = 0; for (let i = 0; i < keys.length; i++) { start[i] = n; n += map.get(keys[i]).length; } start[keys.length] = n;
  const data = new Ctor(n); for (let i = 0; i < keys.length; i++) data.set(map.get(keys[i]), start[i]);
  map.clear();
  const slot = k => { let lo = 0, hi = keys.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1, v = keys[m]; if (v === k) return m; if (v < k) lo = m + 1; else hi = m - 1; } return -1; };
  return { data, start, slot };
}

/** The rideable network over W (world), RN (road net), net (the footway graph peds walk: peds.net), indoor (peds.indoor),
 *  col (the collision world, optional). */
export function createRideNet({ W, RN, net, indoor = null, col = null }) {
  const N = net.nodes, E = net.edges;
  const flags = new Uint8Array(E.length);
  // ---- steps: OSM steps ways in a 4 m grid of segments
  const SG = 4, steps = new Map();
  for (const r of W.roads || []) {
    if (r.hw !== 'steps' || !r.pts || r.pts.length < 2) continue;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      const x0 = Math.floor((Math.min(a[0], b[0]) - 1.5) / SG), x1 = Math.floor((Math.max(a[0], b[0]) + 1.5) / SG);
      const z0 = Math.floor((Math.min(a[1], b[1]) - 1.5) / SG), z1 = Math.floor((Math.max(a[1], b[1]) + 1.5) / SG);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const k = gx * 73856093 ^ gz * 19349663;
        let L = steps.get(k); if (!L) steps.set(k, L = []);
        L.push(a[0], a[1], b[0], b[1]);
      }
    }
  }
  const ST = packGrid(steps, Float64Array);
  const nearSteps = (x, z, d) => {
    const si = ST.slot(Math.floor(x / SG) * 73856093 ^ Math.floor(z / SG) * 19349663);
    if (si < 0) return false;
    const L = ST.data;
    for (let i = ST.start[si], i1 = ST.start[si + 1]; i < i1; i += 4) {
      const ax = L[i], az = L[i + 1], dx = L[i + 2] - ax, dz = L[i + 3] - az, l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - ax) * dx + (z - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - x, ez = az + dz * t - z;
      if (ex * ex + ez * ez < d * d) return true;
    }
    return false;
  };
  const playable = (x, z) => (W.playable ? W.playable(x, z) : true);
  const surf = (x, z) => W.surfaceAt(x, z) | 0;
  const wet = (x, z) => (W.isWater ? W.isWater(x, z) : false);
  /** ground a wheel can be on (roads included), clear of colliders at knee height */
  function okSpot(x, z) {
    const c = surf(x, z);
    if (SURF_BAD[c] || !W.walkable(x, z) || wet(x, z)) return false;
    if (col && col.pointBlocked(x, W.groundY(x, z) + 0.55, z)) return false;
    return true;
  }
  const isRoadAt = (x, z) => ROADS[surf(x, z)] === true;
  /** a straight ride from a to b stays on rideable ground (every 0.5 m); road allowed or not */
  function clearLine(ax, az, bx, bz, road = true) {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
    for (let i = 0; i <= n; i++) {
      const x = ax + (bx - ax) * i / n, z = az + (bz - az) * i / n;
      if (!okSpot(x, z) || (!road && isRoadAt(x, z))) return false;
    }
    return true;
  }
  // ---- per edge
  let nSteps = 0, nIndoor = 0, nBadGround = 0, nMall = 0;
  for (let i = 0; i < E.length; i++) {
    const e = E[i];
    if (e.dead) { flags[i] = F.BAD; continue; }
    const A = N[e.a], B = N[e.b], len = e.len || Math.hypot(B.x - A.x, B.z - A.z);
    let f = 0;
    if (indoor && indoor[i]) { f |= F.BAD; nIndoor++; }
    if (e.cross) { f |= F.CROSS; if (e.cross.sig) f |= F.SIG; }
    // the middle 60%: steps along most of it, ground that isn't rideable, the Mall, the road
    const n = Math.max(1, Math.round(len * 0.6));
    let st = 0, bad = 0, mall = 0, road = 0, bld = 0;
    for (let k = 0; k < n; k++) {
      const t = n === 1 ? 0.5 : 0.2 + 0.6 * k / (n - 1), x = A.x + (B.x - A.x) * t, z = A.z + (B.z - A.z) * t;
      if (nearSteps(x, z, 1.0)) st++;
      const c = surf(x, z);
      if (SURF_BAD[c] || wet(x, z) || !playable(x, z)) bad++;
      if (c === 6) bld++;
      if (c === 12) mall++;
      if (ROADS[c]) road++;
    }
    if (st / n > 0.45) { f |= F.BAD; nSteps++; }
    if (!e.cross && (bad / n > 0.34 || bld > 0)) { f |= F.BAD; nBadGround++; }   // (any building: solid, a rider would stick in it)
    // the Mall: any metre of it (a Lime rider who keeps out of it keeps out of all of it)
    let inMall = mall > 0;
    for (let k = 0, m = Math.max(2, Math.ceil(len)); k <= m && !inMall; k++) { const t = 0.02 + 0.96 * k / m; if (surf(A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t) === 12) inMall = true; }
    if (inMall) { f |= F.MALL; nMall++; }
    if (road / n > 0.5) f |= F.ROADY;
    flags[i] = f;
  }
  // ---- node grid (8 m) over nodes with at least one rideable edge
  const NG = 8, grid = new Map();
  const nodeOk = new Uint8Array(N.length);
  for (let k = 0; k < N.length; k++) {
    let ok = false; for (const j of N[k].adj) if (!(flags[j] & F.BAD)) { ok = true; break; }
    if (!ok || !playable(N[k].x, N[k].z)) continue;
    nodeOk[k] = 1;
    const key = Math.floor(N[k].x / NG) * 73856093 ^ Math.floor(N[k].z / NG) * 19349663;
    let L = grid.get(key); if (!L) grid.set(key, L = []); L.push(k);
  }
  const NGP = packGrid(grid, Int32Array);
  /** nearest node with a rideable edge within maxR (filter(k) optional), or -1 */
  function nearestNode(x, z, maxR = 12, filter = null) {
    const r = Math.ceil(maxR / NG), cx = Math.floor(x / NG), cz = Math.floor(z / NG);
    let best = -1, bd = maxR * maxR;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const si = NGP.slot(i * 73856093 ^ j * 19349663); if (si < 0) continue;
      for (let q = NGP.start[si], q1 = NGP.start[si + 1]; q < q1; q++) { const k = NGP.data[q]; const d = (N[k].x - x) ** 2 + (N[k].z - z) ** 2; if (d < bd && (!filter || filter(k))) { bd = d; best = k; } }
    }
    return best;
  }
  /** nodes within [minR, maxR] (filter optional), for spawning and hops */
  function nodesNear(x, z, minR, maxR, filter = null, out = []) {
    out.length = 0;
    const r = Math.ceil(maxR / NG), cx = Math.floor(x / NG), cz = Math.floor(z / NG);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const si = NGP.slot(i * 73856093 ^ j * 19349663); if (si < 0) continue;
      for (let q = NGP.start[si], q1 = NGP.start[si + 1]; q < q1; q++) { const k = NGP.data[q]; const d = Math.hypot(N[k].x - x, N[k].z - z); if (d >= minR && d <= maxR && (!filter || filter(k))) out.push(k); }
    }
    return out;
  }
  // ---- edge grid (8 m): every rideable, non-crossing footway edge in the cells along it (hops onto the footpath land on
  // an edge, not just a node: straight footpaths are long edges with nodes far apart)
  const egrid = new Map();
  for (let i = 0; i < E.length; i++) {
    if (flags[i] & (F.BAD | F.CROSS | F.ROADY)) continue;
    const A = N[E[i].a], B = N[E[i].b], len = Math.hypot(B.x - A.x, B.z - A.z), n = Math.max(1, Math.ceil(len / 4));
    const seen = new Set();
    for (let k = 0; k <= n; k++) {
      const x = A.x + (B.x - A.x) * k / n, z = A.z + (B.z - A.z) * k / n, key = Math.floor(x / NG) * 73856093 ^ Math.floor(z / NG) * 19349663;
      if (seen.has(key)) continue; seen.add(key);
      let L = egrid.get(key); if (!L) egrid.set(key, L = []); L.push(i);
    }
  }
  const EGP = packGrid(egrid, Int32Array);
  const EP = { ei: -1, x: 0, z: 0, d: 0 };
  /** the nearest point within maxR on a rideable footway edge (not a crossing, not on the road) -> {ei, x, z, d} | null */
  function nearestEdgePoint(x, z, maxR = 6, a = null) {
    const r = Math.ceil(maxR / NG), cx = Math.floor(x / NG), cz = Math.floor(z / NG);
    let bd = maxR * maxR; EP.ei = -1;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const si = EGP.slot(i * 73856093 ^ j * 19349663); if (si < 0) continue;
      for (let q = EGP.start[si], q1 = EGP.start[si + 1]; q < q1; q++) {
        const ei = EGP.data[q];
        if (a && !rideable(ei, a)) continue;
        const A = N[E[ei].a], B = N[E[ei].b], dx = B.x - A.x, dz = B.z - A.z, l2 = dx * dx + dz * dz || 1e-9;
        let t = ((x - A.x) * dx + (z - A.z) * dz) / l2; t = t < 0.02 ? 0.02 : t > 0.98 ? 0.98 : t;
        const px = A.x + dx * t, pz = A.z + dz * t, d = (px - x) ** 2 + (pz - z) ** 2;
        if (d < bd) { bd = d; EP.ei = ei; EP.x = px; EP.z = pz; }
      }
    }
    if (EP.ei < 0) return null;
    EP.d = Math.sqrt(bd);
    return EP;
  }
  /** may this rider use footway edge j? (kind: 'scooter' | 'kid'; bad: a careless Lime rider goes into the Mall) */
  function rideable(j, a) {
    const f = flags[j];
    if (f & F.BAD) return false;
    if ((f & F.MALL) && a && a.kind === 'scooter' && !a.bad) return false;
    return true;
  }
  // ---- lanes
  const LE = RN.edges;
  const laneOk = new Uint8Array(LE.length);
  for (const e of LE) {
    let ok = false;
    if (e.kind === 0) ok = !!e.car && !(e.road && /^(motorway|trunk|busway)/.test(e.road.hw || '')) && !e.bus;
    else if (e.kind === 1) { const a = LE[e.a], b = LE[e.b]; ok = !!(a && b && a.kind === 0 && b.kind === 0); }
    // raised: an overpass / ramp (a river bridge's raised span is the ground there: W.groundY carries a rider up it)
    if (ok && e.ys && e.ys.some(y => y > 0.3) && !(e.road && W.riverBridges?.isBridgeRoad(e.road))) ok = false;
    if (ok) { const m = e.pts[Math.floor(e.pts.length / 2)]; if (!playable(m[0], m[1]) || (RN.inPlay && !RN.inPlay(m[0], m[1]))) ok = false; }
    laneOk[e.i] = ok ? 1 : 0;
  }
  for (const e of LE) if (e.kind === 1 && laneOk[e.i] && !(laneOk[e.a] && laneOk[e.b])) laneOk[e.i] = 0;
  const kerbLane = e => !!e && e.kind === 0 && laneOk[e.i] === 1 && e.lane === 0;
  const kerbOf = e => (e.kind === 0 && e.link ? Math.max(0, e.link.w / 2 - e.off - KERB_GAP) : 0.6);
  const kerbAt = (e, s) => {
    if (e.kind === 0) return kerbOf(e);
    const a = LE[e.a], b = LE[e.b], t = e.len > 0 ? Math.min(1, s / e.len) : 1;
    return (a ? kerbOf(a) : 0.6) * (1 - t) + (b ? kerbOf(b) : 0.6) * t;
  };
  // the edges into each kerb lane (to put someone upstream of a junction)
  const into = new Map();
  for (const e of LE) if (laneOk[e.i]) for (const o of e.out || []) { if (!laneOk[o]) continue; let L = into.get(o); if (!L) into.set(o, L = []); L.push(e.i); }
  const LP = {};
  /** the nearest kerb-lane point within maxD (dir: prefer lanes running along dirx, dirz) -> {edge, s, x, z} | null */
  function nearestKerb(x, z, maxD = 12, dirx = 0, dirz = 0) {
    const lp = RN.nearestLanePoint(x, z, maxD, LP, e => kerbLane(e) && (!(dirx || dirz) || (() => {
      const p = e.pts, a = p[0], b = p[p.length - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return ((b[0] - a[0]) * dirx + (b[1] - a[1]) * dirz) / l > 0.15;
    })()));
    return lp ? { edge: lp.edge, s: lp.s, x: lp.x, z: lp.z } : null;
  }
  const SMP = { x: 0, z: 0, dx: 0, dz: 1 };
  function sampleLane(e, s, out = SMP) {
    const P = e.pts, C = e.cum; let i = 0;
    while (i < P.length - 2 && C[i + 1] < s) i++;
    const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - C[i]) / l));
    out.x = a[0] + (b[0] - a[0]) * t; out.z = a[1] + (b[1] - a[1]) * t; out.dx = (b[0] - a[0]) / l; out.dz = (b[1] - a[1]) / l;
    return out;
  }
  const TURN_W = { S: 3, L: 1.6, R: 0.9, U: 0.05 };
  /** the next lane edge after e (a turn edge, or the next lane): weighted, straight on mostly; goal {x, z} biases it */
  function nextLane(e, goal, rng) {
    const outs = e.out; if (!outs || !outs.length) return null;
    let tot = 0; const cand = [];
    for (const i of outs) {
      const t = LE[i]; if (!t || !laneOk[i]) continue;
      const dest = t.kind === 1 ? LE[t.b] : t;
      if (!dest || !laneOk[dest.i]) continue;
      let w = t.kind === 1 ? (TURN_W[t.cls] ?? 1) : 1;
      if (goal) {
        const p = dest.pts[dest.pts.length - 1], q = dest.pts[0], gx = goal.x - q[0], gz = goal.z - q[1], gl = Math.hypot(gx, gz) || 1;
        const dx = p[0] - q[0], dz = p[1] - q[1], dl = Math.hypot(dx, dz) || 1;
        w *= 0.15 + Math.max(0, (dx * gx + dz * gz) / (dl * gl)) ** 2 * 4;
      }
      cand.push(t, w); tot += w;
    }
    if (!cand.length) return null;
    let u = rng() * tot;
    for (let k = 0; k < cand.length; k += 2) { u -= cand[k + 1]; if (u <= 0) return cand[k]; }
    return cand[cand.length - 2];
  }
  const stats = { edges: E.length, steps: nSteps, indoor: nIndoor, badGround: nBadGround, mall: nMall, rideable: flags.reduce((n, f) => n + !(f & F.BAD), 0),
    kerbLanes: LE.filter(e => kerbLane(e)).length };
  return { W, RN, net, N, E, LE, flags, laneOk, okSpot, isRoadAt, clearLine, nearestNode, nodesNear, rideable, nodeOk, nearestEdgePoint,
    kerbLane, kerbOf, kerbAt, sampleLane, nextLane, nearestKerb, into, stats, surf };
}

// ================================================================== moving a rider
// a: { x, z, heading, v, yaw (rate), mode, cruise, kind, bad, ... }; env: { R (ride net), rng, time, signal(j, g, t) }
const _T = { x: 0, z: 0, ux: 0, uz: 1 };
const otherEnd = (e, k) => (e.a === k ? e.b : e.a);
/** turn toward (tx, tz) at a rider's rate, speed toward vt, move: false if the step was refused (not rideable) */
export function steer(a, R, tx, tz, vt, dt, acc = 2.2, dec = 4.5) {
  const dv = vt - a.v;
  a.v += dv > 0 ? Math.min(dv, acc * dt) : Math.max(dv, -dec * dt);
  if (a.v < 0) a.v = 0;
  const want = Math.atan2(tx - a.x, tz - a.z), dh = wrapA(want - a.heading);
  const rate = a.v > 0.4 ? Math.min(3.4, LAT_A / a.v + 0.25) : 2.6;
  let turn = dh * Math.min(1, dt * 7);
  if (turn > rate * dt) turn = rate * dt; else if (turn < -rate * dt) turn = -rate * dt;
  a.heading = wrapA(a.heading + turn);
  a.yaw = dt > 0 ? turn / dt : 0;
  if (Math.abs(dh) > 1.7) a.v = Math.max(0, a.v - dec * dt);           // target behind: slow right down to come round
  const nx = a.x + Math.sin(a.heading) * a.v * dt, nz = a.z + Math.cos(a.heading) * a.v * dt;
  if (a.v * dt < 1e-5) return true;
  if (R.okSpot(nx, nz)) { a.x = nx; a.z = nz; a.blockT = Math.max(0, (a.blockT || 0) - dt); return true; }
  a.v *= 0.5; a.blockT = (a.blockT || 0) + dt;
  return false;
}
// ---------------------------------------------------------------- path (footways)
function edgeDir(R, ei, from, out) {
  const e = R.E[ei], A = R.N[from], B = R.N[otherEnd(e, from)], len = Math.hypot(B.x - A.x, B.z - A.z) || 1e-6;
  out.x = A.x; out.z = A.z; out.ux = (B.x - A.x) / len; out.uz = (B.z - A.z) / len; out.len = len;
  return out;
}
const _D = { x: 0, z: 0, ux: 0, uz: 1, len: 1 }, _D2 = { x: 0, z: 0, ux: 0, uz: 1, len: 1 };
/** put a rider on footway node k, on the edge that runs most along heading h (or a given edge) */
export function startPath(a, R, k, h = a.heading, ei = -1) {
  const Nk = R.N[k];
  if (ei < 0) {
    let best = -1, bc = -9;
    for (const j of Nk.adj) {
      if (!R.rideable(j, a)) continue;
      const o = R.N[otherEnd(R.E[j], k)], dx = o.x - Nk.x, dz = o.z - Nk.z, l = Math.hypot(dx, dz) || 1;
      const c = (dx * Math.sin(h) + dz * Math.cos(h)) / l + (a.rng ? a.rng() * 0.3 : 0);
      if (c > bc) { bc = c; best = j; }
    }
    ei = best;
  }
  if (ei < 0) return false;
  a.mode = 'path'; a.ei = ei; a.from = k; a.to = otherEnd(R.E[ei], k); a.s = 0; a.next = -1; a.waitT = 0; a.crossOk = false;
  const d = edgeDir(R, ei, k, _D);
  a.s = Math.max(0, (a.x - d.x) * d.ux + (a.z - d.z) * d.uz);
  return true;
}
/** put a rider on footway edge ei where they are, heading the way of h (from = the end behind them) */
export function startOnEdge(a, R, ei, h = a.heading) {
  const e = R.E[ei], A = R.N[e.a], B = R.N[e.b];
  const fwd = (B.x - A.x) * Math.sin(h) + (B.z - A.z) * Math.cos(h) >= 0;
  return startPath(a, R, fwd ? e.a : e.b, h, ei);
}
/** the footway edge after a.ei at node a.to: straight on mostly, a goal {x, z} biases it; a dead end turns round */
export function chooseNext(a, R, rng, goal = null) {
  const k = a.to, Nk = R.N[k];
  const d = edgeDir(R, a.ei, a.from, _D);
  let tot = 0; const cand = [];
  for (const j of Nk.adj) {
    if (j === a.ei || !R.rideable(j, a)) continue;
    const o = R.N[otherEnd(R.E[j], k)], vx = o.x - Nk.x, vz = o.z - Nk.z, l = Math.hypot(vx, vz) || 1;
    const c = (d.ux * vx + d.uz * vz) / l;
    if (c < -0.55) continue;                                           // sharper than ~125 degrees
    let w = 0.12 + (c + 1) * (c + 1);
    if ((R.flags[j] & F.CROSS) && a.kind === 'scooter' && !a.bad) w *= 0.45;
    if (goal) { const gx = goal.x - Nk.x, gz = goal.z - Nk.z, gl = Math.hypot(gx, gz) || 1; w *= 0.2 + 3 * Math.max(0, (vx * gx + vz * gz) / (l * gl)) ** 2; }
    if (a.recent && a.recent.includes(j)) w *= 0.25;                  // not round the same block again and again
    const far = R.N[otherEnd(R.E[j], k)];
    if (far.adj.length < 2) w *= (R.flags[j] & F.CROSS) ? 0.002 : 0.05;  // a dead end (a crossing to nowhere: almost never)
    cand.push(j, w); tot += w;
  }
  if (!cand.length) return a.ei;                                       // dead end: back the way they came
  let u = rng() * tot;
  for (let i = 0; i < cand.length; i += 2) { u -= cand[i + 1]; if (u <= 0) return cand[i]; }
  return cand[cand.length - 2];
}
/** the point L m ahead on the rider's footway route (keep-left offset lat), and the bend coming up */
function pathAhead(a, R, L, out) {
  const d = edgeDir(R, a.ei, a.from, _D);
  const rem = d.len - a.s;
  if (L <= rem || a.next < 0) {
    const s = Math.min(a.s + L, d.len + (a.next < 0 ? 0 : 0));
    out.x = d.x + d.ux * s + d.uz * a.lat; out.z = d.z + d.uz * s - d.ux * a.lat; out.ux = d.ux; out.uz = d.uz;
    return out;
  }
  const n = edgeDir(R, a.next, a.to, _D2), s2 = Math.min(L - rem, n.len);
  out.x = n.x + n.ux * s2 + n.uz * a.lat; out.z = n.z + n.uz * s2 - n.ux * a.lat; out.ux = n.ux; out.uz = n.uz;
  return out;
}
/** one step along the footways. env: { rng, time, signal(cross) -> may go now, carNear(x, z) -> a car is coming,
 *  goal, vmax (from avoidance), dodge (m to the left of the line) }. -> 'ok' | 'blocked' */
export function stepPath(a, R, dt, env) {
  const rng = env.rng;
  let d = edgeDir(R, a.ei, a.from, _D);
  // pick the next edge well before the node
  if (a.next < 0 && d.len - a.s < 4 + a.v * 1.2) a.next = chooseNext(a, R, rng, env.goal);
  // a dead end: round now, on the spot (slowly), rather than riding on into it
  if (a.next === a.ei && (d.len - a.s < 1.6 || a.v < 0.6)) {
    const t = a.from; a.from = a.to; a.to = t; a.s = Math.max(0, d.len - a.s); a.next = -1; a.crossOk = !!(R.flags[a.ei] & F.CROSS);
    d = edgeDir(R, a.ei, a.from, _D);
  }
  // keep left: a lateral offset toward the target (narrower near walls: eased back while the offset point isn't rideable)
  const latT = a.latT ?? 0.6;
  const lx = d.x + d.ux * Math.min(a.s + 1.5, d.len) + d.uz * latT, lz = d.z + d.uz * Math.min(a.s + 1.5, d.len) - d.ux * latT;
  const want = R.okSpot(lx, lz) ? latT : 0;
  a.lat += (want - a.lat) * Math.min(1, dt * 1.5);
  // speed: cruise, the bend ahead, a crossing to wait at, avoidance
  let vt = a.cruise;
  const rem = d.len - a.s;
  if (a.next >= 0) {
    const n = edgeDir(R, a.next, a.to, _D2);
    const c = a.next === a.ei ? -1 : d.ux * n.ux + d.uz * n.uz;
    const vC = 1.3 + (c + 1) * 0.5 * Math.max(0, a.cruise - 1.3);
    vt = Math.min(vt, Math.sqrt(vC * vC + 2 * 2.6 * Math.max(0, rem - 0.8)));
    // a road crossing next: wait at the kerb for the walk light / a gap (careless riders and kids barely look)
    if ((R.flags[a.next] & F.CROSS) && !(R.flags[a.ei] & F.CROSS) && !a.crossOk) {
      const go = env.crossing ? env.crossing(a, R.E[a.next]) : true;
      if (go) a.crossOk = true;
      else { vt = Math.min(vt, Math.sqrt(2 * 3.2 * Math.max(0, rem - 1.2))); a.waitT = (a.waitT || 0) + (a.v < 0.3 ? dt : 0); if (a.waitT > 14) a.crossOk = true; }
    }
  }
  if ((R.flags[a.ei] & F.MALL) && a.kind === 'scooter') vt = Math.min(vt, 2.6);   // (a careless Lime in the Mall: the geofence crawl)
  if (env.vmax !== undefined) vt = Math.min(vt, env.vmax);
  // aim a little ahead on the route (plus any dodge round someone, to the left of the line)
  const L = 1.1 + 0.32 * Math.max(a.v, 1.5);
  const T = pathAhead(a, R, L, _T);
  let tx = T.x, tz = T.z;
  if (env.dodge) {
    const ox = tx + T.uz * env.dodge, oz = tz - T.ux * env.dodge;
    if (R.okSpot(ox, oz) && R.clearLine(a.x, a.z, ox, oz)) { tx = ox; tz = oz; } else if (env.vmaxNoDodge !== undefined) vt = Math.min(vt, env.vmaxNoDodge);
  }
  const moved = steer(a, R, tx, tz, vt, dt);
  // progress along the edge (projected); past its end: on to the next one
  a.s = (a.x - d.x) * d.ux + (a.z - d.z) * d.uz;
  let guard = 0;
  while (a.s >= d.len - 0.05 && guard++ < 4) {
    if (a.next < 0) a.next = chooseNext(a, R, rng, env.goal);
    const nx = a.next, from = a.to;
    if (a.recent) { a.recent.push(a.ei); if (a.recent.length > 8) a.recent.shift(); }
    a.ei = nx; a.from = from; a.to = otherEnd(R.E[nx], from); a.next = -1; a.crossOk = !!(R.flags[nx] & F.CROSS) && a.crossOk; a.waitT = 0;
    d = edgeDir(R, a.ei, a.from, _D);
    a.s = Math.max(0, (a.x - d.x) * d.ux + (a.z - d.z) * d.uz);
    if (!(R.flags[a.ei] & F.CROSS)) a.crossOk = false;
  }
  if (a.s < -2) a.s = 0;
  // drifted well off the line (pushed, a dodge that went on): eased back to it
  const off = (a.x - d.x) * d.uz - (a.z - d.z) * d.ux;               // + = left of the line
  if (Math.abs(off - a.lat) > 2.2) {
    const s = Math.max(0, Math.min(d.len, a.s)), px = d.x + d.ux * s + d.uz * a.lat, pz = d.z + d.uz * s - d.ux * a.lat;
    if (R.okSpot(px, pz)) { a.x += (px - a.x) * Math.min(1, dt * 3); a.z += (pz - a.z) * Math.min(1, dt * 3); }
  }
  if (!moved && (a.blockT || 0) > 0.6) {                               // stuck on a corner: onto the line itself
    const s = Math.max(0, Math.min(d.len, a.s + 0.5)), px = d.x + d.ux * s, pz = d.z + d.uz * s;
    if (R.okSpot(px, pz)) { a.x = px; a.z = pz; a.heading = Math.atan2(d.ux, d.uz); a.blockT = 0; }
    return 'blocked';
  }
  return 'ok';
}
// ---------------------------------------------------------------- lane (kerb lanes)
export function startLane(a, R, edge, s, lat = null) {
  const e = edge.kind === 0 && edge.lane !== 0 && edge.link?.lanes?.[edge.dir]?.[0] ? edge.link.lanes[edge.dir][0] : edge;
  a.mode = 'lane'; a.le = e.i; a.ls = Math.max(0, Math.min(e.len, s * (e.len / (edge.len || e.len || 1)))); a.lnext = null; a.sq = 0;
  const p = R.sampleLane(e, a.ls);
  a.llat = lat ?? ((a.x - p.x) * p.dz - (a.z - p.z) * p.dx);
  return true;
}
/** one step along the kerb lanes. env: { rng, time, goal, red(e) -> stop for this light, vmax, carAhead(a) -> m/s cap }
 *  -> 'ok' | 'end' (no way on: a dead end with no U-turn) */
export function stepLane(a, R, dt, env) {
  const LE = R.LE, rng = env.rng;
  let e = LE[a.le];
  if (!e) return 'end';
  let vt = a.cruise;
  if (e.kind === 1 && (e.cls === 'L' || e.cls === 'R' || e.cls === 'U')) vt = Math.min(vt, 4.4);
  if (e.len - a.ls < 14) {
    if (!a.lnext) a.lnext = R.nextLane(e, env.goal, rng) || -1;
    const n = a.lnext;
    if (n !== -1 && n.kind === 1 && n.cls !== 'S') vt = Math.min(vt, 4.4 + (e.len - a.ls) * 0.35);
  }
  if (e.sig && a.ls < e.sig.s && env.red) {
    const d = e.sig.s - a.ls - 0.8;
    if (d < 30 && env.red(a, e, d)) vt = Math.min(vt, Math.sqrt(2 * 3.4 * Math.max(0, d)));
  }
  if (env.vmax !== undefined) vt = Math.min(vt, env.vmax);
  const dv = vt - a.v;
  a.v += dv > 0 ? Math.min(dv, 2.0 * dt) : Math.max(dv, -5.5 * dt);
  if (a.v < 0) a.v = 0;
  a.ls += a.v * dt;
  let guard = 0;
  while (a.ls > e.len && guard++ < 6) {
    let n = a.lnext && a.lnext !== -1 ? a.lnext : R.nextLane(e, env.goal, rng);
    if (!n) {                                                            // dead end: round onto the other side
      const L = e.link, back = L && L.lanes && L.lanes[-e.dir] && L.lanes[-e.dir][0];
      if (!back || !R.kerbLane(back)) { a.ls = e.len; a.v = 0; return 'end'; }
      const p0 = R.sampleLane(e, e.len), px = p0.x + p0.dz * a.llat, pz = p0.z - p0.dx * a.llat, q = R.sampleLane(back, 0);
      a.le = back.i; a.ls = 0; a.lnext = null; a.llat = (px - q.x) * q.dz - (pz - q.z) * q.dx; e = back; continue;
    }
    const over = a.ls - e.len;
    if (n.kind === 0 && n.lane !== 0 && n.link?.lanes?.[n.dir]?.[0]) { const k0 = n.link.lanes[n.dir][0]; a.llat -= (k0.off - n.off); n = k0; }
    a.le = n.i; a.ls = over; a.lnext = null; e = n;
  }
  let target = Math.max(0, R.kerbAt(e, a.ls) - (a.sq || 0)) + (a.laneOff || 0);
  a.llat += (target - a.llat) * Math.min(1, dt * 1.6);
  const p = R.sampleLane(e, Math.min(a.ls, e.len));
  const x = p.x + p.dz * a.llat, z = p.z - p.dx * a.llat;
  const c = R.surf(x, z);
  if (c !== 2 && c !== 8 && c !== 7) a.sq = Math.min(2.2, (a.sq || 0) + dt * 1.5); else a.sq = Math.max(0, (a.sq || 0) - dt * 0.25);
  const moved = Math.hypot(x - a.x, z - a.z);
  const want = moved > 0.02 ? Math.atan2(x - a.x, z - a.z) : Math.atan2(p.dx, p.dz);
  const dh = wrapA(want - a.heading), turn = dh * Math.min(1, dt * 8);
  a.heading = wrapA(a.heading + turn); a.yaw = dt > 0 ? turn / dt : 0;
  a.x = x; a.z = z;
  return 'ok';
}
// ---------------------------------------------------------------- leg / circle / stop
/** straight to (a.tx, a.tz) at up to vt; -> 'arrived' | 'blocked' | 'ok' */
export function stepLeg(a, R, dt, vt) {
  const d = Math.hypot(a.tx - a.x, a.tz - a.z);
  if (d < 0.9) return 'arrived';
  const ok = steer(a, R, a.tx, a.tz, Math.min(vt, 1.2 + d * 1.2), dt);
  if (!ok && (a.blockT || 0) > 1.2) return 'blocked';
  a.legT = (a.legT || 0) + dt;
  if (a.legT > 3 + d / Math.max(1, vt) * 3) return 'blocked';
  return 'ok';
}
/** round the circle a.circ = {x, z, r, dir}: a point ahead on it (vt along it) */
export function stepCircle(a, R, dt, vt) {
  const C = a.circ;
  let th = Math.atan2(a.z - C.z, a.x - C.x);
  const ahead = th + C.dir * Math.min(1.2, (1.4 + 0.3 * a.v) / C.r);
  const tx = C.x + Math.cos(ahead) * C.r, tz = C.z + Math.sin(ahead) * C.r;
  return steer(a, R, tx, tz, vt, dt);
}
export function stepStop(a, R, dt) {
  a.v = Math.max(0, a.v - 4 * dt);
  if (a.v > 0.05) { const nx = a.x + Math.sin(a.heading) * a.v * dt, nz = a.z + Math.cos(a.heading) * a.v * dt; if (R.okSpot(nx, nz)) { a.x = nx; a.z = nz; } else a.v = 0; }
  a.yaw = 0;
}
/** a circle round (cx, cz) a rider can ride (all of it rideable ground): the largest radius in [rMin, rMax] -> r | 0 */
export function circleFits(R, cx, cz, rMin = 3.5, rMax = 7.5) {
  for (let r = rMax; r >= rMin; r -= 0.5) {
    let ok = 0; const n = 24;
    for (let i = 0; i < n; i++) { const t = i / n * TAU; if (R.okSpot(cx + Math.cos(t) * r, cz + Math.sin(t) * r)) ok++; }
    if (ok === n) return r;
  }
  return 0;
}
