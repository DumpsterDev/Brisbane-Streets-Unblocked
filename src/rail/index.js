// The city trains in the game (stage 1, solo game only, 2026-11-01; the contract is src/rail/README.md, section 7 D):
// the integrator. One createRail(ctx) owns the network, the timetable and every builder's module under one
// ResourceScope('rail') (a child scope each), steps them in the order the contract sets, and is the one thing src/main.js
// talks to - as src/ferry/index.js is for the CityCats.
//
//   const rail = createRail(ctx)
//   rail.update(dt)                 once per simulateStep: after Play the first call starts the load (network.json, on an
//                                   idle tick - never at a load step); then svc.step once, and the ride, the fleet, the
//                                   stations, the corridor, the hazards and the sound with the same events
//   rail.playerUpdate(dt, fwd, str) -> bool   from updatePlayer: true while the ride has the player
//   rail.interact() -> bool         E (refused while ctx.blocked(): the Bus Grand Prix - nothing starts, a ride ends)
//   rail.prompt() / rail.hud()      the E line / the panel aboard ({ title, next, help, kmh })
//   rail.camera(dt) -> bool         aboard: places ctx.camera (first person or the chase view); false on foot
//   rail.camInfo, rail.aboard(), rail.busy, rail.view ('fp' | 'chase')
//   rail.warm(on)                   the loading step's warm-up (the fleet's draws; the model's programs are built with
//                                   renderer.compileAsync as soon as it arrives - src/rail/model.js warmTrain)
//   rail.reset()                    off any train, no fade (respawn, teleport)
//   rail.camBlocked(x, y, z)        the follow camera's extra walls: a train's cars near you, the stations' roofs (the
//                                   camera pulls in rather than sit inside a car or up in a canopy - src/main.js)
//   rail.toggleView()               aboard: first person <-> the chase view (C; the phone's eye button)
//   rail.drawMap(g, ox, oz, k, cx, cz, r, big)   the lines and the stations on the minimap / the big map (canvas 2D:
//                                   a world point at ((x - ox) * k, (z - oz) * k); only what is within r of (cx, cz))
//   rail.tryAt('train' | 'ride')    the try links: on Roma St Platform 4 with a train coming in / aboard it to South Brisbane
//   rail.stats, rail.debug*, rail.dispose()
// ctx: { scene, camera, renderer, cam, player, W, world, keys, sfx, subtitle, toast, hurtPlayer, pHuman(), crime(), touch,
//        peds(), traffic(), playerVehicle(), carHit(car, v, x, z), population, Human, budget, hour(), night(), phone,
//        lite, fade(alpha), blocked(), place(x, y, z, heading), advanceClock(simSeconds), load() (tests: the JSON),
//        idle() (tests: a promise for the next idle moment), everyMs (tests: the areas' check interval), url }
// Online (ctx.room, src/multiplayer/online.js railRoom, 2026-11-04): the same trains on every screen, computed from the room's
// clock (src/rail/timetable.js room mode); nothing brakes for one player, nobody skips, no platform people (each screen would
// have its own), the crowd's paths left alone (they are the same on every screen). seatPose draws another player's ride.
import { minuteAt, advance as clockAdvance } from '../sim/clock.js';
import { railKey, railVeh, seatU, seatSits } from '../sim/rail.js';
import { ResourceScope } from '../memory/lifetime.js';
import { SIMLOD, ACTIVE, simState, tier as simTier } from '../simlod.js';
import { createNet, doorPoint, stopOf, carBox, pathAt, poseCar, keepOffTest, nearestTrack, sNear, DANGER } from './net.js';
import { STATION_LEVELS } from './levels.js';
import { createService, TT } from './timetable.js';
import { createFleet } from './fleet.js';
import { createCorridor } from './corridor.js';
import { createStations } from './stations.js';
import { createRide } from './ride.js';
import { createHazard } from './hazard.js';
import { createRailAudio, RAIL_AUDIO } from './audio.js';
import { CRACK, CRACK_NOW, CRACK_PLACE, CRACK_LOCAL, CRACK_ESC, CRACK_ESC_BIT, CRACK_POOLS, PAX_REACT, crackAt, crackId, crackLook, crackLine, crackReact, crackPlan } from './crackhead.js';
import { createRailLines, STATION_NAMES } from './lines.js';
import { warmTrain } from './model.js';
import { createInsideView, warmInside } from './inside.js';
import { RAIL_OP } from '../sim/rail.js';
import { createRiders, personId, RIDERS } from './riders.js';
import { createTunnelView } from './tunnel.js';
import { createPassengers } from './passengers.js';
import { createFlow } from './stationflow.js';
import { createPeopleDraw } from './peopledraw.js';
import { lookOfPerson } from './peoplelook.js';
import { createPeopleSound } from './peoplesound.js';
import { signName, firstBeyond } from './routes.js';
import { leaf, lamps, setDoorRiders } from './doors.js';
import * as THREE from '../../vendor/three/three.module.js';
import { STATION_MODELS } from './stationdata.js';

export const RAIL_URL = 'data/rail/network.json', RAIL_PEOPLE_URL = 'data/rail/people.json';
const PITS = Object.values(STATION_MODELS).filter(M => M.pit).map(M => ({ A: M.frame.A, U: M.frame.U, N: M.frame.N, ...M.pit }));
/** in a modelled station's pit (Central's platforms, on what the map still calls a plaza) */
const inPit = (x, z) => { for (const P of PITS) { const dx = x - P.A[0], dz = z - P.A[1], s = dx * P.U[0] + dz * P.U[1], t = dx * P.N[0] + dz * P.N[1]; if (s >= P.s0 && s <= P.s1 && t >= P.t0 && t <= P.t1) return true; } return false; };
export const RAIL = Object.freeze({
  interiorIdle: 8,      // s off the train before the car interior (and its hold on the model) is let go
  tryLead: -0.3,        // s before the train's arrival the train try link puts you on the platform (just after: beside it as it stands, with the whole of the doors to watch)
  insideNear: 8,        // m from an open door the real inside of that car is drawn, on foot
  insideLoad: 70,       // m from a standing train the inside starts to load
  tryStep: 0.25,        // s a step of the try links' fast-forward of the timetable
  jump: 600,            // s, online: a bigger gap in the room's clock is a restarted room: planned again from there
  tryMax: 1800,         // s the try links fast-forward at most (the longest gap in service hours is ~15 min)
  floorWait: 20,        // s the try links wait for the station's floors before giving up
});
const hyp = Math.hypot;
const defaultIdle = () => new Promise(r => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout: 500 }) : setTimeout(r, 0)));

export function createRail(ctx) {
  const { player } = ctx;
  if (!player) throw new Error('rail: no player');
  const room = ctx.room || null;
  const scope = new ResourceScope('rail');
  const idle = ctx.idle || defaultIdle;
  const phone = !!(ctx.phone || ctx.lite), lite = !!ctx.lite;
  const hour = () => (ctx.hour ? ctx.hour() : 12);
  const ext = { hour: 12 };
  const keepAboard = tr => !!ride && ride.aboard() === tr;   // (a jump of the clock re-plans every train but the one you ride: src/rail/timetable.js setHour)
  let phase = 'idle', loadMs = 0, error = null, stepDt = 1 / 30;
  let net = null, svc = null, lines = null, fleet = null, corridor = null, stations = null, ride = null, hazard = null, audio = null;
  let rideScope = null;
  const rideCtx = {};
  const sims = new Map();                    // trip id -> its simulation LOD state (SIMLOD.train: the hazards' active ring)
  let insideView = null, riders = null, offT = 0, tunnel = null, Q = null, flow = null, peopleD = null, peopleS = null, peopleOn = false, peoplePaths = null, peopleT = 0, targetsDone = false, peopleClock = 0, peopleReal = 0;
  let pendingTry = null, tryState = null, tryCrack = false;
  if (ctx.renderer) { warmTrain(ctx.renderer, ctx.scene, ctx.camera); warmInside(ctx.renderer, ctx.scene, ctx.camera); }   // (the model's programs: built when it arrives)

  // ---- the load: after Play, on idle ticks (the JSON, then the network, then the service, then the modules)
  async function load() {
    phase = 'loading';
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      await idle();
      if (scope.closed) return;
      const json = ctx.load ? await ctx.load() : await fetch(ctx.url || RAIL_URL, { signal: scope.signal }).then(r => { if (!r.ok) throw new Error(`rail: ${r.status} for network.json`); return r.json(); });
      if (scope.closed) return;
      await idle(); if (scope.closed) return;
      net = createNet(json);
      await idle(); if (scope.closed) return;
      // (where the people at the stations walk: without it the trains run on and the stations stand empty)
      try { peoplePaths = ctx.loadPeople ? await ctx.loadPeople() : ctx.load ? null : await fetch(ctx.peopleUrl || RAIL_PEOPLE_URL, { signal: scope.signal }).then(r => (r.ok ? r.json() : null)); } catch (err) { if (err?.name !== 'AbortError') console.warn('[rail] no station people', err); peoplePaths = null; }
      if (scope.closed) return;
      await idle(); if (scope.closed) return;
      svc = room
        ? createService(net, { now0: room.time(), seed: room.seed(), room: { hourOf: t => minuteAt(t) / 60, shownHour: t => clockAdvance(hour() * 60, t - room.time()) / 60 } })
        : createService(net, { hour0: hour(), day0: ctx.gameDay?.() ?? 0, dow0: ctx.dow?.() ?? 1, seed: 1 });
      await idle(); if (scope.closed) return;
      build();
      await idle(); if (scope.closed) return;
      keepCrowdOff();
      phase = 'ready';
      loadMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    } catch (err) {
      if (scope.closed || err?.name === 'AbortError') return;
      error = String(err?.message || err); phase = 'failed';
      console.warn('[rail] the trains could not start', err);
    }
  }
  function build() {
    lines = createRailLines({ subtitle: ctx.subtitle, sfx: ctx.sfx, voiced: ctx.voiced ?? true });   // (recorded: data/rail_lines_2026.json, dfbd6ca)
    fleet = createFleet({ scene: ctx.scene, camera: ctx.camera, renderer: ctx.renderer, net, svc, scope: scope.child('rail-fleet'), phone, lite, night: () => (tunnel?.active ? 1 : ctx.night ? ctx.night() : 0), underground: () => !!tunnel?.active });   // (underground: the windows dark outside, the cars' lights on)
    corridor = createCorridor({ scene: ctx.scene, W: ctx.W, world: ctx.world, net, scope: scope.child('rail-corridor'), phone, lite, budget: null, everyMs: ctx.everyMs });
    stations = createStations({ scene: ctx.scene, W: ctx.W, world: ctx.world, net, svc, scope: scope.child('rail-stations'), phone, lite, hour, night: ctx.night || (() => 0), everyMs: ctx.everyMs, renderer: ctx.renderer || null, camera: ctx.camera || null, budget: ctx.budget || null, targets: ctx.targets || null });
    if (ctx.renderer) stations.warm(ctx.renderer, ctx.scene, ctx.camera);   // (the stations' program: built before the first one shows)
    makeRide();
    // (underground, aboard: the bore round your train, the city above not drawn - src/rail/tunnel.js)
    tunnel = ctx.camera ? createTunnelView({ scene: ctx.scene, camera: ctx.camera, phone, net, night: () => (ctx.night ? ctx.night() : 0) }) : null;
    scope.defer(() => tunnel?.dispose());
    insideView = createInsideView({ scene: ctx.scene, cars: net.ngr.cars, phone, lite, scope: scope.child('rail-inside') });
    makePeople();
    rideCtx.seatTaken = (tr, k, i) => !!riders?.taken(tr, k, i);
    audio = createRailAudio({ sfx: ctx.sfx || null, subtitle: ctx.subtitle || null, net, svc, camera: ctx.camera, lines, phone, aboard: () => ride?.aboard() || null, scope: scope.child('rail-audio') });
    ctx.budget?.register?.('audio', () => ({ MB: audio?.clipMB() || 0 }));       // (the recorded clips while they're held: BUDGETS.*.audio; nothing else reports to it yet)
    scope.defer(() => ctx.budget?.unregister?.('audio'));
    rideCtx.onDoorBlock = (tr, k, d, x, z) => audio?.doorBlocked(tr, x, z);
    hazard = createHazard({ net, svc, player, peds: room ? null : ctx.peds, traffic: ctx.traffic, hurtPlayer: ctx.hurtPlayer, crime: ctx.crime, playerVehicle: ctx.playerVehicle,
      aboard: () => ride?.aboard() || null, horn: tr => audio?.horn(tr), active: activeTrain, carHit: ctx.carHit, W: ctx.W, scope: scope.child('rail-hazard') });
    ctx.budget?.register?.('rail', reporter);
    scope.defer(() => ctx.budget?.unregister?.('rail'));
  }
  // ---- the people on the trains and at the stations: worked out from the clock (src/rail/passengers.js, stationflow.js), drawn together (peopledraw.js) in the GPU crowd's one draw and on a few rigs
  function makePeople() {
    const cars = net.ngr.cars;
    Q = createPassengers(cars);
    setDoorRiders((tr, j, k, d) => Q.movers(tr, j, k, d));
    scope.defer(() => setDoorRiders(null));
    riders = createRiders({ cars, Q, svc, lookOf: lookOfPerson });
    flow = createFlow({ net, svc, paths: peoplePaths || {}, Q, lookOf: lookOfPerson, phone, lite });
    peopleD = createPeopleDraw({ scene: ctx.scene, Human: ctx.Human || null, population: ctx.population || null, phone, lite, THREE, now: () => svc.now });
    peopleS = createPeopleSound({ sfx: ctx.sfx || null, D: peopleD, svc, Reactions: ctx.Reactions || null, prio: ctx.chatterPrio ?? 0, quiet: () => !!ctx.quiet?.() });
    if (ctx.sfx) ctx.sfx.railCrowd = () => peopleS?.spot || null;   // (the crowd's murmur where a lot of them are: src/audio.js)
    if (room?.hooks) room.hooks.onHit = (key, low, t) => { const id = key * 4096 + low; peopleD?.strike(id); if (low === CRACK.low) { if (showTrip?.id === key) crackHit(showTrip, t); return; } flow?.hit(id, t, 0, 0); };
    scope.defer(() => { riders?.dispose(); peopleS?.dispose(); peopleD?.dispose(); const c = ctx.crowd?.(); c?.extra?.(drawPeople, true); peopleOn = false; if (ctx.sfx) ctx.sfx.railCrowd = null; if (room?.hooks) room.hooks.onHit = null; });
  }
  /** a blow from the player (src/combat.js): someone at a station staggers and runs for the way out, on every screen (RAIL hit); someone in a seat flinches and stays; the assault counts as it does for anybody */
  function targetsOn() {
    if (targetsDone) return;
    const c = ctx.combat?.(); if (!c?.addTargets) return;
    targetsDone = true;
    c.addTargets('rail_people', {
      each(fn) {
        if (phase !== 'ready' || !flow) return;
        flow.eachNear(player.x, player.z, 3, (id, x, y, z, h, look) => { if (Math.abs(y - player.y) < 1.5) fn({ id, x, z, y, h: { look }, rider: false }, x, z); });
        riders?.eachNear(player.x, player.z, 2.5, (id, x, y, z, look) => fn({ id, x, z, y, h: { look }, rider: true }, x, z));
        const tr = showTrip, ci = tr && CRACK_NOW.get(crackId(tr));   // (the train's crackhead: he can be hit - he never hits back)
        if (ci && Math.hypot(ci.x - player.x, ci.z - player.z) < 2.5 && Math.abs(ci.y - player.y) < 1.6) fn({ id: crackId(tr), x: ci.x, z: ci.z, y: ci.y, h: { look: crackLook(tr) }, rider: true, crack: tr }, ci.x, ci.z);
      },
      hit(o) {
        if (!flow) return false;
        const t = svc.now;
        peopleD.strike(o.id);
        if (o.crack) crackHit(o.crack, t);
        else if (!o.rider) flow.hit(o.id, t, player.x, player.z);
        room?.send(RAIL_OP.hit, Math.floor(o.id / 4096), 0, o.id % 4096, t);
        const cr = ctx.crime?.(); cr?.crime?.('assault', 0.6);
        return 'hit';
      },
    });
  }
  const _pcam = { x: 0, y: 0, z: 0, fx: 0, fz: 0 }, _pbodies = [];
  const seatHeld = (tr, k, u, v) => { const P = ride?.P, a = ride?.aboard?.(); return !!(a && a === tr && P?.mode === 'seat' && P.seat && P.seat.k === k && Math.abs(P.seat.u - u) < 0.02 && Math.abs(P.seat.v - v) < 0.02); };
  /** once a frame (the crowd's present; with no crowd, once a step) */
  function drawPeople(api, dt, camPos) {
    if (!peopleD || phase !== 'ready') return;
    _pcam.x = camPos.x; _pcam.y = camPos.y; _pcam.z = camPos.z;
    const e = ctx.camera?.matrixWorld?.elements; if (e) { _pcam.fx = -e[8]; _pcam.fz = -e[10]; }
    _pbodies.length = 0;
    if (!ride?.aboard?.() && !player.driving) _pbodies.push(player.x, player.y, player.z);
    // (aboard, seen from within: where you stand, so whoever gets on, off or walks the aisle steps round you - 2026-11-09, at the stops
    //  they walked through the camera. Feet under the eye)
    else if (ride?.aboard?.() && ride.P?.view === 'fp') _pbodies.push(_pcam.x, _pcam.y - 1.55, _pcam.z);
    room?.bodies?.(_pbodies);
    peopleD.touch(!ride?.aboard?.() && !player.driving ? player.x : NaN, player.y, player.z);
    peopleD.begin();
    // (the frame's own moment: the service's clock moves in 30 Hz steps, and someone walking on them judders on a faster screen. Online the room's clock read now, which is the frame's already (src/multiplayer/world.js); solo a clock of the frames' own, always forward, kept to the service's gently)
    if (room) { const t = room.time(), adv = t - peopleClock, pn = performance.now(), real = (pn - peopleReal) / 1000; peopleReal = pn; if (adv > 0.35 || adv < -0.35 || !(real > 0)) peopleClock = t; else peopleClock += Math.max(0, Math.min(Math.max(real, dt) * 1.6, adv)); }   // (a small leap of the clock after a hitch, spread over a few frames: everyone taking a stride in one frame reads as a lurch. A long frame is real time gone by: taken whole)
    else {
      const off = svc.now - peopleClock;
      if (Math.abs(off) > 1) peopleClock = svc.now;
      else peopleClock += dt + Math.max(-dt * 0.1, Math.min(dt * 0.1, off * dt));
    }
    riders.collect(peopleD, _pcam, seatHeld, peopleClock, _pbodies);
    flow.collect(peopleD, _pcam, _pbodies, peopleClock);
    peopleD.end(api, dt, _pcam);
  }
  function stepPeople(dt) {
    const c = ctx.crowd?.();
    if (c?.extra && !peopleOn) { c.extra(drawPeople); peopleOn = true; }
    else if (!c?.extra) drawPeople(null, dt, ctx.camera?.position || player);
    if ((peopleT -= dt) <= 0) { peopleT = 0.5; flow.update(player.x, player.z); targetsOn(); }
    peopleS?.update(dt);
  }
  /** the crowd keeps off the tracks at street level while the trains are here (the Roma St throat's footway across the
   *  yard, a siding's path: src/osm/peds.js keepOff - a few ms once, on its own idle tick); disposed (online) the ground
   *  is given back and the crowd walks as before */
  function keepCrowdOff() {
    if (room) return;
    const crowd = ctx.peds?.();
    if (!crowd?.keepOff || !ctx.W?.groundY) return;
    const K = keepOffTest(net, (x, z) => ctx.W.groundY(x, z));
    // (and out of a modelled station's pit: Central's platforms stand on what the map still calls a plaza)
    crowd.keepOff({ at: (x, z) => inPit(x, z) || K.at(x, z), near: b => K.near(b) || PITS.length > 0,
      line(x0, z0, x1, z1) { if (K.line(x0, z0, x1, z1)) return true; const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 3); for (let i = 0; i <= n; i++) if (inPit(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n)) return true; return false; } });
    scope.defer(() => crowd.keepOff(null));
  }
  function makeRide() {
    rideScope = scope.child('rail-ride');
    Object.assign(rideCtx, {
      player, cam: ctx.cam, camera: ctx.camera, W: ctx.W, net, svc, stations, keys: ctx.keys, toast: ctx.toast, subtitle: ctx.subtitle, touch: !!ctx.touch,
      fade: a => ctx.fade?.(a), hour, lines, crime: ctx.crime, pHuman: ctx.pHuman, col: ctx.world?.col || null, scope: rideScope, room,
      viewBlocked: (x, y, z) => !!ctx.world?.col?.pointBlocked?.(x, y, z) || !!stations?.roofAt?.(x, y, z) || !!tunnel?.blocked(x, y, z),   // (underground: the chase view stays in the bore)
      // (by a mouth and in the bore: over the roof, under the crown; under a station's deck or canopy - Central's - under the overhead line's
      //  hangers there: 2026-11-08, they passed through the chase view at 6.3 m as a grey slab down the middle of the picture)
      boreCeil: (tr, s) => (tunnel && tr ? tunnel.ceil(tr, s) : Infinity),   // (in a bore or by its mouth: the chase view on the track behind your car - src/rail/ride.js)
      camCeil: (tr, x, z) => { if (!tr) return Infinity; const s = camSAt(tr, x, z), c = tunnel ? tunnel.ceil(tr, s) : Infinity; pathAt(tr.T, s, _cp); return stations?.roofAt?.(x, _cp.y + 7.5, z) || stations?.roofAt?.(x, _cp.y + 6.5, z) ? Math.min(c, _cp.y + 4.6) : c; },
    });
    rideCtx.onDoorPress = (tr, k, d) => pressSound(tr, k, d);
    ride = createRide(rideCtx);
    if (room?.hooks) room.hooks.onDoor = (key, k, d) => { const tr = svc.trips.find(q => q.id === key); if (tr && tr.atStop >= 0) pressSound(tr, k, d); };
  }
  // the s of the camera along the route of the train you're aboard: first person, where you stand; the chase view, its own place (from last
  // frame) - the view goes underground where the camera crosses a mouth's face, not where your seat does
  const _cs = { y: 0, hidden: false };
  function camSAt(a, x, z) { const s = sNear(a.T, x, z, a.s - 220, a.s + 30, 14, _cs); return s === s ? s : a.s - (ride?.P?.u ?? 70); }
  function camS(a) { const c = ctx.camera?.position; return ride?.P?.view === 'chase' && c ? camSAt(a, c.x, c.z) : a.s - (ride?.P?.u ?? 70); }
  const reporter = () => ({
    roots: [...(fleet?.roots() || []), ...(corridor?.roots() || []), ...(stations?.roots() || []), ...(insideView?.roots() || [])],
    rigs: peopleD?.rigCount?.() || 0,
  });
  /** the hazards look at a train every step only while it is ACTIVE (SIMLOD.train: near you, or closing on you) */
  function activeTrain(tr, d) {
    if (!tr.started || !tr.drawn || tr.hidden) return false;
    let s = sims.get(tr.id); if (!s) { s = simState(); sims.set(tr.id, s); }
    return simTier(s, d, stepDt, SIMLOD.train, { ttc: tr.v > 0.3 ? d / tr.v : Infinity }) === ACTIVE;
  }

  // ---- the real inside: the car you're in and its neighbours through the gangways (first person); on foot, the car at the open door you're by; who's in them
  const _ip = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sFront: 0, sRear: 0, hidden: false, draw: false, clip: null }, _id = { x: 0, y: 0, z: 0, yaw: 0, nx: 0, nz: 0 };
  const _il = { flash: false, ring: false, phase: 'shut' };
  let carOffs = null;
  /** which trip's cars to fill -> sets showTrip, showMask; wants the model while a train stands near */
  let showTrip = null, showMask = 0, cutMask = 0, pidKey = -1, nearSide = -1;
  function stepInterior(dt) {
    const cars = net.ngr.cars, NC = cars.length;
    if (!carOffs) { carOffs = new Float64Array(NC + 1); for (let k = 0; k < NC; k++) carOffs[k + 1] = carOffs[k] + cars[k].len; }
    showTrip = null; showMask = 0; cutMask = 0;
    let want = false;
    const a = ride.aboard();
    if (a) {
      want = true;
      if (ride.P.view === 'chase' && !ride.P.tween) {
        // (the chase view, from behind and above: the car you're in with its roof off and its real inside in it - whoever is aboard
        //  it, the crackhead among them, seen from over your shoulder. 2026-11-09, the owner: he was "not even inside the train")
        const k = ride.carNow();
        if (k >= 0) { showTrip = a; showMask = 1 << k; cutMask = showMask; }
      } else if (ride.P.view === 'fp' || ride.P.tween) {
        const k = ride.carNow();
        if (k >= 0) {
          showTrip = a;
          // (a phone: your car and the one whose end you're nearer; desktop: both neighbours)
          if (phone) {
            // (the neighbour changes 2 m past the car's middle, not at it: walking about there, the car beyond the gangway doesn't come and go)
            const du = ride.P.u - carOffs[k] - cars[k].len / 2; if (du < -2) nearSide = -1; else if (du > 2) nearSide = 1;
            const q = k + nearSide; showMask = 1 << k; if (q >= 0 && q < NC) showMask |= 1 << q;
          }
          else for (let q = Math.max(0, k - 1); q <= Math.min(NC - 1, k + 1); q++) showMask |= 1 << q;
        }
      }
    } else if (ride.busy) want = true;
    else if (fleet.stats.loaded) {      // (never the seats on the platform without the train's shell: the body comes first, the inside waits for it)
      // on foot: a train standing near you?
      const px = player.x, pz = player.z; let bd = RAIL.insideNear;
      for (const tr of svc.trips) {
        if (!tr.started || tr.atStop < 0 || tr.hidden) continue;
        const st = tr.P.stops[tr.atStop]; if (st.hidden) continue;
        pathAt(tr.T, tr.s - 73, _cp); if (hyp(_cp.x - px, _cp.z - pz) > RAIL.insideLoad + 75) continue;
        want = true;
        if (tr.dwellT < TT.doorsOpenAfter) continue;
        for (let k = 0; k < NC; k++) for (let d = 0; d < 2; d++) {
          if (leaf(tr, k, d) < 0.05) continue;
          doorPoint(tr.T, tr.s, cars, k, d, tr.doorSide || st.side, net.ngr, _id);
          const e = hyp(_id.x - px, _id.z - pz);
          if (e < bd) { bd = e; showTrip = tr; showMask = 1 << k; }
        }
      }
    }
    if (want) { offT = 0; insideView.want(true); } else if ((offT += dt) > RAIL.interiorIdle) insideView.want(false);
    insideView.begin();
    if (showTrip && insideView.ready) {
      lamps(showTrip, _il);
      for (let k = 0; k < NC; k++) if ((showMask >> k) & 1) { poseCar(showTrip.T, showTrip.s - carOffs[k], cars[k], _ip); insideView.add(_ip, k, _il.flash ? 1 : 0, !!a && !((cutMask >> k) & 1), ((cutMask >> k) & 1) === 1); }
      if (a) {
        // (the screens' words: only when the stop changes - a canvas upload, no strings each step)
        const key = a.id * 64 + (a.atStop >= 0 ? a.atStop + 32 : a.k);
        if (key !== pidKey) {
          pidKey = key;
          const st = a.atStop >= 0 ? a.P.stops[a.atStop] : a.k < a.nStops ? a.P.stops[a.k] : null;
          const name = st ? STATION_NAMES[st.station] || '' : '';
          const sideWord = st ? (st.side === 'L' ? 'left' : 'right') : '', go = signName(a.to);
          insideView.text(a.atStop >= 0 ? `${name}. Doors open on the ${sideWord}.` : name ? `Next stop: ${name}. Doors will open on the ${sideWord}.` : `This train goes on to ${firstBeyond(a.T.family, a.to) || go}.`, `This is a ${go} train.`);
        }
      }
    } else if (!insideView.ready) showMask = 0;
    insideView.end();
    fleet.setInside(showTrip ? showTrip.id : -1, insideView.ready ? showMask : 0, insideView.ready ? cutMask : 0);
    fleet.setAboard(a ? a.id : -1);
    riders.show(showTrip, showMask);
    crackPlace(dt, a);
  }
  // ---- where this screen has the train's crackhead (src/rail/crackhead.js CRACK_PLACE): in the car you're in (aboard), or the one at
  //      the open door you're by - pacing that car end to end as his walk says for it (crackAt with the car's stretch: the trip and the
  //      clock, so two players in one car see him in the same spot doing the same thing). Changing cars, he walks over to yours - at a
  //      brisk walk, never a jump; you board, he's already there. Two players in different cars each have him in theirs: one man, shown
  //      where you are (2026-11-09: he paced the whole train and most of a ride was in a car nobody was drawing)
  //      What he does there is his plan's (src/rail/crackhead.js crackPlan - the same on every screen): wander; come up to a player in the
  //      car and at them (which player: the same pick on every screen from the ids of the players in that car - the words are that player's
  //      own, crackStep); into a free seat; at a passenger, who reacts (the seating's own deterministic passengers); a pole to hang off
  const _cq2 = {}, _plan2 = { do: 'wander', start: 0, part: 0 }, _plan3 = { do: 'wander', start: 0, part: 0 }, _ps2 = { st: 0, w: 0, L: 0, door: 0, sinceSat: 0 }, _riders = [], _ids = [];
  const CK_WALK = 1.15, CK_GO = 2.4;   // m/s: his walk to a spot; catching up from further than 8 m
  const CT = { trip: -1, slot: -1, k: -1, ok: false, me: false, id: -1, u: 0, v: 0, fu: NaN, fv: NaN, sit: false, sface: 0, hold: false, side: 1, bits: null, back: '', backAt: 0, backSaid: -1 };
  const BITS_PAX = ['point', 'shake_head', 'laugh', 'fist_shake', 'point'], BITS_YOU = ['beckon', 'point', 'shrug', 'hands_up', 'point'], BITS_MOOD = ['laugh', 'fist_shake', 'hands_up', 'laugh', 'clap'];
  const REACT = ['shake_head', 'dismiss', 'arms_crossed', 'step_back', 'shake_head'];
  const h01 = (a, b) => { let h = Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663); h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const busySeat = (tr, k, i, t0) => Q.state(tr, k, i, false, t0, _ps2).st !== 0 || Q.state(tr, k, i, false, t0 + CRACK.slot, _ps2).st !== 0 || seatHeld(tr, k, riders.seats[k][i].u, riders.seats[k][i].v);
  const sitsThrough = (tr, k, i, t0) => Q.state(tr, k, i, false, t0, _ps2).st === 1 && Q.state(tr, k, i, false, t0 + CRACK.slot, _ps2).st === 1;
  /** the spot of slot n's plan in car k (once a slot, and when the car changes) */
  function crackTarget(tr, k, n, plan, a) {
    const C = CT, car = net.ngr.cars[k], c0 = carOffs[k], t0 = tr.t0 + n * CRACK.slot, seats = riders.seats[k];
    C.trip = tr.id; C.slot = n; C.k = k; C.ok = false; C.me = false; C.id = -1; C.fu = NaN; C.fv = NaN; C.sit = false; C.hold = false; C.bits = null; C.back = '';
    const pick = (m, salt) => Math.floor(h01(tr.id * 31 + salt, n) * m);
    if (plan.do === 'sit') {
      // (a seat nobody's in now or for the slot, nor you)
      let free = 0; for (let i = 0; i < seats.length; i++) if (!busySeat(tr, k, i, t0)) free++;
      let want = free ? pick(free, 3) : -1;
      for (let i = 0; i < seats.length && want >= 0; i++) {
        if (busySeat(tr, k, i, t0) || want--) continue;
        const st = seats[i]; C.u = c0 + (st.side ? st.u : st.u - st.face * RIDERS.seatBack); C.v = st.side ? st.v + st.side * RIDERS.benchIn : st.v;
        C.sface = st.side ? (st.side > 0 ? Math.PI / 2 : -Math.PI / 2) : (st.face > 0 ? 0 : Math.PI); C.sit = true; C.ok = true;
      }
    } else if (plan.do === 'pax') {
      // (someone sitting there now and still there at the slot's end)
      let m = 0; for (let i = 0; i < seats.length; i++) if (sitsThrough(tr, k, i, t0)) m++;
      let want = m ? pick(m, 5) : -1;
      for (let i = 0; i < seats.length && want >= 0; i++) {
        if (!sitsThrough(tr, k, i, t0) || want--) continue;
        const st = seats[i]; C.id = personId(tr.id, k, i, false);
        C.u = c0 + st.u; C.v = st.side ? st.v - Math.sign(st.v) * 0.75 : 0; C.fu = c0 + st.u; C.fv = st.v; C.bits = BITS_PAX; C.ok = true;
        const L = lookOfPerson(tr, C.id), pool = CRACK_POOLS[L && L.female ? 'backf' : 'backm'];
        let r = PAX_REACT.get(C.id); if (!r) { if (PAX_REACT.size > 16) PAX_REACT.clear(); PAX_REACT.set(C.id, r = { bit: '', at: 0, away: 0 }); }
        r.bit = REACT[pick(REACT.length, 7)]; r.at = t0 + 4.5; r.away = (st.v > 0 ? -1 : 1) * 1.1;
        C.back = pool[pick(pool.length, 9)] || ''; C.backAt = t0 + 8.5;
      }
    } else if (plan.do === 'mood') {
      const d = pick(car.doors.length, 11); C.u = c0 + car.doors[d] + (pick(2, 12) ? 0.7 : -0.7); C.v = pick(2, 13) ? 0.42 : -0.42; C.hold = true; C.bits = BITS_MOOD; C.ok = true;
    } else if (plan.do === 'you') {
      // (the players in this car in id order - the same pick on every screen; offline, you)
      const mine = a === tr && ride.carNow() === k, myId = room?.me?.() ?? 0, veh = railVeh(tr.id), c1 = carOffs[k + 1];
      _riders.length = 0; if (room?.riders) room.riders(_riders);
      _ids.length = 0; if (mine) _ids.push(myId);
      for (let i = 0; i + 2 < _riders.length; i += 3) { const u = seatU(_riders[i + 2]); if (_riders[i + 1] === veh && u >= c0 && u < c1) _ids.push(_riders[i]); }
      if (!_ids.length) return;
      _ids.sort((x, y) => x - y);
      const chosen = _ids[Math.floor(h01(tr.id * 31 + 17, plan.start) * _ids.length)];
      let cu = c0 + car.len / 2; C.me = mine && chosen === myId;
      if (!C.me) for (let i = 0; i + 2 < _riders.length; i += 3) if (_riders[i] === chosen) cu = seatU(_riders[i + 2]);
      C.id = chosen; C.u = C.me ? ride.P.u : cu; C.v = 0; C.side = CRACK_PLACE.trip === tr.id && CRACK_PLACE.u < C.u ? -1 : 1; C.bits = C.me ? null : BITS_YOU; C.ok = true;
    }
  }
  function crackPlace(dt, a) {
    const P = CRACK_PLACE, tr = showTrip;
    if (!tr || !tr.live || !showMask) { P.trip = -1; return; }
    const cars = net.ngr.cars, NC = cars.length;
    let k = a === tr ? ride.carNow() : -1;
    if (k < 0) { k = 0; while (k < NC - 1 && !((showMask >> k) & 1)) k++; }
    const u0 = carOffs[k] + (k === 0 ? CRACK.end : 1.1), u1 = carOffs[k + 1] - (k === NC - 1 ? CRACK.end : 1.1);
    const now = svc.now, LT = carOffs[NC], at = crackAt(tr, now, LT, _cq2, u0, u1), n = at.slot, plan = crackPlan(tr, n, _plan2);
    // (you shouldered him - crackStep: he's on you, wherever his plan had him, until he's had his say)
    if (a === tr && now < CK.focusUntil) { plan.do = 'you'; plan.start = -2; if (CT.slot !== -2 || CT.trip !== tr.id || CT.k !== k) { CT.trip = tr.id; CT.slot = -2; CT.k = k; CT.ok = true; CT.me = true; CT.id = -1; CT.u = ride.P.u; CT.v = 0; CT.side = P.u >= ride.P.u ? 1 : -1; CT.bits = null; CT.back = ''; CT.sit = false; CT.hold = false; CT.fu = NaN; } }
    else if (CT.slot === -2) CT.slot = -1;
    if (CT.slot !== -2 && (CT.trip !== tr.id || CT.slot !== n || CT.k !== k)) crackTarget(tr, k, n, plan, a);
    const t0 = tr.t0 + n * CRACK.slot, inSlot = now - t0, C = CT;
    let tu = at.u, tv = at.v, hold = at.hold, bit = at.bit, bitAt = at.bitAt, fu = NaN, fv = NaN, sit = false, wanders = true;
    if (C.ok && !(plan.do === 'mood' && at.hold) && !(plan.do === 'you' && C.me && CK.doneRun === plan.start)) {   // (done with you - stormed off, or paid: off about his business)
      wanders = false; hold = C.hold; fu = C.fu; fv = C.fv; sit = C.sit; tv = C.v; tu = C.u;
      if (plan.do === 'you') {
        // (2026-11-09, the owner: "the crackhead seems anchored into me when i walk": his spot was you + 1.15 m every frame, so he slid along
        //  with you. Now he stands his ground while you're 0.8-2.3 m off, facing you, and walks after you at a walk when you go further)
        const pu = C.me ? ride.P.u : C.u, gap = P.trip === tr.id ? P.u - pu : C.side;
        tu = Math.abs(gap) <= 2.3 && P.trip === tr.id ? P.u : Math.max(u0, Math.min(u1, pu + (gap >= 0 ? 1 : -1) * 1.15));   // (close: he stays where he is - you can walk right past him, and he steps aside as you do: riders.js round)
        fu = pu; fv = C.me ? ride.P.v || 0 : 0;
      }
      const j = Math.floor(inSlot / 3.2); bit = C.bits ? C.bits[j % C.bits.length] : ''; bitAt = t0 + j * 3.2 + 0.4;
      // (the passenger answers back, where he is - every screen at the same moment)
      if (C.back && C.backSaid !== n && now >= C.backAt && now < C.backAt + 2) { C.backSaid = n; const ci = CRACK_NOW.get(crackId(tr)); if (ci) lines?.say(C.back, { x: ci.x, z: ci.z, range: 18, speaker: peopleD?.rigOf?.(C.id) || null, follow: crackFollow }); }   // (beside him: his place, moving with the train)
    }
    if (P.trip !== tr.id) { P.trip = tr.id; P.u = tu; P.v = tv; P.k = k; }      // (aboard, or the doors open by you: he's in there already)
    // (into another car - you boarded one further along, or walked through: he comes in through its gangway at the end nearer where he was,
    //  a few metres from you, not a walk the length of the train)
    if (P.k !== k) { P.k = k; if (Math.abs(tu - P.u) > 12) { P.u = P.u < carOffs[k] ? carOffs[k] + 0.4 : carOffs[k + 1] - 0.4; P.v = 0; } }
    const du = tu - P.u, step = (Math.abs(du) > 8 ? CK_GO : CK_WALK) * dt;
    const vT = Math.abs(du) > 0.4 ? 0 : tv, dv = vT - P.v;                // (along the aisle, then across to the spot)
    const moving = Math.abs(du) > step + 0.04 || Math.abs(dv) > 0.04;
    if (Math.abs(du) <= step + 0.04) P.u = tu; else P.u += Math.sign(du) * step;
    P.v = Math.abs(dv) <= 1.2 * dt ? vT : P.v + Math.sign(dv) * 1.2 * dt;
    if (!moving && wanders) P.v = at.v;
    P.dir = moving ? Math.sign(du) || P.dir : at.dir;
    P.walking = moving || (wanders && at.walking);
    P.speed = moving ? (Math.abs(du) > 8 ? CK_GO : CK_WALK) : CRACK.walk;   // (his walk clip at the pace he really goes: no sliding feet)
    P.sit = sit && !moving; P.sface = C.sface;
    P.hold = !moving && hold; P.bit = moving ? '' : bit; P.bitAt = bitAt; P.slot = n;
    P.fu = moving ? NaN : fu; P.fv = fv; P.plan = plan.do; P.me = plan.do === 'you' && C.me;
  }

  // ---- the follow camera's blocks: the cars of the trains near you (refreshed each step, no allocation) and the roofs
  const CAM_R = 70, camBox = new Float32Array(2 * 6 * 8), _cb = { x: 0, y: 0, z: 0, yaw: 0, hw: 0, hl: 0, h: 0 }, _cp = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  let camN = 0;
  function camPrep() {
    camN = 0;
    const cars = net.ngr.cars;
    for (const tr of svc.trips) {
      if (!tr.drawn || camN >= camBox.length / 8) continue;
      pathAt(tr.T, tr.s - 73, _cp); if (Math.hypot(_cp.x - player.x, _cp.z - player.z) > CAM_R + 75) continue;
      let s = tr.s;
      for (let k = 0; k < cars.length && camN < camBox.length / 8; k++) {
        carBox(tr.T, s, cars[k], net.ngr, _cb); s -= cars[k].len;
        pathAt(tr.T, s + cars[k].len / 2, _cp); if (_cp.hidden) continue;
        if (Math.hypot(_cb.x - player.x, _cb.z - player.z) > CAM_R) continue;
        const o = camN++ * 8; camBox[o] = _cb.x; camBox[o + 1] = _cb.z; camBox[o + 2] = Math.sin(_cb.yaw); camBox[o + 3] = Math.cos(_cb.yaw);
        camBox[o + 4] = _cb.hl + 0.25; camBox[o + 5] = _cb.hw + 0.25; camBox[o + 6] = _cb.y - 0.3; camBox[o + 7] = _cb.y + _cb.h + 0.35;
      }
    }
  }
  function camBlocked(x, y, z) {
    for (let i = 0; i < camN; i++) {
      const o = i * 8; if (y < camBox[o + 6] || y > camBox[o + 7]) continue;
      const dx = x - camBox[o], dz = z - camBox[o + 1], fx = camBox[o + 2], fz = camBox[o + 3];
      if (Math.abs(dx * fx + dz * fz) <= camBox[o + 4] && Math.abs(dx * fz - dz * fx) <= camBox[o + 5]) return true;
    }
    return !!stations?.roofAt?.(x, y, z) || !!tunnel?.blocked(x, y, z);
  }

  // ---- the map: the lines (in view solid, in tunnels dashed) and the stations (made once the network is in)
  let mapData = null;
  function makeMapData() {
    const lines = [], tunnels = [], yard = [];
    const cut = (T, every, outVis, outHid) => {
      let cur = null, curHid = false;
      const flush = () => { if (cur && cur.length >= 4) (curHid ? outHid : outVis)?.push(Float32Array.from(cur)); cur = null; };
      for (let i = 0; i < T.n; i += every) {
        const h = !!T.hid[i];
        if (!cur || h !== curHid) { const keep = cur && cur.length ? [cur[cur.length - 2], cur[cur.length - 1]] : null; flush(); cur = keep || []; curHid = h; }
        cur.push(T.x[i], T.z[i]);
      }
      flush();
    };
    for (const T of net.tracks) cut(T, 4, lines, tunnels);
    for (const T of net.extras) cut(T, 1, yard, null);
    const STN = { roma_street: 'Roma Street', central: 'Central', south_brisbane: 'South Brisbane', south_bank: 'South Bank' };
    const stations = net.stations.filter(s => STN[s.key]).map(s => ({ key: s.key, name: STN[s.key], x: s.x, z: s.z, under: s.kind === 'underground' }));
    const bbox = a => { let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (let i = 0; i < a.length; i += 2) { x0 = Math.min(x0, a[i]); x1 = Math.max(x1, a[i]); z0 = Math.min(z0, a[i + 1]); z1 = Math.max(z1, a[i + 1]); } return [x0, z0, x1, z1]; };
    return { lines: lines.map(p => ({ p, b: bbox(p) })), tunnels: tunnels.map(p => ({ p, b: bbox(p) })), yard: yard.map(p => ({ p, b: bbox(p) })), stations };
  }
  function strokeAll(g, list, ox, oz, k, cx, cz, r) {
    g.beginPath();
    for (const L of list) {
      if (L.b[0] > cx + r || L.b[2] < cx - r || L.b[1] > cz + r || L.b[3] < cz - r) continue;
      const p = L.p; g.moveTo((p[0] - ox) * k, (p[1] - oz) * k);
      for (let i = 2; i < p.length; i += 2) g.lineTo((p[i] - ox) * k, (p[i + 1] - oz) * k);
    }
    g.stroke();
  }
  function drawMap(g, ox, oz, k, cx, cz, r, big = false) {
    if (phase !== 'ready') return;
    const M = mapData || (mapData = makeMapData());
    const u = big ? 1 : 1 / k;                                  // (the minimap is scaled already: its widths in metres)
    g.save();
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.setLineDash([]);
    g.strokeStyle = 'rgba(92,94,100,0.55)'; g.lineWidth = (big ? 1.4 : 1.6) * u; strokeAll(g, M.yard, ox, oz, k, cx, cz, r);
    g.strokeStyle = '#4c4f57'; g.lineWidth = (big ? 3.4 : 3.2) * u; strokeAll(g, M.lines, ox, oz, k, cx, cz, r);
    g.strokeStyle = '#f2efe6'; g.lineWidth = (big ? 1.2 : 1.1) * u; g.setLineDash([5 * u, 5 * u]); strokeAll(g, M.lines, ox, oz, k, cx, cz, r);
    g.strokeStyle = 'rgba(76,79,87,0.7)'; g.lineWidth = (big ? 1.6 : 1.5) * u; g.setLineDash([3 * u, 4 * u]); strokeAll(g, M.tunnels, ox, oz, k, cx, cz, r);
    g.setLineDash([]);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold ${big ? 12 : 9}px Arial`;
    for (const S of M.stations) {
      if (Math.abs(S.x - cx) > r + 30 || Math.abs(S.z - cz) > r + 30) continue;
      const x = (S.x - ox) * k, z = (S.z - oz) * k, rr = (big ? 6 : 4.2) * u;
      g.fillStyle = '#ffffff'; g.strokeStyle = '#a3172e'; g.lineWidth = (big ? 2.4 : 1.8) * u;
      g.beginPath(); g.arc(x, z, rr, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#a3172e'; g.beginPath(); g.arc(x, z, rr * 0.42, 0, 7); g.fill();
      if (S.key === 'central' && big) continue;                 // (the big map names Central Station already)
      g.save(); g.translate(x, z - rr - (big ? 9 : 7) * u); if (!big) g.scale(u, u);
      g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.strokeText(S.name, 0, 0); g.fillStyle = '#5a1020'; g.fillText(S.name, 0, 0);
      g.restore();
    }
    g.restore();
  }

  // ---- each simulation step
  function update(dt) {
    if (phase === 'idle') { if (!room || room.ready()) load(); return; }
    if (phase !== 'ready') return;
    stepDt = dt;
    ext.hour = hour(); ext.day = ctx.gameDay?.(); ext.dow = ctx.dow?.(); ext.keep = keepAboard;
    if (room) {                        // (online: as far as the room's clock has gone - a stalled tab catches up in one step, the trains being a function of time)
      const t = room.time();
      if (t === t) { const d = t - svc.now; if (d < -30 || d > RAIL.jump) svc.resync(t); else if (d > 0) dt = d; else dt = 0; } else dt = 0;
    }
    const events = svc.step(dt, ext);
    for (let i = 0; i < events.length; i++) if (events[i].kind === 'retire') sims.delete(events[i].trip.id);
    ride.update(dt, events);
    stepInterior(dt);
    { const a = ride.aboard(); tunnel?.update(a, a ? camS(a) : 0, a ? [...(fleet?.roots() || []), insideView?.group || null, ...(peopleD?.roots?.() || [])] : []); }   // (and the riders' rigs: 2026-11-08 the car emptied as the view went underground)
    const cx = ctx.camera?.position?.x ?? player.x, cz = ctx.camera?.position?.z ?? player.z;
    fleet.update(dt, events, cx, cz);
    stations.update(dt, events, player.x, player.z);
    flow.onEvents(events);
    stepPeople(dt);
    corridor.update(player.x, player.z);
    hazard.update(dt, events);
    audio.update(dt, events);
    crackStep(dt);
    camPrep();
    if (pendingTry || tryState) stepTry(dt);
  }
  // ---- the train's crackhead (src/rail/crackhead.js): his slot's line, said once its moment comes, where he is - the same line at the same
  //      moment on every screen; what he says to you standing over him is this screen's own; a blow (yours or relayed) a flinch and a moan
  const CK = { trip: -1, said: -1, nearT: 0, farT: 0, cool: 0, last: null, talkTo: 0, esc: -1, escAt: 0, off: 0, paid: false, on: false, run: -1, doneRun: -1, focusUntil: 0, bumpCool: 0, queue: [], ctx: { doors: false, pa: false, nearStop: false, tunnel: false } };
  const _pq = {}, _cq = {}, _pp = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  function crackCtx(tr, t) {
    const c = CK.ctx; svc.posAt(tr, t, _pq);
    c.doors = _pq.dwelling >= 0;
    const arr = _pq.k < tr.nStops ? tr.arr[_pq.k] + (tr.D || 0) : Infinity, to = arr - t;
    c.pa = !c.doors && to <= RAIL_AUDIO.nowLead && to > RAIL_AUDIO.nowLead - 8;
    c.nearStop = !c.doors && to < 18;
    const LT = net.ngr.cars.reduce((a, q) => a + q.len, 0);
    crackAt(tr, t, LT, _cq); pathAt(tr.T, _pq.s - _cq.u, _pp); c.tunnel = !!_pp.hidden;
    return c;
  }
  // (his voice follows him - the train moves at up to 25 m/s: a voice pinned where the line began was left behind on the track, most of
  //  his lines heard faint or not at all - the owner, 2026-11-09: "the crackhead did not say most of the audio")
  const _fq = { x: 0, y: 0, z: 0 };
  const crackFollow = () => { const tr = showTrip, i = tr && CRACK_NOW.get(crackId(tr)); if (i) { _fq.x = i.x; _fq.y = i.y + 1.55; _fq.z = i.z; } return _fq; };
  const _say = { x: 0, z: 0, range: 35, ref: 9, speaker: null, follow: crackFollow };   // (ref 9: full voice out to 9 m - a shouter, the length of half a car)   // (35 m: he shouts - heard the length of the car over the train)
  const crackSays = (id, info, now) => { _say.x = info.x; _say.z = info.z; _say.range = 35; _fq.x = info.x; _fq.y = info.y + 1.55; _fq.z = info.z; _say.speaker = showTrip ? peopleD?.rigOf?.(crackId(showTrip)) || null : null; const r = lines?.say(id, _say);   // (his mouth moves as he talks: src/agentlink.js animateTalkers)
    if (r) CK.talkTo = now + Math.min(7.5, 1.2 + (r.text || '').length * 0.065); return r; };
  // (his body with what he says to you: a gesture on this screen's copy of him - src/rail/peopledraw.js crackLife)
  const crackBit = (tr, bit, now) => { const id = crackId(tr); let q = CRACK_LOCAL.get(id); if (!q) { if (CRACK_LOCAL.size > 8) CRACK_LOCAL.clear(); CRACK_LOCAL.set(id, q = { bit: '', at: 0 }); } q.bit = bit; q.at = now; };
  const crackDist = info => { const px = ctx.camera?.position?.x ?? player.x, pz = ctx.camera?.position?.z ?? player.z; return Math.abs((ctx.camera?.position?.y ?? player.y) - info.y) > 2.5 ? 99 : Math.hypot(px - info.x, pz - info.z); };
  function crackStep(dt) {
    CK.cool -= dt;
    const tr = showTrip; if (!tr || !tr.live || !lines) return;
    const info = CRACK_NOW.get(crackId(tr)); if (!info) return;           // (his car isn't drawn: he isn't heard either)
    const now = svc.now;
    if (CK.trip !== tr.id) { CK.trip = tr.id; CK.said = -1; CK.nearT = 0; CK.farT = 0; CK.esc = -1; CK.escAt = 0; CK.off = 0; CK.on = false; CK.run = -1; CK.doneRun = -1; CK.focusUntil = 0; CK.queue.length = 0; }
    // (a story: its lines one after another, a breath between)
    if (CK.queue.length && now > CK.talkTo + 0.5) crackSays(CK.queue.shift(), info, now);
    const n = Math.floor((now - tr.t0) / CRACK.slot);
    if (CK.said !== n) {
      const L = crackLine(tr, n, t => crackCtx(tr, t));
      if (!L || now >= L.at + 2.5) CK.said = n;
      else if (now >= L.at) {
        CK.said = n;
        // (mid-story, or busy with you: the slot's line goes by - the story still comes on every screen, from its own slot)
        if (!CK.queue.length && (CK.esc < 0 || L.story) && now > CK.talkTo - 0.3) { if (crackSays(L.id, info, now) && L.story) { CK.queue.length = 0; CK.queue.push(...L.story.slice(1)); CK.esc = -1; } }
      }
    }
    // ---- his go at you (the owner: "ask me for a ciggy or ... money ... and then when I reject he escalate slowly"): aboard his train
    //      and stood near him, a polite ask; still there and nothing given, every few seconds a step up - wheedling, a sob story,
    //      annoyed, rude, the full swearing - then off he goes muttering, and later on he's back, friendly, as if nothing happened.
    //      Give him $2 (G) and he's over the moon; next time round he asks for more. Words and gestures only: he never touches you
    //      (2026-11-09: it's his plan that brings him to you - crackPlan's 'you' run, three slots, you the one picked; he opens with a
    //       question or the ask, steps up fast enough to get to the swearing before the run's out, and storms off with a mutter at its end)
    const d = crackDist(info), mine = ride?.aboard?.() === tr, P = CRACK_PLACE;
    // (a shoulder-check - the owner, 2026-11-09: "maybe i should shoulder check him and he will come after me and say something": walking
    //  into him, he stumbles back, swears at you, and he's on you for a while - the build-up from annoyed, then off muttering as ever)
    if (mine && d < 0.8 && (ride.P.speed || 0) > 0.5 && now > CK.bumpCool && !P.sit) {   // (0.8 m: two bodies touching - he steps half aside as you come, src/rail/riders.js round)
      CK.bumpCool = now + 4; lines?.clear?.(); CK.queue.length = 0; CK.talkTo = 0;
      const id = crackReact('bump', Math.floor(now * 7), CK.last); if (id) { CK.last = id; crackSays(id, info, now); }
      crackBit(tr, 'step_back', now); CK.focusUntil = now + 25; CK.on = true; CK.run = -2; CK.esc = 2; CK.escAt = CK.talkTo + 0.8; CK.nearT = 2;
    }
    const focus = now < CK.focusUntil;
    const atMe = mine && P.trip === tr.id && P.plan === 'you' && P.me && (focus || CK.doneRun !== crackPlan(tr, n, _plan3).start);
    if (atMe && d < 2.8) CK.nearT += dt; else if (d > 3.5) CK.nearT = 0;
    if (d > 12 || !mine) CK.farT += dt; else CK.farT = 0;
    if (CK.queue.length || now < CK.talkTo) return;
    if (!CK.on) {
      if (atMe && CK.nearT > 0.8 && now > CK.off && CK.cool <= 0) {
        const run = crackPlan(tr, n, _plan3).start, quiz = !CK.paid && h01(tr.id * 31 + 23, run) < 0.5;
        const id = crackReact(CK.paid ? 'more' : quiz ? 'quiz' : 'esc0', Math.floor(now * 7), CK.last);
        if (id && crackSays(id, info, now)) {
          CK.last = id; CK.on = true; CK.run = run; CK.esc = CK.paid ? 1 : quiz ? -1 : 0; CK.paid = false;
          crackBit(tr, quiz ? 'beckon' : CRACK_ESC_BIT[0], now); CK.escAt = CK.talkTo + 1.2 + Math.random();
        }
      }
      return;
    }
    const runEnd = CK.run === -2 ? CK.focusUntil : tr.t0 + (CK.run + 3) * CRACK.slot;
    if (!atMe || CK.farT > 8 || now > runEnd) {                      // (his run's over, or you've gone: off he goes, muttering)
      CK.on = false; CK.doneRun = CK.run; CK.off = now + 15; CK.focusUntil = 0;
      if (d < 12) { const id = crackReact('esc6', Math.floor(now * 7), CK.last); if (id && crackSays(id, info, now)) { CK.last = id; crackBit(tr, CRACK_ESC_BIT[CRACK_ESC.length - 1], now); } }
      return;
    }
    if (now < CK.escAt || d > 9) return;
    // (the steps left to the swearing and the time left: a bigger step when he has to hurry)
    const top = CRACK_ESC.length - 2, left = runEnd - now - 7;
    let step = CK.esc + 1; if (step < top && left < (top - CK.esc) * 6.5) step = Math.min(top, CK.esc + 2);
    if (step > top) { CK.on = false; CK.doneRun = CK.run; CK.off = now + 15; CK.focusUntil = 0; step = CRACK_ESC.length - 1; }   // (the swearing done: he storms off)
    const id = crackReact(CRACK_ESC[step], Math.floor(now * 7), CK.last);
    if (!id || !crackSays(id, info, now)) return;
    CK.last = id; crackBit(tr, CRACK_ESC_BIT[step], now);
    CK.esc = step; CK.escAt = CK.talkTo + 1.2 + Math.random() * 1.2;
  }
  /** G by him (src/main.js giveMoney): is the train's crackhead the one to give to? */
  function crackNear() { const tr = showTrip, info = tr && CRACK_NOW.get(crackId(tr)); return !!(info && ride?.aboard?.() === tr && crackDist(info) < 4); }
  /** you gave him $2: over the moon; he'll be back for more */
  function crackPaid() {
    const tr = showTrip, info = tr && CRACK_NOW.get(crackId(tr)); if (!info) return false;
    const now = svc.now, id = crackReact('paid', Math.floor(now * 7), CK.last);
    lines?.clear?.(); CK.queue.length = 0; CK.talkTo = 0;
    if (id) { CK.last = id; crackSays(id, info, now); }
    crackBit(tr, Math.random() < 0.5 ? 'clap' : 'laugh', now);
    CK.esc = -1; CK.paid = true; CK.off = now + 35 + Math.random() * 20; if (CK.on) CK.doneRun = CK.run; CK.on = false;
    return true;
  }
  /** he's been hit (by you, or by someone on another screen: RAIL hit): the flinch is the people draw's, the moan this */
  function crackHit(tr, t) {
    const info = tr && CRACK_NOW.get(crackId(tr)); if (!info) return;
    const id = crackReact('hit', Math.floor(t * 10), CK.last);
    if (id) { lines?.clear?.(); CK.queue.length = 0; CK.talkTo = 0; CK.last = id; CK.cool = 6; CK.esc = -1; if (CK.on) CK.doneRun = CK.run; CK.on = false; CK.off = svc.now + 20; crackSays(id, info, svc.now); }
  }
  const _ps = { x: 0, y: 0, z: 0, yaw: 0, nx: 0, nz: 0 };
  function pressSound(tr, k, d) { const st = tr.P.stops[tr.atStop]; if (!st || !audio) return; doorPoint(tr.T, tr.s, net.ngr.cars, k, d, tr.doorSide || st.side, net.ngr, _ps); audio.doorPressed(_ps.x, _ps.z); }
  const blocked = () => !!ctx.blocked?.();
  function interact() {
    if (!ride) return false;
    if (blocked() && !ride.busy) return false;
    return ride.interact();
  }
  function prompt() {
    if (!ride || (blocked() && !ride.busy)) return null;
    return ride.prompt() || (!ride.busy && climbSide(player.x, player.z, player.y) ? (ctx.touch ? 'Jump at the edge to climb back up to the platform' : 'Space at the edge: climb back up to the platform') : null);
  }
  // ---- down on the tracks (2026-11-08): main.js startVault lets a jump against a platform's edge climb it from here
  const _ot = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  /** standing on a track in view (its danger strip, at the rail's height: not a viaduct over you) */
  function onTrack(x, z, y) {
    if (phase !== 'ready') return false;
    if (nearestTrack(net, x, z, DANGER + 1.0, _ot, { visible: true }) && !_ot.hidden && Math.abs(y - _ot.y) < 1.0) return true;
    // (in a modelled station's pit, every track: Central's P2 and P4 are links the model draws, hidden to the corridor)
    return inPit(x, z) && !!nearestTrack(net, x, z, DANGER + 1.0, _ot, null) && Math.abs(y - _ot.y) < 1.0;
  }
  /** on a track beside a platform's edge -> +1 / -1 (the side), 0 */
  function climbSide(x, z, y) {
    if (!onTrack(x, z, y)) return 0;
    const d = _ot.d, P = pathAt(_ot.T, _ot.s, _cp), lx = Math.cos(P.yaw), lz = -Math.sin(P.yaw);
    for (const sg of d >= 0 ? [1, -1] : [-1, 1]) for (const dd of [0.5, 1.0, 1.5, 2.0, 2.5]) {      // (from where you stand, across the track: a platform within a few steps)
      const ex = x + lx * sg * dd, ez = z + lz * sg * dd, lv = STATION_LEVELS.at(ex, ez, y + 1.4), fl = ctx.W?.floorY ? ctx.W.floorY(ex, ez) : NaN;
      if ((lv === lv && lv - y > 0.8) || (fl === fl && fl - y > 0.8 && fl - y < 1.6)) return sg;
    }
    return 0;
  }
  function hud() {
    const h = ride?.hud(); if (!h) return null;
    const tr = ride.aboard();
    return { ...h, kmh: tr ? Math.round(tr.v * 3.6) : 0 };
  }
  function reset() {
    tryState = null; pendingTry = null;
    if (!ride || !ride.busy) { ctx.fade?.(0); return; }
    rideScope.close();                       // (the ride's dispose: off the train, the fade gone)
    ctx.fade?.(0);
    makeRide();
  }

  // ---- the try links (?try=train, ?try=ride): Roma St Platform 4 with a train coming in; aboard it to South Brisbane
  // (online - 2026-11-09: the room's clock can't be fast-forwarded and the room has your body: it puts you on the platform itself
  //  (RAIL_OP.tryAt: only the try site's room, server/rail.mjs), and you wait there for the next train in real time)
  function tryAt(kind) {
    if (room && kind === 'train') return false;
    pendingTry = kind === 'ride' || kind === 'crackhead' ? 'ride' : 'train'; tryCrack = kind === 'crackhead'; return true;
  }   // (crackhead: aboard his car - src/rail/crackhead.js)   // (online: the fast-forward would take this screen off everybody's clock)
  // ---- online: another player's ride, in this screen's copy of their train -> false: no such train here, or it's in a tunnel (but the
  //      one you ride, underground: src/multiplayer/online.js puts their body on the bore's layer while they're seated on a train)
  const _sw = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, k: 0 }, _sp = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  function seatPose(veh, seat, out) {
    if (phase !== 'ready' || !ride) return false;
    const key = railKey(veh); let tr = null;
    for (const q of svc.trips) if (q.id === key && q.started) { tr = q; break; }
    if (!tr) return false;
    const u = seatU(seat), sits = seatSits(seat);
    // (in a tunnel: not drawn - but in the train you're riding, underground (the bore drawn round it) or in a car you're inside (drawn
    //  whole: src/rail/fleet.js), there they are: 2026-11-09, two riders in one train lost each other for the whole Central - Roma St
    //  tunnel, their bodies left standing where it went under)
    pathAt(tr.T, tr.s - u, _sp);
    if (_sp.hidden) {
      if (ride.aboard()?.id !== tr.id) return false;
      const C = net.ngr.cars; let k = 0, f = 0; while (k < C.length - 1 && f + C[k].len < u) f += C[k++].len;
      if (!tunnel?.active && !fleet?.isInside(tr.id, k)) return false;
    }
    ride._test.trainPoint(tr, Math.max(3.3, u), sits ? (veh + seat) & 1 ? 0.52 : -0.52 : 0, _sw);
    out.x = _sw.x; out.y = _sw.y; out.z = _sw.z; out.heading = _sw.yaw;
    return true;
  }
  /** the next run of the outbound cross-river track due at Roma St after t (s of the service clock) -> { tr, k, at } */
  function nextAt(T, st, after) {
    let best = null;
    for (const tr of svc.trips) {
      if (tr.T.family !== T.family) continue;
      let k = -1; for (let j = 0; j < tr.nStops; j++) if (tr.P.stops[j].station === st.station && tr.P.stops[j].platform === st.platform) { k = j; break; }
      if (k < 0) continue;
      if (tr.started && (tr.k > k || (tr.atStop < 0 && tr.k === k && tr.s > st.s + 1))) continue;
      const at = tr.arr[k] + tr.D;
      if (at > after && (!best || at < best.at)) best = { tr, k, at };
    }
    return best;
  }
  function fastForward(secs) {
    let t = 0;
    while (t < secs - 1e-6) { const d = Math.min(RAIL.tryStep, secs - t); svc.step(d); t += d; }
    ctx.advanceClock?.(t);                   // (the game clock with it: the service follows the game's hour)
  }
  function stepTry(dt) {
    if (pendingTry && !tryState) {
      const T = net.track('xr-s');
      const st = T ? stopOf(T, 'roma_street') : null;
      if (!st) { pendingTry = null; return; }
      // a spot on the platform beside car 3's first door, where the train will stand
      const D = {}; doorPoint(T, st.s, net.ngr.cars, 2, 0, st.side, net.ngr, D);
      const x = D.x + D.nx * 2.2, z = D.z + D.nz * 2.2, heading = Math.atan2(-D.nx, -D.nz);
      tryState = { kind: pendingTry, T, st, x, y: st.y, z, heading, t: 0, phase: 'floor' };
      pendingTry = null;
      if (ride?.busy) reset();
      ctx.place?.(x, st.y, z, heading);
      if (room) { room.send(RAIL_OP.tryAt, 0, 0, x, st.y, z); room.warped?.(x, st.y, z); }   // (the room moves your body there too, on the try site)
    }
    const S = tryState; if (!S) return;
    S.t += dt;
    if (S.phase === 'floor') {
      const g = ctx.W?.groundY ? ctx.W.groundY(S.x, S.z) : S.y;
      if (Math.abs(g - S.y) > 0.08) {      // (the station's floors aren't up yet: held where you'll stand)
        if (S.t > RAIL.floorWait) { tryState = null; ctx.toast?.('The station did not load in time', 2.5); return; }
        player.x = S.x; player.z = S.z; player.y = S.y; player.vx = player.vz = player.vy = 0; player.grounded = true;
        return;
      }
      player.x = S.x; player.z = S.z; player.y = g;
      // a train in: fast-forward the timetable (and the game clock with it) until one is due - online, the next one in real time
      let n = nextAt(S.T, S.st, svc.now + (S.kind === 'ride' ? -2 : RAIL.tryLead - 2));
      if (room) {
        if (!n) { tryState = null; ctx.toast?.('No trains running now', 2.5); return; }
        if (S.t < 1.5) ctx.toast?.(`Roma Street, Platform 4: the next train is in ${Math.max(0, Math.round(n.at - svc.now))} s - you'll get on it`, 5);
        S.trip = n.tr; S.id = n.tr.id; S.k = n.k; S.phase = 'doors'; S.t = 0; S.wait = Math.max(0, n.at - svc.now);
        return;
      }
      for (let g2 = 0; !n && g2 < RAIL.tryMax / 60; g2++) { fastForward(60); n = nextAt(S.T, S.st, svc.now + (S.kind === 'ride' ? -2 : RAIL.tryLead - 2)); }
      if (!n) { tryState = null; ctx.toast?.('No trains running now', 2.5); return; }
      const lead = S.kind === 'ride' ? -(TT.doorsOpenAfter + TT.doorsMove + 1) : RAIL.tryLead;
      if (n.at - svc.now > lead) fastForward(n.at - svc.now - lead);
      S.trip = n.tr; S.id = n.tr.id; S.k = n.k;
      if (S.kind === 'train') {
        const to = n.tr.to, via = n.tr.P.stops[n.k + 1] ? STATION_NAMES[n.tr.P.stops[n.k + 1].station] || '' : '';
        ctx.toast?.(`Roma Street, Platform 4: the train to ${to}${via ? ' via ' + via : ''} is in`, 4);
        tryState = null;
        return;
      }
      S.phase = 'doors';
      return;
    }
    if (S.phase === 'doors') {                // ?try=ride: aboard as soon as its doors are open
      const tr = S.trip;
      if (!tr.live || tr.id !== S.id || S.t > 120 + (S.wait || 0)) { tryState = null; return; }
      if (tr.atStop === S.k && tr.doors > 0.95) {
        // (car 3's first door, where you stand: the crackhead is in whichever car you board - crackPlace)
        const bk = 2, bd = 0;
        ride.debugBoard(tr, bk, bd);
        if (ride.interact()) { S.phase = 'boarding'; S.t = 0; } else { tryState = null; }
      }
      return;
    }
    if (S.phase === 'boarding') {
      if (ride.aboard() || S.t > 10) { tryState = null; if (ride.aboard()) ctx.toast?.(ctx.touch ? 'Aboard to South Brisbane - Skip for the next stop, the eye for the view' : 'Aboard to South Brisbane - hold E to skip, C for the chase view', 4); }
    }
  }

  // ---- the end
  let disposed = false;
  function dispose() {
    if (disposed) return; disposed = true;
    phase = 'disposed'; tryState = null; pendingTry = null;
    for (const err of scope.close()) console.warn('[rail] dispose', err);
    ctx.fade?.(0);
    sims.clear();
    net = svc = lines = fleet = corridor = stations = ride = hazard = audio = insideView = riders = tunnel = flow = peopleD = peopleS = Q = null;
    camN = 0; mapData = null;
  }

  return {
    update, interact, prompt, hud, reset, tryAt, dispose, drawMap, crackNear, crackPaid, seatPose, onTrack, climbSide, room: !!room, rocketHit: (ax, ay, az, bx, by, bz) => (hazard ? hazard.rocketHit(ax, ay, az, bx, by, bz) : -1),
    camBlocked: (x, y, z) => (phase === 'ready' ? camBlocked(x, y, z) : false),
    toggleView: () => (ride?.busy && ride.aboard() ? ride.toggleView() : null),
    playerUpdate: (dt, fwd, str) => (ride ? ride.playerUpdate(dt, fwd, str) : false),
    camera: dt => (ride ? ride.camera(dt) : false),
    get camInfo() { return ride ? ride.camInfo : null; },
    aboard: () => (ride ? ride.aboard() : null),
    /** is the view underground right now (src/rail/tunnel.js)? - src/main.js turns the sun to nothing while it is */
    get underground() { return !!tunnel?.active; },
    get busy() { return !!ride?.busy; },
    get view() { return ride?.P?.view || 'fp'; },
    warm(on) { fleet?.warm(on); if (on && ctx.renderer) warmTrain(ctx.renderer, ctx.scene, ctx.camera); },
    get phase() { return phase; },
    get ready() { return phase === 'ready'; },
    get stats() {
      return { phase, loadMs, error, ...(svc ? svc.stats() : {}), fleet: fleet?.stats || null, corridor: corridor?.stats || null, stations: stations?.stats || null,
        ride: ride?.stats || null, tunnel: tunnel?.stats || null, hazard: hazard?.stats || null, audio: audio?.stats || null, interior: !!insideView?.visible, inside: insideView?.stats || null, trying: tryState?.phase || pendingTry || null };
    },
    // (debug / tests: __game.rail)
    get net() { return net; }, get svc() { return svc; }, get fleet() { return fleet; }, get corridor() { return corridor; }, get stations() { return stations; },
    get ride() { return ride; }, get hazard() { return hazard; }, get audio() { return audio; }, get lines() { return lines; }, get interior() { return insideView?.group || null; }, get riders() { return riders; }, get flow() { return flow; }, get people() { return peopleD; }, get peopleBodies() { return _pbodies; }, get passengers() { return Q; },
    debugState: () => ({ phase, ride: ride?.state() || null, trips: svc ? svc.trips.filter(t => t.drawn).map(t => ({ id: t.id, T: t.T.id, to: t.to, s: +t.s.toFixed(1), v: +t.v.toFixed(1), atStop: t.atStop, doors: +t.doors.toFixed(2), state: t.state })) : [],
      near: player && net ? Math.round(Math.min(...net.stations.map(s => hyp(s.x - player.x, s.z - player.z)))) : null }),
    scope,
  };
}
