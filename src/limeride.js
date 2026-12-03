// Riding a Lime Gen 4 e-scooter in third person (the player only).
//
// Parked Limes stay one baked mesh each (assets.js / scooter.js). The one you ride swaps in an articulated copy split
// out of the same geometry: stem, bars, display, headlight, fork, front fender and front wheel turn on the raked
// steering head; both wheels spin at v / r; the kickstand folds. The scooter rolls into turns about its tyre contact
// line, pitches over kerbs and slopes (per-wheel ground height), dives under braking and buzzes over pavers.
//
// The rider is posed on top of the 'Ride' clip with two-bone IK: feet planted on the deck (or the ground), hands on
// the grips wherever the bars point, knees soaking up bumps (a spring-damper torso), weight forward under power and
// back under braking, hips and shoulders into the turn with the head held level, a little balance sway. From rest
// you kick off with the back foot (Lime's motor only engages at ~3 km/h) and when you stop the back foot goes down.
// E steps on (from the right-hand side, left foot first) and steps off again.
//
// Drive model: hub-motor torque that fades towards top speed, ~0.45 g hand brake, a turning circle limited by the bar
// lock at walking pace and by ~0.53 g of cornering above it. No speed limit: main.js passes Infinity as the cap, or 0
// with a flat battery / in the water; the old zone caps and the 44 km/h governor are gone.
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { A, vehicleMats, bakedLampMaterial } from './assets.js';

const GRAV = 9.81;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const ramp = (t, a, b) => sstep((t - a) / (b - a));
const angWrap = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

// ------------------------------------------------------------------ Lime Gen 4 geometry
// Scooter frame (glTF, tools/make_vehicles.py build_scooter): +z forward, +x = the rider's left, y up, origin on the
// ground midway between the axles.
const HEAD_P = new THREE.Vector3(0, 0.34, 0.35);                  // stem foot, on the steering axis
const HEAD_DIR = new THREE.Vector3(0, 0.79, -0.10).normalize();   // steering axis = stem line, raked back ~7°
const GRIP = new THREE.Vector3(0.23, 1.18, 0.25);                  // left grip centre (right grip: x mirrored)
const KS_P = new THREE.Vector3(0.07, 0.11, -0.03);                 // kickstand pivot (left side, under the deck)
const KS_DIR = new THREE.Vector3(0.07, -0.098, -0.08).normalize(); // deployed leg
const KS_FOLD = new THREE.Vector3(0.005, -0.1, -1).normalize();    // folded back, tucked under the deck edge

// ------------------------------------------------------------------ drive model (SI units)
// (2026-10-03, the user: "increase scooter speed": ~45% more top speed and ~40% more shove than the real 350 W Gen 4,
//  which did 30 km/h and 0-25 in ~6 s. Brakes and cornering grip went up with it so it still stops and turns.)
// (2026-10-05, the user: "no speed limit on any bikes please": no governor at all now - main.js passes no cap, only 0
//  for a flat battery / the water. The motor keeps pulling until drag holds it, ~73 km/h on the flat: fast and a bit
//  wild; the wall / pedestrian crash rules still throw you off.)
const A_MOTOR = 3.0;      // m/s² off the line (was 2.7; 1.9 before that)
const V_TOP = 30;         // motor torque fades with speed (was 15.5: nothing left at ~44 km/h)
const DRAG = 0.0035;      // aerodynamic drag per (m/s)² (was 0.0055)
// The game Lime's top speed on the flat: where the fading motor meets rolling resistance and drag (~20.2 m/s). Not a
// cap - nothing holds it there (main.js passes Infinity); it's for the HUD and tests.
export const LIME_TOP = 20.2;  // m/s, ~73 km/h (was 12.2, ~44 km/h with a governor)
const KICK_V = 0.85;      // Lime's motor only engages above ~3 km/h: from rest you kick off
const KICK_A = 2.6;       // while the kicking foot is planted
const BRAKE = 4.4;        // hand brake + regen, ~0.45 g (6 m/s² would pitch a rider over the bars)
const A_LAT = 5.2;        // cornering ~0.53 g (was 4.6): the turning circle opens up with speed - 29 m radius at
                          // 44 km/h, ~78 m flat out
const DELTA_MAX = 0.55;   // bar lock ~31° -> ~1.3 m tightest radius at walking pace

// ------------------------------------------------------------------ rider layout
const ANK = 0.085;        // ankle above the sole (human.glb rest pose)
// spots: kind 0 = on the deck (rig space, x/z in metres), 1 = on the ground in the scooter's yaw frame, 2 = a fixed
// ground point in the world. yaw = toe direction (0 = straight ahead, + = towards the rider's left)
const DECK_L = { kind: 0, x: 0.005, z: 0.085, yaw: 0.12 };     // front foot, just behind the stem
const DECK_R = { kind: 0, x: 0.03, z: -0.2, yaw: -0.62 };      // back foot across the tail, toes out ~35°
const DOWN_R = { kind: 1, x: -0.28, z: -0.06, yaw: -0.3 };     // stopped: back foot down beside the deck
const PLANT_R = { kind: 1, x: -0.19, z: 0.03, yaw: -0.12 };    // where it plants to kick off
const SIDE_L = { kind: 1, x: -0.25, z: 0.06, yaw: 0.05 };      // standing beside it (right-hand side)
const SIDE_R = { kind: 1, x: -0.45, z: -0.07, yaw: -0.14 };
const SIDE_HIP = { x: -0.35, z: -0.01 };
const RIDE_HIP = new THREE.Vector3(-0.01, 0.9, -0.075);         // both feet on the deck, knees soft (~30°)
// grip centre from the wrist (along the knuckles / out of the palm) and the wrist's bend over the bar: a closed
// hand (makeFists) wraps the grip; the open-hand fallback lies over it with the fingers hooked down
const GRIP_FIST = { d: 0.072, n: 0.027, pitch: 0.12 }, GRIP_OPEN = { d: 0.068, n: 0.03, pitch: 0.5 };
// road texture by surface code (osm/data.js CODES): bump height (m) and mean spacing (m). Asphalt road / busway:
// the odd patch; footpath, plaza and Mall pavers: joints every metre or so; grass, sand, garden: lumpy.
const BUMP_A = [0.004, 0.004, 0.004, 0.004, 0.005, 0.012, 0.004, 0.005, 0.004, 0.012, 0.004, 0.003, 0.005, 0.012];
const BUMP_GAP = [1.2, 1.2, 4, 1.2, 1.1, 0.7, 1.2, 2.2, 4, 0.7, 1.2, 3, 1.1, 0.7];

// ------------------------------------------------------------------ temporaries (no per-frame allocation)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _na = new THREE.Vector3(), _nb = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _e1 = new THREE.Euler();
const _Y = new THREE.Vector3(0, 1, 0), _ONE = new THREE.Vector3(1, 1, 1);
const _fm = new THREE.Matrix4(), _fc = new THREE.Vector3();
// rotation whose columns are (a, b, a x b); a, b unit and perpendicular
function frameQ(q, a, b) { _fc.crossVectors(a, b); _fm.makeBasis(a, b, _fc); return q.setFromRotationMatrix(_fm); }

// ------------------------------------------------------------------ splitting the baked scooter
// Weld a non-indexed geometry by position and label every triangle with its connected island.
function triIslands(g) {
  const pos = g.attributes.position.array, nv = pos.length / 3, nt = nv / 3;
  const ids = new Map(), vid = new Int32Array(nv);
  let n = 0;
  for (let i = 0; i < nv; i++) {
    const k = Math.round(pos[i * 3] * 1e4) + ',' + Math.round(pos[i * 3 + 1] * 1e4) + ',' + Math.round(pos[i * 3 + 2] * 1e4);
    let id = ids.get(k); if (id === undefined) { id = n++; ids.set(k, id); }
    vid[i] = id;
  }
  const par = new Int32Array(n); for (let i = 0; i < n; i++) par[i] = i;
  const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  for (let t = 0; t < nt; t++) { join(vid[t * 3], vid[t * 3 + 1]); join(vid[t * 3], vid[t * 3 + 2]); }
  const isl = new Map();
  for (let t = 0; t < nt; t++) {
    const r = find(vid[t * 3]);
    let s = isl.get(r);
    if (!s) isl.set(r, s = { tris: [], min: new THREE.Vector3(1e9, 1e9, 1e9), max: new THREE.Vector3(-1e9, -1e9, -1e9), c: new THREE.Vector3() });
    s.tris.push(t);
    for (let k = 0; k < 3; k++) {
      const i = (t * 3 + k) * 3;
      _v1.set(pos[i], pos[i + 1], pos[i + 2]); s.min.min(_v1); s.max.max(_v1); s.c.add(_v1);
    }
  }
  for (const s of isl.values()) s.c.multiplyScalar(1 / (s.tris.length * 3));
  return [...isl.values()];
}
function pickTris(g, tris) {
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name], n = a.itemSize, src = a.array, dst = new src.constructor(tris.length * 3 * n);
    let o = 0;
    for (const t of tris) for (let k = t * 3 * n, e = k + 3 * n; k < e; k++) dst[o++] = src[k];
    out.setAttribute(name, new THREE.BufferAttribute(dst, n));
  }
  return out;
}
// Which part of the scooter an island belongs to.
function classify(s, mat) {
  if (mat === 'Tyre' || mat === 'Rim') return s.c.z > 0 ? 'wheelF' : 'wheelR';
  if (s.c.x > 0.05 && s.max.y < 0.13 && s.c.z < 0.05 && s.c.z > -0.2) return 'stand';          // kickstand leg + foot
  if (s.max.y > 0.45) return 'steer';                                                            // stem, bars, grips, levers, display, lamp
  if (s.c.z > 0.2) {                                                                             // fork legs + front fender turn,
    const neck = s.max.y - s.min.y > 0.15 && s.max.y < 0.42 && Math.max(-s.min.x, s.max.x) < 0.036; // the head tube doesn't
    return neck ? 'frame' : 'steer';
  }
  return 'frame';
}
// Colour + surface attributes so a new box merges with the baked body (vertex colours, aSurface = rough/metal/coat).
function paintedBox(sx, sy, sz, rotX, x, y, z, rgb, rough, metal) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  g.deleteAttribute('uv');
  g.rotateX(rotX); g.translate(x, y, z);
  const n = g.attributes.position.count, col = new Float32Array(n * 3), sur = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = rgb[0]; col[i * 3 + 1] = rgb[1]; col[i * 3 + 2] = rgb[2]; sur[i * 3] = rough; sur[i * 3 + 1] = metal; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSurface', new THREE.BufferAttribute(sur, 3));
  return g;
}

let TPL;   // undefined = not tried yet, null = not available
function template() {
  if (TPL !== undefined) return TPL;
  TPL = null;
  const T = A.vehicles?.scooter;
  if (!T || !T.parts?.body?.length) return null;
  const B = { frame: [], steer: [], wheelF: [], wheelR: [], stand: [] }, GL = { frame: [], steer: [] }, LP = { frame: [], steer: [] };
  const split = (g, mat, into, aux) => {
    const byKey = {};
    for (const s of triIslands(g)) {
      let k = classify(s, mat);
      if (aux) k = k === 'steer' || (k !== 'frame' && s.c.z > 0.2) ? 'steer' : 'frame';
      (byKey[k] ||= []).push(...s.tris);
    }
    for (const k in byKey) into[k].push(pickTris(g, byKey[k]));
  };
  for (const g of T.parts.body) split(g, g.userData.name, B, false);
  for (const g of T.parts.glass) split(g, 'Glass', GL, true);
  for (const g of T.parts.lamp) split(g, g.userData.name, LP, true);
  const merge = l => (l.length ? (l.length > 1 ? mergeGeometries(l) : l[0]) : null);
  const out = {};
  for (const k in B) out[k] = merge(B[k]);
  if (!out.frame || !out.steer || !out.wheelF || !out.wheelR) return null;
  out.frameGlass = merge(GL.frame); out.steerGlass = merge(GL.steer); out.frameLamp = merge(LP.frame); out.steerLamp = merge(LP.steer);
  // deck top: the grip tape (highest frame point over the standing area)
  const p = out.frame.attributes.position.array;
  let top = 0;
  for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i]) < 0.08 && p[i + 2] > -0.34 && p[i + 2] < 0.29 && p[i + 1] < 0.25) top = Math.max(top, p[i + 1]);
  out.deckTop = top || 0.163;
  // wheels: centre each on its axle; dark "spoke" marks on the silver rims so the spin reads
  for (const k of ['wheelF', 'wheelR']) {
    const g = out[k]; g.computeBoundingBox();
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    out[k + 'C'] = c; out.wheelRad = (g.boundingBox.max.y - g.boundingBox.min.y) / 2;
    g.translate(-c.x, -c.y, -c.z);
    const marks = [g];
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5 + (k === 'wheelF' ? 0.3 : 0);
      for (const sx of [-1, 1]) marks.push(paintedBox(0.004, 0.036, 0.014, Math.PI / 2 - a, sx * 0.0285, Math.sin(a) * 0.046, Math.cos(a) * 0.046, [0.03, 0.03, 0.033], 0.6, 0.2));
    }
    out[k] = mergeGeometries(marks);
  }
  // steering head frame: +y along the stem axis, pivot at the stem foot; steer parts live in it
  out.headQ = new THREE.Quaternion().setFromUnitVectors(_Y, HEAD_DIR);
  const headInv = new THREE.Matrix4().compose(HEAD_P, out.headQ, _ONE).invert();
  for (const k of ['steer', 'steerGlass', 'steerLamp']) if (out[k]) out[k].applyMatrix4(headInv);
  out.axleFHead = out.wheelFC.clone().applyMatrix4(headInv);
  const hqi = out.headQ.clone().invert();
  out.gripSteer = [GRIP.clone().sub(HEAD_P).applyQuaternion(hqi), GRIP.clone().setX(-GRIP.x).sub(HEAD_P).applyQuaternion(hqi)];
  out.stand?.translate(-KS_P.x, -KS_P.y, -KS_P.z);
  out.standFold = new THREE.Quaternion().setFromUnitVectors(KS_DIR, KS_FOLD);
  out.wheelbase = out.wheelFC.z - out.wheelRC.z;
  TPL = out;
  return out;
}
function buildRig(T) {
  const { bodyMat, glassMat } = vehicleMats, lampMat = bakedLampMaterial('2233');   // (ridden: lamps on day and night)
  const mesh = (g, m, shadow) => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = shadow; return o; };
  const root = new THREE.Group(); root.name = 'lime_ride_rig';
  root.add(mesh(T.frame, bodyMat, true));
  if (T.frameGlass) root.add(mesh(T.frameGlass, glassMat, false));
  if (T.frameLamp) root.add(mesh(T.frameLamp, lampMat, false));
  const rearW = new THREE.Group(); rearW.position.copy(T.wheelRC); root.add(rearW);
  const rearM = mesh(T.wheelR, bodyMat, true); rearW.add(rearM);
  const standP = new THREE.Group(); standP.position.copy(KS_P); root.add(standP);
  if (T.stand) standP.add(mesh(T.stand, bodyMat, true));
  const head = new THREE.Group(); head.position.copy(HEAD_P); head.quaternion.copy(T.headQ); root.add(head);
  const steer = new THREE.Group(); head.add(steer);
  steer.add(mesh(T.steer, bodyMat, true));
  if (T.steerGlass) steer.add(mesh(T.steerGlass, glassMat, false));
  if (T.steerLamp) steer.add(mesh(T.steerLamp, lampMat, false));
  const frontW = new THREE.Group(); frontW.position.copy(T.axleFHead); steer.add(frontW);
  const frontM = mesh(T.wheelF, bodyMat, true); frontW.add(frontM);
  return { root, steer, frontM, rearM, standP };
}

// ------------------------------------------------------------------ closed hands on the grips
// The open civilian hand can only rest on a bar. human.glb's SERT glove shell is a hand closed round a grip, skinned
// to the same 17 bones: a copy in the rider's skin tone stands in for each hand while it holds a grip, and a
// per-player flag on the body material discards that bare hand (the glove's cuff covers the wrist seam).
// Grip centre in the closed hand, from the wrist: 0.072 along the knuckles, 0.027 out of the palm (make_human.py).
function makeFists(human) {
  const root = human.glb?.root, H = A.human;
  let body = null;
  root?.traverse(o => { if (!body && o.isSkinnedMesh && /^Body(F)?Merged$/.test(o.name) && o.visible) body = o; });
  const src = H?.scene?.getObjectByName(body?.name === 'BodyFMerged' ? 'SERT_GlovesF' : 'SERT_Gloves');
  let shell = null;
  src?.traverse(o => { if (!shell && o.isSkinnedMesh && o.material?.name === 'SERT_Glove') shell = o; });
  if (!body || !shell || !body.material?.userData?.partColors) return null;
  const bones = body.skeleton.bones, iL = bones.findIndex(b => b.name === 'handL'), iR = bones.findIndex(b => b.name === 'handR');
  if (iL < 0 || iR < 0 || shell.skeleton.bones.map(b => b.name).join() !== bones.map(b => b.name).join()) return null;
  // skin-toned closed hands, one per side (the shell holds both: left hand at +x in the rest pose)
  const g = shell.geometry.index ? shell.geometry.toNonIndexed() : shell.geometry;
  const pos = g.attributes.position.array, nt = pos.length / 9, sides = [[], []];
  for (let t = 0; t < nt; t++) sides[pos[t * 9] + pos[t * 9 + 3] + pos[t * 9 + 6] > 0 ? 0 : 1].push(t);
  const skin = new THREE.MeshStandardMaterial({ color: body.material.userData.partColors.value[0].clone(), roughness: 0.56, metalness: 0 });
  const fists = sides.map(tris => {
    const m = new THREE.SkinnedMesh(pickTris(g, tris), skin);
    m.name = 'lime_grip_hand'; m.castShadow = true; m.frustumCulled = false; m.visible = false;
    body.parent.add(m);
    m.bind(body.skeleton, body.bindMatrix);
    return m;
  });
  // bare-hand discard, this player's material only: a '-limegrip' variant of the body's shader. grip() makes it on the
  // first ride (not here: LimeRide.prepare builds all this behind the start screen, and switching the body's shader
  // there put one more ~2.4 s skinned cloth program into the warm-up). proxy() is a stand-in body with the same material
  // made the same way, which LimeRide.precompile compiles but never draws: three.js shares programs by cache key, so the
  // first E finds the variant already built (2026-10-03: the first E at a Lime froze 1.7-3.2 s compiling it).
  const hide = { value: new THREE.Vector2(0, 0) }, idx = { value: new THREE.Vector2(iL, iR) };
  const inject = (prev, self) => (sh, r) => {
    prev?.call(self, sh, r);
    sh.uniforms.uHideHands = hide; sh.uniforms.uHandIdx = idx;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uHandIdx;\nvarying vec2 vHandLR;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vHandLR = vec2(0.0);
#ifdef USE_SKINNING
vHandLR = vec2(dot(skinWeight, step(abs(skinIndex - vec4(uHandIdx.x)), vec4(0.5))), dot(skinWeight, step(abs(skinIndex - vec4(uHandIdx.y)), vec4(0.5))));
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uHideHands;\nvarying vec2 vHandLR;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vHandLR.x * uHideHands.x > 0.5 || vHandLR.y * uHideHands.y > 0.5) discard;');
  };
  const keyOf = m => (m.customProgramCacheKey ? m.customProgramCacheKey() : '');
  let gripped = null;                             // the body material that has the variant (a new outfit's gets it too)
  function grip() {
    const mat = body.material;
    if (!mat || mat === gripped) return;
    const key = keyOf(mat);
    mat.onBeforeCompile = inject(mat.onBeforeCompile, mat);
    mat.customProgramCacheKey = () => key + '-limegrip';
    mat.needsUpdate = true;
    gripped = mat;
  }
  function proxy() {
    const mat = body.material;
    if (!mat || mat === gripped) return null;
    const ud = mat.userData, pm = new mat.constructor();
    mat.userData = {};                            // (copy() JSON-clones userData: the cloth uniforms hold the print atlas)
    try { pm.copy(mat); } finally { mat.userData = ud; }
    const key = keyOf(mat);
    pm.onBeforeCompile = inject(mat.onBeforeCompile, mat);
    pm.customProgramCacheKey = () => key + '-limegrip';
    const m = new THREE.SkinnedMesh(body.geometry, pm);
    m.name = 'lime_grip_shader_proxy'; m.frustumCulled = false; m.castShadow = body.castShadow; m.receiveShadow = body.receiveShadow;
    m.bind(body.skeleton, body.bindMatrix);
    return m;
  }
  return { fists, hide, grip, proxy, body, set(l, r) { fists[0].visible = l; fists[1].visible = r; hide.value.set(l ? 1 : 0, r ? 1 : 0); } };
}

// ------------------------------------------------------------------ rider IK
const BN = ['hips', 'spine', 'chest', 'neck', 'head', 'upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
const SIDES = ['L', 'R'];
class RiderIK {
  constructor(h) {
    this.h = h; this.ok = false;
    const root = h.glb?.root; if (!root) return;
    const b = this.b = {};
    for (const n of BN) { const o = root.getObjectByName(n); if (!o || !o.isBone) return; b[n] = o; }
    let sk = null; root.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
    if (!sk) return;
    const rq = {}, rp = {}, p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4();
    sk.bones.forEach((bone, i) => { m.copy(sk.boneInverses[i]).invert().decompose(p, q, s); rq[bone.name] = q.clone(); rp[bone.name] = p.clone(); });
    for (const n of BN) if (!rq[n]) return;
    this.len = { thigh: rp.thighL.distanceTo(rp.shinL), shin: rp.shinL.distanceTo(rp.footL), upper: rp.upperarmL.distanceTo(rp.forearmL), fore: rp.forearmL.distanceTo(rp.handL) };
    // K = frame(a0, b0)^-1 * rest: a segment posed with axis a and bend side b is frame(a, b) * K
    const K = (n, a0, b0) => frameQ(new THREE.Quaternion(), a0, b0).invert().multiply(rq[n]);
    const Yof = n => new THREE.Vector3(0, 1, 0).applyQuaternion(rq[n]);
    const down = new THREE.Vector3(0, -1, 0), fwd = new THREE.Vector3(0, 0, 1), back = new THREE.Vector3(0, 0, -1), up = new THREE.Vector3(0, 1, 0);
    this.K = {};
    for (const sd of SIDES) {
      this.K['thigh' + sd] = K('thigh' + sd, down, fwd);          // knee bends forward
      this.K['shin' + sd] = K('shin' + sd, down, fwd);
      this.K['foot' + sd] = K('foot' + sd, fwd, up);              // rest foot: flat, toes ahead
      const ax = Yof('upperarm' + sd);                             // A-pose arm, elbow at the back
      this.K['upperarm' + sd] = K('upperarm' + sd, ax, back);
      this.K['forearm' + sd] = K('forearm' + sd, ax, back);
      const palm = new THREE.Vector3(sd === 'L' ? ax.y : -ax.y, -Math.abs(ax.x), 0).normalize();   // palm towards the thigh
      this.K['hand' + sd] = K('hand' + sd, Yof('hand' + sd), palm);
    }
    this.Qh = new THREE.Quaternion(); this.Ph = new THREE.Vector3(); this.Qs = new THREE.Quaternion(); this.Ps = new THREE.Vector3();
    this.Qc = new THREE.Quaternion(); this.Pc = new THREE.Vector3();
    this.tq = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
    this.jt = new THREE.Vector3(); this.el = new THREE.Vector3(); this.wr = new THREE.Vector3(); this.fd = new THREE.Vector3(); this.pn = new THREE.Vector3(); this.pole = new THREE.Vector3();
    this.miss = 0; this.err = { footL: 0, footR: 0, handL: 0, handR: 0 };
    this.fists = makeFists(h);
    this.grip = this.fists ? GRIP_FIST : GRIP_OPEN;
    this.ok = true;
  }
  // Two-bone IK: root joint A to end target T, lengths l1/l2, bend towards pole. Writes the upper / lower segment
  // rotations (rig space) into q1 / q2; the middle joint into mid.
  solve2(A, T, l1, l2, pole, K1, K2, q1, q2, mid) {
    _v1.subVectors(T, A);
    let d = _v1.length();
    const u = _v2.copy(_v1).multiplyScalar(1 / Math.max(d, 1e-6));
    const d0 = d;
    d = clamp(d, Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.9995);
    this.miss = d0 - d;                       // > 0: target out of reach by this much (debug: LimeRide.ik.err)
    const p = _v3.copy(pole).addScaledVector(u, -pole.dot(u));
    if (p.lengthSq() < 1e-8) p.set(0, 0, 1).addScaledVector(u, -u.z);
    p.normalize();
    const ca = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
    mid.copy(A).addScaledVector(u, ca * l1).addScaledVector(p, sa * l1);
    const a1 = _v4.subVectors(mid, A).normalize();
    const b1 = _v1.copy(p).addScaledVector(a1, -p.dot(a1)).normalize();
    frameQ(q1, a1, b1).multiply(K1);
    const a2 = _v4.copy(A).addScaledVector(u, d).sub(mid).normalize();
    const b2 = _v1.copy(p).addScaledVector(a2, -p.dot(a2)).normalize();
    frameQ(q2, a2, b2).multiply(K2);
  }
  // T: targets in rig space (see LimeRide.T). Bones hold the clip pose on entry; limbs blend with it by their weights.
  apply(T) {
    const b = this.b;
    b.hips.position.copy(T.hipP);
    b.hips.quaternion.copy(T.hipQ);
    b.spine.quaternion.setFromEuler(T.spine);
    b.chest.quaternion.setFromEuler(T.chest);
    b.neck.quaternion.setFromEuler(T.neck);
    b.head.quaternion.setFromEuler(T.head);
    const Qh = this.Qh.copy(b.hips.quaternion), Ph = this.Ph.copy(b.hips.position);
    const Qs = this.Qs.copy(Qh).multiply(b.spine.quaternion), Ps = this.Ps.copy(b.spine.position).applyQuaternion(Qh).add(Ph);
    this.Qc.copy(Qs).multiply(b.chest.quaternion); this.Pc.copy(b.chest.position).applyQuaternion(Qs).add(Ps);
    for (let i = 0; i < 2; i++) this.leg(SIDES[i], T.foot[i]);
    for (let i = 0; i < 2; i++) this.arm(SIDES[i], T.hand[i]);
  }
  leg(sd, F) {
    const b = this.b, K = this.K, th = b['thigh' + sd], sh = b['shin' + sd], ft = b['foot' + sd], [qT, qS, qF] = this.tq;
    const hip = this.jt.copy(th.position).applyQuaternion(this.Qh).add(this.Ph);
    const pole = this.pole.copy(F.f).addScaledVector(F.n, 0.15);                  // knee over the toes
    this.solve2(hip, F.p, this.len.thigh, this.len.shin, pole, K['thigh' + sd], K['shin' + sd], qT, qS, this.el);
    this.err['foot' + sd] = this.miss;
    frameQ(qF, F.f, F.n).multiply(K['foot' + sd]);
    th.quaternion.copy(_q1.copy(this.Qh).invert().multiply(qT));
    sh.quaternion.copy(_q1.copy(qT).invert().multiply(qS));
    ft.quaternion.copy(_q1.copy(qS).invert().multiply(qF));
  }
  // the hand hooks over the grip: fingers along the forearm pitched down about the bar axis, palm onto the grip
  handFrame(H, dir) {
    const G = this.grip;
    const fd = this.fd.copy(dir).addScaledVector(H.ax, -dir.dot(H.ax)).normalize();
    fd.applyQuaternion(_q4.setFromAxisAngle(H.ax, G.pitch));
    const pn = this.pn.crossVectors(H.ax, fd).normalize();
    if (pn.y > 0) pn.negate();
    this.wr.copy(H.g).addScaledVector(fd, -G.d).addScaledVector(pn, -G.n);
  }
  arm(sd, H) {
    const w = H.w; if (w <= 0.001) return;
    const b = this.b, K = this.K, ua = b['upperarm' + sd], fa = b['forearm' + sd], hd = b['hand' + sd], [qU, qF, qH] = this.tq;
    const sh = this.jt.copy(ua.position).applyQuaternion(this.Qc).add(this.Pc);
    const pole = this.pole.set(sd === 'L' ? 0.62 : -0.62, -0.28, -0.73);         // elbows out and back
    this.handFrame(H, _v4.subVectors(H.g, sh));
    this.solve2(sh, this.wr, this.len.upper, this.len.fore, pole, K['upperarm' + sd], K['forearm' + sd], qU, qF, this.el);
    this.handFrame(H, _v4.subVectors(this.wr, this.el));                           // re-aim along the solved forearm
    this.solve2(sh, this.wr, this.len.upper, this.len.fore, pole, K['upperarm' + sd], K['forearm' + sd], qU, qF, this.el);
    this.err['hand' + sd] = this.miss;
    frameQ(qH, this.fd, this.pn).multiply(K['hand' + sd]);
    // share the wrist twist with the forearm so the wrist doesn't candy-wrap
    const l3 = _q1.copy(qF).invert().multiply(qH);
    const half = _q2.set(0, l3.y, 0, l3.w).normalize();
    _qi.identity().slerp(half, 0.5);
    qF.multiply(_qi);
    l3.premultiply(_q3.copy(_qi).invert());
    ua.quaternion.slerp(_q2.copy(this.Qc).invert().multiply(qU), w);
    fa.quaternion.slerp(_q2.copy(qU).invert().multiply(qF), w);
    hd.quaternion.slerp(l3, w);
  }
}

// ------------------------------------------------------------------ the ride
const mkFoot = () => ({ p: new THREE.Vector3(), f: new THREE.Vector3(0, 0, 1), n: new THREE.Vector3(0, 1, 0) });
const mkHand = () => ({ g: new THREE.Vector3(), ax: new THREE.Vector3(1, 0, 0), w: 0 });
const mkStep = () => ({ a: null, b: null, t: 1, T: 1, lift: 0 });

export class LimeRide {
  // ctx: { groundY(x, z), surfaceAt(x, z), walkable(x, z) }. Hooks main.js sets: onParked(sc), onJolt(strength).
  constructor(ctx) {
    this.ctx = ctx;
    this.rig = null; this.ik = null; this.sc = null; this.phase = null; this.human = null;
    this.T = { hipP: new THREE.Vector3(), hipQ: new THREE.Quaternion(), spine: new THREE.Euler(), chest: new THREE.Euler(), neck: new THREE.Euler(), head: new THREE.Euler(), foot: [mkFoot(), mkFoot()], hand: [mkHand(), mkHand()] };
    this.feet = [mkStep(), mkStep()];
    this.plant = { kind: 2, x: 0, z: 0, yaw: 0 };
    this.startL = { kind: 2, x: 0, z: 0, yaw: 0 }; this.startR = { kind: 2, x: 0, z: 0, yaw: 0 };
    this.Mroot = new THREE.Matrix4(); this.Mdeck = new THREE.Matrix4(); this.MdeckInv = new THREE.Matrix4();
    this.Qbody = new THREE.Quaternion(); this.Qdeck = new THREE.Quaternion(); this.QdeckInv = new THREE.Quaternion();
    this.dPos = new THREE.Vector3(); this.dScale = new THREE.Vector3();
    this.sideHipP = new THREE.Vector3(); this.sideHipQ = new THREE.Quaternion(); this.rideHipP = new THREE.Vector3(); this.rideHipQ = new THREE.Quaternion();
    this.startHipP = new THREE.Vector3(); this.startHipQ = new THREE.Quaternion();
    this.reset();
  }
  reset() {
    Object.assign(this, { t: 0, phaseT: 0, kappa: 0, pivot: 0, yawRate: 0, thr: 0, brk: 0, throttle: 0, acc: 0, aS: 0, dist: 0, spin: 0,
      roll: 0, pitch: 0, heave: 0, delta: 0, fold: 0, gF: 0, gR: 0, bumpNext: 1, yb: 0, vb: 0, ydPrev: 0, hipOff: 0,
      rear: 'deck', kickPh: 0, kickT: 0, pushT: 0, pushing: false, stopT: 0, fdw: 0, kickW: 0, rollT: 0, str: 0, heading: 0, s: 1, bumpI: 0,
      wheelie: 0, wheelieLean: 0 });   // (a manual: main.js sets both each frame from src/wheelie.js - the pitch up, the lean back 0..1)
    if (!this.bumps) this.bumps = Array.from({ length: 6 }, () => ({ s: -99, a: 0, w: 0.05 }));
    for (const b of this.bumps) b.s = -99;
  }
  available() { return !!template() && !!A.human; }
  // The first E at a Lime froze for 1.7-3.2 s (2026-10-03): the closed hands give the player's body material a
  // '-limegrip' shader variant, one skinned cloth program compiled on the spot. Now main.js warmShaders calls:
  //   prepare(human)   before it compiles the scene: the rider IK, the closed hands (their skin material gets compiled
  //                    with the scene) and the articulated scooter (~20 ms that the first E also spent)
  //   precompile(...)  after it: the '-limegrip' variant for the screen and for the night glow's render target, through
  //                    a stand-in body that is never drawn. renderer.compile() only starts those compiles (the GPU process
  //                    builds them in the background while the title screen is up), so the load doesn't wait for them,
  //                    and the first ride's grip() finds them by cache key.
  prepare(human) {
    const T = template(); if (!T || !A.human || !human) return false;
    if (!this.ik || this.ik.h !== human) { this.ik = new RiderIK(human); this.proxy = null; }
    if (!this.rig) this.rig = buildRig(T);
    return this.ik.ok;
  }
  precompile(renderer, camera, scene, ...targets) {
    const f = this.ik?.fists;
    if (!f || !renderer?.compile || !scene) return false;
    const m = this.proxy ||= f.proxy();
    if (!m) return false;
    const was = renderer.getRenderTarget?.() ?? null;
    try { for (const t of [null, ...targets]) { renderer.setRenderTarget?.(t); renderer.compile(m, camera, scene); } }
    finally { renderer.setRenderTarget?.(was); }
    return true;
  }
  get active() { return this.phase === 'mount' || this.phase === 'ride' || this.phase === 'dismount'; }
  get busy() { return this.phase === 'mount' || this.phase === 'dismount'; }          // input locked
  get stepping() { return this.phase === 'dismount'; }                                 // off the fare, still animating

  // E on a Lime: swap in the articulated scooter and step on from where the player stands
  attach(sc, human, player, animate = true) {
    const T = template(); if (!T) return false;
    if (!this.ik || this.ik.h !== human) this.ik = new RiderIK(human);
    if (!this.ik.ok) return false;
    this.ik.fists?.grip();                        // the body's '-limegrip' shader (built ahead: precompile above)
    if (!this.rig) this.rig = buildRig(T);
    this.reset();
    this.sc = sc; this.human = human; this.T0 = T;
    this.s = human.body.scale.y || 1;
    const u = sc.root.userData;
    u.body.add(this.rig.root);
    if (u.asset) u.asset.visible = false;
    this.rig.root.visible = true;
    this.heading = sc.ry;
    const g0 = this.ctx.groundY(sc.x, sc.z);
    this.gF = this.gR = g0; this.yb = g0 + T.deckTop; this.ydPrev = this.yb;
    this.fold = 0;
    // where the player is standing now (world), for the walk-up
    const h0 = player.heading, lx = Math.cos(h0), lz = -Math.sin(h0);
    Object.assign(this.startL, { x: player.x + lx * 0.1, z: player.z + lz * 0.1, yaw: h0 });
    Object.assign(this.startR, { x: player.x - lx * 0.1, z: player.z - lz * 0.1, yaw: h0 });
    this.start = { x: player.x, z: player.z, h: h0 };
    this.placeScooter(0);
    _v1.set(SIDE_HIP.x, 0, SIDE_HIP.z).applyMatrix4(this.Mroot);
    const d = Math.hypot(_v1.x - player.x, _v1.z - player.z);
    this.appT = animate ? clamp(d / 1.7, 0.18, 0.75) : 0;
    this.phase = animate ? 'mount' : 'ride';
    this.phaseT = 0;
    if (animate) {
      this.setStep(0, this.startL, SIDE_L, 0, this.appT * 0.75, 0.07);
      this.setStep(1, this.startR, SIDE_R, -this.appT * 0.3, this.appT * 0.7, 0.07);   // right foot a beat later
      this.rear = 'down';
    } else {
      this.setStep(0, DECK_L, DECK_L, 0, 1, 0); this.setStep(1, DOWN_R, DOWN_R, 0, 1, 0);
      this.rear = 'down'; this.fdw = 1; this.fold = 1;
    }
    return true;
  }
  // E again (slow enough, not in the Mall): the fare is settled by main.js; this animates stepping off
  beginDismount() {
    if (this.phase !== 'ride') return false;
    this.phase = 'dismount'; this.phaseT = 0; this.pushing = false;
    const f = this.feet[1];
    this.offT0 = this.rear === 'down' && f.t >= f.T ? 0 : 0.22;
    if (this.offT0) this.stepFrom(1, DOWN_R, 0.22, 0.06);
    this.rear = 'down';
    return true;
  }
  // put the static scooter back (instantly: crashes, respawn, teleport, or the end of the step-off)
  detach(human) {
    const sc = this.sc;
    if (sc) {
      const u = sc.root.userData;
      if (this.rig && this.rig.root.parent) this.rig.root.parent.remove(this.rig.root);
      if (u.asset) u.asset.visible = true;
      u.body.rotation.set(0, 0, 0); u.body.position.set(0, 0, 0);
    }
    const h = human || this.human;
    if (h?.root) { h.root.rotation.set(0, h.root.rotation.y, 0); if (sc) h.root.rotation.y = sc.ry; }
    this.ik?.fists?.set(false, false);
    this.sc = null; this.phase = null; this.human = null;
  }

  // ---------------------------------------------------------------- drive (called from main.js updatePlayer)
  // fwd: +1 throttle, -1 brake; str: +1 right, -1 left; cap: zone speed cap (m/s). Sets sc.v, returns the yaw rate.
  drive(dt, sc, fwd, str, cap) {
    this.str = str;
    const v0 = sc.v;
    if (this.phase !== 'ride') {                  // stepping on / off: brake held, no power, no steering
      sc.v = Math.max(0, sc.v - BRAKE * dt); this.thr = 0; this.throttle = 0;
      this.kappa *= Math.max(0, 1 - dt * 6); this.pivot = 0;
      this.acc = (sc.v - v0) / Math.max(dt, 1e-4);
      return (this.yawRate = 0);
    }
    const thrIn = fwd > 0 ? 1 : 0, brkIn = fwd < 0 ? 1 : 0;
    this.thr += (thrIn - this.thr) * Math.min(1, dt / (thrIn ? 0.35 : 0.1));   // thumb throttle rolls on
    this.brk += (brkIn - this.brk) * Math.min(1, dt / 0.15);
    this.rearFoot(dt, sc.v, thrIn, cap);
    let v = sc.v, a = 0;
    const motor = v >= KICK_V * 0.9 && cap > 0.3 && v < cap;
    if (motor) a += this.thr * A_MOTOR * (1 - (v / V_TOP) ** 2);
    if (this.pushing) a += KICK_A;
    if (v > 0) a -= 0.22 + DRAG * v * v + this.brk * BRAKE + (this.rear === 'down' && this.fdw > 0.5 ? 1.2 : 0);
    v = Math.max(0, v + a * dt);
    if (v > cap) v = Math.max(cap, v - 3.5 * dt);                // (only a flat battery / the water: cap 0)
    sc.v = v;
    this.throttle = motor ? this.thr : 0;
    this.acc = (v - v0) / Math.max(dt, 1e-4);
    // steering: curvature limited by the bar lock and by cornering grip; the bars can't be snapped across
    const kMax = Math.min(Math.tan(DELTA_MAX) / this.T0.wheelbase, A_LAT / Math.max(0.05, v * v));
    this.kappa += (-str * kMax - this.kappa) * Math.min(1, dt / 0.22);
    this.kappa = clamp(this.kappa, -kMax, kMax);
    // stopped with a foot down: shuffle the scooter round (it can't turn on the spot by itself)
    this.pivot = v < 0.6 ? -str * 0.55 * (1 - v / 0.6) : 0;
    return (this.yawRate = v * this.kappa + this.pivot);
  }
  // the back foot: on the deck / down on the ground when stopped / kicking off
  rearFoot(dt, v, thrIn, cap) {
    const f = this.feet[1];
    const canKick = cap > 0.3;
    if (this.rear === 'deck') {
      this.stopT = v < 0.3 && !thrIn ? this.stopT + dt : 0;
      if (thrIn && v < KICK_V && canKick && f.t >= f.T) this.startKick();
      else if (this.stopT > 0.3 && f.t >= f.T) { this.rear = 'down'; this.stepFrom(1, DOWN_R, 0.3, 0.06); }
    } else if (this.rear === 'down') {
      if (thrIn && canKick && f.t >= f.T) this.startKick();
      else if (v > 0.9 && f.t >= f.T) { this.rear = 'deck'; this.stepFrom(1, DECK_R, 0.25, 0.07); }
    } else if (this.rear === 'kick') {
      this.kickT += dt;
      if (this.kickPh === 0 && f.t >= f.T) {                  // foot down: pin it to the road and push
        _v1.set(PLANT_R.x, 0, PLANT_R.z).applyMatrix4(this.Mroot);
        Object.assign(this.plant, { x: _v1.x, z: _v1.z, yaw: this.heading + PLANT_R.yaw });
        f.a = f.b = this.plant; f.t = f.T = 1; f.lift = 0;
        this.kickPh = 1; this.pushing = true; this.pushT = 0;
      } else if (this.kickPh === 1) {
        this.pushT += dt;
        _v1.set(this.plant.x, 0, this.plant.z).applyMatrix4(_m1.copy(this.Mroot).invert());
        if (_v1.z < -0.4 || this.pushT > 0.5 || !thrIn && this.pushT > 0.2) { this.pushing = false; this.kickPh = 2; this.stepFrom(1, DECK_R, 0.24, 0.09); }
      } else if (this.kickPh === 2 && f.t >= f.T) {
        this.rear = 'deck'; this.kickPh = 0;
        if (thrIn && v < KICK_V && canKick) this.startKick();   // not rolling yet: kick again
      }
    }
  }
  startKick() { this.rear = 'kick'; this.kickPh = 0; this.kickT = 0; this.pushing = false; this.stepFrom(1, PLANT_R, 0.16, 0.05); }
  setStep(i, a, b, t, T, lift) { const f = this.feet[i]; f.a = a; f.b = b; f.t = t; f.T = T; f.lift = lift; }
  stepFrom(i, to, T, lift) { const f = this.feet[i]; this.setStep(i, f.t >= f.T ? f.b : f.a, to, 0, T, lift); }

  // ---------------------------------------------------------------- per frame: scooter + rider
  update(dt, player, human) {
    const sc = this.sc; if (!sc || !this.rig) return;
    // (a car sent it flying mid step-off: knock.js owns the scooter now)
    if (human !== this.human || human.rag || sc.__knock?.body) { this.detach(human); return; }
    const T0 = this.T0;
    this.t += dt; this.phaseT += dt;
    // who owns the position: during the walk-up the player glides to the scooter; riding, the scooter follows the player
    if (this.phase === 'mount') {
      const k = sstep(this.phaseT / Math.max(0.01, this.appT));
      player.x = this.start.x + (sc.x - this.start.x) * k; player.z = this.start.z + (sc.z - this.start.z) * k;
      player.heading = this.start.h + angWrap(sc.ry - this.start.h) * k;
      player.vx = player.vz = 0;
    } else if (this.phase === 'ride') {
      sc.x = player.x; sc.z = player.z; sc.ry = player.heading;
    } else if (this.phase === 'dismount') {
      sc.v = Math.max(0, sc.v - BRAKE * dt);
      const fx = Math.sin(sc.ry), fz = Math.cos(sc.ry);
      sc.x += fx * sc.v * dt; sc.z += fz * sc.v * dt;
    }
    this.heading = sc.ry;
    for (const f of this.feet) if (f.t < f.T) f.t = Math.min(f.T, f.t + dt);
    const v = sc.v;
    this.dist += v * dt;
    this.spin = (this.spin + v * dt / T0.wheelRad) % (Math.PI * 2);
    this.aS += (this.acc - this.aS) * Math.min(1, dt / 0.3);
    this.fdw += ((this.rear === 'down' ? 1 : 0) - this.fdw) * Math.min(1, dt / 0.2);
    this.kickW += ((this.rear === 'kick' && this.kickPh < 2 ? 1 : 0) - this.kickW) * Math.min(1, dt / 0.12);
    // lean: the balance angle for the turn being carved (rolls about the tyre contact line), plus low-speed wobble
    const wob = Math.max(0, 1 - v / 3.5) * (v > 0.25 ? 1 : 0.25);
    const rollTurn = -Math.atan(v * v * this.kappa / GRAV);
    let tilt = 0.11 * this.fdw + 0.04 * this.kickW;             // leant onto the foot that's down
    if (this.phase === 'mount') tilt *= ramp(this.phaseT, this.appT + 0.2, this.appT + 0.55);
    if (this.phase === 'dismount') tilt = 0.11 * (1 - ramp(this.phaseT, this.offT0 + 0.2, this.offT0 + 0.45));
    this.rollT = clamp(rollTurn, -0.5, 0.5) + tilt + wob * (0.018 * Math.sin(this.t * 2.9 + 1) + 0.01 * Math.sin(this.t * 5.3));
    this.roll += (this.rollT - this.roll) * Math.min(1, dt / 0.14);
    // bars: the kinematic steer angle for this curvature, pivot shuffle, balance corrections
    let delta = Math.atan(this.kappa * T0.wheelbase) + this.pivot * 0.45 + wob * (0.04 * Math.sin(this.t * 4.1) + 0.025 * Math.sin(this.t * 7.3 + 2));
    delta += -this.roll * 0.08;                                  // bars follow the lean a touch
    this.delta += (clamp(delta, -DELTA_MAX, DELTA_MAX) - this.delta) * Math.min(1, dt / 0.08);
    // kickstand
    let fold = 1;
    if (this.phase === 'mount') fold = ramp(this.phaseT, this.appT + 0.15, this.appT + 0.4);
    if (this.phase === 'dismount') fold = 1 - ramp(this.phaseT, this.offT0 + 0.25, this.offT0 + 0.5);
    this.fold = fold;
    this.placeScooter(dt);
    this.poseRider(dt, player, human);
    if (this.phase === 'mount' && this.phaseT >= this.appT + 0.62) this.phase = 'ride';
    if (this.phase === 'dismount' && this.phaseT >= this.offT0 + 0.72) this.finishDismount(player, human);
  }
  finishDismount(player, human) {
    const sc = this.sc;
    _v1.set(SIDE_HIP.x, 0, SIDE_HIP.z).applyMatrix4(this.Mroot);
    // stepped off beside a wall / into the river: stand on the other side, or by the deck
    if (this.ctx.walkable && !this.ctx.walkable(_v1.x, _v1.z)) {
      _v1.set(-SIDE_HIP.x, 0, SIDE_HIP.z).applyMatrix4(this.Mroot);
      if (!this.ctx.walkable(_v1.x, _v1.z)) _v1.set(sc.x, 0, sc.z);
    }
    player.x = _v1.x; player.z = _v1.z; player.heading = sc.ry; player.vx = player.vz = 0; player.speed = 0;
    player.y = this.ctx.groundY(player.x, player.z);
    sc.v = 0; sc.lean = 0;
    this.detach(human);
    human.setPos(player.x, player.y, player.z, player.heading);
    this.onParked?.(sc);
  }
  // ground under a wheel: the tyre rides up a kerb edge a little before its contact point reaches it
  wheelGround(x, z, fx, fz) {
    const G = this.ctx.groundY;
    return Math.max(G(x, z), G(x + fx * 0.07, z + fz * 0.07) - 0.03, G(x - fx * 0.07, z - fz * 0.07) - 0.03);
  }
  // paver joints, cracks and patches: little bumps met by the front wheel, then the back one a wheelbase later
  bumpAt(s) {
    let h = 0;
    for (const b of this.bumps) { const x = (s - b.s) / b.w; if (x > -1 && x < 1) h += b.a * 0.5 * (1 + Math.cos(Math.PI * x)); }
    return h;
  }
  placeScooter(dt) {
    const sc = this.sc, T0 = this.T0, root = sc.root, body = sc.root.userData.body, R = this.rig;
    const fx = Math.sin(sc.ry), fz = Math.cos(sc.ry), zf = T0.wheelFC.z, zr = T0.wheelRC.z;
    const gF = this.wheelGround(sc.x + fx * zf, sc.z + fz * zf, fx, fz), gR = this.wheelGround(sc.x + fx * zr, sc.z + fz * zr, fx, fz);
    // a wheel dropping off / hitting a kerb: a jolt through the bars (main.js shakes the camera a touch)
    const jolt = Math.max(Math.abs(gF - this.gF), Math.abs(gR - this.gR));
    if (dt > 0 && jolt > 0.05 && sc.v > 1) this.onJolt?.(Math.min(0.12, jolt * 0.6 * Math.min(1, sc.v / 4)));
    const k = dt > 0 ? Math.min(1, dt / 0.045) : 1;
    this.gF += (gF - this.gF) * k; this.gR += (gR - this.gR) * k;
    // road texture by surface: bump size (m) and mean spacing (m)
    const code = this.ctx.surfaceAt(sc.x, sc.z) | 0, amp = BUMP_A[code] ?? 0.004, gap = BUMP_GAP[code] ?? 1.2;
    if (this.dist > this.bumpNext) {
      const b = this.bumps[this.bumpI = (this.bumpI + 1) % this.bumps.length];
      b.s = this.bumpNext; b.a = amp * (0.5 + Math.random()); b.w = 0.05 + Math.random() * 0.05;
      this.bumpNext += gap * (0.5 + Math.random());
    }
    const bF = this.bumpAt(this.dist), bR = this.bumpAt(this.dist - T0.wheelbase);
    const buzz = amp * 0.25 * Math.min(1, sc.v / 2.5) * (Math.sin(this.dist * 23.1) * 0.6 + Math.sin(this.dist * 57.7 + 1.3) * 0.4);
    const yF = this.gF + bF, yR = this.gR + bR, base = (this.gF + this.gR) / 2;
    this.pitch = Math.atan2(yR - yF, T0.wheelbase) + clamp(-this.aS * 0.004, -0.012, 0.016);
    this.heave = (bF + bR) / 2 + buzz;
    root.position.set(sc.x, base, sc.z);
    root.rotation.set(0, sc.ry, 0);
    body.position.set(0, this.heave, 0);
    body.rotation.set(this.pitch - this.wheelie, 0, this.roll);
    if (this.wheelie > 0) {                                      // a manual: up about the rear axle (the rider goes with the deck)
      const a = this.wheelie, c = Math.cos(a), sn = Math.sin(a), py = T0.wheelRC.y, pz = T0.wheelRC.z;
      body.position.y += py - (py * c + pz * sn); body.position.z += pz - (-py * sn + pz * c);
    }
    sc.lean = this.roll;
    R.steer.rotation.y = this.delta;
    R.frontM.rotation.x = this.spin; R.rearM.rotation.x = this.spin;
    R.standP.quaternion.slerpQuaternions(_qi.identity(), T0.standFold, this.fold);
    // frames: root (yaw on the ground), deck (root * body * deck-top offset)
    this.Mroot.compose(root.position, root.quaternion, _ONE);
    _m2.compose(body.position, body.quaternion, _ONE);
    this.Mdeck.multiplyMatrices(this.Mroot, _m2).multiply(_m1.makeTranslation(0, T0.deckTop, 0));
    this.MdeckInv.copy(this.Mdeck).invert();
    this.Qbody.copy(body.quaternion);
    this.Qdeck.copy(root.quaternion).multiply(this.Qbody);
    this.QdeckInv.copy(this.Qdeck).invert();
  }
  // a foot spot -> ankle position, toe direction, sole normal (rig space)
  evalSpot(sp, P, F, N) {
    const s = this.s;
    if (sp.kind === 0) { P.set(sp.x / s, ANK, sp.z / s); F.set(Math.sin(sp.yaw), 0, Math.cos(sp.yaw)); N.set(0, 1, 0); return; }
    let wx, wz, wyaw;
    if (sp.kind === 1) { _v1.set(sp.x, 0, sp.z).applyMatrix4(this.Mroot); wx = _v1.x; wz = _v1.z; wyaw = this.heading + sp.yaw; }
    else { wx = sp.x; wz = sp.z; wyaw = sp.yaw; }
    N.set(0, 1, 0).applyQuaternion(this.QdeckInv);
    P.set(wx, this.ctx.groundY(wx, wz), wz).applyMatrix4(this.MdeckInv).multiplyScalar(1 / s).addScaledVector(N, ANK);
    F.set(Math.sin(wyaw), 0, Math.cos(wyaw)).applyQuaternion(this.QdeckInv);
  }
  footTarget(i, out) {
    const f = this.feet[i], u = f.T > 0 ? clamp(f.t / f.T, 0, 1) : 1, k = sstep(u);
    this.evalSpot(f.a, _pa, _fa, _na);
    if (f.b !== f.a) {
      this.evalSpot(f.b, _pb, _fb, _nb);
      _pa.lerp(_pb, k); _fa.lerp(_fb, k); _na.lerp(_nb, k).normalize();
    }
    out.p.copy(_pa).addScaledVector(_na, f.lift * Math.sin(Math.PI * u));
    out.n.copy(_na);
    out.f.copy(_fa).addScaledVector(_na, -_fa.dot(_na)).normalize();
  }
  // heel up, pivoting on the ball of the foot (the kicking foot as it trails behind)
  heelUp(F, phi) {
    if (phi <= 0.001) return;
    const ax = _v1.crossVectors(F.n, F.f).normalize();
    const ball = _v2.copy(F.p).addScaledVector(F.f, 0.12).addScaledVector(F.n, -ANK);
    _q1.setFromAxisAngle(ax, phi);
    F.p.sub(ball).applyQuaternion(_q1).add(ball);
    F.f.applyQuaternion(_q1); F.n.applyQuaternion(_q1);
  }
  // hips: standing beside the scooter (upright in the world) or on it (deck frame), in rig space
  sideHip(P, Q) {
    _v1.set(SIDE_HIP.x, 0, SIDE_HIP.z).applyMatrix4(this.Mroot);
    P.set(_v1.x, this.ctx.groundY(_v1.x, _v1.z) + 0.95 * this.s, _v1.z).applyMatrix4(this.MdeckInv).multiplyScalar(1 / this.s);
    Q.copy(this.QdeckInv).multiply(_q1.setFromAxisAngle(_Y, this.heading + 0.08));
  }
  poseRider(dt, player, human) {
    const T = this.T, t = this.t, v = this.sc.v, s = this.s;
    // ---- body spring: the torso lags the deck, the knees take the difference (bumps, kerbs)
    const yd = this.Mdeck.elements[13];
    const vd = dt > 0 ? (yd - this.ydPrev) / dt : 0; this.ydPrev = yd;
    const w0 = 2 * Math.PI * 2.1, z0 = 0.55;
    this.vb += (w0 * w0 * (yd - this.yb) + 2 * z0 * w0 * (vd - this.vb)) * dt;
    this.yb += this.vb * dt;
    let off = this.yb - yd;
    if (off > 0.025) { off = 0.025; this.yb = yd + off; this.vb = Math.min(this.vb, vd); }
    if (off < -0.07) { off = -0.07; this.yb = yd + off; this.vb = Math.max(this.vb, vd); }
    this.hipOff = off;
    // ---- riding stance (deck frame)
    const lf = clamp(this.aS / GRAV * 0.9, -0.3, 0.2);          // weight forward under power, back under the brake
    const turn = clamp(this.roll - 0.11 * this.fdw, -0.5, 0.5);  // the part of the lean that's the turn
    const sway = 0.008 * Math.sin(t * 1.7) + 0.004 * Math.sin(t * 3.9 + 1);
    const fdw = this.fdw, kw = this.kickW;
    const hurt = clamp((human.hurtT || 0) / 0.35, 0, 1);
    const P = this.rideHipP.copy(RIDE_HIP);
    const wl = this.wheelieLean;                                 // a manual: weight right back over the rear wheel, arms straight
    // foot down / kicking: weight onto the ground leg, the deck knee bends deep (the deck is 16 cm up)
    const gw = Math.max(fdw, kw);
    P.x += -0.09 * gw - 0.05 * turn + sway;
    P.y += -0.155 * gw + off / s;
    P.z += 0.1 * lf + 0.012 * fdw + 0.03 * kw - 0.03 * hurt - 0.13 * wl;
    P.y -= 0.05 * wl;
    const hp = 0.1 + 0.55 * lf + 0.05 * fdw + 0.12 * kw - 0.15 * hurt + 0.12 * wl;
    this.rideHipQ.setFromEuler(_e1.set(hp, -0.17 + 0.05 * fdw, 0.12 * turn - 0.4 * sway, 'XYZ'));
    let sp = 0.05 + 0.3 * lf + 0.05 * kw - 0.2 * hurt, cp = 0.035 + 0.2 * lf - 0.2 * hurt;
    let yawS = 0.07, yawC = 0.09, rollS = 0.2 * turn, rollC = 0.2 * turn;
    let look = clamp(this.kappa * v * 0.3, -0.35, 0.35), lookDown = 0.1;
    // ---- feet and hands
    let wL = 1, wR = 1, hipK = 1;   // hipK: 0 = standing beside it, 1 = on the deck
    if (this.phase === 'mount') {
      const ta = this.appT, tt = this.phaseT;
      if (tt >= ta + 0.06 && this.feet[0].b === SIDE_L && this.feet[0].t >= this.feet[0].T) this.setStep(0, SIDE_L, DECK_L, 0, 0.3, 0.14);
      if (tt >= ta + 0.3 && this.feet[1].b === SIDE_R && this.feet[1].t >= this.feet[1].T) this.setStep(1, SIDE_R, DOWN_R, 0, 0.25, 0.04);
      wR = ramp(tt, ta * 0.5, ta + 0.15); wL = ramp(tt, ta + 0.12, ta + 0.4);
      hipK = ramp(tt, ta - 0.02, ta + 0.5);
      lookDown += 0.25 * ramp(tt, ta - 0.1, ta + 0.1) * (1 - ramp(tt, ta + 0.35, ta + 0.6));
    } else if (this.phase === 'dismount') {
      const t0 = this.offT0, tt = this.phaseT;
      if (tt >= t0 + 0.05 && this.feet[0].b === DECK_L && this.feet[0].t >= this.feet[0].T) this.setStep(0, DECK_L, SIDE_L, 0, 0.3, 0.13);
      if (tt >= t0 + 0.32 && this.feet[1].b === DOWN_R && this.feet[1].t >= this.feet[1].T) this.setStep(1, DOWN_R, SIDE_R, 0, 0.2, 0.05);
      wL = 1 - ramp(tt, t0 + 0.1, t0 + 0.3); wR = 1 - ramp(tt, t0 + 0.4, t0 + 0.62);
      hipK = 1 - ramp(tt, t0 + 0.08, t0 + 0.45);
      lookDown += 0.2 * ramp(tt, t0, t0 + 0.15) * (1 - ramp(tt, t0 + 0.4, t0 + 0.6));
      // the camera (player position) glides to where they'll stand
      _v1.set(SIDE_HIP.x, 0, SIDE_HIP.z).applyMatrix4(this.Mroot);
      const k = ramp(tt, t0 + 0.08, t0 + 0.45);
      player.x = this.sc.x + (_v1.x - this.sc.x) * k; player.z = this.sc.z + (_v1.z - this.sc.z) * k;
    }
    // hips: blend standing-beside <-> on the deck (and, walking up, from where the player stood)
    if (hipK < 1) {
      this.sideHip(this.sideHipP, this.sideHipQ);
      if (this.phase === 'mount' && this.phaseT < this.appT) {
        const k = sstep(this.phaseT / this.appT);
        this.startHipP.set(this.start.x, this.ctx.groundY(this.start.x, this.start.z) + 0.95 * s, this.start.z).applyMatrix4(this.MdeckInv).multiplyScalar(1 / s);
        this.startHipQ.copy(this.QdeckInv).multiply(_q1.setFromAxisAngle(_Y, this.start.h));
        this.sideHipP.lerpVectors(this.startHipP, this.sideHipP, k);
        this.sideHipQ.slerpQuaternions(this.startHipQ, this.sideHipQ, k);
      }
      T.hipP.lerpVectors(this.sideHipP, P, hipK);
      T.hipQ.slerpQuaternions(this.sideHipQ, this.rideHipQ, hipK);
      sp *= hipK; cp *= hipK; yawS *= hipK; yawC *= hipK; rollS *= hipK; rollC *= hipK; look *= hipK;
    } else { T.hipP.copy(P); T.hipQ.copy(this.rideHipQ); }
    T.spine.set(sp, yawS, rollS + 0.3 * sway, 'XYZ');
    T.chest.set(cp, yawC, rollC, 'XYZ');
    // head: counter the torso pitch and the lean so the eyes stay level, look into the turn
    _e1.setFromQuaternion(T.hipQ, 'XYZ');
    const bodyPitch = _e1.x + sp + cp, bodyRoll = this.roll * hipK + _e1.z + rollS + rollC;
    T.neck.set(-0.45 * bodyPitch + 0.4 * lookDown, look * 0.4 - 0.07, -0.35 * bodyRoll, 'XYZ');
    T.head.set(-0.45 * bodyPitch + 0.6 * lookDown + 0.12 * hurt, look * 0.6 - 0.05, -0.4 * bodyRoll, 'XYZ');
    for (let i = 0; i < 2; i++) this.footTarget(i, T.foot[i]);
    if (this.rear === 'kick' && this.kickPh === 1) {            // the kicking foot rolls onto its toes as it trails
      _v1.set(this.plant.x, 0, this.plant.z).applyMatrix4(_m1.copy(this.Mroot).invert());
      this.heelUp(T.foot[1], 0.9 * clamp((PLANT_R.z - _v1.z) / 0.42, 0, 1));
    }
    for (let i = 0; i < 2; i++) {
      const H = T.hand[i];
      H.g.copy(this.T0.gripSteer[i]).applyAxisAngle(_Y, this.delta).applyQuaternion(this.T0.headQ).add(HEAD_P);
      H.g.y -= this.T0.deckTop; H.g.multiplyScalar(1 / s);
      H.ax.set(1, 0, 0).applyAxisAngle(_Y, this.delta).applyQuaternion(this.T0.headQ);
    }
    T.hand[0].w = wL; T.hand[1].w = wR;
    this.ik.fists?.set(wL > 0.8, wR > 0.8);          // closed round the grip once it's there
    // the rider's root is the deck frame; the rig does the rest
    this.Mdeck.decompose(this.dPos, human.root.quaternion, this.dScale);
    human.root.position.copy(this.dPos);
    human.body.position.set(0, 0, 0); human.body.rotation.set(0, 0, 0);
    this.ik.apply(T);
  }
}
