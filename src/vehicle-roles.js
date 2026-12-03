// Who drives what, and the civilian traffic mix. No three.js (Node tests read it).
//
// Special-purpose vehicles only ever have their own people at the wheel, and only appear where that job puts them:
//   police / police_suv     QPS officers (src/osm/traffic.js: only the patrol car(s) it is asked for; src/crime.js: the
//                           pursuit units; main.js: the Triple Zero car). A QPS car taken out of traffic has an
//                           officer in it (src/crime.js ejectOfficer).
//   sert_bearcat(_marked)   SERT operators, from src/swat.js at 5 stars only (never in traffic, never parked)
//   taxi                    a Black & White cabbie (the roof sign lit when it is for hire)
//   bus / glider            a Brisbane City Council bus driver, on a bus route (src/bus-routes.js)
//   ute / van               tradies and couriers as often as not (hi-vis, work shorts), otherwise anyone
//   sedan / hatch / suv     anyone
// SPECIAL types never go into the civilian mix (initial cars, replacements, parked cars, expressway flows).
import { isPoliceType } from './vehicle-catalog.js';

export const DRIVER = {
  police: 'police', police_suv: 'police', qps_camry: 'police', qps_rav4: 'police',
  sert_bearcat: 'sert', sert_bearcat_marked: 'sert',
  taxi: 'cabbie', bus: 'busdriver', glider: 'busdriver', metro: 'busdriver',
};
/** types with a dedicated driver: never in the civilian mix, never parked at the kerb */
export const SPECIAL = new Set(Object.keys(DRIVER));
export const isSpecial = type => SPECIAL.has(type) || isPoliceType(type);
/** The people allowed at the wheel of a type. */
export function allowedDrivers(type) {
  const d = DRIVER[type] || (isPoliceType(type) ? 'police' : null);
  if (d) return [d];
  if (type === 'ute') return ['tradie', 'civilian'];
  if (type === 'van') return ['courier', 'tradie', 'civilian'];
  return ['civilian'];
}
/** Who is driving a new vehicle of this type (R: rng). */
export function driverFor(type, R = Math.random) {
  const d = DRIVER[type] || (isPoliceType(type) ? 'police' : null);
  if (d) return d;
  if (type === 'ute') return R() < 0.55 ? 'tradie' : 'civilian';
  if (type === 'van') { const r = R(); return r < 0.45 ? 'courier' : r < 0.75 ? 'tradie' : 'civilian'; }
  return 'civilian';
}

// ------------------------------------------------------------------ the civilian traffic mix
// Australia's new-vehicle sales lean hard on SUVs and utes (the HiLux and Ranger are the two best sellers); the CBD
// adds sedans, hatches and delivery vans. Utes are about one car in five here: common, not every second car. Within the
// utes (src/vehicle-catalog.js modelOdds): HiLux and Ranger dual cabs, and the single-cab HiLux WorkMate tray (nearly
// always fleet white).
export const CIVILIAN_MIX = Object.freeze([['suv', 31], ['sedan', 22], ['hatch', 15], ['ute', 21], ['van', 11]]);
const MIX_TOT = CIVILIAN_MIX.reduce((a, [, w]) => a + w, 0);
/** a civilian type from the mix; u: a uniform 0..1 (an rng draw, or a hash for the parked cars) */
export function civilianType(u) {
  let k = u * MIX_TOT;
  for (const [t, w] of CIVILIAN_MIX) { k -= w; if (k < 0) return t; }
  return CIVILIAN_MIX[CIVILIAN_MIX.length - 1][0];
}

// ------------------------------------------------------------------ what they wear (a look for src/people.js Human)
const pick = (R, a) => a[Math.floor(R() * a.length)];
const SKIN = [0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b, 0x5c3a24];
const HAIR = [0x2a1d14, 0x3b2616, 0x6b4a2b, 0x777777, 0x1a1a1a];
/** The look of the driver a role puts at the wheel (null: anyone, the crowd's random look). */
export function driverLook(role, R = Math.random) {
  const base = () => ({ skin: pick(R, SKIN), hair: pick(R, HAIR), hairStyle: 'short', female: false, longSleeve: false, shoes: 0x151515 });
  if (role === 'cabbie') return { ...base(), female: R() < 0.12, shirt: pick(R, [0xffffff, 0xf2f2f2, 0x223a6b]), pants: 0x1b1b1d };
  if (role === 'tradie') return { ...base(), female: R() < 0.08, shirt: pick(R, [0xff7a1a, 0xffb21a, 0xe6f21c, 0x1f4fa0]), pants: pick(R, [0x1f2a44, 0x3b3a33, 0x2b2b2b]), shorts: R() < 0.7, shoes: 0x5a3a1e };
  if (role === 'courier') return { ...base(), female: R() < 0.25, shirt: pick(R, [0xd61f26, 0x2a2a2a, 0xffc20e, 0x4b2a83]), pants: 0x22252b, shorts: R() < 0.5 };
  if (role === 'busdriver') return { ...base(), female: R() < 0.3, shirt: 0x8fb4d8, pants: 0x1f2a44 };
  return null;
}
/** What the one you pull out of the driver's seat yells (null: the civilian lines). */
export const DRIVER_LINES = {
  cabbie: ['Cabbie: "Oi! I\'ve got a fare waiting at the Casino!"', 'Cabbie: "That\'s my cab, mate! Twelve-hour shift and now this?"', 'Cabbie: "You don\'t even know where the meter is!"'],
  tradie: ['Tradie: "Oi! Me tools are in the back of that!"', 'Tradie: "That\'s a work ute, ya bloody idiot!"', 'Tradie: "Bring it back! I\'ve got a job in Paddington at two!"'],
  courier: ['Courier: "I\'ve got forty drops left, mate!"', 'Courier: "That van\'s full of parcels! Come on!"', 'Courier: "My boss is gonna kill me!"'],
};
