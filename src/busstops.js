// The people at the bus stops online (sync-world2, 2026-10-30; ambient:bus_stop_people): solo has src/busservice.js
// (pedestrians sent to the stops, getting on and off the local traffic's buses). Online the local traffic is hidden - the
// buses are the room's - so this draws, on every screen alike, the room's schedule of them (src/sim/busstopsched.js):
// the people waiting at the stops near you, walking to the door and in when one of the room's buses opens its doors
// there (BUS_STOP 101 from the room's traffic: server/people.mjs), the ones stepping off and walking away, and the people
// sat in the room's buses (src/busriders.js dealRoom: dealt from the room's seed, the bus and its last stop).
//
//   const stops = createBusStops(ctx)   ctx: { scene, RN, Human, crowdLook, shared() (online.shared when ready, else null),
//                                         online(), player, groundY(x, z), phone }
//   stops.present(fdt)                  once a displayed frame: who is where at the frame's moment, their bodies posed
//   stops.roomBuses(found)              src/busriders.js gather: the room's buses and the key of their riders
//   stops.list / stats / dispose()
// Bodies: MakeHuman Humans (src/people.js) near you only (R m; the nearest MAX), each disposed when it goes (Human.dispose);
// their rig budget owner is 'busstops' (main.js). Solo: nothing (busservice.js runs).
import { busStopsOf, peopleAt, alightersOf, riderKey, EVENT_LIFE } from './sim/busstopsched.js';
import { MSG_PEOPLE } from './sim/net.js';

export const BUSSTOP_DRAW = Object.freeze({ pc: { r: 70, max: 16 }, phone: { r: 45, max: 6 } });
const lookRng = s => { let a = s | 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

export function createBusStops(ctx) {
  const B = ctx.phone ? BUSSTOP_DRAW.phone : BUSSTOP_DRAW.pc;
  const stats = { events: 0, made: 0, gone: 0, drawn: 0, boarded: 0 };
  let stops = null, byId = null, sh = null, off = null;
  const byStop = new Map(), lastOf = new Map();               // stop id -> its BUS_STOPs [{ tick, bus, x, z }] (oldest first); bus id -> its last
  const bodies = new Map(), arr = [];                         // key -> { h, key, ... }; arr: the same, a list (the crowd's source, the rig count)
  const now = [], tmp = [], tmpA = [], nearStops = [], want = new Set();
  let nearAt = null;
  function hook(s) {
    if (s === sh) return;
    off?.(); off = null; byStop.clear(); lastOf.clear(); sh = s;
    if (!s) return;
    off = s.on(MSG_PEOPLE.BUS_STOP, ev => {
      stats.events++;
      const bus = (ev.id >>> 16) & 0xffff, stop = ev.id & 0xffff, rec = { tick: ev.tick >>> 0, bus, x: ev.x, z: ev.z };
      let L = byStop.get(stop); if (!L) byStop.set(stop, L = []);
      if (L.some(e => e.tick === rec.tick && e.bus === bus)) return;   // (a replay of one already here)
      L.push(rec); L.sort((a, b) => a.tick - b.tick);
      const was = lastOf.get(bus); if (!was || was.tick < rec.tick) lastOf.set(bus, rec);
    });
  }
  function prune(tick) {
    for (const [k, L] of byStop) { while (L.length && tick - L[0].tick > EVENT_LIFE) L.shift(); if (!L.length) byStop.delete(k); }
    for (const [k, e] of lastOf) if (tick - e.tick > EVENT_LIFE * 4) lastOf.delete(k);
  }
  const NONE = [];
  function present(fdt) {
    const s = ctx.shared?.() || null;
    hook(s);
    if (!s) { if (bodies.size) clear(); return; }
    if (!stops) { stops = busStopsOf(ctx.RN); byId = new Map(stops.map(q => [q.id, q])); }
    const tick = s.time() * 30; if (!(tick === tick)) return;
    const P = ctx.player;
    if (!nearAt || Math.abs(P.x - nearAt.x) + Math.abs(P.z - nearAt.z) > 10) {
      nearAt = { x: P.x, z: P.z }; nearStops.length = 0;
      for (const q of stops) { const dx = q.x - P.x, dz = q.z - P.z; if (dx * dx + dz * dz < (B.r + 40) * (B.r + 40)) nearStops.push(q); }
      prune(Math.floor(tick));
    }
    // who is about, at the frame's moment (the whole tick and its share: the walks are linear in it)
    now.length = 0;
    for (const q of nearStops) {
      const evs = byStop.get(q.id & 0xffff) || NONE;   // (the wire carries the stop as u16: an OSM id of -169 is 65367)
      peopleAt(s.seed >>> 0, q, tick, evs, tmp);
      for (const o of tmp) now.push(copy(o));
      for (const e of evs) if (tick - e.tick < 40 * 30 && tick >= e.tick) {
        const pl = tmpA.pool || (tmpA.pool = []); for (const o of tmpA) pl.push(o); tmpA.length = 0;
        alightersOf(s.seed >>> 0, e, q, tick, tmpA); for (const o of tmpA) now.push(copy(o));
      }
    }
    for (const o of now) { const dx = o.x - P.x, dz = o.z - P.z; o.d = dx * dx + dz * dz; }
    now.sort((a, b) => a.d - b.d);
    want.clear();
    for (let i = 0; i < now.length && want.size < B.max; i++) if (now[i].d < B.r * B.r) want.add(now[i].key);
    for (const [k, b] of bodies) if (!want.has(k)) { drop(b); bodies.delete(k); const i = arr.indexOf(b); if (i >= 0) arr.splice(i, 1); }
    stats.drawn = 0;
    for (const o of now) {
      if (!want.has(o.key)) continue;
      let b = bodies.get(o.key);
      if (!b) {
        const look = ctx.crowdLook({ hour: 12.5 }, lookRng(o.look));
        // (the crowd on: born into it - the GPU crowd draws them, a rig only near you from its pool: main.js crowd.source)
        const h = new ctx.Human(look, look.height ?? 1, false, ctx.Human.crowdOn ? { crowd: true } : null);
        ctx.scene.add(h.root);
        b = { key: o.key, h, stop: o.stop }; bodies.set(o.key, b); arr.push(b); stats.made++;
      }
      b.x = o.x; b.z = o.z; b.phase = o.phase; b.v = o.v;
      b.h.setPos(o.x, ctx.groundY(o.x, o.z), o.z, o.h ?? 0);
      b.h.update(fdt, o.v, 'walk');
      stats.drawn++;
    }
  }
  const pool = [];
  function copy(o) { const c = pool.pop() || {}; c.key = o.key; c.x = o.x; c.z = o.z; c.h = o.h; c.v = o.v; c.phase = o.phase; c.look = o.look; c.stop = o.stop; c.d = 0; return c; }
  // (now's records back to the pool before the next frame)
  const _present = present;
  function frame(fdt) { for (const c of now) pool.push(c); _present(fdt); }
  function drop(b) { try { b.h.root.parent?.remove(b.h.root); b.h.dispose(); } catch { /* */ } stats.gone++; }
  function clear() { for (const b of bodies.values()) drop(b); bodies.clear(); arr.length = 0; }
  /** src/busriders.js gather: the room's buses on this screen, each with the key its riders are dealt from */
  const busTmp = [];
  function roomBuses(found) {
    const s = ctx.shared?.() || null, on = ctx.online?.();
    if (!s || !on?.busMeshes) return;
    busTmp.length = 0; on.busMeshes(busTmp);
    for (const e of busTmp) found.push({ mesh: e.mesh, v: { x: e.x, z: e.z, v: e.v, len: 0 }, where: 'room', vx: Math.sin(e.heading) * e.v, vz: Math.cos(e.heading) * e.v, key: riderKey(s.seed >>> 0, e.id, lastOf.get(e.id) || null) });
  }
  return {
    present: frame, roomBuses,
    get list() { return arr; },
    get events() { return byStop; },
    get stops() { return stops; },
    stats,
    dispose() { clear(); off?.(); off = null; sh = null; },
  };
}
