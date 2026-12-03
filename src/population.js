// The resident-rig budget: how many people's bodies (src/people.js Human: a cloned skinned rig, its skeleton's bone
// texture, a mixer, ~16 skinned meshes) are alive at once, whoever made them - not just how many are on screen. iOS
// Safari kills a tab that grows past ~1-1.5 GB, and a body that is only hidden still costs all of that.
//
// Every system that makes bodies registers here:
//   register(name, { count(), entries?() })
//     count()    its resident bodies now
//     entries()  (optional) the ones it could let go: [{ d (m from you), prio, release() -> bool | null }]
//                prio: PRIO.mission 3 (missions, police, someone you're talking to / in a scene) > PRIO.near 2
//                (nearby and visible) > PRIO.ambient 1 > PRIO.decor 0 (decorative); release null = can't go now
// and asks before making one:
//   allow(name, prio) -> true when there's room, or room was made by letting a lower-priority body go (the lowest, then
//                        farthest first); false: don't make it now (counted as held back)
// enforce() (main.js, about once a second) lets the lowest-priority, farthest releasable bodies go while the total is
// over budget; anything at PRIO.mission is never let go by the budget.
//
// The total is people.js Human.live (every body made and not disposed: counted ones and anyone else's), so the walkers,
// who recycle their own bodies, count too. Budgets: desktop 450, phones / tablets (TOUCH) 170, iPhones (LITE) 80
// - ?rigs=<n> sets it (tests). (LITE, 2026-10-08: far eshay packs and seated locals put their bodies away - people.js
// Human.sleep - and the street riders keep 2 of each kind ready instead of 7, so ~65-90 bodies are resident in play
// instead of ~120; a body asleep isn't counted.) (Phones, the three-level crowd - src/crowd: a walker or sitter further
// than ~40 m from the camera has no rig at all, it's drawn by the GPU crowd; the spare rigs it keeps for people coming
// near are owner 'crowdpool', priority decor.) stats() -> { resident, budget, byOwner, released, held }; main.js
// exposes it as __game.population.
export const PRIO = Object.freeze({ decor: 0, ambient: 1, near: 2, mission: 3 });
export const RIG_BUDGET = Object.freeze({ desktop: 450, touch: 170, lite: 80 });

export function rigBudget({ touch = false, lite = false, query = '' } = {}) {
  const q = /[?&]rigs=(\d+)/.exec(query || '');
  if (q) return Math.max(1, +q[1]);
  return lite ? RIG_BUDGET.lite : touch ? RIG_BUDGET.touch : RIG_BUDGET.desktop;
}

/** live(): bodies resident now (people.js () => Human.live); caches(): the shared caches' sizes (bounded; they fill
 *  as new looks are seen - stats() reports them so a soak can tell warming caches from a leak) */
export function createPopulation({ budget = RIG_BUDGET.desktop, live = () => 0, caches = null } = {}) {
  const owners = new Map();
  const released = {}, held = {};
  let enforced = 0;
  const api = {
    PRIO,
    get budget() { return budget; },
    set budget(v) { budget = Math.max(1, v | 0); },
    register(name, o) { owners.set(name, o); return api; },
    unregister(name) { owners.delete(name); },
    /** resident bodies now (every Human alive) */
    resident: () => live(),
    /** the releasable candidates under maxPrio, lowest priority first, then farthest first */
    candidates(maxPrio = PRIO.mission) {
      const out = [];
      for (const [name, o] of owners) {
        if (!o.entries) continue;
        let es; try { es = o.entries() || []; } catch { es = []; }
        for (const e of es) if (e && e.release && e.prio < maxPrio) out.push({ name, ...e });
      }
      out.sort((a, b) => a.prio - b.prio || (b.d || 0) - (a.d || 0));
      return out;
    },
    /** let the lowest-priority body below maxPrio go -> its owner's name, or null (nothing could go) */
    freeOne(maxPrio = PRIO.mission) {
      for (const c of api.candidates(maxPrio)) {
        let ok = false; try { ok = c.release() !== false; } catch { ok = false; }
        if (ok) { released[c.name] = (released[c.name] || 0) + 1; return c.name; }
      }
      return null;
    },
    /** may `name` make a body of priority prio now? (makes room by letting a lower-priority one go when it can) */
    allow(name, prio = PRIO.ambient) {
      if (live() < budget) return true;
      if (prio >= PRIO.mission) return true;                    // (missions, police, the one you're talking to: always)
      if (api.freeOne(prio)) return true;
      held[name] = (held[name] || 0) + 1;
      return false;
    },
    /** over budget: let the lowest-priority, farthest bodies go until it fits (or nothing more can go) -> how many went */
    enforce() {
      let n = 0;
      while (live() > budget && n < 32) { if (!api.freeOne(PRIO.mission)) break; n++; }
      enforced += n;
      return n;
    },
    stats() {
      const byOwner = {};
      let sum = 0;
      for (const [name, o] of owners) { let c = 0; try { c = o.count ? o.count() | 0 : 0; } catch { c = 0; } byOwner[name] = c; sum += c; }
      const resident = live();
      byOwner.other = Math.max(0, resident - sum);            // (the player, the police, missions, ferries, ... - not registered)
      let cache = null; try { cache = caches ? caches() : null; } catch { cache = null; }
      return { resident, budget, over: Math.max(0, resident - budget), byOwner, released: { ...released }, held: { ...held }, enforced, caches: cache };
    },
  };
  return api;
}
