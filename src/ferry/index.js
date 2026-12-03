// River ferries (Phase 5): the CityCat service on the Brisbane River and taking one for yourself. main.js makes it once
// the water is up (it moors its berths clear of the jet skis) and calls it each step.
//
//   const ferries = createFerries(ctx)
//   ferries.playerUpdate(dt, fwd, str)  -> true while you're aboard (walking the decks, at the helm, boarding / stepping
//                                          off): main.js skips its own movement (call it BEFORE the water's)
//   ferries.interact()                  E: board at a terminal / climb aboard from the water or a jet ski / take the helm
//                                          (a hijack: +2 stars) / leave it / step off alongside -> true when it was ours
//   ferries.update(dt)                  the service (src/ferry/ai.js), your ferry's physics (src/ferry/boat.js), wakes,
//                                          bumps, people overboard; places you on the deck after the boat has moved
//   ferries.hud() / prompt() / hornKey() / camInfo / warm(on) / reset()
//   ferries.setRoom(src) / present() / interactOnline()   online (2026-10-28): the room's CityCats in place of this
//                                          screen's own service - its boats posed each frame on the room's (src/sim/ferry.js,
//                                          server/ferries.mjs); E at a terminal walks you aboard one (the room decides)
//
// Lines, terminals and reaches: src/ferry/route.js (the river bridges stand at their real clearance, so the services run
// the length of the river under them and a stolen ferry goes anywhere on it). The model: src/ferry/model.js.
//
// Controls aboard: WASD walk the decks (the stern deck, the saloon, the foredeck), E at the front of the saloon takes
// the helm, E alongside a pontoon or a bank steps off, Space at the rail jumps overboard. At the helm: W/S throttle
// (S astern: the brake), A/D steer, H the horn, E leaves the helm (or steps off, stopped alongside).
import * as THREE from '../../vendor/three/three.module.js';
import { buildFerryNet, HULL, FERRY_LINES } from './route.js';
import { BOATS, BOAT_BURNT, berthName } from '../sim/ferry.js';
import { createService, SERVICE } from './ai.js';
import { stepBoat, rockBoat } from './boat.js';
import { makeFerryMesh, setFerryLOD, setFerrySign, makeTerminalsMesh, terminalFloors, planTerminalAccess, TERMINAL, FERRY_SPOTS, useFerryGLB } from './model.js';
import { createFerryRiders } from './riders.js';   // passengers seated on the CityCats' stern decks
import { makeKittyCatMesh } from './kittycat.js';
import { Human, randomLook, crowdCtx, SIT } from '../people.js';
import { scream } from '../busjack.js';
import { WaterRig, newPose, freestyle } from '../water/rig.js';
import { RIVER_Y } from '../water/query.js';
import { addVehicleCollider } from '../vehicle-contact.js';
import { createPoliceBoat } from './police.js';
import { waterSay, policeVoice } from './water_lines.js';   // the recorded lines of the river (passengers, skippers, police)
import { AudioLog } from '../audiolog.js';   // the audio play log (F9)
import { rideCam } from '../drivecam.js';

const pick = a => a[Math.floor(Math.random() * a.length)];
const rnd = (a, b) => a + Math.random() * (b - a);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const hyp = Math.hypot;
const SPOT = FERRY_SPOTS;
// each hull's own decks (the CityCat's FERRY_SPOTS, the KittyCat's KITTYCAT_SPOTS: mesh.userData.spots) and size
const SP = F => F?.mesh?.userData?.spots || SPOT;
const HL = F => F?.mesh?.userData?.len || HULL.len, HW = F => F?.mesh?.userData?.wid || HULL.wid;
// which boat runs which line: the CityCat its own; the CityHopper and the cross-river run a KittyCat
const meshFor = L => (L?.boat === 'kittycat' ? makeKittyCatMesh() : makeFerryMesh());
// what you'd call it: the CityCat or the KittyCat
const boatName = F => (F?.mesh?.userData?.kind === 'kittycat' ? 'KittyCat' : 'CityCat');

// (what the skippers, the passengers and the police radio say: src/ferry/water_lines.js, each line recorded in its voice)
const SKIPPER_LOOK = () => ({
  skin: pick([0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b]), hair: pick([0x2a1d14, 0x3b2616, 0x6b4a2b, 0x777777]),
  shirt: 0xf2f4f6, longSleeve: false, pants: 0x1b2638, shoes: 0x151515, hairStyle: 'short', female: Math.random() < 0.3,
});

/**
 * ctx: { scene, camera, cam, player, W, world, keys, sfx, subtitle, toast, hurtPlayer, pHuman(), water(), traffic(),
 *        crime(), radio(), damage(), splash(x, y, z, s), shake(v), walkable(x, z), groundY(x, z) }
 */
export function createFerries(ctx) {
  const { scene, player, W, world, keys } = ctx;
  const water = () => ctx.water?.() || null;
  const gy = (x, z) => (ctx.groundY ? ctx.groundY(x, z) : W.groundY(x, z));
  const say = (t, s = 2.6, speak) => ctx.subtitle?.(t, s, speak);
  // a recorded line (src/ferry/water_lines.js) from aboard ferry F (follows the boat), or from a spot {x, z}
  const sayOn = (bank, F, o = {}) => waterSay(ctx, bank, { follow: () => ({ x: F.B.x, z: F.B.z }), key: 'ferry:' + (F.id ?? '') + ':' + bank.split('_')[0], ...o });
  const sayAt = (bank, x, z, o = {}) => waterSay(ctx, bank, { x, z, ...o });
  const timers = [];                                         // (game time: __game.tick runs them at test speed)
  const later = (sec, fn) => timers.push({ t: sec, fn });
  const stats = { hijacks: 0, boardings: 0, stepOffs: 0, jumps: 0, climbs: 0, bumps: 0, rams: 0, reliefs: 0, tows: 0, skips: 0, holds: 0, horns: 0, departures: 0, arrivals: 0, overboard: 0, ms: 0 };

  // ---------------------------------------------------------------- the network, the service, the boats, the terminals
  const W0 = water();
  const avoid = (W0?.spots || []).map(s => ({ x: s.x, z: s.z, r: 16 }));
  const net = buildFerryNet(W, { avoid });
  const svc = createService(net);
  // (in play a leg's route search runs at most ~1.5 ms a step, carried on over the next steps: route.js astar. The
  //  timetable's legs, planned just above, are kept, so most departures don't search at all)
  //  (ctx.searchBudgetPops, the Node tests: so many heap pops a step instead, a search going stale by the service's
  //  clock - the same run however busy the machine is)
  net.setBudget(ctx.searchBudgetMs ?? 1.5, ctx.searchBudgetPops ? { pops: ctx.searchBudgetPops, now: () => svc.now * 1000 } : {});
  // the Water Police launches (src/ferry/police.js). voice: src/ferry/policelines.js policeSay hands every line here -
  // its recording plays from the nearest launch on the river (a PA / an officer; each launch keeps a man's or a woman's
  // voice), or over the radio wherever you are (src/ferry/water_lines.js policeVoice)
  const launchAt = () => {
    let best = null, bd = 1e9;
    for (const L of police?.launches || []) if (L.on) { const d = hyp(L.x - player.x, L.z - player.z); if (d < bd) { bd = d; best = L; } }
    // (who speaks: the launch's first officer still aboard - their body says the voice's gender, src/ferry/policecrew.js look)
    const off = best?.officers?.find(o => !o.gone && o.look) || best?.officers?.[0];
    return best ? { follow: () => ({ x: best.x, z: best.z }), female: typeof off?.look?.female === 'boolean' ? off.look.female : best.slot % 2 === 1, key: 'water:launch' + best.slot } : null;
  };
  const police = createPoliceBoat({ ...ctx, ferries: () => svc.ferries, voice: id => policeVoice(ctx, id, launchAt) }, net);
  for (const F of svc.ferries) {
    F.mesh = meshFor(F.line); F.mesh.name = (F.mesh.userData.kind || 'citycat') + '_' + F.id;
    F.bob = Math.random() * 6; F.wakeT = Math.random() * 0.2; F.rockT = 0; F.sparkT = 0; F.ownWake = true;
    scene.add(F.mesh);
  }
  const riders = createFerryRiders(scene, () => (ctx.roomSeed ? ctx.roomSeed() : 0));   // (online: the room boats' sitters from the room's seed)
  riders.warm();   // (its meshes and program now, with the rest of the river: not on the first boat you come near)
  W.setFloors?.('ferry_terminals', []);   // (a ferry system built again: its own old floors out first)
  planTerminalAccess(net.berths, RIVER_Y, W);   // (the pier and the slanting gangway: B.gangway, B.bank)
  // The jet skis' pontoon (src/water/index.js: moored by the terminal, joined to nothing - map fault f0089) is tied to
  // the end of the terminal's pontoon nearest it: on the same line, at the same deck height, a floor you walk onto off
  // the pontoon's open end (B.skiEnd: that end's railing is left open), the skis alongside it on the river side.
  const skiFloors = [], deckTop = RIVER_Y + TERMINAL.deckRise;
  for (const B of Object.values(net.berths)) {
    const P = B.pontoon, ax = Math.sin(P.heading), az = Math.cos(P.heading);
    let pt = null, bd = 30;                                // (its spot carries the terminal's name; else the nearest within 30 m)
    for (const q of W0?.pontoons || []) { const d = q.spot && q.spot.name === B.name ? -1 : hyp(q.x - P.x, q.z - P.z); if (d < bd) { bd = d; pt = q; } }
    if (!pt || !pt.len) continue;
    const e = ((pt.x - P.x) * ax + (pt.z - P.z) * az) >= 0 ? 1 : -1, Q = W0.Q;
    const open = (x, z) => !Q || Q.kindAt(x, z) === 'river';   // (river; under the expressway's edge 9 m up is fine for a pontoon)
    // end on, butted against the pontoon's end; backed in over it (up to 3 m) where the water beyond is not open
    let along = P.len / 2 + pt.len / 2 + 0.25, cx = 0, cz = 0, fits = false;
    for (; along >= P.len / 2 + pt.len / 2 - 3 && !fits; along -= 0.5) {
      cx = P.x + ax * e * along; cz = P.z + az * e * along;
      fits = open(cx, cz) && open(cx + ax * e * (pt.len / 2 - 0.5), cz + az * e * (pt.len / 2 - 0.5)) && open(cx + B.nx * (pt.wid / 2 + 1.0), cz + B.nz * (pt.wid / 2 + 1.0));
    }
    if (!fits) { stats.skiDocksSkipped = (stats.skiDocksSkipped || 0) + 1; continue; }
    const dx = cx - pt.x, dz = cz - pt.z;
    pt.x = cx; pt.z = cz; pt.heading = P.heading;
    pt.mesh.position.set(cx, deckTop - 0.48, cz); pt.mesh.rotation.y = P.heading;   // (makePontoon: its deck top 0.48 over its origin)
    // the skis: alongside it on the river side (the spot they moor at, and return to, moves with them)
    const sp = pt.spot; if (sp) { sp.x += dx; sp.z += dz; }
    let k = 0;
    for (const J of W0.skis || []) {
      if (J.home !== sp) continue;
      const u = e * (k === 0 ? 0 : (k % 2 ? 1 : -1) * 3.2 * Math.ceil(k / 2));
      const jx = cx + ax * u + B.nx * (pt.wid / 2 + 1.0), jz = cz + az * u + B.nz * (pt.wid / 2 + 1.0);
      if (open(jx, jz)) { J.x = jx; J.z = jz; J.heading = P.heading; if (k === 0 && sp) { sp.x = jx; sp.z = jz; sp.heading = P.heading; } }
      k++;
    }
    B.skiEnd = e;
    skiFloors.push({ cx, cz, ux: ax, uz: az, hu: pt.len / 2, hv: pt.wid / 2, y0: deckTop, y1: deckTop });
    stats.skiDocks = (stats.skiDocks || 0) + 1;
  }
  W.setFloors?.('jetski_pontoons', skiFloors);
  const terminals = makeTerminalsMesh(net.berths, RIVER_Y, (x, z) => W.groundY(x, z));
  // you walk the terminals: the pier, the gangway and the pontoon are floors of the ground (src/osm/data.js setFloors)
  W.setFloors?.('ferry_terminals', terminalFloors(net.berths, RIVER_Y, (x, z) => W.groundY(x, z)));
  scene.add(terminals);
  const pontoons = Object.values(net.berths).map(B => ({ x: B.pontoon.x, z: B.pontoon.z, heading: B.pontoon.heading, len: B.pontoon.len, wid: B.pontoon.wid, kind: 'pontoon', berth: B }));
  for (const b of pontoons) b.col = addVehicleCollider(world.col, { x: b.x, z: b.z, heading: b.heading, len: b.len, wid: b.wid, y: RIVER_Y + 0.3 }, TERMINAL.deckRise - 0.38);   // (the hull, for boats: its top under the deck you walk on)
  const berthList = Object.values(net.berths);
  // the jet skis' and swimmers' view of the ferries (src/water/index.js reads traffic.ferries: mesh, yaw, v)
  function hookTraffic() {
    const tr = ctx.traffic?.();
    if (!tr || tr.ferries === svc.ferries) return;
    for (const F of tr.ferries || []) if (F.mesh && !svc.ferries.includes(F)) scene.remove(F.mesh);   // (the old traffic CityCats, if it made any)
    tr.ferrySim = true; tr.ferries = svc.ferries;
  }
  hookTraffic();

  // ---------------------------------------------------------------- you, aboard
  const P = { F: null, mode: null, lx: 0, lz: 0, lh: 0, speed: 0, tween: null, spaceWas: false, input: { throttle: 0, steer: 0, boost: false }, wx: 0, wz: 0, aboardT: 6, radioT: -1, lineT: 0 };
  const onFerry = F => P.F === F;
  function localToWorld(F, lx, lz, ly = SP(F).deckY) {
    const B = F.B, c = Math.cos(B.heading), s = Math.sin(B.heading);
    return { x: B.x + lx * c + lz * s, z: B.z - lx * s + lz * c, y: RIVER_Y + B.heave + ly - lz * Math.sin(B.pitch) + lx * Math.sin(B.roll) };
  }
  function worldToLocal(F, x, z) {
    const B = F.B, c = Math.cos(B.heading), s = Math.sin(B.heading), dx = x - B.x, dz = z - B.z;
    return { lx: dx * c - dz * s, lz: dx * s + dz * c };
  }
  const inAreas = (lx, lz) => SP(P.F).areas.some(([x0, x1, z0, z1]) => lx >= x0 && lx <= x1 && lz >= z0 && lz <= z1);
  const nearHelm = () => P.F && P.mode === 'deck' && hyp(P.lx - SP(P.F).helmReach[0], P.lz - SP(P.F).helmReach[1]) < 2.2;

  function leave(why) {
    const F = P.F; if (!F) return;
    P.F = null; P.mode = null; P.tween = null; P.input.throttle = 0; P.input.steer = 0;
    player.onFerry = null;
    if (F.mode === 'player') svc.abandon(F);
    const h = ctx.pHuman?.(); if (h?.body && why !== 'jump') h.body.rotation.set(0, 0, 0);
    engine(false);
  }
  function board(F, lx, lz, mode = 'deck') {
    P.F = F; P.mode = mode; P.lx = lx; P.lz = lz; P.lh = 0; P.speed = 0; player.onFerry = F;
    player.driving = null; player.vault = null; player.deckRoad = null; player.vx = player.vz = 0; player.grounded = true; player.vy = 0;
    const w = localToWorld(F, lx, lz); P.wx = w.x; P.wz = w.z;
  }
  // a walk along world points (onto / off a ferry); end: { F, lx, lz } aboard, or null: ashore
  function startTween(pts, end, speed = 2.6) {
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hyp(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2], (pts[i][1] - pts[i - 1][1]) * 0.5));
    // (the terminals' long slanting gangways: never more than ~6 s down to the boat, so you make the departure)
    P.tween = { pts, cum, len: cum[cum.length - 1], s: 0, end, speed: Math.max(speed, cum[cum.length - 1] / 6) };
    P.mode = 'tween'; P.wx = pts[0][0]; P.wz = pts[0][2];
  }
  function stepTween(dt) {
    const T = P.tween, h = ctx.pHuman?.();
    T.s = Math.min(T.len, T.s + T.speed * dt);
    let i = 1; while (i < T.cum.length - 1 && T.cum[i] < T.s) i++;
    const a = T.pts[i - 1], b = T.pts[i], l = T.cum[i] - T.cum[i - 1] || 1e-6, t = Math.max(0, Math.min(1, (T.s - T.cum[i - 1]) / l));
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t;
    const hd = hyp(b[0] - a[0], b[2] - a[2]) > 0.05 ? Math.atan2(b[0] - a[0], b[2] - a[2]) : player.heading;
    player.heading += wrap(hd - player.heading) * Math.min(1, dt * 10);
    player.x = x; player.y = y; player.z = z; P.wx = x; P.wz = z; player.speed = T.speed;
    if (h) { h.root.visible = true; h.setPos(x, y, z, player.heading); h.update(dt, T.speed, 'walk'); }
    if (T.s >= T.len - 1e-3) {
      P.tween = null;
      if (T.end) { const e = worldToLocal(T.end.F, x, z); P.mode = 'deck'; P.lx = T.end.lx ?? e.lx; P.lz = T.end.lz ?? e.lz; P.lh = wrap(player.heading - T.end.F.B.heading); }
      else { leave('ashore'); player.y = gy(x, z); player.grounded = true; player.vy = 0; }
    }
  }

  // ---------------------------------------------------------------- per step: you aboard
  function playerUpdate(dt, fwd, str) {
    if (!P.F) return false;
    const F = P.F, h = ctx.pHuman?.();
    if (player.hp <= 0) { leave('down'); return false; }
    if (hyp(player.x - P.wx, player.z - P.wz) > 8) { leave('moved'); return false; }   // (respawned / teleported off it)
    player.zone = null; player.throttle = 0; player.kx = player.kz = 0; player.stepY = player.stepV = 0; player.vy = 0; player.grounded = true;
    if (P.mode === 'tween') { stepTween(dt); return true; }
    if (P.mode === 'helm') {
      P.input.throttle = fwd; P.input.steer = -str; P.input.boost = false;
      player.throttle = fwd > 0 ? 1 : 0; player.speed = 0;
      // the camera behind the boat: look round and it holds, then swings back (as in a car: src/drivecam.js)
      rideCam(ctx.cam, F.B.heading, Math.abs(F.B.u), dt, keys);
      if (h) h.update(dt, 0, 'sit');   // (seated at the wheel: placePlayer)
      return true;
    }
    // ---- walking the decks: camera-relative, as on foot; the ferry turns under you
    const run = keys.ShiftLeft || keys.ShiftRight, sp = run ? 4.2 : 2.3;
    const fx = Math.sin(ctx.cam.yaw), fz = Math.cos(ctx.cam.yaw);
    const mx = fx * fwd + (-fz) * str, mz = fz * fwd + fx * str, ml = hyp(mx, mz);
    const c = Math.cos(F.B.heading), s = Math.sin(F.B.heading);
    let dlx = 0, dlz = 0;
    if (ml > 0) { const wx = mx / ml * sp * dt, wz = mz / ml * sp * dt; dlx = wx * c - wz * s; dlz = wx * s + wz * c; }
    const nx = P.lx + dlx, nz = P.lz + dlz;
    if (inAreas(nx, nz)) { P.lx = nx; P.lz = nz; } else if (inAreas(nx, P.lz)) P.lx = nx; else if (inAreas(P.lx, nz)) P.lz = nz;
    P.speed = ml > 0 ? sp : 0; player.speed = P.speed;
    if (ml > 0) P.lh += wrap(Math.atan2(dlx, dlz) - P.lh) * Math.min(1, dt * 10);
    if (h) h.update(dt, P.speed, 'walk');
    // Space at the rail: over the side
    const sp0 = !!keys.Space;
    if (sp0 && !P.spaceWas) {
      const S = SP(F), area = S.areas.find(([x0, x1, z0, z1]) => P.lx >= x0 && P.lx <= x1 && P.lz >= z0 && P.lz <= z1);
      const atSide = Math.abs(P.lx) > (area ? Math.abs(area[1]) - 0.7 : 2.2), atBow = P.lz > S.bowZ, atStern = P.lz < S.sternZ;
      if ((atSide || atBow || atStern) && !(P.lz > S.glass[0] && P.lz < S.glass[1])) {   // (not through the saloon's glass)
        let ox = atSide ? Math.sign(P.lx) : 0, oz = atBow ? 1 : atStern ? -1 : 0;
        const l = hyp(ox, oz) || 1; ox /= l; oz /= l;
        const dx = ox * c + oz * s, dz = -ox * s + oz * c;
        const edge = localToWorld(F, P.lx + ox * 0.9, P.lz + oz * 0.9);
        const wt = water();
        player.x = edge.x; player.z = edge.z; player.y = edge.y;
        if (wt?.jumpIn(dx, dz)) { stats.jumps++; leave('jump'); P.spaceWas = true; return false; }
        const back = localToWorld(F, P.lx, P.lz); player.x = back.x; player.z = back.z; player.y = back.y;
      } else say('Get to the rail first (the stern deck or the foredeck) to jump over the side.', 1.8, false);
    }
    P.spaceWas = sp0;
    return true;
  }
  // The helm: seated at the wheel, on the master's chair, in the wheelhouse - its floor and its roof found once per hull
  // (a ray down and up through the boat's own mesh at the helm spot), the chair as high as leaves your head under the
  // roof. (Standing at FERRY_SPOTS.helm your head came out through the CityCat's wheelhouse roof - 1.25 m inside - and
  // the old CityFerry's: you were seen standing on top of the boat. Found from the mesh, it follows the model as it changes.) -> { floor, seat } in the boat's frame (y up from the
  // waterline, as the spots)
  const _hr = new THREE.Raycaster(), _ho = new THREE.Vector3(), _hd = new THREE.Vector3();
  function helmSeat(F) {
    const u = F.mesh?.userData; if (!u) return null;
    const S = SP(F);
    if (u.helmSeat && u.helmSeat.spot === S.helm) return u.helmSeat;
    const base = localToWorld(F, S.helm[0], S.helm[2], 0).y;   // (the waterline under the helm, as the boat lies now)
    F.mesh.updateMatrixWorld(true);
    const at = localToWorld(F, S.helm[0], S.helm[2], S.helm[1] + 0.5);
    // (rays straight down - the hull's faces are one-sided, seen from above: from just over the spot the first is the
    //  floor; from high over it, the lowest surface still above the floor is the wheelhouse roof)
    const down = y => {
      _ho.set(at.x, y, at.z); _hd.set(0, -1, 0); _hr.set(_ho, _hd); _hr.far = 8;
      return _hr.intersectObject(F.mesh, true).filter(q => q.object.visible !== false && q.object.isMesh && !q.object.isInstancedMesh).map(q => q.point.y - base);
    };
    const floor = down(at.y)[0] ?? S.helm[1];
    const over = down(base + floor + 6).filter(y => y > floor + 1.0);   // (a wheelhouse is over a metre high: a face lower down is a slab's inside)
    const roof = over.length ? Math.min(...over) : floor + 2.2;
    // (seated, the top of your head is ~0.95 m over the cushion - the Sit clip, src/people.js SIT - and 10 cm to spare)
    const chair = Math.max(0.05, Math.min(0.5, roof - floor - 1.05));
    u.helmSeat = { spot: S.helm, floor, roof, chair, seat: floor + chair };
    return u.helmSeat;
  }
  // after the boats have moved: you go with the deck
  function placePlayer(dt) {
    if (!P.F || P.mode === 'tween') return;
    const F = P.F, h = ctx.pHuman?.();
    const helm = P.mode === 'helm';
    const S = SP(F), hs = helm ? helmSeat(F) : null;
    const lx = helm ? S.helm[0] : P.lx, lz = helm ? S.helm[2] : P.lz, ly = helm ? (hs ? hs.floor : S.helm[1]) : S.deckY;
    const w = localToWorld(F, lx, lz, ly);
    player.x = w.x; player.y = w.y; player.z = w.z; P.wx = w.x; P.wz = w.z;
    player.heading = wrap(F.B.heading + (helm ? 0 : P.lh));
    if (h) {
      h.root.visible = true;
      // (at the wheel: the root down so the Sit clip's seat - SIT.h over it - is on the chair)
      const sy = helm && hs ? hs.chair - SIT.h * (h.body?.scale?.y || 1) : 0;
      h.setPos(w.x, w.y + sy, w.z, player.heading);
      if (h.body) h.body.rotation.set(-F.B.pitch * 0.6, 0, F.B.roll * 0.6);
    }
  }

  // ---------------------------------------------------------------- getting aboard / off
  // a ferry lying alongside this berth (alongside, stopped)
  function ferryAtBerth(B) {
    for (const F of svc.ferries) {
      const along = Math.abs(Math.sin(F.B.heading - B.pontoon.heading));   // (lying along the pontoon, either way round)
      if (hyp(F.B.x - B.x, F.B.z - B.z) < 6 && Math.abs(F.B.u) < 0.8 && along < 0.35) return F;
    }
    return null;
  }
  function berthNearPlayer(r = 9) {
    let best = null, bd = r;
    for (const B of berthList) { const d = hyp(B.bank.x - player.x, B.bank.z - player.z); if (d < bd && !B.scenery) { bd = d; best = B; } }
    return best;
  }
  // the gate on the pontoon's side of the ferry (local x sign)
  function gateSide(F, B) { const l = worldToLocal(F, B.pontoon.x, B.pontoon.z); return l.lx >= 0 ? 1 : -1; }
  function boardAt(F, B) {
    const sd = gateSide(F, B), deckTop = terminals.userData.deckTop;
    const S = SP(F), gate = localToWorld(F, sd * S.gateX, S.gates[0][1]), inside = localToWorld(F, sd * S.insideX, S.gates[0][1]);
    const pg = { x: gate.x - B.nx * 1.6, z: gate.z - B.nz * 1.6 };   // (on the pontoon, abeam of the gate)
    const g = B.gangway;
    startTween([[player.x, player.y, player.z], [g.x0, gy(g.x0, g.z0), g.z0], [g.x1, deckTop, g.z1], [pg.x, deckTop, pg.z], [gate.x, gate.y, gate.z], [inside.x, inside.y, inside.z]],
      { F, lx: sd * S.insideX, lz: S.gates[0][1] });
    P.F = F; player.onFerry = F;
    // the skipper waits for you
    if (F.mode === 'ai' && F.state === 'dwell') F.depT = Math.max(F.depT, svc.now + 6);
    stats.boardings++;
    if (F.mode === 'ai') say(pick([`You walk down the gangway and onto the ${boatName(F)}.`, 'Tap on, tap off — you stroll aboard.', 'Aboard. Mind the gap.']), 2.2, false);
    if (F.mode === 'ai' && F.passengers > 0 && Math.random() < 0.5) later(2.5, () => { if (P.F === F && F.mode === 'ai') sayOn('board', F); });
  }
  function stepOffAt(F, B) {
    const sd = gateSide(F, B), deckTop = terminals.userData.deckTop;
    const S = SP(F), here = localToWorld(F, P.lx, P.lz), inside = localToWorld(F, sd * S.insideX, S.gates[0][1]), gate = localToWorld(F, sd * S.gateX, S.gates[0][1]);
    const g = B.gangway;
    startTween([[here.x, here.y, here.z], [inside.x, inside.y, inside.z], [gate.x, gate.y, gate.z], [gate.x - B.nx * 1.6, deckTop, gate.z - B.nz * 1.6], [g.x1, deckTop, g.z1], [g.x0, gy(g.x0, g.z0), g.z0], [g.x0 - B.nx * 1.5, gy(g.x0 - B.nx * 1.5, g.z0 - B.nz * 1.5), g.z0 - B.nz * 1.5]], null);
    stats.stepOffs++;
    leftAboard(F);
  }
  // you walk off a stolen ferry that still has passengers aboard: they have something to say about it
  function leftAboard(F) { if (F.mode !== 'ai' && F.passengers > 0) sayOn('stepoff', F); }
  // somewhere to step off onto beside the hull (a bank, steps, a seawall), not at a berth
  function landBeside(F) {
    const Q = water()?.Q; if (!Q) return null;
    let best = null, bd = 1e9;
    for (const sd of [1, -1]) for (let lz = SP(F).stepZ[0]; lz <= SP(F).stepZ[1]; lz += 2.5) {
      const p = localToWorld(F, sd * (HW(F) / 2 + 0.6), lz);
      const to = Q.climbOut(p.x, p.z, 3.2);
      if (!to || (W.playable && !W.playable(to.x, to.z))) continue;
      const d = hyp(to.x - player.x, to.z - player.z);
      if (d < bd) { bd = d; best = { x: to.x, z: to.z, y: to.y, sd, lz }; }
    }
    return best;
  }
  function stepOffLand(F, L) {
    const S = SP(F), here = localToWorld(F, P.lx, P.lz), edge = localToWorld(F, L.sd * S.stepX, Math.max(S.stepZ[0], Math.min(S.stepZ[1], L.lz)));
    startTween([[here.x, here.y, here.z], [edge.x, edge.y, edge.z], [L.x, L.y, L.z]], null, 2.8);
    stats.stepOffs++;
    leftAboard(F);
  }
  function berthBeside(F) {
    for (const B of berthList) if (hyp(F.B.x - B.x, F.B.z - B.z) < 9 && Math.abs(F.B.u) < 1.2) return B;
    return null;
  }
  function tryStepOff() {
    const F = P.F;
    if (Math.abs(F.B.u) > 1.6) return false;
    const B = berthBeside(F);
    if (B) {
      if (B.scenery) { say(`${B.name} is off limits — the other side of the river is where the action is.`, 2.2, false); return true; }
      stepOffAt(F, B); return true;
    }
    const L = landBeside(F);
    if (L) { stepOffLand(F, L); return true; }
    return false;
  }
  // from the water: swimming, or on a jet ski, beside a hull
  function hullNear(x, z, pad) {
    for (const F of svc.ferries) {
      const l = worldToLocal(F, x, z);
      if (Math.abs(l.lz) < HL(F) / 2 + pad && Math.abs(l.lx) < HW(F) / 2 + pad) return F;
    }
    return null;
  }
  function climbAboard(F) {
    const wt = water(); wt?.leave?.();
    const l = worldToLocal(F, player.x, player.z);
    // up the swim step at the stern, or over the side onto whichever deck is nearest
    const S = SP(F);
    let lz = Math.max(S.sternZ - 0.4, Math.min(S.stepZ[1], l.lz)), lx = Math.sign(l.lx || 1) * (S.insideX - 0.2);
    if (lz > S.glass[0] - 0.1 && lz < S.glass[1]) lz = lz < 0 ? S.glass[0] - 0.7 : S.gates[0][1];   // (the saloon is glass all down the sides)
    const tgt = localToWorld(F, lx, lz), rail = localToWorld(F, Math.sign(lx) * (HW(F) / 2 + 0.15), lz);
    startTween([[player.x, RIVER_Y - 0.6, player.z], [rail.x, RIVER_Y + 0.4, rail.z], [rail.x, tgt.y + 0.3, rail.z], [tgt.x, tgt.y, tgt.z]], { F, lx, lz }, 1.8);
    P.F = F; player.onFerry = F;
    stats.climbs++;
    say(F.mode === 'ai' ? `You haul yourself up onto the ${boatName(F)}. Nobody asks for a ticket.` : 'You clamber back aboard.', 2.2, false);
    ctx.splash?.(player.x, RIVER_Y, player.z, 2);
  }

  // ---------------------------------------------------------------- the helm (the hijack)
  function takeHelm() {
    const F = P.F;
    if (F.mode === 'ai') hijack(F);
    else if (F.mode === 'drift') { svc.take(F); say('You take the helm. She\'s still yours.', 2, false); }
    P.mode = 'helm'; P.input.throttle = 0; P.input.steer = 0;
    say('W/S throttle (S: astern) · A/D steer · H horn · E leave the helm', 3.2, false);
  }
  function hijack(F) {
    const berthed = F.state === 'dwell' && F.at;
    const at = F.at;
    svc.take(F);
    stats.hijacks++;
    const cr = ctx.crime?.();
    if (cr?.crime) { const S = cr.S || { wanted: 0, heat: 0 }; cr.crime('ferry theft', Math.max(2, S.wanted + 2 - S.heat)); }
    // the skipper: off down the gangway at a berth, else shoved over the side of the wheelhouse
    const sk = SKIPPER_LOOK();
    sayOn('skipper_hijack', F, { female: sk.female, secs: 3 });
    const sd = Math.random() < 0.5 ? 1 : -1;
    const H = SP(F).helm, wh = localToWorld(F, sd * 1.4, H[2], H[1]);
    if (berthed && !at.scenery) {
      runner(sk, wh.x, wh.z, gy(at.bank.x, at.bank.z), at, 0.2, true);
      later(2.4, () => sayAt('skipper_ashore', at.gangway.x0, at.gangway.z0, { female: sk.female, key: 'ferry:skipper' }));
    } else overboard(sk, F, sd * 1.7, H[2], H[1], 0.15, true);
    // the passengers: a berth empties; under way a few go over the side and swim for it, the rest scream
    const n = F.passengers | 0;
    if (berthed && !at.scenery) {
      const k = Math.min(4, n);
      for (let i = 0; i < k; i++) runner(randomLook(crowdCtx(at.bank.x, at.bank.z)), at.gangway.x1 + rnd(-1, 1), at.gangway.z1 + rnd(-1, 1), gy(at.bank.x, at.bank.z), at, 0.5 + i * 0.4, false);
      F.passengers = 0;
      if (k) later(0.6, () => sayAt('hijack_berth', at.gangway.x1, at.gangway.z1));
    } else {
      const k = Math.min(3, Math.max(n ? 1 : 0, Math.round(n * 0.12)));
      for (let i = 0; i < k; i++) {
        const s2 = i % 2 ? 1 : -1, look = randomLook(crowdCtx(F.B.x, F.B.z));
        overboard(look, F, s2 * (HW(F) / 2 - 0.45), SP(F).sternZ + 3 - i * 1.0, SP(F).deckY, 0.9 + i * 0.7, false);
        if (i === 0) later(0.7, () => sayOn('jump', F, { female: !!look.female, key: 'ferry:jumper' }));   // (the first one over, as they go)
      }
      F.passengers = Math.max(0, n - k);
      if (F.passengers) {
        later(1.6, () => { if (F.passengers) sayOn('hijack_aboard', F); });
        later(4.5, () => { if (F.passengers && F.mode === 'player') sayOn('hijack_react', F); });
      }
    }
    for (let i = 0; i < 3; i++) later(0.2 + i * 0.45, () => scream(ctx.sfx, F.B.x + rnd(-4, 4), F.B.z + rnd(-6, 6)));
    P.radioT = 3.2; P.aboardT = 10;
    setFerrySign(F.mesh, 'NOT IN SERVICE');
  }
  function leaveHelm() {
    const F = P.F;
    if (Math.abs(F.B.u) < 1.8) {
      const B = berthBeside(F);
      if (B && !B.scenery) { P.mode = 'deck'; P.lx = 0; P.lz = 4.4; stepOffAt(F, B); return; }
      const L = landBeside(F);
      if (L) { P.mode = 'deck'; P.lx = 0; P.lz = 4.4; stepOffLand(F, L); return; }
    }
    P.mode = 'deck'; P.lx = 0; P.lz = 4.0; P.lh = Math.PI; P.input.throttle = 0; P.input.steer = 0;
    say('You leave the helm. She carries her way and drifts. (E at the front of the saloon to take it back.)', 2.6, false);
    leftAboard(F);
  }

  // ---------------------------------------------------------------- E
  function interact() {
    if (P.F) {
      if (P.mode === 'tween') return true;
      if (P.mode === 'helm') { leaveHelm(); return true; }
      if (nearHelm()) { takeHelm(); return true; }
      if (tryStepOff()) return true;
      say(Math.abs(P.F.B.u) > 1.6 ? 'She\'s under way — wait till she\'s alongside, or Space at the rail to jump.' : 'Nowhere to step off here. The helm is up front (E at the front of the saloon).', 2.4, false);
      return true;
    }
    const wt = water();
    if (wt && (wt.mode === 'swim' || wt.mode === 'jetski')) {
      const F = hullNear(player.x, player.z, wt.mode === 'jetski' ? 3.2 : 2.4);
      if (F && Math.abs(F.B.u) < 3.5) { climbAboard(F); return true; }
      return false;
    }
    if (wt?.active || player.driving || player.riding || player.down > 0) return false;
    const B = berthNearPlayer(9);
    if (B) {
      const F = ferryAtBerth(B);
      if (F) { boardAt(F, B); return true; }
    }
    return false;
  }
  function hornKey() {
    if (!(P.F && P.mode === 'helm')) return false;
    horn(P.F, 1.3);
    if (P.F.passengers > 0 && Math.random() < 0.33 && clock > (P.hornLineT || 0)) { P.hornLineT = clock + 8; const F = P.F; later(0.9, () => sayOn('horn', F)); }
    return true;
  }
  /** a line from the passengers aboard the ferry you're driving (src/river: you ran down a kayak) -> the line or null */
  function passengersSay(bank) { const F = P.F; return F && F.mode === 'player' && F.passengers > 0 ? sayOn(bank, F) : null; }

  // ---------------------------------------------------------------- people overboard / running off
  const people = [];
  function overboard(look, F, lx, lz, ly, delay, skipper) {
    if (people.length > 7) return;
    const w = localToWorld(F, lx, lz, ly), out = Math.sign(lx) || 1;
    const c = Math.cos(F.B.heading), s = Math.sin(F.B.heading);
    const vx = out * c * 2.6 + Math.sin(F.B.heading) * F.B.u * 0.6, vz = -out * s * 2.6 + Math.cos(F.B.heading) * F.B.u * 0.6;
    people.push({ kind: skipper ? 'skipper' : 'passenger', look, x: w.x, y: w.y, z: w.z, vx, vy: 3.2, vz, mode: 'fall', delay, t: 0, h: null, rig: null, pose: null, stroke: Math.random() * 3, to: null, female: look.female });
    stats.overboard++;
  }
  function runner(look, x, z, y, B, delay, skipper) {
    if (people.length > 9) return;
    const ax = -B.nx, az = -B.nz;   // up the gangway and away from the river
    people.push({ kind: skipper ? 'skipper' : 'passenger', look, x, y, z, mode: 'run', path: [[B.gangway.x1, B.gangway.z1], [B.gangway.x0, B.gangway.z0], [B.gangway.x0 + ax * 12 + rnd(-6, 6), B.gangway.z0 + az * 12 + rnd(-6, 6)]], pi: 0, delay, t: 0, h: null, female: look.female, runSpeed: rnd(4.6, 6.2) });
  }
  function spawnHuman(p) {
    p.h = new Human(p.look, undefined, false);
    p.h.setPos(p.x, p.y, p.z, 0);
    scene.add(p.h.root);
    scream(ctx.sfx, p.x, p.z, p.female);
  }
  function updatePeople(dt) {
    const Q = water()?.Q;
    for (let i = people.length - 1; i >= 0; i--) {
      const p = people[i];
      if (p.delay > 0) { p.delay -= dt; if (p.delay > 0) continue; spawnHuman(p); }
      p.t += dt;
      if (p.mode === 'fall') {
        p.vy -= 13 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        p.h.setPos(p.x, p.y, p.z, Math.atan2(p.vx, p.vz)); p.h.update(dt, 0, 'walk');
        if (p.h.body) p.h.body.rotation.x = Math.min(1.2, p.t * 1.5);
        if (p.y <= RIVER_Y - 0.3) {
          ctx.splash?.(p.x, RIVER_Y, p.z, 5);
          water()?.fx?.addFoam(p.x, RIVER_Y + 0.03, p.z, 0.4, 2.6, 2.2, 0.6);
          p.mode = 'swim'; p.y = RIVER_Y - 1.05; p.t = 0;
          if (p.h.body) p.h.body.rotation.set(0, 0, 0);
          p.rig = new WaterRig(p.h); p.pose = newPose();
          const e = Q?.nearestExit(p.x, p.z, 260); p.to = e ? { x: e.x, z: e.z, y: e.y } : null;
          if (p.kind === 'skipper' && hyp(p.x - player.x, p.z - player.z) < 60) later(0.9, () => waterSay(ctx, 'skipper_water', { follow: () => ({ x: p.x, z: p.z }), female: !!p.female, key: 'ferry:skipper' }));
        }
        continue;
      }
      if (p.mode === 'swim') {
        let hx = 0, hz = 0;
        if (p.to) { const dx = p.to.x - p.x, dz = p.to.z - p.z, d = hyp(dx, dz); if (d < 1.3) { p.mode = 'climb'; p.t = 0; p.c0 = { x: p.x, z: p.z, y: p.y }; continue; } hx = dx / d; hz = dz / d; }
        const sp = 1.35;
        const nx = p.x + hx * sp * dt, nz = p.z + hz * sp * dt;
        if (!Q || Q.kindAt(nx, nz) === 'river' || hyp(nx - (p.to?.x ?? nx), nz - (p.to?.z ?? nz)) < 2.5) { p.x = nx; p.z = nz; }
        p.stroke += dt * 1.1;
        p.h.setPos(p.x, RIVER_Y - 1.05 + Math.sin(p.t * 2.2) * 0.04, p.z, Math.atan2(hx || 0.01, hz || 1)); p.h.update(dt, 0, 'walk');
        if (p.rig?.ok) { freestyle(p.pose, p.stroke, 1); p.rig.pose(p.pose); }
        if ((p.foamT = (p.foamT || 0) - dt) <= 0) { p.foamT = 0.35; water()?.fx?.addFoam(p.x, RIVER_Y + 0.02, p.z, 0.25, 1.1, 1.6, 0.3); }
        if (p.t > 70 || !p.to) remove(i);
        continue;
      }
      if (p.mode === 'climb') {
        const k = Math.min(1, p.t / 1.1);
        const x = p.c0.x + (p.to.x - p.c0.x) * k, z = p.c0.z + (p.to.z - p.c0.z) * k, y = p.c0.y + (p.to.y - p.c0.y) * Math.min(1, k * 1.4);
        p.h.setPos(x, y, z, Math.atan2(p.to.x - p.c0.x, p.to.z - p.c0.z)); p.h.update(dt, 0, 'walk');
        if (k >= 1) {
          p.rig?.release(); p.x = x; p.z = z; p.y = y; p.mode = 'run'; p.t = 0; p.runSpeed = rnd(4, 5.5);
          const n = water()?.Q ? landAway(p.x, p.z) : [p.x + 10, p.z]; p.path = [n]; p.pi = 0;
        }
        continue;
      }
      if (p.mode === 'run') {
        const tgt = p.path[p.pi];
        if (!tgt) { if (p.t > 2) remove(i); continue; }
        const dx = tgt[0] - p.x, dz = tgt[1] - p.z, d = hyp(dx, dz), sp = p.runSpeed || 5;
        if (d < 0.6) { p.pi++; continue; }
        const onRamp = p.pi < 2 && p.path.length === 3;
        const nx = p.x + dx / d * sp * dt, nz = p.z + dz / d * sp * dt;
        if (onRamp || !ctx.walkable || ctx.walkable(nx, nz)) { p.x = nx; p.z = nz; } else { p.pi++; }
        p.y = onRamp ? p.y + (gy(p.x, p.z) - p.y) * Math.min(1, dt * 3) : gy(p.x, p.z);
        p.h.setPos(p.x, p.y, p.z, Math.atan2(dx, dz)); p.h.update(dt, sp, 'walk');
        if ((p.screamT = (p.screamT ?? rnd(1, 2)) - dt) <= 0 && p.t < 5) { p.screamT = rnd(1.4, 2.6); scream(ctx.sfx, p.x, p.z, p.female); }
        if (p.t > 14 || (p.t > 5 && hyp(p.x - player.x, p.z - player.z) > 70)) remove(i);
      }
    }
  }
  function landAway(x, z) {
    // a few metres inland: away from the nearest water
    let best = [x, z], bd = -1;
    for (let k = 0; k < 12; k++) {
      const a = k * Math.PI / 6, px = x + Math.cos(a) * 9, pz = z + Math.sin(a) * 9;
      if (ctx.walkable && !ctx.walkable(px, pz)) continue;
      const d = water()?.Q?.bankDist ? -water().Q.bankDist(px, pz, 10) : 0;
      const sc = (water()?.Q?.kindAt(px, pz) ? -100 : 0) + Math.random();
      if (sc + d * 0 > bd) { bd = sc; best = [px, pz]; }
    }
    return best;
  }
  function remove(i) { const p = people[i]; if (p.h) { p.rig?.release(); p.h.dispose ? p.h.dispose() : scene.remove(p.h.root); } people.splice(i, 1); }

  // ---------------------------------------------------------------- sounds
  function horn(F, dur = 1.1) {
    const s = ctx.sfx; if (!s?.ctx) return;
    const dest = s.at ? s.at(F.B.x, F.B.z, 'horn', dur + 0.6, RIVER_Y + 6) : null;
    if (s.at && !dest) return;
    stats.horns++;
    AudioLog.sfx('CityCat horn', { category: 'Ferries' });
    const t = s.ctx.currentTime;
    // a ship's horn: a low two-note chord with a breathy attack
    for (const [f, v] of [[98, 0.22], [123.5, 0.16], [196, 0.05]]) s.tone(f * 0.97, 'sawtooth', dur, v, t, f, dest);
    s.noise(0.25, 0.05, 700, 'bandpass', t, 1, dest);
  }
  let eng = null;
  function engine(on, u = 0, thr = 0) {
    const s = ctx.sfx, C = s?.ctx; if (!C) return;
    if (!eng) {
      if (!on) return;
      const g = C.createGain(); g.gain.value = 0;
      const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.Q.value = 1.2;
      const a = C.createOscillator(), b = C.createOscillator(); a.type = 'sawtooth'; b.type = 'square';
      const nz = C.createBufferSource(); nz.buffer = s.white; nz.loop = true;
      const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 0.5;
      const ng = C.createGain(); ng.gain.value = 0;
      a.connect(lp); b.connect(lp); nz.connect(bp).connect(ng).connect(g); lp.connect(g); g.connect(s.bus?.vehicles || s.master);
      a.start(); b.start(); nz.start();
      eng = { g, a, b, ng, lp };
    }
    const t = C.currentTime, f = 34 + Math.abs(u) * 2.2 + Math.abs(thr) * 14;
    if (on && !eng.on) AudioLog.play({ kind: 'sfx', key: 'CityCat engine (at the helm)', source: 'synth', category: 'Ferries' });
    eng.on = !!on;
    eng.a.frequency.setTargetAtTime(f, t, 0.3); eng.b.frequency.setTargetAtTime(f * 0.5, t, 0.3);
    eng.lp.frequency.setTargetAtTime(260 + Math.abs(thr) * 300, t, 0.3);
    eng.g.gain.setTargetAtTime(on ? 0.04 + Math.abs(thr) * 0.04 : 0, t, 0.3);
    eng.ng.gain.setTargetAtTime(on ? 0.15 + Math.abs(u) * 0.03 : 0, t, 0.3);   // (the jets' rush)
  }

  // ---------------------------------------------------------------- per step: the river
  const _obs = [], _boxes = [];
  const ext = {
    obstacles: _obs, boxes: pontoons,
    playerAway: F => !onFerry(F) && hyp(F.B.x - player.x, F.B.z - player.z) > 45,
    unseen: F => !onFerry(F) && !inView(F, 190),
  };
  const _frustum = new THREE.Frustum(), _pv = new THREE.Matrix4(), _sph = new THREE.Sphere(new THREE.Vector3(), 14);
  function inView(F, far) {
    const cam = ctx.camera; if (!cam) return false;
    if (hyp(F.B.x - cam.position.x, F.B.z - cam.position.z) > far) return false;
    _pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); _frustum.setFromProjectionMatrix(_pv);
    _sph.center.set(F.B.x, RIVER_Y + 2, F.B.z);
    return _frustum.intersectsSphere(_sph);
  }
  let clock = 0;
  function update(dt) {
    const t0 = performance.now();
    clock += dt;
    for (let i = timers.length - 1; i >= 0; i--) { const tm = timers[i]; tm.t -= dt; if (tm.t <= 0) { timers.splice(i, 1); tm.fn(); } }
    hookTraffic();
    if (room) { updateRoom(dt); stats.ms = stats.ms * 0.98 + (performance.now() - t0) * 0.02; return; }   // (online: the room runs the service)
    const wt = water();
    // the others on the water: jet skis (moored or ridden), you swimming
    _obs.length = 0;
    // (a ski moored against the bank is part of the bank to a skipper; one left out in the river is in the way)
    for (const J of wt?.skis || []) if (J.rider || net.clear(J.x, J.z) > 4.5) _obs.push({ x: J.x, z: J.z, r: 1.8, kind: J.rider ? 'jetski_you' : 'jetski', ref: J });
    if (wt && (wt.mode === 'swim' || wt.mode === 'dive' || wt.mode === 'bitten')) _obs.push({ x: player.x, z: player.z, r: 1.2, kind: 'swimmer' });
    const ev = svc.step(dt, ext);
    for (const e of ev) onEvent(e);
    // ---- your ferry (and one you've left with the jets idle while you're still aboard)
    for (const F of svc.ferries) {
      if (F.mode !== 'player') continue;
      const helm = onFerry(F) && P.mode === 'helm';
      const input = helm ? P.input : IDLE;
      _boxes.length = 0;
      for (const b of pontoons) _boxes.push(b);
      for (const O of svc.ferries) if (O !== F) _boxes.push({ x: O.B.x, z: O.B.z, heading: O.B.heading, len: HL(O), wid: HW(O), kind: 'ferry', ref: null, F: O });
      for (const J of wt?.skis || []) if (!J.rider) _boxes.push({ x: J.x, z: J.z, heading: J.heading, len: 3.2, wid: 1.2, kind: 'jetski', mass: 0.4, ref: J });
      police.boxes(_boxes);                               // (every Water Police launch on the river)
      const evs = stepBoat(F.B, dt, input, { open: net.open, boxes: _boxes, blocked: (x, z) => world.col.pointBlocked(x, RIVER_Y + 0.4, z) && !pontoons.some(b => hyp(b.x - x, b.z - z) < 12) });
      for (const e of evs) bump(F, e);
      F.x = F.B.x; F.z = F.B.z; F.heading = F.yaw = F.B.heading; F.u = F.B.u; F.v = Math.abs(F.B.u);
      F.thrustFx = input.throttle < -0.1 && F.B.u > 0.5 ? -1 : Math.abs(F.B.thr);
    }
    // ---- wakes on the water and on the other boats; you in the water near a hull
    for (const F of svc.ferries) {
      const d = hyp(F.B.x - player.x, F.B.z - player.z);
      if (d < 320 && wt?.fx) wakeFx(F, dt, wt.fx);
      // another ferry's wake under this one: a rock
      if ((F.rockT -= dt) <= 0) {
        F.rockT = 0.25;
        for (const O of svc.ferries) {
          if (O === F || O.v < 3) continue;
          const k = inWake(O, F.B.x, F.B.z);
          if (k > 0.1) { rockBoat(F.B, k * 0.8, Math.random() < 0.5 ? 1 : -1); break; }
        }
      }
    }
    swimmerContact(wt);
    police.update(dt, P.F && P.F.mode === 'player' ? P.F : null);
    updatePeople(dt);
    // ---- the boats: pose, sign, LOD
    const cx = ctx.camera?.position.x ?? player.x, cz = ctx.camera?.position.z ?? player.z;
    poseBoats(cx, cz);
    terminals.visible = true;
    riders.update(svc.ferries, cx, cz);
    placePlayer(dt);
    // ---- you at the helm: the engine, the passengers' complaints, the police radio
    const helmF = P.F && P.mode === 'helm' ? P.F : null;
    engine(!!helmF, helmF ? helmF.B.u : 0, helmF ? P.input.throttle : 0);
    if (P.radioT > 0 && (P.radioT -= dt) <= 0) {
      const L = waterSay(ctx, 'radio_hijack', { secs: 4.5 });
      if (L) ctx.radio?.()?.scannerEvent?.(`${L.who}: "${L.text}"`);
    }
    if (helmF && helmF.passengers > 0) {
      const u = Math.abs(helmF.B.u);
      // what the passengers say: the police on your tail, flat out (~80 km/h and up), or just being on a stolen ferry
      if ((P.aboardT -= dt) <= 0) {
        P.aboardT = rnd(11, 19);
        const cops = (police.launches || []).some(L => L.on && hyp(L.x - helmF.B.x, L.z - helmF.B.z) < 160);
        sayOn(cops && Math.random() < 0.6 ? 'aboard_police' : u > 22 ? 'aboard_fast' : 'aboard', helmF);
      }
      // brought to a stop after a fast run: relief (once a stop)
      if (u > 8) P.ranFast = true;
      else if (P.ranFast && u < 0.8) { P.ranFast = false; later(1.2, () => { if (helmF.passengers > 0 && Math.abs(helmF.B.u) < 1.5) sayOn('stopped', helmF); }); }
    }
    stats.ms = stats.ms * 0.98 + (performance.now() - t0) * 0.02;
  }
  function poseBoats(cx, cz) {
    for (const F of svc.ferries) {
      const m = F.mesh, B = F.B, bob = Math.sin(clock * 1.1 + F.bob) * 0.04;
      const dc = Math.abs(B.x - cx) + Math.abs(B.z - cz);
      m.visible = dc < 1500 && (!room || !!F.net);
      if (!m.visible) continue;
      m.position.set(B.x, RIVER_Y + B.heave + bob - 0.02, B.z);
      m.rotation.set(B.pitch + Math.sin(clock * 0.8 + F.bob) * 0.006, B.heading, B.roll + Math.sin(clock * 0.65 + F.bob * 1.3) * 0.008, 'YXZ');
      // (the Atlas model, once loaded, replaces the procedural near model - never under your feet: src/ferry/model.js)
      if (!m.userData.glb && m.userData.kind === 'citycat' && !onFerry(F)) useFerryGLB(m);
      if (m.userData.burnt && m.userData.burntNear !== m.userData.near) burnLook(F, true);   // (its Atlas model came while it was burnt)
      setFerryLOD(m, !onFerry(F) && dc > 190);
      const nx = room ? F.netNext : F.at ? svc.nextStopAfter(F, F.at) : null;
      const sign = F.mode === 'ai' ? (F.state === 'leg' && F.target ? F.target.name.toUpperCase() : nx ? nx.name.toUpperCase() : 'CITYCAT') : 'NOT IN SERVICE';
      if (!m.userData.burnt) setFerrySign(m, sign);
    }
  }

  // ---------------------------------------------------------------- online: the room's CityCats (src/sim/ferry.js)
  // The room runs the service (server/ferries.mjs: the same net, skippers and timetable as here); this screen's own
  // service stops and its boats are posed on the room's, each frame between the room's samples (main.js present: not the
  // tween layer). A room boat takes a local boat of its kind (BOATS) for its mesh; the rest are hidden and moved off the
  // map (nothing on the water meets them). Nobody takes the helm online: the hijack stays solo.
  let room = null;                   // { ferries() -> Map id -> entry, board(id), seat() -> { id, seat } | null, now() }
  const netMap = new Map();          // room id -> local boat
  const berthAt = i => (i === 255 ? null : net.berths[berthName(i)] || null);
  const park = F => { if (F.mesh.userData.burnt) burnLook(F, false); F.net = null; F.mesh.visible = false; F.B.x = F.B.z = 1e6; F.B.u = F.B.r = 0; F.v = 0; F.x = F.z = 1e6; F.netTaken = 0; };
  function setRoom(src) {
    if (src === room) return;
    if (src) {
      reset();
      room = src; netMap.clear();
      for (const F of svc.ferries) park(F);
      stats.room = (stats.room || 0) + 1;
      return;
    }
    // back to solo: every boat back in service at a free berth of its line (svc.tow), the timetable from now
    room = null; netMap.clear();
    for (const F of svc.ferries) { park(F); F.claim = null; F.segs = null; F.target = null; F.at = null; }
    for (const F of svc.ferries) { svc.tow(F); F.mesh.visible = true; F.netNext = null; }
  }
  /** the room's boats onto the local ones (newest drawn pose: online.present sampled them this frame) */
  function syncRoom() {
    const M = room.ferries();
    for (const [id, F] of netMap) if (!M.has(id)) { netMap.delete(id); park(F); }
    for (const e of M.values()) {
      let F = netMap.get(e.id);
      if (!F) {
        const kind = BOATS[e.boat] || 'citycat';
        F = svc.ferries.find(G => !G.net && (G.mesh.userData.kind || 'citycat') === kind);
        if (!F) continue;
        netMap.set(e.id, F); F.net = e;
      }
      if (!e.n || !(e.pose.x === e.pose.x)) continue;
      if (!!e.burnt !== !!F.mesh.userData.burnt) burnChange(F, e);
      const P = e.pose, B = F.B;
      B.x = P.x; B.z = P.z; B.heading = P.heading; B.u = P.u; B.pitch = P.pitch; B.roll = P.roll; B.heave = P.heave; B.r = 0;
      F.x = B.x; F.z = B.z; F.heading = F.yaw = B.heading; F.u = B.u; F.v = Math.abs(B.u);
      F.mode = e.burnt ? 'burnt' : 'ai'; F.state = e.burnt ? 'burnt' : e.dwell ? 'dwell' : 'leg'; F.at = e.dwell ? berthAt(e.at) : null; F.netNext = berthAt(e.next); F.target = e.dwell ? null : F.netNext;
      F.passengers = e.pax; F.netTaken = e.taken; F.thrustFx = Math.min(1, F.v / 6);
    }
  }
  // ---------------------------------------------------------------- a burnt boat (the room's word: src/sim/ferry.js FFLAG.burnt, server/rpg.mjs burnBoat)
  // Charred: each of its materials has a twin the same in every way but the colour, so the twin shares the program already compiled (same parameters, same cache key: nothing compiles at the moment of the hit - tools/perf/rpg_boats_two.mjs counts them);
  // the glass, the lamps, the sign and the lettering are gone. The fire is the damage's one particle pool and its one light. Nothing here is drawn or kept that wasn't there: no new models.
  const CHAR = new WeakMap();
  function charred(m) {
    let c = CHAR.get(m);
    if (!c) { c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; if (c.color) c.color.setHex(m.map ? 0x241f1c : 0x171412); if ('emissive' in c && c.emissive) c.emissive.setHex(0); CHAR.set(m, c); }
    return c;
  }
  function burnLook(F, on) {
    const u = F.mesh.userData; u.burnt = on; u.burntNear = on ? u.near : null;
    for (const g of [u.near, u.far]) g?.traverse?.(o => {
      if (!o.isMesh) return;
      const body = o === u.body || /_body$|_far$/.test(o.name);
      if (on) { if (body) { o.userData.mat0 ||= o.material; o.material = charred(o.userData.mat0); } else { o.userData.vis0 = o.visible; o.visible = false; } }
      else if (body) { if (o.userData.mat0) { o.material = o.userData.mat0; o.userData.mat0 = null; } } else { o.visible = o.userData.vis0 ?? true; }
    });
  }
  /** the boat's burnt flag changed. Fresh (it has just gone up): those aboard go over the side, a few seen in the water near it - the same ones on every screen (the sitters' looks: the room's seed) */
  function burnChange(F, e) {
    const was = F.passengers | 0;
    burnLook(F, !!e.burnt);
    F.burnT = 0; F.crackT = 0; F.burnN = 0; F.smokeN = 0;
    if (!e.burnt) return;
    stats.burnt = (stats.burnt || 0) + 1;
    F.netPax = was;
    const age = e.secs + (room.now() - e.secsAt), d = hyp(F.B.x - (ctx.camera?.position.x ?? player.x), F.B.z - (ctx.camera?.position.z ?? player.z));
    if (age > 3 || d > 130 || !was) return;
    const looks = riders.looksOf?.(F); if (!looks?.length) return;
    const n = Math.min(ctx.phone ? 2 : 3, Math.ceil(was * 0.12)), S = SP(F);
    for (let i = 0; i < n; i++) overboard(looks[i % looks.length], F, (i % 2 ? 1 : -1) * (HW(F) / 2 - 0.45), S.sternZ + 3 - i, S.deckY, 0.25 + i * 0.5, false);
    stats.burntOver = (stats.burntOver || 0) + n;
  }
  /** a step's fire and smoke on a burnt boat in sight: three seats of fire along the hull for fireS, then a thin smoke (by the room's clock: a late joiner's is as old as it is) */
  function burnFx(F, dt) {
    const e = F.net, vd = ctx.damage?.(), fx = vd?.fx; if (!e || !fx) return;
    const B = F.B, d = hyp(B.x - (ctx.camera?.position.x ?? player.x), B.z - (ctx.camera?.position.z ?? player.z));
    if (d > 320) return;
    const age = e.secs + (room.now() - e.secsAt), flames = age < BOAT_BURNT.fireS, L = HL(F), W_ = HW(F), c = Math.cos(B.heading), s = Math.sin(B.heading);
    if (flames && d < 90) { vd.fireAt?.(B.x, RIVER_Y + 3, B.z); if ((F.crackT -= dt) <= 0) { F.crackT = rnd(0.3, 0.6); vd.crackle?.(B.x, B.z); } }
    if ((F.burnT -= dt) > 0) return;
    const fade = flames ? Math.max(0.45, 1 - age / BOAT_BURNT.fireS) : 0, lite = ctx.phone ? 2 : 1;
    F.burnT = flames ? 0.05 * lite : 0.4;
    for (let k = 0; k < 3; k++) {
      const lz = (k - 1) * L * 0.3 + rnd(-1, 1), lx = rnd(-W_, W_) * 0.28, x = B.x + lx * c + lz * s, z = B.z - lx * s + lz * c, y = RIVER_Y + B.heave + 1.5 + rnd(0, 1.4);
      if (flames) { for (let q = 0; q < 2; q++) fx.emit(x + rnd(-0.8, 0.8), y, z + rnd(-0.8, 0.8), rnd(-0.4, 0.4), rnd(2, 4.2), rnd(-0.4, 0.4), rnd(0.4, 0.85), rnd(1.5, 2.5) * (0.6 + fade), 0.25, 1, rnd(0.35, 0.62), 0.08, 1, 1, -0.8, 0.6); F.burnN += 2; }
      if (!flames && k !== 1) continue;
      if (!flames || Math.random() < 0.5) { const g = flames ? rnd(0.03, 0.07) : rnd(0.1, 0.18); fx.emit(x, y + 1.2, z, rnd(-0.3, 0.3) + 0.3, rnd(2, 3.2), rnd(-0.3, 0.3), rnd(3.5, 5.5), rnd(1.4, 2), rnd(5, 8), g, g, g, flames ? 0.72 : 0.38, 0, -0.3, 0.3); F.smokeN++; }
    }
  }
  /** per tick online: the river round the room's boats (wakes, a swimmer against a hull, the police launches, people overboard) */
  function updateRoom(dt) {
    syncRoom();
    const wt = water();
    for (const F of svc.ferries) if (F.net) { if (F.mesh.userData.burnt) burnFx(F, dt); if (hyp(F.B.x - player.x, F.B.z - player.z) < 320 && wt?.fx) wakeFx(F, dt, wt.fx); }
    swimmerContact(wt);
    police.update(dt, null);
    updatePeople(dt);
  }
  /** each frame online (main.js presentFrame, after online.present): the boats where the room's are drawn now */
  function present() {
    if (!room) return;
    syncRoom();
    const cx = ctx.camera?.position.x ?? player.x, cz = ctx.camera?.position.z ?? player.z;
    poseBoats(cx, cz);
    riders.update(svc.ferries, cx, cz);
  }
  const secsLeft = e => Math.max(0, e.secs - (room.now() - e.secsAt));
  const lineName = e => FERRY_LINES[e.line]?.name || 'CityCat';
  /** E online: walk aboard the room's boat lying alongside the terminal you're at (the room says yes or why not) */
  function interactOnline() {
    if (!room || room.seat()) return false;
    const wt = water();
    if (wt?.active || player.driving || player.riding || player.down > 0) return false;
    const B = berthNearPlayer(9); if (!B) return false;
    const F = ferryAtBerth(B);
    if (F?.net?.burnt) { say(`The ${boatName(F)} is burnt out. Catch the next one.`, 2.2, false); return true; }
    if (!F || !F.net || !F.net.dwell) return false;
    if (F.net.full) { say(`The ${boatName(F)} is full. Catch the next one.`, 2.2, false); return true; }
    room.board(F.net.id);
    say(pick([`You walk down the gangway and onto the ${boatName(F)}.`, 'Tap on, tap off — you stroll aboard.', 'Aboard. Mind the gap.']), 2.2, false);
    stats.boardings++;
    return true;
  }
  function promptOnline() {
    const st = room.seat();
    if (st) {
      const F = netMap.get(st.id), e = F?.net; if (!e) return '';
      if (e.dwell && F.at && !F.at.scenery) return `E — step off at ${F.at.name}`;
      return `${lineName(e)} to ${F.netNext?.name || '…'}${F.netNext ? ' · due ' + mmss(secsLeft(e)) : ''} · E at the stop to step off`;
    }
    const wt = water();
    if (wt?.active || player.driving || player.riding) return '';
    const B = berthNearPlayer(14); if (!B) return '';
    const F = ferryAtBerth(B), e = F?.net;
    if (e?.burnt) return `The ${boatName(F)} here is burnt out. Catch the next one.`;
    if (e && e.dwell && hyp(B.bank.x - player.x, B.bank.z - player.z) < 9) return e.full ? `The ${lineName(e)} to ${F.netNext?.name || '…'} is full` : `E — board the ${lineName(e)} to ${F.netNext?.name || '…'} (departs in ${mmss(secsLeft(e))})`;
    if (e && e.dwell) return `${lineName(e)} boarding — walk up to the gangway (departs in ${mmss(secsLeft(e))})`;   // (on the pontoon beside it: boarding is from the gangway's top - it said 'on its way' here, E doing nothing)
    // a stop no line the room runs calls at (online runs the CityCat only: the CityHopper and Cross River stops waited forever)
    let served = false; for (const G of netMap.values()) { const st = FERRY_LINES[G.net?.line]?.stops; if (st && st.includes(B.name)) { served = true; break; } }
    if (netMap.size && !served) return `${B.name} — no ferry stops here online yet`;
    let due = Infinity, from = null; for (const G of netMap.values()) if (G.net && G.netNext === B) { if (!G.net.dwell) due = Math.min(due, secsLeft(G.net)); else if (G.at && (!from || secsLeft(G.net) < secsLeft(from.net))) from = G; }
    if (due === Infinity && from) return `${B.name} — next CityCat leaves ${from.at.name} in ${mmss(secsLeft(from.net))}`;   // (the boat for here is still at the stop before)
    return due < Infinity ? `${B.name} — next CityCat due ${mmss(due)}` : `${B.name} — next CityCat on its way`;
  }

  const IDLE = { throttle: 0, steer: 0, boost: false };
  function onEvent(e) {
    const F = e.F, near = hyp(F.B.x - player.x, F.B.z - player.z);
    if (e.kind === 'depart') { stats.departures++; if (near < 260) horn(F, 0.7); }
    else if (e.kind === 'arrive') stats.arrivals++;
    else if (e.kind === 'horn') { if (near < 260) horn(F, 1.2); if (near < 70 && (P.lineT -= 1) < 0) { P.lineT = 3; sayOn('skipper_horn', F); } }
    else if (e.kind === 'hold') stats.holds++;
    else if (e.kind === 'skip') { stats.skips++; if (near < 200) sayOn('skipper_skip', F, { secs: 3.4 }); }
    else if (e.kind === 'relief') { stats.reliefs++; setFerrySign(F.mesh, e.berth.name.toUpperCase()); if (near < 220) say(`A relief skipper takes the CityCat back to ${e.berth.name}.`, 2.6, false); }
    else if (e.kind === 'towed') { stats.tows++; }
  }
  // a bump: the bank, a pontoon, a ferry, a jet ski (sparks, a jolt, a thud)
  function bump(F, e) {
    if (e.kind === 'shove') {
      const J = e.what?.ref; if (J && e.what.kind === 'jetski') { J.vy = Math.max(J.vy || 0, 2 + e.dv * 0.3); J.hy = Math.max(J.hy || 0, 0.01); J.v = 0; J.heading += rnd(-0.6, 0.6); stats.rams++; ctx.splash?.(J.x, RIVER_Y, J.z, 3); }
      return;
    }
    if (e.speed < 0.6) return;
    stats.bumps++;
    const onIt = onFerry(F), k = Math.min(1, e.speed / 6);
    if (onIt) ctx.shake?.(0.15 + k * 0.6);
    const s = ctx.sfx;
    if (s?.ctx) {
      const dest = s.at ? s.at(e.x, e.z, 'sfx', 1.2, RIVER_Y + 1) : null;
      if (!s.at || dest) { const t = s.ctx.currentTime; s.noise(0.35 + k * 0.4, 0.35 + k * 0.5, 160 + k * 120, 'lowpass', t, 0.8, dest); if (e.kind !== 'bank') s.noise(0.25, 0.25 * k, 2200, 'bandpass', t, 1.5, dest); }
    }
    // sparks off a pontoon / a ferry / a seawall at speed
    const vd = ctx.damage?.();
    if (vd?.fx?.emit && e.speed > 1.6 && (F.sparkT = (F.sparkT || 0)) <= clock) {
      F.sparkT = clock + 0.15;
      const n = 6 + Math.min(14, e.speed * 2) | 0;
      for (let i = 0; i < n; i++) vd.fx.emit(e.x, RIVER_Y + 1.1, e.z, e.nx * rnd(1, 4) + rnd(-2, 2), rnd(0.5, 3.5), e.nz * rnd(1, 4) + rnd(-2, 2), rnd(0.25, 0.55), 0.06, 0.03, 1, rnd(0.7, 0.9), 0.35, 1, 1, 9.8, 0.4);
    }
    water()?.fx?.addFoam(e.x, RIVER_Y + 0.03, e.z, 0.5, 2 + e.speed * 0.4, 2, 0.5);
    if (e.kind === 'police') police.hit(e.speed, e.what?.ref);
    if (e.kind === 'ferry' && e.what?.F) { rockBoat(e.what.F.B, Math.min(1, e.speed / 4), 1); if (e.what.F.mode === 'ai' && e.speed > 1) horn(e.what.F, 1.4); }
    if (e.speed > 3 && onIt && (P.lineT -= 1) < 0) {
      P.lineT = 2;
      // passengers aboard scream about what you hit (recorded lines); an empty ferry gets the narration
      const what = { bank: 'ram_bank', pontoon: 'ram_pontoon', ferry: 'ram_ferry', police: 'ram_police' }[e.kind];
      if (F.passengers > 0) sayOn(what && Math.random() < 0.6 ? what : 'ram', F);
      else say(pick(['CRUNCH. That\'ll buff out.', `Forty tonnes of ${boatName(F)} meets the ` + (e.kind === 'pontoon' ? 'pontoon' : e.kind === 'ferry' ? 'other ferry' : e.kind === 'police' ? 'police launch' : 'riverbank') + '.']), 1.8, false);
    }
    if (e.speed > 2.5 && P.F === F) ctx.crime?.()?.crime?.('crash', 0.2);
  }
  // the V of a ferry's wake: how much it lifts a point (0..1)
  function inWake(F, x, z) {
    const fx0 = Math.sin(F.B.heading), fz0 = Math.cos(F.B.heading), dx = x - F.B.x, dz = z - F.B.z;
    const al = dx * fx0 + dz * fz0, la = dx * fz0 - dz * fx0;
    if (al > -12 || al < -110) return 0;
    const arm = 3.5 + (-al - 12) * 0.36, off = Math.abs(Math.abs(la) - arm);
    return off < 2 ? (1 - off / 2) * Math.min(1, F.v / 7) * (1 - (-al - 12) / 110) : 0;
  }
  function wakeFx(F, dt, fx) {
    const B = F.B, v = Math.abs(B.u);
    if ((F.wakeT -= dt) > 0) return;
    F.wakeT = v > 6 ? 0.06 : 0.16;
    const c = Math.cos(B.heading), s = Math.sin(B.heading), hx = Math.sin(B.heading), hz = Math.cos(B.heading);
    const L = (lx, lz) => [B.x + lx * c + lz * s, B.z - lx * s + lz * c];
    if (v > 1.2) {
      const astern = B.u < 0;
      // the wake off each hull's stern / bow wave either side of each bow
      for (const sd of [1, -1]) {
        const [sx, sz] = L(sd * 2.6, astern ? 12.6 : -12.8);
        // (a band, not rings: water/fx.js trail; each hull's line drifts outward as it ages - the V)
        fx.trail(F, sd > 0 ? 0 : 1, sx, RIVER_Y + 0.03, sz, 0.9, 2.2 + v * 0.1, 3.6 + v * 0.1, Math.min(0.26, 0.1 + v * 0.01), Math.max(1.6, v * 0.08), sd * c * (0.8 + v * 0.05), -sd * s * (0.8 + v * 0.05));
        if (!astern) {
          const [bx, bz] = L(sd * 3.1, 11.0);
          fx.trail(F, sd > 0 ? 2 : 3, bx, RIVER_Y + 0.03, bz, 0.5, 1.2 + v * 0.05, 1.6, Math.min(0.2, 0.06 + v * 0.008), Math.max(1.6, v * 0.08), sd * c * 1.5, -sd * s * 1.5);
        }
      }
      // spray at the bows going hard
      if (v > 9 && !astern) for (const sd of [1, -1]) { const [bx, bz] = L(sd * 2.9, 11.6); for (let i = 0; i < 2; i++) fx.addSpray(bx, RIVER_Y + 0.4, bz, hx * v * 0.3 + sd * c * rnd(1, 3), rnd(1.5, 3.5), hz * v * 0.3 - sd * s * rnd(1, 3), rnd(0.6, 1.2), RIVER_Y, 0.55); }
      // the turbulent wash right behind, between the hulls
      const [mx, mz] = L(0, astern ? 13.4 : -14);
      fx.trail(F, 4, mx, RIVER_Y + 0.03, mz, 1.4, 2.4 + v * 0.08, 2.2 + v * 0.05, Math.min(0.24, 0.1 + v * 0.008), Math.max(1.6, v * 0.08));
    }
    // astern thrust / a pivot: churned water at the jets and the bows
    if (F.thrustFx < -0.2 || (Math.abs(B.r) > 0.05 && v < 1.5)) {
      for (const sd of [1, -1]) { const [jx, jz] = L(sd * 2.6, F.thrustFx < -0.2 ? 9 : -12.8); fx.addFoam(jx + rnd(-0.6, 0.6), RIVER_Y + 0.03, jz + rnd(-0.6, 0.6), 0.4, 1.6, 1.6, 0.4); }
    }
  }
  // you swimming into a hull: pushed clear; a ferry under way runs you down
  function swimmerContact(wt) {
    if (!wt || !(wt.mode === 'swim' || wt.mode === 'dive' || wt.mode === 'jetski')) return;
    const J = wt.mode === 'jetski' ? wt.S?.js : null;
    for (const F of svc.ferries) {
      const x = J ? J.x : player.x, z = J ? J.z : player.z;
      const l = worldToLocal(F, x, z), hw = HW(F) / 2 + (J ? 0.9 : 0.5), hl = HL(F) / 2 + (J ? 1.2 : 0.5);
      if (Math.abs(l.lx) >= hw || Math.abs(l.lz) >= hl) continue;
      const pushX = hw - Math.abs(l.lx), pushZ = hl - Math.abs(l.lz);
      const c = Math.cos(F.B.heading), s = Math.sin(F.B.heading);
      let ox = 0, oz = 0;
      if (pushX < pushZ) ox = Math.sign(l.lx || 1) * (pushX + 0.05); else oz = Math.sign(l.lz || 1) * (pushZ + 0.05);
      const wx = ox * c + oz * s, wz = -ox * s + oz * c;
      if (J) { J.x += wx; J.z += wz; } else { player.x += wx; player.z += wz; }
      if (F.v > 2.5 && !J && (F.hitT || 0) < clock) {
        F.hitT = clock + 1.5;
        ctx.hurtPlayer?.(6 + F.v * 2.5, F.B.x, F.B.z, 'ferry');
        ctx.splash?.(player.x, RIVER_Y, player.z, 4);
        say(pick(['You get a faceful of CityCat hull.', 'Run down by a ferry. Classic.']), 2, false);
      }
    }
  }

  // ---------------------------------------------------------------- the HUD, prompts, the camera
  function hud() {
    if (!P.F || P.mode !== 'helm') return null;
    const F = P.F, kmh = Math.round(Math.abs(F.B.u) * 3.6), kn = Math.round(Math.abs(F.B.u) * 1.944);
    return {
      brand: 'STOLEN · ' + boatName(F), kmh, knots: kn, astern: F.B.u < -0.2,
      sign: F.line.stops.map(b => b.name).join(F.line.pattern === 'loop' ? ' → ' : ' ⇄ '),
      help: `W/S throttle${F.B.u < -0.2 ? ' (ASTERN)' : ''} · A/D steer · ${kn} kn`,
      help2: `H horn · E leave the helm / step off${F.passengers ? ` · ${F.passengers} aboard` : ''}`,
    };
  }
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function prompt() {
    if (room) return promptOnline();
    if (P.F) {
      if (P.mode === 'tween' || P.mode === 'helm') return '';
      if (nearHelm()) return P.F.mode === 'ai' ? `E — take the helm (hijack the ${boatName(P.F)}, +★★)` : 'E — take the helm';
      if (Math.abs(P.F.B.u) < 1.6 && berthBeside(P.F) && !berthBeside(P.F).scenery) return `E — step off at ${berthBeside(P.F).name}`;
      return 'Walk to the front of the saloon for the helm · Space at the rail: over the side';
    }
    const wt = water();
    if (wt && (wt.mode === 'swim' || wt.mode === 'jetski')) { const F = hullNear(player.x, player.z, wt.mode === 'jetski' ? 3.2 : 2.4); return F && Math.abs(F.B.u) < 3.5 ? `E — climb aboard the ${boatName(F)}` : ''; }
    if (wt?.active || player.driving || player.riding) return '';
    const B = berthNearPlayer(14);
    if (!B) return '';
    const F = ferryAtBerth(B);
    if (F && hyp(B.bank.x - player.x, B.bank.z - player.z) < 9) {
      const nx = F.mode === 'ai' && F.at ? svc.nextStopAfter(F, F.at).name : null;
      return nx ? `E — board the ${F.line.name} to ${nx} (departs in ${mmss(Math.max(0, F.depT - svc.now))})` : `E — board the ${boatName(F)}`;
    }
    const bd = svc.board(B.name)[0];
    return bd ? `${B.name} — next ${bd.F.line.name} to ${bd.to}: ${bd.here ? 'boarding' : 'due ' + mmss(bd.eta ?? bd.in)}` : `${B.name} — no service right now`;
  }
  function reset() { police.reset(); if (P.F) leave('reset'); for (let i = people.length - 1; i >= 0; i--) remove(i); }
  function warm(on) {
    police.warm(on);
    riders.warm();
    for (const F of svc.ferries) { F.mesh.visible = true; const u = F.mesh.userData; u.near.visible = true; u.far.visible = on; if (!on) { u.lodFar = null; setFerryLOD(F.mesh, false); } }
    terminals.visible = true;
  }

  // ---------------------------------------------------------------- debug / tests (__game.ferry)
  function debugBoard(name) {
    const B = net.berths[name] || berthList.find(b => b.name.startsWith(name || '')) || berthList[0];
    reset();
    player.x = B.bank.x - B.nx * 1.5; player.z = B.bank.z - B.nz * 1.5; player.y = gy(player.x, player.z);
    P.wx = player.x; P.wz = player.z;
    return B;
  }
  /** put you aboard ferry i (at the front of the saloon); helm: take it (the hijack) */
  function debugAboard(i = 0, helm = false) {
    const F = svc.ferries[i]; if (!F) return null;
    water()?.leave?.();
    board(F, 0, 4.4, 'deck');
    placePlayer(0);
    if (helm) takeHelm();
    return F;
  }
  function debugState() {
    return {
      P: { mode: P.mode, ferry: P.F?.id ?? null, lx: +P.lx.toFixed(2), lz: +P.lz.toFixed(2), input: { ...P.input } },
      ferries: svc.ferries.map(F => ({ id: F.id, line: F.line.id, mode: F.mode, state: F.state, x: +F.B.x.toFixed(1), z: +F.B.z.toFixed(1), h: +F.B.heading.toFixed(3), u: +F.B.u.toFixed(2), at: F.at?.name || null, target: F.target?.name || null, seg: F.segs?.[F.seg]?.tag || null, pax: F.passengers, arrived: F.arrived, skipped: F.skipped, abandonT: +F.abandonT.toFixed(1), depIn: F.state === 'dwell' ? +(F.depT - svc.now).toFixed(1) : null })),
      people: people.map(p => ({ kind: p.kind, mode: p.mode, x: +p.x.toFixed(1), z: +p.z.toFixed(1) })),
      police: police.B.on ? { x: +police.B.x.toFixed(1), z: +police.B.z.toFixed(1), v: +police.B.v.toFixed(1), closeT: +police.B.closeT.toFixed(1), busts: police.B.busts, bumps: police.B.bumps } : null,
      stats: { ...stats },
      room: room ? [...netMap].map(([id, F]) => ({ id, local: F.id, x: +F.B.x.toFixed(1), z: +F.B.z.toFixed(1), state: F.state, at: F.at?.name || null, next: F.netNext?.name || null, visible: F.mesh.visible })) : null,
    };
  }

  return {
    net, svc, stats, people, terminals, pontoons, P, police, riders,
    playerUpdate, interact, update, hud, prompt, hornKey, passengersSay, reset, warm, horn,
    setRoom, present, interactOnline, get room() { return !!room; },
    /** online: the local hull drawing the room's boat id (its mesh: userData.kind 'citycat' | 'kittycat'), or null */
    hullOf: id => netMap.get(id) || null, burnStats: id => { const F = netMap.get(id); return F && F.mesh.userData.burnt ? { flames: F.burnN | 0, smoke: F.smokeN | 0, over: stats.burntOver | 0, netPax: F.netPax | 0 } : null; }, get roomAboard() { return !!(room && room.seat()); },
    get aboard() { return !!P.F; }, get atHelm() { return !!P.F && P.mode === 'helm'; },
    // (the follow camera has no ferry to collide with: at the helm it rides high and well back; on the decks it looks
    //  over the saloon roof - you're seen on the open decks, under the roof in the saloon)
    get camInfo() { return P.F ? (P.mode === 'helm' ? { extra: 15 + Math.min(6, Math.abs(P.F.B.u) * 0.4), lift: 3.2 } : P.lz > 5.4 || P.lz < -10.4 ? { extra: 0.8, lift: 0.4 } : { extra: 3.5, lift: 2.9 }) : null; },   // (open foredeck / stern: close; under a roof: over it)
    debugBoard, debugAboard, debugState, ferryAtBerth, berthBeside, landBeside,
  };
}
