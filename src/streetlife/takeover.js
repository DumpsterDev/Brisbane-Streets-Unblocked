// Kids taking over an intersection (src/streetlife/*): now and then (the first after ~2 minutes, then every 3-5 minutes)
// a mob of 5-10 kids on e-bikes rides in from the streets round a signalised intersection 40-115 m from you (one in
// front of you, by preference) and holds it for 30-45 s:
//   GATHER   each rides the kerb lanes toward it (src/streetlife/ridenet.js lane mode, a goal biasing the turns)
//   OCCUPY   most ride circles round the middle (the biggest circle that's all rideable ground), pulling wheelies;
//            some get off and stand about in the road with their bikes on the stand, laughing, pointing, mouthing off.
//            Traffic can't get through: the kids, and the middle of the intersection, are obstacles to every car
//            (src/osm/traffic.js stops for them and queues behind); the drivers lean on the horn; passers-by tell
//            them off (StreetLines.atKids) and the kids give it back (StreetLines.kids); a stopped driver has a go
//            too. Someone rings it in (no wanted level: it isn't you), and the patrol car's patrol leans that way
//            (traffic.hotspot).
//   SCATTER  when the police turn up (a QPS car or officers near), when you get stuck in (punch one, ride or drive into
//            them), or when they're bored: everyone back on their bikes and off in different directions, flat out,
//            wheelies and all; gone once they're out of sight.
// ctx: as src/streetlife/index.js; riders: src/streetlife/riders.js.
import { StreetLines } from '../streetlines.js';
import { circleFits, startLane, wrapA } from './ridenet.js';
import { rngOf, DOMAIN } from '../sim/worldseed.js';

// (clear: m past the circle at which a kid riding away from the scatter is out of the event)
const T_BLEND = 1.5;   // s: a circler's ride-in blended onto the room's circle (updateShared)
export const TAKEOVER = { first: [100, 160], every: [180, 300], occupy: [30, 45], kids: [5, 10], dist: [40, 115], gather: 24, clear: 35 };

export function createTakeover(ctx, R, riders) {
  const { player, RN, W } = ctx;
  const rng0 = ctx.rng || Math.random;
  let rng = rng0;   // (online: a stream of the room's takeover while it runs - the same kids on every screen)
  const rnd = (a, b) => a + rng() * (b - a);
  const pick = a => a[Math.floor(rng() * a.length) % a.length];
  let ev = null, nextT = null;
  const stats = { started: 0, scattered: { police: 0, player: 0, bored: 0, forced: 0 }, honks: 0, toldOff: 0, backchat: 0, driverLines: 0, calls: 0, maxStopped: 0 };
  const honkT = new WeakMap();
  const now = () => ctx.time();

  // ---------------------------------------------------------------- where
  function candidates(force = false) {
    const vx = player.viewX ?? 0, vz = player.viewZ ?? 1, out = [];
    for (const J of RN.junctions || []) {
      // (the signal junctions: two-phase ones are crossroads; a single-phase one is a corner or a mid-block crossing)
      const dx = J.x - player.x, dz = J.z - player.z, d = Math.hypot(dx, dz);
      if (d < TAKEOVER.dist[0] || d > TAKEOVER.dist[1] * (force ? 1.6 : 1)) continue;
      if (!R.isRoadAt(J.x, J.z) || (W.playable && !W.playable(J.x, J.z))) continue;
      const kerbs = (J.approaches || []).map(i => R.LE[i]).filter(Boolean).map(e => (e.lane !== 0 && e.link?.lanes?.[e.dir]?.[0]) || e).filter(e => R.kerbLane(e));
      if (kerbs.length < 2) continue;
      const roads = new Set(kerbs.map(e => e.road?.name || e.road?.id)).size;
      out.push({ J, d, kerbs, score: (dx * vx + dz * vz) / d * 1.5 - Math.abs(d - 75) / 35 + (J.groups === 2 ? 0.8 : 0) + Math.min(3, roads) * 0.4 + kerbs.length * 0.1 + rng() * 0.6 });
    }
    return out.sort((a, b) => b.score - a.score);
  }
  function pickSpot(force) {
    for (const c of candidates(force).slice(0, 8)) {
      const r = circleFits(R, c.J.x, c.J.z, 3.5, 7);
      if (r) return { ...c, r };
    }
    return null;
  }
  // a kerb-lane point 25-70 m from the junction, on a lane heading into it, out of the player's sight; null when there
  // is none now (the kid comes a moment later - spawnOne). force (debugTakeover): somewhere in any case, as before
  // (2026-10-09: it used to fall back to any point 45 m+ from you, in view or not - the pop-in probe saw a takeover's
  //  first kids appear together in plain view 50-60 m off)
  function approach(J, kerbs, force = true) {
    let fallback = null;
    for (let t = 0; t < 30; t++) {
      const sp = RN.randomLaneNear(J.x, J.z, 25, 70, rng);
      if (!sp) continue;
      let e = sp.edge, s = sp.s;
      if (e.lane !== 0 && e.link?.lanes?.[e.dir]?.[0]) { const k0 = e.link.lanes[e.dir][0]; s = s * k0.len / (e.len || 1); e = k0; }
      if (!R.kerbLane(e) || s > e.len - 2) continue;
      const end = e.pts[e.pts.length - 1], p = R.sampleLane(e, s, {});
      const toJ = Math.hypot(J.x - p.x, J.z - p.z), endJ = Math.hypot(J.x - end[0], J.z - end[1]);
      if (endJ > toJ - 3) continue;                                     // not heading toward it
      if (ctx.traffic?.cars.some(c => Math.abs(c.x - p.x) < 7 && Math.abs(c.z - p.z) < 7)) continue;
      const spot = { edge: e, s };
      if (riders.hidden(p.x, p.z)) return spot;
      if (!fallback && Math.hypot(p.x - player.x, p.z - player.z) > 45) fallback = spot;
    }
    if (!force) {                                                       // (the junction's own kerb lanes in, out of sight)
      for (const e of kerbs) {
        const s = Math.max(0, e.len - rnd(20, 35)), p = R.sampleLane(e, s, {});
        if (riders.hidden(p.x, p.z) && !ctx.traffic?.cars.some(c => Math.abs(c.x - p.x) < 7 && Math.abs(c.z - p.z) < 7)) return { edge: e, s };
      }
      return null;
    }
    if (fallback) return fallback;
    const e = pick(kerbs);
    return { edge: e, s: Math.max(0, e.len - rnd(20, 35)) };
  }

  // ---------------------------------------------------------------- start
  function start(force = false) {
    if (ev) return null;
    const sp = pickSpot(force);
    if (!sp) return null;
    const J = sp.J, n = Math.floor(rnd(TAKEOVER.kids[0], TAKEOVER.kids[1] + 0.999));
    ev = { J, cx: J.x, cz: J.z, r: sp.r, kids: [], phase: 'gather', t: 0, occT: rnd(...TAKEOVER.occupy), lineT: rnd(2, 4), pedT: rnd(4, 7), drvT: rnd(6, 10),
      backT: -1, called: false, aggro: false, why: null, ob: { x: J.x, z: J.z, r: sp.r + 0.8, kind: 'kids' }, name: W.placeName?.(J.x, J.z) || 'an intersection',
      spawnQ: n, spawnT: 0, kerbs: sp.kerbs, stand: 0, force };
    stats.started++;
    for (let i = 0; i < Math.min(n, 4); i++) spawnOne();
    return ev;
  }
  // (online: a shared takeover's kids are the junction area's owner's - they ride in on that screen and are relayed to the
  //  others as riders, so everyone sees the same kids in the same clothes on the same lines; sync-world, 2026-10-30)
  const runsKids = () => !ev || !ev.shared || !ctx.owns || ctx.owns(ev.cx, ev.cz);
  function spawnOne() {
    if (!ev || ev.spawnQ <= 0 || !runsKids()) return null;
    const sp = approach(ev.J, ev.kerbs, ev.force);
    if (!sp) return null;                                             // (nowhere out of sight now: the next try)
    ev.spawnQ--;
    const a = riders.spawnKid(sp.edge, sp.s, { goal: { x: ev.cx, z: ev.cz } });
    a.takeover = { ev, role: null, keep: true, arrived: false, standT: 0, gestT: rnd(1, 4), j: ev.shared ? ev.nextJ++ : -1 };
    a.cruise = rnd(7, 8.5);
    a.laneOff = (rng() - 0.5) * 1.2;
    ev.kids.push(a);
    return a;
  }

  // ---------------------------------------------------------------- the kids' roles at the intersection
  function arrive(a) {
    const T = a.takeover;
    T.arrived = true;
    const standers = ev.kids.filter(k => k.takeover?.role === 'stand').length;
    T.role = standers < Math.max(1, Math.round(ev.kids.length * 0.3)) && rng() < 0.5 ? 'stand' : 'circle';
    if (ev.shared && T.j >= 0) {           // (online: the room's schedule says who circles where - src/sim/wildsched.js takeoverKid)
      const K = ev.sh.take.kid(ev.shared, T.j, {}); T.K = K; T.role = K.role;
      if (K.role === 'circle') {
        a.mode = 'circle'; a.circ = { x: K.cx, z: K.cz, r: K.r, dir: K.dir }; a.circleV = K.v; T.blendT = 0;
        { const P0 = ev.sh.take.kidAt(K, ev.shared, ev.sh.tickF(), {}); T.blendDur = Math.max(T_BLEND, Math.min(8, Math.hypot(P0.x - a.x, P0.z - a.z) / 2.5)); }   // (further off: longer, so it is never hurried across)
        // (on its circle: drawn where the schedule has it at the frame's moment - src/streetlife/riders.js draw - not where the
        //  last step left it: the steps read the room's clock in real time, two in one frame at nearly the same moment)
        const S = ev.sh; T.schedAt = o => (T.blendT >= T.blendDur && a.mode === 'circle' && a.takeover === T && ev && ev.shared ? (S.take.kidAt(K, ev.shared, S.tickF(), o), true) : false);
        a.schedAt = T.schedAt; return;
      }
      const P = ev.sh.take.kidAt(K, ev.shared, ev.sh.tickF(), {}); T.legged = true;
      a.mode = 'leg'; a.tx = P.x; a.tz = P.z; a.legT = 0; a.after = { fn: dismount }; return;
    }
    if (T.role === 'circle') {
      a.mode = 'circle'; a.circ = { x: ev.cx + (rng() - 0.5) * 1.2, z: ev.cz + (rng() - 0.5) * 1.2, r: ev.r * rnd(0.6, 1), dir: rng() < 0.5 ? 1 : -1 };
      a.circleV = rnd(3.6, 5.4);
    } else {
      // ride to a spot in the road near the middle, then off and stand about
      for (let t = 0; t < 12; t++) {
        const th = rng() * Math.PI * 2, rr = ev.r * rnd(0.2, 0.75), x = ev.cx + Math.cos(th) * rr, z = ev.cz + Math.sin(th) * rr;
        if (R.okSpot(x, z) && R.clearLine(a.x, a.z, x, z)) { a.mode = 'leg'; a.tx = x; a.tz = z; a.legT = 0; a.after = { fn: dismount }; return; }
      }
      T.role = 'circle'; arrive(a);
    }
  }
  function dismount(a) {
    const T = a.takeover; if (!T || !ev) { riders.resume(a); return; }
    a.state = 'stand'; a.v = 0; a.mode = 'stop';
    a.vx = a.x; a.vz = a.z; a.vh = a.heading; a.vFallen = false;
    const sx = Math.cos(a.heading) * 0.7, sz = -Math.sin(a.heading) * 0.7;   // step off to the bike's left
    if (R.okSpot(a.x + sx, a.z + sz)) { a.x += sx; a.z += sz; }
    a.heading = Math.atan2(ev.cx - a.x, ev.cz - a.z) + (rng() - 0.5) * 2;
    a.modeFn = standAbout;
    ev.stand++;
  }
  function standAbout(a, dt) {
    const T = a.takeover; if (!T) return;
    T.gestT -= dt;
    if (T.gestT <= 0) {
      T.gestT = rnd(2.5, 6);
      a.h.gesture?.(pick(['laugh', 'point', 'dismiss', 'clap', 'shrug', 'laugh', 'wave']));
      // turn to watch the circling, or whoever's mouthing off
      const tx = rng() < 0.6 ? ev?.cx ?? a.x : player.x, tz = rng() < 0.6 ? ev?.cz ?? a.z : player.z;
      a.heading = Math.atan2(tx - a.x, tz - a.z) + (rng() - 0.5) * 0.6;
    }
  }
  function remount(a) {
    if (a.state !== 'stand' || a.bikeGone) return;                   // (you took the bike: src/streetlife/riders.js takeBike)
    a.x = a.vx; a.z = a.vz; a.heading = a.vh; a.state = 'ride'; a.modeFn = null; a.v = 0;
  }

  // ---------------------------------------------------------------- scatter
  function scatter(why) {
    if (!ev || ev.phase === 'scatter') return;
    ev.phase = 'scatter'; ev.why = why; ev.t = 0;
    stats.scattered[why] = (stats.scattered[why] || 0) + 1;
    // away from the trouble (the police car / you), else every which way
    let th0 = rng() * Math.PI * 2, spread = Math.PI * 2;
    const thr = ev.threat;
    if (thr) { th0 = Math.atan2(ev.cz - thr.z, ev.cx - thr.x); spread = Math.PI * 1.3; }
    const n = ev.kids.length;
    ev.kids.forEach((a, i) => {
      if (a.gone) return;
      a.takeover.keep = false; a.takeover.role = 'flee';
      // (every kid's goal turns away, the ones off their bike too: a kid down when it broke up used to keep the
      //  intersection as his goal and, back on the bike, rode straight back to it)
      const th = th0 + (n > 1 ? (i / (n - 1) - 0.5) * spread : 0) + (rng() - 0.5) * 0.4;
      const dx = Math.cos(th), dz = Math.sin(th);
      a.goal = { x: ev.cx + dx * 160, z: ev.cz + dz * 160 };
      if (a.state === 'stand') remount(a);
      if (a.state !== 'ride') return;
      a.cruise = rnd(8, 9); a.wheelie = rng() < 0.5 ? rnd(1, 2.5) : 0;
      const lp = R.nearestKerb(a.x, a.z, 16, dx, dz);
      if (lp && R.clearLine(a.x, a.z, lp.x, lp.z)) { a.mode = 'leg'; a.tx = lp.x; a.tz = lp.z; a.legT = 0; a.after = { lane: lp.edge, s: lp.s }; }
      else riders.resume(a);
    });
    const loud = ev.kids.filter(k => !k.gone && k.vis).slice(0, 2);
    loud.forEach((k, i) => StreetLines.kids(k, { delay: 0.3 + i * 1.1, key: k.key }));
    if (why === 'police') ctx.subtitle?.('The kids scatter as the QPS car rolls up.', 2.4);
  }
  function threatNear() {
    const C = ctx.crime?.S, x = ev.cx, z = ev.cz, k = ev.phase === 'gather' ? 0.5 : 1;   // (riding in, they only notice what's close)
    for (const u of C?.units || []) if (!u.leaving && Math.hypot(u.x - x, u.z - z) < 90 * k) return { why: 'police', src: 'unit', x: u.x, z: u.z };
    for (const o of C?.officers || []) if (!o.civilian && !o.leaving && o.state !== 'gone' && Math.hypot(o.x - x, o.z - z) < 30 * k) return { why: 'police', src: 'officer', x: o.x, z: o.z };
    for (const c of ctx.traffic?.cars || []) if (c.police && Math.hypot(c.x - x, c.z - z) < (c.siren ? 120 : 30) * k) return { why: 'police', src: 'patrol car', x: c.x, z: c.z };
    for (const t of ctx.swat?.trucks || []) if (Math.hypot(t.x - x, t.z - z) < 120) return { why: 'police', src: 'SERT', x: t.x, z: t.z };
    if (ev.aggro || ev.kids.some(k => k.takeover?.aggro)) return { why: 'player', x: player.x, z: player.z };
    const D = player.driving;
    if (D && Math.abs(D.v || 0) > 3 && Math.hypot(D.x - x, D.z - z) < ev.r + 5) return { why: 'player', x: D.x, z: D.z };
    if ((C?.wanted || 0) > 0 && Math.hypot(player.x - x, player.z - z) < 40) return { why: 'police', x: player.x, z: player.z };
    return null;
  }

  // ---------------------------------------------------------------- the street's reaction: horns, words, a phone call
  function reactions(dt) {
    const x = ev.cx, z = ev.cz;
    // the cars held up: their horns; and they're legitimately stopped (src/osm/traffic.js won't respawn them as stuck)
    let stopped = 0;
    for (const c of ctx.traffic?.cars || []) {
      const d = Math.hypot(c.x - x, c.z - z);
      if (d > 45) continue;
      c.stuckT = 0;
      if (d < 32 && c.v < 0.8) {
        stopped++;
        let t = honkT.get(c) ?? rnd(0.5, 2.5);
        t -= dt;
        if (t <= 0 && now() - (ev.lastHonk || -9) > 1.1) { ctx.sfx?.horn?.(c.x, c.z, c.bus); stats.honks++; ev.lastHonk = now(); t = rnd(3.5, 8); }
        honkT.set(c, t);
      }
    }
    stats.maxStopped = Math.max(stats.maxStopped, stopped);
    ev.stopped = stopped;
    const near = Math.hypot(player.x - x, player.z - z) < 70;
    if (!near) return;
    // the kids mouth off
    if ((ev.lineT -= dt) <= 0) {
      ev.lineT = rnd(3.5, 6.5);
      const k = pick(ev.kids.filter(k => !k.gone && k.state !== 'fallen'));
      if (k) StreetLines.kids(k, { key: k.key });
    }
    // a passer-by tells them off (stops and has a go), a kid answers back
    if ((ev.pedT -= dt) <= 0) {
      ev.pedT = rnd(6, 11);
      const p = nearestPed(x, z, ev.r + 22);
      if (p) {
        if (StreetLines.atKids(p)) {
          stats.toldOff++;
          p.h?.gesture?.(pick(['fist_shake', 'point', 'shake_head', 'dismiss']));
          ctx.peds?.talkHold?.(p, { x, z }); const face = p.talk?.face;
          ctx.after?.(rnd(2.5, 4), () => { if (p.talk && p.talk.face === face) ctx.peds?.talkRelease?.(p); });
          ev.backT = rnd(1.6, 2.6);
        }
        if (!ev.called && rng() < 0.35) {           // someone rings it in (the police come when they come: the patrol car)
          ev.called = true;
          const q = nearestPed(x, z, ev.r + 30, p);
          if (q && StreetLines.callCops(q, { delay: 1.2 })) stats.calls++;
        }
      }
    }
    if (ev.backT > 0 && (ev.backT -= dt) <= 0) {
      const k = pick(ev.kids.filter(k => !k.gone && k.state !== 'fallen'));
      if (k && StreetLines.kids(k, { key: k.key })) { stats.backchat++; if (k.state === 'stand') k.h.gesture?.('dismiss'); }
    }
    // a held-up driver has a go
    if ((ev.drvT -= dt) <= 0) {
      ev.drvT = rnd(7, 13);
      const c = (ctx.traffic?.cars || []).filter(c => c.v < 0.8 && Math.hypot(c.x - x, c.z - z) < 28).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
      if (c) {
        const persona = pick(['tradie', 'bloke', 'bloke', 'sheila', 'older_man']), voice = StreetLines.voicePool(persona, persona === 'sheila')[(c.e >>> 0) % 5] || null;
        const drv = { x: c.x + c.dz * 0.4, z: c.z - c.dx * 0.4, key: 'drv_sl_' + (c.id ?? c.e), state: 'ok' };
        if (StreetLines.atKids(drv, { persona, name: 'Driver', voice, prio: 2 })) { stats.driverLines++; ctx.sfx?.horn?.(c.x, c.z, c.bus); }
      }
    }
  }
  function nearestPed(x, z, r, not = null) {
    let best = null, bd = r;
    for (const p of ctx.peds?.list || []) {
      if (p === not || p.down > 0 || p.talk || p.mode === 'sit' || ctx.held?.(p)) continue;
      const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  // ---------------------------------------------------------------- the step
  // ---------------------------------------------------------------- online: the room's takeovers (SHARED_WORLD 4.3)
  // When and where come from the room's schedule (src/multiplayer/wild.js take: the same junction, start and hold on
  // every screen, and the room's traffic stops there - server/wild.mjs); the kids are this screen's riders, seeded from
  // the takeover so every screen has the same number, the same roles, and the circlers on the same circles at the same
  // angle at the same tick. A threat seen here (the police, its player getting stuck in) ends it for everyone (SCATTER).
  const _K = {}, _P = {};
  function updateShared(dt, obstacles, S) {
    const tick = S.tickF(), T = S.take.near(player.x, player.z, 230, tick);
    if (ev && (!ev.shared || !T || ev.shared.id !== T.id)) end();
    if (!T) return;
    if (!ev) {
      if (T.phase === 'scatter') return;                                // (over by the time you're here)
      const J = (RN.junctions || [])[T.j]; if (!J) return;
      const kerbs = (J.approaches || []).map(i => R.LE[i]).filter(Boolean).map(e => (e.lane !== 0 && e.link?.lanes?.[e.dir]?.[0]) || e).filter(e => R.kerbLane(e));
      if (!kerbs.length) return;
      rng = rngOf(S.plan.seed, DOMAIN.take, T.id, 1);
      ev = { J, cx: T.x, cz: T.z, r: T.r, kids: [], phase: 'gather', t: 0, occT: (T.end - T.occ) / 30, lineT: rnd(2, 4), pedT: rnd(4, 7), drvT: rnd(6, 10),
        backT: -1, called: false, aggro: false, why: null, ob: { x: T.x, z: T.z, r: T.r + 0.8, kind: 'kids' }, name: W.placeName?.(T.x, T.z) || 'an intersection',
        spawnQ: T.kids, spawnT: 0, kerbs, stand: 0, force: false, shared: T, sh: S, nextJ: 0 };
      stats.started++; stats.shared = (stats.shared || 0) + 1;
      for (let i = 0; i < Math.min(T.kids, T.phase === 'occupy' ? T.kids : 4); i++) spawnOne();
    }
    ev.shared = T; ev.tick = tick;
    ev.kids = ev.kids.filter(k => !k.gone);
    // (the junction's area went to another player - its owner rides its own kids in now: this screen's go once out of
    //  sight, or after 2 s in view, so the two crews are never both drawn for long)
    if (!runsKids()) for (const a of ev.kids) { a.notMine = (a.notMine || 0) + dt; if (!a.h.rag && (!a.vis || a.notMine > 2)) riders.removeAgent(a); }
    else for (const a of ev.kids) a.notMine = 0;
    ev.kids = ev.kids.filter(k => !k.gone);
    if (T.phase === 'gather' || T.phase === 'occupy') {
      ev.t += dt;
      if ((ev.spawnT -= dt) <= 0 && ev.spawnQ > 0) { ev.spawnT = rnd(0.4, 1.4); spawnOne(); }
      // (arrived on riding up to the middle; holding it already, one still far off after 12 s here arrives where it is: it
      //  was put on its circle from 25-70 m off as soon as it spawned in a hold under way - a lurch every screen saw)
      for (const a of ev.kids) if (!a.takeover?.arrived && a.state === 'ride' && (Math.hypot(a.x - ev.cx, a.z - ev.cz) < ev.r + 9 || (T.phase === 'occupy' && ev.t > 12))) arrive(a);
      if (T.phase === 'occupy') {
        if (ev.phase === 'gather') { ev.phase = 'occupy'; ev.t = 0; }
        obstacles?.push(ev.ob);
        reactions(dt);
        // the circlers where the schedule has them (eased in from where they rode up), the standers at their spots
        const k = Math.min(1, dt * 2.5);
        for (const a of ev.kids) {
          const TT = a.takeover; if (!TT?.K) continue;
          S.take.kidAt(TT.K, T, tick, _P);
          if (TT.K.role === 'circle' && a.state === 'ride' && a.mode === 'circle') {
            // (eased in from where it rode up over T_BLEND s - the share taken a step growing to all of it - then on it: it was
            //  eased at 2.5 a second and put on it at 1.5 m, a jump of 1.5 m in one step that the others saw as well)
            TT.blendT = (TT.blendT || 0) + dt; const u = Math.min(1, TT.blendT / (TT.blendDur || T_BLEND)), f = u >= 1 ? 1 : k + (1 - k) * u * u * u;
            a.x += (_P.x - a.x) * f; a.z += (_P.z - a.z) * f; a.heading = _P.heading; a.v = TT.K.v;
          } else if (TT.K.role === 'stand' && a.state === 'ride' && a.mode !== 'leg' && !TT.legged) { TT.legged = true; a.mode = 'leg'; a.tx = _P.x; a.tz = _P.z; a.legT = 0; a.after = { fn: dismount }; }
        }
      }
      const th = threatNear();
      if (th) { ev.threat = th; S.take.scatter(T, player.x, player.z); scatter(th.why); }
      return;
    }
    if (ev.phase !== 'scatter') scatter(ev.why || 'bored');
    for (const a of ev.kids) {
      const d = Math.hypot(a.x - player.x, a.z - player.z);
      if (a.state === 'ride' && ev.t > 6 && !a.vis && d > 45 && !a.h.rag) riders.removeAgent(a);
      else if (a.state === 'ride' && !a.h.rag && Math.hypot(a.x - ev.cx, a.z - ev.cz) > ev.r + TAKEOVER.clear) { a.takeover = null; a.modeFn = null; }
    }
    ev.t += dt;
    ev.kids = ev.kids.filter(k => !k.gone && k.takeover);
  }
  function update(dt, obstacles) {
    const S = ctx.wild?.();
    if (S?.take) return updateShared(dt, obstacles, S);
    if (rng !== rng0) rng = rng0;                                        // (back to solo)
    const t = now();
    if (nextT === null) nextT = t + rnd(...TAKEOVER.first);
    if (!ev) {
      const hour = ctx.hour();
      if (t >= nextT) {
        if (hour > 7 && hour < 23.6 && !((ctx.crime?.S?.wanted || 0) > 0) && player.hp > 0 && !ctx.busy?.()) { if (!start()) nextT = t + 20; }
        else nextT = t + 30;
      }
      return;
    }
    ev.t += dt;
    ev.kids = ev.kids.filter(k => !k.gone);
    if (Math.hypot(player.x - ev.cx, player.z - ev.cz) > 230) { end(); return; }   // (you've gone: it's nobody's show)
    if ((ev.spawnT -= dt) <= 0 && ev.spawnQ > 0 && ev.phase === 'gather') { ev.spawnT = rnd(0.4, 1.4); spawnOne(); }
    if (ev.phase === 'gather' || ev.phase === 'occupy') {
      for (const a of ev.kids) {
        const T = a.takeover;
        if (!T.arrived && a.state === 'ride' && Math.hypot(a.x - ev.cx, a.z - ev.cz) < ev.r + 9) arrive(a);
        // back on the bike after a fall: back to the circling
        else if (T.arrived && ev.phase === 'occupy' && a.state === 'ride' && a.mode !== 'circle' && a.mode !== 'leg' && Math.hypot(a.x - ev.cx, a.z - ev.cz) < ev.r + 14) arrive(a);
        // lost on the way (a wrong turn): out of sight, put on a lane into it again
        if (!T.arrived && a.state === 'ride' && !a.vis && (Math.hypot(a.x - ev.cx, a.z - ev.cz) > 90 || ev.t > TAKEOVER.gather + 10)) {
          const sp = approach(ev.J, ev.kerbs, ev.force);
          if (sp) { const p = R.sampleLane(sp.edge, sp.s, {}); a.x = p.x; a.z = p.z; a.heading = Math.atan2(p.dx, p.dz); startLane(a, R, sp.edge, sp.s, 0); }
        }
      }
      if (ev.phase === 'gather' && ev.kids.length && (ev.kids.filter(k => k.takeover.arrived).length >= Math.ceil(ev.kids.length * 0.6) || ev.t > TAKEOVER.gather)) { ev.phase = 'occupy'; ev.t = 0; ev.spawnQ = 0; }
      else if (ev.phase === 'gather' && !ev.kids.length && ev.t > TAKEOVER.gather) { end(); return; }   // (none could come out of sight: it didn't happen)
      if (ev.phase === 'occupy') {
        obstacles?.push(ev.ob);
        if (ctx.traffic && !ctx.traffic.hotspot) ctx.traffic.hotspot = { x: ev.cx, z: ev.cz };   // (the patrol car's turns lean this way)
        reactions(dt);
        if (ev.t > ev.occT) scatter('bored');
      }
      const th = threatNear();
      if (th) { ev.threat = th; scatter(th.why); }
      if (ev && ev.phase !== 'scatter' && !ev.kids.length && ev.spawnQ <= 0) end();
      return;
    }
    // scattering: gone once out of sight (or well away); one still in view who has got clear of the intersection is out
    // of it - he rides on as an ordinary kid (as end() leaves them). It used to be the event that waited for him: a kid
    // riding off in plain view kept the takeover going (its kids "holding" it, the next one's timer not started) until
    // the 90 s cut-off - tools/test_streetlife.mjs failed ~1 run in 5 on it: one still in view 100+ m off up the street)
    for (const a of ev.kids) {
      const d = Math.hypot(a.x - player.x, a.z - player.z);
      if (a.state === 'ride' && ev.t > 6 && !a.vis && d > 45 && !a.h.rag) riders.removeAgent(a);   // (in view they ride on: see end())
      else if (a.state === 'ride' && !a.h.rag && Math.hypot(a.x - ev.cx, a.z - ev.cz) > ev.r + TAKEOVER.clear) { a.takeover = null; a.modeFn = null; }
      else if (a.state === 'ride' && a.wheelie <= 0 && rng() < dt * 0.25) a.wheelie = rnd(1, 2.4);
    }
    ev.kids = ev.kids.filter(k => !k.gone && k.takeover);
    if (!ev.kids.length || ev.t > 90) end();
  }
  // the event is over: any kid still about rides on as an ordinary rider (gone once out of range: src/streetlife/riders.js)
  function end() {
    if (ev) for (const a of ev.kids) if (!a.gone) { if (a.state === 'stand') remount(a); a.takeover = null; a.modeFn = null; if (a.mode === 'circle' || a.mode === 'stop') riders.resume(a); }
    ev = null;
    nextT = now() + rnd(...TAKEOVER.every);
  }
  return {
    update, start, scatter, end, stats,
    get ev() { return ev; }, get nextT() { return nextT; }, set nextT(v) { nextT = v; },
    /** how many people the event still needs room for (src/streetlife/riders.js budget) */
    reserve: () => (ev && runsKids() ? ev.spawnQ : 0),
    active: () => !!ev,
    /** a kid of the takeover got hit / punched / ridden into: they scatter */
    aggro: () => { if (ev) ev.aggro = true; },
    debug: () => ev && { phase: ev.phase, t: +ev.t.toFixed(1), at: ev.name, x: +ev.cx.toFixed(1), z: +ev.cz.toFixed(1), r: ev.r, kids: ev.kids.length, waiting: ev.spawnQ,
      roles: ev.kids.map(k => k.takeover?.role || '-'), stopped: ev.stopped || 0, why: ev.why, threat: ev.threat ? { src: ev.threat.src, d: +Math.hypot(ev.threat.x - ev.cx, ev.threat.z - ev.cz).toFixed(1) } : null },
    _wrap: wrapA,
  };
}
