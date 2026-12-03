// A splash where someone goes into the water (src/ragdoll.js: thrown off a bridge into the river): a crown of spray
// thrown up and out that falls back, and a ring of foam spreading on the surface. Two instanced draws, empty (count 0)
// when nothing is splashing (main.js skipEmptyDraws takes them off the camera's layers then). No allocation per splash.
//   const SPL = createSplash(scene);  SPL.add(x, y, z, speed);  SPL.update(dt) every frame
import * as THREE from '../vendor/three/three.module.js';

const DROPS = 72, RINGS = 4, G = 9.81;

export function createSplash(scene) {
  const dropMat = new THREE.MeshBasicMaterial({ color: 0xeef6f8, transparent: true, opacity: 0.85, depthWrite: false });
  const drops = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.07, 0), dropMat, DROPS);
  drops.name = 'splash_drops'; drops.count = 0; drops.frustumCulled = false; drops.castShadow = false;
  const ringGeo = new THREE.RingGeometry(0.75, 1, 28, 1); ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  const rings = new THREE.InstancedMesh(ringGeo, ringMat, RINGS);
  rings.name = 'splash_rings'; rings.count = 0; rings.frustumCulled = false; rings.castShadow = false;
  scene.add(drops); scene.add(rings);
  const P = [];                        // live drops { x, y, z, vx, vy, vz, s, y0 }
  const R = [];                        // live rings { x, y, z, t, T, r0, r1 }
  const free = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
  const stats = { splashes: 0 };
  function add(x, y, z, speed = 4) {
    stats.splashes++;
    const k = Math.min(1.6, 0.6 + speed / 10), n = Math.min(DROPS - P.length, Math.round(26 + 14 * k));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, out = (0.8 + Math.random() * 2.2) * k, up = (2.2 + Math.random() * 3.8) * k;
      const d = free.pop() || {};
      d.x = x + Math.cos(a) * 0.25; d.y = y + 0.05; d.z = z + Math.sin(a) * 0.25; d.vx = Math.cos(a) * out; d.vz = Math.sin(a) * out; d.vy = up;
      d.s = 0.6 + Math.random() * 1.1; d.y0 = y;
      P.push(d);
    }
    for (let i = 0; i < 2; i++) {
      if (R.length >= RINGS) R.shift();
      R.push({ x, y: y + 0.03 + i * 0.005, z, t: -i * 0.35, T: 1.8 + i * 0.6, r0: 0.4, r1: (1.8 + i * 1.3) * k });
    }
  }
  function update(dt) {
    let n = 0;
    for (let i = P.length - 1; i >= 0; i--) {
      const d = P[i];
      d.vy -= G * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      if (d.y < d.y0 && d.vy < 0) { free.push(P.splice(i, 1)[0]); continue; }
    }
    for (const d of P) { if (n >= DROPS) break; m.compose(v.set(d.x, d.y, d.z), q.identity(), s.setScalar(d.s)); drops.setMatrixAt(n++, m); }
    drops.count = n; if (n) drops.instanceMatrix.needsUpdate = true;
    let k = 0;
    for (let i = R.length - 1; i >= 0; i--) { const r = R[i]; r.t += dt; if (r.t > r.T) R.splice(i, 1); }
    for (const r of R) {
      if (r.t < 0) continue;
      const u = r.t / r.T, rad = r.r0 + (r.r1 - r.r0) * Math.sqrt(u);
      m.compose(v.set(r.x, r.y, r.z), q.identity(), s.set(rad, 1, rad)); rings.setMatrixAt(k++, m);
    }
    rings.count = k; if (k) rings.instanceMatrix.needsUpdate = true;
    ringMat.opacity = R.length ? 0.55 * (1 - Math.min(1, Math.max(0, R[R.length - 1].t / R[R.length - 1].T))) + 0.1 : 0.55;
  }
  return { add, update, stats, get live() { return P.length + R.length; } };
}
