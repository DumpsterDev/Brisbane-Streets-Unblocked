// The people riding round the streets (src/streetlife/*): grown-ups on Limes and kids on e-bikes.
//   LIME RIDERS  a few (4-6 by day, 2 at night) on the footways, shared paths and cycleways near you, 15-25 km/h,
//                weaving round walkers, ringing the bell, waiting at crossings (careless ones barely look), turning at
//                bends, and after a ride of a minute or two pulling up at a Lime spot and walking off. About one in five
//                rides badly: faster, through the Mall at the geofence crawl, two-up on one Lime.
//   KIDS         twos and threes of teenagers on fat-tyre e-bikes (1-2 groups from the afternoon), on the road (the kerb
//                lanes: they run the odd red) at 25-32 km/h, hopping up onto the footpath for a bit, cutting straight
//                across the road, wheelies; the group follows its leader's own track, so nobody leaves the ground the
//                leader rode. Kid groups taking over an intersection: src/streetlife/takeover.js (uses spawnKid()).
// Everyone is a Human (src/people.js: no shadow, a blob; posed on the 'Ride' clip on the vehicle, walking when off it)
// on an instanced vehicle (src/streetlife/vehicles.js), moved by src/streetlife/ridenet.js. They count against the
// people budget (BUDGET), are hidden and not animated when out of view or past SHOW m, and live 55-175 m round you:
// spawned out of sight, recycled past DESPAWN.
// Falls: a car, the player or another rider knocks them off -> src/ragdoll.js (the rider's own momentum, or the car's),
// then up, back to the vehicle, on again. Riders hitting pedestrians: src/streetlife/crash.js (ctx.crash).
import * as THREE from '../../vendor/three/three.module.js';
import { Human } from '../people.js';
import { crowdLook } from '../crowdlook.js';
import { Ragdolls } from '../ragdoll.js';
import { StreetLines } from '../streetlines.js';
import { steer, startPath, startOnEdge, stepPath, startLane, stepLane, stepLeg, stepCircle, stepStop, wrapA, F } from './ridenet.js';
import { LIME, EBIKE, EBIKE_D, KID_FRAMES, poseMatrix, riderPose } from './vehicles.js';
import { wearMxHelmet, unwearMxHelmet } from '../mxhelmet.js';
import { ACTIVE, simState, tier as simTier, maxOwed } from '../simlod.js';
import { sight } from '../sight.js';
import { BIKE_FITS, seatState, seatOn, stopLean, unseat } from '../bikeseat.js';

export const BUDGET = { limes: [2, 6], kidGroups: [0, 2], people: 24 };   // (night, day); people: all riders + passengers at once
// Riders off screen and away from you (Manhattan `near` m) step on every `every`-th step, with the skipped time (at most
// `max` s): the same ride at a third of the cost (like the crowd, src/osm/peds.js REST). on = false: every step.
export const RIDER_REST = { on: true, every: 3, max: 0.05, near: 40 };
// ctx.simLod (on by default, every device): calm riders out of view batched by distance (src/simlod.js); in view every
// step at any distance (reduced 0). At 15 steps a second beyond ~60 m the kids' e-bikes moved in visible jerks while the
// delivery riders (no sim LOD) rode smoothly - the owner's "laggy, like low frame" (map fault f0057). A rider costs
// little and at most BUDGET.people are about.
export const RIDER_SIMLOD = Object.freeze({ activeIn: 60, activeOut: 75, proxyIn: 130, proxyOut: 150, reduced: 0, reducedHidden: 0.2, proxy: 0.3, dwell: 1.5, ttc: 3, hiddenNear: 25 });
const SHOW = 125, DESPAWN = 175, SPAWN_MIN = 55, SPAWN_MAX = 140, SPAWN_HIDDEN = 105;
// f0034: a rider on the bike against a car's box (carBodies): the bike a capsule (half length, radius, m); crash: m/s of
// closing speed into the car past which the rider comes off; STATIC_NEAR: m from you the standing cars are gathered
export const RIDER_BODY = Object.freeze({ kidHL: 0.55, limeHL: 0.38, r: 0.3, crash: 3.8 });
const STATIC_NEAR = 110;
const CAPS = [0x1a1a1a, 0x1f2a44, 0xffffff, 0x7a1f3d, 0xc62828, 0x2f5fa5];
const HOODS = [0x1a1a1a, 0x2b2b2b, 0x3a3d42, 0x1f2a44, 0x55603f];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const _P = new THREE.Vector3(), _Q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0), _M = new THREE.Matrix4();
/** a rider's vehicle scale: their body scale (a kid of 0.9 has a bike of 0.9, so hands meet the bars and feet the
 *  pedals), clamped to the crowd's range */
export function vehicleScale(a) { return clamp(a.h?.sitScale || 1, 0.8, 1.15); }

// ---------------------------------------------------------------- online: this screen's riders relayed (kind rider)
// (sync-world, 2026-10-30) A rider is run by the screen that owns its area and relayed to the others as NPC kind rider
// (src/main.js registerOnlineNpcs); the record's state byte: the bike in bits 0-1 (src/sim/net.js RIDER_BIKE: 0 a Lime,
// 1 a kid's e-bike; 2 is a delivery rider's, src/delivery.js), the kid's frame colour (KID_FRAMES) in bits 2-5, a
// pillion on the back of a Lime (no vehicle of their own) bit 6, a takeover's kid bit 7. The record's x, z: where the
// vehicle is (a pillion: where they are); y: the root on the deck / saddle.
export const RIDER_NET = Object.freeze({ kid: 1, pillion: 64, takeover: 128 });
/** the relay's state byte of rider (or pillion) o */
export function riderNetState(o) {
  const a = o.of || o;
  return ((a.kind === 'kid' ? 1 : 0) | ((Math.max(0, KID_FRAMES.indexOf(a.color)) & 15) << 2) | (o.of ? 64 : 0) | (a.takeover ? 128 : 0)) & 255;
}
/** the relay's pose of rider (or pillion) o -> out { x, y, z, heading, anim (5 ride, 4 down, 0 on foot), speed, state }; gy(x, z) the ground */
export function riderNetPose(o, out, gy) {
  const a = o.of || o, pil = !!o.of, sc = vehicleScale(a);
  const on = a.state === 'ride' && (!pil || o.state === 'ride'), down = (pil ? o.state === 'fallen' : a.state === 'fallen') || !!o.h?.rag;
  // (resting - RIDER_REST / the sim LOD, update(): the sim state only moves when the rider is stepped, every 0.2-0.3 s out of
  //  its owner's view, while draw() carries it on at how it last moved (a.mvx / mvz x restDt). The relay sent the sim state,
  //  so the others got a record that stood still then leapt - up to 2.4 m at 8 m/s - and the same record twice is dropped as
  //  a duplicate (npcs.js push): the relay carries it on as draw() does - AUDIT_2026-11-02 section 5.2)
  const rk = a.state === 'ride' && a.restDt > 0 ? a.restDt : 0, ax = a.x + (rk ? (a.mvx || 0) * rk : 0), az = a.z + (rk ? (a.mvz || 0) * rk : 0);
  let x = pil ? o.x : ax, z = pil ? o.z : az;
  if (o.h?.rag) { x = o.h.root.position.x; z = o.h.root.position.z; }   // (knocked off: where the body lies - src/ragdoll.js)
  if (pil && on) { const k = LIME.pillionZ * sc; x = ax + Math.sin(a.heading) * k; z = az + Math.cos(a.heading) * k; }
  out.x = x; out.z = z; out.y = gy(x, z) + (on ? (a.kind === 'kid' ? EBIKE.seatY : LIME.seatY) * sc : 0);
  out.heading = on ? a.heading + (a.slip || 0) : (o.heading ?? a.heading);
  out.anim = down ? 4 : on ? 5 : 0;
  out.speed = on ? Math.abs(a.v || 0) : a.state === 'stand' || down ? 0 : Math.abs(a.v || 0);
  out.state = riderNetState(o); out.flags = 0;
  return out;
}
/** another screen's street rider's seat state (a kid's bike: the kids' fit; a Lime: stood on the deck - null) */
export function relayRiderSeat(state) { return (state & 3) === 1 && !(state & 64) ? seatState(BIKE_FITS.kid) : null; }
/** pose another screen's street rider h on the vehicle b (its root: a Lime or a kid's e-bike) this frame, before
 *  h.update(dt, 0, 'ride'): x, y, z the record's (the vehicle; y the root on the deck / saddle), ry the heading */
export function seatRelayStreetRider(h, b, S, state, v, dt, x, y, z, ry) {
  const s = clamp(h.sitScale || 1, 0.8, 1.15), kid = (state & 3) === 1;
  if (kid) {
    if (b.s !== s) { b.s = s; b.root.userData.body.scale.setScalar(s); }
    seatOn(h, S, s / (h.body.scale.y || 1), 0, v, dt);
    b.root.position.set(x, y - EBIKE.seatY * s, z); b.root.rotation.set(0, ry, 0);
    const u = b.root.userData.frame.material.userData.uCrank; if (u) u.value = S.posed || 0;
  } else {
    unseat(h);
    if (b.s !== s) { b.s = s; b.root.scale.set(LIME.scale[0] * s, LIME.scale[1] * s, LIME.scale[2] * s); }
    const k = LIME.seatZ * s; h.setPos(x + Math.sin(ry) * k, y, z + Math.cos(ry) * k, ry);   // (stood on the deck, behind the vehicle's middle)
    b.root.position.set(x, y - LIME.seatY * s, z); b.root.rotation.set(0, ry, 0);
  }
}

export function createRiders(ctx, R, fleets) {
  const { scene, player, W, RN, sfx } = ctx;
  const rng = ctx.rng || Math.random;
  const pick = a => a[Math.floor(rng() * a.length) % a.length];
  const rnd = (a, b) => a + rng() * (b - a);
  const agents = [], parked = [], groups = [];
  const pool = { adult: [], kid: [] };
  const hitLog = [];
  const stats = { rests: 0, spawned: 0, recycled: 0, falls: 0, carHits: 0, aiPedHits: 0, nearMiss: 0, docked: 0, wheelies: 0, hops: 0, cuts: 0, bells: 0, blockedSteps: 0, riderCrashes: 0, playerHits: 0 };
  let seq = 0, spawnT = 0, aiCrashT = -999;
  const now = () => ctx.time();
  // (online, sync-world 2026-10-30: the riders of a 128 m area are its owner's - the room's OWNERS, ctx.owns - and relayed
  //  to the others as NPC kind rider (main.js registerOnlineNpcs): a screen spawns none where another player owns the
  //  ground, and lets one of its own go once it rides into such an area - out of sight, or after 2 s in view)
  const mine = (x, z) => !ctx.owns || ctx.owns(x, z);

  // ---------------------------------------------------------------- who they are
  function adultLook() {
    const hour = ctx.hour();
    const L = crowdLook({ hour, arch: pick(['casual', 'casual', 'casual', 'office', 'student', 'tourist', 'active', 'backpacker', 'gym']) }, rng);
    L.guitar = false; L.bottle = false; L.lanyard = false;
    return L;
  }
  function kidLook(street = false) {   // (street: never the school uniform - the crew, src/missions/m_crew.js)
    const hour = ctx.hour();
    const school = !street && rng() < (hour > 14.9 && hour < 17.6 ? 0.55 : 0.12);
    const L = crowdLook({ hour, arch: school ? 'school' : 'casual' }, rng);
    if (!school) {
      L.height = rnd(0.86, 0.97); L.age = Math.round(rnd(13, 17)); L.beard = false; L.build = 'slim';
      if (L.hair === undefined) L.hair = 0x2a1d14;
      // the e-bike kid look (the owner's reference model, 2026-10-25: four kids in black full-face MX helmets, black
      // backpacks, plain tees - pink / black / white / grey - or a black hoodie, grey or denim or black shorts, white socks
      // and runners). The helmet is a mesh on the head bone (src/mxhelmet.js, L.mx): no cap, no hood up under it.
      if (rng() < 0.72) { L.shirt = pick([0xe8c9cc, 0x161616, 0xf2f2f2, 0xb9bcc2, 0x161616]); L.sleeves = 'short'; L.neck = undefined; }
      else { L.shirt = 0x141414; L.sleeves = 'long'; L.neck = undefined; }
      const bot = rng();
      if (bot < 0.4) { L.pants = pick([0xa9adb3, 0x9a9ea4]); L.cut = 'knee'; }                                 // grey sweat shorts
      else if (bot < 0.72) { L.pants = pick([0x9fb6cf, 0x8aa4c4, 0xb8c9de]); L.lpat = 'denim'; L.cut = 'knee'; }   // light-wash denim shorts
      else { L.pants = 0x151515; L.cut = 'knee'; }                                                            // black shorts
      L.shoes = rng() < 0.75 ? 0xf4f4f4 : 0x161616; L.sneakers = L.shoes === 0x161616 ? 0x1a1a1a : 0xf7f7f7; L.socks = 0xf6f6f6; L.sockH = rnd(0.15, 0.24);
      L.hatType = null; L.hat = null; L.hood = null; L.sunnies = false; L.backpack = 0x141414; L.mx = true;
      L.dress = false; L.skirt = false;
    }
    L.kid = true; L.guitar = false; L.bottle = false; L.lanyard = false;
    // every e-bike kid wears the MX lid and the backpack, the school ones over the uniform (src/mxhelmet.js)
    L.mx = true; L.hatType = null; L.hat = null; L.hood = null; if (L.backpack == null) L.backpack = 0x141414;
    return L;
  }
  function human(kind, look) {
    const P = pool[kind === 'kid' ? 'kid' : 'adult'];
    let h = P.pop();
    if (h && !h.dress(look)) { h.dispose(); h = null; }        // (a body that can't be re-dressed goes for good)
    // (a pooled body starts its new rider clean: a gesture the last one was making when he left - frozen while it sat
    //  in the pool - played on with the new one's hand off the bars; tools/test_streetlife.mjs SL_SEED=6)
    if (h) h.resync?.();
    if (!h) { h = new Human(look, look.height ?? 1, false, ctx.crowd ? { crowd: true } : null); scene.add(h.root); }   // (the GPU crowd: no rig until near)
    if (look.mx) wearMxHelmet(h, look); else if (h._mx || h.onCrowd) unwearMxHelmet(h);   // (the kids' MX helmet, src/mxhelmet.js)
    h.root.visible = false; h.onScreen = false;
    return h;
  }
  const limbo = [];                                       // (Humans whose ragdoll hasn't let go yet: pooled once it has)
  function release(h, kind) {
    if (!h) return;
    if (h.rag) { limbo.push([h, kind]); return; }
    h.root.visible = false; h.phone?.(false); pool[kind === 'kid' ? 'kid' : 'adult'].push(h);
  }
  function drainLimbo() { for (let i = limbo.length - 1; i >= 0; i--) if (!limbo[i][0].rag) { const [h, k] = limbo[i]; limbo.splice(i, 1); release(h, k); } }
  // a few bodies of each made now, behind the loading screen (a new Human mid-game is a few ms; they're re-dressed per rider)
  for (let i = 0; i < (ctx.prewarm ?? 7); i++) {
    for (const kind of ['scooter', 'kid']) { const L = kind === 'kid' ? kidLook() : adultLook(), h = new Human(L, L.height ?? 1, false, ctx.crowd ? { crowd: true } : null); h.root.visible = false; scene.add(h.root); pool[kind === 'kid' ? 'kid' : 'adult'].push(h); }
  }
  // the shared rig budget (src/population.js): the bodies out riding, in limbo and waiting in the pool; a pooled body is
  // decorative (made again in a few ms when a rider needs it), so the budget lets those go first
  ctx.population?.register?.('streetRiders', {
    // (a body drawn by the GPU crowd has no rig: not counted - src/crowd)
    count: () => agents.reduce((n, a) => n + (a.h && !a.gone && !a.h.crowd ? 1 : 0) + (a.pillion?.h && !a.pillion.h.crowd ? 1 : 0), 0)
      + pool.adult.reduce((n, h) => n + (h.crowd ? 0 : 1), 0) + pool.kid.reduce((n, h) => n + (h.crowd ? 0 : 1), 0) + limbo.length,
    // (two of each kind always stay ready: letting the last ones go would only have them made again next spawn)
    entries: () => [...pool.adult.slice(2).map(h => ['adult', h]), ...pool.kid.slice(2).map(h => ['kid', h])].map(([k, h]) => ({ d: 1e6, prio: 0,
      release: () => { const P = pool[k], i = P.indexOf(h); if (i < 0) return false; P.splice(i, 1); h.dispose(); return true; } })),
  });
  const upFn = (ent) => { if (ent.state === 'fallen') { ent.state = 'recover'; ent.recT = 0; } };
  /** a new rider (kind 'scooter' | 'kid') at (x, z) heading h: not yet moving (the caller puts it on the network) */
  function makeAgent(kind, x, z, heading, o = {}) {
    const look = o.look || (kind === 'kid' ? kidLook() : adultLook());
    const a = {
      s: 0, id: ++seq, key: (kind === 'kid' ? 'slk_' : 'slr_') + seq, kind, look, h: human(kind, look), persona: kind === 'kid' ? 'kid' : null,
      x, z, heading, v: 0, yaw: 0, lean: 0, pitch: 0, wheelie: 0, mode: 'stop', state: 'ride', down: 0, limp: 0,
      cruise: kind === 'kid' ? rnd(7, 8.8) : rnd(4.2, 5.6), bad: !!o.bad, lat: 0, latT: kind === 'kid' ? 0.3 : rnd(0.4, 0.8),
      recent: [], blockT: 0, bellT: rnd(0, 2), lineT: rnd(3, 8), rideT: 0, rideLen: rnd(60, 150), age: 0, vis: false, gone: false,
      vx: x, vz: z, vh: heading, vFallen: false, vParked: false, vvx: 0, vvz: 0, vspin: 0, color: pick(KID_FRAMES), wheel: 0,
      group: null, slot: 0, side: 0, follow: null, trail: null, takeover: null, pillion: null, recT: 0, walkT: 0, nearT: 0, hitCd: 0,
      rng, ...o,
    };
    if (a.bad && kind === 'scooter') a.cruise = rnd(6.0, 6.9);
    if (kind === 'scooter' && a.bad && rng() < 0.45 && liveCount() < BUDGET.people - 1) {   // two-up on one Lime
      const pl = adultLook(); a.pillion = { look: pl, h: human('scooter', pl), x, z, heading, down: 0, state: 'ride', key: 'slp_' + seq, of: a };   // (of: the rider they're on the back of - the relay's pose)
    }
    agents.push(a);
    stats.spawned++;
    return a;
  }
  function removeAgent(a) {
    a.gone = true; a.state = 'gone';
    const i = agents.indexOf(a); if (i >= 0) agents.splice(i, 1);
    if (a.h.rag) a.down = 0;                               // (the ragdoll lets go next update: its owner left)
    if (a.pillion?.h.rag) a.pillion.down = 0;
    release(a.h, a.kind);
    if (a.pillion) { a.pillion.state = 'gone'; release(a.pillion.h, 'adult'); a.pillion = null; }
    if (a.group) { const g = a.group; g.members = g.members.filter(m => m !== a); if (g.leader === a) promote(g); }
  }
  const liveCount = () => agents.reduce((n, a) => n + 1 + (a.pillion ? 1 : 0), 0);
  const dist = o => Math.hypot(o.x - player.x, o.z - player.z);

  // ---------------------------------------------------------------- where they can appear: out of sight
  const _near = [];
  function hidden(x, z) {
    if (sight.ready) return !sight.seen(x, null, z, { r: 1.5, far: SPAWN_HIDDEN });   // (the camera's own view: src/sight.js)
    const dx = x - player.x, dz = z - player.z, d = Math.hypot(dx, dz);
    if (d > SPAWN_HIDDEN) return true;
    const vx = player.viewX ?? 0, vz = player.viewZ ?? 1;
    if ((dx * vx + dz * vz) / (d || 1) < -0.35 && d > 35) return true;   // behind the camera
    return !!RN.occluded?.(player.x, player.z, x, z);
  }
  function spawnLime() {
    const bad = rng() < 0.22;
    const nodes = R.nodesNear(player.x, player.z, SPAWN_MIN, SPAWN_MAX, k => R.nodeOk[k] === 1, _near);
    for (let t = 0; t < 14 && nodes.length; t++) {
      const k = nodes[Math.floor(rng() * nodes.length)], N = R.N[k];
      if (!mine(N.x, N.z) || !hidden(N.x, N.z) || agents.some(o => Math.abs(o.x - N.x) < 10 && Math.abs(o.z - N.z) < 10)) continue;
      if (!R.okSpot(N.x, N.z)) continue;
      const a = makeAgent('scooter', N.x, N.z, rng() * Math.PI * 2, { bad });
      if (!startPath(a, R, k, a.heading)) { removeAgent(a); continue; }
      const e = R.E[a.ei], B = R.N[a.to];
      a.heading = Math.atan2(B.x - N.x, B.z - N.z); a.v = a.cruise * 0.8;
      if (!a.bad && (R.flags[a.ei] & F.MALL)) { removeAgent(a); continue; }
      void e;
      return a;
    }
    return null;
  }
  /** a kid on an e-bike on a kerb lane (edge, s): for groups and the takeover */
  function spawnKid(edge, s, o = {}) {
    const p = R.sampleLane(edge, s, {});
    const a = makeAgent('kid', p.x, p.z, Math.atan2(p.dx, p.dz), o);
    startLane(a, R, edge, s, R.kerbAt(edge, s));
    const q = R.sampleLane(R.LE[a.le], a.ls, {});
    a.x = q.x + q.dz * a.llat; a.z = q.z - q.dx * a.llat; a.heading = Math.atan2(q.dx, q.dz); a.v = a.cruise * 0.7;
    if (!R.okSpot(a.x, a.z)) { a.x = q.x; a.z = q.z; a.llat = 0; }
    return a;
  }
  function laneSpot(minD, maxD, force = false) {
    for (let t = 0; t < (force ? 30 : 10); t++) {
      const sp = RN.randomLaneNear(player.x, player.z, minD, maxD, rng, false, force ? 0 : SPAWN_HIDDEN);
      if (!sp) continue;
      let e = sp.edge, s = sp.s;
      if (e.lane !== 0 && e.link?.lanes?.[e.dir]?.[0]) { const k0 = e.link.lanes[e.dir][0]; s = s * k0.len / (e.len || 1); e = k0; }
      if (!R.kerbLane(e) || e.len < 18 || s < 8) continue;
      if (!mine(sp.x, sp.z)) continue;
      if (!force && !hidden(sp.x, sp.z)) continue;
      const T = ctx.traffic;
      if (T && T.cars.some(c => Math.abs(c.x - sp.x) < 9 && Math.abs(c.z - sp.z) < 9)) continue;
      return { edge: e, s };
    }
    return null;
  }
  function spawnGroup(force = false) {
    const sp = force ? laneSpot(20, 60, true) : laneSpot(SPAWN_MIN + 10, SPAWN_MAX + 10);
    if (!sp) return null;
    const n = rng() < 0.55 ? 2 : rng() < 0.75 ? 3 : 4;
    const g = { id: seq + 1, members: [], leader: null, goal: null, goalT: 0, hopT: rnd(15, 35), footT: 0, cutDone: false, lineT: rnd(4, 9) };
    const lead = spawnKid(sp.edge, sp.s, { group: g, slot: 0 });
    g.leader = lead; g.members.push(lead);
    lead.trail = { pts: [], arc: [], len: 0 };
    // the track behind the leader, back along the lane, so the others start on it
    const back = [];
    for (let d = 24; d >= 0; d -= 0.6) { const s = sp.s - d; if (s < 0) continue; const q = R.sampleLane(sp.edge, s, {}); back.push(q.x + q.dz * lead.llat, q.z - q.dx * lead.llat); }
    for (let i = 0; i < back.length; i += 2) pushTrail(lead.trail, back[i], back[i + 1], true);
    for (let i = 1; i < n; i++) {
      const gap = 2.6 + 2.4 * i, tp = trailPoint(lead.trail, lead.trail.len - gap);
      const k = makeAgent('kid', tp.x, tp.z, lead.heading, { group: g, slot: i, side: i % 2 ? 0.7 : -0.7, mode: 'follow', follow: lead });
      k.v = lead.v; k.cruise = lead.cruise; k.tArc = lead.trail.len - gap;   // (catching up: rideFollow lets them go a little quicker)
      g.members.push(k);
    }
    newGoal(g);
    groups.push(g);
    return g;
  }
  function promote(g) {
    const next = g.members.find(m => m.state === 'ride') || g.members[0];
    if (!next) { const i = groups.indexOf(g); if (i >= 0) groups.splice(i, 1); return; }
    const old = g.leader;
    g.leader = next; next.follow = null; next.trail = old?.trail || { pts: [], arc: [], len: 0 };
    for (const m of g.members) if (m !== next) m.follow = next;
    resume(next);
  }
  function newGoal(g) {
    const a = rng() * Math.PI * 2, r = rnd(60, 150);
    g.goal = { x: player.x + Math.cos(a) * r, z: player.z + Math.sin(a) * r }; g.goalT = rnd(40, 70);
  }
  // ---------------------------------------------------------------- the leader's track (what the group follows)
  function pushTrail(T, x, z, force = false) {
    const n = T.pts.length;
    if (n) { const lx = T.pts[n - 2], lz = T.pts[n - 1], d = Math.hypot(x - lx, z - lz); if (d < 0.5 && !force) return; T.len += d; }
    T.pts.push(x, z); T.arc.push(T.len);
    if (T.arc.length > 140) { T.pts.splice(0, 2); T.arc.shift(); }
  }
  const _tp = { x: 0, z: 0, dx: 0, dz: 1 };
  function trailPoint(T, s) {
    const A = T.arc, P = T.pts, n = A.length;
    if (!n) return _tp;
    if (s <= A[0]) { _tp.x = P[0]; _tp.z = P[1]; return _tp; }
    if (s >= A[n - 1]) { _tp.x = P[2 * n - 2]; _tp.z = P[2 * n - 1]; if (n > 1) { const dx = P[2 * n - 2] - P[2 * n - 4], dz = P[2 * n - 1] - P[2 * n - 3], l = Math.hypot(dx, dz) || 1; _tp.dx = dx / l; _tp.dz = dz / l; } return _tp; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m] <= s) lo = m; else hi = m; }
    const t = (s - A[lo]) / ((A[hi] - A[lo]) || 1e-6), dx = P[2 * hi] - P[2 * lo], dz = P[2 * hi + 1] - P[2 * lo + 1], l = Math.hypot(dx, dz) || 1;
    _tp.x = P[2 * lo] + dx * t; _tp.z = P[2 * lo + 1] + dz * t; _tp.dx = dx / l; _tp.dz = dz / l;
    return _tp;
  }

  // ---------------------------------------------------------------- back on the network (after a fall, a hop, a stop)
  function resume(a) {
    a.state = 'ride'; a.blockT = 0;
    if (a.group && a.group.leader !== a) { a.mode = 'follow'; return; }
    if (a.kind === 'kid' && !a.takeover?.onFoot) {
      const lp = R.nearestKerb(a.x, a.z, 10, Math.sin(a.heading), Math.cos(a.heading)) || R.nearestKerb(a.x, a.z, 14);
      if (lp && R.clearLine(a.x, a.z, lp.x, lp.z)) { a.mode = 'leg'; a.tx = lp.x; a.tz = lp.z; a.legT = 0; a.after = { lane: lp.edge, s: lp.s }; return; }
    }
    const k = R.nearestNode(a.x, a.z, 18, j => R.N[j].adj.some(e => R.rideable(e, a)));
    if (k >= 0) {
      const N = R.N[k];
      if (Math.hypot(N.x - a.x, N.z - a.z) < 0.8 || !R.clearLine(a.x, a.z, N.x, N.z)) { a.x = N.x; a.z = N.z; startPath(a, R, k, a.heading); return; }
      a.mode = 'leg'; a.tx = N.x; a.tz = N.z; a.legT = 0; a.after = { node: k };
      return;
    }
    a.mode = 'stop';
  }
  function afterLeg(a) {
    const af = a.after; a.after = null;
    if (af && af.lane) { startLane(a, R, af.lane, af.s, 0); return; }
    if (af && af.edge !== undefined) { if (!startOnEdge(a, R, af.edge, a.heading)) resume(a); return; }
    if (af && af.node !== undefined) { a.x = R.N[af.node].x; a.z = R.N[af.node].z; if (!startPath(a, R, af.node, a.heading)) resume(a); return; }
    if (af && af.park) { dock(a, af.park); return; }
    if (af && af.fn) { af.fn(a); return; }
    resume(a);
  }

  // ---------------------------------------------------------------- what's in the way (avoidance), and bells
  const VEH = [];
  function gatherVehicles() {
    VEH.length = 0;
    const T = ctx.traffic;
    if (T) for (const c of T.cars) if (c.e >= 0) VEH.push(c, c.x, c.z, c.dx, c.dz, c.len, c.wid, c.v, 0);
    const P = player.driving;
    if (P) VEH.push(P, P.x, P.z, Math.sin(P.heading), Math.cos(P.heading), P.len || 4.6, P.wid || 1.9, P.v || 0, 1);
    const C = ctx.crime;
    if (C && C.S) for (const u of C.S.units) if (!u.elevated) VEH.push(u, u.x, u.z, Math.sin(u.heading), Math.cos(u.heading), u.len || 4.8, u.wid || 1.9, u.v || 0, 0);
    // f0034 ("kids on bikes go inside normal cars"): the cars that stand still are bodies too - parked at the kerb,
    // abandoned, wrecked (flag 2: static; never "a car coming", only something to ride round and not through)
    const px = player.x, pz = player.z, F = STATIC_NEAR;
    if (T) for (const p of T.visual || []) if (Math.abs(p.x - px) < F && Math.abs(p.z - pz) < F) VEH.push(p, p.x, p.z, Math.sin(p.ry), Math.cos(p.ry), p.len, p.wid, 0, 2);
    if (C && C.S) for (const o of C.S.abandoned || []) if (Math.abs(o.x - px) < F && Math.abs(o.z - pz) < F && !(o.y > 1.5)) VEH.push(o, o.x, o.z, Math.sin(o.heading), Math.cos(o.heading), o.len || 4.6, o.wid || 1.85, 0, 2);
    const WR = ctx.wrecks;
    if (WR) for (const w of WR) if (Math.abs(w.x - px) < F && Math.abs(w.z - pz) < F) VEH.push(w, w.x, w.z, Math.sin(w.heading), Math.cos(w.heading), w.len || 4.6, w.wid || 1.85, Math.hypot(w.vx || 0, w.vz || 0) > 1 ? 1 : 0, 2);
  }
  // a rider (on the bike) against the vehicles: the bike as a capsule along its heading (half length hl, radius r), each
  // car as its box. Overlapping: out of it along the shallowest way; riding into it hard (a kid flat out into a stopped
  // car): off the bike, thrown back off the panel; slower: a bump, stopped dead. -> true when it came off
  const CB = { nx: 0, nz: 0, pen: 0, k: -1 };
  function carBodies(a, dt) {
    const hx = Math.sin(a.heading), hz = Math.cos(a.heading), hl = a.kind === 'kid' ? RIDER_BODY.kidHL : RIDER_BODY.limeHL, r = RIDER_BODY.r;
    for (let pass = 0; pass < 2; pass++) {
      CB.pen = 0; CB.k = -1;
      for (let k = 0; k < VEH.length; k += 9) {
        const cx = VEH[k + 1], cz = VEH[k + 2];
        if (cx - a.x > 8 || a.x - cx > 8 || cz - a.z > 8 || a.z - cz > 8) continue;
        if (VEH[k] === player.driving && player.driving?.onDeck) continue;
        const dx = VEH[k + 3], dz = VEH[k + 4], bl = VEH[k + 5] / 2, bw = VEH[k + 6] / 2;
        for (let s = -1; s <= 1; s++) {
          const qx = a.x + hx * hl * s - cx, qz = a.z + hz * hl * s - cz;
          const lz = qx * dx + qz * dz, lx = qx * dz - qz * dx;            // (along the car, across it: + = its right)
          if (lz > bl + r || lz < -bl - r || lx > bw + r || lx < -bw - r) continue;
          const ez = lz > bl ? lz - bl : lz < -bl ? lz + bl : 0, ex = lx > bw ? lx - bw : lx < -bw ? lx + bw : 0;
          let pen, nlz, nlx;
          if (ez || ex) { const d = Math.hypot(ez, ex); if (d >= r) continue; pen = r - d; nlz = ez / d; nlx = ex / d; }
          else if (bw - Math.abs(lx) < bl - Math.abs(lz)) { pen = bw - Math.abs(lx) + r; nlz = 0; nlx = lx < 0 ? -1 : 1; }
          else { pen = bl - Math.abs(lz) + r; nlz = lz < 0 ? -1 : 1; nlx = 0; }
          if (pen > CB.pen) { CB.pen = pen; CB.k = k; CB.nx = nlz * dx + nlx * dz; CB.nz = nlz * dz - nlx * dx; }
        }
      }
      if (CB.k < 0) return false;
      const k = CB.k, cv = VEH[k + 7], vx = hx * a.v - VEH[k + 3] * cv, vz = hz * a.v - VEH[k + 4] * cv;
      const closing = -(vx * CB.nx + vz * CB.nz);                        // (m/s into the car's side)
      const nx = a.x + CB.nx * (CB.pen + 0.01), nz = a.z + CB.nz * (CB.pen + 0.01);
      if (R.okSpot(nx, nz)) { a.x = nx; a.z = nz; } else { a.x += CB.nx * (CB.pen + 0.01); a.z += CB.nz * (CB.pen + 0.01); }
      stats.carBumps = (stats.carBumps || 0) + 1;
      if (pass === 0 && a.state === 'ride' && closing > RIDER_BODY.crash && !(a.hitCd > 0)) {
        a.hitCd = 1.5; stats.carCrashes = (stats.carCrashes || 0) + 1;
        hitLog.push({ t: +now().toFixed(1), kind: a.kind, mode: a.mode, state: a.state, v: +a.v.toFixed(1), cv: +cv.toFixed(1), into: +closing.toFixed(1), static: VEH[k + 8] === 2 });
        if (hitLog.length > 30) hitLog.shift();
        knockOff(a, { vx: CB.nx * closing * 0.6, vz: CB.nz * closing * 0.6 });
        if (dist(a) < 40) sfx?.crash?.(a.x, a.z);
        a.afterLine = 'hit_by_car_minor';
        return true;
      }
      if (closing > 0.3) a.v = Math.min(a.v, a.state === 'ride' ? 0.6 : a.v);   // (a bump: stopped against it)
    }
    return false;
  }
  const ENV = { rng, time: 0, goal: null, vmax: undefined, dodge: 0, vmaxNoDodge: undefined, crossing: null, red: null };
  // what's ahead of a rider (people, you, other riders, the buskers): one scratch state, no allocation per call
  const LK = { a: null, hx: 0, hz: 1, reach: 3, careless: false, vmax: Infinity, dodge: 0, best: Infinity, bell: false, vNo: Infinity };
  const NOTHING = { vmax: Infinity, dodge: 0, vNo: Infinity, bell: false };
  function consider(ox, oz, ov, r) {
    const a = LK.a, dx = ox - a.x, dz = oz - a.z, reach = LK.reach;
    if (dx > reach + 1 || dx < -reach - 1 || dz > reach + 1 || dz < -reach - 1) return;
    const fwd = dx * LK.hx + dz * LK.hz; if (fwd < -0.2 || fwd > reach) return;
    const lat = dx * LK.hz - dz * LK.hx;                                // + = on the rider's left
    const al = lat < 0 ? -lat : lat;
    if (al > 1.15 + r) return;
    if (fwd > 2.4 && fwd < 11 && al < 0.95 + r) LK.bell = true;
    if (!LK.careless && fwd < 4.5) LK.vmax = Math.min(LK.vmax, ov + 2.3 + fwd * 0.45);   // (going past someone: ease off)
    if (al < 0.75 + r && fwd < LK.best && (!LK.careless || fwd < 3.2)) {
      LK.best = fwd; LK.dodge = (lat > 0 ? -1 : 1) * (1.15 + r - al);
      LK.vNo = Math.min(LK.vNo, Math.max(LK.careless ? 2.6 : 0, ov + (fwd - 1.3) * 1.3));
    }
  }
  function look(a) {
    LK.a = a; LK.hx = Math.sin(a.heading); LK.hz = Math.cos(a.heading); LK.reach = 3 + a.v * 1.25; LK.careless = a.bad || a.kind === 'kid';
    LK.vmax = Infinity; LK.dodge = 0; LK.best = Infinity; LK.bell = false; LK.vNo = Infinity;
    const hx = LK.hx, hz = LK.hz;
    const peds = ctx.peds?.list || [];
    for (let i = 0; i < peds.length; i++) { const p = peds[i]; consider(p.x, p.z, p.down > 0 ? 0 : Math.max(0, p.v || 0), p.down > 0 ? 0.6 : 0.25); }   // (round someone lying there)
    if (!player.driving && player.hp > 0) consider(player.x, player.z, player.riding ? player.riding.v : player.speed || 0, 0.3);
    for (let i = 0; i < agents.length; i++) {
      const o = agents[i];
      if (o === a || o === a.follow || o.gone || (a.mode === 'circle' && o.mode === 'circle')) continue;
      const dx = o.x - a.x, dz = o.z - a.z; if (dx > 12 || dx < -12 || dz > 12 || dz < -12) continue;
      if (o.state !== 'ride') { consider(o.x, o.z, 0, 0.4); continue; }      // (off their bike, down, standing about)
      const along = Math.sin(o.heading) * hx + Math.cos(o.heading) * hz;
      if (along < 0.3) { consider(o.x, o.z, 0, 0.35); continue; }         // coming the other way / across: pass them
      const fwd = dx * hx + dz * hz, lat = Math.abs(dx * hz - dz * hx);
      if (fwd > 0 && fwd < 9 && lat < 0.9) LK.vmax = Math.min(LK.vmax, Math.max(0, o.v * along + (fwd - 2.4) * 0.9));
    }
    const B = ctx.extraBodies?.(); if (B) for (let i = 0; i < B.length; i++) consider(B[i].x, B[i].z, 0, 0.35);   // buskers on their pitch
    // cars standing still (stopped in traffic, parked, abandoned, wrecked: f0034): round them, as round someone standing -
    // three circles down the body, each as wide as the car
    for (let k = 0; k < VEH.length; k += 9) {
      if (Math.abs(VEH[k + 7]) > 0.6) continue;
      const cx = VEH[k + 1], cz = VEH[k + 2]; if (cx - a.x > 14 || a.x - cx > 14 || cz - a.z > 14 || a.z - cz > 14) continue;
      const w = VEH[k + 6] / 2, s = Math.max(0, VEH[k + 5] / 2 - w);
      for (let j = -1; j <= 1; j++) consider(cx + VEH[k + 3] * s * j, cz + VEH[k + 4] * s * j, 0, w);
    }
    if (LK.best === Infinity) LK.dodge = 0;
    return LK;
  }
  /** a moving car that will be where this rider is going in the next ~1.6 s (crossing their path, oncoming, or one
   *  they're riding up behind): stop short and let it by. A car coming up behind in the same direction brakes for
   *  them instead (they're in its obstacles). -> m/s cap, or Infinity */
  function carDanger(a) {
    const hx = Math.sin(a.heading), hz = Math.cos(a.heading), v = Math.max(a.v, 2.5);
    let cap = Infinity;
    for (let k = 0; k < VEH.length; k += 9) {
      const cx = VEH[k + 1], cz = VEH[k + 2];
      if (cx - a.x > 30 || a.x - cx > 30 || cz - a.z > 30 || a.z - cz > 30) continue;
      const cv = VEH[k + 7], dx = VEH[k + 3], dz = VEH[k + 4];
      if (Math.abs(cv) < 0.6) continue;
      const same = dx * hx + dz * hz, rel = (a.x - cx) * dx + (a.z - cz) * dz;
      if (same > 0.7 && rel > 0) continue;                               // it's behind me, going my way: it brakes
      const hl = VEH[k + 5] / 2 + 1.1, hw = VEH[k + 6] / 2 + 0.8;
      for (let tt = 0.35; tt <= 1.75; tt += 0.35) {
        const px = a.x + hx * v * tt - (cx + dx * cv * tt), pz = a.z + hz * v * tt - (cz + dz * cv * tt);
        const lz = px * dx + pz * dz, lx = px * dz - pz * dx;
        if (lz < hl && lz > -hl && lx < hw && lx > -hw) { cap = Math.min(cap, tt < 0.8 ? 0 : 1.2); break; }
      }
    }
    return cap;
  }
  /** the car / bus ahead in a lane (as the delivery riders: follow it, stop for one crossing in front) */
  function carAhead(a) {
    const hx = Math.sin(a.heading), hz = Math.cos(a.heading);
    let vt = Infinity;
    for (let k = 0; k < VEH.length; k += 9) {
      const rx = VEH[k + 1] - a.x, rz = VEH[k + 2] - a.z;
      if (rx > 22 || rx < -22 || rz > 22 || rz < -22) continue;
      const fwd = rx * hx + rz * hz; if (fwd <= 0) continue;
      if (VEH[k + 8] === 2) continue;                                     // (a parked car is ridden round: look, carBodies)
      const len = VEH[k + 5], wid = VEH[k + 6], same = VEH[k + 3] * hx + VEH[k + 4] * hz;
      const lat = Math.abs(rx * hz - rz * hx), half = Math.abs(same) * wid / 2 + Math.sqrt(Math.max(0, 1 - same * same)) * len / 2;
      if (lat > half + 0.7) continue;
      const reach = Math.abs(same) * len / 2 + Math.sqrt(Math.max(0, 1 - same * same)) * wid / 2;
      const gap = fwd - reach - 0.9, lead = same > 0.5 ? Math.max(0, VEH[k + 7]) : 0;
      vt = Math.min(vt, Math.max(0, lead + (gap - 1.2 - a.v * 0.5) * 0.9));
    }
    return vt;
  }
  // footway crossings: the walk light (careful riders), a gap in the traffic (everyone), kids barely stop
  function crossingGo(a, e) {
    const cr = e.cross || {};
    if (cr.sig && !(a.kind === 'kid' || a.bad)) {
      const st = RN.walkState(cr.j, cr.g, now());
      if (st !== 'G') return false;
    }
    const A = R.N[e.a], B = R.N[e.b], mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
    const T = ctx.traffic, look = a.kind === 'kid' ? 12 : 26;
    if (T) for (const c of T.cars) {
      const rx = mx - c.x, rz = mz - c.z; if (Math.abs(rx) > look || Math.abs(rz) > look) continue;
      const fwd = rx * c.dx + rz * c.dz, lat = Math.abs(rx * c.dz - rz * c.dx);
      if (fwd > -2 && lat < 6 && (c.v > 1.5 || fwd < 6)) return false;
    }
    return true;
  }
  // lights on the lanes: kids run about half of them (when nothing's coming), careful Lime riders never
  function redLight(a, e, d) {
    const st = RN.signalState(e.sig.j, e.sig.g, now());
    if (st === 'G') return false;
    if (st === 'A' && d < a.v * a.v / 6 + 0.5) return false;
    if (a.kind === 'kid') {
      const k = e.sig.j * 31 + (a.id * 7 + Math.floor(now() / 40)) % 5;
      if (k % 2 === 0) return true;                                      // this one they stop for
      return !crossingClear(a);
    }
    return true;
  }
  function crossingClear(a) {
    const hx = Math.sin(a.heading), hz = Math.cos(a.heading), px = a.x + hx * 10, pz = a.z + hz * 10;
    const T = ctx.traffic; if (!T) return true;
    for (const c of T.cars) { if (Math.abs(c.x - px) < 16 && Math.abs(c.z - pz) < 16 && c.v > 2) return false; }
    return true;
  }

  // ---------------------------------------------------------------- hops: road -> footpath, footpath -> road, across
  function hopToFootpath(a) {
    const hx = Math.sin(a.heading), hz = Math.cos(a.heading), lx = hz, lz = -hx;   // left = the kerb side
    for (const [f, l] of [[5, 3.5], [7, 5], [4, 2]]) {
      const ep = R.nearestEdgePoint(a.x + hx * f + lx * l, a.z + hz * f + lz * l, 5, a);
      if (!ep) continue;
      const dx = ep.x - a.x, dz = ep.z - a.z, fwd = dx * hx + dz * hz, side = dx * lx + dz * lz;
      if (fwd < 2 || side < 0.4 || R.isRoadAt(ep.x, ep.z) || !R.clearLine(a.x, a.z, ep.x, ep.z)) continue;
      a.mode = 'leg'; a.tx = ep.x; a.tz = ep.z; a.legT = 0; a.after = { edge: ep.ei };
      stats.hops++;
      return true;
    }
    return false;
  }
  function hopToRoad(a) {
    const lp = R.nearestKerb(a.x, a.z, 9, Math.sin(a.heading), Math.cos(a.heading));
    if (!lp || !R.clearLine(a.x, a.z, lp.x, lp.z)) return false;
    a.mode = 'leg'; a.tx = lp.x; a.tz = lp.z; a.legT = 0; a.after = { lane: lp.edge, s: Math.min(lp.edge.len, lp.s + 3) };
    stats.hops++;
    return true;
  }
  function cutAcross(a) {
    const tries = [];
    for (const ang of [0.7, 1.05, 1.35]) for (const sg of [1, -1]) for (const d of [12, 17, 23]) tries.push([ang * sg, d, rng()]);
    tries.sort((p, q) => p[2] - q[2]);
    for (let i = 0; i < tries.length && i < 10; i++) {
      const [ang, d] = tries[i], th = a.heading + ang, tx = a.x + Math.sin(th) * d, tz = a.z + Math.cos(th) * d;
      const ep = R.nearestEdgePoint(tx, tz, 4, a);
      if (!ep || R.isRoadAt(ep.x, ep.z)) continue;
      const dx = ep.x - a.x, dz = ep.z - a.z, L = Math.hypot(dx, dz), n = Math.ceil(L);
      if ((dx * Math.sin(a.heading) + dz * Math.cos(a.heading)) / L < 0.05) continue;
      let road = 0; for (let k = 1; k < n; k++) if (R.isRoadAt(a.x + dx * k / n, a.z + dz * k / n)) road++;
      if (road < 4 || !R.clearLine(a.x, a.z, ep.x, ep.z)) continue;
      a.mode = 'leg'; a.tx = ep.x; a.tz = ep.z; a.legT = 0; a.after = { edge: ep.ei };
      stats.cuts++;
      return true;
    }
    return false;
  }
  // ---------------------------------------------------------------- the end of a Lime ride: a Lime spot nearby
  function findDock(a) {
    const docks = ctx.docks || [];
    let best = null, bd = 32;
    for (const d of docks) {
      const dd = Math.hypot(d.x - a.x, d.z - a.z); if (dd > bd) continue;
      const ox = d.x + Math.cos(d.ry ?? 0) * 0.9, oz = d.z - Math.sin(d.ry ?? 0) * 0.9;      // beside the parked ones
      if (!R.okSpot(ox, oz) || R.isRoadAt(ox, oz) || !R.clearLine(a.x, a.z, ox, oz, false)) continue;
      if (parked.some(p => Math.hypot(p.x - ox, p.z - oz) < 0.8)) continue;
      bd = dd; best = { x: ox, z: oz, ry: d.ry ?? a.heading };
    }
    return best;
  }
  function dock(a, d) {
    parked.push({ x: d.x, z: d.z, ry: d.ry, t: 0 });
    a.vParked = true; stats.docked++;
    a.state = 'walkoff'; a.walkT = 0; a.v = 0;
    const k = R.nearestNode(a.x, a.z, 14);
    if (k >= 0) { a.cruise = 1.35; startPath(a, R, k, a.heading + Math.PI * (rng() < 0.5 ? 1 : 0)); }
    if (a.pillion) { a.pillion.state = 'walk'; }
  }

  // ---------------------------------------------------------------- knocked off
  /** knock rider a off its vehicle: by a car {car}, or with velocity (vx, vz) (thrown by its own momentum) */
  function knockOff(a, o = {}) {
    if (a.state === 'fallen' || a.gone) return false;
    const onIt = a.state === 'ride';
    a.state = 'fallen'; a.recT = 0; stats.falls++;
    if (onIt) { a.vx = a.x; a.vz = a.z; a.vh = a.heading; a.vFallen = true; a.vParked = false; }
    const sp = a.v;
    if (onIt) { a.vvx = Math.sin(a.heading) * sp * 0.55 + (o.vx || 0) * 0.3; a.vvz = Math.cos(a.heading) * sp * 0.55 + (o.vz || 0) * 0.3; a.vspin = rnd(-3, 3) * Math.min(1, sp / 4); }
    a.wheelie = 0; a.pitch = 0;
    const hit = o.car ? { car: o.car, onUp: upFn }
      : { self: true, vx: (o.vx ?? Math.sin(a.heading) * Math.max(sp, 2)), vz: (o.vz ?? Math.cos(a.heading) * Math.max(sp, 2)), onUp: upFn };
    a.h.root.visible = true;
    if (!Ragdolls.hit(a.h, a, hit)) { a.down = 0; a.state = 'recover'; }
    a.v = 0;
    if (a.pillion) {
      const pl = a.pillion; pl.x = a.x; pl.z = a.z; pl.heading = a.heading; pl.state = 'fallen';
      pl.h.root.visible = true;
      if (!Ragdolls.hit(pl.h, pl, { self: true, vx: Math.sin(a.heading) * Math.max(sp, 2) * 0.8, vz: Math.cos(a.heading) * Math.max(sp, 2) * 0.8, onUp: e => { e.state = 'walk'; } })) pl.state = 'walk';
    }
    if (a.group) scatterGroupLater(a.group);
    if (a.crew && crew) crew.falls++;
    return true;
  }
  function scatterGroupLater(g) { g.spooked = (g.spooked || 0) + 1; }
  function checkCarHits(a) {
    for (let k = 0; k < VEH.length; k += 9) {
      const rx = a.x - VEH[k + 1], rz = a.z - VEH[k + 2];
      if (rx > 8 || rx < -8 || rz > 8 || rz < -8) continue;
      const dx = VEH[k + 3], dz = VEH[k + 4], v = VEH[k + 7];
      if (Math.abs(v) < 0.4) continue;
      const lz = rx * dx + rz * dz, lx = rx * dz - rz * dx;
      if (Math.abs(lz) > VEH[k + 5] / 2 + 0.3 || Math.abs(lx) > VEH[k + 6] / 2 + 0.22) continue;
      const front = (v > 0 ? lz : -lz) > VEH[k + 5] / 2 - 0.8;               // (the bonnet, not the car's flank going past)
      if (Math.abs(v) < 4.2 || !front) {                                 // a car creeping into them / brushing past: shoved aside, no fall
        const sg = lx >= 0 ? 1 : -1, out = VEH[k + 6] / 2 + 0.25 - Math.abs(lx);
        const nx = a.x + dz * sg * out, nz = a.z - dx * sg * out;
        if (R.okSpot(nx, nz)) { a.x = nx; a.z = nz; }
        a.v = Math.min(a.v, 0.5);
        continue;
      }
      const car = VEH[k];
      stats.carHits++;
      hitLog.push({ t: +now().toFixed(1), kind: a.kind, mode: a.mode, state: a.state, v: +a.v.toFixed(1), cv: +v.toFixed(1), lz: +lz.toFixed(1), lx: +lx.toFixed(1), take: a.takeover ? a.takeover.ev?.phase || a.takeover.role : null, player: !!VEH[k + 8], sig: a.mode === 'lane' ? !!R.LE[a.le]?.sig : null });
      if (hitLog.length > 30) hitLog.shift();
      knockOff(a, { car: car.heading === undefined && car.dx === undefined ? { x: VEH[k + 1], z: VEH[k + 2], dx, dz, v, len: VEH[k + 5], wid: VEH[k + 6] } : car });
      if (VEH[k + 8]) { ctx.crime?.crime?.('ped', 0.8); if (a.takeover) a.takeover.aggro = true; if (a.group) a.group.aggro = true; }   // you drove into them
      a.afterLine = 'hit_by_car_minor';
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- one rider, one step
  function ride(a, dt) {
    const g = a.group;
    // what's in the way (near you or in view; far off and unseen they just find their way)
    const near = a.vis || a.near;
    const L = near ? look(a) : NOTHING;
    ENV.goal = g && g.leader === a ? g.goal : a.goal || null;
    ENV.time = now();
    // near a road: keep out from in front of moving cars
    // (already out on a crossing or through a junction: get across, don't stop in the middle of it)
    const across = (a.mode === 'path' && R.isRoadAt(a.x, a.z)) || (a.mode === 'lane' && R.LE[a.le]?.kind === 1);
    if (near && !across && (a.mode !== 'path' || R.isRoadAt(a.x + Math.sin(a.heading) * 3, a.z + Math.cos(a.heading) * 3))) {
      const cd = carDanger(a);
      if (cd < LK.vmax) { LK.vmax = cd; a.yieldT = (a.yieldT || 0) + dt; } else a.yieldT = 0;
    }
    ENV.vmax = L.vmax < Infinity ? L.vmax : undefined;
    ENV.dodge = L.dodge; ENV.vmaxNoDodge = L.vNo < Infinity ? L.vNo : undefined;
    ENV.crossing = crossingGo; ENV.red = redLight;
    if (L.bell && (a.bellT -= dt) <= 0 && dist(a) < 45) { ctx.sfx?.bikeBell?.(a.x, a.z); a.bellT = a.bad ? rnd(1.4, 2.5) : rnd(3, 6); stats.bells++; }
    else if (!L.bell) a.bellT = Math.min(a.bellT, 0.6);
    let r = 'ok';
    switch (a.mode) {
      case 'path': r = stepPath(a, R, dt, ENV); if (r === 'blocked') stats.blockedSteps++;
        if (!R.okSpot(a.x, a.z)) {                                     // (on solid / wet ground somehow: back onto the path's own line, else its start node)
          const d = R.N[a.from], e = R.N[a.to];
          let fixed = false;
          if (d && e) for (let k = 0; k <= 8 && !fixed; k++) { const t = k / 8, x = d.x + (e.x - d.x) * t, z = d.z + (e.z - d.z) * t; if (R.okSpot(x, z)) { a.x = x; a.z = z; a.s = Math.hypot(x - d.x, z - d.z); a.lat = 0; fixed = true; } }
          if (!fixed && d) { a.x = d.x; a.z = d.z; a.s = 0; a.lat = 0; }
        }
        break;
      case 'lane': {
        const ca = carAhead(a);
        if (ca < Infinity) ENV.vmax = Math.min(ENV.vmax ?? Infinity, ca);
        r = stepLane(a, R, dt, ENV);
        if (r === 'end') resume(a);
        break;
      }
      case 'leg': {
        const st = stepLeg(a, R, dt, a.cruise);
        if (st === 'arrived') afterLeg(a); else if (st === 'blocked') { a.after = null; resume(a); }
        break;
      }
      case 'follow': rideFollow(a, dt, L); break;
      case 'circle': stepCircle(a, R, dt, Math.min(a.circleV || 4, ENV.vmax ?? Infinity)); break;
      case 'stop': stepStop(a, R, dt); break;
      default: if (a.modeFn) a.modeFn(a, dt); break;
    }
    // stuck (not waiting for a walk light): a way round - a kid hops onto the footpath or swings out, a Lime rider turns
    // back, a follower rides on its own for a bit
    if (a.v < 0.3 && a.mode !== 'circle' && a.mode !== 'stop' && !(a.waitT > 0)) a.stuckT = (a.stuckT || 0) + dt; else a.stuckT = 0;
    if (a.stuckT > (a.mode === 'path' ? 3.5 : 5)) {
      a.stuckT = 0; stats.unstuck = (stats.unstuck || 0) + 1;
      if (a.mode === 'lane') { if (a.kind !== 'kid' || !hopToFootpath(a)) { a.laneOff = (a.laneOff || 0) >= 0 ? -1.4 : 1.4; a.laneOffT = 4; } }
      else if (a.mode === 'path') {
        const e = R.E[a.ei], A = R.N[a.from], B = R.N[a.to], len = Math.hypot(B.x - A.x, B.z - A.z);
        const t = a.from; a.from = a.to; a.to = t; a.s = Math.max(0, len - a.s); a.next = -1; a.crossOk = false; void e;
      } else if (a.mode === 'leg') { a.after = null; resume(a); }
      else if (a.mode === 'follow' && a.group) { a.slot = Math.max(1, a.slot) ; a.tArc = undefined; }
    }
    if (a.laneOffT > 0 && (a.laneOffT -= dt) <= 0) a.laneOff = a.takeover ? a.laneOff : 0;
    // the group leader's day: a goal, hops onto the footpath and back, a cut across the road
    if (g && g.leader === a) groupLeader(a, g, dt);
    if (g && g.leader === a && a.trail) pushTrail(a.trail, a.x, a.z);
    // lean into the turn; wheelies (kids, on the straight)
    const lean = clamp(Math.atan(-(a.yaw || 0) * a.v / 9.8), -0.45, 0.45);
    a.lean += (lean - a.lean) * Math.min(1, dt * 5);
    if (a.kind === 'kid') {
      if (a.wheelie > 0) { a.wheelie -= dt; if (a.v < 2 || Math.abs(a.yaw) > 0.9) a.wheelie = Math.min(a.wheelie, 0.3); }
      else if (a.v > 3.5 && Math.abs(a.yaw) < 0.25 && rng() < dt * (a.takeover || (a.crew && crew?.rowdy) ? 0.35 : 0.07)) { a.wheelie = rnd(1.4, 3.8); stats.wheelies++; }
      const want = a.wheelie > 0 ? 0.42 + 0.06 * Math.sin(a.age * 3.1 + a.id) : 0;
      a.pitch += (want - a.pitch) * Math.min(1, dt * (want > a.pitch ? 4 : 6));
    }
    a.rideT += dt;
    // a Lime ride ends at a Lime spot
    if (a.kind === 'scooter' && a.mode === 'path' && a.rideT > a.rideLen && !a.parking && (a.dockT = (a.dockT || 0) - dt) <= 0) {
      a.dockT = 3;
      const d = findDock(a);
      if (d) { a.parking = true; a.mode = 'leg'; a.tx = d.x; a.tz = d.z; a.legT = 0; a.after = { park: d }; }
    }
    void r;
  }
  function groupLeader(a, g, dt) {
    g.goalT -= dt;
    if (!g.goal || g.goalT <= 0 || Math.hypot(g.goal.x - a.x, g.goal.z - a.z) < 25) newGoal(g);
    if (a.mode === 'lane') {
      // now and then up onto the footpath, or straight across the road to the far one (then they ride it a while)
      if ((g.hopT -= dt) <= 0) {
        g.hopT = rnd(10, 26);
        const across = rng() < 0.4 && cutAcross(a);
        if (across || hopToFootpath(a)) { g.footT = rnd(9, 20); g.cutDone = across; }
      }
    } else if (a.mode === 'path') {
      g.footT -= dt;
      if (!g.cutDone && g.footT < 6 && rng() < dt * 0.6) { g.cutDone = true; if (rng() < 0.55) cutAcross(a); }
      else if (g.footT <= 0 && (g.retryT = (g.retryT || 0) - dt) <= 0) { g.retryT = 1.5; if (!hopToRoad(a) && g.footT < -25) g.footT = 2; }
    }
  }
  // the others in the group: ride the leader's track, a gap behind each other, side by side in twos
  function rideFollow(a, dt, L) {
    const lead = a.follow;
    if (!lead || lead.gone || !lead.trail) { resume(a); return; }
    const T = lead.trail, gap = 2.6 + 2.4 * a.slot;
    const slot = T.len - gap;
    if (a.tArc === undefined) a.tArc = slot;
    // where I am along the track: walked forward by my own speed, kept near my real position
    a.tArc = Math.min(T.len, a.tArc + a.v * dt);
    const here = trailPoint(T, a.tArc), off = Math.hypot(here.x - a.x, here.z - a.z);
    if (off > 4) a.tArc -= Math.min(off * 0.5, 2) * dt * 4;
    const behind = slot - a.tArc;
    let vt = clamp((lead.state === 'ride' ? lead.v : 0) + behind * 1.1, 0, lead.cruise + 1.2);
    if (L.vmax < Infinity) vt = Math.min(vt, Math.max(L.vmax, 0));
    const ahead = trailPoint(T, Math.min(T.len, a.tArc + 1.6 + 0.3 * a.v));
    let tx = ahead.x, tz = ahead.z;
    if (a.side) { const ox = tx + ahead.dz * a.side, oz = tz - ahead.dx * a.side; if (R.okSpot(ox, oz)) { tx = ox; tz = oz; } }
    steer(a, R, tx, tz, vt, dt, 2.8, 5);
    // fell right back (off the track, or behind a fall): out of sight, put back on it
    if ((behind > 30 || off > 9) && !a.vis) { const p = trailPoint(T, slot); a.x = p.x; a.z = p.z; a.heading = Math.atan2(p.dx, p.dz); a.tArc = slot; }
  }
  // ---------------------------------------------------------------- on foot (getting back to the vehicle, walking off)
  function walkTo(a, tx, tz, speed, dt) {
    const dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz);
    if (d < 0.05) { a.v = 0; return d; }
    const st = Math.min(d, speed * dt), nx = a.x + dx / d * st, nz = a.z + dz / d * st;
    const q = { x: nx, z: nz }; ctx.col?.resolve?.(q, 0.3);
    if (R.okSpot(q.x, q.z)) { a.x = q.x; a.z = q.z; }
    a.v = speed;
    a.heading = wrapA(a.heading + wrapA(Math.atan2(dx, dz) - a.heading) * Math.min(1, dt * 8));
    return d;
  }
  function recover(a, dt) {
    a.recT += dt;
    if (a.bikeGone) { a.state = 'walkoff'; a.walkT = 0; a.v = 0; a.mode = 'stop'; return; }   // (you rode off on it: takeBike)
    // the vehicle (fallen) slid a bit; the rider walks back to it, stands it up, gets on
    const d = walkTo(a, a.vx, a.vz, a.limp > 0 ? 1.0 : 1.5, dt);
    if (d < 0.9 || a.recT > 14) {
      a.x = a.vx; a.z = a.vz; a.heading = a.vh; a.vFallen = false; a.v = 0;
      if (a.pillion && a.pillion.state !== 'gone') a.pillion.state = 'ride';
      if (a.afterLine && dist(a) < 30) StreetLines.react(a, a.afterLine, { vehicle: 'car', persona: a.persona || undefined, key: a.key, whileDown: true });   // (at the driver)
      a.afterLine = null;
      resume(a);
    }
  }
  function slideVehicle(a, dt) {
    const sp = Math.hypot(a.vvx, a.vvz);
    if (sp < 0.05) { a.vvx = a.vvz = 0; return; }
    const nx = a.vx + a.vvx * dt, nz = a.vz + a.vvz * dt;
    if (R.okSpot(nx, nz)) { a.vx = nx; a.vz = nz; } else { a.vvx *= -0.3; a.vvz *= -0.3; }
    a.vh += a.vspin * dt;
    const k = Math.pow(0.06, dt); a.vvx *= k; a.vvz *= k; a.vspin *= k;
  }

  // ---------------------------------------------------------------- collisions: people, the player, each other
  function contacts(a, dt) {
    a.hitCd -= dt;
    if (a.state !== 'ride' || a.v < 1.2 || a.hitCd > 0) return;
    const peds = ctx.peds?.list || [];
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (p.down > 0) continue;
      const dx = p.x - a.x, dz = p.z - a.z;
      if (dx > 0.6 || dx < -0.6 || dz > 0.6 || dz < -0.6 || dx * dx + dz * dz > 0.52 * 0.52) continue;
      a.hitCd = 1.5;
      const careless = a.bad || a.kind === 'kid';
      const t = now();
      if (careless && a.v > 2.2 && t - aiCrashT > (ctx.aiCrashGap ?? 40) && dist(a) < 85 && rng() < (ctx.aiCrashChance ?? 0.55)) {
        aiCrashT = t; stats.aiPedHits++;
        ctx.crash?.aiHitPed?.(a, p);
        if (a.v > 5 && rng() < 0.45) knockOff(a, { vx: Math.sin(a.heading) * a.v * 0.6, vz: Math.cos(a.heading) * a.v * 0.6 });
        else a.v *= 0.35;
      } else {
        // a near miss: they swerve and stop short; the walker isn't impressed
        a.v *= 0.15; stats.nearMiss++;
        if (dist(a) < 30 && rng() < 0.5) StreetLines.react(p, 'near_miss', { vehicle: a.kind === 'kid' ? 'ebike' : 'scooter', prio: 1 });
        ctx.peds?.scare?.(p.x, p.z, 3);
      }
      return;
    }
    // into another rider (careless ones, now and then)
    for (const o of agents) {
      if (o === a || o.state !== 'ride' || o.hitCd > 0) continue;
      const dx = o.x - a.x, dz = o.z - a.z; if (dx * dx + dz * dz > 0.7 * 0.7) continue;
      const rv = Math.hypot(Math.sin(a.heading) * a.v - Math.sin(o.heading) * o.v, Math.cos(a.heading) * a.v - Math.cos(o.heading) * o.v);
      if (rv < 3.2 || !(a.bad || o.bad || a.kind === 'kid' || o.kind === 'kid') || now() - aiCrashT < 15 || o.group === a.group) continue;
      aiCrashT = now(); stats.riderCrashes++;
      a.hitCd = o.hitCd = 2;
      knockOff(a, {}); if (rng() < 0.6) knockOff(o, {}); else o.v *= 0.3;
      sfx?.crash?.(a.x, a.z);
      if (dist(a) < 30) StreetLines.react(o.state === 'fallen' ? a : o, 'angry_at_rider', { vehicle: o.kind === 'kid' ? 'ebike' : 'scooter', key: (o.state === 'fallen' ? a : o).key });
      return;
    }
  }
  /** the player rides / runs / drives into a rider: they come off (-> true) */
  function playerContact(a) {
    if (a.state !== 'ride' || player.down > 0 || player.hp <= 0) return false;
    const dx = a.x - player.x, dz = a.z - player.z;
    if (player.driving) return false;                                   // (cars: checkCarHits)
    const r = player.riding ? 0.75 : 0.6;
    if (dx * dx + dz * dz > r * r) return false;
    if (a.crew) {                                                        // (the crew riding with you: a nudge, never a crash - the owner, 2026-10-25)
      const d = Math.hypot(dx, dz) || 1e-3, k = (r + 0.15 - d) / d, nx = a.x + dx * k, nz = a.z + dz * k;
      if (R.okSpot(nx, nz)) { a.x = nx; a.z = nz; }
      a.v = Math.min(a.v, player.riding ? player.riding.v : a.v);
      return false;
    }
    const pv = player.riding ? player.riding.v : player.speed || 0, ph = player.riding ? player.heading : Math.atan2(player.vx || 0, player.vz || 0);
    const rvx = Math.sin(ph) * pv - Math.sin(a.heading) * a.v, rvz = Math.cos(ph) * pv - Math.cos(a.heading) * a.v, rv = Math.hypot(rvx, rvz);
    if (rv < (player.riding ? 3 : 4.2)) {                                // a bump: they stop, and you're not inside them
      a.v = Math.min(a.v, 0.5);
      const d = Math.hypot(dx, dz) || 1e-3, k = (r - d) / d;
      if (!player.riding) { player.x -= dx * k; player.z -= dz * k; }
      return false;
    }
    if (a.hitCd > 0) return false;
    a.hitCd = 2; stats.playerHits++;
    knockOff(a, { vx: rvx * 0.8, vz: rvz * 0.8 });
    sfx?.crash?.(a.x, a.z);
    if (a.group) a.group.aggro = true;
    if (a.takeover) a.takeover.aggro = true;
    ctx.crash?.playerJolt?.(rv, a);
    a.afterLine = null;                                                   // (said right away, below)
    if (dist(a) < 30) {
      if (a.kind === 'kid') StreetLines.kids(a, { delay: 1.2, key: a.key }); else StreetLines.react(a, 'angry_at_rider', { vehicle: player.riding ? (player.riding.ebike ? 'ebike' : 'scooter') : 'foot', whileDown: true, delay: 1.4, key: a.key });
    }
    return true;
  }
  /** a punch from the player at (x, z) facing (fx, fz): knocks a rider in reach off (-> true) */
  function punch(x, z, fx, fz) {
    for (const a of agents) {
      if (a.state !== 'ride' && a.state !== 'stand') continue;
      const dx = a.x - x, dz = a.z - z, d = Math.hypot(dx, dz);
      if (d > 1.7 || (dx * fx + dz * fz) / (d || 1) < 0.3) continue;
      if (a.state === 'stand') { a.state = 'ride'; }
      knockOff(a, { vx: fx * 3, vz: fz * 3 });
      ctx.crime?.crime?.('assault', 0.6);
      if (a.group) a.group.aggro = true;
      if (a.takeover) a.takeover.aggro = true;
      if (dist(a) < 30) StreetLines.react(a, 'punched', { persona: a.persona || undefined, whileDown: true, key: a.key });
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- the player takes a kid's e-bike
  // E within maxD of a kid's bike - ridden (they're shoved off it, the way you'd drag someone out of a car), stood beside
  // in a takeover, or lying in the road after a fall. The kid mouths off (src/streetlines.js) and goes off on foot, the
  // group turns on you; the bike leaves the fleet (src/delivery.js adoptKidBike makes it yours).
  function kidBikeNear(px, pz, maxD) {
    let best = null, bd = maxD;
    for (const a of agents) {
      if (a.kind !== 'kid' || a.gone || a.bikeGone || a.state === 'walkoff') continue;
      const onV = a.state === 'ride', bx = onV ? a.x : a.vx, bz = onV ? a.z : a.vz;
      if (!onV && a.vParked) continue;
      const d = Math.hypot(bx - px, bz - pz); if (d < bd) { bd = d; best = a; }
    }
    return best;
  }
  /** -> { color, scale, x, z, ry, v, fallen, kid } of the bike taken, or null when there's none in reach */
  function takeBike(px, pz, maxD = 2.4) {
    const a = kidBikeNear(px, pz, maxD);
    if (!a) return null;
    const onV = a.state === 'ride';
    const info = { model: a.bikeKind === 'delivery' && EBIKE_D.ready ? 'delivery' : 'kid', color: a.color, scale: vehicleScale(a), x: onV ? a.x : a.vx, z: onV ? a.z : a.vz, ry: onV ? a.heading : a.vh, v: onV ? a.v : 0, fallen: !onV && !!a.vFallen, kid: a };
    if (onV) { const l = Math.hypot(a.x - px, a.z - pz) || 1; knockOff(a, { vx: (a.x - px) / l * 2.4, vz: (a.z - pz) / l * 2.4 }); }
    a.bikeGone = true; a.vParked = true; a.vFallen = false; a.vvx = a.vvz = a.vspin = 0;
    if (a.state === 'stand') { a.state = 'walkoff'; a.walkT = 0; a.modeFn = null; a.v = 0; a.mode = 'stop'; }
    if (a.group) a.group.aggro = true;
    if (a.takeover) a.takeover.aggro = true;
    stats.bikesTaken = (stats.bikesTaken || 0) + 1;
    if (dist(a) < 30) StreetLines.kids(a, { delay: 0.6, key: a.key });
    return info;
  }

  // ---------------------------------------------------------------- the e-bike crew (src/missions/m_crew.js): kids who ride WITH you
  // An ordinary kid group whose "leader" is a stand-in riding where you ride (your track is its trail), so rideFollow
  // does the riding: a gap behind you, side by side in twos, put back onto your track when they lose you out of sight.
  // start() stands them round a spot facing you; go() sets them off after you; end() hands the group a real leader
  // (promote) and they ride off like any other group. Police cars knock them off like any rider (checkCarHits).
  let crew = null;
  const CREW_CRUISE = 15;
  function crewStart(x, z, n = 3, heading = 0) {
    crewEnd();
    const lead = { x, z, v: 0, cruise: CREW_CRUISE, state: 'ride', trail: { pts: [], arc: [], len: 0 }, gone: false };
    const g = { id: seq + 1, members: [], leader: null, goal: null, goalT: 1e9, hopT: 1e9, footT: 0, cutDone: true, lineT: rnd(3, 6), crew: true };
    for (let d = 6; d >= 0; d -= 0.6) pushTrail(lead.trail, x - Math.sin(heading) * d, z - Math.cos(heading) * d, true);
    for (let i = 0; i < n; i++) {
      let sx = x, sz = z;
      for (let t = 0; t < 12; t++) {
        const a = heading + Math.PI + (i - (n - 1) / 2) * 0.9 + rnd(-0.3, 0.3), r = rnd(2.2, 4), px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
        if (R.okSpot(px, pz)) { sx = px; sz = pz; break; }
      }
      const k = makeAgent('kid', sx, sz, heading, { group: g, slot: i + 1, side: i % 2 ? 0.8 : -0.8, mode: 'stop', follow: lead, look: kidLook(true) });
      k.v = 0; k.cruise = CREW_CRUISE; k.crew = true; k.bikeKind = i % 2 ? 'delivery' : 'kid';   // (both e-bikes in the crew)
      k.slot2 = i; k.slotT = rnd(2, 5);
      g.members.push(k);
    }
    groups.push(g);
    crew = { g, lead, kids: g.members, going: false, rowdy: false, falls: 0, wheelies: 0 };
    return crewState();
  }
  function crewGo() { if (!crew) return; crew.going = true; for (const k of crew.kids) if (k.state === 'ride' && k.mode === 'stop') { k.mode = 'crew'; k.modeFn = crewRide; } }
  // Riding WITH you (the owner: "they can come in front of me, on my left or right, drift around"): each kid takes a
  // slot round you - ahead left / ahead right / beside / just behind - and swaps to another every few seconds, racing
  // up or dropping back to get there; now and then one throws a drift (the bike slides out sideways, a skid, then
  // straightens). Far behind and out of sight: put back on your track as rideFollow does.
  const CREW_SLOTS = [[-2.2, 5.5], [2.2, 5.5], [-2.6, 0.5], [2.6, 0.5], [-1.6, -3.5], [1.6, -3.5], [0, 8]];   // [right, ahead] m
  function crewRide(a, dt) {
    const p = player, L = crew?.lead;
    if (!crew || !L) { resume(a); return; }
    const pv = L.v, h = p.heading || 0, fx = Math.sin(h), fz = Math.cos(h), rx = fz, rz = -fx;
    if ((a.slotT -= dt) <= 0) {                                          // a new place in the pack
      a.slotT = rnd(3, 6);
      const taken = new Set(crew.kids.filter(k => k !== a).map(k => k.slot2));
      let n = (a.slot2 + 1 + Math.floor(rng() * (CREW_SLOTS.length - 1))) % CREW_SLOTS.length;
      for (let t = 0; t < CREW_SLOTS.length && taken.has(n); t++) n = (n + 1) % CREW_SLOTS.length;
      a.slot2 = n;
    }
    const sl = CREW_SLOTS[a.slot2 % CREW_SLOTS.length], lead = pv > 2 ? 1 : 0.4;   // (stopped: they bunch up round you)
    let tx = p.x + rx * sl[0] + fx * sl[1] * lead, tz = p.z + rz * sl[0] + fz * sl[1] * lead;
    if (!R.okSpot(tx, tz)) { tx = p.x - fx * 3 + rx * sl[0] * 0.4; tz = p.z - fz * 3 + rz * sl[0] * 0.4; }
    // passing you: from behind or alongside to a slot ahead, out wide on that slot's side first (never through you)
    const rx0 = a.x - p.x, rz0 = a.z - p.z, lon = rx0 * fx + rz0 * fz, lat = rx0 * rx + rz0 * rz;
    const want = sl[1] * lead, side = sl[0] !== 0 ? Math.sign(sl[0]) : (lat >= 0 ? 1 : -1);
    if (want > lon + 1 && lon > -9 && lon < want - 0.5 && Math.abs(lat) < 2.3) {
      const ox = p.x + rx * side * 2.6 + fx * (lon + 3.5), oz = p.z + rz * side * 2.6 + fz * (lon + 3.5);
      if (R.okSpot(ox, oz)) { tx = ox; tz = oz; }
    }
    const dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz), along = dx * fx + dz * fz;   // (+: the slot is ahead of me)
    let vt = clamp(pv + along * 0.9 + (d > 12 ? 4 : 0), 0, Math.max(CREW_CRUISE, pv + 6));
    if (lon < 0 && lon > -3.2 && Math.abs(lat) < 1.1) vt = Math.min(vt, pv * 0.9);   // (right on your back wheel: ease off, don't ram you)
    // aim a little past the slot along your heading, so they ride WITH you rather than at the spot
    steer(a, R, tx + fx * Math.max(3, pv * 0.6), tz + fz * Math.max(3, pv * 0.6), vt, dt, 4.5, 6);
    // a drift now and then: the tail steps out, a skid, back straight
    if (a.driftT > 0) {
      a.driftT -= dt; const k = Math.sin(Math.PI * clamp(1 - a.driftT / a.driftLen, 0, 1));
      a.slip = a.driftDir * 0.75 * k; a.lean = clamp(a.lean - a.driftDir * 0.25 * k, -0.6, 0.6);
      if (k > 0.5 && a.vis && dist(a) < 40 && !a.skidSaid) { a.skidSaid = true; sfx?.skid?.(0.6, 0, 0.8); }
    } else {
      a.slip = (a.slip || 0) * Math.max(0, 1 - dt * 6);
      if (a.v > 6 && rng() < dt * (crew.rowdy ? 0.14 : 0.07)) { a.driftLen = a.driftT = rnd(0.9, 1.6); a.driftDir = rng() < 0.5 ? -1 : 1; a.skidSaid = false; crew.drifts = (crew.drifts || 0) + 1; }
    }
    // blocked (a wall, a tree, a bollard between them and their slot): put back on your track just behind you
    if (a.blockT > 2.5) {
      for (const back of [3 + 1.6 * (a.slot2 % 4), 6, 9, 12]) {
        const q = trailPoint(L.trail, Math.max(0, L.trail.len - back));
        if (R.okSpot(q.x, q.z) && Math.hypot(q.x - p.x, q.z - p.z) > 1.4) { a.x = q.x; a.z = q.z; a.heading = h; a.v = Math.min(pv, a.v); a.blockT = 0; break; }
      }
      if (a.blockT > 2.5) a.blockT = 0;
    }
    // lost you out of sight: back onto your track behind you
    if (d > 45 && !a.vis) { const q = trailPoint(L.trail, Math.max(0, L.trail.len - 6 - 3 * a.slot)); a.x = q.x; a.z = q.z; a.heading = h; a.v = pv; }
  }
  /** the crew pops wheelies with you (secs each): how many could */
  function crewWheelie(secs = 2) {
    if (!crew) return 0;
    let n = 0;
    for (const k of crew.kids) if (!k.gone && k.state === 'ride' && k.v > 2) { k.wheelie = Math.max(k.wheelie, secs); n++; }
    if (n) crew.wheelies++;
    return n;
  }
  function crewUpdate(dt) {
    if (!crew) return;
    const L = crew.lead, p = player;
    L.x = p.x; L.z = p.z; L.v = p.riding ? (p.riding.v || 0) : p.driving ? Math.abs(p.driving.v || 0) : (p.speed || 0);
    if (crew.going) pushTrail(L.trail, p.x, p.z);
    for (const k of crew.kids) {
      if (k.gone) continue;
      if (crew.going) { if (k.state === 'ride' && k.mode !== 'crew') { k.mode = 'crew'; k.modeFn = crewRide; } continue; }   // (back from a fall: round you again)
      // waiting at the spot: turned to face you as you come up
      if (k.state !== 'ride') continue;
      const dx = p.x - k.x, dz = p.z - k.z;
      if (Math.hypot(dx, dz) > 14) continue;
      let dh = Math.atan2(dx, dz) - k.heading; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
      k.heading += dh * Math.min(1, dt * 2);
    }
  }
  function crewEnd() {
    if (!crew) return;
    const { g, kids } = crew;
    g.crew = false; g.goalT = 0; g.hopT = rnd(10, 26);
    for (const k of kids) { k.crew = false; k.cruise = rnd(7, 8.8); k.tArc = undefined; k.slip = 0; k.driftT = 0; if (k.mode === 'crew') { k.mode = 'follow'; k.modeFn = null; } }
    crew = null;
    promote(g);    // (a real leader: they ride off like any other group)
  }
  function crewState() {
    if (!crew) return null;
    let riding = 0, near = 0;
    for (const k of crew.kids) { if (k.gone) continue; if (k.state === 'ride') riding++; if (Math.hypot(k.x - player.x, k.z - player.z) < 18) near++; }
    return { riding, near, total: crew.kids.length, falls: crew.falls, wheelies: crew.wheelies, drifts: crew.drifts || 0, going: crew.going };
  }
  /** a crew kid in reach of (x, z): their x / z (the one the subtitles come from), or null */
  function crewKidNear(x, z, r = 30) {
    if (!crew) return null;
    let best = null, bd = r;
    for (const k of crew.kids) { if (k.gone || k.h.rag) continue; const d = Math.hypot(k.x - x, k.z - z); if (d < bd) { bd = d; best = k; } }
    return best;
  }
  const crewApi = { start: crewStart, go: crewGo, wheelie: crewWheelie, end: crewEnd, state: crewState, near: crewKidNear, get kids() { return crew ? crew.kids : null; }, set rowdy(v) { if (crew) crew.rowdy = !!v; }, get rowdy() { return !!crew?.rowdy; } };

  // ---------------------------------------------------------------- drawing
  const FR = new THREE.Frustum(), PV = new THREE.Matrix4(), SPH = new THREE.Sphere(new THREE.Vector3(), 1.8);
  const _SP = { x: 0, z: 0, heading: 0 };
  function inView(x, y, z) { SPH.center.set(x, y + 0.9, z); return FR.intersectsSphere(SPH); }
  function placeOnVehicle(h, M, y, z, dt, pose = 'ride') {
    if (h.rag) return;
    riderPose(M, y, z, _P, _Q);
    h.root.position.copy(_P); h.root.quaternion.copy(_Q);
    h.update(dt, 0, pose);
    if (h.blob) { h.blob.position.y = -y + 0.02; h.blob.scale.set(0.75, 1, 1.9); }
  }
  function placeOnFoot(h, x, z, heading, speed, dt, pose = 'walk') {
    if (h.rag) return;
    h.root.position.set(x, W.groundY(x, z), z); h.root.quaternion.setFromAxisAngle(_Y, heading);
    h.update(dt, speed, pose);
    if (h.blob) { h.blob.position.y = 0.02; h.blob.scale.set(1, 1, 1); }
  }
  function draw(dt) {
    const cam = ctx.camera;
    if (cam) { cam.updateMatrixWorld(); FR.setFromProjectionMatrix(PV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); }
    const cx = cam ? cam.position.x : player.x, cz = cam ? cam.position.z : player.z;
    fleets.begin();
    // (online the steps are the room's 30 Hz ticks: each rider drawn between the last two - the alpha of online.steps,
    //  ctx.alpha - not where the tick left it, which moved them on 0, 1 or 2 ticks a frame: a kid circling a takeover
    //  wobbled 5 m/s on its owner's screen, sync-world 2026-10-30. Solo: alpha 1, as before)
    const alr = ctx.alpha ? ctx.alpha() : null, blend = alr != null, al = blend ? alr : 1;   // (null: solo - drawn where the step left them)
    for (const a of agents) {
      const onV = a.state === 'ride';
      const tw = blend && a.ox !== undefined && Math.abs(a.x - a.ox) + Math.abs(a.z - a.oz) < 4;
      let ax = tw ? a.ox + (a.x - a.ox) * al : a.x, az = tw ? a.oz + (a.z - a.oz) * al : a.z, ah = tw ? a.oh + wrapA(a.heading - a.oh) * al : a.heading;
      // (resting - RIDER_REST / the sim LOD: stepped every few steps with the time owed - it is drawn on its way meanwhile,
      //  at how it really moved over its last step, not standing until the next step catches it up: online the others' screens draw
      //  their relay of it smoothly and the owner's own copy stood and leapt, out of view or coming into it)
      if (blend && onV && a.restDt > 0) { const k = Math.max(0, a.restDt - (a.stepDt || 0) + al * (a.stepDt || 0)); ax = a.x + (a.mvx || 0) * k; az = a.z + (a.mvz || 0) * k; }
      if (onV && a.schedAt && a.schedAt(_SP)) { ax = _SP.x; az = _SP.z; ah = _SP.heading; }   // (a takeover's circler: where the room's schedule has it now - takeover.js)
      a.drawX = ax; a.drawZ = az;                           // (where it is drawn this frame: src/dev/netdump.js)
      const vx = onV ? ax : a.vx, vz = onV ? az : a.vz;
      const d = Math.abs(ax - cx) + Math.abs(az - cz), dv = Math.abs(vx - cx) + Math.abs(vz - cz);
      const gy = W.groundY(ax, az);
      a.vis = d < SHOW * 1.3 && (!cam || inView(ax, gy, az) || !!a.h.rag);
      const vVis = !a.vParked && dv < SHOW * 1.3 && (!cam || inView(vx, W.groundY(vx, vz), vz));
      // the vehicle
      // (each vehicle sized to its rider - a kid of 0.9 has a bike of 0.9 - so hands meet the bars, feet the pedals)
      // (NOT a.s: that is the rider's distance along the current ride-net edge, src/streetlife/ridenet.js - read as a
      //  scale it drew 4-20 m scooters with the rider posed metres up in the air. Body scale ~0.86-1.06; clamped.)
      const sc = vehicleScale(a);
      // a kid sits on the e-bike's saddle, hands on the grips, feet on the pedals; stopped, the bike tipped onto a foot
      // down (src/bikeseat.js; the Lime riders stand on the deck: the Ride clip)
      let rl = a.lean;
      if (onV && a.kind === 'kid') {
        const S = a.seat || (a.seat = seatState(a.bikeKind === 'delivery' && EBIKE_D.ready ? BIKE_FITS.delivery : BIKE_FITS.kid));
        seatOn(a.h, S, sc / (a.h.body.scale.y || 1), a.lean, a.v, dt);
        rl = S.lean = stopLean(S, a.lean);
      }
      let drawn = false;
      if (vVis) {
        const vy = W.groundY(vx, vz), yaw = onV ? ah + (a.slip || 0) : a.vh, lean = onV ? rl : (a.state === 'stand' ? -0.12 : 0);
        if (a.kind === 'kid') {
          // the wheels roll with the bike (radians; the modelled bike's vertex shader turns them: src/bikeseat.js)
          if (onV && a.v > 0) { a.wheel += a.v * dt / (EBIKE.wheelR * sc); if (a.wheel > 100) a.wheel -= Math.PI * 30; }
          drawn = fleets.bike(vx, vy, vz, yaw, lean, onV ? a.pitch : 0, a.color, a.vFallen && !onV, sc, 0, a.wheel, a.bikeKind === 'delivery' && EBIKE_D.ready ? 'delivery' : 'kid');
        }
        else drawn = fleets.lime(vx, vy, vz, yaw, lean, 0, a.vFallen && !onV, sc);
      }
      a.vDrawn = drawn;                                     // (the vehicle is in its fleet this frame: src/dev/netdump.js)
      // the rider
      a.h.root.visible = a.vis;
      a.h.onScreen = a.vis;
      a.h.culled = !a.vis && d < SHOW * 1.3;                // (hidden only because it is off the camera - src/multiplayer/drawn.js bodyShown, as main.js cullPeople marks the walkers)
      if (a.pillion) a.pillion.h.culled = a.h.culled && !a.pillion.h.rag;
      if (a.pillion) { a.pillion.h.root.visible = a.vis || !!a.pillion.h.rag; a.pillion.h.onScreen = a.vis; }
      if (!a.vis) continue;
      if (onV) {
        const dk = a.kind === 'kid' && a.bikeKind === 'delivery' && EBIKE_D.ready;
        const M = poseMatrix(_M, ax, gy, az, ah + (a.slip || 0), rl, a.pitch, (dk ? EBIKE_D.wheelR : a.kind === 'kid' ? EBIKE.wheelR : 0.13) * sc, (dk ? EBIKE_D.rearZ : a.kind === 'kid' ? EBIKE.rearZ : -0.45) * sc);
        if (a.kind === 'kid') {
          placeOnVehicle(a.h, M, (dk ? EBIKE_D.seatY : EBIKE.seatY) * sc, EBIKE.seatZ * sc, dt);
          if (drawn && a.seat) fleets.crank(a.seat.posed);      // (its cranks where the feet were just posed)
        }
        else {
          unseat(a.h);                         // (a pooled body that last sat on a kid's bike)
          placeOnVehicle(a.h, M, LIME.seatY * sc, LIME.seatZ * sc, dt);
          if (a.pillion && a.pillion.state === 'ride') { unseat(a.pillion.h); placeOnVehicle(a.pillion.h, M, LIME.seatY * sc, LIME.pillionZ * sc, dt); }
        }
      } else if (a.state === 'stand') placeOnFoot(a.h, ax, az, ah, 0, dt, 'walk');
      else if (a.state !== 'fallen') placeOnFoot(a.h, ax, az, ah, a.v, dt, 'walk');
      else if (!a.h.rag) placeOnFoot(a.h, ax, az, ah, 0, dt, 'down');
      if (a.pillion && a.pillion.state === 'walk' && !a.pillion.h.rag) {
        const px = ax - Math.cos(ah) * 0.8, pz = az + Math.sin(ah) * 0.8;
        a.pillion.x = px; a.pillion.z = pz;
        placeOnFoot(a.pillion.h, px, pz, ah, a.state === 'ride' ? 0 : a.v, dt);
      }
    }
    for (const p of parked) {
      const d = Math.abs(p.x - cx) + Math.abs(p.z - cz);
      if (d < SHOW * 1.3 && (!cam || inView(p.x, 0, p.z))) fleets.lime(p.x, W.groundY(p.x, p.z), p.z, p.ry, -0.1, 0, false);
    }
    fleets.end();
  }

  // ---------------------------------------------------------------- the step
  function update(dt, obstacles) {
    stepN++;
    const wanted = ctx.crime?.S?.wanted || 0;
    crewUpdate(dt);
    drainLimbo();
    gatherVehicles();
    const hour = ctx.hour(), day = hour > 7 && hour < 20.5, late = hour > 0.5 && hour < 5.5;
    // keep the numbers up (one spawn every 0.6 s at most), recycle the far ones
    spawnT -= dt;
    if (spawnT <= 0) {
      spawnT = 0.6;
      for (const a of agents.slice()) {
        const d = dist(a);
        const stuck = a.blockT > 6 && !a.vis;
        if ((d > DESPAWN || stuck) && !a.h.rag && !(a.takeover && a.takeover.keep) && !a.crew) { if (stuck) stats.recycled++; removeAgent(a); continue; }   // (the crew riding with you is never recycled: crewRide unsticks them)
        if (a.state === 'walkoff' && ((!a.vis && d > 30) || (a.walkT > 45 && (!sight.ready || hidden(a.x, a.z))))) { removeAgent(a); continue; }   // (never in view)
        // (online, in an area another player owns: theirs - their relay is drawn here; this one goes once out of sight, or
        //  after 2 s in view: never drawn twice for long. A takeover's kid stays with its takeover: takeover.js)
        if (!a.crew && !a.takeover && !a.h.rag && !mine(a.x, a.z)) { a.notMine = (a.notMine || 0) + 0.6; if (!a.vis || a.notMine > 2) { stats.handed = (stats.handed || 0) + 1; removeAgent(a); continue; } }
        else a.notMine = 0;
      }
      for (let i = parked.length - 1; i >= 0; i--) { const p = parked[i]; p.t += 0.6; if (p.t > 60 && Math.hypot(p.x - player.x, p.z - player.z) > 70 && (!sight.ready || hidden(p.x, p.z))) parked.splice(i, 1); }
      for (let i = groups.length - 1; i >= 0; i--) if (!groups[i].members.length) groups.splice(i, 1);
      const limes = agents.filter(a => a.kind === 'scooter' && a.state !== 'walkoff').length;
      const wantLimes = late ? BUDGET.limes[0] : day ? BUDGET.limes[1] : BUDGET.limes[1] - 2;
      const wantGroups = ctx.suppressKids?.() ? 0 : (hour > 14.9 && hour < 21.5) ? BUDGET.kidGroups[1] : (hour > 9 && hour < 23.5) ? 1 : BUDGET.kidGroups[0];
      const room = BUDGET.people - liveCount() - (ctx.reserve?.() || 0);
      if (limes < wantLimes && room > 0) spawnLime();
      else if (groups.length < wantGroups && room > 3) spawnGroup();
    }
    // a group's banter (map fault f0058: the kids never said a word - g.lineT was set at spawn and never counted down):
    // every 6-10 s one of them in view within 35 m says a recorded kid line (src/streetlines.js kids(): the young voices)
    for (const g of groups) {
      if ((g.lineT -= dt) > 0) continue;
      g.lineT = 6 + (((g.id + (g.lines = (g.lines || 0) + 1)) * 2654435761 >>> 0) % 400) / 100;   // (6-10 s; not off Math.random: the seeded runs keep their sequence)
      if (wanted >= 5 || g.aggro) continue;
      const k = g.members.find(m => !m.gone && m.vis && !m.h.rag && !(m.down > 0) && (m.state === 'ride' || m.state === 'stand') && dist(m) < 35);
      if (k) StreetLines.kids(k, { key: k.key, recordedOnly: true });
    }
    for (let i = agents.length - 1; i >= 0; i--) {
      const a = agents[i];
      if (!a) continue;
      // (how it really moved over its last real step - everything that moved it, the pushes off cars and riders too: a
      //  resting one is drawn on at this, draw(); its own ride alone drew a rider pressed against a car riding on and
      //  leaping back at each step that caught it up)
      if (a.mvDt > 0 && !(a.restDt > 0)) { a.mvx = (a.x - a.mvX) / a.mvDt; a.mvz = (a.z - a.mvZ) / a.mvDt; if (Math.abs(a.mvx) + Math.abs(a.mvz) > 20) a.mvx = a.mvz = 0; a.mvDt = 0; }
      a.ox = a.x; a.oz = a.z; a.oh = a.heading; a.stepDt = dt;   // (the step before: draw() blends from here online - ctx.alpha)
      a.age += dt;
      if (a.gone) continue;
      const dP = Math.abs(a.x - player.x) + Math.abs(a.z - player.z);
      a.near = dP < 80;                                                   // (Manhattan: ~60 m)
      if (rests(a, dP, dt, wanted)) {                                     // (RIDER_REST: off screen, away from you)
        a.restDt = (a.restDt || 0) + dt; stats.rests++;
        if (obstacles && a.obOn) obstacles.push(a.ob);                    // (still where the traffic last saw them)
        continue;
      }
      const adt = dt + (a.restDt || 0);
      if (a.restDt > 0 && a.state === 'ride') { a.ox += (a.mvx || 0) * a.restDt; a.oz += (a.mvz || 0) * a.restDt; }   // (where draw() had it on its way through the rest: blended on from there)
      a.restDt = 0;
      a.mvX = a.x; a.mvZ = a.z; a.mvDt = adt;
      switch (a.state) {
        case 'ride': ride(a, adt); break;
        case 'fallen': slideVehicle(a, adt); if (!a.h.rag && a.down > 0) a.down -= adt; if (!a.h.rag && !(a.down > 0)) { a.down = 0; a.state = 'recover'; a.recT = 0; } break;
        case 'recover': slideVehicle(a, adt); recover(a, adt); break;
        case 'walkoff': a.walkT += adt; if (a.mode === 'path') { ENV.vmax = undefined; ENV.dodge = 0; ENV.goal = null; ENV.crossing = crossingGo; stepPath(a, R, adt, ENV); } break;
        case 'stand': if (a.modeFn) a.modeFn(a, adt); break;
      }
      if (a.gone) continue;
      if (a.state === 'ride' && (a.near || a.vis)) { contacts(a, adt); playerContact(a); }
      else if (a.state === 'stand' && !player.riding && !player.driving) {   // (standing about: you walk round them, not through)
        const dx = a.x - player.x, dz = a.z - player.z, d = Math.hypot(dx, dz);
        if (d < 0.55 && d > 1e-3) { const k = (0.55 - d) / d; player.x -= dx * k; player.z -= dz * k; }
      }
      if ((a.state === 'ride' || a.state === 'stand') && (a.near || a.vis) && (R.isRoadAt(a.x, a.z) || a.mode === 'lane')) checkCarHits(a);
      if ((a.state === 'ride' || a.state === 'stand') && (a.near || a.vis)) carBodies(a, adt);   // (f0034: never inside a car, moving or standing)
      if (a.pillion && a.pillion.state === 'walk' && a.state === 'ride') a.pillion.state = 'ride';
      // traffic sees riders on the road (and kids standing in it)
      a.obOn = false;
      if (obstacles && (a.state === 'ride' || a.state === 'stand' || a.state === 'recover' || a.state === 'fallen') && R.isRoadAt(a.x, a.z)) {
        const ob = a.ob || (a.ob = { x: 0, z: 0, r: 0.5, kind: 'rider', rider: a });
        ob.x = a.x; ob.z = a.z; ob.r = a.state === 'ride' ? 0.55 : 0.45;
        obstacles.push(ob); a.obOn = true;
      }
    }
  }
  // RIDER_REST: a rider nobody can see (a.vis from the last draw), not near you, riding or walking off calmly, steps on
  // every `every`-th step with the time of the steps between. Never near you, at five stars, in a takeover, an angry
  // group, a ragdoll or just after a hit.
  let stepN = 0;
  // With the simulation LOD on (ctx.simLod: phones, src/simlod.js) the same calm riders are also batched by distance in
  // view: within ~60-75 m every step; further, 15 times a second in view, 5 out of it, ~3 as far-off proxies (RIDER_SIMLOD)
  function rests(a, dP, dt, wanted) {
    const o = RIDER_REST;
    if (!o.on || (a.state !== 'ride' && a.state !== 'walkoff') || wanted >= 5) return false;
    if (a.takeover || a.group?.aggro || a.h.rag || a.pillion?.h.rag || a.hitCd > 0) return false;
    if (ctx.simLod) {
      const s = a.sim || (a.sim = simState()), d = Math.hypot(a.x - player.x, a.z - player.z);
      const t = simTier(s, d, dt, RIDER_SIMLOD, { seen: a.vis === true || a.vis === false ? a.vis : undefined });
      if (t !== ACTIVE) return (a.restDt || 0) + dt < maxOwed(t, RIDER_SIMLOD, a.vis) - 1e-9;
    }
    if (a.vis !== false || dP < o.near) return false;
    return (stepN + a.id) % o.every !== 0 && (a.restDt || 0) + dt < o.max;
  }

  return { agents, parked, groups, stats, hitLog, update, draw, punch, knockOff, makeAgent, spawnKid, spawnLime, spawnGroup, removeAgent, resume, hidden,
    trailPoint, liveCount, playerContact, release: removeAgent, hopToFootpath, hopToRoad, cutAcross, takeBike, kidBikeNear, crew: crewApi };
}
