// The e-bike kids' full-face motocross helmet: the REAL helmet cut out of the owner's reference model (2026-10-25,
// "output_mesh_pbr (5).glb": four kids in black MX lids with the balaclava under them), decimated to ~700 triangles
// with its colour baked to a 256 px KTX2 texture (scratchpad cut_helmet.py -> assets/_original/kid_helmet.glb ->
// tools/compress_models.mjs -> assets/kid_helmet.glb, 46 KB). One shared geometry and material for every kid. The
// helmet is normalised to 1 unit high, centred, facing +z; it is hung on the head bone the way src/delivery.js hangs
// the delivery riders' dome (measured in the rest pose, kept in the bone's own space, so it follows every clip).
// Until it has loaded (and in the headless tests) nothing is attached; the kids wear it as soon as it arrives.
import * as THREE from '../vendor/three/three.module.js';

const URL = 'assets/kid_helmet.glb';
const HEIGHT = 0.34;             // m: the helmet's height on a body of scale 1 (roomy: the kid's head fits inside the full-face shell)
const UP = 0.078, FWD = 0.05;     // m: its centre above / ahead of the head bone (at body scale 1): the eye window at the eyes, the chin bar over the mouth
let model = null, loading = null;
const waiting = new Set();       // Humans that want one before it has loaded
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

function load() {
  if (loading || typeof document === 'undefined') return;
  loading = (async () => {
    let gltfLoader; try { ({ gltfLoader } = await import('./gltf.js')); } catch { return; }
    gltfLoader().load(URL, g => {
      let mesh = null; g.scene.updateMatrixWorld(true);
      g.scene.traverse(o => { if (!mesh && o.isMesh) mesh = o; });
      if (!mesh) return;
      const geo = mesh.geometry.clone(); geo.applyMatrix4(mesh.matrixWorld); geo.computeBoundingBox();
      const c = geo.boundingBox.getCenter(V3(0, 0, 0)); geo.translate(-c.x, -c.y, -c.z);
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      const mat = mesh.material; mat.roughness = 0.32; mat.metalness = 0.1;
      model = { geo, mat, h: geo.boundingBox.max.y - geo.boundingBox.min.y || 1 };
      for (const h of waiting) if (!h.disposed && h._glb && h._mxWant) h._mx = attachMxHelmet(h);
      waiting.clear();
    }, undefined, e => console.warn('[mxhelmet] ' + URL + ' failed', e));
  })();
}

/** hang the helmet on this Human's head bone (its rig must be there: h._glb) -> the mesh, or null (not loaded yet) */
export function attachMxHelmet(h) {
  if (!h._glb) return null;
  if (!model) { load(); waiting.add(h); return null; }
  let head = null;
  h._glb.root.traverse(o => { if (!head && o.isBone && /^head$/i.test(o.name)) head = o; });
  if (!head) return null;
  const p = h.root.position.clone(), r = h.root.rotation.clone();   // (Euler back as it was: see src/delivery.js onCrowd)
  h.root.position.set(0, 0, 0); h.root.rotation.set(0, 0, 0); h.root.updateMatrixWorld(true);
  const bs = h.body?.scale?.x ?? 1, hp = head.getWorldPosition(V3(0, 0, 0));
  const want = hp.add(V3(0, UP * bs, FWD * bs));
  const inv = head.matrixWorld.clone().invert();
  const m = new THREE.Mesh(model.geo, model.mat);
  m.position.copy(want.applyMatrix4(inv));
  m.quaternion.copy(head.getWorldQuaternion(new THREE.Quaternion()).invert());
  m.scale.setScalar(HEIGHT / model.h * bs / (head.getWorldScale(V3(0, 0, 0)).x || 1));
  m.castShadow = false; m.name = 'MxHelmet';
  head.add(m);
  // the head itself hides under it (the scan's helmet carries the face behind the visor): the hair would poke through
  h.root.position.copy(p); h.root.rotation.copy(r);
  return m;
}
export function removeMxHelmet(h) {
  if (!h) return;
  waiting.delete(h);
  const m = h._mx; if (m) { m.parent?.remove(m); h._mx = null; }
}
/** a kid who wears one: on the rig now (or when it loads), and again whenever the GPU crowd hands the rig back */
export function wearMxHelmet(h, look) {
  removeMxHelmet(h);
  h._mxWant = true;
  h._mx = h._glb ? attachMxHelmet(h) : null;
  if (!model) load();
  // (in the crowd, far off: a black cap stands in for the lid; the backpack is the crowd's)
  h.crowdLook = { ...look, hat: 0x121212, hatType: 'cap', hood: null, backpack: look.backpack ?? 0x141414 };
  h.onCrowd = (hh, going) => {
    if (going) { removeMxHelmet(hh); return; }
    hh._glb?.root?.getObjectByName('BodyMerged')?.skeleton?.pose();   // (a spare rig keeps its last pose: the rest pose first)
    hh._mx = attachMxHelmet(hh);
  };
}
export function unwearMxHelmet(h) {
  removeMxHelmet(h);
  if (h) { h._mxWant = false; h.onCrowd = null; h.crowdLook = null; }
}
