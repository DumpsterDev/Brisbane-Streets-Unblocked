// Vehicle physics for the arcade driving (Phase 2): per-vehicle driving profiles and masses, momentum-conserving
// crash impulses, and the cars knocked out of the traffic ("wrecks") as simple rigid-body sliders.
//
// Driving (busjack.js driveVehicle runs every vehicle; these are the numbers it runs on)
//   profileFor(type, model) -> a frozen profile: sports EVs (Model 3, Seal, Model Y) are quickest, sedans / the cab /
//   the QPS cars next, SUVs, then the utes (heavier, softer rear: more squat and roll), the HiAce, the bus and the
//   BearCat. Top speeds 135-185 km/h for the road cars (0-100 in 3.6-9.5 s), the bus 85 km/h. latAcc caps the steering
//   lock by speed (v^2 tan(steer) / wheelbase <= latAcc), so the car stays controllable at 140 km/h. arcade: true
//   switches driveVehicle to the arcade wall response (lose the speed into the wall, keep the slide along it, roll back
//   at most maxRebound m/s: no big bounce back off a building at speed).
//   QPS pursuit units have no profile: busjack.js CAR_PROFILE, the original constants (crime.js caps their speed).
//
// Crashes (2D rigid bodies in the ground plane; heights only for show)
//   Every vehicle has a mass (MASS / MODEL_MASS, tonnes) and a yaw inertia (a box). A hit is one impulse at the contact
//   point along the contact normal, restitution 0.15 (0.06 when the closing speed is over 15 m/s: crashes are mostly
//   inelastic), with Coulomb friction (mu 0.35) along the contact: an off-centre or glancing hit spins both bodies.
//   The player's vehicle counts ARCADE.playerMass (2.4x) its mass: at 140 km/h you plough on through an ordinary car
//   (keeping ~60 % of your speed) while it is knocked away spinning; a bus or a BearCat still stops you.
//   The player's car itself stays a kinematic bicycle (busjack.js driveVehicle) with two extra states an impact sets:
//   car.vs (sideways slide, m/s, scrubbed off by the tyres) and car.yawV (extra yaw rate, rad/s, damped) - capped, so a
//   tap never spins you out.
//   Traffic cars are on rails: a contact closing faster than ARCADE.wakeV (2.5 m/s) knocks one out of the traffic into
//   a wreck; slower, it is a wall. Parked cars and abandoned cars are static colliders: one in the path of a car closing
//   faster than wakeV is woken first (its collider removed) and becomes a wreck too.
//
// Wrecks (the vehicle's own mesh, sliding): velocity, spin, braking/skidding friction (4.5 m/s^2 along, 9.5 across),
// angular friction, walls (bounce 0.2), each other and the traffic (chain reactions), people in the way (ragdolls).
// Big side hits on a light, tall car can roll it (roll about its long axis under gravity: back onto its wheels, onto
// its side or its roof; never more than ~1.3 m up); big hits hop it (<= 0.55 m). Once still: a static collider and an
// abandoned car (crime.S.abandoned: re-stealable if it is on its wheels and not burnt; else mesh.userData.wrecked).
//
// createCrash(ctx) is made by busjack.js (its ctx: player, world, walkable, groundY, sfx, shake, scene, traffic, crime,
// peds, riders, damage? (src/vehicle-damage.js), hurtPlayer?). Hot paths allocate nothing (scratch bodies, no closures).
import { boxContact, fitted, footprintInto, footprintRing, footprintPoints, sweptContact } from './vehicle-contact.js';

const G = 9.81;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const isBusType = t => t === 'bus' || t === 'glider' || t === 'metro';

export const ARCADE = Object.freeze({
  playerMass: 2.4,       // the player's vehicle counts this many times its mass against other vehicles (f0010: 1.6 -> 2.4,
                         // you lose a bit of speed in a hit; what you hit takes the knock)
  e: 0.15, eHard: 0.06,  // restitution; eHard above hardV (m/s closing)
  hardV: 15,
  mu: 0.35,              // body-on-body sliding friction
  wakeV: 2.5,            // m/s closing: a traffic / parked / abandoned car is knocked loose (slower: it's a wall)
  maxRebound: 2.5,       // m/s the player's car may roll back after a frontal hit on something heavier
  yawKick: 2.2,          // rad/s: the most one hit can add to the player's yaw
  wreckSpin: 5, wreckV: 32,
  hopFrom: 10, hopMax: 3.2,  // a wreck hops (m/s up) from a 10 m/s kick; 3.2 m/s = 0.52 m
  // A light bump (closing under bumpV) doesn't knock a traffic car out of the traffic: it is shoved along its lane,
  // stops with its hazards on for `hold` s, the driver honks / has a go at you, and it drives on. A car up on a raised
  // ramp / overpass is always shoved along its lane (never a wall, never a wreck falling off the deck). A knocked-out
  // car that settles upright and only lightly damaged (hp >= rejoinHp) near a lane it can take rolls back onto it after
  // `rejoinWait` s and drives on; wrecked / disabled ones stay (abandoned, towed later).
  bumpV: 8, hold: Object.freeze([2.5, 4.5]), disabledHp: 35,
  rejoinWait: Object.freeze([3.5, 6]), rejoinHp: 55, rejoinDist: 3.5, rejoinCos: 0.6, rejoinBlend: 1.2,
});
// ---------------------------------------------------------------- QPS pursuit tuning (src/crime.js unitAI)
// A pursuit unit drives busjack.js CAR_PROFILE with its own top speed. On its own that's ~110 km/h flat out at five
// stars, so the fastest cars (Model 3 185, Seal 180) simply drove away from any chase on a straight. Now:
//   - top speed by stars (base): 1-3 stars as before (18 + 2.6 per star), 4 and 5 a little more (~122 / 133 km/h);
//   - catch-up: from 3 stars, a unit that is well behind you (boostFrom m and more) AND out of your view (behind you,
//     off screen, round a building) gets a boost towards your own speed (+boostLead m/s, at most boostMaxV): it closes
//     the gap unseen and turns up in your mirrors, then drops back to its base speed once it's in view again - so a
//     straight is still where you can get away, but a 4-5 star chase never just ends because your car is quicker;
//   - cornering: it brakes for a corner from far enough ahead (cornerBrake m/s^2 along its route) to its corner speed,
//     which rises with the stars, and turns in harder (steerFade / steerRate), instead of crawling round at 6-10 m/s.
export const PURSUIT = Object.freeze({
  boostFrom: 60, boostSpan: 110,                 // m: boost starts / reaches full this far beyond boostFrom
  boostLead: 12, boostMaxV: 58,                  // m/s over your speed; the most it ever does (209 km/h, unseen)
  boostByStars: Object.freeze([0, 0, 0, 0.55, 0.7, 1]),   // (4 stars: a Model 3 flat out still edges away)
  cornerBrake: 9,                                // m/s^2 it brakes at for a corner ahead
});
/** top speed (m/s) of a pursuit unit at `stars` with no boost */
export function pursuitBaseV(stars) {
  const s = clamp(stars | 0, 0, 5);
  return 18 + s * 2.6 + (s >= 5 ? 6 : s >= 4 ? 3.5 : 0);
}
/** a unit's top speed this frame: d = its distance to you, inView = you could see it (your camera), playerV = your
 *  speed. -> { maxV, boost (0..1) } */
export function pursuitTop(stars, d, inView, playerV = 0, out = { maxV: 0, boost: 0 }) {
  const base = pursuitBaseV(stars), k = PURSUIT.boostByStars[clamp(stars | 0, 0, 5)] || 0;
  let b = 0;
  if (k > 0 && !inView && d > PURSUIT.boostFrom) b = k * clamp((d - PURSUIT.boostFrom) / PURSUIT.boostSpan, 0, 1);
  const target = Math.min(PURSUIT.boostMaxV, Math.max(base, Math.abs(playerV) + PURSUIT.boostLead));
  out.maxV = base + (target - base) * b; out.boost = b;
  return out;
}
/** how fast a unit takes a corner that turns `turn` rad, at `stars` (1-2 stars: the old 12 - 4 turn, at least 6) */
export function pursuitCornerV(stars, turn) {
  const s = clamp(stars | 0, 0, 5), extra = Math.max(0, s - 2);
  return Math.max(6 + extra * 1.2, 12 + extra * 1.6 - turn * (4 - extra * 0.4));
}
const PPROF = new Map();
/** the driving profile of a pursuit unit (base = busjack.js CAR_PROFILE): stronger pull at the top end, and from 3
 *  stars a sharper turn-in; boosting: more pull still */
export function pursuitProfile(base, stars, boost = 0) {
  const s = clamp(stars | 0, 0, 5), bb = boost > 0.05 ? 1 : 0, key = s * 2 + bb;
  let P = PPROF.get(key);
  if (P && P.base === base) return P.p;
  const extra = Math.max(0, s - 2);
  P = { base, p: Object.freeze({ ...base, accel: base.accel + extra * 0.6 + bb * 2.5, accelCurve: bb ? 3 : s >= 3 ? 2 : base.accelCurve,
    steerFade: base.steerFade - extra * 0.03, steerRate: base.steerRate + extra * 0.6, pursuit: s }) };
  PPROF.set(key, P);
  return P.p;
}
/** the speed limit (m/s) for the corners of a route ahead: path [[x, z]...] from index i, the unit at (x, z) with speed
 *  v; each point where the route bends (over the next ~12 m) caps the speed so it can brake to that corner's speed */
export function pursuitRouteLimit(path, i, x, z, v, stars) {
  let lim = Infinity, dist = 0, px = x, pz = z;
  const reach = v * v / (2 * PURSUIT.cornerBrake) + 20;
  for (let k = i; k < path.length - 1 && dist < reach; k++) {
    const p = path[k];
    dist += Math.hypot(p[0] - px, p[1] - pz);
    // direction in, and out over the next ~12 m
    const a1 = Math.atan2(p[0] - px, p[1] - pz);
    let j = k + 1; while (j < path.length - 1 && Math.hypot(path[j][0] - p[0], path[j][1] - p[1]) < 12) j++;
    const q = path[j], a2 = Math.atan2(q[0] - p[0], q[1] - p[1]);
    let turn = Math.abs(a2 - a1); if (turn > Math.PI) turn = 2 * Math.PI - turn;
    if (turn > 0.45 && Math.hypot(p[0] - px, p[1] - pz) > 0.5) {
      const cv = pursuitCornerV(stars, turn);
      lim = Math.min(lim, Math.sqrt(cv * cv + 2 * PURSUIT.cornerBrake * Math.max(0, dist - 4)));
    }
    px = p[0]; pz = p[1];
  }
  return lim;
}

// what a driver says after a bump (main.js points `line` at src/streetlines.js; these are the fallback)
export const CRASH_TALK = {
  line: null,
  lines: ['Oi! Watch where you\'re goin\'!', 'Learn to drive, ya dickhead!', 'Are you blind, mate?!', 'Mate! Look at me bumper!', 'You right?! Get off the road!'],
};

// ---------------------------------------------------------------- masses (t)
export const MASS = { hatch: 1.35, sedan: 1.6, taxi: 1.6, police: 1.75, police_suv: 1.9, suv: 1.85, ute: 2.2, van: 2.1,
  bus: 12, glider: 12, metro: 25, sert_bearcat: 9.5, sert_bearcat_marked: 9.5, scooter: 0.03 };
export const MODEL_MASS = { model3: 1.85, seal: 2.15, camry: 1.55, dolphin: 1.6, rav4: 1.7, modely: 2.0, atto3: 1.75,
  hilux: 2.15, ranger: 2.3, hilux_workmate: 1.9, hiace: 2.1, taxi_camry: 1.6, qps_camry: 1.75, qps_rav4: 1.85, bearcat: 9.5 };
/** tonnes: profile mass, else the model's, else the type's (1.5 for anything unknown) */
export function massOf(v) {
  if (!v) return 1.5;
  if (v.m > 0) return v.m;
  const P = v.profile;
  if (P && P.mass > 0 && P.kind !== 'car') return P.mass;
  const model = v.mesh?.userData?.model;
  return (model && MODEL_MASS[model]) || MASS[v.type] || (P && P.mass) || (v.bus || isBusType(v.type) ? 12 : 1.5);
}

// ---------------------------------------------------------------- driving profiles
// Per class: handling and feel. Per model / type: mass, top speed (km/h), accel (m/s^2 at rest; curve 3 keeps the pull
// strong to the top end: see the 0-100 / 0-140 table in tools/test_crashes.mjs).
const BASE = {
  kind: 'car', arcade: true, maxReverse: 8, accelCurve: 3, reverseBrake: 14, brakeRamp: 0, reverseAccel: 5, coast: 1.5,
  handbrake: 9, handbrakeGrip: 1.7, wheelbase: 2.8, maxSteer: 0.6, steerFade: 0.35, steerFadeV: 60, steerRate: 6.5,
  rollMode: 'physical', rollRate: 6, bounce: 0.12, maxRebound: ARCADE.maxRebound, crashV: 6, probes: Object.freeze([-0.35, 0, 0.35]),
  hitKeep: 0.5, camDist: 0, camHeight: 0, seatZ: 0, slipGrip: 11, yawDamp: 3.2, armour: 1,
};
const CLASS = {
  sport:  { brake: 15, latAcc: 19, steerRate: 7.5, roll: 0.0035, maxRoll: 0.035, pitch: 0.003, maxPitch: 0.025, slipGrip: 12 },
  sedan:  { brake: 14, latAcc: 17, roll: 0.0045, maxRoll: 0.045, pitch: 0.004, maxPitch: 0.03 },
  police: { brake: 15, latAcc: 18, steerRate: 7, roll: 0.004, maxRoll: 0.04, pitch: 0.0035, maxPitch: 0.028, armour: 1.25 },
  suv:    { brake: 13, latAcc: 15.5, roll: 0.006, maxRoll: 0.06, pitch: 0.005, maxPitch: 0.035, wheelbase: 2.75, slipGrip: 10.5 },
  ute:    { brake: 12, latAcc: 14, roll: 0.007, maxRoll: 0.07, pitch: 0.0075, maxPitch: 0.055, wheelbase: 3.1, steerRate: 5.5, slipGrip: 10, armour: 1.2 },
  van:    { brake: 11.5, latAcc: 12.5, roll: 0.008, maxRoll: 0.075, pitch: 0.006, maxPitch: 0.045, wheelbase: 2.6, steerRate: 5, slipGrip: 9.5, armour: 1.1 },
  armoured: { brake: 9, latAcc: 9, roll: 0.01, maxRoll: 0.05, pitch: 0.004, maxPitch: 0.03, wheelbase: 3.33, maxSteer: 0.55, steerRate: 3.6,
    handbrake: 6, handbrakeGrip: 1.2, bounce: 0.05, crashV: 5, maxReverse: 5, armour: 4, probes: Object.freeze([-0.4, -0.2, 0, 0.2, 0.4]) },
};
// top km/h, accel m/s^2 (0-100 / 0-140 s with curve 3), class
const MODEL_SPEC = {
  model3: [185, 8.05, 'sport'],          // 3.6 / 5.5
  seal: [180, 7.66, 'sport'],            // 3.8 / 5.9
  modely: [175, 6.96, 'sport'],          // 4.2 / 6.6
  camry: [165, 5.28, 'sedan'],           // 5.6 / 9.2
  taxi_camry: [160, 4.96, 'sedan'],      // 6.0 / 10.2
  atto3: [160, 5.32, 'suv'],             // 5.6 / 9.5
  dolphin: [150, 5.22, 'sedan'],         // 5.8 / 10.9
  rav4: [160, 4.8, 'suv'],               // 6.2 / 10.5
  ranger: [155, 4.41, 'ute'],            // 6.8 / 12.0
  hilux: [150, 4.21, 'ute'],             // 7.2 / 13.5
  hilux_workmate: [140, 3.61, 'ute'],    // 8.6 / (tops out at 140)
  hiace: [135, 3.32, 'van'],             // 9.5
  qps_camry: [175, 5.85, 'police'],      // 5.0 / 7.9
  qps_rav4: [165, 5.1, 'police'],        // 5.8 / 9.5
  bearcat: [115, 2.98, 'armoured'],      // 12
};
// the same by type (the vehicles.glb fallbacks, and any car whose model isn't listed)
const TYPE_SPEC = {
  sedan: [165, 5.28, 'sedan'], hatch: [150, 5.22, 'sedan'], suv: [160, 4.8, 'suv'], ute: [150, 4.21, 'ute'], van: [135, 3.32, 'van'],
  taxi: [160, 4.96, 'sedan'], police: [175, 5.85, 'police'], police_suv: [165, 5.1, 'police'],
  sert_bearcat: [115, 2.98, 'armoured'], sert_bearcat_marked: [115, 2.98, 'armoured'],
};
const PCACHE = new Map();
/** The driving profile of a vehicle type (model: mesh.userData.model, optional). null for types without one (buses:
 *  busjack.js BUS_PROFILE; unknown types). */
export function profileFor(type, model) {
  const ms = model && MODEL_SPEC[model], spec = ms || TYPE_SPEC[type];
  if (!spec) return null;
  const key = ms ? 'm:' + model : 't:' + type;
  let P = PCACHE.get(key);
  if (P) return P;
  const [top, accel, cls] = spec;
  P = Object.freeze({ ...BASE, ...CLASS[cls], cls, model: ms ? model : null, maxV: top / 3.6, accel,
    mass: (ms && MODEL_MASS[model]) || MASS[type] || 1.5, kind: cls === 'armoured' ? 'armoured' : 'car' });
  PCACHE.set(key, P);
  return P;
}
/** AI traffic: how hard a type pulls away (m/s^2, before the per-driver spread) and its cruising factor (heavier utes
 *  and vans are slower off the line; src/osm/traffic.js). */
export function trafficTraits(type, model) {
  const m = (model && MODEL_MASS[model]) || MASS[type] || 1.5;
  if (isBusType(type)) return { amax: 1.1, drv: 1 };
  const amax = clamp(2.15 - (m - 1.35) * 0.75, 1.2, 2.1);           // hatch 2.1 ... HiAce / ute ~1.55
  const drv = type === 'ute' || type === 'van' ? 0.94 : 1;
  return { amax, drv };
}
// The engine note src/audio.js plays for your car (its old |v| * 0.45 scale, ~1-11): a five-speed box, so the pitch
// climbs and drops back through the gears on the way to 185 km/h instead of screaming up in one long whine.
const GEARS = [0, 8, 16, 25, 34, 44, 70];   // m/s at the top of each gear
export function engineNote(car) {
  const v = Math.abs(car?.v || 0);
  if (!car || isBusType(car.type)) return v * 0.45;
  let g = 1; while (g < GEARS.length - 1 && v > GEARS[g]) g++;
  const f = (v - GEARS[g - 1]) / (GEARS[g] - GEARS[g - 1]), lo = g === 1 ? 1.2 : 5;
  return lo + (10.6 - lo) * Math.min(1, f);
}
/** Damage resistance (src/vehicle-damage.js divides crash damage by it). */
export function armourOf(v) {
  const P = v?.profile;
  if (P && P.armour) return P.armour;
  const t = v?.type || '';
  if (isBusType(t)) return 2.6;
  if (/bearcat/.test(t)) return 4;
  if (/police/.test(t)) return 1.25;
  if (t === 'ute') return 1.2;
  return 1;
}
const heightOf = v => v.ht || v.mesh?.userData?.height || (isBusType(v.type) ? 3.1 : /suv|ute|van/.test(v.type || '') ? 1.8 : 1.5);

// ---------------------------------------------------------------- the impulse
// Scratch rigid bodies (no allocation): m (t; Infinity = immovable), I (yaw inertia), position, velocity, yaw rate.
const mkBody = () => ({ m: 1, I: 1, x: 0, z: 0, vx: 0, vz: 0, w: 0 });
const BA = mkBody(), BB = mkBody();
const FA = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, FB = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
const CP = { x: 0, z: 0 };
/** contact point of two overlapping footprints a, b (normal n from a towards b, from boxContact): the middle of the
 *  deepest corner(s) of the box that runs into the other's face. Writes CP. */
export function contactPoint(a, b, nx, nz, out = CP) {
  if (fitted(a) || fitted(b)) return outlinePoint(a, b, nx, nz, out);
  // which box owns the separating face: the one whose axis is parallel to n
  const pa = Math.max(Math.abs(a.fx * nx + a.fz * nz), Math.abs(a.fz * nx - a.fx * nz));
  const pb = Math.max(Math.abs(b.fx * nx + b.fz * nz), Math.abs(b.fz * nx - b.fx * nz));
  const box = pb >= pa ? a : b, s = box === a ? 1 : -1;            // corners of `box` deepest along s*n
  let best = -Infinity, sx = 0, sz = 0, cnt = 0;
  for (let k = 0; k < 4; k++) {
    const e = k & 1 ? 1 : -1, g = k & 2 ? 1 : -1;
    const cx = box.x + box.fx * box.hl * e + box.fz * box.hw * g, cz = box.z + box.fz * box.hl * e - box.fx * box.hw * g;
    const d = (cx * nx + cz * nz) * s;
    if (d > best + 0.05) { best = d; sx = cx; sz = cz; cnt = 1; }
    else if (d > best - 0.05) { sx += cx; sz += cz; cnt++; if (d > best) best = d; }
  }
  out.x = sx / cnt; out.z = sz / cnt;
  return out;
}
// the same for fitted outlines (vehicle-contact.js footprintPoints): the face is the outline with an edge most nearly
// square to n; the point is the middle of the other outline's deepest vertices (within 5 cm) along n into it
const OPA = new Float64Array(64), OPB = new Float64Array(64);
function outlinePoint(a, b, nx, nz, out) {
  const na = footprintPoints(a, OPA), nb = footprintPoints(b, OPB);
  const align = (P, n) => { let m = 0; for (let i = 0; i < n; i++) { const j = i + 1 < n ? i + 1 : 0, ex = P[2 * j] - P[2 * i], ez = P[2 * j + 1] - P[2 * i + 1], l = Math.sqrt(ex * ex + ez * ez); if (l > 1e-6) m = Math.max(m, Math.abs(ez * nx - ex * nz) / l); } return m; };
  const aFace = align(OPA, na) >= align(OPB, nb);
  const P = aFace ? OPB : OPA, n = aFace ? nb : na, s = aFace ? -1 : 1;     // (b's vertices deepest along -n, a's along +n)
  let best = -Infinity;
  for (let i = 0; i < n; i++) best = Math.max(best, (P[2 * i] * nx + P[2 * i + 1] * nz) * s);
  let sx = 0, sz = 0, cnt = 0;
  for (let i = 0; i < n; i++) if ((P[2 * i] * nx + P[2 * i + 1] * nz) * s > best - 0.05) { sx += P[2 * i]; sz += P[2 * i + 1]; cnt++; }
  out.x = sx / cnt; out.z = sz / cnt;
  return out;
}
// A driven vehicle (busjack.js driveVehicle: kinematic bicycle + car.vs slide + car.yawV) as a body
function loadDriven(b, car, mass) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), vs = car.vs || 0, wb = car.profile?.wheelbase || 2.8;
  b.m = mass; b.I = mass * (car.len * car.len + car.wid * car.wid) / 12;
  b.x = car.x; b.z = car.z;
  b.vx = fx * car.v - fz * vs; b.vz = fz * car.v + fx * vs;          // right = (-fz, fx)
  b.w = (car.v / wb) * Math.tan(car.steer || 0) + (car.yawV || 0);
}
// back from the body: forward speed, slide, and the change in yaw rate as yawV (capped)
function storeDriven(b, car, w0, yawCap) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  car.v = b.vx * fx + b.vz * fz;
  const vs = -b.vx * fz + b.vz * fx;
  car.vs = Math.abs(vs) > 0.05 ? vs : 0;
  const yw = clamp((car.yawV || 0) + (b.w - w0), -yawCap, yawCap);
  car.yawV = Math.abs(yw) > 0.01 ? yw : 0;
}
function loadWreck(b, w) { b.m = w.m; b.I = w.I; b.x = w.x; b.z = w.z; b.vx = w.vx; b.vz = w.vz; b.w = w.spin; }
function storeWreck(b, w) {
  w.vx = b.vx; w.vz = b.vz; w.spin = clamp(b.w, -ARCADE.wreckSpin, ARCADE.wreckSpin);
  const sp = Math.hypot(w.vx, w.vz); if (sp > ARCADE.wreckV) { w.vx *= ARCADE.wreckV / sp; w.vz *= ARCADE.wreckV / sp; }
}
function loadRail(b, c) {                 // a traffic car on its lane: immovable, moving at its own speed
  b.m = Infinity; b.I = Infinity; b.x = c.x; b.z = c.z; b.vx = c.dx * c.v; b.vz = c.dz * c.v; b.w = 0;
}
/** One impulse between bodies A and B at (px, pz) along n (A -> B). Returns the closing speed at the contact (0: they
 *  are already separating, nothing done). Velocities of A and B are updated in place. */
export function impulse(A, B, px, pz, nx, nz, e = ARCADE.e, mu = ARCADE.mu) {
  const rax = px - A.x, raz = pz - A.z, rbx = px - B.x, rbz = pz - B.z;
  const vax = A.vx + A.w * raz, vaz = A.vz - A.w * rax, vbx = B.vx + B.w * rbz, vbz = B.vz - B.w * rbx;   // v + w k(r), k(r) = (rz, -rx)
  const rvx = vax - vbx, rvz = vaz - vbz, closing = rvx * nx + rvz * nz;
  if (!(closing > 0)) return 0;
  const iA = A.m === Infinity ? 0 : 1 / A.m, iB = B.m === Infinity ? 0 : 1 / B.m;
  const jA = A.I === Infinity ? 0 : 1 / A.I, jB = B.I === Infinity ? 0 : 1 / B.I;
  const ka = nx * raz - nz * rax, kb = nx * rbz - nz * rbx;
  const den = iA + iB + ka * ka * jA + kb * kb * jB;
  if (!(den > 0)) return 0;
  const j = (1 + e) * closing / den;
  IMP.dA = j * (iA + ka * ka * jA); IMP.dB = j * (iB + kb * kb * jB);
  A.vx -= j * nx * iA; A.vz -= j * nz * iA; A.w -= j * ka * jA;
  B.vx += j * nx * iB; B.vz += j * nz * iB; B.w += j * kb * jB;
  // friction along the contact (the relative sliding before the hit)
  let tx = rvx - closing * nx, tz = rvz - closing * nz;
  const tl = Math.hypot(tx, tz);
  if (tl > 1e-3 && mu > 0) {
    tx /= tl; tz /= tl;
    const ta = tx * raz - tz * rax, tb = tx * rbz - tz * rbx;
    const dt = iA + iB + ta * ta * jA + tb * tb * jB;
    const jt = Math.min(mu * j, tl / dt);
    A.vx -= jt * tx * iA; A.vz -= jt * tz * iA; A.w -= jt * ta * jA;
    B.vx += jt * tx * iB; B.vz += jt * tz * iB; B.w += jt * tb * jB;
  }
  return closing;
}
// (the last impulse: how much each body's contact point changed speed along the normal - the crush, which is what does
//  the damage: an off-centre hit spins a car rather than shoving it, but it is no softer for that)
export const IMP = { dA: 0, dB: 0 };
const restitution = closing => (closing > ARCADE.hardV ? ARCADE.eHard : ARCADE.e);

// ---------------------------------------------------------------- the manager
export function createCrash(ctx) {
  const wrecks = [];
  const player = ctx.player;
  const st = { crashT: -1e9, lineT: -1e9, crimeT: -1e9, pHitT: -1e9, stats: { wrecks: 0, woken: 0, settled: 0, rolled: 0, impacts: 0, maxH: 0, maxV: 0, bumps: 0, rejoined: 0 }, lastShout: null };
  const now = () => (typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000);
  const gy = (x, z) => (ctx.groundY ? ctx.groundY(x, z) * 0.3 : 0);   // street level under a vehicle (driveVehicle GY)
  const dmg = () => ctx.damage || null;

  // a vehicle (traffic car / parked / abandoned / police unit) becomes a sliding wreck; returns it
  function toWreck(o, from) {
    let w = o;
    const heading = o.heading != null ? o.heading : Math.atan2(o.dx ?? Math.sin(o.ry || 0), o.dz ?? Math.cos(o.ry || 0));
    const vx = o.dx != null && o.heading == null ? o.dx * (o.v || 0) : Math.sin(heading) * (o.v || 0);
    const vz = o.dz != null && o.heading == null ? o.dz * (o.v || 0) : Math.cos(heading) * (o.v || 0);
    if (from === 'abandoned') {                       // the same object (missions keep a reference): it slides, then is abandoned again
      if (o.box) { ctx.world?.col?.remove(o.box); o.box = null; }
      const ab = ctx.crime?.S?.abandoned; const i = ab ? ab.indexOf(o) : -1; if (i >= 0) ab.splice(i, 1);
    } else {
      w = { mesh: o.mesh, type: o.type, len: o.len, wid: o.wid, police: !!o.police || /police/.test(o.type || ''), box: null, steer: 0, v: 0 };
      if (from === 'traffic') { const cars = ctx.traffic?.cars; const i = cars ? cars.indexOf(o) : -1; if (i >= 0) cars.splice(i, 1); w.car = o; }   // (w.car: it may rejoin)
      else if (from === 'parked') {
        if (o.box) ctx.world?.col?.remove(o.box);
        const vis = ctx.traffic?.visual; const i = vis ? vis.indexOf(o) : -1; if (i >= 0) vis.splice(i, 1);
        if (o.mesh) o.mesh.visible = true;
      }
    }
    w.x = o.x; w.z = o.z; w.heading = heading; w.vx = vx; w.vz = vz; w.spin = 0; w.t = 0; w.from = from;
    w.y = Number.isFinite(o.y) && Math.abs(o.y) < 1 ? o.y : gy(o.x, o.z);
    w.m = massOf(o); w.ht = heightOf(o); w.I = w.m * (w.len * w.len + w.wid * w.wid) / 12;
    w.roll = 0; w.rollV = 0; w.hop = 0; w.hopV = 0; w.pitchK = 0; w.restT = 0; w.kickT = 0; w.age = 0;
    if (w.mesh) { w.mesh.rotation.order = 'YXZ'; w.mesh.userData.wreck = true; }
    wrecks.push(w);
    st.stats.wrecks++;
    // a full city of wrecks: the oldest still sliding settles where it is
    if (wrecks.length > 24) { const old = wrecks.shift(); settle(old); }
    return w;
  }

  // ---- response helpers
  // the kick a body got (Δv in its own frame): hop for big hits; a roll for big side hits on a light, tall vehicle
  // crush (IMP.dB) and n (the hit's direction into it): a hard hit square on its flank trips it even when most of the
  // shove went into spinning it
  function kickWreck(w, dvx, dvz, crush = 0, nx = 0, nz = 0) {
    const dv = Math.hypot(dvx, dvz);
    if (dv > ARCADE.hopFrom) w.hopV = Math.max(w.hopV, Math.min(ARCADE.hopMax, (dv - ARCADE.hopFrom) * 0.2));
    const fx = Math.sin(w.heading), fz = Math.cos(w.heading), lin = -dvx * fz + dvz * fx, side = -nx * fz + nz * fx;
    const lat = Math.abs(crush * side) > Math.abs(lin) ? crush * side : lin;
    const thr = w.m > 4 ? Infinity : 14 * (w.wid / Math.max(1, w.ht)) * Math.sqrt(w.m / 1.6);   // tall + light: lower (a sedan ~17.6 m/s sideways)
    // (rare: past the threshold it is a chance that grows with the hit - certain ~10 m/s over it)
    if (Math.abs(lat) > thr && Math.abs(w.roll) < 0.2 && Math.random() < (Math.abs(lat) - thr) / 10) {
      w.rollV = Math.sign(lat) * Math.min(9, 3 + (Math.abs(lat) - thr) * 0.5);   // + roll tips the roof to its right: the way it was shoved
      st.stats.rolled++;
    }
    w.kickT = Math.min(1, dv / 12);                 // body shake (visual)
  }
  function crashFx(x, z, closing, who) {
    const t = now();
    st.stats.impacts++;
    if (t - st.crashT > 0.25) {
      st.crashT = t;
      // (the closing speed sets how big it sounds: src/audio.js crash)
      if (who === 'player') { ctx.sfx?.crash?.(undefined, undefined, closing); ctx.shake?.(Math.min(1, closing / 14)); }
      else if (ctx.sfx?.crash) { try { ctx.sfx.crash(x, z, closing); } catch { /* fake sfx */ } }
    }
  }

  // ---- the player's vehicle vs the traffic, the wrecks (after the traffic moved; busjack.js update)
  function collidePlayer(car, P) {
    if (!car) return;
    const cars = ctx.traffic?.cars || [];
    const cy = Number.isFinite(car.y) ? car.y : gy(car.x, car.z);
    for (let i = cars.length - 1; i >= 0; i--) {
      const o = cars[i]; if (!o || o === car) continue;
      if (Math.abs((o.y || 0) - cy) > 2) continue;                    // up on a deck vs the street
      const c = sweptContact(car, o);
      if (c) hitRail(car, P, o, c);
    }
    if (cy > 2) return;                                               // wrecks lie in the street
    for (let i = 0; i < wrecks.length; i++) {
      const w = wrecks[i];
      const c = sweptContact(car, w);
      if (c) hitWreck(car, P, w, c);
    }
    // parked and abandoned cars at rest (one closing fast enough was woken by preDrive and is a wreck by now): their
    // colliders stop busjack's round probes, which a corner of your car passed by up to half a metre at an angle; your
    // outline swept against theirs stops it where the bodies touch
    const vis = ctx.traffic?.visual;
    if (vis) for (let i = vis.length - 1; i >= 0; i--) {
      const p = vis[i];
      if (Math.abs(p.x - car.x) > 12 || Math.abs(p.z - car.z) > 12) continue;
      SV.x = p.x; SV.z = p.z; SV.heading = p.heading != null ? p.heading : p.ry || 0; SV.len = p.len; SV.wid = p.wid; SV.mesh = p.mesh || null; SV.outline = p.outline || null;
      const c = sweptContact(car, SV);
      if (c) hitStatic(car, P, SV, c);
    }
    const ab = ctx.crime?.S?.abandoned;
    if (ab) for (let i = ab.length - 1; i >= 0; i--) {
      const a = ab[i];
      if (a === car || a.mesh === car.mesh || !(a.len > 0) || Math.abs(a.x - car.x) > 16 || Math.abs(a.z - car.z) > 16 || Math.abs((a.y || 0) - cy) > 1) continue;
      const c = sweptContact(car, a);
      if (c) hitStatic(car, P, a, c);
    }
  }
  const SV = { x: 0, z: 0, heading: 0, len: 1, wid: 1, mesh: null, outline: null };
  // your car against a vehicle at rest (immovable): placed at the first touch, the speed into it goes (no bounce), a
  // little friction along it - the gentle-touch wall of hitRail. (A hard hit on one preDrive doesn't wake - a mission
  // vehicle, a bus - was a wall to busjack's probes already: their wall response and damage.)
  function hitStatic(car, P, o, c) {
    placeAtContact(car, c, 1);
    footprintInto(FA, car); footprintInto(FB, o);
    contactPoint(FA, FB, c.nx, c.nz);
    loadDriven(BA, car, playerMass(car, P));
    BB.m = Infinity; BB.I = Infinity; BB.x = o.x; BB.z = o.z; BB.vx = 0; BB.vz = 0; BB.w = 0;
    const w0 = BA.w;
    slideAlong(car, BA.vx, BA.vz, c);                                 // (along its flank: sparks, the grind)
    if (impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, 0, 0.2) > 0) storeDriven(BA, car, w0, ARCADE.yawKick);
    car.previousPose = car.previousPose || { x: 0, z: 0, heading: 0 };
    car.previousPose.x = car.x; car.previousPose.z = car.z; car.previousPose.heading = car.heading;
  }
  // sliding along another vehicle's side (relative velocity rvx / rvz): sparks and the metal grind (vehicle-damage scrape)
  function slideAlong(car, rvx, rvz, c) {
    const D = dmg(); if (!D?.scrape) return;
    const vn = rvx * c.nx + rvz * c.nz, tx = rvx - vn * c.nx, tz = rvz - vn * c.nz, along = Math.hypot(tx, tz);
    if (along > 2.5) D.scrape(car, CP.x, CP.z, c.nx, c.nz, along);
  }
  const playerMass = (car, P) => (P?.mass > 0 && P.kind !== 'car' ? P.mass : massOf(car)) * ARCADE.playerMass;
  // place the driven car at its first touch (sweptContact), out of the other by the overlap (all of it on the car)
  function placeAtContact(car, c, share = 1) {
    car.x = c.x - c.nx * (c.depth + 0.005) * share; car.z = c.z - c.nz * (c.depth + 0.005) * share; car.heading = c.heading;
  }
  function hitRail(car, P, o, c) {
    placeAtContact(car, c, 1);
    footprintInto(FA, car); footprintInto(FB, o);
    contactPoint(FA, FB, c.nx, c.nz);
    const mA = playerMass(car, P);
    loadDriven(BA, car, mA); loadRail(BB, o);
    const w0 = BA.w;
    // closing at the contact point
    const rax = CP.x - BA.x, raz = CP.z - BA.z;
    const closing = (BA.vx + BA.w * raz - BB.vx) * c.nx + (BA.vz - BA.w * rax - BB.vz) * c.nz;
    if (!(closing > ARCADE.wakeV)) {                                 // a gentle touch: it's a wall, you stop against it
      slideAlong(car, BA.vx - BB.vx, BA.vz - BB.vz, c);
      if (closing > 0) { impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, 0, 0.2); storeDriven(BA, car, w0, ARCADE.yawKick); }
      car.previousPose = car.previousPose || { x: 0, z: 0, heading: 0 };
      car.previousPose.x = car.x; car.previousPose.z = car.z; car.previousPose.heading = car.heading;
      return;
    }
    // a light bump, or any hit on a car up on a raised ramp: shoved along its lane, it stays in the traffic
    if (o.y > 1 || closing < ARCADE.bumpV) { bumpRail(car, P, o, c, mA, w0, closing); return; }
    const w = toWreck(o, 'traffic');
    hitWreckBody(car, P, w, c, mA, w0, closing);
  }
  // A traffic car hit but kept on its lane: a body of its own mass that can only move along the lane (the impulse's
  // sideways part goes nowhere: it is held by its tyres), so you lose speed into it like hitting a real car, and it
  // is shoved ahead (hit from behind) or slowed (hit head-on). Then it stops with its hazards on (bumped()).
  function bumpRail(car, P, o, c, mA, w0, closing) {
    loadDriven(BA, car, mA);
    // its effective mass along the contact normal: it can only roll along its lane (d), so a hit square on its flank
    // meets the whole grip of its tyres (a wall), one from behind just its mass
    const m = massOf(o), nd = c.nx * o.dx + c.nz * o.dz, nd2 = Math.max(0.0225, nd * nd);
    BB.m = m / nd2; BB.I = Infinity; BB.x = o.x; BB.z = o.z; BB.vx = o.dx * o.v; BB.vz = o.dz * o.v; BB.w = 0;
    const a0x = BA.vx, a0z = BA.vz, vBefore = car.v;
    const cl = impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, restitution(closing), 0.1);
    if (!(cl > 0)) return;
    const crA = IMP.dA, crB = IMP.dB;
    storeDriven(BA, car, w0, ARCADE.yawKick);
    if (vBefore > 0 && car.v < -ARCADE.maxRebound) car.v = -ARCADE.maxRebound;
    if (vBefore < 0 && car.v > ARCADE.maxRebound) car.v = ARCADE.maxRebound;
    // its speed along the lane: the normal impulse j = crB * m_eff, of which (n . d) / m goes into rolling
    const dvAlong = Math.abs(nd) > 0.15 ? crB / nd : 0;
    o.v = clamp(o.v + dvAlong, 0, 30);
    const dAx = BA.vx - a0x, dAz = BA.vz - a0z;
    kickDriven(car, dAx, dAz);
    crashFx(CP.x, CP.z, cl, 'player');
    const D = dmg();
    if (D) { D.impact(car, Math.max(Math.hypot(dAx, dAz), crA), CP.x, CP.z, c.nx, c.nz, 'vehicle'); D.impact(o, crB, CP.x, CP.z, -c.nx, -c.nz, 'vehicle', 'player'); }
    if (cl > 3 && ctx.crime?.crime && st.crimeT < now() - 0.5) { st.crimeT = now(); ctx.crime.crime('crash', 0.3); }
    st.stats.bumps++;
    bumped(o);
    ctx.onCrash?.(car, { from: 'traffic', mesh: o.mesh, type: o.type, bumped: true }, cl);
    car.x -= c.nx * 0.01; car.z -= c.nz * 0.01;
    car.previousPose = car.previousPose || { x: 0, z: 0, heading: 0 };
    car.previousPose.x = car.x; car.previousPose.z = car.z; car.previousPose.heading = car.heading;
  }
  // ---- bumped traffic cars: hazards, a stop, then on their way (or, badly hurt, they stay: disabled)
  const bumps = [];                                                 // { c, t, hp }
  const rnd = (a, b) => a + Math.random() * (b - a);
  const lights = m => m?.userData?.lights || null;
  function bumped(o) {
    const hp = dmg()?.hpOf?.(o.mesh) ?? 100, L = lights(o.mesh);
    const raised = o.y > 1;
    if (hp < ARCADE.disabledHp && !raised && !isBusType(o.type)) {   // disabled: out of the traffic where it is (it stays)
      const w = toWreck(o, 'traffic'); w.vx = o.dx * o.v; w.vz = o.dz * o.v; w.noRejoin = true;
      if (L) L.hazard = true;
      return;
    }
    const hold = hp < ARCADE.disabledHp ? 25 : rnd(ARCADE.hold[0], ARCADE.hold[1]);
    let b = bumps.find(x => x.c === o);
    if (!b) { b = { c: o, t: 0, delay: 0 }; bumps.push(b); }
    // the driver brakes a moment later (shoved hard - up on a ramp - it rolls on a little first): then it is held
    // stopped (traffic.js c.dwell, a legit stop) for `hold` s
    b.delay = o.v > 6 ? 1.2 : 0.3; b.hold = isBusType(o.type) ? 0 : hold;
    b.t = b.delay + hold + 0.3; b.hp = hp;
    if (L) L.hazard = true;
  }
  function updateBumps(dt) {
    for (let i = bumps.length - 1; i >= 0; i--) {
      const b = bumps[i];
      b.t -= dt;
      if (b.delay > 0 && (b.delay -= dt) <= 0 && b.hold > 0) b.c.dwell = Math.max(b.c.dwell || 0, b.hold);
      if (b.t > 0) continue;
      bumps.splice(i, 1);
      const o = b.c, cars = ctx.traffic?.cars;
      if (!cars || !cars.includes(o)) continue;                      // (taken since: stolen, knocked out, recycled)
      const L = lights(o.mesh); if (L) L.hazard = false;
      driverHasAGo(o.x, o.z);
      st.stats.rejoined++;
    }
  }
  function driverHasAGo(x, z) {
    const p = player; if (!p || Math.hypot(x - p.x, z - p.z) > 45) return;
    try { ctx.sfx?.horn?.(x, z, false); } catch { /* fake sfx */ }
    if (Math.random() < 0.7) {
      let text = null;
      try { text = CRASH_TALK.line?.(x, z) || null; } catch { text = null; }
      text ||= CRASH_TALK.lines[Math.floor(Math.random() * CRASH_TALK.lines.length)];
      try { ctx.sfx?.say?.(text, { x, z, shout: true, who: 'driver' }); } catch { /* fake sfx */ }
      st.lastShout = text;
    }
  }
  // ---- knocked-out traffic cars that settled upright and barely hurt: back onto the lane and away
  const rejoin = [];                                                // { a (the abandoned entry), car (the traffic car), t, tries, blend }
  function queueRejoin(w, a) {
    if (w.from !== 'traffic' || !w.car || w.noRejoin || a.wrecked || isBusType(w.type)) return;
    if ((dmg()?.hpOf?.(w.mesh) ?? 100) < ARCADE.rejoinHp) return;
    rejoin.push({ a, car: w.car, t: rnd(ARCADE.rejoinWait[0], ARCADE.rejoinWait[1]), tries: 0, blend: null });
  }
  function updateRejoin(dt) {
    const T = ctx.traffic, RN = T?.RN, ab = ctx.crime?.S?.abandoned;
    for (let i = rejoin.length - 1; i >= 0; i--) {
      const r = rejoin[i], a = r.a, car = r.car;
      if (r.blend) {                                                // rolling back onto the lane
        const B = r.blend; B.t += dt;
        const k = Math.min(1, B.t / ARCADE.rejoinBlend), s = k * k * (3 - 2 * k);
        let dh = B.h1 - B.h0; if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
        const m = car.mesh;
        m.position.set(B.x0 + (B.x1 - B.x0) * s, B.y0 + (B.y1 - B.y0) * s, B.z0 + (B.z1 - B.z0) * s);
        m.rotation.set(0, B.h0 + dh * s, 0, 'YXZ');
        if (k >= 1) {
          rejoin.splice(i, 1);
          T.cars.push(car);
          car.v = 0; car.dwell = 0.5; car.stuckT = 0; car.retryT = 0;
          T._place(car, B.edge, B.s);
          const L = lights(m); if (L) { L.hazard = false; if (L.head === false) L.head = 'auto'; if (L.tail === false) L.tail = 'auto'; }
          m.userData.wreck = false;
          driverHasAGo(car.x, car.z);
          st.stats.rejoined++;
        }
        continue;
      }
      if (!ab || !ab.includes(a) || a.wrecked || a.mesh?.userData?.wrecked || a.mesh?.userData?.burnt || !RN?.nearestLanePoint || !T?._place) { rejoin.splice(i, 1); continue; }
      if ((r.t -= dt) > 0) continue;
      if ((dmg()?.hpOf?.(a.mesh) ?? 100) < ARCADE.rejoinHp || dmg()?.state?.(a.mesh)?.burning) { rejoin.splice(i, 1); continue; }
      const fx = Math.sin(a.heading), fz = Math.cos(a.heading);
      const ok = e => e.kind === 0 && e.car && !(e.ys || Math.abs(e.y0 || 0) > 1 || Math.abs(e.y1 || 0) > 1);
      const q = RN.nearestLanePoint(a.x, a.z, ARCADE.rejoinDist, null, ok);
      const ld = q ? RN.laneAt(q.edge, q.s) : null;
      if (!q || !ld || ld.dirx * fx + ld.dirz * fz < ARCADE.rejoinCos) { rejoin.splice(i, 1); continue; }   // facing the wrong way / off the road: stays
      // the lane must be clear round the spot
      let clear = true;
      for (const o of T.cars) if (Math.abs(o.x - q.x) < 7 && Math.abs(o.z - q.z) < 7) { clear = false; break; }
      if (clear && player?.driving && Math.hypot(player.driving.x - q.x, player.driving.z - q.z) < 6) clear = false;
      if (!clear) { if (++r.tries > 8) rejoin.splice(i, 1); else r.t = 1; continue; }
      ab.splice(ab.indexOf(a), 1);
      if (a.box) { ctx.world?.col?.remove(a.box); a.box = null; }
      const m = car.mesh;
      r.blend = { t: 0, x0: m.position.x, y0: m.position.y, z0: m.position.z, h0: a.heading, x1: q.x, z1: q.z,
        y1: (q.edge.y0 || 0), h1: Math.atan2(ld.dirx, ld.dirz), edge: q.edge.i, s: q.s };
      const L = lights(m); if (L) { if (L.head === false) L.head = 'auto'; if (L.tail === false) L.tail = 'auto'; }
    }
  }
  function hitWreck(car, P, w, c) {
    const mA = playerMass(car, P);
    // share the overlap by mass: the lighter one moves more
    const k = w.m / (w.m + mA);
    placeAtContact(car, c, k);
    w.x += c.nx * (c.depth + 0.005) * (1 - k); w.z += c.nz * (c.depth + 0.005) * (1 - k);
    loadDriven(BA, car, mA);
    hitWreckBody(car, P, w, c, mA, BA.w, -1);
  }
  function hitWreckBody(car, P, w, c, mA, w0, closing0) {
    footprintInto(FA, car); footprintInto(FB, w);
    contactPoint(FA, FB, c.nx, c.nz);
    loadDriven(BA, car, mA); loadWreck(BB, w);
    const v0x = BA.vx, v0z = BA.vz, b0x = BB.vx, b0z = BB.vz, vBefore = car.v;
    const rax = CP.x - BA.x, raz = CP.z - BA.z, rbx = CP.x - BB.x, rbz = CP.z - BB.z;
    const closing = closing0 >= 0 ? closing0 : (BA.vx + BA.w * raz - BB.vx - BB.w * rbz) * c.nx + (BA.vz - BA.w * rax - BB.vz + BB.w * rbx) * c.nz;
    const cl = impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, restitution(closing));
    if (cl > 0) {
      storeDriven(BA, car, w0, ARCADE.yawKick);
      if (vBefore > 0 && car.v < -ARCADE.maxRebound) car.v = -ARCADE.maxRebound;     // never a big bounce back
      if (vBefore < 0 && car.v > ARCADE.maxRebound) car.v = ARCADE.maxRebound;
      storeWreck(BB, w);
      const dAx = BA.vx - v0x, dAz = BA.vz - v0z, dBx = BB.vx - b0x, dBz = BB.vz - b0z;
      kickWreck(w, dBx, dBz, IMP.dB, c.nx, c.nz);
      kickDriven(car, dAx, dAz);
      const dvA = Math.max(Math.hypot(dAx, dAz), IMP.dA), dvB = Math.max(Math.hypot(dBx, dBz), IMP.dB);
      st.stats.maxV = Math.max(st.stats.maxV, Math.hypot(w.vx, w.vz));
      crashFx(CP.x, CP.z, cl, 'player');
      const D = dmg();
      if (D) { D.impact(car, dvA, CP.x, CP.z, c.nx, c.nz, 'vehicle'); D.impact(w, dvB, CP.x, CP.z, -c.nx, -c.nz, 'vehicle', 'player'); }
      // people aboard scream: your bus ploughing into a car, or your car ramming a bus wreck
      if (cl > 2.5 && isBusType(car.type)) ctx.riders?.panic?.(car.mesh, Math.min(2, cl / 6), 'crash');
      if (cl > 2.5 && isBusType(w.type)) ctx.riders?.panic?.(w.mesh, Math.min(2, cl / 6), 'ram');
      if (cl > 3 && ctx.crime?.crime && st.crimeT < now() - 0.5) { st.crimeT = now(); ctx.crime.crime('crash', 0.3); }
      ctx.onCrash?.(car, w, cl);
    }
    car.x -= c.nx * 0.01; car.z -= c.nz * 0.01;                      // (no visible gap)
    car.previousPose = car.previousPose || { x: 0, z: 0, heading: 0 };
    car.previousPose.x = car.x; car.previousPose.z = car.z; car.previousPose.heading = car.heading;
  }
  // a hit on a driven car: a short hop and a body jolt (poseVehicle shows them), nothing that changes where it drives
  function kickDriven(car, dvx, dvz) {
    const dv = Math.hypot(dvx, dvz);
    if (dv < 2) return;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const along = dvx * fx + dvz * fz, lat = -dvx * fz + dvz * fx;
    car.kickT = 1; car.kickP = clamp(-along * 0.006, -0.09, 0.09); car.kickR = clamp(lat * 0.006, -0.1, 0.1);
    if (dv > 9) car.hopV = Math.max(car.hopV || 0, Math.min(2.2, (dv - 9) * 0.15));
  }

  // ---- two driven cars (you and a police unit): both kinematic bicycles with a slide
  /** the player's car `car` against a unit `u` (both driven) given their contact c (from car to u) */
  function hitDriven(car, P, u, c, uShare = 0.5) {
    const mA = playerMass(car, P), mB = massOf(u);
    const k = mB / (mA + mB) * (uShare / 0.5);
    placeAtContact(car, c, Math.min(1, k));
    u.x += c.nx * (c.depth + 0.01) * (1 - Math.min(1, k)); u.z += c.nz * (c.depth + 0.01) * (1 - Math.min(1, k));
    footprintInto(FA, car); footprintInto(FB, u);
    contactPoint(FA, FB, c.nx, c.nz);
    loadDriven(BA, car, mA); loadDriven(BB, u, mB);
    const wa = BA.w, wb = BB.w, a0x = BA.vx, a0z = BA.vz, b0x = BB.vx, b0z = BB.vz, vBefore = car.v;
    const rax = CP.x - BA.x, raz = CP.z - BA.z, rbx = CP.x - BB.x, rbz = CP.z - BB.z;
    const closing = (BA.vx + BA.w * raz - BB.vx - BB.w * rbz) * c.nx + (BA.vz - BA.w * rax - BB.vz + BB.w * rbx) * c.nz;
    const cl = impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, restitution(closing));
    if (!(cl > 0)) return 0;
    const crA = IMP.dA, crB = IMP.dB;
    storeDriven(BA, car, wa, ARCADE.yawKick);
    storeDriven(BB, u, wb, 3);
    if (vBefore > 0 && car.v < -ARCADE.maxRebound) car.v = -ARCADE.maxRebound;
    const dAx = BA.vx - a0x, dAz = BA.vz - a0z, dBx = BB.vx - b0x, dBz = BB.vz - b0z;
    kickDriven(car, dAx, dAz); kickDriven(u, dBx, dBz);
    const D = dmg();
    if (D) { D.impact(car, Math.max(Math.hypot(dAx, dAz), crA), CP.x, CP.z, c.nx, c.nz, 'vehicle'); D.impact(u, Math.max(Math.hypot(dBx, dBz), crB), CP.x, CP.z, -c.nx, -c.nz, 'vehicle', 'player'); }
    crashFx(CP.x, CP.z, cl, 'player');
    car.previousPose = car.previousPose || { x: 0, z: 0, heading: 0 };
    car.previousPose.x = car.x; car.previousPose.z = car.z; car.previousPose.heading = car.heading;
    return cl;
  }
  /** an AI driven vehicle `u` (a unit, a BearCat) running into a traffic car o (rails) hard: o is knocked out of the
   *  traffic. Returns true when it was (u then carries on with the impulse's speed). */
  function ramTraffic(u, o, c) {
    if (o.y > 1) return false;
    footprintInto(FA, u); footprintInto(FB, o);
    contactPoint(FA, FB, c.nx, c.nz);
    const mA = massOf(u);
    loadDriven(BA, u, mA); loadRail(BB, o);
    const rax = CP.x - BA.x, raz = CP.z - BA.z;
    const closing = (BA.vx + BA.w * raz - BB.vx) * c.nx + (BA.vz - BA.w * rax - BB.vz) * c.nz;
    if (!(closing > 5)) return false;
    const w = toWreck(o, 'traffic');
    const k = w.m / (w.m + mA);
    u.x -= c.nx * (c.depth + 0.01) * k; u.z -= c.nz * (c.depth + 0.01) * k;
    w.x += c.nx * (c.depth + 0.01) * (1 - k); w.z += c.nz * (c.depth + 0.01) * (1 - k);
    loadDriven(BA, u, mA); loadWreck(BB, w);
    const w0 = BA.w, a0x = BA.vx, a0z = BA.vz, b0x = BB.vx, b0z = BB.vz;
    const cl = impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, restitution(closing));
    const crA = IMP.dA, crB = IMP.dB;
    storeDriven(BA, u, w0, 3); storeWreck(BB, w);
    if (u.v < -2) u.v = -2;
    kickWreck(w, BB.vx - b0x, BB.vz - b0z, crB, c.nx, c.nz); kickDriven(u, BA.vx - a0x, BA.vz - a0z);
    const D = dmg();
    if (D) { D.impact(u, Math.max(crA, Math.hypot(BA.vx - a0x, BA.vz - a0z)), CP.x, CP.z, c.nx, c.nz, 'vehicle'); D.impact(w, Math.max(crB, Math.hypot(BB.vx - b0x, BB.vz - b0z)), CP.x, CP.z, -c.nx, -c.nz, 'vehicle'); }
    if (cl > 5 && player && Math.hypot(u.x - player.x, u.z - player.z) < 80) crashFx(CP.x, CP.z, cl, 'ai');
    return true;
  }

  // ---- before the player's car moves: wake the parked / abandoned car it is about to hit hard (else it's a wall)
  const PRE = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
  function preDrive(car, dt) {
    if (!car || !(Math.abs(car.v) > ARCADE.wakeV) || car.elevated || (car.y || 0) > 1) return;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), step = car.v * Math.min(dt, 0.1) * 1.3;
    const vs = car.vs || 0;
    PRE.x = car.x + fx * step - fz * vs * dt; PRE.z = car.z + fz * step + fx * vs * dt; PRE.fx = fx; PRE.fz = fz;
    PRE.hl = car.len / 2 + 0.12; PRE.hw = car.wid / 2 + 0.08;
    const vx = fx * car.v - fz * vs, vz = fz * car.v + fx * vs;
    const reach = car.len + 7 + Math.abs(step);
    const vis = ctx.traffic?.visual;
    if (vis) for (let i = vis.length - 1; i >= 0; i--) {
      const p = vis[i];
      if (Math.abs(p.x - car.x) > reach || Math.abs(p.z - car.z) > reach) continue;
      wakeIf(p, 'parked', vx, vz);
    }
    const ab = ctx.crime?.S?.abandoned;
    if (ab) for (let i = ab.length - 1; i >= 0; i--) {
      const a = ab[i];
      if (a.mission || isBusType(a.type) || a === car) continue;
      if (Math.abs(a.x - car.x) > reach || Math.abs(a.z - car.z) > reach || Math.abs((a.y || 0) - (car.y || 0)) > 1) continue;
      wakeIf(a, 'abandoned', vx, vz);
    }
  }
  function wakeIf(o, from, vx, vz) {
    FB.x = o.x; FB.z = o.z;
    const h = o.heading != null ? o.heading : o.ry || 0;
    FB.fx = Math.sin(h); FB.fz = Math.cos(h); FB.hl = o.len / 2; FB.hw = o.wid / 2; FB.poly = null;   // (the wake test is box on box: preDrive's padding as it was)
    const c = boxContact(PRE, FB);
    if (!c || vx * c.nx + vz * c.nz < ARCADE.wakeV) return null;
    if (from === 'parked') o.heading = h;
    st.stats.woken++;
    const w = toWreck(o, from);
    w.vx = 0; w.vz = 0;
    return w;
  }

  // ---- the wrecks
  const _q = { x: 0, z: 0 };
  function step(dt) {
    if (!(dt > 0)) return;
    const col = ctx.world?.col;
    for (let i = wrecks.length - 1; i >= 0; i--) {
      const w = wrecks[i];
      w.t += dt; w.age += dt;
      let sp = Math.hypot(w.vx, w.vz);
      const upright = Math.abs(w.roll) < 0.6;
      // friction: braking / rolling along the body, skidding across it (on its side or roof: scraping both ways)
      if (sp > 0) {
        const fx = Math.sin(w.heading), fz = Math.cos(w.heading);
        const along = w.vx * fx + w.vz * fz, lat = -w.vx * fz + w.vz * fx;
        const aF = (upright ? 4.5 : 8) * dt, aL = (upright ? 9.5 : 8) * dt;
        const dA = Math.abs(along) <= aF ? along : Math.sign(along) * aF, dL = Math.abs(lat) <= aL ? lat : Math.sign(lat) * aL;
        w.vx -= fx * dA - fz * dL; w.vz -= fz * dA + fx * dL;
        sp = Math.hypot(w.vx, w.vz);
      }
      if (w.spin) { const a = (2.5 + Math.abs(w.spin) * 1.2) * dt; w.spin = Math.abs(w.spin) <= a ? 0 : w.spin - Math.sign(w.spin) * a; }
      const ox = w.x, oz = w.z;
      w.x += w.vx * dt; w.z += w.vz * dt; w.heading += w.spin * dt;
      // walls / buildings / the river
      if (col) {
        const fx = Math.sin(w.heading), fz = Math.cos(w.heading);
        let px = 0, pz = 0, hit = false;
        for (let k = -1; k <= 1; k += 2) {
          _q.x = w.x + fx * w.len * 0.35 * k; _q.z = w.z + fz * w.len * 0.35 * k;
          const bx = _q.x, bz = _q.z;
          if (col.resolve(_q, w.wid / 2, w.y + 0.5)) { w.x += _q.x - bx; w.z += _q.z - bz; px += _q.x - bx; pz += _q.z - bz; hit = true; }
        }
        if (ctx.walkable && !ctx.walkable(w.x, w.z)) { w.x = ox; w.z = oz; hit = true; px = -w.vx; pz = -w.vz; }
        if (hit) wallHit(w, px, pz, sp);
      }
      rollStep(w, dt);
      if (w.hopV || w.hop > 0) { w.hopV -= G * dt; w.hop += w.hopV * dt; if (w.hop <= 0) { w.hop = 0; w.hopV = w.hopV < -2 ? -w.hopV * 0.25 : 0; } }
      w.kickT = Math.max(0, w.kickT - dt * 2.5);
      pose(w, sp);
      if (sp > 3) runOver(w, sp);
      if (sp < 0.15 && Math.abs(w.spin) < 0.08 && w.t > 0.5 && w.rollV === 0 && w.hop === 0) { w.restT += dt; if (w.restT > 0.2) { wrecks.splice(i, 1); settle(w); } }
      else w.restT = 0;
    }
    // wreck on wreck, wreck on traffic / parked cars: chain reactions
    for (let i = 0; i < wrecks.length; i++) {
      const a = wrecks[i], sa = Math.abs(a.vx) + Math.abs(a.vz) + Math.abs(a.spin) * 2;
      if (sa < 0.5) continue;
      for (let j = 0; j < wrecks.length; j++) if (j !== i) wreckPair(a, wrecks[j]);
      const cars = ctx.traffic?.cars;
      if (cars) for (let k = cars.length - 1; k >= 0; k--) { const o = cars[k]; if (Math.abs(o.x - a.x) < 9 && Math.abs(o.z - a.z) < 9 && !(o.y > 1)) wreckRail(a, o); }
      if (sa > 4) {
        const vis = ctx.traffic?.visual;
        if (vis) for (let k = vis.length - 1; k >= 0; k--) { const p = vis[k]; if (Math.abs(p.x - a.x) < 9 && Math.abs(p.z - a.z) < 9) { footprintInto(PRE, a); const w = wakeIf(p, 'parked', a.vx, a.vz); if (w) wreckPair(a, w); } }
      }
    }
  }
  function wallHit(w, px, pz, sp) {
    const pl = Math.hypot(px, pz);
    if (pl < 1e-6) { w.vx *= 0.3; w.vz *= 0.3; w.spin *= 0.5; return; }
    const nx = px / pl, nz = pz / pl, vin = -(w.vx * nx + w.vz * nz);
    if (vin > 0) {
      w.vx += nx * vin * 1.2; w.vz += nz * vin * 1.2;                // the speed into the wall goes, a small bounce
      w.vx *= 0.85; w.vz *= 0.85; w.spin = w.spin * 0.6 + (Math.random() - 0.5) * Math.min(2, vin * 0.15);
      if (vin > 5) { crashFx(w.x - nx * w.wid / 2, w.z - nz * w.wid / 2, vin, 'ai'); dmg()?.impact(w, vin * 1.2, w.x - nx * w.wid / 2, w.z - nz * w.wid / 2, -nx, -nz, 'wall'); }
    }
  }
  // roll about the long axis: the centre of mass rides on the lowest edge (W|sin| + H|cos|); gravity tips it back onto
  // its wheels, or over onto its side / roof once it is past the edge; a landing on a face bounces, or rests
  const QP = Math.PI / 2;
  function rollStep(w, dt) {
    if (!w.rollV && !w.roll) return;
    const W = w.wid / 2, H = w.ht / 2, k2 = 4 / 3 * (W * W + H * H);
    const s = Math.sin(w.roll), c = Math.cos(w.roll);
    const dh = W * c * (s >= 0 ? 1 : -1) - H * s * (c >= 0 ? 1 : -1);
    w.rollV += -G * dh / k2 * dt;
    w.rollV *= Math.exp(-0.5 * dt);
    const prev = w.roll;
    w.roll += w.rollV * dt;
    const b0 = Math.floor(prev / QP), b1 = Math.floor(w.roll / QP);
    if (b0 !== b1) {                                                // crossed a face: landed on it
      const face = Math.max(b0, b1) * QP, av = Math.abs(w.rollV);
      if (av > 6) w.rollV *= 0.6;                                    // rolling over: it carries on, slower
      else if (av > 1.6) { w.roll = face; w.rollV *= -0.3; }
      else { w.roll = face; w.rollV = 0; }
      if (av > 1.6) dmg()?.impact(w, av * 1.5, w.x, w.z, 0, 0, 'roll');
    } else if (Math.abs(w.rollV) < 0.05 && Math.abs(w.roll - Math.round(w.roll / QP) * QP) < 0.02) { w.roll = Math.round(w.roll / QP) * QP; w.rollV = 0; }
    if (w.roll > Math.PI) w.roll -= 2 * Math.PI; else if (w.roll < -Math.PI) w.roll += 2 * Math.PI;
  }
  function comHeight(w) { const W = w.wid / 2, H = w.ht / 2; return W * Math.abs(Math.sin(w.roll)) + H * Math.abs(Math.cos(w.roll)); }
  function pose(w, sp) {
    const m = w.mesh; if (!m) return;
    const H = w.ht / 2, s = Math.sin(w.roll), c = Math.cos(w.roll), ch = Math.cos(w.heading), sh = Math.sin(w.heading);
    const lift = comHeight(w) - H * c + w.hop;                       // the mesh origin is at its wheels' contact
    m.position.set(w.x + H * s * ch, w.y + lift, w.z - H * s * sh);
    const shake = w.kickT * 0.06 * Math.sin(w.t * 38);
    m.rotation.order = 'YXZ';
    m.rotation.set(shake * 0.5, w.heading, w.roll + shake + Math.sin(w.t * 20) * 0.03 * Math.min(1, sp / 8));
    const rise = comHeight(w) - H + w.hop;                          // (the harness: how far its centre of mass rose)
    if (rise > st.stats.maxH) st.stats.maxH = rise;
  }
  function wreckPair(a, b) {
    if (Math.abs(a.x - b.x) > 9 || Math.abs(a.z - b.z) > 9) return;
    footprintInto(FA, a); footprintInto(FB, b);
    const c = boxContact(FA, FB); if (!c) return;
    const k = b.m / (a.m + b.m);
    a.x -= c.nx * (c.depth + 0.005) * k; a.z -= c.nz * (c.depth + 0.005) * k;
    b.x += c.nx * (c.depth + 0.005) * (1 - k); b.z += c.nz * (c.depth + 0.005) * (1 - k);
    footprintInto(FA, a); footprintInto(FB, b);
    contactPoint(FA, FB, c.nx, c.nz);
    loadWreck(BA, a); loadWreck(BB, b);
    const a0x = BA.vx, a0z = BA.vz, b0x = BB.vx, b0z = BB.vz;
    const cl = impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, 0.2);
    if (!(cl > 0)) return;
    const crA = IMP.dA, crB = IMP.dB;
    storeWreck(BA, a); storeWreck(BB, b);
    if (cl > 4) {
      kickWreck(b, BB.vx - b0x, BB.vz - b0z, crB, c.nx, c.nz);
      const D = dmg(); if (D) { D.impact(a, Math.max(crA, Math.hypot(BA.vx - a0x, BA.vz - a0z)), CP.x, CP.z, c.nx, c.nz, 'vehicle'); D.impact(b, Math.max(crB, Math.hypot(BB.vx - b0x, BB.vz - b0z)), CP.x, CP.z, -c.nx, -c.nz, 'vehicle'); }
      if (cl > 6) crashFx(CP.x, CP.z, cl, 'ai');
    }
  }
  function wreckRail(a, o) {
    footprintInto(FA, a); footprintInto(FB, o);
    const c = boxContact(FA, FB); if (!c) return;
    contactPoint(FA, FB, c.nx, c.nz);
    loadWreck(BA, a); loadRail(BB, o);
    const rax = CP.x - BA.x, raz = CP.z - BA.z;
    const closing = (BA.vx + BA.w * raz - BB.vx) * c.nx + (BA.vz - BA.w * rax - BB.vz) * c.nz;
    if (closing > ARCADE.wakeV + 1) {
      const w = toWreck(o, 'traffic');
      wreckPair(a, w);
      return;
    }
    // too slow to knock it loose: the wreck stops against it
    a.x -= c.nx * (c.depth + 0.005); a.z -= c.nz * (c.depth + 0.005);
    if (closing > 0) { impulse(BA, BB, CP.x, CP.z, c.nx, c.nz, 0.1); storeWreck(BA, a); }
  }
  // a wreck sliding into people: the same ragdoll as any vehicle (peds, QPS on foot, you)
  function runOver(w, sp) {
    const list = ctx.peds?.list, fx = Math.sin(w.heading), fz = Math.cos(w.heading), hl = w.len / 2 + 0.25, hw = w.wid / 2 + 0.25;
    if (list && ctx.peds.hit) for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.down > 0 || Math.abs(p.x - w.x) > 7 || Math.abs(p.z - w.z) > 7) continue;
      const rx = p.x - w.x, rz = p.z - w.z, lz = rx * fx + rz * fz, lx = -rx * fz + rz * fx;
      if (Math.abs(lz) > hl || Math.abs(lx) > hw) continue;
      ctx.peds.hit(p, { vx: w.vx, vz: w.vz, mass: w.m }, 1.2);   // (1.2 s down when no ragdoll is free, was 3: getting up is quick)
      ctx.peds.scare?.(p.x, p.z, 20);
    }
    if (player && !player.driving && player.down <= 0 && player.hp > 0 && Math.abs(player.x - w.x) < 7 && Math.abs(player.z - w.z) < 7 &&
        !(Number.isFinite(w.y) && Number.isFinite(player.y) && Math.abs(player.y - w.y) > 1.6)) {   // (at its level: f0025)
      const rx = player.x - w.x, rz = player.z - w.z, lz = rx * fx + rz * fz, lx = -rx * fz + rz * fx;
      if (Math.abs(lz) < hl && Math.abs(lx) < hw && now() - st.pHitT > 1.5) { st.pHitT = now(); ctx.hurtPlayer?.(8 + sp * 2.5, w.x, w.z, 'car'); }
    }
  }
  function settle(w) {
    if (!w) return;
    st.stats.settled++;
    const upright = Math.abs(w.roll) < 0.3;
    if (w.mesh) {
      w.mesh.userData.wreck = false;
      if (!upright) w.mesh.userData.wrecked = true;
      if (upright) { w.mesh.rotation.z = 0; w.mesh.rotation.x = 0; w.hop = 0; pose(w, 0); }
    }
    const ring = footprintRing(w);
    const b = ctx.world?.col?.addPoly ? ctx.world.col.addPoly(ring, w.y + (upright ? 1.5 : 1.2), w.y - 0.5) : null;
    const a = w.from === 'abandoned' ? w : { mesh: w.mesh, len: w.len, wid: w.wid, type: w.type, police: w.police, steer: 0 };
    a.x = w.x; a.z = w.z; a.y = w.y; a.heading = w.heading; a.v = 0; a.box = b; a.t = 0; a.wrecked = !upright;
    const ab = ctx.crime?.S?.abandoned;
    if (ab) ab.push(a); else settledLocal.push(a);                 // abandoned cars can be re-stolen and get towed later
    if (upright && ab) queueRejoin(w, a);                           // (barely hurt and by its lane: it drives off again)
    ctx.onSettle?.(a, w);
  }
  const settledLocal = [];                                          // (no crime.S: the Node harnesses)
  function updateSettled(dt) {
    for (let i = settledLocal.length - 1; i >= 0; i--) {
      const s = settledLocal[i]; s.t += dt;
      if (s.t > 60 && player && Math.hypot(s.x - player.x, s.z - player.z) > 120) { ctx.scene?.remove?.(s.mesh); ctx.world?.col?.remove(s.box); settledLocal.splice(i, 1); }
    }
  }

  // ---- an explosion at (x, z): everything within r is pushed away (kicked loose, spun, hopped)
  function blast(x, z, r, power) {
    const push = (o, from) => {
      const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz);
      if (d > r || d < 0.01) return null;
      const k = power * (1 - d / r) / Math.sqrt(massOf(o) / 1.5);
      if (k < 0.8) return null;
      const w = from === 'wreck' ? o : toWreck(o, from);
      w.vx += dx / d * k; w.vz += dz / d * k; w.spin += (Math.random() - 0.5) * k * 0.4;
      w.hopV = Math.max(w.hopV, Math.min(4.5, k * 0.45));
      if (k > 6 && w.m < 4 && Math.random() < 0.5) w.rollV = (Math.random() < 0.5 ? -1 : 1) * Math.min(7, k * 0.6);
      w.kickT = 1;
      return w;
    };
    for (let i = wrecks.length - 1; i >= 0; i--) push(wrecks[i], 'wreck');
    const cars = ctx.traffic?.cars; if (cars) for (let i = cars.length - 1; i >= 0; i--) if (!(cars[i].y > 1)) push(cars[i], 'traffic');
    const vis = ctx.traffic?.visual; if (vis) for (let i = vis.length - 1; i >= 0; i--) { const p = vis[i]; if (Math.abs(p.x - x) < r && Math.abs(p.z - z) < r) { p.heading = p.ry || 0; push(p, 'parked'); } }
    const ab = ctx.crime?.S?.abandoned; if (ab) for (let i = ab.length - 1; i >= 0; i--) { const a = ab[i]; if (!a.mission && !isBusType(a.type) && Math.abs(a.x - x) < r && Math.abs(a.z - z) < r) push(a, 'abandoned'); }
    // driven vehicles (you, the units): a shove sideways / along and a jolt
    const drv = o => {
      const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz);
      if (d > r || d < 0.01) return;
      const k = power * 0.6 * (1 - d / r) / Math.sqrt(massOf(o) / 1.5);
      const fx = Math.sin(o.heading), fz = Math.cos(o.heading);
      o.v += (dx * fx + dz * fz) / d * k;
      o.vs = (o.vs || 0) + (-dx * fz + dz * fx) / d * k;
      o.yawV = clamp((o.yawV || 0) + (Math.random() - 0.5) * k * 0.3, -2.5, 2.5);
      kickDriven(o, dx / d * k, dz / d * k);
    };
    if (player?.driving) drv(player.driving);
    const units = ctx.crime?.S?.units; if (units) for (const u of units) drv(u);
  }

  function update(dt) { step(dt); updateSettled(dt); updateBumps(dt); updateRejoin(dt); }
  // AI traffic brakes for the sliding wrecks (busjack.js obstacles)
  function obstacles(list) { for (const w of wrecks) list.push({ x: w.x, z: w.z, r: w.wid / 2 + 0.2, kind: 'wreck' }); }
  /** the wreck / traffic car / parked car whose mesh this is (null if none) */
  function ownerOf(mesh) {
    for (const w of wrecks) if (w.mesh === mesh) return { o: w, from: 'wreck' };
    for (const c of ctx.traffic?.cars || []) if (c.mesh === mesh) return { o: c, from: 'traffic' };
    for (const p of ctx.traffic?.visual || []) if (p.mesh === mesh) return { o: p, from: 'parked' };
    for (const a of ctx.crime?.S?.abandoned || []) if (a.mesh === mesh) return { o: a, from: 'abandoned' };
    return null;
  }
  return { wrecks, collidePlayer, hitDriven, ramTraffic, preDrive, update, step, settle, toWreck, blast, obstacles, ownerOf, stats: st.stats,
    get settled() { return settledLocal; }, get bumps() { return bumps; }, get rejoining() { return rejoin; }, get lastShout() { return st.lastShout; } };
}
