// The river bridges raised to their real navigation clearance (2026-10-05). Pure: no three.js (Node tests run it).
//
//   const RB = riverBridgesOf(W);          // planned once per world (src/osm/data.js buildWorld calls it at the end)
//   RB.bridges[i]                          { key, name, clear, sA, sB, hw, H, lines, strips, edges, piers, ... }
//   RB.deckY(x, z)                         -> the deck surface under (x, z) (its walkway or its roadway, raised), NaN off them
//   RB.liftAt(x, z)                        -> how far the deck is raised at that point along a bridge (0 off the raised spans)
//   RB.locate(x, z, out, exact)            -> { b, k, f, v, c, lift, top, soffit } on a raised span, or null
//   RB.soffitAt(x, z)                      -> the underside of a raised deck over (x, z) (Infinity: nothing over it)
//   RB.inSlab(x, y, z)                     -> is (x, y, z) inside a raised deck (between its soffit and its top)
//   RB.inBand(x, z, pad)                   -> is (x, z) within the raised span's band (its plan outline)
//   RB.roadY(road, x, z)                   -> the deck height on a road of a raised bridge (undefined for other roads)
//   RB.isBridgeRoad(road), RB.roadRing     the bridge's road ways and their flat deck rings (as src/osm/ground.js draws them)
//
// The game used to draw the bridges over the Brisbane River (Victoria, Kurilpa, William Jolly, Neville Bonner, Goodwill,
// Kangaroo Point) as flat decks a couple of metres over the water: no CityCat fits under, the ferries ran in reaches
// between them. Each is now raised over the river: from the bank, where it meets the riverside paths at street level,
// the deck climbs at no more than GRADE (1:12.5, an accessible ramp; vertical curves at the foot and the crest) towards
// its real clearance over high water (Maritime Safety Queensland: Goodwill 13.25 m, Victoria and Kurilpa 11.4 m,
// Neville Bonner 11.4 m, William Jolly 12 m, Kangaroo Point Green Bridge 12.7 m). The world is flat - the real banks
// are 5-15 m above the river - so a short span (William Jolly, Kurilpa) reaches only what its length allows.
//
// The raised span is everything of the bridge's deck outlines (W.pedBridges walkway decks, the road decks of its car /
// bus ways) between the two cut lines across the bridge where it leaves dry land (the whole width over the river). Along
// it, lines across the deck every STRIP m carry the profile; between two lines each piece of deck (road or walkway) is a
// quad, so the drawn deck (src/osm/ground.js riverBridgeMeshes), the walking / driving surface (W.groundY: deckY), the
// railings (src/osm/decks.js) and the lanes (src/osm/roadnet.js) are the same surface.
// Coordinates: s along the bridge's axis (from its north end), v across it (+ = right of the axis going south).

export const GRADE = 0.085;           // steepest ramp (a bridge may set its own: grade)
const FOOT_T = 12;                    // m: the vertical curve at a ramp's foot
const CREST_K = 1.6;                  // m: rounding where the ramps meet (or meet the top)
export const STRIP = 2;               // m between the lines across the deck
const LEVEL = [0, 0.12];              // deck top over its lift: [roadway, walkway] (src/osm/data.js ROAD_Y, FOOT_Y)
export const DEPTH = [1.3, 0.85];     // deck thickness (top to soffit): road bridges, footbridges
const WATER = -1.8;                   // src/osm/data.js WATER_Y (high water)

// The bridges. axis: the ways (in order) whose line is the bridge's axis; roads: its car / bus ways (their flat deck
// rings are part of it); clear: the real navigation clearance over high water (m); deck: what that clearance is under.
export const RIVER_BRIDGES = [
  { key: 'wjb', name: 'William Jolly Bridge', axis: [147405343], roads: [147405343], clear: 12.0, deck: 0, grade: 0.10 },
  { key: 'kurilpa', name: 'Kurilpa Bridge', axis: [47346485], roads: [], clear: 11.4, deck: 1, grade: 0.095 },
  { key: 'victoria', name: 'Victoria Bridge', axis: [29100150, 145890014, 198255784, 1490070743], roads: [29100150, 145890014, 198255784, 1490070743, 1490070745], clear: 11.4, deck: 0 },
  { key: 'nbb', name: 'Neville Bonner Bridge', axis: [956590152], roads: [], clear: 11.4, deck: 1 },
  { key: 'goodwill', name: 'Goodwill Bridge', axis: [48165482], roads: [], clear: 13.25, deck: 1 },
  { key: 'kpgb', name: 'Kangaroo Point Bridge', axis: [1358506441], roads: [], clear: 12.7, deck: 1 },
];
// The Captain Cook Bridge (Pacific Motorway) is an elevated deck already (src/osm/ground.js deckHeights): its river span
// is lifted there to 12.7 m clearance (CCB below).
export const CCB = { ids: [61959737, 157480205], clear: 12.7, depth: 1.5, top: WATER + 12.7 + 1.5, rise: 0.04 };

const hyp = Math.hypot;
function inRing(r, x, z) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
  return c;
}
function inPoly(p, x, z) { if (!inRing(p[0], x, z)) return false; for (let h = 1; h < p.length; h++) if (inRing(p[h], x, z)) return false; return true; }
function bboxOf(r) { let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (const [x, z] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; } return [x0, z0, x1, z1]; }
class PolyIdx {
  constructor(polys, cell = 50) {
    this.cell = cell; this.p = []; this.bb = []; this.g = new Map();
    for (const p of polys || []) {
      if (!p || !p[0] || p[0].length < 3) continue;
      const b = bboxOf(p[0]), i = this.p.length; this.p.push(p); this.bb.push(b);
      for (let cx = Math.floor(b[0] / cell); cx <= Math.floor(b[2] / cell); cx++) for (let cz = Math.floor(b[1] / cell); cz <= Math.floor(b[3] / cell); cz++) {
        const k = cx * 100003 + cz; let a = this.g.get(k); if (!a) this.g.set(k, a = []); a.push(i);
      }
    }
  }
  has(x, z) {
    const a = this.g.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (a) for (const i of a) { const b = this.bb[i]; if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && inPoly(this.p[i], x, z)) return true; }
    return false;
  }
}
// variable offset of a polyline (as src/osm/ground.js offsetLineVar) and the flat road deck ring (ground.js flatDeckRing)
function offsetLineVar(pts, offs) {
  const n = pts.length, o = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    let dxa = 0, dza = 0, dxb = 0, dzb = 0;
    if (i > 0) { dxa = pts[i][0] - pts[i - 1][0]; dza = pts[i][1] - pts[i - 1][1]; const l = hyp(dxa, dza) || 1; dxa /= l; dza /= l; }
    if (i < n - 1) { dxb = pts[i + 1][0] - pts[i][0]; dzb = pts[i + 1][1] - pts[i][1]; const l = hyp(dxb, dzb) || 1; dxb /= l; dzb /= l; }
    if (i === 0) { dxa = dxb; dza = dzb; }
    if (i === n - 1) { dxb = dxa; dzb = dza; }
    let nx = dza + dzb, nz = -dxa - dxb;
    const l = hyp(nx, nz);
    if (l < 1e-9) { nx = dzb; nz = -dxb; } else { nx /= l; nz /= l; }
    const s = offs[i] / Math.max(0.4, nx * dzb - nz * dxb);
    o[2 * i] = pts[i][0] + nx * s; o[2 * i + 1] = pts[i][1] + nz * s;
  }
  return o;
}
export function flatDeckRing(r, pedHas, overWater) {
  const pts = r.pts, n = pts.length, hw = r.w / 2, L = new Float64Array(n), R = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = hw; R[i] = hw;
    const [x, z] = pts[i];
    if (!overWater(x, z)) continue;
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dl = hyp(b[0] - a[0], b[1] - a[1]) || 1;
    const lx = (b[1] - a[1]) / dl, lz = -(b[0] - a[0]) / dl;
    for (const side of [1, -1]) {
      for (let d = hw; d <= hw + 8; d += 0.25) {
        if (pedHas(x + lx * side * d, z + lz * side * d)) { if (side > 0) L[i] = d + 0.1; else R[i] = d + 0.1; break; }
      }
    }
  }
  const A = offsetLineVar(pts, L), Bq = offsetLineVar(pts, Array.from(R, v => -v)), ring = [];
  for (let i = 0; i < n; i++) ring.push([A[2 * i], A[2 * i + 1]]);
  for (let i = n - 1; i >= 0; i--) ring.push([Bq[2 * i], Bq[2 * i + 1]]);
  return ring;
}

// the profile: 0 at the cut lines, up at GRADE (a vertical curve at the foot) towards H, rounded where the ramps meet
const smin = (a, b, k) => (a + b - Math.sqrt((a - b) * (a - b) + k * k)) / 2;
function ramp(d, g) { return d <= 0 ? 0 : d < FOOT_T ? g * d * d / (2 * FOOT_T) : g * (d - FOOT_T / 2); }
export function liftProfile(s, sA, sB, H, g = GRADE) {
  if (s <= sA || s >= sB) return 0;
  const v = smin(smin(H, ramp(s - sA, g), CREST_K), ramp(sB - s, g), CREST_K);
  return v > 0 ? v : 0;
}

export const riverBridgesOf = W => W._riverBridges || (W._riverBridges = planRiverBridges(W));

export function planRiverBridges(W, opts = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const byId = new Map((W.roads || []).map(r => [r.id, r]));
  const waterIdx = new PolyIdx(W.water, 60), landIdx = new PolyIdx(W.land, 60), pedIdx = new PolyIdx(W.pedBridges, 40);
  const overWater = (x, z) => waterIdx.has(x, z);
  const roadRing = new Map(), bridgeRoads = new Set();
  const bridges = [];
  for (const cfg of opts.bridges || RIVER_BRIDGES) {
    // ---- the axis: its ways end to end, north end first
    let pts = [];
    for (const id of cfg.axis) {
      const r = byId.get(id); if (!r || !r.pts || r.pts.length < 2) { pts = null; break; }
      let p = r.pts.map(q => [q[0], q[1]]);
      if (pts.length) {
        const e = pts[pts.length - 1];
        if (hyp(p[0][0] - e[0], p[0][1] - e[1]) > hyp(p[p.length - 1][0] - e[0], p[p.length - 1][1] - e[1])) p.reverse();
        pts.push(...p.slice(1));
      } else pts = p;
    }
    if (!pts) continue;
    if (pts[0][1] > pts[pts.length - 1][1]) pts.reverse();
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = cum[cum.length - 1];
    const pos = s => {
      s = Math.max(0, Math.min(L, s)); let i = 1; while (i < pts.length - 1 && cum[i] < s) i++;
      const l = cum[i] - cum[i - 1] || 1e-9, t = (s - cum[i - 1]) / l;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    };
    const tan = s => { const a = pos(s - 6), b = pos(s + 6), l = hyp(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const nrm = s => { const [tx, tz] = tan(s); return [-tz, tx]; };      // the across direction (v > 0 along it)
    // ---- its deck outlines: road rings of its ways, and the walkway decks along the axis
    const members = [];   // { ring(s), c: 0 road | 1 walkway }
    for (const id of cfg.roads) {
      const r = byId.get(id); if (!r || !r.pts || r.pts.length < 2) continue;
      const ring = flatDeckRing(r, (x, z) => pedIdx.has(x, z), overWater);
      roadRing.set(r.id, ring); bridgeRoads.add(r);
      members.push({ poly: [ring], c: 0, road: r });
    }
    // walkway decks: the outlines the axis runs through (W.pedBridges are unions: a bridge's outline can carry a riverside
    // boardwalk with it; only the part across the bridge's line is raised, see the clusters below)
    for (const p of W.pedBridges || []) {
      if (!p || !p[0] || p[0].length < 3) continue;
      const bb = bboxOf(p[0]);
      let hit = 0;
      for (let s = L * 0.3; s <= L * 0.7; s += 3) {
        const [x0, z0] = pos(s), [nx, nz] = nrm(s);
        for (let v = -16; v <= 16; v += 1) { const x = x0 + nx * v, z = z0 + nz * v; if (x >= bb[0] && x <= bb[2] && z >= bb[1] && z <= bb[3] && inPoly(p, x, z)) { hit++; break; } }
      }
      if (hit >= 3) members.push({ poly: p, c: 1 });
    }
    if (!members.length) continue;
    // the deck across a line: road / walkway intervals of the outlines it crosses, the cluster round the axis (pieces
    // closer than 2.5 m to each other), the roadway winning where they overlap (ground.js classify)
    const union = l => { l.sort((p, q) => p[0] - q[0]); const o = []; for (const iv of l) { const last = o[o.length - 1]; if (last && iv[0] <= last[1] + 0.3) last[1] = Math.max(last[1], iv[1]); else o.push([iv[0], iv[1]]); } return o; };
    const across = (x, z, nx, nz, lim) => {
      const cls = [[], []];
      for (const m of members) {
        const vs = [];
        for (const ring of m.poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[j], b = ring[i];
          const ex = b[0] - a[0], ez = b[1] - a[1], den = nx * ez - nz * ex;
          if (Math.abs(den) < 1e-12) continue;
          const qx = a[0] - x, qz = a[1] - z;
          const v = (qx * ez - qz * ex) / den, u = (qx * nz - qz * nx) / den;
          if (u >= 0 && u < 1) vs.push(v);
        }
        vs.sort((p, q) => p - q);
        for (let i = 0; i + 1 < vs.length; i += 2) {
          const a = Math.max(-lim, vs[i]), b = Math.min(lim, vs[i + 1]);
          if (b - a > 0.05) cls[m.c].push([a, b]);
        }
      }
      const road = union(cls[0]);
      let walk = union(cls[1]);
      for (const [a, b] of road) {
        const out = [];
        for (const [c, d] of walk) { if (d <= a || c >= b) out.push([c, d]); else { if (c < a - 0.05) out.push([c, a]); if (d > b + 0.05) out.push([b, d]); } }
        walk = out;
      }
      const all = road.map(([a, b]) => ({ c: 0, a, b })).concat(walk.map(([a, b]) => ({ c: 1, a, b }))).sort((p, q) => p.a - q.a);
      // the cluster: from the interval nearest the axis outwards while the gaps stay under 2.5 m
      let i0 = -1, bd = Infinity;
      all.forEach((I, i) => { const d = I.a > 0 ? I.a : I.b < 0 ? -I.b : 0; if (d < bd) { bd = d; i0 = i; } });
      if (i0 < 0 || bd > 4) return [];
      let lo = i0, hi = i0;
      while (lo > 0 && all[lo].a - all[lo - 1].b < 2.5) lo--;
      while (hi < all.length - 1 && all[hi + 1].a - all[hi].b < 2.5) hi++;
      return all.slice(lo, hi + 1);
    };
    // ---- the raised span: the cut lines where the deck's whole width is over the river (no land under it)
    const ext = [];        // per metre: [lo, hi] of the deck across the line (null: none)
    for (let s = 0; s <= L + 1e-6; s += 1) {
      const [x, z] = pos(s), [nx, nz] = nrm(s), iv = across(x, z, nx, nz, 30);
      ext.push(iv.length ? [iv[0].a, iv[iv.length - 1].b] : null);
    }
    const wetAcross = s => {
      const e = ext[Math.round(s)]; if (!e) return false;
      const [x, z] = pos(s), [nx, nz] = nrm(s), st = Math.max(0.5, (e[1] - e[0]) / 10);
      for (let v = e[0] - 0.3; v <= e[1] + 0.3 + 1e-6; v += st) { const px = x + nx * v, pz = z + nz * v; if (!overWater(px, pz) || landIdx.has(px, pz)) return false; }
      return true;
    };
    let sA = -1, sB = -1;
    {
      let a = -1, best = [-1, -1];
      for (let s = 0; s <= L + 1e-6; s += 1) {
        if (wetAcross(s)) { if (a < 0) a = s; if (s - a > best[1] - best[0]) best = [a, s]; } else a = -1;
      }
      [sA, sB] = best;
      // in from the banks until the deck's width settles (a riverside boardwalk joining its outline stays flat)
      const stable = (s, dir) => { const e = ext[s]; if (!e) return false; for (let d = 1; d <= 12; d++) { const f = ext[s + d * dir]; if (!f || Math.abs(e[0] - f[0]) > 1.2 || Math.abs(e[1] - f[1]) > 1.2) return false; } return true; };
      if (sA >= 0) { while (sA < sB - 60 && !stable(sA, 1)) sA++; while (sB > sA + 60 && !stable(sB, -1)) sB--; }
    }
    if (sA < 0 || sB - sA < 60) continue;
    let hw = 0;
    for (let s = Math.ceil(sA); s <= sB; s++) { const e = ext[s]; if (e) hw = Math.max(hw, -e[0], e[1]); }
    // ---- the profile: the lift that gives the real clearance under the deck, as far as the span allows
    const main = cfg.deck, depth = DEPTH[main === 0 ? 0 : 1];
    const H = WATER + cfg.clear + depth - LEVEL[main];
    const grade = cfg.grade || GRADE, liftS = s => liftProfile(s, sA, sB, H, grade);
    // ---- lines across the deck, and the deck between them
    const n = Math.max(2, Math.round((sB - sA) / STRIP) + 1);
    const lines = [];
    for (let k = 0; k < n; k++) {
      const s = sA + (sB - sA) * k / (n - 1), [x, z] = pos(s), [tx, tz] = tan(s);
      lines.push({ s, x, z, tx, tz, nx: -tz, nz: tx, lift: liftS(s), iv: null });
    }
    const hwC = hw + 0.6;
    for (const ln of lines) ln.iv = across(ln.x, ln.z, ln.nx, ln.nz, hwC);
    // quads: an interval on line k and the one of the same kind it overlaps most on line k + 1
    const strips = [];
    for (let k = 0; k + 1 < n; k++) {
      const A = lines[k], B = lines[k + 1], qs = [];
      for (const I of A.iv) {
        let best = null, bo = 0.2;
        for (const J of B.iv) { if (J.c !== I.c) continue; const o = Math.min(I.b, J.b) - Math.max(I.a, J.a); if (o > bo) { bo = o; best = J; } }
        if (best) qs.push({ c: I.c, a0: I.a, b0: I.b, a1: best.a, b1: best.b });
      }
      strips.push(qs);
    }
    // ---- edges: each quad's sides, open (fascia + railing), or the kerb between the roadway and a walkway
    const P = (ln, v, y) => [ln.x + ln.nx * v, y, ln.z + ln.nz * v];
    const edges = [];
    const touching = (ln, v, c, side) => { for (const I of ln.iv) { if (I.c === c) continue; if (Math.abs((side < 0 ? I.b : I.a) - v) < 0.4) return I; } return null; };
    for (let k = 0; k + 1 < n; k++) {
      const A = lines[k], B = lines[k + 1];
      for (const q of strips[k]) {
        for (const side of [-1, 1]) {
          const v0 = side < 0 ? q.a0 : q.b0, v1 = side < 0 ? q.a1 : q.b1;
          const nA = touching(A, v0, q.c, side), nB = touching(B, v1, q.c, side);
          let kind;
          if (nA && nB) { if (q.c === 0) continue; kind = 'kerb'; }        // (the walkway's side of a kerb draws it)
          else kind = q.c === 0 ? 'road' : 'deck';
          const y0 = LEVEL[q.c] + A.lift, y1 = LEVEL[q.c] + B.lift, p0 = P(A, v0, y0), p1 = P(B, v1, y1);
          // outward horizontal normal (away from the quad)
          const ex = p1[0] - p0[0], ez = p1[2] - p0[2], el = hyp(ex, ez) || 1;
          let ox = -ez / el, oz = ex / el;
          const mx = (A.x + B.x) / 2 + ((A.nx + B.nx) / 2) * ((q.a0 + q.b0 + q.a1 + q.b1) / 4), mz = (A.z + B.z) / 2 + ((A.nz + B.nz) / 2) * ((q.a0 + q.b0 + q.a1 + q.b1) / 4);
          if ((p0[0] - mx) * ox + (p0[2] - mz) * oz < 0) { ox = -ox; oz = -oz; }
          edges.push({ x0: p0[0], z0: p0[2], y0, x1: p1[0], z1: p1[2], y1, nx: ox, nz: oz, kind, c: q.c, k, side, low: Math.min(A.lift, B.lift) });
        }
      }
    }
    const B0 = { ...cfg, L, pts, cum, sA, sB, hw, hwC, H, depth, main, lines, strips, edges, members, piers: [], pos, tan, liftS, n, grade };
    bridges.push(B0);
  }

  // ---------------------------------------------------------------- queries
  // coarse mask (8 m cells) over the raised bands: bridge index + 1
  const MC = 8, xs = [], zs = [];
  for (const B of bridges) for (const ln of B.lines) for (const v of [-B.hwC - 2, B.hwC + 2]) { xs.push(ln.x + ln.nx * v); zs.push(ln.z + ln.nz * v); }
  const mx0 = xs.length ? Math.floor(Math.min(...xs) / MC) - 1 : 0, mz0 = zs.length ? Math.floor(Math.min(...zs) / MC) - 1 : 0;
  const mw = xs.length ? Math.floor(Math.max(...xs) / MC) - mx0 + 2 : 1, mh = zs.length ? Math.floor(Math.max(...zs) / MC) - mz0 + 2 : 1;
  const mask = new Uint8Array(mw * mh);
  bridges.forEach((B, bi) => {
    for (let k = 0; k + 1 < B.n; k++) {
      const A = B.lines[k], C = B.lines[k + 1], q = [];
      for (const ln of [A, C]) for (const v of [-B.hwC - 2, B.hwC + 2]) q.push([ln.x + ln.nx * v, ln.z + ln.nz * v]);
      const bb = bboxOf(q);
      for (let i = Math.floor(bb[0] / MC) - mx0; i <= Math.floor(bb[2] / MC) - mx0; i++) for (let j = Math.floor(bb[1] / MC) - mz0; j <= Math.floor(bb[3] / MC) - mz0; j++) {
        if (i >= 0 && j >= 0 && i < mw && j < mh) mask[j * mw + i] = bi + 1;
      }
    }
  });
  const maskAt = (x, z) => { const i = Math.floor(x / MC) - mx0, j = Math.floor(z / MC) - mz0; return i >= 0 && j >= 0 && i < mw && j < mh ? mask[j * mw + i] : 0; };
  // which strip of bridge B (x, z) is in: k with d_k >= 0 > d_k+1 (signed distance along the axis to line k)
  const dist = (ln, x, z) => (x - ln.x) * ln.tx + (z - ln.z) * ln.tz;
  const stripOf = (B, x, z, out) => {
    const L = B.lines;
    if (dist(L[0], x, z) < 0 || dist(L[B.n - 1], x, z) > 0) return false;
    let lo = 0, hi = B.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dist(L[m], x, z) >= 0) lo = m; else hi = m; }
    const da = dist(L[lo], x, z), db = dist(L[hi], x, z), f = da - db > 1e-9 ? da / (da - db) : 0;
    out.k = lo; out.f = f;
    const va = (x - L[lo].x) * L[lo].nx + (z - L[lo].z) * L[lo].nz, vb = (x - L[hi].x) * L[hi].nx + (z - L[hi].z) * L[hi].nz;
    out.v = va + (vb - va) * f;
    out.lift = L[lo].lift + (L[hi].lift - L[lo].lift) * f;
    return true;
  };
  const _o = { b: null, k: 0, f: 0, v: 0, c: 0, lift: 0, top: 0, soffit: 0, inside: false };
  /** on a raised span: the deck piece at (x, z) (exact: inside a drawn quad; else the nearest within 1.5 m) */
  function locate(x, z, out = _o, exact = false) {
    const bi = maskAt(x, z); if (!bi) return null;
    const B = bridges[bi - 1];
    if (!stripOf(B, x, z, out)) return null;
    if (Math.abs(out.v) > B.hwC + 1.5) return null;
    const qs = B.strips[out.k], f = out.f, v = out.v;
    let best = null, bd = exact ? 0 : 1.5;
    for (const q of qs) {
      const a = q.a0 + (q.a1 - q.a0) * f, b = q.b0 + (q.b1 - q.b0) * f;
      if (v >= a && v <= b) { best = q; bd = -1; break; }
      const d = v < a ? a - v : v - b;
      if (d < bd) { bd = d; best = q; }
    }
    if (!best) return null;
    out.b = B; out.c = best.c; out.inside = bd < 0;
    out.top = LEVEL[best.c] + out.lift;
    out.soffit = out.top - (best.c === 0 ? DEPTH[0] : B.main === 0 ? DEPTH[0] : DEPTH[1]);
    return out;
  }
  function deckY(x, z) { const o = locate(x, z, _o, false); return o ? o.top : NaN; }
  const _l = { k: 0, f: 0, v: 0, lift: 0 };
  function liftAt(x, z) {
    const bi = maskAt(x, z); if (!bi) return 0;
    const B = bridges[bi - 1];
    if (!stripOf(B, x, z, _l) || Math.abs(_l.v) > B.hwC + 40) return 0;
    return _l.lift;
  }
  function inBand(x, z, pad = 0) {
    const bi = maskAt(x, z); if (!bi) return false;
    const B = bridges[bi - 1];
    return stripOf(B, x, z, _l) && Math.abs(_l.v) <= B.hwC + pad;
  }
  function soffitAt(x, z) { const o = locate(x, z, _o, true); return o ? o.soffit : Infinity; }
  function inSlab(x, y, z) { const o = locate(x, z, _o, true); return !!o && y < o.top + 0.1 && y > o.soffit - 0.1; }
  function roadY(road, x, z) {
    if (!bridgeRoads.has(road)) return undefined;
    return liftAt(x, z);
  }
  // on a cut line or a band side (src/osm/ground.js leaves the partition's walls there out: the raised deck takes over)
  function onCut(x, z, tol = 0.12) {
    for (const B of bridges) for (const ln of [B.lines[0], B.lines[B.n - 1]]) {
      const d = (x - ln.x) * ln.tx + (z - ln.z) * ln.tz, v = (x - ln.x) * ln.nx + (z - ln.z) * ln.nz;
      if (Math.abs(d) < tol && Math.abs(v) < B.hwC + 1) return true;
    }
    return false;
  }
  // the band's outline (src/osm/ground.js cuts the flat decks out of the ground partition there)
  function bandRing(B, pad = 0.6) {
    const L = [], R = [];
    for (const ln of B.lines) {
      const lo = (ln.iv.length ? ln.iv[0].a : -1) - pad, hi = (ln.iv.length ? ln.iv[ln.iv.length - 1].b : 1) + pad;
      L.push([ln.x + ln.nx * lo, ln.z + ln.nz * lo]); R.push([ln.x + ln.nx * hi, ln.z + ln.nz * hi]);
    }
    return L.concat(R.reverse());
  }

  // ---------------------------------------------------------------- piers: in the river, off the navigation channel
  // (where the soffit is lower than a CityCat needs, src/ferry/route.js HULL.height 6.1 m + 1.4 m), every ~32 m from the
  // banks; a pair of main piers flanking the channel. Never on dry land or under another deck (a riverside boardwalk).
  const NEED = 7.5;
  for (const B of bridges) {
    const soff = s => LEVEL[B.main] + B.liftS(s) - B.depth - WATER;   // clearance under the main deck
    let c0 = -1, c1 = -1;
    for (let s = B.sA; s <= B.sB; s += 1) if (soff(s) >= NEED) { if (c0 < 0) c0 = s; c1 = s; }
    const at = [];
    if (c0 < 0) { for (let s = B.sA + 24; s < B.sB - 20; s += 32) at.push(s); }
    else {
      for (let s = c0 - 4; s > B.sA + 14; s -= 32) at.push(s);
      for (let s = c1 + 4; s < B.sB - 14; s += 32) at.push(s);
    }
    for (const s of at) {
      // across: under the deck's outer parts (two columns) or its middle (a narrow deck)
      const k = Math.max(0, Math.min(B.n - 1, Math.round((s - B.sA) / (B.sB - B.sA) * (B.n - 1)))), ln = B.lines[k];
      if (!ln.iv.length) continue;
      const lo = ln.iv[0].a, hi = ln.iv[ln.iv.length - 1].b, w = hi - lo;
      const cols = w > 9 ? [lo + w * 0.22, hi - w * 0.22] : [(lo + hi) / 2];
      const r = w > 9 ? 0.9 : 0.75, ok = [];
      for (const v of cols) {
        const x = ln.x + ln.nx * v, z = ln.z + ln.nz * v;
        let good = true;
        for (const [dx, dz] of [[0, 0], [r + 1, 0], [-r - 1, 0], [0, r + 1], [0, -r - 1]]) {
          const px = x + dx, pz = z + dz;
          if (!overWater(px, pz) || landIdx.has(px, pz)) { good = false; break; }
          // under a ped deck that isn't this bridge's (a riverside boardwalk)
          if (pedIdx.has(px, pz) && !B.members.some(m => m.c === 1 && inPoly(m.poly, px, pz))) { good = false; break; }
        }
        if (good) ok.push({ x, z, v });
      }
      if (!ok.length) continue;
      const soffY = LEVEL[B.main] + ln.lift - B.depth;
      B.piers.push({ s, k, cols: ok.map(o => ({ x: o.x, z: o.z, r })), top: soffY, nx: ln.nx, nz: ln.nz, tx: ln.tx, tz: ln.tz, lo, hi, x: ln.x, z: ln.z });
    }
    B.channel = c0 < 0 ? null : [c0, c1];
    B.minClear = soff((B.sA + B.sB) / 2);
    let mx = 0; for (let s = B.sA; s <= B.sB; s += 1) mx = Math.max(mx, soff(s));
    B.maxClear = mx;
  }
  // a pier column within pad m of (x, z)
  const PG = new Map(), PC = 10;
  for (const B of bridges) for (const P of B.piers) for (const c of P.cols) {
    const k = Math.floor(c.x / PC) * 100003 + Math.floor(c.z / PC); let a = PG.get(k); if (!a) PG.set(k, a = []); a.push(c);
  }
  function onPier(x, z, pad = 0) {
    const i0 = Math.floor(x / PC), j0 = Math.floor(z / PC);
    for (let i = i0 - 1; i <= i0 + 1; i++) for (let j = j0 - 1; j <= j0 + 1; j++) {
      const a = PG.get(i * 100003 + j);
      if (a) for (const c of a) if ((c.x - x) * (c.x - x) + (c.z - z) * (c.z - z) < (c.r + pad) * (c.r + pad)) return true;
    }
    return false;
  }
  // over the river (its polygons, no land), and under a drawn walkway deck outline (W.pedBridges): the raster paints some
  // deck cells where no deck is drawn (beside the Neville Bonner Bridge), open river to a boat (src/ferry/route.js)
  const overRiver = (x, z) => overWater(x, z) && !landIdx.has(x, z);
  const ringIdx = new PolyIdx([...roadRing.values()].map(r => [r]), 40);
  const onWalkway = (x, z) => pedIdx.has(x, z) || ringIdx.has(x, z);   // (or a bridge's road deck: flat at its ends)
  const RB = {
    bridges, locate, deckY, liftAt, soffitAt, inSlab, inBand, roadY, onCut, bandRing, maskAt, roadRing, onPier, overRiver, onWalkway,
    isBridgeRoad: r => bridgeRoads.has(r), LEVEL, DEPTH, WATER, NEED,
    ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0,
  };
  return RB;
}
