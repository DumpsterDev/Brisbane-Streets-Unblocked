// Heavy-boat physics for a CityCat you have the helm of (and one drifting with nobody at the helm). Pure: no three.js
// (tools/test_ferry.mjs drives it). Arcade, but with a CityCat's weight: the water jets take seconds to spool up, it
// carries its way for a long time off the throttle, it turns slowly (better with power on: the jets steer), it slides
// wide in a hard turn, and astern thrust is the brake.
//
//   const B = newBoat(x, z, heading)
//   stepBoat(B, dt, { throttle: -1..1, steer: -1..1 (+ = left), boost }, env) -> events [{ kind, speed, x, z, nx, nz, what }]
//   env: { open(x, z) -> bool (water a ferry floats on), boxes: [{ x, z, heading, len, wid, kind, ref, mass }] (pontoons,
//          other ferries, jet skis...), blocked?(x, z) -> bool (piers) }
//   boatBox(B) -> { x, z, heading, len, wid } (for the others' collisions)
import { HULL, HULL_PTS } from './route.js';

export const BOAT = Object.freeze({
  vmax: 33.4,        // m/s flat out: 120 km/h, no boost key (far faster than the real fleet: the game's fun first)
  boost: 33.4,       // (= vmax: there's no boost any more; kept for the turn taper and the police chase maths)
  vrev: 4.2,         // astern
  accel: 6.8,        // m/s^2 from rest at full ahead, tapering towards vmax (0-100 km/h ~7 s: a touch behind a car)
  revAccel: 4.5,     // astern thrust (the brake, going ahead)
  spool: 2.5,        // 1/s: how fast the jets answer the throttle
  coast: 0.045,      // 1/s: the hull's drag off the throttle (it glides a long way: ~190 m from flat out)
  drag: 0.003,       // quadratic drag (1/m)
  turn: 0.30,        // rad/s at speed, power on
  pivot: 0.12,       // rad/s at rest (the jets alone)
  yawRate: 0.85,     // 1/s: how fast the yaw rate follows the helm (heavy)
  slip: 0.55,        // the slide outward in a turn
  grip: 0.75,        // 1/s: how fast the slide dies away
  rest: 0.18,        // restitution off a bank / a pontoon
  mass: 95,          // tonnes (a jet ski: 0.4)
});

export function newBoat(x, z, heading) {
  return { x, z, heading, u: 0, vs: 0, r: 0, thr: 0, pitch: 0, roll: 0, heave: 0, hv: 0, pv: 0, rv: 0, t: 0, scrape: 0, bumpT: 0, accel: 0 };
}
export const boatBox = B => ({ x: B.x, z: B.z, heading: B.heading, len: HULL.len, wid: HULL.wid });

const EV = [];
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// oriented-box overlap with the minimum push (separating axis): -> { d, nx, nz } (push a out of b along n by d) or null
function obbPush(ax, az, ah, al, aw, bx, bz, bh, bl, bw) {
  const axes = [[Math.sin(ah), Math.cos(ah)], [Math.cos(ah), -Math.sin(ah)], [Math.sin(bh), Math.cos(bh)], [Math.cos(bh), -Math.sin(bh)]];
  const dx = ax - bx, dz = az - bz;
  let best = Infinity, bnx = 0, bnz = 0;
  const af = axes[0], ar = axes[1], bf = axes[2], br = axes[3];
  for (const [nx, nz] of axes) {
    const ra = al / 2 * Math.abs(af[0] * nx + af[1] * nz) + aw / 2 * Math.abs(ar[0] * nx + ar[1] * nz);
    const rb = bl / 2 * Math.abs(bf[0] * nx + bf[1] * nz) + bw / 2 * Math.abs(br[0] * nx + br[1] * nz);
    const c = dx * nx + dz * nz, o = ra + rb - Math.abs(c);
    if (o <= 0) return null;
    if (o < best) { best = o; const s = c >= 0 ? 1 : -1; bnx = nx * s; bnz = nz * s; }
  }
  return { d: best, nx: bnx, nz: bnz };
}
export { obbPush };

/** one step; returns events (reused array) */
// at speed the hull moves in steps of <= 0.3 m (up to 8 a frame), so the bank check can't be jumped past
const EV_ALL = [];
export function stepBoat(B, dt, input, env) {
  const n = Math.min(8, Math.max(1, Math.ceil(Math.hypot(B.u, B.vs) * dt / 0.3)));
  if (n === 1) return stepBoatOnce(B, dt, input, env);
  EV_ALL.length = 0;
  for (let i = 0; i < n; i++) { stepBoatOnce(B, dt / n, input, env); for (let k = 0; k < EV.length; k++) EV_ALL.push(EV[k]); }
  return EV_ALL;
}
function stepBoatOnce(B, dt, input, env) {
  EV.length = 0;
  B.t += dt; B.bumpT -= dt;
  const P = BOAT;
  const thrIn = Math.max(-1, Math.min(1, input.throttle || 0)), steer = Math.max(-1, Math.min(1, input.steer || 0));
  B.thr += (thrIn - B.thr) * Math.min(1, dt * P.spool);
  const top = P.vmax;
  // surge: the jets' thrust tapers off towards the top speed; off the throttle the hull's drag slows it (gently: it
  // carries its way a long time); astern thrust is the brake
  let a = 0;
  const drag = B.u * P.coast + Math.sign(B.u) * P.drag * B.u * B.u;
  if (B.thr > 0.02) a = B.u < 0 ? P.revAccel * B.thr - drag : P.accel * B.thr * Math.max(0, 1 - Math.pow(Math.max(0, B.u) / top, 1.5)) - drag * (1 - B.thr);
  else if (B.thr < -0.02) a = B.u > 0 ? -P.revAccel * -B.thr - drag : -P.accel * 0.8 * -B.thr * Math.max(0, 1 - Math.pow(Math.max(0, -B.u) / P.vrev, 1.5)) - drag * (1 + B.thr);
  else a = -drag;
  if (B.u > top) a -= (B.u - top) * 0.6;
  B.u += a * dt; B.accel = a;
  if (Math.abs(B.u) < 0.02 && Math.abs(B.thr) < 0.05) B.u = 0;
  // yaw: the jets steer with power; a little at rest; reversed going astern
  const sp = Math.abs(B.u), power = 0.35 + 0.65 * Math.min(1, Math.abs(B.thr) + sp / 8);
  const rT = steer * (P.pivot + (P.turn - P.pivot) * Math.min(1, sp / 6)) * power * (B.u < -0.3 ? -1 : 1) * (1 - 0.25 * Math.min(1, sp / P.boost));
  B.r += (rT - B.r) * Math.min(1, dt * P.yawRate);
  const h0 = B.heading;                                    // (before the turn: a bank strike undoes it too)
  B.heading = wrap(B.heading + B.r * dt);
  // the slide: some of the way carries on in the old direction
  B.vs += B.r * B.u * P.slip * dt;                            // (a left turn: it slides out to the right, + vs)
  B.vs *= Math.exp(-P.grip * dt);
  const fx = Math.sin(B.heading), fz = Math.cos(B.heading);
  const ox = B.x, oz = B.z, oh = h0;
  // (vs + = to starboard, the right: local +x is the left, so the right is (-cos h, sin h))
  const rx = -Math.cos(B.heading), rz = Math.sin(B.heading);
  B.x += (fx * B.u + rx * B.vs) * dt; B.z += (fz * B.u + rz * B.vs) * dt;

  // ---- the bank, a bridge deck, a pier: the hull's sample points must all be on open water
  if (env.open) {
    let dryX = 0, dryZ = 0, nDry = 0;
    const c = Math.cos(B.heading), s = Math.sin(B.heading);
    for (const [lx, lz] of HULL_PTS) {
      const px = B.x + lx * c + lz * s, pz = B.z - lx * s + lz * c;
      if (!env.open(px, pz) || (env.blocked && env.blocked(px, pz))) { dryX += px; dryZ += pz; nDry++; }
    }
    if (nDry) {
      // the normal: from where it touched towards the boat's centre
      let nx = B.x - dryX / nDry, nz = B.z - dryZ / nDry; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      const vx = fx * B.u + rx * B.vs, vz = fz * B.u + rz * B.vs, vn = vx * nx + vz * nz;
      B.x = ox; B.z = oz; B.heading = oh;
      if (vn < 0) {
        const imp = -vn;
        let wx = vx - (1 + P.rest) * vn * nx, wz = vz - (1 + P.rest) * vn * nz;
        wx *= 0.92; wz *= 0.92;                               // a scrape costs some way
        B.u = wx * fx + wz * fz; B.vs = wx * rx + wz * rz;
        // swung by the blow: which end touched
        const lz = (dryX / nDry - B.x) * fx + (dryZ / nDry - B.z) * fz;
        B.r += -Math.sign(lz) * (nx * rx + nz * rz) * imp * 0.02;
        if (B.bumpT <= 0 || imp > 1.5) { EV.push({ kind: 'bank', speed: imp, x: dryX / nDry, z: dryZ / nDry, nx, nz }); B.bumpT = 0.4; }
        B.roll += Math.max(-0.08, Math.min(0.08, (nx * rx + nz * rz) * imp * 0.015));
        B.pv -= imp * 0.01;
      }
      // still touching after the undo (spawned / pushed there): ease out along the normal
      let still = 0;
      for (const [lx, lz] of HULL_PTS) { const px = B.x + lx * c + lz * s, pz = B.z - lx * s + lz * c; if (!env.open(px, pz)) still++; }
      if (still) { B.x += nx * 0.08; B.z += nz * 0.08; }
      B.scrape = Math.min(1, B.scrape + dt * 4);
    } else B.scrape = Math.max(0, B.scrape - dt * 2);
  }
  // ---- boxes: pontoons and ferries (solid), jet skis (shoved)
  for (const o of env.boxes || []) {
    if (Math.abs(o.x - B.x) > 40 || Math.abs(o.z - B.z) > 40) continue;
    const p = obbPush(B.x, B.z, B.heading, HULL.len, HULL.wid, o.x, o.z, o.heading, o.len, o.wid);
    if (!p) continue;
    const vx = Math.sin(B.heading) * B.u + rx * B.vs, vz = Math.cos(B.heading) * B.u + rz * B.vs;
    const ovx = o.vx || 0, ovz = o.vz || 0;
    const vn = (vx - ovx) * p.nx + (vz - ovz) * p.nz;
    const m = o.mass ?? Infinity, share = m === Infinity ? 1 : m / (m + P.mass);
    B.x += p.nx * p.d * share; B.z += p.nz * p.d * share;
    if (share < 1 && o.ref) { o.ref.x -= p.nx * p.d * (1 - share); o.ref.z -= p.nz * p.d * (1 - share); }
    if (vn < 0) {
      const imp = -vn, k = (1 + P.rest) * share;
      const wx = vx - k * vn * p.nx, wz = vz - k * vn * p.nz;
      B.u = wx * Math.sin(B.heading) + wz * Math.cos(B.heading); B.vs = wx * rx + wz * rz;
      if (B.bumpT <= 0 || imp > 1.5) { EV.push({ kind: o.kind || 'box', speed: imp, x: B.x - p.nx * HULL.wid / 2, z: B.z - p.nz * HULL.wid / 2, nx: p.nx, nz: p.nz, what: o }); B.bumpT = 0.35; }
      if (share < 1) EV.push({ kind: 'shove', speed: imp, what: o, nx: -p.nx, nz: -p.nz, dv: imp * (1 + P.rest) * (1 - share) });
      B.pv -= imp * 0.008;
    }
  }
  hullMotion(B, dt, a);
  return EV;
}
/** the hull's motion (AI skippers too): pitch (bow up under power, down off it; wakes), roll (outward in a turn), heave */
export function hullMotion(B, dt, a = B.accel || 0) {
  if (dt <= 0) return;
  const sp = Math.abs(B.u);
  const pitchT = -0.012 * Math.max(-2, Math.min(2, a)) - 0.008 * Math.min(1, sp / BOAT.vmax);
  B.pv += ((pitchT - B.pitch) * 6 - B.pv * 2.6) * dt; B.pitch += B.pv * dt;
  const rollT = Math.max(-0.07, Math.min(0.07, B.r * B.u * 0.022));
  B.rv += ((rollT - B.roll) * 5 - B.rv * 2.2) * dt; B.roll += B.rv * dt;
  B.hv += ((0 - B.heave) * 7 - B.hv * 2.4) * dt; B.heave += B.hv * dt;
}

/** a wave (another boat's wake) under the hull: a kick to the pitch / roll / heave, k 0..1 */
export function rockBoat(B, k, side = 1) {
  B.pv += 0.05 * k; B.rv += 0.06 * k * side; B.hv += 0.25 * k;
}
