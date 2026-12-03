// Drift effects for the player's car (src/crime.js updateDriving): tyre marks, tyre smoke, burnouts, the squeal's level.
//   marks   dark rubber streaks behind the rear wheels while the car slides (car.vs), the handbrake drags it, it brakes
//           hard or spins its wheels. ONE ring buffer of quads (one dynamic BufferGeometry, one draw, no shadow), the
//           oldest overwritten; each vertex carries its birth time, so the fade (DRIFT.markLife s) runs in the shader and
//           the CPU only writes the new segments. polygonOffset + 2 cm over the road: no z-fighting.
//   smoke   soft grey puffs from the rear wheels, scaled by the slip: a second ring of billboard quads whose whole life
//           (drift, rise, growth, fade) is in the vertex shader from its birth time and start velocity - one draw,
//           nothing updated per frame but a time uniform.
//   burnout THROTTLE with BRAKE or the handbrake (W + S / Space / Shift; on a phone the stick forward + BRAKE) near
//           standstill: the rear wheels spin at speed (mesh.userData.rearSpin, src/assets.js animateVehicleWheels), the
//           car is held with a gentle creep forward and a wiggle (steer to swing it round), smoke and marks in place.
//           Letting go of the brake with the throttle still held launches it harder for a moment.
//   sound   level / burn / pitch for src/audio.js skid() (src/skidsynth.js), eased, 0 when nothing's happening.
// Cars, utes, taxis and police cars (not buses, the Metro, boats or scooters). Pools are fixed per tier (DRIFT.tiers):
// nothing is allocated after creation, both meshes hide when everything has faded (no draw at all then).
//   const fx = createDriftFx(scene, { tier: 'desktop' | 'touch' | 'lite', night: () => 0..1 })
//   fx.pre(dt, car, input) -> the input to drive with this frame   fx.post(dt, car, input) -> the skid level (0..1)
//   fx.update(dt, playerCar)  once a frame (leaving the car ends its burnout)   fx.warm(on)   fx.dispose()
// Two wheels (2026-10-24, the owner: drift on everything two-wheeled - the Lime, the e-bikes, the kids' bikes): a hard
// skid is the back brake (S / the stick back) with the bars turned at speed: the tail steps out (a little extra yaw),
// the bike leans in a touch, ONE thin streak from the rear tyre and small puffs, through the same two pools as the car
// (no new meshes, no new draws), and a lighter, higher squeal (main.js: sfx.skid at BIKE_DRIFT.squeal x the level).
//   bikeSkid(S, dt, v, brake, str)                the level 0..1 (pure: tools/test_drift.mjs)
//   fx.bike(dt, x, z, y, heading, v, rearZ, brake, str) -> the level; fx.bikeEnd() when you get off
import * as THREE from '../vendor/three/three.module.js';

export const DRIFT = Object.freeze({
  tiers: Object.freeze({
    desktop: Object.freeze({ marks: 600, smoke: 128, rate: 22 }),
    touch: Object.freeze({ marks: 250, smoke: 56, rate: 10 }),
    lite: Object.freeze({ marks: 120, smoke: 32, rate: 6 }),
  }),
  markLife: 24,          // s for a mark to fade out (linear, in the shader)
  markW: 0.22,           // m wide
  markStep: 0.5,         // m of travel per segment
  markIdle: 0.22,        // s between segments when it isn't moving (a burnout's patch)
  markAlpha: 0.62,
  markY: 0.02,           // m over the road
  smokeLife: Object.freeze([1.3, 2.3]),
  slipFrom: 1.1,         // m/s sideways where marks / smoke start (car.vs)
  slipFull: 6,
  burnV: 3,              // m/s: below this, throttle + brake is a burnout (above: plain braking / a handbrake slide)
  burnCreep: 0.45,       // m/s forward it creeps while burning
  burnYaw: 0.9,          // rad/s of swing at full lock while burning
  spin: 17,              // m/s the rear tyres' surface turns at in a burnout (the wheel animation)
  launch: Object.freeze({ t: 0.9, acc: 5.5, after: 0.35 }),   // s, m/s^2, s of burnout needed first
  ease: 9,               // 1/s: the level's smoothing
});
// a two-wheeler's skid: from (m/s) up, the level builds over ~1/ease s; yaw: the tail's extra swing (rad/s at level 1);
// lean: extra lean into it (rad); markW: its one streak's width (m, a car's 0.22); puff: smoke size x a car's;
// squeal: [level x, pitch] for sfx.skid (pitch over 1: higher than any car's)
export const BIKE_DRIFT = Object.freeze({ from: 4, ease: 7, yaw: 1.1, lean: 0.12, markW: 0.075, puff: 0.42, rate: 0.5, squeal: Object.freeze([0.6, 1.5]) });
/** the skid level (0..1) of a two-wheeler this step: back brake + the bars turned, at speed. S: { level } */
export function bikeSkid(S, dt, v, brake, str) {
  const st = Math.abs(str || 0);
  const want = brake && st > 0.3 && v > BIKE_DRIFT.from ? Math.min(1, 0.4 + (v - BIKE_DRIFT.from) / 6) * Math.min(1, st) : 0;
  S.level += (want - S.level) * (1 - Math.exp(-BIKE_DRIFT.ease * dt));
  if (!want && S.level < 0.005) S.level = 0;
  return S.level;
}
import { burnPre, burnPost, canBurn } from './sim/burnout.js';   // (the burnout's physics: shared with the online room and prediction)
const isDriftCar = canBurn;

export function createDriftFx(scene, o = {}) {
  const T = DRIFT.tiers[o.tier] || DRIFT.tiers.desktop;
  const night = o.night || (() => 0);
  const MM = T.marks, SM = T.smoke;
  let now = 0;                                                       // (own clock: dt summed; the shaders' uNow)
  const stats = { marks: 0, puffs: 0, burnouts: 0, launches: 0 };

  // ------------------------------------------------------------------ marks
  const mPos = new Float32Array(MM * 4 * 3), mInfo = new Float32Array(MM * 4 * 3);   // info: born, alpha, side (-1 / 1)
  const mIdx = new Uint16Array(MM * 6);
  for (let s = 0; s < MM; s++) { const v = s * 4, k = s * 6; mIdx[k] = v; mIdx[k + 1] = v + 1; mIdx[k + 2] = v + 2; mIdx[k + 3] = v + 1; mIdx[k + 4] = v + 3; mIdx[k + 5] = v + 2; }   // (facing up)
  for (let i = 0; i < MM * 4; i++) mInfo[i * 3] = -1e6;              // (unwritten: long dead)
  const mg = new THREE.BufferGeometry();
  const aMPos = new THREE.BufferAttribute(mPos, 3).setUsage(THREE.DynamicDrawUsage);
  const aMInfo = new THREE.BufferAttribute(mInfo, 3).setUsage(THREE.DynamicDrawUsage);
  mg.setAttribute('position', aMPos); mg.setAttribute('aInfo', aMInfo); mg.setIndex(new THREE.BufferAttribute(mIdx, 1));
  mg.setDrawRange(0, 0);
  const fogU = THREE.UniformsLib.fog;
  const markMat = new THREE.ShaderMaterial({
    name: 'drift_marks', transparent: true, depthWrite: false,   // (no fog: the night fog's colour lifted the dark rubber into pale streaks)
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    uniforms: THREE.UniformsUtils.merge([{ uNow: { value: 0 }, uLife: { value: DRIFT.markLife }, uColor: { value: new THREE.Color(0.012, 0.011, 0.01) } }]),
    vertexShader: `attribute vec3 aInfo; uniform float uNow; uniform float uLife; varying float vA; varying float vS;
      void main() {
        float age = uNow - aInfo.x;
        vA = aInfo.y * clamp(1.0 - age / uLife, 0.0, 1.0); vS = aInfo.z;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `uniform vec3 uColor; varying float vA; varying float vS;
      void main() {
        float a = vA * (1.0 - vS * vS * vS * vS);                  // soft along the edges
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
        #include <colorspace_fragment>
      }`,
  });
  const marks = new THREE.Mesh(mg, markMat);
  marks.name = 'drift_marks'; marks.frustumCulled = false; marks.castShadow = marks.receiveShadow = false; marks.renderOrder = 1; marks.visible = false;
  let mHead = 0, mFill = 0, mLast = -1e6, mLo = MM, mHi = -1;
  // a segment from (x0, z0) to (x1, z1) at height y, alpha a0 -> a1
  function addMark(x0, z0, x1, z1, y, a0, a1, w = DRIFT.markW) {
    let dx = x1 - x0, dz = z1 - z0; const l = Math.hypot(dx, dz);
    if (l < 1e-3) return;
    dx /= l; dz /= l;
    const hw = w / 2, px = -dz * hw, pz = dx * hw, s = mHead;
    mHead = (mHead + 1) % MM; if (mFill < MM) mFill++;
    const v = s * 12;
    mPos[v] = x0 - px; mPos[v + 1] = y; mPos[v + 2] = z0 - pz;
    mPos[v + 3] = x0 + px; mPos[v + 4] = y; mPos[v + 5] = z0 + pz;
    mPos[v + 6] = x1 - px; mPos[v + 7] = y; mPos[v + 8] = z1 - pz;
    mPos[v + 9] = x1 + px; mPos[v + 10] = y; mPos[v + 11] = z1 + pz;
    mInfo[v] = now; mInfo[v + 1] = a0; mInfo[v + 2] = -1;
    mInfo[v + 3] = now; mInfo[v + 4] = a0; mInfo[v + 5] = 1;
    mInfo[v + 6] = now; mInfo[v + 7] = a1; mInfo[v + 8] = -1;
    mInfo[v + 9] = now; mInfo[v + 10] = a1; mInfo[v + 11] = 1;
    if (s < mLo) mLo = s; if (s > mHi) mHi = s;
    mLast = now; stats.marks++;
  }

  // ------------------------------------------------------------------ smoke
  const sPos = new Float32Array(SM * 4 * 3), sVel = new Float32Array(SM * 4 * 3), sInfo = new Float32Array(SM * 4 * 4);
  const sCorner = new Float32Array(SM * 4 * 2), sIdx = new Uint16Array(SM * 6);
  for (let s = 0; s < SM; s++) {
    const v = s * 4, k = s * 6;
    sIdx[k] = v; sIdx[k + 1] = v + 1; sIdx[k + 2] = v + 2; sIdx[k + 3] = v + 2; sIdx[k + 4] = v + 1; sIdx[k + 5] = v + 3;
    sCorner.set([-1, -1, 1, -1, -1, 1, 1, 1], v * 2);
    for (let c = 0; c < 4; c++) sInfo[(v + c) * 4] = -1e6;
  }
  const sg = new THREE.BufferGeometry();
  const aSPos = new THREE.BufferAttribute(sPos, 3).setUsage(THREE.DynamicDrawUsage);
  const aSVel = new THREE.BufferAttribute(sVel, 3).setUsage(THREE.DynamicDrawUsage);
  const aSInfo = new THREE.BufferAttribute(sInfo, 4).setUsage(THREE.DynamicDrawUsage);   // born, life, size, alpha
  sg.setAttribute('position', aSPos); sg.setAttribute('aVel', aSVel); sg.setAttribute('aInfo', aSInfo);
  sg.setAttribute('aCorner', new THREE.BufferAttribute(sCorner, 2)); sg.setIndex(new THREE.BufferAttribute(sIdx, 1));
  sg.setDrawRange(0, 0);
  const smokeMat = new THREE.ShaderMaterial({
    name: 'drift_smoke', transparent: true, depthWrite: false, fog: true,
    uniforms: THREE.UniformsUtils.merge([fogU, { uNow: { value: 0 }, uColor: { value: new THREE.Color(0.62, 0.62, 0.64) } }]),
    vertexShader: `attribute vec3 aVel; attribute vec4 aInfo; attribute vec2 aCorner; uniform float uNow;
      varying vec2 vC; varying float vA;
      #include <fog_pars_vertex>
      void main() {
        float t = uNow - aInfo.x, u = t / aInfo.y;
        if (u < 0.0 || u > 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; vC = aCorner; return; }
        // carried off by its start velocity (dragged to a stop), rising and spreading as it cools
        vec3 p = position + aVel * (1.0 - exp(-1.8 * t)) / 1.8 + vec3(0.0, 0.55 * t + 0.25 * t * t, 0.0);
        float sz = aInfo.z * (0.45 + 1.9 * sqrt(u));
        float sp = aInfo.x * 7.13;                                   // (a random-ish turn per puff)
        vec2 c = mat2(cos(sp), sin(sp), -sin(sp), cos(sp)) * aCorner;
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        mvPosition.xy += c * sz;
        gl_Position = projectionMatrix * mvPosition;
        vC = aCorner; vA = aInfo.w * smoothstep(0.0, 0.08, u) * (1.0 - u) * (1.0 - u);
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform vec3 uColor; varying vec2 vC; varying float vA;
      #include <fog_pars_fragment>
      void main() {
        float r = length(vC);
        float a = vA * smoothstep(1.0, 0.15, r) * (0.8 + 0.2 * sin(vC.x * 5.0 + vC.y * 3.0));
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const smoke = new THREE.Mesh(sg, smokeMat);
  smoke.name = 'drift_smoke'; smoke.frustumCulled = false; smoke.castShadow = smoke.receiveShadow = false; smoke.renderOrder = 5; smoke.visible = false;
  let sHead = 0, sFill = 0, sLast = -1e6, sLo = SM, sHi = -1;
  let seed = 0x9e3779b9;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  function addPuff(x, y, z, vx, vy, vz, size, alpha) {
    const s = sHead; sHead = (sHead + 1) % SM; if (sFill < SM) sFill++;
    const life = DRIFT.smokeLife[0] + rnd() * (DRIFT.smokeLife[1] - DRIFT.smokeLife[0]);
    for (let c = 0; c < 4; c++) {
      const v = (s * 4 + c) * 3, w = (s * 4 + c) * 4;
      sPos[v] = x; sPos[v + 1] = y; sPos[v + 2] = z; sVel[v] = vx; sVel[v + 1] = vy; sVel[v + 2] = vz;
      sInfo[w] = now; sInfo[w + 1] = life; sInfo[w + 2] = size; sInfo[w + 3] = alpha;
    }
    if (s < sLo) sLo = s; if (s > sHi) sHi = s;
    sLast = now; stats.puffs++;
  }
  if (scene) { scene.add(marks); scene.add(smoke); }

  // ------------------------------------------------------------------ the car
  // per-car state lives on the car (car._drift) - only ever the one you're driving
  const din = { throttle: false, brake: false, steerIn: 0, handbrake: false, feel: true };   // (reused: no allocation)
  let carNow = null;
  function stateOf(car) {
    return car._drift || (car._drift = { burn: false, burnT: 0, launchT: 0, level: 0, burnK: 0, pitch: 0, wx: [0, 0], wz: [0, 0], wy: 0, have: false, idleT: 0, smokeAcc: 0, wig: 0 });
  }
  /** before driving: a burnout drives with the pedals off (it is held in place here, not braked by the physics) */
  function pre(dt, car, input) {
    carNow = car;
    const D = stateOf(car);
    const can = isDriftCar(car);
    const out = burnPre(dt, car, input, can, din);   // (src/sim/burnout.js: the state on the car; the show reads it)
    if (car.bStart) stats.burnouts++; if (car.bLaunchStart) stats.launches++;
    const burning = !!car.bOn; D.burn = burning; D.burnT = car.bT || 0; D.launchT = car.bLaunch || 0;
    const spin = !can ? 0 : burning ? DRIFT.spin : D.launchT > 0 ? DRIFT.spin * 0.6 * (D.launchT / DRIFT.launch.t)
      : input.throttle && input.handbrake && car.v > DRIFT.burnV ? DRIFT.spin * 0.4 : 0;   // (a power slide: wheelspin too)
    if (car.mesh) car.mesh.userData.rearSpin = spin;
    return out;
  }
  /** after driving: the burnout's creep and wiggle, a launch's shove, then marks, smoke and the squeal's level */
  function post(dt, car, input) {
    const D = stateOf(car);
    burnPost(dt, car, input);   // (src/sim/burnout.js: the creep and wiggle, the launch, the power slide - the same arithmetic the room runs)
    D.burn = !!car.bOn; D.burnT = car.bT || 0; D.launchT = car.bLaunch || 0;
    // how hard the rear tyres are working, 0..1
    const sp = Math.abs(car.v), slide = Math.abs(car.vs || 0);
    const slipK = Math.max(0, Math.min(1, (slide - DRIFT.slipFrom) / (DRIFT.slipFull - DRIFT.slipFrom)));
    const hbK = input.handbrake && sp > 4 && !D.burn ? Math.min(0.7, sp / 22) : 0;
    const brK = input.brake && !input.handbrake && car.v > 12 && (car.brakeP || 0) >= 1 ? 0.3 : 0;
    const burnK = D.burn ? 0.85 : D.launchT > 0 ? 0.65 * D.launchT / DRIFT.launch.t : 0;
    const target = isDriftCar(car) || slipK > 0 ? Math.max(slipK, hbK, brK, burnK) : 0;
    const e = 1 - Math.exp(-DRIFT.ease * dt);
    D.level += (target - D.level) * e;
    if (D.level < 0.005 && target === 0) D.level = 0;
    D.burnK += ((D.burn ? 1 : D.launchT > 0 ? 0.6 : 0) - D.burnK) * e;
    D.pitch = Math.min(1, D.burn ? 0.75 : slide / 9 + sp / 45);
    if (!isDriftCar(car) || car.inWater || car.sinking) { D.have = false; return D.level; }
    emit(dt, car, D, target);
    return D.level;
  }
  function emit(dt, car, D, target) {
    const P = car.profile || {}, h = car.heading, fx = Math.sin(h), fz = Math.cos(h), rx = -fz, rz = fx;
    const back = Math.min(P.wheelbase || 2.7, car.len * 0.62) / 2, side = Math.max(0.5, (car.wid || 1.8) / 2 - 0.22);
    const y = (Number.isFinite(car.y) ? car.y : 0) + DRIFT.markY;
    const cx = car.x - fx * back, cz = car.z - fz * back;
    const marking = target > 0.12;                                     // (on a deck too: it's a road)
    if (!marking) { D.have = false; D.smokeAcc = 0; return; }
    const a = DRIFT.markAlpha * Math.min(1, 0.35 + target);
    const moved = D.have ? Math.hypot(cx - (D.wx[0] + D.wx[1]) / 2, cz - (D.wz[0] + D.wz[1]) / 2) : 0;
    D.idleT += dt;
    if (!D.have || Math.abs(y - D.wy) > 0.5 || moved > 6) {          // (a new streak: start it here)
      for (let i = 0; i < 2; i++) { const s = i ? side : -side; D.wx[i] = cx + rx * s; D.wz[i] = cz + rz * s; }
      D.wy = y; D.have = true; D.idleT = 0;
    } else if (moved >= DRIFT.markStep || (D.burn && D.idleT >= DRIFT.markIdle)) {
      for (let i = 0; i < 2; i++) {
        const s = i ? side : -side;
        let x1 = cx + rx * s, z1 = cz + rz * s;
        if (moved < 0.2) { const j = (rnd() - 0.5) * 0.12; x1 = D.wx[i] + fx * 0.35 + rx * j; z1 = D.wz[i] + fz * 0.35 + rz * j; }   // (in place: a short scrub)
        addMark(moved < 0.2 ? x1 - fx * 0.7 : D.wx[i], moved < 0.2 ? z1 - fz * 0.7 : D.wz[i], x1, z1, y, a, a);
        if (moved >= 0.2) { D.wx[i] = x1; D.wz[i] = z1; }
      }
      D.wy = y; D.idleT = 0;
    }
    // smoke: per wheel, a rate scaled by the slip (more in a burnout)
    D.smokeAcc += dt * T.rate * Math.max(0, target - 0.15) * (D.burn ? 1.4 : 1);
    let n = D.smokeAcc | 0; D.smokeAcc -= n;
    if (n > 4) n = 4;
    const vx = Math.sin(h) * car.v - Math.cos(h) * (car.vs || 0), vz = Math.cos(h) * car.v + Math.sin(h) * (car.vs || 0);
    for (let k = 0; k < n; k++) {
      const s = (k & 1 ? side : -side), j = (rnd() - 0.5) * 0.3;
      const kick = D.burn ? 2.2 : 0.8;                               // (a burnout throws it out behind)
      addPuff(cx + rx * s + fx * j, y + 0.18, cz + rz * s + fz * j,
        vx * 0.35 - fx * kick + (rnd() - 0.5) * 0.8, 0.3 + rnd() * 0.4, vz * 0.35 - fz * kick + (rnd() - 0.5) * 0.8,
        0.55 + rnd() * 0.3 + target * 0.35, 0.28 + 0.32 * target);
    }
  }
  /** the end of a drive (you got out, died, swapped car): wheels back to normal, no burnout held over */
  function leave(car) {
    if (!car) return;
    if (car.mesh?.userData) car.mesh.userData.rearSpin = 0;
    const D = car._drift; if (D) { D.burn = false; D.burnT = 0; D.launchT = 0; D.level = 0; D.burnK = 0; D.have = false; D.smokeAcc = 0; }
  }

  // ------------------------------------------------------------------ two wheels (the player's bike / Lime)
  const BS = { level: 0, have: false, x: 0, z: 0, y: 0, acc: 0 };
  /** a skid on two wheels this frame (see the header): (x, z, y) the bike on the ground, rearZ its rear tyre's contact
   *  along it (m, -: behind). -> the level 0..1 (0: nothing) */
  function bike(dt, x, z, y, heading, v, rearZ, brake, str) {
    const L = bikeSkid(BS, dt, v, brake, str);
    if (L < 0.12) { BS.have = false; BS.acc = 0; return L; }
    const fx = Math.sin(heading), fz = Math.cos(heading), sd = str > 0 ? 1 : -1;
    // the tail stepped out to the outside of the turn a little: the streak runs a touch wide of the bike's line
    const cx = x + fx * rearZ - fz * sd * 0.12 * L, cz = z + fz * rearZ + fx * sd * 0.12 * L, yy = (Number.isFinite(y) ? y : 0) + DRIFT.markY;
    if (!BS.have || Math.abs(yy - BS.y) > 0.5 || Math.hypot(cx - BS.x, cz - BS.z) > 6) { BS.x = cx; BS.z = cz; BS.y = yy; BS.have = true; }
    else if (Math.hypot(cx - BS.x, cz - BS.z) >= DRIFT.markStep) {
      const a = DRIFT.markAlpha * Math.min(1, 0.3 + L) * 0.85;
      addMark(BS.x, BS.z, cx, cz, yy, a, a, BIKE_DRIFT.markW);
      BS.x = cx; BS.z = cz; BS.y = yy;
    }
    BS.acc += dt * T.rate * BIKE_DRIFT.rate * Math.max(0, L - 0.15);
    let n = BS.acc | 0; BS.acc -= n; if (n > 2) n = 2;
    for (let k = 0; k < n; k++) {
      addPuff(cx + (rnd() - 0.5) * 0.15, yy + 0.12, cz + (rnd() - 0.5) * 0.15, fx * v * 0.3 + (rnd() - 0.5) * 0.6, 0.25 + rnd() * 0.3, fz * v * 0.3 + (rnd() - 0.5) * 0.6,
        (0.55 + rnd() * 0.3 + L * 0.35) * BIKE_DRIFT.puff, 0.22 + 0.25 * L);
    }
    return L;
  }
  function bikeEnd() { BS.level = 0; BS.have = false; BS.acc = 0; }

  // ------------------------------------------------------------------ once a frame
  const range = (attr, lo, hi, per) => {
    attr.clearUpdateRanges();
    if (hi >= lo) attr.addUpdateRange(lo * per, (hi - lo + 1) * per);
    attr.needsUpdate = true;
  };
  function update(dt, playerCar = null) {
    if (carNow && carNow !== playerCar) { leave(carNow); carNow = null; }
    now += dt;
    markMat.uniforms.uNow.value = now; smokeMat.uniforms.uNow.value = now;
    if (mHi >= 0) {
      // a frame that wrapped round the ring writes both ends: one range from the lowest slot to the highest
      range(aMPos, mLo, mHi, 12); range(aMInfo, mLo, mHi, 12);
      mg.setDrawRange(0, mFill * 6); mLo = MM; mHi = -1;
    }
    if (sHi >= 0) {
      range(aSPos, sLo, sHi, 12); range(aSVel, sLo, sHi, 12); range(aSInfo, sLo, sHi, 16);
      sg.setDrawRange(0, sFill * 6); sLo = SM; sHi = -1;
    }
    marks.visible = warmOn || now - mLast < DRIFT.markLife;
    smoke.visible = warmOn || now - sLast < DRIFT.smokeLife[1];
    if (smoke.visible) {                                             // (dimmer at night: grey lit by the street, not glowing)
      const k = 1 - 0.82 * night();
      smokeMat.uniforms.uColor.value.setRGB(0.62 * k, 0.62 * k, 0.64 * k);
    }
  }
  let warmOn = false;
  /** shown for the shader warm-up (src/main.js warmShaders): both programs built before the first drift */
  function warm(on) {
    warmOn = !!on;
    marks.visible = warmOn || now - mLast < DRIFT.markLife; smoke.visible = warmOn || now - sLast < DRIFT.smokeLife[1];
  }
  function clear() {
    for (let i = 0; i < MM * 4; i++) mInfo[i * 3] = -1e6;
    for (let i = 0; i < SM * 4; i++) sInfo[i * 4] = -1e6;
    mFill = sFill = mHead = sHead = 0; mLast = sLast = -1e6; mg.setDrawRange(0, 0); sg.setDrawRange(0, 0);
    marks.visible = smoke.visible = false;
  }
  function dispose() {
    if (carNow) leave(carNow); carNow = null;
    marks.removeFromParent(); smoke.removeFromParent();
    mg.dispose(); sg.dispose(); markMat.dispose(); smokeMat.dispose();
  }
  return {
    pre, post, update, leave, warm, clear, dispose, marks, smoke, stats, tier: T, bike, bikeEnd,
    get bikeLevel() { return BS.level; },
    get now() { return now; },
    /** marks / puffs still showing (alive in their fade) */
    get liveMarks() { let n = 0; for (let s = 0; s < mFill; s++) if (now - mInfo[s * 12] < DRIFT.markLife) n++; return n; },
    get livePuffs() { let n = 0; for (let s = 0; s < sFill; s++) if (now - sInfo[s * 16] < sInfo[s * 16 + 1]) n++; return n; },
    get markSlots() { return mFill; }, get puffSlots() { return sFill; },
    state: car => car?._drift || null,
  };
}
