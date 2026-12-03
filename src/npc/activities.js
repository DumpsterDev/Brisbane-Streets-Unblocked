// Everyday life for the people of the city: goals -> validated actions -> the pedestrian controller -> results.
//   preUpdate(dt, ctx)   high-level decisions only (no body is moved here): goals about once a second per person,
//                        staggered; a new threat makes everyone near it think at once
//   (peds.update, locals.update, combat.update move the bodies)
//   postUpdate(dt, ctx)  each action looks at what really happened (arrived, sat, the player got there) and finishes
// Precedence (one owner of a person's feet at a time):
//   incapacitated (down, ragdoll) > combat (p.ctrl) > immediate escape > explicit interaction (asked by the player, a
//   conversation) > routine. A conversation with the player pauses the routine (it isn't destroyed); combat or a fall
//   cancels the action with an explicit result; a routine action cut short by a threat is resumed afterwards.
// Works with no agent service at all: goals, routes, benches and meetings are all local (offline mode).
//   createNpcActivities({ peds, destinations, social, player, W, env, held, now }) -> api (see the bottom)
import { ActionRunner } from './actions.js';
import { makeHandlers } from './handlers.js';
import { chooseGoal, GOALS, ACTIVITY } from './goals.js';
import { promoteIdentity } from './identity.js';

export const ACT = {
  radius: 110,             // m from the player: people further off just walk about (they get recycled out there)
  think: 1.0,              // s between goal checks for one person (staggered)
  maxPersistent: 16,       // people who stay themselves (talked to, helped, wronged): the oldest far one is let go
  energyUse: 0.0035,       // per second walking (a few minutes of walking before a sit-down looks good)
  energyIdle: 0.002,       // per second recovered standing about
  visitR: [40, 160],       // m: how far an everyday walk goes
  stroll: 0.5,             // share of everyday walks to just somewhere else on the footpaths (not one of the named
                           // places and stops: those alone funnelled everyone down the same few routes)
};

export function createNpcActivities({ peds, destinations, social = null, player, W = null, env = null, held = null, interrupt = null, rng = Math.random, listeners = [] } = {}) {
  let clock = 0;
  const results = [];                       // a short log of results (debug: __game.npc.log)
  const threats = [];                       // { x, z, r, until, id }
  const runner = new ActionRunner(makeHandlers(peds, destinations), (res, npc) => onResult(res, npc));
  const promoted = [];                      // persistent people, oldest first
  const isHeld = p => !!held?.(p);
  const rctx = () => ({ now: clock, player, paused: p => isHeld(p) });

  // ------------------------------------------------------------------ results
  function onResult(res, npc) {
    results.push({ t: +clock.toFixed(2), ...res, request: undefined });
    if (results.length > 80) results.shift();
    const req = res.request || {};
    if (npc) {
      const goalId = npc.currentGoalId;
      if (goalId && GOALS.find(g => g.id === goalId)) {
        npc.goalCooldowns = npc.goalCooldowns || {};
        const g = GOALS.find(x => x.id === goalId);
        npc.goalCooldowns[goalId] = clock + (res.state === 'succeeded' ? g.cooldown : Math.max(10, g.cooldown * 0.5));
      }
      // a finished look in a window, however it was started (a goal, a command, a resume): not the same window again
      // straight away (the browse goal's cooldown, which only a goal-started browse would otherwise get)
      if (res.action === 'browse') { npc.goalCooldowns = npc.goalCooldowns || {}; npc.goalCooldowns.browse = Math.max(npc.goalCooldowns.browse ?? 0, clock + (GOALS.find(g => g.id === 'browse')?.cooldown ?? 60)); }
      npc.currentGoalId = null;
      if (req.explicit) npc.explicit = null;
      npc.activity = 'walking';
      if (res.state === 'succeeded' && npc.interrupted && npc.interrupted.targetId === req.targetId && npc.interrupted.type === req.type) npc.interrupted = null;
    }
    for (const fn of listeners) { try { fn(res, npc); } catch (err) { console.warn('[npc] result listener', err); } }
    // two people who walked up to each other stand and face each other a while (a chat may start: src/cityai.js)
    if (npc && req.type === 'meet' && res.state === 'succeeded' && req.partner)
      runner.start(npc, { type: 'wait', duration_s: 15, face: req.partner }, rctx());
  }

  // ------------------------------------------------------------------ the context a goal is chosen in
  function threatFor(p) {
    for (let i = threats.length - 1; i >= 0; i--) {
      const t = threats[i];
      if (clock > t.until) { threats.splice(i, 1); continue; }
      if (Math.hypot(p.x - t.x, p.z - t.z) < t.r) return t;
    }
    return null;
  }
  const threatNear = (x, z) => threats.some(t => clock <= t.until && Math.hypot(x - t.x, z - t.z) < t.r);
  function buildContext(p) {
    const ctx = { now: clock, threat: threatFor(p), player };
    if (ctx.threat) {
      const safe = destinations.safeFrom(p, ctx.threat, Math.max(45, ctx.threat.r + 15), clock);
      ctx.safeDestinationId = safe ? safe.id : null;
      return ctx;
    }
    if (p.interrupted) {
      const r = p.interrupted, ok = r.type === 'visit_bench' ? destinations.seats.has(r.targetId) && !destinations.ownerOf(r.targetId)
        : !!destinations.get(r.targetId);
      if (ok) ctx.resume = r; else p.interrupted = null;
    }
    if ((p.needs?.energy ?? 1) < 0.35) {
      const s = destinations.freeSeatNear(p, p.x, p.z, 60, p.npcIdentity?.id, clock);
      if (s) { ctx.availableBenchId = s.id; ctx.restFor = 20 + Math.floor(rng() * 40); }
    }
    if (destinations.nearWindow && p.currentGoalId !== 'browse' && rng() < 0.3) {   // a shop window right here, free
      const w = destinations.nearWindow(p.x, p.z, 7, p.npcIdentity?.id)[0];
      if (w && destinations.reachable(p, w, clock)) { ctx.windowHere = w.id; ctx.browseFor = 6 + Math.floor(rng() * 15); }
    }
    const stop = destinations.near('busstop', p.x, p.z, 4)[0];
    if (stop && p.currentGoalId !== 'wait_bus' && rng() < 0.35) {
      // waiting for the bus they face the road it comes along (not whichever way they happened to walk up)
      const rd = W?.nearestRoad?.(p.x, p.z, 15, true);
      ctx.busStopHere = { id: stop.id, face: rd ? { x: rd.x, z: rd.z } : null }; ctx.waitFor = 15 + Math.floor(rng() * 30);
    }
    if (social && rng() < 0.15) {
      const q = social.meetCandidate(p, peds.list, { now: clock, explicit: x => !!x.explicit, held: isHeld });
      if (q) {
        const mx = (p.x + q.x) / 2, mz = (p.z + q.z) / 2, pt = W?.snapWalkable?.(mx, mz, 6, {}, false) || { x: mx, z: mz };
        const id = `meet:${p.npcIdentity.id.slice(-6)}:${q.npcIdentity.id.slice(-6)}`;
        const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1;
        destinations.meetPoint(id, pt.x, pt.z);
        ctx.meet = { partner: q, request: { type: 'meet', targetId: id, partner: q, ox: -dx / d * 0.6, oz: -dz / d * 0.6, side: 1 },
          partnerRequest: { type: 'meet', targetId: id, partner: p, ox: -dx / d * 0.6, oz: -dz / d * 0.6, side: -1 } };
      }
    }
    // somewhere to walk to: a place, a stop or a bench 40-160 m off, reachable; or a stroll to anywhere on the footpaths
    // that far off (src/osm/peds.js randomSpot: in proportion to how much footpath there is)
    const walk = rng() < 0.5;
    if (walk && rng() < ACT.stroll && peds.randomSpot && destinations.strollPoint) {
      const s = peds.randomSpot(p.x, p.z, ACT.visitR[0], ACT.visitR[1]);
      if (s) { const d = destinations.strollPoint(`stroll:${p.npcIdentity?.id || p.seq}`, s.x, s.z); if (d && destinations.reachable(p, d, clock)) ctx.nextDestinationId = d.id; }
    } else if (walk) {
      const all = [...destinations.all.values()].filter(d => d.kind !== 'meet' && d.kind !== 'bench' && d.kind !== 'stroll');   // (sitting down is the rest goal)
      for (let k = 0; k < 4 && all.length; k++) {
        const d = all[Math.floor(rng() * all.length)], dd = Math.hypot(d.x - p.x, d.z - p.z);
        if (dd < ACT.visitR[0] || dd > ACT.visitR[1]) continue;
        if (destinations.reachable(p, d, clock)) { ctx.nextDestinationId = d.id; break; }
      }
    }
    return ctx;
  }

  // ------------------------------------------------------------------ deciding
  function startGoal(p, goal, gctx) {
    const req = goal.makeAction(p, gctx);
    const cur = runner.current(p);
    const routine = cur && !cur.request.explicit && cur.request.reason !== 'escape' ? cur.request : null;
    const res = runner.start(p, req, rctx());
    if (!res.accepted) {
      p.goalCooldowns = p.goalCooldowns || {};
      p.goalCooldowns[goal.id] = clock + 10;
      return false;
    }
    if (goal.id === 'escape' && routine) p.interrupted = stripRequest(routine);
    p.currentGoalId = goal.id;
    p.activity = ACTIVITY[goal.id] || 'walking';
    if (goal.id === 'meet' && gctx.meet) {                 // the other one walks over too (their routine is replaced)
      const q = gctx.meet.partner;
      if (!q.explicit && !isHeld(q) && runner.start(q, gctx.meet.partnerRequest, rctx()).accepted) { q.currentGoalId = 'meet'; q.activity = ACTIVITY.meet; }
    }
    return true;
  }
  const stripRequest = r => { const o = { ...r }; delete o.partner; return o; };
  function think(p) {
    if (p.down > 0 || p.ctrl) return;
    if (isHeld(p)) {                                          // talking to the player: the routine waits...
      const t = threatFor(p);
      if (!t || Math.hypot(p.x - t.x, p.z - t.z) >= Math.min(8, t.r * 0.5)) return;
      try { interrupt?.(p, 'danger'); } catch (err) { console.warn('[npc] interrupt', err); }   // ...not danger: the chat ends first
      if (isHeld(p)) return;
    }
    // busy with an action and nothing to get away from: they carry on whatever the context says (only escape may cut
    // in, and it needs a threat), so the context - route checks, a stroll spot, a meeting point - isn't worked out
    if (runner.current(p) && !threatFor(p)) return;
    const gctx = buildContext(p);
    // doing something they were asked to (showing the player the way): only danger right on top of them breaks it off,
    // not a scare down the street
    if (p.explicit && !(gctx.threat && Math.hypot(p.x - gctx.threat.x, p.z - gctx.threat.z) < Math.min(8, gctx.threat.r * 0.5))) return;
    const goal = chooseGoal(p, gctx, GOALS);
    if (!goal) return;
    const cur = runner.current(p);
    if (cur && goal.id === p.currentGoalId) return;           // carry on
    if (cur && !goal.urgent) return;                          // a routine action runs to its end
    startGoal(p, goal, gctx);
  }
  function managed(p, px, pz) {
    return p.npcIdentity?.persistent || (Math.abs(p.x - px) < ACT.radius && Math.abs(p.z - pz) < ACT.radius);
  }

  function preUpdate(dt) {
    clock += dt;
    const px = player?.x ?? 0, pz = player?.z ?? 0;
    for (const p of peds.list) {
      if (p.shared) continue;           // (online: a shared walker does what the room's schedule says; only adopted people have goals - src/multiplayer/walkers.js)
      const cur = runner.current(p);
      // incapacitated or fighting: whatever they were doing is over (an explicit result says why)
      if (p.down > 0 || p.h?.rag) { if (cur) { if (!cur.request.explicit && cur.request.reason !== 'escape') p.interrupted = stripRequest(cur.request); runner.cancel(p, 'incapacitated'); } continue; }
      if (p.ctrl) { if (cur) runner.cancel(p, 'combat'); continue; }
      if (!managed(p, px, pz)) continue;
      if (!p.needs) { p.needs = { energy: 0.4 + rng() * 0.6 }; p.thinkAt = clock + rng() * ACT.think * 2; }
      const moving = p.mode === 'roam' || (p.mode === 'nav' && !p.navPause);
      p.needs.energy = Math.max(0, Math.min(1, p.needs.energy + dt * (moving ? -ACT.energyUse : p.mode === 'sit' ? 0.01 : ACT.energyIdle)));
      if (clock >= (p.thinkAt ?? 0)) {
        p.thinkAt = clock + ACT.think * (0.8 + rng() * 0.4);
        try { think(p); } catch (err) { console.warn('[npc] think', p.npcIdentity?.id, err); }
      }
    }
  }
  function postUpdate(dt) {
    const c = rctx();
    for (const p of [...runner.active.keys()]) runner.update(p, dt, c);
  }

  // ------------------------------------------------------------------ outside
  /** something dangerous at (x, z): everyone within r thinks about getting away now */
  function threat(x, z, r = 25, secs = 12, kind = 'danger') {
    const t = { x, z, r, until: clock + secs, kind, id: `th${clock.toFixed(2)}` };
    threats.push(t);
    for (const p of peds.list) if (Math.hypot(p.x - x, p.z - z) < r) p.thinkAt = clock;
    return t;
  }
  /** an action asked for from outside (a validated conversation proposal, a mission): explicit, above the routine */
  function command(p, request, { explicit = true, origin = 'game' } = {}) {
    if (!p) return { accepted: false, reason: 'no_npc' };
    if (threatFor(p) && explicit) return { accepted: false, reason: 'danger' };
    const req = { ...request, explicit, origin };
    const res = runner.start(p, req, rctx());
    if (res.accepted) {
      if (explicit) p.explicit = { origin, type: req.type, actionId: res.actionId };
      p.currentGoalId = null;
      p.activity = ACTIVITY[req.type] || ACTIVITY[req.reason] || 'walking';
    }
    return res;
  }
  /** they matter now: persistent (never recycled); over the cap, the oldest one far from the player goes back to the crowd */
  function promote(p) {
    const id = promoteIdentity(p);
    const i = promoted.indexOf(p); if (i >= 0) promoted.splice(i, 1);
    promoted.push(p);
    while (promoted.length > ACT.maxPersistent) {
      const k = promoted.findIndex(q => q !== p && Math.hypot(q.x - (player?.x ?? 0), q.z - (player?.z ?? 0)) > 60);
      if (k < 0) break;
      const [q] = promoted.splice(k, 1);
      if (q.npcIdentity && !q.npcIdentity.known) q.npcIdentity.persistent = false;
    }
    return id;
  }
  /** a background person is about to be moved out of sight and become someone else (src/osm/peds.js onRecycle) */
  function recycled(p) {
    if (runner.current(p)) runner.cancel(p, 'despawned');
    if (p.npcIdentity?.id) destinations.dropStroll?.(`stroll:${p.npcIdentity.id}`);   // (their stroll's end goes with them)
    if (p.npcIdentity?.id) destinations.releaseAll(p.npcIdentity.id);
    p.interrupted = null; p.explicit = null; p.currentGoalId = null; p.goalCooldowns = null; p.needs = null; p.activity = 'walking';
  }
  /** the player's respawn / a reload: actions tied to the old scene end */
  function reset(reason = 'respawned') { runner.cancelAll(reason); }
  /** what a conversation may ask this person to do (the agent service gets this allowlist, never more) */
  function availableActions(p, { text = '', max = 6 } = {}) {
    const out = [];
    if (!p || p.down > 0 || p.ctrl || threatFor(p)) return out;
    out.push({ type: 'wait', max_duration_s: 20 });
    out.push({ type: 'follow_player', max_duration_s: 45 });
    const cands = [...destinations.all.values()].filter(d => d.kind !== 'meet' && d.kind !== 'bench' && d.name);
    const words = (text || '').toLowerCase();
    const named = cands.filter(d => words && d.name && words.includes(d.name.toLowerCase().split(/[,(]/)[0].trim()));
    const nearBy = cands.map(d => [Math.hypot(d.x - p.x, d.z - p.z), d]).filter(([dd]) => dd < 400).sort((a, b) => a[0] - b[0]).map(e => e[1]);
    const seen = new Set(), names = new Set();
    for (const d of [...named, ...nearBy]) {
      const nm = d.name.toLowerCase();
      if (out.length >= max + 2 || seen.has(d.id) || names.has(nm)) continue;   // (one per name: a square is one place)
      seen.add(d.id); names.add(nm);
      if (!destinations.reachable(p, d, clock)) continue;
      out.push({ type: 'lead_to', target_id: d.id, label: d.name });
    }
    return out;
  }
  /** a proposal from the agent service, checked again now (the world may have changed while it was thinking) */
  function validateProposal(p, proposal, offered) {
    if (!proposal || typeof proposal !== 'object') return { ok: false, reason: 'no_proposal' };
    const allowed = (offered || []).filter(a => a.type === proposal.type);
    if (!allowed.length) return { ok: false, reason: 'not_offered' };
    if (proposal.target_id != null && !allowed.some(a => a.target_id === proposal.target_id)) return { ok: false, reason: 'not_offered' };
    if (allowed[0].target_id != null && proposal.target_id == null) return { ok: false, reason: 'no_target' };
    const lim = allowed[0].max_duration_s;
    if (proposal.duration_s != null && (!Number.isFinite(proposal.duration_s) || proposal.duration_s < 0 || (lim != null && proposal.duration_s > lim))) return { ok: false, reason: 'bad_duration' };
    if (proposal.target_id != null && !destinations.get(proposal.target_id)) return { ok: false, reason: 'target_gone' };
    return { ok: true };
  }
  function proposalRequest(proposal) {
    const r = { type: proposal.type };
    if (proposal.target_id != null) r.targetId = proposal.target_id;
    if (proposal.type === 'wait' || proposal.type === 'follow_player') r.duration_s = proposal.duration_s ?? (proposal.type === 'wait' ? 10 : 30);
    return r;
  }
  return {
    preUpdate, postUpdate, threat, threatNear, command, promote, recycled, reset, availableActions, validateProposal, proposalRequest,
    current: p => runner.current(p), runner, onResult: fn => listeners.push(fn),
    get clock() { return clock; }, set clock(v) { clock = v; },
    get log() { return results; }, get threats() { return threats; }, get promoted() { return promoted; },
    stats: () => ({ ...runner.stats, active: runner.active.size, threats: threats.length, persistent: promoted.length }),
    _think: think, _context: buildContext,
  };
}
