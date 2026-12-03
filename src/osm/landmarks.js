// Landmark structures OpenStreetMap can't describe: the Story Bridge's steel cantilever trusses and concrete piers.
//   buildLandmarks(W, M, B) -> { stats }         geometry goes to the Batcher (keys bridgeSteel / pierConcrete / rock)
// Reference: Commons "Howard_Smith_Wharves_and_the_Story_Bridge_seen_from_Kangaroo_Point,_Queensland_04.jpg": dark grey
// steel through-truss, the top chord peaking over the two main piers (~74 m above the river) and sweeping down to
// mid-span and steeply to the Petrie Bight cliff; cream concrete main piers with an arched opening at the waterline.
import * as THREE from '../../vendor/three/three.module.js';
import { STORY, storyDeckY, deckYAt } from './ground.js';

class Geo {                       // one material's triangles (position / normal / uv)
  constructor() { this.P = []; this.N = []; this.U = []; }
  tri(a, b, c, n, uv = [[0, 0], [1, 0], [1, 1]]) {
    this.P.push(...a, ...b, ...c); for (let k = 0; k < 3; k++) this.N.push(n[0], n[1], n[2]);
    this.U.push(...uv[0], ...uv[1], ...uv[2]);
  }
  quad(a, b, c, d, n, us = 1, vs = 1) { this.tri(a, b, c, n, [[0, 0], [us, 0], [us, vs]]); this.tri(a, c, d, n, [[0, 0], [us, vs], [0, vs]]); }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2));
    return g;
  }
}
const V = THREE.Vector3;
// every member drawn, [x0, y0, z0, x1, y1, z1, size, builder], while buildLandmarks(..., { members: true }) runs: the
// structures audit (tools/audit_structures.mjs) checks none stands in a carriageway or through a deck
let MEMBERS = null, WHO = '';
// a square-section member from p to q (s metres across)
function beam(G, p, q, s) {
  const d = new V().subVectors(q, p), L = d.length();
  if (L < 1e-3) return;
  if (MEMBERS) MEMBERS.push([p.x, p.y, p.z, q.x, q.y, q.z, s, WHO]);
  d.divideScalar(L);
  const ref = Math.abs(d.y) > 0.95 ? new V(1, 0, 0) : new V(0, 1, 0);
  const a = new V().crossVectors(d, ref).normalize().multiplyScalar(s / 2), b = new V().crossVectors(a, d).normalize().multiplyScalar(s / 2);
  const c = (o, sa, sb) => [o.x + a.x * sa + b.x * sb, o.y + a.y * sa + b.y * sb, o.z + a.z * sa + b.z * sb];
  const faces = [[1, 1, 1, -1], [1, -1, -1, -1], [-1, -1, -1, 1], [-1, 1, 1, 1]];     // (sa0, sb0) -> (sa1, sb1) around the section
  for (const [sa0, sb0, sa1, sb1] of faces) {
    const n = new V().addScaledVector(a, (sa0 + sa1) / 2).addScaledVector(b, (sb0 + sb1) / 2).normalize();
    G.quad(c(p, sa0, sb0), c(p, sa1, sb1), c(q, sa1, sb1), c(q, sa0, sb0), [n.x, n.y, n.z], 1, L / 4);
  }
  for (const [o, sg] of [[p, -1], [q, 1]]) {
    const n = [d.x * sg, d.y * sg, d.z * sg];
    const k = [c(o, 1, 1), c(o, 1, -1), c(o, -1, -1), c(o, -1, 1)];
    if (sg > 0) G.quad(k[0], k[1], k[2], k[3], n); else G.quad(k[3], k[2], k[1], k[0], n);
  }
}
// an axis-aligned-in-plan box (centre x/z, half extents along the unit dir (dx, dz) and across it), y0..y1
function block(G, cx, cz, dx, dz, hl, hw, y0, y1, us = 4) {
  const nx = -dz, nz = dx;
  if (MEMBERS) MEMBERS.push([cx, y0, cz, cx, y1, cz, 2 * Math.max(hl, hw), WHO]);
  const P = (sl, sw, y) => [cx + dx * hl * sl + nx * hw * sw, y, cz + dz * hl * sl + nz * hw * sw];
  const sides = [[[1, -1], [1, 1], [dx, dz]], [[1, 1], [-1, 1], [nx, nz]], [[-1, 1], [-1, -1], [-dx, -dz]], [[-1, -1], [1, -1], [-nx, -nz]]];
  for (const [[a0, b0], [a1, b1], [ox, oz]] of sides) {
    const len = Math.hypot((a1 - a0) * hl * 1, (b1 - b0) * hw * 1) || 1;
    G.quad(P(a0, b0, y0), P(a1, b1, y0), P(a1, b1, y1), P(a0, b0, y1), [ox, 0, oz], len / us, (y1 - y0) / us);
  }
  G.quad(P(-1, -1, y1), P(-1, 1, y1), P(1, 1, y1), P(1, -1, y1), [0, 1, 0], hl * 2 / us, hw * 2 / us);
}

function storyBridge(G, S, R, stats) {
  // centreline of the two carriageways, north end -> south end of the steel
  const n0 = new V(1200, 0, STORY.zN), n1 = new V(1211.5, 0, STORY.zS);
  const axis = new V().subVectors(n1, n0); const L = axis.length(); axis.divideScalar(L);
  const side = new V(-axis.z, 0, axis.x);                 // across the deck
  const at = (z, off) => { const t = (z - STORY.zN) / (STORY.zS - STORY.zN); return new V(n0.x + (n1.x - n0.x) * t + side.x * off, 0, z + side.z * off); };
  const mid = (STORY.pierN + STORY.pierS) / 2, half = (STORY.pierS - STORY.pierN) / 2;
  const topH = z => {                                    // top chord height above the deck
    if (z < STORY.pierN) return 9 + 37 * Math.pow((z - STORY.zN) / (STORY.pierN - STORY.zN), 1.25);
    if (z > STORY.pierS) return 9 + 37 * Math.pow((STORY.zS - z) / (STORY.zS - STORY.pierS), 1.25);
    return 15 + 31 * Math.pow(Math.abs(z - mid) / half, 2.2);
  };
  const W2 = 12.8;                                        // truss planes either side of the 24 m deck
  const panel = 12.3, n = Math.round((STORY.zS - STORY.zN) / panel);
  const zs = Array.from({ length: n + 1 }, (_, i) => STORY.zN + (STORY.zS - STORY.zN) * i / n);
  // snap a panel point onto each main pier
  for (const pz of [STORY.pierN, STORY.pierS]) { let bi = 0; for (let i = 1; i < zs.length; i++) if (Math.abs(zs[i] - pz) < Math.abs(zs[bi] - pz)) bi = i; zs[bi] = pz; }
  const bottom = (z, off) => { const p = at(z, off); p.y = storyDeckY(z) - 1.4; return p; };
  const top = (z, off) => { const p = at(z, off); p.y = storyDeckY(z) - 1.4 + topH(z); return p; };
  for (const off of [-W2, W2]) {
    for (let i = 0; i < zs.length; i++) {
      const z = zs[i], pier = z === STORY.pierN || z === STORY.pierS;
      beam(G, bottom(z, off), top(z, off), pier ? 1.8 : 0.75);                        // posts (heavy over the piers)
      if (i === zs.length - 1) continue;
      const z2 = zs[i + 1];
      beam(G, top(z, off), top(z2, off), 1.25);                                        // top chord
      beam(G, bottom(z, off), bottom(z2, off), 1.35);                                  // bottom chord
      const toPier = Math.abs(z2 - STORY.pierN) < Math.abs(z - STORY.pierN) || Math.abs(z2 - STORY.pierS) < Math.abs(z - STORY.pierS);
      if (toPier) beam(G, bottom(z, off), top(z2, off), 0.6); else beam(G, top(z, off), bottom(z2, off), 0.6);   // diagonals lean to the piers
      const hm = (topH(z) + topH(z2)) / 2;
      if (hm > 16) {                                                                     // K-bracing in the deep panels
        const zm = (z + z2) / 2, m = at(zm, off); m.y = storyDeckY(zm) - 1.4 + hm * 0.5;
        beam(G, m, top(z2, off), 0.45); beam(G, m, bottom(z2, off), 0.45);
      }
      stats.members += 4;
    }
  }
  // overhead lateral bracing where there's headroom (struts at each panel point, crossed ties between them)
  for (let i = 0; i < zs.length; i++) {
    const z = zs[i];
    if (topH(z) < 8.5) continue;
    beam(G, top(z, -W2), top(z, W2), 0.6);
    if (i < zs.length - 1 && topH(zs[i + 1]) >= 8.5) { beam(G, top(z, -W2), top(zs[i + 1], W2), 0.35); beam(G, top(z, W2), top(zs[i + 1], -W2), 0.35); }
  }
  // cross girders under the deck at every panel point
  for (const z of zs) beam(G, bottom(z, -W2 - 0.5), bottom(z, W2 + 0.5), 1.1);
  // main piers: cream concrete, an arch at the waterline (two legs and a head), a cap under the truss
  for (const pz of [STORY.pierN, STORY.pierS]) {
    const c = at(pz, 0), yTop = storyDeckY(pz) - 2.2;
    for (const off of [-11, 11]) { const q = at(pz, off); block(S, q.x, q.z, axis.x, axis.z, 7, 5.5, -6, yTop); }
    block(S, c.x, c.z, axis.x, axis.z, 7, 16.5, 17, yTop);
    block(S, c.x, c.z, axis.x, axis.z, 8, 17.5, yTop, yTop + 0.8);
    stats.piers++;
  }
  // south anchor pier (Kangaroo Point) and the north end: the Petrie Bight cliff the bridge lands on (rock)
  { const q = at(STORY.zS, 0); block(S, q.x, q.z, axis.x, axis.z, 5, 16, -1, storyDeckY(STORY.zS) - 2.2); }
  { const q = at(STORY.zN - 18, 0); block(R, q.x, q.z, axis.x, axis.z, 22, 55, -2, STORY.cliff + 0.3, 3); }
}

// a road's centreline as a function of distance: at(s) -> { x, z, tx, tz } (unit tangent), plus its length
function alongRoad(W, id) {
  const r = (W.roads || []).find(q => q.id === id);
  if (!r) return null;
  const P = r.pts, cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const L = cum[cum.length - 1];
  const at = s => {
    s = Math.max(0, Math.min(L, s));
    let i = 1; while (i < P.length - 1 && cum[i] < s) i++;
    const seg = Math.max(1e-6, cum[i] - cum[i - 1]), t = (s - cum[i - 1]) / seg;
    const tx = (P[i][0] - P[i - 1][0]) / seg, tz = (P[i][1] - P[i - 1][1]) / seg;
    return { x: P[i - 1][0] + (P[i][0] - P[i - 1][0]) * t, z: P[i - 1][1] + (P[i][1] - P[i - 1][1]) * t, tx, tz, seg: i - 1, t };
  };
  // the distance along the road nearest to (x, z), to 1 m
  const near = (x, z) => { let bs = 0, bd = Infinity; for (let s = 0; s <= L; s += 1) { const p = at(s), d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; bs = s; } } return bs; };
  return { at, L, near, road: r };
}
// a point beside the road: o metres along its normal (-tz, tx), the right-hand side going along it (x east, z south)
const beside = (p, o, y) => new V(p.x - p.tz * o, y, p.z + p.tx * o);
// a quad with its winding turned to face `hint` (Geo.quad takes the winding as given)
function quadTo(G, a, b, c, d, hint) {
  const n = new V().subVectors(b, a).cross(new V().subVectors(c, a)).normalize();
  if (n.dot(hint) < 0) { n.negate(); G.quad(a.toArray(), d.toArray(), c.toArray(), b.toArray(), n.toArray()); }
  else G.quad(a.toArray(), b.toArray(), c.toArray(), d.toArray(), n.toArray());
}
// a thin roof panel over a deck, both faces: along the road from s0 to s1, across from offset o0 (height y0) to o1 (y1)
function deckPanel(G, A, s0, s1, o0, o1, y0, y1, step = 3) {
  for (let s = s0; s < s1 - 0.01; s += step) {
    const p = A.at(s), q = A.at(Math.min(s1, s + step));
    const a = beside(p, o0, y0), b = beside(p, o1, y1), c = beside(q, o1, y1), d = beside(q, o0, y0);
    quadTo(G, a, b, c, d, new V(0, 1, 0));
    const lo = v => v.clone().setY(v.y - 0.14);
    quadTo(G, lo(a), lo(b), lo(c), lo(d), new V(0, -1, 0));
  }
}
// an arch rib along a road from s0 to s1: offset `off` at the springing, moving by `lean` towards the crown, rising
// `rise` above y0; the profile is steep at the springing and broad at the crown (shape < 1) or a parabola (shape 1)
function archRib(G, A, s0, s1, y0, rise, off, lean, sz, n = 20, shape = 0.6) {
  const pt = t => { const f = Math.pow(Math.max(0, 1 - (2 * t - 1) ** 2), shape); return beside(A.at(s0 + (s1 - s0) * t), off + lean * f, y0 + rise * f); };
  let prev = pt(0);
  for (let k = 1; k <= n; k++) { const q = pt(k / n); beam(G, prev, q, sz); prev = q; }
  return pt;
}
const overWaterOf = W => (x, z) => typeof W.surfaceAt === 'function' ? W.surfaceAt(x, z) === 1 : false;

// Kurilpa Bridge (tensegrity, 2009): a thin deck bristling with white masts leaning out at many angles, horizontal
// spars from their tops, fine pale cables down to the deck edges (Commons "Kurilpa Bridge, Brisbane. (4082193852).jpg"),
// and flat white canopies on white posts over much of the deck between square white portal frames (street check,
// Kurilpa Bridge 2-5: the deck was open to the sky).
function kurilpa(W, G, C, stats) {
  const A = alongRoad(W, 47346485); if (!A) return;
  const deckY = 0.15, half = 3.2, n = 6;
  // The over-water stretch: river on both sides of the deck. (The raster paints the deck itself as deck, never river, so
  // the old test on the centreline found nothing and fell back to 25-90 % of the way: masts, canopy posts and portals
  // stood in North Quay and through the Riverside Expressway at the CBD end, map faults f0015, f0016, f0018.)
  const riv = (x, z) => typeof W.surfaceAt === 'function' && (W.surfaceAt(x, z) === 1 || W.surfaceAt(x, z) === 7);
  const wetAt = s => { const p = A.at(s), o = half + 6; return riv(p.x - p.tz * o, p.z + p.tx * o) && riv(p.x + p.tz * o, p.z - p.tx * o) && riv(p.x, p.z); };
  let s0 = -1, s1 = -1;
  for (let s = 0, a = -1; s <= A.L + 1e-6; s += 2) {                      // the longest run of it
    if (wetAt(s)) { if (a < 0) a = s; if (s - a > s1 - s0) { s0 = a; s1 = s; } } else a = -1;
  }
  if (s0 < 0 || s1 - s0 < 40) return;
  // nothing low over a car road or through the expressway beside the bridge's ends (masts lean up to ~27 m out)
  const clearOfRoads = (p, q) => {
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t, z = p.z + (q.z - p.z) * t;
      if (y > 16) break;
      const h = W.nearestRoad && W.nearestRoad(x, z, 14, true, null, true);
      if (h && h.dist < (h.half || 4) + 4) return false;
    }
    return true;
  };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < n; k++) {
    const s = s0 + (s1 - s0) * (k + 0.5) / n, p = A.at(s), nx = -p.tz, nz = p.tx;
    for (const side of [-1, 1]) for (let m = 0; m < 2; m++) {
      // (from the deck's edge: the deck is raised over the river now, src/osm/riverbridges.js, and a CityCat passes under it)
      const foot = new V(p.x + nx * side * (half + 0.6) + p.tx * (m ? 4 : -4), deckY - 0.4, p.z + nz * side * (half + 0.6) + p.tz * (m ? 4 : -4));
      let top = null;
      for (let tries = 0; tries < 6 && !top; tries++) {
        const lean = 0.35 + rnd() * 0.45, fore = (rnd() - 0.5) * 0.9, len = 26 + rnd() * 18;
        const dir = new V(nx * side * lean + p.tx * fore, 1, nz * side * lean + p.tz * fore).normalize();
        const t = foot.clone().addScaledVector(dir, len);
        if (clearOfRoads(foot, t)) top = t;
      }
      if (!top) { stats.mastsSkipped = (stats.mastsSkipped || 0) + 1; continue; }
      beam(C, foot, top, 1.0);                                            // the mast
      const e0 = new V(p.x + nx * side * half + p.tx * -14, deckY + 1.2, p.z + nz * side * half + p.tz * -14);
      const e1 = new V(p.x + nx * side * half + p.tx * 14, deckY + 1.2, p.z + nz * side * half + p.tz * 14);
      beam(G, top, e0, 0.09); beam(G, top, e1, 0.09);                     // cables to the deck edge (G: pale steel here)
      const sp = top.clone().addScaledVector(new V(-nx * side, 0, -nz * side), 5 + rnd() * 4); sp.y -= 3;
      beam(C, top, sp, 0.35);                                             // a spar
      stats.masts++;
    }
  }
  for (let k = 0, s = s0 + 4; s < s1 - 24; k++, s += 15) {             // canopies, alternately leaning to each side (none over the riverside paths)
    const sg = k % 2 ? 1 : -1;
    const onPath = d => { const p = beside(A.at(s + d), sg * (half - 0.2), 0), h = W.nearestRoad && W.nearestRoad(p.x, p.z, 6, false);
      return h && h.road.id !== 47346485 && h.dist < h.half + 0.3 && !(h.road.bridge && h.road.layer >= 1); };
    if ([0.5, 5.5, 10.5, 13].some(onPath)) continue;                     // (a riverside path passing under the deck)
    deckPanel(C, A, s, s + 11, sg * (half + 0.9), -sg * 0.8, 4.9, 4.5);
    for (const d of [0.5, 5.5, 10.5]) { const p = A.at(s + d); beam(C, beside(p, sg * (half - 0.2), deckY), beside(p, sg * (half - 0.2), 4.8), 0.22); }
    const f = A.at(s + 13);                                              // a square portal frame in the gap
    for (const g of [-1, 1]) beam(C, beside(f, g * (half - 0.1), deckY), beside(f, g * (half - 0.1), 5.3), 0.3);
    beam(C, beside(f, -(half - 0.1), 5.3), beside(f, half - 0.1, 5.3), 0.3);
    stats.canopies = (stats.canopies || 0) + 1;
  }
}

// Neville Bonner Bridge (2024): a white A-frame leaning over the river near the South Bank end, cables fanning down to
// both edges of the deck (Commons "Queen's_Wharf,_Brisbane_CBD_seen_from_South_Bank,_2025,_03.jpg"); a white louvred
// pergola on slender posts along the upstream side of the middle of the deck and a big sloping sail roof nearer South
// Bank (street check, Neville Bonner Bridge 2-4: the deck was open to the sky).
function nevilleBonner(W, G, C, stats) {
  const A = alongRoad(W, 956590152); if (!A) return;
  const deckY = 0.15, half = 3.4;
  const b = A.at(A.L * 0.78), nx = -b.tz, nz = b.tx;       // the legs straddle the deck three quarters of the way to South Bank
  const lean = new V(-b.tx, 0, -b.tz).multiplyScalar(0.45); // leans back over the river, towards the CBD
  const apex = new V(b.x, deckY + 62, b.z).addScaledVector(lean, 62);
  for (const side of [-1, 1]) {
    const foot = new V(b.x + nx * side * (half + 5), deckY - 3, b.z + nz * side * (half + 5));
    beam(C, foot, apex, 1.6);
  }
  beam(C, new V(b.x + nx * -(half + 3.5), deckY + 9, b.z + nz * -(half + 3.5)).addScaledVector(lean, 9), new V(b.x + nx * (half + 3.5), deckY + 9, b.z + nz * (half + 3.5)).addScaledVector(lean, 9), 1.0);
  for (let k = 1; k <= 9; k++) {                            // the cable fan along the deck towards the CBD
    const q = A.at(A.L * 0.78 - k * 17);
    for (const side of [-1, 1]) beam(G, apex, new V(q.x + (-q.tz) * side * half, deckY + 1, q.z + q.tx * side * half), 0.1);
    stats.cables += 2;
  }
  for (let k = 1; k <= 3; k++) {                            // back-stays to the South Bank end
    const q = A.at(Math.min(A.L, A.L * 0.78 + k * 16));
    for (const side of [-1, 1]) beam(G, apex, new V(q.x + (-q.tz) * side * half, deckY + 1, q.z + q.tx * side * half), 0.12);
  }
  const mid0 = A.near(8, 599) - 6, mid1 = A.near(-49, 618) + 8, s2 = A.near(-97, 635);   // (Street View stations 4, 3 and 2)
  const o0 = half + 0.6, o1 = -0.4;                                  // on the right looking towards South Bank (upstream)
  for (let s = mid0; s <= mid1; s += 0.7) {                           // louvres across, falling to the deck centre
    const p = A.at(s); beam(C, beside(p, o0, 5.2), beside(p, o1, 4.6), 0.14); stats.louvres = (stats.louvres || 0) + 1;
  }
  for (const o of [o0, o1]) beam(C, beside(A.at(mid0), o, o === o0 ? 5.05 : 4.45), beside(A.at(mid1), o, o === o0 ? 5.05 : 4.45), 0.2);
  for (let s = mid0; s <= mid1 + 0.01; s += 7) beam(C, beside(A.at(s), half - 0.1, deckY), beside(A.at(s), half - 0.1, 5.0), 0.2);
  deckPanel(C, A, s2 - 12, s2 + 10, half + 1.2, -1.2, 7.4, 5.0);      // the sail roof
  for (let s = s2 - 11; s <= s2 + 9.01; s += 5) beam(C, beside(A.at(s), half - 0.1, deckY), beside(A.at(s), half - 0.1, 6.8), 0.26);
}

// The William Jolly Bridge (1932): Art Deco reinforced concrete, cream render throughout. Three rainbow arches, one per
// span, rise over the deck on both sides of the roadway with square hangers down to it; a balustrade of turned
// balusters between square piers along both edges; a pair of short stepped pylons at each end of the river span
// (street check, William Jolly Bridge 1-5: the game had no arches and tall tan slabs for pylons). The flat world keeps
// the deck at street level, so the arches spring from it rather than from piers in the river.
function williamJolly(W, Cr, stats) {
  const r = (W.roads || []).find(q => q.id === 147405343), A = alongRoad(W, 147405343);
  if (!r || !A) return;
  const wet = overWaterOf(W);
  let s0 = -1, s1 = -1;
  for (let s = 0; s <= A.L; s += 2) { const p = A.at(s); if (wet(p.x, p.z)) { if (s0 < 0) s0 = s; s1 = s; } }
  if (s0 < 0) return;
  const half = r.w / 2 + 0.25, y0 = 0.15, a = Math.max(0, s0 - 20), b = Math.min(A.L, s1 + 20);
  // not across another road's carriageway or a street-level path where the approaches meet them (the north end's split
  // carriageways and the footways at both ends: structures audit, memberCarriageway / memberPath)
  const NR = {};
  const other = (x, z) => {
    for (const car of [true, false]) {
      const h = W.nearestRoad && W.nearestRoad(x, z, 8, car, NR);
      if (h && h.road !== r && h.road.id !== r.id && h.dist < h.half + 0.3 && (car || !(h.road.bridge && h.road.layer >= 1))) return true;
    }
    return false;
  };
  for (let s = a; s <= b; s += 3) {                                   // balustrade: piers every 3 m, rails, balusters
    const p = A.at(s), nx = -p.tz, nz = p.tx, q = A.at(Math.min(b, s + 3)), mx = (p.x + q.x) / 2, mz = (p.z + q.z) / 2;
    for (const sg of [-1, 1]) {
      if (other(p.x + nx * sg * half, p.z + nz * sg * half) || other(mx + nx * sg * half, mz + nz * sg * half)) continue;
      block(Cr, p.x + nx * sg * half, p.z + nz * sg * half, p.tx, p.tz, 0.22, 0.22, y0, y0 + 1.2);
      if (s + 3 > b) continue;
      for (const [ya, yb] of [[y0 + 0.95, y0 + 1.12], [y0, y0 + 0.36]]) block(Cr, mx + nx * sg * half, mz + nz * sg * half, p.tx, p.tz, 1.5, 0.13, ya, yb);
      for (let k = 1; k < 7; k++) {
        const f = k / 7 - 0.5, bx = mx + p.tx * f * 3 + nx * sg * half, bz = mz + p.tz * f * 3 + nz * sg * half;
        block(Cr, bx, bz, p.tx, p.tz, 0.07, 0.07, y0 + 0.36, y0 + 0.95, 1); stats.wjbBalusters = (stats.wjbBalusters || 0) + 1;
      }
    }
  }
  // the end piers stand at the water's edge (5 m in from the bank they sprang from the approach's carriageway, where
  // North Quay's traffic joins the bridge: structures audit)
  const ro = r.w / 2 - 0.55;                                           // the ribs stand on the kerb line inside the balustrade
  const footFree = s => { const p = A.at(s); return [-1, 1].every(sg => !other(p.x - p.tz * sg * ro, p.z + p.tx * sg * ro)); };
  let e0 = s0 + 2, e1 = s1 - 2;
  while (e0 < s0 + 20 && !footFree(e0)) e0 += 2;                       // (and clear of the riverside paths under the ends)
  while (e1 > s1 - 20 && !footFree(e1)) e1 -= 2;
  const span = e1 - e0, piers = [e0, e0 + span * 0.31, e0 + span * 0.69, e1];
  for (let k = 0; k < 3; k++) {
    const sa = piers[k], sb = piers[k + 1], rise = k === 1 ? 11 : 9;
    for (const sg of [-1, 1]) {
      const pt = archRib(Cr, A, sa + 1.2, sb - 1.2, y0, rise, sg * ro, 0, 1.25, 22);
      for (let t = 0.12; t < 0.9; t += 4.6 / (sb - sa)) {             // square hangers down to the deck
        const top = pt(t), d = A.at(sa + 1.2 + (sb - sa - 2.4) * t);
        if (top.y < y0 + 2.2) continue;
        block(Cr, top.x, top.z, d.tx, d.tz, 0.22, 0.3, y0, top.y);
      }
      stats.wjbArches = (stats.wjbArches || 0) + 1;
    }
  }
  for (const s of piers) {                                             // a sloped pedestal where two ribs spring from a pier
    const p = A.at(Math.max(0, Math.min(A.L, s)));
    for (const sg of [-1, 1]) block(Cr, p.x - p.tz * sg * ro, p.z + p.tx * sg * ro, p.tx, p.tz, 2.0, 0.75, y0, y0 + 1.6);
  }
  for (const s of [e0 - 1, e1 + 1]) {                                  // the end pylons: short, stepped, a finial on top
    const p = A.at(Math.max(0, Math.min(A.L, s))), nx = -p.tz, nz = p.tx;
    for (const sg of [-1, 1]) {
      const cx = p.x + nx * sg * (half + 0.9), cz = p.z + nz * sg * (half + 0.9);
      if (other(cx, cz)) continue;
      block(Cr, cx, cz, p.tx, p.tz, 1.3, 1.0, y0 - 1.5, y0 + 4.4); block(Cr, cx, cz, p.tx, p.tz, 1.0, 0.8, y0 + 4.4, y0 + 5.6);
      block(Cr, cx, cz, p.tx, p.tz, 0.6, 0.5, y0 + 5.6, y0 + 6.6); block(Cr, cx, cz, p.tx, p.tz, 0.22, 0.22, y0 + 6.6, y0 + 7.6);
      stats.wjbPylons = (stats.wjbPylons || 0) + 1;
    }
  }
}

// The Goodwill Bridge (2001), Gardens Point to the Maritime Museum: a light grey steel arch over the main span, its two
// ribs leaning together towards the crown with a truss between them and fine hangers, a shade canopy under it on the
// upstream side, dark leaning posts along the approach spans, and a deck painted terracotta along both sides with a
// tan centre (street check, Goodwill Bridge 1-7: the game had a flat pale deck and nothing over it).
function goodwill(W, G, Cm, Tc, stats) {
  const A = alongRoad(W, 48165482); if (!A) return;
  const wet = overWaterOf(W), deckY = 0.12, half = A.road.w / 2;
  const s5 = A.near(302, 1366), s3 = A.near(365, 1264);                // (Street View stations 5 and 3)
  const sa = s5 - 3, sb = Math.max(sa + 50, s3 - 30), rise = 18;
  const L = archRib(Cm, A, sa, sb, deckY, rise, -(half + 0.9), half - 0.1, 0.9, 24, 0.75);
  const R = archRib(Cm, A, sa, sb, deckY, rise, half + 0.9, -(half - 0.1), 0.9, 24, 0.75);
  let prev = null;
  for (let t = 0.26; t <= 0.745; t += 0.06) {                          // struts and cross-bracing between the ribs
    const l = L(t), r = R(t);
    beam(Cm, l, r, 0.35);
    if (prev) { beam(Cm, prev[0], r, 0.18); beam(Cm, prev[1], l, 0.18); }
    prev = [l, r];
  }
  for (let t = 0.08; t < 0.93; t += 5 / (sb - sa)) {                   // hangers to the deck edges
    const p = A.at(sa + (sb - sa) * t);
    beam(Cm, L(t), beside(p, -half, deckY + 1), 0.07); beam(Cm, R(t), beside(p, half, deckY + 1), 0.07);
  }
  const c0 = sa + (sb - sa) * 0.3, c1 = sa + (sb - sa) * 0.7;          // the shade canopy (upstream, west side)
  deckPanel(Cm, A, c0, c1, -(half + 0.4), 0.6, 5.0, 5.6);
  for (let s = c0; s <= c1 + 0.01; s += 6) { const p = A.at(s); beam(Cm, beside(p, -(half + 0.25), deckY), beside(p, -(half + 0.25), 5.0), 0.22); }
  for (let s = 6; s < A.L - 6; s += 16) {                              // leaning posts along the approach spans
    if (s > sa - 8 && s < sb + 8) continue;
    const p = A.at(s); if (!wet(p.x, p.z)) continue;
    for (const sg of [-1, 1]) beam(G, beside(p, sg * (half + 0.15), deckY), beside(p, sg * (half + 2.6), deckY + 11), 0.26);
    stats.goodwillPosts = (stats.goodwillPosts || 0) + 2;
  }
  // terracotta bands along both sides of the deck, where it is a deck (the landings are paths)
  const deck = (x, z) => typeof W.surfaceAt === 'function' && W.surfaceAt(x, z) === 7;
  for (let s = 0; s < A.L - 1; s += 2) {
    const p = A.at(s), q = A.at(Math.min(A.L, s + 2));
    if (!deck(p.x, p.z) || !deck(q.x, q.z)) continue;
    for (const sg of [-1, 1]) {
      const o0 = sg * 0.95, o1 = sg * (half - 0.15), y = deckY + 0.025;
      quadTo(Tc, beside(p, o0, y), beside(p, o1, y), beside(q, o1, y), beside(q, o0, y), new V(0, 1, 0));
      stats.goodwillBandM = (stats.goodwillBandM || 0) + 1;
    }
  }
  stats.goodwillArch = 1;
}

// The Bulwer Island lighthouse at the Queensland Maritime Museum, beside the Goodwill Bridge's south landing: a white
// tapering tower with a gallery and a red-domed lantern (street check, Goodwill Bridge 5-6). OSM's round footprint is
// hidden (buildings.js HIDE_IDS) and drawn here.
function lighthouse(W, Wh, Rd, Gl, stats) {
  const b = (W.buildings || []).find(o => o.id === 1552255309); if (!b) return;
  const ring = b.poly[0]; let cx = 0, cz = 0; for (const p of ring) { cx += p[0]; cz += p[1]; } cx /= ring.length; cz /= ring.length;
  let r0 = 0; for (const p of ring) r0 += Math.hypot(p[0] - cx, p[1] - cz); r0 /= ring.length;
  const y = W.groundY ? W.groundY(cx, cz) : 0.12, top = y + 9.4, rt = r0 * 0.68;
  lathe(Wh, cx, cz, [[r0, y - 0.2], [r0, y + 0.6], [rt, top]], 16);                                  // the tower
  lathe(Wh, cx, cz, [[rt, top], [rt * 1.45, top + 0.001], [rt * 1.45, top + 0.2]], 16);               // the gallery
  lathe(Rd, cx, cz, [[rt * 1.43, top + 0.2], [rt * 1.43, top + 1.0]], 16);                            // its railing
  lathe(Gl, cx, cz, [[rt * 0.8, top + 0.2], [rt * 0.8, top + 1.5]], 12);                              // the lantern glass
  lathe(Rd, cx, cz, [[rt * 0.9, top + 1.5], [rt * 0.9, top + 1.7], [rt * 0.45, top + 2.4], [0.08, top + 2.75], [0, top + 3.2]], 12);   // the red dome
  stats.lighthouse = 1;
}

// The Captain Cook Bridge (Pacific Motorway): a cream concrete median barrier with a steel rail between the two
// carriageways, and tall grey lamp posts with an arm over each (street check, Pacific Motorway 3-10: one wide slab).
function captainCook(W, GR, Sd, St, stats) {
  const A = alongRoad(W, 61959737), other = (W.roads || []).find(q => q.id === 157480205);
  if (!A || !other) return;
  const mid = A.at(A.L / 2), om = other.pts[other.pts.length >> 1];
  const sg = (om[0] - mid.x) * -mid.tz + (om[1] - mid.z) * mid.tx > 0 ? 1 : -1, o = sg * A.road.w / 2;   // the median side
  const yAt = p => deckYAt(GR && GR.elevated, A.road, p.seg, p.t);
  const off = (p, d, y) => beside(p, o + d, y);
  let last = -1e9;
  for (let s = 0; s < A.L - 0.5; s += 4) {
    const p = A.at(s), q = A.at(Math.min(A.L, s + 4)), ya = yAt(p), yb = yAt(q);
    if (ya < 1 && yb < 1) continue;                                     // only on the elevated deck
    const n = new V(-p.tz, 0, p.tx);
    quadTo(Sd, off(p, -0.3, ya), off(q, -0.3, yb), off(q, -0.3, yb + 0.9), off(p, -0.3, ya + 0.9), n.clone().negate());
    quadTo(Sd, off(p, 0.3, ya), off(q, 0.3, yb), off(q, 0.3, yb + 0.9), off(p, 0.3, ya + 0.9), n);
    quadTo(Sd, off(p, -0.3, ya + 0.9), off(q, -0.3, yb + 0.9), off(q, 0.3, yb + 0.9), off(p, 0.3, ya + 0.9), new V(0, 1, 0));
    beam(St, off(p, 0, ya + 1.25), off(q, 0, yb + 1.25), 0.1);
    beam(St, off(p, 0, ya + 0.9), off(p, 0, ya + 1.25), 0.08);
    stats.ccbMedianM = (stats.ccbMedianM || 0) + 4;
    if (s - last >= 44) {                                               // a lamp post on the median, an arm each way
      const topP = off(p, 0, ya + 12.5);
      beam(St, off(p, 0, ya + 0.9), topP, 0.32);
      for (const d of [-1, 1]) {
        const tip = off(p, d * 3.2, ya + 12.9);
        beam(St, topP, tip, 0.16); beam(St, tip, off(p, d * 4.0, ya + 12.75), 0.3);
      }
      last = s; stats.ccbLamps = (stats.ccbLamps || 0) + 1;
    }
  }
}

// Victoria Bridge: tall black swan-neck lamp posts along both edges of the deck (street check, CityLink 8-11).
function victoriaLamps(W, Bk, stats) {
  const A = alongRoad(W, 145890014); if (!A) return;
  const wet = overWaterOf(W);
  for (let s = 8; s < A.L - 4; s += 30) {
    const p = A.at(s); if (!wet(p.x, p.z)) continue;
    for (const sg of [-1, 1]) {
      let e = 4; while (e < 22 && !wet(p.x - p.tz * sg * e, p.z + p.tx * sg * e)) e += 0.5;   // the deck's outer edge
      if (e >= 22) continue;
      const o = sg * (e - 0.9), topP = beside(p, o, 8.6);
      beam(Bk, beside(p, o, 0.12), topP, 0.24);
      let prev = topP;
      for (let k = 1; k <= 5; k++) {                                    // the swan neck curls over the deck
        const a = k / 5 * Math.PI * 0.62, q = beside(p, o - sg * Math.sin(a) * 1.6, 8.6 + Math.sin(a * 1.4) * 0.9 - (1 - Math.cos(a)) * 0.4);
        beam(Bk, prev, q, 0.13); prev = q;
      }
      beam(Bk, prev, prev.clone().setY(prev.y - 0.45), 0.34);
      stats.victoriaLamps = (stats.victoriaLamps || 0) + 1;
    }
  }
}

// The Kangaroo Point Green Bridge (2024): a walking and cycling bridge hung from one tall white inclined mast beside the
// deck near the CBD bank, with a fan of stay cables to both deck edges (street check: Alice St 9, the Gardens riverwalk
// 1-2: the game had a flat low platform). The mast leans a little towards Kangaroo Point.
function kpGreenBridge(W, G, C, stats) {
  const A = alongRoad(W, 1128360328); if (!A) return;
  const deckY = 0.15, half = 4.2, sm = A.L * 0.3;
  const b = A.at(sm), nx = -b.tz, nz = b.tx;
  const foot = new V(b.x + nx * (half + 2.2), deckY - 2.5, b.z + nz * (half + 2.2));
  const apex = foot.clone().add(new V(b.tx * 7, 74, b.tz * 7));
  beam(C, foot, apex, 1.5);
  beam(C, new V(b.x + nx * (half + 2.2), deckY - 0.6, b.z + nz * (half + 2.2)), new V(b.x - nx * (half + 0.4), deckY - 0.6, b.z - nz * (half + 0.4)), 1.2);   // the cross-beam under the deck
  const fan = (s, side) => { const q = A.at(Math.max(0, Math.min(A.L, s))); beam(G, apex, new V(q.x + (-q.tz) * side * half, deckY + 1, q.z + q.tx * side * half), 0.09); stats.cables++; };
  for (let k = 1; k <= 11; k++) for (const side of [-1, 1]) fan(sm + k * 15, side);       // the long main span to Kangaroo Point
  for (let k = 1; k <= 5; k++) for (const side of [-1, 1]) fan(sm - k * 15, side);        // back to the CBD landing
  stats.masts++;
}

// a surface of revolution about (cx, cz): profile [[r, y], ...] bottom to top, n sides; faces point away from the axis
// (or up, where the profile runs flat: a cap)
function lathe(G, cx, cz, prof, n = 20, rot = 0) {
  const P = prof.map(([r, y]) => Array.from({ length: n }, (_, i) => { const a = rot + Math.PI * 2 * i / n; return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r]; }));
  for (let k = 0; k < prof.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = P[k][i], b = P[k][j], c = P[k + 1][j], d = P[k + 1][i];
      const n0 = new V(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new V(d[0] - a[0], d[1] - a[1], d[2] - a[2]));
      if (n0.lengthSq() < 1e-12) n0.copy(new V(c[0] - b[0], c[1] - b[1], c[2] - b[2]).cross(new V(a[0] - b[0], a[1] - b[1], a[2] - b[2])));
      n0.normalize();
      const mx = (a[0] + c[0]) / 2 - cx, mz = (a[2] + c[2]) / 2 - cz;
      const flip = Math.abs(n0.y) > 0.9 ? n0.y < 0 : n0.x * mx + n0.z * mz < 0;
      if (flip) { n0.negate(); G.quad(a, d, c, b, [n0.x, n0.y, n0.z]); } else G.quad(a, b, c, d, [n0.x, n0.y, n0.z]);
    }
  }
}
// The Old Windmill, Wickham Terrace (1828, Queensland's oldest building): a tapering rendered stone tower with a timber
// gallery and cap; its sails are long gone. OSM's footprint is hidden (buildings.js HIDE_IDS) and drawn here instead.
// Commons "The Old Windmill, looking up Wickham Terrace, Brisbane, 2015.JPG".
function oldWindmill(W, Rn, Tb, stats) {
  const b = (W.buildings || []).find(o => o.id === 1384456307); if (!b) return;
  const ring = b.poly[0]; let cx = 0, cz = 0; for (const p of ring) { cx += p[0]; cz += p[1]; } cx /= ring.length; cz /= ring.length;
  let r0 = 0; for (const p of ring) r0 += Math.hypot(p[0] - cx, p[1] - cz); r0 = r0 / ring.length * 1.02;
  const y = W.groundY ? W.groundY(cx, cz) : 0, top = y + 13.2, rt = r0 * 0.7;
  lathe(Rn, cx, cz, [[r0 * 1.05, y - 0.3], [r0, y + 1], [rt, top]], 24);                       // the tower
  lathe(Tb, cx, cz, [[rt * 1.02, top], [rt * 1.34, top + 0.001], [rt * 1.34, top + 0.18]], 24);  // the gallery floor
  lathe(Tb, cx, cz, [[rt * 1.33, top + 0.18], [rt * 1.33, top + 1.05]], 24);                     // its railing
  lathe(Tb, cx, cz, [[rt * 0.95, top], [rt * 0.95, top + 1.6], [rt * 1.05, top + 1.7], [0.25, top + 3.6], [0, top + 3.75]], 20);   // the cap
  stats.windmill = 1;
}
// The Shrine of Remembrance, Anzac Square (1930): a circle of 18 Greek Doric columns on a stepped sandstone podium,
// under an entablature and a low roof (the Eternal Flame burns inside). At OSM's point for it. Commons "Shrine of
// Remembrance Anzac Square Brisbane P1070146.jpg".
function shrine(W, Sd, stats) {
  const p = (W.points || []).find(o => o.name === 'Shrine of Remembrance'); if (!p) return;
  const cx = p.x, cz = p.z, y0 = W.groundY ? W.groundY(cx, cz) : 0;
  let y = y0;
  for (const r of [9.8, 9.0, 8.2, 7.5]) { lathe(Sd, cx, cz, [[r, y - 0.2], [r, y + 0.42], [r - 0.01, y + 0.42], [0, y + 0.421]], 36); y += 0.42; }   // the steps
  const colR = 6.2, colH = 6.4;
  for (let i = 0; i < 18; i++) {                                                                  // the colonnade
    const a = Math.PI * 2 * i / 18, x = cx + Math.cos(a) * colR, z = cz + Math.sin(a) * colR;
    lathe(Sd, x, z, [[0.55, y], [0.55, y + 0.22], [0.44, y + 0.22], [0.36, y + colH - 0.5], [0.52, y + colH - 0.2], [0.58, y + colH]], 12);   // shaft, echinus, abacus
  }
  const ye = y + colH;
  lathe(Sd, cx, cz, [[colR + 0.65, ye], [colR + 0.65, ye + 1.5], [colR + 0.85, ye + 1.55], [colR + 0.85, ye + 1.85], [colR * 0.6, ye + 2.3], [0, ye + 2.5]], 36);   // entablature, cornice, roof
  lathe(Sd, cx, cz, [[colR - 0.6, ye + 1.5], [colR - 0.6, ye]], 36);                             // (the inner face)
  stats.shrine = 1;
}

export function buildLandmarks(W, M, B, GR = null, opts = {}) {
  const stats = { members: 0, piers: 0, masts: 0, cables: 0 };
  const G = new Geo(), S = new Geo(), R = new Geo(), C = new Geo(), Rn = new Geo(), Tb = new Geo(), Sd = new Geo();
  const Cm = new Geo(), Cr = new Geo(), Tc = new Geo(), Rd = new Geo(), Gl = new Geo(), Bk = new Geo();
  const members = opts.members ? (MEMBERS = []) : null;
  // The river bridges stand on their raised spans (src/osm/riverbridges.js): what a builder drew from the deck up (canopies,
  // railings, lamps, arches, cables, the tops of masts) is lifted with the deck at each vertex; what reaches down into the
  // river below the deck (mast feet, pylon bases) stays where it is, so a mast now runs from the water to its raised top.
  const RB = W.riverBridges || null, ALL = [G, S, R, C, Rn, Tb, Sd, Cm, Cr, Tc, Rd, Gl, Bk];
  const RAISED = new Set(['kurilpa', 'nevilleBonner', 'williamJolly', 'kpGreenBridge', 'goodwill', 'victoriaLamps']);
  const run = (who, fn) => {
    WHO = who;
    const lift = RB && RAISED.has(who), p0 = lift ? ALL.map(g => g.P.length) : null, m0 = MEMBERS ? MEMBERS.length : 0;
    fn();
    if (!lift) return;
    const up = (x, y, z) => (y >= -1.0 ? y + RB.liftAt(x, z) : y);   // (a member's section reaches ~0.8 m round its axis)
    ALL.forEach((g, gi) => { for (let i = p0[gi]; i + 2 < g.P.length; i += 3) g.P[i + 1] = up(g.P[i], g.P[i + 1], g.P[i + 2]); });
    if (MEMBERS) for (let i = m0; i < MEMBERS.length; i++) { const m = MEMBERS[i]; m[1] = up(m[0], m[1], m[2]); m[4] = up(m[3], m[4], m[5]); }
  };
  try {
    run('storyBridge', () => storyBridge(G, S, R, stats));
    run('kurilpa', () => kurilpa(W, Cm, C, stats, GR));
    run('nevilleBonner', () => nevilleBonner(W, G, C, stats));
    run('oldWindmill', () => oldWindmill(W, Rn, Tb, stats));
    run('williamJolly', () => williamJolly(W, Cr, stats));
    run('kpGreenBridge', () => kpGreenBridge(W, G, C, stats));
    run('shrine', () => shrine(W, Sd, stats));
    run('goodwill', () => goodwill(W, G, Cm, Tc, stats));
    run('lighthouse', () => lighthouse(W, C, Rd, Gl, stats));
    run('captainCook', () => captainCook(W, GR, S, G, stats));
    run('victoriaLamps', () => victoriaLamps(W, Bk, stats));
  } finally { MEMBERS = null; WHO = ''; }
  if (Cm.P.length) B.add(M.crownMetal ? 'crownMetal' : 'white', Cm.geometry());
  if (Cr.P.length) B.add(M.creamRender ? 'creamRender' : M.sandstone ? 'sandstone' : 'white', Cr.geometry());
  if (Tc.P.length) B.add(M.terracotta ? 'terracotta' : 'brickRed', Tc.geometry());
  if (Rd.P.length) B.add(M.signalRed ? 'signalRed' : 'brickRed', Rd.geometry());
  if (Gl.P.length) B.add(M.crownGlass ? 'crownGlass' : 'white', Gl.geometry());
  if (Bk.P.length) B.add(M.black ? 'black' : 'darkGrey', Bk.geometry());
  // the windmill's weathered grey-brown stone and render (street check, Wickham Tce 8: it read as a bright white cone)
  if (Rn.P.length) B.add(M.sandstoneDark ? 'sandstoneDark' : M.sandstone ? 'sandstone' : M.render ? 'render' : 'white', Rn.geometry());
  if (Tb.P.length) B.add(M.timberRed ? 'timberRed' : 'brickRed', Tb.geometry());
  if (Sd.P.length) B.add(M.sandstone ? 'sandstone' : 'white', Sd.geometry());
  if (C.P.length) B.add(M.crownWhite ? 'crownWhite' : 'white', C.geometry());
  if (G.P.length) B.add(M.bridgeSteel ? 'bridgeSteel' : 'steel', G.geometry());
  if (S.P.length) B.add(M.pierConcrete ? 'pierConcrete' : 'concrete', S.geometry());
  if (R.P.length) B.add(M.rock ? 'rock' : 'concrete', R.geometry());
  stats.tris = [G, S, R, C, Rn, Tb, Sd, Cm, Cr, Tc, Rd, Gl, Bk].reduce((n, g) => n + g.P.length, 0) / 9;
  return members ? { stats, members } : { stats };
}
