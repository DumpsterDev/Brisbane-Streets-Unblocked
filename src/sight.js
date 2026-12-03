// What the player can see right now: the one test for anything that appears or goes away (pop-in pass, 2026-10-09).
//
// "One time the police car just appeared in front of me out of nowhere" (iPhone, 2026-10-09): police units were put on
// a lane 110-230 m away with only a building-in-the-way test for points nearer than 110 m - i.e. none - so a QPS car
// could appear in the middle of the road ahead. Spawns and removals now ask this instead:
//   seen(x, y, z)  inside the camera's own view (its real frustum: whatever its aspect - an iPhone held upright plays
//                  sideways, src/device.js - its field of view, the close default camera, free look backwards while
//                  driving, src/drivecam.js), widened by SIGHT.margin on every side so a small turn doesn't bring it in;
//                  nearer than `far`; and not behind a building (three lines from the camera to it and either side of
//                  it, src/osm/roadnet.js occluded: a car half round a corner counts as seen). Anything within
//                  SIGHT.near counts as seen whichever way you look (turn round and it's there).
//   hidden(...)    the opposite: somewhere a thing may appear or vanish.
// The camera is the one the last frame was drawn with (main.js presentFrame: update(camera) after updateCamera), which
// is what is on the screen while the next simulation step decides who comes and goes. Until the first update (headless
// tests, the title screen) nothing is known: seen() is false, hidden() true - every caller's own rule then applies
// unchanged (randomLaneNear falls back to its building test).
export const SIGHT = Object.freeze({
  margin: 0.25,   // the view widened by this on each side (added to the tangent of each half-angle: ~10-14 deg more)
  pad: 2.5,       // m added to the radius of whatever is tested (a car ~2.5 m round its centre, a person ~1)
  far: 250,       // m: beyond this a thing may come or go in view (a car ~10 px tall on a phone; phones fog from ~430 m)
  near: 10,       // m: this close it counts as seen wherever the camera looks
});

export function createSight() {
  const M = new Float64Array(16);
  let ok = false, tv = 0.6, th = 1, zn = 0.1, cx = 0, cy = 0, cz = 0;
  let occ = null, ground = null;
  const st = { updates: 0, seen: 0, hidden: 0 };
  const api = {
    SIGHT, stats: st,
    /** the building test (x0, z0, x1, z1) -> true if one is in the way, and the ground height (x, z) -> y */
    configure({ occluded = null, groundY = null } = {}) { occ = occluded; ground = groundY; return api; },
    get ready() { return ok; },
    get x() { return cx; }, get y() { return cy; }, get z() { return cz; },
    /** the camera the frame was drawn with (once a displayed frame, after it moved) */
    update(camera) {
      if (!camera?.matrixWorldInverse) return;
      camera.updateMatrixWorld?.();
      const e = camera.matrixWorldInverse.elements, w = camera.matrixWorld.elements;
      for (let i = 0; i < 16; i++) M[i] = e[i];
      cx = w[12]; cy = w[13]; cz = w[14];
      tv = Math.tan((camera.fov || 60) * Math.PI / 360) / (camera.zoom || 1);
      th = tv * (camera.aspect || 1);
      zn = camera.near || 0.1;
      ok = true; st.updates++;
    },
    /** forget the camera (a teleport, the title screen): seen() false, hidden() true until the next update */
    reset() { ok = false; },
    /** a sphere (r m) inside the view widened by `margin` (tangent units) on each side */
    inView(x, y, z, r = 0, margin = 0) {
      if (!ok) return false;
      const vx = M[0] * x + M[4] * y + M[8] * z + M[12], vy = M[1] * x + M[5] * y + M[9] * z + M[13];
      const depth = -(M[2] * x + M[6] * y + M[10] * z + M[14]);
      if (depth < zn - r) return false;
      const a = th + margin, b = tv + margin;
      return Math.abs(vx) <= depth * a + r * Math.sqrt(1 + a * a) && Math.abs(vy) <= depth * b + r * Math.sqrt(1 + b * b);
    },
    /** could the player see something (radius r) at x, y, z (y null: ~1 m over the ground) - see the top */
    seen(x, y, z, o = null) {
      if (!ok) return false;
      const far = o?.far ?? SIGHT.far, r = (o?.r ?? 1) + SIGHT.pad, margin = o?.margin ?? SIGHT.margin;
      const dx = x - cx, dz = z - cz, d = Math.sqrt(dx * dx + dz * dz);
      let res;
      if (d < SIGHT.near) res = true;
      else if (d > far) res = false;
      else {
        const yy = y ?? (ground ? ground(x, z) + 1 : cy - 1.5);
        if (!api.inView(x, yy, z, r, margin)) res = false;
        else if (!occ || d < 8) res = true;
        else {
          // three lines: to it and to either side of it (r across the line of sight); hidden only if all are blocked
          const ux = -dz / d * r, uz = dx / d * r;
          res = !(occ(cx, cz, x, z) && occ(cx, cz, x + ux, z + uz) && occ(cx, cz, x - ux, z - uz));
        }
      }
      if (res) st.seen++; else st.hidden++;
      return res;
    },
    hidden(x, y, z, o = null) { return !ok || !api.seen(x, y, z, o); },
    /** is the camera near (x, z)? (a spawn ring centred on the player, not somewhere else) */
    near(x, z, m = 40) { return ok && Math.abs(x - cx) + Math.abs(z - cz) < m; },
  };
  return api;
}

/** the game's own (src/main.js feeds it: configure() once the world is loaded, update(camera) every displayed frame) */
export const sight = createSight();

/**
 * Lane spawns out of sight: RN.randomLaneNear(x, z, minD, maxD, rng, bus, visMin) (src/osm/roadnet.js) is wrapped so
 * that, while the ring is centred where the camera is (sight.near), a point nearer than visMin must be out of the
 * camera's sight (seen() false: behind it, outside its view, behind buildings) - instead of only behind a building from
 * (x, z), which let a point in the open road ahead of you through whenever minD >= visMin (the QPS ring) and never
 * allowed one right behind you. Elsewhere (a ring round somewhere else, or no camera yet) the original rule stands.
 * (Wrapped here, not changed in roadnet.js: that file is part of the baked city's fingerprint, tools/bake.)
 * The original stays on RN.randomLaneNear0. Idempotent. -> RN
 */
export function lanesOutOfSight(RN, W, S = sight) {
  if (!RN?.randomLaneNear || RN.randomLaneNear0) return RN;
  const lane0 = RN.randomLaneNear0 = RN.randomLaneNear;
  // ~1 m over the lane at the point: a raised lane's own height (the expressway, a bridge), else the ground's
  const yAt = (e, s, x, z) => {
    let y;
    if (e.ys && e.cum) { let i = 0; while (i < e.cum.length - 2 && e.cum[i + 1] < s) i++; y = e.ys[i] ?? 0; }
    else y = (e.y0 || 0) + ((e.y1 || 0) - (e.y0 || 0)) * (s / (e.len || 1));
    const g = W?.groundY ? W.groundY(x, z) : 0;
    return y > g + 1.2 ? y + 1 : null;
  };
  RN.hiddenFrom = (x, z, px, pz, far, r = 3, y = null) => (S.near(x, z) ? !S.seen(px, y, pz, { far, r }) : !!RN.occluded?.(x, z, px, pz));
  RN.randomLaneNear = function (x, z, minD, maxD, rng, bus = false, visMin = 0) {
    if (!visMin || !S.near(x, z)) return lane0(x, z, minD, maxD, rng, bus, visMin);
    const r = bus ? 6.5 : 3;                                          // (half a car / a bus)
    for (let t = 0; t < 24; t++) {
      const p = lane0(x, z, minD, maxD, rng, bus, 0);
      if (!p) return null;
      if (Math.hypot(p.x - x, p.z - z) >= visMin || !S.seen(p.x, p.edge ? yAt(p.edge, p.s, p.x, p.z) : null, p.z, { far: visMin, r })) return p;
    }
    return null;
  };
  return RN;
}
