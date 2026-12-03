// Steal the bus: per-vehicle driving profiles, the bus hijack event (passengers pile out, the driver
// bails on the right-hand side), pneumatic doors on B, a deep air horn, a diesel rumble, and heavy-vehicle
// shoves (a 12 t bus bulldozes a 1.5 t car; buildings still stop it).
//
// Wiring (see BUSJACK_PATCH.md): crime.js imports { vehicleProfile, driveVehicle, isBus, busHorn } and
// calls busjack.onJack() when a bus is taken; main.js creates the manager with createBusjack(ctx) and
// calls update(dt) once per frame after traffic has moved.
import { Human } from './people.js';
import { Voices } from './voices.js';
import { AudioLog } from './audiolog.js';
import { setBusDoors, animateVehicleWheels } from './assets.js';
import { profileFor, createCrash, MASS as VMASS } from './vehicle-physics.js';
import { sight } from './sight.js';
import { createHover } from './metro/hover.js';
import { metroSectionWorld } from './metro/articulate.js';   // the unlocked Metro's hover (src/metro/unlock.js)
import { TOUCH, LITE } from './device.js';

/** the Metro's hover key (desktop; the phone: the HOVER button, src/touch.js). F: a punch on foot, nothing in a vehicle. */
export const HOVER_KEY = 'KeyF';
export const HINT_KEY = 'brisvegas.metro.hints';
/** the n-th time in (0 = the first): the hint the first three times, then every fifth */
export const showHint = n => n < 3 || n % 5 === 0;
// isBus: src/sim/drive.js (re-exported below)

// ------------------------------------------------------------------ driving: src/sim/drive.js (shared with the game server)
// The profiles and the step live there; this module adds what only the game has - the mesh (poseVehicle) and the Metro's
// rear sections - as hooks on env, set once on the caller's env object (crime.js driveEnv, the tests' { col }).
export { CAR_PROFILE, BUS_PROFILE, METRO_CAM, METRO_FEEL, METRO_PROFILE, vehicleProfile, steerLimit, steerCap, longAccel, deckFor, GY, vehicleHeight, FEEL, feelOf, isBus } from './sim/drive.js';
import { driveVehicle as simDriveVehicle, clampA as simClampA, BUS_PROFILE, METRO_PROFILE, vehicleProfile, deckFor, vehicleHeight } from './sim/drive.js';   // (what this module still uses itself)
import { isBus } from './sim/drive.js';
const clampA = simClampA;
// Place the mesh. Cars keep the original lean; buses roll outward from lateral g and pitch under accel/brake.
// slope (rad, + = nose up): the grade of a deck ramp under the vehicle (driveVehicle keeps it in car.slope).
export function poseVehicle(car, P, dt, y, slope = car.slope || 0) {
  const m = car.mesh; if (!m) return;
  animateVehicleWheels(m, car.v, car.steer, dt);
  // a big hit hops the body (car.hopV, m/s up: src/vehicle-physics.js kickDriven); it lands with a small bounce
  if (car.hopV || car.hopY) {
    car.hopV = (car.hopV || 0) - 9.81 * dt; car.hopY = (car.hopY || 0) + car.hopV * dt;
    if (car.hopY <= 0) { car.hopY = 0; car.hopV = car.hopV < -1.5 ? -car.hopV * 0.25 : 0; }
  }
  m.position.set(car.x, car.hopY ? y + car.hopY : y, car.z);
  m.rotation.order = 'YXZ';                                          // heading, then pitch, then roll (local axes)
  if (P.rollMode !== 'physical') m.rotation.set(-slope, car.heading, -car.steer * Math.min(1, Math.abs(car.v) / 20) * P.roll);
  else {
    const aLat = car.v * car.v * Math.tan(car.steer) / P.wheelbase;   // + = turning left
    const k = Math.min(1, dt * P.rollRate);
    car.roll = (car.roll || 0) + (clampA(aLat * P.roll, P.maxRoll) - (car.roll || 0)) * k;
    car.pitch = (car.pitch || 0) + (clampA(-(car.accel || 0) * P.pitch, P.maxPitch) - (car.pitch || 0)) * k;
    m.rotation.set(car.pitch - slope, car.heading, car.roll);
  }
  m.userData.metro?.drive?.(car, dt);   // (a Brisbane Metro: the sections behind on the front axle's track)
  // the jolt of a crash (car.kickP / kickR, rad): pitched and rolled away from the hit, settling over ~0.4 s
  if (car.kickT > 0) {
    if (dt > 0) car.kickT = Math.max(0, car.kickT - dt * 2.5);
    const k = car.kickT * car.kickT * Math.cos((1 - car.kickT) * 9);
    m.rotation.x += (car.kickP || 0) * k; m.rotation.z += (car.kickR || 0) * k;
  }
}

const metroSections = (car, P, env, dt) => (car.mesh?.userData?.metro ? metroSectionsHit(car, P, env, dt) : false);
/** Profile-aware drop-in for crime.js driveCar(): src/sim/drive.js driveVehicle with the game's mesh hooks. env = { col,
 *  walkable?, groundY?, sfx?, shake?, decks?, onImpact? } (see sim/drive.js for the deck rules). */
export function driveVehicle(dt, car, input, env) {
  if (!env.pose) { env.pose = poseVehicle; env.sections = metroSections; }
  return simDriveVehicle(dt, car, input, env);
}
// The Metro's middle and rear sections against buildings, walls, poles, decks' barriers and parked cars (env.col: the
// same colliders and the same probe test as the front section's in driveVehicleStep, five probes along each section,
// at its level - hovering, over the low things). The two follow the front's track, so they only meet something the
// front just squeezed past, swinging wide reversing, or knocked sideways: the whole bus is pushed clear (the track it
// follows moved with it) and loses the speed into the wall as a bus does. Allocation-free; every driving sub-step.
const _sw = { x: 0, z: 0, heading: 0, hl: 1, hw: 1 }, SEC_PROBES = [-1, -0.5, 0, 0.5, 1];   // (x (half length - radius): end to end)
const _p = { x: 0, z: 0 };   // (metroSectionsHit's probe; src/sim/drive.js keeps its own)
export function metroSectionsHit(car, P, env, dt = 0) {
  const g = car.mesh, R = g.userData.metro;
  if (!R.secs || !env.col) return false;
  const ht = vehicleHeight(car), deck = deckFor(car, env), y0 = car.y + 0.5 + (car.lift || 0);
  let px = 0, pz = 0, n = 0;
  for (let k = 1; k < 3; k++) {
    metroSectionWorld(g, k, _sw);
    const fx = Math.sin(_sw.heading), fz = Math.cos(_sw.heading), r = _sw.hw, reach = Math.max(0, _sw.hl - r);
    for (let i = 0; i < SEC_PROBES.length; i++) {
      const o = SEC_PROBES[i] * reach;
      _p.x = _sw.x + fx * o + px; _p.z = _sw.z + fz * o + pz;
      const bx = _p.x, bz = _p.z;
      if (env.col.resolve(_p, r, y0, ht - 0.5, deck)) { px += _p.x - bx; pz += _p.z - bz; n++; }
    }
  }
  if (!n) return false;
  const pl = Math.hypot(px, pz);
  if (pl < 1e-6) return false;
  // the whole bus moves clear: the body, its mesh, and the track the sections follow (src/metro/articulate.js shift)
  car.x += px; car.z += pz; R.shift?.(px, pz);
  if (g.position) { g.position.x = car.x; g.position.z = car.z; }
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), nx = px / pl, nz = pz / pl;
  // the speed into it (the push points out of the wall): that much of the velocity goes, as a bus's does
  const vx = fx * car.v - fz * (car.vs || 0), vz = fz * car.v + fx * (car.vs || 0), into = -(vx * nx + vz * nz);
  if (into > 0) {
    const sp = Math.abs(car.v), along = fx * nx + fz * nz;          // (how much of the forward speed points into it)
    car.v += into * (1 + (P.bounce || 0)) * along;
    if (Math.abs(car.v) > sp) car.v = Math.sign(car.v) * sp;
    if (car.vs) { const sn = (-fz * nx + fx * nz) * car.vs; if (sn < 0) car.vs *= 0.3; }
    if (into > P.crashV) { env.sfx?.crash(car.x, car.z, into); env.shake?.(Math.min(1, into / 20)); }
    if (env.onImpact && into > 1) env.onImpact(car, into, _p.x, _p.z, -nx, -nz, Math.min(1, into / Math.max(1, sp)), sp);
  }
  R.drive(car, dt);
  return true;
}

// ------------------------------------------------------------------ collision helpers
// Oriented boxes {x, z, fx, fz, hl, hw}: (fx,fz) unit forward, hl/hw half length/width.
export function obbOverlap(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const axes = [a.fx, a.fz, a.fz, -a.fx, b.fx, b.fz, b.fz, -b.fx];
  for (let i = 0; i < 8; i += 2) {
    const ax = axes[i], az = axes[i + 1];
    const ra = a.hl * Math.abs(a.fx * ax + a.fz * az) + a.hw * Math.abs(a.fz * ax - a.fx * az);
    const rb = b.hl * Math.abs(b.fx * ax + b.fz * az) + b.hw * Math.abs(b.fz * ax - b.fx * az);
    if (Math.abs(dx * ax + dz * az) > ra + rb) return false;
  }
  return true;
}
// Oriented box of a driven vehicle {x, z, heading, len, wid}.
export const vehicleBox = v => ({ x: v.x, z: v.z, fx: Math.sin(v.heading), fz: Math.cos(v.heading), hl: v.len / 2, hw: v.wid / 2 });
// Is point (x,z) inside the vehicle's footprint grown by pad? (circle checks are far too loose for a 12.5 m bus)
export function inVehicleBox(v, x, z, pad = 0) {
  const rx = x - v.x, rz = z - v.z, s = Math.sin(v.heading), c = Math.cos(v.heading);
  return Math.abs(rx * s + rz * c) < v.len / 2 + pad && Math.abs(rx * c - rz * s) < v.wid / 2 + pad;
}
// Impulse between a heavy body (mass M, velocity vA) and a lighter one (m, vB) along unit normal n (A -> B).
export function collisionImpulse(M, vA, m, vB, n, e = 0.35) {
  const vrel = (vA.x - vB.x) * n.x + (vA.z - vB.z) * n.z;
  if (vrel <= 0) return null;
  const j = (1 + e) * vrel / (1 / M + 1 / m);
  return { j, vrel, dvA: j / M, dvB: j / m };
}
export const MASS = VMASS;   // (tonnes per type: src/vehicle-physics.js, with the per-model masses)

// ------------------------------------------------------------------ sounds (use the game's Sfx context)
// Deep air horn: A2 major triad, starts a touch flat and "blooms" up to pitch like a real air horn.
export function busHorn(sfx, dur = 0.75) {
  const C = sfx?.ctx; if (!C) return;
  AudioLog.sfx('bus air horn', { category: 'Buses' });
  const t = C.currentTime, peak = 0.16;
  const out = C.createGain();
  out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(peak, t + 0.04);
  out.gain.setValueAtTime(peak, t + dur); out.gain.linearRampToValueAtTime(0, t + dur + 0.14);
  const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 0.9;
  lp.connect(out); out.connect(sfx.master);
  for (const [f, type, g] of [[110, 'sawtooth', 0.5], [138.6, 'sawtooth', 0.42], [164.8, 'square', 0.22]]) {
    const o = C.createOscillator(), og = C.createGain();
    o.type = type; o.frequency.setValueAtTime(f * 0.94, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.09);
    og.gain.value = g; o.connect(og); og.connect(lp);
    o.start(t); o.stop(t + dur + 0.2);
  }
  sfx.noise?.(0.12, 0.08, 900, 'bandpass', t, 1.2); // air valve
}
// Pneumatic door / air-brake hiss.
export function airHiss(sfx, big = false) {
  if (!sfx?.ctx) return;
  AudioLog.sfx(big ? 'bus air brakes / doors (big hiss)' : 'bus air brakes / doors (hiss)', { category: 'Buses' });
  const t = sfx.ctx.currentTime;
  sfx.noise(big ? 0.8 : 0.5, big ? 0.16 : 0.12, 3200, 'highpass', t, 0.7);
  sfx.noise(big ? 1.1 : 0.8, 0.05, 5500, 'bandpass', t + 0.06, 0.5);
}
// A passer-by screams: a real voice (src/voices.js scream), after a startled beat. (It was a formant-filtered sawtooth,
// which sounded like an alien.) Nothing until the real screams are ready.
export function scream(sfx, x, z, female = Math.random() < 0.5) {
  if (!sfx?.ctx) return;
  setTimeout(() => Voices.scream(x, z, female), Math.random() * 150);
}

// ------------------------------------------------------------------ text
const pick = a => a[Math.floor(Math.random() * a.length)];
const rnd = (a, b) => a + Math.random() * (b - a);
export const BUS_HUD = { brand: 'STOLEN · Brisbane City Council bus', route: '199 WEST END' };
export const BUS_PROMPT = 'E — hijack this Brisbane City Council bus (+★★)';
export const METRO_HUD = 'Brisbane Metro', METRO_PROMPT = 'E — hijack this Brisbane Metro (+★★)';
const DRIVER_LINES = [
  'Bus driver: "Oi! That\'s council property, ya clown!"',
  'Bus driver: "I\'ve got a timetable to keep, mate!"',
  'Bus driver: "You can\'t drive a bus on a car licence!"',
  'Bus driver: "Not again! Second time this month!"',
];
const RADIO_LINES = [
  'Police radio: "All units, a Brisbane City Council bus has been stolen in the CBD. Yes, a whole bus."',
  'Police radio: "Be advised, suspect is driving a council bus. Sign reads 199 West End. It is not in service."',
  'Police radio: "All units, stolen council bus in the CBD."',
];
const ABOARD_LINES = [
  'Passenger: "Excuse me, is this still the 199?"',
  'Passenger: "I\'m gonna be so late for work!"',
  'Passenger: "Can you at least drop me at South Bank?"',
  'Passenger: "I tapped on and everything!"',
];
const WRECK_LINES = ['Driver: "MY CAR!"', 'Driver: "Are you kidding me?! That was a BUS!"', 'Driver: "Oi! I just got it detailed!"'];
const DRIVER_LOOK = () => ({
  skin: pick([0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b]), hair: pick([0x2a1d14, 0x3b2616, 0x6b4a2b, 0x777777]),
  shirt: 0x8fb4d8, longSleeve: false, pants: 0x1f2a44, shoes: 0x151515, hairStyle: 'short', female: Math.random() < 0.3,
});

// ------------------------------------------------------------------ manager
// ctx: { scene, player, keys, sfx, subtitle, toast, world, groundY?, walkable?, traffic (getter), peds (getter),
//        crime (getter: { S, crime() }), radio (getter, optional), shake?, Human?, setBusDoors?,
//        riders (getter, optional: src/busriders.js, the people seated in the buses; main.js makes it, with this
//        manager's wrecks and pileOut; without it a hijacked bus has 2-5 random passengers, as before),
//        damage (getter, optional: src/vehicle-damage.js), hurtPlayer? }
// The crashes themselves (your vehicle into the traffic, the wrecks sliding, settling into abandoned cars) are
// src/vehicle-physics.js createCrash, made here with this ctx: .crash
export function createBusjack(ctx) {
  const HumanC = ctx.Human || Human, doorsFn = ctx.setBusDoors || setBusDoors;
  const { player } = ctx;
  const gy = (x, z) => (ctx.groundY ? ctx.groundY(x, z) : 0);
  const people = [], timers = [];
  const st = { crashT: -1e9, lineT: -1e9, aboardT: 8, lastBus: null, diesel: null, sign: null, lime: null, style: false };
  const later = (sec, fn) => timers.push({ t: sec, fn });
  const say = (text, secs, speak) => ctx.subtitle?.(text, secs, speak);
  const crash = createCrash({
    get player() { return ctx.player; }, get world() { return ctx.world; }, get walkable() { return ctx.walkable; }, get groundY() { return ctx.groundY; },
    get sfx() { return ctx.sfx; }, get shake() { return ctx.shake; }, get scene() { return ctx.scene; }, get traffic() { return ctx.traffic; },
    get crime() { return ctx.crime; }, get peds() { return ctx.peds; }, get riders() { return ctx.riders; }, get damage() { return ctx.damage; },
    get hurtPlayer() { return ctx.hurtPlayer; },
    // your bus ploughing into the traffic: the driver you hit has something to say about it
    onCrash(car, w, closing) {
      const t = performance.now() / 1000;
      if (closing > 2.5 && isBus(car.type) && w.from === 'traffic' && t - st.lineT > 6) { st.lineT = t; say(pick(WRECK_LINES), 2.2); }
    },
  });
  const wrecks = crash.wrecks;

  // bus-local (lx: +left/kerb side, lz: +front) -> world
  const local = (car, lx, lz) => {
    const c = Math.cos(car.heading), s = Math.sin(car.heading);
    return { x: car.x + lx * c + lz * s, z: car.z - lx * s + lz * c };
  };
  // exit points: door leaves of the Scania (matrixWorld translation) or fixed offsets on the procedural bus
  function doorPoints(car) {
    const out = [], left = { x: Math.cos(car.heading), z: -Math.sin(car.heading) };
    for (const d of car.mesh?.userData?.doors || []) {
      if (!d.obj?.matrixWorld) continue;
      d.obj.updateWorldMatrix?.(true, false);
      const e = d.obj.matrixWorld.elements;
      if (!out.some(p => Math.hypot(p.x - e[12], p.z - e[14]) < 1.5)) out.push({ x: e[12] + left.x * 0.7, z: e[14] + left.z * 0.7 });
    }
    if (!out.length) for (const lz of [car.len / 2 - 1.3, -0.5]) out.push(local(car, car.wid / 2 + 0.7, lz));
    return { pts: out, left };
  }
  function spawn(kind, x, z, dirx, dirz, delay, look) {
    people.push({ kind, x, z, dirx, dirz, delay, look, t: 0, h: null, run: false, runSpeed: rnd(5.2, 6.8), exitT: kind === 'driver' ? 0.35 : 0.55, screamT: rnd(0.2, 1), fx: dirx, fz: dirz, female: look?.female ?? Math.random() < 0.5 });
  }
  function disembark(car) {
    const n = car.passengers || 0; if (!n) return;
    car.passengers = 0;
    const looks = ctx.riders?.disembark(car.mesh) || [];         // the ones who were sitting there (none: random people)
    const { pts, left } = doorPoints(car);
    for (let i = 0; i < n; i++) { const p = pts[i % pts.length]; spawn('passenger', p.x, p.z, left.x, left.z, 0.15 + i * 0.35, looks[i]); }
    ctx.peds?.scare?.(car.x, car.z, 25);
  }
  // A bus knocked out of the traffic into a wreck: everyone aboard gets out and runs (src/busriders.js decides when).
  function pileOut(v, looks, driver) {
    const car = { mesh: v.mesh, x: v.x, z: v.z, len: v.len, wid: v.wid, heading: v.heading ?? Math.atan2(v.dx, v.dz) };
    const { pts, left } = doorPoints(car);
    looks.forEach((look, i) => { const p = pts[i % pts.length]; spawn('passenger', p.x, p.z, left.x, left.z, 0.1 + i * 0.3, look); });
    if (driver) {
      const seat = local(car, -(car.wid / 2 + 0.5), car.len / 2 - 1.8), right = { x: -Math.cos(car.heading), z: Math.sin(car.heading) };
      spawn('driver', seat.x, seat.z, right.x, right.z, 0.25, driver);
    }
    ctx.peds?.scare?.(car.x, car.z, 25);
  }

  // Called by crime.enterCar() instead of ejectDriver()/crime('theft') when the traffic vehicle is a bus.
  function onJack(c, car) {
    car.profile = vehicleProfile(car.type);
    const M = car.mesh?.userData?.metro;
    if (M) {   // a Metro: from here on its body is the front section (src/metro/model.js drive)
      const A = M.anchors, zf = (A.nose + A.bellows[0][0]) / 2;
      car.x += Math.sin(car.heading) * zf; car.z += Math.cos(car.heading) * zf; car.len = A.nose - A.bellows[0][0];
    }
    // the bus's own riders (src/busriders.js): the seated driver bails, the seated passengers scream and stay aboard
    const j = ctx.riders?.onJack(car.mesh);
    car.passengers = j ? j.passengers : 2 + Math.floor(Math.random() * 4);          // (no riders drawn: 2-5)
    const atStop = (c.dwell ?? 0) > 0 || (car.mesh?.userData?.doorP ?? 0) > 0.3;
    car.doorsWant = atStop;
    // the driver bails out of the cab on the right (RHD), then legs it
    const seat = local(car, -(car.wid / 2 + 0.5), car.len / 2 - 1.8), right = { x: -Math.cos(car.heading), z: Math.sin(car.heading) };
    const dLook = j?.driverLook || DRIVER_LOOK();
    spawn('driver', seat.x, seat.z, right.x, right.z, 0.1, dLook);
    if (atStop) disembark(car);
    // wanted +2 (wanted == ceil(heat), so lift heat to exactly wanted + 2)
    const cr = ctx.crime;
    if (cr?.crime) { const S = cr.S || { wanted: 0, heat: 0 }; cr.crime('bus theft', Math.max(2, S.wanted + 2 - S.heat)); }
    ctx.subtitle?.(pick(DRIVER_LINES), 3, true, null, { female: !!dLook.female, age: dLook.age });   // (the voice follows the driver: a woman driving gets a woman's voice)
    // (the bus's own route, src/bus-routes.js: "Sign reads 412 UQ Lakes", not always the 199)
    const rt = c.route || car.mesh?.userData?.busRoute, line = pick(RADIO_LINES).replace('199 West End', rt ? `${rt.num} ${rt.dest}` : '199 West End');
    later(3.2, () => { say(line, 4.5); ctx.radio?.scannerEvent?.(line); });
    if (!atStop && car.passengers) later(1.6, () => say('Passengers: "That\'s not the driver!"', 1.8, false));
    st.aboardT = 12;
  }

  function toggleDoors() {
    const car = player.driving; if (!car || !isBus(car.type)) return false;
    if (Math.abs(car.v) >= 0.5) { say('Stop the bus before you open the doors.', 1.5, false); return true; }
    car.doorsWant = !car.doorsWant; airHiss(ctx.sfx);
    return true;
  }

  // ---- your vehicle vs the traffic and the wrecks: src/vehicle-physics.js (crash.collidePlayer / crash.update). A 12 t
  // bus bulldozes a 1.5 t car and barely slows; a car at 140 km/h knocks an ordinary car flying and keeps ~60 % of its
  // speed; wrecks slide, spin, settle and become abandoned cars (re-stealable, towed later).

  // ---- fleeing people
  const _m = { x: 0, z: 0 };
  function updatePeople(dt) {
    for (let i = people.length - 1; i >= 0; i--) {
      const p = people[i];
      if (p.delay > 0) {
        p.delay -= dt; if (p.delay > 0) continue;
        p.h = new HumanC(p.look, undefined, false);
        p.h.setPos(p.x, gy(p.x, p.z), p.z, Math.atan2(p.dirx, p.dirz));
        ctx.scene?.add(p.h.root);
        scream(ctx.sfx, p.x, p.z, p.female);
      }
      p.t += dt;
      let sp;
      if (p.t < p.exitT) { sp = 2.4; p.fx = p.dirx; p.fz = p.dirz; }
      else {
        sp = p.runSpeed;
        if (!p.run) { // bolt away from the bus at an angle
          p.run = true;
          const a = Math.atan2(p.dirx, p.dirz) + rnd(-0.7, 0.7);
          p.fx = Math.sin(a); p.fz = Math.cos(a);
        }
      }
      const ox = p.x, oz = p.z;
      _m.x = p.x + p.fx * sp * dt; _m.z = p.z + p.fz * sp * dt;
      ctx.world?.col?.resolve(_m, 0.35);
      if (ctx.walkable && !ctx.walkable(_m.x, _m.z)) { _m.x = ox; _m.z = oz; }
      if (Math.hypot(_m.x - ox, _m.z - oz) < sp * dt * 0.3 && p.run) { const a = Math.atan2(p.fx, p.fz) + (Math.random() < 0.5 ? 1 : -1) * 0.9; p.fx = Math.sin(a); p.fz = Math.cos(a); }
      p.x = _m.x; p.z = _m.z;
      p.h.setPos(p.x, gy(p.x, p.z), p.z, Math.atan2(p.fx, p.fz));
      p.h.update(dt, sp, 'walk');
      p.screamT -= dt;
      if (p.screamT <= 0 && p.t < 5 && p.kind === 'passenger') { p.screamT = rnd(1.2, 2.6); scream(ctx.sfx, p.x, p.z, p.female); }
      // (gone once out of sight - src/sight.js: they run on while you can still see them)
      if ((p.t > 14 || (p.t > 6 && Math.hypot(p.x - player.x, p.z - player.z) > 60)) && !sight.seen(p.x, null, p.z, { r: 1, far: 120 })) { p.h.dispose ? p.h.dispose() : ctx.scene?.remove(p.h.root); people.splice(i, 1); }
    }
  }

  // ---- diesel rumble while you drive a bus (two oscillators, created once)
  function diesel(on, v, throttle) {
    const sfx = ctx.sfx, C = sfx?.ctx; if (!C) return;
    if (!st.diesel) {
      if (!on) return;
      const g = C.createGain(); g.gain.value = 0;
      const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 240; lp.Q.value = 1.5;
      const a = C.createOscillator(), b = C.createOscillator(); a.type = 'sawtooth'; b.type = 'square';
      a.connect(lp); b.connect(lp); lp.connect(g); g.connect(sfx.master); a.start(); b.start();
      st.diesel = { g, a, b };
    }
    const t = C.currentTime, f = 30 + Math.abs(v) * 2.4 + throttle * 7;
    st.diesel.a.frequency.setTargetAtTime(f, t, 0.15); st.diesel.b.frequency.setTargetAtTime(f * 0.5, t, 0.15);
    st.diesel.g.gain.setTargetAtTime(on ? 0.035 + throttle * 0.035 : 0, t, 0.2);
  }

  // ---- HUD: yellow-bordered panel + an orange LED route sign inside the #lime panel
  function signText(car) {
    const W = ctx.crime?.S?.wanted || 0;
    const rt = car?.route || car?.mesh?.userData?.busRoute;           // (its own route: src/bus-routes.js)
    return W >= 3 && Math.floor(performance.now() / 2000) % 2 ? 'SORRY · NOT IN SERVICE' : rt?.sign || BUS_HUD.route;
  }
  function hud(car) {
    if (!car || !isBus(car.type)) return null;
    const p = car.mesh?.userData?.doorP ?? 0;
    const doors = p > 0.95 ? 'OPEN' : p < 0.05 ? 'SHUT' : (car.doorsWant ? 'opening' : 'closing');
    return {
      brand: car.hudBrand || (car.type === 'metro' ? METRO_HUD : BUS_HUD.brand), sign: signText(car),   // (car.hudBrand: the Bus Grand Prix's own bus, src/busrace.js)
      help: car.type === 'metro' ? `W/S drive · A/D steer · Shift drift · F ${car.hover && (car.hover.t > 0 || car.hover.dir > 0) ? 'land' : 'hover'}` : 'W/S drive · A/D steer · B doors',
      help2: `H horn · E get out · doors ${doors}${car.passengers ? ` · ${car.passengers} aboard` : ''}`,
    };
  }
  function hudDom(car) {
    if (typeof document === 'undefined') return;
    const lime = st.lime || (st.lime = document.getElementById('lime'));
    if (!lime) return;
    const on = !!car;
    if (on && !st.style) {
      st.style = true;
      const css = document.createElement('style');
      css.textContent = '#lime.bus{border-color:#f2c418}#lime.bus .brand{font-size:13px;line-height:1.25;color:#f2c418;letter-spacing:.3px}'
        + '#busSign{margin:6px auto 2px;padding:3px 8px;background:#111;color:#ff9a1a;font:700 15px/1.2 "Courier New",monospace;letter-spacing:2px;border-radius:4px;text-shadow:0 0 6px rgba(255,154,26,.8);white-space:nowrap}';
      document.head.appendChild(css);
    }
    if (on && !st.sign) { st.sign = document.createElement('div'); st.sign.id = 'busSign'; const br = lime.querySelector('.brand'); br ? br.after(st.sign) : lime.prepend(st.sign); }
    lime.classList.toggle('bus', on);
    if (st.sign) { st.sign.style.display = on ? '' : 'none'; if (on) { const s = signText(car); if (st.sign.textContent !== s) st.sign.textContent = s; } }
  }

  // ---- the Metro's hover (src/metro/hover.js: the lift; src/metro/hoverfx.js: the jets, the cloud, the sound - its
  // module the first time it hovers: nobody else pays for it). F (the phone's HOVER button) toggles it: HOVER_KEY.
  // (Shift and Space stay the handbrake, for drifting, as in every other vehicle: crime.js updateDriving.)
  const hover = createHover({ canLand: (x, z) => !ctx.water?.carCanEnter?.(x, z), deckTop: (x, z, y) => ctx.world?.decks?.topBelow?.(x, z, y) ?? -Infinity,
    time: () => (typeof performance !== 'undefined' ? performance.now() / 1000 : 0) });
  let hoverFx = null, hoverFxP = null, hoverCar = null, lastMetroIn = null;
  function toggleHover() {
    const car = player.driving;
    if (car?.type !== 'metro') return false;
    const r = hover.toggle(car);
    if (r === 'water') say('Can\'t set her down on the river, mate.', 2);
    if (r === 'deck') say('Not on top of the motorway, mate. Get past it first.', 2);
    if (r === 'up' && !hoverFx && !hoverFxP && ctx.scene) hoverFxP = import('./metro/hoverfx.js').then(m => { hoverFx = m.createHoverFx(ctx.scene, ctx.sfx, { touch: TOUCH, lite: LITE }); }).catch(e => console.warn('metro hover fx', e));
    return !!r;
  }
  if (typeof addEventListener === 'function') addEventListener('keydown', e => {
    if (e.code !== HOVER_KEY || e.repeat || player.driving?.type !== 'metro' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.target?.closest?.('input, textarea, [contenteditable]')) return;          // (typing to someone)
    if (toggleHover()) e.preventDefault();
  });
  // the hint when you get in: the first few times every time, then now and then (showHint; the count in HINT_KEY)
  function entryHint() {
    let n = 0; const S = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
    try { n = +(S?.getItem(HINT_KEY) || 0) || 0; S?.setItem(HINT_KEY, String(n + 1)); } catch { n = st.hints = (st.hints || 0) + 1; }
    if (!showHint(n)) return false;
    ctx.toast?.(TOUCH ? 'Tap HOVER to fly · BRAKE to drift' : 'Press F to hover · Shift or Space to drift', 4);
    return true;
  }
  // ---- the Metro's voices (src/metro/lines.js: the onlookers, the passengers aboard, the police): the module the first
  // time you're in a Metro (nobody else pays for it), each recording fetched when it's first said. One env object,
  // refilled each frame; the voice looks for people about only 4 times a second.
  let metroVoice = null, metroVoiceP = null;
  const VENV = { peds: null, hovering: false, rising: false, up: 0, slide: 0, maxV: 0, wanted: 0, units: null, riders: null };
  const ridersOf = mesh => ctx.riders?.riders?.(mesh) || null;
  function metroVoices(dt, metro) {
    if (!metroVoice) {
      if (metro && !metroVoiceP) metroVoiceP = import('./metro/lines.js').then(m => { metroVoice = m.getMetroVoice({ subtitle: ctx.subtitle, sfx: ctx.sfx, get radio() { return ctx.radio; } }); }).catch(e => console.warn('metro voices', e));
      return;
    }
    if (!metro) { metroVoice.drive(dt, null); return; }
    const H = metro.hover, S = ctx.crime?.S;
    VENV.peds = ctx.peds?.list || null; VENV.hovering = hover.hovering(metro); VENV.rising = !!H && H.dir > 0; VENV.up = H ? H.t : 0;
    VENV.slide = Math.atan2(Math.abs(metro.vs || 0), Math.max(0.5, Math.abs(metro.v || 0))) * 57.2958;
    VENV.maxV = metro.maxV || metro.profile?.maxV || 0; VENV.wanted = S?.wanted || 0; VENV.units = S?.units || null; VENV.riders = ridersOf;
    metroVoice.drive(dt, metro, VENV);
  }
  function hoverFrame(dt, car) {
    const metro = car?.type === 'metro' ? car : null;
    if (metro !== lastMetroIn) { lastMetroIn = metro; if (metro) entryHint(); }
    if (metro || metroVoice) metroVoices(dt, metro);
    // got out while it hovered: it sets down where it is (a parked Metro doesn't float)
    if (hoverCar && hoverCar !== metro && hoverCar.hover) {
      const H = hoverCar.hover; H.t = 0; H.dir = 0;
      if (Number.isFinite(H.yG)) { hoverCar.y = H.yG; hoverCar.mesh?.position && (hoverCar.mesh.position.y = H.yG); }
      hoverCar.lift = 0; hoverCar.elevated = false;
    }
    hoverCar = metro && hover.hovering(metro) ? metro : null;
    if (hoverFx) hoverFx.update(dt, hoverCar, ctx.groundY);
  }

  // ---- per frame (call after traffic.update so shoves see where cars ended up)
  function update(dt) {
    for (let i = timers.length - 1; i >= 0; i--) { const tm = timers[i]; tm.t -= dt; if (tm.t <= 0) { timers.splice(i, 1); tm.fn(); } }
    const car = player.driving, bus = car && isBus(car.type) ? car : null;
    const keys = ctx.keys || {};
    if (bus) {
      const P = bus.profile || BUS_PROFILE;
      if (!bus.profile) bus.profile = P;
      // (back in a bus you left at the kerb: the people still sitting in it are aboard)
      if (bus.passengers == null) bus.passengers = ctx.riders?.aboard?.(bus.mesh) || 0;
      const ud = bus.mesh?.userData || {};
      const throttle = keys.KeyW || keys.ArrowUp ? 1 : 0;
      if ((Math.abs(bus.v) > 0.5 || throttle) && bus.doorsWant) { bus.doorsWant = false; airHiss(ctx.sfx); }
      const p0 = ud.doorP ?? 0, p = Math.max(0, Math.min(1, p0 + (bus.doorsWant ? 1 : -1) * dt / 1.2));
      if (p !== p0) { ud.doorP = p; doorsFn(bus.mesh, p); }
      if (p > 0.85 && bus.passengers > 0) disembark(bus);
      const av = Math.abs(bus.v);
      if ((bus._lastV || 0) > 1.2 && av < 0.3) airHiss(ctx.sfx, true);   // air brakes settle
      bus._lastV = av;
      if (bus.passengers > 0) { st.aboardT -= dt; if (st.aboardT <= 0) { st.aboardT = rnd(10, 18); say(pick(ABOARD_LINES), 2.6); } }
      diesel(true, bus.v, throttle);
    } else if (st.diesel) diesel(false, 0, 0);
    crash.update(dt);                                   // the wrecks slide first, then your car meets them (no overlap left)
    if (car) {
      if (!ctx.onlineActive?.()) crash.collidePlayer(car, car.profile || vehicleProfile(car.type, car.mesh?.userData?.model));   // (online: the wrecks and traffic here are local - the room's car meets none of them)
      poseVehicle(car, car.profile || vehicleProfile(car.type), 0, Number.isFinite(car.y) ? car.y : gy(car.x, car.z) * 0.3);   // car.y: deck level (driveVehicle)
      player.x = car.x; player.z = car.z;
    }
    st.lastBus = bus;
    hoverFrame(dt, car);
    updatePeople(dt);
    ctx.riders?.update(dt);                             // (last: every bus has moved and been posed this frame)
    hudDom(bus);
  }

  // Extra obstacles for AI traffic: the whole length of a stolen bus (not just its centre), and sliding wrecks.
  // (pooled: the obstacle list is refilled every frame)
  const OB_POOL = [], SECW = { x: 0, z: 0, heading: 0, hl: 1, hw: 1 };
  function obOut(list, n, x, z, r, push) {
    const o = OB_POOL[n] || (OB_POOL[n] = { x: 0, z: 0, r: 1, kind: 'stolenbus', push: null });
    o.x = x; o.z = z; o.r = r; o.push = push; list.push(o);
    return n + 1;
  }
  function obstacles(list) {
    const car = player.driving;
    if (car && isBus(car.type) && list[0] && !car.elevated) {   // (up on a deck: out of the street traffic's way)
      const heavy = (dx, dz) => { car.x += dx * 0.12; car.z += dz * 0.12; };   // traffic barely nudges 12 t
      list[0].push = heavy;
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
      let n = 0;
      for (let k = -0.32; k < 0.5; k += 0.64) n = obOut(list, n, car.x + fx * car.len * k, car.z + fz * car.len * k, car.wid / 2 + 0.3, heavy);
      // the Metro's middle and rear sections (they trail behind car.len): the traffic is blocked by them / shoves them too
      const R = car.type === 'metro' ? car.mesh?.userData?.metro : null;
      if (R?.secs) for (let sec = 1; sec < 3; sec++) {
        metroSectionWorld(car.mesh, sec, SECW);
        const sx = Math.sin(SECW.heading), sz = Math.cos(SECW.heading), off = SECW.hl * 0.5;
        for (let e = -1; e < 2; e += 2) n = obOut(list, n, SECW.x + sx * off * e, SECW.z + sz * off * e, Math.max(car.wid / 2 + 0.3, SECW.hl * 0.5 + 0.2), heavy);
      }
    }
    crash.obstacles(list);
  }

  // Prompt text when the nearest enterable vehicle is a bus (null otherwise).
  function enterPrompt(nearest) { return nearest && isBus(nearest.c?.type) ? (nearest.c.type === 'metro' ? METRO_PROMPT : BUS_PROMPT) : null; }

  // The Metro's middle and rear sections as vehicles of their own, for what meets a vehicle's box: people and the
  // crackheads (crime.js vehiclePeople), the knockable street furniture (main.js updateKnock: their lost speed comes
  // back to the bus, knockDone), the police cars (crime.js carContacts). Two pooled objects, refreshed on each call.
  const SECS = [0, 1].map(i => ({ x: 0, z: 0, y: 0, heading: 0, v: 0, steer: 0, len: 1, wid: 1, type: 'metro', profile: METRO_PROFILE, elevated: false, section: i + 1, metroOf: null }));
  function metroSections(car) {
    if (car?.type !== 'metro' || !car.mesh?.userData?.metro?.secs) return null;
    for (let i = 0; i < 2; i++) {
      const o = SECS[i]; metroSectionWorld(car.mesh, i + 1, SECW);
      o.x = SECW.x; o.z = SECW.z; o.heading = SECW.heading; o.len = SECW.hl * 2; o.wid = SECW.hw * 2;
      o.y = car.y; o.v = car.v; o.elevated = !!car.elevated; o.profile = car.profile || METRO_PROFILE; o.metroOf = car;
    }
    return SECS;
  }
  /** after the knock (main.js): the speed a section lost to a pole is the bus's */
  function knockDone() {
    for (const o of SECS) { const c = o.metroOf; if (c && Math.abs(o.v) < Math.abs(c.v)) c.v = o.v; o.metroOf = null; }
  }

  return { onJack, toggleDoors, update, obstacles, hud, enterPrompt, disembark, metroSections, knockDone, entryHint, horn: () => busHorn(ctx.sfx), get people() { return people; }, get wrecks() { return wrecks; }, pileOut, crash,
    hover, toggleHover, hoverPre: car => hover.pre(car), hoverPost: (dt, car) => hover.post(dt, car), get hoverFx() { return hoverFx; }, get metroVoice() { return metroVoice; } };
}
