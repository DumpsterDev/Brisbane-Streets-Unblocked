// Landmarks the OSM builders don't model, added at integration (owner: integration).
//   - Shrine of Remembrance, Anzac Square: the round Helidon-sandstone Doric temple (18 columns, open to the sky) on
//     its stepped base, with the Eternal Flame burning in a bronze urn at its centre (data/reference/08_ann_anzac_139,
//     08b_anzac_square_309). Sized from the reference photos: ~8.6 m across, ~6.8 m to the cornice.
//   - The diagonal cream / blue-grey checkerboard forecourt between the Shrine and Ann St (REFERENCE.md, "heritage
//     precinct"), laid over the OSM plaza polygon.
// buildExtras(W, scene, M, B, col) -> { updaters: [fn(t, dt)], landmarks: [{name, x, z}], flame: {x, z} | null }
// Call before B.flush(). Deterministic (no Math.random).
import * as THREE from '../../vendor/three/three.module.js';
import { worldUV } from '../kit.js';

const TAU = Math.PI * 2;

export function buildExtras(W, scene, M, B, col) {
  const out = { updaters: [], landmarks: [], flame: null };
  try { shrine(W, scene, M, B, col, out); } catch (err) { console.warn('extras: Shrine of Remembrance skipped', err); }
  return out;
}

// ------------------------------------------------------------------ helpers
const tileOf = (M, k, d) => (M[k] && M[k].userData && M[k].userData.tileM) || d;
function place(g, x, y, z) { g.translate(x, y, z); return g; }
// A closed profile [[r, y], ...] revolved about Y, faceted (flat normals: crisp mouldings).
function lathe(profile, seg, x, y, z) {
  const pts = profile.map(([r, h]) => new THREE.Vector2(r, h));
  let g = new THREE.LatheGeometry(pts, seg);
  g = g.toNonIndexed(); g.computeVertexNormals();
  return place(g, x, y, z);
}

// ------------------------------------------------------------------ Shrine of Remembrance + checkerboard forecourt
function shrine(W, scene, M, B, col, out) {
  const mem = W.pointsOf('memorial').find(p => /shrine of remembrance/i.test(p.name || ''));
  if (!mem) return;
  const cx = mem.x, cz = mem.z, y0 = W.groundY(cx, cz);
  const stone = M.sandstone ? 'sandstone' : 'concrete', stoneTile = tileOf(M, stone, 3);
  const add = (key, g, tile) => { if (tile) worldUV(g, tile); B.add(key, g); };

  // stepped circular base (3 steps) and stylobate
  const steps = [[4.95, 0.2], [4.7, 0.4], [4.45, 0.62]];
  for (const [r, h] of steps) add(stone, place(new THREE.CylinderGeometry(r, r, h, 48), cx, y0 + h / 2, cz), stoneTile);
  const top = y0 + 0.62;
  // 18 Doric columns (slight entasis via the taper), echinus + abacus capitals
  const R = 3.85, H = 5.0;
  for (let i = 0; i < 18; i++) {
    const a = i / 18 * TAU, x = cx + Math.cos(a) * R, z = cz + Math.sin(a) * R;
    add(stone, place(new THREE.CylinderGeometry(0.26, 0.31, H, 20), x, top + H / 2, z), stoneTile);
    add(stone, place(new THREE.CylinderGeometry(0.37, 0.27, 0.2, 20), x, top + H + 0.1, z), stoneTile);
    const ab = new THREE.BoxGeometry(0.78, 0.14, 0.78); ab.rotateY(-a);
    add(stone, place(ab, x, top + H + 0.27, z), stoneTile);
  }
  // entablature ring: architrave, frieze, cornice (profile revolved; open to the sky like the real one)
  const e0 = top + H + 0.34;
  add(stone, lathe([[3.3, 0], [4.18, 0], [4.18, 0.48], [4.24, 0.48], [4.24, 0.92], [4.46, 0.92], [4.46, 1.12], [3.3, 1.12], [3.3, 0]], 72, cx, e0, cz), stoneTile);
  // a thin blocking course on top
  add(stone, lathe([[3.45, 0], [4.25, 0], [4.25, 0.22], [3.45, 0.22], [3.45, 0]], 72, cx, e0 + 1.12, cz), stoneTile);

  // Eternal Flame: bronze urn on a sandstone pedestal at the centre
  const bronze = M.bronze ? 'bronze' : 'darkGrey';
  add(stone, place(new THREE.CylinderGeometry(0.55, 0.62, 0.9, 24), cx, top + 0.45, cz), stoneTile);
  add(bronze, lathe([[0, 0], [0.22, 0], [0.16, 0.12], [0.2, 0.22], [0.42, 0.42], [0.48, 0.62], [0.44, 0.7], [0, 0.7]], 32, cx, top + 0.9, cz));
  const flameY = top + 0.9 + 0.7;
  out.scene = { flame: { cx, cz, y: flameY }, checker: null };   // (the baked gameplay data: extrasScene again on the phone)
  out.updaters.push(flameScene(scene, cx, flameY, cz));
  if (col) col.addCircle(cx, cz, 4.95, 8);
  out.landmarks.push({ name: 'Shrine of Remembrance', x: cx, z: cz });

  // where to stand to see the flame: on the forecourt, 7 m out towards Ann St
  const ann = W.nearestNamedRoad(cx, cz, 'Ann St', 80);
  let fx = 0, fz = -1;
  if (ann) { fx = -ann.nx; fz = -ann.nz; }
  const s = W.snapWalkable(cx + fx * 7, cz + fz * 7, 6, {}) || { x: cx + fx * 7, z: cz + fz * 7 };
  out.flame = { x: s.x, z: s.z, cx, cz };
  out.landmarks.push({ name: 'Eternal Flame', x: s.x, z: s.z });

  // checkerboard forecourt over the OSM plaza the Shrine stands beside
  out.scene.checker = checkerData(W, cx, cz);
  if (out.scene.checker) checkerScene(scene, out.scene.checker);
}

/** The Eternal Flame over the urn at (cx, y, cz): two additive cones, flickering -> its updater */
function flameScene(scene, cx, flameY, cz) {
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  const flame = new THREE.Group();
  const outer = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.9, 12, 1, true).translate(0, 0.45, 0), flameMat);
  const inner = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.55, 10, 1, true).translate(0, 0.28, 0), coreMat);
  flame.add(outer, inner);
  flame.position.set(cx, flameY - 0.05, cz);
  flame.renderOrder = 3;
  scene.add(flame);
  return t => {
    const f = 1 + Math.sin(t * 13.1) * 0.12 + Math.sin(t * 7.3 + 1.7) * 0.1;
    outer.scale.set(1 + Math.sin(t * 9.7) * 0.06, f, 1 + Math.cos(t * 8.3) * 0.06);
    inner.scale.set(1, 1 + Math.sin(t * 17.3) * 0.15, 1);
    flame.rotation.y = t * 0.8;
  };
}
/** buildExtras' scene from the baked gameplay data (out.scene above): the flame and the checkerboard -> { updaters } */
export function extrasScene(scene, d) {
  const updaters = [];
  if (d && d.flame) updaters.push(flameScene(scene, d.flame.cx, d.flame.y, d.flame.cz));
  if (d && d.checker) checkerScene(scene, d.checker);
  return { updaters };
}

function checkerTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  // one period = 2 x 2 squares of 0.6 m (1.2 m); cream and blue-grey, fine dark joints, a little stone speckle
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
    g.fillStyle = (i + j) % 2 ? '#8e979d' : '#ddd5c2';
    g.fillRect(i * 128, j * 128, 128, 128);
  }
  let s = 12345; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let k = 0; k < 2600; k++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '40,40,45' : '255,255,250'},${0.05 + rnd() * 0.08})`; g.fillRect(rnd() * 256, rnd() * 256, 1 + rnd() * 2, 1 + rnd() * 2); }
  g.strokeStyle = 'rgba(55,55,60,0.55)'; g.lineWidth = 2;
  for (let k = 0; k <= 2; k++) { g.beginPath(); g.moveTo(k * 128, 0); g.lineTo(k * 128, 256); g.stroke(); g.beginPath(); g.moveTo(0, k * 128); g.lineTo(256, k * 128); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  return t;
}
function checkerData(W, cx, cz) {
  let ring = null, best = Infinity;
  for (const p of W.plazas || []) {
    const r = Array.isArray(p[0][0]) ? p[0] : p;
    let mx = 0, mz = 0; for (const q of r) { mx += q[0]; mz += q[1]; } mx /= r.length; mz /= r.length;
    const d = Math.hypot(mx - cx, mz - cz);
    if (d < best && d < 45) { best = d; ring = r; }
  }
  if (!ring) return null;
  const tris = THREE.ShapeUtils.triangulateShape(ring.map(q => new THREE.Vector2(q[0], q[1])), []);
  const pos = [], uv = [], y = 0.121;
  const k = 1 / (1.2 * Math.SQRT2);           // diagonal squares: rotate world x/z by 45 degrees, 1.2 m period
  for (const [a, b, c] of tris) {
    const A = ring[a], Bq = ring[b], Cq = ring[c];
    const mx = (A[0] + Bq[0] + Cq[0]) / 3, mz = (A[1] + Bq[1] + Cq[1]) / 3, code = W.surfaceAt(mx, mz);
    if (code === 2 || code === 8 || code === 6 || code === 1) continue;
    // wind each triangle so it faces up (+y): cross((B-A),(C-A)).y = dz1*dx2 - dx1*dz2 > 0
    const up = (Bq[1] - A[1]) * (Cq[0] - A[0]) - (Bq[0] - A[0]) * (Cq[1] - A[1]) > 0;
    for (const q of up ? [A, Bq, Cq] : [A, Cq, Bq]) { pos.push(q[0], y, q[1]); uv.push((q[0] + q[1]) * k, (q[0] - q[1]) * k); }
  }
  if (!pos.length) return null;
  return { pos: new Float32Array(pos), uv: new Float32Array(uv) };
}
function checkerScene(scene, d) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.78, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true; mesh.name = 'anzac-checkerboard';
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  scene.add(mesh);
}
