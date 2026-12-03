// River traffic (src/river/*): who is out on the Brisbane River around you - kayakers and paddleboarders along the
// banks, a rowing eight up and down the reach with its coach's tinny behind, tinnies, runabouts, a cruiser, a tug, the
// odd yacht on a mooring, jet skis (cruising, carving S-turns, jumping a ferry's wake, one towing a tube). Pure: no
// three.js, so tools/test_river.mjs runs it on the real map in Node.
//
//   const sim = createRiverTraffic(W, net, o)   net: src/ferry/route.js buildFerryNet (open / clear / normalAt / berths)
//   sim.step(dt, env)       env: { px, pz (the player), boxes: [{x, z, h, u, len, wid}] (ferries, the police launch,
//                           pontoons, jet skis, you: what the craft give way to), hidden(x, z, r) -> may something
//                           appear / vanish there, hour (0..24) }
//   sim.list                the live craft: { type, spec, x, z, h, v, phase, ... }
//   sim.reset() / stats / riverDist(x, z) / moorings     (o.onPush(craft, box, metres, way): debug, each hard push-out)
//   sim.events              this step's events [{ kind, c }]: 'overboard' (you rammed it: everyone aboard is in the
//                           water - src/river/crew.js swims them), 'jump' / 'land' (a jet ski over a ferry's wake),
//                           'greet' (a paddler passing close to you), 'cox' (the cox calling the stroke, near you)
//   o.onSpawn(c) / o.onRemove(c)   the crew's looks / bodies (src/river/index.js, crew.js)
//
// Whoever is aboard drives it (c.crew people; c.empty when they've gone over the side: the craft just drifts). They
// know what's going on round them (c.attn: a ferry passing close, you nearby): paddlers and rowers ease off and look,
// paddle hard when a ferry's path is theirs; a tinny's mate anchors to fish now and then (c.rod: the cast and reel).
//
// How they go: each craft follows the river by its distance field (net.clear: metres to the nearest bank), holding its
// own distance off the bank - kayaks and paddleboards close in (6-15 m), the rowing eight further out, the powered
// boats out in the stream keeping to the right (starboard) side, the CityCats' channel down the middle left to them.
// At the ends of the play area (and a rowing crew at the end of its piece) they turn round. They give way: anything
// in a box ahead of a ferry (its length and its next ~9 s of travel) moves out of its path sideways, and nothing is
// ever inside a ferry, a pontoon or another boat (pushed clear: tests check it). The steering runs at the simulation
// LOD's rate (src/simlod.js: far craft steer rarely, but move every step, so nothing stutters); spawned out of your
// sight round you while you're near the river, removed when far, none at all away from it. No allocation per step.
//
// A busy river, the way the streets are (2026-10-18): ~40 craft round you on a PC (16 on a phone) in three tiers, as the
// road traffic does (src/osm/traffic.js, src/farcars.js): near you every craft steers every step and is drawn in full;
// further off (RIVER_SIMLOD per tier) they steer in batches on the river's lanes only (no craft-to-craft look-ahead) and
// are drawn as the far versions (src/river/models.js 'far': one draw for all of them). The real CBD reach (places from
// the map: src/osm, the ferry terminals) - parody names only, nothing real written anywhere:
//   the paddlewheelers ("Kingfisher River Queen" style) out of the Eagle Street pier, up past the Botanic Gardens and
//   down past the Kangaroo Point cliffs toward the Story Bridge; the heritage timber tour boat ("Mirabelle") from the
//   Cultural Centre pontoon upriver; the kayak / paddleboard tours ("Riverlark") in a line along the Kangaroo Point bank
//   from the Naval Stores pontoon under the cliffs; the rowing crews upriver (toward the William Jolly reach); the
//   Kangaroo Point marina beside Holman Street and the pile moorings toward the Story Bridge (statics: drawn, given way
//   to, never simulated); tinnies, runabouts, cruisers, jet skis in pairs, yachts and dinghies under sail, party boats
//   and houseboats (lit after dark), a volunteer rescue boat.
import { simState, tier as simTier, due as simDue } from '../simlod.js';
import { seatsOf, ROPE } from './seats.js';
import { buildRiverLanes, reseed, craftAt, placeOf, capsizeState } from '../sim/riversched.js';
import { rngOf, DOMAIN } from '../sim/worldseed.js';

const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// the craft: dims (m), cruise speed range (m/s), turn rate (rad/s), the distance off the bank they hold (m: lane; a
// mid-river boat's far end is past the middle - it holds the middle's side), how hard they paddle / row (stroke: Hz)
export const CRAFT = Object.freeze({
  kayak:    { group: 'paddle', variant: 0, len: 4.3, wid: 0.7, span: 2.3, speed: [1.3, 1.8], turn: 0.75, lane: [6, 13], stroke: 0.55, paddle: true },
  kayak2:   { group: 'paddle', variant: 1, len: 5.4, wid: 0.8, span: 2.3, speed: [1.6, 2.1], turn: 0.6, lane: [7, 14], stroke: 0.6, paddle: true },
  sup:      { group: 'paddle', variant: 2, len: 3.2, wid: 0.8, span: 1.2, speed: [0.8, 1.15], turn: 0.6, lane: [5, 10], stroke: 0.45, paddle: true },
  eight:    { group: 'boat', variant: 0, len: 17.6, wid: 0.6, span: 7.2, speed: [3.4, 4.6], turn: 0.13, lane: [24, 38], stroke: 0.4, rowing: true, upriver: true },
  tinny:    { group: 'boat', variant: 1, alt: 2, len: 3.9, wid: 1.6, span: 1.6, speed: [3.6, 6.0], turn: 0.6, lane: [22, 55], powered: true, wake: 0.6 },
  runabout: { group: 'boat', variant: 3, len: 5.9, wid: 2.2, span: 2.2, speed: [7.5, 11], turn: 0.45, lane: [40, 75], powered: true, wake: 1 },
  cruiser:  { group: 'boat', variant: 4, len: 10.5, wid: 3.4, span: 3.4, speed: [4.2, 5.8], turn: 0.24, lane: [45, 80], powered: true, wake: 1 },
  tug:      { group: 'boat', variant: 6, len: 13.6, wid: 5.0, span: 5.0, speed: [2.4, 3.2], turn: 0.14, lane: [55, 90], powered: true, wake: 0.8 },
  yacht:    { group: 'boat', variant: 5, len: 9.5, wid: 3.0, span: 3.0, speed: [0, 0], turn: 0, lane: [9, 13], moored: true },
  jetski:   { group: 'boat', variant: 7, len: 3.3, wid: 1.2, span: 1.3, speed: [8, 14], turn: 1.25, lane: [28, 75], powered: true, wake: 0.7, jetski: true },
  tube:     { group: 'boat', variant: 8, len: 2.0, wid: 1.9, span: 1.9, speed: [0, 0], turn: 0, lane: [28, 75], towed: true },
  four:     { group: 'boat', variant: 9, len: 12.4, wid: 0.6, span: 7.2, speed: [3.2, 4.2], turn: 0.17, lane: [22, 38], stroke: 0.42, rowing: true, upriver: true },
  sailboat: { group: 'boat', variant: 10, len: 9.5, wid: 3.0, span: 3.0, speed: [2.2, 3.4], turn: 0.25, lane: [35, 75], sail: true, heel: 0.13 },
  dinghy:   { group: 'boat', variant: 11, len: 4.2, wid: 1.5, span: 1.5, speed: [1.8, 3.0], turn: 0.6, lane: [18, 55], sail: true, heel: 0.22 },
  party:    { group: 'boat', variant: 12, len: 13.5, wid: 4.6, span: 4.6, speed: [2.2, 3.2], turn: 0.18, lane: [45, 90], powered: true, wake: 0.5 },
  houseboat:{ group: 'boat', variant: 13, len: 11, wid: 4.0, span: 4.0, speed: [1.4, 2.2], turn: 0.2, lane: [30, 60], powered: true, wake: 0.35 },
  cruise:   { group: 'boat', variant: 14, len: 24, wid: 6.0, span: 6.0, speed: [2.8, 3.8], turn: 0.12, lane: [50, 100], powered: true, wake: 0.8, wheel: true, routed: true },
  heritage: { group: 'boat', variant: 15, len: 17, wid: 4.2, span: 4.2, speed: [2.6, 3.4], turn: 0.15, lane: [40, 80], powered: true, wake: 0.6, routed: true },
  rescue:   { group: 'boat', variant: 16, len: 8, wid: 2.8, span: 2.8, speed: [5, 8], turn: 0.4, lane: [40, 85], powered: true, wake: 0.9 },
});
// the far version of each type (src/river/models.js VARIANTS.far)
export const FAR_OF = Object.freeze({ kayak: 'kayak', kayak2: 'kayak2', sup: 'sup', eight: 'eight', four: 'four', tinny: 'tinny', runabout: 'runabout',
  cruiser: 'cruiser', yacht: 'yacht', tug: 'tug', jetski: 'jetski', tube: 'tube', sailboat: 'sailboat', dinghy: 'dinghy', party: 'party',
  houseboat: 'houseboat', cruise: 'cruise', heritage: 'heritage', rescue: 'rescue' });
// how many of each, by the hour (shares of the moving target): paddlers by day (rowers early), a few boats into the night
// (the routed boats - the paddlewheelers, the heritage boat - and the tours run on their own: ROUTES, TOURS below)
function shares(hour, out) {
  const h = ((hour % 24) + 24) % 24, day = h >= 6 && h < 18.5, dusk = (h >= 18.5 && h < 20) || (h >= 5 && h < 6), early = h >= 5 && h < 9;
  out.kayak = day ? 2.0 : dusk ? 0.6 : 0.04;
  out.kayak2 = day ? 1.0 : dusk ? 0.3 : 0;
  out.sup = day ? 1.2 : dusk ? 0.3 : 0;
  out.eight = early ? 1.6 : day ? 0.6 : 0;
  out.four = early ? 1.2 : day ? 0.5 : 0;
  out.tinny = day ? 4.5 : 1.5;
  out.runabout = day ? 3.5 : 0.8;
  out.cruiser = day ? 2.2 : 1.2;
  out.tug = 0.25;
  out.jetski = day ? 2.2 : dusk ? 0.6 : 0.1;
  out.sailboat = day ? 1.6 : dusk ? 0.5 : 0.1;
  out.dinghy = day ? 1.0 : 0;
  out.party = day ? 0.5 : 1.8;
  out.houseboat = day ? 0.9 : 0.5;
  out.rescue = 0.3;
  return out;
}
const CAP = Object.freeze({ eight: 2, four: 2, tug: 1, cruiser: 5, runabout: 8, tinny: 10, sup: 5, kayak: 6, kayak2: 4, jetski: 8, sailboat: 4,
  dinghy: 3, party: 2, houseboat: 3, rescue: 1 });
const JET_MODES = ['carve', 'carve', 'wake', 'wake', 'cruise', 'tow'];   // (what a jet ski is out doing)
const G = 13;                // the game's gravity (a jet ski in the air)
const TRAIL = 48, TRAIL_STEP = 0.6;   // a jet ski's track: 48 points 0.6 m apart (28 m: more than the rope)

// the budgets (src/main.js passes phone: TOUCH || LITE)
//   craft      moving craft round you (the groups, the tours and the routed boats count)
//   nearR      the near ring: drawn in full (src/river/index.js, at most nearPaddle / nearBoat of them, the nearest), the
//              rest the far versions; hide: not drawn past it
//   routes     paddlewheelers on the river at once (the heritage boat: one); statics: the marina rows and pile moorings
export const RIVER = Object.freeze({
  pc: Object.freeze({ craft: 40, moored: 0, spawnIn: 45, spawnOut: 270, despawn: 430, hide: 460, near: 560, nearR: 140, nearPaddle: 16, nearBoat: 16, routes: 2, tour: 5 }),
  phone: Object.freeze({ craft: 16, moored: 0, spawnIn: 55, spawnOut: 250, despawn: 320, hide: 300, near: 360, nearR: 80, nearPaddle: 8, nearBoat: 6, routes: 1, tour: 4 }),
});
// the simulation LOD (src/simlod.js) per tier: near every step; mid and far they steer in batches, lanes only
export const RIVER_SIMLOD = Object.freeze({ activeIn: 120, activeOut: 140, proxyIn: 280, proxyOut: 320, reduced: 0.15, reducedHidden: 0.3, proxy: 0.8, dwell: 1.5, ttc: 5, hiddenNear: 40 });
export const RIVER_SIMLOD_PHONE = Object.freeze({ activeIn: 70, activeOut: 85, proxyIn: 170, proxyOut: 200, reduced: 0.2, reducedHidden: 0.4, proxy: 1.0, dwell: 1.5, ttc: 5, hiddenNear: 30 });
const AHEAD_T = 9;          // s of a ferry's travel the craft keep out of
const MARGIN = 4;           // m round a ferry they keep (plus their own size)
const PLAY_PAD = 35;        // m in from the play area's edge they turn round
const HULL_PALETTE = [[0.95, 0.35, 0.12], [0.98, 0.78, 0.12], [0.16, 0.5, 0.86], [0.85, 0.14, 0.16], [0.18, 0.62, 0.36], [0.95, 0.95, 0.93], [0.1, 0.65, 0.7], [0.55, 0.25, 0.6]];
const BOAT_PALETTE = [[0.12, 0.2, 0.42], [0.1, 0.3, 0.55], [0.35, 0.4, 0.42], [0.16, 0.42, 0.28], [0.62, 0.12, 0.12], [0.82, 0.84, 0.86], [0.05, 0.05, 0.06]];
const YACHT_COLS = [[0.1, 0.2, 0.45], [0.75, 0.12, 0.12], [0.1, 0.4, 0.3], [0.9, 0.9, 0.9]];
const CREW_PALETTE = [[0.1, 0.2, 0.55], [0.75, 0.1, 0.12], [0.1, 0.45, 0.25], [0.95, 0.75, 0.1], [0.4, 0.15, 0.5], [0.05, 0.05, 0.07], [0.9, 0.9, 0.92], [0.2, 0.55, 0.8]];

const BURNT_HULL = Object.freeze({ r: 0.035, g: 0.03, b: 0.028 });   // (charred: a craft a rocket got)
export function createRiverTraffic(W, net, o = {}) {
  const B = o.phone ? RIVER.phone : RIVER.pc, SL = o.phone ? RIVER_SIMLOD_PHONE : RIVER_SIMLOD;
  let rnd = o.rng || Math.random;
  const PLAY = W.meta.playBoxes?.[0] || W.meta.play;          // [x0, z0, x1, z1] (the river's stretch: the first box; the Valley adds no river)
  const inPlayPad = (x, z, p = PLAY_PAD) => x > PLAY[0] + p && x < PLAY[2] - p && z > PLAY[1] + p && z < PLAY[3] - p;
  const berths = Object.values(net.berths || {});
  const nearBerth = (x, z, r) => { for (const b of berths) if (hyp(b.x - x, b.z - z) < r || hyp(b.pontoon.x - x, b.pontoon.z - z) < r) return true; return false; };

  // ---------------------------------------------------------------- how far the river is (coarse: 16 m blocks)
  const BS = 16, bw = Math.ceil(net.GW * net.C / BS), bh = Math.ceil(net.GH * net.C / BS);
  const rdist = new Float32Array(bw * bh).fill(1e9);
  {
    const per = BS / net.C;
    for (let gz = 0; gz < net.GH; gz++) for (let gx = 0; gx < net.GW; gx++) {
      if (!net.wetAt(gz * net.GW + gx)) continue;
      const x = net.x0 + gx * net.C + 1, z = net.z0 + gz * net.C + 1;
      if (!inPlayPad(x, z, 0)) continue;
      rdist[Math.floor(gz / per) * bw + Math.floor(gx / per)] = 0;
    }
    const a = BS, d = BS * Math.SQRT2;
    for (let z = 0; z < bh; z++) for (let x = 0; x < bw; x++) {
      const i = z * bw + x; let v = rdist[i];
      if (x > 0) v = Math.min(v, rdist[i - 1] + a);
      if (z > 0) { v = Math.min(v, rdist[i - bw] + a); if (x > 0) v = Math.min(v, rdist[i - bw - 1] + d); if (x < bw - 1) v = Math.min(v, rdist[i - bw + 1] + d); }
      rdist[i] = v;
    }
    for (let z = bh - 1; z >= 0; z--) for (let x = bw - 1; x >= 0; x--) {
      const i = z * bw + x; let v = rdist[i];
      if (x < bw - 1) v = Math.min(v, rdist[i + 1] + a);
      if (z < bh - 1) { v = Math.min(v, rdist[i + bw] + a); if (x < bw - 1) v = Math.min(v, rdist[i + bw + 1] + d); if (x > 0) v = Math.min(v, rdist[i + bw - 1] + d); }
      rdist[i] = v;
    }
  }
  /** metres (to ~16) from (x, z) to the river in the play area */
  function riverDist(x, z) {
    const bx = Math.floor((x - net.x0) / BS), bz = Math.floor((z - net.z0) / BS);
    if (bx < 0 || bz < 0 || bx >= bw || bz >= bh) return 1e9;
    return rdist[bz * bw + bx];
  }

  // ---------------------------------------------------------------- the bank's normal (away from the nearest bank)
  const _n = { x: 0, z: 0 };
  function normalAt(x, z, r = 4) {
    const gx = net.clear(x + r, z) - net.clear(x - r, z), gz = net.clear(x, z + r) - net.clear(x, z - r);
    const l = hyp(gx, gz);
    if (l < 1e-6) { _n.x = 0; _n.z = 0; return _n; }
    _n.x = gx / l; _n.z = gz / l; return _n;
  }
  // the craft's whole footprint (bow, middle, stern, oars / beam either side) on open water with room
  function fits(spec, x, z, h) {
    const fx = Math.sin(h), fz = Math.cos(h), half = spec.len / 2, side = spec.span / 2 + 0.6;
    if (net.clear(x, z) < side) return false;
    if (net.clear(x + fx * half, z + fz * half) < 0.8 + spec.wid / 2) return false;
    if (net.clear(x - fx * half, z - fz * half) < 0.8 + spec.wid / 2) return false;
    return net.open(x + fx * half, z + fz * half) && net.open(x - fx * half, z - fz * half) && net.open(x, z);
  }

  // ---------------------------------------------------------------- moorings: a few yachts along the quieter banks
  const moorings = [];
  {
    const cand = [];
    for (let gz = 0; gz < net.GH; gz += 3) for (let gx = 0; gx < net.GW; gx += 3) {
      if (!net.wetAt(gz * net.GW + gx)) continue;
      const x = net.x0 + gx * net.C + 1, z = net.z0 + gz * net.C + 1, c = net.clear(x, z);
      if (c < 10 || c > 12 || !inPlayPad(x, z, 60)) continue;
      if (nearBerth(x, z, 110)) continue;
      if (W.riverBridges && W.riverBridges.maskAt(x, z)) continue;
      // (nowhere near a bridge: none of its deck within 70 m)
      let bridge = false;
      for (let k = 0; k < 8 && !bridge; k++) { const a = k * Math.PI / 4; if (W.riverBridges?.maskAt?.(x + Math.cos(a) * 70, z + Math.sin(a) * 70)) bridge = true; }
      if (bridge) continue;
      const n = normalAt(x, z, 6);
      if (!n.x && !n.z) continue;
      const h = Math.atan2(-n.z, n.x);                       // (along the bank: t = (-n.z, n.x), heading atan2(tx, tz))
      if (!fits(CRAFT.yacht, x, z, h)) continue;
      cand.push({ x, z, h });
    }
    // spread out: every pick at least 220 m from the others (in scan order: deterministic)
    for (const c of cand) if (moorings.length < 8 && moorings.every(m => hyp(m.x - c.x, m.z - c.z) > 220)) moorings.push(c);
  }

  // ---------------------------------------------------------------- the real reach: places, routes, statics
  // open water near (hx, hz): the channel (most room) or a lane `lane` m off the bank, `side` > 0 preferring larger x
  function water(hx, hz, R = 160, lane = 0, side = 0) {
    let best = null, bs = -1e9;
    for (let dz = -R; dz <= R; dz += 4) for (let dx = -R; dx <= R; dx += 4) {
      const x = hx + dx, z = hz + dz;
      if (!net.open(x, z) || !inPlayPad(x, z, PLAY_PAD + 10)) continue;
      const cl = net.clear(x, z), d = hyp(dx, dz);
      const sc = (lane ? -Math.abs(cl - lane) * 6 : Math.min(cl, 120)) - d * 0.35 + side * dx * 0.5;
      if (sc > bs) { bs = sc; best = { x, z }; }
    }
    return best;
  }
  const route = hints => { const out = []; for (const [x, z] of hints) { const p = water(x, z, 140); if (p && (!out.length || hyp(p.x - out[out.length - 1].x, p.z - out[out.length - 1].z) > 60)) out.push(p); } return out; };
  const RB = net.berths || {};
  const places = {
    eagle: RB.Riverside ? water(RB.Riverside.x + 40, RB.Riverside.z + 90, 80) : null,           // the Eagle Street pier, beside Riverside
    cultural: water(-427, 326, 100, 9),                                                         // the Cultural Centre pontoon
    naval: water(990, 320, 140, 9, 1),                                                          // the Naval Stores, under the Kangaroo Point cliffs
    marina: RB['Holman Street'] ? water(RB['Holman Street'].x + 10, RB['Holman Street'].z + 120, 120, 9, 1) : water(1010, -230, 160, 9, 1),
  };
  // the paddlewheelers: Story Bridge end <-> past the Eagle St pier, the cliffs, round the Botanic Gardens; the heritage
  // boat: the Cultural Centre pontoon upriver; the tours: along the Kangaroo Point bank, north or south from the pontoon
  const ROUTES = {
    cruise: route([[1035, -640], [960, -420], [880, -150], [920, 60], [965, 320], [960, 620], [900, 930], [780, 1180], [620, 1330], [470, 1250]]),
    heritage: route([[-430, 330], [-520, 260], [-620, 160], [-720, 60], [-790, -10]]),
  };
  const tourRoute = dir => {
    const out = [];
    const hints = dir > 0 ? [[995, 320], [1010, 40], [1030, -220], [1040, -480]] : [[995, 320], [990, 620], [960, 920], [880, 1160]];
    for (const [x, z] of hints) { const p = water(x, z, 120, 10, 1); if (p) out.push(p); }
    return out;
  };
  const TOURS = [tourRoute(1), tourRoute(-1)];
  // statics: the Kangaroo Point marina's rows beside Holman Street, the pile moorings toward the Story Bridge
  const statics = [], staticBoxes = [];
  {
    const MIX = ['cruiser', 'runabout', 'yacht', 'tinny', 'cruiser', 'yacht', 'runabout', 'houseboat', 'tinny', 'cruiser', 'runabout', 'yacht'];
    const row = (p, n, off, gap) => {
      if (!p) return;
      const nr = normalAt(p.x, p.z, 6); if (!nr.x && !nr.z) return;
      const tx = -nr.z, tz = nr.x, h = Math.atan2(tx, tz);
      let x0 = 0, z0 = 0, k = 0, xa = 1e9, za = 1e9, xb = -1e9, zb = -1e9;
      for (let i = 0; i < n; i++) {
        const t = MIX[(i + statics.length) % MIX.length], s = CRAFT[t], u = (i - (n - 1) / 2) * gap;
        const x = p.x + tx * u + nr.x * off, z = p.z + tz * u + nr.z * off;
        if (!fits(s, x, z, h)) continue;
        statics.push({ type: t, variant: s.variant, x, z, h, swing: 0.02, seed: i * 1.7, tintA: pickColS(t === 'yacht' ? YACHT_COLS : BOAT_PALETTE), lit: t === 'yacht' });
        x0 += x; z0 += z; k++; xa = Math.min(xa, x); xb = Math.max(xb, x); za = Math.min(za, z); zb = Math.max(zb, z);
      }
      if (k) staticBoxes.push({ x: x0 / k, z: z0 / k, h, u: 0, len: Math.hypot(xb - xa, zb - za) + 12, wid: 6, you: false });
    };
    row(places.marina, 10, 0, 7.5);
    if (places.marina) row({ x: places.marina.x + 8, z: places.marina.z }, 8, 9, 8);
    // pile moorings: yachts and cruisers swinging on their own, off the Kangaroo Point side toward the Story Bridge
    for (const [hx, hz] of [[1040, -420], [1050, -520], [1030, -600], [1055, -300]]) {
      const p = water(hx, hz, 90, 30, 1); if (!p) continue;
      const t = statics.length % 3 === 0 ? 'cruiser' : 'yacht', s = CRAFT[t], nr = normalAt(p.x, p.z, 6), h = Math.atan2(-nr.z, nr.x);
      if (!fits(s, p.x, p.z, h) || statics.some(q => hyp(q.x - p.x, q.z - p.z) < 25)) continue;
      statics.push({ type: t, variant: s.variant, x: p.x, z: p.z, h, swing: 0.25, seed: hx * 0.01, tintA: pickColS(t === 'yacht' ? YACHT_COLS : BOAT_PALETTE), lit: true });
      staticBoxes.push({ x: p.x, z: p.z, h, u: 0, len: s.len + 4, wid: s.wid + 4, you: false });
    }
  }
  function pickColS(P) { const p = P[(statics.length * 7 + 3) % P.length]; return { r: p[0], g: p[1], b: p[2] }; }
  /** a static's heading now (swinging on its mooring) */
  const staticH = (s, t) => s.h + Math.sin(t * 0.06 + s.seed) * s.swing;

  // ---------------------------------------------------------------- the craft
  const list = [], pool = [];
  let nextId = 1, clock = 0, spawnT = 0, nearT = 0, near = false;
  const stats = { spawned: 0, despawned: 0, squeezed: 0, shoved: 0, pushes: 0, maxPush: 0, uTurns: 0, giveWay: 0, stuck: 0, maxLive: 0, steps: 0, steered: 0,
    jumps: 0, overboard: 0, casts: 0, looks: 0, greets: 0, tows: 0 };
  // this step's events (pooled)
  const events = [], evPool = [];
  const emit = (kind, c) => { const e = evPool.pop() || {}; e.kind = kind; e.c = c; events.push(e); return e; };
  const want = {};
  function make(type, x, z, h, o2 = {}) {
    const c = pool.pop() || { sim: simState() };
    const spec = CRAFT[type];
    c.id = nextId++; c.type = type; c.spec = spec; c.x = x; c.z = z; c.h = h; c.v = 0;
    c.sid = o2.schedId ?? null; c.lookR = o2.lookR || null; c.lookSeed = o2.lookSeed | 0;   // (online: the schedule's id, and the stream its crew's looks come from)
    c.variant = o2.variant ?? (spec.alt !== undefined && rnd() < 0.5 ? spec.alt : spec.variant);
    c.cruise = spec.speed[0] + (spec.speed[1] - spec.speed[0]) * rnd(); c.vWant = c.cruise; c.v = spec.moored ? 0 : c.cruise * 0.8;
    c.lane = spec.lane[0] + (spec.lane[1] - spec.lane[0]) * rnd();
    c.keep = o2.keep ?? (spec.paddle ? (rnd() < 0.6 ? 1 : -1) : 1);   // 1: the bank on the right (starboard), -1: on the left
    c.turnTo = null; c.turnDir = 0; c.run = spec.rowing ? 350 + rnd() * 500 : 1e9;
    c.phase = rnd() * 6.28; c.amp = 1; c.seed = rnd() * 100; c.moored = !!spec.moored; c.home = o2.home || null;
    c.follow = o2.follow || null; c.coach = null; c.fAlong = o2.fAlong ?? 16; c.fSide = o2.fSide ?? 9;
    c.route = o2.route || null; c.wpI = o2.wpI ?? 0; c.wpDir = o2.wpDir ?? 1; c.tour = !!o2.tour; c.tourBack = false;
    c.blocked = 0; c.backT = 0; c.stuckT = 0; c.pushed = false; c.shoveT = 0; c.wakeT = rnd(); c.seen = false; c.dHide = 0;
    c.tintA = o2.tintA || pickCol(spec.paddle ? HULL_PALETTE : spec.rowing ? [[0.95, 0.95, 0.93], [0.98, 0.85, 0.2], [0.85, 0.85, 0.88]] : BOAT_PALETTE);
    c.tintB = pickCol(CREW_PALETTE);
    c.gone = false; c.kill = false; c.done = false; c.tow = null;
    // who's aboard (src/river/seats.js), and what they're up to
    c.crew = seatsOf(spec.group, c.variant).length; c.empty = false; c.emptyT = 0; c.spin = 0;
    c.attn = null; c.attnX = 0; c.attnZ = 0; c.rest = false; c.busy = false; c.greetT = 5 + rnd() * 10; c.coxT = rnd() * 4;
    c.fishing = false; c.fishT = 30 + rnd() * 60; c.castT = 0; c.rod = 0;
    c.mode = spec.jetski ? (o2.mode || JET_MODES[Math.floor(rnd() * JET_MODES.length)]) : null;
    c.ay = 0; c.vy = 0; c.steer = 0; c.lastLx = 0; c.flipT = 0; c.side = rnd() < 0.5 ? 1 : -1;
    if (spec.jetski && c.mode === 'tow') c.cruise = 6.5 + rnd() * 2;
    // (its track: where a tube on its rope follows - the jet ski's own wake, so always water; a ring of points)
    if (spec.jetski) { c.trail = c.trail || new Float32Array(TRAIL * 2); c.trailN = 0; c.trailI = 0; recordTrail(c, true); }
    c.sim.tier = 0; c.sim.t = 0; c.sim.owed = 0; c.sim.ran = 0;
    list.push(c); stats.spawned++; stats.maxLive = Math.max(stats.maxLive, list.length);
    o.onSpawn?.(c);
    return c;
  }
  function pickCol(P) { const p = P[Math.floor(rnd() * P.length)]; return { r: p[0], g: p[1], b: p[2] }; }
  function remove(i) {
    const c = list[i];
    for (const o3 of list) if (o3.follow === c) { o3.follow = null; if (o3.spec.towed) o3.kill = true; else if (o3.tour) o3.done = true; }   // (a tour's paddlers go in with their guide)
    o.onRemove?.(c);
    c.gone = true; c.follow = null; c.coach = null; c.home = null;
    list.splice(i, 1); pool.push(c); stats.despawned++;
  }

  // ---------------------------------------------------------------- spawning round the player
  function counts(type) { let n = 0; for (const c of list) if (c.type === type) n++; return n; }
  function moving() { let n = 0; for (const c of list) if (!c.moored) n++; return n; }
  function pickType(hour) {
    shares(hour, want);
    let sum = 0; for (const k in want) sum += want[k];
    if (sum <= 0) return null;
    const target = B.craft, mv = Math.max(1, moving());
    let best = null, bs = -1e9;
    for (const k in want) {
      if (!want[k] || (CAP[k] && counts(k) >= CAP[k])) continue;
      if (k === 'tug' && o.phone) continue;
      // (the jitter in proportion to its share: a type that's barely out at this hour - a kayak at 11 pm - doesn't win on luck)
      const deficit = want[k] / sum * target - counts(k) + rnd() * 0.9 * Math.min(1, want[k] / 0.6);
      if (deficit > bs) { bs = deficit; best = k; }
    }
    return mv >= target ? null : best;
  }
  // a spot for a craft of this type: open water at its lane, out of sight, clear of ferries / berths / others
  function findSpot(type, env, out) {
    const spec = CRAFT[type];
    for (let t = 0; t < 14; t++) {
      const a = rnd() * Math.PI * 2, r = B.spawnIn + (B.spawnOut - B.spawnIn) * rnd();   // (even along the river: it's a strip)
      const x = env.px + Math.cos(a) * r, z = env.pz + Math.sin(a) * r;
      if (!net.open(x, z) || !inPlayPad(x, z, PLAY_PAD + 25)) continue;
      const cl = net.clear(x, z);
      if (cl < spec.lane[0] - 2 || cl > spec.lane[1] + 15 || cl < spec.span / 2 + 2) continue;
      if (nearBerth(x, z, spec.paddle ? 45 : 35)) continue;
      if (spec.upriver && x > 250 && rnd() < 0.8) continue;      // (the rowing crews: mostly up the William Jolly reach)
      const n = normalAt(x, z);
      if (!n.x && !n.z) continue;
      const keep = spec.paddle ? (rnd() < 0.6 ? 1 : -1) : 1;
      const h = Math.atan2(-n.z * keep, n.x * keep);       // (the bank on the keep side)
      if (!fits(spec, x, z, h)) continue;
      if (env.hidden && !env.hidden(x, z, spec.len / 2 + 2)) continue;
      if (clashes(x, z, spec, env, 45)) continue;
      out.x = x; out.z = z; out.h = h; out.keep = keep;
      return out;
    }
    return null;
  }
  function clashes(x, z, spec, env, gap) {
    for (const b of env.boxes) {
      const dx = x - b.x, dz = z - b.z, d = hyp(dx, dz);
      if (d < b.len / 2 + spec.len / 2 + (b.u > 0.5 ? gap : 12)) return true;
      // (in a moving ferry's path for the next 20 s)
      if (b.u > 0.5) { const s = Math.sin(b.h), c = Math.cos(b.h), lz = dx * s + dz * c, lx = dx * c - dz * s; if (lz > 0 && lz < b.u * 20 + b.len && Math.abs(lx) < b.wid / 2 + spec.span / 2 + 10) return true; }
    }
    for (const c of list) if (hyp(c.x - x, c.z - z) < c.spec.len / 2 + spec.len / 2 + 18) return true;
    for (const b of staticBoxes) if (hyp(b.x - x, b.z - z) < b.len / 2 + spec.len / 2 + 8) return true;
    return false;
  }
  const _spot = { x: 0, z: 0, h: 0, keep: 1 };
  function attachTow(c, force = false) {
    const tx = c.x - Math.sin(c.h) * ROPE, tz = c.z - Math.cos(c.h) * ROPE;
    if ((force || moving() < B.craft) && fits(CRAFT.tube, tx, tz, c.h)) { c.tow = make('tube', tx, tz, c.h, { follow: c }); stats.tows++; }
    else c.mode = 'carve';
  }
  // the routed boats: on their route where it passes near you (a waypoint in the spawn ring, out of sight), heading on
  // room for n more within the budget: the farthest unseen ordinary craft let go (not a routed boat, a tour, a group's)
  function makeRoom(n, env) {
    while (moving() + n > B.craft) {
      let far = -1, fd = 0;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.moored || c.tour || c.route || c.follow || c.tow || c.coach || (c.dPlayer ?? 0) <= Math.max(fd, 150)) continue;   // (never one near you)
        if (env.hidden && !env.hidden(c.x, c.z, c.spec.len / 2 + 2)) continue;
        far = i; fd = c.dPlayer;
      }
      if (far < 0) return false;
      remove(far);
    }
    return true;
  }
  function spawnRouted(type, R, env) {
    if (!R || R.length < 2) return false;
    for (let k = 0; k < R.length; k++) {
      const p = R[k], d = hyp(p.x - env.px, p.z - env.pz);
      if (d < B.spawnIn + 20 || d > B.spawnOut) continue;
      if (env.hidden && !env.hidden(p.x, p.z, CRAFT[type].len / 2 + 2)) continue;
      if (clashes(p.x, p.z, CRAFT[type], env, 45)) continue;
      if (!makeRoom(1, env)) return false;
      const dir = k === R.length - 1 ? -1 : k === 0 ? 1 : rnd() < 0.5 ? 1 : -1, q = R[k + dir];
      const c = make(type, p.x, p.z, Math.atan2(q.x - p.x, q.z - p.z), { route: R, wpI: k + dir, wpDir: dir });
      return !!c;
    }
    return false;
  }
  // a tour: a line of kayaks and paddleboards out from the Naval Stores pontoon along the Kangaroo Point bank
  let tourCd = 0, hourNow = 12;
  function spawnTour(env) {
    const P = places.naval; if (!P) return false;
    const d = hyp(P.x - env.px, P.z - env.pz);
    if (d > B.spawnOut || (d < 70 && env.hidden && !env.hidden(P.x, P.z, 8))) return false;
    const R = TOURS[rnd() < 0.5 ? 0 : 1]; if (!R || R.length < 2) return false;
    // (a tour is the whole group or nothing: room made for it)
    makeRoom(B.tour, env);
    const n = Math.min(B.tour, Math.max(0, B.craft - moving()));
    if (n < 3) return false;
    const h = Math.atan2(R[1].x - R[0].x, R[1].z - R[0].z), fx = Math.sin(h), fz = Math.cos(h);
    const nr = normalAt(R[0].x, R[0].z), keep = nr.x * fz - nr.z * fx > 0 ? 1 : -1;   // (the bank on whichever side it is)
    const L = make('kayak', R[0].x, R[0].z, h, { route: R, wpI: 1, wpDir: 1, tour: true, keep });
    L.lane = 10; L.cruise = 1.4;
    for (let i = 1; i < n; i++) {
      const t = i % 3 === 2 ? 'sup' : i % 4 === 3 ? 'kayak2' : 'kayak';
      const f = make(t, R[0].x - fx * 7 * i, R[0].z - fz * 7 * i, h, { follow: L, fAlong: 7 * i, fSide: 0, keep, tour: true });
      f.cruise = 1.4; f.lane = L.lane;   // (shoved off its place for a moment it holds the guide's line by the bank, not a lane of its own)
    }
    stats.tours = (stats.tours || 0) + 1;
    return true;
  }
  // a group behind leader L: n more of type t, in a line (fAlong) or abreast (fSide)
  function group(L, t, n, along, side) {
    const fx = Math.sin(L.h), fz = Math.cos(L.h), lx = fz, lz = -fx;
    for (let i = 1; i <= n && moving() < B.craft; i++) {
      const sd = side ? (i % 2 ? 1 : -1) * side : 0;
      const x = L.x - fx * along * i + lx * sd * L.keep, z = L.z - fz * along * i + lz * sd * L.keep;
      if (!net.open(x, z) || !fits(CRAFT[t], x, z, L.h)) continue;
      const f = make(t, x, z, L.h, { follow: L, fAlong: along * i, fSide: sd, keep: L.keep, mode: L.mode === 'tow' ? 'carve' : L.mode });
      f.cruise = L.cruise; f.lane = L.lane;
    }
  }
  function trySpawn(env) {
    // the routed boats and the tours, where they really go, when you're near them
    let cruises = 0, heritageOn = false, tourOn = false;
    for (const c of list) { if (c.type === 'cruise') cruises++; if (c.type === 'heritage') heritageOn = true; if (c.tour) tourOn = true; }
    const hr = ((env.hour ?? 12) % 24 + 24) % 24;
    hourNow = hr;
    if (cruises < B.routes && hr > 10 && hr < 23 && spawnRouted('cruise', ROUTES.cruise, env)) return true;
    if (!heritageOn && hr > 8 && hr < 18 && spawnRouted('heritage', ROUTES.heritage, env)) return true;
    if (!tourOn && hr > 6.5 && hr < 18 && (tourCd -= 0.35) <= 0) { tourCd = 40; if (spawnTour(env)) return true; }
    // the moorings first (they don't move: only near you)
    let moored = 0; for (const c of list) if (c.moored) moored++;
    if (moored < B.moored) {
      for (const m of moorings) {
        let taken = false; for (const c of list) if (c.home === m) { taken = true; break; }
        if (taken) continue;
        const d = hyp(m.x - env.px, m.z - env.pz);
        if (d > B.spawnOut || d < B.spawnIn) continue;
        if (env.hidden && !env.hidden(m.x, m.z, 6)) continue;
        if (clashes(m.x, m.z, CRAFT.yacht, env, 20)) continue;
        make('yacht', m.x, m.z, m.h, { home: m, tintA: pickCol([[0.1, 0.2, 0.45], [0.75, 0.12, 0.12], [0.1, 0.4, 0.3], [0.9, 0.9, 0.9]]) });
        return true;
      }
    }
    const type = pickType(env.hour ?? 12);
    if (!type) return false;
    const s = findSpot(type, env, _spot);
    if (!s) return false;
    const c = make(type, s.x, s.z, s.h, { keep: s.keep });
    // a jet ski out towing: the tube on its rope behind; else often a mate on another beside; paddlers in twos and threes
    if (type === 'jetski' && c.mode === 'tow') attachTow(c);
    else if (type === 'jetski' && rnd() < 0.65) group(c, 'jetski', 1, 9, 6);
    else if ((type === 'kayak' || type === 'sup') && rnd() < 0.4 && hourNow > 6 && hourNow < 18.5) group(c, type, 1 + Math.floor(rnd() * 2), 6, 2.2);   // (paddlers in company by day)
    // a rowing eight has its coach in a tinny behind it (when there's room in the budget)
    if (type === 'eight' && moving() < B.craft) {
      const fx = Math.sin(c.h), fz = Math.cos(c.h), lx = Math.cos(c.h), lz = -Math.sin(c.h);
      const cx = c.x - fx * 16 + lx * 9 * c.keep, cz = c.z - fz * 16 + lz * 9 * c.keep;
      if (net.open(cx, cz) && fits(CRAFT.tinny, cx, cz, c.h)) {
        const k = make('tinny', cx, cz, c.h, { follow: c, keep: c.keep, variant: CRAFT.tinny.variant });
        k.cruise = c.cruise; c.coach = k;
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- steering
  const _d = { x: 0, z: 0 };
  // the river-following heading: along the bank, holding the lane, keeping its side
  function riverWant(c) {
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    const n = normalAt(c.x, c.z);
    if (!n.x && !n.z) { _d.x = fx; _d.z = fz; return _d; }
    // the tangent the way it's going
    let tx = -n.z, tz = n.x;
    if (tx * fx + tz * fz < 0) { tx = -tx; tz = -tz; }
    // which side the nearest bank is: n points away from it; n on my left = the bank on my right
    const lx = fz, lz = -fx;                                 // (the left: (cos h, -sin h))
    const bankRight = n.x * lx + n.z * lz > 0;
    const cl = net.clear(c.x, c.z);
    let k;
    if ((bankRight && c.keep > 0) || (!bankRight && c.keep < 0)) k = clamp((c.lane - cl) / 12, -0.7, 0.9);   // hold the lane
    else k = c.spec.paddle ? clamp((c.lane - cl) / 12, -0.7, 0.9) : 0.55;    // the wrong side: across (away from this bank)
    _d.x = tx + n.x * k; _d.z = tz + n.z * k;
    return _d;
  }
  // a box's say in where the craft goes: out of a ferry's path, round a pontoon or another boat (no closures: no
  // allocation per step)
  const _av = { x: 0, z: 0, slow: 1 };
  const _ob = { x: 0, z: 0, h: 0, u: 0, len: 0, wid: 0 };
  // which side of box b's (grown) zone (x, z) is in: 0 outside, else signed 1 + |lx| (+ its left, - its right)
  function zoneOf(b, x, z, m, ext, back) {
    const s = Math.sin(b.h), co = Math.cos(b.h), dx = x - b.x, dz = z - b.z, lx = dx * co - dz * s, lz = dx * s + dz * co;
    if (lz < -b.len / 2 - m - back || lz > b.len / 2 + m + ext || Math.abs(lx) > b.wid / 2 + m) return 0;
    return lx >= 0 ? 1 + lx : -1 + lx;
  }
  function visit(c, b, own, ax, az) {
    const u = b.u || 0, r = c.spec.len / 2, span = c.spec.span / 2;
    const m = MARGIN + Math.max(span, r * 0.6);
    const ext = Math.max(0, u) * (own ? 4 : AHEAD_T), back = Math.max(0, -u) * (own ? 4 : AHEAD_T);
    let z0 = zoneOf(b, c.x, c.z, m, ext, back), w = 0;
    if (z0) w = 2.2 * (1 - Math.min(1, (Math.abs(z0) - 1) / (b.wid / 2 + m))) + 0.7;
    else { z0 = zoneOf(b, ax, az, m, ext, back); if (z0) w = 1.1; }
    if (!z0) return;
    if (u > 0.5 && !own) stats.giveWay++;
    // sideways, away from its centre line (the box's left: (cos h, -sin h)): from a ferry under way the way it already
    // is; round anything lying still (a ferry alongside, a pontoon, a moored boat) by the side with the open water
    const s = Math.sin(b.h), co = Math.cos(b.h);
    let sd = z0 > 0 ? 1 : -1;
    if (u <= 0.5 && !own) {
      const o = b.wid / 2 + m;
      sd = net.clear(b.x + co * o, b.z - s * o) >= net.clear(b.x - co * o, b.z + s * o) ? 1 : -1;
    }
    _av.x += co * sd * w; _av.z += -s * sd * w;
    // something in the way ahead (not a ferry bearing down: get across, don't stop in its path) - ease off
    if (u <= 0.5) {
      const dx = b.x - c.x, dz = b.z - c.z, d = hyp(dx, dz), fx = Math.sin(c.h), fz = Math.cos(c.h);
      if ((dx * fx + dz * fz) / (d || 1) > 0.6 && d < b.len / 2 + r + 14) _av.slow = Math.min(_av.slow, 0.45);
    }
  }
  function avoid(c, boxes, cheap = false) {
    _av.x = 0; _av.z = 0; _av.slow = 1;
    const look = c.v * 4 + c.spec.len / 2 + 4, ax = c.x + Math.sin(c.h) * look, az = c.z + Math.cos(c.h) * look;
    for (let i = 0; i < boxes.length; i++) visit(c, boxes[i], false, ax, az);
    if (cheap) return _av;
    // the other craft (a coach and its crew: not each other)
    for (let i = 0; i < list.length; i++) {
      const o2 = list[i];
      if (o2 === c || o2.follow === c || c.follow === o2) continue;
      if (Math.abs(o2.x - c.x) > 60 || Math.abs(o2.z - c.z) > 60) continue;
      _ob.x = o2.x; _ob.z = o2.z; _ob.h = o2.h; _ob.u = o2.v; _ob.len = o2.spec.len; _ob.wid = o2.spec.span;
      visit(c, _ob, true, ax, az);
    }
    return _av;
  }
  // turn to heading h only where the whole hull still fits (a long shell swung round by the bank would put its bow on
  // it): else as far as it does, else not at all
  function turnTo(c, h) {
    if (fits(c.spec, c.x, c.z, h)) { c.h = h; return true; }
    const mid = wrap(c.h + wrap(h - c.h) / 2);
    if (fits(c.spec, c.x, c.z, mid)) { c.h = mid; return true; }
    return false;
  }
  // what's going on round them: a ferry under way close by, you nearby (c.attn 'ferry' / 'you', where to look; c.rest:
  // stop paddling and watch; c.busy: in a ferry's path - get out of it)
  function aware(c, env) {
    let best = 1e9, bx = 0, bz = 0, busy = false;
    for (let i = 0; i < env.boxes.length; i++) {
      const b = env.boxes[i];
      if (!(b.u > 1) || b.len < 14) continue;
      const d = hyp(b.x - c.x, b.z - c.z);
      if (d < best) { best = d; bx = b.x; bz = b.z; }
      if (d < 120 && zoneOf(b, c.x, c.z, MARGIN + c.spec.span / 2 + 2, b.u * AHEAD_T, 0)) busy = true;
    }
    const dp = hyp(env.px - c.x, env.pz - c.z), was = c.attn;
    if (dp < 16) { c.attn = 'you'; c.attnX = env.px; c.attnZ = env.pz; }
    else if (best < 50) { c.attn = 'ferry'; c.attnX = bx; c.attnZ = bz; }
    else c.attn = null;
    if (c.attn && c.attn !== was) stats.looks++;
    c.busy = busy;
    c.rest = !!c.attn && (c.spec.paddle || c.spec.rowing) && !busy;
    if (c.attn === 'you' && was !== 'you' && c.greetT <= 0 && (c.spec.paddle || c.type === 'tinny' || c.spec.jetski)) { c.greetT = 45; stats.greets++; emit('greet', c); }
  }
  // the point a wake-jumping jet ski makes for: ~30 m astern of the nearest ferry under way, one side then the other
  const _wt = { x: 0, z: 0, b: null };
  function wakeTarget(c, env) {
    let best = null, bd = 380;
    for (let i = 0; i < env.boxes.length; i++) { const b = env.boxes[i]; if (b.u > 3 && b.len > 14) { const d = hyp(b.x - c.x, b.z - c.z); if (d < bd) { bd = d; best = b; } } }
    if (!best) return false;
    const s = Math.sin(best.h), co = Math.cos(best.h), back = best.len / 2 + 22;
    _wt.x = best.x - s * back + co * c.side * 13; _wt.z = best.z - co * back - s * c.side * 13; _wt.b = best;
    if (hyp(_wt.x - c.x, _wt.z - c.z) < 9) c.side = -c.side;      // (there: across the wake to the other side)
    if (!net.open(_wt.x, _wt.z) || net.clear(_wt.x, _wt.z) < 6) return false;
    return true;
  }
  // steer (run at the craft's simulation-LOD rate; dt: the time it ran for)
  function steer(c, dt, env) {
    stats.steered++;
    if (c.moored) {                                            // (swinging gently on the mooring)
      c.h = c.home ? c.home.h + Math.sin(clock * 0.05 + c.seed) * 0.12 : c.h;
      return;
    }
    if (c.empty || c.spec.towed) return;                       // (nobody aboard: it drifts; a tube goes where its rope does)
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    let wx, wz, vWant = c.cruise;
    aware(c, env);
    if (c.turnTo !== null) {                                   // turning round: hard over until it faces back
      const e = wrap(c.turnTo - c.h);
      if (Math.abs(e) < 0.25) c.turnTo = null;
      else { const a = c.h + c.turnDir * 1.2; wx = Math.sin(a); wz = Math.cos(a); vWant = c.cruise * (c.spec.powered ? 0.5 : 0.75); }
    }
    if (c.turnTo === null) {
      // the coach: behind and outside its crew (it lets them go when it gets cut off - a ferry between them - and
      // carries on as a tinny of its own)
      if (c.follow && (c.follow.gone || hyp(c.follow.x - c.x, c.follow.z - c.z) > 55)) { if (c.follow.coach === c) c.follow.coach = null; c.follow = null; }
      if (c.follow && !c.pushed) {
        const L = c.follow, lfx = Math.sin(L.h), lfz = Math.cos(L.h), llx = lfz, llz = -lfx;
        const tx = L.x - lfx * c.fAlong + llx * c.fSide * L.keep, tz = L.z - lfz * c.fAlong + llz * c.fSide * L.keep;
        const dx = tx - c.x, dz = tz - c.z, d = hyp(dx, dz);
        wx = dx / (d || 1) + lfx * 0.6; wz = dz / (d || 1) + lfz * 0.6;
        vWant = clamp(L.v + (dx * lfx + dz * lfz) * 0.25, 0, Math.max(6, L.cruise * 1.3));
        c.keep = L.keep;
      } else if (c.route) {
        // on its route: for the next waypoint along the channel; at the end it turns back (a tour, back to its pontoon,
        // then it's done - gone once out of sight)
        let p = c.route[c.wpI];
        if (hyp(p.x - c.x, p.z - c.z) < (c.tour ? 18 : 45)) {
          const nx = c.wpI + c.wpDir;
          if (nx < 0 || nx >= c.route.length) { c.wpDir = -c.wpDir; if (c.tour) { if (c.tourBack) c.done = true; c.tourBack = true; } }
          c.wpI = clamp(c.wpI + c.wpDir, 0, c.route.length - 1); p = c.route[c.wpI];
        }
        const dx = p.x - c.x, dz = p.z - c.z, d = hyp(dx, dz), rw = riverWant(c);
        const k = c.tour ? 0.5 : 1.2;
        wx = dx / (d || 1) * k + rw.x * 0.6; wz = dz / (d || 1) * k + rw.z * 0.6;
      } else if (c.spec.jetski && c.mode === 'wake' && wakeTarget(c, env)) {
        // out behind a CityCat, criss-crossing its wake (the jumps: step)
        const dx = _wt.x - c.x, dz = _wt.z - c.z, d = hyp(dx, dz);
        wx = dx / (d || 1); wz = dz / (d || 1);
        // (as fast as the ferry and a bit, to catch it and to cross its wake - the CityCats run at up to ~15 m/s now; a
        //  jet ski tops out at the player's own, src/water/jetski.js JS.vmax 19.5)
        const fu = Math.abs(_wt.b.u || 0);
        vWant = Math.min(19, Math.max(d > 60 ? c.cruise + 4 : c.cruise + 1, fu + (d > 60 ? 5 : d > 20 ? 2.5 : 1)));
      } else {
        const d = riverWant(c); wx = d.x; wz = d.z;
        if (c.spec.jetski && c.mode !== 'cruise') {
          // carving S-turns (a towing one gently: the tube swings out behind)
          const a = Math.atan2(wx, wz) + Math.sin(clock * (c.mode === 'tow' ? 0.35 : 0.75) + c.seed) * (c.mode === 'tow' ? 0.35 : 0.85);
          wx = Math.sin(a); wz = Math.cos(a);
        }
      }
      // a tinny with a mate aboard anchors now and then to fish (src/river/crew.js: the cast, the reel)
      if (c.variant === CRAFT.tinny.alt && !c.follow && c.type === 'tinny') {
        c.fishT -= dt;
        if (c.fishT <= 0) { c.fishing = !c.fishing; c.fishT = c.fishing ? 40 + rnd() * 50 : 50 + rnd() * 80; c.castT = 0; c.castLen = 0; }
        if (c.fishing) vWant = 0;
      }
      // paddlers and rowers ease off and look when a ferry goes by or you're right there (unless it's coming at them)
      if (c.rest && !c.busy) vWant *= c.attn === 'you' ? 0.3 : 0.45;
      else if (c.busy && (c.spec.paddle || c.spec.rowing)) vWant *= 1.15;
      // the end of the play area ahead (or a crew at the end of its piece): turn round, away from the bank
      const px = c.x + fx * (40 + c.v * 6), pz = c.z + fz * (40 + c.v * 6);
      if (!c.follow && !c.route && (!inPlayPad(px, pz) || c.run <= 0)) {
        const n = normalAt(c.x, c.z), lx = fz, lz = -fx;
        // (toward the open water: n on my left -> turn left; a growing heading turns toward the left, +x)
        c.turnDir = n.x * lx + n.z * lz > 0 ? 1 : -1;
        c.turnTo = wrap(c.h + Math.PI); c.run = c.spec.rowing ? 350 + rnd() * 500 : 1e9;
        if (c.spec.paddle) c.keep = -c.keep;                   // (paddlers come back along the same bank)
        stats.uTurns++;
        const a = c.h + c.turnDir * 1.2; wx = Math.sin(a); wz = Math.cos(a);
      }
      // the bank ahead: steer off it
      const qx = c.x + fx * (c.spec.len / 2 + 3 + c.v * 2.5), qz = c.z + fz * (c.spec.len / 2 + 3 + c.v * 2.5);
      if (net.clear(qx, qz) < c.spec.span / 2 + 2.5) {
        const n = normalAt(qx, qz, 3); wx += n.x * 2; wz += n.z * 2; vWant *= 0.5;
      }
    }
    // (mid / far off: the lanes and the ferries only - no craft-to-craft look-ahead; the hard push-outs still hold)
    const av = avoid(c, env.boxes, c.sim.tier === 2);
    wx += av.x; wz += av.z; vWant *= av.slow;
    const want = Math.atan2(wx, wz), e = wrap(want - c.h), turn = c.spec.turn * (c.v < 1 ? 1.3 : 1);
    turnTo(c, wrap(c.h + clamp(e, -turn * dt, turn * dt)));
    c.vWant = vWant;
  }

  // ---------------------------------------------------------------- the hard rules: never inside a ferry / pontoon / boat
  // (where a push may land: clear of the bank and of every hard box but the one it's pushed out of - a pontoon beside
  //  a ferry at its berth, two pontoons end to end: out of one never into the other)
  let hardBoxes = null;
  function inBox(c, x, z, b) {
    const s = Math.sin(b.h), co = Math.cos(b.h), dx = x - b.x, dz = z - b.z;
    const lx = dx * co - dz * s, lz = dx * s + dz * co;
    const dh = c.h - b.h, sd = Math.abs(Math.sin(dh)), cd = Math.abs(Math.cos(dh));
    const half = c.spec.len / 2, side = c.spec.span / 2;
    return Math.abs(lx) < b.wid / 2 + half * sd + side * cd + 0.3 && Math.abs(lz) < b.len / 2 + half * cd + side * sd + 0.3;
  }
  // (strict: clear of the other craft too - but skip, the one c is being pushed off - else only the bank and the boxes)
  const _lb = { x: 0, z: 0, h: 0, len: 0, wid: 0 };
  function landing(c, x, z, b, skip, strict) {
    if (!fits(c.spec, x, z, c.h)) return false;
    if (hardBoxes) for (let i = 0; i < hardBoxes.length; i++) { const o = hardBoxes[i]; if (o !== b && Math.abs(o.x - x) < 60 && Math.abs(o.z - z) < 60 && inBox(c, x, z, o)) return false; }
    if (strict) for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o === c || o === skip || Math.abs(o.x - x) > 30 || Math.abs(o.z - z) > 30) continue;
      _lb.x = o.x; _lb.z = o.z; _lb.h = o.h; _lb.len = o.spec.len; _lb.wid = o.spec.span;
      if (inBox(c, x, z, _lb)) return false;
    }
    return true;
  }
  function pushOut(c, b, skip = null) {
    const s = Math.sin(b.h), co = Math.cos(b.h), dx = c.x - b.x, dz = c.z - b.z;
    const lx = dx * co - dz * s, lz = dx * s + dz * co;
    const dh = c.h - b.h, sd = Math.abs(Math.sin(dh)), cd = Math.abs(Math.cos(dh));
    const half = c.spec.len / 2, side = c.spec.span / 2;
    const ex = half * sd + side * cd, ez = half * cd + side * sd;      // (the craft's reach along the box's axes)
    const gx = b.wid / 2 + ex + 0.6, gz = b.len / 2 + ez + 0.6;
    if (Math.abs(lx) >= gx || Math.abs(lz) >= gz) return true;
    stats.pushes++;
    // out sideways (the way it already is), else out ahead / astern of it, else the other side
    const sx = Math.sign(lx || 1), sz = Math.sign(lz || 1);
    // (then, something else in the way: further out the same side, or out past the other end)
    // (first somewhere clear of the other craft too; failing that anywhere off the bank and the boxes - the passes
    //  between craft sort the rest)
    for (let k = 0; k < 10; k++) {
      const kk = k % 5, nx = kk === 0 ? sx * (gx + 0.05) : kk === 1 || kk === 4 ? lx : kk === 2 ? -sx * (gx + 0.05) : sx * (gx + 3),
        nz = kk === 1 ? sz * (gz + 0.05) : kk === 4 ? -sz * (gz + 0.05) : lz;
      const wx = b.x + nx * co + nz * s, wz = b.z - nx * s + nz * co;
      if (landing(c, wx, wz, b, skip, k < 5)) { const d = hyp(wx - c.x, wz - c.z); stats.maxPush = Math.max(stats.maxPush, d); if (o.onPush) o.onPush(c, b, d, kk); c.x = wx; c.z = wz; return true; }
    }
    return false;                                              // (nowhere to go: squeezed against the bank)
  }

  // ---------------------------------------------------------------- knocked in, towed, in the air, fishing
  function knock(c) {
    if (c.empty || !c.crew || c.moored) return;
    c.empty = true; c.emptyT = 0; c.v = Math.max(0.5, c.v * 0.3); c.spin = (rnd() - 0.5) * 0.7; c.amp = 0; c.fishing = false;
    c.rest = false; c.attn = null; stats.overboard++;
    emit('overboard', c);
    if (c.tow && !c.tow.gone) knock(c.tow);
  }
  function recordTrail(c, first = false) {
    const T = c.trail, n = c.trailN, i = c.trailI;
    if (!first && n) { const j = ((i - 1 + TRAIL) % TRAIL) * 2; if (hyp(c.x - T[j], c.z - T[j + 1]) < TRAIL_STEP) return; }
    T[i * 2] = c.x; T[i * 2 + 1] = c.z; c.trailI = (i + 1) % TRAIL; c.trailN = Math.min(TRAIL, n + 1);
  }
  // a tube on its rope: ROPE m back along its jet ski's own track (water it has just crossed), facing it
  function towStep(c, dt) {
    const L = c.follow;
    if (!L || L.gone || L.follow === c || !L.trail) { c.kill = true; return; }
    const T = L.trail;
    let px = L.x, pz = L.z, left = ROPE, nx = px, nz = pz;
    for (let k = 1; k <= L.trailN; k++) {
      const j = ((L.trailI - k + TRAIL) % TRAIL) * 2, qx = T[j], qz = T[j + 1], seg = hyp(qx - px, qz - pz);
      if (seg >= left) { const f = left / (seg || 1); nx = px + (qx - px) * f; nz = pz + (qz - pz) * f; left = 0; break; }
      left -= seg; px = qx; pz = qz; nx = qx; nz = qz;
    }
    if (left > 0) { nx = L.x - Math.sin(L.h) * ROPE; nz = L.z - Math.cos(L.h) * ROPE; }   // (just made: straight back)
    c.v = hyp(nx - c.x, nz - c.z) / (dt || 1); c.x = nx; c.z = nz;
    c.h = Math.atan2(L.x - nx, L.z - nz);
    c.ay = Math.max(0, L.ay * 0.5); c.steer = L.steer;
  }
  // a jet ski: leaning into its turns, off a ferry's wake into the air and back down
  function jetStep(c, dt, h0, env) {
    const rate = dt > 0 ? wrap(c.h - h0) / dt : 0;
    c.steer += (clamp(rate / (c.spec.turn || 1), -1, 1) - c.steer) * Math.min(1, dt * 5);
    if (c.ay > 0 || c.vy > 0) {
      c.vy -= G * dt; c.ay += c.vy * dt;
      if (c.ay <= 0) { c.ay = 0; c.vy = 0; emit('land', c); }
      return;
    }
    if (c.empty || c.v < 7) return;
    // crossing the wake astern of a ferry under way (its centre line, 10-75 m behind it): up it goes
    for (let i = 0; i < env.boxes.length; i++) {
      const b = env.boxes[i];
      if (!(b.u > 3) || b.len < 14) continue;
      const s = Math.sin(b.h), co = Math.cos(b.h), dx = c.x - b.x, dz = c.z - b.z, lx = dx * co - dz * s, lz = dx * s + dz * co;
      if (lz > -b.len / 2 - 4 || lz < -b.len / 2 - 75 || Math.abs(lx) > 9) continue;
      if (c.lastLx && Math.sign(lx) !== Math.sign(c.lastLx)) { c.vy = 2.4 + c.v * 0.09; c.ay = 0.001; stats.jumps++; emit('jump', c); c.lastLx = 0; return; }
      c.lastLx = lx;
      return;
    }
    c.lastLx = 0;
  }
  // the mate's rod: a cast every ~15 s (back over the shoulder, out), then the line in slowly
  function rodStep(c, dt) {
    c.castT += dt;
    if (c.castT > (c.castLen || 0)) { c.castT = 0; c.castLen = 12 + rnd() * 8; stats.casts++; }
    const t = c.castT, back = 0.95, out = -0.55;
    const want = t < 0.7 ? back * (t / 0.7) : t < 1.05 ? back + (out - back) * ((t - 0.7) / 0.35) : out + 0.3 * Math.min(1, (t - 1.05) / 6) + Math.sin(t * 3) * 0.03;
    c.rod += (want - c.rod) * Math.min(1, dt * 14);
  }

  // ---------------------------------------------------------------- per step
  function step(dt, env) {
    if (sched) { schedStep(dt, env); return; }
    clock += dt; stats.steps++;
    hardBoxes = env.boxes;
    for (let i = 0; i < events.length; i++) { events[i].c = null; evPool.push(events[i]); }
    events.length = 0;
    // near the river at all? (once a second)
    if ((nearT -= dt) <= 0) { nearT = 1; near = riverDist(env.px, env.pz) < B.near; }
    // removals: too far, out of the play area, stuck - out of sight where they can be
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i], d = hyp(c.x - env.px, c.z - env.pz);
      c.dPlayer = d;
      // (an empty craft drifting: gone once you've left it behind, out of sight)
      const stale = c.stuckT > 25 || c.done || (c.empty && (d > 90 || c.emptyT > 120));
      if (c.kill || !near || d > B.despawn + 80 || ((d > B.despawn || stale) && (!env.hidden || env.hidden(c.x, c.z, c.spec.len / 2 + 2)))) { if (c.stuckT > 25 && !c.empty) stats.stuck++; remove(i); }
    }
    if (!near) return;
    // arrivals
    if ((spawnT -= dt) <= 0) { spawnT = moving() < B.craft * 0.6 ? 0.15 : 0.35; trySpawn(env); }
    for (const c of list) {
      // the simulation LOD: far craft steer in batches; everything moves every step
      const tr = simTier(c.sim, c.dPlayer, dt, SL, { important: c.dPlayer < 25, seen: c.seen });
      const run = simDue(c.sim, dt, SL, c.seen);
      if (run > 0) steer(c, Math.min(run, 0.6), env);
      void tr;
      if (c.moored) { c.v = 0; c.amp = 0; continue; }
      c.greetT -= dt;
      if (c.spec.towed) continue;                              // (placed on its rope last: below)
      const h0 = c.h;
      if (c.empty) {
        // nobody aboard: it slows, turns lazily, drifts
        c.emptyT += dt; c.v *= Math.exp(-0.35 * dt); c.spin *= Math.exp(-0.25 * dt);
        turnTo(c, wrap(c.h + c.spin * dt)); c.vWant = 0; c.amp = 0;
      }
      // speed toward what it wants (paddlers ease up and down, motors quicker)
      const acc = c.spec.powered ? (c.spec.jetski ? 3.5 : 1.6) : c.spec.rowing ? 0.5 : 0.4;
      if (!c.empty) c.v += clamp(c.vWant - c.v, -acc * 1.5 * dt, acc * dt);
      const nx = c.x + Math.sin(c.h) * c.v * dt, nz = c.z + Math.cos(c.h) * c.v * dt;
      if (c.backT > 0 && !c.empty) {
        // nosed in and still stuck: backed off (a crew backs it down, a motor goes astern) while it swings to the open water
        c.backT -= dt; c.v = 0.3;
        const bx = c.x - Math.sin(c.h) * 0.9 * dt, bz = c.z - Math.cos(c.h) * 0.9 * dt;
        if (fits(c.spec, bx, bz, c.h)) { c.x = bx; c.z = bz; }
        const n = normalAt(c.x, c.z, 3);
        if (n.x || n.z) { const e = wrap(Math.atan2(n.x, n.z) - c.h); turnTo(c, wrap(c.h + clamp(e, -c.spec.turn * 2 * dt, c.spec.turn * 2 * dt))); }
      } else if (fits(c.spec, nx, nz, c.h)) { c.x = nx; c.z = nz; c.blocked = 0; }
      else {
        // the bank: stop and turn away from it (toward the open water)
        c.blocked += dt; c.v *= Math.max(0, 1 - 2 * dt);
        const n = normalAt(c.x, c.z, 3);
        if (n.x || n.z) { const e = wrap(Math.atan2(n.x, n.z) - c.h); turnTo(c, wrap(c.h + clamp(e, -c.spec.turn * 1.5 * dt, c.spec.turn * 1.5 * dt))); }
        if (c.blocked > 3) { c.blocked = 0; c.backT = 3.5; stats.backs = (stats.backs || 0) + 1; }
      }
      // (stuck: wanting to go and not going - a paddler waiting on its group or resting to watch isn't)
      c.stuckT = c.v < 0.25 && (c.vWant > 0.3 || !(c.follow || c.rest)) && !c.fishing && !c.empty ? c.stuckT + dt : Math.max(0, c.stuckT - dt);
      c.run -= c.v * dt;
      if (c.spec.jetski) { jetStep(c, dt, h0, env); recordTrail(c); }
      if (c.fishing) rodStep(c, dt); else c.rod += (0 - c.rod) * Math.min(1, dt * 2);
      if (c.type === 'eight' && !c.empty && c.dPlayer < 40 && (c.coxT -= dt) <= 0) { c.coxT = 6 + rnd() * 5; emit('cox', c); }
      // the stroke: paddles and oars as fast as it's going (resting when stopped, or watching something go by)
      if (c.spec.stroke) {
        const k = clamp(c.v / (c.cruise || 1), 0, 1.15);
        c.amp += ((c.empty ? 0 : c.rest ? 0.1 : k > 0.2 ? 1 : 0.15) - c.amp) * Math.min(1, dt * 2);
        c.phase += dt * c.spec.stroke * (0.35 + 0.75 * k) * Math.PI * 2;
        if (c.phase > 1e4) c.phase -= 2 * Math.PI * 1000;
      } else if (c.spec.wheel) { c.amp = 1; c.phase += dt * c.v * 0.9; if (c.phase > 1e4) c.phase -= 2 * Math.PI * 1000; }
      else c.amp = 0;
    }
    // never inside a ferry / the police launch / a pontoon / a jet ski / you, nor another craft
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      let ok = true;
      const p0 = stats.pushes;
      for (let k = 0; k < env.boxes.length; k++) {
        const b = env.boxes[k], pb = stats.pushes;
        if (!pushOut(c, b)) { ok = false; break; }
        // you rammed it (on a jet ski, at a ferry's helm): everyone aboard goes in
        if (b.you && stats.pushes > pb && Math.abs(b.u) > 2.5) knock(c);
      }
      if (!ok && c.crew && !c.empty) knock(c);
      if (!ok) { stats.squeezed++; remove(i); continue; }
      // (shoved: the steering knows - a coach stops following - and one shoved for long goes, out of sight)
      c.pushed = stats.pushes > p0;
      c.shoveT = c.pushed ? c.shoveT + dt : Math.max(0, c.shoveT - dt * 0.25);
      if (c.shoveT > 1.5 && (!env.hidden || env.hidden(c.x, c.z, c.spec.len / 2 + 2))) { stats.shoved++; remove(i); continue; }
    }
    // (two passes: with 40 about, one craft pushed off another can land on a third; then the hard boxes once more, as a
    //  push between craft must never leave one inside a pontoon or a ferry)
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (Math.abs(a.x - b.x) > 30 || Math.abs(a.z - b.z) > 30) continue;
      _ob.x = b.x; _ob.z = b.z; _ob.h = b.h; _ob.u = 0; _ob.len = b.spec.len; _ob.wid = b.spec.span;
      // (the one under way moves; if it can't - the bank - the other one does)
      if (a.moored || !pushOut(a, _ob, b)) if (!b.moored) { _ob.x = a.x; _ob.z = a.z; _ob.h = a.h; _ob.len = a.spec.len; _ob.wid = a.spec.span; pushOut(b, _ob, a); }
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (c.spec.towed) continue;
      for (let k = 0; k < env.boxes.length; k++) if (!pushOut(c, env.boxes[k])) { if (!env.hidden || env.hidden(c.x, c.z, c.spec.len / 2 + 2)) { stats.squeezed++; remove(i); } break; }
    }
    // the tubes on their ropes, behind wherever their jet skis ended up (clear of the ferries all the same)
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (!c.spec.towed) continue;
      towStep(c, dt);
      for (let k = 0; k < env.boxes.length; k++) if (!pushOut(c, env.boxes[k])) { c.kill = true; break; }
      // (where the rope put it, anything else there is shoved off it - never its own jet ski)
      _ob.x = c.x; _ob.z = c.z; _ob.h = c.h; _ob.u = 0; _ob.len = c.spec.len; _ob.wid = c.spec.span;
      for (const o of list) if (o !== c && o !== c.follow && !o.moored && !o.spec.towed && Math.abs(o.x - c.x) < 30 && Math.abs(o.z - c.z) < 30) pushOut(o, _ob, c);
    }
  }
  function reset() { while (list.length) remove(list.length - 1); spawnT = 0; nearT = 0; }

  // ---------------------------------------------------------------- online: the room's schedule (src/sim/riversched.js)
  // In an online room every screen has the same craft in the same places: the river's lanes and the craft on them are a
  // pure function of the room's seed and the world clock (nothing sent). The list is then the scheduled craft within
  // B.despawn of the player (their crews' looks dealt from the seed and the craft's id); each frame places them for the
  // frame's moment (placeAt). Solo keeps its own spawning and steering (step below).
  //   sim.setSchedule({ seed, time: () => world seconds, fraction }) | null    (src/river/index.js, from online.shared)
  let sched = null, lanes = null;
  const sOut = [], bySid = new Map(), wantSid = new Set(), _pl = { x: 0, z: 0, h: 0, v: 0 };
  /** the lanes (once: a few tens of ms, at the load - src/river/index.js warmLanes) */
  function laneSet(seed = 0) {
    if (!lanes) {
      const avoid = berths.map(b => ({ x: b.x, z: b.z, r: 24 })).concat(staticBoxes.map(b => ({ x: b.x, z: b.z, r: b.len / 2 + 8 })));
      lanes = buildRiverLanes(net, PLAY, seed >>> 0, avoid);
    }
    return reseed(lanes, seed >>> 0);
  }
  function setSchedule(s) {
    if (!!s === !!sched && (!s || s.seed === sched.seed)) { if (s) sched = s; return; }
    reset(); sched = s || null;
    if (sched) laneSet(sched.seed);
  }
  function schedStep(dt, env) {
    clock += dt; stats.steps++;
    for (let i = 0; i < events.length; i++) { events[i].c = null; evPool.push(events[i]); }
    events.length = 0;
    if ((nearT -= dt) <= 0) { nearT = 1; near = riverDist(env.px, env.pz) < B.near; }
    const t = sched.time();
    if (!near || !(t === t)) { reset(); return; }
    craftAt(laneSet(sched.seed), t, env.px, env.pz, B.despawn, sOut, sched.fraction ?? 1);
    // the rammed ones (STREET CAPSIZE, anyone's): off their lanes - floating empty where they went over, then gone a while
    const caps = sched.capsizes?.() || null;
    if (caps && caps.size) {
      for (let i = sOut.length - 1; i >= 0; i--) { const tk = caps.get(sOut[i].sid); if (tk !== undefined && capsizeState(lanes, sOut[i].sid, tk / 30, t)) { sOut[i].mark = 0; sOut.splice(i, 1); } }
      for (const [sid, tk] of caps) {
        if (capsizeState(lanes, sid, tk / 30, t) !== 'float') continue;
        const T = lanes.tracks[sid >> 8], k = T?.craft[sid & 255]; if (!k) continue;
        const o = placeOf(lanes, sid, tk / 30, { x: 0, z: 0, h: 0, v: 0 });
        const dx = o.x - env.px, dz = o.z - env.pz; if (dx * dx + dz * dz > B.despawn * B.despawn) continue;
        sOut.push({ sid, type: k.type, alt: k.alt, tint: k.tint, track: T.ti, x: o.x, z: o.z, h: o.h, v: 0, d: Math.sqrt(dx * dx + dz * dz), floatFrom: tk / 30 });
      }
    }
    // who is gone (out of reach), who came
    wantSid.clear(); for (const k of sOut) wantSid.add(k.sid);
    for (let i = list.length - 1; i >= 0; i--) if (!wantSid.has(list[i].sid)) remove(i);
    bySid.clear(); for (const c of list) bySid.set(c.sid, c);
    for (const k of sOut) {
      let c = bySid.get(k.sid);
      if (!c) {
        const spec = CRAFT[k.type], variant = spec.alt !== undefined && k.alt ? spec.alt : spec.variant;
        c = make(k.type, k.x, k.z, k.h, { variant, tintA: k.tint, keep: 1, mode: 'cruise', schedId: k.sid, lookSeed: sched.seed, lookR: rngOf(sched.seed, DOMAIN.river, k.sid, 7) });
      }
      c.x = k.x; c.z = k.z; c.h = k.h; c.v = c.vWant = c.cruise = k.v; c.dPlayer = k.d;
      if (k.floatFrom !== undefined && sched.burnt?.().has(k.sid)) { if (!c.burnt) { c.burnt = true; c.tintA = BURNT_HULL; } c.burnAge = t - k.floatFrom; }   // (a rocket's, everyone's: src/river/index.js burn)
      else if (c.burnt) { c.burnt = false; c.tintA = k.tint; }
      if (k.floatFrom !== undefined) {
        // (gone over: everyone in the water once, on this screen as it sees it happen - a joiner later sees it floating empty)
        c.floatAt = true;
        if (!c.empty) { if (t - k.floatFrom < 4) knock(c); else { c.empty = true; c.amp = 0; } }
        c.v = 0;
      } else c.floatAt = false;
    }
    // a ram: you on a jet ski (a box of yours, under way) into a craft - everyone's (STREET CAPSIZE), yours at once
    for (const b of env.boxes) {
      if (!b.you || Math.abs(b.u) <= 2.5) continue;
      for (const c of list) {
        if (c.empty || c.floatAt || c.sid == null) continue;
        const dx = c.x - b.x, dz = c.z - b.z, r = c.spec.len / 2 + b.len / 2 - 0.4;
        if (dx * dx + dz * dz < r * r && sched.capsize) { sched.capsize(c.sid, c.x, c.z); stats.rams = (stats.rams || 0) + 1; }
      }
    }
    for (const c of list) {
      // what is cosmetic stays each screen's: the stroke, a paddlewheel, the cox's calls near you
      const s = c.spec;
      if (s.stroke) { c.amp += (1 - c.amp) * Math.min(1, dt * 2); c.phase += dt * s.stroke * 1.1 * Math.PI * 2; if (c.phase > 1e4) c.phase -= 2 * Math.PI * 1000; }
      else if (s.wheel) { c.amp = 1; c.phase += dt * c.v * 0.9; if (c.phase > 1e4) c.phase -= 2 * Math.PI * 1000; }
      else c.amp = 0;
      if (c.type === 'eight' && c.dPlayer < 40 && (c.coxT -= dt) <= 0) { c.coxT = 6 + rnd() * 5; emit('cox', c); }
    }
  }
  /** each displayed frame (online): every scheduled craft where it is at the frame's moment */
  function placeAt() {
    if (!sched || !lanes?.ok) return;
    const t = sched.time(); if (!(t === t)) return;
    for (const c of list) if (c.sid != null && !c.floatAt && placeOf(lanes, c.sid, t, _pl)) { c.x = _pl.x; c.z = _pl.z; c.h = _pl.h; }
  }

  return {
    list, stats, moorings, B, CRAFT, riverDist, normalAt, fits, step, reset, make, events, knock, setSchedule, placeAt, laneSet,
    get scheduled() { return !!sched; },
    places, ROUTES, TOURS, statics, staticBoxes, staticH, SL,
    get near() { return near; },
    set rng(f) { rnd = f; },
    /** debug: a craft of this type at the nearest good spot to (x, z) (any distance, in sight or not) */
    debugSpawn(type, x, z, mode) {
      const spec = CRAFT[type]; if (!spec) return null;
      for (let r = 0; r < 300; r += 4) for (let k = 0; k < 24; k++) {
        const a = k * Math.PI / 12, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (!net.open(px, pz)) continue;
        const cl = net.clear(px, pz); if (cl < spec.lane[0] - 2 || cl > spec.lane[1] + 15) continue;
        const n = normalAt(px, pz); if (!n.x && !n.z) continue;
        const h = Math.atan2(-n.z, n.x);
        if (!fits(spec, px, pz, h)) continue;
        const c = make(type, px, pz, h, { keep: 1, mode });
        if (c.mode === 'tow') attachTow(c, true);
        if (spec.routed && ROUTES[type]?.length > 1) {          // (a routed boat: onto its route, for the nearest waypoint)
          let bi = 0, bd = 1e9; ROUTES[type].forEach((q, i) => { const dd = hyp(q.x - px, q.z - pz); if (dd < bd) { bd = dd; bi = i; } });
          c.route = ROUTES[type]; c.wpI = bi; c.wpDir = bi === ROUTES[type].length - 1 ? -1 : 1;
        }
        return c;
      }
      return null;
    },
  };
}
