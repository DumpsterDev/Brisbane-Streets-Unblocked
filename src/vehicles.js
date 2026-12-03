import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { rnd, pick, shownOnlyMatrices } from './kit.js';
import { makeVehicleFromAsset, batchVehicles, setBusDoors } from './assets.js';
import { registerVehicle } from './vehicle-lights.js';

const VC = new THREE.MeshLambertMaterial({ vertexColors: true });
const geoCache = new Map();

function cbox(parts, w, h, d, x, y, z, color, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  parts.push(g);
}
function wheel(parts, r, w, x, y, z) {
  const g = new THREE.CylinderGeometry(r, r, w, 12).toNonIndexed();
  g.rotateZ(Math.PI / 2); g.translate(x, y, z);
  const n = g.attributes.position.count, a = new Float32Array(n * 3).fill(0.08);
  for (let i = 0; i < n; i++) if (Math.abs(g.attributes.position.getX(i) - x) > w / 2 - 0.01 && Math.hypot(g.attributes.position.getY(i) - y, g.attributes.position.getZ(i) - z) < r * 0.6) { a[i * 3] = a[i * 3 + 1] = a[i * 3 + 2] = 0.55; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  parts.push(g);
}

const GLASS = 0x1c2630, DARK = 0x202224, CHROME = 0xb0b4b8;
// All models face +z, origin at ground centre.
export function vehicleGeometry(type, color) {
  const k = type + ':' + color;
  if (geoCache.has(k)) return geoCache.get(k);
  const P = [];
  let len = 4.6, wid = 1.82;
  const lights = (L, y, w = wid) => {
    cbox(P, 0.35, 0.12, 0.05, -w / 2 + 0.3, y, L / 2 + 0.01, 0xfff6d8); cbox(P, 0.35, 0.12, 0.05, w / 2 - 0.3, y, L / 2 + 0.01, 0xfff6d8);
    cbox(P, 0.3, 0.14, 0.05, -w / 2 + 0.25, y, -L / 2 - 0.01, 0xc4161c); cbox(P, 0.3, 0.14, 0.05, w / 2 - 0.25, y, -L / 2 - 0.01, 0xc4161c);
    cbox(P, 0.6, 0.18, 0.04, 0, y - 0.05, -L / 2 - 0.02, 0xf0f0e0); // rego plate
  };
  if (type === 'sedan' || type === 'taxi' || type === 'police' || type === 'hatch') {
    len = type === 'hatch' ? 4.0 : 4.75;
    cbox(P, wid, 0.62, len, 0, 0.62, 0, color);
    cbox(P, wid + 0.02, 0.2, len + 0.04, 0, 0.36, 0, DARK);
    const cl = type === 'hatch' ? 2.3 : 2.5, cz = type === 'hatch' ? -0.35 : -0.15;
    cbox(P, wid - 0.16, 0.52, cl, 0, 1.19, cz, GLASS);
    cbox(P, wid - 0.22, 0.08, cl - 0.3, 0, 1.47, cz, color);
    cbox(P, wid - 0.1, 0.44, 0.12, 0, 1.15, cz + cl / 2 - 0.25, color);
    lights(len, 0.72);
    if (type === 'taxi') { // Black & White style cab: black with white roof sign
      cbox(P, 0.8, 0.22, 0.35, 0, 1.62, cz, 0xffffff);
      cbox(P, wid + 0.03, 0.12, len - 0.8, 0, 0.72, 0, 0xffffff);
    }
    if (type === 'police') { // QPS: white with blue & white Battenburg chequers, light bar
      for (let i = 0; i < 9; i++) {
        const z = -len / 2 + 0.35 + i * 0.5;
        cbox(P, wid + 0.03, 0.2, 0.5, 0, 0.8, z, i % 2 ? 0xffffff : 0x0d3b8c);
        cbox(P, wid + 0.03, 0.2, 0.5, 0, 0.6, z, i % 2 ? 0x0d3b8c : 0xffffff);
      }
      cbox(P, 1.2, 0.14, 0.3, -0.0, 1.58, cz, 0x222222);
    }
    wheel(P, 0.34, 0.24, -wid / 2 + 0.12, 0.34, len / 2 - 0.85); wheel(P, 0.34, 0.24, wid / 2 - 0.12, 0.34, len / 2 - 0.85);
    wheel(P, 0.34, 0.24, -wid / 2 + 0.12, 0.34, -len / 2 + 0.8); wheel(P, 0.34, 0.24, wid / 2 - 0.12, 0.34, -len / 2 + 0.8);
  } else if (type === 'suv') {
    len = 4.8; wid = 1.9;
    cbox(P, wid, 0.8, len, 0, 0.8, 0, color);
    cbox(P, wid + 0.02, 0.24, len + 0.04, 0, 0.45, 0, DARK);
    cbox(P, wid - 0.14, 0.62, 3.2, 0, 1.51, -0.3, GLASS);
    cbox(P, wid - 0.18, 0.1, 3.0, 0, 1.86, -0.35, color);
    cbox(P, 1.2, 0.05, 2.4, 0, 1.93, -0.35, CHROME);
    lights(len, 0.95, wid);
    for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) wheel(P, 0.4, 0.28, x * (wid / 2 - 0.14), 0.4, z * (len / 2 - 0.9));
  } else if (type === 'ute') { // dual-cab ute with a tray - very Queensland
    len = 5.3; wid = 1.9;
    cbox(P, wid, 0.72, 2.9, 0, 0.8, 1.2, color);
    cbox(P, wid, 0.22, len, 0, 0.42, 0, DARK);
    cbox(P, wid - 0.14, 0.6, 1.9, 0, 1.46, 0.75, GLASS);
    cbox(P, wid - 0.18, 0.08, 1.8, 0, 1.78, 0.75, color);
    cbox(P, wid, 0.12, 2.3, 0, 0.62, -1.5, 0x333333);
    cbox(P, 0.08, 0.5, 2.3, -wid / 2 + 0.04, 0.9, -1.5, color); cbox(P, 0.08, 0.5, 2.3, wid / 2 - 0.04, 0.9, -1.5, color);
    cbox(P, wid, 0.5, 0.08, 0, 0.9, -len / 2 + 0.04, color);
    cbox(P, wid - 0.1, 0.06, 0.06, 0, 1.9, 0.2, 0x111111); // roof rack
    lights(len, 0.85, wid);
    for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) wheel(P, 0.4, 0.28, x * (wid / 2 - 0.14), 0.4, z * (len / 2 - 0.95));
  } else if (type === 'bus' || type === 'glider') {
    len = 12.5; wid = 2.5;
    const body = type === 'glider' ? 0x1a4f9c : 0xf4f4f0;
    cbox(P, wid, 2.7, len, 0, 1.75, 0, body);
    cbox(P, wid + 0.02, 1.1, len - 1.2, 0, 2.2, -0.4, GLASS);
    cbox(P, wid + 0.02, 1.4, 0.05, 0, 2.05, len / 2 + 0.01, GLASS);
    if (type === 'bus') { cbox(P, wid + 0.03, 0.5, len, 0, 0.62, 0, 0x12398a); cbox(P, wid + 0.03, 0.12, len, 0, 0.94, 0, 0xf2c418); }
    else { cbox(P, wid + 0.03, 0.18, len, 0, 1.0, 0, 0x8a1c3a); }
    cbox(P, 1.8, 0.25, 0.04, 0, 3.0, len / 2 + 0.02, 0xff9a1a); // destination sign
    cbox(P, wid - 0.4, 0.3, 3, 0, 3.2, -2, 0xdddddd);            // roof pods
    cbox(P, 0.05, 2.0, 1.1, wid / 2 + 0.01, 1.3, len / 2 - 1.3, 0x333a40); // front door (kerb side = left = +x)
    cbox(P, 0.05, 2.0, 1.1, wid / 2 + 0.01, 1.3, -0.5, 0x333a40);
    lights(len, 0.6, wid);
    for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) wheel(P, 0.5, 0.35, x * (wid / 2 - 0.2), 0.5, z === 1 ? len / 2 - 2.6 : -len / 2 + 3.2);
  } else if (type === 'van') {
    len = 5.2; wid = 1.95;
    cbox(P, wid, 1.9, len - 1.1, 0, 1.35, -0.5, color);
    cbox(P, wid, 1.0, 1.1, 0, 0.85, len / 2 - 0.55, color);
    cbox(P, wid - 0.1, 0.6, 0.05, 0, 1.75, len / 2 - 1.08, GLASS);
    cbox(P, wid + 0.02, 0.22, len, 0, 0.35, 0, DARK);
    lights(len, 0.8, wid);
    for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) wheel(P, 0.36, 0.26, x * (wid / 2 - 0.14), 0.36, z * (len / 2 - 0.9));
  } else if (type === 'citycat') {
    len = 25; wid = 7;
    for (const s of [-1, 1]) cbox(P, 1.6, 1.3, len, s * 2.7, 0.3, 0, 0xf4f4f4);
    cbox(P, wid - 0.6, 0.4, len - 4, 0, 1.1, -0.5, 0xffffff);
    cbox(P, wid - 1.2, 2.2, len - 9, 0, 2.4, -1.5, 0xf6f6f6);
    cbox(P, wid - 1.18, 0.9, len - 9.2, 0, 2.6, -1.5, 0x22303c);
    cbox(P, wid - 1.1, 0.25, len - 8.8, 0, 1.4, -1.5, 0x1d58a7);
    cbox(P, wid - 1.4, 0.2, len - 10, 0, 3.6, -1.5, 0x1d58a7);
    cbox(P, 3, 1.1, 2.4, 0, 4.2, 3.5, 0xffffff); // wheelhouse
    cbox(P, 3.02, 0.5, 2.3, 0, 4.4, 3.5, 0x22303c);
  }
  const g = mergeGeometries(P, false);
  g.computeBoundingSphere();
  const out = { g, len, wid };
  geoCache.set(k, out);
  return out;
}

// Every road vehicle made here gets a light state and its lamps drawn (src/vehicle-lights.js; not the CityCats).
export function makeVehicleMesh(type, color, look = null) {   // (look: the online room's look number 0-15 - src/sim/carlook.js: the same model, paint and fit-out on every screen)
  const m = shownOnlyMatrices(makeVehicleMeshRaw(type, color, look));   // (hidden LOD meshes / parts: no per-frame matrices)
  m.userData.drawn = type;   // (what it was made as: the online contract's two-client check reads it - src/multiplayer/drawn.js modelOf)
  return type === 'citycat' ? m : registerVehicle(m, type);
}
function makeVehicleMeshRaw(type, color, look = null) {
  const a = makeVehicleFromAsset(type, color, undefined, look);
  if (a) return a;
  const { g, len, wid } = vehicleGeometry(type, color);
  const m = new THREE.Mesh(g, VC);
  m.castShadow = true; m.receiveShadow = false;
  m.userData = { len, wid };
  if (type === 'police') { // flashing red/blue
    const red = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.25), new THREE.MeshBasicMaterial({ color: 0xff1a1a }));
    const blue = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.25), new THREE.MeshBasicMaterial({ color: 0x1a4dff }));
    red.position.set(-0.32, 1.7, -0.15); blue.position.set(0.32, 1.7, -0.15);
    m.add(red, blue); m.userData.beacons = [red, blue];
    m.userData.owned = [red.geometry, red.material, blue.geometry, blue.material];   // (this car's own: assets.js disposeVehicle)
  }
  return m;
}

// AI traffic runs on the real Brisbane lane graph: src/osm/traffic.js (same public API as the old grid Traffic).
export { Traffic } from './osm/traffic.js';
