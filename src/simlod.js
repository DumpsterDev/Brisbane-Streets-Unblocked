// Simulation LOD (docs/RESEARCH_OPEN_WORLD_MOBILE.md "simulation LOD state"): how often an entity's AI and movement run,
// by how far it is from the player and whether anyone can see it. Rendering is a separate matter (culling, LOD meshes).
//   ACTIVE   every simulation step (exactly as before this existed: everything near you is untouched)
//   REDUCED  its steps batched: it runs when its owed time reaches `reduced` s (in view) / `reducedHidden` s (out of view)
//   PROXY    the same at `proxy` s: far off, it only has to be somewhere sensible when you get there
// With hysteresis: a tier is left downwards only past its outer line (`*Out`) and after `dwell` s in it; upwards at once
// at the inner line (`*In`). Overrides keep an entity ACTIVE whatever the distance: it is important (fighting, down,
// talking, chased, a mission's or a persistent NPC - the caller says so), or it and the player are closing on each
// other fast enough to meet within `ttc` s (a car at 150 km/h 200 m off does not wait to cross a distance line).
// Pure functions on a small state object kept on the entity (`e.sim`): src/osm/peds.js and src/osm/traffic.js use it;
// tools/test_simlod.mjs tests it.
export const ACTIVE = 0, REDUCED = 1, PROXY = 2;
export const TIER_NAMES = ['active', 'reduced', 'proxy'];

export const SIMLOD = Object.freeze({
  // walkers: within ~45 m everything as before (the pose budget's near ring is closer still)
  ped: Object.freeze({ activeIn: 35, activeOut: 45, proxyIn: 95, proxyOut: 115, reduced: 0.1, reducedHidden: 0.2, proxy: 0.4, dwell: 1.5, ttc: 3, hiddenNear: 20 }),
  // traffic cars: within ~120 m (or anything you can see within 200 m) everything as before
  car: Object.freeze({ activeIn: 100, activeOut: 120, proxyIn: 200, proxyOut: 230, reduced: 0.1, reducedHidden: 0.15, proxy: 0.2, dwell: 1.5, ttc: 4, hiddenNear: 60, seenActive: 200 }),
  // traffic cars on phones (src/main.js gives src/osm/traffic.js o.simLodCar): past ~72 m a car is drawn as one instance
  // of its model's far body (src/farcars.js), so a car you can see that far off is batched too - the active ring pulled in
  // to ~75 m and no "seen within 200 m" override - and between its batched steps traffic.js moves it on along its heading
  // every step (coasting: no stutter in view). Police, buses and taxis, and anything closing on you, still every step.
  carPhone: Object.freeze({ activeIn: 75, activeOut: 90, proxyIn: 200, proxyOut: 230, reduced: 0.1, reducedHidden: 0.15, proxy: 0.2, dwell: 1.5, ttc: 4, hiddenNear: 45, seenActive: 0 }),
  // the city trains (src/rail/index.js: the hazards - the driver's look ahead, the contacts - test only ACTIVE trains):
  // within ~400 m of you, or closing on you within 10 s (80 km/h: ~220 m), or in view within 600 m; their positions are
  // the timetable's (analytic) whatever the tier, so a far train is never late, only unchecked
  train: Object.freeze({ activeIn: 360, activeOut: 400, proxyIn: 900, proxyOut: 1000, reduced: 0.1, reducedHidden: 0.2, proxy: 0.5, dwell: 1.5, ttc: 10, hiddenNear: 200, seenActive: 600 }),
});

/** the per-entity state (made lazily by tier()) */
export function simState() { return { tier: ACTIVE, t: 0, owed: 0, ran: 0 }; }

/** time to contact (s) between an entity at (x, z) moving (vx, vz) and the player at (px, pz) moving (pvx, pvz):
 *  Infinity when they are not closing */
export function timeToContact(x, z, vx, vz, px, pz, pvx = 0, pvz = 0) {
  const dx = px - x, dz = pz - z, d = Math.hypot(dx, dz);
  if (d < 1e-6) return 0;
  const closing = ((vx - pvx) * dx + (vz - pvz) * dz) / d;   // (the entity's speed towards the player, relative)
  return closing > 0.1 ? d / closing : Infinity;
}

/**
 * The entity's tier for this step. s: its state (e.sim); d: distance to the player (m); dt: this step (s);
 * o: SIMLOD.ped / .car; f: { important, ttc (s, from timeToContact), seen (in view: true / false / undefined) }
 * -> the tier (also kept in s.tier)
 */
export function tier(s, d, dt, o, f = {}) {
  s.t += dt;
  let want;
  if (f.important || (f.ttc ?? Infinity) < o.ttc || (f.seen === true && o.seenActive && d < o.seenActive)) want = ACTIVE;
  else {
    // out of view (behind you, culled), it counts as further off: the active ring shrinks to `hiddenNear` m
    const e = f.seen === false ? d * Math.max(1, o.activeIn / o.hiddenNear) : d;
    // the lines a tier is held to (hysteresis): left downwards past its outer line, upwards inside the inner one
    if (e < o.activeIn) want = ACTIVE;
    else if (s.tier === ACTIVE) want = e > o.activeOut ? (e > o.proxyOut ? PROXY : REDUCED) : ACTIVE;
    else if (s.tier === REDUCED) want = e > o.proxyOut ? PROXY : REDUCED;
    else want = e < o.proxyIn ? REDUCED : PROXY;
  }
  if (want < s.tier) { s.tier = want; s.t = 0; }                         // up: at once
  else if (want > s.tier && s.t >= o.dwell) { s.tier = want; s.t = 0; }  // down: only after `dwell` s in this tier
  return s.tier;
}

/** the most time (s) an entity in this tier may owe before it must run */
export function maxOwed(t, o, seen) {
  if (t === ACTIVE) return 0;
  if (seen === true) return o.reduced;                      // (in view, however far: at least `reduced`'s rate)
  return t === REDUCED ? (seen === false ? o.reducedHidden : o.reduced) : o.proxy;
}

/**
 * Does the entity run this step? Adds dt to what it owes; when it runs, -> the dt to run with (all it owed, this step
 * included), else 0 (it rests: nothing about it changes this step). An ACTIVE one always runs with its owed time + dt
 * (so coming back up never loses time).
 */
export function due(s, dt, o, seen) {
  s.owed += dt;
  if (s.tier !== ACTIVE && s.owed < maxOwed(s.tier, o, seen) - 1e-9) return 0;
  const run = s.owed; s.owed = 0; s.ran++;
  return run;
}

/** counts per tier over a list of entities with .sim (diagnostics: __game.peds.simStats()) */
export function tierCounts(list) {
  const c = [0, 0, 0];
  for (const e of list) c[e.sim ? e.sim.tier : ACTIVE]++;
  return { active: c[0], reduced: c[1], proxy: c[2] };
}
