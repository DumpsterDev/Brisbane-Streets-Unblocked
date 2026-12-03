// Phase 6A: the real shops. OpenStreetMap's cafes, restaurants, takeaways, sushi trains, kebab shops, bars, pubs, banks,
// ATMs, chemists, gelato bars, arcades and shops (data/shops.json, tools/build_shops.py) put at their own address:
//
//   planShops(W, data)   pure (Node-testable): each shop is snapped to the street face of the building it is in or in
//                        front of (the nearest wall whose outside is footpath / plaza / mall / road, within ~22 m; an
//                        arcade or a mapped shop outline: its own building's face). Two shops never share a 4 m bay: the
//                        later one moves along the wall or is dropped. Each gets an atlas bay of its own kind
//                        (textures.js baysOf: a cafe's window shows a cafe, a bank's a bank ...).
//   plan.claimEdge(...)  buildings.js asks, per street-front wall, which shops stand on it: those walls keep their
//                        shopfront (even on a laneway or a quiet side street), show the shop's interior in its bay, leave
//                        the generic fascia sign off there, and write back where the shop's wall is (c.wall).
//   buildShops(...)      after the buildings: the shop's NAME on a designed sign (signart.js: a chain wears its colour
//                        scheme, sign shape and lettering style from data/brands.json; an independent shop a design for
//                        its kind - cafe chalkboards, pub gold-leaf lettering painted up on the facade with lamps over it,
//                        bar / kebab neon, grocers' hand-painted boards, chemist and bank lightboxes, boutique channel
//                        letters. Never a logo.) on its awning fascia or over its window as a lightbox or flush letters,
//                        a lightbox blade under the awning or off the wall, window decals (an OPEN sign, the hours,
//                        payment stickers, a vinyl band in the sign's colour), lit at night through the atlas's
//                        emissive map; and its street dressing by kind: cafe tables and chairs (umbrellas where there is no awning), outdoor
//                        fans under cafe and pub awnings, A-frame chalkboards, specials boards, a grocer's produce crates,
//                        newsagent paper stands, ATMs in the wall, florists' buckets, bar leaners. Generic shop bays (the
//                        atlas's own kinds, from buildings.js shopSpill) get a share of the same, so a street of shops
//                        doesn't repeat. Everything checks its footprint: paved ground only (never road, water, a
//                        building, a garden), clear of colliders, decor, crossings, bus stops and the crowd's footway
//                        lines, and 1.8 m of footpath left free to the kerb.
// Merged into shopkit.js chunks (one material: a draw call or two per 200 m in view). ?shops=0 turns it all off.
import { baysOf, PHASE6A } from '../textures.js';
import { pointInRing, PED_TYPES } from './data.js';
import { SW, STRIPES, VINYL, hashStr, kitReserve, kitSignSpec, swUV, signUV, kbox, kcyl, kcone, kquad, kflat, kslope, KitBatch } from './shopkit.js';

export const SHOPS_ON = PHASE6A;

// game kind -> the atlas interior it shows (textures.js), what dressing it gets
export const KINDS = {
  cafe: { bay: 'cafe', seat: 1, board: ['chalkCoffee', 'chalkBrekkie', 'chalkSpecials'], fan: 1 },
  restaurant: { bay: 'food', seat: 1, board: ['chalkSpecials', 'chalkLunch'], fan: 1 },
  fastfood: { bay: 'food', board: ['chalkLunch'] },
  sushi: { bay: 'sushi', board: ['chalkLunch', 'chalkSpecials'] },
  kebab: { bay: 'kebab', seat: 0.5, board: ['chalkLunch'] },
  juice: { bay: 'juice', board: ['chalkGelato'] },
  bubbletea: { bay: 'juice', board: ['chalkGelato'] },
  gelato: { bay: 'gelato', board: ['chalkGelato'], seat: 0.4 },
  bakery: { bay: 'bakery', board: ['chalkCoffee', 'chalkOpen'], seat: 0.5 },
  bar: { bay: 'bar', leaner: 1, board: ['chalkHappy'] },
  pub: { bay: 'pub', leaner: 1, seat: 0.6, board: ['chalkHappy', 'chalkSpecials'], fan: 1 },
  bank: { bay: 'bank', atm: 1 },
  atm: { bay: null, atm: 1, nosign: 1 },
  pharmacy: { bay: 'pharmacy', board: ['chalkScripts'] },
  optometrist: { bay: 'pharmacy' },
  post: { bay: 'newsagent', paper: 1 },
  convenience: { bay: 'convenience', paper: 1 },
  newsagent: { bay: 'newsagent', paper: 1, board: ['chalkOpen'] },
  supermarket: { bay: 'grocer', produce: 1 },
  grocer: { bay: 'grocer', produce: 1 },
  bottleo: { bay: 'bottleo', board: ['chalkSpecials'] },
  phone: { bay: 'phone', board: ['chalkOpen'] },
  fashion: { bay: 'fashion' },
  books: { bay: 'books', board: ['chalkOpen'] },
  souvenir: { bay: 'souvenir', cards: 1 },
  jeweller: { bay: 'jeweller' },
  barber: { bay: 'barber', board: ['chalkOpen'] },
  florist: { bay: 'florist', flowers: 1 },
  arcade: { bay: null, big: 1 },
  cinema: { bay: null, big: 1 },
  generic: { bay: 'convenience' },
};
// What a generic atlas bay (no OSM shop) may get out front, and how often (src/textures.js kinds)
const GENERIC = { cafe: ['cafe', 0.35], food: ['restaurant', 0.25], sushi: ['sushi', 0.2], bakery: ['bakery', 0.4], kebab: ['kebab', 0.3],
  juice: ['juice', 0.3], gelato: ['gelato', 0.3], pub: ['pub', 0.45], bar: ['bar', 0.25], convenience: ['convenience', 0.25], newsagent: ['newsagent', 0.6],
  grocer: ['grocer', 0.6], florist: ['florist', 0.6], souvenir: ['souvenir', 0.5], bank: ['bank', 0.5], pharmacy: ['pharmacy', 0.2], barber: ['barber', 0.3],
  bottleo: ['bottleo', 0.3], phone: ['phone', 0.15], books: ['books', 0.2] };

// Brisbane places the extract has as named buildings but not as shops: their name over their street door.
const NAMED = [
  [/^Rowes Building$/, 'Rowes Arcade', 'arcade'], [/^Elizabeth Arcade$/, 'Elizabeth Arcade', 'arcade'], [/^Anzac Square Arcade$/, 'Anzac Square Arcade', 'arcade'],
  [/^Heritage Lanes$/, 'Heritage Lanes', 'arcade'], [/^Queen Adelaide Building$/, 'Queen Adelaide', 'arcade'], [/^Brisbane Arcade$/, 'The Brisbane Arcade', 'arcade'],
  [/^Wintergarden$/, 'Wintergarden', 'arcade'], [/^Macarthur Central$/, 'MacArthur Central', 'arcade'], [/^Uptown Brisbane$/, 'Uptown', 'arcade'],
  [/^Royal Albert Hotel$/, 'Royal Albert Hotel', 'pub'], [/^Port Office Hotel$/, 'Port Office Hotel', 'pub'], [/^Stock Exchange Hotel$/, 'Stock Exchange Hotel', 'pub'],
  [/^Pacific Hotel$/, 'Pacific Hotel', 'pub'], [/^Plough Inn$/, 'Plough Inn', 'pub'], [/^The Ship Inn/, 'The Ship Inn', 'pub'], [/^Victory$/, 'The Victory Hotel', 'pub'],
  [/^Annie's Shandon Inn$/, "Annie's Shandon Inn", 'pub'], [/^The Alliance Hotel$/, 'The Alliance Hotel', 'pub'], [/^The Grosvenor$/, 'The Grosvenor', 'pub'],
  [/^Johnny Ringo's/, "Johnny Ringo's", 'bar'], [/^Brisbane Jazz Club$/, 'Brisbane Jazz Club', 'bar'], [/^Tequila Sunrise$/, 'Tequila Sunrise', 'bar'],
  [/^Malaya Corner$/, 'Malaya Corner', 'restaurant'], [/^Little Tokyo$/, 'Little Tokyo', 'sushi'], [/^Punjabi Rasoi/, 'Punjabi Rasoi', 'restaurant'],
  [/^Rouge Coffee$/, 'Rouge Coffee', 'cafe'], [/^Le Bon Chox$/, 'Le Bon Chox', 'bakery'], [/^Otto Ristorante$/, 'Otto Ristorante', 'restaurant'],
  [/^Nudo's on Mary$/, "Nudo's on Mary", 'restaurant'], [/^Doughcraft$/, 'Doughcraft', 'bakery'], [/^Central Cafes$/, 'Central Cafes', 'cafe'],
];

// surface codes (data.js CODES)
const FRONT = new Set([2, 3, 4, 8, 11, 12]), NOT_NEAR = new Set([0, 1, 5, 6, 9, 10, 13]);
export const PAVED = new Set([3, 4, 11, 12]);
const G = 20;                                    // planner grid (m)

// The drawn kerb (decor.js api.onRoad / kerbGap, Phase 6B): the 1 m raster runs up to a metre past it, so a footprint
// is checked against the drawn carriageway too: nothing of it on the road, and `clear` m between it and the kerb.
export function offKerb(decor, x, z, r, clear = 0.3) {
  if (!decor || !decor.onRoad) return true;
  for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) if (decor.onRoad(x + dx, z + dz)) return false;
  return !decor.kerbGap || decor.kerbGap(x, z, r + clear + 0.5) >= r + clear;
}
const gk = (i, j) => i * 100003 + j;

/** the shops from data/shops.json (null if it isn't there) */
export async function loadShops() {
  if (!SHOPS_ON) return null;
  try { const r = await fetch(new URL('../../data/shops.json', import.meta.url)); return r.ok ? await r.json() : null; } catch { return null; }
}

function ringDist(ring, x, z) {
  let best = Infinity;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
    let t = ((x - a[0]) * dx + (z - a[1]) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t));
  }
  return best;
}

// ------------------------------------------------------------------ the street faces of the buildings
function frontEdges(W) {
  const surf = (x, z) => W.surfaceAt(x, z);
  const edges = [], grid = new Map();
  for (const b of W.buildings || []) {
    if (!b || !b.play || !b.poly || !b.poly[0] || (+b.minh || 0) > 0.5) continue;
    const ring = b.poly[0], n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i], c = ring[(i + 1) % n], dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 2.5) continue;
      const ux = dx / L, uz = dz / L, mx = a[0] + dx / 2, mz = a[1] + dz / 2;
      let nx = -uz, nz = ux;
      if (pointInRing(ring, mx + nx * 0.3, mz + nz * 0.3)) { nx = -nx; nz = -nz; }     // outward
      const c3 = surf(mx + nx * 3, mz + nz * 3), c15 = surf(mx + nx * 1.5, mz + nz * 1.5);
      if (!FRONT.has(c3) || NOT_NEAR.has(c15)) continue;
      const e = { i: edges.length, bid: b.id, ax: a[0], az: a[1], bx: c[0], bz: c[1], ux, uz, nx, nz, L, mx, mz, used: [] };
      edges.push(e);
      for (let gi = Math.floor((Math.min(a[0], c[0]) - 1) / G); gi <= Math.floor((Math.max(a[0], c[0]) + 1) / G); gi++)
        for (let gj = Math.floor((Math.min(a[1], c[1]) - 1) / G); gj <= Math.floor((Math.max(a[1], c[1]) + 1) / G); gj++) {
          const k = gk(gi, gj); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(e);
        }
    }
  }
  return { edges, grid };
}
function nearEdges(F, x, z, r) {
  const out = new Set();
  for (let i = Math.floor((x - r) / G); i <= Math.floor((x + r) / G); i++)
    for (let j = Math.floor((z - r) / G); j <= Math.floor((z + r) / G); j++) for (const e of F.grid.get(gk(i, j)) || []) out.add(e);
  return out;
}

/**
 * Snap the shops to their walls.
 * @param W the world (data.js buildWorld)
 * @param data { pois: [...] } from data/shops.json
 * @returns plan { list: [entry], placed, dropped: {reason: n}, claimEdge(ax, az, bx, bz, nx, nz) -> [entry] | null }
 *   entry: { id, name, kind, cat, brand, x, z (the POI), sx, sz (on the wall), nx, nz (out), edge, t, bay: [row, bay] | null,
 *            claimed, edgeT, wall (buildings.js) }
 */
export function planShops(W, data, opts = {}) {
  const F = frontEdges(W);
  const pois = (data && data.pois ? data.pois : []).slice();
  // named buildings with no shop record of their own (Rowes Arcade, the old pubs ...)
  const have = new Set(pois.map(p => (p.name || '').toLowerCase()));
  for (const b of W.buildings || []) {
    if (!b.play || !b.name || !b.poly) continue;
    for (const [rx, label, kind] of NAMED) {
      if (!rx.test(b.name) || have.has(label.toLowerCase()) || have.has(b.name.toLowerCase())) continue;
      const ring = b.poly[0]; let x = 0, z = 0; for (const p of ring) { x += p[0] / ring.length; z += p[1] / ring.length; }
      pois.push({ id: 'b' + b.id, t: 'b', name: label, cat: 'building=' + (b.kind || 'yes'), kind, sub: '', brand: '', street: '', x, z, poly: ring, bid: b.id });
      have.add(label.toLowerCase());
    }
  }
  const list = [], dropped = {};
  const drop = r => { dropped[r] = (dropped[r] || 0) + 1; };
  // arcades and outlines first (they take a whole entrance), then by id: deterministic
  pois.sort((a, b) => (b.kind === 'arcade') - (a.kind === 'arcade') || (b.poly ? 1 : 0) - (a.poly ? 1 : 0) || String(a.id).localeCompare(String(b.id)));
  for (const p of pois) {
    const K = KINDS[p.kind] || KINDS.generic;
    if (W.playable && !W.playable(p.x, p.z)) { drop('outside play'); continue; }
    const maxD = p.poly ? 45 : p.kind === 'atm' ? 14 : 22;
    const inside = W.surfaceAt(p.x, p.z) === 6;
    let best = null, bs = Infinity, mouth = null;
    for (const e of nearEdges(F, p.x, p.z, maxD)) {
      if (p.bid && e.bid !== p.bid) continue;
      if (p.poly) {                                    // an outline: the wall its outline meets (an arcade's mouth on the street)
        let dmin = Infinity;
        for (const v of p.poly) { const tt = Math.min(e.L, Math.max(0, (v[0] - e.ax) * e.ux + (v[1] - e.az) * e.uz)); dmin = Math.min(dmin, Math.hypot(v[0] - e.ax - e.ux * tt, v[1] - e.az - e.uz * tt)); }
        if (dmin > 6) continue;
        const s = dmin + (W.surfaceAt(e.mx + e.nx * 3, e.mz + e.nz * 3) === 12 ? -3 : 0) + Math.hypot(e.mx - p.x, e.mz - p.z) * 0.02;
        if (s < bs) {
          bs = s; best = e;
          let ax = 0, n = 0;
          for (const v of p.poly) { const tt = (v[0] - e.ax) * e.ux + (v[1] - e.az) * e.uz; if (tt >= -1 && tt <= e.L + 1 && Math.abs((v[0] - e.ax) * e.nx + (v[1] - e.az) * e.nz) < dmin + 1.5) { ax += tt; n++; } }
          mouth = n ? ax / n : e.L / 2;
        }
        continue;
      }
      const vx = p.x - e.ax, vz = p.z - e.az;
      let t = vx * e.ux + vz * e.uz; t = t < 0 ? 0 : t > e.L ? e.L : t;
      const fx = e.ax + e.ux * t, fz = e.az + e.uz * t, d = Math.hypot(p.x - fx, p.z - fz);
      if (d > maxD) continue;
      let s = d;
      // a shop mapped out on the footpath belongs to the wall that faces it
      if (!inside && (p.x - fx) * e.nx + (p.z - fz) * e.nz < -0.5) s += 8;
      // an outline (an arcade, a named pub): its own street face, not a neighbour's
      if (p.poly && ringDist(p.poly, e.mx, e.mz) > 4) s += 30;
      if (s < bs) { bs = s; best = e; }
    }
    if (!best) { drop(inside ? 'deep inside a building' : 'no street wall near'); continue; }
    const e = best, lo = Math.min(2, e.L / 2), hi = Math.max(e.L - 2, e.L / 2);
    let t0 = (p.x - e.ax) * e.ux + (p.z - e.az) * e.uz;
    if (p.poly) t0 = mouth ?? e.L / 2;                                // (an outline's entrance: where it meets the wall)
    t0 = Math.min(hi, Math.max(lo, t0));
    const gap = K.big ? 6 : 4.2;
    let t = null, faced = false;
    for (const off of [0, gap, -gap, 2 * gap, -2 * gap]) {
      const tt = t0 + off;
      if (tt < lo - 1e-6 || tt > hi + 1e-6) continue;
      // the shop's own bay must face the street too (a long wall can run on past a garden or a forecourt)
      const px = e.ax + e.ux * tt, pz = e.az + e.uz * tt;
      if (!p.poly && Math.hypot(px - p.x, pz - p.z) > maxD + 1) continue;   // (sliding along the wall stays near its point)
      if (!FRONT.has(W.surfaceAt(px + e.nx * 3, pz + e.nz * 3)) || NOT_NEAR.has(W.surfaceAt(px + e.nx * 1.5, pz + e.nz * 1.5))) continue;
      faced = true;
      if (e.used.every(u => Math.abs(u - tt) >= gap)) { t = tt; break; }
    }
    if (t === null) { drop(faced ? 'bay taken' : 'faces no street'); continue; }
    e.used.push(t);
    let bay = null;
    if (K.bay) {
      const bays = baysOf(K.bay);
      if (bays.length) bay = bays[hashStr(String(p.id)) % bays.length];
    }
    list.push({ id: p.id, name: p.name || '', kind: p.kind, cat: p.cat, brand: p.brand || '', design: p.design || null, street: p.street || '', x: p.x, z: p.z, outline: !!p.poly,
      sx: e.ax + e.ux * t, sz: e.az + e.uz * t, nx: e.nx, nz: e.nz, ux: e.ux, uz: e.uz, edge: e.i, t, bay, claimed: false, edgeT: 0, wall: null });
  }
  // lookup for buildings.js
  const sg = new Map();
  for (const s of list) { const k = gk(Math.floor(s.sx / G), Math.floor(s.sz / G)); let l = sg.get(k); if (!l) sg.set(k, l = []); l.push(s); }
  function claimEdge(ax, az, bx, bz, nx, nz) {
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 1e-3) return null;
    const ux = dx / L, uz = dz / L;
    let out = null;
    const x0 = Math.min(ax, bx) - 2, x1 = Math.max(ax, bx) + 2, z0 = Math.min(az, bz) - 2, z1 = Math.max(az, bz) + 2;
    for (let i = Math.floor(x0 / G); i <= Math.floor(x1 / G); i++) for (let j = Math.floor(z0 / G); j <= Math.floor(z1 / G); j++) {
      for (const s of sg.get(gk(i, j)) || []) {
        if (s.claimed || s.nx * nx + s.nz * nz < 0.8) continue;
        const vx = s.sx - ax, vz = s.sz - az, along = vx * ux + vz * uz, off = Math.abs(vx * uz - vz * ux);
        if (off > 1.5 || along < -0.6 || along > L + 0.6) continue;
        s.claimed = true; s.edgeT = Math.min(Math.max(along, Math.min(2, L / 2)), Math.max(L - 2, L / 2));
        (out ||= []).push(s);
      }
    }
    return out;
  }
  return { list, placed: list.length, dropped, frontEdges: F.edges.length, claimEdge, pois: pois.length };
}

// ------------------------------------------------------------------ dressing
const DRESS = {
  // café set: a round table, two chairs facing across it (along the wall)
  seat(B, x, z, ux, uz, gy, R) {
    const top = R() < 0.5 ? swUV(SW.white) : swUV(SW.charcoal), frame = swUV(SW.black), chair = swUV([SW.timber, SW.charcoal, SW.white, SW.steel][Math.floor(R() * 4)]);
    B.add(kcyl(top, 0.36, 0.36, 0.03, x, gy + 0.72, z, 10));
    B.add(kcyl(frame, 0.025, 0.025, 0.72, x, gy, z, 5));
    B.add(kcyl(frame, 0.2, 0.22, 0.02, x, gy, z, 8));
    const ry = Math.atan2(ux, uz);
    const nx = -uz, nz = ux;
    for (const s of [-1, 1]) {
      const cx = x + ux * 0.62 * s, cz = z + uz * 0.62 * s;
      B.add(kbox(chair, 0.42, 0.04, 0.42, cx, gy + 0.44, cz, ry));
      B.add(kbox(chair, 0.42, 0.42, 0.04, cx + ux * 0.2 * s, gy + 0.48, cz + uz * 0.2 * s, ry));
      for (const a of [-0.18, 0.18]) for (const b of [-0.18, 0.18])                  // four thin legs
        B.add(kbox(frame, 0.03, 0.44, 0.03, cx + ux * a + nx * b, gy, cz + uz * a + nz * b, ry));
    }
  },
  umbrella(B, x, z, gy, R) {
    const can = swUV(R() < 0.45 ? SW[STRIPES[Math.floor(R() * STRIPES.length)]] : [SW.umbWhite, SW.umbNavy, SW.umbSage, SW.umbCharcoal, SW.canvas][Math.floor(R() * 5)]);
    B.add(kcyl(swUV(SW.timber), 0.025, 0.025, 2.35, x, gy, z, 5));
    B.add(kcone(can, 1.25, 0.45, x, gy + 2.05, z, 8), 'kitS');
    B.add(kcone(can, 1.25, 0.0001, x, gy + 2.05, z, 8));            // (the underside: a flat disc of the same canvas)
  },
  // A-frame chalkboard: two boards leaning together, 0.6 x 0.9
  board(B, x, z, nx, nz, gy, cell) {
    const r = swUV(SW[cell] ?? SW.chalkSpecials), ux = -nz, uz = nx, w = 0.3, s = 0.17;
    for (const k of [1, -1]) {                                          // (each board's lettered face outward: not mirrored)
      const bx = x + nx * s * k, bz = z + nz * s * k;
      B.add(kslope(r, bx - ux * w * k, gy, bz - uz * w * k, bx + ux * w * k, bz + uz * w * k, -nx * s * k, 0.88, -nz * s * k));
    }
  },
  fan(B, x, z, y, R) {                                                  // an outdoor ceiling fan under the awning
    const r = swUV(SW.white);
    B.add(kcyl(swUV(SW.steel), 0.015, 0.015, 0.3, x, y - 0.3, z, 4));
    B.add(kcyl(r, 0.12, 0.1, 0.12, x, y - 0.42, z, 8));
    const a0 = R() * Math.PI;
    for (let k = 0; k < 3; k++) { const a = a0 + k * Math.PI * 2 / 3; B.add(kbox(swUV(SW.fanBlade), 0.6, 0.012, 0.11, x + Math.cos(a) * 0.4, y - 0.37, z - Math.sin(a) * 0.4, a)); }
  },
  produce(B, x, z, nx, nz, gy) {                                        // a grocer's tiered crates of fruit and veg
    const ux = -nz, uz = nx, ry = Math.atan2(ux, uz) + Math.PI / 2, cells = ['apples', 'oranges', 'bananas', 'greens', 'fruitMix'];
    B.add(kbox(swUV(SW.timber), 1.6, 0.55, 0.7, x, gy, z, ry));
    for (let k = 0; k < 4; k++) {
      const px = x + ux * (k - 1.5) * 0.4, pz = z + uz * (k - 1.5) * 0.4;
      B.add(kbox(swUV(SW.crates), 0.38, 0.14, 0.32, px - nx * 0.15, gy + 0.55, pz - nz * 0.15, ry));
      B.add(kflat(swUV(SW[cells[k % cells.length]]), 0.36, 0.3, px - nx * 0.15, gy + 0.695, pz - nz * 0.15, ry));
      B.add(kbox(swUV(SW.crates), 0.38, 0.14, 0.32, px + nx * 0.2, gy + 0.4, pz + nz * 0.2, ry));
      B.add(kflat(swUV(SW[cells[(k + 2) % cells.length]]), 0.36, 0.3, px + nx * 0.2, gy + 0.545, pz + nz * 0.2, ry));
    }
  },
  paper(B, x, z, nx, nz, gy) {                                          // newsagent's paper stand: a wire rack with today's front page
    const ry = Math.atan2(nx, nz);
    B.add(kbox(swUV(SW.galv), 0.62, 0.95, 0.36, x, gy, z, ry));
    B.add(kquad(swUV(SW.paper), 0.56, 0.5, x + nx * 0.185, gy + 0.62, z + nz * 0.185, nx, nz));
    B.add(kquad(swUV(SW.mags), 0.56, 0.32, x + nx * 0.185, gy + 0.22, z + nz * 0.185, nx, nz));
  },
  atm(B, x, z, nx, nz, gy) {                                            // an ATM set in the shop wall
    const ry = Math.atan2(nx, nz);
    B.add(kbox(swUV(SW.atmFace), 0.78, 1.75, 0.22, x + nx * 0.11, gy, z + nz * 0.11, ry));
    B.add(kquad(swUV(SW.atmScreen), 0.5, 0.5, x + nx * 0.225, gy + 1.28, z + nz * 0.225, nx, nz));
    B.add(kbox(swUV(SW.steel), 0.6, 0.06, 0.22, x + nx * 0.3, gy + 0.98, z + nz * 0.3, ry));
  },
  leaner(B, x, z, gy) {                                                 // a bar leaner (tall table)
    B.add(kcyl(swUV(SW.timber), 0.32, 0.32, 0.04, x, gy + 1.06, z, 10));
    B.add(kcyl(swUV(SW.black), 0.03, 0.03, 1.06, x, gy, z, 5));
    B.add(kcyl(swUV(SW.black), 0.22, 0.24, 0.03, x, gy, z, 8));
  },
  flowers(B, x, z, nx, nz, gy) {                                        // florist's buckets on a stepped stand
    const ux = -nz, uz = nx, ry = Math.atan2(ux, uz) + Math.PI / 2;
    B.add(kbox(swUV(SW.galv), 1.4, 0.35, 0.6, x, gy, z, ry));
    for (let k = 0; k < 5; k++) {
      const px = x + ux * (k - 2) * 0.27, pz = z + uz * (k - 2) * 0.27;
      B.add(kcyl(swUV(SW.galv), 0.12, 0.1, 0.28, px, gy + 0.35, pz, 6));
      B.add(kcyl(swUV(SW.flowers), 0.17, 0.12, 0.2, px, gy + 0.63, pz, 6));
    }
  },
  cards(B, x, z, gy) {                                                  // a postcard spinner
    B.add(kcyl(swUV(SW.steel), 0.02, 0.02, 1.7, x, gy, z, 4));
    B.add(kcyl(swUV(SW.postcards), 0.24, 0.24, 1.0, x, gy + 0.6, z, 6, true));
  },
};

/** the footpath out from wall point (x, z) along (nx, nz): metres of paved, open ground before a kerb / wall / garden */
function depthOut(W, col, x, z, nx, nz, max = 9) {
  let d = 0.3;
  for (; d < max; d += 0.25) {
    const px = x + nx * d, pz = z + nz * d;
    if (!PAVED.has(W.surfaceAt(px, pz))) break;
    if (col && col.pointBlocked(px, W.groundY(px, pz) + 0.6, pz)) break;
  }
  return d - 0.3;
}

/**
 * Hang the names and dress the footpaths.
 * ctx: { W, plan, col, decor (decor.js api), spill (buildings.js shopSpill), crossings, stops }
 * -> { batch: KitBatch, signs, stats, items: [{ kind, x, z, r }] }   (the caller builds the material and flushes the batch)
 */
export function buildShops(ctx) {
  const { W, plan, col, decor } = ctx;
  const stats = { signs: 0, blades: 0, facadeSigns: 0, decals: 0, openSigns: 0, vinyl: 0, seats: 0, umbrellas: 0, boards: 0, fans: 0, produce: 0, papers: 0, atms: 0, leaners: 0, flowers: 0, cards: 0,
    genericDressed: 0, rejected: {} };
  const items = [];
  const B = new KitBatch({ shadows: false });
  const rej = k => { stats.rejected[k] = (stats.rejected[k] || 0) + 1; };
  // things to keep clear of: crossing ends, bus stops
  const keep = [];
  for (const c of W.crossings || []) keep.push([c.a[0], c.a[1], 2.2], [c.b[0], c.b[1], 2.2]);
  for (const p of W.pointsOf ? W.pointsOf('busstop') : []) keep.push([p.x, p.z, 7]);
  const KG = 16, kgrid = new Map();
  for (const k of keep) { const key = gk(Math.floor(k[0] / KG), Math.floor(k[1] / KG)); let l = kgrid.get(key); if (!l) kgrid.set(key, l = []); l.push(k); }
  const nearKeep = (x, z, r) => {
    for (let i = Math.floor((x - 8) / KG); i <= Math.floor((x + 8) / KG); i++) for (let j = Math.floor((z - 8) / KG); j <= Math.floor((z + 8) / KG); j++)
      for (const k of kgrid.get(gk(i, j)) || []) if (Math.hypot(k[0] - x, k[1] - z) < k[2] + r) return true;
    return false;
  };
  const mine = [];                                    // our own items (no two overlap)
  const MG = new Map();
  const mineHit = (x, z, r) => {
    for (let i = Math.floor((x - 3) / 8); i <= Math.floor((x + 3) / 8); i++) for (let j = Math.floor((z - 3) / 8); j <= Math.floor((z + 3) / 8); j++)
      for (const o of MG.get(gk(i, j)) || []) if (Math.hypot(o.x - x, o.z - z) < o.r + r) return true;
    return false;
  };
  const claim = (kind, x, z, r) => { const o = { kind, x, z, r }; mine.push(o); items.push(o); const k = gk(Math.floor(x / 8), Math.floor(z / 8)); let l = MG.get(k); if (!l) MG.set(k, l = []); l.push(o); };
  const _h = {};
  /** can a thing of radius r stand at (x, z)? */
  function ok(x, z, r, why = true) {
    const pts = [[x, z], [x + r, z], [x - r, z], [x, z + r], [x, z - r]];
    for (const [px, pz] of pts) if (!PAVED.has(W.surfaceAt(px, pz))) { if (why) rej('ground'); return false; }
    for (const [px, pz] of pts) if (col && col.pointBlocked(px, W.groundY(px, pz) + 0.5, pz)) { if (why) rej('collider'); return false; }
    if (decor && !decor.free(x, z, r)) { if (why) rej('decor'); return false; }
    // (a landmark's own layout - King George Square, the Wheel, the Arbour - stays as it is; in the Queen St Mall the
    //  shops keep their tables along their own windows: decor lays out the Mall's middle)
    const zone = decor && decor.excluded ? decor.excluded(x, z) : null;
    if (zone && zone !== 'mall') { if (why) rej('landmark zone'); return false; }
    if (nearKeep(x, z, r)) { if (why) rej('crossing/stop'); return false; }
    if (!offKerb(decor, x, z, r, 0.4)) { if (why) rej('kerb'); return false; }
    if (mineHit(x, z, r)) { if (why) rej('own'); return false; }
    // the crowd's footway lines stay clear (peds.js marks a walled footway as indoor and stops using it)
    const h = W.nearestRoad(x, z, r + 0.9, false, _h);
    if (h && h.road && PED_TYPES.has(h.road.hw) && h.dist < r + 0.9) { if (why) rej('footway'); return false; }
    return true;
  }
  const gyAt = (x, z) => W.groundY(x, z);
  /** room for an umbrella's canopy (radius r at ~2.2 m): no wall, tree, pole or sign there */
  function canopyClear(x, z, gy, r) {
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (W.surfaceAt(px, pz) === 6 || (col && col.pointBlocked(px, gy + 2.2, pz))) return false;
    }
    return !(col && col.pointBlocked(x, gy + 2.2, z)) && (!decor || decor.free(x, z, r - 0.4));
  }

  // ---------------- signs
  let signs = 0;
  const placed = plan.list.filter(s => s.claimed && s.wall);
  for (const s of placed) {
    const K = KINDS[s.kind] || KINDS.generic;
    if (K.nosign || !s.name) continue;
    s.signIndex = kitReserve({ text: s.name.length > 34 ? s.name.slice(0, 33) + '…' : s.name, kind: s.kind, design: s.design, seed: hashStr(String(s.id)) });
    if (s.signIndex >= 0) signs++;
  }
  stats.unplaced = plan.list.length - placed.length;

  // ---------------- each real shop
  for (const s of placed) {
    const K = KINDS[s.kind] || KINDS.generic, w = s.wall, R = rngOf(String(s.id));
    const nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz, gy0 = gyAt(w.x + nx, w.z + nz);
    // the name, on a sign shaped by its design
    const uv = s.signIndex !== undefined ? signUV(s.signIndex) : null;
    if (uv) {
      hangSign(s, K, w, uv, kitSignSpec(s.signIndex) || {}, R);
      stats.signs++;
    }
    decals(s, K, w, uv ? kitSignSpec(s.signIndex) : null, R);
    dressShop(K, s.kind, w, R, gy0, true);
  }

  /** the sign hardware: a lightbox or flush letters over the window / on the awning fascia, lightbox blades, and a pub's
   *  name painted big up on its facade with gooseneck lamps over it */
  function hangSign(s, K, w, uv, spec, R) {
    const nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz, ry = Math.atan2(nx, nz), add = g => B.add(g, 'kit', w.x, w.z);
    const big = !!K.big, sw = big ? 4.4 : 2.2, sh = sw / 4;
    // (keep the whole sign on its wall: slide it along to fit)
    const hw = Math.min(sw, w.len - 0.4) / 2, tc = w.len > 2 * hw + 0.4 ? Math.min(w.len - hw - 0.2, Math.max(hw + 0.2, w.t)) : w.len / 2;
    w.x += ux * (tc - w.t); w.z += uz * (tc - w.t); w.t = tc;
    const W0 = Math.min(sw, w.len - 0.4);
    const flush = spec.shape === 'letters' || spec.shape === 'heritage' || spec.shape === 'painted' || spec.shape === 'chalk';
    const frame = spec.bg && lum(spec.bg) > 0.75 ? SW.white : spec.shape === 'neon' || (spec.bg && lum(spec.bg) < 0.12) ? SW.black : SW.charcoal;
    // a blade: a two-faced lightbox on a rail, hung across the footpath (its faces along the street)
    const blade = (bx, bz, by, armX, armZ) => {
      add(kbox(swUV(frame), 1.0, 0.27, 0.07, bx, by - 0.135, bz, Math.atan2(ux, uz)));
      for (const k of [1, -1]) add(kquad(uv, 0.97, 0.25, bx + ux * 0.036 * k, by - 0.135, bz + uz * 0.036 * k, ux * k, uz * k));
      add(kbox(swUV(SW.black), 1.08, 0.03, 0.03, bx, by + 0.0, bz, Math.atan2(ux, uz)));
      if (armX !== undefined) add(kbox(swUV(SW.steel), 0.04, 0.04, 0.5, armX, by, armZ, ry));
      stats.blades++;
    };
    if (w.awning > 0) {                                                // on the awning's fascia, over the old sign slot
      add(kquad(uv, W0, sh * (big ? 0.85 : 0.95), w.x + nx * (w.awning + 0.03), 3.99, w.z + nz * (w.awning + 0.03), nx, nz));
      if (!big && (w.awning >= 2.2 || (spec.blade && w.awning >= 1.5))) {   // and a lightbox blade hanging under it
        const bx = w.x + nx * (w.awning * 0.55) + ux * 1.2, bz = w.z + nz * (w.awning * 0.55) + uz * 1.2;
        blade(bx, bz, 3.45);
        add(kbox(swUV(SW.black), 0.02, 0.3, 0.02, bx, 3.45, bz));
      }
    } else {
      const y = Math.max(2.6, w.shopTop) + (big ? 0.7 : 0.45);
      if (flush) {                                                     // painted / channel letters flat on the facade
        add(kquad(uv, W0, sh, w.x + nx * 0.03, y, w.z + nz * 0.03, nx, nz));
      } else {                                                         // a lightbox box over the window
        add(kbox(swUV(frame), W0 + 0.08, sh + 0.08, 0.16, w.x + nx * 0.08, y - (sh + 0.08) / 2, w.z + nz * 0.08, ry));
        add(kquad(uv, W0, sh, w.x + nx * 0.165, y, w.z + nz * 0.165, nx, nz));
      }
      if (!big && w.len > 3 && (spec.blade || R() < 0.3)) {          // a projecting blade off the wall
        blade(w.x + nx * 0.8 + ux * 1.6, w.z + nz * 0.8 + uz * 1.6, y - 0.05, w.x + nx * 0.3 + ux * 1.6, w.z + nz * 0.3 + uz * 1.6);
      }
    }
    // a pub's name painted big up on its facade, gooseneck lamps over it (an old hotel's signwriting)
    const floor = Math.max(w.shopTop || 0, 4.2);
    // (on the parapet, along the roofline as the old hotels have it: low buildings only, clear of the upper windows' heads)
    if (!big && (spec.shape === 'heritage' || s.kind === 'pub') && (w.top || 0) >= 7.5 && w.top <= 18 && w.len >= 4) {
      const pw = Math.min(w.len - 0.8, 4.8), ph = pw / 4, py = w.top - 0.12 - ph / 2;
      if (py - ph / 2 > floor + 1.2) {
        add(kquad(uv, pw, ph, w.x + nx * 0.025, py, w.z + nz * 0.025, nx, nz));
        for (const k of [-0.33, 0, 0.33]) {
          const lx = w.x + ux * pw * k, lz = w.z + uz * pw * k, ly = py + ph / 2 + 0.02;
          add(kbox(swUV(SW.black), 0.03, 0.03, 0.42, lx + nx * 0.2, ly, lz + nz * 0.2, ry));
          add(kcone(swUV(SW.black), 0.09, 0.1, lx + nx * 0.4, ly - 0.1, lz + nz * 0.4, 8));
          add(kcyl(swUV(SW.lampHead), 0.07, 0.07, 0.01, lx + nx * 0.4, ly - 0.105, lz + nz * 0.4, 8));
        }
        stats.facadeSigns++;
      }
    }
  }
  /** window decals on the shop's glass (SHOP_INSET behind the facade line): an OPEN sign, the hours, payment stickers,
   *  a vinyl band in the sign's colour. Not on arcades / cinemas (their entrance) or ATMs. */
  function decals(s, K, w, spec, R) {
    if (K.big || K.nosign || w.len < 3) return;
    const nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz, add = g => B.add(g, 'kit', w.x, w.z);
    const gx = w.x - nx * 0.28, gz = w.z - nz * 0.28, hw = Math.min(1.9, w.len / 2 - 0.3);
    const at = (along, y, ww, hh, cell) => add(kquad(swUV(cell), ww, hh, gx + ux * along, y, gz + uz * along, nx, nz));
    if (OPEN_KINDS.has(s.kind) && R() < 0.75) { at(-hw * 0.55, 1.75, 0.5, 0.26, SW.openNeon); stats.openSigns++; }
    at(hw - 0.25, 1.35, 0.16, 0.22, SW.hours);
    if (R() < 0.6) at(hw - 0.25, 1.1, 0.16, 0.16, SW.payDecal);
    if (spec && (spec.brand || R() < 0.45)) {                          // the vinyl band across the glass
      const c = spec.accent && spec.accent[0] && spec.accent[0] !== spec.bg ? spec.accent[0] : spec.bg || '#c8281e';
      at(-0.15, 1.02, Math.max(0.8, 2 * hw - 0.6), 0.11, SW[nearestVinyl(c)]);
      stats.vinyl++;
    }
    stats.decals++;
  }

  // ---------------- generic shop bays (the atlas's own kinds): a share of the same street dressing
  const near = (x, z, r) => { for (const s of placed) if (Math.abs(s.sx - x) < r && Math.abs(s.sz - z) < r) return true; return false; };
  const seen = new Set();
  for (const sp of ctx.spill || []) {
    const g = GENERIC[sp.kind]; if (!g) continue;
    const mx = (sp.x0 + sp.x1) / 2, mz = (sp.z0 + sp.z1) / 2, key = Math.round(mx) + ',' + Math.round(mz);
    if (seen.has(key)) continue; seen.add(key);
    const R = rngOf('g' + key);
    if (R() > g[1] || near(mx, mz, 6)) continue;
    const len = Math.hypot(sp.x1 - sp.x0, sp.z1 - sp.z0); if (len < 2) continue;
    const ux = (sp.x1 - sp.x0) / len, uz = (sp.z1 - sp.z0) / len;
    // the bay sits SHOP_INSET (0.3 m) behind the facade line: the wall point for the dressing is on the facade line
    const w = { x: mx + sp.nx * 0.3, z: mz + sp.nz * 0.3, nx: sp.nx, nz: sp.nz, dx: ux, dz: uz, len: Math.max(len, 4), awning: sp.aw || 0, shopTop: 4.5 };
    if (dressShop(KINDS[g[0]], g[0], w, R, gyAt(w.x + w.nx, w.z + w.nz), false)) stats.genericDressed++;
  }

  function dressShop(K, kind, w, R, gy, real) {
    const nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz;
    const depth = depthOut(W, col, w.x, w.z, nx, nz);
    const room = depth - 1.8;                                          // what may be used, leaving 1.8 m to the kerb
    let did = false;
    const at = (along, out) => [w.x + ux * along + nx * out, w.z + uz * along + nz * out];
    // ATM in the wall, beside the door
    if (K.atm && (real || R() < 0.6)) {
      for (const along of [-1.5, 1.5, 0]) {
        const [x, z] = at(along, 0.15);
        if (Math.abs(along) > w.len / 2 - 0.4 && w.len > 1) continue;
        if (ok(x + nx * 0.4, z + nz * 0.4, 0.35, false)) { DRESS.atm(B, x - nx * 0.15, z - nz * 0.15, nx, nz, gyAt(x + nx * 0.4, z + nz * 0.4)); claim('atm', x + nx * 0.4, z + nz * 0.4, 0.4); stats.atms++; did = true; break; }
      }
    }
    // outdoor fans under cafe / pub awnings
    if (K.fan && w.awning >= 2.2 && R() < (real ? 0.7 : 0.3)) {
      for (const along of [-1.1, 1.1]) { const [x, z] = at(along, w.awning * 0.5); DRESS.fan(B, x, z, 3.9, R); stats.fans++; }
      did = true;
    }
    // cafe seating along the window
    const seatP = K.seat === undefined ? 0 : K.seat === 1 ? 1 : K.seat;
    // (no awning: the first row sits 1.35 m out, so an umbrella's canopy clears the shop wall)
    const out0 = w.awning ? 0.95 : 1.35;
    if (seatP && R() < (real ? seatP : seatP * 0.6) && room >= out0 + 0.55) {
      const rows = room >= out0 + 2.2 ? 2 : 1;
      let n = 0;
      for (let row = 0; row < rows && n < (real ? 4 : 2); row++) for (const along of [-1.4, 1.4, 0]) {
        if (Math.abs(along) > w.len / 2 + 1 || n >= (real ? 4 : 2)) continue;
        const [x, z] = at(along, out0 + row * 1.6);
        if (!ok(x, z, 0.75, n === 0)) continue;
        const umb = !w.awning && row === 0 && R() < 0.75 && canopyClear(x, z, gyAt(x, z), 1.3);
        DRESS.seat(B, x, z, ux, uz, gyAt(x, z), R); claim('seat', x, z, 0.75); stats.seats++; n++;
        if (umb) { DRESS.umbrella(B, x, z, gyAt(x, z), R); stats.umbrellas++; }
        if (col) col.addCircle(x, z, 0.55, 0.8);
      }
      if (n) did = true;
    }
    if (K.leaner && room >= 1.2 && R() < (real ? 0.8 : 0.4)) {
      let n = 0;
      for (const along of [-1.3, 1.3]) {
        const [x, z] = at(along, 0.75);
        if (!ok(x, z, 0.45, n === 0)) continue;
        DRESS.leaner(B, x, z, gyAt(x, z)); claim('leaner', x, z, 0.45); if (col) col.addCircle(x, z, 0.35, 1.1); stats.leaners++; n++;
      }
      if (n) did = true;
    }
    if (K.produce && room >= 1.0) {
      const [x, z] = at(R() < 0.5 ? -0.9 : 0.9, 0.55);
      if (ok(x, z, 0.85)) { DRESS.produce(B, x, z, nx, nz, gyAt(x, z)); claim('produce', x, z, 0.85); if (col) col.addCircle(x, z, 0.7, 0.9); stats.produce++; did = true; }
    }
    if (K.paper && room >= 0.6 && (real || R() < 0.7)) {
      const [x, z] = at(1.7, 0.4);
      if (ok(x, z, 0.4)) { DRESS.paper(B, x, z, nx, nz, gyAt(x, z)); claim('paper', x, z, 0.4); if (col) col.addCircle(x, z, 0.32, 1.0); stats.papers++; did = true; }
    }
    if (K.flowers && room >= 0.9) {
      const [x, z] = at(-1, 0.5);
      if (ok(x, z, 0.75)) { DRESS.flowers(B, x, z, nx, nz, gyAt(x, z)); claim('flowers', x, z, 0.75); if (col) col.addCircle(x, z, 0.6, 0.9); stats.flowers++; did = true; }
    }
    if (K.cards && room >= 0.6) {
      const [x, z] = at(1.6, 0.45);
      if (ok(x, z, 0.35)) { DRESS.cards(B, x, z, gyAt(x, z)); claim('cards', x, z, 0.35); if (col) col.addCircle(x, z, 0.28, 1.7); stats.cards++; did = true; }
    }
    if (K.board && room >= 0.5 && R() < (real ? 0.75 : 0.5)) {
      for (const along of [2.1, -2.1]) {
        const [x, z] = at(along, 0.55);
        if (!ok(x, z, 0.35, false)) continue;
        DRESS.board(B, x, z, ux, uz, gyAt(x, z), K.board[Math.floor(R() * K.board.length)]); claim('board', x, z, 0.35); if (col) col.addCircle(x, z, 0.28, 0.9); stats.boards++; did = true;
        break;
      }
    }
    return did;
  }

  return { batch: B, signs, stats, items, placed: placed.length };
}

const OPEN_KINDS = new Set(['cafe', 'convenience', 'kebab', 'bar', 'newsagent', 'phone', 'bottleo', 'barber', 'fastfood', 'bakery', 'juice', 'bubbletea', 'gelato', 'sushi', 'grocer', 'souvenir']);
const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
function lum(h) { if (!/^#[0-9a-f]{6}$/i.test(h)) return 0.5; const [r, g, b] = hexRgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; }
/** the vinyl band swatch nearest a sign colour */
export function nearestVinyl(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return 'vinylBlack';
  const [r, g, b] = hexRgb(hex); let best = 'vinylBlack', bd = Infinity;
  for (const [k, v] of Object.entries(VINYL)) { const [r2, g2, b2] = hexRgb(v), d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2; if (d < bd) { bd = d; best = k; } }
  return best;
}

function rngOf(str) {
  let a = hashStr(str) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
