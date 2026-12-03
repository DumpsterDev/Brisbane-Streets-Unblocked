// River craft (src/river/*): the kayaks, paddleboards, rowing eight, tinnies, runabouts, cruisers, a moored yacht, a
// tug, the jet skis (the game's own hull: src/water/jetski.js makeJetskiMesh) and a towed tube on the Brisbane River -
// built here in code, low-poly and vertex-coloured, no model files.
//
// ONE instanced draw per group, every craft of the group and everyone aboard it in it:
//   'paddle'  the single and double kayaks and the stand-up paddleboard
//   'boat'    the rowing eight (crew, cox, oars), the tinnies (one / two aboard, the mate's rod), the runabout, the
//             cruiser, the moored yacht, the tug, the jet ski, the tube
// A group's geometry holds all its variants, each vertex tagged with its variant (aMisc.x); an instance draws only its
// own (iData.x): the others collapse to a point in the vertex shader (zero-area triangles, never rasterised).
//
// The people aboard are stand-ins placed from src/river/seats.js, dressed per instance in the colours of the crew's own
// looks (src/clothes.js crowdLookParams: the shirt and the skin the GPU crowd would give the same person - packed sRGB
// in iCrew, two looks a craft); near you src/river/crew.js puts the game's own people (src/people.js Human) in those
// seats and the stand-ins go (iData.w = 1: every person vertex, aMisc.z, collapses). The paddling is in the vertex
// shader (aAnim: what moves about which pivot; iData.y the stroke's phase, iData.z how hard): a kayak's paddle rolling
// and sweeping, a paddleboarder's paddle, the eight's oars sweeping and feathering with the rowers leaning into it, the
// fisher's rod (iData.y its pitch). No shadows. Generic boats: no names, logos or makes.
//
//   const M = createCraftMeshes(scene, { cap })   -> { paddle: CraftMesh, boat: CraftMesh, draws() }
//   mesh.begin(); mesh.push(variant, x, y, z, yaw, pitch, roll, phase, amp, hideCrew, hullTint, crew4); mesh.end()
//   VARIANTS, craftTris(), packRGB(hex)
import * as THREE from '../../vendor/three/three.module.js';
import { makeJetskiMesh } from '../water/jetski.js';
import { SEATS, ROPE } from './seats.js';

// the variants of each group (src/river/traffic.js CRAFT names them; src/river/seats.js the same order)
export const VARIANTS = Object.freeze({
  paddle: Object.freeze({ kayak: 0, kayak2: 1, sup: 2 }),
  boat: Object.freeze({ eight: 0, tinny: 1, tinny2: 2, runabout: 3, cruiser: 4, yacht: 5, tug: 6, jetski: 7, tube: 8,
    four: 9, sailboat: 10, dinghy: 11, party: 12, houseboat: 13, cruise: 14, heritage: 15, rescue: 16 }),
  // the far versions (a few dozen triangles each: one more draw for every craft past the near ring - src/river/index.js)
  far: Object.freeze({ kayak: 0, kayak2: 1, sup: 2, eight: 3, four: 4, tinny: 5, runabout: 6, cruiser: 7, yacht: 8, sailboat: 9,
    dinghy: 10, tug: 11, jetski: 12, tube: 13, party: 14, houseboat: 15, cruise: 16, heritage: 17, rescue: 18 }),
});
// what moves (aAnim.x)
const K = { still: 0, kayakPaddle: 1, supPaddle: 2, oarPort: 3, oarStbd: 4, lean: 5, twist: 6, rod: 7, wheel: 8 };
const ZERO3 = Object.freeze([0, 0, 0]);
// The GPU crowd's baked poses at scale 1, measured on assets/human.glb (the wrists, from the root): Sit - the hands on
// the lap, 0.608 m up, 0.09 m forward, 0.134 m out; Idle - at the sides, 0.86 up, 0.09 forward, 0.233 out. SIT_H: the
// Sit clip's seat over its root (src/people.js SIT.h). Where a crowd-drawn paddler's hands are, so the gear goes there.
const CROWD_HANDS = Object.freeze({ sit: [0.134, 0.608, 0.09], idle: [0.233, 0.86, 0.09] }), SIT_H = 0.427;
/** a seated paddler's hands (crowd) for seat s, in the craft's frame: [y, z] (f: facing the stern) */
const sitHands = s => [s.y - SIT_H + CROWD_HANDS.sit[1], s.z + (s.f ? -1 : 1) * CROWD_HANDS.sit[2]];
// what the per-instance colours multiply (aMisc.y): the hull's paint; the first look's shirt / skin; the second's
// (and the lamps: lit after dark - uNight - warm (festoons, saloon windows) or white (an anchor light at the masthead))
const T = { none: 0, hull: 1, shirtA: 2, skinA: 3, shirtB: 4, skinB: 5, lamp: 6, lampW: 7 };
const shirtT = s => (s.tint ? T.shirtB : T.shirtA), skinT = s => (s.tint ? T.skinB : T.skinA);

const COL = {
  white: 0xf2f2ee, paint: 0xffffff, dark: 0x22262a, black: 0x141516, cockpit: 0x1c1e20, grey: 0x8c9399, alu: 0xb7bdc2,
  aluDark: 0x7d858c, floor: 0x5a6066, wood: 0x9a7650, red: 0xb3261e, cream: 0xe9e2cc, glass: 0x26343e, navy: 0x1d2a44,
  shorts: 0x2b3440, hair: 0x2a1d14, cap: 0x1f3550, hatW: 0xd8cfb0, orange: 0xe8641b, yellow: 0xf2c21a,
  blade: 0x1b1d20, oarBlade: 0xf3f3f0, tyre: 0x1a1a1a, steel: 0xa9b0b6, sail: 0x2c5d8f, funnel: 0x1b1b1b,
  sailW: 0xf1eee4, deckWood: 0x8a6a48, pontoon: 0xb9bec4, canopy: 0x1f6f8f, lampY: 0xffd84a, wheel: 0xb02a22,
  varnish: 0x9b5f2e, rescueOr: 0xf06a10, collar: 0x2b2e32,
};

/** 0xRRGGBB -> the float iCrew carries (exact: < 2^24) */
export const packRGB = hex => (hex >>> 0) & 0xffffff;

// ---------------------------------------------------------------------------------------------- the geometry builder
// Non-indexed triangles with flat normals; per vertex: colour, aMisc (variant, tint, person), aAnim (kind, pivot xyz).
export class Geo {
  constructor() { this.p = []; this.c = []; this.m = []; this.a = []; this.r = []; this.v = 0; this.t = 0; this.who = 0; this.k = 0; this.pv = [0, 0, 0]; this.rs = ZERO3; this.col = new THREE.Color(); }
  variant(v) { this.v = v; this.who = 0; return this.part(); }
  // rest: where this part goes when the crew are drawn by the GPU crowd (an instance's stroke amount < 0): the paddle,
  // oar or rod moved into the hands of the crowd's baked Sit / Idle pose, held still (src/river/crew.js gearRest)
  part(tint = T.none, kind = K.still, pivot = null, rest = null) { this.t = tint; this.k = kind; this.pv = pivot || [0, 0, 0]; this.rs = rest || ZERO3; return this; }
  tri(a, b, c, hex) {
    this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    const k = this.col.setHex(hex);
    for (let i = 0; i < 3; i++) { this.c.push(k.r, k.g, k.b); this.m.push(this.v, this.t, this.who); this.a.push(this.k, this.pv[0], this.pv[1], this.pv[2]); this.r.push(this.rs[0], this.rs[1], this.rs[2]); }
  }
  // raw triangles (positions and linear colours, 9 floats each); tintOf(r, g, b) -> [tint, r, g, b] per triangle
  raw(P, Cl, tintOf) {
    for (let i = 0; i < P.length; i += 9) {
      const [t, r, g, b] = tintOf(Cl[i], Cl[i + 1], Cl[i + 2]);
      for (let k = 0; k < 3; k++) { this.p.push(P[i + k * 3], P[i + k * 3 + 1], P[i + k * 3 + 2]); this.c.push(r, g, b); this.m.push(this.v, t, this.who); this.a.push(this.k, this.pv[0], this.pv[1], this.pv[2]); this.r.push(this.rs[0], this.rs[1], this.rs[2]); }
    }
  }
  quad(a, b, c, d, hex) { this.tri(a, b, c, hex); this.tri(a, c, d, hex); }
  box(cx, cy, cz, sx, sy, sz, hex, ry = 0) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2, c = Math.cos(ry), s = Math.sin(ry);
    const P = (x, y, z) => [cx + x * c + z * s, cy + y, cz - x * s + z * c];
    const v = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(-hx, hy, -hz), P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz)];
    for (const f of BOX_F) this.quad(v[f[0]], v[f[1]], v[f[2]], v[f[3]], hex);
  }
  // a square-section bar from a to b, w x h across (limbs, shafts, oars, masts, rails, the rope)
  bar(a, b, w, h, hex, ends = true) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], L = Math.hypot(ux, uy, uz) || 1;
    const u = [ux / L, uy / L, uz / L];
    let s = Math.abs(u[1]) < 0.95 ? cross(u, [0, 1, 0]) : cross(u, [1, 0, 0]);
    s = norm(s); const t = cross(s, u);
    const o = (p, i, j) => [p[0] + s[0] * i * w / 2 + t[0] * j * h / 2, p[1] + s[1] * i * w / 2 + t[1] * j * h / 2, p[2] + s[2] * i * w / 2 + t[2] * j * h / 2];
    const A = [o(a, -1, -1), o(a, 1, -1), o(a, 1, 1), o(a, -1, 1)], B = [o(b, -1, -1), o(b, 1, -1), o(b, 1, 1), o(b, -1, 1)];
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; this.quad(A[i], A[j], B[j], B[i], hex); }
    if (ends) { this.quad(A[0], A[1], A[2], A[3], hex); this.quad(B[0], B[1], B[2], B[3], hex); }
  }
  // a hull lofted through stations { z, b, top, bot } stern to bow; sec: the half section gunwale -> keel as
  // [x fraction of b, y fraction bot..top]; cols(k) -> [colour, tint] of the band below section point k
  hull(st, sec, cols, o = {}) {
    const ring = S => {
      const r = [];
      for (const [fx, fy] of sec) r.push([S.b * fx, S.bot + (S.top - S.bot) * fy, S.z]);
      for (let k = sec.length - 2; k >= 0; k--) { const [fx, fy] = sec[k]; r.push([-S.b * fx, S.bot + (S.top - S.bot) * fy, S.z]); }
      return r;
    };
    const R = st.map(ring), n = sec.length;
    for (let i = 0; i < st.length - 1; i++) {
      for (let k = 0; k < R[i].length - 1; k++) {
        const band = k < n - 1 ? k : 2 * (n - 1) - k - 1;
        const [hex, tint] = cols(band);
        const keep = this.t; this.t = tint;
        this.quad(R[i][k], R[i + 1][k], R[i + 1][k + 1], R[i][k + 1], hex);
        this.t = keep;
      }
      if (o.deck) {
        const keep = this.t; this.t = o.deckTint ?? T.none;
        const a = R[i][0], b = R[i + 1][0], c = R[i + 1][R[i].length - 1], d = R[i][R[i].length - 1];
        this.quad(a, b, c, d, o.deck);
        this.t = keep;
      }
    }
    if (o.transom) {
      const r = R[0], c = [0, (st[0].top + st[0].bot) / 2, st[0].z];
      const keep = this.t; this.t = o.transomTint ?? T.none;
      for (let k = 0; k < r.length - 1; k++) this.tri(c, r[k], r[k + 1], o.transom);
      if (!o.deck) this.tri(c, r[r.length - 1], r[0], o.transom);
      this.t = keep;
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aMisc', new THREE.Float32BufferAttribute(this.m, 3));
    g.setAttribute('aAnim', new THREE.Float32BufferAttribute(this.a, 4));
    g.setAttribute('aRest', new THREE.Float32BufferAttribute(this.r, 3));
    g.computeVertexNormals();
    return g;
  }
}
const BOX_F = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 4, 7, 3], [1, 2, 6, 5], [3, 7, 6, 2], [0, 1, 5, 4]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export function stations(n, z0, z1, B, shape, sheer, keel) {
  const out = [];
  for (let i = 0; i <= n; i++) { const u = i / n; out.push({ z: z0 + (z1 - z0) * u, b: B * shape(u), top: sheer(u), bot: keel(u) }); }
  return out;
}

// ---------------------------------------------------------------------------------------------- the stand-ins
// Everything of a person is marked (Geo.who = 1: hidden when the game's own person sits there instead); the shirt and
// the skin take the seat's look colours (white underneath), the shorts and hair stay as they are.
// A seated stand-in at seat s (src/river/seats.js), facing the bow (f 0) or the stern (f 1).
function seated(g, s, o = {}) {
  const x = s.x, y = s.y, z = s.z, f = s.f ? -1 : 1, lean = o.lean ?? 0.05;
  const tk = o.torsoKind ?? K.still, tp = o.torsoPivot ?? [x, y, z];
  g.who = 1;
  g.part(skinT(s));
  if (o.legs === 'bench') {
    g.part(); g.bar([x + 0.1, y + 0.06, z], [x + 0.1, y + 0.1, z + f * 0.42], 0.13, 0.13, COL.shorts); g.bar([x - 0.1, y + 0.06, z], [x - 0.1, y + 0.1, z + f * 0.42], 0.13, 0.13, COL.shorts);
    g.part(skinT(s)); g.bar([x + 0.1, y + 0.1, z + f * 0.42], [x + 0.1, y - 0.36, z + f * 0.5], 0.1, 0.1, COL.paint); g.bar([x - 0.1, y + 0.1, z + f * 0.42], [x - 0.1, y - 0.36, z + f * 0.5], 0.1, 0.1, COL.paint);
  } else if (o.legs === 'out') {
    g.part(); g.bar([x + 0.09, y + 0.05, z], [x + 0.11, y + 0.3, z + f * 0.4], 0.11, 0.11, COL.navy); g.bar([x - 0.09, y + 0.05, z], [x - 0.11, y + 0.3, z + f * 0.4], 0.11, 0.11, COL.navy);
    g.part(skinT(s)); g.bar([x + 0.11, y + 0.3, z + f * 0.4], [x + 0.1, y - 0.02, z + f * 0.7], 0.09, 0.09, COL.paint); g.bar([x - 0.11, y + 0.3, z + f * 0.4], [x - 0.1, y - 0.02, z + f * 0.7], 0.09, 0.09, COL.paint);
  } else if (o.legs === 'astride') {
    g.part(); for (const sd of [1, -1]) g.bar([x + sd * 0.12, y, z], [x + sd * 0.3, y - 0.12, z + 0.38], 0.13, 0.13, COL.shorts);
    g.part(skinT(s)); for (const sd of [1, -1]) g.bar([x + sd * 0.3, y - 0.12, z + 0.38], [x + sd * 0.36, y - 0.3, z + 0.1], 0.1, 0.1, COL.paint);
  }
  const neck = [x, y + 0.52, z + f * lean];
  g.part(o.pfd ? T.none : shirtT(s), tk, tp);
  g.bar([x, y + 0.04, z], neck, 0.34, 0.2, COL.paint);
  if (o.pfd) { g.part(T.none, tk, tp); g.bar([x, y + 0.2, z + f * lean * 0.3], [x, y + 0.48, z + f * lean * 0.9], 0.38, 0.25, o.pfd); }
  g.part(skinT(s), tk, tp);
  g.box(neck[0], neck[1] + 0.13, neck[2], 0.18, 0.22, 0.2, COL.paint);
  g.part(T.none, tk, tp);
  if (o.hat === 'cap') { g.box(neck[0], neck[1] + 0.25, neck[2] - f * 0.01, 0.2, 0.07, 0.22, o.hatCol ?? COL.cap); g.box(neck[0], neck[1] + 0.22, neck[2] + f * 0.14, 0.18, 0.02, 0.1, o.hatCol ?? COL.cap); }
  else if (o.hat === 'wide') { g.box(neck[0], neck[1] + 0.27, neck[2], 0.2, 0.08, 0.2, o.hatCol ?? COL.hatW); g.box(neck[0], neck[1] + 0.23, neck[2], 0.4, 0.02, 0.4, o.hatCol ?? COL.hatW); }
  else g.box(neck[0], neck[1] + 0.24, neck[2] - f * 0.02, 0.19, 0.06, 0.21, COL.hair);
  g.part();
  return neck;
}
// arms from the shoulders to the hands (in the caller's part: its animation; the skin tint of seat s)
function arms(g, s, neck, hl, hr, sleeve = null) {
  const keepT = g.t; g.t = sleeve ? T.none : skinT(s);
  const sl = [neck[0] + 0.19, neck[1] - 0.06, neck[2]], sr = [neck[0] - 0.19, neck[1] - 0.06, neck[2]];
  g.bar(sl, hl, 0.08, 0.08, sleeve ?? COL.paint); g.bar(sr, hr, 0.08, 0.08, sleeve ?? COL.paint);
  g.t = keepT;
}
// a standing stand-in at seat s (y the deck), facing +z
function standing(g, s, o = {}) {
  const x = s.x, y = s.y, z = s.z;
  const tk = o.torsoKind ?? K.still, tp = o.torsoPivot ?? [x, y + 0.85, z];
  g.who = 1;
  g.part(T.none, tk, tp);
  g.bar([x + 0.1, y, z], [x + 0.1, y + 0.82, z], 0.13, 0.15, COL.shorts);
  g.bar([x - 0.1, y, z], [x - 0.1, y + 0.82, z], 0.13, 0.15, COL.shorts);
  g.part(shirtT(s), tk, tp);
  const neck = [x, y + 1.42, z + (o.lean ?? 0.04)];
  g.bar([x, y + 0.8, z], neck, 0.36, 0.21, COL.paint);
  g.part(skinT(s), tk, tp);
  g.box(neck[0], neck[1] + 0.13, neck[2], 0.18, 0.22, 0.2, COL.paint);
  g.part(T.none, tk, tp);
  if (o.hat === 'cap') { g.box(neck[0], neck[1] + 0.25, neck[2], 0.2, 0.07, 0.22, o.hatCol ?? COL.cap); g.box(neck[0], neck[1] + 0.22, neck[2] + 0.14, 0.18, 0.02, 0.1, o.hatCol ?? COL.cap); }
  else g.box(neck[0], neck[1] + 0.24, neck[2] - 0.02, 0.19, 0.06, 0.21, COL.hair);
  if (!o.noArms) { g.part(skinT(s), tk, tp); arms(g, s, neck, [x + 0.24, y + 0.95, z + 0.18], [x - 0.24, y + 0.95, z + 0.18]); }
  g.part();
  return neck;
}

// ---------------------------------------------------------------------------------------------- the craft
const KAYAK_SEC = [[1, 1], [0.97, 0.6], [0.62, 0.16], [0, 0]];
function kayak(g, len, beam, seats, o = {}) {
  const h = len / 2;
  const st = stations(10, -h, h, beam / 2, u => Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.62), u => 0.2 + 0.07 * Math.pow(Math.abs(u - 0.5) * 2, 2), () => -0.13);
  st[0].b = 0; st[st.length - 1].b = 0;
  g.part(T.hull);
  g.hull(st, KAYAK_SEC, k => (k < 2 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.paint, deckTint: T.hull });
  g.part();
  g.bar([0.0, 0.25, h * 0.45], [0.0, 0.27, h * 0.85], 0.02, 0.02, COL.black);
  for (const s of seats) g.box(0, 0.235, s.z - 0.05, beam * 0.62, 0.035, 0.85, COL.cockpit);
  for (const [i, s] of seats.entries()) {
    const neck = seated(g, s, { hat: i ? 'wide' : 'cap', lean: 0.06, torsoKind: K.twist, torsoPivot: [0, 0.05, s.z], pfd: i ? COL.yellow : COL.orange });
    g.who = 1; g.part(T.none, K.kayakPaddle, s.pivot);
    arms(g, s, neck, [0.28, 0.47, s.pivot[2]], [-0.28, 0.47, s.pivot[2]]);
    // (rest: the shaft across the lap, in the crowd's Sit hands)
    const [hy, hz] = sitHands(s);
    g.who = 0; g.part(T.none, K.kayakPaddle, s.pivot, [0, hy - 0.48, hz - s.pivot[2]]);
    g.bar([1.08, 0.48, s.pivot[2]], [-1.08, 0.48, s.pivot[2]], 0.035, 0.035, o.shaft ?? COL.black);
    for (const sd of [1, -1]) g.box(sd * 0.98, 0.48, s.pivot[2], 0.42, 0.16, 0.015, o.blade ?? COL.blade, 0);
    g.part();
  }
}
function sup(g, s) {
  const st = stations(8, -1.55, 1.65, 0.4, u => (u < 0.08 ? 0.75 : u > 0.7 ? Math.sqrt(Math.max(0, 1 - Math.pow((u - 0.7) / 0.3, 2))) * 0.98 + 0.02 : 1), () => 0.11, () => -0.03);
  g.part(T.hull);
  g.hull(st, [[1, 1], [1, 0], [0, 0]], () => [COL.paint, T.hull], { deck: COL.white, transom: COL.paint, transomTint: T.hull });
  g.part(); g.box(0, 0.115, 0.05, 0.62, 0.01, 1.1, COL.grey);
  const neck = standing(g, s, { hat: 'cap', hatCol: 0xe8e8e8, torsoKind: K.lean, torsoPivot: [0, 0.95, -0.05], lean: 0.08, noArms: true });
  g.who = 1; g.part(T.none, K.supPaddle, s.pivot);
  arms(g, s, neck, [0.2, 1.36, 0.22], [0.28, 0.88, 0.3]);
  // (rest: held upright by the left hand at the side - the crowd's Idle - the shaft's point at that height in it)
  { const hy = s.y + CROWD_HANDS.idle[1], t = (1.42 - hy) / 1.64, px = 0.2 + 0.14 * t, pz = 0.22 + 0.2 * t;
    g.who = 0; g.part(T.none, K.supPaddle, s.pivot, [CROWD_HANDS.idle[0] - px, 0, s.z + CROWD_HANDS.idle[2] - pz]); }
  g.bar([0.2, 1.42, 0.22], [0.34, -0.22, 0.42], 0.03, 0.03, COL.black);
  g.box(0.35, -0.12, 0.43, 0.2, 0.42, 0.015, COL.blade, Math.PI / 2);
  g.box(0.2, 1.44, 0.22, 0.12, 0.04, 0.04, COL.black);
  g.part();
}
function eight(g, seats, half = 8.8) {
  const st = stations(14, -half, half, 0.29, u => Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(1, u * 1.04))), 0.45), () => 0.13, () => -0.1);
  st[0].b = 0.02; st[st.length - 1].b = 0;
  g.part(T.hull);
  g.hull(st, KAYAK_SEC, k => (k < 2 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.paint, deckTint: T.hull });
  g.part();
  g.box(0, 0.15, 0, 0.5, 0.03, half * 1.27, COL.cockpit);
  g.box(0, 0.16, half - 1.1, 0.09, 0.06, 0.12, COL.white);
  for (const s of seats) {
    if (s.pose !== 'row') continue;
    const z = s.z, sd = s.side, lock = s.pivot;
    g.who = 0; g.part();
    g.bar([sd * 0.27, 0.14, z - 0.35], lock, 0.025, 0.025, COL.steel, false);
    g.bar([sd * 0.27, 0.14, z + 0.25], lock, 0.025, 0.025, COL.steel, false);
    const neck = seated(g, s, { legs: 'out', hat: null, lean: 0.12, torsoKind: K.lean, torsoPivot: [0, 0.12, z] });
    g.who = 1; g.part(T.none, sd > 0 ? K.oarPort : K.oarStbd, lock);
    arms(g, s, neck, [-sd * 0.22, 0.37, z - 0.55], [-sd * 0.12, 0.37, z - 0.55], null);
    // (rest: the handle drawn in to the crowd's Sit hands - facing the stern: the hands toward it)
    const [hy, hz] = sitHands(s), rest = [0, hy - 0.37, hz - (z - 0.55)];
    g.who = 0; g.part(T.none, sd > 0 ? K.oarPort : K.oarStbd, lock, rest);
    g.bar([-sd * 0.32, 0.37, z - 0.55], [sd * 3.55, -0.04, z - 0.05], 0.04, 0.04, COL.white);
    g.box(sd * 3.25, 0.0, z - 0.05, 0.55, 0.035, 0.2, COL.oarBlade, 0);
    g.part(T.shirtB, sd > 0 ? K.oarPort : K.oarStbd, lock, rest);
    g.box(sd * 3.25, 0.025, z - 0.05, 0.3, 0.012, 0.21, COL.paint, 0);                 // the club colours on the blade
    g.part();
  }
  const cox = seats.find(s => s.pose === 'cox');
  if (cox) seated(g, cox, { hat: 'cap', hatCol: COL.navy, lean: 0.03 });
  g.who = 0;
}
const TINNY_SEC = [[1, 1], [0.97, 0.5], [0.82, 0.08], [0, 0]];
function tinny(g, seats) {
  const st = stations(7, -1.9, 1.95, 0.78, u => (u < 0.75 ? 1 : 1 - Math.pow((u - 0.75) / 0.25, 1.6) * 0.62), u => 0.42 + (u > 0.6 ? (u - 0.6) * 0.3 : 0), u => -0.16 + (u > 0.7 ? (u - 0.7) * 0.5 : 0));
  g.part(T.hull);
  g.hull(st, TINNY_SEC, k => (k === 0 ? [COL.paint, T.hull] : [COL.alu, T.none]), { transom: COL.alu });
  g.part();
  g.box(0, 0.0, 0.0, 1.3, 0.03, 3.1, COL.floor);
  for (const z of [-1.25, 0.05, 1.05]) g.box(0, 0.26, z, 1.48, 0.05, 0.3, COL.aluDark);
  for (const sd of [1, -1]) g.bar([sd * 0.78, 0.43, -1.88], [sd * 0.74, 0.47, 1.5], 0.05, 0.04, COL.aluDark, false);
  g.box(0, 0.62, -2.05, 0.34, 0.36, 0.42, COL.dark);
  g.box(0, 0.83, -2.06, 0.3, 0.08, 0.38, COL.grey);
  g.bar([0, 0.44, -2.12], [0, -0.42, -2.12], 0.1, 0.16, COL.dark);
  g.box(0, -0.42, -2.18, 0.14, 0.12, 0.28, COL.dark);
  g.bar([0, 0.6, -1.86], [0.2, 0.55, -1.32], 0.05, 0.05, COL.black);
  for (const s of seats) {
    const neck = seated(g, s, { legs: 'bench', hat: s.pose === 'fish' ? 'cap' : 'wide', hatCol: s.pose === 'fish' ? 0x7a1f1f : undefined, lean: 0.06 });
    g.who = 1;
    if (s.pose === 'tiller') { g.part(skinT(s)); g.bar([neck[0] + 0.15, neck[1] - 0.08, neck[2]], [0.22, 0.56, -1.3], 0.07, 0.07, COL.paint); }
    if (s.pose === 'fish') {
      g.part(T.none, K.rod, s.pivot); arms(g, s, neck, [s.pivot[0], s.pivot[1], s.pivot[2]], [s.pivot[0] + 0.12, s.pivot[1] + 0.1, s.pivot[2] - 0.1]);
      // (rest: the butt in the crowd's Sit hands, the right one)
      { const [hy, hz] = sitHands(s); g.who = 0; g.part(T.none, K.rod, s.pivot, [s.x - CROWD_HANDS.sit[0] - s.pivot[0], hy - s.pivot[1], hz - s.pivot[2]]); }
      g.bar([s.pivot[0], s.pivot[1], s.pivot[2]], [s.pivot[0] - 1.4, s.pivot[1] + 1.55, s.pivot[2] + 2.35], 0.025, 0.025, COL.black);
      g.part(); g.box(-0.1, 0.12, -0.4, 0.42, 0.3, 0.3, 0xdedede);                     // the esky
    }
    g.who = 0; g.part();
  }
}
const V_SEC = [[1, 1], [0.98, 0.62], [0.72, 0.28], [0, 0]];
function runabout(g, seats) {
  const st = stations(9, -2.9, 2.95, 1.1, u => (u < 0.62 ? 1 : 1 - Math.pow((u - 0.62) / 0.38, 1.5) * 0.98), u => 0.62 + (u > 0.55 ? (u - 0.55) * 0.35 : 0), u => -0.34 + (u > 0.75 ? (u - 0.75) * 1.0 : 0));
  g.part(T.hull);
  g.hull(st, V_SEC, k => (k === 0 ? [COL.white, T.none] : k === 1 ? [COL.paint, T.hull] : [COL.white, T.none]), { transom: COL.white });
  g.part();
  g.box(0, 0.28, -0.5, 1.9, 0.04, 4.2, COL.floor);
  g.box(0, 0.66, 1.75, 1.85, 0.06, 2.3, COL.white);
  g.bar([0.8, 0.68, 0.62], [0.55, 1.12, 0.38], 0.06, 0.04, COL.glass); g.bar([-0.8, 0.68, 0.62], [-0.55, 1.12, 0.38], 0.06, 0.04, COL.glass);
  g.quad([0.82, 0.68, 0.62], [-0.82, 0.68, 0.62], [-0.56, 1.12, 0.36], [0.56, 1.12, 0.36], COL.glass);
  g.box(0.45, 0.55, 0.15, 0.55, 0.5, 0.4, COL.white);                                   // the console (the skipper stands at it)
  g.box(-0.45, 0.45, -0.75, 0.6, 0.32, 0.55, COL.cream);
  g.box(0, 0.48, -2.15, 1.9, 0.35, 0.6, COL.cream);
  g.box(0, 0.86, -3.05, 0.5, 0.55, 0.55, COL.white);
  g.bar([0, 0.6, -3.12], [0, -0.45, -3.12], 0.14, 0.2, COL.dark);
  for (const s of seats) {
    if (s.pose === 'helm') standing(g, s, { hat: 'cap' });
    else seated(g, s, { legs: 'bench', lean: 0.05 });
  }
  g.who = 0;
}
function cruiser(g, seats) {
  const st = stations(12, -5.2, 5.3, 1.7, u => (u < 0.6 ? 1 : 1 - Math.pow((u - 0.6) / 0.4, 1.6) * 0.97), u => 1.15 + (u > 0.55 ? (u - 0.55) * 0.5 : 0), u => -0.55 + (u > 0.75 ? (u - 0.75) * 1.4 : 0));
  g.part(T.hull);
  g.hull(st, V_SEC, k => (k === 0 ? [COL.white, T.none] : k === 1 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.cream, transom: COL.white });
  g.part();
  g.box(0, 1.65, 0.2, 2.9, 1.0, 5.0, COL.white);
  for (const sd of [1, -1]) g.box(sd * 1.455, 1.72, 0.3, 0.02, 0.38, 4.2, COL.glass);
  g.quad([1.4, 1.95, 2.72], [-1.4, 1.95, 2.72], [-1.3, 1.5, 2.95], [1.3, 1.5, 2.95], COL.glass);
  g.box(0, 2.18, -0.4, 2.6, 0.06, 3.6, COL.white);
  g.box(0.6, 2.5, 0.6, 0.7, 0.6, 0.5, COL.white);
  g.box(0, 3.15, -0.6, 2.4, 0.05, 2.6, COL.navy);
  for (const [x, z] of [[1.15, 0.65], [-1.15, 0.65], [1.15, -1.85], [-1.15, -1.85]]) g.bar([x, 2.2, z], [x, 3.12, z], 0.04, 0.04, COL.steel, false);
  for (const sd of [1, -1]) g.bar([sd * 1.55, 1.75, 2.8], [sd * 0.2, 1.75, 5.1], 0.03, 0.03, COL.steel, false);
  g.box(0, 1.05, -4.45, 3.0, 0.12, 1.4, COL.wood);
  g.box(0, 1.0, -3.3, 1.6, 0.35, 1.0, COL.cream);                                       // the aft seat
  for (const s of seats) {
    if (s.pose === 'helm') standing(g, s, { hat: 'cap', hatCol: COL.white });
    else seated(g, s, { legs: 'bench', lean: 0.02 });
  }
  g.who = 0;
}
function yacht(g) {
  const st = stations(12, -4.6, 4.9, 1.5, u => (u < 0.55 ? 0.82 + 0.18 * Math.sin(Math.PI * u / 1.1) : 1 - Math.pow((u - 0.55) / 0.45, 1.5) * 0.99), u => 0.85 + (u > 0.6 ? (u - 0.6) * 0.45 : 0), () => -0.45);
  g.part(T.hull);
  g.hull(st, [[1, 1], [0.97, 0.75], [0.8, 0.2], [0, 0]], k => (k === 0 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.cream, transom: COL.white });
  g.part();
  g.box(0, 1.15, 0.1, 2.0, 0.55, 3.2, COL.white);
  for (const sd of [1, -1]) g.box(sd * 1.005, 1.2, 0.2, 0.02, 0.18, 2.2, COL.glass);
  g.box(0, -0.85, 0.3, 0.12, 0.85, 1.4, COL.dark);
  g.bar([0, 1.4, 1.2], [0, 13.0, 1.2], 0.13, 0.17, COL.steel);
  g.bar([0, 2.05, 1.15], [0, 2.1, -3.6], 0.1, 0.12, COL.steel);
  g.bar([0, 2.25, 1.0], [0, 2.22, -3.3], 0.3, 0.32, COL.sail);
  g.bar([0, 12.9, 1.25], [0, 0.95, 4.85], 0.025, 0.025, COL.dark, false);
  g.bar([0, 12.9, 1.15], [0, 0.95, -4.55], 0.025, 0.025, COL.dark, false);
  for (const sd of [1, -1]) g.bar([sd * 1.45, 1.05, 3.6], [sd * 1.35, 1.05, -4.2], 0.03, 0.03, COL.steel, false);
  g.part(T.lampW); g.box(0, 13.1, 1.2, 0.14, 0.14, 0.14, COL.white); g.part();        // the anchor light (after dark)
}
function tug(g) {
  const st = stations(10, -6.6, 7.0, 2.5, u => (u < 0.6 ? 1 : 1 - Math.pow((u - 0.6) / 0.4, 1.4) * 0.85), u => 1.2 + (u > 0.6 ? (u - 0.6) * 0.8 : 0), () => -1.2);
  g.part(T.hull);
  g.hull(st, [[1, 1], [0.98, 0.62], [0.85, 0.2], [0, 0]], k => (k === 0 ? [COL.black, T.none] : k === 1 ? [COL.red, T.none] : [COL.dark, T.none]), { deck: COL.grey, transom: COL.red });
  g.part();
  for (let z = -5.5; z <= 4.5; z += 1.25) for (const sd of [1, -1]) g.box(sd * 2.56, 0.85, z, 0.22, 0.55, 0.55, COL.tyre);
  g.box(0, 1.25, 6.8, 2.2, 0.9, 0.5, COL.tyre);
  g.box(0, 2.1, 0.6, 3.6, 1.8, 4.6, COL.white);
  g.box(0, 3.75, 1.4, 3.0, 1.5, 2.4, COL.white);
  for (const sd of [1, -1]) g.box(sd * 1.51, 3.95, 1.4, 0.02, 0.6, 2.0, COL.glass);
  g.box(0, 3.95, 2.61, 2.6, 0.6, 0.02, COL.glass);
  g.box(0, 4.6, 1.4, 3.2, 0.12, 2.6, COL.red);
  g.box(0, 3.4, -1.6, 0.9, 2.6, 1.1, COL.funnel);
  g.box(0, 4.5, -1.6, 0.95, 0.35, 1.15, COL.red);
  g.box(0, 1.5, -4.6, 0.9, 0.6, 0.9, COL.dark);
  g.bar([0, 4.66, 1.0], [0, 6.3, 1.0], 0.1, 0.1, COL.steel);
}
// the game's own jet ski (src/water/jetski.js makeJetskiMesh: the same hull, seat and bars the player rides), its
// body colour the per-instance paint
const KEY = 0xff00ff;
function jetski(g, seats) {
  const grp = makeJetskiMesh(KEY), mesh = grp.children[0], geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const key = new THREE.Color(KEY), P = geo.attributes.position.array, C0 = geo.attributes.color.array;
  // (per triangle: the first vertex's colour says which)
  const Cl = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 9) for (let k = 0; k < 9; k++) Cl[i + k] = C0[i + (k % 3)];
  g.part();
  g.raw(P, Cl, (r, gg, b) => (Math.abs(r - key.r) + Math.abs(gg - key.g) + Math.abs(b - key.b) < 0.05 ? [T.hull, 1, 1, 1] : [T.none, r, gg, b]));
  geo.dispose(); mesh.geometry.dispose();
  for (const s of seats) {
    const neck = seated(g, s, { legs: 'astride', lean: 0.22, pfd: COL.orange });
    g.who = 1; g.part(); arms(g, s, neck, [0.36, 0.92, 0.3], [-0.36, 0.92, 0.3]);
  }
  g.who = 0; g.part();
}
// a ring tube on its rope (the rope runs along +z to the jet ski: src/river/traffic.js keeps it ROPE m behind)
export { ROPE };

function tube(g, seats) {
  const R = 0.85, r = 0.28, n = 10, m = 5;
  g.part(T.hull);
  const pt = (i, j) => { const a = i / n * Math.PI * 2, b = j / m * Math.PI * 2; return [(R + r * Math.cos(b)) * Math.cos(a), 0.18 + r * Math.sin(b), (R + r * Math.cos(b)) * Math.sin(a)]; };
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) g.quad(pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1), i % 2 ? COL.paint : 0xf4f4f0);
  g.part(); g.box(0, 0.12, 0, 1.3, 0.06, 1.3, 0x1a3d7a);                              // the floor
  g.bar([0, 0.35, 0.9], [0, 0.55, ROPE - 1.5], 0.025, 0.025, COL.yellow, false);         // the rope
  for (const s of seats) {
    // lying on it, head forward, holding the handles
    g.who = 1;
    g.part(shirtT(s)); g.bar([0, s.y + 0.04, s.z - 0.25], [0, s.y + 0.1, s.z + 0.35], 0.36, 0.22, COL.paint);
    g.part(skinT(s)); g.box(0, s.y + 0.2, s.z + 0.55, 0.18, 0.2, 0.22, COL.paint);
    g.bar([0.15, s.y + 0.1, s.z + 0.3], [0.32, s.y + 0.02, s.z + 0.62], 0.08, 0.08, COL.paint); g.bar([-0.15, s.y + 0.1, s.z + 0.3], [-0.32, s.y + 0.02, s.z + 0.62], 0.08, 0.08, COL.paint);
    g.part(); for (const sd of [1, -1]) g.bar([sd * 0.1, s.y, s.z - 0.25], [sd * 0.14, s.y - 0.04, s.z - 1.05], 0.13, 0.13, COL.shorts);
  }
  g.who = 0; g.part();
}

// a triangle sail between three points, both faces (the river's material is double-sided)
function sail(g, a, b, c, hex) { g.tri(a, b, c, hex); }
// a yacht under way: the hull, the coachroof, the mast, the main and the jib up (the heel: per instance, src/river/index.js)
function sailboat(g, seats) {
  const st = stations(12, -4.6, 4.9, 1.5, u => (u < 0.55 ? 0.82 + 0.18 * Math.sin(Math.PI * u / 1.1) : 1 - Math.pow((u - 0.55) / 0.45, 1.5) * 0.99), u => 0.85 + (u > 0.6 ? (u - 0.6) * 0.45 : 0), () => -0.45);
  g.part(T.hull);
  g.hull(st, [[1, 1], [0.97, 0.75], [0.8, 0.2], [0, 0]], k => (k === 0 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.cream, transom: COL.white });
  g.part();
  g.box(0, 1.15, 0.6, 2.0, 0.5, 2.6, COL.white);
  g.box(0, -0.85, 0.3, 0.12, 0.85, 1.4, COL.dark);
  g.bar([0, 1.4, 1.2], [0, 12.5, 1.2], 0.12, 0.15, COL.steel);
  g.bar([0, 2.05, 1.15], [0, 2.1, -3.7], 0.09, 0.11, COL.steel);
  sail(g, [0, 2.15, 1.05], [0, 12.2, 1.12], [0, 2.15, -3.6], COL.sailW);        // the main
  sail(g, [0, 11.0, 1.35], [0, 1.25, 4.75], [0.15, 1.35, 1.6], COL.sailW);     // the jib
  g.bar([0, 12.4, 1.25], [0, 0.95, 4.85], 0.02, 0.02, COL.dark, false);
  g.part(T.lampW); g.box(0, 12.6, 1.2, 0.14, 0.14, 0.14, COL.white); g.part();        // the masthead light
  for (const s of seats) seated(g, s, { legs: 'bench', hat: 'cap', lean: 0.02 });
  g.who = 0;
}
// a sailing dinghy: a small hull, a mast, one sail, the sailor sitting out on the side
function dinghy(g, seats) {
  const st = stations(8, -2.0, 2.2, 0.75, u => (u < 0.6 ? 1 : 1 - Math.pow((u - 0.6) / 0.4, 1.6) * 0.9), () => 0.38, () => -0.15);
  g.part(T.hull);
  g.hull(st, KAYAK_SEC, k => (k < 2 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.white });
  g.part();
  g.box(0, 0.36, -0.9, 0.9, 0.04, 1.4, COL.cockpit);
  g.bar([0, 0.4, 0.9], [0, 6.2, 0.9], 0.06, 0.06, COL.steel);
  g.bar([0, 0.95, 0.85], [0, 0.95, -1.9], 0.05, 0.05, COL.steel);
  sail(g, [0, 1.0, 0.8], [0, 6.0, 0.85], [0, 1.0, -1.85], COL.sailW);
  g.box(0, -0.45, 0.3, 0.05, 0.6, 0.35, COL.dark);                                    // the centreboard
  for (const s of seats) seated(g, s, { legs: 'bench', hat: 'cap', lean: -0.05, pfd: COL.orange });
  g.who = 0;
}
// a pontoon deck on two floats (party boats, houseboats): len x wid, the deck at y
function pontoonDeck(g, len, wid, y, deckHex) {
  for (const sd of [1, -1]) {
    const st = stations(6, -len / 2, len / 2, 0.42, u => (u > 0.85 ? 1 - (u - 0.85) / 0.15 * 0.7 : 1), () => 0.25, () => -0.35);
    for (const S of st) S.z = S.z;
    const R = st.map(S => ({ ...S }));
    // (a float off to the side: its loft, shifted)
    const off = sd * (wid / 2 - 0.5);
    const keep = g.p.length;
    g.hull(R, [[1, 1], [1, 0.5], [0.7, 0], [0, 0]], () => [COL.pontoon, T.none], { transom: COL.pontoon });
    for (let i = keep; i < g.p.length; i += 3) g.p[i] += off;
  }
  g.box(0, y - 0.08, 0, wid, 0.16, len, deckHex);
}
// a party / tour boat: a pontoon deck under a canopy, a bar, the rails, people about on it
function party(g, seats) {
  pontoonDeck(g, 13.5, 4.5, 0.95, COL.deckWood);
  g.part();
  for (const [x, z] of [[2.05, -5.5], [-2.05, -5.5], [2.05, 0], [-2.05, 0], [2.05, 5.0], [-2.05, 5.0]]) g.bar([x, 1.0, z], [x, 3.1, z], 0.08, 0.08, COL.steel, false);
  g.part(T.hull); g.box(0, 3.15, -0.2, 4.6, 0.12, 12.2, COL.paint);                 // the canopy (the boat's colour)
  g.part();
  for (const sd of [1, -1]) g.bar([sd * 2.2, 1.95, -6.5], [sd * 2.2, 1.95, 6.0], 0.05, 0.05, COL.steel, false);
  g.box(0, 1.5, 3.8, 2.6, 1.0, 0.8, COL.wood);                                       // the bar
  g.box(0, 1.35, -6.2, 1.4, 0.8, 0.8, COL.white);                                    // the helm
  g.part(T.lamp); for (let z = -5.5; z <= 5.5; z += 1.1) g.box(0, 3.05, z, 4.3, 0.05, 0.05, COL.lampY); g.part();   // festoon lights
  for (const s of seats) standing(g, s, { hat: s.f ? 'cap' : null, hatCol: 0xe8e8e8 });
  g.who = 0;
}
// a houseboat: pontoons, a box cabin with windows, a roof deck, a front deck with the wheel
function houseboat(g, seats) {
  pontoonDeck(g, 11, 4.0, 0.95, COL.deckWood);
  g.part();
  g.box(0, 1.95, -0.8, 3.6, 1.95, 6.6, COL.cream);
  g.part(T.hull); g.box(0, 2.98, -0.8, 3.8, 0.12, 7.0, COL.paint); g.part();
  for (const sd of [1, -1]) g.box(sd * 1.81, 2.15, -0.8, 0.02, 0.6, 5.6, COL.glass);
  g.box(0, 2.15, 2.51, 2.8, 0.6, 0.02, COL.glass);
  for (const sd of [1, -1]) g.bar([sd * 1.9, 1.85, 3.2], [sd * 1.6, 1.85, 5.3], 0.05, 0.05, COL.steel, false);
  g.box(0.6, 1.4, 4.0, 0.6, 0.85, 0.4, COL.white);                                   // the wheel's stand
  g.box(-1.1, 1.2, -3.6, 1.2, 0.5, 0.8, COL.wood);                                   // the stern bench
  for (const s of seats) { if (s.pose === 'stand') standing(g, s, { hat: 'wide' }); else seated(g, s, { legs: 'bench', lean: 0.02 }); }
  g.who = 0;
}
// the river cruise boat: two decks, the saloon's windows, the open upper deck, a stern paddlewheel, a funnel
function cruise(g, seats) {
  const st = stations(12, -11, 11, 3.0, u => (u < 0.7 ? 1 : 1 - Math.pow((u - 0.7) / 0.3, 1.5) * 0.85), u => 1.3 + (u > 0.7 ? (u - 0.7) * 0.6 : 0), () => -0.8);
  g.part(T.hull);
  g.hull(st, V_SEC, k => (k === 0 ? [COL.white, T.none] : k === 1 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.deckWood, transom: COL.white });
  g.part();
  g.box(0, 2.25, -0.5, 5.4, 1.9, 17, COL.white);                                     // the saloon
  g.part(T.lamp); for (const sd of [1, -1]) g.box(sd * 2.71, 2.3, -0.5, 0.02, 0.9, 15.5, COL.glass); g.part();   // (the saloon lit after dark)
  g.box(0, 3.22, -0.5, 5.8, 0.1, 17.6, COL.cream);                                   // the upper deck
  g.part(T.lamp); for (let z = -9; z <= 8; z += 1.4) for (const sd of [1, -1]) g.box(sd * 2.85, 4.25, z, 0.08, 0.08, 0.08, COL.lampY); g.part();   // the deck lights
  for (const sd of [1, -1]) g.bar([sd * 2.85, 4.1, -9], [sd * 2.85, 4.1, 8], 0.05, 0.05, COL.steel, false);
  g.part(T.hull); g.box(0, 5.4, 3.5, 5.0, 0.1, 6, COL.paint); g.part();             // the sun canopy
  for (const [x, z] of [[2.3, 0.7], [-2.3, 0.7], [2.3, 6.3], [-2.3, 6.3]]) g.bar([x, 3.25, z], [x, 5.35, z], 0.07, 0.07, COL.steel, false);
  g.box(0, 4.6, 7.5, 2.4, 1.6, 2.0, COL.white); g.box(0, 4.8, 8.52, 2.0, 0.6, 0.02, COL.glass);   // the wheelhouse
  g.box(0, 5.2, -2.0, 0.7, 2.0, 0.7, COL.wheel);                                     // the funnel
  // the paddlewheel astern: the drum and its paddles
  // (turning with the way it makes: K.wheel, about its axle)
  g.part(T.none, K.wheel, [0, 1.2, -12.2]);
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; g.bar([2.1, 1.2 + Math.sin(a) * 0.3, -12.2 + Math.cos(a) * 0.3], [2.1, 1.2 + Math.sin(a) * 1.05, -12.2 + Math.cos(a) * 1.05], 0.12, 0.12, COL.wheel, false); g.bar([-2.1, 1.2 + Math.sin(a) * 0.3, -12.2 + Math.cos(a) * 0.3], [-2.1, 1.2 + Math.sin(a) * 1.05, -12.2 + Math.cos(a) * 1.05], 0.12, 0.12, COL.wheel, false); g.box(0, 1.2 + Math.sin(a) * 1.0, -12.2 + Math.cos(a) * 1.0, 4.2, 0.08, 0.45, COL.wheel, 0); }
  g.part();
  g.box(0, 1.2, -12.2, 4.4, 0.3, 0.3, COL.dark);
  g.box(0, 2.6, -12.2, 4.6, 0.4, 2.6, COL.white);                                    // its housing
  for (const s of seats) standing(g, s, {});
  g.who = 0;
}
// a heritage timber tour boat: a white hull, a varnished timber saloon with its windows, the wheelhouse forward, an
// awning over the after deck, a flag astern
function heritage(g, seats) {
  const st = stations(12, -8.5, 8.5, 2.1, u => (u < 0.62 ? 0.92 + 0.08 * Math.sin(Math.PI * u / 1.24) : 1 - Math.pow((u - 0.62) / 0.38, 1.4) * 0.9), u => 1.15 + (u > 0.65 ? (u - 0.65) * 0.7 : 0) + (u < 0.1 ? (0.1 - u) * 1.2 : 0), () => -0.75);
  g.part(T.hull);
  g.hull(st, V_SEC, k => (k === 0 ? [COL.white, T.none] : k === 1 ? [COL.paint, T.hull] : [COL.white, T.none]), { deck: COL.deckWood, transom: COL.white });
  g.part();
  g.box(0, 1.85, 0.8, 3.3, 1.4, 8.5, COL.varnish);                                   // the timber saloon
  g.part(T.lamp); for (const sd of [1, -1]) g.box(sd * 1.66, 2.0, 0.8, 0.02, 0.6, 7.6, COL.glass); g.part();
  g.box(0, 2.6, 0.8, 3.6, 0.1, 9.0, COL.white);                                      // its roof
  g.box(0, 3.05, 4.4, 2.2, 0.9, 1.8, COL.varnish); g.box(0, 3.15, 5.31, 1.8, 0.45, 0.02, COL.glass);   // the wheelhouse
  for (const [x, z] of [[1.7, -3.6], [-1.7, -3.6], [1.7, -6.8], [-1.7, -6.8]]) g.bar([x, 1.2, z], [x, 2.7, z], 0.06, 0.06, COL.white, false);
  g.part(T.hull); g.box(0, 2.75, -5.2, 3.8, 0.06, 3.8, COL.paint); g.part();        // the awning
  g.bar([0, 1.2, -8.4], [0, 3.6, -8.4], 0.04, 0.04, COL.white); g.box(0, 3.35, -8.75, 0.02, 0.4, 0.6, COL.navy);   // the flag
  for (const sd of [1, -1]) g.bar([sd * 2.05, 1.75, -8], [sd * 2.05, 1.75, -3.4], 0.04, 0.04, COL.white, false);
  for (const s of seats) { if (s.pose === 'sit') seated(g, s, { legs: 'bench', lean: 0.02 }); else standing(g, s, { hat: s.pose === 'helm' ? 'cap' : null, hatCol: COL.white }); }
  g.who = 0;
}
// a volunteer marine rescue boat: an orange-collared rigid inflatable, a console, the radar arch with its lights
function rescue(g, seats) {
  const st = stations(9, -3.9, 4.1, 1.25, u => (u < 0.6 ? 1 : 1 - Math.pow((u - 0.6) / 0.4, 1.5) * 0.9), u => 0.75 + (u > 0.6 ? (u - 0.6) * 0.4 : 0), u => -0.45 + (u > 0.75 ? (u - 0.75) * 1.2 : 0));
  g.part();
  g.hull(st, V_SEC, k => [k === 0 ? COL.white : COL.collar, T.none], { deck: COL.grey, transom: COL.collar });
  for (const sd of [1, -1]) for (let z = -3.6; z < 3.4; z += 0.6) g.bar([sd * 1.35, 0.85, z], [sd * 1.35 * (z > 2 ? 0.75 : 1), 0.85, z + 0.6], 0.42, 0.42, COL.rescueOr, false);   // the collar
  g.box(0, 1.25, 0.6, 0.9, 0.9, 0.8, COL.white); g.box(0, 1.85, 0.75, 0.8, 0.4, 0.05, COL.glass);
  g.bar([1.0, 0.85, -2.4], [0.9, 2.6, -2.4], 0.08, 0.08, COL.steel, false); g.bar([-1.0, 0.85, -2.4], [-0.9, 2.6, -2.4], 0.08, 0.08, COL.steel, false);
  g.bar([0.9, 2.6, -2.4], [-0.9, 2.6, -2.4], 0.08, 0.08, COL.steel, false);
  g.box(0, 2.8, -2.4, 0.6, 0.25, 0.6, COL.white);                                    // the radar
  g.part(T.lamp); g.box(0.6, 2.72, -2.4, 0.2, 0.12, 0.12, COL.rescueOr); g.box(-0.6, 2.72, -2.4, 0.2, 0.12, 0.12, COL.rescueOr); g.part();   // its beacons
  g.box(0, 0.95, -4.1, 0.55, 0.8, 0.55, COL.white);                                  // the outboard
  for (const s of seats) standing(g, s, { hat: 'cap', hatCol: COL.rescueOr, shirt: COL.rescueOr });
  g.who = 0;
}
// ---- the far versions: a hull, a cabin / mast / sail where it has one, a speck for whoever's aboard (shirt A)
function farHull(g, len, wid, top, hex = COL.paint, tint = T.hull) {
  const st = stations(3, -len / 2, len / 2, wid / 2, u => (u < 0.6 ? 1 : 1 - (u - 0.6) / 0.4 * 0.95), () => top, () => -0.15);
  g.part(tint);
  g.hull(st, [[1, 1], [0, 0]], () => [hex, tint], { deck: hex, deckTint: tint });
  g.part();
}
const farPerson = (g, x, y, z) => { g.who = 1; g.part(T.shirtA); g.box(x, y + 0.45, z, 0.4, 0.9, 0.3, COL.paint); g.who = 0; g.part(); };   // (who: hidden when the game's own person is aboard)
const FAR = {
  kayak: g => { farHull(g, 4.3, 0.64, 0.24); farPerson(g, 0, 0.1, -0.2); },
  kayak2: g => { farHull(g, 5.4, 0.76, 0.24); farPerson(g, 0, 0.1, 0.85); farPerson(g, 0, 0.1, -0.95); },
  sup: g => { farHull(g, 3.2, 0.8, 0.11); g.part(T.shirtA); g.box(0, 1.0, 0, 0.4, 1.7, 0.3, COL.paint); g.part(); },
  eight: g => { farHull(g, 17.6, 0.6, 0.15); g.part(T.shirtB); g.box(0, 0.5, -0.5, 0.4, 0.7, 10.5, COL.paint); g.part(); g.box(0, 0.2, -0.5, 7, 0.04, 9.5, COL.white); },
  four: g => { farHull(g, 12.4, 0.6, 0.15); g.part(T.shirtB); g.box(0, 0.5, 0, 0.4, 0.7, 5.2, COL.paint); g.part(); g.box(0, 0.2, 0, 7, 0.04, 4.5, COL.white); },
  tinny: g => { farHull(g, 3.9, 1.6, 0.45, COL.alu, T.none); farPerson(g, 0.2, 0.3, -1.2); g.box(0, 0.6, -2.0, 0.3, 0.4, 0.4, COL.dark); },
  runabout: g => { farHull(g, 5.9, 2.2, 0.65, COL.white, T.none); g.box(0, 0.95, 0.4, 1.6, 0.5, 0.2, COL.glass); farPerson(g, 0.45, 0.6, -0.4); },
  cruiser: g => { farHull(g, 10.5, 3.4, 1.15, COL.white, T.none); g.box(0, 1.7, 0.2, 2.9, 1.0, 5, COL.white); g.box(0, 1.75, 0.3, 2.95, 0.35, 4.2, COL.glass); g.box(0, 3.15, -0.6, 2.4, 0.05, 2.6, COL.navy); },
  yacht: g => { farHull(g, 9.5, 3.0, 0.85, COL.white, T.none); g.box(0, 1.15, 0.1, 2.0, 0.5, 3.2, COL.white); g.box(0, 7, 1.2, 0.15, 12, 0.15, COL.steel); g.box(0, 2.2, -1.2, 0.3, 0.3, 4.6, COL.sail); },
  sailboat: g => { farHull(g, 9.5, 3.0, 0.85, COL.white, T.none); g.box(0, 7, 1.2, 0.15, 12, 0.15, COL.steel); sail(g, [0, 2.15, 1.05], [0, 12.2, 1.12], [0, 2.15, -3.6], COL.sailW); sail(g, [0, 11.0, 1.35], [0, 1.25, 4.75], [0.15, 1.35, 1.6], COL.sailW); },
  dinghy: g => { farHull(g, 4.2, 1.5, 0.38); sail(g, [0, 1.0, 0.8], [0, 6.0, 0.85], [0, 1.0, -1.85], COL.sailW); farPerson(g, 0.45, 0.3, -0.75); },
  tug: g => { farHull(g, 13.6, 5.0, 1.3, COL.red, T.none); g.box(0, 2.6, 0.8, 3.4, 2.8, 4.4, COL.white); g.box(0, 3.4, -1.6, 0.9, 2.6, 1.1, COL.funnel); },
  jetski: g => { farHull(g, 3.2, 1.1, 0.5); farPerson(g, 0, 0.55, -0.55); },
  tube: g => { farHull(g, 1.9, 1.9, 0.4); farPerson(g, 0, 0.0, 0); },
  party: g => { g.box(0, 0.45, 0, 4.5, 0.9, 13.5, COL.pontoon); g.box(0, 0.95, 0, 4.5, 0.1, 13.5, COL.deckWood); g.part(T.hull); g.box(0, 3.15, -0.2, 4.6, 0.12, 12.2, COL.paint); g.part(); for (const z of [-3.5, 0, 3]) farPerson(g, 0, 1.0, z); },
  houseboat: g => { g.box(0, 0.45, 0, 4.0, 0.9, 11, COL.pontoon); g.box(0, 1.95, -0.8, 3.6, 1.95, 6.6, COL.cream); g.part(T.hull); g.box(0, 2.98, -0.8, 3.8, 0.12, 7.0, COL.paint); g.part(); },
  heritage: g => { farHull(g, 17, 4.2, 1.15, COL.white, T.none); g.box(0, 1.85, 0.8, 3.3, 1.4, 8.5, COL.varnish); g.box(0, 2.6, 0.8, 3.6, 0.1, 9, COL.white); },
  rescue: g => { farHull(g, 8, 2.6, 0.8, COL.collar, T.none); g.box(0, 0.85, 0, 2.7, 0.4, 7, COL.rescueOr); g.box(0, 1.6, -2.4, 1.9, 2, 0.15, COL.steel); },
  cruise: g => { farHull(g, 22, 6, 1.3, COL.white, T.none); g.box(0, 2.25, -0.5, 5.4, 1.9, 17, COL.white); g.box(0, 2.3, -0.5, 5.45, 0.9, 15.5, COL.glass); g.box(0, 5.2, -2.0, 0.7, 2.0, 0.7, COL.wheel); g.box(0, 1.2, -12.2, 4.4, 2.2, 2.0, COL.wheel); },
};
// every variant of a group into one geometry
function buildGroup(name) {
  const g = new Geo(), V = VARIANTS[name], S = SEATS[name], tris = {};
  const mark = k => { const n0 = g.p.length / 9; return () => { tris[k] = g.p.length / 9 - n0; }; };
  if (name === 'far') {
    for (const k in V) { const d = mark('far_' + k); g.variant(V[k]); FAR[k](g); d(); }
  } else if (name === 'paddle') {
    let d = mark('kayak'); g.variant(V.kayak); kayak(g, 4.3, 0.64, S[V.kayak]); d();
    d = mark('kayak2'); g.variant(V.kayak2); kayak(g, 5.4, 0.76, S[V.kayak2], { blade: 0xd8d8d0 }); d();
    d = mark('sup'); g.variant(V.sup); sup(g, S[V.sup][0]); d();
  } else {
    let d = mark('eight'); g.variant(V.eight); eight(g, S[V.eight]); d();
    d = mark('tinny'); g.variant(V.tinny); tinny(g, S[V.tinny]); d();
    d = mark('tinny2'); g.variant(V.tinny2); tinny(g, S[V.tinny2]); d();
    d = mark('runabout'); g.variant(V.runabout); runabout(g, S[V.runabout]); d();
    d = mark('cruiser'); g.variant(V.cruiser); cruiser(g, S[V.cruiser]); d();
    d = mark('yacht'); g.variant(V.yacht); yacht(g); d();
    d = mark('tug'); g.variant(V.tug); tug(g); d();
    d = mark('jetski'); g.variant(V.jetski); jetski(g, S[V.jetski]); d();
    d = mark('tube'); g.variant(V.tube); tube(g, S[V.tube]); d();
    d = mark('four'); g.variant(V.four); eight(g, S[V.four], 6.2); d();
    d = mark('sailboat'); g.variant(V.sailboat); sailboat(g, S[V.sailboat]); d();
    d = mark('dinghy'); g.variant(V.dinghy); dinghy(g, S[V.dinghy]); d();
    d = mark('party'); g.variant(V.party); party(g, S[V.party]); d();
    d = mark('houseboat'); g.variant(V.houseboat); houseboat(g, S[V.houseboat]); d();
    d = mark('cruise'); g.variant(V.cruise); cruise(g, S[V.cruise]); d();
    d = mark('heritage'); g.variant(V.heritage); heritage(g, S[V.heritage]); d();
    d = mark('rescue'); g.variant(V.rescue); rescue(g, S[V.rescue]); d();
  }
  const geo = g.geometry();
  geo.userData.tris = tris;
  return geo;
}

// ---------------------------------------------------------------------------------------------- the material
const VS_COMMON = /* glsl */`
attribute vec3 aMisc;
attribute vec4 aAnim;
attribute vec3 aRest;
attribute vec4 iData;
attribute vec3 iTintA;
attribute vec4 iCrew;
uniform float uNight;
varying float vGlow;
mat3 rvRotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rvRotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rvRotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }
vec3 rvUnpack(float v) {                         // (0xRRGGBB in a float, sRGB -> linear; every division a power of two: exact)
  float r = floor(v / 65536.0), g = floor(mod(v, 65536.0) / 256.0), b = mod(v, 256.0);
  return pow(vec3(r, g, b) / 255.0, vec3(2.2));
}
`;
// (in the craft's frame: +z the bow, +x the left; iData: variant, stroke phase (rad) / the rod's pitch, stroke amount,
//  crew hidden)
const VS_ANIM = /* glsl */`
mat3 rvR = mat3(1.0);
{
  float k = aAnim.x, ph = iData.y, amp = iData.z, s = sin(ph), c = cos(ph);
  if (amp < 0.0 && k > 0.5 && k < 4.5) k = 0.0;                                              // (the crowd's crew: the gear still, in their hands - aRest)
  if (k > 0.5) {
    if (k < 1.5) rvR = rvRotY(c * 0.38 * amp) * rvRotZ(s * 0.55 * amp);                      // kayak paddle: roll, sweep
    else if (k < 2.5) rvR = rvRotX(-s * 0.62 * amp);                                          // SUP paddle: fore and aft
    else if (k < 4.5) { float sd = k < 3.5 ? 1.0 : -1.0;                                      // an oar: sweep, feather
      rvR = rvRotY(sd * s * 0.52 * amp) * rvRotZ(sd * (0.05 + 0.09 * c) * amp); }
    else if (k < 5.5) rvR = rvRotX(s * 0.3 * amp);                                            // leaning with the stroke
    else if (k < 6.5) rvR = rvRotY(c * 0.22 * amp);                                           // a paddler's twist
    else if (k < 7.5) rvR = rvRotX(-ph);                                                      // the rod: its pitch
    else rvR = rvRotX(ph);                                                                    // a paddlewheel: turning
  }
}
objectNormal = rvR * objectNormal;
`;
const VS_POS = /* glsl */`
transformed = rvR * (transformed - aAnim.yzw) + aAnim.yzw;
if (iData.z < 0.0) transformed += aRest;
if (abs(aMisc.x - iData.x) > 0.5 || (aMisc.z > 0.5 && iData.w > 0.5)) transformed = vec3(0.0);   // (another variant's; a stand-in someone real replaced)
`;
const VS_COLOR = /* glsl */`
#ifdef USE_COLOR
vGlow = aMisc.y > 6.5 ? uNight * 3.0 : aMisc.y > 5.5 ? uNight * 1.6 : 0.0;   // (lamps, after dark: white / warm)
if (aMisc.y > 0.5 && aMisc.y < 5.5) {
  float t = aMisc.y;
  vColor.rgb *= t < 1.5 ? iTintA : rvUnpack(t < 2.5 ? iCrew.x : t < 3.5 ? iCrew.y : t < 4.5 ? iCrew.z : iCrew.w);
}
#endif
`;
let _mat = null;
export function craftMaterial() {
  if (_mat) return _mat;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.62, metalness: 0.05, side: THREE.DoubleSide, name: 'river_craft' });
  const uNight = { value: 0 };
  m.userData.uNight = uNight;
  m.onBeforeCompile = sh => {
    sh.uniforms.uNight = uNight;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow > 0.0 ? (vGlow > 2.0 ? vec3(1.0) : vec3(1.0, 0.82, 0.5)) * vGlow : vec3(0.0);');
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + VS_COMMON)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + VS_ANIM)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VS_POS)
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + VS_COLOR);
  };
  m.customProgramCacheKey = () => 'river-craft-4';
  return (_mat = m);
}

// ---------------------------------------------------------------------------------------------- the instanced draws
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const WHITE = Object.freeze({ r: 1, g: 1, b: 1 }), NO_CREW = Object.freeze([0xffffff, 0xffffff, 0xffffff, 0xffffff]);
export class CraftMesh {
  constructor(scene, group, cap = 16) {
    const geo = buildGroup(group);
    this.group = group; this.cap = cap; this.n = 0; this.tris = geo.userData.tris;
    this.iData = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.iTintA = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.iCrew = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    for (const a of [this.iData, this.iTintA, this.iCrew]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iData', this.iData); geo.setAttribute('iTintA', this.iTintA); geo.setAttribute('iCrew', this.iCrew);
    const im = this.mesh = new THREE.InstancedMesh(geo, craftMaterial(), cap);
    im.name = 'river_' + group; im.count = 0; im.visible = false;
    im.castShadow = false; im.receiveShadow = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.matrixAutoUpdate = false; im.matrixWorldAutoUpdate = false;
    im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
    this.box = { x0: 0, z0: 0, x1: 0, z1: 0, y: 0 };
    scene?.add(im);
  }
  begin() { this.n = 0; }
  /** one craft: variant, position, yaw (+z the bow at 0), pitch (+ bow down), roll; the stroke's phase and amount;
   *  hideCrew (the game's own people aboard instead, or nobody); the hull's paint ({r, g, b} linear); crew: the two
   *  looks' [shirt, skin, shirt, skin] as 0xRRGGBB */
  push(variant, x, y, z, yaw, pitch, roll, phase, amp, hideCrew, tintA, crew) {
    if (this.n >= this.cap) return false;
    const i = this.n++;
    _e.set(pitch, yaw, roll, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z);
    _m.compose(_p, _q, _s); this.mesh.setMatrixAt(i, _m);
    const D = this.iData.array, A = this.iTintA.array, C = this.iCrew.array, cr = crew || NO_CREW, ta = tintA || WHITE;
    D[i * 4] = variant; D[i * 4 + 1] = phase; D[i * 4 + 2] = amp; D[i * 4 + 3] = hideCrew ? 1 : 0;
    A[i * 3] = ta.r; A[i * 3 + 1] = ta.g; A[i * 3 + 2] = ta.b;
    C[i * 4] = cr[0]; C[i * 4 + 1] = cr[1]; C[i * 4 + 2] = cr[2]; C[i * 4 + 3] = cr[3];
    const b = this.box;
    if (i === 0) { b.x0 = b.x1 = x; b.z0 = b.z1 = z; b.y = y; }
    else { if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (z < b.z0) b.z0 = z; if (z > b.z1) b.z1 = z; }
    return true;
  }
  end() {
    const im = this.mesh, n = this.n;
    im.count = n; im.visible = n > 0;
    if (!n) return;
    im.instanceMatrix.needsUpdate = true; this.iData.needsUpdate = true; this.iTintA.needsUpdate = true; this.iCrew.needsUpdate = true;
    for (const a of [im.instanceMatrix, this.iData, this.iTintA, this.iCrew]) { a.clearUpdateRanges?.(); a.addUpdateRange?.(0, n * a.itemSize); }
    // (the whole group culled as one: a sphere round every instance, plus the biggest craft's own reach - the mast, a rope)
    const b = this.box, s = im.boundingSphere;
    s.center.set((b.x0 + b.x1) / 2, b.y + 3, (b.z0 + b.z1) / 2);
    s.radius = Math.hypot(b.x1 - b.x0, b.z1 - b.z0) / 2 + 16;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); }
}

/** the three groups' draws: { paddle, boat (near), far (everything past the near ring), draws(), warm(on) } */
export function createCraftMeshes(scene, o = {}) {
  const paddle = new CraftMesh(scene, 'paddle', o.cap ?? 16), boat = new CraftMesh(scene, 'boat', o.boatCap ?? o.cap ?? 16), far = new CraftMesh(scene, 'far', o.farCap ?? 64);
  const all = [paddle, boat, far];
  return {
    paddle, boat, far,
    /** after dark (0..1): the lamps aboard glow (one uniform: every group's) */
    set night(v) { craftMaterial().userData.uNight.value = v; },
    draws: () => { let n = 0; for (const M of all) if (M.mesh.visible && M.n) n++; return n; },
    /** shader warm-up (main.js): one of each drawn at (x, y, z) so the program is built before play needs it */
    warm(on, x = 0, y = 0, z = 0) {
      for (const M of all) { M.begin(); if (on) M.push(0, x, y, z, 0, 0, 0, 0, 0, false, WHITE, NO_CREW); M.end(); }
    },
    dispose() { for (const M of all) M.dispose(); },
  };
}
/** triangles per variant (tests) */
export function craftTris() {
  const out = {};
  for (const g of ['paddle', 'boat', 'far']) { const geo = buildGroup(g); Object.assign(out, geo.userData.tris); out['group_' + g] = geo.attributes.position.count / 3; geo.dispose(); }
  return out;
}
/** how many vertices of each group are people (tests: the stand-ins hide when the real ones sit there) */
export function personVerts(group) {
  const geo = buildGroup(group), m = geo.attributes.aMisc.array;
  let n = 0; for (let i = 2; i < m.length; i += 3) if (m[i] > 0.5) n++;
  geo.dispose(); return n;
}
