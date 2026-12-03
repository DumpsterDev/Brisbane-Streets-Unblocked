// The people on the river craft (src/river/*): the same people as walk the city (src/people.js Human: the MakeHuman
// CC0 photo-textured bodies, dressed by src/clothes.js from a crowd look) - every craft's crew has its looks from the
// moment it's made; far off they are the instanced stand-ins in those looks' colours (src/river/models.js: the shirt
// and the skin the GPU crowd would give the same person), and near you the game's own bodies sit in the seats
// (src/river/seats.js), posed for the job with the water's procedural rig (src/water/rig.js WaterRig):
//   kayak   seated, the paddle's roll and sweep (the same phase as the instanced paddle), the torso's twist
//   sup     standing, the long stroke on the left, leaning into it
//   row     facing the stern: the slide (knees up at the catch, flat at the finish), the layback, the arms drawn in -
//           all eight on the cox's stroke (one phase for the boat)
//   cox     low in the stern, calling it (src/river/index.js: their calls near you)
//   tiller  on the stern thwart, a hand on the outboard's tiller
//   fish    the mate: the cast back over the shoulder and out, then reeling in (the instanced rod: the same angle)
//   helm    standing at the wheel (the game's own idle: breathing, weight shifts)
//   sit     a passenger on a bench
//   jetski  astride, leaning into the turns (the player's own jet ski pose)
//   tube    lying on it, holding on
// They look at what's going on (c.attn: a ferry going past close, you nearby: the head turns to it; paddlers stop and
// watch). Knocked in (src/river/traffic.js 'overboard': you rammed them) they swim for the nearest place to climb out
// (src/water/query.js nearestExit), climb out and walk off - the bodies they had aboard, or new ones made for it.
//
// With the GPU crowd on (src/crowd: Human.crowdOn - the game as played, phones and PCs): EVERYONE aboard every craft
// within RIG.peopleR is one of the city's people from the start - new Human(look, .., { crowd: true }), exactly as the
// walkers are made - handed to the crowd (main.js crowd.source('river', crew.people)): far off and mid-distance the
// crowd's own far / mid meshes draw them (the baked Sit clip in the seats, Ride astride a jet ski, Idle standing at a
// helm, on a deck, on a board), and inside ~40 m the crowd gives them their rig back (from its pool, within the rig
// budget) and they're posed for the job as below - the same person all the way in. The instanced stand-ins are never
// drawn then (models.js: every person vertex hidden). Swimmers stay on their rigs (important). Made RIG.perFrame a
// frame, nearest craft first, at most RIG.people at once; let go (Human.dispose) past peopleR * 1.15 or when the craft goes.
//
// Without the crowd (tests, ?crowd=0): at most RIG.pc / RIG.phone bodies on the craft at once (whole crews: a craft is all real or all stand-ins;
// the eight's nine only on a PC, only when it is the nearest, nothing else near), built one per frame, each asked of
// the shared rig budget (src/population.js: 'river', PRIO.ambient; swimmers PRIO.near) and let go (Human.dispose)
// the moment the craft is past the outer ring, goes, or the budget wants it. No shadows (the blob off: on water).
//
//   const crew = createCrew(ctx)   ctx: { scene, player, W, population, phone, water(), splash(), hour() }
//   crew.onSpawn(c) / onRemove(c)  (src/river/traffic.js hooks)
//   crew.update(fdt, list, cam)    once a displayed frame: who's real, their poses; the swimmers
//   crew.overboard(c)              everyone aboard into the water
//   crew.count / stats / swimmers / reset()
import { Human, randomLook, crowdCtx, SIT } from '../people.js';
import { crowdLookParams } from '../clothes.js';
import { crowdLook } from '../crowdlook.js';
import { WaterRig, newPose, freestyle, jetski as jetskiPose } from '../water/rig.js';
import { RIVER_Y } from '../water/query.js';
import { PRIO } from '../population.js';
import { seatsOf } from './seats.js';
import * as THREE from '../../vendor/three/three.module.js';

// ---------------------------------------------------------------------------------------------- the hands on the gear
// Where each hand grips what it holds, in the craft's frame, this frame: the paddle / oar / rod placed by the stroke
// exactly as the instanced draw places it (src/river/models.js VS_ANIM: the same rotations about the same pivots, from
// the same phase and amount), so the rig's two-bone IK (src/water/rig.js P.arm[i].hand) puts the hands on the shaft the
// instanced paddle draws. -> true when the pose holds something (out: [left hand, right hand] in the craft's frame)
const _gm = new THREE.Matrix3(), _gr = new THREE.Matrix3();
const rotY = (m, a) => { const c = Math.cos(a), s = Math.sin(a); return m.set(c, 0, s, 0, 1, 0, -s, 0, c); };
const rotZ = (m, a) => { const c = Math.cos(a), s = Math.sin(a); return m.set(c, -s, 0, s, c, 0, 0, 0, 1); };
const rotX = (m, a) => { const c = Math.cos(a), s = Math.sin(a); return m.set(1, 0, 0, 0, c, -s, 0, s, c); };
function about(out, x, y, z, R, p) { out.set(x - p[0], y - p[1], z - p[2]).applyMatrix3(R); out.x += p[0]; out.y += p[1]; out.z += p[2]; return out; }
export function gearGrips(c, s, L, Rh) {
  const ph = c.phase || 0, amp = c.amp || 0, sn = Math.sin(ph), cs = Math.cos(ph);
  switch (s.pose) {
    case 'kayak': {                                   // the shaft across, hands a little wider than the shoulders
      const p = s.pivot;
      rotY(_gm, cs * 0.38 * amp).multiply(rotZ(_gr, sn * 0.55 * amp));
      about(L, 0.31, p[1], p[2], _gm, p); about(Rh, -0.31, p[1], p[2], _gm, p);
      return true;
    }
    case 'sup': {                                     // the top hand (left) on the T-grip, the right down the shaft
      const p = s.pivot;
      rotX(_gm, -sn * 0.62 * amp);
      about(L, 0.2, 1.4, 0.22, _gm, p); about(Rh, 0.236, 1.0, 0.271, _gm, p);
      return true;
    }
    case 'row': {                                     // sweep: both hands on the handle, the inside one at its end
      const sd = s.side, p = s.pivot, z = s.z;
      rotY(_gm, sd * sn * 0.52 * amp).multiply(rotZ(_gr, sd * (0.05 + 0.09 * cs) * amp));
      const ax = -sd * 0.32, ay = 0.37, az = z - 0.55, bx = sd * 3.55, by = -0.04, bz = z - 0.05;
      const at = t => [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t];
      const end = at(0.025), mid = at(0.085);
      // (facing the stern: the body's left is the craft's right (-x); the inside hand - the end of the handle - is the
      //  one on the side away from the oar)
      const inL = sd > 0;                             // (oar out to +x: the inside hand is the craft -x one = the body's left)
      about(inL ? L : Rh, end[0], end[1], end[2], _gm, p); about(inL ? Rh : L, mid[0], mid[1], mid[2], _gm, p);
      return true;
    }
    case 'fish': {                                    // the rod's butt in the right hand, the left up the blank
      const p = s.pivot;
      rotX(_gm, -(c.rod || 0));
      about(Rh, p[0] - 1.4 * 0.04, p[1] + 1.55 * 0.04, p[2] + 2.35 * 0.04, _gm, p);
      about(L, p[0] - 1.4 * 0.09, p[1] + 1.55 * 0.09, p[2] + 2.35 * 0.09, _gm, p);
      return true;
    }
    case 'jetski':                                    // the grips on the bars (src/water/jetski.js makeJetskiMesh)
      L.set(0.36, 0.92, 0.3); Rh.set(-0.36, 0.92, 0.3);
      return true;
    case 'tube':                                      // the handles on the tube's front rim
      L.set(0.3, 0.44, 0.48); Rh.set(-0.3, 0.44, 0.48);
      return true;
  }
  return false;
}

// max / eight / nearIn / nearOut: without the crowd (rigs only); people / peopleR / perFrame: with it (see above)
export const RIG = Object.freeze({
  pc: Object.freeze({ max: 6, eight: 9, nearIn: 45, nearOut: 58, swimmers: 4, people: 160, peopleR: 320, perFrame: 6 }),
  phone: Object.freeze({ max: 2, eight: 0, nearIn: 32, nearOut: 42, swimmers: 2, people: 72, peopleR: 200, perFrame: 3 }),
});
const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, k) => a + (b - a) * k;
const HIP = 0.95;                                  // the rig's hips over its root (src/water/rig.js newPose hipY)
// rowing club colours (a crew in one kit)
const CLUB = [0x1d3f8f, 0xb3161e, 0x0f6b3a, 0xf2b705, 0x5b1f6b, 0x111111, 0x2a8fd0, 0xe8e8e8];
const pick = (a, r = Math.random) => a[Math.floor(r() * a.length)];

// ---------------------------------------------------------------------------------------------- the poses
// (the body frame: +y up the spine, +z the way the chest faces, +x the body's left; src/water/rig.js)
const set = (v, x, y, z) => v.set(x, y, z);
function trunk(P, tilt) {
  P.tilt = tilt; P.roll = 0; P.yaw = 0; P.hipY = HIP;
  set(P.spine, 0, 0, 0); set(P.chest, 0, 0, 0); set(P.neck, 0, 0, 0); set(P.head, 0, 0, 0);
}
function legsOut(P, k = 0) {                       // sitting with the legs out in front (a kayak, a shell: k knees up)
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, L = P.leg[i];
    set(L.up, sx * 0.12, -0.15 + 0.85 * k, 1 - 0.3 * k);
    set(L.lo, sx * 0.05, -0.12 - 0.95 * k, 1 - 0.55 * k);
    set(L.pole, 0, 1, 0); L.toe = 0.35;
  }
}
function legsBench(P) {                            // on a bench: thighs forward, shins down
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, L = P.leg[i];
    set(L.up, sx * 0.14, -0.08, 1); set(L.lo, sx * 0.06, -1, 0.12); set(L.pole, 0, 0, 1); L.toe = 0.1;
  }
}
function look(P, yaw) { P.head.y = yaw; P.neck.y = yaw * 0.4; }
export const POSES = {
  kayak(P, c, s) {
    const ph = c.phase, amp = c.amp, sn = Math.sin(ph), cs = Math.cos(ph);
    trunk(P, 0.06); P.yaw = cs * 0.22 * amp; legsOut(P, 0.12);
    const roll = sn * 0.55 * amp, sweep = cs * 0.38 * amp;
    for (let i = 0; i < 2; i++) {
      const sx = i ? -1 : 1, A = P.arm[i], dy = sx * Math.sin(roll) * 0.6, dz = -sx * Math.sin(sweep) * 0.6;
      set(A.up, sx * 0.35, -0.55 + dy, 0.55 + dz); set(A.lo, -sx * 0.12, 0.2 + dy, 1 + dz); set(A.pole, sx * 0.6, -0.4, -0.6);
    }
  },
  sup(P, c) {
    const sn = Math.sin(c.phase), amp = c.amp, k = sn * amp;
    trunk(P, 0.2 + 0.16 * Math.max(0, k));
    P.yaw = 0.45 + 0.1 * k;                         // (turned to the paddle's side - the left - so the low hand reaches it)
    for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, L = P.leg[i]; set(L.up, sx * 0.1, -1, 0.06); set(L.lo, sx * 0.07, -1, -0.08); set(L.pole, 0, 0, 1); L.toe = 0; }
    // the top hand (left) high on the grip, the right crossing low to the shaft on the left
    set(P.arm[0].up, 0.3, -0.05 - 0.2 * k, 0.9 - 0.4 * k); set(P.arm[0].lo, -0.15, 0.7 - 0.3 * k, 0.75); set(P.arm[0].pole, 0.6, -0.3, -0.6);
    set(P.arm[1].up, 0.42, -0.8 + 0.1 * k, 0.45 - 0.5 * k); set(P.arm[1].lo, 0.55, -0.35, 0.55 - 0.6 * k); set(P.arm[1].pole, -0.5, -0.3, -0.6);
  },
  row(P, c, s) {
    const sn = Math.sin(c.phase), amp = c.amp;
    const k = clamp((1 - sn) / 2 * amp + (1 - amp) * 0.4, 0, 1);   // 1 the catch (forward, knees up) .. 0 the finish
    trunk(P, -0.3 * sn * amp + 0.08); legsOut(P, k);
    for (let i = 0; i < 2; i++) {
      const sx = i ? -1 : 1, A = P.arm[i];
      set(A.up, sx * mix(0.35, 0.18, k), mix(-0.9, -0.3, k), mix(-0.25, 1, k)); set(A.lo, sx * mix(-0.15, 0.04, k), mix(0.25, -0.15, k), 1);
      set(A.pole, sx * 0.6, -0.3, -0.6);
    }
  },
  cox(P, c, s, t) {
    trunk(P, 0.04 + Math.sin(t * 2.2) * 0.03); legsOut(P, 0.3);
    for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, A = P.arm[i]; set(A.up, sx * 0.45, -0.8, 0.25); set(A.lo, sx * 0.3, -0.35, 0.8); set(A.pole, sx * 0.5, 0, -1); }
  },
  tiller(P, c, s, t) {
    trunk(P, 0.1); legsBench(P);
    set(P.arm[0].up, 0.55, -0.8, -0.15); set(P.arm[0].lo, 0.3, -0.45, 0.35); set(P.arm[0].pole, 0.5, 0, -1);
    set(P.arm[1].up, -0.2, -0.85, 0.4); set(P.arm[1].lo, 0.1, -0.45, 1); set(P.arm[1].pole, -0.5, 0, -1);
  },
  fish(P, c, s, t) {
    const r = c.rod;                                // (the instanced rod's pitch: back over the shoulder +, out -)
    trunk(P, 0.12 - r * 0.12); legsBench(P);
    P.yaw = -0.45;                                  // (turned to the rod, over the right side)
    for (let i = 0; i < 2; i++) {
      const sx = i ? -1 : 1, A = P.arm[i], reel = i && c.fishing ? Math.sin(t * 6) * 0.15 : 0;
      set(A.up, sx * 0.25 + 0.15, -0.55 + r * 0.7, 0.75 - r * 0.25); set(A.lo, -sx * 0.1 + 0.1, 0.1 + r * 0.9 + reel, 0.85 + reel); set(A.pole, sx * 0.6, -0.3, -0.6);
    }
  },
  sit(P, c, s, t) {
    trunk(P, -0.04); legsBench(P);
    for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, A = P.arm[i]; set(A.up, sx * 0.22, -0.92, 0.22); set(A.lo, sx * 0.05, -0.35, 1); set(A.pole, sx * 0.5, 0, -1); }
  },
  jetski(P, c) { jetskiPose(P, clamp(c.steer, -1, 1), clamp(c.v / 14, 0, 1)); },
  tube(P, c, s, t) {
    trunk(P, 1.38); P.roll = Math.sin(t * 1.3) * 0.06;
    set(P.head, -0.7, 0, 0);
    for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, A = P.arm[i]; set(A.up, sx * 0.45, 0.65, 0.35); set(A.lo, sx * 0.25, 0.9, 0.1); set(A.pole, sx * 0.4, 0, -1); }
    for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, L = P.leg[i]; set(L.up, sx * 0.12, -1, 0.05); set(L.lo, sx * 0.1, -1, -0.15); set(L.pole, 0, 0, 1); L.toe = 0.8; }
  },
};

export function createCrew(ctx) {
  const { scene, player } = ctx;
  const R = ctx.phone ? RIG.phone : RIG.pc;
  const POP = ctx.population || null;
  const stats = { made: 0, disposed: 0, held: 0, crewed: 0, maxBodies: 0, swims: 0, climbs: 0, transferred: 0 };
  const real = [];                        // craft with their crew's bodies aboard
  const swimmers = [];
  const people = [];                      // every body of ours (aboard, swimming): the crowd's source (main.js)
  let bodies = 0, clock = 0;
  const crowdOn = () => !!Human.crowdOn;
  let gripCheck = !!ctx.gripCheck;   // (measure the hands on the gear: stats.gripMax - tests, tools/river/gear_shots.mjs)

  // ---------------------------------------------------------------- looks: the crew's, from the moment a craft is made
  const _g = {};
  function colsOf(lk) { const p = crowdLookParams(lk, _g); return [p.colours[1], p.colours[0]]; }
  function onSpawn(c) {
    const n = Math.max(1, c.crew), hour = ctx.hour ? ctx.hour() : 12;
    c.looks = c.looks || [];
    c.looks.length = 0;
    // (out on the water: the South Bank / beach mix - shorts, tees, hats - the same generator as everyone in the city)
    // (online, c.lookR: the room's schedule's craft - the stream of (the room's seed, the craft), at a fixed hour: the same
    //  people aboard on every screen - src/river/traffic.js schedStep)
    const R = c.lookR || null;
    for (let i = 0; i < Math.min(n, 2); i++) c.looks.push(R ? crowdLook({ hour: 12.5, beach: true, southBank: true, mix: false }, R) : randomLook({ ...crowdCtx(c.x, c.z, hour), beach: true, southBank: true, mix: false }));   // (mix: false - their river lines are the locals' voices)
    const a = colsOf(c.looks[0]), b = colsOf(c.looks[1] || c.looks[0]);
    c.crewCols = [a[0], a[1], c.type === 'eight' || c.type === 'four' ? pick(CLUB, R || Math.random) : b[0], b[1]];
    c.hum = null; c.real = false; c.building = false;
  }
  function onRemove(c) { release(c); }
  // (a rower's look online: seat i's own stream off the craft's - the same whichever seat is filled first)
  const rowerR = (c, i) => { let st = ((c.lookSeed | 0) ^ Math.imul(c.sid | 0, 2654435761 | 0) ^ Math.imul(i + 1, 40503)) >>> 0; return () => { st = (st + 0x6d2b79f5) >>> 0; let t = Math.imul(st ^ (st >>> 15), 1 | st); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  // the look for seat i (seat 0 the first look; the others the second, or a fresh one each - the rowers)
  function lookFor(c, i, s) {
    if (s.tint === 0) return c.looks[0];
    if (c.type === 'eight' || c.type === 'four') {
      const lk = c.lookR ? crowdLook({ hour: 7, beach: true, mix: false }, rowerR(c, i)) : randomLook({ ...crowdCtx(c.x, c.z, 7), beach: true, mix: false });
      lk.shirt = c.crewCols[2]; lk.pat = null; lk.jacket = null; lk.hivis = false; lk.team = null; lk.teamTee = false; lk.hat = null;   // (the club's kit)
      return lk;
    }
    return c.looks[1] || c.looks[0];
  }

  // ---------------------------------------------------------------- bodies
  function makeBody(lk, prio) {
    // (the crowd on: born into it - no rig until the crowd gives it one near you, from its pool within the rig budget)
    const inCrowd = crowdOn();
    if (!inCrowd && POP && !POP.allow('river', prio)) { stats.held++; return null; }
    const h = new Human(lk, undefined, false, inCrowd ? { crowd: true } : null);
    if (h.blob && !inCrowd) h.blob.visible = false;
    scene.add(h.root);
    bodies++; stats.made++; stats.maxBodies = Math.max(stats.maxBodies, bodies);
    const b = { h, rig: null, P: newPose(), seat: null, lookA: 0, swim: false };
    // (handed to the crowd: the water rig's bones back first - the rig goes to the pool for someone else)
    h.onCrowd = (hh, into) => { if (into && b.rig) { b.rig.release(); b.rig = null; } };
    people.push(b);
    return b;
  }
  function freeBody(b) {
    if (!b) return;
    b.rig?.release(); b.rig = null;
    b.h.dispose();
    const i = people.indexOf(b); if (i >= 0) { people[i] = people[people.length - 1]; people.pop(); }
    bodies--; stats.disposed++;
  }
  /** the water rig on a body that has its own rig now (never asked of one the crowd draws: that would wake it) */
  function rigOf(b) {
    if (b.h.crowd) return null;
    if (!b.rig) b.rig = new WaterRig(b.h);
    return b.rig.ok ? b.rig : null;
  }
  /** the craft's bodies go (its stand-ins come back) -> true */
  function release(c) {
    if (c.hum) { for (const b of c.hum) freeBody(b); c.hum.length = 0; }
    const i = real.indexOf(c); if (i >= 0) real.splice(i, 1);
    c.real = false; c.building = false;
    return true;
  }
  // the shared budget sees ours, and may take a far crew's back
  // (with the crowd: only those on a rig now count - the crowd gave it them under its own 'crowd' ask; it takes them
  //  back by distance itself, so nothing here for the budget to let go)
  const rigged = () => { let n = 0; for (const b of people) if (!b.h.crowd && !b.h.disposed) n++; return n; };
  POP?.register?.('river', {
    count: rigged,
    entries: () => (crowdOn() ? [] : real.map(c => ({ d: c.dPlayer ?? 0, prio: PRIO.ambient, release: () => release(c) }))),
  });

  // ---------------------------------------------------------------- per frame: who's real, poses
  let building = null;
  function wanted(c) { return !c.empty && !c.moored && c.crew > 0 && !c.gone && c.looks; }
  function update(fdt, list, cam) {
    clock += fdt;
    const cx = cam ? cam.position.x : player.x, cz = cam ? cam.position.z : player.z;
    if (crowdOn()) { updateCrowd(list, cx, cz); for (const c of real) poseCraft(c, fdt); updateSwimmers(fdt); return; }
    // let go: past the outer ring, empty (they swam: theirs went with them), gone
    for (let i = real.length - 1; i >= 0; i--) {
      const c = real[i], d = hyp(c.x - cx, c.z - cz);
      if (!wanted(c) || d > R.nearOut) release(c);
    }
    if (building && (!wanted(building) || hyp(building.x - cx, building.z - cz) > R.nearOut)) { release(building); building = null; }
    // take on: the nearest crew that fits (one body a frame)
    let used = 0; for (const c of real) used += c.crew;
    if (!building) {
      let best = null, bd = R.nearIn;
      for (const c of list) {
        if (c.real || !wanted(c)) continue;
        const d = hyp(c.x - cx, c.z - cz);
        if (d >= bd) continue;
        const cap = c.type === 'eight' ? (used === 0 ? R.eight : 0) : R.max;
        if (used + c.crew > cap) continue;
        best = c; bd = d;
      }
      if (best) { building = best; best.building = true; best.hum = best.hum || []; best.hum.length = 0; }
    }
    if (building) {
      const c = building, seats = seatsOf(c.spec.group, c.variant), i = c.hum.length;
      const b = makeBody(lookFor(c, i, seats[i]), PRIO.ambient);
      if (!b) { release(c); building = null; }
      else {
        b.seat = seats[i]; b.h.handsOn = /^(jetski|fish)$/.test(seats[i].pose) ? 'bars' : null;   // (fingers round the bars / the rod: src/fingers.js)
        b.h.root.visible = false; c.hum.push(b);
        if (c.hum.length >= seats.length) { c.real = true; c.building = false; real.push(c); building = null; stats.crewed++; }
      }
    }
    for (const c of real) poseCraft(c, fdt);
    updateSwimmers(fdt);
  }
  // the crowd on: everyone aboard every crewed craft within peopleR - nearest craft first, perFrame bodies a frame
  function updateCrowd(list, cx, cz) {
    const out = R.peopleR * 1.15;
    for (let i = real.length - 1; i >= 0; i--) { const c = real[i]; if (!wanted(c) || hyp(c.x - cx, c.z - cz) > out) release(c); }
    if (building && (!wanted(building) || hyp(building.x - cx, building.z - cz) > out)) { release(building); building = null; }
    let n = R.perFrame;
    while (n > 0) {
      if (!building) {
        let best = null, bd = R.peopleR;
        for (const c of list) {
          if (c.real || c.building || !wanted(c)) continue;
          const d = hyp(c.x - cx, c.z - cz);
          if (d >= bd || people.length - swimmers.length + c.crew > R.people) continue;
          best = c; bd = d;
        }
        if (!best) break;
        building = best; best.building = true; best.hum = best.hum || []; best.hum.length = 0;
      }
      const c = building, seats = seatsOf(c.spec.group, c.variant), i = c.hum.length;
      if (i < seats.length) {
        const b = makeBody(lookFor(c, i, seats[i]), PRIO.ambient);
        b.seat = seats[i]; b.h.handsOn = /^(jetski|fish)$/.test(seats[i].pose) ? 'bars' : null;   // (fingers round the bars / the rod: src/fingers.js)
        b.h.root.visible = false; c.hum.push(b); n--;
      }
      if (c.hum.length >= seats.length) { c.real = true; c.building = false; real.push(c); building = null; stats.crewed++; }
    }
  }
  // the craft's frame -> world, as its instance is drawn (src/river/models.js push: Euler(pitch, yaw, roll, 'YXZ'))
  const _cm = new THREE.Matrix4(), _ce = new THREE.Euler(), _cq = new THREE.Quaternion(), _cp = new THREE.Vector3(), _c1 = new THREE.Vector3(1, 1, 1);
  const _hw = new THREE.Vector3();
  function craftMatrix(c) { _ce.set(c.pitch || 0, c.h, c.roll || 0, 'YXZ'); _cq.setFromEuler(_ce); return _cm.compose(_cp.set(c.x, c.y ?? RIVER_Y, c.z), _cq, _c1); }
  function poseCraft(c, fdt) {
    const sh = Math.sin(c.h), ch = Math.cos(c.h), y0 = c.y ?? RIVER_Y;
    // (drawn: the craft in view this frame - src/river/index.js c.seen - or close; the crowd skips the hidden)
    const vis = c.seen !== false || (c.dCam ?? 0) < 40;
    for (const b of c.hum) {
      const s = b.seat, h = b.h;
      const wx = c.x + s.x * ch + s.z * sh, wz = c.z - s.x * sh + s.z * ch, hd = c.h + (s.f ? Math.PI : 0);
      const sc = h.body.scale.y || 1;
      h.root.visible = vis;
      // where they look: the ferry going past, you; else ahead (a passenger now and then round about)
      let want = 0;
      if (c.attn) want = clamp(wrap(Math.atan2(c.attnX - wx, c.attnZ - wz) - hd), -1.25, 1.25);
      else if (s.pose === 'sit' || s.pose === 'fish' && !c.fishing) want = Math.sin(clock * 0.21 + c.seed + s.z) * 0.7;
      b.lookA += (want - b.lookA) * Math.min(1, fdt * 3);
      if (s.pose === 'helm' || s.pose === 'stand' || s.pose === 'party' || (h.crowd && s.pose === 'sup')) {
        // standing at the wheel: the game's own idle, the head to whatever's going on
        h.setPos(wx, y0 + s.y, wz, hd);
        h.lookYaw = b.lookA;
        h.update(fdt, 0, 'walk');
      } else if (h.crowd) {
        // drawn by the crowd (mid / far): its baked Sit clip in the seat (the underside SIT.h over the root) - a jet
        // ski's rider too (the crowd's Ride clip is the Lime rider's: standing on the deck - stood up on the saddle it
        // read as someone standing on the jet ski)
        // (astride a jet ski: forward on the saddle so the Sit pose's hands are near the bars)
        const fwd = s.pose === 'jetski' ? 0.12 : 0;
        h.setPos(wx + sh * fwd, y0 + s.y - SIT.h * sc, wz + ch * fwd, hd);
        h.update(fdt, 0, 'sit');
      } else {
        // the gear's grips this frame (craft frame); a rower slides on the seat with the oar's handle - out at the
        // catch, knees up, leaning to it; back at the finish (the seat's track: -0.45 .. +0.35 m)
        const gear = gearGrips(c, s, b.gL || (b.gL = new THREE.Vector3()), b.gR || (b.gR = new THREE.Vector3()));
        let sz = s.z, slideK = -1;
        if (gear && s.pose === 'row') {
          const hz = (b.gL.z + b.gR.z) / 2, d = s.f ? 1 : -1;
          sz = clamp(hz + d * 0.5, s.z - 0.45, s.z + 0.35);
          slideK = clamp(d > 0 ? (s.z + 0.35 - sz) / 0.8 : (sz - s.z + 0.35) / 0.8, 0, 1);
        }
        const px = c.x + s.x * ch + sz * sh, pz = c.z - s.x * sh + sz * ch;
        h.setPos(px, y0 + s.y - (s.pose === 'sup' ? 0 : HIP * sc), pz, hd);   // (standing on the board: feet on its deck)
        h.update(fdt, 0, s.pose === 'sup' ? 'walk' : 'sit');
        h.body.rotation.set(c.pitch || 0, 0, (c.roll || 0) * (s.f ? -1 : 1));   // (before the IK: the hands reach from where the body really is)
        const rig = rigOf(b);
        if (rig) {
          POSES[s.pose](b.P, c, s, clock + c.seed); if (s.pose !== 'tube') look(b.P, b.lookA * (s.pose === 'row' ? 0.4 : 1));
          if (slideK >= 0) { legsOut(b.P, slideK); b.P.tilt = mix(-0.22, 0.34, slideK); }
          // the hands on what they hold: the grips, craft frame -> world (the craft as the instance is drawn)
          if (gear) {
            craftMatrix(c); b.gL.applyMatrix4(_cm); b.gR.applyMatrix4(_cm);
            b.P.arm[0].hand = b.gL; b.P.arm[1].hand = b.gR;
            rig.pose(b.P);
            // (how far each palm is from its grip - the debug state and tests: src/river/index.js debugState people.grip)
            if (gripCheck) { rig.b.handL.getWorldPosition(_hw); const eL = _hw.distanceTo(b.gL); rig.b.handR.getWorldPosition(_hw); const eR = _hw.distanceTo(b.gR); b.gripErr = Math.max(eL, eR); stats.gripMax = Math.max(stats.gripMax || 0, b.gripErr); stats.grips = (stats.grips || 0) + 1; }
          } else { b.P.arm[0].hand = null; b.P.arm[1].hand = null; rig.pose(b.P); }
        }
        continue;
      }
      h.body.rotation.set(c.pitch || 0, 0, (c.roll || 0) * (s.f ? -1 : 1));
    }
  }

  // ---------------------------------------------------------------- knocked in: swim for it, climb out, off they go
  function overboard(c) {
    const seats = seatsOf(c.spec.group, c.variant), sh = Math.sin(c.h), ch = Math.cos(c.h);
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      const wx = c.x + s.x * ch + s.z * sh + (Math.random() - 0.5) * 1.2, wz = c.z - s.x * sh + s.z * ch + (Math.random() - 0.5) * 1.2;
      let b = c.real && c.hum?.[i] && swimmers.length < R.swimmers ? c.hum[i] : null;
      if (b) { c.hum[i] = null; stats.transferred++; }
      else {
        if (swimmers.length >= R.swimmers) continue;
        b = makeBody(lookFor(c, i, s), PRIO.near);
        if (!b) continue;
      }
      b.h.root.visible = true; b.swim = true;   // (swimming: on a rig - the crowd keeps them near: main.js 'river' important)
      const e = ctx.water?.()?.Q?.nearestExit(wx, wz, 260);
      swimmers.push({ b, x: wx, z: wz, mode: 'swim', t: 0, stroke: Math.random() * 2, to: e ? { x: e.x, z: e.z, y: e.y } : null, c0: null, walk: null });
      ctx.splash?.(wx, RIVER_Y, wz, 3.5);
      stats.swims++;
    }
    if (c.hum) { for (const b of c.hum) if (b) freeBody(b); c.hum.length = 0; }
    const i = real.indexOf(c); if (i >= 0) real.splice(i, 1);
    c.real = false;
  }
  function updateSwimmers(dt) {
    const Q = ctx.water?.()?.Q;
    for (let i = swimmers.length - 1; i >= 0; i--) {
      const p = swimmers[i], h = p.b.h;
      p.t += dt;
      if (p.mode === 'swim') {
        let hx = 0, hz = 1;
        if (p.to) { const dx = p.to.x - p.x, dz = p.to.z - p.z, d = hyp(dx, dz); if (d < 1.3) { p.mode = 'climb'; p.t = 0; p.c0 = { x: p.x, z: p.z }; continue; } hx = dx / d; hz = dz / d; }
        const nx = p.x + hx * 1.3 * dt, nz = p.z + hz * 1.3 * dt;
        if (!Q || Q.kindAt(nx, nz) === 'river' || (p.to && hyp(nx - p.to.x, nz - p.to.z) < 2.5)) { p.x = nx; p.z = nz; }
        p.stroke += dt * 1.05;
        h.setPos(p.x, RIVER_Y - 1.05 + Math.sin(p.t * 2.2) * 0.04, p.z, Math.atan2(hx, hz)); h.update(dt, 0, 'walk');
        const rig = rigOf(p.b);
        if (rig) { freestyle(p.b.P, p.stroke, 1); rig.pose(p.b.P); }
        if (p.t > 80 || !p.to) { freeBody(p.b); swimmers.splice(i, 1); }
      } else if (p.mode === 'climb') {
        const k = Math.min(1, p.t / 1.1);
        h.setPos(p.c0.x + (p.to.x - p.c0.x) * k, RIVER_Y - 1.05 + (p.to.y - RIVER_Y + 1.05) * Math.min(1, k * 1.4), p.c0.z + (p.to.z - p.c0.z) * k, Math.atan2(p.to.x - p.c0.x, p.to.z - p.c0.z));
        h.update(dt, 0, 'walk');
        if (k >= 1) { p.b.rig?.release(); p.b.rig = null; p.b.swim = false; p.mode = 'walk'; p.t = 0; p.x = p.to.x; p.z = p.to.z; stats.climbs++; }
      } else {
        // dripping, off up the bank away from the water; gone once out of the way
        const W = ctx.W, a = Math.atan2(p.to.x - p.c0.x, p.to.z - p.c0.z);
        const nx = p.x + Math.sin(a) * 1.3 * dt, nz = p.z + Math.cos(a) * 1.3 * dt;
        if (!W || (W.walkable(nx, nz) && !Q?.kindAt(nx, nz))) { p.x = nx; p.z = nz; }
        h.setPos(p.x, W ? W.groundY(p.x, p.z) : p.to.y, p.z, a); h.update(dt, 1.3, 'walk');
        if (p.t > 9 || (p.t > 4 && hyp(p.x - player.x, p.z - player.z) > 50)) { freeBody(p.b); swimmers.splice(i, 1); }
      }
    }
  }
  function reset() {
    for (let i = real.length - 1; i >= 0; i--) release(real[i]);
    if (building) { release(building); building = null; }
    for (const p of swimmers) freeBody(p.b);
    swimmers.length = 0;
  }
  return {
    RIG: R, stats, real, swimmers, people, onSpawn, onRemove, update, overboard, release, reset,
    get count() { return bodies; },
    /** bodies on a rig of their own now (the rest are drawn by the crowd) */
    get rigged() { return rigged(); },
    /** the instanced stand-ins never drawn: the crowd on, everyone aboard is one of the city's people */
    get hideAll() { return crowdOn(); },
    set gripCheck(v) { gripCheck = !!v; stats.gripMax = 0; stats.grips = 0; },
  };
}
