// The street riders' vehicles, drawn instanced (src/streetlife/*): every AI Lime is one instance of the real Lime
// asset (assets/vehicles.glb 'scooter': its body and lamp meshes, the same materials as the parked Limes: 2 draws for
// all of them, + 1 shadow draw), every kid's e-bike one instance of a low-poly fat-tyre e-bike built here (1 draw +
// 1 shadow draw; the frame colour per instance). Each vehicle is posed by a matrix: position, heading, lean into the
// turn, a wheelie (pitched up about the rear axle), lying on its side (fallen), on its stand (parked).
// The rider on it: riderPose() -> where the Human's root goes (the 'Ride' clip: hands +-0.31 / 1.07 / 0.48 m from the
// root, feet level with it), so the hands land on the bars and the feet on the deck / pedals.
import * as THREE from '../../vendor/three/three.module.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { makeVehicleFromAsset } from '../assets.js';
import { cpuGeometry } from '../phonemem.js';
import { markCranks, crankMaterial, makeBikeMaterial } from '../bikeseat.js';
import { loadEbikeModels, onEbikeModel } from '../ebike_models.js';
// (the other modelled e-bike, the bigger delivery-style one: some kids ride it too - the E-Bike Crew, 2026-10-25)
export const EBIKE_D = { wheelR: 0.281 * 1.18, rearZ: -0.41 * 1.18, seatY: 0.24, ready: false };

const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const ONE = V3(1, 1, 1), UPV = V3(0, 1, 0);
function colored(geo, hex) {
  geo = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  if (geo.attributes.uv) geo.deleteAttribute('uv');
  return geo;
}
function put(P, geo, hex, x, y, z, rx = 0, ry = 0, rz = 0) {
  geo.applyMatrix4(new THREE.Matrix4().compose(V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE));
  P.push(colored(geo, hex));
}
function tube(P, a, b, r, hex, seg = 6) {
  const A = V3(...a), B = V3(...b), d = B.clone().sub(A), len = d.length();
  const geo = new THREE.CylinderGeometry(r, r, len, seg, 1);
  geo.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(UPV, d.normalize()), ONE));
  P.push(colored(geo, hex));
}

// ---------------------------------------------------------------- the kids' e-bike
// A fat-tyre e-bike (the kind teenagers tear round Brisbane on), facing +z, origin on the ground under the rider's
// root. White parts take the instance's frame colour; the rest is near-black (the tint barely shows on it).
// (the modelled kid's bike, assets/ebikes/kid.glb, replaces these numbers in place when it loads: src/ebike_models.js;
//  the rear axle stays at rearZ, so the wheelie pivot and the seat point don't move)
export const EBIKE = { seatY: 0.30, seatZ: 0, wheelR: 0.34, rearZ: -0.55, frontZ: 0.62, bbY: 0.30, bbZ: 0.04, crank: 0.18, model: null };
let ebikeGeo = null;
function buildEbike() {
  if (ebikeGeo) return ebikeGeo;
  const P = [], FR = 0xffffff, BLK = 0x111111, DARK = 0x1c1d20, RIM = 0x3a3c40, GRIP = 0x0d0d0d;
  const R = EBIKE.wheelR;
  for (const z of [EBIKE.rearZ, EBIKE.frontZ]) {
    const tyre = new THREE.TorusGeometry(R - 0.075, 0.075, 6, 18); tyre.rotateY(Math.PI / 2); tyre.translate(0, R, z); P.push(colored(tyre, BLK));
    const rim = new THREE.CylinderGeometry(R - 0.13, R - 0.13, 0.08, 14, 1, true); rim.rotateZ(Math.PI / 2); rim.translate(0, R, z); P.push(colored(rim, RIM));
    put(P, new THREE.CylinderGeometry(0.07, 0.07, 0.1, 10), DARK, 0, R, z, 0, 0, Math.PI / 2);          // hub (motor at the back)
  }
  const BB = [0, 0.30, 0.04], HB = [0, 0.74, 0.52], HT = [0, 0.98, 0.48], SEAT = [0, 0.86, -0.2];
  tube(P, HB, HT, 0.032, FR, 8);                                                                  // head tube
  tube(P, HB, BB, 0.045, FR, 8);                                                                  // down tube (fat)
  tube(P, HT, SEAT, 0.034, FR, 8);                                                                // top tube
  tube(P, BB, SEAT, 0.032, FR, 8);                                                                // seat tube
  for (const x of [-0.07, 0.07]) {
    tube(P, [x * 0.5, 0.3, 0.02], [x, R, EBIKE.rearZ], 0.018, FR);                              // chain stays
    tube(P, [x * 0.4, 0.82, -0.18], [x, R, EBIKE.rearZ], 0.016, FR);                            // seat stays
    tube(P, [x, 0.74, 0.52], [x, R, EBIKE.frontZ], 0.022, FR);                                  // fork legs
  }
  {  // battery pack on the down tube, with its LEDs
    const a = V3(...HB), b = V3(...BB), d = b.clone().sub(a).normalize(), m = a.clone().lerp(b, 0.45);
    const n = V3(0, -d.z, d.y).multiplyScalar(-1);
    const bat = new THREE.BoxGeometry(0.12, 0.1, 0.36);
    bat.applyMatrix4(new THREE.Matrix4().compose(m.clone().addScaledVector(n, 0.07), new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), d.clone().negate()), ONE));
    P.push(colored(bat, DARK));
  }
  put(P, new THREE.BoxGeometry(0.16, 0.06, 0.28), BLK, 0, 0.9, -0.22, 0.05);                    // seat
  tube(P, HT, [0, 1.34, 0.48], 0.022, DARK);                                                      // riser stem up to the bars
  tube(P, [-0.24, 1.36, 0.48], [0.24, 1.36, 0.48], 0.016, DARK);                                  // bars at the 'Ride' clip's hands
  for (const s of [-1, 1]) tube(P, [s * 0.24, 1.36, 0.48], [s * 0.36, 1.37, 0.475], 0.024, GRIP);
  put(P, new THREE.BoxGeometry(0.09, 0.06, 0.05), BLK, 0, 1.1, 0.55);                            // headlight
  put(P, new THREE.BoxGeometry(0.07, 0.05, 0.012), 0xfff2c0, 0, 1.1, 0.578);
  put(P, new THREE.BoxGeometry(0.16, 0.025, 0.42), FR, 0, R + 0.36, EBIKE.rearZ + 0.02);        // rear guard
  put(P, new THREE.BoxGeometry(0.05, 0.03, 0.02), 0xcc1010, 0, R + 0.33, EBIKE.rearZ - 0.2);    // tail light
  // cranks and pedals, level at rest (left forward); they turn as the rider pedals (src/bikeseat.js crankMaterial:
  // marked 1 = turns about the bottom bracket, 2 = a pedal, carried round level)
  const c0 = P.length;
  tube(P, [0.08, 0.3, 0.04], [0.08, 0.3, 0.22], 0.013, RIM);
  tube(P, [-0.08, 0.3, 0.04], [-0.08, 0.3, -0.14], 0.013, RIM);
  put(P, new THREE.BoxGeometry(0.1, 0.024, 0.08), BLK, 0.13, 0.29, 0.22);
  put(P, new THREE.BoxGeometry(0.1, 0.024, 0.08), BLK, -0.13, 0.29, -0.14);
  put(P, new THREE.CylinderGeometry(0.1, 0.1, 0.012, 14), RIM, -0.06, 0.3, 0.04, 0, 0, Math.PI / 2);
  markCranks(P, new Map([[c0, 1], [c0 + 1, 1], [c0 + 2, 2], [c0 + 3, 2], [c0 + 4, 1]]));
  ebikeGeo = mergeGeometries(P, false);
  ebikeGeo.userData.drawn = 'kid_ebike';   // (the kids' frame, wherever it is drawn: src/multiplayer/drawn.js modelOf)
  ebikeGeo.computeBoundingSphere();
  return ebikeGeo;
}
/** the kids' e-bike geometry on its own (white frame parts: tint them with the material colour) - for the one you take
 *  off a kid and ride (src/delivery.js adoptKidBike) */
export function ebikeGeometry() { return buildEbike(); }
export const KID_FRAMES = [0x1a1a1a, 0xe02424, 0x2f6fe0, 0x1db954, 0xf2c014, 0xff6a00, 0x9b30ff, 0xf5f5f5, 0x00b3b3, 0xff3399];

// ---------------------------------------------------------------- the AI Limes
// The Lime asset's own meshes (body: chassis + wheels in vertex colours; lamp), instanced. Scaled a little across and
// up (x1.3, y1.08) so the bars meet the 'Ride' clip's hands, which are set for a wider, taller bar than the Lime's
// (the player's Lime has IK for that: src/limeride.js); nobody sees 4 cm on an AI rider.
export const LIME = { seatY: 0.2, seatZ: -0.23, scale: [1.3, 1.08, 1], pillionZ: -0.62 };
function limeParts() {
  const g = makeVehicleFromAsset('scooter', 0xffffff);
  const out = [];
  if (g) {
    g.updateMatrixWorld(true);
    g.traverse(o => {
      if (!o.isMesh || o.visible === false || !(o.geometry?.attributes.position.count > 8)) return;
      const src = cpuGeometry(o.geometry); if (!src) return;           // (an iPhone's model vertices may be on the GPU only)
      out.push({ geo: (src === o.geometry ? src.clone() : src).applyMatrix4(o.matrixWorld), mat: o.material, shadow: o.material.type !== 'MeshBasicMaterial' });
    });
  }
  if (!out.length) {                    // no asset (a test without the GLB): a plain Lime of boxes
    const P = [], LIM = 0x2fd12a, WH = 0xf2f4f2, BK = 0x161616;
    for (const z of [0.47, -0.45]) { const w = new THREE.CylinderGeometry(0.13, 0.13, 0.07, 12); w.rotateZ(Math.PI / 2); w.translate(0, 0.13, z); P.push(colored(w, BK)); }
    put(P, new THREE.BoxGeometry(0.2, 0.09, 0.82), WH, 0, 0.17, 0);
    put(P, new THREE.BoxGeometry(0.21, 0.03, 0.82), LIM, 0, 0.13, 0);
    tube(P, [0, 0.25, 0.45], [0, 1.18, 0.3], 0.04, LIM, 8);
    tube(P, [-0.28, 1.2, 0.27], [0.28, 1.2, 0.27], 0.02, BK);
    out.push({ geo: mergeGeometries(P, false), mat: new THREE.MeshLambertMaterial({ vertexColors: true }), shadow: true });
  }
  // the deck top under the feet: the highest point of the deck between the wheels
  const pos = out[0].geo.attributes.position; let top = 0;
  for (let i = 0; i < pos.count; i++) { const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i); if (Math.abs(x) < 0.08 && z > -0.3 && z < 0.2 && y < 0.45 && y > top) top = y; }
  if (top > 0.08) LIME.seatY = top * LIME.scale[1] + 0.005;
  return out;
}

// ---------------------------------------------------------------- the fleets
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _c = new THREE.Color();
/** a vehicle's matrix: at (x, y, z) heading yaw, leant lean (+ = its top to the right), pitched up pitch about the
 *  axle at (0, pivotY, pivotZ) (a wheelie), scale [sx, sy, sz]; fallen: lying on its side (roll 1.25) */
export function poseMatrix(out, x, y, z, yaw, lean, pitch, pivotY, pivotZ, scale = null, roll = 0) {
  _e.set(0, yaw, 0); _q.setFromEuler(_e);
  _q2.setFromAxisAngle(_p.set(0, 0, 1), lean + roll); _q.multiply(_q2);
  out.compose(_s.set(x, y, z), _q, ONE);
  if (pitch) {
    _m2.makeTranslation(0, pivotY, pivotZ); out.multiply(_m2);
    _m2.makeRotationX(-pitch); out.multiply(_m2);
    _m2.makeTranslation(0, -pivotY, -pivotZ); out.multiply(_m2);
  }
  if (scale) out.scale(_s.set(scale[0], scale[1], scale[2]));
  return out;
}
/** where a rider's root goes on a vehicle posed by M (no scale in M): local (0, y, z) -> world, and the rotation */
export function riderPose(M, y, z, outP, outQ) {
  outP.set(0, y, z).applyMatrix4(M);
  M.decompose(_p, outQ, _s);
  return outP;
}
// The instanced Limes draw with copies of the parked Limes' materials (same look): those are the vehicles.glb body and
// lamp materials (assets.js vehicleMats) every baked vehicle shares, and one material drawn both plain and instanced
// has three.js swap its shader program back and forth every frame (a program re-resolve each way).
const instancedCopy = new Map();
function instancedMat(m) {
  let c = instancedCopy.get(m);
  if (!c) {
    c = m.clone();
    c.onBeforeCompile = m.onBeforeCompile;          // (clone() keeps neither: the vertex-coloured surface shader)
    c.customProgramCacheKey = m.customProgramCacheKey;
    instancedCopy.set(m, c);
  }
  return c;
}
export function createFleets(scene, { maxLimes = 24, maxBikes = 24 } = {}) {
  const limes = limeParts().map(p => {
    const m = new THREE.InstancedMesh(p.geo, instancedMat(p.mat), maxLimes);
    m.castShadow = p.shadow; m.receiveShadow = false; m.frustumCulled = false; m.count = 0; m.name = 'streetlife_limes';   // (visible while empty until the
    // first present(): main.js warmShaders compiles the instanced program behind the loading screen, not mid-game)
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.userData.drawn = 'lime';   // (the Lime asset: src/multiplayer/drawn.js modelOf - the same stamp as src/scooter.js's)
    scene.add(m);
    return m;
  });
  // (the cranks' angle per instance, aCrank: on a geometry of its own sharing the bike's vertex buffers - the e-bike you
  //  take off a kid draws the same geometry un-instanced, src/delivery.js kidBike)
  const bikeMat = crankMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }), EBIKE.bbY, EBIKE.bbZ, EBIKE.crank, true);
  const bikeGeo = new THREE.BufferGeometry(), src = buildEbike();
  for (const k in src.attributes) bikeGeo.setAttribute(k, src.attributes[k]);
  bikeGeo.boundingSphere = src.boundingSphere;
  const aCrank = new THREE.InstancedBufferAttribute(new Float32Array(maxBikes), 1); aCrank.setUsage(THREE.DynamicDrawUsage);
  const aWheel = new THREE.InstancedBufferAttribute(new Float32Array(maxBikes), 1); aWheel.setUsage(THREE.DynamicDrawUsage);
  bikeGeo.setAttribute('aCrank', aCrank);
  const bikes = new THREE.InstancedMesh(bikeGeo, bikeMat, maxBikes);
  // the modelled kid's bike (src/ebike_models.js): when it arrives the fleet draws it instead - its geometry (with the
  // per-instance crank and wheel angles) and its paint-mask material; the instance colour is the frame paint
  loadEbikeModels();
  onEbikeModel('kid', (kind, model) => {
    const g = new THREE.BufferGeometry();
    for (const k in model.geo.attributes) g.setAttribute(k, model.geo.attributes[k]);
    if (model.geo.index) g.setIndex(model.geo.index);
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(model.geo.attributes.position.count * 3).fill(1), 3));
    g.setAttribute('aCrank', aCrank); g.setAttribute('aWheel', aWheel);
    g.boundingSphere = model.geo.boundingSphere; g.userData.drawn = 'kid_ebike';   // (the stamp: src/multiplayer/drawn.js modelOf)
    bikes.geometry = g; bikes.material = makeBikeMaterial(model, 0xffffff, true);
    const M = model.M;
    EBIKE.wheelR = M.wheelR; EBIKE.frontZ = M.frontZ; EBIKE.bbY = M.bb[0]; EBIKE.bbZ = M.bb[1]; EBIKE.crank = M.crank; EBIKE.model = model;
  });
  bikes.castShadow = true; bikes.frustumCulled = false; bikes.count = 0; bikes.name = 'streetlife_ebikes';
  bikes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bikes.setColorAt(0, _c.set(0xffffff)); bikes.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(bikes);
  // the second kids' fleet: the delivery-style model (its own instanced mesh, one more draw only while one is in view)
  const maxD = 8;
  const dCrank = new THREE.InstancedBufferAttribute(new Float32Array(maxD), 1); dCrank.setUsage(THREE.DynamicDrawUsage);
  const dWheel = new THREE.InstancedBufferAttribute(new Float32Array(maxD), 1); dWheel.setUsage(THREE.DynamicDrawUsage);
  let bikesD = null;
  onEbikeModel('delivery', (kind, model) => {
    const g = new THREE.BufferGeometry();
    for (const k in model.geo.attributes) g.setAttribute(k, model.geo.attributes[k]);
    if (model.geo.index) g.setIndex(model.geo.index);
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(model.geo.attributes.position.count * 3).fill(1), 3));
    g.setAttribute('aCrank', dCrank); g.setAttribute('aWheel', dWheel);
    g.boundingSphere = model.geo.boundingSphere;
    bikesD = new THREE.InstancedMesh(g, makeBikeMaterial(model, 0xffffff, true), maxD);
    bikesD.castShadow = true; bikesD.frustumCulled = false; bikesD.count = 0; bikesD.visible = false; bikesD.name = 'streetlife_ebikes_d';
    bikesD.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bikesD.setColorAt(0, _c.set(0xffffff)); bikesD.instanceColor.setUsage(THREE.DynamicDrawUsage);
    scene.add(bikesD);
    EBIKE_D.wheelR = model.M.wheelR; EBIKE_D.rearZ = model.M.rearZ; EBIKE_D.ready = true;
  });
  let nl = 0, nb = 0, nd = 0, lastD = false;
  const M = new THREE.Matrix4(), _sc = [1, 1, 1];
  return {
    limes, bikes, M,
    begin() { nl = 0; nb = 0; nd = 0; },
    /** a Lime at the pose (fallen: on its side; parked: on its stand) -> false when the fleet is full */
    lime(x, y, z, yaw, lean = 0, pitch = 0, fallen = false, s = 1) {
      if (nl >= maxLimes) return false;
      _sc[0] = LIME.scale[0] * s; _sc[1] = LIME.scale[1] * s; _sc[2] = LIME.scale[2] * s;   // (sized to its rider: s = their body scale)
      poseMatrix(M, x, y + (fallen ? 0.12 : 0), z, yaw, fallen ? 0 : lean, pitch, 0.13 * s, -0.45 * s, _sc, fallen ? 1.3 : 0);
      for (const m of limes) m.setMatrixAt(nl, M);
      nl++; return true;
    },
    bike(x, y, z, yaw, lean = 0, pitch = 0, color = 0x1a1a1a, fallen = false, s = 1, crank = 0, wheel = 0, kind = 'kid') {
      if (kind === 'delivery' && bikesD) {                  // (the delivery-style model: its own fleet)
        if (nd >= maxD) return false;
        dCrank.array[nd] = crank; dWheel.array[nd] = wheel;
        _sc[0] = _sc[1] = _sc[2] = s;
        poseMatrix(M, x, y + (fallen ? 0.18 * s : 0), z, yaw, fallen ? 0 : lean, pitch, EBIKE_D.wheelR * s, EBIKE_D.rearZ * s, _sc, fallen ? 1.32 : 0);
        bikesD.setMatrixAt(nd, M); bikesD.setColorAt(nd, _c.set(color));
        nd++; lastD = true; return true;
      }
      lastD = false;
      if (nb >= maxBikes) return false;
      aCrank.array[nb] = crank; aWheel.array[nb] = wheel;
      _sc[0] = _sc[1] = _sc[2] = s;
      poseMatrix(M, x, y + (fallen ? 0.18 * s : 0), z, yaw, fallen ? 0 : lean, pitch, EBIKE.wheelR * s, EBIKE.rearZ * s, _sc, fallen ? 1.32 : 0);
      bikes.setMatrixAt(nb, M); bikes.setColorAt(nb, _c.set(color));
      nb++; return true;
    },
    /** the cranks' angle of the bike just added (its rider posed after it was: src/streetlife/riders.js draw) */
    crank(a) { if (lastD) { if (nd > 0) dCrank.array[nd - 1] = a; } else if (nb > 0) aCrank.array[nb - 1] = a; },
    /** the wheels' angle (radians rolled) of the bike just added */
    wheel(a) { if (lastD) { if (nd > 0) dWheel.array[nd - 1] = a; } else if (nb > 0) aWheel.array[nb - 1] = a; },
    end() {
      for (const m of limes) { m.count = nl; m.instanceMatrix.needsUpdate = true; m.visible = nl > 0; }
      bikes.count = nb; bikes.instanceMatrix.needsUpdate = true; if (bikes.instanceColor) bikes.instanceColor.needsUpdate = true; bikes.visible = nb > 0;
      if (nb) { aCrank.clearUpdateRanges(); aCrank.addUpdateRange(0, nb); aCrank.needsUpdate = true; aWheel.clearUpdateRanges(); aWheel.addUpdateRange(0, nb); aWheel.needsUpdate = true; }
      if (bikesD) {
        bikesD.count = nd; bikesD.visible = nd > 0;
        if (nd) { bikesD.instanceMatrix.needsUpdate = true; if (bikesD.instanceColor) bikesD.instanceColor.needsUpdate = true; dCrank.needsUpdate = true; dWheel.needsUpdate = true; }
      }
    },
    get counts() { return { limes: nl, bikes: nb, bikesD: nd }; },
    dispose() { for (const m of [...limes, bikes, bikesD].filter(Boolean)) { scene.remove(m); m.dispose?.(); } },   // (bikeGeo: its buffers are the e-bike's own, shared)
  };
}
