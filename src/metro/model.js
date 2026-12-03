// The Brisbane Metro (a 24.3 m bi-articulated electric bus): its model, made from the owner's Atlas model by
// tools/metro/build_metro.py + paint_metro.py (assets/metro.glb, phone tiers metro.1k.glb / metro.512.glb), drawn as
// ONE skinned body that bends at its two bellows.
//
//   loadMetro(base)       -> Promise<model | null>  one load (src/gltf.js: Meshopt, KTX2, the phone tiers). Asked for
//                            when a Metro is wanted (src/metro/unlock.js), never on the boot path; freed with the last.
//   metroModel()          -> the loaded model or null (not asked for / not here yet / failed / headless)
//   makeMetro()           -> a Metro's Group (+Z forward, its left / kerb side +x, the middle of its length at z = 0,
//                            wheels on y = 0), or null before the model is here. userData:
//                              len, wid, height, metro (the rig, below), busNear / busFar (src/farcars.js), owned
//   bendMetro(g, a1, a2)  the two joints' angles (rad, + = the section behind turned left), straight = 0, 0
//   poseMetroSections(g, s) each section's pose in the group's frame: s = [x0, z0, yaw0, x1, z1, yaw1, x2, z2, yaw2]
//                            (the pivots: section 0 at its rest origin, sections 1 / 2 at their joint)
//   turnMetroWheels(g, ds, steer)  roll the eight wheels on by ds metres, the front axle steered
//   userData.metro.follow(a1x, a1z, a2x, a2z)  a Metro on a lane path (not used now: the one Metro is driven):
//                            the sections behind on the front axle's track (src/metro/articulate.js)
//   userData.metro.drive(car, dt)  driven (src/busjack.js poseVehicle): the body (car.x / z / heading) is the FRONT
//                            section's middle - the collision box is the front section's, the sections behind follow
//                            its track, so they sweep no wider than it does
//   userData.metro.turn(ds, steer) / reset() / shift(dx, dz)
//
// The rig: one skeleton per bus - a root, a bone per section, a bone per wheel (under its section's) - and every mesh
// of the bus (the body's opaque pass, its see-through glass pass, the far version, the route display and the fleet
// numbers: src/bus-signs.js) skinned to it, so a bus is 4 draws near (body, glass, LED display, fleet numbers) and 1 far
// however it bends. A body vertex follows its section's bone, a bellows vertex both of the bellows' sections (blended
// along its length: the folds open on the outside of a turn and close on the inside), a wheel vertex its wheel's.
// Shared by every bus: the geometries (made once, here, from the GLB) and the materials; per bus: 12 bones.
import * as THREE from '../../vendor/three/three.module.js';
import { prepBusSigns, attachBusSigns, releaseBusSigns } from '../bus-signs.js';
import { createArticulation, resetArticulation, shiftArticulation, followPath, followBody } from './articulate.js';
export { metroSectionWorld } from './articulate.js';

const HEADLESS = typeof window === 'undefined' || typeof document === 'undefined';
export const METRO_URL = 'assets/metro.glb';
const state = { p: null, v: null };
let URL_ = METRO_URL;
/** tools: load a given file (a phone tier, 'assets/metro.512.glb') instead of the device's own */
export function setMetroUrl(u) { URL_ = u || METRO_URL; }
let BASE = '';
/** a page that isn't at the game's root (tools/metro/viewer.html): where 'assets/...' is from there */
export function setMetroBase(b) { BASE = b || ''; }

// The renderer, for building the Metro's shader programs before the first one is drawn (src/main.js sets it): its
// skinned body, glass, far and sign programs were built on the frame it first came into view - a 340 ms frame on the
// phone memory gate's WebKit page. Until they are built makeMetro() gives nothing, so no Metro is drawn without them.
let R3 = null;
export function setMetroRenderer(renderer, scene, camera) { R3 = renderer ? { renderer, scene, camera } : null; }
async function warmMetro(M) {
  if (!R3?.renderer?.compileAsync) return;
  state.v = M;                                    // (makeMetro needs it: a stand-in, never added to the scene)
  const g = makeMetro({ lease: false });
  state.v = null;
  if (!g) return;
  try {
    for (const o of g.userData.busFar) o.visible = true;   // (compileAsync walks what is visible)
    await R3.renderer.compileAsync(g, R3.camera, R3.scene);
    for (const t of [M.mats.body.map, M.mats.far.map]) if (t) R3.renderer.initTexture?.(t);   // (the atlases up now too)
  } catch (err) { console.warn('metro warm-up', err); }
  finally { releaseBusSigns(g); for (const r of g.userData.owned) r.dispose(); }
}
export function loadMetro() {
  if (state.p) return state.p;
  if (HEADLESS) return (state.p = Promise.resolve(null));
  state.p = (async () => {
    try {
      const { gltfLoader } = await import('../gltf.js');
      const [g, signs] = await Promise.all([new Promise(res => gltfLoader().load(BASE + URL_, res, undefined, () => res(null))),
        fetch(BASE + 'assets/metro_signs.json').then(r => r.json()).catch(() => null)]);
      if (!g?.scene) return null;
      prepBusSigns(signs, 'metro');
      const M = prepMetro(g.scene);
      await warmMetro(M);
      state.v = M;
      return state.v;
    } catch (err) { console.warn('metro model', err); return null; }
  })();
  return state.p;
}
export const metroModel = () => state.v;
/** tests and tools: a model from a parsed glTF scene (Node: tools/test_metro.mjs) */
export function setMetroModel(scene) { state.v = scene ? prepMetro(scene) : null; state.p = Promise.resolve(state.v); return state.v; }

const SEC_BONE = 1, WHEEL_BONE = 4;          // bone indices: 0 the root, 1-3 the sections, 4-11 the wheels
const _v = new THREE.Vector3(), _n = new THREE.Vector3();

/** the section weights of a body point at z (the bellows blended along their length) -> [bone a, bone b, weight of a] */
function secWeights(z, BZ) {
  const [[f0, b0], [f1, b1]] = BZ;
  if (z >= f0) return [SEC_BONE, SEC_BONE + 1, 1];
  if (z > b0) { const t = (z - b0) / (f0 - b0); return [SEC_BONE, SEC_BONE + 1, t * t * (3 - 2 * t)]; }
  if (z >= f1) return [SEC_BONE + 1, SEC_BONE + 2, 1];
  if (z > b1) { const t = (z - b1) / (f1 - b1); return [SEC_BONE + 1, SEC_BONE + 2, t * t * (3 - 2 * t)]; }
  return [SEC_BONE + 2, SEC_BONE + 1, 1];
}

/** one geometry (position / normal / uv / index) of node o in the group's frame, with skin attributes:
 *  wheels = the wheel anchors when o is the wheels' mesh (each vertex: its nearest wheel's bone) */
function skinned(o, root, BZ, wheels) {
  const src = o.geometry, P = src.attributes.position, N = src.attributes.normal, UV = src.attributes.uv, n = P.count;
  o.updateWorldMatrix(true, false);
  const m = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(o.matrixWorld), nm = new THREE.Matrix3().getNormalMatrix(m);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    _v.fromBufferAttribute(P, i).applyMatrix4(m); _v.toArray(pos, i * 3);
    (N ? _n.fromBufferAttribute(N, i).applyMatrix3(nm).normalize() : _n.set(0, 1, 0)).toArray(nor, i * 3);
    if (UV) { uv[i * 2] = UV.getX(i); uv[i * 2 + 1] = UV.getY(i); }
    if (wheels) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < wheels.length; k++) { const w = wheels[k], d = (w.x - _v.x) ** 2 + (w.y - _v.y) ** 2 + (w.z - _v.z) ** 2; if (d < bd) { bd = d; best = k; } }
      si[i * 4] = WHEEL_BONE + best; sw[i * 4] = 1;
    } else {
      const [a, b, wa] = secWeights(_v.z, BZ);
      si[i * 4] = a; si[i * 4 + 1] = b; sw[i * 4] = wa; sw[i * 4 + 1] = 1 - wa;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (UV) g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  if (src.index) g.setIndex(new THREE.BufferAttribute(n < 65536 ? Uint16Array.from(src.index.array) : Uint32Array.from(src.index.array), 1));
  return g;
}
function merge(a, b) {
  const n = a.attributes.position.count, out = new THREE.BufferGeometry();
  for (const k of Object.keys(a.attributes)) {
    const A = a.attributes[k], B = b.attributes[k];
    const arr = new A.array.constructor(A.array.length + B.array.length); arr.set(A.array); arr.set(B.array, A.array.length);
    out.setAttribute(k, new THREE.BufferAttribute(arr, A.itemSize));
  }
  const ia = a.index.array, ib = b.index.array, tot = n + b.attributes.position.count;
  const idx = tot < 65536 ? new Uint16Array(ia.length + ib.length) : new Uint32Array(ia.length + ib.length);
  idx.set(ia); for (let i = 0; i < ib.length; i++) idx[ia.length + i] = ib[i] + n;
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// the materials: the body's opaque pass (the glass texels discarded; both sides drawn, the backs of the shell darker,
// as an inside in shade), its glass pass (only the glass texels, blended), the far version (opaque, no glass)
function bodyMaterials(map, farMap) {
  if (map) { map.anisotropy = 8; map.colorSpace = THREE.SRGBColorSpace; }
  const body = new THREE.MeshStandardMaterial({ map, roughness: 0.32, metalness: 0.0, side: THREE.DoubleSide, alphaTest: 0.95 });
  body.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n  if (!gl_FrontFacing) diffuseColor.rgb *= 0.3;'); };
  body.customProgramCacheKey = () => 'metro-body-v1';
  body.name = 'metro_body';
  // (front faces only: the far side's glass, seen from in here, is just more glass - drawn both ways its grazing sky
  //  reflections lit the inside up like a white box)
  const glass = new THREE.MeshStandardMaterial({ map, roughness: 0.08, metalness: 0.0, transparent: true, depthWrite: false, side: THREE.FrontSide });
  glass.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', '#include <alphatest_fragment>\n  if (diffuseColor.a > 0.95) discard;'); };
  glass.customProgramCacheKey = () => 'metro-glass-v1';
  glass.name = 'metro_glass';
  if (farMap) farMap.colorSpace = THREE.SRGBColorSpace;
  const far = new THREE.MeshStandardMaterial({ map: farMap || map, roughness: 0.35, metalness: 0.0 });   // (its own 256 px atlas)
  far.name = 'metro_far';
  return { body, glass, far };
}

function prepMetro(scene) {
  let a = scene.userData?.anchors;
  scene.traverse(o => { if (!a && o.userData?.anchors) a = o.userData.anchors; });
  const anchors = typeof a === 'string' ? JSON.parse(a) : a;
  if (!anchors?.bellows) throw new Error('metro: no anchors');
  let root = null; scene.traverse(o => { if (!root && /metro_glb/.test(o.name)) root = o; });
  root ||= scene;
  root.updateWorldMatrix(true, true);
  const node = n => { let r = null; scene.traverse(o => { if (!r && o.isMesh && o.name.replace(/_\d+$/, '') === n) r = o; }); return r; };
  const near = node('metro_near'), wh = node('metro_wheels'), farN = node('metro_far');
  if (!near || !wh) throw new Error('metro: meshes missing');
  const BZ = anchors.bellows;
  const body = merge(skinned(near, root, BZ, null), skinned(wh, root, BZ, anchors.wheels));
  body.name = 'metro_body';
  const far = farN ? skinned(farN, root, BZ, null) : null;
  if (far) far.name = 'metro_far';
  const mats = bodyMaterials(near.material?.map || null, farN?.material?.map || null);
  const sphere = new THREE.Sphere(new THREE.Vector3(0, 1.6, 0), anchors.len / 2 + 1.5);   // (bent or straight, the bus is in it)
  for (const g of [body, far]) if (g) { g.boundingSphere = sphere.clone(); g.boundingBox = new THREE.Box3(new THREE.Vector3(-anchors.len / 2, 0, -anchors.len / 2), new THREE.Vector3(anchors.len / 2, 3.5, anchors.len / 2)); }
  const tris = { near: body.index.count / 3, far: far ? far.index.count / 3 : 0 };
  // (the GLB's own meshes and material are done with: the geometries above are copies)
  // (the materials themselves only: their textures are the ones the new materials use)
  scene.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material?.dispose?.(); } });
  return { anchors, body, far, mats, sphere, tris, height: Math.max(anchors.roofTop || 3.2, anchors.charge?.[1] || 0) + 0.12 };
}

// The model is held while a Metro is about: each one takes a lease (in its userData.owned: disposeVehicle gives it back),
// and when the last is gone the model's geometries, materials and atlases are freed (the next Metro loads it again).
let leases = 0;
export const metroLeases = () => leases;
function releaseLease() { if (leases > 0 && --leases === 0) unloadMetro(); }
/** the model freed (no Metro left): its geometries, materials and atlases; loadMetro() starts again from scratch */
export function unloadMetro() {
  const M = state.v;
  state.v = null; state.p = null;
  if (!M) return;
  M.body.dispose(); M.far?.dispose();
  for (const m of Object.values(M.mats)) { m.map?.dispose(); m.dispose(); }
}
/** a new Metro (null until the model is here); opts.lease false: a stand-in that doesn't hold the model */
export function makeMetro(opts = {}) {
  const M = state.v;
  if (!M) return null;
  const A = M.anchors;
  const g = new THREE.Group(); g.name = 'metro';
  // the rig
  const rootBone = new THREE.Bone(); rootBone.name = 'metro_root';
  const secs = [0, A.joints[0], A.joints[1]].map((z, i) => { const b = new THREE.Bone(); b.name = 'metro_sec' + i; b.position.set(0, 0, z); rootBone.add(b); return b; });
  const secOfAxle = [0, 0, 1, 2];
  const wheels = A.wheels.map((w, i) => {
    const s = secs[secOfAxle[w.axle]], b = new THREE.Bone(); b.name = 'metro_wheel' + i;
    b.position.set(w.x, w.y, w.z - s.position.z); b.rotation.order = 'YXZ'; s.add(b); return b;
  });
  g.add(rootBone);
  g.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([rootBone, ...secs, ...wheels]);
  const mk = (geo, mat, name, shadow) => {
    const m = new THREE.SkinnedMesh(geo, mat);
    m.name = name; m.castShadow = shadow; m.receiveShadow = true;
    m.boundingSphere = M.sphere.clone(); m.boundingBox = geo.boundingBox?.clone() || null;
    g.add(m); m.bind(skeleton, new THREE.Matrix4());
    return m;
  };
  const body = mk(M.body, M.mats.body, 'metro_body', true);
  const glass = mk(M.body, M.mats.glass, 'metro_glass', false);
  glass.renderOrder = 1;
  const far = M.far ? mk(M.far, M.mats.far, 'far_metro', true) : null;
  if (far) far.visible = false;
  g.userData = {
    len: A.len, wid: A.wid, height: M.height, doors: [], doorP: 0,
    metro: { skeleton, root: rootBone, secs, wheels, joints: A.joints, anchors: A, bend: [0, 0], roll: 0, steer: 0, body, glass, far },
    busNear: [body, glass], busFar: far ? [far] : [],
    busFarDist: { out: 70, in: 60 },                // (src/farcars.js: a 24 m bus keeps its near look further out)
    headFrame: secs[0], tailFrame: secs[2],         // (src/vehicle-lights.js: the lamps ride on the front / rear section)
    vehicle: { type: 'metro', model: 'metro', kind: 'metro', key: 'metro', paint: null, first: true },
    owned: [],                                      // (per bus: its hold on the shared model - geometries / materials are shared)
    drawn: 'metro',                                 // (what this mesh is, for the online contract's two-client check: src/multiplayer/drawn.js modelOf)
  };
  g.userData.owned.push({ dispose: () => skeleton.dispose() });   // (its bone texture)
  if (opts.lease !== false) {
    leases++;
    let held = true;
    g.userData.owned.push({ dispose() { if (held) { held = false; releaseLease(); } } });
  }
  // articulation (src/metro/articulate.js): traffic follows the lane path, a driven bus its body
  const R = g.userData.metro, st = createArticulation(A), out = new Float64Array(9), zf = metroFrontMid(A);
  R.state = st; R.driven = false;
  R.follow = (a1x, a1z, a2x, a2z, dt = 0, v = 0, t1x, t1z, t2x, t2z) => {
    if (R.driven) { R.driven = false; resetArticulation(st); }
    const p = g.position, yaw = g.rotation.y;
    poseMetroSections(g, followPath(st, a1x, a1z, a2x, a2z, p.x, p.z, yaw, out, dt, v, t1x, t1z, t2x, t2z));
  };
  R.drive = (car, dt = 0) => {
    R.driven = true;
    const h = car.heading, ox = car.x - Math.sin(h) * zf, oz = car.z - Math.cos(h) * zf;
    poseMetroSections(g, followBody(st, ox, oz, h, (car.v || 0) < -0.2, car.x, car.z, h, out, dt));
  };
  R.turn = (ds, steer) => turnMetroWheels(g, ds, steer);
  R.reset = () => resetArticulation(st);
  R.shift = (dx, dz) => shiftArticulation(st, dx, dz);   // (pushed clear of a wall: src/busjack.js metroSectionsHit)
  bendMetro(g, 0, 0);
  for (const b of R.secs) b.updateMatrix();
  attachBusSigns(g, g, false, 'metro', skeleton);   // its route display + fleet numbers (setBusDisplay; released by disposeVehicle)
  if (g.userData.busSigns) g.userData.busNear.push(g.userData.busSigns.led, g.userData.busSigns.fleet);
  return g;
}

const _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0);
/** each section's pose in the group's frame (see the header) */
export function poseMetroSections(g, s) {
  const R = g?.userData?.metro;
  if (!R) return;
  for (let i = 0; i < 3; i++) {
    const b = R.secs[i];
    b.position.set(s[i * 3], 0, s[i * 3 + 1]);
    b.quaternion.setFromAxisAngle(_Y, s[i * 3 + 2]);
    b.updateMatrix();                               // (src/busriders.js, src/vehicle-lights.js read it before the render)
  }
  R.bend[0] = s[5] - s[2]; R.bend[1] = s[8] - s[5];
}
/** the front section's middle, from the group's origin (m along +z): where a driven Metro's body is */
export const metroFrontMid = A => (A.nose + A.bellows[0][0]) / 2;
/** the front section's length (nose to its bellows): a driven Metro's collision box */
export const metroFrontLen = A => A.nose - A.bellows[0][0];
const _s = new Float64Array(9);
/** the joints bent by a1 (front / middle) and a2 (middle / rear), the front section where it is at rest */
export function bendMetro(g, a1, a2) {
  const R = g?.userData?.metro;
  if (!R) return;
  const [j1, j2] = R.joints, L = j1 - j2;
  _s[0] = 0; _s[1] = 0; _s[2] = 0;
  _s[3] = 0; _s[4] = j1; _s[5] = a1;
  _s[6] = -Math.sin(a1) * L; _s[7] = j1 - Math.cos(a1) * L; _s[8] = a1 + a2;
  poseMetroSections(g, _s);
  R.bend[0] = a1; R.bend[1] = a2;
}
/** the wheels rolled on by ds m (each turns ds / r), the front axle steered (rad, + = left) */
export function turnMetroWheels(g, ds, steer) {
  const R = g?.userData?.metro;
  if (!R) return;
  const r = R.anchors.wheels[0].r || 0.47;
  R.roll = (R.roll + ds / r) % (Math.PI * 2);
  R.steer = steer || 0;
  for (let i = 0; i < R.wheels.length; i++) {
    const b = R.wheels[i], front = R.anchors.wheels[i].axle === 0;
    b.rotation.set(R.roll, front ? R.steer : 0, 0);
  }
}
