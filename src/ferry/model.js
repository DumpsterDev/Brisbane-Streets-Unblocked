// The CityCat (Phase 5): a Brisbane river catamaran built here, no model file. ~25 m x 6.9 m, twin hulls; the raised
// bow "bonnet" over both bows (white crown, blue wings with the CityCat word, twin headlights in each bow, the motto
// across the front); the open foredeck with the boarding gates; the long glazed saloon under a white roof edged in
// yellow; the wheelhouse on the roof's front; the stern deck with its seats, rails and liferafts.
// Livery (2026-10-18, the owner's photos of Kurilpa, Tugulawa, Tunamun and Baneraba II): white hulls, a grey steel strake
// at the deck's edge, royal blue from there up to the window sill, the dark window band, the yellow roof edge, white
// above; the same on every hull. Two hull generations: GEN 2 (Kurilpa / Tunamun: a small rounded wheelhouse, the roof
// overhanging the stern deck) and GEN 3 (Baneraba II: the roof carried forward over the open foredeck, a big angular
// wheelhouse under a white hardtop on a striped plinth, the window sill dipping aft, liferafts on the roof). No
// operator's logos and no council crest (a plain blue plate on the bow). The destination sign shows where it's going.
//
//   makeFerryMesh(gen)     -> THREE.Group, +z the bow, +x port (the left), y = 0 at the waterline
//                             children: near (body, glass, lamps, signs, lettering: 5 draws), far (one draw); setFerryLOD(g, far)
//   setFerrySign(g, text)  the destination sign (front and back), e.g. 'QUT GARDENS POINT'
//   FERRY_SPOTS            deck heights and the walkable areas, the helm, the gates (src/ferry/index.js)
//   useFerryGLB(g)         -> true when g draws the Atlas model (below); false while it loads / if it never does
//
// THE ATLAS MODEL (2026-10-18, the owner's choice): assets/citycat.glb (+ .1k / .512 phone tiers), the owner's
// AI-generated (Tripo / Atlas) CityCat made game-ready by tools/boats/build_citycat.py + paint_citycat.py: fitted to
// FERRY_SPOTS (the same 25 x 6.9 m, deck 1.32 m, the stern deck / saloon / foredeck / bonnet where this procedural boat
// has them, so the walk areas, the gates, the helm and the hull's collision all line up), the stern opened into a
// passenger deck with bench seats, clean CityCat wordmarks painted on (no operator marks), ~15k triangles, one material,
// one 2048 atlas (1024 / 512 on phones): ONE draw near (+ the destination sign and the name / number plates). Its far
// model is this file's (buildFar). makeFerryMesh still builds the procedural boat; once the GLB has loaded it replaces
// the near model (src/ferry/index.js swaps a boat nobody is standing on). ?ferrymodel=proc: the procedural boats only.
//
// Materials are the vehicles' own (src/assets.js vehicleMats: the vertex-coloured body with per-vertex roughness /
// metalness / clearcoat, the glass, the lamp lenses lit after dark) and the bus LED sign's: nothing new to compile.
import * as THREE from '../../vendor/three/three.module.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { vehicleMats } from '../assets.js';
import { liveryMesh, nextFleetIndex, fleetName } from './livery.js';
import { loadBoatGLB, glbBoat, boatMaterial, BOAT_MODEL_PROC } from './glbboat.js';
import { TERMINAL, planTerminalAccess } from './route.js';
export { TERMINAL, planTerminalAccess };

// ---- livery and surfaces: colour + [roughness, metalness, clearcoat] (bodyMat multiplies its 1 / 1 / 1 by these)
export const C = {
  hull: [0xf3f5f6, 0.32, 0.02, 0.7], navy: [0x14315f, 0.34, 0.05, 0.7], blue: [0x1f86c8, 0.34, 0.05, 0.7],
  boot: [0x1a2430, 0.6, 0, 0.2], anti: [0x5a2222, 0.8, 0, 0], deck: [0x3f4648, 0.92, 0, 0], deckLight: [0x8f9a9c, 0.85, 0, 0],
  cab: [0xf6f7f8, 0.3, 0.02, 0.75], roof: [0xe4e7e9, 0.55, 0.02, 0.2], frame: [0x2a3036, 0.45, 0.3, 0.3],
  steel: [0xc9cdd1, 0.22, 0.95, 0], rubber: [0x16181a, 0.9, 0, 0], grey: [0x9aa1a6, 0.6, 0.1, 0.1], dark: [0x23272b, 0.7, 0.1, 0],
  orange: [0xf36b12, 0.5, 0, 0.3], yellow: [0xf2c41c, 0.5, 0, 0.3], seat: [0x1f5f8f, 0.6, 0, 0.2], jet: [0x2e3237, 0.5, 0.4, 0],
  white: [0xffffff, 0.4, 0, 0.3], farGlass: [0x232c35, 0.12, 0.3, 0.9],   // (farGlass: the distant model's window band, glassy)
  // the fleet's own colours (2026-10-18, sampled from the owner's photos, overcast and sun): the royal blue of the band
  // and the bow wings (#0a3c9c in shade .. #1656aa in sun), the yellow of the roof's edge (#f2cf3a; the old flash's
  // orange was wrong), the steel strake at the deck's edge (#6f707a .. #7b838c)
  royal: [0x0a44a2, 0.3, 0.05, 0.8], flash: [0xf0b80c, 0.4, 0, 0.6], strake: [0x7a8189, 0.35, 0.6, 0.3],
  foredeck: [0x1f4bb6, 0.75, 0, 0.1], chin: [0x8e969d, 0.45, 0.3, 0.2],
  // (the stern from the photos: cream moulded seats on a navy non-slip deck, the yellow liferaft boxes; the windscreens
  //  and the wheelhouse glazing tinted dark, not mirror glass)
  seatCream: [0xe6e1d3, 0.55, 0, 0.25], deckNavy: [0x1f2a44, 0.92, 0, 0], tint: [0x141c24, 0.08, 0.35, 0.95],
};
const LAMP = { red: 0xff2a1a, green: 0x22ff55, white: 0xfff4e0 };
// deck heights / walkable areas in the ferry's frame (src/ferry/index.js walks you about on them)
export const FERRY_SPOTS = Object.freeze({
  deckY: 1.32,
  areas: [                                   // [x0, x1, z0, z1]: the stern deck, the saloon, the open foredeck
    [-2.85, 2.85, -12.0, -6.4], [-2.85, 2.85, -6.6, 2.3], [-2.85, 2.85, 2.1, 5.6],   // (overlapping: you walk through)
  ],
  // (2026-10-18, re-measured off the owner's photos: the bonnet over the bows is ~6.5 m, the open foredeck behind it
  //  ~4 m, the saloon ~8.6 m, the stern deck ~6 m; the wheelhouse on the roof over the saloon's front)
  helm: [0, 3.9, 0.2],                       // where you sit at the wheel (up in the wheelhouse: its floor found by a ray)
  helmReach: [0, 1.4],                       // the stair up to the wheelhouse: within ~1.8 m of this (x, z) on the saloon floor
  gates: [[3.3, 4.6], [-3.3, 4.6]],          // the boarding gates either side of the open foredeck (x, z)
  stern: [0, -12.2],                         // the swim step at the stern: climbing aboard from the water
  // (where the gate / inside-the-gate stand across, the rail ends for a jump, the glass you can't go through, where you
  //  step off beside the hull: per hull, src/ferry/kittycat.js has its own)
  gateX: 3.3, insideX: 2.2, bowZ: 5.2, sternZ: -11.2, glass: [-6.5, 2.0], stepX: 3.2, stepZ: [-11, 5.5],
  len: 25.0, wid: 6.9, height: 7.4,
});

// ---------------------------------------------------------------------------------------------- geometry helpers
// Each part is a non-indexed BufferGeometry with position / normal / color / aSurface; merged per material.
export class Acc {
  constructor() { this.p = []; this.n = []; this.c = []; this.s = []; }
  // a triangle facing away from `inside` (a point inside the solid it bounds)
  triOut(a, b, c, inside, col) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const gx = (a[0] + b[0] + c[0]) / 3 - inside[0], gy = (a[1] + b[1] + c[1]) / 3 - inside[1], gz = (a[2] + b[2] + c[2]) / 3 - inside[2];
    if (nx * gx + ny * gy + nz * gz < 0) this.tri(a, c, b, col); else this.tri(a, b, c, col);
  }
  quadOut(a, b, c, d, inside, col) { this.triOut(a, b, c, inside, col); this.triOut(a, c, d, inside, col); }
  tri(a, b, c, col) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    this.tri3(a, b, c, [nx, ny, nz], [nx, ny, nz], [nx, ny, nz], col);
  }
  tri3(a, b, c, na, nb, nc, col) {
    this.p.push(...a, ...b, ...c); this.n.push(...na, ...nb, ...nc);
    const k = new THREE.Color(col[0]);
    for (let i = 0; i < 3; i++) { this.c.push(k.r, k.g, k.b); this.s.push(col[1], col[2], col[3]); }
  }
  quad(a, b, c, d, col) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  box(cx, cy, cz, sx, sy, sz, col, ry = 0) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2, cr = Math.cos(ry), sr = Math.sin(ry);
    const P = (x, y, z) => [cx + x * cr + z * sr, cy + y, cz - x * sr + z * cr];
    const v = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(-hx, hy, -hz), P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz)];
    const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 4, 7, 3], [1, 2, 6, 5], [3, 7, 6, 2], [0, 1, 5, 4]];
    for (const q of f) this.quadOut(v[q[0]], v[q[1]], v[q[2]], v[q[3]], [cx, cy, cz], col);
  }
  // a tube between two points (rails, posts, masts)
  cyl(a, b, r, seg, col, caps = false) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d);
    const ax = new THREE.Vector3(...d).divideScalar(L || 1), up = Math.abs(ax.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(ax, up).normalize(), w = new THREE.Vector3().crossVectors(ax, u);
    const ring = (o, i) => { const t = i / seg * Math.PI * 2, c = Math.cos(t), s = Math.sin(t); return [o[0] + (u.x * c + w.x * s) * r, o[1] + (u.y * c + w.y * s) * r, o[2] + (u.z * c + w.z * s) * r, u.x * c + w.x * s, u.y * c + w.y * s, u.z * c + w.z * s]; };
    for (let i = 0; i < seg; i++) {
      const p0 = ring(a, i), p1 = ring(a, i + 1), q0 = ring(b, i), q1 = ring(b, i + 1);
      this.tri3(p0.slice(0, 3), q1.slice(0, 3), q0.slice(0, 3), p0.slice(3), q1.slice(3), q0.slice(3), col);
      this.tri3(p0.slice(0, 3), p1.slice(0, 3), q1.slice(0, 3), p0.slice(3), p1.slice(3), q1.slice(3), col);
      if (caps) { this.tri(a, p1.slice(0, 3), p0.slice(0, 3), col); this.tri(b, q0.slice(0, 3), q1.slice(0, 3), col); }
    }
  }
  // lofted surface through rings of points (each ring the same count); pick(i, j, centre) -> [acc, col] per face
  // (faces outward from each station's ring centre: the sections are convex-ish)
  loft(rings, pick, smoothN = true) {
    const R = rings.length, M = rings[0].length;
    const cen = rings.map(r => { const c = [0, 0, 0]; for (const p of r) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; } return [c[0] / r.length, c[1] / r.length, c[2] / r.length]; });
    // which way round the faces go (decided once, on the middle face, outward from its station's centre)
    const fn = (a, b, c) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; };
    let flipCount = 0, total = 0;
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < M - 1; j++) {
      const a = rings[i][j], b = rings[i + 1][j], c = rings[i + 1][j + 1], n = fn(a, b, c);
      const ref = [(cen[i][0] + cen[i + 1][0]) / 2, (cen[i][1] + cen[i + 1][1]) / 2, (cen[i][2] + cen[i + 1][2]) / 2];
      const g = [(a[0] + b[0] + c[0]) / 3 - ref[0], (a[1] + b[1] + c[1]) / 3 - ref[1], (a[2] + b[2] + c[2]) / 3 - ref[2]];
      if (Math.hypot(...n) > 1e-9) { total++; if (n[0] * g[0] + n[1] * g[1] + n[2] * g[2] < 0) flipCount++; }
    }
    const flip = flipCount > total / 2;
    // smooth normals: average of the adjacent face normals (per ring point)
    const N = rings.map(r => r.map(() => [0, 0, 0]));
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < M - 1; j++) {
      const a = rings[i][j], b = rings[i + 1][j], c = rings[i + 1][j + 1], n = fn(a, b, c), n2 = fn(a, c, rings[i][j + 1]);
      for (const [ii, jj] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]) { const t = N[ii][jj]; t[0] += n[0] + n2[0]; t[1] += n[1] + n2[1]; t[2] += n[2] + n2[2]; }
    }
    for (const r of N) for (const v of r) { const l = Math.hypot(...v) || 1; const k = flip ? -1 : 1; v[0] *= k / l; v[1] *= k / l; v[2] *= k / l; }
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < M - 1; j++) {
      const a = rings[i][j], b = rings[i + 1][j], c = rings[i + 1][j + 1], d = rings[i][j + 1];
      const ctr = [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, (a[2] + b[2] + c[2] + d[2]) / 4];
      const [acc, col] = pick(i, j, ctr);
      if (!acc) continue;
      const Na = N[i][j], Nb = N[i + 1][j], Nc = N[i + 1][j + 1], Nd = N[i][j + 1];
      if (smoothN) {
        if (flip) { acc.tri3(a, c, b, Na, Nc, Nb, col); acc.tri3(a, d, c, Na, Nd, Nc, col); }
        else { acc.tri3(a, b, c, Na, Nb, Nc, col); acc.tri3(a, c, d, Na, Nc, Nd, col); }
      } else if (flip) { acc.tri(a, c, b, col); acc.tri(a, d, c, col); } else { acc.tri(a, b, c, col); acc.tri(a, c, d, col); }
    }
  }
  // a flat cap through a ring (convex-ish): a fan from its centroid, facing `out` ([x, y, z] direction)
  cap(ring, col, out) {
    const c = [0, 0, 0]; for (const p of ring) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; } c[0] /= ring.length; c[1] /= ring.length; c[2] /= ring.length;
    const inside = [c[0] - out[0], c[1] - out[1], c[2] - out[2]];
    for (let j = 0; j < ring.length; j++) this.triOut(c, ring[j], ring[(j + 1) % ring.length], inside, col);
  }
  // an extruded plan polygon [[x, z]...] (convex) from y0 to y1, top / sides / bottom each their colour
  slab(poly, y0, y1, top, side, bottom) {
    const n = poly.length;
    let cx = 0, cz = 0; for (const p of poly) { cx += p[0]; cz += p[1]; } cx /= n; cz /= n;
    const mid = [cx, (y0 + y1) / 2, cz];
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      this.quadOut([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], mid, typeof side === 'function' ? side(a, b) : side);
    }
    for (let i = 1; i < n - 1; i++) {
      this.triOut([poly[0][0], y1, poly[0][1]], [poly[i + 1][0], y1, poly[i + 1][1]], [poly[i][0], y1, poly[i][1]], [cx, y1 - 1, cz], top);
      if (bottom) this.triOut([poly[0][0], y0, poly[0][1]], [poly[i][0], y0, poly[i][1]], [poly[i + 1][0], y0, poly[i + 1][1]], [cx, y0 + 1, cz], bottom);
    }
  }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aSurface', new THREE.Float32BufferAttribute(this.s, 3));
    g.computeBoundingSphere();
    return g;
  }
  get tris() { return this.p.length / 9; }
}

// ---------------------------------------------------------------------------------------------- the CityCat
const lerp = (a, b, t) => a + (b - a) * t;
// piecewise-linear profile through [z, value] keys
export const prof = keys => z => { if (z <= keys[0][0]) return keys[0][1]; for (let i = 1; i < keys.length; i++) if (z <= keys[i][0]) { const [z0, v0] = keys[i - 1], [z1, v1] = keys[i]; return lerp(v0, v1, (z - z0) / (z1 - z0)); } return keys[keys.length - 1][1]; };

// the layout along the boat (z: the stern -12.5, the bow +12.6), both generations
const XS = 3.47;                       // the side skin (the band, the bulwarks, the saloon's sides)
const STRAKE = 1.14;                   // the steel strake's top: the blue starts here
const SAL0 = -6.6, SAL1 = 2.0;         // the saloon (enclosed)
const BON = 6.0, BOW = 12.6;           // the bonnet over the bows: from its back wall to the bow face
const ROOF = 3.78;                     // the saloon roof
// the bonnet's shape at z: half width, the outer top edge, the wing's inner edge (x, y), the crease, the crown
function bonnetAt(z) {
  const t = (z - BON) / (BOW - BON);
  const hw = prof([[BON, 3.48], [11.2, 3.48], [12.2, 3.36], [BOW, 3.2]])(z);
  const yE = lerp(2.22, 1.76, t), ww = lerp(0.7, 1.42, t), xW = hw - ww, yW = yE + lerp(0.12, 0.24, t);
  const xC = lerp(0.7, xW, Math.min(1, t * 1.1)), yR = yW + lerp(0.26, 0.05, t);
  return { t, hw, yE, xW, yW, xC, yR, yTop: yR + 0.03 };
}
// the gen's measures: the window sill (z), where the windows end aft, the window top, the yellow's top, the roof's front
function genSpec(gen) {
  if (gen === 3) return {
    // (Baneraba II: the sill level forward, dipping deep under the aft windows, rising steeply at their end)
    sill: prof([[SAL0, 2.3], [-5.6, 2.3], [-5.3, 1.78], [-4.6, 1.7], [-2.9, 1.72], [-2.1, 2.22], [1.2, 2.26], [SAL1, 2.75]]),
    winAft: -5.45, winTop: 3.26, yelTop: 3.7, fin: 1.2, finTop: 2.75, roofFront: 5.3, mull: [-3.6, -0.9], tail: 0,
  };
  return {
    // (Kurilpa / Tugulawa / Tunamun: a level sill, the windows ending aft in a raked tail, more mullions)
    sill: () => 2.42, winAft: -5.0, winTop: 3.36, yelTop: 3.7, fin: 1.1, finTop: 3.1, roofFront: 3.35, mull: [-3.55, -2.1, -0.65, 0.8], tail: 0.85,
  };
}

function buildNear(gen) {
  const body = new Acc(), glass = new Acc(), lamp = new Acc();
  const G = genSpec(gen), G3 = gen === 3, dY = FERRY_SPOTS.deckY;
  const HX = 2.6;                                         // demi-hull centres at x = +-2.6
  // ---- the two hulls: lofted sections stern -> bow, a fine raked stem, white to the strake
  const keel = prof([[-12.5, -0.82], [6, -0.86], [9.5, -0.62], [11.6, -0.05], [12.5, 0.55]]);
  const halfW = prof([[-12.5, 0.80], [5, 0.82], [8.5, 0.66], [10.8, 0.38], [12.1, 0.12], [12.6, 0.02]]);
  const sheer = prof([[-12.5, 1.02], [6, 1.04], [12.6, 1.1]]);
  const zs = [-12.5, -11.8, -9, -5, -1, 3, 6, 8, 9.5, 10.6, 11.4, 12.0, 12.4, 12.6];
  for (const side of [1, -1]) {
    const rings = zs.map(z => {
      const k = keel(z), w = halfW(z), s = sheer(z), x0 = side * HX, o = side;   // o: outward
      // inner sheer -> inner side -> keel -> outer side (chine, boot top, flare) -> outer sheer
      return [
        [x0 - o * w * 0.92, s - 0.05, z], [x0 - o * w, 0.3, z], [x0 - o * w * 0.8, k * 0.55 + 0.02, z], [x0, k, z],
        [x0 + o * w * 0.8, k * 0.55 + 0.02, z], [x0 + o * w, -0.06, z], [x0 + o * w * 1.01, 0.14, z], [x0 + o * w * 1.06, s, z],
      ];
    });
    // rows: 0-2 inner, 3 bottom, 4 antifouling, 5 the dark boot top, 6 white topsides
    body.loft(rings, (i, j) => [body, j === 4 ? C.anti : j === 5 ? C.boot : C.hull]);
    for (let i = 0; i < rings.length - 1; i++) {          // the hull's top, inner sheer to outer sheer
      const a = rings[i][0], b = rings[i][7], c = rings[i + 1][7], d = rings[i + 1][0];
      body.quadOut(a, b, c, d, [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2 - 1, (a[2] + c[2]) / 2], C.hull);
    }
    body.cap(rings[0], C.hull, [0, 0, -1]);               // transom
    body.box(side * HX, 0.35, -12.62, 1.0, 0.55, 0.3, C.jet);   // the water-jet units under the transom
    // the steel strake along the deck's edge, stern to the bow's shoulder (the photos' grey line under the blue)
    body.box(side * (XS + 0.02), STRAKE - 0.07, -0.5, 0.07, 0.14, 23.9, C.strake);
  }
  // ---- the bridge deck between / over the hulls, aft of the bonnet: a dark non-slip deck
  body.slab([[-3.45, -12.45], [3.45, -12.45], [3.45, BON + 0.05], [-3.45, BON + 0.05]], 0.78, dY, C.deck, C.cab, C.hull);
  // under the bonnet: the wet deck between the bows, its front edge the steel chin line across the bow
  body.slab([[-3.45, BON], [3.45, BON], [3.45, 11.9], [3.18, BOW - 0.04], [-3.18, BOW - 0.04], [-3.45, 11.9]], 0.82, STRAKE, C.hull, C.strake, C.hull);

  // ---- the bonnet over the bows: lofted sections, sharp creases (white crown, white chamfers, blue wings and sides)
  const bz = [BON, 7.4, 8.8, 10.2, 11.2, 11.9, 12.35, BOW];
  const bRings = bz.map(z => {
    const b = bonnetAt(z);
    return [[b.hw, STRAKE, z], [b.hw, b.yE, z], [b.xW, b.yW, z], [b.xC, b.yR, z], [0, b.yTop, z],
      [-b.xC, b.yR, z], [-b.xW, b.yW, z], [-b.hw, b.yE, z], [-b.hw, STRAKE, z]];
  });
  body.loft(bRings, (i, j) => [body, j <= 1 || j >= 6 ? C.royal : C.cab], false);
  body.cap(bRings[0], C.cab, [0, 0, -1]);                 // its back wall, facing the open foredeck
  { // the bow face: the blue wings' ends, the white centre over the grey chin
    const b = bonnetAt(BOW), F = bRings[bRings.length - 1], ins = [0, 1.3, BOW - 2], chinY = STRAKE + 0.2;
    for (const s of [1, -1]) body.quadOut([s * b.hw, STRAKE, BOW], [s * b.hw, b.yE, BOW], [s * b.xW, b.yW, BOW], [s * b.xW, STRAKE, BOW], ins, C.royal);
    body.quadOut([b.xW, chinY, BOW], [b.xW, b.yW, BOW], [-b.xW, b.yW, BOW], [-b.xW, chinY, BOW], ins, C.cab);
    body.triOut(F[2], F[3], F[4], ins, C.cab); body.triOut(F[4], F[5], F[6], ins, C.cab); body.triOut(F[2], F[4], F[6], ins, C.cab);
    body.quadOut([b.xW, STRAKE, BOW - 0.02], [b.xW, chinY, BOW - 0.02], [-b.xW, chinY, BOW - 0.02], [-b.xW, STRAKE, BOW - 0.02], ins, C.chin);
    // the twin headlights in each bow (lit after dark), a dark ring round each
    for (const s of [1, -1]) for (const dx of [0.3, 0.66]) {
      const x = s * (b.hw - dx), y = STRAKE + 0.24;
      body.cyl([x, y, BOW - 0.02], [x, y, BOW + 0.03], 0.13, 8, C.dark, true);
      lamp.cyl([x, y, BOW + 0.02], [x, y, BOW + 0.05], 0.095, 8, [LAMP.white, 0.3, 0, 0], true);
    }
    // the plain blue plate on the crown (where the real boats wear the council's crest: none here) on a white border
    const p = bonnetAt(11.25);
    body.box(0, p.yTop + 0.012, 11.25, 1.12, 0.02, 0.6, C.white);
    body.box(0, p.yTop + 0.026, 11.25, 1.04, 0.02, 0.52, C.royal);
  }

  // ---- the stern deck's bulwarks: blue outside, white inside, the open stern between them (the swim step)
  const bulTop = dY + 1.06;
  for (const s of [1, -1]) {
    body.box(s * XS, (STRAKE + bulTop) / 2, (-12.4 + SAL0) / 2, 0.05, bulTop - STRAKE, SAL0 + 12.4, C.royal);
    body.box(s * (XS - 0.05), (dY + bulTop) / 2, (-12.4 + SAL0) / 2, 0.04, bulTop - dY, SAL0 + 12.4, C.cab);
    body.box(s * 2.25, (dY + bulTop) / 2, -12.42, 2.4, bulTop - dY, 0.05, C.royal);   // the transom's corners
    // the open foredeck's bulwarks: blue, open at the boarding gate; under the gate only the deck's edge
    const fTop = dY + 0.9, g0 = 4.0, g1 = 5.2;
    // (aft of the gate its top sweeps up to the saloon's front corner: the photos' blue fin)
    const panel = (x, z0, z1, yA, yB0, yB1, col) => body.quadOut([x, yA, z0], [x, yA, z1], [x, yB1, z1], [x, yB0, z0], [0, yA, (z0 + z1) / 2], col);
    for (const [z0, z1, t0] of [[SAL1 - 0.05, g0, G.finTop - 0.15], [g1, BON, fTop]]) {
      for (const xx of [s * (XS + 0.025), s * (XS - 0.07)]) panel(xx, z0, z1, STRAKE, t0, fTop, xx === s * (XS + 0.025) ? C.royal : C.cab);
      body.quadOut([s * (XS + 0.025), t0, z0], [s * (XS - 0.07), t0, z0], [s * (XS - 0.07), fTop, z1], [s * (XS + 0.025), fTop, z1], [0, 0, (z0 + z1) / 2], C.royal);
    }
    body.box(s * XS, (STRAKE + dY) / 2, (g0 + g1) / 2, 0.05, dY - STRAKE, g1 - g0, C.royal);
    // the rail along its top, the gate's yellow-topped posts and its bar
    for (const [z0, z1] of [[SAL1, g0], [g1, BON]]) {
      body.cyl([s * (XS - 0.03), dY + 1.04, z0], [s * (XS - 0.03), dY + 1.04, z1], 0.03, 5, C.steel);
      body.cyl([s * (XS - 0.03), fTop, z1], [s * (XS - 0.03), dY + 1.04, z1], 0.025, 4, C.steel);
    }
    for (const z of [g0, g1]) body.cyl([s * (XS - 0.03), dY, z], [s * (XS - 0.03), dY + 1.9, z], 0.045, 6, C.yellow);
    body.cyl([s * (XS - 0.03), dY + 0.95, g0], [s * (XS - 0.03), dY + 0.95, g1], 0.03, 5, C.yellow);
    // the stern deck: a rail on the bulwark, across the stern beside the swim step
    body.cyl([s * (XS - 0.03), bulTop + 0.02, -12.35], [s * (XS - 0.03), bulTop + 0.02, SAL0 - 0.1], 0.035, 5, C.steel);
    body.cyl([s * 1.05, bulTop + 0.02, -12.4], [s * (XS - 0.03), bulTop + 0.02, -12.4], 0.035, 5, C.steel);
    // bollards, a life ring on the stern bulwark
    body.cyl([s * 2.9, dY, -11.6], [s * 2.9, dY + 0.35, -11.6], 0.1, 6, C.dark, true);
    body.box(s * (XS - 0.08), dY + 0.62, -10.6, 0.06, 0.56, 0.56, C.orange);
  }

  // ---- the saloon: lofted rings stern -> front; the blue band to the sill, the window band (glass between the mullions),
  // the yellow roof edge, the white roof
  const ring = (z, sill, zTop = z) => {
    const P = (x, y, zz = z) => [x, y, zz];
    return [P(XS, STRAKE), P(XS, sill), P(XS - 0.06, G.winTop, zTop), P(XS - 0.24, G.yelTop, zTop), P(XS - 0.52, ROOF, zTop),
      P(-XS + 0.52, ROOF, zTop), P(-XS + 0.24, G.yelTop, zTop), P(-XS + 0.06, G.winTop, zTop), P(-XS, sill), P(-XS, STRAKE)];
  };
  const st = new Set([SAL0, SAL0 + 0.1, G.winAft, G.fin, SAL1 - 0.15, SAL1]);
  for (const k of [-5.3, -4.6, -2.9, -2.1]) if (G3) st.add(k);
  for (const m of G.mull) { st.add(m - 0.07); st.add(m + 0.07); }
  const cz = [...st].sort((a, b) => a - b);
  // (the front leans back: its foot 0.45 m forward of its top, the photos' raked saloon front)
  const RAKE = 0.45;
  const sRings = cz.map(z => (z === SAL1 ? ring(SAL1 + RAKE, G.sill(z), SAL1) : ring(z, G.sill(z))));
  // (the 2nd gen's windows end aft in a raked tail: one more ring there, its top swept aft)
  if (G.tail) { const k = cz.indexOf(G.winAft); sRings.splice(k, 0, ring(G.winAft - 0.001, G.sill(G.winAft), G.winAft - G.tail)); cz.splice(k, 0, G.winAft - 0.001); }
  // rows: 0 / 8 the blue band, 1 / 7 the window band, 2 / 6 the yellow edge, 3 / 5 the roof's rounded edge, 4 the roof
  body.loft(sRings, (i, j, ctr) => {
    if (j === 0 || j === 8) return [body, C.royal];
    if (j === 2 || j === 6) return [body, C.flash];
    if (j === 3 || j === 4 || j === 5) return [body, C.roof];
    const z = ctr[2];
    if (z < G.winAft - 0.05 && !(G.tail && i === cz.indexOf(G.winAft - 0.001))) return [body, C.cab];   // aft of the windows: white
    if (z > G.fin) return [body, G3 ? C.cab : C.royal];   // the front corner: the blue sweeps up it (2nd gen), a white post (3rd)
    return G.mull.some(m => Math.abs(z - m) < 0.08) ? [body, C.frame] : [glass, C.white];
  }, false);
  body.cap(sRings[0], C.cab, [0, 0, -1]);
  // the saloon's front: white, the tinted screens either side of the door, the door's glass
  const fr = sRings[sRings.length - 1], sill1 = G.sill(SAL1);
  const fz = y => SAL1 + 0.012 + (y <= sill1 ? RAKE : RAKE * (1 - (y - sill1) / (G.winTop - sill1)));   // (the face's z at a height)
  body.cap(fr, C.cab, [0, 0, 1]);
  const pane = (x0, x1, y0, y1, acc = body, col = C.tint) => acc.quadOut([x0, y0, fz(y0)], [x1, y0, fz(y0)], [x1, y1, fz(y1)], [x0, y1, fz(y1)], [0, 2, -3], col);
  for (const s of [1, -1]) pane(s * 0.85, s * 3.0, sill1 + 0.05, G.winTop - 0.12);
  pane(-0.6, 0.6, dY + 0.05, sill1, glass, C.white); pane(-0.6, 0.6, sill1, G.winTop - 0.25, glass, C.white);
  // the stern bulkhead's double glass door onto the stern deck
  glass.quadOut([-0.95, dY + 0.08, SAL0 - 0.01], [0.95, dY + 0.08, SAL0 - 0.01], [0.95, 3.0, SAL0 - 0.01], [-0.95, 3.0, SAL0 - 0.01], [0, 2, 0], C.white);
  body.box(0, 3.08, SAL0 - 0.02, 2.0, 0.08, 0.04, C.frame);
  // (the 2nd gen's small dark window low down aft of the band)
  if (!G3) for (const s of [1, -1]) body.box(s * (XS + 0.005), 2.05, -5.75, 0.02, 0.34, 0.5, C.tint);

  // ---- the roof carried forward over the open foredeck (the wheelhouse's base): its edge yellow, as the saloon's
  const rf = G.roofFront, roofPoly = [[-XS + 0.06, SAL1 - 0.05], [XS - 0.06, SAL1 - 0.05], [XS - 0.06, rf - 0.9], [XS - 0.6, rf - 0.15], [2.2, rf], [-2.2, rf], [-XS + 0.6, rf - 0.15], [-XS + 0.06, rf - 0.9]];
  // (the 3rd gen's canopy over the open foredeck is edged white: its yellow is the plinth's line)
  body.slab(roofPoly, G.winTop, ROOF, C.roof, (a, b) => (G3 || (Math.abs(a[1] - b[1]) < 0.01 && a[1] < SAL1) ? C.cab : C.flash), C.cab);
  if (G3) for (const s of [1, -1]) body.cyl([s * (XS - 0.25), dY, rf - 0.7], [s * (XS - 0.25), G.winTop, rf - 0.7], 0.06, 6, C.cab);   // its front posts
  // ---- aft: the 2nd gen's roof overhangs the stern deck on four posts; the 3rd's stops at the saloon
  if (!G3) {
    body.slab([[-3.2, -8.3], [3.2, -8.3], [3.2, SAL0 + 0.02], [-3.2, SAL0 + 0.02]], ROOF - 0.16, ROOF, C.roof, C.cab, C.cab);
    for (const [x, z] of [[2.95, -8.1], [-2.95, -8.1]]) body.cyl([x, dY, z], [x, ROOF - 0.15, z], 0.06, 6, C.steel);
  }

  // ---- the wheelhouse
  let whTop;
  if (!G3) {
    // the 2nd gen's: small and rounded, white under wrap-round dark glazing, a white visor over it
    const whRing = (z, f) => {
      const sx = 1 - 0.35 * f * f, rake = 0.75 * f, top = 4.95;
      const P = (x, y) => [x * sx, y, z - rake * Math.max(0, (y - 4.15) / (top - 4.15))];
      return [P(1.6, ROOF - 0.05), P(1.62, 4.12), P(1.52, 4.75), P(1.3, 4.95), P(-1.3, 4.95), P(-1.52, 4.75), P(-1.62, 4.12), P(-1.6, ROOF - 0.05)];
    };
    const whZ = [[-0.8, 0], [0.4, 0], [1.6, 0], [2.1, 0.3], [2.55, 0.7], [2.8, 1.0]];
    const whRings = whZ.map(([z, f]) => whRing(z, f));
    body.loft(whRings, (i, j) => [body, j === 1 || j === 5 ? (i === 0 ? C.frame : C.tint) : j >= 2 && j <= 4 ? C.roof : C.cab]);
    body.cap(whRings[0], C.cab, [0, 0, -1]);
    body.cap(whRings[whRings.length - 1], C.cab, [0, 0.4, 1]);
    body.slab([[-1.55, 0.1], [1.55, 0.1], [1.55, 2.5], [1.1, 3.15], [-1.1, 3.15], [-1.55, 2.5]], 4.93, 5.0, C.cab, C.cab, C.cab);   // the visor
    whTop = 5.0;
    lamp.box(1.6, 4.55, 1.9, 0.1, 0.16, 0.28, [LAMP.red, 0.3, 0, 0]);
    lamp.box(-1.6, 4.55, 1.9, 0.1, 0.16, 0.28, [LAMP.green, 0.3, 0, 0]);
  } else {
    // the 3rd gen's: a white plinth on the roof (a blue stripe and a yellow line round it), the big angular wheelhouse
    // glazed dark all round, its windows leaning out, a white hardtop overhanging it
    const pl = [[-2.55, -2.6], [2.55, -2.6], [2.55, 3.4], [1.9, 4.8], [-1.9, 4.8], [-2.55, 3.4]];
    body.slab(pl, ROOF, 3.88, C.cab, C.cab, null);
    body.slab(pl, 3.88, 4.1, C.cab, C.royal, null);
    body.slab(pl, 4.1, 4.2, C.cab, C.cab, null);
    body.slab(pl, 4.2, 4.27, C.cab, C.flash, null);
    const wl = [[-1.8, -0.9], [1.8, -0.9], [1.8, 2.5], [1.25, 3.55], [-1.25, 3.55], [-1.8, 2.5]];
    body.slab(wl, 4.27, 4.85, C.cab, C.cab, null);
    // (the glazing: each side a quad leaning out 0.12 m at the top)
    const yA = 4.85, yB = 5.5, lean = 0.12, cx = 0, czc = 1.2;
    for (let i = 0; i < wl.length; i++) {
      const a = wl[i], b = wl[(i + 1) % wl.length];
      const out = p => { const dx = p[0] - cx, dz = p[1] - czc, l = Math.hypot(dx, dz) || 1; return [p[0] + dx / l * lean, p[1] + dz / l * lean]; };
      const a2 = out(a), b2 = out(b);
      body.quadOut([a[0], yA, a[1]], [b[0], yA, b[1]], [b2[0], yB, b2[1]], [a2[0], yB, a2[1]], [cx, 5, czc], i === 0 ? C.cab : C.tint);
    }
    body.slab([[-2.15, -1.5], [2.15, -1.5], [2.15, 2.8], [1.45, 4.15], [-1.45, 4.15], [-2.15, 2.8]], yB, 5.68, C.cab, C.cab, C.roof);   // the hardtop
    whTop = 5.68;
    lamp.box(1.93, 5.0, 2.6, 0.1, 0.16, 0.28, [LAMP.red, 0.3, 0, 0]);
    lamp.box(-1.93, 5.0, 2.6, 0.1, 0.16, 0.28, [LAMP.green, 0.3, 0, 0]);
    // the liferafts on the roof aft of the plinth: yellow boxes stacked on a rack
    for (const s of [1, -1]) for (const k of [0, 1]) body.box(s * 1.3, ROOF + 0.2 + k * 0.34, -4.0, 1.1, 0.32, 1.25, C.yellow);
  }
  // the mast and radar on the wheelhouse roof, the masthead light; a dome
  body.cyl([0, whTop, -0.3], [0, whTop + 1.9, -0.3], 0.06, 6, C.white);
  body.box(0, whTop + 1.0, -0.3, 1.1, 0.08, 0.08, C.white);                    // the crossbar
  body.box(0, whTop + 0.17, 0.3, 1.4, 0.12, 0.3, C.dark);                     // radar bar
  body.box(0, whTop + 0.05, 0.3, 0.26, 0.12, 0.26, C.grey);
  body.cyl([0.6, whTop, 1.4], [0.6, whTop + 0.35, 1.4], 0.13, 8, C.white, true);
  for (const s of [1, -1]) body.cyl([s * 0.5, whTop + 1.0, -0.3], [s * 0.55, whTop + 2.1, -0.3], 0.015, 3, C.white);   // whip aerials
  lamp.box(0, whTop + 1.95, -0.3, 0.16, 0.16, 0.16, [LAMP.white, 0.3, 0, 0]);
  // ---- the destination sign frames (the lit faces are their own mesh: setFerrySign)
  const sf = G3 ? [0, 4.08, 4.86] : [0, ROOF + 0.2, rf - 0.2], sb = G3 ? [0, 3.52, SAL0 - 0.08] : [0, ROOF - 0.32, -8.36];
  body.box(sf[0], sf[1], sf[2], 2.0, 0.36, 0.12, C.dark);
  body.box(sb[0], sb[1], sb[2], 2.3, 0.42, 0.1, C.dark);
  // ---- roof kit: air-con units and hatches (the aerial photo's roof)
  for (const z of [-5.2, -2.3]) body.box(G3 ? 0 : 1.2, ROOF + 0.18, z, 1.3, 0.36, 1.0, C.grey);
  if (!G3) body.box(-1.2, ROOF + 0.18, -4.0, 1.3, 0.36, 1.0, C.grey);
  // ---- stern deck: the yellow liferaft boxes on the transom (2nd gen), the seats, the swim step
  if (!G3) for (const s of [1, -1]) {
    body.box(s * 1.75, bulTop + 0.3, -12.25, 1.45, 0.58, 0.6, C.yellow);
    body.box(s * 1.75, bulTop - 0.02, -12.25, 1.2, 0.06, 0.5, C.steel);
  }
  body.slab([[-3.42, -12.4], [3.42, -12.4], [3.42, SAL0 - 0.02], [-3.42, SAL0 - 0.02]], dY, dY + 0.01, C.deckNavy, C.deckNavy);   // (navy non-slip)
  for (const x of [-2.25, -1.45, 1.45, 2.25]) for (const z of [-8.6, -10.2]) {   // cream moulded seats in rows, steel legs
    body.box(x, dY + 0.44, z, 0.68, 0.06, 0.5, C.seatCream); body.box(x, dY + 0.74, z + 0.26, 0.68, 0.56, 0.06, C.seatCream);
    body.box(x, dY + 0.21, z, 0.08, 0.42, 0.4, C.steel);
  }
  body.box(0, 0.62, -12.75, 1.6, 0.08, 0.6, C.deckLight);
  // ---- the saloon floor and seats seen through the glass (dark, low)
  for (let z = -5.6; z <= 1.0; z += 1.2) for (const x of [-2.2, -1.1, 1.1, 2.2]) body.box(x, dY + 0.42, z, 0.95, 0.85, 0.5, C.seat);
  body.box(0, dY + 0.01, -2.3, 6.4, 0.02, 8.6, C.deckLight);
  // ---- the stern light, the deck floodlights
  lamp.box(0, ROOF - 0.38, G3 ? SAL0 - 0.06 : -8.34, 0.2, 0.12, 0.08, [LAMP.white, 0.3, 0, 0]);
  if (!G3) for (const x of [1.6, -1.6]) lamp.box(x, ROOF - 0.18, -7.5, 0.5, 0.04, 0.2, [LAMP.white, 0.3, 0, 0]);
  return { body, glass, lamp, sf, sb };
}

// the distant ferry: one draw (~260 triangles)
function buildFar(gen) {
  const a = new Acc(), G = genSpec(gen), G3 = gen === 3, dY = FERRY_SPOTS.deckY;
  for (const s of [1, -1]) {
    a.slab([[s * 2.6 - 0.8, -12.5], [s * 2.6 + 0.85, -12.5], [s * 2.6 + 0.8, 8.5], [s * 2.6, 12.5], [s * 2.6 - 0.8, 8.5]], -0.6, STRAKE, C.hull, C.hull);
    a.box(s * XS, (STRAKE + dY + 1.06) / 2, (-12.45 + SAL0) / 2, 0.05, dY + 1.06 - STRAKE, SAL0 + 12.45, C.royal);   // the stern bulwarks
    a.box(s * XS, (STRAKE + dY + 0.9) / 2, (SAL1 + BON) / 2, 0.05, dY + 0.9 - STRAKE, BON - SAL1, C.royal);       // the foredeck's
    a.box(s * 2.9, 1.86, 9.4, 1.2, 0.04, 6.2, C.royal);                                                              // the bow wings
  }
  a.slab([[-3.45, -12.45], [3.45, -12.45], [3.45, BON], [-3.45, BON]], 0.78, dY, C.deck, C.hull);
  a.slab([[-3.48, BON], [3.48, BON], [3.48, 11.2], [3.2, BOW], [-3.2, BOW], [-3.48, 11.2]], 0.8, 1.84, C.cab, C.royal);   // the bonnet
  const sill = G3 ? 2.2 : 2.42, sal = [[-XS, SAL0], [XS, SAL0], [XS, SAL1], [-XS, SAL1]];
  a.slab(sal, dY, sill, C.roof, C.royal);
  a.slab(sal, sill, G.winTop, C.roof, C.farGlass);
  a.slab([[-XS, G3 ? SAL0 : -8.3], [XS, G3 ? SAL0 : -8.3], [XS, G.roofFront - 0.6], [2.2, G.roofFront], [-2.2, G.roofFront], [-XS, G.roofFront - 0.6]], G.winTop, ROOF, C.roof, C.flash);
  if (G3) {
    a.slab([[-2.55, -2.6], [2.55, -2.6], [2.55, 3.4], [1.9, 4.8], [-1.9, 4.8], [-2.55, 3.4]], ROOF, 4.27, C.cab, C.royal);
    a.slab([[-1.8, -0.9], [1.8, -0.9], [1.8, 2.5], [1.25, 3.55], [-1.25, 3.55], [-1.8, 2.5]], 4.27, 5.5, C.cab, C.farGlass);
    a.slab([[-2.15, -1.5], [2.15, -1.5], [2.15, 2.8], [1.45, 4.15], [-1.45, 4.15], [-2.15, 2.8]], 5.5, 5.68, C.cab, C.cab);
  } else {
    a.slab([[-1.6, -0.8], [1.6, -0.8], [1.6, 2.0], [1.0, 2.8], [-1.0, 2.8], [-1.6, 2.0]], ROOF, 4.95, C.cab, C.farGlass);
    a.box(0, 4.97, 1.6, 3.1, 0.07, 3.1, C.cab);
  }
  a.box(0, (G3 ? 5.68 : 4.95) + 0.9, -0.3, 0.12, 1.9, 0.12, C.white);
  return a;
}

const GEOS = new Map();
function geometries(gen = 2) {
  let GEO = GEOS.get(gen);
  if (GEO) return GEO;
  const n = buildNear(gen), f = buildFar(gen);
  GEO = { body: n.body.geo(), glass: n.glass.geo(), lamp: n.lamp.geo(), far: f.geo(), tris: { near: n.body.tris + n.glass.tris + n.lamp.tris, far: f.tris } };
  // the glass: no colour / surface (glassMat)
  GEO.glass.deleteAttribute('color'); GEO.glass.deleteAttribute('aSurface');
  GEO.lamp.deleteAttribute('aSurface');
  // the sign faces: front (on the roof's front) and back (aft)
  const sg = [];
  const front = new THREE.PlaneGeometry(1.85, 0.28); front.translate(n.sf[0], n.sf[1], n.sf[2] + 0.065); sg.push(front);
  const back = new THREE.PlaneGeometry(2.1, 0.32); back.rotateY(Math.PI); back.translate(n.sb[0], n.sb[1], n.sb[2] - 0.055); sg.push(back);
  GEO.sign = mergeGeometries(sg);
  GEOS.set(gen, GEO);
  return GEO;
}
export function ferryTris(gen = 2) { return geometries(gen).tris; }

// ---- the destination sign: an orange LED panel (the bus sign's material set-up: the same program)
const signMats = new Map();
function signMaterial(text) {
  let m = signMats.get(text);
  if (m) return m;
  let tex = null;
  if (typeof document !== 'undefined') {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#0b0b0b'; g.fillRect(0, 0, 512, 64);
    g.font = 'bold 40px "Courier New", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#ff9a1a'; g.fillText(text, 256, 34, 496);
    // the LED dot screen
    g.fillStyle = 'rgba(0,0,0,0.35)'; for (let y = 0; y < 64; y += 4) g.fillRect(0, y, 512, 1); for (let x = 0; x < 512; x += 4) g.fillRect(x, 0, 1, 64);
    tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  }
  m = new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : 0xff9a1a, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  signMats.set(text, m);
  return m;
}
export function setFerrySign(g, text) {
  const u = g.userData;
  if (!u.signMesh || u.signText === text) return;
  u.signText = text; u.signMesh.material = signMaterial(text);
}

export function makeFerryMesh(gen = 0) {
  let fleet = nextFleetIndex();
  if (gen && (fleet % 2 ? 3 : 2) !== gen) fleet++;          // (a generation asked for: a name from that generation's half)
  gen ||= fleet % 2 ? 3 : 2;                              // (the fleet alternates: both generations on the river)
  const G = geometries(gen), M = vehicleMats;
  const g = new THREE.Group(); g.name = 'citycat';
  const near = new THREE.Group(); near.name = 'citycat_near';
  const body = new THREE.Mesh(G.body, M.bodyMat); body.castShadow = true; body.receiveShadow = true; body.name = 'citycat_body';
  const glass = new THREE.Mesh(G.glass, M.glassMat); glass.castShadow = false; glass.name = 'citycat_glass';
  const lamp = new THREE.Mesh(G.lamp, M.lampMat); lamp.name = 'citycat_lamps';
  const sign = new THREE.Mesh(G.sign, signMaterial('CITYCAT')); sign.name = 'citycat_sign';
  near.add(body, glass, lamp, sign);
  // the lettering (src/ferry/livery.js: one shared atlas, one draw): CityCat along each bow wing (reading toward the bow
  // on the starboard wing, toward the stern on the port: the letters' tops inboard), CityCat small aft on the blue, the
  // name forward on the blue, the rego aft, the motto across the bow's crown
  const words = [];
  for (const s of [1, -1]) {
    const b = bonnetAt(9.3), x = s * (b.hw + b.xW) / 2, y = (b.yE + b.yW) / 2 + 0.012;
    const n = [s * (b.yW - b.yE), b.hw - b.xW, 0.05];      // (the wing's normal: outward and up)
    words.push({ key: 'citycat', n, up: [-s, 0, 0], at: [x, y, 9.3], h: 0.92 });
    const n2 = s > 0 ? 'px' : 'nx', xo = s * (XS + 0.03);
    words.push({ key: 'citycat', n: n2, at: [xo, gen === 3 ? 1.78 : 1.86, gen === 3 ? -8.6 : -9.0], h: gen === 3 ? 0.66 : 0.6 });
    words.push({ key: 'name', n: n2, at: [xo, 1.72, 3.0], h: 0.3 });
    words.push({ key: 'rego', n: n2, at: [xo, 2.1, -11.85], h: 0.2 });
  }
  { const b = bonnetAt(12.0); words.push({ key: 'motto', n: [0, 1, 0.06], up: [0, 0, -1], at: [0, b.yTop + 0.012, 12.0], h: 0.24 }); }
  const lettering = liveryMesh(words, fleet);
  if (lettering) near.add(lettering);
  const far = new THREE.Mesh(G.far, M.bodyMat); far.name = 'citycat_far'; far.castShadow = false; far.receiveShadow = true; far.visible = false;
  g.add(near, far);
  g.userData = { len: FERRY_SPOTS.len, wid: FERRY_SPOTS.wid, height: FERRY_SPOTS.height, near, far, signMesh: sign, signText: 'CITYCAT', lodFar: false, body, spots: FERRY_SPOTS, kind: 'citycat', boatName: fleetName(fleet), gen, tris: G.tris,
    fleet, seats: PROC_SEATS, glb: false };
  if (!BOAT_MODEL_PROC) { loadBoatGLB(GLB_URL); useFerryGLB(g); }   // (the Atlas model: now if it's here, else on arrival)
  return g;
}

// ---------------------------------------------------------------------------------------------- the Atlas model
const GLB_URL = 'assets/citycat.glb';
// the stern deck's seats (src/ferry/riders.js seats passengers on them): [x, cushion top, z, yaw] in the boat's frame
const PROC_SEATS = Object.freeze([-2.25, -1.45, 1.45, 2.25].flatMap(x => [-8.6, -10.2].map(z => [x, FERRY_SPOTS.deckY + 0.47, z, Math.PI])));   // (facing aft)
const GLB_SEATS = Object.freeze([-7.5, -8.7, -9.9, -11.1].flatMap(z => [-2.56, -1.44, 1.44, 2.56].map(x => [x, FERRY_SPOTS.deckY + 0.475, z, 0])));
let GLBK = null;   // the loaded model's shared parts: { geo, mat, sign geometry, anchors, tris }
function glbParts() {
  if (GLBK) return GLBK;
  const m = glbBoat(GLB_URL); if (!m) return null;
  let mesh = null, anchors = null;
  m.scene.traverse(o => { if (o.isMesh && !mesh) mesh = o; if (o.userData?.anchors && !anchors) { try { anchors = JSON.parse(o.userData.anchors); } catch { /* none */ } } });
  if (!mesh) return null;
  anchors ||= { signFront: [0, 3.55, 1.5], signBack: [0, 3.55, -6.64], name: [3.23, 1.72, 3.0], rego: [3.23, 2.05, -11.8] };
  mesh.updateWorldMatrix(true, false);
  const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);   // (the GLB's frame is the boat's: no-op, but safe)
  geo.computeBoundingSphere(); geo.computeBoundingBox();
  const mat = boatMaterial(mesh.material);
  if (mat.map) mat.map.anisotropy = 8;
  // the destination sign: front (on the wheelhouse plinth's nose, over the saloon's front) and back (over the stern door)
  const sf = anchors.signFront, sb = anchors.signBack;
  const front = new THREE.PlaneGeometry(1.7, 0.27); front.translate(sf[0], sf[1], sf[2] + 0.04);
  const back = new THREE.PlaneGeometry(2.0, 0.3); back.rotateY(Math.PI); back.translate(sb[0], sb[1], sb[2] - 0.03);
  const sign = mergeGeometries([front, back]);
  const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
  GLBK = { geo, mat, sign, anchors, tris: { near: Math.round(tris), far: GEOS.get(2)?.tris.far ?? 200 } };
  return GLBK;
}
/** the boat draws the Atlas model from now on (true), or can't yet (false: not loaded, ?ferrymodel=proc, failed) */
export function useFerryGLB(g) {
  const u = g?.userData;
  if (!u || u.kind !== 'citycat') return false;
  if (u.glb) return true;
  const K = glbParts(); if (!K) return false;
  const near = new THREE.Group(); near.name = 'citycat_near';
  const body = new THREE.Mesh(K.geo, K.mat); body.castShadow = true; body.receiveShadow = true; body.name = 'citycat_body';
  const sign = new THREE.Mesh(K.sign, signMaterial(u.signText)); sign.name = 'citycat_sign';
  near.add(body, sign);
  // the boat's own name forward and its number aft, both sides, on the blue (the CityCat wordmarks are in the atlas)
  const A = K.anchors, words = [];
  for (const s of [1, -1]) {
    const n2 = s > 0 ? 'px' : 'nx';
    words.push({ key: 'name', n: n2, at: [s * (A.name[0] + 0.03), A.name[1], A.name[2]], h: 0.3 });
    words.push({ key: 'rego', n: n2, at: [s * (A.rego[0] + 0.03), A.rego[1], A.rego[2]], h: 0.2 });
  }
  const lettering = liveryMesh(words, u.fleet ?? 0);
  if (lettering) near.add(lettering);
  // (the procedural near model's own parts: its geometries are shared (GEOS), only its lettering is this boat's)
  const old = u.near;
  old.traverse(o => { if (o.name === 'ferry_livery') o.geometry.dispose(); });
  g.remove(old); g.add(near);
  near.visible = old.visible;
  Object.assign(u, { near, body, signMesh: sign, glb: true, helmSeat: null, seats: GLB_SEATS, tris: K.tris });
  return true;
}
// ---------------------------------------------------------------------------------------------- the terminals
// The terminals as Brisbane's rebuilt CityCat terminals stand (Cox Architecture, rebuilt after the 2011 flood, 2014-15):
// a fixed pier off the riverwalk (the extension out over the water, at the bank's height), a covered gangway hinged at
// the pier and sloping down to the pontoon, and the pontoon itself under one folded canopy that rises towards the river
// and overhangs the boarding edge; a single mooring pile, a railing along the landward side and the ends, open to the
// ferry. terminalParts(B, ...) is the one plan both the mesh and the walking floors (terminalFloors) come from.
// (TERMINAL and planTerminalAccess live in route.js: pure, so the online room finds the same gangways - server/ferries.mjs)
function terminalParts(B, waterY, groundY) {
  const P = B.pontoon, g = B.gangway, deckTop = waterY + TERMINAL.deckRise;
  const gx = g.x1 - g.x0, gz = g.z1 - g.z0, gl = Math.hypot(gx, gz) || 1, ux = gx / gl, uz = gz / gl;
  const pier = B.pierLen ?? Math.min(TERMINAL.pierLen, gl * 0.4);   // the fixed pier: out from the bank end
  const gy0 = groundY(g.x0, g.z0) + 0.02;
  // the ramp meets the deck at the pontoon's landward edge (past it, it lies on the deck)
  const dn = ux * B.nx + uz * B.nz, inside = (g.x1 - P.x) * B.nx + (g.z1 - P.z) * B.nz + P.wid / 2;
  const rampEnd = dn > 0.05 && inside > 0 ? Math.max(pier + 1, gl - inside / dn) : gl;
  return { P, deckTop, gy0, ux, uz, gl, pier, rampEnd, x0: g.x0, z0: g.z0 };
}
/** the walking floors of every terminal: pontoon, gangway, pier (src/osm/data.js setFloors) */
export function terminalFloors(berths, waterY, groundY) {
  const out = [];
  for (const B of Object.values(berths)) {
    const T = terminalParts(B, waterY, groundY), P = T.P;
    out.push({ cx: P.x, cz: P.z, ux: Math.sin(P.heading), uz: Math.cos(P.heading), hu: P.len / 2, hv: P.wid / 2, y0: T.deckTop, y1: T.deckTop });
    if (T.gl > T.rampEnd) {                                 // the gangway's foot, flat on the deck across the slanting edge
      const fl = T.gl + 0.6 - T.rampEnd, fc = T.rampEnd + fl / 2;
      out.push({ cx: T.x0 + T.ux * fc, cz: T.z0 + T.uz * fc, ux: T.ux, uz: T.uz, hu: fl / 2, hv: TERMINAL.gangWid / 2 + 0.3, y0: T.deckTop, y1: T.deckTop });
    }
    const rl = T.rampEnd - T.pier, rc = T.pier + rl / 2;          // the gangway: the pier's end -> just onto the pontoon
    out.push({ cx: T.x0 + T.ux * rc, cz: T.z0 + T.uz * rc, ux: T.ux, uz: T.uz, hu: rl / 2, hv: TERMINAL.gangWid / 2, y0: T.gy0, y1: T.deckTop });
    const pc = (T.pier - 1.0) / 2;                            // the pier, from a metre back on the bank
    out.push({ cx: T.x0 + T.ux * pc, cz: T.z0 + T.uz * pc, ux: T.ux, uz: T.uz, hu: (T.pier + 1.0) / 2, hv: TERMINAL.pierWid / 2, y0: T.gy0, y1: T.gy0 });
  }
  return out;
}
/**
 * Every terminal's floating pontoon, gangway and pier (TERMINAL above) as ONE mesh (the body material), plus the stop
 * names on the canopies' river edges (one atlas, one draw).
 * berths: route.js net.berths; waterY: the river surface; groundY(x, z): the bank's height.
 */
export function makeTerminalsMesh(berths, waterY, groundY) {
  const a = new Acc(), list = Object.values(berths);
  const deckTop = waterY + TERMINAL.deckRise;
  for (const B of list) {
    const T = terminalParts(B, waterY, groundY);
    const P = B.pontoon, h = P.heading, ax = Math.sin(h), az = Math.cos(h), nx = B.nx, nz = B.nz;
    const W2 = (u, v, y) => [P.x + ax * u + nx * v, y, P.z + az * u + nz * v];   // u along the bank, v out into the river
    // (box: local x along the bank, local z out into the river)
    const boxAt = (u, v, y, su, sv, sy, col) => a.box(...W2(u, v, y), su, sy, sv, col, Math.atan2(nx, nz));
    const L2 = P.len / 2, V2 = P.wid / 2;
    // ---- the pontoon: steel hull, deck, fender, the boarding edge, bollards, the mooring pile at one end
    boxAt(0, 0, waterY + 0.05, P.len - 0.3, P.wid - 0.2, 0.75, C.boot);                 // hull
    boxAt(0, 0, deckTop - 0.07, P.len, P.wid, 0.14, C.deckLight);                       // deck
    boxAt(0, V2 + 0.06, deckTop - 0.18, P.len - 0.4, 0.14, 0.32, C.rubber);              // the river-side fender
    boxAt(0, V2 - 0.25, deckTop + 0.01, P.len - 1, 0.18, 0.01, C.yellow);                 // the edge line
    for (const u of [-L2 + 1, L2 - 1]) a.cyl(W2(u, V2 - 0.45, deckTop), W2(u, V2 - 0.45, deckTop + 0.45), 0.12, 7, C.dark, true);
    a.cyl(W2(L2 + 0.55, 0, waterY - 1.5), W2(L2 + 0.55, 0, deckTop + 4.2), 0.42, 10, C.grey, true);   // the single pile
    boxAt(L2 + 0.2, 0, deckTop + 0.3, 0.5, 1.4, 0.6, C.dark);                             // its guide collar
    // the railing: landward side (the gangway's gap in it) and both ends, open along the boarding edge
    const gapU = (T.x0 + T.ux * T.gl - P.x) * ax + (T.z0 + T.uz * T.gl - P.z) * az, rh = deckTop + 1.05;
    const railRun = (u0, v0, u1, v1) => {
      const n = Math.max(1, Math.round(Math.hypot(u1 - u0, v1 - v0) / 2.2));
      a.cyl(W2(u0, v0, rh), W2(u1, v1, rh), 0.035, 5, C.steel);
      a.cyl(W2(u0, v0, deckTop + 0.5), W2(u1, v1, deckTop + 0.5), 0.02, 4, C.steel);
      for (let k = 0; k <= n; k++) { const t = k / n, u = u0 + (u1 - u0) * t, v = v0 + (v1 - v0) * t; a.cyl(W2(u, v, deckTop), W2(u, v, rh), 0.03, 4, C.steel); }
    };
    const gw = TERMINAL.gangWid / 2 + 1.3, vL = -V2 + 0.08;   // (the gap: the gangway comes in on a slant)
    if (gapU - gw > -L2 + 0.3) railRun(-L2 + 0.08, vL, gapU - gw, vL);
    if (gapU + gw < L2 - 0.3) railRun(gapU + gw, vL, L2 - 0.08, vL);
    for (const u of [-L2 + 0.08, L2 - 0.08]) if (!B.skiEnd || Math.sign(u) !== B.skiEnd) railRun(u, vL, u, V2 - 1.3);   // (open to the jet skis' pontoon, src/ferry/index.js)
    // ---- the canopy: one folded plate on a landward row of columns, low over the landward rail, rising to the river
    //      and overhanging the boarding edge; a pale soffit under it, the name fascia on its river edge
    const RL = P.len - 1.2, rv0 = -V2 - 0.1, rv1 = V2 + 0.7, y0 = deckTop + TERMINAL.roofLo, y1 = deckTop + TERMINAL.roofHi;
    const mid = (rv0 + rv1) / 2, ym = (y0 + y1) / 2 + 0.25;   // (its crease, raised a little)
    for (const [va, ya, vb, yb] of [[rv0, y0, mid, ym], [mid, ym, rv1, y1]]) {
      a.quadOut(W2(-RL / 2, va, ya + 0.12), W2(RL / 2, va, ya + 0.12), W2(RL / 2, vb, yb + 0.12), W2(-RL / 2, vb, yb + 0.12), W2(0, (va + vb) / 2, (ya + yb) / 2 - 2), C.roof);
      a.quadOut(W2(-RL / 2, va, ya), W2(RL / 2, va, ya), W2(RL / 2, vb, yb), W2(-RL / 2, vb, yb), W2(0, (va + vb) / 2, (ya + yb) / 2 + 2), C.hull);
    }
    boxAt(0, rv1, y1 - 0.08, RL + 0.1, 0.08, 0.4, C.navy);                                 // the river fascia (the name)
    boxAt(0, rv0, y0 - 0.04, RL + 0.1, 0.08, 0.3, C.navy);                                 // the landward fascia
    for (let k = 0; k < 4; k++) { const u = -RL / 2 + 0.8 + k * (RL - 1.6) / 3; if (Math.abs(u - gapU) < 2.6) continue; a.cyl(W2(u, -V2 + 0.3, deckTop), W2(u, -V2 + 0.3, y0 + 0.05), 0.09, 7, C.frame); }
    // built-in seats along the landward rail, a timetable / journey map post, a glass wind screen at one end
    for (const u of [-RL / 4 - 1.6, RL / 4 + 1.6]) { if (Math.abs(u - gapU) < 3.8) continue; boxAt(u, -V2 + 0.62, deckTop + 0.23, 3.0, 0.5, 0.46, C.seat); boxAt(u, -V2 + 0.4, deckTop + 0.65, 3.0, 0.08, 0.42, C.seat); }
    const uM = gapU > 0 ? -RL / 2 + 2.2 : RL / 2 - 2.2;   // (the map post at the far end from the gangway)
    a.cyl(W2(uM, -V2 + 1.5, deckTop), W2(uM, -V2 + 1.5, deckTop + 1.9), 0.05, 5, C.steel);
    boxAt(uM, -V2 + 1.5, deckTop + 1.55, 0.8, 0.08, 0.6, C.navy);
    boxAt(-L2 + 0.25, -V2 + 1.4, deckTop + 1.3, 0.04, 2.4, 1.9, C.cab);
    // ---- the gangway (the pier's end -> the pontoon) and the pier (the fixed extension out from the riverwalk)
    const ux = T.ux, uz = T.uz, px = -uz, pz = ux, gwh = TERMINAL.gangWid / 2;
    const G = (s, w, y) => [T.x0 + ux * s + px * w, y, T.z0 + uz * s + pz * w];
    const sA = T.pier, sB = T.rampEnd, yA = T.gy0, yB = deckTop + 0.02, sM = (sA + sB) / 2, yM = (yA + yB) / 2;
    const sR = Math.max(sA + 2, sB - 2.2), yR = yA + (yB - yA) * (sR - sA) / (sB - sA);   // (its roof ends short of the canopy)
    a.quadOut(G(sA, gwh, yA), G(sA, -gwh, yA), G(sB, -gwh, yB), G(sB, gwh, yB), G(sM, 0, yM - 1), C.deckLight);
    if (T.gl > sB) a.quadOut(G(sB, gwh, yB), G(sB, -gwh, yB), G(T.gl, -gwh, yB), G(T.gl, gwh, yB), G((sB + T.gl) / 2, 0, yB - 1), C.deckLight);   // (its foot)
    a.quadOut(G(sA, gwh, yA - 0.25), G(sA, -gwh, yA - 0.25), G(sB, -gwh, yB - 0.25), G(sB, gwh, yB - 0.25), G(sM, 0, yM + 1), C.frame);
    for (const s of [1, -1]) {
      const w = gwh * s;
      a.quadOut(G(sA, w, yA - 0.25), G(sB, w, yB - 0.25), G(sB, w, yB + 0.02), G(sA, w, yA + 0.02), G(sM, -s * 2, yM), C.frame);   // stringer
      a.cyl(G(sA, w, yA + 1.05), G(sB, w, yB + 1.05), 0.035, 5, C.steel);
      a.cyl(G(sA, w, yA + 0.5), G(sB, w, yB + 0.5), 0.02, 4, C.steel);
      const n = Math.max(2, Math.round((sB - sA) / 2.2));
      for (let k = 0; k <= n; k++) { const t = k / n, ss = sA + (sB - sA) * t, yy = yA + (yB - yA) * t; a.cyl(G(ss, w, yy), G(ss, w, yy + 1.05), 0.03, 4, C.steel); }
      for (const [ss, yy] of [[sA + 0.3, yA], [sR - 0.3, yR]]) a.cyl(G(ss, w, yy), G(ss, w, yy + 2.6), 0.06, 6, C.frame);   // its roof's posts
    }
    a.quadOut(G(sA, gwh + 0.25, yA + 2.72), G(sA, -gwh - 0.25, yA + 2.72), G(sR, -gwh - 0.25, yR + 2.72), G(sR, gwh + 0.25, yR + 2.72), G(sM, 0, yM), C.roof);
    a.quadOut(G(sA, gwh + 0.25, yA + 2.6), G(sA, -gwh - 0.25, yA + 2.6), G(sR, -gwh - 0.25, yR + 2.6), G(sR, gwh + 0.25, yR + 2.6), G(sM, 0, yM + 8), C.hull);
    // the way in, painted: a yellow line down the middle of the pier, the gangway and its foot onto the pontoon, with a
    // navy totem beside the pier's bank end (map fault f0088: a walker at the pier head couldn't tell where to go)
    {
      const lw = 0.14, lift = 0.012, sE = Math.max(sB, T.gl);
      const seg = (s0, y0, s1, y1) => a.quadOut(G(s0, lw, y0 + lift), G(s0, -lw, y0 + lift), G(s1, -lw, y1 + lift), G(s1, lw, y1 + lift), G((s0 + s1) / 2, 0, (y0 + y1) / 2 - 1), C.yellow);
      seg(-1.2, yA, sA, yA);
      seg(sA, yA, sB, yB);
      if (sE > sB + 0.1) seg(sB, yB, sE, yB);
      for (let ss = sA + 1.5; ss < sB - 1; ss += 2.5) {           // chevrons down the gangway
        const yy = yA + (yB - yA) * (ss - sA) / (sB - sA), yq = yA + (yB - yA) * (ss - 0.6 - sA) / (sB - sA);
        for (const w of [1, -1]) a.quadOut(G(ss, 0, yy + lift), G(ss - 0.6, w * 0.45, yq + lift), G(ss - 0.75, w * 0.45, yq + lift), G(ss - 0.15, 0, yy + lift), G(ss - 0.4, w * 0.2, yy - 1), C.yellow);
      }
      const tw = TERMINAL.pierWid / 2 - 0.1;
      a.box(...G(-0.9, tw, yA + 1.1), 0.22, 2.2, 0.22, C.navy, Math.atan2(ux, uz));
      a.box(...G(-0.9, tw, yA + 1.75), 0.26, 0.35, 0.26, C.yellow, Math.atan2(ux, uz));
    }
    // the pier: a concrete deck on two piles, railings along its sides, out from the bank at the riverwalk's height
    const pw = TERMINAL.pierWid / 2, pmid = (sA - 1.0) / 2, pl = sA + 1.0;
    a.box(...G(pmid, 0, yA - 0.2), pl, 0.4, TERMINAL.pierWid, C.grey, Math.atan2(ux, uz));
    for (const s of [1, -1]) {
      a.cyl(G(sA - 0.5, s * (pw - 0.4), waterY - 1.5), G(sA - 0.5, s * (pw - 0.4), yA - 0.35), 0.28, 8, C.grey);
      a.cyl(G(0, s * (pw - 0.05), yA + 1.05), G(sA, s * (pw - 0.05), yA + 1.05), 0.035, 5, C.steel);
      for (const ss of [0, sA / 2, sA]) a.cyl(G(ss, s * (pw - 0.05), yA), G(ss, s * (pw - 0.05), yA + 1.05), 0.03, 4, C.steel);
      a.cyl(G(sA, s * (pw - 0.05), yA + 1.05), G(sA, s * gwh, yA + 1.05), 0.035, 5, C.steel);   // (closing in to the gangway)
    }
  }
  const body = new THREE.Mesh(a.geo(), vehicleMats.bodyMat);
  body.castShadow = true; body.receiveShadow = true; body.name = 'ferry_terminals';
  const grp = new THREE.Group(); grp.name = 'ferry_terminals'; grp.add(body);
  // the stop names: white on navy, one row each of an atlas, on the roof's river-side fascia
  const rows = list.length, RH = 64;
  let mat = null;
  if (typeof document !== 'undefined') {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = RH * rows;
    const g = cv.getContext('2d');
    list.forEach((B, i) => {
      g.fillStyle = '#14315f'; g.fillRect(0, i * RH, 512, RH);
      g.fillStyle = '#ffffff'; g.font = 'bold 34px Arial, Helvetica, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(B.name.toUpperCase(), 256, i * RH + RH / 2 + 2, 490);
      g.fillStyle = '#1f86c8'; g.fillRect(0, i * RH + RH - 6, 512, 4);
    });
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  } else mat = new THREE.MeshBasicMaterial({ color: 0x14315f, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const pos = [], uv = [], idx = [];
  list.forEach((B, i) => {
    const P = B.pontoon, ax = Math.sin(P.heading), az = Math.cos(P.heading), nx = B.nx, nz = B.nz, RL = P.len - 1.2;
    const v = P.wid / 2 + 0.75, y0 = deckTop + TERMINAL.roofHi - 0.27, y1 = deckTop + TERMINAL.roofHi + 0.11, half = Math.min(RL / 2 - 0.3, 4.6);
    const cx = P.x + nx * v, cz = P.z + nz * v, b = pos.length / 3;
    // (seen from the river: left -> right along -ax)
    pos.push(cx + ax * half, y0, cz + az * half, cx - ax * half, y0, cz - az * half, cx - ax * half, y1, cz - az * half, cx + ax * half, y1, cz + az * half);
    const t0 = 1 - (i + 1) / rows, t1 = 1 - i / rows;
    uv.push(0, t0, 1, t0, 1, t1, 0, t1);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); sg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); sg.setIndex(idx);
  sg.computeVertexNormals(); sg.computeBoundingSphere();
  const signs = new THREE.Mesh(sg, mat); signs.name = 'ferry_terminal_signs';
  grp.add(signs);
  grp.userData = { tris: a.tris, deckTop };
  return grp;
}

/** near / far model (the far one: one draw, no shadow) */
export function setFerryLOD(g, far) {
  const u = g.userData;
  if (u.lodFar === far) return;
  u.lodFar = far; u.near.visible = !far; u.far.visible = far;
}
