// The city trains' model (2026-11-05): the owner's train, rebuilt clean at its real size by tools/rail (build_train.sh; assets/train.glb + the phone tiers train.1k.glb / train.512.glb,
// one 1024 px KTX2 atlas), loaded lazily and leased like the Metro's (src/metro/model.js). The inside is src/rail/inside.js. The contract is src/rail/README.md section 7 A.
//
//   loadTrain()            -> Promise<model | null>  one load (src/gltf.js: Meshopt, KTX2, the device's tier), through a
//                             bounded queue, under a budget.reserve('rail', 8) ticket held until it settles. null when
//                             headless with no source, refused by the budget, or failed
//   trainLease()           -> { value: Promise<model | null>, model() (the model or null while loading), release() }
//                             the model is shared (src/memory/cache.js): it is freed 60 s after the last lease goes
//   warmTrain(renderer, scene, camera) the renderer for the programs: built with compileAsync as soon as the model is
//                             here (and now, if it is), so no frame compiles them
//   trainTris()            -> { cab, middle, far } of the loaded model, or null
//   TRAIN_URL
// model: { cab, middle, far: { geometry, material, tris }, mats: { body }, anchors, map }
//   anchors (the GLB's scene extras, tools/rail/train_manifest.json): ends, bogies, doors, led, pantograph, far, window, wheel, tris, hash
//   Every part: origin at rail top, midway between its bogie centres, facing +z (+x = the left of travel).
// The body material (shared by the near cab, the near middle and the far box: one program) reads per-instance attributes (src/rail/fleet.js fills them):
//   iDoor vec4   (door at +z open 0..1, door at -z open 0..1, side mask (1 the +x doors, 2 the -x doors, 3 both) + 4 * pantograph raised, lamps: 1 amber flash + 2 button rings)
//   iLit  vec4   (window light 0..1 at night; end: +1 the train's front cab (headlights), -1 its rear (tail lights), 0 a middle car; fade-in 0..1, dithered; destination row)
//   iClip vec4   (nx, nz, d, on): a portal's mouth plane - world fragments with nx x + nz z - d > 0 are discarded
//   iRun  vec3   (wheel angle, 1: the real inside is drawn at this car (the vestibules hide), a seed for who sits by the windows)
// and vertex attributes _KIND (tools/rail/train_geo.py) and COLOR_0 (the bake's occlusion).
// The atlas alpha is a light class (tools/rail/train_shape.py CLS): a window (the inside seen through it: interior mapping, so no glass draw and no interior geometry, one texture lookup),
// a destination sign, lamps, headlights, door lamps, windscreen glass.
import * as THREE from '../../vendor/three/three.module.js';
import { SharedResourceCache } from '../memory/cache.js';
import { BoundedTaskQueue } from '../memory/queue.js';

const HEADLESS = typeof window === 'undefined' || typeof document === 'undefined';
export const TRAIN_URL = 'assets/train.glb';
const MB = 1048576;
export const TRAIN_MB = 8;                 // the reservation while it loads (README section 6: the model <= 8 MB)
const TRAIN_MB_LITE = 3;                   // (an iPhone's tier: the 512 px atlas and the geometry, about 1 MB live, the decode's workspace; measured 2026-11-06. 8 of its 12 MB rail allowance was refused beside the stations)
let reserveMB = TRAIN_MB;
let IDLE_MS = 60000;                       // the model is freed this long after the last lease goes
const state = { p: null, v: null, gen: 0 };
let URL_ = TRAIN_URL, BASE = '', SOURCE = null, BUDGET = undefined, R3 = null;
/** tools: another file (a tier) / base folder; tests: a source of the parsed scene (() => Object3D | Promise) in Node;
 *  the idle time before an unleased model is freed; the budget to reserve against (null: none) */
export function setTrainUrl(u) { URL_ = u || TRAIN_URL; }
export function setTrainBase(b) { BASE = b || ''; }
export function setTrainSource(fn) { SOURCE = fn || null; }
export function setTrainIdleMs(ms) { IDLE_MS = ms; }
export function setTrainBudget(b) { BUDGET = b; }
/** the device's tier: what the load reserves */
export function setTrainLite(lite) { reserveMB = lite ? TRAIN_MB_LITE : TRAIN_MB; }

// one load at a time (a GLB decode is ~10 MB of workspace on a phone: the atlas, the Meshopt buffers)
const queue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 2, limitBytes: 16 * MB });

async function getBudget() {
  if (BUDGET !== undefined) return BUDGET;
  try { BUDGET = (await import('../budget.js')).budget; } catch { BUDGET = null; }
  return BUDGET;
}
async function fetchScene() {
  if (SOURCE) return SOURCE();
  if (HEADLESS) return null;
  const { gltfLoader } = await import('../gltf.js');
  const g = await new Promise(res => gltfLoader().load(BASE + URL_, res, undefined, () => res(null)));
  return g?.scene || null;
}

/** the train model (one load; the same promise until it is freed) */
export function loadTrain() {
  if (state.p) return state.p;
  const gen = ++state.gen;
  state.p = (async () => {
    const B = await getBudget();
    const ticket = B ? B.reserve('rail', reserveMB) : { release() {} };
    if (!ticket) return null;                                   // (over the rail / total allowance: try again later)
    try {
      const scene = await queue.run(() => fetchScene(), { bytes: 12 * MB });
      if (!scene) return null;
      const M = prepTrain(scene);
      if (gen !== state.gen) { disposeModel(M); return null; }  // (freed while it loaded)
      state.v = M;
      await warmNow(M);
      return gen === state.gen ? M : null;
    } catch (err) { console.warn('train model', err); return null; }
    finally { ticket.release(); }                              // (the live model is in the fleet's budget reporter now)
  })().then(M => { if (!M && gen === state.gen) state.p = null; return M; });   // (a failure isn't remembered: the next ask really tries again. The owner's iPhone, 2026-11-06: one refusal or dropped download left a train with no body)
  return state.p;
}
export const trainModel = () => state.v;
export function trainTris() { const M = state.v; return M ? { cab: M.cab.tris, middle: M.middle.tris, far: M.far.tris } : null; }

// ---------------------------------------------------------------- the materials
const BODY_VS_PARS = /* glsl */`
attribute float aKind;
attribute vec4 iDoor;
attribute vec4 iLit;
attribute vec4 iClip;
attribute vec3 iRun;
varying vec3 vRailW;
varying vec4 vLit;
varying vec4 vClip;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec3 vDoorS;
varying vec2 vRun;
`;
const BODY_VS_UV = A => /* glsl */`
{
  int k0 = int(aKind + 0.5);
  if (k0 == 60) {                                        // a destination sign: its row (past the first block, the second: tools/rail/train_shape.py R_LED2)
    if (iLit.w < ${(A.led.split || 999).toFixed(1)}) vMapUv.y += iLit.w * ${A.led.rowV.toFixed(6)};
    else { vMapUv.x += ${(A.led.dx || 0).toFixed(6)}; vMapUv.y += ${(A.led.dy || 0).toFixed(6)} + (iLit.w - ${(A.led.split || 999).toFixed(1)}) * ${A.led.rowV.toFixed(6)}; }
  }
  else if (k0 == 31 && abs(iLit.y) > 0.5) vMapUv.y += ${A.far.stripV.toFixed(6)};
}
`;
const BODY_VS_BEGIN = A => /* glsl */`
{
  int k = int(aKind + 0.5);
  vec3 p0 = transformed;
  float mask = mod(iDoor.z, 4.0);
  if (k >= 10 && k <= 13) {                              // a door leaf: out from the body (a plug door), then it slides, along the side
    int side = (k - 10) / 2, dir = (k - 10) - side * 2;
    float bit = side == 0 ? mod(mask, 2.0) : step(2.0, mask);
    float open = (p0.z > 0.0 ? iDoor.x : iDoor.y) * step(0.5, bit);
    float plug = clamp(open / 0.12, 0.0, 1.0);
    float slide = clamp((open - 0.10) / 0.90, 0.0, 1.0);
    transformed.x += (side == 0 ? 1.0 : -1.0) * 0.075 * plug * (2.0 - plug);
    transformed.z += (dir == 0 ? 1.0 : -1.0) * ${A.doorSlide.toFixed(4)} * slide;
  } else if (k == 20) {                                  // the pantograph: none on this car
    if (iDoor.z < 3.5) transformed = vec3(0.0, 3.9, 3.4);
  } else if (k == 30 && abs(iLit.y) > 0.5) {             // the far box's nose ring, on an end car: the cab's taper
    float y = transformed.y;
    float d = 0.9 * pow(clamp((y - 1.9) / 1.95, 0.0, 1.0), 1.2);
    transformed.x *= 0.82;
    transformed.y = y - d * 0.12;
    transformed.z -= d * 1.8;
  } else if (k >= 40 && k <= 47) {                       // a wheel turns
    float zc = (k >= 42 ? -1.0 : 1.0) * ${A.wheel.bogie.toFixed(3)} + (mod(float(k - 40), 2.0) < 0.5 ? 1.0 : -1.0) * ${A.wheel.axle.toFixed(3)};
    float c = cos(iRun.x), s = sin(iRun.x), py = transformed.y - ${A.wheel.y.toFixed(3)}, pz = transformed.z - zc;
    transformed.y = ${A.wheel.y.toFixed(3)} + c * py - s * pz;
    transformed.z = zc + s * py + c * pz;
  } else if ((k == 50 || k == 51) && iRun.y > 0.5) {                  // a vestibule, while the real inside is drawn here
    transformed = vec3(0.0, 2.0, p0.z);
  }
  vLit = iLit; vClip = iClip; vLocal = transformed; vDoorS = vec3(iDoor.w, mask, k == 31 ? 1.0 : k == 50 ? 2.0 : k == 60 ? 3.0 : 0.0); vRun = iRun.yz;
}
`;
const BODY_VS_WORLD = /* glsl */`
{
  vec4 rw = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    rw = instanceMatrix * rw;
  #endif
  vRailW = (modelMatrix * rw).xyz;
  #ifdef USE_INSTANCING
    mat3 ri = mat3(instanceMatrix);
    vec3 rel = cameraPosition - instanceMatrix[3].xyz;
    vCamL = vec3(dot(ri[0], rel), dot(ri[1], rel), dot(ri[2], rel) / max(0.0001, dot(ri[2], ri[2])));
  #else
    vCamL = cameraPosition;
  #endif
}
`;
const FS_PARS = /* glsl */`
varying vec3 vRailW;
varying vec4 vLit;
varying vec4 vClip;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec3 vDoorS;
varying vec2 vRun;
float railCls = 1.0;
bool railGlass = false;
`;
export const CUT_ROOF = 2.95;   // m over the rail top: the car's ceiling is at 3.05 (tools/rail/train_manifest.json window.ceiling)
const FS_DISCARD = /* glsl */`
  float railThroat = 1.0;
  if (vClip.w > 0.5) {
    float cv = vClip.x * vRailW.x + vClip.y * vRailW.z - vClip.z;
    if (cv > 0.0) discard;
    // (a modelled throat, w - 1 m deep: in from its mouth the car goes dark with the walls round it - src/rail/throat.js)
    if (vClip.w > 1.5) { float k = clamp(1.0 + cv / (vClip.w - 1.0), 0.0, 1.0); railThroat = mix(1.0, 0.06, smoothstep(0.0, 0.85, k)); }
  }
  if (vRun.x > 1.5 && vLocal.y > ${CUT_ROOF.toFixed(2)}) discard;   // (the chase view's car you're in: its roof off - src/rail/fleet.js cutMask)
  if (vLit.z < 0.999) { float hsh = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453); if (hsh > vLit.z) discard; }
`;
// the inside seen through a window: a ray from the eye through this fragment, in the car's own frame, to the far wall, the ceiling or the floor of the real inside's dimensions (a box), sampled
// from the renders of the real inside in the atlas; on its way the near row of seat tops and whoever is in them
const FS_INSIDE = A => { const W = A.window, a = W.atlas, tile = r => `vec4(${(r[0] / a).toFixed(5)}, ${(r[1] / a).toFixed(5)}, ${(r[2] / a).toFixed(5)}, ${(r[3] / a).toFixed(5)})`; return /* glsl */`
vec3 railInside(vec3 ro, vec3 rd, float night) {
  float hw = ${W.halfWidth.toFixed(3)}, fl = ${W.floor.toFixed(3)}, ce = ${W.ceiling.toFixed(3)}, pitch = ${W.pitch.toFixed(3)};
  float sx = rd.x > 0.0 ? 1.0 : -1.0;
  float tw = (sx * hw - ro.x) / (abs(rd.x) < 0.0001 ? 0.0001 * sx : rd.x);
  float ty = rd.y > 0.0 ? (ce - ro.y) / rd.y : (fl - ro.y) / min(rd.y, -0.0001);
  float t = min(tw, ty);
  vec3 h = ro + rd * t, col;
  if (tw < ty) {
    vec4 T = ${tile(W.wall)};
    vec2 uv = T.xy + vec2(fract(h.z / pitch) * 0.98 + 0.01, (ce - h.y) / (ce - fl) * 0.98 + 0.01) * T.zw;
    vec4 s = textureLod(map, uv, 1.0);
    col = s.rgb;
    if (s.a < 0.92) col = mix(vec3(0.62, 0.74, 0.9), vec3(0.015, 0.02, 0.03), night);   // (out of the far windows)
  } else if (rd.y > 0.0) {
    vec4 T = ${tile(W.ceil)};
    vec2 uv = T.xy + vec2(clamp(h.x / (2.0 * hw) + 0.5, 0.01, 0.99), fract(h.z / pitch) * 0.98 + 0.01) * T.zw;
    col = textureLod(map, uv, 1.0).rgb;
  } else {
    col = vec3(0.09, 0.09, 0.095);
    col = mix(col, vec3(0.3, 0.33, 0.14), smoothstep(0.012, 0.0, abs(abs(h.x) - 0.31)));
  }
  // the near row of seats: the tops of their tall backs, every 80 cm, some with somebody in them
  float xn = -sx * 0.62;
  float tn = (xn - ro.x) / (abs(rd.x) < 0.0001 ? 0.0001 * sx : rd.x);
  if (tn > 0.0) {
    vec3 n = ro + rd * tn;
    float row = floor(n.z / 0.8), fz = fract(n.z / 0.8) - 0.5, top = fl + 1.2 - abs(fz) * abs(fz) * 0.7;
    float seed = fract(sin(row * 12.9898 + floor(vRun.y * 64.0 + 0.5) * 7.233 + sx * 3.1) * 437.5453);
    if (abs(fz) < 0.28 && n.y < top) col = mix(vec3(0.5, 0.51, 0.52), vec3(0.03, 0.022, 0.04), smoothstep(0.0, 0.03, top - n.y) * step(abs(fz), 0.26));
    if (seed < 0.32) {
      float hd = length(vec2(fz * 0.8, n.y - (fl + 1.29)));
      if (hd < 0.105) col = mix(vec3(0.3, 0.2, 0.15), vec3(0.04, 0.03, 0.03), step(0.0, n.y - (fl + 1.31)) * step(fract(seed * 7.0), 0.7));
    }
  }
  return col;
}
`; };
// the light classes: emission added after the maps
const FS_GLOW = (lit, end) => /* glsl */`
  {
    float cls = railCls;
    vec3 glow = vec3(0.0);
    if (cls < 0.97) {
      if (cls > 0.895) {                                // windscreen glass (238): no light of its own
      } else if (cls > 0.795) {                         // a window (215): its paint is dark, so a lamp's blurred edge never reads as one
        if (railGlass) {
          if (vDoorS.z > 0.5 && vDoorS.z < 1.5) glow = vec3(1.0, 0.92, 0.78) * 0.55 * ${lit};     // (the far box)
          else {
            vec3 rd = normalize(vLocal - vCamL);
            glow = railInside(vLocal, rd, ${lit}) * mix(0.42, 0.95, ${lit});
          }
        }
      } else if (cls > 0.705) {                         // the lamps by the doors (190): only on the side the doors open
        float bit = vLocal.x > 0.0 ? mod(floor(vDoorS.y + 0.5), 2.0) : step(1.5, vDoorS.y);   // (a varying: never quite the whole number it was given)
        if (diffuseColor.g > diffuseColor.r) {           // a door button's ring: its own door's state, green or red
          float st = mod(floor((vDoorS.x + 0.5) / (vLocal.z > 0.0 ? 4.0 : 16.0)), 4.0);   // (+0.5: a varying is never quite the whole number it was given)
          // (no more than 1: the tone mapping washes anything brighter out to pink, and the sun on it would too, so the painted colour goes while it's lit)
          vec3 c = st > 1.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.55, 0.05);
          if (st > 0.5) diffuseColor.rgb = c * 0.03;
          glow = c * step(0.5, st) * step(0.5, bit) * (1.0 - 0.5 * ${lit});   // (at night the exposure goes up: this keeps it red, not orange)
        } else glow = diffuseColor.rgb * 1.6 * step(0.5, bit) * mod(floor(vDoorS.x + 0.5), 2.0);
      } else if (cls > 0.59) {                          // a sign (165)
        if (vDoorS.z > 2.5) glow = diffuseColor.rgb * 1.5;
      } else if (cls > 0.43) glow = ${end} > 0.5 ? vec3(1.15) : (${end} < -0.5 ? vec3(1.3, 0.04, 0.03) : vec3(0.0));   // the marker and lower lamps (130)
      else glow = ${end} > 0.5 ? vec3(1.7, 1.7, 1.6) : vec3(0.0);                                                       // the headlights (90)
    }
    if (vDoorS.z > 1.5) glow += diffuseColor.rgb * (0.3 + 0.7 * ${lit});   // (a vestibule through an open door: the car's own lights)
    totalEmissiveRadiance += glow;
  }
`;
function patchMap(sh) {
  sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n  #ifdef USE_MAP\n    railCls = sampledDiffuseColor.a;\n    railGlass = railCls > 0.795 && railCls < 0.895 && dot(sampledDiffuseColor.rgb, vec3(0.33)) < 0.14;\n  #endif\n  diffuseColor.a = 1.0;');
}
function bodyMaterial(map, anchors) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.42, metalness: 0.0, vertexColors: true });
  m.name = 'rail_ngr_body';
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + BODY_VS_PARS)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n' + BODY_VS_UV(anchors))
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + BODY_VS_BEGIN(anchors))
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + BODY_VS_WORLD);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FS_PARS)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + FS_DISCARD);
    patchMap(sh);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', FS_INSIDE(anchors) + '\nvoid main() {')
      // (glass: dark and glossy, the sky in it)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n  if (railGlass || (railCls > 0.895 && railCls < 0.97)) { roughnessFactor = 0.07; diffuseColor.rgb *= 0.3; }')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + FS_GLOW('vLit.x', 'vLit.y'))
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  gl_FragColor.rgb *= railThroat;');
  };
  m.customProgramCacheKey = () => 'rail-ngr-body-v3';
  return m;
}

// ---------------------------------------------------------------- the model from a parsed glTF scene
/** tests and tools: the model from a parsed scene (its meshes ngr_cab / ngr_middle / ngr_far) */
export function prepTrain(scene) {
  let a = null;
  scene.traverse(o => { if (!a && o.userData?.ngr) a = o.userData.ngr; });
  const anchors = typeof a === 'string' ? JSON.parse(a) : a;
  if (!anchors?.bogies) throw new Error('train: no anchors');
  const mesh = n => { let r = null; scene.traverse(o => { if (!r && o.isMesh && o.name.replace(/_\d+$/, '') === n) r = o; }); return r; };
  const parts = {}, maps = new Set();
  for (const key of ['cab', 'middle', 'far']) {
    const o = mesh('ngr_' + key);
    if (!o) throw new Error('train: mesh missing: ngr_' + key);
    const g = o.geometry;
    const kind = g.getAttribute('_kind') || g.getAttribute('aKind');
    if (kind) { g.deleteAttribute('_kind'); g.setAttribute('aKind', kind); }
    else g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1));
    if (!g.getAttribute('color')) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
    g.computeBoundingBox(); g.computeBoundingSphere();
    g.name = 'rail_ngr_' + key;
    const map = o.material?.map || null;
    if (map) maps.add(map);
    o.geometry = new THREE.BufferGeometry();                    // (the scene keeps nothing of ours)
    o.material?.dispose?.();
    parts[key] = { geometry: g, map, tris: (g.index ? g.index.count : g.attributes.position.count) / 3 };
  }
  const map = parts.cab.map || [...maps][0] || null;
  if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; }
  for (const t of maps) if (t !== map) t.dispose();
  const mats = { body: bodyMaterial(map, anchors) };
  const out = { anchors, mats, map };
  for (const key of ['cab', 'middle', 'far']) out[key] = { geometry: parts[key].geometry, material: mats.body, tris: parts[key].tris };
  return out;
}
function disposeModel(M) {
  for (const k of ['cab', 'middle', 'far']) M[k].geometry.dispose();
  M.mats.body.dispose(); M.map?.dispose();
}

// ---------------------------------------------------------------- warm-up
/** the renderer the programs are built with (D: at the loading step); builds them now if the model is here */
export function warmTrain(renderer, scene, camera) {
  R3 = renderer ? { renderer, scene, camera } : null;
  return state.v ? warmNow(state.v) : Promise.resolve();
}
async function warmNow(M) {
  if (!R3?.renderer?.compileAsync || M.warmed) return;
  const g = new THREE.Group(), geos = [];
  // (the fleet's exact program: an InstancedMesh with the per-instance attributes, receiving shadows)
  const geo = new THREE.BufferGeometry();
  for (const [k, v] of Object.entries(M.cab.geometry.attributes)) geo.setAttribute(k, v);
  geo.setIndex(M.cab.geometry.index);
  geo.setAttribute('iDoor', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
  geo.setAttribute('iLit', new THREE.InstancedBufferAttribute(new Float32Array([0, 1, 1, 0]), 4));
  geo.setAttribute('iClip', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
  geo.setAttribute('iRun', new THREE.InstancedBufferAttribute(new Float32Array(3), 3));
  geos.push(geo);
  const im = new THREE.InstancedMesh(geo, M.mats.body, 1); im.receiveShadow = true; im.frustumCulled = false; im.position.y = -500;
  g.add(im); g.updateMatrixWorld(true);
  try {
    await R3.renderer.compileAsync(g, R3.camera, R3.scene);
    if (M.map) R3.renderer.initTexture?.(M.map);
    M.warmed = true;
  } catch (err) { console.warn('train warm-up', err); }
  finally { im.dispose(); for (const x of geos) x.dispose(); }   // (the materials stay: their programs with them)
}

// ---------------------------------------------------------------- the lease (shared, freed 60 s after the last user)
function unloadTrain() {
  const M = state.v;
  state.v = null; state.p = null; state.gen++;
  if (M) disposeModel(M);
}
const cache = new SharedResourceCache({ maxEntries: 1, limitBytes: TRAIN_MB * MB, dispose: () => unloadTrain() });
let idleTimer = null;
const KEY = 'ngr';
/** a hold on the model: value resolves to it (or null); release() exactly once when done */
export function trainLease() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const lease = cache.acquire(KEY, () => ({ ngr: true }), TRAIN_MB * MB);
  const value = loadTrain();
  let live = true;
  return {
    value, model: () => (live ? state.v : null),
    release() {
      if (!live) return; live = false; lease.release();
      const e = cache.entries.get(KEY);
      if (e && e.refs === 0) {
        const free = () => { idleTimer = null; const x = cache.entries.get(KEY); if (x && x.refs === 0) cache.evict(x); };
        if (IDLE_MS <= 0) free(); else idleTimer = setTimeout(free, IDLE_MS);
      }
    },
  };
}
/** tests: leases held, the model loaded? */
export const trainLeaseStats = () => ({ ...cache.stats(), loaded: !!state.v, pending: !!state.p && !state.v, idle: !!idleTimer });
