// The people at the bus stops online (sync-world2, 2026-10-30; docs/online/SHARED_WORLD.md 4.1 "Bus stops"): every screen
// in a room draws the same people waiting at the same stops, the same ones walking to the door and in when one of the
// room's buses opens its doors there (BUS_STOP 101: the room's traffic, server/people.mjs), the same ones stepping off
// and walking away, and the same people sat in that bus after it. A pure function of (the room's seed, the world tick,
// the road graph's stops - static data - and the room's BUS_STOP events). No three.js, no Math.random
// (tools/test_busstop_sched.mjs).
//
//   const S = busStopsOf(RN)                    the stops of the bus network: [{ id, x, z (the pole), ax, az (along the
//                                               kerb, the way the buses go), ox, oz (out from the road), name }]
//   peopleAt(seed, stop, tick, events, out)     who is at a stop at world tick (events: that stop's BUS_STOPs, oldest
//                                               first [{ tick, bus, x, z (the front door) }]) -> out [{ key, phase, x, z, h, v, look }]
//   alightersOf(seed, ev, stop, tick, out)      the people off a bus at a stop, walking away
//   riderKey(ev)                                the key the people seated in a bus are dealt from (src/busriders.js
//                                               dealRoom: re-dealt at each of its stops)
// Integers decide (windows, counts, arrivals, the order of boarding: hashes and ticks); floats only place them.
import { hash32, hash01, hashInt, DOMAIN, TICK_HZ } from './worldseed.js';

export const STOP = Object.freeze({
  WIN: 90 * TICK_HZ,          // ticks: a waiter window (each stop's arrivals are dealt per window)
  MAX_ARR: 2,                 // the most arrivals a window (0-2 by hash: ~1 a minute and a half at a stop)
  MAX_WAIT: 4,                // the most standing at one stop (the first four by arrival; a later one walks past)
  WAIT_MAX: 6 * 60 * TICK_HZ, // ticks: no bus in six minutes - they give up and walk off
  WALK: 1.3,                  // m/s walking in and off
  BRISK: 1.5,                 // m/s to the door (the bus is waiting)
  IN_FROM: 24,                // m along the kerb they walk in from (and off to)
  BOARD_GAP: 14,              // ticks between two getting on
  BOARD_AFTER: 30,            // ticks after the doors open the first steps off the kerb (the BUS_STOP reaches a screen within
                              // its trip: a walk begun on its tick was drawn jumping 0.3-0.6 m on the screen it came to late)
  OFF_MAX: 3,                 // the most off a bus at a stop (0-2 by hash, a third of the time 3)
  OFF_WALK: 30,               // m they walk away along the footpath, then they are the crowd's again
  BOARDED: 8 * TICK_HZ,       // ticks a boarder's walk to the door may take (then aboard)
});
const LIFE = STOP.WAIT_MAX + 40 * TICK_HZ;   // ticks: the longest a waiter is about (walk in, wait, walk off)

/** the stops on the bus network (RN: src/osm/roadnet.js's graph - static data, the same on every device and in the room) */
export function busStopsOf(RN) {
  const out = [];
  for (const e of RN?.edges || []) {
    if (!e.stops || !e.busOk) continue;
    for (const st of e.stops) {
      if (!Number.isInteger(st.id)) continue;
      // the kerb's way at the stop (along the edge's polyline at s) and out from the road (towards the pole)
      let acc = 0, ax = 1, az = 0, rx = st.x, rz = st.z;
      const p = e.pts;
      for (let i = 1; i < p.length; i++) {
        const dx = p[i][0] - p[i - 1][0], dz = p[i][1] - p[i - 1][1], l = Math.sqrt(dx * dx + dz * dz);
        if (acc + l >= st.s || i === p.length - 1) { const t = l > 0 ? Math.max(0, Math.min(1, (st.s - acc) / l)) : 0; ax = dx / (l || 1); az = dz / (l || 1); rx = p[i - 1][0] + dx * t; rz = p[i - 1][1] + dz * t; break; }
        acc += l;
      }
      let ox = st.x - rx, oz = st.z - rz; const ol = Math.sqrt(ox * ox + oz * oz);
      if (ol < 0.3) { ox = az; oz = -ax; } else { ox /= ol; oz /= ol; }
      out.push({ id: st.id, name: st.name || '', x: st.x, z: st.z, ax, az, ox, oz, edge: e.i });
    }
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}

/** a person's look's seed (src/busstops.js deals the look from it: crowdLook with a stream of it) */
const lookSeed = (seed, a, b, c) => hash32(seed, DOMAIN.bus, a, b, c);

/** where waiter j stands at a stop: along the kerb from the pole, back from the road */
function spotOf(st, j, out) {
  const along = (j % 2 ? -1 : 1) * (0.8 + 1.1 * (j >> 1)) - 0.6, back = 1.1 + 0.35 * (j % 3);
  out.x = st.x + st.ax * along + st.ox * back; out.z = st.z + st.az * along + st.oz * back;
  return out;
}
const _a = { x: 0, z: 0 }, _b = { x: 0, z: 0 };
/** p at the share u of the way from a to b, walking: into o (h: the way they face) */
function walk(o, ax, az, bx, bz, u) {
  o.x = ax + (bx - ax) * u; o.z = az + (bz - az) * u;
  if (bx !== ax || bz !== az) o.h = Math.atan2(bx - ax, bz - az);
  return o;
}

/** the arrivals at a stop that may be about at tick: [{ key, at (tick), side }] in arrival order (into out) */
function arrivals(seed, st, tick, out) {
  out.length = 0;
  const w0 = Math.floor((tick - LIFE) / STOP.WIN), w1 = Math.floor(tick / STOP.WIN);
  for (let w = w0; w <= w1; w++) {
    const n = hashInt(STOP.MAX_ARR + 1, seed, DOMAIN.bus, st.id, w, 1);
    for (let j = 0; j < n; j++) {
      const at = w * STOP.WIN + Math.floor(hash01(seed, DOMAIN.bus, st.id, w, 2 + j) * STOP.WIN);
      if (at > tick || at < tick - LIFE) continue;
      out.push({ key: `${st.id}:${w}:${j}`, at, side: hash32(seed, DOMAIN.bus, st.id, w, 9 + j) & 1, look: lookSeed(seed, st.id, w, 20 + j) });
    }
  }
  out.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  return out;
}

const _arr = [];
/** who is at stop st at world tick (events: its BUS_STOPs, oldest first) -> out: [{ key, phase: 'in' | 'wait' | 'board' |
 *  'off', x, z, h (facing), v (m/s: walking or standing), look (u32: their look's seed) }] (records pooled in out's own) */
export function peopleAt(seed, st, tick, events, out) {
  const pool = out.pool || (out.pool = []);
  for (const o of out) pool.push(o);
  out.length = 0;
  const L = arrivals(seed, st, tick, _arr);
  // the spots: taken in arrival order, a spot freed when its waiter boards or gives up (at most MAX_WAIT standing)
  const spotFree = [-1e9, -1e9, -1e9, -1e9];
  for (const A of L) {
    // its walk in: IN_FROM m along the kerb to its spot
    let j = -1; for (let k = 0; k < STOP.MAX_WAIT; k++) if (spotFree[k] <= A.at) { j = k; break; }
    if (j < 0) continue;                                    // (the stop is full: they walk on past - not one of its people)
    spotOf(st, j, _b);
    const sg = A.side ? 1 : -1, fx = _b.x + st.ax * STOP.IN_FROM * sg, fz = _b.z + st.az * STOP.IN_FROM * sg;
    const inT = Math.ceil(STOP.IN_FROM / STOP.WALK * 30), stand = A.at + inT;
    // the first bus at this stop once they stand there (the order they got there: one after another to the door)
    let bus = null, order = 0;
    for (const e of events) if (e.tick >= stand && e.tick < A.at + STOP.WAIT_MAX) { bus = e; break; }
    if (bus) { for (const B of L) { if (B === A) break; if (B.at + inT <= bus.tick && B.at + inT > bus.tick - STOP.WAIT_MAX) order++; } }
    const end = bus ? bus.tick + STOP.BOARD_AFTER + order * STOP.BOARD_GAP + STOP.BOARDED : A.at + STOP.WAIT_MAX + Math.ceil(STOP.IN_FROM / STOP.WALK * 30);
    spotFree[j] = bus ? bus.tick : A.at + STOP.WAIT_MAX;
    if (tick >= end) continue;
    const o = pool.pop() || {};
    o.key = A.key; o.look = A.look; o.stop = st.id;
    if (tick < stand) { walk(o, fx, fz, _b.x, _b.z, (tick - A.at) / inT); o.phase = 'in'; o.v = STOP.WALK; }
    else if (bus && tick >= bus.tick + STOP.BOARD_AFTER + order * STOP.BOARD_GAP) {
      // to the door: from the spot to the bus's front door, then aboard
      const t0 = bus.tick + STOP.BOARD_AFTER + order * STOP.BOARD_GAP, dx = bus.x - _b.x, dz = bus.z - _b.z, d = Math.sqrt(dx * dx + dz * dz), dur = Math.max(1, Math.ceil(d / STOP.BRISK * 30));
      if (tick - t0 >= dur) continue;                        // (aboard)
      walk(o, _b.x, _b.z, bus.x, bus.z, (tick - t0) / dur); o.phase = 'board'; o.v = STOP.BRISK;
    } else if (!bus && tick >= A.at + STOP.WAIT_MAX) {
      // no bus came: off the way they came
      const t0 = A.at + STOP.WAIT_MAX;
      walk(o, _b.x, _b.z, fx, fz, (tick - t0) / inT); o.phase = 'off'; o.v = STOP.WALK;
    } else { o.x = _b.x; o.z = _b.z; o.h = Math.atan2(-st.ox, -st.oz); o.phase = 'wait'; o.v = 0; }   // (facing the road)
    out.push(o);
  }
  return out;
}

/** the people off bus ev (a BUS_STOP: { tick, bus, x, z }) at stop st at world tick -> pushed into out (pooled like peopleAt's) */
export function alightersOf(seed, ev, st, tick, out) {
  const pool = out.pool || (out.pool = []);
  const n = Math.min(STOP.OFF_MAX, hashInt(3, seed, DOMAIN.bus, ev.bus, ev.tick, 1) + (hashInt(3, seed, DOMAIN.bus, ev.bus, ev.tick, 2) === 0 ? 1 : 0));
  for (let j = 0; j < n; j++) {
    const t0 = ev.tick + STOP.BOARD_AFTER + 15 + j * 24;   // (after the doors open and the event has reached every screen)
    if (tick < t0) continue;
    const sg = (hash32(seed, DOMAIN.bus, ev.bus, ev.tick, 3 + j) & 1) ? 1 : -1;
    // out of the door, a step back from the kerb, then along the footpath
    const ax = ev.x + st.ox * 1.6, az = ev.z + st.oz * 1.6, bx = ax + st.ax * STOP.OFF_WALK * sg, bz = az + st.az * STOP.OFF_WALK * sg;
    const t1 = t0 + Math.ceil(1.6 / STOP.WALK * 30), t2 = t1 + Math.ceil(STOP.OFF_WALK / STOP.WALK * 30);
    if (tick >= t2) continue;
    const o = pool.pop() || {};
    o.key = `off${ev.bus}:${ev.tick}:${j}`; o.look = lookSeed(seed, ev.bus, ev.tick, 40 + j); o.stop = st.id; o.phase = 'alight'; o.v = STOP.WALK;
    if (tick < t1) walk(o, ev.x, ev.z, ax, az, (tick - t0) / (t1 - t0)); else walk(o, ax, az, bx, bz, (tick - t1) / (t2 - t1));
    out.push(o);
  }
  return out;
}
/** a bus's front door on the kerb side, a step out onto the footpath (src/busservice.js doorPoint's): the room sends it with
 *  the BUS_STOP (server/people.mjs), so every screen walks its boarders to the same spot */
export function doorOf(c, out = { x: 0, z: 0 }) {
  const lx = (c.wid || 2.55) / 2 + 0.7, lz = (c.len || 12.2) / 2 - 1.3;
  out.x = c.x + lx * c.dz + lz * c.dx; out.z = c.z - lx * c.dx + lz * c.dz;
  return out;
}
/** the longest a BUS_STOP matters to the people at a stop (ticks): the room keeps it this long for a joiner */
export const EVENT_LIFE = LIFE + STOP.WIN;
/** the key the people sat in bus `bus` are dealt from after stop event ev (none yet: its first deal) */
export const riderKey = (seed, bus, ev) => hash32(seed, DOMAIN.bus, bus, ev ? ev.tick : 0, 77);
