// Pooled effects + synthesized audio for the 5-star response. Everything is allocated once:
//   Particles  one THREE.Points (one draw call) for muzzle flashes, sparks, dust, smoke, fire, laser dots, hit puffs.
//              Premultiplied blending, so additive (fire) and normal (smoke) particles share the draw call.
//   Beams      one indexed Mesh of screen-space quads (one draw call) for tracers and aim lasers.
//   Searchlight SpotLight + a soft volumetric cone + a day-time ground ring marker.
//   SwatAudio  rotor blade slap (26 Hz, 4 blades x 395 rpm) with distance, air absorption, doppler and pan;
//              gunshots (crack + body + street-canyon echo), near-miss snaps, ricochets, hits on metal.
import * as THREE from '../vendor/three/three.module.js';
import { AudioLog } from './audiolog.js';

// ------------------------------------------------------------------ particles
export const PK = { flash: 0, spark: 1, dust: 2, smoke: 3, fire: 4, dot: 5, puff: 6 };
export function createParticles(scene, max = 384) {
  const pos = new Float32Array(max * 3), col = new Float32Array(max * 3), size = new Float32Array(max), alpha = new Float32Array(max), add = new Float32Array(max);
  // simulation state (struct of arrays)
  const vx = new Float32Array(max), vy = new Float32Array(max), vz = new Float32Array(max), life = new Float32Array(max), age = new Float32Array(max);
  const s0 = new Float32Array(max), s1 = new Float32Array(max), a0 = new Float32Array(max), grav = new Float32Array(max), drag = new Float32Array(max);
  const cr = new Float32Array(max), cg = new Float32Array(max), cb = new Float32Array(max), addv = new Float32Array(max);
  const px = new Float32Array(max), py = new Float32Array(max), pz = new Float32Array(max);
  let n = 0;
  const g = new THREE.BufferGeometry();
  const aPos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  const aCol = new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage);
  const aSize = new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage);
  const aAlpha = new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage);
  const aAdd = new THREE.BufferAttribute(add, 1).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', aPos); g.setAttribute('aColor', aCol); g.setAttribute('aSize', aSize); g.setAttribute('aAlpha', aAlpha); g.setAttribute('aAdd', aAdd);
  g.setDrawRange(0, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 800 } },
    vertexShader: `attribute vec3 aColor; attribute float aSize; attribute float aAlpha; attribute float aAdd; uniform float uScale;
      varying vec3 vC; varying float vA; varying float vAdd;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * uScale / max(0.1, -mv.z), 1.0, 256.0); vC = aColor; vA = aAlpha; vAdd = aAdd; }`,
    fragmentShader: `varying vec3 vC; varying float vA; varying float vAdd;
      void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); if (r > 1.0) discard;
        float f = (1.0 - r); f *= f; float a = vA * f;
        gl_FragColor = vec4(vC * a, a * (1.0 - vAdd)); }`,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
  });
  mat.toneMapped = false;
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false; points.renderOrder = 5; points.name = 'swat_particles';
  scene.add(points);
  // emit: flat args, no allocation. Returns false when the pool is full.
  function emit(x, y, z, ivx, ivy, ivz, lifeS, size0, size1, r, gg, b, alpha0, additive, gravity = 0, dragK = 0) {
    if (n >= max) return false;
    const i = n++;
    px[i] = x; py[i] = y; pz[i] = z; vx[i] = ivx; vy[i] = ivy; vz[i] = ivz;
    life[i] = lifeS; age[i] = 0; s0[i] = size0; s1[i] = size1; cr[i] = r; cg[i] = gg; cb[i] = b; a0[i] = alpha0; addv[i] = additive;
    grav[i] = gravity; drag[i] = dragK;
    return true;
  }
  function update(dt, camera, viewH) {
    if (camera?.isPerspectiveCamera) mat.uniforms.uScale.value = (viewH || 800) / (2 * Math.tan(camera.fov * Math.PI / 360));
    let i = 0;
    while (i < n) {
      age[i] += dt;
      if (age[i] >= life[i]) { // swap-remove
        const j = --n;
        if (i !== j) {
          px[i] = px[j]; py[i] = py[j]; pz[i] = pz[j]; vx[i] = vx[j]; vy[i] = vy[j]; vz[i] = vz[j]; life[i] = life[j]; age[i] = age[j];
          s0[i] = s0[j]; s1[i] = s1[j]; cr[i] = cr[j]; cg[i] = cg[j]; cb[i] = cb[j]; a0[i] = a0[j]; addv[i] = addv[j]; grav[i] = grav[j]; drag[i] = drag[j];
        }
        continue;
      }
      const k = drag[i] > 0 ? Math.exp(-drag[i] * dt) : 1;
      vx[i] *= k; vy[i] = vy[i] * k - grav[i] * dt; vz[i] *= k;
      px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
      const t = age[i] / life[i];
      pos[i * 3] = px[i]; pos[i * 3 + 1] = py[i]; pos[i * 3 + 2] = pz[i];
      col[i * 3] = cr[i]; col[i * 3 + 1] = cg[i]; col[i * 3 + 2] = cb[i];
      size[i] = s0[i] + (s1[i] - s0[i]) * t;
      alpha[i] = a0[i] * (1 - t) * (t < 0.1 && addv[i] < 0.5 ? t * 10 : 1);
      add[i] = addv[i];
      i++;
    }
    g.setDrawRange(0, n);
    if (n) { aPos.needsUpdate = aCol.needsUpdate = aSize.needsUpdate = aAlpha.needsUpdate = aAdd.needsUpdate = true; }
  }
  function clear() { n = 0; g.setDrawRange(0, 0); }
  // the laser's dot on the target (Vector3), brightness k (same reason as beams.laser)
  function dot(p, k) { return emit(p.x, p.y, p.z, 0, 0, 0, 0.034, 0.07, 0.07, 0.6 * k, 2.2 * k, 0.6 * k, 1, 1); }
  return { emit, dot, update, clear, points, get count() { return n; }, max };
}

// ------------------------------------------------------------------ beams (tracers + lasers)
export function createBeams(scene, max = 72) {
  const V = max * 4;
  const pos = new Float32Array(V * 3), oth = new Float32Array(V * 3), side = new Float32Array(V), colr = new Float32Array(V * 3), wid = new Float32Array(V), minpx = new Float32Array(V), tip = new Float32Array(V);
  const idx = new Uint16Array(max * 6);
  for (let s = 0; s < max; s++) { const v = s * 4, o = s * 6; idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2; idx[o + 3] = v + 2; idx[o + 4] = v + 1; idx[o + 5] = v + 3; }
  for (let s = 0; s < max; s++) { side[s * 4] = -1; side[s * 4 + 1] = 1; side[s * 4 + 2] = -1; side[s * 4 + 3] = 1; tip[s * 4] = 0; tip[s * 4 + 1] = 0; tip[s * 4 + 2] = 1; tip[s * 4 + 3] = 1; }
  const g = new THREE.BufferGeometry();
  const A = { pos: new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage), oth: new THREE.BufferAttribute(oth, 3).setUsage(THREE.DynamicDrawUsage),
    col: new THREE.BufferAttribute(colr, 3).setUsage(THREE.DynamicDrawUsage), wid: new THREE.BufferAttribute(wid, 1).setUsage(THREE.DynamicDrawUsage), min: new THREE.BufferAttribute(minpx, 1).setUsage(THREE.DynamicDrawUsage) };
  g.setAttribute('position', A.pos); g.setAttribute('aOther', A.oth); g.setAttribute('aSide', new THREE.BufferAttribute(side, 1)); g.setAttribute('aTip', new THREE.BufferAttribute(tip, 1));
  g.setAttribute('aColor', A.col); g.setAttribute('aWidth', A.wid); g.setAttribute('aMinPx', A.min);
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.setDrawRange(0, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uHalfRes: { value: new THREE.Vector2(640, 360) } },
    vertexShader: `attribute vec3 aOther; attribute float aSide; attribute float aTip; attribute vec3 aColor; attribute float aWidth; attribute float aMinPx;
      uniform vec2 uHalfRes; varying vec3 vC; varying float vS; varying float vT;
      void main() {
        vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec4 b = projectionMatrix * modelViewMatrix * vec4(aOther, 1.0);
        if (a.w < 0.05) a = mix(b, a, (b.w - 0.05) / max(1e-4, b.w - a.w));
        if (b.w < 0.05) b = mix(a, b, (a.w - 0.05) / max(1e-4, a.w - b.w));
        vec2 sa = a.xy / a.w * uHalfRes, sb = b.xy / b.w * uHalfRes;
        vec2 d = sa - sb; float l = length(d); d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
        vec2 nrm = vec2(-d.y, d.x);
        float px = max(aMinPx, aWidth * projectionMatrix[1][1] * uHalfRes.y / a.w);
        a.xy += nrm * aSide * px / uHalfRes * a.w;
        gl_Position = a; vC = aColor; vS = aSide; vT = aTip; }`,
    fragmentShader: `varying vec3 vC; varying float vS; varying float vT;
      void main() { float e = 1.0 - vS * vS; gl_FragColor = vec4(vC * e * e, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  mat.toneMapped = false;
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.name = 'swat_beams';
  scene.add(mesh);
  // tracer pool
  const TMAX = 40;
  const T = { ax: new Float32Array(TMAX), ay: new Float32Array(TMAX), az: new Float32Array(TMAX), bx: new Float32Array(TMAX), by: new Float32Array(TMAX), bz: new Float32Array(TMAX),
    d: new Float32Array(TMAX), t: new Float32Array(TMAX), v: new Float32Array(TMAX), len: new Float32Array(TMAX), n: 0 };
  let seg = 0;   // segments written this frame
  function writeSeg(ax, ay, az, bx, by, bz, r, gg, b, rTail, gTail, bTail, width, minPx) {
    if (seg >= max) return;
    const v = seg * 4;
    for (let k = 0; k < 4; k++) {
      const atB = k >= 2, i3 = (v + k) * 3;
      pos[i3] = atB ? bx : ax; pos[i3 + 1] = atB ? by : ay; pos[i3 + 2] = atB ? bz : az;
      oth[i3] = atB ? ax : bx; oth[i3 + 1] = atB ? ay : by; oth[i3 + 2] = atB ? az : bz;
      colr[i3] = atB ? r : rTail; colr[i3 + 1] = atB ? gg : gTail; colr[i3 + 2] = atB ? b : bTail;
      wid[v + k] = width; minpx[v + k] = minPx;
    }
    seg++;
  }
  // a bullet streak travelling from A to B at `speed` m/s (visual speed)
  function tracer(ax, ay, az, bx, by, bz, speed = 520, len = 7) {
    let i = T.n < TMAX ? T.n++ : 0;
    if (i === 0 && T.n === TMAX) { // pool full: reuse the oldest (largest progress)
      let best = 0; for (let k = 1; k < TMAX; k++) if (T.t[k] / T.d[k] > T.t[best] / T.d[best]) best = k; i = best;
    }
    T.ax[i] = ax; T.ay[i] = ay; T.az[i] = az; T.bx[i] = bx; T.by[i] = by; T.bz[i] = bz;
    T.d[i] = Math.max(0.01, Math.hypot(bx - ax, by - ay, bz - az)); T.t[i] = -1; T.v[i] = speed; T.len[i] = len;   // -1: not drawn yet
  }
  // immediate-mode line for this frame only (lasers)
  function line(ax, ay, az, bx, by, bz, r, gg, b, width = 0.012, minPx = 1.2) { writeSeg(ax, ay, az, bx, by, bz, r, gg, b, r, gg, b, width, minPx); }
  // green aim laser from a to b (Vector3s), brightness k: called for every aiming operator every frame, so it takes
  // references and one number (each double argument of a non-inlined call is a boxed number in V8)
  function laser(a, b, k) { writeSeg(a.x, a.y, a.z, b.x, b.y, b.z, 0.15 * k, 1.0 * k, 0.3 * k, 0.15 * k, 1.0 * k, 0.3 * k, 0.006, 1.1); }
  // begin(): call once per frame before line(); animates tracers and writes them first
  function begin(dt) {
    seg = 0;
    let i = 0;
    while (i < T.n) {
      // a new round's first frame is drawn from the muzzle (else a pistol shot at 9 m would be past its end before
      // it was ever drawn); then it flies at its speed
      T.t[i] = T.t[i] < 0 ? Math.min(T.d[i], T.len[i]) : T.t[i] + dt * T.v[i];
      const head = T.t[i], tail = head - T.len[i];
      if (tail >= T.d[i]) { // done: swap-remove
        const j = --T.n;
        if (i !== j) { T.ax[i] = T.ax[j]; T.ay[i] = T.ay[j]; T.az[i] = T.az[j]; T.bx[i] = T.bx[j]; T.by[i] = T.by[j]; T.bz[i] = T.bz[j]; T.d[i] = T.d[j]; T.t[i] = T.t[j]; T.v[i] = T.v[j]; T.len[i] = T.len[j]; }
        continue;
      }
      const h = Math.min(1, head / T.d[i]), tl = Math.max(0, tail / T.d[i]);
      const dx = T.bx[i] - T.ax[i], dy = T.by[i] - T.ay[i], dz = T.bz[i] - T.az[i];
      writeSeg(T.ax[i] + dx * tl, T.ay[i] + dy * tl, T.az[i] + dz * tl, T.ax[i] + dx * h, T.ay[i] + dy * h, T.az[i] + dz * h,
        3.2, 2.4, 1.2, 0.35, 0.18, 0.05, 0.03, 2.2);
      i++;
    }
  }
  function end(halfW, halfH) {
    if (halfW) mat.uniforms.uHalfRes.value.set(halfW, halfH);
    g.setDrawRange(0, seg * 6);
    if (seg) { A.pos.needsUpdate = A.oth.needsUpdate = A.col.needsUpdate = A.wid.needsUpdate = A.min.needsUpdate = true; }
  }
  function clear() { T.n = 0; seg = 0; g.setDrawRange(0, 0); }
  return { tracer, line, laser, begin, end, clear, mesh, get tracers() { return T.n; }, get segments() { return seg; } };
}

// ------------------------------------------------------------------ searchlight (TrakkaBeam A800-like xenon, ~6000 K)
export function createSearchlight(scene) {
  const spot = new THREE.SpotLight(0xf4f6ff, 0, 0, 0.07, 0.45, 0);   // intensity 0 until used, no range limit, no decay
  spot.castShadow = false; spot.name = 'polair_searchlight';
  const target = new THREE.Object3D(); target.name = 'polair_searchlight_target';
  spot.target = target;
  // unit cone: apex at the origin, 1 m long along +Z, radius tan(angle) at z = 1
  const coneGeo = new THREE.CylinderGeometry(0, 1, 1, 28, 6, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uI: { value: 0 }, uC: { value: new THREE.Color(0xf4f6ff) } },
    vertexShader: `varying float vZ; varying vec3 vN; varying vec3 vV;
      void main() { vZ = position.z; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uI; uniform vec3 uC; varying float vZ; varying vec3 vN; varying vec3 vV;
      void main() { float edge = abs(dot(normalize(vN), normalize(vV))); edge = pow(edge, 1.6);
        float along = pow(clamp(1.0 - vZ, 0.0, 1.0), 1.3) * 0.85 + 0.15;
        gl_FragColor = vec4(uC * uI * edge * along, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true,
  });
  coneMat.toneMapped = false;
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.name = 'polair_beam'; cone.frustumCulled = false; cone.renderOrder = 4; cone.visible = false;
  // day marker: pulsing ring under a spotted suspect (5 stars, POLAIR has eyes on you). f0033: added (additive) onto
  // sunlit concrete it washed out to a big cream-yellow circle that read as a stray decal - drawn over the ground now, so
  // it stays the QPS red it is meant to be
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xd8231a, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  ringMat.toneMapped = false;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.5, 1.85, 40).rotateX(-Math.PI / 2), ringMat);
  ring.name = 'polair_spotted'; ring.renderOrder = 4; ring.visible = false;
  let added = false;
  function ensureAdded() { if (added) return; added = true; scene.add(spot, target, cone, ring); }
  const _d = new THREE.Vector3();
  // point the beam from (x,y,z) at (tx,ty,tz); intensity 0..1
  function aim(x, y, z, tx, ty, tz, halfAngle, intensity, coneAlpha) {
    ensureAdded();
    spot.position.set(x, y, z); target.position.set(tx, ty, tz); target.updateMatrixWorld();
    // never toggle a light's .visible: three.js counts visible lights per program, so a change recompiles every
    // lit material in view. Once added, the lights stay in the scene and only their intensity changes.
    spot.angle = halfAngle; spot.intensity = intensity;
    _d.set(tx - x, ty - y, tz - z); const L = _d.length();
    cone.visible = coneAlpha > 0.004;
    if (cone.visible) {
      cone.position.set(x, y, z);
      cone.lookAt(tx, ty, tz);            // the unit cone runs along +Z, lookAt points +Z at the target
      const r = Math.tan(halfAngle) * L;
      cone.scale.set(r, r, L);
      coneMat.uniforms.uI.value = coneAlpha;
    }
  }
  function marker(x, y, z, alpha, t) {
    ensureAdded();
    ring.visible = alpha > 0.01;
    if (!ring.visible) return;
    ring.position.set(x, y + 0.06, z);
    const s = 1 + 0.15 * Math.sin(t * 6);
    ring.scale.set(s, 1, s);
    ringMat.opacity = alpha * (0.6 + 0.25 * Math.sin(t * 6));
  }
  function off() { spot.intensity = 0; cone.visible = false; ring.visible = false; }
  return { spot, target, cone, ring, aim, marker, off, ensureAdded, get added() { return added; } };
}

// ------------------------------------------------------------------ audio
// Bell 429: 395 rpm main rotor, 4 blades -> ~26.3 Hz blade-pass "whop"; tail rotor est. ~2,400 rpm x 4 -> ~160 Hz buzz.
export const ROTOR_HZ = 395 / 60 * 4, TAIL_HZ = 160, SPEED_OF_SOUND = 343;
export function createSwatAudio(sfx) {
  let rotor = null, echo = null, lastShot = -1;
  const RU = { gain: 0, doppler: 1, dist: 0 };   // rotorUpdate() result, reused (called every frame)
  const C = () => sfx?.ctx || null;
  function noiseSrc(C, buf) { const s = C.createBufferSource(); s.buffer = buf; s.loop = true; return s; }
  function whiteBuf(C) {
    if (sfx.white) return sfx.white;
    const len = C.sampleRate, b = C.createBuffer(1, len, C.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return (sfx.white = b);
  }
  function brownBuf(C) {
    if (sfx.brown) return sfx.brown;
    const len = C.sampleRate * 2, b = C.createBuffer(1, len, C.sampleRate), d = b.getChannelData(0);
    let last = 0; for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    return (sfx.brown = b);
  }
  // ---- rotor: brown noise -> bandpass -> slap VCA (26 Hz pulse train) + tail buzz + turbine whine -> air LPF -> distance -> pan
  function buildRotor(ctx) {
    const out = ctx.createGain(); out.gain.value = 0;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const air = ctx.createBiquadFilter(); air.type = 'lowpass'; air.frequency.value = 4000; air.Q.value = 0.5;
    air.connect(out); if (pan) { out.connect(pan); pan.connect(sfx.master); } else out.connect(sfx.master);
    const src = noiseSrc(ctx, brownBuf(ctx));
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.7;
    const vca = ctx.createGain(); vca.gain.value = 0.12;
    src.connect(bp); bp.connect(vca); vca.connect(air);
    const lfo = ctx.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = ROTOR_HZ;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 255 * 2 - 1; curve[i] = Math.pow(Math.max(0, x), 7); } // sharp blade-slap pulse
    shaper.curve = curve;
    const depth = ctx.createGain(); depth.gain.value = 1.6;
    lfo.connect(shaper); shaper.connect(depth); depth.connect(vca.gain);
    const thump = ctx.createOscillator(); thump.type = 'sine'; thump.frequency.value = ROTOR_HZ * 2;
    const tg = ctx.createGain(); tg.gain.value = 0.05; thump.connect(tg); tg.connect(air);
    const tail = ctx.createOscillator(); tail.type = 'sawtooth'; tail.frequency.value = TAIL_HZ;
    const tlp = ctx.createBiquadFilter(); tlp.type = 'lowpass'; tlp.frequency.value = 700;
    const tailG = ctx.createGain(); tailG.gain.value = 0.02; tail.connect(tlp); tlp.connect(tailG); tailG.connect(air);
    const whine = noiseSrc(ctx, whiteBuf(ctx));
    const wbp = ctx.createBiquadFilter(); wbp.type = 'bandpass'; wbp.frequency.value = 5200; wbp.Q.value = 6;
    const wg = ctx.createGain(); wg.gain.value = 0.012; whine.connect(wbp); wbp.connect(wg); wg.connect(air);
    src.start(); lfo.start(); thump.start(); tail.start(); whine.start();
    return { out, pan, air, bp, lfo, thump, tail, wbp, nodes: [src, lfo, thump, tail, whine] };
  }
  // heli (x,y,z) with velocity (vx,vy,vz); listener (lx,ly,lz); camYaw for panning. on: 0..1 master fade.
  function rotorUpdate(x, y, z, vx, vy, vz, lx, ly, lz, camYaw, on) {
    const ctx = C(); if (!ctx) return null;
    if (!rotor) { if (on <= 0) return null; rotor = buildRotor(ctx); }
    const dx = x - lx, dy = y - ly, dz = z - lz, d = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
    const vr = -(vx * dx + vy * dy + vz * dz) / d;                 // + when the heli closes in
    const dop = SPEED_OF_SOUND / Math.max(60, SPEED_OF_SOUND - vr);
    const gain = on * 1.1 * 170 / (170 + d);
    const t = ctx.currentTime;
    rotor.out.gain.setTargetAtTime(gain, t, 0.15);
    rotor.air.frequency.setTargetAtTime(Math.max(600, 9000 * 260 / (260 + d)), t, 0.2);
    rotor.lfo.frequency.setTargetAtTime(ROTOR_HZ * dop, t, 0.1);
    rotor.thump.frequency.setTargetAtTime(ROTOR_HZ * 2 * dop, t, 0.1);
    rotor.tail.frequency.setTargetAtTime(TAIL_HZ * dop, t, 0.1);
    rotor.bp.frequency.setTargetAtTime(420 * dop, t, 0.1);
    rotor.wbp.frequency.setTargetAtTime(5200 * dop, t, 0.1);
    if (rotor.pan) {
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw), rx = -fz, rz = fx;   // camera right vector
      const hl = Math.sqrt(dx * dx + dz * dz) || 1;
      rotor.pan.pan.setTargetAtTime(Math.max(-0.85, Math.min(0.85, (dx * rx + dz * rz) / hl)) * 0.8, t, 0.1);
    }
    RU.gain = gain; RU.doppler = dop; RU.dist = d;
    return RU;
  }
  function rotorStop() {
    if (!rotor) return;
    const ctx = C();
    try { rotor.out.gain.setTargetAtTime(0, ctx.currentTime, 0.4); for (const n of rotor.nodes) n.stop(ctx.currentTime + 2); } catch { /* already stopped */ }
    rotor = null;
  }
  // ---- street-canyon echo bus (two damped delay lines), built once
  function echoBus(ctx) {
    if (echo) return echo;
    const inp = ctx.createGain(); inp.gain.value = 1;
    const out = ctx.createGain(); out.gain.value = 0.55; out.connect(sfx.master);
    for (const [dt, fb] of [[0.19, 0.32], [0.37, 0.26]]) {
      const d = ctx.createDelay(1.0); d.delayTime.value = dt;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1700;
      const f = ctx.createGain(); f.gain.value = fb;
      inp.connect(d); d.connect(lp); lp.connect(f); f.connect(d); lp.connect(out);
    }
    return (echo = inp);
  }
  function env(ctx, g, t0, peak, a, dec) {
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + a); g.gain.exponentialRampToValueAtTime(0.0001, t0 + a + dec);
  }
  function burst(ctx, buf, type, freq, q, peak, a, dec, dest, t0, stopAfter) {
    const s = ctx.createBufferSource(); s.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); env(ctx, g, t0, peak, a, dec);
    s.connect(f); f.connect(g); g.connect(dest);
    s.start(t0, Math.random() * 0.5); s.stop(t0 + stopAfter);
    return g;
  }
  // 5.56 mm carbine report heard at distance d (m)
  function shot(d) {
    const ctx = C(); if (!ctx) return 0;
    const v = 0.95 / (1 + d / 28); if (v < 0.01) return 0;
    const t = ctx.currentTime + (Math.abs(ctx.currentTime - lastShot) < 0.004 ? 0.004 : 0) + Math.min(0.25, d / SPEED_OF_SOUND);
    lastShot = t;
    const bus = echoBus(ctx), dry = sfx.master;
    const bright = Math.max(900, 5200 * 60 / (60 + d));
    burst(ctx, whiteBuf(ctx), 'bandpass', bright, 0.6, v * 0.9, 0.001, 0.07, dry, t, 0.12);
    const body = burst(ctx, brownBuf(ctx), 'lowpass', 520, 0.7, v * 1.1, 0.002, 0.22, dry, t, 0.3);
    body.connect(bus);
    const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sine';
    o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    env(ctx, og, t, v * 0.7, 0.002, 0.14); o.connect(og); og.connect(dry); og.connect(bus); o.start(t); o.stop(t + 0.2);
    return v;
  }
  // supersonic crack of a round passing close
  function snap(closeness) {
    const ctx = C(); if (!ctx) return;
    const t = ctx.currentTime;
    burst(ctx, whiteBuf(ctx), 'highpass', 2600, 0.7, 0.35 * closeness, 0.0008, 0.03, sfx.master, t, 0.06);
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'triangle';
    o.frequency.setValueAtTime(3400, t); o.frequency.exponentialRampToValueAtTime(900, t + 0.09);
    env(ctx, g, t, 0.05 * closeness, 0.002, 0.08); o.connect(g); g.connect(sfx.master); o.start(t); o.stop(t + 0.12);
  }
  function ricochet(d) {
    const ctx = C(); if (!ctx) return;
    const v = 0.25 / (1 + d / 20); if (v < 0.01) return;
    const t = ctx.currentTime + 0.02, o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine';
    const f = 2200 + Math.random() * 1600;
    o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 0.45, t + 0.28);
    env(ctx, g, t, v, 0.003, 0.26); o.connect(g); g.connect(sfx.master); o.start(t); o.stop(t + 0.32);
  }
  function metal(d) {
    const ctx = C(); if (!ctx) return;
    const v = 0.5 / (1 + d / 20); if (v < 0.01) return;
    const t = ctx.currentTime;
    burst(ctx, whiteBuf(ctx), 'bandpass', 3000, 3, v, 0.001, 0.09, sfx.master, t, 0.12);
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'square';
    o.frequency.setValueAtTime(1500 + Math.random() * 500, t); o.frequency.exponentialRampToValueAtTime(700, t + 0.1);
    env(ctx, g, t, v * 0.12, 0.001, 0.1); o.connect(g); g.connect(sfx.master); o.start(t); o.stop(t + 0.14);
  }
  function thud(d) {
    const ctx = C(); if (!ctx) return;
    const v = 0.4 / (1 + d / 15); if (v < 0.01) return;
    burst(ctx, brownBuf(ctx), 'lowpass', 700, 0.8, v, 0.002, 0.08, sfx.master, ctx.currentTime, 0.12);
  }
  // loud-hailer: short squelch before a PA line
  function paSquelch() {
    const ctx = C(); if (!ctx) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'square'; o.frequency.value = 1150;
    env(ctx, g, t, 0.05, 0.005, 0.12); o.connect(g); g.connect(sfx.master); o.start(t); o.stop(t + 0.15);
  }
  // (the audio play log, F9: each of these as 'swat: <name>')
  return AudioLog.wrap({ rotorUpdate, rotorStop, shot, snap, ricochet, metal, thud, paSquelch, get rotorOn() { return !!rotor; } },
    ['shot', 'snap', 'ricochet', 'metal', 'thud', 'paSquelch'], 'swat: ', { category: 'SERT and POLAIR', when: () => !!sfx?.ctx });
}
