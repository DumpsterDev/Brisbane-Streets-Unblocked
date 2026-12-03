import * as THREE from '../vendor/three/three.module.js';
import { box, boxMM, cyl, sphere, beam, sr, signPlane } from './kit.js';

function blob(r, x, y, z, sy = 0.75, detail = 1) {
  const g = new THREE.IcosahedronGeometry(r, detail);
  g.scale(1, sy, 1);
  // roughen the silhouette a little
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 1 + (Math.sin(p.getX(i) * 3.1 + p.getZ(i) * 2.3) * 0.08);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  g.translate(x, y, z);
  return g;
}

// Canopy = darker core + alpha leaf cards whose normals point outwards (soft, leafy shading).
export function leafy(B, key, r, x, y, z, sy = 0.75) {
  B.add(key, blob(r * 0.7, x, y, z, sy));
  const n = Math.max(6, Math.min(28, Math.round(r * r * 2.4)));
  for (let i = 0; i < n; i++) {
    const u = sr(-0.7, 1), th = sr(0, 6.283), rr = Math.sqrt(1 - u * u), k = sr(0.55, 0.95);
    const px = x + Math.cos(th) * rr * r * k, py = y + u * r * sy * k, pz = z + Math.sin(th) * rr * r * k;
    const size = r * sr(0.95, 1.45);
    const g = new THREE.PlaneGeometry(size, size);
    g.rotateX(sr(-1.2, 1.2)); g.rotateY(sr(0, 6.283)); g.rotateZ(sr(-0.5, 0.5));
    g.translate(px, py, pz);
    const P = g.attributes.position, N = g.attributes.normal;
    for (let j = 0; j < P.count; j++) {
      const nx = P.getX(j) - x, ny = (P.getY(j) - y) / Math.max(sy, 0.3) + r * 0.3, nz = P.getZ(j) - z, l = Math.hypot(nx, ny, nz) || 1;
      N.setXYZ(j, nx / l, ny / l, nz / l);
    }
    B.add('leaf_' + key, g);
  }
}

// ---------- trees ----------
export function streetTree(B, col, x, z, s = 1, y = 0.15) {
  B.add('trunk', cyl(0.14 * s, 0.2 * s, 3.4 * s, x, y, z, 6));
  const leaf = sr() < 0.5 ? 'tree' : 'tree2';
  leafy(B, leaf, 2.4 * s, x, y + 5 * s, z);
  leafy(B, leaf, 1.8 * s, x + 1.2 * s, y + 4.4 * s, z + 0.6 * s);
  leafy(B, leaf, 1.7 * s, x - 1.1 * s, y + 4.6 * s, z - 0.8 * s);
  col?.addCircle(x, z, 0.25, 3);
}
export function jacaranda(B, col, x, z, s = 1, y = 0.15) {
  B.add('trunk', cyl(0.18 * s, 0.28 * s, 2.6 * s, x, y, z, 6));
  B.add('trunk', beam([x, y + 2.4 * s, z], [x + 1.4 * s, y + 4.6 * s, z + 0.4 * s], 0.22 * s));
  B.add('trunk', beam([x, y + 2.4 * s, z], [x - 1.2 * s, y + 4.4 * s, z - 0.6 * s], 0.22 * s));
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2 + sr(0, 1);
    leafy(B, i % 3 === 2 ? 'tree' : 'jacaranda', sr(1.6, 2.3) * s, x + Math.cos(a) * 2 * s, y + sr(4.8, 6) * s, z + Math.sin(a) * 2 * s, 0.55);
  }
  leafy(B, 'jacaranda', 2.2 * s, x, y + 6.2 * s, z, 0.5);
  col?.addCircle(x, z, 0.3, 3);
}
export function fig(B, col, x, z, s = 1, y = 0.15) { // Moreton Bay fig: huge, low, buttressed
  B.add('figTrunk', cyl(0.9 * s, 1.4 * s, 5 * s, x, y, z, 9));
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * Math.PI * 2;
    B.add('figTrunk', beam([x + Math.cos(a) * 2.2 * s, y, z + Math.sin(a) * 2.2 * s], [x + Math.cos(a) * 0.5 * s, y + 3 * s, z + Math.sin(a) * 0.5 * s], 0.6 * s, 0.25 * s));
    B.add('figTrunk', beam([x, y + 4.5 * s, z], [x + Math.cos(a + 0.4) * 5 * s, y + 7.5 * s, z + Math.sin(a + 0.4) * 5 * s], 0.5 * s));
  }
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * Math.PI * 2, r = sr(3, 7) * s;
    leafy(B, 'fig', sr(3.2, 4.4) * s, x + Math.cos(a) * r, y + sr(8, 10.5) * s, z + Math.sin(a) * r, 0.55);
  }
  leafy(B, 'fig', 5 * s, x, y + 11 * s, z, 0.6);
  // aerial roots
  for (let i = 0; i < 6; i++) {
    const a = sr(0, 6.28), r = sr(2.5, 5) * s;
    B.add('figTrunk', cyl(0.06, 0.08, 6 * s, x + Math.cos(a) * r, y + 1.5 * s, z + Math.sin(a) * r, 4));
  }
  col?.addCircle(x, z, 1.5 * s, 6);
}
export function palm(B, col, x, z, h = 10, y = 0.15) {
  const lean = [sr(-0.8, 0.8), sr(-0.8, 0.8)];
  let px = x, pz = z, py = y;
  const segs = 5;
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    const nx = x + lean[0] * t * t * 2, nz = z + lean[1] * t * t * 2, ny = y + h * t;
    B.add('palmTrunk', beam([px, py, pz], [nx, ny, nz], 0.34 - t * 0.08));
    px = nx; py = ny; pz = nz;
  }
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * Math.PI * 2 + sr(0, 0.5);
    const g = new THREE.PlaneGeometry(1.4, 4.8);
    g.translate(0, 2.4, 0);
    g.rotateX(Math.PI / 2 + sr(0.05, 0.6)); // fronds droop below the crown
    g.rotateY(a);
    g.translate(px, py, pz);
    B.add('frond', g);
  }
  B.add('palmTrunk', sphere(0.45, px, py, pz, 0));
  col?.addCircle(x, z, 0.35, 5);
}
export function bottleTree(B, col, x, z, s = 1, y = 0.15) { // Queensland bottle tree
  const g = new THREE.LatheGeometry([
    new THREE.Vector2(0.01, 0), new THREE.Vector2(0.9, 0), new THREE.Vector2(1.25, 1.2), new THREE.Vector2(1.1, 2.6),
    new THREE.Vector2(0.55, 3.8), new THREE.Vector2(0.3, 4.6), new THREE.Vector2(0.01, 4.8)].map(v => v.multiplyScalar(s)), 10);
  g.translate(x, y, z);
  B.add('figTrunk', g);
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * 6.28;
    B.add('trunk', beam([x, y + 4.3 * s, z], [x + Math.cos(a) * 1.8 * s, y + 5.8 * s, z + Math.sin(a) * 1.8 * s], 0.14 * s));
    leafy(B, 'bottle', 1.2 * s, x + Math.cos(a) * 1.9 * s, y + 6.1 * s, z + Math.sin(a) * 1.9 * s, 0.6);
  }
  col?.addCircle(x, z, 1.1 * s, 4);
}

// ---------- street furniture ----------
// Street light at the kerb; (ax,az) = unit vector pointing out over the road.
export const LAMPS = [];
// When the Blender prop pack is loaded, furniture is recorded as placements and instanced later.
export const PLACE = { fn: null };
export function streetLight(B, col, x, z, ax, az, y = 0.15) {
  LAMPS.push({ x: x + ax * 2.9, z: z + az * 2.9, y });
  if (PLACE.fn) { PLACE.fn('street_light', x, y, z, Math.atan2(ax, az)); col?.addCircle(x, z, 0.18, 9); return; }
  B.add('pole', cyl(0.09, 0.14, 9, x, y, z, 6));
  B.add('pole', beam([x, y + 8.7, z], [x + ax * 2.6, y + 9.1, z + az * 2.6], 0.12));
  B.add('darkGrey', box(0.9, 0.18, 0.4, x + ax * 2.9, y + 9.05, z + az * 2.9, Math.atan2(ax, az) + Math.PI / 2));
  B.add('lampGlow', box(0.7, 0.04, 0.3, x + ax * 2.9, y + 8.94, z + az * 2.9, Math.atan2(ax, az) + Math.PI / 2));
  col?.addCircle(x, z, 0.18, 9);
}
export function bin(B, col, x, z, y = 0.15) {
  if (PLACE.fn) { PLACE.fn(sr() < 0.4 ? 'bin_recycle' : 'bin', x, y, z, sr(0, 6.28)); col?.addCircle(x, z, 0.35, 1.1); return; }
  B.add('chrome', cyl(0.3, 0.28, 0.95, x, y, z, 10));
  B.add('darkGrey', cyl(0.33, 0.33, 0.12, x, y + 0.95, z, 10));
  col?.addCircle(x, z, 0.33, 1.1);
}
export function bench(B, col, x, z, ry, y = 0.15) {
  if (PLACE.fn) { PLACE.fn('bench', x, y, z, ry); col?.addCircle(x, z, 0.6, 0.8); return; }
  const c = Math.cos(ry), s = Math.sin(ry);
  const P = (dx, dz) => [x + dx * c + dz * s, z - dx * s + dz * c];
  for (const dx of [-0.8, 0.8]) { const [px, pz] = P(dx, 0); B.add('darkGrey', box(0.08, 0.45, 0.5, px, y + 0.22, pz, ry)); }
  for (let k = 0; k < 3; k++) { const [px, pz] = P(0, -0.2 + k * 0.2); B.add('timber', box(1.9, 0.05, 0.14, px, y + 0.47, pz, ry)); }
  { const [px, pz] = P(0, -0.3); B.add('timber', box(1.9, 0.35, 0.05, px, y + 0.72, pz, ry)); }
  col?.addCircle(x, z, 0.6, 0.8);
}
// Bus shelter facing the road; (nx,nz) = direction towards the road.
export function busShelter(B, col, x, z, nx, nz, y = 0.15) {
  const ry = Math.atan2(nx, nz); // local +z points at the road
  const c = Math.cos(ry), s = Math.sin(ry);
  const P = (dx, dz) => [x + dx * c + dz * s, z - dx * s + dz * c];
  if (PLACE.fn) {
    PLACE.fn('bus_shelter', x, y, z, ry);
    const [fx, fz] = P(-3.2, 1.2); PLACE.fn('bus_stop_sign', fx, y, fz, ry);
    col?.addBox(x - 2.4, x + 2.4, z - 1, z + 1, 2.7);
    return P(0, 0.5);
  }
  const q = (w, h, d, dx, dy, dz, key) => { const [px, pz] = P(dx, dz); B.add(key, box(w, h, d, px, y + dy, pz, ry)); };
  q(4.2, 0.12, 1.8, 0, 2.65, 0, 'darkGrey');
  q(4.2, 2.3, 0.05, 0, 1.35, -0.85, 'glass');
  q(0.05, 2.3, 1.4, -2.05, 1.35, -0.2, 'glass');
  q(1.3, 2.3, 0.25, 2.05, 1.35, -0.2, 'white');            // lit advert box
  q(0.1, 2.6, 0.1, -2.05, 1.3, 0.8, 'pole'); q(0.1, 2.6, 0.1, 1.4, 1.3, 0.8, 'pole');
  q(2.4, 0.06, 0.4, -0.3, 0.5, -0.55, 'chrome');
  // stop flag on its own pole at the kerb
  const [fx, fz] = P(-2.8, 1.2);
  B.add('pole', cyl(0.05, 0.05, 3, fx, y, fz, 6));
  B.add('busSign', signPlane(0.55, 0.75, [0, 0, 1, 1], fx, y + 2.6, fz, ry + Math.PI / 2));
  B.add('busSign', signPlane(0.55, 0.75, [0, 0, 1, 1], fx, y + 2.6, fz, ry - Math.PI / 2));
  const [ax, az] = P(0, -0.8), [bx, bz] = P(0, 0);
  col?.addBox(Math.min(ax, bx) - 2.2 * Math.abs(c) - 0.1, Math.max(ax, bx) + 2.2 * Math.abs(c) + 0.1, Math.min(az, bz) - 2.2 * Math.abs(s) - 0.1, Math.max(az, bz) + 2.2 * Math.abs(s) + 0.1, 2.7);
  return P(0, 0.5);
}
export function bollard(B, col, x, z, y = 0.15) {
  if (PLACE.fn) { PLACE.fn('bollard', x, y, z, 0); col?.addCircle(x, z, 0.14, 1); return; }
  B.add('darkGrey', cyl(0.12, 0.12, 0.9, x, y, z, 8));
  B.add('yellow', cyl(0.125, 0.125, 0.08, x, y + 0.75, z, 8));
  col?.addCircle(x, z, 0.14, 1);
}
export function planter(B, col, x, z, w, d, y = 0.15) {
  B.add('concrete', boxMM(x - w / 2, x + w / 2, y, y + 0.6, z - d / 2, z + d / 2));
  B.add('grass', boxMM(x - w / 2 + 0.15, x + w / 2 - 0.15, y + 0.6, y + 0.62, z - d / 2 + 0.15, z + d / 2 - 0.15));
  col?.addBox(x - w / 2, x + w / 2, z - d / 2, z + d / 2, 0.6);
}
