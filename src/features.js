// Runtime feature switches (docs/TESTING.md, in-session A/B): a system that can tear itself down completely and be
// made again registers here, and the perf tools switch it off and on inside one page instead of reloading the city.
// OFF must be a true zero: everything the system made leaves the scene, its GPU resources are disposed, its listeners
// and timers are gone (tools/test_lifecycle.mjs checks it with tools/lib/lifecycle.js).
//   __game.features.set('wildlife', false) -> false     .get(name)     .list() -> { wildlife: true, ... }
// A developer / test tool, not a player setting: nothing in the game's UI calls it.
export function createFeatures() {
  const reg = new Map();
  const api = {
    /** name, { on() -> bool, enable(), disable() } (enable / disable idempotent) */
    register(name, f) { reg.set(name, f); return () => reg.delete(name); },
    get: name => (reg.has(name) ? !!reg.get(name).on() : null),
    list: () => Object.fromEntries([...reg].map(([k, f]) => [k, !!f.on()])),
    /** switch it; returns the state it is in afterwards */
    set(name, on) {
      const f = reg.get(name);
      if (!f) throw new Error(`no runtime switch for "${name}" (registered: ${[...reg.keys()].join(', ') || 'none'})`);
      if (!!on !== !!f.on()) (on ? f.enable : f.disable)();
      return !!f.on();
    },
  };
  return api;
}

export const Features = createFeatures();
