// Lane-level road network built from the real OSM roads (W from src/osm/data.js).
//   - directed lane edges with left-hand-traffic offsets, trimmed back from junctions
//   - turn edges: smooth cubic curves through every junction (lane rules: left from the kerb lane,
//     right from the centre lane, straight lane-to-lane), U-turns only at dead ends
//   - signal junctions: OSM signal nodes clustered into junctions, two phase groups by approach bearing,
//     40 s cycle with per-junction offsets, amber + all-red, pedestrian walk phases
//   - bus stops snapped to kerb lanes, busways bus-only; flat road bridges (Victoria Bridge busway ...) as ground.js draws them
//   - police routing (A* on the lane graph), nearest lane point, spawn helpers
//   - pedestrian footway graph (buildPedNet), CityCat river path (buildRiver), elevated visual flow graph
// Pure: no three.js, works in Node (tools/test_traffic.mjs).
import { CAR_TYPES, PED_TYPES } from './data.js';
import { overpassesOf, HCAR } from './overpass.js';
import { clipStreetWays, clipDeckWays, deckClosuresOf } from './boundary_plan.js';

export const CYCLE = 40;
const SKIP_SVC = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access', 'alley']);
const RANK = { motorway: 10, motorway_link: 8, trunk: 9, trunk_link: 7, primary: 8, primary_link: 6, secondary: 7, secondary_link: 5,
  tertiary: 6, tertiary_link: 4, busway: 5, residential: 4, unclassified: 4, road: 4, living_street: 3, service: 2 };
const DEFAULT_KMH = { motorway: 80, motorway_link: 60, trunk: 60, trunk_link: 50, primary: 60, primary_link: 40, secondary: 50, secondary_link: 40,
  tertiary: 50, tertiary_link: 40, busway: 60, residential: 50, unclassified: 50, road: 40, living_street: 10, service: 20 };
// Real CityCat terminals (OSM amenity=ferry_terminal nodes), in route order upstream -> downstream.
export const CITYCAT_TERMINALS = [
  { name: 'North Quay', lat: -27.472723, lon: 153.022454 },
  { name: 'South Bank', lat: -27.4758479, lon: 153.0223302 },
  { name: 'QUT Gardens Point', lat: -27.478506, lon: 153.026209 },
  { name: 'Riverside', lat: -27.4668801, lon: 153.0313428 },
];

// ------------------------------------------------------------------ small geometry helpers
const hyp = Math.hypot;
function lineLen(p) { let s = 0; for (let i = 1; i < p.length; i++) s += hyp(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; }
function cumLen(p) {
  const c = new Float32Array(p.length);
  for (let i = 1; i < p.length; i++) c[i] = c[i - 1] + hyp(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return c;
}
function dedupe(p) {
  const o = [p[0]];
  for (let i = 1; i < p.length; i++) { const q = o[o.length - 1]; if (hyp(p[i][0] - q[0], p[i][1] - q[1]) > 0.05) o.push(p[i]); }
  if (o.length === 1 && p.length > 1) o.push(p[p.length - 1]);
  return o;
}
function pointAt(p, s) {
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const l = hyp(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (acc + l >= s || i === p.length - 1) {
      const t = l > 0 ? Math.max(0, Math.min(1, (s - acc) / l)) : 0;
      return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t];
    }
    acc += l;
  }
  return [p[0][0], p[0][1]];
}
function subLine(p, s0, s1) {
  const out = [pointAt(p, s0)];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    acc += hyp(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (acc > s0 + 0.01 && acc < s1 - 0.01) out.push([p[i][0], p[i][1]]);
  }
  out.push(pointAt(p, s1));
  return out;
}
/** Offset a polyline sideways; + = left of travel (left normal = (dz, -dx) with x east, z south). */
// points every <= step m along a polyline (lanes up a river bridge's raised span follow its profile: src/osm/riverbridges.js)
function densify(p, step) {
  const out = [p[0]];
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i], n = Math.max(1, Math.ceil(hyp(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}
function offsetLine(p, off) {
  const n = p.length, out = new Array(n);
  if (!off) { for (let i = 0; i < n; i++) out[i] = [p[i][0], p[i][1]]; return out; }
  for (let i = 0; i < n; i++) {
    let nx = 0, nz = 0;
    if (i > 0) { const dx = p[i][0] - p[i - 1][0], dz = p[i][1] - p[i - 1][1], l = hyp(dx, dz) || 1; nx += dz / l; nz += -dx / l; }
    if (i < n - 1) { const dx = p[i + 1][0] - p[i][0], dz = p[i + 1][1] - p[i][1], l = hyp(dx, dz) || 1; nx += dz / l; nz += -dx / l; }
    const l = hyp(nx, nz) || 1; nx /= l; nz /= l;
    // miter scale: 1/cos(half angle), limited
    let k = 1;
    if (i > 0 && i < n - 1) {
      const dx = p[i][0] - p[i - 1][0], dz = p[i][1] - p[i - 1][1], ll = hyp(dx, dz) || 1;
      const c = (dz / ll) * nx + (-dx / ll) * nz;
      k = 1 / Math.max(0.5, c);
    }
    out[i] = [p[i][0] + nx * off * k, p[i][1] + nz * off * k];
  }
  return out;
}
function dirAt(p, fromStart, look = 6) {       // unit direction at an end, pointing along the line away from that end
  const q = fromStart ? p : p.slice().reverse();
  let acc = 0, j = 1;
  for (; j < q.length - 1; j++) { acc += hyp(q[j][0] - q[j - 1][0], q[j][1] - q[j - 1][1]); if (acc >= look) break; }
  const dx = q[j][0] - q[0][0], dz = q[j][1] - q[0][1], l = hyp(dx, dz) || 1;
  return [dx / l, dz / l];
}
function segHit(ax, az, bx, bz, cx, cz, dx, dz) {   // proper segment intersection
  const r1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax), r2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  if ((r1 > 0 && r2 > 0) || (r1 < 0 && r2 < 0)) return false;
  const r3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx), r4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  if ((r3 > 0 && r4 > 0) || (r3 < 0 && r4 < 0)) return false;
  return !(r1 === 0 && r2 === 0);
}
function linesCross(p, q, skip = 0) {
  for (let i = skip; i < p.length - 1; i++) for (let j = skip; j < q.length - 1; j++)
    if (segHit(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], q[j][0], q[j][1], q[j + 1][0], q[j + 1][1])) return true;
  return false;
}
function ptSegD2(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1e-9;
  let t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = a[0] + dx * t - x, ez = a[1] + dz * t - z; return ex * ex + ez * ez;
}
function linesNear(p, q, d) {                   // do two polylines pass within d of each other (vertex-to-segment)?
  const d2 = d * d;
  for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length - 1; j++) if (ptSegD2(p[i][0], p[i][1], q[j], q[j + 1]) < d2) return true;
  for (let i = 0; i < q.length; i++) for (let j = 0; j < p.length - 1; j++) if (ptSegD2(q[i][0], q[i][1], p[j], p[j + 1]) < d2) return true;
  return false;
}
function projectOn(p, cum, x, z) {             // nearest point on polyline -> {s, d, i}
  let best = 1e18, bs = 0, bi = 0;
  for (let i = 0; i < p.length - 1; i++) {
    const ax = p[i][0], az = p[i][1], dx = p[i + 1][0] - ax, dz = p[i + 1][1] - az, l2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - ax) * dx + (z - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t - x, pz = az + dz * t - z, d = px * px + pz * pz;
    if (d < best) { best = d; bs = cum[i] + Math.sqrt(l2) * t; bi = i; }
  }
  return { s: bs, d: Math.sqrt(best), i: bi };
}
function bezier(p0, d0, p3, d1, k0, k1, n) {
  const p1 = [p0[0] + d0[0] * k0, p0[1] + d0[1] * k0], p2 = [p3[0] - d1[0] * k1, p3[1] - d1[1] * k1];
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
  return out;
}
function angDiffPi(a, b) { let d = Math.abs(a - b) % Math.PI; return d > Math.PI / 2 ? Math.PI - d : d; }   // difference of axes (mod 180)
function hash32(n) { n = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b); n ^= n >>> 13; n = Math.imul(n, 0xc2b2ae35); n ^= n >>> 16; return n >>> 0; }
export function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

class Heap {                                   // binary min-heap of (key, value)
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const K = this.k, V = this.v; let i = K.length; K.push(key); V.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0], lk = K.pop(), lv = V.pop(), n = K.length;
    if (n) {
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= lk) break; K[i] = K[c]; V[i] = V[c]; i = c; }
      K[i] = lk; V[i] = lv;
    }
    return top;
  }
}

// ------------------------------------------------------------------ crossings with no shared node
// Proper crossings between ways of `ways` that share no node (both drawn at street level). Returns { ways: the list
// with copies of the crossing ways that carry a synthetic node (negative id) at each crossing, ids: those node ids,
// orig: copy -> original record }.
function flatCrossings(ways, yAt = null) {
  const C = 40, grid = new Map();
  ways.forEach((r, wi) => {
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      for (let x = Math.floor(Math.min(a[0], b[0]) / C); x <= Math.floor(Math.max(a[0], b[0]) / C); x++)
        for (let z = Math.floor(Math.min(a[1], b[1]) / C); z <= Math.floor(Math.max(a[1], b[1]) / C); z++) {
          const k = x * 100000 + z; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push([wi, i - 1]);
        }
    }
  });
  const nodeSets = ways.map(r => new Set(r.nodes));
  const cuts = new Map(), seen = new Set(), ids = new Set();   // way index -> [{seg, t, id, p}]
  let next = -1;
  for (const l of grid.values()) for (let u = 0; u < l.length; u++) for (let v = u + 1; v < l.length; v++) {
    const [wa, sa] = l[u], [wb, sb] = l[v];
    if (wa === wb) continue;
    const key = wa < wb ? wa + ':' + sa + ':' + wb + ':' + sb : wb + ':' + sb + ':' + wa + ':' + sa;
    if (seen.has(key)) continue; seen.add(key);
    const A = ways[wa], B = ways[wb];
    if (A.nodes.some(id => nodeSets[wb].has(id))) continue;
    const a = A.pts[sa], b = A.pts[sa + 1], c = B.pts[sb], d = B.pts[sb + 1];
    const d1x = b[0] - a[0], d1z = b[1] - a[1], d2x = d[0] - c[0], d2z = d[1] - c[1], den = d1x * d2z - d1z * d2x;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((c[0] - a[0]) * d2z - (c[1] - a[1]) * d2x) / den, s = ((c[0] - a[0]) * d1z - (c[1] - a[1]) * d1x) / den;
    const la = Math.hypot(d1x, d1z), lb = Math.hypot(d2x, d2z);   // 5 cm clear of the segment ends (not a % of them)
    if (!(t * la > 0.05 && (1 - t) * la > 0.05 && s * lb > 0.05 && (1 - s) * lb > 0.05)) continue;
    const id = next--, p = [a[0] + d1x * t, a[1] + d1z * t];
    if (yAt && Math.abs((yAt(A, p[0], p[1]) || 0) - (yAt(B, p[0], p[1]) || 0)) >= HCAR) { next++; continue; }   // one passes over the other
    ids.add(id);
    for (const [w, seg, tt] of [[wa, sa, t], [wb, sb, s]]) { let cl = cuts.get(w); if (!cl) cuts.set(w, cl = []); cl.push({ seg, t: tt, id, p }); }
  }
  const orig = new Map();
  const out = ways.map((r, wi) => {
    const cl = cuts.get(wi);
    if (!cl) return r;
    cl.sort((x, y) => x.seg - y.seg || x.t - y.t);
    const nodes = [], pts = [];
    let k = 0;
    for (let i = 0; i < r.pts.length; i++) {
      nodes.push(r.nodes[i]); pts.push(r.pts[i]);
      while (k < cl.length && cl[k].seg === i) { nodes.push(cl[k].id); pts.push(cl[k].p); k++; }
    }
    const copy = { ...r, nodes, pts };
    orig.set(copy, r);
    return copy;
  });
  return { ways: out, ids, orig };
}

// ------------------------------------------------------------------ generic lane graph from a set of ways
// ways: road records; returns {nodes, links, edges}. opts: {signalIds:Set, flat(r)->bool, y(r)->number, conflicts:bool}
function buildLaneGraph(ways, opts) {
  const use = new Map();
  for (const r of ways) {
    const n = r.nodes.length;
    for (let i = 0; i < n; i++) { const id = r.nodes[i]; use.set(id, (use.get(id) || 0) + (i === 0 || i === n - 1 ? 2 : 1)); }
  }
  const nodes = [], nodeIdx = new Map();
  // OSM draws some intersections as two nodes a metre apart joined by a stub way (Albert St crosses Turbot St as two
  // nodes 0.9 m apart). Each became its own junction with its own conflict set, so a car turning at the second node
  // waited across the first one's box with nothing telling the crossing traffic to stop: gridlock, every few minutes.
  // Vertices closer than SNAP become one node (the first one's position); the stub between them vanishes (a === b).
  const SNAP = 2;
  const vertex = (id, p) => {
    let k = nodeIdx.get(id);
    if (k === undefined) {
      for (const N of nodes) if (Math.abs(N.x - p[0]) < SNAP && Math.abs(N.z - p[1]) < SNAP && Math.hypot(N.x - p[0], N.z - p[1]) < SNAP) { k = N.i; break; }
      if (k === undefined) { k = nodes.length; nodes.push({ i: k, osm: id, x: p[0], z: p[1], ends: [], deg: 0, jid: -1, turns: null }); }
      nodeIdx.set(id, k);
    }
    return k;
  };
  const isV = id => use.get(id) >= 2 || (opts.signalIds && opts.signalIds.has(id));
  let links = [];
  for (const r of ways) {
    let a = vertex(r.nodes[0], r.pts[0]), buf = [r.pts[0]];
    for (let i = 1; i < r.nodes.length; i++) {
      buf.push(r.pts[i]);
      if (isV(r.nodes[i]) || i === r.nodes.length - 1) {
        const b = vertex(r.nodes[i], r.pts[i]);
        const pts = dedupe(buf);
        const len = lineLen(pts);
        if (len > 0.3 && a !== b) links.push({ i: links.length, road: r, a, b, pts, len });
        a = b; buf = [r.pts[i]];
      }
    }
  }
  if (opts.linkOk) { links = links.filter(opts.linkOk); links.forEach((L, i) => { L.i = i; }); }
  // the crossing nodes of overpasses drawn flat (flatCrossings), wherever the vertex merge put them
  if (opts.through) for (const id of opts.through) { const k = nodeIdx.get(id); if (k !== undefined) nodes[k].through = true; }
  // lanes, speeds, per-end directions
  for (const L of links) {
    const r = L.road, w = r.w || 7;
    let nF = 0, nB = 0;
    if (r.oneway) {
      const n = Math.max(1, Math.min(4, r.lanes || Math.round(w / 3.3)));
      if (r.oneway === 1) nF = n; else nB = n;
    } else {
      const n = Math.max(1, Math.min(4, r.lanes ? Math.floor(r.lanes / 2) : Math.round(w / 2 / 3.3)));
      nF = nB = n;
    }
    L.nF = nF; L.nB = nB; L.w = w; L.oneway = !!r.oneway;
    L.kmh = Math.min(70, r.maxspeed > 0 ? r.maxspeed : DEFAULT_KMH[r.hw] || 40);
    L.bus = r.hw === 'busway';
    L.rank = RANK[r.hw] || 3;
    L.y = 0;
    L.dirA = dirAt(L.pts, true); L.dirB = dirAt(L.pts, false);
    nodes[L.a].ends.push({ L, start: true }); nodes[L.b].ends.push({ L, start: false });
  }
  for (const N of nodes) N.deg = N.ends.length;
  // trims at each link end: clear the other carriageways
  for (const L of links) { L.trimA = 0; L.trimB = 0; }
  // lateral offsets of a link's lanes for one direction of travel (the same numbers the lane edges get below)
  const laneOffs = (L, dir) => {
    const n = dir === 1 ? L.nF : L.nB, out = [];
    for (let k = 0; k < n; k++) out.push(L.oneway ? L.w / 2 - L.w * (k + 0.5) / n : (L.w / 2) * (n - k - 0.5) / n);
    return out;
  };
  // the biggest sideways step a lane makes continuing from link P (entering the node) into link Q (leaving it)
  const laneStep = (P, into, Q, outOf) => {
    let d = 0;
    for (const [dp, dq] of [[into, outOf], [-outOf, -into]]) {         // both directions of travel through the node
      const a = laneOffs(P, dp), bq = laneOffs(Q, dq);
      if (!a.length || !bq.length) continue;
      for (let k = 0; k < a.length; k++) d = Math.max(d, Math.abs(a[k] - bq[Math.min(k, bq.length - 1)]));
    }
    return d;
  };
  for (const N of nodes) {
    const E = N.ends;
    for (const e of E) {
      const L = e.L, u = e.start ? L.dirA : L.dirB;
      let t = 0;
      if (E.length === 2) {
        const o = E[0] === e ? E[1] : E[0], v = o.start ? o.L.dirA : o.L.dirB;
        const c = -(u[0] * v[0] + u[1] * v[1]);            // 1 = collinear continuation
        const bend = Math.acos(Math.max(-1, Math.min(1, c)));
        t = Math.min(8, 0.6 + Math.tan(Math.min(1.2, bend / 2)) * Math.max(L.w, o.L.w) * 0.5);
        // a road that continues with its lanes stepped sideways (a lane count or width change between two OSM ways:
        // Ann St's 3 lanes of 14.4 m into 2 of 9.3 m at Turbot St) needs room for the lane change: the connector
        // runs 3.5 x the step. It was 0.6 m a side: cars sidestepped 1.9 m in 1.5 m of travel, their bodies swung
        // into the car alongside, and the two locked nose to tail for 40 s.
        const step = laneStep(L, e.start ? -1 : 1, o.L, o.start ? 1 : -1);
        if (step > 0.5) t = Math.max(t, 0.6 + 1.75 * step);
      } else if (E.length >= 3) {
        for (const o of E) {
          if (o === e) continue;
          const v = o.start ? o.L.dirA : o.L.dirB;
          const cs = u[0] * v[0] + u[1] * v[1], sn = Math.abs(u[0] * v[1] - u[1] * v[0]);
          if (sn < 0.3) continue;
          // shallow merge/diverge wedges get long trims: the whole wedge becomes junction turns, managed by conflicts
          t = Math.max(t, (o.L.w / 2 + (L.w / 2) * Math.abs(cs) + 1.6) / sn);
        }
        t = Math.min(t, 20);
      }
      if (e.start) L.trimA = Math.max(L.trimA, t); else L.trimB = Math.max(L.trimB, t);
    }
  }
  for (const L of links) {
    const maxT = L.len * 0.8;
    if (L.trimA + L.trimB > maxT) { const k = maxT / (L.trimA + L.trimB); L.trimA *= k; L.trimB *= k; }
  }
  // lane edges
  const edges = [];
  // every edge gets the same fields in the same order (one hidden class: the traffic hot loop reads these every frame)
  const mk = (o) => {
    const e = { i: edges.length, kind: o.kind, link: o.link || null, road: o.road || null, dir: o.dir || 0, lane: o.lane || 0, nl: o.nl || 0, off: o.off || 0,
      node: o.node ?? -1, cls: o.cls || '', a: o.a ?? -1, b: o.b ?? -1, from: o.from, to: o.to, pts: o.pts, ys: o.ys || null, cum: null, len: 0,
      vlim: o.vlim, bus: !!o.bus, y0: o.y0 || 0, y1: o.y1 || 0, rank: o.rank || 0, out: [], inn: [], occ: [],
      sig: null, stops: null, jn: -1, conf: null, yieldTo: null, car: false, busOk: false, cc: -1, bb: null };
    e.cum = cumLen(e.pts); e.len = e.cum[e.cum.length - 1];
    edges.push(e);
    return e;
  };
  for (const L of links) {
    L.lanes = {};
    for (const dir of [1, -1]) {
      const n = dir === 1 ? L.nF : L.nB;
      if (!n) continue;
      const base = dir === 1 ? L.pts : L.pts.slice().reverse();
      const t0 = dir === 1 ? L.trimA : L.trimB, t1 = dir === 1 ? L.trimB : L.trimA;
      const cen = subLine(base, t0, L.len - t1);
      const arr = [];
      for (let k = 0; k < n; k++) {
        const off = L.oneway ? L.w / 2 - L.w * (k + 0.5) / n : (L.w / 2) * (n - k - 0.5) / n;
        let pts = offsetLine(cen, off);
        if (opts.dense && opts.dense(L.road)) pts = densify(pts, 4);
        let ys = null, y0 = L.y, y1 = L.y;
        if (opts.yAt && opts.yAt(L.road, pts[0][0], pts[0][1]) !== undefined) {
          ys = new Float32Array(pts.length); for (let q = 0; q < pts.length; q++) ys[q] = opts.yAt(L.road, pts[q][0], pts[q][1]); y0 = ys[0]; y1 = ys[ys.length - 1];
        }
        arr.push(mk({ kind: 0, link: L, road: L.road, dir, lane: k, nl: n, off, from: dir === 1 ? L.a : L.b, to: dir === 1 ? L.b : L.a,
          pts, ys, vlim: L.kmh / 3.6, bus: L.bus, y0, y1, rank: L.rank }));
      }
      L.lanes[dir] = arr;
    }
  }
  // turn edges at every node
  for (const N of nodes) {
    const ins = [], outs = [];
    for (const e of N.ends) {
      const L = e.L;
      // arriving at N: dir 1 if N is L.b (end), dir -1 if N is L.a (start)
      const inDir = e.start ? -1 : 1, outDir = e.start ? 1 : -1;
      if (L.lanes[inDir]) ins.push({ L, dir: inDir, lanes: L.lanes[inDir], d: e.start ? [-L.dirA[0], -L.dirA[1]] : [-L.dirB[0], -L.dirB[1]] });
      if (L.lanes[outDir]) outs.push({ L, dir: outDir, lanes: L.lanes[outDir], d: e.start ? L.dirA : L.dirB });
    }
    const conns = [];
    for (const gi of ins) {
      let any = false;
      const moves = [];
      const through = N.through;   // an overpass drawn flat: the two roads don't meet, each only carries on
      for (const go of outs) {
        if (through && go.L.road !== gi.L.road && !(gi.L.road.name && go.L.road.name === gi.L.road.name)) continue;
        const uturn = go.L === gi.L && go.dir === -gi.dir;
        const cr = gi.d[0] * go.d[1] - gi.d[1] * go.d[0], dt = gi.d[0] * go.d[0] + gi.d[1] * go.d[1];
        const alpha = Math.atan2(-cr, dt);                  // + = left turn
        if (uturn || Math.abs(alpha) > 2.6) continue;
        moves.push({ go, alpha });
      }
      for (const m of moves) {
        const { go, alpha } = m, ni = gi.lanes.length, no = go.lanes.length;
        const cls = Math.abs(alpha) < 0.55 ? 'S' : alpha > 0 ? 'L' : 'R';
        const pairs = [];
        if (cls === 'S' || moves.length === 1) {
          if (ni === 1) for (let j = 0; j < no; j++) pairs.push([0, j]);
          else for (let i = 0; i < ni; i++) pairs.push([i, no === 1 ? 0 : Math.round(i * (no - 1) / (ni - 1))]);
          if (ni > 1 && no > ni) for (let j = 0; j < no; j++) if (!pairs.some(p => p[1] === j)) pairs.push([Math.round(j * (ni - 1) / (no - 1)), j]);
        } else if (cls === 'L') pairs.push([0, 0]);
        else pairs.push([ni - 1, no - 1]);
        for (const [i, j] of pairs) conns.push({ a: gi.lanes[i], b: go.lanes[j], cls, alpha, gi, go });
        any = true;
      }
      if (!any) {                                           // dead end (or no legal exit): U-turn onto the same link
        const back = outs.find(go => go.L === gi.L && go.dir === -gi.dir);
        if (back) for (let i = 0; i < gi.lanes.length; i++) conns.push({ a: gi.lanes[i], b: back.lanes[Math.min(i, back.lanes.length - 1)], cls: 'U', alpha: Math.PI, gi, go: back });
      }
    }
    // in-lanes with no movement (e.g. middle lanes at a T): give them the nearest-lane version of every movement
    for (const gi of ins) for (const a of gi.lanes) {
      if (conns.some(c => c.a === a)) continue;
      const seen = new Set();
      for (const c of conns) if (c.gi === gi && !seen.has(c.go)) {
        seen.add(c.go);
        const j = Math.max(0, Math.min(c.go.lanes.length - 1, a.lane - (gi.lanes.length - c.go.lanes.length)));
        conns.push({ ...c, a, b: c.go.lanes[c.cls === 'L' ? 0 : c.cls === 'R' ? c.go.lanes.length - 1 : j] });
      }
    }
    // out-lanes nobody feeds: feed from the nearest lane of the straightest movement
    for (const go of outs) for (const b of go.lanes) {
      if (conns.some(c => c.b === b)) continue;
      let best = null;
      for (const c of conns) if (c.go === go && (!best || Math.abs(c.alpha) < Math.abs(best.alpha))) best = c;
      if (best) conns.push({ ...best, a: best.gi.lanes[Math.min(best.gi.lanes.length - 1, b.lane)], b });
    }
    const uniq = new Set();
    N.turns = [];
    for (const c of conns) {
      const key = c.a.i + ':' + c.b.i;
      if (uniq.has(key)) continue;
      uniq.add(key);
      const A = c.a, B = c.b;
      const p0 = A.pts[A.pts.length - 1], p3 = B.pts[0];
      const d0 = dirAt(A.pts, false, 3), d1 = dirAt(B.pts, true, 3);
      const d0f = [-d0[0], -d0[1]];                        // travel direction at the end of A
      const chord = hyp(p3[0] - p0[0], p3[1] - p0[1]);
      let pts;
      if (c.cls === 'U') {
        const k = Math.max(3, chord * 0.9); pts = bezier(p0, d0f, p3, d1, k, k, 10);
        if (opts.turnOk && !opts.turnOk(pts)) continue;     // no room to turn round (dead end into a building, etc.)
      }
      else {
        const k = Math.max(0.3, chord * (Math.abs(c.alpha) < 0.3 ? 0.34 : 0.42));
        pts = bezier(p0, d0f, p3, d1, k, k, Math.max(3, Math.min(14, Math.ceil(chord / 1.5))));
      }
      const T = mk({ kind: 1, node: N.i, from: N.i, to: N.i, cls: c.cls, a: A.i, b: B.i, pts, bus: A.bus || B.bus, y0: A.y1, y1: B.y0, rank: A.rank,
        vlim: Math.min(A.vlim, B.vlim) });
      const turnAng = Math.abs(c.alpha);
      if (turnAng > 0.25 && T.len > 0.5) T.vlim = Math.min(T.vlim, Math.max(3.2, Math.sqrt(2.2 * T.len / turnAng)));
      A.out.push(T.i); T.inn.push(A.i); T.out.push(B.i); B.inn.push(T.i);
      N.turns.push(T.i);
    }
  }
  // conflicts between turn edges at real junctions
  if (opts.conflicts) {
    for (const N of nodes) {
      if (N.turns.length < 2) continue;
      const T = N.turns.map(i => edges[i]);
      if (N.deg < 3) {                                      // lane drops: merging turns into the same lane conflict
        for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) if (T[i].a !== T[j].a && (T[i].b === T[j].b || linesNear(T[i].pts, T[j].pts, 2.0))) {
          (T[i].conf || (T[i].conf = [])).push(T[j].i); (T[j].conf || (T[j].conf = [])).push(T[i].i);
        }
        continue;
      }
      for (const t of T) {
        let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
        for (const p of t.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
        t.bb = [x0, z0, x1, z1]; t.conf = [];
      }
      for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
        const a = T[i], b = T[j];
        if (a.a === b.a) continue;                          // same in-lane: sequential
        let hit = a.b === b.b;                              // merging into the same lane
        // crossing paths, or paths that squeeze past each other closer than two car widths allow
        if (!hit && a.bb[0] <= b.bb[2] + 2 && b.bb[0] <= a.bb[2] + 2 && a.bb[1] <= b.bb[3] + 2 && b.bb[1] <= a.bb[3] + 2) hit = linesCross(a.pts, b.pts) || linesNear(a.pts, b.pts, 2.0);
        if (hit) { a.conf.push(b.i); b.conf.push(a.i); }
      }
      for (const t of T) t.bb = null;
    }
  }
  return { nodes, nodeIdx, links, edges };
}

// strongly connected components (iterative Tarjan); returns comp id per edge (-1 = excluded)
function scc(edges, allow) {
  const n = edges.length, idx = new Int32Array(n).fill(-1), low = new Int32Array(n), comp = new Int32Array(n).fill(-1);
  const onStack = new Uint8Array(n), stack = [], work = [];
  let counter = 0, nComp = 0;
  for (let s = 0; s < n; s++) {
    if (idx[s] >= 0 || !allow(edges[s])) continue;
    work.push([s, 0]);
    while (work.length) {
      const top = work[work.length - 1], v = top[0];
      if (top[1] === 0 && idx[v] < 0) { idx[v] = low[v] = counter++; stack.push(v); onStack[v] = 1; }
      const outs = edges[v].out;
      let pushed = false;
      while (top[1] < outs.length) {
        const w = outs[top[1]++];
        if (!allow(edges[w])) continue;
        if (idx[w] < 0) { work.push([w, 0]); pushed = true; break; }
        if (onStack[w]) low[v] = Math.min(low[v], idx[w]);
      }
      if (pushed) continue;
      if (low[v] === idx[v]) { let w; do { w = stack.pop(); onStack[w] = 0; comp[w] = nComp; } while (w !== v); nComp++; }
      work.pop();
      if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
    }
  }
  return { comp, nComp };
}
function bigComps(edges, res, minLen) {        // components with at least minLen metres of lanes (every river bank has its own)
  const tot = new Float64Array(res.nComp);
  for (let i = 0; i < edges.length; i++) if (res.comp[i] >= 0) tot[res.comp[i]] += edges[i].len;
  let best = -1, bl = -1;
  for (let c = 0; c < res.nComp; c++) if (tot[c] > bl) { bl = tot[c]; best = c; }
  const ok = new Uint8Array(res.nComp);
  for (let c = 0; c < res.nComp; c++) if (tot[c] >= minLen || c === best) ok[c] = 1;
  return ok;
}

// ------------------------------------------------------------------ segment grid for nearest-lane queries
function makeGrid(edges, filter, cell = 20) {
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const e of edges) if (filter(e)) for (const p of e.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
  const GW = Math.max(1, Math.ceil((x1 - x0) / cell) + 1), GH = Math.max(1, Math.ceil((z1 - z0) / cell) + 1);
  const buckets = new Map();
  for (const e of edges) {
    if (!filter(e)) continue;
    for (let i = 0; i < e.pts.length - 1; i++) {
      const a = e.pts[i], b = e.pts[i + 1];
      const gx0 = Math.floor((Math.min(a[0], b[0]) - x0) / cell), gx1 = Math.floor((Math.max(a[0], b[0]) - x0) / cell);
      const gz0 = Math.floor((Math.min(a[1], b[1]) - z0) / cell), gz1 = Math.floor((Math.max(a[1], b[1]) - z0) / cell);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        const k = gz * GW + gx; let arr = buckets.get(k); if (!arr) buckets.set(k, arr = []); arr.push(e.i, i);
      }
    }
  }
  return { x0, z0, GW, GH, cell, buckets };
}
function gridNearest(G, edges, x, z, maxD, filter, out) {
  const r = Math.ceil(maxD / G.cell), cx = Math.floor((x - G.x0) / G.cell), cz = Math.floor((z - G.z0) / G.cell);
  let best = maxD * maxD, be = -1, bi = 0, bt = 0;
  for (let gz = cz - r; gz <= cz + r; gz++) {
    if (gz < 0 || gz >= G.GH) continue;
    for (let gx = cx - r; gx <= cx + r; gx++) {
      if (gx < 0 || gx >= G.GW) continue;
      const arr = G.buckets.get(gz * G.GW + gx); if (!arr) continue;
      for (let k = 0; k < arr.length; k += 2) {
        const e = edges[arr[k]]; if (filter && !filter(e)) continue;
        const i = arr[k + 1], a = e.pts[i], b = e.pts[i + 1];
        const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1e-9;
        let t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a[0] + dx * t - x, pz = a[1] + dz * t - z, d = px * px + pz * pz;
        if (d < best) { best = d; be = arr[k]; bi = i; bt = t; }
      }
    }
  }
  if (be < 0) return null;
  const e = edges[be], a = e.pts[bi], b = e.pts[bi + 1], l = hyp(b[0] - a[0], b[1] - a[1]) || 1;
  const o = out || {};
  o.edge = e; o.s = e.cum[bi] + l * bt; o.x = a[0] + (b[0] - a[0]) * bt; o.z = a[1] + (b[1] - a[1]) * bt;
  o.dirx = (b[0] - a[0]) / l; o.dirz = (b[1] - a[1]) / l; o.dist = Math.sqrt(best);
  return o;
}

// ------------------------------------------------------------------ the road network
/**
 * buildRoadNet(W, opts) -> RN
 * opts.ground: the result of buildGround() (src/osm/ground.js). Its flatBridges (road ids drawn as flat decks at y 0:
 *   Victoria Bridge busway, William Jolly, Grey St ...) join the ground network, and its per-point deck heights
 *   (ground.elevated) place the visual flow traffic on the elevated decks. Without it the same rule is applied:
 *   motorway/trunk bridges are elevated (Riverside Expressway 9 m, else layer * 4.5 m), other car bridges are flat.
 * opts.peds: false to skip the pedestrian graph; opts.river: false to skip the CityCat path; opts.log(step, ms)
 */
// bridges, as ground.js draws them: flat road decks (flat: ground.js's ids, else the rule) and elevated ones (elev: the
// ids ground.js grades, else the rule); raised: the overpasses lifted over the streets they cross
const ELEV_HW = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
const isBridge = r => r.bridge && r.layer >= 1;
// a motorway / trunk link OSM layers up without a bridge tag: the embankment its bridge climbs from. ground.js
// planBridges grades it with the bridge (Gardens Point Rd, the Turbot St exit), so it is a deck here too: street
// traffic and the delivery riders drove along it at y 0, inside the solid ramp drawn over them (map faults f0074 / f0075)
const isBank = r => !r.bridge && r.layer >= 1 && !!r.hw && r.hw.endsWith('_link') && ELEV_HW.has(r.hw);
function bridgeTests(raised, flat, elev) {
  return {
    isFlat: flat ? (r => isBridge(r) && flat.has(r.id)) : (r => isBridge(r) && r.hw !== 'service' && !ELEV_HW.has(r.hw) && !raised.has(r.id)),
    elevated: elev ? (r => (isBridge(r) || isBank(r)) && elev.has(r.id)) : (r => isBridge(r) && r.hw !== 'service' && ELEV_HW.has(r.hw)),
  };
}

export function buildRoadNet(W, opts = {}) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const t0 = now(), timings = {};
  let tp = t0;
  const mark = k => { const t = now(); timings[k] = +(t - tp).toFixed(1); tp = t; if (opts.log) opts.log(k, timings[k]); };
  const [PX0, PZ0, PX1, PZ1] = W.meta.play;
  const inPlay = (x, z) => x >= PX0 && x < PX1 && z >= PZ0 && z < PZ1 && (!W.playable || W.playable(x, z));   // (not Kangaroo Point: data.js playable)

  // bridges, as ground.js draws them: flat road decks at y 0 are part of the street network; elevated decks carry flows
  const GR = opts.ground || null;
  // overpasses raised over the streets they cross (the same plan ground.js draws): not flat, in the street network
  const OP = (GR && GR.overpass) || overpassesOf(W), raised = OP.raised;
  const { isFlat, elevated } = bridgeTests(raised, GR && GR.flatBridges, GR && GR.elevated);
  const hOf = r => (/Riverside Expressway/i.test(r.name || '') ? 9 : Math.max(1, r.layer || 1) * 4.5);
  const heightsOf = r => r._h || (GR && GR.elevated && GR.elevated.get(r.id)) || null;   // (_h: a piece cut at the fence)
  const inBox = (x, z) => x >= PX0 && x < PX1 && z >= PZ0 && z < PZ1;
  const kpOnly = r => !!W.playable && r.pts.every(p => inBox(p[0], p[1]) && !W.playable(p[0], p[1]));   // wholly on Kangaroo Point
  const carWay = r => CAR_TYPES.has(r.hw) && r.play && !r.area && r.pts.length >= 2 && !SKIP_SVC.has(r.svc) &&
    !((r.hw === 'service' || r.hw === 'living_street') && !r.name) && !kpOnly(r);
  const ground = W.roads.filter(r => carWay(r) && (!isBridge(r) || isFlat(r) || raised.has(r.id)) && !(isBank(r) && elevated(r)));   // (a graded embankment link is a deck: flows)
  // the fence round the edge of play (src/osm/boundary_plan.js, W.boundary): the ways end a few metres in front of it -
  // a two-way street's lanes turn round there, a one-way street out of play drops out of the network (no way back)
  const clip = clipStreetWays(W, ground);
  const unclip = r => clip.orig.get(r) || r;
  const signalPts = W.points.filter(p => p.k === 'signal' && inPlay(p.x, p.z));
  const signalIds = new Set(signalPts.map(p => p.id));
  // cars only drive where the ground is carriageway: links mostly through buildings (laneways under towers,
  // car park ramps) or across plazas are left out (the flat Victoria Bridge busway is the exception)
  const linkOk = L => {
    if (isFlat(L.road) || raised.has(L.road.id)) return true;
    const n = Math.max(2, Math.ceil(L.len / 3));
    let inside = 0, bad = 0;
    for (let i = 0; i <= n; i++) {
      const p = pointAt(L.pts, L.len * i / n);
      if (!inPlay(p[0], p[1])) continue;
      inside++;
      const c = W.surfaceAt(p[0], p[1]);
      if (c !== 2 && c !== 8 && c !== 7) bad++;
    }
    return !inside || bad / inside < 0.5;
  };
  const turnOk = pts => {
    for (const p of pts) {
      if (W.boundary && W.boundary.turnClosed(p[0], p[1])) return false;   // (no turning round up against the fence)
      if (!inPlay(p[0], p[1])) continue; const c = W.surfaceAt(p[0], p[1]); if (c !== 2 && c !== 8 && c !== 7) return false;
    }
    return true;
  };
  // OSM maps an overpass (Turbot St over Roma St, Grey St over Montague Rd, the busway bridges over Tribune, Ernest and
  // Glenelg Sts) as a bridge span only, its approaches at street level, so the game draws it flat, across the street
  // under it without a shared node: traffic drove through itself there, and knotted where two bodies met. Each such
  // crossing gets a node on both ways, straight through only, so the two flows give way to each other like a junction.
  const deckY = (r, x, z) => (raised.has(r.id) ? OP.heightAt(unclip(r), x, z) : undefined);
  const xing = flatCrossings(clip.ways, deckY);
  const base = r => unclip(xing.orig.get(r) || r);         // (the OSM way behind a crossing copy / a clipped piece)
  // lanes of a raised overpass climb and fall with its deck (the copies flatCrossings made keep the original's points)
  // ... and those of a river bridge's raised span its profile (src/osm/riverbridges.js)
  const RBr = W.riverBridges || null;
  const rbRoad = road => !!RBr && RBr.isBridgeRoad(base(road));
  const laneY = (road, x, z) => {
    const o = base(road);
    if (raised.has(o.id)) return OP.heightAt(o, x, z) + 0.03;
    return RBr && RBr.isBridgeRoad(o) ? RBr.roadY(o, x, z) : undefined;
  };
  const G = buildLaneGraph(xing.ways, { signalIds, conflicts: true, linkOk, turnOk, through: xing.ids, yAt: laneY, dense: rbRoad });
  for (const L of G.links) L.road = base(L.road);
  for (const e of G.edges) if (e.road) e.road = base(e.road);
  const { nodes, links, edges } = G;
  mark('graph');

  // ---------------------------------------------------------------- reachability (cars / buses)
  const carRes = scc(edges, e => !e.bus), busRes = scc(edges, () => true);
  const minComp = opts.minComp || 600;
  const cOk = bigComps(edges, carRes, minComp), bOk = bigComps(edges, busRes, minComp);
  for (const e of edges) {
    const c = carRes.comp[e.i], b = busRes.comp[e.i];
    e.car = c >= 0 && !!cOk[c]; e.busOk = b >= 0 && !!bOk[b];
    e.cc = e.car ? c : -1;
  }
  mark('scc');

  // ---------------------------------------------------------------- signal junctions
  const junctions = [];
  {
    // cluster signal points: single linkage 22 m, clusters wider than 70 m re-split at 12 m
    const clusterPts = (pts, R) => {
      const par = pts.map((_, i) => i), find = i => (par[i] === i ? i : (par[i] = find(par[i])));
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++)
        if (Math.abs(pts[i].x - pts[j].x) < R && hyp(pts[i].x - pts[j].x, pts[i].z - pts[j].z) < R) par[find(i)] = find(j);
      const m = new Map();
      pts.forEach((p, i) => { const r = find(i); if (!m.has(r)) m.set(r, []); m.get(r).push(p); });
      return [...m.values()];
    };
    let clusters = [];
    for (const c of clusterPts(signalPts, 22)) {
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (const p of c) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
      if (hyp(x1 - x0, z1 - z0) > 70) clusters.push(...clusterPts(c, 12)); else clusters.push(c);
    }
    // node grid for radius queries
    const NG = new Map(), NC = 25;
    for (const N of nodes) { const k = Math.floor(N.x / NC) + ',' + Math.floor(N.z / NC); if (!NG.has(k)) NG.set(k, []); NG.get(k).push(N); }
    const nodesNear = (x, z, R) => {
      const out = [], r = Math.ceil(R / NC), cx = Math.floor(x / NC), cz = Math.floor(z / NC);
      for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) for (const N of NG.get(a + ',' + b) || []) if (hyp(N.x - x, N.z - z) <= R) out.push(N);
      return out;
    };
    for (const c of clusters) {
      let cx = 0, cz = 0; for (const p of c) { cx += p.x; cz += p.z; } cx /= c.length; cz /= c.length;
      let rad = 0; for (const p of c) rad = Math.max(rad, hyp(p.x - cx, p.z - cz));
      const set = new Set();
      for (const p of c) { const k = G.nodeIdx.get(p.id); if (k !== undefined) set.add(k); }
      for (const N of nodesNear(cx, cz, rad + 9)) if (N.deg >= 3 && N.jid < 0) set.add(N.i);
      const members = [...set].filter(k => nodes[k].jid < 0 && nodes[k].deg >= 2);
      if (!members.length) continue;
      const J = { id: junctions.length, x: cx, z: cz, nodes: members, osm: c.map(p => p.id), approaches: [], groups: 1, axes: [0, 0], offset: 0, heads: [] };
      const mset = new Set(members);
      for (const k of members) nodes[k].jid = J.id;
      // approaches: lane edges entering the member set from outside
      for (const k of members) for (const T0 of nodes[k].turns) {
        const A = edges[edges[T0].a];
        if (mset.has(A.from)) continue;                   // internal link
        if (!J.approaches.includes(A.i)) J.approaches.push(A.i);
      }
      if (!J.approaches.length) { for (const k of members) nodes[k].jid = -1; continue; }
      // phase groups: 2-means on doubled bearings, weighted by lanes
      const ap = J.approaches.map(i => { const e = edges[i], d = dirAt(e.pts, false, 4); return { e, th: Math.atan2(-d[1], -d[0]), w: 1 }; });
      let c0 = ap.reduce((a, b) => (b.e.nl > a.e.nl ? b : a)).th * 2, c1 = c0 + Math.PI;
      const cd = (a, b) => { let d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; };
      for (let it = 0; it < 6; it++) {
        let s0x = 0, s0z = 0, s1x = 0, s1z = 0;
        for (const a of ap) { a.g = cd(a.th * 2, c0) <= cd(a.th * 2, c1) ? 0 : 1; if (a.g) { s1x += Math.cos(a.th * 2); s1z += Math.sin(a.th * 2); } else { s0x += Math.cos(a.th * 2); s0z += Math.sin(a.th * 2); } }
        if (s0x || s0z) c0 = Math.atan2(s0z, s0x);
        if (s1x || s1z) c1 = Math.atan2(s1z, s1x);
      }
      // groups that are nearly the same axis collapse into one (mid-block crossings, bends)
      const g1 = ap.filter(a => a.g === 1);
      if (!g1.length || cd(c0, c1) < 0.9) { for (const a of ap) a.g = 0; J.groups = 1; } else J.groups = 2;
      J.axes = [((c0 / 2) % Math.PI + Math.PI) % Math.PI, ((c1 / 2) % Math.PI + Math.PI) % Math.PI];
      J.offset = (hash32(c[0].id) % 4000) / 100;
      for (const a of ap) {
        const e = a.e;
        let stopS = e.len - 0.6;
        // stop before a signalised crossing painted across this lane near the junction
        for (const X of W.crossings) {
          if (!X.sig) continue;
          const mx = (X.a[0] + X.b[0]) / 2, mz = (X.a[1] + X.b[1]) / 2;
          if (Math.abs(mx - e.pts[e.pts.length - 1][0]) > 40 || Math.abs(mz - e.pts[e.pts.length - 1][1]) > 40) continue;
          for (let i = Math.max(0, e.pts.length - 6); i < e.pts.length - 1; i++) {
            const p = e.pts[i], q = e.pts[i + 1];
            if (segHit(p[0], p[1], q[0], q[1], X.a[0], X.a[1], X.b[0], X.b[1])) {
              const pr = projectOn(e.pts, e.cum, mx, mz);
              if (pr.s > e.len - 22 && pr.s - 2 > 1) stopS = Math.min(stopS, pr.s - 2);
            }
          }
        }
        e.sig = { j: J.id, g: a.g, s: Math.max(0.5, stopS) };
      }
      junctions.push(J);
      // (the osm id -> junction lookup: attachRoadNet, from J.osm and J.nodes)
    }
  }
  // turn edges and internal lane edges inside a signal junction
  for (const e of edges) {
    if (e.kind === 1) { const N = nodes[e.node]; if (N.jid >= 0) e.jn = N.jid; }
    else if (nodes[e.from].jid >= 0 && nodes[e.from].jid === nodes[e.to].jid && !e.sig) e.jn = nodes[e.from].jid;
  }
  // signalised right turns give way to oncoming traffic of the same phase; unsignalised: minor roads give way
  const giveWay = new Map();
  for (const p of W.points) if (p.k === 'giveway' || p.k === 'stop') giveWay.set(p.id, p);
  const approachRank = new Map();
  for (const N of nodes) {
    if (N.deg < 3) continue;
    for (const Ti of N.turns) {
      const A = edges[edges[Ti].a];
      if (approachRank.has(A.i)) continue;
      let r = A.rank;
      // a give-way / stop sign on this approach near the junction makes it the minor road
      for (const id of A.road.nodes) {
        const p = giveWay.get(id);
        if (!p || hyp(p.x - N.x, p.z - N.z) > 30) continue;
        if (projectOn(A.pts, A.cum, p.x, p.z).d < A.link.w / 2 + 3) { r -= 10; break; }
      }
      approachRank.set(A.i, r);
    }
  }
  for (const N of nodes) {
    if (N.deg < 3) continue;
    for (const Ti of N.turns) {
      const T = edges[Ti];
      if (!T.conf || !T.conf.length) continue;
      const A = edges[T.a], ra = approachRank.get(A.i) ?? A.rank;
      const yl = [];
      for (const Ci of T.conf) {
        const C = edges[Ci], B = edges[C.a], rb = approachRank.get(B.i) ?? B.rank;
        if (N.jid >= 0) {
          const sa = A.sig, sb = B.sig;
          if (T.cls === 'R' && sa && sb && sa.g === sb.g && C.cls !== 'R') yl.push(Ci);
        } else if (rb > ra || (rb === ra && T.cls === 'R' && C.cls !== 'R' && C.b !== T.b)) yl.push(Ci);
      }
      if (yl.length) T.yieldTo = yl;
    }
  }
  mark('signals');

  // ---------------------------------------------------------------- signal heads (decor)
  const signalHeads = [];
  for (const J of junctions) {
    const seen = new Set();
    for (const ai of J.approaches) {
      const e = edges[ai], L = e.link, key = L.i + ':' + e.dir;
      if (seen.has(key)) continue;
      seen.add(key);
      const k0 = L.lanes[e.dir][0];
      const s = Math.min(k0.len, k0.sig ? k0.sig.s : k0.len);
      const p = pointAt(k0.pts, s), d = dirAt(k0.pts, false, 4), dx = -d[0], dz = -d[1];
      const lx = dz, lz = -dx, g = e.sig.g;
      const kerb = L.w / 2 - k0.off + 0.9;
      const add = (x, z, side) => {
        // a head that lands on the carriageway (road wider in the raster than in OSM) steps out onto the footpath
        const sx = side === 'L' ? lx : -lx, sz = side === 'L' ? lz : -lz;
        for (let k = 0; k < 14; k++) {
          const c = W.surfaceAt(x, z);
          if (c !== 2 && c !== 8) { if (k) { x += sx * 0.4; z += sz * 0.4; } break; }
          x += sx * 0.3; z += sz * 0.3;
        }
        if (signalHeads.some(h => h.junction === J.id && hyp(h.x - x, h.z - z) < 2)) return;
        const h = { junction: J.id, group: g, walk: g, x, z, ry: Math.atan2(-dx, -dz), side, pedRy: Math.atan2(-lx, -lz) };
        signalHeads.push(h); J.heads.push(h);
      };
      add(p[0] + lx * kerb, p[1] + lz * kerb, 'L');
      if (L.oneway && e.nl >= 2) { const r = L.w - kerb + 1.8; add(p[0] - lx * r, p[1] - lz * r, 'R'); }
    }
  }

  // ---------------------------------------------------------------- bus stops on kerb lanes
  let stopsSnapped = 0;
  const busStops = W.points.filter(p => p.k === 'busstop' && inPlay(p.x, p.z));
  const laneGrid = makeGrid(edges, e => e.kind === 0);
  const tmp = {};
  for (const st of busStops) {
    let best = null, bd = 8.5;
    // gather candidates via several nearest queries on kerb lanes
    const r = Math.ceil(10 / laneGrid.cell), cx = Math.floor((st.x - laneGrid.x0) / laneGrid.cell), cz = Math.floor((st.z - laneGrid.z0) / laneGrid.cell);
    const seen = new Set();
    for (let gz = cz - r; gz <= cz + r; gz++) for (let gx = cx - r; gx <= cx + r; gx++) {
      const arr = laneGrid.buckets.get(gz * laneGrid.GW + gx); if (!arr) continue;
      for (let k = 0; k < arr.length; k += 2) {
        const e = edges[arr[k]];
        if (seen.has(e.i) || e.lane !== 0 || !e.busOk) continue;
        seen.add(e.i);
        const pr = projectOn(e.pts, e.cum, st.x, st.z);
        if (pr.d >= bd || e.len < 16) continue;             // the whole bus must fit on the lane before the stop
        if (e.ys && e.ys[Math.min(e.ys.length - 1, pr.i)] > 0.5) continue;   // up on a raised overpass
        const a = e.pts[pr.i], b = e.pts[pr.i + 1], dx = b[0] - a[0], dz = b[1] - a[1];
        if ((st.x - a[0]) * dz - (st.z - a[1]) * dx <= 0) continue;   // must be on the left (kerb) side
        bd = pr.d; best = { e, s: Math.max(13, Math.min(e.len - 1, pr.s)) };
      }
    }
    if (best) {
      (best.e.stops || (best.e.stops = [])).push({ s: best.s, id: st.id, name: st.name || '', x: st.x, z: st.z });
      stopsSnapped++;
    }
  }
  for (const e of edges) if (e.stops) e.stops.sort((a, b) => a.s - b.s);
  void tmp;
  mark('busstops');

  // ---------------------------------------------------------------- spawn lists
  const carSpawn = [], busSpawn = [];
  for (const e of edges) {
    if (e.kind !== 0 || e.len < 14 || e.sig && e.len < 30 || e.jn >= 0) continue;
    const m = e.pts[Math.floor(e.pts.length / 2)];
    if (!inPlay(m[0], m[1])) continue;
    if (e.car) carSpawn.push(e.i);
    if (e.busOk && e.lane === 0) busSpawn.push(e.i);
  }
  const busStopEdges = edges.filter(e => e.stops && e.busOk).map(e => e.i);

  mark('queries');

  // ---------------------------------------------------------------- elevated visual flow graph
  // per-point deck heights: ground.js's graded heights when given, else the mainline height
  const elevWays = W.roads.filter(r => CAR_TYPES.has(r.hw) && r.play && !r.area && r.pts.length >= 2 && elevated(r) && r.hw !== 'busway' && !raised.has(r.id));
  const deckAt = (r, x, z) => {
    const h = heightsOf(r);
    if (!h) return hOf(r);
    const pr = projectOn(r.pts, r._cum || (r._cum = cumLen(r.pts)), x, z), i = pr.i, j = Math.min(h.length - 1, i + 1);
    const a = r.pts[i], b = r.pts[j], l = hyp(b[0] - a[0], b[1] - a[1]) || 1;
    const t = Math.max(0, Math.min(1, hyp(x - a[0], z - a[1]) / l));
    return h[i] + (h[j] - h[i]) * t + 0.03;
  };
  // (cut a few metres before the fence across a deck that leaves play: src/osm/boundary_plan.js deckClosuresOf)
  const elevClip = W.boundary ? clipDeckWays(W, GR, elevWays, heightsOf) : { ways: elevWays, orig: new Map(), cut: 0 };
  const DCs = W.boundary && GR ? deckClosuresOf(W, GR) : [];
  const flowTurnOk = pts => !pts.some(p => DCs.some(d => hyp(p[0] - d.x, p[1] - d.z) < 15));   // (no U-turn at a deck closure)
  const FL = buildLaneGraph(elevClip.ways, { conflicts: false, yAt: deckAt, turnOk: flowTurnOk });
  for (const L of FL.links) L.road = elevClip.orig.get(L.road) || L.road;
  for (const e of FL.edges) if (e.road) e.road = elevClip.orig.get(e.road) || e.road;
  // only long connected decks carry flows (short overpass stubs would make cars pop in and out)
  const fcomp = new Int32Array(FL.edges.length).fill(-1), ftot = [];
  for (let s0 = 0; s0 < FL.edges.length; s0++) {
    if (fcomp[s0] >= 0) continue;
    const c = ftot.length, st = [s0]; let tot = 0; fcomp[s0] = c;
    while (st.length) {
      const v = st.pop(), e = FL.edges[v]; if (e.kind === 0) tot += e.len;
      for (const w of e.out.concat(e.inn)) if (fcomp[w] < 0) { fcomp[w] = c; st.push(w); }
    }
    ftot.push(tot);
  }
  const flowEdges = FL.edges.filter(e => e.kind === 0 && e.len > 5 && ftot[fcomp[e.i]] >= 300);
  const flowEntries = flowEdges.filter(e => !e.inn.length);
  mark('flows');

  const RN = attachRoadNet({
    nodes, links, edges, junctions, signalHeads, busStopEdges, carSpawn, busSpawn,
    flow: { edges: FL.edges, lanes: flowEdges, entries: flowEntries.length ? flowEntries : flowEdges },
    raised, overpass: OP, flat: (GR && GR.flatBridges) || null, elev: (GR && GR.elevated) || null,
    stats: {
      nodes: nodes.length, links: links.length, laneEdges: edges.filter(e => e.kind === 0).length, turnEdges: edges.filter(e => e.kind === 1).length,
      carEdges: edges.filter(e => e.car).length, busEdges: edges.filter(e => e.busOk).length, junctions: junctions.length,
      signalPoints: signalPts.length, busStops: busStops.length, busStopsSnapped: stopsSnapped, heads: signalHeads.length,
      flowLanes: flowEdges.length, flatCrossings: xing.ids.size,
    },
    timings, laneGrid,
  }, W);
  if (opts.river !== false) { RN.river = buildRiver(W, opts.terminals); mark('river'); }
  if (opts.peds !== false) { RN.pedNet = buildPedNet(W, RN); mark('peds'); }
  timings.total = +(now() - t0).toFixed(1);
  return RN;
}

/**
 * The road net's queries over its data: the one code path for the live build (buildRoadNet ends here) and the baked
 * gameplay data (src/stream/gamedata.js). D: { nodes, links, edges, junctions, signalHeads, busStopEdges, carSpawn,
 * busSpawn, flow, raised, overpass, flat, elev, stats, timings, river?, pedNet?, laneGrid? }. Everything the queries
 * index (the lane grid, the spawn grids, the signal lookup) is worked out here from the data, so it is never stored.
 */
export function attachRoadNet(D, W) {
  const { nodes, links, edges, junctions, signalHeads, busStopEdges, carSpawn, busSpawn, raised } = D;
  const [PX0, PZ0, PX1, PZ1] = W.meta.play;
  const inPlay = (x, z) => x >= PX0 && x < PX1 && z >= PZ0 && z < PZ1 && (!W.playable || W.playable(x, z));   // (not Kangaroo Point: data.js playable)
  const { isFlat, elevated } = bridgeTests(raised, D.flat, D.elev);
  const laneGrid = D.laneGrid || makeGrid(edges, e => e.kind === 0);
  const signalAtMap = new Map();
  for (const J of junctions) { for (const id of J.osm) signalAtMap.set(id, J); for (const k of J.nodes) signalAtMap.set(nodes[k].osm, J); }
  // ---------------------------------------------------------------- queries
  const policeFilter = e => e.kind === 0 && (e.car || e.busOk);
  function nearestLanePoint(x, z, maxDist = 80, out = null, filter = null) {
    return gridNearest(laneGrid, edges, x, z, maxDist, filter || policeFilter, out);
  }
  // A* over lane + turn edges (police may use bus lanes), lane changes allowed between parallel lanes
  function routeCar(fromX, fromZ, toX, toZ, o = {}) {
    const A0 = nearestLanePoint(fromX, fromZ, 120), B0 = nearestLanePoint(toX, toZ, 120);
    if (!A0 || !B0) return [[toX, toZ]];
    const goal = B0.edge.i, n = edges.length;
    const g = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
    const H = new Heap();
    const start = A0.edge.i;
    g[start] = A0.edge.len - A0.s;
    H.push(g[start], start);
    const sib = e => (e.kind === 0 ? e.link.lanes[e.dir] : null);
    let found = start === goal && B0.s >= A0.s, it = 0;
    const maxIt = o.maxIt || 60000;
    while (H.size && !found && it++ < maxIt) {
      const v = H.pop();
      if (closed[v]) continue;
      closed[v] = 1;
      if (v === goal && v !== start) { found = true; break; }
      const e = edges[v];
      const relax = (w, cost) => {
        const ng = g[v] + cost;
        if (ng < g[w]) {
          g[w] = ng; prev[w] = v;
          const q = edges[w].pts[edges[w].pts.length - 1];
          H.push(ng + hyp(q[0] - toX, q[1] - toZ), w);
        }
      };
      for (const w of e.out) relax(w, edges[w].len * (edges[w].bus ? 1.3 : 1));
      const S = sib(e);
      if (S) for (const w of S) if (w !== e && Math.abs(w.lane - e.lane) === 1 && !closed[w.i]) {
        // change lane: continue on the neighbour lane from the same position (cost ~ its remaining length + penalty)
        const ng = g[v] + 6;
        if (ng < g[w.i]) { g[w.i] = ng; prev[w.i] = v; H.push(ng + hyp(w.pts[w.pts.length - 1][0] - toX, w.pts[w.pts.length - 1][1] - toZ), w.i); }
      }
      if (v === goal) { found = true; break; }
    }
    if (!found) return [[toX, toZ]];
    const chain = [];
    for (let v = goal; v >= 0 && chain.length < 5000; v = prev[v]) { chain.push(v); if (v === start) break; }
    chain.reverse();
    const pts = [[A0.x, A0.z]];
    const step = o.step || 8;
    let acc = 0, last = pts[0];
    const push = p => { acc += hyp(p[0] - last[0], p[1] - last[1]); last = p; if (acc >= step) { pts.push([p[0], p[1]]); acc = 0; } };
    for (let c = 0; c < chain.length; c++) {
      const e = edges[chain[c]];
      const s0 = c === 0 ? A0.s : 0, s1 = c === chain.length - 1 ? B0.s : e.len;
      // lane change hop: skip straight to the neighbour lane
      if (c + 1 < chain.length && e.kind === 0 && edges[chain[c + 1]].kind === 0 && edges[chain[c + 1]].link === e.link) continue;
      for (let i = 0; i < e.pts.length; i++) if (e.cum[i] > s0 && e.cum[i] < s1) push(e.pts[i]);
      push(pointAt(e.pts, s1));
    }
    const endP = [B0.x, B0.z];
    if (hyp(endP[0] - pts[pts.length - 1][0], endP[1] - pts[pts.length - 1][1]) > 0.5) pts.push(endP);
    return pts;
  }
  function pick(list, rng) { return list[Math.floor((rng || Math.random)() * list.length)]; }
  function randomCarSpawn(rng) {
    const e = edges[pick(carSpawn, rng)];
    return { edge: e, s: 4 + ((rng || Math.random)()) * Math.max(0, e.len - 8) };
  }
  // spawn edges bucketed by midpoint (50 m cells) so ring queries around the player are cheap
  const SG = 50, spawnGrid = [new Map(), new Map()];
  [carSpawn, busSpawn].forEach((list, b) => {
    for (const i of list) {
      const m = pointAt(edges[i].pts, edges[i].len / 2), k = Math.floor(m[0] / SG) + ',' + Math.floor(m[1] / SG);
      let a = spawnGrid[b].get(k); if (!a) spawnGrid[b].set(k, a = []); a.push(i);
    }
  });
  /** Point and travel direction on edge e at arc length s -> {x, z, dirx, dirz} (a new object). */
  function laneAt(e, s) {
    const P = e.pts, C = e.cum; let i = 0;
    while (i < P.length - 2 && C[i + 1] < s) i++;
    const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - C[i]) / l));
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dirx: (b[0] - a[0]) / l, dirz: (b[1] - a[1]) / l };
  }
  /** True if a building stands between the two points (surface raster, 3 m steps). */
  function occluded(x0, z0, x1, z1) {
    const d = hyp(x1 - x0, z1 - z0), n = Math.ceil(d / 3);
    for (let i = 1; i < n; i++) if (W.surfaceAt(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n) === 6) return true;
    return false;
  }
  /**
   * A random car (or bus) lane point between minD and maxD from (x,z); null if none found.
   * visMin: if given, points closer than visMin must be hidden from (x,z) behind a building.
   */
  function randomLaneNear(x, z, minD, maxD, rng, bus = false, visMin = 0) {
    const R = rng || Math.random, G2 = spawnGrid[bus ? 1 : 0], list = bus ? busSpawn : carSpawn;
    for (let t = 0; t < 60; t++) {
      let e;
      if (maxD < 1500) {
        const a = R() * Math.PI * 2, r = minD + R() * (maxD - minD);
        const cell = G2.get(Math.floor((x + Math.cos(a) * r) / SG) + ',' + Math.floor((z + Math.sin(a) * r) / SG));
        if (!cell) continue;
        e = edges[cell[Math.floor(R() * cell.length)]];
      } else e = edges[list[Math.floor(R() * list.length)]];
      const s = 4 + R() * Math.max(0, e.len - 8), p = pointAt(e.pts, s), d = hyp(p[0] - x, p[1] - z);
      if (d < minD || d > maxD) continue;
      if (visMin && d < visMin && !occluded(x, z, p[0], p[1])) continue;
      const q = laneAt(e, s);
      return { edge: e, s, x: p[0], z: p[1], dirx: q.dirx, dirz: q.dirz };
    }
    return null;
  }
  // ---------------------------------------------------------------- signal timing
  // two groups: group 0 green 0-16 s, amber 16-19, all-red 19-20; group 1 the same shifted by 20 s.
  // one group (mid-block crossing): vehicles green 0-22, amber 22-25, red 25-40; walk 26-33, flashing 33-39.
  function local(J, t) { let u = (t + J.offset) % CYCLE; if (u < 0) u += CYCLE; return u; }
  function signalState(jid, group, t) {
    const J = junctions[jid]; if (!J) return 'G';
    const u = local(J, t);
    if (J.groups === 1) { if (group) return 'R'; return u < 22 ? 'G' : u < 25 ? 'A' : 'R'; }
    const v = group ? (u + 20) % CYCLE : u;
    return v < 16 ? 'G' : v < 19 ? 'A' : 'R';
  }
  function walkState(jid, group, t) {
    const J = junctions[jid]; if (!J) return 'G';
    const u = local(J, t);
    if (J.groups === 1) return u >= 26 && u < 33 ? 'G' : u >= 26 && u < 39 ? 'F' : 'R';
    const v = group ? u : (u + 20) % CYCLE;            // walk across group g while the other group is green
    return v < 9 ? 'G' : v < 19 ? 'F' : 'R';
  }
  /** Which phase group a road with travel bearing (dirx, dirz) belongs to at junction jid. */
  function groupFor(jid, dirx, dirz) {
    const J = junctions[jid]; if (!J || J.groups === 1) return 0;
    const th = Math.atan2(dirz, dirx);
    return angDiffPi(th, J.axes[0]) <= angDiffPi(th, J.axes[1]) ? 0 : 1;
  }
  const RN = {
    nodes, links, edges, junctions, signalHeads, busStopEdges, carSpawn, busSpawn,
    signalAt: osmId => signalAtMap.get(osmId) || null,
    signalState, walkState, groupFor, routeCar, nearestLanePoint, randomCarSpawn, randomLaneNear, occluded, laneAt,
    pointAt, dirAt, inPlay,
    flow: D.flow,
    isFlat, elevated, raised, overpass: D.overpass,
    stats: D.stats,
    timings: D.timings,
  };
  if ('river' in D) RN.river = D.river;
  if ('pedNet' in D) RN.pedNet = D.pedNet;
  return RN;
}

/** The bake's side (src/stream/gamedata.js): the road net's data (attachRoadNet above re-makes its queries and indexes). */
export function roadNetData(RN) {
  const D = { nodes: RN.nodes, links: RN.links, edges: RN.edges, junctions: RN.junctions, signalHeads: RN.signalHeads, busStopEdges: RN.busStopEdges,
    carSpawn: RN.carSpawn, busSpawn: RN.busSpawn, flow: RN.flow, stats: RN.stats, timings: RN.timings };
  if ('river' in RN) D.river = RN.river;
  if ('pedNet' in RN) D.pedNet = RN.pedNet;
  return D;
}
/** The phone's side: the road net from its data and the ground's bridge plan (G: src/osm/ground.js, the same objects the
 *  live build is given: its raised overpasses, flat and elevated bridge ids). */
export function roadNetFromData(D, W, G) {
  const OP = G.overpass;
  return attachRoadNet({ ...D, raised: OP.raised, overpass: OP, flat: G.flatBridges || null, elev: G.elevated || null }, W);
}

// ------------------------------------------------------------------ CityCat river path
/** Water-grid A* between the real terminals, kept towards mid-river, smoothed. -> {pts, cum, len, stops:[{name,s,x,z}]} */
export function buildRiver(W, terminals = CITYCAT_TERMINALS) {
  const S = W.meta.surface, C = 6;
  const GW = Math.floor(S.w / C), GH = Math.floor(S.h / C);
  const water = new Uint8Array(GW * GH);
  for (let gz = 0; gz < GH; gz++) for (let gx = 0; gx < GW; gx++) {
    let n = 0;
    for (const [ox, oz] of [[1, 1], [4, 1], [1, 4], [4, 4], [3, 3]]) { const c = W.surf[(gz * C + oz) * S.w + gx * C + ox]; if (c === 1 || c === 7) n++; }
    water[gz * GW + gx] = n >= 3 ? 1 : 0;
  }
  // chamfer distance to the bank (m)
  const INF = 1e9, dist = new Float32Array(GW * GH);
  for (let i = 0; i < dist.length; i++) dist[i] = water[i] ? INF : 0;
  const a = C, b = C * Math.SQRT2;
  for (let z = 0; z < GH; z++) for (let x = 0; x < GW; x++) {
    const i = z * GW + x; if (!dist[i]) continue; let d = dist[i];
    if (x > 0) d = Math.min(d, dist[i - 1] + a);
    if (z > 0) { d = Math.min(d, dist[i - GW] + a); if (x > 0) d = Math.min(d, dist[i - GW - 1] + b); if (x < GW - 1) d = Math.min(d, dist[i - GW + 1] + b); }
    dist[i] = d;
  }
  for (let z = GH - 1; z >= 0; z--) for (let x = GW - 1; x >= 0; x--) {
    const i = z * GW + x; if (!dist[i]) continue; let d = dist[i];
    if (x < GW - 1) d = Math.min(d, dist[i + 1] + a);
    if (z < GH - 1) { d = Math.min(d, dist[i + GW] + a); if (x < GW - 1) d = Math.min(d, dist[i + GW + 1] + b); if (x > 0) d = Math.min(d, dist[i + GW - 1] + b); }
    dist[i] = d;
  }
  const cellXZ = i => [S.x0 + (i % GW) * C + C / 2, S.z0 + Math.floor(i / GW) * C + C / 2];
  const stops = [];
  for (const t of terminals) {
    const [tx, tz] = W.latLonToXZ(t.lat, t.lon);
    const cx = Math.floor((tx - S.x0) / C), cz = Math.floor((tz - S.z0) / C);
    let best = -1, bd = 1e9;
    for (let dz = -25; dz <= 25; dz++) for (let dx = -25; dx <= 25; dx++) {
      const x = cx + dx, z = cz + dz; if (x < 0 || z < 0 || x >= GW || z >= GH) continue;
      const i = z * GW + x; if (dist[i] < 10) continue;
      const d = hyp(dx, dz); if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) { const [x, z] = cellXZ(best); stops.push({ name: t.name, cell: best, x, z, tx, tz }); }
  }
  if (stops.length < 2) return null;
  const astar = (s, g) => {
    const n = GW * GH, gs = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), closed = new Uint8Array(n), H = new Heap();
    gs[s] = 0; H.push(0, s);
    const [gx, gz] = [g % GW, Math.floor(g / GW)];
    const D = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (H.size) {
      const v = H.pop();
      if (closed[v]) continue;
      closed[v] = 1;
      if (v === g) break;
      const vx = v % GW, vz = Math.floor(v / GW);
      for (const [dx, dz, l] of D) {
        const x = vx + dx, z = vz + dz; if (x < 0 || z < 0 || x >= GW || z >= GH) continue;
        const w = z * GW + x; if (!water[w]) continue;
        const cost = l * C * (1 + 90 / (Math.min(dist[w], 400) + 10));   // keep to mid-river
        const ng = gs[v] + cost;
        if (ng < gs[w]) { gs[w] = ng; prev[w] = v; H.push(ng + hyp(x - gx, z - gz) * C, w); }
      }
    }
    if (!isFinite(gs[g])) return null;
    const out = []; for (let v = g; v >= 0; v = prev[v]) out.push(cellXZ(v)); return out.reverse();
  };
  let all = [], stopIdx = [0];
  for (let k = 0; k + 1 < stops.length; k++) {
    const leg = astar(stops[k].cell, stops[k + 1].cell);
    if (!leg) return null;
    // resample ~4 m, then moving-average smoothing (the terminal points stay fixed, smoothing tapers in near them)
    const cum0 = cumLen(leg), L0 = cum0[cum0.length - 1], n0 = Math.max(2, Math.ceil(L0 / 4));
    let p = [];
    for (let i = 0; i <= n0; i++) p.push(pointAt(leg, L0 * i / n0));
    for (let pass = 0; pass < 4; pass++) {
      const q = p.map(v => [v[0], v[1]]);
      for (let i = 1; i < p.length - 1; i++) {
        const h = Math.min(10, i, p.length - 1 - i);
        let sx = 0, sz = 0;
        for (let k = -h; k <= h; k++) { sx += p[i + k][0]; sz += p[i + k][1]; }
        q[i] = [sx / (2 * h + 1), sz / (2 * h + 1)];
      }
      p = q;
    }
    const cum = cumLen(p), L = cum[cum.length - 1], n = Math.max(2, Math.ceil(L / 5)), rs = [];
    for (let i = 0; i <= n; i++) rs.push(pointAt(p, L * i / n));
    if (all.length) rs.shift();
    all = all.concat(rs);
    stopIdx.push(all.length - 1);
  }
  const cum = cumLen(all);
  return { pts: all, cum, len: cum[cum.length - 1], stops: stops.map((s, k) => ({ name: s.name, s: cum[stopIdx[k]], x: s.x, z: s.z, tx: s.tx, tz: s.tz })) };
}

// ------------------------------------------------------------------ pedestrian graph
/**
 * Footway graph: footway/pedestrian/path/steps/cycleway ways + crossings, plus generated sidewalks where OSM has none.
 * -> {nodes:[{x,z,adj:[edge]}], edges:[{a,b,len,cross}], comp, spawn:[node idx], grid}
 * cross: null | {sig:true, j, g} (signalised: wait for walkState 'G') | {sig:false} (look for cars)
 */
export function buildPedNet(W, RN) {
  const [PX0, PZ0, PX1, PZ1] = W.meta.play;
  const inPlay = (x, z) => x >= PX0 && x < PX1 && z >= PZ0 && z < PZ1 && (!W.playable || W.playable(x, z));   // (not Kangaroo Point: data.js playable)
  const nodes = [], edges = [], idx = new Map();
  const node = (key, x, z) => {
    let k = key != null ? idx.get(key) : undefined;
    if (k === undefined) { k = nodes.length; nodes.push({ x, z, adj: [] }); if (key != null) idx.set(key, k); }
    return k;
  };
  const BND = W.boundary || null;
  const behindFence = (ax, az, bx, bz) => {      // (any of the line behind the fence at the edge of play)
    if (!BND) return false;
    const n = Math.max(1, Math.ceil(hyp(bx - ax, bz - az) / 0.5));
    for (let i = 0; i <= n; i++) if (BND.closed(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) return true;
    return false;
  };
  const link = (a, b, cross) => {
    if (a === b) return;
    const A = nodes[a], B = nodes[b], len = hyp(A.x - B.x, A.z - B.z);
    if (len < 0.05 || behindFence(A.x, A.z, B.x, B.z)) return null;
    for (const e of A.adj) if ((edges[e].a === b || edges[e].b === b)) return null;
    const e = { i: edges.length, a, b, len, cross };
    edges.push(e); A.adj.push(e.i); B.adj.push(e.i);
    return e;
  };
  // water (the river, the ponds and pools; decor's lagoon and fountain once they're registered: src/osm/data.js isWater)
  // is never part of the graph: no node in it, no edge or generated sidewalk through it
  const wet = waterTest(W), core = coreWet(wet);
  const dryLine = (ax, az, bx, bz) => isDryLine(core, ax, az, bx, bz);
  const walk = (x, z) => { const c = W.surfaceAt(x, z); return c !== 0 && c !== 1 && c !== 6 && !wet(x, z) && (!W.playable || W.playable(x, z) || !W.inPlay(x, z)); };
  let signalCross = 0, plainCross = 0;
  const jNear = (x, z) => {
    let best = null, bd = 45;
    for (const J of RN.junctions) { const d = hyp(J.x - x, J.z - z); if (d < bd) { bd = d; best = J; } }
    return best;
  };
  const tmpR = {};
  for (const r of W.roads) {
    if (!r.play || r.area || r.pts.length < 2) continue;
    const isPed = PED_TYPES.has(r.hw) || (r.foot === 'crossing');
    if (!isPed) continue;
    if (r.hw === 'corridor') continue;
    let cross = null;
    if (r.foot === 'crossing') {
      const m = pointAt(r.pts, lineLen(r.pts) / 2);
      if (RN.overpass && RN.overpass.blocksAt(m[0], m[1])) continue;   // under a raised overpass's embankment / low deck
      if (r.cross === 'traffic_signals') {
        const J = jNear(m[0], m[1]);
        if (J) {
          const nr = W.nearestRoad(m[0], m[1], 15, true, tmpR);
          let dx, dz;
          if (nr) { dx = nr.dirx; dz = nr.dirz; } else { const a = r.pts[0], b = r.pts[r.pts.length - 1], l = hyp(b[0] - a[0], b[1] - a[1]) || 1; dx = -(b[1] - a[1]) / l; dz = (b[0] - a[0]) / l; }
          cross = { sig: true, j: J.id, g: RN.groupFor(J.id, dx, dz), way: r.id };
          signalCross++;
        } else { cross = { sig: false, way: r.id }; plainCross++; }
      } else { cross = { sig: false, way: r.id }; plainCross++; }
    }
    let prev = -1, prevOk = false;
    for (let i = 0; i < r.pts.length; i++) {
      const [x, z] = r.pts[i];
      const ok = cross ? !(W.boundary && W.boundary.closed(x, z)) : walk(x, z);   // (no crossing behind the fence at the edge of play)
      const k = ok ? node(r.nodes[i], x, z) : -1;
      if (k >= 0 && prev >= 0 && prevOk) {
        const A = nodes[prev];
        if (cross || (walk((A.x + x) / 2, (A.z + z) / 2) && dryLine(A.x, A.z, x, z))) link(prev, k, cross);
      }
      prev = k; prevOk = ok;
    }
  }
  // footpath nodes that sit on the carriageway raster (sidewalks mapped at the kerb line) step onto the footpath
  const roadCode = c => c === 2 || c === 8;
  let snapped = 0;
  for (const N of nodes) {
    if (!roadCode(W.surfaceAt(N.x, N.z)) || N.adj.every(ei => edges[ei].cross)) continue;
    let done = false;
    for (let r = 0.5; r <= 4 && !done; r += 0.5) {
      for (let k = 0; k < 16; k++) {
        const a = k * Math.PI / 8, x = N.x + Math.cos(a) * r, z = N.z + Math.sin(a) * r;
        const c = W.surfaceAt(x, z);
        if (c !== 0 && c !== 1 && c !== 6 && !roadCode(c) && !wet(x, z) && !(BND && BND.closed(x, z))) { N.x = x; N.z = z; done = true; snapped++; break; }
      }
    }
  }
  for (const e of edges) e.len = hyp(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z);
  // generated sidewalks where OSM has none: offset car roads by w/2 + 2.5
  const PC = 10, pg = new Map();
  const addSeg = (e) => {
    const A = nodes[e.a], B = nodes[e.b];
    const n = Math.max(1, Math.ceil(e.len / PC));
    for (let i = 0; i <= n; i++) {
      const x = A.x + (B.x - A.x) * i / n, z = A.z + (B.z - A.z) * i / n;
      const k = Math.floor(x / PC) + ',' + Math.floor(z / PC);
      if (!pg.has(k)) pg.set(k, []);
      const arr = pg.get(k); if (!arr.includes(e.i)) arr.push(e.i);
    }
  };
  for (const e of edges) addSeg(e);
  const nearPed = (x, z, R) => {
    const r = Math.ceil(R / PC), cx = Math.floor(x / PC), cz = Math.floor(z / PC);
    let best = R * R, bn = -1;
    for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) for (const ei of pg.get(a + ',' + b) || []) {
      const e = edges[ei], A = nodes[e.a], B = nodes[e.b];
      const dx = B.x - A.x, dz = B.z - A.z, l2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - A.x) * dx + (z - A.z) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = (A.x + dx * t - x) ** 2 + (A.z + dz * t - z) ** 2;
      if (d < best) { best = d; bn = t < 0.5 ? e.a : e.b; }
    }
    return bn;
  };
  const nearNode = (x, z, R) => {
    const r = Math.ceil(R / PC), cx = Math.floor(x / PC), cz = Math.floor(z / PC);
    let best = R * R, bn = -1;
    for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) for (const ei of pg.get(a + ',' + b) || []) {
      for (const k of [edges[ei].a, edges[ei].b]) { const d = (nodes[k].x - x) ** 2 + (nodes[k].z - z) ** 2; if (d < best) { best = d; bn = k; } }
    }
    return bn;
  };
  let genSegs = 0;
  const genWays = W.roads.filter(r => r.play && CAR_TYPES.has(r.hw) && !/^motorway|busway|service/.test(r.hw) && !(r.bridge && r.layer >= 1));
  for (const r of genWays) {
    const L = lineLen(r.pts);
    if (L < 20) continue;
    for (const side of [1, -1]) {
      const off = offsetLine(r.pts, side * (r.w / 2 + 2.5));
      const cum = cumLen(off), n = Math.floor(cum[cum.length - 1] / 5);
      let run = [];
      const flush = () => {
        if (run.length >= 5) {
          const startK = nearPed(run[0][0], run[0][1], 10);
          const endK = nearPed(run[run.length - 1][0], run[run.length - 1][1], 10);
          const made = [];
          let prevK = startK;
          const linkDry = (a, b) => (dryLine(nodes[a].x, nodes[a].z, nodes[b].x, nodes[b].z) ? link(a, b, null) : null);
          for (let i = 0; i < run.length; i++) {
            const k = node(null, run[i][0], run[i][1]);
            if (prevK >= 0) made.push(linkDry(prevK, k));
            prevK = k;
          }
          if (endK >= 0) made.push(linkDry(prevK, endK));
          for (const e of made) if (e) addSeg(e);
          genSegs++;
        }
        run = [];
      };
      for (let i = 0; i <= n; i++) {
        const [x, z] = pointAt(off, i * 5);
        const c = W.surfaceAt(x, z);
        const free = c !== 0 && c !== 1 && c !== 6 && c !== 2 && c !== 8 && !wet(x, z) && inPlay(x, z) && nearPed(x, z, 6) < 0;
        if (free) run.push([x, z]); else flush();
      }
      flush();
    }
  }
  // weld loose ends: dead-end nodes within 6 m of another node get a link (mapped sidewalks often stop short)
  for (let k = 0; k < nodes.length; k++) {
    if (nodes[k].adj.length !== 1) continue;
    const N = nodes[k];
    const m = nearNode(N.x, N.z, 6);
    if (m >= 0 && m !== k) {
      const e = edges[N.adj[0]], other = e.a === k ? e.b : e.a;
      if (m !== other && dryLine(N.x, N.z, nodes[m].x, nodes[m].z)) { const ne = link(k, m, null); if (ne) addSeg(ne); }
    }
  }
  // footways that run over a carriageway without a crossing tag (corner links, laneway mouths): split out the part on the
  // road as an implicit crossing (signalised when it is at a signal junction), so people wait at the kerb, not on the road
  let implicit = 0;
  const nE = edges.length;
  for (let i = 0; i < nE; i++) {
    const e = edges[i];
    if (e.cross || e.dead) continue;
    const A = nodes[e.a], B = nodes[e.b], n = Math.max(2, Math.ceil(e.len));
    let first = -1, last = -1, runs = 0, prevRoad = false;
    for (let k = 0; k <= n; k++) {
      const x = A.x + (B.x - A.x) * k / n, z = A.z + (B.z - A.z) * k / n, rd = roadCode(W.surfaceAt(x, z));
      if (rd) { if (first < 0) first = k; last = k; if (!prevRoad) runs++; }
      prevRoad = rd;
    }
    if (first < 0) continue;
    const mx = A.x + (B.x - A.x) * (first + last) / 2 / n, mz = A.z + (B.z - A.z) * (first + last) / 2 / n;
    if (RN.overpass && RN.overpass.blocksAt(mx, mz)) {   // through a raised overpass's embankment: no way across here
      e.dead = true; A.adj.splice(A.adj.indexOf(i), 1); B.adj.splice(B.adj.indexOf(i), 1);
      continue;
    }
    let cross = { sig: false, way: -1 - i, implicit: true };
    const J = jNear(mx, mz);
    if (J && hyp(J.x - mx, J.z - mz) < 32) {
      const nr = W.nearestRoad(mx, mz, 15, true, tmpR);
      if (nr) cross = { sig: true, j: J.id, g: RN.groupFor(J.id, nr.dirx, nr.dirz), way: -1 - i, implicit: true };
    }
    implicit++;
    if (runs > 1 || (first <= 1 && last >= n - 1)) { e.cross = cross; continue; }
    // split: a -> k1 (footpath) -> k2 (on the road) -> b (footpath)
    const at = k => [A.x + (B.x - A.x) * k / n, A.z + (B.z - A.z) * k / n];
    const pa = first <= 1 ? null : at(first - 1), pb = last >= n - 1 ? null : at(last + 1);
    const k1 = pa ? node(null, pa[0], pa[1]) : e.a, k2 = pb ? node(null, pb[0], pb[1]) : e.b;
    e.dead = true;
    A.adj.splice(A.adj.indexOf(i), 1); B.adj.splice(B.adj.indexOf(i), 1);
    if (k1 !== e.a) link(e.a, k1, null);
    link(k1, k2, cross);
    if (k2 !== e.b) link(k2, e.b, null);
  }
  // last: anything still running through water (a split above, a weld, a mapped path across a pond) goes
  let wetCut = 0;
  for (const e of edges) {
    if (e.dead || e.cross || dryLine(nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z)) continue;
    e.dead = true; wetCut++;
    const A = nodes[e.a], B = nodes[e.b];
    A.adj.splice(A.adj.indexOf(e.i), 1); B.adj.splice(B.adj.indexOf(e.i), 1);
  }
  if (edges.some(e => e.dead)) {                      // compact edge indices
    const map = new Int32Array(edges.length).fill(-1), live = [];
    for (const e of edges) if (!e.dead) { map[e.i] = live.length; e.i = live.length; live.push(e); }
    for (const N of nodes) N.adj = N.adj.map(ei => map[ei]).filter(ei => ei >= 0);
    edges.length = 0; for (const e of live) edges.push(e);
  }
  const net = { nodes, edges, waterVersion: W.waterVersion || 0, ...indexPedNet(W, nodes, edges, wet) };
  net.stats = { nodes: nodes.length, edges: edges.length, signalCross, plainCross, implicit, genSegs, snapped, wetCut, comps: net.sizes.length, biggest: net.biggest, spawn: net.spawn.length };
  return net;
}
/** where people don't walk: W.isWater (src/osm/data.js), or the raster's river and ponds for an older world */
function waterTest(W) {
  if (typeof W.isWater === 'function') return (x, z) => W.isWater(x, z);
  return (x, z) => { const c = W.surfaceAt(x, z); return c === 1 || c === 10; };
}
/** in the water, not just grazing it: (x, z) and the points 0.15 m round it are all wet (a path along a pond's edge
 *  clips the corners of its 1 m raster cells; the lagoon mask is 0.5 m) */
export function coreWet(wet) {
  return (x, z) => wet(x, z) && wet(x + 0.15, z) && wet(x - 0.15, z) && wet(x, z + 0.15) && wet(x, z - 0.15);
}
/** a straight line from a to b stays out of the water (checked every 0.2 m, both ends included) */
function isDryLine(wet, ax, az, bx, bz) {
  const n = Math.max(1, Math.ceil(hyp(bx - ax, bz - az) / 0.2));
  for (let i = 0; i <= n; i++) if (wet(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) return false;
  return true;
}
/** components, spawn nodes (in a component of at least 30 nodes - or the biggest there is - with a footpath edge, in
 *  play, not in the water at all) and the 50 m spawn grid of a pedestrian graph */
function indexPedNet(W, nodes, edges, wet = null) {
  const meta = W.meta?.play;
  const inPlay = (x, z) => (!meta || (x >= meta[0] && x < meta[2] && z >= meta[1] && z < meta[3])) && (!W.playable || W.playable(x, z));
  const comp = new Int32Array(nodes.length).fill(-1), sizes = [];
  for (let s = 0; s < nodes.length; s++) {
    if (comp[s] >= 0 || !nodes[s].adj.length) continue;
    const c = sizes.length; let n = 0; const st = [s]; comp[s] = c;
    while (st.length) { const v = st.pop(); n++; for (const ei of nodes[v].adj) { const e = edges[ei], w = e.a === v ? e.b : e.a; if (comp[w] < 0) { comp[w] = c; st.push(w); } } }
    sizes.push(n);
  }
  let big = 0; for (const s of sizes) big = Math.max(big, s);
  const minComp = Math.min(30, big);
  const spawn = [];
  for (let k = 0; k < nodes.length; k++) if (comp[k] >= 0 && sizes[comp[k]] >= minComp && inPlay(nodes[k].x, nodes[k].z) && nodes[k].adj.some(ei => !edges[ei].cross)
    && !(wet && wet(nodes[k].x, nodes[k].z))) spawn.push(k);
  // spawn grid (50 m) for "near the player" queries
  const SG = 50, grid = new Map();
  for (const k of spawn) { const key = Math.floor(nodes[k].x / SG) + ',' + Math.floor(nodes[k].z / SG); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(k); }
  return { comp, sizes, spawn, grid, SG, biggest: big };
}
/**
 * Water added after the graph was built (decor's Streets Beach lagoon and King George Square fountain, src/osm/data.js
 * addWater): its edges come out of the graph (marked dead, off every node's adjacency; indices stay put) and the
 * components, spawn nodes and grid are worked out again. -> number of edges taken out
 */
export function pruneWater(net, W) {
  if (typeof W?.isWater !== 'function') return 0;
  const strict = waterTest(W), wet = coreWet(strict), N = net.nodes, E = net.edges;
  let cut = 0;
  for (const e of E) {
    if (e.dead || e.cross || isDryLine(wet, N[e.a].x, N[e.a].z, N[e.b].x, N[e.b].z)) continue;
    e.dead = true; cut++;
    for (const k of [e.a, e.b]) { const i = N[k].adj.indexOf(e.i); if (i >= 0) N[k].adj.splice(i, 1); }
  }
  Object.assign(net, indexPedNet(W, N, E, strict));
  net.waterVersion = W.waterVersion || 0;
  if (net.stats) { net.stats.wetCut = (net.stats.wetCut || 0) + cut; net.stats.spawn = net.spawn.length; net.stats.biggest = net.biggest; }
  return cut;
}
