// The shared world's rules (2026-10-29, docs/online/SHARED_WORLD.md section 3.2): what every screen in an online room
// computes the same way, so two players standing side by side see the same people, birds and street events. Pure: no
// three.js, no DOM, no Math.random, nothing from the device. The room (server/worldlog.mjs) imports it too.
//
// A deterministic entity's state is a pure function of (seed, world tick, the world's static data, the event log):
//   - randomness only from hash32 / hash01 (integer mixing: Math.imul, xor, shifts - bit-equal on V8 and JavaScriptCore;
//     tools/test_world_kernel.mjs pins golden values) and rngOf / Rng (a mulberry32 stream per entity and epoch - never
//     one stream shared by everything, so the order things are evaluated in never changes what they get);
//   - decisions from integers (whole ticks, hashes); floats only to draw (+ - * / and Math.sqrt; never sin, cos, atan2,
//     hypot, exp or pow in a decision - those are not guaranteed equal across engines);
//   - only data that is the same on every device (W, the road and footway graphs: never the collision world or decor),
//     each graph a schedule walks fingerprinted (fingerprint below; shared.fp);
//   - space in CELL (64 m) squares, AREA (128 m) squares for cell authority (server/worldlog.mjs Authority).
// The world clock: world tick = room tick + base; base comes from WORLD_EPOCH_MS, so a restarted room carries on at about
// the same world time and the event log's ticks stay meaningful (server/worldlog.mjs).
export const TICK_HZ = 30;
export const WORLD_EPOCH_MS = Date.UTC(2026, 9, 1);   // 2026-10-01T00:00Z: u32 ticks at 30 Hz last 4.5 years from here
export const WORLD_SALT = 0x5eed2026;                 // change it to give every room a different world
export const CELL = 64, AREA = 128;                   // m
export const GRID = 256, GRID_HALF = 128;             // cells / areas a side (u16 ids: +-8 km of cells, +-16 km of areas round the origin)
export const NEAR_RING = 35;                          // m: within this a device draws every shared entity, whatever its rank
export const DEVICE_FRACTION = Object.freeze({ phone: 0.55, desktop: 1 });   // the share of the canonical (desktop-High) density a device draws beyond NEAR_RING
/** hash domains (append only: a new system takes the next number; the values are part of every schedule) */
export const DOMAIN = Object.freeze({ room: 0, born: 1, look: 2, route: 3, seat: 4, phone: 5, esh: 6, char: 7, bird: 8, flush: 9, ride: 10, river: 11, busk: 12, take: 13, sky: 14, rank: 15, bus: 16 });

// ---------------------------------------------------------------- hashing (murmur3's mixing, 32-bit integers only)
const C1 = 0xcc9e2d51 | 0, C2 = 0x1b873593 | 0;
function mix(h, v) {
  v = Math.imul(v | 0, C1); v = (v << 15) | (v >>> 17); v = Math.imul(v, C2);
  h ^= v; h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) | 0;
}
function fmix(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b | 0); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35 | 0); h ^= h >>> 16;
  return h >>> 0;
}
/** -> u32 from up to five integers (each taken as an int32: pass whole numbers - ids, ticks, cells, indices) */
export function hash32(seed, domain, a = 0, b = 0, c = 0) {
  let h = mix(seed | 0, domain); h = mix(h, a); h = mix(h, b); h = mix(h, c);
  return fmix(h ^ 20);
}
/** -> [0, 1) from the same inputs */
export const hash01 = (seed, domain, a = 0, b = 0, c = 0) => hash32(seed, domain, a, b, c) / 4294967296;
/** -> an integer in [0, n) */
export const hashInt = (n, seed, domain, a = 0, b = 0, c = 0) => Math.floor(hash01(seed, domain, a, b, c) * n);

/** a mulberry32 stream that can be re-seeded in place (pooled: no allocation per entity per frame) */
export class Rng {
  constructor(state = 0) { this.s = state | 0; }
  /** re-seed: the stream of (seed, domain, id, epoch) from its start */
  reset(seed, domain, id, epoch = 0) { this.s = hash32(seed, domain, id, epoch, 0x6d2b79f5) | 0; return this; }
  /** -> [0, 1) */
  next() {
    let s = (this.s = (this.s + 0x6d2b79f5) | 0);
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** -> an integer in [0, n) */
  int(n) { return Math.floor(this.next() * n); }
  /** -> [a, b) */
  range(a, b) { return a + (b - a) * this.next(); }
}
/** -> () => [0, 1): the stream of one entity in one epoch (a closure: for set-up, not for a per-frame loop - use Rng.reset there) */
export function rngOf(seed, domain, id, epoch = 0) { const r = new Rng().reset(seed, domain, id, epoch); return () => r.next(); }

/** a string -> u32 (FNV-1a over its UTF-16 code units: the same in every engine) */
export function strHash(s) {
  let h = 0x811c9dc5;
  s = String(s ?? '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** the room's seed: from its name, so a room that restarts (a Durable Object eviction, a deploy) keeps its world */
export const roomSeed = name => hash32(strHash(name || 'Brisbane'), DOMAIN.room, WORLD_SALT);
/** base so that world tick = room tick + base: the ticks since WORLD_EPOCH_MS now, less the room's own count (u32) */
export function worldBase(nowMs, roomTick) { return (Math.floor((nowMs - WORLD_EPOCH_MS) * 3 / 100) - (roomTick | 0)) >>> 0; }
/** a device's rank of an entity: a device draws it beyond NEAR_RING when rank < its fraction (a phone sees a subset of exactly the same things) */
export const rankOf = (seed, domain, id) => hash01(seed, DOMAIN.rank, domain, id);
/** drawn on a device with this fraction at distance d? */
export const shows = (seed, domain, id, d, fraction) => d < NEAR_RING || rankOf(seed, domain, id) < fraction;

// ---------------------------------------------------------------- cells and areas
const gridOf = (v, size) => { const k = Math.floor(v / size) + GRID_HALF; return k < 0 ? 0 : k >= GRID ? GRID - 1 : k; };
/** the 64 m cell (x, z) is in -> u16 */
export const cellOf = (x, z) => gridOf(z, CELL) * GRID + gridOf(x, CELL);
/** the 128 m area (x, z) is in -> u16 (2 x 2 cells) */
export const areaOf = (x, z) => gridOf(z, AREA) * GRID + gridOf(x, AREA);
/** a cell's / an area's centre (into out: { x, z }) */
export function cellCentre(c, out = { x: 0, z: 0 }) { out.x = ((c % GRID) - GRID_HALF + 0.5) * CELL; out.z = (Math.floor(c / GRID) - GRID_HALF + 0.5) * CELL; return out; }
export function areaCentre(a, out = { x: 0, z: 0 }) { out.x = ((a % GRID) - GRID_HALF + 0.5) * AREA; out.z = (Math.floor(a / GRID) - GRID_HALF + 0.5) * AREA; return out; }
/** the area a cell belongs to */
export function areaOfCell(c) { const cx = c % GRID, cz = Math.floor(c / GRID); return (((cz - GRID_HALF) >> 1) + GRID_HALF) * GRID + (((cx - GRID_HALF) >> 1) + GRID_HALF); }
/** fn(cell) for every cell whose square comes within r m of (x, z) (no allocation) */
export function forCellsNear(x, z, r, fn) {
  const x0 = gridOf(x - r, CELL), x1 = gridOf(x + r, CELL), z0 = gridOf(z - r, CELL), z1 = gridOf(z + r, CELL);
  for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) fn(cz * GRID + cx);
}
/** fn(area, cx, cz, d) for every area whose centre is within r m of (x, z) (no allocation) */
export function forAreasNear(x, z, r, fn) {
  const x0 = gridOf(x - r, AREA), x1 = gridOf(x + r, AREA), z0 = gridOf(z - r, AREA), z1 = gridOf(z + r, AREA), r2 = r * r;
  for (let az = z0; az <= z1; az++) for (let ax = x0; ax <= x1; ax++) {
    const cx = (ax - GRID_HALF + 0.5) * AREA, cz = (az - GRID_HALF + 0.5) * AREA, dx = cx - x, dz = cz - z, d2 = dx * dx + dz * dz;
    if (d2 <= r2) fn(az * GRID + ax, cx, cz, Math.sqrt(d2));
  }
}

/** a fingerprint of the data a schedule walks (typed arrays, numbers or strings) -> u32: two devices (or the room) that built
 *  a graph differently show it here (shared.fp; the twin tests compare them) */
export function fingerprint(...parts) {
  let h = 0x811c9dc5;
  const byte = b => { h ^= b & 255; h = Math.imul(h, 0x01000193); };
  for (const p of parts) {
    if (p == null) { byte(0); continue; }
    if (ArrayBuffer.isView(p)) {
      const u = new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
      byte(u.length); byte(u.length >>> 8); byte(u.length >>> 16); byte(u.length >>> 24);
      for (let i = 0; i < u.length; i++) byte(u[i]);
    } else if (typeof p === 'number') { const v = p | 0; byte(v); byte(v >>> 8); byte(v >>> 16); byte(v >>> 24); }
    else { const s = String(p); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); byte(c); byte(c >>> 8); } byte(0); }
  }
  return h >>> 0;
}
