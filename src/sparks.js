// Metal sparks for crashes and scrapes (src/vehicle-damage.js calls burst / scrape). One pool, one draw call, nothing
// allocated after creation: every spark is a short streak (a screen-facing quad from where it is back along its
// velocity), additive, in HDR colour (white-hot -> yellow -> orange -> dull red as it cools) so the bloom pass, when
// on, makes them glow at night. No lights. They fall, drag, bounce off the street once or twice and die within ~1 s.
//   createSparks(scene, { max, lite })   lite (iPhone: src/device.js LITE): half the pool, fewer per burst
//   .burst(x, y, z, nx, nz, speed, vx, vz)   an impact at (x, y, z): (nx, nz) from the car towards what it hit,
//        speed = how hard (m/s: 3 a knock, 25 a big hit), (vx, vz) the car's velocity (the sparks carry some of it)
//   .scrape(x, y, z, nx, nz, speed, vx, vz, dt)   a stream while sliding along something (emitted per second of it)
//   .update(dt, camera, viewW, viewH)   once a frame
import * as THREE from '../vendor/three/three.module.js';

export const SPARK = Object.freeze({
  max: 480, liteMax: 200,
  life: Object.freeze([0.3, 0.9]), gravity: 9.8, drag: 1.6, bounce: 0.38,
  streak: 0.055,        // s of travel each streak shows (its length = speed * this, 5-90 cm)
  width: 0.04,          // m (at least minPx pixels wide)
  minPx: 2.4,
  perFrame: 140,         // new sparks a frame at most (a pile-up can't flood the pool in one frame)
});

export function createSparks(scene, o = {}) {
  const lite = !!o.lite, max = o.max || (lite ? SPARK.liteMax : SPARK.max);
  const px = new Float32Array(max), py = new Float32Array(max), pz = new Float32Array(max);
  const vx = new Float32Array(max), vy = new Float32Array(max), vz = new Float32Array(max);
  const age = new Float32Array(max), life = new Float32Array(max), gy = new Float32Array(max), heat = new Float32Array(max);
  let n = 0, cursor = 0, frameNew = 0;
  const stats = { emitted: 0, bursts: 0, peak: 0 };
  // geometry: 4 vertices a spark (head pair, tail pair), 6 indices
  const V = max * 4;
  const pos = new Float32Array(V * 3), oth = new Float32Array(V * 3), col = new Float32Array(V * 3);
  const side = new Float32Array(V), idx = new Uint16Array(max * 6);
  for (let s = 0; s < max; s++) {
    const v = s * 4, k = s * 6;
    idx[k] = v; idx[k + 1] = v + 1; idx[k + 2] = v + 2; idx[k + 3] = v + 2; idx[k + 4] = v + 1; idx[k + 5] = v + 3;
    side[v] = -1; side[v + 1] = 1; side[v + 2] = -1; side[v + 3] = 1;
  }
  const g = new THREE.BufferGeometry();
  const aPos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  const aOth = new THREE.BufferAttribute(oth, 3).setUsage(THREE.DynamicDrawUsage);
  const aCol = new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', aPos); g.setAttribute('aOther', aOth); g.setAttribute('aColor', aCol);
  g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.setDrawRange(0, 0);
  const ATTR = [aPos, aOth, aCol];
  const mat = new THREE.ShaderMaterial({
    uniforms: { uHalfRes: { value: new THREE.Vector2(640, 360) }, uWidth: { value: SPARK.width }, uMinPx: { value: lite ? SPARK.minPx + 0.5 : SPARK.minPx } },
    vertexShader: `attribute vec3 aOther; attribute float aSide; attribute vec3 aColor;
      uniform vec2 uHalfRes; uniform float uWidth; uniform float uMinPx; varying vec3 vC; varying float vS;
      void main() {
        vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec4 b = projectionMatrix * modelViewMatrix * vec4(aOther, 1.0);
        if (a.w < 0.05) a = mix(b, a, (b.w - 0.05) / max(1e-4, b.w - a.w));
        if (b.w < 0.05) b = mix(a, b, (a.w - 0.05) / max(1e-4, a.w - b.w));
        vec2 sa = a.xy / a.w * uHalfRes, sb = b.xy / b.w * uHalfRes;
        vec2 d = sa - sb; float l = length(d); d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
        float w = max(uMinPx, uWidth * projectionMatrix[1][1] * uHalfRes.y / a.w);
        a.xy += vec2(-d.y, d.x) * aSide * w / uHalfRes * a.w;
        gl_Position = a; vC = aColor; vS = aSide; }`,
    fragmentShader: `varying vec3 vC; varying float vS;
      void main() { float e = 1.0 - vS * vS; gl_FragColor = vec4(vC * e, 1.0); }`,
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
  });
  mat.toneMapped = false;
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.name = 'crash_sparks';
  if (scene) scene.add(mesh);
  const rnd = (a, b) => a + Math.random() * (b - a);

  function spawn(x, y, z, ivx, ivy, ivz, lf, ground, h) {
    if (frameNew >= SPARK.perFrame) return false;
    let i;
    if (n < max) i = n++;
    else { i = cursor; cursor = (cursor + 1) % max; }               // full: the oldest slots go first
    px[i] = x; py[i] = y; pz[i] = z; vx[i] = ivx; vy[i] = ivy; vz[i] = ivz; age[i] = 0; life[i] = lf; gy[i] = ground; heat[i] = h;
    frameNew++; stats.emitted++;
    return true;
  }
  // a spray from the contact: back off the surface, along the car's motion, up, with a wide random fan
  function spray(x, y, z, nx, nz, speed, cvx, cvz, count, ground, fan) {
    const s = Math.min(30, speed);
    for (let k = 0; k < count; k++) {
      const out = rnd(0.35, 1) * (3 + s * 0.5);                     // m/s off the surface
      const tx = -nz, tz = nx, along = rnd(-1, 1) * fan * (2 + s * 0.3);
      const ivx = -nx * out + tx * along + cvx * rnd(0.3, 0.75), ivz = -nz * out + tz * along + cvz * rnd(0.3, 0.75);
      const up = rnd(1, 3.5) + s * rnd(0.06, 0.18);
      if (!spawn(x + rnd(-0.08, 0.08), y + rnd(-0.1, 0.12), z + rnd(-0.08, 0.08), ivx, up, ivz, rnd(SPARK.life[0], SPARK.life[1]) * (0.75 + Math.min(0.35, s / 60)), ground, rnd(0.75, 1))) break;
    }
  }
  /** an impact: a few for a knock, a burst for a big hit */
  function burst(x, y, z, nx, nz, speed, cvx = 0, cvz = 0, ground = null) {
    if (!(speed > 2.5)) return 0;
    const count = Math.round(Math.min(lite ? 50 : 110, 4 + (speed - 2.5) * (lite ? 1.7 : 3.5)));
    stats.bursts++;
    const before = stats.emitted;
    spray(x, y, z, nx, nz, speed, cvx, cvz, count, ground ?? y - 0.45, 1);
    return stats.emitted - before;
  }
  const acc = { t: 0 };
  /** a scrape: a stream, ~(10 + 3 per m/s) a second (half on a phone), for this frame's dt */
  function scrape(x, y, z, nx, nz, speed, cvx = 0, cvz = 0, dt = 1 / 60, ground = null) {
    if (!(speed > 2)) return 0;
    acc.t += dt * Math.min(lite ? 45 : 90, 10 + speed * 3) * (lite ? 0.5 : 1);
    const count = acc.t | 0; acc.t -= count;
    if (count) spray(x, y, z, nx, nz, speed * 0.7, cvx, cvz, count, ground ?? y - 0.45, 0.5);
    return count;
  }
  function update(dt, camera, viewW, viewH) {
    frameNew = 0;
    if (viewW && viewH) mat.uniforms.uHalfRes.value.set(viewW / 2, viewH / 2);
    if (!n) { if (g.drawRange.count) g.setDrawRange(0, 0); return; }
    const G = SPARK.gravity, kd = Math.exp(-SPARK.drag * dt), st = SPARK.streak;
    let i = 0;
    while (i < n) {
      age[i] += dt;
      if (age[i] >= life[i]) {                                       // swap-remove
        const j = --n;
        if (i !== j) { px[i] = px[j]; py[i] = py[j]; pz[i] = pz[j]; vx[i] = vx[j]; vy[i] = vy[j]; vz[i] = vz[j]; age[i] = age[j]; life[i] = life[j]; gy[i] = gy[j]; heat[i] = heat[j]; }
        if (cursor > n) cursor = 0;
        continue;
      }
      vx[i] *= kd; vz[i] *= kd; vy[i] = vy[i] * kd - G * dt;
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      if (py[i] < gy[i] && vy[i] < 0) {                              // the street: skip off it, losing most of the speed
        py[i] = gy[i]; vy[i] = -vy[i] * SPARK.bounce; vx[i] *= 0.62; vz[i] *= 0.62; age[i] += life[i] * 0.12;
      }
      // colour: white-hot -> yellow -> orange -> red, fading out (HDR: > 1 blooms)
      const t = age[i] / life[i], h = heat[i] * (1 - t), fade = t < 0.75 ? 1 : (1 - t) * 4;
      const r = (1.5 + 6 * h) * fade, gg = (0.35 + 5 * h * h) * fade, b = (0.05 + 3 * h * h * h) * fade;
      const sp = Math.hypot(vx[i], vy[i], vz[i]) || 1, sl = Math.min(0.9, Math.max(0.05, sp * st)) / sp;   // (5-90 cm long)
      const tx = px[i] - vx[i] * sl, ty = py[i] - vy[i] * sl, tz = pz[i] - vz[i] * sl;
      const v4 = i * 4, i3 = v4 * 3;
      for (let k = 0; k < 4; k++) {
        const tail = k >= 2, o = i3 + k * 3, dim = tail ? 0.25 : 1;
        pos[o] = tail ? tx : px[i]; pos[o + 1] = tail ? ty : py[i]; pos[o + 2] = tail ? tz : pz[i];
        oth[o] = tail ? px[i] : tx; oth[o + 1] = tail ? py[i] : ty; oth[o + 2] = tail ? pz[i] : tz;
        col[o] = r * dim; col[o + 1] = gg * dim; col[o + 2] = b * dim;
      }
      i++;
    }
    if (n > stats.peak) stats.peak = n;
    g.setDrawRange(0, n * 6);
    for (const a of ATTR) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 12); a.needsUpdate = true; }   // (only the live sparks go up)
  }
  function clear() { n = 0; g.setDrawRange(0, 0); }
  return { burst, scrape, update, clear, mesh, stats, get count() { return n; }, max };
}
