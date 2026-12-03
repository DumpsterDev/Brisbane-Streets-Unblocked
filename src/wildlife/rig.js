// Wildlife bodies: low-poly, flat-shaded, vertex-coloured models (magpie, Torresian crow, pied currawong, white ibis,
// silver gull, brushtail possum), one InstancedMesh per species (one draw, one shadow draw), animated in the vertex
// shader. Every vertex carries aRig = (part, side, along, glow); each instance carries three vec4s of pose the AI
// writes every frame (no clips, no skeletons):
//   iA = (wing flap, hand flap (lags the arm), wings open 0 folded .. 1 spread, tail pitch)
//   iB = (head pitch (+ down), head yaw, leg swing, leg tuck (+ back))
//   iC = (head roll (the magpie's listening tilt), wing sweep (+ back), tail curl (the possum's) / the ibis's ankle bend,
//         eyeshine 0..1 (the possum's) / the ibis's head: packHead(thrust m, bill gape rad))
// The ibis (2026-10-23) uses `along` (aRig.z) twice more: on its neck and head (0 at the base of the neck .. 1 at the
// head and bill) the head thrust slides the head forward and stretches the S of the neck (the walking head-bob, the
// probe, the lunge at your pie); on its legs (1 below the ankle) the ankle bend folds the shank back and up - iC.z > 0
// bends the right leg, < 0 the left (the high, deliberate step). Every other species has along 0 there: unchanged.
// And aRig.w (the possum's eyeshine; birds never glow) tags two more ibis parts: 2 the lower mandible (it drops a
// little, about the base of the bill, as it croaks, squawks, lunges and probes: the gape packed with the thrust in
// iC.w, packHead), 3 the toes (they curl down as the foot lifts with the ankle bend, flat again as it lands).
// parts: 0 body, 1 inner wing, 2 outer wing (beyond the elbow), 3 folded wing, 4 head / neck (eyes too), 5 tail,
// 6 legs (front legs for the possum), 7 back legs. Bird local space: +z forward, +y up, +x the right wing.
import * as THREE from '../../vendor/three/three.module.js';

export const PARTS = { body: 0, wingIn: 1, wingOut: 2, folded: 3, head: 4, tail: 5, leg: 6, leg2: 7 };

// ---------------------------------------------------------------- building a model
class Builder {
  constructor() { this.pos = []; this.col = []; this.rig = []; }
  /** add a three.js geometry, transformed by m (Matrix4), coloured c (hex) or per-vertex fn(v) -> hex */
  add(geo, m, c, part, side = 0, along = null, glow = 0) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    const p = g.attributes.position, col = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      this.pos.push(x, y, z);
      col.setHex(typeof c === 'function' ? c(x, y, z) : c);
      this.col.push(col.r, col.g, col.b);
      // (glow.tri: tagged by its triangle's centre, so a tagged piece comes away cleanly - the ibis's lower mandible)
      let gw = glow;
      if (typeof glow === 'function') { if (glow.tri) { const t = i - i % 3; gw = glow((p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3, (p.getY(t) + p.getY(t + 1) + p.getY(t + 2)) / 3, (p.getZ(t) + p.getZ(t + 1) + p.getZ(t + 2)) / 3); } else gw = glow(x, y, z); }
      this.rig.push(part, side, along ? along(x, y, z) : 0, gw);
    }
    g.dispose();
    return this;
  }
  /** triangles from a flat list of [x, y, z] points (3 per triangle), coloured per vertex */
  tris(pts, colors, part, side = 0, along = null, glow = 0) {
    const col = new THREE.Color();
    for (let i = 0; i < pts.length; i++) {
      const [x, y, z] = pts[i];
      this.pos.push(x, y, z);
      col.setHex(Array.isArray(colors) ? colors[i] : colors);
      this.col.push(col.r, col.g, col.b);
      this.rig.push(part, side, along ? along(x, y, z) : 0, typeof glow === 'function' ? glow(x, y, z) : glow);
    }
    return this;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aRig', new THREE.Float32BufferAttribute(this.rig, 4));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}
const M4 = (x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
const BALL = new THREE.SphereGeometry(0.5, 8, 6), BALL_LO = new THREE.SphereGeometry(0.5, 6, 4), BOX = new THREE.BoxGeometry(1, 1, 1);
const CONE = new THREE.ConeGeometry(0.5, 1, 6).rotateX(Math.PI / 2);   // (tip to +z)
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 5);
const HEAD8 = new THREE.SphereGeometry(0.5, 8, 5);
/** the ibis's bill tip and its direction (the bird's own frame, m), posed as the shader poses the head (wlDeform, part 4):
 *  pitch / yaw = iB.x / iB.y, roll = iC.x, thrust = the head thrust (m). Writes pos and dir (Vector3s); no allocation. */
export const IBIS_BILL = { tip: [0, 0.516, 0.49], dir: [0, -0.034, 0.012], neck: [0, 0.43, 0.125] };
function headPose(v, P, tr, pitch, yaw, roll, thrust) {
  const N = IBIS_BILL.neck;
  let x = P[0] - N[0] * tr, y = P[1] - N[1] * tr, z = P[2] - N[2] * tr + thrust * tr, c, s, t;
  c = Math.cos(roll); s = Math.sin(roll); t = c * x - s * y; y = s * x + c * y; x = t;     // wlRZ
  c = Math.cos(pitch); s = Math.sin(pitch); t = c * y - s * z; z = s * y + c * z; y = t;  // wlRX
  c = Math.cos(yaw); s = Math.sin(yaw); t = c * x + s * z; z = -s * x + c * z; x = t;     // wlRY
  return v.set(x + N[0] * tr, y + N[1] * tr, z + N[2] * tr);
}
export function ibisBillTip(pitch, yaw, roll, thrust, pos, dir) {
  headPose(pos, IBIS_BILL.tip, 1, pitch, yaw, roll, thrust);
  headPose(dir, IBIS_BILL.dir, 0, pitch, yaw, roll, thrust).normalize();
  return pos;
}
/** the ibis's iC.w: the head thrust (m, -0.5..0.5) and the bill gape (rad, in 0.05 steps) in one float */
export const packHead = (thrust, gape = 0) => Math.round(Math.max(0, Math.min(0.6, gape)) * 20) + Math.max(-0.49, Math.min(0.49, thrust)) + 0.5;

/** a wing as a strip of quads from the shoulder out: lead / trail = [[x, z], ...] (x out from the shoulder, z fore / aft
 *  of it), split at the elbow (x >= elbow is the outer wing); colour fn(x, z, isLead) per vertex. Both sides. */
function wings(B, sh, lead, trail, elbow, colour, dihedral = 0.04) {
  for (const side of [-1, 1]) {
    for (let i = 0; i < lead.length - 1; i++) {
      const outer = lead[i][0] >= elbow - 1e-6;
      const P = ([x, z], up) => [side * (sh[0] + x), sh[1] + x * dihedral + (up || 0), sh[2] + z];
      const a = P(lead[i]), b = P(lead[i + 1]), c = P(trail[i + 1]), d = P(trail[i]);
      const ca = colour(lead[i][0], lead[i][1], true), cb = colour(lead[i + 1][0], lead[i + 1][1], true),
        cc = colour(trail[i + 1][0], trail[i + 1][1], false), cd = colour(trail[i][0], trail[i][1], false);
      // (winding is irrelevant: the material is double-sided)
      B.tris([a, b, c, a, c, d], [ca, cb, cc, ca, cc, cd], outer ? PARTS.wingOut : PARTS.wingIn, side);
    }
  }
}
function legs(B, hip, len, c, w = 0.012, feet = 0.05) {
  for (const s of [-1, 1]) {
    B.add(BOX, M4(s * hip[0], hip[1] - len / 2, hip[2], w, len, w), c, PARTS.leg, s);
    B.add(BOX, M4(s * hip[0], hip[1] - len + 0.004, hip[2] + feet * 0.35, w * 1.6, 0.008, feet), c, PARTS.leg, s);
  }
}

// colours
const BLACK = 0x121214, WHITE = 0xf2f2ee, GREYBILL = 0xa9b4bd;
/** each species: { geo, pivots: shoulder [x, y, z], elbow (m out), neck, tail, hip, hip2, scale } */
function makeMagpie() {
  const B = new Builder();
  const sh = [0.045, 0.235, 0.03], neck = [0, 0.27, 0.11], tail = [0, 0.215, -0.13], hip = [0.035, 0.17, 0.0];
  // body: black chest and belly, white nape and back, white rump / undertail
  B.add(BALL, M4(0, 0.22, 0, 0.13, 0.13, 0.27, -0.12), (x, y, z) => (y > 0.24 && z < -0.02 ? WHITE : z < -0.09 && y > 0.21 ? WHITE : BLACK), PARTS.body);
  // head + white nape, the bill (blue-grey, black tip), red-brown eye
  B.add(BALL, M4(0, 0.31, 0.15, 0.1, 0.095, 0.11), (x, y, z) => (z < 0.12 && y > 0.29 ? WHITE : BLACK), PARTS.head);
  B.add(CONE, M4(0, 0.305, 0.235, 0.032, 0.026, 0.085), (x, y, z) => (z > 0.26 ? BLACK : GREYBILL), PARTS.head);
  for (const s of [-1, 1]) B.add(BALL_LO, M4(s * 0.043, 0.322, 0.178, 0.013, 0.013, 0.013), 0x5a1a10, PARTS.head);
  // tail: white base, black band
  B.tris([[-0.05, 0.215, -0.17], [0.05, 0.215, -0.17], [0.06, 0.205, -0.36], [-0.05, 0.215, -0.17], [0.06, 0.205, -0.36], [-0.06, 0.205, -0.36]],
    [WHITE, WHITE, BLACK, WHITE, BLACK, BLACK], PARTS.tail);
  // folded wings: black with the white shoulder bar
  for (const s of [-1, 1]) B.add(BALL, M4(s * 0.058, 0.24, -0.05, 0.042, 0.075, 0.28, -0.1, 0, s * -0.15), (x, y, z) => (z > 0.0 && y > 0.23 ? WHITE : BLACK), PARTS.folded, s);
  // spread wings: span ~0.78 m, broad, rounded; white coverts on the inner wing
  const lead = [[0, 0.06], [0.1, 0.07], [0.17, 0.06], [0.26, 0.03], [0.33, -0.02], [0.35, -0.07]];
  const trail = [[0, -0.09], [0.1, -0.11], [0.17, -0.12], [0.26, -0.13], [0.32, -0.12], [0.35, -0.09]];
  wings(B, sh, lead, trail, 0.17, (x, z, L) => (L && x < 0.2 && x > 0.03 ? WHITE : BLACK));
  legs(B, hip, 0.12, 0x1d1d1d, 0.014, 0.05);
  return { geo: B.geometry(), pivots: { sh, elbow: 0.17, neck, tail, hip, hip2: hip } };
}
function makeCrow(pied) {
  const B = new Builder();
  const sh = [0.05, 0.26, 0.03], neck = [0, 0.29, 0.12], tail = [0, 0.235, -0.14], hip = [0.04, 0.18, 0.0];
  const body = pied ? 0x17171a : 0x0c0c10, eye = pied ? 0xf2d03a : 0xf4f4f4;
  B.add(BALL, M4(0, 0.24, 0, 0.15, 0.15, 0.32, -0.1), (x, y, z) => (pied && z < -0.12 && y < 0.22 ? WHITE : body), PARTS.body);
  B.add(BALL, M4(0, 0.33, 0.16, 0.11, 0.105, 0.125), body, PARTS.head);
  B.add(CONE, M4(0, 0.322, 0.26, 0.04, 0.038, 0.11), pied ? 0x101010 : 0x16161a, PARTS.head);
  for (const s of [-1, 1]) B.add(BALL_LO, M4(s * 0.047, 0.345, 0.19, 0.02, 0.02, 0.02), eye, PARTS.head);
  // tail: long; the currawong's has white tips
  B.tris([[-0.05, 0.235, -0.18], [0.05, 0.235, -0.18], [0.065, 0.22, -0.44], [-0.05, 0.235, -0.18], [0.065, 0.22, -0.44], [-0.065, 0.22, -0.44]],
    [body, body, pied ? WHITE : body, body, pied ? WHITE : body, pied ? WHITE : body], PARTS.tail);
  for (const s of [-1, 1]) B.add(BALL, M4(s * 0.066, 0.262, -0.06, 0.046, 0.085, 0.33, -0.08, 0, s * -0.15), (x, y, z) => (pied && z < -0.16 ? WHITE : body), PARTS.folded, s);
  // spread wings: crows ~1 m with fingered tips; the currawong's white "window" near the tip
  const lead = [[0, 0.07], [0.12, 0.08], [0.2, 0.07], [0.3, 0.04], [0.4, -0.01], [0.45, -0.07]];
  const trail = [[0, -0.1], [0.12, -0.13], [0.2, -0.14], [0.3, -0.15], [0.39, -0.14], [0.45, -0.1]];
  wings(B, sh, lead, trail, 0.2, (x, z, L) => (pied && x > 0.28 && x < 0.38 && !L ? WHITE : body), 0.05);
  legs(B, hip, 0.13, 0x111111, 0.016, 0.06);
  return { geo: B.geometry(), pivots: { sh, elbow: 0.2, neck, tail, hip, hip2: hip } };
}
/** a tapered tube between points: pts [[x, y, z]...], radii [r...], colours [hex per segment]; along(x,y,z) */
function tube(B, pts, radii, cols, part, along, sides = 6) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = new THREE.Vector3(...pts[i]), b = new THREE.Vector3(...pts[i + 1]), d = b.clone().sub(a), len = d.length();
    const g = new THREE.CylinderGeometry(radii[i + 1], radii[i], len + Math.min(radii[i], radii[i + 1]) * 0.8, sides, 1, true);   // (open: the ends are inside the next piece)
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    B.add(g, m, cols[i], part, 0, along);
    g.dispose();
  }
}
const hash3 = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
function makeIbis() {
  const B = new Builder();
  // Australian white ibis (Threskiornis molucca), from side-on photos: ~0.68 m to the top of the head, ~0.72 m bill tip
  // to tail; a deep, slightly hunched body; the neck in an S; a bare, wrinkly black head and upper neck with a sharp line
  // to the white feathers; a long, thick, strongly down-curved black bill (as long as the head and neck); black lacy
  // plumes drooping over the rump ("the black bum"); long dark pinkish-grey legs; grubby off-white plumage.
  const sh = [0.07, 0.455, 0.05], neck = [0, 0.43, 0.125], tail = [0, 0.46, -0.08], hip = [0.045, 0.35, 0.0];
  const ANKLE = 0.155;
  const WHITE = 0xe9e5da, GRUB = 0xcfc6b3, GRUB2 = 0xb5aa92, SKIN = 0x171615, SKIN2 = 0x24211f, BILL = 0x131211, PLUME = 0x1a1a1d, PLUME2 = 0x2c2c31, LEG = 0x4a3b3d;
  const grub = (x, y, z) => { const h = hash3(x, y, z); return y < 0.34 ? (h < 0.5 ? GRUB2 : GRUB) : h < 0.24 ? GRUB : h < 0.32 ? GRUB2 : WHITE; };
  // body: an egg, deep at the chest, tapering back to the rump; the back a little flatter than the belly
  const rearOf = z => (z < 0 ? Math.min(1, -z / 0.215) : 0), taperOf = r => 1 - 0.42 * Math.pow(r, 1.6);
  const midY = z => { const r = rearOf(z); return 0.405 - 0.035 * r * r + (z > 0 ? 0.012 * z / 0.17 : 0); };
  {
    const g = new THREE.SphereGeometry(0.5, 12, 8), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const ux = p.getX(i) * 2, uy = p.getY(i) * 2, uz = p.getZ(i) * 2;
      const z = uz * (uz > 0 ? 0.17 : 0.215), taper = taperOf(rearOf(z));
      p.setXYZ(i, ux * 0.098 * taper, midY(z) + uy * (uy > 0 ? 0.088 : 0.108) * taper, z);
    }
    B.add(g, null, grub, PARTS.body);
    g.dispose();
  }
  // the neck: an S up from the chest, white feathers below the line, bare black wrinkled skin above it
  const along = (x, y, z) => Math.max(0, Math.min(1, (y - 0.43) / 0.22 + Math.max(0, z - 0.2) * 3));
  const N = [[0, 0.40, 0.12], [0, 0.47, 0.17], [0, 0.525, 0.188], [0, 0.57, 0.193], [0, 0.61, 0.214], [0, 0.638, 0.244]];
  tube(B, N, [0.044, 0.036, 0.03, 0.025, 0.023, 0.025], [WHITE, WHITE, SKIN2, SKIN, SKIN2], PARTS.head, along, 6);
  // the ruff of white at the line (a sharp edge, slightly wider than the bare skin)
  tube(B, [[0, 0.5, 0.178], [0, 0.527, 0.189]], [0.035, 0.031], [0xf0ece2], PARTS.head, along, 7);
  // the bare black head: small but plainly wider than the neck, a little long
  B.add(HEAD8, M4(0, 0.654, 0.262, 0.07, 0.074, 0.098, -0.2), (x, y, z) => (hash3(x, y, z) < 0.3 ? SKIN2 : SKIN), PARTS.head, 0, along);
  // the eyes (the owner, 2026-10-23): small and round, a dark pupil in a thin brownish iris ring, set into the bare
  // head either side, just above and behind the base of the bill (two 9-sided discs an eye, in the same mesh)
  for (const s of [-1, 1]) {
    const ring = new THREE.CircleGeometry(0.5, 9).rotateY(s * Math.PI / 2), pupil = ring.clone();
    B.add(ring, M4(s * 0.0322, 0.667, 0.277, 1, 0.0185, 0.0185), 0x7a5532, PARTS.head, s, along);
    B.add(pupil, M4(s * 0.0328, 0.667, 0.2775, 1, 0.0125, 0.0125), 0x0b0706, PARTS.head, s, along);
    ring.dispose(); pupil.dispose();
  }
  // the bill: thick at the base, long and strongly down-curved, ~0.2 m along the curve
  const BL = [[0, 0.65, 0.288], [0, 0.645, 0.337], [0, 0.632, 0.382], [0, 0.611, 0.422], [0, 0.583, 0.455], [0, 0.55, 0.478], [0, 0.516, 0.49]];
  // one solid curved beak in two halves that meet flat along its centre line: the upper mandible (rounded top, stays
  // put) and the lower one (tagged 2: it drops a few degrees from the hinge at the base - the gape). Closed they are one
  // smooth piece; open, a thin V. Each tapers to the tip, the ends capped.
  const BR = [0.017, 0.014, 0.012, 0.0095, 0.008, 0.0062, 0.0042];
  {
    const n = BL.length, frames = [];
    for (let i = 0; i < n; i++) {
      const p0 = BL[Math.max(0, i - 1)], p1 = BL[Math.min(n - 1, i + 1)], dy = p1[1] - p0[1], dz = p1[2] - p0[2], L = Math.hypot(dy, dz);
      frames.push({ c: BL[i], uy: dz / L, uz: -dy / L, r: BR[i] });       // (up: the tangent turned a quarter, in the y-z plane)
    }
    const at = (f, a, half) => {   // a point of ring f at angle a (0 / PI: the sides; PI/2: the top of this half)
      const w = f.r * 0.82, h = f.r * Math.sin(a) * half;
      return [Math.cos(a) * w, f.c[1] + f.uy * h, f.c[2] + f.uz * h];
    };
    for (const [half, steps, tag] of [[1, 3, 0], [-1, 2, 2]]) {
      const A = []; for (let k = 0; k <= steps; k++) A.push(k / steps * Math.PI);
      const pts = [];
      for (let i = 0; i < n - 1; i++) {
        const f0 = frames[i], f1 = frames[i + 1];
        for (let k = 0; k < steps; k++) { const a = at(f0, A[k], half), b = at(f0, A[k + 1], half), c = at(f1, A[k + 1], half), d = at(f1, A[k], half); pts.push(a, b, c, a, c, d); }
        const a = at(f0, 0, half), b = at(f0, Math.PI, half), c = at(f1, Math.PI, half), d = at(f1, 0, half); pts.push(a, b, c, a, c, d);   // (the flat inner face)
      }
      const e = frames[n - 1];   // (the base sits inside the head; the tip closes to a point)
      for (let k = 0; k < steps; k++) pts.push(at(e, A[k], half), at(e, A[k + 1], half), [0, e.c[1], e.c[2]]);
      B.tris(pts, BILL, PARTS.head, 0, () => 1, tag);
    }
  }
  // the black plumes ("the black bum"): a lacy hood of black tertials draped over the rear of the back and the rump,
  // hanging down the flanks and past the tail, ragged at the end (rings along the body, 9 columns over the top)
  {
    const RINGS = [[-0.04, 0.45, 0.0], [-0.1, 0.9, 0.0], [-0.16, 1.1, 0.008], [-0.21, 1.2, 0.03], [-0.25, 1.15, 0.05], [-0.29, 0.8, 0.075]];
    const COLS = 9, ring = [];
    for (const [z, spread, droop] of RINGS) {
      const r = rearOf(z), t = taperOf(r), rx = 0.098 * Math.max(0.5, t) * 1.12 + 0.004, ry = 0.088 * Math.max(0.5, t) * 1.1 + 0.003;
      const cy = (z < -0.215 ? midY(-0.215) - (-0.215 - z) * 0.7 : midY(z)) - droop, pts = [];
      for (let c = 0; c < COLS; c++) {
        const th = (c / (COLS - 1) - 0.5) * 2 * spread * 1.45;            // (0 is the top of the back)
        const rag = z < -0.27 ? (c % 2 ? 0.03 : -0.012) : 0;                 // (lacy, ragged ends)
        pts.push([Math.sin(th) * rx, cy + Math.cos(th) * ry - (Math.abs(th) > 1.3 ? 0.012 : 0), z - rag]);
      }
      ring.push(pts);
    }
    for (let k = 0; k < ring.length - 1; k++) for (let c = 0; c < COLS - 1; c++) {
      const a = ring[k][c], b = ring[k][c + 1], d = ring[k + 1][c], e = ring[k + 1][c + 1];
      const c1 = (c + k) % 3 === 0 ? PLUME2 : PLUME, c2 = (c + k) % 2 ? PLUME : PLUME2;
      B.tris([a, b, e, a, e, d], [c1, c1, c2, c1, c2, c2], PARTS.tail);
    }
  }
  // a short white tail under them
  B.tris([[-0.045, 0.39, -0.19], [0.045, 0.39, -0.19], [0, 0.34, -0.3]], GRUB, PARTS.tail);
  // the folded wings: white along the flanks, under the plumes
  for (const s of [-1, 1]) B.add(BALL_LO, M4(s * 0.06, 0.43, -0.04, 0.07, 0.1, 0.3, -0.06, 0, s * -0.08), grub, PARTS.folded, s);
  // spread wings: ~1.2 m, broad and rounded, white with black fingered tips; the bare red skin under the arm
  const lead = [[0, 0.085], [0.14, 0.095], [0.26, 0.085], [0.38, 0.05], [0.49, 0.0], [0.555, -0.075]];
  const trail = [[0, -0.12], [0.14, -0.16], [0.26, -0.175], [0.38, -0.17], [0.48, -0.14], [0.555, -0.1]];
  wings(B, sh, lead, trail, 0.24, (x, z, L) => (x > 0.45 ? 0x151515 : x > 0.42 && !L ? 0x2a2a2a : x < 0.08 && !L ? 0xb04a40 : WHITE), 0.03);
  // legs: the shin from the belly to the ankle, the shank (it bends at the ankle: along 1) to long splayed toes
  for (const s of [-1, 1]) {
    const lo = (x, y) => (y < ANKLE + 0.004 ? 1 : 0);
    B.add(BOX, M4(s * hip[0], (hip[1] + ANKLE) / 2, 0, 0.02, hip[1] - ANKLE, 0.022), LEG, PARTS.leg, s, lo);
    B.add(BOX, M4(s * hip[0], ANKLE / 2 + 0.004, 0, 0.016, ANKLE, 0.017), LEG, PARTS.leg, s, lo);
    // three long front toes spread wide and a small hind toe (tagged 3: they curl as the foot lifts)
    const fx = s * hip[0], fy = 0.006;
    B.tris([[fx - 0.008, fy, -0.01], [fx - 0.046, fy, 0.078], [fx - 0.034, fy, 0.084], [fx + 0.008, fy, -0.01], [fx + 0.034, fy, 0.084], [fx + 0.046, fy, 0.078],
      [fx - 0.006, fy, -0.01], [fx - 0.004, fy, 0.1], [fx + 0.006, fy, -0.01], [fx + 0.006, fy, -0.01], [fx - 0.004, fy, 0.1], [fx + 0.004, fy, 0.1],
      [fx - 0.005, fy + 0.004, 0.0], [fx + 0.005, fy + 0.004, 0.0], [fx, fy + 0.002, -0.042]], LEG, PARTS.leg, s, lo, (x, y, z) => (Math.abs(z) > 0.012 ? 3 : 0));
  }
  return { geo: B.geometry(), pivots: { sh, elbow: 0.24, neck, tail, hip, hip2: hip, ankle: ANKLE, bill: [0, 0.65, 0.288] } };
}
function makeGull() {
  const B = new Builder();
  const sh = [0.045, 0.21, 0.03], neck = [0, 0.24, 0.1], tail = [0, 0.19, -0.13], hip = [0.035, 0.14, 0.0];
  const GREY = 0xb9c0c7, RED = 0xd8352a;
  B.add(BALL, M4(0, 0.19, 0, 0.13, 0.12, 0.28, -0.08), (x, y, z) => (y > 0.235 && z > -0.1 ? GREY : WHITE), PARTS.body);
  B.add(BALL, M4(0, 0.28, 0.14, 0.09, 0.085, 0.1), WHITE, PARTS.head);
  B.add(CONE, M4(0, 0.272, 0.215, 0.026, 0.024, 0.07), RED, PARTS.head);
  for (const s of [-1, 1]) B.add(BALL_LO, M4(s * 0.04, 0.292, 0.165, 0.014, 0.014, 0.014), 0xf4f4f4, PARTS.head);
  B.tris([[-0.045, 0.19, -0.17], [0.045, 0.19, -0.17], [0.0, 0.185, -0.3]], WHITE, PARTS.tail);
  for (const s of [-1, 1]) B.add(BALL, M4(s * 0.05, 0.215, -0.06, 0.036, 0.065, 0.31, -0.06, 0, s * -0.15), (x, y, z) => (z < -0.17 ? 0x151515 : GREY), PARTS.folded, s);
  // long narrow wings, grey with black-and-white tips
  const lead = [[0, 0.05], [0.12, 0.06], [0.2, 0.05], [0.3, 0.02], [0.4, -0.02], [0.46, -0.06]];
  const trail = [[0, -0.07], [0.12, -0.09], [0.2, -0.09], [0.3, -0.08], [0.4, -0.07], [0.46, -0.07]];
  wings(B, sh, lead, trail, 0.2, (x, z) => (x > 0.36 ? (x > 0.43 ? WHITE : 0x151515) : GREY), 0.06);
  legs(B, hip, 0.1, RED, 0.012, 0.05);
  return { geo: B.geometry(), pivots: { sh, elbow: 0.2, neck, tail, hip, hip2: hip } };
}
/** common brushtail possum: silver-grey, pale belly, big pointed ears, pink nose, a long dark bushy tail. +z forward. */
function makePossum() {
  const B = new Builder();
  const neck = [0, 0.22, 0.17], tail = [0, 0.2, -0.2], hip = [0.06, 0.15, 0.12], hip2 = [0.07, 0.17, -0.12];
  const FUR = 0x8a8682, PALE = 0xd9d2c4, DARK = 0x2b2826;
  B.add(BALL, M4(0, 0.2, 0, 0.2, 0.17, 0.42), (x, y, z) => (y < 0.15 ? PALE : FUR), PARTS.body);
  B.add(BALL, M4(0, 0.25, 0.23, 0.14, 0.12, 0.15), (x, y, z) => (y < 0.22 ? PALE : FUR), PARTS.head);
  B.add(CONE, M4(0, 0.235, 0.32, 0.07, 0.06, 0.09), FUR, PARTS.head);
  B.add(BALL_LO, M4(0, 0.24, 0.365, 0.03, 0.025, 0.02), 0xc98a8a, PARTS.head);                 // pink nose
  for (const s of [-1, 1]) {
    B.add(CONE, M4(s * 0.045, 0.32, 0.2, 0.05, 0.022, 0.09, -1.35, 0, s * 0.25), (x, y, z) => (y > 0.34 ? DARK : 0xc9a49a), PARTS.head);   // ears
    B.add(BALL_LO, M4(s * 0.045, 0.27, 0.29, 0.028, 0.028, 0.022), 0x0a0a0a, PARTS.head, s, null, 1);   // eyes (eyeshine)
  }
  // tail: 7 segments, darker towards the black brush at the end; `along` drives the curl
  for (let k = 0; k < 7; k++) {
    const z0 = -0.2 - k * 0.055, r = 0.05 + (k > 3 ? 0.012 : 0) - (k > 5 ? 0.01 : 0);
    B.add(CYL, M4(0, 0.2, z0 - 0.0275, r, 0.065, r, Math.PI / 2), k > 3 ? 0x1b1918 : DARK, PARTS.tail, 0, (x, y, z) => Math.max(0, -0.2 - z));
  }
  for (const s of [-1, 1]) {
    B.add(BOX, M4(s * hip[0], 0.075, hip[2], 0.04, 0.15, 0.05), DARK, PARTS.leg, s);
    B.add(BOX, M4(s * hip2[0], 0.08, hip2[2], 0.05, 0.17, 0.07), DARK, PARTS.leg2, s);
  }
  return { geo: B.geometry(), pivots: { sh: [0, 0, 0], elbow: 0, neck, tail, hip, hip2 } };
}
export const SPECIES = {
  magpie: makeMagpie, crow: () => makeCrow(false), currawong: () => makeCrow(true), ibis: makeIbis, gull: makeGull, possum: makePossum,
};

// ---------------------------------------------------------------- the shader
const HEAD = /* glsl */`
attribute vec4 aRig;
attribute vec4 iA;
attribute vec4 iB;
attribute vec4 iC;
uniform vec3 uSh; uniform float uElbow; uniform vec3 uNeck; uniform vec3 uTail; uniform vec3 uHip; uniform vec3 uHip2; uniform float uAnkle; uniform vec3 uBill; uniform float uTime; uniform float uCycle;
varying float vWlGlow;
vec3 wlRX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
vec3 wlRY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
vec3 wlRZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
vec3 wlDeform(vec3 p) {
  float part = aRig.x, side = aRig.y;
  vec4 A4 = iA, B4 = iB, C4 = iC;
  if (uCycle > 0.5) {   // (the ibis's MID flock: no brain, no JS - a seeded loop of probing the ground and looking about, from uTime; A4.x the seed. A uniform, not a define: the same program as every other bird - nothing to compile mid-game)
    float sd = A4.x, ph = fract(uTime * 0.11 + sd);
    float probe = smoothstep(0.0, 0.07, ph) * (1.0 - smoothstep(0.44, 0.52, ph));
    float jab = 0.5 + 0.5 * sin(uTime * 14.0 + sd * 40.0);
    A4 = vec4(0.0);
    B4 = vec4(mix(0.12 + 0.06 * sin(uTime * 0.9 + sd * 9.0), 1.12 + 0.1 * jab, probe), (1.0 - probe) * 0.45 * sin(uTime * 0.55 + sd * 13.0), 0.0, 0.0);
    C4 = vec4(0.0, 0.0, 0.0, 0.5 + probe * (0.13 + 0.04 * jab));
  }
  if (part > 0.5 && part < 2.5) {                       // spread wing: open, sweep, flap at the shoulder, the hand at the elbow
    vec3 sh = vec3(uSh.x * side, uSh.y, uSh.z);
    vec3 q = p - sh;
    float open = clamp(A4.z, 0.0, 1.0), k = mix(0.06, 1.0, open);
    q.x *= k; q.y *= k;
    if (part > 1.5) { vec3 el = vec3(side * uElbow * k, 0.0, 0.0); q = el + wlRZ(q - el, side * A4.y); }
    q = wlRY(q, side * C4.y);
    q = wlRZ(q, side * A4.x);
    return sh + q;
  }
  if (part > 2.5 && part < 3.5) {                       // folded wing: there while the wings are shut
    vec3 c = vec3(0.0, uSh.y, uSh.z);
    return c + (p - c) * (1.0 - smoothstep(0.15, 0.6, A4.z));
  }
  if (part > 3.5 && part < 4.5) {                       // head and neck
    float hw = C4.w, gape = floor(hw) / 20.0, thrust = fract(hw) - 0.5;   // (the ibis: packHead; the rest: along / tags 0)
    vec3 pp = p;
    if (aRig.w > 1.5 && aRig.w < 2.5) {                 // (the lower mandible drops from its hinge: most at the base, a thin V; the tips stay close)
      vec3 r = p - uBill; pp = uBill + wlRX(r, gape * (1.0 - 0.6 * smoothstep(0.0, 0.2, length(r))));
    }
    vec3 q = pp - uNeck;
    q.z += thrust * aRig.z;                             // (the ibis's head thrust, along the neck)
    q = wlRZ(q, C4.x); q = wlRX(q, B4.x); q = wlRY(q, B4.y);
    return uNeck + q;
  }
  if (part > 4.5 && part < 5.5) {                       // tail: pitch, and curl along it
    vec3 q = p - uTail;
    q = wlRX(q, -(A4.w + C4.z * aRig.z * 4.0));
    return uTail + q;
  }
  if (part > 5.5) {                                     // legs: swing (opposite sides out of step), tucked back in flight
    vec3 hp = part < 6.5 ? uHip : uHip2;
    vec3 h = vec3(hp.x * side, hp.y, hp.z);
    float a = B4.z * side * (part < 6.5 ? 1.0 : -1.0) + B4.w;
    vec3 q = p;
    float lift = max(0.0, C4.z * side);
    if (aRig.w > 2.5) { vec3 tb = vec3(h.x, 0.01, h.z); q = tb + wlRX(q - tb, lift * 1.3); }   // (the ibis's toes curl as the foot leaves the ground)
    if (aRig.z > 0.5) { vec3 an = vec3(h.x, uAnkle, h.z); q = an + wlRX(q - an, lift); }   // (the ibis's ankle)
    return h + wlRX(q - h, a);
  }
  return p;
}
`;
function inject(shader, piv, glow, time, cycle = false) {
  Object.assign(shader.uniforms, { uTime: time || { value: 0 }, uCycle: { value: cycle ? 1 : 0 },
    uSh: { value: new THREE.Vector3(...piv.sh) }, uElbow: { value: piv.elbow }, uNeck: { value: new THREE.Vector3(...piv.neck) },
    uTail: { value: new THREE.Vector3(...piv.tail) }, uHip: { value: new THREE.Vector3(...piv.hip) }, uHip2: { value: new THREE.Vector3(...piv.hip2) }, uAnkle: { value: piv.ankle ?? 0 }, uBill: { value: new THREE.Vector3(...(piv.bill || [0, 0, 0])) },
  });
  shader.vertexShader = HEAD + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed = wlDeform(position);\n  vWlGlow = aRig.w * iC.w;');
  if (glow) {
    shader.fragmentShader = 'varying float vWlGlow;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n  totalEmissiveRadiance += vWlGlow * vec3(2.8, 1.5, 0.45);');
  }
}

/** one species' instanced mesh: begin() / push(...) per animal / end() each frame */
export class Flock {
  /** opts: shadow; cycle (the ibis's MID flock: posed by the shader's own loop on uTime, its seed in iA.x - the CPU
   *  writes an animal once, when it joins); share: another Flock of the species whose vertex data this one reuses */
  constructor(scene, species, max = 64, { shadow = true, cycle = false, share = null } = {}) {
    let geo, pivots;
    if (share) { pivots = share.pivots; geo = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'color', 'aRig']) if (share.mesh.geometry.attributes[k]) geo.setAttribute(k, share.mesh.geometry.attributes[k]); geo.boundingSphere = share.mesh.geometry.boundingSphere; }
    else ({ geo, pivots } = SPECIES[species]());
    this.species = species; this.max = max; this.pivots = pivots; this.cycle = cycle; this.shared = !!share;
    this.uTime = { value: 0 };
    this.iA = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.iB = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.iC = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    for (const a of [this.iA, this.iB, this.iC]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iA', this.iA); geo.setAttribute('iB', this.iB); geo.setAttribute('iC', this.iC);
    const glow = species === 'possum';
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide });
    mat.onBeforeCompile = sh => inject(sh, pivots, glow, this.uTime, cycle);
    mat.customProgramCacheKey = () => 'wildlife' + (glow ? 'G' : '');
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    depth.onBeforeCompile = sh => inject(sh, pivots, false, this.uTime, cycle);
    depth.customProgramCacheKey = () => 'wildlifeDepth';
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.name = 'wildlife_' + species;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.customDepthMaterial = depth;
    this.mesh.castShadow = shadow; this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;             // (the instances move every frame: culled per animal in push)
    this.mesh.count = 0;
    scene?.add(this.mesh);
    this.n = 0;
    this.attrs = [this.mesh.instanceMatrix, this.iA, this.iB, this.iC];
    // (the upload is skipped when the same animals were drawn and none of them moved: moved / sig, set by the caller)
    this.moved = true; this.sig = 0; this.lastSig = -1; this.lastN = -1; this.uploads = 0; this.skips = 0;
  }
  begin() { this.n = 0; this.moved = false; this.sig = 0; }
  /** p {x, y, z}; yaw, pitch (+ nose down), roll; A, B, C: the pose vec4s ([4] arrays) */
  push(x, y, z, yaw, pitch, roll, s, A, B, C) { this.moved = true; this.sig = (this.sig * 31 + this.n + 7) | 0; return this._put(x, y, z, yaw, pitch, roll, s, A, B, C); }
  _put(x, y, z, yaw, pitch, roll, s, A, B, C) {
    if (this.n >= this.max) return false;
    const i = this.n++;
    _e.set(pitch, yaw, roll, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(s, s, s);
    _m.compose(_p, _q, _s); this.mesh.setMatrixAt(i, _m);
    this.iA.array.set(A, i * 4); this.iB.array.set(B, i * 4); this.iC.array.set(C, i * 4);
    return true;
  }
  /** push(), only when this animal moved since its last upload or the set of animals drawn changed (id: a small int) */
  pushIf(moved, id, x, y, z, yaw, pitch, roll, s, A, B, C) {
    this.sig = (this.sig * 31 + id + 1) | 0;
    if (moved) this.moved = true;
    return this._put(x, y, z, yaw, pitch, roll, s, A, B, C);
  }
  end() {
    this.mesh.count = this.n;
    const same = this.n === this.lastN && this.sig === this.lastSig && !this.moved;
    this.lastN = this.n; this.lastSig = this.sig;
    if (!this.n || same) { if (this.n) this.skips++; this.mesh.visible = this.n > 0; return; }
    this.mesh.visible = true; this.uploads++;
    // (only the rows in use go up: three.js uploads updateRanges when set)
    for (let k = 0; k < 4; k++) { const a = this.attrs[k]; a.needsUpdate = true; a.clearUpdateRanges?.(); a.addUpdateRange?.(0, this.n * a.itemSize); }
  }
  // (a Flock sharing another's vertex data leaves the geometry alone: disposing it would free the other's buffers)
  // (a shared flock's geometry is its own wrapper - the other flock's vertex attributes plus its OWN instance buffers -
  //  so it is disposed too, or those instance buffers stay on the GPU. three.js re-uploads a shared vertex attribute
  //  for the other flock if it is still drawn: tools/test_lifecycle.mjs counts it)
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.mesh.customDepthMaterial.dispose(); }
}
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();
