// Buses at their stops: people waiting at the stop get on, riders get off.
//
// src/osm/traffic.js calls onBusStop(bus, stop) when a traffic bus pulls up at a stop with its doors open and
// onBusDepart(bus) when it pulls out. Riders are src/busriders.js's (the people seen sitting in the bus).
//   - near the player (NEAR): the people waiting at that stop walk to the front door and get on (they take a seat in
//     the bus, in their own clothes, and leave the footpath), and the riders who get off step out of the doors onto the
//     footpath and walk away as ordinary pedestrians. The bus holds at the stop, doors open, until the last one is
//     aboard (at most HOLD s more).
//   - further away nobody sees it: the numbers change (a few off, a few on) without anyone walking.
//   - waiting: a few people walk to the stops near the player and wait there for the bus (src/npc/activities.js
//     'go_to' then 'wait', the same actions everyday life uses), so a bus pulling in has someone to pick up.
// Pedestrians come and go the way src/osm/peds.js recycles them: someone stepping off a bus is a background
// pedestrian from out of sight, re-dressed as the rider and put at the door; someone who boards is moved out of
// sight, where the crowd turns them into someone new.
import { crowdLook } from './crowdlook.js';
import { recycleIdentity } from './npc/identity.js';
import { sight } from './sight.js';

export const BUS = {
  NEAR: 110,          // m from the player: boarding and alighting happen on foot
  HOLD: 14,           // s: the longest a bus waits for people still walking to its door
  P_OFF: 0.3,         // chance each rider gets off at a stop
  WAIT_R: 9,          // m from the stop pole: who counts as waiting there
  SEED_R: 120,        // m: stops this close to the player get people waiting
  SEED_EVERY: 2.5,    // s between looking for someone to send to a stop
  MAX_WAIT: 3,        // people waiting at one stop (fewer late at night)
  BOARD_R: 1.7,       // m from the door: on the bus
};

/**
 * ctx: { traffic, peds, riders (src/busriders.js), life (src/npc/activities.js), dest (src/npc/destinations.js),
 *        player, hour(), held(p) (in a conversation), W } - getters are fine. R: rng.
 */
export function createBusService(ctx, R = Math.random) {
  const S = { waiting: [], boarding: [], seedT: 1, stats: { stops: 0, nearStops: 0, alighted: 0, boarded: 0, offAway: 0, onAway: 0, sent: 0, gaveUp: 0 } };
  const T = () => ctx.traffic, P = () => ctx.peds, RD = () => ctx.riders, LIFE = () => ctx.life, DEST = () => ctx.dest;
  const pl = () => ctx.player || { x: 0, z: 0 };
  const near = (x, z, r) => Math.hypot(x - pl().x, z - pl().z) < r;

  // the bus's door on the kerb side (+X of the bus), stepped 0.7 m out onto the footpath; rear = the centre door
  function doorPoint(c, rear = false) {
    const lx = c.wid / 2 + 0.7, lz = rear ? -0.5 : c.len / 2 - 1.3;
    return { x: c.x + lx * c.dz + lz * c.dx, z: c.z - lx * c.dx + lz * c.dz };
  }
  const free = p => p && !(p.down > 0) && !p.ctrl && !p.h?.rag && !p.wade && !p.npcIdentity?.persistent && !p.explicit && !ctx.held?.(p) && !(p.scared > 0);
  const idOf = p => p?.npcIdentity?.id;
  const busy = p => S.waiting.some(w => w.p === p) || S.boarding.some(b => b.p === p);

  // ---------------------------------------------------------------- off the bus
  // a background pedestrian from out of sight becomes the rider stepping off (src/osm/peds.js does the same when it
  // relocates someone: the old activity ends, new clothes, a new identity)
  function takePed() {
    const peds = P(); if (!peds) return null;
    let best = null, bd = 0;
    for (const p of peds.list) {
      if (!free(p) || p.mode !== 'roam' || busy(p)) continue;
      const d = Math.hypot(p.x - pl().x, p.z - pl().z);
      // (out of sight: src/sight.js with the camera known - a person you can see doesn't vanish to step off a bus)
      if (d > bd && (sight.ready ? !sight.seen(p.x, null, p.z, { r: 1, far: 120 }) : d > 90 || p.h?.root?.visible === false)) { bd = d; best = p; }
    }
    return best;
  }
  function stepOff(c, look, i) {
    const peds = P(), p = takePed(); if (!p) return false;
    const at = doorPoint(c, i % 2 === 1);
    try { peds.onRecycle?.(p); } catch { /* their old activity simply ends */ }
    p.nav = null; p.navPause = null; p.sit = null; p.mode = 'roam'; p.holdFace = null; p.waiting = false; p.v = 0; if (p.h) p.h.legFix = 0;
    p.x = at.x; p.z = at.z;
    peds._snapToGraph?.(p);                                // onto the nearest footpath: they walk off along it
    if (p.h?.dress && !p.h.rag) p.h.dress(look);
    recycleIdentity(p);
    if (p.h) { p.h.root.visible = true; p.h.setPos?.(p.x, ctx.W?.groundY?.(p.x, p.z) ?? 0, p.z, Math.atan2(at.x - c.x, at.z - c.z)); }
    return true;
  }

  // ---------------------------------------------------------------- on the bus
  const destId = st => `busstop:${st.id}`;
  function command(p, req) {
    const life = LIFE();
    if (life?.command) return life.command(p, req, { explicit: false, origin: 'bus' }).accepted;
    if (req.type === 'wait') return P()?.hold?.(p, { face: req.face || null });
    const d = req.targetId && DEST()?.get?.(req.targetId);
    return !!(d && P()?.navigateTo?.(p, d, { arrivalRadius: req.arrivalRadius ?? 1.2 })?.ok);
  }
  function release(p) { const life = LIFE(); const cur = life?.current?.(p); if (cur && cur.request.origin === 'bus') life.runner?.cancel?.(p, 'bus'); }
  /** the people waiting at stop st (sent there, or waiting for a bus of their own accord) */
  function waitersAt(st) {
    const out = [];
    // (on their way to it and nearly there: they hurry for the bus rather than watch it go)
    for (const w of S.waiting) if (w.st.id === st.id && idOf(w.p) === w.id && free(w.p) && (w.phase === 'wait' || Math.hypot(w.p.x - st.x, w.p.z - st.z) < 30)) out.push(w.p);
    for (const p of P()?.list || []) {
      if (out.includes(p) || busy(p) || !free(p) || p.currentGoalId !== 'wait_bus') continue;
      if (Math.hypot(p.x - st.x, p.z - st.z) < BUS.WAIT_R) out.push(p);
    }
    return out;
  }
  function boardAt(c, st) {
    const list = waitersAt(st), at = doorPoint(c), dest = DEST();
    if (!list.length) return 0;
    const id = `busdoor:${c.mesh?.id ?? 0}`;
    dest?.meetPoint?.(id, at.x, at.z);
    let n = 0;
    for (const p of list) {
      S.waiting = S.waiting.filter(w => w.p !== p);
      release(p);
      if (!command(p, { type: 'go_to', targetId: id, arrivalRadius: 1.0 })) {
        if (Math.hypot(p.x - at.x, p.z - at.z) > 4) continue;     // (right there: they just step on)
      }
      p.briskT = 8; p.brisk = 1.45;                              // (a quick step: the bus is waiting)
      S.boarding.push({ p, id: idOf(p), bus: c, t: 0 });
      n++;
    }
    return n;
  }
  function getOn(b) {
    const look = b.p.h?.look || crowdLook({ hour: ctx.hour?.() ?? 12 }, R);
    if (RD()?.board?.(b.bus.mesh, look) >= 0 || !RD()?.board) S.stats.boarded++;
    T().stats && (T().stats.boarded = (T().stats.boarded || 0) + 1);
    release(b.p);
    // off the footpath: out of the player's reach, so the crowd relocates them (and they become someone new)
    const p = b.p;
    p.nav = null; p.mode = 'roam';
    if (p.h) p.h.root.visible = false;
    p.x = pl().x + 1e5; p.z = pl().z + 1e5;
  }

  // ---------------------------------------------------------------- traffic hooks
  function onBusStop(c, st) {
    S.stats.stops++;
    const riders = RD();
    const hour = ctx.hour?.() ?? 12, night = hour < 5.5 || hour > 22 ? 0.4 : 1;
    if (near(c.x, c.z, BUS.NEAR)) {
      S.stats.nearStops++;
      const off = riders?.alight?.(c.mesh, BUS.P_OFF, 6, R) || [];
      let i = 0;
      for (const look of off) if (stepOff(c, look, i++)) S.stats.alighted++;
      if (T()?.stats) T().stats.alighted = (T().stats.alighted || 0) + off.length;
      const n = boardAt(c, st);
      if (n) c.dwell = Math.max(c.dwell, 6);
    } else {
      // nobody watching: a few off, a few on
      const off = riders?.alight?.(c.mesh, BUS.P_OFF, 6, R) || [];
      S.stats.offAway += off.length;
      const on = Math.floor(R() * R() * 4 * night);
      for (let k = 0; k < on; k++) if (riders?.board?.(c.mesh, crowdLook({ hour }, R)) >= 0) S.stats.onAway++;
    }
  }
  function onBusDepart(c) {
    // anyone still walking to it missed it: they wait for the next one
    for (const b of S.boarding) if (b.bus === c) { b.missed = true; }
  }

  // ---------------------------------------------------------------- per step
  function update(dt) {
    const peds = P(), traffic = T();
    if (!peds || !traffic) return;
    // walking to the door
    for (let i = S.boarding.length - 1; i >= 0; i--) {
      const b = S.boarding[i]; b.t += dt;
      const p = b.p, c = b.bus;
      if (idOf(p) !== b.id || !free(p) || !traffic.cars.includes(c)) { S.boarding.splice(i, 1); release(p); continue; }
      const at = doorPoint(c);
      if (!b.missed && c.v < 0.5 && Math.hypot(p.x - at.x, p.z - at.z) < BUS.BOARD_R) { S.boarding.splice(i, 1); getOn(b); continue; }
      if (b.missed || b.t > BUS.HOLD + 4) { S.boarding.splice(i, 1); release(p); S.stats.gaveUp++; continue; }
      if (b.t < BUS.HOLD && c.dwell > 0) c.dwell = Math.max(c.dwell, 1.4);      // the driver waits, doors open
    }
    // sent to a stop: walking there, then waiting
    for (let i = S.waiting.length - 1; i >= 0; i--) {
      const w = S.waiting[i]; w.t += dt;
      const p = w.p, d = Math.hypot(p.x - w.st.x, p.z - w.st.z);
      if (idOf(p) !== w.id || !free(p) || w.t > 140 || !near(w.st.x, w.st.z, BUS.SEED_R + 60)) { S.waiting.splice(i, 1); release(p); continue; }
      if (w.phase === 'walk') {
        const cur = LIFE()?.current?.(p);
        if (d < 4.5 && (!cur || cur.request.type !== 'go_to' || p.mode === 'hold')) {
          w.phase = 'wait';
          release(p);
          const rd = ctx.W?.nearestRoad?.(p.x, p.z, 15, true);
          command(p, { type: 'wait', duration_s: 60, face: rd ? { x: rd.x, z: rd.z } : null });
        } else if (!cur && w.t > 3) { S.waiting.splice(i, 1); }               // their walk failed: never mind
      } else if (!LIFE()?.current?.(p) && w.t > 70) S.waiting.splice(i, 1);   // waited long enough: off they go
    }
    // send a few people to the stops near the player
    if ((S.seedT -= dt) <= 0) { S.seedT = BUS.SEED_EVERY; seed(); }
  }
  function seed() {
    const traffic = T(), peds = P(), dest = DEST();
    if (!traffic || !peds) return;
    const hour = ctx.hour?.() ?? 12, cap = hour < 5.5 || hour > 22.5 ? 1 : BUS.MAX_WAIT;
    const stops = stopsNear(traffic);
    if (!stops.length) return;
    const st = stops[Math.floor(R() * stops.length)];
    if (dest?.get && !dest.get(destId(st))) return;
    const at = S.waiting.filter(w => w.st.id === st.id).length + waitersAt(st).length;
    if (at >= cap) return;
    let best = null, bd = 50;
    for (const p of peds.list) {
      if (!free(p) || busy(p) || p.mode === 'sit' || LIFE()?.current?.(p)?.request?.explicit) continue;
      const d = Math.hypot(p.x - st.x, p.z - st.z);
      if (d < bd && d > 3) { bd = d; best = p; }
    }
    if (!best) return;
    if (!command(best, { type: 'go_to', targetId: destId(st), arrivalRadius: 2.5 })) return;
    S.waiting.push({ p: best, id: idOf(best), st, phase: 'walk', t: 0 });
    S.stats.sent++;
  }
  let _stops = null, _stopsAt = null;
  function stopsNear(traffic) {
    const p = pl();
    if (_stops && _stopsAt && Math.hypot(p.x - _stopsAt.x, p.z - _stopsAt.z) < 20) return _stops;
    _stopsAt = { x: p.x, z: p.z }; _stops = [];
    for (const e of traffic.E) if (e.stops && traffic.busNet?.[e.i]) for (const st of e.stops) if (Math.hypot(st.x - p.x, st.z - p.z) < BUS.SEED_R) _stops.push(st);
    return _stops;
  }

  return {
    onBusStop, onBusDepart, update, doorPoint,
    get stats() { return S.stats; }, get waiting() { return S.waiting; }, get boardingNow() { return S.boarding; },
    debug: () => ({ waiting: S.waiting.map(w => ({ stop: w.st.name || w.st.id, phase: w.phase, t: +w.t.toFixed(1) })), boarding: S.boarding.length, stats: { ...S.stats } }),
  };
}
