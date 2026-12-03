// The city trains online: the wire and the small rules both sides share (2026-11-04; vehicle:city_train in src/sim/netkinds.js).
// The trains themselves are computed on every screen from the room's clock (src/rail/timetable.js room mode) and never sent.
// All that goes over the wire is a player getting on and off: the room then lets that body go where its screen says (it
// can't step a body on a train it doesn't run) and tells the others which train and where along it, so they draw the rider in
// their own copy of that train, with no lag (server/rail.mjs, src/multiplayer/online.js).
import { MSG } from './net.js';

export const RAIL_ID0 = 0xc000, RAIL_KEYS = 0x2000;              // (a rider's body record: veh = RAIL_ID0 + the trip's key, below the CityCats' 0xff00)
export const isRailId = id => id >= RAIL_ID0 && id < RAIL_ID0 + RAIL_KEYS;
export const railVeh = key => RAIL_ID0 + (key & (RAIL_KEYS - 1));
export const railKey = veh => veh - RAIL_ID0;
/** the render layer of the underground view (src/rail/tunnel.js): here, with nothing heavy, so src/multiplayer/online.js and the Node tests
 *  that load it never pull in three.js through tunnel.js (2026-11-10: test_mp_reconnect / bodies / ride / parity failed to start) */
export const TUNNEL_LAYER = 27;
export const RAIL_OP = Object.freeze({ board: 1, seat: 2, off: 3, warp: 4, door: 5, hit: 6, tryAt: 7 });   // (tryAt: the owner's ?try=crackhead / ?try=ride online - onto a platform's deck at x y z; only a room that says so, server/wrangler.toml RAIL_TRY: server/rail.mjs)   // (door, both ways: a player pressed a door's button - seat: car * 2 + door, x: the stop, y: s into it it opens. The room passes it on, and to whoever joins while it still matters: server/rail.mjs)

// (hit, both ways: a player struck someone at a station or on a train - key: the trip's key, x: the rest of the person's number (src/rail/riders.js personId), y: the service's clock then. They're computed on every screen, and this is what changes them: src/rail/stationflow.js hit)
// a rider's seat byte: bit 7 sitting, the rest how far back along the train (m / SEAT_STEP)
export const SEAT_STEP = 1.16;
export const seatByte = (u, sits) => (Math.max(0, Math.min(127, Math.round(u / SEAT_STEP))) | (sits ? 128 : 0)) & 255;
export const seatU = b => (b & 127) * SEAT_STEP;
export const seatSits = b => !!(b & 128);

/** up (and down, for door): op, the trip's key, the seat byte, a place (NaN: none). board: on a train (from where you stand, or a fade from a gate);
 *  seat: moved along it; off: off it, onto that place; warp: through a station's gates, from a way in to a way out */
export function encodeRail(w, op, key = 0, seat = 0, x = NaN, y = NaN, z = NaN) {
  return w.reset().u8_(MSG.RAIL).u8_(op).u16(key).u8_(seat).f32(x).f32(y).f32(z).bytes();
}
export function decodeRail(r) { return { op: r.u8_(), key: r.u16(), seat: r.u8_(), x: r.f32(), y: r.f32(), z: r.f32() }; }
