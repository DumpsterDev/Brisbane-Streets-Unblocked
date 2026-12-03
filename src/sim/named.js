// The named characters of the shared world (2026-10-29, pt-content; docs/online/SHARED_WORLD.md 3.5, 4.1): the people
// the owner put on the map by name - Calories Guy at his table, the walk-in kebab shop's man - who stand at one fixed
// spot and react to whoever comes. Online they are one person for everyone, on B2's PEOPLE domain (src/sim/peoplenet.js,
// server/people.mjs) - not a second detach path:
//   idle      D: computed on every screen from the room's seed and world clock (where they are is static data)
//   lease     whoever sets them off (walks into the shop, punches them, orders) sends PEOPLE DETACH with the named id
//             below: the room grants the first (a second is refused 'claimed'), that game runs the full solo behaviour
//             and relays the body (an NPC kind of its own); every other screen draws that relay on its own copy of the
//             person - hidden by id, never by distance, so there is exactly one of them on each screen
//   back      the leaseholder sends RETIRE once they are back at their spot (or the room does, when the holder is gone
//             for good after the reconnect grace): every screen computes them again
// A named id has the hangout groups' shape (src/eshay_hangouts.js hangoutId: cell bits 0xfff) with cell bits 0xffe -
// no walker cell has them - so the room's PEOPLE rules tell them apart (isNamedId). Pure: the room imports it.
import { TICK_HZ } from './net.js';
import { CAL_SPOT } from './calorie.js';

export const NAMED = Object.freeze({ calorie: 0, kebab_main: 1, mick: 2 });
/** the PEOPLE id of named character i */
export const namedId = i => ((0xffe << 20) | (i & 0xff)) >>> 0;
export const isNamedId = id => ((id >>> 0) >>> 20) === 0xffe;
export const namedIndex = id => (id >>> 0) & 0xff;
/** the room's rules for a named character's lease (server/people.mjs) */
export const NAMED_RULE = Object.freeze({
  reach: 30,                 // m: the actor within this of where they say the person is (his table to the shop's back wall is ~10 m)
  home: 20,                  // m: where they say the person is (a DETACH) within this of the person's own spot (NAMED_SPOT): he
                             //  is set off where he is - a client 2 km away cannot lease him (the review of 2026-10-29)
  ticks: 30 * 60 * TICK_HZ,  // a lease is kept (and replayed to joiners) at most 30 min; the holder retires it long before
  count: Object.keys(NAMED).length,
});
/** Mick's beat (src/npcai.js): the two ends of his 36 m of Adelaide Street footpath by King George Square, pinned (the
 *  game finds them from the spawn and the road - W.nearestNamedRoad, W.snapWalkable - and uses these when they agree
 *  within MICK_PIN m, so every screen and the room have the same; tools/test_mick_online.mjs fails if the map moves them).
 *  Online at rest he walks it on the room's clock (mickRest) */
export const MICK_BEAT = Object.freeze([Object.freeze([58.058, 19.212]), Object.freeze([85.343, -4.273])]);
export const MICK_PIN = 4;
export const MICK_REST = Object.freeze({ v: 1.25, pause: 6 * TICK_HZ });   // m/s along it; ticks he stands at each end
/** Mick at rest at world tick t (fractional): walking his beat end to end at MICK_REST.v, standing a while at each end ->
 *  out { x, z, heading, v } (pure: the same on every screen) */
export function mickRest(t, out = { x: 0, z: 0, heading: 0, v: 0 }, seed = 0) {
  const [a, b] = MICK_BEAT, dx = b[0] - a[0], dz = b[1] - a[1], L = Math.sqrt(dx * dx + dz * dz);
  const walk = L / MICK_REST.v * TICK_HZ, cyc = 2 * (walk + MICK_REST.pause), off = (seed >>> 0) % 997;
  let u = (t + off) % cyc; if (u < 0) u += cyc;
  let k, dir;
  if (u < walk) { k = u / walk; dir = 1; out.v = MICK_REST.v; }
  else if (u < walk + MICK_REST.pause) { k = 1; dir = 1; out.v = 0; }
  else if (u < 2 * walk + MICK_REST.pause) { k = 1 - (u - walk - MICK_REST.pause) / walk; dir = -1; out.v = MICK_REST.v; }
  else { k = 0; dir = -1; out.v = 0; }
  out.x = a[0] + dx * k; out.z = a[1] + dz * k;
  out.heading = Math.atan2(dx * dir, dz * dir);
  return out;
}
/** each named character's own spot (static data, the same on every screen and in the room): his events are checked
 *  against it and told round it - Calories Guy's chair (src/sim/calorie.js CAL_SPOT, pinned), the walk-in kebab shop's
 *  man behind Kebabulous's counter (the shop's room plan: within a few m of this on every bake tier) */
export const NAMED_SPOT = Object.freeze([Object.freeze({ x: CAL_SPOT.chair.x, z: CAL_SPOT.chair.z }), Object.freeze({ x: 276.5, z: 229.5 }), Object.freeze({ x: (MICK_BEAT[0][0] + MICK_BEAT[1][0]) / 2, z: (MICK_BEAT[0][1] + MICK_BEAT[1][1]) / 2 })]);
export const namedSpot = i => NAMED_SPOT[i] || NAMED_SPOT[0];
/** a DETACH's why for a named character (PEOPLE's u8 param; src/sim/peoplenet.js DETACH_WHY 0-7 are the walkers') */
export const NAMED_WHY = Object.freeze({ follow: 8, hit: 9, serve: 10, steal: 11 });
