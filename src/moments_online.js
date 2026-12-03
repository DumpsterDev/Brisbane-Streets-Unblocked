// Street moments online (sync-world2, 2026-10-30; effect:moments, docs/online/SHARED_WORLD.md 4.1 "Moments"): the hat in
// the wind, the same on every screen in a room. Solo is src/moments.js (it picks someone near you with Math.random; with
// the wildlife on, the ibis lunch and the magpie are src/wildlife/*'s - ambient:wildlife_events - and the hat is its own).
// Online the people on foot are the room's shared walkers (src/sim/walkers.js), so the hat is scheduled like them:
//   - one chance a 64 m cell a HAT.WIN window, by hash of (the room's seed, the cell, the window): at a tick in it, the
//     walker nearest the cell's middle who is walking and wears a hat (their seeded look) loses it to a gust;
//   - the hat's flight and where it lands are hashed and checked on the map's raster (W: the same on every device);
//   - the walker is taken off their schedule on every screen at once (src/multiplayer/walkers.js setOverride: a computed
//     take, nothing sent): a beat of disbelief, a run to the hat, picking it up, then back onto the schedule's own
//     place by the end - so they rejoin where every screen has them anyway;
//   - their lines (moment_hat, moment_hat_got) said at the take's ticks by each screen within earshot.
//   const M = createSharedMoments(ctx)   ctx: { scene, shared(), people() (src/multiplayer/walkers.js api), player, W,
//                                          Reactions, peds, looseHat, hatOff, phone }
//   M.update(dt) / M.present() / M.active / M.planAt(cell, win) / M.stats / M.dispose()
import { hash01, hash32, DOMAIN, cellCentre, forCellsNear } from './sim/worldseed.js';
import { looseHat as looseHat0, hatOff as hatOff0 } from './clothes.js';

export const HAT = Object.freeze({
  WIN: 240 * 30,      // ticks: a cell's window (one chance in it)
  P: 0.6,             // the chance a window has one
  R: 26,              // m: the walker within this of the cell's middle
  STUN: 18,           // ticks of disbelief
  RUN: 3.0,           // m/s after it
  LAND: 36,           // ticks the hat is in the air
  PICK: 40,           // ticks picking it up, putting it back on
  BACK: 6 * 30,       // ticks back onto their schedule
  DRAW: 80,           // m: the moments drawn round you
  SAY: 30,            // m: their lines heard within
});
const LEN = HAT.STUN + 120 + HAT.PICK + HAT.BACK;   // (the longest a take lasts: a run of at most 4 s)
const smooth = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

export function createSharedMoments(ctx) {
  const stats = { planned: 0, taken: 0, said: 0, hats: 0 };
  const looseHatF = ctx.looseHat || looseHat0, hatOffF = ctx.hatOff || hatOff0;
  const seen = new Set();
  const plans = new Map(), active = new Map();
  let seed = -1, sh = null, people = null, lastScan = -1e9;
  const tmpW = {}, tmpS = {};

  /** the hat moment of cell c in window k -> { key, id (walker), t0, x0, z0, lx, lz, look, tRun, tPick, tEnd, hx } | null */
  function planAt(c, k) {
    const key = c * 1e6 + k;
    if (plans.has(key)) return plans.get(key);
    let P = null;
    const S = people?.schedule;
    if (S && hash01(seed, DOMAIN.char, 0x4a70, c, k) < HAT.P) {
      const t0 = k * HAT.WIN + Math.floor(hash01(seed, DOMAIN.char, 0x4a71, c, k) * (HAT.WIN - LEN));
      const cc = cellCentre(c, {}), L = [];
      S.near(cc.x, cc.z, HAT.R, t0, L);
      let best = null, bd = Infinity;
      for (const w of L) {
        if (w.state !== 0 || w.phone || t0 + LEN + 30 >= w.end || t0 < w.t0 + 60) continue;   // (walking, off the phone, alive all through the take)
        const lk = people.lookOf(w.id, w);
        if (!lk || lk.hat == null) continue;
        const d = (w.x - cc.x) * (w.x - cc.x) + (w.z - cc.z) * (w.z - cc.z);
        if (d < bd || (d === bd && w.id < best.id)) { bd = d; best = w; }
      }
      if (best) {
        const id = best.id, x0 = best.x, z0 = best.z, h0 = best.heading;
        // the gust: across their way, a little behind them (hash); where the hat comes down (the raster's walkable ground)
        const side = hash32(seed, DOMAIN.char, 0x4a72, c, k) & 1 ? 1 : -1;
        const a = h0 + side * (Math.PI / 2 + (hash01(seed, DOMAIN.char, 0x4a73, c, k) - 0.5) * 0.9);
        const dx = Math.sin(a), dz = Math.cos(a);
        let dist = 2.4 + hash01(seed, DOMAIN.char, 0x4a74, c, k) * 2.2;
        for (let q = 0; q < 8; q++) { const lx = x0 + dx * dist, lz = z0 + dz * dist; let ok = true; for (let s = 0.5; s <= dist && ok; s += 0.5) if (!ctx.W.walkable(x0 + dx * s, z0 + dz * s)) ok = false; if (ok && ctx.W.walkable(lx, lz)) break; dist *= 0.7; }
        const lx = x0 + dx * dist, lz = z0 + dz * dist;
        const tRun = t0 + HAT.STUN, tPick = tRun + Math.max(6, Math.ceil(dist / HAT.RUN * 30)), tBack = tPick + HAT.PICK, tEnd = tBack + HAT.BACK;
        P = { key: `${c}:${k}`, c, k, id, t0, x0, z0, h0, lx, lz, look: people.lookOf(id, best), tRun, tPick, tBack, tEnd, spin: (hash01(seed, DOMAIN.char, 0x4a75, c, k) - 0.5) * 14 };
        stats.planned++;
      }
    }
    plans.set(key, P);
    if (plans.size > 4096) { for (const k2 of plans.keys()) { plans.delete(k2); if (plans.size < 2048) break; } }
    return P;
  }
  /** where the taken walker is at tick tf (null: not taken then) -> { x, z, h, v, state } */
  const OV = { x: 0, z: 0, h: 0, v: 0, state: 0 };
  function takeAt(m, tf) {
    if (tf < m.t0 || tf >= m.tEnd) return null;
    if (tf < m.tRun) { OV.x = m.x0; OV.z = m.z0; OV.h = Math.atan2(m.lx - m.x0, m.lz - m.z0); OV.v = 0; OV.state = 1; }
    else if (tf < m.tPick) { const u = (tf - m.tRun) / (m.tPick - m.tRun); OV.x = m.x0 + (m.lx - m.x0) * u; OV.z = m.z0 + (m.lz - m.z0) * u; OV.h = Math.atan2(m.lx - m.x0, m.lz - m.z0); OV.v = HAT.RUN; OV.state = 0; }
    else if (tf < m.tBack) { OV.x = m.lx; OV.z = m.lz; OV.h = Math.atan2(m.lx - m.x0, m.lz - m.z0); OV.v = 0; OV.state = 1; }
    else {
      // back onto the schedule: from the hat's spot to where the schedule has them NOW, eased in (smoothstep) - at the end
      // exactly the schedule's own place, so nothing jumps when the take is over
      const w = people.schedule.evalId(m.id, tf, tmpW); if (!w) return null;
      const u = smooth((tf - m.tBack) / HAT.BACK);
      OV.x = m.lx + (w.x - m.lx) * u; OV.z = m.lz + (w.z - m.lz) * u;
      const ww = people.schedule.evalId(m.id, tf + 3, tmpS), u2 = smooth((tf + 3 - m.tBack) / HAT.BACK);
      const nx = ww ? m.lx + (ww.x - m.lx) * u2 : OV.x, nz = ww ? m.lz + (ww.z - m.lz) * u2 : OV.z;
      OV.h = nx !== OV.x || nz !== OV.z ? Math.atan2(nx - OV.x, nz - OV.z) : w.heading; OV.v = Math.sqrt((nx - OV.x) * (nx - OV.x) + (nz - OV.z) * (nz - OV.z)) * 10; OV.state = 0;
    }
    return OV;
  }
  /** the walkers' hook (src/multiplayer/walkers.js): walker id's place while a hat moment has them, else null */
  const byWalker = new Map();
  function override(id, tf) { const m = byWalker.get(id); return m ? takeAt(m, tf) : null; }

  function hook(s) {
    if (s === sh && people === ctx.people?.()) return;
    clear();
    sh = s; people = ctx.people?.() || null; seed = s ? s.seed >>> 0 : -1; plans.clear();
    people?.setOverride?.(override);
  }
  function update() {
    const s = ctx.shared?.() || null;
    if (!s || !ctx.people?.()?.schedule) { if (sh) { clear(); people?.setOverride?.(null); sh = null; people = null; } return; }
    hook(s);
    const tf = s.time() * 30, P = ctx.player;
    // the moments under way or due round you (looked up a few times a second)
    if (tf - lastScan > 10 || tf < lastScan) {
      lastScan = tf;
      const k1 = Math.floor(tf / HAT.WIN), k0 = Math.floor((tf - LEN) / HAT.WIN);
      seen.clear();
      forCellsNear(P.x, P.z, HAT.DRAW + 20, c => { for (let k = k0; k <= k1; k++) { const m = planAt(c, k); if (m && tf >= m.t0 - 30 && tf < m.tEnd) { seen.add(m.key); if (!active.has(m.key)) start(m); } } });
      for (const [key, a] of active) if (!seen.has(key) || tf >= a.m.tEnd) end(key);
    }
  }
  function start(m) {
    active.set(m.key, { m, hat: null, saidA: false, saidB: false, off: null });
    byWalker.set(m.id, m); stats.taken++;
  }
  function end(key) {
    const a = active.get(key); if (!a) return;
    if (a.hat) { a.hat.parent?.remove(a.hat); a.hat = null; }
    if (a.off) { try { hatOffF(a.off.h.glb, false); } catch { /* */ } a.off = null; }
    if (byWalker.get(a.m.id) === a.m) byWalker.delete(a.m.id);
    active.delete(key);
  }
  function clear() { for (const k of [...active.keys()]) end(k); byWalker.clear(); }
  const bodyOf = id => { for (const p of ctx.peds?.list || []) if (p.shared === id && p.h) return p; return null; };
  /** once a displayed frame: the hats where the schedule has them, the walkers' hats off and on, their lines */
  function present() {
    if (!sh || !active.size) return;
    const tf = sh.time() * 30, P = ctx.player;
    for (const a of active.values()) {
      const m = a.m;
      const p = bodyOf(m.id);
      const on = tf >= m.t0 && tf < m.tBack;   // (the hat off their head, in the air or on the ground)
      if (on && !a.hat) { a.hat = looseHatF(m.look) || null; if (a.hat) { a.hat.userData.drawn = 'hat'; ctx.scene.add(a.hat); stats.hats++; } }
      if (!on && a.hat) { a.hat.parent?.remove(a.hat); a.hat = null; }
      if (a.hat) {
        // in the air from their head to where it lands (an arc, tumbling), then lying there till it's picked up
        const u = Math.min(1, (tf - m.t0) / HAT.LAND), gy = ctx.W.groundY(m.lx, m.lz), y0 = ctx.W.groundY(m.x0, m.z0) + 1.8;
        a.hat.position.set(m.x0 + (m.lx - m.x0) * u, y0 + (gy + 0.03 - y0) * u + Math.sin(u * Math.PI) * 0.9, m.z0 + (m.lz - m.z0) * u);
        a.hat.rotation.set(u < 1 ? (tf - m.t0) / 30 * m.spin : 0, m.h0, u < 1 ? (tf - m.t0) / 30 * m.spin * 0.6 : 0);
      }
      // their own hat off the body while it's away (cosmetic: on this screen's body of them)
      if (p?.h?.glb) { if (on && a.off !== p) { hatOffF(p.h.glb, true); a.off = p; } else if (!on && a.off) { if (a.off.h?.glb) hatOffF(a.off.h.glb, false); a.off = null; } }   // (a.off.h: let go since - a far body, the cap, a rejoin's sweep - it read .glb of null on every frame: test_mp_parity_browser under npm run check, 2026-11-03)
      const d = Math.hypot(m.x0 - P.x, m.z0 - P.z);
      if (!a.saidA && tf >= m.t0 + 3) { a.saidA = true; if (d < HAT.SAY && p && ctx.Reactions?.say) { ctx.Reactions.say('moment_hat', { person: p, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: 'moment:hat:' + m.key, name: 'Passer-by' }); stats.said++; } }
      if (!a.saidB && tf >= m.tPick + 10) { a.saidB = true; if (d < HAT.SAY && p && ctx.Reactions?.say) { ctx.Reactions.say('moment_hat_got', { person: p, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: 'moment:hatgot:' + m.key, name: 'Passer-by' }); p.h.gesture?.('thumbs_up'); stats.said++; } }
    }
  }
  return {
    update, present, planAt, takeAt, override,
    get active() { return active; },
    stats,
    dispose() { clear(); people?.setOverride?.(null); },
  };
}
