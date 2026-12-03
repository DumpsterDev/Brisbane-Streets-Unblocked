// Everyone on foot after the player this step, in one list (AUDIT_2026-11-02 section 6.4: "separation only after contact,
// only within a group; nothing keeps eshays and officers apart"): the chasing lads (src/eshays.js), the QPS officers
// (src/crime.js) and the SERT (src/swat.js) each put their runners here after they have moved, and each asks for a push
// away from the others before it moves - a short look-ahead (where the two will be closest within LOOK s), so two
// runners heading for one spot part before they touch; the systems' own contact pushes stay as the backstop.
// No allocation per step: one record per runner, kept on him (obj.__cs), the groups' arrays reused.
const LOOK = 0.5;      // s: how far ahead a meeting is looked for
const NEAR = 1.15;     // m: closer than this at the closest point is a meeting
const RANGE2 = 36;     // m^2: runners further apart than 6 m are not looked at
const EASE = 0.14;     // of the difference a step (30 a second: about a quarter of a second): the push is eased. Taken straight, a push changed where he was going, that changed the prediction, and the next step's push flipped: officers side by side reversed their facing 11 times a second (the owner, 2026-11-04: "rotating very fast")
const groups = new Map();   // owner -> its records this step

/** the list a system fills each step (cleared and refilled by it: putChaser) */
export function chaserGroup(owner) { let g = groups.get(owner); if (!g) { g = []; groups.set(owner, g); } return g; }
/** one runner's place and velocity this step (his record lives on him: obj.__cs) */
export function putChaser(g, obj, x, z, vx, vz) {
  let c = obj.__cs;
  if (!c) c = obj.__cs = { o: obj, x, z, vx, vz };
  else { c.x = x; c.z = z; c.vx = vx; c.vz = vz; }
  g.push(c);
}
/** the push on runner `self` at (x, z) moving (vx, vz) away from the others' predicted paths, into out { x, z } (unit
 *  scale: add it to his step direction and renormalise). -> how many runners pushed him */
export function avoidChasers(self, x, z, vx, vz, out) {
  let px = 0, pz = 0, n = 0;
  for (const g of groups.values()) {
    for (let i = 0; i < g.length; i++) {
      const c = g[i]; if (c.o === self) continue;
      const rx = c.x - x, rz = c.z - z, d2 = rx * rx + rz * rz;
      if (d2 > RANGE2 || d2 < 1e-6) continue;
      const rvx = c.vx - vx, rvz = c.vz - vz, rv2 = rvx * rvx + rvz * rvz;
      let t = rv2 > 1e-6 ? -(rx * rvx + rz * rvz) / rv2 : 0;
      if (t < 0) t = 0; else if (t > LOOK) t = LOOK;
      const cx = rx + rvx * t, cz = rz + rvz * t, cd = Math.sqrt(cx * cx + cz * cz);
      if (cd >= NEAR) continue;
      const k = (NEAR - cd) / NEAR;
      if (cd > 1e-4) { px -= cx / cd * k; pz -= cz / cd * k; }
      else { const d = Math.sqrt(d2); px -= rx / d * k; pz -= rz / d * k; }   // (dead on: straight away from him)
      n++;
    }
  }
  const ax = (self.__avx || 0) + (px - (self.__avx || 0)) * EASE, az = (self.__avz || 0) + (pz - (self.__avz || 0)) * EASE;
  self.__avx = ax; self.__avz = az;
  out.x = ax; out.z = az;
  return n || Math.abs(ax) + Math.abs(az) > 0.01 ? Math.max(n, 1) : 0;   // (still easing off after the last one: not a sudden stop of the push either)
}
/** (tests) every record this step */
export function allChasers() { const out = []; for (const g of groups.values()) for (const c of g) out.push(c); return out; }
export const CHASERS = Object.freeze({ LOOK, NEAR, RANGE: Math.sqrt(RANGE2) });
