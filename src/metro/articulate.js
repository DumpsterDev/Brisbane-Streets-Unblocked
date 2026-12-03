// The Brisbane Metro's three sections, posed as the real bus drives: the front section where its two axles are, and
// each section behind it hanging off the joint in front (the bellows' turntable) with its axle ON THE TRACK THE FRONT
// AXLE LEFT - the real HESS lighTram steers its rear axles to follow the front's track, so the bus sweeps no wider than
// its front does through a turn. No three.js (Node tests read it).
//
//   createArticulation(anchors)        per-bus state: the front axle's track (a ring of world points ~0.4 m apart)
//   followPath(st, a1x, a1z, a2x, a2z, rx, rz, ryaw, out)
//       traffic: the front axle (a1) and second axle (a2) on the lane path (src/osm/traffic.js samples them ahead of
//       the bus's centre); the bus group at (rx, rz) facing ryaw -> out (9 numbers: each section's pivot x, z and yaw in
//       the group's frame, src/metro/model.js poseMetroSections)
//   followBody(st, ox, oz, yaw, back, rx, rz, ryaw, out, dt)
//       driven: the front section rigid with the body (its rest origin at (ox, oz) facing yaw); back = rolling backwards
//       (the track can't be followed backwards: the joints ease straight instead)
//   resetArticulation(st)               a jump (respawned, teleported): straight again
//   shiftArticulation(st, dx, dz)       the whole bus pushed sideways (a wall): the track with it
//   jointAngles(out) -> [a1, a2]        the two joints' bend (rad)
//
// Frames: world x / z, yaw = atan2(dx, dz) (the game's heading); the group frame +z forward, +x left.
const RING = 96, STEP = 0.4, MAX_JOINT = 0.8, LAT = 1 / 5;
// driven (followBody, with dt): the joints held to SOFT_JOINT and swung at most JOINT_RATE rad/s - a drift at 110 km/h
// would otherwise fold the bus to its stop (and a real one jack-knife); the sections lag the track a little instead
export const SOFT_JOINT = 0.55, JOINT_RATE = 2.5;   // (LAT: sideways eased to 1 m for every 5 m on)   // (96 x 0.4 m: 38 m of track, more than the bus is long)

export function createArticulation(A) {
  const [z1, z2, z3, z4] = A.axles, [j1, j2] = A.joints;
  return {
    j1, j2, z1, z2,
    l3: z1 - z3, l4: z1 - z4,           // track distance from the front axle back to the middle / rear section's axle
    d3: j1 - z3, d4: j2 - z4,           // joint to that axle
    tx: new Float64Array(RING), tz: new Float64Array(RING), n: 0, head: 0,
    lastX: NaN, lastZ: NaN,
  };
}
/** the whole bus moved by (dx, dz) - pushed clear of a wall (src/busjack.js metroSectionsHit): its track moves with it */
export function shiftArticulation(st, dx, dz) {
  for (let i = 0; i < RING; i++) { st.tx[i] += dx; st.tz[i] += dz; }
  st.lastX += dx; st.lastZ += dz; st.sx += dx; st.sz += dz; st.bx += dx; st.bz += dz;
}
export function resetArticulation(st) { st.r1 = undefined; st.r2 = undefined; st.n = 0; st.lastX = NaN; st.h0 = undefined; st.h1 = undefined; st.h2 = undefined; st.bx = NaN; st.sx = NaN; }

function push(st, x, z) {
  st.head = (st.head + 1) % RING; st.tx[st.head] = x; st.tz[st.head] = z;
  if (st.n < RING) st.n++;
}
/** the front axle at (x, z), heading (fx, fz): add it to the track (a jump of over 6 m starts the track afresh) */
function track(st, x, z, fx, fz) {
  const dx = x - st.lastX, dz = z - st.lastZ, d2 = dx * dx + dz * dz;
  if (!(d2 < 36)) {                                // (NaN: the first time) - the track starts straight behind the bus
    st.n = 0;
    for (let k = Math.ceil((st.l4 + 4) / STEP); k >= 1; k--) push(st, x - fx * k * STEP, z - fz * k * STEP);
    push(st, x, z); st.lastX = x; st.lastZ = z;
    return;
  }
  // (moved back a little - a step the traffic took back after a touch, a bump: the track ahead of it is dropped)
  while (st.n > 2 && (st.tx[st.head] - x) * fx + (st.tz[st.head] - z) * fz > 0.02) { st.head = (st.head - 1 + RING) % RING; st.n--; }
  const hx = st.tx[st.head], hz = st.tz[st.head];
  if ((x - hx) * (x - hx) + (z - hz) * (z - hz) >= STEP * STEP) { push(st, x, z); st.lastX = x; st.lastZ = z; }
  else { st.lastX = x; st.lastZ = z; }
}
/** the point on the track L m behind (x, z) (the front axle now), measured along the track -> _pt */
const _pt = { x: 0, z: 0 };
function along(st, x, z, L) {
  let px = x, pz = z, acc = 0, i = st.head;
  for (let k = 0; k < st.n; k++) {
    const qx = st.tx[i], qz = st.tz[i], seg = Math.hypot(px - qx, pz - qz);
    if (acc + seg >= L && seg > 1e-6) { const t = (L - acc) / seg; _pt.x = px + (qx - px) * t; _pt.z = pz + (qz - pz) * t; return _pt; }
    acc += seg; px = qx; pz = qz;
    i = (i - 1 + RING) % RING;
  }
  // (the track is shorter than L: on along its oldest stretch's line)
  const i0 = (st.head - st.n + 1 + RING) % RING, i1 = (i0 + 1) % RING;
  let ex = st.tx[i0] - st.tx[i1], ez = st.tz[i0] - st.tz[i1]; const el = Math.hypot(ex, ez) || 1;
  if (st.n < 2) { ex = 0; ez = -1; }
  _pt.x = px + ex / el * (L - acc); _pt.z = pz + ez / el * (L - acc);
  return _pt;
}
const wrap = a => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a);
const clampJ = (h, ref) => { const d = wrap(h - ref); return ref + (d > MAX_JOINT ? MAX_JOINT : d < -MAX_JOINT ? -MAX_JOINT : d); };

// a driven joint: its bend (h - ref) held under SOFT_JOINT and changed at most JOINT_RATE * dt from the last one
function soft(st, key, h, ref, dt) {
  let r = wrap(h - ref);
  if (r > SOFT_JOINT) r = SOFT_JOINT; else if (r < -SOFT_JOINT) r = -SOFT_JOINT;
  const prev = st[key];
  if (dt > 0 && Number.isFinite(prev)) { const m = JOINT_RATE * dt, d = r - prev; if (d > m) r = prev + m; else if (d < -m) r = prev - m; }
  st[key] = r;
  return ref + r;
}
// the trailing sections from the front section's pose (origin ox, oz; yaw h0), into the group frame
function trail(st, ox, oz, h0, back, rx, rz, ryaw, out, eased = true, dt = 0) {
  const f0x = Math.sin(h0), f0z = Math.cos(h0);
  const a1x = ox + f0x * st.z1, a1z = oz + f0z * st.z1;
  const J1x = ox + f0x * st.j1, J1z = oz + f0z * st.j1;
  let h1, h2;
  if (!back) {
    // the track: the front axle's path, its sideways moves eased (at most 1 m across for every 5 m on) - the lane graph
    // has a sideways step of a lane's width where two lanes join, which the traffic's bodies crab across; drawn into the
    // track it put a kink the sections behind folded round
    // (driven: the body's own path is real - a drift slides the axle sideways and the sections follow it - no easing)
    let sx = a1x, sz = a1z;
    if (eased && Number.isFinite(st.sx) && Math.hypot(a1x - st.sx, a1z - st.sz) < 6) {
      const vx = a1x - st.sx, vz = a1z - st.sz, df = vx * f0x + vz * f0z, lim = Math.abs(df) * LAT + 0.002;
      let dl = vx * f0z - vz * f0x; if (dl > lim) dl = lim; else if (dl < -lim) dl = -lim;
      sx = st.sx + f0x * df + f0z * dl; sz = st.sz + f0z * df - f0x * dl;
    }
    st.sx = sx; st.sz = sz;
    track(st, sx, sz, f0x, f0z);
    let p = along(st, sx, sz, st.l3);
    h1 = clampJ(Math.atan2(J1x - p.x, J1z - p.z), h0);
    if (!eased) h1 = soft(st, 'r1', h1, h0, dt);
    const J2x = J1x + Math.sin(h1) * (st.j2 - st.j1), J2z = J1z + Math.cos(h1) * (st.j2 - st.j1);
    p = along(st, sx, sz, st.l4);
    h2 = clampJ(Math.atan2(J2x - p.x, J2z - p.z), h1);
    if (!eased) h2 = soft(st, 'r2', h2, h1, dt);
    st.h1 = h1; st.h2 = h2;
  } else {
    // reversing: the joints ease straight over the distance backed (a pushed trailer folds up; the real bus's rear
    // steering keeps it in line), each joint's own angle shrinking by e^(-d / 6 m)
    const ds = Number.isFinite(st.bx) ? Math.hypot(ox - st.bx, oz - st.bz) : 0, k = Math.exp(-ds / 6);
    const r1 = st.h1 == null ? 0 : wrap(st.h1 - (st.h0 ?? h0)), r2 = st.h2 == null ? 0 : wrap(st.h2 - (st.h1 ?? h0));
    h1 = h0 + r1 * k; h2 = h1 + r2 * k;
    st.h1 = h1; st.h2 = h2; st.n = 0; st.lastX = NaN; st.sx = NaN;   // (a fresh, straight track when it drives forward again)
  }
  st.h0 = h0; st.bx = ox; st.bz = oz;
  const J2x = J1x + Math.sin(h1) * (st.j2 - st.j1), J2z = J1z + Math.cos(h1) * (st.j2 - st.j1);
  // into the group's frame: local = R(-ryaw) (p - r)
  const c = Math.cos(ryaw), s = Math.sin(ryaw);   // (no closures: this runs every step for every Metro)
  out[0] = (ox - rx) * c - (oz - rz) * s; out[1] = (ox - rx) * s + (oz - rz) * c; out[2] = wrap(h0 - ryaw);
  out[3] = (J1x - rx) * c - (J1z - rz) * s; out[4] = (J1x - rx) * s + (J1z - rz) * c; out[5] = wrap(h1 - ryaw);
  out[6] = (J2x - rx) * c - (J2z - rz) * s; out[7] = (J2x - rx) * s + (J2z - rz) * c; out[8] = wrap(h2 - ryaw);
  return out;
}

// a point moved on by at most 1 m sideways (across heading fx, fz) for every 5 m on: p = [x, z] eased towards (x, z)
function ease(p, x, z, fx, fz) {
  if (!Number.isFinite(p[0]) || Math.hypot(x - p[0], z - p[1]) > 6) { p[0] = x; p[1] = z; return; }
  const vx = x - p[0], vz = z - p[1], df = vx * fx + vz * fz, lim = Math.abs(df) * LAT + 0.002;
  let dl = vx * fz - vz * fx; if (dl > lim) dl = lim; else if (dl < -lim) dl = -lim;
  p[0] += fx * df + fz * dl; p[1] += fz * df - fx * dl;
}
export function followPath(st, a1x, a1z, a2x, a2z, rx, rz, ryaw, out, dt = 0, v = 0, t1x, t1z, t2x, t2z) {
  // (the two axle points eased across the lane graph's sideways steps - where two lanes join it jumps a lane's width in
  //  a few metres, which the traffic's bodies crab across; a front section pivoting with it folded the bus behind)
  const P1 = st.p1 || (st.p1 = [NaN, NaN]), P2 = st.p2 || (st.p2 = [NaN, NaN]);
  if (st.h0 === undefined) { P1[0] = NaN; P2[0] = NaN; }
  // (sideways: across the lane's own direction at each point - t1 / t2, else the chord between them - so a point going
  //  round a bend moves straight on along it, and only a jump across lanes is eased)
  if (t1x === undefined) { const cx = a1x - a2x, cz = a1z - a2z, cl = Math.hypot(cx, cz) || 1; t1x = t2x = cx / cl; t1z = t2z = cz / cl; }
  ease(P1, a1x, a1z, t1x, t1z); ease(P2, a2x, a2z, t2x, t2z);
  a1x = P1[0]; a1z = P1[1]; a2x = P2[0]; a2z = P2[1];
  let dx = a1x - a2x, dz = a1z - a2z; const l = Math.hypot(dx, dz);
  if (l < 1e-3) { dx = Math.sin(ryaw); dz = Math.cos(ryaw); } else { dx /= l; dz /= l; }
  let h0 = Math.atan2(dx, dz);
  // (the front section turns no faster than a bus can - v / 9 m of turning radius, at least 0.4 rad/s - as the traffic's
  //  bodies do: where lanes join with a sideways step of a metre or two the lane path jogs, and a section that pivoted
  //  with it folded the bus behind it; it crabs across the step instead)
  if (dt > 0 && st.h0 !== undefined && Number.isFinite(st.lastX)) {
    const w = Math.max(0.4, Math.abs(v) / 9) * dt, d = wrap(h0 - st.h0);
    if (d > w || d < -w) { h0 = st.h0 + (d > 0 ? w : -w); dx = Math.sin(h0); dz = Math.cos(h0); }
  }
  return trail(st, a2x - dx * st.z2, a2z - dz * st.z2, h0, false, rx, rz, ryaw, out);
}
export function followBody(st, ox, oz, yaw, back, rx, rz, ryaw, out, dt = 0) {
  return trail(st, ox, oz, yaw, back, rx, rz, ryaw, out, false, dt);
}
export const jointAngles = out => [wrap(out[5] - out[2]), wrap(out[8] - out[5])];
/** section k's middle and heading in the world (its box: half length out.hl, half width out.hw), from the bones'
 *  pose and the group's (allocation-free: out is the caller's { x, z, heading, hl, hw }) */
export function metroSectionWorld(g, k, out) {
  const R = g.userData.metro, A = R.anchors, b = R.secs[k];
  const S = R.spans || (R.spans = [[A.nose, A.bellows[0][0]], [A.bellows[0][1], A.bellows[1][0]], [A.bellows[1][1], A.tail]]
    .map(([f, r], i) => [(f + r) / 2 - (i === 0 ? 0 : A.joints[i - 1]), (f - r) / 2]));   // (once: [middle from the pivot, half length])
  const mid = S[k][0];
  const yaw = 2 * Math.atan2(b.quaternion.y, b.quaternion.w);          // (a turn about y only)
  const lx = b.position.x + Math.sin(yaw) * mid, lz = b.position.z + Math.cos(yaw) * mid;
  const gy = g.rotation.y, c = Math.cos(gy), s = Math.sin(gy);
  out.x = g.position.x + lx * c + lz * s; out.z = g.position.z - lx * s + lz * c;
  out.heading = gy + yaw; out.hl = S[k][1]; out.hw = A.wid / 2;
  return out;
}
