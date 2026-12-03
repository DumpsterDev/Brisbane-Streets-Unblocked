// AI traffic on the real Brisbane lane graph (src/osm/roadnet.js).
// Same public API as the old grid Traffic (src/vehicles.js): cars[], visual[], flows[], ferries[],
// update(dt, time, obstacles, onHit, sfx, player), forEachBox(fn).
//   - left-hand traffic, one-ways, lanes; random turns (no U-turns except dead ends), smooth junction curves
//   - IDM car following along the planned path, corner slowing, red/amber stop lines, amber commitment
//   - junction manners: yield to cars already in conflicting turns, right turns give way to oncoming traffic,
//     minor roads give way to major roads, and nobody enters a junction without room to leave it
//   - buses ('bus' / 'glider') stop at real bus stops with their doors open; busways are buses only
//   - traffic lives around the player: cars beyond 340 m (or beyond 200 m behind a building), outside the play area,
//     or stuck (> 8 s out of your sight, 45 s in it: TRAFFIC_STUCK) are recycled onto lanes 60-190 m away (closer than
//     150 m only if hidden behind a building); a lane blocked by something standing in it is planned round
//   - flows: visual-only traffic on the elevated decks (Riverside Expressway etc.) at deck height
//   - ferries: CityCats between North Quay, South Bank, QUT Gardens Point and Riverside
// (no import of the renderer's asset code: the game hands in setBusDoors / animateWheels / disposeMesh through opts, so
//  the same module runs a room's traffic on the server - src/multiplayer, server/traffic.mjs - with plain mesh stubs)
import { boxContact } from '../vehicle-contact.js';
import { WATER_Y } from './data.js';
import { mulberry32 } from './roadnet.js';
import { isPoliceType } from '../vehicle-catalog.js';
import { trafficTraits } from '../vehicle-physics.js';
import { trafficLights, lightsOf, lightsOff, IND } from '../vehicle-light-state.js';
import { pickRoute, applyRoute, busNetwork } from '../bus-routes.js';
import { CIVILIAN_MIX, civilianType, driverFor, isSpecial } from '../vehicle-roles.js';
import { sight, SIGHT as VIEW } from '../sight.js';   // (what the player can see now: cars appear and go out of it)
import { SIMLOD, ACTIVE, simState, tier as simTier, due as simDue, timeToContact, tierCounts } from '../simlod.js';

export const CAR_COLORS = [0xffffff, 0xffffff, 0xf0f0f0, 0xb8bcc0, 0x9ea3a8, 0x1b1b1d, 0x2b2f36, 0x1e3a6b, 0x8a1c1c, 0x3d5a45, 0xd9d2c0, 0x6b7c8f, 0xc85a1a];   // (exported: the online mode colours the room's traffic by index)
// The civilian mix (initial cars, replacements, parked cars, deck flows): src/vehicle-roles.js CIVILIAN_MIX (weighted:
// about one car in five a ute). No special type may go in here (QPS, SERT, taxi, bus: vehicle-roles.js SPECIAL): a
// police car is only ever the patrol car(s) added on purpose (opts.police), with c.police set, and its driver is an
// officer (src/crime.js ejectOfficer); taxis and buses are opts.taxis / opts.buses. tools/test_traffic.mjs and
// tools/test_spawns.mjs check it.
export const CIVILIAN_TYPES = Object.freeze(CIVILIAN_MIX.map(([t]) => t).filter(t => !isSpecial(t)));
const TURN_W = { S: 3, L: 1.3, R: 1.1, U: 0.02 };
const B_COMF = 2.2;           // comfortable deceleration (m/s^2)
const LOOK_MIN = 45;
// Jams (2026-10-04): a car held > `hold` s by something standing in the road (a police unit its crew bailed out of, an
// abandoned car, a kids' takeover) marks its lane (or junction turn) blocked for `block` s: the cars behind that hadn't
// reached the turn into it plan another way (or let a bus at a stop be), so no queue builds back into the junctions.
// A stuck car out of your sight is put back on the road elsewhere after `hidden` s; in view after `seen` s at most.
export const TRAFFIC_STUCK = { hold: 2.5, block: 12, hidden: 8, seen: 45, busLane: 0.15, blockedW: 0.002 };

// scratch footprints (same shape as vehicle-contact.js footprint()) so the per-car contact test allocates nothing
const FP_A = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, FP_B = { ...FP_A }, FP_C = { ...FP_A };
// a parked car's footprint sampled for the lanes it stands in (m along / across it from the bay's middle), and how close
// a lane's centre line may come before a car (bus, on a bus lane) driving it would touch the parked one
export const PARK_FIT = Object.freeze({ along: Object.freeze([-2.4, -1.2, 0, 1.2, 2.4]), across: Object.freeze([-0.95, 0, 0.95]), car: 1.05, bus: 1.3 });
function fp(o, x, z, dx, dz, len, wid) { o.x = x; o.z = z; o.fx = dx; o.fz = dz; o.hl = len / 2; o.hw = wid / 2; return o; }
// Levels (map faults f0024 / f0025, 2026-10-06): an obstacle that says where its feet are (ob.y: the player, main.js
// playerOb, up on a deck or down on the street) only meets the cars at its level - a car on the expressway and a
// person on the street under it are LEVEL_GAP or more apart (about a car's height). Obstacles without a y are
// street-level people.
export const LEVEL_GAP = 1.6;
const offLevel = (ob, y) => ob.y !== undefined && Number.isFinite(y) && Math.abs(ob.y - y) > LEVEL_GAP;

function idm(v, v0, gap, dv, a, s0) {
  const ss = s0 + Math.max(0, v * 1.25 + v * dv / (2 * Math.sqrt(a * B_COMF)));
  const g = gap > 0.05 ? gap : 0.05;
  const r = v / (v0 > 0.1 ? v0 : 0.1);
  return a * (1 - r * r * r * r - (ss / g) * (ss / g));
}

export class Traffic {
  /**
   * @param scene THREE.Scene (anything with add/remove)
   * @param W world from loadWorld()
   * @param RN road network from buildRoadNet(W)
   * @param makeVehicleMesh (type, color) -> Object3D with userData {len, wid, doors?, beacons?}
   * @param opts {count=70, buses=8, taxis=5, police=1, flows=26, ferries=2, center:{x,z}, seed,
   *   recycleDist=340 (hidden cars beyond hiddenRecycle=200 go too), spawnMin=60, spawnMax=190, visMin=150 (closer spawns
   *   must be hidden behind a building), hideDist=0 (no mesh hiding)}
   */
  constructor(scene, W, RN, makeVehicleMesh, opts = {}) {
    this.scene = scene; this.W = W; this.RN = RN; this.makeMesh = makeVehicleMesh;
    // (opts.unseenAt(x, z, len): the room's traffic (server/traffic.mjs) - true when no player can see a car there: every
    //  one more than UNSEEN_ALL m off, or behind a building from it; used for every spawn and respawn spot, and in place
    //  of this one player's view for a stuck car, a dead end and the play-area recycling - a car was put back on the road
    //  in front of whoever was not the nearest player: AUDIT_2026-11-02 section 3.4)
    this.o = Object.assign({ count: 70, buses: 8, taxis: 5, police: 1, flows: 26, ferries: 2, recycleDist: 340, hiddenRecycle: 200, spawnMin: 60, spawnMax: 190, visMin: 150, hideDist: 0, initRadius: 260, unseenAt: null }, opts);
    this._frame = 0; this._blocks = [];
    this.rng = mulberry32(opts.seed ?? 20260928);
    this.E = RN.edges;
    for (const e of this.E) if (e.blockT === undefined) e.blockT = 0;   // (_blockEdge; set on every edge up front: one shape)
    for (const e of this.E) e.parkedIn = false;                          // (park: a kerb lane cars are parked in)
    // (a lane's occupants are this traffic's cars: a Traffic built earlier on the same network - tests build several -
    //  left its cars in the lanes it last filled, ghosts the new cars queued behind for good)
    for (const e of this.E) if (e.occ && e.occ.length) e.occ.length = 0;
    this.cars = [];
    this.visual = [];
    this.flows = [];
    this.ferries = [];
    this.onNewCar = null;            // hook(car) for meshes created after construction (e.g. headlights)
    // buses (src/bus-routes.js): onBusStop(bus, stop) when a bus pulls up at a stop (its doors open; set bus.dwell longer
    // to hold it for people still boarding), onBusDepart(bus) when it pulls out, onBusRoute(bus) when it gets a route
    this.onBusStop = null; this.onBusDepart = null; this.onBusRoute = null;
    // police near trouble (main.js): hotspot = {x, z} where trouble is (a fight, a wanted suspect), or null. The patrol
    // car's turns lean towards it; respond(car) -> true when src/crime.js takes the patrol car on as a pursuit unit
    this.hotspot = null; this.respond = null; this.wanted = () => 0;
    this._patrolT = 0;
    this.stats = { respawnFar: 0, respawnStuck: 0, respawnDead: 0, stuckEvents: 0, busDwells: 0, redStops: 0, boarded: 0, alighted: 0, patrolResponses: 0, patrolRestored: 0, blockedLanes: 0, replans: 0,
      respawnParked: 0, parkedLanes: 0, parkSkipped: 0, staticHolds: 0, respawnCleared: 0 };
    this.busNet = busNetwork(this.E);   // lanes and turns a bus route runs on: buses spawn and keep to them
    this._occ = [];
    this._noSpawn = [];                                    // (clearArea: boxes no car may appear in, until their time)
    this._stamp = 0; this._blk = null;
    this._tmp = { x: 0, z: 0, dx: 0, dz: 1, seg: 0 };
    const sq = W.cityhall && (W.cityhall.squareCentre || [W.cityhall.x, W.cityhall.z]);
    this.center = opts.center || (sq ? { x: sq[0] ?? sq.x, z: sq[1] ?? sq.z } : { x: 0, z: 0 });
    const R = this.rng, pick = a => a[Math.floor(R() * a.length)];
    const nCars = this.o.count - this.o.buses - this.o.taxis - this.o.police;
    for (let k = 0; k < this.o.buses; k++) this._add(k % 3 === 2 ? 'glider' : 'bus', 0xffffff, true);
    for (let k = 0; k < this.o.taxis; k++) this._add('taxi', 0x111111, true);
    for (let k = 0; k < this.o.police; k++) { const c = this._add('police', 0xffffff, true); if (c) { c.siren = false; this.police = c; } }
    for (let k = 0; k < nCars; k++) this._add(civilianType(R()), pick(CAR_COLORS), true);
    this._target = this.cars.length; this._topT = 0;
    if (this.o.flows) this._makeFlows(this.o.flows);
    if (this.o.ferries) this.addFerries();
  }

  // ---------------------------------------------------------------- cars
  _add(type, color, initial, x = this.center.x, z = this.center.z) {
    const mesh = this.makeMesh(type, color);
    const bus = type === 'bus' || type === 'glider';
    const R = this.rng;
    const c = { mesh, type, color, bus, police: isPoliceType(type), len: mesh.userData?.len || (bus ? 12.5 : 4.6), wid: mesh.userData?.wid || (bus ? 2.5 : 1.85),
      x: 0, z: 0, dx: 0, dz: 1, v: 0, e: -1, s: 0, seg: 0, path: [], dwell: 0, served: -1, siren: false,
      // (src/vehicle-physics.js trafficTraits: heavier utes and vans pull away slower and cruise a little slower)
      drv: (0.9 + R() * 0.22) * trafficTraits(type, mesh.userData?.model).drv, amax: bus ? 1.1 : trafficTraits(type, mesh.userData?.model).amax - 0.3 + R() * 0.6, stuckT: 0, honkT: 0, blockedT: 0, commit: -1, yieldT: 0,
      cause: 0, why: 0, acc: 0, blk: null, _seen: 0, legit: true, deadEnd: false, y: 0, ry: 0, grade: 0,
      driver: driverFor(type, R), route: null, stopAt: null, pullOutT: 0, hired: type === 'taxi' && R() < 0.45,
      obk: null, obT: 0, obNext: 0 };   // (what holds it in the road: _blockEdge. Declared here: one object shape for every car)
    // (a QPS car coming on duty: out of sight to VIEW.far, not just visMin - src/sight.js; the wider fallback ring out of
    //  sight too while the camera is known: nothing appears in view nearer than that)
    const vis = !initial && c.police && sight.ready ? Math.max(this.o.visMin, VIEW.far) : this.o.visMin;
    const ok = initial ? this._spawnNear(c, x, z, 0, this.o.initRadius) : this._spawnNear(c, x, z, this.o.spawnMin, this.o.spawnMax, vis);
    if (!ok && !this._spawnNear(c, x, z, initial ? 0 : this.o.visMin, 5000, initial || !sight.ready ? 0 : Math.max(vis, VIEW.far))) return null;
    this.cars.push(c);
    this.scene.add(mesh);
    if (bus) this._route(c);
    if (!initial && this.onNewCar) this.onNewCar(c);
    return c;
  }
  /** a route for bus c (src/bus-routes.js): its number, the end it shows (from the way it faces), a fleet number */
  _route(c) {
    c.route = applyRoute(c.mesh, pickRoute(c.type === 'glider', c.x, c.z, c.dx, c.dz, this.center, this.rng));
    this.onBusRoute?.(c);
  }
  /** Put car c on a free lane between minD and maxD from (x,z). */
  _spawnNear(c, x, z, minD, maxD, visMin = 0) {
    const RN = this.RN, tries = c.bus ? 24 : 12;
    for (let t = 0; t < tries; t++) {
      const sp = RN.randomLaneNear(x, z, minD, maxD, this.rng, c.bus, visMin);
      if (!sp) continue;
      const e = sp.edge;
      if (c.bus ? !e.busOk : !e.car) continue;
      if (c.bus && !this.busNet[e.i]) continue;            // buses only on a bus route (src/bus-routes.js busNetwork)
      if (e.len < c.len + 8) continue;
      if (e.blockT > this._time) continue;                 // (not into a lane something's standing in: _blockEdge)
      if (e.parkedIn) continue;                            // (nor a kerb lane cars are parked in: park)
      const s = Math.max(c.len / 2 + 1, Math.min(e.len - c.len / 2 - 1, sp.s));
      if (!this._clearSpot(e, s, c.len)) continue;          // (not in a building, the Mall, or off the play area)
      if (this._noSpawn.length && this._inNoSpawn(this._sample(e, s, null), c.len)) continue;   // (not where something is appearing: clearArea)
      if (this.o.unseenAt && !this._unseenSpot(e, s, c)) continue;   // (the room: not where any player would see it appear)
      if (visMin && s !== sp.s) {                          // (moved along the lane to fit: still out of sight there)
        const q = this._sample(e, s, null), dq = Math.hypot(q.x - x, q.z - z);
        if (dq < visMin && RN.hiddenFrom && !RN.hiddenFrom(x, z, q.x, q.z, visMin, c.bus ? 6.5 : 3)) continue;
      }
      let clash = false;
      for (const o of this.cars) {
        if (o === c) continue;
        if (o.e === e.i && Math.abs(o.s - s) < (o.len + c.len) / 2 + 6) { clash = true; break; }
        if (Math.abs(o.x - sp.x) < 9 && Math.abs(o.z - sp.z) < 9) { clash = true; break; }
      }
      if (clash) continue;
      this._place(c, e.i, s);
      c.v = Math.min(e.vlim * 0.6, 7);
      return true;
    }
    return false;
  }
  /** A spot a vehicle may appear on: no part of it in a building (lanes OSM runs under one - Briggs Lane, Clark Lane,
   *  the busway under the Cultural Centre - are driven through, never appeared in), in the Queen Street Mall, or off the
   *  play area (Kangaroo Point is scenery). tools/test_spawns.mjs audits 1000 spawns. */
  _clearSpot(e, s, len) {
    const W = this.W;
    for (let k = -1; k <= 1; k++) {
      const t = this._sample(e, Math.max(0, Math.min(e.len, s + k * len / 2)), null);
      const code = W.surfaceAt ? W.surfaceAt(t.x, t.z) : 2;
      if (code === 6 || code === 12) return false;
      if (W.playable && !W.playable(t.x, t.z)) return false;
    }
    return true;
  }
  _place(c, ei, s) {
    const e = this.E[ei];
    c.e = ei; c.s = s; c.seg = 0; c.path.length = 0; c.dwell = 0; c.stuckT = 0; c.commit = -1; c.yieldT = 0; c.deadEnd = false; c.blockedT = 0;
    this._sample(e, s, c);
    c.x = this._tmp.x; c.z = this._tmp.z; c.dx = this._tmp.dx; c.dz = this._tmp.dz; c.seg = this._tmp.seg;
    c.y = this._yOn(e, s, this._tmp, c);
    c.mesh.position.set(c.x, c.y, c.z);
    c.mesh.rotation.set(-Math.atan(c.grade), Math.atan2(c.dx, c.dz), 0, 'YXZ');
    if (!this.o.hideDist) c.mesh.visible = true;          // (with hideDist the next update decides)
    if (c.mesh.userData?.doors?.length && c.mesh.userData.doorP) { c.mesh.userData.doorP = 0; this.o.setBusDoors?.(c.mesh, 0); }
  }
  _sample(e, s, hint) {
    const P = e.pts, C = e.cum, n = P.length;
    let i = hint && hint.seg < n - 1 ? hint.seg : 0;
    if (C[i] > s) i = 0;
    while (i < n - 2 && C[i + 1] < s) i++;
    const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6;
    let t = (s - C[i]) / l; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const o = this._tmp;
    o.x = a[0] + (b[0] - a[0]) * t; o.z = a[1] + (b[1] - a[1]) * t;
    o.dx = (b[0] - a[0]) / l; o.dz = (b[1] - a[1]) / l; o.seg = i; o.t = t;
    return o;
  }
  // Height on a lane at arc length s (t: its _sample): a raised overpass's lanes carry per-point deck heights
  // (roadnet.js, src/osm/overpass.js), the rest a straight y0 -> y1. Sets c.grade (rise per metre) for the pitch.
  _yOn(e, s, t, c) {
    if (e.ys) {
      const i = t.seg, j = Math.min(e.ys.length - 1, i + 1), y0 = e.ys[i], y1 = e.ys[j];
      c.grade = (y1 - y0) / ((e.cum[j] - e.cum[i]) || 1);
      return y0 + (y1 - y0) * t.t;
    }
    c.grade = (e.y1 - e.y0) / (e.len || 1);
    return e.y0 + (e.y1 - e.y0) * (s / (e.len || 1));
  }
  _allowed(c, e) { return c.bus ? e.busOk : e.car; }
  _choose(c, ei) {
    const E = this.E, e = E[ei];
    if (e.kind === 1) { const b = e.out[0]; return b !== undefined && this._allowed(c, E[b]) ? b : -1; }
    let tot = 0;
    const W8 = this._w || (this._w = new Float64Array(16));
    const n = Math.min(16, e.out.length);
    for (let k = 0; k < n; k++) {
      const T = E[e.out[k]], B = E[T.out[0]];
      let w = 0;
      if (this._allowed(c, T) && this._allowed(c, B)) {
        w = TURN_W[T.cls] || 1;
        if (c.bus) {
          w *= this.busNet[B.i] ? 10 : 0.05;                      // a bus keeps to its route (off it only where it must)
          if (B.lane === 0) w *= 3; if (B.stops) w *= 2; if (B.bus) w *= 2;
        } else if (B.lane === 0 && B.nl > 1 && B.stops) {
          w *= 0.6;                                                       // cars drift away from kerbside bus stops
          for (let j = 0; j < B.occ.length; j++) if (B.occ[j].bus && B.occ[j].dwell > 0) { w *= TRAFFIC_STUCK.busLane; break; }   // (and round a bus at one)
        }
        if (T.blockT > this._time || B.blockT > this._time) w *= TRAFFIC_STUCK.blockedW;   // something standing in it (_blockEdge)
        if (B.parkedIn) w *= TRAFFIC_STUCK.blockedW;   // (f0030: a kerb lane with cars parked in it - the next lane over)
        // the patrol car drifts towards trouble (main.js hotspot: a fight, a wanted suspect)
        if (c.police && this.hotspot) {
          const hx = this.hotspot.x - B.pts[0][0], hz = this.hotspot.z - B.pts[0][1], hl = Math.hypot(hx, hz) || 1;
          const P = B.pts, n = P.length - 1, bx = P[n][0] - P[0][0], bz = P[n][1] - P[0][1], bl = Math.hypot(bx, bz) || 1;
          w *= 1 + 3 * Math.max(0, (bx * hx + bz * hz) / (bl * hl));
        }
      }
      W8[k] = w; tot += w;
    }
    if (tot <= 0) return -1;
    let r = this.rng() * tot;
    for (let k = 0; k < n; k++) { r -= W8[k]; if (r <= 0 && W8[k] > 0) return e.out[k]; }
    for (let k = n - 1; k >= 0; k--) if (W8[k] > 0) return e.out[k];
    return -1;
  }
  /** Lane / turn B has something standing in it (a car held there > TRAFFIC_STUCK.hold s): blocked for a while, and
   *  the cars that planned into it and can still think again (not already at the turn) plan another way. */
  _blockEdge(B, time, depth = 0) {
    const was = B.blockT > time;
    B.blockT = time + TRAFFIC_STUCK.block;
    const E = this.E;
    // a lane whose every way on leads into blocked ones (a run of lanes with no turn-off) is as good as blocked: back
    // up to the last junction with a choice (up to 8 lanes back), so the cars plan round it there
    if (depth < 8) {
      const IN = this._in || (this._in = (() => { const m = E.map(() => []); for (const X of E) for (const o of X.out) m[o]?.push(X.i); return m; })());
      const back = B.kind === 1 ? [B.a] : IN[B.i].map(t => E[t].a);
      for (const li of back) {
        const L = E[li];
        if (!L || L.blockT >= time + TRAFFIC_STUCK.block - 1e-6) continue;   // (done already)
        if (L.out.every(t => !E[t].car || E[t].blockT > time || E[E[t].out[0]]?.blockT > time || !E[E[t].out[0]]?.car)) this._blockEdge(L, time, depth + 1);
      }
    }
    if (was) return;
    this.stats.blockedLanes++;
    for (const o of this.cars) {
      const i = o.path.indexOf(B.i);
      if (i < 0) continue;
      const cut = B.kind === 1 ? i : i - 1;              // (from the turn into it on)
      if (cut < 0) continue;
      if (cut === 0) { const E0 = E[o.e]; if (E0.kind === 1 || E0.len - o.s - o.len / 2 < o.v * o.v / 4 + 8) continue; }   // (too late to change)
      o.path.length = cut; o.deadEnd = false; this.stats.replans++;
    }
  }
  _ensurePath(c) {
    const E = this.E;
    let d = E[c.e].len - c.s;
    for (let k = 0; k < c.path.length; k++) d += E[c.path[k]].len;
    let last = c.path.length ? c.path[c.path.length - 1] : c.e;
    while (!c.deadEnd && (d < 110 || c.path.length < 3) && c.path.length < 14) {
      const nx = this._choose(c, last);
      if (nx < 0) { c.deadEnd = true; break; }
      c.path.push(nx); d += E[nx].len; last = nx;
    }
  }
  _respawn(c, why, player) {
    this.stats[why]++;
    const px = player ? player.x : this.center.x, pz = player ? player.z : this.center.z;
    // (out of sight: src/sight.js via randomLaneNear's visMin - the wider rings too, to VIEW.far, while the camera is known)
    const far = sight.ready && player ? VIEW.far : 0;
    if (!this._spawnNear(c, px, pz, this.o.spawnMin, this.o.spawnMax, this.o.visMin) && !this._spawnNear(c, px, pz, this.o.visMin, 800, far)) this._spawnNear(c, px, pz, 0, 5000, far);
    c.served = -1;
    // out of sight and back on the road somewhere else: as good as a different vehicle (another route, another fare)
    c.stopAt = null; c.pullOutT = 0; c.siren = false;
    c.driver = driverFor(c.type, this.rng);
    if (c.type === 'taxi') c.hired = this.rng() < 0.45;
    if (c.bus) this._route(c);
  }
  /** (the room) nobody can see a car at s along edge e (opts.unseenAt) */
  _unseenSpot(e, s, c) { const q = this._sample(e, s, null); return this.o.unseenAt(q.x, q.z, c.len); }
  _occupy(c) { const e = this.E[c.e]; if (!e.occ.length) this._occ.push(e); e.occ.push(c); }
  _unoccupy(c) { const o = this.E[c.e].occ, i = o.indexOf(c); if (i >= 0) o.splice(i, 1); }
  _stopAcc(c, dist, v0, s0) { return idm(c.v, v0, dist - c.len / 2, c.v, c.amax, s0); }
  /** Deceleration needed to take an edge with speed limit vlim at distance x ahead. */
  _cornerAcc(c, vlim, x) {
    const va = Math.sqrt(vlim * vlim + 2 * 2.0 * (x > 0 ? x : 0));
    if (c.v > va) return -Math.min(6, (c.v - va) * 3 + 0.5);
    const r = c.v / va; return c.amax * (1 - r * r * r * r);
  }
  /**
   * Must the car wait before entering junction turn T (= c.path[k])? Returns 0 = go, 1 = a conflicting turn is occupied,
   * 2 = give way to an approaching car, 3 = no room after the junction, 4 = would stop in the junction at a red light ahead.
   */
  _mustYield(c, T, k, time) {
    const E = this.E, RN = this.RN;
    // a car still on a conflicting turn (not in its last half metre) holds us
    const holds = (o, C) => o !== c && o.s < C.len - 0.5;
    // junction nodes a few metres apart (Turbot / Albert / Roma St) are one intersection: don't enter the first if
    // a conflicting turn in the next is taken, or we'd stop inside it, across that car's path (a knot neither can
    // leave)
    for (let q = k + 1, gap = 0; q < c.path.length && gap < 10; q++) {
      const P = E[c.path[q]];
      if (P.kind === 1 && P.conf) for (let i = 0; i < P.conf.length; i++) {
        const C = E[P.conf[i]];
        for (let j = 0; j < C.occ.length; j++) { const o = C.occ[j]; if (holds(o, C)) { this._blk = o; return 1; } }
      }
      gap += P.kind === 1 ? 0 : P.len;
    }
    if (T.conf) for (let i = 0; i < T.conf.length; i++) {
      const C = E[T.conf[i]];
      for (let j = 0; j < C.occ.length; j++) { const o = C.occ[j]; if (holds(o, C)) { this._blk = o; return 1; } }
      const B = E[C.b];                       // long vehicles whose tail still hangs back in the junction
      for (let j = 0; j < B.occ.length; j++) { const o = B.occ[j]; if (o !== c && o.s - o.len / 2 < 0.5) { this._blk = o; return 1; } }
      const A = E[C.a];                       // someone about to enter it who can no longer stop comfortably
      for (let j = 0; j < A.occ.length; j++) {
        const o = A.occ[j];
        if (o === c || o.path[0] !== C.i || o.v < 2) continue;
        const dd = A.len - o.s - o.len / 2;
        if (dd < o.v * o.v / 6 + 1) { this._blk = o; return 2; }
      }
    }
    if (T.yieldTo && c.yieldT < 12) for (let i = 0; i < T.yieldTo.length; i++) {
      const Ci = T.yieldTo[i], C = E[Ci], A = E[C.a];
      if (A.sig && RN.signalState(A.sig.j, A.sig.g, time) === 'R') continue;
      for (let j = 0; j < A.occ.length; j++) {
        const o = A.occ[j];
        if (o.path[0] !== Ci || o.v < 0.8) continue;
        const dd = A.len - o.s - o.len / 2;
        if (dd < 40 && dd / o.v < 3.6) { this._blk = o; return 2; }
      }
    }
    // don't block the box: room for the whole car after the turn, and no red stop line inside that room
    if (RN.nodes[T.node].deg >= 3 || T.jn >= 0) {
      let room = 0;
      for (let q = k + 1; q < c.path.length && room < c.len + 6; q++) {
        const Q = E[c.path[q]];
        let rear = Infinity, slow = false, rc = null;
        for (let j = 0; j < Q.occ.length; j++) { const o = Q.occ[j]; if (o === c) continue; const r = o.s - o.len / 2; if (r < rear) { rear = r; slow = o.v < 2.5; rc = o; } }
        if (Q.sig && room + Q.sig.s < c.len + 1.5 && (rear === Infinity || rear > Q.sig.s) && RN.signalState(Q.sig.j, Q.sig.g, time) !== 'G') return 4;
        if (rear < Infinity) { this._blk = rc; return slow && room + rear < c.len + 2.5 ? 3 : 0; }
        room += Q.len;
      }
    }
    return 0;
  }

  /** how many cars are in each simulation LOD tier (src/simlod.js): { active, reduced, proxy } */
  simStats() { return tierCounts(this.cars); }
  update(dt, time, obstacles, onHit, sfx, player) {
    if (dt > 0.1) dt = 0.1;
    const E = this.E, RN = this.RN, cars = this.cars;
    // occupancy
    for (const e of this._occ) e.occ.length = 0;
    this._occ.length = 0;
    for (const c of cars) if (c.e >= 0) this._occupy(c);
    const px0 = player ? player.x : this.center.x, pz0 = player ? player.z : this.center.z;
    // several people to keep traffic around (a room's players: opts.focus): each car against the nearest of them
    const F = this.o.focus ? this.o.focus() : null, nF = F ? F.length : 0;
    let px = px0, pz = pz0;
    const focusOf = c => { if (!nF) return null; let bd = Infinity, f = F[0]; for (let q = 0; q < nF; q++) { const g = F[q], d2 = (c.x - g.x) * (c.x - g.x) + (c.z - g.z) * (c.z - g.z); if (d2 < bd) { bd = d2; f = g; } } return f; };
    const turnOf = () => (nF ? F[(this._fIdx = ((this._fIdx || 0) + 1) % nF)] : player);   // (respawns and replacements: round the people in turn)
    const recycle2 = this.o.recycleDist * this.o.recycleDist, hr2 = this.o.hiddenRecycle * this.o.hiddenRecycle, hide2 = this.o.hideDist * this.o.hideDist;
    this._frame++; this._time = time; this._player = player || null;
    if (this._noSpawn.length) for (let i = this._noSpawn.length - 1; i >= 0; i--) if (this._noSpawn[i].until <= time) this._noSpawn.splice(i, 1);
    // lanes blocked by something standing in them stay blocked while it's still there (checked a few times a second)
    if (this._blocks.length && this._frame % 8 === 0) {
      for (let i = this._blocks.length - 1; i >= 0; i--) {
        const b = this._blocks[i];
        let here = false;
        for (let j = 0; j < obstacles.length && !here; j++) { const o = obstacles[j]; here = o.kind !== 'player' && Math.abs(o.x - b.x) < 1 && Math.abs(o.z - b.z) < 1; }
        if (here) for (const B of b.edges) B.blockT = time + TRAFFIC_STUCK.block;
        else this._blocks.splice(i, 1);
      }
    }
    // (out of your sight: behind you, far off or round a building - where a long-stuck car may be put somewhere else)
    const vx = player?.viewX, vz = player?.viewZ;
    const simOn = this.o.simLod === true && !!player;
    let pvx = 0, pvz = 0;
    if (simOn) { const pc = player.driving; if (pc) { pvx = Math.sin(pc.heading || 0) * (pc.v || 0); pvz = Math.cos(pc.heading || 0) * (pc.v || 0); } else { pvx = player.vx || 0; pvz = player.vz || 0; } }
    // (with the camera known - src/sight.js - its own view: a car 60 m up the road in front of you is in sight)
    const unseenAt = this.o.unseenAt;
    const unseen = (c, d2) => (unseenAt ? unseenAt(c.x, c.z, c.len) : sight.ready && player ? !sight.seen(c.x, c.y + 1, c.z, { r: c.len / 2 }) : d2 > 3600 || (vx !== undefined && d2 > 144 && (c.x - px) * vx + (c.z - pz) * vz < 0) || RN.occluded(px, pz, c.x, c.z));
    for (let ci = 0; ci < cars.length; ci++) {
      const c = cars[ci];
      if (c.e < 0) continue;
      if (nF) { const f = focusOf(c); px = f.x; pz = f.z; }
      // recycling: far from the player, or stuck
      const pdx = c.x - px, pdz = c.z - pz, pd2 = pdx * pdx + pdz * pdz;
      // A car that could only be re-placed beyond the recycle distance (few lanes around the player, e.g. deep in South
      // Bank) sleeps there, hidden, for 1-3 s before the next attempt, instead of re-running the lane search every frame
      // (that was ~30 respawns a frame around the Wheel).
      if (c.retryT > 0) {
        c.retryT -= dt;
        if (pd2 > recycle2) { c.v = 0; c.cause = 1; c.acc = 0; c.mesh.visible = false; continue; }
      } else if (pd2 > recycle2 || ((ci + this._frame) % 15 === 0 && (pd2 > hr2 && (unseenAt ? unseenAt(c.x, c.z, c.len) : RN.occluded(px, pz, c.x, c.z)) || !RN.inPlay(c.x, c.z) && (!sight.ready && !unseenAt || unseen(c, pd2))))) {
        this._unoccupy(c); this._respawn(c, 'respawnFar', nF ? turnOf() : player); this._occupy(c);
        const qx = c.x - px, qz = c.z - pz; if (qx * qx + qz * qz > recycle2) c.retryT = 1 + ((ci * 7 + this._frame) % 20) / 10;
        continue;
      }
      // stuck (TRAFFIC_STUCK): out of your sight it's put back on the road elsewhere after `hidden` s; in view it waits
      // (`seen` s at most: a pop in view beats a car frozen there for good)
      if (c.stuckT > TRAFFIC_STUCK.hidden && (c.stuckT > TRAFFIC_STUCK.seen || ((ci + this._frame) % 10 === 0 && unseen(c, pd2)))) { this.stats.stuckEvents++; this._logStuck(c, time, Math.sqrt(pd2)); this._unoccupy(c); this._respawn(c, 'respawnStuck', nF ? turnOf() : player); this._occupy(c); continue; }
      // the simulation LOD (src/simlod.js): a car more than ~120 m off (~70 m behind you), not one you can see within
      // 200 m, runs its steps batched - 10 times a second, 6.7 out of view, 5 as a far proxy; buses, taxis and police
      // always every step, and any car closing on you fast (time to contact under 4 s). On with o.simLod = true (the
      // game on phones: src/main.js); off by default. o.simLodCar: the rings to use instead of SIMLOD.car (phones:
      // SIMLOD.carPhone - a car you can see past ~75 m batched too, coasting between its steps, below).
      let cdt = dt;
      if (simOn && !c.bus && !c.police && c.type !== 'taxi') {
        const LODC = this.o.simLodCar || SIMLOD.car;
        const s = c.sim || (c.sim = simState()), ttc = timeToContact(c.x, c.z, c.dx * c.v, c.dz * c.v, px, pz, pvx, pvz);
        const seen = vx === undefined ? undefined : (c.x - px) * vx + (c.z - pz) * vz > 0;
        const tr = simTier(s, Math.sqrt(pd2), dt, LODC, { ttc, seen });
        cdt = simDue(s, dt, LODC, seen);
        if (tr !== ACTIVE && !cdt) {
          // coasting: a batched car in front of you is moved on along its heading at its speed on the steps it rests
          // (drawn only: its next real step puts it back on its lane - where this put it, give or take a curve's few
          // cm), so one seen 75-200 m off doesn't jump 10 times a second
          if (seen && c.v > 0.05 && this.o.simLodCar && this.o.coast !== false) { const m = c.mesh, cv = c._cv = Math.max(0, (c._cv ?? c.v) + (c.acc || 0) * dt); m.position.x += c.dx * cv * dt; m.position.z += c.dz * cv * dt; this.stats.coasts = (this.stats.coasts || 0) + 1; }   // (at its last acceleration too: braking for a light it slows as it would)
          continue;
        }
      } else if (c.sim) { c.sim.tier = ACTIVE; cdt = dt + c.sim.owed; c.sim.owed = 0; }
      this._ensurePath(c);
      let e = E[c.e];
      const v = c.v, a = c.amax;
      const v0 = Math.min(e.vlim * c.drv, c.bus ? 13 : 19);
      let acc = c.amax * (1 - Math.pow(v / Math.max(0.1, v0), 4)), cause = 0, lead = null;   // 0 free, 1 red, 2 leader, 3 yield, 4 obstacle, 5 bus stop
      c.why = 0;
      const look = Math.max(LOOK_MIN, v * v / (2 * B_COMF) + 30);
      // leader on the current edge
      let gmin = Infinity;
      for (let j = 0; j < e.occ.length; j++) { const o = e.occ[j]; if (o !== c && o.s > c.s) { const g = o.s - c.s - (o.len + c.len) / 2; if (g < gmin) { gmin = g; lead = o; } } }
      if (e.kind === 1) {                   // cars that just diverged onto a sibling turn from the same lane
        const sib = E[e.a].out;
        for (let q = 0; q < sib.length; q++) {
          if (sib[q] === e.i) continue;
          const O = E[sib[q]].occ;
          for (let j = 0; j < O.length; j++) { const o = O[j]; if (o.s > c.s && o.s < 9) { const g = o.s - c.s - (o.len + c.len) / 2; if (g < gmin) { gmin = g; lead = o; } } }
        }
      }
      if (lead) { const a2 = idm(v, v0, gmin, v - lead.v, a, 2.0); if (a2 < acc) { acc = a2; cause = 2; } }
      // walk the planned path
      let d = e.len - c.s, prev = e, k = -1;
      while (d - c.len / 2 < look) {
        // stop line at the end of prev (signal approach); a leader that already crossed the line doesn't count
        if (prev.sig && (!lead || (prev === e && lead.s > prev.sig.s))) {
          const dStop = d - (prev.len - prev.sig.s);
          if (dStop - c.len / 2 > -1.0) {
            const st = RN.signalState(prev.sig.j, prev.sig.g, time);
            if (st !== 'G' && c.commit !== prev.i) {
              const front = dStop - c.len / 2;
              if (st === 'A' && (front < v * v / (2 * 3.5) || (front < 1.5 && v > 2))) c.commit = prev.i;
              else if (st === 'R' && front < v * v / (2 * 7.5) && v > 4) c.commit = prev.i;
              else { const a2 = this._stopAcc(c, dStop, v0, 0.8); if (a2 < acc) { acc = a2; cause = 1; } }
            }
          }
        }
        // bus stop on prev
        if (c.bus && prev.stops) {
          for (let j = 0; j < prev.stops.length; j++) {
            const st = prev.stops[j];
            if (st.id === c.served || (lead && !(prev === e && lead.s > st.s))) continue;
            const front = d - (prev.len - st.s) - c.len / 2 + 1.3;     // front door lines up with the stop pole
            if (front < -1.5) continue;
            if (c.dwell > 0) { acc = -9; cause = 5; break; }
            if (front < 0.6 && v < 0.8) {
              c.dwell = 7; c.served = st.id; c.stopAt = st; this.stats.busDwells++; acc = -9; cause = 5;
              this.onBusStop?.(c, st);                              // people get off and on (src/busservice.js)
              break;
            }
            const vt = Math.sqrt(2 * 1.4 * Math.max(0, front));
            const a2 = Math.max(-5, Math.min(a, (vt - v) * 2.5));
            if (a2 < acc) { acc = a2; cause = 5; }
            break;
          }
        }
        k++;
        if (k >= c.path.length) break;
        const P = E[c.path[k]];
        if (!lead) {
          // corner speed
          if (P.vlim < v) { const a2 = this._cornerAcc(c, P.vlim * c.drv, d - c.len / 2); if (a2 < acc) { acc = a2; if (a2 < 0 && !cause) cause = 0; } }
          // entering a junction turn
          if (P.kind === 1 && d - c.len / 2 < 30 && (P.conf || P.yieldTo || RN.nodes[P.node].deg >= 3)) {
            const why = this._mustYield(c, P, k, time);
            if (why) {
              const a2 = this._stopAcc(c, d, v0, 1.0);
              if (a2 < acc) { acc = a2; cause = 3; c.why = why; c.blk = this._blk; }
            }
          }
          // leader on P (and on sibling turns out of the same lane, near their start)
          let best = null, bs = Infinity;
          for (let j = 0; j < P.occ.length; j++) { const o = P.occ[j]; if (o !== c && o.s < bs) { bs = o.s; best = o; } }
          if (P.kind === 1) {
            const sib = E[P.a].out;
            for (let q = 0; q < sib.length; q++) {
              if (sib[q] === P.i) continue;
              const O = E[sib[q]].occ;
              for (let j = 0; j < O.length; j++) { const o = O[j]; if (o !== c && o.s < 9 && o.s < bs) { bs = o.s; best = o; } }
            }
          }
          if (best) {
            lead = best;
            const g = d + bs - (best.len + c.len) / 2, a2 = idm(v, v0, g, v - best.v, a, 2.0);
            if (a2 < acc) { acc = a2; cause = 2; }
          }
        }
        d += P.len; prev = P;
        if (lead) break;
      }
      if (c.deadEnd && k >= c.path.length - 1) { const a2 = this._stopAcc(c, d, v0, 1.0); if (a2 < acc) acc = a2; }
      // same-heading cars close ahead that are not on our path (merges, lane joins): safety net
      for (let j = 0; j < cars.length; j++) {
        const o = cars[j];
        if (o === c) continue;
        const rx = o.x - c.x, rz = o.z - c.z;
        if (rx > 16 || rx < -16 || rz > 16 || rz < -16) continue;
        const fwd = rx * c.dx + rz * c.dz;
        if (fwd <= 0 || fwd > (o.len + c.len) / 2 + 5) continue;
        const lat = rx * c.dz - rz * c.dx;
        if (lat > (o.wid + c.wid) / 2 + 0.15 || lat < -(o.wid + c.wid) / 2 - 0.15) continue;
        if (o.dx * c.dx + o.dz * c.dz < 0.5 || rx * o.dx + rz * o.dz <= 0) continue;   // o must also be ahead along its own heading (never mutual)
        const g = fwd - (o.len + c.len) / 2, a2 = idm(v, v0, g, v - o.v, a, 1.5);
        if (a2 < acc) { acc = a2; cause = 2; lead = o; }
      }
      // people, the player, police cars on the road ahead
      for (let j = 0; j < obstacles.length; j++) {
        const ob = obstacles[j];
        if (offLevel(ob, c.y)) continue;           // (on a deck over this lane, or on the street under it)
        const rx = ob.x - c.x, rz = ob.z - c.z;
        const fwd = rx * c.dx + rz * c.dz;
        if (fwd <= 0 || fwd > 24) continue;
        const lat = Math.abs(rx * c.dz - rz * c.dx);
        if (lat > c.wid / 2 + ob.r + 0.5) continue;
        const gap = fwd - c.len / 2 - ob.r;
        const a2 = idm(v, v0, gap, v, 6, 1.5);
        if (a2 < acc) { acc = a2; cause = 4; c.obk = ob; }   // (obk: what's in the road, for the stuck log)
        if (ob.kind === 'player' && c.v < 1 && gap < 6) {
          c.blockedT += cdt;
          if (c.blockedT > 1.2 && c.honkT <= 0) { c.honkT = 2 + this.rng() * 2; sfx?.horn?.(c.x, c.z, c.bus); }
        }
      }
      // a parked car in the lane ahead (one that ended up in a parking lane after all): brake for it as for anything
      // standing in the road (its lane gets blocked below, the traffic plans round it)
      for (let j = 0; j < this.visual.length; j++) {
        const p = this.visual[j], rx = p.x - c.x, rz = p.z - c.z;
        if (rx > 30 || rx < -30 || rz > 30 || rz < -30) continue;
        const fwd = rx * c.dx + rz * c.dz;
        if (fwd <= 0 || fwd > 24) continue;
        const pfx = Math.sin(p.ry), pfz = Math.cos(p.ry), ca = Math.abs(pfx * c.dx + pfz * c.dz), sa = Math.abs(pfx * c.dz - pfz * c.dx);
        const half = sa * p.len / 2 + ca * p.wid / 2, along = ca * p.len / 2 + sa * p.wid / 2;
        if (Math.abs(rx * c.dz - rz * c.dx) > c.wid / 2 + half + 0.1) continue;
        const ob = p.ob || (p.ob = { x: p.x, z: p.z, r: along, kind: 'parked' });
        ob.x = p.x; ob.z = p.z; ob.r = along;
        const a2 = idm(v, v0, fwd - c.len / 2 - along, v, 6, 1.5);
        if (a2 < acc) { acc = a2; cause = 4; c.obk = ob; }
      }
      // held by something standing in the road (not you: you get honked at): its lane is blocked, the traffic plans round it
      if (cause === 4 && v < 0.3 && c.obk?.kind !== 'player') {
        if ((c.obT = (c.obT || 0) + cdt) > TRAFFIC_STUCK.hold && !(c.obNext > time)) {
          c.obNext = time + 1;                                       // (once a second while it's held)
          const ob = c.obk, ahead = (ob.x - c.x) * c.dx + (ob.z - c.z) * c.dz;
          const e2 = e.len - c.s < ahead && c.path.length ? E[c.path[0]] : null;
          this._blockEdge(e, time); if (e2) this._blockEdge(e2, time);
          // (remembered while it stands there, so the lane stays blocked after the queue behind it has gone)
          if (!this._blocks.some(b => Math.abs(b.x - ob.x) < 1 && Math.abs(b.z - ob.z) < 1)) this._blocks.push({ x: ob.x, z: ob.z, edges: e2 ? [e, e2] : [e] });
        }
      } else c.obT = 0;
      if (c.dwell > 0) { c.dwell -= cdt; acc = -9; cause = 5; }
      else if (c.stopAt) { c.stopAt = null; c.pullOutT = IND.pullOut; this.onBusDepart?.(c); }   // doors shut: indicate, pull out
      if (c.pullOutT > 0) c.pullOutT -= cdt;
      // integrate
      if (acc < -9) acc = -9; else if (acc > a) acc = a;
      let nv = v + acc * cdt;
      if (nv < 0) nv = 0;
      c.v = nv; c._cv = undefined;              // (a real step: coasting starts again from here)
      c.cause = cause; c.acc = acc;
      if (cause === 2) c.blk = lead;            // stuck-ness is decided after the loop by following c.blk chains
      if (c.v > 1) c.stuckT = 0;
      if (cause === 3) c.yieldT += cdt; else if (c.v > 1) c.yieldT = 0;
      if (c.v > 1) c.blockedT = 0;
      c.honkT -= cdt;
      // advance along edges
      // pose before this step (reused per car: no per-frame allocation), restored if the step ends in a collision
      const before = c._bk || (c._bk = { e: 0, s: 0, seg: 0, path: [], x: 0, z: 0, dx: 0, dz: 0, y: 0, commit: 0 });
      before.e = c.e; before.s = c.s; before.seg = c.seg; before.x = c.x; before.z = c.z; before.dx = c.dx; before.dz = c.dz; before.y = c.y; before.commit = c.commit;
      before.path.length = 0; for (let q = 0; q < c.path.length; q++) before.path.push(c.path[q]);
      c.s += c.v * cdt;
      while (c.s > e.len) {
        if (!c.path.length) {
          // (a dead end: put back on the road elsewhere only once nobody can see it - it vanished in view before; while
          //  someone can, it stands at the end of the lane, and the stuck rule recycles it as it would any stopped car)
          if (unseen(c, pd2)) { this._unoccupy(c); this._respawn(c, 'respawnDead', nF ? turnOf() : player); this._occupy(c); e = E[c.e]; break; }
          c.s = e.len; c.v = 0; c.acc = 0; c.deadEnd = true; c.cause = 1; this.stats.deadHolds = (this.stats.deadHolds || 0) + 1; break;
        }
        c.s -= e.len;
        this._unoccupy(c);
        c.e = c.path.shift(); c.seg = 0;
        e = E[c.e];
        if (e.kind === 0) c.commit = -1;
        this._occupy(c);
      }
      const t = this._sample(e, c.s, c);
      c.seg = t.seg;
      c.x = t.x; c.z = t.z;
      // The body turns towards the path tangent, but no faster than a car can (v / 4 m of turning radius, at least
      // 0.8 rad/s). Where two lanes join with a sideways step of a metre or two (a lane drop, a road that changes width:
      // Ann St at Turbot St) the tangent swings 60 degrees in 2 m; a body pivoting with it swept into the car alongside,
      // and the two locked nose to tail for 40 s. Now the body crabs across the step and the boxes keep clear.
      const k8 = Math.min(1, cdt * 9), cur = Math.atan2(c.dx, c.dz);
      let dh = Math.atan2(t.dx, t.dz) - cur;
      if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
      const wmax = Math.max(0.8, Math.abs(c.v) / 4) * cdt;
      dh *= k8; if (dh > wmax) dh = wmax; else if (dh < -wmax) dh = -wmax;
      c.dx = Math.sin(cur + dh); c.dz = Math.cos(cur + dh);
      c.y = this._yOn(e, c.s, t, c);
      // Braking alone cannot guarantee separation at crossings or on tight bus turns.
      let body = null;
      for (const other of cars) {
        if (other === c || Math.abs(c.y - other.y) > 2) continue;
        const reach = (c.len + other.len) / 2 + 1;
        if (Math.abs(c.x - other.x) > reach || Math.abs(c.z - other.z) > reach) continue;
        body ||= fp(FP_A, c.x, c.z, c.dx, c.dz, c.len, c.wid);
        const ob = fp(FP_B, other.x, other.z, other.dx, other.dz, other.len, other.wid);
        const contact = boxContact(body, ob);
        if (!contact) continue;
        const oldContact = boxContact(fp(FP_C, before.x, before.z, before.dx, before.dz, c.len, c.wid), ob);
        if (oldContact && contact.depth < oldContact.depth) continue;
        this._unoccupy(c);
        c.e = before.e; c.s = before.s; c.seg = before.seg; c.x = before.x; c.z = before.z; c.dx = before.dx; c.dz = before.dz; c.y = before.y; c.commit = before.commit;
        c.path.length = 0; for (let q = 0; q < before.path.length; q++) c.path.push(before.path[q]);
        c.v = 0; c.acc = -8; c.blk = other; c.cause = 2; c.why = 9;   // held by that car's body: stuck-ness follows it like a leader
        this._occupy(c); e = E[c.e];
        body = false;
        break;
      }
      // f0030: nor through a parked, abandoned or wrecked car (the lane choice keeps them out of parking lanes; this is the
      // guarantee): held where it was, like something standing in the road - its lane is blocked and the traffic plans round
      if (body !== false) {
        const hit = this._staticHit(c, body || fp(FP_A, c.x, c.z, c.dx, c.dz, c.len, c.wid), before, obstacles);
        if (hit) {
          this._unoccupy(c);
          c.e = before.e; c.s = before.s; c.seg = before.seg; c.x = before.x; c.z = before.z; c.dx = before.dx; c.dz = before.dz; c.y = before.y; c.commit = before.commit;
          c.path.length = 0; for (let q = 0; q < before.path.length; q++) c.path.push(before.path[q]);
          c.v = 0; c.acc = -8; c.blk = null; c.cause = 4; c.why = 10;
          c.obk = hit.kind ? hit : (hit.ob || (hit.ob = { x: hit.x, z: hit.z, r: hit.wid / 2, kind: 'parked' }));
          this._occupy(c); e = E[c.e];
          this.stats.staticHolds++;
        }
      }
      const m = c.mesh;
      if (hide2) m.visible = pd2 < hide2;
      m.position.set(c.x, c.y, c.z);
      m.rotation.set(-Math.atan(c.grade), Math.atan2(c.dx, c.dz), 0, 'YXZ');   // pitched with the ramp
      const turn = Math.atan2(c.dx * before.dz - c.dz * before.dx, c.dx * before.dx + c.dz * before.dz);
      this.o.animateWheels?.(m, c.v, Math.max(-0.55, Math.min(0.55, turn * 2.8 / Math.max(0.2, c.v * cdt))), cdt);
      const ud = m.userData;
      if (ud && ud.doors && ud.doors.length) {     // doors open while dwelling at a stop
        const want = c.dwell > 0.9 ? 1 : 0, cur = ud.doorP || 0;
        const np = Math.max(0, Math.min(1, cur + (want ? 1 : -1) * cdt / 1.4));
        if (np !== cur) { ud.doorP = np; this.o.setBusDoors?.(m, np); }
      }
      // lamps (src/vehicle-light-state.js): brake lights, indicators before a turn / pulling out, the patrol car's light
      // bar only while it responds (c.siren: the same flag as its siren), a taxi's roof sign only while it's for hire
      const lt = trafficLights(c, E);
      if (lt) lt.sign = c.hired ? false : 'auto';
      // collisions with people / the player: their circle (ob.r) against this car's box, pushed out by exactly the
      // overlap (it was a fixed 0.3 m shove from a box grown by r: people bounced off ~0.3 m short of the car). The
      // player's car itself (ob.car) is box against box in busjack.js collideTraffic; its r here is a braking radius.
      const hl = c.len / 2, hw = c.wid / 2;
      for (let j = 0; j < obstacles.length; j++) {
        const ob = obstacles[j];
        if (ob.car || offLevel(ob, c.y)) continue;
        const rx = ob.x - c.x, rz = ob.z - c.z, r = ob.r;
        const lz = rx * c.dx + rz * c.dz, lx = rx * c.dz - rz * c.dx;
        if (lz > hl + r || lz < -hl - r || lx > hw + r || lx < -hw - r) continue;
        const qz = lz - (lz > hl ? hl : lz < -hl ? -hl : lz), qx = lx - (lx > hw ? hw : lx < -hw ? -hw : lx), d2 = qx * qx + qz * qz;
        if (d2 >= r * r) continue;
        if (c.v > 1.5) onHit?.(ob, c);
        if (!ob.push) continue;
        let ux = 0, uz = 0, k;                        // push direction in the car's frame (lateral, forward) and length
        if (d2 > 1e-8) { const d = Math.sqrt(d2); ux = qx / d; uz = qz / d; k = r - d; }
        else if (hw - (lx < 0 ? -lx : lx) < hl - (lz < 0 ? -lz : lz)) { ux = lx < 0 ? -1 : 1; k = hw - (lx < 0 ? -lx : lx) + r; }
        else { uz = lz < 0 ? -1 : 1; k = hl - (lz < 0 ? -lz : lz) + r; }
        k = k + 0.005 < 0.3 ? k + 0.005 : 0.3;
        ob.push((ux * c.dz + uz * c.dx) * k, (uz * c.dz - ux * c.dx) * k);
      }
    }
    // cars taken out of traffic (stolen by the player) are replaced out of sight, one every few seconds
    if (cars.length < this._target && (this._topT -= dt) <= 0) {
      this._topT = 3;
      const R = this.rng;
      const at = nF ? turnOf() : null;
      const owed = this._owed?.shift();   // (a bus or a cab that went - a rocket, a player: the service comes back with the same kind, not one car more of the others)
      this._add(owed || civilianType(R()), owed === 'taxi' ? 0x111111 : owed ? 0xffffff : CAR_COLORS[Math.floor(R() * CAR_COLORS.length)], false, at ? at.x : px0, at ? at.z : pz0);
    }
    this._patrol(dt, px0, pz0);
    // who is really stuck? follow each stopped car's chain of blockers to its root: a red light, a bus stop,
    // keeping a junction clear or giving way to moving traffic is fine; a dead end, an obstacle or a cycle is not
    for (let ci = 0; ci < cars.length; ci++) {
      const c = cars[ci], walk = ++this._stamp;
      let x = c, legit = false;
      for (let n = 0; n < 40; n++) {
        if (x.v >= 0.3 || x.cause === 1 || x.cause === 5 || (x.cause === 3 && (x.why === 2 || x.why === 4)) || (x.cause === 0 && x.acc > 0.05)) { legit = true; break; }
        if (x._seen === walk || !(x.cause === 2 || x.cause === 3) || !x.blk) break;
        x._seen = walk;
        x = x.blk;
      }
      c.legit = legit;
      if (!legit) c.stuckT += dt;
    }
    this._updateFlows(dt, player, sfx, obstacles, onHit);
    this._updateFerries(dt, time);
  }
  /** A stuck car recycled: who, where, and what held it (its chain of blockers to the root). this.stuckLog keeps the
   *  last 40 (tools/perf, tools/test_traffic.mjs). */
  _logStuck(c, time, dist) {
    const chain = [], seen = new Set();
    let x = c;
    for (let n = 0; n < 12 && x && !seen.has(x); n++) {
      seen.add(x);
      const ob = x.cause === 4 ? x.obk : null;
      chain.push({ type: x.type, v: +(x.v || 0).toFixed(2), cause: x.cause, why: x.why, dwell: +(x.dwell || 0).toFixed(1), unit: !this.cars.includes(x),
        ob: ob ? ob.kind || (ob.car ? 'car' : '?') : null });
      x = x.cause === 2 || x.cause === 3 ? x.blk : null;
    }
    const log = this.stuckLog || (this.stuckLog = []);
    log.push({ t: +(time || 0).toFixed(1), type: c.type, x: +c.x.toFixed(1), z: +c.z.toFixed(1), stuckT: +c.stuckT.toFixed(1), dist: +dist.toFixed(0),
      edge: c.e, road: this.E[c.e]?.road?.name || null, chain, cycle: !!x && seen.has(x) });
    if (log.length > 40) log.shift();
  }
  /**
   * The patrol car(s) (opts.police): with a suspect wanted (this.wanted()) and the car within 300 m of the player, it
   * switches on its lights and siren and src/crime.js takes it on as a pursuit unit (this.respond(car) -> true: it has
   * left the traffic, a QPS car with its officers still in it). Once the traffic has gone 60-120 s short of a patrol car
   * (taken on, or stolen) and nobody is wanted, a new one comes on duty out of sight, in place of a civilian car far from
   * the player. Between jobs its turns lean towards trouble (this.hotspot, see _choose).
   */
  _patrol(dt, px, pz) {
    const cars = this.cars, wanted = this.wanted?.() || 0;
    const pol = cars.filter(c => c.police);
    for (const c of pol) {
      if (wanted > 0 && this.respond && Math.hypot(c.x - px, c.z - pz) < 300) {
        c.siren = true;
        if (this.respond(c)) this.stats.patrolResponses++;
        else c.siren = false;
      } else c.siren = false;
    }
    const left = cars.filter(c => c.police);
    if (!left.includes(this.police)) this.police = left[0] || null;     // (the siren the audio plays: src/audio.js)
    if (left.length >= this.o.police || wanted > 0) { this._patrolT = 0; return; }
    this._patrolWait ??= 60 + this.rng() * 60;
    if ((this._patrolT += dt) < this._patrolWait) return;
    let best = null, bd = 0;
    for (const c of cars) {
      if (c.bus || c.police || c.type === 'taxi') continue;
      const d = Math.hypot(c.x - px, c.z - pz);
      if (d > bd && (sight.ready ? !sight.seen(c.x, c.y + 1, c.z, { r: c.len / 2 }) : d > 160 || this.RN.occluded?.(px, pz, c.x, c.z))) { bd = d; best = c; }   // (out of sight: src/sight.js)
    }
    if (!best) return;
    cars.splice(cars.indexOf(best), 1); this.o.disposeMesh?.(best.mesh);   // (gone for good: its own resources freed)
    const p = this._add('police', 0xffffff, false, px, pz);
    if (p) { p.siren = false; this.police = p; this.stats.patrolRestored++; }
    this._patrolT = 0; this._patrolWait = 60 + this.rng() * 60;
  }
  /**
   * Parked cars in decor's kerbside bays (world.spawns.parking: {x, z, ry} with ry already facing the traffic on that
   * side). About `fill` of the bays are taken, chosen per bay so the same bays are full every run. Static: they go in
   * this.visual (forEachBox, main.js colliders); main.js shows the ones near the player. -> number parked
   */
  park(bays, fill = 0.72) {
    const h01 = (x, z, k) => { let h = Math.imul((Math.round(x * 10) * 73856093) ^ (Math.round(z * 10) * 19349663) ^ k, 2654435761) >>> 0; h ^= h >>> 15; return (Math.imul(h, 2246822519) >>> 0) / 4294967296; };
    let n = 0;
    for (const b of bays || []) {
      if (h01(b.x, b.z, 1) > fill) continue;
      // f0030 ("normal cars keep going through the parked cars"): most of decor's kerbside bays sit in the kerb lane the
      // traffic drives (its centre line 0-0.3 m from the parked car's). A bay is used only where that lane can be given
      // up - the next lane over runs the same way and no bus stop is on it - and then it is a parking lane: no car spawns
      // in it or turns into it (_spawnNear, _choose). Where it can't (a single lane, a stop), nobody parks there.
      const lanes = this.RN && this._bayLanes ? this._bayLanes(b) : [];   // (a stand-in traffic with no road network: tests)
      if (!lanes) { if (this.stats) this.stats.parkSkipped++; continue; }
      for (const e of lanes) if (!e.parkedIn) { e.parkedIn = true; if (this.stats) this.stats.parkedLanes++; }
      const type = civilianType(h01(b.x, b.z, 2)), color = CAR_COLORS[Math.floor(h01(b.x, b.z, 3) * CAR_COLORS.length)];
      const mesh = this.makeMesh(type, color);
      const len = mesh.userData.len || 4.7, wid = mesh.userData.wid || 1.82;
      mesh.position.set(b.x, this.W.groundY(b.x, b.z), b.z);
      mesh.rotation.set(0, b.ry, 0);
      mesh.userData.parked = true;
      lightsOff(mesh, 'parked');                               // engine off: no lamps
      this.scene.add(mesh);
      this.visual.push({ x: b.x, z: b.z, ry: b.ry, len, wid, mesh, type });
      n++;
    }
    // the cars already out there in a lane that's now a parking lane: somewhere else; the rest plan their way again
    for (const c of this.cars || []) {
      if (c.e >= 0 && this.E[c.e].parkedIn) { this._unoccupy(c); this._respawn(c, 'respawnParked', null); }
      else if (c.path.some(i => this.E[i].parkedIn)) { c.path.length = 0; c.deadEnd = false; }
    }
    return n;
  }
  /** the lanes a car parked in bay b would stand in ([] none; null: one traffic can't give up - see park) */
  _bayLanes(b) {
    const RN = this.RN, fx = Math.sin(b.ry), fz = Math.cos(b.ry), lx = fz, lz = -fx, q0 = this._bq || (this._bq = {});
    if (!RN.nearestLanePoint) return [];
    const out = [];
    for (const a of PARK_FIT.along) for (const l of PARK_FIT.across) {
      const q = RN.nearestLanePoint(b.x + fx * a + lx * l, b.z + fz * a + lz * l, PARK_FIT.bus, q0, e => e.kind === 0 && (e.car || e.busOk));
      if (!q || q.dist >= (q.edge.busOk ? PARK_FIT.bus : PARK_FIT.car)) continue;
      if (!out.includes(q.edge)) out.push(q.edge);
    }
    for (const e of out) {
      const sib = e.link?.lanes?.[e.dir];
      if (!sib || sib.length < 2 || (e.stops && e.stops.length)) return null;
      if (!sib.some(s => s !== e && !s.parkedIn && !out.includes(s) && (s.car || !e.car))) return null;   // (one lane the same way left open)
    }
    return out;
  }
  /** a parked / abandoned / wrecked car's body that car c (at its new pose) ran into -> it, else null */
  _staticHit(c, body, before, obstacles) {
    for (const p of this.visual) {
      const reach = (c.len + p.len) / 2 + 0.5;
      if (Math.abs(c.x - p.x) > reach || Math.abs(c.z - p.z) > reach) continue;
      if (p.mesh && Math.abs((p.mesh.position.y || 0) - c.y) > 2) continue;
      const ob = fp(FP_B, p.x, p.z, Math.sin(p.ry), Math.cos(p.ry), p.len, p.wid), k = boxContact(body, ob);
      if (!k) continue;
      const k0 = boxContact(fp(FP_C, before.x, before.z, before.dx, before.dz, c.len, c.wid), ob);
      if (k0 && k.depth <= k0.depth) continue;              // (backing out of it: let it)
      return p;
    }
    const hl = c.len / 2, hw = c.wid / 2;
    for (let j = 0; j < obstacles.length; j++) {
      const ob = obstacles[j];
      if ((ob.kind !== 'parked' && ob.kind !== 'wreck') || offLevel(ob, c.y)) continue;
      const pen = (x, z, dx, dz) => {
        const rx = ob.x - x, rz = ob.z - z, lzz = rx * dx + rz * dz, lxx = rx * dz - rz * dx;
        const qz = lzz - (lzz > hl ? hl : lzz < -hl ? -hl : lzz), qx = lxx - (lxx > hw ? hw : lxx < -hw ? -hw : lxx);
        return ob.r - Math.sqrt(qx * qx + qz * qz);
      };
      const now = pen(c.x, c.z, c.dx, c.dz);
      if (now <= 0.02) continue;
      if (now <= pen(before.x, before.z, before.dx, before.dz)) continue;
      return ob;
    }
    return null;
  }
  /** Clear a box for something to appear in (the unlocked Metro at its kerb: src/metro/unlock.js): every moving car with
   *  any part in it - the box (x, z) facing heading, half length hl, half width hw - is taken off the road and put back
   *  somewhere else out of sight, as a car the traffic recycles (_respawn: the same car, nothing made or freed), except
   *  the ones keep(c) says to leave (they come back in `kept`: the caller picks another spot); and no car appears in the
   *  box for `secs` s. -> { moved, kept: [cars], parked: [parked bays in it] } */
  clearArea(x, z, heading, hl, hw, secs = 5, keep = null) {
    const zone = fp({ until: (this._time || 0) + secs }, x, z, Math.sin(heading), Math.cos(heading), hl * 2, hw * 2);
    const out = { moved: 0, kept: [], parked: [] };
    this._noSpawn.push(zone);                              // (first: the cars moved away don't come back into it)
    for (const c of this.cars) {
      if (!(c.e >= 0) || Math.abs(c.x - x) > hl + c.len || Math.abs(c.z - z) > hl + c.len) continue;
      if (!boxContact(fp(FP_C, c.x, c.z, c.dx, c.dz, c.len, c.wid), zone)) continue;
      if (keep && keep(c)) { out.kept.push(c); continue; }
      this._unoccupy(c); this._respawn(c, 'respawnCleared', this._player);
      out.moved++;
    }
    for (const p of this.visual) {
      if (Math.abs(p.x - x) > hl + p.len || Math.abs(p.z - z) > hl + p.len) continue;
      if (boxContact(fp(FP_C, p.x, p.z, Math.sin(p.ry), Math.cos(p.ry), p.len, p.wid), zone)) out.parked.push(p);
    }
    return out;
  }
  _inNoSpawn(q, len) {
    const r = len / 2 + 1;
    for (const Z of this._noSpawn) {
      if (Z.until <= this._time) continue;
      const rx = q.x - Z.x, rz = q.z - Z.z, a = rx * Z.fx + rz * Z.fz, b = rx * Z.fz - rz * Z.fx;
      if (Math.abs(a) < Z.hl + r && Math.abs(b) < Z.hw + r) return true;
    }
    return false;
  }
  /** Oriented boxes of moving + parked cars: fn(x, z, dirx, dirz, len, wid, car|null). */
  forEachBox(fn) {
    for (const c of this.cars) fn(c.x, c.z, c.dx, c.dz, c.len, c.wid, c);
    for (const p of this.visual) fn(p.x, p.z, Math.sin(p.ry), Math.cos(p.ry), p.len, p.wid, null);
  }

  // ---------------------------------------------------------------- elevated visual flows
  _makeFlows(n) {
    const F = this.RN.flow;
    if (!F || !F.lanes.length) return;
    const R = this.rng, lanes = F.lanes;
    let tot = 0; for (const e of lanes) tot += e.len;
    for (let k = 0; k < n; k++) {
      let r = R() * tot, e = lanes[0];
      for (const q of lanes) { r -= q.len; if (r <= 0) { e = q; break; } }
      const type = civilianType(R());
      const mesh = this.makeMesh(type, CAR_COLORS[Math.floor(R() * CAR_COLORS.length)]);
      this.scene.add(mesh);
      const f = { mesh, type, e: e.i, s: R() * e.len, v: 17 + R() * 6, vmax: Math.min(e.vlim, 17 + R() * 6), len: mesh.userData?.len || 4.6, seg: 0 };
      this.flows.push(f);
      this._flowPlace(f);
    }
  }
  _flowNext(f) {
    const FE = this.RN.flow.edges, e = FE[f.e];
    if (!e.out.length) return -1;
    return e.out[Math.floor(this.rng() * e.out.length)];
  }
  _flowPlace(f) {
    const e = this.RN.flow.edges[f.e], t = this._sample(e, f.s, f);
    f.seg = t.seg;
    const y = e.ys ? e.ys[t.seg] + (e.ys[t.seg + 1] - e.ys[t.seg]) * t.t : e.y0 + (e.y1 - e.y0) * (f.s / (e.len || 1));
    f.mesh.position.set(t.x, y, t.z);
    // pitch with the ramp grade
    const ys = e.ys, g = ys ? (ys[t.seg + 1] - ys[t.seg]) / ((e.cum[t.seg + 1] - e.cum[t.seg]) || 1) : (e.y1 - e.y0) / (e.len || 1);
    f.mesh.rotation.set(-Math.atan(g), Math.atan2(t.dx, t.dz), 0, 'YXZ');
    // where it is, in the same terms as a street car (x, z, y, dx, dz, len, wid, v, type): the player on the deck meets
    // it, is hit by it (main.js onTrafficHit, src/ragdoll.js) and can steal it (src/crime.js nearestCar -> takeFlow)
    f.x = t.x; f.z = t.z; f.y = y; f.dx = t.dx; f.dz = t.dz;
    if (!f.wid) f.wid = f.mesh.userData?.wid || 1.9;
  }
  /** Take a deck flow car out of the flows (the player stole it: src/crime.js). Another joins at a deck's far end a
   *  few seconds later, out of sight. -> the flow car, or null */
  takeFlow(f) {
    const i = this.flows.indexOf(f);
    if (i < 0) return null;
    this.flows.splice(i, 1);
    this._flowRefill = (this._flowRefill || 0) + 1;
    this._flowRefillT = 4;
    return f;
  }
  /** the deck flows alone (the online mode: the room runs the street traffic, the expressway's visual flows still move
   *  here - they stood frozen and humming, audit H6) */
  updateFlows(dt, player = null, sfx = null, obstacles = null, onHit = null) { this._updateFlows(dt, player, sfx, obstacles, onHit); }
  _updateFlows(dt, player = null, sfx = null, obstacles = null, onHit = null) {
    if (this._flowRefill > 0 && (this._flowRefillT = (this._flowRefillT || 0) - dt) <= 0) this._refillFlow(player);
    if (!this.flows.length) return;
    const FE = this.RN.flow.edges, ent = this.RN.flow.entries;
    // people up on the deck (obstacles that know their level, ob.y: you on foot - main.js playerOb): the flow cars
    // brake for them, and one that runs into them hits them (onHit, as a street car does) and is pushed off them
    const walkers = this._walkers || (this._walkers = []);
    walkers.length = 0;
    if (obstacles) for (let j = 0; j < obstacles.length; j++) { const ob = obstacles[j]; if (ob.y !== undefined && !ob.car && ob.x < 1e5) walkers.push(ob); }
    // the player's car up on a deck (busjack.js driveVehicle: car.onDeck, car.y on the same deck heights as the flows):
    // flow cars queue behind it and can't drive through it
    const pc = player && player.driving && player.driving.onDeck ? player.driving : null;
    const pfx = pc ? Math.sin(pc.heading) : 0, pfz = pc ? Math.cos(pc.heading) : 0;
    for (const f of this.flows) {
      // keep a gap to the flow car ahead on the same edge
      let vt = f.vmax;
      for (const o of this.flows) if (o !== f && o.e === f.e && o.s > f.s && o.s - f.s < 14) vt = Math.min(vt, o.v * 0.95);
      if (pc) {
        const p = f.mesh.position, h = f.mesh.rotation.y, dx = Math.sin(h), dz = Math.cos(h), rx = pc.x - p.x, rz = pc.z - p.z;
        if (rx * rx + rz * rz < 1600 && Math.abs(pc.y - p.y) < 2) {
          const ahead = rx * dx + rz * dz, lat = rx * dz - rz * dx, lw = (pc.wid + 2.2) / 2;
          if (ahead > 0 && lat < lw && lat > -lw) {
            const gap = ahead - (f.len + pc.len) / 2, vp = pc.v * (pfx * dx + pfz * dz);
            vt = Math.min(vt, gap < 1.5 ? 0 : (vp > 0 ? vp : 0) + (gap - 1.5) * 0.9);
          }
        }
      }
      for (let j = 0; j < walkers.length; j++) {     // someone standing in the lane ahead, at this deck's height
        const ob = walkers[j], p = f.mesh.position;
        if (Math.abs(ob.y - p.y) > LEVEL_GAP) continue;
        const h = f.mesh.rotation.y, dx = Math.sin(h), dz = Math.cos(h), rx = ob.x - p.x, rz = ob.z - p.z;
        const ahead = rx * dx + rz * dz;
        if (ahead <= 0 || ahead > 45) continue;
        const lat = rx * dz - rz * dx, lw = (f.wid || 1.9) / 2 + ob.r + 0.5;
        if (lat > lw || lat < -lw) continue;
        const gap = ahead - f.len / 2 - ob.r;
        // (an emergency stop, 8 m/s2: from expressway speed that takes ~25 m - step out in front of one closer than
        //  that and it hits you)
        vt = Math.min(vt, gap < 1 ? 0 : Math.sqrt(2 * 7 * (gap - 1)));
        f.panic = 1;
      }
      const fv0 = f.v;
      f.v += Math.max((f.panic ? -8 : -6) * dt, Math.min(2 * dt, vt - f.v));
      f.panic = 0;
      if (f.v < 0) f.v = 0;
      const fl = lightsOf(f.mesh);
      if (fl) fl.brake = f.v < 0.5 || f.v < fv0 - 1.2 * dt;     // brake lights in a queue up on the expressway
      f.s += f.v * dt;
      let e = FE[f.e], guard = 0;
      while (f.s > e.len && guard++ < 8) {
        f.s -= e.len;
        const nx = this._flowNext(f);
        if (nx < 0) { const q = this._flowEntry(player); f.e = q.i; f.s = 0; }   // (back on at a deck's start: out of sight)
        else f.e = nx;
        f.seg = 0; e = FE[f.e];
      }
      this._flowPlace(f);
      this.o.animateWheels?.(f.mesh, f.v, 0, dt);
      if (pc && !this.o.onlineActive?.()) this._flowContact(f, pc, sfx);   // (online: the flow here is local - it cannot touch the room's car)
      for (let j = 0; j < walkers.length; j++) this._flowWalker(f, walkers[j], onHit);
    }
  }
  /** A person on the deck (ob: { x, z, r, y, push }) against a flow car's box: hit (onHit, moving > 1.5 m/s, as a street
   *  car does) and pushed out of it by the overlap (the flow car is on rails: it is the wall). */
  _flowWalker(f, ob, onHit) {
    const hl = f.len / 2, hw = (f.wid || 1.9) / 2, r = ob.r;
    if (Math.abs(ob.y - f.y) > LEVEL_GAP) return;
    const rx = ob.x - f.x, rz = ob.z - f.z;
    const lz = rx * f.dx + rz * f.dz, lx = rx * f.dz - rz * f.dx;
    if (lz > hl + r || lz < -hl - r || lx > hw + r || lx < -hw - r) return;
    const qz = lz - (lz > hl ? hl : lz < -hl ? -hl : lz), qx = lx - (lx > hw ? hw : lx < -hw ? -hw : lx), d2 = qx * qx + qz * qz;
    if (d2 >= r * r) return;
    if (f.v > 1.5) onHit?.(ob, f);
    if (!ob.push) return;
    let ux = 0, uz = 0, k;
    if (d2 > 1e-8) { const d = Math.sqrt(d2); ux = qx / d; uz = qz / d; k = r - d; }
    else if (hw - Math.abs(lx) < hl - Math.abs(lz)) { ux = lx < 0 ? -1 : 1; k = hw - Math.abs(lx) + r; }
    else { uz = lz < 0 ? -1 : 1; k = hl - Math.abs(lz) + r; }
    k = Math.min(k + 0.005, 0.3);
    ob.push((ux * f.dz + uz * f.dx) * k, (uz * f.dz - ux * f.dx) * k);
  }
  /** A flow car for each one the player took (takeFlow): at a deck's entry, out of your sight if one is. */
  _refillFlow(player) {
    this._flowRefillT = 3;
    const F = this.RN.flow, ent = F && F.entries;
    if (!ent || !ent.length) { this._flowRefill = 0; return; }
    const px = player ? player.x : this.center.x, pz = player ? player.z : this.center.z;
    const q = this._flowEntry(player, px, pz);
    const type = civilianType(this.rng());
    const mesh = this.makeMesh(type, CAR_COLORS[Math.floor(this.rng() * CAR_COLORS.length)]);
    this.scene.add(mesh);
    const v = 17 + this.rng() * 6;
    const f = { mesh, type, e: q.i, s: 0, v, vmax: Math.min(q.vlim || v, v), len: mesh.userData?.len || 4.6, seg: 0 };
    this.flows.push(f);
    this._flowPlace(f);
    this._flowRefill--;
  }
  /** A deck's start for a flow car to join at: out of sight (src/sight.js) - or, with the camera not known, over 120 m
   *  off; the last of a few tries if none is. */
  _flowEntry(player, px = player ? player.x : this.center.x, pz = player ? player.z : this.center.z) {
    const ent = this.RN.flow.entries;
    let q = null;
    for (let k = 0; k < 8 && !q; k++) {
      const e = ent[Math.floor(this.rng() * ent.length)], p = e.pts && e.pts[0];
      const y = e.ys ? e.ys[0] + 1 : (e.y0 || 0) + 1;
      if (!p || (sight.ready && player ? !sight.seen(p[0], y, p[1], { r: 3 }) : Math.hypot(p[0] - px, p[1] - pz) > 120) || k === 7) q = e;
    }
    return q;
  }
  /** Box contact between a flow car (on rails: it is the wall) and the player's car on the same deck. */
  _flowContact(f, pc, sfx) {
    const p = f.mesh.position, reach = (f.len + pc.len) / 2 + 0.5, rx = pc.x - p.x, rz = pc.z - p.z;
    if (rx > reach || rx < -reach || rz > reach || rz < -reach || Math.abs(pc.y - p.y) > 2) return;
    const h = f.mesh.rotation.y, fdx = Math.sin(h), fdz = Math.cos(h), cfx = Math.sin(pc.heading), cfz = Math.cos(pc.heading);
    const ct = boxContact(fp(FP_A, pc.x, pc.z, cfx, cfz, pc.len, pc.wid), fp(FP_B, p.x, p.z, fdx, fdz, f.len, f.mesh.userData?.wid || 1.9));
    if (!ct) return;
    const nx = ct.nx, nz = ct.nz;                     // from the player's car towards the flow car
    pc.x -= nx * (ct.depth + 0.005); pc.z -= nz * (ct.depth + 0.005);
    const cn = cfx * nx + cfz * nz, fn = fdx * nx + fdz * nz, vn = pc.v * cn - f.v * fn;   // closing speed
    if (vn > 0) {
      if (vn > 4) { sfx?.crash?.(); }
      pc.v -= vn * cn * 0.9;
      if (fn < 0) f.v = Math.max(0, f.v - vn);         // it ran into you: it stops too
    }
  }
  /** Compatibility with the grid game: extra scenery flow along a 3D polyline [[x,y,z]...]. */
  addStoryBridge(path3) {
    if (!path3 || path3.length < 2) return;
    const FE = this.RN.flow.edges;
    for (const dir of [1, -1]) {
      const p = dir > 0 ? path3 : path3.slice().reverse();
      const pts = p.map(q => [q[0], q[2]]), cum = new Float32Array(pts.length);
      for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const e = { i: FE.length, kind: 0, pts, ys: null, cum, len: cum[cum.length - 1], vlim: 16, out: [], inn: [], y0: p[0][1], y1: p[p.length - 1][1] };
      e.out.push(e.i);
      FE.push(e);
      for (let k = 0; k < 5; k++) {
        const mesh = this.makeMesh(civilianType((k + 0.5) / 5), CAR_COLORS[k % CAR_COLORS.length]);
        this.scene.add(mesh);
        this.flows.push({ mesh, e: e.i, s: e.len * k / 5, v: 16, vmax: 15 + k, len: 4.6, seg: 0 });
      }
    }
  }

  // ---------------------------------------------------------------- CityCat ferries
  addFerries() {
    if (this.ferries.length || !this.RN.river || !this.o.ferries) return;
    const Rv = this.RN.river;
    for (let k = 0; k < this.o.ferries; k++) {
      const mesh = this.makeMesh('citycat', 0xffffff);
      this.scene.add(mesh);
      const dir = k % 2 ? -1 : 1;
      const s = k % 2 ? Rv.len * 0.62 : Rv.len * 0.12;
      const F = { mesh, s, dir, v: 0, dwell: 0, yaw: 0, seg: 0, stop: null };
      const t = this._sampleRiver(F, s);
      F.yaw = Math.atan2(t.dx * dir, t.dz * dir);
      this.ferries.push(F);
    }
  }
  _sampleRiver(F, s) {
    const Rv = this.RN.river, P = Rv.pts, C = Rv.cum, n = P.length;
    s = Math.max(0, Math.min(Rv.len, s));
    let i = F.seg < n - 1 ? F.seg : 0;
    if (C[i] > s) i = 0;
    while (i < n - 2 && C[i + 1] < s) i++;
    F.seg = i;
    const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - C[i]) / l));
    const o = this._tmp;
    o.x = a[0] + (b[0] - a[0]) * t; o.z = a[1] + (b[1] - a[1]) * t; o.dx = (b[0] - a[0]) / l; o.dz = (b[1] - a[1]) / l;
    return o;
  }
  _updateFerries(dt, time) {
    if (!this.ferries.length || this.ferrySim) return;   // (ferrySim: src/ferry/index.js runs the river service instead)
    const Rv = this.RN.river, stops = Rv.stops;
    for (const F of this.ferries) {
      if (F.dwell > 0) { F.dwell -= dt; if (F.dwell <= 0 && F.turn) { F.dir = -F.dir; F.turn = false; } }
      else {
        let next = null;
        if (F.dir > 0) { for (const st of stops) if (st.s > F.s + 0.5) { next = st; break; } }
        else for (let i = stops.length - 1; i >= 0; i--) if (stops[i].s < F.s - 0.5) { next = stops[i]; break; }
        const dist = next ? Math.abs(next.s - F.s) : Math.max(0, F.dir > 0 ? Rv.len - F.s : F.s);
        const vt = Math.min(7.5, Math.sqrt(2 * 0.45 * dist) + 0.4);
        F.v += Math.max(-0.9 * dt, Math.min(0.5 * dt, vt - F.v));
        const step = F.v * dt;
        if (step >= dist) {
          F.s = next ? next.s : F.dir > 0 ? Rv.len : 0; F.v = 0; F.dwell = 14;
          if (!next || next === stops[0] || next === stops[stops.length - 1]) F.turn = true;
        } else F.s += F.dir * step;
      }
      const t = this._sampleRiver(F, F.s);
      // keep to starboard (right) of the channel when under way, so two CityCats pass port to port; centred at the pontoons
      let dStop = 1e9; for (const st of stops) dStop = Math.min(dStop, Math.abs(st.s - F.s));
      const off = 9 * Math.min(1, Math.max(0, (dStop - 20) / 80));
      const hx = t.dx * F.dir, hz = t.dz * F.dir;
      const x = t.x - hz * off, z = t.z + hx * off;
      // heading eases round (a full turn takes a few seconds while dwelling at a terminal)
      const want = F.turn && F.dwell > 0 ? Math.atan2(-hx, -hz) : Math.atan2(hx, hz);
      let dy = want - F.yaw; while (dy > Math.PI) dy -= 2 * Math.PI; while (dy < -Math.PI) dy += 2 * Math.PI;
      F.yaw += Math.max(-0.5 * dt, Math.min(0.5 * dt, dy));
      F.mesh.position.set(x, WATER_Y + Math.sin(time * 1.3 + F.s * 0.01) * 0.05, z);
      F.mesh.rotation.y = F.yaw;
    }
  }
}
