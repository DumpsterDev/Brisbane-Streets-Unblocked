// Who is on a city train, and when they get on and off (2026-11-07). Pure, no three.js: from the trip's key, the stop and how long the train has stood, so online every screen has the same people in the
// same seats, through the same doors, at the same moments, and nothing is sent (vehicle:city_train, character:station_people in src/sim/netkinds.js). The same person is on the platform (src/rail/stationflow.js)
// and in the seat (src/rail/riders.js): `plan` is what ties the two together, one door at a time and one person at a time, those getting off first.
//   const Q = createPassengers(cars)             (a door that opens on a wall or past the platform's end is left alone: src/rail/peopledoors.js)
//   Q.plan(tr, j, k)                             car k at stop j -> { doors: [bool, bool], off: [Mover], on: [Mover], full } (cached; a Mover: { i, stand, door, t (s into the stop it passes the door), ord })
//   Q.state(tr, k, i, stand, now, out, ahead)    (ahead: s the frame is past the service's last step) -> out { st: 0 nobody | 1 in their place | 2 walking in | 3 walking out, w (m along their way from their place: 3; from the door: 2), L (the way's length), door, clipT }
//   Q.movers(tr, j, k, door)                     does anyone use this door at this stop? (src/rail/doors.js)
//   occupancy(tr) -> { seat, stand, crush }      by the trip's own hour: the same on every screen, and it can't change under anyone's feet mid-trip
import { seatsOf, standOf } from './seating.js';
import { doorTimes, riderOpenAt, recycling, DOORT } from './doors.js';
import { NO_WAY } from './peopledoors.js';

export const hash3 = (a, b, c = 0) => { let h = Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663) ^ Math.imul(c | 0, 83492791); h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
export const PAX = Object.freeze({
  gap: 0.95,        // s between two people through one door
  bothDoors: 7,     // more movers than this in a car: both its doors
  step: 1.4,        // s after a door starts to open that the first one goes through it
  walk: 1.25,       // m/s along the aisle
  sill: 1.3,        // m from the aisle's middle to the platform, through a door
});
// (the real trains: a peak train has every seat and people standing by the doors; about one peak train in three is packed. Off-peak about a third of the seats; late at night a few)
export function occupancy(tr) {
  const h = tr.hour ?? 12;
  if (tr.peak) return hash3(tr.id, 7, 77) < 0.3 ? { seat: 0.97, stand: 0.95, crush: true } : { seat: 0.8, stand: 0.55, crush: false };
  if (h >= 9 && h < 15.5) return { seat: 0.42, stand: 0.08, crush: false };
  if (h >= 15.5 && h < 19) return { seat: 0.48, stand: 0.12, crush: false };
  if (h >= 19 && h < 22) return { seat: 0.26, stand: 0, crush: false };
  if (h >= 5 && h < 9) return { seat: 0.3, stand: 0, crush: false };
  return { seat: 0.13, stand: 0, crush: false };
}
const MAX_PLANS = 256;
const usable = (tid, j, k, d) => !NO_WAY[tid + '/' + j]?.includes(k * 2 + d);
export function createPassengers(cars) {
  const NC = cars.length, seats = cars.map((c, k) => seatsOf(k, cars)), stands = cars.map((c, k) => standOf(k, cars));
  const plans = new Map();
  const carUsable = (tr, j, k) => !tr.T || usable(tr.T.id, j, k, 0) || usable(tr.T.id, j, k, 1);
  /** the stops this rider rides between: a got on (below 0: before the map), b gets off (nStops: stays on past the map) */
  function legs(tr, k, i, stand, out) {
    const n = tr.nStops || 1, salt = stand ? 7 : 3, h1 = hash3(tr.id, k * 97 + i, salt), h2 = hash3(tr.id, k * 97 + i, salt + 1);
    let a = Math.floor(h1 * Math.max(1, n * 0.72)) - (h1 < 0.45 ? 1 : 0);
    let b = a + 1 + Math.floor(h2 * Math.max(1, n - a));
    if (a >= 0 && (a >= n || !carUsable(tr, a, k))) a = -1;     // (no way off the platform at this car here: they were on already)
    if (b < n && !carUsable(tr, b, k)) b = n;
    out.a = a; out.b = b;
    return out;
  }
  const occupied = (tr, k, i, stand) => { const o = occupancy(tr); return hash3(tr.id, k * 97 + i, stand ? 5 : 1) <= (stand ? o.stand : o.seat); };
  const _l = { a: 0, b: 0 };
  function placeOf(k, i, stand) { const q = stand ? stands[k][i] : seats[k][i]; return stand ? { u: q[0], v: q[1] } : q; }
  /** the way along the car from someone's place to door d: across to the aisle, along it, out to the sill */
  function wayLen(k, i, stand, d) { const q = placeOf(k, i, stand); return Math.abs(q.v) + Math.abs(q.u - cars[k].doors[d]) + PAX.sill; }
  function plan(tr, j, k) {
    const key = tr.id * 8192 + j * 16 + k;
    let P = plans.get(key);
    if (P) return P;
    const off = [], on = [];
    for (const stand of [false, true]) {
      const L = stand ? stands[k] : seats[k];
      for (let i = 0; i < L.length; i++) {
        if (!occupied(tr, k, i, stand)) continue;
        legs(tr, k, i, stand, _l);
        if (_l.b === j) off.push({ i, stand, door: 0, t: 0, ord: 0 });
        else if (_l.a === j) on.push({ i, stand, door: 0, t: 0, ord: 0 });
      }
    }
    const T = tr.T?.id, ok0 = !T || usable(T, j, k, 0), ok1 = !T || usable(T, j, k, 1), movers = off.length + on.length;
    const first = hash3(tr.id, j, k * 7 + 3) < 0.5 ? 0 : 1;
    const doors = [false, false];
    if (movers) {
      if (movers > PAX.bothDoors && ok0 && ok1) doors[0] = doors[1] = true;
      else if (first === 0 ? ok0 : !ok1) doors[0] = true;
      else doors[1] = true;
    }
    P = { doors, off, on, full: false, j, k };
    if (movers && tr.dwell) {
      const dw = tr.dwell[j], Tm = doorTimes(dw), last = Tm.warn - 0.8;
      const near = (m) => { const q = placeOf(k, m.i, m.stand); return doors[0] && doors[1] ? (Math.abs(q.u - cars[k].doors[0]) <= Math.abs(q.u - cars[k].doors[1]) ? 0 : 1) : doors[0] ? 0 : 1; };
      for (const m of off) m.door = near(m);
      for (const m of on) m.door = near(m);
      // the door someone holds at this stop (src/rail/doors.js recycling, about one stop in five): this is who: the last of them, running for it. It stops on them as it closes and goes round
      const held = recycling(tr, j);
      let late = null;
      if (held && held.car === k && on.length && (!T || usable(T, j, k, held.door))) { doors[held.door] = true; late = on[on.length - 1]; late.door = held.door; late.late = true; }
      for (const d of [0, 1]) {
        if (!doors[d]) continue;
        const base = riderOpenAt(tr, j, k, d, Tm) + PAX.step;
        const O = off.filter(m => m.door === d).sort((a, b) => wayLen(k, a.i, a.stand, d) - wayLen(k, b.i, b.stand, d) || a.i - b.i);
        // (off first; the gap shrinks a little if there are more of them than the stop has time for)
        const gap = O.length ? Math.min(PAX.gap, (last - base) / O.length) : PAX.gap;
        O.forEach((m, n) => { m.ord = n; m.t = base + n * gap; });
        // on after them, furthest seat first; whoever can't get on before the warning stays on the platform: the next one
        const I = on.filter(m => m.door === d && !m.late).sort((a, b) => wayLen(k, b.i, b.stand, d) - wayLen(k, a.i, a.stand, d) || a.i - b.i);
        const start = base + O.length * gap;
        I.forEach((m, n) => { m.ord = n; m.t = start + n * PAX.gap; if (m.t > last) { m.left = true; P.full = true; } });
      }
      if (late) { late.t = Tm.close + DOORT.move * DOORT.recycleAt + 0.2; late.ord = 99; }
    } else for (const m of on) m.left = true;
    if (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value);
    plans.set(key, P);
    return P;
  }
  const leftBehind = (tr, a, k, i, stand) => { if (a < 0) return false; const P = plan(tr, a, k); for (const m of P.on) if (m.i === i && m.stand === stand) return !!m.left; return false; };
  /** this rider now; now: the service's clock */
  function state(tr, k, i, stand, now, out, ahead = 0) {
    out.st = 0; out.w = 0; out.L = 0; out.door = 0;
    if (!occupied(tr, k, i, stand)) return out;
    legs(tr, k, i, stand, _l);
    const a = _l.a, b = _l.b, at = tr.atStop;
    // the stop they're about to get off at, or standing at it
    const j = at >= 0 ? at : tr.k;
    if (leftBehind(tr, a, k, i, stand)) return out;
    if (at >= 0 && a === at) {
      const P = plan(tr, at, k); let m = null; for (const q of P.on) if (q.i === i && q.stand === stand) { m = q; break; }
      if (!m) return out;
      const t = tr.dwellT + ahead - m.t; if (t < 0) return out;
      const L = wayLen(k, i, stand, m.door), w = t * PAX.walk;
      if (w >= L) { out.st = 1; out.sinceSat = (w - L) / PAX.walk; return out; }
      out.st = 2; out.w = w; out.L = L; out.door = m.door; return out;
    }
    if (a >= (at >= 0 ? at : tr.k)) return out;                          // (not on yet)
    if (b > j || b >= tr.nStops) { out.st = 1; out.sinceSat = 9; return out; }
    if (b < j) return out;                                               // (got off already)
    const P = plan(tr, b, k); let m = null; for (const q of P.off) if (q.i === i && q.stand === stand) { m = q; break; }
    if (!m) { out.st = 1; out.sinceSat = 9; return out; }
    // (s into the stop: before the train has stopped, how long till it does)
    const rel = at >= 0 ? tr.dwellT + ahead : now + ahead - (tr.arr[b] + tr.D);
    if (at < 0 && rel < -30) { out.st = 1; out.sinceSat = 9; return out; }
    const L = wayLen(k, i, stand, m.door), t0 = m.t - L / PAX.walk;     // (they leave their place so as to reach the door on their turn: the far ones stand up as it slows)
    if (rel < t0) { out.st = 1; out.sinceSat = 9; return out; }
    const w = (rel - t0) * PAX.walk;
    if (w >= L) return out;                                              // (out of the door: the platform's now, src/rail/stationflow.js)
    out.st = 3; out.w = w; out.L = L; out.door = m.door;
    return out;
  }
  const movers = (tr, j, k, door) => !!plan(tr, j, k).doors[door];
  const clear = () => plans.clear();
  return { plan, state, movers, seats, stands, legs, occupied, placeOf, wayLen, clear };
}
export const lastDoorT = dw => doorTimes(dw).warn - 0.8;
export { DOORT };
