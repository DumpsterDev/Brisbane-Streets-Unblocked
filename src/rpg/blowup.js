// A blast and the vehicles the room doesn't run (the owner, 2026-11-05: "any vehicle will blow up ... The train is the only thing that doesn't"). The room wrecks its own cars, traffic, buses and parked
// bays (server/rpg.mjs). Everything else lives in a player's game or on each screen, so every screen does this from the same BLAST: what this game runs goes up for real, and what another
// game runs (a relayed police car, a launch, someone's bike) gets the same fire here, and its record stops when its owner's game has blown it up.
//   blowUpNear(G, x, y, z, R, t0): G's lists are all optional. -> how many things went up here, by kind (tests, netdump)
import { segHitsRound } from '../sim/rpg.js';
const near = (o, x, z, R) => o && Math.abs(o.x - x) < R && Math.abs(o.z - z) < R && Math.hypot(o.x - x, o.z - z) < R;
const RIVER_TOP = -1.2;   // (a craft's y for the pop: just over the river)
/** my rocket's path a -> b and a river craft: the fraction it meets the nearest one at, -1 when none (the room doesn't run them: the shooter's word, src/rpg/client.js) */
export function craftOnPath(list, ax, ay, az, bx, by, bz) {
  if (!list || !list.length || Math.min(ay, by) > 4) return -1;
  let best = -1;
  for (let i = 0; i < list.length; i++) { const c = list[i], L = c.spec?.len || 3, g = c.moored || c.burnt ? -1 : segHitsRound(ax, ay, az, bx, by, bz, c.x, c.z, -2.2, 1.2, Math.max(1.4, L * 0.5)); if (g >= 0 && (best < 0 || g < best)) best = g; }
  return best;
}
/** my rocket's path and the bikes standing where they stand (a parked Lime: each screen's own, the same ones): the fraction, -1 when none. groundY(x, z) */
export function bikeOnPath(list, groundY, ax, ay, az, bx, by, bz) {
  if (!list || !list.length) return -1;
  let best = -1;
  for (let i = 0; i < list.length; i++) { const c = list[i]; if (Math.abs(c.x - bx) > 12 || Math.abs(c.z - bz) > 12 || c.root?.visible === false) continue; const gy = groundY(c.x, c.z), g = segHitsRound(ax, ay, az, bx, by, bz, c.x, c.z, gy - 0.2, gy + 1.5, 1); if (g >= 0 && (best < 0 || g < best)) best = g; }
  return best;
}
const away = (o, x, z, k) => { const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz) || 1; return { vx: dx / d * k, vz: dz / d * k }; };

// (a small thing that went up leaves a fire where it was for a few seconds: not just gone. The damage's one particle pool, a fixed list, nothing allocated)
const FIRE_S = 9, fires = Array.from({ length: 10 }, () => ({ t: 0, x: 0, y: 0, z: 0, k: 1, e: 0 }));
let fireI = 0;
export const FIRE_R = 170;
function fireAt(x, y, z, k) { const f = fires[fireI]; fireI = (fireI + 1) % fires.length; f.t = FIRE_S; f.x = x; f.y = y; f.z = z; f.k = k; f.e = 0; }
/** each step: fx the damage's particles, (cx, cz) the camera */
export function stepFires(dt, fx, cx, cz) {
  if (!fx) return;
  for (let i = 0; i < fires.length; i++) {
    const f = fires[i]; if (!(f.t > 0)) continue;
    f.t -= dt; f.e -= dt;
    if (f.e > 0 || Math.abs(f.x - cx) + Math.abs(f.z - cz) > FIRE_R) continue;
    f.e = 0.08;
    const a = f.t / FIRE_S, r = (1.2 - a) * 0.5 + 0.4, s = Math.random;
    if (a > 0.25) fx.emit(f.x + (s() - 0.5) * r, f.y + 0.15, f.z + (s() - 0.5) * r, (s() - 0.5) * 0.5, 1.4 + s() * 1.6, (s() - 0.5) * 0.5, 0.35 + s() * 0.3, (0.5 + s() * 0.4) * f.k, 0.1, 1, 0.35 + s() * 0.27, 0.08, 1, 1, -0.8, 0.6);
    if (s() < 0.5) { const g = 0.04 + s() * 0.05; fx.emit(f.x, f.y + 0.5, f.z, (s() - 0.5) * 0.4, 1 + s() * 0.9, (s() - 0.5) * 0.4, 2.4 + s() * 1.5, 0.7 * f.k, (2.4 + s()) * f.k, g, g, g, 0.55, 0, -0.25, 0.3); }
  }
}

export function blowUpNear(G, x, y, z, R, t0) {
  const n = {}, up = (kind, o, size = 1, oy = o.y ?? y) => { n[kind] = (n[kind] | 0) + 1; G.pop?.(o.x, oy, o.z, t0, size, n[kind]); if (kind !== 'heli' && kind !== 'craft' && kind !== 'unit' && kind !== 'truck') fireAt(o.x, Math.min(oy, y + 3), o.z, Math.max(0.7, Math.min(1.4, size * 1.4))); };
  const vd = G.vd;
  // what burns as a car does (src/vehicle-damage.js: its own fire, its own bang). Police cars: their crew comes out, or doesn't (src/crime.js wreckUnit)
  const burn = (kind, v) => { try { if (vd && v?.mesh) { vd.explode(vd.state(v.mesh)); n[kind] = (n[kind] | 0) + 1; return true; } } catch (err) { console.warn('[rpg] burn', kind, err); } return false; };
  for (const u of G.units?.() || []) if (near(u, x, z, R)) burn('unit', u);
  for (const a of G.abandoned?.() || []) if (near(a, x, z, R)) burn('abandoned', a);
  for (const w of G.wrecks?.() || []) if (near(w, x, z, R)) burn('wreck', w);
  // SERT's BearCats and POLAIR (src/swat.js)
  for (const T of G.trucks?.() || []) if (!T.blown && near(T, x, z, R)) { T.blown = true; burn('truck', T); }
  { const H = G.heli?.(); if (H && near(H, x, z, R + 2) && Math.abs((H.y ?? 0) - y) < R) { up('heli', H, 1.6); G.dropHeli?.(); } }
  // the river: Water Police launches and skis, moored jet skis; a craft burns where it is, its crew in the water, everyone's (STREET CAPSIZE: src/river/index.js burn). The room's boats are the room's (server/rpg.mjs)
  for (const L of G.launches?.() || []) if (L.on && near(L, x, z, R)) { up('launch', L, 1.3); G.launchOff?.(L); }
  for (const J of G.skis?.() || []) if (near(J, x, z, R) && !J.blown) { up('jetski', J, 0.8); J.blown = true; if (J.rider) G.skiOff?.(J); const m = J.root || J.mesh; if (m) { m.visible = false; setTimeout(() => { J.blown = false; m.visible = true; }, 90000); } }
  for (const c of G.craft?.() || []) if (near(c, x, z, R) && !c.burnt && !c.moored) { up('craft', c, 0.8, RIVER_TOP); G.craftBurn?.(c); }
  // the bike under me (my own screen: thrown off it, and it burns - the blast's damage is the room's)
  { const b = G.myBike?.(); if (b && near(b, x, z, R)) { up('myBike', b, 0.6); try { G.myBikeBlown?.(x, z); } catch (err) { console.warn('[rpg] my bike', err); } } }
  // the bikes: the rider's thrown, the bike burns and is gone: they walk off (src/streetlife/riders.js bikeGone; src/delivery.js blowBike; the parked Limes, for a while)
  for (const a of G.streetRiders?.() || []) if (a.state === 'ride' && near(a, x, z, R)) { up('streetBike', a, 0.5); try { G.knockRider?.(a, away(a, x, z, 11)); a.bikeGone = true; a.vFallen = false; a.vParked = true; } catch { /* */ } }
  for (const r of G.deliveryRiders?.() || []) if (near(r, x, z, R) && r.state !== 'fall') { up('delivery', r, 0.5); const v = away(r, x, z, 9); try { G.throwDelivery?.(r, v.vx, v.vz, 5); G.blowDeliveryBike?.(r); } catch { /* */ } }
  for (const b of G.parkedBikes?.() || []) if (near(b, x, z, R)) { up('parkedBike', b, 0.5, y); try { G.blowParkedBike?.(b); } catch { /* */ } }
  for (const sc of G.scooters?.() || []) if (near(sc, x, z, R) && !sc.rider) { up('lime', sc, 0.5); G.dropScooter?.(sc); }
  // and what another game runs, drawn here
  G.relayed?.((o) => { if (near(o, x, z, R)) up('relayed', o, o.size || 0.8); });
  G.relayedBurn?.(x, z, R);
  return n;
}
