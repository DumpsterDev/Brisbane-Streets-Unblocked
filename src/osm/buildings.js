// Real Brisbane buildings from OpenStreetMap footprints (data/brisbane.json buildings[]). Owner: buildings.
// Contract: data/CONTRACT.md.  Look: data/REFERENCE.md (sandstone + red-brick heritage, cream render,
// 1970s white precast, blue/dark glass towers, near-continuous cantilever awnings on retail streets).
//
//   buildBuildings(W, scene, M, B, col, opts?) -> { count, backdrop, stats }
//
// - Walls: one quad per footprint edge, world-continuous facade UVs (u = running perimeter / TILE_W,
//   v = y / TILE_H, whole-bay/floor offsets per building; floor lines at 0.9 + 3.6k m so the first
//   upper floor starts at the shopfront top) so windows line up round corners.
// - UV conventions per key: f_* facades in TILE units; shop = 16 m x 4.5 m band (v 0..1); signs = atlas
//   rects; contact v = 1 at the wall; every other key is emitted in metres and divided by
//   M[key].userData.tileM at flush when the material has one (kit.js photo PBR sets).
// - Facade choice is deterministic by OSM id (outline id for parts, so a tower and its podium match).
// - Heritage (sandstone / red brick): plinth, string course, projecting cornice, parapet with coping.
// - Street frontage (play area, ground floor): edges whose outside (W.surfaceAt 1.5 m / 3 m out) is
//   footpath / road / plaza / mall get a recessed shopfront band, cantilevered awnings (mitred round
//   corners, fascia signs from the M.signs atlas, blade signs) or posted verandahs on heritage shops,
//   glass entry canopies on towers, and a contact-shadow strip on the footpath.
// - Roofs: flat cap + parapet + plant boxes; hip roofs on houses and small churches; tower crowns.
// - Parts: hasParts outlines render their parts; if every part floats, the outline is drawn up to the lowest
//   part, and if none of its parts were found the outline is drawn itself. Parts inside an outline without
//   hasParts only render the bit that pokes above it. Floating parts get a soffit. Party walls (another
//   building right against the edge) are blank.
// - The Nepal Peace Pagoda footprints (decor.hideBuildings ids, + opts.hide) are not drawn, only collided.
// - Play-area geometry goes to the Batcher B pre-merged per material in 800 m chunks (sparse keys such as
//   signs / plant / glass in 2000 m chunks) to keep draw calls low; backdrop (play:false) geometry is merged
//   into 4000 m chunks and added to `scene` directly (no shadow casting).
// - Colliders: col.addPoly(outer, h) for drawn play-area outlines and for the ground-reaching parts of an outline
//   that is drawn as its parts (its footprint often takes in a forecourt, a colonnade or a laneway through the
//   block that no part comes down to: a collider there was an invisible wall); canopies (building=roof/carport)
//   only collide at their posts.
import * as THREE from '../../vendor/three/three.module.js';
import { TILE_W, TILE_H, SHOP_ROWS, SHOP_ROWS_LEGACY, signUV, soffitTex, shopBay } from '../textures.js';
import { pointInRing, interiorPoint, CITY_PASS } from './data.js';
import { LOOK_ATTRS, LOOK_FLOATS, defaultLook, completeLook, packLook } from './looks.js';
import { CROWNS, EXTRAS } from './crowns/index.js';

const CHUNK = 800, SPARSE_CHUNK = 2000, BACK_CHUNK = 4000;
const SHOP_TOP = 4.5;          // shopfront band top (m, absolute)
const SHOP_INSET = 0.3;        // shopfronts sit behind the facade line
const AW_Y = 3.9;              // awning soffit height
const WALL_BASE = -0.5;        // ground-floor walls start below the footpath (no gaps on slopes/kerbs)
const CONTACT_Y = 0.145, CONTACT_W = 2.4;
const V_OFF = -0.9 / TILE_H;   // facade floor lines start at the shopfront top (0.9 + 3.6k m)

// surface codes (data.js CODES)
const FRONT = codeSet([2, 3, 4, 8, 11, 12]);        // 3 m out: footpath / road / plaza / busway / path / mall
const NOT_NEAR = codeSet([0, 1, 5, 6, 9, 10, 13]); // 1.5 m out: void, water, grass, building, sand, lagoon, garden -> no shopfront
const LANE_HW = new Set(['service', 'living_street', 'residential', 'unclassified']);
const LANE_KEEP = new Set(['North Burnett Lane']);   // paved shop lanes: footpaths and shopfronts (tools/build_world.py LANE_KEEP)   // laneways (tools/build_world.py widens them wall to wall)
const AW_BLOCK = codeSet([0, 1, 2, 6, 7, 8, 10]);  // awning must stay clear of road / busway / buildings / water
const LOW_GROUND = codeSet([3, 4, 5, 9, 11, 12, 13]); // surfaces at footpath level (contact shadows)
// Streets whose frontages carry near-continuous awnings: the whole CBD grid (Brisbane's City Plan asks for them) and the
// South Bank / South Brisbane shopping streets. Street check 2026-10-02: four reviewers in a row found the CBD's
// footpaths bare where every real frontage, towers included, has an awning.
const AWNING_STREETS = new Set(['Adelaide Street', 'Albert Street', 'George Street', 'Elizabeth Street', 'Edward Street', 'Queen Street',
  'Ann Street', 'Charlotte Street', 'Mary Street', 'Margaret Street', 'Alice Street', 'Creek Street', 'Eagle Street', 'Wharf Street',
  'Turbot Street', 'William Street', 'Little Stanley Street', 'Grey Street', 'Melbourne Street', 'Boundary Street']);
const _awHit = {};
// Streets where ground floors are mostly shops. On the north side, off these streets (Spring Hill, Petrie Terrace, North
// Quay, the side streets and service roads) the ground floor is offices, flats, car-park entries, lobbies and houses, and
// only about one wall in four keeps a shop or cafe front (street check, Area 3: every reviewer found shop windows on
// car parks, roller doors, hedged houses and hotel podiums). South of the river the same (Browning, Christie and
// Colchester St: flats, car parks and cottages, no shops), with its own shopping streets.
const SHOP_STREETS = new Set([...AWNING_STREETS, 'Queen Street Mall', 'Brunswick Street', 'Wickham Street', 'Albert Lane', 'Elizabeth Arcade',
  'Stanley Street Plaza', 'Fish Lane', 'Hope Street', 'Little Stanley Street', 'Grey Street', 'Melbourne Street', 'Boundary Street']);   // (Vulture St and Stanley St: mostly not shops)
function codeSet(a) { const s = new Uint8Array(32); for (const c of a) s[c] = 1; return s; }

// fallbacks if the materials owner renames/removes a key
const FALLBACK = { plant: 'roof', awningTop: 'darkGrey', awning: 'white', whiteStone: 'white', sandstoneDark: 'sandstone', steel: 'darkGrey',
  darkGrey: 'black', brickRed: 'roof', glass: 'white', contact: null, signs: null, shop: 'f_concrete', concrete: 'white' };

const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'bungalow', 'cabin', 'hut', 'static_caravan', 'terrace']);
const SHED = new Set(['garage', 'garages', 'shed', 'hut', 'service', 'utility', 'toilets', 'kiosk', 'industrial', 'warehouse', 'boathouse', 'elevator', 'lift']);
const CANOPY = new Set(['roof', 'carport']);
const NR_POST = {};                       // (scratch for the canopy posts' nearestRoad)
const CIVIC = new Set(['church', 'chapel', 'cathedral', 'parliament', 'museum', 'train_station', 'temple', 'shrine']);   // auto heritage (h <= 30)
const PUBLIC = new Set(['government', 'public', 'civic']);   // no shopfronts, but modern unless named
const NO_SHOP = new Set([...HOUSE, ...SHED, ...CANOPY, ...CIVIC, ...PUBLIC, 'school', 'university', 'college', 'kindergarten', 'hospital', 'stadium', 'ship',
  'windmill', 'stage', 'bridge', 'transportation', 'parking', 'grandstand', 'sports_hall', 'Telephone_Exchange']);
const RESID = new Set(['apartments', 'residential', 'hotel', 'dormitory', 'house', 'terrace']);
const RETAIL = new Set(['retail', 'commercial', 'yes', 'mixed', 'shop', 'supermarket', 'podium']);
const EDU = new Set(['university', 'school', 'college', 'hospital', 'kindergarten']);

// OSM footprints that another module replaces with a landmark model: decor.js builds the Nepal Peace Pagoda
// (and returns these ids as decor.hideBuildings). They are not drawn here but keep their collider.
// More ids can be passed as opts.hide; opts.skipDraw (RegExp on the name) replaces SKIP_DRAW.
const SKIP_DRAW = /nepal(ese)? (peace )?pagoda/i;
const HIDE_IDS = [23731495, 1460165987, 1460165999, 1384456307, 1552255309,   // (+ the Old Windmill and the Maritime Museum lighthouse: landmarks.js draws them)
  565765970, 565816564];   // (the Convention Centre over the rail - its hall, the podium under it and its main block: drawn as data/extra_buildings.json's pieces round the covered way - tools/rail/bcec_covered.py)
// small OSM 'building=yes' boxes that are really beach huts: the Streets Beach lifeguard tower on its pier in the lagoon
// (drawn as a white hut with a red hip roof instead of a two-storey brick house standing in the water)
const HUTS = new Set([1372567845]);
const CIVIC_NAME = /treasury|general post office|\bgpo\b|customs house|parliament|cathedral|commissariat|windmill|government house|school of arts|masonic|museum|station|church|tabernacle|chapel|synagogue|club\b|shrine|naval offices|port office$|the deanery|court/i;
const BRUTAL = /queensland performing arts|queensland museum|queensland art gallery|gallery of modern art|state library|glasshouse theatre|convention and exhibition|\bcultural centre|^the edge$/i;   // (\b: not the Multicultural Centre)
// The Cultural Centre's off-white board-marked concrete: deep horizontal bands over recessed dark glazing (QPAC, QAG, the
// Museum: data/reference 15_cultural_forecourt_*). They were blank concrete boxes. A curated look (data/looks) wins.
// One recessed glazing slot per 7.2 m terrace level, tucked under the projecting slab band (emitBuilding's brutal bands):
// 3.6 m ribbons read as an office block
const BRUTAL_LOOK = { type: 'ribbon', bay: 3.0, floor: 7.2, sill: 0.62, frame: '#bdb9b0', glass: '#23272b', accent: '#b3afa6', refl: 0.35, lit: 0.25 };
const HERITAGE_SAND = /treasury|general post office|\bgpo\b|customs house|parliament house|cathedral of saint stephen|saint johns cathedral|st john'?s cathedral|commissariat|old windmill|old government house|school of arts|masonic|port office|naval offices|smellie|stock exchange|anzac square arcade|queen adelaide|rowes building|shrine of remembrance|museum of brisbane|old museum|land administration|lands administration|the deanery/i;
const HERITAGE_BRICK = /central station|roma street heritage|south brisbane station|church|tabernacle|chapel|synagogue|mansions|terrace row|harris terrace|webber house|the edwardian|chambers|queensland club|irish club|spring hill hotel|sportsman hotel|alliance hotel|plough inn|port office hotel|grand central hotel|royal albert hotel|ship inn|pub\b/i;

let LOOKS = {};                  // curated per-building looks (data/looks via looks.js loadLooks), set by buildBuildings
// Phase 6A (src/osm/shops.js planShops): the real shops from OpenStreetMap. A frontage edge a shop stands on keeps its
// shopfront (even on a laneway or a quiet street), the 4 m bay at the shop shows its kind of interior (textures.js
// baysOf), the generic fascia sign there is left off (shops.js hangs the shop's own name), and the shop gets a record
// of its wall (point, normal, awning depth) for its sign and street dressing. opts.shops; null = off.
let SHOPS = null;
const lum = h => { const c = new THREE.Color(h || '#888888'); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };

// ------------------------------------------------------------------ deterministic RNG
function hashId(id) {
  let h = (Number(id) % 4294967296) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function choose(R, table) { // table: [[value, weight], ...]
  let s = 0; for (const t of table) s += t[1];
  let x = R() * s;
  for (const t of table) { x -= t[1]; if (x < 0) return t[0]; }
  return table[table.length - 1][0];
}

// ------------------------------------------------------------------ geometry accumulators
class Acc {
  // look: the f_look accumulator carries each building's facade parameters on its vertices (looks.js packLook);
  // set A.look before emitting a building's walls into it.
  constructor(withLook = false) {
    this.n = 0; this.cap = 1024; this.P = new Float32Array(3072); this.N = new Float32Array(3072); this.U = new Float32Array(2048);
    this.L = withLook ? new Float32Array(1024 * LOOK_FLOATS) : null; this.look = null;
  }
  _grow() {
    const c = this.cap * 2;
    const P = new Float32Array(c * 3), N = new Float32Array(c * 3), U = new Float32Array(c * 2);
    P.set(this.P); N.set(this.N); U.set(this.U);
    this.P = P; this.N = N; this.U = U; this.cap = c;
    if (this.L) { const L = new Float32Array(c * LOOK_FLOATS); L.set(this.L); this.L = L; }
  }
  v(x, y, z, nx, ny, nz, u, v) {
    if (this.n >= this.cap) this._grow();
    const i = this.n++, i3 = i * 3, i2 = i * 2;
    this.P[i3] = x; this.P[i3 + 1] = y; this.P[i3 + 2] = z;
    this.N[i3] = nx; this.N[i3 + 1] = ny; this.N[i3 + 2] = nz;
    this.U[i2] = u; this.U[i2 + 1] = v;
    if (this.L) this.L.set(this.look || NO_LOOK, i * LOOK_FLOATS);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.P.slice(0, this.n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.N.slice(0, this.n * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.U.slice(0, this.n * 2), 2));
    if (this.L) {                                   // 5 x vec4 look attributes, de-interleaved
      const n = this.n;
      for (let a = 0; a < LOOK_ATTRS.length; a++) {
        const arr = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) arr[i * 4 + k] = this.L[i * LOOK_FLOATS + a * 4 + k];
        g.setAttribute(LOOK_ATTRS[a], new THREE.BufferAttribute(arr, 4));
      }
    }
    return g;
  }
}
const NO_LOOK = new Float32Array(LOOK_FLOATS);
// (the baked city - src/stream/hook.js DropBatcher, B.drop: the walls and roofs are in the bake, so only how many vertices
//  each batch has is kept - the same batches go to the Batcher, counted; 2026-10-18, the phones' loading garbage)
class DropAcc {
  constructor() { this.n = 0; this.look = null; this.drop = true; }
  v() { this.n++; }
  geometry() { return new THREE.BufferGeometry(); }
}
class Sink { // (material key, chunk) -> Acc. Dense keys use `chunk`, sparse keys the coarser `sparse` grid.
  constructor(chunk, sparse = chunk, dense = null, drop = false) { this.chunk = chunk; this.sparse = sparse; this.dense = dense; this.map = new Map(); this.ck = ''; this.cs = ''; this.drop = drop; }
  at(x, z) {
    this.ck = '|' + Math.floor(x / this.chunk) + ',' + Math.floor(z / this.chunk);
    this.cs = '|' + Math.floor(x / this.sparse) + ',' + Math.floor(z / this.sparse);
  }
  a(key) {
    const k = key + (!this.dense || this.dense.has(key) || key.startsWith('f_') ? this.ck : this.cs);
    let A = this.map.get(k);
    if (!A) this.map.set(k, A = this.drop ? new DropAcc() : new Acc(key === 'f_look'));
    return A;
  }
}
// keys with lots of geometry in every street block; everything else is merged on the coarse grid
const DENSE = new Set(['roof', 'whiteStone', 'awningTop', 'white', 'awning', 'contact', 'shop', 'steel']);

// quad a(bottom-left) b(bottom-right) c(top-right) d(top-left) as seen from the normal side
function quad(A, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz, u0, v0, u1, v1) {
  A.v(ax, ay, az, nx, ny, nz, u0, v0); A.v(bx, by, bz, nx, ny, nz, u1, v0); A.v(cx, cy, cz, nx, ny, nz, u1, v1);
  A.v(ax, ay, az, nx, ny, nz, u0, v0); A.v(cx, cy, cz, nx, ny, nz, u1, v1); A.v(dx, dy, dz, nx, ny, nz, u0, v1);
}
// vertical wall on segment a->b; faces left of a->b (= outward for clockwise rings in x/z)
function wall(A, ax, az, bx, bz, y0, y1, u0, u1, v0, v1) {
  const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
  if (l < 1e-4 || y1 - y0 < 1e-4) return;
  quad(A, ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az, -dz / l, 0, dx / l, u0, v0, u1, v1);
}
// horizontal triangle facing up (s=1) or down (s=-1); planar UVs (world metres / us)
function htri(A, x0, z0, x1, z1, x2, z2, y, s, us) {
  const c = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
  if (Math.abs(c) < 1e-7) return;
  if ((c > 0) !== (s > 0)) { const tx = x1, tz = z1; x1 = x2; z1 = z2; x2 = tx; z2 = tz; }
  A.v(x0, y, z0, 0, s, 0, x0 / us, -z0 / us); A.v(x1, y, z1, 0, s, 0, x1 / us, -z1 / us); A.v(x2, y, z2, 0, s, 0, x2 / us, -z2 / us);
}
function hquad(A, x0, z0, x1, z1, x2, z2, x3, z3, y, s, us = 4) {
  htri(A, x0, z0, x1, z1, x2, z2, y, s, us); htri(A, x0, z0, x2, z2, x3, z3, y, s, us);
}
// sloped triangle, normal from the winding (flipped to face upwards)
function stri(A, ax, ay, az, bx, by, bz, cx, cy, cz, us) {
  let ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-7) return;
  if (ny < 0) { const t = [bx, by, bz]; bx = cx; by = cy; bz = cz; cx = t[0]; cy = t[1]; cz = t[2]; nx = -nx; ny = -ny; nz = -nz; }
  nx /= l; ny /= l; nz /= l;
  // UV: project on the dominant plane
  const uvp = (x, y, z) => Math.abs(ny) > 0.5 ? [x / us, -z / us] : [(Math.abs(nx) > Math.abs(nz) ? z : x) / us, y / us];
  const a = uvp(ax, ay, az), b = uvp(bx, by, bz), c = uvp(cx, cy, cz);
  A.v(ax, ay, az, nx, ny, nz, a[0], a[1]); A.v(bx, by, bz, nx, ny, nz, b[0], b[1]); A.v(cx, cy, cz, nx, ny, nz, c[0], c[1]);
}
// axis-free box: centre (x,z), half extents along unit dir (dx,dz) and its normal, y0..y1. Sides + top (+ bottom).
function obox(A, x, z, dx, dz, hl, hw, y0, y1, us = 4, bottom = false) {
  const nx = -dz, nz = dx;
  const c = [[x - dx * hl - nx * hw, z - dz * hl - nz * hw], [x + dx * hl - nx * hw, z + dz * hl - nz * hw],
    [x + dx * hl + nx * hw, z + dz * hl + nz * hw], [x - dx * hl + nx * hw, z - dz * hl + nz * hw]];
  // make clockwise so wall() faces out
  let ar = 0; for (let i = 0, j = 3; i < 4; j = i++) ar += c[j][0] * c[i][1] - c[i][0] * c[j][1];
  if (ar > 0) c.reverse();
  let u = 0;
  for (let i = 0; i < 4; i++) {
    const p = c[i], q = c[(i + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    wall(A, p[0], p[1], q[0], q[1], y0, y1, u / us, (u + l) / us, y0 / us, y1 / us); u += l;
  }
  hquad(A, c[0][0], c[0][1], c[1][0], c[1][1], c[2][0], c[2][1], c[3][0], c[3][1], y1, 1, us);
  if (bottom) hquad(A, c[0][0], c[0][1], c[1][0], c[1][1], c[2][0], c[2][1], c[3][0], c[3][1], y0, -1, us);
}
// flat cap over [outer, ...holes] (any winding) via earcut
const _v2 = [];
function cap(A, rings, y, s, us = 6) {
  const toV = r => r.map(p => new THREE.Vector2(p[0], p[1]));
  const contour = toV(rings[0]), holes = rings.slice(1).map(toV);
  let faces;
  try { faces = THREE.ShapeUtils.triangulateShape(contour, holes); } catch (e) { return 0; }
  _v2.length = 0;
  for (const p of contour) _v2.push(p);
  for (const h of holes) for (const p of h) _v2.push(p);
  for (const f of faces) {
    const a = _v2[f[0]], b = _v2[f[1]], c = _v2[f[2]];
    if (a && b && c) htri(A, a.x, a.y, b.x, b.y, c.x, c.y, y, s, us);
  }
  return faces.length;
}

// ------------------------------------------------------------------ rings
function signedArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}
// drop duplicates, near-collinear points and spikes; orient clockwise (cw=true, negative area) or ccw
function cleanRing(src, cw) {
  let r = [];
  for (const p of src) {
    const x = +p[0], z = +p[1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const q = r[r.length - 1];
    if (q && Math.abs(q[0] - x) < 0.05 && Math.abs(q[1] - z) < 0.05) continue;
    r.push([x, z]);
  }
  while (r.length > 2 && Math.abs(r[0][0] - r[r.length - 1][0]) < 0.05 && Math.abs(r[0][1] - r[r.length - 1][1]) < 0.05) r.pop();
  for (let pass = 0; pass < 4 && r.length > 3; pass++) {
    const out = [];
    const n = r.length;
    let changed = false;
    for (let i = 0; i < n; i++) {
      const a = out.length ? out[out.length - 1] : r[(i + n - 1) % n], b = r[i], c = r[(i + 1) % n];
      const ux = b[0] - a[0], uz = b[1] - a[1], vx = c[0] - b[0], vz = c[1] - b[1];
      const lu = Math.hypot(ux, uz), lv = Math.hypot(vx, vz);
      if (lu < 0.25 || lv < 1e-6) { changed = true; continue; }        // tiny edge
      const sin = (ux * vz - uz * vx) / (lu * lv);
      if (Math.abs(sin) < 0.035 && n - (changed ? 1 : 0) > 3) { changed = true; continue; } // collinear or spike
      out.push(b);
    }
    r = out;
    if (!changed) break;
  }
  if (r.length < 3) return null;
  const a = signedArea(r);
  if (Math.abs(a) < 1) return null;
  if ((a < 0) !== cw) r.reverse();
  return r;
}
// per-ring edge data: vertices, edge normals (left of a->b = outward for cw rings), miters, perimeter
function ringInfo(r) {
  const n = r.length;
  const I = { n, x: new Float64Array(n), z: new Float64Array(n), len: new Float64Array(n), dx: new Float64Array(n), dz: new Float64Array(n),
    nx: new Float64Array(n), nz: new Float64Array(n), mx: new Float64Array(n), mz: new Float64Array(n), s: new Float64Array(n + 1) };
  for (let i = 0; i < n; i++) { I.x[i] = r[i][0]; I.z[i] = r[i][1]; }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = I.x[j] - I.x[i], dz = I.z[j] - I.z[i], l = Math.hypot(dx, dz) || 1e-6;
    I.len[i] = l; I.dx[i] = dx / l; I.dz[i] = dz / l; I.nx[i] = -dz / l; I.nz[i] = dx / l;
    I.s[i + 1] = I.s[i] + l;
  }
  for (let i = 0; i < n; i++) {        // miter at vertex i between edge i-1 and edge i
    const p = (i + n - 1) % n;
    let mx = I.nx[p] + I.nx[i], mz = I.nz[p] + I.nz[i];
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-3) { mx = I.nx[i]; mz = I.nz[i]; }
    else {
      mx /= ml; mz /= ml;
      const k = Math.min(2.5, 1 / Math.max(0.2, mx * I.nx[i] + mz * I.nz[i]));
      mx *= k; mz *= k;
    }
    I.mx[i] = mx; I.mz[i] = mz;
  }
  return I;
}
// maximal runs of equal non-zero values over the cyclic edge list
function findRuns(val, n) {
  const out = [];
  let same = true;
  for (let e = 1; e < n; e++) if (val[e] !== val[0]) { same = false; break; }
  if (same) { if (val[0]) out.push({ s: 0, c: n, closed: true, v: val[0] }); return out; }
  let st = 0;
  while (val[(st + n - 1) % n] === val[st]) st++;
  for (let k = 0; k < n;) {
    const e = (st + k) % n, v = val[e];
    let c = 1;
    while (k + c < n && val[(st + k + c) % n] === v) c++;
    if (v) out.push({ s: e, c, closed: false, v });
    k += c;
  }
  return out;
}
// offset end points of edge e (j-th edge of run) by distance d (+ out, - in); mitred inside the run
const _o = new Float64Array(4);
function offEdge(I, run, j, e, d) {
  const n = I.n, e1 = (e + 1) % n;
  const ms = run.closed || j > 0, me = run.closed || j < run.c - 1;
  _o[0] = I.x[e] + (ms ? I.mx[e] : I.nx[e]) * d; _o[1] = I.z[e] + (ms ? I.mz[e] : I.nz[e]) * d;
  _o[2] = I.x[e1] + (me ? I.mx[e1] : I.nx[e]) * d; _o[3] = I.z[e1] + (me ? I.mz[e1] : I.nz[e]) * d;
  return _o;
}
const ALL = { closed: true, c: 0 };
// The ground-floor outline for the collider: shopfront edges (fr[e]) pulled SHOP_INSET inside, mitred along a run of
// them, with the little return walls emitBuilding draws where a run ends (same geometry as offEdge).
function shopfrontRing(ring, fr) {
  const I = ringInfo(ring), n = I.n, out = [];
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n, x = I.x[i], z = I.z[i];
    if (fr[p] && fr[i]) out.push([x - I.mx[i] * SHOP_INSET, z - I.mz[i] * SHOP_INSET]);
    else if (fr[p]) out.push([x - I.nx[p] * SHOP_INSET, z - I.nz[p] * SHOP_INSET], [x, z]);
    else if (fr[i]) out.push([x, z], [x - I.nx[i] * SHOP_INSET, z - I.nz[i] * SHOP_INSET]);
    else out.push([x, z]);
  }
  return out;
}

// ------------------------------------------------------------------ style
// The CBD core: the river side of Turbot St (North Quay to Wharf St) and of Wharf St (Turbot St to the river). North of
// the river, outside it, lie Spring Hill, Petrie Terrace and Fortitude Valley.
const CBD_CORE = [[-330, 85], [456, -593], [720, -300], [1300, 500], [300, 1400], [-700, 600]];
// South of the river and on Kangaroo Point too (street check, south side: Dock St, Ernest St, Glenelg St: modern
// colleges, health buildings and flats read as red-brick heritage). Curated heritage keeps its look everywhere.
let SIDE_OF = null;                                           // (x, z) => side, set by buildBuildings
function outsideCore(b) {
  const ring = b.poly && b.poly[0]; if (!ring || !ring.length) return false;
  let x = 0, z = 0; for (const q of ring) { x += q[0]; z += q[1]; } x /= ring.length; z /= ring.length;
  const side = SIDE_OF ? SIDE_OF(x, z) : 1;
  if (side === 2 || side === 3) return true;
  return !pointInRing(CBD_CORE, x, z);
}
// (Phase 6A: wall rows 4-11 are the original 8 rows; a third of buildings take one of the 4 new rows 0-3 instead)
function pickShopRow(u, id) {
  if (SHOP_ROWS <= SHOP_ROWS_LEGACY) return Math.floor(u * SHOP_ROWS);
  const extra = SHOP_ROWS - SHOP_ROWS_LEGACY;
  return hashId(id) % 3 === 0 ? Math.floor(u * extra) : extra + Math.floor(u * SHOP_ROWS_LEGACY);
}
function styleFor(rec) {
  const b = rec.b, P = rec.parent ? rec.parent.b : null;
  const R = rng(hashId(P ? P.id : b.id) ^ 0x5bd1e995);
  const R2 = rng(hashId(b.id) ^ 0x1b873593);        // per-part variation
  const name = ((b.name || '') + ' ' + (P && P.name || '')).trim();
  let kind = b.kind || 'yes';
  if (b.part && P && (kind === 'yes' || kind === 'tower' || kind === 'podium' || kind === 'base')) kind = P.kind || kind;
  const mat = String(b.mat || (P && P.mat) || '').toLowerCase();
  const h = rec.h;                                  // own height (a podium part of a tower gets a podium facade)
  const st = { fac: 'f_concrete', pod: null, podTop: 0, heritage: null, civic: false, brutal: false, shop: 'none', awning: false, awP: 0,
    posts: null, signP: 0.7, roof: 'flat', roofKey: 'roof', parapet: 0.9, crown: -1, fins: null, balconies: false,
    uo: Math.floor(R2() * 4) * 0.25, vo: V_OFF + Math.floor(R2() * 4) * 0.25, shopUo: Math.floor(R2() * 4) * 0.25, plant: true,
    shopRow: pickShopRow(R2(), b.id) };   // shopfront atlas row (textures.js SHOP_ROWS): neighbours show different shops

  if (CANOPY.has(b.kind)) { st.roof = 'canopy'; st.fac = 'awningTop'; st.parapet = 0; st.plant = false; return st; }
  if (kind === 'ship') { st.fac = 'steel'; st.parapet = 0; st.plant = false; return st; }             // museum ships in dry dock
  if (HUTS.has(b.id)) { st.fac = 'white'; st.roof = 'hip'; st.roofKey = 'red'; st.parapet = 0; st.plant = false; return st; }
  if (/abutment/i.test(name)) { st.fac = 'sandstoneDark'; st.parapet = 0; st.plant = false; return st; }   // rock-faced stone, no windows
  // a curated look (data/looks: the heritage landmarks' classical facades, domes, spires) wins over the name guess
  const cur = LOOKS[b.id] || (P && LOOKS[P.id]) || null;
  if (BRUTAL.test(name)) {
    st.brutal = true; st.fac = 'concrete'; st.parapet = 0; st.plant = true; st.shop = 'lobby'; st.lobby = 'f_glassDark';
    if (h >= 7 && !/platform/i.test(name)) { st.look = completeLook(cur || BRUTAL_LOOK, BRUTAL_LOOK); st.fac = 'f_look'; }   // (bus platforms: plain)
    return st;
  }
  const isHouse = HOUSE.has(kind) && h <= 12;
  const namedSand = HERITAGE_SAND.test(name), namedBrick = !namedSand && HERITAGE_BRICK.test(name) && h <= 34;
  const matSand = /sandstone|stone|#c3bb8d|beige|#938c72|#a38566/.test(mat), matBrick = /brick|maroon|#954f4f|#a0522d/.test(mat);
  const civicKind = CIVIC.has(kind) || /cathedral|chapel|church|temple|synagogue/.test(kind);
  if (!cur && (namedSand || namedBrick || matSand || matBrick || (civicKind && h <= 30 && !isHouse))) {
    st.heritage = namedSand || matSand ? 'sandstone' : namedBrick || matBrick ? 'brick' : R() < 0.55 ? 'sandstone' : 'brick';
    st.fac = st.heritage === 'sandstone' ? 'f_sandstone' : 'f_brick';
    st.civic = civicKind || CIVIC_NAME.test(name);    // civic heritage: no shopfronts, sandstone base course
    st.shop = st.civic ? 'none' : 'shop';
    st.awning = !st.civic && R() < 0.75; st.awP = 1;
    if (st.awning && R() < 0.5) { st.posts = choose(R, [['white', 3], ['awningTop', 1.5]]); st.signP = 0.35; }
    st.parapet = 0; st.plant = false;
    if ((civicKind && /church|chapel|cathedral/.test(kind)) || /church|chapel|tabernacle/i.test(name)) st.roof = 'hip';
    return st;
  }
  if (isHouse) {
    st.fac = choose(R, [['f_apartment', 45], ['f_podium', 35], ['f_brick', 20]]);
    st.roof = 'hip'; st.roofKey = choose(R, [['steel', 45], ['brickRed', 30], ['awningTop', 25]]);
    st.parapet = 0; st.plant = false; return st;
  }
  if (SHED.has(kind) && h <= 10) {
    st.fac = choose(R, [['f_concrete', 1], ['f_podium', 1]]); st.roofKey = 'steel'; st.parapet = 0.3; st.plant = false; return st;
  }
  const resid = RESID.has(kind), edu = EDU.has(kind);
  if (h > 60) {
    st.fac = resid ? choose(R, [['f_apartment', 40], ['f_glassBlue', 20], ['f_glassSilver', 15], ['f_glassDark', 12], ['f_glassGreen', 8], ['f_concrete', 5]])
      : choose(R, [['f_glassBlue', 30], ['f_glassDark', 22], ['f_glassSilver', 18], ['f_glassGreen', 12], [h < 130 ? 'f_concrete' : 'f_glassBlue', 26], [h < 130 ? 'f_podium' : 'f_glassSilver', 6]]);
  } else if (h > 22) {
    st.fac = kind === 'parking' ? 'f_concrete'
      : resid ? choose(R, [['f_apartment', 55], ['f_concrete', 20], ['f_podium', 10], ['f_glassSilver', 8], ['f_glassBlue', 7]])
      : edu ? choose(R, [['f_concrete', 45], ['f_brick', 30], ['f_podium', 15], ['f_glassSilver', 10]])
      : choose(R, [['f_concrete', 30], ['f_podium', 12], ['f_glassBlue', 18], ['f_glassDark', 14], ['f_glassSilver', 12], ['f_glassGreen', 8], ['f_brick', 6]]);
  } else {
    st.fac = resid ? choose(R, [['f_apartment', 35], ['f_podium', 25], ['f_brick', 20], ['f_concrete', 20]])
      : edu ? choose(R, [['f_concrete', 40], ['f_brick', 35], ['f_podium', 25]])
      : choose(R, [['f_podium', 30], ['f_brick', 18], ['f_sandstone', 12], ['f_concrete', 22], ['f_apartment', 10], ['f_glassSilver', 4], ['f_glassBlue', 4]]);
    // a guessed heritage front only in the CBD core and south of the river: in Spring Hill, Petrie Terrace and the Valley
    // it stamped one arched sandstone or brick look on 1970s offices, Art Deco blocks and flats (street check, North St,
    // Boundary St); there the building keeps a modern look
    if ((st.fac === 'f_sandstone' || st.fac === 'f_brick') && h <= 18 && !outsideCore(b)) st.heritage = st.fac === 'f_sandstone' ? 'sandstone' : 'brick';
  }
  if (/glass/.test(mat)) st.fac = st.fac.startsWith('f_glass') ? st.fac : 'f_glassBlue';
  else if (/metal|silver/.test(mat)) st.fac = 'f_glassSilver';
  else if (/concrete|grey|gray/.test(mat)) st.fac = 'f_concrete';
  if (st.heritage && st.fac !== 'f_sandstone' && st.fac !== 'f_brick') st.heritage = null;
  // ---- per-building look (looks.js): curated for this part or its outline (data/looks, `cur` above), else a Brisbane default
  if (!st.heritage || (cur && !cur.heritage)) {
    const dl = defaultLook({ kind, h, resid, edu, parking: kind === 'parking', R });
    if (/glass/.test(mat) && !/curtain|fins|vstrip/.test(dl.type)) Object.assign(dl, { type: 'curtain', bay: 1.5, sill: 0.28, glass: '#7d97a8', frame: '#c3cbd1', accent: '#667d8e' });
    st.look = cur ? completeLook(cur, dl) : dl;
    st.fac = 'f_look'; st.heritage = null;
  }
  const lookT = st.look ? st.look.type : '';
  const glass = st.look ? /curtain|fins|vstrip/.test(lookT) : st.fac.startsWith('f_glass');
  st.parapet = st.look && st.look.parapet != null ? st.look.parapet : glass && h > 40 ? 1.8 : h > 22 ? 1.1 : 0.8;
  if (st.look && st.look.podium) {                    // curated podium (its own look up to podTop)
    st.pod = 'f_look'; st.podLook = completeLook(st.look.podium, defaultLook({ kind, h: 20, resid, edu, R }));
    st.podTop = st.look.podTop || SHOP_TOP + 3.6 * 2;
  } else if (h > 40 && R() < 0.55 && !(cur && cur.podium === false)) {
    if (st.look) {
      st.pod = 'f_look';
      st.podLook = defaultLook({ kind: 'podium', h: 20, resid: false, edu: false, R });
      if (R() < 0.35) Object.assign(st.podLook, { type: 'curtain', bay: 2, sill: 0.1, glass: '#46586a', frame: '#3b434b', accent: '#2c343c', lit: 0.3 });   // dark glass, not black
    } else st.pod = choose(R, [['f_podium', 3], ['f_concrete', 3], ['f_glassDark', 2], ['f_sandstone', 1]].filter(t => t[0] !== st.fac));
    st.podTop = SHOP_TOP + 3.6 * (1 + Math.floor(R() * 3));
  }
  // shopfront / awnings
  if (!NO_SHOP.has(kind) || (kind === 'parking' && R() < 0.3)) {
    st.shop = h > 60 && !resid ? 'tower' : 'shop';
    st.awP = RETAIL.has(kind) || kind === 'hotel' ? (h <= 30 ? 0.92 : 0.7) : kind === 'office' ? 0.45 : resid ? 0.5 : 0.6;
    if (h > 60) st.awP *= 0.5;
    st.awning = R() < st.awP;
    if (st.heritage && st.awning && R() < 0.45) { st.posts = choose(R, [['white', 3], ['awningTop', 1.5]]); st.signP = 0.35; }
  }
  if (cur && cur.shop !== undefined && lookT !== 'classical') {   // curated: no shops (hedged setbacks, lobbies) or a kind
    st.shop = cur.shop; if (st.shop === 'none') st.awning = false;
    if (st.shop === 'lobby' && !st.lobby) { st.lobby = 'f_glassDark'; st.awning = false; }   // a hotel / station lobby: dark glass, no shop atlas
  }
  if (lookT === 'classical') {                         // heritage landmarks: their own ground floor (rusticated arches), no
    st.shop = st.look.shop || 'none'; st.awning = !!st.look.awning; st.pod = null; st.plant = false;   // shops or plant
  }
  if (h > 100) st.crown = Math.floor(R() * 4);
  if (st.look && st.look.crown != null) st.crown = st.look.crown;          // curated crown (-1 = none)
  if (st.look) {
    if (lookT === 'fins' && h > 30) st.fins = lum(st.look.frame) > 0.5 ? 'white' : 'steel';
    if (lookT === 'balcony' && h > 15 && h < 200 && st.look.slabs !== false) st.balconies = true;
  } else {
    if (glass && h > 45 && R() < 0.5) st.fins = st.fac === 'f_glassDark' ? 'white' : 'steel';
    if (st.fac === 'f_apartment' && h > 15 && h < 160 && R() < 0.7) st.balconies = true;
  }
  if (st.heritage) { st.parapet = 0; st.plant = false; }
  return st;
}

// ------------------------------------------------------------------ shopfront light on the footpath (stage 9)
// At night a lit shop throws its light out over the footpath (the reference: a warm patch in front of every open
// shop). One entry per lit 4 m atlas bay: where its glass is, which way is out, and its interior colour; main.js lays a
// soft additive patch there after dark. Shutters and vacant shops (textures.js shopBay light null) throw nothing.
let SPILL = [];
// Phase 6A (src/osm/fill.js): street-facing ground-floor walls left without a shopfront (laneways, quiet streets): where
// a mural or a planter can go. { x0, z0, x1, z1, nx, nz, lane, fac, heritage }
let BLANK = [];
function spill(ax, az, bx, bz, fx, fz, u0, u1, row, awn = 0) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 0.5 || !(u1 > u0)) return;
  let nx = -(bz - az) / len, nz = (bx - ax) / len;                 // a normal to the glass ...
  if (nx * (fx - ax) + nz * (fz - az) < 0) { nx = -nx; nz = -nz; } // ... pointing out, toward the facade line
  for (let k = Math.floor(u0 * 4); k < Math.ceil(u1 * 4); k++) {
    const a = Math.max(u0, k / 4), b = Math.min(u1, (k + 1) / 4);
    if (b - a < 0.02) continue;
    const s = shopBay(row, ((k % 4) + 4) % 4);
    if (!s?.light) continue;
    const t0 = (a - u0) / (u1 - u0), t1 = (b - u0) / (u1 - u0);
    SPILL.push({ x0: ax + (bx - ax) * t0, z0: az + (bz - az) * t0, x1: ax + (bx - ax) * t1, z1: az + (bz - az) * t1, nx, nz, color: s.light, kind: s.kind, aw: awn });
  }
}

function blankWall(I, e, lane, st) {
  if (st.hero) return;             // (no mural on a wall that's inside a detailed model)
  const n = I.n, e1 = (e + 1) % n;
  BLANK.push({ x0: I.x[e], z0: I.z[e], x1: I.x[e1], z1: I.z[e1], nx: I.nx[e], nz: I.nz[e], lane, fac: st.fac, look: st.look ? st.look.type : '', heritage: st.heritage || null });
}
// ------------------------------------------------------------------ shopfront glass
// textures.js shopfrontTex (v2) ships the lit interior as map.userData.emi and a roughness/metalness map as
// map.userData.rm. kit.js makes M.shop a Lambert with the map as both colour and glow, which lit the interior like a
// sunlit mural; swap it (once) for a Standard material: dark glass that reflects the sky, the interior shown by its own
// light. main.js keeps driving M.shop.emissiveIntensity (0.2 by day, 0.6 at night).
function upgradeShopMaterial(M) {
  const m = M && M.shop, u = m && m.map && m.map.userData;
  if (!m || m.isMeshStandardMaterial || !u || !u.emi || !u.rm) return;
  const s = new THREE.MeshStandardMaterial({
    map: m.map, emissiveMap: u.emi, emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0xffe0b0), emissiveIntensity: m.emissiveIntensity || 0.2,
    roughnessMap: u.rm, metalnessMap: u.rm, roughness: 1, metalness: 1, envMapIntensity: 0.8,
  });
  s.name = m.name || 'shop';
  // the glass shows a room behind it (interior mapping, SHOP_INTERIOR below), and is dark reflective glass, not a
  // painted wall: shadows of passers-by no longer print on the shop's picture
  s.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n#define SHOP_ROWS_F ' + SHOP_ROWS.toFixed(1))
      .replace('#include <emissivemap_fragment>', SHOP_INTERIOR);
  };
  s.customProgramCacheKey = () => 'shop-interior-v1';
  M.shop = s;
  m.dispose();
}
const SHOP_INTERIOR = `#ifdef USE_EMISSIVEMAP
  {
    // interior mapping (stage 9): each 4 m bay of the shopfront atlas (textures.js shopfrontTex: 4 bays x SHOP_ROWS
    // rows of 4.5 m) is a room behind its glass. The eye's ray enters at the glass and stops at the back wall, the floor,
    // the ceiling or a side wall; the back wall shows the bay's own picture (shelves, rails, counters), so the shop has
    // depth that shifts as you walk past, from one texture and no extra geometry.
    vec2 auv = vEmissiveMapUv;
    vec2 cell = floor(vec2(auv.x * 4.0, auv.y * SHOP_ROWS_F)), loc = fract(vec2(auv.x * 4.0, auv.y * SHOP_ROWS_F));
    const vec4 GLASS = vec4(0.0234, 0.0933, 0.9766, 0.7889);   // the glazing in a bay: x0, y0, x1, y1 (0..1)
    vec2 gq = (loc - GLASS.xy) / (GLASS.zw - GLASS.xy);
    vec2 cellSz = vec2(4.0, SHOP_ROWS_F);
    float lit = dot(texture2D(emissiveMap, (cell + vec2(0.5, mix(GLASS.y, GLASS.w, 0.55))) / cellSz).rgb, vec3(0.3333));
    if (gq.x > 0.0 && gq.x < 1.0 && gq.y > 0.0 && gq.y < 1.0 && lit > 0.03) {
      vec3 p = -vViewPosition, q0 = dFdx(p), q1 = dFdy(p);
      vec2 s0 = dFdx(auv), s1 = dFdy(auv);
      vec3 q1p = cross(q1, normal), q0p = cross(normal, q0);
      vec3 T = normalize(q1p * s0.x + q0p * s1.x), Bt = normalize(q1p * s0.y + q0p * s1.y);
      vec3 dir = normalize(p);
      vec3 r = vec3(dot(dir, T), dot(dir, Bt), max(-dot(dir, normal), 0.05));
      const float RW = 4.0, RH = 3.6, RD = 3.5;                  // the room: 4 m across, 3.6 m high, 3.5 m deep
      vec3 o = vec3(loc.x * 4.0, loc.y * 4.5, 0.0);
      float tb = RD / r.z;
      float ts = r.x > 0.0 ? (RW - o.x) / r.x : (r.x < 0.0 ? -o.x / r.x : 1e5);
      float tf = r.y < 0.0 ? -o.y / r.y : 1e5;
      float tc = r.y > 0.0 ? (RH - o.y) / r.y : 1e5;
      float t = min(min(tb, ts), min(tf, tc));
      vec3 h = o + r * t;
      float px = mix(GLASS.x, GLASS.z, clamp(h.x / RW, 0.0, 1.0)), depth = clamp(h.z / RD, 0.0, 1.0), shade = 1.0;
      vec2 pick;
      if (t == tb) pick = vec2(px, mix(mix(GLASS.y, GLASS.w, 0.30), GLASS.w - 0.008, clamp(h.y / RH, 0.0, 1.0)));
      else if (t == tf) { pick = vec2(px, mix(GLASS.y, GLASS.w, 0.12)); shade = 0.62 + 0.38 * (1.0 - depth); }
      else if (t == tc) { pick = vec2(px, GLASS.w - 0.012); vec2 g = abs(fract(vec2(h.x, h.z / 1.15)) - 0.5); shade = 0.75 + step(max(g.x, g.y), 0.07) * 7.0; }
      else {                                                     // a side wall: the back wall's stock carries round onto it
        float sx = r.x > 0.0 ? mix(GLASS.z - 0.02, GLASS.z - 0.30, depth) : mix(GLASS.x + 0.02, GLASS.x + 0.30, depth);
        pick = vec2(sx, mix(mix(GLASS.y, GLASS.w, 0.30), GLASS.w - 0.008, clamp(h.y / RH, 0.0, 1.0))); shade = 0.62 + 0.2 * (1.0 - depth);
      }
      vec3 ic = texture2D(emissiveMap, (cell + pick) / cellSz).rgb;
      ic = ic / (1.0 + 0.55 * max(ic.r, max(ic.g, ic.b))) * 1.4;  // (a soft cap: a white phone shop or pharmacy no longer
                                                                 //  blows out into a white blob at night; mid tones keep)
      totalEmissiveRadiance *= ic * shade * (1.0 - 0.2 * depth);
      diffuseColor.rgb *= 0.15;                                  // (glass has almost no diffuse: shadows don't paint on it)
    } else {
      totalEmissiveRadiance *= texture2D(emissiveMap, vEmissiveMapUv).rgb;
    }
  }
#endif`;
// Awning soffits: light panels with downlights (textures.js soffitTex) plus a steady glow for the light bounced up off
// the footpath; lit only by the dark ground half of the sky they rendered as a brown-grey band over every shopfront.
// Soffit UVs are emitted in metres and divided by userData.tileM at flush.
function upgradeSoffitMaterial(M) {
  if (typeof document === 'undefined') return;       // (headless tests: no canvas for the soffit texture)
  const m = M && M.awning;
  if (!CITY_PASS || !m || m.map || !m.emissive) return;
  const t = soffitTex();
  m.map = t; m.emissiveMap = t.userData.emi; m.emissive.setHex(0xfff4e6); m.emissiveIntensity = 0.55;
  m.userData.tileM = 2.4; m.needsUpdate = true;
}

/** buildBuildings' changes to the shared materials (the shopfront glass, the awning soffits): also made on the baked
 *  gameplay data's path, which doesn't run buildBuildings (src/osm/index.js) */
export function buildingMaterials(M) { upgradeShopMaterial(M); upgradeSoffitMaterial(M); }

// ------------------------------------------------------------------ main
export function buildBuildings(W, scene, M, B, col, opts = {}) {
  const T0 = now();
  const chunk = opts.chunk || CHUNK, sparseChunk = opts.sparseChunk || SPARSE_CHUNK, backChunk = opts.backChunk || BACK_CHUNK;
  LOOKS = opts.looks || {};
  SHOPS = opts.shops || null;
  SIDE_OF = typeof W.side === 'function' ? (x, z) => W.side(x, z) : null;
  buildingMaterials(M);
  SPILL = []; BLANK = [];
  const strayCells = clearStrayBuildingCells(W);      // (first: the canopy posts below see the road they stand in)
  const has = k => !!(M && M[k]);
  const keyMap = new Map();
  const K = k => { // resolve a material key (with fallbacks) once
    let r = keyMap.get(k);
    if (r !== undefined) return r;
    r = k; const seen = new Set();
    while (r && !has(r) && !seen.has(r)) {
      seen.add(r);
      r = FALLBACK[r] !== undefined ? FALLBACK[r] : r.startsWith('f_') && r !== 'f_concrete' ? 'f_concrete' : r === 'concrete' ? 'white' : 'concrete';
    }
    if (r && !has(r)) r = null;
    keyMap.set(k, r);
    return r;
  };
  const surf = typeof W.surfaceAt === 'function' ? (x, z) => W.surfaceAt(x, z) : () => 0;
  const stats = { outlines: 0, parts: 0, rendered: 0, skippedDegenerate: 0, hiddenParts: 0, colliders: 0, frontEdges: 0, awningM: 0, signs: 0, crowns: 0,
    heritage: 0, houses: 0, canopies: 0, posts: 0, ms: {} };

  // ---------- prepare records
  const recs = [];
  for (const b of W.buildings || []) {
    if (!b || !b.poly || !b.poly.length) continue;
    const outer = cleanRing(b.poly[0], true);
    if (!outer) { stats.skippedDegenerate++; continue; }
    const area = -signedArea(outer);
    if (area < 4) { stats.skippedDegenerate++; continue; }
    const holes = [];
    for (let i = 1; i < b.poly.length; i++) { const hr = cleanRing(b.poly[i], false); if (hr && signedArea(hr) > 2) holes.push(hr); }
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of outer) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < z0) z0 = p[1]; if (p[1] > z1) z1 = p[1]; }
    const ip = interiorPoint(outer);
    const minh = Math.max(0, +b.minh || 0);
    let h = Math.max(2.5, +b.h || 0);
    const cl = LOOKS[b.id];
    if (cl && cl.h > 0) h = cl.h;                     // curated height (data/looks: from the building's published height)
    if (h <= minh + 0.3) h = minh + (CANOPY.has(b.kind) ? 0.6 : 3);   // 'roof' parts with min_height above the default height
    // on a river bridge's raised span (the Goodwill Bridge's shade canopies): up with the deck (src/osm/riverbridges.js)
    let up = 0;
    const RBk = W.riverBridges;
    if (RBk && RBk.maskAt(ip[0], ip[1]) && RBk.inBand(ip[0], ip[1], 2)) { up = RBk.liftAt(ip[0], ip[1]); if (up > 0.05) stats.onRiverDeck = (stats.onRiverDeck || 0) + 1; }
    recs.push({ b, rings: [outer, ...holes], area, bbox: [x0, z0, x1, z1], cx: ip[0], cz: ip[1], h: h + up, minh: minh + up, hTot: h + up, part: !!b.part,
      parent: null, render: true, y0: minh + up, play: !!b.play, childMaxH: 0, childMinY: Infinity });
    if (b.part) stats.parts++; else stats.outlines++;
  }
  // ---------- parts -> smallest containing outline (50 m grid on outline bboxes)
  const OG = 50, grid = new Map();
  const outlines = recs.filter(r => !r.part);
  for (const r of outlines) {
    const [x0, z0, x1, z1] = r.bbox;
    for (let i = Math.floor(x0 / OG); i <= Math.floor(x1 / OG); i++) for (let j = Math.floor(z0 / OG); j <= Math.floor(z1 / OG); j++) {
      const k = i * 100000 + j; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(r);
    }
  }
  for (const r of recs) {
    if (!r.part) continue;
    const a = grid.get(Math.floor(r.cx / OG) * 100000 + Math.floor(r.cz / OG));
    let best = null;
    if (a) for (const o of a) {
      const bb = o.bbox;
      if (r.cx < bb[0] || r.cx > bb[2] || r.cz < bb[1] || r.cz > bb[3]) continue;
      if (!pointInRing(o.rings[0], r.cx, r.cz)) continue;
      if (!best || o.area < best.area) best = o;
    }
    if (!best) continue;
    r.parent = best;
    best.childMaxH = Math.max(best.childMaxH, r.h);
    best.childMinY = Math.min(best.childMinY, r.minh);
    if (best.b.hasParts) continue;                      // parts replace the outline
    if (r.h > best.h + 1) { r.y0 = Math.max(r.minh, best.h); }   // only the bit above the outline's roof
    else { r.render = false; stats.hiddenParts++; }
  }
  for (const r of outlines) if (r.b.hasParts) {
    r.hTot = Math.max(r.h, r.childMaxH);
    if (r.childMinY === Infinity) { stats.partlessOutlines = (stats.partlessOutlines || 0) + 1; continue; }   // its parts never matched: draw the outline
    r.render = false;
    if (r.childMinY > 1.5) {      // every part floats (tower on a podium mapped as the outline): draw the outline up to the lowest part
      r.render = true; r.h = r.childMinY; stats.groundedOutlines = (stats.groundedOutlines || 0) + 1;
    }
  }
  for (const r of recs) if (r.part && r.parent) r.hTot = Math.max(r.h, r.parent.b.hasParts ? r.parent.hTot : r.parent.h);
  stats.ms.prepare = +(now() - T0).toFixed(1);

  // ---------- geometry
  const T1 = now();
  const playSink = new Sink(chunk, sparseChunk, DENSE, !!B?.drop), backSink = new Sink(backChunk, backChunk, null, !!B?.drop);   // (B.drop: DropAcc, above)
  let signIdx = 0;
  // height of the tallest OTHER building standing at (x, z): party walls are blank only up to their neighbour's roof
  const heightAt = (x, z, self) => {
    const a = grid.get(Math.floor(x / OG) * 100000 + Math.floor(z / OG));
    let best = -1;
    if (a) for (const o of a) {
      if (o === self || o === self.parent || (self.parent && o === self.parent)) continue;
      const bb = o.bbox;
      if (x < bb[0] || x > bb[2] || z < bb[1] || z > bb[3] || !pointInRing(o.rings[0], x, z)) continue;
      best = Math.max(best, o.hTot || o.h);
    }
    return best;
  };
  const ctx = { W, surf, col, stats, K, heightAt };
  const skip = opts.skipDraw || SKIP_DRAW;
  const hide = new Set([...HIDE_IDS, ...(opts.hide || [])]);
  for (const r of recs) {
    if (!r.render) continue;
    // a look of { "gone": true } (data/looks, street pass): the map has a building or part that isn't there in the street
    // views; it is neither drawn nor collided (Post Office Square's Queen St mouth is open paving, 2026-11-09)
    if (LOOKS[r.b.id]?.gone) { r.render = false; r.gone = true; openGround(W, r.rings[0]); continue; }
    if (hide.has(r.b.id) || skip.test(r.b.name || '') || (r.parent && (hide.has(r.parent.b.id) || skip.test(r.parent.b.name || '')))) { r.render = false; stats.skippedLandmarks = (stats.skippedLandmarks || 0) + 1; continue; }
    const st = styleFor(r);
    r.st = st;
    // a building with its own detailed model (data/overrides/grey_block.json, src/greyblock.js): the city draws a plain copy
    // pulled back inside the model, nothing at the street; its collider stays on the map's footprint
    const hero = opts.hero && opts.hero[r.b.id];
    if (hero) {
      r.colRing = r.rings[0]; r.hero = hero;
      if (hero.h) { r.h = hero.h; r.hTot = hero.h; }
      if (hero.minh) { r.minh = hero.minh; r.y0 = hero.minh; }   // (a tower standing over a model's rooms: tools/stations/make_data.py)
      if (hero.hide) { r.render = false; r.heroHidden = true; continue; }
      if (hero.draw) r.rings = [hero.draw];
      Object.assign(st, { shop: 'none', awning: false, awP: 0, posts: 0, signP: 0, plant: false, crown: -1, fins: null, balconies: false, parapet: 0.3, hero: true });
    }
    const S = r.play ? playSink : backSink;
    S.at(r.cx, r.cz);
    stats.rendered++;
    if (st.roof === 'canopy') emitCanopy(r, st, S, ctx);
    else signIdx = emitBuilding(r, st, S, ctx, signIdx);
    if (opts.inspect) opts.inspect(r.b, st, r);
  }
  stats.ms.geometry = +(now() - T1).toFixed(1);

  // ---------- colliders
  const T2 = now();
  if (col && typeof col.addPoly === 'function') {
    for (const r of recs) {
      if (!r.play || r.gone) continue;
      if (CANOPY.has(r.b.kind)) continue;                             // canopies collide at their posts only
      if (!r.part && r.b.hasParts && !r.render) continue;               // drawn as its parts: they collide (below)
      // a building with rooms cut into it (data/overrides/valley_mall.json): its ground floor is the footprint less the rooms; above them, the footprint
      if (r.hero?.ground) {
        const hg = (r.hTot || r.h) + 1, top = r.hero.roomTop;
        for (const g of r.hero.ground) col.addPoly(g, top, -10);
        if (col.addPoly(r.colRing || r.rings[0], hg, top)) stats.colliders++;
        continue;
      }
      if (r.part) {
        if (r.minh > 1 || !r.render) continue;                          // floating parts: walk under them
        if (r.parent && !(r.parent.b.hasParts && !r.parent.render)) continue;   // parts of a drawn outline: covered by it
      }
      const hc = (r.part && r.parent ? r.h : r.hTot) + (r.st ? r.st.parapet : 0) + 1;
      // shopfronts sit SHOP_INSET behind the facade up to shopTop: collide with the glass there, not 0.3 m out in the
      // air under the facade (walkers and cars used to stop short of every shopfront); the facade above keeps the footprint
      const shop = r.fr && r.shopTop > 0 && r.shopTop < hc ? shopfrontRing(r.rings[0], r.fr) : null;
      if (shop && col.addPoly(shop, r.shopTop, -10)) { if (col.addPoly(r.rings[0], hc, r.shopTop)) stats.colliders++; continue; }
      if (col.addPoly(r.colRing || r.rings[0], hc, -10)) stats.colliders++;
    }
    for (const q of opts.heroSolids || []) col.addPoly(q.ring, q.h, -10);   // (the walls beside a block's doors, its rooms' furniture, its street furniture)
  }
  stats.ms.colliders = +(now() - T2).toFixed(1);

  // ---------- flush
  const T3 = now();
  const tris = {}; let groups = 0, backGroups = 0;
  const NOT_METRIC = new Set(['shop', 'signs', 'contact']);
  const scaleUV = (orig, key, A) => {           // every non-facade, non-atlas key was emitted with UVs in metres
    if (orig.startsWith('f_') || NOT_METRIC.has(orig)) return;
    const tm = M[key] && M[key].userData && M[key].userData.tileM;
    if (!(tm > 0)) return;
    const f = 1 / tm, U = A.U;
    if (!U) return;                             // (DropAcc: no data)
    for (let i = 0, m = A.n * 2; i < m; i++) U[i] *= f;
  };
  for (const [k, A] of playSink.map) {
    if (!A.n) continue;
    const orig = k.split('|')[0], key = K(orig);
    if (!key) continue;
    scaleUV(orig, key, A);
    tris[key] = (tris[key] || 0) + A.n / 3;
    B.add(key, A.geometry());
    groups++;
  }
  const backdrop = new THREE.Group();
  backdrop.name = 'osm-backdrop-buildings';
  const backTris = {};
  for (const [k, A] of backSink.map) {
    if (!A.n) continue;
    const orig = k.split('|')[0], key = K(orig);
    if (!key) continue;
    scaleUV(orig, key, A);
    backTris[key] = (backTris[key] || 0) + A.n / 3;
    const g = A.geometry();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, M[key]);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    backdrop.add(mesh);
    backGroups++;
  }
  if (scene && backdrop.children.length) scene.add(backdrop);
  stats.ms.flush = +(now() - T3).toFixed(1);
  stats.ms.total = +(now() - T0).toFixed(1);
  stats.tris = tris; stats.backTris = backTris; stats.groups = groups; stats.backGroups = backGroups;
  stats.triTotal = Object.values(tris).reduce((a, b) => a + b, 0) + Object.values(backTris).reduce((a, b) => a + b, 0);
  stats.strayCells = strayCells;
  return { count: stats.rendered, backdrop, stats, shopSpill: SPILL, blankWalls: BLANK };
}

// Map faults f0039 / f0041 (2026-10-24): data/surface.bin has thin 1-cell lines of building (6) across carriageways
// and bridge decks along the edges of canopy roofs over them (the Cultural Centre busway platforms, the Goodwill Bridge's
// shade roof, Parkland Crescent, Colchester St...):
// no building stands there, but walkable() is false on them, so a car stopped dead on an open road. A building cell that
// no solid footprint covers (within 1.5 m of its outline) and that has 2+ road / busway / deck cells beside it becomes the road
// (or bridge deck) beside it. Canopies (roof, carport) and raised parts paint no ground, so they don't count as covering it.
// a footprint that isn't there (a { gone: true } look): its building (6) cells of the raster become plaza (4), walkable
function openGround(W, ring) {
  const S = W.S, surf = W.surf;
  if (!S || !surf || !ring || ring.length < 3) return;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  for (let z = Math.floor(z0); z <= z1; z++) for (let x = Math.floor(x0); x <= x1; x++) {
    const i = x - S.x0, j = z - S.z0;
    if (i < 0 || j < 0 || i >= S.w || j >= S.h) continue;
    const k = j * S.w + i;
    if (surf[k] === 6 && pointInRing(ring, x + 0.5, z + 0.5)) surf[k] = 4;
  }
}
function clearStrayBuildingCells(W) {
  const S = W.S, surf = W.surf;
  if (!S || !surf || !Array.isArray(W.buildings)) return 0;
  const SW = S.w, SH = S.h, rings = [];
  const add = r => {
    if (!r || r.length < 3) return;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of r) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    rings.push({ r, x0: x0 - 1.5, x1: x1 + 1.5, z0: z0 - 1.5, z1: z1 + 1.5 });
  };
  const outer = poly => (poly && Array.isArray(poly[0] && poly[0][0]) ? poly[0] : poly);
  for (const b of W.buildings) if (!CANOPY.has(b.kind) && !(b.minh > 0.5)) add(outer(b.poly));
  for (const f of W._extraFootprints || []) add(outer(f));
  if (W.cityhall) add(outer(W.cityhall.poly));
  const near = (r, x, z) => {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const ax = r[j][0], az = r[j][1], dx = r[i][0] - ax, dz = r[i][1] - az, L = dx * dx + dz * dz;
      const t = L > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L)) : 0;
      if (Math.hypot(ax + t * dx - x, az + t * dz - z) < 1.5) return true;
    }
    return false;
  };
  const RS = (W.roadSurface || []).concat((W._flatDeckRings || []).filter(r => r && r.length > 2).map(r => [r])).filter(p => p && p[0] && p[0].length > 2).map(p => { let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9; for (const q of p[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < z0) z0 = q[1]; if (q[1] > z1) z1 = q[1]; } return { p, x0, z0, x1, z1 }; });
  const onDrawnRoad = (x, z) => { if (!RS.length) return true; for (const q of RS) if (x > q.x0 - 0.5 && x < q.x1 + 0.5 && z > q.z0 - 0.5 && z < q.z1 + 0.5 && (W.pointInPolyHoles ? W.pointInPolyHoles(q.p, x, z) : pointInRing(q.p[0], x, z))) return true; return false; };
  // (a line, not a block: at most 2 of its 4 neighbours are building)
  const thin = k => (surf[k - 1] === 6) + (surf[k + 1] === 6) + (surf[k - SW] === 6) + (surf[k + SW] === 6) <= 2;
  const tested = new Set();
  const covered = k => {
    tested.add(k);
    const x = S.x0 + (k % SW) + 0.5, z = S.z0 + Math.floor(k / SW) + 0.5;
    for (const R of rings) if (x >= R.x0 && x <= R.x1 && z >= R.z0 && z <= R.z1 && (pointInRing(R.r, x, z) || near(R.r, x, z))) return true;
    return false;
  };
  // the building cells beside a road / busway / deck cell that no solid footprint covers (the ring tests: once each)
  const cand = [];
  for (let j = 1; j < SH - 1; j++) for (let i = 1; i < SW - 1; i++) {
    const k = j * SW + i;
    if (surf[k] !== 6) continue;
    const a = surf[k - 1], b = surf[k + 1], c = surf[k - SW], d = surf[k + SW];
    if (!(a === 2 || a === 8 || a === 7 || b === 2 || b === 8 || b === 7 || c === 2 || c === 8 || c === 7 || d === 2 || d === 8 || d === 7)) continue;
    if (thin(k) && !covered(k)) cand.push(k);
  }
  // ... with 2+ of them beside it; uncovered building cells beside it count too (a line 2 cells thick clears whole)
  let total = 0;
  const stray = new Set(cand);
  for (let pass = 0; pass < 64 && stray.size; pass++) {
    const fix = [];
    for (const k of stray) {
      // the ground beside it it takes: the most common non-building, non-water code round it (2+ of them, or 1 with
      // another stray cell beside it); ties go road, busway, deck, then the rest
      let best = -1, bn = 0, n6 = 0, nn = 0;
      for (const q of [k - 1, k + 1, k - SW, k + SW]) {
        const c = surf[q];
        if (c === 6) { if (stray.has(q)) n6++; continue; }
        if (c === 0 || c === 1 || c === 10) continue;
        nn++;
        let m = 0; for (const r of [k - 1, k + 1, k - SW, k + SW]) if (surf[r] === c) m++;
        const rank = c === 2 ? 3 : c === 8 ? 2 : c === 7 ? 1 : 0, brank = best === 2 ? 3 : best === 8 ? 2 : best === 7 ? 1 : 0;
        if (m > bn || (m === bn && rank > brank)) { best = c; bn = m; }
      }
      // (road only where road is drawn: a line along a canopy's edge beside the carriageway is the paving drawn
      //  there - the F6 sweep's road cells 12 cm under the drawn footpath, 2026-10-24)
      if ((best === 2 || best === 8) && !onDrawnRoad(S.x0 + (k % SW) + 0.5, S.z0 + Math.floor(k / SW) + 0.5)) best = 3;
      if (best >= 0 && (nn >= 2 || n6 >= 1)) fix.push(k, best);
    }
    for (let n = 0; n < fix.length; n += 2) { surf[fix[n]] = fix[n + 1]; stray.delete(fix[n]); }
    // (the line goes on: its next building cells, if no footprint covers them either)
    for (let n = 0; n < fix.length; n += 2) for (const q of [fix[n] - 1, fix[n] + 1, fix[n] - SW, fix[n] + SW]) if (surf[q] === 6 && !tested.has(q) && thin(q) && !covered(q)) stray.add(q);
    total += fix.length / 2;
    if (!fix.length) break;
  }
  return total;
}
function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

// ------------------------------------------------------------------ one building (outline or part)
function emitBuilding(r, st, S, ctx, signIdx) {
  const { surf, stats } = ctx;
  const outer = r.rings[0];
  const I = ringInfo(outer), n = I.n;
  const ground = r.y0 < 0.5;
  const detail = r.play;
  let yb = ground ? WALL_BASE : r.y0;
  if (ground && detail) {                                   // footprint touching the river: walls down to the bank foot
    for (let e = 0; e < n; e++) if (surf(I.x[e] + I.mx[e] * 1.2, I.z[e] + I.mz[e] * 1.2) === 1) { yb = -3.5; break; }
  }
  const hip = st.roof === 'hip' ? hipRoofPlan(outer, I, r) : null;
  if (hip) stats[st.heritage ? 'heritage' : 'houses']++;
  else if (st.heritage) stats.heritage++;
  const top = hip ? r.h - hip.pitch : r.h;                  // wall top / flat roof level
  if (top - yb < 0.5) return signIdx;
  const heritage = !!st.heritage && detail && !hip && top > 5;
  const para = detail && !hip ? st.parapet : 0;
  const wallTop = top + (heritage ? 0 : para);
  const F = S.a(st.fac), Pod = st.pod && st.podTop < top - 6 ? S.a(st.pod) : null;
  const podTop = Pod ? st.podTop : 0;
  const isLook = st.fac === 'f_look';
  const tiled = st.fac.startsWith('f_') && !isLook;       // facade textures: TILE units; looks and plain/photo materials: metres
  const tw = tiled ? TILE_W : 1, th = tiled ? TILE_H : 1;
  const uo = tiled ? st.uo : isLook ? st.uo * TILE_W : 0, vo = tiled ? st.vo : 0;
  const fu = s => uo + s / tw;
  // looks: this building's facade parameters ride on its vertices (the podium can have its own)
  const seed = (hashId(r.parent ? r.parent.b.id : r.b.id) % 100003) / 100003;
  const lookF = isLook ? packLook(st.look, seed, top) : null;
  const lookP = Pod && st.podLook ? packLook(st.podLook, (seed * 7.31) % 1, podTop) : null;
  if (lookF) F.look = lookP && Pod === F && podTop > SHOP_TOP ? lookP : lookF;
  r.lookF = lookF;

  // ---- street frontage classification (play area, ground floor)
  const shopTop = top >= 7 ? SHOP_TOP : top >= 3.8 && st.shop === 'shop' ? top - 0.7 : 0;
  let fr = null, aw = null, ct = null, party = null;
  // (x, z) is inside this part's own outline (whose whole footprint the raster paints as building) and no other
  // building stands there
  const ownGround = (x, z) => pointInRing(r.parent.rings[0], x, z) && !(ctx.heightAt && ctx.heightAt(x, z, r) >= 0);
  if (detail && ground) {
    ct = new Uint8Array(n);
    // (look.party === false: surveyed, this building's flanks are seen from the street and carry its facade, whatever stands against part of them)
    const blankParty = !st.fac.startsWith('f_glass') && st.fac.startsWith('f_') && !(st.look && st.look.party === false);
    if (blankParty) party = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      if (I.len[e] < 0.8) continue;
      const mx = I.x[e] + I.dx[e] * I.len[e] * 0.5, mz = I.z[e] + I.dz[e] * I.len[e] * 0.5;
      const c1 = surf(mx + I.nx[e] * 0.6, mz + I.nz[e] * 0.6), c2 = surf(mx + I.nx[e] * 2, mz + I.nz[e] * 2);
      if (LOW_GROUND[c1] && LOW_GROUND[c2]) ct[e] = 1;
      // party wall: a neighbouring building right against this edge -> blank wall (seen where this one is taller)
      if (party && c1 === 6 && c2 === 6 && surf(mx + I.nx[e] * 1.2, mz + I.nz[e] * 1.2) === 6) {
        const px = mx + I.nx[e] * 1.5, pz = mz + I.nz[e] * 1.5;
        // the tallest neighbour along the edge, not just at its middle: a chapel against part of a tower's flank
        let nh = ctx.heightAt ? ctx.heightAt(px, pz, r) : -1;
        if (ctx.heightAt) for (const f of [-0.25, 0.25]) nh = Math.max(nh, ctx.heightAt(px + I.dx[e] * I.len[e] * f, pz + I.dz[e] * I.len[e] * f, r));
        // a part whose outline's footprint is the only 'building' out there (a forecourt, colonnade or plaza that no part
        // comes down to): nothing stands against this wall, so it keeps its facade (was a blank grey wall on the street)
        if (r.parent && ownGround(px, pz)) stats.ownForecourtWalls = (stats.ownForecourtWalls || 0) + 1;
        // no building found there at all, only the raster's mark: nothing stands against this wall either. It keeps its facade
        // (street pass, 2026-11-06: this blanked whole tower flanks to the roof, 102 Adelaide St's and 140 Ann St's among them)
        else if (nh < 0) stats.noNeighbourWalls = (stats.noNeighbourWalls || 0) + 1;
        else party[e] = Math.max(1, Math.min(254, Math.ceil(nh)));     // metres of neighbour
      }
    }
    if (st.shop !== 'none' && shopTop > 0) {
      fr = new Uint8Array(n); aw = new Float32Array(n);
      // Queen St Mall and the CBD's retail streets: awnings are near-continuous there (data/REFERENCE.md), so a shop
      // facing them gets one far more often than styleFor's street odds
      if (!st.awning && (st.shop === 'shop' || st.shop === 'tower')) {
        let mall = false, retail = false;
        for (let e = 0; e < n && !mall; e++) {
          const L = I.len[e];
          if (L < 2) continue;
          const px = I.x[e] + I.dx[e] * L * 0.5 + I.nx[e] * 3, pz = I.z[e] + I.dz[e] * L * 0.5 + I.nz[e] * 3, c = surf(px, pz);
          if (c === 12) mall = true;
          else if (!retail && FRONT[c] && ctx.W && ctx.W.nearestRoad) {
            const h = ctx.W.nearestRoad(px, pz, 10, true, _awHit);
            retail = !!(h && h.road && AWNING_STREETS.has(h.road.name));
          }
        }
        const k = hashId(r.b.id) % 20;
        if (mall ? k >= 2 : retail && k >= 2) st.awning = true;
      }
      for (let e = 0; e < n; e++) {
        const L = I.len[e];
        const mx = I.x[e] + I.dx[e] * L * 0.5, mz = I.z[e] + I.dz[e] * L * 0.5;
        const c15 = surf(mx + I.nx[e] * 1.5, mz + I.nz[e] * 1.5), c3 = surf(mx + I.nx[e] * 3, mz + I.nz[e] * 3);
        if (!FRONT[c3] || NOT_NEAR[c15]) continue;
        // a real shop on this wall (Phase 6A): it keeps its front whatever the street
        const claim = SHOPS && (st.shop === 'shop' || st.shop === 'tower') && L >= 2.5 ? SHOPS.claimEdge(I.x[e], I.z[e], I.x[(e + 1) % n], I.z[(e + 1) % n], I.nx[e], I.nz[e]) : null;
        if (claim) { (r.claims ||= [])[e] = claim; stats.shopClaims = (stats.shopClaims || 0) + claim.length; }
        // a wall on a laneway (Burnett Lane, Eagle Lane...): back walls, service doors and the odd bar, not a shop window
        // row (street check 2026-10-02); about one wall in seven keeps a front for the lane bars
        if (c3 === 2 && ctx.W && ctx.W.nearestRoad) {
          const h = ctx.W.nearestRoad(mx + I.nx[e] * 3, mz + I.nz[e] * 3, 6, true, _awHit);
          if (!claim && h && h.road && LANE_HW.has(h.road.hw) && / Lane$/.test(h.road.name || '') && !LANE_KEEP.has(h.road.name) && (hashId(r.b.id) + e) % 7 !== 0) { stats.laneWalls = (stats.laneWalls || 0) + 1; if (SHOPS) blankWall(I, e, 1, st); continue; }
        }
        if (!claim && st.shop === 'shop' && c3 !== 12 && ctx.W && ctx.W.nearestRoad && ctx.W.side && (ctx.W.side(mx, mz) === 1 || ctx.W.side(mx, mz) === 2) && (hashId(r.b.id) + e) % 4 !== 0) {
          const h = ctx.W.nearestRoad(mx + I.nx[e] * 3, mz + I.nz[e] * 3, 12, true, _awHit);
          const precinct = ctx.W.inSouthBank && ctx.W.inSouthBank(mx, mz);    // South Bank's own streets (Stanley Street Plaza)
          if (!precinct && (!h || !h.road || !SHOP_STREETS.has(h.road.name))) { stats.quietWalls = (stats.quietWalls || 0) + 1; if (SHOPS) blankWall(I, e, 0, st); continue; }
        }
        fr[e] = 1; stats.frontEdges++;
        if (!st.awning && st.shop !== 'tower') continue;
        // awning clearance: sample across the edge until road / building / water
        let clear = 3.6;
        const ts = L > 6 ? [0.2, 0.5, 0.8] : [0.5];
        for (const t of ts) {
          const px = I.x[e] + I.dx[e] * L * t, pz = I.z[e] + I.dz[e] * L * t;
          for (const d of [0.75, 1.5, 2.25, 3.0, 3.6]) {
            if (d >= clear) break;
            if (AW_BLOCK[surf(px + I.nx[e] * d, pz + I.nz[e] * d)]) { clear = d; break; }
          }
        }
        const dep = clear - 0.6;
        aw[e] = dep >= 2.9 ? 3.0 : dep >= 2.2 ? 2.3 : dep >= 1.6 ? 1.6 : 0;
      }
      r.frontEdges = 0; r.awnEdges = 0;
      for (let e = 0; e < n; e++) { r.frontEdges += fr[e]; if (aw[e] && st.awning) r.awnEdges++; }
      if (r.frontEdges) { r.fr = fr; r.shopTop = shopTop; }   // colliders: the ground floor is the recessed shopfront line
    }
  }

  // ---- walls (outer ring)
  const lobby = st.shop === 'lobby';
  const shopA = fr ? S.a(lobby ? st.lobby : 'shop') : null;
  const soffA = fr ? S.a('awning') : null;
  if (fr) {
    for (const run of findRuns(fr, n)) {
      for (let j = 0; j < run.c; j++) {
        const e = (run.s + j) % n, e1 = (e + 1) % n;
        const o = offEdge(I, run, j, e, -SHOP_INSET);
        const ax = o[0], az = o[1], bx = o[2], bz = o[3];
        const su0 = st.shopUo + I.s[e] / TILE_W, su1 = st.shopUo + I.s[e + 1] / TILE_W;
        if (lobby) wall(shopA, ax, az, bx, bz, 0, shopTop, I.s[e] / TILE_W, I.s[e + 1] / TILE_W, V_OFF, shopTop / TILE_H + V_OFF);
        else if (r.claims && r.claims[e]) shopWall(shopA, ax, az, bx, bz, shopTop, su0, su1, st.shopRow, I, e, r.claims[e], st.awning && aw ? aw[e] : 0);
        else { wall(shopA, ax, az, bx, bz, 0, shopTop, su0, su1, st.shopRow / SHOP_ROWS, (st.shopRow + 1) / SHOP_ROWS); spill(ax, az, bx, bz, I.x[e], I.z[e], su0, su1, st.shopRow, st.awning && aw ? aw[e] : 0); }
        hquad(soffA, I.x[e], I.z[e], I.x[e1], I.z[e1], bx, bz, ax, az, shopTop, -1, 1);
        if (!run.closed && j === 0) wall(F, ax, az, I.x[e], I.z[e], yb, shopTop, 0, SHOP_INSET / tw, yb / th + vo, shopTop / th + vo);
        if (!run.closed && j === run.c - 1) wall(F, I.x[e1], I.z[e1], bx, bz, yb, shopTop, 0, SHOP_INSET / tw, yb / th + vo, shopTop / th + vo);
      }
    }
  }
  const blank = party ? S.a(st.fac === 'f_brick' ? 'brickRed' : st.fac === 'f_sandstone' ? 'sandstone' : 'concrete') : null;
  for (let e = 0; e < n; e++) {
    const e1 = (e + 1) % n;
    if (party && party[e]) {
      const ph = party[e] === 255 ? wallTop : Math.min(wallTop, party[e] + 0.5);
      wall(blank, I.x[e], I.z[e], I.x[e1], I.z[e1], yb, ph, I.s[e], I.s[e + 1], yb, ph);
      if (ph < wallTop - 0.5) facade(F, Pod, podTop, I.x[e], I.z[e], I.x[e1], I.z[e1], ph, wallTop, fu(I.s[e]), fu(I.s[e + 1]), vo, th, lookF, lookP);
      continue;
    }
    const from = fr && fr[e] ? shopTop : yb;
    facade(F, Pod, podTop, I.x[e], I.z[e], I.x[e1], I.z[e1], from, wallTop, fu(I.s[e]), fu(I.s[e + 1]), vo, th, lookF, lookP);
  }
  // holes (courtyards): walls face into the courtyard
  for (let h = 1; h < r.rings.length; h++) {
    const hr = r.rings[h], hn = hr.length;
    let s = 0;
    for (let i = 0; i < hn; i++) {
      const a = hr[i], b = hr[(i + 1) % hn], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      facade(F, Pod, podTop, a[0], a[1], b[0], b[1], yb, top, fu(s), fu(s + l), vo, th, lookF, lookP);
      s += l;
    }
  }
  // floating part: soffit underneath
  if (!ground) cap(S.a('awning'), r.rings, r.y0, -1, 1);

  // ---- heritage dressing: plinth, string course, cornice, parapet + coping
  if (heritage) {
    const sand = st.heritage === 'sandstone';
    const trim = S.a('whiteStone');
    if (ground && st.civic) {                                       // rusticated / sandstone base course
      const pl = S.a('sandstoneDark');
      for (let e = 0; e < n; e++) {
        if (fr && fr[e]) continue;
        const o = offEdge(I, ALL, 0, e, 0.1);
        wall(pl, o[0], o[1], o[2], o[3], yb, 1.1, I.s[e], I.s[e + 1], yb, 1.1);
        hquad(pl, I.x[e], I.z[e], I.x[(e + 1) % n], I.z[(e + 1) % n], o[2], o[3], o[0], o[1], 1.1, 1, 1);
      }
    }
    if (ground && top > 9) band(trim, I, SHOP_TOP - 0.05, SHOP_TOP + 0.3, 0.14);        // string course at the first floor
    band(trim, I, top - 0.25, top + 0.4, 0.45);                                           // cornice
    const pTop = top + 0.4 + (sand ? 1.1 : 0.9);
    for (let e = 0; e < n; e++) {                                                        // parapet face (continues the facade)
      const e1 = (e + 1) % n;
      wall(F, I.x[e], I.z[e], I.x[e1], I.z[e1], top + 0.4, pTop, fu(I.s[e]), fu(I.s[e + 1]), (top + 0.4) / th + vo, pTop / th + vo);
    }
    band(trim, I, pTop, pTop + 0.18, 0.08);                                               // coping lip
    parapetInside(S.a('roof'), trim, I, top, pTop + 0.18, 0.35);
    cap(S.a(st.roofKey), r.rings, top, 1, 1);
  } else if (hip) {
    emitHip(S.a(st.roofKey), hip, top, r.h);
  } else {
    cap(S.a(st.roofKey === 'brickRed' ? 'steel' : st.roofKey), r.rings, top, 1, 1);
    if (para > 0) parapetInside(S.a('roof'), S.a('roof'), I, top, wallTop, 0.3);
    if (st.brutal && detail) {                                                           // deep horizontal roof slab + terrace bands (QPAC / QAG look)
      const C = S.a('concrete');
      band(C, I, top - 1.4, top + 0.2, 1.2);
      for (let y = SHOP_TOP + 0.2; y < top - 6; y += 7.2) band(C, I, y, y + 0.55, 0.45);
    }
  }

  if (detail) {
    // ---- rooftop plant / tower crown
    let crowned = false;
    if ((st.crown >= 0 || (st.crown && typeof st.crown === 'object')) && !hip && !heritage) crowned = emitCrown(r, st, S, I, top, wallTop, stats);
    if (st.plant && !crowned && !hip && !heritage && r.area > 220 && top > 7) plantBoxes(r, S.a('plant'), I, wallTop - para, rng(hashId(r.b.id) ^ 0x2545f491));
    // ---- facade articulation (on a look: on its own mullion / floor grid)
    const L = st.look;
    if (st.fins && top > 20) fins(S.a(st.fins), I, Math.max(podTop, shopTop, 4) + 0.6, top + para * 0.8, L ? uo : uo * TILE_W, L ? L.bay * (L.bay < 1.2 ? 2 : 1) : 4);
    if (st.balconies && top > 12) balconies(S.a(L && L.accent && lum(L.accent) < 0.5 ? 'darkGrey' : 'white'), I, Math.max(podTop, shopTop, 4) + 3.3, top - 1.5,
      rng(hashId(r.b.id) ^ 0x68e31da4), L ? L.floor : 3.6, L ? (L.base ?? 4.5) : 0.9 - 3.6);
    // ---- curated extras (src/osm/crowns/*.js): sky decks, exoskeletons, domes ...
    if (L && L.extras) for (const x of L.extras) if (EXTRAS[x.type]) EXTRAS[x.type](crownApi(r, st, S, I, top, wallTop), x);
    // ---- awnings, verandahs, entry canopies
    if (aw) signIdx = frontage(r, st, S, I, fr, aw, ctx, signIdx);
    // ---- the real shops' walls (Phase 6A: src/osm/shops.js hangs their signs and dresses the footpath from these)
    if (r.claims) for (let e = 0; e < n; e++) for (const c of r.claims[e] || []) {
      c.wall = { x: I.x[e] + I.dx[e] * c.edgeT, z: I.z[e] + I.dz[e] * c.edgeT, nx: I.nx[e], nz: I.nz[e], dx: I.dx[e], dz: I.dz[e], len: I.len[e], t: c.edgeT,
        shopTop, awning: st.awning && aw && aw[e] && r.awnRun && r.awnRun[e] ? aw[e] : 0, posts: !!st.posts, heritage: st.heritage || null, bid: r.b.id, top };
    }
    // ---- contact shadows on the footpath
    if (ct) contact(S.a('contact'), I, ct);
  }
  return signIdx;
}

// A shop wall with real shops on it (Phase 6A): the 4 m bay round each shop shows an atlas bay of its own kind (c.bay =
// [row, bay], from shops.js), the rest of the wall the building's row as before. t along the inset segment a->b.
function shopWall(A, ax, az, bx, bz, shopTop, su0, su1, row, I, e, claims, awn) {
  const L = I.len[e] || 1;
  const win = claims.filter(c => c.bay).map(c => [Math.max(0, (c.edgeT - 2) / L), Math.min(1, (c.edgeT + 2) / L), c]).sort((p, q) => p[0] - q[0]);
  let t = 0;
  const piece = (t0, t1, u0, u1, rw) => {
    if (t1 - t0 < 1e-4) return;
    const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
    wall(A, x0, z0, x1, z1, 0, shopTop, u0, u1, rw / SHOP_ROWS, (rw + 1) / SHOP_ROWS);
    spill(x0, z0, x1, z1, I.x[e], I.z[e], u0, u1, rw, awn);
  };
  const du = su1 - su0;
  for (const [w0, w1, c] of win) {
    if (w0 < t - 1e-4) continue;                     // (overlaps the previous shop's bay: that one keeps it)
    piece(t, w0, su0 + du * t, su0 + du * w0, row);
    const wm = (w1 - w0) * L, uc = (c.bay[1] + 0.5) / 4, hw = Math.min(4, wm) / 32;
    piece(w0, w1, uc - hw, uc + hw, c.bay[0]);
    t = w1;
  }
  piece(t, 1, su0 + du * t, su1, row);
}
// facade wall a->b between y0 and y1, split at the podium top. lf / lp: packed looks of the tower / podium (they can
// share one f_look accumulator, so the look is set before each wall).
function facade(F, Pod, podTop, ax, az, bx, bz, y0, y1, u0, u1, vo, th = TILE_H, lf = null, lp = null) {
  if (y1 <= y0) return;
  if (Pod && y0 < podTop) {
    const m = Math.min(podTop, y1);
    if (lp) Pod.look = lp;
    wall(Pod, ax, az, bx, bz, y0, m, u0, u1, y0 / th + vo, m / th + vo);
    if (lf) F.look = lf;
    if (y1 > podTop) wall(F, ax, az, bx, bz, podTop, y1, u0, u1, podTop / th + vo, y1 / th + vo);
  } else { if (lf) F.look = lf; wall(F, ax, az, bx, bz, y0, y1, u0, u1, y0 / th + vo, y1 / th + vo); }
}
// projecting horizontal band round the whole outer ring: outer face, top, underside
function band(A, I, y0, y1, d) {
  const n = I.n;
  for (let e = 0; e < n; e++) {
    const e1 = (e + 1) % n;
    const o = offEdge(I, ALL, 0, e, d);
    wall(A, o[0], o[1], o[2], o[3], y0, y1, I.s[e], I.s[e + 1], y0, y1);
    hquad(A, I.x[e], I.z[e], I.x[e1], I.z[e1], o[2], o[3], o[0], o[1], y1, 1, 1);
    hquad(A, I.x[e], I.z[e], I.x[e1], I.z[e1], o[2], o[3], o[0], o[1], y0, -1, 1);
  }
}
// parapet: inner face (facing the roof) from roof level up, and the coping on top
function parapetInside(Ain, Atop, I, y0, y1, d) {
  const n = I.n;
  for (let e = 0; e < n; e++) {
    const e1 = (e + 1) % n;
    const o = offEdge(I, ALL, 0, e, -d);
    wall(Ain, o[2], o[3], o[0], o[1], y0, y1, I.s[e + 1], I.s[e], y0, y1);   // reversed: faces inward
    hquad(Atop, I.x[e], I.z[e], I.x[e1], I.z[e1], o[2], o[3], o[0], o[1], y1, 1, 1);
  }
}
// awnings / verandahs / tower entry canopies on the street frontage
function frontage(r, st, S, I, fr, aw, ctx, signIdx) {
  const n = I.n, stats = ctx.stats;
  const R = rng(hashId(r.b.id) ^ 0x27d4eb2f);
  if (st.shop === 'tower') {                         // glass entry canopy on the longest street edge
    let best = -1;
    for (let e = 0; e < n; e++) if (fr[e] && aw[e] >= 1.6 && I.len[e] >= 8 && (best < 0 || I.len[e] > I.len[best])) best = e;
    if (best >= 0) {
      const e = best, L = I.len[e], w = Math.min(14, L - 2), dep = Math.min(3, aw[e]);
      const cx = I.x[e] + I.dx[e] * L * 0.5 + I.nx[e] * dep * 0.5, cz = I.z[e] + I.dz[e] * L * 0.5 + I.nz[e] * dep * 0.5;
      obox(S.a('glass'), cx, cz, I.dx[e], I.dz[e], w / 2, dep / 2, 4.3, 4.42, 1, true);
      const fx = I.x[e] + I.dx[e] * L * 0.5 + I.nx[e] * (dep - 0.1), fz = I.z[e] + I.dz[e] * L * 0.5 + I.nz[e] * (dep - 0.1);
      obox(S.a('steel'), fx, fz, I.dx[e], I.dz[e], w / 2, 0.12, 4.1, 4.5, 1, true);
    }
    if (!st.awning) return signIdx;
  }
  const soff = S.a('awning'), deck = S.a('awningTop'), signs = S.a('signs'), blades = S.a('awningTop');
  const posts = st.posts ? S.a(st.posts) : null;
  const ys = AW_Y, yt = ys + 0.2, yf0 = ys - 0.22, yf1 = yt + 0.2, ft = 0.1;   // fascia 0.62 m
  const val = new Float32Array(n);
  for (let e = 0; e < n; e++) val[e] = fr[e] ? aw[e] : 0;
  for (const run of findRuns(val, n)) {
    let runLen = 0;
    for (let j = 0; j < run.c; j++) runLen += I.len[(run.s + j) % n];
    if (runLen < 3.5) continue;
    const D = run.v;
    stats.awningM += runLen;
    if (r.claims) for (let j = 0; j < run.c; j++) (r.awnRun ||= [])[(run.s + j) % n] = 1;
    for (let j = 0; j < run.c; j++) {
      const e = (run.s + j) % n, e1 = (e + 1) % n;
      const ax = I.x[e], az = I.z[e], bx = I.x[e1], bz = I.z[e1];
      const o = offEdge(I, run, j, e, D);
      const oax = o[0], oaz = o[1], obx = o[2], obz = o[3];
      const i = offEdge(I, run, j, e, D - ft);
      const iax = i[0], iaz = i[1], ibx = i[2], ibz = i[3];
      const w = offEdge(I, run, j, e, -SHOP_INSET);                              // soffit reaches back to the recessed shopfront
      const wax = w[0], waz = w[1], wbx = w[2], wbz = w[3];
      const nx = I.nx[e], nz = I.nz[e], L = I.len[e];
      const u0 = I.s[e], u1 = I.s[e + 1];
      hquad(soff, wax, waz, wbx, wbz, ibx, ibz, iax, iaz, ys, -1, 1);            // white soffit
      hquad(deck, ax, az, bx, bz, obx, obz, oax, oaz, yt, 1, 1);                 // metal deck
      wall(deck, oax, oaz, obx, obz, yf0, yf1, u0, u1, yf0, yf1);                    // fascia front
      wall(deck, ibx, ibz, iax, iaz, yf0, ys, u1, u0, yf0, ys);                   // fascia back (below the soffit)
      hquad(deck, iax, iaz, ibx, ibz, obx, obz, oax, oaz, yf0, -1, 1);           // fascia underside
      wall(deck, ibx, ibz, iax, iaz, yt, yf1, u1, u0, yt, yf1);                   // fascia upstand, back
      hquad(deck, iax, iaz, ibx, ibz, obx, obz, oax, oaz, yf1, 1, 1);            // fascia top
      if (!run.closed && j === 0) {                                              // end caps (face back along the edge)
        wall(deck, ax, az, oax, oaz, ys, yt, 0, D, ys, yt);
        wall(deck, iax, iaz, oax, oaz, yf0, yf1, 0, ft, yf0, yf1);
      }
      if (!run.closed && j === run.c - 1) {                                      // (face forward along the edge)
        wall(deck, obx, obz, bx, bz, ys, yt, 0, D, ys, yt);
        wall(deck, obx, obz, ibx, ibz, yf0, yf1, 0, ft, yf0, yf1);
      }
      if (L < 2.5) continue;
      // fascia signs (M.signs atlas) and black blade signs under the awning
      const slots = Math.max(1, Math.round(L / 8.5)), sw = L / slots;
      for (let k = 0; k < slots; k++) {
        const t = (k + 0.5) / slots;
        const px = oax + (obx - oax) * t + nx * 0.015, pz = oaz + (obz - oaz) * t + nz * 0.015;
        const signR = R(), own = r.claims && r.claims[e] && r.claims[e].some(c => Math.abs(c.edgeT - t * L) < sw / 2 + 2.2);
        if (signR < st.signP && sw > 2.4 && !own) {
          const w = Math.min(sw - 0.9, 5.5) / 2, hh = 0.27, yc = (yf0 + yf1) / 2;
          const uv = signUV(signIdx++ * 7 + (signIdx >> 3));
          const dx = I.dx[e], dz = I.dz[e];
          quad(signs, px - dx * w, yc - hh, pz - dz * w, px + dx * w, yc - hh, pz + dz * w, px + dx * w, yc + hh, pz + dz * w, px - dx * w, yc + hh, pz - dz * w,
            nx, 0, nz, uv[0], uv[1], uv[2], uv[3]);
          stats.signs++;
        }
        if (R() < 0.4 && D >= 2.2) {                                              // blade sign hanging from the soffit
          const bxp = ax + (bx - ax) * t + nx * (D * 0.55), bzp = az + (bz - az) * t + nz * (D * 0.55);
          obox(blades, bxp, bzp, nx, nz, 0.5, 0.03, ys - 0.5, ys - 0.05, 1, true);
        }
      }
      // verandah posts along the outer line (heritage shops)
      if (posts) {
        const cnt = Math.max(1, Math.round(L / 4));
        for (let k = 0; k <= cnt; k++) {
          if (k === 0 && (run.closed || j > 0)) continue;                        // shared corner post
          const t = k / cnt;
          const px = oax + (obx - oax) * t - nx * 0.18, pz = oaz + (obz - oaz) * t - nz * 0.18;
          obox(posts, px, pz, I.dx[e], I.dz[e], 0.07, 0.07, 0.1, ys, 1, false);
          if (ctx.col) ctx.col.addCircle(px, pz, 0.12, ys);
          stats.posts++;
        }
      }
    }
  }
  return signIdx;
}
// contact-shadow strips (alpha = 1 at the wall -> v = 1; the alphaMap canvas is white at the top)
function contact(A, I, ct) {
  const n = I.n;
  for (const run of findRuns(ct, n)) {
    for (let j = 0; j < run.c; j++) {
      const e = (run.s + j) % n;
      const a = offEdge(I, run, j, e, -SHOP_INSET);
      const ax = a[0], az = a[1], bx = a[2], bz = a[3];
      const o = offEdge(I, run, j, e, CONTACT_W);
      const u0 = I.s[e] / 4, u1 = I.s[e + 1] / 4;
      A.v(ax, CONTACT_Y, az, 0, 1, 0, u0, 1); A.v(o[0], CONTACT_Y, o[1], 0, 1, 0, u0, 0); A.v(o[2], CONTACT_Y, o[3], 0, 1, 0, u1, 0);
      A.v(ax, CONTACT_Y, az, 0, 1, 0, u0, 1); A.v(o[2], CONTACT_Y, o[3], 0, 1, 0, u1, 0); A.v(bx, CONTACT_Y, bz, 0, 1, 0, u1, 1);
    }
  }
}
// vertical fins on the facade's mullion lines: where (s + off) is a multiple of sp (metres)
function fins(A, I, y0, y1, off0, sp = 4) {
  const n = I.n;
  const off = (off0 % sp + sp) % sp;
  for (let e = 0; e < n; e++) {
    const L = I.len[e];
    if (L < 6) continue;
    let s = Math.ceil((I.s[e] + off) / sp) * sp - off;
    for (; s < I.s[e + 1] - 0.9; s += sp) {
      const t = s - I.s[e];
      if (t < 0.9) continue;
      const px = I.x[e] + I.dx[e] * t + I.nx[e] * 0.22, pz = I.z[e] + I.dz[e] * t + I.nz[e] * 0.22;
      finBox(A, px, pz, I.dx[e], I.dz[e], I.nx[e], I.nz[e], y0, y1);
    }
  }
}
function finBox(A, x, z, dx, dz, nx, nz, y0, y1) {  // 0.16 wide x 0.44 deep, three visible faces
  const hw = 0.08, hd = 0.22;
  const bx0 = x - dx * hw - nx * hd, bz0 = z - dz * hw - nz * hd, bx1 = x + dx * hw - nx * hd, bz1 = z + dz * hw - nz * hd;
  const fx0 = x - dx * hw + nx * hd, fz0 = z - dz * hw + nz * hd, fx1 = x + dx * hw + nx * hd, fz1 = z + dz * hw + nz * hd;
  wall(A, fx0, fz0, fx1, fz1, y0, y1, 0, 0.16, y0, y1);    // front
  wall(A, bx0, bz0, fx0, fz0, y0, y1, 0, 0.44, y0, y1);    // side
  wall(A, fx1, fz1, bx1, bz1, y0, y1, 0, 0.44, y0, y1);    // side
  hquad(A, bx0, bz0, bx1, bz1, fx1, fz1, fx0, fz0, y1, 1, 1);
}
// apartment balconies: slab + upstand every floor on the longer edges (floor lines at base + k * fh)
function balconies(A, I, y0, y1, R, fh = 3.6, base = 0.9 - 3.6) {
  const n = I.n;
  const order = Array.from({ length: n }, (_, i) => i).filter(e => I.len[e] >= 7).sort((a, b) => I.len[b] - I.len[a]).slice(0, 3);
  const deep = 1.2 + R() * 0.4;
  const off = fh === 3.6 && base === 0.9 - 3.6 ? -0.25 : 0;      // the old textured facades put the slab just under the line
  for (const e of order) {
    const L = I.len[e], a0 = 0.7, a1 = L - 0.7;
    const cx = I.x[e] + I.dx[e] * (a0 + a1) / 2 + I.nx[e] * deep / 2, cz = I.z[e] + I.dz[e] * (a0 + a1) / 2 + I.nz[e] * deep / 2;
    for (let y = base + Math.ceil((y0 - base) / fh) * fh + off; y < y1; y += fh) {
      obox(A, cx, cz, I.dx[e], I.dz[e], (a1 - a0) / 2, deep / 2, y, y + 0.22, 1, true);
      const fx = cx + I.nx[e] * (deep / 2 - 0.04), fz = cz + I.nz[e] * (deep / 2 - 0.04);
      obox(A, fx, fz, I.dx[e], I.dz[e], (a1 - a0) / 2, 0.04, y + 0.22, y + 1.05, 1, false);
    }
  }
}
// rooftop plant rooms / AC boxes inside the footprint
function plantBoxes(r, A, I, y, R) {
  const outer = r.rings[0];
  let best = 0;
  for (let e = 1; e < I.n; e++) if (I.len[e] > I.len[best]) best = e;
  const dx = I.dx[best], dz = I.dz[best];
  const count = 1 + (r.area > 900 ? 1 : 0) + (r.area > 2500 ? 1 : 0);
  const [x0, z0, x1, z1] = r.bbox;
  const maxS = Math.min(14, Math.sqrt(r.area) * 0.32);
  for (let k = 0; k < count; k++) {
    for (let tries = 0; tries < 10; tries++) {
      const hl = (2 + R() * (maxS - 2)) / 2, hw = (2 + R() * (maxS - 2)) / 2;
      const x = x0 + R() * (x1 - x0), z = z0 + R() * (z1 - z0);
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]];
      let ok = true;
      for (const [a, b] of pts) {
        const px = x + dx * (hl + 1) * a - dz * (hw + 1) * b, pz = z + dz * (hl + 1) * a + dx * (hw + 1) * b;
        if (!pointInRing(outer, px, pz)) { ok = false; break; }
      }
      if (!ok) continue;
      for (let h = 1; h < r.rings.length && ok; h++) if (pointInRing(r.rings[h], x, z)) ok = false;
      if (!ok) continue;
      obox(A, x, z, dx, dz, hl, hw, y - 0.1, y + 1.4 + R() * 2.2, 1, false);
      break;
    }
  }
}
// tower crowns (h > 100): setback + mast, open frame, lit band, plant enclosure
function emitCrown(r, st, S, I, top, wallTop, stats) {
  const outer = r.rings[0];
  const scaled = f => {
    const out = outer.map(p => [r.cx + (p[0] - r.cx) * f, r.cz + (p[1] - r.cz) * f]);
    for (const p of out) if (!pointInRing(outer, p[0], p[1])) return null;
    return out;
  };
  const mast = (h) => {
    const A = S.a('steel');
    obox(A, r.cx, r.cz, 1, 0, 0.35, 0.35, wallTop, wallTop + h, 1, false);
    obox(A, r.cx, r.cz, 1, 0, 0.12, 0.12, wallTop + h, wallTop + h * 1.5, 1, false);
  };
  stats.crowns++;
  const type = st.crown;
  if (type && typeof type === 'object') return emitCrownX(r, st, S, I, top, wallTop, type, mast, scaled);
  if (type === 0) {                     // stepped setback crown in the facade material + mast
    const ring = r.area > 300 ? scaled(0.8) : null;
    if (!ring) { mast(12); return true; }
    const I2 = ringInfo(ring), F = S.a(st.fac), y1 = wallTop + 7;
    const isL = st.fac === 'f_look' && r.lookF;
    if (isL) { const lk = r.lookF.slice(); lk[16] = y1 - 1.2; F.look = lk; }        // the setback storey has windows too
    for (let e = 0; e < I2.n; e++) {
      const e1 = (e + 1) % I2.n;
      if (isL) wall(F, I2.x[e], I2.z[e], I2.x[e1], I2.z[e1], wallTop - 0.2, y1, st.uo * TILE_W + I2.s[e], st.uo * TILE_W + I2.s[e + 1], wallTop - 0.2, y1);
      else wall(F, I2.x[e], I2.z[e], I2.x[e1], I2.z[e1], wallTop - 0.2, y1, st.uo + I2.s[e] / TILE_W, st.uo + I2.s[e + 1] / TILE_W, (wallTop - 0.2) / TILE_H + st.vo, y1 / TILE_H + st.vo);
    }
    cap(S.a('roof'), [ring], y1, 1, 1);
    parapetInside(S.a('roof'), S.a('roof'), I2, y1, y1 + 1, 0.3);
    mast(10 + (hashId(r.b.id) % 15));
    return true;
  }
  if (type === 1) {                     // open frame crown: tall parapet screen
    const A = S.a(st.fac === 'f_glassDark' ? 'white' : 'steel'), y1 = wallTop + 5.5;
    for (let e = 0; e < I.n; e++) {
      const e1 = (e + 1) % I.n;
      wall(A, I.x[e], I.z[e], I.x[e1], I.z[e1], wallTop, y1, I.s[e], I.s[e + 1], wallTop, y1);
    }
    parapetInside(A, A, I, wallTop - 0.5, y1, 0.25);
    return false;                       // plant boxes still visible through the frame
  }
  if (type === 2) {                     // bright crown band (lit at night via the facade emissive in reality; white band here)
    band(S.a('white'), I, top - 3.5, wallTop + 0.3, 0.12);
    return false;
  }
  const ring = r.area > 300 ? scaled(0.55) : null;   // plant enclosure
  if (ring) {
    const I2 = ringInfo(ring), A = S.a('plant');
    for (let e = 0; e < I2.n; e++) {
      const e1 = (e + 1) % I2.n;
      wall(A, I2.x[e], I2.z[e], I2.x[e1], I2.z[e1], wallTop - 0.5, wallTop + 4.5, I2.s[e], I2.s[e + 1], wallTop - 0.5, wallTop + 4.5);
    }
    cap(A, [ring], wallTop + 4.5, 1, 1);
  }
  mast(6 + (hashId(r.b.id) % 10));
  return true;
}

// ------------------------------------------------------------------ curated crowns (data/looks: look.crown = { type, ... })
//   slope  { rise, dir:[dx,dz] (towards the high side), key? }   the top cut on a slant (Infinity): walls rise to a
//          sloped glass roof; the facade shows no windows above the roof line (a crown screen)
//   spire  { h, w, key?, ring? }     a tapering four-sided spire from the roof centre (Soleil, Aurora)
//   hat    { gap, over, t, key? }    an overhanging roof plate on posts (1 William Street)
//   tiers  { n, step, f }            n setback storeys in the facade look, each scaled by f (stepped tops)
//   screen { h, key? }               the facade carried up as an open screen h metres above the roof
//   mast   { h }                     a plain antenna mast
// Every type takes mast: metres to add a mast on top, and plant: false to drop the rooftop plant.
// What a crown / extra builder in src/osm/crowns/*.js gets: the building, its look, its sink and the geometry helpers.
function crownApi(r, st, S, I, top, wallTop) {
  const lookAcc = (y) => { const F = S.a(st.fac); if (st.fac === 'f_look' && r.lookF) { const lk = r.lookF.slice(); lk[16] = y; F.look = lk; } return F; };
  const isL = st.fac === 'f_look';
  return {
    THREE, r, st, look: st.look, S, I, top, wallTop, outer: r.rings[0], cx: r.cx, cz: r.cz, area: r.area,
    key: k => S.a(k), lookAcc, U: s => (isL ? st.uo * TILE_W + s : st.uo + s / TILE_W), V: y => (isL ? y : y / TILE_H + st.vo),
    wall, quad, hquad, htri, stri, cap, obox, band, ringInfo, pointInRing, parapetInside, finBox,
    scaled: f => r.rings[0].map(p => [r.cx + (p[0] - r.cx) * f, r.cz + (p[1] - r.cz) * f]),
    mast: (h, y0 = wallTop) => { const A = S.a('steel'); obox(A, r.cx, r.cz, 1, 0, 0.35, 0.35, y0, y0 + h, 1, false); obox(A, r.cx, r.cz, 1, 0, 0.12, 0.12, y0 + h, y0 + h * 1.5, 1, false); },
  };
}
function emitCrownX(r, st, S, I, top, wallTop, c, mast, scaled) {
  if (CROWNS[c.type]) return !!CROWNS[c.type](crownApi(r, st, S, I, top, wallTop), c);
  const outer = r.rings[0], n = I.n;
  const lookAcc = (y) => { const F = S.a(st.fac); if (st.fac === 'f_look' && r.lookF) { const lk = r.lookF.slice(); lk[16] = y; F.look = lk; } return F; };
  const U = s => (st.fac === 'f_look' ? st.uo * TILE_W + s : st.uo + s / TILE_W);
  const V = y => (st.fac === 'f_look' ? y : y / TILE_H + st.vo);
  let yTop = wallTop;
  if (c.type === 'slope') {
    const [dx0, dz0] = c.dir || [1, 0], dl = Math.hypot(dx0, dz0) || 1, dx = dx0 / dl, dz = dz0 / dl;
    let lo = Infinity, hi = -Infinity;
    for (const p of outer) { const t = p[0] * dx + p[1] * dz; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    const rise = c.rise || 20, yAt = (x, z) => wallTop + rise * (((x * dx + z * dz) - lo) / Math.max(1e-3, hi - lo));
    const F = lookAcc(wallTop - 0.01);                                   // all crown: a screen, no windows
    for (let e = 0; e < n; e++) {
      const e1 = (e + 1) % n, ax = I.x[e], az = I.z[e], bx = I.x[e1], bz = I.z[e1];
      const ya = yAt(ax, az), yb = yAt(bx, bz), l = I.len[e];
      if (l < 1e-4) continue;
      const nx = -(bz - az) / l, nz = (bx - ax) / l;
      F.v(ax, wallTop, az, nx, 0, nz, U(I.s[e]), V(wallTop)); F.v(bx, wallTop, bz, nx, 0, nz, U(I.s[e + 1]), V(wallTop)); F.v(bx, yb, bz, nx, 0, nz, U(I.s[e + 1]), V(yb));
      F.v(ax, wallTop, az, nx, 0, nz, U(I.s[e]), V(wallTop)); F.v(bx, yb, bz, nx, 0, nz, U(I.s[e + 1]), V(yb)); F.v(ax, ya, az, nx, 0, nz, U(I.s[e]), V(ya));
    }
    // the sloped roof: the footprint on the slope plane, facing up and out
    const R = S.a(c.key || 'crownGlass');
    const pts = outer.map(p => new THREE.Vector2(p[0], p[1]));
    const tris = THREE.ShapeUtils.triangulateShape(pts, []);
    const ny = hi - lo, nl = Math.hypot(rise, ny);
    const NX = -dx * rise / nl, NY = ny / nl, NZ = -dz * rise / nl;
    for (const t of tris) {
      const q = [outer[t[0]], outer[t[1]], outer[t[2]]];
      const cr = (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]) - (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]);
      const o = cr > 0 ? [0, 1, 2] : [0, 2, 1];
      for (const k of o) R.v(q[k][0], yAt(q[k][0], q[k][1]), q[k][1], NX, NY, NZ, q[k][0] / 4, q[k][1] / 4);
    }
    yTop = wallTop + rise;
  } else if (c.type === 'spire') {
    const h = c.h || 30, w = c.w || 4, A = S.a(c.key || 'crownWhite');
    const y0 = wallTop, x = c.at ? c.at[0] : r.cx, z = c.at ? c.at[1] : r.cz;
    const b = [[-w / 2, -w / 2], [w / 2, -w / 2], [w / 2, w / 2], [-w / 2, w / 2]];
    for (let k = 0; k < 4; k++) {                                          // four tapering faces to a point
      const p = b[k], q = b[(k + 1) % 4];
      stri(A, x + p[0], y0, z + p[1], x + q[0], y0, z + q[1], x, y0 + h, z, 1);
    }
    if (c.ring) band(S.a(c.ring), I, wallTop - 0.2, wallTop + 1.2, 0.3);
    yTop = y0 + h;
  } else if (c.type === 'hat') {
    const gap = c.gap ?? 6, over = c.over ?? 3, t = c.t ?? 1.6, A = S.a(c.key || 'crownWhite');
    const f = 1 + over / Math.max(6, Math.sqrt(r.area) * 0.5);
    const big = outer.map(p => [r.cx + (p[0] - r.cx) * f, r.cz + (p[1] - r.cz) * f]);
    const Ib = ringInfo(big), y0 = wallTop + gap;
    for (let e = 0; e < Ib.n; e++) { const e1 = (e + 1) % Ib.n; wall(A, Ib.x[e], Ib.z[e], Ib.x[e1], Ib.z[e1], y0, y0 + t, Ib.s[e], Ib.s[e + 1], y0, y0 + t); }
    cap(A, [big], y0 + t, 1, 1); cap(A, [big], y0, -1, 1);
    for (let e = 0; e < n; e += Math.max(1, Math.floor(n / 8))) obox(A, I.x[e], I.z[e], 1, 0, 0.4, 0.4, wallTop - 0.3, y0, 1, false);   // posts
    yTop = y0 + t;
  } else if (c.type === 'tiers') {
    let ring = outer, y = wallTop;
    for (let k = 0; k < (c.n || 2); k++) {
      const next = ring.map(p => [r.cx + (p[0] - r.cx) * (c.f || 0.82), r.cz + (p[1] - r.cz) * (c.f || 0.82)]);
      if (next.some(p => !pointInRing(outer, p[0], p[1]))) break;
      const I2 = ringInfo(next), y1 = y + (c.step || 7), F = lookAcc(y1 - 1.2);
      for (let e = 0; e < I2.n; e++) { const e1 = (e + 1) % I2.n; wall(F, I2.x[e], I2.z[e], I2.x[e1], I2.z[e1], y - 0.2, y1, U(I2.s[e]), U(I2.s[e + 1]), V(y - 0.2), V(y1)); }
      cap(S.a('roof'), [next], y1, 1, 1);
      ring = next; y = y1;
    }
    yTop = y;
  } else if (c.type === 'screen') {
    const h = c.h || 8, A = c.key ? S.a(c.key) : lookAcc(wallTop - 0.01);
    for (let e = 0; e < n; e++) { const e1 = (e + 1) % n; wall(A, I.x[e], I.z[e], I.x[e1], I.z[e1], wallTop - 0.1, wallTop + h, c.key ? I.s[e] : U(I.s[e]), c.key ? I.s[e + 1] : U(I.s[e + 1]), c.key ? wallTop : V(wallTop - 0.1), c.key ? wallTop + h : V(wallTop + h)); }
    parapetInside(S.a('roof'), S.a('roof'), I, wallTop - 0.5, wallTop + h, 0.25);
    yTop = wallTop + h;
  } else if (c.type === 'mast') {
    yTop = wallTop;
  }
  if (c.mast || c.type === 'mast') { mast(c.mast || c.h || 20); }
  return c.plant === false || c.type === 'slope' || c.type === 'hat' || c.type === 'tiers';
}

// ------------------------------------------------------------------ hip roofs (houses, small churches)
function hipRoofPlan(outer, I, r) {
  const n = I.n;
  if (r.rings.length > 1 || n < 4 || n > 10 || r.area > 1800) return null;
  // rectangle-ish: 4 vertices, near right angles -> ridge along the long axis
  if (n === 4) {
    let ok = true;
    for (let e = 0; e < 4; e++) { const p = (e + 3) % 4; if (Math.abs(I.dx[p] * I.dx[e] + I.dz[p] * I.dz[e]) > 0.26) ok = false; }
    if (ok) {
      const L0 = (I.len[0] + I.len[2]) / 2, L1 = (I.len[1] + I.len[3]) / 2;
      const longE = L0 >= L1 ? 0 : 1, Lg = Math.max(L0, L1), Sh = Math.min(L0, L1);
      const pitch = Math.min(r.b.kind === 'church' || r.st?.heritage ? 6 : 2.6, Sh * (r.st?.heritage ? 0.5 : 0.32), Math.max(1, r.h * 0.4));
      let cx = 0, cz = 0; for (let i = 0; i < 4; i++) { cx += I.x[i]; cz += I.z[i]; } cx /= 4; cz /= 4;
      const ux = I.dx[longE], uz = I.dz[longE], half = Math.max(0, (Lg - Sh) / 2);
      return { pitch, ridge: [[cx - ux * half, cz - uz * half], [cx + ux * half, cz + uz * half]], I };
    }
  }
  // star-shaped from the interior point -> pyramid
  const cx = r.cx, cz = r.cz;
  let minD = Infinity;
  for (let e = 0; e < n; e++) {
    const d = -((cx - I.x[e]) * I.nx[e] + (cz - I.z[e]) * I.nz[e]);   // distance inside the edge line
    if (d <= 0.5) return null;
    if (d < minD) minD = d;
  }
  const pitch = Math.min(2.4, minD * 0.6, Math.max(1, r.h * 0.35));
  return { pitch, ridge: [[cx, cz], [cx, cz]], I };
}
function emitHip(A, plan, y0, y1) {
  const I = plan.I, n = I.n, [r0, r1] = plan.ridge;
  const near = (x, z) => ((x - r0[0]) ** 2 + (z - r0[1]) ** 2 <= (x - r1[0]) ** 2 + (z - r1[1]) ** 2 ? r0 : r1);
  for (let e = 0; e < n; e++) {
    const e1 = (e + 1) % n;
    const ax = I.x[e], az = I.z[e], bx = I.x[e1], bz = I.z[e1];
    const ra = near(ax, az), rb = near(bx, bz);
    stri(A, ax, y0, az, bx, y0, bz, rb[0], y1, rb[1], 1);
    if (ra !== rb) stri(A, ax, y0, az, rb[0], y1, rb[1], ra[0], y1, ra[1], 1);
  }
}

// ------------------------------------------------------------------ canopies (building=roof / carport)
function emitCanopy(r, st, S, ctx) {
  const { stats, col } = ctx;
  stats.canopies++;
  const I = ringInfo(r.rings[0]), n = I.n;
  const yTop = Math.max(r.h, r.minh + 0.5), yBot = yTop - 0.45;
  const fas = S.a('awningTop');
  for (let e = 0; e < n; e++) {
    const e1 = (e + 1) % n;
    wall(fas, I.x[e], I.z[e], I.x[e1], I.z[e1], yBot, yTop, I.s[e], I.s[e + 1], yBot, yTop);
  }
  cap(S.a('steel'), r.rings, yTop, 1, 1);
  cap(S.a('awning'), r.rings, yBot, -1, 1);
  if (r.minh > 0.5 || r.part) return;
  // posts at the corners, inset 0.4 m
  const P = S.a('steel');
  let placed = 0;
  for (let i = 0; i < n && placed < 24; i++) {
    const p = (i + n - 1) % n;
    if (Math.abs(I.dx[p] * I.dz[i] - I.dz[p] * I.dx[i]) < 0.35 && I.len[p] < 12) continue;   // skip soft bends
    const px = I.x[i] - I.mx[i] * 0.4, pz = I.z[i] - I.mz[i] * 0.4;
    if (ctx.W.isRoad(px, pz)) continue;                 // (never in a carriageway: map faults f0065 / f0039, a busway station's roof post in the South East Busway)
    // ... nor in the carriageway the raster settles on later (src/osm/decks.js opens the roof's own cells: a bus bay /
    // driveway under the canopy, by the nearest road) - the F6 sweep's 6 "awning posts" in roads, 2026-10-24
    { const rd = ctx.W.nearestRoad(px, pz, 12, true, NR_POST); if (rd && rd.dist < rd.half + 0.3 && !(rd.road.bridge && rd.road.layer >= 1)) continue; }   // (+ 0.3: clear of the kerb)
    obox(P, px, pz, 1, 0, 0.12, 0.12, 0, yBot, 1, false);
    if (r.play && col) col.addCircle(px, pz, 0.18, yBot);
    placed++;
  }
}
