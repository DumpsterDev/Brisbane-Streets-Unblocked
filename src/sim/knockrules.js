// The knock rule, shared (2026-10-27): what src/knock.js decides in the solo game when a car meets a street light, a
// sign, a bin or a bench - written once, pure (no three, no DOM), so the online room (server/room.mjs) and the driver's
// own prediction (src/multiplayer/online.js) knock the same props on the same tick with the same speed loss as solo.
// Solo (knock.js _probe / knock / _vehicleHit): before the car moves, look ahead along its box by v*dt + 6 cm; a
// knockable prop it would touch at or above the prop's speed (vCar, or vHeavy for a vehicle over 5 t) goes over - its
// colliders leave the collision world first, so the drive step never bounces off it - and the car keeps
// speedKeep(loss, mass) of its speed. Below that speed it stays solid and the drive step bounces off it, as before.
// Shelters stay solid (the glass breaks, the frame stops the car); everything not knockable (big trees, cabinets,
// bollards) is solid as ever. A knocked prop is back after 90 s once nobody is within 80 m (the room decides online).
//
// A table: recs [{ k, x, z, o: [collider objects] }] (the pack's / the client's knock registry, in registry order) and
// kinds { k: { cls, vCar, vHeavy, loss } }. own: the table adds and removes the colliders in `col` itself (the room; a
// PC's separate prediction world). Not own: something else (knock.js on a phone's world.col) does it; the table keeps
// only the knocked flags.

export const KNOCK_HEAVY = 5;          // t: profile.mass above which a vehicle counts as heavy (knock.js HEAVY)
export const KNOCK_LOOK = 0.06;        // m beyond v*dt ahead of the bumper (knock.js TUNE.lookMargin)
export const KNOCK_RESPAWN_S = 90, KNOCK_RESPAWN_M = 80;   // (knock.js TUNE.respawnAfter / respawnDist)
const CELL = 16;

/** the share of its speed a car of `mass` t keeps through a prop of this `loss` (knock.js speedKeep) */
export function knockKeep(loss, mass) {
  if (!loss) return 1;
  const f = Math.min(1.3, Math.max(0.04, 1.5 / Math.max(0.1, mass)));
  return 1 - Math.min(0.85, loss * f);
}
const massOf = car => (car.profile && car.profile.mass) || 1.5;
const shapeOf = o => o.t === 1 ? { x: o.x, z: o.z, r: o.r }
  : o.t === 0 ? { x: (o.x0 + o.x1) / 2, z: (o.z0 + o.z1) / 2, r: Math.hypot(o.x1 - o.x0, o.z1 - o.z0) / 2 }
  : (() => { let x = 0, z = 0; for (let i = 0; i < o.n; i++) { x += o.xs[i]; z += o.zs[i]; } x /= o.n || 1; z /= o.n || 1; let r = 0; for (let i = 0; i < o.n; i++) r = Math.max(r, Math.hypot(o.xs[i] - x, o.zs[i] - z)); return { x, z, r }; })();
function readd(col, o) {
  if (o.t === 1) return col.addCircle(o.x, o.z, o.r, o.h);
  if (o.t === 0) return col.addBox(o.x0, o.x1, o.z0, o.z1, o.h, o.y0);
  if (o.t === 2 && typeof col.addPoly === 'function') { const ring = []; for (let i = 0; i < o.n; i++) ring.push([o.xs[i], o.zs[i]]); return col.addPoly(ring, o.h, o.y0); }
  return null;
}

/** -> the table: { recs, grid, col, own, down: Set of indices } */
export function makeKnockTable(recs, kinds, { col = null, own = false } = {}) {
  const T = { recs: [], grid: new Map(), col, own, down: new Set() };
  for (let i = 0; i < (recs ? recs.length : 0); i++) {
    const r = recs[i], K = kinds && kinds[r.k];
    const knockable = !!K && K.cls !== 'shelter' && (r.o && r.o.length);
    const rec = { i, k: r.k, x: r.x, z: r.z, cls: K ? K.cls : '', vCar: K ? K.vCar : Infinity, vHeavy: K ? K.vHeavy : Infinity, loss: K ? K.loss || 0 : 0,
      o: (r.o || []).slice(), shapes: (r.o || []).map(shapeOf), down: false, tDown: 0, knockable };
    T.recs.push(rec);
    if (!knockable) continue;
    for (const s of rec.shapes) {
      const i0 = Math.floor((s.x - s.r) / CELL), i1 = Math.floor((s.x + s.r) / CELL), j0 = Math.floor((s.z - s.r) / CELL), j1 = Math.floor((s.z + s.r) / CELL);
      for (let a = i0; a <= i1; a++) for (let b = j0; b <= j1; b++) { const key = a * 100003 + b; let l = T.grid.get(key); if (!l) T.grid.set(key, l = []); if (!l.includes(rec)) l.push(rec); }
    }
  }
  return T;
}

/** knock rec i over (or back up): the flag, and the colliders when the table owns them */
export function setKnocked(T, i, down, t = 0) {
  const rec = T && T.recs[i]; if (!rec || rec.down === down) return false;
  rec.down = down; rec.tDown = t;
  if (down) T.down.add(i); else T.down.delete(i);
  if (T.own && T.col) {
    if (down) { for (const o of rec.o) if (o) T.col.remove(o); }
    else for (let j = 0; j < rec.o.length; j++) { const o = rec.o[j]; if (!o) continue; const n = readd(T.col, o); if (n) { for (const key in o) if (!(key in n)) n[key] = o[key]; rec.o[j] = n; } }   // (a fresh collider with the same flags)
  }
  return true;
}

/**
 * Before a car's drive step: knock what it would touch this step at or above the prop's speed.
 * -> the factor its speed was multiplied by (1: nothing knocked). onKnock(rec, car, speedBefore) for each one.
 */
export function knockProbe(T, car, dt, onKnock = null, t = 0) {
  if (!T || !T.grid.size) return 1;
  const vv = car.v || 0; let sp = vv < 0 ? -vv : vv;
  if (!(sp > 0.3) || !Number.isFinite(car.x) || !Number.isFinite(car.z) || !Number.isFinite(car.heading)) return 1;
  const mass = massOf(car), heavy = mass > KNOCK_HEAVY;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), s = vv >= 0 ? 1 : -1;
  const hl = (car.len || 4.6) / 2, hw = (car.wid || 1.9) / 2, ext = sp * Math.min(dt, 0.1) + KNOCK_LOOK;
  const a0 = s > 0 ? -hl : -hl - ext, a1 = s > 0 ? hl + ext : hl;
  const R = hl + ext + hw + 3.5;
  const i0 = Math.floor((car.x - R) / CELL), i1 = Math.floor((car.x + R) / CELL), j0 = Math.floor((car.z - R) / CELL), j1 = Math.floor((car.z + R) / CELL);
  let keepAll = 1;
  for (let a = i0; a <= i1; a++) for (let b = j0; b <= j1; b++) {
    const l = T.grid.get(a * 100003 + b); if (!l) continue;
    for (let n = 0; n < l.length; n++) {
      const rec = l[n]; if (rec.down) continue;
      let touch = false;
      for (const sh of rec.shapes) {
        const dx = sh.x - car.x, dz = sh.z - car.z, u = dx * fx + dz * fz, w = -dx * fz + dz * fx;
        if (u >= a0 - sh.r && u <= a1 + sh.r && (w < 0 ? -w : w) <= hw + sh.r) { touch = true; break; }
      }
      if (!touch) continue;
      if (sp < (heavy ? rec.vHeavy : rec.vCar)) continue;              // (stays solid: the drive step bounces off it)
      const before = sp;
      setKnocked(T, rec.i, true, t);
      const keep = knockKeep(rec.loss, mass);
      car.v *= keep; keepAll *= keep;
      if (onKnock) onKnock(rec, car, before);
      const nv = car.v; sp = nv < 0 ? -nv : nv;
      if (!(sp > 0.3)) return keepAll;
    }
  }
  return keepAll;
}
