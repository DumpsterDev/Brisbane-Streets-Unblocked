// Loading a ferry's GLB model (the CityCat's, the KittyCat's): one shared path for the boats made from the owner's
// Atlas models (tools/boats/). The procedural model (src/ferry/model.js, src/ferry/kittycat.js) is drawn until the GLB
// has arrived, and stays if it never does (a 404, no WebGL decoder, headless tests): the boats swap their near / far
// meshes in place once it is here (swap only while nobody stands on that boat: src/ferry/index.js).
//
//   loadBoatGLB(url)      -> Promise<{ scene, extras } | null>   one load per url (src/gltf.js: Meshopt, KTX2, the
//                            phone tiers <name>.1k.glb / <name>.512.glb), the scene's meshes marked shared (never
//                            disposed with a boat); extras: the model's glTF scene extras (anchors measured at build)
//   glbBoat(url)          -> the loaded { scene, extras } or null (not asked for / not here yet / failed)
//   BOAT_MODEL_PROC       ?ferrymodel=proc: the procedural boats only (to compare), never the GLBs
//   boatMaterial(m)       the GLB's material set up for a boat you walk inside: both sides drawn, the inside faces
//                         (backs of the shell) a little darker, so a cabin seen from within reads as an interior
import * as THREE from '../../vendor/three/three.module.js';

export const BOAT_MODEL_PROC = typeof location !== 'undefined' && /[?&]ferrymodel=proc\b/.test(location.search || '');
const HEADLESS = typeof window === 'undefined' || typeof document === 'undefined';

const cache = new Map();   // url -> { p: Promise, v: result | null }
let BASE = '';
/** a page that isn't at the game's root (tools/boats/viewer.html): where 'assets/...' is from there, e.g. '../../' */
export function setBoatBase(b) { BASE = b || ''; }
export function loadBoatGLB(url) {
  let c = cache.get(url);
  if (c) return c.p;
  c = { p: null, v: null };
  cache.set(url, c);
  if (BOAT_MODEL_PROC || HEADLESS) { c.p = Promise.resolve(null); return c.p; }
  c.p = (async () => {
    try {
      const { gltfLoader } = await import('../gltf.js');
      const g = await new Promise(res => gltfLoader().load(BASE + url, res, undefined, () => res(null)));
      if (!g?.scene) return null;
      const { markTreeShared } = await import('../assets.js');
      markTreeShared(g.scene);
      c.v = { scene: g.scene, extras: g.scene.userData || {} };
      return c.v;
    } catch (err) { console.warn('boat model', url, err); return null; }
  })();
  return c.p;
}
export const glbBoat = url => cache.get(url)?.v || null;

const done = new WeakSet();
export function boatMaterial(m) {
  if (!m || done.has(m)) return m;
  done.add(m);
  m.side = THREE.DoubleSide;
  // (the backs of the shell: seen from inside the cabin, or through an opening; darker, as an interior in shade)
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n  if (!gl_FrontFacing) diffuseColor.rgb *= 0.62;');
  };
  m.customProgramCacheKey = () => 'boat-glb-v1';
  m.needsUpdate = true;
  return m;
}
