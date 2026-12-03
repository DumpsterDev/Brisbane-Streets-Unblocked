// The Water Police (Phase 5, multi-launch 2026-10-17): when you're wanted out on the river - at the helm of a stolen
// CityCat, on a jet ski, or swimming - QPS police launches come out after you, more of them the higher your wanted
// level (as the street units do, src/crime.js: there min(4, stars) cars; here 1 launch at 1-2 stars, 2 at 3, 3 at 4-5;
// phones 1, then 2 at 4-5). Each comes from its own side (astern, ahead, abeam - out of sight where it can) and has a
// job: the 'tail' runs you down from behind and sits on your quarter, the 'cut' gets out ahead and crosses your bow,
// the 'flank' takes your other side - stopped, you're boxed in; under way, the one alongside rams you now and then.
// They keep eyes on you (the stars don't fade while they're about), call on the PA, flash the light bar (the police
// cars' red / blue, with their glow: src/vehicle-lights.js beaconSource), the searchlight on you after dark, whoop the
// siren, throw spray and a wake. Alongside with you stopped for a few seconds: boarded (busted). Rammed: knocked about,
// their officers staggered or over the side (src/ferry/policecrew.js: the officers, who shoot from 3 stars). When it's
// over (no stars, you're off the water, out of their stretch of river) they head off and are gone out of sight.
//
// With them (2026-10-18), the police jet skis (SKIS: 1 at 2-3 stars, 2 at 4-5; phones 1 at 5): fast and quick to
// turn, each with one officer astride (src/ferry/policecrew.js: the street officer, shooting one-handed from 3 stars).
// They weave at your side, cut across your bow, swing in and bump you; stopped, they sit at your bow and stern quarters
// while the launches come alongside (any of them can board you). Rammed hard - your ferry, your jet ski - the rider goes
// in and swims; the ski drifts and is gone once out of sight. The same instanced draw as the launches (policemodel.js).
//
// Kinematic steering that looks ahead for the bank; kept off the ferries' hulls, each other and you in the water. All
// the launches are ONE instanced draw (src/ferry/policemodel.js: near and far versions, the crew's stand-ins); the
// searchlight beam one more after dark; the officers near you are the game's own people (policecrew.js, the shared rig
// budget). No allocation per step.
//
//   const pb = createPoliceBoat(ctx, net)    ctx: { scene, player, crime(), sfx, subtitle, radio(), water(), traffic(),
//                                              swat(), population, phone, night(), vlights(), river(), camera, ferries() }
//   pb.update(dt, F)                         F: the ferry you have (mode 'player' and you're aboard) or null
//   pb.boxes(out) / pb.box()                 their footprints for your ferry's collisions (all of them / the first)
//   pb.hit(speed, L)                         your ferry rammed launch L (a box's ref)
//   pb.launches / pb.skis / pb.units (both) / pb.B (the first) / pb.crew / stats / warm(on) / reset() / debugState()
import * as THREE from '../../vendor/three/three.module.js';
import { RIVER_Y } from '../water/query.js';
import { HULL } from './route.js';
import { obbPush } from './boat.js';
import { AudioLog } from '../audiolog.js';   // the audio play log (F9)
import { sight } from '../sight.js';
import { beaconPhase } from '../vehicle-lights.js';
import { createLaunchMeshes, LAUNCH, LAMPS, SEARCHLIGHT, VAR, SKI, SKI_LAMPS } from './policemodel.js';
import { createLaunchCrew } from './policecrew.js';
import { policeSay, policeLine } from './policelines.js';   // (every line they say: one table)

// (2026-10-17: a stolen ferry does 120 km/h now - src/ferry/boat.js boost 33.4 m/s - so the launches top out at ~133 km/h,
//  5 m/s^2, and move in sub-steps of at most 1.5 m: never through the bank at that speed)
// (2026-10-18, the owner: on the water it ended too easily - stopped a moment, boarded in 6 s. "They need to keep
//  shooting me until I die": from the stars they shoot at (3+: src/ferry/policecrew.js) there's no boarding and no
//  holding fire - they fire until you're down (the game's own end, src/main.js hurtPlayer) or you get away. At 1-2 stars
//  (no guns) they board you only when you've given up: stopped dead, no throttle, SURRENDER.still s (SURRENDER.hurt s
//  badly hurt). Quicker out, too: the first in 4 s, the next 2.5-4.5 s apart.)
export const POLICE_BOAT = Object.freeze({ len: LAUNCH.len, wid: LAUNCH.wid, vmax: 37, accel: 5, turn: 1.0, step: 1.5, spawnAfter: 4, nextAfter: [2.5, 4.5], bustAfter: 4, seeR: 300, far: 180 });   // (seeR: open water - a launch keeps you in sight 300 m off: the stars hold while they come)
// (v: 'stopped' - a jet ski or a swimmer; vFerry: a 40 t hull with no throttle still carries a little way, pushed about)
/** online: the relay's state byte of launch / ski L (main.js 'launch'): bit 0 a ski, bit 1 its lights going, bit 2 a
 *  ski with nobody astride (its rider over the side) */
export function launchNetState(L) { return ((L.ski ? 1 : 0) | (!L.leaving && !L.parked && !L.riderless ? 2 : 0) | (L.ski && L.riderless ? 4 : 0)) & 255; }
export const GUNS = 3;   // (the stars the officers shoot from: src/ferry/policecrew.js crewStep)
export const SURRENDER = Object.freeze({ v: 0.6, vFerry: 1.3, still: 18, hurt: 6, hp: 30, hold: 8, holdHurt: 3 });
// how many launches by wanted level (index: stars)
export const LAUNCHES = Object.freeze({ pc: [0, 1, 1, 2, 3, 3], phone: [0, 1, 1, 1, 2, 2] });
// the police jet skis: ~122 km/h, quick to turn, sub-steps of 1 m; how many by stars
export const POLICE_SKI = Object.freeze({ len: SKI.len, wid: SKI.wid, vmax: 34, accel: 9, turn: 2.3, step: 1.0, spawnAfter: 4, nextAfter: [3, 6], bustAfter: 6, seeR: 300, far: 140,
  cut: 2.6, cutEvery: [8, 14], ramEvery: [6, 11], ramT: 1.6 });
// (phones: one, at 5 stars only - the 4-star phone chase measured 248 draws median with one: the top of the budget)
export const SKIS = Object.freeze({ pc: [0, 0, 1, 1, 2, 2], phone: [0, 0, 0, 0, 0, 1] });
const ROLES = ['tail', 'cut', 'flank'];
const SO = Object.freeze({ r: 6, far: 250 });
const TRY = Object.freeze([0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.8, -1.8, 2.4, -2.4]);   // (headings tried round the bank)   // (sight: a launch-sized thing)
const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// (what they say: src/ferry/policelines.js - the PA by what you're on, the bust by how it ended)
const PA = { ferry: 'pa_ferry', jetski: 'pa_jetski', swim: 'pa_swim' };
const BUST = { ferry: 'boarding_ferry', jetski: 'arrest_jetski', swim: 'arrest_swimmer' };

export function createPoliceBoat(ctx, net) {
  const PB = POLICE_BOAT, PS = POLICE_SKI, CAP = ctx.phone ? 2 : 3;
  const COUNT = ctx.phone ? LAUNCHES.phone : LAUNCHES.pc, SKI_COUNT = ctx.phone ? SKIS.phone : SKIS.pc, SKI_CAP = SKI_COUNT[5];
  const meshes = createLaunchMeshes(ctx.scene, CAP + SKI_CAP + 1);
  // someone else in the line of fire (from (x0, z0) to you at (x1, z1)): another ferry, a kayak or tinny on the river
  function segD(px, pz, x0, z0, x1, z1) {
    const dx = x1 - x0, dz = z1 - z0, l2 = dx * dx + dz * dz || 1, t = clamp(((px - x0) * dx + (pz - z0) * dz) / l2, 0.05, 0.95);
    return hyp(x0 + dx * t - px, z0 + dz * t - pz);
  }
  function inLine(x0, z0, x1, z1) {
    for (const O of ctx.ferries?.() || []) if (O.mode !== 'player' && segD(O.B.x, O.B.z, x0, z0, x1, z1) < HULL.wid / 2 + 1.5 && hyp(O.B.x - x1, O.B.z - z1) > HULL.len / 2) return true;
    const rl = ctx.river?.()?.list;
    if (rl) for (let i = 0; i < rl.length; i++) { const c = rl[i]; if (!c.empty && c.crew > 0 && segD(c.x, c.z, x0, z0, x1, z1) < c.spec.wid / 2 + 1.2) return true; }
    return false;
  }
  const crew = createLaunchCrew({ ...ctx, population: ctx.population, phone: ctx.phone, inLine });
  const stats = { spawns: 0, busts: 0, bumps: 0, rams: 0, maxOn: 0, leaves: 0, skiSpawns: 0, maxSkis: 0, cuts: 0, skiRams: 0, skiBumps: 0, skiOff: 0, skiBusts: 0 };   // (skiBusts: boarded with the skis holding you)
  const launches = [], skis = [];
  for (let i = 0; i < CAP; i++) launches.push(newLaunch(i));
  for (let i = 0; i < SKI_CAP; i++) skis.push(newSki(i));
  const units = launches.concat(skis);                       // (everything the chase loops go over: made once)
  function newSki(slot) {
    const S = newLaunch(slot);
    Object.assign(S, { id: 211 + slot * 5, role: 'weave', P: PS, ski: true, side: slot ? -1 : 1, cutT: 0, cutCd: 6, weave: 0, riderless: false });
    S.box.len = PS.len; S.box.wid = PS.wid; S.box.mass = 1.2;   // (kind 'police': your ferry's contacts call hit() for it too)
    return S;
  }
  function newLaunch(slot) {
    return { slot, id: 101 + slot * 7, role: ROLES[slot], P: PB, ski: false, on: false, x: 0, z: 0, y: RIVER_Y, h: 0, v: 0, r: 0, spin: 0, closeT: 0, sinceT: 0, leaveT: 0,
      lineT: 0, sirenT: 0, backT: 0, bumps: 0, spawns: 0, busts: 0, reach: -1, leaving: false, side: 1, ramT: 0, ramCd: 8, wakeT: 0, pitch: 0, roll: 0, dPlayer: 1e9,
      box: { x: 0, z: 0, heading: 0, len: PB.len, wid: PB.wid, kind: 'police', mass: 8, ref: null, vx: 0, vz: 0 }, officers: null, real: false, far: false };
  }
  for (const L of units) L.box.ref = L;
  let chatT = 8, wasWanted = false, skiWait = 0, skiNeed = PS.spawnAfter;
  let waitT = 0, waitNeed = PB.spawnAfter, clock = 0, sirenNear = null, lastKind = 'ferry';
  const say = (id, s = 2.6) => policeSay(ctx, id, { secs: s });
  let stopSayT = 0;

  // ---------------------------------------------------------------- the target: your ferry, your jet ski, you
  const T = { x: 0, z: 0, y: RIVER_Y, h: 0, speed: 0, u: 0, len: 0, wid: 0, kind: null, reach: -1 };
  function target(F) {
    const wt = ctx.water?.();
    const p = ctx.player;
    if (F) { T.kind = 'ferry'; T.x = F.B.x; T.z = F.B.z; T.h = F.B.heading; T.u = F.B.u; T.speed = Math.abs(F.B.u); T.len = HULL.len; T.wid = HULL.wid; T.y = p.y; }
    else if (wt?.mode === 'jetski' && wt.S?.js) { const J = wt.S.js; T.kind = 'jetski'; T.x = J.x; T.z = J.z; T.h = J.heading; T.u = J.v; T.speed = Math.abs(J.v); T.len = 3.2; T.wid = 1.3; T.y = p.y; }
    else if (wt && (wt.mode === 'swim' || wt.mode === 'dive') && wt.S?.kind === 'river') { T.kind = 'swim'; T.x = p.x; T.z = p.z; T.h = p.heading || 0; T.u = 0; T.speed = hyp(p.vx || 0, p.vz || 0); T.len = 1; T.wid = 1; T.y = RIVER_Y - 0.6; }
    else { T.kind = null; return null; }
    const r = net.reachAt(T.x, T.z);
    if (r >= 0) T.reach = r;
    lastKind = T.kind;
    return T;
  }

  // ---------------------------------------------------------------- spawning: out of sight, each from its own side
  function spawnPoint(L, T) {
    // the side its job starts from: the tail astern, the cut ahead, the flank abeam
    const pref = T.h + (L.role === 'tail' ? Math.PI : L.role === 'cut' ? 0 : (Math.random() < 0.5 ? 1 : -1) * Math.PI / 2);
    let best = null, bs = -1e9;
    for (let k = 0; k < 48; k++) {
      const a = pref + (Math.random() - 0.5) * 1.6, d = (ctx.phone ? 130 : 150) + Math.random() * 170;
      const x = T.x + Math.sin(a) * d, z = T.z + Math.cos(a) * d;
      if (!net.open(x, z) || net.reachAt(x, z) !== T.reach || net.clear(x, z) < 10) continue;
      let sc = Math.min(30, net.clear(x, z)) - Math.abs(wrap(a - pref)) * 8 + Math.random() * 5;
      if (sight.ready && !sight.hidden(x, RIVER_Y + 1.5, z, SO)) sc -= 40;   // (out of sight where it can)
      for (const O of units) if (O.on && O !== L && hyp(O.x - x, O.z - z) < 40) sc -= 50;
      if (sc > bs) { bs = sc; best = { x, z }; }
    }
    // (nothing out there in your reach - a short one between bridges: nearer, in sight if it must be; the chase comes)
    if (!best) for (let k = 0; k < 48 && !best; k++) {
      const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 90, x = T.x + Math.sin(a) * d, z = T.z + Math.cos(a) * d;
      if (net.open(x, z) && (T.reach < 0 || net.reachAt(x, z) === T.reach) && net.clear(x, z) >= L.P.wid) best = { x, z };
    }
    return best;
  }
  function spawn(L, T) {
    const p = spawnPoint(L, T); if (!p) return false;
    Object.assign(L, { on: true, x: p.x, z: p.z, ox: p.x, oz: p.z, bestD: 1e9, stuckT: 0, stopSaid: false, boardSaid: false, h: Math.atan2(T.x - p.x, T.z - p.z), v: 6, r: 0, spin: 0, closeT: 0, sinceT: 0, leaveT: 0, reach: T.reach,
      leaving: false, ramT: 0, ramCd: 6 + Math.random() * 6, side: L.ski ? (L.slot ? -1 : 1) : L.slot === 2 ? -1 : 1, sirenLogged: false, backT: 0 });
    L.spawnBearing = Math.atan2(p.x - T.x, p.z - T.z);
    crew.setup(L);
    if (L.ski) {
      Object.assign(L, { v: 12, cutT: 0, cutCd: 5 + Math.random() * 4, weave: Math.random() * 6, riderless: false, empty: false, ramCd: 4 + Math.random() * 4 });
      L.spawns++; stats.skiSpawns++;
      let n = 0; for (const q of skis) if (q.on) n++;
      stats.maxSkis = Math.max(stats.maxSkis, n);
      say('radio_skis', 3);
      return true;
    }
    L.spawns++; stats.spawns++;
    let n = 0; for (const q of launches) if (q.on) n++;
    stats.maxOn = Math.max(stats.maxOn, n);
    say(n === 1 ? 'radio_first' : 'radio_join', 3.2);
    return true;
  }

  // the way to (tx, tz) round your stopped ferry's hull (-> _wp): straight there if the line clears it, else to the corner
  // off the nearer end on its own side, then across to the corner on the far side (local: r to your right, f ahead)
  const _wp = { x: 0, z: 0 };
  function roundHull(L, T, tx, tz) {
    _wp.x = tx; _wp.z = tz;
    const fx = Math.sin(T.h), fz = Math.cos(T.h), rx = -Math.cos(T.h), rz = Math.sin(T.h);
    const lr = (L.x - T.x) * rx + (L.z - T.z) * rz, lf = (L.x - T.x) * fx + (L.z - T.z) * fz;
    const tr = (tx - T.x) * rx + (tz - T.z) * rz, tf = (tx - T.x) * fx + (tz - T.z) * fz;
    const hw = T.wid / 2 + L.P.wid / 2 + 1, hl = T.len / 2 + L.P.len / 2 + 1;
    // (does the line from it to there cross the hull's box, grown by its own half size? Liang-Barsky)
    let t0 = 0, t1 = 1;
    const dr = tr - lr, df = tf - lf;
    for (const [p, q] of [[-dr, lr + hw], [dr, hw - lr], [-df, lf + hl], [df, hl - lf]]) {
      if (p === 0) { if (q < 0) return; continue; }
      const t = q / p;
      if (p < 0) { if (t > t1) return; if (t > t0) t0 = t; } else { if (t < t0) return; if (t < t1) t1 = t; }
    }
    if (t0 > t1) return;
    const end = Math.sign(lf + tf) || Math.sign(lf) || 1, cf = end * (hl + 1.5);
    const cr = (Math.abs(lf) < hl ? (Math.sign(lr) || 1) : (Math.sign(tr) || 1)) * (hw + 1.5);
    _wp.x = T.x + rx * cr + fx * cf; _wp.z = T.z + rz * cr + fz * cf;
  }

  // ---------------------------------------------------------------- per step
  const _f = { x: 0, z: 0 };
  // open water all the way along heading h for d m (marched every 2.5 m: a pier or a point of land between is not open)
  function openAhead(L, h, d) {
    const sx = Math.sin(h), cz = Math.cos(h);
    for (let k = Math.min(2.5, d); ; k = Math.min(d, k + 2.5)) {
      _f.x = L.x + sx * k; _f.z = L.z + cz * k;
      if (!net.open(_f.x, _f.z) || net.reachAt(_f.x, _f.z) !== L.reach) return false;
      if (k >= d) return true;
    }
  }
  // how far it's open along h (up to d)
  function openRun(L, h, d) { const sx = Math.sin(h), cz = Math.cos(h); let k = 2.5; for (; k <= d; k += 2.5) if (!net.open(L.x + sx * k, L.z + cz * k)) break; return k - 2.5; }
  let stillT = 0, sw0 = null;
  /** s you've been stopped dead with no throttle (giving up): what the boarding and the holding of fire go by */
  const surrenderNeed = () => (ctx.player.hp < SURRENDER.hp ? SURRENDER.hurt : SURRENDER.still);
  function update(dt, F) {
    clock += dt; stopSayT -= dt;
    const cr = ctx.crime?.(), wanted = cr?.S?.wanted || 0, busted = !!cr?.S?.busted;
    const tg = busted ? null : target(F);
    // (a swimmer's speed from where they've got to: the swim moves you directly, player.vx / vz stay 0 - swimming hard
    //  for the bank read as treading water, and 18 s of it as giving up)
    if (tg && tg.kind === 'swim' && dt > 0) { tg.speed = sw0 ? hyp(tg.x - sw0.x, tg.z - sw0.z) / dt : 0; sw0 = sw0 || { x: 0, z: 0 }; sw0.x = tg.x; sw0.z = tg.z; }
    else sw0 = null;
    stillT = tg && tg.speed < (tg.kind === 'ferry' ? SURRENDER.vFerry : SURRENDER.v) && !(ctx.player.throttle > 0) ? stillT + dt : 0;
    // (guns out - 3+ stars - they never hold fire and never board: hold Infinity; below, no guns to hold)
    if (tg) { tg.still = stillT; tg.need = wanted >= GUNS ? Infinity : surrenderNeed(); tg.hold = wanted >= GUNS ? Infinity : ctx.player.hp < SURRENDER.hp ? SURRENDER.holdHurt : SURRENDER.hold; }
    const want = tg && wanted > 0 ? COUNT[Math.min(5, wanted)] : 0;
    // the launch moored at its base by the Kangaroo Point marina, when you're about and not wanted: crewed, lights off
    const base = baseOf(), L0 = launches[0];
    if (base && !(tg && wanted > 0)) {
      const dB = hyp(base.x - ctx.player.x, base.z - ctx.player.z);
      if (!L0.on && dB < 250) park(L0, base);
      else if (L0.parked && dB > 330) off(L0);
    }
    // ...and when you are wanted, it casts off and comes for you (the first of them)
    if (L0.parked && tg && wanted > 0 && want > 0 && net.reachAt(L0.x, L0.z) === tg.reach && hyp(L0.x - tg.x, L0.z - tg.z) < 700) { L0.parked = false; L0.reach = net.reachAt(L0.x, L0.z); L0.v = 2; stats.spawns++; L0.spawnBearing = Math.atan2(L0.x - tg.x, L0.z - tg.z); say('radio_first', 3.2); }
    // one on the job that can't reach you (another reach of the river - you went under a bridge, round a point; the
    // moored one when you're elsewhere): sent round to you out of sight, else stood down - it doesn't keep a slot from
    // a unit that can (2026-10-18: "no police will come" - a launch idling in the wrong reach counted as one on you)
    if (tg && wanted > 0 && tg.reach >= 0) for (const L of units) {
      if (!L.on || L.leaving || L.parked || L.riderless || L.reach === tg.reach) continue;
      const hid = !sight.ready || sight.hidden(L.x, RIVER_Y + 1.5, L.z, SO), q = hid ? spawnPoint(L, tg) : null;
      if (q) { L.x = L.ox = q.x; L.z = L.oz = q.z; L.reach = tg.reach; L.h = Math.atan2(tg.x - q.x, tg.z - q.z); L.v = 8; L.bestD = 1e9; stats.redispatch = (stats.redispatch || 0) + 1; }
      else { L.leaving = true; stats.leaves++; }
    }
    // more launches as the stars go up (one at a time, a few seconds apart); the extras leave as they come down
    let on = 0; for (const L of launches) if (L.on && !L.leaving && !L.parked) on++;
    if (on < want) {
      if (on === 0 && waitT === 0) waitNeed = PB.spawnAfter;
      waitT += dt;
      if (waitT > waitNeed) {
        let L = null; for (const q of launches) if (!q.on) { L = q; break; }
        if (L && spawn(L, tg)) { waitT = 0.001; waitNeed = PB.nextAfter[0] + Math.random() * (PB.nextAfter[1] - PB.nextAfter[0]); } else waitT -= 0.5;
      }
    } else waitT = 0;
    if (on > want) for (let i = launches.length - 1; i >= 0 && on > want; i--) { const L = launches[i]; if (L.on && !L.leaving) { L.leaving = true; on--; stats.leaves++; } }
    // the jet skis, the same way (their own count by stars)
    const wantS = tg && wanted > 0 ? SKI_COUNT[Math.min(5, wanted)] : 0;
    let onS = 0; for (const S of skis) if (S.on && !S.leaving && !S.riderless) onS++;
    if (onS < wantS) {
      if (onS === 0 && skiWait === 0) skiNeed = PS.spawnAfter;
      skiWait += dt;
      if (skiWait > skiNeed) {
        let S = null; for (const q of skis) if (!q.on) { S = q; break; }
        if (S && spawn(S, tg)) { skiWait = 0.001; skiNeed = PS.nextAfter[0] + Math.random() * (PS.nextAfter[1] - PS.nextAfter[0]); } else skiWait -= 0.5;
      }
    } else skiWait = 0;
    if (onS > wantS) for (let i = skis.length - 1; i >= 0 && onS > wantS; i--) { const S = skis[i]; if (S.on && !S.leaving && !S.riderless) { S.leaving = true; onS--; stats.leaves++; } }
    // the radio: chatter while two or more launches are on you; standing down when the stars go mid-chase
    let chasing = 0; for (const L of launches) if (L.on && !L.leaving && !L.parked) chasing++;
    if (chasing >= 2 && tg) { if ((chatT -= dt) <= 0) { chatT = 10 + Math.random() * 6; say('radio_chase', 3); } }
    else chatT = Math.min(chatT, 6);
    if (wasWanted && !wanted && !busted && units.some(L => L.on && !L.parked)) say('radio_lost', 3);   // (once, as the stars go)
    wasWanted = wanted > 0;
    sirenNear = null; let sd = 1e9;
    for (const L of units) if (L.on) water(L);          // (shoved by your ferry since the last step: back onto the water)
    for (const L of units) {
      if (!L.on) continue;
      L.dPlayer = hyp(L.x - ctx.player.x, L.z - ctx.player.z);
      if (L.parked) { L.v = 0; L.r = 0; continue; }          // (at its base: still)
      if (L.riderless) { drift(L, dt); continue; }           // (a jet ski whose rider's in the river)
      const chasing = !L.leaving && !!tg && wanted > 0 && tg.reach === L.reach;
      if (chasing) chase(L, tg, dt, cr); else leave(L, dt);
      if (L.on && !L.leaving && L.dPlayer < sd) { sd = L.dPlayer; sirenNear = L; }
    }
    separate();
    for (const L of units) if (L.on) { keepOffFerries(L); water(L); }   // (after being pushed apart: never in a hull, never on land)
    if (tg && wanted > 0) for (const S of skis) if (S.on && !S.riderless && !S.leaving) skiContact(S, tg);
    crew.update(dt, units, tg && wanted > 0 ? tg : null, wanted, ctx.camera);
    present(dt);
    if (sirenNear) siren(sirenNear, dt, sd);
    // the jet skis and swimmers see them (src/water/index.js ferryBoxes: tr.policeBoats)
    const tr = ctx.traffic?.(); if (tr && tr.policeBoats !== launches) tr.policeBoats = launches;
    if (tr && tr.policeSkis !== skis) tr.policeSkis = skis;
    if (!vlReg) { const vl = ctx.vlights?.(); if (vl?.beaconSource) { vl.beaconSource(lampSource); vlReg = true; } }
  }
  function chase(L, T, dt, cr) {
    const P = L.P;
    L.leaveT = 0; L.sinceT += dt;
    // no headway for 8 s with you still well off (round a point of land it can't see past): it's taken off the job and
    // another unit comes from somewhere it can reach you - out of sight, as the street dispatch does
    const d0 = hyp(T.x - L.x, T.z - L.z);
    if (d0 < (L.bestD ?? 1e9) - 10) { L.bestD = d0; L.stuckT = 0; }
    else if (d0 > 60 && (L.stuckT = (L.stuckT || 0) + dt) > 8) {
      L.stuckT = 0; L.bestD = 1e9;
      const hid = !sight.ready || sight.hidden(L.x, RIVER_Y + 1.5, L.z, SO);
      const q = hid ? spawnPoint(L, T) : null;
      if (q) { L.x = L.ox = q.x; L.z = L.oz = q.z; L.h = Math.atan2(T.x - q.x, T.z - q.z); L.v = 8; stats.redispatch = (stats.redispatch || 0) + 1; }
    }
    const fx = Math.sin(T.h), fz = Math.cos(T.h), rx = -Math.cos(T.h), rz = Math.sin(T.h);   // (rx, rz: your right)
    const d = hyp(T.x - L.x, T.z - L.z);
    const off = T.wid / 2 + P.wid / 2 + (T.kind === 'swim' ? 2.5 : 3);
    const slow = T.speed < 2;
    let tx, tz;
    L.ramCd -= dt;
    if (L.ramT > 0) {                                     // ramming: at your side, a little ahead of where you'll be
      L.ramT -= dt; tx = T.x + fx * T.u * 0.6; tz = T.z + fz * T.u * 0.6;
    } else if (L.ski) {
      // a police jet ski: weaving at your side, now and then across your bow, and in to bump you
      L.weave += dt; L.cutCd -= dt;
      const lat0 = T.wid / 2 + P.wid / 2 + (T.kind === 'swim' ? 3 : 2.2);
      if (slow) {                                         // stopped: off your bow / stern quarter, its own side
        L.cutT = 0;
        const along = (L.slot ? -1 : 1) * (T.len * 0.35 + 1.5);
        let sd = L.side;
        if (net.clear(T.x + rx * sd * lat0, T.z + rz * sd * lat0) < P.wid) sd = -sd;
        tx = T.x + rx * sd * (lat0 + 1.5) + fx * along; tz = T.z + rz * sd * (lat0 + 1.5) + fz * along;
      } else if (d > 40) { tx = T.x + fx * T.u * 1.6 + rx * L.side * lat0; tz = T.z + fz * T.u * 1.6 + rz * L.side * lat0; }   // run you down
      else if (L.cutT > 0) {                              // across your bow, from its side to the other
        L.cutT -= dt;
        const k = 1 - L.cutT / PS.cut, ahead = T.len / 2 + 5 + T.speed * 0.45;
        tx = T.x + fx * ahead + rx * L.side * lat0 * 1.3 * (1 - 2 * k); tz = T.z + fz * ahead + rz * L.side * lat0 * 1.3 * (1 - 2 * k);
        if (L.cutT <= 0) L.side = -L.side;
      } else {                                            // alongside, weaving in and out, forward and back
        const w = Math.sin(L.weave * 1.4 + L.slot * 2.1), lat = lat0 * (1.2 + 0.6 * w), along = 1.5 + 4 * Math.sin(L.weave * 0.55 + L.slot);
        let sd = L.side;
        if (net.clear(T.x + rx * sd * lat, T.z + rz * sd * lat) < P.wid && net.clear(T.x - rx * sd * lat, T.z - rz * sd * lat) > P.wid) sd = L.side = -sd;
        tx = T.x + rx * sd * lat + fx * (along + T.u * 0.3); tz = T.z + rz * sd * lat + fz * (along + T.u * 0.3);
        if (T.kind !== 'swim' && d < 26 && L.cutCd <= 0 && net.clear(T.x + fx * (T.len / 2 + 6), T.z + fz * (T.len / 2 + 6)) > lat0 * 1.5) { L.cutT = PS.cut; L.cutCd = PS.cutEvery[0] + Math.random() * (PS.cutEvery[1] - PS.cutEvery[0]); stats.cuts++; }
        else if (T.kind !== 'swim' && d < 14 && L.ramCd <= 0) { L.ramT = PS.ramT; L.ramCd = PS.ramEvery[0] + Math.random() * (PS.ramEvery[1] - PS.ramEvery[0]); stats.skiRams++; }
      }
    } else if (L.role === 'cut' && !slow && d < 160) {    // out ahead, then off your bow quarter (not under a 95 t bow)
      const ahead = d > 70 ? T.speed * 4 + 30 : T.len / 2 + 14 + T.speed * 1.2, lat = d > 70 ? 0 : T.wid / 2 + P.wid / 2 + 6;
      tx = T.x + fx * ahead + rx * L.side * lat; tz = T.z + fz * ahead + rz * L.side * lat;
    } else if (d > 45 && !slow) { tx = T.x + fx * T.u * 2; tz = T.z + fz * T.u * 2; }   // run you down
    else if (slow) {                                     // stopped: each to its station on the open side, and hold there
      let side = L.side;
      const pr = net.clear(T.x + rx * off, T.z + rz * off), pl = net.clear(T.x - rx * off, T.z - rz * off);
      const open2 = pr > P.wid && pl > P.wid;
      if (!open2) side = pr >= pl ? 1 : -1;
      const along = L.role === 'tail' ? 0 : L.role === 'flank' ? (open2 ? 0 : -(T.len / 2 + P.len / 2 + 2)) : (T.len / 2 + P.len / 2 + 2);
      const sd = L.role === 'flank' && open2 ? -side : side, o2 = L.role === 'cut' ? off * 0.6 : off;
      tx = T.x + rx * sd * o2 + fx * along; tz = T.z + rz * sd * o2 + fz * along;
    } else {                                              // alongside: the tail your right, the flank your left, the cut your bow
      let side = L.role === 'flank' ? -L.side : L.side;
      // (that side against the bank - a jet ski or a swimmer near it: the other side, the open water)
      if (net.clear(T.x + rx * side * off, T.z + rz * side * off) < P.wid && net.clear(T.x - rx * side * off, T.z - rz * side * off) > net.clear(T.x + rx * side * off, T.z + rz * side * off)) side = -side;
      if (L.role === 'cut' && slow) { tx = T.x + fx * (T.len / 2 + P.len / 2 + 3); tz = T.z + fz * (T.len / 2 + P.len / 2 + 3); }
      else { tx = T.x + rx * side * off + fx * 2; tz = T.z + rz * side * off + fz * 2; }
      // now and then the one alongside swings in and rams you (not a swimmer)
      if (T.kind !== 'swim' && !slow && L.ramCd <= 0 && d < 22 && L.role !== 'cut') { L.ramT = 2.2; L.ramCd = 12 + Math.random() * 8; stats.rams++; }
    }
    // you've stopped, its station the other side of your hull: round your bow or stern, not straight at it (2026-10-23:
    // a launch off your bow quarter steered for a station on your far beam through the hull, was held off it every step
    // and sat there - a ferry stopped and given up was never boarded)
    if (slow && T.kind === 'ferry' && L.ramT <= 0) { roundHull(L, T, tx, tz); tx = _wp.x; tz = _wp.z; }
    let wantH = Math.atan2(tx - L.x, tz - L.z), tight = false;
    // keep off the bank: look ahead (further the faster), swing to the side that's open; round a bend at speed nothing
    // far ahead is open - look closer and ease off
    const look = 10 + L.v * 1.2;
    if (!openAhead(L, wantH, look)) {
      let found = false;
      for (const lk of [look, look * 0.5, 12]) {
        for (const k of TRY) if (openAhead(L, wantH + k, lk)) { wantH += k; found = true; break; }
        if (found) { tight = lk < look; break; }
      }
      // boxed in by the bank: the most open way, leaning toward where it wants to go
      if (!found) {
        let best = wantH, bs = -1;
        for (let k = 0; k < 16; k++) { const a = wantH + (k - 8) * Math.PI / 8, sc = openRun(L, a, 40) - Math.abs(k - 8) * 1.5; if (sc > bs) { bs = sc; best = a; } }
        wantH = best; tight = true;
      }
    }
    if (L.spin > 0) { L.spin -= dt; L.h = wrap(L.h + 2.4 * dt); L.v *= Math.exp(-1.5 * dt); }
    else {
      const err = wrap(wantH - L.h);
      L.r += (clamp(err * (L.ski ? 2.6 : 1.6), -P.turn, P.turn) - L.r) * Math.min(1, dt * (L.ski ? 6 : 3));
      L.h = wrap(L.h + L.r * dt);
      const dist = hyp(tx - L.x, tz - L.z);
      let vt = L.ramT > 0 ? Math.min(P.vmax, T.speed + (L.ski ? 6 : 4)) : d > 45 ? P.vmax : Math.min(P.vmax, T.speed + dist * (L.ski ? 0.6 : 0.35));
      // you've stopped: they close in gently (not at full tilt into a stationary hull) - alongside to board once you've
      // given up, else holding off at their stations, guns on you
      if (slow && L.ramT <= 0 && d < 80) vt = Math.min(vt, 1.2 + dist * 0.3);
      // just bumped: they ease off for a moment rather than lean on you
      if (L.backT > 0) { L.backT -= dt; vt = Math.min(vt, T.speed * 0.7); }
      // (hard over at speed: it bleeds off, as a planing hull does)
      L.v += clamp((tight ? Math.min(vt, L.ski ? 20 : 14) : vt) * Math.max(0.3, Math.cos(err)) - L.v, -(L.ski ? 10 : 6) * dt, P.accel * dt);
    }
    move(L, dt);
    keepOffFerries(L);
    if (T.kind === 'swim') {                              // never over a swimmer
      const dx = L.x - T.x, dz = L.z - T.z, dd = hyp(dx, dz), m = P.len / 2 + 1;
      if (dd < m) { L.x = T.x + dx / (dd || 1) * m; L.z = T.z + dz / (dd || 1) * m; L.v *= 0.5; }
    }
    // eyes on you, the PA
    if (d < P.seeR) cr?.spotted?.('unit', 1);
    if (L.ski) { if ((L.lineT -= dt) <= 0 && d < 30) { L.lineT = 11 + Math.random() * 8; say('officer_ski', 2.2); } }   // (the rider shouting across)
    else if ((L.lineT -= dt) <= 0 && d < 120 && (L === sirenNear || !sirenNear)) { L.lineT = 9 + Math.random() * 6; say(PA[T.kind] || PA.ferry, 3); }
    // alongside with you stopped: they board you
    const reachD = T.kind === 'ferry' ? 13 : T.kind === 'jetski' ? 10 : 9, stopV = T.kind === 'ferry' ? 2.0 : 1.5;
    // (the boarding is the launches' job: the skis hold you there, at your bow and stern quarters - and only once you've
    //  given up: stopped dead, no throttle, for SURRENDER.still s, SURRENDER.hurt s when you're badly hurt)
    const need = T.need ?? SURRENDER.still, giving = (T.still || 0) > need - P.bustAfter;
    if (!L.ski && d < reachD && T.speed < stopV && L.v < 3.5 && giving) {
      if (!L.stopSaid && L.closeT > 0.6) { L.stopSaid = true; if (stopSayT <= 0) { stopSayT = 8; say('pa_stopped', 3); } }
      L.closeT += dt;
      if (!L.boardSaid && L.closeT > P.bustAfter * 0.6) { L.boardSaid = true; say('officer_board', 2.4); }
      if (L.closeT > P.bustAfter && (T.still || 0) >= need && cr?.bust && !cr.S?.busted) {
        L.busts++; stats.busts++; if (skis.some(S => S.on && !S.riderless && S.dPlayer < 30)) stats.skiBusts++; L.closeT = 0;
        say('officer_arrest', 2.4); say('radio_custody', 3.2);
        cr.bust(policeLine(BUST[T.kind] || BUST.ferry).text);
      }
    } else { L.closeT = Math.max(0, L.closeT - dt); if (T.speed > stopV * 2) { L.stopSaid = false; L.boardSaid = false; } }
  }
  function leave(L, dt) {
    // heading off: away from you, back out of sight, then gone
    L.leaveT += dt; L.ramT = 0;
    L.v = Math.min(L.P.vmax * 0.6, L.v + dt * 2);
    const ax = L.x - ctx.player.x, az = L.z - ctx.player.z;
    let wantH = Math.atan2(ax, az);
    if (!openAhead(L, wantH, 20)) for (const k of [0.6, -0.6, 1.2, -1.2, 2, -2]) if (openAhead(L, wantH + k, 20)) { wantH += k; break; }
    L.h = wrap(L.h + clamp(wrap(wantH - L.h), -L.P.turn * dt, L.P.turn * dt));
    move(L, dt);
    keepOffFerries(L);
    const hidden = !sight.ready || sight.hidden(L.x, RIVER_Y + 1.5, L.z, SO);
    if ((L.leaveT > 6 && hidden && L.dPlayer > 150) || L.leaveT > 40) off(L);
  }
  // a jet ski with nobody aboard: it slows and turns lazily on the current; gone once you've left it, out of sight
  function drift(L, dt) {
    L.leaveT += dt; L.ramT = 0; L.closeT = 0;
    L.v *= Math.exp(-0.6 * dt); L.r *= Math.exp(-0.5 * dt);
    L.h = wrap(L.h + L.r * dt);
    move(L, dt);
    keepOffFerries(L);
    const hidden = !sight.ready || sight.hidden(L.x, RIVER_Y + 1.5, L.z, SO);
    if ((L.leaveT > 8 && hidden && L.dPlayer > 80) || L.leaveT > 90) off(L);
  }
  // a police jet ski against you: swinging in it bumps you (your jet ski shoved and slewed; a ferry hardly notices -
  // the ski bounces off); you into it hard (your jet ski) puts its rider in the river
  const _sh = { x: 0, z: 0 };
  function skiContact(S, T) {
    const dx = T.x - S.x, dz = T.z - S.z, d = hyp(dx, dz) || 1e-3;
    const reach = T.kind === 'ferry' ? 0 : (T.len + S.P.len) / 2 * 0.55 + 0.4;   // (the ferry's contacts are its own: pb.boxes / hit)
    if (!reach || d > reach || T.kind === 'swim') return;
    const nx = dx / d, nz = dz / d;
    const svx = Math.sin(S.h) * S.v, svz = Math.cos(S.h) * S.v, tvx = Math.sin(T.h) * T.u, tvz = Math.cos(T.h) * T.u;
    const close = (svx - tvx) * nx + (svz - tvz) * nz;    // (> 0: the ski going into you)
    // apart first (the ski moves: it's the one steering into you)
    S.x -= nx * (reach - d); S.z -= nz * (reach - d);
    if (Math.abs(close) < 1.5) return;
    if (close > 0 && S.ramT > 0 || close > 4) {
      stats.skiBumps++; S.ramT = 0; S.backT = 1.2; S.v *= 0.5;
      const J = ctx.water?.()?.S?.js;
      if (J) {
        const lx = Math.cos(J.heading), lz = -Math.sin(J.heading), side = nx * lx + nz * lz;   // (shoved toward its left or right)
        J.vs = (J.vs || 0) + Math.sign(side || 1) * Math.min(5, close * 0.6);
        J.yawV = (J.yawV || 0) + Math.sign(side || 1) * Math.min(1.4, close * 0.15);
        J.v *= 0.8;
      }
      ctx.splash?.((S.x + T.x) / 2, RIVER_Y, (S.z + T.z) / 2, 1.6);
      ctx.sfx?.thud?.(0.5);
    } else {
      // you into it
      crew.rammed(S, -close);
      if (S.riderless) { stats.skiOff++; S.v *= 0.3; S.r = (Math.random() - 0.5) * 2; }
      else { S.spin = 0.8; S.backT = 1.5; }
    }
    void _sh;
  }
  // never anywhere but open water: a push (apart, off a hull, by your ferry) that ends on land goes back to the last good spot
  function water(L) {
    if (net.open(L.x, L.z) && net.reachAt(L.x, L.z) === L.reach) { L.ox = L.x; L.oz = L.z; }
    else if (L.ox !== undefined) { L.x = L.ox; L.z = L.oz; }
  }
  function off(L) { L.on = false; L.leaving = false; L.parked = false; L.riderless = false; crew.release(L); }
  // its base: beside the Kangaroo Point marina (src/river/traffic.js places.marina), along the bank a little way on
  let baseP;
  function baseOf() {
    if (baseP !== undefined) return baseP;
    const M = ctx.river?.()?.sim?.places?.marina;
    if (!M) return null;                                     // (no river yet: asked again later)
    const [nx, nz] = net.normalAt(M.x, M.z), tx = -nz, tz = nx;
    baseP = null;
    for (const along of [-62, 62, -80, 80, -100, 100]) for (const out of [4, 6, 8]) {
      const x = M.x + tx * along + nx * out, z = M.z + tz * along + nz * out;
      if (net.open(x, z) && net.clear(x, z) >= PB.wid / 2 + 1 && net.open(x + tx * 6, z + tz * 6) && net.open(x - tx * 6, z - tz * 6)) { baseP = { x, z, h: Math.atan2(tx, tz) }; return baseP; }
    }
    return baseP;
  }
  function park(L, b) {
    Object.assign(L, { on: true, parked: true, x: b.x, z: b.z, ox: b.x, oz: b.z, h: b.h, v: 0, r: 0, spin: 0, closeT: 0, leaving: false, ramT: 0, reach: net.reachAt(b.x, b.z), bestD: 1e9, stuckT: 0, stopSaid: false, boardSaid: false });
    crew.setup(L);
  }
  function move(L, dt) {
    const n = Math.max(1, Math.ceil(Math.abs(L.v) * dt / L.P.step)), h = dt / n, sx = Math.sin(L.h), cz = Math.cos(L.h);
    for (let k = 0; k < n; k++) {
      const ox = L.x, oz = L.z;
      L.x += sx * L.v * h; L.z += cz * L.v * h;
      if (!net.open(L.x, L.z) || net.reachAt(L.x, L.z) !== L.reach || !openAhead(L, L.h, L.P.len / 2)) { L.x = ox; L.z = oz; L.v *= 0.4; L.h += 0.6 * dt * (Math.random() < 0.5 ? 1 : -1); break; }
    }
  }
  // kept clear of the ferries' hulls (pushed out; your ferry's side is where it rides)
  // (box against box with a margin - the ferries' own contact test, src/ferry/boat.js obbPush - so a launch never ends a
  //  step inside a hull and your ferry's contacts never shove it: only a real ram by you does)
  function keepOffFerries(L) {
    for (const O of ctx.ferries?.() || []) {
      if (Math.abs(O.B.x - L.x) > 30 || Math.abs(O.B.z - L.z) > 30) continue;
      const u = O.mesh?.userData, len = (u?.len || HULL.len) + 1.2, wid = (u?.wid || HULL.wid) + 1.2;
      const p = obbPush(L.x, L.z, L.h, L.P.len, L.P.wid, O.B.x, O.B.z, O.B.heading, len, wid);
      if (p) { L.x += p.nx * p.d; L.z += p.nz * p.d; const vn = Math.sin(L.h) * p.nx + Math.cos(L.h) * p.nz; if (vn < 0) L.v *= 0.6; }
    }
  }
  // the launches and skis kept apart (circles round their beams; a ski against a launch: the length of the ski too)
  function separate() {
    for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) {
      const a = units[i], b = units[j];
      if (!a.on || !b.on) continue;
      const dx = b.x - a.x, dz = b.z - a.z, d = hyp(dx, dz), m = a.ski && b.ski ? 2.6 : a.ski || b.ski ? PB.wid / 2 + PS.len / 2 + 1.2 : PB.wid + 1.5;
      if (d < m && d > 1e-4) {
        // (the ski gives way to a launch: it's the one that moves)
        const ka = a.ski && !b.ski ? 1 : !a.ski && b.ski ? 0 : 0.5, k = (m - d) / d;
        a.x -= dx * k * ka; a.z -= dz * k * ka; b.x += dx * k * (1 - ka); b.z += dz * k * (1 - ka);
      }
    }
  }

  // ---------------------------------------------------------------- the frame: the instances, lamps, searchlight, wake
  const cone = makeCone(ctx.scene);
  const relayed = new Set();   // (online: markers of the others' launches - relayMarker)
  let vlReg = false;
  function present(dt) {
    const cam = ctx.camera, cx = cam ? cam.position.x : ctx.player.x, cz = cam ? cam.position.z : ctx.player.z;
    const night = ctx.night?.() ?? 0;
    meshes.night = night;
    meshes.begin();
    let beamL = null, bd = 160;
    for (const L of units) {
      if (!L.on) continue;
      const bob = Math.sin(clock * 2.3 + L.slot) * 0.05;
      const d = hyp(L.x - cx, L.z - cz);
      L.far = d > L.P.far;
      const ph = beaconPhase(clock, L.id);
      L.redOn = !L.leaving && !L.parked && !L.riderless && ph === 0; L.blueOn = !L.leaving && !L.parked && !L.riderless && ph === 1;
      if (L.ski) {
        // the jet ski: up on the plane, leaning into its turns, slapping the chop at speed
        L.y = RIVER_Y + bob * 0.6 + Math.min(0.08, L.v * 0.004) + (L.v > 15 ? Math.abs(Math.sin(clock * 7 + L.slot)) * 0.05 : 0);
        L.pitch = -Math.min(0.1, L.v * 0.005) + Math.sin(clock * 3.1 + L.slot) * 0.02;
        L.roll = -clamp(L.r * L.v * 0.03, -0.45, 0.45);
        meshes.push(L.x, L.y, L.z, L.h, L.pitch, L.roll, L.far ? VAR.skiFar : VAR.ski, L.redOn, L.blueOn, true);
      } else {
        L.y = RIVER_Y - 0.05 + bob;
        L.pitch = -Math.min(0.08, L.v * 0.006) + Math.sin(clock * 1.7 + L.slot) * 0.015;
        L.roll = -L.r * L.v * 0.02;
        meshes.push(L.x, L.y, L.z, L.h, L.pitch, L.roll, L.far, L.redOn, L.blueOn, true);   // (the stand-ins never: every officer aboard is a body - policecrew.js)
      }
      const b = L.box; b.x = L.x; b.z = L.z; b.heading = L.h; b.vx = Math.sin(L.h) * L.v; b.vz = Math.cos(L.h) * L.v;
      if (!L.ski && !L.leaving && !L.parked && d < bd) { bd = d; beamL = L; }
      wake(L, dt, d);
    }
    // (online: the launches and skis another player's game runs after them, relayed - main.js 'launch' - drawn in the same
    //  instanced draw, their crew as the launch's own stand-ins: the officers are that game's bodies)
    if (relayed.size) for (const R of relayed) {
      const ski = !!(R.netState & 1), lit = !!(R.netState & 2), ph = beaconPhase(clock, R.netId);
      const far = hyp(R.position.x - cx, R.position.z - cz) > (ski ? POLICE_SKI.far : PB.far);
      const i = meshes.push(R.position.x, RIVER_Y + (ski ? 0 : -0.05) + Math.sin(clock * 2.3 + R.netId) * 0.05, R.position.z, R.rotation.y, 0, 0, ski ? (far ? VAR.skiFar : VAR.ski) : far, lit && ph === 0, lit && ph === 1, ski && !!(R.netState & 4));
      R.visible = i >= 0;   // (drawn: in the instanced draw this frame - src/multiplayer/drawn.js inScene)
    }
    meshes.end();
    // the searchlight after dark: the nearest launch's, on you
    if (beamL && night > 0.3 && T.kind) {
      const c = Math.cos(beamL.h), s = Math.sin(beamL.h);
      const x = beamL.x + SEARCHLIGHT.x * c + SEARCHLIGHT.z * s, z = beamL.z - SEARCHLIGHT.x * s + SEARCHLIGHT.z * c;
      cone.aim(x, beamL.y + SEARCHLIGHT.y, z, T.x, T.y + 0.5, T.z, night);
    } else cone.hide();
  }
  function wake(L, dt, d) {
    const fx = ctx.water?.()?.fx;
    if (!fx || d > 220 || L.v < 2) return;
    if ((L.wakeT -= dt) > 0) return;
    L.wakeT = L.v > 6 ? 0.06 : 0.16;
    const sx = Math.sin(L.h), cz = Math.cos(L.h), step = Math.max(1.4, L.v * 0.08);
    if (L.ski) {
      // the jet ski's: a narrow trail and the rooster tail off the stern (the river jet skis' own, src/river/index.js)
      fx.trail(L, 0, L.x - sx * 1.7, RIVER_Y + 0.03, L.z - cz * 1.7, 0.45, 1.3 + L.v * 0.1, 2.4, 0.3, step);
      if (L.v > 8 && d < 110) fx.addSpray(L.x - sx * 1.7, RIVER_Y + 0.25, L.z - cz * 1.7, -sx * 2, 2.2, -cz * 2, 0.9, RIVER_Y, 0.5);
      return;
    }
    fx.trail(L, 0, L.x - sx * 5.8, RIVER_Y + 0.03, L.z - cz * 5.8, 0.8, 1.8 + L.v * 0.07, 2.8 + L.v * 0.05, 0.24, step);   // the twin outboards' wash (a band: water/fx.js trail)
    if (L.v > 6) fx.trail(L, 1, L.x + sx * 3, RIVER_Y + 0.03, L.z + cz * 3, 0.5, 1.2 + L.v * 0.05, 1.4, 0.22, step);   // the bow wave
    if (L.v > 9 && d < 120) for (const sd of [1, -1]) fx.addSpray(L.x + sx * 2.5 + cz * sd * 1.6, RIVER_Y + 0.3, L.z + cz * 2.5 - sx * sd * 1.6, cz * sd * 2.2, 1.8 + L.v * 0.06, -sx * sd * 2.2, 1.2, RIVER_Y, 0.55);
  }
  // the lit lenses, for the police cars' glow flares (src/vehicle-lights.js calls this each update)
  function lampSource(lamp) {
    for (const L of units) {
      if (!L.on || L.far || (!L.redOn && !L.blueOn)) continue;
      const c = Math.cos(L.h), s = Math.sin(L.h), LP = L.ski ? SKI_LAMPS : LAMPS;
      for (let i = 0; i < LP.length; i++) {
        const P = LP[i], red = P[3] === 1;
        if (red ? L.redOn : L.blueOn) lamp(L.x + P[0] * c + P[2] * s, L.y + P[1], L.z - P[0] * s + P[2] * c, red);
      }
    }
  }
  function siren(L, dt, d) {
    const s = ctx.sfx; if (!s?.ctx || d > 260) return;
    if ((L.sirenT -= dt) > 0) return;
    L.sirenT = 1.1;
    const dest = s.at ? s.at(L.x, L.z, 'siren', 1.2, RIVER_Y + 2) : null;
    if (s.at && !dest) return;
    if (!L.sirenLogged) { L.sirenLogged = true; AudioLog.sfx('Water Police siren', { category: 'Ferries' }); }
    const t = s.ctx.currentTime;
    s.tone(620, 'sawtooth', 0.5, 0.05, t, 960, dest); s.tone(960, 'sawtooth', 0.5, 0.05, t + 0.55, 620, dest);
  }
  /** rammed by your ferry (L: the launch - a box's ref; else the nearest): knocked about, the crew thrown */
  function hit(speed, L = null) {
    L = L && units.includes(L) ? L : nearestOn();
    if (!L) return;
    L.bumps++; stats.bumps++;
    crew.rammed(L, speed);
    if (L.ski) {
      // a jet ski under a ferry's bow: flung aside; its rider in the river when it was hard
      if (L.riderless) stats.skiOff++;
      L.v *= 0.3; L.ramT = 0; L.backT = 1.5; L.spin = Math.min(1.5, speed * 0.25);
      if (speed > 6 && !L.riderless) say('radio_rammed', 3);
      return;
    }
    L.v *= 0.5; L.ramT = 0; L.backT = 1.5;                // (any contact takes its way off: it doesn't keep shoving)
    if (speed > 6) say('radio_rammed', 3);
    if (speed > 3) { L.spin = Math.min(2.5, speed * 0.35); L.v *= 0.3; say('rammed_by_you', 2); }
  }
  function nearestOn() { let b = null, bd = 1e9; for (const L of units) if (L.on) { const d = hyp(L.x - ctx.player.x, L.z - ctx.player.z); if (d < bd) { bd = d; b = L; } } return b; }
  function boxes(out) { for (const L of units) if (L.on) out.push(L.box); return out; }
  function reset() { for (const L of units) if (L.on) off(L); crew.reset(); waitT = 0; skiWait = 0; meshes.begin(); meshes.end(); cone.hide(); }
  /** online: a marker for another player's launch or ski (state: launchNetState) - npcs.js poses it each frame, present()
   *  draws it in the instanced draw; stamped as what it is drawn as */
  function relayMarker(state, id) {
    const R = new THREE.Object3D(); R.netState = state; R.netId = id & 255; R.userData.drawn = state & 1 ? 'police_ski' : 'police_launch';
    R.visible = false; relayed.add(R); return R;
  }
  function dropMarker(R) { relayed.delete(R); R.parent?.remove(R); }
  /** each displayed frame online (main.js presentFrame): with another player's launches about, the instances again - they
   *  are posed by the relay each frame, not each step */
  function presentRelayed() { if (relayed.size) present(0); }
  return {
    launches, skis, units, crew, meshes, stats, update, hit, off, boxes, reset, T, relayMarker, dropMarker, presentRelayed,
    get B() { return launches[0]; },
    get base() { return baseOf(); },                         // (the moored launch's spot by the Kangaroo Point marina)
    box: () => (launches[0].on ? launches[0].box : null),
    get mesh() { return meshes.mesh; },
    warm(on) {
      // (the instanced draw and the beam shown for the compile)
      if (on) { meshes.begin(); meshes.push(ctx.player.x, RIVER_Y, ctx.player.z, 0, 0, 0, false, true, false, false); meshes.end(); cone.aim(ctx.player.x, 2, ctx.player.z, ctx.player.x + 5, 0, ctx.player.z + 5, 1); }
      else { meshes.begin(); meshes.end(); cone.hide(); present(0); }
    },
    debugState() {
      return { launches: launches.filter(L => L.on).map(L => ({ slot: L.slot, role: L.role, leaving: L.leaving, x: +L.x.toFixed(1), z: +L.z.toFixed(1), v: +L.v.toFixed(1), d: +L.dPlayer.toFixed(0), ram: L.ramT > 0, real: L.real, officers: L.officers?.filter(o => !o.gone).length || 0, close: +(L.closeT || 0).toFixed(1) })),
        skis: skis.filter(S => S.on).map(S => ({ slot: S.slot, leaving: S.leaving, riderless: S.riderless, x: +S.x.toFixed(1), z: +S.z.toFixed(1), v: +S.v.toFixed(1), d: +S.dPlayer.toFixed(0), ram: S.ramT > 0, cut: S.cutT > 0, real: S.real })),
        target: T.kind, stats: { ...stats }, crew: { bodies: crew.count, ...crew.stats } };
    },
  };
}

// a searchlight's beam: an open cone drawn additively (no scene light: adding one would rebuild every lit material's
// program), one draw while it's on
function makeCone(scene) {
  const geo = new THREE.CylinderGeometry(0, 1, 1, 20, 4, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uI: { value: 0 } },
    vertexShader: 'varying float vZ; varying vec3 vN; varying vec3 vV; void main() { vZ = position.z; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform float uI; varying float vZ; varying vec3 vN; varying vec3 vV; void main() { float e = pow(abs(dot(normalize(vN), normalize(vV))), 1.6); float a = pow(clamp(1.0 - vZ, 0.0, 1.0), 1.3) * 0.85 + 0.15; gl_FragColor = vec4(vec3(0.95, 0.96, 1.0) * uI * e * a, 1.0); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  mat.toneMapped = false;
  const m = new THREE.Mesh(geo, mat);
  m.name = 'water_police_beam'; m.frustumCulled = false; m.renderOrder = 4; m.visible = false;
  scene?.add(m);
  const _t = new THREE.Vector3();
  return {
    mesh: m,
    aim(x, y, z, tx, ty, tz, k) {
      m.visible = true; m.position.set(x, y, z);
      _t.set(tx, ty, tz); m.lookAt(_t);
      const L = Math.max(1, Math.hypot(tx - x, ty - y, tz - z));
      m.scale.set(L * 0.09, L * 0.09, L);
      mat.uniforms.uI.value = 0.22 * k;
    },
    hide() { m.visible = false; },
  };
}
