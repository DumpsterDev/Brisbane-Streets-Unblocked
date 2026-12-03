// The e-bike models (2026-10-24, the owner's two AI-generated meshes, converted by tools/ebikes/make_ebikes.py):
//   assets/ebikes/delivery.glb   the delivery riders' moped-style fat e-bike (bench seat, rack, round headlight)
//   assets/ebikes/kid.glb        the street kids' dirt-style fat e-bike (high seat, side panels, number board)
// Each is ONE mesh with one material: a 1024 atlas (colour; the alpha is 1 where the game paints the frame, 0.5 on
// the rest, 0 where the spoke discs are see-through) and an ORM map (G roughness, B metalness), ~29k triangles. The
// vertices carry _CRANK marks (loaded as the 'crank' attribute): 1 a crank arm, 2 a pedal, 3 the front wheel, 4 the
// rear wheel - the bike's vertex shader turns them (src/bikeseat.js bikeMaterial): the cranks about the bottom bracket,
// the pedals carried round level, the wheels about their axles by the distance rolled. Frames: facing +z, +x the
// rider's left, origin on the ground under the rider, the rear axle at z = rearZ (the same place as on the procedural
// bikes they replace, so the wheelie pivot and the seat point are unchanged). The numbers below were measured from
// the meshes (tools/ebikes/*_numbers.json).
// Until a model has loaded (and in the headless tests, where no GLB loads) the procedural bikes draw as before
// (src/delivery.js bikeGeo, src/streetlife/vehicles.js buildEbike); the fleets swap over when it arrives.
import * as THREE from '../vendor/three/three.module.js';

export const EBIKE_MODELS = {
  delivery: {
    url: 'assets/ebikes/delivery.glb', wheelR: 0.281, rearZ: -0.41, frontZ: 0.68, bb: [0.231, 0.005], crank: 0.193, pedalX: 0.189,
    seatTop: 0.775, grip: [0.417, 0.929, 0.432], lamp: [0, 0.56, 0.81], rackTop: 0.81, length: [-0.69, 0.965],
    // the rider on it (src/bikeseat.js BIKE_FITS): a low bench seat, wide low bars
    fit: { off: [0, 0.24, 0], hip: [0, 0.855, -0.12], hipStop: [-0.06, 0.83, -0.11], pitch: 0.42, pitchStop: 0.3,
      bb: [0.231, 0.005], crank: 0.193, pedalX: 0.189, pedalTop: 0.01, throttle: true, grip: [0.417, 0.929, 0.432], foot: [-0.4, 0.0], lean: 0.24 },
  },
  kid: {
    url: 'assets/ebikes/kid.glb', wheelR: 0.292, rearZ: -0.55, frontZ: 0.62, bb: [0.343, -0.085], crank: 0.160, pedalX: 0.166,
    seatTop: 0.836, grip: [0.328, 0.984, 0.314], lamp: [0, 0.55, 0.78], rackTop: 0, length: [-0.845, 0.913],
    fit: { off: [0, 0.30, 0], hip: [0, 0.916, -0.1], hipStop: [-0.06, 0.89, -0.09], pitch: 0.5, pitchStop: 0.35,
      bb: [0.343, -0.085], crank: 0.160, pedalX: 0.166, pedalTop: 0.01, throttle: true, grip: [0.328, 0.984, 0.314], foot: [-0.4, 0.0], lean: 0.24 },
  },
};

export const SCALE = 1.18;   // drawn size over the modelled size (both bikes; the fits and axles follow, scaledModel below)
const LENGTHS = new Set(['wheelR', 'rearZ', 'frontZ', 'bb', 'crank', 'pedalX', 'seatTop', 'grip', 'lamp', 'rackTop', 'length', 'off', 'hip', 'hipStop', 'pedalTop', 'foot']);
/** the model's numbers (and its fit's) multiplied by s: every length; not url, pitch, lean, throttle */
export function scaledModel(M, s) {
  const out = {};
  for (const [k, v] of Object.entries(M)) {
    if (k === 'fit') out[k] = scaledModel(v, s);
    else if (LENGTHS.has(k)) out[k] = Array.isArray(v) ? v.map(x => x * s) : v * s;
    else out[k] = v;
  }
  return out;
}
const loaded = {};           // kind -> { geo, maps } once its GLB is in
const waiting = {};          // kind -> [callbacks]
let started = false, loadP = null;

/** the loaded model's geometry (with the 'crank' attribute) and maps, or null until it has arrived */
export function ebikeModel(kind) { return loaded[kind] || null; }
/** fn(kind, model) when (or if already) the model is in */
export function onEbikeModel(kind, fn) {
  if (loaded[kind]) { fn(kind, loaded[kind]); return; }
  (waiting[kind] || (waiting[kind] = [])).push(fn);
}

function adopt(kind, gltf) {
  let mesh = null;
  gltf.scene.traverse(o => { if (!mesh && o.isMesh) mesh = o; });
  if (!mesh) return false;
  const geo = mesh.geometry, mat = mesh.material;
  const marks = geo.attributes._crank || geo.attributes._CRANK;
  if (!marks) { console.warn('[ebikes] ' + kind + ': no _CRANK marks'); return false; }
  geo.setAttribute('crank', marks); geo.deleteAttribute(marks === geo.attributes._crank ? '_crank' : '_CRANK');
  if (geo.attributes.color) geo.deleteAttribute('color');
  // the bikes drawn bigger than modelled (2026-10-25, the owner: "they seem so small"): the mesh and every measured
  // number with it - wheels, axles, seat, grips, lamp, rack, length, and the rider's fit (the seat point rises, the
  // reach to the bars and pedals grows), so the rider sits on the bigger bike as before, just higher and longer
  geo.scale(SCALE, SCALE, SCALE);
  geo.computeBoundingSphere();
  const maps = { map: mat.map || null, roughnessMap: mat.roughnessMap || null, metalnessMap: mat.metalnessMap || null };
  if (maps.map) { maps.map.colorSpace = THREE.SRGBColorSpace; maps.map.anisotropy = 4; }
  loaded[kind] = { geo, maps, M: scaledModel(EBIKE_MODELS[kind], SCALE) };
  const fns = waiting[kind] || []; waiting[kind] = [];
  for (const fn of fns) { try { fn(kind, loaded[kind]); } catch (e) { console.warn('[ebikes] ' + kind, e); } }
  return true;
}

/** start loading both models (once; after the renderer and KTX2 loader exist: called from the fleets / delivery setup) */
export function loadEbikeModels() {
  if (started) return loadP;
  started = true;
  loadP = (async () => {
    let gltfLoader;
    try { ({ gltfLoader } = await import('./gltf.js')); } catch { return; }
    await Promise.all(Object.entries(EBIKE_MODELS).map(([kind, M]) => new Promise(res => {
      try { gltfLoader().load(M.url, g => { try { adopt(kind, g); } catch (e) { console.warn('[ebikes] ' + kind, e); } res(); }, undefined, () => res()); }
      catch { res(); }
    })));
  })();
  return loadP;
}
