// When a person on foot may step onto a crossing (src/osm/peds.js pedestrians, src/eshays.js packs).
//   crossingDecision(...)   the policy: continue | enter | wait | seek_alternative. Waiting a long time is never
//                           permission to cross: it only sends them to look for another way.
//   safeGap(...)            is there room to walk the whole crossing before any vehicle reaches the corridor? Every
//                           vehicle is moved along its heading at its speed and tested against the walker, step by step,
//                           as an oriented box (its footprint) against a body with a safety margin that grows with the
//                           vehicle's speed. Vehicles on another level (up on a deck) are ignored.
// Fear changes how soon someone gives up and looks for another way (WAIT_LIMIT), never whether a gap is safe.

/** the crossing policy. For an unsignalised crossing pass signalAllowsEntry: true. */
export function crossingDecision({ alreadyCrossing, signalAllowsEntry, hasSafeGap, waitedTooLong }) {
  if (alreadyCrossing) return 'continue';
  if (signalAllowsEntry && hasSafeGap) return 'enter';
  if (waitedTooLong) return 'seek_alternative';
  return 'wait';
}

// seconds at the kerb before looking for another way: a signal cycle can take 90 s, an unsignalised gap rather less
export const WAIT_LIMIT = { signal: 130, plain: 25, signalScared: 60, plainScared: 8 };
export const GAP = {
  step: 0.25,          // s between samples
  margin: 1.5,         // s of extra time the corridor must stay clear after they reach the far kerb
  body: 0.8,           // m: the walker plus a little room
  speedPad: 0.35,      // s: the safety distance grows with the vehicle's speed (v * speedPad metres)
  level: 2.5,          // m of height difference that puts a vehicle on another level
  reach: 90,           // m: vehicles further than this are not considered
  lenDefault: 4.6, widDefault: 1.9,
  brake: 4.5,          // m/s2: with the walk signal green, conflicting traffic has a red and stops if it can
  stopPad: 2.0,        // m past its stopping distance it still might not
};

/** the waiting limit for this crossing and walker */
export function waitLimit(signalised, scared) {
  return signalised ? (scared ? WAIT_LIMIT.signalScared : WAIT_LIMIT.signal) : (scared ? WAIT_LIMIT.plainScared : WAIT_LIMIT.plain);
}

/**
 * A walker at (ax, az) about to cross to (bx, bz) at `speed` m/s, standing at height y (ground). vehicles: iterable of
 * { x, z, y?, dx, dz, v, len?, wid?, elevated? } (dx, dz: unit heading). signalGreen: the walk signal is green, so a
 * vehicle that can still stop before reaching them will (it has the red); one too close to stop, or already in the
 * way, still counts. -> true when nothing reaches them on the way.
 */
export function safeGap(ax, az, bx, bz, speed, y, vehicles, signalGreen = false, o = GAP) {
  const L = Math.hypot(bx - ax, bz - az);
  if (!(L > 0.05)) return true;
  // (a pessimistic pace: someone who slows halfway is still clear), then the margin with them at the far kerb
  const ux = (bx - ax) / L, uz = (bz - az) / L, sp = Math.max(0.5, speed) * 0.85;
  const tCross = L / sp, tEnd = tCross + o.margin;
  const mx = (ax + bx) / 2, mz = (az + bz) / 2, reach2 = (o.reach + L) * (o.reach + L);
  for (const c of vehicles) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
    if (c.elevated || (Number.isFinite(c.y) && Math.abs(c.y - y) > o.level)) continue;
    const rx = c.x - mx, rz = c.z - mz;
    if (rx * rx + rz * rz > reach2) continue;
    const v = Math.abs(c.v || 0), sgn = (c.v || 0) < 0 ? -1 : 1;
    const hx = c.dx ?? Math.sin(c.heading || 0), hz = c.dz ?? Math.cos(c.heading || 0);
    const vx = hx * v * sgn, vz = hz * v * sgn;
    const hl = (c.len || o.lenDefault) / 2, hw = (c.wid || o.widDefault) / 2;
    const safe = o.body + v * o.speedPad;
    const stopDist = signalGreen ? v * v / (2 * o.brake) + o.stopPad : Infinity;
    for (let t = 0; t <= tEnd + 1e-9; t += o.step) {
      if (v * t > stopDist) break;                       // it would have stopped for its red by then
      const s = Math.min(L, sp * t);                     // the walker, along the crossing (at the far kerb after tCross)
      const px = ax + ux * s, pz = az + uz * s;
      const cx = c.x + vx * t, cz = c.z + vz * t;        // the vehicle, straight on at its speed
      const qx = px - cx, qz = pz - cz;
      const along = Math.abs(qx * hx + qz * hz) - hl, side = Math.abs(qx * hz - qz * hx) - hw;
      const d = Math.hypot(Math.max(0, along), Math.max(0, side));
      if (d < safe) return false;
    }
  }
  return true;
}
