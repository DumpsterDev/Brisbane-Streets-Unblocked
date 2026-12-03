// Pedestrians on the real footway graph (RN.pedNet from src/osm/roadnet.js buildPedNet).
// Same public API as the old grid Pedestrians (src/people.js): list[{h, x, z, down, scared}], spawn(), update(dt, time, player), scare(x, z, r).
//   - walk the mapped Brisbane footpaths, keeping left; generated sidewalks fill gaps in OSM
//   - crossings (src/npc/crossing.js): step off the kerb only when the signal allows it AND there is a safe gap in the
//     traffic (every vehicle projected along its path, at street level); waiting a long time never makes it safe, it
//     sends them to look for another way. Fear makes them give up waiting sooner, never cross into a car.
//   - LOD like the old Pedestrians: hidden and not animated beyond 160 m; people far from the player are
//     quietly moved to footpaths 70-240 m from the player so the streets around them stay busy. That makes them a new
//     person (src/npc/identity.js recycleIdentity). Persistent people are never moved or re-dressed.
//   - water (the river, ponds, pools, the Streets Beach lagoon, the King George Square fountain: src/osm/data.js
//     isWater) is never walked, waited in or spawned in: its edges are out of the graph (src/osm/roadnet.js pruneWater),
//     their place on the footpath stays out of it, and anyone who ends up in it anyway (knocked off a bridge, shoved in
//     a fight) wades - or swims, in the river - to the nearest dry ground and climbs out, then walks back to a footpath.
// How a body moves (measured in the game: heading change per frame, foot slide, speed jumps; see MOVE / TURN):
//   - their pace eases up and down (MOVE), slowing to a stop at the end of a route, at the kerb, through a U-turn
//   - where they walk on the footpath is continuous: keep-left offsets meet at each bend (mitred), bends are rounded
//     (CORNER, never through a wall), the offset stays clear of walls, kerbs and water by a margin (CLEAR, looked up
//     ahead so they drift across instead of popping), and anything that still puts them off their line is walked back
//   - they face where they're going, turning at a human rate (TURN), and the stride is paced by how fast the body really
//     moves (backwards for a step back), so the feet hold the ground
//   - standing still (waiting at the kerb, a bus stop, a shop window) they glance about (people.js h.lookYaw)
//   - they keep out of each other's way (_avoid): round people standing, lying or slower, behind them when there's no
//     room, keep left head on, a step apart when touching; standing people shuffle apart
//   - knocked down with no ragdoll free, they get up with the GetUp clip (_getUp, src/combat.js GETUP), not a pop
// Where the crowd comes from and where it walks (to add new kinds of people on foot):
//   - spawn() and the recycler in update(): a spot from _spotNear (_spawnIndex: every walkable edge weighted by its length
//     x _spawnW, how busy that ground is - the Mall and the plazas a lot per metre of their centre line, as they are
//     mapped as a line down a wide space), dressed by _look (src/people.js randomLook / crowdCtx -> src/crowdlook.js);
//     on the Mall and plazas each person walks their own lane across the width (WIDE, p.spread)
//   - routes: the footway graph (src/osm/roadnet.js buildPedNet, water pruned: pruneWater); walking about: _chooseRoam
//     (one edge ahead: _next); on purpose: navigateTo / _plan (A*) for the goals of src/npc/activities.js (strolls to
//     randomSpot, named places, stops, benches, shop windows: src/npc/destinations.js)
//   - kept off: keepOff(off) takes ground out of the graph while a runtime layer lasts (the city trains' tracks at street
//     level: the Roma St throat's footway across the yard - src/rail/index.js); keepOff(null) gives it back
// This is the only owner of a pedestrian's feet (src/combat.js takes them while p.ctrl is set; a ragdoll while down).
// Goal-driven activities (src/npc/activities.js) command it, they never move the body themselves:
//   navigateTo(p, dest, opts) -> { ok, routeId?, reason? }   a planned route over the footway graph (A*), then a short
//                            straight leg off the graph to the exact spot (a bench's approach point)
//   navigationStatus(p)   -> { state: 'idle' | 'moving' | 'arrived' | 'failed', reason?, routeId? }
//   cancelNavigation(p, routeId)   back to walking about (an arrived / failed person stands until this)
//   hold(p, { face, heading }) / release(p)   stand still (waiting, meeting someone)
//   talkHold(p, face) / talkRelease(p)   stop to talk (src/cityai.js): a stop in a step, facing them, head first; the
//                            mode, route and goal kept, then on from where they stand (p.talk while it lasts)
//   sitAt(p, seat) / standUp(p, { quick }) / seatStatus(p)   reserve-free seating motions: turn, sit down (a controlled
//                            transition from the approach point onto the seat), stand up the same way back
// p.mode: 'roam' (the old random walk) | 'nav' | 'hold' | 'sit'.
import { Human, randomLook, crowdCtx } from '../people.js';
import { buildPedNet, mulberry32, pruneWater } from './roadnet.js';
import { Ragdolls } from '../ragdoll.js';
import { ensureIdentity, recycleIdentity } from '../npc/identity.js';
import { crossingDecision, safeGap, waitLimit } from '../npc/crossing.js';
import { GETUP } from '../combat.js';
import { moveInfo, LOD, POSE } from '../people.js';
import { SIMLOD, ACTIVE, simState, tier as simTier, maxOwed, timeToContact, tierCounts } from '../simlod.js';

const ROAD = new Set([2, 8]);
const NAV = {
  legMax: 30,            // m: the longest straight walk off the graph to the exact spot
  candR: 40,             // m: graph nodes considered as the end of the route
  stall: 8,              // s without getting closer (not counting waiting at a crossing or being held) -> replan
  replans: 3,            // replans before the route fails
  expand: 80000,         // A* node expansions before giving up
  level: 1.2,            // m: arrived only on the same level as the spot
};
const AVOID = { cell: 3, look: 2.6, near: 0.75, shift: 0.65, ease: 1.6, yieldHold: 0.6 };
// room a walker leaves you (m, centre to centre, round where you'll pass): room at your ordinary pace (3.4 m/s) and below
// - shoulders a hand apart, a close pass, not a force field (it was 0.85 walking and 1.1 at anything over 2.6 m/s, which
// is every pace you have: torsos never came within ~0.5 m) - plus perMs per m/s over pace (a sprint: ~0.84), at most
// max; over: m wider than room they aim for (their step lags behind the aim); ride: you on a Lime / an e-bike. lat: m/s
// they step aside at for you (not the 0.45-1.05 glide across the path); overlap: see the end of update
export const PERSONAL = { room: 0.6, over: 0.18, pace: 3.4, perMs: 0.06, max: 0.9, ride: 1.1, lat: 0.6, overlap: 0.3 };
// vehicles (_carSteer): pad m kept off a footprint; body: the walker's half-width; look: m of their walk checked ahead
// (at probe fractions); still: m/s below which it's standing; waitGo: s before stepping round a standing one, by its
// end plus round m; level: m of height that puts it on another level (a deck)
const CAR = { pad: 0.12, skin: 0.15, body: 0.28, look: 1.6, probe: [0.2, 0.55, 1], still: 0.4, waitGo: 0.8, round: 0.6, level: 2.5 };
// pace (m/s2): walkers get up to speed in about a second and ease off over half a metre; someone stopped short (held
// for a chat) stops in a step; a scared one bolts
// back onto their line: their pace plus pull m/s per metre off it, at most catchUp m/s (more when scared); lateral: the
// quickest they drift across the footpath (keep left, stepping round someone, a narrow bit); margin: kept from a wall,
// the kerb or water; arrive: the pace below which they've stopped at the end of a route
export const MOVE = { acc: 1.5, accScared: 5, dec: 2.2, stop: 6, lat: 0.45, pull: 2.5, catchUp: 2.4, margin: 0.22, arrive: 0.15 };
// facing: eased toward where they're going (time constant tau s), at most rate rad/s (rateFast running / scared); a turn
// of more than slow[i][0] rad from the way they're walking cuts the pace to slow[i][1] until they've come round
export const TURN = { tau: 0.13, rate: 4.4, rateFast: 7.5, slow: [[2.2, 0.12], [1.4, 0.4], [0.8, 0.75]] };
const SLOW_COS = TURN.slow.map(([a, k]) => [Math.cos(a), k]);   // (the same, as the cosine of the turn)
// bends of more than min rad (and less than max: a U-turn is a stop and turn) are rounded over up to r m each side
// (at most frac of either edge), unless that would cut through a wall, the kerb or water
const CORNER = { r: 1.2, frac: 0.42, min: 0.12, max: 2.5 };
// room either side of an edge's line, per chunk m: up to max m, in steps (lazily, once per edge); looked ahead m on
const CLEAR = { chunk: 4, max: 1.6, step: 0.2, ahead: 3 };
// Queen St Mall, King George Square and the other plazas (surface 12 / 4) are mapped as a line or two down the middle:
// there the room is looked for out to wideMax m (in wideStep steps), and where it is more than span m across, each
// person walks their own lane across the width (f0 + f1 * p.spread of the way from its right edge to its left: a
// little to the left of the middle on average, as people keep left) instead of all of them on the centre line
// The same on a footway line with more than `side` m of room on both sides all along it (King George Square and the
// forecourts are mapped as plain footway: f0003; peds.js _laneRoom)
const WIDE = { max: 9, maxFoot: 6, step: 0.5, span: 3, side: 2, f0: 0.15, f1: 0.75 };
// glances (rad, s): at the kerb both ways along the road; standing about, now and then
const GLANCE = { kerb: [0.55, 1.0], stand: [0.25, 0.8], every: [1.4, 4.5] };
const PED_RUN = [2.7, 2.3];       // (people.js h.gaitRun: scared, they run - a 3 m/s speed-walk slid the feet)
const TALK_STOP = 0.4;            // s: stopped to talk (talkHold), from their pace to standing still (src/talk.js TALK.stop)
// The crowd behind the camera (near enough to be simulated, culled from view: people.js h.onScreen, set by main.js
// cullPeople) walks on every `every`-th step with the time of the steps between (at most `max` s): the same walk at a
// third of the cost. Far in view (beyond people.js POSE.mid from the camera, where they're posed 10 times a second)
// they walk on every 2nd step (at most `maxFar` s). Not someone near you (`near` m), fighting, down, getting up,
// wading, talking or a persistent NPC. Seen again / come closer, they're stepped at once (and posed: cullPeople
// catchUpPose). o.rest = false: every step (A/B, tests).
export const REST = { every: 3, max: 0.05, near: 8, everyFar: 2, maxFar: 0.035 };
// How full a patch of footpath may get (people per cell x cell m square; _crowded / _thin): ordinary footpath cap, a
// plaza capPlaza, the Mall capMall. Counted every `every` s; at most perStep people moved on per count, never one
// within keepNear m of you or one in view nearer than visMin. (King George Square held 85 of the 140 people within
// 60 m of it a minute in, a stream of 25 down one line: map fault f0003)
export const CROWD = { cell: 20, cap: 6, capPlaza: 9, capMall: 14, every: 0.5, perStep: 2, keepNear: 25 };
// online, a shared walker steps aside for your body: within room m, up to max m, eased at ease 1/s (cosmetic, local: never
// written back - every screen's walker is where the schedule has them); the bodies of the put-away solo crowd kept at most
const SHARED_STEP = { room: 0.9, max: 0.6, ease: 5 }, POOL_MAX = 160;
const PF_MAX = 0.3;               // s: the most a batched walker waits for the next displayed frame (update, presented)
const smooth = k => { k = Math.min(1, Math.max(0, k)); return k * k * (3 - 2 * k); };
const angLerp = (a, b, k) => { let d = b - a; d = Math.atan2(Math.sin(d), Math.cos(d)); return a + d * k; };
const TAU = Math.PI * 2, wrap = a => a - TAU * Math.round(a / TAU);   // (an angle into -PI..PI)
const _P = { x: 0, z: 0 }, _M = { x: 0, z: 0 }, _R = { x: 0, z: 0 };
// the mitred offset at a bend from direction u to v (unit vectors): the keep-left offset per metre of lateral, so both
// edges' offset lines meet there (out); false for a near U-turn
function miter(ux, uz, vx, vz, out) {
  const mx = uz + vz, mz = -ux - vx, ml = Math.hypot(mx, mz);
  if (ml < 0.3) return false;
  const nx = mx / ml, nz = mz / ml, c = nx * uz - nz * ux, s = 1 / Math.max(0.5, c);
  out.x = nx * s; out.z = nz * s;
  return true;
}

// a small binary heap of [priority, value] for A*
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(k, v) {
    const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, top = V[0], lk = K.pop(), lv = V.pop(), n = K.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= lk) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = lk; V[i] = lv;
    }
    return top;
  }
}

export class Pedestrians {
  /**
   * @param scene THREE.Scene
   * @param W world, @param RN road network (RN.pedNet is built if missing)
   * @param count number of people (default 100)
   * @param opts {center:{x,z}, traffic (Traffic, for crossings), seed, hideDist=160, recycleDist=180,
   *   spawnMin=45, spawnMax=165, visMin=140 (closer relocations must be hidden behind a building), col (the collision
   *   world: avoidance never steps into a wall), playerCar() (the player's vehicle, for crossing gaps), avoid=true,
   *   crowd (people start drawn by the GPU crowd, src/crowd: no rig until they come near - how they are drawn only)}
   */
  constructor(scene, W, RN, count = 100, opts = {}) {
    this.scene = scene; this.W = W; this.RN = RN;
    this.net = RN.pedNet || (RN.pedNet = buildPedNet(W, RN));
    // water decor drew after the graph was built (the Streets Beach lagoon, the King George Square fountain): out of
    // the graph before anyone walks it (src/osm/data.js addWater)
    // ...and the river wherever no deck is drawn over it (W.openWater, src/osm/ground.js): the raster calls a mapped
    // walkway over the river a bridge (code 7, walkable) even where no deck is drawn, so the crowd walked on the water
    // under the Riverside Expressway at North Quay (map fault f0017)
    const iw = typeof W.isWater === 'function' ? W.isWater : null, ow = typeof W.openWater === 'function' ? W.openWater : null;
    this._wetFn = iw && ow ? (x, z) => iw(x, z) || ow(x, z) : iw || ow;
    if (iw && (this.net.waterVersion ?? -1) !== (W.waterVersion || 0)) pruneWater(this.net, W);
    // footways OSM runs through buildings (indoor corridors: one goes straight through the GPO): mostly inside a
    // building footprint -> nobody walks them (they looked like people walking through walls)
    const E = this.net.edges, N0 = this.net.nodes;
    this.indoor = new Uint8Array(E.length);
    for (let i = 0; i < E.length; i++) {
      if (E[i].dead) continue;
      const A = N0[E[i].a], B = N0[E[i].b], L = Math.hypot(B.x - A.x, B.z - A.z), n = Math.max(2, Math.ceil(L / 2));
      let inB = 0;
      for (let k = 1; k < n; k++) { const t = k / n; if (W.surfaceAt(A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t) === 6) inB++; }
      if (inB / (n - 1) > 0.4) this.indoor[i] = 1;
    }
    // footways over open water (W.openWater: no deck drawn under them, f0017): 1 m or more of one over the river and
    // nobody walks it (crossings too: there is no road over the water there either)
    this.wetEdges = 0;
    if (ow) {
      for (let i = 0; i < E.length; i++) {
        const e = E[i];
        if (e.dead || this.indoor[i]) continue;
        const A = N0[e.a], B = N0[e.b], L = Math.hypot(B.x - A.x, B.z - A.z), m = Math.max(2, Math.ceil(L / 0.5));
        let run = 0, best = 0;
        for (let k = 0; k <= m; k++) {
          const x = A.x + (B.x - A.x) * k / m, z = A.z + (B.z - A.z) * k / m;
          if (ow(x, z)) { run += L / m; if (run > best) best = run; } else run = 0;
        }
        if (best >= 1) { this.indoor[i] = 1; this.wetEdges++; }
      }
    }
    // ...and footways mapped through something solid the raster doesn't call a building (the GPO's arcade, GOMA, a
    // landmark's walls, a monument's plinth): a stretch of 1.5 m or more inside a collider at body height and nobody
    // walks them either; 0.6 m or more, when there's another way round between its ends. (Crossings stay: they are how
    // the graph gets over the road.) ~50 ms once.
    this.walledEdges = 0;
    if (opts.col?.pointBlocked) {
      const maybe = [];
      for (let i = 0; i < E.length; i++) {
        const e = E[i];
        if (e.dead || e.cross || this.indoor[i]) continue;
        const A = N0[e.a], B = N0[e.b], L = e.len || 1, m = Math.max(2, Math.ceil(L / 0.25));
        let run = 0, best = 0;
        for (let k = 1; k < m; k++) {
          const x = A.x + (B.x - A.x) * k / m, z = A.z + (B.z - A.z) * k / m;
          if (opts.col.pointBlocked(x, W.groundY(x, z) + 1.0, z)) { run += L / m; if (run > best) best = run; } else run = 0;
        }
        if (best >= 1.5) { this.indoor[i] = 1; this.walledEdges++; } else if (best >= 0.6) maybe.push(i);
      }
      for (const i of maybe) if (this._otherWay(i, 3000)) { this.indoor[i] = 1; this.walledEdges++; }
    }
    this._off = null; this.keptOff = 0;   // (ground kept off while a runtime layer lasts: keepOff - the city trains' tracks)
    this.clr = new Array(E.length);       // per edge: room either side of its line (CLEAR), worked out when first walked
    this.corners = new Map();             // per bend (edge in, edge out): the rounding radius (0: none)
    this.o = Object.assign({ hideDist: 160, recycleDist: 180, spawnMin: 45, spawnMax: 165, visMin: 140, initRadius: 170, avoid: true, rest: true }, opts);
    this.traffic = opts.traffic || null;
    this.col = opts.col || null;
    this.rng = mulberry32(opts.seed ?? 4101);
    this.rng2 = mulberry32(((opts.seed ?? 4101) ^ 0x5bd1e995) >>> 0);   // (glances: the route choices keep their own sequence)
    this.list = [];
    this._pull = 1;
    this._seq = 0; this._route = 0;
    this.clock = 0;
    this.onRecycle = null;          // (p) just before a background person is moved out of sight and becomes someone new
    this.stats = { crossings: 0, signalCrossings: 0, relocated: 0, gaveUp: 0, routes: 0, routeFails: 0, arrived: 0, replans: 0, avoided: 0, waded: 0, kerbStops: 0 };
    const sq = W.cityhall && (W.cityhall.squareCentre || [W.cityhall.x, W.cityhall.z]);
    this.center = opts.center || (sq ? { x: sq[0] ?? sq.x, z: sq[1] ?? sq.z } : { x: 0, z: 0 });
    for (let k = 0; k < count; k++) this.spawn();
    this._up = (p, limp) => this._rehome(p, limp);    // shared Ragdolls onUp (no closure per hit)
  }
  /** is there a way between edge ei's ends that doesn't use it (nor anything nobody walks), within `budget` nodes? */
  _otherWay(ei, budget) {
    const N = this.net.nodes, E = this.net.edges, a = E[ei].a, b = E[ei].b, seen = new Set([a]), st = [a];
    while (st.length && seen.size < budget) {
      const v = st.pop();
      for (const j of N[v].adj) {
        if (j === ei || this.indoor[j] || E[j].dead) continue;
        const w = E[j].a === v ? E[j].b : E[j].a;
        if (w === b) return true;
        if (!seen.has(w)) { seen.add(w); st.push(w); }
      }
    }
    return false;
  }
  /** ground a runtime layer keeps everyone off while it lasts (the city trains' tracks at street level: src/rail/index.js
   *  with src/rail/net.js keepOffTest). off = { at(x, z), line(x0, z0, x1, z1) (optional: any point of the straight line
   *  on it; else at() every 1 m), near(x0, z0, x1, z1) (optional: false = nothing of it near that box) } | null (lifted:
   *  everything as before). A footway with a point on it
   *  is out of the graph - bit 2 of this.indoor, so nobody walks it, is put on it or is routed over it - as is a straight
   *  leg off the graph across it (_legClear), and it is no footpath spot (_footOk: the room either side of a line stops
   *  at it, so nobody's lane or rounded corner runs onto it); a route already planned over one is planned again. The room
   *  worked out beside any line within WIDE.max of it (on or off) is worked out again. -> the edges taken out */
  keepOff(off) {
    const E = this.net.edges, N = this.net.nodes, ind = this.indoor, was = this._off;
    for (let i = 0; i < ind.length; i++) ind[i] &= ~2;
    this._off = off && typeof off.at === 'function' ? off : null;
    // (the room beside the lines near either test: _clearance, _laneRoom and _corner are cached per edge)
    const R = WIDE.max + 1, redo = new Set();
    for (const o of [was, this._off]) {
      if (!o) continue;
      for (let i = 0; i < E.length; i++) {
        const e = E[i]; if (e.dead || redo.has(i)) continue;
        const A = N[e.a], B = N[e.b];
        if (!o.near || o.near(Math.min(A.x, B.x) - R, Math.min(A.z, B.z) - R, Math.max(A.x, B.x) + R, Math.max(A.z, B.z) + R)) redo.add(i);
      }
    }
    for (const i of redo) { this.clr[i] = undefined; this.laneR?.delete(i); }
    if (redo.size) for (const k of [...this.corners.keys()]) if (redo.has(Math.floor(k / 1048576)) || redo.has(k % 1048576)) this.corners.delete(k);
    let n = 0;
    if (this._off) {
      const at = this._off.at, line = this._off.line, near = this._off.near;
      for (let i = 0; i < E.length; i++) {
        const e = E[i];
        if (e.dead || ind[i]) continue;
        const A = N[e.a], B = N[e.b];
        if (near && !near(A.x, A.z, B.x, B.z)) continue;
        let hit = false;
        if (line) hit = line(A.x, A.z, B.x, B.z);
        else { const m = Math.max(1, Math.ceil(Math.hypot(B.x - A.x, B.z - A.z))); for (let k = 0; k <= m && !hit; k++) hit = at(A.x + (B.x - A.x) * k / m, A.z + (B.z - A.z) * k / m); }
        if (hit) { ind[i] |= 2; n++; }
      }
      for (const p of this.list) if (p.nav && p.nav.state === 'moving' && p.nav.path && p.nav.path.some(ei => ind[ei] & 2)) p.nav.needReplan = true;
    }
    this.keptOff = n;
    return n;
  }
  /** A vehicle (or a Lime / a running player) hits pedestrian p: o = Ragdolls.hit options ({car} or {vx, vz, mass}).
   *  The ragdoll (src/ragdoll.js) owns the body until they are back up; falls back to the canned fall. */
  hit(p, o, downT = 1.2) {                                     // (canned fall: 1.2 s down, was 3; then the GetUp clip)
    if (p.down > 0) return false;
    if (p.mode === 'sit') { p.sit = null; p.mode = 'roam'; if (p.h) p.h.legFix = 0; }   // knocked off the seat
    p.wade = null; p.v = 0; p.upT = 0;
    o.onUp = this._up;
    if (Ragdolls.hit(p.h, p, o)) return true;
    p.down = downT;
    return true;
  }
  /** p turns their back on (x, z) (the player they've finished with, src/cityai.js): if that's the way they were
   *  walking, they turn round on their footpath and head back the other way (a kerb they were waiting at included).
   *  Someone on their way somewhere (p.nav) or sitting keeps to it. */
  turnFrom(p, x, z) {
    if (p.mode !== 'roam' || p.wade) return false;
    const net = this.net, A = net.nodes[p.from], B = net.nodes[p.to];
    if (!A || !B || p.down > 0) return false;
    const ux = B.x - A.x, uz = B.z - A.z;
    if (ux * (x - p.x) + uz * (z - p.z) <= 0) return false;       // already walking away from them
    const k = p.from; p.from = p.to; p.to = k; p.t = 1 - p.t; p.waiting = false; p.waitT = 0;
    this._reversed(p);
    return true;
  }
  // they now walk their edge the other way: the same place on the footpath is the other side of the line (it eases back
  // to their own side), and the bends either end are new
  _reversed(p) {
    p.latE = -(p.latE || 0); p.avE = -(p.avE || 0); p.avL = -(p.avL || 0);
    p.prevE = -1; p.nextFor = -1; p.g = null; p.kerbChk = -1; p.kerbFor = -1;
  }
  // up off the ground after a canned fall (no ragdoll was free, or the ragdoll was handed back while they lay there):
  // the GetUp clip, quickened as the fighters' (src/combat.js GETUP), with its own step forward as they rise
  _getUp(p) {
    p.down = 0; p.v = 0; p.upAge = 0; p.upDone = 0;
    const r = p.h?.glb && !p.h.rag ? p.h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }) : null;
    p.upT = r?.played ? r.dur : 0;
    if (!(p.upT > 0)) this._upNow(p);
  }
  _gettingUp(p, dt, px, pz) {
    p.upT -= dt; p.upAge += dt;
    const ct = GETUP.clipT(p.upAge), I = moveInfo('GetUp')?.root;
    if (I) {                                                  // (the clip stands up ahead of where the hips lay)
      const u = Math.min(1, Math.max(0, (ct - I.t0) / (I.t1 - I.t0))), dist = (I.fwd || 0) * smooth(u), step = dist - p.upDone;
      const nx = p.x + Math.sin(p.heading) * step, nz = p.z + Math.cos(p.heading) * step;
      if (step > 0 && this._standOk(nx, nz)) { p.x = nx; p.z = nz; }
      p.upDone = dist;
    }
    const far = Math.abs(p.x - px) > this.o.hideDist || Math.abs(p.z - pz) > this.o.hideDist;
    p.h.root.visible = !far;
    p.h.setPos(p.x, this.W.groundY(p.x, p.z), p.z, p.heading);
    p.h.update(dt, 0, ct < 1.2 ? 'down' : 'walk');            // (on the ground until 1.2 s of the clip, then on their feet)
    p.lx = p.x; p.lz = p.z; p.gs = 0;
    if (p.upT <= 0) this._upNow(p);
  }
  _upNow(p) {
    p.upT = 0; p.scared = 6; p.v = 0; p.gs = 0;
    if (p.nav && p.nav.state === 'moving') p.nav.needReplan = true;
    p.rejoin = true;                                           // (walked back onto their line from where they got up)
  }
  // back on their feet wherever they landed: pick the nearest footway node and walk back onto the network, limping
  // after a hard hit (no flee), otherwise running off. A route they were on is planned again from there. In the water
  // (thrown off a bridge, into a pond): out of it first.
  _rehome(p, limp) {
    p.h?.resync?.();                                          // (the ragdoll posed the bones: the mixer takes them back)
    p.limp = limp || 0;
    p.scared = limp > 0 ? 0 : 6;
    p.v = 0;
    if (p.mode === 'sit') { p.mode = 'roam'; p.sit = null; }
    if (p.nav && p.nav.state === 'moving') p.nav.needReplan = true;
    if (this._wetCore(p.x, p.z)) { this._startWade(p); return; }
    this._snapToGraph(p);
  }
  _nearestNode(x, z, r = 2) {
    const net = this.net, SG = net.SG, gx = Math.floor(x / SG), gz = Math.floor(z / SG);
    let best = -1, bd = 1e18;
    for (let rr = 1; rr <= r && best < 0; rr++)
      for (let i = gx - rr; i <= gx + rr; i++) for (let j = gz - rr; j <= gz + rr; j++) {
        const cell = net.grid.get(i + ',' + j); if (!cell) continue;
        for (const k of cell) { const N = net.nodes[k], d = (N.x - x) ** 2 + (N.z - z) ** 2; if (d < bd) { bd = d; best = k; } }
      }
    return best;
  }
  // onto the nearest edge of the graph (one they can walk to without wading: a straight line clear of water), easing
  // back onto its line (p.rejoin)
  _snapToGraph(p) {
    const net = this.net, SG = net.SG, gx = Math.floor(p.x / SG), gz = Math.floor(p.z / SG), cands = [];
    for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) {
      const cell = net.grid.get(i + ',' + j); if (!cell) continue;
      for (const k of cell) { const N = net.nodes[k]; if (N.adj.length) cands.push([(N.x - p.x) ** 2 + (N.z - p.z) ** 2, k]); }
    }
    let best = -1;
    if (cands.length) {
      cands.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < Math.min(8, cands.length) && best < 0; i++) { const N = net.nodes[cands[i][1]]; if (this._dryLine(p.x, p.z, N.x, N.z)) best = cands[i][1]; }
      if (best < 0) best = cands[0][1];
    } else best = this._nearestNode(p.x, p.z);
    if (best >= 0 && net.nodes[best].adj.length) {
      const N = net.nodes[best], adj = N.adj.filter(ei => !this.indoor[ei] && !net.edges[ei].cross), ei = (adj.length ? adj : N.adj)[0], e = net.edges[ei];
      p.edge = ei; p.from = best; p.to = e.a === best ? e.b : e.a; p.t = 0; p.waiting = false; p.waitT = 0; p.rejoin = true;
      p.prevE = -1; p.nextFor = -1; p.g = null;
      return true;
    }
    return false;
  }
  // ------------------------------------------------------------------ where people are put (the first crowd, relocations)
  // Every walkable edge, in the 50 m spawn grid, weighted by its length x how busy its ground is (_spawnW). A spot is
  // drawn in the ring round the player, its cell kept in proportion to the cell's weight and an edge in it picked
  // by weight: the crowd spreads along the footpaths in proportion to how much footpath there is (and how busy that kind
  // of place is), instead of a cell's share of people all landing on whichever single path crosses that cell.
  _spawnIndex() {
    if (this._sidx) return this._sidx;
    const net = this.net, N = net.nodes, E = net.edges, SG = net.SG, cells = new Map(), ok = new Uint8Array(N.length);
    for (const k of net.spawn) ok[k] = 1;
    let max = 0;
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (e.dead || e.cross || this.indoor[i] || !ok[e.a] || !ok[e.b]) continue;
      const A = N[e.a], B = N[e.b], mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2, key = Math.floor(mx / SG) + ',' + Math.floor(mz / SG);
      let c = cells.get(key);
      if (!c) cells.set(key, c = { e: [], cum: [], tot: 0 });
      c.tot += (e.len || 1) * this._spawnW(mx, mz); c.e.push(i); c.cum.push(c.tot);
      if (c.tot > max) max = c.tot;
    }
    return (this._sidx = { cells, max });
  }
  /** people per metre of mapped line by ground (for _spawnIndex): the Mall and the plazas are mapped as a line down a
   *  space 10-20 m wide (people spread across it: WIDE), so a metre of their line stands for a lot more pavement */
  _spawnW(x, z) {
    const c = this.W.surfaceAt(x, z);
    return c === 12 ? 3 : c === 4 ? 1.5 : c === 3 || c === 7 ? 0.35 : c === 11 ? 0.25 : 0.15;
  }
  /** a spot on the footpaths minD..maxD from (x, z); closer than visMin only out of the player's sight (behind the
   *  camera - view: a unit vector - or a building). -> { ei, from, t } | null */
  _spotNear(x, z, minD, maxD, visMin = 0, view = null, R = this.rng) {
    const S = this._spawnIndex(), N = this.net.nodes, E = this.net.edges, SG = this.net.SG;
    if (!S.max) return null;
    for (let t = 0; t < 200; t++) {
      // (uniform over the area of the ring. Uniform in the distance - "denser near the player, where the crowd is seen" -
      // put a third of the first crowd within 50 m of the spawn and King George Square was wall to wall, map fault f0003)
      const ang = R() * Math.PI * 2, r = Math.sqrt(minD * minD + R() * (maxD * maxD - minD * minD));
      const c = S.cells.get(Math.floor((x + Math.cos(ang) * r) / SG) + ',' + Math.floor((z + Math.sin(ang) * r) / SG));
      if (!c || R() * S.max > c.tot) continue;              // (cells in proportion to the footpath in them)
      const u = R() * c.tot;
      let lo = 0, hi = c.e.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (c.cum[m] < u) lo = m + 1; else hi = m; }
      const ei = c.e[lo], e = E[ei];
      if (e.dead || this.indoor[ei]) continue;
      const fwd = R() < 0.5, from = fwd ? e.a : e.b, A = N[from], B = N[fwd ? e.b : e.a], tt = R();
      const px = A.x + (B.x - A.x) * tt, pz = A.z + (B.z - A.z) * tt, d = Math.hypot(px - x, pz - z);
      if (d < minD * 0.8 || d > maxD * 1.2) continue;
      if (t < 160 && this._crowded(px, pz)) continue;        // (a full patch of footpath: somewhere else)
      const behind = view && ((px - x) * view.x + (pz - z) * view.z) < 0.3 * d;
      if (visMin && d < visMin && !behind && !(this.RN.occluded && this.RN.occluded(x, z, px, pz))) continue;
      this._occAdd(px, pz);
      return { ei, from, t: tt };
    }
    return null;
  }
  /** a random spot on the footpaths minD..maxD m from (x, z) (somewhere to stroll to: src/npc/activities.js) -> {x, z} | null */
  randomSpot(x, z, minD, maxD) {
    const s = this._spotNear(x, z, minD, maxD, 0, null, this.rng2);
    if (!s) return null;
    const e = this.net.edges[s.ei], A = this.net.nodes[s.from], B = this.net.nodes[e.a === s.from ? e.b : e.a];
    return { x: A.x + (B.x - A.x) * s.t, z: A.z + (B.z - A.z) * s.t };
  }
  _nodeNear(x, z, minD, maxD, visMin = 0, view = null) {
    const net = this.net, R = this.rng, SG = net.SG;
    for (let t = 0; t < 40; t++) {
      const ang = R() * Math.PI * 2, r = minD + R() * (maxD - minD);
      const gx = Math.floor((x + Math.cos(ang) * r) / SG), gz = Math.floor((z + Math.sin(ang) * r) / SG);
      const cell = net.grid.get(gx + ',' + gz);
      if (!cell) continue;
      const k = cell[Math.floor(R() * cell.length)], N = net.nodes[k];
      const d = Math.hypot(N.x - x, N.z - z);
      if (d < minD * 0.8 || d > maxD * 1.2) continue;
      // closer than visMin only where the player can't see it pop in: behind the camera (view = forward unit vector
      // in x/z, optional) or behind a building
      const behind = view && ((N.x - x) * view.x + (N.z - z) * view.z) < 0.3 * d;
      if (visMin && d < visMin && !behind && !(this.RN.occluded && this.RN.occluded(x, z, N.x, N.z))) continue;
      if (t < 30 && R() > this._busy(N.x, N.z) * this._pull) continue;     // crowds where Brisbane has them: the Mall, plazas, CBD footpaths
      return k;
    }
    return -1;
  }
  /** Relative foot traffic at (x,z) by surface: Queen St Mall 1, plazas / King George Square .9, footpaths and
   *  bridges .6, shared paths .45, parks and the rest .3 (rejection weight for spawns and relocations). */
  _busy(x, z) {
    const c = this.W.surfaceAt(x, z);
    // Queen St Mall carries the city's foot traffic: 20-40 people in every Street View frame of it (02_queen_mall_*,
    // 05_albert_mall_047), against a handful on a CBD footpath. At 1 : 0.6 the Mall showed 3.
    return c === 12 ? 1 : c === 4 ? 0.7 : c === 3 || c === 7 ? 0.35 : c === 11 ? 0.25 : 0.15;
  }
  // ------------------------------------------------------------------ how full a patch of footpath is (CROWD)
  // Everyone on their feet counted per CROWD.cell m square (refreshed every CROWD.every s, and as people are put down).
  // A square holding its cap (by the ground at that spot: the Mall, a plaza, footpath) takes no more new people or
  // strolls, and the extra people in it who are out of sight are moved on to quieter footpaths (_thin).
  _occKey(x, z) { return Math.floor(x / CROWD.cell) * 100003 + Math.floor(z / CROWD.cell); }
  _occAdd(x, z) { const o = this._occ || (this._occ = new Map()), k = this._occKey(x, z); o.set(k, (o.get(k) || 0) + 1); }
  _occRefresh() {
    const o = this._occ || (this._occ = new Map());
    o.clear();
    for (const p of this.list) if (!(p.down > 0)) this._occAdd(p.x, p.z);
  }
  _cap(x, z) { const c = this.W.surfaceAt(x, z); return c === 12 ? CROWD.capMall : c === 4 ? CROWD.capPlaza : CROWD.cap; }
  _crowded(x, z) { return (this._occ?.get(this._occKey(x, z)) || 0) >= this._cap(x, z); }
  // the people over a square's cap who can go without anyone seeing it: moved on to a quieter footpath 30-135 m off
  _thin(px, pz, view) {
    const o = this._occ; if (!o) return;
    const by = this._thinBy || (this._thinBy = new Map());
    by.clear();
    for (const p of this.list) {
      if (p.npcIdentity?.persistent || p.ctrl || p.down > 0 || p.upT > 0 || p.wade || p.talk || p.mode === 'sit' || p.h?.rag) continue;
      const k = this._occKey(p.x, p.z), n = o.get(k) || 0;
      if (n <= this._cap(p.x, p.z)) continue;
      const d = Math.hypot(p.x - px, p.z - pz);
      if (d < CROWD.keepNear || (p.h?.onScreen !== false && d < this.o.visMin)) continue;   // (seen: they stay)
      let L = by.get(k); if (!L) by.set(k, L = []);
      L.push(p);
    }
    let moved = 0;
    for (const [k, L] of by) {
      let over = (o.get(k) || 0) - this._cap(L[0].x, L[0].z);
      for (const p of L) {
        if (over <= 0 || moved >= CROWD.perStep) break;
        const spot = this._spotNear(px, pz, this.o.spawnMin, this.o.spawnMax, this.o.visMin, view);
        if (!spot) return;
        o.set(k, (o.get(k) || 0) - 1);
        this._relocate(p, spot);
        this.stats.thinned = (this.stats.thinned || 0) + 1;
        over--; moved++;
      }
    }
  }
  /** p (out of sight) becomes someone new on a footpath elsewhere (spot: _spotNear) */
  _relocate(p, spot) {
    // whatever the old person was doing ends under their own identity (src/npc/activities.js: seats released)
    try { this.onRecycle?.(p); } catch (err) { console.warn('peds onRecycle', err); }
    p.nav = null; p.navPause = null; p.sit = null; p.mode = 'roam'; p.holdFace = null; p.upT = 0; p.talk = null; if (p.h) p.h.legFix = 0;
    this._placeOn(p, spot.ei, spot.from, spot.t); this.stats.relocated++;
    // out of sight, somewhere new: a different person (clothes for this place and hour, e.g. swimmers near Streets
    // Beach, school uniforms after 3 pm). Re-dressing reuses the rig: no allocation beyond the look object.
    if (!p.h.rag && p.h.dress && this.o.redress !== false) p.h.dress(this._look(this.net.nodes[spot.from]));
    recycleIdentity(p);
  }
  _place(p, k) {
    const net = this.net, N = net.nodes[k], R = this.rng;
    const adj = N.adj.filter(ei => !net.edges[ei].cross && !this.indoor[ei]);
    const ei = (adj.length ? adj : N.adj)[Math.floor(R() * (adj.length || N.adj.length))];
    this._placeOn(p, ei, k, R());
  }
  /** on edge ei, walking it away from node `from`, t of the way along */
  _placeOn(p, ei, from, t) {
    const e = this.net.edges[ei];
    p.edge = ei; p.from = from; p.to = e.a === from ? e.b : e.a; p.t = t; p.waiting = false; p.waitT = 0;
    // walking along already, at their own place on the footpath
    p.prevE = -1; p.nextFor = -1; p.g = null; p.v = p.speed; p.wade = null; p.coast = 0; p.rejoin = false; p.avE = 0; p.avL = 0;
    if (p.h) p.h.lookYaw = 0;
    this._pos(p, 0);
  }
  /** Add one pedestrian (at footway node index `node`, or somewhere near the start centre). opts.look: their clothes. */
  spawn(node, opts = {}) {
    const net = this.net;
    const spot = typeof node === 'number' ? null : this._spotNear(this.center.x, this.center.z, 0, this.o.initRadius);
    let k = typeof node === 'number' ? node : spot ? spot.from : this._nodeNear(this.center.x, this.center.z, 0, this.o.initRadius);
    if (k < 0) k = net.spawn[Math.floor(this.rng() * net.spawn.length)];
    // (o.crowd: they start drawn by the GPU crowd - src/crowd - with no rig until they come near you)
    const h = opts.h || new Human(opts.look || this._look(net.nodes[k]), undefined, false, this.o.crowd ? { crowd: true } : null);   // (opts.h: a pooled body, online - takeShared)
    if (!h.gaitRun) h.gaitRun = PED_RUN;
    const R = this.rng;
    const p = { h, x: 0, z: 0, heading: 0, down: 0, scared: 0, speed: 1.1 + R() * 0.5, lat: 0.25 + R() * 0.9, latE: 0, back: 0.3 + R() * 1.2, jit: (R() - 0.5) * 2.4,
      edge: -1, from: k, to: k, t: 0, waiting: false, waitT: 0, crossWay: 0, mode: 'roam', nav: null, sit: null, holdFace: null,
      seq: ++this._seq, avL: 0, avE: 0, yieldK: 1, yieldT: 0, noCross: null, noCrossT: 0, gapOk: false, gapT: 0,
      v: 0, prevE: -1, nextE: -1, nextFor: -1, nextTo: -1, g: null, gs: 0, glT: this.rng2() * 3, wade: null, coast: 0, holdH: null, kerbChk: -1,
      kerbFor: -1, kerbFrom: -1, kerbS: Infinity, lx: 0, lz: 0, legCarry: 0, pA: null, pA0: null, rejoin: false, limp: 0, navPause: null, briskT: 0, brisk: 0,
      upT: 0, upAge: 0, upDone: 0, spread: this.rng2(), folV: Infinity, avSide: -1, avSideT: 0, blockT: 0, _ak: 0, _rest: false, restDt: 0 };
    ensureIdentity(p, 'ped');
    if (spot) this._placeOn(p, spot.ei, spot.from, spot.t); else this._place(p, k);
    this.scene.add(h.root);
    this.list.push(p);
    return p;
  }
  /** A Brisbane look for someone at footway node N (src/clothes.js): Streets Beach swimmers at South Bank, school kids
   *  after 3 pm, office workers in the CBD by day... opts.gameHour() = game time in hours (main.js). */
  _look(N) {
    const hour = this.o.gameHour ? this.o.gameHour() : 12.5;
    return randomLook(N ? crowdCtx(N.x, N.z, hour) : { hour, mix: true });
  }
  _crossKey(ei) { const e = this.net.edges[ei]; return e && e.cross ? (e.cross.way ?? `e${ei}`) : null; }
  /** the edge they take at the end of this one (a route's next edge; walking about: chosen once per edge, ahead of
   *  time, so the bend into it can be rounded) */
  _choose(p) {
    const net = this.net;
    // a planned route: its next edge (it leaves the node they're at; anything else means they were knocked off it)
    const nav = p.nav;
    if (nav && nav.state === 'moving' && !nav.leg) {
      const ei = nav.path[nav.k], e = net.edges[ei];
      if (e && (e.a === p.to || e.b === p.to)) { nav.k++; return ei; }
      nav.needReplan = true;
      return -1;
    }
    const ei = this._next(p), e = net.edges[ei];
    p.nextFor = -1;
    if (e && !e.dead && !this.indoor[ei] && (e.a === p.to || e.b === p.to)) {
      const avoidKey = p.noCrossT > this.clock ? p.noCross : null;
      if (!(avoidKey !== null && e.cross && this._crossKey(ei) === avoidKey && net.nodes[p.to].adj.length > 1)) return ei;
    }
    return this._chooseRoam(p);
  }
  /** what's next at the end of this edge, known ahead (-1: nothing, or not known) */
  _next(p) {
    const nav = p.nav;
    if (nav && nav.state === 'moving') {
      if (nav.leg) return -1;
      const ei = nav.path[nav.k];
      if (ei === undefined) return -1;
      const e = this.net.edges[ei];
      return e && (e.a === p.to || e.b === p.to) ? ei : -1;
    }
    if (p.mode !== 'roam' || p.edge < 0) return -1;
    if (p.nextFor !== p.edge || p.nextTo !== p.to) { p.nextE = this._chooseRoam(p); p.nextFor = p.edge; p.nextTo = p.to; }
    return p.nextE;
  }
  _chooseRoam(p) {
    const net = this.net, N = net.nodes[p.to], prev = net.edges[p.edge], R = this.rng;
    const A = net.nodes[p.from];
    const ux = N.x - A.x, uz = N.z - A.z, ul = Math.hypot(ux, uz) || 1;
    let tot = 0;
    const w = this._w || (this._w = new Float64Array(32));
    const n = Math.min(32, N.adj.length);
    const avoidKey = p.noCrossT > this.clock ? p.noCross : null;
    for (let i = 0; i < n; i++) {
      const e = net.edges[N.adj[i]];
      if ((N.adj[i] === p.edge || this.indoor[N.adj[i]]) && n > 1) { w[i] = 0; continue; }
      if (avoidKey !== null && e.cross && this._crossKey(N.adj[i]) === avoidKey && n > 1) { w[i] = 0; continue; }   // the crossing they gave up on
      const o = net.nodes[e.a === p.to ? e.b : e.a];
      const vx = o.x - N.x, vz = o.z - N.z, vl = Math.hypot(vx, vz) || 1;
      const dot = (ux * vx + uz * vz) / (ul * vl);
      let wt = 0.4 + 2 * Math.max(0, dot);
      if (e.cross && !(prev && prev.cross && prev.cross.way === e.cross.way)) wt *= 0.7;
      w[i] = wt; tot += wt;
    }
    if (tot <= 0) {
      // (on a footway kept off since they stepped onto it - keepOff: the tracks - with nothing else on from here: on along
      //  it and off the other side, not back and forth on the line)
      if (p.edge >= 0 && (this.indoor[p.edge] & 2)) for (let i = 0; i < n; i++) if (N.adj[i] !== p.edge) return N.adj[i];
      return p.edge >= 0 && !this.indoor[p.edge] ? p.edge : N.adj[0];   // (nothing walkable on: back the way they came)
    }
    let r = R() * tot;
    for (let i = 0; i < n; i++) { r -= w[i]; if (r <= 0 && w[i] > 0) return N.adj[i]; }
    return N.adj[0];
  }
  /** vehicles that matter at street level for a crossing gap: the traffic and the player's own */
  _vehicles() {
    const out = this._veh || (this._veh = []);
    out.length = 0;
    if (this.traffic?.cars) for (const c of this.traffic.cars) out.push(c);
    const pc = this.o.playerCar?.();
    if (pc) {
      const v = this._pcar || (this._pcar = {});
      v.x = pc.x ?? pc.mesh?.position.x; v.z = pc.z ?? pc.mesh?.position.z; v.y = pc.y; v.v = pc.v || 0;
      const hd = pc.heading ?? pc.mesh?.rotation.y ?? 0;
      v.dx = Math.sin(hd); v.dz = Math.cos(hd); v.len = pc.len || 4.6; v.wid = pc.wid || 1.9; v.elevated = !!pc.elevated;
      out.push(v);
    }
    return out;
  }
  /** a safe gap to walk crossing edge e (from p.from to p.to) at the pace they'd cross at */
  _gap(p, e) { return this._gapAB(p, p.from, p.to, e); }
  _gapAB(p, a, b, e) {
    const A = this.net.nodes[a], B = this.net.nodes[b];
    const sp = p.speed * (p.scared > 0 ? 1.8 : 1);
    return safeGap(A.x, A.z, B.x, B.z, sp, this.W.groundY(A.x, A.z), this._vehicles(), !!e?.cross?.sig);
  }
  /** kept for older callers: the crossing ahead of p is clear right now */
  _clearToCross(p, e) { return this._gap(p, e || this.net.edges[p.edge]); }
  // they gave up waiting at this crossing: another way. On a route: plan again without it, from this kerb. Otherwise:
  // another footpath from here, and that crossing is off their list for a minute.
  _seekAlternative(p, e) {
    const net = this.net, key = this._crossKey(p.edge), K = p.from;
    this.stats.gaveUp++;
    p.waiting = false; p.waitT = 0;
    if (p.nav && p.nav.state === 'moving') {
      p.nav.avoid.add(key);
      if (!this._replan(p, 'crossing_blocked', K)) return;
      return;
    }
    p.noCross = key; p.noCrossT = this.clock + 60;
    const N = net.nodes[K];
    const opts = N.adj.filter(ei => ei !== p.edge && !this.indoor[ei] && this._crossKey(ei) !== key);
    const ei = opts.find(i => !net.edges[i].cross) ?? opts[0];
    if (ei === undefined) {                 // a dead end with only that crossing: wait at the kerb a while longer
      p.waiting = true; p.waitT = 0;
      return;
    }
    const ne = net.edges[ei];
    p.edge = ei; p.from = K; p.to = ne.a === K ? ne.b : ne.a; p.t = 0;
    p.prevE = -1; p.nextFor = -1; p.g = null;
    if (ne.cross) { p.waiting = true; p.waitT = 0; p.gapT = 0; }
  }

  // ------------------------------------------------------------------ where on the footpath
  _wall(x, z) { return !!this.col?.pointBlocked && this.col.pointBlocked(x, this.W.groundY(x, z) + 1.0, z); }
  _wet(x, z) {
    if (this._wetFn) return this._wetFn(x, z);
    const c = this.W.surfaceAt(x, z); return c === 1 || c === 10;
  }
  /** in the water, not just grazing its edge (as src/osm/roadnet.js coreWet: the graph is pruned by the same test) */
  _wetCore(x, z) { return this._wet(x, z) && this._wet(x + 0.15, z) && this._wet(x - 0.15, z) && this._wet(x, z + 0.15) && this._wet(x, z - 0.15); }
  /** a footpath spot: walkable, off the carriageway, out of the water and the walls (and off ground kept off: keepOff) */
  _footOk(x, z) {
    const c = this.W.surfaceAt(x, z);
    return c !== 0 && c !== 1 && c !== 6 && c !== 2 && c !== 8 && !this._wet(x, z) && !this._wall(x, z) && !(this._off && this._off.at(x, z));
  }
  /** somewhere they may stand (a kerb, the road too): walkable, dry, clear of walls */
  _standOk(x, z) {
    const c = this.W.surfaceAt(x, z);
    return c !== 0 && c !== 1 && c !== 6 && !this._wet(x, z) && !this._wall(x, z);
  }
  _dryLine(ax, az, bx, bz) {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.2));
    for (let i = 0; i <= n; i++) if (this._wetCore(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) return false;
    return true;
  }
  /** a step of st m from where p is along (ux, uz) - or, if that would be into the water, the nearest turn of it round
   *  the water's edge (a person walking back to their path goes round a pond, not through it); none: they wait */
  _stepDry(p, ux, uz, st, out) {
    out.x = p.x + ux * st; out.z = p.z + uz * st;
    if (!this._wet(out.x, out.z) || this._wet(p.x, p.z)) return out;
    for (const a of [0.5, -0.5, 1.0, -1.0, 1.5, -1.5]) {
      const c = Math.cos(a), s = Math.sin(a), rx = ux * c - uz * s, rz = ux * s + uz * c;
      const tx = p.x + rx * st, tz = p.z + rz * st;
      if (!this._wet(tx, tz)) { out.x = tx; out.z = tz; return out; }
    }
    out.x = p.x; out.z = p.z;
    return out;
  }
  /** an edge that turned out to run through water after all (someone walking it ended up in it): out of the graph */
  _dropEdge(ei) {
    const net = this.net, e = net.edges[ei];
    if (!e || e.dead || e.cross) return;
    e.dead = true;
    for (const k of [e.a, e.b]) { const adj = net.nodes[k].adj, i = adj.indexOf(ei); if (i >= 0) adj.splice(i, 1); }
    this.stats.wetLearned = (this.stats.wetLearned || 0) + 1;
  }
  /** room either side of edge ei's line, per CLEAR.chunk m (in its a -> b direction): [left0, right0, left1, ...] */
  _clearance(ei) {
    let c = this.clr[ei];
    if (c) return c;
    const net = this.net, e = net.edges[ei], A = net.nodes[e.a], B = net.nodes[e.b], len = e.len || 1;
    const n = Math.max(1, Math.ceil(len / CLEAR.chunk)), ux = (B.x - A.x) / len, uz = (B.z - A.z) / len, lx = uz, lz = -ux;
    // (out to WIDE.maxFoot on any footway - King George Square, the forecourts and the wide CBD footpaths are mapped as
    // plain footway (code 3), and with the room capped at CLEAR.max there everyone walked the one line, map fault f0003 -
    // and WIDE.max on the Mall and the plazas. Fine steps near the line, coarse ones further out)
    const sc = this.W.surfaceAt((A.x + B.x) / 2, (A.z + B.z) / 2), wide = sc === 12 || sc === 4;
    const MAX = wide ? WIDE.max : WIDE.maxFoot;
    c = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) {
      const s0 = k * len / n, s1 = (k + 1) * len / n, m = Math.max(1, Math.ceil(s1 - s0));
      for (let side = 0; side < 2; side++) {
        const sg = side ? -1 : 1;
        let best = MAX;
        for (let j = 0; j <= m && best > 0; j++) {
          // (every metre out to CLEAR.max; past it - open ground - at the chunk's middle only)
          const s = s0 + (s1 - s0) * j / m, cx = A.x + ux * s, cz = A.z + uz * s, coarse = j === (m >> 1);
          const lim = coarse ? best : Math.min(best, CLEAR.max);
          let o = CLEAR.step, last = 0, hit = false;
          while (o <= lim + 1e-6) {
            if (!this._footOk(cx + lx * o * sg, cz + lz * o * sg)) { hit = true; break; }
            last = o; o += o < CLEAR.max ? CLEAR.step : WIDE.step;
          }
          if (hit || coarse) best = Math.min(best, last);
        }
        c[k * 2 + side] = Math.max(0, best);
      }
    }
    if (!this.wideE) this.wideE = new Uint8Array(net.edges.length);
    this.wideE[ei] = wide ? 1 : 0;                              // (the Mall, a plaza: lanes from WIDE.span across)
    return (this.clr[ei] = c);
  }
  // the lateral range (+ = to their left) they can walk at, here and `ahead` m on (the next edge too): [lo, hi]
  _room(p, e, s, next, out, ahead = CLEAR.ahead) {
    const E = this.net.edges, len = e.len || 1, fwd = p.from === e.a;
    out.x = Infinity; out.z = Infinity;                       // (left, right room so far)
    this._take(p.edge, e, s, fwd, out);
    const s2 = s + ahead;
    if (!(ahead > 0)) { /* here only */ }
    else if (s2 <= len) this._take(p.edge, e, s2, fwd, out);
    else if (next >= 0 && !E[next].cross) { const ne = E[next]; this._take(next, ne, Math.min(ne.len || 1, s2 - len), ne.a === p.to, out); }
    const L = out.x, R = out.z;
    out.x = Math.min(0, -(R - MOVE.margin)); out.z = Math.max(0, L - MOVE.margin);
    return out;
  }
  /** the narrowest room either side of edge ei over its length, less the margin, walking it a -> b (fwd) or back:
   *  {x: left, z: right} (a shared scratch) */
  _laneRoom(ei, fwd) {
    let r = this.laneR?.get(ei);
    if (!r) {
      const c = this._clearance(ei);
      let L = Infinity, R = Infinity;
      for (let k = 0; k < c.length; k += 2) { if (c[k] < L) L = c[k]; if (c[k + 1] < R) R = c[k + 1]; }
      (this.laneR || (this.laneR = new Map())).set(ei, r = [Math.max(0, L - MOVE.margin), Math.max(0, R - MOVE.margin)]);
    }
    const o = this._lr || (this._lr = { x: 0, z: 0 });
    o.x = fwd ? r[0] : r[1]; o.z = fwd ? r[1] : r[0];
    return o;
  }
  _take(ei, ee, sAlong, fwd, out) {
    const c = this._clearance(ei), n = c.length / 2, len = ee.len || 1;
    const k = Math.min(n - 1, Math.max(0, Math.floor((fwd ? sAlong : len - sAlong) / len * n)));
    out.x = Math.min(out.x, fwd ? c[k * 2] : c[k * 2 + 1]); out.z = Math.min(out.z, fwd ? c[k * 2 + 1] : c[k * 2]);
  }
  /** how much a bend from edge e1 into e2 at their shared node is rounded (m each side; 0: a sharp turn) */
  _corner(e1, e2, kx, kz, ux, uz, vx, vz, l1, l2) {
    const key = e1 * 1048576 + e2;
    let r = this.corners.get(key);
    if (r !== undefined) return r;
    const turn = Math.acos(Math.max(-1, Math.min(1, ux * vx + uz * vz)));
    r = 0;
    if (turn >= CORNER.min && turn <= CORNER.max) {
      r = Math.min(CORNER.r, CORNER.frac * l1, CORNER.frac * l2);
      if (r < 0.25) r = 0;
      else {                                  // the rounded line must stay on the footpath (the inside of the bend)
        const Sx = kx - ux * r, Sz = kz - uz * r, Ex = kx + vx * r, Ez = kz + vz * r;
        for (const u of [0.25, 0.5, 0.75]) {
          const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
          if (!this._footOk(a * Sx + b * kx + c * Ex, a * Sz + b * kz + c * Ez)) { r = 0; break; }
        }
      }
    }
    this.corners.set(key, r);
    return r;
  }
  // the geometry of the edge they're on: direction, the mitred offsets at both ends, the bends either end
  _geom(p, next) {
    let g = p.g;
    if (g && g.edge === p.edge && g.from === p.from && g.prev === p.prevE && g.next === next) return g;
    g = p.g || (p.g = {});
    const net = this.net, N = net.nodes, E = net.edges, e = E[p.edge], A = N[p.from], B = N[p.to];
    const len = e.len || 1, ux = (B.x - A.x) / len, uz = (B.z - A.z) / len;
    g.edge = p.edge; g.from = p.from; g.prev = p.prevE; g.next = next; g.len = len; g.ux = ux; g.uz = uz;
    g.ax = uz; g.az = -ux; g.bx = uz; g.bz = -ux; g.rA = 0; g.rB = 0;
    const pe = p.prevE >= 0 && p.prevE !== p.edge ? E[p.prevE] : null;
    if (pe && (pe.a === p.from || pe.b === p.from)) {             // the bend they came round at A
      const P0 = N[pe.a === p.from ? pe.b : pe.a], pl = pe.len || 1, vx = (A.x - P0.x) / pl, vz = (A.z - P0.z) / pl;
      if (miter(vx, vz, ux, uz, _M)) { g.ax = _M.x; g.az = _M.z; }
      g.p0x = P0.x; g.p0z = P0.z; g.pl = pl; g.pnx = p.pA ? p.pA.x : vz; g.pnz = p.pA ? p.pA.z : -vx;
      if (!e.cross && !pe.cross) g.rA = this._corner(p.prevE, p.edge, A.x, A.z, vx, vz, ux, uz, pl, len);
    }
    const ne = next >= 0 && next !== p.edge ? E[next] : null;
    if (ne && (ne.a === p.to || ne.b === p.to)) {                 // ...and the one ahead at B
      const C = N[ne.a === p.to ? ne.b : ne.a], nl = ne.len || 1, wx = (C.x - B.x) / nl, wz = (C.z - B.z) / nl;
      if (miter(ux, uz, wx, wz, _M)) { g.bx = _M.x; g.bz = _M.z; }
      g.cx = C.x; g.cz = C.z; g.nl = nl; g.nnx = wz; g.nnz = -wx;
      if (!e.cross && !ne.cross) g.rB = this._corner(p.edge, next, B.x, B.z, ux, uz, wx, wz, len, nl);
    }
    return g;
  }
  // where they are at s m along their edge, L m to the left of its line (mitred at the ends, rounded through bends)
  _at(p, g, s, L, out) {
    const N = this.net.nodes, A = N[p.from], B = N[p.to], len = g.len;
    const PAx = A.x + g.ax * L, PAz = A.z + g.az * L, PBx = B.x + g.bx * L, PBz = B.z + g.bz * L;
    let Sx, Sz, Cx, Cz, Ex, Ez, u;
    if (g.rB > 0 && s > len - g.rB) {
      const r = g.rB, f = 1 - r / len, h = r / g.nl, PCx = g.cx + g.nnx * L, PCz = g.cz + g.nnz * L;
      Sx = PAx + (PBx - PAx) * f; Sz = PAz + (PBz - PAz) * f; Cx = PBx; Cz = PBz;
      Ex = PBx + (PCx - PBx) * h; Ez = PBz + (PCz - PBz) * h;
      u = (s - (len - r)) / (2 * r);
    } else if (g.rA > 0 && s < g.rA) {
      const r = g.rA, h = 1 - r / g.pl, P0x = g.p0x + g.pnx * L, P0z = g.p0z + g.pnz * L, f = r / len;
      Sx = P0x + (PAx - P0x) * h; Sz = P0z + (PAz - P0z) * h; Cx = PAx; Cz = PAz;
      Ex = PAx + (PBx - PAx) * f; Ez = PAz + (PBz - PAz) * f;
      u = 0.5 + s / (2 * r);
    } else {
      const k = s / len;
      out.x = PAx + (PBx - PAx) * k; out.z = PAz + (PBz - PAz) * k;
      return out;
    }
    const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
    out.x = a * Sx + b * Cx + c * Ex; out.z = a * Sz + b * Cz + c * Ez;
    return out;
  }
  // out of view: on their edge's line at their own keep-left offset (never in the water), facing along it
  _posFar(p) {
    const N = this.net.nodes, e = this.net.edges[p.edge], A = N[p.from], B = N[p.to], len = e.len || 1;
    const ux = (B.x - A.x) / len, uz = (B.z - A.z) / len, t = Math.min(1, Math.max(0, p.t));
    p.latE = e.cross ? p.lat * 0.4 : p.lat; p.avE = 0; p.rejoin = false;
    let x = A.x + (B.x - A.x) * t + uz * p.latE, z = A.z + (B.z - A.z) * t - ux * p.latE;
    if (!e.cross) {                                           // (never the water, a building or out on the road)
      const c = this.W.surfaceAt(x, z);
      if (c === 0 || c === 2 || c === 6 || c === 8 || this._wet(x, z)) { p.latE = 0; x = A.x + (B.x - A.x) * t; z = A.z + (B.z - A.z) * t; }
    }
    p.x = x; p.z = z;
  }
  _pos(p, dt) {
    const e = this.net.edges[p.edge];
    const next = dt > 0 ? this._next(p) : -1, g = this._geom(p, next);   // (placed: the way on is chosen once they walk)
    const len = g.len, s = Math.min(len, Math.max(0, p.t * len));
    // keep left (Brisbane footpaths), less so on crossings; plus a step aside for someone coming the other way - inside
    // the room the footpath has here and just ahead (walls, the kerb, water), drifting across it at a walker's pace
    p.avE += ((p.avL || 0) - (p.avE || 0)) * Math.min(1, dt * AVOID.ease + (dt ? 0 : 1));
    let want = (e.cross ? p.lat * 0.4 : p.lat) + (p.avE || 0);
    let inRoom = true;
    if (!e.cross) {
      // (the Mall, a plaza: their own lane across its width - WIDE - from the room right here)
      const here = this._room(p, e, s, next, _M, 0);
      if (this.wideE?.[p.edge]) { if (here.z - here.x > WIDE.span) want = here.x + (WIDE.f0 + WIDE.f1 * p.spread) * (here.z - here.x) + (p.avE || 0); }
      else {
        // (a footway line across an open square - King George Square, a forecourt - with room both sides along the
        // whole edge: the same lanes, over the edge's narrowest room so they hold their lane along it. Beside a wall or
        // a kerb they keep left as usual)
        const lr = this._laneRoom(p.edge, p.from === e.a);
        if (lr.x > WIDE.side && lr.z > WIDE.side) want = -lr.z + (WIDE.f0 + WIDE.f1 * p.spread) * (lr.x + lr.z) + (p.avE || 0);
      }
      // never outside the room here or a little way on (further on the further they are off the line: time to drift in)
      const rm = this._room(p, e, s, next, _M, Math.max(CLEAR.ahead, Math.abs(p.latE) * 2));
      want = Math.max(rm.x, Math.min(rm.z, want)); inRoom = p.latE >= rm.x - 1e-3 && p.latE <= rm.z + 1e-3;
    }
    if (dt > 0) {                                             // (drifting across: at a walk's pace, quicker the further off)
      const dl = (want - p.latE) * Math.min(1, dt * 2), lim = (p.plAvT > 0 ? p.plAvV || PERSONAL.lat : MOVE.lat + 0.6 * Math.min(1, Math.abs(want - p.latE) / 2)) * dt;
      p.latE += Math.max(-lim, Math.min(lim, dl));
    } else p.latE = want;
    this._at(p, g, s, p.latE, _P);
    let x = _P.x, z = _P.z;
    // (the last word: never a wall, the kerb or water - a gentle step in, or across. Checked each frame by the bends at
    // the ends and while the offset is still easing into the room; along the middle the room is known, so every third)
    const check = !e.cross && (!(dt > 0) || !inRoom || s < 1.5 || s > len - 1.5 || ((this._frame + p.seq) % 3) === 0);
    if (check && !this._footOk(x, z)) {
      let L = 0, ok = false;
      for (const f of [0.75, 0.5, 0.25, 0]) { L = p.latE * f; this._at(p, g, s, L, _P); if ((ok = this._footOk(_P.x, _P.z))) break; }
      if (!ok) for (const o of [0.3, -0.3, 0.6, -0.6]) { L = o; this._at(p, g, s, L, _P); if ((ok = this._footOk(_P.x, _P.z))) break; }
      if (!ok) { L = 0; this._at(p, g, s, 0, _P); }
      p.latE = L; p.avE *= 0.5; x = _P.x; z = _P.z;
    }
    // (put off their line ahead of where they'd be on it - got up a step further on, came off the kerb diagonally - their
    // place along the path moves up to them, so they're not walked backwards to it)
    if (dt > 0 && !e.cross) {
      const ahead = (p.x - x) * g.ux + (p.z - z) * g.uz;
      if (ahead > 0.02 && p.t < 1) {
        p.t = Math.min(1, p.t + ahead / len);
        this._at(p, g, Math.min(len, p.t * len), p.latE, _P); x = _P.x; z = _P.z;
      }
    }
    // the body follows that point at their pace plus a pull toward it (MOVE.pull per second of how far off it they are):
    // on their line that's exactly the point; put off it (stood at the kerb, knocked over, turned round, a route planned
    // again) they're walked back onto it, easing in, not popped there or sped up and stopped dead
    const mx = x - p.x, mz = z - p.z, d = Math.hypot(mx, mz);
    let pulled = false;
    if (dt > 0 && d > 1e-4 && (d < 5 || p.rejoin)) {
      const cap = p.limp > 0 ? 1.0 : p.rejoin && p.scared > 0 ? 4.8 : Math.max(MOVE.catchUp, (p.v || 0) * 1.6);
      const ramp = Math.max(p.v || 0, (p.gs || 0) + 2 * (p.scared > 0 ? MOVE.accScared : MOVE.acc) * dt);   // (picking up speed, not lurching)
      const st = Math.min(d, Math.min(cap, ramp, (p.v || 0) + MOVE.pull * d) * dt);
      if (st < d) {
        const tx = x, tz = z;
        this._stepDry(p, mx / d, mz / d, st, _P); x = _P.x; z = _P.z; pulled = true;
        // (the straight line back to their place cuts a building's corner: onto the place itself when it's a short
        // step, else they hold this frame while it moves on - never through the building, f0004)
        if (!e.cross && this.W.surfaceAt(x, z) === 6 && this.W.surfaceAt(p.x, p.z) !== 6) {
          if (d < 1.2 && this.W.surfaceAt(tx, tz) !== 6) { x = tx; z = tz; } else { x = p.x; z = p.z; }
        }
      }
      if (p.rejoin && d < 0.08) p.rejoin = false;
    } else if (p.rejoin) p.rejoin = false;
    // never inside something solid (a bend rounded past a planter, walked back to the path round a post): slid out of it
    if (this.col?.resolve && !e.cross && (pulled || check) && this._wall(x, z)) {
      _R.x = x; _R.z = z; this.col.resolve(_R, 0.25, this.W.groundY(x, z)); x = _R.x; z = _R.z;
    }
    p.x = x; p.z = z;
    if (!(dt > 0)) p.heading = Math.atan2(g.ux, g.uz);
  }

  // ------------------------------------------------------------------ pace and facing
  _pace(p, target, dt) {
    const v = p.v || 0;
    if (target > v) p.v = Math.min(target, v + (p.scared > 0 ? MOVE.accScared : MOVE.acc) * dt);
    else p.v = Math.max(target, v - (p.speed === 0 ? MOVE.stop : MOVE.dec) * dt);
  }
  /** a sharp turn from the way they're facing to the way they're going slows them until they've come round */
  _turnFactor(p, dirX, dirZ) {
    const l = Math.hypot(dirX, dirZ);
    if (!(l > 1e-9)) return 1;
    const c = (Math.sin(p.heading) * dirX + Math.cos(p.heading) * dirZ) / l;
    for (let i = 0; i < SLOW_COS.length; i++) if (c < SLOW_COS[i][0]) return SLOW_COS[i][1];
    return 1;
  }
  _turn(p, want, dt) {
    if (!(dt > 0)) { p.heading = want; return; }
    if (dt !== this._turnDt) { this._turnDt = dt; this._turnK = 1 - Math.exp(-dt / TURN.tau); }
    const d = wrap(want - p.heading), rate = (p.scared > 0 || (p.v || 0) > 2.2 ? TURN.rateFast : TURN.rate) * dt;
    const step = d * this._turnK;
    p.heading = wrap(p.heading + Math.max(-rate, Math.min(rate, step)));
  }
  /** the frame's end for someone on their feet: face (face: a heading to turn to; null: where they moved), stride paced
   *  by how far the body really went (backwards for a step back), glances when they stand (kind 1 about, 2 the kerb) */
  _finish(p, dt, far, ox, oz, face = null, kind = 0, y = null) {
    if (far) {                                             // (out of view: no easing, no stride - just where and which way)
      if (face !== null) p.heading = face; else if (Math.abs(p.x - ox) + Math.abs(p.z - oz) > 1e-4) p.heading = Math.atan2(p.x - ox, p.z - oz);
      p.gs = 0; p.lx = p.x; p.lz = p.z;
      if (p.h) p.h.setPos(p.x, y ?? this.W.groundY(p.x, p.z), p.z, p.heading);
      return;
    }
    const mx = p.x - ox, mz = p.z - oz, m = Math.hypot(mx, mz);
    let gs = dt > 0 ? m / dt : 0;
    if (gs > 9) gs = 0;                                    // (a jump - recycled, snapped - is not a stride)
    this._turn(p, face ?? (m > 2e-4 ? Math.atan2(mx, mz) : p.heading), dt);
    let anim = gs;
    if (gs > 0.05 && mx * Math.sin(p.heading) + mz * Math.cos(p.heading) < -0.35 * m) anim = -gs;
    p.gs = gs; p.lx = p.x; p.lz = p.z;
    if (p.h) {
      this._glance(p, dt, gs < 0.25 ? kind : 0);
      p.h.setPos(p.x, y ?? this.W.groundY(p.x, p.z), p.z, p.heading);
      if (!far) p.h.update(dt, anim, 'walk');
    }
  }
  _glance(p, dt, kind) {
    const h = p.h;
    if (p.talk) {                                          // talking (talkHold): eyes on who they're talking to, the body after
      const f = p.talk.face;
      h.lookYaw = f && Number.isFinite(f.x) ? wrap(Math.atan2(f.x - p.x, f.z - p.z) - p.heading) + (p.talk.aside || 0) : 0;
      return;
    }
    if (p.noticeT > 0) {                                   // something caught their eye (src/talk.js: you walking up, a racket)
      p.noticeT -= dt;
      const f = p.noticeAt, y = f ? wrap(Math.atan2(f.x - p.x, f.z - p.z) - p.heading) : 0;
      h.lookYaw = p.noticeT > 0 && Math.abs(y) < 1.7 ? y : 0;
      return;
    }
    if (!kind || p.speed === 0) { if (h.lookYaw) h.lookYaw = 0; return; }   // (walking; held for a chat: their eyes are on you)
    if ((p.glT -= dt) > 0) return;
    const R = this.rng2;
    if (kind === 2) {                                      // at the kerb: one way along the road, then the other
      const side = h.lookYaw > 0 ? -1 : 1;
      h.lookYaw = R() < 0.2 ? 0 : side * (GLANCE.kerb[0] + R() * (GLANCE.kerb[1] - GLANCE.kerb[0]));
      p.glT = 0.9 + R() * 1.8;
    } else {
      h.lookYaw = R() < 0.45 ? 0 : (R() < 0.5 ? -1 : 1) * (GLANCE.stand[0] + R() * (GLANCE.stand[1] - GLANCE.stand[0]));
      p.glT = GLANCE.every[0] + R() * (GLANCE.every[1] - GLANCE.every[0]);
    }
  }

  // ------------------------------------------------------------------ in the water
  // the nearest dry ground they can stand on (a footpath first; a road if that's all there is within reach)
  _dryNear(x, z, R) {
    const W = this.W, cx = Math.floor(x), cz = Math.floor(z);
    let best = null, bd = Infinity, road = null, rd = Infinity;
    for (let r = 1; r <= R; r++) {
      for (let dz = -r; dz <= r; dz++) {
        const step = dz === -r || dz === r ? 1 : 2 * r;
        for (let dx = -r; dx <= r; dx += step) {
          const px = cx + dx + 0.5, pz = cz + dz + 0.5, c = W.surfaceAt(px, pz);
          if (c === 0 || c === 1 || c === 6) continue;
          const d = (px - x) ** 2 + (pz - z) ** 2;
          if (d >= bd || this._wet(px, pz) || this._wall(px, pz)) continue;
          if (c === 2 || c === 8) { if (d < rd) { rd = d; road = { x: px, z: pz }; } continue; }
          bd = d; best = { x: px, z: pz };
        }
      }
      if (best && r * r >= bd) break;
    }
    return best || road;
  }
  _startWade(p) {
    const W = this.W, deep = W.deepWater ? W.deepWater(p.x, p.z) : W.surfaceAt(p.x, p.z) === 1;
    if (p.mode === 'sit') { p.sit = null; p.mode = 'roam'; if (p.h) p.h.legFix = 0; }
    p.waiting = false; p.v = 0; p.coast = 0;
    if (p.nav && p.nav.state === 'moving') p.nav.needReplan = true;
    const T = this._dryNear(p.x, p.z, deep ? 260 : 60);
    if (!T) { this._dryOut(p); return; }
    p.wade = { x: T.x, z: T.z, deep, y: p.h?.root.position.y ?? W.groundY(p.x, p.z), climb: -1, cx: 0, cz: 0, cy: 0 };
    this.stats.waded++;
    const log = this.wadeLog || (this.wadeLog = []);          // (debug: who ended up in the water, where, doing what)
    log.push({ t: +this.clock.toFixed(1), x: +p.x.toFixed(1), z: +p.z.toFixed(1), deep, mode: p.mode, to: [+T.x.toFixed(1), +T.z.toFixed(1)],
      edge: p.edge, dead: !!this.net.edges[p.edge]?.dead, et: +(p.t || 0).toFixed(2), lat: +(p.latE || 0).toFixed(2), waiting: p.waiting, leg: !!p.nav?.leg, rejoin: !!p.rejoin, gs: +(p.gs || 0).toFixed(2) });
    if (log.length > 40) log.shift();
  }
  // out of the water: wading out of a pond or the lagoon, swimming (head and shoulders out) to the river bank and climbing
  // out up it; then back onto a footpath
  _wadeUpdate(p, dt, far, ox, oz) {
    const w = p.wade, W = this.W, sc = p.h?.sitScale || 1;
    let face;
    if (w.climb >= 0) {
      w.climb += dt;
      const k = smooth(w.climb / 1.2);
      p.x = w.cx + (w.x - w.cx) * k; p.z = w.cz + (w.z - w.cz) * k;
      w.y = w.cy + (W.groundY(w.x, w.z) - w.cy) * smooth(w.climb / 0.9);
      face = Math.atan2(w.x - w.cx, w.z - w.cz);
      p.v = 0.6;
    } else {
      const dx = w.x - p.x, dz = w.z - p.z, d = Math.hypot(dx, dz);
      this._pace(p, w.deep ? 0.8 : 0.75, dt);
      if (d > 1e-3) { const st = Math.min(d, p.v * dt); p.x += dx / d * st; p.z += dz / d * st; }
      face = d > 0.05 ? Math.atan2(dx, dz) : p.heading;
      const c = W.surfaceAt(p.x, p.z), wet = this._wet(p.x, p.z);
      const yT = c === 1 ? (W.WATER_Y ?? -1.8) - 1.42 * sc : c === 10 || !wet ? W.groundY(p.x, p.z) : W.groundY(p.x, p.z) - 0.45;
      w.y = yT < w.y ? Math.max(yT, w.y - 6 * dt) : Math.min(yT, w.y + 1.5 * dt);   // falling in drops fast; wading out is a walk
      if (d < 0.35 || (!wet && d < 1.5)) {
        if (w.y < W.groundY(w.x, w.z) - 0.6) { w.climb = 0; w.cx = p.x; w.cz = p.z; w.cy = w.y; }   // a bank to climb out up
        else this._dryDone(p);
      }
    }
    if (w.climb >= 1.2) this._dryDone(p);
    this._finish(p, dt, far, ox, oz, face, 0, p.wade ? w.y : null);
  }
  _dryDone(p) {
    p.wade = null; p.v = 0;
    this._snapToGraph(p);
    if (p.nav && p.nav.state === 'moving') p.nav.needReplan = true;
  }
  // out of sight: straight back onto the footpath network (no wading for nobody to see)
  _dryOut(p) {
    p.wade = null;
    if (this._snapToGraph(p)) { const N = this.net.nodes[p.from]; p.x = N.x; p.z = N.z; p.rejoin = false; }
  }

  // ------------------------------------------------------------------ planned routes
  /** a straight walk from (ax, az) to (bx, bz) stays on walkable ground off the carriageway, clear of walls and water, on one level */
  _legClear(ax, az, bx, bz) {
    const W = this.W, L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / 0.5));
    let y0 = W.groundY(ax, az);
    for (let i = 1; i <= n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t, c = W.surfaceAt(x, z);
      if (c === 0 || c === 1 || c === 6 || ROAD.has(c) || (W.walkable && !W.walkable(x, z)) || this._wet(x, z) || this._wall(x, z) || (this._off && this._off.at(x, z))) return false;
      const y = W.groundY(x, z);
      if (Math.abs(y - y0) > 0.6) return false;
      y0 = y;
    }
    return true;
  }
  _edgeOk(ei, avoid) {
    const e = this.net.edges[ei];
    if (!e || e.dead || this.indoor[ei]) return false;
    if (avoid && avoid.size && e.cross && avoid.has(this._crossKey(ei))) return false;
    return true;
  }
  /** A* from where p is on the graph to the spot `dest` {x, z, y?}: -> { edges, flip, leg, goal } | { reason } */
  _plan(p, dest, avoid, startOnly = -1) {
    const net = this.net, N = net.nodes, E = net.edges, W = this.W;
    const gy = Number.isFinite(dest.y) ? dest.y : W.groundY(dest.x, dest.z);
    if (this._wet(dest.x, dest.z)) return { reason: 'unreachable' };      // (nobody is sent into the water)
    // the end of the route: graph nodes near the spot with a clear straight leg to it, on its level
    const SG = net.SG, gx = Math.floor(dest.x / SG), gz = Math.floor(dest.z / SG), cand = new Map();
    for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) {
      const cell = net.grid.get(i + ',' + j); if (!cell) continue;
      for (const k of cell) {
        const d = Math.hypot(N[k].x - dest.x, N[k].z - dest.z);
        if (d > NAV.candR || Math.abs(W.groundY(N[k].x, N[k].z) - gy) > NAV.level) continue;
        if (d > 0.3 && (d > NAV.legMax || !this._legClear(N[k].x, N[k].z, dest.x, dest.z))) continue;
        cand.set(k, d);
      }
    }
    if (!cand.size) return { reason: 'unreachable' };
    const e0 = E[p.edge];
    const len0 = e0 ? (e0.len || 1) : 0;
    const starts = startOnly >= 0 ? [[startOnly, 0, false]] : [[p.to, (1 - p.t) * len0, false], ...(e0 && !p.waiting ? [[p.from, p.t * len0, true]] : [])];
    const comp = net.comp;
    if (comp && !starts.some(([s]) => [...cand.keys()].some(k => comp[k] === comp[s]))) return { reason: 'unreachable' };
    const g = new Map(), came = new Map(), heap = new Heap(), flipOf = new Map();
    const h = k => Math.hypot(N[k].x - dest.x, N[k].z - dest.z);
    for (const [s, c, flip] of starts) {
      if (!(g.get(s) <= c)) { g.set(s, c); came.set(s, -1); flipOf.set(s, flip); heap.push(c + h(s), s); }
    }
    let best = -1, bestCost = Infinity, n = 0;
    while (heap.size && n++ < NAV.expand) {
      const v = heap.pop(), gv = g.get(v);
      if (gv + h(v) >= bestCost) break;
      if (cand.has(v)) { const tot = gv + cand.get(v); if (tot < bestCost) { bestCost = tot; best = v; } }
      for (const ei of N[v].adj) {
        if (!this._edgeOk(ei, avoid)) continue;
        const e = E[ei], w = e.a === v ? e.b : e.a, c = gv + (e.len || 1) * (e.cross ? 1.15 : 1);
        if (c < (g.get(w) ?? Infinity)) { g.set(w, c); came.set(w, ei); heap.push(c + h(w), w); }
      }
    }
    if (best < 0) return { reason: n >= NAV.expand ? 'too_far' : 'unreachable' };
    const edges = [];
    let v = best, root = best;
    while (came.get(v) >= 0) { const ei = came.get(v); edges.push(ei); const e = E[ei]; v = e.a === v ? e.b : e.a; root = v; }
    edges.reverse();
    const legD = cand.get(best);
    return { edges, start: root, flip: !!flipOf.get(root), leg: legD > 0.3, goal: { x: dest.x, z: dest.z, y: gy }, endNode: best, legD };
  }
  _remaining(p) {
    const nav = p.nav, E = this.net.edges;
    if (nav.leg) return Math.hypot(nav.goal.x - p.x, nav.goal.z - p.z);
    const e = E[p.edge];
    let r = (1 - p.t) * (e ? e.len || 1 : 0);
    for (let i = nav.k; i < nav.path.length; i++) r += E[nav.path[i]].len || 1;
    return r + nav.legD;
  }
  // on the last stretch of a route: the pace that stops them at its end (an easy stop, not a halt)
  _arriveCap(p) {
    const nav = p.nav;
    if (!nav || nav.state !== 'moving' || nav.k < nav.path.length - 1) return Infinity;
    return Math.sqrt(1.6 * MOVE.dec * Math.max(0, this._remaining(p))) + 0.12;
  }
  _applyPlan(p, plan) {
    const nav = p.nav;
    nav.path = plan.edges; nav.k = 0; nav.leg = false; nav.legVia = undefined; nav.legD = plan.leg ? plan.legD : 0; nav.goal = plan.goal;
    nav.needReplan = false; nav.best = Infinity; nav.bestT = this.clock;
    if (plan.flip && p.edge >= 0) {               // turn round on the footpath they're on
      const k = p.from; p.from = p.to; p.to = k; p.t = 1 - p.t;
      this._reversed(p);
    }
    if (p.waiting && plan.start !== p.from) p.waiting = false;
    if (p.mode !== 'nav') p.mode = 'nav';
  }
  /**
   * Walk to dest {x, z, y?, id?}. options: { arrivalRadius = 1, avoid: [crossing keys], maxReplans }.
   * -> { ok: true, routeId } | { ok: false, reason: 'npc_down' | 'npc_busy' | 'seated' | 'unreachable' | 'too_far' }
   */
  navigateTo(p, dest, options = {}) {
    if (p && p.shared) return { ok: false, reason: 'shared' };   // (online: a shared walker goes where the room's schedule says)
    if (!p || !dest || !Number.isFinite(dest.x) || !Number.isFinite(dest.z)) return { ok: false, reason: 'bad_destination' };
    if (p.down > 0) return { ok: false, reason: 'npc_down' };
    if (p.ctrl) return { ok: false, reason: 'npc_busy' };
    if (p.mode === 'sit') return { ok: false, reason: 'seated' };
    if (p.mode !== 'nav' && p.mode !== 'roam') { p.sit = null; this._leaveSpot(p); }
    const avoid = new Set(options.avoid || []);
    const plan = this._plan(p, dest, avoid);
    this.stats.routes++;
    if (!plan.edges) { this.stats.routeFails++; return { ok: false, reason: plan.reason }; }
    const id = `r${++this._route}`;
    p.nav = { id, state: 'moving', reason: null, goal: plan.goal, radius: options.arrivalRadius ?? 1, path: [], k: 0, leg: false, legD: 0,
      replans: 0, maxReplans: options.maxReplans ?? NAV.replans, avoid, best: Infinity, bestT: this.clock, needReplan: false, dest: { ...dest } };
    this._applyPlan(p, plan);
    return { ok: true, routeId: id };
  }
  navigationStatus(p) {
    const nav = p?.nav;
    if (!nav) return { state: 'idle' };
    return { state: nav.state, reason: nav.reason || undefined, routeId: nav.id };
  }
  /** stand and wait without giving up the route (an escort waiting for the person they're showing the way); face {x, z} */
  pauseNavigation(p, face = null) {
    if (!p?.nav || p.nav.state !== 'moving') return false;
    p.navPause = face || true;
    return true;
  }
  resumeNavigation(p) {
    if (!p) return false;
    const was = !!p.navPause;
    p.navPause = null;
    if (p.nav) p.nav.bestT = this.clock;
    return was;
  }
  /** stop following routeId (any route when omitted); an arrived or failed person goes back to walking about */
  cancelNavigation(p, routeId) {
    if (!p?.nav || (routeId && p.nav.id !== routeId)) return false;
    p.nav = null; p.navPause = null;
    if (p.mode === 'nav' || p.mode === 'hold') this.release(p);
    return true;
  }
  _fail(p, reason) {
    const nav = p.nav;
    nav.state = 'failed'; nav.reason = reason;
    this.stats.routeFails++;
    p.mode = 'hold'; p.holdFace = null; p.waiting = false;   // they stop where they are (no wandering off pretending)
    p.holdH = p.heading; p.v = 0; p.coast = 0;
  }
  /** plan the rest of the way again (knocked off it, stuck, a crossing given up on); false when it failed for good */
  _replan(p, why, startOnly = -1) {
    const nav = p.nav;
    nav.replans++; this.stats.replans++;
    if (nav.replans > nav.maxReplans) { this._fail(p, why === 'stalled' ? 'no_progress' : why); return false; }
    if (nav.leg) { this._snapToGraph(p); nav.leg = false; }
    if (startOnly >= 0) {                                   // standing at that kerb node: plan from it only
      const plan = this._plan(p, nav.dest, nav.avoid, startOnly);
      if (!plan.edges) { this._fail(p, plan.reason === 'unreachable' ? 'route_blocked' : plan.reason); return false; }
      this._applyPlan(p, plan);
      const ei = nav.path[0], e = this.net.edges[ei];
      if (ei === undefined) { nav.leg = true; nav.legVia = null; p.t = 0; p.waiting = false; return true; }
      nav.k = 1; p.edge = ei; p.from = startOnly; p.to = e.a === startOnly ? e.b : e.a; p.t = 0; p.waiting = !!e.cross; p.waitT = 0; p.gapT = 0;
      p.prevE = -1; p.nextFor = -1; p.g = null;
      return true;
    }
    const plan = this._plan(p, nav.dest, nav.avoid);
    if (!plan.edges) { this._fail(p, plan.reason === 'unreachable' ? 'route_blocked' : plan.reason); return false; }
    this._applyPlan(p, plan);
    return true;
  }
  _arriveCheck(p) {
    const nav = p.nav, g = nav.goal, W = this.W;
    const d = Math.hypot(g.x - p.x, g.z - p.z);
    if (d > nav.radius || Math.abs(W.groundY(p.x, p.z) - g.y) > NAV.level) return false;
    if ((p.v || 0) > MOVE.arrive) return false;              // still walking up to it: there once they've slowed to a stop
    nav.state = 'arrived'; this.stats.arrived++;
    p.mode = 'hold'; p.holdFace = null; p.waiting = false;
    p.holdH = p.heading; p.v = 0; p.coast = 0;
    return true;
  }

  // ------------------------------------------------------------------ standing and sitting
  /** stand still where they are; face: {x, z} to turn to, or heading */
  hold(p, { face = null, heading } = {}) {
    if (p && p.shared) return false;
    if (!p || p.down > 0 || p.ctrl || p.mode === 'sit') return false;
    if (p.nav && p.nav.state === 'moving') p.nav = null;
    if (p.sit && p.sit.phase === 'stood') p.sit = null;
    if (p.mode !== 'hold') { p.coast = (p.v || 0) > 0.3 && !p.waiting ? p.v : 0; p.holdH = p.heading; }   // (the last step of a walk)
    p.mode = 'hold'; p.holdFace = face; if (Number.isFinite(heading)) p.holdH = heading;
    p.waiting = false; p.v = 0;
    return true;
  }
  /** back to walking about from wherever they stand (onto the graph if they're off it) */
  release(p) {
    if (!p || p.mode === 'sit') return false;
    p.sit = null;
    this._leaveSpot(p);
    p.mode = 'roam'; p.holdFace = null; p.coast = 0;
    return true;
  }
  // ------------------------------------------------------------------ stopped to talk (src/cityai.js, src/talk.js)
  /** stop to talk with face ({x, z}: read every frame, so they keep facing the player who walks round them): the stride
   *  they're in eases off to a standstill inside TALK_STOP s (the feet go on paced by the body, then the idle), they turn
   *  to face them at a person's pace, head first (p.talk.aside: a glance away while they think), and stand. Their mode,
   *  route, goal and place on the footpath are kept (walkers going past step round them as round anyone standing).
   *  Sitting, they stay seated and turn their head. Again with a new face: they turn to that. */
  talkHold(p, face) {
    if (!p || p.down > 0 || p.ctrl || p.wade) return false;
    // (online: a shared walker stops only for you - talking to them detaches them, src/multiplayer/walkers.js; a busker's
    //  audience, a scene between strangers, a witness are this screen's own and would leave them standing here alone)
    if (p.shared && !(face && this._pp && Math.abs(face.x - this._pp.x) + Math.abs(face.z - this._pp.z) < 1.5)) return false;
    if (p.talk) { p.talk.face = face; return true; }
    const walking = (p.mode === 'roam' || p.mode === 'nav') && !p.waiting && !p.navPause && p.mode !== 'sit';
    const v = walking ? Math.max(0, p.v || 0) : 0;
    p.talk = { face, aside: 0, v, dec: Math.max(MOVE.stop, v / (TALK_STOP * 0.8)), ux: Math.sin(p.heading), uz: Math.cos(p.heading) };
    return true;
  }
  /** back on their way after talking: from where they stand now (their place along the footpath is there, not where the
   *  stop began; eased back onto their line), the route they were on carried on (planned again from here if they ended
   *  up well off it). Someone waiting, holding or sitting goes back to just that. */
  talkRelease(p) {
    if (!p?.talk) return false;
    p.talk = null;
    if (p.h) p.h.lookYaw = 0;
    if (p.down > 0 || p.wade || p.mode === 'sit' || p.mode === 'hold' || p.waiting) return true;
    p.v = 0;
    const nav = p.nav && p.nav.state === 'moving' ? p.nav : null;
    if (nav) nav.bestT = this.clock;
    if (nav?.leg) return true;                                  // (the last straight steps to the spot: on from here)
    const e = this.net.edges[p.edge], A = this.net.nodes[p.from], B = this.net.nodes[p.to];
    let off = Infinity, s = 0, len = 1;
    if (e && A && B) {
      len = Math.hypot(B.x - A.x, B.z - A.z) || 1;
      const ux = (B.x - A.x) / len, uz = (B.z - A.z) / len;
      s = (p.x - A.x) * ux + (p.z - A.z) * uz; off = Math.abs((p.x - A.x) * uz - (p.z - A.z) * ux);
    }
    if (off > 2.5 || s < -1.5 || s > len + 1.5) { if (nav) nav.needReplan = true; else this._snapToGraph(p); return true; }
    p.t = Math.min(1, Math.max(0, s / len)); p.rejoin = true;
    return true;
  }
  _talkStand(p, dt, far, ox, oz) {
    const T = p.talk;
    p.scared = Math.max(0, (p.scared || 0) - dt);
    let moved = 0;
    if (T.v > 0 && dt > 0) {                                   // the last step, easing off
      const st = T.v * dt, nx = p.x + T.ux * st, nz = p.z + T.uz * st;
      if (this._standOk(nx, nz)) { p.x = nx; p.z = nz; moved = T.v; } else T.v = 0;
      T.v = Math.max(0, T.v - T.dec * dt);
    }
    // the legs go by this real pace, not the gait's smoothed one (people.js h._ls eases off over ~0.12 s, which kept the
    // walk cycling a moment after the body stood): the stride slows with the body and the idle blends in as it stops
    if (p.h && typeof p.h._ls === 'number' && p.h._ls > moved) p.h._ls = moved;
    p.v = T.v;
    if (p.nav) p.nav.bestT = this.clock;                       // (standing to talk is not being stuck on the way)
    const f = T.face, face = f && Number.isFinite(f.x) && Math.abs(f.x - p.x) + Math.abs(f.z - p.z) > 0.05 ? Math.atan2(f.x - p.x, f.z - p.z) : p.heading;
    this._finish(p, dt, far, ox, oz, face, 1);
  }
  _leaveSpot(p) {
    const e = this.net.edges[p.edge], A = this.net.nodes[p.from], B = this.net.nodes[p.to];
    if (!e || !A || !B) { this._snapToGraph(p); return; }
    const t = Math.min(1, Math.max(0, p.t)), x = A.x + (B.x - A.x) * t, z = A.z + (B.z - A.z) * t;
    if (Math.hypot(x - p.x, z - p.z) > 2.5) this._snapToGraph(p);       // they're off their footpath (a bench, the end of a leg)
    else p.rejoin = true;
  }
  /**
   * Sit down on seat = { x, y, z, heading, legFix?, approach: { x, z } } from its approach point (within 1.2 m):
   * turn to face away from it, lower onto it (a controlled 0.9 s transition), stay seated until standUp.
   */
  sitAt(p, seat) {
    if (!p || !seat?.approach) return { ok: false, reason: 'bad_seat' };
    if (p.down > 0) return { ok: false, reason: 'npc_down' };
    if (p.ctrl) return { ok: false, reason: 'npc_busy' };
    if (p.mode === 'sit') return { ok: false, reason: 'seated' };
    if (Math.hypot(seat.approach.x - p.x, seat.approach.z - p.z) > 1.2) return { ok: false, reason: 'not_at_seat' };
    if (p.nav) p.nav = null;
    p.mode = 'sit'; p.waiting = false; p.v = 0; p.coast = 0;
    if (p.h) p.h.lookYaw = 0;
    p.sit = { seat, phase: 'turn', t: 0, x0: p.x, z0: p.z, h0: p.heading, quick: false };
    return { ok: true };
  }
  /** get up off the seat (quick: hurried, 0.55 s instead of 0.9 s) and stand at its approach point */
  standUp(p, { quick = false } = {}) {
    const S = p?.sit;
    if (!S || p.mode !== 'sit' || S.phase === 'standing') return false;
    // from wherever the sitting-down got to: the stand-up runs back from that pose
    const k = S.phase === 'turn' ? 0 : S.phase === 'sitting' ? smooth(S.t / 0.9) : 1;
    S.phase = 'standing'; S.t = (1 - k) * (quick ? 0.55 : 0.9); S.quick = quick;
    return true;
  }
  /** none | turning | sitting | seated | standing | stood */
  seatStatus(p) {
    const S = p?.sit;
    if (!S) return 'none';
    return S.phase === 'turn' ? 'turning' : S.phase;
  }
  _sitUpdate(p, dt, far) {
    const S = p.sit, seat = S.seat, a = seat.approach, W = this.W;
    S.t += dt;
    const gy = W.groundY(a.x, a.z);
    let x = a.x, z = a.z, y = gy, hd = p.heading, pose = 'walk', fix = 0, sp = 0;
    if (S.phase === 'turn') {
      const k = smooth(S.t / 0.45);
      x = S.x0 + (a.x - S.x0) * k; z = S.z0 + (a.z - S.z0) * k; hd = angLerp(S.h0, seat.heading, k);
      sp = dt > 0 ? Math.hypot(x - p.x, z - p.z) / dt : 0;          // (the step onto the approach point is a step)
      if (S.t >= 0.45) { S.phase = 'sitting'; S.t = 0; }
    } else if (S.phase === 'sitting') {
      const k = smooth(S.t / 0.9);
      x = a.x + (seat.x - a.x) * k; z = a.z + (seat.z - a.z) * k; y = gy + (seat.y - gy) * k; hd = seat.heading;
      pose = k > 0.15 ? 'sit' : 'walk'; fix = (seat.legFix || 0) * k;
      if (S.t >= 0.9) { S.phase = 'seated'; S.t = 0; }
    } else if (S.phase === 'seated') {
      x = seat.x; z = seat.z; y = seat.y; hd = seat.heading; pose = 'sit'; fix = seat.legFix || 0;
    } else if (S.phase === 'standing') {
      const T = S.quick ? 0.55 : 0.9, k = smooth(1 - S.t / T);      // 1 seated -> 0 standing
      x = a.x + (seat.x - a.x) * k; z = a.z + (seat.z - a.z) * k; y = gy + (seat.y - gy) * k; hd = seat.heading;
      pose = k > 0.35 ? 'sit' : 'walk'; fix = (seat.legFix || 0) * k;
      if (S.t >= T) { S.phase = 'stood'; S.t = 0; x = a.x; z = a.z; y = gy; pose = 'walk'; fix = 0; }
    }
    p.x = x; p.z = z; p.heading = hd;
    if (p.h) {
      p.h.legFix = fix;
      p.h.setPos(x, y, z, hd);
      if (!far) p.h.update(dt, sp > 9 ? 0 : sp, pose);
    }
    if (S.phase === 'stood') { p.mode = 'hold'; p.holdFace = null; p.holdH = hd; p.v = 0; }   // (p.sit stays 'stood' until they move on)
  }

  // ------------------------------------------------------------------ people not walking into vehicles (CAR)
  // A walker never stands inside a vehicle's footprint (CAR.pad round it): one that ends up in it (it drove up to them,
  // they were placed there) is stepped out of its nearest side at once. One in the next stretch of their walk stops
  // them short of it; if it stands still (a car stopped across the crossing in a queue) they step round its nearer end
  // after CAR.waitGo s - their place on the path (p.avL) moved over by as much as that takes - and walk on past it.
  // true: it holds them up this frame.
  _carSteer(p, VC, dt, ux, uz, pv, leg) {
    let held = false, gy = null;
    for (let k = 0; k < VC.length; k++) {
      const c = VC[k], rx = p.x - c.x, rz = p.z - c.z, reach = c.len / 2 + CAR.look + 1.2;
      if (rx > reach || rx < -reach || rz > reach || rz < -reach) continue;
      if (Number.isFinite(c.y)) { if (gy === null) gy = this.W.groundY(p.x, p.z); if (Math.abs(c.y - gy) > CAR.level) continue; }
      const hx = c.dx ?? Math.sin(c.heading || 0), hz = c.dz ?? Math.cos(c.heading || 0);
      const hl = c.len / 2 + CAR.pad, hw = (c.wid || 1.9) / 2 + CAR.pad;
      // inside it: out of the nearest side now
      const a = rx * hx + rz * hz, l = rx * hz - rz * hx, il = hl + CAR.skin, iw = hw + CAR.skin;
      if (Math.abs(a) < il && Math.abs(l) < iw) {
        const pa = il - Math.abs(a), pl = iw - Math.abs(l);
        if (Math.abs(c.v || 0) <= CAR.still && !leg) p.carT = Math.max(p.carT || 0, CAR.waitGo);   // (standing in it: round it now)
        let nx, nz;
        if (pl <= pa) { const s = l >= 0 ? 1 : -1; nx = p.x + hz * s * (pl + 0.02); nz = p.z - hx * s * (pl + 0.02); }
        else { const s = a >= 0 ? 1 : -1; nx = p.x + hx * s * (pa + 0.02); nz = p.z + hz * s * (pa + 0.02); }
        if (this._standOk(nx, nz) || this.net.edges[p.edge]?.cross) { p.x = nx; p.z = nz; this.stats.carPushed = (this.stats.carPushed || 0) + 1; }
      }
      // in the way of the next stretch of their walk?
      const look = CAR.look * Math.min(1, 0.4 + pv * 0.5);
      let hit = -1;
      for (const s of CAR.probe) {
        const d = s * look, qx = p.x + ux * d - c.x, qz = p.z + uz * d - c.z;
        if (Math.abs(qx * hx + qz * hz) < hl + CAR.body && Math.abs(qx * hz - qz * hx) < hw + CAR.body) { hit = d; break; }
      }
      if (hit < 0) continue;
      held = true;
      p.folV = Math.min(p.folV, Math.max(0, (hit - 0.35) * 1.2));   // (stopped short of it)
      if (leg || Math.abs(c.v || 0) > CAR.still) { p.carT = 0; continue; }   // (a moving one: they wait for it to go)
      if ((p.carT = (p.carT || 0) + dt) < CAR.waitGo) continue;
      // round the nearer end: their lateral extent of the box (+ = to their left), from its corners
      let lmin = Infinity, lmax = -Infinity;
      const el = c.len / 2 + CAR.round, ew = (c.wid || 1.9) / 2 + CAR.round;
      for (const sa of [-1, 1]) for (const sw of [-1, 1]) {
        const cx = c.x + hx * el * sa + hz * ew * sw, cz = c.z + hz * el * sa - hx * ew * sw;
        const lat = (cx - p.x) * uz - (cz - p.z) * ux;
        if (lat < lmin) lmin = lat; if (lat > lmax) lmax = lat;
      }
      if (p.carSide === undefined || p.carT < CAR.waitGo + dt * 1.5) p.carSide = Math.abs(lmax) <= Math.abs(lmin) ? 1 : -1;   // (picked once)
      const shift = p.carSide > 0 ? lmax : lmin;
      p.avL = Math.max(-WIDE.max, Math.min(WIDE.max, (p.avE || 0) + shift));
      this.stats.carRound = (this.stats.carRound || 0) + 1;
    }
    if (!held) { p.carT = 0; p.carSide = undefined; }
    return held;
  }

  // ------------------------------------------------------------------ people not walking into each other
  // A spatial grid of everyone on their feet in view - walking, and standing (at the kerb, a window, a bus stop, talking,
  // getting up off the ground, lying there). Each walker looks a couple of seconds ahead:
  //   - coming straight at someone: both keep left (a stable rule, nobody dances)
  //   - someone standing, lying, or slower in their way: they step round them on the side away from them (dead ahead:
  //     the right), easing off until there's room to pass; with no room they follow on behind (a walker ahead at that
  //     walker's pace a metre back; someone standing: they wait behind, then squeeze past after a moment)
  //   - catching someone up: the quicker one passes on the right
  //   - paths crossing: the one who'd get there second eases off (ties: whoever spawned first goes) for a moment
  //   - already too close (bodies touching): a step apart at once
  // Standing people who end up on the same spot shuffle apart (at the kerb: along it). The step aside rides on their
  // place on the footpath (p.avL -> latE in _pos), which stays inside the room the footpath has: never shoved into a
  // building, off the kerb or into water. p.folV: the pace this leaves them (Infinity: their own).
  _avoid(px, pz, dt = 0) {
    const S = AVOID.cell, grid = this._agrid || (this._agrid = new Map()), keys = this._akeys || (this._akeys = []);
    for (const k of keys) grid.get(k).length = 0;
    keys.length = 0;
    const live = this._alive || (this._alive = []), stand = this._astand || (this._astand = []);
    live.length = 0; stand.length = 0;
    const hd = this.o.hideDist, decay = Math.pow(0.9, dt * 30);
    // the vehicles at street level round the player (the traffic, your own car): bodies the walkers keep out of
    const VC = this._vehNear || (this._vehNear = []);
    VC.length = 0;
    if (this.o.carAvoid !== false) for (const c of this._vehicles()) {
      if (!c || c.elevated || !Number.isFinite(c.x) || !(c.len > 0)) continue;
      if (Math.abs(c.x - px) > hd + 6 || Math.abs(c.z - pz) > hd + 6) continue;
      VC.push(c);
    }
    for (const p of this.list) {
      p.avL *= decay; p.folV = Infinity;
      if (p.yieldT > 0) p.yieldT -= dt;
      p.yieldK = p.yieldT > 0 ? 0.45 : 1;
      if (p.avSideT > 0) p.avSideT -= dt;
      if (p.plAvT > 0) p.plAvT -= dt;
      if (p.ctrl || p.h?.rag || p.mode === 'sit') continue;
      if (Math.abs(p.x - px) > hd || Math.abs(p.z - pz) > hd) continue;
      // walking (1) or standing / lying (2: down, getting up, wading out, waiting, holding)
      const mover = !p.talk && !(p.down > 0) && !(p.upT > 0) && !p.wade && !p.waiting && !p.navPause && (p.mode === 'roam' || p.mode === 'nav');
      p._ak = mover ? 1 : 2;
      const k = Math.floor(p.x / S) * 100003 + Math.floor(p.z / S);
      let cell = grid.get(k); if (!cell) grid.set(k, cell = []);
      if (!cell.length) keys.push(k);
      cell.push(p);
      if (p._rest) continue;                                     // (resting this step: in the way of others, no steering of their own)
      if (mover) live.push(p); else if (!(p.down > 0) && !(p.upT > 0) && !p.wade) stand.push(p);
    }
    for (const p of live) {
      const pv = p.v ?? p.speed, ux = Math.sin(p.heading), uz = Math.cos(p.heading), vx = ux * pv, vz = uz * pv;
      const leg = !!p.nav?.leg, gx = Math.floor(p.x / S), gz = Math.floor(p.z / S);
      let blocked = false;
      for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) {
        const cell = grid.get(i * 100003 + j); if (!cell) continue;
        for (const q of cell) {
          if (q === p) continue;
          const rx = q.x - p.x, rz = q.z - p.z, d2 = rx * rx + rz * rz;
          if (d2 > 16 || d2 < 1e-8) continue;
          const d = Math.sqrt(d2), ahead = rx * ux + rz * uz, lat = rx * uz - rz * ux;   // (q in p's frame: + lat = to p's left)
          const qv = q.v ?? q.speed, qMoving = q._ak === 1 && qv > 0.2;
          const lying = q.down > 0 || q.upT > 0, rad = lying ? 1.0 : 0.72;
          // bodies touching: a step apart now (away from them; the one behind holds back a moment)
          if (d < 0.55 && !leg) {
            p.latE += (lat > 0 ? -1 : 1) * (0.55 - d) * 0.3;
            if (ahead > 0) p.folV = Math.min(p.folV, Math.max(0, qMoving ? qv * 0.8 : 0));
          }
          const qAlong = qMoving ? (Math.sin(q.heading) * ux + Math.cos(q.heading) * uz) * qv : 0;
          // in their way ahead and not walking on ahead of them as fast: round them, or on behind them
          if (ahead > 0 && ahead < 3.2 && Math.abs(lat) < rad && qAlong > -0.3 && qAlong < pv - 0.1) {
            const side = lat > 0.08 ? -1 : lat < -0.08 ? 1 : (p.avSideT > 0 ? p.avSide : -1);
            p.avSide = side; p.avSideT = 1;
            if (!leg) p.avL = Math.max(-WIDE.max, Math.min(WIDE.max, (p.avE || 0) + lat + side * rad));
            if (Math.abs(lat) < 0.45) {                     // (not round them yet: don't walk into them meanwhile)
              blocked = true;
              const hold = qMoving ? Math.max(0, qAlong) + Math.max(0, ahead - 1.0) * 1.2 : Math.max(0, ahead - 0.9) * 1.4;
              p.folV = Math.min(p.folV, (p.blockT || 0) > 2.5 ? Math.max(hold, 0.45) : hold);   // (waited a while: squeeze past)
            }
            this.stats.avoided++;
            continue;
          }
          if (!qMoving) continue;
          // walkers on a collision course (closest approach within the next few seconds)
          const qx = Math.sin(q.heading) * qv, qz = Math.cos(q.heading) * qv;
          const wx = qx - vx, wz = qz - vz, w2 = wx * wx + wz * wz;
          const tca = w2 > 1e-4 ? -(rx * wx + rz * wz) / w2 : 0;
          if (tca < 0 || tca > AVOID.look) continue;
          const cx = rx + wx * tca, cz = rz + wz * tca;
          if (cx * cx + cz * cz > AVOID.near * AVOID.near) continue;
          const dot = ux * Math.sin(q.heading) + uz * Math.cos(q.heading);
          if (dot < -0.5) { if (!leg) p.avL = Math.max(p.avL, AVOID.shift); }   // head on: keep left
          else if (dot > 0.5) {                                               // same way: pass on the right
            if (ahead > 0 && p.speed > q.speed + 0.05 && !leg) p.avL = Math.min(p.avL, -AVOID.shift);
          } else {                                                            // across: the later one eases off
            const tp = d / Math.max(0.3, p.speed), tq = d / Math.max(0.3, q.speed);
            if (tp > tq + 0.15 || (Math.abs(tp - tq) <= 0.15 && p.seq > q.seq)) { p.yieldK = 0.45; p.yieldT = AVOID.yieldHold; }
          }
          this.stats.avoided++;
        }
      }
      // the player on foot (this._pl, from update): round them as round anyone standing in the way, and out of the way of
      // one coming at them - sooner and wider for a runner or a rider - keeping left when it's head on (src/talk.js)
      const P = this._pl;
      if (P && !leg) {
        const rx = P.x - p.x, rz = P.z - p.z, d2 = rx * rx + rz * rz;
        if (d2 < 64 && d2 > 1e-6) {
          const wx = P.vx - vx, wz = P.vz - vz, w2 = wx * wx + wz * wz;
          const tca = w2 > 1e-4 ? Math.max(0, -(rx * wx + rz * wz) / w2) : 0;
          if (tca <= 2.6) {                                       // (a couple of seconds out: they ease across in time)
            const room = P.ride ? PERSONAL.ride : Math.min(PERSONAL.max, PERSONAL.room + PERSONAL.perMs * Math.max(0, P.speed - PERSONAL.pace));
            const cx = rx + wx * tca, cz = rz + wz * tca, cl = cx * uz - cz * ux;
            if (cx * cx + cz * cz < room * room && cx * ux + cz * uz > -0.4) {
              const side = cl > 0.1 ? -1 : 1;                     // (dead ahead: keep left)
              p.avL = Math.max(-WIDE.max, Math.min(WIDE.max, (p.avE || 0) + cl + side * (room + (P.ride ? 0 : PERSONAL.over))));   // (aimed a little wider than it triggers: the step lags)
              if (!P.ride) { p.plAvT = 0.5; p.plAvV = PERSONAL.lat * Math.max(1, P.speed / PERSONAL.pace); }   // (their step aside for you: _pos; quicker for a sprinter)
              const a0 = rx * ux + rz * uz;
              if (a0 > 0 && a0 < 1.8 && Math.abs(cl) < 0.45) p.folV = Math.min(p.folV, Math.max(0.35, (a0 - 0.6) * 1.3));
              this.stats.avoided++;
            }
          }
        }
      }
      // vehicles are solid (map fault f0004: people walked through a car stopped across the crossing)
      if (VC.length && this._carSteer(p, VC, dt, ux, uz, pv, leg)) blocked = true;
      p.blockT = blocked ? (p.blockT || 0) + dt : 0;
    }
    // standing people on the same spot shuffle apart (at the kerb, along it: their stand spot moves for good)
    for (const p of stand) {
      const gx = Math.floor(p.x / S), gz = Math.floor(p.z / S);
      for (let i = gx - 1; i <= gx + 1; i++) for (let j = gz - 1; j <= gz + 1; j++) {
        const cell = grid.get(i * 100003 + j); if (!cell) continue;
        for (const q of cell) {
          if (q === p || q._ak !== 2 || q.seq > p.seq) continue;         // (each pair once: the later one moves)
          const rx = p.x - q.x, rz = p.z - q.z, d2 = rx * rx + rz * rz;
          if (d2 > 0.36) continue;
          const d = Math.sqrt(d2), ex = d > 1e-4 ? rx / d : Math.sin(p.seq), ez = d > 1e-4 ? rz / d : Math.cos(p.seq);
          if (p.waiting) { p.jit += (ex * Math.cos(p.heading) - ez * Math.sin(p.heading)) >= 0 ? 0.6 * dt : -0.6 * dt; continue; }
          const st = Math.min(0.6 - d, 0.4 * dt), nx = p.x + ex * st, nz = p.z + ez * st;
          if (this._standOk(nx, nz)) { p.x = nx; p.z = nz; }
        }
      }
    }
  }

  /** how many walkers are in each simulation LOD tier (src/simlod.js): { active, reduced, proxy } */
  simStats() { return tierCounts(this.list); }
  update(dtStep, time, player) {
    const net = this.net, RN = this.RN, o = this.o;
    this.clock += dtStep; this._time = time; this._frame = (this._frame || 0) + 1;
    const px = player ? player.x : this.center.x, pz = player ? player.z : this.center.z;
    this._pp = player || null;
    // the simulation LOD (src/simlod.js): walkers further off than ~45 m (~20 m behind you) run their steps batched -
    // 10 times a second in view, 5 out of it, 2.5 as far-off proxies - unless they matter (fighting, down, getting up,
    // wading, talking, scared, sitting down or standing up, a persistent NPC) or you're closing on them fast (time to contact
    // under 3 s: a car coming down the street). Nearer, the REST rule below as before. On with o.simLod = true (the game
    // on phones: src/main.js); off by default (the Node tests, A/B).
    const simOn = o.simLod === true && !!player, pf = simOn && this._pf > 0;
    let pvx = 0, pvz = 0;
    if (simOn) {
      const car = player.driving;
      if (car) { const v = car.v || 0, h = car.heading || 0; pvx = Math.sin(h) * v; pvz = Math.cos(h) * v; }
      else { pvx = player.vx || 0; pvz = player.vz || 0; }
    }
    // who rests this step (REST: the crowd behind the camera, on every 3rd step)
    for (const p of this.list) {
      p._rest = false;
      if (p.shared && !simOn) continue; // (a shared walker: where it is comes from the room's schedule - src/multiplayer/walkers.js)
      const seen = p.shared ? (p.h?.onScreen === true ? true : undefined) : p.h?.onScreen;   // (a shared walker: simulation LOD on a phone - far off its body is posed 10 times a second in view, 2.5 out of it, as anyone's; near, every step - never the out-of-view-near rule, so the one beside you is where the schedule says)
      if (simOn) {
        const important = p.shared ? !!(p.ctrl || p.down > 0 || p.talk || p.nav || p.h?.rag)   // (touched: detached on its next step - now)
          : !!(p.ctrl || p.down > 0 || p.upT > 0 || p.wade || p.talk || p.scared > 0 || p.npcIdentity?.persistent
          || (p.sit && p.sit.phase !== 'seated'));          // (sitting down / getting up: a short move, every step)
        const s = p.sim || (p.sim = simState()), dx = p.x - px, dz = p.z - pz;
        const v = important ? 0 : p.v || 0;
        const ttc = important ? Infinity : timeToContact(p.x, p.z, Math.sin(p.heading) * v, Math.cos(p.heading) * v, px, pz, pvx, pvz);
        const t = simTier(s, Math.sqrt(dx * dx + dz * dz), dtStep, SIMLOD.ped, { important, ttc, seen: seen === true || seen === false ? seen : undefined });
        if (t !== ACTIVE) {
          if ((p.restDt || 0) + dtStep < maxOwed(t, SIMLOD.ped, seen) - 1e-9) p._rest = true;
          // (and never twice in one displayed frame - presented(), main.js: at a low frame rate several steps run per
          //  frame, and a batched walker run on each of them is only ever seen once; at most PF_MAX s owed)
          else if (pf && p._pf === this._pf && (p.restDt || 0) + dtStep < PF_MAX) p._rest = true;
          if (!p._rest) p._pf = this._pf;
          continue;
        }
      }
      if (p.shared) continue;           // (near: every step)
      if (!o.rest || (seen !== false && seen !== true) || p.ctrl || p.down > 0 || p.upT > 0 || p.wade || p.talk || p.npcIdentity?.persistent) continue;
      if (seen && Math.abs(p.x - LOD.x) + Math.abs(p.z - LOD.z) <= POSE.mid) continue;   // (in view and not far: every step)
      const ax = Math.abs(p.x - px), az = Math.abs(p.z - pz);
      if (ax > o.hideDist || az > o.hideDist || ax + az < REST.near) continue;
      const every = seen ? REST.everyFar : REST.every, max = seen ? REST.maxFar : REST.max;
      if ((this._frame + p.seq) % every !== 0 && (p.restDt || 0) + dtStep < max) p._rest = true;
    }
    const rec2 = o.recycleDist * o.recycleDist;
    // how full each patch of footpath is (CROWD), and the extra people in an over-full one moved on out of sight
    if ((this._occT = (this._occT ?? 0) - dtStep) <= 0) {
      this._occT = CROWD.every;
      this._occRefresh();
      if (o.thin !== false && player && !this.sharedOn) {   // (online nobody is moved on: the schedule says who is where)
        const view = player.viewX !== undefined ? (this._view ||= { x: 0, z: 0 }) : null;
        if (view) { view.x = player.viewX; view.z = player.viewZ; }
        this._thin(px, pz, view);
      }
    }
    // the player on foot, for the walkers to step round (_avoid); on a Lime or an e-bike too, not in a car
    const PL = this._plA || (this._plA = { x: 0, z: 0, vx: 0, vz: 0, speed: 0 });
    if (player && !player.driving && !(player.down > 0) && Number.isFinite(player.x)) {
      PL.x = player.x; PL.z = player.z; PL.vx = player.vx || 0; PL.vz = player.vz || 0; PL.speed = Math.hypot(PL.vx, PL.vz); PL.ride = !!player.riding; this._pl = PL;
    } else this._pl = null;
    if (o.avoid) this._avoid(px, pz, dtStep);
    this._sharedPres = this.sharedOn && performance.now() - (this.sharedPresented || -1e9) < 250;   // (src/multiplayer/walkers.js present ran lately: it eases the step aside)
    for (const p of this.list) {
      if (p._rest) {                  // (REST: this step's time is theirs on the next one; shown, so main.js cullPeople sees them
        p.restDt = (p.restDt || 0) + dtStep;   //  come into view this frame, not on their next step - unless out past hideDist)
        p.h.root.visible = Math.abs(p.x - px) <= o.hideDist && Math.abs(p.z - pz) <= o.hideDist;
        // (a shared walker resting this step is still DRAWN where the room's schedule has it, every displayed frame:
        //  src/multiplayer/walkers.js present() places the body; its pose waits for the batch as anyone's)
        continue;
      }
      const dt = dtStep + (p.restDt || 0); p.restDt = 0;
      if (p.shared) {                 // a shared walker (online): drawn where the schedule has them, unless something touched them
        if (p.ctrl || p.down > 0 || p.upT > 0 || p.talk || p.nav || p.wade || p.h?.rag || (p.mode !== 'roam' && p.mode !== 'shared')) { try { this.onSharedTouched?.(p); } catch (err) { console.warn('shared walker touched', err); } }
        if (p.shared) { this._sharedStep(p, dt, px, pz); continue; }
      }
      if (p.ctrl) continue;           // src/combat.js owns them while they fight (position, heading, animation)
      if (p.down > 0) {               // canned fall, or a ragdoll (src/ragdoll.js) drives the body and resets this
        p.down -= dt;
        p.h.update(dt, 0, 'down');
        if (p.down <= 0) this._getUp(p);                       // (the canned fall: up with the GetUp clip, not a pop)
        continue;
      }
      if (p.upT > 0) { this._gettingUp(p, dt, px, pz); continue; }
      const ddx = p.x - px, ddz = p.z - pz;
      if (ddx * ddx + ddz * ddz > rec2 && !p.npcIdentity?.persistent && !p.adopted) {   // (adopted online: theirs until retired - src/multiplayer/walkers.js)
        const view = player && player.viewX !== undefined ? (this._view ||= { x: 0, z: 0 }) : null;
        if (view) { view.x = player.viewX; view.z = player.viewZ; }
        let spot = this._spotNear(px, pz, o.spawnMin, o.spawnMax, o.visMin, view);
        if (!spot) { const n = this._nodeNear(px, pz, o.spawnMin, o.spawnMax, o.visMin, view); if (n >= 0) { const N = net.nodes[n], ei = N.adj.find(i => !net.edges[i].cross && !this.indoor[i]); if (ei !== undefined) spot = { ei, from: n, t: 0.5 }; } }
        if (spot) this._relocate(p, spot);
      }
      const far = Math.abs(p.x - px) > o.hideDist || Math.abs(p.z - pz) > o.hideDist;
      p.h.root.visible = !far;
      const ox = p.x, oz = p.z;
      // in the water (shoved in, thrown off a bridge): out of it before anything else
      // (moved by something else since their own last step - a shove, a fight, a fall: checked now; walking: now and then)
      const moved = Math.abs(p.x - p.lx) + Math.abs(p.z - p.lz) > 0.02;
      if (!p.wade && p.mode !== 'sit' && (moved || ((this._frame + p.seq) & (far ? 7 : 3)) === 0) && this._wetCore(p.x, p.z)) {
        // walking their footpath and in the water where their own last step put them (not shoved, not moved by
        // anything else): that edge runs through it after all, and nobody walks it again
        if (!far && !moved && (p.mode === 'roam' || p.mode === 'nav') && !p.rejoin && !p.waiting && !p.nav?.leg) this._dropEdge(p.edge);
        if (far) this._dryOut(p); else this._startWade(p);
      }
      if (p.wade) { this._wadeUpdate(p, dt, far, ox, oz); continue; }
      if (p.mode === 'sit') {
        if (p.talk && p.h) { const f = p.talk.face; p.h.lookYaw = f ? wrap(Math.atan2(f.x - p.x, f.z - p.z) - p.heading) + (p.talk.aside || 0) : 0; }   // (seated: the head turns)
        this._sitUpdate(p, dt, far); continue;
      }
      if (p.talk) { this._talkStand(p, dt, far, ox, oz); continue; }   // stopped to talk (talkHold)
      if (p.mode === 'hold') {        // standing still: waiting, arrived, met someone
        if (p.coast > 0.02 && dt > 0) {                  // (the last step of the walk they were stopped in)
          const st = p.coast * dt, nx = p.x + Math.sin(p.heading) * st, nz = p.z + Math.cos(p.heading) * st;
          if (this._standOk(nx, nz)) { p.x = nx; p.z = nz; } else p.coast = 0;
          p.coast = Math.max(0, p.coast - MOVE.stop * dt);
        } else p.coast = 0;
        const face = p.holdFace ? Math.atan2(p.holdFace.x - p.x, p.holdFace.z - p.z) : (p.holdH ?? p.heading);
        this._finish(p, dt, far, ox, oz, face, 1);
        continue;
      }
      let e = net.edges[p.edge];
      p.scared = Math.max(0, p.scared - dt);
      let spd = p.speed * (p.scared > 0 ? 2.8 : 1) * (p.yieldK || 1);
      if (p.briskT > 0) { p.briskT -= dt; if (!(p.scared > 0)) spd *= p.brisk || 1.3; }   // walking off (src/cityai.js leave)
      if (p.limp > 0) { p.limp -= dt; spd = p.speed * 0.45; }
      if (p.folV < spd) spd = p.folV;                         // (someone in their way: _avoid)
      const nav = p.nav && p.nav.state === 'moving' ? p.nav : null;
      if (nav && p.navPause) {        // waiting on the way (an escort letting someone catch up): the route is kept
        const f = p.navPause;
        nav.bestT = this.clock; p.v = 0;
        this._finish(p, dt, far, ox, oz, f.x !== undefined ? Math.atan2(f.x - p.x, f.z - p.z) : p.heading, 1);
        continue;
      }
      if (nav && nav.needReplan && !this._replan(p, 'knocked_off_route')) continue;
      if (nav && nav.leg) {           // the last few metres off the graph, straight to the spot, slowing to a stop on it
        // (the straight leg was checked from the route's end node: from where their keep-left put them it could clip a
        // wall or a building corner, so then they step onto that node first)
        if (nav.legVia === undefined) { const K = net.nodes[p.to]; nav.legVia = !far && K && !this._legClear(p.x, p.z, nav.goal.x, nav.goal.z) && Math.hypot(K.x - p.x, K.z - p.z) > 0.15 ? { x: K.x, z: K.z } : null; }
        const via = nav.legVia, g = via || nav.goal, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz);
        if (via && d < 0.15) nav.legVia = null;
        const cap = via ? Infinity : Math.sqrt(1.6 * MOVE.dec * d) + 0.05;   // (0.8 dec: room to follow it)
        this._pace(p, Math.min(spd * this._turnFactor(p, dx, dz), cap), dt);
        if (d > 1e-3) { const st = Math.min(d, p.v * dt); p.x += dx / d * st; p.z += dz / d * st; }
        // (never through something solid on the way: slid round it)
        if (!far && this.col?.resolve && this._wall(p.x, p.z)) { _R.x = p.x; _R.z = p.z; this.col.resolve(_R, 0.25, this.W.groundY(p.x, p.z)); p.x = _R.x; p.z = _R.z; }
        if (!this._arriveCheck(p)) this._progress(p, dt, spd);
        this._finish(p, dt, far, ox, oz, d > 0.05 ? null : p.heading);
        continue;
      }
      if (p.waiting) {
        p.waitT += dt;
        const sig = !!e.cross?.sig;
        const allow = sig ? RN.walkState(e.cross.j, e.cross.g, time) === 'G' : true;
        if (allow && (p.gapT -= dt) <= 0) { p.gapOk = this._gap(p, e); p.gapT = 0.2; }
        const dec = crossingDecision({ alreadyCrossing: false, signalAllowsEntry: allow, hasSafeGap: allow && p.gapOk,
          waitedTooLong: p.waitT > waitLimit(sig, p.scared > 0) });
        if (dec === 'enter') { p.waiting = false; p.gapOk = false; this.stats.crossings++; if (sig) this.stats.signalCrossings++; }
        else if (dec === 'seek_alternative') { this._seekAlternative(p, e); e = net.edges[p.edge]; if (p.mode === 'hold') continue; spd = 0; }
        else spd = 0;
      }
      if (!p.waiting) {
        // the pace: eased toward what they want (slower through a sharp turn, easing to a stop at the end of a route)
        const len0 = e.len || 1, A0 = net.nodes[p.from], B0 = net.nodes[p.to];
        let target = spd * this._turnFactor(p, B0.x - A0.x, B0.z - A0.z);
        if (nav) target = Math.min(target, this._arriveCap(p));
        this._pace(p, target, dt);
        // a crossing ahead they'll have to wait at: they stop where they'd stand, back from the kerb, instead of walking
        // up to it and stepping back
        if (!far && !e.cross && p.kerbChk !== p.edge && this._kerbStop(p, e, dt)) e = net.edges[p.edge];
        if (!p.waiting) {
          p.t += p.v * dt / len0;
          let guard = 0;
          while (p.t >= 1 && guard++ < 4) {
            if (p.nav && p.nav.state === 'moving' && p.nav.k >= p.nav.path.length) {     // at the end of the route: the
              p.legCarry = (p.t - 1) * (e.len || 1);            // last straight steps to the exact spot (from wherever on
              p.t = 1;                                          // the footpath their keep-left put them), starting with
              p.nav.leg = true;                                 // what's left of this frame's
              break;
            }
            const over = (p.t - 1) * (e.len || 1);
            const next = this._choose(p);
            if (next < 0) { p.t = 1; break; }                   // off their planned route: replanned next frame
            const ne = net.edges[next];
            const g0 = p.g;                                     // (this edge's offset at its far end: the next bend's start)
            p.pA = g0 && g0.edge === p.edge && g0.from === p.from ? (p.pA0 || (p.pA0 = { x: 0, z: 0 })) : null;
            if (p.pA) { p.pA.x = g0.ax; p.pA.z = g0.az; }
            const rev = next === p.edge;
            p.prevE = p.edge; p.from = p.to; p.to = ne.a === p.from ? ne.b : ne.a; p.edge = next;
            p.t = 0; p.nextFor = -1; p.kerbChk = -1;
            if (rev) this._reversed(p);                         // (a dead end: back the way they came)
            // stepping off the kerb onto a crossing: check the lights / the traffic first (clear now: straight over, in
            // their stride; otherwise they stop at the kerb and wait)
            if (ne.cross && !(e.cross && e.cross.way === ne.cross.way)) {
              const sig = !!ne.cross.sig, allow = sig ? RN.walkState(ne.cross.j, ne.cross.g, time) === 'G' : true;
              if (allow && this._gap(p, ne)) {
                this.stats.crossings++; if (sig) this.stats.signalCrossings++;
                e = ne; p.t = over / (e.len || 1);
                continue;
              }
              p.waiting = true; p.waitT = 0; p.gapT = 0; p.gapOk = false;
              e = ne;
              break;
            }
            e = ne;
            p.t = over / (e.len || 1);
          }
        }
      }
      if (p.mode === 'hold') {        // arrived on the graph this frame
        this._finish(p, dt, far, ox, oz, p.heading, 1);
        continue;
      }
      let face = null, kind = 0;
      if (p.waiting) {         // stand back from the kerb, spread along it, facing the road (looking both ways)
        const A = net.nodes[p.from], B = net.nodes[p.to], l = e.len || 1;
        const ux = (B.x - A.x) / l, uz = (B.z - A.z) / l;
        const S = this._kerbSpot(p, A, ux, uz, _P);
        const mx = S.x - p.x, mz = S.z - p.z, md = Math.hypot(mx, mz);
        this._pace(p, md > 0.04 ? Math.min(p.speed * 0.9, Math.sqrt(2 * MOVE.dec * md)) : 0, dt);
        if (md > 0.04) { this._stepDry(p, mx / md, mz / md, Math.min(md, p.v * dt), _M); p.x = _M.x; p.z = _M.z; } else p.v = 0;
        face = md > 1.0 ? null : Math.atan2(ux, uz); kind = 2;
      } else if (far) this._posFar(p);                     // (out of view: just their place on the path)
      else {
        this._pos(p, dt);
        if (p.legCarry > 0 && p.nav?.leg && this._legClear(p.x, p.z, p.nav.goal.x, p.nav.goal.z)) {   // (onto the last leg mid-step: the rest of the step along it)
          const g = p.nav.goal, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz);
          if (d > 1e-3) { const st = Math.min(d, p.legCarry); p.x += dx / d * st; p.z += dz / d * st; }
        }
        p.legCarry = 0;
      }
      if (p.nav && p.nav.state === 'moving' && !this._arriveCheck(p)) this._progress(p, dt, p.waiting ? 0 : spd);
      // never right on top of the player (never into a wall or the water; not counted as a step of their own). This was a
      // 1.2 m bubble every walker was pushed out to each frame - the invisible force field: nobody came within ~0.6 m of
      // touching you. Stepping round you is _avoid's (PERSONAL), touching is src/bodies.js's; this only catches a body
      // dead on yours (PERSONAL.overlap: inside where any two torsos meet) where bodies.js doesn't run (the Node tests)
      let sx = 0, sz = 0;
      if (player) {
        const ax = p.x - player.x, az = p.z - player.z, d = Math.hypot(ax, az), R = PERSONAL.overlap;
        if (d < R && d > 0.01) {
          const nx = p.x + ax / d * (R - d), nz = p.z + az / d * (R - d);
          if (this._standOk(nx, nz)) { sx = nx - p.x; sz = nz - p.z; p.x = nx; p.z = nz; }
        }
      }
      this._finish(p, dt, far, ox + sx, oz + sz, face, kind);
    }
  }
  // where someone waiting at crossing edge (from A, direction u) stands: back from the kerb, spread along it, on the
  // footpath (never the carriageway, the water or a wall); where they are when there's nowhere better
  _kerbSpot(p, A, ux, uz, out) {
    let back = p.back;
    for (let q = 0; q < 6; q++, back += 0.6) {
      const tx = A.x - ux * back + uz * p.jit, tz = A.z - uz * back - ux * p.jit;
      const c = this.W.surfaceAt(tx, tz);
      if (c === 2 || c === 8) continue;
      if (this.W.walkable(tx, tz) && !this._wet(tx, tz) && !this._wall(tx, tz)) { out.x = tx; out.z = tz; return out; }
    }
    out.x = p.x; out.z = p.z;
    return out;
  }
  // walking up to a crossing they can't go straight over (lights against them, traffic): they stop where they'll stand
  // to wait - the crossing becomes their edge, waiting - rather than walking up to the kerb and stepping back. true: done
  _kerbStop(p, e, dt) {
    const net = this.net, len = e.len || 1;
    if (p.kerbFor !== p.edge || p.kerbFrom !== p.from) {     // once an edge: where along it they'd stop for a crossing at its end
      p.kerbFor = p.edge; p.kerbFrom = p.from; p.kerbS = Infinity;
      const next = this._next(p), ne = next >= 0 ? net.edges[next] : null;
      if (ne?.cross) {
        const A = net.nodes[p.from], K = net.nodes[p.to], C = net.nodes[ne.a === p.to ? ne.b : ne.a];
        const ux = (K.x - A.x) / len, uz = (K.z - A.z) / len, cl = ne.len || 1, cx = (C.x - K.x) / cl, cz = (C.z - K.z) / cl;
        const S = this._kerbSpot(p, K, cx, cz, _M);
        const sS = (S.x - A.x) * ux + (S.z - A.z) * uz;      // where that is along this edge
        if (sS < len - 0.3) p.kerbS = sS;                     // (beside the kerb node: they walk up to it as usual)
      }
      if (p.kerbS === Infinity) { p.kerbChk = p.edge; return false; }
    }
    if (p.t * len + p.v * dt < p.kerbS) return false;         // not there yet
    p.kerbChk = p.edge;
    const next = this._next(p), ne = next >= 0 ? net.edges[next] : null;
    if (!ne?.cross) return false;
    const sig = !!ne.cross.sig, allow = sig ? this.RN.walkState(ne.cross.j, ne.cross.g, this._time ?? this.clock) === 'G' : true;
    if (allow && this._gapAB(p, p.to, ne.a === p.to ? ne.b : ne.a, ne)) return false;   // clear: straight over
    const nav = p.nav && p.nav.state === 'moving' ? p.nav : null;
    if (nav && this._choose(p) !== next) return false;       // (a route: its bookkeeping, the same edge)
    p.pA = null; p.prevE = p.edge; p.from = p.to; p.to = ne.a === p.from ? ne.b : ne.a; p.edge = next;
    p.t = 0; p.nextFor = -1; p.waiting = true; p.waitT = 0; p.gapT = 0; p.gapOk = false;
    this.stats.kerbStops++;
    return true;
  }
  // getting closer to the end of the route? (waiting at a crossing or standing because someone holds them doesn't count)
  _progress(p, dt, spd) {
    const nav = p.nav;
    if (!nav || nav.state !== 'moving') return;
    if (p.waiting || !(p.speed > 0) || spd <= 0) { nav.bestT = this.clock; return; }
    const r = this._remaining(p);
    if (r < nav.best - 0.5) { nav.best = r; nav.bestT = this.clock; return; }
    if (this.clock - nav.bestT > NAV.stall) { nav.best = Infinity; nav.bestT = this.clock; this._replan(p, 'stalled'); }
  }
  /** a frame was displayed (main.js presentFrame): batched walkers run at most once between two of these */
  presented() { this._pf = (this._pf || 0) + 1; }
  // ------------------------------------------------------------------ online: the shared walkers (src/multiplayer/walkers.js)
  // In an online room this crowd has no population of its own: everyone on foot is a shared walker, computed the same on
  // every screen (src/sim/walkers.js), drawn here through the same bodies, crowd and culling - p.shared = their id, their
  // place set by the presenter each frame (p.wx / p.wz / p.wh, p.wstate). Anything that touches one (a punch, a car, a
  // talk, a ragdoll: p.ctrl / p.down / p.talk / p.nav ... set by the solo code) hands them to onSharedTouched(p) first:
  // the presenter detaches them (src/multiplayer/walkers.js) and they walk on as an ordinary pedestrian of this screen's
  // (p.adopted = their id), relayed to the others. The solo people are put away meanwhile (asleep: no rig held) and come
  // back - new people round you - when the room is left.
  /** online: the solo crowd put away, nobody spawned or moved on (the presenter fills the list) */
  enterShared() {
    if (this.sharedOn) return;
    this.sharedOn = true; this._soloN = this.list.length;
    this._pool ||= [];
    for (const p of this.list.slice()) this._toPool(p);
    this.list.length = 0;
  }
  /** back to solo: the shared and adopted people go, the solo crowd comes back round (x, z) */
  leaveShared(x, z) {
    if (!this.sharedOn) return;
    this.sharedOn = false;
    for (const p of this.list.slice()) this._toPool(p);
    this.list.length = 0;
    if (Number.isFinite(x)) this.center = { x, z };
    for (let k = 0; k < (this._soloN || 0); k++) { const h = this._poolTake(); this.spawn(undefined, h ? { h } : {}); if (h) { h.dress(this._look(this.net.nodes[this.list[this.list.length - 1].from])); } }
  }
  /** a body for shared walker `id` in `look` at (x, z): a pooled one re-dressed, or a new one -> p */
  /** 1/s: how fast a shared walker's step aside is eased (src/multiplayer/walkers.js present eases it, once a displayed frame) */
  get sharedEase() { return SHARED_STEP.ease; }
  takeShared(id, look, x, z, heading) {
    const h = this._poolTake();
    if (h) h.dress(look);
    const k = this._nearestNode(x, z, 3);
    const p = this.spawn(k >= 0 ? k : undefined, h ? { h, look } : { look });
    p.shared = id; p.mode = 'shared'; p.adopted = 0;
    p.x = p.wx = x; p.z = p.wz = z; p.heading = p.wh = heading; p.wstate = 0; p.wv = 0; p.avx = 0; p.avz = 0; p.atx = 0; p.atz = 0; p.lx = x; p.lz = z;
    if (p.h) { p.h.root.visible = true; p.h.setPos(x, this.W.groundY(x, z), z, heading); }
    return p;
  }
  /** shared walker p is gone from this screen (out of reach, their life over, retired): the body back to the pool */
  dropShared(p) {
    const i = this.list.indexOf(p); if (i >= 0) { this.list[i] = this.list[this.list.length - 1]; this.list.pop(); }
    this._toPool(p);
  }
  /** shared walker p is this screen's to run from here (detached): an ordinary pedestrian on the footway graph, where they stand */
  adopt(p) {
    if (!p.shared) return p;
    p.adopted = p.shared; p.shared = 0;
    if (p.mode === 'shared') p.mode = 'roam';
    p.speed = Math.max(1.1, Math.min(1.6, p.wv || 1.3)); p.v = p.wstate ? 0 : p.speed;
    if (!(p.down > 0) && !p.h?.rag && !p.ctrl) this._snapToGraph(p);
    return p;
  }
  // a shared walker's step: their canonical place, a cosmetic step aside for your body (at most PERSONAL_SHARED.max,
  // eased), and the body posed by the same _finish as anyone's (turning at a human rate, glances while they stand)
  _sharedStep(p, dt, px, pz) {
    const S = SHARED_STEP, ox = p.x, oz = p.z;
    let ax = 0, az = 0;
    // (aside for EVERY player's body, not only this screen's: online.js gives sharedBodies - you and the others as drawn
    //  here - so both screens step the walker aside for both of you alike; aside for your body only, a walker passing the
    //  other player was 0.37 m apart on two screens. The nearest body that is in their room decides)
    const PL = this._pl, SB = this.sharedBodies;
    let best = S.room;
    const aside = (bx, bz) => { const dx = p.wx - bx, dz = p.wz - bz, d = Math.sqrt(dx * dx + dz * dz); if (d < best && d > 1e-3) { best = d; const k = Math.min(S.max, S.room - d) / d; ax = dx * k; az = dz * k; } };
    if (SB && SB.n) { for (let i = 0; i < SB.n; i++) aside(SB.x[i], SB.z[i]); }
    else if (PL) aside(PL.x, PL.z);
    // (the step aside eased over the displayed frames' real time, in src/multiplayer/walkers.js present - eased here on
    //  the room's 30 Hz steps, a 48 fps screen moved it on two frames of three and the walker passing you wobbled; here
    //  only the aim. With no frame presented - a hidden tab - it is eased here, on the step)
    p.atx = ax; p.atz = az;
    if (!this._sharedPres) { const e = 1 - Math.exp(-S.ease * dt); p.avx += (ax - p.avx) * e; p.avz += (az - p.avz) * e; }
    p.x = p.wx + p.avx; p.z = p.wz + p.avz;
    const far = Math.abs(p.x - px) > this.o.hideDist || Math.abs(p.z - pz) > this.o.hideDist;
    if (p.h) p.h.root.visible = !far;
    const standing = p.wstate !== 0;
    this._finish(p, dt, far, ox, oz, standing ? p.wh : null, standing ? (p.wstate === 1 ? 2 : 1) : 0);
    if (!standing) p.v = p.wv;
  }
  _toPool(p) {
    try { this.onRecycle?.(p); } catch (err) { console.warn('peds onRecycle', err); }
    p.shared = 0; p.adopted = 0;
    const h = p.h; p.h = null;
    if (!h) return;
    const pool = this._pool ||= [];
    if (h.rag || pool.length >= POOL_MAX || !h.sleep || (!h.asleep && !h.sleep())) { try { h.dispose(); } catch { /* */ } return; }
    pool.push(h);
  }
  _poolTake() {
    const pool = this._pool; if (!pool || !pool.length) return null;
    const h = pool.pop();
    if (h.asleep && !h.wake(!!this.o.crowd)) { try { h.dispose(); } catch { /* */ } return null; }
    return h;
  }
  scare(x, z, r) {
    // (the walkers' own seeded sequence for the glances, rng2, not Math.random: a seeded crowd stays the same run to run)
    for (const p of this.list) if (Math.hypot(p.x - x, p.z - z) < r) p.scared = 5 + this.rng2() * 3;
  }
}
