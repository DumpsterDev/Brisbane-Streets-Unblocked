// A named character's lease on this screen (2026-10-29, pt-content; src/sim/named.js): who has him right now - nobody
// (every screen computes / runs him at rest), this game (it runs him and relays him), or another player (this screen
// draws their relay, its own copy out of sight or moved by it). The kebab shop's man uses it; Calories Guy has the same
// rules inline (src/calorieguy.js), the room's are server/people.mjs. Pure: no three.js, no DOM.
//   const L = createNamedLease({ index: NAMED.kebab_main, shared: () => online.shared or null, now: () => s })
//   L.sync()                 each frame: follows the room (another room, online -> solo: let go) -> true while online
//   L.take(x, z, why)        this game wants him (where he is): DETACH -> true when he is ours or asked for; false: someone
//                            else has him, or a refusal a moment ago (L.busy)
//   L.give(x, z)             done with him: RETIRE (the room takes it from the holder anywhere, and tells everyone round
//                            his spot: server/people.mjs)
//   L.drop()                 another player's lease that the room's RETIRE never brought here (no relay of him for long,
//                            near his spot): he is nobody's on this screen
//   L.mine / L.holder / L.busy (another player has him) / L.since (when the holder last changed) / L.onChange(fn(mine, holder))
// A DETACH of my own id that this page did not send (the page before it, under the same id: a second tab, a phone tab
// reopened within the reconnect grace) is given back at once - nobody runs him, or he is "busy" for 30 min.
import { MSG_PEOPLE } from '../sim/net.js';
import { PEOPLE_OP, writePeopleParams } from '../sim/peoplenet.js';
import { namedId } from '../sim/named.js';

export const LEASE_RETRY = 3;   // s after a refusal before this game asks again (the room counts a flood)
/** how far past the newest relay record a leased character is carried (s of its speed): one that stops dead (at your
 *  elbow, back at the counter) was carried 1.4 m past where it stood by the relay's 0.3 s */
export const PRESENT_AHEAD = 0.12;
/** 1/s: how fast the drawn copy's own velocity follows the record's. The records are stamped with the room's snapshot
 *  times, not when their owner took them, so the interpolated velocity wobbles at every record; carried on by its own
 *  low-passed velocity the copy drew a 4.4 m/s chase at 0.18 m/s jitter where npcs.js's carry drew it at 0.52
 *  (offline: a 5 Hz relay through 50 +-30 ms each way, the room's 15 Hz snapshots, 0.2 s render delay) - 0.05 m more
 *  error on average */
export const PRESENT_VEL = 10;
/** a leased character's relay record (src/multiplayer/npcs.js entry, sampled at the room's render time) -> where this
 *  screen draws its own copy of them, each display frame: carried on by its velocity and eased onto the record as
 *  npcs.js eases its people (by its own low-passed velocity: PRESENT_VEL), never more than PRESENT_AHEAD past the newest
 *  record. f: { sx, sz, vx, vz } (kept between frames; sx NaN: snap), dt: s since the last call -> f with sx, sz set */
export function followRelay(f, e, dt) {
  let px = e.px, pz = e.pz;
  if (e.n && e.x && e.t) {
    const N = e.x.length, j = (e.head + N - 1) % N, ax = px - e.x[j], az = pz - e.z[j], d = Math.hypot(ax, az), lim = e.sp[j] * PRESENT_AHEAD + 0.05;
    if (d > lim && (e.vx || 0) * ax + (e.vz || 0) * az > 0) { px = e.x[j] + ax / d * lim; pz = e.z[j] + az / d * lim; }
  }
  if (f.sx === f.sx && Math.abs(px - f.sx) + Math.abs(pz - f.sz) < 4) {
    const a = 1 - Math.exp(-PRESENT_VEL * dt); f.vx += ((e.vx || 0) - f.vx) * a; f.vz += ((e.vz || 0) - f.vz) * a;
    const k = 1 - Math.exp(-6 * dt), qx = f.sx + f.vx * dt, qz = f.sz + f.vz * dt;
    f.sx = qx + (px - qx) * k; f.sz = qz + (pz - qz) * k;
  } else { f.sx = px; f.sz = pz; f.vx = e.vx || 0; f.vz = e.vz || 0; }
  return f;
}

export function createNamedLease({ index, shared, now = () => performance.now() / 1000 }) {
  const ID = namedId(index);
  let sh = null, off = null, mine = false, holder = 0, retryAt = -1e9, acked = false, since = -1e9;
  const fns = [];
  const S = { taken: 0, given: 0, refused: 0, theirs: 0, retired: 0, orphans: 0, dropped: 0 };
  const changed = () => { since = now(); for (const f of fns) { try { f(mine, holder); } catch { /* */ } } };
  const send = ev => sh.send(MSG_PEOPLE.PEOPLE, ev, w => writePeopleParams(w, ev));
  function onEvent(ev) {
    if ((ev.id >>> 0) !== ID) return;
    if (ev.refused) {
      if (ev.origOp === PEOPLE_OP.detach && mine && !acked) { S.refused++; mine = false; holder = holder === sh.myId ? 0 : holder; retryAt = now() + LEASE_RETRY; changed(); }
      return;
    }
    if (ev.op === PEOPLE_OP.detach) {
      if (ev.from === sh.myId) {
        if (mine) { acked = true; return; }
        S.orphans++; send({ op: PEOPLE_OP.retire, id: ID, x: ev.x, z: ev.z, arg: 0 }); return;   // (not this page's: give it back)
      }
      S.theirs++; mine = false; holder = ev.from; changed();
    } else if (ev.op === PEOPLE_OP.retire) {
      if (ev.from === holder || ev.from === 0) { S.retired++; mine = false; holder = 0; changed(); }
    }
  }
  function sync() {
    const s = shared() || null;
    if (sh && s !== sh) { try { off?.(); } catch { /* */ } sh = null; off = null; const was = mine || holder; mine = false; holder = 0; if (was) changed(); }
    if (s && !sh) { sh = s; off = sh.on(MSG_PEOPLE.PEOPLE, onEvent); }
    return !!sh;
  }
  function take(x, z, why) {
    if (!sh) return true;                           // (solo: always yours)
    if (mine) return true;
    if (holder || now() < retryAt) return false;
    send({ op: PEOPLE_OP.detach, id: ID, x, z, arg: why });
    mine = true; acked = false; holder = sh.myId; S.taken++; changed();
    return true;
  }
  function give(x, z) {
    if (!sh || !mine) return;
    send({ op: PEOPLE_OP.retire, id: ID, x, z, arg: 0 });   // (where he is: the room takes it from the holder anywhere)
    mine = false; holder = 0; S.given++; changed();
  }
  function drop() { if (!sh || mine || !holder) return; S.dropped++; holder = 0; changed(); }
  return {
    sync, take, give, drop, id: ID,
    get mine() { return mine; }, get holder() { return holder; }, get busy() { return !!holder && !mine; }, get online() { return !!sh; }, get since() { return since; },
    onChange(fn) { fns.push(fn); }, stats: () => ({ ...S, mine, holder }),
  };
}
