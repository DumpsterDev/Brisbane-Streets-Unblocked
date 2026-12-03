// Eshay packs: 3-6 lads walking the footpaths together, loud, rude and quick to pull knives. Up to three packs, one each
// round the CBD, South Bank and the Valley edge; a pack that's far from you is quietly moved (out of sight, new faces)
// to somewhere near you in its part of town, like the crowd.
//   decisions  src/eshay_brain.js (plain logic, tools/test_eshays.mjs): roam -> taunt -> attack -> leave / scatter
//   the look   src/eshay_kit.js (runtime meshes on the rig: mullet, cap, chain, bum bag, socks, TNs, the knife)
//   here       bodies on the footway graph (RN.pedNet) and in the fight, their eyes (src/senses.js), the police, what
//              they say (agentlink sayLine in their own voices, pre-rendered), stabs, punches, cars, bubbles, the minimap
// main.js: createEshays(ctx) in build(), update(dt) every step, obstacles(list) for the traffic, carHit(ob, car),
// punch(fx, fz) from the player's punch, drawMap(dot), threat() for the Triple Zero prompt, onRespawn().
// Phase 3:
//   hangouts   a pool of AMBIENT groups (2-4 lads) at their spots near you (src/eshay_hangouts.js: the Mall's Maccas
//              and Hungry Jack's, the stations and busways, KGS, Reddacliff Place, the Cultural Forecourt, the Streets
//              Beach lagoon edge...): standing in a loose circle, one squatting, leaning on the wall (under the awning
//              at night), sitting on a ledge or bench (reserved: src/npc/destinations.js), on the phone, passing a vape
//              round, mucking about; now and then they drift off to another spot. Not hostile: swing at one or talk
//              your way into it and it's the pack's usual fight (eshay_brain.js 'hang').
//   five stars the packs near you (and one that comes looking) chase you with the coppers: sprinting, cutting the
//              corner, fanning out either side of your line, round the buildings on the footway graph (steer), a
//              punch or a stab when they catch you, the reaction helper's 24 recorded eshay_chase_5star taunts
//              (src/streetlines.js eshayChase); they give up when you're well clear or in a fast car, and peel off when
//              the stars drop (eshay_brain.js 'chase').
import * as THREE from '../vendor/three/three.module.js';
import { view } from './device.js';   // (the game's size in CSS px: turned on a phone held upright)
import { Human, seatSpots, seatKey, seatPose, SIT } from './people.js';
import { buildHangouts, makeChecks, arrange, occupied, groupSize, isNight, HANGOUT, hangoutId, CLAIM, claimWant, claimDue, claimRefused, claimCalm, packRelayed } from './eshay_hangouts.js';
import { Rng, DOMAIN } from './sim/worldseed.js';
import { worldHours } from './sim/walkers.js';
import { Ragdolls } from './ragdoll.js';
import { GETUP } from './combat.js';
import { perceive, EYE } from './senses.js';
import { PRIO } from './speech.js';
import { StreetLines } from './streetlines.js';
import { carGap } from './agentlink.js';
import { latLonToXZ } from './missions/locate.js';
import * as B from './eshay_brain.js';
import { dressKit, knifeFor, forgetKit, crowdKit, crowdLookOf } from './eshay_kit.js';
import { crossingDecision, safeGap, waitLimit } from './npc/crossing.js';
import { ensureIdentity, recycleIdentity } from './npc/identity.js';
import { AudioLog } from './audiolog.js';
import { ACTIVE, simState, tier as simTier, maxOwed } from './simlod.js';
import { sight } from './sight.js';
import { chaserGroup, putChaser, avoidChasers } from './sim/chasers.js';   // (the chase: everyone after you in one list - the lads part from the officers before they touch)

const pick = a => a[Math.floor(Math.random() * a.length)];
const PEOPLE_MSG = 100;   // (src/sim/net.js MSG_PEOPLE.PEOPLE: a hangout group detached / retired - src/sim/peoplenet.js)
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;
const HIDE = 170;                 // m: beyond this a pack is hidden and not animated
const RECYCLE = 230;              // m: a roaming pack this far from you is moved somewhere near you (out of sight)
const ZONE_R = 380;               // m: how far from its home zone a pack roams
const SPAWN = [95, 165];          // m from you, where a (re)spawned pack appears
// A calm pack nobody can see (hanging about or roaming; every lad culled from view: people.js h.onScreen === false)
// and not near you (`near` m from its centre: well past ESH.notice) steps on every `every`-th step with the time of
// the steps between (at most `max` s): brain, bodies, separation and poses at a third of the cost. Never at five stars,
// in a chase / taunt / fight / scatter, with a lad down, getting up, fleeing, in a ragdoll or held in a chat. Seen
// again, they step at once. (Like the crowd: src/osm/peds.js REST.) on = false: every step (A/B, tests).
export const ESHAY_REST = { on: true, every: 3, max: 0.05, near: 40 };
/** ESHAY_REST: does pack P sit this step out? s = { far: its centre's distance from you (m), five: a five-star chase on,
 *  held: the people in a chat with you (Set), step: the step count, dt } (P.restSeq staggers the packs) */
// With the simulation LOD on (s.sim: phones, src/simlod.js) a calm pack - the same conditions - is also batched by its
// distance from you whether or not it's in view: within ~45-55 m every step as before; out to ~110-130 m 10 times a
// second (5 unseen); beyond, 2.5 (never under 10 in view). Its time is added to its next step, as with ESHAY_REST.
export const ESHAY_SIMLOD = Object.freeze({ activeIn: 45, activeOut: 55, proxyIn: 110, proxyOut: 130, reduced: 0.1, reducedHidden: 0.2, proxy: 0.4, dwell: 1.5, ttc: 3, hiddenNear: 25 });
export function eshayPackRests(P, s) {
  const o = ESHAY_REST;
  if (!o.on || (P.mode !== 'hang' && P.mode !== 'roam') || s.five) return false;
  let seen = false;
  for (const m of P.lads) {
    if (m.state === 'gone') continue;
    if (m.state !== 'ok' || m.h.rag || m.upT > 0 || m.staggerT > 0 || m.windup > 0 || m.pendingLook || (s.held && s.held.has(m))) return false;
    if (m.h.onScreen !== false) seen = true;
  }
  if (s.sim) {
    const st = P.sim || (P.sim = simState());
    const t = simTier(st, s.far, s.dt, ESHAY_SIMLOD, { seen });
    if (t !== ACTIVE) return (P.restDt || 0) + s.dt < maxOwed(t, ESHAY_SIMLOD, seen) - 1e-9;
  }
  if (seen || s.far < o.near) return false;
  if ((s.step + (P.restSeq || 0)) % o.every === 0 || (P.restDt || 0) + s.dt >= o.max) return false;
  return true;
}

export function createEshays(ctx) {
  const { scene, player, W, RN, world, sfx } = ctx;
  const ESH = B.ESH, D = B.createDirector(), R = Math.random;
  const env = { W, col: world.col, decks: world.decks || null };
  const net = RN?.pedNet || null;
  const packs = [], list = [];       // list: every lad (src/cityai.js reads it as its 'esh' people; never reordered)
  let clock = 0, policeT = 0, policeNow = null, unlucky = 0;
  const stats = { spawned: 0, recycled: 0, stabs: 0, landed: 0, knockouts: 0, carHits: 0, scatters: 0, cops: 0, lines: 0,
    hangs: 0, drifts: 0, released: 0, fiveStar: 0, chases: 0, hunts: 0, punches: 0, chaseLines: 0, chaseEnds: 0, routes: 0, unstuck: 0, rests: 0 };

  // ------------------------------------------------------------------ home zones
  const zones = [];
  const inPlay = (x, z) => (W.playable ? W.playable(x, z) : W.inPlay ? W.inPlay(x, z) : true);
  {
    const place = n => { try { return W.place?.(n) || null; } catch { return null; } };
    const cbd = place('Queen Street Mall') || { x: 0, z: 0 };
    zones.push({ name: 'CBD', x: cbd.x, z: cbd.z });
    const sb = place('Streets Beach') || place('South Bank Parklands');
    if (sb) zones.push({ name: 'South Bank', x: sb.x, z: sb.z });
    let [vx, vz] = latLonToXZ(W, -27.4570, 153.0343);          // Fortitude Valley: the edge of the map nearest it
    const pl = W.meta?.play;
    if (pl) { vx = clamp(vx, pl[0] + 70, pl[2] - 70); vz = clamp(vz, pl[1] + 70, pl[3] - 70); }
    zones.push({ name: 'Valley edge', x: vx, z: vz });
  }
  const nearestNode = (x, z) => {
    if (!net) return -1;
    const SG = net.SG, gx = Math.floor(x / SG), gz = Math.floor(z / SG);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= 3 && best < 0; r++)
      for (let i = gx - r; i <= gx + r; i++) for (let j = gz - r; j <= gz + r; j++) {
        const cell = net.grid.get(i + ',' + j); if (!cell) continue;
        for (const k of cell) { const N = net.nodes[k]; if (!N.adj.length) continue; const d = (N.x - x) ** 2 + (N.z - z) ** 2; if (d < bd) { bd = d; best = k; } }
      }
    return best;
  };
  for (const zn of zones) { const k = nearestNode(zn.x, zn.z); if (k >= 0) { zn.x = net.nodes[k].x; zn.z = net.nodes[k].z; } }

  // ------------------------------------------------------------------ the footpath walker (the pack leader's route)
  // (water: the river, the ponds, the Streets Beach lagoon, the fountain - src/osm/data.js isWater)
  const wetAt = (x, z) => (W.isWater ? W.isWater(x, z) : !!W.inLagoon?.(x, z));
  const okFoot = (x, z) => W.walkable(x, z) && !W.isRoad(x, z) && !wetAt(x, z) && inPlay(x, z);
  function placeWalker(wk, k) {
    const N = net.nodes[k], adj = N.adj.filter(ei => !net.edges[ei].cross), ei = pick(adj.length ? adj : N.adj), e = net.edges[ei];
    Object.assign(wk, { edge: ei, from: k, to: e.a === k ? e.b : e.a, t: 0, waiting: false, waitT: 0, ok: true });
    walkerPos(wk);
  }
  function walkerPos(wk) {
    const e = net.edges[wk.edge], A = net.nodes[wk.from], Bn = net.nodes[wk.to], len = e.len || 1, ux = (Bn.x - A.x) / len, uz = (Bn.z - A.z) / len;
    const lat = e.cross ? 0.2 : 0.55;                            // keep left, room for the lads on either side
    let x = A.x + (Bn.x - A.x) * wk.t + uz * lat, z = A.z + (Bn.z - A.z) * wk.t - ux * lat;
    if (!e.cross && (!W.walkable(x, z) || wetAt(x, z))) { x = A.x + (Bn.x - A.x) * wk.t; z = A.z + (Bn.z - A.z) * wk.t; }
    wk.x = x; wk.z = z; wk.heading = Math.atan2(ux, uz); wk.cross = !!e.cross;
  }
  function chooseEdge(wk) {
    const N = net.nodes[wk.to], A = net.nodes[wk.from], ux = N.x - A.x, uz = N.z - A.z, ul = Math.hypot(ux, uz) || 1, zn = wk.zone;
    let tot = 0; const w = [];
    for (const ei of N.adj) {
      const e = net.edges[ei], o = net.nodes[e.a === wk.to ? e.b : e.a];
      if (ei === wk.edge && N.adj.length > 1) { w.push(0); continue; }
      const vx = o.x - N.x, vz = o.z - N.z, vl = Math.hypot(vx, vz) || 1;
      let wt = 0.4 + 2 * Math.max(0, (ux * vx + uz * vz) / (ul * vl));
      if (zn && Math.hypot(o.x - zn.x, o.z - zn.z) > ZONE_R && Math.hypot(o.x - zn.x, o.z - zn.z) > Math.hypot(N.x - zn.x, N.z - zn.z)) wt *= 0.15;   // turn back home
      if (!inPlay(o.x, o.z)) wt = 0;
      w.push(wt); tot += wt;
    }
    let r = R() * tot;
    for (let i = 0; i < w.length; i++) { r -= w[i]; if (r <= 0 && w[i] > 0) return N.adj[i]; }
    return N.adj[0];
  }
  // a safe gap to walk the crossing from wk.from to wk.to (src/npc/crossing.js): every car moved along its path
  function clearToCross(wk, speed) {
    const cars = ctx.traffic?.cars; if (!cars) return true;
    const A = net.nodes[wk.from], Bn = net.nodes[wk.to];
    return safeGap(A.x, A.z, Bn.x, Bn.z, Math.max(1, speed), W.groundY(A.x, A.z), cars, !!net.edges[wk.edge]?.cross?.sig);
  }
  function stepWalker(wk, speed, dt) {
    let e = net.edges[wk.edge];
    if (wk.waiting) {
      wk.waitT += dt;
      const sig = !!e.cross?.sig;
      const allow = sig ? RN.walkState(e.cross.j, e.cross.g, ctx.time?.() ?? clock) === 'G' : true;
      // the pack only steps off on a safe gap; waiting long never makes it safe, it turns them round (crossingDecision)
      const dec = crossingDecision({ alreadyCrossing: false, signalAllowsEntry: allow, hasSafeGap: allow && clearToCross(wk, speed),
        waitedTooLong: wk.waitT > waitLimit(sig, false) });
      if (dec === 'seek_alternative') {
        const k = wk.from; wk.from = wk.to; wk.to = k; wk.t = 1; wk.waiting = false; wk.waitT = 0;   // back the way they came
        e = net.edges[wk.edge];
        walkerPos(wk);
        return false;
      }
      if (dec !== 'enter') return false;
      wk.waiting = false;
    }
    wk.t += speed * dt / (e.len || 1);
    let guard = 0;
    while (wk.t >= 1 && guard++ < 4) {
      const over = (wk.t - 1) * (e.len || 1), next = chooseEdge(wk), ne = net.edges[next];
      wk.from = wk.to; wk.to = ne.a === wk.from ? ne.b : ne.a; wk.edge = next; wk.t = 0;
      if (ne.cross && !(e.cross && e.cross.way === ne.cross.way)) { wk.waiting = true; wk.waitT = 0; e = ne; break; }
      e = ne; wk.t = over / (e.len || 1);
    }
    walkerPos(wk);
    return !wk.waiting;
  }

  // ------------------------------------------------------------------ the lads
  function makeLad(P, i) {
    const m = B.newLad(i);
    const look = B.eshayLook(R, { height: ESH.heights[i % ESH.heights.length] });
    // (with the GPU crowd - phones: src/crowd - he starts in it, no rig or kit built until he's near: crowdKit)
    m.h = new Human(look, look.height, true, ctx.crowd ? { crowd: true } : null);
    m.h.crowdCost = () => !m.h.__eshKit || m.h.__kitLook !== m.h.look;   // (a rig back on him builds his kit: one a frame)
    m.h.onSleep = forgetKit;                                       // (memory: Human.sleep / wake, see SLEEP below)
    m.h.onWake = h => { try { dressKit(h, h.look); } catch (err) { console.warn('eshay kit', err); } const k = knifeFor(h); if (k) k.visible = false; };
    m.h.onCrowd = (h, going) => { try { crowdKit(h, going); } catch (err) { console.warn('eshay kit', err); } };   // (the GPU crowd: src/crowd)
    m.h.root.visible = false;
    m.h.root.rotation.order = 'YXZ';                              // (heading, then a lean back against a wall: pose)
    scene.add(m.h.root);
    Object.assign(m, { pack: P, idx: list.length, kx: 0, kz: 0, stuck: 0, side: 1, speed: 0, bubble: null, bubbleT: 0, voice: B.VOICES[0], key: '', height: look.height });
    list.push(m); P.lads.push(m);
    dress(m, look);
    return m;
  }
  function dress(m, look) {
    // re-dressed for a new pack somewhere else: someone new (src/npc/identity.js), so nothing meant for the old lad reaches him
    if (m.h.look !== look) { m.h.dress?.(look); if (m.npcIdentity) recycleIdentity(m); }
    m.h.crowdLook = crowdLookOf(look);                            // (drawn by the GPU crowd: his cap too - src/crowd)
    ensureIdentity(m, 'esh');
    if (!m.h.asleep && !m.h.crowd) {                               // (asleep: onWake puts the kit on the new rig; drawn by the crowd: his next rig - eshay_kit.js crowdKit)
      try { dressKit(m.h, look); } catch (err) { console.warn('eshay kit', err); }
      const knife = knifeFor(m.h); if (knife) knife.visible = false;
    }
    m.height = look.height;
    m.key = m.npcIdentity.id;                                    // = his src/cityai.js id: one speaker to the scheduler
    m.voice = B.voiceFor(m.key, ctx.link?.info?.voice_pools?.['eshay.m']);
    m.pitch = 1.08 + (1.05 - look.height) * 1.2;                  // (browser voice only) the short ones squeakier
  }
  for (let p = 0; p < Math.min(ESH.maxPacks, zones.length); p++) {
    const P = B.newPack('pack' + p, zones[p]);
    P.wk = { ok: false, zone: zones[p] };
    for (let i = 0; i < ESH.size[1]; i++) makeLad(P, i);
    packs.push(P);
  }
  // the hangout groups (Phase 3): AMBIENT packs of up to 4, put at the occupied spots near you (assignHangouts)
  const HC = makeChecks({ W, col: world.col, playable: inPlay });
  let spots = [];
  try { spots = buildHangouts({ W, col: world.col, net, seats: world.spawns?.benches || [], loiter: world.spawns?.loiter || [], playable: inPlay }); }
  catch (err) { console.warn('eshay hangouts', err); spots = []; }
  const AMBIENT = 4;                     // groups in the pool: only the ones at spots near you are ever out
  const ambient = [];
  for (let a = 0; a < (spots.length && net ? AMBIENT : 0); a++) {
    const P = B.newPack('hang' + a, zones[0]);
    Object.assign(P, { ambient: true, wk: { ok: false, zone: zones[0] }, spot: null, drift: null, hangT: 0, stayT: 0 });
    for (let i = 0; i < 4; i++) makeLad(P, i);
    packs.push(P); ambient.push(P);
  }

  // ------------------------------------------------------------------ online: the shared world (docs/online/SHARED_WORLD.md 4.1)
  // ctx.shared() is the room's shared world (src/multiplayer/world.js) or null (solo: everything below as before).
  //   hangout groups   computed, the same on every screen: which spots are out (occupied: already by spot and hour), the
  //                    group's size, faces, heights and places from a stream seeded by (room seed, spot, hour) - no seats
  //                    (who sits where is this screen's), no drifting to another spot, put out whether or not you're
  //                    looking (the others' screens have them there). Provoked (a fight, the chase), the group is
  //                    detached to this screen (PEOPLE DETACH, id hangoutId): the others hide theirs and draw this
  //                    screen's relayed lads; let go, it is retired. A group another screen detached isn't put out here.
  //   walking packs    run only by the area's owner (shared.owns): a non-owner never spawns one (the owner's are relayed),
  //                    and one in an area this screen no longer owns goes when nobody here sees it
  const SH = () => ctx.shared?.() || null;
  const hangRng = new Rng();
  const hangIdOf = (S, ah) => hangoutId(spots.indexOf(S), ah);
  // (online: a group is the one of its spot's RUN of occupied hours - the hour the run began - not of the hour now: a
  //  screen that settled it at 3 kept it past 4 - a group stays while it is on - and a screen that came by at 4 settled
  //  4's, another lad in other clothes on the same spot; the two-client check, 2026-10-30)
  const runHour = (S, ah) => { let h = Math.floor(ah); for (let k = 0; k < 24 && occupied(S, h - 1); k++) h--; return h; };
  function sharedSend(op, id, x, z) { const sh = SH(); if (!sh) return; try { sh.send(PEOPLE_MSG, { op, id, x, z, arg: 0 }, w => w.u8_(op === 1 ? 7 : 0)); } catch (err) { console.warn('eshays shared', err); } }
  // the room's answer to a group's DETACH (a refusal: someone else has them, or too far / a flood) - CLAIM in eshay_hangouts.js
  let hookedSh = null, offPeople = null;
  function hookShared() {
    const sh = SH(); if (sh === hookedSh) return;
    try { offPeople?.(); } catch { /* */ } offPeople = null; hookedSh = sh;
    if (sh && sh.on) offPeople = sh.on(PEOPLE_MSG, ev => {
      if (!ev.refused || ev.origOp !== 1 || (ev.id >>> 20) !== 0xfff) return;
      for (const P of ambient) if (P.hangId === (ev.id >>> 0) && claimRefused(P, ev.why, clock)) { P.detached = false; stats.claimRefused = (stats.claimRefused || 0) + 1; }
    });
  }
  /** a provoked group's claim, each step: sent once it is within reach of you; settled back unclaimed, computed again */
  function claimStep(P) {
    if (!P.hangId || !SH()) return;
    if (P.mode === 'hang') { claimCalm(P); return; }
    if (P.claim !== CLAIM.wanted) return;
    const c = centre(P); if (!c) return;
    if (claimDue(P, c.x, c.z, player.x, player.z, clock)) { P.detached = true; sharedSend(1, P.hangId, c.x, c.z); }   // (this screen's group from here - the others draw it relayed)
  }

  // ------------------------------------------------------------------ spawning / recycling
  const view = () => ({ x: Math.sin(ctx.cam?.yaw ?? 0), z: Math.cos(ctx.cam?.yaw ?? 0) });
  function spawnNode(P, near) {
    if (!net) return -1;
    const zn = P.zone, SG = net.SG, v = view();
    const around = near && Math.hypot(player.x - zn.x, player.z - zn.z) < ZONE_R + SPAWN[1] ? player : zn;
    for (let t = 0; t < 60; t++) {
      const a = R() * TAU, r = around === player ? rnd(SPAWN[0], SPAWN[1]) : rnd(20, 160);
      const x = around.x + Math.sin(a) * r, z = around.z + Math.cos(a) * r;
      const cell = net.grid.get(Math.floor(x / SG) + ',' + Math.floor(z / SG)); if (!cell) continue;
      const k = cell[Math.floor(R() * cell.length)], N = net.nodes[k];
      if (!N.adj.length || !okFoot(N.x, N.z) || Math.hypot(N.x - zn.x, N.z - zn.z) > ZONE_R) continue;
      const d = Math.hypot(N.x - player.x, N.z - player.z);
      if (d < SPAWN[0] * 0.8) continue;
      if (d < HIDE) {                                             // never pop up in plain view
        const behind = ((N.x - player.x) * v.x + (N.z - player.z) * v.z) < 0.2 * d;
        if (sight.ready ? inView(N.x, N.z) : !behind && !(RN.occluded && RN.occluded(player.x, player.z, N.x, N.z))) continue;
      }
      return k;
    }
    return -1;
  }
  // new faces for a recycled pack: one lad re-dressed per step (a kit is ~5-9 ms to build), while they're out of sight
  const dressQ = [];
  function respawn(P, k, relook = true) {
    const size = ESH.size[0] + Math.floor(R() * (ESH.size[1] - ESH.size[0] + 1));
    const heights = [...ESH.heights].sort(() => R() - 0.5);
    placeWalker(P.wk, k);
    P.lads.forEach((m, i) => {
      if (relook) { m.pendingLook = B.eshayLook(R, { height: heights[i] }); if (!dressQ.includes(m)) dressQ.push(m); }
      const p = slotFor(P, m, i, P.wk.x, P.wk.z, P.wk.heading);
      Object.assign(m, { x: p.x, z: p.z, heading: P.wk.heading, kx: 0, kz: 0, stuck: 0, speed: 0, bubbleT: 0 });
    });
    B.startPack(P, size, R);
    P.hidden = true;
    stats.spawned++;
  }
  function recycle(P, near = true, relook = true) {
    const k = spawnNode(P, near);
    if (k < 0) return false;
    const sh = SH();
    if (sh && net && !sh.owns(net.nodes[k].x, net.nodes[k].z)) return false;   // (online: the area's owner runs its packs)
    respawn(P, k, relook); if (relook) stats.recycled++;
    return true;
  }
  function slotFor(P, m, k, lx, lz, lh) {
    for (const sh of [1, 0.55, 0.2]) {
      const p = B.formationPoint(lx, lz, lh, k, 0, sh);
      if (okSpot(p.x, p.z, P.wk?.cross)) return p;
    }
    const p = B.formationPoint(lx, lz, lh, k, 0, 0);
    return okSpot(p.x, p.z, true) ? p : { x: lx, z: lz };
  }
  const okSpot = (x, z, road) => W.walkable(x, z) && (road || !W.isRoad(x, z)) && !wetAt(x, z) && !world.col.pointBlocked(x, W.groundY(x, z) + 1, z);

  // ------------------------------------------------------------------ moving a body
  const _p = { x: 0, z: 0 };
  function turnTo(m, tx, tz, dt, rate = 9) {
    const th = Math.atan2(tx - m.x, tz - m.z);
    let dh = th - m.heading; while (dh > Math.PI) dh -= TAU; while (dh < -Math.PI) dh += TAU;
    m.heading += dh * Math.min(1, dt * rate);
  }
  // (the chase: he gets up to speed at his own acceleration - eshay_brain.js rampSpeed, never full speed on the first
  //  step - and is pushed off the others' paths before they meet: src/sim/chasers.js avoidChasers)
  const _av = { x: 0, z: 0 };
  function moveLad(m, gx, gz, speed, dt, face = null) {
    let dx = gx - m.x, dz = gz - m.z; const d = Math.hypot(dx, dz);
    if (d < 0.08 || speed <= 0) { m.speed = 0; m.vel = 0; if (face) turnTo(m, face.x, face.z, dt); return; }
    dx /= d; dz /= d;
    if (m.stuck > 0) { m.stuck -= dt; const s = m.side; [dx, dz] = [dx * 0.3 + dz * s, dz * 0.3 - dx * s]; }
    const chase = m.pack.mode === 'chase';
    if (chase && avoidChasers(m, m.x, m.z, Math.sin(m.heading) * m.speed, Math.cos(m.heading) * m.speed, _av)) {
      dx += _av.x * 0.9; dz += _av.z * 0.9; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    }
    const v = chase || m.pack.mode === 'leave' ? B.rampSpeed(m, speed, dt) : (m.vel = speed);
    const step = Math.min(d, v * dt), ox = m.x, oz = m.z;
    _p.x = m.x + dx * step; _p.z = m.z + dz * step;
    world.col.resolve(_p, 0.3, W.groundY(_p.x, _p.z));
    if (!W.walkable(_p.x, _p.z) || wetAt(_p.x, _p.z)) { _p.x = ox; _p.z = oz; }
    const moved = Math.hypot(_p.x - ox, _p.z - oz);
    if (moved < step * 0.3 && m.stuck <= 0 && step > 0.01) { m.stuck = 0.8; m.side = R() < 0.5 ? 1 : -1; }
    m.x = _p.x; m.z = _p.z; m.speed = moved / dt;
    if (face) turnTo(m, face.x, face.z, dt); else if (moved > 0.002) turnTo(m, m.x + dx, m.z + dz, dt, 8);
  }

  // ------------------------------------------------------------------ speaking
  const bubbleHost = ctx.bubbles || null;
  function bubble(m, text, angry) {
    if (!bubbleHost) return;
    if (!m.bubble) { m.bubble = document.createElement('div'); m.bubble.style.display = 'none'; bubbleHost.appendChild(m.bubble); }
    m.bubble.textContent = text; m.bubble.className = angry ? 'angry' : '';
    m.bubbleT = Math.min(5, 1.8 + text.length * 0.05);
  }
  const nextLine = B.createLinePicker(R);     // the banks' lines: never one of the last few back to back (every pack)
  function speak(P, m, bank, force = false, why = null) {
    if (!m || m.state === 'gone' || !B.LINES[bank]) return false;
    if (!force && clock - (P.saidT ?? -9) < 1.5) return false;           // one of them at a time (mostly)
    const d = Math.hypot(m.x - player.x, m.z - player.z);
    if (d > 70) return false;
    // the five-star chase: the reaction helper's two dozen recorded eshay_chase_5star taunts, in his own voice
    // (src/streetlines.js eshayChase: one pack line every ~1.6 s, nothing anybody just said). whileDown: lad.down is
    // src/cityai.js's "busy" flag (1 for anyone chasing), not lying on the ground. Without it: the bank (EVENT_BANK)
    if (B.EVENT_SITUATION[why] === 'eshay_chase_5star' && StreetLines.ready && ctx.link?.sayLine) {
      const said = StreetLines.eshayChase(m, { whileDown: true, force: force || why === 'chase_start' });
      if (said) { P.saidT = clock; stats.lines++; stats.chaseLines++; return said; }
      if (why === 'chase') return false;                                  // (another pack's line just went: wait)
    }
    // (banter: two times in three one of the dozen recorded src/streetlines.js eshay_ambient lines, in his own voice)
    const more = bank === 'banter_happy' && R() < 0.65 ? StreetLines.lineFor(m, 'eshay_ambient', { persona: 'eshay', voice: m.voice, key: m.key, recordedOnly: true }) : null;
    const text = more?.text || nextLine(bank, B.LINES[bank]), chat = bank === 'banter_happy' || bank === 'greet_neutral';
    // a street line is said as it was recorded (its emotion / delivery / intensity); a bank line with the bank's emotion
    // and its own delivery note (src/eshay_brain.js LINE_DELIVERY: the recordings are made with exactly these)
    const emotion = more?.text ? more.emotion : B.bankEmotion(bank), delivery = more?.text ? more.delivery || '' : B.LINE_DELIVERY?.[text] || '';
    const intensity = more?.text && more.intensity != null ? more.intensity : chat ? 0.55 : 0.85;
    P.saidT = clock; stats.lines++;
    const link = ctx.link;
    if (link?.sayLine) {            // (spoken: its caption goes over his head, so no bubble of his own as well)
      const line = link.sayLine({ name: 'Eshay', text, follow: () => m, shout: !chat, speaker: m.h, key: m.key, prio: chat ? PRIO.chatter : PRIO.urgent,
        valid: () => m.state !== 'gone',
        r: { voice_id: m.voice, emotion, intensity, delivery, voice: { pitch: m.pitch, rate: 1.14 } } });
      if (!line) bubble(m, text, emotion === 'angry' || emotion === 'afraid');
      return line;
    }
    bubble(m, text, emotion === 'angry' || emotion === 'afraid');
    if (d < 30) { ctx.subtitle?.(`Eshay: "${text}"`, 3, false, { x: m.x, z: m.z }); sfx.say?.(text, { voice: m.voice, emotion, x: m.x, z: m.z, range: chat ? 30 : 60, pitch: m.pitch, rate: 1.12 }); }
    return true;
  }

  // ------------------------------------------------------------------ what the brain decided
  function knifeClick(m) {
    const d = Math.hypot(m.x - player.x, m.z - player.z);
    if (d > 30 || !sfx._at) return;
    if (sfx._at('sfx', m.x, W.groundY(m.x, m.z) + 1.1, m.z, 0.4, (dest, t) => { sfx.tone(2600, 'square', 0.015, 0.09, t, 0, dest); sfx.noise(0.03, 0.18, 5200, 'highpass', t + 0.05, 1, dest); }, { max: 30 })) AudioLog.sfx('eshay: knife click', { category: 'Eshays' });
  }
  function handle(P, evs) {
    for (const e of evs) {
      switch (e.type) {
        case 'line': speak(P, e.m, e.bank, e.why === 'cops' || e.why === 'down' || e.why === 'scatter' || e.why === 'chase_end', e.why); if (e.why === 'cops') stats.cops++; break;
        case 'knives':
          for (const m of P.lads) if (m.knife && m.state === 'ok') { const k = knifeFor(m.h); if (k) k.visible = true; }
          knifeClick(B.standing(P)[0]);
          ctx.peds?.scare?.(player.x, player.z, 16);            // people see the knives and clear off
          break;
        case 'windup': m_windup(e.m, e.blow); break;
        case 'strike': strike(P, e.m, e.blow); break;
        case 'rob': rob(); break;
        case 'gesture': gesture(e.m); break;
        case 'mode':
          if (e.to === 'scatter') stats.scatters++;
          if (e.from === 'chase') { stats.chaseEnds++; P.hunting = false; }
          if (e.to === 'roam' && P.wk) P.wk.ok = false;           // back onto the footpaths from wherever they are
          if (e.to === 'leave' && P.wk) { P.wk.ok = false; P.leaveFoot = true; }   // (walking off: along the footpaths, away from you - leaveBodies)
          if (e.to === 'scatter' && e.from === 'attack' && !P.threat?.police && Math.hypot(player.x - (P.threat?.x ?? 1e9), player.z - (P.threat?.z ?? 1e9)) < 5)
            ctx.toast?.('The eshays scattered', 2);
          break;
      }
    }
  }
  // (blow: the five-star chase's swing - 'punch', or 'stab' once the knives are out; none: the knife fight's stab)
  function m_windup(m, blow = null) { m.h.windup = blow ? B.CHASE.windup : ESH.windup; if (blow === 'punch') stats.punches++; else stats.stabs++; }
  function strike(P, m, blow = null) {
    const h = m.h, punch = blow === 'punch';
    h.windup = 0;
    if (punch) { if (h.glb) h.move(pick(['Hook', 'Cross', 'Jab', 'Uppercut']), { mask: 'upper' }); else h.punch(); }
    else if (h.glb?.actions?.Stab) h.play1('Stab'); else h.punch(1);  // (the combat helper's Stab clip, when there is one)
    const d = Math.hypot(player.x - m.x, player.z - m.z);
    if (d < 25) sfx.whoosh?.();
    const fx = Math.sin(m.heading), fz = Math.cos(m.heading), dot = ((player.x - m.x) * fx + (player.z - m.z) * fz) / (d || 1);
    const reach = blow ? B.CHASE.strike + 0.35 : ESH.reach;
    if (d < reach && dot > ESH.arc && !(player.dodgeT > 0) && player.hp > 0 && !player.driving && !(player.down > 0) && !globalThis.__newPlayer?.held?.() &&   // (held: online - a passenger, just spawned, King George Square, typing, a menu: src/multiplayer/fights.js)
        Math.abs((player.y || 0) - W.groundY(m.x, m.z)) < 1.2) {      // (not you up on a deck over him: map fault f0025)
      const dmg = punch ? Math.round(rnd(B.CHASE.punchDmg[0], B.CHASE.punchDmg[1])) : B.stabDamage(R);
      P.dealt += dmg; stats.landed++;
      if (punch && d < 25) sfx.punch?.();
      ctx.hurtPlayer(dmg, m.x, m.z, player.riding && R() < 0.6 ? 'knockoff' : null);
      if (blow) { if (R() < 0.4) speak(P, m, B.EVENT_BANK.chase_hit, false, 'chase_hit'); return; }   // (the chase: no pockets yet)
      if (R() < ESH.rob && player.money >= 4) {
        const n = Math.min(Math.floor(player.money), Math.floor(rnd(ESH.robAmt[0], ESH.robAmt[1])));
        player.money -= n;
        ctx.subtitle?.(`He ran your pockets: $${n} gone.`, 2.5, false);
      }
    }
  }
  function rob() {
    if (!(player.money >= 2) || player.hp <= 0) return;
    const n = Math.min(Math.floor(player.money), Math.max(5, Math.round(player.money * 0.4)));
    player.money -= n;
    ctx.subtitle?.(`The eshays ran your pockets: $${n} gone.`, 3, false);
  }
  function gesture(m) {
    const h = m.h; if (!h.glb || m.windup > 0) return;
    // mouthing off at you: the body-language clips (src/people.js) when the rig has them
    if (h.gesture?.(pick(['point', 'beckon', 'fist_shake', 'square_up', 'dismiss', 'point']))) return;
    if (R() < 0.5) h.play1('Wave');
    else {                                                       // (an older rig: the punch clip held at full reach: pointing)
      h.play1('Punch'); const a = h.glb.actions?.Punch;
      if (a) { a.time = a.getClip().duration * 0.45; a.paused = true; h.oneShotT = 1.2; m.pointT = 0.9; }   // (pose() lets go, on the game clock)
    }
  }
  const onUp = ent => { const P = ent.pack; if (!P) return; const ev = []; B.getUp(D, P, ent, R, ev); handle(P, ev); };

  // ------------------------------------------------------------------ the police they'd run from
  function policeState() {
    const c = ctx.crime, sw = ctx.swat, call = ctx.police?.();
    const fin = o => o && Number.isFinite(o.x) && Number.isFinite(o.z);
    return {
      wanted: c?.S?.wanted || 0,
      units: (c?.S?.units || []).filter(fin),
      officers: (c?.S?.officers || []).filter(fin),
      sert: [...(sw?.officers || []), ...(sw?.trucks || [])].filter(fin),
      call000: call?.arrived && call.mesh ? { x: call.mesh.position.x, z: call.mesh.position.z } : null,
    };
  }

  // ================================================================== Phase 3: the hangouts, and five stars
  const absHour = () => { const sh = SH(); return sh ? worldHours(sh.tick()) : ctx.gameHours?.() ?? (10.5 + clock / 360); };   // (online: the room's hours since the world's epoch - every screen's the same)
  const dayHour = () => ((absHour() % 24) + 24) % 24;
  // your velocity, smoothed (the chase runs at where you'll be); a teleport isn't a velocity
  const pv = { x: 0, z: 0, px: null, pz: null };
  function trackPlayer(dt) {
    if (pv.px === null || !(dt > 0)) { pv.px = player.x; pv.pz = player.z; return; }
    const vx = (player.x - pv.px) / dt, vz = (player.z - pv.pz) / dt;
    pv.px = player.x; pv.pz = player.z;
    if (Math.hypot(vx, vz) > 60) { pv.x = 0; pv.z = 0; return; }
    const k = 1 - Math.exp(-dt / 0.25);
    pv.x += (vx - pv.x) * k; pv.z += (vz - pv.z) * k;
  }
  /** could you see (x, z) from where you are: near, in front of the camera, no building in the way */
  function inView(x, z) {
    if (sight.ready) return sight.seen(x, null, z, { r: 1, far: HIDE });   // (the camera's own view: src/sight.js)
    const d = Math.hypot(x - player.x, z - player.z);
    if (d > HIDE) return false;
    if (d < 20) return true;
    const v = view(), front = ((x - player.x) * v.x + (z - player.z) * v.z) >= 0.2 * d;
    return front && !(RN.occluded && RN.occluded(player.x, player.z, x, z));
  }
  function centre(P) {
    let x = 0, z = 0, n = 0;
    for (const m of P.lads) if (m.state !== 'gone') { x += m.x; z += m.z; n++; }
    return n ? { x: x / n, z: z / n, n } : null;
  }
  const packDist = P => { const c = centre(P); return c ? Math.hypot(c.x - player.x, c.z - player.z) : Infinity; };
  const groupInView = P => P.lads.some(m => m.state !== 'gone' && inView(m.x, m.z));
  const lostToView = m => !sight.ready || !inView(m.x, m.z);          // (a runner goes once out of sight: eshay_brain.js stepPack)
  function hideGroup(P) { for (const m of P.lads) { m.h.root.visible = false; m.present = false; } P.hidden = true; }

  // ------------------------------------------------------------------ the hangouts: seats (src/npc/destinations.js owns them)
  const dest = () => ctx.npcDest || null;
  const freeSeatSpot = b => { const nd = dest(); return nd ? seatSpots(b).find(s => !nd.ownerOf(seatKey(b, s.lx, s.flip))) || null : null; };
  function freeSpot(P) {
    for (const m of P.lads) unsettle(m);
    if (P.spot && P.spot.pack === P) P.spot.pack = null;
    if (P.drift?.S && P.drift.S.pack === P) P.drift.S.pack = null;
    P.spot = null; P.drift = null;
  }
  /** a group turns up at spot S (out of sight): new faces (relook), a size for the hour, their places */
  function settleAt(P, S, relook = true) {
    freeSpot(P);
    P.spot = S; S.pack = P;
    P.zone = { name: S.name, x: S.x, z: S.z };
    const sh = SH(), ah = sh ? runHour(S, absHour()) : absHour();
    // (online: the group of this spot and run of hours, the same on every screen - seeded; solo: as ever)
    const RR = sh ? (hangRng.reset(sh.seed, DOMAIN.esh, spots.indexOf(S), ah), () => hangRng.next()) : R;
    P.hangId = sh ? hangIdOf(S, ah) : 0; P.detached = false; P.claim = CLAIM.none;
    const heights = [...ESH.heights].sort(() => RR() - 0.5);
    B.startPack(P, groupSize(RR), RR, 'hang');
    P.lastMode = 'hang'; P.hangT = 0; P.stayT = sh ? Infinity : rnd(HANGOUT.stay[0], HANGOUT.stay[1]); P.seenT = 9;
    P.lads.forEach((m, i) => {
      if (m.state !== 'ok') return;
      if (relook || sh) { m.pendingLook = B.eshayLook(RR, { height: heights[i] }); if (!dressQ.includes(m)) dressQ.push(m); }
    });
    layout(P, true, RR);
    P.hidden = true; stats.hangs++;
  }
  /** everyone standing gets a place at their spot (eshay_hangouts.js arrange); instant: put them straight there */
  function layout(P, instant = false, RR = R) {
    const S = P.spot; if (!S) return;
    const up = B.standing(P), online = !!SH();
    const slots = arrange(S, up.length, { night: isNight(dayHour()), R: RR, ok: HC.ok, seatOk: online ? () => false : b => !!freeSeatSpot(b) });   // (online no seats: who sits where is this screen's)
    up.forEach((m, i) => {
      unsettle(m);
      const s = { ...(slots[i] || { x: S.x, z: S.z, heading: RR() * TAU, act: 'stand' }) };
      if (s.act === 'sit') {                                      // a free spot on the seat, reserved in his name
        const b = s.seat, f = freeSeatSpot(b), id = m.npcIdentity?.id, nd = dest();
        if (f && id && nd.reserve(seatKey(b, f.lx, f.flip), id).ok) {
          m.seatKey = seatKey(b, f.lx, f.flip); m.seatSpot = { b, lx: f.lx, flip: f.flip };
          const sp = sitPoseOf(m); s.x = sp.approach.x; s.z = sp.approach.z; s.heading = sp.heading;   // (walk to the front of it, then sit)
        } else s.act = 'stand';
        if (s.act === 'stand' && !HC.ok(s.x, s.z)) { s.x = S.x + (RR() - 0.5); s.z = S.z + (RR() - 0.5); }
      }
      m.slot = s;
      if (instant) { Object.assign(m, { x: s.x, z: s.z, heading: s.heading, kx: 0, kz: 0, stuck: 0, speed: 0, bubbleT: 0 }); settle(m); }
    });
  }
  function settle(m) {
    const s = m.slot;
    m.settled = true; m.speed = 0;
    m.lean = s.act === 'lean'; m.sitting = s.act === 'sit' && !!m.seatSpot; m.squat = s.act === 'squat';
    m.squatAt = m.squat ? { x: m.x, z: m.z, heading: s.heading } : null;
    m.actT = rnd(1, 6); m._sp = null;
  }
  function unsettle(m) {
    if (m.seatKey) dest()?.release(m.seatKey, m.npcIdentity?.id);
    m.seatKey = null; m.seatSpot = null; m.squatAt = null; m._sp = null;
    m.settled = false; m.lean = false; m.sitting = false; m.squat = false; m.nextVape = false;
    if (m.phoneT > 0 || m.h.phoneOn) { m.h.phone?.(false); m.phoneT = 0; }
    m.h.lookYaw = 0;
    if (!m.h.rag) m.h.root.rotation.x = 0;
  }
  /** where his body goes sitting (on the reserved seat) or squatting (on nothing, at kerb height), for his look */
  function sitPoseOf(m) {
    const h = m.h, look = h.look || {}, key = m.seatSpot || m.squatAt;
    if (m._sp && m._spLook === look && m._spFor === key) return m._sp;
    const s = h.rigged ? h.sitScale : 1;                         // (rigged, not glb: drawn by the crowd he still sits as a rig would)
    const sp = m.seatSpot ? seatPose(m.seatSpot.b, m.seatSpot.lx, m.seatSpot.flip, look, s, h.rigged)
      : seatPose({ x: m.squatAt?.x ?? m.x, z: m.squatAt?.z ?? m.z, ry: m.squatAt?.heading ?? m.heading, kind: 'ledge', h: 0.34, fe: SIT.edge * s }, 0, false, look, s, h.rigged);
    m._sp = sp; m._spLook = look; m._spFor = key;
    return sp;
  }
  // ------------------------------------------------------------------ the hangouts: mucking about
  function hangBodies(P, dt, talking, held) {
    if (P.drift) { driftBodies(P, dt, talking, held); return; }
    P.hangT += dt;
    const near = Math.hypot((P.spot?.x ?? 0) - player.x, (P.spot?.z ?? 0) - player.z);
    for (const m of P.lads) {
      if (m.state !== 'ok' || !m.slot) continue;
      const s = m.slot;
      if (talking && held.has(m)) {                               // someone's talking to him: he turns to you
        if (!fixed(m)) { m.speed = 0; turnTo(m, player.x, player.z, dt); } else m.h.lookYaw = clamp(rel(m, player.x, player.z), -1, 1);
        continue;
      }
      if (!m.settled) {                                           // getting to his place
        const d = Math.hypot(s.x - m.x, s.z - m.z);
        if (d > 0.15) { moveLad(m, s.x, s.z, d > 5 ? 2.2 : clamp(0.6 + d * 0.6, 0.6, 1.4), dt); continue; }
        m.x = s.x; m.z = s.z; settle(m);
      }
      // (shouldered off his place - you walking through them: he steps back to it)
      if (!fixed(m) && Math.hypot(s.x - m.x, s.z - m.z) > 0.3) moveLad(m, s.x, s.z, 1.1, dt); else m.speed = 0;
      // facing his own way (the circle, the wall, the seat); a glance about
      if (!fixed(m)) { let dh = s.heading - m.heading; while (dh > Math.PI) dh -= TAU; while (dh < -Math.PI) dh += TAU; m.heading += dh * Math.min(1, dt * 2.5); }
      if (m.lookT > 0) { m.lookT -= dt; m.h.lookYaw = m.lookAt ? clamp(rel(m, m.lookAt.x, m.lookAt.z), -1.1, 1.1) : m.h.lookYaw; if (m.lookT <= 0) m.h.lookYaw = 0; }
      if (m.phoneT > 0 && (m.phoneT -= dt) <= 0) m.h.phone?.(false);
      if ((m.actT -= dt) <= 0) { m.actT = rnd(4, 10); if (near < 70) idleAct(P, m, near); }
    }
    // a while here: they might drift off to another spot (on the footpaths)
    if (P.hangT > P.stayT) { P.stayT = P.hangT + rnd(60, 140); if (R() < 0.55) startDrift(P); }
  }
  const rel = (m, x, z) => { let a = Math.atan2(x - m.x, z - m.z) - m.heading; while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
  const GEST = ['laugh', 'laugh', 'point', 'shrug', 'dismiss', 'nod', 'clap', 'thumbs_up', 'fist_shake', 'shake_head', 'beckon'];
  const acts = stats.acts = { vape: 0, phone: 0, gesture: 0, spar: 0, look: 0, clock: 0 };
  function idleAct(P, m, near) {
    const h = m.h, mates = B.standing(P).filter(o => o !== m), r = R();
    if (m.nextVape) { m.nextVape = false; puff(P, m); acts.vape++; return; }   // the vape's come round to him
    if (near < 12 && R() < 0.3) { m.lookAt = player; m.lookT = rnd(1.2, 2.5); acts.clock++; return; }   // clocking you
    // (drawn by the GPU crowd - mid-distance: no phone out, no gesture; either needs his rig back, for nobody to see)
    if (r < 0.16 && !(m.phoneT > 0) && !h.crowd) { h.phone?.(true); m.phoneT = rnd(6, 14); acts.phone++; return; }
    if (r < 0.3 && !(m.phoneT > 0) && !(P.vapeLeft > 0)) { P.vapeLeft = B.standing(P).length + Math.floor(R() * 3); puff(P, m); acts.vape++; return; }   // out comes the vape
    if (r < 0.78 && h._glb && !(m.phoneT > 0)) {
      if (!fixed(m) && !m.lean && r > 0.7 && mates.length) {           // squaring up to a mate, mucking about
        const o = pick(mates); if (!fixed(o)) { m.heading = Math.atan2(o.x - m.x, o.z - m.z); h.gesture?.('square_up', { hold: 0.8 }); o.actT = Math.min(o.actT, 0.9); acts.spar++; return; }
      }
      h.gesture?.(pick(GEST)); acts.gesture++; return;
    }
    if (mates.length) { m.lookAt = pick(mates); m.lookT = rnd(1.5, 3); acts.look++; }
  }
  // the vape, passed round the group: a drag (a puff of vapour from the mouth), then the next one has a go
  const puffs = [];
  let puffMat = null;
  function puffSprite() {
    if (!puffMat) {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
      gr.addColorStop(0, 'rgba(245,245,245,0.9)'); gr.addColorStop(0.5, 'rgba(235,235,235,0.45)'); gr.addColorStop(1, 'rgba(230,230,230,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      puffMat = new THREE.CanvasTexture(c);
    }
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puffMat, transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false; scene.add(s);
    const p = { s, t: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0 };
    puffs.push(p);
    return p;
  }
  function puff(P, m) {
    const seen = typeof document !== 'undefined' && Math.hypot(m.x - player.x, m.z - player.z) < 45;   // (the vapour: only near enough to see)
    const p = !seen ? null : puffs.find(q => q.t <= 0) || (puffs.length < 8 ? puffSprite() : null);
    if (p) {
      const sp = fixed(m) ? sitPoseOf(m) : null, fx = Math.sin(m.heading), fz = Math.cos(m.heading);
      p.x = (sp?.x ?? m.x) + fx * 0.16; p.z = (sp?.z ?? m.z) + fz * 0.16;
      p.y = (sp ? sp.y + 1.05 * (m.height || 1) : W.groundY(m.x, m.z) + 1.58 * (m.height || 1));
      p.vx = fx * 0.35; p.vz = fz * 0.35; p.t = 1.9;
      p.s.visible = true;
    }
    // passed to the next one (once or twice round the group, then it's put away)
    const up = B.standing(P), i = up.indexOf(m), next = up[(i + 1) % up.length];
    if (--P.vapeLeft > 0 && next && next !== m && !(next.phoneT > 0)) { next.nextVape = true; next.actT = Math.min(next.actT ?? 9, rnd(2.5, 4.5)); }
    else P.vapeLeft = 0;
  }
  function updatePuffs(dt) {
    for (const p of puffs) {
      if (p.t <= 0) continue;
      p.t -= dt;
      const k = 1 - p.t / 1.9;
      p.s.position.set(p.x + p.vx * k * 1.9, p.y + k * 0.4, p.z + p.vz * k * 1.9);
      p.s.scale.setScalar(0.12 + k * 0.8);
      p.s.material.opacity = 0.6 * (1 - k) * Math.min(1, k * 8);
      if (p.t <= 0) p.s.visible = false;
    }
  }
  // ------------------------------------------------------------------ the hangouts: drifting to another spot
  function startDrift(P, S = null) {
    const c = centre(P), lead = B.standing(P)[0];
    if (!c || !lead || !net) return false;
    if (!S) {
      const cand = spots.filter(Q => !Q.pack && Q !== P.spot && Q.node >= 0 && inRange(Math.hypot(Q.x - c.x, Q.z - c.z), HANGOUT.drift));
      if (!cand.length) return false;
      const w = cand.map(Q => (Q.on ? 3 : 1)), tot = w.reduce((a, b) => a + b, 0);
      let x = R() * tot; S = cand[cand.length - 1];
      for (let i = 0; i < cand.length; i++) { x -= w[i]; if (x < 0) { S = cand[i]; break; } }
    }
    const path = routeNodes(nearestNode(lead.x, lead.z), S.node, 12000);
    if (!path) return false;
    for (const m of P.lads) unsettle(m);
    if (P.spot && P.spot.pack === P && P.spot !== S) P.spot.pack = null;
    P.spot = S; S.pack = P; P.zone = { name: S.name, x: S.x, z: S.z };
    P.drift = { path, i: 0, S, t: 0 };
    stats.drifts++;
    return true;
  }
  const inRange = (d, [a, b]) => d >= a && d <= b;
  function driftBodies(P, dt, talking, held) {
    const up = B.standing(P), lead = up[0], dr = P.drift;
    if (!lead) return;
    if (talking) { for (const m of up) { m.speed = 0; if (held.has(m)) turnTo(m, player.x, player.z, dt); } return; }
    dr.t += dt;
    // the leader along the route; the others behind him in the walking wedge
    while (dr.i < dr.path.length) {
      const N = net.nodes[dr.path[dr.i]];
      if (Math.hypot(N.x - lead.x, N.z - lead.z) > 1.3) break;
      dr.i++;
    }
    const N = dr.i < dr.path.length ? net.nodes[dr.path[dr.i]] : dr.S;
    moveLad(lead, N.x, N.z, ESH.speed.walk * 1.1, dt);
    up.forEach((m, k) => {
      if (!k) return;
      const s = slotFor(P, m, k, lead.x, lead.z, lead.heading), d = Math.hypot(s.x - m.x, s.z - m.z);
      moveLad(m, s.x, s.z, d > 6 ? 3.6 : clamp(ESH.speed.walk + d * 0.9, 0.6, ESH.speed.catchUp), dt);
      if (d > 25 && P.hidden) { m.x = s.x; m.z = s.z; }
    });
    const there = Math.hypot(lead.x - dr.S.x, lead.z - dr.S.z) < 5;
    if (there || (dr.i >= dr.path.length && Math.hypot(lead.x - N.x, lead.z - N.z) < 1.5)) {
      P.drift = null; P.hangT = 0; P.stayT = rnd(HANGOUT.stay[0], HANGOUT.stay[1]);
      layout(P);                                                   // spread out into their places there
    } else if (dr.t > 240 && !groupInView(P)) settleAt(P, dr.S, false);   // (lost: there now, while nobody's looking)
  }
  /** a hangout group back from a fight or the chase: their spot again (walking back, or there already when nobody saw) */
  function backToSpot(P) {
    const S = P.spot, c = centre(P);
    if (!S || !c) { freeSpot(P); P.mode = 'gone'; P.respawnT = rnd(20, 40); hideGroup(P); return; }
    const d = Math.hypot(c.x - S.x, c.z - S.z);
    if (d < 25) { layout(P); return; }
    if (!groupInView(P) && !inView(S.x, S.z)) { for (const m of P.lads) if (m.state === 'ok') { m.x = S.x; m.z = S.z; } layout(P, true); return; }
    if (!startDrift(P, S)) layout(P);
  }
  // ------------------------------------------------------------------ the hangouts: which groups are out, and where
  let hangTick = 0;
  function assignHangouts(dt) {
    if (!ambient.length || (hangTick -= dt) > 0) return;
    hangTick = 1;
    const ah = absHour(), sh = SH(), gone = sh?.people?.isGone;
    for (const S of spots) S.on = occupied(S, ah) && !(sh && gone && gone(hangIdOf(S, runHour(S, ah))));
    // a group goes when you're well away (or the hour has moved on), while nobody's looking (online: also the moment
    // another screen has detached it - its relayed lads are drawn instead)
    for (const P of ambient) {
      if (P.mode === 'gone' || !P.spot) continue;
      if (sh && P.hangId && !P.detached && gone && gone(P.hangId)) { freeSpot(P); hideGroup(P); P.mode = 'gone'; P.lastMode = 'gone'; P.respawnT = 0; stats.released++; continue; }
      if (P.mode !== 'hang' || P.drift) continue;
      const S = P.spot, d = Math.hypot(S.x - player.x, S.z - player.z);
      if ((d > HANGOUT.release || (!S.on && P.hangT > (sh ? 0 : 45))) && !groupInView(P)) { if (P.detached) sharedSend(2, P.hangId, S.x, S.z); freeSpot(P); hideGroup(P); P.mode = 'gone'; P.lastMode = 'gone'; P.respawnT = 0; stats.released++; }
    }
    // the occupied spots near you get a group, nearest first, while nobody's looking (never at a spot you can see)
    const want = spots.filter(S => S.on && !S.pack && Math.hypot(S.x - player.x, S.z - player.z) < HANGOUT.activate)
      .sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z));
    for (const S of want) {
      const P = ambient.find(Q => Q.mode === 'gone' && Q.respawnT <= 0);
      if (!P) break;
      if (!sh && inView(S.x, S.z)) continue;                        // (online they're there on the others' screens: here too)
      settleAt(P, S, true);
    }
  }

  // ------------------------------------------------------------------ five stars: who's after you (eshay_brain.js CHASE)
  const C5 = B.CHASE;
  const five = { on: false, t: 0, joinT: 0, huntT: 0, told: false };
  function fiveStars(dt) {
    const wanted = policeNow?.wanted || 0;
    if (wanted < C5.wanted) { five.on = false; return; }           // (the brain calls the chase off below five stars)
    if (!five.on) { Object.assign(five, { on: true, t: 0, joinT: 0, huntT: rnd(C5.huntAfter[0], C5.huntAfter[1]), told: false }); stats.fiveStar++; }
    five.t += dt;
    if ((five.joinT -= dt) > 0) return;
    five.joinT = 0.5;
    if (player.hp <= 0) return;
    // the packs near you join in, nearest first, up to the cap
    let n = B.chasing(packs);
    const near = packs.filter(P => P.mode !== 'chase' && P.mode !== 'gone' && P.mode !== 'scatter' && !(P.chaseCd > 0) && !P.lads.some(m => m.pendingLook))
      .map(P => [P, packDist(P)]).filter(([, d]) => d < C5.join).sort((a, b) => a[1] - b[1]);
    for (const [P] of near) {
      const k = B.standing(P).length;
      if (!k || n + k > C5.maxLads) continue;
      const c = centre(P); if (!c || !direct(c.x, c.z)) continue;                  // (across the river / round the block: not them)
      if (B.startChase(D, P, R, false)) { n += k; chaseOn(P); }
    }
    // and a pack comes looking: a while into five stars with room for them
    five.huntT -= 0.5;
    if (five.huntT <= 0 && n <= C5.maxLads - 3) five.huntT = sendHunters(C5.maxLads - n) ? 45 : 3;
  }
  function chaseOn(P) {
    for (const m of P.lads) unsettle(m);
    P.drift = null; P.lastMode = 'chase';
    stats.chases++;
    if (!five.told) { five.told = true; ctx.toast?.('The eshays are after you too!', 2.5); }
    ctx.peds?.scare?.(player.x, player.z, 14);
  }
  /** a roaming pack (out of sight, new faces) turns up 70-115 m from you and comes for you */
  function sendHunters(room) {
    // (never a pack you can see: it would vanish from where it stands)
    const P = packs.filter(Q => !Q.ambient && (Q.mode === 'roam' || Q.mode === 'gone') && !(Q.chaseCd > 0) && !Q.lads.some(m => m.pendingLook) && (!sight.ready || Q.mode === 'gone' || Q.hidden || !groupInView(Q)))
      .sort((a, b) => packDist(b) - packDist(a))[0];
    if (!P) return false;
    const k = huntNode(); if (k < 0) return false;
    respawn(P, k, true);
    const extra = B.standing(P).slice(Math.max(3, room));          // (no more than there's room for)
    for (const m of extra) m.state = 'gone';
    if (!B.startChase(D, P, R, true)) return false;
    chaseOn(P); stats.hunts++;
    return true;
  }
  function huntNode() {
    if (!net) return -1;
    const SG = net.SG, v = view(), from = nearestNode(player.x, player.z);
    for (let t = 0; t < 80; t++) {
      const a = R() * TAU, r = rnd(C5.hunt[0], C5.hunt[1]), x = player.x + Math.sin(a) * r, z = player.z + Math.cos(a) * r;
      const cell = net.grid.get(Math.floor(x / SG) + ',' + Math.floor(z / SG)); if (!cell) continue;
      const k = cell[Math.floor(R() * cell.length)], N = net.nodes[k];
      if (!N.adj.length || !okFoot(N.x, N.z)) continue;
      if (from >= 0 && net.comp && net.comp[k] !== net.comp[from]) continue;    // (somewhere they can get to you from)
      if (!direct(N.x, N.z)) continue;                                            // (not across the river: a straight-ish run)
      const d = Math.hypot(N.x - player.x, N.z - player.z);
      const behind = ((N.x - player.x) * v.x + (N.z - player.z) * v.z) < 0.2 * d;
      if (sight.ready ? inView(N.x, N.z) : !behind && !(RN.occluded && RN.occluded(player.x, player.z, N.x, N.z))) continue;   // never in plain view
      return k;
    }
    return -1;
  }
  // ------------------------------------------------------------------ the chase: round the buildings, not into them
  // Straight at the brain's goal when nothing's in the way; else along the footway graph (A*), always running at the
  // furthest point of the route they can see (so they cut the corners)
  function lineClear(ax, az, bx, bz) {
    const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 0.9);
    for (let i = 1; i <= n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = W.groundY(x, z);
      // (knee height too: a planter, a low wall or a ledge stops a body as surely as a building)
      if (!W.walkable(x, z) || wetAt(x, z) || world.col.pointBlocked(x, y + 1, z) || world.col.pointBlocked(x, y + 0.35, z)) return false;
    }
    return true;
  }
  // the footpath node nearest (gx, gz) that has a clear straight run to it (so the route's last leg can reach you, not a
  // node on the far side of a planter from you), else the nearest node. Cached a moment per 2 m square.
  const seeCache = new Map();
  function nodeSeeing(gx, gz) {
    if (!net) return -1;
    const key = Math.round(gx / 2) + ',' + Math.round(gz / 2), hit = seeCache.get(key);
    if (hit && clock - hit.t < 0.6) return hit.k;
    const SG = net.SG, cx = Math.floor(gx / SG), cz = Math.floor(gz / SG), cand = [];
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
      const cell = net.grid.get(i + ',' + j); if (!cell) continue;
      for (const k of cell) { const N = net.nodes[k], d = Math.hypot(N.x - gx, N.z - gz); if (N.adj.length && d < 45) cand.push([d, k]); }
    }
    cand.sort((a, b) => a[0] - b[0]);
    let k = cand.length ? cand[0][1] : nearestNode(gx, gz);
    for (let i = 0; i < Math.min(cand.length, 14); i++) { const N = net.nodes[cand[i][1]]; if (lineClear(N.x, N.z, gx, gz)) { k = cand[i][1]; break; } }
    if (seeCache.size > 64) seeCache.clear();
    seeCache.set(key, { k, t: clock });
    return k;
  }
  // the footway links the rest of his pack is routed along right now (-> count), so his own route is charged a little
  // extra on them and goes round the block the other way when there is one (AUDIT_2026-11-02 section 6.2: every lad
  // took the same node and the same route - single file). One Map, cleared per search.
  const usedLinks = new Map();
  const linkKey = (a, b) => (a < b ? a * 1048576 + b : b * 1048576 + a);
  function packLinks(m) {
    usedLinks.clear();
    for (const o of m.pack.lads) {
      if (o === m || o.state !== 'ok' || !o.route) continue;
      for (let i = Math.max(1, o.routeI || 0); i < o.route.length; i++) { const k = linkKey(o.route[i - 1], o.route[i]); usedLinks.set(k, (usedLinks.get(k) || 0) + 1); }
    }
    return usedLinks.size ? usedLinks : null;
  }
  const LINK_CHARGE = 9;   // m of extra cost per packmate already on a link
  // where he makes for round the buildings: his own side of you (his bearing - eshay_brain.js CHASE.bearings), so two
  // lads route to different footpath nodes; a lad peeling off makes for where he's going, not you
  function routeTarget(m) {
    const g = m.goal, d = Math.hypot(m.x - player.x, m.z - player.z);
    if (B.peeled(m) || d <= 15) return nodeSeeing(g.x, g.z);
    // (far off: the route goes to your side, not the flank point beside you, which moves - the route would flip-flop)
    const b = m.bear || 0;
    if (b === 0 || b === 180) return nodeSeeing(player.x, player.z);
    const ux = (player.x - m.x) / (d || 1), uz = (player.z - m.z) / (d || 1), side = b < 0 ? 1 : -1, off = 3.5;
    return nodeSeeing(player.x - uz * side * off, player.z + ux * side * off);
  }
  function steer(m, dt) {
    const g = m.goal;
    m.routeAge = (m.routeAge ?? 0) + dt;
    if (m.stuck > 0 && !m.route) { m.forceT = 2.5; m.steerT = 0; }    // (up against something the straight line missed: the footpaths)
    m.forceT = (m.forceT ?? 0) - dt;
    if ((m.steerT = (m.steerT ?? 0) - dt) <= 0) {
      // (under the simulation LOD a lad past ~45-55 m looks for his way half as often, and keeps a route longer)
      const far = ctx.simLod && m.d > (m.farSteer ? ESHAY_SIMLOD.activeIn : ESHAY_SIMLOD.activeOut); m.farSteer = far;
      m.steerT = (far ? 0.5 : 0.25) + R() * 0.1;
      if (!net || (m.forceT <= 0 && lineClear(m.x, m.z, g.x, g.z))) { m.route = null; m.way = null; }
      else {
        const tk = routeTarget(m);
        if (!m.route || m.routeTo !== tk || m.routeAge > (far ? 4 : 2.5)) { m.route = routeNodes(nearestNode(m.x, m.z), tk, 6000, packLinks(m)); m.routeTo = tk; m.routeAge = 0; m.routeI = 0; stats.routes++; }
        m.way = null;
        if (m.route) {
          let best = -1;
          for (let i = m.routeI; i < Math.min(m.route.length, m.routeI + 8); i++) { const N = net.nodes[m.route[i]]; if (lineClear(m.x, m.z, N.x, N.z)) best = i; }
          if (best >= 0) {
            const N = net.nodes[m.route[best]];
            // (at the route's end, the node that can see you: straight at you from here)
            if (best === m.route.length - 1 && Math.hypot(N.x - m.x, N.z - m.z) < 1.2) { m.route = null; m.forceT = 0; }
            else { m.routeI = best; m.way = { x: N.x, z: N.z }; }
          } else m.route = null;                                   // (knocked off it: plan again)
        }
      }
    }
    if (m.way) {
      if (Math.hypot(m.way.x - m.x, m.way.z - m.z) < 0.9) m.steerT = 0;   // there: the next bit
      g.x = m.way.x; g.z = m.way.z; g.face = null;
    }
    // wedged somewhere (no headway for 2.5 s while he means to run): put him on the footpath ahead - out of sight, or
    // when it's only a step away (fun over realism: a chaser never stands frozen against a wall)
    const ox = m.progX ?? m.x, oz = m.progZ ?? m.z;
    if (Math.hypot(m.x - ox, m.z - oz) > 1 || g.speed < 2 || m.windup > 0 || Math.hypot(g.x - m.x, g.z - m.z) < 1.5) { m.progX = m.x; m.progZ = m.z; m.progT = 0; }
    else if ((m.progT = (m.progT ?? 0) + dt) > 2.5 && net) {
      m.progT = 0;
      // (the next footpath node on his way at least 2 m off, that nobody's standing on)
      const free = N => N && inRange(Math.hypot(N.x - m.x, N.z - m.z), [2, 12]) && okSpot(N.x, N.z, true) && !list.some(o => o !== m && o.state === 'ok' && Math.hypot(o.x - N.x, o.z - N.z) < 0.7);
      let N = null;
      if (m.route) for (let i = m.routeI ?? 0; i < m.route.length && !N; i++) { const Q = net.nodes[m.route[i]]; if (free(Q)) N = Q; }
      if (!N) { const k = nodeSeeing(g.x, g.z), Q = k >= 0 ? net.nodes[k] : null; if (free(Q)) N = Q; }
      if (N && ((!inView(m.x, m.z) && !inView(N.x, N.z)) || Math.hypot(N.x - m.x, N.z - m.z) < 3)) {
        m.x = N.x + (R() - 0.5) * 0.4; m.z = N.z + (R() - 0.5) * 0.4; m.kx = m.kz = 0; m.stuck = 0; m.route = null; m.steerT = 0; stats.unstuck++;
      }
    }
  }
  /** can a pack at (x, z) get to you on the footpaths without a long way round (the footway route no more than 1.6x
   *  the straight line + 30 m)? */
  function direct(x, z) {
    if (!net) return true;
    const d = Math.hypot(x - player.x, z - player.z), path = routeNodes(nearestNode(x, z), nodeSeeing(player.x, player.z), 8000);
    if (!path) return false;
    let L = 0; for (let i = 1; i < path.length; i++) { const A = net.nodes[path[i - 1]], Bn = net.nodes[path[i]]; L += Math.hypot(Bn.x - A.x, Bn.z - A.z); }
    return L <= d * 1.6 + 30;
  }
  /** A* over the footway graph between two nodes -> [node...] | null */
  function routeNodes(s, t, max = 6000, charged = null) {   // (charged: Map linkKey -> packmates on the link, each LINK_CHARGE m dearer)
    if (!net || s < 0 || t < 0) return null;
    if (s === t) return [t];
    if (net.comp && net.comp[s] !== net.comp[t]) return null;
    const N = net.nodes, E = net.edges, tx = N[t].x, tz = N[t].z;
    const h = k => Math.hypot(N[k].x - tx, N[k].z - tz);
    const g = new Map([[s, 0]]), came = new Map(), heap = [[h(s), s]];
    const push = it => { heap.push(it); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let k = i; if (l < heap.length && heap[l][0] < heap[k][0]) k = l; if (r < heap.length && heap[r][0] < heap[k][0]) k = r; if (k === i) break; [heap[k], heap[i]] = [heap[i], heap[k]]; i = k; } } return top; };
    let n = 0;
    while (heap.length && n++ < max) {
      const [f, v] = pop(), gv = g.get(v);
      if (v === t) { const path = [t]; let k = t; while (came.has(k)) { k = came.get(k); path.push(k); } return path.reverse(); }
      if (f > gv + h(v) + 1e-6) continue;                          // (a stale entry)
      for (const ei of N[v].adj) {
        const e = E[ei]; if (e.dead) continue;
        const w = e.a === v ? e.b : e.a, c = gv + (e.len || 1) + (charged ? (charged.get(linkKey(v, w)) || 0) * LINK_CHARGE : 0);
        if (c < (g.get(w) ?? Infinity)) { g.set(w, c); came.set(w, v); push([c + h(w), w]); }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ per step
  let stepN = 0, restSeq = 0;
  /** ESHAY_REST: does pack P sit this step out (calm, unseen, away from you; its time is added to its next step) */
  function packRests(P, far, wanted, held, dt) {
    P.restSeq ??= restSeq++;
    return eshayPackRests(P, { far, wanted, five: five.on || wanted >= C5.wanted, held, step: stepN, dt, sim: !!ctx.simLod });
  }
  // Memory (iPhones: ctx.sleepBodies, src/main.js): a pack nobody is near - dormant past SLEEP_FAR m, or gone - has its
  // bodies put away (people.js Human.sleep: the rig, its mixer, bone texture and kit freed; the lad himself, his place
  // and his look kept). Back in play they are built again one lad a step (a rig and a kit are ~10 ms), each hidden until
  // his is ready (pose: show). On a desktop nothing sleeps: every lad keeps his body, as before.
  const SLEEP = !!ctx.sleepBodies, SLEEP_FAR = HIDE + 90, wakeQ = [];
  stats.slept = 0; stats.woken = 0;
  function sleepPack(P) {
    if (!SLEEP) return;
    P.dormant = true;
    for (const m of P.lads) if (!m.h.asleep && !m.h.rag && !m.ctrl && m.h.sleep()) stats.slept++;
  }
  function wantAwake(P) {
    P.dormant = false;
    if (!SLEEP) return;
    for (const m of P.lads) if (m.h.asleep && !m.wakeQ) { m.wakeQ = true; wakeQ.push(m); }
  }
  function wakeOne() {
    while (wakeQ.length) {
      const m = wakeQ.shift(); m.wakeQ = false;
      if (!m.h.asleep || m.pack.dormant || m.pack.mode === 'gone') continue;   // (put away again before his turn came)
      if (m.h.wake(!!ctx.crowd)) { stats.woken++; return; }   // (with the GPU crowd: back in it - no rig built until he's near)
    }
  }
  function update(dt) {
    clock += dt; stepN++;
    hookShared();                               // (online: the room's answers to a hangout group's claim)
    B.stepDirector(D, dt);
    if (globalThis.__newPlayer?.shielded?.()) D.cdT = Math.max(D.cdT, 1);   // new-player grace (src/newplayer.js): no pack starts taunting you
    const q = dressQ.shift();
    if (q?.pendingLook) { dress(q, q.pendingLook); q.pendingLook = null; }
    wakeOne();
    policeT -= dt;
    if (policeT <= 0) { policeT = 0.25; policeNow = policeState(); }
    trackPlayer(dt);                            // (your velocity: where the chase aims)
    assignHangouts(dt);                         // the hangout groups near you (Phase 3)
    fiveStars(dt);                              // five stars: who's after you (Phase 3)
    const held = ctx.held?.();
    const py = (player.y ?? W.groundY(player.x, player.z)) + EYE - 0.1;
    const pl = { x: player.x, z: player.z, vx: pv.x, vz: pv.z, hp: player.hp, driving: player.driving || null, riding: player.riding || null, down: player.down > 0 };
    const wanted = policeNow?.wanted || 0;
    for (const P of packs) {
      // ---- recycling (like the crowd): gone packs come back, far-off packs move near you, out of sight (a hangout
      //      group: assignHangouts puts it at a spot again)
      if (P.mode === 'gone') {
        if (P.spot) freeSpot(P);
        P.respawnT -= dt;
        for (const m of P.lads) { m.h.root.visible = false; m.present = false; }
        sleepPack(P);
        if (!P.ambient && P.respawnT <= 0 && !recycle(P)) P.respawnT = 5;
        continue;
      }
      const live = P.lads.filter(m => m.state !== 'gone');
      let cx = 0, cz = 0; for (const m of live) { cx += m.x; cz += m.z; }
      cx /= live.length || 1; cz /= live.length || 1;
      const far = Math.hypot(cx - player.x, cz - player.z);
      if (P.mode === 'roam' && !P.ambient && far > RECYCLE && Math.hypot(player.x - P.zone.x, player.z - P.zone.z) < ZONE_R + 120) { if (recycle(P)) continue; }
      { const sh = SH(); if (sh && P.mode === 'roam' && !P.ambient && !sh.owns(cx, cz) && !groupInView(P)) { hideGroup(P); P.mode = 'gone'; P.respawnT = 5; continue; } }   // (online: an area handed to another player - their pack now)
      if (far > HIDE + 60 && (P.mode === 'roam' || (P.mode === 'hang' && !P.drift))) {   // dormant
        for (const m of P.lads) { m.h.root.visible = false; m.present = false; }
        P.hidden = true;
        if (far > SLEEP_FAR) sleepPack(P);
        continue;
      }
      wantAwake(P);
      if (P.mode === 'roam' && ctx.combat?.standover?.(P, dt)) continue;   // src/combat.js has them: standing over a lone passer-by
      // ---- off screen and away from you: every 3rd step (ESHAY_REST)
      if (packRests(P, far, wanted, held, dt)) {
        P.restDt = (P.restDt || 0) + dt; stats.rests++;
        for (const m of P.lads) if (!m.h.rag) m.h.root.visible = m.present;   // (shown: main.js cullPeople sees them come into view)
        continue;
      }
      const pdt = dt + (P.restDt || 0); P.restDt = 0;
      // ---- senses: one lad looks each step (round robin)
      if (P.mode === 'roam' || P.mode === 'taunt' || P.mode === 'hang') {
        P.eye = ((P.eye ?? 0) + 1) % Math.max(1, live.length);
        const m = live[P.eye];
        if (m && m.state === 'ok' && Math.hypot(m.x - player.x, m.z - player.z) < ESH.notice + 4) {
          const s = perceive(env, { x: m.x, z: m.z, y: W.groundY(m.x, m.z) + EYE, heading: m.heading }, { x: player.x, z: player.z, y: py, loud: false });
          if (s.saw) P.seenT = 0;
        }
      }
      P.seenT = (P.seenT ?? 9) + pdt;
      const threat = B.policeThreat(cx, cz, policeNow);
      if (threat) threat.police = true;
      handle(P, B.stepPack(D, P, { dt: pdt, R, player: pl, seen: P.seenT < 0.6, threat, wanted, unseen: lostToView }));
      if (P.mode === 'gone') continue;
      // ---- a hangout group that's up and off (a fight, the chase): off the seats and the wall, phones away; back to
      //      its spot when it's over
      if (P.lastMode === 'hang' && P.mode !== 'hang') {
        for (const m of P.lads) unsettle(m); P.drift = null;
        if (P.hangId && !P.detached && SH()) claimWant(P);   // (provoked: claimed with the room once within its reach - claimStep)
      }
      claimStep(P);
      if (P.mode === 'hang' && P.lastMode && P.lastMode !== 'hang') backToSpot(P);
      P.lastMode = P.mode;
      if (P.mode === 'gone') continue;
      // ---- bodies
      const talking = held && (P.mode === 'roam' || P.mode === 'hang') && P.lads.some(m => held.has(m));
      if (P.mode === 'roam') roamBodies(P, pdt, talking, held);
      else if (P.mode === 'hang') hangBodies(P, pdt, talking, held);
      const onFoot = P.mode === 'leave' && P.leaveFoot && net && leaveBodies(P, pdt);   // (walking off along the footpaths, not straight out)
      const cg = chaserGroup(P); cg.length = 0;                     // (the chase: this pack's runners in the one list of everyone after you - src/sim/chasers.js)
      for (const m of P.lads) {
        if (m.state === 'gone') continue;
        if (m.state === 'down' || m.upT > 0) { m.speed = 0; continue; }   // (down, or getting up: see pose)
        if (P.mode === 'chase' && m.state === 'ok') steer(m, pdt);         // (round the buildings, not into them)
        if (((P.mode !== 'roam' && P.mode !== 'hang') || m.state === 'flee') && !(onFoot && m.state === 'ok')) moveLad(m, m.goal.x, m.goal.z, m.state === 'ok' && m.staggerT > 0 ? 0 : m.goal.speed, pdt, m.goal.face);
        if (P.mode === 'chase' && m.state === 'ok') putChaser(cg, m, m.x, m.z, Math.sin(m.heading) * m.speed, Math.cos(m.heading) * m.speed);
        // a look back over his shoulder as he peels off (eshay_brain.js peelOff)
        if (m.lookBack > 0) { m.h.lookYaw = clamp(rel(m, player.x, player.z), -1.1, 1.1); m.lookedBack = true; }
        else if (m.lookedBack) { m.lookedBack = false; m.h.lookYaw = 0; }
      }
      separate(P, pdt);
      P.hidden = far > HIDE;
      for (const m of P.lads) pose(P, m, pdt);
    }
    playerContact(dt);
    bubbles(dt);
    updatePuffs(dt);
  }
  function roamBodies(P, dt, talking, held) {
    const up = B.standing(P), lead = up[0];
    if (!lead) return;
    if (!P.wk.ok) { const k = nearestNode(lead.x, lead.z); if (k >= 0) { placeWalker(P.wk, k); } }
    if (talking) {                                               // someone's talking to one of them: they stop for it
      for (const m of up) { m.speed = 0; if (held.has(m)) turnTo(m, player.x, player.z, dt); }
      return;
    }
    const dl = Math.hypot(P.wk.x - lead.x, P.wk.z - lead.z);
    if (P.wk.ok && dl < 1.6) stepWalker(P.wk, ESH.speed.walk, dt);
    if (P.wk.ok) moveLad(lead, P.wk.x, P.wk.z, dl > 3 ? ESH.speed.catchUp : ESH.speed.walk * 1.1, dt);
    const h = P.wk.ok ? P.wk.heading : lead.heading;
    up.forEach((m, k) => {
      if (k === 0) return;
      const s = slotFor(P, m, k, lead.x, lead.z, h), d = Math.hypot(s.x - m.x, s.z - m.z);
      moveLad(m, s.x, s.z, d > 6 ? 3.6 : clamp(ESH.speed.walk + d * 0.9, 0.6, ESH.speed.catchUp), dt);
      if (d > 25 && P.hidden) { m.x = s.x; m.z = s.z; }            // fell behind somewhere nobody's looking
    });
  }
  // walking off (the fight's over, the chase is called off): the leader onto the footpath nearest him and along it away
  // from you, the others behind him in the wedge - not straight out across the street then a snap into the wedge
  // (AUDIT_2026-11-02 section 6.5). -> false when there is no footpath to hand (the brain's straight-away goals stand)
  function placeWalkerAway(wk, k, px, pz) {
    const N = net.nodes[k]; if (!N.adj.length) return false;
    let best = -1, bd = -Infinity;
    for (const ei of N.adj) {
      const e = net.edges[ei], o = net.nodes[e.a === k ? e.b : e.a], vx = o.x - N.x, vz = o.z - N.z, vl = Math.hypot(vx, vz) || 1;
      const away = ((N.x - px) * vx + (N.z - pz) * vz) / (vl * (Math.hypot(N.x - px, N.z - pz) || 1)) - (e.cross ? 0.5 : 0);
      if (away > bd) { bd = away; best = ei; }
    }
    if (best < 0) return false;
    const e = net.edges[best];
    Object.assign(wk, { edge: best, from: k, to: e.a === k ? e.b : e.a, t: 0, waiting: false, waitT: 0, ok: true });
    walkerPos(wk);
    return true;
  }
  function leaveBodies(P, dt) {
    const up = B.standing(P), lead = up[0];
    if (!lead) return false;
    if (!P.wk.ok) { const k = nearestNode(lead.x, lead.z); if (k < 0 || Math.hypot(net.nodes[k].x - lead.x, net.nodes[k].z - lead.z) > 12 || !placeWalkerAway(P.wk, k, player.x, player.z)) { P.leaveFoot = false; return false; } }
    const dl = Math.hypot(P.wk.x - lead.x, P.wk.z - lead.z);
    if (dl < 1.6) stepWalker(P.wk, ESH.speed.leave, dt);
    moveLad(lead, P.wk.x, P.wk.z, dl > 3 ? ESH.speed.catchUp : ESH.speed.leave, dt);   // (the look back is the head's - lookYaw above - never the body's)
    const h = P.wk.heading;
    up.forEach((m, k) => {
      if (k === 0) return;
      const s = slotFor(P, m, k, lead.x, lead.z, h), d = Math.hypot(s.x - m.x, s.z - m.z);
      moveLad(m, s.x, s.z, d > 6 ? 3.6 : clamp(ESH.speed.leave + d * 0.9, 0.6, ESH.speed.catchUp), dt);
    });
    return true;
  }
  const fixed = m => m.settled && (m.sitting || m.squat) && m.pack.mode === 'hang';   // (sat down: nobody shoves him about)
  function separate(P, dt) {
    const L = P.lads;
    for (let i = 0; i < L.length; i++) {
      const a = L[i]; if (a.state === 'gone' || a.state === 'down' || fixed(a)) continue;
      a.x += a.kx * dt; a.z += a.kz * dt; a.kx *= Math.pow(0.02, dt); a.kz *= Math.pow(0.02, dt);
      for (let j = i + 1; j < L.length; j++) {
        const b = L[j]; if (b.state === 'gone' || b.state === 'down' || fixed(b)) continue;
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
        if (d < 0.7 && d > 1e-4) { const k = (0.7 - d) * 0.5 / d; a.x -= dx * k; a.z -= dz * k; b.x += dx * k; b.z += dz * k; }
      }
      const px = a.x - player.x, pz = a.z - player.z, pd = Math.hypot(px, pz);
      if (pd < 0.75 && pd > 1e-4 && !player.driving) { a.x += px / pd * (0.75 - pd); a.z += pz / pd * (0.75 - pd); }
      _p.x = a.x; _p.z = a.z; world.col.resolve(_p, 0.3, W.groundY(a.x, a.z));
      if (W.walkable(_p.x, _p.z)) { a.x = _p.x; a.z = _p.z; }
    }
  }
  function pose(P, m, dt) {
    const h = m.h;
    const show = m.state !== 'gone' && !P.hidden && !m.pendingLook && !h.asleep;   // (asleep: hidden until his rig is built again)
    m.present = show;                          // (in the world: the traffic's obstacles use this, never render visibility)
    if (!h.rag) h.root.visible = show;
    const knife = h.__knife; if (knife) knife.visible = show && m.knife && m.state === 'ok';
    if (m.pointT > 0 && (m.pointT -= dt) <= 0) { const a = h._glb?.actions?.Punch; if (a) a.paused = false; }
    // back up from a punch knockout (a car's ragdoll gets them up itself): the GetUp clip, quickened (src/combat.js
    // GETUP), before they go anywhere - they used to stand straight up out of the lying pose
    if (h.rag) m.wasRag = true;
    const down = m.state === 'down';
    if (m.wasDown && !down && !m.wasRag && show && h.glb) { m.upT = h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }).dur; m.upAge = 0; }
    if (!down) m.wasRag = false;
    m.wasDown = down;
    let getup = false;
    if (m.upT > 0) { m.upT -= dt; m.upAge += dt; getup = GETUP.clipT(m.upAge) < 1.2; }
    if (!show) return;
    // at their spot: sitting on a ledge / bench (people.js seatPose), squatting (the Sit clip at kerb height on nothing:
    // the rig has no squat clip), leaning back on a wall (the body tipped back from the feet)
    const sat = !down && !getup && fixed(m);
    if (sat) { const sp = sitPoseOf(m); h.legFix = sp.legFix; h.setPos(sp.x, sp.y, sp.z, sp.heading); }
    else h.setPos(m.x, W.groundY(m.x, m.z), m.z, m.heading);
    if (!h.rag) h.root.rotation.x = !down && !getup && m.lean && m.settled && P.mode === 'hang' && m.speed < 0.1 ? -0.1 : 0;
    h.windup = m.state === 'ok' ? m.windup : 0;
    h.update(dt, sat ? 0 : m.speed, down || getup ? 'down' : sat ? 'sit' : 'walk');
  }
  // the player running into them, or riding a Lime / e-bike into them, or driving at them
  function playerContact(dt) {
    const car = player.driving;
    for (const m of list) {
      if (m.state !== 'ok' && m.state !== 'flee') continue;
      const P = m.pack;
      if (car && !car.elevated && Math.abs(car.v || 0) > 3 && carGap(car, m.x, m.z) < 0.3) {
        if (B.carHitLad(D, P, m)) {
          stats.carHits++;
          Ragdolls.hit(m.h, m, { car, player: true, key: 'downT', state: 'down', onUp });
          ctx.crime?.crime?.('ped', 0.5);
          speak(P, m, 'down_afraid', true);
        }
        continue;
      }
      if (player.riding && (player.riding.v || 0) > 3 && Math.hypot(m.x - player.x, m.z - player.z) < 0.85 && m.state === 'ok') {
        hitLad(m, 35, player.x, player.z);
        player.riding.v *= 0.3; sfx.crash?.();
      }
    }
  }
  function hitLad(m, dmg, fx, fz) {
    const P = m.pack, r = B.hitLad(D, P, m, dmg, R);
    if (!r) return false;
    const d = Math.hypot(m.x - fx, m.z - fz) || 1;
    m.kx = (m.x - fx) / d * 5; m.kz = (m.z - fz) / d * 5;
    m.h.hurtT = 0.35; m.h.windup = 0;
    if (r.kind === 'ko') { stats.knockouts++; ctx.peds?.scare?.(m.x, m.z, 14); }
    handle(P, r.events);
    return true;
  }

  // ------------------------------------------------------------------ bubbles over their heads
  const _v = new THREE.Vector3();
  function bubbles(dt) {
    const cam = ctx.camera; if (!cam || !bubbleHost) return;
    for (const m of list) {
      if (!m.bubble) continue;
      m.bubbleT -= dt;
      if (m.bubbleT > 0 && m.state !== 'gone' && m.h.root.visible && Math.hypot(m.x - player.x, m.z - player.z) < 40) {
        _v.set(m.x, W.groundY(m.x, m.z) + 2.25 * (m.height || 1), m.z).project(cam);
        if (_v.z < 1) { m.bubble.style.display = 'block'; m.bubble.style.left = ((_v.x + 1) / 2 * view.w) + 'px'; m.bubble.style.top = ((1 - _v.y) / 2 * view.h) + 'px'; }
        else m.bubble.style.display = 'none';
      } else m.bubble.style.display = 'none';
    }
  }

  // ------------------------------------------------------------------ first placement: each pack in its part of town
  // (the hangout groups wait in the pool: assignHangouts puts them at the occupied spots near you)
  for (const P of packs) { if (P.ambient) continue; if (!recycle(P, false, false)) { P.mode = 'gone'; P.respawnT = 5; } P.cdT = 20; }

  return {
    list, packs, director: D, stats, zones,
    /** online: this screen runs lad m for the room (relayed: src/main.js registerOnlineNpcs) - a walking pack (its area's
     *  owner's), the chase, or a hangout group it detached; a computed hangout group is every screen's own */
    /** online: the room's shared world - fn() -> online.shared or null (src/main.js WORLD:PEOPLE) */
    setShared: fn => { ctx.shared = fn; },
    relayed: m => packRelayed(m.pack),
    /** online: the relay's animation byte for lad m (src/eshay_brain.js netAnim: down only when really knocked down) */
    netAnim: B.netAnim,
    look: () => B.eshayLook(R, { height: ESH.heights[Math.floor(Math.random() * ESH.heights.length)] }),   // (the online mode dresses other players' eshays with it)
    spots, ambient,                       // the hangouts (src/eshay_hangouts.js) and their pool of groups
    update,
    /** traffic obstacles: lads on a carriageway (main.js onTrafficHit -> carHit) */
    obstacles(out) {
      for (const m of list) {
        if ((m.state !== 'ok' && m.state !== 'flee') || !(m.present ?? m.h.root.visible) || !W.isRoad(m.x, m.z)) continue;
        out.push({ x: m.x, z: m.z, r: 0.35, kind: 'eshay', m, push: (dx, dz) => { m.x += dx; m.z += dz; } });
      }
    },
    /** an AI car ran into lad ob.m (main.js onTrafficHit) */
    carHit(ob, car) {
      const m = ob.m, P = m?.pack;
      if (!P || !B.carHitLad(D, P, m)) return false;
      stats.carHits++;
      Ragdolls.hit(m.h, m, { car, key: 'downT', state: 'down', onUp });
      if (Math.hypot(m.x - player.x, m.z - player.z) < 40) ctx.subtitle?.('Ooh — that eshay just got cleaned up by a car.', 2.5, false);
      return true;
    },
    /** a blast knocked lad m out (main.js rpgNpcBlast): o, how it throws him (Ragdolls.hit's) */
    throwLad(m, o) { o.key = 'downT'; o.state = 'down'; o.onUp = onUp; return Ragdolls.hit(m.h, m, o); },
    /** a street weapon hit lad m (src/combat.js strikeAt via main.js): dmg, from (fx, fz) -> true if it landed */
    hitBy(m, dmg, fx, fz) { return m?.state === 'ok' && hitLad(m, dmg, fx, fz); },
    /** the player's punch facing (fx, fz): -> true if it landed on a lad */
    punch(fx, fz) {
      let hit = false;
      for (const m of list) {
        if (m.state !== 'ok' || !m.h.root.visible) continue;
        const dx = m.x - player.x, dz = m.z - player.z, d = Math.hypot(dx, dz);
        if (d < 1.9 && (dx * fx + dz * fz) / (d || 1) > 0.35) hit = hitLad(m, rnd(20, 28) + (player.speed > 3 ? 8 : 0), player.x, player.z) || hit;
      }
      return hit;
    },
    /** minimap: dot(x, z, colour, r) */
    drawMap(dot) {
      for (const m of list) {
        if (m.state === 'gone' || !m.h.root.visible || Math.abs(m.x - player.x) > 70 || Math.abs(m.z - player.z) > 70) continue;
        dot(m.x, m.z, B.hostile(m.pack) ? '#ff7a1a' : '#c9a26b', 2.6);
      }
    },
    /** lad m's AI brain decided to have a go (talking to him, src/cityai.js scuffle): his pack comes at you now */
    provoke(m) { return !!m?.pack && B.provoke(D, m.pack); },
    /** a pack is having a go at you (the Triple Zero prompt; not the five-star chase: the police are already coming) */
    threat: () => packs.some(P => (P.mode === 'taunt' || P.mode === 'attack') && B.standing(P).some(m => m.d < 35)),
    /** lads chasing you right now (five stars) */
    chasing: () => B.chasing(packs),
    /** the player respawned: nobody's still at it; knives away */
    onRespawn() { B.calmAll(D, packs); for (const m of list) { m.knife = false; m.windup = 0; if (m.h.__knife) m.h.__knife.visible = false; } },
    // ---- debug (window.__game.eshays)
    /** put pack i (default: the nearest zone's) at (x, z), roaming, ready to notice you */
    debugSpawn(x = player.x - 18, z = player.z, i = 0) {
      const P = packs[i]; const k = nearestNode(x, z); if (k < 0) return null;
      respawn(P, k, false); P.cdT = 0; D.cdT = 0; P.hidden = false;
      return { pack: P.id, size: P.size, at: { x: P.wk.x, z: P.wk.z } };
    },
    debugState: () => packs.map(P => ({ id: P.id, zone: P.zone.name, mode: P.mode, size: P.size, dealt: P.dealt, cdT: +P.cdT.toFixed(1),
      spot: P.spot?.id ?? null, drift: P.drift ? P.drift.S.id : null, chaseCd: +(P.chaseCd || 0).toFixed(1), hunting: !!P.hunting,
      lads: P.lads.filter(m => m.state !== 'gone').map(m => ({ s: m.state, x: +m.x.toFixed(1), z: +m.z.toFixed(1), d: +Math.hypot(m.x - player.x, m.z - player.z).toFixed(1), hp: m.hp,
        knife: m.knife, w: +m.windup.toFixed(2), v: m.voice, act: m.slot && P.mode === 'hang' ? (m.settled ? m.slot.act : 'walking') : null, phone: !!m.h.phoneOn, shown: !!m.h.root.visible })) })),
    /** put a hangout group at spot id (default: the nearest spot to you) now, seen or not -> its state */
    debugHang(id = null) {
      const S = id ? spots.find(s => s.id === id) : spots.slice().sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))[0];
      if (!S) return null;
      const P = (S.pack && S.pack.ambient ? S.pack : null) || ambient.find(Q => Q.mode === 'gone') || ambient[0];
      if (!P) return null;
      settleAt(P, S, true); P.hidden = false;
      return { pack: P.id, spot: S.id, name: S.name, size: B.standing(P).length, acts: B.standing(P).map(m => m.slot.act) };
    },
    /** send a hunting pack at you now (five stars) */
    debugHunt: () => sendHunters(C5.maxLads),
    debugFive: () => ({ ...five, chasing: B.chasing(packs), wanted: policeNow?.wanted || 0 }),
  };
}
