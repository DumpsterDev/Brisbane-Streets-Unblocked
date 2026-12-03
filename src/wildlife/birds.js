// Birds on the ground and in the trees (pure: no three.js). One update for every species, tuned per species (BIRD):
//   forage   walk about the home patch (head bobbing), peck, probe, the magpie's listening head-tilt then a stab,
//            preening, a carol now and then (magpies at dawn and in the morning), a squawk (gulls), an "aaah" (crows)
//   flush    you come at it (or a passer-by treads on it): a hop aside, or up into a tree / off across the lawn
//   perch    on a branch: looking about; down again after a while; at night the bush birds roost up there
//   fly      src/wildlife/flight.js to a spot on the ground or a branch: take-off hop, flapping, gliding, the flare
//   goto / hold / carry / eatloot   the food thief's moves (src/wildlife/theft.js drives them through b.task)
// The bin chicken (2026-10-23, from side-on photos of Threskiornis molucca) walks its own way: slow, deliberate, high
// steps (the shank folds up at the ankle: b.knee), the head poking forward with each step and holding still while the
// body catches up (b.thrust), stop-go with frequent pauses to probe the ground with the bill, a stretch up into the bin
// it lives by (home.bin), now and then a wing stretch; startled it does a short hop-flight (flush).
// b.events collects what the game should hear ('carol', 'squawk', 'caw', 'flush', 'honk').
import { takeOff, stepFlight, stepSettle, groundPose, FLY } from './flight.js';

export const BIRD = {
  //          walk m/s, flush dist (m, you walking / running), roost at night, perch share when flushed, peck rate, call
  magpie:    { walk: 0.9, flush: [2.2, 4.5], roost: true, perch: 0.55, peck: 1.6, call: 'carol', homeR: 12, scale: 1 },
  crow:      { walk: 1.0, flush: [2.6, 5], roost: true, perch: 0.6, peck: 1.2, call: 'caw', homeR: 14, scale: 1 },
  currawong: { walk: 0.9, flush: [2.6, 5], roost: true, perch: 0.75, peck: 1.0, call: 'curra', homeR: 12, scale: 1 },
  ibis:      { walk: 0.42, flush: [2.0, 3.6], roost: true, perch: 0.25, peck: 2.2, call: 'honk', homeR: 5, scale: 1, step: 0.24 },
  gull:      { walk: 0.8, flush: [2.4, 4.2], roost: false, perch: 0, peck: 0.9, call: 'squawk', homeR: 10, scale: 1 },
};
const TAU = Math.PI * 2;
const TASK_MODES = new Set(['goto', 'hold']);       // (the moves that read b.task every step; carry / eatloot don't)
/** b off whatever task it had: foraging where it stands (theft.js end, a relocation, the guard in stepBird) */
export function dropTask(b) {
  b.task = null; b.pose = null;
  if (TASK_MODES.has(b.mode)) { b.mode = 'forage'; b.act = 'look'; b.t = 0.6; b.v = 0; }
  if (b.after === 'goto' || b.after === 'hold') b.after = null;
}
const wrap =a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const ease = (c, w, k, dt) => c + (w - c) * (1 - Math.exp(-k * dt));

/** a bird's branches (found the first time they're wanted - at most PERCH.budget searches a frame: a mob flushed at
 *  once doesn't search the trees all on one frame; over budget, this one flies to the ground and looks next time) */
export const PERCH = { budget: 2 };
const NOPERCH = [];
export function perchesOf(b) {
  if (!b.perches) { if (!b.perchFn) b.perches = NOPERCH; else { if (PERCH.budget <= 0) return NOPERCH; PERCH.budget--; b.perches = b.perchFn(); b.perchFn = null; } }
  return b.perches;
}
/** a bird: species, home {x, z}, perches [{x, y, z}] (tree spots), ground spot finder spot(x, z, r) -> {x, z} | null */
export function newBird(id, species, home, perches = [], R = Math.random) {
  // (perches: an array, or a function finding them the first time a branch is wanted - most birds never need one)
  const lazy = typeof perches === 'function';
  const b = { id, species, x: home.x, y: 0, z: home.z, heading: R() * TAU, home: { ...home }, perches: lazy ? null : perches, perchFn: lazy ? perches : null, mode: 'forage', act: 'look', t: R() * 2,
    head: { pitch: 0, yaw: 0, roll: 0 }, legPhase: 0, legSwing: 0, v: 0, tx: home.x, tz: home.z, bodyPitch: 0, bob: 0, loot: false, task: null,
    events: [], landT: 0, fl: null, wing: null, ty: 0, callT: 5 + R() * 30, R, gy: 0 };
  groundPose(b);
  return b;
}

/** world: { groundY(x, z), spot(x, z, r) -> {x, z} | null, threats: [{x, z, speed}] (the player first), hour, R } */
export function stepBird(b, dt, world) {
  const S = BIRD[b.species] || BIRD.magpie, R = world.R || b.R;
  b.events.length = 0;
  if (b.species === 'ibis') ibisGape(b, dt);
  const night = world.hour < 5.6 || world.hour > 18.9;
  // ---- in the air
  if (b.mode === 'fly' || b.mode === 'carry') {
    const st = stepFlight(b, dt, b.dest);
    if (st === 'landed') {
      if (b.mode === 'carry') { b.mode = 'eatloot'; b.t = 5 + R() * 4; }
      else if (b.dest.perch) { b.mode = 'perch'; b.t = night && S.roost ? 1e9 : 8 + R() * 25; }
      else { b.mode = b.task ? b.task.after || 'forage' : 'forage'; b.act = 'look'; b.t = 0.6 + R(); }
      b.y = b.dest.y;
      if (b.species === 'ibis') b.events.push('land');   // (a landing flutter and a little grunt: src/wildlife/index.js)
    }
    return;
  }
  stepSettle(b, dt);
  // ---- flushed: the nearest threat coming at it (not while it's carrying out a task that doesn't flush)
  if (b.mode !== 'perch') {
    for (const th of world.threats || []) {
      if (th.key && b.task?.meal && th.key === b.task.meal.key) continue;   // (the person it's robbing)
      if (b.task?.snatch && th.key === 'player') continue;                // (you: it's after your food, it won't spook)
      if (th.ped && (b.task || b.mode === 'eatloot')) continue;           // (busy: passers-by don't put it off)
      const d = Math.hypot(th.x - b.x, th.z - b.z);
      const fast = (th.speed || 0) > 3;
      const r = th.ped ? 1.1 : (fast ? S.flush[1] : S.flush[0]) * (b.task?.bold ? 0.6 : 1);
      if (d < r && ((th.speed || 0) > 0.4 || d < r * 0.5)) { flush(b, th, world, !th.ped && (d < r * 0.6 || fast)); return; }
    }
  }
  b.t -= dt;
  // a thief's move with its task gone (the meal ended under it: the eater out of range after a teleport / goto, or a
  // flush that found nowhere to land): back to foraging, never a step on an empty task (birds.js 'goto' crashed on it)
  if (!b.task && TASK_MODES.has(b.mode)) dropTask(b);
  switch (b.mode) {
    case 'perch': {
      // on a branch: looking about; down to the lawn when the time's up (and by day)
      lookAbout(b, dt, R);
      if (b.t <= 0 && !(night && S.roost)) {
        const s = world.spot(b.home.x, b.home.z, S.homeR) || b.home;
        fly(b, { x: s.x, y: world.groundY(s.x, s.z), z: s.z }, 'forage');
      }
      break;
    }
    case 'forage': {
      if (night && S.roost && perchesOf(b).length) { const p = b.perches[Math.floor(R() * b.perches.length)]; fly(b, { ...p, perch: true }); break; }
      forage(b, dt, world, S, R);
      break;
    }
    case 'goto': {                                     // a task: walk (sneak) to a spot
      const tk = b.task, dx = tk.x - b.x, dz = tk.z - b.z, d = Math.hypot(dx, dz);
      if (d < 0.08) { b.mode = 'hold'; b.t = tk.hold ?? 1.5; b.v = 0; break; }
      // the sneak: stop-go, head low, a look at them now and then
      tk.pause = (tk.pause ?? 0) - dt;
      if (tk.sneak && tk.pause <= -1.6 - R() * 1.5) tk.pause = 0.35 + R() * 0.6;
      const moving = !(tk.pause > 0);
      b.heading = turnTo(b.heading, Math.atan2(dx, dz), 5, dt);
      b.v = ease(b.v, moving ? Math.min(tk.rush ? 1.5 : S.walk * (tk.sneak ? 0.9 : 1.2), d * 2) : 0, tk.rush ? 10 : 6, dt);   // (rush: a bin chicken darting in for your food)
      b.x += Math.sin(b.heading) * b.v * dt; b.z += Math.cos(b.heading) * b.v * dt;
      walkPose(b, dt, S);
      if (!moving && tk.face) { b.head.yaw = ease(b.head.yaw, clampA(wrap(Math.atan2(tk.face.x - b.x, tk.face.z - b.z) - b.heading)), 6, dt); b.head.pitch = ease(b.head.pitch, -0.1, 6, dt); }
      else b.head.pitch = ease(b.head.pitch, tk.sneak ? 0.35 : 0.1, 5, dt);
      break;
    }
    case 'hold': {                                     // eyeing it off at their feet
      const tk = b.task;
      b.v = 0;
      if (b.pose === 'windup' || b.pose === 'lunge') {  // (going for your food: the telegraph, then the bill shoots out)
        const w = b.wing, up = b.pose === 'windup';
        if (tk?.face) b.heading = turnTo(b.heading, Math.atan2(tk.face.x - b.x, tk.face.z - b.z), 8, dt);
        b.actThrust = ease(b.actThrust || 0, up ? -0.07 : 0.26, up ? 7 : 30, dt); b.actPitch = up ? -0.18 : 0.32;
        b.head.pitch = ease(b.head.pitch, up ? -0.55 + Math.sin(b.t * 30) * 0.05 : 0.75, up ? 8 : 30, dt); b.head.roll = ease(b.head.roll, 0, 10, dt); b.head.yaw = ease(b.head.yaw, 0, 10, dt);
        w.open = ease(w.open, up ? 0.42 : 0.2, 10, dt); w.flap = ease(w.flap, up ? 0.45 + Math.sin(b.t * 24) * 0.12 : 0.1, 12, dt); w.tail = ease(w.tail, up ? 0.35 : 0, 8, dt);
        walkPose(b, dt, S);
        break;
      }
      if (b.species === 'ibis' && !(b.landT > 0) && b.wing.open > 0.01) { const w = b.wing; w.open = ease(w.open, 0, 8, dt); w.flap = ease(w.flap, 0, 8, dt); w.tail = ease(w.tail, 0, 8, dt); }
      if (b.species === 'ibis') { b.actThrust = ease(b.actThrust || 0, 0.04, 6, dt); b.actPitch = 0.1; }
      walkPose(b, dt, S);
      if (tk?.face) b.heading = turnTo(b.heading, Math.atan2(tk.face.x - b.x, tk.face.z - b.z), 4, dt);
      b.head.pitch = ease(b.head.pitch, Math.sin(b.t * 9) > 0.6 ? 0.6 : -0.15, 12, dt);
      b.head.roll = ease(b.head.roll, Math.sin(b.t * 2.3) * 0.45, 5, dt);
      break;
    }
    case 'eatloot': {                                  // on the ground with the loot: pecking at it
      b.v = 0; walkPose(b, dt, S);
      b.head.pitch = ease(b.head.pitch, 0.9 + Math.sin(b.t * 11) * 0.35, 14, dt);
      if (b.t <= 0) { b.loot = false; b.mode = 'forage'; b.task = null; }
      break;
    }
  }
  if (b.mode !== 'perch') b.y = world.groundY(b.x, b.z);
}

function clampA(a, m = 1.4) { return a < -m ? -m : a > m ? m : a; }
function turnTo(h, want, rate, dt) { const d = wrap(want - h); return wrap(h + Math.max(-rate * dt, Math.min(rate * dt, d))); }
function walkPose(b, dt, S) {
  if (b.species === 'ibis') return ibisGait(b, dt, S);
  const v = b.v;
  b.legPhase += dt * (v > 0.05 ? 2.2 + v * 5 : 0);
  b.legSwing = ease(b.legSwing, v > 0.05 ? Math.sin(b.legPhase * TAU / 2) * Math.min(0.55, 0.2 + v * 0.4) : 0, 20, dt);
  b.bob = v > 0.05 ? Math.abs(Math.sin(b.legPhase * TAU / 2)) * 0.012 : 0;
  b.bodyPitch = ease(b.bodyPitch, 0.05, 4, dt);
}
/** the ibis's walk: one step per half turn of b.stepPh (stride S.step m), the swing leg's shank folded up at the ankle,
 *  the head thrust forward fast at the start of each step and held still in the world while the body catches up
 *  (relative to the body: a quick poke out, a slow draw back); a step under way is finished before it stands */
function ibisGait(b, dt, S) {
  const v = b.v, moving = v > 0.04;
  b.wk = ease(b.wk || 0, moving ? 1 : 0, 6, dt);
  const ph0 = b.stepPh || 0;
  if (moving) b.stepPh = ph0 + dt * Math.PI * Math.max(0.9, v / S.step);
  else {                                          // (bring the leg down: on to the next half turn, then stand)
    const frac = (ph0 / Math.PI) % 1;
    if (frac > 0.04 && frac < 0.96) b.stepPh = Math.min(Math.ceil(ph0 / Math.PI) * Math.PI, ph0 + dt * Math.PI * 1.6);
  }
  const ph = b.stepPh || 0, f = (ph / Math.PI) % 1;
  const wk = Math.max(b.wk, f > 0.04 && f < 0.96 ? 0.6 : 0);
  b.legSwing = 0.3 * Math.cos(ph) * wk;
  b.knee = 1.05 * Math.sin(ph) * wk;
  const gait = 0.05 * wk * (f < 0.22 ? f / 0.22 : 1 - (f - 0.22) / 0.78);
  b.thrust = (b.actThrust || 0) + gait;
  b.bob = wk * 0.012 * Math.abs(Math.sin(ph));
  b.bodyPitch = ease(b.bodyPitch, b.actPitch ?? 0.06, 4, dt);
}
/** what an ibis does next on the ground: walk (stop-go), probe, its bin, a wing stretch, preen, a look about */
function ibisAct(b, world, S, R) {
  const r = R(), bin = b.home.bin;
  if (r < 0.3) {
    b.act = 'walk';
    const s = world.spot(b.home.x, b.home.z, S.homeR);
    if (s) { b.tx = s.x; b.tz = s.z; }
    b.t = 2.5 + R() * 4; b.goT = 1.2 + R() * 2;
  } else if (r < 0.62) { b.act = 'peck'; b.t = 1.5 + R() * 3.5; }
  else if (r < 0.7 && bin) {
    // over to the bin, then the head right up into it
    const a = R() * Math.PI * 2;
    b.act = 'walk'; b.tx = bin.x + Math.sin(a) * 0.55; b.tz = bin.z + Math.cos(a) * 0.55; b.t = 6; b.goT = 99; b.then = 'bin';
  } else if (r < 0.75) { b.act = 'stretch'; b.t = 1.4 + R() * 0.8; }
  else if (r < 0.85) { b.act = 'preen'; b.t = 1.2 + R() * 2; }
  else { b.act = 'look'; b.t = 0.8 + R() * 2.2; }
}
/** the ibis's lower mandible: open a little while it croaks (b.gapeT: set with each call), held open in the windup,
 *  snapped at the lunge, working as it probes; never a wide gape */
function ibisGape(b, dt) {
  let want = 0;
  if (b.gapeT > 0) { b.gapeT -= dt; want = 0.1 + Math.abs(Math.sin(b.gapeT * 21)) * 0.05; }   // (6-9 degrees at the hinge)
  else if (b.pose === 'windup') want = 0.14;
  else if (b.pose === 'lunge') want = 0.08;
  else if (b.mode === 'forage' && (b.act === 'peck' || b.act === 'bin')) want = Math.max(0, Math.sin(b.t * 14)) * 0.06;
  else if (b.mode === 'eatloot') want = Math.max(0, Math.sin(b.t * 11)) * 0.12;
  b.gape = ease(b.gape || 0, want, 18, dt);
}
function lookAbout(b, dt, R) {
  if ((b.lookT = (b.lookT ?? 0) - dt) <= 0) { b.lookT = 0.4 + R() * 1.6; b.lookYaw = (R() - 0.5) * 2.2; b.lookRoll = R() < 0.3 ? (R() - 0.5) * 0.9 : 0; }
  b.head.yaw = ease(b.head.yaw, b.lookYaw ?? 0, 9, dt); b.head.roll = ease(b.head.roll, b.lookRoll ?? 0, 9, dt);
  b.head.pitch = ease(b.head.pitch, 0, 6, dt); b.v = 0; b.legSwing = 0; b.bob = 0;
}
function forage(b, dt, world, S, R) {
  // what it's doing now (b.act): walk | peck | tilt (magpie listening for grubs, then a stab) | preen | look | call
  const ibis = b.species === 'ibis';
  if (b.t <= 0) {
    const r = R();
    if (ibis && b.then === 'bin' && b.act === 'walk') { b.then = null; b.act = 'bin'; b.t = 2.5 + R() * 4; if (b.home.bin) b.binA = Math.atan2(b.home.bin.x - b.x, b.home.bin.z - b.z); }
    else if (ibis) { b.then = null; ibisAct(b, world, S, R); }
    else if (b.act === 'tilt') { b.act = 'stab'; b.t = 0.35; }
    else if (r < 0.32) {
      b.act = 'walk';
      const s = world.spot(b.home.x, b.home.z, S.homeR);
      if (s) { b.tx = s.x; b.tz = s.z; }
      b.t = 2 + R() * 4;
    } else if (r < 0.62) { b.act = 'peck'; b.t = 1 + R() * 2.5; }
    else if (r < 0.75 && (b.species === 'magpie' || b.species === 'currawong' || b.species === 'crow')) { b.act = 'tilt'; b.t = 0.6 + R() * 0.9; b.tiltS = R() < 0.5 ? -1 : 1; }
    else if (r < 0.83) { b.act = 'preen'; b.t = 1.2 + R() * 2; }
    else { b.act = 'look'; b.t = 0.8 + R() * 2; }
    // a call now and then (magpies carol more in the morning)
    b.callT -= 1;
  }
  b.callT -= dt;
  if (b.callT <= 0) {
    const morning = world.hour > 5 && world.hour < 10;
    // (the ibis is a quiet bird: now and then a long hoarse croak to the mob - its bill opens with it)
    b.callT = (b.species === 'magpie' ? (morning ? 25 : 60) : b.species === 'gull' ? 25 : b.species === 'ibis' ? 55 : 45) * (0.5 + R());
    if (b.species === 'ibis') b.gapeT = 1.0;
    b.act = 'call'; b.t = 1.4;
    b.events.push(BIRD[b.species].call);
  }
  let vWant = 0;
  const h = b.head;
  switch (b.act) {
    case 'walk': {
      const dx = b.tx - b.x, dz = b.tz - b.z, d = Math.hypot(dx, dz);
      // (the ibis: stop-go - a few steps, a pause with a quick probe, on again)
      let pause = false;
      if (ibis && (b.goT = (b.goT ?? 2) - dt) <= 0) { if (b.goT < -(0.5 + (b.id % 5) * 0.15)) b.goT = 1.2 + R() * 2.2; else pause = true; }
      if (d > 0.15 && !pause) { b.heading = turnTo(b.heading, Math.atan2(dx, dz), ibis ? 2.5 : 4, dt); vWant = Math.min(S.walk, d); }
      else if (d <= 0.15) b.t = Math.min(b.t, 0.1);
      if (ibis) {
        b.actThrust = ease(b.actThrust || 0, pause ? 0.1 : 0, 8, dt); b.actPitch = pause ? 0.22 : 0.06;
        h.pitch = ease(h.pitch, pause ? 1.0 + Math.sin(b.t * 15) * 0.1 : 0.12, pause ? 9 : 6, dt); h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, 0, 6, dt);
        break;
      }
      h.pitch = ease(h.pitch, 0.15 + Math.sin(b.legPhase * TAU) * 0.08, 10, dt); h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, 0, 6, dt);
      break;
    }
    case 'peck': {                                     // a peck every ~1/S.peck s, or the ibis's probing
      if (ibis) {                                     // (neck stretched down, the bill in the grass: quick jabs)
        const jab = Math.sin(b.t * 14) * 0.5 + 0.5;
        b.actThrust = ease(b.actThrust || 0, 0.13 + jab * 0.04, 10, dt); b.actPitch = 0.2;
        h.pitch = ease(h.pitch, 1.12 + jab * 0.1, 7, dt); h.yaw = ease(h.yaw, Math.sin(b.t * 1.3 + b.id) * 0.25, 3, dt); h.roll = ease(h.roll, 0, 6, dt);
        break;
      }
      const ph = (b.t * S.peck) % 1;
      const down = b.species === 'ibis' ? 1.35 + Math.sin(b.t * 13) * 0.12 : ph < 0.35 ? 1.15 : 0.15;
      h.pitch = ease(h.pitch, down, b.species === 'ibis' ? 6 : 22, dt); h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, 0, 6, dt);
      b.bodyPitch = ease(b.bodyPitch, b.species === 'ibis' ? 0.35 : 0.15, 6, dt);
      break;
    }
    case 'tilt': h.roll = ease(h.roll, 0.55 * b.tiltS, 10, dt); h.pitch = ease(h.pitch, 0.35, 8, dt); h.yaw = ease(h.yaw, 0.25 * b.tiltS, 8, dt); break;
    case 'stab': h.pitch = ease(h.pitch, 1.3, 30, dt); h.roll = ease(h.roll, 0, 20, dt); b.bodyPitch = ease(b.bodyPitch, 0.25, 20, dt); break;
    case 'preen': h.yaw = ease(h.yaw, 2.3 * (b.id % 2 ? 1 : -1), 6, dt); h.pitch = ease(h.pitch, 0.5 + Math.sin(b.t * 14) * 0.15, 10, dt); break;
    case 'bin': {                                      // (the ibis at its bin: up on its toes, the head and bill in it)
      if (b.binA != null) b.heading = turnTo(b.heading, b.binA, 3, dt);
      const dig = Math.sin(b.t * 9) * 0.5 + 0.5;
      b.actThrust = ease(b.actThrust || 0, 0.1 + dig * 0.05, 8, dt); b.actPitch = -0.12;
      h.pitch = ease(h.pitch, -0.35 + dig * 0.45, 8, dt); h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, Math.sin(b.t * 2) * 0.2, 4, dt);
      break;
    }
    case 'stretch': {                                  // (a wing stretch: both up and half open, then folded away)
      const k = Math.sin(Math.min(1, Math.max(0, 1 - b.t / 1.8)) * Math.PI);
      const w = b.wing; w.open = 0.6 * k; w.flap = 0.4 * k; w.outer = -0.15 * k; w.sweep = 0.2 * k; w.tail = 0.25 * k;
      b.actThrust = ease(b.actThrust || 0, 0.02, 6, dt); b.actPitch = -0.05;
      h.pitch = ease(h.pitch, -0.2 * k, 6, dt);
      break;
    }
    case 'call': h.pitch = ease(h.pitch, -0.65, 8, dt); h.yaw = ease(h.yaw, 0, 6, dt); b.bodyPitch = ease(b.bodyPitch, -0.15, 6, dt); break;
    default: lookAbout(b, dt, R);
  }
  if (ibis) {
    if (b.act !== 'walk' && b.act !== 'peck' && b.act !== 'bin' && b.act !== 'stretch') { b.actThrust = ease(b.actThrust || 0, 0, 6, dt); b.actPitch = 0.06; }
    if (b.act !== 'stretch' && !(b.landT > 0) && b.wing.open > 0) { const w = b.wing; w.open = ease(w.open, 0, 8, dt); w.flap = ease(w.flap, 0, 8, dt); w.outer = ease(w.outer, 0, 8, dt); w.sweep = ease(w.sweep || 0, 0, 8, dt); w.tail = ease(w.tail, 0, 8, dt); }
  } else if (b.act !== 'peck' && b.act !== 'stab' && b.act !== 'call') b.bodyPitch = ease(b.bodyPitch, 0.05, 4, dt);
  b.v = ease(b.v, vWant, 6, dt);
  const nx = b.x + Math.sin(b.heading) * b.v * dt, nz = b.z + Math.cos(b.heading) * b.v * dt;
  if (world.ok ? world.ok(nx, nz) : true) { b.x = nx; b.z = nz; } else { b.t = 0; b.v = 0; }
  walkPose(b, dt, BIRD[b.species]);
}

/** online (src/wildlife/online.js, 2026-10-29): the shared schedule (src/sim/wildsched.js) has the bird's place and what
 *  it is doing - act 0 perch, 1 forage, 2 walk, 3 fly; sub the forager's move ('peck', 'look', 'preen', 'tilt', 'bin');
 *  v its ground speed; u how far through a flight - and this gives it the look of it: the legs, the head, the wings.
 *  Cosmetic and local only (never written back). Solo never calls it. */
export function posePresent(b, dt, act, sub, v, u, R = Math.random) {
  const S = BIRD[b.species] || BIRD.magpie, ibis = b.species === 'ibis', h = b.head;
  b.events.length = 0;
  if (ibis) ibisGape(b, dt);
  if (act === 3) {                                  // in the air: flap, glide on the way down, legs out for the landing
    const F = FLY[b.species] || FLY.magpie, w = b.wing;
    if (!b.wasFly) { b.wasFly = true; b.events.push('flush'); w.amp = 0.9; }
    const flare = u > 0.85, glide = u > 0.45 && u < 0.8 && F.glide > 0.4;
    const amp = glide ? 0.06 : flare ? 0.85 : 0.75;
    w.amp = ease(w.amp ?? amp, amp, 8, dt);
    w.phase = (w.phase || 0) + dt * F.hz * TAU * (glide ? 0.25 : 1);
    const s = Math.sin(w.phase);
    w.flap = (glide ? 0.12 : 0.15) + w.amp * s; w.outer = w.amp * 0.55 * Math.sin(w.phase - 0.7);
    w.open = ease(w.open ?? 1, 1, 14, dt); w.sweep = flare ? -0.25 : 0.08 - (s < 0 ? 0.08 : 0);
    w.tail = ease(w.tail || 0, flare ? 0.55 : 0.05, 8, dt); w.legs = ease(w.legs ?? 1.2, flare ? 0.15 : 1.25, 6, dt);
    w.pitch = ease(w.pitch || 0, flare ? -0.45 : u < 0.2 ? -0.2 : 0.05, 6, dt); w.bank = ease(w.bank || 0, 0, 4, dt);
    b.glide = glide; b.flare = flare; b.v = 0; b.legSwing = 0; b.bob = 0; b.knee = 0;
    b.fl = b.fl || FLYING;
    return;
  }
  if (b.wasFly) { b.wasFly = false; b.fl = null; groundPose(b); b.landT = 0.35; if (ibis) b.events.push('land'); }
  stepSettle(b, dt);
  if (act === 0) { lookAbout(b, dt, R); return; }
  b.v = ease(b.v || 0, act === 2 ? v : 0, 6, dt);
  if (act === 2) {
    if (ibis) { b.actThrust = ease(b.actThrust || 0, 0, 8, dt); b.actPitch = 0.06; h.pitch = ease(h.pitch, 0.12, 6, dt); }
    else h.pitch = ease(h.pitch, 0.15 + Math.sin((b.legPhase || 0) * TAU) * 0.08, 10, dt);
    h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, 0, 6, dt);
  } else if (sub === 'peck' || (sub === 'bin' && !ibis)) {
    if (ibis) { const jab = Math.sin((b.t = (b.t || 0) + dt) * 14) * 0.5 + 0.5; b.actThrust = ease(b.actThrust || 0, 0.13 + jab * 0.04, 10, dt); b.actPitch = 0.2; h.pitch = ease(h.pitch, 1.12 + jab * 0.1, 7, dt); }
    else { const ph = ((b.t = (b.t || 0) + dt) * S.peck) % 1; h.pitch = ease(h.pitch, ph < 0.35 ? 1.15 : 0.15, 22, dt); b.bodyPitch = ease(b.bodyPitch, 0.15, 6, dt); }
    h.yaw = ease(h.yaw, 0, 6, dt); h.roll = ease(h.roll, 0, 6, dt);
  } else if (sub === 'bin') {
    const dig = Math.sin((b.t = (b.t || 0) + dt) * 9) * 0.5 + 0.5;
    b.actThrust = ease(b.actThrust || 0, 0.1 + dig * 0.05, 8, dt); b.actPitch = -0.12; h.pitch = ease(h.pitch, -0.35 + dig * 0.45, 8, dt);
  } else if (sub === 'tilt' && !ibis) { const k = b.id % 2 ? 1 : -1; h.roll = ease(h.roll, 0.55 * k, 10, dt); h.pitch = ease(h.pitch, 0.35, 8, dt); h.yaw = ease(h.yaw, 0.25 * k, 8, dt); }
  else if (sub === 'preen') { h.yaw = ease(h.yaw, 2.3 * (b.id % 2 ? 1 : -1), 6, dt); h.pitch = ease(h.pitch, 0.5 + Math.sin((b.t = (b.t || 0) + dt) * 14) * 0.15, 10, dt); }
  else lookAbout(b, dt, R);
  if (ibis && sub !== 'peck' && sub !== 'bin' && act !== 2) { b.actThrust = ease(b.actThrust || 0, 0, 6, dt); b.actPitch = 0.06; }
  walkPose(b, dt, S);
}
const FLYING = Object.freeze({ mode: 'fly' });     // (b.fl while the schedule flies it: the draw and the wingbeats read it)

/** up and away from th: a hop aside (it was only a passer-by), up into a tree, or across the lawn */
export function flush(b, th, world, scared = true) {
  const S = BIRD[b.species], R = world.R || b.R;
  if (b.task) { b.task.failed = 'flushed'; }
  b.loot = b.mode === 'carry' ? b.loot : false;
  const away = Math.atan2(b.x - th.x, b.z - th.z);
  b.events.push('flush');
  if (scared && perchesOf(b).length && R() < S.perch) {
    // the branch on the side away from them, if there is one
    let best = null, bs = -Infinity;
    for (const p of b.perches) { const a = Math.cos(Math.atan2(p.x - b.x, p.z - b.z) - away), d = Math.hypot(p.x - b.x, p.z - b.z); const s = a * 2 - d / 30; if (s > bs && d < 60) { bs = s; best = p; } }
    if (best) { fly(b, { ...best, perch: true }); b.task = null; return; }
  }
  const dist = scared ? 10 + R() * 14 : 2.5 + R() * 2;
  for (let k = 0; k < 6; k++) {
    const a = away + (R() - 0.5) * 1.6, x = b.x + Math.sin(a) * dist, z = b.z + Math.cos(a) * dist;
    if (world.ok ? world.ok(x, z) : true) {
      // keep it near home: past twice the home radius it lands back towards home instead
      const hx = b.home.x, hz = b.home.z, dh = Math.hypot(x - hx, z - hz), lim = Math.max(18, S.homeR * 2.5);
      const fx = dh > lim ? hx + (x - hx) / dh * lim : x, fz = dh > lim ? hz + (z - hz) / dh * lim : z;
      const s = world.ok && !world.ok(fx, fz) ? { x, z } : { x: fx, z: fz };
      fly(b, { x: s.x, y: world.groundY(s.x, s.z), z: s.z }, 'forage', scared ? undefined : 1.2);
      b.task = null;
      return;
    }
  }
  b.task = null;
}
/** fly to dest ({x, y, z, perch?}); then mode `after` */
export function fly(b, dest, after = null, hop) {
  b.mode = 'fly'; b.dest = dest; b.v = 0; b.legSwing = 0;
  if (after) b.after = after;
  takeOff(b, dest, hop != null ? { hop } : {});
}
