// The ferry service (Phase 5): AI skippers running each line's timetable, and what happens to a ferry the player takes.
// Pure: no three.js (tools/test_ferry.mjs runs it on the real map, minutes of service in a second).
//
//   const svc = createService(net, { now0 })
//   svc.ferries                    [{ id, line, B (the hull: src/ferry/boat.js state), mode, state, ... }]
//   svc.step(dt, ext)              ext: { obstacles: [{ x, z, r, kind }] (jet skis, swimmers...), boxes: [...] (pontoons),
//                                  playerAway(F) -> bool, unseen(F) -> bool }  -> events [{ kind, F, berth }]
//   svc.take(F) / svc.abandon(F)   the player takes the helm / walks away from it
//   svc.board(name)                -> what the timetable board at a terminal says
//
// An AI skipper drives a leg kinematically along the planned path (route.js planLeg: astern out of the berth, the swing,
// the channel, the approach): the speed follows the path's braking profile, capped by what's ahead (another ferry, a jet
// ski, a swimmer, your ferry): it slows, stops and sounds the horn. The hull's pitch / roll / heave come from what it is
// doing (boat.js hullMotion). Modes:
//   'ai'      on the timetable (state 'dwell' at a berth, 'leg' under way)
//   'player'  you have the helm (boat.js physics, src/ferry/index.js)
//   'burnt'   a rocket (online only: server/rpg.mjs burnBoat): burn(F); boat.js physics with no jets to a stop, in everyone's way, until relieve(F) tows it back
//   'drift'   abandoned: boat.js physics with the jets idle. After a while, once you're away from it, a relief skipper
//             takes it back into service (a planned leg to the nearest free berth of its line); if that can't be done
//             it is towed away out of sight and comes back at a berth.
// Berths: a ferry holds off (75 m short) while another boat lies in the berth it is heading for; after HOLD_MAX s it
// skips that stop. A boat that sits in its way mid-river is gone round (re-planned with it marked) after BLOCK_REPLAN s.
// Two AI ferries waiting on each other: the lower id goes (no deadlock).
import { HULL, pathAt, makePath, PENDING } from './route.js';
import { newBoat, stepBoat, hullMotion } from './boat.js';

// the braking a skipper plans with for something in the way (inside the 1.2 m/s^2 it can actually brake: margin)
const STOP_DEC = 0.9;
export const SERVICE = Object.freeze({
  minDwell: 18,        // s alongside: the gangway down, people off and on, the gangway up
  holdOff: 75,         // m short of a busy berth it waits
  holdMax: 60,         // s waiting before it skips the stop
  blockReplan: 22,     // s stopped behind something mid-river before going round it
  abandonWait: 20,     // s an abandoned ferry drifts before a relief skipper comes
  towAfter: 60,        // s more (no way back found / stuck): towed off out of sight
  hornEvery: 8,
  look: 35,            // m looked ahead beyond the stopping distance
});
const hyp = Math.hypot;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

export function createService(net, opts = {}) {
  const ferries = [], events = [];
  let now = opts.now0 || 0, nextId = 1;
  // ---- the lines' timetables: one round trip ~ both legs + two dwells (measured on the planned legs)
  const used = new Set();                                // (one ferry to a berth at the start, across the lines)
  for (const L of net.lines) {
    let cycle = 0;
    const seq = L.seq || (L.seq = L.stops.slice());      // the order it calls in (route.js: a shuttle runs back, a loop starts over)
    for (let k = 0; k < seq.length; k++) {
      const A = seq[k], B = seq[(k + 1) % seq.length];
      const segs = net.planLeg({ x: A.x, z: A.z, heading: Math.atan2(A.ax, A.az) }, A, B, { cruise: L.cruise });
      let t = SERVICE.minDwell + 4;
      if (segs) for (const s of segs) t += s.kind === 'path' ? legTime(s) : Math.abs(s.h1 - s.h0) / 0.14 + 3;
      else t += 120;
      cycle += t;
    }
    L.cycle = cycle; L.headway = cycle / Math.max(1, L.ferries);
    for (let j = 0; j < L.ferries; j++) {
      // spread round the sequence, one ferry to a berth (a shuttle calls at its middle stops both ways)
      let k = Math.floor(j * seq.length / Math.max(1, L.ferries)) % seq.length;
      for (let t = 0; t < seq.length && used.has(seq[k]); t++) k = (k + 1) % seq.length;
      used.add(seq[k]);
      const at = seq[k];
      // alternate ends; facing either way along the bank (the first leg backs out of it whichever way it lies)
      const h = Math.atan2(at.ax, at.az) + (j % 2 ? Math.PI : 0);
      const F = { id: nextId++, line: L, B: newBoat(at.x, at.z, wrap(h)), mode: 'ai', state: 'dwell', at, stop: k, k, target: null,
        segs: null, seg: 0, s: 0, v: 0, dwell: 0, depT: now + 6 + j * 4, plannedDep: 0,
        holdT: 0, blockT: 0, blockedBy: null, ignore: null, ignoreT: 0, hornT: 0, abandonT: 0, towT: 0, claim: null, legs: 0,
        passengers: 12 + ((j * 7) % 20), skipper: true, thrustFx: 0, arrived: 0, skipped: 0, stuckT: 0, replans: 0 };
      F.plannedDep = F.depT;
      syncF(F);
      ferries.push(F);
    }
  }
  function legTime(P) { let t = 0; for (let i = 1; i < P.pts.length; i++) t += (P.cum[i] - P.cum[i - 1]) / Math.max(0.6, (P.prof[i] + P.prof[i - 1]) / 2 * 0.9 + 0.3); return t; }
  function syncF(F) { F.x = F.B.x; F.z = F.B.z; F.heading = F.yaw = F.B.heading; F.u = F.B.u; F.v = Math.abs(F.B.u); }

  // ---- what each ferry takes up on the water: three circles along its hull
  function circles(F, out) {
    const fx = Math.sin(F.B.heading), fz = Math.cos(F.B.heading);
    // (three pooled circles per ferry: no allocation per step)
    const C = F._circ || (F._circ = [-8.3, 0, 8.3].map(k => ({ x: 0, z: 0, r: 4.0, kind: 'ferry', ref: F, k })));
    for (const c of C) { c.x = F.B.x + fx * c.k; c.z = F.B.z + fz * c.k; out.push(c); }
    return out;
  }
  function berthBusy(berth, F) {
    for (const O of ferries) {
      if (O === F) continue;
      const d = hyp(O.B.x - berth.x, O.B.z - berth.z);
      if (d < 20) return O;
      // (still backing out of it or swinging round off it: a terminal several lines call at - Riverside, North Quay)
      if (d < 40 && O.mode === 'ai' && O.state === 'leg' && O.segs && O.segs[O.seg] && O.segs[O.seg].tag !== 'run') return O;
      if (O.claim === berth) return O;
    }
    return null;
  }
  /** distance along the current path segment to the first thing in the way (Infinity: clear) */
  const _q = { x: 0, z: 0, h: 0, i: 0, v: 0 }, _g = { x: 0, z: 0, h: 0, i: 0, v: 0 };
  function firstBlock(F, P, s, obs) {
    // (far enough to stop from cruising speed at the braking vlim assumes below, twice over for one coming the other way)
    const look = Math.min(320, F.v * F.v / (2 * STOP_DEC) * 2.2 + SERVICE.look);
    F.blockedBy = null;
    for (let d = 9; d <= look; d += 3) {
      if (s + d > P.len + 6) break;
      const p = pathAt(P, Math.min(P.len, s + d), _q);
      const sideX = p.x + Math.sin(p.h) * (s + d > P.len ? s + d - P.len : 0), sideZ = p.z + Math.cos(p.h) * (s + d > P.len ? s + d - P.len : 0);
      for (let j = 0; j < obs.length; j++) {           // (squared distances, an indexed loop: this runs ~100x per ferry per step)
        const o = obs[j];
        if (o.ref === F || (F.ignore && o.ref === F.ignore)) continue;
        const ox = o.x - sideX, oz = o.z - sideZ, rr = HULL.wid / 2 + o.r + 1.6;
        if (ox * ox + oz * oz < rr * rr) { F.blockedBy = o; return d; }
      }
      // another AI ferry under way: where it will be by the time this one gets here (the services share the river:
      // two coming round a bend towards each other see it coming, not only where the other is now)
      const tA = d / Math.max(1.5, F.v);
      for (const G of ferries) {
        if (G === F || G.mode !== 'ai' || G.state !== 'leg' || G.v < 0.5 || (F.ignore && G === F.ignore)) continue;
        const gs = G.segs && G.segs[G.seg];
        if (!gs || gs.kind !== 'path') continue;
        _g.i = G._bi || 0;                                   // (from where it is on its path: no scan from the start)
        const q = pathAt(gs, Math.min(gs.len, G.s + G.v * tA), _g);
        const qx = q.x - sideX, qz = q.z - sideZ;
        if (qx * qx + qz * qz < (HULL.wid + 4) * (HULL.wid + 4)) { F.blockedBy = { x: q.x, z: q.z, r: 4, kind: 'ferry', ref: G }; return d; }
      }
    }
    return Infinity;
  }

  // ---- legs
  // backUp: m to go astern first (straight back, if the water behind is clear) - room to swing round something close
  // (net.planLeg throws PENDING while its route search is still running on a time budget - route.js astar: -> false
  //  with F.planPending set, and the caller asks again on the next step; the leg starts when the search is done)
  function startLeg(F, from, to, avoid, backUp = 0) {
    F.planPending = false;
    try { return startLegNow(F, from, to, avoid, backUp); } catch (err) { if (err === PENDING) { F.planPending = true; return false; } throw err; }
  }
  function startLegNow(F, from, to, avoid, backUp) {
    let segs = net.planLeg({ x: F.B.x, z: F.B.z, heading: F.B.heading }, from, to, { cruise: F.line.cruise, avoid });
    if (!segs && backUp > 0) {
      const fx = Math.sin(F.B.heading), fz = Math.cos(F.B.heading), pts = [];
      let okBack = true;
      for (let d = 0; d <= backUp; d += 2) { const x = F.B.x - fx * d, z = F.B.z - fz * d; pts.push([x, z]); if (!net.hullOk(x, z, F.B.heading, 0.3, F.line.reach)) { okBack = false; break; } }
      if (okBack && pts.length > 2) {
        const e = pts[pts.length - 1], rest = net.planLeg({ x: e[0], z: e[1], heading: F.B.heading }, null, to, { cruise: F.line.cruise, avoid });
        if (rest) { segs = [makePath(pts, -1, 1.5, { tag: 'astern', acc: 0.35, dec: 0.3 }), ...rest]; segs.berth = rest.berth; }
      }
    }
    if (!segs) return false;
    // where it is in its line's calling order (F.k: the call it is at, or heading for)
    const seq = F.line.seq || F.line.stops;
    if (seq[F.k] !== to) { const nk = (F.k + 1) % seq.length; F.k = seq[nk] === to ? nk : Math.max(0, seq.indexOf(to)); }
    F.segs = segs; F.seg = 0; F.s = 0; F.target = to; F.state = 'leg'; F.holdT = 0; F.blockT = 0; F.legs++;
    F.at = null; F.claim = null;
    return true;
  }
  function nextStopAfter(F, berth) {
    const st = F.line.seq || F.line.stops, k = st[F.k] === berth ? F.k : st.indexOf(berth);
    return st[(k + 1) % st.length];
  }
  function arrive(F) {
    const to = F.target;
    F.state = 'dwell'; F.at = to; F.stop = F.line.stops.indexOf(to); F.target = null; F.segs = null; F.claim = null;
    F.B.u = 0; F.B.r = 0; F.v = 0; F.arrived++;
    // the timetable: half a round trip after the last planned departure, never under the dwell; late by more than a
    // headway: it starts afresh from now (the timetable recovers)
    const half = F.line.cycle / (F.line.seq || F.line.stops).length;
    let dep = F.plannedDep + half;
    if (dep < now + SERVICE.minDwell) dep = now + SERVICE.minDwell;
    if (dep > now + SERVICE.minDwell + F.line.headway) dep = now + SERVICE.minDwell + 4;
    F.depT = F.plannedDep = dep;
    // people off and on
    F.passengers = Math.max(0, Math.min(60, Math.round(F.passengers * 0.4 + 6 + ((F.id * 13 + F.arrived * 7) % 22))));
    events.push({ kind: 'arrive', F, berth: to });
  }

  // ---- one AI skipper's step
  function stepAI(F, dt, obs) {
    const B = F.B;
    F.hornT -= dt; F.ignoreT -= dt; if (F.ignoreT <= 0) F.ignore = null;
    if (F.state === 'dwell') {
      B.u = 0; B.r = 0; B.accel = 0; F.v = 0; F.thrustFx *= Math.exp(-dt * 2);
      if (now >= F.depT) {
        const to = nextStopAfter(F, F.at);
        // (anything in the way out astern stops it on the astern path itself: firstBlock)
        if (startLeg(F, F.at, to)) { events.push({ kind: 'depart', F, berth: to }); F.plannedDep = Math.max(F.plannedDep, now - 1); }
        else F.depT = F.planPending ? now : now + 3;      // (its route still being searched: again next step)
      }
      hullMotion(B, dt, 0);
      return;
    }
    if (F.state !== 'leg' || !F.segs) return;
    const sg = F.segs[F.seg];
    if (!sg) { arrive(F); return; }
    if (sg.kind === 'pivot') {
      // swing round on the jets: the turn rate eases up and down
      const err = wrap(sg.h1 - B.heading), want = Math.sign(err) * Math.min(0.16, Math.abs(err) * 0.6 + 0.01);
      const r0 = B.r;
      B.r += Math.max(-0.06 * dt, Math.min(0.06 * dt, want - B.r));
      B.heading = wrap(B.heading + B.r * dt);
      B.u = 0; F.v = 0; B.accel = 0; F.thrustFx = Math.min(1, Math.abs(B.r) * 6);
      if (Math.abs(wrap(sg.h1 - B.heading)) < 0.012 || (Math.sign(wrap(sg.h1 - B.heading)) !== Math.sign(err) && r0 !== 0)) { B.heading = wrap(sg.h1); B.r = 0; F.seg++; F.s = 0; }
      hullMotion(B, dt, 0);
      return;
    }
    // a path: the braking profile, then whatever is ahead, then a busy berth at the end
    const p0 = pathAt(sg, F.s, _q);
    let vlim = p0.v + (sg.stopAtEnd && sg.len - F.s < 0.6 ? 0 : 0.12);
    const dBlock = firstBlock(F, sg, F.s, obs);
    if (dBlock < Infinity) {
      // stop with the bow (12.5 m ahead) short of it; a ferry coming the other way closes as fast again: half the room
      const o = F.blockedBy, oF = o && o.kind === 'ferry' ? o.ref : null;
      const onc = oF && oF.v > 0.3 && Math.cos(oF.B.heading - B.heading) < -0.3;
      vlim = Math.min(vlim, Math.sqrt(2 * STOP_DEC * Math.max(0, (dBlock - 17) / (onc ? 2.2 : 1))));
    }
    let holding = false;
    if (sg.tag === 'run' && F.target) {
      const toEnd = sg.len - F.s;
      // its claim is void if something has since parked in the berth (you, in a stolen ferry): hold off and skip instead
      if (toEnd < 110 && F.claim === F.target) { const occ = berthBusy(F.target, F); if (occ && hyp(occ.B.x - F.target.x, occ.B.z - F.target.z) < 20) F.claim = null; }
      if (toEnd < 110 && !F.claim) {
        const busy = berthBusy(F.target, F);
        if (!busy) F.claim = F.target;
        else {
          const room = toEnd - SERVICE.holdOff;
          vlim = Math.min(vlim, Math.sqrt(2 * 0.3 * Math.max(0, room)));
          holding = true;
          if (F.v < 0.15 && room < 4) {
            if (F.holdT === 0) events.push({ kind: 'hold', F, berth: F.target });
            F.holdT += dt;
            if (F.hornT <= 0 && busy.mode !== 'ai') { F.hornT = SERVICE.hornEvery * 1.5; events.push({ kind: 'horn', F }); }
            if (F.holdT > SERVICE.holdMax) {
              const skip = F.target;
              const to = nextStopAfter(F, skip);
              const ok = startLeg(F, null, to);
              if (F.planPending) return;                     // (its route still being searched: again next step)
              F.skipped++;
              events.push({ kind: 'skip', F, berth: skip });
              if (!ok) F.holdT = SERVICE.holdMax - 5;
              return;
            }
          }
        }
      }
    }
    if (!holding) F.holdT = 0;
    // blocked mid-river: honk, then go round
    if (dBlock < Infinity && F.v < 0.2 && !holding) {
      F.blockT += dt;
      const o = F.blockedBy;
      if (F.hornT <= 0 && o && o.kind !== 'ferry') { F.hornT = SERVICE.hornEvery; events.push({ kind: 'horn', F }); }
      if (o && o.kind === 'ferry' && o.ref && o.ref.mode === 'ai' && o.ref.blockedBy?.ref === F && F.blockT > 4 && F.id < o.ref.id) {
        // two ferries bow to bow (the services share the river now): the lower id goes round the other, the other
        // waits; only if there's no way round does it squeeze past
        if (sg.tag === 'run' && F.target && !F._roundT) {
          F._roundT = 1;
          const av = obs.filter(q => q.ref === o.ref).map(q => ({ x: q.x, z: q.z, r: q.r + HULL.wid / 2 + 3 }));
          if (startLeg(F, null, F.target, av, 24)) { F.replans++; events.push({ kind: 'replan', F }); return; }
        }
        F.ignore = o.ref; F.ignoreT = 10;
      }
      if (F.blockT > SERVICE.blockReplan && sg.tag === 'run') {
        F.blockT = 0; F.replans++;
        const av = obs.filter(q => q.ref !== F && hyp(q.x - B.x, q.z - B.z) < 120).map(q => ({ x: q.x, z: q.z, r: q.r + HULL.len / 2 + 1 }));
        if (startLeg(F, null, F.target, av, 24)) events.push({ kind: 'replan', F });
        return;
      }
    } else if (dBlock === Infinity) { F.blockT = 0; F._roundT = 0; }
    // speed: gentle acceleration, firmer braking (astern thrust), a hard stop when something cuts in close
    const dv = vlim - F.v, accMax = sg.acc || 0.45, decMax = dBlock < 25 ? 2.2 : 1.2;
    const a = Math.max(-decMax, Math.min(accMax, dv / Math.max(dt, 1e-3)));
    F.v = Math.max(0, F.v + a * dt);
    F.s = Math.min(sg.len, F.s + F.v * dt);
    const p = pathAt(sg, F.s, _q);
    F._bi = p.i;
    const h0 = B.heading;
    B.x = p.x; B.z = p.z; B.heading = wrap(p.h);
    B.r = dt > 0 ? wrap(B.heading - h0) / dt : 0;
    B.u = F.v * sg.gear; B.accel = a * sg.gear;
    F.thrustFx = a < -0.15 ? -Math.min(1, -a / 0.6) : Math.min(1, F.v / 6 + Math.max(0, a) * 1.5);   // (astern thrust: churn at the bows)
    hullMotion(B, dt, a * sg.gear);
    if (F.s >= sg.len - 0.05 && (F.v < 0.08 || !sg.stopAtEnd)) {
      F.seg++; F.s = 0;
      if (F.seg >= F.segs.length) arrive(F);
    }
    // a progress check: stuck too long (hemmed in) -> plan again from here
    F.stuckT = F.v < 0.05 ? F.stuckT + dt : 0;
  }

  // ---- abandoned: drifting, then a relief skipper, else a tow
  const _boxes = [];
  function stepDrift(F, dt, ext) {
    _boxes.length = 0;
    for (const b of ext.boxes || []) _boxes.push(b);
    for (const O of ferries) if (O !== F) _boxes.push({ x: O.B.x, z: O.B.z, heading: O.B.heading, len: HULL.len, wid: HULL.wid, kind: 'ferry', ref: O.B });
    stepBoat(F.B, dt, { throttle: 0, steer: 0 }, { open: net.open, boxes: _boxes });
    F.thrustFx *= Math.exp(-dt);
    F.abandonT += dt;
    if (F.abandonT < SERVICE.abandonWait || !(ext.playerAway ? ext.playerAway(F) : true)) return;
    // a relief skipper takes it to the nearest free berth of its line
    const stops = F.line.stops.slice().sort((a, b) => hyp(a.x - F.B.x, a.z - F.B.z) - hyp(b.x - F.B.x, b.z - F.B.z));
    for (const to of stops) {
      if (berthBusy(to, F)) continue;
      if (Math.abs(F.B.u) > 0.6) break;                       // (still carrying way: wait)
      if (startLeg(F, null, to)) { F.mode = 'ai'; F.skipper = true; F.towT = 0; events.push({ kind: 'relief', F, berth: to }); return; }
    }
    F.towT += dt;
    if (F.towT > SERVICE.towAfter && (ext.unseen ? ext.unseen(F) : true)) tow(F);
  }
  /** towed away out of sight: back at a free berth of its line, on the timetable */
  function tow(F) {
    const to = F.line.stops.find(b => !berthBusy(b, F));
    if (!to) return false;
    F.B.x = to.x; F.B.z = to.z; F.B.heading = Math.atan2(to.ax, to.az); F.B.u = F.B.vs = F.B.r = 0;
    F.k = Math.max(0, (F.line.seq || F.line.stops).indexOf(to));
    F.mode = 'ai'; F.state = 'dwell'; F.at = to; F.target = null; F.segs = null; F.claim = null; F.skipper = true;
    F.depT = F.plannedDep = now + SERVICE.minDwell + 10; F.towT = 0; F.abandonT = 0;
    events.push({ kind: 'towed', F, berth: to });
    return true;
  }

  // ---- burnt out: it carries its way to a stop and lies there (the others go round it, or skip a berth it lies at: berthBusy, firstBlock)
  function stepBurnt(F, dt, ext) {
    _boxes.length = 0;
    for (const b of ext.boxes || []) _boxes.push(b);
    for (const O of ferries) if (O !== F) _boxes.push({ x: O.B.x, z: O.B.z, heading: O.B.heading, len: HULL.len, wid: HULL.wid, kind: 'ferry', ref: O.B });
    stepBoat(F.B, dt, { throttle: 0, steer: 0 }, { open: net.open, boxes: _boxes });
    const k = Math.exp(-dt * 0.45); F.B.u *= k; F.B.r *= k;   // (no jets, no steerage, and the hull is full of water)
    F.thrustFx = 0;
  }
  function burn(F) { F.mode = 'burnt'; F.state = 'burnt'; F.segs = null; F.seg = 0; F.s = 0; F.claim = null; F.target = null; F.at = null; F.skipper = false; F.passengers = 0; F.thrustFx = 0; F.holdT = 0; F.blockT = 0; F.stuckT = 0; F.ignore = null; }
  /** towed away out of sight and repaired: back at a free berth of its line on the timetable, as any tow -> false: no berth free yet */
  function relieve(F) {
    if (!tow(F)) return false;
    F.v = 0; F.B.pitch = F.B.roll = F.B.heave = F.B.accel = 0; F.passengers = 6 + (F.id * 7 + F.arrived) % 14; F.blockedBy = null;
    return true;
  }

  // ---- the whole service, one step
  const _obs = [];
  function step(dt, ext = {}) {
    now += dt;
    events.length = 0;
    _obs.length = 0;
    for (const F of ferries) circles(F, _obs);
    for (const o of ext.obstacles || []) _obs.push(o);
    for (const F of ferries) {
      if (F.mode === 'ai') {
        stepAI(F, dt, _obs);
        // still stuck after a long while (boxed in by boats): plan again
        if (F.state === 'leg' && F.stuckT > 60) { F.stuckT = 0; if (F.target && startLeg(F, null, F.target)) events.push({ kind: 'replan', F }); }
      } else if (F.mode === 'drift') stepDrift(F, dt, ext);
      else if (F.mode === 'burnt') stepBurnt(F, dt, ext);
      syncF(F);
    }
    return events;
  }
  function take(F) {
    F.mode = 'player'; F.state = 'player'; F.segs = null; F.claim = null; F.skipper = false; F.at = null; F.target = null; F.abandonT = 0;
    F.B.u = F.v * (F.B.u < 0 ? -1 : 1);
  }
  function abandon(F) { if (F.mode !== 'ai') { F.mode = 'drift'; F.state = 'drift'; F.abandonT = 0; F.towT = 0; } }
  /** the board at a terminal: the next departures from it (game seconds from now), and boats due */
  function board(name) {
    const out = [];
    for (const F of ferries) {
      if (F.mode !== 'ai') continue;
      if (F.state === 'dwell' && F.at?.name === name) out.push({ F, in: Math.max(0, F.depT - now), to: nextStopAfter(F, F.at).name, here: true });
      else if (F.state === 'leg' && F.target?.name === name) {
        const sg = F.segs?.[F.segs.length - 1], left = sg && sg.kind === 'path' ? (sg.len - (F.seg === F.segs.length - 1 ? F.s : 0)) : 300;
        const eta = left / Math.max(2, F.line.cruise * 0.7) + (F.seg < F.segs.length - 1 ? 25 : 0);
        out.push({ F, in: eta + SERVICE.minDwell, to: nextStopAfter(F, F.target).name, here: false, eta });
      }
    }
    return out.sort((a, b) => a.in - b.in);
  }
  return { ferries, events, step, take, abandon, tow, burn, relieve, board, berthBusy, get now() { return now; }, set now(v) { now = v; }, startLeg, nextStopAfter };
}
export { makePath };
