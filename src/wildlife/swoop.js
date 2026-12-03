// Magpie season: a nesting magpie defends its patch round the nest tree (src/wildlife/habitat.js territories).
// Walk (or ride) into the patch and the bird on the branch watches you, warbles a warning, then flies a run-up and
// dives at the back of your head: a whoosh, a beak CLACK by your ear, a peck (a few hp and a flinch) or a miss. It
// comes round again two to four times while you're in its patch, then leaves you alone for a few minutes. Passers-by
// get it now and then too (they duck, flail and run). It isn't constant:
//   - a handful of nests (8), each with its own rest after a run of swoops (SW.rest) and a memory of who it's done
//     (SW.forgetPlayer / forgetPed: it won't go for you again for a few minutes)
//   - it doesn't always bother (SW.notice / noticePed, rolled once each time you come in)
//   - after it's had a go at you no other magpie will for SW.playerRest seconds
//   - out of season (Brisbane's real August-October) only SW.offSeason nests are still cranky
//   - a helmet (the Lime one, or the cable-tie one from the Swooping Season mission), waving your arms (a swing or a
//     block) or running make it miss, give up, or come round fewer times
// Pure: no three.js. createSwoops(...) -> { step(dt, world) -> events, territories, debug() }
import { takeOff, stepFlight, bezier, groundPose, stepSettle } from './flight.js';

export const SW = {
  r: 26,                         // m round the nest tree: the patch
  leave: 12,                     // m past the patch: given up on (and you count as having left)
  scan: 0.3,                     // s between looks round
  notice: 0.7, noticePed: 0.3,   // chance it goes for you / a passer-by as you come in
  watch: [1.0, 2.6],             // s on the branch watching (and warbling) before it goes
  passes: [2, 4], passesPed: [2, 3],
  gap: [1.2, 3.0],               // s circling between passes
  dive: 1.05,                    // s the dive takes, behind you, past your head, up and away
  behind: 9, runupUp: 2.8,       // m behind you and above your head it starts each dive from
  hit: 0.65, hitRunning: 0.35, hitHelmet: 0.08, hitWaving: 0.15,
  abortHelmet: 0.55, abortWaving: 0.45,          // the bird pulls out and gives up on you
  dmg: [2, 4],
  rest: [25, 55],                // s the nest rests after a run of swoops (anybody)
  restPed: [60, 140],            // s before it goes for another passer-by
  forgetPlayer: [140, 220], forgetPed: [180, 300],
  playerRest: 60,                // s after a swoop run on you before any other magpie starts one
  offSeason: 2,                  // nests that swoop all year round
  pedNear: 70,                   // m: passers-by only get swooped near the player (where it can be seen)
};
const rr = (R, [a, b]) => a + R() * (b - a);
const ri = (R, [a, b]) => Math.floor(a + R() * (b - a + 1));

/** how a pass ends: 'hit' | 'miss' | 'abort' (it pulls out, and may give up) */
export function swoopOutcome({ helmet = false, waving = false, running = false, dodging = false }, R = Math.random) {
  if (dodging) return 'miss';
  if (helmet && R() < SW.abortHelmet) return 'abort';
  if (waving && R() < SW.abortWaving) return 'abort';
  const p = helmet ? SW.hitHelmet : waving ? SW.hitWaving : running ? SW.hitRunning : SW.hit;
  return R() < p ? 'hit' : 'miss';
}

/** territories: [{id, x, z, perch: {x, y, z}, bird}] (bird: the magpie on the branch, {x, y, z, heading, species, wing}) */
export function createSwoops({ territories, rng = Math.random, inSeason = () => true } = {}) {
  const R = rng;
  let clock = 0, playerRestUntil = -1;
  const T = territories.map((t, i) => ({ ...t, state: 'perched', t: 0, scanT: R() * SW.scan, restUntil: 0, pedUntil: 0, mem: new Map(),
    inside: new Set(), target: null, pass: 0, passes: 0, seg: null, cranky: i < SW.offSeason, runs: 0, hits: 0 }));
  for (const t of T) { const b = t.bird; b.x = t.perch.x; b.y = t.perch.y; b.z = t.perch.z; groundPose(b); }
  const active = t => inSeason() || t.cranky;
  const D2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const fwdOf = g => { const s = Math.hypot(g.vx || 0, g.vz || 0); return s > 0.6 ? { x: g.vx / s, z: g.vz / s } : { x: Math.sin(g.heading || 0), z: Math.cos(g.heading || 0) }; };
  const runup = g => { const f = fwdOf(g); return { x: g.x - f.x * SW.behind, y: g.head + SW.runupUp, z: g.z - f.z * SW.behind }; };

  function pick(t, world) {
    // who's in the patch: the player first (on foot or on a Lime / bike, not in a car), then passers-by near the player
    const cand = [];
    const P = world.player;
    if (P && P.ok) cand.push(P);
    if (clock >= t.pedUntil) for (const p of world.walkers || []) if (p.ok) cand.push(p);
    let got = null;
    for (const g of cand) {
      const d = D2(g, t), key = g.key;
      if (d > t.r + SW.leave) { t.inside.delete(key); continue; }
      if (d > t.r) continue;
      if (t.inside.has(key)) continue;                       // (rolled when they came in)
      const isP = g.kind === 'player';
      if (!isP && P && D2(g, P) > SW.pedNear) continue;      // (out of the player's sight: not yet)
      t.inside.add(key);
      if ((t.mem.get(key) || 0) > clock) continue;           // done them lately
      if (isP && clock < playerRestUntil) continue;
      if (R() >= (isP ? SW.notice : SW.noticePed)) continue;
      got = g; break;
    }
    return got;
  }

  function startRun(t, g, ev) {
    t.target = g; t.state = 'watch'; t.t = rr(R, SW.watch); t.pass = 0;
    t.passes = ri(R, g.kind === 'player' ? SW.passes : SW.passesPed);
    if (g.helmet) t.passes = Math.min(t.passes, 2);
    t.runs++;
    ev.push({ type: 'warn', t, target: g });
  }
  function endRun(t, ev, reason) {
    const g = t.target;
    if (g) {
      const isP = g.kind === 'player';
      t.mem.set(g.key, clock + rr(R, isP ? SW.forgetPlayer : SW.forgetPed));
      if (isP) playerRestUntil = clock + SW.playerRest;
      else t.pedUntil = clock + rr(R, SW.restPed);
      ev.push({ type: 'end', t, target: g, reason });
    }
    t.target = null; t.state = 'return'; t.seg = null;
    takeOff(t.bird, { ...t.perch }, { hop: 0.5 });
    t.restUntil = clock + rr(R, SW.rest);
  }

  function step(dt, world) {
    clock += dt;
    const ev = [];
    for (const t of T) {
      const b = t.bird, g = t.target;
      if (g && t.state !== 'return') {
        const live = world.find ? world.find(g.key) : g;   // the target's latest position
        if (!live || !live.ok || D2(live, t) > t.r + SW.leave) { endRun(t, ev, live && live.ok ? 'left' : 'gone'); continue; }
        Object.assign(g, live);
      }
      switch (t.state) {
        case 'perched': {
          stepSettle(b, dt);
          if (!active(t) || clock < t.restUntil) break;
          if ((t.scanT -= dt) > 0) break;
          t.scanT = SW.scan;
          const g2 = pick(t, world);
          if (g2) startRun(t, g2, ev);
          break;
        }
        case 'watch': {
          b.heading = Math.atan2(g.x - b.x, g.z - b.z);
          if ((t.t -= dt) <= 0) { t.state = 'runup'; takeOff(b, runup(g), { hop: 1.2 }); ev.push({ type: 'launch', t, target: g }); }
          break;
        }
        case 'runup': {
          const ru = runup(g);
          const st = stepFlight(b, dt, { ...ru, through: true });
          const d = Math.hypot(ru.x - b.x, ru.z - b.z);
          if (st === 'through' || d < 2.5 || (b.fl && b.fl.t > 7)) {
            t.state = 'dive'; t.seg = { a: { x: b.x, y: b.y, z: b.z }, u: 0, done: false };
            ev.push({ type: 'dive', t, target: g, pass: t.pass });
          }
          break;
        }
        case 'dive': {
          // a curve from where it is, through a point just behind and above the head, out ahead and up; the middle
          // and the end follow the target (it homes in)
          const f = fwdOf(g), s = t.seg;
          // (the control point is set so the curve passes Q - just behind and over the head - half way through)
          const e = { x: g.x + f.x * 7, y: g.head + 4, z: g.z + f.z * 7 };
          const Q = { x: g.x - f.x * 0.35, y: g.head + 0.3, z: g.z - f.z * 0.35 };
          const c = { x: 2 * Q.x - (s.a.x + e.x) / 2, y: 2 * Q.y - (s.a.y + e.y) / 2, z: 2 * Q.z - (s.a.z + e.z) / 2 };
          s.u = Math.min(1, s.u + dt / SW.dive);
          const px = b.x, py = b.y, pz = b.z;
          bezier(s.a, c, e, s.u, b);
          const vx = b.x - px, vy = b.y - py, vz = b.z - pz, vh = Math.hypot(vx, vz);
          if (vh > 1e-5) b.heading = Math.atan2(vx, vz);
          const w = b.wing;
          w.open = 1; w.flap = s.u < 0.5 ? 0.35 : 0.1 + 0.8 * Math.sin(s.u * 40); w.outer = s.u < 0.5 ? -0.5 : 0.3 * Math.sin(s.u * 40 - 0.7);
          w.sweep = s.u < 0.5 ? 0.55 : 0.05; w.pitch = -Math.atan2(vy, Math.max(1e-4, vh)) * 0.8; w.bank = 0; w.legs = 1.2; w.tail = 0;
          if (!s.done && s.u >= 0.5) {
            s.done = true;
            const out = swoopOutcome(g, R);
            const dmg = out === 'hit' ? Math.round(rr(R, SW.dmg)) : 0;
            if (out === 'hit') t.hits++;
            ev.push({ type: out, t, target: g, dmg, pass: t.pass, x: b.x, y: b.y, z: b.z });
            if (out === 'abort' && R() < 0.5) t.pass = t.passes;   // (gave up on you)
          }
          if (s.u >= 1) {
            t.pass++;
            if (t.pass >= t.passes) { endRun(t, ev, 'done'); break; }
            t.state = 'circle'; t.t = rr(R, SW.gap);
            b.fl = null; takeOff(b, runup(g), { hop: 0 });
          }
          break;
        }
        case 'circle': {                                   // out and round, then the run-up again
          t.t -= dt;
          const f = fwdOf(g), side = t.pass % 2 ? 1 : -1;
          const wp = t.t > 0 ? { x: g.x + f.z * side * 10, y: g.head + 5, z: g.z - f.x * side * 10, through: true } : { ...runup(g), through: true };
          stepFlight(b, dt, wp);
          if (t.t <= 0) t.state = 'runup';
          break;
        }
        case 'return': {
          if (!b.fl) takeOff(b, { ...t.perch }, { hop: 0.3 });
          if (stepFlight(b, dt, t.perch) === 'landed') { t.state = 'perched'; b.heading += Math.PI; }
          break;
        }
      }
    }
    return ev;
  }
  return {
    step, territories: T,
    get clock() { return clock; },
    get playerRestUntil() { return playerRestUntil; },
    /** start a run on this target now (debug / demo): the nearest nest */
    force(g, world) {
      let best = null, bd = Infinity;
      for (const t of T) { const d = D2(t, g); if (d < bd) { bd = d; best = t; } }
      if (!best) return null;
      if (best.target) endRun(best, [], 'forced');
      best.state = 'perched'; best.restUntil = 0; best.bird.fl = null;
      const b = best.bird; b.x = best.perch.x; b.y = best.perch.y; b.z = best.perch.z;
      best.mem.delete(g.key); playerRestUntil = -1;
      const ev = []; startRun(best, g, ev); best.t = 0.6;
      return best;
    },
    debug: () => T.map(t => ({ id: t.id, park: t.park, x: Math.round(t.x), z: Math.round(t.z), state: t.state, pass: t.pass, passes: t.passes, target: t.target?.key || null,
      rest: Math.max(0, t.restUntil - clock).toFixed(0), runs: t.runs, hits: t.hits, active: active(t) })),
  };
}
