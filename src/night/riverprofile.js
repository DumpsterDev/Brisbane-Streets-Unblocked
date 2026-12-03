// What the river mirrors at night, seen from where you stand: one thin strip of light, a texel per bearing round the camera,
// remade a few times a second on the CPU. For a bearing it holds the colour of what's lit that way and how high it stands,
// so each lit tower lays one clean streak on the water, all the way to you, the way a real river does in Brisbane's night
// photos (the owner, 2026-11-07: "how it is reflected through the water ... very important"). The water reads it once.
// Each tower's streak is cut into thin columns of its own (its lit floors don't all line up), fixed to the tower.
// Nothing here is shared or per-player state: it's computed from the camera, the hour and static tables. Allocates nothing per update.
import * as THREE from '../../vendor/three/three.module.js';

const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** @param sources flat array: x, z, half width m, height m, r, g, b (0..1), strength -> { texture, update(x, y, z, occ) } */
export function createRiverProfile({ sources, size = 2048 }) {
  const N = sources.length / 8, S = Float32Array.from(sources), data = new Uint8Array(size * 4), lin = new Float32Array(size * 4);
  const texture = new THREE.DataTexture(data, size, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = THREE.RepeatWrapping; texture.magFilter = texture.minFilter = THREE.LinearFilter; texture.generateMipmaps = false; texture.needsUpdate = true;
  let lx = 1e9, lz = 1e9, lastOcc = -1, at = 0;
  return {
    texture,
    update(x, y, z, occ, now) {
      if (Math.hypot(x - lx, z - lz) < 6 && Math.abs(occ - lastOcc) < 0.01 && now - at < 2000) return;
      lx = x; lz = z; lastOcc = occ; at = now;
      lin.fill(0);
      for (let i = 0; i < N; i++) {
        const k = i * 8, dx = S[k] - x, dz = S[k + 1] - z, D = Math.hypot(dx, dz), r = S[k + 2];
        if (D < r + 8 || D > 2600) continue;
        const a = Math.atan2(dx, -dz), half = Math.atan(r / D), span = half / Math.PI * size;   // (texels each side)
        const c = (a / (Math.PI * 2) + 0.5) * size, t0 = Math.round(c - span), t1 = Math.round(c + span);
        const tan = Math.min(1, (S[k + 3] + y) / D * 2), st = S[k + 7] * (0.45 + 0.55 * occ) * Math.min(1, 900 / D + 0.55);
        const col = Math.max(1.6, r * 0.28);                 // (m: how wide one column of its lit floors is)
        for (let t = t0; t <= t1; t++) {
          const u = (t - c) / Math.max(span, 0.5);           // (-1..1 across it)
          const v = hash(i, Math.floor((u + 1) * r / col)), w = st * (v > 0.5 ? 0.3 + 0.7 * (v - 0.5) * 2 : 0.04) * (1 - 0.35 * u * u);   // (dark gaps: most columns of a tower are dim)
          const q = ((t % size) + size) % size, p = q * 4;
          const cr = S[k + 4] * w, cg = S[k + 5] * w, cb = S[k + 6] * w;
          if (cr > lin[p]) lin[p] = cr; if (cg > lin[p + 1]) lin[p + 1] = cg; if (cb > lin[p + 2]) lin[p + 2] = cb;
          if (tan > lin[p + 3]) lin[p + 3] = tan;
        }
      }
      for (let p = 0; p < lin.length; p++) data[p] = Math.min(255, lin[p] * 255);
      texture.needsUpdate = true;
    },
    dispose() { texture.dispose(); },
  };
}
