// Jet skis on the Brisbane River (src/water/index.js rides them): where they're moored, the arcade water physics, and a
// low-poly hull built here (no model file). The physics step is pure (tools/test_water.mjs drives it).
//
//   jetskiSpots(W, Q, terminals)   -> [{ x, z, heading, bx, bz, name }] one mooring per CityCat terminal in play
//   newJetski(spot)                -> the state { x, z, y, heading, v, vs, yawV, lean, pitch, air, vy, ... }
//   stepJetski(J, dt, input, env)  -> events [] ('bounce', 'land', 'crash', 'bank') ; input {throttle, brake, steer, boost}
//   makeJetskiMesh(colour)         -> THREE.Group (hull, seat, bars), y = 0 at the waterline
import * as THREE from '../../vendor/three/three.module.js';
export { jetskiSpots } from './spots.js';   // (pure: the online room finds the same moorings - the CityCat berths keep clear of them)

export const JS = Object.freeze({
  vmax: 19.5,         // m/s, ~70 km/h flat out
  boost: 22.5,        // Shift: ~81 km/h
  accel: 8.5,         // m/s^2 at the bottom of the range, tapering towards vmax
  brake: 9, reverse: 3,
  drag: 0.55,         // off the throttle: v *= exp(-drag dt) (a hull ploughs to a stop)
  turn: 2.1,          // rad/s at speed (a jet ski steers by thrust: little turn off the throttle)
  grip: 2.6,          // 1/s: how fast a slide sideways is scrubbed off (lower = more drift)
  crashV: 9.5,        // into the bank / a pier / a CityCat faster than this throws you off
  g: 13,              // (the game's gravity, src/main.js)
  hull: 0.16,         // the hull's waterline offset
});

/** the moorings' colours: a ski's index in here is its relay record's state byte (src/main.js 'jetski'), so the others draw
 *  the colour the rider took */
export const JSKI_COLOURS = Object.freeze([0xffd400, 0xe8202a, 0x1e7ae0, 0x22b14c, 0xff7a00]);

export function newJetski(s, colour = 0xffd400) {
  return { x: s.x, z: s.z, y: 0, heading: s.heading, v: 0, vs: 0, yawV: 0, lean: 0, pitch: 0, roll: 0, air: 0, vy: 0, hy: 0,
    home: s, colour, rider: false, rpm: 0, chopT: 1.5, crashT: 0, wakeCd: 0, throttle: 0 };
}

/**
 * One physics step. env: { surfaceY, open(x, z) -> bool (river you can ride on), resolve(pos, r, y) -> bool (piers),
 * wakes(x, z) -> 0..1 how much a CityCat's wake lifts you here, ferries: [{x, z, yaw, len, wid}], rnd() }
 * Returns a list of events (strings), reused.
 */
const EV = [];
const _p = { x: 0, z: 0 };
export function stepJetski(J, dt, input, env) {
  EV.length = 0;
  const top = input.boost ? JS.boost : JS.vmax;
  const thr = input.throttle ? 1 : 0, steer = input.steer || 0;
  J.throttle += (thr - J.throttle) * Math.min(1, dt * 6);
  // thrust while the pump is in the water (airborne it only revs)
  const wet = J.air <= 0;
  if (wet) {
    if (thr && J.v < top) J.v += JS.accel * (1 - 0.65 * Math.max(0, J.v) / top) * dt;
    else if (J.v > top) J.v -= 3 * dt;
    if (input.brake) J.v = J.v > 0 ? Math.max(0, J.v - JS.brake * dt) : Math.max(-JS.reverse, J.v - 2 * dt);
    if (!thr && !input.brake) J.v *= Math.exp(-JS.drag * dt);
    if (Math.abs(J.v) < 0.05 && !thr) J.v = 0;
  }
  // steering: by thrust (some at idle), less at very high speed; the hull leans in and slides out
  const sp = Math.abs(J.v), auth = wet ? Math.min(1, 0.25 + sp / 6) * (0.45 + 0.55 * Math.max(J.throttle, 0.25)) : 0.15;
  const turn = steer * JS.turn * auth * (1 - 0.25 * Math.min(1, sp / JS.boost)) * (J.v < 0 ? -1 : 1);
  J.yawV += (turn - J.yawV) * Math.min(1, dt * 5);
  J.heading += J.yawV * dt;
  // the slide: some of the speed carries on the old way (vs: sideways, m/s; + = to the right)
  J.vs += -J.yawV * J.v * 0.28 * dt;
  J.vs *= Math.exp(-JS.grip * dt * (wet ? 1 : 0.2));
  const fx = Math.sin(J.heading), fz = Math.cos(J.heading);
  const ox = J.x, oz = J.z;
  J.x += (fx * J.v - fz * J.vs) * dt; J.z += (fz * J.v + fx * J.vs) * dt;
  // lean into the turn, nose up on the throttle
  const leanT = -steer * Math.min(1, sp / 8) * 0.42;
  J.lean += (leanT - J.lean) * Math.min(1, dt * 4);
  const pitchT = wet ? -0.06 * J.throttle * Math.min(1, sp / 6) + 0.03 * Math.min(1, sp / JS.vmax) : J.pitch;
  // vertical: a bob at rest, the bounce off a wake or chop, airtime and the landing
  J.hy += J.vy * dt;
  if (J.air > 0 || J.hy > 0) {
    J.vy -= JS.g * dt; J.air += dt;
    J.pitch += (-0.12 - J.pitch) * Math.min(1, dt * 1.5);   // (the nose drops in the air)
    if (J.hy <= 0) {
      const hard = -J.vy;
      J.hy = 0; J.air = 0;
      if (hard > 2.5) { EV.push('land'); J.v *= hard > 6 ? 0.8 : 0.93; }
      J.vy = 0;
    }
  } else {
    J.pitch += (pitchT - J.pitch) * Math.min(1, dt * 5);
    // a CityCat's wake (or the chop at speed) throws you up
    const lift = env.wakes ? env.wakes(J.x, J.z) : 0;
    if (lift > 0 && sp > 6) { J.vy = 1.6 + sp * 0.3 * lift; J.hy = 0.01; J.air = 0.001; J.pitch = 0.18 + 0.1 * lift; EV.push('bounce'); }
    else if (sp > 11) {
      J.chopT -= dt * sp / 14;
      if (J.chopT <= 0) { J.chopT = 1.2 + (env.rnd ? env.rnd() : Math.random()) * 2.2; J.vy = 0.8 + sp * 0.05; J.hy = 0.01; J.air = 0.001; EV.push('hop'); }
    }
  }
  // the edge of the river: the bank or a pier. Slowly: you nudge off it; fast: you're thrown off
  J.crashT -= dt;
  let hit = false;
  // (only a move from open water into the bank counts: one left somewhere odd can always get out)
  if (env.open && env.open(ox, oz) && (!env.open(J.x + fx * 1.4 * (J.v < 0 ? -1 : 1), J.z + fz * 1.4 * (J.v < 0 ? -1 : 1)) || !env.open(J.x, J.z))) hit = true;
  if (!hit && env.resolve) { _p.x = J.x; _p.z = J.z; if (env.resolve(_p, 0.6, env.surfaceY)) { J.x = _p.x; J.z = _p.z; if (sp > 3) hit = true; } }
  if (!hit && env.ferries) for (const F of env.ferries) {
    const dx = J.x - F.x, dz = J.z - F.z, c = Math.cos(F.yaw), s = Math.sin(F.yaw);
    const al = dx * s + dz * c, la = dx * c - dz * s;
    if (Math.abs(al) < F.len / 2 + 0.8 && Math.abs(la) < F.wid / 2 + 0.6) { hit = true; break; }
  }
  if (hit) {
    J.x = ox; J.z = oz;
    if (sp > JS.crashV && J.crashT <= 0) { EV.push('crash'); J.crashT = 1; }
    else EV.push('bank');
    J.v = -J.v * 0.25; J.vs *= 0.3; J.yawV *= 0.3;
  }
  J.rpm += ((J.air > 0 ? 1 : 0.18 + 0.82 * J.throttle * (0.4 + 0.6 * Math.min(1, sp / JS.vmax))) - J.rpm) * Math.min(1, dt * 4);
  return EV;
}

// ------------------------------------------------------------------ the hull
/** A sit-down jet ski, ~3.2 m: vertex-coloured (one material, one draw) + the seat / bars in the same geometry. */
export function makeJetskiMesh(colour = 0xffd400) {
  const geos = [];
  const col = new THREE.Color(), white = new THREE.Color(0xf4f4f0), dark = new THREE.Color(0x1d2024), seatC = new THREE.Color(0x111216), body = new THREE.Color(colour);
  const paint = (g, c) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  // hull: a lofted section, pointed bow (+z), square stern, deep-V below, the deck above
  const sec = [[-1.55, 0.5, 0.42], [-1.2, 0.55, 0.48], [-0.4, 0.6, 0.55], [0.4, 0.55, 0.55], [1.1, 0.4, 0.5], [1.5, 0.18, 0.42], [1.68, 0.02, 0.34]];   // z, half-width, deck height
  const pos = [], cols = [];
  const ring = ([z, w, h]) => [[0, -0.22, z], [w * 0.75, -0.08, z], [w, 0.1, z], [w * 0.92, h * 0.7, z], [w * 0.55, h, z], [-w * 0.55, h, z], [-w * 0.92, h * 0.7, z], [-w, 0.1, z], [-w * 0.75, -0.08, z]];
  const R = sec.map(ring), n = R[0].length;
  const pushTri = (a, b, c, k) => { pos.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) cols.push(k.r, k.g, k.b); };
  for (let i = 0; i + 1 < R.length; i++) for (let j = 0; j < n; j++) {
    const a = R[i][j], b = R[i][(j + 1) % n], c = R[i + 1][(j + 1) % n], d = R[i + 1][j];
    const k = j === 3 || j === 5 ? body : j === 4 ? white : j < 2 || j > 7 ? dark : body;
    pushTri(a, d, c, k); pushTri(a, c, b, k);
  }
  const stern = R[0]; for (let j = 1; j + 1 < n; j++) pushTri(stern[0], stern[j + 1], stern[j], dark);
  const bow = R[R.length - 1], tip = [0, 0.12, 1.78]; for (let j = 0; j < n; j++) pushTri(bow[j], bow[(j + 1) % n], tip, j === 4 ? white : body);
  const hull = new THREE.BufferGeometry();
  hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  hull.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  hull.computeVertexNormals();
  geos.push(hull);
  // seat (a long saddle), the steering column, bars and grips, the stern platform
  const seat = new THREE.CapsuleGeometry(0.2, 1.05, 3, 8); seat.rotateX(Math.PI / 2); seat.scale(1.1, 0.75, 1); seat.translate(0, 0.66, -0.55); geos.push(paint(seat, seatC));
  const col1 = new THREE.BoxGeometry(0.42, 0.28, 0.5); col1.rotateX(-0.5); col1.translate(0, 0.72, 0.42); geos.push(paint(col1, body));
  const bar = new THREE.CylinderGeometry(0.025, 0.025, 0.8, 6); bar.rotateZ(Math.PI / 2); bar.translate(0, 0.92, 0.3); geos.push(paint(bar, dark));
  for (const s of [-1, 1]) { const g = new THREE.CylinderGeometry(0.035, 0.035, 0.14, 6); g.rotateZ(Math.PI / 2); g.translate(s * 0.36, 0.92, 0.3); geos.push(paint(g, seatC)); }
  const mirror = new THREE.BoxGeometry(0.5, 0.06, 0.08); mirror.translate(0, 0.86, 0.48); geos.push(paint(mirror, dark));
  const plat = new THREE.BoxGeometry(0.95, 0.05, 0.4); plat.translate(0, 0.45, -1.42); geos.push(paint(plat, dark));
  for (const s of [-1, 1]) { const g = new THREE.BoxGeometry(0.22, 0.04, 1.1); g.translate(s * 0.4, 0.5, -0.45); geos.push(paint(g, dark)); }   // footwells
  // a white stripe down each side
  for (const s of [-1, 1]) { const g = new THREE.BoxGeometry(0.02, 0.06, 2.2); g.translate(s * 0.555, 0.36, 0.0); geos.push(paint(g, white)); }
  const merged = mergeGeos(geos);
  const mat = jetskiMaterial();
  const mesh = new THREE.Mesh(merged, mat);
  mesh.castShadow = true; mesh.receiveShadow = false; mesh.name = 'jetski_hull';
  const g = new THREE.Group(); g.add(mesh); g.name = 'jetski';
  g.userData.drawn = 'jetski:' + (colour >>> 0).toString(16);   // (what is really drawn, in its colour: src/multiplayer/drawn.js - the two-client check reads it)
  g.userData.owned = [merged];   // (its own geometry - the material is shared: src/assets.js disposeVehicle frees only this, another player's ski let go)
  return g;
}
let _mat = null;
export function jetskiMaterial() { return _mat || (_mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.1, side: THREE.DoubleSide, name: 'jetski' })); }

/** merge non-indexed / indexed position+normal+color geometries (no addons import) */
export function mergeGeos(list) {
  let n = 0;
  const parts = list.map(g => { const q = g.index ? g.toNonIndexed() : g; if (!q.attributes.normal) q.computeVertexNormals(); n += q.attributes.position.count; return q; });
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3);
  let o = 0;
  for (const q of parts) {
    const c = q.attributes.position.count;
    P.set(q.attributes.position.array, o * 3); N.set(q.attributes.normal.array, o * 3);
    if (q.attributes.color) C.set(q.attributes.color.array.subarray(0, c * 3), o * 3); else C.fill(1, o * 3, (o + c) * 3);
    o += c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  g.computeBoundingSphere();
  return g;
}
