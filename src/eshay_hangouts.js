// Where the eshays hang about (Phase 3: "eshays as normal ambient NPCs around appropriate locations"). Plain logic on
// the world data (W, the building colliders, decor's seats): no three.js and no DOM, so tools/test_eshays.mjs checks
// every spot on the real map.
//   SPOTS      their places: outside the Maccas / Hungry Jack's / KFC on the Mall (OSM fast_food nodes), the Maccas at
//              Central, KFC on Queen St at Edward St, Post Office Square (the Maccas downstairs), the stations (Roma St
//              busway, Central, King George Square busway), the Queen St bus station entrance, the Cultural Centre
//              busway, King George Square, Reddacliff Place, the Cultural Forecourt ledges (skaters), Brisbane Square,
//              the Streets Beach lagoon edge, the Wheel plaza, Grey St's Guzman y Gomez, the Maccas in South Brisbane.
//              (No 7-Eleven or bottle-o: the OSM extract's two are outside the play area.) Each one is snapped to dry
//              footpath / plaza with room round it - never road, water, a building, a roof, Kangaroo Point - and kept
//              SEP m from the next.
//   occupied   which spots have a group this game hour: a few in the morning, most of them in the arvo and evening,
//              fewer late at night (HANG_TIME; food / station spots stay busy at night, the parks and the lagoon go
//              quiet) - a stable pick per spot and game hour, so a group doesn't blink in and out.
//   arrange    a group's places at a spot: a loose circle facing in (one of them squatting), against a wall (leaning;
//              at night under the shop awnings), or on a seat / ledge (sitting, the rest standing in front of them).
// The bodies, the pool of groups near you, drifting between spots and the loiter animation: src/eshays.js.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash01 = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

import { STATION_MODELS } from './rail/stationdata.js';
export const HANGOUT = Object.freeze({
  sep: 28,                 // m between two spots (two groups never stack)
  clear: 1.25,             // m of open, dry, level footpath all round a spot's centre
  snap: 30,                // m a spot may move from where its place is to find that
  graph: 25,               // m: a spot is this near the footway graph (they walk there, and chase from there)
  water: 2.5,              // m from any water (the lagoon edge spot: on the sand / paving, not in it)
  wallR: 7,                // m: a wall this near a spot can be leant on
  seatR: 9,                // m: a seat / ledge this near can be sat on
  size: [[2, 30], [3, 40], [4, 30]],   // lads in a group
  activate: 210,           // m: occupied spots this near you get a group (out of sight)
  release: 270,            // m: a group further than this from you goes (out of sight)
  stay: [100, 260],        // s at a spot before they might drift to another
  drift: [110, 420],       // m: how far that one is
});

// The places. ll: OSM [lat, lon] (node ids noted); place: a W.place() name; xz: a point in world metres (as decor's
// own loiter points use). tags: food | mall | station | bus | plaza | skate | park | lagoon | southbank | night (busy
// after dark); w: how often it has a group.
export const SPOTS = [
  { id: 'hj_mall', name: "outside Hungry Jock's, Queen St Mall", ll: [-27.4698207, 153.0252521], tags: ['food', 'mall', 'night'], w: 1.3 },   // n310508165
  { id: 'maccas_mall', name: 'outside Maccas, Queen St Mall', ll: [-27.469653, 153.0250073], tags: ['food', 'mall', 'night'], w: 1.3 },    // n5921834595 (KFC n10796091844 next door)
  { id: 'qsbs', name: 'Queen St bus station entrance', place: 'Queen Street bus station', tags: ['bus', 'mall', 'night'], w: 1.1 },
  { id: 'wintergarden', name: 'Queen St Mall, by the Wintergarden', place: 'Wintergarden', tags: ['mall'], w: 0.9 },
  { id: 'kfc_edward', name: 'outside KFC, Queen St at Edward St', ll: [-27.4682902, 153.0277405], tags: ['food', 'night'], w: 1.0 },      // n12486011772
  { id: 'reddacliff', name: 'Reddacliff Place', xz: [-38, 250], tags: ['plaza', 'skate'], w: 1.1 },
  { id: 'brisbane_square', name: 'Brisbane Square', place: 'Brisbane Square', tags: ['plaza'], w: 0.7 },
  { id: 'kgs', name: 'King George Square', place: 'King George Square', tags: ['plaza', 'skate'], w: 1.2 },
  { id: 'kgs_busway', name: 'King George Square busway entrance', place: 'King George Square Station', tags: ['bus', 'station', 'night'], w: 1.0 },
  { id: 'roma_busway', name: 'Roma Street busway station', place: 'Roma Street busway station', tags: ['bus', 'station', 'night'], w: 1.1 },
  { id: 'emma_miller', name: 'Emma Miller Place (Roma St station)', place: 'Emma Miller Place', tags: ['station', 'plaza'], w: 0.9 },
  { id: 'central', name: 'Central Station, Ann St', xz: [250, -300], tags: ['station', 'night'], w: 1.1 },
  { id: 'maccas_central', name: 'outside Maccas, Central', ll: [-27.4658607, 153.0258148], tags: ['food', 'station', 'night'], w: 1.1 },   // n12486011764
  { id: 'post_office_sq', name: 'Post Office Square (the Maccas downstairs)', place: 'Post Office Square', tags: ['food', 'park'], w: 0.8 },   // n1546982742, level -1
  { id: 'cultural_busway', name: 'Cultural Centre busway station', place: 'Cultural Centre Station', tags: ['bus', 'station', 'southbank', 'night'], w: 1.0 },
  { id: 'forecourt', name: 'the Cultural Forecourt ledges', xz: [-345, 618], tags: ['plaza', 'skate', 'southbank'], w: 1.0 },
  { id: 'wheel', name: 'the Wheel of Brisbane plaza', place: 'The Wheel of Brisbane', tags: ['plaza', 'southbank'], w: 0.8 },
  { id: 'lagoon', name: 'Streets Beach, the lagoon edge', place: 'Streets Beach', tags: ['lagoon', 'park', 'southbank'], w: 1.1 },
  { id: 'gyg_grey', name: 'outside Gusman y Gomes, Grey St', ll: [-27.4794259, 153.0219165], tags: ['food', 'southbank', 'night'], w: 0.9 },   // n4966193174
  { id: 'maccas_sb', name: 'outside Maccas, South Brisbane', ll: [-27.4816973, 153.0234008], tags: ['food', 'night'], w: 0.9 },   // n8685936424
];

// the share of spots with a group, by the hour (linear between): quiet mornings, the arvo after school, busy evenings
export const HANG_TIME = [[0, 0.4], [3, 0.12], [6, 0.12], [9, 0.25], [12, 0.35], [15, 0.6], [18, 0.75], [21, 0.75], [24, 0.4]];
export function hangShare(hour) {
  const h = ((hour % 24) + 24) % 24;
  for (let i = 1; i < HANG_TIME.length; i++) {
    const [h1, v1] = HANG_TIME[i], [h0, v0] = HANG_TIME[i - 1];
    if (h <= h1) return v0 + (v1 - v0) * (h - h0) / (h1 - h0 || 1);
  }
  return HANG_TIME[0][1];
}
export const isNight = hour => { const h = ((hour % 24) + 24) % 24; return h >= 19.5 || h < 5.5; };
/** how likely spot S has a group at this hour of the day */
export function spotChance(S, hour) {
  const night = isNight(hour), t = S.tags || [];
  let w = S.w ?? 1;
  if (night) { if (t.includes('night')) w *= 1.25; if (t.includes('park') || t.includes('lagoon') || t.includes('skate')) w *= 0.55; }
  else if (hour >= 11 && hour < 18 && (t.includes('lagoon') || t.includes('skate'))) w *= 1.2;
  return clamp(hangShare(hour) * w, 0, 0.95);
}
/** does spot S have a group in game hour absHour (game minutes / 60: a stable pick per spot and hour) */
export function occupied(S, absHour) {
  const hr = Math.floor(absHour);
  return hash01(S.id + ':' + hr) < spotChance(S, hr % 24 + 0.5);
}
/** online (the shared world): the id of the group at spot index i in absolute hour ah - a PEOPLE id the room takes (cell
 *  bits 0xfff: never a walker's cell; the slot byte the spot, under 200) - detached when provoked (src/eshays.js) */
export const hangoutId = (i, ah) => ((0xfff << 20) | ((Math.floor(ah) & 0xfff) << 8) | (i & 0xff)) >>> 0;
/** online: a provoked group's claim with the room (src/eshays.js, its DETACH of the group's hangoutId). P.claim:
 *    none     a computed group (every screen's own)
 *    wanted   provoked here, not yet claimed: sent once the group is within CLAIM.reach of you (the room's own rule,
 *             server/people.mjs reachGroup, less a margin) - a police scatter or the five-star chase can start it from
 *             further off; meanwhile it is not relayed (the others still draw it computed: never twice)
 *    sent     DETACH sent: this screen's group (relayed) unless the room refuses it
 *    lost     refused because another screen has it: their relayed lads are drawn, this screen's go (the hangout's
 *             `gone` check) - never sent again
 *  A refusal for another reason (far, a flood, busy, stale) makes it wanted again, sent no sooner than CLAIM.every s. */
export const CLAIM = Object.freeze({ none: 0, wanted: 1, sent: 2, lost: 3, reach: 22, every: 1, CLAIMED: 4, OWNER: 8 });   // (CLAIMED / OWNER: src/sim/worldnet.js REFUSE)
/** group P was provoked here (a fight, a scatter, the chase) */
export function claimWant(P) { if (P.claim === CLAIM.none || P.claim === undefined) { P.claim = CLAIM.wanted; P.claimAt = -Infinity; } }
/** -> true when group P's DETACH is to be sent now (it is then `sent`): centre (cx, cz), you at (px, pz), t s */
export function claimDue(P, cx, cz, px, pz, t) {
  if (P.claim !== CLAIM.wanted || t < P.claimAt) return false;
  const dx = cx - px, dz = cz - pz;
  if (dx * dx + dz * dz > CLAIM.reach * CLAIM.reach) return false;
  P.claim = CLAIM.sent; P.claimAt = t + CLAIM.every;
  return true;
}
/** the room refused group P's DETACH (why: REFUSE) at t s -> true when P was waiting on it */
export function claimRefused(P, why, t) {
  if (P.claim !== CLAIM.sent) return false;
  P.claim = why === CLAIM.CLAIMED || why === CLAIM.OWNER ? CLAIM.lost : CLAIM.wanted;
  P.claimAt = t + CLAIM.every;
  return true;
}
/** online: does this screen relay pack P's lads (src/main.js registerOnlineNpcs)? A walking or hunting pack, yes (its
 *  area's owner's); a hangout group only while claimed - chasing you or not: unclaimed, every screen draws it computed */
export const packRelayed = P => !P || !P.ambient || !!P.detached || (P.mode === 'chase' && !P.hangId);
/** the group settled back at its spot without its claim ever going out: a computed group again */
export function claimCalm(P) { if (P.claim === CLAIM.wanted) P.claim = CLAIM.none; }
/** how many lads in the group that turns up at S (R: rng) */
export function groupSize(R = Math.random) {
  let s = 0; for (const e of HANGOUT.size) s += e[1];
  let x = R() * s; for (const [n, w] of HANGOUT.size) { x -= w; if (x < 0) return n; }
  return 3;
}

// ------------------------------------------------------------------ the world: what's solid, wet, walkable
const PITS = Object.values(STATION_MODELS).filter(M => M.pit).map(M => ({ A: M.frame.A, U: M.frame.U, N: M.frame.N, ...M.pit }));
export function inStationPit(x, z) { for (const P of PITS) { const dx = x - P.A[0], dz = z - P.A[1], s = dx * P.U[0] + dz * P.U[1], t = dx * P.N[0] + dz * P.N[1]; if (s >= P.s0 && s <= P.s1 && t >= P.t0 && t <= P.t1) return true; } return false; }
/** the checks the spots and their layouts use: { W, col, playable? } -> { ok(x, z), dry(x, z, r), wallNear(x, z, R) } */
export function makeChecks({ W, col, playable = null }) {
  const wet = (x, z) => (W.isWater ? W.isWater(x, z) : !!W.inLagoon?.(x, z));
  const inPlay = (x, z) => (playable ? playable(x, z) : W.playable ? W.playable(x, z) : true);
  const blocked = (x, z) => !!col?.pointBlocked?.(x, W.groundY(x, z) + 1, z);
  /** a standing spot: walkable ground (not a building / roof, not water), off the carriageway, nothing solid there */
  // (not in a modelled station's pit: the map still calls Central's platforms and tracks a plaza, and a group stood on the track bed)
  const ok = (x, z) => Number.isFinite(x) && Number.isFinite(z) && inPlay(x, z) && W.walkable(x, z) && !W.isRoad(x, z) && !wet(x, z) && !inStationPit(x, z) && !blocked(x, z);
  /** open, level, dry footing all round (x, z) out to r */
  const roomy = (x, z, r) => {
    if (!ok(x, z)) return false;
    const y0 = W.groundY(x, z);
    for (let k = 0; k < 12; k++) {
      const a = k / 12 * TAU;
      for (const f of [0.5, 1]) {
        const px = x + Math.sin(a) * r * f, pz = z + Math.cos(a) * r * f;
        if (!ok(px, pz) || Math.abs(W.groundY(px, pz) - y0) > 0.35) return false;
      }
    }
    return true;
  };
  const dry = (x, z, r) => { for (let k = 0; k < 16; k++) { const a = k / 16 * TAU; for (const f of [0.5, 1]) if (wet(x + Math.sin(a) * r * f, z + Math.cos(a) * r * f)) return false; } return !wet(x, z); };
  /** the nearest building face within R that faces (x, z): { x, z (on the face), nx, nz (out, towards the point), ux, uz
   *  (along it), d, len } | null. Walls of buildings only: taller than a person, a face at least 2.5 m long */
  function wallNear(x, z, R) {
    if (!col?.near) return null;
    let best = null;
    col.near(x, z, R, o => {
      if (o.t === 1 || !(o.h > 2.6)) return;
      if (o.t === 0) {
        if ((o.x1 - o.x0) * (o.z1 - o.z0) < 30) return;          // (parked cars, kiosks, props)
        const faces = [[o.x0, o.z0, o.x1, o.z0, 0, -1], [o.x1, o.z0, o.x1, o.z1, 1, 0], [o.x1, o.z1, o.x0, o.z1, 0, 1], [o.x0, o.z1, o.x0, o.z0, -1, 0]];
        for (const [ax, az, bx, bz, nx, nz] of faces) best = face(ax, az, bx, bz, nx, nz, x, z, R, best);
        return;
      }
      // (a polygon's numbers in one array: corners x, z, edges dx, dz, normals x, z - src/physics.js Poly)
      const d = o.d, n = o.n;
      for (let e = 0; e < n; e++) best = face(d[e], d[n + e], d[e] + d[2 * n + e], d[n + e] + d[3 * n + e], d[4 * n + e], d[5 * n + e], x, z, R, best);
    });
    return best;
  }
  return { ok, roomy, dry, wet, wallNear, blocked };
}
function face(ax, az, bx, bz, nx, nz, x, z, R, best) {
  const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez, len = Math.sqrt(l2);
  if (len < 2.5) return best;
  let t = ((x - ax) * ex + (z - az) * ez) / l2; t = clamp(t, 0, 1);
  const qx = ax + ex * t, qz = az + ez * t, d = Math.hypot(x - qx, z - qz);
  if (d > R || (best && d >= best.d) || (x - qx) * nx + (z - qz) * nz <= 0) return best;   // (the point is on its outside)
  return { x: qx, z: qz, nx, nz, ux: ex / len, uz: ez / len, d, len, t, ax, az, bx, bz };
}

// ------------------------------------------------------------------ the spots on this map
/**
 * The spots, resolved on the real map. ctx: { W, col, net (RN.pedNet), seats (decor's world.spawns.benches), playable,
 * loiter (decor's world.spawns.loiter: the crackheads' spots, kept clear of) } -> [{ id, name, tags, w, x, z, wall,
 * awning, seats, node }] (spots that can't be placed are left out; the reason is in .skipped)
 */
export function buildHangouts(ctx) {
  const { W, net = null, seats = [], loiter = [] } = ctx;
  const C = makeChecks(ctx);
  const out = [], skipped = [];
  const nearNode = (x, z, r) => {
    if (!net) return -1;
    const SG = net.SG, gx = Math.floor(x / SG), gz = Math.floor(z / SG), rr = Math.ceil(r / SG);
    let best = -1, bd = r * r;
    for (let i = gx - rr; i <= gx + rr; i++) for (let j = gz - rr; j <= gz + rr; j++) {
      const cell = net.grid.get(i + ',' + j); if (!cell) continue;
      for (const k of cell) { const N = net.nodes[k]; if (!N.adj.length) continue; const d = (N.x - x) ** 2 + (N.z - z) ** 2; if (d < bd) { bd = d; best = k; } }
    }
    return best;
  };
  for (const def of SPOTS) {
    let p = null;
    if (def.ll && W.latLonToXZ) { const [x, z] = W.latLonToXZ(def.ll[0], def.ll[1]); p = { x, z }; }
    else if (def.place) { const q = W.place?.(def.place); if (q) p = { x: q.x, z: q.z }; }
    else if (def.xz) p = { x: def.xz[0], z: def.xz[1] };
    if (!p) { skipped.push([def.id, 'no such place']); continue; }
    // the nearest point with room round it: dry footpath / plaza, off the road, nothing solid, level, near the footways
    const water = def.tags.includes('lagoon') ? HANGOUT.water + 1 : HANGOUT.water;
    let best = null, bd = Infinity;
    for (let r = 0; r <= HANGOUT.snap && !best; r += 1) {
      const n = r === 0 ? 1 : Math.ceil(TAU * r / 1.5);
      for (let k = 0; k < n; k++) {
        const a = k / n * TAU, x = p.x + Math.sin(a) * r, z = p.z + Math.cos(a) * r;
        if (!C.roomy(x, z, HANGOUT.clear) || !C.dry(x, z, water)) continue;
        if (loiter.some(l => Math.hypot(l.x - x, l.z - z) < 10)) continue;          // (a crackhead's spot)
        if (nearNode(x, z, HANGOUT.graph) < 0) continue;
        const d = Math.hypot(x - p.x, z - p.z);
        if (d < bd) { bd = d; best = { x, z }; }
      }
    }
    if (!best) { skipped.push([def.id, 'no room near it']); continue; }
    if (out.some(o => Math.hypot(o.x - best.x, o.z - best.z) < HANGOUT.sep)) { skipped.push([def.id, 'too close to another spot']); continue; }
    const S = { id: def.id, name: def.name, tags: def.tags, w: def.w, x: +best.x.toFixed(2), z: +best.z.toFixed(2), node: nearNode(best.x, best.z, HANGOUT.graph) };
    // a wall to lean on (a face with standing room in front of it), and whether it's a shopfront awning (footpath / Mall)
    S.wall = leanWall(C, W, S.x, S.z);
    S.awning = S.wall && (W.surfaceAt ? [3, 12].includes(W.surfaceAt(S.wall.x + S.wall.nx * 0.8, S.wall.z + S.wall.nz * 0.8)) : true) ? S.wall : null;
    // seats and ledges near it (decor's benches, the bus shelters, the granite / planter ledges)
    S.seats = seats.filter(b => b && Number.isFinite(b.x) && Math.hypot(b.x - S.x, b.z - S.z) < HANGOUT.seatR && C.ok(b.x + Math.sin(b.ry || 0) * 1.2, b.z + Math.cos(b.ry || 0) * 1.2))
      .sort((a, b) => Math.hypot(a.x - S.x, a.z - S.z) - Math.hypot(b.x - S.x, b.z - S.z)).slice(0, 3);
    out.push(S);
  }
  out.skipped = skipped;
  return out;
}
function leanWall(C, W, x, z) {
  const w = C.wallNear(x, z, HANGOUT.wallR);
  if (!w) return null;
  // standing room along it: a lean point 0.34 m out, and 1.6 m out in front of that
  for (const s of [0, -1, 1, -2, 2]) {
    const t = clamp(w.t + s / w.len, 0.1, 0.9), qx = w.ax + (w.bx - w.ax) * t, qz = w.az + (w.bz - w.az) * t;
    const lx = qx + w.nx * 0.34, lz = qz + w.nz * 0.34;
    if (C.ok(lx, lz) && C.ok(qx + w.nx * 1.6, qz + w.nz * 1.6) && C.ok(qx + w.nx * 0.9, qz + w.nz * 0.9)) return { ...w, x: qx, z: qz };
  }
  return null;
}

// ------------------------------------------------------------------ how a group stands at a spot
/**
 * The places for n lads at spot S: [{ x, z, heading, act }] with act 'stand' | 'squat' | 'lean' (back to S.wall,
 * facing out) | 'sit' (on seat .seat: the game picks the spot on it, .x/.z is in front of it to walk to). o: { night,
 * R, ok (x, z) -> standing spot ok, seatOk (seat) -> it may be sat on (free), style (force: 'circle' | 'wall' | 'seat') }.
 * Every standing place passes ok and is at least 0.65 m from the next.
 */
export function arrange(S, n, o = {}) {
  const R = o.R || Math.random, ok = o.ok || (() => true), seatOk = o.seatOk || (() => false);
  const wall = o.night && S.awning ? S.awning : S.wall;
  const seat = (S.seats || []).find(b => seatOk(b)) || null;
  let style = o.style;
  if (!style) {
    if (o.night && S.awning && R() < 0.75) style = 'wall';                      // after dark: in under the awning
    else { const r = R(); style = r < 0.3 && wall ? 'wall' : r < 0.6 && seat ? 'seat' : 'circle'; }
  }
  let slots = null;
  if (style === 'wall' && wall) slots = wallLayout(wall, n, R, ok);
  if (!slots && style === 'seat' && seat) slots = seatLayout(seat, n, R, ok);
  if (!slots) slots = circleLayout(S, n, R, ok);
  return slots;
}
const apart = (slots, x, z, min = 0.72) => slots.every(s => Math.hypot(s.x - x, s.z - z) >= min);   // (src/eshays.js keeps lads 0.7 m apart)
const faceTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);
function circleLayout(S, n, R, ok) {
  const base = 0.62 + 0.14 * n;                                  // m: 2 face each other ~1.6 m apart, 4 in a ~2.2 m ring
  for (let tryN = 0; tryN < 24; tryN++) {
    const shrink = tryN < 8 ? 1 : tryN < 16 ? 0.85 : 0.72;
    const a0 = R() * TAU, slots = [];
    const sq = n >= 3 && R() < 0.45 ? Math.floor(R() * n) : -1;    // one of them squatting
    for (let i = 0; i < n; i++) {
      const a = a0 + i * TAU / n + (R() - 0.5) * 0.5, r = base * shrink * (0.88 + R() * 0.24);
      const x = S.x + Math.sin(a) * r, z = S.z + Math.cos(a) * r;
      if (!ok(x, z) || !apart(slots, x, z)) break;
      slots.push({ x, z, heading: faceTo(x, z, S.x, S.z) + (R() - 0.5) * 0.6, act: i === sq ? 'squat' : 'stand' });
    }
    if (slots.length === n) return slots;
  }
  // (a cramped spot: shoulder to shoulder, all facing the same way)
  const out = [];
  for (let i = 0; i < n; i++) { const x = S.x + (i - (n - 1) / 2) * 0.75, z = S.z; if (ok(x, z) && apart(out, x, z)) out.push({ x, z, heading: R() * TAU, act: 'stand' }); }
  return out.length ? out : [{ x: S.x, z: S.z, heading: 0, act: 'stand' }];
}
function wallLayout(w, n, R, ok) {
  const out = [], leaners = n >= 3 && R() < 0.6 ? 2 : 1, out0 = Math.atan2(w.nx, w.nz);
  const along = (t, off) => ({ x: w.x + w.ux * t + w.nx * off, z: w.z + w.uz * t + w.nz * off });
  // the leaners: back to the wall, side by side
  for (let i = 0, t = -0.45 * (leaners - 1); i < leaners; i++, t += 0.9) {
    for (const dt of [0, 0.5, -0.5, 1, -1]) {
      const p = along(t + dt, 0.34);
      if (ok(p.x, p.z) && apart(out, p.x, p.z)) { out.push({ x: p.x, z: p.z, heading: out0 + (R() - 0.5) * 0.25, act: 'lean' }); break; }
    }
  }
  if (!out.length) return null;
  const mx = out.reduce((s, q) => s + q.x, 0) / out.length, mz = out.reduce((s, q) => s + q.z, 0) / out.length;
  // the rest: standing in front of them, facing them
  for (let i = out.length, k = 0; i < n && k < 12; k++) {
    const t = (k % 3 - 1) * 0.9 + (R() - 0.5) * 0.3, off = 1.45 + R() * 0.45, p = along(t, off);
    if (!ok(p.x, p.z) || !apart(out, p.x, p.z)) continue;
    out.push({ x: p.x, z: p.z, heading: faceTo(p.x, p.z, mx, mz) + (R() - 0.5) * 0.4, act: 'stand' }); i++;
  }
  return out.length === n ? out : null;
}
function seatLayout(b, n, R, ok) {
  const out = [], fx = Math.sin(b.ry || 0), fz = Math.cos(b.ry || 0), rx = Math.cos(b.ry || 0), rz = -Math.sin(b.ry || 0);
  const sitters = Math.min(n - (n >= 3 ? 1 : 0), 2);
  for (let i = 0; i < sitters; i++) out.push({ x: b.x + fx * 0.9, z: b.z + fz * 0.9, heading: b.ry || 0, act: 'sit', seat: b, k: i });
  for (let i = out.length, k = 0; i < n && k < 12; k++) {
    const lat = (k % 3 - 1) * 0.85 + (R() - 0.5) * 0.3, off = 1.5 + R() * 0.4;
    const x = b.x + fx * off + rx * lat, z = b.z + fz * off + rz * lat;
    if (!ok(x, z) || !apart(out.filter(s => s.act !== 'sit'), x, z)) continue;
    out.push({ x, z, heading: faceTo(x, z, b.x, b.z) + (R() - 0.5) * 0.4, act: 'stand' }); i++;
  }
  return out.length === n ? out : null;
}
