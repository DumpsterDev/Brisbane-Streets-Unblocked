// Taxis for hire (cheap and rare, for fun): now and then someone on the footpath ahead of a vacant cab (its roof sign
// lit, src/vehicle-light-state.js 'sign') sticks an arm up; the cab pulls up beside them, they step over and get in, the
// sign goes off (c.hired: src/osm/traffic.js lights it only while it's for hire) and it drives off with them. Elsewhere
// a hired cab pulls up at the kerb and lets someone out: they step onto the footpath and walk on, and the sign is back on.
// Only near the player (where it can be seen), one job at a time, a hail every 25-50 s at most.
//
//   const taxis = createTaxis({ traffic: () => traffic, peds, player, W, rnd });  taxis.update(dt) after traffic.update
//
// The cab is held with c.dwell (traffic.js brakes for it, as for a bus at a stop) after its speed is eased down to the
// spot here; the passenger is taken off the crowd's own walking (p.ctrl = 'taxi') for the few metres to the door and
// back to it after (getting out: p.ctrl cleared on the footpath, back on the graph).
//
// Online (protocol 11, the online contract's vehicle:taxi_hail): the cabs are the room's traffic, so the room runs the
// cab's half - ctx.room() is src/multiplayer/online.js taxiRoom: the room's cabs as drawn here, and ask / done / cancel to
// server/hail.mjs, which pulls the cab up at the spot and holds it, and says so to everyone near (onHail: coming, held,
// done, off). This screen keeps the walker's half - the arm up, over to the door, in; or out onto the footpath - and its
// walker is one of the shared walkers (src/multiplayer/walkers.js), detached to this screen first (onSharedTouched: PEOPLE
// DETACH) and so relayed as kind ped in the look everyone knows - every screen sees that one person get in or out. Its
// player hails too: J on foot with a vacant cab coming (playerHail), and E at the cab when it has pulled up is a ride as
// its fare (the room seats them in the back; E again and it pulls over).
import { sight } from './sight.js';   // (who is out of sight: the one to step out of a cab)
import { HAIL_OP, HAIL_KIND } from './sim/net.js';

export const TAXI = {
  every: [25, 50],     // s between jobs
  near: [18, 85],      // m from the player: a cab in this band
  ahead: [16, 42],     // m ahead of the cab: the person who hails it
  side: [2.2, 7.5],    // m to the left of its lane (the kerb side: Queensland drives on the left)
  decel: 2.6,          // m/s2 pulling up
  walk: 1.35,          // m/s to the door / onto the footpath
  board: 0.7,          // s getting in
  dropDwell: 3.2,      // s stopped to let someone out
  give: 22,            // s a job may take before it's abandoned
  answer: 3,           // s online: the room's answer to a hail (coming), or it's given up
  mine: [8, 70],       // m online: a cab this far behind you, coming your way, for your own hail (J)
};

// an arm up for a cab: the right arm swung up and out over the walk / idle the crowd posed this frame (bones only, after
// src/osm/peds.js; the box-man rig has no bones and just waves). k: 0..1 how far up.
const _v = { a: null, b: null, c: null }, _q = { a: null, b: null };
function armUp(h, k, THREE) {
  const root = h?.glb?.root; if (!root || !THREE || k <= 0) return false;
  const B = h._hailBones ??= (() => { const g = n => { const o = root.getObjectByName(n); return o && o.isBone ? o : null; }; const r = { ua: g('upperarmR'), fa: g('forearmR'), hd: g('handR') }; return r.ua && r.fa && r.hd ? r : false; })();
  if (!B) return false;
  _v.a ??= new THREE.Vector3(); _v.b ??= new THREE.Vector3(); _v.c ??= new THREE.Vector3(); _q.a ??= new THREE.Quaternion(); _q.b ??= new THREE.Quaternion();
  h.root.updateMatrixWorld(true);
  const ry = h.root.rotation.y, fx = Math.sin(ry), fz = Math.cos(ry), rx = -Math.cos(ry), rz = Math.sin(ry);
  const swing = (bone, child, dx, dy, dz) => {
    bone.getWorldPosition(_v.a); child.getWorldPosition(_v.b);
    _v.b.sub(_v.a).normalize(); _v.c.set(dx, dy, dz).normalize();
    _q.a.setFromUnitVectors(_v.b, _v.c.lerp(_v.b, 1 - k).normalize());
    bone.getWorldQuaternion(_q.b).premultiply(_q.a);
    bone.parent.getWorldQuaternion(_q.a).invert();
    bone.quaternion.copy(_q.a.multiply(_q.b)); bone.updateMatrixWorld(true);
  };
  swing(B.ua, B.fa, rx * 0.45 + fx * 0.35, 0.82, rz * 0.45 + fz * 0.35);     // up, out to the side and a little forward
  swing(B.fa, B.hd, rx * 0.2 + fx * 0.25, 0.95, rz * 0.2 + fz * 0.25);       // forearm near straight up
  return true;
}

const FARES = [];
export function createTaxis(ctx) {
  const rnd = ctx.rnd || Math.random;
  const T = () => (typeof ctx.traffic === 'function' ? ctx.traffic() : ctx.traffic);
  const { player, W } = ctx;
  const peds = () => (typeof ctx.peds === 'function' ? ctx.peds() : ctx.peds);
  const stats = { hails: 0, pickups: 0, drops: 0, abandoned: 0 };
  let wait = TAXI.every[0] * 0.5 + rnd() * 10, job = null, clock = 0;
  const left = c => ({ x: c.dz, z: -c.dx });                // the kerb side of a car heading (dx, dz)
  const busyPed = p => !p || p.down > 0 || p.ctrl || p.talk || p.wade || p.mode === 'sit' || (p.upT > 0) || p.h?.rag || (p.scared > 0) || p.npcIdentity?.persistent || !p.h;
  const vacant = c => c && c.type === 'taxi' && !c.hired && !c.police && !(c.dwell > 0) && c.v > 3;
  const inTraffic = c => !!T()?.cars?.includes(c) && player.driving !== c;
  const distP = o => Math.hypot(o.x - player.x, o.z - player.z);

  /** a vacant cab near the player with someone on its kerb side ahead to hail it -> { c, p, s (m ahead), lat } */
  function findHail() {
    const cars = T()?.cars || [], list = peds()?.list || [];
    for (const c of cars) {
      if (!vacant(c)) continue;
      const dc = distP(c);
      if (dc < TAXI.near[0] || dc > TAXI.near[1]) continue;
      const L = left(c);
      let best = null, bs = Infinity;
      for (const p of list) {
        if (busyPed(p) || !p.h.root?.visible) continue;
        const rx = p.x - c.x, rz = p.z - c.z, s = rx * c.dx + rz * c.dz, lat = rx * L.x + rz * L.z;
        if (s < TAXI.ahead[0] || s > TAXI.ahead[1] || lat < TAXI.side[0] || lat > TAXI.side[1]) continue;
        if (W?.isRoad?.(p.x, p.z) || W?.isWater?.(p.x, p.z)) continue;          // (on the footpath)
        if (s < bs) { bs = s; best = { c, p, s, lat }; }
      }
      if (best) return best;
    }
    return null;
  }
  /** a hired cab near the player with a footpath on its kerb side -> { c, x, z (where they step out to) } */
  function findDrop() {
    for (const c of T()?.cars || []) {
      if (!c || c.type !== 'taxi' || !c.hired || c.police || c.dwell > 0 || !(c.v > 2.5)) continue;
      const dc = distP(c);
      if (dc < TAXI.near[0] || dc > TAXI.near[1] * 0.8) continue;
      const L = left(c), off = (c.wid || 1.85) / 2 + 2.2;
      const x = c.x + L.x * off + c.dx * 6, z = c.z + L.z * off + c.dz * 6;
      if (!W?.walkable?.(x, z) || W.isRoad?.(x, z) || W.isWater?.(x, z)) continue;
      return { c, x, z };
    }
    return null;
  }
  /** someone out of sight to step out of the cab (they're moved there: nobody sees them vanish) */
  function spareFor(x, z) {
    const P = peds(); if (!P) return null;
    let best = null, bd = 0;
    for (const p of P.list) {
      if (busyPed(p) || (sight.ready ? sight.seen(p.x, null, p.z, { r: 1, far: 120 }) : p.h.root?.visible)) continue;   // (src/sight.js: the camera's view)
      const d = Math.hypot(p.x - x, p.z - z);
      if (d > bd) { bd = d; best = p; }
    }
    return best;
  }
  function stepPed(p, tx, tz, dt) {
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz), st = Math.min(d, TAXI.walk * dt);
    if (d > 1e-3) { p.x += dx / d * st; p.z += dz / d * st; p.heading = Math.atan2(dx, dz); }
    const y = W?.groundY ? W.groundY(p.x, p.z) : 0;
    p.h.setPos?.(p.x, y, p.z, p.heading);
    p.h.update?.(dt, d > 0.05 ? TAXI.walk : 0, 'walk');
    return d - st;
  }
  function freeCab(c) { if (c && c.dwell > 0 && job?.held) c.dwell = 0.01; }
  function abandon(why) {
    if (!job) return;
    const { c } = job, p = job.p?.h ? job.p : null;
    if (job.online && !job.off) R()?.cancel?.(job.kind === 'drop' ? HAIL_KIND.drop : HAIL_KIND.pickup, job.id);   // (online: the room lets its cab go)
    if (p && p.ctrl === 'taxi') { p.ctrl = null; p.h.root.visible = true; peds()?._snapToGraph?.(p); }
    else if (p && job.phase === 'hail') peds()?.release?.(p);
    freeCab(c);
    stats.abandoned++; (stats.why ||= {})[why] = (stats.why[why] || 0) + 1; job = null; wait = TAXI.every[0];
    void why;
  }
  // ------------------------------------------------------------------ the jobs
  function startHail(h) {
    const { c, p } = h;
    if (!peds()?.hold?.(p, { face: c })) return false;
    p.h.gesture?.('wave');
    job = { kind: 'pickup', phase: 'hail', c, p, t: 0, waveT: 1.4, held: false, door: { x: 0, z: 0 } };
    stats.hails++;
    return true;
  }
  function startDrop(d) {
    const p = spareFor(d.x, d.z); if (!p) return false;
    job = { kind: 'drop', phase: 'pull', c: d.c, p, t: 0, held: false, to: { x: d.x, z: d.z } };
    return true;
  }
  /** ease the cab's speed down to a stop at s metres ahead along its heading; true when it's stopped there */
  function pullUp(c, s) {
    const room = Math.max(0, s);
    const vmax = Math.sqrt(2 * TAXI.decel * room);
    if (c.v > vmax) c.v = vmax;
    // there (or stopped by the traffic just short of it: pulls in there); stopped further back at a light, it waits
    if (room < 1.2 || (c.v < 0.4 && room < 4)) { c.dwell = 30; job.held = true; return true; }
    return false;
  }
  // ------------------------------------------------------------------ online: the room's cabs (ctx.room(): online.js taxiRoom)
  const R = () => (typeof ctx.room === 'function' ? ctx.room() : null);
  let mine = null;   // my player's own hail: { id, phase: 'ask' | 'coming' | 'held', t }
  const say = (t, s = 3) => ctx.toast?.(t, s);
  function roomCabs() { return R()?.cabs?.() || []; }
  function findHailOn() {
    for (const c of roomCabs()) {
      if (c.hired || !(c.v > 3)) continue;
      const dc = distP(c); if (dc < TAXI.near[0] || dc > TAXI.near[1]) continue;
      const L = left(c); let best = null, bs = Infinity;
      for (const p of peds()?.list || []) {
        if (busyPed(p) || !p.h.root?.visible) continue;
        const rx = p.x - c.x, rz = p.z - c.z, s = rx * c.dx + rz * c.dz, lat = rx * L.x + rz * L.z;
        if (s < TAXI.ahead[0] || s > TAXI.ahead[1] || lat < TAXI.side[0] || lat > TAXI.side[1]) continue;
        if (W?.isRoad?.(p.x, p.z) || W?.isWater?.(p.x, p.z)) continue;
        if (s < bs) { bs = s; best = { c, p, s, lat }; }
      }
      if (best) return best;
    }
    return null;
  }
  function findDropOn() {
    for (const c of roomCabs()) {
      if (!c.hired || !(c.v > 2.5)) continue;
      const dc = distP(c); if (dc < TAXI.near[0] || dc > TAXI.near[1] * 0.8) continue;
      const L = left(c), off = (c.wid || 1.85) / 2 + 2.2, x = c.x + L.x * off + c.dx * 14, z = c.z + L.z * off + c.dz * 14;
      if (!W?.walkable?.(x, z) || W.isRoad?.(x, z) || W.isWater?.(x, z)) continue;
      return { c, x, z };
    }
    return null;
  }
  /** online: a shared walker is this screen's to run before it is held or moved (PEOPLE DETACH: walkers.js) -> p, still about */
  function own(p) { if (p?.shared) { p.hailing = true; try { peds()?.onSharedTouched?.(p); } catch { /* */ } finally { p.hailing = false; } } return p && !p.shared && p.h ? p : null; }   // (hailing: the DETACH says why - a cab near you, from further off than a punch: src/sim/peoplenet.js reachTaxi)
  function startHailOn(h) {
    const { c } = h, p = own(h.p);
    if (!p || !peds()?.hold?.(p, { face: c })) return false;
    if (!R().ask(HAIL_KIND.pickup, c.id, 1, p.x, p.z)) { peds()?.release?.(p); return false; }
    p.h.gesture?.('wave');
    job = { kind: 'pickup', phase: 'ask', online: true, id: c.id, c, p, t: 0, waveT: 1.4, held: false, door: { x: 0, z: 0 } };
    stats.hails++;
    return true;
  }
  function startDropOn(d) {
    const p = spareFor(d.x, d.z); if (!p) return false;
    if (!R().ask(HAIL_KIND.drop, d.c.id, 1, d.x, d.z)) return false;
    job = { kind: 'drop', phase: 'ask', online: true, id: d.c.id, c: d.c, p, t: 0, held: false, to: { x: d.x, z: d.z } };
    return true;
  }
  /** the room's word on a job (online.js onHailDown): mine (my walker's, or my player's own), or someone else's */
  function onHail(d) {
    if (!d.mine) return;
    if (d.key === 0) {   // my player's own
      if (!mine || mine.id !== d.cab) return;
      if (d.op === HAIL_OP.coming) { mine.phase = 'coming'; say("Taxi! It's pulling over for you.", 2.5); }
      else if (d.op === HAIL_OP.held) { mine.phase = 'held'; say('Your cab is here: E to get in.', 4); }
      else if (d.op === HAIL_OP.done) { mine = null; stats.rides = (stats.rides || 0) + 1; }
      else if (d.op === HAIL_OP.off) { if (mine.phase !== 'held') say("The cab didn't stop.", 2.5); mine = null; }
      return;
    }
    if (!job || !job.online || job.id !== d.cab || (job.kind === 'drop') !== (d.kind === HAIL_KIND.drop)) return;
    if (d.op === HAIL_OP.off) { job.off = true; abandon('the room let it go'); return; }
    if (d.op === HAIL_OP.coming && job.phase === 'ask') { job.phase = job.kind === 'pickup' ? 'hail' : 'pull'; return; }
    if (d.op === HAIL_OP.held) {
      job.held = true;
      if (job.kind === 'pickup' && (job.phase === 'hail' || job.phase === 'ask')) { job.phase = 'walk'; peds()?.release?.(job.p); job.p.ctrl = 'taxi'; job.p.v = 0; }
      else if (job.kind === 'drop' && (job.phase === 'pull' || job.phase === 'ask')) dropOut();
    }
  }
  /** the cab pulled up to let someone out: out they get on the kerb side (now visible: they were nowhere you could see) */
  function dropOut() {
    const c = R()?.cab(job.id) || job.c, L = left(c), off = (c.wid || 1.85) / 2 + 0.35;
    let p = job.p;
    if (busyPed(p) || p.h.root?.visible) { p = spareFor(job.to.x, job.to.z); if (!p) { abandon('nobody to drop'); return; } job.p = p; }
    if (!own(p)) { abandon('nobody to drop'); return; }
    p.ctrl = 'taxi'; p.mode = 'roam'; p.nav = null; p.v = 0;
    p.x = c.x + L.x * off - c.dx * 0.5; p.z = c.z + L.z * off - c.dz * 0.5; p.heading = Math.atan2(L.x, L.z);
    p.h.root.visible = true;
    job.phase = 'out'; job.netPhase = 'out';
    job.to.x = c.x + L.x * ((c.wid || 1.85) / 2 + 2.4); job.to.z = c.z + L.z * ((c.wid || 1.85) / 2 + 2.4);
    R()?.done?.(HAIL_KIND.drop, job.id);   // (the fare's out: the room puts the sign back on)
    stats.drops++;
  }
  function updateOnline(dt, Rm) {
    if (mine && clock - mine.t > TAXI.give + 4) mine = null;   // (never answered: the room's word lost)
    if (!job) {
      if ((wait -= dt) > 0) return;
      wait = TAXI.every[0] + rnd() * (TAXI.every[1] - TAXI.every[0]);
      const h = rnd() < 0.6 ? findHailOn() : null;
      if (h) { startHailOn(h); return; }
      const d = findDropOn();
      if (d) startDropOn(d);
      return;
    }
    job.t += dt;
    const { p } = job, c = Rm.cab(job.id);
    if (!c) { abandon('cab gone'); return; }
    if (!p?.h) { job.p = null; abandon('the walker went'); return; }   // (their body given back to the crowd's pool meanwhile)
    job.c = c;
    if (job.t > TAXI.give || ((job.phase === 'ask') && job.t > TAXI.answer)) { abandon('too long'); return; }
    const L = left(c);
    if (job.kind === 'pickup') {
      if (job.phase === 'ask' || job.phase === 'hail') {
        job.netPhase = 'hail';
        if (busyPed(p) && p.ctrl !== 'taxi') { abandon('hailer busy'); return; }
        job.armK = Math.min(1, (job.armK || 0) + dt * 3);
        if (!armUp(p.h, job.armK, ctx.THREE) && (job.waveT -= dt) <= 0) { job.waveT = 1.6; p.h.gesture?.('wave'); }
      } else if (job.phase === 'walk') {
        job.netPhase = 'walk';
        const off = (c.wid || 1.85) / 2 + 0.35;
        job.door.x = c.x + L.x * off - c.dx * 0.5; job.door.z = c.z + L.z * off - c.dz * 0.5;
        if (stepPed(p, job.door.x, job.door.z, dt) < 0.15) { job.phase = 'in'; job.inT = TAXI.board; }
      } else if (job.phase === 'in') {
        job.netPhase = 'in';
        p.h.update?.(dt, 0, 'walk');
        if ((job.inT -= dt) <= 0) {
          Rm.done(HAIL_KIND.pickup, job.id);                    // (in: the room puts the cab's sign out and it drives off)
          p.h.root.visible = false; stats.pickups++;
          p.ctrl = null; p.x += 5000; p.z += 5000;              // (gone with the cab: out of sight they're somebody new)
          job = null;
        }
      }
      return;
    }
    if (job.phase === 'out') {
      if (stepPed(p, job.to.x, job.to.z, dt) < 0.1) { p.ctrl = null; p.rejoin = true; peds()?._snapToGraph?.(p); job = null; }
    }
  }
  /** J on foot, online: a vacant cab of the room's coming your way pulls up for you -> what happened ('asked' | 'none' | 'busy' | 'solo') */
  /** the nearest vacant cab of the room's coming your way, you ahead of it on its kerb side -> the cab or null */
  function cabFor() {
    let best = null, bs = Infinity;
    for (const c of roomCabs()) {
      if (c.hired || !(c.v > 2)) continue;
      const L = left(c), rx = player.x - c.x, rz = player.z - c.z, s = rx * c.dx + rz * c.dz, lat = rx * L.x + rz * L.z;
      if (s < TAXI.mine[0] || s > TAXI.mine[1] || lat < 0.4 || lat > 9) continue;
      if (s < bs) { bs = s; best = c; }
    }
    return best;
  }
  /** (the phone's TAXI button: shown only while there's one to hail - looked for 4 times a second) */
  let canT = -1, canV = false;
  function canHail() { if (!R() || mine) return false; if (clock - canT > 0.25 || clock < canT) { canT = clock; canV = !!cabFor(); } return canV; }
  function playerHail() {
    const Rm = R(); if (!Rm) return 'solo';
    if (mine) return 'busy';
    const best = cabFor();
    if (!best || !Rm.ask(HAIL_KIND.pickup, best.id, 0, player.x, player.z)) return 'none';
    mine = { id: best.id, phase: 'ask', t: clock };
    return 'asked';
  }
  /** debug (online): a walker put on the kerb ahead of the nearest vacant cab coming your way, and their hail started -> { ok, why } */
  function debugHailWalker() {
    const Rm = R(); if (!Rm) return { ok: false, why: 'not online' };
    if (job) return { ok: false, why: 'a job under way: ' + job.kind + ' ' + job.phase };
    const all = roomCabs(); let n = 0;
    const free = (peds()?.list || []).filter(q => !busyPed(q));
    if (!free.length) return { ok: false, why: `no free walker (${(peds()?.list || []).length} about)` };
    for (const c of all) {
      if (c.hired || !(c.v > 3) || distP(c) > 90) continue;
      n++;
      const L = left(c);
      for (const s of [30, 24, 36, 20, 42]) for (const lat of [3.2, 4.2, 2.6, 5.5]) {
        const x = c.x + c.dx * s + L.x * lat, z = c.z + c.dz * s + L.z * lat;
        if (!W?.walkable?.(x, z) || W.isRoad?.(x, z) || W.isWater?.(x, z)) continue;
        const p = own(free.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0]);
        if (!p) return { ok: false, why: 'the walker could not be detached to this screen' };
        p.x = x; p.z = z; p.h.setPos?.(x, W?.groundY ? W.groundY(x, z) : 0, z, p.heading || 0); p.h.root.visible = true;
        return startHailOn({ c, p, s, lat }) ? { ok: true, why: '' } : { ok: false, why: 'the walker would not stop (peds.hold) or the hail was not sent' };
      }
    }
    return { ok: false, why: `no vacant cab moving within 90 m with a footpath ahead (${n} of ${all.length} cabs)` };
  }
  function update(dt) {
    clock += dt;
    const Rm = R(); if (Rm) { updateOnline(dt, Rm); return; }
    if (!job) {
      if ((wait -= dt) > 0) return;
      wait = TAXI.every[0] + rnd() * (TAXI.every[1] - TAXI.every[0]);
      const h = rnd() < 0.6 ? findHail() : null;
      if (h) { startHail(h); return; }
      const d = findDrop();
      if (d) startDrop(d);
      return;
    }
    job.t += dt;
    const { c, p } = job;
    if (!inTraffic(c) || job.t > TAXI.give) { abandon(!inTraffic(c) ? 'cab gone' : 'too long'); return; }
    const L = left(c);
    if (job.kind === 'pickup') {
      if (job.phase === 'hail') {
        if (busyPed(p) && p.ctrl !== 'taxi') { abandon('hailer busy'); return; }
        // the arm goes up and stays up till it pulls in (no rig with bones: a wave now and then instead)
        job.armK = Math.min(1, (job.armK || 0) + dt * 3);
        if (!armUp(p.h, job.armK, ctx.THREE) && (job.waveT -= dt) <= 0) { job.waveT = 1.6; p.h.gesture?.('wave'); }
        const s = (p.x - c.x) * c.dx + (p.z - c.z) * c.dz;
        if (s < -2) { abandon('drove past'); return; }
        if (pullUp(c, s - 0.6)) {                               // stopped beside them: over to the back door
          job.phase = 'walk'; peds()?.release?.(p); p.ctrl = 'taxi'; p.v = 0;
        }
      } else if (job.phase === 'walk') {
        c.dwell = Math.max(c.dwell, 1);
        const off = (c.wid || 1.85) / 2 + 0.35;
        job.door.x = c.x + L.x * off - c.dx * 0.5; job.door.z = c.z + L.z * off - c.dz * 0.5;
        if (stepPed(p, job.door.x, job.door.z, dt) < 0.15) { job.phase = 'in'; job.inT = TAXI.board; }
      } else if (job.phase === 'in') {
        p.h.update?.(dt, 0, 'walk');
        if ((job.inT -= dt) <= 0) {
          p.h.root.visible = false;
          c.hired = true; c.dwell = 0.8;                       // the sign goes off; a moment, then away
          stats.pickups++;
          // the passenger is gone with the cab: off the street, and out of sight they're somebody new (peds relocates)
          p.ctrl = null; p.x += 5000; p.z += 5000;
          job = null;
        }
      }
      return;
    }
    // drop-off
    if (job.phase === 'pull') {
      const s = (job.to.x - c.x) * c.dx + (job.to.z - c.z) * c.dz;
      if (s < -3) { abandon('missed the spot'); return; }
      if (pullUp(c, s - 0.5)) {                                // stopped: out they get on the kerb side
        const off = (c.wid || 1.85) / 2 + 0.35;
        if (busyPed(p) || p.h.root?.visible) {                 // (the one picked came into view meanwhile: someone else)
          const q = spareFor(job.to.x, job.to.z);
          if (!q) { abandon('nobody to drop'); return; }
          job.p = q; return;
        }
        p.ctrl = 'taxi'; p.mode = 'roam'; p.nav = null; p.v = 0;
        p.x = c.x + L.x * off - c.dx * 0.5; p.z = c.z + L.z * off - c.dz * 0.5; p.heading = Math.atan2(L.x, L.z);
        p.h.root.visible = true;
        c.dwell = TAXI.dropDwell; c.hired = false;             // fare paid: the sign's back on
        job.phase = 'out';
        job.to.x = c.x + L.x * ((c.wid || 1.85) / 2 + 2.4); job.to.z = c.z + L.z * ((c.wid || 1.85) / 2 + 2.4);
      }
    } else if (job.phase === 'out') {
      if (stepPed(p, job.to.x, job.to.z, dt) < 0.1) {
        p.ctrl = null; p.rejoin = true;
        peds()?._snapToGraph?.(p);
        stats.drops++; job = null;
      }
    }
  }
  return { update, stats, get job() { return job; }, findHail, findDrop, onHail, playerHail, canHail, debugHailWalker, get mine() { return mine; },
    /** online: the walker of this screen's job while the others see them (relayed as kind ped: they are detached) - [] or [p] */
    get fares() { FARES.length = 0; if (job && job.online && job.p?.h && job.netPhase) { job.p.netPhase = job.netPhase; FARES.push(job.p); } return FARES; },
    /** debug: start a job now (a hail if there's one to be had, else a drop) */
    debugNow() { wait = 0; return true; } };
}
