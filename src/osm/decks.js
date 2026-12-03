// Drivable bridges and elevated roads (owner: veh).
//
//   import { buildDecks } from './decks.js';
//   const DK = buildDecks(W, G, col);        // after buildGround(); registers colliders in col, paints the raster
//
// ground.js draws two kinds of car bridge:
//   - flat decks at y 0 (Victoria Bridge busway, William Jolly / Grey St ...). The world raster (tools/build_world.py)
//     only paints ground-level roads, so over the river these decks were "water" and walkable() stopped every car at
//     the first metre of deck. The rendered deck rings are painted into the raster as road where it said river / void,
//     and the fascia walls, walkway railings and bus-deck dividers along them become colliders.
//   - elevated decks (Riverside Expressway 9 m, Pacific Motorway / Captain Cook Bridge, their ramps) with graded
//     heights. They were scenery only: cars stayed on the street under them. Here every deck segment becomes a
//     surface the height query below can stand a vehicle on, plus colliders: barriers (o.bar = their way: they hold in
//     the vehicles on that deck; left out where another deck joins alongside), the solid underside of low ramps (a
//     street collider), dead-end abutments and the pier columns.
//
// DK.support(x, z, yRef, groundY, road) -> the height of the surface a mover at base height yRef stands on at (x, z):
//   the deck it is on (road) while that deck is under it, else the highest deck (or the ground) no more than STEP_UP
//   above yRef and no more than STEP_DOWN below it; NaN when there is none (the edge of a deck: the caller treats that
//   as a wall, so nothing ever falls off). DK.hit = the deck segment that won (-1 = the ground). Allocation-free.
// Deck heights follow roadnet.js deckAt() exactly (projection onto the way's centreline, linear between its nodes,
// + 0.03), so the player's car and the visual flow traffic (osm/traffic.js) ride the same surface.
// Low decks the height model draws across a street (o.upper) don't block that street's traffic (see below).

import { FOOT_Y, CAR_TYPES } from './data.js';
import { VELO_RAMP, veloSideY, veloDeckY } from './veloramp.js';

export const STEP_UP = 0.5;        // m a vehicle may climb in one step (ramp foot, kerb)
export const STEP_DOWN = 1.0;      // m it may drop in one step; more than that is the edge of a deck
const BAR = 0.9;                   // deck barrier height (ground.js buildElevated)
const EDGE = 0.9;                  // deck ribbon = carriageway + 0.9 m each side (barrier + fascia)
const BAR_W = 0.35;                // barrier thickness
const CELL = 20;

const soffit = h => (h <= 2.2 ? 0 : Math.min(h - 1.0, (h - 2.2) * 2.2));   // same as ground.js buildElevated

// (as ground.js) the offset of a deck's outline, mitred at its ends with the one deck that carries straight on there (if any): two
// ways' barriers meeting at an angle at a node met with a wedge-shaped gap, both ends square-cut (map fault f0047)
function carryOn(r, i, at) {
  const id = r.nodes && r.nodes[i], on = id != null ? at.get(id) : null;
  if (!on || on.length !== 2) return null;
  const q = on[0] === r ? on[1] : on[0], qn = q.nodes, qi = qn ? qn.indexOf(id) : -1;
  if (qi === 0 && q.pts.length > 1) return q.pts[1];
  if (qn && qi === qn.length - 1 && q.pts.length > 1) return q.pts[q.pts.length - 2];
  return null;
}
function offsetDeck(r, off, at) {
  const pts = r.pts, n = pts.length, a = carryOn(r, 0, at), b = carryOn(r, n - 1, at);
  if (!a && !b) return offsetLine(pts, off);
  const o = offsetLine([...(a ? [a] : []), ...pts, ...(b ? [b] : [])], off);
  return a ? o.slice(2, 2 + 2 * n) : o.slice(0, 2 * n);
}
// mitred offset of a polyline (+ = left of travel), same construction as ground.js offsetLine
function offsetLine(pts, off) {
  const n = pts.length, o = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    let dxa = 0, dza = 0, dxb = 0, dzb = 0;
    if (i > 0) { dxa = pts[i][0] - pts[i - 1][0]; dza = pts[i][1] - pts[i - 1][1]; const l = Math.hypot(dxa, dza) || 1; dxa /= l; dza /= l; }
    if (i < n - 1) { dxb = pts[i + 1][0] - pts[i][0]; dzb = pts[i + 1][1] - pts[i][1]; const l = Math.hypot(dxb, dzb) || 1; dxb /= l; dzb /= l; }
    if (i === 0) { dxa = dxb; dza = dzb; }
    if (i === n - 1) { dxb = dxa; dzb = dza; }
    let nx = dza + dzb, nz = -dxa - dxb;
    const l = Math.hypot(nx, nz);
    if (l < 1e-9) { nx = dzb; nz = -dxb; } else { nx /= l; nz /= l; }
    const s = off / Math.max(0.4, nx * dzb - nz * dxb);
    o[2 * i] = pts[i][0] + nx * s; o[2 * i + 1] = pts[i][1] + nz * s;
  }
  return o;
}

/**
 * @param W world (data.js), @param G buildGround() result (elevated, deckInfo), @param col Collision (physics.js)
 * @returns DK { support, topBelow, deckAt, nSeg, stats, segRoad(i), isUpper(i), seg(i) }
 */
export function buildDecks(W, G, col) {
  const stats = { segs: 0, barriers: 0, slabs: 0, abutments: 0, piers: 0, rails: 0, paintedCells: 0 };
  const info = (G && G.deckInfo) || { flatRings: [], rails: [], piers: [], deg: new Map() };
  const [PX0, PZ0, PX1, PZ1] = W.meta.play;
  const inPlay = (x, z, m = 60) => x > PX0 - m && x < PX1 + m && z > PZ0 - m && z < PZ1 + m;

  // ---------------------------------------------------------------- 1. flat decks: drivable raster
  const S = W.meta.surface, surf = W.surf;
  if (surf && S) {
    const xs = [];
    for (const ring of info.flatRings || []) {
      if (!ring || ring.length < 3) continue;
      let z0 = Infinity, z1 = -Infinity;
      for (const p of ring) { if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
      const j0 = Math.max(0, Math.floor(z0 - S.z0)), j1 = Math.min(S.h - 1, Math.ceil(z1 - S.z0));
      for (let j = j0; j <= j1; j++) {
        const z = S.z0 + j + 0.5;
        xs.length = 0;
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
          const A = ring[a], B = ring[b];
          if ((A[1] > z) !== (B[1] > z)) xs.push(A[0] + (B[0] - A[0]) * (z - A[1]) / (B[1] - A[1]));
        }
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const i0 = Math.max(0, Math.ceil(xs[k] - S.x0 - 0.5)), i1 = Math.min(S.w - 1, Math.floor(xs[k + 1] - S.x0 - 0.5));
          for (let i = i0; i <= i1; i++) { const o = j * S.w + i; if (surf[o] <= 1) { surf[o] = 2; stats.paintedCells++; } }   // void / river -> road
        }
      }
    }
  }

  // ---------------------------------------------------------------- 2. elevated deck segments
  const elevRoads = G && G.elevated ? W.roads.filter(r => G.elevated.has(r.id) && r.pts && r.pts.length >= 2) : [];
  // raised overpasses (src/osm/overpass.js): only their deck segments are decks (a partly raised approach runs on as
  // the plain street), and an approach that isn't a bridge in OSM is an embankment, solid down to the ground
  const OP = G && G.overpass, isDeck = (r, i) => !OP || !OP.ways.has(r) || OP.deckSeg(r, i);
  const SOLID = new Uint8Array(Math.max(1, elevRoads.reduce((n, r) => n + r.pts.length - 1, 0)));
  const soffitOf = (s, h) => (SOLID[s] ? 0 : soffit(h));
  let nSeg = 0;
  for (const r of elevRoads) nSeg += r.pts.length - 1;
  const AX = new Float64Array(nSeg), AZ = new Float64Array(nSeg), DX = new Float64Array(nSeg), DZ = new Float64Array(nSeg);
  const IL2 = new Float64Array(nSeg), HA = new Float64Array(nSeg), HB = new Float64Array(nSeg), HALF = new Float64Array(nSeg);
  const CAP = new Uint8Array(nSeg);            // bit 0: round cap at a, bit 1: round cap at b (joints with other decks)
  const ROAD = new Array(nSeg);
  const deg = info.deg || new Map();
  const cells = new Map();
  const addCell = (k, s) => { let a = cells.get(k); if (!a) cells.set(k, a = []); a.push(s); };
  let s = 0;
  const atNodeD = new Map();                     // node id -> elevated ways through it (as ground.js buildElevated)
  for (const r of elevRoads) for (const id of r.nodes || []) { let a = atNodeD.get(id); if (!a) atNodeD.set(id, a = []); a.push(r); }
  for (const r of elevRoads) {
    const pts = r.pts, n = pts.length, hs = G.elevated.get(r.id), half = r.w / 2 + EDGE;
    const joint = i => i > 0 && i < n - 1 ? true : (deg.get(r.nodes ? r.nodes[i] : null) || 0) > 1 || (atNodeD.get(r.nodes ? r.nodes[i] : null) || []).length > 1;   // (a node mid-way along another deck: a joint too, f0085)
    for (let i = 1; i < n; i++, s++) {
      const a = pts[i - 1], b = pts[i], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      AX[s] = a[0]; AZ[s] = a[1]; DX[s] = dx; DZ[s] = dz; IL2[s] = L2 > 1e-9 ? 1 / L2 : 0;
      HA[s] = hs[i - 1] + 0.03; HB[s] = hs[i] + 0.03; HALF[s] = half; ROAD[s] = r;
      CAP[s] = (joint(i - 1) ? 1 : 0) | (joint(i) ? 2 : 0);
      SOLID[s] = OP && OP.solid(r) ? 1 : 0;
      if (!isDeck(r, i - 1)) continue;                   // not a deck: in no cell, so nothing finds it
      const x0 = Math.min(a[0], b[0]) - half, x1 = Math.max(a[0], b[0]) + half, z0 = Math.min(a[1], b[1]) - half, z1 = Math.max(a[1], b[1]) + half;
      for (let ci = Math.floor(x0 / CELL); ci <= Math.floor(x1 / CELL); ci++) for (let cj = Math.floor(z0 / CELL); cj <= Math.floor(z1 / CELL); cj++) addCell(ci * 100003 + cj, s);
    }
  }
  stats.segs = nSeg;

  // Low decks drawn across a street they should clear. The graded heights (ground.js deckHeights) put some ramps only
  // 0.5-2 m up where OSM has them bridging Ann St, North Quay, Gardens Point Rd, Lower River Tce ... Their embankment
  // and barriers are only solid for vehicles up on a deck (o.upper); street traffic keeps driving along the street.
  // Clearance needed: a bus (3.1 m) under the soffit of a car road's deck (h >= 4.5), a person under a path's (h >= 3.5).
  const upper = new Uint8Array(nSeg);
  // (every footway / path / ped bridge is drawn at street level, so they count; car bridges only when drawn flat)
  const isStreet = r => r.pts && r.pts.length >= 2 && !r.area && !G.elevated.has(r.id) && (!CAR_TYPES.has(r.hw) || !(r.bridge && r.layer >= 1) || (G.flatBridges && G.flatBridges.has(r.id)));
  // Only car streets: ground.js rampClearance now lifts the ramps over the paths they cross, and where a ramp foot still
  // can't clear one (a cycleway 14 m from the street end of the Queens Wharf ramps) its embankment stays solid, so nobody
  // rides through a wall onto a motorway ramp (map faults f0007 / f0008).
  for (const g of W.roads) {
    if (!isStreet(g) || !g.nodes || !CAR_TYPES.has(g.hw)) continue;
    const gn = g.nodes, CLEAR = 4.5;
    for (let k = 1; k < g.pts.length; k++) {
      const a = g.pts[k - 1], b = g.pts[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!inPlay(a[0], a[1], 0) && !inPlay(b[0], b[1], 0)) continue;
      for (let d = 0; d <= L; d += 1.5) {
        const x = a[0] + (b[0] - a[0]) * d / (L || 1), z = a[1] + (b[1] - a[1]) * d / (L || 1);
        const l = cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
        if (l) for (const i of l) {
          if (upper[i]) continue;
          let t = ((x - AX[i]) * DX[i] + (z - AZ[i]) * DZ[i]) * IL2[i]; t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = AX[i] + DX[i] * t - x, ez = AZ[i] + DZ[i] * t - z, h = HA[i] + (HB[i] - HA[i]) * t;
          if (h < 0.35 || h >= CLEAR || ex * ex + ez * ez > (HALF[i] + 0.5) * (HALF[i] + 0.5)) continue;   // the street's centre runs under it
          const rn = ROAD[i].nodes; let shared = false;
          if (rn) for (let q = 0; q < gn.length && !shared; q++) if (rn.includes(gn[q])) shared = true;   // its own approach road
          if (!shared) upper[i] = 1;
        }
      }
    }
  }
  for (let i = 0; i < nSeg; i++) stats.upperSegs = (stats.upperSegs || 0) + upper[i];

  // ---------------------------------------------------------------- 3. colliders (play area only: nobody drives the decks beyond it)
  // another way's deck over (x, z) at about height y (ground.js buildElevated's merge test)
  const otherDeck = (x, z, y, self) => {
    const l = cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (l) for (const i of l) {
      if (ROAD[i] === self) continue;
      let t = ((x - AX[i]) * DX[i] + (z - AZ[i]) * DZ[i]) * IL2[i]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = AX[i] + DX[i] * t - x, ez = AZ[i] + DZ[i] * t - z, hf = HALF[i] - 0.3;
      if (ex * ex + ez * ez < hf * hf && Math.abs(HA[i] + (HB[i] - HA[i]) * t - 0.03 - y + 0.03) < 1.5) return true;
    }
    return false;
  };
  s = 0;
  if (col) for (const r of elevRoads) {
    const pts = r.pts, n = pts.length, hs = G.elevated.get(r.id), half = r.w / 2 + EDGE, s0 = s;
    const joint = i => i > 0 && i < n - 1 ? true : (deg.get(r.nodes ? r.nodes[i] : null) || 0) > 1 || (atNodeD.get(r.nodes ? r.nodes[i] : null) || []).length > 1;   // (a node mid-way along another deck: a joint too, f0085)
    s += n - 1;
    const L = offsetDeck(r, half, atNodeD), R = offsetDeck(r, -half, atNodeD), Li = offsetDeck(r, half - BAR_W, atNodeD), Ri = offsetDeck(r, -(half - BAR_W), atNodeD);
    const merge = r._deckMerge;
    for (let i = 1; i < n; i++) {
      const a = i - 1, b = i, up = upper[s0 + a];
      if (!isDeck(r, a)) continue;
      if (!inPlay(pts[a][0], pts[a][1]) && !inPlay(pts[b][0], pts[b][1])) continue;
      const ya = hs[a] + 0.03, yb = hs[b] + 0.03, lo = Math.min(ya, yb), hi = Math.max(ya, yb);
      // barriers: outer face .. inner face. They hold in the vehicles on this deck (o.bar); from the street only where
      // the deck is still low (o.lowBar: the ramp feet); a ramp merging alongside passes under / through them.
      // ground.js decides merge sides per segment (at its midpoint); a long segment that a ramp joins or leaves part of
      // the way along keeps its barrier there, so the collider is split into <= 3 m pieces and the pieces over another
      // deck at about the same height are left out (the exit is drivable; the rest of the barrier still holds).
      const segL = Math.hypot(pts[b][0] - pts[a][0], pts[b][1] - pts[a][1]), np = Math.max(1, Math.ceil(segL / 3));
      const sdx = (pts[b][0] - pts[a][0]) / (segL || 1), sdz = (pts[b][1] - pts[a][1]) / (segL || 1);
      for (const side of [0, 1]) {
        if (merge && merge[2 * a + side]) continue;
        const O = side ? R : L, I = side ? Ri : Li, nx = side ? -sdz : sdz, nz = side ? sdx : -sdx;   // outward normal
        // (ground.js: a barrier drawn down the middle of the slot to the deck beside - its centre's offset out from this
        //  edge at each piece boundary, -0.175 on the edge: the collider stands where it's drawn, map faults f0076 - f0080)
        const OFF = r._barOff && r._barOff[2 * a + side];
        const P = (A, t, j) => A[2 * a + j] + (A[2 * b + j] - A[2 * a + j]) * t;
        const quadAt = (t0, t1, c0, c1) => (c0 === null ? [[P(O, t0, 0), P(O, t0, 1)], [P(O, t1, 0), P(O, t1, 1)], [P(I, t1, 0), P(I, t1, 1)], [P(I, t0, 0), P(I, t0, 1)]]
          : [[P(O, t0, 0) + nx * (c0 + BAR_W / 2), P(O, t0, 1) + nz * (c0 + BAR_W / 2)], [P(O, t1, 0) + nx * (c1 + BAR_W / 2), P(O, t1, 1) + nz * (c1 + BAR_W / 2)],
            [P(O, t1, 0) + nx * (c1 - BAR_W / 2), P(O, t1, 1) + nz * (c1 - BAR_W / 2)], [P(O, t0, 0) + nx * (c0 - BAR_W / 2), P(O, t0, 1) + nz * (c0 - BAR_W / 2)]]);
        const emit = (k0, k1) => {           // pieces k0 .. k1-1: one quad on the edge, or one per piece where the centre moves
          if (OFF) {
            for (let k = k0; k < k1; k++) {
              const o = col.addPoly(quadAt(k / np, (k + 1) / np, OFF[k], OFF[k + 1]), hi + BAR + 0.1, lo - 1.0);
              if (o) { o.deck = 1; o.bar = r; if (hi < 1.5 && !up) o.lowBar = 1; stats.barriers++; }
            }
            return;
          }
          const o = col.addPoly(quadAt(k0 / np, k1 / np, null, null), hi + BAR + 0.1, lo - 1.0);
          if (o) { o.deck = 1; o.bar = r; if (hi < 1.5 && !up) o.lowBar = 1; stats.barriers++; }
        };
        let k0 = -1;
        for (let k = 0; k <= np; k++) {
          let keep = false;
          const BK = r._barKeep && r._barKeep[2 * a + side];   // (ground.js buildElevated: the drawn barrier's pieces)
          if (k < np && BK && BK.length === np) keep = BK[k] === 1;
          else if (k < np) {
            const t = (k + 0.5) / np, cx = pts[a][0] + (pts[b][0] - pts[a][0]) * t, cz = pts[a][1] + (pts[b][1] - pts[a][1]) * t;
            keep = !otherDeck(cx + nx * (half - 1.4), cz + nz * (half - 1.4), ya + (yb - ya) * t, r);
          }
          if (keep && k0 < 0) k0 = k;
          if (!keep && k0 >= 0) { emit(k0, k); k0 = -1; }   // emit pieces k0 .. k-1
        }
      }
      // the solid part under the deck (embankment of a low ramp, slab + beams of a high one): blocks street traffic
      // (a street collider: vehicles up on a deck never meet it). In <= 4 m pieces on a ramp, so the soffit a walker or
      // a car has to clear is the one over their heads, not the lowest one along a 60 m segment. (1.5 m pieces: with 4 m
      // ones a walker was stopped up to 20 cm lower than the soffit drawn over them, the collision audit's head-bumps)
      const npS = Math.abs(hs[b] - hs[a]) > 0.1 ? Math.max(1, Math.ceil(segL / 1.5)) : 1;
      for (let k = 0; k < npS && !up; k++) {
        const t0 = k / npS, t1 = (k + 1) / npS, h0 = hs[a] + (hs[b] - hs[a]) * t0, h1 = hs[a] + (hs[b] - hs[a]) * t1;
        const top = Math.min(h0, h1) + 0.03 - 0.45, bot = Math.min(soffitOf(s0 + a, h0), soffitOf(s0 + a, h1));
        if (top <= 0.3 || top - bot <= 0.05) continue;
        // (a soffit a Metro clears - 3.4 m, the tallest thing on a street - blocks nothing: no collider. The slab under
        //  the Wickham Tce ramp over Creek St, 3.5 m up, stood as a 'wall' across the road in the F6 view, map fault f0084)
        if (bot >= 3.45) { stats.slabsClear = (stats.slabsClear || 0) + 1; continue; }
        const P = (A, t, j) => A[2 * a + j] + (A[2 * b + j] - A[2 * a + j]) * t;
        const o = col.addPoly([[P(L, t0, 0), P(L, t0, 1)], [P(L, t1, 0), P(L, t1, 1)], [P(R, t1, 0), P(R, t1, 1)], [P(R, t0, 0), P(R, t0, 1)]], top, bot);
        if (o) stats.slabs++;
      }
    }
    // dead ends in the extract: ground.js closes them with an abutment; keep cars up there from driving off
    for (const i of [0, n - 1]) {
      if (hs[i] < 1 || joint(i) || !inPlay(pts[i][0], pts[i][1])) continue;
      const j = i === 0 ? 1 : n - 2, dx = pts[i][0] - pts[j][0], dz = pts[i][1] - pts[j][1], dl = Math.hypot(dx, dz) || 1, ux = dx / dl, uz = dz / dl;
      const o = col.addPoly([[L[2 * i], L[2 * i + 1]], [R[2 * i], R[2 * i + 1]], [R[2 * i] - ux * 0.6, R[2 * i + 1] - uz * 0.6], [L[2 * i] - ux * 0.6, L[2 * i + 1] - uz * 0.6]], hs[i] + 0.03 + 1.0, -10);
      if (o) { o.deck = 1; o.bar = r; stats.abutments++; }
    }
  }
  if (col) {
    // pier columns (ground.js buildElevated records where it put them)
    for (const p of info.piers || []) {
      if (!inPlay(p[0], p[1])) continue;
      const o = col.addCircle(p[0], p[1], p[2], p[3]);
      if (o) { o.deck = 1; stats.piers++; }
    }
    // flat bridges: road-deck fascias (0.95 m, 0.35 thick), walkway railings (1.16 m), the bus-deck / walkway divider.
    // The ground partition leaves slivers (a hair-thin wedge of "river" inside a deck where two outlines meet, e.g. the
    // South Bank end of Victoria Bridge): an edge only counts where there really is river / void beyond it.
    const openBeyond = (x, z, nx, nz) => { for (const d of [0.8, 1.6]) { const c = W.surfaceAt(x + nx * d, z + nz * d); if (c !== 0 && c !== 1) return false; } return true; };
    for (const P of info.rails || []) {
      const mx = (P.x0 + P.x1) / 2, mz = (P.z0 + P.z1) / 2;
      if (!inPlay(mx, mz, 10)) continue;
      const len = Math.hypot(P.x1 - P.x0, P.z1 - P.z0);
      // (< 0.5 m: the stubs where a deck outline turns a corner were invisible posts, and a walker can't fit a gap that size)
      if (len < 0.5 || (P.kind === 'rail' ? len < 1.0 : !openBeyond(mx, mz, P.nx, P.nz))) { stats.railsSkipped = (stats.railsSkipped || 0) + 1; continue; }
      let a, b, h;                                  // offsets from the boundary line against the normal (n points to the low side)
      if (P.kind === 'road') { a = 0; b = 0.35; h = 0.95; }
      else if (P.kind === 'deck') { a = 0; b = 0.2; h = FOOT_Y + 1.16; }
      else { a = 0.15; b = 0.35; h = FOOT_Y + 1.16; }
      const nx = P.nx, nz = P.nz;
      const o = col.addPoly([[P.x0 - nx * a, P.z0 - nz * a], [P.x1 - nx * a, P.z1 - nz * a], [P.x1 - nx * b, P.z1 - nz * b], [P.x0 - nx * b, P.z0 - nz * b]], h, -1.5);
      if (o) stats.rails++;
    }
    // the river bridges' raised spans (src/osm/riverbridges.js, drawn by ground.js riverBridgeMeshes): the railings and
    // parapets along their open edges and the divider rail at a walkway's kerb, in the 2 m pieces that follow the deck up
    // and down (a swimmer or a boat under the span passes beneath them), and the piers in the river
    const RB = info.riverBridges;
    if (RB) for (const B of RB.bridges) {
      for (const e of B.edges) {
        let a, b, h;                                // offsets against the outward normal, height over the deck
        if (e.kind === 'road') { a = 0; b = 0.35; h = 0.95; }
        else if (e.kind === 'kerb') { a = -0.24; b = -0.02; h = 1.16; }
        else { a = 0; b = 0.25; h = 1.16; }
        const nx = e.nx, nz = e.nz, top = Math.max(e.y0, e.y1) + h, bot = Math.min(e.y0, e.y1) - 0.45;
        const o = col.addPoly([[e.x0 - nx * a, e.z0 - nz * a], [e.x1 - nx * a, e.z1 - nz * a], [e.x1 - nx * b, e.z1 - nz * b], [e.x0 - nx * b, e.z0 - nz * b]], top, bot);
        if (o) { o.riverBridge = 1; stats.riverRails = (stats.riverRails || 0) + 1; }
      }
      for (const P of B.piers) for (const c of P.cols) {
        const o = col.addCircle(c.x, c.z, c.r, P.top);
        if (o) { o.deck = 1; stats.riverPiers = (stats.riverPiers || 0) + 1; }
      }
    }
  }
  // ---------------------------------------------------------------- 4. roofs over walkways
  // tools/build_world.py rasterised every building outline and part as "building", open roofs included (building=roof:
  // the shade canopies all along the Goodwill Bridge) and parts floating over a walkway (min_height). buildings.js gives
  // those only corner posts / no collider, so the raster was an invisible wall: their cells that no ground-reaching
  // building collider covers become walkable again (bridge deck on a ped bridge, else footpath).
  if (surf && S && col) {
    const OPEN = new Set(['roof', 'carport']), NR = {};
    const peds = (W.pedBridges || []).filter(p => p && p[0] && p[0].length > 2).map(p => { let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (const [x, z] of p[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; } return { p, x0, z0, x1, z1 }; });
    const RS = (W.roadSurface || []).filter(p => p && p[0] && p[0].length > 2).map(p => { let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (const [x, z] of p[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; } return { p, x0, z0, x1, z1 }; });
    const onDrawnRoad = (x, z) => { for (const q of RS) if (x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1 && W.pointInPolyHoles(q.p, x, z)) return true; return false; };
    const besideRiver = (x, z) => { for (let a = -3; a <= 3; a += 3) for (let b = -3; b <= 3; b += 3) if (W.surfaceAt(x + a, z + b) === 1) return true; return false; };
    const onPedDeck = (x, z) => { for (const q of peds) if (x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1 && W.pointInPolyHoles(q.p, x, z)) return true; return false; };
    for (const b of W.buildings || []) {
      if (!b.play || !b.poly || !b.poly[0] || !(b.part ? (b.minh || 0) > 1.5 : OPEN.has(b.kind))) continue;
      const ring = b.poly[0];
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      for (const [x, z] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
      for (let j = Math.max(0, Math.floor(z0 - S.z0)); j <= Math.min(S.h - 1, Math.floor(z1 - S.z0)); j++) {
        for (let i = Math.max(0, Math.floor(x0 - S.x0)); i <= Math.min(S.w - 1, Math.floor(x1 - S.x0)); i++) {
          const o = j * S.w + i; if (surf[o] !== 6) continue;
          const x = S.x0 + i + 0.5, z = S.z0 + j + 0.5;
          if (!W.pointInRing(ring, x, z) || col.pointBlocked(x, 1.0, z)) continue;
          // (a roof out over the river - the Riverside ferry terminal's shade roof: the river under it, but for the
          //  walkway deck drawn there, src/osm/ground.js W._walkDeckRings; it was footpath on nothing drawn, F6 gap)
          if (besideRiver(x, z) && (W.water || []).some(p => W.pointInPolyHoles(p, x, z)) && !(W._walkDeckRings || []).some(r => W.pointInRing(r, x, z)) && !onPedDeck(x, z)) { surf[o] = 1; continue; }
          const rd = W.nearestRoad(x, z, 12, true, NR);                       // a bus bay / driveway under the roof stays road
          surf[o] = onPedDeck(x, z) ? 7 : rd && rd.dist < rd.half && !(rd.road.bridge && rd.road.layer >= 1) && onDrawnRoad(x, z) ? 2 : 3;   // (road only where it's drawn as road: else the paving drawn there, F6 sweep 2026-10-24)
          stats.openedCells = (stats.openedCells || 0) + 1;
        }
      }
    }
    delete W._walkDeckRings;            // (build-time only: the baked W never has it - the gameplay equality gate)
  }

  // the barrier across a wedge where a deck narrows (ground.js buildElevated, map fault f0053)
  if (col) for (const r of elevRoads) for (const w of r._barWedge || []) {
    if (!inPlay(w[0][0], w[0][1]) && !inPlay(w[1][0], w[1][1])) continue;
    const o = col.addPoly(w.slice(0, 4), w[5] + BAR + 0.1, w[4] - 1.0);
    if (o) { o.deck = 1; o.bar = r; stats.barriers++; }
  }
  // the Veloway ramp (src/osm/veloramp.js, f0056): its side walls + railings in <= 3 m pieces (each as high as its own
  // railing), and the bollards at its head. From below the ground: nothing gets in under it from the side.
  if (col && elevRoads.some(r => r.id === VELO_RAMP.way)) {
    const R = VELO_RAMP;
    for (const [z, xe, out] of [[R.ZN, R.EN[0], -1], [R.ZS, R.ES[0], 1]]) {
      const n = Math.max(1, Math.ceil((xe - R.X0) / 3)), zo = z + out * R.wall;
      for (let k = 0; k < n; k++) {
        const a = R.X0 + (xe - R.X0) * k / n, b = R.X0 + (xe - R.X0) * (k + 1) / n, top = Math.max(veloSideY(a, z), veloSideY(b, z)) + R.rail;
        const o = col.addPoly([[a, z], [b, z], [b, zo], [a, zo]], top, -1.5);
        if (o) { o.veloRamp = 1; stats.veloRamp = (stats.veloRamp || 0) + 1; }
      }
    }
    for (const [x, z] of R.bollards) { const o = col.addCircle(x, z, 0.1, veloDeckY(x, z) + 1.0); if (o) o.veloRamp = 1; }
  }
  for (const r of elevRoads) { delete r._barKeep; delete r._barWedge; delete r._barOff; }   // (ground.js's barrier pieces: used above, not gameplay data)
  const lists = new Map();
  for (const [k, a] of cells) lists.set(k, Int32Array.from(a));
  return attachDecks({ AX, AZ, DX, DZ, IL2, HA, HB, HALF, CAP, SOLID, ROAD, upper, lists, nSeg, stats, riverBridges: info.riverBridges || null });
}

/**
 * The decks' queries over their data: the one code path for the live build (buildDecks ends here) and the baked
 * gameplay data (src/stream/gamedata.js). D: the segment columns (AX AZ DX DZ IL2 HA HB HALF: Float64Array, CAP SOLID
 * upper: Uint8Array, ROAD: the way of each segment), lists (cell key -> Int32Array of segments), nSeg, stats and the
 * river bridges (src/osm/riverbridges.js, W.riverBridges).
 */
export function attachDecks(D) {
  const { AX, AZ, DX, DZ, IL2, HA, HB, HALF, CAP, SOLID, ROAD, upper, lists, nSeg, stats } = D;
  const soffitOf = (s, h) => (SOLID[s] ? 0 : soffit(h));
  const RBQ = D.riverBridges || null, _rbo = {};

  // ---------------------------------------------------------------- queries (allocation-free)
  const DK = {
    riverBridges: RBQ,                        // (src/osm/riverbridges.js: the raised river spans, for src/busjack.js)
    stats, nSeg, hit: -1,
    segRoad: i => ROAD[i] || null,
    /** Is deck segment i a low deck drawn across a street (street traffic passes it; see 'upper' above)? */
    isUpper: i => upper[i] === 1,
    /** Segment i's ends: [ax, az, bx, bz, ha, hb] (debug / audits). */
    seg: i => [AX[i], AZ[i], AX[i] + DX[i], AZ[i] + DZ[i], HA[i], HB[i]],
    /**
     * Surface height under (x, z) for a mover at base height yRef (NaN = unsupported, see header). `road`: the deck the
     * mover is on; it stays on that deck while the deck is under it (a ramp running alongside the expressway, lower,
     * until the two meet at their shared node), otherwise the highest surface within the step window wins (so a car
     * rolls onto a ramp foot rather than staying on the street under it). DK.hit = the winning segment, -1 = ground.
     */
    support(x, z, yRef, groundY, road = null) {
      // A round joint cap (past a segment's end, flat at the end height) only fills the wedge at a bend: where the next
      // piece of the same way lies under the point, that piece's own sloped surface wins. (Map fault f0069: at a crest
      // the cap of the piece before stood up to 0.3 m above the descending piece beside it - a red band, a bump.)
      let best = NaN, bs = -1, own = NaN, os = -1, any = false;
      let cBest = NaN, cbs = -1, cOwn = NaN, cos = -1;
      if (groundY <= yRef + STEP_UP && groundY >= yRef - STEP_DOWN) best = groundY;
      const l = lists.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
      if (l) for (let k = 0; k < l.length; k++) {
        const i = l[k];
        let t = ((x - AX[i]) * DX[i] + (z - AZ[i]) * DZ[i]) * IL2[i], cap = false;
        if (t < 0) { if (!(CAP[i] & 1) && t < -1e-6) continue; cap = t < -1e-6; t = 0; }
        else if (t > 1) { if (!(CAP[i] & 2) && t > 1 + 1e-6) continue; cap = t > 1 + 1e-6; t = 1; }
        const ex = AX[i] + DX[i] * t - x, ez = AZ[i] + DZ[i] * t - z, hf = HALF[i];
        if (ex * ex + ez * ez > hf * hf) continue;
        const h = HA[i] + (HB[i] - HA[i]) * t;
        if (h > yRef + STEP_UP || h < yRef - STEP_DOWN) continue;
        if (cap) {
          if (ROAD[i] === road && !(Math.abs(h - yRef) >= Math.abs(cOwn - yRef))) { cOwn = h; cos = i; }
          if (!(h <= cBest)) { cBest = h; cbs = i; }
          continue;
        }
        any = true;
        if (ROAD[i] === road && !(Math.abs(h - yRef) >= Math.abs(own - yRef))) { own = h; os = i; }
        if (!(h <= best)) { best = h; bs = i; }        // (NaN best: take it)
      }
      if (os >= 0) { DK.hit = os; return own; }
      if (cos >= 0 && !any) { DK.hit = cos; return cOwn; }
      if (cbs >= 0 && !any && !(cBest <= best)) { DK.hit = cbs; return cBest; }
      DK.hit = bs;
      return best;
    },
    /** Highest deck surface at (x, z) that is at or below yMax (-Infinity if none): the camera's floor. */
    topBelow(x, z, yMax) {
      let best = -Infinity;
      const l = lists.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
      if (l) for (let k = 0; k < l.length; k++) {
        const i = l[k];
        let t = ((x - AX[i]) * DX[i] + (z - AZ[i]) * DZ[i]) * IL2[i];
        if (t < 0 || t > 1) { if (t < -0.02 || t > 1.02) continue; t = t < 0 ? 0 : 1; }
        const ex = AX[i] + DX[i] * t - x, ez = AZ[i] + DZ[i] * t - z, hf = HALF[i];
        if (ex * ex + ez * ez > hf * hf) continue;
        const h = HA[i] + (HB[i] - HA[i]) * t;
        if (h <= yMax && h > best) best = h;
      }
      if (RBQ && RBQ.maskAt(x, z)) { const o = RBQ.locate(x, z, _rbo, true); if (o && o.top <= yMax && o.top > best) best = o.top; }
      return best;
    },
    /** Is (x, y, z) inside a deck slab (between its soffit and its surface)? For cameras. */
    inSlab(x, y, z) {
      const l = lists.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
      if (l) for (let k = 0; k < l.length; k++) {
        const i = l[k];
        let t = ((x - AX[i]) * DX[i] + (z - AZ[i]) * DZ[i]) * IL2[i];
        if (t < -0.02 || t > 1.02) continue;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = AX[i] + DX[i] * t - x, ez = AZ[i] + DZ[i] * t - z, hf = HALF[i];
        if (ex * ex + ez * ez > hf * hf) continue;
        const h = HA[i] + (HB[i] - HA[i]) * t;
        if (y < h + 0.15 && y > soffitOf(i, h - 0.03) - 0.15) return true;
      }
      return !!RBQ && RBQ.inSlab(x, y, z);       // (a river bridge's raised span)
    },
  };
  Object.defineProperty(DK, '_data', { value: D, enumerable: false });   // (decksData below; not part of the decks' own data)
  return DK;
}
/** the bake's side (src/stream/gamedata.js): the decks' data (attachDecks makes the queries; the river bridges are W's) */
export function decksData(DK) { const { riverBridges, ...D } = DK._data; return D; }
