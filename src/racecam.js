// The Bus Grand Prix's camera director (the owner, 2026-10-31): a broadcast camera that watches the race, predicts what
// is about to happen, picks a clear angle and holds the shot long enough to enjoy it. Five camera types (the owner's
// strongest-first-version list): wall-mounted tracking and low fly-by cameras along the expressway, corner cameras on
// the outside of the bends, a rear chase (the fallback that is always usable) and an aerial over the pack. Each placed
// camera knows its stretch of road (approach, best capture and exit zones along the course, not distance alone), its
// subject-size limits, its speed limits and a cooldown; a shot is a camera + subject + event, scored (action, timing,
// visibility, framing, variety, relevance), rejected outright when blocked or out of zone, and run by a small state
// machine: find -> approach -> hold -> outcome -> next, with a minimum hold, a margin a cut must beat, an override when
// the subject is lost, and no cut through a pass still in progress. Prediction: time to pass = distance along the
// course / approach speed, so a wall camera is cut to while the bus is still coming at it.
//
// Visibility: a few points along the line from the camera to the subject against the city's colliders and the decks
// (world.col.pointBlocked, decks.inSlab) - cheap, run only for the handful of cameras near the subject, at a few Hz.
// Rendering: one view; main.js updateCamera hands the camera to frame() each frame (the staged-scene hook,
// __game.contentCamera). Hard cuts between placed cameras; damped movement within a shot. Sound: the game's listener is
// on the camera already.
//
//   const D = createRaceCam({ world, race })     race: { course, sample, project, buses, me, contacts }
//   D.begin() when the race starts (the cameras are placed along the course)   D.frame(camera, dt) -> focus | null
//   D.state (for the owner's debug and tools/test_busrace.mjs): { shot, event, cam, subject, cuts, lastCut }
import * as THREE from '../vendor/three/three.module.js';

export const RC = Object.freeze({
  selectHz: 5,                      // shot selection this often (the active shot moves every frame)
  wallEvery: 110, flyEvery: 190,    // m along the course between wall-mounted / low fly-by cameras
  wallOut: 2.6, wallUp: 2.4,        // m outside the deck's edge and above the deck a wall camera sits
  flyOut: 1.3, flyUp: 0.7,          // the low fly-by: just over the barrier, knee height
  cornerTurn: 0.22,                 // rad of heading change over 60 m that makes a corner camera worth placing
  cornerOut: 4.5, cornerUp: 3.2,
  near: 7, far: 95,                 // m: a placed camera's subject-size limits
  hold: { min: 2.0, normal: [4, 6], busy: [2.4, 4], outcome: 1.4 },
  cooldown: 14,                     // s before the same placed camera shows again
  improve: 0.3,                     // a new shot must beat the running one by this much to cut
  predict: [1.2, 4.2],              // s: a pass this far ahead is the sweet spot to cut to
  chaseBack: 15, chaseUp: 5.5, aerialBack: 26, aerialSide: 16, aerialUp: 24,
  fov: { wall: 52, fly: 72, corner: 48, chase: 62, aerial: 50 },
});
const _v = new THREE.Vector3(), _w = new THREE.Vector3();
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const rangeHold = r => r[0] + Math.random() * (r[1] - r[0]);

export function createRaceCam(ctx) {
  const { world, race } = ctx;
  const S = {
    cams: [], shot: null, phase: 'find', t: 0, hold: 0, since: 0, cuts: 0, lastCut: '', recent: [], lastType: '',
    pos: new THREE.Vector3(), aim: new THREE.Vector3(), haveAim: false, selT: 0, fov: 60, debug: null,
  };

  // ---------------------------------------------------------------- the cameras along the course
  function place() {
    S.cams.length = 0;
    const C = race.course(); if (!C) return;
    const halfW = nl => Math.max(1.8, (nl * 3.4) / 2 - 1.5) + 1.5;   // the deck's edge (the lanes plus the shoulder)
    let side = 1, id = 0;
    const lapLen = C.loop ? C.len : C.finish + 40;
    for (let s = 60; s < lapLen; s += RC.wallEvery) {
      const q = race.sample(s), nx = -q.dz, nz = q.dx, out = halfW(q.nl) + RC.wallOut;
      S.cams.push({ id: id++, type: 'wall', s, x: q.x + nx * side * out, y: q.y + RC.wallUp, z: q.z + nz * side * out, side, zone: [s - 95, s - 14, s + 22, s + 70], fov: RC.fov.wall, vMin: 6, cool: 0 });
      side = -side;
    }
    for (let s = 150; s < lapLen - 40; s += RC.flyEvery) {
      const q = race.sample(s), nx = -q.dz, nz = q.dx, out = halfW(q.nl) + RC.flyOut, sd = (Math.floor(s / RC.flyEvery) % 2) ? 1 : -1;
      // a static framing: the camera looks at a spot on the road a little before itself; the bus comes in, fills it, leaves
      S.cams.push({ id: id++, type: 'fly', s, x: q.x + nx * sd * out, y: q.y + RC.flyUp, z: q.z + nz * sd * out, side: sd, zone: [s - 60, s - 8, s + 10, s + 30], fov: RC.fov.fly, vMin: 24, cool: 0, fixedAim: { x: q.x - q.dx * 9, y: q.y + 1.4, z: q.z - q.dz * 9 } });
    }
    // corners: the outside of each bend
    let lastCorner = -1e9;
    for (let s = 40; s < lapLen - 40; s += 10) {
      const a = race.sample(s - 30), b = race.sample(s + 30);
      const turn = wrap(Math.atan2(b.dx, b.dz) - Math.atan2(a.dx, a.dz));
      if (Math.abs(turn) < RC.cornerTurn || s - lastCorner < 120) continue;
      lastCorner = s;
      const q = race.sample(s), nx = -q.dz, nz = q.dx, outside = turn > 0 ? -1 : 1, out = halfW(q.nl) + RC.cornerOut;   // (turning left: the outside is the right)
      S.cams.push({ id: id++, type: 'corner', s, x: q.x + nx * outside * out, y: q.y + RC.cornerUp, z: q.z + nz * outside * out, side: outside, zone: [s - 90, s - 20, s + 25, s + 60], fov: RC.fov.corner, vMin: 5, cool: 0 });
    }
  }

  // ---------------------------------------------------------------- what is happening
  // the subjects: you, the leader, every bus in the thick of something (a crash, a slide, a battle, a pass), and - in a
  // broadcast (the replay: race.broadcast) - a wandering eye on one more bus, changed every few seconds, so the film is
  // the whole pack's race, not yours (the owner: "not only my bus, different buses")
  const subjects = () => {
    const out = [], cast = !!race.broadcast;
    if (race.me) out.push({ b: race.me, who: 'you', rel: cast ? 0.55 : 1 });
    let lead = null; for (const b of race.buses) if (!b.finished && (!lead || b.s > lead.s)) lead = b;
    if (lead && lead !== race.me) out.push({ b: lead, who: 'leader', rel: cast ? 0.6 : 0.55 });
    for (const b of race.buses) { if (b === lead || b.finished) continue; const ev = eventOf({ b }); if (ev.weight >= 0.7) out.push({ b, who: 'bus ' + b.num, rel: cast ? 0.9 : 0.5, ev }); }
    if (cast) {
      if (S.t >= (S.eyeT || 0) || !S.eye || S.eye.finished) { S.eyeT = S.t + 7 + Math.random() * 5; const pool = race.buses.filter(b => !b.finished); S.eye = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null; }
      if (S.eye) out.push({ b: S.eye, who: 'bus ' + S.eye.num, rel: 0.7 });
    }
    return out;
  };
  /** the event around a subject: { kind, weight, pair? } */
  function eventOf(sub) {
    const b = sub.b, all = race.buses, me = race.me;
    const near = (o, along, side) => o !== b && !o.finished && Math.abs(o.s - b.s) < along && Math.abs(o.lat - b.lat) < side;
    const recentHit = (race.contacts.get(b) || -1e9) > S.t - 1.6;
    if (recentHit) return { kind: 'crash', weight: 1.0 };
    if (Math.abs(b.vs || 0) > 2.2 && Math.abs(b.v) > 8) return { kind: 'drift', weight: 0.85 };
    let battle = null; for (const o of [...all, me].filter(Boolean)) if (near(o, 9, 6) && Math.abs(o.lat - b.lat) > 1.6 && Math.abs(o.v - b.v) < 6) { battle = o; break; }
    if (battle) return { kind: 'battle', weight: 0.8, pair: battle };
    let over = null; for (const o of [...all, me].filter(Boolean)) if (o !== b && !o.finished && o.s < b.s && b.s - o.s < 30 && o.v - b.v > 3) { over = o; break; }
    if (over) return { kind: 'overtake', weight: 0.7, pair: over };
    if (Math.abs(b.v) > 26) return { kind: 'fast', weight: 0.5 };
    return { kind: 'quiet', weight: 0.2 };
  }
  // ---------------------------------------------------------------- can the camera see it
  function clear(cx, cy, cz, b) {
    const col = world?.col, DK = world?.decks; if (!col) return true;
    const ty = (b.y || 0) + 1.6;
    for (const [ox, oz] of [[0, 0], [Math.sin(b.heading) * b.len * 0.4, Math.cos(b.heading) * b.len * 0.4], [-Math.sin(b.heading) * b.len * 0.4, -Math.cos(b.heading) * b.len * 0.4]]) {
      const tx = b.x + ox, tz = b.z + oz;
      let ok = true;
      for (let k = 1; k <= 5; k++) {
        const t = k / 6, x = cx + (tx - cx) * t, y = cy + (ty - cy) * t, z = cz + (tz - cz) * t;
        if (col.pointBlocked?.(x, y, z) || (DK && DK.inSlab?.(x, y, z))) { ok = false; break; }
      }
      if (ok) return true;   // (one of three points on the bus in view is enough)
    }
    return false;
  }
  // ---------------------------------------------------------------- the candidates and their scores
  function score(cam, sub, ev) {
    const b = sub.b;
    if (cam.cool > S.t) return -1;
    if (b.v < cam.vMin) return -1;
    const [z0, , , z3] = cam.zone, bs = race.lapS ? race.lapS(b) : b.s;
    if (bs < z0 || bs > z3) return -1;
    const d = Math.hypot(cam.x - b.x, cam.z - b.z); if (d < RC.near || d > RC.far + (cam.type === 'corner' ? 20 : 0)) return -1;
    if (!clear(cam.x, cam.y, cam.z, b)) return -1;
    // timing: when does it pass the camera
    const toPass = b.v > 1 ? (cam.s - bs) / b.v : 99;
    let timing = toPass < 0 ? (bs - cam.s < 12 ? 0.6 : 0.2) : toPass < RC.predict[0] ? 0.55 : toPass <= RC.predict[1] ? 1 : Math.max(0, 1 - (toPass - RC.predict[1]) / 4);
    if (cam.type === 'fly') timing *= toPass > 0 && toPass < 3 ? 1.1 : 0.5;
    const framing = d < 15 ? 0.7 : d < 60 ? 1 : 0.75;
    const variety = cam.type === S.lastType ? 0.7 : 1;
    const action = cam.type === 'corner' && (ev.kind === 'drift' || ev.kind === 'battle') ? ev.weight + 0.3 : ev.weight;
    return (action * 1.2 + timing * 1.1 + framing * 0.6 + variety * 0.5) * (0.6 + 0.4 * sub.rel);
  }
  function pick() {
    const subs = subjects(); let best = null, bs = -1;
    for (const sub of subs) {
      const ev = eventOf(sub);
      for (const cam of S.cams) { const sc = score(cam, sub, ev); if (sc > bs) { bs = sc; best = { cam, sub, ev, score: sc }; } }
      // the moving cameras: always usable; the aerial loves a battle or a crash, the chase is the quiet fallback
      const aerial = (ev.kind === 'battle' || ev.kind === 'crash' || ev.kind === 'overtake' ? 0.9 + ev.weight : 0.45) * (0.6 + 0.4 * sub.rel) * (S.lastType === 'aerial' ? 0.6 : 1) + 0.5;
      if (aerial > bs) { bs = aerial; best = { cam: { type: 'aerial', id: -2, fov: RC.fov.aerial }, sub, ev, score: aerial }; }
      const chase = (0.75 + ev.weight * 0.4) * (0.6 + 0.4 * sub.rel) * (S.lastType === 'chase' ? 0.55 : 1) + 0.35;
      if (chase > bs) { bs = chase; best = { cam: { type: 'chase', id: -1, fov: RC.fov.chase }, sub, ev, score: chase }; }
    }
    return best;
  }
  function cutTo(c, why) {
    S.shot = c; S.phase = 'approach'; S.since = 0; S.cuts++; S.lastCut = why; S.lastType = c.cam.type; S.fov = c.cam.fov; S.haveAim = false;
    S.hold = rangeHold(c.ev.kind === 'quiet' || c.ev.kind === 'fast' ? RC.hold.normal : RC.hold.busy);
    if (c.cam.id >= 0) c.cam.cool = S.t + RC.cooldown;
    S.cut = true;
  }
  // ---------------------------------------------------------------- the shot's camera this frame
  function run(camera, dt) {
    const c = S.shot, b = c.sub.b, fwdX = Math.sin(b.heading), fwdZ = Math.cos(b.heading);
    const lead = Math.min(6, Math.abs(b.v) * 0.12);   // space ahead of the movement
    let px, py, pz, ax = b.x + fwdX * lead, ay = (b.y || 0) + 1.5, az = b.z + fwdZ * lead, rate = 10;
    if (c.cam.type === 'chase') { px = b.x - fwdX * RC.chaseBack; py = (b.y || 0) + RC.chaseUp; pz = b.z - fwdZ * RC.chaseBack; rate = 8; }
    else if (c.cam.type === 'aerial') {
      // over and diagonally behind, aimed between the subject and its rival (or the pack ahead)
      const o = c.ev.pair || null, mx = o ? (b.x + o.x) / 2 : b.x + fwdX * 12, mz = o ? (b.z + o.z) / 2 : b.z + fwdZ * 12;
      const sd = c.cam.sideSign || (c.cam.sideSign = Math.random() < 0.5 ? 1 : -1);
      px = mx - fwdX * RC.aerialBack - fwdZ * sd * RC.aerialSide; pz = mz - fwdZ * RC.aerialBack + fwdX * sd * RC.aerialSide; py = (b.y || 0) + RC.aerialUp;
      ax = mx; az = mz; ay = (b.y || 0) + 1; rate = 6;
    } else {
      px = c.cam.x; py = c.cam.y; pz = c.cam.z;
      if (c.cam.fixedAim) { ax = c.cam.fixedAim.x; ay = c.cam.fixedAim.y; az = c.cam.fixedAim.z; }
      else { const d = Math.hypot(px - b.x, pz - b.z); rate = d < 25 ? 16 : 10; }   // responsive through the pass, gentle on the approach
    }
    if (S.cut || c.cam.id >= 0) { S.pos.set(px, py, pz); }   // a placed camera never moves; a cut lands at once
    else { const k = 1 - Math.exp(-dt * 7); S.pos.x += (px - S.pos.x) * k; S.pos.y += (py - S.pos.y) * k; S.pos.z += (pz - S.pos.z) * k; }
    if (S.cut || !S.haveAim) { S.aim.set(ax, ay, az); S.haveAim = true; }
    else { const k = 1 - Math.exp(-dt * rate); S.aim.x += (ax - S.aim.x) * k; S.aim.y += (ay - S.aim.y) * k; S.aim.z += (az - S.aim.z) * k; }
    S.cut = false;
    camera.position.copy(S.pos);
    camera.up.set(0, 1, 0); camera.lookAt(S.aim);
    if (camera.fov !== S.fov) { camera.fov = S.fov; camera.updateProjectionMatrix(); }
    return { x: b.x, y: b.y || 0, z: b.z };
  }
  // ---------------------------------------------------------------- the state machine
  function select(dt) {
    S.selT -= dt; if (S.selT > 0) return; S.selT = 1 / RC.selectHz;
    const c = S.shot;
    if (!c) { const n = pick(); if (n) cutTo(n, 'start'); return; }
    const b = c.sub.b;
    // a placed camera: approach -> hold (the pass) -> outcome (the departure) -> done
    if (c.cam.id >= 0) {
      const bs = race.lapS ? race.lapS(b) : b.s;
      const passed = bs > c.cam.s + 6, far = Math.hypot(c.cam.x - b.x, c.cam.z - b.z) > RC.far + 25 || bs > c.cam.zone[3] || bs < c.cam.zone[0];
      if (S.phase === 'approach' && bs > c.cam.zone[1]) S.phase = 'hold';
      if (S.phase === 'hold' && passed) { S.phase = 'outcome'; S.outT = 0; }
      if (S.phase === 'outcome') { S.outT = (S.outT || 0) + 1 / RC.selectHz; }
      const lost = !clear(c.cam.x, c.cam.z === undefined ? 0 : c.cam.y, c.cam.z, b) && S.since > 0.6;
      const done = far || (S.phase === 'outcome' && S.outT >= RC.hold.outcome) || (b.v < 2 && S.since > 3);
      if (lost || done || (S.phase === 'approach' && S.since > 7)) { const n = pick(); if (n) cutTo(n, lost ? 'lost' : done ? 'done' : 'late'); return; }
      return;   // never through a pass in progress
    }
    // a moving camera: its hold, then the next shot if it beats this one by the margin (an event sooner)
    if (S.since < RC.hold.min) return;
    const n = pick(); if (!n) return;
    const evNow = eventOf(c.sub);
    const urgent = (evNow.kind === 'crash' || evNow.kind === 'drift') && n.cam.id >= 0;
    if (S.since >= S.hold || urgent || n.score > c.score + RC.improve + 0.5) cutTo(n, urgent ? evNow.kind : S.since >= S.hold ? 'hold over' : 'better');
  }
  const api = {
    begin() { place(); S.shot = null; S.t = 0; S.cuts = 0; S.lastType = ''; S.selT = 0; for (const c of S.cams) c.cool = 0; },
    frame(camera, dt) {
      if (!race.active || !race.me) return null;
      S.t += dt; S.since += dt;
      select(dt);
      if (!S.shot) return null;
      return run(camera, dt);
    },
    get cams() { return S.cams; },
    get state() { return { shot: S.shot ? { type: S.shot.cam.type, id: S.shot.cam.id, who: S.shot.sub.who, event: S.shot.ev.kind, score: +S.shot.score.toFixed(2) } : null, phase: S.phase, since: +S.since.toFixed(1), cuts: S.cuts, lastCut: S.lastCut, cams: S.cams.length, pos: [+S.pos.x.toFixed(1), +S.pos.y.toFixed(1), +S.pos.z.toFixed(1)] }; },
  };
  return api;
}
