// The people's wire in the shared world (2026-10-29, docs/online/SHARED_WORLD.md sections 3.5 and 6; B2's ids 100-104).
// Both messages carry the kernel's event header (src/sim/worldnet.js: op, id, tick, x, z; down: from, seq) and then:
//   PEOPLE (100)    up / down   op 1 DETACH (a shared walker becomes the actor's to run: a hit, a car, a talk ...; the
//                               first DETACH of an id the room sees wins), op 2 RETIRE (its owner is done with it: gone for
//                               everyone until its scheduled life would have ended), op 3 BIND (the owner's relay key for
//                               it, so the others draw the relayed person in the look they already computed); op 0 down:
//                               the room's refusal of the actor's own. Param: u8 - why (DETACH) / key (BIND) / 0.
//   BUS_STOP (101)  down        one of the room's buses opened its doors at a stop (server/people.mjs from the room's
//                               traffic): id = bus wire id << 16 | the stop's index on its edge, x / z the stop, tick when.
//                               The boarders and alighters follow from a hash of (seed, bus, stop, tick).
// Shared by the room (server/people.mjs) and the game (src/multiplayer/walkers.js). Pure.
import { TICK_HZ } from './net.js';
import { WALK } from './walkers.js';

export const PEOPLE_OP = Object.freeze({ refusal: 0, detach: 1, retire: 2, bind: 3 });
/** why a walker was detached (DETACH's param) */
export const DETACH_WHY = Object.freeze({ other: 0, hit: 1, car: 2, talk: 3, mission: 4, weapon: 5, ride: 6, fight: 7, taxi: 8 });   // (taxi: a walker hailing one of the room's cabs near you, or stepping out of one - src/taxis.js, server/hail.mjs; protocol 11)
/** the room's rules for PEOPLE (server/people.mjs) */
export const PEOPLE_RULE = Object.freeze({
  reach: 8,            // m: the actor's body within this of the walker it detaches (a punch, a talk)
  reachCar: 12,        // m: ...or at the wheel (a car hit: the person is thrown)
  reachGroup: 25,      // m: an eshay hangout group (id cell 0xfff) provoked - they notice you from across the footpath
  reachTaxi: 90,       // m: a walker who hails one of the room's cabs (DETACH_WHY.taxi): the street moment near you, 18-85 m off (src/taxis.js TAXI.near)
  groupTicks: 3600 * 30,   // ticks a provoked group's DETACH is kept (its hour)
  perSec: 6,           // PEOPLE events a player may send a second
  live: 64,            // walkers one player may hold detached at once
  radius: 250,         // m: who is told (everyone who could have them on screen, phones' 125 m draw radius and a margin)
  busRadius: 300,      // m: who is told of a bus at a stop
});
/** the most ticks a walker of `id` can still be alive at world tick T (its birth window's end plus the longest life):
 *  how long the room keeps an event about it for joiners. The window is the newest with the id's 12 bits at or before T */
export function lifeLeft(id, T) {
  const k = (id >>> 8) & 4095, kk = Math.floor(T / WALK.WINDOW), kFull = kk - ((kk - k) & 4095);
  return Math.max(1, (kFull + 1) * WALK.WINDOW + WALK.LIFE_MIN + WALK.LIFE_SPAN - T);
}
/** a walker id the schedule can make (cell 12 bits, window 12, slot < WALK.MAX_BIRTHS) */
export const walkerIdOk = id => Number.isInteger(id) && id >= 0 && id <= 0xffffffff && (id & 255) < WALK.MAX_BIRTHS;
/** BUS_STOP's id: bus u16, stop u16 */
export const busStopId = (bus, stop) => (((bus & 0xffff) << 16) | (stop & 0xffff)) >>> 0;
export const busOf = id => id >>> 16, stopOf = id => id & 0xffff;
/** the PEOPLE param after the header (either way) */
export function readPeopleParams(r, ev) { ev.arg = r.left ? r.u8_() : 0; return ev; }
export function writePeopleParams(w, ev) { return w.u8_((ev.arg | 0) & 255); }
export const PEOPLE_TTL_MAX = (WALK.WINDOW + WALK.LIFE_MIN + WALK.LIFE_SPAN) | 0;   // (ticks: never longer than this)
export const TICKS = TICK_HZ;
