// The sun's shadow, held steady (performance stage four). The shadow map is a grid of texels laid over the ground from
// the sun's point of view; it follows the player. Moved by an arbitrary amount, every shadow edge lands on a slightly
// different spot of that grid and crawls / shimmers. Moved only by whole texels in the sun's own frame, a still edge
// stays exactly where it was on the grid: no shimmer as you walk.
//   (The old placement rounded the world position to 4 m: since the sun is at an angle, 4 m on the ground is not a
//    whole number of texels in the sun's frame, so every 4 m step shifted the grid - a visible pop.)
// Plain arithmetic on {x, y, z}: no three.js here, so the tests run in Node.

/** the shadow camera's frame for a sun direction (pointing at the sun): the same one three.js builds when the light's
 *  camera looks from the sun to its target with up = +y (Matrix4.lookAt: z = toward the sun, x = up × z, y = z × x) */
export function lightBasis(dir) {
  const zl = Math.hypot(dir.x, dir.y, dir.z) || 1, z = { x: dir.x / zl, y: dir.y / zl, z: dir.z / zl };
  let x = { x: z.z, y: 0, z: -z.x };                          // up (0,1,0) × z
  let xl = Math.hypot(x.x, x.z);
  if (xl < 1e-6) { x = { x: 1, y: 0, z: 0 }; xl = 1; }       // (the sun straight overhead: any x will do)
  x = { x: x.x / xl, y: 0, z: x.z / xl };
  const y = { x: z.y * x.z - z.z * x.y, y: z.z * x.x - z.x * x.z, z: z.x * x.y - z.y * x.x };
  return { x, y, z };
}
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/** where to centre the shadow camera for a player at p: p moved within one texel so that it sits on the light-space
 *  texel grid (the depth along the sun is kept: it doesn't move the grid) */
export function snapCentre(p, dir, texel) {
  const B = lightBasis(dir);
  const u = Math.round(dot(p, B.x) / texel) * texel, v = Math.round(dot(p, B.y) / texel) * texel, d = dot(p, B.z);
  return {
    x: B.x.x * u + B.y.x * v + B.z.x * d,
    y: B.x.y * u + B.y.y * v + B.z.y * d,
    z: B.x.z * u + B.y.z * v + B.z.z * d,
  };
}

/**
 * Keeps a THREE.DirectionalLight's shadow centred on the player, texel-snapped. sun: the light (its target in the
 * scene); dir: the sun direction (a Vector3 the day/night cycle updates); distance: how far up the sun sits from its
 * target (the shadow camera's near/far are set around it).
 */
export function createSunShadow({ sun, dir, distance = 300 }) {
  // update rate (stage four E): the map is re-rendered every frame by default. Every Nth frame instead (a low preset)
  // keeps the old map and its matrix together in between (three.js skips both), so nothing is misplaced, only late; a
  // jump (teleport, respawn: the centre moving over 2 m at once) or a quality change re-renders it at once.
  let every = 1, n = 0, force = true, lx = null, lz = null;
  const S = {
    get every() { return every; },
    /** re-render the map every k-th frame (1 = every frame, three.js's own autoUpdate) */
    setEvery(k) { every = Math.max(1, Math.round(k) || 1); sun.shadow.autoUpdate = every === 1; force = true; },
    /** the next frame re-renders the map whatever the schedule (a teleport, a quality or lighting change) */
    invalidate() { force = true; },
    /** once per rendered frame, before the render. urgent: re-render this frame anyway (you're moving fast: your own
     *  vehicle's shadow mustn't trail it) */
    beforeRender(urgent = false) {
      if (every === 1) return false;
      if (force || urgent || ++n % every === 0) { sun.shadow.needsUpdate = true; force = false; n = 0; return true; }
      return false;
    },
    /** texel size in metres right now (coverage / map size) */
    texel() { const c = sun.shadow.camera; return (c.right - c.left) / sun.shadow.mapSize.x; },
    /** centre on (x, y, z): the player's feet, or the photo camera */
    follow(x, y, z) {
      if (lx !== null && Math.abs(x - lx) + Math.abs(z - lz) > 2) force = true;   // (a jump: re-render now)
      lx = x; lz = z;
      const c = snapCentre({ x, y, z }, dir, S.texel());
      sun.target.position.set(c.x, c.y, c.z);
      sun.position.set(c.x + dir.x * distance, c.y + dir.y * distance, c.z + dir.z * distance);
      return c;
    },
  };
  return S;
}
