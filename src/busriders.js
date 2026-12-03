// People in the buses: a driver in the cab and a random number of passengers on the Scania's real seats, seen through
// the glass. The user: "busses dont have drivers inside or passangers (should has random number and they should scream)".
//
// Cheap by construction: the rig's Sit pose (assets/human.glb) is skinned ONCE into static bodies (and a driver pose,
// arms forward to the wheel), and every rider of the NEAREST few buses near the player is one instance of them: 7 draw
// calls for all the riders in town, no skinning, no mixers, no shadows. Each person is coloured from a crowd look
// (src/crowdlook.js) through a palette texture read by gl_InstanceID. Buses further than RANGE, or beyond the nearest
// MAX_BUSES, draw nobody.
//
// They scream (src/voices.js real recorded screams, never a synthesized voice) when it gets dramatic:
//   - hijack: busjack.onJack -> onJack(mesh): the driver bails (busjack spawns him running, in his own look), the
//     passengers aboard scream and stay seated until the doors open (disembark(mesh) hands busjack their looks)
//   - rammed: a police unit, a SERT BearCat or your car hitting the bus at speed (their closing speed the frame before
//     contact), or the traffic bus knocked out of the traffic into a sliding wreck (busjack.js shove) -> screams, and
//     after a wreck they pile out and run (ctx.pileOut)
//   - crash: the bus you drive stops dead against a wall (a deceleration no brake can make), or shoves a car
//     (busjack.js shove calls panic)
//
// Riders live on the bus mesh (mesh.userData.riders), so they stay with a bus from the traffic into your hands, into a
// wreck, or parked at the kerb. Only traffic buses get riders; a mission's empty bus stays empty.
//
// The Brisbane Metro (src/metro/*, the unlocked one) carries passengers too: its seats are its model's own
// (assets/metro.glb extras.anchors.seats, three sections; metroSeatFrame), each rider placed on its SECTION's bone, so
// they ride round the bends with it (and up when it hovers). The same bodies, instances and count rules; no driver of
// its own (Mick parks it empty; you drive it - drawn in its cab as in a Scania). Its passengers: car.passengers (the
// count, kept up to date while it's yours or parked) and passengers(mesh) -> { count, sections: [{ n, x, y, z }] } (where
// they sit, per section, in the world: src/metro/lines.js voices them from inside).
import * as THREE from '../vendor/three/three.module.js';
import * as SkeletonUtils from '../vendor/addons/utils/SkeletonUtils.js';
import { mergeVertices } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { A, PARTS } from './assets.js';
import { crowdLook, TEAMS } from './crowdlook.js';
import { boxContact, footprintInto } from './vehicle-contact.js';

export const RANGE = 70;          // m from the player: riders drawn in buses closer than this
export const MAX_BUSES = 3;       // ... in at most this many buses (the nearest)
const MAX_I = 64;                 // instances per body mesh (3 buses x (driver + up to 16 seated))

// ------------------------------------------------------------------ the Scania's seats
// Seat cushions measured on assets/scania_bus.glb (its model frame: +X to the front, -Z the door side, y up; the cab
// is at +Z, right-hand drive): [x of the cushion centre, cushion top, z of each seat, facing: 0 forward, 's' across
// the aisle (the longitudinal seats over the front wheels)]. makeScania() turns the model to face +Z with the doors
// on +X; seatFrame() converts.
const Z4 = [-0.865, -0.435, 0.435, 0.865];
export const SEAT_ROWS = [
  [-5.135, 1.35, [-0.865, -0.435, 0, 0.435, 0.865], 0],      // back bench
  [-4.52, 1.36, Z4, 0], [-3.79, 1.36, Z4, 0], [-3.115, 1.11, Z4, 0], [-2.385, 1.11, Z4, 0], [-1.78, 0.93, Z4, 0],
  [-1.12, 0.74, [0.435, 0.865], 0], [-0.425, 0.74, [0.435, 0.865], 0],   // (opposite the centre door)
  [0.215, 0.74, Z4, 0], [0.905, 0.74, Z4, 0],
  [1.545, 0.72, [-0.805, 0.805], 's'], [1.945, 0.72, [-0.805, 0.805], 's'], [2.335, 0.72, [-0.805, 0.805], 's'],
  [3.54, 0.91, [-0.745, 0.745], 0],
];
export const DRIVER_SEAT = [4.6, 0.89, 0.7];
const WALL = 1.08;   // the inside of the side walls (the model's |z| = 1.107), less a centimetre or two of clearance
// The Sit clip at scale 1 (src/people.js SIT): the underside of the buttocks is 0.427 m above the root (0.422 on the
// women's body); the lower back 0.21 m behind it.
export const SIT_H = 0.427, SIT_HF = 0.422;   // (exported: src/ferry/riders.js seats the CityCats' stern-deck passengers the same way)

/** Every seat in the bus mesh's frame (+Z front, +X the door / kerb side, y up from the road). box: A.scania.box. */
export function seatFrame(box) {
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2, y0 = box.min.y;
  const conv = (mx, my, mz) => ({ x: -mz + cz, y: my - y0, z: mx - cx });
  const seats = [];
  for (const [mx, my, zs, face] of SEAT_ROWS) {
    for (const mz of zs) {
      const p = conv(mx, my, mz);
      // facing: forward = +Z (yaw 0); across the aisle: a seat on the model's -Z (door) side faces model +Z = -X here
      const yaw = face === 's' ? (mz < 0 ? -Math.PI / 2 : Math.PI / 2) : 0;
      const window = face === 's' || Math.abs(mz) > 0.6;
      // room: from the seat's centre to the wall beside it (a facing-forward seat; the aisle-facing ones have their back
      // to it), wallX: which way the wall is (+1 / -1 along x here). A broad sitter at the window moves in off it.
      seats.push({ ...p, yaw, window, side: mz < 0 ? 'door' : 'cab', back: mx < -1.5, room: face === 's' ? 9 : WALL - Math.abs(mz), wallX: mz > 0 ? -1 : 1 });
    }
  }
  const d = conv(...DRIVER_SEAT);
  return { seats, driver: { ...d, yaw: 0, room: WALL - DRIVER_SEAT[2], wallX: -1, drv: true } };
}

/** The Metro's seats (its anchors: seats [{ x, y (cushion top), z, yaw, window, sec }], driver, joints, wid), each in its
 *  section bone's frame (the bones rest at z 0 / joints[0] / joints[1] along the bus): { seats, driver, metro: true } */
export function metroSeatFrame(A) {
  const z0 = [0, A.joints[0], A.joints[1]], IW = A.wid / 2 - 0.12;   // (inside the walls)
  const seats = (A.seats || []).map(q => ({ x: q.x, y: q.y, z: q.z - z0[q.sec || 0], yaw: q.yaw || 0, window: !!q.window, sec: q.sec || 0,
    side: q.x > 0 ? 'door' : 'cab', back: false, room: IW - Math.abs(q.x), wallX: q.x < 0 ? -1 : 1 }));
  const d = A.driver || { x: -0.62, y: 0.86, z: A.nose - 1.6, yaw: 0 };
  return { seats, driver: { x: d.x, y: d.y, z: d.z, yaw: d.yaw || 0, room: IW - Math.abs(d.x), wallX: d.x < 0 ? -1 : 1, drv: true, sec: 0 }, metro: true };
}

// ------------------------------------------------------------------ looks
const pick = (R, a) => a[Math.floor(R() * a.length)];
/** Brisbane City Council bus driver: light blue shirt, navy trousers (busjack.js uses the same for the one who bails). */
export function driverLook(R = Math.random) {
  return {
    skin: pick(R, [0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b]), hair: pick(R, [0x2a1d14, 0x3b2616, 0x6b4a2b, 0x777777]),
    shirt: 0x8fb4d8, longSleeve: false, pants: 0x1f2a44, shoes: 0x151515, hairStyle: 'short', female: R() < 0.3,
  };
}
/** How many aboard: mostly a handful, sometimes a full load, fewer late at night. */
export function passengerCount(R = Math.random, hour = 12) {
  const night = hour < 6 || hour > 21.5 ? 0.45 : 1;
  const busy = R() < 0.2;
  return Math.round((busy ? 9 + R() * 7 : R() * R() * 11) * night);   // 0-16; median ~3
}
const _c = new THREE.Color();
const lin = hex => { _c.set(hex ?? 0x888888); return [_c.r, _c.g, _c.b]; };
/** A look's colour per body part (PARTS order), linear RGB. Same rules as src/clothes.js applyLook, without prints. */
export function lookPalette(L) {
  const team = TEAMS[L.team] || (L.jersey ? TEAMS.maroons : null);
  const dress = !!L.dress, skirt = !!L.skirt && !dress;
  let sleeves = L.sleeves || (L.longSleeve ? 'long' : team ? team.sleeves : null);
  if (L.longSleeve) sleeves = 'long';
  const cut = L.cut || (L.shorts ? 'knee' : dress || skirt ? 'skirt' : 'long');
  const skin = L.skin ?? 0xe0ac86, shirt = team ? team.c : (L.jacket ?? L.shirt ?? 0xffffff), pants = L.pants ?? 0x2b2b2b;
  const col = {
    Skin: skin, Shirt: shirt, Sleeves: sleeves === 'long' ? (L.twoTone ?? L.sleeve ?? shirt) : skin,
    Pants: dress ? shirt : pants, Lower: cut === 'long' ? pants : skin, Shoes: L.thongs ? skin : (L.shoes ?? 0x222222),
    Eyes: 0xf2efe8, Iris: L.iris ?? 0x3a2a1a, Brows: L.hair ?? 0x2a1d14, Lips: skin, Other: L.hat ?? 0x888888,
  };
  const out = PARTS.map(p => lin(col[p]));
  const li = PARTS.indexOf('Lips'); out[li] = out[li].map(v => v * 0.72);
  return out;
}
export const hairOf = L => (L.hood ? 'short' : L.hairStyle === 'long' ? 'long' : L.hairStyle === 'bun' ? 'bun' : L.hairStyle === 'bald' ? null : 'short');

/**
 * Riders for one bus: { driver: look | null, seats: [{ seat: index into seatFrame().seats, look, gone }] }.
 * R: rng; hour: game hour; n: passengers (default passengerCount). Window seats fill first, as on a real bus.
 */
export function makeRiders(seatList, R = Math.random, hour = 12, n = passengerCount(R, hour)) {
  n = Math.max(0, Math.min(n, seatList.length));
  const w = seatList.map(s => (s.window ? 3 : 1) * (s.back ? 0.8 : 1)), taken = new Set(), seats = [];
  for (let k = 0; k < n; k++) {
    let tot = 0; for (let i = 0; i < w.length; i++) if (!taken.has(i)) tot += w[i];
    let r = R() * tot, i = 0;
    for (; i < w.length; i++) { if (taken.has(i)) continue; r -= w[i]; if (r <= 0) break; }
    if (i >= w.length) i = w.findIndex((_, j) => !taken.has(j));
    taken.add(i);
    const look = crowdLook({ hour }, R);
    look.backpack = null; look.guitar = false; look.bottle = false;
    seats.push({ seat: i, look, gone: false });
  }
  return { driver: driverLook(R), seats };
}

// ------------------------------------------------------------------ baking the seated bodies
const _m = new THREE.Matrix4(), _acc = new THREE.Matrix4(), _post = new THREE.Matrix4(), _v = new THREE.Vector3(), _n3 = new THREE.Matrix3();
/** A skinned mesh posed as it is now, as a static indexed geometry in its root's space (position, normal, color, aPart). */
function bakeSkinned(sm) {
  if (!sm) return null;
  const g0 = sm.geometry, P = g0.attributes.position, N = g0.attributes.normal;
  const n = P.count, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
  if (sm.isSkinnedMesh) {
    sm.skeleton.update();
    const BM = sm.skeleton.boneMatrices, SI = g0.attributes.skinIndex, SW = g0.attributes.skinWeight;
    _post.multiplyMatrices(sm.matrixWorld, sm.bindMatrixInverse);
    for (let i = 0; i < n; i++) {
      const e = _acc.elements; e.fill(0);
      for (let k = 0; k < 4; k++) {
        const wt = SW.getComponent(i, k); if (!wt) continue;
        const o = SI.getComponent(i, k) * 16;
        for (let q = 0; q < 16; q++) e[q] += BM[o + q] * wt;
      }
      _m.multiplyMatrices(_post, _acc).multiply(sm.bindMatrix);
      _v.fromBufferAttribute(P, i).applyMatrix4(_m); pos[i * 3] = _v.x; pos[i * 3 + 1] = _v.y; pos[i * 3 + 2] = _v.z;
      if (N) { _n3.setFromMatrix4(_m); _v.fromBufferAttribute(N, i).applyMatrix3(_n3).normalize(); nrm[i * 3] = _v.x; nrm[i * 3 + 1] = _v.y; nrm[i * 3 + 2] = _v.z; }
    }
  } else {
    _n3.getNormalMatrix(sm.matrixWorld);
    for (let i = 0; i < n; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(sm.matrixWorld); pos[i * 3] = _v.x; pos[i * 3 + 1] = _v.y; pos[i * 3 + 2] = _v.z;
      if (N) { _v.fromBufferAttribute(N, i).applyMatrix3(_n3).normalize(); nrm[i * 3] = _v.x; nrm[i * 3 + 1] = _v.y; nrm[i * 3 + 2] = _v.z; }
    }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (N) g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); else g.computeVertexNormals();
  for (const k of ['color', 'aPart']) if (g0.attributes[k]) g.setAttribute(k, g0.attributes[k].clone());
  if (g0.index) g.setIndex(g0.index.clone());
  try { g = mergeVertices(g, 1e-4); } catch { /* keep it non-indexed */ }
  g.computeBoundingSphere();
  return g;
}
const skinnedIn = o => { let s = null; o?.traverse(c => { if (!s && (c.isSkinnedMesh || c.isMesh)) s = c; }); return s; };
/** { sitM, sitF, drvM, drvF, hair: { short, long, bun } } from A.human, or null (no rig loaded). */
let BAKED = null;   // (one bake for the buses and the ferries: src/ferry/riders.js)
export function bakeBodies() {
  if (BAKED) return BAKED;
  BAKED = bakeBodiesNow();
  return BAKED;
}
function bakeBodiesNow() {
  const H = A.human; if (!H?.clips?.Sit) return null;
  const root = SkeletonUtils.clone(H.baseScene || H.scene);
  const mixer = new THREE.AnimationMixer(root);
  const pose = name => { mixer.stopAllAction(); mixer.clipAction(H.clips[name]).reset().play(); mixer.setTime(0.25); root.updateMatrixWorld(true); };
  const ARM = /upperarm|forearm|hand/i, arms = [];
  if (H.clips.Ride) { pose('Ride'); root.traverse(o => { if (o.isBone && ARM.test(o.name)) arms.push([o, o.quaternion.clone()]); }); }
  pose('Sit');
  const bodyM = root.getObjectByName('BodyMerged'), bodyF = root.getObjectByName('BodyFMerged') || bodyM;
  const out = { sitM: bakeSkinned(bodyM), sitF: bakeSkinned(bodyF), hair: {} };
  for (const [k, name] of [['short', 'Hair_Short'], ['long', 'Hair_Long'], ['bun', 'Hair_Bun']]) out.hair[k] = bakeSkinned(skinnedIn(root.getObjectByName(name)));
  // the driver: the seated body with the Ride clip's arms (reaching forward to a bar: here the wheel)
  for (const [b, q] of arms) b.quaternion.copy(q);
  root.updateMatrixWorld(true);
  out.drvM = arms.length ? bakeSkinned(bodyM) : out.sitM; out.drvF = arms.length ? bakeSkinned(bodyF) : out.sitF;
  mixer.stopAllAction();
  if (!out.sitM) return null;
  // how far the seated body reaches sideways above the cushion (shoulders, elbows, hands): keeps it off the wall
  const halfOf = g => { const P = g.attributes.position; let m = 0; for (let i = 0; i < P.count; i++) if (P.getY(i) > 0.35) m = Math.max(m, Math.abs(P.getX(i))); return m; };
  out.half = { M: halfOf(out.sitM), F: halfOf(out.sitF), dM: halfOf(out.drvM), dF: halfOf(out.drvF) };   // (the driver's elbows are out)
  return out;
}

// ------------------------------------------------------------------ instanced drawing
function palMaterial(tex) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, vertexColors: true });
  m.onBeforeCompile = sh => {
    sh.uniforms.uPal = { value: tex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPart;\nuniform sampler2D uPal;')
      .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING\nvColor.rgb *= texelFetch(uPal, ivec2(int(aPart + 0.5), gl_InstanceID), 0).rgb;\n#endif');
  };
  m.customProgramCacheKey = () => 'busriders-pal-v1';
  return m;
}
export function bodyMesh(geo) {
  const data = new Float32Array(16 * MAX_I * 4);
  const tex = new THREE.DataTexture(data, 16, MAX_I, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
  const im = new THREE.InstancedMesh(geo, palMaterial(tex), MAX_I);
  im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true;
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.userData.pal = tex; im.name = 'busRiders';
  return im;
}
export function hairMesh(geo) {
  const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 }), MAX_I);
  im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true;
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.setColorAt(0, new THREE.Color(1, 1, 1));
  im.name = 'busRidersHair';
  return im;
}

// ------------------------------------------------------------------ manager
/**
 * ctx: { scene, player, traffic (getter), crime (getter: S.units, S.abandoned), swat (getter: trucks), wrecks (getter:
 *        busjack's), scream(x, z, female), pileOut(vehicle, looks, driverLook) (busjack spawns the runners), hour(),
 *        playerLook() }. main.js makes it and hands it to busjack as ctx.riders (onJack / disembark / panic / update).
 */
export function createBusRiders(ctx) {
  const S = { ready: false, failed: false, bodies: null, frame: null, meshes: null, clock: 0, pending: [], active: [], key: '', stats: { panics: 0, screams: 0, rams: 0, wrecks: 0, crashes: 0 } };
  const scream = (x, z, female) => { S.stats.screams++; ctx.scream?.(x, z, female); };
  let seedN = 0;
  function init() {
    if (S.ready || S.failed) return S.ready;
    if (!A.scania || !A.human) return false;
    try {
      S.bodies = bakeBodies();
      if (!S.bodies) { S.failed = true; return false; }
      S.frame = seatFrame(A.scania.box);
      const b = S.bodies;
      S.meshes = { sitM: bodyMesh(b.sitM), sitF: bodyMesh(b.sitF), drvM: bodyMesh(b.drvM), drvF: bodyMesh(b.drvF), hair: {} };
      for (const k of ['short', 'long', 'bun']) if (b.hair[k]) S.meshes.hair[k] = hairMesh(b.hair[k]);
      for (const m of [S.meshes.sitM, S.meshes.sitF, S.meshes.drvM, S.meshes.drvF, ...Object.values(S.meshes.hair)]) ctx.scene?.add(m);
      S.ready = true;
    } catch (err) { console.warn('bus riders', err); S.failed = true; }
    return S.ready;
  }
  const isScania = mesh => mesh?.userData?.vehicle?.kind === 'scania';
  const isMetro = mesh => !!mesh?.userData?.metro?.anchors?.seats;
  const isRider = mesh => isScania(mesh) || isMetro(mesh);
  let metroFrame = null;
  /** the seats of this bus: the Scania's (S.frame) or the Metro's (in its sections' frames) */
  const frameOf = mesh => (isMetro(mesh) ? metroFrame || (metroFrame = metroSeatFrame(mesh.userData.metro.anchors)) : S.frame);
  /** the riders of a bus mesh, made the first time they're needed (traffic buses only, unless force) */
  function stateOf(mesh, force = false) {
    const u = mesh?.userData; if (!u || !isRider(mesh)) return null;
    if (u.riders || !force) return u.riders || null;
    if (!S.frame && !init()) return null;
    let s = 0x9e3779b9 ^ (++seedN * 2654435761);
    const R = () => { s = Math.imul(s ^ (s >>> 15), 2246822507); s = Math.imul(s ^ (s >>> 13), 3266489909); return ((s ^= s >>> 16) >>> 0) / 4294967296; };
    const r = makeRiders(frameOf(mesh).seats, R, ctx.hour?.() ?? 12);
    u.riders = { driver: isMetro(mesh) ? null : r.driver, seats: r.seats, where: null, panicT: -1e9, prevV: 0, _local: new Map() };
    return u.riders;
  }
  /** where a seat's frame is in the world: the bus, or (the Metro) the seat's section bone */
  function baseOf(mesh, seat) {
    const R = mesh.userData.metro;
    if (R && seat.sec != null) { const b = R.secs[seat.sec]; b.updateWorldMatrix(true, false); return b.matrixWorld; }
    mesh.updateWorldMatrix(true, false); return mesh.matrixWorld;
  }
  const aboard = st => st ? st.seats.filter(p => !p.gone) : [];
  /** online: the people sat in one of the room's buses, dealt from key (src/sim/busstopsched.js riderKey: the room's seed,
   *  the bus, its last stop) - the same people on every screen, dealt again at each of its stops */
  function dealRoom(mesh, key) {
    const u = mesh?.userData; if (!u || !isRider(mesh)) return null;
    if (u.riders && u.riders.key === key) return u.riders;
    if (!S.frame && !init()) return null;
    let s = key | 0;
    const R = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const r = makeRiders(frameOf(mesh).seats, R, 12);
    u.riders = { driver: isMetro(mesh) ? null : r.driver, seats: r.seats, where: u.riders?.where || null, panicT: u.riders?.panicT ?? -1e9, prevV: 0, _local: new Map(), key };
    return u.riders;
  }

  // where every bus is now: { mesh, v (its vehicle object), where, vx, vz }
  const found = [];
  function gather() {
    found.length = 0;
    const tr = ctx.traffic?.cars || [];
    for (const c of tr) if (c.bus && c.mesh) found.push({ mesh: c.mesh, v: c, where: 'traffic', vx: c.dx * c.v, vz: c.dz * c.v });
    const pd = ctx.player?.driving;
    if (pd?.mesh && isRider(pd.mesh)) found.push({ mesh: pd.mesh, v: pd, where: 'player', vx: Math.sin(pd.heading) * pd.v, vz: Math.cos(pd.heading) * pd.v });
    for (const w of ctx.wrecks || []) if (w.mesh && isRider(w.mesh)) found.push({ mesh: w.mesh, v: w, where: 'wreck', vx: w.vx || 0, vz: w.vz || 0 });
    for (const a of ctx.crime?.S?.abandoned || []) if (a.mesh && isRider(a.mesh)) found.push({ mesh: a.mesh, v: a, where: 'abandoned', vx: 0, vz: 0 });
    // online: the room's buses (src/busstops.js roomBuses: each with the key its riders are dealt from)
    ctx.roomBuses?.(found);
  }

  // ---- screams
  function panic(mesh, strength = 1, why = 'panic') {
    const st = stateOf(mesh); if (!st) return 0;
    if (S.clock - st.panicT < 2.5) return 0;
    const on = aboard(st);
    if (!on.length) return 0;
    st.panicT = S.clock; S.stats.panics++;
    const k = Math.min(on.length, 4, Math.max(1, Math.round((1 + on.length / 3) * strength)));
    const order = on.slice().sort(() => Math.random() - 0.5).slice(0, k);
    order.forEach((p, i) => S.pending.push({ t: i * 0.32 + Math.random() * 0.25, mesh, seat: p.seat, female: !!p.look.female }));
    if (why === 'ram') S.stats.rams++; else if (why === 'crash') S.stats.crashes++;
    return k;
  }
  const _w = new THREE.Vector3();
  function seatWorld(mesh, i) {
    const s = frameOf(mesh).seats[i];
    return _w.set(s.x, s.y, s.z).applyMatrix4(baseOf(mesh, s));
  }
  function flushScreams(dt) {
    for (let i = S.pending.length - 1; i >= 0; i--) {
      const p = S.pending[i]; p.t -= dt; if (p.t > 0) continue;
      S.pending.splice(i, 1);
      const w = seatWorld(p.mesh, p.seat);
      scream(w.x, w.z, p.female);
    }
  }

  // ---- hijack / doors / wreck hand-offs with busjack.js
  /** A bus is hijacked: its driver bails (his look, for busjack's runner); the passengers aboard scream and stay put. */
  function onJack(mesh) {
    const st = stateOf(mesh, true); if (!st) return null;
    const driver = st.driver; st.driver = null;
    const n = aboard(st).length;
    if (n) { st.panicT = -1e9; panic(mesh, 1.3, 'jack'); }
    return { passengers: n, driverLook: driver };
  }
  // ---- an ordinary stop (src/busservice.js): some get off, the people waiting get on
  /** Riders who get off here: each one aboard with chance p (R: rng), at most max. -> their looks (seats freed). */
  function alight(mesh, p = 0.3, max = 6, R = Math.random) {
    const st = stateOf(mesh, true); if (!st) return [];
    const out = [];
    for (const s of st.seats) if (!s.gone && out.length < max && R() < p) { s.gone = true; out.push(s.look); }
    if (out.length) st._local.clear?.();
    return out;
  }
  /** Someone boards: a free seat (window seats first, as makeRiders), in their own look. -> seat index, or -1 (full). */
  function board(mesh, look) {
    const st = stateOf(mesh, true); if (!st || !S.frame || !look) return -1;
    const taken = new Set(st.seats.filter(s => !s.gone).map(s => s.seat));
    const seats = frameOf(mesh).seats;
    let best = -1, bw = -1;
    for (let i = 0; i < seats.length; i++) {
      if (taken.has(i)) continue;
      const w = (seats[i].window ? 3 : 1) * (seats[i].back ? 0.8 : 1) + Math.random() * 0.5;
      if (w > bw) { bw = w; best = i; }
    }
    if (best < 0) return -1;
    const old = st.seats.findIndex(s => s.gone && s.seat === best);
    const rec = { seat: best, look, gone: false };
    if (old >= 0) st.seats[old] = rec; else st.seats.push(rec);
    st._local.delete('s' + best);
    return best;
  }
  /** The doors open with people aboard: they get off (their looks, for busjack's runners). */
  function disembark(mesh) {
    const st = stateOf(mesh); if (!st) return [];
    const out = [];
    for (const p of st.seats) if (!p.gone) { p.gone = true; out.push(p.look); }
    return out;
  }
  function pileOut(f, st) {
    const looks = disembark(f.mesh), driver = st.driver; st.driver = null;
    if (looks.length || driver) ctx.pileOut?.(f.v, looks, driver);
  }

  // ---- rams: anything that hits the bus at speed (their closing speed the frame before contact: by the time this
  // runs, crime.js carContacts / busjack.js have already pushed them apart and taken the speed out)
  const FA = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, FB = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
  const prevVel = new WeakMap();
  function rammers(f, fn) {
    const pd = ctx.player?.driving;
    if (pd && pd !== f.v) fn(pd);
    for (const u of ctx.crime?.S?.units || []) fn(u);
    for (const t of ctx.swat?.trucks || []) fn(t);
  }
  function checkRams(f) {
    const b = f.v; if (!b.len) return;
    footprintInto(FA, b); FA.hl += 0.35; FA.hw += 0.35;
    rammers(f, o => {
      if (!o.len || Math.abs(o.x - b.x) > 16 || Math.abs(o.z - b.z) > 16) return;
      const pv = prevVel.get(o); if (!pv) return;
      const c = boxContact(FA, footprintInto(FB, o)); if (!c) return;
      const closing = (pv.x - f.vx) * -c.nx + (pv.z - f.vz) * -c.nz;   // (n points from the bus to o)
      if (closing > 3.5) panic(f.mesh, Math.min(2, closing / 6), 'ram');
    });
  }
  function rememberVel() {
    const put = o => {
      if (!o) return;
      const hx = o.heading == null ? o.dx : Math.sin(o.heading), hz = o.heading == null ? o.dz : Math.cos(o.heading), v = o.v || 0;
      let e = prevVel.get(o); if (!e) prevVel.set(o, e = { x: 0, z: 0 });
      e.x = (hx || 0) * v; e.z = (hz || 0) * v;
    };
    put(ctx.player?.driving);
    for (const u of ctx.crime?.S?.units || []) put(u);
    for (const t of ctx.swat?.trucks || []) put(t);
  }

  // ---- drawing
  const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0), _mw = new THREE.Matrix4(), _col = new THREE.Color();
  function localMatrix(st, key, seat, look, driver) {
    let m = st._local.get(key);
    if (m && m.look === look) return m.mat;
    const f = look.female && A.human?.hasF ? 0.95 : 1, h = (look.height ?? 1) * (look.thin ? 0.97 : 1) * f;
    const bx = look.thin ? 0.9 : look.build === 'slim' ? 0.94 : look.build === 'heavy' ? (look.female ? 1.1 : 1.13) : 1;
    const bz = look.thin ? 0.9 : look.build === 'slim' ? 0.95 : look.build === 'heavy' ? (look.female ? 1.13 : 1.16) : 1;
    const fwd = 0.02;   // the root sits a touch forward of the cushion centre: back against the backrest
    // by the window: in off the wall far enough for the shoulders and hands (a broad build most of all)
    const HB = S.bodies.half, fem = look.female && A.human?.hasF;
    const half = (seat.drv ? (fem ? HB.dF : HB.dM) : fem ? HB.F : HB.M) * h * bx, off = Math.max(0, half - (seat.room ?? 9)) * (seat.wallX || 0);
    _p.set(seat.x + Math.sin(seat.yaw) * fwd - off, seat.y - (look.female ? SIT_HF : SIT_H) * h + 0.012, seat.z + Math.cos(seat.yaw) * fwd);
    _q.setFromAxisAngle(_Y, seat.yaw); _s.set(h * bx, h, h * bz);
    m = { look, mat: new THREE.Matrix4().compose(_p, _q, _s) };
    st._local.set(key, m);
    return m.mat;
  }
  const slots = { sitM: [], sitF: [], drvM: [], drvF: [], short: [], long: [], bun: [] };
  function draw(list) {
    for (const k in slots) slots[k].length = 0;
    let key = '';
    for (const f of list) {
      const st = f.mesh.userData.riders; if (!st) continue;
      const F = frameOf(f.mesh);
      const add = (look, seat, drv, id) => {
        const L = localMatrix(st, id, seat, look, drv);
        _mw.multiplyMatrices(baseOf(f.mesh, seat), L);              // (the Metro: the seat's section, round the bend)
        const body = (drv ? 'drv' : 'sit') + (look.female && A.human?.hasF ? 'F' : 'M');
        slots[body].push([_mw.clone(), look]);
        const hs = hairOf(look);
        if (hs && S.meshes.hair[hs]) slots[hs].push([slots[body][slots[body].length - 1][0], look]);
        key += id + ':' + (look.skin ?? '') + (look.shirt ?? '') + ',';
      };
      const dl = f.where === 'player' ? ctx.playerLook?.() : st.driver;
      if (dl && (f.where !== 'abandoned' || st.driver)) add(dl, F.driver, true, 'd' + (f.where === 'player' ? 'p' : ''));
      for (const p of st.seats) if (!p.gone) add(p.look, F.seats[p.seat], false, 's' + p.seat);
      key += '|';
    }
    const M = S.meshes, relook = key !== S.key; S.key = key;
    for (const k of ['sitM', 'sitF', 'drvM', 'drvF']) {
      const im = M[k], L = slots[k], n = Math.min(L.length, MAX_I);
      for (let i = 0; i < n; i++) im.setMatrixAt(i, L[i][0]);
      im.count = n; im.instanceMatrix.needsUpdate = true;
      if (relook) {
        const d = im.userData.pal.image.data;
        for (let i = 0; i < n; i++) { const pal = lookPalette(L[i][1]); for (let p = 0; p < pal.length; p++) d.set([pal[p][0], pal[p][1], pal[p][2], 1], (i * 16 + p) * 4); }
        im.userData.pal.needsUpdate = true;
      }
    }
    for (const k of ['short', 'long', 'bun']) {
      const im = M.hair[k]; if (!im) continue;
      const L = slots[k], n = Math.min(L.length, MAX_I);
      for (let i = 0; i < n; i++) { im.setMatrixAt(i, L[i][0]); if (relook) im.setColorAt(i, _col.set(L[i][1].hair ?? 0x2a1d14)); }
      im.count = n; im.instanceMatrix.needsUpdate = true;
      if (relook && im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }

  // ---- per frame (busjack.update calls it last: every bus has moved and been posed)
  function update(dt) {
    S.clock += dt;
    if (!S.ready && !init()) return;
    gather();
    const px = ctx.player?.x ?? 0, pz = ctx.player?.z ?? 0;
    for (const f of found) {
      const st = f.where === 'room' ? dealRoom(f.mesh, f.key) : f.where === 'traffic' || isMetro(f.mesh) ? stateOf(f.mesh, true) : f.mesh.userData.riders;   // (the Metro: aboard from the start)
      if (!st) continue;
      if (isMetro(f.mesh)) f.v.passengers = aboard(st).length;      // (its HUD line, its passengers' voices: src/metro/lines.js)
      const was = st.where; st.where = f.where;
      // knocked out of the traffic into a sliding wreck (busjack.js shove): screams, then everyone piles out and runs
      if (was === 'traffic' && f.where === 'wreck') {
        S.stats.wrecks++; st.panicT = -1e9; panic(f.mesh, 2, 'ram');
        st.outT = 1.1 + Math.random() * 0.6;
      }
      if (st.outT > 0 && (st.outT -= dt) <= 0) pileOut(f, st);
      // the bus you drive stops dead (a wall; no brake does this) with people aboard
      if (f.where === 'player') {
        const v = Math.abs(f.v.v || 0);
        if (st.prevV > 5 && (st.prevV - v) / Math.max(dt, 1e-3) > 20) panic(f.mesh, Math.min(2, st.prevV / 9), 'crash');
        st.prevV = v;
      } else st.prevV = 0;
      f.d = Math.hypot(f.v.x - px, f.v.z - pz);
    }
    for (const f of found) if (f.d < 40 && f.mesh.userData.riders) checkRams(f);
    rememberVel();
    flushScreams(dt);
    // the nearest few, in range and on screen-able (traffic hides its far meshes)
    const act = found.filter(f => f.mesh.userData.riders && f.d < RANGE && f.mesh.visible !== false).sort((a, b) => a.d - b.d).slice(0, MAX_BUSES);
    S.active = act;
    draw(act);
  }

  return {
    update, onJack, disembark, panic, alight, board, dealRoom,
    /** bake the seated bodies and add their meshes now (src/main.js warmShaders: the loading screen) - it was done the
     *  first time a bus came near, mid-walk: the bake and the new shader cost a phone well over half a second */
    warm: () => init(),
    riders: mesh => stateOf(mesh),
    /** how many are sitting in this bus now */
    aboard: mesh => aboard(stateOf(mesh)).length,
    /** who's aboard and where (the Metro's voices, from inside): { count, sections: [{ n, x, y, z }] } - one per section
     *  (the Scania: one), the middle of the ones seated there in the world (n 0: the section's middle). null: no riders. */
    passengers(mesh) {
      const st = stateOf(mesh); if (!st || !S.frame) return null;
      const F = frameOf(mesh), nSec = isMetro(mesh) ? 3 : 1, out = { count: 0, sections: [] };
      for (let k = 0; k < nSec; k++) out.sections.push({ n: 0, x: 0, y: 0, z: 0 });
      for (const p of st.seats) {
        if (p.gone) continue;
        const seat = F.seats[p.seat], o = out.sections[seat.sec || 0], w = seatWorld(mesh, p.seat);
        o.n++; o.x += w.x; o.y += w.y; o.z += w.z; out.count++;
      }
      out.sections.forEach((o, k) => {
        if (o.n) { o.x /= o.n; o.y /= o.n; o.z /= o.n; return; }
        const R = mesh.userData.metro, b = R ? R.secs[k] : null;
        const m = b ? (b.updateWorldMatrix(true, false), b.matrixWorld) : (mesh.updateWorldMatrix(true, false), mesh.matrixWorld);
        _w.set(0, 1.2, 0).applyMatrix4(m); o.x = _w.x; o.y = _w.y; o.z = _w.z;
      });
      return out;
    },
    get ready() { return S.ready; }, get stats() { return S.stats; },
    debug: () => ({ ready: S.ready, failed: S.failed, active: S.active.map(f => ({ where: f.where, d: +f.d.toFixed(1), aboard: aboard(f.mesh.userData.riders).length, driver: !!f.mesh.userData.riders.driver })),
      instances: S.meshes ? Object.fromEntries([...['sitM', 'sitF', 'drvM', 'drvF'].map(k => [k, S.meshes[k].count]), ...Object.entries(S.meshes.hair).map(([k, m]) => [k, m.count])]) : null,
      pending: S.pending.length, stats: S.stats }),
  };
}
