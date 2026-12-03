// Painting the two top-down night maps, once, while the city loads. Pure arithmetic on typed arrays (Node tests run it).
//   paintLightMap(spec) -> { data (RGBA8: sqrt of the light, alpha = how far up a wall it climbs), w, h, ms, splats }
//   paintEmitMap(spec)  -> the same size-independent idea for the river: what the water mirrors (src/night/index.js)
// spec: { w, h, box: { x0, z0, x1, z1 }, lamps: [{ x, z, y }], spill: [{ x0, z0, x1, z1, nx, nz, color }], floods, strips }
//   floods: [x, z, radius, 0xrrggbb, climb m, strength]    a floodlit building or place
//   strips: [ax, az, bx, bz, half width, 0xrrggbb, climb m, strength]    a bridge: a band of colour along its axis

const rgb = hex => { if (typeof hex === 'string') hex = parseInt(hex.replace('#', ''), 16); return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]; };
// LED lamps about 4000 K (the Australian road lighting standard's preferred colour until recently), the old high-pressure
// sodium on some side streets: the mix the night photos of the CBD show. By the lamp's place: every screen the same.
export const lampHash = (x, z) => { const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return v - Math.floor(v); };
export const LAMP_LED = [1.0, 0.93, 0.79], LAMP_SODIUM = [1.0, 0.63, 0.3];
export const lampColour = (x, z) => (lampHash(x, z) < 0.74 ? LAMP_LED : LAMP_SODIUM);

/** the accumulators: linear light per channel (16 bits a channel), and the climb */
function canvas(w, h) { return { w, h, L: new Uint16Array(w * h * 3), A: new Uint8Array(w * h) }; }
function splat(c, sx, sz, rt, col, peak, climb = 0, flat = false, ax = 1, az = 1) {   // rt: radius in texels; flat: a floodlight's even wash, not a pool; ax, az: squash
  const { w, h, L, A } = c, x0 = Math.max(0, Math.floor(sx - rt * ax)), x1 = Math.min(w - 1, Math.ceil(sx + rt * ax)), z0 = Math.max(0, Math.floor(sz - rt * az)), z1 = Math.min(h - 1, Math.ceil(sz + rt * az));
  for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
    const dx = (i - sx) / ax, dz = (j - sz) / az, d2 = (dx * dx + dz * dz) / (rt * rt);
    if (d2 >= 1) continue;
    const f = flat ? 1 - d2 * d2 * d2 : (1 - d2) * (1 - d2), o = (j * w + i) * 3;
    const r = L[o] + col[0] * peak * f * 40000, g = L[o + 1] + col[1] * peak * f * 40000, b = L[o + 2] + col[2] * peak * f * 40000;
    L[o] = r > 65535 ? 65535 : r; L[o + 1] = g > 65535 ? 65535 : g; L[o + 2] = b > 65535 ? 65535 : b;
    if (climb) { const a = Math.min(255, climb * f); if (a > A[j * w + i]) A[j * w + i] = a; }
  }
}
/** a soft band from (ax, az) to (bx, bz), half width hw texels */
function band(c, ax, az, bx, bz, hw, col, peak, climb) {
  const { w, h, L, A } = c, len = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / len, uz = (bz - az) / len;
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - hw)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + hw));
  const z0 = Math.max(0, Math.floor(Math.min(az, bz) - hw)), z1 = Math.min(h - 1, Math.ceil(Math.max(az, bz) + hw));
  for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
    const px = i - ax, pz = j - az, t = px * ux + pz * uz, s = Math.abs(-px * uz + pz * ux);
    if (t < -1 || t > len + 1 || s >= hw) continue;
    const f = 1 - (s / hw) * (s / hw), o = (j * w + i) * 3;
    const r = L[o] + col[0] * peak * f * 40000, g = L[o + 1] + col[1] * peak * f * 40000, b = L[o + 2] + col[2] * peak * f * 40000;
    L[o] = r > 65535 ? 65535 : r; L[o + 1] = g > 65535 ? 65535 : g; L[o + 2] = b > 65535 ? 65535 : b;
    if (climb) { const a = Math.min(255, climb * Math.min(1, f * 1.6)); if (a > A[j * w + i]) A[j * w + i] = a; }
  }
}
function finish(c) {
  const { w, h, L, A } = c, data = new Uint8Array(w * h * 4);
  const LUT = new Uint8Array(4096); for (let i = 0; i < 4096; i++) LUT[i] = Math.round(Math.sqrt(i / 4095) * 255);
  for (let i = 0, n = w * h; i < n; i++) {
    const o = i * 3, q = i * 4;
    data[q] = LUT[L[o] >> 4]; data[q + 1] = LUT[L[o + 1] >> 4]; data[q + 2] = LUT[L[o + 2] >> 4]; data[q + 3] = A[i];
  }
  return data;
}
const climbOf = m => Math.round(Math.sqrt(Math.max(0, m - 6) / 210) * 255);   // (src/night/patch.js: nH = 6 + a * a * 210)

export function paintLightMap({ w, h, box, lamps, spill, floods, strips }) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const c = canvas(w, h), tx = w / (box.x1 - box.x0), tz = h / (box.z1 - box.z0), tm = (tx + tz) / 2;
  const X = x => (x - box.x0) * tx - 0.5, Z = z => (z - box.z0) * tz - 0.5;
  let splats = 0;
  const POOL = 9.5 * tm + 1;
  for (const l of lamps || []) {
    const raised = (l.y || 0) > 3;           // (a lamp on a bridge or the motorway: it lights the deck, and what's under it far less)
    splat(c, X(l.x), Z(l.z), POOL, lampColour(l.x, l.z), raised ? 0.08 : 0.16); splats++;
  }
  // a shop's light on the footpath: its bay's colour, brightest at the glass, gone ~4 m out
  for (const s of spill || []) {
    const cx = (s.x0 + s.x1) / 2 + s.nx * 1.4, cz = (s.z0 + s.z1) / 2 + s.nz * 1.4, len = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
    const col = typeof s.color === 'number' || /^#[0-9a-f]{6}$/i.test(s.color || '') ? rgb(s.color) : [1, 0.84, 0.62];
    band(c, X(cx - (s.x1 - s.x0) * 0.5), Z(cz - (s.z1 - s.z0) * 0.5), X(cx + (s.x1 - s.x0) * 0.5), Z(cz + (s.z1 - s.z0) * 0.5), Math.max(1.3, 3.6 * tm), col, 0.14 * Math.min(1, len / 3)); splats++;
  }
  for (const f of floods || []) { splat(c, X(f[0]), Z(f[1]), Math.max(1.5, f[2] * tm), rgb(f[3]), f[5] ?? 0.5, climbOf(f[4]), true); splats++; }
  for (const s of strips || []) { band(c, X(s[0]), Z(s[1]), X(s[2]), Z(s[3]), Math.max(1.5, s[4] * tm), rgb(s[5]), s[7] ?? 0.6, climbOf(s[6])); splats++; }
  const data = finish(c);
  return { data, w, h, splats, ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0 };
}

/** what the river mirrors: everything bright that stands by the water, blurred (the ripples do the rest).
 *  emitters: [x, z, radius m, 0xrrggbb, strength], bands: [ax, az, bx, bz, half width m, 0xrrggbb, strength] */
export function paintEmitMap({ w, h, box, emitters, bands, lamps }) {
  const c = canvas(w, h), tx = w / (box.x1 - box.x0), tz = h / (box.z1 - box.z0), tm = (tx + tz) / 2;
  const X = x => (x - box.x0) * tx - 0.5, Z = z => (z - box.z0) * tz - 0.5;
  for (const l of lamps || []) splat(c, X(l.x), Z(l.z), Math.max(1.3, 7 * tm), lampColour(l.x, l.z), 0.22);
  for (const e of emitters || []) splat(c, X(e[0]), Z(e[1]), Math.max(1.5, e[2] * tm), rgb(e[3]), e[4] ?? 0.5);
  for (const b of bands || []) band(c, X(b[0]), Z(b[1]), X(b[2]), Z(b[3]), Math.max(1.5, b[4] * tm), rgb(b[5]), b[6] ?? 0.6);
  return { data: finish(c), w, h };
}
