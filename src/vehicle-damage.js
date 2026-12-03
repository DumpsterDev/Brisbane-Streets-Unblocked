// Vehicle damage, engine fires and explosions (Phase 2).
//
// Every vehicle (keyed by its mesh, which travels with it from the traffic to a wreck, an abandoned car, your car) has
// 100 hp and four zones (front, rear, left, right). Crash damage comes from the change of speed in a hit
// (src/vehicle-physics.js impulses, busjack.js driveVehicle walls): crashDamage(dv) = 0.8 (dv - 3)^1.4 / armour, so a
// 20 km/h bump is ~4 hp, a 60 km/h wall ~36, a 100 km/h wall ~78, a 140 km/h wall everything. Small hits (< 8 hp)
// never take a vehicle below 25 hp: parking bumps can't wreck it.
//   hp < 60  light grey smoke from the engine bay              hp < 35  dark smoke, the engine down on power
//   hp <= 12 after a severe hit (dv >= 12 m/s), or hp 0: ENGINE FIRE - black smoke, flames, and a fuse (7-10 s; 4-5.5 s
//            at hp 0): the HUD tells you to get out (E). When the fuse runs out: EXPLOSION -
//            flash, fireball, smoke column, debris, a burnt-out shell (charred, glass gone, lamps dead, not stealable),
//            people within 9 m knocked flat (you too: thrown, but no health lost - f0011), cars shoved / spun / hopped
//            and damaged (a badly damaged neighbour can go up too). A small or normal crash never sets a fire.
// YOUR car is tough (f0010, DMG.player): crash damage x0.2, at most 8 hp a hit, fire only at 0 hp (long fuse), no
//            steering pull; what you ram takes 1.3x. Fire and explosions never cost you health (DMG.burnHurt 0).
// Visible damage: dents (the body geometry pushed in round the hit, per car: its own copy of the model's geometry, made
// on the first real hit), broken head / tail lamps (src/vehicle-light-state.js broken.*; wrecks put their hazards on),
// a bumper torn off (a debris piece in the car's paint), a bent wheel (camber, wobble, and the steering pulls that way:
// car.pull), sparks along scrapes, smoke light grey -> black. Gunfire (src/swat.js) goes through the same hit().
//
// createVehicleDamage(ctx): ctx = { scene, camera, sfx, player, groundY, subtitle, toast, shake, hurtPlayer,
//   crash (getter: busjack.crash), crime (getter), peds (getter), crackheads, swat (getter), Ragdolls, upAndFlee,
//   exitCar (forced: the player out of a car that is going up) }.
// Hot paths (update, emitters, debris) allocate nothing: one particle pool (src/swat_fx.js createParticles, one draw),
// one instanced mesh for debris, a pool of fireball sprites, one PointLight added at start (never removed).
import * as THREE from '../vendor/three/three.module.js';
import { createParticles } from './swat_fx.js';
import { createSparks } from './sparks.js';
import { armourOf } from './vehicle-physics.js';
import { lightsOf } from './vehicle-light-state.js';
import { fxLight } from './fxlights.js';
import { AudioLog } from './audiolog.js';
import { cpuGeometry } from './phonemem.js';

const MIRROR_FUSE = 30;   // s: another player's burning car here - the room's wreck bit (src/sim/net.js VWRECK) blows it, this only if that never comes
export const DMG = Object.freeze({
  smoke: 60, dark: 35, fire: 12,      // hp
  severeDv: 12,                       // m/s: a hit this hard can start a fire / tear things off
  minorDmg: 8, minorFloor: 25,        // hits under 8 hp never take a vehicle below 25 hp
  fuse: Object.freeze([7, 10]), fuseZero: Object.freeze([4, 5.5]),   // s from fire to explosion (hp 0: sooner)
  blastR: 9, blastPower: 14, blastHurt: 70, blastCar: 45,            // m, m/s, hp to a person at 0 m, hp to a car at 0 m
  burnHurt: 0,                        // hp per 0.5 s sitting in a burning car (f0011: fire never costs you health)
  // YOUR car (f0010): crashes mostly hurt what you hit. Crash damage to it is scaled down and capped per hit, small
  // knocks (< minor hp) never take it below minorFloor, it never catches fire until it is at 0 hp (no "severe hit at
  // 12 hp" fire), the fuse is the long one, and a bent wheel never pulls the steering. The car you ram takes `rammed`x.
  player: Object.freeze({ scale: 0.2, maxHit: 8, minor: 1.5 }),
  rammed: 1.3,
  playerBlastHurt: 0,                 // hp an explosion takes off you (f0011: none - it still knocks you flat)
});
const PLAYER_SOFT = new Set(['vehicle', 'wall', 'roll', 'prop', 'blast']);   // causes the player's car is tough against
/** hp lost by a vehicle whose speed changed by dv (m/s) in a crash */
export function crashDamage(dv, armour = 1) { return dv <= 3 ? 0 : 0.8 * Math.pow(dv - 3, 1.4) / (armour || 1); }

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const isBusT = t => t === 'bus' || t === 'glider';
const ZF = 0, ZR = 1, ZL = 2, ZRt = 3;          // zones: front, rear, left (+x), right (-x)

export function createVehicleDamage(ctx) {
  const scene = ctx.scene;
  const states = [], byMesh = new Map();
  const fx = createParticles(scene, 1100);
  fx.points.name = 'vehicle_damage_fx';
  // metal sparks: streaks in their own pool (src/sparks.js: one draw, no lights; half the pool on a phone, ctx.lite)
  const spk = createSparks(scene, { lite: !!ctx.lite });
  const lastBurst = { x: 1e9, z: 1e9, t: -1 };
  const stats = { hits: 0, fires: 0, explosions: 0, dents: 0, bumpers: 0, sparks: 0, maxHit: 0 };
  let flash = null;
  if (typeof THREE.PointLight === 'function' && scene) {
    // added now (while the game is built, before main.js warmShaders) and never removed: a light appearing later would
    // recompile every lit material (src/swat.js addLights says the same). Intensity 0 except for an explosion's flash /
    // the nearest fire's flicker.
    flash = new THREE.PointLight(0xff9a40, 0, 55, 2); flash.name = 'crash_flash'; flash.castShadow = false;
    scene.add(flash);
    fxLight(flash);                     // (counted only while one of the effect lights is lit: src/fxlights.js)
  }
  const FL = { t: 0, peak: 0, fireMesh: null };

  // ---------------------------------------------------------------- state
  function state(mesh) {
    if (!mesh) return null;
    let st = byMesh.get(mesh);
    if (!st) {
      st = { mesh, hp: 100, zones: new Float32Array(4), dentD: new Float32Array(4), burning: false, fuse: 0, fuse0: 1, burnt: false,
        exploded: false, dead: false, smokeT: 0, fireT: 0, crackT: 0, hurtT: 0, lostF: false, lostR: false, geo: null,
        camber: null, pull: 0, wob: 0, warned: false, lastT: 0, goneT: 0, armour: 1, type: '', smoulderT: 0, owner: null };
      byMesh.set(mesh, st); states.push(st);
    }
    return st;
  }
  const typeOf = v => v.type || v.mesh?.userData?.vtype || '';
  const isPlayerCar = mesh => !!ctx.player?.driving && ctx.player.driving.mesh === mesh;

  // ---------------------------------------------------------------- hits
  /** a crash: vehicle v's speed changed by dv (m/s); (x, z) the contact, (nx, nz) from v towards what it hit */
  function impact(v, dv, x, z, nx, nz, cause = 'vehicle', by = null) {
    // sparks where two cars met (once a contact: both cars report it), scaled by the hit
    if ((cause === 'vehicle' || cause === 'pvp') && dv > 3.5 && Number.isFinite(x)) impactSparks(v, dv, x, z, nx, nz);   // (pvp: another player's car online - not in PLAYER_SOFT, so yours takes the full damage)
    if (!v?.mesh || !(dv > 3)) return 0;
    const a = armourOf(v);
    let amt = crashDamage(dv, a);
    if (by === 'player' && !isPlayerCar(v.mesh)) amt *= DMG.rammed;   // (rammed by you: it is the weak one)
    return hit(v, amt, x, z, nx, nz, cause, dv);
  }
  /** busjack.js driveVehicle env.onImpact: a building / wall / pole. Scrapes throw sparks; the speed into it hurts. */
  function wall(car, dv, x, z, nx, nz, into, speed) {
    if (!car?.mesh) return;
    const P = ctx.player, seen = !P || Math.abs(x - P.x) + Math.abs(z - P.z) < 200;   // (no sparks nobody can see)
    // sliding along it: a stream of sparks and (your car) the grind, for as long as it lasts
    const along = speed * Math.sqrt(Math.max(0, 1 - into * into));
    if (into < 0.75 && along > 2.5) scrape(car, x, z, nx, nz, along, seen);
    if (dv > 3) {
      impact(car, dv, x, z, nx, nz, 'wall');
      if (seen && dv > 4) burstAt(car, dv, x, z, nx, nz);
      if (dv > 8 && seen) debrisBurst(x, (car.y || 0) + 0.5, z, -nx, -nz, dv, 5, car);
    }
  }
  // the car's velocity (driven: v along heading + its slide vs; traffic: dx / dz; a body: vx / vz)
  const CV = { x: 0, z: 0 };
  function carVel(v) {
    if (Number.isFinite(v.vx)) { CV.x = v.vx; CV.z = v.vz; return CV; }
    if (Number.isFinite(v.dx) && Number.isFinite(v.v)) { CV.x = v.dx * v.v; CV.z = v.dz * v.v; return CV; }
    const h = v.heading ?? v.mesh?.rotation?.y ?? 0, s = v.v || 0, vs = v.vs || 0, fx = Math.sin(h), fz = Math.cos(h);
    CV.x = fx * s - fz * vs; CV.z = fz * s + fx * vs; return CV;
  }
  function burstAt(v, dv, x, z, nx, nz) {
    const y = (v?.y || 0) + rnd(0.3, 0.6), c = carVel(v || {});
    stats.sparks += spk.burst(x, y, z, nx, nz, dv, c.x, c.z, (v?.y || 0) + 0.03);
  }
  function impactSparks(v, dv, x, z, nx, nz) {
    const P = ctx.player;
    if (P && Math.abs(x - P.x) + Math.abs(z - P.z) > 200) return;   // (no sparks nobody can see)
    const t = ctx.time ? ctx.time() : 0;
    if (t === lastBurst.t && Math.abs(x - lastBurst.x) + Math.abs(z - lastBurst.z) < 0.6) return;   // (the other car's report)
    lastBurst.x = x; lastBurst.z = z; lastBurst.t = t;
    burstAt(v, dv * 2.2, x, z, nx, nz);                              // (dv is one car's share of the closing speed)
  }
  /**
   * Sliding along something (a wall, a barrier, another car's flank) at `along` m/s: a stream of sparks for this
   * frame, and for your own car the metal grind (src/audio.js scrape). Called every contact step; it emits for the
   * game time since the car's last call (two substeps of one frame: once).
   */
  function scrape(car, x, z, nx, nz, along, seen = true) {
    if (!car) return;
    const t = ctx.time ? ctx.time() : null;
    const dt = t == null ? 1 / 60 : Math.min(0.1, Math.max(0, t - (car._scrT ?? t - 1 / 60)));
    if (t != null) car._scrT = t;
    if (seen && dt > 0) { const c = carVel(car); stats.sparks += spk.scrape(x, (car.y || 0) + rnd(0.25, 0.55), z, nx, nz, along, c.x, c.z, dt, (car.y || 0) + 0.03); }
    if (car.mesh && isPlayerCar(car.mesh)) ctx.sfx?.scrape?.(clamp((along - 1.5) / 16, 0.15, 1));
  }
  /**
   * The core: vehicle v loses amount hp. (x, z, nx, nz) where and from which way (null: no place, e.g. a stray round),
   * cause 'vehicle' | 'wall' | 'roll' | 'prop' | 'gunfire' | 'blast', dv = the impact speed change (m/s, severity).
   */
  function hit(v, amount, x = null, z = null, nx = 0, nz = 0, cause = 'vehicle', dv = 0) {
    const mesh = v?.mesh; if (!mesh || !(amount > 0)) return 0;
    const st = state(mesh);
    if (st.burnt) return 0;
    st.type ||= typeOf(v); st.armour = armourOf(v); st.lastT = ctx.time ? ctx.time() : 0;
    const mine = isPlayerCar(mesh), tough = mine && PLAYER_SOFT.has(cause);
    if (tough) amount = Math.min(DMG.player.maxHit, amount * DMG.player.scale);
    stats.hits++; stats.maxHit = Math.max(stats.maxHit, amount);
    let hp = st.hp - amount;
    const severe = dv >= DMG.severeDv || cause === 'gunfire' || cause === 'blast' || amount >= 20;    if (amount < (tough ? DMG.player.minor : DMG.minorDmg) && cause !== 'gunfire' && (tough || cause !== 'blast')) hp = Math.max(hp, Math.min(st.hp, DMG.minorFloor));
    st.hp = Math.max(0, hp);
    // where on the body
    let zone = -1, lx = 0, lz = 0, ldx = 0, ldz = 0;
    if (x != null && Number.isFinite(x)) {
      const h = mesh.rotation.y, c = Math.cos(h), s = Math.sin(h), rx = x - mesh.position.x, rz = z - mesh.position.z;
      lx = rx * c - rz * s; lz = rx * s + rz * c;                      // local (+x left, +z front)
      ldx = -(nx * c - nz * s); ldz = -(nx * s + nz * c);               // inward, local
      const len = v.len || mesh.userData.len || 4.6, wid = v.wid || mesh.userData.wid || 1.85;
      zone = Math.abs(lz) / len > Math.abs(lx) / wid ? (lz > 0 ? ZF : ZR) : (lx > 0 ? ZL : ZRt);
      st.zones[zone] += amount / 100;
      if (amount >= 3 && !st.burnt) dent(st, v, lx, lz, ldx, ldz, amount, zone);
      if (amount >= 6) breakLamps(st, zone, lx, amount, dv);
      if (zone === ZF && !st.lostF && (st.zones[ZF] > 0.55 || (dv >= 16 && amount >= 22))) { st.lostF = true; tearOff(st, v, 1); }
      if (zone === ZR && !st.lostR && (st.zones[ZR] > 0.55 || (dv >= 16 && amount >= 22))) { st.lostR = true; tearOff(st, v, -1); }
      if (amount >= 15) bendWheel(st, v, zone, lx, lz, amount);
    }
    // fire: only after a severe hit that leaves it critical, or none left at all
    // (yours: only once it has nothing left, and then the long fuse - f0010)
    if (!st.burning && st.armour < 4 && (mine ? st.hp <= 0 : (st.hp <= DMG.fire && severe) || st.hp <= 0)) ignite(st, st.hp <= 0 && !mine);
    else if (st.burning && amount >= 10) st.fuse = Math.min(st.fuse, Math.max(1.2, st.fuse - amount * 0.05));   // more hits: sooner
    // a crashed civilian car puts its hazards on (src/vehicle-light-state.js); not yours, not the police
    if (cause !== 'gunfire' && amount >= 5 && !isPlayerCar(mesh) && !v.police && !/police|bearcat/.test(st.type)) { const L = lightsOf(mesh); if (L && st.hp < 80) L.hazard = true; }
    return amount;
  }

  // ---------------------------------------------------------------- dents: this car's own copy of its body geometry
  function ownGeometry(st, v) {
    if (st.geo) return st.geo;
    const u = st.mesh.userData, ch = u.chassisMesh;
    const g0 = ch?.geometry; if (!g0?.attributes?.position) return null;
    // (an iPhone keeps the model's vertices on the GPU only: src/phonemem.js cpuGeometry reads a copy back)
    const src = cpuGeometry(g0); if (!src) return null;
    const g = src === g0 ? g0.clone() : src;
    ch.geometry = g; st.geo = g;
    // the distant LOD is the undamaged model: a dented car keeps its near body at any distance (main.js vehicleLOD)
    if (u.farMesh) u.farMesh.visible = false;
    u.farBody = null; u.lodFar = false; ch.visible = true;
    for (const w of u.wheels || []) w.pivot.visible = true;
    for (const t of u.textured || []) t.visible = true;
    return g;
  }
  function dent(st, v, lx, lz, dx, dz, amount, zone) {
    if (st.dentD[zone] > 0.75) return;
    const g = ownGeometry(st, v); if (!g) return;
    const P = g.attributes.position, A = P.array, n = P.count, isz = P.itemSize;
    if (!A || P.isInterleavedBufferAttribute) return;
    const sev = clamp(amount / 40, 0.15, 1.4);
    const depth = Math.min(0.75 - st.dentD[zone], 0.08 + sev * 0.22), R = 0.45 + sev * 0.55, R2 = R * R;
    st.dentD[zone] += depth;
    const ly = 0.55, colr = g.attributes.color, scf = g.attributes.aScuff;   // (aScuff: the scuffed paint, src/assets.js)
    for (let i = 0; i < n; i++) {
      const o = i * isz, x = A[o], y = A[o + 1], zz = A[o + 2];
      const ex = x - lx, ey = (y - ly) * 1.25, ez = zz - lz, d2 = ex * ex + ey * ey + ez * ez;
      if (d2 > R2) continue;
      let f = 1 - Math.sqrt(d2) / R; f = f * f * (3 - 2 * f);
      const nz = ((i * 2654435761) >>> 0) / 4294967296;                // a crumple, not a smooth dish
      const k = depth * f * (0.65 + 0.7 * nz);
      A[o] += dx * k; A[o + 2] += dz * k; A[o + 1] -= k * 0.18;
      if (colr) { const c = i * colr.itemSize, s = 1 - f * 0.45; colr.array[c] *= s; colr.array[c + 1] *= s; colr.array[c + 2] *= s; }
      if (scf) scf.array[i] = Math.max(scf.array[i], Math.min(1, f * 1.5 * Math.min(1, sev + 0.35)));
    }
    P.needsUpdate = true; if (colr) colr.needsUpdate = true; if (scf) scf.needsUpdate = true;
    stats.dents++;
  }
  // lamps on the side that was hit stop working (src/vehicle-lights.js keeps them dark)
  function breakLamps(st, zone, lx, amount, dv) {
    const L = lightsOf(st.mesh); if (!L) return;
    const B = L.broken, both = amount >= 18 || dv >= 14;
    if (zone === ZF) { if (both || lx > 0) B.headL = true; if (both || lx <= 0) B.headR = true; if (both) B.head = true; }
    else if (zone === ZR) { if (both || lx > 0) B.tailL = true; if (both || lx <= 0) B.tailR = true; if (both) B.tail = true; }
    else if (amount >= 12) { if (zone === ZL) { B.left = true; B.headL ||= amount > 20; } else { B.right = true; B.headR ||= amount > 20; } }
    if (L.beacon !== undefined && amount >= 25 && st.mesh.userData.beacons) B.beacon = true;
    hideHeadSprites(st.mesh, B.head || (B.headL && B.headR));
  }
  // main.js / vehicle-lights.js headlight sprites hanging off the front: shrink them away when the headlamps are gone
  function hideHeadSprites(mesh, front) {
    if (!front) return;
    for (const ch of mesh.children) if (ch.isSprite && ch.position.z > 0) ch.scale.set(0.0001, 0.0001, 0.0001);
  }
  // a bumper torn off: a debris piece in the car's paint, flung off the front / back
  function tearOff(st, v, end) {
    const m = st.mesh, h = m.rotation.y, len = v.len || 4.6, wid = v.wid || 1.85;
    const lx = 0, lz = end * (len / 2 - 0.1), x = m.position.x + Math.sin(h) * lz + Math.cos(h) * lx, z = m.position.z + Math.cos(h) * lz - Math.sin(h) * lx;
    const paint = m.userData.vehicle?.paint ?? 0x777777;
    const vx = (v.vx ?? Math.sin(h) * (v.v || 0)) * 0.6, vz = (v.vz ?? Math.cos(h) * (v.v || 0)) * 0.6;
    spawnDebris(x, m.position.y + 0.45, z, vx + rnd(-2, 2), rnd(1.5, 3.5), vz + rnd(-2, 2), wid * 0.85, 0.22, 0.16, paint, h, 45);
    stats.bumpers++;
  }
  // a bent wheel: camber + wobble on that corner; the steering pulls that way (your car)
  function bendWheel(st, v, zone, lx, lz, amount) {
    const ws = st.mesh.userData.wheels; if (!ws || !ws.length) return;
    st.camber ||= new Float32Array(ws.length);
    let best = -1, bd = Infinity;
    for (let i = 0; i < ws.length; i++) {
      const p = ws[i].pivot.position, d = (p.x - lx) ** 2 + (p.z - lz) ** 2;
      if (st.camber[i] === 0 && d < bd) { bd = d; best = i; }
    }
    if (best < 0 || bd > 6) return;
    const p = ws[best].pivot.position, side = p.x > 0 ? 1 : -1;
    st.camber[best] = side * clamp(0.05 + amount * 0.002, 0.05, 0.14);
    st.wob = Math.min(0.08, st.wob + 0.03);
    if (ws[best].front || p.z > 0) st.pull = clamp(st.pull + side * clamp(0.015 + amount * 0.0006, 0.015, 0.04), -0.06, 0.06);
  }

  // ---------------------------------------------------------------- fire
  function ignite(st, zero) {
    st.burning = true;
    st.fuse = st.fuse0 = zero ? rnd(DMG.fuseZero[0], DMG.fuseZero[1]) : rnd(DMG.fuse[0], DMG.fuse[1]);
    stats.fires++;
    const m = st.mesh;
    whoomph(m.position.x, m.position.z);
    const L = lightsOf(m); if (L) { L.hazard = false; L.broken.head = true; }   // (the engine bay is burning: the headlamps die)
    if (isPlayerCar(m)) {
      ctx.subtitle?.('Your engine\'s on fire! Get out before it goes up! (E)', 3.2, false);
      ctx.shake?.(0.25);
    }
  }
  // ---------------------------------------------------------------- the explosion
  function explode(st) {
    if (st.exploded) return;
    st.exploded = true; st.burning = false; st.hp = 0; st.dead = true;
    stats.explosions++;
    const m = st.mesh, x = m.position.x, z = m.position.z, gy = ctx.groundY ? ctx.groundY(x, z) : m.position.y, y = Math.max(gy, m.position.y > gy + 2 ? m.position.y : gy) + 0.9;   // (hit in the air - the Metro's hover: it goes up up there, not on the road under it)
    // the player still in it: thrown out, badly hurt (src/crime.js exitCar, forced)
    const P = ctx.player;
    if (P?.driving && P.driving.mesh === m) {
      P.driving.v = 0; P.driving.vs = 0;
      try { ctx.exitCar?.(true); } catch (e) { console.warn('exitCar', e); }
    }
    // still in the traffic (nothing should be, but a stray round...): out of it, a wreck where it stands
    const own = ctx.crash?.ownerOf?.(m);
    if (own?.from === 'traffic') ctx.crash.toWreck(own.o, 'traffic');
    burnShell(st);
    // fx
    FL.t = 0; FL.peak = 420;
    if (flash) { flash.position.set(x, y + 1.2, z); flash.color.setHex(0xffb060); }
    fireball(x, y, z);
    for (let k = 0; k < 46; k++) {
      const a = Math.random() * 6.283, s = rnd(3, 11), up = rnd(2, 9);
      fx.emit(x + rnd(-0.6, 0.6), y + rnd(-0.2, 0.6), z + rnd(-0.6, 0.6), Math.cos(a) * s, up, Math.sin(a) * s, rnd(0.35, 0.8), rnd(0.9, 1.6), rnd(0.3, 0.6),
        1, rnd(0.45, 0.75), 0.12, 1, 1, 3, 2.2);
    }
    for (let k = 0; k < 28; k++) {
      const a = Math.random() * 6.283, s = rnd(6, 16);
      fx.emit(x, y + 0.3, z, Math.cos(a) * s, rnd(3, 10), Math.sin(a) * s, rnd(0.5, 1.1), 0.09, 0.05, 1, 0.8, 0.35, 1, 1, 9.8, 0.6);
    }
    for (let k = 0; k < 34; k++) {
      const a = Math.random() * 6.283, s = rnd(0.5, 3.5);
      fx.emit(x + rnd(-1, 1), y + rnd(0, 1.5), z + rnd(-1, 1), Math.cos(a) * s, rnd(2.5, 6), Math.sin(a) * s, rnd(3, 6), rnd(1.5, 2.5), rnd(5, 9),
        0.06, 0.055, 0.05, 0.7, 0, -0.35, 0.45);
    }
    debrisBurst(x, y, z, 0, 0, 14, 12, null, true);
    boom(x, z);
    // push the world about: cars (src/vehicle-physics.js blast), people, you
    const R = DMG.blastR;
    ctx.crash?.blast?.(x, z, R, DMG.blastPower);
    const pd = P ? Math.hypot(P.x - x, P.z - z) : 1e9;
    if (pd < 60) ctx.shake?.(Math.min(1, 1.6 - pd / 40));
    if (P?.driving && pd < R) stats.playerShielded = (stats.playerShielded || 0) + 1;   // (f0035: in a car, only shaken)
    // you: knocked flat close in (the shove, the ragdoll), but no health lost to a car going up (f0011).
    // f0035: NOT while you sit in another vehicle - the car takes the shove (crash.blast above) and a little damage
    // (near() below), you get the camera shake; never a ragdoll / knock-down of your body outside the car.
    if (P && pd < R && P.hp > 0 && !P.driving) {
      const k = Math.pow(1 - pd / R, 1.4), dmg = DMG.playerBlastHurt * k;
      if (pd < R * 0.75) ctx.hurtPlayer?.(dmg, x, z, 'car', 'blast');   // (by 'blast': a death here reads "blown up", not "rolled" - main.js die, DOWN_HOW.blast; the online room is not told it was a car)
      else if (dmg > 0) ctx.hurtPlayer?.(dmg, x, z, null, 'blast');
      stats.playerBlasts = (stats.playerBlasts || 0) + 1;
    }
    const peds = ctx.peds?.list;
    if (peds && ctx.peds.hit) for (const p of peds) {
      const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
      if (d > R || p.down > 0) continue;
      const s = 3 + 13 * (1 - d / R);
      ctx.peds.hit(p, { vx: dx / (d || 1) * s, vz: dz / (d || 1) * s, mass: 0.9 }, 1.5);   // (canned fall: 1.5 s, was 3)
    }
    if (peds) ctx.peds.scare?.(x, z, 45);
    const RG = ctx.Ragdolls;
    for (const c of ctx.crackheads || []) {
      if (c.state === 'gone' || c.state === 'down') continue;
      const dx = c.x - x, dz = c.z - z, d = Math.hypot(dx, dz); if (d > R) continue;
      c.hit?.(100, x, z, false);
      if (c.state === 'down' && RG) RG.hit(c.h, c, { vx: dx / (d || 1) * 10, vz: dz / (d || 1) * 10, mass: 0.9, key: 't', state: 'down', onUp: ctx.upAndFlee });
    }
    for (const o of ctx.crime?.S?.officers || []) {
      if (o.down > 0) continue;
      const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz); if (d > R) continue;
      if (RG?.hit(o.h, o, { vx: dx / (d || 1) * 11, vz: dz / (d || 1) * 11, mass: 0.9 })) { /* thrown */ } else o.down = 1.5;   // (was 2.5)
    }
    // other vehicles nearby take damage (a burning wreck next door can go up too)
    const near = (v, from) => {
      if (!v?.mesh || v.mesh === m) return;
      const d = Math.hypot(v.x - x, v.z - z); if (d > R) return;
      hit(v, DMG.blastCar * (1 - d / R), x, z, (x - v.x) / (d || 1), (z - v.z) / (d || 1), 'blast', 12);
    };
    for (const w of ctx.crash?.wrecks || []) near(w);
    for (const a of ctx.crime?.S?.abandoned || []) near(a);
    for (const u of ctx.crime?.S?.units || []) near(u);
    if (P?.driving) near(P.driving);
    ctx.crime?.noise?.(x, z, 140);
    ctx.onExplode?.(m, st, x, z);
  }
  // a burnt-out shell: charred, glass blown out, lamps dead, not stealable, smouldering for a while
  const charCache = new WeakMap();
  const charMat = src => {
    let c = charCache.get(src);
    if (!c) {
      c = new THREE.MeshStandardMaterial({ color: 0x1b1816, roughness: 0.95, metalness: 0.15, map: src?.map || null });
      if (c.map) c.color.setHex(0x2a2522);
      charCache.set(src || charMat, c);
    }
    return c;
  };
  // (a skinned body - the Metro: a charred twin of its own material, the same in every way but the colour, so it shares the program warmMetro compiled. A new material for it compiled at the moment of the hit: a 3.3 s freeze on every screen, measured 2026-11-06)
  const twinOf = src => { let c = charCache.get(src); if (!c) { c = src.clone(); c.onBeforeCompile = src.onBeforeCompile; c.customProgramCacheKey = src.customProgramCacheKey; if (c.color) c.color.setHex(0x2a2522); charCache.set(src, c); } return c; };
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x0c0b0b, roughness: 1, metalness: 0.1 });
  // The burnt shell's programs, built with everything else and not on the frame of the blast (the audit of 2026-11-10, F2).
  // A shell's materials are made when a car first burns (one per material of that car, kept in charCache), and until
  // then no material like them existed: the first blast compiled a charred-with-texture and a charred-plain program -
  // and the tyres' - in the frame that also drew the fireball. A program belongs to a kind of material, not to one
  // material, so one of each kind, here from the start on specks nothing ever draws (hidden, in the scene so the
  // loading screen's compile and src/shaderwatch.js see them), is enough: every later shell shares what these built.
  const warmShell = [];
  if (scene) {
    const g = new THREE.Group(); g.name = 'crash_shell_warm'; g.visible = false;
    const tex = new THREE.DataTexture(new Uint8Array([42, 37, 34, 255]), 1, 1); tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
    const box = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    for (const mat of [charMat({ map: tex }), charMat({ map: null }), tyreMat]) for (const receive of [true, false]) {
      const k = new THREE.Mesh(box, mat); k.castShadow = true; k.receiveShadow = receive; k.frustumCulled = false; g.add(k); warmShell.push(k);
    }
    scene.add(g);
  }
  function burnShell(st) {
    if (st.burnt) return;
    st.burnt = true; st.smoulderT = 75;
    const m = st.mesh, u = m.userData;
    u.burnt = true; u.wrecked = true;
    const L = lightsOf(m);
    if (L) { L.broken.all = true; L.hazard = false; L.beacon = false; L.head = false; L.tail = false; }
    u.lampKey = '0000';                                               // (vehicle-lights.js: the lamp variant is settled)
    if (u.farMesh) u.farMesh.visible = false;
    u.farBody = null; u.lodFar = false;
    m.traverse(o => {
      if (!o.isMesh && !o.isSprite) return;
      if (o.isSprite) { o.scale.set(0.0001, 0.0001, 0.0001); return; }
      const mt = o.material;
      if (!mt) return;
      if (mt.transparent || /glass/i.test(mt.name || '') || (mt.color && mt.roughness < 0.12 && !mt.map)) { o.visible = false; return; }   // glass gone
      const char = o.isSkinnedMesh ? twinOf : charMat;
      o.material = Array.isArray(mt) ? mt.map(char) : char(mt);
    });
    for (const w of u.wheels || []) { w.mesh.material = tyreMat; w.pivot.rotation.z = (Math.random() - 0.5) * 0.2; }
    if (u.chassisMesh) u.chassisMesh.visible = true;
    for (const b of u.beacons || []) if (b) b.visible = false;
  }
  function fireball(x, y, z) {
    for (let k = 0; k < 4; k++) {
      const s = sprites[spriteI]; spriteI = (spriteI + 1) % sprites.length;
      if (!s) continue;
      s.t = -k * 0.05; s.x = x + rnd(-0.8, 0.8); s.y = y + rnd(0, 0.8); s.z = z + rnd(-0.8, 0.8); s.size = rnd(6, 8.5) * (k ? 0.8 : 1);
      s.sp.visible = true; s.sp.material.opacity = 0; s.sp.position.set(s.x, s.y, s.z);
    }
  }
  // the fireball: a few billboards (a canvas fire texture, additive) blooming out and up, then gone in ~1 s
  const sprites = [];
  let spriteI = 0;
  if (typeof document !== 'undefined' && scene) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 2, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,252,230,1)'); gr.addColorStop(0.22, 'rgba(255,214,120,0.95)'); gr.addColorStop(0.5, 'rgba(240,110,30,0.75)');
    gr.addColorStop(0.78, 'rgba(150,40,10,0.35)'); gr.addColorStop(1, 'rgba(60,10,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    for (let k = 0; k < 26; k++) {                                  // billows
      const a = Math.random() * 6.283, r = 18 + Math.random() * 26, cx = 64 + Math.cos(a) * r, cy = 64 + Math.sin(a) * r, rr = 8 + Math.random() * 16;
      const b = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
      b.addColorStop(0, 'rgba(255,190,90,0.55)'); b.addColorStop(1, 'rgba(255,120,30,0)');
      g.fillStyle = b; g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, fog: false });
      mat.toneMapped = false;
      const sp = new THREE.Sprite(mat); sp.visible = false; sp.renderOrder = 6; sp.name = 'crash_fireball';
      scene.add(sp);
      sprites.push({ sp, t: 9, x: 0, y: 0, z: 0, size: 6 });
    }
  }
  function updateSprites(dt) {
    for (let i = 0; i < sprites.length; i++) {
      const s = sprites[i]; if (!s.sp.visible) continue;
      s.t += dt;
      if (s.t < 0) continue;
      const k = s.t / 1.1;
      if (k >= 1) { s.sp.visible = false; continue; }
      const grow = 1 - Math.pow(1 - Math.min(1, s.t / 0.35), 3);
      const sz = s.size * (0.25 + 0.75 * grow);
      s.sp.scale.set(sz, sz, 1);
      s.sp.position.set(s.x, s.y + s.t * 2.2, s.z);
      s.sp.material.opacity = (k < 0.15 ? 1 : 1 - (k - 0.15) / 0.85) * 1.2;
      s.sp.material.color.setRGB(1, 1 - k * 0.45, 1 - k * 0.8);
    }
  }

  // ---------------------------------------------------------------- debris: one instanced mesh (bumpers, chunks)
  const DN = 64;
  const deb = { x: new Float32Array(DN), y: new Float32Array(DN), z: new Float32Array(DN), vx: new Float32Array(DN), vy: new Float32Array(DN), vz: new Float32Array(DN),
    wx: new Float32Array(DN), wy: new Float32Array(DN), wz: new Float32Array(DN), sx: new Float32Array(DN), sy: new Float32Array(DN), sz: new Float32Array(DN),
    life: new Float32Array(DN), rest: new Uint8Array(DN), q: [], n: 0, i: 0, im: null, dirty: false };
  for (let i = 0; i < DN; i++) deb.q.push(new THREE.Quaternion());
  if (scene) {
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.3 }), DN);
    im.name = 'crash_debris'; im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.count = 0;
    const c0 = new THREE.Color(0x333333); for (let i = 0; i < DN; i++) im.setColorAt(i, c0);
    scene.add(im); deb.im = im;
  }
  const _m4 = new THREE.Matrix4(), _p3 = new THREE.Vector3(), _s3 = new THREE.Vector3(), _c = new THREE.Color(), _qd = new THREE.Quaternion(), _e = new THREE.Euler(), _ax = new THREE.Vector3();
  function spawnDebris(x, y, z, vx, vy, vz, sx, sy, sz, color, yaw = 0, life = 30) {
    const i = deb.i; deb.i = (deb.i + 1) % DN; if (deb.n < DN) deb.n++;
    deb.x[i] = x; deb.y[i] = y; deb.z[i] = z; deb.vx[i] = vx; deb.vy[i] = vy; deb.vz[i] = vz;
    deb.wx[i] = rnd(-8, 8); deb.wy[i] = rnd(-5, 5); deb.wz[i] = rnd(-8, 8); deb.sx[i] = sx; deb.sy[i] = sy; deb.sz[i] = sz;
    deb.life[i] = life; deb.rest[i] = 0; deb.q[i].setFromEuler(_e.set(0, yaw, 0));
    if (deb.im) { deb.im.setColorAt(i, _c.setHex(color)); deb.im.instanceColor.needsUpdate = true; deb.im.count = Math.max(deb.im.count, deb.n); }
    deb.dirty = true;
  }
  function debrisBurst(x, y, z, dx, dz, sp, n, v, burnt = false) {
    const paint = v?.mesh?.userData?.vehicle?.paint;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * 6.283, s = rnd(0.3, 1) * Math.min(14, sp * 0.6);
      const col = burnt ? (Math.random() < 0.5 ? 0x1a1a1a : 0x3a332e) : Math.random() < 0.45 && paint != null ? paint : Math.random() < 0.5 ? 0x222222 : 0x9aa0a6;
      spawnDebris(x, y, z, Math.cos(a) * s * 0.6 + dx * s * 0.5, rnd(1.5, 5), Math.sin(a) * s * 0.6 + dz * s * 0.5,
        rnd(0.08, burnt ? 0.5 : 0.28), rnd(0.03, burnt ? 0.25 : 0.08), rnd(0.08, burnt ? 0.4 : 0.22), col, Math.random() * 6.28, burnt ? 40 : 18);
    }
  }
  function updateDebris(dt) {
    if (!deb.n || !deb.im) return;
    let any = false;
    for (let i = 0; i < deb.n; i++) {
      if (!(deb.life[i] > 0)) continue;
      deb.life[i] -= dt;
      if (deb.life[i] <= 0) { _m4.makeScale(0, 0, 0); deb.im.setMatrixAt(i, _m4); any = true; continue; }
      if (!deb.rest[i]) {
        deb.vy[i] -= 9.81 * dt;
        deb.x[i] += deb.vx[i] * dt; deb.y[i] += deb.vy[i] * dt; deb.z[i] += deb.vz[i] * dt;
        const gy = (ctx.groundY ? ctx.groundY(deb.x[i], deb.z[i]) : 0) + deb.sy[i] * 0.5;
        if (deb.y[i] < gy) {
          deb.y[i] = gy;
          if (deb.vy[i] < -2) { deb.vy[i] *= -0.3; deb.vx[i] *= 0.6; deb.vz[i] *= 0.6; deb.wx[i] *= 0.5; deb.wz[i] *= 0.5; }
          else { deb.vy[i] = 0; deb.vx[i] *= Math.exp(-6 * dt); deb.vz[i] *= Math.exp(-6 * dt); deb.wx[i] *= Math.exp(-8 * dt); deb.wy[i] *= Math.exp(-8 * dt); deb.wz[i] *= Math.exp(-8 * dt);
            if (Math.abs(deb.vx[i]) + Math.abs(deb.vz[i]) < 0.05) { deb.rest[i] = 1; const e = _e.setFromQuaternion(deb.q[i], 'YXZ'); deb.q[i].setFromEuler(_e.set(0, e.y, Math.random() < 0.5 ? 0 : Math.PI)); } }
        }
        const w = Math.hypot(deb.wx[i], deb.wy[i], deb.wz[i]);
        if (w > 1e-3) { _qd.setFromAxisAngle(_ax.set(deb.wx[i] / w, deb.wy[i] / w, deb.wz[i] / w), w * dt); deb.q[i].premultiply(_qd); }
      }
      const fade = deb.life[i] < 1 ? deb.life[i] : 1;
      _m4.compose(_p3.set(deb.x[i], deb.y[i], deb.z[i]), deb.q[i], _s3.set(deb.sx[i] * fade, deb.sy[i] * fade, deb.sz[i] * fade));
      deb.im.setMatrixAt(i, _m4); any = true;
    }
    if (any) deb.im.instanceMatrix.needsUpdate = true;
  }

  // ---------------------------------------------------------------- particles: sparks, smoke, fire
  // (sparks: src/sparks.js streaks - burstAt / scrape above)
  function engineBay(st, out) {
    const m = st.mesh, h = m.rotation.y, u = m.userData, len = u.len || 4.6, ht = u.height || 1.5;
    const rear = isBusT(st.type);
    const lz = rear ? -len * 0.42 : len * 0.33, y = m.position.y + (rear ? ht * 0.85 : Math.max(0.8, ht * 0.62));
    out.x = m.position.x + Math.sin(h) * lz; out.y = y; out.z = m.position.z + Math.cos(h) * lz;
    return out;
  }
  const EB = { x: 0, y: 0, z: 0 };
  function emitters(st, dt, near) {
    const burning = st.burning, sm = st.burnt && st.smoulderT > 0;
    if (st.hp >= DMG.smoke && !burning && !sm) return;
    if (!near) return;
    engineBay(st, EB);
    st.smokeT -= dt;
    if (st.smokeT <= 0) {
      if (burning) {
        st.smokeT = 0.055;
        const g = rnd(0.03, 0.07);
        fx.emit(EB.x + rnd(-0.3, 0.3), EB.y + 0.4, EB.z + rnd(-0.3, 0.3), rnd(-0.3, 0.3) + 0.3, rnd(1.8, 2.8), rnd(-0.3, 0.3), rnd(3, 4.2), rnd(1.0, 1.4), rnd(3.8, 5.5), g, g, g, 0.75, 0, -0.3, 0.3);
      } else if (sm) {
        st.smokeT = 0.2;
        const g = rnd(0.08, 0.16);
        fx.emit(EB.x + rnd(-0.6, 0.6), EB.y - 0.3, EB.z + rnd(-0.6, 0.6), 0.2, rnd(0.8, 1.4), 0, rnd(3, 5), 0.8, rnd(2.5, 4), g, g, g * 0.95, 0.4, 0, -0.2, 0.25);
      } else {
        const dark = st.hp < DMG.dark;
        st.smokeT = dark ? 0.09 : 0.17 + st.hp / 600;
        const g = dark ? rnd(0.18, 0.28) : rnd(0.62, 0.74);
        fx.emit(EB.x + rnd(-0.25, 0.25), EB.y, EB.z + rnd(-0.25, 0.25), rnd(-0.2, 0.2) + 0.25, rnd(0.9, 1.6), rnd(-0.2, 0.2), rnd(2.2, 3), 0.55, rnd(2.2, 3.2), g, g, g * 1.02, dark ? 0.55 : 0.42, 0, -0.2, 0.3);
      }
    }
    // flames: while burning (growing as the fuse runs down), and for a while on a fresh shell
    const flames = burning ? 1 + (1 - st.fuse / st.fuse0) * 2 : sm && st.smoulderT > 55 ? 0.6 : 0;
    if (flames > 0) {
      st.fireT -= dt;
      if (st.fireT <= 0) {
        st.fireT = 0.04;
        const n = Math.round(flames * 2);
        for (let k = 0; k < n; k++) fx.emit(EB.x + rnd(-0.6, 0.6), EB.y - 0.2, EB.z + rnd(-0.6, 0.6), rnd(-0.25, 0.25), rnd(1.8, 3.4), rnd(-0.25, 0.25),
          rnd(0.35, 0.7), rnd(0.8, 1.3) * (0.7 + flames * 0.25), 0.15, 1, rnd(0.35, 0.62), 0.08, 1, 1, -0.8, 0.6);
      }
    }
  }

  // ---------------------------------------------------------------- sounds
  function boom(x, z) {
    const s = ctx.sfx; if (!s?.ctx) return;
    const make = (d, t) => {
      s.noise(1.8, 1.0, 160, 'lowpass', t, 0.7, d);                      // the rumble
      s.noise(0.4, 0.9, 1400, 'lowpass', t, 0.8, d);                     // the crack
      s.tone(64, 'sine', 1.4, 1.0, t, 26, d);                            // the thump
      s.tone(120, 'sawtooth', 0.25, 0.25, t, 40, d);
      for (let k = 0; k < 6; k++) s.noise(0.06, 0.22, 2200 + Math.random() * 3000, 'bandpass', t + 0.25 + Math.random() * 1.2, 3, d);   // bits landing
    };
    try {
      if (s._at) { if (!s._at('boom', x, (ctx.groundY ? ctx.groundY(x, z) : 0) + 1.2, z, 3.2, make, { ref: 18, max: 900 })) return; }
      else make(s.bus?.sfx || s.master, s.ctx.currentTime);
      AudioLog.sfx('car explodes', { category: 'Vehicles' });
    } catch (e) { /* (a fake sfx in the harness) */ }
  }
  function whoomph(x, z) {
    const s = ctx.sfx; if (!s?.ctx || !s._at) return;
    try { if (s._at('sfx', x, (ctx.groundY ? ctx.groundY(x, z) : 0) + 1, z, 1.2, (d, t) => { s.noise(0.9, 0.5, 300, 'lowpass', t, 0.8, d); s.noise(0.5, 0.2, 1800, 'bandpass', t + 0.05, 0.7, d); }, { ref: 6, max: 140 })) AudioLog.sfx('car catches fire (whoomph)', { category: 'Vehicles' }); } catch { /* */ }
  }
  function crackle(x, z) {
    const s = ctx.sfx; if (!s?.ctx || !s._at) return;
    try { if (s._at('sfx', x, (ctx.groundY ? ctx.groundY(x, z) : 0) + 1, z, 0.5, (d, t) => { for (let k = 0; k < 3; k++) s.noise(0.05, 0.12, 1500 + Math.random() * 2500, 'bandpass', t + Math.random() * 0.35, 2, d); s.noise(0.4, 0.05, 400, 'lowpass', t, 1, d); }, { ref: 4, max: 70 })) AudioLog.sfx('car fire crackle', { category: 'Vehicles' }); } catch { /* */ }
  }

  // ---------------------------------------------------------------- your car: power, pull, wobble, the HUD
  const DCACHE = new WeakMap();
  /** a profile with the engine down on power (level 1: badly damaged, 2: on fire, 3: burnt out) */
  function damagedProfile(P, level) {
    const base = P.dmgBase || P;
    if (!level) return base;
    let m = DCACHE.get(base); if (!m) DCACHE.set(base, m = []);
    if (!m[level]) {
      const k = level === 1 ? [0.82, 0.85] : level === 2 ? [0.55, 0.6] : [0.1, 0.035];
      m[level] = Object.freeze({ ...base, accel: base.accel * k[0], maxV: Math.max(0.8, base.maxV * k[1]), dmgBase: base, dmgLevel: level });
    }
    return m[level];
  }
  function playerCar(car, dt) {
    const st = byMesh.get(car.mesh);
    if (!st) { if (car.pull) car.pull = 0; return; }
    const level = st.burnt ? 3 : st.burning ? 2 : st.hp < DMG.dark ? 1 : 0;
    if (!car.online && car.profile && (car.profile.dmgLevel || 0) !== level) car.profile = damagedProfile(car.profile, level);   // (online: the room drives the base profile; a swap here would only fight its answers)
    car.pull = 0;                       // (f0010: a bent wheel shows - camber, wobble - but never steers your car)
    if ((st.burning || st.burnt) && DMG.burnHurt > 0) {
      st.hurtT += dt;
      if (st.hurtT >= 0.5) { st.hurtT = 0; ctx.hurtPlayer?.(DMG.burnHurt, car.x, car.z, null, 'blast'); }   // (burning in it: "blown up" if it kills you)
    }
  }
  function wheels(st, dt) {
    const ws = st.mesh.userData.wheels; if (!ws || !st.camber) return;
    for (let i = 0; i < ws.length; i++) {
      const c = st.camber[i]; if (!c) continue;
      const w = ws[i];
      w.pivot.rotation.z = c + Math.sin(w.mesh.rotation.x) * st.wob;
    }
  }
  let hudEl = null, hudTxt = null, hudBar = null, hudKey = '';
  function hud() {
    if (typeof document === 'undefined') return;
    const car = ctx.player?.driving;
    const st = car ? byMesh.get(car.mesh) : null;
    let key = '', text = '', cls = '', pct = 100;
    if (st && (st.hp < 99.5 || st.burning)) {
      pct = Math.round(st.hp / 2) * 2;
      if (st.burning) { const flashOn = Math.floor((ctx.time ? ctx.time() : performance.now() / 1000) * 3) % 2; text = 'ENGINE FIRE — GET OUT! (E)'; cls = flashOn ? 'fire on' : 'fire'; pct = Math.round(20 * st.fuse / st.fuse0) * 5; }
      else if (st.hp < DMG.dark) { text = 'Badly damaged'; cls = 'bad'; }
      else if (st.hp < DMG.smoke) { text = 'Engine smoking'; cls = 'warn'; }
      else { text = 'Dented'; cls = 'ok'; }
      key = text + cls + pct;
    }
    if (key === hudKey) return;
    hudKey = key;
    if (!hudEl) {
      const lime = document.getElementById('lime'); if (!lime) return;
      const css = document.createElement('style');
      css.textContent = '#vdmg{margin-top:6px}#vdmg .bar{height:6px;border-radius:3px;background:rgba(255,255,255,.18);overflow:hidden}'
        + '#vdmg .bar i{display:block;height:100%;background:#2fd12a;transition:width .2s}#vdmg .txt{font-size:12px;font-weight:800;margin-top:3px;letter-spacing:.3px}'
        + '#vdmg.warn .bar i{background:#e0b020}#vdmg.warn .txt{color:#ffd24a}#vdmg.bad .bar i{background:#e06a1a}#vdmg.bad .txt{color:#ff9a4a}'
        + '#vdmg.fire .bar i{background:#ff3a1a}#vdmg.fire .txt{color:#ff5a3a}#vdmg.fire.on .txt{color:#fff;text-shadow:0 0 8px #ff3a1a}';
      document.head.appendChild(css);
      hudEl = document.createElement('div'); hudEl.id = 'vdmg';
      hudEl.innerHTML = '<div class="bar"><i></i></div><div class="txt"></div>';
      hudBar = hudEl.querySelector('i'); hudTxt = hudEl.querySelector('.txt');
      lime.appendChild(hudEl);
    }
    hudEl.style.display = key ? '' : 'none';
    if (!key) return;
    hudEl.className = cls;
    hudBar.style.width = pct + '%';
    hudTxt.textContent = text.replace(/ \(E\)$/, '');
    if (/ \(E\)$/.test(text)) { const k = document.createElement('span'); k.className = 'kbd-only'; k.textContent = ' (E)'; hudTxt.append(k); }   // (a phone: the Get out button)
  }

  // ---------------------------------------------------------------- per step
  const CAMP = { x: 0, z: 0 };
  function update(dt) {
    if (!(dt > 0)) return;
    const cam = ctx.camera, P = ctx.player;
    CAMP.x = cam ? cam.position.x : P ? P.x : 0; CAMP.z = cam ? cam.position.z : P ? P.z : 0;
    let nearestFire = null, nfd = 70;
    for (let i = states.length - 1; i >= 0; i--) {
      const st = states[i], m = st.mesh;
      const inScene = !!m.parent || isPlayerCar(m);
      if (!inScene) {                                                 // towed / despawned: forget it (and its geometry)
        st.goneT += dt;
        if (st.goneT > 5) { st.geo?.dispose?.(); byMesh.delete(m); states[i] = states[states.length - 1]; states.pop(); }
        continue;
      }
      st.goneT = 0;
      const d = Math.abs(m.position.x - CAMP.x) + Math.abs(m.position.z - CAMP.z);
      if (st.burning) {
        st.fuse -= dt;
        st.crackT -= dt; if (st.crackT <= 0 && d < 60) { st.crackT = rnd(0.3, 0.6); crackle(m.position.x, m.position.z); }
        if (d < nfd) { nfd = d; nearestFire = st; }
        if (st.fuse <= 0) { explode(st); continue; }
      }
      if (st.burnt && st.smoulderT > 0) st.smoulderT -= dt;
      emitters(st, dt, d < 170);
      if (st.camber) wheels(st, dt);
    }
    if (P?.driving) playerCar(P.driving, dt);
    // the flash: an explosion's, else the flicker of the nearest fire
    if (flash) {
      FL.t += dt;
      let I = FL.peak > 0 ? FL.peak * Math.exp(-FL.t * 7) : 0;
      if (I < 2) FL.peak = 0;
      if (I < 6 && (nearestFire || FL.ext)) {
        if (nearestFire) engineBay(nearestFire, EB); else { EB.x = FL.ex; EB.y = FL.ey; EB.z = FL.ez; }
        if (FL.peak === 0) flash.position.set(EB.x, EB.y + 0.6, EB.z);
        I = Math.max(I, 7 + Math.sin(FL.t * 31) * 2.5 + Math.sin(FL.t * 13) * 2);
        flash.color.setHex(0xff7a2a);
      }
      flash.intensity = I; FL.ext = false;
    }
    if (cam?.isPerspectiveCamera) fx.update(dt, cam, ctx.viewH?.() || (typeof window !== 'undefined' && window.innerHeight) || 800);
    else fx.update(dt, null, 800);
    updateSprites(dt);
    updateDebris(dt);
    { const vh = ctx.viewH?.() || (typeof window !== 'undefined' && window.innerHeight) || 800; spk.update(dt, cam, vh * (cam?.aspect || 16 / 9), vh); }
    hud();
  }

  return {
    DMG, state, impact, wall, scrape, hit, explode, update, stats, crashDamage, sparks: spk,
    hpOf: mesh => byMesh.get(mesh)?.hp ?? 100,
    /** 0 sound, 1 smoking, 2 dark smoke, 3 on fire or burnt out (online: what the others see of your car) */
    levelOf: mesh => { const st = byMesh.get(mesh); return !st ? 0 : st.burning || st.burnt || st.exploded ? 3 : st.hp < DMG.dark ? 2 : st.hp < DMG.smoke ? 1 : 0; },
    /** online: the car I drive went up / is a shell (VSTATE's 4: src/sim/net.js VDMG_WRECK) */
    wreckOf: mesh => { const st = byMesh.get(mesh); return !!st && (st.exploded || st.burnt); },
    /** online: another player's car shown as hurt as their game has it (v: { mesh, type }) - never mended, only worse.
     *  On fire (3): it burns on a long fuse here - the room says when it went up (4: the wreck bit), and then it goes up
     *  here too, the blast with it (each screen's own fuse had it blow at a different moment on each, 7-10 s apart: the
     *  playtest audit); a wreck first seen as one (a car drawn again, a player who came later) is a cold shell at once */
    mirror: (v, level) => {
      if (!v?.mesh || !(level > 0)) return null;
      const st = state(v.mesh); st.type ||= typeOf(v);
      if (level >= 4) {
        if (st.burning && !st.exploded) explode(st);
        else if (!st.exploded) { st.exploded = true; st.burning = false; st.hp = 0; st.dead = true; burnShell(st); st.smoulderT = 0; }
        return st;
      }
      if (level >= 3) { if (!st.burning && !st.burnt && !st.exploded) { st.hp = Math.min(st.hp, DMG.fire); ignite(st, false); st.fuse = st.fuse0 = MIRROR_FUSE; } }
      else { const hp = level === 2 ? DMG.dark - 5 : DMG.smoke - 10; if (st.hp > hp) st.hp = hp; }
      return st;
    },
    get states() { return states; }, fx, bang: (x, z) => boom(x, z),
    /** another fire this step (a burning boat, src/ferry/index.js): the one light flickers on it if nothing nearer burns */
    fireAt(x, y, z) { FL.ex = x; FL.ey = y; FL.ez = z; FL.ext = true; },
    crackle,
    /** debug / harness: set a vehicle on fire now (fuse s) */
    ignite: (v, fuse) => { const st = state(v.mesh); st.type ||= typeOf(v); ignite(st, false); if (fuse != null) st.fuse = st.fuse0 = fuse; return st; },
    damagedProfile,
  };
}
