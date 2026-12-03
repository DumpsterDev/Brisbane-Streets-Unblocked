// The shared CityCats online (2026-10-28, docs/online-architecture/ONLINE_FEATURES_PLAN_2026-10-27.md phase 3): what the
// room (server/ferries.mjs runs the boats with src/ferry/ai.js on src/ferry/route.js's net, as every screen's solo
// service does) and every screen (src/multiplayer/online.js draws the room's boats; src/ferry/index.js poses its own
// meshes on them) agree on: a ferry's id on the wire, its 20 places aboard (seats and standing spots, in the boat's
// frame), where a place is in the world, and the two messages. Pure: numbers only, no three.js.
//
// The boat's frame is src/ferry/index.js localToWorld's: +z forward, +x to the left (port), heading as the hull's.
import { MSG, Writer, Reader, qAngle, dqAngle } from './net.js';
import { FERRY_TERMINALS } from '../ferry/route.js';

/** a ferry on the wire: a body seated aboard names it as its vehicle (veh = FERRY_ID0 + the room's index of the boat; the
 *  room's cars and traffic stay under 65001: server/traffic.mjs) */
export const FERRY_ID0 = 0xff00, FERRY_MAX = 32;
export const isFerryId = id => id >= FERRY_ID0 && id < FERRY_ID0 + FERRY_MAX;
export const RIVER_Y = -1.8;           // (src/osm/data.js WATER_Y, src/water/query.js RIVER_Y: the river plane)
export const DECK_Y = 1.32;            // (src/ferry/model.js FERRY_SPOTS.deckY: the decks over the waterline)
export const SIT_DROP = 0.427 - 0.012; // (a seated body's root under the cushion: src/people.js SIT.h, as src/ferry/riders.js seats its people)
/** the room's ferries (the owner: 2-3 CityCats on their lines): the line ids of src/ferry/route.js FERRY_LINES and how
 *  many boats each runs online: the CityCats, and the KittyCats of the CityHopper and the cross-river run (each screen
 *  ran its own KittyCats before - hidden online). */
export const ONLINE_LINES = Object.freeze([{ id: 'cc', ferries: 3 }, { id: 'nq', ferries: 2 }, { id: 'xr', ferries: 1 }]);   // (sync-world2, 2026-10-30: the CityHopper and the cross-river KittyCat are the room's too - vehicle:ferry_other)
export const BOATS = Object.freeze(['citycat', 'kittycat']);

// ---------------------------------------------------------------- the 20 places aboard a CityCat
// 16 seats: the stern deck's four rows of moulded seats (src/ferry/model.js GLB_SEATS, the same order: a row at a time
// from the saloon's door aft, port to starboard - src/ferry/riders.js leaves a seat a player has to them), then 4
// standing spots on the open foredeck by the boarding gates. Each: [x, root height over the waterline, z, yaw (from the
// boat's heading), sitting]. (A seat's root is under its cushion by the Sit clip's seat height: drawn sitting on it.)
const CUSHION = DECK_Y + 0.475;
const SEATS = [-7.5, -8.7, -9.9, -11.1].flatMap(z => [-2.56, -1.44, 1.44, 2.56].map(x => Object.freeze([x, CUSHION - SIT_DROP, z + 0.02, 0, true])));
const STAND = [[-1.7, 3.3, -0.5], [1.7, 3.3, 0.5], [-0.7, 4.7, -0.15], [0.7, 4.7, 0.15]].map(([x, z, yaw]) => Object.freeze([x, DECK_Y, z, yaw, false]));
export const FERRY_PLACES = Object.freeze([...SEATS, ...STAND]);
export const FERRY_CAP = FERRY_PLACES.length;   // 20
export const FERRY_SEATS = SEATS.length;        // 16: the places from here on are standing
// The KittyCat's 20 (src/ferry/kittycat.js KITTYCAT_SPOTS: 16 m, the deck 1.12 m over the waterline): standing - four
// across the saloon in four rows from its door aft, then four on the open stern deck (its own seats are the model's,
// src/ferry/riders.js's sitters'). The same 20 so a boat's taken bits mean the same whichever boat it is.
const K_DECK = 1.12;
const KITTY = [3.2, 1.6, 0, -1.6].flatMap(z => [-1.6, -0.55, 0.55, 1.6].map(x => Object.freeze([x, K_DECK, z, Math.PI, false])))
  .concat([-1.5, -0.5, 0.5, 1.5].map(x => Object.freeze([x, K_DECK, -6.1, Math.PI, false])));
export const KITTY_PLACES = Object.freeze(KITTY);
/** the places of boat kind b (BOATS index: 0 a CityCat, 1 a KittyCat) */
export const placesOf = b => (b === 1 ? KITTY_PLACES : FERRY_PLACES);
/** the place k is a seat (drawn sitting) - else a standing spot (drawn standing, idle); b: the boat's kind (BOATS) */
export const placeSits = (k, b = 0) => { const P = placesOf(b); return !!(P[k] && P[k][4]); };

/** where place k aboard a ferry posed at P ({ x, z, heading, pitch, roll, heave }) is in the world -> out { x, y, z, heading }
 *  (the deck's tilt with the hull's pitch and roll, as src/ferry/index.js localToWorld); b: the boat's kind (BOATS) */
export function placeWorld(P, k, out, b = 0) {
  const PL = placesOf(b), s = PL[k] || PL[0], lx = s[0], ly = s[1], lz = s[2];
  const h = P.heading, c = Math.cos(h), sn = Math.sin(h);
  out.x = P.x + lx * c + lz * sn; out.z = P.z - lx * sn + lz * c;
  out.y = RIVER_Y + (P.heave || 0) + ly - lz * Math.sin(P.pitch || 0) + lx * Math.sin(P.roll || 0);
  out.heading = h + s[3];
  return out;
}

/** a berth (src/ferry/route.js net.berths) <-> its index in FERRY_TERMINALS (the same on both ends: the list is static) */
export const berthIndex = name => { if (!name) return 255; const i = FERRY_TERMINALS.findIndex(t => t.name === name); return i < 0 ? 255 : i; };
export const berthName = i => (i >= 0 && i < FERRY_TERMINALS.length ? FERRY_TERMINALS[i].name : '');

// ---------------------------------------------------------------- the wire
// FERRIES (room -> screen, MSG.FERRIES): the tick, then the boats (the near ones at the near rate, all of them at the far
// rate: server/room.mjs). Each 27 B: index, boat | flags, x, z (f32: the river runs 1.5 km), heading, speed (cm/s,
// signed: astern out of a berth), pitch / roll (2 mrad), heave (cm), the berth it lies at, the stop it goes to next, the
// seconds till it leaves (berthed) or is due (under way), its ambient passengers, the places taken (a bit each), its line.
export const FFLAG = Object.freeze({ dwell: 0x80, full: 0x40, burnt: 0x20 });   // (in the boat byte, over the BOATS index. burnt: its secs is then how long it has been: the fire a late joiner sees is as old as it really is)
/** a boat a rocket has burnt (2026-11-06, the owner: "everything should blow up"; server/rpg.mjs burnBoat, src/ferry/index.js burnLook): out of service s seconds, then towed back to a free berth of its line on its timetable -
 *  once nobody is within watchR m of it or that berth, watchS at the longest. fireS it burns, then smoulders. It settles this low (m) and lists this far (rad) on the room's record over settleS. hurt: the least it does to a player aboard;
 *  fuseS: from the hit to its going up; off: how fast a player aboard is thrown over the side (m/s) */
export const BOAT_BURNT = Object.freeze({ s: 180, watchS: 300, watchR: 140, fireS: 70, sink: 0.55, list: 0.14, settleS: 12, hurt: 30, fuseS: 0.4, off: 3.6 });
const HULLS = Object.freeze([Object.freeze({ len: 25, wid: 6.9, top: 7 }), Object.freeze({ len: 16, wid: 5.6, top: 7 })]);
/** a boat's hull as a rocket meets it: length, beam (src/ferry/model.js, src/ferry/kittycat.js), its top over the river. b: its kind (BOATS) */
export const hullOf = b => (b === 1 ? HULLS[1] : HULLS[0]);
export const FERRY_REC_BYTES = 1 + 1 + 8 + 2 + 2 + 3 + 1 + 1 + 2 + 1 + 4 + 1;
const qT = v => Math.max(-127, Math.min(127, Math.round((v || 0) / 0.002)));
export function encodeFerries(w, tick, list, n = list.length) {
  w.reset().u8_(MSG.FERRIES).u32(tick).u8_(n);
  for (let i = 0; i < n; i++) {
    const f = list[i];
    w.u8_(f.idx).u8_((f.boat & 0x1f) | (f.dwell ? FFLAG.dwell : 0) | (f.full ? FFLAG.full : 0) | (f.burnt ? FFLAG.burnt : 0)).f32(f.x).f32(f.z).u16(qAngle(f.heading))
      .i16(Math.max(-32767, Math.min(32767, Math.round((f.u || 0) * 100)))).i8(qT(f.pitch)).i8(qT(f.roll)).i8(Math.max(-127, Math.min(127, Math.round((f.heave || 0) * 100))))
      .u8_(f.at ?? 255).u8_(f.next ?? 255).u16(Math.max(0, Math.min(65535, Math.round(f.secs || 0)))).u8_(Math.max(0, Math.min(255, f.pax | 0))).u32(f.taken >>> 0).u8_(f.line | 0);
  }
  return w.bytes();
}
export function decodeFerries(r) {
  const tick = r.u32(), n = r.u8_();
  if (n > FERRY_MAX) throw new RangeError('ferries ' + n);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const idx = r.u8_(), b = r.u8_();
    out[i] = { idx, id: FERRY_ID0 + idx, boat: b & 0x1f, dwell: !!(b & FFLAG.dwell), full: !!(b & FFLAG.full), burnt: !!(b & FFLAG.burnt), x: r.f32(), z: r.f32(), heading: dqAngle(r.u16()), u: r.i16() / 100,
      pitch: r.i8() * 0.002, roll: r.i8() * 0.002, heave: r.i8() / 100, at: r.u8_(), next: r.u8_(), secs: r.u16(), pax: r.u8_(), taken: r.u32(), line: r.u8_() };
  }
  return { tick, ferries: out };
}
/** BOARD (screen -> room, MSG.BOARD): up the gangway onto that ferry (its id); the room decides (alongside here, a place free) */
export function encodeBoard(w, id) { return w.reset().u8_(MSG.BOARD).u16(id).bytes(); }
export function decodeBoard(r) { return { id: r.u16() }; }
export { Writer, Reader };
