// Water play (Phase 4): swimming, bull sharks, jet skis, cars into the river, splashes. main.js makes it once the city
// is built and hands it the player each step it owns them.
//
//   const water = createWater(ctx)        ctx: see below
//   water.playerUpdate(dt, fwd, str)      -> true while the water has the player (swimming, diving, falling in, climbing
//                                            out, on a jet ski, taken by a shark): main.js skips its own movement then
//   water.jumpIn(dx, dz)                  Space at an edge with water past it (a bank, a bridge railing, a deck): in you go
//   water.walkOff(ox, oz, nx, nz)         walked off the edge of a bank into the river -> true (you fall in)
//   water.interact()                      E: climb out / onto a jet ski / off it -> true when it was for the water
//   water.punch()                         F / LMB while in the water: at a shark's nose -> true when it was for the water
//   water.update(dt)                      sharks, idle jet skis, a car going under, splashes, NPCs falling in
//   water.present(dt)                     the underwater tint, the shark music
//   water.camTarget / camFloor(x, z) / camExtra   the follow camera at the surface (main.js updateCamera)
//   water.carCanEnter(x, z)               the player's car may drive off the bank into the river (src/crime.js)
//   water.reset()                         respawn: out of the water, sharks gone
//   water.warm(on)                        shader warm-up: every water mesh shown so its programs exist before play
//
// Controls (in the water): WASD swim (camera-relative), Shift faster, C (or Ctrl) dive for a moment (under a shark's
// charge it misses), F / LMB punch (a shark's nose), E or Space climb out at any edge (a bank, steps, a pontoon, over a
// seawall's railing) / E onto a jet ski; HOLD E or Space 1 s anywhere: hauled out at the nearest dry spot (f0019 - never
// stuck in the river). On a jet ski: W throttle,
// S brake / reverse, A / D steer, Shift boost, E off (onto the bank or a pontoon if you're beside one, else into the
// water).
import * as THREE from '../../vendor/three/three.module.js';
import { createWaterQuery, SWIM_DEPTH, RIVER_Y, murk } from './query.js';
import { WaterRig, newPose, freestyle, tread, climb, jetski as jetskiPose, thrash, floatDead } from './rig.js';
import { SHARK, TERRITORY, firstWait, nextWait, maxSharks, groupSize, attacking, newShark, stepShark, punchShark, createSharkPool } from './sharks.js';
import { createSharkVoice } from './shark_lines.js';   // (the onlookers' lines about you and the bull sharks)
import { JS, jetskiSpots, newJetski, stepJetski, makeJetskiMesh, JSKI_COLOURS } from './jetski.js';
import { createWaterFx, makePontoon, TINT_BLOOD } from './fx.js';
import { CITYCAT_TERMINALS } from '../osm/roadnet.js';
import { FERRY_TERMINALS } from '../ferry/route.js';   // (no encounter starts by a berth: pure data, no three.js)
import { lightsOff } from '../vehicle-light-state.js';
import { AudioLog } from '../audiolog.js';   // the audio play log (F9)
import { rideCam } from '../drivecam.js';

const SWIM = { v: 1.45, fast: 2.5, dive: 1.9, diveT: 2.2, diveCd: 1.8, climbT: 0.95, sinkT: 7 };   // (climbT: out over the edge, was 1.3 s)
const lerp = (a, b, t) => a + (b - a) * t;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const _v = new THREE.Vector3(), _gripL = new THREE.Vector3(), _gripR = new THREE.Vector3();

function lerpPose(o, A, B, w) {
  o.tilt = lerp(A.tilt, B.tilt, w); o.roll = lerp(A.roll, B.roll, w); o.yaw = lerp(A.yaw, B.yaw, w); o.hipY = lerp(A.hipY, B.hipY, w);
  for (const k of ['spine', 'chest', 'neck', 'head']) o[k].lerpVectors(A[k], B[k], w);
  for (let i = 0; i < 2; i++) {
    for (const k of ['up', 'lo', 'pole']) { o.arm[i][k].lerpVectors(A.arm[i][k], B.arm[i][k], w); o.leg[i][k].lerpVectors(A.leg[i][k], B.leg[i][k], w); }
    o.leg[i].toe = lerp(A.leg[i].toe, B.leg[i].toe, w);
  }
  return o;
}

/**
 * ctx: { scene, camera, cam, player, W, world, keys, sfx, subtitle, toast, hurtPlayer, pHuman() , standable(x, z),
 *        splash(x, y, z, speed), traffic(), peds(), crime(), hour(), night(), ragdolling(), phone (fewer sharks) }
 */
export function createWater(ctx) {
  const { scene, player, W, world, keys, sfx } = ctx;
  const col = world.col;
  const Q = createWaterQuery(W, {
    inLagoonRing: world.inLagoonRing, standable: ctx.standable,
    blocked: (x, y, z) => col.pointBlocked(x, y, z),
  });
  const fx = createWaterFx(scene);
  const S = {                       // the player in the water
    mode: null,                     // null | 'fall' | 'swim' | 'dive' | 'climb' | 'jetski' | 'bitten' | 'dead'
    kind: null, surf: 0, t: 0, stroke: 0, w: 0, vx: 0, vz: 0, vy: 0, diveT: 0, diveCd: 0, dunk: 0, punchT: 0,
    riverT: 0, hintT: 0, wetT: 0, dripT: 0, footKind: null, climb: null, js: null, shark: null, fallT: 0, fallFrom: 0,
    lastSplash: -9, panic: 0, sharkYaw: 0, treadC: 0,
  };
  const stats = { swims: 0, dives: 0, climbs: 0, sharks: 0, bites: 0, punches: 0, rides: 0, crashes: 0, bounces: 0, carsSunk: 0, npcSplashes: 0, maxSharks: 0,
    hunters: 0, passes: 0, peels: 0, territories: 0, lines: 0 };
  let rig = null, rigFor = null;
  const P = newPose(), PA = newPose(), PB = newPose();
  const R = Math.random;
  let clock = 0;

  // ---------------------------------------------------------------- jet skis: moored by the CityCat terminals
  const spots = jetskiSpots(W, Q, CITYCAT_TERMINALS, W.playable);
  const skis = [], pontoons = [];
  for (const [i, s] of spots.entries()) {
    const two = /South Bank/.test(s.name);
    const ax = Math.sin(s.heading), az = Math.cos(s.heading);
    const open = (x, z) => Q.kindAt(x, z) === 'river' && !Q.underDeck(x, z);
    for (let k = 0; k < (two ? 2 : 1); k++) {
      // the second one 3.4 m along the bank, ahead if that's open water, else behind
      // (or, with neither, tied up alongside the first, further out)
      const o = k === 0 ? 0 : open(s.x + ax * 3.4, s.z + az * 3.4) ? 3.4 : open(s.x - ax * 3.4, s.z - az * 3.4) ? -3.4 : 0;
      // (on open water: a boardwalk or jetty deck drawn over the river's edge pushes it further out)
      let jx = s.x + ax * o + (k && !o ? s.ox * 1.6 : 0), jz = s.z + az * o + (k && !o ? s.oz * 1.6 : 0);
      for (let e = 0; e < 8 && !open(jx, jz); e++) { jx += s.ox; jz += s.oz; }
      const J = newJetski({ ...s, x: jx, z: jz }, JSKI_COLOURS[(i * 2 + k) % JSKI_COLOURS.length]);
      J.mesh = makeJetskiMesh(J.colour);
      J.phase = R() * 6;
      scene.add(J.mesh);
      skis.push(J);
    }
    // the pontoon between the bank and the skis, along the bank
    const pt = makePontoon(two ? 9 : 6.5);
    pt.position.set(s.x - s.ox * 1.55, RIVER_Y - 0.25, s.z - s.oz * 1.55);
    pt.rotation.y = s.heading;
    scene.add(pt); pontoons.push({ mesh: pt, x: pt.position.x, z: pt.position.z, spot: s, len: two ? 9 : 6.5, wid: 2.4, heading: s.heading });   // (src/ferry/index.js ties it to the terminal's pontoon)
  }

  // ---------------------------------------------------------------- sharks (made once, hidden until needed)
  const sharks = [];                // live: { ...state, slot (its instance in the pool) }
  const PHONE = !!ctx.phone;        // (phones: a group of two)
  // every shark is an instance: bodies, tails and the shapes under the murk are three draws however many there are
  const pool = createSharkPool(scene, SHARK.maxNight);
  let sharkCd = 0, nextId = 1;
  // the encounter (src/water/sharks.js TERRITORY): the swim timer, and the territory of the group that came (ONE object,
  // reused: x, z its fixed centre, on while they hunt in it, fade the minimap ring's fade-out once it's done)
  const terr = { x: 0, z: 0, r: TERRITORY.r, on: false, fade: 0, t: 0 };
  const Z = { swimT: 0, outT: 0, wait: 0, met: false, hold: 0, first: false, group: 0, arrived: 0, bites: 0, done: false, att: null, turnCd: 0, leader: null,
    zoneLine: 0, mockT: 8, escapeT: 0, escTry: 0, ambT: 0, ambTry: 0, attacked: false, deadSaid: false };
  const sharkVoice = createSharkVoice(ctx);
  // the ferry berths (no encounter starts within TERRITORY.berthClear of one): each terminal at its nearest river
  const berths = [];
  for (const t of FERRY_TERMINALS) {
    if (t.lat == null) continue;                           // (South Bank 3 is placed by the ferries: their live berths below)
    const [x, z] = W.latLonToXZ(t.lat, t.lon);
    let best = Q.kindAt(x, z) === 'river' ? [x, z] : null;
    for (let r = 4; r < 80 && !best; r += 4) for (let a = 0; a < 6.283 && !best; a += 0.3) if (Q.kindAt(x + Math.cos(a) * r, z + Math.sin(a) * r) === 'river') best = [x + Math.cos(a) * r, z + Math.sin(a) * r];
    if (best) berths.push({ x: best[0], z: best[1], name: t.name });
  }

  // ---------------------------------------------------------------- the underwater tint (a DOM layer: no shader)
  let tintEl = null;
  if (typeof document !== 'undefined') {
    tintEl = document.createElement('div');
    tintEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:radial-gradient(ellipse at center, rgba(74,70,40,.55), rgba(26,30,18,.88));opacity:0;transition:opacity .15s;z-index:5';
    (document.getElementById('stage') || document.body).appendChild(tintEl);   // (#stage: turns with the game on a phone held upright)
  }

  // ---------------------------------------------------------------- sounds (WebAudio, synthesised)
  const A = () => (sfx && sfx.ctx ? sfx : null);
  function sndSplash(size = 1, x = player.x, z = player.z) {
    const s = A(); if (!s) return;
    const near = Math.hypot(x - player.x, z - player.z) < 3;
    const dest = near ? undefined : (s.at ? s.at(x, z, 'sfx', 1.4, RIVER_Y + 0.5) : null);
    if (!near && s.at && !dest) return;
    AudioLog.sfx(size >= 1 ? 'water: big splash' : 'water: splash', { category: 'Water' });
    const t = s.ctx.currentTime, k = Math.min(1.2, 0.35 + size * 0.3);
    s.noise(0.55 + 0.3 * k, 0.6 * k, 1100, 'bandpass', t, 0.6, dest);
    s.noise(0.3, 0.55 * k, 240, 'lowpass', t, 1, dest);
    s.noise(0.7, 0.2 * k, 3600, 'highpass', t + 0.15, 0.8, dest);
  }
  function sndStroke(v = 0.06) { const s = A(); if (!s) return; AudioLog.sfx('water: swim stroke', { category: 'Water' }); s.noise(0.2, v, 1500 + R() * 600, 'bandpass', s.ctx.currentTime, 0.9); }
  let eng = null;
  function engine(on, rpm = 0, load = 0) {
    const s = A(); if (!s) return;
    if (!eng && !on) return;
    if (!eng) {
      const C = s.ctx, out = C.createGain(); out.gain.value = 0;
      const o1 = C.createOscillator(); o1.type = 'sawtooth';
      const o2 = C.createOscillator(); o2.type = 'square';
      const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 3;
      const g2 = C.createGain(); g2.gain.value = 0.35;
      o1.connect(lp); o2.connect(g2).connect(lp);
      const nz = C.createBufferSource(); nz.buffer = s.white; nz.loop = true;
      const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.6;
      const ng = C.createGain(); ng.gain.value = 0;
      nz.connect(bp).connect(ng).connect(out);
      lp.connect(out); out.connect(s.bus?.vehicles || s.master);
      o1.start(); o2.start(); nz.start();
      eng = { out, o1, o2, lp, ng };
    }
    const t = s.ctx.currentTime;
    if (on && !eng.on) AudioLog.play({ kind: 'sfx', key: 'water: jet ski engine', source: 'synth', category: 'Water' });   // (each time it starts)
    eng.on = !!on;
    const f = 48 + rpm * 120;
    eng.o1.frequency.setTargetAtTime(f, t, 0.06); eng.o2.frequency.setTargetAtTime(f * 1.51, t, 0.06);
    eng.lp.frequency.setTargetAtTime(500 + rpm * 1800, t, 0.08);
    eng.out.gain.setTargetAtTime(on ? 0.05 + 0.11 * rpm : 0, t, on ? 0.08 : 0.25);
    eng.ng.gain.setTargetAtTime(on ? 0.4 * load : 0, t, 0.1);
  }
  let pulseT = 0;
  function sharkPulse(near) {
    const s = A(); if (!s) return;
    const t = s.ctx.currentTime, v = 0.35 + 0.4 * near;
    AudioLog.sfx('water: shark heartbeat', { category: 'Water' });
    s.tone(55, 'sine', 0.32, v, t, 49); s.tone(58, 'sine', 0.38, v, t + 0.26, 51);
    s.tone(110, 'triangle', 0.18, v * 0.25, t, 98); s.tone(116, 'triangle', 0.22, v * 0.25, t + 0.26, 102);
  }

  // ---------------------------------------------------------------- helpers
  const hum = () => ctx.pHuman();
  function ensureRig() {
    const h = hum();
    if (rigFor !== h) { rig = new WaterRig(h); rigFor = h; }
    return rig;
  }
  function splashAt(x, y, z, speed) { try { ctx.splash?.(x, y, z, speed); } catch (err) { console.warn('splash', err); } }
  function ripple(x, z, y = S.surf, r1 = 1.4, a = 0.35) { fx.addFoam(x, y + 0.02, z, 0.25, r1, 1.6, a); }
  function setMode(m) {
    const was = S.mode;
    S.mode = m; S.t = 0;
    player.inWater = m;
    if (!m) {
      if (rig) rig.release();
      const h = hum(); if (h?.body) { h.body.rotation.set(0, 0, 0); h.body.position.set(0, 0, 0); }
      if (was && was !== 'fall') { S.wetT = 30; }
      engine(false);
    }
  }
  function enterSwim(kind, y, how) {
    const first = !S.mode || S.mode === 'fall';
    setMode('swim');
    S.kind = kind; S.surf = Q.surfaceY(kind);
    player.deckRoad = null; player.vault = null; player.grounded = false; player.vy = 0; player.vx = player.vz = 0; player.kx = player.kz = 0;
    S.vx = 0; S.vz = 0; S.yy = player.y;
    if (how === 'dunk') S.dunk = 1;
    if (first) { stats.swims++; S.holdOut = 0; S.spaceWas = !!keys.Space; if (kind === 'river') { S.hintT = 0; hint('Space / E at any edge to climb out — hold to get hauled out', 9); } }
  }
  function hint(text, every = 7) { if (S.hintT <= 0) { S.hintT = every; ctx.subtitle?.(text, 2.2); } }
  // where a jet ski is within reach (r m) of (x, z), not ridden
  function nearSki(x, z, r) { let best = null, bd = r; for (const J of skis) { if (J.rider || J.blown) continue; const d = Math.hypot(J.x - x, J.z - z); if (d < bd) { bd = d; best = J; } } return best; }
  function nearPontoon(x, z, r = 3.5) { for (const p of pontoons) if (Math.hypot(p.x - x, p.z - z) < r + 3) return p; return null; }

  // ---------------------------------------------------------------- the player
  function playerUpdate(dt, fwd, str) {
    clock += dt;
    S.hintT -= dt; S.punchT -= dt; S.diveCd -= dt;
    const h = hum();
    if (!S.mode) {
      // on foot / wading: in deep enough water you start swimming (the lagoon's middle, a pond, the river - let go there
      // by a ragdoll, put there by a teleport); a shallow splash as you step into any water
      if (player.driving || player.riding || h?.rag || player.vault) return false;
      let k = Q.kindAt(player.x, player.z);
      if (k && player.y > Q.surfaceY(k) + 0.6) k = null;   // (up on a bridge over it, on the lagoon's boardwalk)
      if (!k && player.grounded && !player.deckRoad) { const D = S.dry || (S.dry = { x: 0, z: 0, y: 0 }); D.x = player.x; D.z = player.z; D.y = player.y; }   // (the last dry spot: haulOut's last resort)
      if (k !== S.footKind) {
        if (k && !S.footKind && player.speed > 1) { splashAt(player.x, Q.surfaceY(k), player.z, 1.2 + player.speed * 0.3); sndSplash(0.4); }
        S.footKind = k;
      }
      if (k && player.speed > 1.2 && (S.wadeT = (S.wadeT || 0) + dt * player.speed) > 1.6) { S.wadeT = 0; ripple(player.x, player.z, Q.surfaceY(k), 1, 0.3); sndStroke(0.05); }
      if (player.down > 0 && player.hp <= 0) return false;
      if (S.hintT <= 0 && nearSki(player.x, player.z, 5.5)) hint('E — take the jet ski', 10);
      const sw = k ? Q.swimmable(player.x, player.z) : null;
      if (!sw) { wetDrip(dt); return false; }
      enterSwim(sw.kind, sw.y, player.vy < -3 ? 'dunk' : null);
      if (player.vy < -3) { splashAt(player.x, sw.y, player.z, -player.vy); sndSplash(1.2); }
    }
    if (h?.rag) { if (S.mode !== 'dead') setMode(null); return false; }   // (a ragdoll has the body: src/ragdoll.js swims it out)
    S.t += dt;
    if (player.hp <= 0 && S.mode !== 'dead') {
      if (S.mode === 'fall') return stepFall(dt, h);
      if (S.js) { S.js.rider = false; S.js.v = 0; S.js = null; S.kind = 'river'; S.surf = RIVER_Y; }   // (shot off the jet ski)
      if (S.mode === 'climb') { S.kind = S.kind || 'river'; }
      dropShark(); setMode('dead'); S.yy = player.y;
    }
    switch (S.mode) {
      case 'fall': return stepFall(dt, h);
      case 'swim': case 'dive': return stepSwim(dt, h, fwd, str);
      case 'climb': return stepClimb(dt, h);
      case 'jetski': return stepRide(dt, h, fwd, str);
      case 'bitten': return stepBitten(dt, h);
      case 'dead': return stepDead(dt, h);
    }
    return false;
  }
  function place(h, x, y, z, heading) {
    h.setPos(x, y, z, heading);
    player.x = x; player.z = z; player.y = y; player.heading = heading;
  }
  function common(h) {
    player.throttle = 0; player.zone = null; player.grounded = false; player.vy = 0; player.stepY = player.stepV = 0;
    player.kx = player.kz = 0;
    if (h) h.root.visible = true;
  }
  // in the air off a bank, a railing, a deck, a jet ski: down into the water (or onto the ground if you missed it)
  function stepFall(dt, h) {
    common(h);
    S.fallT += dt;
    S.vy -= 13 * dt;
    const nx = player.x + S.vx * dt, nz = player.z + S.vz * dt, ny = player.y + S.vy * dt;
    _p.x = nx; _p.z = nz;
    if (S.fallT > 0.4) col.resolve(_p, 0.3, ny, 1.7);      // (clear of the railing you went over first)
    const k = Q.kindAt(_p.x, _p.z), sw = k ? Q.swimmable(_p.x, _p.z) : null;
    // a bridge deck under you on the way down (it spans the river: the water is under it, not here)
    if (k === 'river' && Q.underDeck(_p.x, _p.z)) {
      const dy = W.groundY(_p.x, _p.z);
      if (player.y >= dy - 0.05 && ny <= dy) { player.x = _p.x; player.z = _p.z; player.y = dy; player.vy = 0; player.grounded = true; setMode(null); return false; }
    }
    player.x = _p.x; player.z = _p.z; player.y = ny;
    player.vy = S.vy;
    if (sw && ny <= sw.y - 0.2) {                          // in
      const sp = Math.hypot(S.vx, S.vz, S.vy);
      splashAt(player.x, sw.y, player.z, Math.max(3, -S.vy)); sndSplash(Math.min(2, sp / 6));
      fx.addFoam(player.x, sw.y + 0.02, player.z, 0.5, 3 + sp * 0.15, 2.4, 0.6);
      if (S.fallFrom - sw.y > 14 && -S.vy > 16) ctx.hurtPlayer?.(Math.min(30, (-S.vy - 16) * 3), player.x, player.z + 0.01, 'water');   // (a belly flop from a great height)
      const hv = Math.hypot(S.vx, S.vz);
      enterSwim(sw.kind, sw.y, 'dunk');
      S.vx = S.vx / (hv || 1) * Math.min(hv, 2); S.vz = S.vz / (hv || 1) * Math.min(hv, 2);
      return finishSwimPose(h, 0, dt);
    }
    let gy = k ? Q.surfaceY(k) - 0.3 : W.groundY(player.x, player.z);
    // a lower deck on the way down (off the expressway onto a ramp under it): you land on it, and walk it from there
    const DK = world.decks, deckY = DK ? DK.topBelow(player.x, player.z, player.y - S.vy * dt + 0.05) : -Infinity;
    let deckRoad = null;
    if (deckY > gy && deckY > -Infinity) {
      const s = DK.support(player.x, player.z, deckY, W.groundY(player.x, player.z), null);
      if (s === s && DK.hit >= 0) { gy = deckY; deckRoad = DK.segRoad(DK.hit); }
    }
    if ((!sw || deckRoad) && ny <= gy) {                   // missed the water: on the ground (or wading in the shallows, or a deck)
      player.y = gy; player.vy = 0; player.grounded = true; player.deckRoad = deckRoad;
      const hard = -S.vy;
      setMode(null);
      if (hard > 9) ctx.hurtPlayer?.(Math.min(60, (hard - 9) * 6), player.x + Math.sin(player.heading), player.z + Math.cos(player.heading), 'knockoff');
      return false;
    }
    // windmilling on the way down
    const r = ensureRig();
    h.setPos(player.x, player.y, player.z, player.heading);
    h.update(dt, 0, 'walk');
    if (r.ok) { thrash(P, S.t * 0.55); P.tilt = 0.1; P.roll *= 0.3; r.pose(P); }
    return true;
  }
  const _p = { x: 0, z: 0 };
  function stepSwim(dt, h, fwd, str) {
    common(h);
    if (exitKeys(dt)) return stepClimb(0, h);              // (Space at an edge / E or Space held: out - f0019)
    const diving = S.mode === 'dive';
    // input: camera-relative, as on foot
    const fxx = Math.sin(ctx.cam.yaw), fzz = Math.cos(ctx.cam.yaw);
    let mx = fxx * fwd + (-fzz) * str, mz = fzz * fwd + fxx * str;
    const ml = Math.hypot(mx, mz);
    const fast = keys.ShiftLeft || keys.ShiftRight;
    const sp = diving ? SWIM.dive : fast ? SWIM.fast : SWIM.v;
    let tvx = 0, tvz = 0;
    if (ml > 0) { tvx = mx / ml * sp; tvz = mz / ml * sp; }
    if (diving && ml === 0) { tvx = Math.sin(player.heading) * sp * 0.6; tvz = Math.cos(player.heading) * sp * 0.6; }
    const k = Math.min(1, dt * 2.2);
    S.vx += (tvx - S.vx) * k; S.vz += (tvz - S.vz) * k;
    const v = Math.hypot(S.vx, S.vz);
    if (v > 0.25) { const th = Math.atan2(S.vx, S.vz); player.heading += wrap(th - player.heading) * Math.min(1, dt * 4); }
    // dive: C / Ctrl, for a moment
    if (!diving && (keys.KeyC || keys.ControlLeft) && S.diveCd <= 0 && S.dunk <= 0) { S.mode = 'dive'; S.diveT = 0; stats.dives++; sndStroke(0.18); fx.addFoam(player.x, S.surf + 0.02, player.z, 0.3, 1.6, 1.4, 0.45); }
    if (S.mode === 'dive') { S.diveT += dt; if (S.diveT > SWIM.diveT || (S.diveT > 0.5 && !(keys.KeyC || keys.ControlLeft))) { S.mode = 'swim'; S.diveCd = SWIM.diveCd; ripple(player.x, player.z, S.surf, 1.8, 0.45); sndStroke(0.12); } }
    // move, staying in this water (the river's bank stops you; a pond / the lagoon's shallows put you on your feet)
    const ox = player.x, oz = player.z;
    let nx = ox + S.vx * dt, nz = oz + S.vz * dt;
    const kn = Q.kindAt(nx, nz);
    if (kn !== S.kind) {
      if (S.kind !== 'river' && !kn && ctx.standable(nx, nz)) { setMode(null); player.x = nx; player.z = nz; player.y = W.groundY(nx, nz); player.grounded = true; return false; }
      if (Q.kindAt(nx, oz) === S.kind) nz = oz; else if (Q.kindAt(ox, nz) === S.kind) nx = ox; else { nx = ox; nz = oz; }
      if (S.kind === 'river' && S.mode === 'swim') hint('E — climb out', 6);
    }
    _p.x = nx; _p.z = nz;
    if (col.resolve(_p, 0.35, S.surf - 1.2, 1.6) && Q.kindAt(_p.x, _p.z) === S.kind) { nx = _p.x; nz = _p.z; }
    else if (Q.kindAt(_p.x, _p.z) !== S.kind) { /* keep nx/nz */ }
    player.x = nx; player.z = nz;
    if (S.kind !== 'river') {                              // the shallows: back on your feet
      const d = Q.depthAt(nx, nz, S.kind);
      if (d < SWIM_DEPTH - 0.12 && S.mode === 'swim') { setMode(null); player.y = W.groundY(nx, nz) - (S.kind === 'lagoon' ? 0.5 : 0); player.grounded = true; return false; }
    }
    if (S.kind === 'river') {
      S.riverT += dt;
      if (S.hintT <= 0 && Q.climbOut(nx, nz, 2.0)) hint('E — climb out', 9);
      else if (S.hintT <= 0 && nearSki(nx, nz, 3)) hint('E — get on the jet ski', 9);
    }
    player.speed = v; player.vx = player.vz = 0;
    // the stroke: splashes and ripples
    S.stroke += dt * (0.75 + 0.55 * Math.min(1, v / SWIM.fast));
    if (v > 0.4 && !diving) {
      if ((S.dripT -= dt) <= 0) {
        S.dripT = 0.5 / (0.75 + 0.55 * Math.min(1, v / SWIM.fast));
        const side = Math.sin(S.stroke * Math.PI * 2) > 0 ? 1 : -1, hx = Math.cos(player.heading) * side * 0.3, hz = -Math.sin(player.heading) * side * 0.3;
        const ax = player.x + Math.sin(player.heading) * 0.6 + hx, az = player.z + Math.cos(player.heading) * 0.6 + hz;
        for (let i = 0; i < 4; i++) fx.addSpray(ax, S.surf + 0.1, az, (R() - 0.5) * 0.8, 1.2 + R() * 1.2, (R() - 0.5) * 0.8, 0.45 + R() * 0.4, S.surf, 0.55);
        ripple(ax, az, S.surf, 0.9, 0.3);
        sndStroke(fast ? 0.08 : 0.055);
      }
      if ((S.wakeT = (S.wakeT || 0) - dt) <= 0) { S.wakeT = 0.3; fx.addFoam(player.x - Math.sin(player.heading) * 0.9, S.surf + 0.02, player.z - Math.cos(player.heading) * 0.9, 0.3, 1.1, 1.8, 0.28); }
    } else if (!diving && (S.dripT -= dt) <= 0) { S.dripT = 1.1; ripple(player.x, player.z, S.surf, 1.3, 0.22); }
    S.w += ((v > 0.45 && !diving ? 1 : 0) - S.w) * Math.min(1, dt * 3);
    return finishSwimPose(h, v, dt);
  }
  function finishSwimPose(h, v, dt) {
    const diving = S.mode === 'dive';
    const r = ensureRig();
    // heights: treading, shoulders at the surface; swimming, the back awash; diving, under; dunked: coming up
    const bob = Math.sin(clock * 2.1) * 0.035;
    let y = lerp(S.surf - 1.42, S.surf - 1.05, S.w) + bob;
    if (diving) y = S.surf - 1.0 - 1.4 * Math.min(1, S.diveT / 0.5);
    if (S.dunk > 0) { S.dunk -= dt * 1.3; y -= 1.6 * Math.max(0, S.dunk); }
    if (S.mode === 'bitten') y = S.surf - 1.35;
    // (eased: wading in to swimming depth, coming up from a dive)
    S.yy = Number.isFinite(S.yy) && Math.abs(S.yy - y) < 4 ? S.yy + (y - S.yy) * Math.min(1, dt * 6) : y;
    place(h, player.x, S.yy, player.z, player.heading);
    h.update(dt, 0, 'walk');
    if (r.ok) {
      freestyle(PA, S.stroke, Math.min(1, v / SWIM.fast));
      S.treadC += dt * (1 + 1.3 * S.panic);                // (a fin about: treading faster)
      tread(PB, S.treadC);
      lerpPose(P, PB, PA, S.w);
      if (S.panic > 0.02) { const k = Math.max(-1.1, Math.min(1.1, S.sharkYaw)) * S.panic; P.head.y += k * 0.6; P.neck.y += k * 0.4; P.head.x -= 0.15 * S.panic; }   // (looking round at it, chin up)
      if (diving) { P.tilt = 1.75; P.head.set(0.3, 0, 0); }
      if (S.punchT > 0) { const k = Math.sin(Math.PI * (1 - S.punchT / 0.3)); P.arm[1].up.set(-0.15, 0.2 * k, 1); P.arm[1].lo.set(-0.1, 0.25 * k, 1); P.tilt = Math.min(P.tilt, 0.5); }
      r.pose(P);
    }
    return true;
  }
  function stepClimb(dt, h) {
    common(h);
    const C = S.climb, k = Math.min(1, S.t / SWIM.climbT);
    const up = Math.min(1, k / 0.7), e = up * up * (3 - 2 * up), across = Math.max(0, (k - 0.35) / 0.65);
    const x = lerp(C.x0, C.x1, across * across * (3 - 2 * across)), z = lerp(C.z0, C.z1, across * across * (3 - 2 * across));
    const y = lerp(C.y0, C.y1, e);
    player.speed = 0;
    place(h, x, y, z, C.h);
    h.update(dt, 0, 'walk');
    const r = ensureRig();
    if (r.ok && k < 1) { climb(P, k); r.pose(P); }
    if (k >= 1) {
      setMode(null);
      player.y = C.y1; player.grounded = true; player.vy = 0; player.deckRoad = null; S.footKind = Q.kindAt(x, z);
      stats.climbs++;
      for (let i = 0; i < 10; i++) fx.addSpray(x + (R() - 0.5) * 0.4, y + 0.3 + R() * 1.2, z + (R() - 0.5) * 0.4, (R() - 0.5) * 0.4, -0.5, (R() - 0.5) * 0.4, 0.7, C.y1, 0.6);
    }
    return true;
  }
  // ---- getting out anywhere (f0019): E or Space at ANY edge climbs out - a bank, steps, a pontoon, over a seawall's
  // railing; with nothing within reach, holding E / Space for HOLD_OUT s hauls you out at the nearest dry spot (or,
  // failing even that, where you went in). You are never stuck in the water.
  const HOLD_OUT = 1.0;
  function tryExit() {
    const hx = Math.sin(player.heading), hz = Math.cos(player.heading);
    const to = Q.climbOut(player.x, player.z, 2.4, hx, hz) || Q.climbOutOver(player.x, player.z, 4.5, hx, hz);
    if (!to) return false;
    startClimb({ x: to.x, z: to.z, y: to.y });
    return true;
  }
  function haulOut() {
    let to = Q.nearestExit(player.x, player.z, 400);
    if (!to && S.dry) to = S.dry;
    if (!to) return false;
    stats.hauled = (stats.hauled || 0) + 1;
    if (Math.hypot(to.x - player.x, to.z - player.z) < 6) { startClimb({ x: to.x, z: to.z, y: to.y }); return true; }
    // further off: out of the water there (a quick climb from the edge at that spot)
    dropShark();
    ripple(player.x, player.z, S.surf, 2, 0.5);
    const ax = to.x - player.x, az = to.z - player.z, al = Math.hypot(ax, az) || 1;
    player.x = to.x - ax / al * 1.2; player.z = to.z - az / al * 1.2; player.heading = Math.atan2(ax, az);
    startClimb({ x: to.x, z: to.z, y: to.y });
    ctx.subtitle?.('You haul yourself out at the nearest bank.', 2);
    return true;
  }
  function exitKeys(dt) {
    const held = !!(keys.Space || keys.KeyE);
    if (keys.Space && !S.spaceWas && tryExit()) { S.spaceWas = true; S.holdOut = 0; return true; }   // (E: main.js -> interact())
    S.spaceWas = !!keys.Space;
    S.holdOut = held ? (S.holdOut || 0) + dt : 0;
    if (S.holdOut >= HOLD_OUT) { S.holdOut = 0; if (haulOut()) return true; }
    return false;
  }
  function startClimb(to) {
    const hd = Math.atan2(to.x - player.x, to.z - player.z);
    S.climb = { x0: player.x, z0: player.z, y0: player.y, x1: to.x, z1: to.z, y1: to.y, h: hd };
    if (Z.attacked && player.hp > 0) { Z.attacked = false; Z.escapeT = 1.1; Z.escTry = 0; }   // (out after a bull shark had a go: an onlooker has a word)
    dropShark();
    setMode('climb');
    player.inWater = 'climb';
    sndStroke(0.2);
    ripple(player.x, player.z, S.surf, 2, 0.5);
  }
  function stepDead(dt, h) {
    common(h);
    player.speed = 0;
    if (S.kind && S.kind !== 'river') { /* in a pond: the same float */ }
    place(h, player.x + Math.sin(clock * 0.3) * 0.002, S.surf - 1.0, player.z, player.heading);
    h.update(dt, 0, 'walk');
    const r = ensureRig(); if (r.ok) { floatDead(P, clock); r.pose(P); }
    if (player.hp > 0) setMode(null);                     // (respawned)
    return true;
  }
  function stepBitten(dt, h) {
    common(h);
    const s = S.shark;
    if (!s || !s.held) { setMode('swim'); S.vx = S.vz = 0; return finishSwimPose(h, 0, dt); }
    // dragged by the snout
    const sx = s.x + Math.sin(s.heading) * SHARK.len * 0.42, sz = s.z + Math.cos(s.heading) * SHARK.len * 0.42;
    player.x += (sx - player.x) * Math.min(1, dt * 8); player.z += (sz - player.z) * Math.min(1, dt * 8);
    player.speed = 0;
    player.y = S.surf - 1.3 + Math.sin(clock * 13) * 0.12;
    h.setPos(player.x, player.y, player.z, player.heading + Math.sin(clock * 9) * 0.35);
    h.update(dt, 0, 'walk');
    const r = ensureRig(); if (r.ok) { thrash(P, clock); r.pose(P); }
    if ((S.dripT -= dt) <= 0) { S.dripT = 0.12; for (let i = 0; i < 3; i++) fx.addSpray(player.x + (R() - 0.5), S.surf + 0.1, player.z + (R() - 0.5), (R() - 0.5) * 2, 2 + R() * 3, (R() - 0.5) * 2, 1.2, S.surf); ripple(player.x + (R() - 0.5) * 1.2, player.z + (R() - 0.5) * 1.2, S.surf, 1.8, 0.12); }   // (churn, not a glow: they overlap)
    ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + dt * 0.8);
    return true;
  }
  // ---------------------------------------------------------------- riding
  function stepRide(dt, h, fwd, str) {
    common(h);
    const J = S.js;
    const input = { throttle: fwd > 0, brake: fwd < 0, steer: -str, boost: keys.ShiftLeft || keys.ShiftRight };
    const tr = ctx.traffic?.();
    const ev = stepJetski(J, dt, input, {
      surfaceY: RIVER_Y, rnd: R,
      open: (x, z) => Q.kindAt(x, z) === 'river',
      resolve: (p, r, y) => col.resolve(p, r, y - 0.2, 1.4),
      wakes: (x, z) => ferryWake(tr, x, z, J),
      ferries: ferryBoxes(tr),
    });
    for (const e of ev) {
      if (e === 'bounce' || e === 'hop') { stats.bounces += e === 'bounce'; sprayBurst(J, e === 'bounce' ? 14 : 6, 1); }
      else if (e === 'land') { sprayBurst(J, 18, 1.4); splashAt(J.x, RIVER_Y, J.z, 3); sndSplash(0.8); ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.25); }
      else if (e === 'bank') { ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.1); sfx?.ctx && sfx.noise?.(0.15, 0.2, 400, 'lowpass'); }
      else if (e === 'crash') { crashOff(J); return true; }
    }
    // the camera behind the rider: look round and it holds, then swings back (as in a car: src/drivecam.js)
    rideCam(ctx.cam, J.heading, Math.abs(J.v), dt, keys);
    player.speed = Math.abs(J.v); player.throttle = input.throttle ? 1 : 0;
    placeSki(J, dt);
    const seatY = J.mesh.position.y + 0.8;
    place(h, J.x - Math.sin(J.heading) * 0.32, seatY - 0.95, J.z - Math.cos(J.heading) * 0.32, J.heading);   // (forward on the saddle: hands on the bars)
    h.update(dt, 0, 'walk');
    h.body.rotation.set(-J.pitch, 0, J.lean);
    const r = ensureRig();
    if (r.ok) {
      jetskiPose(P, -str * 0.9, Math.min(1, Math.abs(J.v) / JS.vmax));
      // both hands on the grips of the bars (src/water/jetski.js makeJetskiMesh: +-0.36, 0.92, 0.3), wherever the hull is
      J.mesh.updateMatrixWorld(true);
      P.arm[0].hand = J.mesh.localToWorld(_gripL.set(0.36, 0.92, 0.3)); P.arm[1].hand = J.mesh.localToWorld(_gripR.set(-0.36, 0.92, 0.3));
      r.pose(P);
      P.arm[0].hand = P.arm[1].hand = null;   // (the other water poses keep their own arms)
    }
    // wake and spray
    const sp = Math.abs(J.v);
    if (sp > 1.5 && J.air <= 0) {
      J.wakeCd -= dt;
      if (J.wakeCd <= 0) {
        J.wakeCd = 0.05 + 0.25 / (1 + sp);
        const bx = J.x - Math.sin(J.heading) * 1.6, bz = J.z - Math.cos(J.heading) * 1.6;
        fx.trail(J, 0, bx, RIVER_Y + 0.03, bz, 0.4, 1.2 + sp * 0.06, 2.2 + sp * 0.05, Math.min(0.3, 0.14 + sp * 0.01), 1.2);   // (a band: fx.js trail)
        // the bow wave either side
        for (const s of [-1, 1]) fx.addFoam(J.x + Math.cos(J.heading) * s * 0.7, RIVER_Y + 0.03, J.z - Math.sin(J.heading) * s * 0.7, 0.2, 0.6 + sp * 0.04, 1.2, 0.25);
      }
      if (sp > 6) sprayBurst(J, Math.min(4, Math.floor(sp / 5)), 0.6);
    }
    engine(true, J.rpm, Math.min(1, sp / JS.vmax));
    return true;
  }
  function sprayBurst(J, n, k) {
    const hx = Math.sin(J.heading), hz = Math.cos(J.heading), sp = Math.abs(J.v);
    for (let i = 0; i < n; i++) {
      const bx = J.x - hx * 1.55, bz = J.z - hz * 1.55;
      fx.addSpray(bx + (R() - 0.5) * 0.4, RIVER_Y + 0.25, bz + (R() - 0.5) * 0.4, -hx * sp * (0.25 + R() * 0.2) * k + (R() - 0.5) * 1.5, (2 + R() * 3) * k, -hz * sp * (0.25 + R() * 0.2) * k + (R() - 0.5) * 1.5, 0.45 + R() * 0.6, RIVER_Y, 0.45);
    }
  }
  function placeSki(J, dt) {
    const bob = J.rider ? 0 : Math.sin(clock * 1.4 + J.phase) * 0.04;
    J.mesh.position.set(J.x, RIVER_Y - JS.hull + J.hy + bob + (J.rider ? 0.02 : 0), J.z);
    J.mesh.rotation.set(-J.pitch + (J.rider ? 0 : Math.sin(clock * 1.1 + J.phase) * 0.03), J.heading, J.lean + (J.rider ? 0 : Math.sin(clock * 0.9 + J.phase) * 0.04), 'YXZ');
  }
  function mountSki(J) {
    J.rider = true; S.js = J; J.v = 0; J.vs = 0; J.yawV = 0; J.hy = 0; J.vy = 0; J.air = 0;
    dropShark();
    setMode('jetski');
    player.deckRoad = null; player.vault = null;
    stats.rides++;
    ctx.subtitle?.('W throttle · A/D steer · Shift boost · E to get off', 3.2);
    engine(true, 0.2, 0);
    ripple(J.x, J.z, RIVER_Y, 2, 0.45);
  }
  function crashOff(J) {
    stats.crashes++;
    const sp = Math.abs(J.v);
    J.rider = false; S.js = null;
    engine(false);
    ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.5);
    splashAt(J.x, RIVER_Y, J.z, 5);
    sndSplash(1.4);
    // thrown forward over the bars
    const hx = Math.sin(J.heading), hz = Math.cos(J.heading);
    setMode('fall');
    S.vx = hx * sp * 0.55; S.vz = hz * sp * 0.55; S.vy = 3.5 + sp * 0.12; S.fallT = 0.3; S.fallFrom = player.y;
    player.y = RIVER_Y + 0.8;
    ctx.hurtPlayer?.(8 + sp * 0.6, player.x - hx, player.z - hz, 'jetski');
    ctx.subtitle?.(sp > 14 ? 'You stacked the jet ski at full noise.' : 'Thrown off the jet ski!', 2.2);
    J.v = 0; J.vs = 0; J.yawV = 0;
  }
  function getOff() {
    const J = S.js; if (!J) return false;
    if (Math.abs(J.v) > 4) { ctx.subtitle?.('Slow down to get off.', 1.5); return true; }
    J.rider = false; S.js = null; J.v = 0;
    engine(false);
    const hx = Math.sin(J.heading), hz = Math.cos(J.heading);
    // beside a bank or a pontoon: step up onto it; else slide off into the water
    const to = Q.climbOut(J.x, J.z, 3.6, -hz, hx);
    player.x = J.x; player.z = J.z; player.y = RIVER_Y - 0.6;
    if (to) { S.surf = RIVER_Y; S.kind = 'river'; startClimb({ x: to.x, z: to.z, y: to.y }); S.t = SWIM.climbT * 0.35; return true; }
    player.x = J.x + Math.cos(J.heading) * 1.1; player.z = J.z - Math.sin(J.heading) * 1.1;
    enterSwim('river', RIVER_Y, 'dunk');
    S.dunk = 0.4;
    splashAt(player.x, RIVER_Y, player.z, 2); sndSplash(0.6);
    return true;
  }
  // CityCats (src/osm/traffic.js ferries): their hulls, and the wake they leave (a V behind them, ~19.5 degrees each side)
  const _fb = [];
  function ferryBoxes(tr) {
    _fb.length = 0;
    for (const F of tr?.ferries || []) { const m = F.mesh; if (!m) continue; _fb.push({ x: m.position.x, z: m.position.z, yaw: F.yaw, len: 25.5, wid: 6.7 }); }
    // the Water Police launches (src/ferry/police.js) are hard too: a jet ski hits them like a ferry
    for (const L of tr?.policeBoats || []) if (L.on) _fb.push({ x: L.x, z: L.z, yaw: L.h, len: 11, wid: 3.6 });
    return _fb;
  }
  function ferryWake(tr, x, z, J) {
    let best = 0;
    for (const F of tr?.ferries || []) {
      if (!F.mesh || F.v < 2) continue;
      const fx0 = Math.sin(F.yaw), fz0 = Math.cos(F.yaw), dx = x - F.mesh.position.x, dz = z - F.mesh.position.z;
      const al = dx * fx0 + dz * fz0, la = dx * fz0 - dz * fx0;
      if (al > -10 || al < -90) continue;
      const arm = 3.5 + (-al - 10) * 0.36, off = Math.abs(Math.abs(la) - arm);
      if (off < 1.2) { const k = (1 - off / 1.2) * Math.min(1, F.v / 6) * (1 - (-al - 10) / 90); if (k > best) best = k; }
    }
    // (once per crossing: the wake can't keep launching you while you ride along its crest)
    if (best > 0.15) { if (J._wk) return 0; J._wk = true; return best; }
    J._wk = false;
    return 0;
  }

  // ---------------------------------------------------------------- sharks
  // (src/water/sharks.js: the timing, the brain, the body. Swim in the river long enough and a group comes; where they
  //  came is their territory until you leave it; the onlookers' lines: src/water/shark_lines.js)
  function dropShark() {
    if (S.shark) { S.shark.held = false; S.shark = null; }
    for (const s of sharks) if (s.st !== 'gone' && s.st !== 'flee' && s.st !== 'peel') { s.st = 'flee'; s.t = 0; s.held = false; }
  }
  function liveHunters() { let n = 0; for (const s of sharks) if (s.st !== 'flee' && s.st !== 'gone' && s.st !== 'peel') n++; return n; }
  function freeSlot() {
    for (let i = 0; i < pool.n; i++) { let used = false; for (const o of sharks) if (o.slot === i) used = true; if (!used) return i; }
    return -1;
  }
  function addShark(x, z, heading, st) {
    const i = freeSlot(); if (i < 0) return null;
    const s = newShark(nextId++, x, z, heading);
    s.slot = i; s.st = st;
    s.rOff = TERRITORY.rOff[0] + R() * (TERRITORY.rOff[1] - TERRITORY.rOff[0]);
    s.surf = 0; s.rise = -0.75;                            // (out of the murk: the fin rises over SHARK.surface s)
    sharks.push(s); stats.sharks++;
    return s;
  }
  // a hunter surfaces ahead of you or off to the side (where you look, or where you swim), 18-24 m off, in the river and
  // in the territory: never on top of you, never only behind the camera. k: which of the group (each next one from the
  // other side: left, right, left...)
  function spawnHunter(T, k = 0) {
    const look = ctx.cam.yaw, swim = Math.hypot(S.vx, S.vz) > 0.4 ? Math.atan2(S.vx, S.vz) : look;
    const side = k ? (k % 2 ? 1 : -1) * TERRITORY.cone * (0.45 + 0.4 * R()) : 0;
    for (let tries = 0; tries < 36; tries++) {
      const base = tries % 3 === 2 ? swim : look;
      const a = base + (tries < 12 && k ? side + (R() * 2 - 1) * 0.3 : (R() * 2 - 1) * TERRITORY.cone * (tries < 24 ? 1 : 1.5));
      const d = SHARK.far[0] + R() * (SHARK.far[1] - SHARK.far[0]);
      const x = player.x + Math.sin(a) * d, z = player.z + Math.cos(a) * d;
      if (Q.kindAt(x, z) !== 'river' || Q.bankDist(x, z, 8) < 4) continue;
      if (T && Math.hypot(x - T.x, z - T.z) > T.r + TERRITORY.grace) continue;
      const s = addShark(x, z, Math.atan2(player.x - x, player.z - z) + (R() - 0.5) * 0.9, 'approach');
      if (s) { s.hunter = true; s.spawnD = d; s.spawnA = wrap(a - look); stats.hunters++; stats.maxSharks = Math.max(stats.maxSharks, liveHunters()); }
      return s;
    }
    return null;
  }
  // a ferry berth, a pontoon or a stopped boat within TERRITORY.berthClear of (x, z): no encounter starts here
  function nearBerth(x, z) {
    const c = TERRITORY.berthClear;
    for (const b of berths) if (Math.abs(b.x - x) < c && Math.abs(b.z - z) < c && Math.hypot(b.x - x, b.z - z) < c) return true;
    for (const p of pontoons) if (Math.hypot(p.x - x, p.z - z) < c + 4.5) return true;   // (the jet skis' pontoons)
    const tr = ctx.traffic?.();
    for (const F of tr?.ferries || []) {
      // the ferries' own berths (src/ferry/*: every stop of its line, its pontoon), and the boat itself when stopped
      const st = F.line?.stops;
      if (st) for (const B of st) { const P = B.pontoon || B; if (rectNear(x, z, P.x, P.z, P.heading || 0, (P.len || 0) / 2, (P.wid || 0) / 2, c)) return true; }
      const fx0 = F.B ? F.B.x : F.mesh?.position.x, fz0 = F.B ? F.B.z : F.mesh?.position.z;
      if (fx0 != null && Math.abs(F.B ? F.B.u : F.v || 0) < 0.5 && rectNear(x, z, fx0, fz0, F.B ? F.B.heading : F.yaw || 0, 12.5, 3.5, c)) return true;
    }
    for (const L of tr?.policeBoats || []) if (L.on && Math.abs(L.v || 0) < 0.5 && Math.hypot(L.x - x, L.z - z) < c + 5.5) return true;
    return false;
  }
  // (x, z) within pad m of a box centred (cx, cz), turned h, half-length hl along it, half-width hw across
  function rectNear(x, z, cx, cz, h, hl, hw, pad) {
    const dx = x - cx, dz = z - cz;
    if (Math.abs(dx) > hl + hw + pad || Math.abs(dz) > hl + hw + pad) return false;
    const s = Math.sin(h), c = Math.cos(h), al = Math.abs(dx * s + dz * c) - hl, ac = Math.abs(dx * c - dz * s) - hw;
    return Math.hypot(Math.max(0, al), Math.max(0, ac)) < pad;
  }
  // a territory for the group that's coming: round where you are (the river there), fixed for the encounter
  function startTerritory(hour) {
    let x = player.x, z = player.z;
    if (Q.kindAt(x, z) !== 'river') {
      let found = false;
      for (let r = 2; r < 40 && !found; r += 2) for (let a = 0; a < 6.283 && !found; a += 0.4) if (Q.kindAt(x + Math.cos(a) * r, z + Math.sin(a) * r) === 'river') { x += Math.cos(a) * r; z += Math.sin(a) * r; found = true; }
    }
    terr.x = x; terr.z = z; terr.on = true; terr.fade = 1; terr.t = 0;
    Z.met = true; Z.first = true; Z.hold = 0; Z.group = groupSize(hour, PHONE, R); Z.arrived = 0; Z.bites = 0; Z.done = false; Z.att = null; Z.turnCd = 0; Z.leader = null;
    sharkCd = 0; stats.territories++;
  }
  // the territory's done (you swam out of it, got out, or died): they peel off / flee, the ring fades; the next lot
  // after nextWait() more swimming
  function endTerritory(hour) {
    terr.on = false; Z.swimT = 0; Z.wait = nextWait(hour, R); Z.zoneLine = 0;
  }
  // debug / tests: one hunting you now, wherever you are (no territory)
  function spawnShark() {
    if (sharks.length >= pool.n) return null;
    const s = spawnHunter(null);
    if (s) s.free = true;
    return s;
  }
  // who says it: the nearest onlooker on the bank (a pedestrian, by their body), a ferry going by if it's nearer,
  // else someone on the nearest bank (heard, not seen)
  const _spk = { x: 0, z: 0, female: null, ferry: false, key: '' };
  function speaker(maxD = 75) {
    let best = null, bd = maxD, ferry = null;
    const peds = ctx.peds?.();
    if (peds?.list) for (const p of peds.list) {
      if (p.wade || p.down > 0 || p.mode === 'gone') continue;
      if (Math.abs(p.x - player.x) > bd || Math.abs(p.z - player.z) > bd) continue;
      const e = Math.hypot(p.x - player.x, p.z - player.z); if (e < bd) { bd = e; best = p; }
    }
    for (const F of ctx.traffic?.()?.ferries || []) {
      const m = F.mesh; if (!m) continue;
      const e = Math.hypot(m.position.x - player.x, m.position.z - player.z); if (e < bd) { bd = e; ferry = m.position; }
    }
    if (ferry) { _spk.x = ferry.x; _spk.z = ferry.z; _spk.female = null; _spk.ferry = true; _spk.key = 'ferry'; return _spk; }
    if (best) { _spk.x = best.x; _spk.z = best.z; _spk.female = typeof best.h?.look?.female === 'boolean' ? best.h.look.female : null; _spk.ferry = false; _spk.key = 'ped' + (best.seq || 0); return _spk; }
    // (the nearest bank: looked up again only when you've moved 10 m)
    if (!_bank.ok || Math.abs(player.x - _bank.px) + Math.abs(player.z - _bank.pz) > 10) {
      const to = Q.nearestExit(player.x, player.z, 140);
      _bank.px = player.x; _bank.pz = player.z; _bank.ok = !!to; if (to) { _bank.x = to.x; _bank.z = to.z; }
    }
    if (_bank.ok) { _spk.x = _bank.x; _spk.z = _bank.z; _spk.female = null; _spk.ferry = false; _spk.key = 'bank'; return _spk; }
    return null;
  }
  const _bank = { ok: false, px: 0, pz: 0, x: 0, z: 0 };
  function speak(bank) {
    if (!sharkVoice.can(bank)) return null;
    const sp = speaker(); if (!sp) return null;
    const L = sharkVoice.say(bank, sp, !!hum()?.look?.female);
    if (L) stats.lines++;
    return L;
  }
  function bloodFoam(x, z, n, big) {
    for (let i = 0; i < n; i++) fx.addFoam(x + (R() - 0.5) * 1.6, RIVER_Y + 0.025, z + (R() - 0.5) * 1.6, 0.3, big ? 2.6 + R() : 1.4 + R() * 0.6, big ? 3.2 : 2, big ? 0.65 : 0.4, TINT_BLOOD);
    if (big) for (let i = 0; i < 8; i++) fx.addSpray(x + (R() - 0.5), RIVER_Y + 0.1, z + (R() - 0.5), (R() - 0.5) * 3, 2.5 + R() * 3, (R() - 0.5) * 3, 1.1, RIVER_Y, 0.7, TINT_BLOOD);
  }
  // one env object for every shark step (no allocation per frame)
  const sharkOpen = (x, z) => Q.kindAt(x, z) === 'river';
  const _env = { px: 0, pz: 0, inWater: false, inZone: true, under: false, rnd: R, open: sharkOpen, mayAttack: true };
  function updateSharks(dt) {
    sharkVoice.update(dt);
    const swimming = (S.mode === 'swim' || S.mode === 'dive' || S.mode === 'bitten') && S.kind === 'river';
    const alive = player.hp > 0;
    const hour = ctx.hour ? ctx.hour() : 12;
    sharkCd -= dt;
    // the swim timer: counts while you swim in the river (never the lagoon, a pond, a fountain) and no territory is on;
    // out of the water it waits, and after TERRITORY.outReset s out you start from scratch
    if (swimming && alive) { Z.outT = 0; if (!terr.on) Z.swimT += dt; }
    else if ((Z.outT += dt) > TERRITORY.outReset) { Z.swimT = 0; Z.met = false; }
    // they come: long enough in the water, clear of the ferry berths, pontoons and stopped boats (else when you're clear)
    if (!terr.on && swimming && alive && Z.swimT >= (Z.met ? Z.wait : firstWait(hour)) && !nearBerth(player.x, player.z)) startTerritory(hour);
    // in their territory (+ the grace) they hunt; out of it, or out of the water, it's done
    const inTerr = terr.on && swimming && alive && Math.hypot(player.x - terr.x, player.z - terr.z) < terr.r + TERRITORY.grace;
    if (terr.on && !inTerr) {
      if (!swimming && alive && !Z.attacked && sharks.length) { Z.ambT = 1; Z.ambTry = 0; }   // (out before they had a go: someone points at the fins)
      endTerritory(hour);
    }
    if (!terr.on && terr.fade > 0) terr.fade = Math.max(0, terr.fade - dt / TERRITORY.fade);
    if (inTerr) {
      terr.t += dt;
      if (Z.zoneLine > 0 && (Z.zoneLine -= dt) <= 0 && !speak('zone') && terr.t < 9) Z.zoneLine = 0.3;   // (another line just said: a moment later)
      // (the circling's over: they've sized you up for 15 s - the leader comes straight in, no pass first)
      if (Z.hold > 0 && (Z.hold -= dt) <= 0 && Z.leader && Z.leader.st === 'circle') Z.leader.passed = true;
      const live = liveHunters();
      // the group: one after another, each from another side, up to its size (a phone 2, by day 2-3, at night 3-4);
      // the first group circles you TERRITORY.circle s before any of them goes for you; once a group has had its bites
      // (TERRITORY.groupBites between them) it leaves, and after SHARK.cool another comes while you stay
      if (Z.done && !live && sharkCd <= 0) { Z.done = false; Z.bites = 0; Z.arrived = 0; Z.group = groupSize(hour, PHONE, R); Z.leader = null; }
      if (!Z.done && Z.arrived < Z.group && live < Math.min(Z.group, maxSharks(hour, PHONE)) && sharkCd <= 0) {
        const s = spawnHunter(terr, Z.arrived);
        if (s) {
          if (!Z.arrived) { Z.leader = s; s.rOff = 0; if (Z.first) { Z.first = false; Z.hold = TERRITORY.circle; Z.zoneLine = 0.8; } }
          // (the first group closes in over the whole hold: slowly, not in a couple of seconds)
          if (Z.hold > 0) s.circleT = Math.max(SHARK.circleT[0], Z.hold - 1.5);
          Z.arrived++; sharkCd = TERRITORY.arrive[0] + R() * (TERRITORY.arrive[1] - TERRITORY.arrive[0]); stats.maxSharks = Math.max(stats.maxSharks, liveHunters());
        }
      }
    }
    if (Z.ambT > 0 && (Z.ambT -= dt) <= 0 && !speak('ambient') && ++Z.ambTry < 12) Z.ambT = 0.3;
    // the onlookers give you a serve now and then while you swim in the river (anywhere in it)
    if (swimming && alive && !S.shark) { if ((Z.mockT -= dt) <= 0) { Z.mockT = 22 + R() * 22; if (!liveHunters()) speak('mock'); } }
    else if (!S.mode) Z.mockT = 6 + R() * 6;
    if (S.mode === 'dead' && Z.attacked && !Z.deadSaid) { Z.deadSaid = true; speak('dead'); }
    if (Z.escapeT > 0 && (Z.escapeT -= dt) <= 0 && !speak('escape') && ++Z.escTry < 12) Z.escapeT = 0.3;   // (another line just said: a moment later)
    let near = 0, charging = false, lookA = 0, lookD = 99, biting = 0;
    const night = ctx.night ? ctx.night() : 0;
    // turns: one of the group at a time makes its pass / charge / bite; the rest circle and dart in, then the next
    Z.turnCd -= dt;
    if (Z.leader && (Z.leader.bites > 0 || !sharks.includes(Z.leader) || !attacking(Z.leader) && Z.leader.st !== 'circle' && Z.leader.st !== 'approach')) Z.leader = null;   // (the leader has had its go: turns)
    if (Z.att && (!attacking(Z.att) || !sharks.includes(Z.att))) { Z.turnCd = Z.att.bitT === Z.att.bites ? TERRITORY.turn[0] + R() * (TERRITORY.turn[1] - TERRITORY.turn[0]) : TERRITORY.turnBit[0] + R() * (TERRITORY.turnBit[1] - TERRITORY.turnBit[0]); Z.att = null; }
    for (let i = sharks.length - 1; i >= 0; i--) {
      const s = sharks[i];
      _env.mayAttack = s.free || (Z.hold <= 0 && Z.turnCd <= 0 && (!Z.att || Z.att === s) && (!Z.leader || Z.leader === s));
      _env.px = player.x; _env.pz = player.z; _env.inWater = swimming && alive; _env.under = S.mode === 'dive';
      _env.inZone = s.free || inTerr;
      const ev = stepShark(s, dt, _env);
      if (!Z.att && !s.free && attacking(s)) { Z.att = s; s.bitT = s.bites; }   // (its turn: the others wait)
      for (const e of ev) {
        if (e.type === 'charge') { ctx.subtitle?.(pick(['The fin turns straight at you!', 'It\'s coming in — dive (C) or punch it on the nose (F)!', 'Bull shark! It\'s charging!']), 2.2); speak('charge'); }
        else if (e.type === 'pass') { stats.passes++; }
        else if (e.type === 'bite') {
          if (S.shark && S.shark !== s) continue;
          stats.bites++; Z.attacked = true; Z.deadSaid = false;
          if (++Z.bites >= TERRITORY.groupBites && !s.free) {   // (the group has had its go: they all leave you)
            Z.done = true; sharkCd = Math.max(sharkCd, SHARK.cool);
            for (const o of sharks) if (o !== s && o.hunter && o.st !== 'gone' && o.st !== 'flee' && o.st !== 'peel') { o.st = 'peel'; o.t = 0; }
            s.bites = Math.max(s.bites, SHARK.give);        // (and this one lets go and goes)
          }
          S.shark = s; setMode('bitten'); S.kind = 'river'; S.surf = RIVER_Y;
          ctx.hurtPlayer?.(e.dmg, s.x, s.z, 'shark');
          splashAt(player.x, RIVER_Y, player.z, 6); sndSplash(1.6);
          bloodFoam(player.x, player.z, 5, true);
          ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.7);
          ctx.subtitle?.(pick(['It\'s got you! Punch it (F)!', 'BULL SHARK! Hit it on the nose!', 'Aaargh! Get it off!']), 2);
          speak('bite');
        } else if (e.type === 'shake') { if (S.shark === s) { ctx.hurtPlayer?.(e.dmg, s.x, s.z, 'shark'); bloodFoam(player.x, player.z, 1, false); } }
        else if (e.type === 'release') {
          if (S.shark === s) {
            S.shark = null; if (S.mode === 'bitten') { setMode('swim'); S.kind = 'river'; S.surf = RIVER_Y; }
            ctx.subtitle?.(e.freed ? 'You belted it off you! Get out of the water!' : 'It lets go... for now. Get to the bank!', 2.4);
            if (alive) speak(e.freed ? 'freed' : 'urge');
          }
        }
        else if (e.type === 'miss') { ctx.subtitle?.('It shot straight over you!', 1.6); }
        else if (e.type === 'peel') { stats.peels++; if (s.hunter && swimming) { ctx.subtitle?.('The fin turns away and sinks back into the murk.', 2.2); speak('peel'); } }
        else if (e.type === 'gone') { /* below */ }
      }
      if (s.st === 'gone') {
        pool.hide(s.slot); sharks.splice(i, 1);
        if ((s.hunter || s.free) && !liveHunters()) { sharkCd = Math.max(sharkCd, SHARK.cool); Z.done = true; }   // (the last of the group gone)
        continue;
      }
      if (s.st === 'bite') biting++;
      // the body: cruising, only the fin cuts the surface; charging, the back rises; biting, it rolls and thrashes;
      // the rest of it is a darker shape in the murky water, close up
      const d = Math.hypot(s.x - player.x, s.z - player.z);
      const y = RIVER_Y - 0.5 + s.rise + (s.st === 'bite' ? Math.sin(clock * 12) * 0.12 : 0);
      const finUp = s.rise > -0.5 || s.st === 'bite';      // (the tall dorsal's tip out of the water)
      s.ny = y; s.nup = d < 160 && finUp;                  // (online: where it is drawn - the others draw the same: the 'shark' relay)
      if (d < 160 && finUp) pool.place(s.slot, s.x, y, s.z, s.st === 'bite' ? Math.sin(clock * 7) * 0.25 : 0, s.heading, s.st === 'bite' ? Math.sin(clock * 10) * 0.7 : Math.sin(s.tail * 0.5) * 0.05,
        Math.sin(s.tail) * (0.35 + 0.1 * Math.min(1, s.v / 6)));
      else pool.hide(s.slot);
      let so = Math.max(0, Math.min(1, 1 - (d - 5) / 15)) * 0.42 * Math.max(0, Math.min(1, 1 + s.rise * 1.2));
      if (s.st === 'charge') so += 0.12 * s.telegraph; else if (s.st === 'bite') so = 0.5;
      so *= 1 - 0.5 * night;
      pool.shade(s.slot, s.x, RIVER_Y + 0.012, s.z, s.heading, so);
      // surfacing: a swirl where it comes up; then the fin's wake, a V of foam, bigger when it charges
      if (!s.swirl && s.surf > 0.45) { s.swirl = true; fx.addFoam(s.x, RIVER_Y + 0.02, s.z, 0.4, 2.4, 2.2, 0.4); fx.addFoam(s.x, RIVER_Y + 0.02, s.z, 0.2, 1.2, 1.4, 0.3); }
      // the V off the dorsal: two bands of wake from either side of the fin, spreading out as they age (fx.js trail:
      // dropped by distance, the wake draw that's already there)
      if (finUp && s.st !== 'bite' && d < 160) {
        const hx = Math.sin(s.heading), hz = Math.cos(s.heading), fxp = s.x + hx * 0.25, fzp = s.z + hz * 0.25, k = s.st === 'charge' ? 1.6 : 1;
        fx.trail(s, 0, fxp + hz * 0.28, RIVER_Y + 0.03, fzp - hx * 0.28, 0.22, 0.9 * k, 2.4, 0.2 * k, 0.7, hz * 0.55, -hx * 0.55);
        fx.trail(s, 1, fxp - hz * 0.28, RIVER_Y + 0.03, fzp + hx * 0.28, 0.22, 0.9 * k, 2.4, 0.2 * k, 0.7, -hz * 0.55, hx * 0.55);
      }
      if (finUp && (s.foamT = (s.foamT || 0) - dt) <= 0 && s.st !== 'gone') {
        s.foamT = s.st === 'charge' ? 0.07 : 0.22;
        fx.addFoam(s.x - Math.sin(s.heading) * 0.2, RIVER_Y + 0.02, s.z - Math.cos(s.heading) * 0.2, 0.15, s.st === 'charge' ? 1.6 : 0.8, 1.4, s.st === 'charge' ? 0.5 : 0.25);
      }
      // someone sees the fin once it's up (you in the water)
      if (!s.spotted && s.surf >= 1 && finUp && s.hunter && swimming) {
        if (speak('spot') || (s.spotTry = (s.spotTry || 0) + dt) > 6) s.spotted = true;   // (another line just said: the next free moment, for a few seconds)
      }
      if (s.st === 'circle' || s.st === 'charge' || s.st === 'approach' || s.st === 'pass') {
        near = Math.max(near, Math.max(0, 1 - d / 30));
        if (d < lookD && d < 25) { lookD = d; lookA = wrap(Math.atan2(s.x - player.x, s.z - player.z) - player.heading); }
      }
      if (s.st === 'charge') charging = true;
    }
    pool.commit();
    stats.biting = Math.max(stats.biting || 0, biting);
    // the swimmer: looks round at a fin close by, strokes / treads faster as it closes in (finishSwimPose)
    S.panic += ((swimming && lookD < 25 ? Math.min(1, 0.35 + (1 - lookD / 25) + (charging ? 0.4 : 0)) : 0) - S.panic) * Math.min(1, dt * 3);
    if (lookD < 25) S.sharkYaw = lookA;
    if (swimming) S.stroke += dt * 0.5 * S.panic;
    // the music: a low pulse while a fin is about, quicker as it closes in
    if (near > 0 && S.mode) {
      pulseT -= dt;
      if (pulseT <= 0) { sharkPulse(near); pulseT = charging ? 0.6 : 1.5 - 0.8 * near; }
    }
  }
  const pick = a => a[Math.floor(R() * a.length)];
  // the minimap (main.js drawMinimap, in its frame: metres round the player): the sharks' territory while it's on, a
  // faint red ring (and the faintest wash inside it) so you can see which way is out; it fades once they've gone
  function drawMap(g, px, pz) {
    if (terr.fade <= 0) return;
    const cx = terr.x - px, cz = terr.z - pz, a = terr.fade;
    if (Math.abs(cx) > terr.r + 130 || Math.abs(cz) > terr.r + 130) return;
    g.globalAlpha = a;                                     // (the fade: no colour strings built a frame)
    g.beginPath(); g.arc(cx, cz, terr.r, 0, 6.2832);
    g.fillStyle = 'rgba(200,30,25,0.09)'; g.fill();
    g.strokeStyle = 'rgba(200,25,20,0.7)'; g.lineWidth = 1.4; g.stroke();
    g.globalAlpha = 1;
  }
  // ---------------------------------------------------------------- cars into the river
  const sinking = [];
  // the open river (not under a bridge that spans it: that's the deck you're on)
  const openRiver = (x, z) => Q.kindAt(x, z) === 'river' && !Q.underDeck(x, z);
  function carCanEnter(x, z) { return openRiver(x, z); }
  function plunge(car) {
    stats.carsSunk++;
    const mesh = car.mesh;
    player.driving = null;
    try { lightsOff(mesh, 'abandoned'); } catch { /* (no light state) */ }
    sinking.push({ mesh, t: 0, x: car.x, z: car.z, h: car.heading, v: Math.max(1, Math.abs(car.v)), y0: mesh.position.y, rx: 0 });
    splashAt(car.x, RIVER_Y, car.z, 9); splashAt(car.x + Math.sin(car.heading) * 2, RIVER_Y, car.z + Math.cos(car.heading) * 2, 7);
    sndSplash(2);
    ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.6);
    // you're out through the window: the driver's side (right), in the water
    const rx = -Math.cos(car.heading), rz = Math.sin(car.heading);
    player.x = car.x + rx * 1.4; player.z = car.z + rz * 1.4; player.y = RIVER_Y - 1.5; player.heading = car.heading;
    if (Q.kindAt(player.x, player.z) !== 'river') { player.x = car.x; player.z = car.z; }
    const h = hum(); if (h) h.root.visible = true;
    enterSwim('river', RIVER_Y, 'dunk'); S.dunk = 1.2;
    ctx.subtitle?.(pick(['You drove straight into the Brisbane River. Swim for it!', 'Into the drink! The car\'s going under — swim!']), 3);
    ctx.crime?.()?.crime?.('crash', 0.3);
  }
  function updateSinking(dt) {
    for (let i = sinking.length - 1; i >= 0; i--) {
      const c = sinking[i]; c.t += dt;
      c.v *= Math.exp(-1.2 * dt);
      c.x += Math.sin(c.h) * c.v * dt; c.z += Math.cos(c.h) * c.v * dt;
      const k = Math.min(1, c.t / SWIM.sinkT);
      c.rx += ((c.t < 2 ? 0.35 : 0.5) - c.rx) * Math.min(1, dt * 1.5);   // nose down (the engine's heavy)
      c.mesh.position.set(c.x, RIVER_Y - 0.4 - k * k * 5.5 + Math.sin(c.t * 2) * 0.04 * (1 - k), c.z);
      c.mesh.rotation.set(c.rx, c.h, Math.sin(c.t * 0.9) * 0.08, 'YXZ');
      if ((c.bT = (c.bT || 0) - dt) <= 0) { c.bT = 0.12 + k * 0.3; fx.addFoam(c.x + (R() - 0.5) * 3, RIVER_Y + 0.02, c.z + (R() - 0.5) * 3, 0.2, 0.9, 1.4, 0.45 * (1 - k * 0.6)); fx.addSpray(c.x + (R() - 0.5) * 2, RIVER_Y + 0.05, c.z + (R() - 0.5) * 2, 0, 0.8 + R(), 0, 0.8, RIVER_Y, 0.5); }
      if (c.t > SWIM.sinkT + 4) { scene.remove(c.mesh); sinking.splice(i, 1); }
    }
  }

  // ---------------------------------------------------------------- the world: idle skis, NPC splashes, the rest
  let npcT = 0;
  function update(dt) {
    const car = player.driving;
    if (car && !car.elevated && !car.onDeck && openRiver(car.x, car.z)) plunge(car);
    if (S.mode !== 'jetski' && eng) engine(false);
    for (const J of skis) {
      if (J.rider) continue;
      // a ski left adrift comes to a stop where it is
      if (Math.abs(J.v) > 0.01) { J.v *= Math.exp(-0.9 * dt); J.x += Math.sin(J.heading) * J.v * dt; J.z += Math.cos(J.heading) * J.v * dt; if (Q.kindAt(J.x, J.z) !== 'river') { J.x -= Math.sin(J.heading) * J.v * dt; J.z -= Math.cos(J.heading) * J.v * dt; J.v = 0; } }
      J.pitch *= Math.exp(-3 * dt); J.lean *= Math.exp(-3 * dt);
      if (J.hy > 0 || J.vy) { J.vy -= JS.g * dt; J.hy += J.vy * dt; if (J.hy <= 0) { J.hy = 0; J.vy = 0; } }
      const d = Math.abs(J.x - player.x) + Math.abs(J.z - player.z);
      J.mesh.visible = d < 450 && !J.blown;   // (blown: a rocket's, gone for a while - src/rpg/blowup.js)
      if (J.mesh.visible) placeSki(J, dt);
    }
    for (const p of pontoons) p.mesh.visible = Math.abs(p.x - player.x) + Math.abs(p.z - player.z) < 450;
    // the CityCats' wakes (src/osm/traffic.js ferries): a V of foam off the stern while under way, near you
    for (const F of ctx.traffic?.()?.ferries || []) {
      const m = F.mesh; if (!m || F.v < 2 || F.ownWake) continue;   // (ownWake: src/ferry/index.js draws its own)
      if (Math.abs(m.position.x - player.x) + Math.abs(m.position.z - player.z) > 300) continue;
      if ((F._wfT = (F._wfT || 0) - dt) > 0) continue;
      F._wfT = 0.16;
      const fx0 = Math.sin(F.yaw), fz0 = Math.cos(F.yaw);
      for (const s of [-1, 1]) fx.trail(F, s > 0 ? 8 : 9, m.position.x - fx0 * 12 + fz0 * s * 2.6, RIVER_Y + 0.03, m.position.z - fz0 * 12 - fx0 * s * 2.6, 1.1, 3 + F.v * 0.3, 3.2, 0.3, 1.8);
    }
    updateSharks(dt);
    updateSinking(dt);
    // people who end up in the water (shoved into a pond, the lagoon, the river: src/osm/peds.js wade): a splash
    if ((npcT -= dt) <= 0) {
      npcT = 0.15;
      const peds = ctx.peds?.();
      if (peds) for (const p of peds.list) {
        if (p.wade && !p._wSpl) {
          p._wSpl = true;
          if (Math.abs(p.x - player.x) + Math.abs(p.z - player.z) < 90) {
            const k = Q.kindAt(p.x, p.z) || 'pond';
            splashAt(p.x, Q.surfaceY(k), p.z, p.wade.deep ? 5 : 2.5); sndSplash(p.wade.deep ? 1 : 0.5, p.x, p.z); stats.npcSplashes++;
          }
        } else if (!p.wade && p._wSpl) p._wSpl = false;
      }
    }
    fx.update(dt);
  }
  function wetDrip(dt) {
    if (S.wetT <= 0) return;
    S.wetT -= dt;
    if ((S.dripT -= dt) > 0) return;
    S.dripT = 0.12 + (1 - S.wetT / 30) * 0.5;
    const gy = player.y;
    fx.addSpray(player.x + (R() - 0.5) * 0.35, gy + 0.6 + R() * 0.9, player.z + (R() - 0.5) * 0.35, 0, -0.3, 0, 0.45, gy + 0.02, 0.55);
    if (player.speed > 1 && R() < 0.3) fx.addFoam(player.x, gy + 0.015, player.z, 0.08, 0.22, 2.5, 0.12);   // wet footprints
  }

  // ---------------------------------------------------------------- the edges: jumping and stepping in
  /** Space at an edge (main.js, when there's no railing to vault onto something): water within 2.6 m ahead, nothing
   *  above head height in the way (a wall) -> a jump out over it into the water */
  function jumpIn(dx, dz) {
    if (S.mode || player.driving || player.riding) return false;
    const y = player.y;
    for (let d = 0.5; d <= 2.6; d += 0.15) {
      const x = player.x + dx * d, z = player.z + dz * d;
      if (col.pointBlocked(x, y + 1.6, z)) return false;    // a wall, not a railing
      const k = Q.kindAt(x, z);
      if (!openRiver(x, z) && !(k && k !== 'river' && Q.swimmable(x, z))) continue;
      // (a fence of more than ~1.3 m isn't jumped)
      for (let e = 0.3; e < d; e += 0.15) if (col.pointBlocked(player.x + dx * e, y + 1.3, player.z + dz * e)) return false;
      setMode('fall');
      S.vx = dx * Math.max(3.2, player.speed * 0.8); S.vz = dz * Math.max(3.2, player.speed * 0.8); S.vy = 4.6; S.fallT = 0; S.fallFrom = y;
      player.heading = Math.atan2(dx, dz); player.deckRoad = null;
      sfx?.whoosh?.();
      return true;
    }
    return false;
  }
  /** over a parapet / railing and down (main.js startVault: a deck's or a bridge's edge with nothing within a step past
   *  it, map faults f0025 / f0029): a fall from where you are now (on top of the barrier) at (vx, vz), vy up - into the
   *  river, or onto the ground (or whatever's below) with the hard-landing damage of any fall */
  function dropOff(vx, vz, vy = 1.2) {
    if (S.mode || player.driving || player.riding) return false;
    setMode('fall');
    S.vx = vx; S.vz = vz; S.vy = vy; S.fallT = 0.4; S.fallFrom = player.y;   // (fallT 0.4: walls count from the start - you're past the barrier)
    player.heading = Math.atan2(vx, vz); player.deckRoad = null; player.vault = null;
    return true;
  }
  /** walked off a bank into the river (main.js: the step would be onto ground you can't stand on) */
  function walkOff(ox, oz, nx, nz) {
    if (S.mode || player.driving || player.riding || !player.grounded || player.down > 0) return false;
    const dx = nx - ox, dz = nz - oz, l = Math.hypot(dx, dz);
    if (l < 1e-4) return false;
    const ux = dx / l, uz = dz / l;
    // (really heading in, not brushing along the edge: the water 0.3 and 1 m on the way you're going)
    if (!openRiver(nx + ux * 0.3, nz + uz * 0.3) || !openRiver(nx + ux * 1.0, nz + uz * 1.0)) return false;
    if (col.pointBlocked(nx + ux * 0.3, player.y + 0.5, nz + uz * 0.3)) return false;
    setMode('fall');
    const sp = Math.max(2, player.speed);
    S.vx = ux * sp; S.vz = uz * sp; S.vy = 0.8; S.fallT = 0.4; S.fallFrom = player.y;
    player.x = nx; player.z = nz; player.deckRoad = null;
    return true;
  }
  function interact() {
    if (S.mode === 'jetski') return getOff();
    if (S.mode === 'swim' || S.mode === 'dive') {
      const J = nearSki(player.x, player.z, 2.8);
      if (J && S.kind === 'river') { mountSki(J); return true; }
      if (tryExit()) return true;
      ctx.subtitle?.('Nothing to climb out onto here — HOLD E or Space to get hauled out to the nearest bank.', 2.2);
      return true;
    }
    if (S.mode) return true;                               // (falling, climbing, bitten: nothing)
    if (player.driving || player.riding) return false;
    const J = nearSki(player.x, player.z, 5.5);
    if (J) {
      // hop down onto it from the bank / pontoon
      S.surf = RIVER_Y; S.kind = 'river';
      mountSki(J);
      sndStroke(0.12);
      return true;
    }
    return false;
  }
  function punch() {
    if (!S.mode) return false;
    if (S.mode === 'jetski' || S.mode === 'climb' || S.mode === 'fall' || S.mode === 'dead') return true;
    if (S.punchT > 0) return true;
    S.punchT = 0.3;
    sfx?.whoosh?.();
    const fx0 = Math.sin(player.heading), fz0 = Math.cos(player.heading);
    for (const s of sharks) {
      if (punchShark(s, player.x, player.z, fx0, fz0)) {
        stats.punches++;
        sfx?.punch?.();
        splashAt(s.x + Math.sin(s.heading) * 1.2, RIVER_Y, s.z + Math.cos(s.heading) * 1.2, 3);
        ctx.cam.shake = Math.min(1, (ctx.cam.shake || 0) + 0.3);
        if (s.st === 'flee') { ctx.subtitle?.(pick(['Right on the nose! It turns tail.', 'WHACK! Off it goes.', 'Mate... you punched a bull shark.']), 2); speak('freed'); }
        break;
      }
    }
    ripple(player.x + fx0 * 0.6, player.z + fz0 * 0.6, S.surf, 1.2, 0.4);
    return true;
  }
  /** out of the water / off the jet ski at once, for someone else to place you (src/ferry/index.js: climbing aboard a
   *  CityCat). The ski stays where it is. */
  function leave() {
    if (!S.mode) return false;
    if (S.js) { S.js.rider = false; S.js.v = 0; S.js.vs = 0; S.js.yawV = 0; S.js = null; }
    dropShark();
    setMode(null);
    S.kind = null; S.footKind = null;
    return true;
  }
  function reset() {
    if (S.js) { S.js.rider = false; S.js.v = 0; S.js = null; }
    S.shark = null;
    for (const s of sharks) pool.hide(s.slot);
    pool.commit();
    sharks.length = 0;
    terr.on = false; terr.fade = 0; Z.swimT = 0; Z.outT = 0; Z.met = false; Z.hold = 0; Z.zoneLine = 0; Z.ambT = 0;   // (a respawn: a fresh start)
    Z.attacked = false; Z.escapeT = 0; S.panic = 0; sharkCd = 0;
    setMode(null);
    S.wetT = 0; S.riverT = 0; S.kind = null; S.footKind = null;
    engine(false);
  }
  function present(dt) {
    // the underwater tint while the camera is below the surface (diving, dunked)
    if (tintEl) {
      // the camera itself under the surface, or your head under it: diving, dunked going in, dragged under by a shark
      const c = ctx.camera.position, k = Q.kindAt(c.x, c.z);
      const under = (!!k && c.y < Q.surfaceY(k) - 0.02) || (S.mode === 'dive' && S.diveT > 0.3) || (S.mode === 'swim' && S.dunk > 0.45);
      const o = under ? '1' : '0';
      if (tintEl.style.opacity !== o) {
        tintEl.style.opacity = o;
        // murky khaki in the river, turquoise in the lagoon and the pools
        if (under) tintEl.style.background = S.kind === 'river' ? 'radial-gradient(ellipse at center, rgba(74,70,40,.55), rgba(26,30,18,.9))' : 'radial-gradient(ellipse at center, rgba(60,170,160,.35), rgba(10,70,80,.75))';
      }
    }
    fx.bright = ctx.night ? 1 - 0.65 * ctx.night() : 1;
  }
  function warm(on) {
    fx.warm(on);
    if (!sharks.length) pool.warm(on, ctx.camera.position.x, RIVER_Y, ctx.camera.position.z);
    for (const J of skis) J.mesh.visible = J.mesh.visible || on;
    for (const p of pontoons) p.mesh.visible = p.mesh.visible || on;
  }
  // ---------------------------------------------------------------- the follow camera at the surface
  const api = {
    playerUpdate, jumpIn, walkOff, dropOff, interact, punch, update, present, reset, warm, carCanEnter, leave, drawMap,
    Q, S, stats, skis, crashOff, sharks, spots, pontoons, fx, sharkVoice, sharkPool: pool, berths, nearBerth,
    get territory() { return terr.on ? terr : null; },
    get swimTimer() { return Z.swimT; },
    get active() { return !!S.mode; },
    get mode() { return S.mode; },
    get camTarget() {
      if (!S.mode) return null;
      if (S.mode === 'jetski') return S.js ? S.js.mesh.position.y + 1.85 : null;
      if (S.mode === 'fall' || S.mode === 'climb') return player.y + 1.6;
      if (S.mode === 'dive') return S.surf + 0.15;
      if (S.mode === 'dead') return S.surf + 1.2;
      return S.surf + 0.95 + (S.mode === 'bitten' ? 0.4 : 0);   // (a little over your head: the view looks down on you, not along the water)
    },
    camFloor(x, z) {
      const k = Q.kindAt(x, z);
      if (k) return Q.surfaceY(k) + (S.mode === 'dive' ? -0.5 : 0.22);
      return W.groundY(x, z) + 0.2;
    },
    get camExtra() { return S.mode === 'jetski' ? 1.4 + Math.min(1.6, Math.abs(S.js?.v || 0) * 0.08) : S.mode === 'dive' ? -0.4 : S.mode === 'swim' || S.mode === 'bitten' ? 0.4 : 0; },
    // swimming: the camera stays at least this steep (radians) over the water, so the swimmer and the way ahead show
    // instead of a wall of water at eye level (main.js updateCamera)
    get camPitchMin() { return S.mode === 'swim' || S.mode === 'bitten' || S.mode === 'dead' ? 0.42 : null; },
    // debug / tests (__game.water)
    debugShark: () => { S.riverT = 99; sharkCd = 0; return spawnShark(); },
    /** the sharks round this player now (online: relayed to the others as NPC kind 'shark' - main.js registerOnlineNpcs) */
    get sharks() { return sharks; },
    // the swim timer set to s (e.g. debugSharkTimer(29): they come in a second, if you're swimming in the river)
    debugSharkTimer: (s = 0) => { Z.swimT = s; Z.outT = 0; return { swimT: Z.swimT, nextAt: Z.met ? Z.wait : firstWait(ctx.hour ? ctx.hour() : 12) }; },
    debugSki: (i = 0) => { const J = skis[i]; if (!J) return null; player.x = J.home.bx; player.z = J.home.bz; player.y = W.groundY(J.home.bx, J.home.bz); return J; },
    debugDump: () => ({ mode: S.mode, kind: S.kind, surf: S.surf, x: +player.x.toFixed(2), y: +player.y.toFixed(2), z: +player.z.toFixed(2), riverT: +S.riverT.toFixed(1),
      swimT: +Z.swimT.toFixed(1), outT: +Z.outT.toFixed(1), nextAt: +(Z.met ? Z.wait : firstWait(ctx.hour ? ctx.hour() : 12)).toFixed(1), hold: +Math.max(0, Z.hold).toFixed(1),
      territory: terr.on ? { x: +terr.x.toFixed(1), z: +terr.z.toFixed(1), r: terr.r, t: +terr.t.toFixed(1), d: +Math.hypot(player.x - terr.x, player.z - terr.z).toFixed(1) } : null, group: Z.group, groupBites: Z.bites, sharkDraws: pool.draws,
      sharks: sharks.map(s => ({ st: s.st, d: +Math.hypot(s.x - player.x, s.z - player.z).toFixed(1), bites: s.bites, hunter: !!s.hunter })),
      ski: S.js ? { v: +S.js.v.toFixed(2), kmh: Math.round(Math.abs(S.js.v) * 3.6), air: +S.js.air.toFixed(2), hy: +S.js.hy.toFixed(2) } : null, stats }),
  };
  return api;
}
