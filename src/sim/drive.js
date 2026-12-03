// The driving step, shared (2026-10-26): the per-vehicle profiles and src/busjack.js's driveVehicle, moved here so the
// very same arithmetic runs in the game (busjack.js re-exports everything and adds the mesh: poseVehicle and the Metro's
// sections, as hooks on env) and on the game server's room (server/: a driven car stepped against the pack's collision
// world). Pure: no three, no DOM, no audio; env carries what the world answers (col, walkable, groundY, decks) and what
// the game wants told (sfx, shake, onImpact, pose, sections).
import { profileFor } from '../vehicle-physics.js';

export const isBus = t => t === 'bus' || t === 'glider' || t === 'metro';   // (metro: the Brisbane Metro, src/metro/*)
export const clampA = (v, a) => Math.max(-a, Math.min(a, v));

// ------------------------------------------------------------------ driving profiles
// CAR_PROFILE reproduces the original constants of crime.js driveCar() exactly: the QPS pursuit units (which have no
// .profile) drive on it. Every vehicle YOU drive gets its own profile (src/vehicle-physics.js profileFor: per model /
// type top speed, acceleration, brakes, grip, mass; arcade wall response) or BUS_PROFILE.
export const CAR_PROFILE = Object.freeze({
  kind: 'car',
  maxV: 24, maxReverse: 7,            // m/s (~86 km/h flat out)
  accel: 7.5, accelCurve: 1,          // throttle accel * (1 - (v/maxV)^curve)
  reverseBrake: 12,                   // throttle while rolling backwards
  brake: 14, brakeRamp: 0,            // 0 = full brake force instantly
  reverseAccel: 4.5, coast: 1.6, handbrake: 9, handbrakeGrip: 1.7,
  wheelbase: 2.8, maxSteer: 0.6, steerFade: 0.35, steerFadeV: 60, steerRate: 6,
  rollMode: 'legacy', roll: 0.08,     // legacy: rotation.z = -steer * min(1, |v|/20) * roll
  bounce: 0.25, crashV: 8, probes: Object.freeze([-0.35, 0, 0.35]),
  mass: 1.5, hitKeep: 0.5, camDist: 0, camHeight: 0, seatZ: 0,
});
// Brisbane City Council Scania: ~85 km/h (Phase 2: was 61), still sluggish (0-50 in ~7 s), air brakes that bite hard
// once they build up, 6 m wheelbase (wide turning circle), rolls outward in corners, dives under braking.
export const BUS_PROFILE = Object.freeze({
  kind: 'bus', arcade: true,
  maxV: 23.6, maxReverse: 4,          // 23.6 m/s = 85 km/h
  accel: 2.1, accelCurve: 3,          // ~7 s to 50 km/h, ~17 s to 80
  reverseBrake: 6,
  brake: 8.5, brakeRamp: 1.8,         // pressure builds over ~0.55 s
  reverseAccel: 1.8, coast: 0.9, handbrake: 4.5, handbrakeGrip: 1.1,
  wheelbase: 6.0, maxSteer: 0.55, steerFade: 0.4, steerFadeV: 35, steerRate: 2.2, latAcc: 6.5,
  rollMode: 'physical', roll: 0.012, maxRoll: 0.075, rollRate: 3, pitch: 0.004, maxPitch: 0.035,
  bounce: 0.08, maxRebound: 1.2, crashV: 5, probes: Object.freeze([-0.42, -0.21, 0, 0.21, 0.42]),
  mass: 12, hitKeep: 0.93, camDist: 8, camHeight: 2.5, seatZ: 0.36, slipGrip: 7, yawDamp: 2.5, armour: 2.6,
});
// The Brisbane Metro (the unlocked one, src/metro/unlock.js): made FAST, for fun - 115 km/h flat out on the road (130
// hovering: src/metro/hover.js), and electric-quick off the line: 0-100 in ~7.5 s, a little behind a family car (a
// Camry ~5.6 s), nothing like the diesel Scania (~17 s to 80). Steering eases off with speed (the lock fades, latAcc
// caps the turn the tyres hold) so it stays drivable at the top end, and the handbrake (Space or Shift) swings the
// tail out for a drift, like any car's but heavier (FEEL). Heavy (the three sections ~28 t laden). You drive its FRONT
// section: the body (car.x / z / len) is the front section's, and the two behind follow its front axle's track
// (src/metro/articulate.js), as the real bus's steered rear axles make them - so where the front clears a corner, the
// rest of the bus does too (and they collide on their own: metroSectionsHit). The camera sits further back and higher.
// The Metro's chase camera (main.js updateCamera: the camera sits cam.dist + 3.6 + camDist behind the body - for the Metro
// the FRONT section's middle - and camHeight higher). Framed for the whole 24.3 m: ~15 m behind the tail and up over it, so
// the front section, the two bends and the road ahead all read (the Scania: camDist 8 for 12.2 m, ~0.66 x its length;
// the Metro ~1.07 x). A narrow view (a phone held upright that doesn't turn, a tall window: aspect under 1.3) pulls back
// `narrow` x further. Was 13 / 3.8: the camera sat over the rear sections, looking down their roof.
// overTrees: within 5 m of a street tree the camera rides up to this height over the ground (above the crowns: 95 % under
// 15.1 m, src/metro/hover.js) rather than sitting in the leaves.
export const METRO_CAM = Object.freeze({ dist: 26, height: 5.5, narrow: 1.15, overTrees: 16.5 });
export const METRO_FEEL = Object.freeze({ brakeTurn: 0.3, hbYaw: 1.0, hbSlip: 0.38, hbDecel: 0.55 });
export const METRO_PROFILE = Object.freeze({ ...BUS_PROFILE,
  maxV: 32, accel: 5.2, accelCurve: 2.6, reverseAccel: 2.4, maxReverse: 6, wheelbase: 6.2, maxSteer: 0.6, steerRate: 3.4,
  steerFade: 0.42, steerFadeV: 40, latAcc: 9.5, brake: 11, brakeRamp: 4, handbrake: 6.5, handbrakeGrip: 1.3, slipGrip: 8,
  mass: 25, hitKeep: 0.95, armour: 3, camDist: METRO_CAM.dist, camHeight: METRO_CAM.height, camNarrow: METRO_CAM.narrow, camOverTrees: METRO_CAM.overTrees, camZoom: true, seatZ: 0.3, feel: METRO_FEEL });
/** The profile a vehicle you drive gets: the bus profile, else the model's / type's (src/vehicle-physics.js). */
export function vehicleProfile(type, model) { return type === 'metro' ? METRO_PROFILE : isBus(type) ? BUS_PROFILE : profileFor(type, model) || CAR_PROFILE; }

// Steering lock available at speed v.
export function steerLimit(P, v) { return P.maxSteer - Math.min(P.steerFade, Math.abs(v) / P.steerFadeV); }
// ... and what the tyres hold: a profile's latAcc (m/s^2) caps the lock so that v^2 tan(steer) / wheelbase stays under
// it. At 140 km/h a sedan turns ~0.45 rad/s instead of 3.6 (the old car could flick sideways at any speed).
export function steerCap(P, v) {
  const lim = steerLimit(P, v);
  if (!P.latAcc) return lim;
  const v2 = v * v;
  if (v2 < 1) return lim;
  const c = Math.atan(P.latAcc * P.wheelbase / v2);
  return c < lim ? c : lim;
}

// Longitudinal acceleration for this frame (same branch order as the original driveCar).
export function longAccel(car, P, input, dt) {
  const { throttle, brake, handbrake } = input;
  const vmax = car.maxV || P.maxV;
  const want = brake && car.v > 0.5 ? 1 : 0;
  if (P.brakeRamp > 0) car.brakeP = want ? Math.min(1, (car.brakeP || 0) + dt * P.brakeRamp) : Math.max(0, (car.brakeP || 0) - dt * 5);
  else car.brakeP = want;
  let acc = 0;
  if (throttle) acc = car.v < 0 ? P.reverseBrake : P.accel * (1 - Math.pow(Math.max(0, car.v) / vmax, P.accelCurve));
  if (brake) acc = car.v > 0.5 ? -(car.brakeP >= 1 ? P.brake : P.coast + (P.brake - P.coast) * car.brakeP) : -P.reverseAccel;
  if (!throttle && !brake) acc = -Math.sign(car.v) * P.coast;
  if (handbrake) acc = -Math.sign(car.v) * P.handbrake;
  return acc;
}

// Profile-aware drop-in for crime.js driveCar(). env = { col, walkable?, groundY?, sfx?, shake?, decks? }.
// Vehicles have a level: car.y (base height). With env.decks (src/osm/decks.js) they climb the ramps onto the bridges
// and elevated roads (car.onDeck, car.deckRoad = the way they are on; car.elevated once clear of the street below),
// collide only with deck colliders and their own deck's barriers while up there, and a move that would leave the deck
// (no surface within a step) is undone like hitting a wall, so nothing ever drives off the edge.
const _p = { x: 0, z: 0 };
// street level under a vehicle (kerbs: 0.036); up a river bridge's raised span (src/osm/riverbridges.js, decks.js
// DK.riverBridges) its deck: the roadway itself, a walkway 0.036 over it as at street level
const _gyo = {};
// The deck whose colliders alone count for this vehicle: the one it is up on. At a ramp's foot (the deck less than 0.6 m
// over the street) it is at street level in every way that matters, so the street's colliders count too: the Metro
// drove into the Turbot St shopfronts from the flyover's foot, where only the deck's own barriers were tested (f0087).
export function deckFor(car, env) {
  if (!env.decks || !car.onDeck || !car.deckRoad) return null;
  return car.y - GY(env, car.x, car.z) > 0.6 ? car.deckRoad : null;
}
export const GY = (env, x, z) => {   // (exported: the dev collision view reads the same street level)
  const RB = env.decks && env.decks.riverBridges;
  if (RB && RB.maskAt(x, z)) { const o = RB.locate(x, z, _gyo, false); if (o && o.lift > 0.01) return o.c === 0 ? o.top : o.top - 0.084; }
  return env.groundY ? env.groundY(x, z) * 0.3 : 0;
};
export function vehicleHeight(car) { return car.ht || car.mesh?.userData?.height || (isBus(car.type) ? 3.1 : 1.6); }
// Bound scenery collision travel without updating the entire city more often.
// Keep the start of the complete move for the later vehicle-to-vehicle sweep.
export function driveVehicle(dt, car, input, env) {
  const pp = car.previousPose || (car.previousPose = { x: 0, z: 0, heading: 0 });
  const x = car.x, z = car.z, heading = car.heading;
  const P = car.profile || CAR_PROFILE;
  const speed = Math.abs(car.v || 0) + Math.abs(car.vs || 0) + Math.abs(P.accel || 0) * dt;
  const steps = Math.max(1, Math.ceil(dt / (1 / 60)), Math.ceil(speed * dt / 0.35));
  let hit = false;
  for (let i = 0; i < steps; i++) hit = driveVehicleStep(dt / steps, car, input, env) || hit;
  pp.x = x; pp.z = z; pp.heading = heading;
  return hit;
}
// ------------------------------------------------------------------ the player's handling (input.feel)
// Only YOUR car gets these (crime.js updateDriving sets input.feel); the police units, SERT and the AI traffic drive
// exactly as before. Per class (src/vehicle-physics.js profile cls; buses: 'bus'):
//   brakeTurn  braking at speed loads the front tyres: the grip cap on the steering (latAcc) rises by up to this share,
//              and the turn-in by a fifth of it, eased in over ~0.15 s (car.wt, the weight on the nose 0..1)
//   hbYaw      handbrake + steering at speed: the rear lets go, the car rotates up to this much faster (rad/s at full
//              lock) than its tyres would turn it, and its velocity lags (the difference becomes sideways slide, car.vs)
//   hbSlip     the slide angle (rad) at which that extra rotation stops: past it the car can't spin round
//   hbDecel    the handbrake's deceleration while sliding, as a share of the profile's (it slows, but you can hold a slide)
// Grip comes back as the slide scrubs off (slipGrip, m/s^2: x0.55 while the handbrake is held), so letting go of Space
// straightens the car out within ~1 s. Without the handbrake nothing here adds rotation: small inputs can't spin it.
export const FEEL = Object.freeze({
  sport:    Object.freeze({ brakeTurn: 0.55, hbYaw: 2.0, hbSlip: 0.75, hbDecel: 0.45 }),
  sedan:    Object.freeze({ brakeTurn: 0.5,  hbYaw: 1.8, hbSlip: 0.7,  hbDecel: 0.5 }),
  police:   Object.freeze({ brakeTurn: 0.5,  hbYaw: 1.85, hbSlip: 0.7, hbDecel: 0.5 }),
  suv:      Object.freeze({ brakeTurn: 0.42, hbYaw: 1.5, hbSlip: 0.6,  hbDecel: 0.55 }),
  ute:      Object.freeze({ brakeTurn: 0.36, hbYaw: 1.3, hbSlip: 0.55, hbDecel: 0.55 }),
  van:      Object.freeze({ brakeTurn: 0.28, hbYaw: 1.0, hbSlip: 0.45, hbDecel: 0.6 }),
  armoured: Object.freeze({ brakeTurn: 0.15, hbYaw: 0.55, hbSlip: 0.28, hbDecel: 0.7 }),
  bus:      Object.freeze({ brakeTurn: 0.12, hbYaw: 0.35, hbSlip: 0.2,  hbDecel: 0.8 }),
});
export const feelOf = P => P.feel || FEEL[P.kind === 'bus' ? 'bus' : P.cls] || FEEL.sedan;
const WT_RATE = 7, HB_FROM = 4, HB_FULL = 12;   // weight transfer 1/s; handbrake slide from 4 m/s, full by 12 m/s
function driveVehicleStep(dt, car, input, env) {
  const pp = car.previousPose || (car.previousPose = { x: 0, z: 0, heading: 0 });   // (reused: no allocation per frame)
  pp.x = car.x; pp.z = car.z; pp.heading = car.heading;
  const P = car.profile || CAR_PROFILE;
  const { throttle, brake, steerIn, handbrake } = input;
  const F = input.feel ? feelOf(P) : null;
  let lim = steerCap(P, car.v), turnIn = 1;
  if (F) {
    // braking (not the handbrake) at speed: the nose loads up and bites
    car.wt = (car.wt || 0) + ((brake && !handbrake && car.v > 3 ? 1 : 0) - (car.wt || 0)) * (1 - Math.exp(-WT_RATE * dt));
    if (car.wt > 0.01 && P.latAcc) {
      const v2 = car.v * car.v;
      if (v2 >= 1) lim = Math.min(steerLimit(P, car.v), Math.atan(P.latAcc * (1 + F.brakeTurn * car.wt) * P.wheelbase / v2));
      turnIn = 1 + 0.2 * F.brakeTurn * car.wt;
    }
  }
  const tgt = car.pull ? steerIn * lim + car.pull : steerIn * lim;   // car.pull: a bent wheel (vehicle-damage.js)
  car.steer += (tgt - car.steer) * Math.min(1, dt * P.steerRate);
  let acc = longAccel(car, P, input, dt);
  // the handbrake slide: how far the wheel is over (0..1 of the lock it has now) and how fast it's going
  const hbK = F && handbrake && car.v > HB_FROM ? Math.min(1, (car.v - HB_FROM) / (HB_FULL - HB_FROM)) : 0;
  const steerK = lim > 1e-3 ? Math.max(-1, Math.min(1, car.steer / lim)) : 0;
  if (hbK > 0 && Math.abs(steerK) > 0.15) acc = -P.handbrake * F.hbDecel;   // (sliding: it scrubs speed, but you can hold it)
  car.v += acc * dt;
  car.v = Math.max(-P.maxReverse, Math.min(car.maxV || P.maxV, car.v));
  if (!throttle && !brake && Math.abs(car.v) < 0.2) car.v = 0;
  const grip = F ? 1 : handbrake ? P.handbrakeGrip : 1;
  car.heading += (car.v / P.wheelbase) * Math.tan(car.steer) * grip * turnIn * dt;
  if (hbK > 0 && steerK !== 0) {
    // the rear lets go: extra rotation (fading out as the slide nears its limit), the velocity staying where it was
    const beta = Math.atan2(car.vs || 0, car.v), room = Math.max(0, Math.min(1, 1 - (beta * Math.sign(steerK)) / F.hbSlip));
    const dh = F.hbYaw * steerK * hbK * room * Math.min(1, room * 3) * dt;
    if (dh) {
      const h0 = car.heading, vs0 = car.vs || 0;
      const wx = Math.sin(h0) * car.v - Math.cos(h0) * vs0, wz = Math.cos(h0) * car.v + Math.sin(h0) * vs0;   // world velocity
      car.heading = h0 + dh;
      const f1x = Math.sin(car.heading), f1z = Math.cos(car.heading);
      car.v = wx * f1x + wz * f1z; car.vs = -wx * f1z + wz * f1x;     // the same velocity in the new frame
    }
  }
  // knocked by a crash (src/vehicle-physics.js): extra yaw (car.yawV, damped) and a sideways slide (car.vs, m/s, + =
  // to the right) that the tyres scrub off. Both 0 / unset in normal driving.
  if (car.yawV) { car.heading += car.yawV * dt; const y = car.yawV * Math.exp(-(P.yawDamp || 3.2) * dt); car.yawV = Math.abs(y) < 0.01 ? 0 : y; }
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  const DK = env.decks || null;
  if (!Number.isFinite(car.y)) { car.y = GY(env, car.x, car.z); car.onDeck = false; car.deckRoad = null; }
  const ox = car.x, oz = car.z;
  car.x += fx * car.v * dt; car.z += fz * car.v * dt;
  if (car.vs) {
    car.x -= fz * car.vs * dt; car.z += fx * car.vs * dt;
    const d = (handbrake ? 0.55 : 1) * (P.slipGrip || 11) * dt;
    car.vs = Math.abs(car.vs) <= d ? 0 : car.vs - Math.sign(car.vs) * d;
  }
  let hit = false, headOn = false, pushX = 0, pushZ = 0, hx = 0, hz = 0, hp = -1;
  // up on a deck only the deck colliders count (its barriers, piers of higher decks); the probes skip anything under 0.5 m
  const ht = vehicleHeight(car), deck = deckFor(car, env);
  for (const k of P.probes) { // front ... rear against buildings/poles
    const offset = clampA(car.len * k, Math.max(0, (car.len - car.wid) / 2));
    _p.x = car.x + fx * offset; _p.z = car.z + fz * offset;
    const bx = _p.x, bz = _p.z;
    if (env.col.resolve(_p, car.wid / 2, car.y + 0.5 + (car.lift || 0), ht - 0.5, deck)) {   // (car.lift: the Metro hovering over the low things)
      const px = _p.x - bx, pz = _p.z - bz, p2 = px * px + pz * pz;
      car.x += px; car.z += pz; pushX += px; pushZ += pz; hit = true;
      if (p2 > hp) { hp = p2; hx = bx; hz = bz; }                    // (the deepest probe: where it touched)
    }
  }
  if (DK) {
    // the surface under the new position: the deck it is on, a deck within a step of its level, or the street
    let y = DK.support(car.x, car.z, car.y, GY(env, car.x, car.z), deck);
    if (y === y && DK.hit < 0 && env.walkable && !env.walkable(car.x, car.z)) y = NaN;   // street level: river / buildings
    if (y !== y) { car.x = ox; car.z = oz; hit = headOn = true; y = DK.support(ox, oz, car.y, GY(env, ox, oz), deck); if (y !== y) { y = car.y; DK.hit = car.onDeck ? 0 : -1; } }
    car.onDeck = DK.hit >= 0;
    if (car.onDeck) { const rd = DK.segRoad(DK.hit); if (rd) car.deckRoad = rd; } else car.deckRoad = null;
    car.y = y;
    // ramp grade under the wheels (front / rear axle), eased so a joint between deck segments doesn't jolt the body
    let slope = 0;
    if (car.onDeck) {
      const s = Math.min(P.wheelbase, car.len * 0.6) / 2, rd = car.deckRoad;
      const yf = DK.support(car.x + fx * s, car.z + fz * s, y, GY(env, car.x + fx * s, car.z + fz * s), rd);
      const yr = DK.support(car.x - fx * s, car.z - fz * s, y, GY(env, car.x - fx * s, car.z - fz * s), rd);
      if (yf === yf && yr === yr) slope = Math.atan2(yf - yr, 2 * s);
    }
    car.slope = (car.slope || 0) + (slope - (car.slope || 0)) * Math.min(1, dt * 12);
    car.elevated = car.onDeck && y - (env.groundY ? env.groundY(car.x, car.z) : 0) > 1.2;
  } else {
    if (env.walkable && !env.walkable(car.x, car.z)) { car.x = ox; car.z = oz; hit = headOn = true; }
    car.y = GY(env, car.x, car.z); car.onDeck = false; car.elevated = false; car.slope = 0;
  }
  if (hit) {
    // how squarely it went in: head-on (or a raster / deck-edge stop) it bounces back as before; a glancing blow (< ~33
    // deg) scrapes: it keeps most of its speed and turns along the wall / barrier, instead of stopping dead every frame
    let into = 1;
    const pl = headOn ? 0 : Math.hypot(pushX, pushZ), nx = pl > 1e-6 ? pushX / pl : 0, nz = pl > 1e-6 ? pushZ / pl : 0;
    if (pl > 1e-6) { into = -(fx * nx + fz * nz) * (car.v < 0 ? -1 : 1); into = into < 0 ? 0 : into > 1 ? 1 : into; }
    // (the speed into it sets how big it sounds; at the car: src/audio.js plays it close when that is you)
    if (Math.abs(car.v) * into > P.crashV) { env.sfx?.crash(car.x, car.z, Math.abs(car.v) * into); env.shake?.(Math.min(1, Math.abs(car.v) * into / 20)); }
    const v0 = car.v;
    if (P.arcade) {
      // (Phase 2) the speed INTO the wall goes. Square on: it rolls back at most maxRebound m/s (it used to bounce back
      // at a quarter of its speed: 35 km/h backwards off a building at 140). At an angle it keeps what runs along the
      // wall and swings that way; a glancing blow is a scrape that costs little.
      if (pl <= 1e-6 || into > 0.92) car.v = -(car.v < 0 ? -1 : 1) * Math.min(Math.abs(car.v) * P.bounce, P.maxRebound ?? 2.5);
      else {
        car.v *= into > 0.55 ? 1 - into : 1 - 0.3 * into;
        const hn = fx * nx + fz * nz, tx = fx - hn * nx, tz = fz - hn * nz;   // heading projected onto the wall
        car.heading += Math.atan2(fz * tx - fx * tz, fx * tx + fz * tz) * (into > 0.55 ? 0.25 : 0.35);
      }
      if (car.vs) { const sn = (-fz * nx + fx * nz) * car.vs; if (sn < 0) car.vs *= 0.3; }   // a slide into the wall stops
      if (car.yawV) car.yawV *= 0.5;
    } else if (pl <= 1e-6 || into > 0.55) car.v *= 1 - (1 + P.bounce) * into;
    else {
      car.v *= 1 - 0.5 * into;
      const hn = fx * nx + fz * nz, hx = fx - hn * nx, hz = fz - hn * nz;   // heading projected onto the wall
      car.heading += Math.atan2(fz * hx - fx * hz, fx * hx + fz * hz) * 0.35;
    }
    // what it hit and how hard (src/vehicle-damage.js: dents, sparks along a scrape, crash damage)
    if (env.onImpact) {
      const sg = v0 < 0 ? -1 : 1;
      if (hp < 0) { hx = car.x + fx * car.len / 2 * sg; hz = car.z + fz * car.len / 2 * sg; }
      else { hx -= nx * car.wid / 2; hz -= nz * car.wid / 2; }
      env.onImpact(car, Math.abs(v0 - car.v), hx, hz, pl > 1e-6 ? -nx : fx * sg, pl > 1e-6 ? -nz : fz * sg, into, Math.abs(v0));
    }
  }
  car.accel = acc;
  if (env.pose) env.pose(car, P, dt, car.y, car.slope);                       // (the game: the mesh, the wheels, the hop, the roll - src/busjack.js poseVehicle)
  if (env.sections && car.type === 'metro') hit = env.sections(car, P, env, dt) || hit;   // (the Metro's rear sections against the city: busjack.js)
  return hit;
}
