// Takeaway food models: hot chips in a paper cone, a pie in its foil tray, a snag in bread, a sanga, a kebab.
// Used by the hand props (src/people.js HAND_PROPS: what you carry) and the loot in a thief's bill (src/wildlife/index.js).
// Built once per kind and cached (shared: never disposed by a user), a few dozen triangles each, vertex colours, one
// shared material (FOOD_MAT). Frame: +Y up, the base at y = 0, +Z away from whoever holds it, +X to the side; metres.
import * as THREE from '../vendor/three/three.module.js';

export const FOOD_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 });
const CACHE = {};

/** colour by triangle (c: a hex, or (x, y, z) of the triangle's centre -> a hex) */
function painted(g, c) {
  const ng = g.index ? g.toNonIndexed() : g; if (ng !== g) g.dispose();
  ng.deleteAttribute('uv'); ng.deleteAttribute('normal');
  const p = ng.attributes.position, n = p.count, col = new Float32Array(n * 3), cc = new THREE.Color();
  for (let i = 0; i < n; i += 3) {
    const x = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3, z = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    cc.setHex(typeof c === 'function' ? c(x, y, z) : c);
    for (let k = 0; k < 3; k++) { col[(i + k) * 3] = cc.r; col[(i + k) * 3 + 1] = cc.g; col[(i + k) * 3 + 2] = cc.b; }
  }
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return ng;
}
function build(kind) {
  const parts = [];
  const add = (g, c, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); parts.push(painted(g, c));
  };
  if (kind === 'chips') {
    // the cone: red and white stripes, ~15 cm with the chips, open at the top; the chips a golden heap and sticks
    const RED = 0xd42a22, WHITE = 0xf4f1ea, CHIP = 0xf2c14e, CHIP2 = 0xe0a83a;
    add(new THREE.CylinderGeometry(0.048, 0.014, 0.11, 8, 1, true), (x, y, z) => ((Math.floor((Math.atan2(z, x) + Math.PI) / (Math.PI / 4)) & 1) ? RED : WHITE), 0, 0.055);
    add(new THREE.SphereGeometry(0.045, 7, 2, 0, Math.PI * 2, 0, Math.PI / 2), CHIP, 0, 0.098);
    const C = [[-0.022, 0.006, 0.2, -0.15], [0.02, -0.01, -0.25, 0.1], [0.004, 0.022, 0.05, 0.3], [-0.008, -0.024, -0.1, -0.3], [0.03, 0.016, -0.35, 0.2], [-0.03, -0.012, 0.3, 0.05], [0.0, 0.0, 0.0, 0.0]];
    C.forEach(([x, z, rz, rx], i) => add(new THREE.CylinderGeometry(0.0055, 0.0055, 0.07, 3), i & 1 ? CHIP2 : CHIP, x, 0.12 + (i % 3) * 0.006, z, rx, i, rz));
  } else if (kind === 'pie') {
    // a foil tray, the golden pie, its darker lid and a dot of sauce on top, held flat
    add(new THREE.CylinderGeometry(0.066, 0.056, 0.026, 10, 1, true), 0xc7cbd1, 0, 0.013);
    add(new THREE.CylinderGeometry(0.056, 0.056, 0.004, 10), 0xc7cbd1, 0, 0.002);
    add(new THREE.CylinderGeometry(0.06, 0.058, 0.03, 10), 0xd99a45, 0, 0.022);
    add(new THREE.CylinderGeometry(0.052, 0.06, 0.008, 10), 0x9a5a1e, 0, 0.04);
    add(new THREE.CylinderGeometry(0.018, 0.02, 0.006, 7), 0xc0201a, 0.008, 0.046, 0.004);
  } else if (kind === 'snag') {
    // a slice of white bread folded round a sausage, a stripe of sauce and fried onion on top
    add(new THREE.BoxGeometry(0.05, 0.01, 0.11), 0xead9b0, -0.02, 0.022, 0, 0, 0, -0.55);
    add(new THREE.BoxGeometry(0.05, 0.01, 0.11), 0xead9b0, 0.02, 0.022, 0, 0, 0, 0.55);
    add(new THREE.BoxGeometry(0.02, 0.008, 0.11), 0xc89a58, 0, 0.006);
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.15, 6), 0x8a3f22, 0, 0.03, 0, Math.PI / 2);
    add(new THREE.BoxGeometry(0.008, 0.005, 0.12), 0xc8201a, 0.003, 0.046);
    for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(0.012, 0.005, 0.014), 0xb98a3c, (i & 1 ? 0.008 : -0.006), 0.046, -0.045 + i * 0.03, 0, i);
  } else if (kind === 'sandwich') {
    // a sanga cut corner to corner: two triangles of white bread, lettuce and tomato showing at the edges
    for (const [y, c, r, h] of [[0.008, 0xf0e2bf, 0.075, 0.016], [0.02, 0x5fa63e, 0.079, 0.006], [0.026, 0xc8352a, 0.073, 0.006], [0.038, 0xf0e2bf, 0.075, 0.016]])
      add(new THREE.CylinderGeometry(r, r, h, 3), (x, yy, z) => (c === 0xf0e2bf && Math.abs(yy - y) < h * 0.45 && Math.hypot(x, z) > r * 0.45 ? 0xc49a5a : c), 0, y, 0, 0, Math.PI / 6);
  } else {
    // a kebab: wrapped in foil, held upright, the bread and the filling (meat, lettuce, sauce) out of the top
    add(new THREE.CylinderGeometry(0.033, 0.03, 0.12, 8, 1), 0xc9ccd1, 0, 0.06);
    add(new THREE.CylinderGeometry(0.03, 0.033, 0.035, 8, 1, true), 0xe3c38a, 0, 0.137);
    add(new THREE.SphereGeometry(0.027, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2), (x, y, z) => (x > 0.008 ? 0x5fa63e : z > 0.01 ? 0xc8352a : 0x8a4f2a), 0, 0.142);
  }
  const n = parts.reduce((a, g) => a + g.attributes.position.count, 0), pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0; for (const g of parts) { pos.set(g.attributes.position.array, o * 3); col.set(g.attributes.color.array, o * 3); o += g.attributes.position.count; g.dispose(); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals(); g.computeBoundingSphere();
  return g;
}
/** the cached model of a kind ('chips', 'pie', 'snag', 'sandwich', 'kebab'); callers must not dispose it */
export function foodGeo(kind) { return CACHE[kind] || (CACHE[kind] = build(kind)); }
export const FOOD_KINDS = ['chips', 'pie', 'snag', 'sandwich', 'kebab'];
