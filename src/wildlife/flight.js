// Bird flight, pure maths (no three.js): a take-off hop, flapping that follows the climb, glides, banking into turns
// and a landing flare. One controller for every species (FLY: their speeds, wingbeat rates, how much they glide).
//   const f = takeOff(bird, target)            bird: {x, y, z, heading} on the ground or a perch
//   stepFlight(bird, dt, target) -> 'flying' | 'landed'
//   bird.wing -> { flap, outer, open, tail, legs, pitch, bank } for the renderer (src/wildlife/rig.js)
// target: {x, y, z} where it lands (y = the ground or the branch), or {x, y, z, through: true} to fly through the point
// without slowing (a swoop's dive). The approach is a glide slope: cruise high, come down on a ~25 degree path, flare
// over the last couple of metres (pitch up, wings forward and beating slow and wide, tail down, legs out).
export const FLY = {
  //           cruise speed m/s, wingbeat Hz, glide share (0 flaps all the time .. 1 soars), turn rad/s, cruise height above the higher end (m)
  magpie:    { v: 8.5, hz: 6.5, glide: 0.35, turn: 3.2, alt: 4.5, span: 0.78, neck: 0.05 },
  crow:      { v: 8.0, hz: 4.6, glide: 0.30, turn: 2.8, alt: 6, span: 1.0, neck: 0.05 },
  currawong: { v: 8.0, hz: 5.2, glide: 0.35, turn: 3.0, alt: 5, span: 0.85, neck: 0.05 },
  ibis:      { v: 7.0, hz: 2.6, glide: 0.45, turn: 2.0, alt: 6, span: 1.2, neck: 1.08, thrust: 0.09 },   // (slow deep beats; the neck straight out in front, src/wildlife/rig.js thrust)
  gull:      { v: 7.5, hz: 3.0, glide: 0.65, turn: 2.6, alt: 5, span: 0.95, neck: 0.1 },
};
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrap = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const smooth = (cur, want, rate, dt) => cur + (want - cur) * (1 - Math.exp(-rate * dt));

/** the pose of a bird standing (the renderer reads bird.wing every frame) */
export function groundPose(b) {
  const w = b.wing || (b.wing = {});
  w.flap = 0; w.outer = 0; w.open = 0; w.sweep = 0; w.tail = 0; w.legs = 0; w.pitch = 0; w.bank = 0; w.phase = w.phase || 0;
  return w;
}

/** start flying from where it stands: a crouch-and-hop, the first strong downstrokes */
export function takeOff(b, target, opts = {}) {
  const F = FLY[b.species] || FLY.magpie;
  b.fl = { mode: 'takeoff', t: 0, vx: 0, vy: opts.hop ?? 2.6, vz: 0, v: 0, turnRate: 0, glideT: 0, flapT: 0, target, flare: 0, F,
    speed: opts.speed || F.v };
  b.heading = Math.atan2(target.x - b.x, target.z - b.z) * 0.6 + b.heading * 0.4;    // (it turns as it jumps)
  const w = groundPose(b);
  w.open = 0.25;
  return b.fl;
}

/** one step of flight towards target -> 'flying' | 'landed' (the bird is put exactly on the target when it lands) */
export function stepFlight(b, dt, target = b.fl?.target) {
  const f = b.fl; if (!f) return 'landed';
  if (f.hold > 0) { f.hold -= dt; return 'flying'; }        // (held a beat where it is: the snatch's hand-over, theft.js)
  const F = f.F, w = b.wing || groundPose(b);
  f.target = target; f.t += dt;
  const dx = target.x - b.x, dz = target.z - b.z, dh = Math.hypot(dx, dz), dy = target.y - b.y;
  // ---- where it wants to be: heading at the target, a cruise height, then down the glide slope
  const want = Math.atan2(dx, dz);
  // (close to the spot it flutters round on the spot: a much tighter turn - without it a short hop near you could circle
  //  its landing spot for ever at the slow end of the flare, 2026-10-24: "they give up")
  const nearT = target.through ? 0 : clamp(1 - (dh - 0.6) / 2.5, 0, 1), turnMax = F.turn * (1 + (f.t > 1.5 ? 5 * nearT : 0));
  const turn = clamp(wrap(want - b.heading), -turnMax * dt, turnMax * dt);
  b.heading = wrap(b.heading + turn);
  f.turnRate = smooth(f.turnRate, turn / Math.max(dt, 1e-4), 6, dt);
  const through = !!target.through;
  const slope = through ? 0 : 0.47;                              // ~25 degrees down to the spot
  const cruise = Math.max(b.y, target.y) + (through ? 0 : Math.min(F.alt, dh * 0.12));
  let altWant = through ? target.y : Math.min(cruise, target.y + dh * slope + 0.2);
  if (f.mode === 'takeoff') altWant = Math.max(altWant, b.y + 1.5);
  // ---- speed: cruise, slowing down over the last few metres (the flare)
  const near = through ? 0 : clamp(1 - (dh - 0.6) / 4.5, 0, 1);  // 0 far .. 1 at the spot
  const vWant = through ? f.speed : f.speed * (1 - 0.82 * near);
  f.v = smooth(f.v, vWant, f.mode === 'takeoff' ? 3 : 2.2, dt);
  const vh = Math.min(f.v, dh / Math.max(dt, 1e-4));
  f.vx = Math.sin(b.heading) * vh; f.vz = Math.cos(b.heading) * vh;
  // the bird can't fly sideways: the speed it has goes the way it faces; a target behind it is reached by turning
  const vyWant = clamp((altWant - b.y) * 2.2, -4.5, 4);
  if (f.mode === 'takeoff') { f.vy -= 6 * dt; if (f.t > 0.45 || f.vy < 0.5) f.mode = 'fly'; f.vy = Math.max(f.vy, vyWant); }
  else f.vy = smooth(f.vy, vyWant, 4, dt);
  b.x += f.vx * dt; b.z += f.vz * dt; b.y += f.vy * dt;
  // ---- the wings: flap when climbing / slow / turning hard, glide when coming down or cruising (by species)
  const climb = f.vy, slow = 1 - clamp(f.v / F.v, 0, 1);
  let effort = clamp(0.35 + climb * 0.28 + slow * 0.6 + Math.abs(f.turnRate) * 0.08, 0, 1.3);
  if (f.mode === 'takeoff') effort = 1.3;
  // intermittent flap-glide in level flight (magpies: bursts; gulls: mostly gliding)
  f.glideT -= dt;
  if (f.glideT <= 0) { f.gliding = !f.gliding && climb < 0.6 && f.mode === 'fly' && near < 0.2 && Math.random() < F.glide + 0.15; f.glideT = f.gliding ? 0.5 + Math.random() * 1.1 * (0.5 + F.glide) : 0.6 + Math.random() * 0.9; }
  const descending = climb < -0.9 && near < 0.5;
  const glide = (f.gliding || descending) && f.mode === 'fly' && near < 0.35;
  const flare = near > 0.45 && !through;
  const hz = F.hz * (flare ? 0.75 : 0.85 + effort * 0.35);
  const amp = glide ? 0.05 : flare ? 0.85 : 0.5 + Math.min(1, effort) * 0.38;
  w.amp = smooth(w.amp ?? amp, amp, 10, dt);
  w.phase = (w.phase || 0) + dt * hz * TAU * (glide ? 0.25 : 1);
  const s = Math.sin(w.phase);
  const dihedral = glide ? 0.12 : flare ? 0.25 : 0.1;
  w.flap = dihedral + w.amp * s;
  w.outer = w.amp * 0.55 * Math.sin(w.phase - 0.7);              // the hand lags the arm: a whip through the stroke
  w.open = smooth(w.open ?? 1, 1, 14, dt);
  w.sweep = flare ? -0.25 : glide && descending ? 0.32 : 0.08 - (s < 0 ? 0.08 : 0);   // forward to flare, swept back to dive
  w.tail = smooth(w.tail || 0, flare ? 0.55 : -clamp(f.turnRate, -1, 1) * 0.05 + (climb > 1 ? 0.15 : 0), 8, dt);
  w.legs = smooth(w.legs ?? 1.2, near > 0.55 && !through ? 0.15 : 1.25, 6, dt);   // tucked back, out for the landing
  // ---- the body: pitch with the climb (up in the flare), bank into the turn
  const pitchWant = flare ? -0.55 * near : clamp(-Math.atan2(f.vy, Math.max(1.5, vh)) * 0.75, -0.38, 0.45);
  w.pitch = smooth(w.pitch || 0, pitchWant, 7, dt);
  w.bank = smooth(w.bank || 0, clamp(-f.turnRate * Math.max(2, f.v) / 9.8, -0.9, 0.9), 5, dt);
  b.glide = glide; b.flare = flare;
  // ---- arrived
  const close = Math.hypot(dh, dy);
  if (!through && (close < 0.25 + f.v * dt || (f.t > 8 && dh < 1.5))) {     // (or a long flight that still can't settle: down)
    b.x = target.x; b.y = target.y; b.z = target.z;
    b.fl = null; groundPose(b);
    b.landT = 0.35;                                               // a settle: wings folding, a little bob
    return 'landed';
  }
  if (through && dh < 0.4) return 'through';
  return 'flying';
}

/** the flying ibises you can hear (2026-10-23): the nearest flying ones within r of (x, z), nearest first, into out
 *  (its length is the cap: 3) -> how many. No allocation: out and dist are the caller's fixed arrays. */
export function nearestFlying(birds, x, z, r, out, dist, species = 'ibis') {
  let n = 0;
  const r2 = r * r;
  for (const b of birds) {
    if (b.species !== species || !b.fl) continue;
    const dx = b.x - x, dz = b.z - z, d2 = dx * dx + dz * dz;
    if (d2 > r2) continue;
    if (n === out.length && d2 >= dist[n - 1]) continue;
    let i = n < out.length ? n++ : n - 1;              // (insert, nearest first; the farthest drops off a full list)
    while (i > 0 && dist[i - 1] > d2) { out[i] = out[i - 1]; dist[i] = dist[i - 1]; i--; }
    out[i] = b; dist[i] = d2;
  }
  for (let i = n; i < out.length; i++) out[i] = null;
  return n;
}
/** a downstroke starts this step (the wing's phase crossed a beat) and the bird is flapping, not gliding: one "whump" */
export function wingbeatNow(b) {
  const w = b.wing; if (!w || !b.fl || b.glide) { if (w) w.beat = w.phase || 0; return false; }
  const TAU2 = Math.PI * 2, k = Math.floor((w.phase || 0) / TAU2), was = Math.floor((w.beat ?? w.phase ?? 0) / TAU2);
  w.beat = w.phase || 0;
  return k > was && (w.amp ?? 1) > 0.2;
}

/** after landing: the wings fold over ~0.3 s (the renderer eases w.open back to 0 with a last flick) */
export function stepSettle(b, dt) {
  if (!(b.landT > 0)) return false;
  b.landT -= dt;
  const w = b.wing || groundPose(b), k = clamp(b.landT / 0.35, 0, 1);
  w.open = k * 0.9; w.flap = 0.6 * k * Math.sin((1 - k) * 9); w.tail = 0.4 * k; w.pitch = -0.2 * k;
  return b.landT > 0;
}

/** a point on a quadratic Bezier (the swoop's dive) into out */
export function bezier(a, c, e, u, out = {}) {
  const v = 1 - u;
  out.x = v * v * a.x + 2 * v * u * c.x + u * u * e.x;
  out.y = v * v * a.y + 2 * v * u * c.y + u * u * e.y;
  out.z = v * v * a.z + 2 * v * u * c.z + u * u * e.z;
  return out;
}
