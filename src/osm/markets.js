// Phase 6A: Brisbane's markets, on their real days and hours.
//   Collective Markets South Bank   Stanley St Plaza          Fri 5-10 pm, Sat 10 am-10 pm, Sun 9 am-4 pm   striped stalls, fairy lights
//   Jan Powers Farmers Markets      Reddacliff Place (top of  Wed 8 am-6 pm                                    white gazebos: produce,
//                                   the Queen St Mall)                                                         bread, flowers, honey
//   Riverside Markets               the riverwalk by the      Sun 8 am-3 pm                                    craft, food, plants
//                                   Riverside Centre, Eagle St
// The game has no weekday of its own: the day the game starts on is today's (the computer's clock), and it moves on at
// each game midnight; ?dow=0..6 (0 = Sunday) or __game.markets.setDay(d) picks one.
//
// Stalls: 3 m gazebos facing an aisle along a real footway (both sides), each with a table of its kind of stock and a
// canopy (stripes at South Bank, white at the farmers market, mixed at Riverside); strings of bulbs between them that
// glow after dark; a name board at each end. Each market is its own group of merged meshes (shopkit material: two or
// three draw calls), shown only while it's on. While a market is on and you're near: a stallholder behind every fourth
// stall, four at most (people.js Humans, idle, no shadow-map shadow, culled past 110 m), the crowd thicker round it (src/osm/peds.js spawn weight x3 within
// the market) and every stall front is a "window" the crowd stops at (src/npc/destinations.js). No stall collider
// exists until the game runs (so the crowd's footway graph is never cut by a stall), and they come and go with the market.
import * as THREE from '../../vendor/three/three.module.js';
import { offKerb } from './shops.js';
import { SW, STRIPES, hashStr, kitReserve, swUV, signUV, kbox, kcyl, kquad, kflat, kslope, KitBatch } from './shopkit.js';

export const MARKETS = [
  { id: 'southbank', name: 'Collective Markets', sub: 'South Bank', spine: { road: 'Stanley Street', hw: 'pedestrian', near: [-63, 1075] },
    off: 4.3, gap: 3.5, style: 'striped', lights: true, goods: ['craft', 'tshirts', 'jars', 'postcards', 'plants', 'breads', 'flowers', 'mags'],
    days: { 5: [17, 22], 6: [10, 22], 0: [9, 16] }, ground: [3, 4, 5, 11, 12] },
  { id: 'janpowers', name: 'Jan Powers Farmers Markets', sub: 'Reddacliff Place', spine: { pts: [[-86, 209], [-67, 229], [-44, 254], [-70, 277]] },
    off: 3.6, gap: 3.5, style: 'white', lights: false, goods: ['apples', 'oranges', 'greens', 'breads', 'jars', 'flowers', 'fruitMix', 'bananas', 'plants'],
    days: { 3: [8, 18] }, ground: [3, 4, 11, 12] },
  { id: 'riverside', name: 'Riverside Markets', sub: 'Eagle St', spine: { pts: [[661, -229], [678, -224], [685, -220], [688, -216], [721, -182]] },
    off: 3.4, gap: 3.5, style: 'mixed', lights: false, goods: ['craft', 'plants', 'jars', 'tshirts', 'postcards', 'breads', 'flowers'],
    days: { 0: [8, 15] }, ground: [3, 4, 11, 12] },
];
const DAY = 1440;

/** weekday (0 = Sunday) at game time `gameMinutes`, the game having started on weekday `startDow` */
export function gameDow(gameMinutes, startDow) { return (((startDow + Math.floor(gameMinutes / DAY)) % 7) + 7) % 7; }
/** is market m on, on weekday dow at hour h (0-24)? */
export function marketOpen(m, dow, h) { const d = m.days[dow]; return !!d && h >= d[0] && h < d[1]; }
/** the weekday the game starts on: ?dow=, else today */
export function startDay() {
  if (typeof location !== 'undefined') { const m = /[?&]dow=([0-6])(&|$)/.exec(location.search || ''); if (m) return +m[1]; }
  return new Date().getDay();
}
/** when market m is next on from (dow, hour): { dow, from, to, inDays } */
export function nextOpening(m, dow, h) {
  for (let k = 0; k < 8; k++) {
    const d = (dow + k) % 7, w = m.days[d];
    if (w && (k > 0 || h < w[1])) return { dow: d, from: w[0], to: w[1], inDays: k };
  }
  return null;
}

function spinePts(W, sp) {
  if (sp.pts) return sp.pts;
  let best = null, bd = Infinity;
  for (const r of W.roads || []) {
    if (r.name !== sp.road || (sp.hw && r.hw !== sp.hw)) continue;
    for (const p of r.pts) { const d = Math.hypot(p[0] - sp.near[0], p[1] - sp.near[1]); if (d < bd) { bd = d; best = r; } }
  }
  return best ? best.pts : [];
}

/**
 * Lay out the stalls (pure: Node tests use it).
 * ctx: { W, col, decor (decor.js api) } -> [{ id, name, stalls: [{ x, z, fx, fz (faces the aisle), ux, uz, goods }], spine, bb }]
 */
export function layoutMarkets(ctx) {
  const { W, col, decor } = ctx;
  const out = [];
  for (const m of MARKETS) {
    const pts = spinePts(W, m.spine);
    const stalls = [];
    const okGround = new Set(m.ground);
    const R = rng(hashStr(m.id));
    const free = (x, z) => {
      for (const [dx, dz] of [[0, 0], [1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [1.1, 1.1], [-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1]]) {
        const px = x + dx, pz = z + dz;
        if (!okGround.has(W.surfaceAt(px, pz))) return false;
        if (col && col.pointBlocked(px, W.groundY(px, pz) + 1, pz)) return false;
      }
      if (decor && !decor.free(x, z, 1.6)) return false;
      if (decor && decor.onRoad && !offKerb(decor, x, z, 1.6, 0.5)) return false;
      if (stalls.some(s => Math.hypot(s.x - x, s.z - z) < 3.3)) return false;
      return true;
    };
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 2) continue;
      const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L, nx = -uz, nz = ux;
      for (let s = m.gap / 2; s < L - 1; s += m.gap) {
        for (const side of [1, -1]) {
          const x = a[0] + ux * s + nx * m.off * side, z = a[1] + uz * s + nz * m.off * side;
          if (!free(x, z)) continue;
          stalls.push({ x, z, fx: -nx * side, fz: -nz * side, ux, uz, goods: m.goods[Math.floor(R() * m.goods.length)], seed: Math.floor(R() * 1e9) });
        }
      }
    }
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const s of stalls) { x0 = Math.min(x0, s.x); z0 = Math.min(z0, s.z); x1 = Math.max(x1, s.x); z1 = Math.max(z1, s.z); }
    out.push({ id: m.id, name: m.name, def: m, stalls, spine: pts, bb: stalls.length ? [x0 - 6, z0 - 6, x1 + 6, z1 + 6] : null });
  }
  return out;
}

// ------------------------------------------------------------------ geometry
export function stallGeo(B, s, style, R) {   // (also src/characters2026_world.js: the sausage sizzle gazebo)
  const { x, z, fx, fz } = s, ux = -fz, uz = fx, ry = Math.atan2(fx, fz);
  const gy = 0.12, hw = 1.5, hd = 1.2, eave = 2.3, peak = 2.85;
  const canopy = swUV(style === 'white' ? SW.umbWhite : style === 'striped' ? SW[STRIPES[Math.floor(R() * STRIPES.length)]]
    : R() < 0.5 ? SW[STRIPES[Math.floor(R() * STRIPES.length)]] : [SW.umbWhite, SW.canvas, SW.umbSage, SW.umbNavy][Math.floor(R() * 4)]);
  const leg = swUV(style === 'white' ? SW.white : SW.steel);
  const P = (a, b) => [x + ux * a + fx * b, z + uz * a + fz * b];   // a along the front, b towards the aisle
  for (const [a, b] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) { const [px, pz] = P(a, b); B.add(kcyl(leg, 0.035, 0.035, eave, px, gy, pz, 5), 'kit', x, z); }
  // the canopy: four sloping faces up to the ridge point
  const [cx, cz] = P(0, 0), c = [P(-hw, -hd), P(hw, -hd), P(hw, hd), P(-hw, hd)];
  for (let k = 0; k < 4; k++) {
    const p = c[k], q = c[(k + 1) % 4], mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
    // a triangle as a degenerate slope: base p-q at the eave, the top edge squeezed to the peak
    const g = kslope(canopy, p[0], gy + eave, p[1], q[0], q[1], (cx - mx), peak - eave, (cz - mz));
    // squeeze the top edge's two corners to the centre
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) > gy + eave + 0.01) pos.setXYZ(i, cx, gy + peak, cz);
    g.computeVertexNormals();
    B.add(g, 'kitS', x, z);
  }
  // valance along the front
  const [vx, vz] = P(0, hd + 0.005);
  B.add(kquad(canopy, hw * 2, 0.22, vx, gy + eave - 0.11, vz, fx, fz, true), 'kit', x, z);
  // the table, its cloth and the stock on it; a back cloth
  const [tx, tz] = P(0, hd - 0.45);
  B.add(kbox(swUV(SW.stallTable), 2.6, 0.78, 0.75, tx, gy, tz, ry), 'kit', x, z);
  B.add(kflat(swUV(SW[s.goods] ?? SW.craft), 2.5, 0.65, tx, gy + 0.785, tz, ry), 'kit', x, z);
  if (s.goods === 'plants' || s.goods === 'flowers' || s.goods === 'breads' || s.goods === 'jars')
    for (const a of [-0.8, 0, 0.8]) { const [px, pz] = P(a, hd - 0.45); B.add(kbox(swUV(SW[s.goods]), 0.45, 0.22, 0.45, px, gy + 0.78, pz, ry), 'kit', x, z); }
  const [bx, bz] = P(0, -hd + 0.02);
  B.add(kquad(swUV(R() < 0.5 ? SW.canvas : SW.umbWhite), hw * 2, 1.9, bx, gy + 1.2, bz, fx, fz, true), 'kit', x, z);
  // a crate or two behind
  const [kx, kz] = P(R() < 0.5 ? -0.9 : 0.9, -0.6);
  B.add(kbox(swUV(SW.crates), 0.5, 0.35, 0.4, kx, gy, kz, ry), 'kit', x, z);
}

function rng(seed) { let a = seed >>> 0 || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** reserve the markets' name boards in the sign atlas (call before any shop geometry) */
export function reserveMarketSigns() {
  return MARKETS.map(m => kitReserve({ text: m.name, kind: 'arcade', branded: false, seed: hashStr(m.id) }));
}

/**
 * Build the markets.
 * ctx: { W, col, decor, signs (reserveMarketSigns()), batchOnly (Node: no meshes) }
 * -> { list: [{ id, name, def, stalls, group, lights, open }], windows, stats, update(), attach(), focus(), setDay(), ... }
 */
export function buildMarkets(ctx) { return marketsFromLayout(layoutMarkets(ctx), ctx); }
/** the bake's side (src/stream/gamedata.js): where the markets' stalls went */
export function marketsLayout(MK) { return MK.list.map(m => ({ id: m.id, name: m.name, stalls: m.stalls, spine: m.spine, bb: m.bb })); }
/** the phone's side: the markets from that layout (their stalls, lights, signs and the runtime: buildMarkets' api) */
export function marketsFromData(layout, ctx) { return marketsFromLayout(layout.map(L => ({ ...L, def: MARKETS.find(m => m.id === L.id) })), ctx); }
function marketsFromLayout(layout, ctx) {
  const stats = { stalls: 0, byMarket: {} };
  const list = [];
  const signs = ctx.signs || [];
  layout.forEach((L, mi) => {
    const m = L.def, R = rng(hashStr(m.id + 'g'));
    const B = new KitBatch(), BL = new KitBatch();
    for (const s of L.stalls) stallGeo(B, s, m.style, rng(s.seed));
    // bulb strings across the aisle between facing stalls, and along each row
    if (m.lights) {
      const bulbs = swUV(SW.bulbs), lamp = swUV(SW.hatch);
      let k = 0;
      for (let i = 0; i < L.stalls.length; i++) for (let j = i + 1; j < L.stalls.length; j++) {
        const a = L.stalls[i], b = L.stalls[j], d = Math.hypot(a.x - b.x, a.z - b.z);
        // across the aisle only (facing stalls, level with each other), every other pair: a string that sags in the middle
        if (d < 3 || d > 11 || a.fx * b.fx + a.fz * b.fz > -0.8) continue;
        const ux = (b.x - a.x) / d, uz = (b.z - a.z) / d;
        if (Math.abs(ux * a.ux + uz * a.uz) > 0.25 || (k++ % 2)) continue;
        const x0 = a.x - a.fx * -1.2, z0 = a.z - a.fz * -1.2, x1 = b.x - b.fx * -1.2, z1 = b.z - b.fz * -1.2;   // (from the canopy fronts)
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, dd = Math.hypot(x1 - x0, z1 - z0);
        for (const [cx, cz] of [[(x0 + mx) / 2, (z0 + mz) / 2], [(mx + x1) / 2, (mz + z1) / 2]]) {
          const g = kquad(bulbs, dd / 2 + 0.02, 0.07, cx, 2.62, cz, -uz, ux, true);
          // sag: the inner end drops 0.35 m
          const pos = g.attributes.position;
          for (let v = 0; v < pos.count; v++) { const px = pos.getX(v), pz = pos.getZ(v); if (Math.hypot(px - mx, pz - mz) < dd / 4) pos.setY(v, pos.getY(v) - 0.35); }
          BL.add(g, 'kit', mx, mz);
        }
      }
      // a warm light panel under every canopy
      for (const s of L.stalls) {                                         // (facing down: seen from under the canopy)
        const g = kflat(lamp, 1.2, 0.5, 0, 0, 0, 0); g.rotateX(Math.PI); g.rotateY(Math.atan2(s.fx, s.fz)); g.translate(s.x + s.fx * 0.3, 2.28, s.z + s.fz * 0.3);
        BL.add(g, 'kit', s.x, s.z);
      }
    }
    // name boards at both ends of the spine
    const uv = signs[mi] >= 0 ? signUV(signs[mi]) : null;
    if (uv && L.stalls.length) {
      for (const end of [0, L.spine.length - 1]) {
        const p = L.spine[end], q = L.spine[end === 0 ? 1 : end - 1];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, ux = (q[0] - p[0]) / d, uz = (q[1] - p[1]) / d;
        const x = p[0] + ux * 1.5, z = p[1] + uz * 1.5, nx = -ux, nz = -uz, sx = -nz, sz = nx;
        for (const k of [-1, 1]) B.add(kcyl(swUV(SW.timber), 0.05, 0.05, 2.9, x + sx * 1.3 * k, 0.12, z + sz * 1.3 * k, 5), 'kit', x, z);
        B.add(kquad(uv, 2.8, 0.7, x, 2.7, z, nx, nz, true), 'kit', x, z);
        if (m.lights) BL.add(kquad(swUV(SW.bulbs), 2.8, 0.12, x, 3.1, z, nx, nz, true), 'kit', x, z);
      }
    }
    stats.stalls += L.stalls.length; stats.byMarket[m.id] = L.stalls.length;
    let group = null, lights = null;
    if (!ctx.batchOnly) {
      group = new THREE.Group(); group.name = 'market-' + m.id; group.visible = false;
      ctx.mat && B.flush(group, ctx.mat, { lod: false, name: 'market-' + m.id });
      lights = new THREE.Group(); lights.name = 'market-lights-' + m.id; lights.visible = false;
      ctx.mat && BL.flush(lights, ctx.mat, { lod: false, name: 'market-lights-' + m.id });
      group.add(lights);
    }
    stats.tris = (stats.tris || 0) + B.tris + BL.tris;
    list.push({ id: m.id, name: m.name, def: m, stalls: L.stalls, spine: L.spine, bb: L.bb, group, lights, open: false, cols: [], humans: [], R });
  });

  // stall fronts as shop windows for the crowd (src/npc/destinations.js), only while that market is on
  const windows = [];
  for (const mk of list) for (const s of mk.stalls) {
    const ux = -s.fz, uz = s.fx, fx0 = s.x + s.fx * 1.25, fz0 = s.z + s.fz * 1.25;
    windows.push({ x0: fx0 - ux * 1.2, z0: fz0 - uz * 1.2, x1: fx0 + ux * 1.2, z1: fz0 + uz * 1.2, nx: s.fx, nz: s.fz, kind: 'market', open: () => mk.open });
  }

  // ---------------- runtime
  let startDow = ctx.startDow ?? startDay(), env = null, focus = { x: 0, z: 0 }, frame = 0;
  const api = {
    list, windows, stats,
    get startDow() { return startDow; },
    /** set today's weekday (0 = Sunday) for the current game day */
    setDay(d) { if (!env) { startDow = d; return; } startDow = ((d - Math.floor(env.gameMinutes() / DAY)) % 7 + 7) % 7; },
    dow() { return env ? gameDow(env.gameMinutes(), startDow) : startDow; },
    /** main.js: { scene, col, peds, Human, crowdLook, crowdCtx, gameMinutes() } */
    attach(e) { env = e; if (e.peds) hookPeds(e.peds); },
    focus(x, z) { focus.x = x; focus.z = z; },
    /** which markets are on now -> [id] */
    openNow() { return list.filter(m => m.open).map(m => m.id); },
    update(t, dt) {
      if (!env) return;
      frame++;
      const gm = env.gameMinutes(), dow = gameDow(gm, startDow), h = (gm / 60) % 24;
      const night = h >= 18 || h < 6;
      let changed = false;
      for (const mk of list) {
        const open = mk.stalls.length > 0 && marketOpen(mk.def, dow, h);
        if (open !== mk.open) { mk.open = open; changed = true; setOpen(mk, open); }
        if (mk.group) { mk.group.visible = open; if (mk.lights) mk.lights.visible = open && night; }
        if (open) people(mk, dt);
      }
      if (changed && env.peds) env.peds._sidx = null;                     // (the crowd's spawn weights changed)
    },
  };
  function setOpen(mk, open) {
    const col = env && env.col;
    if (open && col) for (const s of mk.stalls) { const tx = s.x + s.fx * 0.75, tz = s.z + s.fz * 0.75; mk.cols.push(col.addCircle(tx, tz, 1.0, 1.0)); }
    if (!open) { if (col) for (const c of mk.cols) col.remove(c); mk.cols.length = 0; dropHumans(mk); }
  }
  // the stallholders' bodies go when the market shuts or you're well away (Human.dispose; new ones are made next time)
  function dropHumans(mk) {
    for (const p of mk.humans) p.h.dispose();
    mk.humans.length = 0;
  }
  let registered = false;
  function register() {
    if (registered || !env || !env.population) return;
    registered = true;
    env.population.register('markets', {
      count: () => list.reduce((n, mk) => n + mk.humans.length, 0),
      // (a whole market's stallholders go together: the budget sees one entry per market, decorative unless you're there)
      entries: () => list.filter(mk => mk.humans.length && mk.bb).map(mk => {
        const b = mk.bb, d = Math.max(b[0] - focus.x, focus.x - b[2], b[1] - focus.z, focus.z - b[3], 0);
        return { d, prio: d < 110 ? 2 : 0, release: () => { dropHumans(mk); mk.heldT = 20; return true; } };
      }),
    });
  }
  // stallholders: one behind every fourth stall (four at most: ~0.07 ms of render CPU each), made the first time the market is on and you're near
  function people(mk, dt) {
    if (!env.Human || !env.scene || !mk.bb) return;
    register();
    const b = mk.bb, d = Math.max(b[0] - focus.x, focus.x - b[2], b[1] - focus.z, focus.z - b[3], 0);
    const near = d < 110;
    if (d > 200 && mk.humans.length) dropHumans(mk);                      // (hysteresis: made within 110 m, gone past 200)
    if (mk.heldT > 0) mk.heldT -= dt;
    if (near && !mk.humans.length && mk.stalls.length && !(mk.heldT > 0) && env.population && !env.population.allow('markets', 2)) mk.heldT = 5;   // (over the rig budget: try again later)
    if (near && !mk.humans.length && mk.stalls.length && !(mk.heldT > 0)) {
      const h = (env.gameMinutes() / 60) % 24;
      for (let i = 1; i < mk.stalls.length && mk.humans.length < 4; i += 4) {
        const s = mk.stalls[i], x = s.x - s.fx * 0.25, z = s.z - s.fz * 0.25;
        const look = env.crowdLook(env.crowdCtx ? env.crowdCtx(x, z, h) : { hour: h });
        look.guitar = false; look.bottle = false; look.backpack = null;
        const hm = new env.Human(look, undefined, false);                // (no shadow-map shadow: under the canopy, like the seated crowd)
        hm.setPos(x, 0.12, z, Math.atan2(s.fx, s.fz));
        env.scene.add(hm.root);
        mk.humans.push({ h: hm, x, z, ph: mk.R() * 10 });
      }
    }
    for (const p of mk.humans) {
      p.h.root.visible = near;
      if (!near) continue;
      const dd = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (dd > 30 && (frame + (p.ph | 0)) % 3) continue;                  // (far ones pose at a third of the rate)
      p.h.update(dt * (dd > 30 ? 3 : 1), 0, 'idle');
    }
  }
  // the crowd: three times the spawn weight inside an open market
  function hookPeds(peds) {
    if (peds.__markets) return; peds.__markets = true;
    const sw = peds._spawnW.bind(peds), busy = peds._busy.bind(peds);
    const boost = (x, z) => { for (const mk of list) if (mk.open && mk.bb && x > mk.bb[0] && x < mk.bb[2] && z > mk.bb[1] && z < mk.bb[3]) return 3; return 1; };
    peds._spawnW = (x, z) => sw(x, z) * boost(x, z);
    peds._busy = (x, z) => Math.min(1, busy(x, z) * boost(x, z));
  }
  return api;
}
