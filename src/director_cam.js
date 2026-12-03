// The auto director (clip mode's fourth camera, 2026-10-25): a recording camera that cuts between angles on its own,
// driven by what is happening - cruising, speeding, a wheelie, a police chase, a crash, the e-bike crew alongside -
// so the owner can play and record without touching the camera. Pure: no three.js, no DOM (tools/test_director.mjs).
//
//   const D = createDirector(signals)      signals(): { speed, riding, driving, onFoot, wheelie, wanted, cop: {x, z} | null,
//                                           crash (0..1, the camera shake), crew (kids near), x, z, heading }
//   D.step(dt) -> the cinematic adjustments main.js updateCamera applies (src/drivecam.js cineCam's shape, plus):
//     yawOff   rad added to the follow camera's yaw (0 behind, ±PI/2 the side, PI the front)
//     distMul  x the game's distance   lift  m on the aim height   pitch  rad (the camera's own pitch, overriding yours)
//     fov      degrees   rate  x the follow damping   aimRate  the aim's chase of the player (1/s)
//     cut      true on the frame a new shot starts (main.js snaps the camera there instead of swooping)
//     aim      { x, z, lift } | null: look here instead of at the player (a chase: between you and the cops)
//
// Shots are picked from a bank per situation and held for a few seconds (a cut every 2.5-5 s, as a real edit would);
// a new situation - a wheelie starting, the cops turning up, a crash - cuts at once (after a short cooldown so two
// events back to back don't flicker). The side a side shot is taken from alternates, so the cuts cross the line the
// way music videos do; the front shots are capped short because the camera then rides backwards through the street.
import { wrapAngle } from './drivecam.js';

export const DIRECTOR = Object.freeze({
  minHold: 2.5, maxHold: 5.0,     // s a shot runs before the next cut (an event cuts sooner)
  eventCooldown: 1.1,             // s after any cut before an event may cut again
  fast: 14,                       // m/s: "speeding" (50 km/h)
  copRange: 70,                   // m: a police unit this near makes it a chase
  crashShake: 0.45,               // the camera shake that reads as a crash
  frontMax: 2.6,                  // s: a shot from the front never runs longer (the camera is driving backwards)
  blockedAt: 0.55,                // the camera pulled in to under this share of the shot's distance (a wall, a barrier)...
  blockedFor: 0.25,               // ...for this long: cut away to the safe shot
  sideBan: 4,                     // s after a blocked shot with no side / front shots (the wall is still there)
});
// the way out of a blocked shot: high and back, over rails and barriers
export const SAFE_SHOT = Object.freeze({ yaw: 0, distMul: 1.5, lift: 0, pitch: 0.5, fov: 62, rate: 0.5, aimRate: 7, hold: [2.5, 3.5] });

// yaw: rad off the follow camera (behind = 0); dist x; lift m; pitch rad; fov deg; rate x; aim 1/s; hold [min, max] s
const S = (yaw, distMul, lift, pitch, fov, rate = 0.45, aimRate = 7, o = {}) => ({ yaw, distMul, lift, pitch, fov, rate, aimRate, ...o });
export const SHOTS = Object.freeze({
  cruise: [
    S(0, 1.3, -0.45, 0.06, 70, 0.32, 6),                       // the cinematic follow: low, lazy
    S(1.15, 1.1, -0.5, 0.02, 66, 0.5, 8, { side: true }),       // tracking from the side, kerb height
    S(0.55, 1.2, -0.3, 0.12, 64, 0.4, 7, { side: true }),       // rear three-quarter
    S(Math.PI - 0.55, 1.15, -0.5, 0.03, 68, 0.6, 9, { side: true, front: true }),   // front three-quarter, low
  ],
  speed: [
    S(0, 0.95, -0.95, -0.02, 82, 0.55, 9),                     // low and wide right off the back: the road streams past
    S(1.4, 1.0, -0.7, -0.03, 72, 0.7, 10, { side: true }),      // side pan at speed
    S(Math.PI + 0.35, 1.0, -0.7, 0.0, 76, 0.7, 10, { side: true, front: true }),   // low front
    S(0.25, 1.9, -0.2, 0.45, 60, 0.35, 7),                     // high and back: the city, the speed
  ],
  wheelie: [
    S(1.5, 0.85, -0.85, -0.05, 72, 0.8, 11, { side: true }),    // side, ground level: the front wheel in the air
    S(Math.PI + 0.45, 0.9, -0.75, -0.02, 78, 0.8, 11, { side: true, front: true }),   // front low
    S(0.7, 1.0, -0.6, 0.0, 70, 0.6, 9, { side: true }),         // rear three-quarter, low
  ],
  chase: [
    S(Math.PI, 1.1, -0.5, 0.05, 74, 0.6, 9, { front: true, aimCop: true }),   // from the front, looking back past you at the cops
    S(1.25, 1.5, -0.4, 0.08, 66, 0.45, 7, { side: true, aimCop: 0.35 }),      // side, you and the cops in frame
    S(0.15, 2.2, 0.2, 0.62, 58, 0.3, 6),                                      // the chopper shot: high and back
    S(0, 1.0, -0.8, 0.0, 80, 0.6, 9),                                         // low chase, cops filling the back
  ],
  crew: [
    S(1.2, 1.5, -0.45, 0.06, 66, 0.4, 5, { side: true }),       // alongside the crew
    S(0.4, 1.6, -0.3, 0.2, 64, 0.35, 5, { side: true }),        // rear three-quarter, the kids behind you
    S(Math.PI - 0.7, 1.3, -0.5, 0.03, 70, 0.6, 8, { side: true, front: true }),
  ],
  crash: [
    S(0.9, 1.9, -0.2, 0.3, 62, 0.25, 4, { side: true, hold: [3.2, 4.2] }),   // a held wide: the tumble
  ],
  foot: [
    S(0, 1.25, -0.4, 0.08, 68, 0.35, 6),
    S(1.0, 1.1, -0.45, 0.04, 64, 0.5, 8, { side: true }),
    S(Math.PI - 0.6, 1.1, -0.45, 0.02, 66, 0.6, 9, { side: true, front: true }),
  ],
});

export function situationOf(sig) {
  if (sig.crash >= DIRECTOR.crashShake) return 'crash';
  if (sig.wheelie) return 'wheelie';
  if (sig.wanted > 0 && sig.cop && Math.hypot(sig.cop.x - sig.x, sig.cop.z - sig.z) < DIRECTOR.copRange) return 'chase';
  if (sig.onFoot) return 'foot';
  if (sig.crew > 0 && sig.speed < DIRECTOR.fast) return 'crew';
  if (sig.speed >= DIRECTOR.fast) return 'speed';
  return 'cruise';
}

export function createDirector(signals, rng = Math.random) {
  const out = { lift: 0, distMul: 1, pitchMax: Infinity, pitchMin: -Infinity, rate: 1, yawOff: 0, aimRate: 0, fov: 0, pitch: null, cut: false, aim: null };
  const aim = { x: 0, z: 0, lift: 0 };
  const st = { sit: '', shot: null, idx: -1, t: 0, hold: 0, side: 1, sinceCut: 99, cuts: 0, log: [], blockedT: 0, banT: 0, blocks: 0 };
  function pick(sit, sig) {
    const all = SHOTS[sit], bank = st.banT > 0 ? all.filter(s => !s.side && !s.front) : all;
    if (!bank.length) { st.sit = sit; st.shot = SAFE_SHOT; st.idx = -1; st.t = 0; st.sinceCut = 0; st.cuts++; st.hold = 2.5 + rng(); return; }
    let i = Math.floor(rng() * bank.length);
    if (bank.length > 1 && i === st.idx && sit === st.sit) i = (i + 1) % bank.length;   // never the same shot twice running
    const sh = bank[i];
    if (sh.side) st.side = -st.side;                                                        // cross the line each side shot
    const hold = sh.hold || [DIRECTOR.minHold, DIRECTOR.maxHold];
    st.sit = sit; st.shot = sh; st.idx = i; st.t = 0; st.sinceCut = 0; st.cuts++;
    st.hold = Math.min(hold[0] + rng() * (hold[1] - hold[0]), sh.front ? DIRECTOR.frontMax : Infinity);
    if (st.log.length < 200) st.log.push(sit + ':' + i);
    void sig;
  }
  return {
    state: st,
    reset() { st.sit = ''; st.shot = null; st.idx = -1; st.t = 0; st.sinceCut = 99; st.blockedT = 0; st.banT = 0; },
    /** main.js updateCamera, each frame: how far out the camera got this shot (0..1 of its distance; under 1 = a wall
     *  or barrier pulled it in). Pulled in hard for a moment: the next step cuts to the safe shot, no side shots for a bit */
    reach(k, dt) {
      if (k < DIRECTOR.blockedAt && st.shot !== SAFE_SHOT) st.blockedT += dt; else st.blockedT = 0;
      if (st.blockedT >= DIRECTOR.blockedFor) { st.blockedT = 0; st.banT = DIRECTOR.sideBan; st.blocks++; st.forceSafe = true; }
    },
    step(dt) {
      const sig = signals();
      st.t += dt; st.sinceCut += dt; st.banT = Math.max(0, st.banT - dt);
      const sit = situationOf(sig);
      let cut = false;
      if (st.forceSafe) {                                  // (a wall in the way: high and back, now)
        st.forceSafe = false; st.sit = sit; st.shot = SAFE_SHOT; st.idx = -1; st.t = 0; st.sinceCut = 0; st.cuts++;
        st.hold = SAFE_SHOT.hold[0] + rng() * (SAFE_SHOT.hold[1] - SAFE_SHOT.hold[0]); cut = true;
      } else {
        if (!st.shot) cut = true;
        else if (st.t >= st.hold) cut = true;
        else if (sit !== st.sit && st.sinceCut >= DIRECTOR.eventCooldown && (sit === 'wheelie' || sit === 'chase' || sit === 'crash' || st.sit === 'crash' || st.sit === 'wheelie')) cut = true;
        if (cut) pick(sit, sig);
      }
      const sh = st.shot;
      out.cut = cut;
      out.yawOff = sh.side ? wrapAngle(sh.yaw * st.side) : sh.yaw;
      out.distMul = sh.distMul; out.lift = sh.lift; out.pitch = sh.pitch; out.pitchMax = Infinity; out.pitchMin = -Infinity;
      out.fov = sh.fov; out.rate = sh.rate; out.aimRate = sh.aimRate;
      // a chase shot keeps the cops in frame: the aim between you and the nearest unit
      if (sh.aimCop && sig.cop) {
        const k = sh.aimCop === true ? 0.45 : sh.aimCop;
        aim.x = sig.x + (sig.cop.x - sig.x) * k; aim.z = sig.z + (sig.cop.z - sig.z) * k; aim.lift = 0.3;
        out.aim = aim;
      } else out.aim = null;
      return out;
    },
  };
}
