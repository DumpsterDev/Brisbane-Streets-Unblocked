// The officers aboard the Water Police launches (src/ferry/police.js): each launch carries a helm and officers on deck
// (src/ferry/policemodel.js CREW_SPOTS), and every one of them is someone - their own aim, their own bursts, their
// own magazine, staggered when you ram them, over the side if you ram them hard enough.
//
// What they do (the car police's ladder, src/crime.js: hands only at 1-2 stars, the Glock from 3):
//   1-2 stars  on deck at the rail, watching you; the PA (src/ferry/police.js) does the talking
//   3+ stars   in range (WATER_SHOT.range) with a line on you: a warning shouted, then 2-round bursts through the
//              shared police gun, src/swat.js shootFrom (the same hit model, damage budget, tracer, muzzle flash,
//              impact and sound as the QPS on the street and SERT), each round's chance cut by the range (hitChance),
//              their own boat's speed and roll, your speed and the spray off the bow; a 15-round magazine and a
//              reload with the gun down; they hold fire when you stop (surrender) or someone else is in the line
//              (ctx.inLine: a ferry full of passengers, a kayak), and while they're thrown about after a ram
//   rammed     staggered (no fire for a moment); hard (WATER_SHOT.overboard m/s): one goes over the side and swims for
//              the bank (src/water/rig.js freestyle), the launch carries on without them
// Near you (RIG.near) the launches' officers are the game's own people (src/people.js Human in the QPS uniform look
// the street police wear, with their duty belt and Glock: src/swat_models.js qpsDutyKit), standing on deck, the arms
// in the asset's aim when the gun is up, the upper body turned onto you (as POLAIR's door gunner); further off the
// launch's instanced stand-ins - the same officers, same shots. Bodies through the shared rig budget
// (src/population.js 'waterpolice', PRIO.near), a whole launch's crew at a time, one body a step, released and
// disposed past the outer ring, when the launch goes, or when the budget wants them.
//
// The police jet skis (src/ferry/police.js, L.ski) carry one: the rider (SKI_SEAT) - the same street officer, astride
// as the player rides (src/water/rig.js jetski pose), shooting one-handed from 3 stars (the right arm out onto you, the
// other hand on the bars; it can't shoot back over its own shoulder), thrown off into the river by a hard ram.
//
//   const crew = createLaunchCrew(ctx)   ctx: { scene, player, population, phone, swat(), hurtPlayer, subtitle, water() }
//   crew.setup(L)                        a launch's logical officers (on spawn)
//   crew.update(dt, launches, T, wanted, cam)   T: the target ({ x, z, y, speed, kind }) or null
//   crew.rammed(L, speed) / release(L) / reset() / stats / count
import * as THREE from '../../vendor/three/three.module.js';
import { Human } from '../people.js';
import { A } from '../assets.js';
import { qpsDutyKit, gunToHand, holsterGun, findBone, rotateBoneWorld, PISTOL_MUZZLE } from '../swat_models.js';
import { WaterRig, newPose, freestyle, jetski as jetskiPose } from '../water/rig.js';
import { RIVER_Y } from '../water/query.js';
import { PRIO } from '../population.js';
import { CREW_SPOTS, SKI_SEAT } from './policemodel.js';
import { policeSay } from './policelines.js';   // (every line they say: one table)

export const WATER_SHOT = Object.freeze({
  range: 48,              // m: they open fire inside this (the street police: 34 m - out on the water there's nothing in the way)
  acc: 0.75,              // x the shared hit chance (src/swat.js hitChance; the QPS Glock on the street: 0.7)
  dmg: [5, 8], carDmg: [3, 6],
  burst: 2, gap: [1.3, 2.4], rof: 0.3, mag: 15, reload: 2.4, warn: 1.1,
  overboard: 6.5,         // m/s: a ram this hard puts an officer over the side
  skiOff: 3.5,            // m/s: ... and a jet ski's rider off it, every time
  skiAcc: 0.55,           // x: one-handed off a bucking jet ski (on top of the launch's own penalties)
  skiArc: 1.9,            // rad off the ski's bow the rider can swing the gun round to (not back over the shoulder)
});
// Every officer aboard a launch out on the job is a body, as every street officer out of a QPS car is (src/crime.js
// spawnOfficer: never handed to the GPU crowd, never a stand-in) - the same look, height, shadows, duty belt and Glock,
// the same idle (Human.update: its pose budget by distance) and the same two-handed stance (crime.js pistolStance, on
// the frames the mixer posed, as its poseOfficer does). crew: officers a launch carries; swimmers: overboard at once.
export const RIG = Object.freeze({
  pc: Object.freeze({ crew: 3, swimmers: 3 }),
  phone: Object.freeze({ crew: 2, swimmers: 1 }),
});
const hyp = Math.hypot;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// the street police's uniform look (src/crime.js OFFICER_LOOK: navy shirt, dark trousers, the cap)
const OFFICER_LOOK = () => ({ skin: pick([0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b]), hair: pick([0x2a1d14, 0x3b2616, 0x6b4a2b]), shirt: 0x1d2b4d, longSleeve: false,
  pants: 0x151b2c, shoes: 0x0e0e0e, hat: 0x1d2b4d, hairStyle: 'short', backpack: null, female: Math.random() < 0.35 });
// (what they shout: src/ferry/policelines.js groups officer_warn / officer_hold / officer_reload, officer_rammed, officer_overboard)

// the asset's clips, split: the legs of Idle (standing), the arms of Idle (gun down) and of Aim (gun up)
let CLIPS = null;
function clips() {
  if (CLIPS !== null) return CLIPS;
  const H = A.human?.clips;
  if (!H?.Idle || !H?.Aim) return (CLIPS = false);
  const UPPER = /^(spine|chest|neck|head|upperarm|forearm|hand|shoulder|clavicle)/i;
  const part = (clip, upper, name) => new THREE.AnimationClip(name, clip.duration, clip.tracks.filter(t => UPPER.test(t.name) === upper));
  return (CLIPS = { legs: part(H.Idle, false, 'LaunchLegs'), down: part(H.Idle, true, 'LaunchArmsDown'), aim: part(H.Aim, true, 'LaunchArmsAim') });
}

export function createLaunchCrew(ctx) {
  const { scene, player } = ctx;
  const R = ctx.phone ? RIG.phone : RIG.pc;
  const POP = ctx.population || null;
  const stats = { shots: 0, hits: 0, bursts: 0, reloads: 0, warnings: 0, holds: 0, held: 0, made: 0, disposed: 0, overboard: 0, staggers: 0, maxBodies: 0 };
  const swimmers = [];
  let bodies = 0, clock = 0, warnT = 0, holdT = 0, fireT = 0, paWarnT = 0, building = null;
  const real = [];

  // ---------------------------------------------------------------- the officers (logical: always; bodies near you)
  function setup(L) {
    L.officers = L.officers || [];
    L.officers.length = 0;
    const spots = L.ski ? [SKI_SEAT] : CREW_SPOTS, n = L.ski ? 1 : Math.min(R.crew, CREW_SPOTS.length);
    for (let i = 0; i < n; i++) {
      const s = spots[i];
      L.paWarned = false;
      L.officers.push({ i, spot: s, role: s.role, gone: false, aimW: 0, aimT: 0, cd: rnd(0.5, 1.5), burst: 0, mag: WATER_SHOT.mag, reloadT: 0, stagT: 0,
        warned: false, look: OFFICER_LOOK(), body: null, x: 0, y: 0, z: 0 });
    }
    L.real = false;
  }
  // ---------------------------------------------------------------- bodies
  function makeBody(o, prio) {
    if (POP && !POP.allow('waterpolice', prio)) { stats.held++; return null; }
    // (exactly a street officer's body: src/crime.js spawnOfficer - the look, the height, shadows on, the duty kit)
    const h = new Human(o.look, o.height || (o.height = rnd(0.98, 1.05)), true);
    const kit = qpsDutyKit(h);
    // (no street stance to hand - tests without src/crime.js: the asset's aim clip over the idle instead)
    const C = ctx.crime?.()?.pistolStance ? null : clips(), mx = h.glb?.mixer;
    let acts = null;
    if (C && mx) { acts = { legs: mx.clipAction(C.legs), down: mx.clipAction(C.down), aim: mx.clipAction(C.aim) }; for (const k in acts) acts[k].play(); acts.aim.setEffectiveWeight(0); acts.legs.time = Math.random() * 2; }
    scene.add(h.root);
    bodies++; stats.made++; stats.maxBodies = Math.max(stats.maxBodies, bodies);
    const rig = h.glb?.root;
    return { h, kit, acts, gunIn: false, spine: rig ? findBone(rig, 'spine') : null, chest: rig ? findBone(rig, 'chest') : null, err: Math.PI, rig: null, P: null };
  }
  function freeBody(b) { if (!b) return; b.rig?.release(); b.h.dispose(); bodies--; stats.disposed++; }
  /** a launch's officers' bodies go (it's left the chase) -> true */
  function release(L) {
    for (const o of L.officers || []) if (o.body) { freeBody(o.body); o.body = null; }
    L.real = false;
    const i = real.indexOf(L); if (i >= 0) real.splice(i, 1);
    if (building === L) building = null;
    return true;
  }
  // (counted by the shared budget; like the street officers they're on a job: the budget doesn't take them back)
  POP?.register?.('waterpolice', { count: () => bodies });

  // ---------------------------------------------------------------- per step
  const _w = new THREE.Vector3(), _T = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), MZ = new THREE.Vector3();
  function update(dt, launches, T, wanted, cam) {
    clock += dt; warnT -= dt; holdT -= dt; fireT -= dt; paWarnT -= dt;
    const cx = cam ? cam.position.x : player.x, cz = cam ? cam.position.z : player.z;
    // every officer of every launch out is a body (one made a step: spread out); a launch that's gone lets them go
    for (let i = real.length - 1; i >= 0; i--) if (!real[i].on) release(real[i]);
    let made = false;
    for (const L of launches) {
      if (!L.on || !L.officers) continue;
      let all = true;
      for (const o of L.officers) if (!o.gone && !o.body) { all = false; if (!made) { o.body = makeBody(o, PRIO.mission); made = true; } }
      if (all && !L.real) { L.real = true; real.push(L); }
    }
    void cx; void cz;
    for (const L of launches) if (L.on && L.officers) crewStep(L, dt, T, wanted);
    updateSwimmers(dt);
  }
  const aboard = L => { let n = 0; for (const o of L.officers) if (!o.gone) n++; return n; };
  // where an officer stands in the world (o.x, o.y, o.z: the feet) and how they face
  function place(L, o) {
    const s = o.spot, c = Math.cos(L.h), sn = Math.sin(L.h);
    o.x = L.x + s.x * c + s.z * sn; o.z = L.z - s.x * sn + s.z * c; o.y = (L.y ?? RIVER_Y) + s.y;
  }
  function crewStep(L, dt, T, wanted) {
    const guns = wanted >= 3, tSpeed = T ? T.speed : 0;
    // they hold fire when you've given up - stopped dead, no throttle, for T.hold s (src/ferry/police.js SURRENDER: 8 s,
    // 3 when you're badly hurt); slowing down, drifting, idling at a bank is no surrender: they keep firing
    void tSpeed;
    const surrendered = !!T && (T.still || 0) > (T.hold ?? 8);
    for (const o of L.officers) {
      if (o.gone) continue;
      place(L, o);
      o.stagT = Math.max(0, o.stagT - dt);
      const d = T ? hyp(T.x - o.x, T.z - o.z) : 1e9;
      // the gun: up when it's a shooting matter and you're in range (helm: hands on the wheel)
      const shooter = (o.role === 'gun' || o.role === 'rider') && guns && !!T && player.hp > 0;
      // (the rider: only round to the side - not back over the shoulder - and not with both hands on the bars in a ram)
      const arc = o.role !== 'rider' || !T || (Math.abs(wrapA(Math.atan2(T.x - o.x, T.z - o.z) - L.h)) < WATER_SHOT.skiArc && !(L.ramT > 0));
      const wantAim = shooter && arc && d < WATER_SHOT.range * 1.25 && o.reloadT <= 0 && o.stagT <= 0;
      o.aimW += ((wantAim ? 1 : 0) - o.aimW) * Math.min(1, dt * 4);
      if (o.reloadT > 0) { o.reloadT -= dt; if (o.reloadT <= 0) o.mag = WATER_SHOT.mag; }
      if (shooter && wantAim && d < WATER_SHOT.range && o.aimW > 0.85) {
        if (!o.warned) {
          o.warned = true; o.aimT = clock + WATER_SHOT.warn; stats.warnings++;
          // the launch's last warning over the PA (once a chase), an officer's shout
          if (!L.paWarned) { L.paWarned = true; if (paWarnT <= 0) { paWarnT = 20; policeSay(ctx, 'pa_warning', { secs: 2.6 }); } }
          else if (warnT <= 0) { warnT = 3; policeSay(ctx, 'officer_warn', { secs: 2 }); }
        }
        if (surrendered) { if (holdT <= 0) { holdT = 6; stats.holds++; policeSay(ctx, 'officer_hold', { secs: 2.2 }); } }
        else if (clock >= o.aimT && (o.cd -= dt) <= 0 && (!o.body || o.body.err < (o.role === 'rider' ? 0.35 : 0.25) || (!o.body.acts && o.role !== 'rider'))) {
          if (ctx.inLine?.(o.x, o.z, T.x, T.z)) { o.cd = 0.5; stats.holds++; }          // (someone else in the line of fire)
          else fire(L, o, T, d);
        }
      } else if (!shooter) o.warned = false;
      if (o.body) poseBody(L, o, T, dt);
    }
  }
  // one round from this officer (through the shared police gun)
  function fire(L, o, T, d) {
    if (!o.burst) { o.burst = WATER_SHOT.burst; stats.bursts++; if (fireT <= 0) { fireT = 9; policeSay(ctx, 'officer_fire', { secs: 1.6 }); } }
    // the muzzle: the real Glock's, or the stand-in's hands
    if (o.body?.gunIn) { o.body.kit.gun.updateWorldMatrix(true, false); o.body.kit.gun.localToWorld(MZ.copy(PISTOL_MUZZLE)); }
    else { const dx = T.x - o.x, dz = T.z - o.z, l = hyp(dx, dz) || 1; MZ.set(o.x + dx / l * 0.6, o.y + 1.42, o.z + dz / l * 0.6); }
    // the chance: their boat's way and roll, yours, the spray (x the shared range model)
    const boat = 1 - Math.min(0.4, Math.abs(L.v) / 70) - Math.min(0.2, Math.abs(L.r) * 0.3);
    const you = 1 - Math.min(0.5, T.speed / 60), spray = L.v > 14 ? 0.85 : 1;
    const flat = L.v > 25 || T.speed > 25 ? 0.75 : 1;     // (at 90+ km/h, slamming over the chop: hardly aimed fire)
    const acc = WATER_SHOT.acc * boat * you * spray * flat * (o.role === 'rider' ? WATER_SHOT.skiAcc : 1);
    const sw = ctx.swat?.();
    let hit;
    if (sw?.shootFrom) hit = sw.shootFrom(MZ.x, MZ.y, MZ.z, { acc, dmg: WATER_SHOT.dmg, carDmg: WATER_SHOT.carDmg });
    else {   // (no SERT module: tests) the same shape of chance, straight to your health
      const p = 0.5 * Math.max(0.18, 1 - Math.max(0, d - 8) / 55) * acc;
      hit = Math.random() < p;
      if (hit) ctx.hurtPlayer?.(rnd(WATER_SHOT.dmg[0], WATER_SHOT.dmg[1]), MZ.x, MZ.z, undefined, 'police');
    }
    stats.shots++; if (hit) stats.hits++;
    if (o.role === 'rider') { stats.skiShots = (stats.skiShots || 0) + 1; if (hit) stats.skiHits = (stats.skiHits || 0) + 1; }
    if (o.body) o.body.kick = 1;
    o.mag--; o.burst--;
    if (o.mag <= 0) { o.reloadT = WATER_SHOT.reload; o.burst = 0; stats.reloads++; o.cd = WATER_SHOT.reload + 0.3; if (warnT <= 0 && L.dPlayer < 60) { warnT = 2; policeSay(ctx, 'officer_reload', { secs: 1.4 }); } }
    else o.cd = o.burst > 0 ? WATER_SHOT.rof : rnd(WATER_SHOT.gap[0], WATER_SHOT.gap[1]);
  }
  // the body: standing at the spot, the boat's pitch and roll, arms down or the Glock up, the upper body onto you
  // the rider: astride (the river jet skiers' and the player's own pose, src/water/rig.js), leaning into the turns; the
  // Glock in the right hand, that arm straight out onto you (one-handed), the left on the bars
  const _bd = new THREE.Vector3(), _sm = new THREE.Matrix4(), _sp = new THREE.Vector3(), _sq = new THREE.Quaternion(), _se = new THREE.Euler(), _s1 = new THREE.Vector3(1, 1, 1);
  function poseRider(L, o, T, dt) {
    const b = o.body, h = b.h, sc = h.body.scale.y || 1;
    h.root.visible = true;
    b.face = L.h;
    h.setPos(o.x, o.y - 0.95 * sc, o.z, L.h);
    if (o.aimW > 0.4 && !b.gunIn && b.kit) { gunToHand(b.kit); b.gunIn = true; }
    else if (o.aimW < 0.15 && b.gunIn && b.kit) { holsterGun(b.kit); b.gunIn = false; }
    b.kick = (b.kick || 0) * Math.exp(-dt * 14);
    h.update(dt, 0, 'sit');
    if (!b.rig) { b.rig = new WaterRig(h); b.P = newPose(); }
    b.err = Math.PI;
    if (!b.rig.ok) return;
    const P = b.P, steer = clamp(L.r / 1.5, -1, 1);
    jetskiPose(P, steer, clamp(L.v / 25, 0, 1));
    const stag = o.stagT > 0 ? Math.sin(clock * 18) * 0.15 * Math.min(1, o.stagT * 2) : 0;
    P.roll += stag;
    // the left hand on its grip on the bars; the right on its grip too unless the Glock's up in it (src/water/rig.js IK)
    h.body.rotation.set(L.pitch || 0, 0, (L.roll || 0) * 0.8);
    _sm.compose(_sp.set(L.x, L.y ?? RIVER_Y, L.z), _sq.setFromEuler(_se.set(L.pitch || 0, L.h, L.roll || 0, 'YXZ')), _s1);
    P.arm[0].hand = (b.gL || (b.gL = new THREE.Vector3())).set(0.36, 0.92, 0.3).applyMatrix4(_sm);
    P.arm[1].hand = o.aimW > 0.05 && T ? null : (b.gR || (b.gR = new THREE.Vector3())).set(-0.36, 0.92, 0.3).applyMatrix4(_sm);
    if (T && o.aimW > 0.05) {
      // you in the body's frame (+x its left, +y up, +z ahead): the right arm (arm[1]) straight along it
      const ty = (T.y ?? RIVER_Y) + 1.0, sh = o.y + 0.55;
      const dx = T.x - o.x, dy = ty - sh, dz = T.z - o.z, c = Math.cos(L.h), s = Math.sin(L.h);
      _bd.set(dx * c - dz * s, dy, dx * s + dz * c).normalize();
      const k = Math.min(1, o.aimW), A = P.arm[1];
      // (the kick: the wrist up a touch)
      A.up.lerp(_bd, k); A.lo.lerp(_bd, k); A.lo.y += 0.25 * b.kick;
      A.pole.set(0, -1, 0);
      P.yaw += clamp(Math.atan2(_bd.x, _bd.z), -0.6, 0.6) * 0.45 * k;     // (the shoulders turned a little into it)
    }
    b.rig.pose(P);
    if (b.gunIn && T && b.kit) {
      b.kit.gun.updateWorldMatrix(true, false);
      _a.set(0, 0, 1).transformDirection(b.kit.gun.matrixWorld);
      b.kit.gun.localToWorld(_w.copy(PISTOL_MUZZLE));
      _b.set(T.x, (T.y ?? RIVER_Y) + 1.0, T.z).sub(_w).normalize();
      b.err = Math.acos(Math.max(-1, Math.min(1, _a.dot(_b))));
    }
  }
  function poseBody(L, o, T, dt) {
    if (o.role === 'rider') return poseRider(L, o, T, dt);
    const b = o.body, h = b.h;
    h.root.visible = true;
    // facing: the way the boat goes; with the gun up, turned on the deck to face you (as a man at a rail does)
    const boatF = L.h + o.spot.f;
    if (b.face === undefined) b.face = boatF;
    const want = o.aimW > 0.3 && T ? Math.atan2(T.x - o.x, T.z - o.z) : boatF;
    b.face += wrapA(want - b.face) * Math.min(1, dt * 4);
    h.setPos(o.x, o.y, o.z, b.face);
    // the Glock: in the hand while it's up, back in the holster when it's down
    if (o.aimW > 0.4 && !b.gunIn && b.kit) { gunToHand(b.kit); b.gunIn = true; }
    else if (o.aimW < 0.15 && b.gunIn && b.kit) { holsterGun(b.kit); b.gunIn = false; }
    const stance = ctx.crime?.()?.pistolStance;
    b.kick = (b.kick || 0) * Math.exp(-dt * 14);
    const stag = o.stagT > 0 ? Math.sin(clock * 18) * 0.12 * Math.min(1, o.stagT * 2) : 0;
    const ty = T ? (T.y ?? RIVER_Y) + 1.0 : 0;
    if (!b.acts) {
      // the street officer's own: the idle clip on the Human's pose budget, then (on the frames it posed) the two-handed
      // stance onto you - src/crime.js updateOfficers / poseOfficer
      h.update(dt, 0, 'walk');
      h.body.rotation.set((L.pitch || 0) + stag, 0, (L.roll || 0) * 0.8 + stag * 0.7);
      b.err = Math.PI;
      if (stance && b.gunIn && T && o.aimW > 0.3 && h.acc === 0) {
        b.so ||= { h, kit: b.kit, heading: 0, g: null };
        b.so.heading = b.face;
        stance(b.so, T.x, ty, T.z, Math.min(1, o.aimW), b.kick);
      }
      if (b.gunIn && T && b.kit) {
        b.kit.gun.updateWorldMatrix(true, false);
        _a.set(0, 0, 1).transformDirection(b.kit.gun.matrixWorld);
        b.kit.gun.localToWorld(_w.copy(PISTOL_MUZZLE));
        _b.set(T.x, ty, T.z).sub(_w).normalize();
        b.err = Math.acos(Math.max(-1, Math.min(1, _a.dot(_b))));
      }
      return;
    }
    // (tests: no street stance - the asset's aim clip, the upper body turned onto you as POLAIR's door gunner)
    h.body.rotation.set((L.pitch || 0) + stag, 0, (L.roll || 0) * 0.8 + stag * 0.7);
    b.acts.aim.setEffectiveWeight(o.aimW); b.acts.down.setEffectiveWeight(1 - o.aimW);
    h.glb.mixer.update(dt);
    b.err = Math.PI;
    if (o.aimW < 0.3 || !T || !b.kit || !b.spine || !b.chest) return;
    h.root.updateMatrixWorld(true);
    _T.set(T.x, ty, T.z);
    for (let pass = 0; pass < 2; pass++) {
      _a.set(0, 0, 1).transformDirection(b.kit.gun.matrixWorld);
      b.kit.gun.localToWorld(_w.copy(PISTOL_MUZZLE));
      _b.copy(_T).sub(_w).normalize();
      _q.setFromUnitVectors(_a, _b);
      const ang = 2 * Math.acos(Math.min(1, Math.abs(_q.w))), lim = Math.min(1, 1.3 / Math.max(1e-6, ang)) * o.aimW;
      if (pass === 1) b.err = ang;
      _q2.identity().slerp(_q, (pass === 0 ? 0.5 : 1) * lim);
      if (pass === 0) { rotateBoneWorld(b.spine, _q2); b.spine.updateMatrixWorld(true); }
      rotateBoneWorld(b.chest, _q2); b.chest.updateMatrixWorld(true);
    }
    if (b.kick > 0.01) { _a.set(1, 0, 0).transformDirection(b.kit.gun.matrixWorld); rotateBoneWorld(b.chest, _q.setFromAxisAngle(_a, -0.12 * b.kick)); b.chest.updateMatrixWorld(true); }
  }

  // ---------------------------------------------------------------- rammed
  function rammed(L, speed) {
    if (!L.officers) return;
    for (const o of L.officers) if (!o.gone) { o.stagT = Math.max(o.stagT, 0.5 + speed * 0.12); o.aimT = Math.max(o.aimT, clock + 0.8); }
    stats.staggers++;
    if (speed > 3 && warnT <= 0) { warnT = 2; policeSay(ctx, 'officer_rammed', { secs: 1.6 }); }
    if (L.ski ? speed < WATER_SHOT.skiOff : (speed < WATER_SHOT.overboard || Math.random() > Math.min(0.8, 0.35 + (speed - WATER_SHOT.overboard) / 10))) return;   // (hard: maybe one goes in; off a ski, always)
    const o = L.officers.find(q => !q.gone && (q.role === 'gun' || q.role === 'rider'));
    if (!o) return;
    o.gone = true; stats.overboard++;
    place(L, o);
    let b = o.body; o.body = null;
    if (b) { if (b.gunIn && b.kit) { holsterGun(b.kit); b.gunIn = false; } }
    else if (swimmers.length < R.swimmers) b = makeBody(o, PRIO.near);
    if (!b) return;
    // off the deck, out to the side, into the river
    const sd = Math.random() < 0.5 ? 1 : -1, c = Math.cos(L.h), s = Math.sin(L.h);
    const x = o.x + sd * c * 2.4, z = o.z - sd * s * 2.4;
    b.rig?.release(); b.rig = new WaterRig(b.h); b.P = newPose();
    b.acts?.aim.stop(); b.acts?.down.stop(); b.acts?.legs.stop();
    const e = ctx.water?.()?.Q?.nearestExit(x, z, 260);
    swimmers.push({ b, x, z, t: 0, stroke: 0, to: e ? { x: e.x, z: e.z } : null });
    ctx.splash?.(x, RIVER_Y, z, 4);
    policeSay(ctx, L.ski ? 'officer_ski_off' : 'officer_overboard', { secs: 2 });
    if (L.ski) L.riderless = true;
  }
  function updateSwimmers(dt) {
    const Q = ctx.water?.()?.Q;
    for (let i = swimmers.length - 1; i >= 0; i--) {
      const p = swimmers[i], h = p.b.h;
      p.t += dt;
      let hx = 0, hz = 1;
      if (p.to) { const dx = p.to.x - p.x, dz = p.to.z - p.z, d = hyp(dx, dz); if (d > 0.5) { hx = dx / d; hz = dz / d; } }
      const nx = p.x + hx * 1.3 * dt, nz = p.z + hz * 1.3 * dt;
      if (!Q || Q.kindAt(nx, nz) === 'river') { p.x = nx; p.z = nz; }
      p.stroke += dt * 1.05;
      h.root.visible = true;   // (main.js cullPeople hides it again when it's off screen)
      h.setPos(p.x, RIVER_Y - 1.05 + Math.sin(p.t * 2.2) * 0.04, p.z, Math.atan2(hx, hz)); h.body.rotation.set(0, 0, 0);
      h.update(dt, 0, 'walk');
      if (p.b.rig?.ok) { freestyle(p.b.P, p.stroke, 1); p.b.rig.pose(p.b.P); }
      // (out at the bank, or a while gone and you're well away: they're picked up)
      if (!p.to || hyp(p.x - p.to.x, p.z - p.to.z) < 1.5 || p.t > 60 || (p.t > 15 && hyp(p.x - player.x, p.z - player.z) > 120)) { freeBody(p.b); swimmers.splice(i, 1); }
    }
  }
  function reset() {
    for (let i = real.length - 1; i >= 0; i--) release(real[i]);
    building = null;
    for (const p of swimmers) freeBody(p.b);
    swimmers.length = 0;
  }
  return { RIG: R, stats, real, swimmers, setup, update, rammed, release, reset, get count() { return bodies; } };
}
