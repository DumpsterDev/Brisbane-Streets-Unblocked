// The phone memory budget in one place (2026-10-18; docs/PHONE_MEMORY.md). Per device tier: a total and an allowance per
// system. A system says what it holds (a reporter: Object3D roots whose geometry / texture bytes are estimated, or its
// own numbers) and asks before it makes more (allow); over its allowance it sheds instead of growing - fewer, cheaper,
// further out. The numbers are estimates of what the GPU and the JS heap hold for it, not the browser's own accounting
// (iOS has none we can read): they are for comparing systems and catching growth, not a precise footprint.
//   import { budget } from './budget.js';
//   budget.register('river', () => ({ roots: [group], rigs: crew.length }));   // what it holds, asked lazily
//   if (budget.allow('river', 6)) spawnCruiser();                              // ~6 MB more: within the allowance?
//   budget.report() -> { tier, totalMB, systems: { name: { MB, allowMB, rigs } }, over: [names] }
// The scene's top-level objects nobody registered are counted under 'other' by name (tools/perf: __game.budget).
import { LITE, TOUCH } from './device.js';

const MB = 1048576;
// (MB, estimated GPU + typed-array bytes; lite measured 2026-10-18: city ~150, traffic ~45, people ~60, the rest small)
export const BUDGETS = Object.freeze({
  lite: Object.freeze({ totalMB: 420, city: 190, traffic: 60, people: 80, waterways: 30, missions: 20, rail: 12, audio: 20, ui: 30, other: 40 }),
  touch: Object.freeze({ totalMB: 650, city: 300, traffic: 90, people: 120, waterways: 50, missions: 30, rail: 20, audio: 30, ui: 40, other: 60 }),
  desktop: Object.freeze({ totalMB: 2500, city: 1400, traffic: 300, people: 400, waterways: 150, missions: 80, rail: 60, audio: 60, ui: 60, other: 200 }),   // (rail: the city trains, src/rail - the model, a station area, the corridor chunks)
});
export const TIER = LITE ? 'lite' : TOUCH ? 'touch' : 'desktop';

/** bytes the GPU (and any kept CPU copy) holds for these roots: geometry attributes by count x itemSize, textures by size */
export function estimateRoots(roots, seen = { geo: new Set(), tex: new Set() }) {
  let bytes = 0;
  const tex = t => {
    if (!t?.isTexture || seen.tex.has(t.source || t)) return;
    seen.tex.add(t.source || t);
    const im = t.userData?.uploadedSize || t.image || t.source?.data || {}, w = im.width || 0, h = im.height || 0;
    bytes += w * h * (t.isCompressedTexture ? 1 : 4) * 1.33;
  };
  // (a material's slots are read once a walk, not once for every mesh that wears it: thousands of meshes share a few
  //  hundred materials, and the loop over a material's ~70 properties was most of the walk - 22-35 ms inside a frame
  //  each time an area's model was admitted, the audit of 2026-11-10. The bytes counted are the same.)
  const mats = seen.mat || (seen.mat = new Set());
  const mat = m => { if (!m || mats.has(m)) return; mats.add(m); for (const k in m) tex(m[k]); };
  for (const r of roots) r?.traverse?.(o => {
    const g = o.geometry;
    if (g && !seen.geo.has(g)) {
      seen.geo.add(g);
      for (const a of Object.values(g.attributes || {})) bytes += (a.count || 0) * (a.itemSize || 0) * (a.array?.BYTES_PER_ELEMENT || a.bytesPerElement || a.data?.bytesPerElement || 4);
      if (g.index) bytes += g.index.count * (g.index.array?.BYTES_PER_ELEMENT || g.index.bytesPerElement || 4);
    }
    const m = o.material;
    if (Array.isArray(m)) for (const x of m) mat(x); else mat(m);
  });
  return bytes;
}

// Admission (allow / reserve) reads a report at most this old. It used to read whatever report was cached, however old:
// a refusal then stood until some other model happened to load or unload, and an area that was refused stayed refused
// though the memory had gone ("The station did not load in time"; the audit of 2026-11-10).
export const ADMIT_AGE_MS = 4000;
const SHED_EVERY_MS = 2000, REFUSAL_LOG_EVERY_MS = 60000;

export function createBudget(tier = TIER, limits = BUDGETS[tier] || BUDGETS.desktop) {
  const reserved = new Map(); let reservedMB = 0, reservations = 0;
  const reporters = new Map();          // name -> () => { roots?, MB?, rigs? }
  const shedders = new Set(), refusalListeners = new Set(), refused = new Map();   // refused: name -> { n, at: { kind: when it was last said } }
  let last = null, lastAt = -1e9, lastFull = null, lastFullAt = -1e9, lastShedAt = -1e9, refusedN = 0, shedN = 0, shedMB = 0;
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  /** why `name` may not make addMB more, on report r: null (it may) | { kind: 'allowance' | 'total', ...the numbers } */
  const whyNot = (name, addMB, r) => {
    const s = r.systems[name], sysMB = s ? s.MB : 0, allowMB = limits[name] ?? limits.other, held = reserved.get(name) || 0;
    const kind = sysMB + held + addMB > allowMB ? 'allowance' : r.totalMB + reservedMB + addMB > limits.totalMB ? 'total' : null;
    return kind && { kind, sys: name, addMB, sysMB, heldMB: held, allowMB, totalMB: r.totalMB, reservedMB, limitMB: limits.totalMB };
  };
  const api = {
    tier, limits,
    /** a system's reporter (one per name; registering again replaces it) */
    register(name, fn) { reporters.set(name, fn); last = null; return api; },
    unregister(name) { reporters.delete(name); last = null; },
    /** -> { tier, totalMB, systems, over } (cached for maxAgeMs: walking the scene costs a few ms).
     *  With a scene (the tools, ?diag=1: what nobody registered counted too, under 'other') the report is the caller's
     *  own and never the one admission reads: asking for it used to put ~45-60 MB more into the number allow() used, so
     *  a diagnostic session lost its stations sooner than a real one (the audit of 2026-11-10, measured finding 7). */
    report(maxAgeMs = 2000, scene = null) {
      const now = clock();
      if (scene) { if (lastFull && now - lastFullAt < maxAgeMs) return lastFull; }
      else if (last && now - lastAt < maxAgeMs) return last;
      const seen = { geo: new Set(), tex: new Set(), mat: new Set() }, systems = {};
      let total = 0;
      for (const [name, fn] of reporters) {
        let r = null; try { r = fn() || {}; } catch { r = {}; }
        const bytes = (r.MB || 0) * MB + estimateRoots(r.roots || [], seen);
        const allow = limits[name] ?? limits.other;
        systems[name] = { MB: Math.round(bytes / MB), allowMB: allow, ...(r.rigs != null ? { rigs: r.rigs } : {}) };
        total += bytes;
      }
      if (scene) {                                   // (what nobody registered: 'other')
        const b = estimateRoots(scene.children, seen);
        systems.other = { MB: Math.round(b / MB), allowMB: limits.other };
        total += b;
      }
      const over = Object.entries(systems).filter(([, s]) => s.MB > s.allowMB).map(([k]) => k);
      const rep = { tier, totalMB: Math.round(total / MB), limitMB: limits.totalMB, systems, over };
      if (scene) { lastFull = rep; lastFullAt = now; } else { last = rep; lastAt = now; }
      return rep;
    },
    /** may `name` make ~addMB more? (its allowance and the total; a report at most ADMIT_AGE_MS old, so it's cheap to ask) */
    allow(name, addMB = 0) { return !whyNot(name, addMB, api.report(ADMIT_AGE_MS)); },
    /** a system that can give memory back: fn(needMB) -> MB it freed (0 when it has nothing to give). Asked when a
     *  reservation is refused on the TOTAL - the streamed city gives up the cells it keeps hidden behind you first
     *  (src/main.js), so a station or a block coming into range is not turned away for memory nobody is looking at.
     *  -> a function that takes it out again */
    onPressure(fn) { shedders.add(fn); return () => shedders.delete(fn); },
    /** told of every refusal: fn({ kind, sys, addMB, sysMB, allowMB, totalMB, reservedMB, limitMB, n, over }) */
    onRefusal(fn) { refusalListeners.add(fn); return () => refusalListeners.delete(fn); },
    /** Atomic construction admission. Keep until construction actually settles, including cancellation.
     * Live resources belong in the reporter; release this ticket after publishing them, avoiding double counting.
     * null = refused: never silently (a console line and the refusal listeners), and after the systems that can shed
     * were asked to. The caller asks again later (src/areas.js: every half second while in range). */
    reserve(name, addMB) {
      if (!Number.isFinite(addMB) || addMB < 0) throw new TypeError('Finite non-negative memory estimate required');
      let why = reservations >= 256 ? { kind: 'tickets', sys: name, addMB, reservedMB, limitMB: limits.totalMB } : whyNot(name, addMB, api.report(ADMIT_AGE_MS));
      if (why?.kind === 'total' && shedders.size) {
        const now = clock();
        if (now - lastShedAt >= SHED_EVERY_MS) {
          lastShedAt = now;
          let freed = 0;
          for (const fn of shedders) { try { freed += +fn(why.totalMB + reservedMB + addMB - limits.totalMB, why) || 0; } catch (err) { console.warn('[budget] shed', err); } }
          if (freed > 0) { shedN++; shedMB += freed; last = null; why = whyNot(name, addMB, api.report(ADMIT_AGE_MS)); }
        }
      }
      if (why) {
        const now = clock(), rec = refused.get(name) || { n: 0, at: {} };
        rec.n++; refusedN++; refused.set(name, rec);
        const over = (last?.over || []).join(',');
        if (!(now - rec.at[why.kind] < REFUSAL_LOG_EVERY_MS)) {   // (once a minute per system and reason: a refused area asks every half second)
          rec.at[why.kind] = now;
          console.warn(`[budget] refused ${name} +${addMB} MB (${tier}): ${why.kind === 'allowance' ? `its own allowance, ${why.sysMB} + ${why.heldMB} held + ${addMB} > ${why.allowMB} MB`
            : why.kind === 'total' ? `the total, ${why.totalMB} + ${why.reservedMB} held + ${addMB} > ${why.limitMB} MB` : 'too many open reservations'}${over ? `; over their allowance: ${over}` : ''} (refusal ${rec.n} of ${name})`);
        }
        for (const fn of refusalListeners) { try { fn({ ...why, n: rec.n, over }); } catch { /* a listener never breaks admission */ } }
        return null;
      }
      reserved.set(name, (reserved.get(name) || 0) + addMB); reservedMB += addMB; reservations++;
      let live = true;
      return { release() {
        if (!live) return; live = false;
        const remaining = (reserved.get(name) || 0) - addMB;
        if (remaining > 1e-9) reserved.set(name, remaining); else reserved.delete(name);
        reservedMB -= addMB; if (!--reservations) reservedMB = 0; last = null;
      } };
    },
    reservations() { return { count: reservations, MB: reservedMB, systems: Object.fromEntries(reserved) }; },
    /** what was refused and what was given back since the page loaded (the tools, ?diag=1) */
    refusals() { return { count: refusedN, systems: Object.fromEntries([...refused].map(([k, v]) => [k, v.n])), sheds: shedN, shedMB: Math.round(shedMB) }; },
    /** 0..1+: how full the tightest allowance is (the diag samples, tools/perf/phone_memory_gate.mjs) */
    pressure() { const r = api.report(ADMIT_AGE_MS); return Math.max((r.totalMB + reservedMB) / limits.totalMB, ...Object.entries(r.systems).map(([name, s]) => (s.MB + (reserved.get(name) || 0)) / (s.allowMB || 1)), ...[...reserved].map(([name, MB]) => ((r.systems[name]?.MB || 0) + MB) / (limits[name] || limits.other || 1))); },
  };
  return api;
}
export const budget = createBudget();
