// The edge of the playable map, closed off at street level (the user, 2026-10-05: "anywhere outside the map ... block it
// on street level and put big sign road closed with big fence ... so I don't cross"). Pure planning, no three.js: the
// fence lines, the panels along them and the deck closures; src/osm/boundary.js draws them and makes them solid.
//
//   const P = planBoundary(W, { cutAt })      (src/osm/data.js, at the end of buildWorld: W.boundary)
//     P.distAt(x, z)  -> metres from the edge of play for an open cell near it (Infinity: far in, or not open ground)
//     P.closed(x, z)  -> true on the open ground behind the fence (data.js playable() is false there: no spawns, people,
//                        traffic, riders or spots); P.carClosed(x, z) adds the 6 m in front of it (lanes end there)
//     P.shut(x, z)    -> the back of that strip (within SHUT m of the edge): not walkable at all (data.js walkable()), a
//                        second stop behind the fence's colliders
//     P.runs          -> [{ pts: [[x, z]...], len }]: the fence lines (one per continuous stretch, wall to wall)
//     P.panels        -> [{ x0, z0, x1, z1, run, road, nx, nz }]: 2.4 m panels along the runs, (nx, nz) = into play
//     P.crossingsOf() -> every OSM way that leaves play at street level: { id, hw, name, x, z, covered }
//   deckClosuresOf(W, G) -> the elevated decks (ground.js G.elevated) that leave play: [{ road, s, x, z, y, dx, dz, half }]
//
// How: every open cell (walkable, in the play box, not Kangaroo Point's land) next to the outside - the play box's edge or
// the cut-off Kangaroo Point land - is a seed; the distance from the seeds spreads through the open cells (nearest-seed
// propagation, ~Euclidean). The fence stands where that distance crosses INSET: the border between the open cells nearer
// the edge and the open cells further in, traced along the 1 m cell edges, chained and simplified. Wherever the strip
// meets a wall, a building or the water, the line ends (a little into it). By construction no open cell further in than
// INSET touches the strip except across a fence line, so every street, footpath, cycleway, busway, deck and lawn that
// runs out of play is closed: tools/test_boundary.mjs checks it with a flood fill against the fence's own colliders.

export const BOUNDARY = Object.freeze({
  inset: 3.5,        // m from the edge of play to the fence line
  shut: 2.0,         // m from the edge that are not walkable at all (behind the fence)
  carGap: 8,         // lanes end this far in front of the fence (src/osm/roadnet.js clips the ways; a U-turn there must
                     //  stay uTurnClear in front of it, or the lane is left out of the network)
  uTurnClear: 2.4,   // m in front of the fence a junction U-turn keeps (the water barriers stand 1.3 m in front)
  cap: 16,           // m the distance field is kept for
  simplify: 0.6,     // m Douglas-Peucker tolerance of the traced fence lines
  endExt: 0.8,       // m a line runs on into the wall it meets
  panel: 2.4,        // m nominal panel width (Australian temporary fencing: 2.4 x 2.1 m mesh panels)
  deckLow: 1.0,      // m: a deck lower than this over land that isn't play has landed outside play
});
const Q = 10;        // distance quantum: dq = 1 + round(d * Q)
const DI4 = [1, -1, 0, 0], DJ4 = [0, 0, 1, -1];

const hyp = Math.hypot;
function simplifyIdx(pts, eps) {           // Douglas-Peucker -> the kept indices
  if (pts.length < 3) return pts.map((_, i) => i);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    const ax = pts[a][0], az = pts[a][1], dx = pts[b][0] - ax, dz = pts[b][1] - az, L2 = dx * dx + dz * dz;
    let worst = -1, wi = -1;
    for (let i = a + 1; i < b; i++) {
      let t = L2 > 0 ? ((pts[i][0] - ax) * dx + (pts[i][1] - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = hyp(pts[i][0] - ax - dx * t, pts[i][1] - az - dz * t);
      if (d > worst) { worst = d; wi = i; }
    }
    if (worst > eps) { keep[wi] = 1; st.push([a, wi], [wi, b]); }
  }
  const out = []; for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(i);
  return out;
}
/** proper intersection of segments ab and cd -> t on ab or -1 */
export function segCross(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz, den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return -1;
  const qx = cx - ax, qz = cz - az, t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
}

/**
 * @param W world (data.js) - surfaceAt, walkable (raw: before the boundary is set), inPlay, side, meta, roads, isRoad
 * @param o { cutAt(x, z): Kangaroo Point's cut-off land (data.js cut) }
 */
export function planBoundary(W, o = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const S = W.meta.surface, SW = S.w, SH = S.h, X0 = S.x0, Z0 = S.z0, N = SW * SH;
  const cutAt = o.cutAt || (() => false);
  const B = BOUNDARY;
  const T = {}; let tp = t0;
  const lap = k => { const t = typeof performance !== 'undefined' ? performance.now() : Date.now(); T[k] = +(t - tp).toFixed(1); tp = t; };
  // open cells, cached: 0 unknown, 1 open, 2 not
  let oc = new Uint8Array(N);
  const surf = W.surf, RBm = W.riverBridges || null, walk = o.walk || W.walkable;
  const painted = o.painted || null;     // cells the flat decks will be painted over (withDecks): open road
  const pOpen = (k, x, z) => painted !== null && painted.has(k) && W.inPlay(x, z) && W.side(x, z) !== 3;
  const openCell = (i, j) => {
    if (i < 0 || j < 0 || i >= SW || j >= SH) return false;
    const k = j * SW + i;
    let v = oc[k];
    if (!v) {
      const x = X0 + i + 0.5, z = Z0 + j + 0.5, c = surf[k];
      // (fast: void, buildings and the open river - off a river bridge's deck - are never open)
      v = oc[k] = (c === 0 || c === 1) && pOpen(k, x, z) ? 1
        : c === 0 || c === 6 || (c === 1 && !(RBm && RBm.maskAt(x, z))) ? 2 : W.inPlay(x, z) && walk(x, z) ? 1 : 2;
    }
    return v === 1;
  };
  const outCell = (i, j) => {          // the outside: off the play box, or Kangaroo Point's land
    if (i < 0 || j < 0 || i >= SW || j >= SH) return true;
    const x = X0 + i + 0.5, z = Z0 + j + 0.5;
    return !W.inPlay(x, z) || cutAt(x, z);
  };
  // ---- seeds
  const seeds = [];
  let seedMark = new Uint8Array(N);
  const trySeed = (i, j) => {
    const k = j * SW + i;
    if (seedMark[k] || !openCell(i, j)) return;
    if (outCell(i + 1, j) || outCell(i - 1, j) || outCell(i, j + 1) || outCell(i, j - 1)) { seedMark[k] = 1; seeds.push(k); }
  };
  // each play box's edge, not only the rectangle round them all (W.meta.play): the map isn't a rectangle now, and an edge of a box inside that rectangle had no fence. (Where two boxes meet, trySeed finds no outside: no fence there)
  const boxEdges = (W.meta.playBoxes || [W.meta.play]).map(b => {
    const i0 = Math.max(0, Math.ceil(b[0] - X0 - 0.5)), j0 = Math.max(0, Math.ceil(b[1] - Z0 - 0.5)), i1 = Math.min(SW - 1, Math.floor(b[2] - X0 - 0.5 - 1e-9)), j1 = Math.min(SH - 1, Math.floor(b[3] - Z0 - 0.5 - 1e-9));
    return { i0, j0, i1, j1 };
  });
  for (const { i0, j0, i1, j1 } of boxEdges) {
    for (let i = i0; i <= i1; i++) { trySeed(i, j0); trySeed(i, j1); }
    for (let j = j0; j <= j1; j++) { trySeed(i0, j); trySeed(i1, j); }
  }
  lap('rect');
  // Kangaroo Point's land: only where the coarse river sides change (4 m cells), scan the fine cells round it
  const CG = 4, CW = Math.ceil(SW / CG), CHh = Math.ceil(SH / CG);
  const east = new Uint8Array(CW * CHh);
  if (o.sideGrid && o.sideGrid.length === CW * CHh) { const g = o.sideGrid; for (let k = 0; k < g.length; k++) east[k] = g[k] === 3 ? 1 : 0; }   // (data.js: the same 4 m grid)
  else for (let cj = 0; cj < CHh; cj++) for (let ci = 0; ci < CW; ci++) east[cj * CW + ci] = W.side(X0 + (ci + 0.5) * CG, Z0 + (cj + 0.5) * CG) === 3 ? 1 : 0;
  // (every fine cell of an east coarse cell or next to one: the cut follows the surface codes inside the east side too -
  //  a deck, the river - not just the side's own border)
  lap('kpEast');
  const nearE = new Uint8Array(CW * CHh), kpScanned = [];            // east, dilated by one coarse cell (two separable passes)
  for (let cj = 0; cj < CHh; cj++) for (let ci = 0, r = cj * CW; ci < CW; ci++) if (east[r + ci] || (ci > 0 && east[r + ci - 1]) || (ci + 1 < CW && east[r + ci + 1])) nearE[r + ci] = 1;
  for (let cj = 0; cj < CHh; cj++) for (let ci = 0; ci < CW; ci++) {
    const k = cj * CW + ci;
    if (!(nearE[k] || (cj > 0 && nearE[k - CW]) || (cj + 1 < CHh && nearE[k + CW]))) continue;
    const own = east[cj * CW + ci] === 1;
    for (let j = cj * CG; j < (cj + 1) * CG && j < SH; j++) for (let i = ci * CG; i < (ci + 1) * CG && i < SW; i++) {
      // (Kangaroo Point's land itself: cut, never open; the open river: never open)
      if (own) { const c = surf[j * SW + i]; if (c !== 7 && (c !== 1 || !RBm || !RBm.maskAt(X0 + i + 0.5, Z0 + j + 0.5)) && !(painted && painted.has(j * SW + i))) continue; }
      trySeed(i, j); kpScanned.push(j * SW + i);
    }
  }
  // the motorway landings next to Kangaroo Point (src/osm/data.js LANDING, W._landing: cut with it, map faults f0026 /
  // f0027) may lie on the west side of the split line: seed round them too
  if (W._landing) for (const k of W._landing.cells) {
    const i = k % SW, j = (k - i) / SW;
    for (let m = 0; m < 4; m++) {
      const a = i + DI4[m], b = j + DJ4[m];
      if (a < 0 || b < 0 || a >= SW || b >= SH) continue;
      trySeed(a, b); kpScanned.push(b * SW + a);
    }
  }
  lap('kp');
  // ---- distance (bucket queue, nearest-seed propagation through open cells)
  let dq = new Uint8Array(N);
  const sdx = new Int8Array(N), sdz = new Int8Array(N), vis = [];   // offset from a cell to its nearest seed; cells reached
  const nb = Math.ceil(B.cap * Q) + 3, buckets = Array.from({ length: nb }, () => []);
  const q0 = 1 + Math.round(0.5 * Q);
  for (const k of seeds) { dq[k] = q0; buckets[q0].push(k); }
  const DI8 = [1, -1, 0, 0, 1, 1, -1, -1], DJ8 = [0, 0, 1, -1, 1, -1, 1, -1];
  let visited = 0;
  const pq = new Uint8Array(N);        // the distance a cell was last spread from (nearest-seed spreading isn't monotone:
  for (let q = 0; q < nb; q++) {       //  an improvement below the current bucket is spread straight away, in this one)
    const bk = buckets[q];
    for (let u = 0; u < bk.length; u++) {
      const k = bk[u];
      if (dq[k] > q || pq[k] === dq[k]) continue;
      if (!pq[k]) { visited++; vis.push(k); }
      pq[k] = dq[k];
      const i = k % SW, j = (k - i) / SW, si = i + sdx[k], sj = j + sdz[k];
      for (let m = 0; m < 8; m++) {
        const a = i + DI8[m], b = j + DJ8[m];
        if (!openCell(a, b)) continue;
        const kk = b * SW + a, d = Math.sqrt((a - si) * (a - si) + (b - sj) * (b - sj)) + 0.5;
        if (d > B.cap) continue;
        const nq = 1 + Math.round(d * Q);
        if (dq[kk] && dq[kk] <= nq) continue;
        dq[kk] = nq; sdx[kk] = si - a; sdz[kk] = sj - b; (nq > q ? buckets[nq] : bk).push(kk);
      }
    }
    buckets[q] = null;
  }
  lap('dist');
  // what the plan was made on (refresh(): src/osm/decks.js opens roof cells and paints flat decks afterwards): the cells
  // reached and every cell next to them, the play box's border, and the cells scanned round Kangaroo Point's land
  let bandIdx, bandCode;
  {
    const mark = seedMark; mark.fill(0);
    const list = [];
    const add = k => { if (!mark[k]) { mark[k] = 1; list.push(k); } };
    for (const k of vis) {
      const i = k % SW, j = (k - i) / SW;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < SW && b < SH) add(b * SW + a); }
    }
    for (const { i0, j0, i1, j1 } of boxEdges) {
      for (let i = i0; i <= i1; i++) { add(j0 * SW + i); add(j1 * SW + i); }
      for (let j = j0; j <= j1; j++) { add(j * SW + i0); add(j * SW + i1); }
    }
    for (const k of kpScanned) add(k);
    bandIdx = Int32Array.from(list); bandCode = new Uint8Array(list.length);
    for (let n = 0; n < list.length; n++) bandCode[n] = surf[list[n]];
  }
  const qIn = 1 + Math.round(B.inset * Q), qShut = 1 + Math.round(B.shut * Q), qCar = 1 + Math.round((B.inset + B.carGap) * Q);
  const cellOf = (x, z) => { const i = Math.floor(x) - X0, j = Math.floor(z) - Z0; return i >= 0 && j >= 0 && i < SW && j < SH ? j * SW + i : -1; };
  // (the distance field's value at a cell: the whole raster while planning, its pages after: see the end of the plan)
  let qCell = (i, j) => dq[j * SW + i];
  const qAt = (x, z) => { const i = Math.floor(x) - X0, j = Math.floor(z) - Z0; return i >= 0 && j >= 0 && i < SW && j < SH ? qCell(i, j) : 0; };
  const distAt = (x, z) => { const q = qAt(x, z); return q ? (q - 1) / Q : Infinity; };
  const closed = (x, z) => { const q = qAt(x, z); return q !== 0 && q < qIn; };
  const shut = (x, z) => { const q = qAt(x, z); return q !== 0 && q < qShut; };
  /** lanes end here: in front of the fence, behind it, off the play box or on Kangaroo Point's land */
  const carClosed = (x, z) => {
    if (!W.inPlay(x, z) || cutAt(x, z)) return true;
    const q = qAt(x, z); return q !== 0 && q < qCar;
  };
  /** too near the fence for a car turning round (roadnet.js turnOk) */
  const qTurn = 1 + Math.round((B.inset + B.uTurnClear) * Q);
  const turnClosed = (x, z) => {
    if (!W.inPlay(x, z) || cutAt(x, z)) return true;
    const q = qAt(x, z); return q !== 0 && q < qTurn;
  };

  // ---- the fence line: unit cell edges between a strip cell (< INSET) and an open cell further in
  const VW = SW + 1, vAdj = new Map(), segs = [];
  const addSeg = (va, vb, nx, nz) => {           // (nx, nz): from the strip cell to the cell further in
    const e = segs.length; segs.push([va, vb, 0, nx, nz]);
    for (const v of [va, vb]) { let a = vAdj.get(v); if (!a) vAdj.set(v, a = []); a.push(e); }
  };
  const inner = (i, j) => { if (!openCell(i, j)) return false; const q = dq[j * SW + i]; return q === 0 || q >= qIn; };
  for (const k of vis) {
    const q = dq[k]; if (q >= qIn) continue;
    const i = k % SW, j = (k - i) / SW;
    if (inner(i + 1, j)) addSeg(j * VW + i + 1, (j + 1) * VW + i + 1, 1, 0);
    if (inner(i - 1, j)) addSeg(j * VW + i, (j + 1) * VW + i, -1, 0);
    if (inner(i, j + 1)) addSeg((j + 1) * VW + i, (j + 1) * VW + i + 1, 0, 1);
    if (inner(i, j - 1)) addSeg(j * VW + i, j * VW + i + 1, 0, -1);
  }
  const vxz = v => { const i = v % VW, j = (v - i) / VW; return [X0 + i, Z0 + j]; };
  const chains = [];
  const walkFrom = (v0, e0) => {
    const vs = [v0], ns = []; let v = v0, e = e0;
    vs.ns = ns;
    while (e >= 0 && !segs[e][2]) {
      segs[e][2] = 1;
      const w = segs[e][0] === v ? segs[e][1] : segs[e][0];
      vs.push(w); ns.push(segs[e][3], segs[e][4]); v = w;
      const a = vAdj.get(v); e = -1;
      if (a.length > 2) break;                   // (a junction: the chain stops; the other edges start their own)
      for (const f of a) if (!segs[f][2]) { e = f; break; }
    }
    return vs;
  };
  for (const [v, a] of vAdj) if (a.length !== 2) for (const e of a) if (!segs[e][2]) chains.push(walkFrom(v, e));
  for (let e = 0; e < segs.length; e++) if (!segs[e][2]) chains.push(walkFrom(segs[e][0], e));    // closed loops
  lap('trace');
  // ---- simplify, run into the walls at the ends
  const runs = [];
  const wet = (x, z) => { const c = W.surfaceAt(x, z); return c === 1 || c === 10; };
  for (const ch of chains) {
    const all = ch.map(vxz), keep = simplifyIdx(all, B.simplify);
    if (keep.length < 2) continue;
    let pts = keep.map(i => all[i]);
    // each piece's way into play: the sum of its unit cell edges' (strip -> further in) directions
    let nrm = [];
    for (let k = 1; k < keep.length; k++) {
      let sx = 0, sz = 0; for (let m = keep[k - 1]; m < keep[k]; m++) { sx += ch.ns[2 * m]; sz += ch.ns[2 * m + 1]; }
      nrm.push([sx, sz]);
    }
    const loop = ch.length > 2 && ch[0] === ch[ch.length - 1];
    if (!loop) {
      // on into the wall it meets (only a little over the water: a panel doesn't stand out over the river)
      const ext = (p, q) => {
        const L = hyp(p[0] - q[0], p[1] - q[1]) || 1, ux = (p[0] - q[0]) / L, uz = (p[1] - q[1]) / L;
        const e = wet(p[0] + ux * 0.6, p[1] + uz * 0.6) ? 0.25 : B.endExt;
        return [p[0] + ux * e, p[1] + uz * e];
      };
      pts = [ext(pts[0], pts[1]), ...pts, ext(pts[pts.length - 1], pts[pts.length - 2])];
      nrm = [nrm[0], ...nrm, nrm[nrm.length - 1]];
    }
    let len = 0; for (let k = 1; k < pts.length; k++) len += hyp(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    runs.push({ i: runs.length, pts, nrm, len, loop });
  }
  // ---- panels: each straight piece split into equal panels no wider than PANEL; (nx, nz) points into play
  const panels = [];
  for (const R of runs) {
    for (let k = 1; k < R.pts.length; k++) {
      const a = R.pts[k - 1], b = R.pts[k], L = hyp(b[0] - a[0], b[1] - a[1]);
      if (L < 1e-3) continue;
      const n = Math.max(1, Math.ceil(L / B.panel - 1e-6)), ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
      // into play: the side the piece's cell edges face (strip -> further in)
      const sn = R.nrm[k - 1], side = -uz * sn[0] + ux * sn[1];
      const nx = side >= 0 ? -uz : uz, nz = side >= 0 ? ux : -ux;
      for (let p = 0; p < n; p++) {
        const x0 = a[0] + (b[0] - a[0]) * p / n, z0 = a[1] + (b[1] - a[1]) * p / n, x1 = a[0] + (b[0] - a[0]) * (p + 1) / n, z1 = a[1] + (b[1] - a[1]) * (p + 1) / n;
        // across a carriageway (a road closure): road behind the panel and under it or in front of it (a street running
        // along the fence, the fence on its kerb, is not closed: no barriers on it)
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        const road = W.isRoad(mx - nx * 1.5, mz - nz * 1.5) && (W.isRoad(mx, mz) || W.isRoad(mx + nx * 1.5, mz + nz * 1.5));
        panels.push({ x0, z0, x1, z1, run: R.i, road, nx, nz, last: p === n - 1 && k === R.pts.length - 1 });
      }
    }
  }
  lap('panels');
  // ---- the ways that leave play at street level, and whether a fence line crosses them first
  const FG = new Map(), FC = 16;
  const fkey = (cx, cz) => cx * 100003 + cz;
  for (const R of runs) for (let k = 1; k < R.pts.length; k++) {
    const a = R.pts[k - 1], b = R.pts[k];
    for (let cx = Math.floor(Math.min(a[0], b[0]) / FC); cx <= Math.floor(Math.max(a[0], b[0]) / FC); cx++)
      for (let cz = Math.floor(Math.min(a[1], b[1]) / FC); cz <= Math.floor(Math.max(a[1], b[1]) / FC); cz++) {
        const kk = fkey(cx, cz); let l = FG.get(kk); if (!l) FG.set(kk, l = []); l.push([a, b]);
      }
  }
  const fenceCrosses = (ax, az, bx, bz) => {
    const seen = new Set();
    for (let cx = Math.floor(Math.min(ax, bx) / FC); cx <= Math.floor(Math.max(ax, bx) / FC); cx++)
      for (let cz = Math.floor(Math.min(az, bz) / FC); cz <= Math.floor(Math.max(az, bz) / FC); cz++)
        for (const sg of FG.get(fkey(cx, cz)) || []) { if (seen.has(sg)) continue; seen.add(sg); if (segCross(ax, az, bx, bz, sg[0][0], sg[0][1], sg[1][0], sg[1][1]) >= 0) return true; }
    return false;
  };
  // (on demand - tests and the report: it walks every way at 0.5 m)
  let crossings = null;
  const crossingsOf = () => {
  if (crossings) return crossings;
  crossings = [];
  const inside = (x, z) => W.inPlay(x, z) && !cutAt(x, z);
  const STREET = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
    'residential', 'unclassified', 'service', 'living_street', 'busway', 'road', 'pedestrian', 'footway', 'cycleway', 'path', 'steps', 'track']);
  for (const r of W.roads || []) {
    if (!r.pts || r.pts.length < 2 || r.area || !STREET.has(r.hw) || (r.layer || 0) < 0) continue;
    // (elevated car bridges are decks: deckClosuresOf)
    if (r.bridge && r.layer >= 1 && !/footway|cycleway|path|pedestrian|steps/.test(r.hw) && !(W.riverBridges && W.riverBridges.isBridgeRoad && W.riverBridges.isBridgeRoad(r))) continue;
    // walk it at 0.5 m; a crossing = from open ground further in than the fence to the outside
    let lastIn = null, run = [];
    const pts = r.pts;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k], L = hyp(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 0.5));
      for (let u = k === 1 ? 0 : 1; u <= n; u++) {
        const x = a[0] + (b[0] - a[0]) * u / n, z = a[1] + (b[1] - a[1]) * u / n;
        if (inside(x, z)) {
          const kk = cellOf(x, z), op = kk >= 0 && W.walkable(x, z) && W.inPlay(Math.floor(x) + 0.5, Math.floor(z) + 0.5), qq = qAt(x, z);   // (as the open cells)
          if (op && (qq === 0 || qq >= qIn)) { lastIn = [x, z]; run = [[x, z]]; }
          else if (lastIn) run.push([x, z]);
        } else if (lastIn) {
          run.push([x, z]);
          let cov = false;
          for (let m = 1; m < run.length && !cov; m++) cov = fenceCrosses(run[m - 1][0], run[m - 1][1], run[m][0], run[m][1]);
          crossings.push({ id: r.id, hw: r.hw, name: r.name || '', x: +x.toFixed(1), z: +z.toFixed(1), covered: cov });
          lastIn = null; run = [];
        }
      }
    }
  }
  return crossings;
  };
  oc = null; seedMark = null; vAdj.clear(); segs.length = 0;          // (the planning rasters and the tracer's lists go)
  // The distance field holds values only in a band along the fence, but a whole raster of it was 7.6 MB in every online room and on
  // every phone (one byte a metre of map, the second biggest thing a room held). What stays is its 16 x 16 pages with something on them.
  const PW = (SW + 15) >> 4, PH = (SH + 15) >> 4, pageOf = new Int32Array(PW * PH).fill(-1);
  let nPages = 0;
  for (let j = 0, k = 0; j < SH; j++) for (let i = 0; i < SW; i++, k++) if (dq[k] !== 0 && pageOf[(j >> 4) * PW + (i >> 4)] < 0) pageOf[(j >> 4) * PW + (i >> 4)] = nPages++;
  const pages = new Uint8Array(nPages << 8);
  for (let j = 0, k = 0; j < SH; j++) for (let i = 0; i < SW; i++, k++) if (dq[k] !== 0) pages[(pageOf[(j >> 4) * PW + (i >> 4)] << 8) + ((j & 15) << 4) + (i & 15)] = dq[k];
  dq = null;
  qCell = (i, j) => { const p = pageOf[(j >> 4) * PW + (i >> 4)]; return p < 0 ? 0 : pages[(p << 8) + ((j & 15) << 4) + (i & 15)]; };
  let fenceLen = 0; for (const R of runs) fenceLen += R.len;
  const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const P = {
    B, distAt, closed, shut, carClosed, turnClosed, runs, panels, crossingsOf, fenceCrosses, seeds: seeds.length, visited,
    stats: { seeds: seeds.length, cells: visited, runs: runs.length, panels: panels.length, roadPanels: panels.filter(p => p.road).length,
      fenceLen: +fenceLen.toFixed(1), ms: +ms.toFixed(1), t: T, painted: painted ? painted.size : 0 },
    /**
     * src/osm/ground.js, once it knows the flat road decks: src/osm/decks.js paints their rings over the river / void as
     * road (Coronation Drive's deck at the west edge ...). Where such a deck reaches the edge of play the plan is made
     * again with those cells open, in place (the same object: data.js and the road network ask it). -> true if re-planned
     */
    withDecks(rings) {
      const cells = paintedCells(W, rings);
      if (!cells.size) return false;
      let near = false;
      for (const k of cells) {
        const i = k % SW, j = (k - i) / SW, x = X0 + i + 0.5, z = Z0 + j + 0.5;
        const M = B.cap + 2; if (!W.inPlay(x - M, z) || !W.inPlay(x + M, z) || !W.inPlay(x, z - M) || !W.inPlay(x, z + M) || W.side(x, z) === 3) { near = true; break; }
        const ci = Math.floor(i / CG), cj = Math.floor(j / CG);
        for (let dj = -4; dj <= 4 && !near; dj++) for (let di = -4; di <= 4 && !near; di++) { const a = ci + di, b = cj + dj; if (a >= 0 && b >= 0 && a < CW && b < CHh && east[b * CW + a]) near = true; }
        if (near) break;
      }
      if (!near) return false;
      W._deckClosures = null;
      Object.assign(host, planBoundary(W, { ...o, host, painted: cells }));
      return true;
    },
    /** src/osm/index.js after the decks: if any cell the plan was made on has changed (a roof opened as footpath, a flat
     *  deck painted as road) it is made again, in place. -> true if re-planned */
    refresh() {
      let changed = 0;
      for (let n = 0; n < bandIdx.length; n++) if (surf[bandIdx[n]] !== bandCode[n]) changed++;
      if (!changed) return false;
      W._deckClosures = null;
      Object.assign(host, planBoundary(W, { ...o, host, painted: null }));
      host.stats.refreshed = changed;
      return true;
    },
  };
  const host = o.host || P;     // (a plan made again is copied into the first one, the object everyone holds: W.boundary. A second re-plan - withDecks, then refresh - must land there too)
  return P;
}
/** The raster cells src/osm/decks.js paints as road under the flat deck rings (its scanline: cell centres inside a ring,
 *  where the raster says void or river). -> Set of cell indices */
export function paintedCells(W, rings) {
  const S = W.meta.surface, surf = W.surf, out = new Set(), xs = [];
  for (const ring of rings || []) {
    if (!ring || ring.length < 3) continue;
    let z0 = Infinity, z1 = -Infinity;
    for (const p of ring) { if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
    const j0 = Math.max(0, Math.floor(z0 - S.z0)), j1 = Math.min(S.h - 1, Math.ceil(z1 - S.z0));
    for (let j = j0; j <= j1; j++) {
      const z = S.z0 + j + 0.5;
      xs.length = 0;
      for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
        const A = ring[a], Bp = ring[b];
        if ((A[1] > z) !== (Bp[1] > z)) xs.push(A[0] + (Bp[0] - A[0]) * (z - A[1]) / (Bp[1] - A[1]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil(xs[k] - S.x0 - 0.5)), i1 = Math.min(S.w - 1, Math.floor(xs[k + 1] - S.x0 - 0.5));
        for (let i = i0; i <= i1; i++) { const c = j * S.w + i; if (surf[c] <= 1) out.add(c); }
      }
    }
  }
  return out;
}
function dedupe(p) {
  const out = [];
  for (const q of p) { const l = out[out.length - 1]; if (!l || hyp(l[0] - q[0], l[1] - q[1]) > 1e-6) out.push(q); }
  return out;
}

/**
 * The elevated decks (ground.js G.elevated heights per point) that leave play: off the play box, or landing (lower than
 * deckLow) on ground that isn't play. One closure per change from in to out, INSET back along the deck on the play side.
 * -> [{ road, s (along road.pts), x, z, y (deck surface), dx, dz (the way's direction there), half (deck half width) }]
 */
export function deckClosuresOf(W, G) {
  if (W._deckClosures) return W._deckClosures;
  const out = [];
  const E = G && G.elevated;
  if (!E) return (W._deckClosures = out);
  const cutAt = W._cutAt || (() => false);
  const elevRoads = W.roads.filter(r => E.get(r.id) && r.pts && r.pts.length > 1);
  const distToWay = (r, x, z) => {
    let m = Infinity;
    for (let k = 1; k < r.pts.length; k++) {
      const a = r.pts[k - 1], b = r.pts[k], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9;
      let t = ((x - a[0]) * dx + (z - a[1]) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = hyp(a[0] + dx * t - x, a[1] + dz * t - z); if (d < m) m = d;
    }
    return m;
  };
  const elevNear = (x, z, R) => elevRoads.filter(r => distToWay(r, x, z) < R);
  for (const r of W.roads) {
    const h = E.get(r.id);
    if (!h || !r.pts || r.pts.length < 2) continue;
    const cum = [0]; for (let k = 1; k < r.pts.length; k++) cum.push(cum[k - 1] + hyp(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][1] - r.pts[k - 1][1]));
    const L = cum[cum.length - 1];
    const at = s => {
      let k = 1; while (k < cum.length - 1 && cum[k] < s) k++;
      const a = r.pts[k - 1], b = r.pts[k], l = (cum[k] - cum[k - 1]) || 1, t = Math.max(0, Math.min(1, (s - cum[k - 1]) / l));
      return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, y: h[k - 1] + (h[k] - h[k - 1]) * t, dx: (b[0] - a[0]) / l, dz: (b[1] - a[1]) / l };
    };
    const isOut = p => !W.inPlay(p.x, p.z) || (p.y < BOUNDARY.deckLow && cutAt(p.x, p.z));
    const step = 0.5, ns = Math.floor(L / step) + 1, raw = new Uint8Array(ns), st = new Uint8Array(ns), DIL = 16;
    for (let k = 0; k < ns; k++) raw[k] = isOut(at(Math.min(k * step, L))) ? 1 : 0;
    // (out, grown by 8 m each way: where the landing flickers in and out of the cut land it is one closure)
    for (let k = 0; k < ns; k++) if (raw[k]) for (let m = Math.max(0, k - DIL); m <= Math.min(ns - 1, k + DIL); m++) st[m] = 1;
    let prev = !!st[0];
    for (let k = 1; k < ns; k++) {
      const s = k * step, cur = !!st[k];
      if (cur !== prev) {
        // in -> out at s: the fence INSET back (towards smaller s); out -> in: INSET on (larger s)
        const sf = cur ? Math.max(0.3, s - BOUNDARY.inset) : Math.min(L - 0.3, s + BOUNDARY.inset);
        const p = at(sf), half = (r.w || 7) / 2 + 0.7;
        // across its own deck only: where another deck runs alongside (the Captain Cook Bridge's two carriageways side by
        // side, the median the Kangaroo Point line), stop at the middle between them - the other may stay open
        const reach = sgn => {
          const ax = -p.dz * sgn, az = p.dx * sgn;
          for (let v = 0.5; v <= half; v += 0.25) {
            const x = p.x + ax * v, z = p.z + az * v;
            for (const o2 of others) if (o2 !== r && distToWay(o2, x, z) < v) return Math.max(0.5, v - 0.3);
          }
          return half;
        };
        const others = elevNear(p.x, p.z, half + 25);
        out.push({ road: r, id: r.id, name: r.name || '', s: sf, x: p.x, z: p.z, y: p.y + 0.03, dx: p.dx, dz: p.dz, half, left: reach(1), right: reach(-1), inSign: cur ? -1 : 1 });
        prev = cur;
      }
    }
  }
  return (W._deckClosures = out);
}

// ------------------------------------------------------------------ cutting ways at the fence (src/osm/roadnet.js)
/** The pieces of way r over the arc-length intervals [[s0, s1]...] (in its pts order): copies with the cut ends on new
 *  node ids (dead ends - the lane graph turns cars round there, or leaves the lane out of the network), the original's
 *  node ids where a piece keeps an original vertex. heights (optional, per point) are carried as copy._h. */
export function wayPieces(r, intervals, heights = null) {
  const pts = r.pts, n = pts.length, cum = [0];
  for (let k = 1; k < n; k++) cum.push(cum[k - 1] + hyp(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const L = cum[n - 1], out = [];
  const at = s => {
    let k = 1; while (k < n - 1 && cum[k] < s) k++;
    const l = (cum[k] - cum[k - 1]) || 1, t = Math.max(0, Math.min(1, (s - cum[k - 1]) / l));
    return { p: [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t], h: heights ? heights[k - 1] + (heights[k] - heights[k - 1]) * t : 0 };
  };
  let m = 0;
  for (const [s0, s1] of intervals) {
    const a = Math.max(0, s0), b = Math.min(L, s1);
    if (b - a < 0.5) continue;
    const P = [], ids = [], H = [];
    const push = (p, id, h) => { const l = P[P.length - 1]; if (l && hyp(l[0] - p[0], l[1] - p[1]) < 0.05) return; P.push(p); ids.push(id); H.push(h); };
    if (a <= 1e-6) push(pts[0], r.nodes[0], heights ? heights[0] : 0);
    else { const q = at(a); push(q.p, 'bnd:' + r.id + ':' + (m++), q.h); }
    for (let k = 1; k < n - 1; k++) if (cum[k] > a + 0.05 && cum[k] < b - 0.05) push(pts[k], r.nodes[k], heights ? heights[k] : 0);
    if (b >= L - 1e-6) push(pts[n - 1], r.nodes[n - 1], heights ? heights[n - 1] : 0);
    else { const q = at(b); push(q.p, 'bnd:' + r.id + ':' + (m++), q.h); }
    if (P.length < 2) continue;
    const c = { ...r, pts: P, nodes: ids };
    delete c._cum;
    if (heights) c._h = H;
    out.push(c);
  }
  return out;
}
/** The open intervals of way r: sampled every `step` m, closed(x, z) samples cut it (null: r is open end to end); with
 *  half > 0 the points that far to either side count too (the outer lanes of a wide street). */
export function openIntervals(r, closed, step = 1, half = 0) {
  const pts = r.pts, iv = [];
  let s = 0, start = -1, lastOpen = -1, any = false;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], L = hyp(b[0] - a[0], b[1] - a[1]), nn = Math.max(1, Math.ceil(L / step));
    for (let u = k === 1 ? 0 : 1; u <= nn; u++) {
      const x = a[0] + (b[0] - a[0]) * u / nn, z = a[1] + (b[1] - a[1]) * u / nn, ss = s + L * u / nn;
      const px = L > 0 ? -(b[1] - a[1]) / L * half : 0, pz = L > 0 ? (b[0] - a[0]) / L * half : 0;
      if (closed(x, z) || (half > 0 && (closed(x + px, z + pz) || closed(x - px, z - pz)))) { any = true; if (start >= 0) { iv.push([start, lastOpen]); start = -1; } }
      else { if (start < 0) start = ss; lastOpen = ss; }
    }
    s += L;
  }
  if (!any) return null;
  if (start >= 0) iv.push([start, lastOpen]);
  return iv;
}
/** Street-level car ways cut where W.boundary.carClosed: -> { ways, orig: copy -> original, cut: ways cut } */
export function clipStreetWays(W, ways) {
  const B = W && W.boundary;
  if (!B) return { ways, orig: new Map(), cut: 0 };
  const out = [], orig = new Map(); let cut = 0;
  for (const r of ways) {
    const iv = openIntervals(r, B.carClosed, 1);
    if (!iv) { out.push(r); continue; }
    cut++;
    for (const c of wayPieces(r, iv)) { orig.set(c, r); out.push(c); }
  }
  return { ways: out, orig, cut };
}
/** Elevated ways (the visual flows) cut a few metres before their deck closures. heightsOf(r) -> per-point heights. */
export function clipDeckWays(W, G, ways, heightsOf, gap = 3) {
  const D = deckClosuresOf(W, G), by = new Map();
  for (const d of D) { let l = by.get(d.road); if (!l) by.set(d.road, l = []); l.push(d); }
  const out = [], orig = new Map(); let cut = 0;
  for (const r of ways) {
    const l = by.get(r);
    if (!l) { out.push(r); continue; }
    // the kept part: on the play side of every closure on it
    let lo = 0, hi = Infinity;
    for (const d of l) { if (d.inSign < 0) hi = Math.min(hi, d.s - gap); else lo = Math.max(lo, d.s + gap); }
    cut++;
    if (hi - lo < 5) continue;
    for (const c of wayPieces(r, [[lo, hi]], heightsOf(r))) { orig.set(c, r); out.push(c); }
  }
  return { ways: out, orig, cut };
}
