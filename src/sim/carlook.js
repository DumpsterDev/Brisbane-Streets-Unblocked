// One look per car in the online mode (audit H8, 2026-10-28): the room picks each of its cars' looks - a number 0-15 -
// and every screen draws the same model, paint, fit-out from it, and the room and the driver's prediction drive it with
// that model's profile (src/vehicle-physics.js): a Model 3 on one screen is a Model 3 on all of them, and it pulls like
// one. The number rides in the high 4 bits of the colour byte the room already sends with every car (the snapshot's
// vehicle records, PARKED); the low 4 bits stay the paint (src/osm/traffic.js CAR_COLORS has 13). Pure data: no three.js
// (the room imports it).
import { VEHICLE_TYPES, pickModel } from '../vehicle-catalog.js';

export const LOOK_N = 16;
/** the colour byte: paint (a CAR_COLORS index) in the low 4 bits, the look in the high 4 */
export const packColor = (paint, seed) => ((paint | 0) & 15) | (((seed | 0) & 15) << 4);
export const paintOf = c => (c | 0) & 15;
export const seedOf = c => ((c | 0) >> 4) & 15;
/** a uniform 0..1 from a look number (k: which draw - 1 the model's own paint odds, 2 a ute's fit-out). Integer
 *  arithmetic only: every browser engine gets the same bits (Math.sin would not promise that) */
export function lookU(seed, k = 0) {
  let h = Math.imul(((seed | 0) & 15) + 1, 0x9e3779b1) ^ Math.imul((k | 0) + 7, 0x85ebca6b);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
/** the model a look gives a type (its catalogue's preferred source: src/vehicle-catalog.js), or null (a bus, a type with
 *  one built model): the 16 looks share the models by the catalogue's odds (the utes' WorkMate tray 70 %) */
export function carModel(type, seed) {
  const spec = VEHICLE_TYPES[type], s = spec && spec.sources[0];
  if (!s || !s.cars || s.cars.length < 2) return s && s.cars ? s.cars[0] : null;
  return pickModel(s.cars, s.modelOdds || null, (((seed | 0) & 15) + 0.5) / LOOK_N);
}
/** a look for a new car of the room's: random (traffic, a taken car); a parked bay's comes from where it is (a restarted
 *  room parks the same cars) */
export const randomLook = () => Math.floor(Math.random() * LOOK_N) & 15;
export function lookAt(x, z) { let h = Math.imul(Math.round(x * 4) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 4) | 0, 0x165667b1); h ^= h >>> 15; h = Math.imul(h, 0x85ebca77); h ^= h >>> 13; return (h >>> 0) & 15; }
