// Walking levels (the stations, 2026-11-05): floors that know their height, for a body on foot only. W.floorY has one answer per
// (x, z), so nothing can be walked under: a platform over a subway, a concourse over the platforms. A level answers only a body
// about at its height, so the same spot can hold several. Nothing else asks (the crowd, the traffic and the raster keep their one
// ground), and src/sim/foot.js asks it first. Pure: the same code in the browser and in the room.
//   const L = createLevels(); L.set('central', [{ cx, cz, ux, uz, hu, hv, y0, y1 }]);  L.at(x, z, y) -> the height there, NaN off every level
export const LEVEL = Object.freeze({
  up: 0.75,    // how far above your feet a level still takes you (a step; a stair's slope in one step)
  down: 2.4,   // how far over a level you still count as over it (a jump). Under this and you belong to something lower
});
export function createLevels() {
  const list = [];
  function set(key, rects) {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].key === key) list.splice(i, 1);
    for (const f of rects || []) {
      const r = Math.hypot(f.hu, f.hv);
      list.push({ key, cx: f.cx, cz: f.cz, ux: f.ux, uz: f.uz, hu: f.hu, hv: f.hv, y0: f.y0, y1: f.y1, x0: f.cx - r, x1: f.cx + r, z0: f.cz - r, z1: f.cz + r, lo: Math.min(f.y0, f.y1) - LEVEL.up, hi: Math.max(f.y0, f.y1) + LEVEL.down });
    }
  }
  /** the highest level within reach of a body at height y over (x, z), or NaN */
  function at(x, z, y) {
    let best = NaN;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (x < f.x0 || x > f.x1 || z < f.z0 || z > f.z1 || y < f.lo || y > f.hi) continue;
      const dx = x - f.cx, dz = z - f.cz, u = dx * f.ux + dz * f.uz, v = dz * f.ux - dx * f.uz;
      if (u < -f.hu || u > f.hu || v < -f.hv || v > f.hv) continue;
      const h = f.y0 + (f.y1 - f.y0) * (u + f.hu) / (2 * f.hu);
      if (y >= h - LEVEL.up && y <= h + LEVEL.down && !(best >= h)) best = h;
    }
    return best;
  }
  return { set, at, count: () => list.length, keys: () => [...new Set(list.map(f => f.key))] };
}
