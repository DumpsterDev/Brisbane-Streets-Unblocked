// What a person in the city can perceive, for the NPC agents (src/cityai.js: the crowd, src/npcai.js: Mick). The game
// decides the facts and the agent service (ai/agents/perception.py) is told saw and heard separately: hearing a crash
// is not seeing who did it.
//   SIGHT    an open line at eye height with no building, wall or deck slab in between, tested every 0.5 m at every
//            distance (the collision world when there is one, else the 1 m building raster), within range and in
//            their field of view. Right beside them (NEAR) they also notice what's behind them, but never through a wall.
//   LEVELS   someone up on a deck (the Riverside Expressway, a bridge ramp) and someone on the street are on different
//            levels: they only see each other along a real open line past the deck's edge, and not at all when there
//            are no decks to test against.
//   HEARING  distance, muffled by walls. It never makes anyone an eyewitness.
// env = { W: the world (surfaceAt), col: the collision world (src/physics.js pointBlocked), decks: src/osm/decks.js (inSlab) }
export const EYE = 1.6;               // m, eye height above the ground people stand on
export const SENSE = {
  range: 45,                          // m they can make out what happened
  near: 3,                            // m: beside or behind them, they notice anyway (a glance round), if nothing's in the way
  fov: -0.25,                         // cos of the half field of view (about 105 degrees either side)
  central: 0.5,                       // cos of central vision (60 degrees): clearer than the edge of their eye
  level: 2.5,                         // m of height difference that makes it another level (a deck overhead)
  step: 0.5,                          // m between sight-line samples
  body: 0.3,                          // m at each end that is the people themselves
  hear: 20, hearLoud: 45,             // m: an ordinary noise, a crash or a shout
  muffled: 0.6,                       // hearing range behind a wall
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** is there a building, wall or deck slab between (ax, ay, az) and (bx, by, bz)? (y = height of each end) */
export function sightBlocked(env, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dz);
  if (d <= 2 * SENSE.body) return false;
  const col = env?.col, DK = env?.decks, W = env?.W;
  const solid = !!col && typeof col.pointBlocked === 'function';
  const slab = !!DK && typeof DK.inSlab === 'function';
  const n = Math.ceil(d / SENSE.step);
  for (let i = 1; i < n; i++) {
    const s = d * i / n;
    if (s < SENSE.body || d - s < SENSE.body) continue;
    const t = i / n, x = ax + dx * t, y = ay + dy * t, z = az + dz * t;
    if (solid ? col.pointBlocked(x, y, z) : W?.surfaceAt?.(x, z) === 6) return true;
    if (slab && DK.inSlab(x, y, z)) return true;
  }
  return false;
}

/** w: the witness { x, z, y: eye height, heading }; ev: what happened { x, z, y: the height of what there is to see,
 *  loud } -> { saw, heard, visibility (0 unless they saw it), d (m), open (a clear line), level (another level) } */
export function perceive(env, w, ev) {
  const ey = ev.y ?? w.y;
  const dx = ev.x - w.x, dz = ev.z - w.z, dy = ey - w.y, flat = Math.hypot(dx, dz), d = Math.hypot(flat, dy);
  const level = Math.abs(dy) > SENSE.level;
  const open = d < SENSE.hearLoud + 10 && (!level || typeof env?.decks?.inSlab === 'function')
    && !sightBlocked(env, w.x, w.y, w.z, ev.x, ey, ev.z);
  const hd = w.heading || 0;
  const cos = flat > 1e-3 ? (Math.sin(hd) * dx + Math.cos(hd) * dz) / flat : 1;
  const saw = open && d < SENSE.range && (cos > SENSE.fov || d < SENSE.near);
  const heard = d < (ev.loud ? SENSE.hearLoud : SENSE.hear) * (open ? 1 : SENSE.muffled);
  const visibility = saw ? clamp(1.05 - d / SENSE.range, 0.2, 1) * (cos > SENSE.central ? 1 : 0.8) : 0;
  return { saw, heard, visibility, d, open, level };
}
