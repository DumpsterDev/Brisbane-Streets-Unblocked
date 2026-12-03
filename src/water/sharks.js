// Bull sharks in the Brisbane River (src/water/index.js). Real ones live in it: brackish water, murky, most about at
// dusk and night, sitting in the deep holes under the bridges, off the mangroves and round the bends.
//
// TERRITORY (2026-10-18, the owner: "when I start swimming for a while, maybe 30 seconds, the sharks appear and circle
// around me for 15 seconds and then attack me; then this will be their area; if I swim away from this area the sharks
// disappear, and after some time of swimming they appear again, maybe this time longer"). No fixed places: the time you
// spend swimming in the river brings them (TERRITORY: 30 s the first time, 20 s at night; the timer pauses while you're
// out of the water and starts again after 30 s out). A group surfaces round you out of the murk (ahead of you or off to
// the side, never on top of you), circles for 15 s closing in, then they attack one at a time: a pass, the charge, the
// bite. Where they came up is their territory (an 80 m circle round that spot, a faint red ring on the minimap). Stay
// in it (and a 12 m grace past its edge) and they keep hunting you; swim out of it, or get out of the water, and they
// peel off and sink away. The next lot come after another 60-90 s of swimming (45-70 s at night), wherever you are then.
// Never next to a ferry berth, a pontoon or a stopped boat: they wait till you're clear.
//
// The brain is pure (tools/test_water.mjs, tools/test_sharks.mjs run it): stepShark(s, dt, env) moves one shark through
//   approach -> circle (the fin closing in) -> pass (it slides by close, sizing you up) -> circle -> charge
//   (telegraphed: the fin turns straight at you, a bow wave, a beat of warning) -> bite (it has you: damage, dragged
//   and thrashed about) -> retreat -> circle again ... or
//   flee (punched on the nose, or you got out) | peel (you left its territory: it turns away and sinks) -> gone.
// The body: a low-poly bull shark built here (two meshes: body + tail; the tail sweeps).
import * as THREE from '../../vendor/three/three.module.js';
import { murk } from './query.js';
import { mergeGeos } from './jetski.js';

export const SHARK = Object.freeze({
  far: [18, 24],        // a hunter surfaces this far away, ahead of you or off to the side (TERRITORY.cone)
  cool: 30,             // s after a group leaves (or is beaten off) before another comes in the same territory
  // a hunting GROUP (2026-10-18, the owner: "make multiple sharks, not one"): by day 2-3, at night 3-4, on a phone 2
  groupDay: [2, 3], groupNight: [3, 4], maxDay: 3, maxNight: 4, maxPhone: 2,
  cruise: 3.2, circleV: 3.8, chargeV: 8.5, fleeV: 9, passV: 5.2, peelV: 2.6,
  circleR: [15, 6.5],   // the circle tightens from / to (m)
  circleT: [1.5, 2.2],  // s circling before the pass (and, after it, the charge) - a territory's first group: TERRITORY.circle
  approachV: 4.6,       // m/s closing in from where it surfaced
  passOff: 2.8,         // m to one side of you as it slides past
  telegraph: 1.25,      // s from turning in to the strike: the fin rises and a bow wave builds (dive or punch!)
  reach: 1.7,           // bites when its snout is this close
  bite: [14, 20],       // the bite
  shake: 4,             // damage per second while it has you (a group's three bites leave a healthy swimmer alive)
  hold: [1.6, 2.6],     // s it hangs on and thrashes
  breakFree: 3,         // punches on its nose to make it let go (one in the charge's last beat turns it away)
  punchR: 2.3,          // a punch lands on a snout this close, in front of you
  between: [7, 13],     // s back to circling between attacks
  give: 2,              // after this many bites it loses interest (two bites hurt; they don't kill a healthy swimmer)
  surface: 1.2,         // s for a new fin to rise out of the murk
  len: 2.7,
});
// When they come and where they hunt (src/water/index.js updateSharks): every tunable of an encounter in one place.
export const TERRITORY = Object.freeze({
  first: 30, firstNight: 20,      // s of swimming in the river before the first lot come (night: murk >= 0.9)
  next: [60, 90], nextNight: [45, 70],   // s of swimming after a territory ends before the next lot (random in the range)
  outReset: 30,                   // s out of the water (bank, jet ski, ferry) before the swim timer starts again from 0
  berthClear: 25,                 // m from a ferry berth / pontoon / stopped boat: no encounter starts that close
  r: 80,                          // m: the territory, a circle round where the swimmer was when they came
  grace: 12,                      // m past its edge they still follow before they peel off
  circle: 15,                     // s the territory's first group circles you (fins up, closing in) before the first attack
  fade: 1.5,                      // s the minimap ring takes to fade once the territory is done
  cone: 1.2,                      // rad either side of where you look / swim that a hunter surfaces in
  arrive: [1.5, 2.5],             // s between one of the group surfacing and the next (each from another side)
  turn: [1.0, 1.8],               // s after one's pass / charge before the next takes its turn (one at a time)
  turnBit: [6, 9],                // ... after a bite (a breather: you can get away)
  groupBites: 3,                  // after this many bites between them, the group has had its go and leaves
  rOff: [0, 6],                   // m each one circles out from the others (different radii)
});
const night = hour => murk(hour) >= 0.9;
/** s of river swimming before the first encounter (sooner at night) */
export function firstWait(hour) { return night(hour) ? TERRITORY.firstNight : TERRITORY.first; }
/** s of further swimming before the next encounter, once a territory is done */
export function nextWait(hour, rnd = Math.random) { const r = night(hour) ? TERRITORY.nextNight : TERRITORY.next; return r[0] + (r[1] - r[0]) * rnd(); }
/** the most that may hunt you at once: a phone 2, by day 3, at night 4 */
export function maxSharks(hour, phone = false) { return phone ? SHARK.maxPhone : night(hour) ? SHARK.maxNight : SHARK.maxDay; }
/** the size of the group that comes for you this time: a phone 2, by day 2-3, at night 3-4 */
export function groupSize(hour, phone = false, rnd = Math.random) {
  if (phone) return SHARK.maxPhone;
  const g = night(hour) ? SHARK.groupNight : SHARK.groupDay;
  return g[0] + Math.floor(rnd() * (g[1] - g[0] + 1));
}

export function newShark(id, x, z, heading) {
  return { id, x, z, heading, v: SHARK.cruise, y: -0.5, st: 'approach', t: 0, ang: 0, dir: Math.random() < 0.5 ? 1 : -1,
    r: SHARK.circleR[0], circleT: SHARK.circleT[0] + Math.random() * (SHARK.circleT[1] - SHARK.circleT[0]),
    bites: 0, hits: 0, tail: 0, roll: 0, rise: 0, cd: 0, gone: false, telegraph: 0, holdT: 0, dmgT: 0,
    surf: 1, passed: false, rOff: 0, slot: -1 };
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const EV = [];
// how high it swims while it hunts: the top of its back just out of the water - a long dark ridge (~1.2 m) and the tall
// dorsal over it, readable from a distance (2026-10-18, the owner: "his back")
const BACK = 0.24;
const HUNT = { approach: 1, circle: 1, pass: 1, charge: 1, retreat: 1 };
/** its turn: passing, charging or biting (one of a group at a time: env.mayAttack) */
export const attacking = s => s.st === 'pass' || s.st === 'charge' || s.st === 'bite';
/**
 * One step. env: { px, pz (the swimmer), inWater (the player still swimming in the river), inZone (the swimmer inside
 * this shark's territory, with the grace; undefined = yes), mayAttack (its turn to pass / charge: one of a group at a
 * time; undefined = yes - waiting, it circles at its own radius, darting in and out), open(x, z) (river), rnd() }
 * Events: { type: 'charge' | 'pass' | 'bite' | 'shake' | 'release' | 'miss' | 'flee' | 'peel' | 'gone', dmg? } (reused array)
 */
export function stepShark(s, dt, env) {
  EV.length = 0;
  const R = env.rnd || Math.random;
  s.t += dt; s.cd -= dt;
  const dx = env.px - s.x, dz = env.pz - s.z, d = Math.hypot(dx, dz) || 1e-6;
  let tx = s.x, tz = s.z, v = SHARK.cruise, riseT = 0;
  if (!env.inWater && s.st !== 'flee' && s.st !== 'gone' && s.st !== 'peel') { s.st = 'flee'; s.t = 0; if (s.held) { s.held = false; EV.push({ type: 'release' }); } }
  else if (env.inZone === false && HUNT[s.st]) { s.st = 'peel'; s.t = 0; EV.push({ type: 'peel' }); }   // (out of its territory: it gives up)
  switch (s.st) {
    case 'approach': {               // swim in towards the circle
      tx = env.px; tz = env.pz; v = SHARK.approachV; riseT = BACK;
      if (d < s.r + 2) { s.st = 'circle'; s.t = 0; s.ang = Math.atan2(s.x - env.px, s.z - env.pz); }
      break;
    }
    case 'circle': {                 // round you, tightening (each of a group at its own radius)
      const k = Math.min(1, s.t / s.circleT), wait = env.mayAttack === false;
      s.r = SHARK.circleR[0] + s.rOff + (SHARK.circleR[1] + s.rOff * 0.6 - SHARK.circleR[0] - s.rOff) * k;
      if (wait && k >= 1) s.r += Math.sin(s.t * 0.9 + s.id * 1.7) * 2.6;   // (not its turn: darting in and out)
      s.ang += s.dir * SHARK.circleV / Math.max(4, s.r) * dt;
      tx = env.px + Math.sin(s.ang) * s.r; tz = env.pz + Math.cos(s.ang) * s.r;
      v = SHARK.circleV; riseT = BACK;
      if (s.t > s.circleT && s.cd <= 0 && !wait) {
        if (!s.passed) { s.st = 'pass'; s.t = 0; EV.push({ type: 'pass' }); }
        else { s.st = 'charge'; s.t = 0; s.telegraph = 0; EV.push({ type: 'charge' }); }
      }
      break;
    }
    case 'pass': {                   // a close look: it slides by a body length to one side of you, and on
      const hx = Math.sin(s.heading), hz = Math.cos(s.heading);
      const side = s.dir * SHARK.passOff;
      tx = env.px + hz * side + hx * 8; tz = env.pz - hx * side + hz * 8;
      v = SHARK.passV; riseT = BACK + 0.03;
      if ((dx * hx + dz * hz) < -5 || s.t > 7) { s.passed = true; s.st = 'circle'; s.t = 0; s.circleT = 0.8 + R() * 0.5; s.r = 11; s.ang = Math.atan2(s.x - env.px, s.z - env.pz); }
      break;
    }
    case 'charge': {                 // turns in, the fin up, then the rush
      tx = env.px; tz = env.pz;
      s.telegraph = Math.min(1, s.t / SHARK.telegraph);
      v = s.t < SHARK.telegraph * 0.55 ? SHARK.circleV * 0.8 : SHARK.chargeV;
      riseT = BACK + 0.06 * s.telegraph;   // (the dorsal and the back up, a bow wave)
      if (d < SHARK.reach && env.under) { s.st = 'circle'; s.t = 0; s.circleT = 4; s.cd = 3; EV.push({ type: 'miss' }); }   // (you dived: it shoots over you)
      else if (d < SHARK.reach) {
        s.st = 'bite'; s.t = 0; s.held = true; s.bites++; s.hits = 0; s.dmgT = 0;
        s.holdT = SHARK.hold[0] + R() * (SHARK.hold[1] - SHARK.hold[0]);
        EV.push({ type: 'bite', dmg: SHARK.bite[0] + R() * (SHARK.bite[1] - SHARK.bite[0]) });
      } else if (s.t > SHARK.telegraph + 3) { s.st = 'circle'; s.t = 0; s.circleT = 3; }   // (missed: round again)
      break;
    }
    case 'bite': {                   // it has you: dragged along, shaken, under
      v = 1.6; riseT = 0.1;          // (it thrashes just under: the dorsal and the tail tip break the surface, the body a dark shape)
      tx = s.x + Math.sin(s.heading) * 3; tz = s.z + Math.cos(s.heading) * 3;
      s.heading += Math.sin(s.t * 11) * 2.5 * dt;
      s.dmgT += dt;
      if (s.dmgT >= 0.5) { s.dmgT -= 0.5; EV.push({ type: 'shake', dmg: SHARK.shake * 0.5 }); }
      if (s.t >= s.holdT || s.hits >= SHARK.breakFree) {
        s.held = false; EV.push({ type: 'release', freed: s.hits >= SHARK.breakFree });
        if (s.hits >= SHARK.breakFree || s.bites >= SHARK.give) { s.st = 'flee'; s.t = 0; EV.push({ type: 'flee' }); }
        else { s.st = 'retreat'; s.t = 0; s.cd = SHARK.between[0] + R() * (SHARK.between[1] - SHARK.between[0]); }
      }
      break;
    }
    case 'retreat': {                // off a way, then round again
      tx = s.x - dx / d * 10; tz = s.z - dz / d * 10; v = SHARK.cruise * 1.3; riseT = BACK * 0.6;
      if (s.t > 2.5) { s.st = 'circle'; s.t = 0; s.r = SHARK.circleR[0]; s.circleT = Math.max(2, s.cd); }
      break;
    }
    case 'flee': {
      tx = s.x - dx / d * 20; tz = s.z - dz / d * 20; v = SHARK.fleeV; riseT = -0.3;
      if (d > 45 || s.t > 12) { s.st = 'gone'; s.gone = true; EV.push({ type: 'gone' }); }
      break;
    }
    case 'peel': {                   // turns away from you, unhurried, and sinks back into the murk
      tx = s.x - dx / d * 20; tz = s.z - dz / d * 20; v = SHARK.peelV;
      riseT = -0.75 * Math.min(1, s.t / 2.5);
      if (s.t > 5 || d > 60) { s.st = 'gone'; s.gone = true; EV.push({ type: 'gone' }); }
      break;
    }
    default: break;
  }
  // a new fin rising out of the murk
  if (s.surf < 1) { s.surf = Math.min(1, s.surf + dt / SHARK.surface); riseT -= 0.7 * (1 - s.surf); }
  // steer: turn rate limited (a shark can't pivot), faster when charging; keep to the river
  const want = Math.atan2(tx - s.x, tz - s.z);
  const turn = s.st === 'charge' ? 3.2 : s.st === 'bite' ? 6 : s.st === 'pass' ? 2.2 : 1.6;
  s.heading += Math.max(-turn * dt, Math.min(turn * dt, wrap(want - s.heading)));
  s.v += (v - s.v) * Math.min(1, dt * 2.5);
  const nx = s.x + Math.sin(s.heading) * s.v * dt, nz = s.z + Math.cos(s.heading) * s.v * dt;
  if (!env.open || env.open(nx, nz)) { s.x = nx; s.z = nz; }
  else { s.heading += s.dir * 2.5 * dt; s.v *= 0.9; }   // (the bank: it slides round)
  s.rise += (riseT - s.rise) * Math.min(1, dt * 3);
  s.tail += dt * (2 + s.v * 1.6);
  return EV;
}

/** a punch thrown from (px, pz) facing (fx, fz): true if it lands on this shark's snout */
export function punchShark(s, px, pz, fx, fz) {
  if (s.st !== 'charge' && s.st !== 'bite' && s.st !== 'circle' && s.st !== 'pass') return false;
  const sx = s.x + Math.sin(s.heading) * SHARK.len * 0.45, sz = s.z + Math.cos(s.heading) * SHARK.len * 0.45;
  const dx = sx - px, dz = sz - pz, d = Math.hypot(dx, dz);
  if (s.st === 'bite') { s.hits++; return true; }      // it has you: any punch is on the nose
  if (d > SHARK.punchR || (dx * fx + dz * fz) / (d || 1) < 0.2) return false;
  if (s.st === 'charge') { s.st = 'flee'; s.t = 0; s.held = false; return true; }   // the classic: right on the nose
  s.circleT += 3; s.r = Math.min(SHARK.circleR[0], s.r + 4);             // a jab as it cruises past: it backs off a bit
  if (s.st === 'pass') { s.passed = true; s.st = 'circle'; s.t = 0; }
  return true;
}

// ------------------------------------------------------------------ the body
// bull shark (not a white pointer): stocky and heavy for its length, a short BLUNT rounded snout, small eyes, grey-brown
// back fading to a paler belly - dulled as it's seen through murky river water (never a bright white shape), a broad triangular first dorsal set well forward, big broad pectorals with dusky
// tips. ~2.7 m. Built along +z (snout), centre at the origin; the tail is its own mesh hinged at z = -0.55.
export function makeSharkMesh() {
  const { body: bg, tail: tgg } = sharkGeos();
  const mat = sharkMaterial();
  const root = new THREE.Group(); root.name = 'bull_shark';
  const bm = new THREE.Mesh(bg, mat); bm.castShadow = false;
  const tail = new THREE.Group(); tail.position.z = -0.55;
  const tm = new THREE.Mesh(tgg, mat); tm.castShadow = false;
  tail.add(tm); root.add(bm); root.add(tail);
  root.userData.tail = tail; root.userData.drawn = 'bull_shark';   // (the model stamp: src/multiplayer/drawn.js - another swimmer's shark drawn from the relay)
  return root;
}
let _geos = null;
/** the body and the tail (hinged at its front, z = -0.55 in the body), built once and shared */
export function sharkGeos() {
  if (_geos) return _geos;
  const back = new THREE.Color(0x3b362d), belly = new THREE.Color(0x6e675a), dark = new THREE.Color(0x2a2620), eye = new THREE.Color(0x050505);
  const pos = [], cols = [];
  const tri = (a, b, c, ca, cb, cc) => { pos.push(...a, ...b, ...c); cols.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b); };
  const shade = y => (y > -0.03 ? back : belly);
  // a loft of elliptical sections (z, half-width, half-height, centre y)
  const loft = (S, N, out) => {
    const R = S.map(([z, w, h, cy]) => { const r = []; for (let j = 0; j < N; j++) { const a = j / N * Math.PI * 2; r.push([Math.sin(a) * w, cy + Math.cos(a) * h, z]); } return r; });
    for (let i = 0; i + 1 < R.length; i++) for (let j = 0; j < N; j++) {
      const a = R[i][j], b = R[i][(j + 1) % N], c = R[i + 1][(j + 1) % N], d = R[i + 1][j];
      out(a, d, c); out(a, c, b);
    }
    return R;
  };
  const body = (a, b, c) => tri(a, b, c, shade(a[1]), shade(b[1]), shade(c[1]));
  // (the snout: a broad rounded nose, not a point - the first sections are wide and close together)
  const front = [[1.3, 0.05, 0.035, -0.02], [1.27, 0.15, 0.1, -0.02], [1.17, 0.27, 0.19, -0.01], [0.95, 0.36, 0.28, 0.0], [0.55, 0.42, 0.35, 0.0],
    [0.15, 0.42, 0.35, 0.0], [-0.25, 0.34, 0.3, 0.01], [-0.55, 0.24, 0.21, 0.02]];
  loft(front, 10, body);
  // small eyes, low on the head
  for (const s of [-1, 1]) { const e = [s * 0.25, 0.06, 1.08]; tri([e[0], e[1] + 0.022, e[2]], [e[0], e[1] - 0.022, e[2] + 0.03], [e[0] + s * 0.005, e[1] - 0.022, e[2] - 0.03], eye, eye, eye); }
  // dorsal fin (both faces) and the pectorals
  const fin = (A, B, C, k) => { tri(A, B, C, k, k, k); tri(A, C, B, k, k, k); };
  fin([0, 0.33, 0.62], [0, 0.33, -0.24], [0, 1.02, -0.32], dark);      // (tall and broad-based: it reads at a distance)
  fin([0, 0.34, 0.62], [0, 0.32, -0.24], [0, 0.74, 0.02], back);
  for (const s of [-1, 1]) fin([s * 0.34, -0.13, 0.66], [s * 0.34, -0.13, 0.25], [s * 0.95, -0.36, 0.1], dark);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.computeVertexNormals();
  // the tail: the rest of the body to the caudal fin, hinged at its front
  pos.length = 0; cols.length = 0;
  const rear = [[0, 0.24, 0.21, 0.02], [-0.5, 0.15, 0.15, 0.04], [-0.9, 0.075, 0.085, 0.06], [-1.05, 0.05, 0.06, 0.07]];
  loft(rear, 8, body);
  fin([0, 0.06, -0.95], [0, 0.1, -1.15], [0, 0.6, -1.4], dark);         // upper lobe
  fin([0, 0.04, -0.95], [0, 0.02, -1.12], [0, -0.3, -1.28], dark);      // lower lobe
  fin([0, 0.18, -0.55], [0, 0.17, -0.7], [0, 0.31, -0.78], dark);       // second dorsal
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); tg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  tg.computeVertexNormals();
  _geos = { body: mergeGeos([g]), tail: mergeGeos([tg]) };
  return _geos;
}
/** a relayed shark's state byte (online: what it is doing, for the others' screens) */
export const SHARK_NET = Object.freeze(['approach', 'circle', 'pass', 'charge', 'bite', 'release', 'retreat', 'miss', 'flee', 'peel', 'gone']);
let _mat = null;
export function sharkMaterial() { return _mat || (_mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.0, envMapIntensity: 0.35, side: THREE.DoubleSide, name: 'bull_shark' })); }

// ------------------------------------------------------------------ the shape under the murk
// The river is opaque khaki (src/osm/ground.js): what you see of a shark below the surface is a darker shape in the
// water, close up. A soft dark ellipse laid on the surface over the body (its opacity: index.js, by distance - nothing
// far off, plain at a few metres, strongest in the charge). One per shark mesh, its own material (its own opacity).
let _shTex = null;
function shadowTexture() {
  if (_shTex) return _shTex;
  const W = 32, H = 64, d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W * 2 - 1, v = (y + 0.5) / H * 2 - 1;
    const w = 1 - 0.45 * Math.max(0, -v);                     // (narrower towards the tail)
    const r = Math.hypot(u / w, v), a = Math.max(0, 1 - r);
    const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = Math.round(255 * a * a * (3 - 2 * a));
  }
  _shTex = new THREE.DataTexture(d, W, H, THREE.RGBAFormat); _shTex.needsUpdate = true; _shTex.magFilter = THREE.LinearFilter; _shTex.minFilter = THREE.LinearFilter;
  return _shTex;
}
export function makeSharkShadow() {
  const g = new THREE.PlaneGeometry(1.15, 3.1); g.rotateX(-Math.PI / 2);
  const m = new THREE.MeshBasicMaterial({ color: 0x17140c, map: shadowTexture(), transparent: true, opacity: 0, depthWrite: false, name: 'bull_shark_shadow' });
  const mesh = new THREE.Mesh(g, m); mesh.name = 'bull_shark_shadow'; mesh.renderOrder = 1; mesh.castShadow = false; mesh.receiveShadow = false;
  return mesh;
}

// ------------------------------------------------------------------ the group, instanced
// Every shark shares one geometry and one material: the bodies are ONE instanced draw, the tails another, the dark
// shapes under the murk a third - however many there are (a group of four costs what one did). index.js gives each
// live shark a slot: place(i, ...) its body and tail, shade(i, ...) its shape under the water, hide(i); commit() once a
// frame (only what changed is uploaded; a draw with nothing in it is switched off).
const _M = new THREE.Matrix4(), _T = new THREE.Matrix4(), _P = new THREE.Vector3(), _Qn = new THREE.Quaternion(), _E = new THREE.Euler(), _S1 = new THREE.Vector3(1, 1, 1), _Z = new THREE.Matrix4().makeScale(0, 0, 0), _C = new THREE.Color();
export function createSharkPool(scene, n) {
  const G = sharkGeos(), mat = sharkMaterial();
  const body = new THREE.InstancedMesh(G.body, mat, n), tail = new THREE.InstancedMesh(G.tail, mat, n);
  const sg = new THREE.PlaneGeometry(1.25, 3.4); sg.rotateX(-Math.PI / 2);
  const smat = new THREE.ShaderMaterial({
    name: 'bull_shark_shadow', transparent: true, depthWrite: false,
    vertexShader: `varying vec2 vP; varying float vA;
      void main() { vP = position.xz / vec2(0.625, 1.7); vA = instanceColor.r; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 vP; varying float vA;
      void main() { float w = 1.0 - 0.45 * max(0.0, -vP.y); float r = length(vec2(vP.x / w, vP.y)); float a = clamp(1.0 - r, 0.0, 1.0);
        gl_FragColor = vec4(0.09, 0.078, 0.047, a * a * (3.0 - 2.0 * a) * vA); }`,
  });
  const shadow = new THREE.InstancedMesh(sg, smat, n);
  shadow.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
  body.name = 'bull_sharks'; tail.name = 'bull_shark_tails'; shadow.name = 'bull_shark_shadows'; shadow.renderOrder = 1;
  for (const m of [body, tail, shadow]) { m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false; m.visible = false; for (let i = 0; i < n; i++) m.setMatrixAt(i, _Z); scene.add(m); }
  const on = new Uint8Array(n), son = new Uint8Array(n);
  let dirty = false, sdirty = false;
  const P = {
    n, body, tail, shadow,
    /** body at (x, y, z), turned (rx pitch, ry heading, rz roll, YXZ), the tail swung tailYaw about its hinge */
    place(i, x, y, z, rx, ry, rz, tailYaw) {
      _E.set(rx, ry, rz, 'YXZ'); _Qn.setFromEuler(_E); _M.compose(_P.set(x, y, z), _Qn, _S1); body.setMatrixAt(i, _M);
      _T.makeRotationY(tailYaw); _T.elements[14] = -0.55; tail.setMatrixAt(i, _M.multiply(_T));
      on[i] = 1; dirty = true;
    },
    /** its dark shape on the surface at (x, y, z) along heading, opacity a (0: none) */
    shade(i, x, y, z, heading, a) {
      if (a <= 0.01) { if (son[i]) { shadow.setMatrixAt(i, _Z); son[i] = 0; sdirty = true; } return; }
      _Qn.setFromAxisAngle(_P.set(0, 1, 0), heading); _M.compose(_P.set(x, y, z), _Qn, _S1); shadow.setMatrixAt(i, _M);
      shadow.setColorAt(i, _C.setRGB(a, 0, 0)); son[i] = 1; sdirty = true;
    },
    hide(i) {
      if (on[i]) { body.setMatrixAt(i, _Z); tail.setMatrixAt(i, _Z); on[i] = 0; dirty = true; }
      if (son[i]) { shadow.setMatrixAt(i, _Z); son[i] = 0; sdirty = true; }
    },
    commit() {
      if (dirty) { body.instanceMatrix.needsUpdate = true; tail.instanceMatrix.needsUpdate = true; dirty = false; let any = 0; for (let i = 0; i < n; i++) any |= on[i]; body.visible = tail.visible = !!any; }
      if (sdirty) { shadow.instanceMatrix.needsUpdate = true; shadow.instanceColor.needsUpdate = true; sdirty = false; let any = 0; for (let i = 0; i < n; i++) any |= son[i]; shadow.visible = !!any; }
    },
    /** the draws switched on now (0-3) */
    get draws() { return (body.visible ? 1 : 0) + (tail.visible ? 1 : 0) + (shadow.visible ? 1 : 0); },
    /** shader warm-up: all three drawn (one instance in front of the camera) */
    warm(onn, x, y, z) {
      if (onn) { P.place(0, x, y, z, 0, 0, 0, 0); P.shade(0, x, y, z, 0, 0.02); } else P.hide(0);
      P.commit();
    },
  };
  return P;
}
