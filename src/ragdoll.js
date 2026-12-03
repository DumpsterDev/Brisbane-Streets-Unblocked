// Vehicle-vs-person "ragdoll" for the Human rig (src/people.js). No physics library: the whole body is ONE rigid body
// (centre of mass at the hips, velocity, orientation quaternion, angular velocity, anisotropic inertia) with point
// contacts (head, shoulder/pelvis box corners, knees, feet) against W.groundY and circles against world.col. The limbs
// are spring-damped joint angles driven procedurally (flail and lag in the air, trail on the ground, splay limp at
// rest) and written onto either rig: the GLB skeleton bones or the procedural box-man groups. Non-graphic by design.
//
// Regimes (impact speed s, transferred speed u = s * M(1+e)/(M+m)):
//   u < 4.2 m/s (~15 km/h)   stagger: shoved a step or two; may lose balance and go down on their backside
//   car with a bonnet, s < 11.1 m/s (40 km/h)  wrap: legs taken out, the body rotates onto the bonnet and is then
//                            simulated in the CAR's frame (inertia from the car's braking / turning, sliding friction,
//                            windscreen slope + contact, roof) until it falls off the front, the side or the back
//   otherwise (fast, or a flat-fronted bus / truck / BearCat)  throw: launched forward and up, tumbling
//   then bounce / slide / roll with friction, come to rest limp, lie 0.4-1.4 s (at most 1.5 after a very hard hit),
//   get up (~0.65-1 s) and hand the person back to their owner (ped / QPS / SERT / crackhead / player), limping (2-3 s
//   after a hard hit) or fleeing.
//   (It was 2-6 s down, 8-14 s after a very hard hit, and a 1.4-2.5 s get-up: everybody took too long to get up; then
//   1-3.8 s (3.5-6 hard), a 0.9-1.55 s get-up and a 3-11 s limp; 2026-10-05: "the get up should be fast".)
//
// API (singleton, pooled: at most MAX live ragdolls, the oldest is dropped back to the canned 'down' pose):
//   Ragdolls.init({ W, world, sfx, peds, shake })
//   Ragdolls.hit(h, ent, o) -> bool     h: Human; ent: its owner {x, z, heading, down...}. o:
//     car        the vehicle {x, z, heading | dx,dz, v, len, wid, type, profile?.mass}; its v loses m/M of the momentum
//     vx, vz     impact velocity (m/s) when there is no car; veh: object whose .v to slow instead (a Lime)
//     self       thrown by their own momentum (rider off a Lime / e-bike into a wall)
//     mass       vehicle tonnes (else car.profile.mass, else by type: car 1.5, SUV/ute/van 2.1, BearCat 9.5, bus 12)
//     player     the player is the driver (camera shake); key: ent field holding the down timer (default 'down');
//     state      ent.state that must hold while down (crackheads: 'down'); y: also write ent.y (the player)
//     onUp(ent, limp)  called once they are back on their feet (no allocation per hit: pass a shared function)
//     vy, w      thrown by a blast: leaves at (vx, vy, vz) spinning at w {wx, wy, wz} (src/sim/rpg.js throwOf)
//   Ragdolls.fly(h, ent, o) -> bool     a body a room's blast threw (online: src/sim/rpg.js THROW): o.path, the blast (bx, by, bz, seed) and id, player, y, vip. It tumbles as any
//     throw does, but along the room's path, from where ent is drawn. False: no slot (the others in the air have them all: the caller's fallback)
//   Ragdolls.update(dt)   call late in the frame, after every owner has posed its Human (this overwrites them)
//   Ragdolls.active(h)
// While a Human is driven here h.rag is set, and Human.setPos()/update() are no-ops (hooks in people.js).
import * as THREE from '../vendor/three/three.module.js';
import { LOD } from './people.js';
import { Voices } from './voices.js';
import { AudioLog } from './audiolog.js';
import { Reactions } from './reactions.js';
import { StreetLines } from './streetlines.js';
import { throwOf, throwAt } from './sim/rpg.js';

const MAX = 6, G = 9.81, PERSON_T = 0.075, SUB = 1 / 90, MU = 0.75, MU_CAR = 0.32;
const STAG = 1, WRAP = 2, AIR = 3, REST = 4, GETUP = 5, SWIM = 6;
// In the river (thrown off a bridge, over a railing, off the end of a deck): a splash, under for a moment, up to
// swimming depth (head and shoulders out), breaststroke to the nearest bank they can stand on, climb out up it, then
// back to their owner on dry ground as after any get-up. SWIM_V m/s; CLIMB_T s up the bank; SWIM_MAX s (then the bank).
const SWIM_V = 1.25, CLIMB_T = 0.95, SWIM_MAX = 240;   // (CLIMB_T was 1.3)
// joint DOFs: canonical Euler angles in the procedural rig's convention (x = flex, negative = forward; z = abduction)
const SX = 0, SY = 1, SZ = 2, HX = 3, HY = 4, HZ = 5, RSX = 6, RSZ = 7, REL = 8, LSX = 9, LSZ = 10, LEL = 11,
  RHX = 12, RHZ = 13, RKN = 14, LHX = 15, LHZ = 16, LKN = 17, ND = 18;
const LO = new Float32Array([-0.9, -0.8, -0.6, -0.9, -1.3, -0.7, -3.1, -0.3, -2.4, -3.1, -0.3, -2.4, -2.2, -0.3, 0, -2.2, -0.3, 0]);
const HI = new Float32Array([0.9, 0.8, 0.6, 0.7, 1.3, 0.7, 1.1, 3.0, 0, 1.1, 3.0, 0, 0.8, 1.1, 2.5, 0.8, 1.1, 2.5]);
const CROUCH = new Float32Array([0.45, 0, 0, -0.25, 0, 0, -0.5, 0.25, -0.7, -0.5, 0.25, -0.7, -1.35, 0.15, 2.0, -1.35, 0.15, 2.0]);
// contact points (x, y, z, radius) relative to the hips, for a 1.0-scale person facing +z
const PTS = new Float32Array([
  0, 0.74, 0.02, 0.12,
  0.2, 0.5, 0.1, 0.04, -0.2, 0.5, 0.1, 0.04, 0.2, 0.5, -0.1, 0.04, -0.2, 0.5, -0.1, 0.04,
  0.16, 0, 0.1, 0.04, -0.16, 0, 0.1, 0.04, 0.16, 0, -0.1, 0.04, -0.16, 0, -0.1, 0.04,
  0.1, -0.46, 0.03, 0.06, -0.1, -0.46, 0.03, 0.06,
  0.1, -0.88, 0.04, 0.05, -0.1, -0.88, 0.04, 0.05,
]);
const NP = PTS.length / 4;
const IINV_X = 1 / 0.19, IINV_Y = 1 / 0.04, IINV_Z = 1 / 0.18;   // per-kg inverse inertia (m^-2), body frame
const SH_CAR = { bonnet: 0.8, roof: 1.42, bonnetLen: 1.2, screen: 0.75 };
const SH_TALL = { bonnet: 1.0, roof: 1.78, bonnetLen: 1.25, screen: 0.7 };

const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0), AX_X = new THREE.Vector3(1, 0, 0), AX_Z = new THREE.Vector3(0, 0, 1);
const _r = new THREE.Vector3(), _t = new THREE.Vector3(), _u = new THREE.Vector3(), _qi = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _qd = new THREE.Quaternion();
const _e = new THREE.Euler(), _c = { x: 0, z: 0 };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const carHeading = c => c.heading !== undefined ? c.heading : Math.atan2(c.dx, c.dz);

class Slot {
  constructor() {
    this.h = null; this.ent = null; this.ph = 0;
    this.p = new THREE.Vector3(); this.v = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.w = new THREE.Vector3();
    this.qa = new THREE.Quaternion(); this.qb = new THREE.Quaternion(); this.wPrev = new THREE.Vector3();
    this.A = new Float32Array(ND); this.V = new Float32Array(ND); this.T = new Float32Array(ND); this.R = new Float32Array(ND);
    this.fi = new Float32Array(4);
  }
}

// ---------------------------------------------------------------- GLB skeleton rest data (shared by every clone)
const BN = ['hips', 'spine', 'chest', 'neck', 'head', 'upperarmR', 'forearmR', 'upperarmL', 'forearmL', 'thighR', 'shinR', 'thighL', 'shinL', 'handR', 'handL', 'footR', 'footL'];
let RB = null;          // [{pw, pwi, q0, pos}] per BN entry
const B_R = new THREE.Quaternion(), B_L = new THREE.Quaternion();   // A-pose upper arm -> hanging straight down
function glbBones(h) {
  if (h._rdb !== undefined && h._rdbG === h.glb) return h._rdb;   // (the same rig: the crowd gives a body a rig and takes it back, src/people.js toCrowd)
  h._rdbG = h.glb;
  const bones = BN.map(n => h.glb.root.getObjectByName(n) || null);
  if (bones.some(b => !b || !b.isBone)) return (h._rdb = null);
  if (!RB) {
    let sk = null;
    h.glb.root.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
    if (!sk) return (h._rdb = null);
    const world = new Map();
    sk.bones.forEach((b, i) => world.set(b.name, new THREE.Matrix4().copy(sk.boneInverses[i]).invert()));
    const pos = new THREE.Vector3(), scl = new THREE.Vector3(), m = new THREE.Matrix4();
    RB = BN.map((n, i) => {
      const wm = world.get(n), par = bones[i].parent, pm = par && par.isBone ? world.get(par.name) : null;
      const pw = new THREE.Quaternion(), q0 = new THREE.Quaternion(), p0 = new THREE.Vector3();
      if (pm) pm.decompose(pos, pw, scl);
      m.copy(pm || m.identity()).invert().multiply(wm).decompose(p0, q0, scl);
      return { pw, pwi: pw.clone().invert(), q0, pos: p0 };
    });
    const wq = new THREE.Quaternion();
    world.get('upperarmR').decompose(pos, wq, scl); B_R.setFromUnitVectors(_t.set(0, 1, 0).applyQuaternion(wq).normalize(), DOWN);
    world.get('upperarmL').decompose(pos, wq, scl); B_L.setFromUnitVectors(_t.set(0, 1, 0).applyQuaternion(wq).normalize(), DOWN);
  }
  return (h._rdb = bones);
}
function setBone(b, i, D) {
  const r = RB[i];
  b.quaternion.copy(r.pwi).multiply(D).multiply(r.pw).multiply(r.q0);
}

// ---------------------------------------------------------------- the pool
const E = { W: null, world: null, sfx: null, peds: null, shake: null, splash: null, rng: null };   // splash(x, y, z, speed): the look (src/splash.js)
// the body's own chances (how it falls, how long it lies there, how it tumbles): E.rng when the owner gives one (a seeded
// test: tools/test_streetlife.mjs), else Math.random. The sounds keep Math.random.
const rand = () => (E.rng || Math.random)();
const slots = []; for (let i = 0; i < MAX; i++) slots.push(new Slot());
let live = 0, screamT = 0, clock = 0;
const stats = { swims: 0 };          // (debug: how many went in the river)

function massOf(o, car) {
  if (o.mass) return o.mass;
  if (car?.profile?.mass) return car.profile.mass;
  const t = car?.type || '';
  if (car?.bus || /bus|glider/.test(t)) return 12;
  if (/bearcat|sert|truck/.test(t)) return 9.5;
  if (/suv|ute|van/.test(t)) return 2.1;
  return 1.5;
}
function shapeOf(car, M) {
  const t = car?.type || '';
  if (!car || M > 4 || car.bus || /bus|glider|truck|van|bearcat/.test(t)) return null;   // flat front: no bonnet to wrap onto
  return /suv|ute|4wd/.test(t) ? SH_TALL : SH_CAR;
}
const waterY = () => E.W?.WATER_Y ?? -1.8;
/** the river at (x, z) with no deck drawn over it (src/osm/ground.js openWater; the raster's river without it). The
 *  ground height there was the raster's (a deck's): a body went over the railing and lay on thin air at deck height. */
// (y: the body's height, when known. Under a river bridge's raised span - src/osm/riverbridges.js - a body below its
//  soffit is over the river there, not on the deck metres above it: thrown off a ferry or a jet ski under a bridge)
const _rbo = {};
function wetAt(x, z, y = Infinity) {
  const W = E.W; if (!W) return false;
  if (W.openWater ? W.openWater(x, z) : W.deepWater?.(x, z)) return true;
  const RB = W.riverBridges;
  if (!RB || !RB.maskAt(x, z)) return false;
  // off the side of a raised span (past its railing: thin air over the river, whatever the raster says there)
  if (RB.inBand(x, z, 4) && RB.liftAt(x, z) > 0.5 && !RB.locate(x, z, _rbo, true)) return true;
  return y < Infinity && y < RB.soffitAt(x, z) - 0.2 && RB.inBand(x, z, 0.5);
}
// Up on an elevated deck (the expressway, an overpass: src/osm/decks.js), a body that went down there (S.deckY: hit by
// a car up there, map fault f0024) lies on the deck, not on the street 9 m under it: the floor is the highest deck
// surface at or below the body (or below the deck it was last on), else the ground - off the deck's edge they fall.
// CUR: the ragdoll being stepped (gyAt is called all through its step).
let CUR = null;
function deckBelow(x, z, y) {
  const DK = CUR && CUR.deckY !== undefined ? E.world?.decks : null;
  if (!DK) return -Infinity;
  return DK.topBelow(x, z, (y < Infinity ? y : CUR.deckY) + 0.6);
}
function gyAt(x, z, y = Infinity) {
  const dk = deckBelow(x, z, y);
  if (wetAt(x, z, y)) return dk > -Infinity ? dk : waterY() - 3;   // (the river bed, well under the surface: they go in, not onto it)
  const g = E.W?.groundY?.(x, z), gg = Number.isFinite(g) ? g : 0;
  return dk > gg ? dk : gg;
}

function acquire(o) {
  for (const S of slots) if (!S.h) return S;
  // all busy: drop the one that has been down longest back to the canned pose (a body a blast threw keeps its slot until it lands; the one exception, your own body: o.vip)
  let best = null;
  for (const S of slots) {
    if (S.fl && !S.fl.done && !o.vip) continue;
    const down = S.ph === REST || S.ph === GETUP, bDown = !!best && (best.ph === REST || best.ph === GETUP);   // (never a swimmer)
    if (!best || (down && !bDown) || (down === bDown && S.age > best.age)) best = S;
  }
  if (best) release(best, 'steal');
  return best;
}

// ---------------------------------------------------------------- sounds
function listenerVol(x, z) {
  const L = E.sfx?.listener; const d = L ? Math.hypot(x - L.x, z - L.z) : 10;
  return Math.max(0, 1 - d / 60) ** 1.5;
}
function thud(x, z, speed, crunch) {
  const sfx = E.sfx; if (!sfx?.ctx || !sfx.noise) return;
  const dest = sfx.at ? sfx.at(x, z, 'sfx', 0.6) : null; if (sfx.at && !dest) return;   // positional (src/audio.js)
  const vol = (dest ? 1 : listenerVol(x, z)) * Math.min(1, 0.2 + speed / 14); if (vol < 0.02) return;
  const t = sfx.ctx.currentTime;
  AudioLog.sfx(crunch ? 'body hits the ground (crunch)' : 'body hits the ground', { category: 'Crashes' });
  sfx.noise(0.14 + Math.min(0.2, speed * 0.012), 0.8 * vol, 150 + speed * 22, 'lowpass', t, 1, dest);
  sfx.tone(80 + Math.random() * 20, 'sine', 0.18, 0.85 * vol, t, 36, dest);
  if (crunch) for (let k = 0; k < 3; k++) sfx.noise(0.035, 0.28 * vol * Math.min(1, speed / 10), 2100 + k * 900 + Math.random() * 400, 'bandpass', t + 0.008 + k * 0.028, 3, dest);
}
// going into the river: the crash of water, the body going under, the spray coming back down (and E.splash: the look)
function splash(x, z, speed) {
  try { E.splash?.(x, waterY(), z, speed); } catch (err) { console.warn('splash', err); }
  const sfx = E.sfx; if (!sfx?.ctx || !sfx.noise) return;
  const dest = sfx.at ? sfx.at(x, z, 'sfx', 1.4) : null; if (sfx.at && !dest) return;
  const vol = (dest ? 1 : listenerVol(x, z)) * Math.min(1, 0.5 + speed / 12); if (vol < 0.02) return;
  const t = sfx.ctx.currentTime;
  sfx.noise(0.75, 0.95 * vol, 1300, 'bandpass', t, 0.6, dest);
  sfx.noise(0.3, 0.8 * vol, 260, 'lowpass', t, 1, dest);
  sfx.noise(1.0, 0.32 * vol, 3400, 'highpass', t + 0.18, 0.8, dest);
}
// a bystander screams: a real voice (src/voices.js scream), at audio time t0; a high pitch = a woman. (It was a
// sawtooth through a formant filter, which sounded like an alien.) Nothing until the real ones are ready.
function scream(x, z, t0, pitch) {
  const C = E.sfx?.ctx; if (!C) return;
  setTimeout(() => Voices.scream(x, z, pitch > 700), Math.max(0, t0 - C.currentTime) * 1000);
}
function panic(x, z, s, victim, byVehicle = false, vehicle = null) {
  E.peds?.scare?.(x, z, 10 + s * 1.2);
  if (clock - screamT < 1.2 || !E.sfx?.ctx) return;
  screamT = clock;
  let n = 0; const t = E.sfx.ctx.currentTime;
  const list = E.peds?.list || [];
  const shouts = vehicle && vehicle !== 'car' ? 1 : 2;   // (a scooter / bike / runner: one shout; src/streetlines.js crash adds a helper, a caller)
  for (let i = 0; i < list.length && n < shouts; i++) {
    const p = list[i];
    if (p === victim || p.down > 0 || Math.abs(p.x - x) > 20 || Math.abs(p.z - z) > 20) continue;
    // hit by a vehicle: what they saw, in their own voice ("Get his rego!", "Someone ring an ambo!": data/reactions.json
    // hit_witness, 28 lines, 4 per voice, no repeats); a scooter, a bike or a runner bowling someone over: what fits that,
    // by who they are (src/streetlines.js crash_witness); anything else (or no agent service): a real scream as before
    const delay = 0.35 + n * 0.7 + rand() * 0.3;
    const said = (vehicle && vehicle !== 'car' && StreetLines.witness(p, { vehicle, delay })) ||
      (byVehicle && Reactions.say('hit_witness', { person: p, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: p.h, female: p.h?.look?.female, delay }));
    if (!said) scream(p.x, p.z, t + 0.12 + n * 0.3 + Math.random() * 0.15, p.h?.look?.female ? 880 + Math.random() * 260 : 520 + Math.random() * 200);
    n++;
  }
}

// ---------------------------------------------------------------- start
function hit(h, ent, o = {}) {
  if (!h || !ent || h.rag || !E.W || !h.root) return false;
  h.catchUpPose?.();                         // (the ragdoll starts from the bones: bring an off-screen pose up to date)
  const car = o.car || null;
  let vx, vz;
  if (car) { const hd = carHeading(car); vx = Math.sin(hd) * (car.v || 0); vz = Math.cos(hd) * (car.v || 0); }
  else { vx = o.vx || 0; vz = o.vz || 0; }
  let s = Math.hypot(vx, vz);
  if (!(s > 0.3) || !Number.isFinite(ent.x) || !Number.isFinite(ent.z)) return false;
  let dx = vx / s, dz = vz / s;
  const S = acquire(o);
  if (!S) return false;
  S.fl = null; S.touched = false; S.h = h; S.ent = ent; S.key = o.key || 'down'; S.state = o.state; S.wy = !!o.y; S.onUp = o.onUp || null;
  S.player = !!o.player; S.car = null; S.age = 0; S.t = 0; S.tt = 0; S.hold = false; S.limp = 0; S.cnt = 0; S.restAcc = 0; S.sndT = 0; S.air = 0;
  S.scale = h.body?.scale?.y || 1;
  S.hh = ((h.glb ? (glbBones(h) ? RB[0].pos.y : 0.95) : h.hips?.position.y) || 0.92) * S.scale;
  S.heading = Number.isFinite(ent.heading) ? ent.heading : h.root.rotation.y;
  for (let i = 0; i < 4; i++) S.fi[i] = rand() * 6.283;
  S.A.fill(0); S.V.fill(0); S.T.fill(0);
  h.rag = S; live++;
  // standing on a deck (ent.y well over the street, a deck surface right under the feet): the deck is the floor
  S.deckY = undefined;
  const DK = E.world?.decks, ey = ent.y, g0 = E.W?.groundY?.(ent.x, ent.z) ?? 0;
  if (DK && Number.isFinite(ey) && ey - g0 > 1.2) { const t = DK.topBelow(ent.x, ent.z, ey + 0.6); if (t > g0 + 1.2 && ey - t < 1.0) S.deckY = t; }
  CUR = S;
  const gy = gyAt(ent.x, ent.z);
  S.p.set(ent.x, gy + S.hh, ent.z); S.v.set(0, 0, 0); S.w.set(0, 0, 0);
  if (o.vy !== undefined && Number.isFinite(ey) && ey > gy) S.p.y = ey + S.hh;   // (thrown: from wherever the body is, a jump's height or a deck's)
  S.q.setFromAxisAngle(UP, S.heading);
  // momentum: the person (m) picks up u = s * M(1+e)/(M+m); the vehicle loses m*u/M of its speed
  const M = o.self ? 1 : massOf(o, car);
  const k = o.self ? 1 : Math.min(1.12, M * 1.1 / (M + PERSON_T));
  const veh = car || o.veh;
  if (veh && typeof veh.v === 'number' && !o.self && !veh.online) veh.v *= Math.max(0.3, 1 - PERSON_T * k / M);   // (an online room's car: the people here are local - its speed is the room's to take)
  // where on the vehicle: dead ahead (wrap), a corner (glance + roll), or alongside (side-swipe)
  let lat = 0, side = false;
  if (car) {
    const hd = carHeading(car), sg = (car.v || 0) >= 0 ? 1 : -1, Fx = Math.sin(hd), Fz = Math.cos(hd), Rx = Math.cos(hd), Rz = -Math.sin(hd);
    const rx = ent.x - car.x, rz = ent.z - car.z, lf = (rx * Fx + rz * Fz) * sg, ls = rx * Rx + rz * Rz;
    lat = Math.max(-1, Math.min(1, ls / ((car.wid || 1.9) / 2)));
    if (lf < (car.len || 4.6) / 2 - 0.7) {       // beside the car: a glancing side-swipe, pushed out sideways
      side = true; const sgn = Math.sign(ls) || 1;
      dx = Rx * sgn + Fx * sg * 0.6; dz = Rz * sgn + Fz * sg * 0.6; const l = Math.hypot(dx, dz); dx /= l; dz /= l;
      s *= 0.45;
    } else if (Math.abs(lat) > 0.75) { dx += Rx * lat * 0.3; dz += Rz * lat * 0.3; const l = Math.hypot(dx, dz); dx /= l; dz /= l; }
  }
  const u = o.vy !== undefined ? s : s * k;
  S.s = s; S.u = u;
  // how long they lie there (a shove / punch 0.4-0.8 s, a car 0.6-1.4 s, a very hard hit 1.1-1.5 s) and limp after
  // (2-3 s after a hard one). Was 0.4-1 / 0.9-3.8 / 3.5-6 s down and a 3-11 s limp (2026-10-05: get up fast)
  const R = rand();
  S.restT = u < 4.2 ? 0.4 + R * 0.4 : 0.6 + Math.min(0.6, Math.max(0, s - 4) * 0.07) * (0.7 + 0.6 * rand());
  if (s > 13 && rand() < 0.55) S.restT = 1.1 + rand() * 0.4;
  S.limp = u > 6 ? 2 + Math.min(1, (u - 6) * 0.1) : 0;
  thud(ent.x, ent.z, s, !!car && s > 5);
  if (S.player) E.shake?.(Math.min(0.7, 0.08 + s * 0.035));
  // (what hit them, for what the witnesses shout: o.vehicle when the caller says, else a car or a ridden scooter / e-bike)
  panic(ent.x, ent.z, s, ent, !!veh && !o.self, o.self ? null : o.vehicle || (car ? 'car' : o.veh ? (o.veh.ebike ? 'ebike' : o.veh.bike ? 'bike' : 'scooter') : null));
  const shape = shapeOf(car, M);
  if (o.vy !== undefined) { S.ph = AIR; S.t = 0; S.air = 0; S.v.set(vx, o.vy, vz); if (o.w) S.w.set(o.w.wx, o.w.wy, o.w.wz); }
  else if (o.self) startThrow(S, dx, dz, s, 'self');
  else if (u < 4.2) startStagger(S, dx, dz, u, car);
  else if (shape && !side && (car.v || 0) > 0 && s < 11.1) startWrap(S, car, shape, lat);
  else startThrow(S, dx, dz, u, shape && !side ? 'car' : 'flat');
  S.lastW = ent[S.key] >= 50 ? ent[S.key] : 30;   // already dead (player): stay down until respawn
  if (ent[S.key] >= 50) S.hold = true;
  ent[S.key] = S.lastW;
  if ('kx' in ent) { ent.kx = 0; ent.kz = 0; }
  if (S.wy) { ent.vx = 0; ent.vz = 0; ent.vy = 0; }
  CUR = null;
  return true;
}

function startStagger(S, dx, dz, u, car) {
  S.ph = STAG; S.t = 0;
  S.fx = S.ent.x; S.fz = S.ent.z;
  S.ux = dx * u * 0.85; S.uz = dz * u * 0.85;
  S.Lx = 0; S.Lz = 0; S.LVx = dx * u * 0.34; S.LVz = dz * u * 0.34;
  S.dx = dx; S.dz = dz;
  S.fall = rand() < (u < 2 ? 0.04 : Math.min(0.85, (u - 2) / 2.2));
  S.car = car; S.pushT = 0; S.step = 0;
}
function startWrap(S, car, sh, lat) {
  S.ph = WRAP; S.t = 0; S.car = car; S.shape = sh;
  const s = S.s;
  S.lastH = carHeading(car); S.lastV = car.v;
  S.lf = (car.len || 4.6) / 2 + 0.25; S.ls = lat * ((car.wid || 1.9) / 2 - 0.1);
  S.rf = -s * 0.55; S.rs = s * 0.3 * lat;
  S.tw = Math.min(0.35, Math.max(0.13, 1.25 / (s * 0.9)));
  S.roll = 0; S.hitWind = false; S.slope = 0; S.slowT = 0;
  // orientation in the car's frame: standing as they were -> body axis pointing back along the bonnet. The minimal
  // rotation is the physical one: facing the car = face-down onto it, back to the car = onto their back.
  _q1.setFromAxisAngle(UP, S.lastH).invert();
  S.qa.copy(_q1).multiply(S.q);
  _q2.setFromUnitVectors(UP, _t.set((rand() - 0.5) * 0.3, 0, -1).normalize());
  S.qb.copy(_q2).multiply(S.qa);
}
function startThrow(S, dx, dz, u, kind) {
  S.ph = AIR; S.t = 0; S.air = 0;
  const kx = dz, kz = -dx;             // UP x dir: rotating about it tips the top toward dir
  let vy, wk;
  if (kind === 'self') { vy = 1.8 + 0.12 * u; wk = 3 + 0.4 * u; S.p.y += 0.3; S.v.set(dx * u * 0.9, vy, dz * u * 0.9); }
  else if (kind === 'car') { vy = 1.0 + 0.2 * u; wk = -0.45 * u; S.v.set(dx * u * 0.85, vy, dz * u * 0.85); }   // legs out from under: head toward the car
  else { vy = 0.7 + 0.06 * u; wk = 1.2 + 0.22 * u; S.v.set(dx * u, vy, dz * u); S.p.x += dx * 0.1; S.p.z += dz * 0.1; } // pushed flat by a tall front
  S.w.set(kx * wk + (rand() - 0.5) * 2, (rand() - 0.5) * 3, kz * wk + (rand() - 0.5) * 2);
}
function toAir(S) {
  S.ph = AIR; S.t = 0; S.air = 0; S.restAcc = 0;
}

// ---------------------------------------------------------------- phases
function stepStagger(S, dt) {
  const ent = S.ent, hh = S.hh;
  S.t += dt;
  // the car keeps pushing while it is still in contact: they are shoved along and more likely to go down
  const c = S.car;
  if (c && typeof c.x === 'number' && Math.abs(c.v || 0) > 0.8) {
    const hd = carHeading(c), s = Math.sin(hd), co = Math.cos(hd), rx = S.fx - c.x, rz = S.fz - c.z;
    if (Math.abs(rx * s + rz * co) < (c.len || 4.6) / 2 + 0.35 && Math.abs(rx * co - rz * s) < (c.wid || 1.9) / 2 + 0.3) {
      const cvx = s * c.v, cvz = co * c.v, along = S.ux * S.dx + S.uz * S.dz, want = cvx * S.dx + cvz * S.dz;
      if (want > along) { S.ux += S.dx * (want - along); S.uz += S.dz * (want - along); }
      S.pushT += dt; if (S.pushT > 0.3) S.fall = true;
    }
  }
  const dec = Math.exp(-3.2 * dt);
  S.ux *= dec; S.uz *= dec;
  const ox = S.fx, oz = S.fz;
  _c.x = S.fx + S.ux * dt; _c.z = S.fz + S.uz * dt;
  E.world?.col?.resolve(_c, 0.3, gyAt(_c.x, _c.z) + 0.5);
  if (E.W.walkable && !E.W.walkable(_c.x, _c.z) && !wetAt(_c.x, _c.z)) { _c.x = ox; _c.z = oz; S.ux *= -0.2; S.uz *= -0.2; }
  S.fx = _c.x; S.fz = _c.z;
  // inverted pendulum about the feet; stepping catches it unless they are going down
  const gk = G / hh;
  let ax = gk * S.Lx, az = gk * S.Lz;
  if (!S.fall) { ax -= 42 * S.Lx + 7.5 * S.LVx; az -= 42 * S.Lz + 7.5 * S.LVz; }
  else { ax += S.dx * 3 - 0.6 * S.LVx; az += S.dz * 3 - 0.6 * S.LVz; }
  S.LVx += ax * dt; S.LVz += az * dt; S.Lx += S.LVx * dt; S.Lz += S.LVz * dt;
  const L = Math.hypot(S.Lx, S.Lz);
  tiltQ(S, S.Lx, S.Lz, L);
  const gy = gyAt(S.fx, S.fz);
  S.p.set(0, hh, 0).applyQuaternion(S.q); S.p.x += S.fx; S.p.y += gy; S.p.z += S.fz;
  // legs step to keep up, arms fly up
  const sp = Math.hypot(S.ux, S.uz), lv = Math.hypot(S.LVx, S.LVz);
  S.step += dt * (4 + sp * 5);
  const sw = Math.min(0.7, sp * 0.3);
  const T = S.T;
  T.fill(0);
  T[RHX] = Math.sin(S.step) * sw; T[LHX] = -Math.sin(S.step) * sw;
  T[RKN] = Math.max(0, -Math.cos(S.step)) * sw * 1.4; T[LKN] = Math.max(0, Math.cos(S.step)) * sw * 1.4;
  const fl = Math.min(1, lv * 0.8 + (S.fall ? 0.5 : 0));
  T[RSX] = -0.4 - 1.3 * fl; T[LSX] = -0.5 - 1.2 * fl; T[RSZ] = 0.3 + 0.9 * fl; T[LSZ] = 0.35 + 0.9 * fl; T[REL] = -0.8; T[LEL] = -0.7;
  T[SX] = 0.25 * fl; T[HX] = 0.3 * fl;
  if (S.fall) { T[RHX] = T[LHX] = -0.9 * Math.min(1, L * 2); T[RKN] = T[LKN] = 1.3 * Math.min(1, L * 2); T[SX] = -0.3; }
  if (S.fall && L > 0.7) {
    // over the tipping point: hand it to the rigid body (falls on their backside, knees going)
    S.v.set(S.ux + S.LVx * hh * Math.cos(L), -L * lv * hh * 0.3, S.uz + S.LVz * hh * Math.cos(L));
    S.w.set(S.LVz, 0, -S.LVx);
    toAir(S);
    return;
  }
  if (!S.fall && S.t > 0.45 && L < 0.05 && lv < 0.25 && sp < 0.35) release(S, 'stand');
}
function tiltQ(S, lx, lz, L) {
  _q1.setFromAxisAngle(UP, S.heading);
  if (L > 1e-5) { _q2.setFromAxisAngle(_t.set(lz / L, 0, -lx / L), L); S.q.copy(_q2).multiply(_q1); }
  else S.q.copy(_q1);
}

function stepWrap(S, dt) {
  const c = S.car;
  if (!c || !Number.isFinite(c.x) || (c.mesh && !c.mesh.parent)) { S.v.set(0, 0, 0); toAir(S); return; }
  S.t += dt;
  const hd = carHeading(c), v = c.v || 0;
  let dh = hd - S.lastH; while (dh > Math.PI) dh -= 6.283185; while (dh < -Math.PI) dh += 6.283185;
  const yr = dt > 0 ? dh / dt : 0, aF = dt > 0 ? (v - S.lastV) / dt : 0;
  S.lastH = hd; S.lastV = v;
  // inertia in the car's frame: braking throws them forward, turning slides them sideways
  S.rf -= aF * dt; S.rs -= v * yr * dt;
  const sh = S.shape, front = (c.len || 4.6) / 2, wx0 = front - sh.bonnetLen, wx1 = wx0 - sh.screen, rearEnd = -front + 0.7;
  let surf, slope = 0;
  if (S.lf > wx0) surf = sh.bonnet + Math.min(0.1, (front - S.lf) * 0.08);
  else if (S.lf > wx1) { const rise = sh.roof - sh.bonnet - 0.1; surf = sh.bonnet + 0.1 + (wx0 - S.lf) / sh.screen * rise; slope = Math.atan2(rise, sh.screen); }
  else surf = sh.roof;
  const lying = S.t > S.tw;
  if (slope) S.rf += G * Math.sin(slope) * dt;
  const sp = Math.hypot(S.rf, S.rs);
  if (lying && sp > 1e-4) { const k = Math.max(0, sp - MU_CAR * G * dt) / sp; S.rf *= k; S.rs *= k; }
  if (!S.hitWind && S.lf < wx0 && S.rf < -1) {       // head and shoulders into the windscreen
    S.hitWind = true; thud(S.p.x, S.p.z, -S.rf * 2, true); S.rf *= 0.45;
    if (S.player) E.shake?.(0.25);
  }
  S.lf += S.rf * dt; S.ls += S.rs * dt;
  S.roll -= S.rs / 0.16 * dt;
  S.slope += (slope - S.slope) * Math.min(1, dt * 12);
  const Fx = Math.sin(hd), Fz = Math.cos(hd), Rx = Math.cos(hd), Rz = -Math.sin(hd);
  // exits: off the front (they braked), off the side (turned / glanced), over the roof and off the back
  let exit = 0;
  if (S.lf > front + 0.15) exit = 1;
  else if (Math.abs(S.ls) > (c.wid || 1.9) / 2 + 0.05) exit = 2;
  else if (S.lf < rearEnd) exit = 3;
  else if (lying && ((sp < 0.5 && Math.abs(v) < 1) || S.t > 1.4)) {   // stopped, or just riding along: slide off a side
    S.slowT += dt; if (S.slowT > 0.5 || S.t > 1.4) S.rs += (S.ls >= 0 ? 1 : -1) * 4 * dt;
  }
  if (S.t > 4) exit = 2;
  // pose (car frame -> world)
  const e = smooth(0, 1, S.t / S.tw);
  _q1.slerpQuaternions(S.qa, S.qb, e);
  _q2.setFromAxisAngle(AX_X, S.slope * e);
  _q3.setFromAxisAngle(AX_Z, S.roll);
  _qd.setFromAxisAngle(UP, hd);
  S.q.copy(_qd).multiply(_q2).multiply(_q3).multiply(_q1);
  const gc = gyAt(c.x, c.z), gy0 = gyAt(S.p.x, S.p.z);
  S.p.set(c.x + Fx * S.lf + Rx * S.ls, 0, c.z + Fz * S.lf + Rz * S.ls);
  S.p.y = (1 - e) * (gy0 + S.hh) + e * (gc + surf + 0.15 * S.scale);
  const T = S.T;
  T.fill(0);
  T[RSX] = -2.0 - 0.4 * Math.sin(S.t * 9 + S.fi[0]); T[LSX] = -1.8 - 0.4 * Math.sin(S.t * 8 + S.fi[1]); T[RSZ] = 1.1; T[LSZ] = 0.9; T[REL] = -0.5; T[LEL] = -0.6;
  T[RHX] = 0.25; T[LHX] = -0.1; T[RKN] = 0.7; T[LKN] = 0.4; T[SX] = -0.3; T[HX] = -0.35; T[SY] = 0.2 * Math.sin(S.fi[2]);
  if (exit) {
    const vw = v + S.rf;
    S.v.set(Fx * vw + Rx * S.rs, exit === 2 ? 1.0 : exit === 1 ? 0.5 : 0.3, Fz * vw + Rz * S.rs);
    const wr = Math.max(-9, Math.min(9, -S.rs / 0.16 * 0.6));
    S.w.set(Fx * wr, yr, Fz * wr);
    if (exit === 3) S.w.addScaledVector(_t.set(Rx, 0, Rz), Math.max(-8, S.rf / 0.8));
    if (exit === 1) S.w.addScaledVector(_t.set(Rx, 0, Rz), Math.max(-1.5, Math.min(1.5, S.rf * 0.35)));   // slid off the front: legs dip first
    S.car = null;
    toAir(S);
  }
}

function invI(S, vec) {         // world-space inverse inertia applied to vec, in place
  vec.applyQuaternion(_qi);
  vec.x *= IINV_X; vec.y *= IINV_Y; vec.z *= IINV_Z;
  return vec.applyQuaternion(S.q);
}
function stepBody(S, dt) {
  const p = S.p, v = S.v, w = S.w, q = S.q, sc = S.scale;
  S.t += dt; S.air += dt;
  S.wPrev.copy(w);
  const ox = p.x, oz = p.z;
  // ground under the head end, the hips and the feet end (kerbs, ramps)
  _t.set(0, 0.6 * sc, 0).applyQuaternion(q);
  const gH = gyAt(p.x + _t.x, p.z + _t.z, p.y), gF = gyAt(p.x - _t.x * 1.3, p.z - _t.z * 1.3, p.y), gC = gyAt(p.x, p.z, p.y);
  const n = Math.min(6, Math.max(1, Math.ceil(dt / SUB))), h = dt / n, wy = waterY() + 0.3 * sc;
  let hard = 0, cnt = 0;
  for (let it = 0; it < n; it++) {
    v.y -= G * h;
    p.addScaledVector(v, h);
    if (p.y < wy && wetAt(p.x, p.z, p.y)) { startSwim(S); return; }   // (off the deck and down to the water: in they go)
    const hx = 0.5 * h * w.x, hy = 0.5 * h * w.y, hz = 0.5 * h * w.z, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    q.set(qx + hx * qw + hy * qz - hz * qy, qy + hy * qw + hz * qx - hx * qz, qz + hz * qw + hx * qy - hy * qx, qw - hx * qx - hy * qy - hz * qz).normalize();
    _qi.copy(q).invert();
    let maxPen = 0; cnt = 0;
    for (let i = 0; i < NP; i++) {
      const by = PTS[i * 4 + 1];
      const r = _r.set(PTS[i * 4] * sc, by * sc, PTS[i * 4 + 2] * sc).applyQuaternion(q);
      const rad = PTS[i * 4 + 3] * sc, g = by > 0.35 ? gH : by < -0.3 ? gF : gC;
      const pen = g + rad - (p.y + r.y);
      if (pen <= 0) continue;
      cnt++; if (pen > maxPen) maxPen = pen;
      let vpx = v.x + w.y * r.z - w.z * r.y, vpy = v.y + w.z * r.x - w.x * r.z, vpz = v.z + w.x * r.y - w.y * r.x;
      if (vpy >= 0) continue;
      invI(S, _u.set(-r.z, 0, r.x));                           // I^-1 (r x n), n = up
      const eff = 1 + (_u.z * r.x - _u.x * r.z);
      const j = -(1 + (vpy < -3 ? 0.28 : 0.04)) * vpy / eff;
      v.y += j; w.addScaledVector(_u, j);
      if (-vpy > hard) hard = -vpy;
      vpx = v.x + w.y * r.z - w.z * r.y; vpz = v.z + w.x * r.y - w.y * r.x;
      const st = Math.hypot(vpx, vpz);
      if (st > 1e-4) {                                          // Coulomb friction at the contact
        const tx = -vpx / st, tz = -vpz / st;
        invI(S, _u.set(r.y * tz, r.z * tx - r.x * tz, -r.y * tx));
        const efft = 1 + tx * (_u.y * r.z - _u.z * r.y) + tz * (_u.x * r.y - _u.y * r.x);
        const jt = Math.min(st / Math.max(1, efft), MU * j);
        v.x += tx * jt; v.z += tz * jt; w.addScaledVector(_u, jt);
      }
    }
    if (maxPen > 0) { p.y += maxPen; const d = Math.exp(-2.2 * h); w.multiplyScalar(d); }
  }
  S.cnt = cnt;
  const wl = w.length(); if (wl > 16) w.multiplyScalar(16 / wl);
  if (hard > 2.2 && S.sndT <= 0) { thud(p.x, p.z, hard * 1.6, false); S.sndT = 0.18; }
  S.sndT -= dt;
  // buildings and walls (world.col): hips, head end and feet end
  walls(S, ox, oz);
  // settle. Down on the ground and nearly still, rolling resistance takes the last of it out; and still is at rest
  // however many contact points the last sub-step counted. A body lying motionless used to wait 1-3 s more for two of
  // them to touch together for a quarter of a second (they flick 1-2-1 under a body balanced on a shoulder or a hip)
  if (cnt >= 1 && S.air > 0.6 && v.lengthSq() < 0.5) { const d = Math.exp(-6 * dt); v.multiplyScalar(d); w.multiplyScalar(d); }
  if (cnt >= 1 && v.lengthSq() < 0.05 && w.lengthSq() < 0.3) S.restAcc += dt; else S.restAcc = 0;
  if (S.restAcc > 0.2 || S.air > 5) startRest(S);
  else airPose(S, dt, wl);
}
function walls(S, ox, oz) {
  const col = E.world?.col, p = S.p, v = S.v;
  for (let k = 0; k < 3; k++) {
    const f = k === 0 ? 0 : k === 1 ? 0.7 : -0.8;
    _t.set(0, f * S.scale, 0).applyQuaternion(S.q);
    _c.x = p.x + _t.x; _c.z = p.z + _t.z;
    const ptY = p.y + _t.y;
    if (!col || !col.resolve(_c, k ? 0.16 : 0.26, ptY - 0.1)) continue;
    let nx = _c.x - (p.x + _t.x), nz = _c.z - (p.z + _t.z);
    const d = Math.hypot(nx, nz); if (d < 1e-6) continue;
    p.x += nx; p.z += nz; nx /= d; nz /= d;
    const vn = v.x * nx + v.z * nz;
    if (vn < 0) {
      v.x -= 1.3 * vn * nx; v.z -= 1.3 * vn * nz;
      S.w.x += nz * vn * 0.8; S.w.z -= nx * vn * 0.8;      // glancing off a wall twists the body
      if (-vn > 2.5 && S.sndT <= 0) { thud(p.x, p.z, -vn * 2, false); S.sndT = 0.18; }
    }
  }
  if (E.W.walkable && !E.W.walkable(p.x, p.z) && E.W.walkable(ox, oz) && !wetAt(p.x, p.z)) { p.x = ox; p.z = oz; v.x *= -0.3; v.z *= -0.3; }   // (over the river past a railing: in it goes)
}
function airPose(S, dt, wl) {
  const T = S.T, t = S.tt, f = S.fi;
  const grounded = S.cnt > 0;
  const a = grounded ? 0.25 : Math.min(1, 0.4 + wl / 7);
  T[RSX] = -1.3 + 1.1 * Math.sin(5.3 * t + f[0]) * a; T[RSZ] = 1.1 + 0.7 * Math.sin(4.1 * t + f[1]) * a; T[REL] = -0.7 - 0.5 * Math.sin(7 * t + f[2]) * a;
  T[LSX] = -1.3 + 1.1 * Math.sin(5.7 * t + f[1]) * a; T[LSZ] = 1.1 + 0.7 * Math.sin(3.7 * t + f[3]) * a; T[LEL] = -0.7 - 0.5 * Math.sin(6.3 * t + f[0]) * a;
  T[RHX] = -0.4 + 0.6 * Math.sin(4.4 * t + f[2]) * a; T[RHZ] = 0.25 + 0.2 * Math.sin(3.3 * t + f[1]) * a; T[RKN] = 0.7 + 0.5 * Math.sin(5.1 * t + f[3]) * a;
  T[LHX] = -0.4 + 0.6 * Math.sin(4.9 * t + f[3]) * a; T[LHZ] = 0.25 + 0.2 * Math.sin(3.9 * t + f[0]) * a; T[LKN] = 0.7 + 0.5 * Math.sin(4.6 * t + f[2]) * a;
  T[SX] = -0.15 + 0.25 * Math.sin(3 * t + f[0]) * a; T[SY] = 0.3 * Math.sin(2.3 * t + f[1]) * a; T[SZ] = 0.2 * Math.sin(2.9 * t + f[2]) * a;
  T[HX] = -0.2; T[HY] = 0.3 * Math.sin(1.9 * t + f[3]) * a; T[HZ] = 0.2 * Math.sin(2.1 * t + f[1]) * a;
  // limbs lag the body's spin (inertia): angular acceleration in the body frame kicks the joints the other way
  if (dt > 0) {
    _u.copy(S.w).sub(S.wPrev).applyQuaternion(_qi);
    const kx = Math.max(-4, Math.min(4, _u.x * 0.35)), kz = Math.max(-4, Math.min(4, _u.z * 0.35));
    const V = S.V;
    V[RSX] -= kx; V[LSX] -= kx; V[RHX] -= kx * 0.6; V[LHX] -= kx * 0.6; V[SX] -= kx * 0.3; V[HX] -= kx * 0.5;
    V[RSZ] += kz; V[LSZ] -= kz; V[RHZ] += kz * 0.5; V[LHZ] -= kz * 0.5;
  }
}
function startRest(S) {
  S.ph = REST; S.t = 0; S.v.set(0, 0, 0); S.w.set(0, 0, 0);
  // splay the limbs in the plane of the ground for however they ended up lying
  _qi.copy(S.q).invert();
  _u.copy(UP).applyQuaternion(_qi);
  const R = S.R, r = rand;
  R.fill(0);
  R[HX] = (r() - 0.5) * 0.4; R[HY] = (r() - 0.5) * 1.0; R[HZ] = (r() - 0.5) * 0.5; R[SY] = (r() - 0.5) * 0.4; R[SZ] = (r() - 0.5) * 0.3;
  if (_u.z > 0.5) {                     // on their back
    R[RSZ] = 0.3 + r() * 2.3; R[LSZ] = 0.3 + r() * 2.3; R[RSX] = (r() - 0.5) * 0.3; R[LSX] = (r() - 0.5) * 0.3;
    R[REL] = -0.1 - r() * 0.5; R[LEL] = -0.1 - r() * 0.5; R[RHZ] = 0.1 + r() * 0.4; R[LHZ] = 0.1 + r() * 0.4;
    if (r() < 0.5) { const k = r() < 0.5; R[k ? RHX : LHX] = -0.9; R[k ? RKN : LKN] = 1.6; }
    R[SX] = -0.05;
  } else if (_u.z < -0.5) {             // face down, head turned to one side
    R[RSZ] = 0.2 + r() * 2.4; R[LSZ] = 0.2 + r() * 2.4; R[RSX] = (r() - 0.5) * 0.2; R[LSX] = (r() - 0.5) * 0.2; R[REL] = -0.15; R[LEL] = -0.15;
    R[RHZ] = 0.1 + r() * 0.45; R[LHZ] = 0.1 + r() * 0.3; R[r() < 0.5 ? RKN : LKN] = 0.3 + r() * 0.5;
    R[HY] = (r() < 0.5 ? -1 : 1) * (0.8 + r() * 0.4); R[HX] = 0.1;
  } else {                              // on their side, knees drawn up
    R[RHX] = -0.4 - r() * 0.8; R[LHX] = -0.3 - r() * 0.9; R[RKN] = 0.6 + r() * 0.8; R[LKN] = 0.5 + r() * 0.9;
    R[RSX] = -0.5 - r() * 0.9; R[LSX] = -0.4 - r() * 1.0; R[REL] = -0.6; R[LEL] = -0.8; R[SX] = 0.2; R[HX] = 0.15;
  }
}
function startGetup(S) {
  S.ph = GETUP; S.t = 0;
  S.qa.copy(S.q);
  _u.set(0, 1, 0).applyQuaternion(S.q).normalize();          // feet -> head
  _qd.setFromUnitVectors(_u, UP);
  S.qb.copy(_qd).multiply(S.q);                                // the smallest rotation back upright: sit up / push up / roll up
  S.p0x = S.p.x; S.p0z = S.p.z;
  S.p1x = S.p.x - _u.x * 0.3 * S.scale; S.p1z = S.p.z - _u.z * 0.3 * S.scale;
  const g = gyAt(S.p.x, S.p.z);
  S.restH = S.p.y - g;
  S.getT = 0.65 + rand() * 0.25 + (S.s > 9 ? 0.15 : 0);   // (~1.4x quicker: was 0.9-1.55 s)
}
function stepGetup(S, dt) {
  S.t += dt;
  const k = Math.min(1, S.t / S.getT), e1 = smooth(0, 0.55, k), e2 = smooth(0.45, 1, k);
  S.q.slerpQuaternions(S.qa, S.qb, e1);
  S.p.x = S.p0x + (S.p1x - S.p0x) * e1; S.p.z = S.p0z + (S.p1z - S.p0z) * e1;
  // blocked by a wall while standing up: stay where they are
  _c.x = S.p.x; _c.z = S.p.z;
  if (E.world?.col?.resolve(_c, 0.3, gyAt(S.p0x, S.p0z) + 0.5)) { S.p.x = _c.x; S.p.z = _c.z; }
  const g = gyAt(S.p.x, S.p.z);
  const mid = S.restH + (0.5 * S.hh - S.restH) * e1;
  S.p.y = g + mid + (S.hh - mid) * e2;
  const T = S.T, R = S.R;
  for (let i = 0; i < ND; i++) { const m = R[i] + (CROUCH[i] - R[i]) * e1; T[i] = m * (1 - e2); }
  if (k >= 1) release(S, 'up');
}

// ---------------------------------------------------------------- in the river
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
/** the nearest dry ground to climb out onto from the river at (x, z): walkable, playable, no water, no bridge deck
 *  (a swimmer climbs the bank, not a pier up onto a deck), nothing solid at body height; a footpath before a road. */
function bankNear(x, z, R = 320) {
  const W = E.W; if (!W?.surfaceAt) return null;
  const col = E.world?.col, cx = Math.floor(x), cz = Math.floor(z);
  const ok = (px, pz) => {
    const c = W.surfaceAt(px, pz);
    if (c === 0 || c === 1 || c === 6 || c === 7 || c === 10) return 0;
    if ((W.walkable && !W.walkable(px, pz)) || (W.playable && !W.playable(px, pz))) return 0;
    if (W.onDrawnDeck?.(px, pz) || wetAt(px, pz) || W.isWater?.(px, pz)) return 0;
    if (col?.pointBlocked?.(px, gyAt(px, pz) + 1.0, pz)) return 0;
    return c === 2 || c === 8 ? 2 : 1;
  };
  let best = null, bd = Infinity, road = null, rd = Infinity;
  for (let r = 1; r <= R; r += r < 40 ? 1 : 2) {
    const step = r < 40 ? 1 : 2;
    for (let dz = -r; dz <= r; dz += step) {
      const edge = dz <= -r || dz >= r;
      for (let dx = -r; dx <= r; dx += edge ? step : 2 * r) {
        const px = cx + dx + 0.5, pz = cz + dz + 0.5, d = (px - x) ** 2 + (pz - z) ** 2;
        if (d >= bd) continue;
        const k = ok(px, pz);
        if (k === 1) { bd = d; best = { x: px, z: pz }; } else if (k === 2 && d < rd) { rd = d; road = { x: px, z: pz }; }
      }
    }
    if (best && r * r >= bd) break;
    if (!best && road && r * r >= rd + 400) break;   // (only a road within 20 m more: that'll do)
  }
  return best || road;
}
function startSwim(S) {
  const p = S.p;
  if (S.fl && !S.hold) { splash(p.x, p.z, Math.max(2, -S.v.y, Math.hypot(S.v.x, S.v.z))); S.fl = null; S.qb.setFromAxisAngle(UP, S.heading); release(S, 'up'); return; }   // (a blast threw them in: the splash, then the water's own swimming has them, as a body let go there - src/water; online the room follows that)
  S.ph = SWIM; S.t = 0; S.climb = -1;
  splash(p.x, p.z, Math.max(2, -S.v.y, Math.hypot(S.v.x, S.v.z)));
  S.v.set(S.v.x * 0.35, 0, S.v.z * 0.35); S.w.set(0, 0, 0);
  const b = bankNear(p.x, p.z);
  S.bx = b ? b.x : NaN; S.bz = b ? b.z : NaN; S.bankT = 5;
  _u.set(0, 0, 1).applyQuaternion(S.q);
  S.swH = b ? Math.atan2(b.x - p.x, b.z - p.z) : Math.atan2(_u.x, _u.z) || S.heading;
  S.qa.copy(S.q);                     // (however they hit the water: rolled upright over the first moments)
  stats.swims++;
}
function stepSwim(S, dt) {
  const p = S.p, sc = S.scale, T = S.T, WY = waterY();
  S.t += dt;
  if (S.climb >= 0) {                 // up the bank: hands on the edge, a knee up, standing on it
    S.climb += dt;
    const k = Math.min(1, S.climb / CLIMB_T), e = smooth(0, 1, k);
    p.x = S.cx + (S.bx - S.cx) * e; p.z = S.cz + (S.bz - S.cz) * e;
    p.y = S.cy + (gyAt(S.bx, S.bz) + S.hh - S.cy) * smooth(0, 0.7, k);
    _qd.setFromAxisAngle(UP, S.swH); _q1.setFromAxisAngle(AX_X, 0.5 * (1 - e) + 0.35 * Math.sin(Math.PI * k));
    S.q.copy(_qd).multiply(_q1);
    T.fill(0);
    const a = 1 - smooth(0.55, 1, k);
    T[RSX] = T[LSX] = -2.3 * a; T[RSZ] = T[LSZ] = 0.25 * a; T[REL] = T[LEL] = -0.3 * a;
    T[RHX] = -1.3 * Math.sin(Math.PI * Math.min(1, k * 1.4)); T[RKN] = 1.6 * Math.sin(Math.PI * Math.min(1, k * 1.4)); T[LHX] = -0.4 * a; T[LKN] = 0.6 * a;
    if (k >= 1) { S.qb.copy(_qd); S.limp = 0; release(S, 'up'); }
    return;
  }
  // under for a moment, then up to swimming depth: hips half a metre down, head and shoulders out, bobbing with the stroke
  const target = S.t < 0.4 ? WY - 1.0 * sc : WY - 0.52 * sc + 0.04 * Math.sin(S.t * 3.4);
  p.y += (target - p.y) * (1 - Math.exp(-dt * (S.t < 0.4 ? 7 : 2.6)));
  const dv = Math.exp(-dt * 1.4); S.v.x *= dv; S.v.z *= dv;
  p.x += S.v.x * dt; p.z += S.v.z * dt;                   // (what's left of the fall carries them on a bit)
  if (!Number.isFinite(S.bx) && (S.bankT -= dt) <= 0) { S.bankT = 5; const b = bankNear(p.x, p.z); if (b) { S.bx = b.x; S.bz = b.z; } }
  let face = S.swH, stroke = 0;
  if (!S.hold && Number.isFinite(S.bx) && S.t > 0.9) {
    const dx = S.bx - p.x, dz = S.bz - p.z, d = Math.hypot(dx, dz);
    face = Math.atan2(dx, dz); stroke = 1;
    const sp = Math.min(SWIM_V, (S.t - 0.9) * 0.9) * (0.7 + 0.3 * Math.max(0, Math.sin(S.t * 3.4)));   // (surges with each stroke)
    const st = Math.min(d, sp * dt);
    if (d > 1e-3) { p.x += dx / d * st; p.z += dz / d * st; }
    // at the bank: up it (anyone out of sight, or a very long swim: straight there)
    const far = Math.abs(p.x - LOD.x) + Math.abs(p.z - LOD.z) > 220;
    if (d < 0.5 || (d < 1.6 && !wetAt(p.x, p.z)) || far || S.t > SWIM_MAX) {
      if (far || S.t > SWIM_MAX) { p.x = S.bx; p.z = S.bz; S.climb = CLIMB_T; }
      else S.climb = 0;
      S.cx = p.x; S.cz = p.z; S.cy = p.y;
      if (S.climb >= CLIMB_T) { p.y = gyAt(S.bx, S.bz) + S.hh; _qd.setFromAxisAngle(UP, S.swH); S.q.copy(_qd); S.qb.copy(_qd); S.limp = 0; release(S, 'up'); return; }
    }
  }
  S.swH += Math.max(-1.8 * dt, Math.min(1.8 * dt, wrapA(face - S.swH)));
  // upright and leaning into the stroke (rolled there from however they went in)
  _qd.setFromAxisAngle(UP, S.swH); _q1.setFromAxisAngle(AX_X, 0.5 + 0.06 * Math.sin(S.t * 3.4));
  _q2.copy(_qd).multiply(_q1);
  S.q.slerpQuaternions(S.qa, _q2, smooth(0, 1, S.t / 0.9));
  // breaststroke: arms reach forward together and sweep round, the legs kick; treading water when not going anywhere
  const ph = S.t * 3.4, s1 = Math.sin(ph), c1 = Math.cos(ph);
  T.fill(0);
  T[SX] = 0.1; T[HX] = 0.5;                              // (chin up: the body leans forward, the face stays out)
  T[RSX] = T[LSX] = stroke ? -1.85 - 0.7 * s1 : -0.7 - 0.25 * s1;
  T[RSZ] = T[LSZ] = stroke ? 0.5 + 0.5 * c1 : 0.9 + 0.3 * c1;
  T[REL] = T[LEL] = -0.35 - 0.6 * Math.max(0, -c1);
  T[RHX] = T[LHX] = -0.3 + 0.25 * s1; T[RHZ] = T[LHZ] = 0.15 + 0.25 * Math.max(0, c1);
  T[RKN] = T[LKN] = 0.4 + 0.7 * Math.max(0, c1);
}

// ---------------------------------------------------------------- joints + rig
function joints(S, dt) {
  const A = S.A, V = S.V, T = S.T;
  const ph = S.ph;
  const kk = ph === REST ? 22 : ph === GETUP ? 70 : ph === AIR && S.cnt > 0 ? 30 : 70;   // (a brisker get-up: stiffer joints)
  const cc = ph === REST ? 9 : ph === AIR && S.cnt > 0 ? 7 : 9;
  const h = Math.min(dt, 0.05);
  for (let i = 0; i < ND; i++) {
    V[i] += (kk * (T[i] - A[i]) - cc * V[i]) * h;
    let a = A[i] + V[i] * h;
    if (a < LO[i]) { a = LO[i]; V[i] = 0; } else if (a > HI[i]) { a = HI[i]; V[i] = 0; }
    A[i] = a;
  }
}
// Keep hands and feet above the ground: two-segment forward kinematics of each limb in the body frame (the same
// Euler convention as the rig), then straighten the elbow/knee, then swing the whole limb up until it clears.
// dof x, dof z, dof bend, side, root x/y (body frame, 1.0 scale), upper length, lower length (+ hand / foot)
const LIMB = new Float32Array([
  RSX, RSZ, REL, -1, -0.17, 0.47, 0.29, 0.37,
  LSX, LSZ, LEL, 1, 0.17, 0.47, 0.29, 0.37,
  RHX, RHZ, RKN, -1, -0.1, -0.04, 0.41, 0.49,
  LHX, LHZ, LKN, 1, 0.1, -0.04, 0.41, 0.49,
]);
function limbEnd(sx, sz, b, ux, uy, uz, L1, L2) {
  const cs = Math.cos(sz), ss = Math.sin(sz), cx = Math.cos(sx), sxx = Math.sin(sx), cb = Math.cos(b), sb = Math.sin(b);
  const d1 = ss * ux - cs * cx * uy - cs * sxx * uz;
  const d2 = cb * ss * ux + (-cb * cs * cx + sb * sxx) * uy + (-cb * cs * sxx - sb * cx) * uz;
  return L1 * d1 + L2 * d2;
}
function groundLimbs(S, legsToo) {
  const A = S.A, V = S.V, sc = S.scale;
  _qi.copy(S.q).invert();
  _u.copy(UP).applyQuaternion(_qi);                       // world up in the body frame
  const hc = S.p.y - gyAt(S.p.x, S.p.z, S.p.y);
  // the arms hang off the chest: carry the spine's bend / twist (pivot ~0.11 above the hips) into their frame
  _q1.setFromEuler(_e.set(A[SX], A[SY], A[SZ]));
  _q2.copy(_q1).invert();
  _t.copy(_u).applyQuaternion(_q2);
  for (let l = 0; l < (legsToo ? 4 : 2); l++) {
    const o = l * 8, ix = LIMB[o], iz = LIMB[o + 1], ib = LIMB[o + 2], side = LIMB[o + 3];
    let H0, ux = _u.x, uy = _u.y, uz = _u.z;
    if (l < 2) {
      _r.set(LIMB[o + 4] * sc, (LIMB[o + 5] - 0.11) * sc, 0).applyQuaternion(_q1);
      H0 = hc + _r.x * ux + (_r.y + 0.11 * sc) * uy + _r.z * uz;
      ux = _t.x; uy = _t.y; uz = _t.z;
    } else H0 = hc + (LIMB[o + 4] * ux + LIMB[o + 5] * uy) * sc;
    const L1 = LIMB[o + 6] * sc, L2 = LIMB[o + 7] * sc;
    const clr = l < 2 ? 0.05 : 0.06;
    let sx = A[ix], sz = side * A[iz];
    const bent = H0 + limbEnd(sx, sz, A[ib], ux, uy, uz, L1, L2);
    if (bent >= clr) continue;
    const straight = H0 + limbEnd(sx, sz, 0, ux, uy, uz, L1, L2);
    if (straight >= clr) { A[ib] *= Math.max(0, Math.min(1, (straight - clr) / Math.max(1e-4, straight - bent))); V[ib] = 0; continue; }
    A[ib] = 0; V[ib] = 0;
    // swing the straight limb up to the ground plane (project its direction), back to Euler angles
    const k = Math.min(1, (clr - H0) / (L1 + L2));
    let dx = Math.sin(sz), dy = -Math.cos(sz) * Math.cos(sx), dz = -Math.cos(sz) * Math.sin(sx);
    for (let it = 0; it < 2; it++) {
      const dd = dx * ux + dy * uy + dz * uz; if (dd >= k) break;
      dx += ux * (k - dd); dy += uy * (k - dd); dz += uz * (k - dd);
      const l2 = Math.hypot(dx, dy, dz) || 1; dx /= l2; dy /= l2; dz /= l2;
    }
    sz = Math.asin(Math.max(-1, Math.min(1, dx))); sx = Math.atan2(-dz, -dy);
    if (sx > HI[ix]) sx -= 6.283185;
    A[ix] = Math.max(LO[ix], Math.min(HI[ix], sx)); A[iz] = Math.max(LO[iz], Math.min(HI[iz], side * sz)); V[ix] = 0; V[iz] = 0;
  }
}
// standing up: the feet are planted, so if the crouched legs would reach below the ground, lift the body instead
function liftFeet(S) {
  const A = S.A, sc = S.scale;
  _qi.copy(S.q).invert();
  _u.copy(UP).applyQuaternion(_qi);
  const hc = S.p.y - gyAt(S.p.x, S.p.z, S.p.y);
  let lo = 9;
  for (let l = 2; l < 4; l++) {
    const o = l * 8, side = LIMB[o + 3];
    const e = hc + (LIMB[o + 4] * _u.x + LIMB[o + 5] * _u.y) * sc + limbEnd(A[LIMB[o]], side * A[LIMB[o + 1]], A[LIMB[o + 2]], _u.x, _u.y, _u.z, LIMB[o + 6] * sc, LIMB[o + 7] * sc);
    if (e < lo) lo = e;
  }
  if (lo < 0.06) S.p.y += 0.06 - lo;
}
function applyPose(S) {
  const h = S.h, A = S.A;
  if (S.ph === STAG) h.root.position.set(S.fx, gyAt(S.fx, S.fz), S.fz);
  else { _t.set(0, -S.hh, 0).applyQuaternion(S.q); h.root.position.copy(S.p).add(_t); }
  h.root.quaternion.copy(S.q);
  // owners skip their LOD while down; show it near the camera and let main.js cullPeople() frustum-cull it after this
  h.root.visible = Math.abs(S.p.x - LOD.x) + Math.abs(S.p.z - LOD.z) < 170;
  h.body.position.set(0, 0, 0); h.body.rotation.set(0, 0, 0);
  if (h.blob) {                         // blob shadow stays flat on the ground under the hips
    _qi.copy(S.q).invert();
    h.blob.position.set(S.p.x, (S.ph === SWIM && S.climb < 0 ? waterY() : gyAt(S.p.x, S.p.z)) + 0.02, S.p.z).sub(h.root.position).applyQuaternion(_qi);
    h.blob.quaternion.copy(_qi);
  }
  if (h.glb) {
    const b = glbBones(h); if (!b) return;
    b[0].position.copy(RB[0].pos); b[0].quaternion.copy(RB[0].q0);
    _qd.setFromEuler(_e.set(A[SX] * 0.5, A[SY] * 0.5, A[SZ] * 0.5)); setBone(b[1], 1, _qd); setBone(b[2], 2, _qd);
    _qd.setFromEuler(_e.set(A[HX] * 0.5, A[HY] * 0.5, A[HZ] * 0.5)); setBone(b[3], 3, _qd); setBone(b[4], 4, _qd);
    _qd.setFromEuler(_e.set(A[RSX], 0, -A[RSZ])).multiply(B_R); setBone(b[5], 5, _qd);
    _qd.setFromEuler(_e.set(A[REL], 0, 0)); setBone(b[6], 6, _qd);
    _qd.setFromEuler(_e.set(A[LSX], 0, A[LSZ])).multiply(B_L); setBone(b[7], 7, _qd);
    _qd.setFromEuler(_e.set(A[LEL], 0, 0)); setBone(b[8], 8, _qd);
    _qd.setFromEuler(_e.set(A[RHX], 0, -A[RHZ])); setBone(b[9], 9, _qd);
    _qd.setFromEuler(_e.set(A[RKN], 0, 0)); setBone(b[10], 10, _qd);
    _qd.setFromEuler(_e.set(A[LHX], 0, A[LHZ])); setBone(b[11], 11, _qd);
    _qd.setFromEuler(_e.set(A[LKN], 0, 0)); setBone(b[12], 12, _qd);
    for (let i = 13; i < 17; i++) b[i].quaternion.copy(RB[i].q0);
    return;
  }
  if (!h.arms) return;
  h.hips.rotation.set(0, 0, 0);
  h.torso.rotation.set(A[SX], A[SY], A[SZ]); h.head.rotation.set(A[HX], A[HY], A[HZ]);
  h.arms[0].sh.rotation.set(A[RSX], 0, -A[RSZ]); h.arms[0].el.rotation.set(A[REL], 0, 0);
  h.arms[1].sh.rotation.set(A[LSX], 0, A[LSZ]); h.arms[1].el.rotation.set(A[LEL], 0, 0);
  h.legs[0].hp.rotation.set(A[RHX], 0, -A[RHZ]); h.legs[0].kn.rotation.set(A[RKN], 0, 0);
  h.legs[1].hp.rotation.set(A[LHX], 0, A[LHZ]); h.legs[1].kn.rotation.set(A[LKN], 0, 0);
}

function release(S, why) {
  const h = S.h, ent = S.ent;
  if (!h) return;
  const prev = CUR; CUR = S;
  try { releaseBody(S, why, h, ent); } finally { CUR = prev; }
  if (h._disposeWhenFree && !h.rag) h.dispose();             // (its owner let it go mid-fall: people.js Human.dispose)
}
function releaseBody(S, why, h, ent) {
  h.rag = null; live--;
  let heading = S.heading;
  if (why === 'up') { _u.set(0, 0, 1).applyQuaternion(S.qb); heading = Math.atan2(_u.x, _u.z); }
  h.root.quaternion.identity(); h.root.rotation.set(0, heading, 0); h.root.visible = true;
  h.body.position.set(0, 0, 0); h.body.rotation.set(0, 0, 0);
  if (h.blob) { h.blob.position.set(0, 0.02, 0); h.blob.quaternion.identity(); }
  if (why !== 'abort') {
    const x = S.ph === STAG ? S.fx : S.p.x, z = S.ph === STAG ? S.fz : S.p.z;
    if (Number.isFinite(x) && Number.isFinite(z)) { ent.x = x; ent.z = z; }
    ent.heading = heading;
    const gy = wetAt(ent.x, ent.z) && !(deckBelow(ent.x, ent.z, Infinity) > -Infinity) ? waterY() - 1.42 * S.scale : gyAt(ent.x, ent.z);   // (let go in the river: at swimming depth; up on a deck over it: on the deck)
    h.root.position.set(ent.x, gy, ent.z);
    if (why === 'steal') ent[S.key] = S.hold ? ent[S.key] : Math.max(0.5, S.restT - (S.ph === REST ? S.t : 0));   // canned 'down' for the rest
    else {
      ent[S.key] = 0;
      if (S.wy) { ent.y = gy; ent.vy = 0; }
      ent.limp = S.limp;
      S.onUp?.(ent, S.limp);
    }
  }
  S.h = null; S.ent = null; S.car = null; S.onUp = null; S.ph = 0;
}

// ---------------------------------------------------------------- along a room's path
// The rigid body keeps its tumble, its limbs and its contacts with the ground; the path has where it is. Left to itself, every screen's dice and frame rate would land it somewhere else.
const _g = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, air: false, done: false }, _th = {};
function guide(S, dt) {
  const F = S.fl;
  F.t = (performance.now() - F.t0) / 1000; throwAt(F.path, F.t, _g);   // (the real time since the throw, not the frames': after a slow frame it's where the room has it, not behind by that frame for good)
  const k = Math.exp(-6 * dt); F.ox *= k; F.oz *= k; F.oy *= k;
  _g.x += F.ox; _g.z += F.oz; _g.y += F.oy;   // (starting from where this screen draws the body)
  if (S.ph !== AIR && S.ph !== REST) { F.done = true; S.fl = null; return; }
  const p = S.p, v = S.v;
  p.x = _g.x; p.z = _g.z;
  if (S.cnt > 0 && !S.touched) { S.touched = true; if (S.player) E.shake?.(0.45); }   // (the first it knows of the ground)
  if (S.ph === AIR) {
    v.x = _g.vx; v.z = _g.vz;
    if (!S.touched && !(_g.done && F.path.wet)) { p.y = _g.y + S.hh; v.y = _g.air ? _g.vy : -1; }   // (until it meets the ground its height is the path's too: a ceiling stopped it, and the screens agree how high it went; past the path's end, after a stalled frame, down where it ends)
  }
  if (_g.done) { F.done = true; if (S.ph === REST) S.fl = null; }
}
/** see the head of this file */
function fly(h, ent, o) {
  const P = o.path; if (!h || !ent || !P || !P.n || !E.W || !h.root) return false;
  const w = throwOf(o.bx, o.by, o.bz, P.x[0], P.y[0], P.z[0], o.seed, o.id, _th);
  let S = h.rag;
  if (S && S.ph === SWIM) { release(S, 'abort'); S = null; }   // (in the river, swimming out: lifted out of it)
  if (S) { S.ph = AIR; S.t = 0; S.air = 0; S.restAcc = 0; S.touched = false; S.cnt = 0; S.car = null; S.v.set(P.vx[0], P.vy[0], P.vz[0]); S.w.set(w.wx, w.wy, w.wz); }   // (already down: thrown again from where they lie)
  else {
    const vx = P.vx[0], vz = P.vz[0], flat = Math.hypot(vx, vz) < 0.31;   // (hit() takes a speed along the ground: straight up is a hair of one)
    if (!hit(h, ent, { vx: flat ? 0.31 : vx, vz, vy: P.vy[0], w, y: !!o.y, player: !!o.player, vip: !!o.vip, mass: 0.9 })) return false;
    S = h.rag;
  }
  const g0 = E.W.groundY?.(P.x[P.n - 1], P.z[P.n - 1]) ?? 0, ye = P.y[P.n - 1];
  if (ye - g0 > 1.2) S.deckY = ye;   // (it lands up on a deck: the deck's the floor there)
  if (S.p.y < P.y[0] + S.hh - 0.5) { S.p.y = P.y[0] + S.hh; S.v.y = P.vy[0]; }   // (a swimmer, under the surface: from the surface, or the water has them back before they've left)
  S.fl = { path: P, t: 0, t0: performance.now(), ox: S.p.x - P.x[0], oz: S.p.z - P.z[0], oy: S.p.y - S.hh - P.y[0], done: false };
  if (Math.abs(S.fl.oy) > 3) S.fl.oy = 0;
  S.restT = 0.8 + 0.6 * rand();   // (it lies there a moment: then up, or the death card)
  return true;
}

function update(dt) {
  clock += dt;
  if (!live || !E.W) return;
  for (const S of slots) {
    if (!S.h) continue;
    const ent = S.ent, cur = ent[S.key];
    // the owner took them back (respawn, despawn, state change): let go without touching their position
    if (!(cur > 0) || (S.state !== undefined && ent.state !== S.state)) { release(S, 'abort'); continue; }
    if (cur > S.lastW + 0.5) S.hold = true;        // e.g. the player died while down: stay down
    S.age += dt; S.tt += dt;
    CUR = S;
    switch (S.ph) {
      case STAG: stepStagger(S, dt); break;
      case WRAP: stepWrap(S, dt); break;
      case AIR: stepBody(S, dt); break;
      case REST: S.t += dt; for (let i = 0; i < ND; i++) S.T[i] = S.R[i]; if (!S.hold && S.t > S.restT && !S.fl) startGetup(S); break;
      case GETUP: stepGetup(S, dt); break;
      case SWIM: stepSwim(S, dt); break;
    }
    if (!S.h) continue;                              // released this frame
    if (S.fl) guide(S, dt);
    joints(S, dt);
    if (S.ph === AIR || S.ph === REST || S.ph === STAG) groundLimbs(S, S.ph !== STAG);
    else if (S.ph === GETUP) { liftFeet(S); groundLimbs(S, false); }
    applyPose(S);
    ent.x = S.ph === STAG ? S.fx : S.p.x; ent.z = S.ph === STAG ? S.fz : S.p.z;
    if (S.wy) { ent.y = S.fl ? _g.y : S.ph === SWIM ? S.p.y - S.hh : gyAt(ent.x, ent.z); ent.vy = 0; ent.vx = 0; ent.vz = 0; }
    if ('kx' in ent) { ent.kx = 0; ent.kz = 0; }
    if (!S.hold) ent[S.key] = S.lastW = 30; else S.lastW = ent[S.key];
    if (S.deckY !== undefined) {                     // the deck it's on now (down a ramp), or off its edge and gone below
      const y = S.ph === STAG ? gyAt(ent.x, ent.z) : S.p.y - S.hh;
      if (y < S.deckY - 1.5) S.deckY = undefined;
      else { const t = deckBelow(ent.x, ent.z, Infinity); if (t > -Infinity) S.deckY = t; }
    }
  }
  CUR = null;
}

/** onUp for crackheads (state machine 'down' -> 'flee'): shared, so hits allocate no closures */
export function upAndFlee(e) { if (e.state === 'down') { e.state = 'flee'; e.t = 12; } }

export const Ragdolls = {
  init(o) { Object.assign(E, o); return this; },
  hit, fly, update,
  /** lying where they landed */
  resting: h => !!(h && h.rag && h.rag.ph === REST),
  /** a blast has them in the air, still on their way */
  flying: h => !!(h && h.rag && h.rag.fl && !h.rag.fl.done),
  /** the room has them on their feet already: up from lying here as well */
  wake(h) { const S = h && h.rag; if (S && S.ph === REST && !S.hold) S.restT = 0; },
  active: h => !!(h && h.rag),
  get count() { return live; },
  slots, stats,
  /** the body moved by dx, dz under a live ragdoll (online: the room's limits cut a throw, a correction moved you - src/
   *  multiplayer/shove.js): every place it keeps for that body moves with it, so it lies where the game has the body.
   *  Not while swimming (the water's own run: the room follows that) -> moved or not */
  shift(h, dx, dz) {
    const S = h && h.rag; if (!S || !S.h || S.ph === SWIM || !(Number.isFinite(dx) && Number.isFinite(dz))) return false;
    S.p.x += dx; S.p.z += dz;
    if (Number.isFinite(S.fx)) { S.fx += dx; S.fz += dz; }
    if (S.ph === GETUP && Number.isFinite(S.p0x)) { S.p0x += dx; S.p0z += dz; S.p1x += dx; S.p1z += dz; }
    return true;
  },
  /** in the river right now (swimming for the bank or climbing out) */
  swimming: h => !!(h && h.rag && h.rag.ph === SWIM),
  wetAt, bankNear,
  /** debug: state of each live ragdoll */
  debug() {
    return slots.filter(S => S.h).map(S => ({ ph: ['', 'stagger', 'wrap', 'air', 'rest', 'getup', 'swim'][S.ph], x: +S.p.x.toFixed(2), y: +S.p.y.toFixed(2), z: +S.p.z.toFixed(2),
      gy: +gyAt(S.p.x, S.p.z).toFixed(2), v: +S.v.length().toFixed(2), w: +S.w.length().toFixed(2), s: +S.s.toFixed(1), t: +S.tt.toFixed(2) }));
  },
};
