// River traffic in the game (src/river/*): the craft of src/river/traffic.js on the water, drawn by src/river/models.js
// (three instanced draws for all of them: the nearest in full - paddle craft, boats - and everything else as the far
// versions, the marina rows and pile moorings included), crewed by the game's own people near you (src/river/crew.js), their wakes and
// spray in the water's foam (src/water/fx.js). main.js makes it once the ferries are up and calls it each step and each
// displayed frame.
//
//   const river = createRiver(ctx)   ctx: { scene, player, W, ferry() (src/ferry), water() (src/water), hour(), phone,
//                                         sight (src/sight.js), population (src/population.js), subtitle(t, s, speak) }
//   river.update(dt)                 the simulation step: what the craft give way to (the CityCats and CityFerries, the
//                                    Water Police, the pontoons, the jet skis, you in the water / on a jet ski / at a
//                                    ferry's helm - ram them and they go in), spawns and removals, what happened
//   river.present(fdt, camera)       once a displayed frame: bobbing, the stroke, the instances, the crews, wakes
//   river.warm(on) / reset() / stats / debugState() / debugSpawn(type) / set enabled
// The AI jet skis are not the rideable ones (src/water: water.skis, moored at the terminals): they're never in that
// list, so E never offers one, and their riders stay aboard until you knock them in.
// Debug: __game.river (main.js).
import { createRiverTraffic, CRAFT } from './traffic.js';
import { createCraftMeshes, VARIANTS } from './models.js';
import { FAR_OF } from './traffic.js';
import { createCrew } from './crew.js';
import { RIVER_Y } from '../water/query.js';
import { HULL } from '../ferry/route.js';
import { POLICE_BOAT } from '../ferry/police.js';

import { waterSay } from '../ferry/water_lines.js';   // what they say: recorded lines (greetings, the cox, knocked in...)

const hyp = Math.hypot, NONE = new Set();
// a craft's knocked-in lines (src/ferry/water_lines.js banks wet_*)
const WET_BANK = { kayak: 'wet_paddle', kayak2: 'wet_paddle', sup: 'wet_paddle', eight: 'wet_eight', tinny: 'wet_tinny', jetski: 'wet_jetski' };

export function createRiver(ctx) {
  const { scene, player, W } = ctx;
  const ferryOf = () => ctx.ferry?.() || null, waterOf = () => ctx.water?.() || null;
  const F0 = ferryOf();
  if (!F0?.net) throw new Error('river traffic needs the ferry network');
  const net = F0.net;
  const crew = createCrew({ scene, player, W, population: ctx.population, phone: !!ctx.phone, water: waterOf, hour: ctx.hour,
    splash: (x, y, z, s) => ctx.splash?.(x, y, z, s), gripCheck: !!ctx.gripCheck });   // (gripCheck: tests / shots measure the hands on the gear)
  const sim = createRiverTraffic(W, net, { phone: !!ctx.phone, rng: ctx.rng, onPush: ctx.onPush, onSpawn: crew.onSpawn, onRemove: crew.onRemove });
  const B = sim.B;
  const meshes = createCraftMeshes(scene, { cap: B.nearPaddle, boatCap: B.nearBoat, farCap: 96 });
  const FARV = VARIANTS.far;
  const sight = ctx.sight || null;
  const stats = sim.stats;
  let enabled = true, clock = 0, sayT = 0;
  // a recorded line (src/ferry/water_lines.js) from craft c, following it (at most one every 6 s on the whole river;
  // o.gap: s of that it may cut short - the cox's calls: short, in time with the stroke, their own every 6-11 s)
  const say = (bankOrId, c, o = {}) => {
    if (sayT > (o.gap || 0)) return null;
    const f = c.looks?.[0]?.female;   // (the one at the front: their body, their voice's gender)
    const L = waterSay(ctx, bankOrId, { follow: () => ({ x: c.x, z: c.z }), key: 'river:' + c.id, ...(typeof f === 'boolean' ? { female: f, age: c.looks[0].age } : {}), ...o });
    if (L) { sayT = 6; stats.lines = (stats.lines || 0) + 1; }
    return L;
  };
  const timers = [];                                         // (game time: a line a few seconds after something happened)
  const later = (t, fn) => timers.push({ t, fn });

  // ---------------------------------------------------------------- what the craft give way to (pooled boxes)
  const boxes = [], pool = [];
  const box = (x, z, h, u, len, wid, you = false) => { const b = pool.pop() || {}; b.x = x; b.z = z; b.h = h; b.u = u; b.len = len; b.wid = wid; b.you = you; boxes.push(b); return b; };
  function gather() {
    for (const b of boxes) pool.push(b);
    boxes.length = 0;
    const fe = ferryOf(), wt = waterOf();
    if (fe) {
      for (const F of fe.svc.ferries) {
        const u = F.mesh?.userData;
        box(F.B.x, F.B.z, F.B.heading, F.B.u, u?.len || HULL.len, u?.wid || HULL.wid, F.mode === 'player');   // (yours at the helm: ram them)
      }
      for (const pb of fe.police?.launches || []) if (pb.on) box(pb.x, pb.z, pb.h, pb.v, POLICE_BOAT.len, POLICE_BOAT.wid);   // (every Water Police launch)
      for (const p of fe.pontoons || []) if (Math.abs(p.x - player.x) < 640 && Math.abs(p.z - player.z) < 640) box(p.x, p.z, p.heading, 0, p.len, p.wid);
      for (const s of fe.police?.skis || []) if (s.on) box(s.x, s.z, s.h, s.v, s.P?.len || 3.3, s.P?.wid || 1.3);   // (the police jet skis)
    }
    // the marina rows and pile moorings: given way to like a pontoon
    for (const b of sim.staticBoxes) if (Math.abs(b.x - player.x) < 600 && Math.abs(b.z - player.z) < 600) box(b.x, b.z, b.h, 0, b.len, b.wid);
    if (wt) {
      // the rideable jet skis (moored, or yours: J.rider - ram a kayak on it and they go in)
      for (const J of wt.skis || []) if (Math.abs(J.x - player.x) < 640 && Math.abs(J.z - player.z) < 640) box(J.x, J.z, J.heading, J.v || 0, 3.2, 1.3, !!J.rider);
      const m = wt.mode;
      if (m === 'swim' || m === 'dive' || m === 'bitten' || m === 'fall') box(player.x, player.z, player.heading || 0, 0, 1.6, 1.6);
    }
  }
  const _so = { r: 0, far: 250 };
  const hidden = (x, z, r) => { if (!sight || !sight.ready) return true; _so.r = r; return sight.hidden(x, RIVER_Y + 1, z, _so); };
  const env = { px: 0, pz: 0, boxes, hidden, hour: 12 };

  // online (ctx.shared(): the room's shared world, null in solo): every screen the room's schedule of craft
  // (src/sim/riversched.js through sim.setSchedule) - the same craft in the same places, nothing sent
  let schedOf = null, schedSh = null;
  const scheduleFor = sh => {
    if (!sh) return null;
    if (schedSh !== sh || schedOf.seed !== sh.seed) {
      schedSh = sh;
      schedOf = { seed: sh.seed >>> 0, time: () => sh.time(), fraction: sh.deviceFraction ?? 1,
        // (a rammed craft: STREET CAPSIZE through the shared street events - src/multiplayer/wild.js river)
        capsizes: () => ctx.wild?.()?.river?.capsizes || null, capsize: (sid, x, z, burn) => ctx.wild?.()?.river?.capsize(sid, x, z, burn), burnt: () => ctx.wild?.()?.river?.burnt || NONE };
    }
    return schedOf;
  };
  if (ctx.onlineCapable) sim.laneSet(0);   // (the lanes at the load, not on the first frame online: a few tens of ms)
  function update(dt) {
    if (!enabled) return;
    const t0 = performance.now();
    clock += dt; sayT -= dt;
    for (let i = timers.length - 1; i >= 0; i--) { const tm = timers[i]; if ((tm.t -= dt) <= 0) { timers.splice(i, 1); tm.fn(); } }
    env.px = player.x; env.pz = player.z; env.hour = ctx.hour ? ctx.hour() : 12;
    const sh = ctx.shared?.() || null;
    sim.setSchedule(sh ? scheduleFor(sh) : null);
    // (online the schedule keeps its lanes clear - nothing to give way to; the boxes are gathered for a ram of yours)
    if (sim.near || sim.list.length || sim.riverDist(player.x, player.z) < sim.B.near) gather();
    else if (boxes.length) { for (const b of boxes) pool.push(b); boxes.length = 0; }
    sim.step(dt, env);
    for (const e of sim.events) onEvent(e);
    stats.ms = (stats.ms || 0) * 0.95 + (performance.now() - t0) * 0.05;
  }
  function onEvent(e) {
    const c = e.c, d = hyp(c.x - player.x, c.z - player.z), fx = waterOf()?.fx;
    if (e.kind === 'overboard') {
      crew.overboard(c);
      if (d < 40) say(WET_BANK[c.type] || 'wet', c);
      // your ferry ran them down: the passengers aboard saw it; then one of the swimmers, a few seconds on
      const fe = ferryOf();
      if (fe?.atHelm && d < 60) later(1.3, () => fe.passengersSay?.('ram_small'));
      if (d < 40) later(4, () => { sayT = 0; say('swim', c); });
    } else if (e.kind === 'greet') {
      if (d < 20 || (c.spec.jetski && d < 30)) {
        // you going past fast (at a ferry's helm, on a jet ski) gets an earful instead of a g'day
        let fast = false, ferry = false;
        for (const b of boxes) if (b.you && Math.abs(b.u) > 4 && hyp(b.x - c.x, b.z - c.z) < 30) { fast = true; ferry = b.len > 8; }
        if (fast && c.type === 'tinny') say('angry_wake.6', c);
        else if (fast && !c.spec.jetski) say(ferry && Math.random() < 0.4 ? 'angry_wake.5' : 'angry_wake.' + (1 + Math.floor(Math.random() * 4)), c);
        else say(c.type === 'tinny' ? 'greet_tinny' : c.spec.jetski ? 'greet_jetski' : 'greet_paddle', c);
      }
    }
    else if (e.kind === 'cox') { if (d < 35) say('cox', c, { secs: 2, gap: 6 }); }
    else if (e.kind === 'jump') { fx?.addFoam(c.x, RIVER_Y + 0.03, c.z, 0.3, 2.2, 1.6, 0.4); }
    else if (e.kind === 'land' && fx) {
      if (d < 50 && c.spec.jetski && Math.random() < 0.33) say('jetski_land', c);
      fx.addFoam(c.x, RIVER_Y + 0.03, c.z, 0.5, 2.8, 2.0, 0.5);
      if (d < 140) for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; fx.addSpray(c.x, RIVER_Y + 0.2, c.z, Math.cos(a) * 2.2, 2.4 + (k % 3), Math.sin(a) * 2.2, 1.2, RIVER_Y, 0.7); }
      if (d < 60) ctx.splash?.(c.x, RIVER_Y, c.z, 2);
    }
  }

  // ---------------------------------------------------------------- the frame: instances, bobbing, the crews, wakes
  // Which craft are drawn in full: the nearest B.nearPaddle paddle craft and B.nearBoat boats inside B.nearR (sorted by
  // distance into a reused index list: no allocation); everyone else, and anything past the near ring, the far versions.
  const order = [];
  const nearOf = new Uint8Array(1);
  // a craft a rocket got: flames for a while, smoke till it goes (from the damage's one particle pool: no new draw, nothing allocated)
  const BURN_FLAMES_S = 30, rnd = (a, b) => a + Math.random() * (b - a);
  function craftFire(c, fdt) {
    const fx = ctx.damage?.()?.fx; if (!fx || c.dCam > 170 || !c.drawnIn && c.dCam > 90) return;
    if ((c.fireT = (c.fireT || 0) - fdt) > 0) return;
    const flames = (c.burnAge || 0) < BURN_FLAMES_S, L = c.spec?.len || 3, x = c.x + Math.sin(c.h) * rnd(-L, L) * 0.3, z = c.z + Math.cos(c.h) * rnd(-L, L) * 0.3, y = RIVER_Y + 0.35;
    c.fireT = flames ? 0.09 : 0.3;
    if (flames) { fx.emit(x, y, z, rnd(-0.3, 0.3), rnd(1.6, 3), rnd(-0.3, 0.3), rnd(0.35, 0.65), rnd(0.6, 1), 0.12, 1, rnd(0.35, 0.62), 0.08, 1, 1, -0.8, 0.6); stats.burnFlames = (stats.burnFlames || 0) + 1; }
    const g = rnd(0.04, 0.08); fx.emit(x, y + 0.3, z, rnd(-0.2, 0.2), rnd(1, 1.8), rnd(-0.2, 0.2), rnd(2.5, 4), rnd(0.7, 1), rnd(2.4, 3.6), g, g, g, flames ? 0.6 : 0.35, 0, -0.25, 0.3);
  }
  let nearMask = null;
  function present(fdt, camera) {
    if (sim.scheduled) sim.placeAt();   // (online: each craft where the room's schedule has it at this frame's moment)
    meshes.paddle.begin(); meshes.boat.begin(); meshes.far.begin();
    meshes.night = ctx.night ? ctx.night() : 0;
    const cx = camera ? camera.position.x : player.x, cz = camera ? camera.position.z : player.z;
    const hideD = sim.B.hide, fx = waterOf()?.fx || null;
    if (!enabled) { meshes.paddle.end(); meshes.boat.end(); meshes.far.end(); crew.update(fdt, sim.list, camera); return; }
    // the statics: the marina rows and the pile moorings (drawn, not simulated)
    for (const s of sim.statics) {
      const d = hyp(s.x - cx, s.z - cz);
      if (d > hideD) continue;
      const y = RIVER_Y + Math.sin(clock * 1.2 + s.seed) * 0.03, h = sim.staticH(s, clock);
      if (d < B.nearR * 0.8) { if (meshes.boat.push(s.variant, s.x, y, s.z, h, 0, 0, 0, 0, true, s.tintA, null)) continue; }
      meshes.far.push(FARV[FAR_OF[s.type]], s.x, y, s.z, h, 0, 0, 0, 0, true, s.tintA, null);
    }
    // the craft: nearest first
    const L = sim.list;
    order.length = 0;
    for (let i = 0; i < L.length; i++) { const c = L[i]; c.dCam = hyp(c.x - cx, c.z - cz); order.push(i); if (c.burnt) craftFire(c, fdt); }
    for (let i = 1; i < order.length; i++) { const v = order[i], dv = L[v].dCam; let j = i - 1; while (j >= 0 && L[order[j]].dCam > dv) { order[j + 1] = order[j]; j--; } order[j + 1] = v; }
    let nP = 0, nB = 0;
    stats.tiers = stats.tiers || { near: 0, far: 0, hidden: 0 };
    let tNear = 0, tFar = 0, tHid = 0;
    const hideAll = crew.hideAll;   // (the crowd on: everyone aboard is one of the city's people - src/river/crew.js)
    for (let oi = 0; oi < order.length; oi++) {
      const c = L[order[oi]], d = c.dCam;
      c.seen = d < hideD && !!sight?.ready && sight.inView(c.x, RIVER_Y + 1, c.z, c.spec.len / 2 + 1, 0.1);
      const s = c.spec, t = clock + c.seed;
      // the river's chop: a little heave, pitch and roll; a motor boat's bow up as it gets going; a jet ski in the air,
      // leaning into its turns; a yacht or a dinghy heeling to the breeze
      const plane = s.powered ? -0.045 * Math.min(1, c.v / 7) - (c.type === 'runabout' ? 0.03 * Math.min(1, c.v / 9) : 0) : 0;
      const big = s.len > 9 ? 0.4 : 1;
      c.y = RIVER_Y + Math.sin(t * 1.7) * 0.035 * big + (s.powered ? 0.04 * Math.min(1, c.v / 8) : 0) + (c.ay || 0);
      c.pitch = Math.sin(t * 1.1) * 0.018 * big + plane + (c.ay > 0 ? -0.06 * Math.max(-3, Math.min(4, c.vy)) : 0);
      c.roll = Math.sin(t * 1.35 + 1.3) * 0.025 * big + (s.rowing ? Math.sin(c.phase) * 0.012 : 0) + (s.jetski || s.towed ? -c.steer * 0.32 : 0) + (c.empty ? Math.sin(t * 0.9) * 0.05 : 0)
        + (s.heel ? s.heel * c.keep * (0.8 + 0.2 * Math.sin(t * 0.4)) : 0);
      if (c.burnt) { c.roll += 0.2; c.y -= 0.14; }   // (low in the water and listing)
      c.drawnIn = null;   // (which instanced draw has it this frame: the two-client check reads it - src/dev/netdump.js)
      if (d > hideD) { tHid++; continue; }
      const phase = c.type === 'tinny' ? c.rod : c.phase;
      let drawn = false;
      if (d < B.nearR) {
        if (s.group === 'paddle' ? nP < B.nearPaddle : nB < B.nearBoat) {
          // (the crew drawn by the GPU crowd - mid-distance: their gear still, in the crowd pose's hands: amount < 0,
          //  src/river/models.js aRest; on rigs near you the stroke, and their hands on it by IK: src/river/crew.js)
          const amp = c.real && c.hum?.[0]?.h?.crowd ? -1 : c.amp;
          drawn = (s.group === 'paddle' ? meshes.paddle : meshes.boat).push(c.variant, c.x, c.y, c.z, c.h, c.pitch, c.roll, phase, amp, hideAll || c.real || c.empty || c.burnt, c.tintA, c.crewCols);
          if (drawn) { if (s.group === 'paddle') nP++; else nB++; tNear++; c.drawnIn = s.group === 'paddle' ? meshes.paddle : meshes.boat; }
        }
      }
      if (!drawn) { if (meshes.far.push(FARV[FAR_OF[c.type]], c.x, c.y, c.z, c.h, c.pitch, c.roll, 0, 0, hideAll || c.empty, c.tintA, c.crewCols) !== false) c.drawnIn = meshes.far; tFar++; c.farDrawn = true; } else c.farDrawn = false;
      // wakes: a motor boat's trail, a paddle's swirl, the eight's puddles - only near enough to see
      if (fx && d < 160 && c.v > 0.4 && !(c.ay > 0)) {
        c.wakeT -= fdt;
        if (c.wakeT <= 0) {
          const fx1 = Math.sin(c.h), fz1 = Math.cos(c.h), half = s.len / 2;
          if (s.powered && c.v > 2) {
            c.wakeT = s.jetski ? 0.08 : 0.12;
            fx.trail(c, 0, c.x - fx1 * half, RIVER_Y + 0.03, c.z - fz1 * half, 0.45 * s.wake, 1.3 + c.v * 0.12 * s.wake, 2.4, 0.3 * s.wake, 1.4);   // (a band: water/fx.js trail)
            if (c.v > 5 && d < 110) fx.addFoam(c.x + fx1 * half * 0.55, RIVER_Y + 0.03, c.z + fz1 * half * 0.55, 0.3, 1.0 + s.wid * 0.5, 1.3, 0.22);
            if (s.jetski && c.v > 8 && d < 90) fx.addSpray(c.x - fx1 * half, RIVER_Y + 0.25, c.z - fz1 * half, -fx1 * 2, 2.2, -fz1 * 2, 0.9, RIVER_Y, 0.5);   // (the rooster tail)
          } else if (s.rowing) {
            c.wakeT = 1 / (s.stroke * 1.1);
            fx.addFoam(c.x - fx1 * 2 + fz1 * 3.2, RIVER_Y + 0.03, c.z - fz1 * 2 - fx1 * 3.2, 0.2, 0.8, 1.6, 0.25);
            fx.addFoam(c.x - fx1 * 2 - fz1 * 3.2, RIVER_Y + 0.03, c.z - fz1 * 2 + fx1 * 3.2, 0.2, 0.8, 1.6, 0.25);
          } else if (s.towed) {
            c.wakeT = 0.3; fx.addFoam(c.x, RIVER_Y + 0.03, c.z, 0.5, 1.6, 1.4, 0.3);
          } else if (d < 70) {
            c.wakeT = 1.3;
            fx.addFoam(c.x - fx1 * half * 0.6, RIVER_Y + 0.03, c.z - fz1 * half * 0.6, 0.2, 0.7, 1.8, 0.18);
          } else c.wakeT = 1;
        }
      }
    }
    stats.tiers.near = tNear; stats.tiers.far = tFar; stats.tiers.hidden = tHid;
    meshes.paddle.end(); meshes.boat.end(); meshes.far.end();
    crew.update(fdt, sim.list, camera);
  }
  void nearOf; void nearMask;

  // ---------------------------------------------------------------- the rest
  function warm(on) { meshes.warm(on, player.x, RIVER_Y, player.z); }
  function reset() { timers.length = 0; crew.reset(); sim.reset(); for (const M of [meshes.paddle, meshes.boat, meshes.far]) { M.begin(); M.end(); } }
  function debugState() {
    return {
      near: sim.near, enabled, draws: meshes.draws(), instances: { paddle: meshes.paddle.n, boat: meshes.boat.n, far: meshes.far.n }, tiers: { ...(stats.tiers || {}) },
      sim: { active: sim.list.filter(c => c.sim.tier === 0).length, reduced: sim.list.filter(c => c.sim.tier === 1).length, proxy: sim.list.filter(c => c.sim.tier === 2).length },
      statics: sim.statics.length, places: Object.fromEntries(Object.entries(sim.places).map(([k, v]) => [k, v ? [Math.round(v.x), Math.round(v.z)] : null])),
      people: { bodies: crew.count, rigged: crew.rigged, crowd: crew.hideAll, realCraft: crew.real.length, swimmers: crew.swimmers.length, max: crew.RIG.max, ...crew.stats },
      craft: sim.list.map(c => ({ id: c.id, type: c.type, mode: c.mode, x: +c.x.toFixed(1), z: +c.z.toFixed(1), h: +c.h.toFixed(2), v: +c.v.toFixed(2), d: +(c.dPlayer ?? 0).toFixed(0), tier: c.sim.tier, keep: c.keep, follow: c.follow?.id ?? null, turning: c.turnTo !== null, crew: c.crew, real: c.real, empty: c.empty, attn: c.attn, fishing: c.fishing })),
      stats: { ...stats },
    };
  }
  return {
    sim, meshes, crew, stats, boxes, CRAFT,
    update, present, warm, reset, debugState,
    get list() { return sim.list; },
    get enabled() { return enabled; },
    set enabled(v) { enabled = !!v; if (!enabled) reset(); },
    /** debug: knock everyone aboard c into the water (as ramming it does) */
    knock(c) { const n = sim.events.length; sim.knock(c); for (let i = n; i < sim.events.length; i++) onEvent(sim.events[i]); },
    /** a rocket (src/rpg/blowup.js): its crew in the water, it burns and floats where it is, on every screen (STREET CAPSIZE with the burnt bit) */
    burn(c) { if (c.burnt) return; const n = sim.events.length; sim.knock(c); for (let i = n; i < sim.events.length; i++) onEvent(sim.events[i]); if (c.sid != null && schedOf) schedOf.capsize(c.sid, c.x, c.z, true); stats.burnt = (stats.burnt || 0) + 1; },
    /** debug: a craft of this type near you (or near x, z); mode: a jet ski's ('carve' | 'wake' | 'cruise' | 'tow') */
    debugSpawn: (type, x = player.x, z = player.z, mode) => sim.debugSpawn(type, x, z, mode),
  };
}
