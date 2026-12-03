// The inside of the city trains (2026-11-05): assets/train_inside.glb (+ .1k / .512: the three parts of tools/rail/train_inside.py, the surface atlas and the light baked in Cycles, the
// light on the second UVs carried in the emissive slot as src/greyblock.js reads it), loaded lazily through a bounded queue and a budget ticket, shared by a lease, freed a minute after
// the last user. Unlit: surface x baked light (cheap on a phone). createInsideView draws the cars that need it: the one you're in and its neighbours through the gangways, or the car at the
// open door you're standing by. One instanced draw a part in use (normally 1 or 2), +1 for the next-stop screens, +1 for the window glass on desktop.
//   const V = createInsideView({ scene, cars, phone, scope })
//   V.begin(); V.add(pose, k, lampOn); V.end()    one step: the cars to draw (pose from net.js poseCar)
//   V.text(line1, line2)                          the screens' words
//   V.want(on), V.group (.visible), V.roots(), V.stats, V.dispose()
import * as THREE from '../../vendor/three/three.module.js';
import { SharedResourceCache } from '../memory/cache.js';
import { BoundedTaskQueue } from '../memory/queue.js';
import { carPart, carTurned, screensOf } from './seating.js';

const HEADLESS = typeof window === 'undefined' || typeof document === 'undefined';
export const CUT_IN = 2.85;   // m over the rail top: a cut car's inside above this is left out (its ceiling is at 3.05: tools/rail/train_manifest.json)
export const INSIDE_URL = 'assets/train_inside.glb';
const MB = 1048576;
export const INSIDE_MB = 5;
const INSIDE_MB_LITE = 3;                // (a phone's tier: the two 512 px textures and the geometry, ~2 MB live, the decode's workspace; measured 2026-11-05)
let reserveMB = INSIDE_MB;
const LIGHT_K = 4;                       // tools/rail/bake_train.py LIGHT_K: the lightmap holds light / K
let IDLE_MS = 60000, SOURCE = null, BUDGET, R3 = null;
const state = { p: null, v: null, gen: 0 };
export function setInsideSource(fn) { SOURCE = fn || null; }
export function setInsideIdleMs(ms) { IDLE_MS = ms; }
export function setInsideBudget(b) { BUDGET = b; }
export function warmInside(renderer, scene, camera) { R3 = renderer ? { renderer, scene, camera } : null; }
const queue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 2, limitBytes: 12 * MB });
async function getBudget() { if (BUDGET !== undefined) return BUDGET; try { BUDGET = (await import('../budget.js')).budget; } catch { BUDGET = null; } return BUDGET; }
async function fetchScene() {
  if (SOURCE) return SOURCE();
  if (HEADLESS) return null;
  const { gltfLoader } = await import('../gltf.js');
  const g = await new Promise(res => gltfLoader().load(INSIDE_URL, res, undefined, () => res(null)));
  return g?.scene || null;
}

function insideMaterial(map, light) {
  const m = new THREE.MeshBasicMaterial({ map, lightMap: light, lightMapIntensity: LIGHT_K * Math.PI, toneMapped: true });
  m.name = 'rail_inside';
  if (light) light.channel = 1;
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float iLamp;\nvarying float vLamp;\nvarying float vInY;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLamp = iLamp; vInY = position.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLamp;\nvarying float vInY;')
      // (iLamp + 2: the chase view's car you're in - its ceiling off above CUT_IN, seen from over the roof: src/rail/index.js stepInterior)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n  if (vLamp > 1.5 && vInY > ${CUT_IN.toFixed(2)}) discard;`)
      // the alpha is "glows of itself": LED strips, the door lamps (which flash with the doors); the rest is surface x light
      .replace('#include <opaque_fragment>', `
      {
        float glowCls = 1.0;
        #ifdef USE_MAP
          glowCls = texture2D(map, vMapUv).a;
        #endif
        if (glowCls < 0.5) outgoingLight = diffuseColor.rgb * (diffuseColor.r > diffuseColor.b * 1.6 ? (0.08 + 1.5 * (vLamp > 1.5 ? vLamp - 2.0 : vLamp)) : 1.6);
      }
      #include <opaque_fragment>`)
      .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.a = 1.0;');
  };
  m.customProgramCacheKey = () => 'rail-inside-v2';
  return m;
}

function prepInside(scene) {
  const parts = {}; let map = null, light = null, src = null;
  scene.traverse(o => {
    if (!o.isMesh) return;
    const m = /ngr_inside_([ctm])/.exec(o.name); if (!m) return;
    const g = o.geometry;
    g.deleteAttribute('_kind'); g.deleteAttribute('normal');
    g.computeBoundingBox(); g.computeBoundingSphere(); g.name = 'rail_inside_' + m[1];
    parts[m[1]] = { geometry: g, tris: (g.index ? g.index.count : g.attributes.position.count) / 3 };
    src = o.material; o.geometry = new THREE.BufferGeometry();
  });
  if (!parts.c || !parts.t || !parts.m) throw new Error('train inside: a part is missing');
  map = src.map; light = src.emissiveMap;
  if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; }
  const mat = insideMaterial(map, light);
  src.dispose?.();
  return { parts, map, light, mat };
}
function disposeInside(M) { for (const p of Object.values(M.parts)) p.geometry.dispose(); M.mat.dispose(); M.map?.dispose(); M.light?.dispose(); }

async function warmNow(M) {
  if (!R3?.renderer?.compileAsync) return;
  const R = R3.renderer;
  try {
    R.initTexture?.(M.map); await new Promise(r => setTimeout(r, 30));
    R.initTexture?.(M.light); await new Promise(r => setTimeout(r, 30));
    const geo = new THREE.BufferGeometry();
    const src = M.parts.t.geometry;
    for (const [k, v] of Object.entries(src.attributes)) geo.setAttribute(k, v);
    geo.setIndex(src.index);
    geo.setAttribute('iLamp', new THREE.InstancedBufferAttribute(new Float32Array(1), 1));
    const im = new THREE.InstancedMesh(geo, M.mat, 1); im.frustumCulled = false; im.position.y = -500; im.updateMatrixWorld(true);
    await R.compileAsync(im, R3.camera, R3.scene);
    im.dispose(); geo.dispose();
    M.warmed = true;
  } catch (err) { console.warn('train inside warm-up', err); }
}
export function loadInside() {
  if (state.p) return state.p;
  const gen = ++state.gen;
  state.p = (async () => {
    const B = await getBudget();
    const ticket = B ? B.reserve('rail', reserveMB) : { release() {} };
    if (!ticket) return null;
    try {
      const scene = await queue.run(() => fetchScene(), { bytes: 8 * MB });
      if (!scene) return null;
      const M = prepInside(scene);
      if (gen !== state.gen) { disposeInside(M); return null; }
      state.v = M;
      await warmNow(M);
      return gen === state.gen ? M : null;
    } catch (err) { console.warn('train inside', err); return null; }
    finally { ticket.release(); }
  })().then(M => { if (!M && gen === state.gen) state.p = null; return M; });   // (a failure isn't remembered: the next ask really tries again)
  return state.p;
}
function unload() { const M = state.v; state.v = null; state.p = null; state.gen++; if (M) disposeInside(M); }
const cache = new SharedResourceCache({ maxEntries: 1, limitBytes: INSIDE_MB * MB, dispose: () => unload() });
let idleTimer = null;
export function insideLease() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const lease = cache.acquire('inside', () => ({ inside: true }), INSIDE_MB * MB);
  const value = loadInside();
  let live = true;
  return {
    value, model: () => (live ? state.v : null),
    release() {
      if (!live) return; live = false; lease.release();
      const e = cache.entries.get('inside');
      if (e && e.refs === 0) {
        const free = () => { idleTimer = null; const x = cache.entries.get('inside'); if (x && x.refs === 0) cache.evict(x); };
        if (IDLE_MS <= 0) free(); else idleTimer = setTimeout(free, IDLE_MS);
      }
    },
  };
}
export const insideLeaseStats = () => ({ ...cache.stats(), loaded: !!state.v, idle: !!idleTimer });

const CAP = 3;          // of each part: you, and through the gangways
export function createInsideView({ scene, cars, phone = false, lite = false, scope = null }) {
  reserveMB = lite ? INSIDE_MB_LITE : INSIDE_MB;
  const group = new THREE.Group(); group.name = 'rail_inside'; group.visible = false;
  scene?.add(group);
  let lease = null, M = null, wanted = false, disposed = false, meshes = null, pid = null, glass = null, drawn = 0, text1 = '', text2 = '', lampOff = 0;
  const stats = { loaded: false, drawn: 0, draws: 0 };
  function build() {
    meshes = {};
    for (const key of ['c', 't', 'm']) {
      const src = M.parts[key].geometry, geo = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(src.attributes)) geo.setAttribute(k, v);
      geo.setIndex(src.index);
      const lampA = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('iLamp', lampA);
      const im = new THREE.InstancedMesh(geo, M.mat, CAP);
      im.name = 'rail_inside_' + key; im.count = 0; im.visible = false; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.matrixAutoUpdate = false; im.updateMatrix();
      group.add(im);
      meshes[key] = { im, geo, n: 0, lampA };
    }
    stats.loaded = true;
  }
  function unbuild() {
    if (meshes) for (const m of Object.values(meshes)) { group.remove(m.im); m.im.dispose(); m.geo.dispose(); }
    meshes = null; stats.loaded = false;
  }
  // ---- the next-stop screens: one canvas, one instanced quad, every screen of the cars drawn
  const PID_CAP = 18, PID_SPEED = 0.05;   // (of the canvas's width a second)
  // The real one (photos, 2026-11-06): an amber dot-matrix sign in a black housing, hung above each end's gangway, the words going across. One line of a wide canvas, drawn when the words change; it
  // scrolls by the texture's offset, with no upload.
  const PID_WIN = 6;                    // the part of the canvas shown: this many times its height (the quad's shape)
  function makePid() {
    if (typeof document === 'undefined') return;
    const cv = document.createElement('canvas'); cv.width = phone ? 768 : 2048; cv.height = phone ? 24 : 64;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter; tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.set(PID_WIN * cv.height / cv.width, 1);
    const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
    const geo = new THREE.PlaneGeometry(0.96, 0.16);
    const im = new THREE.InstancedMesh(geo, mat, PID_CAP); im.name = 'rail_pid'; im.count = 0; im.frustumCulled = false; im.matrixAutoUpdate = false; im.updateMatrix(); im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(im);
    pid = { cv, ctx: cv.getContext('2d'), tex, mat, geo, im, ready: false, loop: 1, moves: false };
    drawPid();
    // (its program too, off the frame: a first use in a frame waited on the driver, 14 s once on a busy machine; the screens show when it's done)
    const P = pid, R = R3?.renderer;
    if (R?.compileAsync) { im.count = 1; R.compileAsync(im, R3.camera, R3.scene).then(() => { P.ready = true; }, () => { P.ready = true; }).finally(() => { im.count = 0; }); } else P.ready = true;
  }
  function disposePid() { if (!pid) return; group.remove(pid.im); pid.im.dispose(); pid.tex.dispose(); pid.mat.dispose(); pid.geo.dispose(); pid = null; }
  function drawPid() {
    if (!pid) return;
    const c = pid.ctx, W = pid.cv.width, H = pid.cv.height, win = PID_WIN * H, words = text1 + (text2 ? '   ' + text2 : '');
    c.fillStyle = '#050403'; c.fillRect(0, 0, W, H);
    c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = '#ff9a24';
    c.font = `bold ${Math.round(H * 0.74)}px Arial, sans-serif`;
    const tw = Math.min(c.measureText(words).width, W - win - H), loop = tw + H * 2;
    pid.moves = tw > win - H * 0.5;
    if (pid.moves) { c.fillText(words, 0, H * 0.54, tw); c.fillText(words, loop, H * 0.54, tw); pid.loop = loop / W; }
    else { c.fillText(words, (win - tw) / 2, H * 0.54, tw); pid.loop = 1; pid.tex.offset.x = 0; }
    // (the dots of the matrix)
    const step = phone ? 2 : 4; c.fillStyle = 'rgba(5, 4, 3, 0.62)';
    for (let x = 0; x < W; x += step) c.fillRect(x, 0, Math.max(1, step >> 1), H);
    for (let y = 0; y < H; y += step) c.fillRect(0, y, W, Math.max(1, step >> 1));
    pid.tex.needsUpdate = true;
  }
  let cool = 0;                         // (steps before asking again after a refused load: the budget says no, the train goes on with its vestibules)
  function want(on) {
    wanted = !!on;
    if (!wanted && lease) { drop(); return; }
    if (cool > 0) cool--;
    if (wanted && !lease && !disposed && cool <= 0) {
      const L = lease = insideLease();
      L.value.then(model => {
        if (disposed || lease !== L) return;
        if (!model) { L.release(); lease = null; cool = 150; return; }
        M = model; build();
      });
    }
  }
  function drop() { unbuild(); M = null; if (lease) { lease.release(); lease = null; } }
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
  const _m2 = new THREE.Matrix4(), _l = new THREE.Vector3(), _ql = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
  let pidN = 0;
  function begin() {
    if (pid?.moves) pid.tex.offset.x = (performance.now() * 0.001 * PID_SPEED) % pid.loop;
    drawn = 0; pidN = 0; if (meshes) for (const m of Object.values(meshes)) m.n = 0;
  }
  /** a car to draw: its pose (net.js poseCar, the middle of its bogies, rail top), its index, the door lamp on / off */
  function add(pose, k, lamp = 0, screens = true, cut = false) {
    if (!meshes) return false;
    const m = meshes[carPart(k, cars)]; if (m.n >= CAP) return false;
    const turned = carTurned(k, cars);
    // (poseCar's yaw and pitch: as src/rail/fleet.js put()) a turned part: round by half a turn, so the nose-up tilt keeps its sense in the world
    _e.set(turned ? pose.pitch : -pose.pitch, pose.yaw + (turned ? Math.PI : 0), 0, 'YXZ'); _q.setFromEuler(_e);
    _m.compose(_p.set(pose.x, pose.y, pose.z), _q, _s);
    m.im.setMatrixAt(m.n, _m); m.lampA.array[m.n] = lamp + (cut ? 2 : 0); m.n++;
    drawn++;
    if (pid?.ready && screens) for (const s of screensOf(k, cars)) {
      if (pidN >= PID_CAP) break;
      _ql.setFromAxisAngle(_up, s.nz > 0 ? 0 : Math.PI);
      _m2.compose(_l.set(s.x, s.y, s.z), _ql, _s).premultiply(_m);
      pid.im.setMatrixAt(pidN++, _m2);
    }
    return true;
  }
  function end() {
    if (!meshes) { group.visible = false; stats.drawn = 0; if (pid?.ready) { pid.im.count = 0; pid.im.visible = false; } return; }
    let draws = 0;
    for (const m of Object.values(meshes)) {
      m.im.count = m.n; m.im.visible = m.n > 0;
      if (m.n) { m.im.instanceMatrix.needsUpdate = true; m.lampA.needsUpdate = true; draws++; }
    }
    if (pid?.ready) { pid.im.count = pidN; pid.im.visible = pidN > 0; if (pidN) { pid.im.instanceMatrix.needsUpdate = true; draws++; } }
    group.visible = drawn > 0;
    stats.drawn = drawn; stats.draws = draws;
  }
  function text(a, b) { if (a === text1 && b === text2) return; text1 = a; text2 = b; drawPid(); }
  makePid();                            // (now, long before anyone boards: its one small program is built off any frame that matters)
  function dispose() { if (disposed) return; disposed = true; drop(); disposePid(); scene?.remove(group); }
  scope?.defer?.(dispose);
  return {
    group, stats, begin, add, end, text, want, dispose,
    roots: () => (meshes ? [...Object.values(meshes).map(m => m.im), ...(pid ? [pid.im] : [])] : []),
    get ready() { return !!meshes; },
    get visible() { return group.visible; },
  };
}
