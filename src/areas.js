// Area-based lazy creation (2026-10-18; docs/PHONE_MEMORY.md): a system that is only needed in one part of the city
// (the river corridor, a mission zone, a district) declares where, and is made when the player comes near and let go
// when they leave - with hysteresis, so walking along the edge doesn't make and drop it over and over.
//   const river = areaSystem({ name: 'waterways', dist: (x, z) => metresToTheRiver(x, z), inR: 350, outR: 600,
//     create: () => createRiver({...}),            // -> the system (or null); may be async
//     release: sys => sys.dispose(),               // everything it made: meshes, textures, rigs (population), listeners
//     budgetMB: 25 });                             // src/budget.js: only when the allowance has room
//   river.update(player.x, player.z)               // from the frame loop; checks at most every `everyMs`
//   river.get()                                    // the system or null - callers already use river?.x
//   ready: (d, t) => null | { release() }          // optional: "not yet" (null) without asking the budget, or a turn that
//                                                  // is given back when creation has really settled or the budget said
//                                                  // no (a shared queue of loads, src/greyblock.js: no ticket is held
//                                                  // while a block waits its turn)
// Rules: create() must be cheap enough not to make a >100 ms frame (split work across frames or make it at a loading
// step if it isn't); release() must free everything create() made (a leak here repeats every visit to the area).
import { budget } from './budget.js';
import { ResourceScope, abortError } from './memory/lifetime.js';

export function areaSystem({ name, dist, inR, outR, create, release = s => s?.dispose?.(), everyMs = 500, budgetMB = 0, now = () => performance.now(), ready = null }) {
  let sys = null, pending = null, owner = null, lastCheck = -1e9, made = 0, freed = 0, closed = false;
  const drop = () => {
    const scope = owner; owner = null; sys = null;
    for (const err of scope?.close() || []) console.warn(`[areas] ${name} release`, err);
  };
  const api = {
    name,
    get: () => sys,
    get stats() { return { live: !!sys, pending: !!pending, made, freed }; },
    update(x, z) {
      if (closed) return null;
      const t = now(); if (t - lastCheck < everyMs) return sys;
      lastCheck = t; const d = dist(x, z);
      if (d > outR) { drop(); return null; }
      if (sys || pending || d > inR) return sys;
      const turn = ready ? ready(d, t) : null;
      if (ready && !turn) return null;
      const ticket = budgetMB ? budget.reserve(name, budgetMB) : null;
      if (budgetMB && !ticket) { turn?.release?.(); return null; }
      const scope = owner = new ResourceScope(name);
      // Do not clear pending on cancellation: a replacement must wait for actual construction to stop.
      pending = Promise.resolve().then(() => {
        if (scope.closed) throw abortError();
        return create({ signal: scope.signal, scope });
      }).then(s => {
        if (!s) { if (owner === scope) drop(); return; }
        made++;
        if (scope.closed) { freed++; release(s); return; }
        sys = s; scope.defer(() => { freed++; release(s); });
      }).catch(err => {
        if (err?.name !== 'AbortError') console.warn(`[areas] ${name}`, err);
        if (owner === scope) drop();
      }).finally(() => { ticket?.release(); turn?.release?.(); pending = null; });
      return sys;
    },
    drop,
    dispose() { if (closed) return; closed = true; drop(); },
  };
  return api;
}
