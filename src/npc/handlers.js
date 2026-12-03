// What people can actually do (src/npc/actions.js ActionRunner handlers). Each one commands the pedestrian
// controller (src/osm/peds.js: navigateTo / hold / sitAt / standUp) and checks what really happened: arrived, sat,
// the person they were showing the way got there. None moves a body itself.
//   go_to        { targetId, arrivalRadius?, reason?: 'escape' }   walk there (seated: stand up first)
//   wait         { duration_s (<= 60), face?: { x, z } }           stand there
//   visit_bench  { targetId: seat slot id, duration_s }           reserve -> approach -> turn -> sit -> wait -> stand ->
//                                                                  release (the seat is released however it ends)
//   lead_to      { targetId }   show the player the way: walks ahead, waits when they fall behind (the route is kept,
//                               the destination never drags toward the player), carries on when they catch up,
//                               gives up after they've been gone a while; succeeds only when the player is there too
//   follow_player { duration_s (<= 60) }   walk after the player, keeping a couple of metres off
//   meet         { targetId: meeting point id, partner: person }   walk up to someone and stand facing them
import { fail } from './actions.js';

const D2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const ESCORT = { waitDist: 9, resumeDist: 5, absent: 60, lost: 70, there: 8 };

const busy = npc => npc.down > 0 ? 'npc_down' : npc.ctrl ? 'npc_busy' : '';

/** start walking to `target` (standing up first if they're on a seat): data.routeId, or data.pendingStand */
function startWalk(peds, npc, action, target, radius) {
  const st = peds.seatStatus(npc);
  if (st === 'turning' || st === 'sitting' || st === 'seated' || st === 'standing') {
    if (st !== 'standing') peds.standUp(npc, { quick: action.request.reason === 'escape' });
    action.data.pendingStand = { target, radius };
    return;
  }
  const r = peds.navigateTo(npc, target, { arrivalRadius: radius });
  if (!r.ok) throw fail(r.reason);
  action.data.routeId = r.routeId;
  fitTimeout(peds, npc, action);
}
// a timeout that fits the walk: the route's length at a slow pace, plus time for a few signal cycles at crossings
function fitTimeout(peds, npc, action) {
  const rem = npc.nav && peds._remaining ? peds._remaining(npc) : 0;
  const crossings = npc.nav ? npc.nav.path.filter(ei => peds.net.edges[ei]?.cross?.sig).length : 0;
  action.timeout = Math.max(action.timeout, action.elapsed + 60 + rem / 0.6 + crossings * 70);
}
/** a walk waiting for them to stand: start it once they're up (null: still standing up; a result: it failed) */
function afterStand(peds, npc, action) {
  const ps = action.data.pendingStand;
  if (!ps) return null;
  const st = peds.seatStatus(npc);
  if (st !== 'stood' && st !== 'none') return 'wait';
  action.data.pendingStand = null;
  const r = peds.navigateTo(npc, ps.target, { arrivalRadius: ps.radius });
  if (!r.ok) return { state: 'failed', reason: r.reason };
  action.data.routeId = r.routeId;
  fitTimeout(peds, npc, action);
  return null;
}
function navResult(peds, npc) {
  const s = peds.navigationStatus(npc);
  if (s.state === 'arrived') return { state: 'succeeded' };
  if (s.state === 'failed') return { state: 'failed', reason: s.reason || 'route_failed' };
  if (s.state === 'idle') return { state: 'failed', reason: 'route_lost' };
  return null;
}

export function makeGoToHandler(peds, destinations) {
  return {
    timeout: 120,
    validate(npc, request, ctx) {
      const target = destinations.get(request.targetId);
      if (!target) return { ok: false, reason: 'unknown_target' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      if (!destinations.reachable(npc, target, ctx?.now ?? 0)) return { ok: false, reason: 'unreachable' };
      return { ok: true };
    },
    enter(npc, action) {
      const target = destinations.get(action.request.targetId);
      if (action.request.reason === 'escape') { npc.scared = Math.max(npc.scared || 0, 8); }   // hurry: fear sets the pace, never the crossing rules
      startWalk(peds, npc, action, { x: target.x, z: target.z, y: target.y }, action.request.arrivalRadius ?? (action.request.reason === 'escape' ? 2.5 : 1));
    },
    update(npc, action) {
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (!destinations.get(action.request.targetId)) return { state: 'failed', reason: 'target_gone' };
      const s = afterStand(peds, npc, action); if (s) return s === 'wait' ? null : s;
      if (action.request.reason === 'escape') npc.scared = Math.max(npc.scared || 0, 3);
      return navResult(peds, npc);
    },
    exit(npc, action) { if (action.data.routeId) peds.cancelNavigation(npc, action.data.routeId); },
  };
}

export function makeWaitHandler(peds) {
  return {
    timeout: 75,
    validate(npc, request) {
      const d = request.duration_s;
      if (!(Number.isFinite(d) && d >= 0 && d <= 60)) return { ok: false, reason: 'bad_duration' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      if (npc.mode === 'sit') return { ok: false, reason: 'seated' };
      return { ok: true };
    },
    enter(npc, action) { if (!peds.hold(npc, { face: action.request.face || null })) throw fail('cannot_hold'); },
    update(npc, action) {
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      return action.elapsed >= action.request.duration_s ? { state: 'succeeded' } : null;
    },
    exit(npc) { if (npc.mode === 'hold') peds.release(npc); },
  };
}

export function makeVisitBenchHandler(peds, destinations) {
  return {
    timeout: 200,
    validate(npc, request, ctx) {
      const slot = destinations.seats.get(request.targetId);
      if (!slot) return { ok: false, reason: 'unknown_target' };
      const d = request.duration_s ?? 30;
      if (!(Number.isFinite(d) && d > 0 && d <= 180)) return { ok: false, reason: 'bad_duration' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      const owner = destinations.ownerOf(slot.id);
      if (owner && owner !== npc.npcIdentity?.id) return { ok: false, reason: 'seat_taken' };
      if (!destinations.reachable(npc, { id: slot.id, ...slot.approach }, ctx?.now ?? 0)) return { ok: false, reason: 'unreachable' };
      return { ok: true };
    },
    enter(npc, action) {
      const slot = destinations.seats.get(action.request.targetId), id = npc.npcIdentity?.id;
      const r = destinations.reserve(slot.id, id);
      if (!r.ok) throw fail(r.reason);
      action.data.reserved = slot.id;
      action.data.phase = 'approach';
      startWalk(peds, npc, action, slot.approach, 0.45);
    },
    update(npc, action, dt) {
      const d = action.data;
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (destinations.ownerOf(d.reserved) !== npc.npcIdentity?.id) return { state: 'failed', reason: 'seat_lost' };
      if (d.phase === 'approach') {
        const s = afterStand(peds, npc, action); if (s) return s === 'wait' ? null : s;
        const n = navResult(peds, npc);
        if (!n) return null;
        if (n.state !== 'succeeded') return n;
        peds.cancelNavigation(npc, d.routeId); d.routeId = null;
        const r = peds.sitAt(npc, destinations.seatFor(d.reserved, npc));
        if (!r.ok) return { state: 'failed', reason: r.reason };
        d.phase = 'sitting';
        return null;
      }
      if (d.phase === 'sitting') { if (peds.seatStatus(npc) === 'seated') { d.phase = 'seated'; d.sat = 0; } return null; }
      if (d.phase === 'seated') {
        d.sat += dt;
        npc.needs && (npc.needs.energy = Math.min(1, npc.needs.energy + dt * 0.02));
        if (d.sat >= (action.request.duration_s ?? 30)) { peds.standUp(npc); d.phase = 'standing'; }
        return null;
      }
      if (d.phase === 'standing') return peds.seatStatus(npc) === 'stood' ? { state: 'succeeded' } : null;
      return null;
    },
    exit(npc, action, state) {
      const d = action.data;
      if (d.routeId) peds.cancelNavigation(npc, d.routeId);
      // cut short while sitting (danger, the player, recycled): up off the seat, a quick controlled stand-up
      if (state !== 'succeeded' && npc.mode === 'sit') peds.standUp(npc, { quick: true });
      if (d.reserved) destinations.release(d.reserved, npc.npcIdentity?.id);
      if (state === 'succeeded' && npc.mode === 'hold') peds.release(npc);
    },
  };
}

export function makeLeadToHandler(peds, destinations) {
  return {
    timeout: 300,
    validate(npc, request, ctx) {
      const target = destinations.get(request.targetId);
      if (!target) return { ok: false, reason: 'unknown_target' };
      if (!ctx?.player) return { ok: false, reason: 'no_player' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      if (!destinations.reachable(npc, target, ctx.now ?? 0)) return { ok: false, reason: 'unreachable' };
      return { ok: true };
    },
    enter(npc, action) {
      const t = destinations.get(action.request.targetId);
      action.data.absent = 0;
      startWalk(peds, npc, action, { x: t.x, z: t.z, y: t.y }, 1.5);
    },
    update(npc, action, dt, ctx) {
      const d = action.data, pl = ctx.player, t = destinations.get(action.request.targetId);
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (!t) return { state: 'failed', reason: 'target_gone' };
      const s = afterStand(peds, npc, action); if (s) return s === 'wait' ? null : s;
      const gap = D2(npc, pl);
      if (gap > ESCORT.lost) return { state: 'failed', reason: 'player_abandoned' };
      const nav = peds.navigationStatus(npc);
      if (nav.state === 'failed') return { state: 'failed', reason: nav.reason || 'route_failed' };
      if (nav.state === 'arrived') {                        // there: done when the player is here too
        peds.hold(npc, { face: pl });
        if (D2(pl, t) <= ESCORT.there) return { state: 'succeeded' };
        d.absent += dt;
        return d.absent > ESCORT.absent ? { state: 'failed', reason: 'player_abandoned' } : null;
      }
      if (nav.state !== 'moving') return { state: 'failed', reason: 'route_lost' };
      if (!d.waiting && gap > ESCORT.waitDist) { d.waiting = true; peds.pauseNavigation(npc, pl); }
      else if (d.waiting && gap < ESCORT.resumeDist) { d.waiting = false; d.absent = 0; peds.resumeNavigation(npc); }
      if (d.waiting) {
        npc.navPause = { x: pl.x, z: pl.z };                // keep looking at them
        d.absent += dt;
        if (d.absent > ESCORT.absent) return { state: 'failed', reason: 'player_abandoned' };
      }
      return null;
    },
    exit(npc, action) {
      peds.resumeNavigation(npc);
      if (action.data.routeId) peds.cancelNavigation(npc, action.data.routeId);
      if (npc.mode === 'hold') peds.release(npc);
    },
  };
}

export function makeFollowPlayerHandler(peds) {
  return {
    timeout: 80,
    validate(npc, request, ctx) {
      const d = request.duration_s ?? 30;
      if (!(Number.isFinite(d) && d > 0 && d <= 60)) return { ok: false, reason: 'bad_duration' };
      if (!ctx?.player) return { ok: false, reason: 'no_player' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      return { ok: true };
    },
    enter(npc, action, ctx) { action.data.next = 0; action.data.misses = 0; action.data.last = { x: ctx.player.x, z: ctx.player.z }; if (npc.mode === 'sit') startWalk(peds, npc, action, ctx.player, 2.5); },
    update(npc, action, dt, ctx) {
      const d = action.data, pl = ctx.player;
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (action.elapsed >= (action.request.duration_s ?? 30)) return { state: 'succeeded' };
      if (D2(npc, pl) > ESCORT.lost) return { state: 'failed', reason: 'player_abandoned' };
      const s = afterStand(peds, npc, action); if (s && s !== 'wait') return s;
      d.next -= dt;
      if (d.next <= 0) {
        d.next = 1.5;
        if (D2(npc, pl) < 3) { peds.hold(npc, { face: pl }); return null; }
        if (D2(d.last, pl) > 2 || peds.navigationStatus(npc).state !== 'moving') {
          d.last = { x: pl.x, z: pl.z };
          const r = peds.navigateTo(npc, { x: pl.x, z: pl.z }, { arrivalRadius: 2.5 });
          if (r.ok) d.routeId = r.routeId;
          else if (++d.misses > 3) return { state: 'failed', reason: r.reason };
        }
      }
      return null;
    },
    exit(npc) { peds.cancelNavigation(npc); if (npc.mode === 'hold') peds.release(npc); },
  };
}

export function makeMeetHandler(peds, destinations) {
  return {
    timeout: 120,
    validate(npc, request, ctx) {
      const t = destinations.get(request.targetId);
      if (!t) return { ok: false, reason: 'unknown_target' };
      if (!request.partner || request.partner.down > 0) return { ok: false, reason: 'no_partner' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      if (!destinations.reachable(npc, t, ctx?.now ?? 0)) return { ok: false, reason: 'unreachable' };
      return { ok: true };
    },
    enter(npc, action) {
      const t = destinations.get(action.request.targetId), side = action.request.side || 1;
      // each walks to their own side of the meeting point, a little over a metre apart
      const pt = { x: t.x + (action.request.ox || 0) * side, z: t.z + (action.request.oz || 0) * side };
      startWalk(peds, npc, action, pt, 0.8);
    },
    update(npc, action) {
      const partner = action.request.partner;
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (!partner || partner.down > 0 || partner.ctrl) return { state: 'failed', reason: 'partner_gone' };
      const s = afterStand(peds, npc, action); if (s) return s === 'wait' ? null : s;
      const nav = peds.navigationStatus(npc);
      if (nav.state === 'failed') return { state: 'failed', reason: nav.reason };
      if (nav.state === 'arrived' || nav.state === 'idle') {
        peds.hold(npc, { face: partner });
        if (D2(npc, partner) < 2.4 && (partner.mode === 'hold' || partner.mode === 'sit')) return { state: 'succeeded' };
      }
      return null;
    },
    exit(npc, action, state) {
      if (action.data.routeId) peds.cancelNavigation(npc, action.data.routeId);
      if (state !== 'succeeded' && npc.mode === 'hold') peds.release(npc);
    },
  };
}

// Window shopping (stage 9): walk up to a lit shop window, stand looking in for a while, carry on. One person per
// window (destinations.claim); the window comes free however it ends (done, danger, knocked down, recycled).
export function makeBrowseHandler(peds, destinations) {
  return {
    timeout: 90,
    validate(npc, request, ctx) {
      const w = destinations.get(request.targetId);
      if (!w || w.kind !== 'window') return { ok: false, reason: 'unknown_target' };
      const d = request.duration_s ?? 10;
      if (!(Number.isFinite(d) && d > 0 && d <= 40)) return { ok: false, reason: 'bad_duration' };
      const b = busy(npc); if (b) return { ok: false, reason: b };
      if (npc.mode === 'sit') return { ok: false, reason: 'seated' };
      const o = destinations.claimedBy(w.id);
      if (o && o !== npc.npcIdentity?.id) return { ok: false, reason: 'window_taken' };
      if (!destinations.reachable(npc, w, ctx?.now ?? 0)) return { ok: false, reason: 'unreachable' };
      return { ok: true };
    },
    enter(npc, action) {
      const w = destinations.get(action.request.targetId);
      if (!destinations.claim(w.id, npc.npcIdentity?.id)) throw fail('window_taken');
      action.data.claimed = w.id; action.data.phase = 'approach'; action.data.looked = 0;
      startWalk(peds, npc, action, { x: w.x, z: w.z, y: w.y }, 0.5);
    },
    update(npc, action, dt) {
      const d = action.data, w = destinations.get(action.request.targetId);
      if (busy(npc)) return { state: 'failed', reason: 'incapacitated' };
      if (!w || destinations.claimedBy(w.id) !== npc.npcIdentity?.id) return { state: 'failed', reason: 'window_lost' };
      if (d.phase === 'approach') {
        const s = afterStand(peds, npc, action); if (s) return s === 'wait' ? null : s;
        const n = navResult(peds, npc);
        if (!n) return null;
        if (n.state !== 'succeeded') return n;
        peds.cancelNavigation(npc, d.routeId); d.routeId = null;
        if (!peds.hold(npc, { face: w.face })) return { state: 'failed', reason: 'cannot_hold' };
        d.phase = 'looking';
        return null;
      }
      d.looked += dt;
      return d.looked >= (action.request.duration_s ?? 10) ? { state: 'succeeded' } : null;
    },
    exit(npc, action) {
      const d = action.data;
      if (d.routeId) peds.cancelNavigation(npc, d.routeId);
      if (npc.mode === 'hold') peds.release(npc);
      if (d.claimed) destinations.unclaim(d.claimed, npc.npcIdentity?.id);
    },
  };
}

export function makeHandlers(peds, destinations) {
  return {
    browse: makeBrowseHandler(peds, destinations),
    go_to: makeGoToHandler(peds, destinations),
    wait: makeWaitHandler(peds),
    visit_bench: makeVisitBenchHandler(peds, destinations),
    lead_to: makeLeadToHandler(peds, destinations),
    follow_player: makeFollowPlayerHandler(peds),
    meet: makeMeetHandler(peds, destinations),
  };
}
