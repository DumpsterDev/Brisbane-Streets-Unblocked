// The shared world's wire (2026-10-29, docs/online/SHARED_WORLD.md section 6): the kernel's messages (WORLD 95, OWNERS 96,
// SKY 97) and the event header every event message of 97-109 starts with. Shared by the room (server/worldlog.mjs) and
// the game (src/multiplayer/world.js); the people's and the wild's own params follow the header (src/sim/peoplenet.js,
// src/sim/wildnet.js). Little-endian, small: an event is 18 B up and 22 B down plus its params.
//
//   event up   : kind u8 | op u8 | id u32 | tick u32 | x f32 | z f32 | params...
//   event down : kind u8 | from u16 | seq u16 | op u8 | id u32 | tick u32 | x f32 | z f32 | params...
//   refusal    : kind u8 | from u16 (the actor) | seq 0 | op 0 | id u32 | tick u32 | x f32 | z f32 | origOp u8 | why u8
// tick is the world tick it happened at (src/multiplayer/world.js tick()): a receiver applies it from then (a flight that
// began 150 ms ago starts 150 ms in). from 0 is the room itself (a retire after a player left). seq is the room's stamp
// (1-65535, wrapping; 0 is never an accepted event).
import { MSG_WORLD } from './net.js';

export const CLOCK_VERSION = 1;              // (WORLD: how tick() is to be read - a change here is a change of protocol)
export const EV_UP = 18, EV_DOWN = 22;       // bytes of the header each way (kind included)
export const EV_REFUSED = 0;                 // op 0 down: a refusal of the actor's own event
/** why the room refused an event (the refusal's why byte; server/worldlog.mjs counts them by name) */
export const REFUSE = Object.freeze({ bad: 1, far: 2, flood: 3, claimed: 4, stale: 5, busy: 6, rule: 7, owner: 8 });
export const REFUSE_NAME = Object.freeze(Object.fromEntries(Object.entries(REFUSE).map(([k, v]) => [v, k])));
/** SKY ops (the event's op byte): the storm over a mission player (op 1) until it ends (op 2), Riverfire's show (op 3) */
export const SKY = Object.freeze({ storm: 1, stormEnd: 2, fireworks: 3 });
export const SKY_STORM_R = 600;              // m: a storm shows for the players within this of where it is
export const OWNERS_PART = 255;              // pairs an OWNERS message carries at most

// ---------------------------------------------------------------- WORLD (95, down): the clock and the seed
/** WORLD: the room's seed, base (world tick = room tick + base), how the clock reads, and how many log events follow */
export function encodeWorld(w, { seed, base, clockVersion = CLOCK_VERSION, logCount = 0 }) {
  return w.reset().u8_(MSG_WORLD.WORLD).u32(seed >>> 0).u32(base >>> 0).u8_(clockVersion & 255).u16(Math.max(0, Math.min(65535, logCount | 0))).bytes();
}
export function decodeWorld(r) { return { seed: r.u32(), base: r.u32(), clockVersion: r.u8_(), logCount: r.u16() }; }

// ---------------------------------------------------------------- OWNERS (96, down): cell authority
/** OWNERS: n pairs from flat [area, owner, area, owner, ...] (owner 0: nobody now) - at most OWNERS_PART a message */
export function encodeOwners(w, flat, from = 0, n = (flat.length >> 1) - from) {
  n = Math.max(0, Math.min(OWNERS_PART, n));
  w.reset().u8_(MSG_WORLD.OWNERS).u8_(n);
  for (let i = 0; i < n; i++) { const k = (from + i) * 2; w.u16(flat[k] & 0xffff).u16(flat[k + 1] & 0xffff); }
  return w.bytes();
}
/** -> flat [area, owner, ...] (into out, emptied first) */
export function decodeOwners(r, out = []) {
  const n = r.u8_(); out.length = 0;
  for (let i = 0; i < n; i++) { out.push(r.u16(), r.u16()); }
  return out;
}

// ---------------------------------------------------------------- the event header (97-109)
/** the header of an event going up, on a reset writer: the params follow (w.u8_(...)...), then w.bytes() */
export function writeEventUp(w, kind, ev) {
  return w.reset().u8_(kind & 255).u8_(ev.op & 255).u32((ev.id || 0) >>> 0).u32((ev.tick || 0) >>> 0).f32(+ev.x || 0).f32(+ev.z || 0);
}
/** the header of an event read after its kind byte (the room's side): -> ev { op, id, tick, x, z } (the params are next) */
export function readEventUp(r, ev = {}) { ev.op = r.u8_(); ev.id = r.u32(); ev.tick = r.u32(); ev.x = r.f32(); ev.z = r.f32(); return ev; }
/** the header of an event read after its kind byte (the game's side): -> ev { from, seq, op, id, tick, x, z, refused, origOp, why } */
export function readEventDown(r, ev = {}) {
  ev.from = r.u16(); ev.seq = r.u16(); readEventUp(r, ev);
  ev.refused = ev.op === EV_REFUSED;
  if (ev.refused) { ev.origOp = r.left ? r.u8_() : 0; ev.why = r.left ? r.u8_() : 0; } else { ev.origOp = 0; ev.why = 0; }
  return ev;
}
/** the room's copy of an accepted event for the others: the up message with from and seq put in after the kind (-> ArrayBuffer) */
export function eventDown(up, from, seq) {
  const u = up instanceof Uint8Array ? up : new Uint8Array(up);
  const out = new Uint8Array(u.length + 4);
  out[0] = u[0]; out[1] = from & 255; out[2] = (from >> 8) & 255; out[3] = seq & 255; out[4] = (seq >> 8) & 255;
  out.set(u.subarray(1), 5);
  return out.buffer;
}
/** a refusal of the actor's own event (the header as sent, op 0, then the op refused and why) */
export function encodeRefusal(w, kind, from, ev, why) {
  return w.reset().u8_(kind & 255).u16(from & 0xffff).u16(0).u8_(EV_REFUSED).u32((ev.id || 0) >>> 0).u32((ev.tick || 0) >>> 0).f32(+ev.x || 0).f32(+ev.z || 0).u8_(ev.op & 255).u8_(why & 255).bytes();
}

// ---------------------------------------------------------------- SKY (97, up / down)
// The header with id = the show's seed (its shells, colours and bolt times are hashed from it: src/missions/m_riverfire.js
// showOf, m_storm.js boltsOf), x / z where it is, tick when it starts; the param: how long it lasts (s).
/** SKY up: { op, seed, tick, x, z, dur } */
export function encodeSky(w, { op, seed, tick, x, z, dur = 0 }) { return writeEventUp(w, MSG_WORLD.SKY, { op, id: seed, tick, x, z }).u16(Math.max(0, Math.min(65535, Math.round(dur)))).bytes(); }
/** the SKY params after the header (either way): ev.seed, ev.dur */
export function readSkyParams(r, ev) { ev.seed = ev.id >>> 0; ev.dur = r.left >= 2 ? r.u16() : 0; return ev; }
