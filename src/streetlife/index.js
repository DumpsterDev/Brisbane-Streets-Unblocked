// Street life (Phase 3): the people on wheels and the buskers that make the CBD feel lived in.
//   src/streetlife/ridenet.js   where a rider can ride (footways, cycleways, kerb lanes) and how a rider moves
//   src/streetlife/vehicles.js  the AI Limes (the real asset) and the kids' e-bikes, drawn instanced
//   src/streetlife/riders.js    Lime riders and kid gangs on e-bikes: spawning out of sight, riding, weaving, bells,
//                               wheelies, hops on and off the footpath, falls and get-ups, the people budget
//   src/streetlife/takeover.js  every few minutes a mob of kids takes over an intersection; traffic stops, horns,
//                               words; they scatter when the police come or you get stuck in
//   src/streetlife/crash.js     bowling people over (you or an AI rider): nudge / down / flat by speed, the rider's
//                               wobble or fall, the victim's words, a bystander's hand, a Triple Zero call
//   src/streetlife/buskers.js   buskers at the Mall, King George Square, Reddacliff Place, South Bank, Central, Roma St
//                               and the Cultural Centre, with generated music (src/streetlife/music.js), patter, coins
// main.js: createStreetLife(ctx) once the crowd, traffic and voices are up; update(dt, time, obstacles) each simulation
// step before the traffic (riders on the road go in `obstacles`); present(fdt, vlights) each displayed frame (posing,
// instancing, lamps); playerHitPed(p, o) from the player's own knock-down check; tip() / prompt() for the busker tip
// (E / G); punch(x, z, fx, fz) from punchOthers. ?streetlife=0 turns all of it off (A/B tests).
// ctx: { scene, camera, player, W, RN, world, sfx, subtitle, toast, hurtPlayer, locals, limeRide, shake(v), hour(),
//        time(), held(p), spawn, busy(), getters peds / traffic / crime / swat } (getters stay live: never spread ctx)
import { createRideNet, startPath } from './ridenet.js';
import { createFleets } from './vehicles.js';
import { createRiders, BUDGET, vehicleScale } from './riders.js';
import { createTakeover, TAKEOVER } from './takeover.js';
import { createBuskers } from './buskers.js';
import { createCrash, TIERS } from './crash.js';

// (the perf tools add their own '?perfrun=...' after whatever query they were given: '?streetlife=0?perfrun=1' counts)
export const STREETLIFE_ON = !(typeof location !== 'undefined' && /[?&]streetlife=0(?=$|[&?#])/.test(location.search || ''));
export { BUDGET, TAKEOVER, TIERS };

export function createStreetLife(ctx) {
  const timers = [];
  let clock = 0;
  // one live view of the game for every part (getters, so peds / traffic / crime are always the current ones)
  const env = {
    get scene() { return ctx.scene; }, get camera() { return ctx.camera; }, get player() { return ctx.player; }, get W() { return ctx.W; }, get RN() { return ctx.RN; },
    get sfx() { return ctx.sfx; }, get peds() { return ctx.peds; }, get traffic() { return ctx.trafficHidden?.() ? null : ctx.traffic; }, get crime() { return ctx.crime; }, get swat() { return ctx.swat; },
    get wrecks() { return ctx.wrecks || null; },     // (the sliding wrecks: src/vehicle-physics.js via busjack.crash)
    get locals() { return ctx.locals; }, get limeRide() { return ctx.limeRide; }, get col() { return ctx.world?.col || null; }, get spawn() { return ctx.spawn; },
    get population() { return ctx.population || null; },   // (the shared rig budget: src/population.js)
    get docks() { return ctx.world?.spawns?.scooters || []; },
    get prewarm() { return ctx.riderPrewarm; },         // (riders.js: bodies of each kind made up front; iPhones fewer, for memory)
    get simLod() { return !!ctx.simLod; },              // (phones: riders far off stepped in batches, riders.js RIDER_SIMLOD)
    get crowd() { return !!ctx.crowd; },                // (phones: riders' bodies start in the GPU crowd, src/crowd - a rig only near)
    rng: ctx.rng || Math.random,
    wild: () => (ctx.wild ? ctx.wild() : null),        // (online: src/multiplayer/wild.js - the room's shared takeovers; null solo)
    alpha: ctx.alpha ? () => ctx.alpha() : null,       // (online: how far this frame is between the room's last two ticks - riders.js draws them there)
    owns: ctx.owns ? (x, z) => ctx.owns(x, z) : null,  // (online: this screen runs the riders of the areas it owns - the room's OWNERS; the others' come relayed)
    subtitle: (...a) => ctx.subtitle?.(...a), toast: (...a) => ctx.toast?.(...a), hurtPlayer: (...a) => ctx.hurtPlayer?.(...a), shake: v => ctx.shake?.(v),
    hour: () => (ctx.hour ? ctx.hour() : 12.5), time: () => (ctx.time ? ctx.time() : clock), held: p => !!ctx.held?.(p), busy: () => !!ctx.busy?.(),
    walkable: (x, z) => ctx.W.walkable(x, z) && !(ctx.W.isWater && ctx.W.isWater(x, z)),
    after: (s, fn) => { timers.push([clock + s, fn]); },
    crash: null, extraBodies: null, suppressKids: null, reserve: null,
  };
  const peds = ctx.peds;
  const R = createRideNet({ W: ctx.W, RN: ctx.RN, net: peds.net, indoor: peds.indoor, col: ctx.world?.col || null });
  const fleets = createFleets(ctx.scene);
  const crash = createCrash(env);
  env.crash = crash;
  const riders = createRiders(env, R, fleets);
  const takeover = createTakeover(env, R, riders);
  const buskers = createBuskers(env, R);
  const bodies = buskers.bodies();
  env.extraBodies = () => bodies;
  env.suppressKids = () => takeover.active();
  env.reserve = () => takeover.reserve();
  const perf = { update: 0, present: 0, n: 0 };

  function update(dt, time, obstacles) {
    clock += dt;
    const t0 = performance.now();
    for (let i = timers.length - 1; i >= 0; i--) if (timers[i][0] <= clock) { const fn = timers[i][1]; timers.splice(i, 1); try { fn(); } catch (err) { console.warn('streetlife timer', err); } }
    riders.update(dt, obstacles);
    takeover.update(dt, obstacles);
    buskers.update(dt);
    crash.update(dt);
    perf.update += performance.now() - t0; perf.n++;
  }
  function present(fdt, vlights) {
    const t0 = performance.now();
    riders.draw(fdt);
    if (vlights) {
      const night = ctx.night ? ctx.night() : 0;
      for (const a of riders.agents) if (a.vis && a.state === 'ride' && (a.kind === 'scooter' || night > 0.3)) vlights.bike(a.x, ctx.W.groundY(a.x, a.z), a.z, a.heading, a.kind === 'scooter' ? 'scooter' : 'bike', vehicleScale(a));   // (f0006: on the Lime's own lens)
    }
    perf.present += performance.now() - t0;
  }
  // ---------------------------------------------------------------- debug (window.__game.streetLife)
  const ahead = (d = 18) => ({ x: ctx.player.x + (ctx.player.viewX ?? 0) * d, z: ctx.player.z + (ctx.player.viewZ ?? 1) * d });
  function debugLime(o = {}) {
    const p = ahead(o.d ?? 16), k = R.nearestNode(p.x, p.z, 25);
    if (k < 0) return null;
    const N = R.N[k], a = riders.makeAgent('scooter', N.x, N.z, Math.atan2(ctx.player.x - N.x, ctx.player.z - N.z), { bad: !!o.bad });
    if (!startPath(a, R, k, a.heading)) { riders.removeAgent(a); return null; }
    a.v = o.v ?? a.cruise; a.cruise = o.cruise ?? a.cruise;
    return a;
  }
  function debugGroup() {
    const g = riders.spawnGroup(true);   // (forced: near you, in view)
    return g;
  }
  return {
    R, riders, takeover, buskers, crash, fleets, update, present, perf,
    env,   // (the view of the game every part reads: online the local traffic - hidden and frozen - is not there: trafficHidden)
    tip: () => buskers.tip(),
    prompt: () => buskers.prompt(),
    punch: (x, z, fx, fz) => riders.punch(x, z, fx, fz),
    crew: riders.crew,   // (the e-bike crew that rides with you: src/missions/m_crew.js)
    /** E by a kid's e-bike: take it (-> the bike's info for src/delivery.js adoptKidBike, or null) / is one in reach */
    takeBike: (x, z, r) => riders.takeBike(x, z, r),
    bikeNear: (x, z, r) => !!riders.kidBikeNear(x, z, r),
    /** the player's own knock-down check (main.js updatePlayer): p touched at rv m/s heading rh. -> the tier or null */
    playerHitPed: (p, o) => crash.playerHitPed(p, o),
    get agents() { return riders.agents; }, knockRider: (a, o) => riders.knockOff?.(a, o),
    stats: () => ({ riders: riders.stats, crash: crash.stats, takeover: takeover.stats, buskers: buskers.stats, net: R.stats,
      live: { limes: riders.agents.filter(a => a.kind === 'scooter').length, kids: riders.agents.filter(a => a.kind === 'kid').length, people: riders.liveCount(), groups: riders.groups.length, parked: riders.parked.length },
      ms: { update: +(perf.update / Math.max(1, perf.n)).toFixed(3), present: +(perf.present / Math.max(1, perf.n)).toFixed(3) } }),
    debugLime, debugGroup,
    debugTakeover: (force = true) => takeover.start(force),
  };
}
