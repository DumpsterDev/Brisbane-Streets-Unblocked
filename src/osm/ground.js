// Real-Brisbane ground (OpenStreetMap, CBD + South Bank). Owner: ground. Contract: data/CONTRACT.md, look: data/REFERENCE.md.
//
//   import { buildGround } from './osm/ground.js';
//   const G = buildGround(W, scene, M, B);      // -> { updaters, water, stats, group, elevated, flatBridges, deckYAt }
//
// What it draws: footpath paving (0.12), carriageways (0.00) with kerbs + concrete gutters + the CBD's amber no-stopping
// line, lane markings, signalised crossings (two broken white lines + stop lines), zebras, kerb ramps with tactile pads,
// the Queen Street Mall / plazas / King George Square, parks, lawns, garden beds with shrubs, sand, park paths,
// the Brisbane River (animated water plane at -1.8) with retaining walls or riprap banks, ponds, walkable ped-bridge
// decks with railings and piers, flat road bridges (Victoria Bridge) and the elevated car decks (Riverside Expressway,
// Pacific Motorway, their ramps) with slabs, barriers and piers.
//
// How the flat ground is built (instead of earcut on each polygon; no overlaps, no z-fighting, no cracks):
//   every input area (land, road surface, flat road-bridge ribbons, lagoons, ped decks, mall, plazas, King George Square,
//   the South Bank precinct, cover, park-path ribbons) goes into ONE plane sweep. Each polygon uses nonzero winding and
//   one flag bit; each slab interval gets a single surface class from a priority table, and runs are merged vertically
//   into trapezoids, so the world becomes a planar partition. Every trapezoid side gets its neighbours' corners inserted,
//   so coplanar pieces share edges exactly (no T-junction sparkles). The class boundaries with a height change come out
//   of the same sweep as exact wall pieces: kerbs, retaining walls, riprap, pond walls, deck fascias, railings.
//
// Map data (c) OpenStreetMap contributors, ODbL.
import * as THREE from '../../vendor/three/three.module.js';
import { FOOT_Y, WATER_Y, LAGOON_FLOOR_Y, SIDE, CAR_TYPES, PED_TYPES, pointInRing, pointInPolyHoles, ringBBox, CITY_PASS } from './data.js';
import { PolyIndex, makeOpenWater } from './openwater.js';
import { overpassesOf, attachOverpass } from './overpass.js';
import { riverBridgesOf, CCB } from './riverbridges.js';
import { controlLines } from './regsigns.js';
import { VELO_RAMP, onVeloRamp, veloDeckY, veloSideY } from './veloramp.js';
import { DETAIL } from '../device.js';   // (phones: fewer garden shrubs and median plants, src/device.js)

// the median of the Grey St block (Tribune St to Vulture St, the street frame of src/greyblock.js)
function inGreyBlockMedian(x, z) {
  const dx = x + 47.3, dz = z - 1323.2, s = dx * 0.5354380379 + dz * 0.8445745127, t = dx * -0.8445745127 + dz * 0.5354380379;
  return s > 4 && s < 218 && t > -8 && t < 2;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ------------------------------------------------------------------ heights (m)
const LAG_WATER_Y = 0.0;          // pond / lagoon water surface
const DECK_UNDER = -0.75;         // walkable ped deck soffit (deck top = FOOT_Y)
const ROADW_UNDER = -1.0;         // flat road-bridge soffit (deck top = 0)
const BANK_FOOT = -3.5;           // retaining walls / riprap go down to here
const OV = 0.004;                 // geometric lift for decals (they also use polygonOffset)
const CHUNK = 750;                // local mesh chunk size (m): fewer draw calls than the 200 m Batcher for big flat ground
const GRADE = 0.055;              // elevated ramp grade
// The Story Bridge (outside the play area: scenery). Its real deck is ~30 m over the river on a steel cantilever truss
// (src/osm/landmarks.js); the generic ramp rule left it at 0-9 m. OSM ways, north (Petrie Bight cliff, z -796) to south
// (Kangaroo Point, z 131): the steel runs z -796..-354, main piers at -716 and -434 (282 m main span).
export const STORY = { ids: [575920451, 1154158840, 157480514], zN: -796, pierN: -716, pierS: -434, zS: -354, zEnd: 131, deck: 30, cliff: 16 };
export function storyDeckY(z) {
  const S = STORY;
  if (z <= S.pierN) return S.cliff + (S.deck - S.cliff) * Math.max(0, Math.min(1, (z - S.zN) / (S.pierN - S.zN)));
  if (z <= S.zS) return S.deck;
  return S.deck * Math.max(0, Math.min(1, (S.zEnd - z) / (S.zEnd - S.zS)));
}
// OSM draws the northern half as one straight segment: give the Story Bridge ways a point every ~20 m so the deck can
// follow its profile (new points get their own ids, so they connect to nothing).
export function densifyStoryBridge(W) {
  for (const r of W.roads || []) {
    if (!(STORY.ids.includes(r.id) || CCB.ids.includes(r.id)) || r._dense) continue;   // (and the Captain Cook Bridge: raiseCCB)
    const pts = [], nodes = [];
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20));
      for (let k = 0; k < n; k++) {
        pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
        nodes.push(k === 0 && r.nodes ? r.nodes[i] : 'story:' + r.id + ':' + i + ':' + k);
      }
    }
    pts.push(r.pts[r.pts.length - 1]); nodes.push(r.nodes ? r.nodes[r.nodes.length - 1] : 'story:' + r.id + ':end');
    r.pts = pts; r.nodes = nodes; r._dense = true;
  }
}

// ------------------------------------------------------------------ surface classes (planar partition)
const C_NONE = 0, C_ROAD = 1, C_ROADW = 2, C_DECKW = 3, C_LAGS = 4, C_LAGP = 5, C_MALL = 6, C_KGS = 7, C_PLAZA = 8, C_CLAY = 9,
  C_GARDEN = 10, C_GRASS = 11, C_GRASSD = 12, C_SAND = 13, C_PATH = 14, C_PAVER = 15, C_DECKL = 16, C_BRICK = 17;
const NC = 18;
export const GROUND_CLASSES = ['none', 'road', 'roadBridge', 'pedDeck', 'lagoon', 'pond', 'mall', 'kgs', 'plaza', 'clay', 'garden',
  'grass', 'grassDark', 'sand', 'path', 'paver', 'deckLand', 'brick'];
const LEVEL = new Float64Array(NC).fill(FOOT_Y);
LEVEL[C_NONE] = -100; LEVEL[C_ROAD] = 0; LEVEL[C_ROADW] = 0; LEVEL[C_LAGS] = LAGOON_FLOOR_Y; LEVEL[C_LAGP] = LAGOON_FLOOR_Y;
const PAVED = new Uint8Array(NC);
for (const c of [C_MALL, C_KGS, C_PLAZA, C_CLAY, C_PATH, C_PAVER, C_DECKL, C_BRICK]) PAVED[c] = 1;
const ONLAND12 = new Uint8Array(NC);   // classes at 0.12 on land (DECKW is 0.12 but over water)
for (const c of [C_MALL, C_KGS, C_PLAZA, C_CLAY, C_GARDEN, C_GRASS, C_GRASSD, C_SAND, C_PATH, C_PAVER, C_DECKL, C_BRICK]) ONLAND12[c] = 1;

// flag bits (one per input layer)
const B_L = 0, B_RG = 1, B_RF = 2, B_GS = 3, B_GP = 4, B_D = 5, B_M = 6, B_P = 7, B_K = 8, B_SB = 9, B_GAR = 10, B_GRS = 11,
  B_DRK = 12, B_SND = 13, B_PTH = 14, B_PARK = 15, B_HER = 16, B_HOLE = 17, NBITS = 18;

function classify(m) {
  const has = b => (m >> b) & 1;
  if (!has(B_L)) {                                  // over the river / outside the world
    if (has(B_HOLE)) return C_NONE;                 // a river bridge's raised span (riverBridgeMeshes draws it)
    if (has(B_RF)) return C_ROADW;                  // flat road bridge deck (Victoria Bridge busway ...)
    if (has(B_D)) return C_DECKW;                   // walkable ped deck
    return C_NONE;
  }
  if (has(B_GS) || has(B_GP)) return has(B_D) ? C_DECKL : has(B_GS) ? C_LAGS : C_LAGP;
  // King George Square is flush granite (OSM runs a driveway across it); its planters and lawns still show
  if (has(B_K)) return has(B_GAR) ? C_GARDEN : has(B_GRS) ? C_GRASS : C_KGS;
  if (has(B_RG) || has(B_RF)) return C_ROAD;
  if (has(B_M) || has(B_P)) {                       // mall / plazas: beds and lawns inside them show, a park around them does not
    if (has(B_GAR)) return C_GARDEN;
    if (has(B_GRS)) return has(B_PTH) ? C_PATH : C_GRASS;
    return has(B_M) ? C_MALL : has(B_SB) ? C_CLAY : C_PLAZA;
  }
  if (has(B_GAR) || has(B_GRS) || has(B_DRK) || has(B_SND) || has(B_PARK)) {
    if (has(B_PTH)) return C_PATH;
    if (has(B_GAR)) return C_GARDEN;
    if (has(B_SND)) return C_SAND;
    if (has(B_DRK)) return C_GRASSD;
    return C_GRASS;
  }
  return has(B_SB) ? C_CLAY : has(B_HER) ? C_BRICK : C_PAVER;      // heritage precinct: red brick herringbone
}
// f0033 (Botanic Gardens Riverwalk): the merged walkway outline (W.pedBridges, a union of the Riverwalk's ribbons) kept a
// sliver hole where two arms met - a 0.5 m x 17 m crack of "river" in the middle of the deck, and the deck fascia drew
// glass railings round it: an enclosure standing across the path. A walkway deck's hole that is small or thin is a seam
// of the union, not a void anyone built: filled (a real light-well / void is big and wide and stays).
const DECK_HOLE = { area: 60, thin: 1.5 };   // m^2 / m (2 x area / perimeter: the hole's mean width)
// (... or a hole the raster says is mostly NOT water - land or deck under it: the outlines' seam, however big, not a
//  void: the Coronation Dr riverwalk's 6 x 36 m 'pool' under the Riverside Expressway, map faults f0081 / f0082.
//  wetFrac(ring): the share of river / void cells inside the ring, when the caller has the raster)
function deckHolesFilled(poly, stats, wetFrac = null) {
  if (!poly || poly.length < 2) return poly;
  const out = [poly[0]];
  for (let h = 1; h < poly.length; h++) {
    const r = poly[h]; if (!r || r.length < 3) continue;
    let a = 0, per = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) { a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; per += Math.hypot(r[i][0] - r[j][0], r[i][1] - r[j][1]); }
    a = Math.abs(a) / 2;
    if (a < DECK_HOLE.area || 2 * a / (per || 1) < DECK_HOLE.thin) { if (stats) stats.deckSeamHolesFilled = (stats.deckSeamHolesFilled || 0) + 1; continue; }
    if (wetFrac && a < 600 && wetFrac(r) <= 0.6) { if (stats) { stats.deckSeamHolesFilled = (stats.deckSeamHolesFilled || 0) + 1; (stats.deckDryHolesFilledAt ||= []).push([Math.round(r[0][0]), Math.round(r[0][1]), Math.round(a)]); } continue; }
    out.push(r);
  }
  return out;
}
// a deck edge (x, z) whose outside (outward normal n) is drawn ground again 1, 2 and 3 m out - another walkway deck, a
// flat road deck or land (covered(x, z): the polygons, not the 1 m raster, which runs past a deck's drawn edge over the
// water): a seam between two outlines, not a drop
export function deckSeam(x, z, nx, nz, covered) {
  for (const d of [1, 2, 3]) if (!covered(x + nx * d, z + nz * d)) return false;
  return true;
}
const TABLE = new Uint8Array(1 << NBITS);
for (let m = 0; m < TABLE.length; m++) TABLE[m] = classify(m);

// wall types between two classes of different level
const WT_KERB = 1, WT_KERB_RAIL = 2, WT_BANK = 3, WT_BANK_ROAD = 4, WT_FASCIA_ROAD = 5, WT_FASCIA_DECK = 6, WT_BASIN = 7;
const WALLT = new Uint8Array(NC * NC);
for (let a = 0; a < NC; a++) for (let b = 0; b < NC; b++) {
  if (a === b || LEVEL[a] === LEVEL[b]) continue;
  const lo = LEVEL[a] < LEVEL[b] ? a : b, hi = lo === a ? b : a;
  let t = 0;
  if (lo === C_NONE) t = hi === C_ROAD ? WT_BANK_ROAD : hi === C_ROADW ? WT_FASCIA_ROAD : hi === C_DECKW ? WT_FASCIA_DECK : WT_BANK;
  else if (lo === C_LAGS || lo === C_LAGP) t = WT_BASIN;
  else if (lo === C_ROAD || lo === C_ROADW) t = hi === C_DECKW ? WT_KERB_RAIL : WT_KERB;
  WALLT[a * NC + b] = t;
}

// ------------------------------------------------------------------ materials
// Local ground meshes use these store keys; each maps to a shared M material or a local one (see localMaterials()).
const TILE_DEF = { asphalt: 8, paver: 3, mall: 4, grass: 6, sand: 4, concrete: 3, kerb: 2, rock: 4, darkConcrete: 3, sandstoneDark: 3,
  tactile: 0.3, white: 2, chrome: 2, steel: 2, glass: 2, lagoon: 8 };
function tileOf(M, key) {
  const m = M[key], t = m && m.userData && m.userData.tileM;
  return t > 0 ? t : (TILE_DEF[key] || 3);
}
const VC_KEYS = new Set(['ovA', 'ovB', 'vcWall']);

function localMaterials(M, stats) {
  const L = {};
  const need = (k, fb) => { if (M[k]) return M[k]; stats.missingMaterials.push(k); return fb || new THREE.MeshLambertMaterial({ color: 0x9a9a96 }); };
  const tint = (base, hex, extra) => {
    const m = base.clone();
    m.color = (m.color ? m.color.clone() : new THREE.Color(1, 1, 1)).multiply(new THREE.Color(hex));
    if (extra) Object.assign(m, extra);
    return m;
  };
  const off = (m, f, u) => { m.polygonOffset = true; m.polygonOffsetFactor = f; m.polygonOffsetUnits = u; return m; };
  for (const k of ['asphalt', 'paver', 'mall', 'grass', 'sand', 'concrete', 'lagoon']) L[k] = need(k);
  // South Bank pavers: a warm grey-brown. Street View at the Cultural Forecourt / Wheel / Stanley St Plaza reads #736a5e -
  // #a69d8d (median ~#8d8275); the old 0xc49a86 tint (REFERENCE's #94725f) rendered them pink-red terracotta
  L.clay = tint(L.paver, 0xbbb0a6);
  L.brick = tint(L.paver, 0xb57d6e);         // Ann St / Central Station heritage brick (REFERENCE #8c5f4f)
  L.grassDark = tint(L.grass, 0x9aa792);      // wood / scrub understorey
  L.mulch = M.mulch || tint(L.sand, 0x7a5642);   // garden beds: the photo bark-mulch set (a tinted sand read as flat terracotta)
  L.lagFloor = new THREE.MeshLambertMaterial({ color: 0xcfe2d9 });
  L.pondWater = new THREE.MeshStandardMaterial({ color: 0x3f4a2f, roughness: 0.12, metalness: 0.0, transparent: true, opacity: 0.86 });
  L.pondFloor = new THREE.MeshLambertMaterial({ color: 0x2f3524 });
  L.vcWall = new THREE.MeshLambertMaterial({ vertexColors: true });
  L.ovA = off(new THREE.MeshLambertMaterial({ vertexColors: true }), -1, -2);       // gutters, kerb tops, ramps, rims, bus red
  L.ovB = off(new THREE.MeshLambertMaterial({ vertexColors: true }), -2, -6);       // paint on top: lines, pads, covers
  const tac = need('tactile');
  L.ovTactile = off(tac.clone(), -2, -6);
  // CBD tactile pads are charcoal on the light granite (REFERENCE "top 10 #1"); keep the material's dome normal map
  L.ovTactileDark = off(new THREE.MeshLambertMaterial({ color: 0x3c3f44, normalMap: tac.normalMap || null }), -2, -6);
  L.ovPatch = off(tint(L.asphalt, 0xb2b0ac), -1, -2);                             // darker asphalt patch repairs (subtle: street check reviewers read the old dark ones as holes)
  for (const k in L) if (L[k] && L[k] !== M[k] && L[k].name === '') L[k].name = 'ground_' + k;   // never rename shared M materials
  return L;
}
const TILE_OF_LOCAL = { clay: 'paver', brick: 'paver', grassDark: 'grass', mulch: 'mulch', ovPatch: 'asphalt', lagFloor: 'sand', pondFloor: 'sand', pondWater: 'lagoon' };

// ------------------------------------------------------------------ geometry accumulation (typed arrays, merged per key + chunk)
// (drop: the baked city - src/stream/hook.js DropBatcher. The ground's triangles are in the bake, so only how many there
//  are is kept (the batches the Batcher is given, the meshes whose materials the bake draws with); ~600 MB of the
//  phones' loading garbage was these growing arrays, 2026-10-18)
class DropGeo {
  constructor(vc) { this.vc = vc; this.n = 0; this.r = 1; this.g = 1; this.b = 1; this.drop = true; }
  col(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  v() { this.n++; }
  vt() { this.n++; }
  toBuffer() { return new THREE.BufferGeometry(); }
}
class Geo {
  constructor(vc) { this.vc = vc; this.n = 0; this.cap = 0; this.P = null; this.N = null; this.U = null; this.C = null; this.r = 1; this.g = 1; this.b = 1; this.grow(256); }
  grow(min) {
    let c = Math.max(256, this.cap);
    while (c < min) c *= 2;
    const P = new Float32Array(c * 3), N = new Float32Array(c * 3), U = new Float32Array(c * 2), C = this.vc ? new Float32Array(c * 3) : null;
    if (this.n) { P.set(this.P.subarray(0, this.n * 3)); N.set(this.N.subarray(0, this.n * 3)); U.set(this.U.subarray(0, this.n * 2)); if (C) C.set(this.C.subarray(0, this.n * 3)); }
    this.P = P; this.N = N; this.U = U; this.C = C; this.cap = c;
  }
  col(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  v(x, y, z, nx, ny, nz, u, w) {
    if (this.n === this.cap) this.grow(this.cap * 2);
    const i = this.n++, i3 = i * 3;
    this.P[i3] = x; this.P[i3 + 1] = y; this.P[i3 + 2] = z;
    this.N[i3] = nx; this.N[i3 + 1] = ny; this.N[i3 + 2] = nz;
    this.U[i * 2] = u; this.U[i * 2 + 1] = w;
    if (this.C) { this.C[i3] = this.r; this.C[i3 + 1] = this.g; this.C[i3 + 2] = this.b; }
  }
  // world-space UV exactly like kit.js worldUV()
  vt(x, y, z, nx, ny, nz, tile) {
    let u, w;
    if (ny > 0.7 || ny < -0.7) { u = x / tile; w = -z / tile; }
    else if (Math.abs(nx) > Math.abs(nz)) { u = -Math.sign(nx) * z / tile; w = y / tile; }
    else { u = Math.sign(nz) * x / tile; w = y / tile; }
    this.v(x, y, z, nx, ny, nz, u, w);
  }
  toBuffer() {
    const g = new THREE.BufferGeometry(), n = this.n;
    g.setAttribute('position', new THREE.BufferAttribute(this.P.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.N.slice(0, n * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.U.slice(0, n * 2), 2));
    if (this.C) g.setAttribute('color', new THREE.BufferAttribute(this.C.slice(0, n * 3), 3));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}
class Store {
  constructor(vcKeys, drop = false) { this.map = new Map(); this.vcKeys = vcKeys; this._k = null; this._c = 0; this._g = null; this.drop = drop; }
  at(key, x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK), c = cx * 100003 + cz;
    if (key === this._k && c === this._c) return this._g;
    const ck = key + '|' + cx + '|' + cz;
    let g = this.map.get(ck);
    if (!g) { g = this.drop ? new DropGeo(this.vcKeys.has(key)) : new Geo(this.vcKeys.has(key)); g.key = key; this.map.set(ck, g); }
    this._k = key; this._c = c; this._g = g;
    return g;
  }
}

// flat triangle in the plane y, facing up (up=true) or down; (x,z) winding fixed automatically
function triFlat(g, ax, az, bx, bz, cx, cz, y, up, tile, us = 1) {
  const o = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  if (!(Math.abs(o) > 1e-10)) return 0;
  const ny = up ? 1 : -1, k = 1 / (tile * us);
  if ((o > 0) !== up) { const tx = bx, tz = bz; bx = cx; bz = cz; cx = tx; cz = tz; }
  g.v(ax, y, az, 0, ny, 0, ax * k, -az * k);
  g.v(bx, y, bz, 0, ny, 0, bx * k, -bz * k);
  g.v(cx, y, cz, 0, ny, 0, cx * k, -cz * k);
  return 1;
}
// general triangle, normal from winding, flipped to agree with the hint (hx,hy,hz) when given
function tri3(g, ax, ay, az, bx, by, bz, cx, cy, cz, tile, hx = 0, hy = 0, hz = 0) {
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  if (!(l > 1e-12)) return 0;
  nx /= l; ny /= l; nz /= l;
  if (nx * hx + ny * hy + nz * hz < 0) { nx = -nx; ny = -ny; nz = -nz; g.vt(ax, ay, az, nx, ny, nz, tile); g.vt(cx, cy, cz, nx, ny, nz, tile); g.vt(bx, by, bz, nx, ny, nz, tile); }
  else { g.vt(ax, ay, az, nx, ny, nz, tile); g.vt(bx, by, bz, nx, ny, nz, tile); g.vt(cx, cy, cz, nx, ny, nz, tile); }
  return 1;
}
// quad A B C D (any winding) with a facing hint
function quad3(g, A, B, C, D, tile, hx, hy, hz) {
  return tri3(g, A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], tile, hx, hy, hz) + tri3(g, A[0], A[1], A[2], C[0], C[1], C[2], D[0], D[1], D[2], tile, hx, hy, hz);
}
// vertical wall from (x0,z0) to (x1,z1), y from yb to yt (per end), facing the horizontal normal (nx,nz)
function wall(g, x0, z0, x1, z1, yb0, yt0, yb1, yt1, nx, nz, tile) {
  return quad3(g, [x0, yb0, z0], [x1, yb1, z1], [x1, yt1, z1], [x0, yt0, z0], tile, nx, 0, nz);
}
// flat band (quad) in plane y from segment P0-P1 to the same segment shifted by (ox,oz)
function band(g, x0, z0, x1, z1, ox, oz, y, tile = 1) {
  return triFlat(g, x0, z0, x1, z1, x1 + ox, z1 + oz, y, true, tile) + triFlat(g, x0, z0, x1 + ox, z1 + oz, x0 + ox, z0 + oz, y, true, tile);
}
// oriented box: centre segment A->B (horizontal), half width hw, from y0 to y1
function boxAlong(g, ax, az, bx, bz, y0, y1, hw, tile = 2, top = true) {
  const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
  if (!(l > 1e-6)) return 0;
  const px = -dz / l * hw, pz = dx / l * hw, ux = dx / l, uz = dz / l;
  const a0 = [ax + px, az + pz], a1 = [ax - px, az - pz], b0 = [bx + px, bz + pz], b1 = [bx - px, bz - pz];
  let n = 0;
  n += wall(g, a0[0], a0[1], b0[0], b0[1], y0, y1, y0, y1, px, pz, tile);
  n += wall(g, a1[0], a1[1], b1[0], b1[1], y0, y1, y0, y1, -px, -pz, tile);
  n += wall(g, a0[0], a0[1], a1[0], a1[1], y0, y1, y0, y1, -ux, -uz, tile);
  n += wall(g, b0[0], b0[1], b1[0], b1[1], y0, y1, y0, y1, ux, uz, tile);
  n += quad3(g, [a0[0], y1, a0[1]], [b0[0], y1, b0[1]], [b1[0], y1, b1[1]], [a1[0], y1, a1[1]], tile, 0, 1, 0);
  return n;
}
// sloped beam (rails that follow a ramp): A(x,y,z) -> B(x,y,z), square section s
function beam3(g, ax, ay, az, bx, by, bz, s, tile = 2) {
  const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
  if (!(l > 1e-6)) return 0;
  const px = -dz / l * s * 0.5, pz = dx / l * s * 0.5, h = s * 0.5;
  const P = (x, y, z, sx, sy) => [x + px * sx, y + h * sy, z + pz * sx];
  const A = [P(ax, ay, az, 1, 1), P(ax, ay, az, -1, 1), P(ax, ay, az, -1, -1), P(ax, ay, az, 1, -1)];
  const Bq = [P(bx, by, bz, 1, 1), P(bx, by, bz, -1, 1), P(bx, by, bz, -1, -1), P(bx, by, bz, 1, -1)];
  const hints = [[0, 1, 0], [-px, 0, -pz], [0, -1, 0], [px, 0, pz]];
  let n = 0;
  for (let i = 0; i < 4; i++) { const j = (i + 1) & 3; n += quad3(g, A[i], A[j], Bq[j], Bq[i], tile, hints[i][0], hints[i][1], hints[i][2]); }
  return n;
}
function post(g, x, z, y0, y1, s, tile = 2, top = true) { return boxAlong(g, x - s / 2, z, x + s / 2, z, y0, y1, s / 2, tile, top); }   // (top false: the cap is hidden inside a rail)
function cylY(g, x, z, r, y0, y1, seg, tile = 3) {
  let n = 0;
  for (let i = 0; i < seg; i++) {
    const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2, am = (a0 + a1) / 2;
    const x0 = x + Math.cos(a0) * r, z0 = z + Math.sin(a0) * r, x1 = x + Math.cos(a1) * r, z1 = z + Math.sin(a1) * r;
    n += wall(g, x0, z0, x1, z1, y0, y1, y0, y1, Math.cos(am), Math.sin(am), tile);
  }
  return n;
}
function disc(g, x, z, r, y, seg, tile = 1) {
  let n = 0;
  for (let i = 0; i < seg; i++) {
    const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
    n += triFlat(g, x, z, x + Math.cos(a0) * r, z + Math.sin(a0) * r, x + Math.cos(a1) * r, z + Math.sin(a1) * r, y, true, tile);
  }
  return n;
}
// oriented flat rectangle centred at (cx,cz), axis (ux,uz) with half length hl, half width hw
function rect(g, cx, cz, ux, uz, hl, hw, y, tile = 1) {
  const px = -uz, pz = ux;
  const ax = cx - ux * hl - px * hw, az = cz - uz * hl - pz * hw, bx = cx + ux * hl - px * hw, bz = cz + uz * hl - pz * hw;
  return band(g, ax, az, bx, bz, px * 2 * hw, pz * 2 * hw, y, tile);
}

// ------------------------------------------------------------------ deterministic randomness
function hash32(a, b = 0) {
  let h = (Math.floor(a) % 4294967296) ^ Math.imul((b | 0) + 0x632be5ab, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ------------------------------------------------------------------ polylines / rings
// Offset a polyline sideways by `off` (+ = left of travel: left(d) = (dz, -dx) with x east, z south), mitred joins.
function offsetLine(pts, off, closed = false) {
  const n = pts.length, o = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const ip = i > 0 ? i - 1 : closed ? n - 1 : -1, inx = i < n - 1 ? i + 1 : closed ? 0 : -1;
    let dxa = 0, dza = 0, dxb = 0, dzb = 0;
    if (ip >= 0) { dxa = pts[i][0] - pts[ip][0]; dza = pts[i][1] - pts[ip][1]; const l = Math.hypot(dxa, dza) || 1; dxa /= l; dza /= l; }
    if (inx >= 0) { dxb = pts[inx][0] - pts[i][0]; dzb = pts[inx][1] - pts[i][1]; const l = Math.hypot(dxb, dzb) || 1; dxb /= l; dzb /= l; }
    if (ip < 0) { dxa = dxb; dza = dzb; }
    if (inx < 0) { dxb = dxa; dzb = dza; }
    let nx = dza + dzb, nz = -dxa - dxb;
    const l = Math.hypot(nx, nz);
    if (l < 1e-9) { nx = dzb; nz = -dxb; } else { nx /= l; nz /= l; }
    const c = nx * dzb - nz * dxb;               // cos of the half angle
    const s = off / Math.max(0.4, c);
    o[2 * i] = pts[i][0] + nx * s; o[2 * i + 1] = pts[i][1] + nz * s;
  }
  return o;
}
function cumLen(pts) {
  const S = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) S[i] = S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return S;
}
// point + unit direction at arc length s
function atLen(pts, S, s, out) {
  const n = pts.length;
  let i = 1;
  while (i < n - 1 && S[i] < s) i++;
  const l = S[i] - S[i - 1] || 1, t = Math.min(1, Math.max(0, (s - S[i - 1]) / l));
  const a = pts[i - 1], b = pts[i];
  out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = (b[0] - a[0]) / l; out[3] = (b[1] - a[1]) / l; out[4] = i - 1; out[5] = t;
  return out;
}
// polyline offset with a per-vertex distance (mitred like offsetLine)
// the offset of a deck's outline, mitred at its ends with the one deck that carries straight on there (if any): two
// ways' barriers meeting at an angle at a node met with a wedge-shaped gap, both ends square-cut (map fault f0047)
function carryOn(r, i, at) {
  const id = r.nodes && r.nodes[i], on = id != null ? at.get(id) : null;
  if (!on || on.length !== 2) return null;
  const q = on[0] === r ? on[1] : on[0], qn = q.nodes, qi = qn ? qn.indexOf(id) : -1;
  if (qi === 0 && q.pts.length > 1) return q.pts[1];
  if (qn && qi === qn.length - 1 && q.pts.length > 1) return q.pts[q.pts.length - 2];
  return null;
}
function offsetDeck(r, off, at) {
  const pts = r.pts, n = pts.length, a = carryOn(r, 0, at), b = carryOn(r, n - 1, at);
  if (!a && !b) return offsetLine(pts, off);
  const o = offsetLine([...(a ? [a] : []), ...pts, ...(b ? [b] : [])], off);
  return a ? o.slice(2, 2 + 2 * n) : o.slice(0, 2 * n);
}
function offsetLineVar(pts, offs) {
  const n = pts.length, o = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    let dxa = 0, dza = 0, dxb = 0, dzb = 0;
    if (i > 0) { dxa = pts[i][0] - pts[i - 1][0]; dza = pts[i][1] - pts[i - 1][1]; const l = Math.hypot(dxa, dza) || 1; dxa /= l; dza /= l; }
    if (i < n - 1) { dxb = pts[i + 1][0] - pts[i][0]; dzb = pts[i + 1][1] - pts[i][1]; const l = Math.hypot(dxb, dzb) || 1; dxb /= l; dzb /= l; }
    if (i === 0) { dxa = dxb; dza = dzb; }
    if (i === n - 1) { dxb = dxa; dzb = dza; }
    let nx = dza + dzb, nz = -dxa - dxb;
    const l = Math.hypot(nx, nz);
    if (l < 1e-9) { nx = dzb; nz = -dxb; } else { nx /= l; nz /= l; }
    const s = offs[i] / Math.max(0.4, nx * dzb - nz * dxb);
    o[2 * i] = pts[i][0] + nx * s; o[2 * i + 1] = pts[i][1] + nz * s;
  }
  return o;
}
// flat road bridge deck: over water each side widens (up to 8 m) until it meets the walkway deck beside it
function flatDeckRing(r, pedIdx, overWater) {
  const pts = r.pts, n = pts.length, hw = r.w / 2, L = new Float64Array(n), R = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = hw; R[i] = hw;
    const [x, z] = pts[i];
    if (!overWater(x, z)) continue;
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const lx = (b[1] - a[1]) / dl, lz = -(b[0] - a[0]) / dl;
    for (const side of [1, -1]) {
      for (let d = hw; d <= hw + 8; d += 0.25) {
        if (pedIdx.has(x + lx * side * d, z + lz * side * d)) { if (side > 0) L[i] = d + 0.1; else R[i] = d + 0.1; break; }
      }
    }
  }
  const A = offsetLineVar(pts, L), Bq = offsetLineVar(pts, Array.from(R, v => -v)), ring = [];
  for (let i = 0; i < n; i++) ring.push([A[2 * i], A[2 * i + 1]]);
  for (let i = n - 1; i >= 0; i--) ring.push([Bq[2 * i], Bq[2 * i + 1]]);
  return ring;
}
function ribbonRing(pts, half) {
  const L = offsetLine(pts, half), R = offsetLine(pts, -half), n = pts.length, ring = [];
  for (let i = 0; i < n; i++) ring.push([L[2 * i], L[2 * i + 1]]);
  for (let i = n - 1; i >= 0; i--) ring.push([R[2 * i], R[2 * i + 1]]);
  return ring;
}
function signedArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
}
// grow a ring outwards by d (mitred)
function growRing(ring, d) {
  const o = offsetLine(ring, signedArea(ring) > 0 ? d : -d, true), out = [];
  for (let i = 0; i < ring.length; i++) out.push([o[2 * i], o[2 * i + 1]]);
  return out;
}
function simplifyPts(pts, tol) {       // Douglas-Peucker, keeps ends
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    const ax = pts[a][0], az = pts[a][1], dx = pts[b][0] - ax, dz = pts[b][1] - az, l2 = dx * dx + dz * dz;
    let best = -1, bd = tol * tol;
    for (let i = a + 1; i < b; i++) {
      let t = l2 > 0 ? ((pts[i][0] - ax) * dx + (pts[i][1] - az) * dz) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - pts[i][0], ez = az + dz * t - pts[i][1], d2 = ex * ex + ez * ez;
      if (d2 > bd) { bd = d2; best = i; }
    }
    if (best > 0) { keep[best] = 1; st.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// polygon list with a coarse grid for point queries: polys = [[outer, hole...], ...]
// (PolyIndex: src/osm/openwater.js, shared with the online room)

// ------------------------------------------------------------------ growable typed vectors
class IVec { constructor(n = 1024) { this.a = new Int32Array(n); this.n = 0; } push(v) { if (this.n === this.a.length) { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; } }
class FVec { constructor(n = 1024) { this.a = new Float64Array(n); this.n = 0; } push(v) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; } }

// ------------------------------------------------------------------ ring hygiene
function cleanRing(ring, stats) {
  if (!ring || ring.length < 3) { stats.badRings++; return null; }
  const xs = [], zs = [];
  for (const p of ring) {
    if (!p) continue;
    const x = +p[0], z = +p[1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) { stats.badRings++; return null; }
    const m = xs.length;
    if (m && Math.abs(xs[m - 1] - x) < 1e-7 && Math.abs(zs[m - 1] - z) < 1e-7) continue;
    xs.push(x); zs.push(z);
  }
  while (xs.length > 1 && Math.abs(xs[0] - xs[xs.length - 1]) < 1e-7 && Math.abs(zs[0] - zs[zs.length - 1]) < 1e-7) { xs.pop(); zs.pop(); }
  if (xs.length < 3) { stats.badRings++; return null; }
  let a = 0;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) a += xs[j] * zs[i] - xs[i] * zs[j];
  a *= 0.5;
  if (!(Math.abs(a) > 1e-4)) { stats.badRings++; return null; }
  return { x: Float64Array.from(xs), z: Float64Array.from(zs), n: xs.length, area: a };
}
function orient(r, positive) {
  if ((r.area > 0) !== positive) { r.x.reverse(); r.z.reverse(); r.area = -r.area; }
  return r;
}

// ------------------------------------------------------------------ edge intersections (uniform grid), returns the z of each crossing
function crossingZs(X0, Z0, X1, Z1, nE) {
  const out = new FVec(4096);
  if (!nE) return out;
  let gx0 = Infinity, gz0 = Infinity, gx1 = -Infinity, gz1 = -Infinity;
  for (let e = 0; e < nE; e++) {
    const a = Math.min(X0[e], X1[e]), b = Math.max(X0[e], X1[e]);
    if (a < gx0) gx0 = a; if (b > gx1) gx1 = b; if (Z0[e] < gz0) gz0 = Z0[e]; if (Z1[e] > gz1) gz1 = Z1[e];
  }
  const CELL = 32, GW = Math.floor((gx1 - gx0) / CELL) + 1, GH = Math.floor((gz1 - gz0) / CELL) + 1;
  const cnt = new Int32Array(GW * GH + 1);
  const range = (e, f) => {
    const i0 = Math.floor((Math.min(X0[e], X1[e]) - gx0) / CELL), i1 = Math.floor((Math.max(X0[e], X1[e]) - gx0) / CELL);
    const j0 = Math.floor((Z0[e] - gz0) / CELL), j1 = Math.floor((Z1[e] - gz0) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(j * GW + i);
  };
  for (let e = 0; e < nE; e++) range(e, c => cnt[c + 1]++);
  for (let c = 0; c < GW * GH; c++) cnt[c + 1] += cnt[c];
  const fill = cnt.slice(), list = new Int32Array(cnt[GW * GH]);
  for (let e = 0; e < nE; e++) range(e, c => { list[fill[c]++] = e; });
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const c = j * GW + i, s = cnt[c], t = cnt[c + 1];
    if (t - s < 2) continue;
    const cx0 = gx0 + i * CELL, cz0 = gz0 + j * CELL;
    for (let p = s; p < t; p++) {
      const a = list[p], ax = X0[a], az = Z0[a], rx = X1[a] - ax, rz = Z1[a] - az;
      const amin = Math.min(ax, X1[a]), amax = Math.max(ax, X1[a]);
      for (let q = p + 1; q < t; q++) {
        const b = list[q];
        if (Z0[b] >= Z1[a] || Z1[b] <= Z0[a]) continue;
        if (Math.max(X0[b], X1[b]) <= amin || Math.min(X0[b], X1[b]) >= amax) continue;
        const bx = X0[b], bz = Z0[b], sx = X1[b] - bx, sz = Z1[b] - bz;
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-12) continue;
        const qx = bx - ax, qz = bz - az;
        const ta = (qx * sz - qz * sx) / den, tb = (qx * rz - qz * rx) / den;
        if (!(ta > 1e-9 && ta < 1 - 1e-9 && tb > 1e-9 && tb < 1 - 1e-9)) continue;
        const ix = ax + rx * ta, iz = az + rz * ta;
        if (ix < cx0 || ix >= cx0 + CELL || iz < cz0 || iz >= cz0 + CELL) continue;   // counted once, in its own cell
        out.push(iz);
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ the plane sweep -> trapezoids + wall pieces
// PL: [{bit, rings:[{x,z,n}]}]; outer rings positive area, holes negative; nonzero winding per polygon.
function sweepPartition(PL, stats) {
  const t0 = now();
  let nE = 0;
  for (const p of PL) for (const r of p.rings) nE += r.n;
  const X0 = new Float64Array(nE), Z0 = new Float64Array(nE), X1 = new Float64Array(nE), Z1 = new Float64Array(nE), SL = new Float64Array(nE);
  const DIR = new Int8Array(nE), EP = new Int32Array(nE);
  let m = 0;
  for (let pi = 0; pi < PL.length; pi++) for (const r of PL[pi].rings) {
    const xs = r.x, zs = r.z, n = r.n;
    for (let i = 0; i < n; i++) {
      const j = i + 1 === n ? 0 : i + 1;
      let ax = xs[i], az = zs[i], bx = xs[j], bz = zs[j];
      if (az === bz) continue;                        // horizontal edges bound no slab
      let d = 1;
      if (az > bz) { d = -1; let t = ax; ax = bx; bx = t; t = az; az = bz; bz = t; }
      X0[m] = ax; Z0[m] = az; X1[m] = bx; Z1[m] = bz; SL[m] = (bx - ax) / (bz - az); DIR[m] = d; EP[m] = pi; m++;
    }
  }
  nE = m;
  // identical edges (tile seams, shared borders) share one id so neighbours agree on corners
  const CAN = new Int32Array(nE);
  {
    const cm = new Map();
    for (let e = 0; e < nE; e++) {
      const k = X0[e] + ',' + Z0[e] + ',' + X1[e] + ',' + Z1[e];
      const c = cm.get(k);
      if (c === undefined) { cm.set(k, e); CAN[e] = e; } else CAN[e] = c;
    }
  }
  const xAt = (e, z) => z === Z0[e] ? X0[e] : z === Z1[e] ? X1[e] : X0[e] + (z - Z0[e]) * SL[e];
  // events: every vertex z and every crossing z
  const ix = crossingZs(X0, Z0, X1, Z1, nE);
  const ZA = new Float64Array(2 * nE + ix.n);
  ZA.set(Z0.subarray(0, nE)); ZA.set(Z1.subarray(0, nE), nE); ZA.set(ix.a.subarray(0, ix.n), 2 * nE);
  ZA.sort();
  let nZ = 0;
  for (let i = 0; i < ZA.length; i++) if (nZ === 0 || ZA[i] !== ZA[nZ - 1]) ZA[nZ++] = ZA[i];
  const Z = ZA.slice(0, nZ);
  stats.edges = nE; stats.edgeCrossings = ix.n; stats.events = nZ;
  stats.ms.sweepPrep = +(now() - t0).toFixed(1);

  const t1 = now();
  const order = new Int32Array(nE);
  for (let i = 0; i < nE; i++) order[i] = i;
  order.sort((a, b) => Z0[a] - Z0[b]);
  const act = new Int32Array(nE), XM = new Float64Array(nE);
  let na = 0, nextIn = 0;
  const WND = new Int32Array(PL.length), PF = new Int32Array(PL.length);
  for (let i = 0; i < PL.length; i++) PF[i] = PL[i].bit;
  const CNT = new Int32Array(NBITS);
  let rcap = 2048;
  let cLe = new Int32Array(rcap), cRe = new Int32Array(rcap), cC = new Int32Array(rcap), nc = 0;
  let pLe = new Int32Array(rcap), pRe = new Int32Array(rcap), pC = new Int32Array(rcap), np = 0;
  const T = new IVec(1 << 17);                 // trapezoids: le, re, cls, k0, k1 (canonical edges, Z indices)
  const OPEN = new Int32Array(nE), STAMP = new Int32Array(nE).fill(-9);
  const WV = new IVec(1 << 15);                // wall pieces along edges: edge, left cls, right cls, k0, k1
  const WOPEN = new Int32Array(nE), WSTAMP = new Int32Array(nE).fill(-9);
  const HF = new FVec(1 << 12), HI = new IVec(1 << 12);   // horizontal wall pieces: x0,x1 | k, below cls, above cls

  const pushRun = (le, re, c) => {
    if (nc === rcap) {
      rcap *= 2;
      const g = a => { const b = new Int32Array(rcap); b.set(a); return b; };
      cLe = g(cLe); cRe = g(cRe); cC = g(cC); pLe = g(pLe); pRe = g(pRe); pC = g(pC);
    }
    cLe[nc] = CAN[le]; cRe[nc] = CAN[re]; cC[nc] = c; nc++;
  };
  const addWall = (e, a, b, k) => {
    if (!WALLT[a * NC + b]) return;
    const t = WOPEN[e] - 1;
    if (t >= 0 && WSTAMP[e] === k - 1 && WV.a[t * 5 + 1] === a && WV.a[t * 5 + 2] === b) { WV.a[t * 5 + 4] = k + 1; WSTAMP[e] = k; return; }
    const i = WV.n / 5;
    WV.push(e); WV.push(a); WV.push(b); WV.push(k); WV.push(k + 1);
    WOPEN[e] = i + 1; WSTAMP[e] = k;
  };
  let lastH = -1;
  const hBoundary = (k) => {
    if (np === nc) {
      let same = true;
      for (let i = 0; i < nc; i++) if (pLe[i] !== cLe[i] || pRe[i] !== cRe[i] || pC[i] !== cC[i]) { same = false; break; }
      if (same) return;
    }
    const z = Z[k];
    const nbp = np ? np + 1 : 0, nbc = nc ? nc + 1 : 0;
    const bpP = i => i === 0 ? xAt(pLe[0], z) : xAt(pRe[i - 1], z);
    const bpC = i => i === 0 ? xAt(cLe[0], z) : xAt(cRe[i - 1], z);
    let ip = 0, ic = 0, clsP = C_NONE, clsC = C_NONE, pos = NaN;
    lastH = -1;
    while (ip < nbp || ic < nbc) {
      const xp = ip < nbp ? bpP(ip) : Infinity, xc = ic < nbc ? bpC(ic) : Infinity, x = xp < xc ? xp : xc;
      if (x > pos + 1e-6 && clsP !== clsC && WALLT[clsP * NC + clsC]) {
        if (lastH >= 0 && HF.a[lastH * 2 + 1] === pos && HI.a[lastH * 3 + 1] === clsP && HI.a[lastH * 3 + 2] === clsC) HF.a[lastH * 2 + 1] = x;
        else { lastH = HF.n / 2; HF.push(pos); HF.push(x); HI.push(k); HI.push(clsP); HI.push(clsC); }
      }
      pos = x;
      if (xp === x) { clsP = ip < np ? pC[ip] : C_NONE; ip++; }
      if (xc === x) { clsC = ic < nc ? cC[ic] : C_NONE; ic++; }
    }
  };

  for (let k = 0; k < nZ; k++) {
    nc = 0;
    if (k < nZ - 1) {
      const zA = Z[k], zM = (zA + Z[k + 1]) * 0.5;
      let w = 0;
      for (let i = 0; i < na; i++) { const e = act[i]; if (Z1[e] > zA) act[w++] = e; }
      na = w;
      while (nextIn < nE && Z0[order[nextIn]] <= zA) act[na++] = order[nextIn++];
      for (let i = 0; i < na; i++) { const e = act[i]; XM[e] = X0[e] + (zM - Z0[e]) * SL[e]; }
      for (let i = 1; i < na; i++) {                      // insertion sort: the order barely changes between slabs
        const e = act[i], x = XM[e];
        let j = i - 1;
        while (j >= 0 && XM[act[j]] > x) { act[j + 1] = act[j]; j--; }
        act[j + 1] = e;
      }
      let mask = 0, curCls = -1, curLe = -1, lastRe = -1;
      for (let i = 0; i < na; i++) {
        const e = act[i], p = EP[e], w0 = WND[p], w1 = w0 + DIR[e];
        WND[p] = w1;
        if ((w0 === 0) !== (w1 === 0)) {
          const f = PF[p];
          if (w1 !== 0) { if (CNT[f]++ === 0) mask |= 1 << f; } else if (--CNT[f] === 0) mask &= ~(1 << f);
        }
        if (i === na - 1) break;
        const e2 = act[i + 1];
        if (XM[e2] - XM[e] <= 1e-9) continue;             // zero-width interval between coincident edges
        const c = TABLE[mask];
        // a new run starts on the SAME edge the previous one ended on (coincident edges share corners -> no T-junctions)
        if (c !== curCls) { if (curCls !== -1) pushRun(curLe, lastRe, curCls); curCls = c; curLe = lastRe !== -1 ? lastRe : e; }
        lastRe = e2;
      }
      if (curCls !== -1) pushRun(curLe, lastRe, curCls);
      for (let i = 0; i < na; i++) WND[EP[act[i]]] = 0;
      CNT.fill(0);
    }
    hBoundary(k);
    if (k < nZ - 1) {
      for (let j = 0; j < nc; j++) {
        const c = cC[j], le = cLe[j];
        if (c !== C_NONE) {
          const t = OPEN[le] - 1;
          if (t >= 0 && STAMP[le] === k - 1 && T.a[t * 5 + 1] === cRe[j] && T.a[t * 5 + 2] === c) { T.a[t * 5 + 4] = k + 1; STAMP[le] = k; }
          else { const i = T.n / 5; T.push(le); T.push(cRe[j]); T.push(c); T.push(k); T.push(k + 1); OPEN[le] = i + 1; STAMP[le] = k; }
        }
        const a = j === 0 ? C_NONE : cC[j - 1];
        if (a !== c) addWall(le, a, c, k);
      }
      if (nc && cC[nc - 1] !== C_NONE) addWall(cRe[nc - 1], cC[nc - 1], C_NONE, k);
    }
    let t;
    t = pLe; pLe = cLe; cLe = t; t = pRe; pRe = cRe; cRe = t; t = pC; pC = cC; cC = t; np = nc;
  }
  stats.traps = T.n / 5; stats.wallPieces = WV.n / 5; stats.hWallPieces = HF.n / 2;
  stats.ms.sweep = +(now() - t1).toFixed(1);
  return { nE, X0, Z0, X1, Z1, SL, Z, nZ, xAt, T: T.a, nT: T.n / 5, WV: WV.a, nW: WV.n / 5, HF: HF.a, HI: HI.a, nH: HF.n / 2 };
}

// ------------------------------------------------------------------ trapezoids -> crack-free triangles
function emitTraps(part, emit, stats) {
  const t0 = now();
  const { T, nT, Z, nZ, nE, xAt } = part;
  // corners on each edge (Z indices) and on each horizontal line (x)
  const eoff = new Int32Array(nE + 1), zoff = new Int32Array(nZ + 1);
  for (let t = 0; t < nT; t++) { eoff[T[t * 5] + 1] += 2; eoff[T[t * 5 + 1] + 1] += 2; zoff[T[t * 5 + 3] + 1] += 2; zoff[T[t * 5 + 4] + 1] += 2; }
  for (let i = 0; i < nE; i++) eoff[i + 1] += eoff[i];
  for (let i = 0; i < nZ; i++) zoff[i + 1] += zoff[i];
  const ek = new Int32Array(eoff[nE]), zx = new Float64Array(zoff[nZ]);
  const ef = eoff.slice(0, nE), zf = zoff.slice(0, nZ);
  for (let t = 0; t < nT; t++) {
    const le = T[t * 5], re = T[t * 5 + 1], k0 = T[t * 5 + 3], k1 = T[t * 5 + 4];
    ek[ef[le]++] = k0; ek[ef[le]++] = k1; ek[ef[re]++] = k0; ek[ef[re]++] = k1;
    zx[zf[k0]++] = xAt(le, Z[k0]); zx[zf[k0]++] = xAt(re, Z[k0]); zx[zf[k1]++] = xAt(le, Z[k1]); zx[zf[k1]++] = xAt(re, Z[k1]);
  }
  for (let i = 0; i < nE; i++) if (eoff[i + 1] - eoff[i] > 2) ek.subarray(eoff[i], eoff[i + 1]).sort();
  for (let i = 0; i < nZ; i++) if (zoff[i + 1] - zoff[i] > 2) zx.subarray(zoff[i], zoff[i + 1]).sort();
  let cap = 64, LX = new Float64Array(cap), LZ = new Float64Array(cap);
  let n = 0, extra = 0;
  const push = (x, z, isExtra) => {
    if (n && LX[n - 1] === x && LZ[n - 1] === z) return;
    if (isExtra) extra++;
    if (n === cap) { cap *= 2; const a = new Float64Array(cap), b = new Float64Array(cap); a.set(LX); b.set(LZ); LX = a; LZ = b; }
    LX[n] = x; LZ[n] = z; n++;
  };
  const E = 1e-7;
  for (let t = 0; t < nT; t++) {
    const le = T[t * 5], re = T[t * 5 + 1], cls = T[t * 5 + 2], k0 = T[t * 5 + 3], k1 = T[t * 5 + 4];
    const z0 = Z[k0], z1 = Z[k1];
    const xl0 = xAt(le, z0), xr0 = xAt(re, z0), xl1 = xAt(le, z1), xr1 = xAt(re, z1);
    n = 0; extra = 0;
    push(xl0, z0, false);
    for (let i = zoff[k0], last = NaN; i < zoff[k0 + 1]; i++) { const x = zx[i]; if (x > xl0 + E && x < xr0 - E && x !== last) { push(x, z0, true); last = x; } }
    push(xr0, z0, false);
    for (let i = eoff[re], last = -1; i < eoff[re + 1]; i++) { const k = ek[i]; if (k > k0 && k < k1 && k !== last) { push(xAt(re, Z[k]), Z[k], true); last = k; } }
    push(xr1, z1, false);
    for (let i = zoff[k1 + 1] - 1, last = NaN; i >= zoff[k1]; i--) { const x = zx[i]; if (x > xl1 + E && x < xr1 - E && x !== last) { push(x, z1, true); last = x; } }
    push(xl1, z1, false);
    for (let i = eoff[le + 1] - 1, last = -1; i >= eoff[le]; i--) { const k = ek[i]; if (k > k0 && k < k1 && k !== last) { push(xAt(le, Z[k]), Z[k], true); last = k; } }
    if (n > 1 && LX[n - 1] === LX[0] && LZ[n - 1] === LZ[0]) n--;
    if (n < 3) continue;
    const area = 0.5 * Math.abs((xr0 - xl0) + (xr1 - xl1)) * (z1 - z0);
    emit(cls, LX, LZ, n, (xl0 + xr0 + xl1 + xr1) * 0.25, (z0 + z1) * 0.5, area, extra === 0);
  }
  stats.ms.emitTraps = +(now() - t0).toFixed(1);
}
// triangulate a convex loop (from emitTraps) into g at height y
function fillLoop(g, LX, LZ, n, y, up, tile, us = 1, plain = true) {
  let k = 0;
  if (n === 3 || (n === 4 && plain)) {          // plain trapezoid / triangle (no inserted neighbour corners)
    k += triFlat(g, LX[0], LZ[0], LX[1], LZ[1], LX[2], LZ[2], y, up, tile, us);
    if (n === 4) k += triFlat(g, LX[0], LZ[0], LX[2], LZ[2], LX[3], LZ[3], y, up, tile, us);
    return k;
  }
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += LX[i]; cz += LZ[i]; }
  cx /= n; cz /= n;
  for (let i = 0; i < n; i++) { const j = i + 1 === n ? 0 : i + 1; k += triFlat(g, cx, cz, LX[i], LZ[i], LX[j], LZ[j], y, up, tile, us); }
  return k;
}

// ================================================================== buildGround
/**
 * Build all ground geometry. Static surfaces are merged per material and 750 m chunk into meshes under one Group
 * (added to `scene`, no shadow casting); structural pieces that cast shadows (walls, piers, slabs, barriers, railings,
 * shrubs) are merged per key/chunk and handed to the shared Batcher `B` (flushed by the caller).
 * @returns {{updaters: Function[], water: THREE.Mesh, stats: object, group: THREE.Group,
 *            elevated: Map<number, Float32Array>, flatBridges: Set<number>, deckYAt: Function}}
 */
export function buildGround(W, scene, M, B, opts = {}) {
  const T0 = now();
  const stats = {
    ms: {}, tris: {}, trisTotal: 0, trisLocal: 0, trisBatcher: 0, badRings: 0, skippedPolys: 0, polys: 0, classArea: {},
    missingMaterials: [], markings: 0, dashes: 0, crossings: 0, pads: 0, ramps: 0, stopLines: 0, zebras: 0, piers: 0, shrubs: 0,
    elevatedRoads: 0, flatBridgeRoads: 0, serviceBridgesSkipped: 0, pathWays: 0, kerbLen: 0, bankLen: 0, boundary012Len: 0,
    boundary0Len: 0, railPosts: 0, manholes: 0, patches: 0, pits: 0,
  };
  const LM = localMaterials(M, stats);
  const LS = new Store(VC_KEYS, !!B.drop);       // local meshes (ground surfaces, decals, kerbs)   (B.drop: the baked city - counts only, DropGeo)
  const BS = new Store(new Set(), !!B.drop);     // merged pieces for the shared Batcher
  const bkey = k => (M[k] ? k : (stats.missingMaterials.includes(k) || stats.missingMaterials.push(k), 'concrete'));
  const tile = k => tileOf(M, TILE_OF_LOCAL[k] || k);
  const colOf = (k, hex) => (M[k] && M[k].color ? M[k].color.clone() : new THREE.Color(hex));
  const COL = {
    // gutter: a flat untextured strip, so the concrete colour at 0.97 lit up as a bright white line along every kerb; the
    // references' gutters are weathered light-grey concrete (08_ann_anzac_319_pavers, 06_edward_st_227_footpath)
    kerb: colOf('kerb', 0xb8b5ad), stone: new THREE.Color(0x8a7a72), gutter: colOf('concrete', 0xc9c5bc).multiplyScalar(0.8),
    line: colOf('line', 0xf4f4ef), yellow: colOf('yellowLine', 0xe7bf1d), red: colOf('redLane', 0x7a403a),
    ramp: colOf('concrete', 0xc9c5bc).multiplyScalar(0.93), cover: colOf('darkGrey', 0x3a3d42), pit: new THREE.Color(0x8c8b86),
    sand: colOf('sand', 0xe0cfa4), coping: colOf('sandstoneDark', 0xc4a978), basin: colOf('sandstoneDark', 0xc4a978).multiplyScalar(0.8),
    green: new THREE.Color(0x4f9a5a), post: new THREE.Color(0x1c1d1f), postBand: new THREE.Color(0xe8b92a),   // bike lanes (REFERENCE #4f9a5a), flexi-posts
    hydrant: new THREE.Color(0x1f63e0),   // blue raised pavement markers over the fire hydrants (Queensland practice)
  };
  const PB = W.bbox, inDetail = (x, z, m = 30) => x > PB.x0 - m && x < PB.x1 + m && z > PB.z0 - m && z < PB.z1 + m;
  const OUT = {};                       // scratch for W.nearestRoad
  const inPlay = (x, z) => x >= PB.x0 && x < PB.x1 && z >= PB.z0 && z < PB.z1;
  const surfAt = (x, z) => (inPlay(x, z) ? W.surfaceAt(x, z) : -1);
  const waterIdx = new PolyIndex(W.water, 60);
  const pedAll = new PolyIndex(W.pedBridges, 40);
  const overWater = (x, z) => waterIdx.has(x, z);

  // ---------------------------------------------------------------- bridges: which elevated roads stay elevated
  let t = now();
  const BR = planBridges(W, pedAll, stats);
  // walkways outside the play area that run along an elevated deck (Story Bridge) are not drawn flat at 0.12
  const pedKept = [];
  {
    const near = elevNear(BR);
    for (const p of W.pedBridges || []) {
      if (!p || !p[0] || p[0].length < 3) continue;
      const bb = ringBBox(p[0]);
      const inside = bb[2] > PB.x0 - 40 && bb[0] < PB.x1 + 40 && bb[3] > PB.z0 - 40 && bb[1] < PB.z1 + 40;
      if (!inside) {
        let hit = 0; const ring = p[0], step = Math.max(1, Math.floor(ring.length / 24));
        for (let i = 0; i < ring.length; i += step) if (near(ring[i][0], ring[i][1], 9)) hit++;
        if (hit / Math.ceil(ring.length / step) > 0.5) { stats.walkwaysLifted = (stats.walkwaysLifted || 0) + 1; continue; }
      }
      pedKept.push(p);
    }
  }
  const pedIdx = new PolyIndex(pedKept, 40);
  stats.ms.bridges = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- sweep input
  t = now();
  const PL = [];
  const addPoly = (bit, poly) => {
    if (!poly || !poly.length) { stats.skippedPolys++; return; }
    const outer = cleanRing(poly[0], stats);
    if (!outer) { stats.skippedPolys++; return; }
    const rings = [orient(outer, true)];
    for (let h = 1; h < poly.length; h++) { const r = cleanRing(poly[h], stats); if (r) rings.push(orient(r, false)); }
    PL.push({ bit, rings });
  };
  for (const p of W.land || []) addPoly(B_L, p);
  for (const p of W.roadSurface || []) addPoly(B_RG, p);
  BR.flatRings = [];                    // (kept for src/osm/decks.js: the flat decks become drivable road in the raster)
  const RB = riverBridgesOf(W);         // the river bridges' raised spans (src/osm/riverbridges.js): cut out of the partition
  for (const r of BR.flat) { const ring = RB.roadRing.get(r.id) || flatDeckRing(r, pedIdx, overWater); BR.flatRings.push(ring); addPoly(B_RF, [ring]); }
  for (const Bq of RB.bridges) addPoly(B_HOLE, [RB.bandRing(Bq)]);
  for (const r of BR.elev) {            // ramp feet: road surface under the lowest deck segments (deck never sinks into the paving)
    const h = BR.heights.get(r.id);
    for (let i = 1; i < r.pts.length; i++) if (Math.min(h[i - 1], h[i]) < 0.25) addPoly(B_RF, [ribbonRing([r.pts[i - 1], r.pts[i]], r.w / 2)]);
  }
  // the raster under those flat road decks: drawn as road (C_ROAD on land), so road there too. The OSM bridge outline
  // (man_made=bridge, a footway deck) had painted the carriageway cells foot: 12 cm above the drawn asphalt - the F6
  // sweep's hotspot 1, Creek St / Wickham Tce over the rail, 925 cells (2026-10-24)
  {
    const S = W.meta?.surface, surf = W.surf, kgs = W.cityhall && W.cityhall.square ? growRing(W.cityhall.square, -1.0) : null;
    let painted = 0;
    const paint = (ring, holes) => {
      if (!S || !surf || !ring || ring.length < 3) return;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const q of ring) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
      for (let j = Math.max(0, Math.floor(z0 - S.z0)); j <= Math.min(S.h - 1, Math.floor(z1 - S.z0)); j++)
        for (let i = Math.max(0, Math.floor(x0 - S.x0)); i <= Math.min(S.w - 1, Math.floor(x1 - S.x0)); i++) {
          const k = j * S.w + i, c = surf[k];
          if (c !== 3 && c !== 4 && c !== 5 && c !== 7 && c !== 11 && c !== 13) continue;
          const cx = S.x0 + i + 0.5, cz = S.z0 + j + 0.5;
          if (!W.pointInRing(ring, cx, cz) || (holes && holes.some(hr => W.pointInRing(hr, cx, cz))) || (kgs && W.pointInRing(kgs, cx, cz)) || (RB.maskAt && RB.maskAt(cx, cz))) continue;   // (King George Square stays flush granite; a river bridge's raised span has its own deck)
          surf[k] = 2; painted++;
        }
    };
    for (const ring of BR.flatRings) paint(ring);
    for (const p of W.roadSurface || []) paint(p[0], p.slice(1));   // (OSM road areas: drawn as road too)
    for (const r of BR.elev) {
      const h = BR.heights.get(r.id);
      for (let i = 1; i < r.pts.length; i++) if (Math.min(h[i - 1], h[i]) < 0.25) paint(ribbonRing([r.pts[i - 1], r.pts[i]], r.w / 2));
    }
    stats.flatDeckRoadCells = painted;
    // and the other way: King George Square is drawn flush granite at 0.12 over the driveway OSM runs across it, so
    // its road cells are plaza (its palms and bollards were "in the road")
    if (kgs && S && surf) {
      let n = 0, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const q of kgs) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
      for (let j = Math.max(0, Math.floor(z0 - S.z0)); j <= Math.min(S.h - 1, Math.floor(z1 - S.z0)); j++)
        for (let i = Math.max(0, Math.floor(x0 - S.x0)); i <= Math.min(S.w - 1, Math.floor(x1 - S.x0)); i++) {
          const k = j * S.w + i;
          if ((surf[k] === 2 || surf[k] === 8) && W.pointInRing(kgs, S.x0 + i + 0.5, S.z0 + j + 0.5)) { surf[k] = 4; n++; }
        }
      stats.kgsPlazaCells = n;
    }
    // and the raster's kerb overrun: it rasterises each carriageway up to a metre past the drawn kerb, so the verge,
    // footpath or garden drawn at 0.12 had road physics at 0 under it (the F6 sweep's "road drawn 10 cm above physics",
    // ~1,550 cells, 2026-10-24). A road cell beside the drawn road (within 2 m) but not on it is the footpath it's drawn as.
    if (S && surf) {
      const drawnRd = [...(W.roadSurface || []), ...BR.flatRings.filter(r => r && r.length > 2).map(r => [r])];
      for (const r of BR.elev) {
        const h = BR.heights.get(r.id);
        for (let i = 1; i < r.pts.length; i++) if (Math.min(h[i - 1], h[i]) < 0.25) drawnRd.push([ribbonRing([r.pts[i - 1], r.pts[i]], r.w / 2)]);
      }
      const DI = new PolyIndex(drawnRd, 40), OFF = [[2, 0], [-2, 0], [0, 2], [0, -2], [1.4, 1.4], [-1.4, 1.4], [1.4, -1.4], [-1.4, -1.4]];
      let n = 0;
      for (let k = 0; k < surf.length; k++) {
        if (surf[k] !== 2) continue;
        const cx = S.x0 + (k % S.w) + 0.5, cz = S.z0 + Math.floor(k / S.w) + 0.5;
        if (DI.has(cx, cz) || (kgs && W.pointInRing(kgs, cx, cz)) || (RB.maskAt && RB.maskAt(cx, cz))) continue;
        if (!OFF.some(o => DI.has(cx + o[0], cz + o[1]))) continue;
        surf[k] = 3; n++;
      }
      stats.kerbOverrunCells = n;
    }
  }
  for (const l of W.lagoons || []) {
    const swim = l.kind === 'lagoon' || /lagoon|streets beach/i.test(l.name || '');
    for (const p of l.polys || []) addPoly(swim ? B_GS : B_GP, p);
  }
  const wetFrac = ring => {                                                // the share of a ring's cells that are river / void
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const q of ring) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
    let wet = 0, all = 0;
    for (let z = Math.floor(z0) + 0.5; z <= z1; z++) for (let x = Math.floor(x0) + 0.5; x <= x1; x++) { if (!W.pointInRing(ring, x, z)) continue; all++; const c = surfAt(x, z); if (c === 0 || c === 1) wet++; }
    return all ? wet / all : 1;
  };
  for (const p of pedKept) addPoly(B_D, deckHolesFilled(p, stats, wetFrac));
  // A walkway deck drawn beside the land with a strip of river between them (the two outlines miss each other by a
  // metre to six: the Coronation Dr riverwalk at the Riverside Expressway's west end, map faults f0081 / f0082 - a
  // 'pool' of river in the middle of the path, railed on both sides, water colliders stepping into it). The strip is
  // deck: for each edge of a deck outline with nothing drawn just outside it but land (or another deck) within SEAM m,
  // a quad from the edge out to that cover (the raster across the strip mostly not river), and its river / void cells
  // deck in the raster (walkable).
  {
    const SEAM = 7, landIdx0 = new PolyIndex(W.land, 60), flatIdx0 = new PolyIndex(BR.flatRings.filter(q => q && q.length > 2).map(q => [q]), 40);
    const cov = (x, z) => landIdx0.has(x, z) || pedIdx.has(x, z) || flatIdx0.has(x, z);
    const S = W.meta?.surface, surf = W.surf;
    let n = 0, cells = 0;
    const paintDeck = poly => {                                           // its river / void cells: deck (walkable)
      if (!S || !surf) return;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const q of poly) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
      for (let jj = Math.max(0, Math.floor(z0 - S.z0)); jj <= Math.min(S.h - 1, Math.floor(z1 - S.z0)); jj++)
        for (let ii = Math.max(0, Math.floor(x0 - S.x0)); ii <= Math.min(S.w - 1, Math.floor(x1 - S.x0)); ii++) {
          const k = jj * S.w + ii;
          if (surf[k] > 1 || !W.pointInRing(poly, S.x0 + ii + 0.5, S.z0 + jj + 0.5)) continue;
          surf[k] = 7; cells++;
        }
    };
    for (const p of pedKept) {
      const ring = p[0]; if (!ring || ring.length < 3) continue;
      const m = ring.length, E = new Float64Array(m), NX = new Float64Array(m), NZ = new Float64Array(m);   // per edge j -> j+1: the fill's depth (0: none) and outward normal
      for (let j = 0; j < m; j++) {
        const a = ring[j], b = ring[(j + 1) % m], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
        if (!(L >= 0.8)) continue;
        const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
        if (!inDetail(mx, mz, 10)) continue;
        let nx = dz / L, nz = -dx / L;                                      // outward: away from the deck's inside
        if (pedIdx.has(mx + nx * 0.4, mz + nz * 0.4) && !pedIdx.has(mx - nx * 0.4, mz - nz * 0.4)) { nx = -nx; nz = -nz; }
        // the gap at 3 points along the edge: nothing just outside, cover within SEAM (the widest of the three), and
        // the raster across the gap mostly deck / footpath, not river (a real stretch of water between a jetty and
        // the bank stays water, whatever its width)
        let gap = 0, hits = 0;
        for (const t of [0.2, 0.5, 0.8]) {
          const x = a[0] + dx * t, z = a[1] + dz * t;
          if (cov(x + nx * 0.4, z + nz * 0.4)) continue;
          for (let d = 0.6; d <= SEAM; d += 0.2) if (cov(x + nx * d, z + nz * d)) {
            let wet = 0, all = 0;
            for (let q = 0.5; q < d; q += 0.5) { all++; const c = surfAt(x + nx * q, z + nz * q); if (c === 0 || c === 1) wet++; }
            if (all && wet / all <= 0.6) { gap = Math.max(gap, d); hits++; }
            break;
          }
        }
        if (hits < 2) continue;
        E[j] = gap + 0.4; NX[j] = nx; NZ[j] = nz;
        if ((stats.deckSeamFillAt ||= []).length < 80) stats.deckSeamFillAt.push([Math.round(mx), Math.round(mz), +gap.toFixed(1), +L.toFixed(1)]);   // (where: an audit list)
      }
      // a short edge (a jog of the outline under a metre) between two filled edges is filled with them: it broke the run
      // in two, and the two strips' ends stood 0.4 m apart - a pair of deck edges with railings across the path
      for (let j = 0; j < m; j++) {
        if (E[j] > 0) continue;
        const a = ring[j], b = ring[(j + 1) % m], L = Math.hypot(b[0] - a[0], b[1] - a[1]), jp = (j - 1 + m) % m, jn = (j + 1) % m;
        if (L >= 1.0 || !(E[jp] > 0) || !(E[jn] > 0)) continue;
        E[j] = Math.max(E[jp], E[jn]); const l = Math.hypot(NX[jp] + NX[jn], NZ[jp] + NZ[jn]) || 1; NX[j] = (NX[jp] + NX[jn]) / l; NZ[j] = (NZ[jp] + NZ[jn]) / l;
      }
      // each run of filled edges is ONE strip: the ring's vertices and, outside them, their offsets (mitred between two
      // filled edges, at the deeper of the two). Separate quads per edge left slivers between them, each a 'deck edge'
      // with a railing across the path.
      let j0 = 0; while (j0 < m && E[j0] > 0 && E[(j0 - 1 + m) % m] > 0) j0++;   // (start where a run starts, not inside one)
      for (let q = 0; q < m;) {
        const j = (j0 + q) % m;
        if (!(E[j] > 0)) { q++; continue; }
        const run = []; while (q < m && E[(j0 + q) % m] > 0) { run.push((j0 + q) % m); q++; }
        const inner = [], outer = [];
        for (let k = 0; k <= run.length; k++) {
          const v = ring[(run[0] + k) % m], eP = k > 0 ? run[k - 1] : -1, eN = k < run.length ? run[k] : -1;
          let nx = 0, nz = 0, e = 0;
          if (eP >= 0) { nx += NX[eP]; nz += NZ[eP]; e = Math.max(e, E[eP]); }
          if (eN >= 0) { nx += NX[eN]; nz += NZ[eN]; e = Math.max(e, E[eN]); }
          const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
          const dot = eP >= 0 && eN >= 0 ? Math.max(0.5, nx * NX[eN] + nz * NZ[eN]) : 1;   // (the mitre: a little further at a corner)
          inner.push([v[0], v[1]]); outer.push([v[0] + nx * e / dot, v[1] + nz * e / dot]);
        }
        const poly = inner.concat(outer.reverse());
        addPoly(B_D, [poly]); n++;
        paintDeck(poly);
      }
    }
    stats.deckSeamFills = n; stats.deckSeamFillCells = cells;
  }
  // Boardwalks: ped ways OSM tags as a bridge across a pond or a lake (Roma Street Parkland's lake boardwalk) with no
  // bridge outline of their own (man_made=bridge, pedKept) were drawn only where they ran over land (as park path) and
  // not at all over the water, so their footpath nodes in the water came off the walking graph (src/osm/roadnet.js
  // prunes water). The whole way is a deck now (over the water C_DECKL, railed: WT_BASIN below), and its cells in the
  // raster are deck (code 7: walkable, not water), so the graph keeps it - on a deck that is drawn.
  const boardwalks = [];
  {
    const S = W.meta?.surface, surf = W.surf, tmpP = new Float64Array(6);
    let painted = 0;
    for (const r of W.roads) {
      if (!r.play || !r.bridge || !PED_TYPES.has(r.hw) || r.hw === 'corridor' || r.area || !r.pts || r.pts.length < 2) continue;
      const S2 = cumLen(r.pts), L = S2[S2.length - 1];
      let open = 0;
      for (let s = 0; s <= L; s += 0.5) { atLen(r.pts, S2, s, tmpP); if (surfAt(tmpP[0], tmpP[1]) === 10 && !pedIdx.has(tmpP[0], tmpP[1])) open++; }
      if (open < 3) continue;                              // (1.5 m of open water at least: not a path grazing a pond's edge)
      boardwalks.push(r);
      const half = Math.max(1.1, (r.w || 2.2) / 2);
      addPoly(B_D, [ribbonRing(r.pts, half)]);
      if (!surf || !S) continue;
      for (let s = 0; s <= L; s += 0.25) {
        atLen(r.pts, S2, s, tmpP);
        const lx = tmpP[3], lz = -tmpP[2];                 // (left of travel)
        for (let o = -half + 0.25; o <= half - 0.25 + 1e-6; o += 0.25) {
          const x = tmpP[0] + lx * o, z = tmpP[1] + lz * o, i = Math.floor(x - S.x0), j = Math.floor(z - S.z0);
          if (i < 0 || j < 0 || i >= S.w || j >= S.h) continue;
          const k = j * S.w + i;
          if (surf[k] === 10) { surf[k] = 7; painted++; }
        }
      }
    }
    stats.boardwalks = boardwalks.length; stats.boardwalkCells = painted;
  }
  // Ped ways out over the river with no bridge tag (the Riverside ferry terminal's walkway under its shade roof): the
  // raster made them footpath over the water, so you stood at 0.12 on nothing drawn (the F6 sweep's gap at 763, -221).
  // Drawn as a walkway deck (C_DECKW over the river) as wide as the raster painted them; the ferry's pier starts there.
  {
    const S = W.meta?.surface, surf = W.surf, tmpP = new Float64Array(6), WALKC = new Set([3, 6, 11]), rings = [];
    let n = 0;
    for (const r of W.roads) {
      if (!r.play || r.bridge || !PED_TYPES.has(r.hw) || r.area || !r.pts || r.pts.length < 2 || !S || !surf) continue;
      const S2 = cumLen(r.pts), L = S2[S2.length - 1];
      let wet = 0;
      for (let s = 0; s <= L; s += 0.5) { atLen(r.pts, S2, s, tmpP); if (overWater(tmpP[0], tmpP[1]) && !pedIdx.has(tmpP[0], tmpP[1]) && WALKC.has(W.surfaceAt(tmpP[0], tmpP[1]))) wet++; }   // (or under its roof: 6)
      if (wet < 6) continue;                               // (3 m over the water at least)
      const ring = ribbonRing(r.pts, Math.max(1.6, (r.w || 2.2) / 2 + 0.5));
      addPoly(B_D, [ring]); rings.push(ring);
      n++;
    }
    stats.overWaterWalks = n;
    W._walkDeckRings = rings;           // (src/osm/decks.js: a canopy's cells out over the river open up only on these)
    // the raster's footpath round it out on the water (the terminal's whole OSM outline, wider than anything built
    // there) is the river: only the walkway deck stands you up at 0.12 (the ferry's pier starts on that deck)
    if (rings.length) {
      const RI = new PolyIndex(rings.map(q => [q]), 40);
      let w = 0;
      for (const ring of rings) {
        const b = ringBBox(ring);
        for (let j = Math.max(0, Math.floor(b[1] - 20 - S.z0)); j <= Math.min(S.h - 1, Math.floor(b[3] + 20 - S.z0)); j++)
          for (let i = Math.max(0, Math.floor(b[0] - 20 - S.x0)); i <= Math.min(S.w - 1, Math.floor(b[2] + 20 - S.x0)); i++) {
            const k = j * S.w + i, c = surf[k]; if (c !== 3 && c !== 11) continue;
            const cx = S.x0 + i + 0.5, cz = S.z0 + j + 0.5;
            if (!overWater(cx, cz) || RI.has(cx, cz) || pedIdx.has(cx, cz)) continue;
            surf[k] = 1; w++;
          }
      }
      stats.overWaterWalkRiverCells = w;
    }
  }
  for (const p of W.mall || []) addPoly(B_M, p);
  for (const p of W.plazas || []) addPoly(B_P, p);
  if (W.cityhall && W.cityhall.square) addPoly(B_K, [growRing(W.cityhall.square, -1.0)]);
  if (W.southBankPoly) addPoly(B_SB, [W.southBankPoly]);
  for (const [nm, d] of [['Central Station', 48]]) {      // heritage brick footpaths on the Central Station side of Ann St (REFERENCE 08)
    const pl = W.place(nm);
    if (pl && pl.poly && pl.poly.length > 2 && W.side(pl.x, pl.z) === SIDE.north) addPoly(B_HER, [growRing(pl.poly, d)]);
  }
  if (W.southBank && W.southBank.rings) for (const r of W.southBank.rings) if (r !== W.southBankPoly && r && r.length > 2) addPoly(B_SB, [growRing(r, 18)]);
  const COVER_BIT = { park: B_PARK, grass: B_GRS, garden: B_GAR, wood: B_DRK, scrub: B_DRK, sand: B_SND, play: B_SND };
  const coverPolys = [];
  for (const c of W.cover || []) {
    const bit = COVER_BIT[c.k];
    if (bit === undefined) continue;
    for (const p of c.polys || []) { addPoly(bit, p); coverPolys.push(p); }
  }
  // planted medians: long narrow islands enclosed by carriageway (Grey St, Coronation Dr ...) become garden beds
  const medians = findMedians(W, surfAt);
  for (const ring of medians) addPoly(B_GAR, [ring]);
  stats.medians = medians.length;
  W._cityMedians = medians;             // decor.js plants the Grey St boulevard's median trees in these (city pass)
  // paths through parks and gardens (the raster's 'path' code): ribbons of the ped ways that cross cover
  const covIdx = new PolyIndex(coverPolys.concat(medians.map(r => [r])), 50);
  for (const r of W.roads) {
    if (!PED_TYPES.has(r.hw) || r.hw === 'corridor' || (r.bridge && r.layer >= 1) || r.foot === 'crossing' || r.area || !r.pts || r.pts.length < 2) continue;
    let hit = false;
    for (let i = 0; i < r.pts.length && !hit; i++) {
      if (covIdx.has(r.pts[i][0], r.pts[i][1])) hit = true;
      else if (i && covIdx.has((r.pts[i][0] + r.pts[i - 1][0]) / 2, (r.pts[i][1] + r.pts[i - 1][1]) / 2)) hit = true;
    }
    if (!hit) continue;
    addPoly(B_PTH, [ribbonRing(r.pts, Math.max(0.8, (r.w || 2.2) / 2))]);
    stats.pathWays++;
  }
  stats.polys = PL.length;
  stats.ms.input = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- partition + surfaces
  const part = sweepPartition(PL, stats);
  const SURF = [];
  SURF[C_ROAD] = [['asphalt', 0, 1, 1]];
  SURF[C_ROADW] = [['asphalt', 0, 1, 1], ['B:darkConcrete', ROADW_UNDER, 0, 1]];
  SURF[C_DECKW] = [['concrete', FOOT_Y, 1, 1], ['B:darkConcrete', DECK_UNDER, 0, 1]];
  SURF[C_LAGS] = [['lagoon', LAG_WATER_Y, 1, 1], ['lagFloor', LAGOON_FLOOR_Y, 1, 1]];
  SURF[C_LAGP] = [['pondWater', LAG_WATER_Y, 1, 1], ['pondFloor', LAGOON_FLOOR_Y, 1, 1]];
  SURF[C_MALL] = [['mall', FOOT_Y, 1, 1]];
  SURF[C_KGS] = [['paver', FOOT_Y, 1, 2.2]];        // King George Square: the same granite in ~2x bigger slabs
  SURF[C_PLAZA] = [['mall', FOOT_Y, 1, 1]];
  SURF[C_CLAY] = [['clay', FOOT_Y, 1, 1]];
  SURF[C_GARDEN] = [['mulch', FOOT_Y, 1, 1]];
  SURF[C_GRASS] = [['grass', FOOT_Y, 1, 1]];
  SURF[C_GRASSD] = [['grassDark', FOOT_Y, 1, 1]];
  SURF[C_SAND] = [['sand', FOOT_Y, 1, 1]];
  SURF[C_PATH] = [['concrete', FOOT_Y, 1, 1]];
  SURF[C_PAVER] = [['paver', FOOT_Y, 1, 1]];
  SURF[C_DECKL] = [['concrete', FOOT_Y, 1, 1]];
  SURF[C_BRICK] = [['brick', FOOT_Y, 1, 1]];
  const classArea = new Float64Array(NC);
  emitTraps(part, (cls, LX, LZ, n, cx, cz, area, plain) => {
    classArea[cls] += area;
    for (const [key, y, up, us] of SURF[cls]) {
      if (key.startsWith('B:')) { const k = bkey(key.slice(2)); fillLoop(BS.at(k, cx, cz), LX, LZ, n, y, !!up, tileOf(M, k), us, plain); }
      else fillLoop(LS.at(key, cx, cz), LX, LZ, n, y, !!up, tile(key), us, plain);
    }
  }, stats);
  for (let c = 1; c < NC; c++) if (classArea[c] > 0) stats.classArea[GROUND_CLASSES[c]] = Math.round(classArea[c]);

  // ---------------------------------------------------------------- walls from the partition boundaries
  t = now();
  const pieces = collectPieces(part);
  const landIdx = new PolyIndex(W.land, 60), flatDeckIdx = new PolyIndex(BR.flatRings.filter(q => q && q.length > 2).map(q => [q]), 40);
  const covered = (x, z) => ((pedIdx.has(x, z) || flatDeckIdx.has(x, z)) && !RB.inBand(x, z, 0.5)) || landIdx.has(x, z);   // (not a raised span overhead)
  const slopes = [], railPieces = [];   // bridge fascias + railings: colliders in src/osm/decks.js
  const kerbs = [];                      // the drawn kerbs [x0, z0, x1, z1, nx, nz] (n: to the road): src/osm/surfedge.js
  // a kerb's drawn pieces: the sweep cuts a straight kerb at every event, so consecutive collinear pieces of the same
  // kind are joined into one face (up to 30 m) before they are drawn
  const KRS = [];
  const kerbDraw = ({ x0, z0, x1, z1, nx, nz, kc, band2, yellow }) => {
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    wall(LS.at('vcWall', mx, mz).col(kc), x0, z0, x1, z1, 0, FOOT_Y, 0, FOOT_Y, nx, nz, 1);
    if (band2) {
      band(LS.at('ovA', mx, mz).col(COL.gutter), x0, z0, x1, z1, nx * 0.38, nz * 0.38, OV);
      band(LS.at('ovA', mx, mz).col(kc), x0, z0, x1, z1, -nx * 0.2, -nz * 0.2, FOOT_Y + OV);
      if (yellow) band(LS.at('ovB', mx, mz).col(COL.yellow), x0 + nx * 0.3, z0 + nz * 0.3, x1 + nx * 0.3, z1 + nz * 0.3, nx * 0.085, nz * 0.085, OV * 2);
    }
  };
  const kerbRun = (x0, z0, x1, z1, nx, nz, kc, band2, yellow) => { KRS.push({ x0, z0, x1, z1, nx, nz, kc, band2, yellow }); };
  const kerbFlush = () => {        // chain each piece onto the one that starts where it ends, if collinear and alike
    const key = (x, z) => Math.round(x * 1000) + ',' + Math.round(z * 1000), starts = new Map(), used = new Uint8Array(KRS.length), hasPrev = new Uint8Array(KRS.length);
    KRS.forEach((k, i) => starts.set(key(k.x0, k.z0), i));
    const next = k => {
      const j = starts.get(key(k.x1, k.z1)); if (j === undefined) return -1;
      const q = KRS[j];
      return q.kc === k.kc && q.band2 === k.band2 && q.yellow === k.yellow && Math.abs(q.nx * k.nx + q.nz * k.nz - 1) < 1e-6 ? j : -1;
    };
    KRS.forEach((k, i) => { const j = next(k); if (j >= 0) hasPrev[j] = 1; });
    const run = i => {
      let K = { ...KRS[i] }; used[i] = 1;
      for (let j = next(KRS[i]); j >= 0 && !used[j]; j = next(KRS[j])) {
        const q = KRS[j];
        if (Math.abs((q.x1 - K.x0) * K.nx + (q.z1 - K.z0) * K.nz) < 0.01 && Math.hypot(q.x1 - K.x0, q.z1 - K.z0) < 60) { K.x1 = q.x1; K.z1 = q.z1; }
        else { kerbDraw(K); K = { ...q }; }
        used[j] = 1;
      }
      kerbDraw(K);
    };
    for (let i = 0; i < KRS.length; i++) if (!used[i] && !hasPrev[i]) run(i);
    for (let i = 0; i < KRS.length; i++) if (!used[i]) run(i);
  };
  for (const P of pieces) {
    const { x0, z0, x1, z1, nx, nz, lo, hi, len } = P;
    const wt = WALLT[lo * NC + hi];
    // a flat deck's edge against a river bridge's raised span (its cut lines): the raised deck carries on from there
    // (f0033 audit: a cut line's piece whose middle sits a hair outside the band - inBand is false past the end line,
    // whatever the pad - kept its fascia and railing: a gate across the Kurilpa Bridge walkway at both ends. onCut too)
    if (lo === C_NONE && (hi === C_DECKW || hi === C_ROADW) && (RB.inBand((x0 + x1) / 2, (z0 + z1) / 2, 0.75) || RB.onCut((x0 + x1) / 2, (z0 + z1) / 2, 0.35))) { stats.riverBridgeCutM = (stats.riverBridgeCutM || 0) + len; continue; }
    // f0033 audit (rails across walkable paths): a walkway deck's edge with drawn ground going on past it - another deck,
    // land - is a seam where two outlines miss each other, not a drop: no railing there (the fascia below stays)
    const seam = wt === WT_FASCIA_DECK && deckSeam((x0 + x1) / 2, (z0 + z1) / 2, nx, nz, covered);
    if (seam) { stats.deckRailSeamM = (stats.deckRailSeamM || 0) + len; if (len > 1 && (stats.deckRailSeamAt ||= []).length < 60) stats.deckRailSeamAt.push([Math.round((x0 + x1) / 2), Math.round((z0 + z1) / 2), +len.toFixed(1)]); }   // (where: an audit list)
    if (wt === WT_FASCIA_ROAD || (wt === WT_FASCIA_DECK && !seam) || wt === WT_KERB_RAIL) railPieces.push({ x0, z0, x1, z1, nx, nz, kind: wt === WT_FASCIA_ROAD ? 'road' : wt === WT_FASCIA_DECK ? 'deck' : 'rail' });
    if (LEVEL[hi] === FOOT_Y || LEVEL[lo] === FOOT_Y) stats.boundary012Len += len;
    if (lo === C_ROAD || lo === C_ROADW || hi === C_ROAD || hi === C_ROADW) stats.boundary0Len += len;
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    const detail = inDetail(mx, mz);
    if (wt === WT_KERB || wt === WT_KERB_RAIL) {
      stats.kerbLen += len;
      if (wt === WT_KERB) kerbs.push(x0, z0, x1, z1, nx, nz);
      let stone = false, yellow = false;
      if (detail && len > 0.05) {
        const r = W.nearestRoad(mx + nx * 2, mz + nz * 2, 16, true, OUT);
        if (r) {
          stone = STONE_KERB.test(r.road.name || '') && W.side(mx, mz) === SIDE.north;
          yellow = W.side(mx, mz) === SIDE.north && YELLOW_HW.has(r.road.hw) && ONLAND12[hi] && hi !== C_GRASS && hi !== C_GRASSD && hi !== C_GARDEN;
        }
      }
      const kc = stone ? COL.stone : COL.kerb;
      kerbRun(x0, z0, x1, z1, nx, nz, kc, detail && hi !== C_DECKW, yellow);   // (collinear pieces joined: ground tri cap)
      if (wt === WT_KERB_RAIL && inDetail(mx, mz, 200)) picketRail(BS.at(bkey('white'), mx, mz), x0 - nx * 0.25, z0 - nz * 0.25, x1 - nx * 0.25, z1 - nz * 0.25, FOOT_Y, stats);
    } else if (wt === WT_BANK) {
      stats.bankLen += len;
      // South Bank's river edge (street check, Clem Jones Promenade): a continuous low sandstone wall with stone posts and
      // a rail, paved or lawn behind it alike (the lawn ran down a rock slope into the water)
      if (W.inSouthBank && W.inSouthBank(mx, mz) && ONLAND12[hi]) {
        const g = BS.at(bkey('sandstone'), mx, mz), tS = tileOf(M, 'sandstone');
        wall(g, x0, z0, x1, z1, BANK_FOOT, FOOT_Y + 0.5, BANK_FOOT, FOOT_Y + 0.5, nx, nz, tS);
        boxAlong(g, x0 - nx * 0.2, z0 - nz * 0.2, x1 - nx * 0.2, z1 - nz * 0.2, FOOT_Y, FOOT_Y + 0.55, 0.2, tS);   // the wall top
        if (inDetail(mx, mz, 100)) {
          const n = Math.max(1, Math.round(len / 2.6));
          for (let i = 0; i < n; i++) { const f = i / n, px = x0 + (x1 - x0) * f - nx * 0.2, pz = z0 + (z1 - z0) * f - nz * 0.2; boxAlong(g, px - (x1 - x0) / len * 0.17, pz - (z1 - z0) / len * 0.17, px + (x1 - x0) / len * 0.17, pz + (z1 - z0) / len * 0.17, FOOT_Y + 0.55, FOOT_Y + 1.15, 0.17, tS); stats.railPosts++; }
          boxAlong(BS.at(bkey('steel'), mx, mz), x0 - nx * 0.2, z0 - nz * 0.2, x1 - nx * 0.2, z1 - nz * 0.2, FOOT_Y + 1.0, FOOT_Y + 1.06, 0.03);
        }
        stats.southBankWallM = (stats.southBankWallM || 0) + len;
      } else if (PAVED[hi] || hi === C_LAGS || hi === C_LAGP) {
        wall(BS.at(bkey('darkConcrete'), mx, mz), x0, z0, x1, z1, BANK_FOOT, FOOT_Y, BANK_FOOT, FOOT_Y, nx, nz, tileOf(M, 'darkConcrete'));
        if (inDetail(mx, mz, 100) && ONLAND12[hi]) {
          if (W.side(mx, mz) === SIDE.north) for (const [a, b] of outsideOpenings(x0 - nx * 0.35, z0 - nz * 0.35, x1 - nx * 0.35, z1 - nz * 0.35, RIVERWALK_OPEN)) bollardChain(BS.at(bkey('concrete'), mx, mz), BS.at(bkey('black'), mx, mz), a[0], a[1], b[0], b[1], tileOf(M, 'concrete'), stats);
          else riverRail(BS.at(bkey('steel'), mx, mz), x0 - nx * 0.15, z0 - nz * 0.15, x1 - nx * 0.15, z1 - nz * 0.15, stats);
        }
      } else {
        const d = 3.4, k = bkey('rock');
        quad3(BS.at(k, mx, mz), [x0, FOOT_Y, z0], [x1, FOOT_Y, z1], [x1 + nx * d, BANK_FOOT, z1 + nz * d], [x0 + nx * d, BANK_FOOT, z0 + nz * d], tileOf(M, k), nx, 1, nz);
        slopes.push(P);
      }
    } else if (wt === WT_BANK_ROAD) {
      wall(BS.at(bkey('darkConcrete'), mx, mz), x0, z0, x1, z1, BANK_FOOT, 0, BANK_FOOT, 0, nx, nz, tileOf(M, 'darkConcrete'));
    } else if (wt === WT_FASCIA_ROAD) {
      const g = BS.at(bkey('concrete'), mx, mz), tc = tileOf(M, 'concrete');
      wall(g, x0, z0, x1, z1, ROADW_UNDER, 0.95, ROADW_UNDER, 0.95, nx, nz, tc);
      const ix0 = x0 - nx * 0.35, iz0 = z0 - nz * 0.35, ix1 = x1 - nx * 0.35, iz1 = z1 - nz * 0.35;
      wall(g, ix0, iz0, ix1, iz1, 0, 0.95, 0, 0.95, -nx, -nz, tc);
      band(g, x0, z0, x1, z1, -nx * 0.35, -nz * 0.35, 0.95, tc);
    } else if (wt === WT_FASCIA_DECK) {
      wall(BS.at(bkey('concrete'), mx, mz), x0, z0, x1, z1, DECK_UNDER, FOOT_Y + 0.08, DECK_UNDER, FOOT_Y + 0.08, nx, nz, tileOf(M, 'concrete'));
      if (!seam && inDetail(mx, mz, 250)) deckRail(BS, bkey, x0 - nx * 0.12, z0 - nz * 0.12, x1 - nx * 0.12, z1 - nz * 0.12, nx, nz, stats, deckRailStyle(W, mx - nx * 2, mz - nz * 2, OUT));
    } else if (wt === WT_BASIN) {
      const top = LEVEL[hi] === 0 ? 0 : FOOT_Y;
      wall(LS.at('vcWall', mx, mz).col(COL.basin), x0, z0, x1, z1, LAGOON_FLOOR_Y, top, LAGOON_FLOOR_Y, top, nx, nz, 1);
      if (hi === C_DECKL) {                         // a deck over a pond (a boardwalk): railed like the other ped bridges
        if (inDetail(mx, mz, 250)) deckRail(BS, bkey, x0 - nx * 0.12, z0 - nz * 0.12, x1 - nx * 0.12, z1 - nz * 0.12, nx, nz, stats, 'picket');
        railPieces.push({ x0, z0, x1, z1, nx, nz, kind: 'rail' });   // (and solid: src/osm/decks.js colliders)
        stats.boardwalkRailM = (stats.boardwalkRailM || 0) + len;
      } else if (ONLAND12[hi]) {
        const w = lo === C_LAGS ? 1.2 : 0.45;
        band(LS.at('ovA', mx, mz).col(lo === C_LAGS ? COL.sand : COL.coping), x0, z0, x1, z1, -nx * w, -nz * w, FOOT_Y + OV);
      }
    }
  }
  kerbFlush();
  fillSlopeCorners(BS.at.bind(BS), bkey('rock'), tileOf(M, 'rock'), slopes);
  stats.ms.walls = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- markings, crossings, pads, covers, patches
  t = now();
  // The carriageway is drawn from W.roadSurface; the 1 m raster runs up to a metre past it at the kerbs, which put lane
  // arrows on the footpath and covers / green lane edges over the kerb (street audit 2026-10-04). Paint by the drawn
  // surface: next to a raster kerb, the polygons decide.
  const roadIdx = new PolyIndex(W.roadSurface, 50);
  const RDc = c => c === 2 || c === 8;
  const drawnAt = (x, z) => {
    const c = surfAt(x, z);
    if (c < 0) return c;
    const rc = RDc(c);
    if (RDc(surfAt(x + 1, z)) === rc && RDc(surfAt(x - 1, z)) === rc && RDc(surfAt(x, z + 1)) === rc && RDc(surfAt(x, z - 1)) === rc) return c;
    return roadIdx.has(x, z) ? (rc ? c : 2) : (rc ? 3 : c);
  };
  roadMarkings(W, LS, COL, inDetail, stats);
  flatBridgeMarkings(BR.flat, LS, COL, inDetail, stats);
  crossings(W, LS, COL, drawnAt, OUT, stats);
  W._arrows = stats.arrowAt || []; delete stats.arrowAt;     // (the lane arrows painted: tools/audit_streets.mjs)
  holdLines(W, LS, COL, drawnAt, stats);
  if (CITY_PASS) bikeLanes(W, LS, COL, drawnAt, BR, stats, (x, z) => pedIdx.has(x, z) && overWater(x, z));     // green lanes, the CityLink cycleway, bicycle symbols
  roadDetails(W, LS, COL, BR, drawnAt, stats);
  stats.ms.markings = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- bridges: elevated decks, piers
  t = now();
  const BLOCK = new Set([2, 7, 8, 10, 12]);     // no pier on a carriageway, bridge deck, lagoon or the Mall
  // ... nor on a flat road-bridge deck (the raster still says river under the Victoria Bridge busway: map fault f0012,
  // the expressway's columns stood in its lanes), nor in a street-level cycleway / footway's band (piers only)
  const flatIdx = new PolyIndex(BR.flatRings.filter(r => r && r.length > 2).map(r => [r]), 40);
  const isRoadAt = (x, z) => (inPlay(x, z) && BLOCK.has(W.surfaceAt(x, z))) || roadIdx.has(x, z) || pedIdx.has(x, z) || flatIdx.has(x, z);
  BR.pathAt = pathBands(W, BR);
  BR.deckBelow = lowerDecks(BR);
  buildElevated(BR, LS, BS, bkey, M, COL, overWater, isRoadAt, inDetail, stats);
  if ((BR.elev || []).some(r => r.id === VELO_RAMP.way)) veloRampMesh(LS, BS, bkey, M, inDetail, stats);
  flatPiers(BR.flat, BS, bkey, M, overWater, stats, RB);
  pedPiers(W, BS, bkey, M, overWater, pedIdx, stats, RB);
  riverBridgeMeshes(W, RB, LS, BS, bkey, M, COL, stats, OUT, tile);
  if (!B.drop) liftDecals(LS, RB, stats);         // (the baked city: the lifted decals are in the bake)
  footbridges(W, BS, bkey, M, isRoadAt, surfAt, BR, stats);
  deckScreens(W, BR, BS, bkey, M, isRoadAt, stats);
  stats.ms.decks = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- garden shrubs
  t = now();
  // the lowest elevated deck (expressway, ramps) over or within r of a point (Infinity: none): the live build's planting
  // keeps clear of them (map faults f0050/f0051: shrubs and trees through the Riverside Expressway deck). src/osm/decor.js.
  W._elevDeckLow = elevDeckLow(BR);
  shrubs(W, BS, bkey, surfAt, stats, medians);
  stats.ms.shrubs = +(now() - t).toFixed(1);

  // ---------------------------------------------------------------- flush
  t = now();
  const group = new THREE.Group();
  group.name = 'ground';
  const addTris = (k, n) => { stats.tris[k] = (stats.tris[k] || 0) + n; stats.trisTotal += n; };
  for (const g of LS.map.values()) {
    if (!g.n) continue;
    const mat = LM[g.key];
    if (!mat) { stats.missingMaterials.push('local:' + g.key); continue; }
    const mesh = new THREE.Mesh(g.toBuffer(), mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.groundKey = g.key;
    if (mat.transparent) mesh.renderOrder = 1;
    group.add(mesh);
    addTris('L:' + g.key, g.n / 3); stats.trisLocal += g.n / 3;
  }
  for (const g of BS.map.values()) {
    if (!g.n) continue;
    B.add(g.key, g.toBuffer());
    addTris('B:' + g.key, g.n / 3); stats.trisBatcher += g.n / 3;
  }
  stats.meshes = group.children.length;
  // the builders' growable arrays (up to twice what they hold) are done with: the long-lived closures below (updaters,
  // deckYAt, openWater) share this function's scope, which kept every one of them - ~230 MB - alive for the whole game
  for (const S of [LS, BS]) { S.map.clear(); S._g = null; S._k = null; }
  stats.ms.flush = +(now() - t).toFixed(1);
  stats.ms.total = +(now() - T0).toFixed(1);

  // (src/osm/decks.js: what it turns into drivable decks + colliders - flat deck rings, fascia / railing wall pieces,
  //  elevated-deck pier columns [x, z, r, top] and the barrier-less (merge) sides (road._deckMerge, set by buildElevated))
  const res = attachGround({
    stats, group, elevated: BR.heights, flatBridges: new Set(BR.flat.map(r => r.id)), overpass: BR.overpass,
    deckInfo: { flatRings: BR.flatRings, rails: railPieces, piers: BR.piers || [], deg: BR.deg, riverBridges: RB },
    riverBridges: RB, pedKept, flatRings: BR.flatRings, boardwalks: boardwalks.map(r => r.id), materials: LM,
  }, W, scene);
  W._flatDeckRings = BR.flatRings;        // (drawn as road: src/osm/decor.js keeps the street furniture off them)
  // (src/osm/decks.js paints them into the raster as road: the fence round the edge of play counts them as ground now,
  //  before the road network is cut at it - src/osm/boundary_plan.js withDecks)
  if (W.boundary && W.boundary.withDecks) W.boundary.withDecks(BR.flatRings);
  res.kerbs = new Float64Array(kerbs);   // (the live build's only: the kerb lines in the raster are made from it at the end of the
                                         //  city build and baked - src/osm/surfedge.js, src/osm/index.js - then let go)
  if (opts.debug) res.debug = { pieces, part };
  return res;
}

/**
 * The ground's runtime part over its data: the one code path for the live build (buildGround ends here) and the baked
 * gameplay data. D: { stats, group (the live build's local meshes; baked: none), elevated (Map way id -> heights),
 * flatBridges (Set of way ids), overpass (src/osm/overpass.js attachOverpass), deckInfo (live only: src/osm/decks.js),
 * riverBridges, pedKept (the walkway polygons drawn), flatRings, boardwalks, materials (local key -> material) }.
 * Makes the river plane (and its clock), the open-water and drawn-deck tests; adds the river, then the ground group.
 */
export function attachGround(D, W, scene) {
  // ---------------------------------------------------------------- the river
  const water = riverPlane(W);
  scene.add(water);
  const updaters = [(time) => { if (water.material.userData.uTime) water.material.userData.uTime.value = time % 1000; }];
  let group = D.group;
  if (!group) { group = new THREE.Group(); group.name = 'ground'; }
  scene.add(group);
  const elevated = D.elevated, flatBridges = D.flatBridges;
  const res = { updaters, water, stats: D.stats, group, elevated, flatBridges, deckYAt: (road, seg, tt) => deckYAt(elevated, road, seg, tt), overpass: D.overpass };
  if (D.deckInfo) res.deckInfo = D.deckInfo;
  res.riverBridges = D.riverBridges;
  // Open water (src/ragdoll.js: someone knocked off a bridge falls in): the river wherever no deck is drawn over it. The
  // 1 m raster runs a deck's cells up to a metre past its railing (and src/osm/decks.js paints the flat decks over the
  // river as road), so next to a deck the drawn rings decide: in the river's polygon and on no drawn deck = water.
  {
    const OW = makeOpenWater(W, D.pedKept, D.flatRings);   // (src/osm/openwater.js: the online room builds the same)
    res.openWater = OW.openWater; res.onDrawnDeck = OW.onDrawnDeck;
    res.boardwalks = D.boardwalks;                 // (the ped ways drawn as a deck over a pond: tools/test_ground.mjs)
  }
  res.materials = D.materials;                     // (the streamed ground cells draw with these: src/stream/hook.js)
  res.pedKept = D.pedKept; res.flatRings = D.flatRings;   // (what the gameplay-data bake keeps: groundData below)
  return res;
}

// the W fields buildGround leaves for the builders after it (src/osm/decor.js, the audits): carried by the gameplay data
const GROUND_W = ['_cityMedians', '_arrows', '_holdLines', '_rampClearance'];

/**
 * The bake's side (src/stream/gamedata.js): what buildGround made that a phone needs without running it. G: its result;
 * surf: the raster cells it painted ({ idx, val }: src/stream/gamedata.js surfDelta).
 */
export function groundData(G, W, surf) {
  const OP = G.overpass;
  return {
    stats: G.stats, elevated: G.elevated, flatBridges: [...G.flatBridges],
    overpass: { raised: OP.raised, deck: OP.deck, crossings: OP.crossings, structures: OP.structures, skipped: OP.skipped },
    deckInfo: { rails: G.deckInfo.rails, piers: G.deckInfo.piers, deg: G.deckInfo.deg },
    pedKept: G.pedKept, flatRings: G.flatRings, boardwalks: G.boardwalks,
    w: Object.fromEntries(GROUND_W.filter(k => k in W).map(k => [k, W[k]])),
    deckMerge: W.roads.map((r, i) => (r._deckMerge ? [i, r._deckMerge] : null)).filter(Boolean),
    ramps: W.roads.map((r, i) => (r._ramp ? [i, r.pts, r.nodes || null] : null)).filter(Boolean),   // (smoothRamps' split pieces)
    surf,
  };
}

/**
 * The phone's side: buildGround's result and its side effects from the gameplay data (groundData above), in the order
 * the live build leaves them - the W fields and the painted cells first, then the river, the ground group, the open-water
 * tests (attachGround), then the fence's view of the decks.
 */
export function groundFromData(D, W, scene, M) {
  for (const [k, v] of Object.entries(D.w)) W[k] = v;
  const S = W.surf; for (let i = 0; i < D.surf.idx.length; i++) S[D.surf.idx[i]] = D.surf.val[i];
  for (const [i, a] of D.deckMerge) W.roads[i]._deckMerge = a;
  for (const [i, pts, nodes] of D.ramps || []) { const r = W.roads[i]; r.pts = pts; if (nodes) r.nodes = nodes; r._ramp = true; }
  const OP = W._overpasses = attachOverpass(D.overpass, W);
  const stats = D.stats, LM = localMaterials(M, { missingMaterials: stats.missingMaterials || [] });
  const res = attachGround({
    stats, group: null, elevated: D.elevated, flatBridges: new Set(D.flatBridges), overpass: OP,
    deckInfo: { flatRings: D.flatRings, rails: D.deckInfo.rails, piers: D.deckInfo.piers, deg: D.deckInfo.deg, riverBridges: W.riverBridges || null },
    riverBridges: W.riverBridges || null, pedKept: D.pedKept, flatRings: D.flatRings, boardwalks: D.boardwalks, materials: LM,
  }, W, scene);
  W._flatDeckRings = D.flatRings;
  if (W.boundary && W.boundary.withDecks) W.boundary.withDecks(D.flatRings);
  return res;
}

/** Deck height of an elevated road at segment `seg` (pts[seg] -> pts[seg+1]) and fraction t; 0 for ground/flat roads. */
export function deckYAt(elevated, road, seg, t = 0) {
  const h = elevated && road && elevated.get(road.id);
  if (!h) return 0;
  const i = Math.max(0, Math.min(h.length - 1, seg | 0)), j = Math.min(h.length - 1, i + 1);
  return h[i] + (h[j] - h[i]) * t + 0.03;
}

// ------------------------------------------------------------------ wall pieces from the sweep (vertical + horizontal)
function collectPieces(part) {
  const { WV, nW, HF, HI, nH, Z, xAt } = part, out = [];
  for (let i = 0; i < nW; i++) {
    const e = WV[i * 5], a = WV[i * 5 + 1], b = WV[i * 5 + 2], z0 = Z[WV[i * 5 + 3]], z1 = Z[WV[i * 5 + 4]];
    const x0 = xAt(e, z0), x1 = xAt(e, z1), dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
    if (!(len > 1e-6)) continue;
    let nx = dz / len, nz = -dx / len;                    // points to the right (+x side) of the edge
    let lo = b, hi = a;
    if (LEVEL[a] < LEVEL[b]) { nx = -nx; nz = -nz; lo = a; hi = b; }
    out.push({ x0, z0, x1, z1, nx, nz, lo, hi, len });
  }
  for (let i = 0; i < nH; i++) {
    const x0 = HF[i * 2], x1 = HF[i * 2 + 1], z = Z[HI[i * 3]], a = HI[i * 3 + 1], b = HI[i * 3 + 2];   // a below (smaller z), b above
    const len = x1 - x0;
    if (!(len > 1e-6)) continue;
    if (LEVEL[a] < LEVEL[b]) out.push({ x0, z0: z, x1, z1: z, nx: 0, nz: -1, lo: a, hi: b, len });
    else out.push({ x0, z0: z, x1, z1: z, nx: 0, nz: 1, lo: b, hi: a, len });
  }
  return out;
}
// riprap: close the wedge gaps between neighbouring slope quads at convex corners
function fillSlopeCorners(at, key, tl, slopes) {
  const ends = new Map(), kf = (x, z) => x.toFixed(3) + ',' + z.toFixed(3);
  for (const P of slopes) for (const [x, z] of [[P.x0, P.z0], [P.x1, P.z1]]) { const k = kf(x, z); let a = ends.get(k); if (!a) ends.set(k, a = []); a.push({ P, x, z }); }
  const d = 3.4;
  for (const a of ends.values()) {
    if (a.length !== 2) continue;
    const [p, q] = a, n1 = p.P, n2 = q.P;
    if (n1.nx * n2.nx + n1.nz * n2.nz > 0.9995) continue;
    const x = p.x, z = p.z;
    tri3(at(key, x, z), x, FOOT_Y, z, x + n1.nx * d, BANK_FOOT, z + n1.nz * d, x + n2.nx * d, BANK_FOOT, z + n2.nz * d, tl, 0, 1, 0);
  }
}
// galvanised river-walk railing: posts, top rail, two cables
function riverRail(g, x0, z0, x1, z1, stats) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.3) return;
  const n = Math.max(1, Math.round(len / 2.4));
  for (let i = 0; i < n; i++) { const f = i / n; post(g, x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, FOOT_Y, FOOT_Y + 1.1, 0.06, 2, false); stats.railPosts++; }
  boxAlong(g, x0, z0, x1, z1, FOOT_Y + 1.06, FOOT_Y + 1.12, 0.035);
  boxAlong(g, x0, z0, x1, z1, FOOT_Y + 0.72, FOOT_Y + 0.735, 0.008);
  boxAlong(g, x0, z0, x1, z1, FOOT_Y + 0.38, FOOT_Y + 0.395, 0.008);
}
// where the riverwalk's bollards and chain stop: a ferry terminal's pier leaves the bank there (src/ferry/model.js
// planTerminalAccess: the North Quay pier starts at its B.gangway x0, z0 and runs out along it). Capsules [ax, az, bx, bz, r].
const RIVERWALK_OPEN = [[-51.47 + 0.79 * 1.5, 404.35 + 0.61 * 1.5, -51.47 - 0.79 * 4, 404.35 - 0.61 * 4, 2.1]];   // North Quay
// the parts of x0,z0 -> x1,z1 outside every capsule in open, as [[a, b], ...]
function outsideOpenings(x0, z0, x1, z1, open) {
  const L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(L / 0.1)), out = [];
  const inside = t => {
    const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
    for (const [ax, az, bx, bz, r] of open) {
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      let u = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
      if (Math.hypot(ax + dx * u - x, az + dz * u - z) < r) return true;
    }
    return false;
  };
  let s = -1;
  for (let k = 0; k <= n; k++) {
    const t = k / n, inn = inside(t);
    if (!inn && s < 0) s = t;
    if ((inn || k === n) && s >= 0) { const e = inn ? (k - 1) / n : t; if (e > s) out.push([[x0 + (x1 - x0) * s, z0 + (z1 - z0) * s], [x0 + (x1 - x0) * e, z0 + (z1 - z0) * e]]); s = -1; }
  }
  return out;
}// CBD river edge (Eagle St Pier, Riverside): round-topped concrete bollards with heavy black chain (REFERENCE 07)
function bollardChain(g, gc, x0, z0, x1, z1, tc, stats) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.5) return;
  const n = Math.max(1, Math.round(len / 2.6)), y = FOOT_Y;
  for (let i = 0; i <= n; i++) {
    if (i === n && len < 2) break;
    const f = i / n, x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f;
    cylY(g, x, z, 0.17, y, y + 0.82, 8, tc);
    cylY(g, x, z, 0.1, y + 0.82, y + 0.9, 8, tc);
    disc(g, x, z, 0.1, y + 0.9, 8, tc);
    stats.railPosts++;
    if (i < n) {                                          // sagging chain to the next bollard
      const xn = x0 + (x1 - x0) * (i + 1) / n, zn = z0 + (z1 - z0) * (i + 1) / n, xm = (x + xn) / 2, zm = (z + zn) / 2;
      beam3(gc, x, y + 0.72, z, xm, y + 0.5, zm, 0.035); beam3(gc, xm, y + 0.5, zm, xn, y + 0.72, zn, 0.035);
    }
  }
}
// white steel picket railing (Victoria Bridge walkway / bus deck divider)
function picketRail(g, x0, z0, x1, z1, y, stats) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.3) return;
  const n = Math.max(1, Math.round(len / 1.5));
  for (let i = 0; i < n; i++) { const f = i / n; post(g, x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, y, y + 1.15, 0.06, 2, false); stats.railPosts++; }
  boxAlong(g, x0, z0, x1, z1, y + 1.1, y + 1.16, 0.035);
  boxAlong(g, x0, z0, x1, z1, y + 0.55, y + 0.59, 0.02);
}
// flat vertical bars from y0 to y1 every `step` m along a rail line, drawn from both sides
function pickets(g, x0, z0, x1, z1, nx, nz, y0, y1, step) {
  const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / step)), ux = (x1 - x0) / len * 0.02, uz = (z1 - z0) / len * 0.02;
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n, x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f;
    wall(g, x - ux, z - uz, x + ux, z + uz, y0, y1, y0, y1, nx, nz, 1);
    wall(g, x + ux, z + uz, x - ux, z - uz, y0, y1, y0, y1, -nx, -nz, 1);
  }
}
// which railing a walkway deck edge gets (street check, Area 7: every river bridge read as glass panels): the Victoria
// Bridge a heavy white post-and-rail balustrade, the Goodwill, Kurilpa and Neville Bonner bridges steel picket screens
const PICKET_DECKS = new Set(['Goodwill Bridge', 'Kurilpa Bridge', 'Neville Bonner Bridge']);
const VICTORIA_BR = [-344.35, 438.8, -179.28, 343.76];            // the busway deck's centreline, Cultural Centre -> Queen St
function deckRailStyle(W, x, z, OUT) {
  const [ax, az, bx, bz] = VICTORIA_BR, dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  if (Math.hypot(x - ax - dx * t, z - az - dz * t) < 16) return 'white';
  const r = W.nearestRoad && W.nearestRoad(x, z, 8, false, OUT, true);
  return r && r.road && PICKET_DECKS.has(r.road.name) ? 'picket' : 'glass';
}
// ped bridge railing: chrome posts + handrail, glass infill (or a style from deckRailStyle)
function deckRail(BS, bkey, x0, z0, x1, z1, nx, nz, stats, style = 'glass') {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.3) return;
  const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, y = FOOT_Y;
  if (style === 'white') {                        // squat white posts, a heavy white top rail and a lower rail, fine dark pickets
    const g = BS.at(bkey('white'), mx, mz), n = Math.max(1, Math.round(len / 2.5));
    for (let i = 0; i < n; i++) { const f = i / n; post(g, x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, y, y + 1.22, 0.28); stats.railPosts++; }
    boxAlong(g, x0, z0, x1, z1, y + 1.0, y + 1.15, 0.11);
    boxAlong(g, x0, z0, x1, z1, y + 0.06, y + 0.2, 0.08);
    pickets(BS.at(bkey('black'), mx, mz), x0, z0, x1, z1, nx, nz, y + 0.2, y + 1.0, 0.16);
    return;
  }
  if (style === 'picket') {                       // grey steel posts and handrail over a screen of flat vertical bars
    const g = BS.at(bkey('steel'), mx, mz), n = Math.max(1, Math.round(len / 2.4));
    for (let i = 0; i < n; i++) { const f = i / n; post(g, x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, y, y + 1.22, 0.08); stats.railPosts++; }
    boxAlong(g, x0, z0, x1, z1, y + 1.15, y + 1.22, 0.04);
    boxAlong(g, x0, z0, x1, z1, y + 0.08, y + 0.13, 0.02);
    pickets(g, x0, z0, x1, z1, nx, nz, y + 0.13, y + 1.15, 0.13);
    return;
  }
  const g = BS.at(bkey('chrome'), mx, mz);
  const n = Math.max(1, Math.round(len / 1.8));
  for (let i = 0; i < n; i++) { const f = i / n; post(g, x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, y, y + 1.12, 0.05, 2, false); stats.railPosts++; }
  boxAlong(g, x0, z0, x1, z1, y + 1.1, y + 1.16, 0.04);
  boxAlong(BS.at(bkey('glass'), mx, mz), x0, z0, x1, z1, y + 0.12, y + 1.02, 0.012);
}

// ------------------------------------------------------------------ bridges: flat vs elevated, deck heights
const ELEV_HW = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
const STONE_KERB = /^(Edward|Adelaide|Albert|Ann|Creek|Elizabeth|Charlotte|Queen) Street$/;
const YELLOW_HW = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'trunk', 'primary_link', 'secondary_link', 'tertiary_link']);

function planBridges(W, pedIdx, stats) {
  let elev = [];
  const flat = [];
  const tmp = new Float64Array(6);
  const OP = overpassesOf(W);   // overpasses raised over the streets they cross (src/osm/overpass.js)
  for (const r of W.roads) {
    // (a motorway / trunk link OSM layers up without a bridge tag is the embankment its bridge climbs from: graded with it,
    // so the ramp doesn't start from the street right before the road it bridges: Gardens Point Rd, the Turbot St exit)
    const bank = !r.bridge && r.layer >= 1 && r.hw && r.hw.endsWith('_link') && ELEV_HW.has(r.hw);
    if ((!r.bridge && !bank) || !(r.layer >= 1) || !CAR_TYPES.has(r.hw) || r.area || !r.pts || r.pts.length < 2) continue;
    if (OP.raised.has(r.id)) continue;
    if (r.hw === 'service') { stats.serviceBridgesSkipped++; continue; }
    let isE = ELEV_HW.has(r.hw);
    if (isE && r.hw.startsWith('trunk') && r.play) {   // walkable walkways alongside (flat at 0.12) keep a trunk bridge deck flat too
      const S = cumLen(r.pts), L = S[S.length - 1];
      let hit = 0, n = 0;
      for (let s = 0; s <= L; s += 6) {
        atLen(r.pts, S, s, tmp);
        const px = tmp[3], pz = -tmp[2], o = r.w / 2 + 2;
        n++;
        if (pedIdx.has(tmp[0] + px * o, tmp[1] + pz * o) || pedIdx.has(tmp[0] - px * o, tmp[1] - pz * o)) hit++;
      }
      if (n && hit / n > 0.4) isE = false;
    }
    (isE ? elev : flat).push(r);
  }
  // pass 1: heights; roads that never really leave the ground become flat; pass 2 with those as ground anchors
  let H = deckHeights(W, elev);
  const demote = new Set();
  for (const comp of H.mainComps) if (comp.maxH < 0.7 * comp.H) for (const r of comp.roads) demote.add(r);
  for (const r of elev) if (r.hw.endsWith('_link')) { const h = H.heights.get(r.id); if (Math.max(...h) < 1.0) demote.add(r); }
  if (demote.size) {
    for (const r of demote) flat.push(r);
    elev = elev.filter(r => !demote.has(r));
    H = deckHeights(W, elev);
  }
  smoothRamps(W, elev, H.heights);           // (map faults f0038, f0042, f0054, f0055, f0068-f0070: bumpy ramps)
  for (const r of OP.ways) { elev.push(r); H.heights.set(r.id, OP.raised.get(r.id)); }
  stats.elevatedRoads = elev.length; stats.flatBridgeRoads = flat.length; stats.demotedBridges = demote.size; stats.raisedOverpasses = OP.structures.length;
  const deg = new Map();       // elevated ways meeting at a node (free deck ends get an abutment wall)
  for (const r of elev) for (const id of [r.nodes ? r.nodes[0] : null, r.nodes ? r.nodes[r.nodes.length - 1] : null]) if (id !== null) deg.set(id, (deg.get(id) || 0) + 1);
  return { elev, flat, heights: H.heights, deg, overpass: OP };
}
// Deck heights per node of the elevated ways: mainline (motorway/trunk) sits at H (Riverside Expressway 9 m, else
// layer * 4.5) and ramps at GRADE down to the ends of its chains that meet ground roads; links are interpolated
// (harmonic = piecewise linear in length) between their anchored ends: ground roads (0) and the mainline.
// Ramps rode as straight pieces between OSM nodes 20-60 m apart: the grade jumped at every node (0 -> 13 % at a ramp
// foot, 13 -> 1 % at its crest), a bump at speed. Each elevated way is densified to 10 m beside its grade changes (same line, its heights
// interpolated) and its heights smoothed along it (a 3-pass 8 m running mean: a vertical curve; level past an end on
// the ground), keeping its ends and
// every node another road shares exactly where they were, so ways still meet at the same height.
const RAMP_STEP = 10, RAMP_WIN = 8;
function smoothRamps(W, elev, heights) {
  const uses = new Map();
  for (const r of W.roads) for (const id of r.nodes || []) uses.set(id, (uses.get(id) || 0) + 1);
  for (const r of elev) {
    const h0 = heights.get(r.id);
    if (!h0 || r._dense || STORY.ids.includes(r.id) || CCB.ids.includes(r.id) || r.pts.length < 2) continue;
    // the nodes where the grade changes (> 2 %), and the ends on the ground: only the pieces beside them are split
    const P = r.pts, m = P.length, g = new Float64Array(m - 1), kink = new Uint8Array(m);
    for (let i = 0; i < m - 1; i++) g[i] = (h0[i + 1] - h0[i]) / Math.max(0.5, Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]));
    for (let i = 1; i < m - 1; i++) if (Math.abs(g[i] - g[i - 1]) > 0.02) kink[i] = 1;
    if (h0[0] < 0.3 && Math.abs(g[0]) > 0.02) kink[0] = 1;
    if (h0[m - 1] < 0.3 && Math.abs(g[m - 2]) > 0.02) kink[m - 1] = 1;
    if (!kink.some(v => v)) continue;
    const pts = [], nodes = [], hs = [], fix = [];
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1], n = kink[i] || kink[i + 1] ? Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / RAMP_STEP)) : 1;
      for (let k = 0; k < n; k++) {
        pts.push(k ? [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n] : a);
        nodes.push(k ? 'ramp:' + r.id + ':' + i + ':' + k : r.nodes ? r.nodes[i] : 'r' + r.id + ':' + i);
        hs.push(h0[i] + (h0[i + 1] - h0[i]) * k / n);
        fix.push(k === 0 && (i === 0 || (r.nodes && (uses.get(r.nodes[i]) || 0) > 1)));
      }
    }
    const L = r.pts.length - 1;
    pts.push(r.pts[L]); nodes.push(r.nodes ? r.nodes[L] : 'r' + r.id + ':' + L); hs.push(h0[L]); fix.push(true);
    const n = pts.length, S = new Float64Array(n);
    for (let i = 1; i < n; i++) S[i] = S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    let cur = Float64Array.from(hs);
    // the height at arc length t (past an end: level there if that end is on the ground, else on along its grade)
    const at = (A, t) => {
      if (t <= 0) return A[0] < 0.3 || n < 2 ? A[0] : A[0] + (A[1] - A[0]) / Math.max(1e-6, S[1]) * t;
      if (t >= S[n - 1]) return A[n - 1] < 0.3 || n < 2 ? A[n - 1] : A[n - 1] + (A[n - 1] - A[n - 2]) / Math.max(1e-6, S[n - 1] - S[n - 2]) * (t - S[n - 1]);
      let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= t) lo = m; else hi = m; }
      return A[lo] + (A[hi] - A[lo]) * (t - S[lo]) / Math.max(1e-6, S[hi] - S[lo]);
    };
    for (let pass = 0; pass < 3; pass++) {
      const nx = Float64Array.from(cur);
      for (let i = 0; i < n; i++) {
        if (fix[i]) continue;
        let sum = 0, cnt = 0;
        for (let d = -RAMP_WIN; d <= RAMP_WIN; d += 1) { sum += at(cur, S[i] + d); cnt++; }
        nx[i] = Math.min(hs[i] + 0.2, Math.max(hs[i], sum / cnt));   // (never lower: the clearance rampClearance gave it; at most 0.2 m up)
      }
      cur = nx;
    }
    // drop the split points the smoothing left on a straight grade (within 2 cm of the line through their kept
    // neighbours): the slope only changes at the rest, so the extra mesh pieces there were needless (ground tri cap)
    const keep = [0];
    for (let i = 1; i < n - 1; i++) {
      if (!String(nodes[i]).startsWith('ramp:')) { keep.push(i); continue; }
      const a = keep[keep.length - 1], b = i + 1;
      const lin = cur[a] + (cur[b] - cur[a]) * (S[i] - S[a]) / Math.max(1e-6, S[b] - S[a]);
      let straight = Math.abs(cur[i] - lin) < 0.02;
      for (let j = a + 1; straight && j < i; j++) straight = Math.abs(cur[j] - (cur[a] + (cur[b] - cur[a]) * (S[j] - S[a]) / Math.max(1e-6, S[b] - S[a]))) < 0.02;
      if (!straight) keep.push(i);
    }
    keep.push(n - 1);
    r.pts = keep.map(i => pts[i]); if (r.nodes) r.nodes = keep.map(i => nodes[i]); r._ramp = true;
    heights.set(r.id, Float32Array.from(keep.map(i => cur[i])));
  }
}

function deckHeights(W, elev) {
  const elevSet = new Set(elev), ground = new Set();
  for (const r of W.roads) if (CAR_TYPES.has(r.hw) && !r.area && !elevSet.has(r) && !(r.bridge && r.layer >= 1 && r.hw === 'service')) for (const id of r.nodes || []) ground.add(id);
  const Hof = r => (/Riverside Expressway/i.test(r.name || '') ? 9 : Math.max(1, r.layer || 1) * 4.5);
  const idx = new Map(), N = [];
  const idsOf = r => r.nodes || r.pts.map((_, i) => 'r' + r.id + ':' + i);
  const node = (id, p) => {
    let i = idx.get(id);
    if (i === undefined) { i = N.length; idx.set(id, i); N.push({ id, adjM: [], adjL: [], Hm: 0, Hl: 0, main: false, ground: ground.has(id), h: 0, fixed: false }); }
    return i;
  };
  for (const r of elev) {
    const link = r.hw.endsWith('_link'), H = Hof(r), ids = idsOf(r);
    for (let i = 0; i < r.pts.length; i++) {
      const a = node(ids[i], r.pts[i]);
      if (link) N[a].Hl = Math.max(N[a].Hl, H); else { N[a].main = true; N[a].Hm = Math.max(N[a].Hm, H); }
      if (i) {
        const b = node(ids[i - 1], r.pts[i - 1]), len = Math.max(0.5, Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
        (link ? N[a].adjL : N[a].adjM).push([b, len]); (link ? N[b].adjL : N[b].adjM).push([a, len]);
      }
    }
  }
  // mainline anchors: ground-connected nodes at the END of a mainline chain (mid-chain ground roads are ramps that
  // should have been elevated in OSM; they must not pull the expressway down)
  const dist = new Float64Array(N.length).fill(Infinity), heap = [];
  const hpush = (d, i) => { heap.push([d, i]); let c = heap.length - 1; while (c) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
  const hpop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  for (let i = 0; i < N.length; i++) if (N[i].main && N[i].ground && N[i].adjM.length <= 1) { dist[i] = 0; hpush(0, i); }
  while (heap.length) {
    const [d, i] = hpop();
    if (d > dist[i]) continue;
    for (const [j, l] of N[i].adjM) if (d + l < dist[j]) { dist[j] = d + l; hpush(d + l, j); }
  }
  for (let i = 0; i < N.length; i++) {
    const n = N[i];
    if (n.main) { n.h = Math.min(n.Hm, GRADE * dist[i]); n.fixed = true; }
    else if (n.ground) { n.h = 0; n.fixed = true; }
  }
  mergeTapers(elev, idsOf, idx, N);
  // links: harmonic interpolation between fixed ends; unanchored chains stay at their layer height
  const free = [];
  for (let i = 0; i < N.length; i++) if (!N[i].fixed) free.push(i);
  const seen = new Uint8Array(N.length), fr = [], comps = [], linkComp = new Int32Array(N.length).fill(-1);
  for (const s0 of free) {
    if (seen[s0]) continue;
    const comp = [], st = [s0]; seen[s0] = 1; let anch = false;
    while (st.length) {
      const i = st.pop(); comp.push(i);
      for (const [j] of N[i].adjL) { if (N[j].fixed) { anch = true; continue; } if (!seen[j]) { seen[j] = 1; st.push(j); } }
    }
    for (const i of comp) { N[i].h = anch ? N[i].Hl * 0.5 : N[i].Hl; if (anch) fr.push(i); linkComp[i] = comps.length; }
    comps.push(comp);
  }
  for (let it = 0; it < 8000; it++) {
    let md = 0;
    for (const i of fr) {
      let s = 0, w = 0;
      for (const [j, l] of N[i].adjL) { s += N[j].h / l; w += 1 / l; }
      if (w > 0) { const h = s / w; const d = Math.abs(h - N[i].h); if (d > md) md = d; N[i].h = h; }
    }
    if (md < 1e-4) break;
  }
  rampClearance(W, elev, elevSet, idsOf, idx, N, comps, linkComp);
  const heights = new Map();
  for (const r of elev) {
    const ids = idsOf(r), h = new Float32Array(r.pts.length);
    for (let i = 0; i < r.pts.length; i++) h[i] = Math.max(0, N[idx.get(ids[i])].h);
    if (STORY.ids.includes(r.id)) for (let i = 0; i < r.pts.length; i++) h[i] = storyDeckY(r.pts[i][1]);   // its real profile
    if (CCB.ids.includes(r.id)) raiseCCB(r, h);
    heights.set(r.id, h);
  }
  // connected mainline components (for demoting short at-grade "bridges")
  const mainComps = [], compOf = new Map();
  for (const r of elev) {
    if (r.hw.endsWith('_link')) continue;
    const i0 = idx.get(idsOf(r)[0]);
    let c = compOf.get(i0);
    if (c === undefined) {
      c = mainComps.length; mainComps.push({ roads: [], maxH: 0, H: 0 });
      const st = [i0]; compOf.set(i0, c);
      while (st.length) { const i = st.pop(); for (const [j] of N[i].adjM) if (!compOf.has(j)) { compOf.set(j, c); st.push(j); } }
    }
    const C = mainComps[c], h = heights.get(r.id);
    C.roads.push(r); C.H = Math.max(C.H, Hof(r)); for (const v of h) if (v > C.maxH) C.maxH = v;
  }
  return { heights, mainComps };
}
// The Captain Cook Bridge (Pacific Motorway) over the river: 12.7 m clearance over high water (Maritime Safety Queensland).
// From the expressway's height at its CBD end it climbs at CCB.rise to its crest and comes down to Kangaroo Point at the
// motorway grade (the same ramp deckHeights gives it there), so only the river span is lifted. densifyStoryBridge gives
// its ways a point every ~20 m.
function raiseCCB(r, h) {
  const n = r.pts.length, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
  const L = cum[n - 1], northFirst = r.pts[0][1] < r.pts[n - 1][1], h0 = northFirst ? h[0] : h[n - 1];
  for (let i = 0; i < n; i++) {
    const sN = northFirst ? cum[i] : L - cum[i];
    const bump = Math.min(CCB.top, h0 + CCB.rise * sN, GRADE * (L - sN));
    if (bump > h[i]) h[i] = bump;
  }
}
// Ramp clearance (map faults f0007-f0009, f0013, f0014, 2026-10-04). Harmonic grading spreads a link's climb evenly
// from the street to the expressway, so a 200 m ramp was still ~1 m up where OSM has it bridging North Quay, Ann St or
// the Bicentennial Bikeway 30 m from its foot: its embankment wall stood across the street / bikeway, and decks.js let
// traffic drive through it ("upper"). A link component that crosses a street-level road or path lower than it has to
// (deck top CLEAR_CAR / CLEAR_PATH) now climbs from its street end at the grade that clears every crossing (RAMP_G0 ..
// RAMP_GMAX) and holds that height until it must come down to its other anchors at the same grade; it is never lowered.
const CLEAR_CAR = 4.6, CLEAR_PATH = 3.6, RAMP_G0 = 0.06, RAMP_GMAX = 0.135;
const UNDER_PATHS = new Set(['cycleway', 'footway', 'path', 'steps', 'pedestrian', 'track', 'bridleway']);
function rampClearance(W, elev, elevSet, idsOf, idx, N, comps, compOf) {
  const out = W._rampClearance = { raised: 0, crossings: 0, short: [] };
  if (!comps.length) return;
  const OPR = W._overpasses ? W._overpasses.raised : null;
  const CELL = 40, grid = new Map(), segs = [];
  for (const r of W.roads) {      // what runs under a deck at street level: paths and car roads (not ped / raised bridges)
    if (!r.pts || r.pts.length < 2 || r.area || elevSet.has(r) || (r.layer || 0) < 0) continue;
    const path = UNDER_PATHS.has(r.hw);
    if (!path && !CAR_TYPES.has(r.hw)) continue;
    if (path && r.bridge && r.layer >= 1) continue;
    if (OPR && OPR.has(r.id)) continue;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i], s = segs.length;
      segs.push([a[0], a[1], b[0], b[1], path ? CLEAR_PATH : CLEAR_CAR, r]);
      for (let cx = Math.floor(Math.min(a[0], b[0]) / CELL); cx <= Math.floor(Math.max(a[0], b[0]) / CELL); cx++)
        for (let cz = Math.floor(Math.min(a[1], b[1]) / CELL); cz <= Math.floor(Math.max(a[1], b[1]) / CELL); cz++) {
          const k = cx * 100003 + cz; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(s);
        }
    }
  }
  // link distance from each free node to the nearest street-level anchor (through free nodes only)
  const dG = new Float64Array(N.length).fill(Infinity), q = [];
  for (let i = 0; i < N.length; i++) if (N[i].fixed && N[i].ground && !N[i].main && N[i].adjL.length) { dG[i] = 0; q.push(i); }
  while (q.length) {                                    // (small graphs: a plain label-correcting queue)
    const i = q.shift();
    for (const [j, l] of N[i].adjL) if (!N[j].fixed && dG[i] + l < dG[j] - 1e-6) { dG[j] = dG[i] + l; q.push(j); }
  }
  // crossings: link segment x street-level way, no shared node
  const need = new Float64Array(comps.length), reqMax = new Float64Array(comps.length), X = [];
  for (const r of elev) {
    if (!r.hw.endsWith('_link')) continue;
    const ids = idsOf(r), own = new Set(r.nodes || []), P = r.pts;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], ia = idx.get(ids[i - 1]), ib = idx.get(ids[i]);
      const c = compOf[ia] >= 0 ? compOf[ia] : compOf[ib];
      if (c < 0) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), seen = new Set();
      for (let cx = Math.floor(Math.min(a[0], b[0]) / CELL); cx <= Math.floor(Math.max(a[0], b[0]) / CELL); cx++)
        for (let cz = Math.floor(Math.min(a[1], b[1]) / CELL); cz <= Math.floor(Math.max(a[1], b[1]) / CELL); cz++)
          for (const s of grid.get(cx * 100003 + cz) || []) {
            if (seen.has(s)) continue; seen.add(s);
            const S = segs[s];
            if (S[5].nodes && S[5].nodes.some(id => own.has(id))) continue;          // its own approach / a junction
            const rx = b[0] - a[0], rz = b[1] - a[1], sx = S[2] - S[0], sz = S[3] - S[1], den = rx * sz - rz * sx;
            if (Math.abs(den) < 1e-9) continue;
            const qx = S[0] - a[0], qz = S[1] - a[1], t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
            if (t < 0 || t > 1 || u < 0 || u > 1) continue;
            out.crossings++;
            // where the street's band first meets the deck's (an oblique street passes under its edge sooner)
            const sl = Math.hypot(sx, sz) || 1, sin = Math.abs(rx * sz - rz * sx) / ((len || 1) * sl);
            const reach = ((S[5].w || 3) / 2 + (r.w / 2 + 0.9) * Math.sqrt(Math.max(0, 1 - sin * sin))) / Math.max(0.35, sin);
            const h = N[ia].h + (N[ib].h - N[ia].h) * t, req = S[4];
            if (h - Math.abs(N[ib].h - N[ia].h) / (len || 1) * reach >= req) continue;
            const d = Math.min(dG[ia] + t * len, dG[ib] + (1 - t) * len) - reach;
            if (!isFinite(d) || d < 1) continue;
            need[c] = Math.max(need[c], req / d); reqMax[c] = Math.max(reqMax[c], req);
            X.push([ia, ib, t, req, r.id, S[5].id, a[0] + rx * t, a[1] + rz * t]);
          }
    }
  }
  // A ramp passing under another deck (the Queens Wharf ramps run beneath the Riverside Expressway's edge) is not
  // raised into it: at most the other deck's height - CEIL_GAP (its slab + a truck's head room) over a node there.
  // Decks already closer than that (a merge, or a crossing harmonic grading put there) are left as they were.
  const CEIL_GAP = 5.4, pos = new Map(), roadsAt = new Map(), ES = [], EG = new Map();
  for (const r of elev) {
    const ids = idsOf(r);
    for (let i = 0; i < r.pts.length; i++) {
      const k = idx.get(ids[i]); if (!pos.has(k)) pos.set(k, r.pts[i]);
      let a = roadsAt.get(k); if (!a) roadsAt.set(k, a = []); a.push(r);
      if (!i) continue;
      const a0 = r.pts[i - 1], b0 = r.pts[i], s = ES.length;
      ES.push([a0, b0, idx.get(ids[i - 1]), k, r.w / 2 + 0.9, r]);
      for (let cx = Math.floor(Math.min(a0[0], b0[0]) / CELL); cx <= Math.floor(Math.max(a0[0], b0[0]) / CELL); cx++)
        for (let cz = Math.floor(Math.min(a0[1], b0[1]) / CELL); cz <= Math.floor(Math.max(a0[1], b0[1]) / CELL); cz++) {
          const kk = cx * 100003 + cz; let l = EG.get(kk); if (!l) EG.set(kk, l = []); l.push(s);
        }
    }
  }
  const ceilAt = i => {
    const p = pos.get(i), mine = roadsAt.get(i) || [];
    if (!p) return Infinity;
    const myHalf = Math.max(...mine.map(r => r.w / 2 + 0.9));
    let best = Infinity;
    for (let cx = Math.floor(p[0] / CELL) - 1; cx <= Math.floor(p[0] / CELL) + 1; cx++) for (let cz = Math.floor(p[1] / CELL) - 1; cz <= Math.floor(p[1] / CELL) + 1; cz++)
      for (const s of EG.get(cx * 100003 + cz) || []) {
        const [a, b, ia, ib, half, r] = ES[s];
        if (mine.includes(r)) continue;
        const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2));
        if (Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]) > half + myHalf + 2) continue;   // (+2: it may pass over mid-segment)
        const c = N[ia].h + (N[ib].h - N[ia].h) * t - CEIL_GAP;
        if (c >= h0[i] - 1e-6) best = Math.min(best, c);
      }
    return best;
  };
  const h0 = Float64Array.from(N, n => n.h), raised = [];      // (the graded heights before any of this)
  for (let c = 0; c < comps.length; c++) {
    if (!(need[c] > 0)) continue;
    const comp = comps[c], g = Math.min(RAMP_GMAX, Math.max(RAMP_G0, need[c]));
    // how high each node may be and still come down at g to every other anchor (not the street ends)
    const D = new Map(); let cap = 0, anchored = false;
    for (const i of comp) D.set(i, Infinity);
    for (let it = 0, ch = true; ch && it < comp.length + 2; it++) {
      ch = false;
      for (const i of comp) for (const [j, l] of N[i].adjL) {
        const src = N[j].fixed ? (N[j].ground && !N[j].main ? Infinity : N[j].h) : D.get(j);
        if (src + g * l < D.get(i) - 1e-6) { D.set(i, src + g * l); ch = true; }
        if (N[j].fixed && !(N[j].ground && !N[j].main)) { anchored = true; cap = Math.max(cap, N[j].h); }
      }
    }
    if (!anchored) cap = reqMax[c] + 0.4;
    for (const i of comp) {
      if (!isFinite(dG[i])) continue;
      const h = Math.min(g * dG[i], D.get(i), cap, ceilAt(i));
      if (h > N[i].h) N[i].h = h;
    }
    raised.push([comp, g]);
    out.raised++;
  }
  // again once every chain is up (one raised after another may now be over it), then no steeper than g between
  // neighbours (a ceiling over one node eases the climb into and out of it)
  for (const [comp, g] of raised) {
    for (const i of comp) N[i].h = Math.max(h0[i], Math.min(N[i].h, ceilAt(i)));
    for (let it = 0, ch = true; ch && it < comp.length + 2; it++) {
      ch = false;
      for (const i of comp) for (const [j, l] of N[i].adjL) {
        const h = Math.max(h0[i], Math.min(N[i].h, N[j].h + g * l));
        if (h < N[i].h - 1e-6) { N[i].h = h; ch = true; }
      }
    }
  }
  for (const [ia, ib, t, req, deck, under, x, z] of X) {
    const h = N[ia].h + (N[ib].h - N[ia].h) * t;
    if (h < req - 0.05) out.short.push({ deck, under, h: Math.round(h * 100) / 100, req, x: Math.round(x), z: Math.round(z) });
  }
}

// Merge / diverge tapers (deck height logic, owner veh): where a link runs alongside a mainline it is connected to
// (< ~25 deg apart) and their decks still overlap, the link node takes the mainline's height, so the two surfaces meet
// before they part. Harmonic grading alone had exit ramps dropping 1-3 m below the expressway inside its footprint and
// on-ramps climbing alongside it underneath: a car could never change decks there (src/osm/decks.js), and the ramp
// decks cut through the mainline's slab.
function mergeTapers(elev, idsOf, idx, N) {
  const mainOf = new Map();                              // node id -> mainline ways through it
  for (const r of elev) if (!r.hw.endsWith('_link')) for (const id of idsOf(r)) { let a = mainOf.get(id); if (!a) mainOf.set(id, a = []); a.push(r); }
  for (const r of elev) {
    if (!r.hw.endsWith('_link')) continue;
    const ids = idsOf(r), pts = r.pts, n = pts.length, lh = r.w / 2 + 0.9, conn = new Set();
    for (const id of ids) for (const m of mainOf.get(id) || []) conn.add(m);
    if (!conn.size) continue;
    // no steeper than 12 % up from a street-level end of the link (a short on-ramp still merges further along)
    const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const g0 = N[idx.get(ids[0])].ground, g1 = N[idx.get(ids[n - 1])].ground;
    for (let i = 0; i < n; i++) {
      const node = N[idx.get(ids[i])];
      if (node.fixed) continue;
      const cap = g0 || g1 ? 0.12 * Math.min(g0 ? cum[i] : Infinity, g1 ? cum[n - 1] - cum[i] : Infinity) : Infinity;
      const pa = pts[Math.max(0, i - 1)], pb = pts[Math.min(n - 1, i + 1)], dl = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
      const ux = (pb[0] - pa[0]) / dl, uz = (pb[1] - pa[1]) / dl;
      let best = -1;
      for (const m of conn) {
        const mids = idsOf(m), mh = m.w / 2 + 0.9;
        for (let k = 1; k < m.pts.length; k++) {
          const a = m.pts[k - 1], b = m.pts[k], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
          if (L2 < 1e-6) continue;
          const t = ((pts[i][0] - a[0]) * dx + (pts[i][1] - a[1]) * dz) / L2;
          if (t < 0 || t > 1) continue;
          const L = Math.sqrt(L2), d = Math.abs((pts[i][0] - a[0]) * dz - (pts[i][1] - a[1]) * dx) / L;
          if (d > mh + lh - 1.0 || Math.abs(ux * dx + uz * dz) / L < 0.9) continue;
          const ha = N[idx.get(mids[k - 1])].h, hb = N[idx.get(mids[k])].h, h = ha + (hb - ha) * t;
          if (h > best) best = h;
        }
      }
      if (best >= 0) { node.h = Math.min(best, cap); node.fixed = true; }
    }
  }
}

// Street-level cycleways / footways as bands (centreline +- half width, at least 0.9 m): pathAt(x, z) -> is (x, z) in
// one. Ped bridges (decks of their own) and tunnels are left out. (Pier placement: map fault f0012 / pierPath audit.)
const PATH_HW = new Set(['cycleway', 'footway', 'path', 'steps', 'pedestrian', 'track', 'bridleway']);
function pathBands(W, BR) {
  const G = new Map(), CELL = 20, segs = [], elev = new Set(BR.elev);
  for (const r of W.roads) {
    if (!PATH_HW.has(r.hw) || !r.pts || r.pts.length < 2 || r.area || elev.has(r) || (r.bridge && r.layer >= 1) || (r.layer || 0) < 0) continue;
    const half = Math.max(0.9, r.w / 2 - 0.2);
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i], s = segs.length;
      segs.push([a[0], a[1], b[0], b[1], half]);
      for (let cx = Math.floor((Math.min(a[0], b[0]) - half) / CELL); cx <= Math.floor((Math.max(a[0], b[0]) + half) / CELL); cx++)
        for (let cz = Math.floor((Math.min(a[1], b[1]) - half) / CELL); cz <= Math.floor((Math.max(a[1], b[1]) + half) / CELL); cz++) {
          const k = cx * 100003 + cz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(s);
        }
    }
  }
  return (x, z) => {
    const l = G.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (l) for (const s of l) {
      const S = segs[s], dx = S[2] - S[0], dz = S[3] - S[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - S[0]) * dx + (z - S[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (Math.hypot(S[0] + dx * t - x, S[1] + dz * t - z) < S[4]) return true;
    }
    return false;
  };
}

function elevNear(BR) {
  const G = new Map(), CELL = 40, segs = [];
  for (const r of BR.elev) for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], b = r.pts[i], s = segs.length;
    segs.push([a[0], a[1], b[0], b[1], r.w / 2]);
    for (let cx = Math.floor(Math.min(a[0], b[0]) / CELL); cx <= Math.floor(Math.max(a[0], b[0]) / CELL); cx++)
      for (let cz = Math.floor(Math.min(a[1], b[1]) / CELL); cz <= Math.floor(Math.max(a[1], b[1]) / CELL); cz++) {
        const k = cx * 100003 + cz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(s);
      }
  }
  return (x, z, d) => {
    const l = G.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!l) return false;
    for (const s of l) {
      const S = segs[s], dx = S[2] - S[0], dz = S[3] - S[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - S[0]) * dx + (z - S[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (Math.hypot(S[0] + dx * t - x, S[1] + dz * t - z) < S[4] + d) return true;
    }
    return false;
  };
}

// A lower elevated deck under a column (map fault f0036, Clem Jones Promenade: the Riverside Expressway's column stood
// in the lane of the motorway_link ramp running under it). deckBelow(x, z, top, self) = true when (x, z) is on another
// elevated deck's ribbon (barriers included) whose surface there is below `top` (the column's top): the column would
// pass through it. `self` (the column's own road) is skipped. tools/audit_structures.mjs counts these as pierOnDeck.
function lowerDecks(BR) {
  const G = new Map(), CELL = 20, segs = [];
  const OP = BR.overpass, isDeck = (r, i) => !OP || !OP.ways.has(r) || OP.deckSeg(r, i);
  for (const r of BR.elev || []) {
    const h = BR.heights.get(r.id), half = r.w / 2 + 0.9;
    if (!h || !r.pts) continue;
    for (let i = 1; i < r.pts.length; i++) {
      if (!isDeck(r, i - 1)) continue;
      const a = r.pts[i - 1], b = r.pts[i], s = segs.length;
      segs.push([a[0], a[1], b[0], b[1], h[i - 1], h[i], half, r]);
      for (let cx = Math.floor((Math.min(a[0], b[0]) - half) / CELL); cx <= Math.floor((Math.max(a[0], b[0]) + half) / CELL); cx++)
        for (let cz = Math.floor((Math.min(a[1], b[1]) - half) / CELL); cz <= Math.floor((Math.max(a[1], b[1]) + half) / CELL); cz++) {
          const k = cx * 100003 + cz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(s);
        }
    }
  }
  return (x, z, top, self = null) => {
    const l = G.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!l) return false;
    for (const s of l) {
      const S = segs[s];
      if (S[7] === self) continue;
      const dx = S[2] - S[0], dz = S[3] - S[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - S[0]) * dx + (z - S[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = S[0] + dx * t - x, ez = S[1] + dz * t - z;
      if (ex * ex + ez * ez < S[6] * S[6] && S[4] + (S[5] - S[4]) * t < top - 0.3) return true;
    }
    return false;
  };
}

// ------------------------------------------------------------------ the Veloway ramp (src/osm/veloramp.js, f0056)
// a concrete ramp between retaining walls, off the motorway deck's edge down to the footpath; steel railings both sides,
// two bollards at the head. Walls from the ground to the top + a 10 cm upstand, so the inside is never seen.
function veloRampMesh(LS, BS, bkey, M, inDetail, stats) {
  const R = VELO_RAMP, tA = tileOf(M, 'asphalt'), tC = tileOf(M, 'concrete');
  const mx = (R.X0 + R.X1) / 2, mz = (R.ZN + R.ZS) / 2, gS = LS.at('asphalt', mx, mz), gC = BS.at(bkey('concrete'), mx, mz), gW = BS.at(bkey('white'), mx, mz), gB = BS.at(bkey('black'), mx, mz);
  const yN = x => veloSideY(x, R.ZN), yS = x => veloSideY(x, R.ZS), NS = 6;
  // the top: the slope in NS strips (bilinear: each strip nearly flat), then the head up to the deck edge
  for (let k = 0; k < NS; k++) {
    const x0 = R.X0 + (R.HEAD - R.X0) * k / NS, x1 = R.X0 + (R.HEAD - R.X0) * (k + 1) / NS;
    quad3(gS, [x0, yN(x0), R.ZN], [x1, yN(x1), R.ZN], [x1, yS(x1), R.ZS], [x0, yS(x0), R.ZS], tA, 0, 1, 0);
  }
  quad3(gS, [R.HEAD, yN(R.HEAD), R.ZN], [R.EN[0], yN(R.EN[0]), R.ZN], [R.ES[0], yS(R.ES[0]), R.ZS], [R.HEAD, yS(R.HEAD), R.ZS], tA, 0, 1, 0);
  // the side walls (outer face from the ground, a 10 cm upstand inside, the cap) and the railing on each
  const W2 = R.wall, U = R.curb;
  for (const [z, xe, yf, out] of [[R.ZN, R.EN[0], yN, -1], [R.ZS, R.ES[0], yS, 1]]) {
    const zo = z + out * W2, xs = [R.X0, R.X0 + (R.HEAD - R.X0) / 2, R.HEAD, xe];
    for (let i = 1; i < xs.length; i++) {
      const a = xs[i - 1], b = xs[i], ya = yf(a), yb = yf(b);
      wall(gC, a, zo, b, zo, 0, ya + U, 0, yb + U, 0, out, tC);
      wall(gC, a, z, b, z, ya, ya + U, yb, yb + U, 0, -out, tC);
      quad3(gC, [a, ya + U, z], [b, yb + U, z], [b, yb + U, zo], [a, ya + U, zo], tC, 0, 1, 0);
    }
    wall(gC, R.X0, z, R.X0, zo, 0, yf(R.X0) + U, 0, yf(R.X0) + U, -1, 0, tC);   // (the wall's end at the foot)
    // railing: posts every ~2 m, a top rail and a mid rail following the slope
    const zr = z + out * W2 / 2, n = Math.max(2, Math.round((xe - 0.2 - R.X0) / 2));
    for (let k = 0; k <= n; k++) {
      const x = R.X0 + 0.15 + (xe - 0.35 - R.X0) * k / n, y = yf(x) + U;
      if (inDetail(x, zr, 250) || k === 0 || k === n) post(gW, x, zr, y, y + R.rail - U, 0.06, 2, false);
    }
    const xa = R.X0 + 0.15, xb = xe - 0.2;
    for (const h of [R.rail, 0.6]) beam3(gW, xa, yf(xa) + h, zr, R.HEAD, yf(R.HEAD) + h, zr, h === R.rail ? 0.07 : 0.045), beam3(gW, R.HEAD, yf(R.HEAD) + h, zr, xb, yf(xb) + h, zr, h === R.rail ? 0.07 : 0.045);
  }
  // the end under the deck's edge (closes the inside), and the head's bollards
  wall(gC, R.EN[0], R.EN[1], R.ES[0], R.ES[1], 0, yN(R.EN[0]), 0, yS(R.ES[0]), 0.828, -0.561, tC);
  for (const [x, z] of R.bollards) { const y = veloDeckY(x, z); post(gB, x, z, y, y + 1.0, 0.16, 2, true); }
  stats.veloRamp = 1;
}

// ------------------------------------------------------------------ elevated decks (per-road ribbons with ramps)
function buildElevated(BR, LS, BS, bkey, M, COL, overWater, isRoadAt, inDetail, stats) {
  const { elev, heights, deg } = BR;
  if (!elev.length) return;
  // spatial index of elevated segments (merge zones: no barrier where another deck overlaps at the same height)
  const G = new Map(), CELL = 30;
  const segs = [];
  const OP = BR.overpass, isDeck = (r, i) => !OP || !OP.ways.has(r) || OP.deckSeg(r, i);
  for (const r of elev) {
    const h = heights.get(r.id), half = r.w / 2 + 0.9;
    for (let i = 1; i < r.pts.length; i++) {
      if (!isDeck(r, i - 1)) continue;
      const a = r.pts[i - 1], b = r.pts[i], s = segs.length;
      segs.push([a[0], a[1], b[0], b[1], h[i - 1], h[i], half, r, i - 1]);   // (..., the way, its segment index)
      for (let cx = Math.floor(Math.min(a[0], b[0]) / CELL); cx <= Math.floor(Math.max(a[0], b[0]) / CELL); cx++)
        for (let cz = Math.floor(Math.min(a[1], b[1]) / CELL); cz <= Math.floor(Math.max(a[1], b[1]) / CELL); cz++) {
          const k = cx * 100003 + cz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(s);
        }
    }
  }
  const otherDeckSeg = (x, z, y, self, shrink = 0.3, dy = 1.5) => {   // -> the segment of another deck under (x, z), or -1
    const l = G.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!l) return -1;
    for (const s of l) {
      const S = segs[s];
      if (S[7] === self) continue;
      const dx = S[2] - S[0], dz = S[3] - S[1], L2 = dx * dx + dz * dz;
      let tt = L2 > 0 ? ((x - S[0]) * dx + (z - S[1]) * dz) / L2 : 0; tt = tt < 0 ? 0 : tt > 1 ? 1 : tt;
      const ex = S[0] + dx * tt - x, ez = S[1] + dz * tt - z;
      if (ex * ex + ez * ez < (S[6] - shrink) * (S[6] - shrink) && Math.abs(S[4] + (S[5] - S[4]) * tt - y) < dy) return s;
    }
    return -1;
  };
  const onOtherDeck = (x, z, y, self, shrink = 0.3, dy = 1.5) => otherDeckSeg(x, z, y, self, shrink, dy) >= 0;
  // the gap (m, <= 4) from (x, z) out along (nx, nz) to another deck at about height y, beside this one (NaN: none). Two
  // decks side by side with a slot between them showed the street through it (map faults f0048, f0052): the slot is
  // decked over between their barriers.
  const gapTo = (x, z, nx, nz, y, self) => {   // (gapTo.road: that deck's way id, -1 when none; gapTo.seg: its segment)
    gapTo.road = -1; gapTo.seg = -1;
    for (let d = 0.25; d <= 4; d += 0.25) { const s = otherDeckSeg(x + nx * d, z + nz * d, y, self, 0, 0.6); if (s >= 0) { gapTo.road = segs[s][7].id; gapTo.seg = s; return d; } }
    return NaN;
  };
  const tA = tileOf(M, 'asphalt'), tC = tileOf(M, 'concrete'), tD = tileOf(M, 'darkConcrete');
  const atNode = new Map();                              // node id -> elevated ways through it
  for (const r of elev) for (const id of r.nodes || []) { let a = atNode.get(id); if (!a) atNode.set(id, a = []); a.push(r); }
  // low ramps are solid embankments; a 1 m slab from ~3 m up (a 3.6 m deck leaves 2.6 m over a path: rampClearance)
  const soffit = h => (h <= 2.2 ? 0 : Math.min(h - 1.0, (h - 2.2) * 2.2));
  const BAR = 0.9, tmp = new Float64Array(6);
  // pass 1: every deck's pieces (K, per <= 3 m piece of each side) and its wedges first; pass 2 (the drawing) looks at the
  // pieces of the deck beside to decide which of the two draws the one barrier down a slot
  const KSof = new Map();
  for (const r of elev) {
    const pts = r.pts, n = pts.length, hs = heights.get(r.id), half = r.w / 2 + 0.9;
    const KS = new Array(2 * n);
    for (let i = 1; i < n; i++) {
      if (!isDeck(r, i - 1)) continue;
      const a = i - 1, b = i, dx = pts[b][0] - pts[a][0], dz = pts[b][1] - pts[a][1], dl = Math.hypot(dx, dz) || 1, lx = dz / dl, lz = -dx / dl;
      const np = Math.max(1, Math.ceil(dl / 3));
      for (const side of [1, -1]) {
        const nx = lx * side, nz = lz * side, K = new Uint8Array(np);
        for (let k = 0; k < np; k++) {
          const t = (k + 0.5) / np, cx = pts[a][0] + dx * t, cz = pts[a][1] + dz * t;
          const yk = hs[a] + (hs[b] - hs[a]) * t;   // (inside: really overlapping, not a carriageway alongside with its own barrier)
          // (and within 0.6 m of this deck's height: a ramp still climbing alongside keeps its barrier - with 1.5 m the
          //  two merged there with a step between them, map fault f0046)
          K[k] = onOtherDeck(cx + nx * (half - 1.4), cz + nz * (half - 1.4), yk, r, 0.3, 0.6) && onOtherDeck(cx + nx * (half + 0.5), cz + nz * (half + 0.5), yk, r, 0, 0.6) ? 0 : 1;
        }
        // no stranded stub: a run of <= 2 barrier pieces with merged pieces both sides is a merge too (f0052)
        for (let k = 0; k < np;) {
          if (!K[k]) { k++; continue; }
          let e = k; while (e < np && K[e]) e++;
          if (k > 0 && e < np && e - k <= 2) K.fill(0, k, e);
          k = e;
        }
        // the Veloway ramp joins here (src/osm/veloramp.js, map fault f0056): no barrier where its head is outside
        if (r.id === VELO_RAMP.way) for (let k = 0; k < np; k++) {
          const t = (k + 0.5) / np, cx = pts[a][0] + dx * t, cz = pts[a][1] + dz * t;
          if (onVeloRamp(cx + nx * (half + 0.3), cz + nz * (half + 0.3))) { K[k] = 2; stats.veloRampGap = (stats.veloRampGap || 0) + 1; }
        }
        KS[2 * a + (side > 0 ? 0 : 1)] = K;
      }
    }
    // where this deck carries straight on from a WIDER one (the Pacific Motorway, 14.4 m, into the Riverside Expressway,
    // 11.1 m), each side stepped in at the node: a notch with the wider deck's corner and the two barrier ends hanging
    // open (map fault f0053). The step is closed by a wedge of deck with the barrier across it on the diagonal, inside the
    // round cap the deck physics already gives the wider deck there (src/osm/decks.js CAP) so what is drawn is what you
    // drive on. The straight barrier pieces it replaces are K = 2 (no barrier, no collider, not a merge).
    const wedges = [];
    for (const i of [0, n - 1]) {
      const id = r.nodes && r.nodes[i], on = id != null ? atNode.get(id) || [] : [];
      if (on.length !== 2) continue;
      const q = on[0] === r ? on[1] : on[0], qi = q.nodes ? q.nodes.indexOf(id) : -1, qh = heights.get(q.id);
      if (qi !== 0 && qi !== (q.nodes ? q.nodes.length - 1 : -2)) continue;            // (q carries on: it ends here too)
      if (!qh || Math.abs(qh[qi] - hs[i]) > 0.5 || q.w < r.w + 0.6) continue;
      const seg = i === 0 ? 0 : n - 2;
      if (!isDeck(r, seg)) continue;
      const qhalf = q.w / 2 + 0.9, lmax = Math.sqrt(qhalf * qhalf - half * half) * 0.95;
      const dl = Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1]) || 1;
      for (const si of [0, 1]) {
        const K = KS[2 * seg + si]; if (!K) continue;
        const np = K.length, pl = dl / np, m = Math.min(np - 1, Math.floor(lmax / pl));
        if (m < 1) continue;
        // (the pieces by the node may read as merged: the wider deck's round end is there. The barrier must carry on
        //  past the wedge, or another deck is alongside and there is no step to close)
        if (K[i === 0 ? m : np - 1 - m] !== 1) continue;
        for (let j = 0; j < m; j++) K[i === 0 ? j : np - 1 - j] = 2;
        wedges.push({ seg, si, end: i, t: i === 0 ? m / np : 1 - m / np, out: qhalf - half });
      }
    }
    KSof.set(r, { KS, wedges });
  }
  for (const r of elev) {
    const pts = r.pts, n = pts.length, hs = heights.get(r.id), half = r.w / 2 + 0.9;
    const L = offsetDeck(r, half, atNode), R = offsetDeck(r, -half, atNode), Li = offsetDeck(r, half - 0.35, atNode), Ri = offsetDeck(r, -(half - 0.35), atNode);
    const y = i => hs[i] + 0.03;
    // an overpass approach that isn't a bridge in OSM is an embankment between retaining walls, solid to the ground
    const soff = OP && OP.solid(r) ? () => 0 : soffit;
    // barrier or merge, per <= 3 m piece of each side of each segment (decided for the whole road first: a run's end
    // looks at the next segment's first piece). A piece merges only where another deck carries on just OUTSIDE this
    // edge (as well as overlapping it inside): the barrier follows the outline of the decks together. Tested inside the
    // edge only (as it was), a ramp that leaves at a shallow angle merged both its outer side (the edge test point still over the motorway) and the
    // motorway's side (over the ramp) - the outer edge had no barrier for ~25 m over the river (map fault f0049).
    const { KS, wedges } = KSof.get(r);
    // a barrier run that ends where the decks merge (a ramp splitting off or joining) ends in a sloped terminal, as the
    // real concrete barriers do, instead of a square-cut block (map faults f0045, f0046, f0047)
    const TAPER = 2.5, TIP = 0.15;
    const mergedAt = (seg, side, end) => {       // is the piece just past this segment's start (end 0) / end (1) merged?
      const s = end ? seg + 1 : seg - 1;
      if (s >= 0 && s < n - 1) { const K = KS[2 * s + side]; if (!K) return false; const k = K[end ? 0 : K.length - 1]; return k === 0 || k === 3; }   // (3: the deck beside draws the slot's one barrier)
      // past the road's end: the way that carries on is another deck too, so probe 1.5 m beyond the node as K does - the
      // barrier there goes on unless the decks beyond spread past this edge (a ramp splitting off right at the node)
      const i = end ? n - 1 : 0, j = end ? n - 2 : 1, id = r.nodes && r.nodes[i];
      if (id == null || (atNode.get(id) || []).length < 2) return false;
      const dx = pts[i][0] - pts[j][0], dz = pts[i][1] - pts[j][1], dl = Math.hypot(dx, dz) || 1, ux = dx / dl, uz = dz / dl;
      const sg = (side ? -1 : 1) * (end ? 1 : -1), nx = uz * sg, nz = -ux * sg;   // (this side's outward normal)
      const x = pts[i][0] + ux * 1.5, z = pts[i][1] + uz * 1.5;
      return onOtherDeck(x + nx * (half - 1.4), z + nz * (half - 1.4), hs[i], r, 0.3, 0.6) && onOtherDeck(x + nx * (half + 0.5), z + nz * (half + 0.5), hs[i], r, 0, 0.6);
    };
    for (let i = 1; i < n; i++) {
      if (!isDeck(r, i - 1)) continue;
      const a = i - 1, b = i, mx = (pts[a][0] + pts[b][0]) / 2, mz = (pts[a][1] + pts[b][1]) / 2;
      const ya = y(a), yb = y(b), sa = soff(hs[a]), sb = soff(hs[b]);
      const dx = pts[b][0] - pts[a][0], dz = pts[b][1] - pts[a][1], dl = Math.hypot(dx, dz) || 1, lx = dz / dl, lz = -dx / dl;   // left normal
      // deck top
      quad3(LS.at('asphalt', mx, mz), [L[2 * a], ya, L[2 * a + 1]], [R[2 * a], ya, R[2 * a + 1]], [R[2 * b], yb, R[2 * b + 1]], [L[2 * b], yb, L[2 * b + 1]], tA, 0, 1, 0);
      // soffit
      if (sa > 0.05 || sb > 0.05) quad3(BS.at(bkey('darkConcrete'), mx, mz), [L[2 * a], sa, L[2 * a + 1]], [R[2 * a], sa, R[2 * a + 1]], [R[2 * b], sb, R[2 * b + 1]], [L[2 * b], sb, L[2 * b + 1]], tD, 0, -1, 0);
      // sides: fascia + barrier (skipped where another deck overlaps this edge: merges / splits). Decided in <= 3 m
      // pieces, as decks.js splits the colliders: a long segment that a ramp joins only part of the way along kept no
      // barrier at all on that side (its midpoint was over the ramp) - an opening over the street or the river
      // (map faults f0044, f0048, f0049).
      const np = Math.max(1, Math.ceil(dl / 3));
      for (const side of [1, -1]) {
        const O = side > 0 ? L : R, I = side > 0 ? Li : Ri, nx = lx * side, nz = lz * side, g = BS.at(bkey('concrete'), mx, mz);
        const P = (A, t, j) => A[2 * a + j] + (A[2 * b + j] - A[2 * a + j]) * t;
        const si = side > 0 ? 0 : 1, K = KS[2 * a + si];
        ((r._barKeep || (r._barKeep = new Array(2 * n)))[2 * a + (side > 0 ? 0 : 1)] = K);   // decks.js: the same pieces
        // One barrier down the middle of a slot: two decks side by side, up to 4 m apart (decked over between them,
        // below), each drew their own barrier along their edge - two blocks with a slot between, and 'two heads' wherever
        // the decks split or joined (map faults f0076 - f0080). The deck with the lower way id draws one barrier centred
        // in the slot (MODE 1: its centre GB / 2 out from this edge at each piece boundary); the other deck's pieces there
        // are K = 3: no barrier, no collider, not a merge.
        const GB = new Float64Array(np + 1), MODE = new Uint8Array(np);
        for (let j = 0; j <= np; j++) { const t = j / np; GB[j] = gapTo(P(O, t, 0), P(O, t, 1), nx, nz, ya + (yb - ya) * t - 0.03, r); }
        let centred = false;
        for (let k = 0; k < np; k++) {
          if (K[k] !== 1) continue;
          const tm = (k + 0.5) / np, gd = gapTo(P(O, tm, 0), P(O, tm, 1), nx, nz, ya + (yb - ya) * tm - 0.03, r);
          if (!(gd === gd)) continue;                                    // (NaN: no deck beside this piece)
          // the deck beside's own piece there: a barrier (1, or 3: left to this deck) makes it a slot with two; merged
          // (0) or a wedge (2) and its edge has none, so this deck's barrier stays where it is
          const S = segs[gapTo.seg], q = S[7], qK = KSof.get(q);
          const ex = P(O, tm, 0) + nx * gd, ez = P(O, tm, 1) + nz * gd, qdx = S[2] - S[0], qdz = S[3] - S[1], qL2 = qdx * qdx + qdz * qdz || 1;
          const qt = Math.max(0, Math.min(1, ((ex - S[0]) * qdx + (ez - S[1]) * qdz) / qL2)), qside = (ex - S[0]) * qdz - (ez - S[1]) * qdx > 0 ? 0 : 1;   // (its left: 0)
          const qKs = qK && qK.KS[2 * S[8] + qside], qk = qKs ? qKs[Math.min(qKs.length - 1, Math.floor(qt * qKs.length))] : 1;
          if (qk !== 1 && qk !== 3) continue;
          if (!(GB[k] === GB[k])) GB[k] = gd; if (!(GB[k + 1] === GB[k + 1])) GB[k + 1] = gd;
          if (r.id < q.id) { MODE[k] = 1; centred = true; stats.slotBarriersCentred = (stats.slotBarriersCentred || 0) + 1; }
          else { K[k] = 3; stats.slotBarriersSkipped = (stats.slotBarriersSkipped || 0) + 1; }
        }
        // the barrier centre's offset out from this edge at each piece boundary: the slot's centre beside a centred piece
        // (an edge piece next to one eases out to it over its 3 m: no notch where the modes meet), else on the edge
        const CB = new Float64Array(np + 1).fill(-0.175);
        for (let j = 0; j <= np; j++) if ((j > 0 && MODE[j - 1]) || (j < np && MODE[j])) CB[j] = GB[j] / 2;
        if (centred) (r._barOff || (r._barOff = new Array(2 * n)))[2 * a + si] = Float32Array.from(CB);   // decks.js: the collider follows
        const cAt = t => {                            // the barrier centre's offset out from this edge at t (-0.175: on the edge)
          const k = Math.min(np - 1, Math.max(0, Math.floor(t * np + 1e-6)));
          const f = Math.max(0, Math.min(1, t * np - k));
          return CB[k] + (CB[k + 1] - CB[k]) * f;
        };
        const piece = (u0, u1, h0, h1) => {        // the barrier block from u0 to u1, its top h0 -> h1 above the deck
          const c0 = cAt(u0), c1 = cAt(Math.max(u0, u1 - 1e-9));
          const ox0 = P(O, u0, 0) + nx * (c0 + 0.175), oz0 = P(O, u0, 1) + nz * (c0 + 0.175), ox1 = P(O, u1, 0) + nx * (c1 + 0.175), oz1 = P(O, u1, 1) + nz * (c1 + 0.175);
          const ix0 = c0 === -0.175 ? P(I, u0, 0) : P(O, u0, 0) + nx * (c0 - 0.175), iz0 = c0 === -0.175 ? P(I, u0, 1) : P(O, u0, 1) + nz * (c0 - 0.175);
          const ix1 = c1 === -0.175 ? P(I, u1, 0) : P(O, u1, 0) + nx * (c1 - 0.175), iz1 = c1 === -0.175 ? P(I, u1, 1) : P(O, u1, 1) + nz * (c1 - 0.175);
          const y0 = ya + (yb - ya) * u0, y1 = ya + (yb - ya) * u1, s0 = sa + (sb - sa) * u0, s1 = sa + (sb - sa) * u1;
          wall(g, ox0, oz0, ox1, oz1, s0, y0 + h0, s1, y1 + h1, nx, nz, tC);
          wall(g, ix0, iz0, ix1, iz1, y0, y0 + h0, y1, y1 + h1, -nx, -nz, tC);
          quad3(g, [ox0, y0 + h0, oz0], [ix0, y0 + h0, iz0], [ix1, y1 + h1, iz1], [ox1, y1 + h1, oz1], tC, 0, 1, 0);
          return [ox0, oz0, ix0, iz0, y0, ox1, oz1, ix1, iz1, y1];
        };
        const emitRun = (kA, kB) => {               // the barrier over pieces kA .. kB-1 (one mode), tapered where it ends at a merge / the other mode
          let t0 = kA / np, t1 = kB / np;
          // a run that starts / ends at a merge slopes down to the deck over TAPER m (half the run at most)
          const runL = (t1 - t0) * dl;
          const tapS = ((t0 > 0 && K[kA - 1] !== 2) || mergedAt(a, si, 0)) ? Math.min(TAPER, runL / 2) / dl : 0;
          const tapE = ((t1 < 1 && K[kB] !== 2) || mergedAt(a, si, 1)) ? Math.min(TAPER, runL / 2) / dl : 0;
          if (tapS > 0) { const e = piece(t0, t0 + tapS, TIP, BAR); wall(g, e[0], e[1], e[2], e[3], e[4], e[4] + TIP, e[4], e[4] + TIP, -dx / dl, -dz / dl, tC); stats.barrierTapers = (stats.barrierTapers || 0) + 1; }
          if (tapE > 0) { const e = piece(t1 - tapE, t1, BAR, TIP); wall(g, e[7], e[8], e[5], e[6], e[9], e[9] + TIP, e[9], e[9] + TIP, dx / dl, dz / dl, tC); stats.barrierTapers = (stats.barrierTapers || 0) + 1; }
          t0 += tapS; t1 -= tapE;
          if (t1 - t0 <= 1e-6) return;
          // the block in one quad set, or one per piece where its centre moves with the slot
          const cuts = [t0];
          if (centred) for (let k = kA + 1; k < kB; k++) { const t = k / np; if (t > t0 + 1e-6 && t < t1 - 1e-6) cuts.push(t); }
          cuts.push(t1);
          const gw = BS.at(bkey('white'), mx, mz);
          for (let q = 1; q < cuts.length; q++) {
            const u0 = cuts[q - 1], u1 = cuts[q], e = piece(u0, u1, BAR, BAR);
            // white-painted steel rail on the barrier (REFERENCE 09b)
            const cx0 = (e[0] + e[2]) / 2, cz0 = (e[1] + e[3]) / 2, cx1 = (e[5] + e[7]) / 2, cz1 = (e[6] + e[8]) / 2, y0 = e[4], y1 = e[9];
            beam3(gw, cx0, y0 + BAR + 0.32, cz0, cx1, y1 + BAR + 0.32, cz1, 0.09);
            if (inDetail(mx, mz, 250)) {
              const sl = Math.hypot(cx1 - cx0, cz1 - cz0), npp = Math.max(1, Math.round(sl / 2.5)), last = q === cuts.length - 1 && tapE > 0 ? 1 : 0;
              for (let p = 0; p < npp + last; p++) { const f = p / npp; post(gw, cx0 + (cx1 - cx0) * f, cz0 + (cz1 - cz0) * f, y0 + (y1 - y0) * f + BAR, y0 + (y1 - y0) * f + BAR + 0.32, 0.07, 2, false); }
            }
          }
        };
        let k0 = -1, allMerge = true, m0 = -1;
        for (let k = 0; k <= np; k++) {
          let keep = false;
          if (k < np) {
            keep = K[k] === 1;
            if (keep) allMerge = false;
            else if (m0 < 0) m0 = k;      // a merged piece: the fascia only, up to the deck top (one wall per run)
          }
          if (m0 >= 0 && (keep || k === np)) {
            const t0 = m0 / np, t1 = k / np; m0 = -1;
            wall(g, P(O, t0, 0), P(O, t0, 1), P(O, t1, 0), P(O, t1, 1), sa + (sb - sa) * t0, ya + (yb - ya) * t0, sa + (sb - sa) * t1, ya + (yb - ya) * t1, nx, nz, tC);
          }
          if (keep || (k < np && K[k] === 3)) {        // a slot to a deck beside: deck it over (top + soffit), from this outer face to that deck
            const t0 = k / np, t1 = (k + 1) / np, tm = (t0 + t1) / 2, ym = ya + (yb - ya) * tm;
            const gd = gapTo(P(O, tm, 0), P(O, tm, 1), nx, nz, ym - 0.03, r);
            if (gd === gd && gd > 0.2) {
              const e = gd + 0.1, ox0 = P(O, t0, 0), oz0 = P(O, t0, 1), ox1 = P(O, t1, 0), oz1 = P(O, t1, 1), y0 = ya + (yb - ya) * t0, y1 = ya + (yb - ya) * t1;
              // (asphalt, as the deck: in concrete the strip read as a slab standing between the carriageways, f0076 / f0078)
              quad3(LS.at('asphalt', mx, mz), [ox0, y0 - 0.02, oz0], [ox1, y1 - 0.02, oz1], [ox1 + nx * e, y1 - 0.02, oz1 + nz * e], [ox0 + nx * e, y0 - 0.02, oz0 + nz * e], tA, 0, 1, 0);
              const s0 = Math.max(0, Math.min(y0 - 1, sa + (sb - sa) * t0)), s1 = Math.max(0, Math.min(y1 - 1, sa + (sb - sa) * t1));
              if (s0 > 0.05 || s1 > 0.05) quad3(g, [ox0, s0, oz0], [ox0 + nx * e, s0, oz0 + nz * e], [ox1 + nx * e, s1, oz1 + nz * e], [ox1, s1, oz1], tC, 0, -1, 0);
              stats.deckSlots = (stats.deckSlots || 0) + 1;
            }
          }
          if (keep && k0 < 0) k0 = k;
          if (keep || k0 < 0) continue;
          emitRun(k0, k); k0 = -1;
        }
        (r._deckMerge || (r._deckMerge = new Uint8Array(2 * n)))[2 * a + (side > 0 ? 0 : 1)] = allMerge ? 1 : 0;   // decks.js: no barrier collider here
      }
    }
    // the wedges (above): deck top + soffit, the fascia and the barrier on the diagonal from the wider deck's corner
    for (const w of wedges) {
      const a = w.seg, b = a + 1, O = w.si ? R : L, I = w.si ? Ri : Li, ni = w.end === 0 ? a : b;
      const dx = pts[b][0] - pts[a][0], dz = pts[b][1] - pts[a][1], dl = Math.hypot(dx, dz) || 1, side = w.si ? -1 : 1, nx = dz / dl * side, nz = -dx / dl * side;
      const P = (A, t, j) => A[2 * a + j] + (A[2 * b + j] - A[2 * a + j]) * t;
      const Ax = O[2 * ni], Az = O[2 * ni + 1], Cx = Ax + nx * w.out, Cz = Az + nz * w.out, Bx = P(O, w.t, 0), Bz = P(O, w.t, 1);
      const yA = y(ni), yB = y(a) + (y(b) - y(a)) * w.t, sA = soff(hs[ni]), sB = soff(hs[a] + (hs[b] - hs[a]) * w.t);
      const g = BS.at(bkey('concrete'), Ax, Az);
      // (wound so the faces point up / down whichever end and side: by the cross product's sign)
      const up = ((Cx - Ax) * (Bz - Az) - (Cz - Az) * (Bx - Ax)) < 0;
      const T = (p, q2, r2, hy) => (up === (hy > 0) ? quad3(g, p, q2, r2, r2, tC, 0, hy, 0) : quad3(g, p, r2, q2, q2, tC, 0, hy, 0));
      T([Ax, yA - 0.01, Az], [Cx, yA - 0.01, Cz], [Bx, yB - 0.01, Bz], 1);
      if (sA > 0.05 || sB > 0.05) T([Ax, sA, Az], [Cx, sA, Cz], [Bx, sB, Bz], -1);
      // the barrier block C -> B: outer face from the soffit, inner face, top; the rail on it
      const ex = Bx - Cx, ez = Bz - Cz, el = Math.hypot(ex, ez) || 1;
      let ox = ez / el, oz = -ex / el; if (ox * nx + oz * nz < 0) { ox = -ox; oz = -oz; }
      const Cix = Cx - ox * 0.35, Ciz = Cz - oz * 0.35, Bix = P(I, w.t, 0), Biz = P(I, w.t, 1);
      wall(g, Cx, Cz, Bx, Bz, sA, yA + BAR, sB, yB + BAR, ox, oz, tC);
      wall(g, Cix, Ciz, Bix, Biz, yA, yA + BAR, yB, yB + BAR, -ox, -oz, tC);
      quad3(g, [Cx, yA + BAR, Cz], [Cix, yA + BAR, Ciz], [Bix, yB + BAR, Biz], [Bx, yB + BAR, Bz], tC, 0, 1, 0);
      const gw = BS.at(bkey('white'), Ax, Az);
      beam3(gw, (Cx + Cix) / 2, yA + BAR + 0.32, (Cz + Ciz) / 2, (Bx + Bix) / 2, yB + BAR + 0.32, (Bz + Biz) / 2, 0.09);
      ((r._barWedge || (r._barWedge = [])).push([[Cx, Cz], [Bx, Bz], [Bix, Biz], [Cix, Ciz], Math.min(yA, yB), Math.max(yA, yB)]));   // decks.js: its collider
      stats.deckWedges = (stats.deckWedges || 0) + 1;
    }
    // an overpass embankment that ends where an open bridge span begins: close it with an end wall down to the
    // ground (under the span you looked into the fill, and walked into a wall that wasn't drawn)
    if (OP && OP.solid(r)) for (const [i, id] of [[0, r.nodes && r.nodes[0]], [n - 1, r.nodes && r.nodes[n - 1]]]) {
      if (hs[i] < 1 || !isDeck(r, i === 0 ? 0 : n - 2)) continue;
      if (!(atNode.get(id) || []).some(q => q !== r && !OP.solid(q))) continue;
      const j = i === 0 ? 1 : n - 2, dx = pts[i][0] - pts[j][0], dz = pts[i][1] - pts[j][1], dl = Math.hypot(dx, dz) || 1;
      wall(BS.at(bkey('concrete'), pts[i][0], pts[i][1]), L[2 * i], L[2 * i + 1], R[2 * i], R[2 * i + 1], 0, y(i), 0, y(i), dx / dl, dz / dl, tC);
      stats.embankmentEnds = (stats.embankmentEnds || 0) + 1;
    }
    // free deck ends (dead ends in the extract): close with an abutment wall (a way ending at a node in the middle of
    // another deck - the Wickham Tce ramp joining Turbot St - is not a dead end: map faults f0085 / f0086)
    for (const [i, id] of [[0, r.nodes && r.nodes[0]], [n - 1, r.nodes && r.nodes[n - 1]]]) {
      if (hs[i] < 1 || (deg.get(id) || 0) > 1 || (atNode.get(id) || []).length > 1) continue;
      const j = i === 0 ? 1 : n - 2, dx = pts[i][0] - pts[j][0], dz = pts[i][1] - pts[j][1], dl = Math.hypot(dx, dz) || 1;
      wall(BS.at(bkey('darkConcrete'), pts[i][0], pts[i][1]), L[2 * i], L[2 * i + 1], R[2 * i], R[2 * i + 1], 0, y(i), 0, y(i), dx / dl, dz / dl, tD);
    }
    // lane markings on the deck: edge lines + lane dashes (on each run of deck segments)
    if (inDetail(pts[0][0], pts[0][1], 400) || inDetail(pts[n - 1][0], pts[n - 1][1], 400)) {
      const g = LS.at('ovB', pts[0][0], pts[0][1]).col(COL.line), wv = r.w;
      const lanes = r.lanes || Math.max(1, Math.round(wv / 3.5));
      const offs = [];
      if (r.oneway === 0 && lanes >= 2) offs.push(0);
      else for (let k = 1; k < lanes; k++) offs.push(-wv / 2 + k * wv / lanes);
      for (let i0 = 0; i0 < n - 1;) {
        if (!isDeck(r, i0)) { i0++; continue; }
        let i1 = i0; while (i1 < n - 1 && isDeck(r, i1)) i1++;
        const rp = pts.slice(i0, i1 + 1), rh = hs.slice(i0, i1 + 1);
        for (const off of [wv / 2 - 0.35, -(wv / 2 - 0.35)]) ribbonAlong(g, rp, rh, off, 0.15, 0.03 + OV * 2, 0, 0);
        for (const off of offs) ribbonAlong(g, rp, rh, off, 0.12, 0.03 + OV * 2, 3, 9);
        i0 = i1;
      }
    }
    // piers every ~32 m
    const S = cumLen(pts), Ltot = S[n - 1];
    for (let s = 16; s < Ltot - 4; s += 32) {
      atLen(pts, S, s, tmp);
      const si = tmp[4], tt = tmp[5], h = hs[si] + (hs[si + 1] - hs[si]) * tt;
      let bot = soff(h);
      if (bot < 2.2 || !isDeck(r, si)) continue;
      let x = tmp[0], z = tmp[1];
      if (STORY.ids.includes(r.id) && z >= STORY.zN - 5 && z <= STORY.zS + 5) continue;   // the Story Bridge's steel spans on its own piers (landmarks.js)
      const wide = half * 2 > 14;
      let lx = tmp[3], lz = -tmp[2];
      // keep columns out of the carriageways below: every column's whole footprint (its centre and 4 points round it)
      // (over the river too: a flat road-bridge deck runs under the expressway there, map fault f0012), and out of the
      // street-level cycleways / footways (the Bicentennial Bikeway runs under it for a kilometre)
      // ... and off any lower elevated deck running under this one (map fault f0036: the expressway's column stood in the
      // lane of the ramp below it): moved along the way, or (a single column) out to this deck's edge, else left out
      const cr = (wide ? 0.7 : 0.9) + 0.3, pathAt = BR.pathAt || (() => false), deckBelow = BR.deckBelow || (() => false);
      const layouts = wide ? [[half - 3.2, -(half - 3.2)]] : [[0], [half - 1.4], [-(half - 1.4)]];
      let cols = layouts[0];
      const blocked = (cx, cz, top) => isRoadAt(cx, cz) || pathAt(cx, cz) || deckBelow(cx, cz, top, r);
      const fits = (px, pz, top, cs) => cs.every(o => { const cx = px + lx * o, cz = pz + lz * o; return !blocked(cx, cz, top) && !blocked(cx + cr, cz, top) && !blocked(cx - cr, cz, top) && !blocked(cx, cz + cr, top) && !blocked(cx, cz - cr, top); });
      if (!fits(x, z, bot - 0.9, cols)) {
        let ok = false;
        for (const cs of layouts) {                                    // (centred first, all the way along; then at an edge)
          for (const d of cs === layouts[0] ? [4, -4, 8, -8, 12, -12, 16, -16] : [0, 4, -4, 8, -8, 12, -12, 16, -16]) {
            const k = Math.max(0, Math.min(Ltot, s + d));                // (along the way, so a bend keeps it under the deck)
            atLen(pts, S, k, tmp);
            const hk = hs[tmp[4]] + (hs[tmp[4] + 1] - hs[tmp[4]]) * tmp[5], l0x = lx, l0z = lz;
            lx = tmp[3]; lz = -tmp[2];
            if (soff(hk) >= 2.2 && isDeck(r, tmp[4]) && fits(tmp[0], tmp[1], soff(hk) - 0.9, cs)) { x = tmp[0]; z = tmp[1]; bot = soff(hk); cols = cs; ok = true; break; }
            lx = l0x; lz = l0z;
          }
          if (ok) break;
        }
        if (!ok) { stats.piersSkipped = (stats.piersSkipped || 0) + 1; continue; }
      }
      const wet = overWater(x, z), base = wet ? BANK_FOOT : 0, g = BS.at(bkey('concrete'), x, z);
      for (const o of cols) {
        cylY(g, x + lx * o, z + lz * o, wide ? 0.7 : 0.9, base, bot - 0.9, 10, tC);
        (BR.piers || (BR.piers = [])).push([x + lx * o, z + lz * o, wide ? 0.7 : 0.9, bot - 0.9]);   // decks.js: column collider
      }
      boxAlong(g, x + lx * (half - 1), z + lz * (half - 1), x - lx * (half - 1), z - lz * (half - 1), bot - 1.0, bot, 0.8, tC);
      stats.piers++;
    }
  }
}
// ribbon following a polyline at lateral offset with per-point heights (dash = 0: solid)
function ribbonAlong(g, pts, hs, off, w, lift, dash, period) {
  const A = offsetLine(pts, off + w / 2), Bq = offsetLine(pts, off - w / 2), n = pts.length, S = cumLen(pts);
  const Y = i => (hs ? hs[i] : 0) + lift;
  if (!dash) {
    for (let i = 1; i < n; i++) quad3(g, [A[2 * i - 2], Y(i - 1), A[2 * i - 1]], [Bq[2 * i - 2], Y(i - 1), Bq[2 * i - 1]], [Bq[2 * i], Y(i), Bq[2 * i + 1]], [A[2 * i], Y(i), A[2 * i + 1]], 1, 0, 1, 0);
    return;
  }
  const L = S[n - 1];
  for (let s0 = Math.min(1.5, L * 0.2); s0 < L; s0 += period) {
    const s1 = Math.min(L, s0 + dash);
    for (let i = 1; i < n; i++) {
      const a = Math.max(s0, S[i - 1]), b = Math.min(s1, S[i]);
      if (b - a < 0.05) continue;
      const l = S[i] - S[i - 1] || 1, ta = (a - S[i - 1]) / l, tb = (b - S[i - 1]) / l;
      const P = (Arr, tt) => [Arr[2 * i - 2] + (Arr[2 * i] - Arr[2 * i - 2]) * tt, Y(i - 1) + (Y(i) - Y(i - 1)) * tt, Arr[2 * i - 1] + (Arr[2 * i + 1] - Arr[2 * i - 1]) * tt];
      quad3(g, P(A, ta), P(Bq, ta), P(Bq, tb), P(A, tb), 1, 0, 1, 0);
    }
  }
}
function flatPiers(flat, BS, bkey, M, overWater, stats, RB = null) {
  const tmp = new Float64Array(6), tC = tileOf(M, 'concrete');
  for (const r of flat) {
    const S = cumLen(r.pts), L = S[S.length - 1];
    for (let s = 15; s < L - 5; s += 30) {
      atLen(r.pts, S, s, tmp);
      if (!overWater(tmp[0], tmp[1]) || (RB && RB.inBand(tmp[0], tmp[1], 2))) continue;   // (a raised span has its own piers)
      const lx = tmp[3], lz = -tmp[2], hw = r.w * 0.42;
      boxAlong(BS.at(bkey('concrete'), tmp[0], tmp[1]), tmp[0] + lx * hw, tmp[1] + lz * hw, tmp[0] - lx * hw, tmp[1] - lz * hw, BANK_FOOT, ROADW_UNDER + 0.02, 0.7, tC);
      stats.piers++;
    }
  }
}
// overhead footbridges (W.footbridges, tools/build_world.py): ped bridges that cross a street on land stand over it
// (Adelaide St at Anzac Square, Creek St, Cordelia St, QUT's skybridges). A concrete deck with a soffit and parapets on
// columns that keep off the carriageway (and out of the building a bridge runs into); the columns become colliders
// through BR.piers (decks.js). Street check, Phase 2: they used to be painted flat on the road.
function footbridges(W, BS, bkey, M, isRoadAt, surfAt, BR, stats) {
  const tC = tileOf(M, 'concrete'), tmp = new Float64Array(6);
  stats.footbridges = 0; stats.footbridgeCols = 0;
  for (const f of W.footbridges || []) {
    const pts = f.pts;
    if (!pts || pts.length < 2) continue;
    const Y = f.layer >= 2 ? 7.2 : 5.8, half = Math.max(1.4, f.w / 2 + 0.4), yb = Y - 0.6;
    const mid = pts[pts.length >> 1], g = BS.at(bkey('concrete'), mid[0], mid[1]);
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], az = pts[i - 1][1], bx = pts[i][0], bz = pts[i][1], L = Math.hypot(bx - ax, bz - az);
      if (L < 0.05) continue;
      const px = -(bz - az) / L, pz = (bx - ax) / L;
      boxAlong(g, ax, az, bx, bz, yb, Y, half, tC);                                                       // the slab
      quad3(g, [ax + px * half, yb, az + pz * half], [bx + px * half, yb, bz + pz * half], [bx - px * half, yb, bz - pz * half], [ax - px * half, yb, az - pz * half], tC, 0, -1, 0);   // its soffit
      for (const sg of [1, -1]) {                                                                         // parapets
        const ox = px * (half - 0.12) * sg, oz = pz * (half - 0.12) * sg;
        boxAlong(g, ax + ox, az + oz, bx + ox, bz + oz, Y, Y + 1.15, 0.12, tC);
      }
    }
    const S = cumLen(pts), Lt = S[S.length - 1], step = Math.max(6, Math.min(14, Lt / 2));
    // a column stands clear of the street, the building it enters and any path under the bridge (its whole footprint):
    // moved along the span or out to the deck edge if it has to, else left out (structures audit: pierPath / pierCarriageway)
    const pathAt = BR.pathAt || (() => false), deckBelow = BR.deckBelow || (() => false);
    const bad = (x, z) => isRoadAt(x, z) || surfAt(x, z) === 6 || pathAt(x, z) || deckBelow(x, z, yb);   // (nor on a lower deck: f0036)
    const free = (x, z) => !bad(x, z) && !bad(x + 0.6, z) && !bad(x - 0.6, z) && !bad(x, z + 0.6) && !bad(x, z - 0.6);
    for (let s0 = Math.min(2.5, Lt / 2); s0 <= Lt - 0.5 + 1e-6; s0 += step) {
      let x = NaN, z = NaN;
      for (const ds of [0, 1.5, -1.5, 3, -3]) {
        const s = Math.max(0, Math.min(Lt, s0 + ds));
        atLen(pts, S, s, tmp);
        for (const o of [0, half - 0.4, -(half - 0.4)]) {
          const cx = tmp[0] + tmp[3] * o, cz = tmp[1] - tmp[2] * o;
          if (free(cx, cz)) { x = cx; z = cz; break; }
        }
        if (x === x) break;
      }
      if (x !== x) { if (isRoadAt(tmp[0], tmp[1]) || surfAt(tmp[0], tmp[1]) === 6) continue; stats.footbridgeColsSkipped = (stats.footbridgeColsSkipped || 0) + 1; continue; }
      cylY(g, x, z, 0.35, 0, yb, 8, tC);
      (BR.piers || (BR.piers = [])).push([x, z, 0.35, yb]);
      stats.footbridgeCols++;
    }
    stats.footbridges++;
  }
}
// under-deck screens (street check, Phase 2, Gardens Point Rd 4-7): the QUT Under Freeway Car Park below the Riverside
// Expressway is walled in along the Gardens Point Rd footpath by tall precast concrete fins, ground to soffit, with its
// driveways left open. A fin stands every 0.9 m at the back of the footpath on the deck side wherever a full-height deck
// is overhead, a dark wall behind them closes the car park, and each fin is a column collider (BR.piers, decks.js).
const DECK_SCREENS = [{ name: 'Gardens Point Road', foot: 2.6, minDeck: 6.5, box: [250, 820, 450, 1060] }];
function deckScreens(W, BR, BS, bkey, M, isRoadAt, stats) {
  const tC = tileOf(M, 'concrete'), tD = tileOf(M, 'darkConcrete'), tmp = new Float64Array(6);
  const soffit = h => (h <= 2.2 ? 0 : Math.min(h - 1.0, (h - 2.2) * 2.2));     // as buildElevated
  stats.deckScreenFins = 0;
  for (const D of DECK_SCREENS) {
    const [x0, z0, x1, z1] = D.box, inBox = (x, z) => x >= x0 - 30 && x <= x1 + 30 && z >= z0 - 30 && z <= z1 + 30;
    const segs = [];
    for (const r of BR.elev || []) {
      const h = BR.heights.get(r.id), half = r.w / 2 + 0.9;
      for (let i = 1; i < r.pts.length; i++) if (inBox(r.pts[i][0], r.pts[i][1]) || inBox(r.pts[i - 1][0], r.pts[i - 1][1])) segs.push([r.pts[i - 1][0], r.pts[i - 1][1], r.pts[i][0], r.pts[i][1], h[i - 1], h[i], half]);
    }
    const deckH = (x, z) => {                          // the highest deck whose ribbon covers (x, z)
      let best = 0;
      for (const S of segs) {
        const dx = S[2] - S[0], dz = S[3] - S[1], L2 = dx * dx + dz * dz;
        let t = L2 > 0 ? ((x - S[0]) * dx + (z - S[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        if (Math.hypot(S[0] + dx * t - x, S[1] + dz * t - z) < S[6] - 0.5) best = Math.max(best, S[4] + (S[5] - S[4]) * t);
      }
      return best;
    };
    for (const r of W.roads) {
      if (r.name !== D.name || !r.pts || r.pts.length < 2 || !r.pts.some(q => q[0] >= x0 && q[0] <= x1 && q[1] >= z0 && q[1] <= z1)) continue;
      const S = cumLen(r.pts), Lt = S[S.length - 1];
      for (const sg of [1, -1]) {
        let prev = null;
        for (let s = 0.45; s < Lt; s += 0.9) {
          atLen(r.pts, S, s, tmp);
          const nx = tmp[3] * sg, nz = -tmp[2] * sg, o = r.w / 2 + D.foot, px = tmp[0] + nx * o, pz = tmp[1] + nz * o;
          const h = px >= x0 && px <= x1 && pz >= z0 && pz <= z1 ? deckH(px, pz) : 0;
          // open where a driveway or another carriageway is at, or just behind, the fin line
          const clear = h >= D.minDeck && [-1.2, 0, 0.6, 1.5, 3].every(d => !isRoadAt(px + nx * d, pz + nz * d));
          if (!clear) { prev = null; continue; }
          const top = soffit(h) - 0.02, g = BS.at(bkey('concrete'), px, pz);
          boxAlong(g, px, pz, px + nx * 0.7, pz + nz * 0.7, 0, top, 0.11, tC);
          const bx = px + nx * 0.72, bz = pz + nz * 0.72;
          if (prev) wall(BS.at(bkey('darkConcrete'), bx, bz), prev[0], prev[1], bx, bz, 0, prev[2], 0, top, -nx, -nz, tD);
          prev = [bx, bz, top];
          (BR.piers || (BR.piers = [])).push([px + nx * 0.35, pz + nz * 0.35, 0.5, top]);
          stats.deckScreenFins++;
        }
      }
    }
  }
}
function pedPiers(W, BS, bkey, M, overWater, pedIdx, stats, RB = null) {
  const tmp = new Float64Array(6), tC = tileOf(M, 'concrete');
  for (const r of W.roads) {
    if (!PED_TYPES.has(r.hw) || !r.bridge || !(r.layer >= 1) || !r.pts || r.pts.length < 2) continue;
    const S = cumLen(r.pts), L = S[S.length - 1];
    for (let s = 14; s < L - 6; s += 28) {
      atLen(r.pts, S, s, tmp);
      if (!overWater(tmp[0], tmp[1]) || !pedIdx.has(tmp[0], tmp[1]) || (RB && RB.inBand(tmp[0], tmp[1], 2))) continue;
      const lx = tmp[3], lz = -tmp[2], hw = Math.max(0.8, (r.w + 1) * 0.35);
      boxAlong(BS.at(bkey('concrete'), tmp[0], tmp[1]), tmp[0] + lx * hw, tmp[1] + lz * hw, tmp[0] - lx * hw, tmp[1] - lz * hw, BANK_FOOT, DECK_UNDER + 0.02, 0.5, tC);
      stats.piers++;
    }
  }
}

// ------------------------------------------------------------------ the river bridges' raised spans (src/osm/riverbridges.js)
// Each span's deck between its lines across: the roadway (asphalt) and walkways (concrete) on top, the soffit under them,
// fascias and railings along the open edges (the style deckRailStyle picks for that bridge), the kerb and divider rail
// between a roadway and its walkway, and the piers in the river off the navigation channel. The surfaces are exactly the
// quads W.groundY stands people and vehicles on; src/osm/decks.js makes the railings and piers solid.
function railAlong(BS, bkey, e, style, stats) {
  const ix = -e.nx * 0.12, iz = -e.nz * 0.12;                       // inset from the edge
  const x0 = e.x0 + ix, z0 = e.z0 + iz, x1 = e.x1 + ix, z1 = e.z1 + iz, y0 = e.y0, y1 = e.y1;
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.2) return;
  const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, Y = f => y0 + (y1 - y0) * f;
  const bars = (g, step, b0, b1, w = 0.02) => {
    const n = Math.max(1, Math.round(len / step)), ux = (x1 - x0) / len * w, uz = (z1 - z0) / len * w;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n, x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f, y = Y(f);
      wall(g, x - ux, z - uz, x + ux, z + uz, y + b0, y + b1, y + b0, y + b1, e.nx, e.nz, 1);
      wall(g, x + ux, z + uz, x - ux, z - uz, y + b0, y + b1, y + b0, y + b1, -e.nx, -e.nz, 1);
    }
  };
  if (style === 'white') {
    const g = BS.at(bkey('white'), mx, mz);
    if (e.k % 2 === 0) { post(g, x0, z0, y0, y0 + 1.22, 0.28); stats.railPosts++; }
    beam3(g, x0, y0 + 1.075, z0, x1, y1 + 1.075, z1, 0.15); beam3(g, x0, y0 + 0.13, z0, x1, y1 + 0.13, z1, 0.14);
    bars(BS.at(bkey('black'), mx, mz), 0.16, 0.2, 1.0);
  } else if (style === 'picket') {
    const g = BS.at(bkey('steel'), mx, mz);
    post(g, x0, z0, y0, y0 + 1.22, 0.08); stats.railPosts++;
    beam3(g, x0, y0 + 1.185, z0, x1, y1 + 1.185, z1, 0.07); beam3(g, x0, y0 + 0.105, z0, x1, y1 + 0.105, z1, 0.05);
    bars(g, 0.13, 0.13, 1.15);
  } else if (style === 'divider') {                                   // white picket rail between a busway / roadway and its walkway
    const g = BS.at(bkey('white'), mx, mz);
    post(g, x0, z0, y0, y0 + 1.15, 0.06, 2, false); stats.railPosts++;
    beam3(g, x0, y0 + 1.13, z0, x1, y1 + 1.13, z1, 0.06); beam3(g, x0, y0 + 0.57, z0, x1, y1 + 0.57, z1, 0.04);
  } else {                                                           // glass: chrome posts and handrail, glass infill
    const g = BS.at(bkey('chrome'), mx, mz);
    post(g, x0, z0, y0, y0 + 1.12, 0.05, 2, false); stats.railPosts++;
    beam3(g, x0, y0 + 1.13, z0, x1, y1 + 1.13, z1, 0.06);
    const gl = BS.at(bkey('glass'), mx, mz);
    wall(gl, x0, z0, x1, z1, y0 + 0.12, y0 + 1.02, y1 + 0.12, y1 + 1.02, e.nx, e.nz, 1);
    wall(gl, x1, z1, x0, z0, y1 + 0.12, y1 + 1.02, y0 + 0.12, y0 + 1.02, -e.nx, -e.nz, 1);
  }
}
function riverBridgeMeshes(W, RB, LS, BS, bkey, M, COL, stats, OUT, tile) {
  const tC = tileOf(M, 'concrete'), tD = tileOf(M, 'darkConcrete');
  stats.riverBridgeQuads = 0; stats.riverBridgePiers = 0; stats.riverBridgeRailM = 0;
  const P = (ln, v, y) => [ln.x + ln.nx * v, y, ln.z + ln.nz * v];
  for (const B of RB.bridges) {
    const depthOf = c => (c === 0 || B.main === 0 ? RB.DEPTH[0] : RB.DEPTH[1]);
    // deck top and soffit
    for (let k = 0; k + 1 < B.n; k++) {
      const A = B.lines[k], C = B.lines[k + 1], mx = (A.x + C.x) / 2, mz = (A.z + C.z) / 2;
      for (const q of B.strips[k]) {
        const yA = RB.LEVEL[q.c] + A.lift, yC = RB.LEVEL[q.c] + C.lift, d = depthOf(q.c);
        const a0 = P(A, q.a0, yA), b0 = P(A, q.b0, yA), b1 = P(C, q.b1, yC), a1 = P(C, q.a1, yC);
        const key = q.c === 0 ? 'asphalt' : 'concrete';
        quad3(LS.at(key, mx, mz), a0, b0, b1, a1, tile(key), 0, 1, 0);
        const dn = v => [v[0], v[1] - d, v[2]];
        quad3(BS.at(bkey('darkConcrete'), mx, mz), dn(a0), dn(b0), dn(b1), dn(a1), tD, 0, -1, 0);
        stats.riverBridgeQuads++;
      }
    }
    // edges: fascias, parapets, kerbs, railings
    for (const e of B.edges) {
      const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2, d = depthOf(e.c), g = BS.at(bkey('concrete'), mx, mz);
      if (e.kind === 'kerb') {                                         // the walkway's kerb down to the roadway, and the divider rail
        const lv = RB.LEVEL[1] - RB.LEVEL[0];
        wall(g, e.x0, e.z0, e.x1, e.z1, e.y0 - lv, e.y0, e.y1 - lv, e.y1, e.nx, e.nz, tC);
        railAlong(BS, bkey, { ...e, x0: e.x0 + e.nx * 0.2, z0: e.z0 + e.nz * 0.2, x1: e.x1 + e.nx * 0.2, z1: e.z1 + e.nz * 0.2 }, 'divider', stats);
      } else if (e.kind === 'road') {                                  // a concrete parapet along an open roadway edge
        wall(g, e.x0, e.z0, e.x1, e.z1, e.y0 - d, e.y0 + 0.95, e.y1 - d, e.y1 + 0.95, e.nx, e.nz, tC);
        const ix = -e.nx * 0.35, iz = -e.nz * 0.35;
        wall(g, e.x1 + ix, e.z1 + iz, e.x0 + ix, e.z0 + iz, e.y1, e.y1 + 0.95, e.y0, e.y0 + 0.95, -e.nx, -e.nz, tC);
        quad3(g, [e.x0, e.y0 + 0.95, e.z0], [e.x1, e.y1 + 0.95, e.z1], [e.x1 + ix, e.y1 + 0.95, e.z1 + iz], [e.x0 + ix, e.y0 + 0.95, e.z0 + iz], tC, 0, 1, 0);
      } else {                                                         // an open walkway edge: the fascia and the railing
        wall(g, e.x0, e.z0, e.x1, e.z1, e.y0 - d, e.y0 + 0.08, e.y1 - d, e.y1 + 0.08, e.nx, e.nz, tC);
        railAlong(BS, bkey, e, deckRailStyle(W, mx - e.nx * 2, mz - e.nz * 2, OUT), stats);
      }
      stats.riverBridgeRailM += Math.hypot(e.x1 - e.x0, e.z1 - e.z0);
    }
    // piers: columns from the river bed, a headstock under the deck
    for (const Pr of B.piers) {
      const g = BS.at(bkey('concrete'), Pr.x, Pr.z), hs = Math.min(1.0, Math.max(0.5, Pr.top - (WATER_Y + 0.4)));
      for (const c of Pr.cols) { cylY(g, c.x, c.z, c.r, BANK_FOOT, Pr.top - hs + 0.02, 12, tC); stats.riverBridgePiers++; }
      const ax = Pr.x + Pr.nx * (Pr.lo + 0.4), az = Pr.z + Pr.nz * (Pr.lo + 0.4), bx = Pr.x + Pr.nx * (Pr.hi - 0.4), bz = Pr.z + Pr.nz * (Pr.hi - 0.4);
      boxAlong(g, ax, az, bx, bz, Pr.top - hs, Pr.top - 0.02, 0.75, tC);
    }
  }
  stats.riverBridgeRailM = Math.round(stats.riverBridgeRailM);
}
// The decals painted on the flat decks before they were raised (lane lines on the Victoria Bridge busway and the William
// Jolly Bridge, bicycle symbols ...): their triangles inside a raised span are cut down to <= 4 m and lifted with the deck.
function liftDecals(LS, RB, stats) {
  stats.decalsLifted = 0;
  for (const g of LS.map.values()) {
    if (!g.key || !g.key.startsWith('ov') || !g.n) continue;
    let any = false;
    for (let i = 0; i < g.n && !any; i++) if (RB.maskAt(g.P[3 * i], g.P[3 * i + 2])) any = true;
    if (!any) continue;
    const n = g.n, Pv = g.P.slice(0, n * 3), Nv = g.N.slice(0, n * 3), Uv = g.U.slice(0, n * 2), Cv = g.C ? g.C.slice(0, n * 3) : null;
    const V = i => [Pv[3 * i], Pv[3 * i + 1], Pv[3 * i + 2], Nv[3 * i], Nv[3 * i + 1], Nv[3 * i + 2], Uv[2 * i], Uv[2 * i + 1], Cv ? Cv[3 * i] : 1, Cv ? Cv[3 * i + 1] : 1, Cv ? Cv[3 * i + 2] : 1];
    const mid = (a, b) => a.map((v, k) => (v + b[k]) / 2);
    g.n = 0;
    const out = v => {
      const lift = RB.inBand(v[0], v[2], 0.4) ? RB.liftAt(v[0], v[2]) : 0;
      g.r = v[8]; g.g = v[9]; g.b = v[10];
      g.v(v[0], v[1] + lift, v[2], v[3], v[4], v[5], v[6], v[7]);
    };
    const tri = (a, b, c, depth) => {
      const ib = (x, z) => RB.maskAt(x, z) && RB.inBand(x, z, 1);
      const inside = ib(a[0], a[2]) || ib(b[0], b[2]) || ib(c[0], c[2]) || ib((a[0] + b[0]) / 2, (a[2] + b[2]) / 2) || ib((b[0] + c[0]) / 2, (b[2] + c[2]) / 2) ||
        ib((c[0] + a[0]) / 2, (c[2] + a[2]) / 2) || ib((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3);
      const eab = Math.hypot(a[0] - b[0], a[2] - b[2]), ebc = Math.hypot(b[0] - c[0], b[2] - c[2]), eca = Math.hypot(c[0] - a[0], c[2] - a[2]);
      if (inside && Math.max(eab, ebc, eca) > 4 && depth < 24) {          // split the longest edge (slivers stay slivers)
        if (eab >= ebc && eab >= eca) { const m = mid(a, b); tri(a, m, c, depth + 1); tri(m, b, c, depth + 1); }
        else if (ebc >= eca) { const m = mid(b, c); tri(a, b, m, depth + 1); tri(a, m, c, depth + 1); }
        else { const m = mid(c, a); tri(a, b, m, depth + 1); tri(m, b, c, depth + 1); }
        return;
      }
      if (inside) stats.decalsLifted++;
      out(a); out(b); out(c);
    };
    const before = stats.decalsLifted;
    for (let i = 0; i + 2 < n; i += 3) tri(V(i), V(i + 1), V(i + 2), 0);
    (stats.decalsByKey || (stats.decalsByKey = {}))[g.key] = ((stats.decalsByKey || {})[g.key] || 0) + stats.decalsLifted - before;
  }
}

// ------------------------------------------------------------------ road markings (W.markings) + flat bridge markings
function roadMarkings(W, LS, COL, inDetail, stats) {
  const OP = overpassesOf(W);
  for (const m of W.markings || []) {
    const pts = m.pts;
    if (!pts || pts.length < 2) continue;
    const mid = pts[pts.length >> 1];
    if (!inDetail(mid[0], mid[1], 10)) continue;
    if (OP.deckOver(mid[0], mid[1]) > 1) continue;      // up on a raised overpass (src/osm/overpass.js)
    const off = m.off || 0;
    if (m.t === 'bus') {
      const w = Math.max(1, (m.w || 7) - 1.0);
      ribbonAlong(LS.at('ovA', mid[0], mid[1]).col(COL.red), pts, null, off, w, OV, 0, 0);
    } else if (m.t === 'centre') {
      const g = LS.at('ovB', mid[0], mid[1]).col(COL.line);
      ribbonAlong(g, pts, null, off + 0.15, 0.12, OV * 2, 0, 0);
      ribbonAlong(g, pts, null, off - 0.15, 0.12, OV * 2, 0, 0);
    } else {
      ribbonAlong(LS.at('ovB', mid[0], mid[1]).col(COL.line), pts, null, off, 0.12, OV * 2, 3, 9);
      stats.dashes++;
    }
    stats.markings++;
  }
}
function flatBridgeMarkings(flat, LS, COL, inDetail, stats) {
  for (const r of flat) {
    const pts = r.pts, mid = pts[pts.length >> 1];
    if (!inDetail(mid[0], mid[1], 10)) continue;
    const g = LS.at('ovB', mid[0], mid[1]), w = r.w, lanes = r.lanes || (r.oneway === 0 ? 2 : Math.max(1, Math.round(w / 3.4)));
    g.col(COL.line);
    for (const o of [w / 2 - 0.3, -(w / 2 - 0.3)]) ribbonAlong(g, pts, null, o, 0.12, OV * 2, 0, 0);
    if (r.oneway === 0) {   // (Victoria Bridge's busway too: no yellow median, street check Southeast Busway 21-23)
      ribbonAlong(g, pts, null, 0.15, 0.12, OV * 2, 0, 0); ribbonAlong(g, pts, null, -0.15, 0.12, OV * 2, 0, 0);
    } else for (let k = 1; k < lanes; k++) ribbonAlong(g, pts, null, -w / 2 + k * w / lanes, 0.12, OV * 2, 3, 9);
    stats.markings++;
  }
}

// ------------------------------------------------------------------ crossings: broken lines, stop lines, zebras, kerb ramps, tactile pads
const PAD_OK = new Set([3, 4, 5, 7, 9, 11, 12, 13]);
function crossings(W, LS, COL, surfAt, OUT, stats) {
  for (const c of W.crossings || []) {
    const ax = c.a[0], az = c.a[1], bx = c.b[0], bz = c.b[1], L = Math.hypot(bx - ax, bz - az);
    if (!(L > 2 && L < 70)) continue;
    const ux = (bx - ax) / L, uz = (bz - az) / L, px = -uz, pz = ux, mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const gB = LS.at('ovB', mx, mz);
    stats.crossings++;
    if (c.sig) {
      // two broken white lines ~2.9 m apart (REFERENCE 19_crossing_markings): dashes 1.2 m, gaps 0.6 m, 0.18 m wide
      gB.col(COL.line);
      for (const o of [1.45, -1.45]) for (let s = 0.25; s < L - 0.3; s += 1.8) {
        const e = Math.min(L - 0.25, s + 1.2), cx = ax + ux * (s + e) / 2 + px * o, cz = az + uz * (s + e) / 2 + pz * o;
        rect(gB, cx, cz, ux, uz, (e - s) / 2, 0.09, OV * 2);
      }
      // solid stop lines ~1.6 m behind, across the approach lanes (keep left)
      const hit = W.nearestRoad(mx, mz, 20, true, OUT);
      if (hit) {
        const dx = hit.dirx, dz = hit.dirz, ow = hit.road.oneway || 0;
        const dirs = ow === 1 ? [[dx, dz, 1]] : ow === -1 ? [[-dx, -dz, 1]] : [[dx, dz, 0], [-dx, -dz, 0]];
        for (const [Dx, Dz, full] of dirs) {
          const lnx = Dz, lnz = -Dx;                                   // left of travel
          const back = (Dx * px + Dz * pz) > 0 ? -1 : 1;               // stop line is upstream (against travel)
          const du = ux * lnx + uz * lnz;
          if (Math.abs(du) < 0.3 || Math.abs(Dx * px + Dz * pz) < 0.5) continue;
          let s0 = 0.3, s1 = L - 0.3;
          if (!full) {                                                 // two-way: only the half left of the centreline
            const tc = ((hit.x - ax) * lnx + (hit.z - az) * lnz) / du;
            if (du > 0) s0 = Math.max(s0, tc + 0.2); else s1 = Math.min(s1, tc - 0.2);
          }
          if (s1 - s0 < 1.5) continue;
          // city pass: at a junction, a CBD street with a bike lane / shared lane gets a green bike box in front of a set-back
          // stop line (16_creek_st_214), and every approach lane its through / turn arrow
          const J = CITY_PASS ? approachJunction(W, mx, mz, Dx, Dz) : null;
          const box = !!J && W.side(mx, mz) === SIDE.north && bikeTagged(W, hit.road);
          const stopD = box ? 6.3 : 3.35;
          const o = back * stopD, cx = ax + ux * (s0 + s1) / 2 + px * o, cz = az + uz * (s0 + s1) / 2 + pz * o;
          rect(gB.col(COL.line), cx, cz, ux, uz, (s1 - s0) / 2, 0.2, OV * 2);
          stats.stopLines++;
          if (box) bikeBox(LS, COL, ax, az, ux, uz, px, pz, back, s0, s1, stopD, Dx, Dz, stats);
          if (J) approachArrows(LS, COL, surfAt, J, ax, az, ux, uz, px, pz, back, s0, s1, stopD, Dx, Dz, hit.road, full, stats);
        }
      }
    }
    if (c.zebra) {
      gB.col(COL.line);
      for (let s = 0.5; s + 0.6 < L - 0.3; s += 1.2) rect(gB, ax + ux * (s + 0.3), az + uz * (s + 0.3), px, pz, 1.5, 0.3, OV * 2);
      stats.zebras++;
    }
    // kerb ramps (plain concrete) and tactile pads on the footpath at both ends
    for (const [ex, ez, ox, oz] of [[ax, az, -ux, -uz], [bx, bz, ux, uz]]) {
      const qx = ex + ox * 0.75, qz = ez + oz * 0.75, code = surfAt(qx, qz);
      if (!PAD_OK.has(code)) continue;
      rect(LS.at('ovA', qx, qz).col(COL.ramp), ex + ox * 0.78, ez + oz * 0.78, ox, oz, 0.74, 1.35, FOOT_Y + OV);
      stats.ramps++;
      if (c.sig || c.zebra) {
        const cbd = W.side(qx, qz) === SIDE.north;
        rect(LS.at(cbd ? 'ovTactileDark' : 'ovTactile', qx, qz), ex + ox * 0.6, ez + oz * 0.6, ox, oz, 0.3, 1.2, FOOT_Y + OV * 2, 0.3);
        stats.pads++;
      }
    }
  }
}

// ------------------------------------------------------------------ holding lines (src/osm/regsigns.js)
// STOP: a solid 0.3 m line; GIVE WAY: a broken one (0.6 m dashes, 0.6 m gaps); a signalised approach with no signalised
// crossing mapped across it: the solid stop line at the cross street's kerb line. Across the approach half of a two-way
// road (left of the centreline) or the whole of a one-way one, kerb to kerb as drawn. W._holdLines lists what was drawn
// (tools/audit_streets.mjs: every signalised approach has its stop line).
function holdLines(W, LS, COL, surfAt, stats) {
  const RD = c => c === 2 || c === 8, drawn = [];
  for (const L of controlLines(W)) {
    const { x, z, dx, dz } = L;
    if (!RD(surfAt(x, z))) continue;
    const lx = dz, lz = -dx;                                       // left of travel (the kerb side, left-hand traffic)
    const edge = sg => { let d = 0.25; for (; d < L.w / 2 + 5; d += 0.25) if (!RD(surfAt(x + lx * sg * d, z + lz * sg * d))) break; return d; };
    const a = edge(1) - 0.25, b = L.full ? -(edge(-1) - 0.25) : 0.15;   // left extent, right extent (signed along the left normal)
    if (a - b < 1.6) continue;
    const g = LS.at('ovB', x, z).col(COL.line), mid = (a + b) / 2, half = (a - b) / 2;
    if (L.kind === 'giveway') {
      for (let s = b + 0.3; s + 0.6 <= a; s += 1.2) rect(g, x + lx * (s + 0.3), z + lz * (s + 0.3), lx, lz, 0.3, 0.1, OV * 2);
    } else rect(g, x + lx * mid, z + lz * mid, lx, lz, half, 0.15, OV * 2);
    drawn.push([x + lx * mid, z + lz * mid, L.kind]);
    stats.holdLines = (stats.holdLines || 0) + 1;
  }
  W._holdLines = drawn;
}

// ------------------------------------------------------------------ city pass: arrows, bike boxes, bike lanes, CityLink
// (data/reference 16_creek_st_214, 07b_eagle_st_019, 04_adelaide_kgs_229, 09_william_queen_136, 05c_albert_st_200_bikelane,
// 11_grey_st_148). All of it is vertex-coloured paint in the existing ovA / ovB / vcWall ground meshes: no new draw calls.
// Junctions of the street network (car roads except service lanes), bucketed for "the junction ahead of this stop line".
function junctionIndex(W) {
  if (W._cityJunctions) return W._cityJunctions;
  const deg = new Map(), refs = new Map(), pos = new Map();
  for (const r of W.roads) {
    if (!r.play || !CAR_TYPES.has(r.hw) || r.hw === 'service' || r.area || (r.bridge && r.layer >= 1) || !r.nodes || r.nodes.length !== r.pts.length) continue;
    const n = r.nodes.length;
    for (let i = 0; i < n; i++) {
      const id = r.nodes[i];
      deg.set(id, (deg.get(id) || 0) + (i > 0 ? 1 : 0) + (i < n - 1 ? 1 : 0));
      if (!pos.has(id)) pos.set(id, r.pts[i]);
      let a = refs.get(id); if (!a) refs.set(id, a = []); a.push(r, i);
    }
  }
  const CELL = 25, G = new Map();
  for (const [id, d] of deg) {
    if (d < 3) continue;
    const p = pos.get(id), j = { x: p[0], z: p[1], refs: refs.get(id) }, k = Math.floor(p[0] / CELL) * 100003 + Math.floor(p[1] / CELL);
    let a = G.get(k); if (!a) G.set(k, a = []); a.push(j);
  }
  const near = (x, z, R, fn) => {
    for (let cx = Math.floor((x - R) / CELL); cx <= Math.floor((x + R) / CELL); cx++) for (let cz = Math.floor((z - R) / CELL); cz <= Math.floor((z + R) / CELL); cz++) {
      const a = G.get(cx * 100003 + cz); if (a) for (const j of a) fn(j);
    }
  };
  return (W._cityJunctions = { near });
}
// the junction a stop line at (x,z) guards: the nearest node ahead along the travel direction (mid-block crossings: none)
function approachJunction(W, x, z, Dx, Dz) {
  let best = null, bf = 32;
  junctionIndex(W).near(x, z, 32, j => {
    const fx = j.x - x, fz = j.z - z, f = fx * Dx + fz * Dz, lat = Math.abs(fx * Dz - fz * Dx);
    if (f > 1.5 && f < bf && lat < 11) { bf = f; best = j; }
  });
  return best;
}
// movements out of junction j for traffic arriving along (Dx,Dz): through / left / right (left-hand traffic)
function junctionExits(j, Dx, Dz) {
  const lx = Dz, lz = -Dx, E = { T: false, L: false, R: false };
  for (let k = 0; k < j.refs.length; k += 2) {
    const r = j.refs[k], i = j.refs[k + 1], ow = r.oneway || 0, p = r.pts[i];
    for (const nb of [i - 1, i + 1]) {
      if (nb < 0 || nb >= r.pts.length || (nb > i && ow === -1) || (nb < i && ow === 1)) continue;   // no exit against a one-way
      const q = r.pts[nb], ex = q[0] - p[0], ez = q[1] - p[1], l = Math.hypot(ex, ez) || 1;
      const f = (ex * Dx + ez * Dz) / l, s = (ex * lx + ez * lz) / l;
      if (f > 0.72) E.T = true; else if (s > 0.45) E.L = true; else if (s < -0.45) E.R = true;
    }
  }
  return E;
}
// white lane arrow, ~5 m long, centred at (x,z), pointing along (fx,fz): 'T' through, 'L' / 'R' turn, 'TL' / 'TR' combined
function arrowMark(g, x, z, fx, fz, kind, y) {
  const lx = fz, lz = -fx, m = kind.includes('R') ? -1 : 1;
  const P = (f, l) => [x + fx * f + lx * l * m, z + fz * f + lz * l * m];
  const bar = (f0, l0, f1, l1, hw) => {
    const A = P(f0, l0), B = P(f1, l1), dx = B[0] - A[0], dz = B[1] - A[1], L = Math.hypot(dx, dz);
    rect(g, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2, dx / L, dz / L, L / 2 + 0.03, hw, y);
  };
  const head = (bf, bl, df, dl, len, hw) => {
    const A = P(bf - dl * hw, bl + df * hw), B = P(bf + dl * hw, bl - df * hw), T = P(bf + df * len, bl + dl * len);
    triFlat(g, A[0], A[1], B[0], B[1], T[0], T[1], y, true, 1);
  };
  const S = Math.SQRT1_2;
  if (kind === 'T' || kind.length === 2) { bar(-2.5, 0, 1.25, 0, 0.075); head(1.25, 0, 1, 0, 1.25, 0.36); }
  if (kind === 'L' || kind === 'R') { bar(-2.5, 0, 0.25, 0, 0.075); bar(0.25, 0, 1.05, 0.8, 0.075); head(1.05, 0.8, S, S, 0.95, 0.3); }
  if (kind.length === 2) { bar(-0.9, 0, -0.05, 0.85, 0.075); head(-0.05, 0.85, S, S, 0.95, 0.3); }
}
// white bicycle pictogram: a side view laid on the road, its top towards the travel direction (fx,fz), stretched 1.5x along
// travel (road-marking foreshortening); the bike's length runs across the lane. About 1.3 s long.
function bikeSymbol(g, x, z, fx, fz, s, y) {
  const ax = -fz, az = fx;
  const P = (bx, by) => [x + (ax * bx + fx * by * 1.5) * s, z + (az * bx + fz * by * 1.5) * s];
  const bar = (x0, y0, x1, y1, w) => {
    const A = P(x0, y0), B = P(x1, y1), dx = B[0] - A[0], dz = B[1] - A[1], L = Math.hypot(dx, dz);
    if (L > 1e-3) rect(g, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2, dx / L, dz / L, L / 2 + 0.01, w * s / 2, y);
  };
  for (const cx of [-0.45, 0.45]) for (let i = 0; i < 12; i++) {
    const a0 = i / 12 * Math.PI * 2, a1 = (i + 1) / 12 * Math.PI * 2;
    bar(cx + Math.cos(a0) * 0.28, Math.sin(a0) * 0.28, cx + Math.cos(a1) * 0.28, Math.sin(a1) * 0.28, 0.06);
  }
  bar(-0.45, 0, -0.05, 0, 0.055); bar(-0.05, 0, -0.16, 0.38, 0.055); bar(-0.45, 0, -0.14, 0.34, 0.045);   // chain stay, seat tube, seat stay
  bar(-0.14, 0.34, 0.3, 0.36, 0.055); bar(-0.05, 0, 0.3, 0.36, 0.055); bar(0.3, 0.36, 0.45, 0, 0.055);    // top tube, down tube, fork
  bar(0.3, 0.36, 0.27, 0.5, 0.045); bar(0.2, 0.5, 0.37, 0.5, 0.05); bar(-0.28, 0.43, -0.06, 0.43, 0.065); // stem, bars, saddle
}
// approach lanes at a signalised stop line: a through / turn arrow per lane ~3 m behind the stop line (16_creek_st_214,
// 07b_eagle_st_019). Lanes from the approach width (or the OSM lane count); movements from the junction ahead.
function approachArrows(LS, COL, surfAt, j, ax, az, ux, uz, px, pz, back, s0, s1, stopD, Dx, Dz, road, full, stats) {
  const lnx = Dz, lnz = -Dx, du = ux * lnx + uz * lnz, dp = Math.abs(Dx * px + Dz * pz);
  const wLat = (s1 - s0) * Math.abs(du);
  let n = Math.max(1, Math.min(4, Math.round(wLat / 3.1)));
  if (road.lanes > 0) n = Math.max(1, Math.min(n, full ? road.lanes : Math.floor(road.lanes / 2) || 1));
  const E = junctionExits(j, Dx, Dz), moves = E.T + E.L + E.R;
  if (!moves || (n === 1 && moves === 3)) return;
  const types = [];
  for (let k = 0; k < n; k++) {                                          // k = 0: the leftmost (kerbside) lane
    let t = 'T';
    if (!E.T) t = n === 1 ? (E.L ? 'L' : 'R') : k < n / 2 ? (E.L ? 'L' : 'R') : (E.R ? 'R' : 'L');
    else if (k === 0 && E.L && (n > 1 || !E.R)) t = 'TL';
    else if (k === n - 1 && E.R && (n > 1 || !E.L)) t = 'TR';
    types.push(t);
  }
  const back0 = (stopD + 2.8) / dp + 2.5;                               // arrow centre: behind the stop line, along the lane
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n, s = du > 0 ? s1 - t * (s1 - s0) : s0 + t * (s1 - s0);   // leftmost first
    const qx = ax + ux * s - Dx * back0, qz = az + uz * s - Dz * back0;
    const c0 = surfAt(qx, qz), c1 = surfAt(qx - Dx * 2.6, qz - Dz * 2.6), c2 = surfAt(qx + Dx * 2.6, qz + Dz * 2.6);
    if (!((c0 === 2 || c0 === 8) && (c1 === 2 || c1 === 8) && (c2 === 2 || c2 === 8))) continue;
    arrowMark(LS.at('ovB', qx, qz).col(COL.line), qx, qz, Dx, Dz, types[k], OV * 2);
    stats.arrows = (stats.arrows || 0) + 1;
    (stats.arrowAt || (stats.arrowAt = [])).push([+qx.toFixed(2), +qz.toFixed(2), +Dx.toFixed(3), +Dz.toFixed(3), types[k]]);   // (W._arrows: tools/audit_streets.mjs)
  }
}
// green bike box between the crossing and the set-back stop line, a cyclist stop line on its near side, a bicycle symbol
function bikeBox(LS, COL, ax, az, ux, uz, px, pz, back, s0, s1, stopD, Dx, Dz, stats) {
  const sm = (s0 + s1) / 2, hl = (s1 - s0) / 2, o0 = 2.1, o1 = stopD - 0.3;
  const cx = ax + ux * sm + px * back * (o0 + o1) / 2, cz = az + uz * sm + pz * back * (o0 + o1) / 2;
  rect(LS.at('ovA', cx, cz).col(COL.green), cx, cz, ux, uz, hl, (o1 - o0) / 2, OV);
  const gB = LS.at('ovB', cx, cz).col(COL.line);
  rect(gB, ax + ux * sm + px * back * (o0 - 0.06), az + uz * sm + pz * back * (o0 - 0.06), ux, uz, hl, 0.06, OV * 2);   // cyclist stop line
  bikeSymbol(gB, cx, cz, Dx, Dz, Math.min(1.05, (o1 - o0) / 2.4), OV * 2);
  stats.bikeBoxes = (stats.bikeBoxes || 0) + 1;
}
// a CBD street tagged with a bike lane or a shared lane (W.extra.bike, tools/build_street_extra.py) gets bike boxes
function bikeTagged(W, road) {
  const t = W.extra && W.extra.bike && W.extra.bike[road.id];
  return !!(t && (t[0] === 'lane' || t[1] === 'lane' || t[0] === 'shared' || t[1] === 'shared'));
}
function bikeLanes(W, LS, COL, surfAt, BR, stats, deckAt = null) {
  const bike = (W.extra && W.extra.bike) || {}, elev = new Set(BR.elev);
  stats.bikeLaneM = 0; stats.bikeSymbols = 0; stats.cyclewayM = 0; stats.flexiPosts = 0;
  for (const r of W.roads) {
    const tag = bike[r.id];
    if (!tag || !r.play || !CAR_TYPES.has(r.hw) || r.area || (r.bridge && r.layer >= 1) || elev.has(r) || !r.pts || r.pts.length < 2) continue;
    if (tag[0] === 'lane') laneAlong(W, LS, COL, surfAt, r, 1, stats);
    if (tag[1] === 'lane') laneAlong(W, LS, COL, surfAt, r, -1, stats);
  }
  // separated two-way cycleways beside CBD streets (CityLink on Elizabeth St, North Quay): green on the path by the kerb
  for (const r of W.roads) {
    if (r.hw !== 'cycleway' || !r.play || !r.pts || r.pts.length < 2) continue;
    const m = r.pts[r.pts.length >> 1];
    // the CBD's separated cycleways, and the painted cycle lanes of the Bicentennial Bikeway and the Gardens riverwalk deck
    // along the river (Street View, street check 2026-10-02: green lane, walking lane and bicycle symbols the whole way)
    const named = RIVER_CYCLE.test(r.name || '');
    if (r.bridge && r.layer >= 1 && !named) continue;
    if (!named && (m[0] < -260 || m[0] > 760 || m[1] < -430 || m[1] > 475 || W.side(m[0], m[1]) !== SIDE.north)) continue;
    cyclewayAlong(W, LS, COL, surfAt, r, stats, named, deckAt);
  }
  stats.bikeLaneM = Math.round(stats.bikeLaneM); stats.cyclewayM = Math.round(stats.cyclewayM);
}
// painted kerbside lane on side sg of road r (+1 = left of its drawing direction): green in the CBD, white-lined elsewhere
function laneAlong(W, LS, COL, surfAt, r, sg, stats) {
  const pts = r.pts, S = cumLen(pts), L = S[S.length - 1];
  if (L < 12) return;
  const green = W.side(pts[pts.length >> 1][0], pts[pts.length >> 1][1]) === SIDE.north;
  const ts = r.oneway ? (r.oneway === -1 ? -1 : 1) : sg;                  // travel along the drawing direction?
  const J = junctionIndex(W), tmp = new Float64Array(6), smp = [];
  for (let s = 1; s < L - 1; s += 1.5) {
    atLen(pts, S, s, tmp);
    const x = tmp[0], z = tmp[1], dx = tmp[2], dz = tmp[3], nx = dz * sg, nz = -dx * sg;
    let kd = -1;
    for (let d = 0.5; d <= r.w / 2 + 6; d += 0.25) { const q = surfAt(x + nx * d, z + nz * d); if (q !== 2 && q !== 8) { kd = d; break; } }
    let ok = kd >= 2.6 && surfAt(x, z) !== -1;
    if (ok) J.near(x, z, 12, j => { if (ok && Math.hypot(j.x - x, j.z - z) < 11) ok = false; });
    smp.push({ x, z, dx, dz, nx, nz, kd, ok, s, kds: kd });
  }
  for (let i = 0; i < smp.length; i++) {                                 // smooth the kerb distance (1 m raster steps)
    if (!smp[i].ok) continue;
    let a = 0, c = 0;
    for (let k = -2; k <= 2; k++) { const q = smp[i + k]; if (q && q.ok) { a += q.kd; c++; } }
    smp[i].kds = a / c;
  }
  let lastSym = -1e9;
  for (let i = 1; i < smp.length; i++) {
    const p = smp[i - 1], q = smp[i];
    if (!p.ok || !q.ok) continue;
    const po = p.kds - 0.45, pi = po - 1.5, qo = q.kds - 0.45, qi = qo - 1.5;
    const P0x = p.x + p.nx * po, P0z = p.z + p.nz * po, P1x = p.x + p.nx * pi, P1z = p.z + p.nz * pi;
    const Q0x = q.x + q.nx * qo, Q0z = q.z + q.nz * qo, Q1x = q.x + q.nx * qi, Q1z = q.z + q.nz * qi;
    if (green) {
      const g = LS.at('ovA', p.x, p.z).col(COL.green);
      triFlat(g, P0x, P0z, P1x, P1z, Q1x, Q1z, OV, true, 1); triFlat(g, P0x, P0z, Q1x, Q1z, Q0x, Q0z, OV, true, 1);
    }
    const gB = LS.at('ovB', p.x, p.z).col(COL.line), ex = Q1x - P1x, ez = Q1z - P1z, el = Math.hypot(ex, ez) || 1;
    rect(gB, (P1x + Q1x) / 2, (P1z + Q1z) / 2, ex / el, ez / el, el / 2 + 0.02, 0.06, OV * 2);    // lane line on the traffic side
    stats.bikeLaneM += q.s - p.s;
    const q2 = smp[i + 2];
    if (q.s - lastSym > 40 && q2 && q2.ok && smp[i + 1].ok) {
      const lo = (qo + qi) / 2;
      bikeSymbol(gB, q.x + q.nx * lo, q.z + q.nz * lo, q.dx * ts, q.dz * ts, 0.72, OV * 2);
      lastSym = q.s; stats.bikeSymbols++;
    }
  }
}
// two-way separated cycleway at footpath level beside a road: green surface kept clear of the kerb, a broken white centre
// line, bicycle symbols both ways and yellow / black flexi-posts along the kerb (05c_albert_st_200_bikelane)
const RIVER_CYCLE = /Bicentennial Bikeway|City Botanic Gardens Riverwalk/;
// free: a cycle lane of its own away from the streets (the river paths), on the path or a walkway deck, not by a kerb
function cyclewayAlong(W, LS, COL, surfAt, r, stats, free = false, deckAt = null) {
  const pts = r.pts, S = cumLen(pts), L = S[S.length - 1];
  if (L < 6) return;
  const hw0 = Math.max(0.9, Math.min(1.35, (r.w || 2.5) / 2)), y = FOOT_Y + OV, tmp = new Float64Array(6), smp = [];
  const onRoad = /^CityLink/.test(r.name || '');
  for (let s = 0.5; s < L - 0.5; s += 1) {
    atLen(pts, S, s, tmp);
    const x = tmp[0], z = tmp[1], dx = tmp[2], dz = tmp[3], lx = dz, lz = -dx;
    let dl = 99, dr = 99;
    for (let d = 0.25; d <= 4.5; d += 0.25) { const q = surfAt(x + lx * d, z + lz * d); if (q === 2 || q === 8) { dl = d; break; } }
    for (let d = 0.25; d <= 4.5; d += 0.25) { const q = surfAt(x - lx * d, z - lz * d); if (q === 2 || q === 8) { dr = d; break; } }
    const el = Math.min(hw0, dl - 0.5), er = Math.min(hw0, dr - 0.5);
    const c = surfAt(x, z), on = c === 11 || (free && (c === 3 || c === 4 || (c === 7 && (!deckAt || deckAt(x, z)))));   // a walkway deck over the river (its landing is lawn)
    // CityLink down Edward Street from Charlotte St runs on the roadway behind kerb separators (street check, CityLink
    // Cycleway 28-32: the green stopped where OSM's line left the footpath)
    if (onRoad && c === 2 && surfAt(x + lx * hw0, z + lz * hw0) === 2 && surfAt(x - lx * hw0, z - lz * hw0) === 2) {
      smp.push({ x, z, dx, dz, lx, lz, el: hw0, er: hw0, s, dk: 99, rl: 1, ok: true, y: OV });
      continue;
    }
    smp.push({ x, z, dx, dz, lx, lz, el, er, s, dk: Math.min(dl, dr), rl: dl < dr ? 1 : -1, ok: on && (free || Math.min(dl, dr) < 4.5) && el > 0.55 && er > 0.55, y });
  }
  let lastSym = -1e9, lastPost = -1e9, flip = 1;
  for (let i = 1; i < smp.length; i++) {
    const p = smp[i - 1], q = smp[i];
    if (!p.ok || !q.ok || p.y !== q.y) continue;
    const y = p.y, g = LS.at('ovA', p.x, p.z).col(COL.green);
    const PLx = p.x + p.lx * p.el, PLz = p.z + p.lz * p.el, PRx = p.x - p.lx * p.er, PRz = p.z - p.lz * p.er;
    const QLx = q.x + q.lx * q.el, QLz = q.z + q.lz * q.el, QRx = q.x - q.lx * q.er, QRz = q.z - q.lz * q.er;
    triFlat(g, PLx, PLz, PRx, PRz, QRx, QRz, y, true, 1); triFlat(g, PLx, PLz, QRx, QRz, QLx, QLz, y, true, 1);
    const gB = LS.at('ovB', p.x, p.z).col(COL.line);
    if (Math.floor(p.s / 3) === Math.floor(q.s / 3) && (p.s % 3) < 1.6) {  // broken centre line: 1.5 m dashes every 3 m
      const ex = q.x - p.x, ez = q.z - p.z, l = Math.hypot(ex, ez) || 1;
      rect(gB, (p.x + q.x) / 2, (p.z + q.z) / 2, ex / l, ez / l, l / 2, 0.05, y + OV);
    }
    stats.cyclewayM += q.s - p.s;
    const q2 = smp[i + 2];
    if (q.s - lastSym > 28 && q2 && q2.ok && smp[i + 1].ok) {             // alternate the two directions
      const o = flip * Math.min(q.el, q.er) * 0.5;
      bikeSymbol(gB, q.x + q.lx * o, q.z + q.lz * o, q.dx * flip, q.dz * flip, 0.62, y + OV);
      lastSym = q.s; flip = -flip; stats.bikeSymbols++;
    }
    if (q.s - lastPost > 6 && q.dk < 3.2) {                                 // flexi-post on the kerb side
      const o = q.rl * Math.min((q.rl > 0 ? q.el : q.er) + 0.18, q.dk - 0.3), fx = q.x + q.lx * o, fz = q.z + q.lz * o;
      const gw = LS.at('vcWall', fx, fz);
      for (const [y0, y1, cc] of [[0, 0.28, COL.post], [0.28, 0.44, COL.postBand], [0.44, 0.6, COL.post], [0.6, 0.76, COL.postBand], [0.76, 0.82, COL.post]]) {
        gw.col(cc); post(gw, fx, fz, FOOT_Y + y0, FOOT_Y + y1, 0.09);
      }
      lastPost = q.s; stats.flexiPosts++;
    }
  }
}

// ------------------------------------------------------------------ road details: service covers, patch repairs, footpath pit lids
function roadDetails(W, LS, COL, BR, surfAt, stats) {
  const tmp = new Float64Array(6), elevSet = new Set(BR.elev);
  for (const r of W.roads) {
    if (!r.play || !CAR_TYPES.has(r.hw) || r.area || (r.bridge && r.layer >= 1) || elevSet.has(r) || !r.pts || r.pts.length < 2) continue;
    const S = cumLen(r.pts), L = S[S.length - 1], R = rng(hash32(r.id, 77)), hw = r.w / 2;
    if (L < 8) continue;
    for (let s = 4 + R() * 20; s < L - 3; s += 16 + R() * 34) {
      atLen(r.pts, S, s, tmp);
      const x = tmp[0], z = tmp[1], dx = tmp[2], dz = tmp[3], lx = dz, lz = -dx, kind = R();
      const o = (R() * 2 - 1) * Math.max(0, hw - 1.2), qx = x + lx * o, qz = z + lz * o;
      const code = surfAt(qx, qz);
      if (code !== 2 && code !== 8) continue;
      if (kind < 0.55) { disc(LS.at('ovB', qx, qz).col(COL.cover), qx, qz, 0.3 + R() * 0.15, OV * 2, 12); stats.manholes++; }
      else if (kind < 0.7) {                                        // a patch now and then, small (they read as dark slabs)
        const hl = 0.6 + R() * 1.2, hwp = 0.5 + R() * 0.5;
        if (surfAt(qx + dx * hl, qz + dz * hl) === code && surfAt(qx - dx * hl, qz - dz * hl) === code) { rect(LS.at('ovPatch', qx, qz), qx, qz, dx, dz, hl, hwp, OV, 1); stats.patches++; }
      } else if (kind >= 0.9) {
        const side = R() < 0.5 ? 1 : -1, po = side * (hw + 0.9 + R() * 1.6), fx = x + lx * po, fz = z + lz * po;
        if (surfAt(fx, fz) === 3) { rect(LS.at('ovA', fx, fz).col(COL.pit), fx, fz, dx, dz, 0.45, 0.3, FOOT_Y + OV); stats.pits++; }
      }
    }
    // fire hydrants every ~90 m along the streets: a blue raised pavement marker just off the centreline, on the
    // hydrant's side (Queensland; the hydrant itself is in a pit under the footpath)
    if (/^(primary|secondary|tertiary|residential|unclassified)$/.test(r.hw) && r.w >= 5) {
      for (let s = 20 + R() * 50; s < L - 10; s += 80 + R() * 25) {
        atLen(r.pts, S, s, tmp);
        const sg = R() < 0.5 ? 1 : -1, o = r.oneway ? sg * (hw - 2.2) : sg * 0.45;
        const qx = tmp[0] + tmp[3] * o, qz = tmp[1] - tmp[2] * o;
        if (surfAt(qx, qz) !== 2) continue;
        disc(LS.at('ovB', qx, qz).col(COL.hydrant), qx, qz, 0.07, OV * 3, 6);
        stats.hydrantMarkers = (stats.hydrantMarkers || 0) + 1;
      }
    }
  }
}

// ------------------------------------------------------------------ planted medians
const PED_NEAR = new Set(['footway', 'pedestrian', 'path', 'cycleway', 'steps', 'corridor', 'track']);
function findMedians(W, surfAt) {
  const out = [];
  for (const poly of W.roadSurface || []) for (let h = 1; h < poly.length; h++) {
    const ring = poly[h];
    if (!ring || ring.length < 4) continue;
    let A = 0, P = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { A += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]; P += Math.hypot(ring[i][0] - ring[j][0], ring[i][1] - ring[j][1]); }
    A = Math.abs(A / 2);
    const w = 2 * A / P, len = P / 2;
    if (!(w >= 3.0 && w < 9 && A > 60 && len > 20)) continue;          // narrower islands stay concrete
    let cx = 0, cz = 0;
    for (const q of ring) { cx += q[0]; cz += q[1]; }
    cx /= ring.length; cz /= ring.length;
    if (!pointInRing(ring, cx, cz)) { const q = W.interiorPoint(ring); cx = q[0]; cz = q[1]; }
    let bad = 0, k = 0;
    for (const q of ring) { const c = surfAt(q[0] * 0.8 + cx * 0.2, q[1] * 0.8 + cz * 0.2); k++; if (c === 6 || c === 4 || c === 12 || c === 1 || c === 7) bad++; }
    if (bad > k * 0.2) continue;
    out.push(ring);
  }
  // dual carriageways (tile seams cut their medians open): probe from each named one-way road towards the driver's right,
  // across footpath cells, until the same-named opposite carriageway; the strip between the kerbs is the median
  const tmp = new Float64Array(6), MED_OK = new Set([3, 11, 13, 5]);
  for (const r of W.roads) {
    if (!r.play || !r.oneway || !r.name || !CAR_TYPES.has(r.hw) || r.area || (r.bridge && r.layer >= 1) || !r.pts || r.pts.length < 2) continue;
    const S = cumLen(r.pts), L = S[S.length - 1], hw = r.w / 2, sg = r.oneway === -1 ? -1 : 1;
    let run = [];
    const flush = () => {
      if (run.length >= 5) {
        const ring = [];
        for (const q of run) ring.push([q[0] + q[2] * (hw - 0.3), q[1] + q[3] * (hw - 0.3)]);
        for (let i = run.length - 1; i >= 0; i--) { const q = run[i]; ring.push([q[0] + q[2] * (q[4] + 0.3), q[1] + q[3] * (q[4] + 0.3)]); }
        out.push(ring);
      }
      run = [];
    };
    for (let s = 2; s < L - 2; s += 3) {
      atLen(r.pts, S, s, tmp);
      const x = tmp[0], z = tmp[1], rx = -sg * tmp[3], rz = sg * tmp[2];     // right of travel (left-hand traffic: median side)
      let found = -1;
      for (let d = hw + 0.8; d <= hw + 12; d += 0.5) {
        const qx = x + rx * d, qz = z + rz * d, c = surfAt(qx, qz);
        if (c === 2 || c === 8) { const o = W.roadAt(qx, qz); if (o && o !== r && o.name === r.name && d - hw >= 3.2) found = d; break; }
        if (!MED_OK.has(c)) break;
      }
      if (found > 0) run.push([x, z, rx, rz, found]); else flush();
    }
    flush();
  }
  return out;
}

// ------------------------------------------------------------------ shrubs in garden beds / scrub (merged into the Batcher)
const ICO = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(p => { const l = Math.hypot(...p); return p.map(c => c / l); });
  const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  return { v, f };
})();
function shrub(BS, bkey, x, z, r, sy, R, leafKey, blobKey) {
  const g = BS.at(bkey(blobKey) + '~ns', x, z), yc = FOOT_Y + r * sy * 0.48;   // ~ns: shrubs cast no shadow (kit.js Batcher)
  // a smaller shaded core inside the cards (a full-size one read as a green boulder)
  const V = ICO.v.map(p => { const k = 0.62 + R() * 0.26; return [x + p[0] * r * k, yc + p[1] * r * sy * k, z + p[2] * r * k]; });
  // smooth, sky-biased normals per vertex (flat face normals made every shrub a faceted green gem)
  const NV = ICO.v.map(p => { const nx = p[0], ny = p[1] / sy + 0.45, nz = p[2], l = Math.hypot(nx, ny, nz); return [nx / l, ny / l, nz / l]; });
  for (const [a, b, c] of ICO.f) {
    const A = V[a], Bv = V[b], Cv = V[c];
    const ux = Bv[0] - A[0], uy = Bv[1] - A[1], uz = Bv[2] - A[2], vx = Cv[0] - A[0], vy = Cv[1] - A[1], vz = Cv[2] - A[2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const out = fx * (A[0] + Bv[0] + Cv[0] - 3 * x) + fy * (A[1] + Bv[1] + Cv[1] - 3 * yc) + fz * (A[2] + Bv[2] + Cv[2] - 3 * z) >= 0;
    for (const i of out ? [a, b, c] : [a, c, b]) g.vt(V[i][0], V[i][1], V[i][2], NV[i][0], NV[i][1], NV[i][2], 2);
  }
  // three crossed alpha leaf cards for a soft silhouette
  const gl = BS.at(bkey(leafKey) + '~ns', x, z), s = r * 1.3, a0 = R() * Math.PI;
  for (let k = 0; k < 3; k++) {
    const a = a0 + k * Math.PI / 3, cx = Math.cos(a) * s, cz = Math.sin(a) * s, y0 = FOOT_Y + 0.05, y1 = yc + r * sy * 1.05;
    quad3(gl, [x - cx, y0, z - cz], [x + cx, y0, z + cz], [x + cx, y1, z + cz], [x - cx, y1, z - cz], s * 2, -cz, 0, cx);
  }
}
function tussock(BS, bkey, x, z, r, R) {   // lomandra / pandanus-like clump from the frond texture
  const g = BS.at(bkey('frond') + '~ns', x, z);        // ~ns: no shadow, culled beyond 400 m (kit.js Batcher)
  for (let k = 0; k < 3; k++) {
    const a = R() * Math.PI, cx = Math.cos(a) * r, cz = Math.sin(a) * r, h = r * (1.6 + R() * 0.6);
    quad3(g, [x - cx, FOOT_Y, z - cz], [x + cx, FOOT_Y, z + cz], [x + cx * 1.6, FOOT_Y + h, z + cz * 1.6], [x - cx * 1.6, FOOT_Y + h, z - cz * 1.6], 2, -cz, 0, cx);
  }
}
// uniform random points inside polygon p ([outer, hole, ...]) from its triangulation (area-weighted), or null
function polySampler(p) {
  const toV = r => r.map(q => new THREE.Vector2(q[0], q[1]));
  const outer = toV(p[0]), holes = p.slice(1).map(toV);
  let faces;
  try { faces = THREE.ShapeUtils.triangulateShape(outer, holes); } catch (e) { return null; }
  const all = outer.concat(...holes), cum = [];
  let tot = 0;
  for (const f of faces) {
    const a = all[f[0]], b = all[f[1]], c = all[f[2]];
    tot += a && b && c ? Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2 : 0;
    cum.push(tot);
  }
  if (!(tot > 0)) return null;
  return R => {
    const t = R() * tot;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < t) lo = m + 1; else hi = m; }
    const f = faces[lo], a = all[f[0]], b = all[f[1]], c = all[f[2]];
    let u = R(), v = R();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    return [a.x + (b.x - a.x) * u + (c.x - a.x) * v, a.y + (b.y - a.y) * u + (c.y - a.y) * v];
  };
}
function elevDeckLow(BR) {
  const OP = BR.overpass, isDeck = (r, i) => !OP || !OP.ways.has(r) || OP.deckSeg(r, i), CELL = 20, G = new Map(), S = [];
  for (const r of BR.elev) {
    const h = BR.heights.get(r.id), half = r.w / 2 + 0.9;
    if (!h) continue;
    for (let i = 1; i < r.pts.length; i++) {
      if (!isDeck(r, i - 1) || Math.max(h[i - 1], h[i]) < 0.3) continue;
      const a = r.pts[i - 1], b = r.pts[i], k = S.length, m = half + 4;
      S.push([a[0], a[1], b[0] - a[0], b[1] - a[1], h[i - 1], h[i], half]);
      for (let cx = Math.floor((Math.min(a[0], b[0]) - m) / CELL); cx <= Math.floor((Math.max(a[0], b[0]) + m) / CELL); cx++)
        for (let cz = Math.floor((Math.min(a[1], b[1]) - m) / CELL); cz <= Math.floor((Math.max(a[1], b[1]) + m) / CELL); cz++) {
          const key = cx * 100003 + cz; let l = G.get(key); if (!l) G.set(key, l = []); l.push(k);
        }
    }
  }
  return (x, z, r = 0) => {
    const l = G.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    let low = Infinity;
    if (l) for (const k of l) {
      const [ax, az, dx, dz, ha, hb, half] = S[k], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - x, ez = az + dz * t - z, R = half + Math.min(r, 4);
      if (ex * ex + ez * ez > R * R) continue;
      const h = ha + (hb - ha) * t;
      if (h >= 0.3 && h < low) low = h;
    }
    return low;
  };
}
function shrubs(W, BS, bkey, surfAt, stats, medians) {
  const PB = W.bbox;
  let gi = 0;
  const sets = (W.cover || []).map(c => ({ k: c.k, dense: !!c.dense, polys: c.polys || [] }));
  sets.push({ k: 'median', polys: medians.map(r => [r]) });
  for (const c of sets) {
    const median = c.k === 'median', garden = c.k === 'garden' || median, scrub = c.k === 'scrub' || c.k === 'wood';
    // planted embankments (street check, Bicentennial Bikeway: dense tropical understorey, not a mulch bed with a few
    // shrubs): a solid mass of bigger plants with taller clumps through it
    const dense = garden && c.dense;
    if (!garden && !scrub) continue;
    for (const p of c.polys) {
      gi++;
      if (!p || !p[0] || p[0].length < 3) continue;
      const bb = ringBBox(p[0]);
      if (bb[2] < PB.x0 || bb[0] > PB.x1 || bb[3] < PB.z0 || bb[1] > PB.z1) continue;
      let area = 0; const ring = p[0];
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      area = Math.abs(area / 2);
      // beds read as bare mulch at one shrub per 9 m² (11_grey_st_148: the Grey St median is a solid mass of planting)
      let want = Math.min(garden ? 520 : 120, Math.max(1, Math.round(area / (garden ? 5 : 30))));
      const R = rng(hash32(gi, 4242));
      // city pass: long diagonal strips (the Grey St median fills <1% of its bounding box) got ~20 hits from 2,600 bbox
      // tries, so thin shapes are sampled from their triangulation; medians are planted ~3x denser, as a mass
      const thin = CITY_PASS && area < 0.25 * (bb[2] - bb[0]) * (bb[3] - bb[1]);
      const sample = thin ? polySampler(p) : null;
      if (CITY_PASS && median) want = Math.min(2200, Math.max(1, Math.round(area / 2.4)));
      if (dense) want = Math.min(1600, Math.max(1, Math.round(area / 1.6)));
      if (DETAIL.foliage < 1) want = Math.max(1, Math.round(want * DETAIL.foliage));   // (a phone plants a part of every bed)
      let placed = 0;
      for (let tries = 0; tries < want * 5 && placed < want; tries++) {
        let x, z;
        if (sample) { const q = sample(R); x = q[0]; z = q[1]; }
        else { x = bb[0] + R() * (bb[2] - bb[0]); z = bb[1] + R() * (bb[3] - bb[1]); if (!pointInPolyHoles(p, x, z)) continue; }
        if (median && inGreyBlockMedian(x, z)) continue;   // (the Grey St block's model has its own garden there: src/greyblock.js)
        const code = surfAt(x, z);
        if (median ? !(code === 3 || code === 13 || code === 5) : code !== (garden ? 13 : 5)) continue;
        if (W._elevDeckLow(x, z, 1) < 3) { stats.shrubsUnderDeck = (stats.shrubsUnderDeck || 0) + 1; continue; }   // (through a low deck)
        const sb = W.inSouthBank(x, z);
        if ((sb || median) && R() < 0.45) tussock(BS, bkey, x, z, (CITY_PASS && median ? 0.4 : 0.35) + R() * 0.35, R);   // lomandra clumps
        else {
          const tall = dense && R() < 0.22;
          const r = tall ? 0.9 + R() * 0.5 : dense ? 0.55 + R() * 0.6 : CITY_PASS && median ? 0.45 + R() * 0.45 : garden ? 0.35 + R() * 0.45 : 0.5 + R() * 0.7;
          const leaf = R() < (CITY_PASS && median ? 0.4 : 0.6) ? 'tree2' : 'fig';     // medians: more glossy dark (philodendron)
          shrub(BS, bkey, x, z, r, tall ? 1.3 + R() * 0.4 : 0.7 + R() * 0.2, R, 'leaf_' + leaf, leaf);
        }
        placed++; stats.shrubs++;
        if (median) stats.medianPlants = (stats.medianPlants || 0) + 1;
      }
    }
  }
}

// ------------------------------------------------------------------ the Brisbane River: one big animated plane at -1.8
function riverNormalTexture() {
  // Tileable value-noise fBm (no repeating sine pattern): small wind ripples over slow swells. Sampled twice in the
  // shader at different scales and drift directions, so the tile never shows.
  const N = 256, h = new Float32Array(N * N);
  let seed = 1234567;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (const [cells, amp] of [[4, 0.55], [8, 0.3], [16, 0.18], [32, 0.1], [64, 0.05]]) {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd() * 2 - 1;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const fx = i / N * cells, fz = j / N * cells, x0 = Math.floor(fx), z0 = Math.floor(fz), tx = fx - x0, tz = fz - z0;
      const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
      const v = (a, c) => g[(c % cells) * cells + (a % cells)];
      const top = v(x0, z0) + (v(x0 + 1, z0) - v(x0, z0)) * sx, bot = v(x0, z0 + 1) + (v(x0 + 1, z0 + 1) - v(x0, z0 + 1)) * sx;
      h[j * N + i] += (top + (bot - top) * sz) * amp;
    }
  }
  const d = new Uint8Array(N * N * 4), k = 6.0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const dx = (h[j * N + ((i + 1) % N)] - h[j * N + ((i + N - 1) % N)]) * k, dz = (h[((j + 1) % N) * N + i] - h[((j + N - 1) % N) * N + i]) * k;
    let nx = -dx, ny = -dz, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const o = (j * N + i) * 4;
    d[o] = Math.round((nx * 0.5 + 0.5) * 255); d[o + 1] = Math.round((ny * 0.5 + 0.5) * 255); d[o + 2] = Math.round((nz * 0.5 + 0.5) * 255); d[o + 3] = 255;
  }
  const tex = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
function riverPlane(W) {
  const wb = W.worldBox, m = 3000;
  const x0 = wb.x0 - m, x1 = wb.x1 + m, z0 = wb.z0 - m, z1 = wb.z1 + m;
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0, 1, 1);
  g.rotateX(-Math.PI / 2);
  g.translate((x0 + x1) / 2, WATER_Y, (z0 + z1) / 2);
  const p = g.attributes.position, uv = g.attributes.uv, TW = 38;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / TW, -p.getZ(i) / TW);
  // REFERENCE: opaque khaki / olive-brown body (#7d6b4f in the shallows), never blue; what the eye mostly sees is the
  // sky reflected, strongly at low angles (Fresnel), broken by small wind ripples that calm with distance.
  // Physical material for its specular colour: the sky it reflects comes back faintly olive (silt-laden water), so the
  // river stays khaki-green even where it mirrors a pale sky (see the Kangaroo Point Cliffs reference photos).
  // Warmer and less mirror-like than it was (0x5f5a3f body, 0xc9c9a6 x0.9 specular, env 0.85): the reflected sky made it
  // read neutral grey (sat 1-5 %) where the Street View shots show khaki / grey-brown (15b_river_bank_142 #baa18e,
  // 07_eagle_riverside_050 #8b7b75)
  const mat = new THREE.MeshPhysicalMaterial({ color: 0x6e5a3e, roughness: 0.085, metalness: 0.0, envMapIntensity: 0.7,
    specularColor: new THREE.Color(0xb9a37e), specularIntensity: 0.75, normalMap: riverNormalTexture(), normalScale: new THREE.Vector2(0.3, 0.3) });
  mat.name = 'ground_river';
  const uTime = { value: 0 };
  mat.userData.uTime = uTime;
  mat.onBeforeCompile = sh => {
    sh.uniforms.uRiverTime = uTime;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRiverTime;')
      .replace('#include <normal_fragment_maps>', `
      {
        // two ripple samples drifting apart (no visible tile), flattened with distance (far water reads calm)
        vec2 ua = vNormalMapUv + uRiverTime * vec2(0.011, 0.017);
        vec2 ub = vNormalMapUv * 2.63 + vec2(0.37, 0.71) + uRiverTime * vec2(-0.023, 0.008);
        vec3 na = texture2D(normalMap, ua).xyz * 2.0 - 1.0, nb = texture2D(normalMap, ub).xyz * 2.0 - 1.0;
        float calm = 1.0 / (1.0 + length(vViewPosition) * 0.0065);
        vec2 slope = (na.xy + nb.xy * 0.55) * normalScale * calm;
        vec3 nw = normalize(vec3(slope.x, 1.0, -slope.y));      // world space: the plane faces +y
        normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
      }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      {   // slow darker / siltier streaks along the reach
        vec2 q = vNormalMapUv * 0.07 + uRiverTime * vec2(0.0015, 0.001);
        float st = texture2D(normalMap, q).x;
        diffuseColor.rgb *= 0.86 + 0.28 * st;
      }`);
  };
  mat.customProgramCacheKey = () => 'river3';
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'river';
  mesh.receiveShadow = true; mesh.castShadow = false;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
