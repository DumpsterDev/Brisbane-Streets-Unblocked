// Phase 6A: the places that felt empty. measureCells() scores every 50 m cell of the play area on what a walker sees:
// metres of pedestrian ground (footpath, plaza, Mall), the street furniture and trees on it, our shop dressing, and
// metres of lit shopfront. A cell with 600 m2 or more of pavement and less than 4 things per 1000 m2 and under 12 m of
// shopfront is "empty" (tools/emptyareas.mjs prints the list, before and after).
//
// buildFills() then dresses the empty cells, as Brisbane does it:
//   - street trees at the kerb (jacarandas, poincianas, figs and palms south of the river and in the parks' edges;
//     plane-type and lilly pilly crowns, small figs in the CBD), every ~9 m, through decor's own trees
//   - plaza furniture through decor's instanced props (benches, bins, bike racks)
//   - planter boxes with shrubs, shade sails on posts over plaza seating
//   - public art (the game's own sculptures: corten rings, a steel totem, stacked stones)
//   - murals on long blank laneway / side-street walls (buildings.js blankWalls; never on glass or heritage stone)
//   - a coffee cart, and a food truck or two on the big plazas (hatch lit after dark)
// Everything passes the same footprint checks as the shop dressing (shops.js): paved ground, no collider, decor, crossing,
// bus stop or crowd footway in the way. Deterministic (cell hash).
import { PED_TYPES, pointInRing } from './data.js';
import { offKerb } from './shops.js';
import { SW, MURALS, hashStr, swUV, muralUV, kbox, kcyl, kcone, kquad, kslope, KitBatch } from './shopkit.js';

export const CELL = 50;
const PED_GROUND = new Set([3, 4, 12]);
export const EMPTY = { minArea: 600, perK: 4, shopM: 12 };
// Where people walk: the CBD core (buildings.js CBD_CORE: the river side of Turbot / Wharf St) and South Bank / South
// Brisbane's streets with the Cultural Centre (GOMA, the State Library, QAG). Spring Hill's and Petrie Terrace's quiet residential footpaths are left as they are.
const CBD_CORE = [[-330, 85], [456, -593], [720, -300], [1300, 500], [300, 1400], [-700, 600]];
export function inFocus(W, x, z) {
  const side = W.side ? W.side(x, z) : 1;
  if (side === 1) return pointInRing(CBD_CORE, x, z);
  if (side === 2) return (W.inSouthBank && W.inSouthBank(x, z)) || (x > -900 && x < 300 && z > 100 && z < 1500);
  return false;
}
// how much one pass may add, in all (performance: tools/perf, Phase 6A)
const CAP = { trees: 150, benches: 110, bins: 60, bikeRacks: 50, planters: 110, sails: 14, art: 14, carts: 10, trucks: 3, murals: 40 };

/**
 * things: [{ x, z }] (props, trees, dressing), spill: buildings.js shopSpill -> Map 'i,j' -> cell
 * cell: { i, j, x, z, area, things, shopM, density, empty }
 */
export function measureCells(W, things, spill) {
  const [x0, z0, x1, z1] = W.meta.play, cells = new Map();
  const key = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
  for (let z = Math.ceil(z0) + 0.5; z < z1; z += 2) for (let x = Math.ceil(x0) + 0.5; x < x1; x += 2) {
    if (W.playable && !W.playable(x, z)) continue;
    if (!PED_GROUND.has(W.surfaceAt(x, z))) continue;
    const k = key(x, z); let c = cells.get(k);
    if (!c) cells.set(k, c = { i: Math.floor(x / CELL), j: Math.floor(z / CELL), x: (Math.floor(x / CELL) + 0.5) * CELL, z: (Math.floor(z / CELL) + 0.5) * CELL, area: 0, things: 0, shopM: 0 });
    c.area += 4;
  }
  for (const t of things) { const c = cells.get(key(t.x, t.z)); if (c) c.things++; }
  for (const s of spill || []) { const c = cells.get(key((s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2)); if (c) c.shopM += Math.hypot(s.x1 - s.x0, s.z1 - s.z0); }
  for (const c of cells.values()) {
    c.density = c.area ? c.things / (c.area / 1000) : 0;
    c.focus = inFocus(W, c.x, c.z);
    c.empty = c.area >= EMPTY.minArea && c.density < EMPTY.perK && c.shopM < EMPTY.shopM;
  }
  return cells;
}
/** everything decor and the shops put on the ground, as points (for measureCells) */
export function thingsOf({ placements = {}, trees = [], items = [] }) {
  const out = [];
  for (const k in placements) for (const p of placements[k]) out.push({ x: p.x, z: p.z });
  for (const t of trees) out.push({ x: t[0], z: t[1] });
  for (const i of items) out.push({ x: i.x, z: i.z });
  return out;
}

function rng(seed) { let a = seed >>> 0 || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ------------------------------------------------------------------ pieces
function sculpture(B, x, z, k, R) {
  const gy = 0.12;
  B.add(kbox(swUV(SW.charcoal), 1.6, 0.4, 1.6, x, gy, z, R() * 3), 'kit');               // plinth
  if (k === 0) {                                                                        // three corten rings
    for (let i = 0; i < 3; i++) {
      const a = i * 2.1 + R(), r = 1.0 + i * 0.25, g = kcyl(swUV(SW.terracotta), r, r, 0.12, 0, 0, 0, 20, true);
      g.rotateX(Math.PI / 2); g.rotateY(a); g.translate(x, gy + 0.4 + r, z); B.add(g, 'kitS');
    }
  } else if (k === 1) {                                                                 // a stainless totem of stacked blocks
    let y = gy + 0.4;
    for (let i = 0; i < 5; i++) { const s = 0.9 - i * 0.12, h = 0.7 + R() * 0.4; B.add(kbox(swUV(i % 2 ? SW.steel : SW.galv), s, h, s, x, y, z, R() * 1.5), 'kitS'); y += h; }
  } else {                                                                              // balanced river stones
    let y = gy + 0.4;
    for (let i = 0; i < 4; i++) { const r = 0.55 - i * 0.08, g = kcyl(swUV([SW.sand, SW.cream, SW.charcoal, SW.sage][i]), r, r * 1.1, r * 0.8, x, y, z, 9); B.add(g, 'kitS'); y += r * 0.8; }
  }
}
function planter(B, x, z, ux, uz, R) {
  const ry = Math.atan2(ux, uz), gy = 0.12;
  B.add(kbox(swUV(R() < 0.5 ? SW.charcoal : SW.galv), 0.6, 0.55, 1.6, x, gy, z, ry), 'kit');
  B.add(kbox(swUV(SW.shrub), 0.5, 0.35, 1.5, x, gy + 0.55, z, ry), 'kit');
}
function shadeSail(B, x, z, ux, uz, R) {                              // a triangular sail on three raked posts
  const gy = 0.12, nx = -uz, nz = ux, cell = swUV([SW.umbWhite, SW.canvas, SW.umbSage, SW.cream][Math.floor(R() * 4)]);
  const P = [[x + ux * 3.2, z + uz * 3.2, 3.6], [x - ux * 2.2 + nx * 2.6, z - uz * 2.2 + nz * 2.6, 3.0], [x - ux * 2.2 - nx * 2.6, z - uz * 2.2 - nz * 2.6, 3.3]];
  for (const p of P) B.add(kcyl(swUV(SW.steel), 0.06, 0.07, p[2] + 0.3, p[0], gy, p[1], 6), 'kit');
  const g = kslope(cell, P[0][0], gy + P[0][2], P[0][1], P[1][0], P[1][1], P[2][0] - P[1][0], P[2][2] - P[1][2], P[2][1] - P[1][1]);
  // (a quad with the first corner pulled onto the second's partner: the triangle P0 P1 P2)
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) { const px = pos.getX(i), pz = pos.getZ(i); if (Math.abs(px - P[1][0]) < 1e-3 && Math.abs(pz - P[1][1]) < 1e-3) pos.setY(i, gy + P[1][2]); }
  g.computeVertexNormals();
  B.add(g, 'kitS', x, z);
}
function coffeeCart(B, x, z, ux, uz, R) {
  const ry = Math.atan2(ux, uz), gy = 0.12, nx = -uz, nz = ux;
  B.add(kbox(swUV([SW.teal, SW.maroon, SW.navy, SW.mustard][Math.floor(R() * 4)]), 1.8, 1.0, 0.9, x, gy + 0.25, z, ry), 'kit');
  for (const s of [-0.65, 0.65]) B.add(kcyl(swUV(SW.black), 0.22, 0.22, 0.08, x + ux * s, gy + 0.22, z + uz * s, 10), 'kit');
  B.add(kbox(swUV(SW.timber), 1.9, 0.05, 1.0, x, gy + 1.25, z, ry), 'kit');
  B.add(kquad(swUV(SW.chalkCoffee), 0.6, 0.6, x + nx * 0.46, gy + 0.75, z + nz * 0.46, nx, nz), 'kit');
  B.add(kcyl(swUV(SW.timber), 0.025, 0.025, 2.3, x - ux * 0.7, gy + 1.25, z - uz * 0.7, 5), 'kit');
  B.add(kcone(swUV(SW.stripeTeal), 1.2, 0.4, x - ux * 0.7, gy + 2.15, z - uz * 0.7, 8), 'kitS');
}
function foodTruck(B, x, z, ux, uz, R) {                             // a van with a serving hatch on its kerb side
  const ry = Math.atan2(ux, uz), gy = 0.12, nx = -uz, nz = ux, liv = swUV([SW.truckCream, SW.truckTeal, SW.truckOrange][Math.floor(R() * 3)]);
  B.add(kbox(liv, 2.1, 2.2, 5.4, x, gy + 0.45, z, ry), 'kitS');
  B.add(kbox(swUV(SW.darkGlass), 1.95, 0.8, 0.05, x + ux * 2.71, gy + 1.5, z + uz * 2.71, ry), 'kit');
  for (const a of [-1.8, 1.8]) for (const b of [-0.95, 0.95]) B.add(kcyl(swUV(SW.black), 0.36, 0.36, 0.28, x + ux * a + nx * b, gy + 0.36, z + uz * a + nz * b, 10).rotateX(0), 'kit');
  B.add(kquad(swUV(SW.hatch), 2.6, 1.0, x + nx * 1.06, gy + 1.65, z + nz * 1.06, nx, nz), 'kit');
  B.add(kquad(swUV(SW.menu), 1.0, 0.7, x + nx * 1.06 + ux * 1.95, gy + 1.65, z + nz * 1.06 + uz * 1.95, nx, nz), 'kit');
  B.add(kslope(liv, x + nx * 1.06 - ux * 1.4, gy + 2.2, z + nz * 1.06 - uz * 1.4, x + nx * 1.06 + ux * 1.4, z + nz * 1.06 + uz * 1.4, nx * 0.9, 0.35, nz * 0.9), 'kit');
  B.add(kbox(swUV(SW.steel), 2.6, 0.06, 0.35, x + nx * 1.2, gy + 1.1, z + nz * 1.2, ry), 'kit');
}

/**
 * ctx: { W, col, decor (decor.js api), spill (buildings.js shopSpill), blank (buildings.js blankWalls), shops (buildShops result),
 *        markets, placements, trees (decor _debug.trees) }
 * -> { batch, trucks (KitBatch shown by day), items, stats, before (cells), list }
 */
export function buildFills(ctx) {
  const { W, col, decor } = ctx;
  const B = new KitBatch({ shadows: false }), TB = new KitBatch({ shadows: false });
  const items = [], stats = { emptyBefore: 0, trees: 0, benches: 0, bins: 0, bikeRacks: 0, planters: 0, sails: 0, art: 0, murals: 0, carts: 0, trucks: 0, cells: 0 };
  const things = thingsOf({ placements: ctx.placements, trees: ctx.trees || [], items: ctx.shops ? ctx.shops.items : [] });
  const before = measureCells(W, things, ctx.spill);
  const empties = [...before.values()].filter(c => c.empty && c.focus).sort((a, b) => a.density - b.density || b.area - a.area);
  stats.emptyBefore = empties.length;
  const full = k => stats[k] >= CAP[k];
  const _h = {};
  const own = [];
  const ownHit = (x, z, r) => own.some(o => Math.hypot(o.x - x, o.z - z) < o.r + r);
  const mbb = ctx.markets ? ctx.markets.list.map(m => m.bb).filter(Boolean) : [];
  function ok(x, z, r, ground = PED_GROUND) {
    for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
      const px = x + dx, pz = z + dz;
      if (!ground.has(W.surfaceAt(px, pz))) return false;
      if (col && col.pointBlocked(px, W.groundY(px, pz) + 0.5, pz)) return false;
    }
    if (decor && (!decor.free(x, z, r) || (decor.excluded && decor.excluded(x, z)))) return false;
    if (ownHit(x, z, r)) return false;
    if (!offKerb(decor, x, z, r, 0.4)) return false;                        // (the drawn kerb, not the raster's)
    if (mbb.some(b => x > b[0] - r && x < b[2] + r && z > b[1] - r && z < b[3] + r)) return false;   // (a market's ground)
    const h = W.nearestRoad(x, z, r + 1.0, false, _h);
    if (h && h.road && PED_TYPES.has(h.road.hw) && h.dist < r + 1.0) return false;
    if (W.crossings) for (const c of W.crossings) if (Math.hypot(c.a[0] - x, c.a[1] - z) < r + 2.5 || Math.hypot(c.b[0] - x, c.b[1] - z) < r + 2.5) return false;
    return true;
  }
  const take = (kind, x, z, r) => { own.push({ x, z, r }); items.push({ kind, x, z, r }); if (decor) decor.occupy(x, z, r, 'fill'); };
  // distance to the nearest road / building cell along 8 directions (m, up to max)
  const clearance = (x, z, codes, max = 12) => {
    let best = max;
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, cx = Math.cos(a), cz = Math.sin(a);
      for (let d = 0.5; d < best; d += 0.5) if (codes.has(W.surfaceAt(x + cx * d, z + cz * d))) { best = d; break; }
    }
    return best;
  };
  const ROAD = new Set([2, 8]), BLD = new Set([6, 0, 1]);
  const stops = W.pointsOf ? W.pointsOf('busstop') : [];
  const nearStop = (x, z) => stops.some(p => Math.hypot(p.x - x, p.z - z) < 8);

  for (const c of empties) {
    const R = rng(hashStr('fill' + c.i + ',' + c.j));
    const south = W.side ? W.side(c.x, c.z) === 2 : false;
    let added = 0;
    // ---- street trees at the kerb: candidate points 1.1 m in from a carriageway, ~9 m apart
    const treeKinds = south ? ['jacaranda', 'raintree', 'palm', 'figSmall', 'street'] : ['plane', 'narrow', 'figSmall', 'jacaranda', 'palm'];
    let trees = 0;
    for (let z = c.z - CELL / 2 + 2; z < c.z + CELL / 2 && trees < 3; z += 3) for (let x = c.x - CELL / 2 + 2; x < c.x + CELL / 2 && trees < 3; x += 3) {
      if (W.surfaceAt(x, z) !== 3 || full('trees')) continue;
      const dr = clearance(x, z, ROAD, 3), db = clearance(x, z, BLD, 6);
      if (dr < 0.9 || dr > 1.6 || db < 3.2 || nearStop(x, z)) continue;
      if (decor && !decor.free(x, z, 4.2)) continue;                        // (~9 m from the next tree or prop)
      if (!ok(x, z, 0.5)) continue;
      decor.plant(treeKinds[Math.floor(R() * treeKinds.length)], x, z, hashStr('ft' + Math.round(x) + ',' + Math.round(z)), {});
      take('tree', x, z, 1.2); trees++; stats.trees++; added++;
    }
    // ---- plazas and wide footpaths: seating under a sail, a bin, a bike rack, planters, art, a coffee cart
    const spots = [];
    for (let z = c.z - CELL / 2 + 3; z < c.z + CELL / 2 - 2; z += 4) for (let x = c.x - CELL / 2 + 3; x < c.x + CELL / 2 - 2; x += 4) {
      const code = W.surfaceAt(x, z);
      if (code !== 4 && code !== 3 && code !== 12) continue;
      const dr = clearance(x, z, ROAD, 8), db = clearance(x, z, BLD, 8);
      if (dr < 4.5 || db < 3) continue;
      spots.push([x, z, Math.min(dr, db)]);
    }
    spots.sort((a, b) => b[2] - a[2]);
    const plaza = spots.filter(p => W.surfaceAt(p[0], p[1]) === 4).length * 16;   // (m2 of open plaza away from roads and walls)
    const want = plaza > 1000 ? ['sail', 'art', 'bench', 'planter', 'bin', 'bike', 'cart'] : c.area > 1200 ? ['bench', 'planter', 'bin', 'bike'] : ['bench', 'planter'];
    const CAPK = { sail: 'sails', art: 'art', bench: 'benches', planter: 'planters', bin: 'bins', bike: 'bikeRacks', cart: 'carts' };
    let wi = 0;
    for (const [x, z, room] of spots) {
      if (wi >= want.length) break;
      const what = want[wi], a = R() * Math.PI, ux = Math.cos(a), uz = Math.sin(a);
      if (full(CAPK[what])) { wi++; continue; }
      if (what === 'sail') {
        if (room < 5 || !ok(x, z, 3.2)) continue;
        shadeSail(B, x, z, ux, uz, R); take('sail', x, z, 3.4); stats.sails++;
        for (const s of [-1, 1]) { const bx = x + (-uz) * 1.1 * s, bz = z + ux * 1.1 * s; if (decor) decor.put('bench', bx, W.groundY(bx, bz), bz, Math.atan2(-uz * s, ux * s) + Math.PI / 2); if (col) col.addCircle(bx, bz, 0.6, 0.8); stats.benches++; }
        for (const k of [0, 1, 2]) { const pa = [[3.2, 0], [-2.2, 2.6], [-2.2, -2.6]][k]; if (col) col.addCircle(x + ux * pa[0] - uz * pa[1], z + uz * pa[0] + ux * pa[1], 0.12, 4); }
      } else if (what === 'art') {
        if (room < 4 || !ok(x, z, 1.6)) continue;
        sculpture(B, x, z, hashStr('art' + c.i + c.j) % 3, R); take('art', x, z, 1.6); if (col) col.addCircle(x, z, 1.0, 3); stats.art++;
      } else if (what === 'bench') {
        if (!ok(x, z, 1.1)) continue;
        if (decor) decor.put('bench', x, W.groundY(x, z), z, a); take('bench', x, z, 1.1); if (col) col.addCircle(x, z, 0.6, 0.8); stats.benches++;
      } else if (what === 'planter') {
        if (!ok(x, z, 0.9)) continue;
        planter(B, x, z, ux, uz, R); take('planter', x, z, 0.9); if (col) col.addCircle(x, z, 0.6, 0.9); stats.planters++;
      } else if (what === 'bin') {
        if (!ok(x, z, 0.5)) continue;
        if (decor) decor.put(R() < 0.4 ? 'bin_recycle' : 'bin', x, W.groundY(x, z), z, a); take('bin', x, z, 0.5); if (col) col.addCircle(x, z, 0.35, 1.1); stats.bins++;
      } else if (what === 'bike') {
        if (!ok(x, z, 1.4)) continue;
        if (decor) decor.put('bike_rack', x, W.groundY(x, z), z, a); take('bike', x, z, 1.4); if (col) col.addCircle(x, z, 0.5, 0.8); stats.bikeRacks++;
      } else if (what === 'cart') {
        if (room < 4 || !ok(x, z, 1.6)) continue;
        coffeeCart(TB, x, z, ux, uz, R); take('cart', x, z, 1.6); if (col) col.addCircle(x, z, 0.9, 1.3); stats.carts++;
      }
      wi++; added++;
    }
    if (added) stats.cells++;
  }

  // ---- food trucks: the two biggest open plazas among the empty cells
  let trucks = 0;
  for (const c of empties.filter(c => c.area > 1800).sort((a, b) => b.area - a.area)) {
    if (trucks >= CAP.trucks) break;
    const R = rng(hashStr('truck' + c.i + ',' + c.j));
    let done = false;
    for (let z = c.z - 18; z < c.z + 18 && !done; z += 3) for (let x = c.x - 18; x < c.x + 18 && !done; x += 3) {
      if (W.surfaceAt(x, z) !== 4) continue;
      if (clearance(x, z, ROAD, 8) < 6 || clearance(x, z, BLD, 8) < 5) continue;
      const a = Math.floor(R() * 4) * Math.PI / 2, ux = Math.cos(a), uz = Math.sin(a);
      if (!ok(x, z, 3.0, new Set([4, 3, 12]))) continue;
      foodTruck(TB, x, z, ux, uz, R); take('truck', x, z, 3.0);
      if (col) col.addPoly([[x - ux * 2.7 - uz * 1.05, z - uz * 2.7 + ux * 1.05], [x + ux * 2.7 - uz * 1.05, z + uz * 2.7 + ux * 1.05],
        [x + ux * 2.7 + uz * 1.05, z + uz * 2.7 - ux * 1.05], [x - ux * 2.7 + uz * 1.05, z - uz * 2.7 - ux * 1.05]], 2.6);
      trucks++; stats.trucks++; done = true;
    }
  }

  // ---- murals on blank street walls (8 m or longer; brick, concrete and render, never glass or heritage stone)
  for (const w of ctx.blank || []) {
    const L = Math.hypot(w.x1 - w.x0, w.z1 - w.z0);
    if (L < 8 || w.heritage || /glass|curtain|fins|vstrip/.test(w.fac + ' ' + w.look) || full('murals')) continue;
    const mx = (w.x0 + w.x1) / 2, mz = (w.z0 + w.z1) / 2;
    const k = hashStr('mural' + Math.round(mx) + ',' + Math.round(mz));
    if (k % (w.lane ? 2 : 5)) continue;                                       // half the lane walls, a fifth of the quiet ones
    const cell = before.get(Math.floor(mx / CELL) + ',' + Math.floor(mz / CELL));
    if (!inFocus(W, mx, mz) || (!w.lane && !(cell && cell.empty))) continue;
    const mh = Math.min(3.4, (L - 1.5) / 2), mw = mh * 2;                    // (the ground floor: 2:1, up to 6.8 x 3.4 m)
    B.add(kquad(muralUV(k % MURALS), mw, mh, mx + w.nx * 0.04, 0.5 + mh / 2, mz + w.nz * 0.04, w.nx, w.nz), 'kit', mx, mz);
    items.push({ kind: 'mural', x: mx + w.nx, z: mz + w.nz, r: 0 }); stats.murals++;
  }

  return { batch: B, trucks: TB, items, stats, before };
}
