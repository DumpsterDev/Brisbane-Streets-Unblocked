// The city trains' hazards (stage 1, solo game, 2026-11-01; README section 7 C): someone on the tracks in front of a
// train, being hit by one, and trespassing on the line near a station. Nothing drawn; pure logic over net.js and the
// service (svc.brake), so tools/test_rail_ride.mjs runs it in Node.
//
//   const hz = createHazard({ net, svc, player, peds, traffic, hurtPlayer, crime, playerVehicle, aboard, horn,
//                             active, carHit, ragdoll, W })
//   hz.update(dt, events)        once per simulateStep, after svc.step (and the ride)
//   hz.stats, hz.dispose()
// - ACTIVE trains only: ctx.active(trip, d) (D wires SIMLOD.train; default: started, not hidden, within 400 m of you).
// - The driver: within braking distance (v^2 / 2 x 1.3) + 60 m ahead of the train front, someone on its track's
//   danger strip (net.isRail: |d| <= 1.6 m where the track is in view, at rail height - not on a bridge over it or a
//   street under it): the two-tone horn (ctx.horn(trip): src/rail/audio.js), then 0.4 s later (the reaction)
//   svc.brake(trip) - 1.3 m/s^2: from line speed it usually can't stop in time.
// - Contact: each car's carBox (oriented, half width + 0.3) against you, the peds near the track and your car. Above
//   3 m/s: hurtPlayer(250, x, z, 'car') (main.js's 'car' hit ragdolls you along the push) and ctx.ragdoll(vx, vz) when
//   given; a ped gets peds().hit(p, { vx, vz, mass }); your car ctx.carHit(car, v, fx, fz) (the vdamage crash). Below
//   3 m/s: a shove off the track.
// - Trespass: more than 2 s on the danger strip within 150 m of a station, not aboard, not up on a platform:
//   crime().crime('rail_trespass', 0.6) (again every 30 s you stay).
import { nearestTrack, carBox, pathAt, sNear, DANGER } from './net.js';
import { TT } from './timetable.js';

export const HAZARD = Object.freeze({
  warnExtra: 60,        // m past the braking distance the driver looks ahead
  react: 0.4,           // s from the horn to the brakes
  hornGap: 4,           // s between two horns for the same train
  hurtV: 3,             // m/s: above it a hit hurts (and kills: 250)
  hurt: 250,
  pad: 0.3,             // m added to a car's half width for a contact
  trespassT: 2,         // s on the tracks before it is a crime
  trespassR: 150,       // m from a station
  trespassAgain: 30,    // s
  activeR: 400,         // m (default active test)
  pedEvery: 0.25,       // s between the scans of the crowd
  pedR: 260,            // m from a train front a ped is looked at
});
const IN_PLAY = new Set(['roma_street', 'south_brisbane', 'south_bank']);
const hyp = Math.hypot;

export function createHazard(ctx) {
  const { net, svc, player } = ctx;
  if (!net || !svc || !player) throw new Error('rail hazard: net, svc and player are needed');
  const cars = net.ngr.cars, ngr = net.ngr, NC = cars.length;
  const LT = cars.reduce((a, c) => a + c.len, 0);
  const stations = net.stations.filter(s => IN_PLAY.has(s.key));
  const stats = { horns: 0, brakes: 0, hits: 0, shoves: 0, pedHits: 0, carHits: 0, trespass: 0, onTrack: 0 };
  const _n = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  const _b = { x: 0, y: 0, z: 0, yaw: 0, hw: 0, hl: 0, h: 0 };
  const _p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  const memo = new Map();          // trip id -> { hornAt (t of its last horn), brakeIn (s, -1 none) }
  let pedT = 0, onT = 0, offT = 99, lastCrime = -1e9, t = 0, disposed = false;
  const peds = [];                 // (reused: the peds near a train this scan)

  const activeOf = ctx.active || ((tr, d) => tr.started && tr.drawn && !tr.hidden && d < HAZARD.activeR);
  /** is (x, y, z) on the danger strip of track T, at rail height? -> the s along T, or NaN */
  function onTrackOf(T, x, y, z) {
    if (!nearestTrack(net, x, z, DANGER, _n, { track: T, visible: true }) || _n.hidden) return NaN;
    return Math.abs(y - _n.y) < 0.9 ? _n.s : NaN;
  }
  /** on this train's own way between s0 and s1? (its route, whichever rails it's on) -> s or NaN */
  function onRoute(tr, x, y, z, s0, s1) {
    const s = sNear(tr.T, x, z, s0, s1, DANGER, _n);
    return s !== s || _n.hidden || (y !== undefined && !(Math.abs(y - _n.y) < 0.9)) ? NaN : s;
  }
  /** a point (x, z, r) against a train's cars: the car hit (k) and the push out, or -1 */
  const hit = { k: -1, px: 0, pz: 0, side: 1, fx: 0, fz: 0 };
  function contact(tr, x, y, z, r) {
    let s = tr.s;
    for (let k = 0; k < NC; k++) {
      carBox(tr.T, s, cars[k], ngr, _b); s -= cars[k].len;
      if (y < _b.y - 0.5 || y > _b.y + _b.h) continue;
      const dx = x - _b.x, dz = z - _b.z, fx = Math.sin(_b.yaw), fz = Math.cos(_b.yaw);
      const a = dx * fx + dz * fz, l = dx * fz - dz * fx;                 // (along, left)
      const hw = _b.hw + HAZARD.pad + r;
      if (Math.abs(a) > _b.hl + r || Math.abs(l) > hw) continue;
      hit.k = k; hit.side = l >= 0 ? 1 : -1; hit.fx = fx; hit.fz = fz;
      const out = hw - Math.abs(l) + 0.15;                                 // (out the nearer side)
      hit.px = fz * hit.side * out; hit.pz = -fx * hit.side * out;
      return true;
    }
    return false;
  }
  function hornFor(tr, M) { if (t - M.hornAt >= HAZARD.hornGap) { M.hornAt = t; stats.horns++; ctx.horn?.(tr); } }

  function update(dt, events) {
    if (disposed) return;
    t += dt;
    if (events) for (let i = 0; i < events.length; i++) if (events[i].kind === 'retire') memo.delete(events[i].trip.id);
    const aboard = ctx.aboard?.() || null;
    const veh = ctx.playerVehicle?.() || null;
    const px = veh ? veh.x : player.x, pz = veh ? veh.z : player.z, py = veh ? (veh.y ?? player.y) : player.y;
    // you on the tracks (not aboard: the train you're on is under you)
    let youS = NaN, youT = null;
    if (!aboard && player.hp > 0) {
      for (const T of net.all) { const s = onTrackOf(T, px, py, pz); if (s === s) { youS = s; youT = T; break; } }
    }
    // the crowd near the tracks (a slower scan)
    pedT -= dt;
    const scanPeds = pedT <= 0; if (scanPeds) { pedT = HAZARD.pedEvery; peds.length = 0; }
    for (const tr of svc.trips) {
      if (!tr.started || tr === aboard) continue;
      pathAt(tr.T, tr.s, _p);
      const d = hyp(_p.x - player.x, _p.z - player.z);
      if (!activeOf(tr, d)) continue;
      let M = memo.get(tr.id); if (!M) { M = { hornAt: -1e9, brakeIn: -1 }; memo.set(tr.id, M); }
      if (M.brakeIn >= 0) { M.brakeIn -= dt; if (M.brakeIn < 0 && svc.brake(tr)) stats.brakes++; }
      const look = tr.v * tr.v / (2 * TT.emergency) + HAZARD.warnExtra;
      // the driver sees someone ahead on this track
      const youOn = !aboard && player.hp > 0 && tr.v > 0.3 ? onRoute(tr, px, py, pz, tr.s - 0.5, tr.s + look) : NaN;
      let seen = youOn === youOn;
      // contacts: you (or your car)
      if (d < LT + 30) {
        const r = veh ? 1.2 : 0.35;
        // (down or dead: the body is the ragdoll's now - not hit again every step it lies by the train)
        if (!aboard && player.hp > 0 && !(player.down > 0) && contact(tr, px, py + 0.2, pz, r)) {
          const v = tr.v;
          if (veh) { stats.carHits++; veh.x += hit.px; veh.z += hit.pz; if (v > HAZARD.hurtV) { ctx.carHit?.(veh, v, px - hit.fx * 2, pz - hit.fz * 2); ctx.hurtPlayer?.(Math.min(HAZARD.hurt, 20 + v * 12), px - hit.fx, pz - hit.fz, 'car'); } }
          else if (v > HAZARD.hurtV) {
            stats.hits++;
            // (from behind you along the travel and the car's side: the 'car' hit throws you that way)
            const fx = player.x - hit.fx * 1.0 - hit.px * 0.5, fz = player.z - hit.fz * 1.0 - hit.pz * 0.5;
            ctx.hurtPlayer?.(HAZARD.hurt, fx, fz, 'car');
            ctx.ragdoll?.(hit.fx * v * 0.7 + hit.px * 2, hit.fz * v * 0.7 + hit.pz * 2);
          } else { stats.shoves++; player.x += hit.px; player.z += hit.pz; }
        }
      }
      // the peds near this train
      if (scanPeds) {
        const list = ctx.peds?.()?.list;
        if (list) for (const p of list) {
          if (p.down > 0 || hyp(p.x - _p.x, p.z - _p.z) > HAZARD.pedR) continue;
          const s = tr.v > 0.3 ? onRoute(tr, p.x, p.y, p.z, tr.s - LT - 2, tr.s + look) : NaN;
          if (s === s) {
            if (s > tr.s - 0.5) seen = true;
            if (contact(tr, p.x, (p.y ?? _n.y) + 0.2, p.z, 0.35)) {
              if (tr.v > HAZARD.hurtV) { stats.pedHits++; ctx.peds().hit?.(p, { vx: hit.fx * tr.v * 0.7 + hit.px * 2, vz: hit.fz * tr.v * 0.7 + hit.pz * 2, mass: 1.5, y: true }, 1.2); }
              else { p.x += hit.px; p.z += hit.pz; }
            }
          }
        }
      }
      if (seen) { hornFor(tr, M); if (M.brakeIn < 0 && (tr.state === 'run' || tr.state === 'follow') && !tr.estop) M.brakeIn = HAZARD.react; }
    }
    // trespass
    const near = youT && stations.some(st => hyp(st.x - px, st.z - pz) < HAZARD.trespassR);
    if (youT && !veh) { stats.onTrack += dt; }
    if (youT && near && !veh) {
      onT += dt; offT = 0;
      if (onT >= HAZARD.trespassT && t - lastCrime >= HAZARD.trespassAgain) { lastCrime = t; stats.trespass++; ctx.crime?.()?.crime?.('rail_trespass', 0.6); }
    } else { offT += dt; if (offT > 1) onT = 0; }
  }
  function dispose() { disposed = true; memo.clear(); peds.length = 0; }
  ctx.scope?.defer?.(dispose);
  /** a rocket's stretch of flight against the trains in service: the fraction along it, -1 for none. Trains take no harm: src/sim/rpg.js */
  function rocketHit(ax, ay, az, bx, by, bz) {
    const L = Math.hypot(bx - ax, by - ay, bz - az), n = Math.max(1, Math.ceil(L / 1.2));
    for (const tr of svc.trips) {
      if (!tr.started || tr.hidden || tr.s == null) continue;
      for (let i = 0; i <= n; i++) { const f = i / n; if (contact(tr, ax + (bx - ax) * f, ay + (by - ay) * f, az + (bz - az) * f, 0.25)) return f; }
    }
    return -1;
  }
  return { update, stats, dispose, rocketHit, get trespassT() { return onT; } };
}
