// Riding the city trains (stage 1, solo game, 2026-11-01; the contract is src/rail/README.md section 7 C): getting on
// at an open door, walking the cars or sitting, first person or a chase view, the Next stop HUD, holding E to skip to
// the next stop, stepping off onto the platform floor, Central's fades (it is underground: the platforms can't exist
// under Ann St in a one-height world), and the Hooroo card at the gates (the real flat fare is 50c; jumping the gates
// is fare_evasion). Pure logic over src/rail/net.js and the service of src/rail/timetable.js: no three.js, no model -
// the train is found from net.doorPoint / poseCar and the trip's s, so it works with or without the fleet drawn.
//
//   const ride = createRide({ player, cam, camera, W, net, svc, stations, keys, toast, subtitle, fade, hour, money,
//                             lines, crime, pHuman, seatTaken, onDoorBlock, col, rand })
//   ride.playerUpdate(dt, fwd, str) -> bool   from updatePlayer: true while it has the player (aboard, a tween, a fade)
//   ride.update(dt, events)                   once per simulateStep AFTER svc.step: places you with the moved train,
//                                             runs the fades, the Central wait, the forced step-off at the line's end
//   ride.interact() -> bool                   E (keydown: repeats are ignored), and the phone's E button (ctx.touch: aboard,
//                                             with nothing else to do, E is the skip - a phone can't hold E)
//   ride.prompt() -> string | null            the E line where you stand (null: nothing here), "E — ..." as every other
//                                             prompt of the game (src/touch.js offers its Use button on that dash)
//   ride.hud() -> object | null               aboard / waiting: { title, next, help, station, inS }
//   ride.camInfo                              null on foot; aboard { view: 'fp' | 'chase', extra, lift, eye {x,y,z},
//                                             at {x,y,z} (chase: the camera), look {x,y,z} }
//   ride.camera(dt) -> bool                   aboard: puts ctx.camera itself (first person at the eye along cam.yaw /
//                                             cam.pitch, or the chase view); false on foot (the game's camera runs)
//   ride.aboard() -> trip | null, ride.skip() -> bool (the hold-E skip, also for a touch button), ride.toggleView()
//   ride.debugBoard(trip, car, door), ride.state(), ride.stats, ride.dispose()
// ctx (all optional but player / net / svc): keys { KeyE, KeyC, Space, ShiftLeft, ShiftRight }; cam { yaw, pitch, snap };
// touch (a phone: E is the skip aboard, the eye button the view - src/main.js);
// camera (an Object3D with position.set / lookAt); W { groundY, walkable }; stations (src/rail/stations.js:
// accessPoints(key)); fade(alpha 0..1) draws the black overlay; money { pay(n, why) -> bool } (else player.money);
// lines (src/rail/lines.js createRailLines: the card beeps, the officer); crime() -> { crime(kind, sev) }; pHuman() the
// player's body (setPos / update(dt, speed, clip) / root.visible); seatTaken(trip, car, i) somebody's in that seat (src/rail/riders.js);
// onDoorBlock(trip, car, door, x, z): a door stopped for someone; col (world.col): the step-off point resolved off colliders.
import { pathAt, poseCar, doorPoint } from './net.js';
import { RAIL_OP, seatByte } from '../sim/rail.js';   // (online: on and off a train goes to the room - ctx.room, src/multiplayer/online.js railRoom)
import { TT } from './timetable.js';
import { DOORT, leaf, doorBlock, doorPress, canPress, pressedAt } from './doors.js';
import { seatsOf, walkOf } from './seating.js';
import { STATION_NAMES, createRailLines } from './lines.js';
import { STATION_MODELS } from './stationdata.js';
import { firstBeyond } from './routes.js';
// the fare lines you walk through in the modelled stations (tools/stations): tapped on as you pass, once a trip
const FARE_LINES = Object.entries(STATION_MODELS).flatMap(([key, M]) => (M.gates || []).map(g => ({ key, x: g[0], z: g[1], ux: g[2], uz: g[3], hu: g[4], hv: g[5], y: g[6] })));

export const RIDE = Object.freeze({
  boardR: 2.5,          // m from an open door's sill you can get on
  pressR: 1.6,          // m along the car from a door you can reach its button from inside; further, E walks you to it
  seatDoorGap: 1.2,     // m along the car from a door: nearer than this E at a stop is the way off, not a seat
  holdSkip: 1.0,        // s E is held for the skip
  fare: 0.5,            // $ a tap on (the real flat fare)
  walk: 1.4, run: 2.6,  // m/s along the aisle
  aisle: 0.30,          // m either side of the car's centre line you walk in a plain car (the real 624 mm aisle; where you can walk: src/rail/layout.js)
  vest: 1.15,           // m either side in the door vestibules
  doorWay: 0.62,        // m from a door's sill a person is in its way as it closes
  doorPush: 1.6,        // m/s the closing door moves you out of its way
  eye: 1.62, seatEye: 1.28,
  boreBack: 13,   // m back along the track the chase view sits in a bore (on the track, so always inside it)
  chaseBack: 18, chaseUp: 8.6,   // (8.6, 2026-11-08: over the overhead line - its masts 6.9 m, stays 6.75, the yards' gantries from 7.35; at 6 m the camera ran through them, black wedges across the picture)
  fadeHalf: 0.35,       // s to black, and back
  floorWait: 4,         // s at black waiting for a station's floor under the target before giving up
  gateR: 3.5,           // m from a street gate (a station exit) the tap-on is offered
  accessR: 2.6,         // m from a stair / lift top on a platform the way down is offered
  stepOut: 0.95,        // m from the sill onto the platform
  seatR: 1.0,           // m from a seat you can sit
});
const IN_PLAY = new Set(['roma_street', 'central', 'south_brisbane', 'south_bank']);
const STAFFED = new Set(['roma_street', 'central']);
const hyp = Math.hypot;
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
/** s to game minutes, as the clock in the corner counts them (a game minute is 6 s): "in 5 min", "now" */
export const gameIn = s => { const m = Math.ceil(s * TT.clockRate * 60 - 1e-6); return m < 1 ? 'now' : `in ${m} min`; };
export const mmss = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const hhmm = h => { const m = Math.floor((((h % 24) + 24) % 24) * 60 + 1e-6); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const stName = k => STATION_NAMES[k] || k;

export { seatsOf };

export function createRide(ctx) {
  const { player, net, svc } = ctx;
  if (!player || !net || !svc) throw new Error('rail ride: player, net and svc are needed');
  const keys = ctx.keys || {}, W = ctx.W || null, cam = ctx.cam || { yaw: 0, pitch: 0 }, touch = !!ctx.touch;
  const room = ctx.room || null;   // (online: the room is told; nobody skips - one rider can't jump everybody's train on)
  const ngr = net.ngr, cars = ngr.cars, NC = cars.length;
  const carFront = new Float64Array(NC + 1); for (let k = 0; k < NC; k++) carFront[k + 1] = carFront[k] + cars[k].len;
  const LT = carFront[NC];
  const seats = cars.map((c, k) => seatsOf(k, cars));
  const walks = cars.map((c, k) => walkOf(k, cars));
  const lines = ctx.lines || createRailLines({ subtitle: ctx.subtitle });
  const ownLines = !ctx.lines;
  const rand = ctx.rand || (() => { let s = 12345; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const toast = (t, s = 2.2) => ctx.toast?.(t, s);
  const stats = { boarded: 0, alighted: 0, skips: 0, refused: 0, taps: 0, evasions: 0, fades: 0, central: 0, forced: 0 };
  // ---- the stations' gates and stair tops (static: from stations.js, else the network's own points)
  const access = new Map();
  for (const st of net.stations) {
    if (!IN_PLAY.has(st.key)) continue;
    let pts = ctx.stations?.accessPoints?.(st.key) || null;
    if (!pts || !pts.length) pts = fallbackPoints(st);
    access.set(st.key, { st, gates: pts.filter(p => p.kind === 'exit'), tops: pts.filter(p => p.kind !== 'exit'), all: pts });
  }
  function fallbackPoints(st) {
    const pts = (st.exits || []).map((e, i) => ({ id: `${st.key}:e${i}`, x: e.street?.x ?? e.x, z: e.street?.z ?? e.z, y: e.street?.y ?? 0.12, kind: 'exit', name: e.name || '', primary: !!e.primary, to: null }));
    (st.access || []).forEach((a, i) => { const f = st.platforms.find(p => a.platforms.includes(p.ref)); if (f) pts.push({ id: `${st.key}:a${i}`, x: a.top.x, z: a.top.z, y: f.y, kind: a.kind, platform: f.ref, to: pts[0]?.id || null }); });
    return pts;
  }
  const ptById = id => { for (const A of access.values()) for (const p of A.all) if (p.id === id) return p; return null; };

  // ---- the state
  const P = {
    trip: null, id: 0, mode: null,     // null (on foot) | 'in' | 'stand' | 'seat' | 'out' (tweens in / out)
    u: 0, v: 0, lh: 0, lookTo: null, onAt: -9, seat: null, view: 'fp',
    tween: null, eHeld: 0, eFired: false, eWas: false, cWas: false, spWas: false,
    fade: null, below: null, card: null, evading: false, wx: 0, wz: 0, speed: 0, forcedAt: -1,
  };
  const _p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  const _c = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sFront: 0, sRear: 0, hidden: false, draw: false, clip: null };
  const _d = { x: 0, y: 0, z: 0, yaw: 0, nx: 0, nz: 0 };
  const _w = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, k: 0 };
  const eye = { x: 0, y: 0, z: 0 }, at = { x: 0, y: 0, z: 0 }, look = { x: 0, y: 0, z: 0 };
  const camOut = { view: 'fp', extra: 0, lift: 0, eye, at, look };
  let chaseInit = false;

  const live = tr => !!tr && tr.live && tr.id === P.id;
  const carOf = u => { let k = 0; while (k < NC - 1 && u >= carFront[k + 1]) k++; return k; };
  /** a point of the train (u m back from its front end, v m left of its centre line) -> _w (y: the car floor) */
  function trainPoint(tr, u, v, out = _w) {
    const k = carOf(u), car = cars[k], uc = u - carFront[k];
    poseCar(tr.T, tr.s - carFront[k], car, _c);
    const a = (car.bogies[0] + car.bogies[1]) / 2 - uc;          // (+ towards the car's front, from its bogie midpoint)
    const fx = Math.sin(_c.yaw), fz = Math.cos(_c.yaw), lx = fz, lz = -fx;
    out.x = _c.x + fx * a + lx * v; out.z = _c.z + fz * a + lz * v; out.y = _c.y + ngr.floor + a * Math.tan(_c.pitch);
    out.yaw = _c.yaw; out.pitch = _c.pitch; out.k = k;
    return out;
  }
  /** can you be at (u, v) aboard? the aisle, the vestibules, through the gangways; not in the cabs */
  function inside(u, v) {
    if (u < 0 || u > LT) return false;
    const k = carOf(u), uc = u - carFront[k], W = walks[k];
    for (let i = 0; i < W.length; i++) { const r = W[i]; if (uc >= r[0] && uc <= r[1] && v >= r[2] && v <= r[3]) return true; }
    return false;
  }
  /** the stop the trip stands at with its doors open (and in play), or null */
  function openStop(tr) {
    if (!tr || tr.atStop < 0 || tr.doors <= 0.5) return null;
    return tr.P.stops[tr.atStop];
  }
  /** the next stop k of a trip that is in play after `from` (an index), or -1 */
  function nextInPlay(tr, from) { for (let k = from; k < tr.nStops; k++) if (IN_PLAY.has(tr.P.stops[k].station)) return k; return -1; }
  const nextStopK = tr => nextInPlay(tr, tr.atStop >= 0 ? tr.atStop + 1 : tr.k);
  const closeIn = tr => (tr.atStop >= 0 ? tr.dwell[tr.atStop] - TT.doorsClose - tr.dwellT : 0);
  const depHour = (tr, k) => (svc.hourAt ? svc.hourAt(tr.dep[k] + tr.D) : (ctx.hour?.() ?? 12));

  // ---- the doors you can reach from the platform
  const _door = { tr: null, k: 0, d: 0, x: 0, y: 0, z: 0, nx: 0, nz: 0, dist: 0 };
  function nearestDoor(x, y, z, r = RIDE.boardR, any = false) {
    let best = null, bd = r;
    for (const tr of svc.trips) {
      const st = openStop(tr); if (!st || st.hidden || !tr.started) continue;
      if (nextInPlay(tr, tr.atStop + 1) < 0) continue;                       // (it leaves the city: not taking you anywhere here)
      pathAt(tr.T, tr.s - LT / 2, _p); if (hyp(_p.x - x, _p.z - z) > LT / 2 + 20) continue;
      for (let k = 0; k < NC; k++) for (let d = 0; d < 2; d++) {
        doorPoint(tr.T, tr.s, cars, k, d, tr.doorSide || st.side, ngr, _d);
        const e = hyp(_d.x - x, _d.z - z);
        if (e < bd && Math.abs(_d.y - y) < 1.3 && (any || leaf(tr, k, d) > 0.5)) { bd = e; best = _door; best.tr = tr; best.k = k; best.d = d; best.x = _d.x; best.y = _d.y; best.z = _d.z; best.nx = _d.nx; best.nz = _d.nz; best.dist = e; }
      }
    }
    return best;
  }
  /** a player presses a door's button: that door, on every screen */
  function pressDoor(tr, k, d) {
    if (!doorPress(tr, k, d)) return false;
    stats.pressed = (stats.pressed || 0) + 1;
    room?.send(RAIL_OP.door, tr.id, k * 2 + d, tr.atStop, Math.max(tr.dwellT, DOORT.open));
    ctx.onDoorPress?.(tr, k, d);
    return true;
  }
  /** aboard: your car's door nearest you -> { k, d, u (along the train), far (m along) } */
  const _mine = { k: 0, d: 0, u: 0, far: 0 };
  function myDoor() {
    const k = carOf(P.u); let bd = Infinity;
    for (let d = 0; d < 2; d++) { const e = Math.abs(P.u - carFront[k] - cars[k].doors[d]); if (e < bd) { bd = e; _mine.d = d; } }
    _mine.k = k; _mine.u = carFront[k] + cars[k].doors[_mine.d]; _mine.far = bd;
    return _mine;
  }
  /** go to the door inside and press it: from a seat, from down the car */
  function toDoor(tr) {
    const st = openStop(tr), M = myDoor(), k = M.k, d = M.d, u = M.u, vIn = (tr.doorSide || st.side) === 'L' ? 0.3 : -0.3;
    if (P.mode === 'seat') standUp();
    const here = trainPoint(tr, P.u, P.v, {}), to = trainPoint(tr, u, vIn, {});
    P.mode = 'in';
    startTween([[here.x, here.y, here.z], [to.x, to.y, to.z]], () => {
      if (!live(tr)) { leave('gone'); return; }
      const lh = P.lh; setAboard(tr, u, vIn); P.lh = lh;
      pressDoor(tr, k, d);
    }, 2.6);
    return true;
  }
  const _near = { A: null, p: null, d: 0 };
  function nearAccess(x, z, which, r) {
    let best = null, bd = r;
    for (const A of access.values()) {
      if (hyp(A.st.x - x, A.st.z - z) > 600) continue;
      for (const p of A[which]) { const d = hyp(p.x - x, p.z - z); if (d < bd) { bd = d; best = _near; best.A = A; best.p = p; best.d = d; } }
    }
    return best;
  }
  const onFoot = () => !P.trip && !P.fade && !player.driving && !player.riding && !(player.down > 0) && player.hp > 0;

  // ---- tweens (world points; on the standing train)
  function startTween(pts, end, speed = 2.4) {
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hyp(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2], (pts[i][1] - pts[i - 1][1]) * 0.5));
    P.tween = { pts, cum, len: cum[cum.length - 1], s: 0, end, speed: Math.max(speed, cum[cum.length - 1] / 2.2) };
  }
  function stepTween(dt) {
    const T = P.tween; T.s = Math.min(T.len, T.s + T.speed * dt);
    let i = 1; while (i < T.cum.length - 1 && T.cum[i] < T.s) i++;
    const a = T.pts[i - 1], b = T.pts[i], l = T.cum[i] - T.cum[i - 1] || 1e-6, t = Math.max(0, Math.min(1, (T.s - T.cum[i - 1]) / l));
    const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t;
    if (hyp(b[0] - a[0], b[2] - a[2]) > 0.05) player.heading += wrap(Math.atan2(b[0] - a[0], b[2] - a[2]) - player.heading) * Math.min(1, dt * 10);
    player.x = x; player.y = y; player.z = z; P.wx = x; P.wz = z; player.speed = T.speed; P.speed = T.speed;
    body(dt, T.speed, 'walk');
    if (T.s >= T.len - 1e-3) { P.tween = null; T.end(); }
  }
  function body(dt, speed, clip) {
    const h = ctx.pHuman?.(); if (!h) return;
    if (h.root) h.root.visible = true;
    h.setPos?.(player.x, player.y, player.z, player.heading);
    h.update?.(dt, speed, clip);
  }
  function hold() { player.vx = player.vz = 0; player.vy = 0; player.kx = player.kz = 0; player.grounded = true; player.stepY = 0; player.stepV = 0; }

  // ---- fades: to black over fadeHalf, mid() at black, wait there while wait() is false (<= floorWait s), back
  function startFade(mid, wait = null, onDone = null) {
    if (P.fade) return false;
    P.fade = { t: 0, phase: 'out', mid, wait, onDone, waited: 0 }; stats.fades++;
    return true;
  }
  function stepFade(dt) {
    const F = P.fade; if (!F) return;
    F.t += dt;
    if (F.phase === 'out') {
      ctx.fade?.(Math.min(1, F.t / RIDE.fadeHalf));
      if (F.t >= RIDE.fadeHalf) { F.phase = 'black'; F.t = 0; F.mid?.(); }
    } else if (F.phase === 'black') {
      ctx.fade?.(1);
      F.waited += dt;
      if (!F.wait || F.wait() || F.waited >= RIDE.floorWait) { F.phase = 'in'; F.t = 0; }
    } else {
      const a = Math.max(0, 1 - F.t / RIDE.fadeHalf); ctx.fade?.(a);
      if (a <= 0) { P.fade = null; F.onDone?.(); }
    }
  }

  // ---- getting on and off
  function setAboard(tr, u, v, mode = 'stand') {
    P.trip = tr; P.id = tr.id; P.mode = mode; P.u = u; P.v = v; P.lh = 0; P.lookTo = null; P.seat = null;
    player.onTrain = tr; player.driving = null; player.vault = null; player.deckRoad = null; hold();
  }
  // ---- online: what the room is told
  let seatSent = -1, seatT = 0;
  const seatNow = () => (P.mode === 'seat' && P.seat ? seatByte(carFront[P.seat.k] + P.seat.u, true) : seatByte(P.u, false));
  function roomWarp(op, key = 0, seat = 0) { room?.send(op, key, seat, player.x, player.y, player.z); room?.warped(player.x, player.y, player.z); }
  function leave(why) {
    if (room && P.trip && why !== 'alight' && why !== 'central') room.send(RAIL_OP.off);   // (no place of its own: the room puts you at the nearest way out if you aren't by a platform)
    seatSent = -1;
    P.trip = null; P.id = 0; P.mode = null; P.tween = null; P.seat = null; P.forcedAt = -1;
    player.onTrain = null;
    lines.clear?.();
    stats.lastLeave = why;
  }
  function board(D) {
    const tr = D.tr, st = openStop(tr);
    const uDoor = carFront[D.k] + cars[D.k].doors[D.d], out = { x: D.x + D.nx * 0.5, z: D.z + D.nz * 0.5 }, intoSaloon = D.d === 0 ? Math.PI : 0;   // (the saloon lies between a car's two doors: u runs back along the train, and lh 0 looks forward)
    const vIn = (tr.doorSide || st.side) === 'L' ? 0.25 : -0.25;
    const inP = trainPoint(tr, uDoor, vIn, {});
    P.trip = tr; P.id = tr.id; P.mode = 'in'; player.onTrain = tr; player.driving = null; player.vault = null; player.deckRoad = null;
    if (room) { seatSent = seatByte(uDoor, false); room.send(RAIL_OP.board, tr.id, seatSent, player.x, player.y, player.z); }
    if (!P.card) P.evading = true;
    startTween([[player.x, player.y, player.z], [out.x, player.y, out.z], [D.x, D.y, D.z], [inP.x, inP.y, inP.z]], () => {
      if (!live(tr)) { leave('gone'); return; }
      setAboard(tr, uDoor, vIn); P.lh = intoSaloon; P.lookTo = intoSaloon; P.onAt = tr.atStop;   // (in the door you turn to face down the car: place() turns the first-person view with you)
      stats.boarded++;
    });
    return true;
  }
  /** off at the open stop: the nearest door of your car, then onto the platform (or Central's fade) */
  function alight() {
    const tr = P.trip, st = openStop(tr); if (!st) return false;
    if (st.hidden) return centralUp(st.station);
    const side = tr.doorSide || st.side, k = carOf(P.u);
    let bd = Infinity, dIdx = 0; for (let d = 0; d < 2; d++) { const e = Math.abs(P.u - carFront[k] - cars[k].doors[d]); if (e < bd) { bd = e; dIdx = d; } }
    const uDoor = carFront[k] + cars[k].doors[dIdx], vIn = side === 'L' ? 0.4 : -0.4;
    doorPoint(tr.T, tr.s, cars, k, dIdx, side, ngr, _d);
    const D = { x: _d.x, y: _d.y, z: _d.z, nx: _d.nx, nz: _d.nz };
    const a = trainPoint(tr, uDoor, vIn, {});
    let ox = D.x + D.nx * RIDE.stepOut, oz = D.z + D.nz * RIDE.stepOut;
    if (ctx.col) { const q = { x: ox, z: oz }; ctx.col.resolve(q, 0.35, st.y + 0.05, 1.7); ox = q.x; oz = q.z; }
    const g = W?.groundY ? W.groundY(ox, oz) : st.y, oy = Math.abs(g - st.y) < 0.3 ? g : st.y;
    const here = trainPoint(tr, P.u, P.v, {});
    P.mode = 'out'; P.seat = null;
    startTween([[here.x, here.y, here.z], [a.x, a.y, a.z], [D.x, D.y, D.z], [ox, oy, oz]], () => {
      leave('alight'); player.x = ox; player.z = oz; player.y = W?.groundY ? W.groundY(ox, oz) : oy; hold();
      room?.send(RAIL_OP.off, 0, 0, player.x, player.y, player.z);
      stats.alighted++; stats.lastAlight = { station: st.station, platform: st.platform, x: ox, y: player.y, z: oz };
    });
    return true;
  }
  /** Central: up to its primary Ann Street exit (a fade) */
  /** you at a street gate, facing out of the station (the camera behind you: not into the wall you came out of) */
  function atGate(ex) {
    player.x = ex.x; player.z = ex.z; player.y = W?.groundY ? W.groundY(ex.x, ex.z) : ex.y; hold();
    if (Number.isFinite(ex.face)) { player.heading = ex.face; cam.yaw = ex.face; cam.snap = true; }
  }
  function centralUp(key) {
    const A = access.get(key), ex = A && (A.gates.find(g => g.primary) || A.gates[0]);
    if (!ex) return false;
    return startFade(() => {
      leave('central');
      atGate(ex);
      if (room) roomWarp(RAIL_OP.off);
      stats.alighted++; stats.central++; stats.lastAlight = { station: key, platform: null, x: ex.x, y: player.y, z: ex.z, exit: ex.name };
      tapOff();
    });
  }
  function tapOff() { if (P.card) { lines.say('card.off', { x: player.x, z: player.z, range: 12 }); P.card = null; } P.evading = false; }

  // ---- the gates (a station's street exits) and the stair tops
  function nextFrom(key, filter) {
    const list = svc.board(key, 8, []);
    for (const b of list) { const k = b.trip.P.stops.indexOf(b.stop); if (k >= 0 && nextInPlay(b.trip, k + 1) >= 0 && (!filter || filter(b))) return b; }
    return null;
  }
  /** the platform point a gate leads to: a stair / lift top on the platform of the next train out (else any served one) */
  function platformTarget(A, b) {
    const want = b ? b.platform : null;
    const served = new Set(A.st.platforms.filter(p => p.served && p.served.length).map(p => p.ref));
    const tops = A.tops.filter(p => (want ? p.platform === want : served.has(p.platform)));
    return tops[0] || A.tops.find(p => served.has(p.platform)) || null;
  }
  function payFare() {
    const ok = ctx.money?.pay ? ctx.money.pay(RIDE.fare, 'Hooroo card') : player.money >= RIDE.fare ? ((player.money -= RIDE.fare), true) : false;
    if (!ok) { lines.say('card.broke', { x: player.x, z: player.z, range: 12 }); toast('Not enough on your Hooroo card ($0.50 a trip)'); return false; }
    stats.taps++;
    lines.say('card.on', { x: player.x, z: player.z, range: 12 });
    return true;
  }
  function throughGates(G, jump) {
    const A = G.A, key = A.st.key;
    if (!jump && !(P.card && P.card.station === key)) { if (!payFare()) return true; P.card = { station: key }; P.evading = false; }
    if (jump) {
      stats.evasions++; P.card = null; P.evading = true;
      const seen = STAFFED.has(key) || rand() < 0.5;
      if (seen) { lines.say('officer.gate', { x: player.x, z: player.z, range: 50 }); ctx.crime?.()?.crime?.('fare_evasion', 0.35); stats.seen = (stats.seen || 0) + 1; }
    }
    if (key === 'central' && !A.tops.length) return centralDown(G.p);   // (Central's platforms are in view since 2026-11-05: you walk, or the gate takes you to them like any other station)
    const b = nextFrom(key), to = platformTarget(A, b);
    if (!to) { toast('No trains from here right now'); return true; }
    startFade(() => { player.x = to.x; player.z = to.z; player.y = to.y; hold(); P.held = { x: to.x, y: to.y, z: to.z }; if (room) roomWarp(RAIL_OP.warp); },
      () => !W?.groundY || Math.abs(W.groundY(to.x, to.z) - to.y) < 0.05,
      () => { P.held = null; if (W?.groundY) player.y = W.groundY(player.x, player.z); });
    return true;
  }
  function downToStreet(T) {
    const A = T.A, ex = ptById(T.p.to) || A.gates.find(g => g.primary) || A.gates[0];
    if (!ex) return false;
    startFade(() => { atGate(ex); if (room) roomWarp(RAIL_OP.warp); tapOff(); });
    return true;
  }
  // Central: down to the platforms - you wait at the gate (free to walk away: that cancels it) until the next train into
  // the city opens its doors there, then a fade puts you aboard in the tunnel
  function centralDown(gate) {
    const b = nextFrom('central');
    if (!b) { toast('No trains into the city from Central right now'); return true; }
    P.below = { id: b.trip.id, trip: b.trip, gate, k: b.trip.P.stops.indexOf(b.stop), x: player.x, z: player.z, platform: b.platform, to: b.to, hour: b.hour };
    toast(`Down to Platform ${b.platform}: the ${hhmm(b.hour)} to ${b.to}`, 2.4);
    return true;
  }
  function stepBelow() {
    const B = P.below;
    if (hyp(player.x - B.x, player.z - B.z) > 6) { P.below = null; toast('You left the station'); return; }
    const tr = B.trip;
    if (!tr.live || tr.id !== B.id || (tr.started && tr.k > B.k)) {          // (missed: the next one)
      const b = nextFrom('central');
      if (!b) { P.below = null; return; }
      B.trip = b.trip; B.id = b.trip.id; B.k = b.trip.P.stops.indexOf(b.stop); B.platform = b.platform; B.to = b.to; B.hour = b.hour;
      return;
    }
    if (tr.atStop === B.k && tr.doors > 0.5 && !P.fade) {
      P.below = null;
      startFade(() => {
        if (!live2(tr, B.id)) return;
        const k = 2, uDoor = carFront[k] + cars[k].doors[0];
        setAboard(tr, uDoor, 0); stats.boarded++; stats.central++;
        place(0);
        if (room) { seatSent = seatNow(); roomWarp(RAIL_OP.board, tr.id, seatSent); }
      });
    }
  }
  const live2 = (tr, id) => tr && tr.live && tr.id === id;

  // ---- per step: you aboard
  function playerUpdate(dt, fwd = 0, str = 0) {
    const eDown = !!keys.KeyE, cDown = !!keys.KeyC, spDown = !!keys.Space;
    const cEdge = cDown && !P.cWas, spEdge = spDown && !P.spWas;
    P.eWas = eDown; P.cWas = cDown; P.spWas = spDown;
    if (P.fade) { if (P.held) { player.x = P.held.x; player.y = P.held.y; player.z = P.held.z; } hold(); if (P.trip) place(0); return true; }
    if (!P.trip) {
      // Space at a gate: over it (fare evasion)
      if (spEdge && onFoot() && !P.below) { const G = nearAccess(player.x, player.z, 'gates', RIDE.gateR); if (G && Math.abs(player.y - G.p.y) < 1.5 && !(P.card && P.card.station === G.A.st.key)) throughGates(G, true); }
      return false;
    }
    const tr = P.trip;
    if (!live(tr)) { leave('gone'); return false; }
    if (player.hp <= 0) { leave('down'); return false; }
    if (P.tween) { hold(); stepTween(dt); return true; }
    if (hyp(player.x - P.wx, player.z - P.wz) > 8) { leave('moved'); return false; }    // (respawned / teleported off it)
    hold();
    if (cEdge) toggleView();
    // hold E: the skip
    if (eDown) { P.eHeld += dt; if (P.eHeld >= RIDE.holdSkip && !P.eFired) { P.eFired = true; skip(); } }
    else { P.eHeld = 0; P.eFired = false; }
    if (P.mode === 'seat') { P.speed = 0; player.speed = 0; if (fwd > 0.5 && !P.fade) standUp(); return true; }
    // walking the aisle: camera-relative (as on foot), the car under you
    const run = keys.ShiftLeft || keys.ShiftRight, sp = run ? RIDE.run : RIDE.walk;
    const fx = Math.sin(cam.yaw), fz = Math.cos(cam.yaw);
    const mx = fx * fwd + -fz * str, mz = fz * fwd + fx * str, ml = hyp(mx, mz);
    trainPoint(tr, P.u, P.v);
    const tx = Math.sin(_w.yaw), tz = Math.cos(_w.yaw);
    if (ml > 0) {
      P.lookTo = null;
      const wx = mx / ml * sp * dt, wz = mz / ml * sp * dt;
      const du = -(wx * tx + wz * tz), dv = wx * tz - wz * tx;                 // (u runs back along the train; v to its left)
      const nu = P.u + du, nv = P.v + dv;
      if (inside(nu, nv)) { P.u = nu; P.v = nv; } else if (inside(nu, P.v)) P.u = nu; else if (inside(P.u, nv)) P.v = nv;
      P.lh += wrap(Math.atan2(wx, wz) - _w.yaw - P.lh) * Math.min(1, dt * 10);
      P.speed = sp;
    } else P.speed = 0;
    player.speed = P.speed;
    place(dt);
    return true;
  }
  /** you with the train, where it is now (after svc.step) */
  function place(dt) {
    const tr = P.trip; if (!live(tr) || P.tween) return;
    let u = P.u, v = P.v, lh = P.lh;
    if (P.mode === 'seat' && P.seat) { u = carFront[P.seat.k] + P.seat.u; v = P.seat.v; lh = P.seat.side ? (P.seat.side > 0 ? Math.PI / 2 : -Math.PI / 2) : P.seat.face > 0 ? 0 : Math.PI; }
    trainPoint(tr, u, v);
    player.x = _w.x; player.y = _w.y; player.z = _w.z; P.wx = _w.x; P.wz = _w.z;
    player.heading = wrap(_w.yaw + lh);
    if (P.lookTo != null && dt > 0) {
      const e = wrap(_w.yaw + P.lookTo - cam.yaw);
      if (P.view === 'fp') cam.yaw += e * Math.min(1, dt * 5);
      if (Math.abs(e) < 0.02 || P.view !== 'fp') P.lookTo = null;
    }
    if (dt > 0) body(dt, P.mode === 'seat' ? 0 : P.speed, P.mode === 'seat' ? 'sit' : 'walk');
    else { const h = ctx.pHuman?.(); h?.setPos?.(player.x, player.y, player.z, player.heading); }
  }
  function nearSeat() {
    const k = carOf(P.u), uc = P.u - carFront[k];
    let best = null, bd = RIDE.seatR;
    const S = seats[k], tr = P.trip;
    for (let i = 0; i < S.length; i++) { const s = S[i], d = hyp(s.u - uc, s.v - P.v); if (d < bd && !ctx.seatTaken?.(tr, k, i)) { bd = d; best = s; } }
    return best ? { k, ...best } : null;
  }
  /** just got on, the doors still open: at a free seat, away from your car's doors, E sits you down (at a door, or at any later stop, E is the way off) */
  function seatNotDoor() {
    if (P.onAt !== P.trip.atStop || !nearSeat()) return false;
    const k = carOf(P.u), uc = P.u - carFront[k], D = cars[k].doors;
    return Math.abs(uc - D[0]) > RIDE.seatDoorGap && Math.abs(uc - D[1]) > RIDE.seatDoorGap;
  }
  function sit(S) { P.mode = 'seat'; P.seat = S; P.speed = 0; }
  function standUp() { const S = P.seat; P.mode = 'stand'; P.seat = null; if (S) { P.u = carFront[S.k] + S.u; P.v = Math.sign(S.v) * Math.min(RIDE.aisle - 0.02, 0.3); if (!inside(P.u, P.v)) P.v = 0; } }
  function toggleView() { P.view = P.view === 'fp' ? 'chase' : 'fp'; chaseInit = false; toast(P.view === 'fp' ? 'First person' : 'Chase view', 1.2); place(0); return P.view; }
  /** the hold-E skip: the train fades to its next stop (refused while the block ahead is occupied) */
  function skip() {
    const tr = P.trip; if (room || !live(tr) || P.tween || P.fade) return false;
    if (openStop(tr) && nextInPlay(tr, tr.atStop + 1) < 0) return false;
    const k = nextStopK(tr);
    if (k < 0) { toast('This train leaves the city after this stop'); return false; }
    // (the timetable refuses while the block ahead is occupied; test before the fade so the answer is immediate)
    if (tr.state !== 'run') { stats.refused++; toast('Held at a signal: the skip has to wait', 2); return false; }
    return startFade(() => {
      if (!live(tr)) return;
      if (svc.advance(tr)) { stats.skips++; place(0); }
      else { stats.refused++; toast('The block ahead is occupied: the skip has to wait', 2); }
    });
  }

  // ---- once per step, after svc.step
  function update(dt, events) {
    stepFade(dt);
    if (P.below && !P.fade) stepBelow();
    if (!P.trip && !P.fade) for (const G of FARE_LINES) {
      if (Math.abs(player.y - G.y) > 1.2) continue;
      const dx = player.x - G.x, dz = player.z - G.z;
      if (Math.abs(dx * G.ux + dz * G.uz) > G.hu || Math.abs(dz * G.ux - dx * G.uz) > G.hv) continue;
      if (!(P.card && P.card.station === G.key) && payFare()) { P.card = { station: G.key }; P.evading = false; toast('Tapped on: Hooroo card $0.50', 1.6); }
      break;
    }
    const tr = P.trip;
    if (tr) {
      if (!live(tr)) { leave('gone'); return; }
      if (!P.tween) place(0);
      if (room && !P.tween && P.mode !== 'in' && P.mode !== 'out' && (seatT += dt) >= 0.5) {   // (where along the train you are: for the others' copy of it, twice a second at most)
        seatT = 0; const b = seatNow();
        if (b !== seatSent) { seatSent = b; room.send(RAIL_OP.seat, tr.id, b); }
      }
      // the end of the line in play: off you get (the rest of it is beyond the map); Central: up to Ann Street
      const st = tr.atStop >= 0 ? tr.P.stops[tr.atStop] : null;
      if (st && P.mode !== 'out' && !P.fade && !P.tween && nextInPlay(tr, tr.atStop + 1) < 0 && tr.dwellT > 4 && tr.doors > 0.5) {
        if (P.forcedAt !== tr.atStop) { P.forcedAt = tr.atStop; stats.forced++; const go = firstBeyond(tr.T.family, tr.to); toast(st.hidden ? `${stName(st.station)}: this train leaves the city here` : tr.to === stName(st.station) ? 'This train terminates here: everybody off' : go ? `This train goes on to ${go} and ${tr.to}, beyond the city: everybody off` : 'This train leaves the city: everybody off', 3); }
        if (P.mode === 'seat') standUp();
        // (nobody's left on a train that goes off the map: their door opens for them, and past the last moment they walk off anyway)
        const M = myDoor();
        if (st.hidden || leaf(tr, M.k, M.d) > 0.5 || closeIn(tr) < 2) alight(); else pressDoor(tr, M.k, M.d);
      }
    }
    stepDoorway(dt);
    if (ownLines) lines.update(dt);
  }
  // ---- somebody in a doorway as it closes: it stops, goes back and tries again (src/rail/doors.js), and the last time it moves you out of its way. You on foot on any screen's
  // platform, and online whoever else is standing there (their bodies are on every screen, so every screen's door does the same); a train never waits, it runs to the room's clock
  const _bodies = [];
  function atDoors(tr, st, x, y, z, pushMe, closing) {
    pathAt(tr.T, tr.s - LT / 2, _p); if (hyp(_p.x - x, _p.z - z) > LT / 2 + 3) return false;
    for (let k = 0; k < NC; k++) for (let d = 0; d < 2; d++) {
      doorPoint(tr.T, tr.s, cars, k, d, tr.doorSide || st.side, ngr, _d);
      const e = hyp(_d.x - x, _d.z - z);
      if (e >= RIDE.boardR || Math.abs(_d.y - y) > 1.4) continue;
      if (!closing) continue;                                     // (a door opens for its button, not for someone walking up: pressDoor)
      if (e >= RIDE.doorWay) continue;
      if (doorBlock(tr, k, d)) { stats.doorBlocks = (stats.doorBlocks || 0) + 1; ctx.onDoorBlock?.(tr, k, d, _d.x, _d.z); if (pushMe) toast('Stand clear of the doors', 1.6); }
      if (pushMe) P.pushAt = { nx: _d.nx, nz: _d.nz };
      return true;
    }
    return false;
  }
  function stepDoorway(dt) {
    P.pushAt = null;
    for (const tr of svc.trips) {
      if (!tr.started || tr.atStop < 0) continue;
      const dw = tr.dwell[tr.atStop], t = tr.dwellT, c = dw - TT.doorsClose;
      if (t < DOORT.release || t > dw - DOORT.lock) continue;
      const st = tr.P.stops[tr.atStop]; if (st.hidden) continue;
      const closing = t >= c;
      if (onFoot()) atDoors(tr, st, player.x, player.y, player.z, true, closing);
      if (room?.bodies) { _bodies.length = 0; room.bodies(_bodies); for (let i = 0; i + 2 < _bodies.length; i += 3) atDoors(tr, st, _bodies[i], _bodies[i + 1], _bodies[i + 2], false, closing); }
    }
    // (at the very last the door moves you back onto the platform: never shut in it)
    if (P.pushAt) { player.x += P.pushAt.nx * RIDE.doorPush * dt; player.z += P.pushAt.nz * RIDE.doorPush * dt; }
  }

  // ---- E
  function interact() {
    const repeat = P.eWas && !!keys.KeyE;      // (the key held down: its repeats)
    if (P.fade) return true;
    if (P.trip) {
      if (repeat || P.tween) return true;
      if (openStop(P.trip) && closeIn(P.trip) > 0.6 && !(P.mode === 'stand' && seatNotDoor())) {
        const tr = P.trip, st = openStop(tr);
        if (st.hidden) return alight() || true;
        const M = myDoor(), l = leaf(tr, M.k, M.d);
        if (l > 0.5) return alight() || true;
        if (canPress(tr, M.k, M.d)) { if (M.far > RIDE.pressR || P.mode === 'seat') return toDoor(tr); pressDoor(tr, M.k, M.d); return true; }
        return true;                                                       // (opening, or too late: you stay on, the next stop's the next chance)
      }
      if (touch && touchSkips()) { skip(); return true; }        // (a phone: the Use button is the skip - seated, or no seat at hand)
      if (P.mode === 'seat') { standUp(); return true; }
      const S = nearSeat(); if (S) { sit(S); return true; }
      if (!room) toast('Hold E to skip to the next stop', 1.6);
      return true;
    }
    if (repeat || !onFoot()) return false;
    if (P.below) { P.below = null; toast('Back up to the street', 1.4); return true; }
    const D = nearestDoor(player.x, player.y, player.z, RIDE.boardR, true);
    if (D && closeIn(D.tr) > 1.2 && leaf(D.tr, D.k, D.d) > 0.5) return board(D);
    if (D && canPress(D.tr, D.k, D.d)) return pressDoor(D.tr, D.k, D.d);
    if (D && closeIn(D.tr) > 1.2 && (leaf(D.tr, D.k, D.d) > 0.01 || pressedAt(D.tr, D.k, D.d) != null)) return true;   // (it's opening)
    const T = nearAccess(player.x, player.z, 'tops', RIDE.accessR);
    if (T && Math.abs(player.y - T.p.y) < 1.5) return downToStreet(T);
    const G = nearAccess(player.x, player.z, 'gates', RIDE.gateR);
    if (G && Math.abs(player.y - G.p.y) < 1.5) return throughGates(G, false);
    return false;
  }
  /** a phone, aboard: is E the skip? (seated, or no seat at hand; not where the train leaves the city) */
  function touchSkips() {
    const tr = P.trip; if (room || !live(tr) || P.tween || P.fade) return false;
    if (tr.atStop >= 0 && IN_PLAY.has(tr.P.stops[tr.atStop].station)) return false;   // (standing at a stop: off here, or wait - a tap must not carry you past it)
    if (nextStopK(tr) < 0) return false;
    return P.mode === 'seat' || !nearSeat();
  }
  function prompt() {
    if (P.fade || P.tween) return null;
    if (P.trip) {
      const tr = P.trip, st = openStop(tr);
      if (st && closeIn(tr) > 0.6 && !(P.mode === 'stand' && seatNotDoor())) {
        if (st.hidden) return `E — step off at ${stName(st.station)}`;
        const M = myDoor(), l = leaf(tr, M.k, M.d);
        if (l > 0.5) return `E — step off at ${stName(st.station)}`;
        if (canPress(tr, M.k, M.d)) return M.far > RIDE.pressR || P.mode === 'seat' ? `E — go to the door for ${stName(st.station)}` : `E — press the door button for ${stName(st.station)}`;
        if ((l > 0.01 || pressedAt(tr, M.k, M.d) != null) && closeIn(tr) > 1.2) return `The door is opening: ${stName(st.station)}`;
        return null;
      }
      if (touch && touchSkips()) return P.mode === 'seat' ? 'E — skip to the next stop · stick forward: stand up' : 'E — skip to the next stop';
      if (P.mode === 'seat') return 'E — stand up';
      if (nearSeat()) return 'E — sit down';
      return null;
    }
    if (!onFoot()) return null;
    if (P.below) { const B = P.below; return `Waiting for the ${hhmm(B.hour)} to ${B.to} (Platform ${B.platform}) · E — back up to the street`; }
    const D = nearestDoor(player.x, player.y, player.z, RIDE.boardR, true);
    if (D && (canPress(D.tr, D.k, D.d) || (closeIn(D.tr) > 1.2 && (leaf(D.tr, D.k, D.d) > 0.01 || pressedAt(D.tr, D.k, D.d) != null)))) {
      const tr = D.tr, k = tr.atStop, nk = nextInPlay(tr, k + 1), l = leaf(tr, D.k, D.d);
      const via = nk >= 0 ? ` via ${stName(tr.P.stops[nk].station)}` : '';
      if (l <= 0.5) return `${canPress(tr, D.k, D.d) ? 'E — press the door button' : 'The door is opening'}: the ${hhmm(depHour(tr, k))} to ${tr.to}${via}`;
      return `E — board the ${hhmm(depHour(tr, k))} to ${tr.to}${via} (doors close at ${hhmm(svc.hourAt ? svc.hourAt(svc.now + closeIn(tr)) : depHour(tr, k))})`;
    }
    const T = nearAccess(player.x, player.z, 'tops', RIDE.accessR);
    if (T && Math.abs(player.y - T.p.y) < 1.5) return T.p.kind === 'lift' ? 'E — take the lift down to the street' : T.p.kind === 'escalator' ? 'E — down the escalator to the street' : 'E — down the stairs to the street';
    const G = nearAccess(player.x, player.z, 'gates', RIDE.gateR);
    if (G && Math.abs(player.y - G.p.y) < 1.5) {
      const key = G.A.st.key, b = nextFrom(key), nt = b ? ` (next train ${hhmm(b.hour)} to ${b.to}, ${gameIn(b.in)})` : '';
      if (!(P.card && P.card.station === key)) return `E — tap on at ${stName(key)}: Hooroo card $${RIDE.fare.toFixed(2)} · Space — jump the gates`;
      return key === 'central' ? `E — down to the platforms${nt}` : `E — through to the platforms${nt}`;
    }
    return null;
  }
  function hud() {
    if (P.below) {
      const B = P.below, tr = B.trip, inS = live2(tr, B.id) ? tr.arr[B.k] + tr.D - svc.now : 0;
      return { title: `Central · Platform ${B.platform}`, next: `The ${hhmm(B.hour)} to ${B.to} · ${gameIn(inS)}`, help: 'E: back up to the street', station: 'central', inS };
    }
    const tr = P.trip; if (!live(tr)) return null;
    const title = `To ${tr.to}`, help = room ? (touch ? 'Bananaland Rail · eye: view' : 'Bananaland Rail · C: chase view') : touch ? 'Bananaland Rail · E: skip · eye: view' : 'Bananaland Rail · hold E: skip to the next stop · C: chase view';
    const st = tr.atStop >= 0 ? tr.P.stops[tr.atStop] : null;
    if (st) {
      const c = closeIn(tr), what = tr.dwellT < TT.doorsOpenAfter + TT.doorsMove && tr.doors < 0.99 ? 'doors opening' : c > 0 ? `doors close at ${hhmm(svc.hourAt ? svc.hourAt(svc.now + c) : depHour(tr, tr.atStop))}` : 'departing';
      return { title, next: `${stName(st.station)} · ${what}`, help, station: st.station, inS: 0 };
    }
    const k = nextStopK(tr);
    if (k < 0) { const go = firstBeyond(tr.T.family, tr.to); return { title, next: go ? `Next stop: ${go}, beyond the city` : 'Next stop: beyond the city', help, station: null, inS: 0 }; }
    const inS = tr.arr[k] + tr.D - svc.now;
    return { title, next: `Next stop: ${stName(tr.P.stops[k].station)} · ${hhmm(svc.hourAt ? svc.hourAt(svc.now + Math.max(0, inS)) : 12)} (${gameIn(inS)})`, help, station: tr.P.stops[k].station, inS };
  }

  // ---- the camera
  function updateCamInfo() {
    const tr = P.trip; if (!live(tr)) return null;
    const seated = P.mode === 'seat';
    eye.x = player.x; eye.z = player.z; eye.y = player.y + (seated ? RIDE.seatEye : RIDE.eye);
    camOut.view = P.view;
    const p = cam.pitch || 0, fx = Math.sin(cam.yaw), fz = Math.cos(cam.yaw);
    if (P.view === 'fp') {
      camOut.extra = 0; camOut.lift = 0; at.x = eye.x; at.y = eye.y; at.z = eye.z;
      look.x = eye.x + fx * Math.cos(p) * 10; look.y = eye.y - Math.sin(p) * 10; look.z = eye.z + fz * Math.cos(p) * 10;
    } else {
      const k = carOf(seated && P.seat ? carFront[P.seat.k] + P.seat.u : P.u);
      poseCar(tr.T, tr.s - carFront[k], cars[k], _c);
      camOut.extra = RIDE.chaseBack; camOut.lift = RIDE.chaseUp;
      look.x = _c.x; look.y = _c.y + 2.2; look.z = _c.z;
      at.x = _c.x - fx * RIDE.chaseBack; at.z = _c.z - fz * RIDE.chaseBack; at.y = _c.y + RIDE.chaseUp;
      // (in a bore, or by its mouth: on the track behind your car, under the crown - a straight line back from the car left the bore on
      //  every curve and showed the tube from outside, black, for half a minute between Roma St and South Brisbane: 2026-11-09)
      const sB = tr.s - carFront[k] - cars[k].len / 2 - RIDE.boreBack, cb = ctx.boreCeil ? ctx.boreCeil(tr, sB) : Infinity;
      if (cb < Infinity) { pathAt(tr.T, sB, _cb); at.x = _cb.x; at.z = _cb.z; at.y = Math.min(_cb.y + RIDE.chaseUp, cb); }
    }
    return camOut;
  }
  const _cs = { x: 0, y: 0, z: 0 }, _cb = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  function camera(dt = 0) {
    const C = updateCamInfo(), c = ctx.camera; if (!C || !c) return false;
    if (C.view === 'chase') {
      // (ctx.viewBlocked: a wall, a roof - the chase view pulls in toward the train rather than sit inside a station's
      //  canopy or a building beside the line; in at once, out again eased)
      // (2026-11-08: by a mouth and in the bore it keeps under the crown, over the roof - ctx.camCeil, src/rail/tunnel.js; pulled in, it
      //  stops while it's still over the roof of the car behind yours: it was pulled down inside that car, and the owner saw its walls from within)
      let ax = C.at.x, ay = C.at.y, az = C.at.z;
      const ceil = ctx.camCeil ? ctx.camCeil(P.trip, ax, az) : Infinity; if (ay > ceil) ay = ceil;
      let tx = ax, ty = ay, tz = az, cut = false;
      if (ctx.viewBlocked) {
        const dx = ax - C.look.x, dy = ay - C.look.y, dz = az - C.look.z, L = Math.hypot(dx, dy, dz) || 1;
        const over = C.look.y - 2.2 + ngr.roof + 0.3, dMin = dy > 0.05 ? Math.min(L, Math.max(2, L * (over - C.look.y) / dy)) : 2;
        for (let d = 3; d <= L; d += 0.6) {
          const x = C.look.x + dx * d / L, y = C.look.y + dy * d / L, z = C.look.z + dz * d / L;
          if (ctx.viewBlocked(x, y, z)) { const b = Math.max(dMin, d - 0.8); tx = C.look.x + dx * b / L; ty = C.look.y + dy * b / L; tz = C.look.z + dz * b / L; cut = true; break; }
        }
      }
      const k = chaseInit && dt > 0 && !(cut && hyp(tx - C.look.x, tz - C.look.z) < hyp(_cs.x - C.look.x, _cs.z - C.look.z)) ? 1 - Math.exp(-dt * 6) : 1; chaseInit = true;
      _cs.x += (tx - _cs.x) * k; _cs.y += (ty - _cs.y) * k; _cs.z += (tz - _cs.z) * k;
      c.position.set(_cs.x, _cs.y, _cs.z);
    } else c.position.set(C.eye.x, C.eye.y, C.eye.z);
    // (held low - in a bore, under a deck - it looks along over the roof, not down at it)
    c.lookAt?.(C.look.x, C.view === 'chase' && C.at.y - _cs.y > 0.3 ? Math.max(C.look.y, _cs.y - 0.6) : C.look.y, C.look.z);
    return true;
  }

  // ---- tests / debug
  /** put you on the platform beside door (car, door) of a standing trip, ready to press E */
  function debugBoard(tr, car = 2, door = 0) {
    const st = openStop(tr) || tr.P.stops[tr.atStop];
    doorPoint(tr.T, tr.s, cars, car, door, tr.doorSide || st.side, ngr, _d);
    doorPress(tr, car, door, true);
    player.x = _d.x + _d.nx * 1.2; player.z = _d.z + _d.nz * 1.2; player.y = W?.groundY ? W.groundY(player.x, player.z) : st.y;
    return { x: player.x, y: player.y, z: player.z };
  }
  function state() {
    return { mode: P.mode, trip: P.trip ? P.id : null, u: +P.u.toFixed(2), v: +P.v.toFixed(2), view: P.view, seat: P.seat ? { k: P.seat.k, u: P.seat.u, v: P.seat.v } : null,
      fade: P.fade ? P.fade.phase : null, below: P.below ? { trip: P.below.id, platform: P.below.platform } : null, card: P.card ? P.card.station : null, evading: P.evading, stats: { ...stats } };
  }
  function dispose() {
    if (P.trip) leave('dispose');
    if (P.fade) { P.fade = null; ctx.fade?.(0); }
    P.below = null; P.held = null;
    access.clear();
  }
  ctx.scope?.defer?.(dispose);

  return {
    playerUpdate, update, interact, prompt, hud, camera, skip, toggleView, aboard: () => (live(P.trip) ? P.trip : null),
    get camInfo() { return updateCamInfo(); },
    get busy() { return !!(P.trip || P.fade || P.tween); },
    debugBoard, state, stats, P, lines, dispose,
    /** which car you are in, where you are in it (-1: not aboard) */
    carNow: () => (P.trip && live(P.trip) ? carOf(P.mode === 'seat' && P.seat ? carFront[P.seat.k] + P.seat.u : P.u) : -1),
    pressDoor,
    _test: { trainPoint, inside, nearestDoor, seats, carFront, walks },
  };
}
