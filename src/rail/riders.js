// The people on a city train (2026-11-05; 2026-11-07: real bodies, src/rail/peopledraw.js): only in the cars you can see into: the one you're in and its neighbours, or the car at the door you're standing by. Who sits where,
// who stands by the doors, who gets on and off at which stop is worked out from the trip's id and the time (src/rail/passengers.js), with no state and nothing sent: online, every screen has the same people in the same
// seats, as it has the same train.
//   const R = createRiders({ cars, Q, svc, lookOf })
//   R.show(trip, mask)          which cars of which trip to fill (bit k: car k), once a step
//   R.collect(D, cam, held, at, bodies) each frame, all of them to src/rail/peopledraw.js; held(trip, k, u, v): a player's in that seat (src/rail/ride.js); at: the frame's own moment;
//                               bodies [x, y, z...]: who they step round (you, aboard: src/rail/index.js), as src/rail/stationflow.js's people do
//   R.taken(trip, k, seatIndex) is that seat somebody's? (the ride won't sit you on them)
//   R.eachNear(x, z, r, fn)     who is in reach of a blow
import { poseCar } from './net.js';
import { PAX, hash3 } from './passengers.js';
import { ACT } from './peopledraw.js';
import { crackAt, crackId, crackLook, CRACK, CRACK_NOW, CRACK_PLACE, ACT_CRACK } from './crackhead.js';

export const RIDERS = Object.freeze({ seatLift: 0.02, seatBack: 0.03, benchIn: 0.0 });
export const personId = (tid, k, i, stand) => tid * 4096 + (k * 2 + (stand ? 1 : 0)) * 128 + i;

export function createRiders({ cars, Q, svc, lookOf }) {
  const NC = cars.length, seats = Q.seats, stands = Q.stands;
  const carFrontOf = new Float64Array(NC + 1); for (let k = 0; k < NC; k++) carFrontOf[k + 1] = carFrontOf[k] + cars[k].len;
  let trip = null, mask = 0;
  const _c = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sFront: 0, sRear: 0, hidden: false, draw: false, clip: null };
  const _o = { x: 0, y: 0, z: 0 }, _s = { st: 0, w: 0, L: 0, door: 0, sinceSat: 0 };
  function place(C, car, u, v, out) {
    const a = (car.bogies[0] + car.bogies[1]) / 2 - u, fx = Math.sin(C.yaw), fz = Math.cos(C.yaw), lx = fz, lz = -fx;
    out.x = C.x + fx * a + lx * v; out.z = C.z + fz * a + lz * v; out.y = C.y + a * Math.tan(C.pitch);
    return out;
  }
  // the seats in pairs: whoever sits next to someone they might be with (the same row, the same side, both there): the same on every screen
  const mateOf = (tr, k, i, S) => { const s = S[i]; for (const j of [i - 1, i + 1]) { const q = S[j]; if (q && Math.abs(q.u - s.u) < 0.05 && Math.sign(q.v) === Math.sign(s.v) && Q.occupied(tr, k, j, false)) return hash3(tr.id, k * 31 + Math.min(i, j), 71) < 0.3 ? j : -1; } return -1; };
  // (a body in the way: walking, they pass it sideways across the car; standing, a step away - eased with the distance, nothing kept)
  let bodies = null;
  function round(o, h, walking) {
    if (!bodies) return;
    for (let b = 0; b + 2 < bodies.length; b += 3) {
      const ex = o.x - bodies[b], ez = o.z - bodies[b + 2], e = Math.hypot(ex, ez);
      if (e >= 0.8 || Math.abs(o.y - bodies[b + 1]) > 1.4) continue;
      const u = 1 - e / 0.8, k = 0.55 * u * u * (3 - 2 * u);
      if (walking) { const fx = Math.sin(h), fz = Math.cos(h); let side = Math.max(-1, Math.min(1, (fz * ex - fx * ez) / 0.12)); if (Math.abs(side) < 0.25) side = 1; o.x += fz * side * k; o.z -= fx * side * k; }
      else { o.x += (e > 0.001 ? ex / e : 1) * k; o.z += (e > 0.001 ? ez / e : 0) * k; }
    }
  }
  function collect(D, cam, held, at, bod) {
    const tr = trip; bodies = bod && bod.length ? bod : null;
    if (!tr || !tr.live || !mask || !tr.T) return;
    const floor = 1.12, now = svc.now, ahead = at !== undefined && Math.abs(at - now) < 0.5 ? at - now : 0;
    for (let k = 0; k < NC; k++) {
      if (!((mask >> k) & 1)) continue;
      const car = cars[k];
      poseCar(tr.T, tr.s - carFrontOf[k], car, _c);
      const S = seats[k];
      for (let i = 0; i < S.length; i++) {
        Q.state(tr, k, i, false, now, _s, ahead);
        if (!_s.st) continue;
        const s = S[i], id = personId(tr.id, k, i, false), head = s.side ? _c.yaw + (s.side > 0 ? Math.PI / 2 : -Math.PI / 2) : _c.yaw + (s.face > 0 ? 0 : Math.PI);
        if (_s.st === 1) {
          // on the seat: back against the back of it (src/rail/seating.js: u back from the car's front; a seat facing the car's front has its back further back). Seats a player's in: they stand in the aisle beside it
          const u = s.side ? s.u : s.u - s.face * RIDERS.seatBack, v = s.side ? s.v + s.side * RIDERS.benchIn : s.v;
          if (held && held(tr, k, s.u, s.v)) { place(_c, car, s.u, Math.sign(s.v) * 0.3, _o); D.add(id, _o.x, _o.y + floor, _o.z, head, lookOf(tr, id), 'Idle', ((now * 0.5 + hash3(id % 65536, 3)) % 1), null, 0, 0, 0, 'walk', ACT.hold, 0, 0); continue; }
          place(_c, car, u, v, _o);
          const wB = _s.sinceSat < 0.3 ? 1 - _s.sinceSat / 0.3 : 0;
          const mate = mateOf(tr, k, i, S);
          // (the window's on this side: their head turns towards it; talking to a mate, towards them)
          const side = mate >= 0 ? (S[mate].v > s.v ? (s.face >= 0 ? 1 : -1) : (s.face >= 0 ? -1 : 1)) * (s.side ? 0 : 1) : s.side ? 0 : (s.v > 0 ? (s.face >= 0 ? 1 : -1) : (s.face >= 0 ? -1 : 1));
          D.add(id, _o.x, _o.y + floor + RIDERS.seatLift, _o.z, head, lookOf(tr, id), 'Sit', ((now * 0.5 + hash3(id % 65536, 3)) % 1), wB > 0 ? 'Walk' : null, 0.2, wB, 0, 'sit', mate >= 0 ? ACT.chat : 0, 0, side);
        } else moving(D, tr, k, car, i, false, id, s.u, s.v, floor, head);
      }
      const P = stands[k];
      for (let i = 0; i < P.length; i++) {
        Q.state(tr, k, i, true, now, _s, ahead);
        if (!_s.st) continue;
        const id = personId(tr.id, k, i, true);
        if (_s.st === 1) {
          place(_c, car, P[i][0], P[i][1], _o);
          // (the rail's at the side: they face in or along the car, the same on every screen)
          const h = _c.yaw + (P[i][1] > 0 ? -Math.PI / 2 : Math.PI / 2) + (hash3(id % 65536, 9) - 0.5) * 1.4;
          _o.y += floor; round(_o, h, false); _o.y -= floor;
          D.add(id, _o.x, _o.y + floor, _o.z, h, lookOf(tr, id), 'Idle', ((now * 0.5 + hash3(id % 65536, 4)) % 1), null, 0, 0, 0, 'walk', 9, 0, 0);
        } else moving(D, tr, k, car, i, true, id, P[i][0], P[i][1], floor, 0);
      }
    }
    crack(D, tr, now + ahead, floor);
  }
  // the train's crackhead (src/rail/crackhead.js): up and down the aisle, in whichever car he's got to - drawn when that car is
  const _ck = { u: 0, v: 0, dir: 1, walking: false, hold: false, bit: '', bitAt: 0, slot: 0, sit: false, sface: 0, fu: NaN, fv: NaN, speed: 0 }, LT = carFrontOf[NC], _f = { x: 0, y: 0, z: 0 };
  function crack(D, tr, t, floor) {
    // (where this screen has him and what he's at: the car you're in - src/rail/index.js crackPlace; without it, the whole train's walk)
    if (CRACK_PLACE.trip === tr.id) Object.assign(_ck, CRACK_PLACE); else { crackAt(tr, t, LT, _ck); _ck.sit = false; _ck.fu = NaN; }
    let k = 0; while (k < NC - 1 && carFrontOf[k + 1] <= _ck.u) k++;
    if (!((mask >> k) & 1)) return;
    const car = cars[k], id = crackId(tr);
    poseCar(tr.T, tr.s - carFrontOf[k], car, _c);
    place(_c, car, _ck.u - carFrontOf[k], _ck.v, _o);
    // (heading: his seat's way; at someone - you, a passenger - facing them; walking, along the car; else across it)
    let h;
    if (_ck.sit) h = _c.yaw + _ck.sface;
    else if (_ck.fu === _ck.fu) { place(_c, car, _ck.fu - carFrontOf[k], _ck.fv, _f); h = Math.atan2(_f.x - _o.x, _f.z - _o.z); }
    else h = _ck.walking ? _c.yaw + (_ck.dir > 0 ? Math.PI : 0) : _c.yaw + (_ck.slot & 1 ? Math.PI / 2 : -Math.PI / 2);
    if (!_ck.sit) { _o.y += floor; round(_o, h, _ck.walking); _o.y -= floor; }
    let info = CRACK_NOW.get(id); if (!info) { if (CRACK_NOW.size > 8) CRACK_NOW.clear(); CRACK_NOW.set(id, info = { bit: '', bitAt: 0, hold: false, x: 0, z: 0, y: 0, sit: false }); }
    info.bit = _ck.bit; info.bitAt = _ck.bitAt; info.hold = _ck.hold; info.sit = _ck.sit; info.x = _o.x; info.z = _o.z; info.y = _o.y + floor;
    if (_ck.sit) D.add(id, _o.x, _o.y + floor + RIDERS.seatLift, _o.z, h, crackLook(tr), 'Sit', ((t * 0.5) % 1), null, 0, 0, 0, 'sit', ACT_CRACK, 0, 0);
    else D.add(id, _o.x, _o.y + floor, _o.z, h, crackLook(tr), _ck.walking ? 'Walk' : 'Idle', _ck.walking ? ((_ck.u / 1.08) % 1 + 1) % 1 : ((t * 0.5) % 1), null, 0, 0,
      _ck.walking ? (_ck.speed || CRACK.walk) : 0, 'walk', ACT_CRACK, 0, 0);
  }
  // from their place across to the aisle, along it, out through the door (st 3); or the other way (st 2: w counts from the door)
  function moving(D, tr, k, car, i, stand, id, su, sv, floor) {
    const ud = car.doors[_s.door], side = tr.doorSide === 'L' ? 1 : -1, g = _s.st === 3 ? _s.w : _s.L - _s.w;
    const L1 = Math.abs(sv), L2 = Math.abs(su - ud);
    let u = su, v = sv, hh;
    const uDir = Math.sign(ud - su) || 1;
    if (g < L1) { v = sv * (1 - g / (L1 || 1)); hh = _c.yaw + (sv > 0 ? -Math.PI / 2 : Math.PI / 2); }
    else if (g < L1 + L2) { v = 0; u = su + uDir * (g - L1); hh = _c.yaw + (uDir > 0 ? Math.PI : 0); }
    else { u = ud; v = side * (g - L1 - L2); hh = _c.yaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2); }
    if (_s.st === 2) hh += Math.PI;
    place(_c, car, u, v, _o);
    _o.y += floor; round(_o, hh, true); _o.y -= floor;
    D.add(id, _o.x, _o.y + floor, _o.z, hh, lookOf(tr, id), 'Walk', ((_s.w / 1.08 + (id % 97) / 97) % 1), null, 0, 0, PAX.walk, 'walk', 0, 0, 0);
  }
  return {
    show(tr, m) { trip = tr; mask = m; },
    collect,
    taken: (tr, k, i) => Q.state(tr, k, i, false, svc.now, _s).st !== 0,
    eachNear(x, z, r, fn) {
      const tr = trip; if (!tr || !tr.live || !mask) return;
      for (let k = 0; k < NC; k++) {
        if (!((mask >> k) & 1)) continue;
        const car = cars[k]; poseCar(tr.T, tr.s - carFrontOf[k], car, _c);
        const S = seats[k];
        for (let i = 0; i < S.length; i++) { if (Q.state(tr, k, i, false, svc.now, _s).st !== 1) continue; place(_c, car, S[i].u, S[i].v, _o); if (Math.hypot(_o.x - x, _o.z - z) <= r) fn(personId(tr.id, k, i, false), _o.x, _o.y + 1.12, _o.z, lookOf(tr, personId(tr.id, k, i, false))); }
      }
    },
    dispose() { trip = null; mask = 0; },
    seats, stands, _test: { seats, stands },
  };
}
