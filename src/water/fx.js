// Water effects for swimming, sharks and jet skis (src/water/index.js): foam (wake trails, ripples round a swimmer, a
// fin's bow wave) and spray (a jet ski's rooster tail, drips off you when you climb out). Two instanced draws with a
// fixed pool each; additive white whose per-instance colour fades to black (no per-instance opacity needed, one
// program), plus wake trails (addWake / trail: their own draw on the same program). Bigger splashes - someone going in - are src/splash.js (shared with the ragdolls). No allocation per frame.
import * as THREE from '../../vendor/three/three.module.js';

const FOAM = 240, SPRAY = 160, G = 9.81;
/** a shark bite's blood: foam added with this tint becomes a BLOOD CLOUD instead (a dark, dull red-brown stain that
 *  spreads and fades in the murky water: normal blending, its own draw - never an additive glow); spray with it is
 *  plain white churn */
export const TINT_BLOOD = Object.freeze([0.95, 0.16, 0.1]);
const BLOOD = 24;
// wake trails (2026-10-17): a boat's wake as a continuous band of soft, overlapping, stretched blobs dropped by DISTANCE
// along its track (a ring every 0.1 s left a chain of separate circles at 120 km/h). Its own instanced draw on the
// foam's material (the same program); a ring buffer, nothing allocated per frame.
const WAKE = 720;

export function createWaterFx(scene) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, name: 'water_fx', toneMapped: true });
  const foamGeo = new THREE.RingGeometry(0.02, 1, 18, 4); foamGeo.rotateX(-Math.PI / 2);
  // (a soft ring of foam: dark (= nothing, additive) in the middle, a bright band near the rim, soft outer edge -
  //  vertex colours over the instance colour)
  { const p = foamGeo.attributes.position, c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getX(i), p.getZ(i)); const k = r < 0.3 ? 0.02 : r < 0.55 ? 0.12 : r < 0.8 ? 0.75 : 0.0; c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = k; }
    foamGeo.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
  const foamMat = mat.clone(); foamMat.vertexColors = true; foamMat.name = 'water_foam';
  const foam = new THREE.InstancedMesh(foamGeo, foamMat, FOAM);
  foam.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(FOAM * 3), 3);
  foam.name = 'water_foam'; foam.count = 0; foam.frustumCulled = false; foam.castShadow = false; foam.renderOrder = 2;
  const spray = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.06, 0), mat, SPRAY);
  spray.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(SPRAY * 3), 3);
  spray.name = 'water_spray'; spray.count = 0; spray.frustumCulled = false; spray.castShadow = false; spray.renderOrder = 2;
  // the wake blob: a filled soft ellipse (bright in the middle, fading to nothing at the rim, a little broken up)
  const wakeGeo = new THREE.CircleGeometry(1, 20, 0, Math.PI * 2); wakeGeo.rotateX(-Math.PI / 2);
  { const p = wakeGeo.attributes.position, c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), r = Math.hypot(x, z), an = Math.atan2(z, x), n = 0.7 + 0.18 * Math.sin(an * 5) + 0.12 * Math.sin(an * 11 + 1.3);
      const k = r < 0.01 ? 0.55 : Math.max(0, 1 - r) * 0.55 * n; c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = k; }
    wakeGeo.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
  const wake = new THREE.InstancedMesh(wakeGeo, foamMat, WAKE);
  wake.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(WAKE * 3), 3);
  wake.name = 'water_wake'; wake.count = 0; wake.frustumCulled = false; wake.castShadow = false; wake.renderOrder = 2;
  const Wk = []; for (let i = 0; i < WAKE; i++) Wk.push({ live: false, x: 0, y: 0, z: 0, h: 0, w0: 0, w1: 0, l: 0, T: 1, t: 0, a: 0, vx: 0, vz: 0 });
  let wHead = 0, wLive = 0;
  // blood in the water: soft irregular dark clouds (one instanced draw, normal blending; per instance in instanceColor:
  // r = opacity, g = a seed for the ragged edge, b = darkness). Pool of BLOOD, oldest replaced.
  const bloodGeo = new THREE.PlaneGeometry(2, 2); bloodGeo.rotateX(-Math.PI / 2);
  const bloodMat = new THREE.ShaderMaterial({
    name: 'water_blood', transparent: true, depthWrite: false,
    uniforms: {},
    vertexShader: `varying vec2 vP; varying vec3 vI;
      void main() { vP = position.xz; vI = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 vP; varying vec3 vI;
      void main() {
        float r = length(vP), a = atan(vP.y, vP.x), sd = vI.g * 40.0;
        // a ragged, lumpy edge and a mottled inside: a cloud, not a ring
        float e = r + 0.13 * sin(a * 3.0 + sd) + 0.08 * sin(a * 7.0 - sd * 1.7) + 0.05 * sin(a * 13.0 + sd * 0.6);
        float k = 1.0 - smoothstep(0.25, 0.95, e);
        k *= 0.75 + 0.25 * sin(vP.x * 5.0 + sd) * sin(vP.y * 4.0 - sd);
        vec3 c = mix(vec3(0.20, 0.035, 0.02), vec3(0.11, 0.025, 0.015), vI.b);
        gl_FragColor = vec4(c, clamp(k, 0.0, 1.0) * vI.r);
      }`,
  });
  const blood = new THREE.InstancedMesh(bloodGeo, bloodMat, BLOOD);
  blood.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(BLOOD * 3), 3);
  blood.name = 'water_blood'; blood.count = 0; blood.frustumCulled = false; blood.castShadow = false; blood.renderOrder = 1;
  const Bl = []; for (let i = 0; i < BLOOD; i++) Bl.push({ live: false, x: 0, y: 0, z: 0, r0: 0, r1: 0, T: 1, t: 0, a: 0, h: 0, sd: 0, vx: 0, vz: 0 });
  let bHead = 0, bLive = 0;
  scene.add(foam); scene.add(spray); scene.add(wake); scene.add(blood);
  const F = [], S = [], freeF = [], freeS = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  let bright = 1;                         // (dimmed at night by the owner: additive white glows otherwise)
  const stats = { foam: 0, spray: 0 };
  /** a patch of foam at (x, y, z): from radius r0 to r1 over T s, starting brightness a; tint: an optional [r, g, b]
   *  (0..1) the white is multiplied by (a shark bite's blood in the froth: TINT_BLOOD) */
  function addFoam(x, y, z, r0 = 0.3, r1 = 1.2, T = 1.6, a = 0.5, tint = null) {
    if (tint === TINT_BLOOD) { addBlood(x, y, z, r0 + 0.3, r1 * 1.35, T * 1.9, Math.min(0.85, 0.35 + a)); return; }
    if (F.length >= FOAM) F.shift();
    const f = freeF.pop() || {};
    f.x = x; f.y = y; f.z = z; f.r0 = r0; f.r1 = r1; f.T = T; f.t = 0; f.a = a; f.tint = tint;
    F.push(f); stats.foam++;
  }
  /** one blob of wake: centred (x, y, z), its long axis along heading h, length l, width w0 -> w1 over T s, brightness a */
  function addWake(x, y, z, h, l, w0, w1, T, a, vx = 0, vz = 0) {
    const b = Wk[wHead]; wHead = (wHead + 1) % WAKE;
    if (!b.live) wLive++;
    b.live = true; b.x = x; b.y = y; b.z = z; b.h = h; b.l = l; b.w0 = w0; b.w1 = w1; b.T = T; b.t = 0; b.a = a; b.vx = vx; b.vz = vz;
  }
  /** a wake trail behind an emitter: owner (any object: the boat) and slot (which emitter on it) keep the last drop;
   *  a blob goes down every `step` m of travel, stretched to overlap the last one - a continuous band at any speed;
   *  (vx, vz) m/s: the band drifts that way as it ages (a hull's wake spreading out into its V) */
  function trail(owner, slot, x, y, z, w0, w1, T, a, step = 1.6, vx = 0, vz = 0) {
    const tr = owner._wk || (owner._wk = []);
    let e = tr[slot];
    if (!e) { e = tr[slot] = { x, z }; return; }
    const dx = x - e.x, dz = z - e.z, d = Math.hypot(dx, dz);
    if (d > 40) { e.x = x; e.z = z; return; }              // (teleported / a new leg: start afresh)
    if (d < step) return;
    // (a little scatter in width, brightness and place: churned water, not a painted stripe)
    const j = 0.8 + Math.random() * 0.4;
    addWake((x + e.x) / 2 + (Math.random() - 0.5) * w0 * 0.5, y, (z + e.z) / 2 + (Math.random() - 0.5) * w0 * 0.5, Math.atan2(dx, dz), d * 1.6 + w0, w0 * j, w1 * j, T, a * j, vx, vz);
    e.x = x; e.z = z;
  }
  /** a blood cloud at (x, y, z): from radius r0 to r1 over T s (spreading, drifting, fading), opacity up to a */
  function addBlood(x, y, z, r0 = 0.5, r1 = 2.5, T = 5, a = 0.7) {
    const b = Bl[bHead]; bHead = (bHead + 1) % BLOOD;
    if (!b.live) bLive++;
    b.live = true; b.x = x; b.y = y + 0.004; b.z = z; b.r0 = r0; b.r1 = r1; b.T = T; b.t = 0; b.a = a;
    b.h = Math.random() * 6.283; b.sd = Math.random(); b.vx = (Math.random() - 0.5) * 0.25; b.vz = (Math.random() - 0.5) * 0.25;
  }
  /** a drop of spray from (x, y, z) with velocity (vx, vy, vz), size sc, landing on y0 */
  function addSpray(x, y, z, vx, vy, vz, sc = 1, y0 = y - 5, a = 0.8, tint = null) {
    if (S.length >= SPRAY) S.shift();
    const d = freeS.pop() || {};
    d.x = x; d.y = y; d.z = z; d.vx = vx; d.vy = vy; d.vz = vz; d.s = sc; d.y0 = y0; d.t = 0; d.a = a; d.tint = tint === TINT_BLOOD ? null : tint;   // (blood spray: white churn)
    S.push(d); stats.spray++;
  }
  function update(dt) {
    let n = 0;
    for (let i = F.length - 1; i >= 0; i--) { const f = F[i]; f.t += dt; if (f.t >= f.T) { freeF.push(f); F.splice(i, 1); } }
    for (const f of F) {
      const u = f.t / f.T, r = f.r0 + (f.r1 - f.r0) * Math.sqrt(u), k = f.a * (1 - u) * (1 - u) * bright * 0.8;
      m.compose(v.set(f.x, f.y, f.z), q.identity(), s.set(r, 1, r)); foam.setMatrixAt(n, m);
      if (f.tint) foam.setColorAt(n++, c.setRGB(k * f.tint[0], k * f.tint[1], k * f.tint[2])); else foam.setColorAt(n++, c.setRGB(k, k, k));
    }
    foam.count = n;
    if (n) { foam.instanceMatrix.needsUpdate = true; foam.instanceColor.needsUpdate = true; }
    n = 0;
    if (wLive) {
      for (let i = 0; i < WAKE; i++) {
        const b = Wk[i]; if (!b.live) continue;
        b.t += dt; b.x += b.vx * dt; b.z += b.vz * dt;
        if (b.t >= b.T) { b.live = false; wLive--; continue; }
        const u = b.t / b.T, w = b.w0 + (b.w1 - b.w0) * Math.sqrt(u), k = b.a * (1 - u) * (1 - u * 0.5) * bright * 0.8;
        q.setFromAxisAngle(v.set(0, 1, 0), b.h);
        m.compose(v.set(b.x, b.y, b.z), q, s.set(w, 1, b.l * 0.5 + w * 0.3)); wake.setMatrixAt(n, m);
        wake.setColorAt(n++, c.setRGB(k, k, k));
      }
    }
    wake.count = n;
    if (n) { wake.instanceMatrix.needsUpdate = true; wake.instanceColor.needsUpdate = true; }
    n = 0;
    for (let i = S.length - 1; i >= 0; i--) {
      const d = S[i];
      d.t += dt; d.vy -= G * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      if ((d.y < d.y0 && d.vy < 0) || d.t > 3) { freeS.push(d); S.splice(i, 1); }
    }
    for (const d of S) {
      const k = d.a * Math.max(0, 1 - d.t / 1.6) * bright;
      m.compose(v.set(d.x, d.y, d.z), q.identity(), s.setScalar(d.s)); spray.setMatrixAt(n, m);
      if (d.tint) spray.setColorAt(n++, c.setRGB(k * d.tint[0], k * d.tint[1], k * d.tint[2])); else spray.setColorAt(n++, c.setRGB(k, k, k));
    }
    spray.count = n;
    if (n) { spray.instanceMatrix.needsUpdate = true; spray.instanceColor.needsUpdate = true; }
    n = 0;
    if (bLive) {
      for (let i = 0; i < BLOOD; i++) {
        const b = Bl[i]; if (!b.live) continue;
        b.t += dt; b.x += b.vx * dt; b.z += b.vz * dt;
        if (b.t >= b.T) { b.live = false; bLive--; continue; }
        const u = b.t / b.T, r = b.r0 + (b.r1 - b.r0) * Math.sqrt(u);
        const k = b.a * Math.min(1, b.t / 0.35) * (1 - u) * (1 - u * 0.4);   // (blooms in a moment, thins as it spreads)
        q.setFromAxisAngle(v.set(0, 1, 0), b.h + u * 0.4);
        m.compose(v.set(b.x, b.y, b.z), q, s.set(r, 1, r * 0.85)); blood.setMatrixAt(n, m);
        blood.setColorAt(n++, c.setRGB(k, b.sd, 1 - bright));                // (darker at night)
      }
    }
    blood.count = n;
    if (n) { blood.instanceMatrix.needsUpdate = true; blood.instanceColor.needsUpdate = true; }
  }
  return {
    addFoam, addSpray, addWake, addBlood, trail, update, stats, foam, spray, wake, blood,
    set bright(b) { bright = b; },
    get live() { return F.length + S.length + wLive + bLive; },
    /** shown (with one instance) for the shader warm-up: the programs exist before anything splashes */
    warm(on) { foam.count = on ? 1 : 0; spray.count = on ? 1 : 0; wake.count = on ? 1 : 0; blood.count = on ? 1 : 0; },
  };
}

/** A small floating pontoon (timber deck on grey floats) with two bollards, along the bank: ~2.4 x 7 m */
export function makePontoon(len = 7, wid = 2.4) {
  const g = new THREE.Group(); g.name = 'jetski_pontoon';
  const deck = new THREE.Mesh(new THREE.BoxGeometry(wid, 0.12, len), pontoonMat('deck'));
  deck.position.y = 0.42; deck.castShadow = true; deck.receiveShadow = true; g.add(deck);
  const fl = new THREE.Mesh(new THREE.BoxGeometry(wid - 0.15, 0.4, len - 0.2), pontoonMat('float'));
  fl.position.y = 0.16; g.add(fl);
  for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.35, 8), pontoonMat('float'));
    b.position.set(wid / 2 - 0.2, 0.62, s * (len / 2 - 0.5)); g.add(b);
  }
  return g;
}
const PM = {};
function pontoonMat(k) {
  return PM[k] || (PM[k] = k === 'deck' ? new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.85, name: 'pontoon_deck' })
    : new THREE.MeshStandardMaterial({ color: 0x6f7476, roughness: 0.7, name: 'pontoon_float' }));
}
