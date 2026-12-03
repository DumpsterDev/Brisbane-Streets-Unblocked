// Loads the Blender-built assets (assets/*.glb) and turns them into cheap-to-draw game objects.
// Everything degrades gracefully: if a file is missing the game keeps its procedural fallbacks.
import * as THREE from '../vendor/three/three.module.js';
import { gltfLoader } from './gltf.js';
import { loadKTX2For } from './ktx2.js';
import { LITE, TOUCH } from './device.js';
import { phoneTextures, gpuOnly, cpuGeometry } from './phonemem.js';   // (phones: smaller textures; iPhones: model vertices on the GPU only)
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import * as SkeletonUtils from '../vendor/addons/utils/SkeletonUtils.js';
import { prepProps } from './propinst.js';
import { foldFingers, finishFingers } from './fingers.js';
import { prepBusSigns, attachBusSigns, setBusDisplay, busDisplayOf, busSignStats, releaseBusSigns } from './bus-signs.js';
import { busDisplay } from './bus-routes.js';
// Each bus's route display and fleet number (src/bus-signs.js): traffic buses show the route src/bus-routes.js gives them
export { setBusDisplay, busDisplayOf, busSignStats };
if (!busDisplay.hook) busDisplay.hook = setBusDisplay;
import { VEHICLE_TYPES, resolveVehicle, catalogModels, modelKey, sourceKind, sourceNames, pickModel } from './vehicle-catalog.js';
import { convexHull, fitOutline } from './vehicle-contact.js';

// fleet: game vehicle type -> the catalogue entry in use (src/vehicle-catalog.js resolveVehicle); carVariants: the
// Sketchfab models of the types drawn with them (kept for older callers). lateLoad: resolves once the rare vehicles
// (catalogue `lazy`) have loaded after the start, and A.fleet has been updated.
export const A = { human: null, vehicles: null, cityhall: null, props: null, scania: null, realCars: {}, carVariants: {}, fleet: {}, lateLoad: null };
const BAKED = new Set(), REFERENCE = new Set();   // loaded vehicles.glb nodes / photo-reference builds (both live in A.vehicles)

// Shared vs owned GPU resources (src/people.js Human.dispose): every cache people are drawn with (the loaded rig's
// geometries / materials / textures, the body shapes, hair styles and colours, accessory colours, garment geometries,
// the print atlas, the photo skins, the SERT kit) is registered here as it is made, and a disposal never touches
// anything in it - only what one person made for themselves (their body / cloth material, their skeletons' bone
// textures, their mixer).
const SHARED = new WeakSet();
/** mark materials / geometries / textures (or arrays of them) as shared; a material's textures with it -> the first */
export function markShared(...xs) {
  for (const x of xs) {
    if (!x) continue;
    if (Array.isArray(x)) { markShared(...x); continue; }
    SHARED.add(x);
    if (x.isMaterial) for (const k in x) { const t = x[k]; if (t && t.isTexture) SHARED.add(t); }
  }
  return xs[0];
}
export const isShared = x => !!x && SHARED.has(x);
/** every geometry, material and texture under root, as shared */
export function markTreeShared(root) {
  root?.traverse(o => { if (o.geometry) SHARED.add(o.geometry); for (const m of [].concat(o.material || [])) markShared(m); });
  return root;
}

// Real car models (Sketchfab, see assets/cars/CREDITS.md) are converted by tools/import_cars.py into
// assets/cars/<name>.glb: one atlas-textured body, 4 wheels and glass each. src/vehicle-catalog.js says which game
// vehicle type is drawn with which model, and what it falls back to.
//
// Every download starts at once (they used to wait for each other in four rounds); the files are still processed
// in the same order. Two groups are not waited for: the rare vehicles (catalogue `lazy`: the SERT BearCat) load after
// the start, and the photo-reference QPS builds load only if a police car has to fall back to them.
// loadAssets({ all: true }) (the review tools) waits for everything.
export async function loadAssets(opts = {}) {
  const loader = gltfLoader();
  // Limit simultaneous GLB decoding; shrink each result before retaining the fleet.
  let active = 0;
  const pending = [], limit = (LITE || TOUCH) ? 2 : 6;
  const pump = () => {
    while (active < limit && pending.length) {
      const { url, resolve } = pending.shift(); active++;
      const finish = g => {
        try { if (g && (LITE || TOUCH)) phoneTextures([g.scene], { maxImage: LITE ? 512 : 1024, maxCanvas: LITE ? 512 : 1024, budgetMs: Infinity }); }
        finally { active--; resolve(g); pump(); }
      };
      loader.load(url, finish, undefined, () => finish(null));
    }
  };
  const get = url => new Promise(resolve => { pending.push({ url, resolve }); pump(); });
  const getAll = (dir, names) => Promise.all(names.map(n => get(`assets/${dir}/${n}.glb`)));
  // (every device gets every real model. On an iPhone their vertex copies don't stay in JS once the GPU has them:
  //  CAR_GPU_ONLY below; until 2026-10-08 an iPhone was limited to six models to save those copies)
  const carNames = catalogModels('cars', false), lateNames = catalogModels('cars', true).filter(n => !carNames.includes(n));
  const refNames = catalogModels('reference');
  // ?human=v2 loads the sculpted people under review (tools/make_human.py --v2 -> assets/human_v2.glb)
  const humanChoice = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('human') : null;
  // (?human=v2a .. v2d: the four sculpted samples, tools/make_human.py --v2 --style A..D;
  //  ?human=mhA .. mhD: the MakeHuman photo-textured people, tools/make_human.py --mh A..D)
  const humanUrl = humanChoice === 'legacy' ? 'assets/human_legacy.glb' : humanChoice === 'light' ? 'assets/human_light.glb' : /^(v2[a-d]?|mh[A-D]?)$/.test(humanChoice || '') ? `assets/human_${humanChoice}.glb` : 'assets/human.glb';
  const coreP = Promise.all([get(humanUrl), get('assets/vehicles.glb'), get('assets/cityhall.glb'), get('assets/props.glb')]);
  const scaniaP = get('assets/scania_bus.glb').then(async g => g && { g, doors: await fetch('assets/scania_doors.json').then(r => r.json()).catch(() => ({})),
    signs: await fetch('assets/bus_signs.json').then(r => r.json()).catch(() => null) });   // (route displays: src/bus-signs.js)
  const carsP = getAll('cars', carNames);
  const refP = opts.all ? getAll('qps-reference', refNames) : null, lateP = opts.all ? getAll('cars', lateNames) : null;
  const [human, vehicles, cityhall, props] = await coreP;
  if (props) A.props = prepProps(props);
  // BusLab's textured Scania L94UB (Brisbane bus) with animated door leaves
  const sc = await scaniaP, scania = sc && sc.g;
  if (scania) {
    const doors = sc.doors;
    // Same two-pass setup BusLab uses: opaque panels (alpha-tested) + a separate see-through glass pass.
    const glassPairs = [];
    scania.scene.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const glassMats = mats.map(m => {
        const g = m.clone();
        Object.assign(g, { transparent: true, depthWrite: false, alphaTest: 0, side: THREE.DoubleSide, forceSinglePass: true });
        g.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', '#include <alphatest_fragment>' + String.fromCharCode(10) + 'if (diffuseColor.a > 0.95) discard;'); };
        g.customProgramCacheKey = () => 'scania-glass';
        return g;
      });
      for (const m of mats) { Object.assign(m, { side: THREE.DoubleSide, depthWrite: true, alphaTest: 0.95, transparent: false }); if (m.map) m.map.anisotropy = 8; m.needsUpdate = true; }
      const glass = new THREE.Mesh(o.geometry, Array.isArray(o.material) ? glassMats : glassMats[0]);
      glass.name = o.name + '_glass'; glass.castShadow = false;
      glassPairs.push([o, glass]);
    });
    for (const [parent, glass] of glassPairs) parent.add(glass);
    const box = new THREE.Box3().setFromObject(scania.scene);
    A.scania = { scene: scania.scene, doors, box };
    scaniaWheels();   // (now, at the loading screen: its four wheels split out to turn - see below)
    prepBusSigns(sc.signs);
  }
  if (cityhall) {
    cityhall.scene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    A.cityhall = cityhall.scene;
  }
  if (human) A.human = prepHuman(human);
  if (A.human && bodySkinMap(A.human.scene.getObjectByName('BodyMerged'))) await loadPeopleSkins();
  if (vehicles) { A.vehicles = prepVehicles(vehicles); for (const n of Object.keys(A.vehicles)) BAKED.add(n); }
  if (refP) addReference(await refP);
  // real traffic cars (any that fail to load fall back as src/vehicle-catalog.js says)
  addCars(carNames, await carsP);
  await glowReady();
  resolveFleet();
  const fallback = refP ? [] : wantedReferences();   // e.g. assets/cars/qps_camry.glb failed: police uses the reference build
  if (fallback.length) { addReference(await getAll('qps-reference', fallback)); resolveFleet(); }
  A.lateLoad = (lateP || getAll('cars', lateNames)).then(async models => { addCars(lateNames, models); await glowReady(); resolveFleet(); return A; });
  if (opts.all) await A.lateLoad;
  return A;
}
function addCars(names, models) {
  names.forEach((n, i) => { try { const t = models[i] && prepRealCar(models[i], n); if (t) A.realCars[n] = t; } catch (e) { console.warn('car model', n, e); } });
}
// A KTX2 glow map has no pixels the page can read back, and src/vehicle-lights.js finds a car's lamps from them: the
// model carries a 256 px PNG copy (extras.glowPreview, tools/compress_models.mjs), decoded here into
// texture.userData.glowImage. Data URLs decode in a few ms; loadAssets waits for them (glowReady) all the same.
const _glowPending = [];
function glowPreview(tex) {
  const src = tex?.userData?.glowPreview;
  if (!src || tex.userData.glowImage || typeof Image === 'undefined') return;
  _glowPending.push(new Promise(res => {
    const img = new Image();
    img.onload = () => { tex.userData.glowImage = img; res(); };
    img.onerror = () => res();
    img.src = src;
  }));
  delete tex.userData.glowPreview;   // (the string is not needed again; texture clones copy userData)
}
const glowReady = () => Promise.all(_glowPending.splice(0));
function addReference(models) {
  for (const model of models) if (model) { const T = prepVehicles(model); Object.assign(A.vehicles ||= {}, T); for (const n of Object.keys(T)) REFERENCE.add(n); }
}
function haveModel(kind, name) {
  return kind === 'cars' ? !!A.realCars[name] : kind === 'reference' ? REFERENCE.has(name) : kind === 'scania' ? !!A.scania : BAKED.has(name);
}
function resolveFleet() {
  const fleet = {}, variants = {};
  for (const type of Object.keys(VEHICLE_TYPES)) {
    const f = resolveVehicle(type, haveModel);
    if (!f) continue;
    fleet[type] = f;
    if (f.kind === 'cars') variants[type] = f.models;
  }
  A.fleet = fleet; A.carVariants = variants;
}
// Photo-reference builds a fleet type needs because every source ahead of them failed to load.
function wantedReferences() {
  const want = new Set();
  for (const spec of Object.values(VEHICLE_TYPES)) {
    if (spec.reference) continue;   // the named builds themselves: review tools only
    for (const s of spec.sources) {
      if (sourceNames(s).some(n => haveModel(sourceKind(s), n))) break;
      if (s.reference) { want.add(s.reference); break; }
    }
  }
  return [...want];
}
/** The catalogue entry a type is drawn with now (null: no model loaded, vehicles.js draws its procedural stand-in). */
export function vehicleInfo(type) {
  return A.fleet[type] || (VEHICLE_TYPES[type] ? null : resolveVehicle(type, haveModel));
}
export const hasVehicle = type => !!vehicleInfo(type);

// ------------------------------------------------------------------ real cars
// Texture budget (stage 8): each car model carries three 2048 atlases (colour + paint mask, glow, roughness / metal),
// ~64 MB of GPU memory a model with mipmaps. The colour atlas stays 2048 (plates and badges are read up close); the glow
// and roughness / metal ones drop to 1024, where nobody can tell: half the memory a model (~420 MB over the 13). The
// copy keeps straight alpha (premultiplyAlpha 'none'), and the old upload is disposed first (three.js allocates
// immutable storage, so a new size needs a new texture). ?fullcartex keeps them full size (to compare).
export const CAR_TEX = Object.freeze({ glow: 1024, orm: 1024 });
const fullCarTex = typeof location !== 'undefined' && new URLSearchParams(location.search).has('fullcartex');
function shrinkTexture(tex, max, force = false) {
  const img = tex?.image;
  if ((fullCarTex && !force) || !img || typeof createImageBitmap !== 'function' || tex.__shrunk) return null;
  if (tex.isCompressedTexture) return null;   // (KTX2: already at the budget size, tools/compress_models.mjs; no pixels to redraw)
  const w = img.width, h = img.height;
  if (!(w > max || h > max)) return;
  tex.__shrunk = true;
  const k = max / Math.max(w, h);
  return createImageBitmap(img, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: 'high', premultiplyAlpha: 'none' })
    .then(bmp => { tex.dispose(); tex.image = bmp; tex.needsUpdate = true; img.close?.(); })
    .catch(err => { tex.__shrunk = false; console.warn('car texture', err); });
}
/** (tests: a page opened with ?fullcartex applies the budget now, to compare the same car before and after) */
export function applyCarTextureBudget() {
  return Promise.all(Object.values(A.realCars || {}).flatMap(t => [shrinkTexture(t.emissiveMap, CAR_TEX.glow, true), shrinkTexture(t.orm, CAR_TEX.orm, true)]));
}
function prepRealCar(gltf, n) {
  const root = gltf.scene.getObjectByName('car_' + n) || gltf.scene.children[0];
  if (!root) return null;
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const t = { name: n, body: null, glass: null, wheels: [], beacons: [], map: null, emissiveMap: null, far: null };
  root.traverse(o => {
    if (!o.isMesh) return;
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    if (/beacon/i.test(o.name)) {   // light-bar / flasher shells: the game flashes them red and blue
      const g = o.geometry.clone().applyMatrix4(m);
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      t.beacons.push({ geometry: g, red: /red/i.test(o.name) });
    } else if (/^opt_/.test(o.name)) {   // optional ute fit-outs (tools/import_cars.py make_fitouts): UTE_FITOUTS
      (t.opts ||= {})[o.name.slice(4)] = o.geometry.clone().applyMatrix4(m);
    } else if (/^wheel_/.test(o.name)) {
      const geometry = o.geometry.clone();
      geometry.computeBoundingBox();
      const center = new THREE.Vector3().setFromMatrixPosition(m);
      const radius = (geometry.boundingBox.max.y - geometry.boundingBox.min.y) / 2;
      t.wheels.push({ name: o.name, geometry, center, radius, front: /_f[lr]$/.test(o.name) });
    } else if (/_lod1$/.test(o.name)) {
      const g = o.geometry.clone().applyMatrix4(m);
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      t.lod1 = g;
    } else if (/_glass$/.test(o.name)) {
      const g = o.geometry.clone().applyMatrix4(m);
      for (const k of ['uv', 'color', 'tangent']) if (g.attributes[k]) g.deleteAttribute(k);
      t.glass = g;
    } else {
      t.body = o.geometry.clone().applyMatrix4(m);
      t.map = o.material.map || null; t.emissiveMap = o.material.emissiveMap || null;
      t.orm = o.material.roughnessMap || o.material.metalnessMap || null;   // G roughness, B metalness
      if (t.map) { t.map.anisotropy = 8; t.map.colorSpace = THREE.SRGBColorSpace; }
      if (t.emissiveMap) t.emissiveMap.colorSpace = THREE.SRGBColorSpace;
      glowPreview(t.emissiveMap);
      shrinkTexture(t.emissiveMap, CAR_TEX.glow); shrinkTexture(t.orm, CAR_TEX.orm);
    }
  });
  if (!t.body || !t.map) return null;
  // (aScuff: every geometry drawn with the car material carries it - 0 = clean paint; src/vehicle-damage.js dent()
  //  raises it round a dent on that car's own copy of the body: scuffed paint, no extra draw)
  scuffAttr(t.body); for (const w of t.wheels) scuffAttr(w.geometry); for (const k in t.opts || {}) scuffAttr(t.opts[k]);
  // distant LOD: body + wheels as one geometry (same atlas material)
  const keep = g => { const c = g.clone(); for (const k of Object.keys(c.attributes)) if (!['position', 'normal', 'uv'].includes(k)) c.deleteAttribute(k); return c.index ? c.toNonIndexed() : c; };
  if (t.lod1) t.far = t.lod1;   // ~3.5k-triangle version baked by tools/import_cars.py
  else try { t.far = mergeGeometries([keep(t.body), ...t.wheels.map(w => keep(w.geometry).translate(w.center.x, w.center.y, w.center.z))]); } catch { t.far = null; }
  if (t.far) scuffAttr(t.far);
  const box = new THREE.Box3().setFromBufferAttribute(t.body.attributes.position), size = box.getSize(new THREE.Vector3());
  if (t.glass) glassOutward(t.glass, box.min.y + size.y * 0.55);   // (f0005: the Model Y's windscreen faced inward - culled, so you saw in)
  // Collision box = this model's real body: its bumper-to-bumper length, and its widest point below 55 % of its height
  // (the mirrors sit higher). The importer's figures (published length, bounding width - 0.18) were up to 0.26 m wider
  // than the body (HiAce) and 0.19 m shorter than the mesh (Ranger), so cars stopped short or sank into each other.
  const P = t.body.attributes.position, yCut = box.min.y + size.y * 0.55;
  let hw = 0; for (let i = 0; i < P.count; i++) if (P.getY(i) < yCut) { const ax = Math.abs(P.getX(i)); if (ax > hw) hw = ax; }
  t.len = size.z || root.userData.collisionLength;
  t.wid = hw > 0.5 ? hw * 2 : root.userData.collisionWidth || size.x;
  t.height = size.y;
  t.kind = root.userData.kind || '';
  if (CAR_GPU_ONLY) for (const g of [t.body, t.glass, t.far, ...t.wheels.map(w => w.geometry), ...Object.values(t.opts || {})]) gpuOnly(g);   // (not the beacons: merged per police car)
  return t;
}
// iPhones (LITE): a vehicle model's vertices live on the GPU only once uploaded (src/phonemem.js gpuOnly); the dents, the
// lamp finder and the outline read them back when they need them (cpuGeometry). ?keepgeo keeps them, to compare.
const CAR_GPU_ONLY = LITE && !(typeof location !== 'undefined' && /[?&]keepgeo\b/.test(location.search || ''));
// The glass is drawn one-sided (glassMat), so every pane must face out of the car. Some imports have panes wound the
// wrong way (the Model Y's whole windscreen faced in: from outside it was culled and you looked straight into the
// cabin, f0005). Each triangle facing in - towards a point on the car's centre line at mid-cabin height, level with it
// along the car (kept 0.9 m inside the glass's ends) - is turned round: winding and vertex normals.
const _ga = new THREE.Vector3(), _gb = new THREE.Vector3(), _gc = new THREE.Vector3(), _gn = new THREE.Vector3(), _go = new THREE.Vector3();
export function glassOutward(g, yRef) {
  if (!g?.attributes?.position) return 0;
  if (g.index) { const ng = g.toNonIndexed(); for (const k of Object.keys(g.attributes)) g.deleteAttribute(k); for (const k of Object.keys(ng.attributes)) g.setAttribute(k, ng.attributes[k]); g.setIndex(null); }
  const P = g.attributes.position, N = g.attributes.normal, n = P.count / 3;
  g.computeBoundingBox();
  const z0 = g.boundingBox.min.z + 0.9, z1 = Math.max(z0, g.boundingBox.max.z - 0.9);
  let flipped = 0;
  for (let t = 0; t < n; t++) {
    const i = t * 3;
    _ga.fromBufferAttribute(P, i); _gb.fromBufferAttribute(P, i + 1); _gc.fromBufferAttribute(P, i + 2);
    _gn.subVectors(_gb, _ga).cross(_go.subVectors(_gc, _ga));
    if (_gn.lengthSq() < 1e-12) continue;
    const cx = (_ga.x + _gb.x + _gc.x) / 3, cy = (_ga.y + _gb.y + _gc.y) / 3, cz = (_ga.z + _gb.z + _gc.z) / 3;
    _go.set(cx, cy - yRef, cz - Math.min(z1, Math.max(z0, cz)));
    if (_gn.dot(_go) >= 0) continue;
    // swap the 2nd and 3rd vertices (every attribute), then point the normals out
    for (const k of Object.keys(g.attributes)) {
      const a = g.attributes[k], s = a.itemSize;
      for (let c = 0; c < s; c++) { const v = a.array[(i + 1) * s + c]; a.array[(i + 1) * s + c] = a.array[(i + 2) * s + c]; a.array[(i + 2) * s + c] = v; }
    }
    if (N) for (let v = i; v < i + 3; v++) N.setXYZ(v, -N.getX(v), -N.getY(v), -N.getZ(v));
    flipped++;
  }
  if (flipped) { P.needsUpdate = true; if (N) N.needsUpdate = true; }
  g.userData.glassFlipped = flipped;
  return flipped;
}
/** a zeroed per-vertex scuff level (aScuff) on a car geometry that has none */
export function scuffAttr(g) {
  if (g?.attributes?.position && !g.attributes.aScuff) g.setAttribute('aScuff', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1));
  return g;
}
// One material per (model, paint colour): the atlas alpha is the body-paint mask, so the traffic colour goes on the
// paint only (with a clearcoat); badges, lights, grilles, tyres and trim keep their baked colours.
const realMatCache = new Map();
export const realCarMats = new Set();
let carLightLevel = 0.3;
// Per-vehicle lamps (src/vehicle-lights.js, src/vehicle-light-state.js): the glow map is split by where a texel sits on
// the car (its frame: +Z front, +X left) - front left / front right (headlights), rear left / rear right (tail and brake
// lights) - and scaled per quadrant; anything above 80 % of the car's height (a taxi's roof sign) has its own level.
// lamps = one digit per quadrant FL FR RL RR: front 0 off, 1 on 'auto' (running lights by day, dipped at night),
// 2 on whatever the time; rear 0 off, 1 tail lights 'auto' (after dark), 2 brake. Each state is its own material
// (same program, so no new shader): '1111' is the default every car starts with.
function lampLevels(lamps, out) {
  const dark = Math.min(1, Math.max(0, (carLightLevel - 0.3) / 1.9));
  const f = d => (d === '0' ? 0 : d === '2' ? 0.3 + Math.max(dark, 0.6) * 1.9 : 0.3 + dark * 1.9);
  const r = d => (d === '0' ? 0 : d === '2' ? 2.0 + dark * 0.4 : 0.1 + dark * 1.5);
  return out.set(f(lamps[0]), f(lamps[1]), r(lamps[2]), r(lamps[3]));
}
function realCarMaterial(t, color, lamps = '1111') {
  const key = t.name + ':' + color + (lamps === '1111' ? '' : ':' + lamps);
  let m = realMatCache.get(key);
  if (m) return m;
  m = new THREE.MeshPhysicalMaterial({
    map: t.map, emissiveMap: t.emissiveMap, emissive: t.emissiveMap ? 0xffffff : 0x000000, emissiveIntensity: 1,
    roughnessMap: t.orm, metalnessMap: t.orm, roughness: t.orm ? 1 : 0.6, metalness: t.orm ? 1 : 0.0,
    clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide,
  });
  const paint = { value: new THREE.Color(color) };
  const uLamp = { value: lampLevels(lamps, new THREE.Vector4()) }, uLampTop = { value: (t.height || 1.5) * 0.8 }, uLampSign = { value: 0.4 };
  m.userData.lamps = lamps; m.userData.uLamp = uLamp; m.userData.uLampSign = uLampSign; m.userData.uPaint = paint;   // (uPaint: src/farcars.js reads it per far car)
  m.onBeforeCompile = sh => carShader(sh, { uPaint: paint, uLamp, uLampTop, uLampSign }, false);
  m.customProgramCacheKey = () => 'realcar-v6';
  realMatCache.set(key, m); realCarMats.add(m);
  return m;
}
// A Sketchfab car's body shader: the paint mask, lamps by quadrant, dents' scuffs. inst = the far cars' instanced draw
// (src/farcars.js, farCarMaterial): the same maths with the paint, the roof-sign level and the lamp levels per instance
// (iPaint, iLamp) instead of the material's uniforms, and the window glass merged in, marked per vertex (aGlass: the
// shared glass material's look - glassMat - instead of the atlas). No scuffs there: a dented car keeps its own body.
function carShader(sh, U, inst) {
  Object.assign(sh.uniforms, U);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vLampP;\nvarying float vScuff;' + (inst
      ? '\nattribute vec4 iPaint;\nattribute vec4 iLamp;\nattribute float aGlass;\nvarying vec4 vPaintI;\nvarying vec4 vLampI;\nvarying float vGlass;' : '\nattribute float aScuff;'))
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLampP = position;' + (inst ? ' vScuff = 0.0; vPaintI = iPaint; vLampI = iLamp; vGlass = aGlass;' : ' vScuff = aScuff;'));
  const G = (s, t = '') => inst ? s : t;   // (an instanced-only line)
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform float uLampTop;\nvarying vec3 vLampP;\nvarying float vScuff;' + (inst
      ? '\nuniform vec3 uGlass;\nvarying vec4 vPaintI;\nvarying vec4 vLampI;\nvarying float vGlass;\n#define uPaint vPaintI.rgb\n#define uLamp vLampI\n#define uLampSign vPaintI.a'
      : '\nuniform vec3 uPaint;\nuniform vec4 uLamp;\nuniform float uLampSign;'))
    .replace('#include <map_fragment>', '#include <map_fragment>\n float paintMask = 0.0;\n#ifdef USE_MAP\n paintMask = clamp((sampledDiffuseColor.a - 0.5) * 2.0, 0.0, 1.0);  // (atlas mask stored 128-255: Safari keeps the colour, tools/compress_models.mjs)\n diffuseColor.rgb = mix(sampledDiffuseColor.rgb, uPaint * sampledDiffuseColor.rgb, paintMask);\n diffuseColor.a = 1.0;\n#endif\n if (!gl_FrontFacing) { diffuseColor.rgb *= 0.08; paintMask = 0.0; }'
      + G('\n if (vGlass > 0.5) { diffuseColor.rgb = uGlass; paintMask = 0.0; }')
      // scuffed paint round a dent (aScuff, src/vehicle-damage.js): dulled, a little primer showing, fine scratches
      + '\n float scuff = clamp(vScuff, 0.0, 1.0) * paintMask;\n if (scuff > 0.001) {\n'
      + '  vec2 sq = vec2(dot(vLampP.xz, vec2(0.6, 0.8)) * 4.0 + vLampP.y * 1.5, vLampP.y * 70.0 + dot(vLampP.xz, vec2(0.8, -0.6)) * 9.0);\n'
      + '  float scr = step(0.9, fract(sin(dot(floor(sq), vec2(12.9898, 78.233))) * 43758.5453)) * smoothstep(0.0, 0.3, fract(sq.y)) * smoothstep(1.0, 0.7, fract(sq.y));\n'
      + '  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.62 + vec3(0.07, 0.07, 0.065), scuff * 0.75);\n'
      + '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.6, 0.59, 0.56), scr * scuff * 0.45);\n }')
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n if (!gl_FrontFacing) totalEmissiveRadiance = vec3(0.0);\n'
      + ' float lampK = vLampP.z > 0.0 ? (vLampP.x > 0.0 ? uLamp.x : uLamp.y) : (vLampP.x > 0.0 ? uLamp.z : uLamp.w);\n'
      // (only the lamps glow: a dim glow-map texel - a bumper reflector - doesn't. The Model Y's grey body haze is fixed in its bake: tools/import_cars.py tail_red)
      + ' lampK *= smoothstep(0.05, 0.15, max(max(totalEmissiveRadiance.r, totalEmissiveRadiance.g), totalEmissiveRadiance.b));\n'
      + ' if (vLampP.y > uLampTop) lampK = uLampSign;\n totalEmissiveRadiance *= lampK;' + G('\n if (vGlass > 0.5) totalEmissiveRadiance = vec3(0.0);'))
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.3, paintMask), 0.8, scuff);' + G('\nif (vGlass > 0.5) roughnessFactor = 0.09;'))
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>' + G('\nif (vGlass > 0.5) metalnessFactor = 0.08;'))
    .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_ROUGHNESSMAP\nmaterial.clearcoat *= max(paintMask, texelRoughness.r);\n#else\nmaterial.clearcoat *= paintMask;\n#endif\nmaterial.clearcoat *= 1.0 - scuff;' + G('\nif (vGlass > 0.5) material.clearcoat = 1.0;'));
}
// The far cars' instanced draw (src/farcars.js): one material per model (its atlas), one program for every model.
const farMatCache = new Map();
function farCarMaterial(t) {
  let m = farMatCache.get(t.name);
  if (m) return m;
  m = new THREE.MeshPhysicalMaterial({
    map: t.map, emissiveMap: t.emissiveMap, emissive: t.emissiveMap ? 0xffffff : 0x000000, emissiveIntensity: 1,
    roughnessMap: t.orm, metalnessMap: t.orm, roughness: t.orm ? 1 : 0.6, metalness: t.orm ? 1 : 0.0,
    clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide,
  });
  const U = { uLampTop: { value: (t.height || 1.5) * 0.8 }, uGlass: { value: glassMat.color } };
  m.onBeforeCompile = sh => carShader(sh, U, true);
  m.customProgramCacheKey = () => 'farcar-v1';
  m.name = 'farcar_' + t.name;
  farMatCache.set(t.name, m);
  return m;
}
// A model's far body and window glass as ONE geometry (position, normal, uv, aGlass: 1 on the glass), for the far cars'
// instanced draw: made once per model (the first time a car of it is far, or at the warm-up), from the model's own far
// LOD and glass (read back from the GPU on an iPhone: src/phonemem.js cpuGeometry), and on an iPhone kept on the GPU only
// in its turn. -> { geo, mat }, or null (no far LOD: that model's cars keep their own far mesh).
const farParts = new Map(), farFits = new Map();
const _get = ['getX', 'getY', 'getZ', 'getW'];
function f32(a) {   // (as plain floats: a quantized or interleaved attribute would not merge with the glass's)
  if (a.array instanceof Float32Array && !a.normalized && !a.isInterleavedBufferAttribute) return a;
  const n = a.count, s = a.itemSize, o = new Float32Array(n * s);
  for (let i = 0; i < n; i++) for (let c = 0; c < s; c++) o[i * s + c] = a[_get[c]](i);
  return new THREE.BufferAttribute(o, s);
}
export function farCarParts(n) {
  if (farParts.has(n)) return farParts.get(n);
  const t = A.realCars?.[n];
  if (!t) return null;                      // (not loaded yet: asked again later)
  let out = null;
  try {
    const far = t.far && cpuGeometry(t.far), gl = t.glass ? cpuGeometry(t.glass) : null;
    if (far && (!t.glass || gl)) {
      const part = (g, glass) => {
        const o = new THREE.BufferGeometry(), c = g.attributes.position.count;
        o.setAttribute('position', f32(g.attributes.position));
        if (g.attributes.normal) o.setAttribute('normal', f32(g.attributes.normal)); else { o.computeVertexNormals(); }
        o.setAttribute('uv', g.attributes.uv ? f32(g.attributes.uv) : new THREE.BufferAttribute(new Float32Array(c * 2), 2));
        o.setAttribute('aGlass', new THREE.BufferAttribute(new Float32Array(c).fill(glass ? 1 : 0), 1));
        if (g.index) o.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array), 1));
        else { const ix = new Uint32Array(c); for (let i = 0; i < c; i++) ix[i] = i; o.setIndex(new THREE.BufferAttribute(ix, 1)); }
        return o;
      };
      const geo = gl ? mergeGeometries([part(far, false), part(gl, true)]) : part(far, false);
      if (geo) {
        if (geo.index && geo.attributes.position.count < 65536 && geo.index.array instanceof Uint32Array) geo.setIndex(new THREE.BufferAttribute(Uint16Array.from(geo.index.array), 1));
        geo.computeBoundingBox(); geo.computeBoundingSphere();
        geo.name = 'farcar_' + n;
        if (CAR_GPU_ONLY) gpuOnly(geo);
        out = { geo, mat: farCarMaterial(t) };
      }
    }
  } catch (err) { console.warn('far car parts', n, err); out = null; }
  farParts.set(n, out);
  return out;
}
/** a ute's fit-out for the far cars' draw: its own vertices (shared, not copied) plus aGlass = 0. Once per (model, fit-out). */
export function farFitoutGeometry(n, f) {
  const k = n + ':' + f;
  if (farFits.has(k)) return farFits.get(k);
  const src = A.realCars?.[n]?.opts?.[f];
  if (!src?.attributes?.position) return null;
  const out = new THREE.BufferGeometry(), c = src.attributes.position.count;
  for (const a of ['position', 'normal', 'uv']) if (src.attributes[a]) out.setAttribute(a, src.attributes[a]);
  if (!out.attributes.uv) out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(c * 2), 2));
  out.setAttribute('aGlass', new THREE.BufferAttribute(new Float32Array(c), 1));
  if (src.index) out.setIndex(src.index);
  if (!src.boundingSphere && src.attributes.position.array) src.computeBoundingSphere();
  out.boundingSphere = src.boundingSphere ? src.boundingSphere.clone() : new THREE.Sphere(new THREE.Vector3(), 3);
  out.name = 'farcar_fit_' + k;
  farFits.set(k, out);
  return out;
}
/** Headlight / tail-light glow on the real cars: level 0.3 by day (running lights) to ~2.2 at night (main.js). Each
 *  car's own lamp state picks how much of it shows (setRealCarLamps). */
export function setCarLights(level) {
  if (Math.abs(level - carLightLevel) < 0.01) return;
  carLightLevel = level;
  const sign = 0.4 + Math.min(1, Math.max(0, (level - 0.3) / 1.9)) * 1.4;
  for (const m of realCarMats) if (m.userData.uLamp) { lampLevels(m.userData.lamps, m.userData.uLamp.value); m.userData.uLampSign.value = sign; }
  for (const m of bakedLampMats.values()) lensLevels(m.userData.lamps, m.userData.uLamp.value);   // (the vehicles.glb lenses)
}
/** A Sketchfab car's lamp state ('<FL><FR><RL><RR>', see lampLevels): its body (near and far) takes that variant. */
export function setRealCarLamps(mesh, lamps) {
  const u = mesh?.userData, v = u?.vehicle, t = v?.kind === 'cars' ? A.realCars[v.model] : null;
  if (!t || v.paint == null) return false;
  const m = realCarMaterial(t, v.paint, lamps);
  if (u.chassisMesh) u.chassisMesh.material = m;
  u.farMat = m; if (u.farMesh) u.farMesh.material = m;
  return true;
}
// A Sketchfab car's four wheels as ONE draw (src/farcars.js swaps it in for traffic between ~15 m and the far line, on
// phones): the four wheel geometries merged as they are (each in its own frame) with its centre, side and radius per
// vertex (aWheel: x, y, z, +radius front / -radius rear), turned in the vertex shader exactly as the wheel pivots are
// (main.js / animateVehicleWheels: spin about x by the distance rolled / radius, then a front wheel's steer about y).
// One material per car (its own roll / steer uniforms), one program for all. No shadow (the body's is drawn).
const wheelGeo = new Map();
export function wheelParts(n) {
  if (wheelGeo.has(n)) return wheelGeo.get(n);
  const t = A.realCars?.[n];
  if (!t) return null;
  let out = null;
  try {
    const parts = [];
    for (const w of t.wheels) {
      const g = cpuGeometry(w.geometry);
      if (!g) { parts.length = 0; break; }
      const o = new THREE.BufferGeometry(), c = g.attributes.position.count;
      o.setAttribute('position', f32(g.attributes.position));
      o.setAttribute('normal', g.attributes.normal ? f32(g.attributes.normal) : f32(g.attributes.position));
      o.setAttribute('uv', g.attributes.uv ? f32(g.attributes.uv) : new THREE.BufferAttribute(new Float32Array(c * 2), 2));
      o.setAttribute('aScuff', new THREE.BufferAttribute(new Float32Array(c), 1));
      const aw = new Float32Array(c * 4), r = (w.front ? 1 : -1) * Math.max(0.05, w.radius);
      for (let i = 0; i < c; i++) { aw[i * 4] = w.center.x; aw[i * 4 + 1] = w.center.y; aw[i * 4 + 2] = w.center.z; aw[i * 4 + 3] = r; }
      o.setAttribute('aWheel', new THREE.BufferAttribute(aw, 4));
      if (g.index) o.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array), 1));
      else { const ix = new Uint32Array(c); for (let i = 0; i < c; i++) ix[i] = i; o.setIndex(new THREE.BufferAttribute(ix, 1)); }
      parts.push(o);
    }
    if (parts.length === 4) {
      const geo = mergeGeometries(parts);
      if (geo) {
        if (geo.attributes.position.count < 65536) geo.setIndex(new THREE.BufferAttribute(Uint16Array.from(geo.index.array), 1));
        // (bounds: the wheels where they sit on the car, not round each one's own frame)
        const box = new THREE.Box3();
        for (const w of t.wheels) box.expandByPoint(w.center);
        const rr = Math.max(...t.wheels.map(w => w.radius)) * 1.2;
        box.expandByScalar(rr);
        geo.boundingBox = box; geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
        geo.name = 'wheels_' + n;
        if (CAR_GPU_ONLY) gpuOnly(geo);
        out = geo;
      }
    }
  } catch (err) { console.warn('wheel parts', n, err); out = null; }
  wheelGeo.set(n, out);
  return out;
}
const WHEEL_GLSL = '\nuniform float uRoll;\nuniform float uSteer;\nattribute vec4 aWheel;\n'
  + 'vec3 wheelTurn(vec3 p) {\n float a = uRoll / max(abs(aWheel.w), 0.05), c = cos(a), s = sin(a);\n p = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);\n'
  + ' if (aWheel.w > 0.0) { float c2 = cos(uSteer), s2 = sin(uSteer); p = vec3(p.x * c2 + p.z * s2, p.y, -p.x * s2 + p.z * c2); }\n return p;\n}\n';
/** the merged-wheels mesh of car mesh g (made once per car; null when its model has none). Its uniforms: userData.uRoll / uSteer */
export function midWheels(g) {
  const u = g?.userData, t = A.realCars?.[u?.model];
  if (!t || u.vehicle?.paint == null) return null;
  if (u.midWheels !== undefined) return u.midWheels;
  u.midWheels = null;
  const geo = wheelParts(u.model);
  if (!geo) return null;
  const base = realCarMaterial(t, u.vehicle.paint);   // (the wheels' own material near: the car's '1111' one)
  const m = new THREE.MeshPhysicalMaterial({
    map: t.map, emissiveMap: t.emissiveMap, emissive: t.emissiveMap ? 0xffffff : 0x000000, emissiveIntensity: 1,
    roughnessMap: t.orm, metalnessMap: t.orm, roughness: t.orm ? 1 : 0.6, metalness: t.orm ? 1 : 0.0,
    clearcoat: 1, clearcoatRoughness: 0.08, side: THREE.DoubleSide,
  });
  const uRoll = { value: 0 }, uSteer = { value: 0 };
  const U = { uPaint: base.userData.uPaint, uLamp: base.userData.uLamp, uLampSign: base.userData.uLampSign, uLampTop: { value: (t.height || 1.5) * 0.8 }, uRoll, uSteer };
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + WHEEL_GLSL)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = wheelTurn(objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = aWheel.xyz + wheelTurn(transformed);');
    carShader(sh, U, false);
  };
  m.customProgramCacheKey = () => 'realcar-wheels-v1';
  m.name = 'wheels_' + u.model;
  const mesh = new THREE.Mesh(geo, m);
  mesh.name = 'midWheels'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.visible = false; mesh.matrixAutoUpdate = false;
  mesh.userData.uRoll = uRoll; mesh.userData.uSteer = uSteer;
  ((u.owned ||= [])).push(m);                          // (this car's own: disposeVehicle frees it)
  g.add(mesh);
  return u.midWheels = mesh;
}
export function makeRealCar(n, color, fitout = null) {
  const t = A.realCars[n], mat = realCarMaterial(t, color);
  const g = new THREE.Group();
  const body = new THREE.Mesh(t.body, mat); body.castShadow = body.receiveShadow = true; g.add(body);
  let glassMesh = null;
  if (t.glass) { const gl = glassMesh = new THREE.Mesh(t.glass, glassMat); gl.castShadow = true; g.add(gl); }
  g.userData = { len: t.len, wid: t.wid, height: t.height, farBody: t.far, farMat: mat, chassisMesh: body, glassMesh, textured: [], model: n };
  g.userData.wheels = t.wheels.map(w => {
    const pivot = new THREE.Group(); pivot.position.copy(w.center);
    const mesh = new THREE.Mesh(w.geometry, mat); mesh.castShadow = true;
    pivot.add(mesh); g.add(pivot);
    return { pivot, mesh, radius: w.radius, front: w.front, name: w.name };
  });
  if (t.beacons.length) {   // [red, blue]: crime.js / traffic.js / swat.js toggle them in turn
    const owned = g.userData.owned = [];                          // (this car's own: disposeVehicle frees them)
    const mk = (list, color) => {
      if (!list.length) return null;
      const geo = list.length > 1 ? mergeGeometries(list.map(b => b.geometry)) : list[0].geometry;
      if (list.length > 1) owned.push(geo);
      const b = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color })); owned.push(b.material); g.add(b); return b;
    };
    const red = mk(t.beacons.filter(b => b.red), 0xff2020), blue = mk(t.beacons.filter(b => !b.red), 0x2050ff);
    g.userData.beacons = [red || blue, blue || red];
  }
  if (fitout) setUteFitout(g, fitout);
  // (the body, glass and light bar never move on the car: their matrices are made once, not every frame - with 18 cars
  //  and 26 deck cars that is a few hundred matrix compositions a frame fewer; the wheel pivots and wheels still turn)
  for (const o of g.children) if (o.isMesh) { o.updateMatrix(); o.matrixAutoUpdate = false; }
  return g;
}
// Ute variety (vehicle art): what a ute carries - the dual cabs a black hard tonneau cover, an alloy toolbox at the front
// of the tub or a ladder rack; the WorkMate an alloy toolbox on its tray. Odds per model ([fit-out, weight], null = as
// built). makeVehicleFromAsset draws one for every traffic ute (not when a model is asked for by name: the review tools
// and tests see the stock model). One extra mesh (~100 triangles) on the car's own material.
export const UTE_FITOUTS = {
  hilux: [[null, 45], ['tonneau', 25], ['toolbox', 15], ['rack', 15]],
  ranger: [[null, 45], ['tonneau', 25], ['toolbox', 15], ['rack', 15]],
  hilux_workmate: [[null, 55], ['traybox', 45]],
};
function pickFitout(model, u = Math.random()) {
  const odds = UTE_FITOUTS[model], t = A.realCars[model];
  if (!odds || !t?.opts) return null;
  let tot = 0; for (const [, w] of odds) tot += w;
  let k = u * tot;
  for (const [f, w] of odds) { k -= w; if (k < 0) return f && t.opts[f] ? f : null; }
  return null;
}
/** Puts a fit-out on a Sketchfab ute (UTE_FITOUTS; null takes it off). Returns the fit-out shown, or null. */
export function setUteFitout(mesh, fitout) {
  const u = mesh?.userData, t = A.realCars[u?.model];
  if (!t) return null;
  if (u.fitoutMesh) { mesh.remove(u.fitoutMesh); u.fitoutMesh = null; }
  u.fitout = null;
  const geo = fitout && t.opts?.[fitout];
  if (!geo) return null;
  const m = new THREE.Mesh(geo, u.chassisMesh?.material || u.farMat); m.castShadow = m.receiveShadow = true; m.name = 'fitout_' + fitout;
  mesh.add(m); u.fitoutMesh = m; u.fitout = fitout;
  return fitout;
}

// ------------------------------------------------------------------ vehicles
// Each vehicle template is baked to (at most) three geometries: body (vertex coloured,
// paint slot recoloured per variant), glass, and lamps. Three draw calls per car.
const PAINT = new Set(['Paint']);
const LAMP = new Set(['HeadLight', 'TailLight', 'Indicator', 'DestSign', 'TaxiSign']);
const GLASS = new Set(['Glass']);
const bodyMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.12 });
// Preserve rubber, chrome and paint response while retaining one batched body draw call.
bodyMat.onBeforeCompile = sh => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aSurface; varying vec3 vSurface;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurface = aSurface;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSurface;')
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor *= vSurface.x;')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= vSurface.y;')
    .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.clearcoat *= vSurface.z;');
};
bodyMat.customProgramCacheKey = () => 'vehicle-surface-v2';
const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x26363f, roughness: 0.09, metalness: 0.08, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.25 });
// Lamp lenses of the vehicles.glb models (the fallback cars, the CityCat, the Limes): lit only when the lamp is on.
// Same quadrant split and state digits as a Sketchfab car's glow map (lampLevels: FL FR RL RR; rear '3' = tail lights
// on whatever the time, a ridden Lime), one material per state on one shared program; an unlit lens is a dull tint of
// its colour. Amber indicator lenses stay dull (their blink is a flare: src/vehicle-lights.js). The default material
// (lampMat, '1111') is 'auto': running lights by day, lit after dark - what the CityCat and anything without a light
// state shows.
const bakedLampMats = new Map();
function lensLevels(lamps, out) {
  lampLevels(lamps.replace(/3/g, '1'), out);
  const dark = Math.min(1, Math.max(0, (carLightLevel - 0.3) / 1.9));
  if (lamps[2] === '3') out.z = 0.1 + Math.max(dark, 0.6) * 1.5;
  if (lamps[3] === '3') out.w = 0.1 + Math.max(dark, 0.6) * 1.5;
  return out;
}
export function bakedLampMaterial(lamps = '1111') {
  let m = bakedLampMats.get(lamps);
  if (m) return m;
  m = new THREE.MeshBasicMaterial({ vertexColors: true });
  const uLamp = { value: lensLevels(lamps, new THREE.Vector4()) };
  m.userData.lamps = lamps; m.userData.uLamp = uLamp; m.userData.lens = true;
  m.onBeforeCompile = sh => {
    sh.uniforms.uLamp = uLamp;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLensP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLensP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec4 uLamp;\nvarying vec3 vLensP;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n'
        + ' float lensK = vLensP.z > 0.0 ? (vLensP.x > 0.0 ? uLamp.x : uLamp.y) : (vLensP.x > 0.0 ? uLamp.z : uLamp.w);\n'
        + ' vec3 lc = diffuseColor.rgb; float mx = max(max(lc.r, lc.g), lc.b) + 1e-4;\n'
        + ' if (lc.g > 0.25 * mx && lc.g < 0.8 * mx && lc.b < 0.25 * mx) lensK = 0.0;\n'   // (amber: an indicator)
        + ' diffuseColor.rgb *= max(0.22, min(lensK, 2.4) * 0.75);');
  };
  m.customProgramCacheKey = () => 'vehicle-lens-v1';
  bakedLampMats.set(lamps, m);
  return m;
}
const lampMat = bakedLampMaterial('1111');
/** A vehicles.glb model's lamp state ('<FL><FR><RL><RR>', bakedLampMaterial): its lens mesh takes that variant. */
export function setBakedLamps(mesh, lamps) {
  const lm = mesh?.userData?.lampMesh;
  if (!lm) return false;
  lm.material = bakedLampMaterial(lamps);
  return true;
}
export const vehicleMats = { bodyMat, glassMat, lampMat };

function prepVehicles(gltf) {
  const T = {};
  for (const node of gltf.scene.children) {
    const parts = { body: [], glass: [], lamp: [], beacons: [], textured: [] };
    node.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    node.traverse(o => {
      if (!o.isMesh) return;
      if (/beacon/i.test(o.name)) { parts.beacons.push(o); return; }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const g0 = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      g0.applyMatrix4(m);
      const groups = g0.groups.length ? g0.groups : [{ start: 0, count: g0.attributes.position.count, materialIndex: 0 }];
      for (const gr of groups) {
        const mat = mats[gr.materialIndex] || mats[0];
        const g = sliceGeometry(g0, gr.start, gr.count);
        const name = mat.name || '';
        const c = (mat.color ? mat.color.clone() : new THREE.Color(1, 1, 1));
        if (mat.map || mat.emissiveMap) { // keep image textures (destination signs, plates, decals)
          const tm = mat.emissiveMap ? new THREE.MeshBasicMaterial({ map: mat.emissiveMap }) : mat.clone();
          if (tm.map) tm.map.colorSpace = THREE.SRGBColorSpace;
          if (tm.transparent && tm.side === THREE.DoubleSide) tm.forceSinglePass = true;   // (one pass: kit.js singlePass)
          parts.textured.push({ g, m: tm }); continue;
        }
        if (LAMP.has(name) || (mat.emissive && mat.emissive.getHex() > 0 && !PAINT.has(name))) {
          if (mat.emissive && mat.emissive.getHex()) c.copy(mat.emissive).multiplyScalar(Math.max(1, mat.emissiveIntensity || 1));
          paint(g, c, name); parts.lamp.push(g);
        } else if (GLASS.has(name)) { parts.glass.push(stripColor(g)); }
        else {
          paint(g, c, name);
          const surface = new Float32Array(g.attributes.position.count * 3);
          const isPaint = PAINT.has(name) || name === 'QPSWhite' || name === 'QPSSilver', rubber = name === 'Tyre' || name === 'Trim';
          for (let i = 0; i < surface.length; i += 3) {
            surface[i] = isPaint ? 0.27 : rubber ? 0.87 : (mat.roughness ?? 0.6);
            surface[i + 1] = rubber ? 0 : (mat.metalness ?? 0);
            surface[i + 2] = isPaint ? 0.85 : 0;
          }
          g.setAttribute('aSurface', new THREE.BufferAttribute(surface, 3));
          // GLTFLoader splits a multi-material wheel into child meshes. Keep the
          // parent wheel name so tyre, rim and rotor rotate around ONE axle.
          let wheelNode = o;
          while (wheelNode !== node && !/^wheel_.*_[fmr][lr]$/.test(wheelNode.name)) wheelNode = wheelNode.parent;
          if (wheelNode && wheelNode !== node) g.userData.wheel = wheelNode.name;
          parts.body.push(g);
        }
      }
    });
    const box = new THREE.Box3().setFromObject(node);
    const size = box.getSize(new THREE.Vector3());
    T[node.name] = { parts, len: node.userData.collisionLength || size.z, wid: node.userData.collisionWidth || size.x, height: size.y };
  }
  return T;
}
function sliceGeometry(g, start, count) {
  const out = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'uv']) {
    const a = g.attributes[k]; if (!a) continue;
    const n = a.itemSize;
    out.setAttribute(k, new THREE.BufferAttribute(a.array.slice(start * n, (start + count) * n), n));
  }
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}
function paint(g, c, name) {
  if (g.attributes.uv) g.deleteAttribute('uv');
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.userData.paint = PAINT.has(name);
  g.userData.name = name;
  return g;
}
function stripColor(g) { if (g.attributes.color) g.deleteAttribute('color'); if (g.attributes.uv) g.deleteAttribute('uv'); return g; }

const vCache = new Map();
// A vehicles.glb node (or photo-reference build), baked. Recolour: 'Paint' -> colour; recolour 'glider' (the
// CityGlider) turns the bus body blue and the stripe maroon.
function bakedVehicle(name, color, recolour = null) {
  const key = name + ':' + (recolour || '') + ':' + color;
  if (vCache.has(key)) return vCache.get(key);
  const t = A.vehicles?.[name];
  if (!t) return null;
  const glider = recolour === 'glider';
  const col = new THREE.Color(color);
  const recol = g => {
    const c = g.clone();
    if (g.userData.paint || (glider && g.userData.name === 'BusBlue')) {
      const target = glider ? (g.userData.paint ? new THREE.Color(0x1a4f9c) : new THREE.Color(0x8a1c3a)) : col;
      const a = c.attributes.color.array;
      for (let i = 0; i < a.length; i += 3) { a[i] = target.r; a[i + 1] = target.g; a[i + 2] = target.b; }
    }
    return c;
  };
  const body = t.parts.body.length ? mergeGeometries(t.parts.body.map(recol)) : null;
  const chassisParts = t.parts.body.filter(g => !g.userData.wheel);
  const chassis = chassisParts.length ? mergeGeometries(chassisParts.map(recol)) : body;
  const wheelNames = [...new Set(t.parts.body.map(g => g.userData.wheel).filter(Boolean))];
  const wheels = wheelNames.map(name => {
    const geometry = mergeGeometries(t.parts.body.filter(g => g.userData.wheel === name).map(recol));
    geometry.computeBoundingBox();
    const center = geometry.boundingBox.getCenter(new THREE.Vector3());
    const radius = (geometry.boundingBox.max.y - geometry.boundingBox.min.y) / 2;
    geometry.translate(-center.x, -center.y, -center.z);
    return { name, geometry, center, radius };
  });
  const glass = t.parts.glass.length ? mergeGeometries(t.parts.glass) : null;
  const lamp = t.parts.lamp.length ? mergeGeometries(t.parts.lamp) : null;
  const out = { body, chassis, wheels, glass, lamp, t };
  if (CAR_GPU_ONLY) for (const g of [body, chassis, glass, lamp, ...wheels.map(w => w.geometry)]) if (g) gpuOnly(g);
  vCache.set(key, out);
  return out;
}
function makeScania(type) {
  const S = A.scania;
  const inner = S.scene.clone(true);
  // the model runs along +X (front) with its doors on -Z; turn it so it faces +Z with doors on the kerb (+X) side
  inner.rotation.y = -Math.PI / 2;
  const c = S.box.getCenter(new THREE.Vector3());
  inner.position.set(c.z, -S.box.min.y, -c.x);
  const g = new THREE.Group(); g.add(inner);
  const size = S.box.getSize(new THREE.Vector3());
  // its wheels: the model's one 'Wheels' mesh (four wheels, never turned) out, and the four as one mesh turned in the
  // shader (scaniaWheels) in: one draw, as before - not the old wheels' see-through pass (nothing of it showed)
  const W = scaniaWheels();
  let wheelMesh = null;
  if (W) {
    const old = []; inner.traverse(o => { if (o.isMesh && o.name === W.node) old.push(o); });
    for (const o of old) o.parent?.remove(o);
    const uRoll = { value: 0 }, uSteer = { value: 0 }, m = W.mat.clone();
    m.onBeforeCompile = sh => {
      sh.uniforms.uRoll = uRoll; sh.uniforms.uSteer = uSteer;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>' + WHEEL_GLSL)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = wheelTurn(objectNormal);')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = aWheel.xyz + wheelTurn(transformed);');
    };
    m.customProgramCacheKey = () => 'scania-wheels-v1';
    wheelMesh = new THREE.Mesh(W.geo, m);
    wheelMesh.name = 'busWheels'; wheelMesh.castShadow = false; wheelMesh.receiveShadow = true; wheelMesh.matrixAutoUpdate = false;
    g.add(wheelMesh);
    g.userData.owned = [m];                               // (this bus's own: disposeVehicle frees it)
    g.userData.busWheels = { roll: uRoll, steer: uSteer, wrap: W.wrap, mesh: wheelMesh };
  }
  const doors = [];
  inner.traverse(o => {
    const d = S.doors[o.name];
    if (d) doors.push({ obj: o, key: o.name === 'Door3' ? 'rear' : 'front', pos: o.position.clone(), quat: o.quaternion.clone(), delta: new THREE.Vector3(...d.openTranslation), yaw: d.openYaw });
  });
  const own = g.userData.owned, bw = g.userData.busWheels;
  g.userData = { len: size.x, wid: size.z, height: size.y, doors, doorP: 0 };
  if (bw) { g.userData.owned = own; g.userData.busWheels = bw; }
  // a far version (src/farcars.js swaps it in beyond ~30 m: 3 draws for the 16 below, one shadow draw for 6) - phones,
  // and desktops too since the desktop parity pass (2026-10-10)
  const F = scaniaFar();
  if (F) {
    const near = []; inner.traverse(o => { if (o.isMesh) near.push(o); });
    if (wheelMesh) near.push(wheelMesh);
    const far = F.map(([geo, mat]) => { const m = new THREE.Mesh(geo, mat); m.name = 'far_' + geo.name; m.visible = false; m.castShadow = geo.name === 'scania_ext'; m.receiveShadow = true; inner.add(m); return m; });
    g.userData.busNear = near; g.userData.busFar = far;
  }
  attachBusSigns(g, inner, type === 'glider');   // its own route display + fleet number (setBusDisplay)
  return g;
}
// The Scania's wheels, to turn. The model has them as ONE mesh ('Wheels': the two front wheels and the twin rear ones,
// in the body's atlas), so they never spun. Split here, once: every vertex goes to its wheel (left / right of the
// centre line, front / rear of the middle between the axles), is put in the bus group's frame (+Z forward, as makeScania
// turns the model) and then about that wheel's own centre, with aWheel = (centre, +radius front / -radius rear) - the
// same layout and WHEEL_GLSL turn as a car's merged wheels (midWheels): spin about x by the distance rolled / radius,
// then a front wheel's steer about y. One radius for all four (the model's are equal), so the distance can wrap at one
// turn (wrap) without a jump. -> { geo, mat, node, wrap, radius } or null.
function scaniaWheels() {
  const S = A.scania;
  if (!S) return null;
  if (S.wheels !== undefined) return S.wheels;
  S.wheels = null;
  try {
    let src = null;
    S.scene.traverse(o => { if (!src && o.isMesh && /^wheels$/i.test(o.name) && !Array.isArray(o.material)) src = o; });
    const g0 = src && cpuGeometry(src.geometry);
    if (!g0?.attributes?.position) return null;
    // the bus group's frame, as makeScania sets the clone: turned -90 deg about y, centred, wheels on y = 0
    S.scene.updateMatrixWorld(true);
    const c = S.box.getCenter(new THREE.Vector3());
    const inner = new THREE.Matrix4().compose(new THREE.Vector3(c.z, -S.box.min.y, -c.x), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2), new THREE.Vector3(1, 1, 1));
    const toBus = new THREE.Matrix4().multiplyMatrices(inner, new THREE.Matrix4().copy(S.scene.matrixWorld).invert()).multiply(src.matrixWorld);
    const nm = new THREE.Matrix3().getNormalMatrix(toBus);
    const P = g0.attributes.position, N = g0.attributes.normal, UV = g0.attributes.uv, n = P.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), v = new THREE.Vector3();
    let zMin = Infinity, zMax = -Infinity;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(toBus); v.toArray(pos, i * 3);
      if (v.z < zMin) zMin = v.z; if (v.z > zMax) zMax = v.z;
      (N ? v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize() : v.set(1, 0, 0)).toArray(nor, i * 3);
    }
    const zMid = (zMin + zMax) / 2, side = new Uint8Array(n), box = [0, 1, 2, 3].map(() => new THREE.Box3());
    for (let i = 0; i < n; i++) {
      const k = (pos[i * 3 + 2] > zMid ? 0 : 2) + (pos[i * 3] > 0 ? 0 : 1);   // 0 fl(+x) 1 fr 2 rl 3 rr
      side[i] = k; box[k].expandByPoint(v.fromArray(pos, i * 3));
    }
    if (box.some(b => b.isEmpty())) return null;
    const ctr = box.map(b => b.getCenter(new THREE.Vector3()));
    const radius = box.reduce((s, b) => s + (b.max.y - b.min.y) / 2, 0) / 4;
    const aw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const k = side[i], q = ctr[k];
      pos[i * 3] -= q.x; pos[i * 3 + 1] -= q.y; pos[i * 3 + 2] -= q.z;
      aw[i * 4] = q.x; aw[i * 4 + 1] = q.y; aw[i * 4 + 2] = q.z; aw[i * 4 + 3] = k < 2 ? radius : -radius;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (UV) geo.setAttribute('uv', f32(UV));
    geo.setAttribute('aWheel', new THREE.BufferAttribute(aw, 4));
    if (g0.index) geo.setIndex(new THREE.BufferAttribute(n < 65536 ? Uint16Array.from(g0.index.array) : Uint32Array.from(g0.index.array), 1));
    // (bounds: the wheels where they sit on the bus, not round each one's own frame)
    const bb = new THREE.Box3(); for (const b of box) bb.union(b);
    geo.boundingBox = bb; geo.boundingSphere = bb.getBoundingSphere(new THREE.Sphere());
    geo.name = 'scania_wheels';
    S.wheels = { geo, mat: src.material, node: src.name, wrap: 2 * Math.PI * radius, radius, centres: ctr };
  } catch (err) { console.warn('scania wheels', err); S.wheels = null; }
  return S.wheels;
}
// The Scania far off: its outside (panels, doors shut, wheels, wipers: one material already) as ONE mesh, the inside as
// one, and the outside's see-through glass pass as one - 3 draws for 16 (the inside's own glass pass is left out: you
// can't see it from 70 m). Made once, from the model; shared by every bus. [[geometry, material], ...] or null.
function scaniaFar() {
  const S = A.scania;
  if (!S) return null;
  if (S.far !== undefined) return S.far;
  S.far = null;
  try {
    S.scene.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(S.scene.matrixWorld).invert(), parts = { ext: [], int: [], gl: [] }, mats = {};
    S.scene.traverse(o => {
      if (!o.isMesh || Array.isArray(o.material) || !o.geometry?.attributes?.position) return;
      const glass = /_glass$/.test(o.name), inside = /interior/i.test(o.material.name || o.name);
      const k = glass ? (inside ? null : 'gl') : inside ? 'int' : 'ext';
      if (!k) return;
      if (mats[k] && k === 'ext' && o.material !== mats[k]) return;   // (only what the outside's one material draws)
      mats[k] ||= o.material;
      const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      for (const a of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(a)) g.deleteAttribute(a);
      parts[k].push(g);
    });
    const out = [];
    for (const k of ['ext', 'int', 'gl']) {
      let L = parts[k]; if (!L.length) continue;
      if (L.some(g => !g.index)) L = L.map(g => g.index ? g.toNonIndexed() : g);
      const geo = L.length > 1 ? mergeGeometries(L) : L[0];
      if (!geo) return S.far = null;
      geo.name = 'scania_' + k; geo.computeBoundingSphere();
      out.push([geo, mats[k]]);
    }
    S.far = out.length === 3 ? out : null;
  } catch (err) { console.warn('scania far', err); S.far = null; }
  return S.far;
}
const _dq = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
export function setBusDoors(g, p) {
  const s = p * p * (3 - 2 * p);
  for (const d of g.userData.doors || []) {
    d.obj.position.copy(d.pos).addScaledVector(d.delta, s);
    d.obj.quaternion.copy(d.quat).premultiply(_dq.setFromAxisAngle(_up, d.yaw * s));
  }
}
/**
 * A game vehicle, drawn with the model src/vehicle-catalog.js gives its type (A.fleet). color = the body paint
 * unless the catalogue fixes a livery colour. variant = one of the type's model names (review tools; otherwise a
 * Sketchfab type picks at random). Returns null when no model for the type has loaded (vehicles.js then draws its
 * procedural stand-in). userData.vehicle = { type, model, kind, key, paint, first } says what was built.
 */
/** A vehicle gone for good (a pursuit car driven off, a towed abandoned car, a patrol car swapped back): out of the scene,
 *  and what was made for this one car alone (mesh.userData.owned: police beacon geometries and materials) freed. The
 *  models' geometries, the paint / glass / lamp materials and the atlases are every car's and stay; a dented body's own
 *  geometry is src/vehicle-damage.js's (it frees it once the car has been out of the scene a few seconds). */
export function disposeVehicle(mesh) {
  if (!mesh) return;
  mesh.parent?.remove(mesh);
  releaseBusSigns(mesh);
  const own = mesh.userData?.owned;
  if (own) for (const r of own) if (r && !isShared(r)) r.dispose?.();
  if (mesh.userData) mesh.userData.owned = null;
}
import { carModel, lookU, LOOK_N } from './sim/carlook.js';   // (the online room's look number -> model, paint, fit-out: audit H8)
export function makeVehicleFromAsset(type, color, variant, look = null) {
  const f = vehicleInfo(type);
  if (!f) return null;
  let model = f.models[0];
  const L = look == null ? null : look & 15;   // (online: the room's look number - src/sim/carlook.js: every draw below from it, the same on every screen)
  if (L !== null && variant == null) { const want = carModel(type, L); variant = f.models.includes(want) ? want : f.kind === 'cars' ? pickModel(f.models, f.modelOdds, (L + 0.5) / LOOK_N) : undefined; }
  if (variant != null && f.models.includes(variant)) model = variant;
  else if (f.kind === 'cars') model = pickModel(f.models, f.modelOdds, Math.random());   // one draw (the catalogue's modelOdds)
  const mp = f.modelPaint?.[model], pick = mp ? mp[Math.floor((L !== null ? lookU(L, 1) : Math.random()) * mp.length)] : null;   // (a model's own colour odds)
  const paint = f.paint ?? pick ?? color;
  const fit = f.kind === 'cars' && (variant == null || L !== null) ? pickFitout(model, L !== null ? lookU(L, 2) : Math.random()) : null;   // (ute variety: UTE_FITOUTS)
  const g = f.kind === 'scania' ? makeScania(type) : f.kind === 'cars' ? makeRealCar(model, paint, fit) : makeBakedVehicle(model, paint, f.recolour);
  if (g) g.userData.vehicle = { type, model, kind: f.kind, key: modelKey(f.kind, model), paint: f.kind === 'scania' ? null : paint, first: f.first };
  if (g && type !== 'citycat' && type !== 'scooter') g.userData.outline = vehicleOutline(g, g.userData.vehicle.key);
  return g;
}
// The vehicle's fitted footprint (src/vehicle-contact.js): the convex outline of its drawn body - every visible mesh
// vertex from 2 cm up to 55 % of its height (bumpers, flanks, wheel arches; not the mirrors or the glasshouse) - cut
// down to 8-24 points that contain it within 1.5 cm, in its own frame (x = its left, z = forward). Once per model.
const OUTLINES = new Map();
const _ov = new THREE.Vector3();
export function vehicleOutline(g, key) {
  if (key && OUTLINES.has(key)) return OUTLINES.get(key);
  let out = null;
  try {
    const p0 = g.position.clone(), r0 = g.rotation.clone(), s0 = g.scale.clone(), par = g.parent;
    g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); g.scale.set(1, 1, 1);
    if (par) par.remove(g);
    g.updateMatrixWorld(true);
    const H = g.userData.height || 1.5, pts = [];
    g.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      for (let p = o; p; p = p.parent) if (p.visible === false) return;
      const P = cpuGeometry(o.geometry)?.attributes.position;   // (an iPhone's model vertices may be on the GPU only)
      if (!P) return;
      for (let i = 0; i < P.count; i++) { _ov.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); if (_ov.y < H * 0.55 && _ov.y > 0.02) pts.push([_ov.x, _ov.z]); }
    });
    if (par) par.add(g);
    g.position.copy(p0); g.rotation.copy(r0); g.scale.copy(s0); g.updateMatrixWorld(true);
    if (pts.length >= 3) {
      const f = fitOutline(convexHull(pts));
      // (only a body this tool can read: within 10 cm of the box everywhere - not a stand-in shape or a broken import)
      const hl = (g.userData.len || 0) / 2, hw = (g.userData.wid || 0) / 2;
      if (f.poly.length >= 4 && hl > 0 && f.poly.every(([x, z]) => Math.abs(x) < hw + 0.1 && Math.abs(z) < hl + 0.1)) { out = Float64Array.from(f.poly.flat()); out.hl = hl; out.hw = hw; }   // (flat x0, z0, x1, z1, ...: shared by every car of the model, never written; hl / hw: the box it belongs to)
    }
  } catch { out = null; }
  if (key) OUTLINES.set(key, out);
  return out;
}
function makeBakedVehicle(name, color, recolour) {
  const b = bakedVehicle(name, color, recolour);
  if (!b) return null;
  const g = new THREE.Group();
  let chassisMesh = null; const textured = [];
  if (b.chassis) { const m = new THREE.Mesh(b.chassis, bodyMat); m.castShadow = m.receiveShadow = true; g.add(m); chassisMesh = m; }
  if (b.glass) { const m = new THREE.Mesh(b.glass, glassMat); m.castShadow = true; g.add(m); }
  let lampMesh = null; if (b.lamp) { lampMesh = new THREE.Mesh(b.lamp, lampMat); g.add(lampMesh); }
  for (const tp of b.t.parts.textured) { const m = new THREE.Mesh(tp.g, tp.m); g.add(m); textured.push(m); }
  // farBody = chassis + wheels in one geometry: a distant-LOD body (main.js swaps it in beyond ~55 m: 1 draw call, not 7)
  g.userData = { len: b.t.len, wid: b.t.wid, height: b.t.height, farBody: b.body !== b.chassis ? b.body : null, chassisMesh, textured, lampMesh };
  g.userData.wheels = b.wheels.map(w => {
    const pivot = new THREE.Group(); pivot.position.copy(w.center);
    const mesh = new THREE.Mesh(w.geometry, bodyMat); mesh.castShadow = true;
    pivot.add(mesh); g.add(pivot);
    return { pivot, mesh, radius: w.radius, front: /_f[lr]$/.test(w.name), name: w.name };
  });
  if (b.t.parts.beacons.length) {
    g.userData.beacons = b.t.parts.beacons.map(src => {
      const m = new THREE.Mesh(src.geometry, new THREE.MeshBasicMaterial({ color: /red/i.test(src.name) ? 0xff2020 : 0x2050ff }));
      src.updateWorldMatrix(true, false);
      m.applyMatrix4(src.matrixWorld);
      g.add(m); return m;
    });
  }
  return g;
}
export function animateVehicleWheels(mesh, speed, steer, dt) {
  const mt = mesh?.userData?.metro;          // (a Brisbane Metro: its eight wheel bones - src/metro/model.js)
  if (mt?.turn) { mt.turn(speed * dt, steer); return; }
  const bw = mesh?.userData?.busWheels;   // (a Scania: its four wheels turned in the shader - scaniaWheels)
  if (bw) { bw.roll.value = (bw.roll.value + speed * dt) % bw.wrap; bw.steer.value = steer || 0; }
  const rs = mesh?.userData?.rearSpin || 0;   // (m/s of wheelspin on the rear wheels: a burnout, src/drift.js)
  for (const w of mesh?.userData?.wheels || []) {
    w.mesh.rotation.x += (w.front ? speed : speed + rs) * dt / Math.max(0.1, w.radius);
    if (w.front) w.pivot.rotation.y = steer || 0;
  }
}
// The baked (vehicles.glb / photo-reference) model the catalogue lists for a type, for the static batch.
function bakedFor(type, color) {
  for (const s of VEHICLE_TYPES[type]?.sources || [{ baked: type }]) {
    const kind = sourceKind(s), name = sourceNames(s)[0];
    if ((kind === 'baked' || kind === 'reference') && haveModel(kind, name)) return bakedVehicle(name, color, s.recolour);
  }
  return null;
}
// Static batch (parked cars): one mesh per material for all of them.
export function batchVehicles(list) {
  const acc = { body: [], glass: [], lamp: [] };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  for (const v of list) {
    const b = bakedFor(v.type, v.color); if (!b) return null;
    m.compose(new THREE.Vector3(v.x, 0, v.z), q.setFromAxisAngle(Y, v.ry), one);
    for (const k of ['body', 'glass', 'lamp']) {
      const src = b[k] && cpuGeometry(b[k]); if (!src) continue;   // (an iPhone's model vertices may be on the GPU only: read back)
      acc[k].push((src === b[k] ? src.clone() : src).applyMatrix4(m));
    }
  }
  const g = new THREE.Group();
  if (acc.body.length) { const x = new THREE.Mesh(mergeGeometries(acc.body), bodyMat); x.castShadow = x.receiveShadow = true; g.add(x); }
  if (acc.glass.length) g.add(new THREE.Mesh(mergeGeometries(acc.glass), glassMat));
  if (acc.lamp.length) g.add(new THREE.Mesh(mergeGeometries(acc.lamp), bakedLampMaterial('0000')));   // (parked: lamps off)
  for (const v of list) { const b = bakedFor(v.type, v.color); for (const tp of b.t.parts.textured) { const x = new THREE.Mesh(tp.g, tp.m); x.position.set(v.x, 0, v.z); x.rotation.y = v.ry; g.add(x); } }
  return g;
}
/** Collision footprint (len x wid, m) of the model a type is drawn with now (its first variant). */
export function vehicleDims(type) {
  const f = vehicleInfo(type);
  if (!f) return null;
  if (f.kind === 'scania') { const s = A.scania.box.getSize(new THREE.Vector3()); return { len: s.x, wid: s.z }; }
  const t = f.kind === 'cars' ? A.realCars[f.models[0]] : A.vehicles?.[f.models[0]];
  return t ? { len: t.len, wid: t.wid } : null;
}

// ------------------------------------------------------------------ humans
// The body's material slots are collapsed into ONE material with a per-vertex "part" index,
// so each person costs one draw call (+ visible accessories), and colours are uniforms.
export const PARTS = ['Skin', 'Shirt', 'Sleeves', 'Pants', 'Lower', 'Shoes', 'Eyes', 'Iris', 'Brows', 'Lips', 'Other'];
const ACCESSORIES = ['Hair_Short', 'Hair_Long', 'Hair_Bun', 'Hair_Messy', 'HairF_Short', 'HairF_Long', 'HairF_Bun', 'HairF_Messy',
  'Beard', 'Hood', 'Cap', 'Backpack', 'Guitar', 'Bottle'];
/** The hair accessory for a style: the MakeHuman people have the same styles fitted to the woman's head (HairF_*). */
export function hairFor(root, name, female) {
  if (female && name.startsWith('Hair_')) { const f = 'HairF_' + name.slice(5); if (root.getObjectByName(f)) return f; }
  return name;
}

// ------------------------------------------------------------------ the MakeHuman people: shapes and faces
// Body shapes (geometry swapped onto a person's body mesh) and the photo skins (assets/people/mh_people.json: every
// CC0 MakeHuman skin, young / middle-aged / old x caucasian / asian / african, on the same UV layout). A person gets
// the skin of their background and age (src/crowdlook.js skinGroup / age), tinted to their exact skin colour.
const BODY_SHAPES = { M: {}, F: {} };
export const bodyShape = (female, build) => (build && BODY_SHAPES[female ? 'F' : 'M'][build]) || null;
let PEOPLE_SKINS = null;
const SKIN_FAMILY = ['caucasian', 'caucasian', 'asian', 'caucasian', 'caucasian', 'african', 'african'];   // by crowdlook GROUPS
const SKIN_REF = { caucasian: 0xe8b894, asian: 0xe2bb94, african: 0x6b4128 };                              // a texture's own tone
async function loadPeopleSkins() {
  try {
    const man = await fetch('assets/people/mh_people.json').then(r => r.json());
    const tl = new THREE.TextureLoader();
    const jpeg = f => new Promise(res => tl.load(f, t => { t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; res(t); }, undefined, () => res(null)));
    // KTX2 first (assets/people/ktx2/, tools/compress_textures.mjs: ETC1S, 0.5-1 byte a texel on the GPU instead of 4)
    const load = async f => {
      const i = f.lastIndexOf('/') + 1, ct = await loadKTX2For(f.slice(0, i), f.slice(i));
      if (!ct) return jpeg(f);
      ct.colorSpace = THREE.SRGBColorSpace; ct.anisotropy = 4; ct.name = f.slice(i);
      return ct;
    };
    const out = {};
    for (const g of ['M', 'F']) out[g] = (await Promise.all((man[g]?.skins || []).map(async s => ({ ...s, map: markShared(await load(s.file)) })))).filter(s => s.map);
    PEOPLE_SKINS = out;
  } catch { PEOPLE_SKINS = null; }
}
function lookHash(look) {
  let h = 2166136261;
  for (const v of [look.skin, look.hair, look.shirt, look.pants, look.shoes, Math.round((look.height || 1) * 1000), look.age]) {
    h ^= (v | 0) >>> 0; h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}
/** The photo skin for a look: { map, tint } (null when the bodies aren't textured). */
export function pickSkin(look) {
  const L = PEOPLE_SKINS && PEOPLE_SKINS[look.female ? 'F' : 'M'];
  if (!L || !L.length) return null;
  const c = new THREE.Color(look.skin ?? 0xe0ac86);
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const fam = look.skinGroup != null ? SKIN_FAMILY[look.skinGroup] || 'caucasian' : lum < 0.09 ? 'african' : 'caucasian';
  const age = look.age == null ? null : look.age < 31 ? 'young' : look.age < 59 ? 'middleage' : 'old';
  let cand = L.filter(s => s.race === fam && (age ? s.age === age : s.age !== 'old'));
  if (!cand.length) cand = L.filter(s => s.race === fam);
  if (!cand.length) cand = L;
  const s = cand[lookHash(look) % cand.length];
  const ref = new THREE.Color(SKIN_REF[fam]);
  const k = v => Math.min(1.25, Math.max(0.45, v));
  return { map: s.map, tint: new THREE.Color(k(c.r / ref.r), k(c.g / ref.g), k(c.b / ref.b)), id: s.id, avg: s.avg || [0.6, 0.36, 0.24] };
}

function partMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0, vertexColors: true });
  const uni = { value: PARTS.map(() => new THREE.Color(1, 1, 1)) };
  m.userData.partColors = uni;
  m.onBeforeCompile = sh => {
    sh.uniforms.partColors = uni;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPart;\nvarying float vPart;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = aPart;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 partColors[${PARTS.length}];\nvarying float vPart;`)
      .replace('#include <color_fragment>', '#include <color_fragment>\n#ifdef USE_MAP\nif (vPart > 0.5) diffuseColor.rgb = vColor.rgb;   // (a photo-textured body: only its skin shows the texture)\n#endif\ndiffuseColor.rgb *= partColors[int(vPart + 0.5)];')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPart < 0.5 ? 0.56 : (vPart > 5.5 && vPart < 7.5 ? 0.24 : 0.88);');
  };
  m.customProgramCacheKey = () => 'partmat-detail-v2';
  return m;
}

/** Just a character file (the Anim Lab in src/dev/: a scratch build reviewed in isolation, nothing else of the game
 *  loaded) -> A.human, or null when it isn't one */
export async function loadHumanOnly(url) {
  const g = await new Promise(resolve => gltfLoader().load(url, resolve, undefined, () => resolve(null)));
  A.human = g ? prepHuman(g) : null;
  return A.human;
}
function prepHuman(gltf) {
  if (!gltf.scene.getObjectByName('Body')) return null;
  foldFingers(gltf.scene);   // (finger bones: folded into the hands for everyone; the near rigs' twins, src/fingers.js)
  for (const name of ['Body', 'BodyF']) { const b = gltf.scene.getObjectByName(name); if (b) mergeBody(b, name + 'Merged'); }
  // the MakeHuman people's other body shapes (Body_slim, BodyF_heavy, ...): only their geometry is kept, and a
  // person's body mesh swaps to it (bodyShape), so nothing that looks bodies up by name has to change
  const shapes = [];
  gltf.scene.traverse(o => { if (/^BodyF?_[a-z]+$/.test(o.name)) shapes.push(o); });
  for (const b of shapes) {
    mergeBody(b, b.name + 'Merged');
    const m = gltf.scene.getObjectByName(b.name + 'Merged');
    const [, f, shape] = /^Body(F?)_([a-z]+)$/.exec(b.name);
    if (m) { BODY_SHAPES[f ? 'F' : 'M'][shape] = m.geometry; m.parent.remove(m); }
  }
  finishFingers(gltf.scene, [gltf.scene.getObjectByName('BodyMerged')?.geometry, gltf.scene.getObjectByName('BodyFMerged')?.geometry,
    ...Object.values(BODY_SHAPES.M), ...Object.values(BODY_SHAPES.F)]);
  const clips = {};
  for (const c of gltf.animations) clips[c.name] = c;
  gltf.scene.traverse(o => { if (o.isMesh && !o.name.endsWith('Merged')) { o.castShadow = true; o.frustumCulled = false; if (o.material) o.material = o.material.clone(); } });
  // scene = the full file (SERT_* kit + "sert_carbine" included). baseScene = the same rig without
  // them, which every ordinary look clones, so peds/player/crackheads/QPS cost exactly what they did.
  const carbine = gltf.scene.getObjectByName('sert_carbine') || null;
  let baseScene = gltf.scene;
  const kit = [];
  gltf.scene.traverse(o => { if (isKitRoot(o)) kit.push(o); });
  if (kit.length || carbine) {
    baseScene = SkeletonUtils.clone(gltf.scene);
    const drop = [];
    baseScene.traverse(o => { if (isKitRoot(o) || o.name === 'sert_carbine') drop.push(o); });
    for (const o of drop) o.parent.remove(o);
  }
  // clip timing (tools/make_human.py MOVES: dur, impact, hold, loop, root...) rides on the Armature node's extras
  let moves = null;
  try { const m = gltf.scene.getObjectByName('Armature')?.userData?.moves; if (m) moves = typeof m === 'string' ? JSON.parse(m) : m; } catch { moves = null; }
  // everything the loaded rig holds is every person's (clones share it): never disposed with one of them
  markTreeShared(gltf.scene); markTreeShared(baseScene);
  for (const f of ['M', 'F']) for (const k in BODY_SHAPES[f]) markShared(BODY_SHAPES[f][k]);
  return { scene: gltf.scene, baseScene, carbine, hasSert: kit.length > 0, clips, moves, hasF: !!gltf.scene.getObjectByName('BodyFMerged') };
}
const isKitRoot = o => /^SERT_/.test(o.name) && !/^SERT_/.test(o.parent?.name || '');
// The photo texture of a textured body, by its (shared) geometry: a Texture can't live in userData, which clones copy
// through JSON.
const SKIN_MAPS = new WeakMap();
export const bodySkinMap = body => (body && SKIN_MAPS.get(body.geometry)) || null;
function mergeBody(body, outName) {
  // Body may be a Group of primitives (one per material) or a single multi-material mesh.
  const meshes = [];
  body.traverse(o => { if (o.isSkinnedMesh) meshes.push(o); });
  if (!meshes.length) return null;
  const skinned = meshes[0];
  const geos = [];
  let skinMap = null;   // a photo-textured body (the MakeHuman people: tools/mh_stage2.py) keeps its UVs and texture
  for (const sm of meshes) {
    const mats = Array.isArray(sm.material) ? sm.material : [sm.material];
    const g = sm.geometry.index ? sm.geometry.toNonIndexed() : sm.geometry.clone();
    const groups = g.groups.length ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }];
    const part = new Float32Array(g.attributes.position.count);
    for (const gr of groups) {
      const mat = mats[gr.materialIndex] || mats[0];
      const nm = mat.name.replace(/\.mh$/, '');            // ('Skin.mh' etc.: the MakeHuman body's own copies)
      let pi = PARTS.indexOf(nm); if (pi < 0) pi = PARTS.length - 1;
      part.fill(pi, gr.start, gr.start + gr.count);
      if (nm === 'Skin' && mat.map) skinMap = mat.map;
    }
    g.setAttribute('aPart', new THREE.BufferAttribute(part, 1));
    // Subtle baked face/garment shading is independent of each pedestrian's palette.
    if (!g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(part.length * 3).fill(1), 3));
    g.clearGroups();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'skinIndex', 'skinWeight', 'skinIndex2', 'skinWeight2', 'aPart', 'color', 'uv'].includes(k)) g.deleteAttribute(k);
    geos.push(g);
  }
  if (!skinMap) for (const g of geos) g.deleteAttribute('uv');
  const merged = geos.length > 1 ? mergeGeometries(geos) : geos[0];
  // Replace the body with a single skinned mesh bound to the same skeleton.
  if (skinMap) SKIN_MAPS.set(merged, markShared(skinMap));   // (every body of this rig draws with it: never one person's)
  const one = new THREE.SkinnedMesh(merged, partMaterial());
  one.name = outName;
  one.bind(skinned.skeleton, skinned.bindMatrix);
  skinned.parent.add(one);
  for (const sm of meshes) sm.parent.remove(sm);
  one.frustumCulled = false;
}

const accMatCache = new Map();
function accMat(src, color) {
  const k = src.name + ':' + color;
  if (!accMatCache.has(k)) { const m = src.clone(); m.color = new THREE.Color(color); accMatCache.set(k, markShared(m)); }
  return accMatCache.get(k);
}
// Hair (and beards): ONE material per style, the colour per person as a constant vertex colour on a geometry that
// shares every other attribute (and so its GPU buffers) with the style's own. A material per style and colour was ~106
// hair materials, each a full uniform refresh (lights, maps) when the crowd's draws switched between them; now
// consecutive draws of a style share the material. The look is the same: the style material is white with
// vertexColors on, so the surface is map x colour exactly as before (colour stored linear, like Material.color).
const hairMats = new Map(), hairGeos = new Map(), _hc = new THREE.Color();
export const isHairPart = name => name.startsWith('Hair') || name === 'Beard';
function hairMat(src) {
  if (src.userData.hairStyle) return src;
  let m = hairMats.get(src.name);
  if (!m) { m = src.clone(); m.color = new THREE.Color(0xffffff); m.vertexColors = true; m.userData.hairStyle = true; hairMats.set(src.name, markShared(m)); }
  return m;
}
function hairGeo(mesh, color) {
  const base = mesh.geometry.userData.hairBase || mesh.geometry;
  const key = base.uuid + ':' + (typeof color === 'number' ? color : _hc.set(color).getHex());
  let g = hairGeos.get(key);
  if (!g) {
    g = new THREE.BufferGeometry();
    for (const k in base.attributes) if (k !== 'color') g.setAttribute(k, base.attributes[k]);
    if (base.index) g.setIndex(base.index);
    for (const k in base.morphAttributes) g.morphAttributes[k] = base.morphAttributes[k];
    g.morphTargetsRelative = base.morphTargetsRelative;
    for (const gr of base.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
    g.boundingBox = base.boundingBox; g.boundingSphere = base.boundingSphere;
    const n = base.attributes.position.count, a = new Float32Array(n * 3);
    _hc.set(color);
    for (let i = 0; i < n; i++) { a[i * 3] = _hc.r; a[i * 3 + 1] = _hc.g; a[i * 3 + 2] = _hc.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    g.name = base.name; g.userData = { hairBase: base, hairColor: color };
    hairGeos.set(key, markShared(g));
  }
  return g;
}
/** A hair (or beard) mesh of a person in colour `color`: the style's one material, this colour's geometry. */
export function colourHair(mesh, color) {
  mesh.material = hairMat(mesh.material);
  mesh.geometry = hairGeo(mesh, color);
}
/** (tests / tools) how many hair materials and coloured hair geometries exist */
export const hairStats = () => ({ materials: hairMats.size, geometries: hairGeos.size });

// A person built from the rigged asset. Colours: {skin, shirt, sleeves, pants, lower, shoes, hair, hood, cap, backpack}
/** SkeletonUtils.clone gives every skinned part its own copy of the person's Skeleton (the same bones, the same inverse
 *  bind matrices), and three.js updates and uploads each copy every frame it's drawn - ~13 a person (stage 8 inventory:
 *  3,732 skeletons for ~280 people). One shared Skeleton per person instead: identical maths, a thirteenth of the work.
 *  Each mesh keeps its own bindMatrix; a part whose bones or inverses differ keeps its own Skeleton. -> copies dropped */
export function shareSkeletons(root) {
  const kept = []; let dropped = 0;
  root.traverse(o => {
    if (!o.isSkinnedMesh || !o.skeleton) return;
    const s = o.skeleton;
    const same = kept.find(k => k === s || (k.bones.length === s.bones.length && k.bones.every((b, i) => b === s.bones[i])
      && k.boneInverses.every((m, i) => m.equals(s.boneInverses[i]))));
    if (!same) { kept.push(s); return; }
    if (same !== s) { o.skeleton = same; dropped++; }
  });
  return dropped;
}
export function makePerson(look, shadows) {
  const H = A.human; if (!H) return null;
  if (look.sert && H.hasSert) return makeSertPerson(look, shadows);
  const root = SkeletonUtils.clone(H.baseScene || H.scene);
  shareSkeletons(root);
  const female = !!(look.female && H.hasF);
  const body = root.getObjectByName(female ? 'BodyFMerged' : 'BodyMerged');
  const other = root.getObjectByName(female ? 'BodyMerged' : 'BodyFMerged');
  if (other) other.visible = false;
  const shape = bodyShape(female, look.build);
  if (shape) body.geometry = shape;
  body.material = partMaterial();
  const skin = pickSkin(look), skinMap = skin ? skin.map : bodySkinMap(body);
  if (skinMap) body.material.map = skinMap;
  const pc = body.material.userData.partColors.value;
  const set = (name, c) => pc[PARTS.indexOf(name)].set(c);
  set('Skin', skin ? skin.tint : skinMap ? 0xffffff : look.skin); set('Shirt', look.shirt);
  set('Sleeves', look.longSleeve ? (look.sleeve ?? look.shirt) : look.skin);
  set('Pants', look.pants); set('Lower', look.shorts || look.dress ? look.skin : look.pants);
  set('Shoes', look.thongs ? look.skin : look.shoes); set('Eyes', 0xf2efe8); set('Iris', 0x3a2a1a); set('Brows', look.hair); set('Lips', new THREE.Color(look.skin).multiplyScalar(0.72).getHex()); set('Other', 0x888888);
  if (look.dress) set('Pants', look.shirt);
  body.castShadow = shadows;
  const want = new Set();
  if (look.hood) want.add('Hood');
  else {
    want.add({ short: 'Hair_Short', long: 'Hair_Long', bun: 'Hair_Bun' }[look.hairStyle] || (look.messy ? 'Hair_Messy' : 'Hair_Short'));
    if (look.messy) { want.delete('Hair_Short'); want.add('Hair_Messy'); }
    if (look.hat) want.add('Cap');
  }
  if (look.beard) want.add('Beard');
  if (look.backpack) want.add('Backpack');
  if (look.guitar) want.add('Guitar');
  if (look.bottle) want.add('Bottle');
  for (const n of [...want]) { const f = hairFor(root, n, female); if (f !== n) { want.delete(n); want.add(f); } }
  for (const name of ACCESSORIES) {
    const o = root.getObjectByName(name);
    if (!o) continue;
    o.visible = want.has(name);
    if (!o.visible) continue;
    const color = name.startsWith('Hair') || name === 'Beard' ? look.hair : name === 'Hood' ? look.hood : name === 'Cap' ? look.hat : name === 'Backpack' ? look.backpack : null;
    o.traverse(m => { if (m.isMesh) { if (color != null) { if (isHairPart(name)) colourHair(m, color); else m.material = accMat(m.material, color); } m.castShadow = shadows; } });
  }
  return withActions(root, { owned: { materials: [body.material] } });   // (owned: Human.dispose frees it with them)
}
const RIFLE_CLIPS = new Set(['RifleIdle', 'Aim', 'AimWalk', 'RifleRun']);   // carbine handling, SERT only
// Looping clips; every other clip is a one-shot (LoopOnce, clamped). The first 16 are made up front; the fighting,
// footwork and body-language clips (src/combat.js, Human.move / gesture) get their action the first time something
// asks for actions[name], so a crowd of 110 doesn't carry ~35 unused actions each.
const LOOPED = new Set(['Idle', 'Walk', 'Run', 'Ride', 'Sit', 'Down', 'Twitch', 'Strum', 'RifleIdle', 'Aim', 'AimWalk', 'RifleRun',
  'GuardIdle', 'GuardStepF', 'GuardStepB', 'GuardStepL', 'GuardStepR']);
const EAGER = new Set(['Idle', 'Walk', 'Run', 'Punch', 'Windup', 'Hurt', 'Ride', 'Sit', 'Down', 'Twitch', 'Strum', 'Wave', ...RIFLE_CLIPS]);
function withActions(root, extra) {
  const H = A.human;
  const mixer = new THREE.AnimationMixer(root);
  const actions = {};
  const make = n => {
    const a = mixer.clipAction(H.clips[n]);
    if (!LOOPED.has(n)) { a.setLoop(THREE.LoopOnce); a.clampWhenFinished = true; }
    return a;
  };
  for (const n in H.clips) {
    if (RIFLE_CLIPS.has(n) && !extra?.carbine && !extra?.sertVariant) continue;
    if (EAGER.has(n)) actions[n] = make(n);
    else Object.defineProperty(actions, n, { configurable: true, enumerable: true,
      get() { const a = make(n); Object.defineProperty(actions, n, { value: a, writable: true, configurable: true, enumerable: true }); return a; } });
  }
  return { root, mixer, actions, ...extra };
}

// ------------------------------------------------------------------ QPS SERT officer (look.sert)
// Queensland Police Special Emergency Response Team, from photos of the real unit: two looks that
// the same team mixes on one job. No "SERT" text anywhere; carriers read POLICE only.
//   multicam  MultiCam shirt/trousers, MultiCam high-cut helmet with NVG mount + headset, olive face
//             cover, dark wraparound glasses, coyote plate carrier with a tan POLICE patch, subdued
//             QPS shoulder patch, coyote gloves / boots / drop-leg holster, tan knee pads.
//   dark      police-navy shirt/trousers, black helmet with the grey QPS badge and clear goggles pushed
//             up on it (eyes bare), black balaclava, black carrier with a grey-on-black POLICE patch,
//             full-colour QPS shoulder patch.
//   mixed     dark uniform and carrier under a MultiCam helmet (photographed on the same team).
// look: { sert: true, sertVariant, female, sertSkin (around the eyes), sertFace (hex | 'camo'),
//         sertCarrier ('coyote' | 'multicam' | 'black'), sertEyes ('glasses' | 'goggles' | 'goggles-up' | 'none'),
//         sertCarbine (false = no rifle; 'tan' = MultiCam/tan-painted furniture) }
// The M4-pattern carbine rides the right-hand bone with the grip offset stored in its glTF extras;
// the person comes back holding it (P.carbine) and the Aim / AimWalk / RifleIdle / RifleRun clips
// keep both hands on it. Detach P.carbine to mount it differently.
const SERT_COMMON = ['SERT_Helmet', 'SERT_Balaclava', 'SERT_Vest', 'SERT_Belt', 'SERT_Holster', 'SERT_KneePads'];
export const SERT_KIT = {
  multicam: { uniform: 'camo', boots: 0x81613c, cover: 'camo', hard: 0x17181a, carrier: 0x81613c, pouch: 0x7a5b39, face: 0x4a5240,
    glove: 0x81613c, pad: 0xa0906a, holster: 0x81613c, belt: 0x81613c, eyes: 'glasses', chest: 'SERT_ChestPatchTan', shoulder: 'SERT_ShoulderPatchSub', front: 'SERT_NVGMount' },
  dark: { uniform: 0x1f2638, boots: 0x17181a, cover: 0x1c1d20, hard: 0x141517, carrier: 0x17181a, pouch: 0x1a1b1d, face: 0x141416,
    glove: 0x17181a, pad: 0x17181a, holster: 0x17181a, belt: 0x17181a, eyes: 'goggles-up', chest: 'SERT_ChestPatchBlack', shoulder: 'SERT_ShoulderPatch', front: 'SERT_HelmetBadge' },
};
SERT_KIT.mixed = { ...SERT_KIT.dark, cover: 'camo', hard: 0x17181a, front: 'SERT_NVGMount', eyes: 'glasses' };   // goggles can't ride over the NVG mount
const KIT_SLOT = { SERT_Cover: 'cover', SERT_Hard: 'hard', SERT_Carrier: 'carrier', SERT_Pouch: 'pouch', SERT_Face: 'face', SERT_Glove: 'glove',
  SERT_Pad: 'pad', SERT_Holster: 'holster', SERT_Belt: 'belt' };
const KIT_ROUGH = { cover: 0.85, hard: 0.45, carrier: 0.9, pouch: 0.9, face: 0.95, glove: 0.8, pad: 0.6, holster: 0.6, belt: 0.9 };

// MultiCam is proprietary: this is a procedural approximation with the pattern's seven published
// colours (Wikipedia "MultiCam": Cream 524 #B8A78B, Tan 525 #967860, Pale Green 526 #85755C,
// Olive 527 #8C7D50, Dark Green 528 #5A613F, Brown 529 #6F573F, Dark Brown 530 #48352F) layered as
// the real print is: a brown-to-tan background, a dark-green / olive / lime-green overprint, then
// opaque dark-brown branches and cream shapes on top. Evaluated in the mesh's rest-pose space, so
// the pattern stays on the cloth while it animates. (An earlier lighter guess, cream #D9CFB6 over
// tan #A89C7C with no green, read as desert camouflage next to photos of SERT in MultiCam.)
const MC = { cream: 0xb8a78b, tan: 0x967860, pale: 0x85755c, olive: 0x8c7d50, green: 0x5a613f, brown: 0x6f573f, dark: 0x48352f };
const glslLin = hex => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; };
export const MULTICAM_GLSL = `
vec3 mcHash(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453);
}
float mcNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dot(mcHash(i), f), dot(mcHash(i + vec3(1, 0, 0)), f - vec3(1, 0, 0)), u.x),
                 mix(dot(mcHash(i + vec3(0, 1, 0)), f - vec3(0, 1, 0)), dot(mcHash(i + vec3(1, 1, 0)), f - vec3(1, 1, 0)), u.x), u.y),
             mix(mix(dot(mcHash(i + vec3(0, 0, 1)), f - vec3(0, 0, 1)), dot(mcHash(i + vec3(1, 0, 1)), f - vec3(1, 0, 1)), u.x),
                 mix(dot(mcHash(i + vec3(0, 1, 1)), f - vec3(0, 1, 1)), dot(mcHash(i + vec3(1, 1, 1)), f - vec3(1, 1, 1)), u.x), u.y), u.z);
}
vec3 multiCam(vec3 p) {
  p *= vec3(1.0, 0.7, 1.0);                                             // elements a little taller than wide
  float grad = mcNoise(p * 2.3) + 0.5 * mcNoise(p * 4.9 + 11.0);         // background: brown <-> tan, large and soft
  float ovr = mcNoise(p * 8.5 + 3.7) + 0.45 * mcNoise(p * 19.0 + 1.3);   // overprint shapes (~50% of the cloth)
  float hue = mcNoise(p * 3.4 + 7.1) + 0.35 * mcNoise(p * 7.7 + 2.9);    // overprint gradient: dark green -> olive -> lime
  float twig = abs(mcNoise(p * 21.0 + 5.5) + 0.3 * mcNoise(p * 43.0));   // thin dark-brown branches (~7%)
  float twigMask = mcNoise(p * 5.5 + 9.2);
  float cream = mcNoise(p * 16.0 + 2.2) + 0.4 * mcNoise(p * 33.0 + 8.4); // small cream shapes (~8%)
  vec3 c = mix(${glslLin(MC.brown)}, ${glslLin(MC.tan)}, smoothstep(-0.38, 0.02, grad));
  vec3 g = mix(${glslLin(MC.green)}, ${glslLin(MC.olive)}, smoothstep(-0.20, 0.05, hue));
  g = mix(g, ${glslLin(MC.pale)}, smoothstep(0.05, 0.25, hue));
  c = mix(c, g, smoothstep(-0.03, 0.03, ovr));
  c = mix(c, ${glslLin(MC.dark)}, (1.0 - smoothstep(0.025, 0.055, twig)) * smoothstep(-0.05, 0.12, twigMask));
  c = mix(c, ${glslLin(MC.cream)}, smoothstep(0.25, 0.30, cream));
  return c;
}`;

// The body for a SERT officer: the per-part material plus MultiCam on shirt/sleeves/trousers
// (uniform sertCamo); skin anywhere but the balaclava's eye slot (neck, jaw, ears, scalp) painted as
// the face cover so nothing pink pokes through the hood; the bare hands (weighted to handL/handR)
// discarded under the gloves.
function sertBodyMaterial(handL, handR) {
  const m = partMaterial();
  const uni = m.userData.partColors;
  const extra = { sertCamo: { value: 0 }, neckColor: { value: new THREE.Color() }, handIdx: { value: new THREE.Vector2(handL, handR) } };
  m.userData.sert = extra;
  m.onBeforeCompile = sh => {
    sh.uniforms.partColors = uni;
    Object.assign(sh.uniforms, extra);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPart;\nvarying float vPart;\nvarying vec3 vRest;\nvarying float vHand;\nuniform vec2 handIdx;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vPart = aPart; vRest = position; vHand = 0.0;
#ifdef USE_SKINNING
vec4 hIsL = step(abs(skinIndex - vec4(handIdx.x)), vec4(0.5)), hIsR = step(abs(skinIndex - vec4(handIdx.y)), vec4(0.5));
vHand = dot(skinWeight, hIsL + hIsR);
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 partColors[${PARTS.length}];\nuniform float sertCamo;\nuniform vec3 neckColor;\nvarying float vPart;\nvarying vec3 vRest;\nvarying float vHand;\n${MULTICAM_GLSL}`)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vHand > 0.5) discard;')
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 pcol = partColors[int(vPart + 0.5)];
if (sertCamo > 0.5 && vPart > 0.5 && vPart < 4.5) pcol *= multiCam(vRest);
bool slot = vRest.y > 1.600 && vRest.y < 1.667 && vRest.z > 0.02;   // the balaclava's eye slot
bool covered = !slot && (vPart < 0.5 || vPart > 7.5);                   // skin, brows, lips anywhere else
if (covered) pcol = neckColor;
diffuseColor.rgb *= pcol;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = covered ? 0.95 : vPart < 0.5 ? 0.56 : (vPart > 5.5 && vPart < 7.5 ? 0.24 : 0.9);');
  };
  m.customProgramCacheKey = () => 'partmat-sert-v1';
  m.userData.sertCamo = true;   // tells other camo patchers (swat_models camoBody) this body already has it
  return m;
}

const sertMatCache = new Map();
function camoMaterial(src, scale = 1.3, rough = 0.88) {
  const m = new THREE.MeshStandardMaterial({ name: src.name, color: 0xffffff, roughness: rough, metalness: 0 });
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;\n' + MULTICAM_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.rgb *= multiCam(vRest * ${scale.toFixed(2)});`);
  };
  m.customProgramCacheKey = () => 'sert-multicam-kit-v1';
  m.userData.sertCamo = true;
  return m;
}
function kitMaterial(src, spec, rough) {
  const key = src.name + ':' + spec + ':' + rough;
  if (!sertMatCache.has(key)) {
    let m;
    if (spec === 'camo') m = camoMaterial(src, 1.3, rough);
    else if (spec === 'goggles') m = new THREE.MeshStandardMaterial({ name: src.name, color: 0xd6e0e4, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.32, depthWrite: false });
    else if (spec === 'glasses') m = new THREE.MeshStandardMaterial({ name: src.name, color: 0x16191c, roughness: 0.06, metalness: 0.6 });
    else { m = src.clone(); m.color = new THREE.Color(spec); m.roughness = rough; m.metalness = 0; m.map = null; }
    sertMatCache.set(key, markShared(m));
  }
  return sertMatCache.get(key);
}

function makeSertPerson(look, shadows) {
  const H = A.human;
  const root = SkeletonUtils.clone(H.scene);
  shareSkeletons(root);
  const female = !!(look.female && H.hasF);
  const variant = SERT_KIT[look.sertVariant] ? look.sertVariant : 'multicam';
  const K = { ...SERT_KIT[variant] };
  if (look.sertFace != null) K.face = look.sertFace;
  if (look.sertCarrier === 'multicam') K.carrier = K.pouch = 'camo';
  else if (look.sertCarrier === 'black') K.carrier = K.pouch = 0x17181a;
  else if (look.sertCarrier === 'coyote') { K.carrier = 0x81613c; K.pouch = 0x7a5b39; }
  if (look.sertEyes) K.eyes = look.sertEyes;
  const want = new Set([...SERT_COMMON, female ? 'SERT_GlovesF' : 'SERT_Gloves', K.chest, K.shoulder + (female ? 'F' : ''), K.front]);
  const eyes = { glasses: 'SERT_Glasses', goggles: 'SERT_Goggles', 'goggles-up': 'SERT_GogglesUp' }[K.eyes];
  if (eyes) want.add(eyes);
  // remove (not just hide) the other body, the civilian accessories and every kit item not worn
  const body = root.getObjectByName(female ? 'BodyFMerged' : 'BodyMerged');
  const drop = [];
  root.traverse(o => {
    if (o.name === (female ? 'BodyMerged' : 'BodyFMerged') || ACCESSORIES.includes(o.name)) drop.push(o);
    else if (isKitRoot(o) && !want.has(o.name)) drop.push(o);
  });
  for (const o of drop) o.parent?.remove(o);
  // body: uniform, boots, face around the eyes; neck painted as the face cover; hands under gloves
  const bones = body.skeleton?.bones || [];
  body.material = sertBodyMaterial(bones.findIndex(b => b.name === 'handL'), bones.findIndex(b => b.name === 'handR'));
  const pc = body.material.userData.partColors.value;
  const set = (name, c) => pc[PARTS.indexOf(name)].set(c);
  const skin = look.sertSkin ?? 0xc68a62;
  const cloth = K.uniform === 'camo' ? 0xffffff : K.uniform;
  set('Skin', skin); set('Shirt', cloth); set('Sleeves', cloth); set('Pants', cloth); set('Lower', cloth); set('Shoes', K.boots);
  set('Eyes', 0xf2efe8); set('Iris', 0x3a2a1a); set('Brows', 0x2a1d14); set('Lips', new THREE.Color(skin).multiplyScalar(0.72).getHex()); set('Other', 0x888888);
  body.material.userData.sert.sertCamo.value = K.uniform === 'camo' ? 1 : 0;
  body.material.userData.sert.neckColor.value.set(K.face === 'camo' ? MC.pale : K.face);
  body.castShadow = shadows;
  // kit colours per variant
  root.traverse(o => {
    if (!o.isMesh || !/^SERT_/.test(o.name)) return;
    const src = o.material, slot = KIT_SLOT[src.name];
    if (slot) o.material = kitMaterial(src, K[slot], KIT_ROUGH[slot]);
    else if (src.name === 'SERT_Lens') o.material = kitMaterial(src, o.name.startsWith('SERT_Goggles') ? 'goggles' : 'glasses', 0.06);
    o.castShadow = shadows && !/Patch|Badge/.test(o.name);
  });
  // carbine in the right hand
  let carbine = root.getObjectByName('sert_carbine');
  if (carbine) {
    carbine.parent.remove(carbine);
    if (look.sertCarbine === false) carbine = null;
    else { finishCarbine(carbine, look.sertCarbine === 'tan' ? 'tan' : null, shadows); gripCarbine(root, carbine); }
  }
  return withActions(root, { carbine, sertVariant: variant, owned: { materials: [body.material] } });
}

// Right-hand grip for the carbine (bone + offset exported by tools/make_human.py as glTF extras).
export function gripCarbine(personRoot, carbine) {
  const u = carbine?.userData || {};
  const bone = personRoot.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(u.sert_grip_bone || 'hand.R'));
  if (!bone || !u.sert_grip_pos || !u.sert_grip_quat) return false;
  bone.add(carbine);
  carbine.position.fromArray(u.sert_grip_pos); carbine.quaternion.fromArray(u.sert_grip_quat); carbine.scale.set(1, 1, 1);
  return true;
}
function finishCarbine(c, finish, shadows = true) {
  c.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = shadows; o.frustumCulled = true;
    if (finish === 'tan' && o.material?.name === 'Rifle_Finish') o.material = kitMaterial(o.material, 'camo', 0.6);
  });
  c.visible = true;
  return c;
}
// A fresh QPS SERT carbine (AR-15/M4 pattern, 14.5" barrel, red dot, light, fore-grip, smoke mag).
// Local frame (glTF): origin at the pistol grip, muzzle along +Z, up +Y; userData has sert_grip_*,
// sert_muzzle, sert_vfg and sert_sight. opts.finish = 'tan' for a MultiCam-painted rifle.
export function makeCarbine(opts = {}) {
  const src = A.human?.carbine;
  if (!src) return null;
  return finishCarbine(src.clone(true), opts.finish, opts.shadows !== false);
}
