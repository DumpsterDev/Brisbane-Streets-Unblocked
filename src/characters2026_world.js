// The 2026 characters in the city (who they are: src/characters2026.js). Where they stand, when they're out, what they
// do, and the T / E that starts their ordered sequences (src/sequences.js when helper A's engine is loaded, else the
// small player below).
//
//   kebab shops      the owner (and at some shops the worker) behind a takeaway counter at the shopfront of the real
//                    kebab shops (data/shops.json kind kebab, src/osm/shops.js plan: the shop's wall and facing), facing
//                    out; T or E at the counter orders: a sequence plays (a regular gets kebab_regular_01, late at night
//                    the post-Valley one). Now and then the two of them have their chicken argument; a fight near the
//                    shop gets the owner's "Not in my shop!".
//   rideshare        three drivers sitting at the wheel of parked cars at kerbs near KGS, Grey St and Eagle St (the
//                    parked cars in src/osm/traffic.js visual), windows down; T (or E) from the footpath to chat.
//   tourists         at the Wheel, Riverside (the Story Bridge view), Streets Beach, the South Bank CityCat terminal, the
//                    Queen St Mall and KGS: day packs, hats, a phone out for photos.
//   students         QUT Gardens Point, the State Library, the Cultural Centre, a CBD bus stop (with a friend).
//   locals           the Mall, KGS, South Bank.
//   tradies          smoko pairs by parked utes on weekdays.
//   bartender        at a CBD pub's door from late afternoon (no Fortitude Valley in the map), two drinkers with her.
//   sausage sizzle   weekends 8-2 in Post Office Square: a white gazebo, a volunteer, a queue.
//   CityCat          a commuter at North Quay / QUT Gardens Point / Riverside on weekdays, a tourist asking her things.
// Performance: a character's body is only made when you're within C26.make m and they're out; drawn within C26.show m,
// posed at a third of the rate past 30 m; the counters are two meshes each and the gazebo one batch (kit material).
// Memory: a body is let go (Human.dispose) past C26.drop m or when they're off shift - never while they're in a
// sequence, talking, saying a line, in a conversation, down or ragdolled, or at the wheel of a car you're near - and the
// shared rig budget (src/population.js, ctx.population) may let far ones go sooner or hold a new one back.
import * as THREE from '../vendor/three/three.module.js';
import { ROSTER, SEQUENCES26, BARKS26, lookFor, nameFor, chooseSequence, onShift, rngOf, hashStr, voiceForRole, backgroundFor, REMOVED } from './characters2026.js';
import { stallGeo } from './osm/markets.js';
import { KitBatch } from './osm/shopkit.js';
import { Speech, PRIO } from './speech.js';
import { crowdLook } from './crowdlook.js';
import { hash32, DOMAIN, strHash } from './sim/worldseed.js';   // (online: the shared world's schedule - docs/online/SHARED_WORLD.md 4.1)
import { worldHours } from './sim/walkers.js';
import { vehicleMats } from './assets.js';
import { sight } from './sight.js';
import { dressKebabCounter, orderFor } from './kebabshop.js';
import { createKebabMenu, KEBAB_ITEMS } from './kebabmenu.js';
import { createNamedLease, followRelay } from './multiplayer/namedlease.js';   // (online: the walk-in shop's man is one person - src/sim/named.js, pt-content)
import { NAMED, NAMED_WHY } from './sim/named.js';
import { Reactions } from './reactions.js';   // (the street mocks a kebab thief, each in their own recorded voice: data/reactions.json kebab_theft_mock)   // (the walk-in shop's order menu: item, size, meal, sauces, extras)
import { ROOM, roomLayout, buildKebabInterior, openKebabRoom, fitKebabRoom, roomWhy } from './kebabroom.js';   // (the walk-in shop: Fab Kebabs, 2026-10-26)   // (the takeaway window: the doner, the menu board, the fridge; what an order costs)

/** online: the 2026 characters' unprompted scenes and barks on the room's clock (ticks of 30 Hz): a window of sceneTicks
 *  holds a scene with chance sceneP, of barkTicks a bark with chance barkP; one that came while nobody here was near is
 *  let go after `late` ticks (never played out of time) */
export const SHARED26 = Object.freeze({ sceneTicks: 2700, sceneP: 0.5, barkTicks: 900, barkP: 0.45, late: 45 });
export const C26 = {
  make: 125,          // m: their body is made (and they're on the street) within this of the player
  show: 140,          // m: drawn within this
  drop: 230,          // m: their body is let go past this (hysteresis over make): Human.dispose; the identity, name, voice,
                      // relationship and sequence progress stay on the character and a new body is made back within make
  talkR: 2.9,         // m: T / E reach for someone standing
  counterR: 3.3,      // m: from the counter's middle (you're on the other side of it)
  carR: 3.7,          // m: to the driver, through the kerbside window
  walkOff: 9,         // m: walk this far off and their sequence is over
  ambientR: 16,       // m: NPC-to-NPC scenes play while you're this close
  handoff: 25,        // s after a sequence: a second T is a conversation (src/cityai.js, the agent service)
  barkEvery: [24, 50],
  // walking / riding past (2026-10-18): someone of ours you come within passR of says one of their own recorded lines
  // (BARKS26) now and then: passChance of it, each of them not again for passCooldown s, anyone not within passGap s
  passR: 10, passChance: 0.6, passCooldown: 60, passGap: 8,
  ambientEvery: [70, 140],
};
const PAVED = new Set([3, 4, 11, 12]);                  // footpath, plaza, path, mall (src/osm/data.js CODES)
const PARKISH = new Set([3, 4, 5, 11, 12]);              // ... and grass (a campus lawn, a park)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

// ------------------------------------------------------------------ where they go (pure: tools/test_characters.mjs)
// The anchors: real places (W.place names first, these points if the name isn't there). x/z metres (north = -z).
export const SPOTS = {
  wheel: { place: 'Wheel of Brisbane', at: [-261, 709], look: [-261, 709], r: 34 },
  riverside: { berth: 'Riverside', at: [690, -205], look: [1216, -78], r: 26 },          // (looking at the Story Bridge)
  streetsbeach: { place: 'Streets Beach', at: [6, 1034], r: 30 },
  southbankferry: { berth: 'South Bank', at: [-150, 1010], r: 24 },
  mall: { place: 'Queen Street Mall', at: [171, 83], r: 30, mall: true },
  kgs: { place: 'King George Square', at: [43, -29], r: 30 },
  southbank: { place: 'South Bank Parklands', at: [-112, 957], r: 40 },
  culturalcentre: { place: 'Cultural Centre', at: [-479, 534], r: 40 },
  qut: { at: [478, 900], r: 40, grass: true },                                           // QUT Gardens Point Main Library
  qutgardens: { at: [530, 1010], r: 45, grass: true },                                   // P Block lawn
  statelibrary: { place: 'State Library of Queensland', at: [-534, 253], r: 45 },
  busstop: { stop: true, at: [110, -40], r: 60 },                                        // a CBD stop by Adelaide St
};
const KEBAB_PREF = ['Kebabulous', 'Baba Ganouj', 'Turquoise', 'Kebapp'];                 // (kebab / Lebanese; the Turkish restaurants keep their own)
const KEBAB_WORKER_AT = new Set(['Kebabulous', 'Baba Ganouj']);
const KEBAB_ROOM_AT = new Set(['Kebabulous']);   // (a walk-in shop cut into its building: src/kebabroom.js; the rest keep the kiosk)
const PUB_PREF = ['Royal Albert Hotel', 'Embassy Hotel', "Irish Murphy's", 'Victory', 'Criterion'];
const RIDESHARE_AT = { rideshare_indian_1: [60, -45], rideshare_colombian_1: [-185, 1000], rideshare_filipino_1: [640, -250] };
const UTE_AT = [[230, -120], [-120, 180]];
const SIZZLE_AT = { place: 'Post Office Square', at: [376, -184], r: 30 };

/** can a person (radius r) stand at (x, z)? on paved ground (or grass), in play, clear of colliders, decor and the road */
export function standOk(env, x, z, r = 0.4, surfaces = PAVED) {
  const { W, col, decor } = env;
  if (W.playable && !W.playable(x, z)) return false;
  for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
    const px = x + dx, pz = z + dz;
    if (!surfaces.has(W.surfaceAt(px, pz))) return false;
    if (W.isRoad && W.isRoad(px, pz)) return false;
    if (W.isWater && W.isWater(px, pz)) return false;
    if (col && (col.pointBlocked(px, W.groundY(px, pz) + 0.5, pz) || col.pointBlocked(px, W.groundY(px, pz) + 1.4, pz))) return false;
  }
  if (decor && decor.free && !decor.free(x, z, r)) return false;
  if (decor && decor.onRoad && (decor.onRoad(x, z) || (decor.kerbGap && decor.kerbGap(x, z, r + 1) < r + 0.3))) return false;
  return true;
}
/** the nearest spot to (x, z) within maxR where a person (or a group: extra = [[dx, dz], ...] offsets) can stand,
 *  at least `gap` m from every point in avoid -> { x, z } | null */
export function findSpot(env, x, z, { r = 0.4, maxR = 20, step = 0.75, avoid = [], gap = 3, surfaces = PAVED, extra = [] } = {}) {
  const fits = (px, pz) => standOk(env, px, pz, r, surfaces) && extra.every(([dx, dz]) => standOk(env, px + dx, pz + dz, r, surfaces))
    && avoid.every(a => Math.hypot(a.x - px, a.z - pz) >= gap);
  if (fits(x, z)) return { x, z };
  for (let rad = step; rad <= maxR; rad += step) {
    const n = Math.max(8, Math.round(2 * Math.PI * rad / step));
    let best = null;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, px = x + Math.cos(a) * rad, pz = z + Math.sin(a) * rad;
      if (fits(px, pz)) { best = { x: px, z: pz }; break; }
    }
    if (best) return best;
  }
  return null;
}
/** the spot itself (against a wall, where the 1 m surface raster is too coarse for a body's radius): paved, off the
 *  road, nothing solid at body height */
export function pointOk(env, x, z) {
  const { W, col } = env;
  return PAVED.has(W.surfaceAt(x, z)) && !(W.isRoad && W.isRoad(x, z)) && (!W.playable || W.playable(x, z))
    && !(col && (col.pointBlocked(x, W.groundY(x, z) + 1.0, z) || col.pointBlocked(x, W.groundY(x, z) + 0.4, z)));
}
// paved depth in front of a wall point, out along (nx, nz), before a road / building / collider
function depthOut(env, x, z, nx, nz, max = 8) {
  const { W, col } = env;
  let d = 0.35;
  for (; d < max; d += 0.25) {
    const px = x + nx * d, pz = z + nz * d;
    if (!PAVED.has(W.surfaceAt(px, pz)) || (W.isRoad && W.isRoad(px, pz))) break;
    if (col && col.pointBlocked(px, W.groundY(px, pz) + 0.6, pz)) break;
  }
  return d - 0.35;
}
const headingTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);
function anchorOf(env, S) {
  const { W, berths, busStops } = env;
  if (S.berth && berths?.[S.berth]?.gangway) {
    const g = berths[S.berth].gangway, L = Math.hypot(g.x0 - g.x1, g.z0 - g.z1) || 1, ax = (g.x0 - g.x1) / L, az = (g.z0 - g.z1) / L;
    return { x: g.x0 + ax * 6, z: g.z0 + az * 6, river: { x: g.x1, z: g.z1 } };
  }
  if (S.stop && busStops?.length) {
    let best = null, bd = Infinity;
    for (const b of busStops) { const d = Math.hypot(b.x - S.at[0], b.z - S.at[1]); if (d < bd) { bd = d; best = b; } }
    if (best) return { x: best.x, z: best.z };
  }
  const p = S.place && W.place?.(S.place);
  return p ? { x: p.x, z: p.z } : { x: S.at[0], z: S.at[1] };
}

/**
 * Where every character goes (pure; the game and tools/test_characters.mjs call it).
 * env: { W, col, decor (decor.js api), shops (src/osm/shops.js plan.list), items (shop dressing [{x, z, r}]),
 *        parked ([{ x, z, ry, len, wid, type }]: traffic.visual), berths (ferry net.berths), busStops ([{ x, z }]) }
 * -> [{ key, persona, place, spot, x, z, heading, pose, comps: [{ role, persona?, voice?, crowd?, arch?, x, z, heading }],
 *       counter?, car?, ute?, stall?, shop?, talkAt?, talkR }]
 */
export function planCharacters(env) {
  const out = [], taken = [];
  const busy = (x, z, gap) => taken.some(t => Math.hypot(t.x - x, t.z - z) < gap);
  const take = (x, z) => taken.push({ x, z });
  const items = env.items || [];
  const nearItem = (x, z, r) => items.some(it => Math.hypot(it.x - x, it.z - z) < (it.r || 0.5) + r);
  // ---- kebab counters
  const shops = (env.shops || []).filter(s => s.claimed && s.wall);
  const kebabs = shops.filter(s => s.kind === 'kebab').sort((a, b) => (KEBAB_PREF.indexOf(a.name) + 99) % 100 - (KEBAB_PREF.indexOf(b.name) + 99) % 100);
  for (const s of kebabs) {
    if (!KEBAB_PREF.includes(s.name)) continue;
    const w = s.wall, nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz;
    const fit = KEBAB_ROOM_AT.has(s.name) ? fitKebabRoom({ W: env.W, col: env.col, w }) : null;
    if (fit) {                                                    // the walk-in shop: him and his son inside, behind the counter
      const RD = { ...ROOM, w: fit.w, d: fit.d }, L = roomLayout(RD), lx = nz, lz = -nx, at = (a, b) => ({ x: w.x + lx * a + nx * b, z: w.z + lz * a + nz * b }), heading = Math.atan2(nx, nz);
      const o = at(L.staff[0].x, L.staff[0].z), t = at(L.talkAt.x, L.talkAt.z), o2 = at(L.staff[1].x, L.staff[1].z);
      const P = { key: `kebab:${s.id}`, persona: 'kebab_owner_lebanese_1', place: 'kebab_counter', spot: s.name, shop: s.name, x: o.x, z: o.z, heading, pose: 'stand', comps: [],
        counter: null, room: { wall: { x: w.x, z: w.z, nx, nz }, name: s.name, w: fit.w, d: fit.d }, talkAt: t, talkR: 2.2 };
      const W2 = { key: `kebabw:${s.id}`, persona: 'kebab_worker_lebanese_2', place: 'kebab_counter', spot: s.name, shop: s.name, x: o2.x, z: o2.z, heading: heading - 0.25, pose: 'stand',
        comps: [], counter: null, talkAt: { x: t.x + lx * 0.9, z: t.z + lz * 0.9 }, talkR: 2.2, partnerOf: P.key };
      P.partner = W2.key; out.push(P, W2); take(P.x, P.z); take(W2.x, W2.z);
      continue;
    }
    let got = null;
    for (const off of [0, 1.2, -1.2, 2.4, -2.4]) {
      const bx = w.x + ux * off, bz = w.z + uz * off;
      if (depthOut(env, bx, bz, nx, nz) < 3.4) continue;
      const cx = bx + nx * 1.1, cz = bz + nz * 1.1;
      const pts = [[0, 0], [1.2, 0], [-1.2, 0]].map(([a]) => [cx + ux * a, cz + uz * a]);
      if (!pts.every(([px, pz]) => standOk(env, px, pz, 0.3) && !nearItem(px, pz, 0.6))) continue;
      if (!standOk(env, bx + nx * 2.0, bz + nz * 2.0, 0.35)) continue;            // (room for you in front of it)
      if (!pointOk(env, bx + nx * 0.5 - ux * 0.6, bz + nz * 0.5 - uz * 0.6)) continue;   // (and for him behind it)
      got = { bx, bz }; break;
    }
    if (!got) continue;
    const { bx, bz } = got, heading = Math.atan2(nx, nz);
    const worker = KEBAB_WORKER_AT.has(s.name);
    const counter = { x: bx + nx * 1.1, z: bz + nz * 1.1, ry: heading, w: 2.6, d: 0.6, h: 1.02, kebab: true,
      side: Math.sign(ux * nz - uz * nx) || 1, name: s.name };   // (side: the counter's local +x along the wall is +side * u; he stands at -0.6 u)
    const P = { key: `kebab:${s.id}`, persona: 'kebab_owner_lebanese_1', place: 'kebab_counter', spot: s.name, shop: s.name,
      x: bx + nx * 0.5 - ux * 0.6, z: bz + nz * 0.5 - uz * 0.6, heading, pose: 'stand', comps: [], counter,
      talkAt: { x: bx + nx * 1.1, z: bz + nz * 1.1 }, talkR: C26.counterR };
    out.push(P); take(P.x, P.z);
    // the worker beside him behind the counter (where there's footpath for it: a wall can be a little skew to the bay)
    // (inside the kiosk, between him and the doner: src/kebabshop.js)
    const wpos = worker && [[0.5, 0.45], [0.65, 0.4], [0.4, 0.55]].map(([n, u]) => ({ x: bx + nx * n + ux * u, z: bz + nz * n + uz * u, u }))
      .find(q => pointOk(env, q.x, q.z) && Math.hypot(q.x - P.x, q.z - P.z) > 0.9);
    if (wpos) {
      const W2 = { key: `kebabw:${s.id}`, persona: 'kebab_worker_lebanese_2', place: 'kebab_counter', spot: s.name, shop: s.name,
        x: wpos.x, z: wpos.z, heading: heading + (wpos.u > 0 ? 0.25 : -0.25), pose: 'stand', comps: [], counter: null,
        talkAt: { x: wpos.x + nx * 0.6, z: wpos.z + nz * 0.6 }, talkR: C26.counterR, partnerOf: P.key };
      out.push(W2); P.partner = W2.key;
    }
  }
  // ---- rideshare drivers at the wheel of parked cars (kerbside: the car's left; the driver sits on its right)
  const parked = env.parked || [];
  const used = new Set();
  for (const [persona, at] of Object.entries(RIDESHARE_AT)) {
    let best = -1, bd = 320;
    parked.forEach((c, i) => {
      if (used.has(i) || !['sedan', 'suv', 'hatch'].includes(c.type)) return;
      const d = Math.hypot(c.x - at[0], c.z - at[1]);
      if (d < bd) { bd = d; best = i; }
    });
    if (best < 0) continue;
    used.add(best);
    const c = parked[best], fx = Math.sin(c.ry), fz = Math.cos(c.ry), rx = -Math.cos(c.ry), rz = Math.sin(c.ry);   // (right of the car)
    const x = c.x + fx * 0.1 + rx * 0.37, z = c.z + fz * 0.1 + rz * 0.37;
    out.push({ key: `ride:${persona}`, persona, place: 'rideshare', spot: `kerb ${Math.round(c.x)},${Math.round(c.z)}`, x, z, heading: c.ry, pose: 'sit',
      seatY: c.type === 'suv' ? 0.27 : 0.14, comps: [], car: best, talkAt: { x, z }, talkR: C26.carR });
  }
  // ---- tradies on smoko by a parked ute (on the footpath at its tray, the kerb side)
  let ute = 0;
  for (const at of UTE_AT) {
    let best = -1, bd = 300;
    parked.forEach((c, i) => { if (used.has(i) || c.type !== 'ute') return; const d = Math.hypot(c.x - at[0], c.z - at[1]); if (d < bd) { bd = d; best = i; } });
    if (best < 0) continue;
    const c = parked[best], fx = Math.sin(c.ry), fz = Math.cos(c.ry), lx = Math.cos(c.ry), lz = -Math.sin(c.ry);
    const ax = c.x - fx * 1.2 + lx * ((c.wid || 1.85) / 2 + 1.1), az = c.z - fz * 1.2 + lz * ((c.wid || 1.85) / 2 + 1.1);
    const sp = findSpot(env, ax, az, { maxR: 4, step: 0.4, avoid: taken, gap: 4, extra: [[fx * 1.1, fz * 1.1]] });
    if (!sp) continue;
    used.add(best);
    const bx = sp.x + fx * 1.1, bz = sp.z + fz * 1.1;
    out.push({ key: `smoko:${ute++}`, persona: 'tradie_smoko_1', place: 'smoko', spot: `ute ${Math.round(c.x)},${Math.round(c.z)}`, x: sp.x, z: sp.z,
      heading: headingTo(sp.x, sp.z, bx, bz), pose: 'stand', ute: best, talkR: C26.talkR,
      comps: [{ role: 'Tradie B', voice: ROSTER.tradie_smoko_1.companion.voice, gender: 'male', names: ROSTER.tradie_smoko_1.companion.names, x: bx, z: bz, heading: headingTo(bx, bz, sp.x, sp.z) }] });
    take(sp.x, sp.z);
  }
  // ---- standing characters at the named spots (tourists, locals, students); a companion beside some
  for (const [persona, P] of Object.entries(ROSTER)) {
    if (!['tourist', 'local', 'student'].includes(P.place) || REMOVED[persona]) continue;   // (REMOVED: out of the game)
    for (const spotName of P.spots || []) {
      const S = SPOTS[spotName]; if (!S) continue;
      const a = anchorOf(env, S);
      const surfaces = S.grass ? PARKISH : PAVED;
      const pair = !!P.companion;
      const sp = findSpot(env, a.x, a.z, { maxR: S.r, avoid: taken, gap: 6, surfaces, extra: pair ? [[1.1, 0]] : [] });
      if (!sp) continue;
      const lookAt = S.look ? { x: S.look[0], z: S.look[1] } : a.river || null;
      const cx = sp.x + 1.1, cz = sp.z;
      const heading = pair ? headingTo(sp.x, sp.z, cx, cz) + (lookAt ? 0 : 0) : lookAt ? headingTo(sp.x, sp.z, lookAt.x, lookAt.z) : (hashStr(persona + spotName) % 628) / 100;
      const comps = pair ? [{ role: P.companion.role, voice: P.companion.voice || null, crowd: !!P.companion.crowd, gender: P.companion.gender, names: P.companion.names,
        x: cx, z: cz, heading: headingTo(cx, cz, sp.x, sp.z) }] : [];
      out.push({ key: `${persona}:${spotName}`, persona, place: P.place, spot: spotName, x: sp.x, z: sp.z, heading, pose: 'stand', comps, talkR: C26.talkR,
        lookAt });
      take(sp.x, sp.z);
    }
  }
  // ---- the bartender at a pub's door, two drinkers with her
  const pubs = shops.filter(s => s.kind === 'pub' && PUB_PREF.includes(s.name)).sort((a, b) => PUB_PREF.indexOf(a.name) - PUB_PREF.indexOf(b.name));
  for (const s of pubs) {
    const w = s.wall, nx = w.nx, nz = w.nz, ux = w.dx, uz = w.dz;
    if (depthOut(env, w.x, w.z, nx, nz) < 3.2) continue;
    const bx = w.x + nx * 0.55, bz = w.z + nz * 0.55;
    const c1 = { x: w.x + nx * 1.75 - ux * 0.55, z: w.z + nz * 1.75 - uz * 0.55 }, c2 = { x: w.x + nx * 1.75 + ux * 0.6, z: w.z + nz * 1.75 + uz * 0.6 };
    if (![[bx, bz], [c1.x, c1.z], [c2.x, c2.z]].every(([px, pz]) => standOk(env, px, pz, 0.32) && !nearItem(px, pz, 0.35))) continue;
    out.push({ key: `pub:${s.id}`, persona: 'bartender_queensland_1', place: 'pub', spot: s.name, shop: s.name, x: bx, z: bz, heading: Math.atan2(nx, nz), pose: 'stand', talkR: C26.talkR,
      comps: [{ role: 'Customer', crowd: true, arch: 'casual', x: c1.x, z: c1.z, heading: headingTo(c1.x, c1.z, bx, bz) },
              { role: 'Friend', crowd: true, arch: 'casual', x: c2.x, z: c2.z, heading: headingTo(c2.x, c2.z, bx, bz) }] });
    take(bx, bz);
    break;                                                      // (one pub: she is one person)
  }
  // ---- the weekend sausage sizzle: a gazebo, the volunteer behind the barbecue, a queue
  {
    const a = anchorOf(env, SIZZLE_AT);
    const ring = []; for (let k = 0; k < 8; k++) ring.push([Math.cos(k * Math.PI / 4) * 2.2, Math.sin(k * Math.PI / 4) * 2.2]);
    const sp = findSpot(env, a.x, a.z, { r: 0.5, maxR: SIZZLE_AT.r, avoid: taken, gap: 6, surfaces: PARKISH, extra: [...ring, [0, 4.2], [0, 5.1]] });
    if (sp) {
      const fx = 0, fz = 1, ux = -fz, uz = fx;                    // (faces south, the queue on the +z side)
      const stall = { x: sp.x, z: sp.z, fx, fz, ux, uz, goods: 'breads', seed: hashStr('sizzle') };
      const vx = sp.x + fx * 0.15, vz = sp.z + fz * 0.15;
      const comps = [0, 1, 2].map(i => { const qx = sp.x + fx * (2.35 + i * 0.95) + ux * (i === 2 ? 0.35 : 0), qz = sp.z + fz * (2.35 + i * 0.95) + uz * (i === 2 ? 0.35 : 0);
        return { role: i === 0 ? 'Customer' : i === 1 ? 'Customer A' : 'Customer B', crowd: true, arch: 'casual', x: qx, z: qz, heading: Math.atan2(-fx, -fz) }; });
      out.push({ key: 'sizzle', persona: 'bunnings_volunteer_1', place: 'sizzle', spot: 'Post Office Square', x: vx, z: vz, heading: Math.atan2(fx, fz), pose: 'stand',
        comps, stall, talkAt: { x: sp.x + fx * 1.6, z: sp.z + fz * 1.6 }, talkR: C26.counterR });
      take(sp.x, sp.z);
    }
  }
  // ---- CityCat commuters at the terminals (a tourist with one of them)
  const P = ROSTER.ferry_commuter_1;
  P.spots.forEach((berth, i) => {
    const g = env.berths?.[berth]?.gangway; if (!g) return;
    const L = Math.hypot(g.x0 - g.x1, g.z0 - g.z1) || 1, ax = (g.x0 - g.x1) / L, az = (g.z0 - g.z1) / L, px = -az, pz = ax;
    const sp = findSpot(env, g.x0 + ax * 3 + px * 1.6, g.z0 + az * 3 + pz * 1.6, { maxR: 8, step: 0.5, avoid: taken, gap: 4, extra: i === 0 ? [[px * 1.1, pz * 1.1]] : [] });
    if (!sp) return;
    const comps = i === 0 ? [{ role: 'Tourist', crowd: true, arch: 'tourist', x: sp.x + px * 1.1, z: sp.z + pz * 1.1, heading: headingTo(sp.x + px * 1.1, sp.z + pz * 1.1, sp.x, sp.z) }] : [];
    out.push({ key: `ferry:${berth}`, persona: 'ferry_commuter_1', place: 'ferry', spot: berth, x: sp.x, z: sp.z, heading: comps.length ? headingTo(sp.x, sp.z, sp.x + px, sp.z + pz) : Math.atan2(-ax, -az),
      pose: 'stand', comps, talkR: C26.talkR });
    take(sp.x, sp.z);
  });
  return out;
}

// ------------------------------------------------------------------ the crowd voices a companion may talk in
const CROWD_POOLS = { m_young: ['aus_m_young', 'aus_m_young_2', 'aus_m_young_3', 'aus_m_young_4'], m_mid: ['aus_m_mid', 'aus_m_mid_2', 'aus_m_mid_3', 'aus_m_mid_5'],
  m_old: ['aus_m_old', 'aus_m_old_2'], f_young: ['aus_f_young', 'aus_f_young_2', 'aus_f_young_3'], f_mid: ['aus_f_mid', 'aus_f_mid_2', 'aus_f_mid_3', 'aus_f_mid_5'],
  f_old: ['aus_f_old', 'aus_f_old_2'], tourist_m: ['tourist_us_m', 'tourist_uk_m'], tourist_f: ['tourist_us_f', 'tourist_uk_f'] };
export function crowdVoice(look, key) {
  const g = look.female ? 'f' : 'm', band = look.age >= 58 ? 'old' : look.age < 30 ? 'young' : 'mid';
  const pool = look.kind === 'tourist' ? CROWD_POOLS[`tourist_${g}`] : CROWD_POOLS[`${g}_${band}`];
  return pool[hashStr(String(key)) % pool.length];
}
// a gesture for how a line is said (src/people.js GESTURES)
const GESTURE_FOR = { excited: 'point', happy: 'nod', warm: 'nod', teasing: 'laugh', sarcastic: 'shrug', deadpan: 'shrug', curious: 'shrug',
  annoyed: 'shake_head', angry: 'point', protective: 'point', stressed: 'facepalm', polite: 'nod', sad: 'shake_head', pleading: 'beckon' };

/**
 * The characters in the game. ctx: { scene, W, world, player, Human, traffic(), ferry(), link(), gameHour(), dow(),
 *   wanted(), fighting(), quiet(), toast?, subtitle? }
 * -> { list (the ones on the street now: src/cityai.js talks to them as kind 'c26'), update(dt), talk(), interact(),
 *      prompt(), all, plan, stats, debug... }
 */
export function createCharacters2026(ctx) {
  const { scene, W, world, player, Human } = ctx;
  const SP = () => ctx.link?.()?.speech || Speech;
  const env = { W, col: world.col, decor: world.decor?.api || null, shops: world.phase6a?.plan?.list || [], items: world.phase6a?.shops?.items || [],
    parked: (ctx.traffic?.()?.visual || []).map(p => ({ x: p.x, z: p.z, ry: p.ry, len: p.len, wid: p.wid, type: p.type, mesh: p.mesh })),
    berths: ctx.ferry?.()?.net?.berths || null,
    busStops: W.pointsOf ? W.pointsOf('busstop').filter(b => !W.playable || W.playable(b.x, b.z)) : [] };
  const t0 = performance.now();
  const plan = planCharacters(env);
  const planMs = performance.now() - t0;
  // the engine: helper A's src/sequences.js (main.js passes its Sequences as ctx.sequences); without it, or before its
  // data/sequences.json has loaded, the small player below plays SEQUENCES26 (same words, our own per-line direction)
  const SEQ = ctx.sequences || null;
  const engineSeq = id => { try { return SEQ?.ready && SEQ.start ? (SEQ.list?.({}) || []).find(s => s && s.id === id) || null : null; } catch { return null; } };
  const engineHas = id => !!engineSeq(id);

  // ---- people
  const all = [];                                          // every character (and companion), placed
  const byKey = new Map();
  const mkIdent = id => ({ id, persistent: true, revision: 0, prefix: 'loc' });
  for (const p of plan) {
    const P = ROSTER[p.persona];
    const main = { key: p.key, persona: p.persona, role: P.role, place: p.place, spot: p.spot, x: p.x, z: p.z, heading: p.heading, baseHeading: p.heading,
      pose: p.pose, seatY: p.seatY || 0, talkAt: p.talkAt || null, talkR: p.talkR || C26.talkR, car: p.car ?? null, ute: p.ute ?? null,
      savedName: nameFor(p.persona, p.key), npcIdentity: mkIdent(`loc_c26_${p.persona}_${hashStr(p.key).toString(36)}`), down: 0, scripted: true,
      personality: p.persona, voice: P.voice, background: backgroundFor(p.persona, p.key),   // (who they are in Brisbane: src/cityai.js sends it as hints.background)
      h: null, look: null, comps: [], played: new Set(), visits: 0, lastEnd: -99, on: false, shown: false, lookAt: p.lookAt || null, partnerKey: p.partner || p.partnerOf || null, plan: p };
    all.push(main); byKey.set(p.key, main);
    p.comps.forEach((c, i) => {
      const comp = { key: `${p.key}#${i}`, persona: p.persona, role: c.role, companion: true, crowd: !!c.crowd, arch: c.arch || null, compDef: c, x: c.x, z: c.z, heading: c.heading,
        baseHeading: c.heading, pose: 'stand', talkR: C26.talkR, savedName: c.names ? nameFor(p.persona, `${p.key}#${i}`, { names: c.names }) : '',
        npcIdentity: mkIdent(`loc_c26_${p.persona}_${hashStr(p.key + '#' + i).toString(36)}`), down: 0, scripted: true, h: null, look: null, played: new Set(), lastEnd: -99,
        on: false, shown: false, owner: main, personality: c.crowd ? null : p.persona, voice: c.crowd ? null : (c.voice || null),
        background: c.crowd ? null : backgroundFor(p.persona, `${p.key}#${i}`) };
      main.comps.push(comp); all.push(comp);
    });
  }
  for (const c of all) if (c.partnerKey) c.partner = byKey.get(c.partnerKey) || null;
  const list = [];                                         // on the street now (src/cityai.js personLists 'c26')
  // the engine turns speakers to face whoever they talk to: ours face by our own update (never src/osm/peds.js
  // talkHold, which would snap them onto the footway graph). The rest as the engine does it itself.
  const D = SEQ?.engine?.deps;
  if (D && !D.__c26) {
    D.__c26 = true;
    const prevHold = D.hold, prevRelease = D.release;
    D.hold = (o, face) => {
      if (o?.scripted) { o.faceTo = face ? { x: face.x, z: face.z } : null; return; }
      if (prevHold) return prevHold(o, face);
      if (D.peds?.talkHold?.(o, face)) { o.__seqHeld = true; return; }
      if (Number.isFinite(o?.heading)) o.heading = Math.atan2(face.x - o.x, face.z - o.z);
    };
    D.release = o => {
      if (o?.scripted) { o.faceTo = null; return; }
      if (prevRelease) return prevRelease(o);
      if (o?.__seqHeld) { D.peds?.talkRelease?.(o); o.__seqHeld = false; }
    };
  }
  // our NPC-to-NPC scenes, as the engine's ambient situations (it plays one at a time, near you, when it's quiet)
  let situationsIn = false;
  function registerSituations() {
    situationsIn = true;
    const near = (c, r = 25) => c.on && c.shown && Math.hypot(c.x - player.x, c.z - player.z) <= r && !SEQ.holds?.(c);
    const mains = pl => list.filter(c => !c.companion && c.place === pl && near(c));
    const pickOf = a => a[Math.floor(Math.random() * a.length)];
    const ready = c => [c, ...c.comps].every(x => x.on && !SEQ.holds?.(x));
    SEQ.addSituation('c26_kebab', () => {
      const w = mains('kebab_counter').find(c => c.persona === 'kebab_worker_lebanese_2' && c.partner?.on && ready(c) && !SEQ.holds?.(c.partner));
      return w && !active ? { speakers: [w, w.partner], seq: 'kebab_owner_worker_rush_01' } : null;
    }, { weight: 2 });
    SEQ.addSituation('c26_smoko', () => {
      const t = mains('smoko').find(c => c.comps[0]?.on && ready(c));
      return t && !active ? { speakers: [t, t.comps[0]], personality: 'tradie_smoko_1', seq: pickOf(['tradie_smoko_01', 'tradie_storm_01']) } : null;
    }, { weight: 2 });
    SEQ.addSituation('c26_sizzle', () => {
      const v = mains('sizzle').find(c => c.comps.filter(q => q.on).length >= 2 && ready(c));
      if (!v || active) return null;
      const q = v.comps.filter(x => x.on);
      return Math.random() < 0.5 || q.length < 3 ? { speakers: [v, q[0]], seq: 'bunnings_snag_01' } : { speakers: [q[1], q[2], v], seq: 'bunnings_one_thing_01' };
    }, { weight: 2 });
    SEQ.addSituation('c26_ferry', () => {
      const c = mains('ferry').find(x => x.comps[0]?.on && ready(x));
      return c && !active ? { speakers: [c, c.comps[0]], seq: pickOf(['citycat_commute_01', 'citycat_wrong_stop_01']) } : null;
    }, { weight: 2 });
    SEQ.addSituation('c26_pub', () => {
      const b = mains('pub').find(c => c.comps.every(x => x.on) && ready(c));
      return b && !active ? { speakers: [b, ...b.comps], personality: 'bartender_queensland_1', situation: 'pub' } : null;
    }, { weight: 2 });
    SEQ.addSituation('c26_pairs', () => {   // a tourist / student / local with their friend
      const c = list.find(x => !x.companion && ['tourist', 'student', 'local'].includes(x.place) && x.comps[0]?.on && near(x) && ready(x));
      return c && !active ? { speakers: [c, c.comps[0]], personality: c.persona } : null;
    }, { weight: 1.2 });
  }
  // online (ctx.shared(): the room's shared world, else null): the hour and the day are the room's - every screen has the
  // same people on shift - and what they do unprompted near you comes off a schedule of world ticks hashed with the room's
  // seed (SHARED26), so two players standing there see and hear the same scene at the same moment
  const SH = () => ctx.shared?.() || null;
  const hourNow = () => { const sh = SH(); return sh ? worldHours(sh.tick()) % 24 : ((ctx.gameHour?.() ?? 12.5) % 24 + 24) % 24; };
  const dowNow = () => { const sh = SH(); return sh ? Math.floor(worldHours(sh.tick()) / 24) % 7 : ctx.dow?.() ?? new Date().getDay(); };
  function makeLook(c) {
    const R = rngOf(c.key);
    if (c.crowd) {
      // a crowd companion speaks their role's one recorded voice (characters2026.js crowdVoices = data/sequences.json
      // role_voices, so every line of theirs plays from the voice cache): a look of that voice's gender and age band
      const want = voiceForRole(c.persona, c.role);
      const fem = want ? /_f(_|\d|$)/.test(want) : null, band = want ? (/_young/.test(want) ? 'young' : /_old/.test(want) ? 'old' : 'mid') : null;
      const bandOf = a => (a >= 58 ? 'old' : a < 30 ? 'young' : 'mid');
      let L = null;
      for (let k = 0; k < 48; k++) {
        const T = crowdLook({ hour: hourNow(), arch: c.arch || 'casual' }, k ? rngOf(`${c.key}~${k}`) : R);
        if (!L && (fem === null || T.female === fem)) L = T;
        if (fem === null || (T.female === fem && (c.arch === 'tourist' || bandOf(T.age) === band))) { L = T; break; }
      }
      L ||= crowdLook({ hour: hourNow(), arch: c.arch || 'casual' }, R);
      L.guitar = false; L.bottle = false; L.deliveryBag = null;
      L.archetype = c.arch === 'tourist' ? 'tourist' : 'local'; L.kind = c.arch === 'tourist' ? 'tourist' : L.kind;
      L.voiceId = want || crowdVoice(L, c.key);
      return L;
    }
    const comp = c.companion ? { ...ROSTER[c.persona].companion, ...c.compDef } : null;
    return lookFor(c.persona, R, crowdLook, { hour: hourNow(), companion: comp });
  }
  function spawn(c) {
    c.look = c.look || makeLook(c);                             // (made back after a release: the same person)
    if (c.look.voiceId) c.voice = c.voice || c.look.voiceId;
    // (no shadow-map shadow: a blob, like the stallholders. Phones, the GPU crowd - src/crowd: someone standing about
    //  starts in it, a rig only when you come near or they're in something; a driver at the wheel - the seat is fitted
    //  to the posed head - and a tourist with the camera out keep theirs)
    const crowdStart = !!ctx.crowd && c.pose !== 'sit' && c.car == null && !c.look.camera;
    const h = new Human(c.look, undefined, false, crowdStart ? { crowd: true } : null);
    c.h = h; c.heading = c.baseHeading; c.seatFit = false;
    if (c.look.camera) h.prop?.('phone', true);                 // (a tourist's phone out for the photos)
    place(c);
    scene.add(h.root);
    if (c.car != null) windowsDown(env.parked[c.car]?.mesh);
    stats.spawned++;
  }
  function place(c) {
    if (!c.h) return;
    const gy = W.groundY(c.x, c.z);
    if (c.pose === 'sit') {
      const car = env.parked[c.car];
      c.h.setPos(c.x, (car?.mesh?.position?.y ?? gy) + c.seatY, c.z, c.heading);
    } else c.h.setPos(c.x, gy, c.z, c.heading);
  }
  // ---- letting a body go (memory): what pins one, and the release itself
  /** someone who must keep their body now: in the sequence playing (or held by the engine), talking / turned to someone,
   *  saying a line (a bark, a fallback sequence line), in a conversation with you (src/cityai.js: ctx.busy), down or
   *  in a ragdoll, or at the wheel of a car you're near (d: their distance to you, Chebyshev) */
  function pinned(c, d = Math.max(Math.abs(c.x - player.x), Math.abs(c.z - player.z))) {
    if (!c.h) return false;
    if (c.talking || c.faceTo || c.down > 0 || c.h.rag) return true;
    if (active && (active.c === c || active.c === (c.owner || c) || Object.values(active.map || {}).includes(c))) return true;
    try { if (SEQ?.holds?.(c)) return true; } catch { /* engine not up */ }
    if (c.lineH && (typeof c.lineH.live !== 'function' || c.lineH.live())) return true;
    try { if (ctx.busy?.(c)) return true; } catch { /* no conversation service */ }
    if (c.car != null && d < C26.show) return true;
    return false;
  }
  /** let c's body go: Human.dispose, the car's windows wound back up; the character itself (identity, name, voice,
   *  relationship, what they've played) stays, and a new body is made back when you come within C26.make -> true */
  function release(c, why = 'far') {
    const h = c.h; if (!h) return false;
    if (c.car != null && !all.some(o => o !== c && o.h && o.car === c.car)) windowsUp(env.parked[c.car]?.mesh);
    c.h = null; c.on = false; c.shown = false; c.seatFit = false; c.talking = false; c.faceTo = null; c.lineH = null;
    c.heading = c.baseHeading;
    const i = list.indexOf(c); if (i >= 0) list.splice(i, 1);
    if (typeof h.dispose === 'function') h.dispose(); else scene.remove?.(h.root);
    stats.released++; stats.releasedWhy[why] = (stats.releasedWhy[why] || 0) + 1;
    return true;
  }
  // windows down on a rideshare car: its glass hidden (the driver is seen and heard)
  // (the car's glass: src/assets.js vehicleMats.glassMat, opaque tinted panes; ours see-through, like windows wound down)
  let openGlass = null;
  function windowsDown(mesh) {
    if (!mesh || mesh.userData.c26Windows) return;
    mesh.userData.c26Windows = true;
    const glass = vehicleMats?.glassMat;
    if (glass && !openGlass) { openGlass = glass.clone(); openGlass.transparent = true; openGlass.opacity = 0.16; openGlass.depthWrite = false; openGlass.name = 'c26-open-glass'; }
    mesh.traverse(o => { if (o.isMesh && o !== mesh && glass && o.material === glass) o.material = openGlass; });
  }
  // ... and back up when the driver's body is let go (the parked car as the traffic made it)
  function windowsUp(mesh) {
    if (!mesh || !mesh.userData.c26Windows) return;
    mesh.userData.c26Windows = false;
    const glass = vehicleMats?.glassMat;
    if (glass && openGlass) mesh.traverse(o => { if (o.isMesh && o.material === openGlass) o.material = glass; });
  }
  // a driver's head under the roof: sitting height measured from their posed head bone, the seat set to fit the car
  const _hv = new THREE.Vector3();
  function fitSeat(c) {
    const car = env.parked[c.car], h = c.h;
    c.seatFit = true;
    if (!car?.mesh || !h?.glb) return;
    h.root.updateMatrixWorld(true);
    const hb = h.glb.root.getObjectByName('head'); if (!hb) return;
    const top = hb.getWorldPosition(_hv).y + 0.25 * (h.body?.scale?.y || 1);   // (the head bone is at the base of the skull)
    const roof = car.mesh.position.y + (car.mesh.userData.height || 1.5);
    c.seatY = clamp(c.seatY + (roof - 0.16) - top, -0.2, 0.45);
    place(c);
  }
  // ---- the counters (two meshes each: the panel and its stainless top) and the gazebo
  const props = [], spins = [];   // (spins: the kebab shops' doners, turning while shown)
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x2f3236, roughness: 0.7 });
  const topMat = new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.3, metalness: 0.7 });
  const BOX = new THREE.BoxGeometry(1, 1, 1);
  for (const c of all) {
    const k = c.plan?.counter; if (!k) continue;
    const g = new THREE.Group(); g.name = 'c26-counter';
    const gy = W.groundY(k.x, k.z);
    const base = new THREE.Mesh(BOX, panelMat); base.scale.set(k.w, k.h - 0.04, k.d); base.position.y = (k.h - 0.04) / 2;
    const top = new THREE.Mesh(BOX, topMat); top.scale.set(k.w + 0.08, 0.04, k.d + 0.12); top.position.set(0, k.h - 0.02, 0.03);
    base.castShadow = top.castShadow = true; base.receiveShadow = top.receiveShadow = true;
    g.add(base, top); g.position.set(k.x, gy, k.z); g.rotation.y = k.ry; g.visible = false;
    let kring = null;
    if (k.kebab) { const dr = dressKebabCounter(g, { w: k.w, h: k.h, d: k.d, back: 1.1, side: k.side, name: k.name || 'Kebabs' }); if (dr.spin) spins.push(dr.spin); kring = dr.ring; }
    scene.add(g);
    const ux = Math.cos(k.ry), uz = -Math.sin(k.ry), fx = Math.sin(k.ry), fz = Math.cos(k.ry), hw = k.w / 2, hd = k.d / 2;
    const ring = (kring || [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]).map(([a, b]) => [k.x + ux * a + fx * b, k.z + uz * a + fz * b]);   // (a kiosk: its whole booth)
    props.push({ c, g, ring, h: gy + (kring ? 2.6 : k.h), base: gy, col: null });
  }
  // the walk-in kebab shop: cut into its building (collision, floor, the glass), then built (src/kebabroom.js)
  let kebabRoomAt = null;
  for (const c of all) {
    const rm = c.plan?.room; if (!rm) continue;
    const RD = { ...ROOM, w: rm.w, d: rm.d }, L = roomLayout(RD);
    const open = openKebabRoom({ W, col: world.col, M: world.M, w: rm.wall, room: RD, solids: L.solids });
    if (!open) { console.warn('[kebab room] did not fit:', rm.name, roomWhy); c.plan.room = null; continue; }
    const g = new THREE.Group(); g.name = 'kebab-room'; g.visible = false;
    const built = buildKebabInterior(g, { name: rm.name, w: rm.w, d: rm.d });
    g.position.set(open.origin.x, open.origin.y, open.origin.z); g.rotation.y = open.origin.ry;
    scene.add(g); spins.push(...built.spins);
    props.push({ c, g, col: null, room: open });
    kebabRoomAt = rm.name;
  }
  for (const c of all) {
    const s = c.plan?.stall; if (!s) continue;
    const g = new THREE.Group(); g.name = 'c26-sizzle'; g.visible = false;
    if (world.phase6a?.mat) { const B = new KitBatch(); stallGeo(B, s, 'white', rngOf(s.seed)); B.flush(g, world.phase6a.mat, { lod: false, name: 'c26-sizzle' }); }
    const bbq = new THREE.Mesh(BOX, panelMat); bbq.scale.set(0.9, 0.12, 0.45); bbq.position.set(s.x + s.fx * 0.75 + s.ux * 0.6, 0.12 + 0.78 + 0.06, s.z + s.fz * 0.75 + s.uz * 0.6);
    bbq.rotation.y = Math.atan2(s.fx, s.fz); g.add(bbq);
    scene.add(g);
    props.push({ c, g, circle: { x: s.x + s.fx * 0.75, z: s.z + s.fz * 0.75, r: 1.0 }, col: null });
  }

  // ---- what's going on
  const stats = { planned: plan.length, people: all.length, spawned: 0, released: 0, releasedWhy: {}, held: 0, sequences: 0, engine: 0, fallback: 0, ambient: 0, barks: 0, passing: 0, aborted: 0, planMs: +planMs.toFixed(1) };
  // the shared rig budget (src/population.js): how many bodies are ours, which can go (and how much each matters)
  const POP = ctx.population || null;
  POP?.register?.('chars26', {
    count: () => { let n = 0; for (const c of all) if (c.h && !c.h.crowd) n++; return n; },   // (drawn by the GPU crowd: no rig)
    entries: () => all.filter(c => c.h && !c.h.crowd).map(c => {
      const d = Math.max(Math.abs(c.x - player.x), Math.abs(c.z - player.z)), pin = pinned(c, d);
      return { d, prio: pin ? 3 : c.shown && d < C26.show ? 2 : 1, release: pin ? null : () => release(c, 'budget') };
    }),
  });
  let clock = 0, scanT = 0, active = null, ambT = 80, barkT = 65, interruptT = -99, passGapT = 0, passPx = 0, passPz = 0;   // (first scene / bark after the opening minute: 2026-10-10)
  const log = [];
  const note = (...a) => { log.push([+clock.toFixed(1), ...a]); if (log.length > 60) log.shift(); };
  const lineVoice = (who, role, persona) => who?.look?.voiceId || voiceForRole(persona, role) || (who?.look ? crowdVoice(who.look, who.key) : 'aus_m_mid');

  /** the speakers of sequence id around character c: { Role: character } (null: someone's missing) */
  function speakersFor(c, id) {
    const S = SEQUENCES26[id]; if (!S) return null;
    const main = c.owner || c;
    const roles = [...new Set(S.lines.map(l => l.role))];
    const pool = [main, ...main.comps, ...(main.partner ? [main.partner] : [])].filter(x => x.h && x.on);
    const map = {};
    const free = pool.slice();
    for (const role of roles) {
      let who = free.find(x => x.role === role);
      if (!who && (role === 'Customer' || role === 'Friend' || role === 'Customer A' || role === 'Customer B' || role === 'Tourist' || role === 'Partner'))
        who = free.find(x => x.companion && !Object.values(map).includes(x));
      if (!who) return null;
      map[role] = who; free.splice(free.indexOf(who), 1);
    }
    return map;
  }
  /** start sequence id at character c (player: you started it) -> true if it plays */
  function startSequence(c, id, { player: playerFacing = true, range = 0 } = {}) {
    if (!id || active) return false;
    const map = speakersFor(c, id);
    if (!map) { note('no speakers', id); return false; }
    const S0 = SEQUENCES26[id];
    const persona = (c.owner || c).persona;
    const voices = {}; for (const [role, who] of Object.entries(map)) voices[role] = lineVoice(who, role, persona);
    const me = { id, c: c.owner || c, map, voices, player: playerFacing, range, t0: clock, said: 0, done: false, handle: null, line: null, i: 0, gapT: 0.4, abort: null };
    const finish = (reason) => {
      if (me.done) return; me.done = true;
      if (active === me) active = null;
      const main = me.c;
      main.lastEnd = clock; main.played.add(id);
      if (reason === 'done' && main.place === 'kebab_counter' && /order|regular|post_valley|chilli/.test(id)) main.visits++;
      // your order in your hand (2026-10-23): the kebab, the snag - and the bin chickens are onto it (src/wildlife/food.js)
      let paid = true;
      if (reason === 'done' && me.player && main.place === 'kebab_counter' && /order|regular|post_valley|chilli/.test(id) && ctx.pay) {
        const it = orderFor(id);                                // (2026-10-26: you pay for it - src/kebabshop.js KEBAB_MENU)
        paid = !!ctx.pay(it.price, `${it.name} · ${main.shop || main.spot || 'kebab shop'}`);
        if (!paid) { ctx.toast?.(`Not enough cash: a ${it.name} is $${it.price}`, 2.6); setTimeout(() => { try { startSequence(main, 'kebab_payment_01', { player: true }); } catch { /* */ } }, 300); }
      }
      if (paid && reason === 'done' && me.player && ((main.place === 'kebab_counter' && /order|regular|post_valley|chilli/.test(id)) || main.place === 'sizzle')) {
        try { ctx.giveFood?.(main.place === 'sizzle' ? 'snag' : 'kebab'); } catch { /* no wildlife */ }
      }
      for (const who of Object.values(map)) who.talking = false;
      if (reason !== 'done') stats.aborted++;
      note('seq end', id, reason, me.said);
    };
    me.finish = finish;
    for (const who of Object.values(map)) who.talking = true;
    const es = engineSeq(id);
    if (es) {
      // the engine's roles: 'Speaker' (one person says it all), 'A' / 'B' (a pair), or the doc's names ('Owner', 'Tradie B')
      const em = {}, ev = {}, order = [...new Set(S0.lines.map(l => l.role))];
      for (const role of es.roles) {
        const who = map[role] || (role === 'Speaker' || role === 'A' ? map[order[0]] : role === 'B' ? map[order[1]] || map[order[0]] : null) || map[order[0]];
        em[role] = who; ev[role] = lineVoice(who, role in map ? role : who.role, persona);
      }
      try {
        me.handle = SEQ.start(id, { speakers: em, player: playerFacing, voices: ev, range: range || (playerFacing ? C26.walkOff : C26.ambientR),
          onEnd: r => finish(r?.reason || (r?.completed ? 'done' : 'ended')),
          onLine: (ln, i) => { me.said = i + 1; const who = map[ln?.role]; gestureFor(who, SEQUENCES26[id]?.lines?.[i]); } });
      } catch (e) { me.handle = null; note('engine failed', String(e).slice(0, 80)); }
      if (me.handle) { stats.engine++; stats.sequences++; active = me; note('seq engine', id); return true; }
    }
    stats.fallback++; stats.sequences++;
    active = me; note('seq', id, playerFacing ? 'player' : 'ambient');
    return true;
  }
  function gestureFor(who, ln) {
    if (!who?.h || !ln) return;
    const g = GESTURE_FOR[ln.emotion];
    if (g && Math.random() < 0.7) who.h.gesture?.(g);
  }
  // the small player (no src/sequences.js): each line in order, in the speaker's voice with the line's direction, the
  // next a beat after the last has been said; over when you walk off / drive off / start a fight / get wanted
  function stepFallback(dt) {
    const me = active; if (!me || me.handle) return;
    const main = me.c, S = SEQUENCES26[me.id];
    const d = Math.hypot(player.x - main.x, player.z - main.z);
    const why = (me.player && (d > C26.walkOff || (player.driving && main.place !== 'rideshare'))) ? 'walked_off'
      : (!me.player && d > (me.range || C26.ambientR + 8)) ? 'walked_off'
      : ctx.fighting?.() ? 'fight' : (ctx.wanted?.() || 0) > (me.wanted0 ??= (ctx.wanted?.() || 0)) ? 'wanted'
      : Object.values(me.map).some(w => !w.h || !w.on || w.down > 0) ? 'speaker_gone' : null;
    if (why) { me.line?.stop?.(); me.finish(why); return; }
    if (me.line && typeof me.line.live === 'function' && me.line.live()) return;      // still saying it
    if (me.line && !me.lineDone) { me.lineDone = true; me.gapT = 0.35; }
    if ((me.gapT -= dt) > 0) return;
    if (me.i >= S.lines.length) { me.finish('done'); return; }
    const ln = S.lines[me.i], who = me.map[ln.role];
    const link = ctx.link?.();
    me.i++; me.lineDone = false;
    if (!link?.sayLine) { me.line = null; me.gapT = 1.2 + ln.text.length * 0.05; ctx.subtitle?.(`${who.savedName || ln.role}: "${ln.text}"`, me.gapT); me.said++; return; }
    const prio = me.player ? PRIO.convo : PRIO.chatter;
    me.line = who.lineH = link.sayLine({ name: who.savedName || ln.role, text: ln.text, follow: () => ({ x: who.x, z: who.z }), speaker: who.h, key: who.npcIdentity.id, prio,
      shout: ln.intensity >= 0.85, r: { voice_id: me.voices[ln.role], emotion: ln.emotion, intensity: ln.intensity, delivery: ln.delivery || '' },
      share: !!(main.plan?.room || main.partner?.plan?.room),   // (online: the walk-in shop's lines reach the players near it - his chase too)
      valid: () => active === me }) || null;
    if (!me.line) { me.gapT = 0.6; me.lineDone = true; }
    else { me.said++; gestureFor(who, ln); }
  }

  // ---- the walk-in shop's order (2026-10-26): E at his counter opens the menu (src/kebabmenu.js); you pay, he calls it
  // back, walks to the spit and carves, wraps it at the bench, comes back and hands it over. T is a chat with him.
  let kbMenu = null, job = null, chase = null;
  // online (2026-10-29, pt-content; src/sim/named.js): the walk-in shop's man is one person for everyone. E at his counter
  // leases him to you (the room grants the first: a second customer is told he's busy); your game runs your order - or
  // the chase - and relays him (NPC kind kebab, KEBAB_STATE); every other screen hides its own copy of him by the lease
  // (never by distance: two players served at once drew him twice) and draws the relay in his look; your food handed
  // over, or the chase over and him back behind the counter: RETIRE, and he's everyone's again. Solo: always yours.
  const kbLease = createNamedLease({ index: NAMED.kebab_main, shared: () => SH(), now: () => clock });
  kbLease.onChange((mine, holder) => {
    if (!mine && kbMenu?.isOpen) kbMenu.close();   // (not ours: someone else got him first, or the room refused the lease for any reason - the menu goes, no order without him)
    if (!holder) { const m = roomMan(); kbFollow.sx = NaN; if (m && !mine && m.plan) { m.x = m.plan.x; m.z = m.plan.z; m.heading = m.baseHeading = m.plan.heading; m.walking = 0; if (m.h) { m.h.stopMove?.(0.3); m.h.setPos(m.x, W.groundY(m.x, m.z), m.z, m.heading); } } }   // (given back: behind his counter on every screen)
  });
  const roomMan = () => all.find(c => c.plan?.room && !c.companion) || null;
  // another player's lease: their relay of him (NPC kind kebab) is drawn on THIS screen's own copy of him - one body, his
  // own look - moved each display frame (followRelay) and playing what the record says (KEBAB_STATE: carving, wrapping)
  const kbFollow = { sx: NaN, sz: NaN, vx: 0, vz: 0 };
  let kbRelayT = -9, kbPoseT = 0;
  const KB_STALE = 20;   // s with no relay of him from his holder (by his shop) before this screen lets the lease go
  const KB_CLIP = { 3: ['Strum', 1], 4: ['Clap', 0.55] };
  function presentKebab(e) {
    const m = roomMan(); if (!m || !m.h) return;
    const t = performance.now() / 1000, dt = Math.max(0, Math.min(0.1, t - (kbPoseT || t))); kbPoseT = t;
    followRelay(kbFollow, e, dt);
    m.x = kbFollow.sx; m.z = kbFollow.sz; m.heading = m.baseHeading = e.ph; m.walking = e.ps || 0;
    m.h.setPos(m.x, W.groundY(m.x, m.z), m.z, m.heading);
    const c = KB_CLIP[e.state], name = m.h.moveName;
    if (c) { if (!name) { try { m.h.move(c[0], { mask: 'upper', speed: c[1] }); } catch { /* */ } } }
    else if (name === 'Strum' || name === 'Clap') { try { m.h.stopMove(0.3); } catch { /* */ } }
    m.h.update(dt, m.walking > 0.3 ? m.walking : 0, 'walk');
    kbRelayT = clock;
  }
  const pickOf = a => a[Math.floor(Math.random() * a.length)];
  const roomMain = c => { const m = c.owner || c; return m.plan?.room ? m : m.partner?.plan?.room ? m.partner : null; };
  const roomPt = (m, a, b) => { const w = m.plan.room.wall; return { x: w.x + w.nz * a + w.nx * b, z: w.z - w.nx * a + w.nz * b }; };
  const stopActive = () => { const a = active; if (a) { a.line?.stop?.(); a.handle?.abort?.('priority'); a.finish?.('priority'); } };
  const greetId = m => m.visits ? 'kebab_room_greet_3' : pickOf(['kebab_room_greet_1', 'kebab_room_greet_2']);
  function openMenu(m) {
    kbMenu ||= createKebabMenu({ money: () => player.money || 0, onConfirm: o => ordered(kbMenu.main, o), onSteal: o => stolen(kbMenu.main, o),
      onCancel: () => { const mm = kbMenu.main; if (mm && !job && (!active || active.c === mm)) { stopActive(); startSequence(mm, 'kebab_room_cancel', { player: true }); } } });
    kbMenu.main = m;

    kbMenu.open();
    if (!active && clock - m.lastEnd > 40) startSequence(m, greetId(m), { player: true });
    note('kebab menu', m.key);
  }
  function ordered(m, o) {
    const it = KEBAB_ITEMS.find(i => i.id === o.item); if (!m || !it) return;
    if (ctx.pay && !ctx.pay(o.total, `${o.label} · ${m.plan?.shop || m.spot || 'kebab shop'}`)) { ctx.toast?.(`Not enough cash: that's $${o.total}`, 2.6); return; }
    if (active?.c === m || (active && !active.player)) stopActive();
    const R = m.plan.room, back = Math.atan2(-R.wall.nx, -R.wall.nz), meat = !['falafel', 'chips'].includes(o.item);
    const spit = { ...roomPt(m, -1.15, -R.d + 0.95), face: back }, bench = { ...roomPt(m, 0.3, -R.d + 0.95), face: back }, home = { x: m.plan.x, z: m.plan.z, face: m.plan.heading };
    const steps = [{ seq: `kebab_room_conf_${o.item}` }];
    if (meat) steps.push({ to: spit, anim: 'Strum', seq: pickOf(['kebab_room_prep_1', 'kebab_room_prep_3']), min: 4.5 });
    else steps.push({ to: bench, anim: 'Clap', seq: o.item === 'falafel' ? 'kebab_room_prep_1' : null, min: 3.5 });
    if (meat && Math.random() < 0.6) steps.push({ seq: 'kebab_room_prep_2', anim: 'Strum', min: 1.5 });
    if (o.sauces?.includes('chilli')) steps.push({ seq: 'kebab_room_hot' });
    if (o.item !== 'chips') steps.push({ to: bench, anim: 'Clap', seq: 'kebab_room_wrap', min: 3 });
    steps.push({ to: home, seq: pickOf(['kebab_room_hand_1', 'kebab_room_hand_2', 'kebab_room_hand_3']), give: true, near: true });
    job = { main: m, o, it, steps, i: 0, t: 0 };
    try { ctx.onOrder?.(m, o); } catch { /* online's own trouble */ }   // (online: the players near the counter see what you ordered)
    note('kebab order', o.label, o.total);
  }
  // ---- grab it and run (2026-10-26, the owner: "allow stealing ... 2 stars and the kebab shop angry chase you and people
  // mock you"): the food's yours, 2 stars, he roars and comes out from behind the counter, through the shop and out the
  // door, then runs after you along the way you went (your trail: no running through walls). Close enough and he takes
  // it back; you outrun him (or 20 s, or a car) and he gives up and walks back. His son begs him to let it go; the people
  // around laugh at you in their own voices; the police are told it was a kebab (src/crime.js FIRST_CALL / ON_FOOT).
  const CH = { run: 4.4, walk: 1.5, catchR: 1.15, giveUpD: 40, giveUpT: 20, sayEvery: 4.5, angry: 180 };
  function moveTo(c, x, z, sp, dt) {
    const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
    if (d < 0.08) { c.walking = 0; return true; }
    const st = Math.min(d, sp * dt); c.x += dx / d * st; c.z += dz / d * st;
    c.heading = c.baseHeading = Math.atan2(dx, dz); c.walking = sp;
    c.h?.setPos(c.x, W.groundY(c.x, c.z), c.z, c.heading);
    return false;
  }
  function roomExit(m) {        // behind the counter -> round its end -> past the fridges -> the door -> the footpath
    const R = m.plan.room, cz = -R.d + 1.6, end = (-R.w / 2 + (0.15 - (R.w - 1) / 2)) / 2;
    return [roomPt(m, end, cz - 0.6), roomPt(m, end, cz + 0.75), roomPt(m, -0.35, Math.max(cz + 1.4, -2.6)), roomPt(m, 0, -0.25), roomPt(m, 0, 1.6)];
  }
  function mock(n, delay0 = 0) {
    const ps = ctx.peds?.() || [];
    const near = ps.filter(p => p?.h && !p.dead && !p.down && Math.hypot(p.x - player.x, p.z - player.z) < 24).sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z)).slice(0, n);
    near.forEach((p, i) => {
      const delay = delay0 + i * (0.9 + Math.random() * 0.8);
      const said = Reactions.say('kebab_theft_mock', { person: p, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: p.h, female: p.h?.look?.female, delay, name: 'Passer-by', share: !!SH() });   // (online: the players near hear the street laugh at the thief too)
      if (said) { stats.mocks = (stats.mocks || 0) + 1; setTimeout(() => { try { p.h?.gesture?.(Math.random() < 0.5 ? 'laugh' : 'point'); } catch { /* gone */ } }, delay * 1000); }
    });
    return near.length;
  }
  function stolen(m, o) {
    const it = KEBAB_ITEMS.find(i => i.id === o.item); if (!m || !it) return;
    try { ctx.giveFood?.(it.food); } catch { /* no wildlife */ }
    ctx.toast?.(`You nicked a ${o.label.replace(/^regular /i, '')}!`, 2.6);
    ctx.crime?.('kebab_theft', 2);
    if (active) stopActive();
    m.angryT = clock + CH.angry; m.walking = 0;
    chase = { m, o, phase: 'out', path: roomExit(m), i: 0, t: 0, sayT: 3.5, said: 0, trail: [{ x: player.x, z: player.z }], trailT: 0, went: [], wentT: 0, letgo: false, mock2: false };
    startSequence(m, 'kebab_room_thief', { player: false, range: 90 });
    mock(3, 1.2);
    stats.thefts = (stats.thefts || 0) + 1; note('kebab stolen', o.label);
  }
  function stepChase(dt) {
    const C = chase; if (!C) return;
    const c = C.m; C.t += dt;
    if (!c.h || !c.on) { if (C.phase !== 'back') return; }
    if ((C.trailT -= dt) <= 0) { C.trailT = 0.25; const l = C.trail[C.trail.length - 1]; if (Math.hypot(player.x - l.x, player.z - l.z) > 0.6) C.trail.push({ x: player.x, z: player.z }); if (C.trail.length > 400) C.trail.shift(); }
    const worker = c.partner;
    if (!C.letgo && C.t > 3 && !active && worker?.on) { C.letgo = true; startSequence(worker, 'kebab_room_letgo', { player: false, range: 90 }); }
    if (!C.mock2 && C.t > 9) { C.mock2 = true; mock(2); }
    if (C.phase === 'out') {
      const p = C.path[C.i];
      if (moveTo(c, p.x, p.z, CH.run, dt)) { C.i++; if (C.i >= C.path.length) { C.phase = 'run'; C.ti = 0; } }
      return;
    }
    if (C.phase === 'run') {
      if ((C.wentT -= dt) <= 0) { C.wentT = 0.4; C.went.push({ x: c.x, z: c.z }); }
      const d = Math.hypot(player.x - c.x, player.z - c.z);
      if (d < CH.catchR) {
        const took = !!ctx.takeFood?.();
        if (active) stopActive();
        startSequence(c, 'kebab_room_caught', { player: false, range: 90 });
        ctx.toast?.(took ? 'He caught you and took it back!' : 'He caught you!', 2.6);
        C.phase = 'back'; C.back = null; note('kebab thief caught', took); return;
      }
      if (d > CH.giveUpD || C.t > CH.giveUpT || player.driving || player.riding) {
        if (active && active.c === c) stopActive();
        if (!active) startSequence(c, 'kebab_room_giveup', { player: false, range: 90 });
        C.phase = 'back'; C.back = null; note('kebab chase over', d > CH.giveUpD ? 'outrun' : player.driving ? 'car' : 'tired'); return;
      }
      // along your trail: the next point of it he hasn't reached (the last one: straight at you)
      while (C.ti < C.trail.length - 1 && Math.hypot(C.trail[C.ti].x - c.x, C.trail[C.ti].z - c.z) < 1.0) C.ti++;
      const tgt = C.ti >= C.trail.length - 1 && d < 6 ? player : C.trail[C.ti];
      moveTo(c, tgt.x, tgt.z, CH.run, dt);
      if ((C.sayT -= dt) <= 0 && !active) { C.sayT = CH.sayEvery; startSequence(c, `kebab_room_chase_${(C.said++ % 3) + 1}`, { player: false, range: 90 }); }
      return;
    }
    // back: the way he came, into the shop, behind the counter
    if (!C.back) C.back = [...C.went.reverse(), ...roomExit(c).reverse(), { x: c.plan.x, z: c.plan.z }];
    if (!C.back.length) { chase = null; c.walking = 0; c.heading = c.baseHeading = c.plan.heading; c.h?.setPos(c.x, W.groundY(c.x, c.z), c.z, c.heading); return; }
    const p = C.back[0];
    if (moveTo(c, p.x, p.z, C.back.length > 6 ? CH.walk : CH.walk * 0.9, dt)) C.back.shift();
  }
  function stepJob(dt) {
    if (kbMenu?.isOpen) { const m = kbMenu.main; if (!m?.on || Math.hypot(player.x - m.talkAt.x, player.z - m.talkAt.z) > 4) kbMenu.close(); }
    const J = job; if (!J) return;
    const c = J.main, s = J.steps[J.i];
    if (!s) { job = null; c.walking = 0; c.baseHeading = c.plan.heading; return; }
    if (!c.h || !c.on) return;                                  // (his body's been let go: the order waits for him)
    if (s.to && !s.there) {
      const dx = s.to.x - c.x, dz = s.to.z - c.z, d = Math.hypot(dx, dz);
      if (d > 0.05) {
        const st = Math.min(d, 1.1 * dt); c.x += dx / d * st; c.z += dz / d * st;
        c.heading = c.baseHeading = Math.atan2(dx, dz); c.walking = 1.1;
        c.h.setPos(c.x, W.groundY(c.x, c.z), c.z, c.heading); return;
      }
      s.there = true; c.walking = 0; c.heading = c.baseHeading = s.to.face; c.h.setPos(c.x, W.groundY(c.x, c.z), c.z, c.heading);
    }
    if (s.near && Math.hypot(player.x - c.talkAt.x, player.z - c.talkAt.z) > 3.5) return;   // (he waits for you at the counter)
    if (!s.go) {
      if (active && active.c !== c && !active.player) stopActive();
      if (active) return;
      s.go = true; J.t = 0;
      if (s.seq && !startSequence(c, s.seq, { player: true })) s.seq = null;
    }
    J.t += dt;
    if (s.anim && !c.h.moveName) c.h.move(s.anim, { mask: 'upper', speed: s.anim === 'Clap' ? 0.55 : 1 });
    if (active?.c === c || J.t < (s.min || 0)) return;
    if (s.anim) c.h.stopMove?.(0.3);
    if (s.give) {
      try { ctx.giveFood?.(J.it.food); } catch { /* no wildlife */ }
      ctx.toast?.(`${J.o.label[0].toUpperCase()}${J.o.label.slice(1)}. Sahtein!`, 2.6); c.visits++;
    }
    J.i++;
  }

  // ---- T / E
  function candidates() {
    if (player.driving || player.riding || player.down > 0) return null;
    const fx = Math.sin(player.heading), fz = Math.cos(player.heading);
    let best = null, bs = 1e9;
    for (const c of list) {
      if (c.crowd && !c.owner) continue;
      const at = c.talkAt || c, dx = at.x - player.x, dz = at.z - player.z, d = Math.hypot(dx, dz);
      if (d > c.talkR) continue;
      const dot = (dx * fx + dz * fz) / Math.max(0.01, d);
      if (dot < (c.talkAt ? 0.15 : 0.3)) continue;
      const s = d - dot;
      if (s < bs) { bs = s; best = c; }
    }
    return best;
  }
  function begin(c, key) {
    const main = c.owner || c;
    if (active && (active.c === main)) {                       // talking already: T moves it on (the engine's "press")
      if (active.handle) SEQ?.advance?.(); else active.gapT = Math.min(active.gapT, 0.1);
      return true;
    }
    if (active && !active.player) { active.line?.stop?.(); active.handle?.abort?.('priority'); active.finish?.('priority'); }
    if (SEQ?.ambient && [main, ...(main.comps || []), main.partner].some(x => x && SEQ.holds?.(x))) SEQ.abort?.('priority', 'ambient');   // (you walked up mid-scene)
    const rm = roomMain(c);
    if (rm && key === 'E') {                                    // the walk-in shop: E is the menu
      if (job || kbMenu?.isOpen || chase) return true;
      if (clock < (rm.angryT || 0)) { if (!active) startSequence(rm, 'kebab_room_chase_1', { player: true }); ctx.toast?.(`${rm.savedName} won't serve you. Not after that.`, 2.4); return true; }
      if (!kbLease.take(rm.x, rm.z, NAMED_WHY.serve)) { ctx.toast?.(`${rm.savedName}'s serving someone. Be with you in a sec.`, 2.4); stats.busy = (stats.busy || 0) + 1; return true; }   // (online: he's another player's just now)
      openMenu(rm); return true;
    }
    if (rm && rm === main) {                                    // ... and T a chat: hello first, then src/cityai.js (a live conversation)
      if (chase) return true;
      if (job || (main.played.size && clock - main.lastEnd < C26.handoff)) { note('handoff', main.key); return false; }
      return startSequence(main, greetId(main), { player: true });
    }
    // a second T soon after a sequence: a real conversation (src/cityai.js picks them up: kind 'c26')
    if (key === 'T' && clock - main.lastEnd < C26.handoff && main.played.size) { note('handoff', main.key); return false; }
    const role = c.companion ? main : c;
    const id = chooseSequence(role.persona, { hour: hourNow(), visits: role.visits, played: role.played, spot: role.spot });
    const ok = startSequence(role, id, { player: true });
    if (!ok) {                                                  // (no sequence just now: a bark of theirs)
      const b = BARKS26[role.persona];
      if (b?.length) { sayBark(role, b[Math.floor(Math.random() * b.length)], PRIO.convo); return true; }
    }
    return ok;
  }
  function sayBark(c, [text, emotion, intensity, delivery], prio = PRIO.chatter) {
    const link = ctx.link?.(); if (!link?.sayLine || !c.h) return null;
    stats.barks++; c.barkAt = clock;
    return c.lineH = link.sayLine({ name: c.savedName || c.role, text, follow: () => ({ x: c.x, z: c.z }), speaker: c.h, key: c.npcIdentity.id, prio,
      r: { voice_id: lineVoice(c, c.role, c.persona), emotion, intensity, delivery: delivery || '' } });
  }

  // ---- every frame
  function update(dt) {
    for (const s of spins) if (s.parent?.visible) s.rotation.y += dt * 0.55;
    clock += dt;
    if (kbLease.sync()) {   // (online: the walk-in shop's man - another player's: out of sight here, their relay drawn; ours and done: given back)
      const m = roomMan();
      if (m && kbLease.busy) {
        const i = list.indexOf(m); if (i >= 0) list.splice(i, 1);           // (this screen doesn't run him: their relay moves him, or he's out of sight)
        const drawn = clock - kbRelayT < 0.6 && m.on;
        m.netHideT = drawn ? 0 : clock + 0.6; if (m.h && m.h.root.visible !== drawn) m.h.root.visible = drawn;
      }
      if (m && kbLease.mine && !job && !kbMenu?.isOpen && !chase) kbLease.give(m.x, m.z);
      // (another player's, but no relay of him for KB_STALE s while this screen is by his shop: the room's RETIRE missed
      //  us - he's nobody's here, behind his counter; the room refuses a lease while the holder really has him)
      if (m && kbLease.busy && clock - Math.max(kbRelayT, kbLease.since) > KB_STALE && m.plan && Math.hypot(player.x - m.plan.x, player.z - m.plan.z) < 60) kbLease.drop();
    }
    if ((scanT -= dt) <= 0) {
      scanT = 0.5;
      const h = hourNow(), dow = dowNow();
      list.length = 0;
      let made = 0;
      for (const c of all) {
        const main = c.owner || c;
        const car = main.car != null ? env.parked[main.car] : main.ute != null ? env.parked[main.ute] : null;
        const carOk = !car || !car.mesh || (car.mesh.parent && Math.hypot(car.mesh.position.x - car.x, car.mesh.position.z - car.z) < 0.6);
        const d = Math.max(Math.abs(c.x - player.x), Math.abs(c.z - player.z));
        // a shift starting or ending in front of you waits until you look away (src/sight.js): nobody blinks in or out
        let shift = onShift(main.persona, h, dow);
        if (!SH() && c.shift !== undefined && shift !== c.shift && d < C26.show && sight.seen(c.x, null, c.z, { r: 1, far: C26.show })) shift = c.shift;   // (online the room's shift, seen or not)
        c.shift = shift;
        const on = shift && carOk;
        if (c.h && (!on || d > C26.drop) && !pinned(c, d)) release(c, on ? 'far' : 'off');
        if (on && !c.h && d < C26.make && made < 2) {
          if (!POP?.allow || POP.allow('chars26', d < C26.show ? 2 : 1)) { spawn(c); made++; } else stats.held++;
        }
        c.on = on && !!c.h;
        const show = c.on && d < C26.show && !(c.netHideT > clock);   // (netHideT: another player's view of him is drawn in his place - remoteOwner)
        if (c.h && c.h.root.visible !== show) { c.h.root.visible = show; if (show) c.h.catchUpPose?.(); }
        c.shown = show;
        if (show) list.push(c);
      }
      for (const p of props) {
        const c = p.c, near = Math.max(Math.abs(c.x - player.x), Math.abs(c.z - player.z)) < C26.show, show = c.on && near;
        p.g.visible = p.room ? near : show;   // (the walk-in shop is there open or shut: its walls are)
        if (p.room) continue;                                     // (the walk-in shop: its own colliders, always there)
        if (c.on && !p.col && world.col) p.col = p.ring ? world.col.addPoly(p.ring, p.h, p.base != null ? p.base - 0.2 : p.h - 1.2) : world.col.addCircle(p.circle.x, p.circle.z, p.circle.r, 1.0);
        if (!c.on && p.col) { world.col.remove(p.col); p.col = null; }
      }
    }
    // bodies: idle (or seated at the wheel), heads to you when you're close, the talker turned to you
    for (const c of list) {
      const h = c.h; if (!h) continue;                          // (let go since the last scan)
      const d = Math.hypot(c.x - player.x, c.z - player.z);
      if (c.pose === 'stand' && (c.talking || c.faceTo || d < 5) && !c.plan?.counter && c.place !== 'pub' && job?.main !== c && chase?.m !== c) {
        const want = c.faceTo ? headingTo(c.x, c.z, c.faceTo.x, c.faceTo.z) : c.talking && active?.player ? headingTo(c.x, c.z, player.x, player.z) : c.baseHeading;
        const lim = clamp(angDiff(want, c.baseHeading), -0.9, 0.9);
        c.heading += angDiff(c.baseHeading + lim, c.heading) * Math.min(1, dt * 3);
        h.setPos(c.x, W.groundY(c.x, c.z), c.z, c.heading);
      }
      const y = d < 7 ? clamp(angDiff(headingTo(c.x, c.z, player.x, player.z), h.root.rotation.y), -1.1, 1.1) : 0;
      h.lookYaw = Math.abs(y) < 1.05 ? y : 0;
      if (d > 30 && (Math.floor(clock * 20) + (hashStr(c.key) & 3)) % 3) continue;
      h.update(dt * (d > 30 ? 3 : 1), c.walking || 0, c.pose === 'sit' ? 'sit' : 'walk');
      if (c.pose === 'sit' && !c.seatFit && h.glb && h.acc === 0) fitSeat(c);   // (once posed: under the roof)
    }
    stepJob(dt);
    stepChase(dt);
    stepFallback(dt);
    if (active?.handle && (active.handle.done || clock - active.t0 > 90)) active.finish(active.handle.done ? 'done' : 'timeout');
    // a fight by the kebab shop: the owner's "Not in my shop!"
    if (ctx.fighting?.() && clock - interruptT > 30) {
      const own = list.find(c => c.persona === 'kebab_owner_lebanese_1' && !c.companion && Math.hypot(c.x - player.x, c.z - player.z) < 9);
      if (own) { interruptT = clock; if (active) { active.line?.stop?.(); active.handle?.abort?.('fight'); active.finish?.('fight'); } startSequence(own, 'kebab_owner_interrupt', { player: true }); }
    }
    const quiet = !active && !SEQ?.active && !SEQ?.ambient && !ctx.quiet?.() && !player.driving;
    // NPC-to-NPC scenes near you: the kebab shop's chicken crisis, smoko, the sizzle queue, the CityCat. With the engine
    // loaded its ambient scheduler plays them (our situations, registered once its defaults are in); else ours does.
    if (SEQ?.ready && !situationsIn && !SH() && (SEQ.stats?.().situations?.length || 0) > 0) registerSituations();
    if (SH()) { if (quiet) sharedScenes(); }
    else if (quiet && !SEQ?.ready && (ambT -= dt) <= 0) {
      ambT = C26.ambientEvery[0] + Math.random() * (C26.ambientEvery[1] - C26.ambientEvery[0]);
      const near = list.filter(c => !c.companion && ROSTER[c.persona].amb && Math.hypot(c.x - player.x, c.z - player.z) < C26.ambientR);
      const c = near[Math.floor(Math.random() * near.length)];
      if (c) {
        const ids = ROSTER[c.persona].amb.filter(id => speakersFor(c, id));
        const id = ids[Math.floor(Math.random() * ids.length)];
        if (id && startSequence(c, id, { player: false })) stats.ambient++;
      }
    }
    // a bark now and then from whoever's working near you
    if (quiet && !SH() && (barkT -= dt) <= 0) {
      barkT = C26.barkEvery[0] + Math.random() * (C26.barkEvery[1] - C26.barkEvery[0]);
      const near = list.filter(c => !c.companion && BARKS26[c.persona] && Math.hypot(c.x - player.x, c.z - player.z) < 12 && clock - c.lastEnd > 20 && clock - (c.barkAt ?? -99) > 20);
      const c = near[Math.floor(Math.random() * near.length)];
      if (c) { const b = BARKS26[c.persona]; sayBark(c, b[Math.floor(Math.random() * b.length)]); }
    }
    // walking / riding past one of them (within passR): now and then they say something as you go by - one of their own
    // recorded lines, dealt from their own bag (never the same twice running), not over anyone else's speech
    // (going past: walking or riding, not stopped in front of them to talk, not a teleport; within passR but not at arm's length)
    const pv = dt > 0 ? Math.hypot(player.x - passPx, player.z - passPz) / dt : 0;
    passPx = player.x; passPz = player.z;
    const moving = pv > 0.8 && pv < 15;
    const quietPass = moving && !active && !SEQ?.active && !ctx.quiet?.() && !player.driving;
    for (const c of list) {
      if (c.companion || !BARKS26[c.persona]) continue;
      const dd = Math.hypot(c.x - player.x, c.z - player.z), near = dd < C26.passR && dd > 3, was = c.passNear;
      c.passNear = near;
      if (!near || was || !quietPass || clock < passGapT || clock < (c.passT || 0) || clock - c.lastEnd < 15 || clock - (c.barkAt ?? -99) < 15 || c.talking) continue;
      c.passT = clock + C26.passCooldown;                       // (a pass that says nothing still counts: the chance is per pass)
      if (Math.random() > C26.passChance) continue;
      if (sayBark(c, nextBark(c))) { passGapT = clock + C26.passGap; stats.passing++; }
    }
  }
  // online: the scenes and barks of the shared schedule (SHARED26) - for each character near you, window w of the world's
  // ticks holds a scene (or a bark) when hash01(seed, char, key, w) is under its chance, at a hashed tick in the window,
  // the sequence / line by hash too; each is played once here, when you are near enough at that tick
  function sharedScenes() {
    const sh = SH(); if (!sh) return;
    const T = sh.tick(), seed = sh.seed;
    for (const c of list) {
      if (c.companion || !c.h) continue;
      const d = Math.hypot(c.x - player.x, c.z - player.z), ck = c.sk ?? (c.sk = strHash(c.key));
      const amb = ROSTER[c.persona]?.amb;
      if (amb && d < C26.ambientR) {
        const w = Math.floor(T / SHARED26.sceneTicks), h = hash32(seed, DOMAIN.char, ck, w, 1), at = w * SHARED26.sceneTicks + (h % SHARED26.sceneTicks);
        if (c.sceneW !== w && h / 4294967296 < SHARED26.sceneP && T >= at && T - at < SHARED26.late) {
          c.sceneW = w;
          const ids = amb.filter(id => speakersFor(c, id)), id = ids.length ? ids[hash32(seed, DOMAIN.char, ck, w, 2) % ids.length] : null;
          if (id && startSequence(c, id, { player: false })) { stats.ambient++; return; }
        }
      }
      const b = BARKS26[c.persona];
      if (b && b.length && d < 12) {
        const w = Math.floor(T / SHARED26.barkTicks), h = hash32(seed, DOMAIN.char, ck, w, 3), at = w * SHARED26.barkTicks + (h % SHARED26.barkTicks);
        if (c.barkW !== w && h / 4294967296 < SHARED26.barkP && T >= at && T - at < SHARED26.late) { c.barkW = w; sayBark(c, b[hash32(seed, DOMAIN.char, ck, w, 4) % b.length]); return; }
      }
    }
  }
  // the next of c's own lines: every one before any repeats, never the same twice running
  function nextBark(c) {
    const all = BARKS26[c.persona];
    if (!c.barkBag?.length) {
      c.barkBag = all.map((_, i) => i);
      for (let i = c.barkBag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [c.barkBag[i], c.barkBag[j]] = [c.barkBag[j], c.barkBag[i]]; }
      if (c.barkBag.length > 1 && c.barkBag[c.barkBag.length - 1] === c.lastBark) c.barkBag.unshift(c.barkBag.pop());
    }
    c.lastBark = c.barkBag.pop();
    return all[c.lastBark];
  }

  const PROMPT = { kebab_counter: 'T — order at the counter', rideshare: 'T — chat to the driver', sizzle: 'T — grab a snag', pub: 'T — talk to the bartender' };
  return {
    list, all, plan, stats, get active() { return active; }, get engine() { return SEQ; }, get log() { return log; },
    get chasing() { return chase ? chase.m : null; },   // (the shop man after a thief: the online mode relays him while he runs)
    /** online (src/main.js registerOnlineNpcs): the walk-in shop's man while he works for you - serving, at the spit, at
     *  the bench, after a thief - with what he is doing (src/sim/net.js KEBAB_STATE: 1 chase, 2 serve, 3 carve, 4 wrap) */
    /** online: the room's shared world - fn() -> online.shared or null (src/main.js WORLD:PEOPLE) */
    setShared: fn => { ctx.shared = fn; },
    kebabRelay(out) {
      out.length = 0;
      if (kbLease.online && !kbLease.mine) return out;   // (online: only the game that holds him relays him - a refused lease drew a second man)
      const m = chase ? chase.m : job ? job.main : kbMenu?.isOpen ? kbMenu.main : null;
      if (m && m.h && m.on) { const s = job && job.main === m ? job.steps[job.i] : null; m.netState = chase ? 1 : s && s.anim === 'Strum' && s.there ? 3 : s && s.anim === 'Clap' && s.there ? 4 : 2; out.push(m); }
      return out;
    },
    /** online: another player's kebab man is drawn at work at (x, z) - this screen's own man there steps out of sight for
     *  a moment (renewed each frame it lasts), unless he is busy with you. -> his look (to draw the other one in), or null */
    remoteOwner(x, z) {
      if (kbLease.online) { const m = roomMan(); return m ? m.look || (m.look = makeLook(m)) : null; }   // (the room's lease hides him now, not distance)
      let m = null, bd = 30;
      for (const c of all) { if (!c.plan?.room || c.companion) continue; const d = Math.hypot(c.x - x, c.z - z); if (d < bd) { bd = d; m = c; } }
      if (!m) { for (const c of all) if (c.plan?.room && !c.companion && Math.hypot(c.plan.x - x, c.plan.z - z) < 30) { m = c; break; } }
      if (!m) return null;
      const mine = (job && job.main === m) || (chase && chase.m === m) || (kbMenu?.isOpen && kbMenu.main === m) || active?.c === m;
      if (!mine) { m.netHideT = clock + 0.6; if (m.h && m.h.root.visible) m.h.root.visible = false; const i = list.indexOf(m); if (i >= 0) list.splice(i, 1); }
      return m.look || (m.look = makeLook(m));
    },
    /** online: the look of the walk-in shop's man nearest (x, z) (another player's view of him is drawn in it) */
    kebabLook(x, z) { let best = null, bd = 1e9; for (const c of all) { if (!c.plan?.room || c.companion) continue; const d = Math.hypot(c.plan.x - x, c.plan.z - z); if (d < bd) { bd = d; best = c; } } return best ? best.look || (best.look = makeLook(best)) : null; },
    update,
    /** (tests / debug) is c pinned to their body now; let c's body go now (false: pinned or no body) */
    pinned: c => pinned(c), release: c => (pinned(c) ? false : release(c, 'debug')),
    /** bodies made now (resident rigs of ours) */
    resident: () => all.reduce((n, c) => n + (c.h ? 1 : 0), 0),
    /** T: someone of ours in front of you -> their sequence (true), else false (src/cityai.js has it) */
    talk() { const c = candidates(); return c ? begin(c, 'T') : false; },
    /** loading (src/main.js warmShaders): the materials made on demand in play - the wound-down window glass - so their
     *  programs are built on the loading screen (the first rideshare car was a 170 ms frame) */
    warmMaterials() {
      const glass = vehicleMats?.glassMat;
      if (glass && !openGlass) { openGlass = glass.clone(); openGlass.transparent = true; openGlass.opacity = 0.16; openGlass.depthWrite = false; openGlass.name = 'c26-open-glass'; }
      return openGlass ? [openGlass] : [];
    },
    /** E: the counter, the sizzle, a driver's window */
    interact() {
      const m = kbLease.busy ? roomMan() : null;   // (online, he's another player's: his counter still answers - he's busy)
      if (m?.talkAt && Math.hypot(player.x - m.talkAt.x, player.z - m.talkAt.z) < (m.talkR || 2.5) + 0.5) { ctx.toast?.(`${m.savedName}'s serving someone. Be with you in a sec.`, 2.4); stats.busy = (stats.busy || 0) + 1; return true; }
      const c = candidates(); return c && (c.talkAt || c.place === 'rideshare') ? begin(c, 'E') : false;
    },
    /** online (src/main.js registerOnlineNpcs: npcKind('kebab')): another player's relay of the walk-in shop's man is drawn
     *  on this screen's own copy of him while he's leased to them (never a second man); otherwise npcs.js draws it */
    /** online (src/dev/netdump.js): the walk-in shop's man as this screen has him - mode 'solo' | 'idle' | 'mine' | 'theirs' */
    kebabView() { const m = roomMan(); return m ? { mode: !kbLease.online ? 'solo' : kbLease.mine ? 'mine' : kbLease.busy ? 'theirs' : 'idle', holder: kbLease.holder, x: m.x, z: m.z, shown: !!(m.h && m.h.root.visible), move: m.h?.moveName || '' } : null; },
    kebabPresenter: { hide: e => { if (!kbLease.busy || e.owner !== kbLease.holder) return false; presentKebab(e); return true; } },
    prompt() {
      { const m = kbLease.busy ? roomMan() : null; if (m?.talkAt && Math.hypot(player.x - m.talkAt.x, player.z - m.talkAt.z) < (m.talkR || 2.5) + 0.5) return `${m.savedName}'s serving someone`; }
      const c = candidates(); if (!c) return ''; const main = c.owner || c;
      const rm = roomMain(c);
      if (rm) {
        if (kbMenu?.isOpen || chase) return '';
        if (clock < (rm.angryT || 0)) return `${rm.savedName} won't serve you`;
        if (kbLease.busy) return `${rm.savedName}'s serving someone`;
        if (job) return job.steps[job.i]?.give ? `${rm.savedName}'s bringing your order` : `${rm.savedName}'s making your order · T — chat`;
        return `E — order · T — talk to ${main.savedName}`;
      }
      if (main.place === 'kebab_counter' && main.played.size && clock - main.lastEnd < C26.handoff && !active) return `T — chat with ${main.savedName}`;   // (the second T: the live conversation, src/cityai.js)
      if (main.place === 'kebab_counter') return 'T — order a kebab ($14)';
      return PROMPT[main.place] || (main.played.size && clock - main.lastEnd < C26.handoff ? '' : `T — talk to ${main.savedName}`);
    },
    /** debug / tests: __game.chars26.goto('kebab') -> puts you in front of the first one of that place / persona */
    find(q) { return all.find(c => !c.companion && (c.place === q || c.persona === q || c.key.startsWith(q))) || null; },
    play(key, id) { const c = byKey.get(key) || this.find(key); return c ? startSequence(c, id || chooseSequence(c.persona, { hour: hourNow(), played: c.played, spot: c.spot }), { player: true }) : false; },
    /** (tests) the walk-in shop's menu, the order he's making; place an order */
    get kebabMenu() { return kbMenu; }, get kebabJob() { return job; }, get kebabChase() { return chase; }, get kebabLease() { return kbLease; },
    /** (tests: src/dev/netdump.js) grab an order and run, as the menu's steal does */
    debugSteal(item = 'chicken') { const m = roomMan(); if (!m || !kbLease.take(m.x, m.z, NAMED_WHY.steal)) return false; kbMenu?.isOpen && kbMenu.close(); stolen(m, { item, label: `regular ${item} kebab`, total: 17 }); return !!chase; },
    /** (tests) open the menu at his counter as E does -> true when it opened */
    debugOrder(item = 'chicken') { const m = roomMan(); if (!m || !begin(m, 'E') || !kbMenu?.isOpen) return false; kbMenu.close(); ordered(m, { item, label: `regular ${item} kebab`, total: 17, sauces: [] }); return !!job; }, kebabOrder(o) { const m = all.find(x => x.plan?.room); if (m) ordered(m, o); return !!job; },
    stop() { const a = active; if (a) { a.line?.stop?.(); a.handle?.abort?.('priority'); a.finish?.('priority'); } },   // (a: stopping the line clears `active`)
  };
}
