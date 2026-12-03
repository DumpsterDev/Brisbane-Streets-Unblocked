import * as THREE from '../vendor/three/three.module.js';
import { makeVehicleFromAsset, setBakedLamps } from './assets.js';

// the deck's wordmark: no brand, just SCOOTER (the owner, 2026-10-30). Drawn here, not in src/textures.js, which the
// baked city's fingerprint reads (tools/bake/lib/fingerprint.mjs): a scooter's paint is no reason to re-bake the city
function deckTex() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = '#1c1c1c'; g.fillRect(0, 0, 128, 32);
  g.fillStyle = '#34d52f'; g.font = 'bold 15px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('SCOOTER', 64, 17);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.userData.freeCanvas = true;   // (painted once: on an iPhone the canvas goes once it's uploaded, src/phonemem.js)
  return t;
}

const LIME = 0x2fd12a, WHITE = 0xf2f4f2, BLACK = 0x161616, GREY = 0x55595e;
const mats = {};
const m = c => mats[c] || (mats[c] = new THREE.MeshLambertMaterial({ color: c }));
let logoMat = null;

function add(g, geo, color, x, y, z, rx = 0, ry = 0, rz = 0) {
  const mesh = new THREE.Mesh(geo, typeof color === 'number' ? m(color) : color);
  mesh.position.set(x, y, z); mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  g.add(mesh);
  return mesh;
}

// Lime Gen 4 style e-scooter, facing +z, origin on the ground between the wheels.
export function makeScooter() {
  const asset = makeVehicleFromAsset('scooter', 0xffffff);
  if (asset) {
    const root = new THREE.Group(), body = new THREE.Group();
    asset.traverse(o => { if (o.isMesh) o.castShadow = true; });
    setBakedLamps(asset, '0000');   // (parked: its lamp lenses unlit; the ridden rig's are on: src/limeride.js)
    body.add(asset); root.add(body);
    // asset: the baked parked scooter (kickstand down); src/limeride.js hides it and swaps in an articulated copy
    // (steering stem, spinning wheels, folding stand) for the one the player rides
    root.userData = { body, stand: new THREE.Object3D(), headlight: null, asset, drawn: 'lime' };   // (drawn: src/multiplayer/drawn.js modelOf)
    return root;
  }
  logoMat ??= new THREE.MeshLambertMaterial({ map: deckTex() });
  const root = new THREE.Group();
  const g = new THREE.Group(); root.add(g);
  const wheel = new THREE.CylinderGeometry(0.13, 0.13, 0.07, 16); wheel.rotateZ(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.07, 0.07, 0.075, 12); rim.rotateZ(Math.PI / 2);
  add(g, wheel, BLACK, 0, 0.13, 0.5); add(g, rim, GREY, 0, 0.13, 0.5);
  add(g, wheel, BLACK, 0, 0.13, -0.47); add(g, rim, GREY, 0, 0.13, -0.47);
  // deck with battery underneath
  add(g, new THREE.BoxGeometry(0.2, 0.09, 0.82), WHITE, 0, 0.19, 0);
  add(g, new THREE.BoxGeometry(0.19, 0.012, 0.74), BLACK, 0, 0.24, -0.02);
  add(g, new THREE.BoxGeometry(0.21, 0.03, 0.82), LIME, 0, 0.16, 0);
  const logo = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.04), logoMat); logo.rotation.x = -Math.PI / 2; logo.rotation.z = Math.PI / 2; logo.position.set(0, 0.247, -0.05); g.add(logo);
  // rear fender + tail light
  add(g, new THREE.BoxGeometry(0.1, 0.03, 0.26), LIME, 0, 0.28, -0.46, -0.25);
  add(g, new THREE.BoxGeometry(0.06, 0.03, 0.02), 0xdd1111, 0, 0.23, -0.43);
  // neck & stem
  add(g, new THREE.BoxGeometry(0.1, 0.18, 0.1), WHITE, 0, 0.27, 0.42, 0.35);
  const stem = new THREE.CylinderGeometry(0.035, 0.045, 1.02, 10);
  add(g, stem, LIME, 0, 0.78, 0.53, 0.12);
  add(g, new THREE.CylinderGeometry(0.05, 0.05, 0.08, 10), WHITE, 0, 0.45, 0.49, 0.12);
  const logo2 = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.04), logoMat); logo2.position.set(0, 0.75, 0.59); logo2.rotation.set(-0.12, 0, Math.PI / 2); g.add(logo2);
  // front fork + fender
  add(g, new THREE.BoxGeometry(0.06, 0.2, 0.04), GREY, 0.045, 0.2, 0.5); add(g, new THREE.BoxGeometry(0.06, 0.2, 0.04), GREY, -0.045, 0.2, 0.5);
  add(g, new THREE.BoxGeometry(0.1, 0.03, 0.24), LIME, 0, 0.3, 0.52, 0.2);
  // handlebar, grips, display, bell, headlight, basket-less
  add(g, new THREE.BoxGeometry(0.56, 0.035, 0.035), BLACK, 0, 1.27, 0.59);
  add(g, new THREE.CylinderGeometry(0.022, 0.022, 0.12, 8), GREY, 0.31, 1.27, 0.59, 0, 0, Math.PI / 2);
  add(g, new THREE.CylinderGeometry(0.022, 0.022, 0.12, 8), GREY, -0.31, 1.27, 0.59, 0, 0, Math.PI / 2);
  add(g, new THREE.BoxGeometry(0.14, 0.04, 0.1), BLACK, 0, 1.3, 0.57, -0.4);
  add(g, new THREE.BoxGeometry(0.1, 0.005, 0.06), 0x88ddff, 0, 1.322, 0.565, -0.4);
  add(g, new THREE.CylinderGeometry(0.018, 0.018, 0.02, 8), 0xd8d8d8, -0.2, 1.3, 0.59);
  const hl = add(g, new THREE.CylinderGeometry(0.03, 0.03, 0.02, 10), new THREE.MeshBasicMaterial({ color: 0xffffee }), 0, 1.12, 0.63, Math.PI / 2 + 0.12);
  // kickstand
  const stand = add(g, new THREE.BoxGeometry(0.02, 0.02, 0.2), GREY, 0.11, 0.06, -0.05, 0.5, 0.4);
  root.userData = { body: g, stand, headlight: hl };
  return root;
}
