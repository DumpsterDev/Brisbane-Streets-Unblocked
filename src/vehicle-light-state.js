// Per-vehicle light state: what each vehicle's lamps are doing. No three.js here (Node tests read it); the drawing is
// src/vehicle-lights.js.
//
// THE API: every vehicle mesh carries mesh.userData.lights (lightsOf(mesh) makes it the first time):
//   head     'auto' | true | false   dipped headlights: 'auto' = on from dusk, daytime running lights by day;
//                                    true = on whatever the time (a QPS car responding); false = off (parked, abandoned)
//   tail     'auto' | true | false   tail lights ('auto': with the headlights after dark)
//   brake    bool                    the brake lights (decelerating, or held on the footbrake standing still)
//   reverse  bool                    reversing lamps
//   left / right / hazard   bool     indicators (the blinking is the renderer's); hazard = both sides
//   beacon   bool                    police / SERT light bar flashing (the siren follows the same flag where one exists)
//   interior 'auto' | false          a bus's saloon lights at night
//   sign     'auto' | false          a bus destination display / a taxi's roof sign, lit at night ('auto'); false = dark
//                                    (the taxi is hired)
//   broken   { head, headL, headR, tail, tailL, tailR, left, right, beacon, all }   lamps that no longer work: set them
//            (src/vehicle-contact.js, damage code) and they stay dark whatever the state says. L / R = the car's own
//            left (+x in its frame, the kerb side) and right (-x, the driver's side).
//   who      the last system to drive it ('traffic', 'player', 'police', 'sert', 'parked', ...): debug only
// Owners set the state every step they drive the vehicle: src/osm/traffic.js (trafficLights), src/crime.js (the
// player's car, the QPS units: driverLights), src/swat.js (BearCats), main.js (the Triple Zero car, parked cars).
// Anything that never sets it keeps the defaults: head and tail lights on 'auto', nothing else.

export function newLights() {
  return {
    head: 'auto', tail: 'auto', brake: false, reverse: false, left: false, right: false, hazard: false, beacon: false,
    interior: 'auto', sign: 'auto',
    broken: { head: false, headL: false, headR: false, tail: false, tailL: false, tailR: false, left: false, right: false, beacon: false, all: false },
    who: '',
  };
}
/** The light state of a vehicle mesh (made the first time). null for anything without userData. */
export function lightsOf(mesh) {
  const u = mesh?.userData;
  if (!u) return null;
  return u.lights || (u.lights = newLights());
}
/** Engine off: every lamp dark (a parked or abandoned car) - except hazards someone put on (a crashed car's: they keep
 *  flashing off the battery; src/vehicle-damage.js). */
export function lightsOff(mesh, who = 'parked') {
  const L = lightsOf(mesh); if (!L) return null;
  L.head = false; L.tail = false; L.brake = L.reverse = L.left = L.right = L.beacon = false; L.who = who;
  return L;
}
/** Engine on, driving: lamps back on 'auto' (taking a parked car, a car out of a wreck). */
export function lightsOn(mesh, who = '') {
  const L = lightsOf(mesh); if (!L) return null;
  if (L.head === false) L.head = 'auto';
  if (L.tail === false) L.tail = 'auto';
  L.who = who;
  return L;
}

// ------------------------------------------------------------------ AI traffic (src/osm/traffic.js)
export const IND = {
  ahead: 34,       // m: an AI car starts indicating this far before the junction it turns at (~3 s at 40 km/h)
  pullOut: 3.2,    // s: a bus pulling out from a stop indicates right this long
  brakeAcc: -1.1,  // m/s2: harder than this is braking (gentle lift-off is not)
  hold: 0.45,      // m/s: slower than this the car is held on the footbrake (queue, red light, bus stop)
};
/**
 * Brake lights and indicators of AI traffic car c from what it is doing: the next junction turn on its path (c.path:
 * lane / turn edges of roadnet.js, turn edges carry cls 'L' / 'R' / 'S' / 'U'), its acceleration (c.acc), a bus
 * pulling out of a stop (c.pullOutT). E = the lane graph's edges.
 */
export function trafficLights(c, E) {
  const L = lightsOf(c.mesh); if (!L) return null;
  L.who = 'traffic';
  if (L.head === false) { L.head = 'auto'; L.tail = 'auto'; }
  L.brake = c.v < IND.hold || c.acc < IND.brakeAcc;
  L.reverse = false;
  let turn = turnAhead(c, E);
  if (!turn && c.pullOutT > 0) turn = -1;                 // pulling out from the kerb: out to the right (left-hand traffic)
  if (!turn && c.bus && c.cause === 5 && !(c.dwell > 0) && c.v > 0.3) turn = 1;   // pulling in to a stop: left
  L.left = turn > 0; L.right = turn < 0;
  L.beacon = !!c.siren;
  return L;
}
/** +1 the next junction on the path turns left, -1 right (a U-turn too), 0 straight on / none within IND.ahead. */
export function turnAhead(c, E, ahead = IND.ahead) {
  const e = E[c.e];
  if (!e) return 0;
  if (e.kind === 1) return turnSign(e.cls);               // in the turn now
  let d = e.len - c.s;
  if (d > ahead) return 0;
  for (let k = 0; k < c.path.length; k++) {
    const P = E[c.path[k]];
    if (P.kind === 1) return turnSign(P.cls);             // only the next junction counts
    d += P.len;
    if (d > ahead) return 0;
  }
  return 0;
}
const turnSign = cls => (cls === 'L' ? 1 : cls === 'R' || cls === 'U' ? -1 : 0);

// ------------------------------------------------------------------ driven vehicles (the player, QPS units, BearCats)
/** a driven car's brake lights from its pedals and speed - one rule for the driver's own screen (driverLights) and the room,
 *  which sends it to the others (server/room.mjs VFLAG.brake): on the brake while rolling forward, the handbrake while
 *  moving, or held stopped with no throttle. The room lit them only for the first two, so a car waiting at the lights
 *  was lit on its driver's screen and dark on everyone else's (the online contract, effect:vehicle_state, 2026-10-30) */
export const brakeLamp = (v, brake, handbrake, throttle) => (!!brake && v > 0.3) || (!!handbrake && Math.abs(v) > 0.3) || (Math.abs(v) < 0.15 && !throttle);
/**
 * Lamps of a driven car from its controls: input { throttle, brake, steerIn (+1 left / -1 right), handbrake }.
 * Brake lights while the brake is on and it is still rolling forward (or held stopped); reversing lamps going
 * backwards. opts.manual: indicators the driver switched on ({ left, right }); opts.auto: indicate by itself when the
 * wheel is held hard over at a turning speed (the player's car) and cancel once the wheel straightens.
 */
export function driverLights(car, input, dt, opts = {}) {
  const L = lightsOf(car.mesh); if (!L) return null;
  L.who = opts.who || L.who;
  if (L.head === false) L.head = 'auto';
  if (L.tail === false) L.tail = 'auto';
  const v = car.v || 0;
  L.brake = brakeLamp(v, input.brake, input.handbrake, input.throttle);
  L.reverse = v < -0.3 || (!!input.brake && v <= 0.3 && !input.throttle && v < -0.05);
  const st = car._ind || (car._ind = { held: 0, side: 0, free: 0, manual: 0 });
  if (opts.manual) {
    if (opts.manual.left) st.manual = st.manual === 1 ? 0 : 1;
    if (opts.manual.right) st.manual = st.manual === -1 ? 0 : -1;
  }
  let side = st.manual;
  if (opts.auto) {
    const s = Math.sign(input.steerIn || 0), sp = Math.abs(v);
    if (s && sp > 0.8 && sp < 12) { st.held = st.side === s ? st.held + dt : dt; st.side = s; st.free = 0; }
    else { st.free += dt; if (st.free > 0.6) { st.held = 0; st.side = 0; } }
    if (!side && st.held > 0.35) side = st.side;
    // a manual indicator cancels itself once the turn it was for is done (the wheel held over, then let go)
    if (st.manual && st.side === st.manual && st.held > 0.6) st.turned = true;
    if (st.manual && st.turned && st.free > 0.6) { st.manual = 0; st.turned = false; side = 0; }
  }
  L.left = side > 0; L.right = side < 0;
  return L;
}
