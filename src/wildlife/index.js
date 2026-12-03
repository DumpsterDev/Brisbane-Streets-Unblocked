// Brisbane wildlife (Phase 4): magpies, Torresian crows, pied currawongs, bin chickens and silver gulls on the lawns,
// plazas and South Bank; swooping magpies in spring; birds nicking people's lunch; brushtail possums in the park trees
// at night. Everything is drawn as one instanced mesh per species, animated in the vertex shader (src/wildlife/rig.js).
//   habitat.js  where each species lives (parks / lawns / plazas / South Bank water / bush trees), from the OSM world
//   birds.js    foraging, pecking, head-tilts, calls, flushing, perching, flying (flight.js: take-off, flap / glide,
//               banking, the landing flare)
//   swoop.js    magpie territories: watch, warn, run-up, dive from behind, clack / peck, a few passes, then rest
//   theft.js    lunch for someone sitting or standing about, and the bird that nicks it (once per meal)
//   possums.js  out at dusk, climbing, pottering, hissing, eyeshine at night
//   sounds.js   synthesised calls (carol, caw, currawong, gull, ibis honk, clack, whoosh, possum hiss)
//   food.js     your food and the bin chickens (2026-10-23): food to pick up near them, they try to snatch it, GUARD it
// ?wildlife=0 turns it all off (the old bin chickens of src/people.js come back) for A/B checks.
// Debug: __game.wildlife.stats(), .nests(), .goNest(i), .swoopMe(), .lunch(), .possums(), .season = true|false|null
import * as THREE from '../../vendor/three/three.module.js';
import { Flock, packHead, ibisBillTip } from './rig.js';
import { planHabitat, spotNear, standOk, treeInfo, trunkR, rng32, ibisTier } from './habitat.js';
import { newBird, stepBird, BIRD, dropTask, fly, PERCH } from './birds.js';
import { createSwoops, SW } from './swoop.js';
import { createMeals } from './theft.js';
import { createFood } from './food.js';
import { createIbisLOD } from './ibis_lod.js';
import { newPossum, stepPossum } from './possums.js';
import { createWildlifeAudio } from './sounds.js';
import { groundPose, FLY, nearestFlying, wingbeatNow } from './flight.js';
import { foodGeo, FOOD_KINDS, FOOD_MAT } from '../foodgeo.js';
import { Speech, PRIO } from '../speech.js';
import { createOnlineWildlife } from './online.js';
import { TOUCH, LITE } from '../device.js';

const IBIS = ibisTier({ touch: TOUCH, lite: LITE });
export const WILDLIFE_ON = !(typeof location !== 'undefined' && /[?&]wildlife=0(&|$)/.test(location.search || ''));
// (A/B switches for the perf tools: ?ibis=0 no bin chickens, ?wlsound=0 no wildlife sounds, ?wlfood=0 no food system)
const Q = typeof location !== 'undefined' ? location.search || '' : '';
const NO_IBIS = /[?&]ibis=0(&|$)/.test(Q), NO_SOUND = /[?&]wlsound=0(&|$)/.test(Q), NO_FOOD = /[?&]wlfood=0(&|$)/.test(Q);
export const WL = {
  draw: 150,                  // m: animals drawn within this of the player (possums 110)
  near: 160,                  // m (|dx|+|dz|): full-rate behaviour; further out they're stepped twice a second
  slowStep: 0.5,
  wingbeatR: 25,              // m from the camera: a flying ibis's slow deep wingbeats are heard (the nearest wingbeatMax)
  wingbeatMax: TOUCH || LITE ? 1 : 3,   // (phones: the nearest one)
  // the birds' simulation LOD (2026-10-23, the owner: "the birds must cost as close to nothing as possible"): every
  // frame within `tier[0]` m (or flying, landing, on a task); `tier` m -> step interval s; out of view beyond `blind` m:
  // paused (no step, no matrix write); sounds only for birds within `hear` m and in view (or right by you)
  tiers: [[30, 0], [80, 0.1], [160, 0.25]], blind: 12, hear: 45,
  steps: LITE ? 8 : TOUCH ? 14 : 40,    // birds stepped a frame at most (a hard budget: the rest wait a frame, in turn)
  seasonMonths: [8, 9, 10],   // Brisbane's real magpie season (Queensland: UTC+10)
  swoopHours: [6.5, 18.5],
  mealHours: [7, 19.5],
  jump: 40,                   // m (|dx|+|dz|) the player moved in one update: a teleport - birds drop their tasks
  // the bin chickens (2026-10-23: many more): how many mobs per device (src/wildlife/habitat.js planIbises), how many
  // are drawn at once, how far, and the simulation LOD between the near ring and the slow far step (5 Hz from 70 m)
  ibisScale: IBIS.scale, ibisMax: IBIS.near, ibisDraw: IBIS.draw,   // (ibisMax: the NEAR brains drawn; src/wildlife/ibis_lod.js has the MID flock)
  ibisMid: 70, ibisMidStep: 0.2,
};
const BRISBANE_MONTH = () => new Date(Date.now() + 10 * 3600e3).getUTCMonth() + 1;
const WAVING = new Set(['Jab', 'Cross', 'Hook', 'Uppercut', 'Punch', 'Block', 'HandsUp', 'Wave', 'Wave~M', 'Kick', 'Shove', 'FistShake']);
// what an eater shouts at a thief that isn't a bin chicken (captions only: the recorded moment_* lines are about ibises)
const THIEF_LINES = {
  gull: ['Oi! Get lost, ya bloody seagull!', 'My chips! Mate, that was my chips!', 'Shoo! Go on, shoo!', 'Unbelievable. Every single chip.'],
  magpie: ['Hey! That magpie just took my lunch!', 'Oi! Give it back, ya cheeky magpie!', 'Did that just happen?'],
  crow: ['Oi! Bloody crow!', 'That crow just mugged me!', 'Hey! That\'s mine!'],
  currawong: ['Oi! Give that back!', 'Cheeky so-and-so!', 'Hey! That was my lunch!'],
};
const LOOT_SCALE = 0.7;   // (the stolen food in a thief's bill: the hand prop's model, a little smaller)

export function createWildlife(ctx) {
  // online (ctx.wild: src/multiplayer/wild.js): the room's shared birds instead - the same on every screen (./online.js)
  if (ctx.wild) return createOnlineWildlife(ctx, WL, IBIS);
  const { scene, camera, player, W, world, groundY } = ctx;
  const R = rng32(4404);
  const t0 = performance.now();
  // ---- where they live
  const trees = world?.decor?._debug?.trees || [];
  const H = planHabitat(W, { trees, bins: W.pointsOf('bin'), ibisSpots: ctx.ibisSpots || [], ibisScale: ctx.ibisScale ?? WL.ibisScale });
  const perchesNear = (x, z, r = 45, n = 4) => H.treesNear(x, z, r).filter(t => t.kind !== 'pandanus').slice(0, 24)
    .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z)).slice(0, n).map(t => {
      const a = R() * Math.PI * 2, T = treeInfo(t.kind), r2 = T.trunk + 1.2 + R();
      const px = t.x + Math.cos(a) * r2, pz = t.z + Math.sin(a) * r2;
      return { x: px, y: groundY(t.x, t.z) + T.perch * (0.75 + R() * 0.2), z: pz, tree: t };
    });
  // ---- the animals
  const birds = [];
  let nid = 0;
  const add = (species, s, homeR) => {
    const b = newBird(nid++, species, s, () => perchesNear(s.x, s.z), R);   // (its branches found when first wanted)
    b.y = groundY(s.x, s.z);
    b.acc = R() * 0.25;                      // (the tiers' step clocks staggered: no burst of steps on one frame)
    if (homeR) b.homeR = homeR;
    birds.push(b); return b;
  };
  // (the bin chickens: data in typed arrays, a small pool of brains near you, a shader-posed flock in view - ibis_lod.js)
  for (const s of H.magpies) add('magpie', s);
  for (const s of H.crows) add('crow', s);
  for (const s of H.currawongs) add('currawong', s);
  for (const s of H.gulls) add('gull', s);
  // the nesting magpies: on a branch of the nest tree (drawn with the magpies, driven by swoop.js)
  const nesters = H.territories.map(t => {
    const T = treeInfo(t.kind), a = R() * Math.PI * 2, r2 = T.trunk + 1.4;
    const perch = { x: t.x + Math.cos(a) * r2, y: groundY(t.x, t.z) + T.perch * 0.8, z: t.z + Math.sin(a) * r2 };
    const b = { id: nid++, species: 'magpie', x: perch.x, y: perch.y, z: perch.z, heading: R() * 6, head: { pitch: 0, yaw: 0, roll: 0 }, legSwing: 0, bob: 0, bodyPitch: 0, swooper: true, wing: null, loot: false };
    groundPose(b);
    return { ...t, perch, bird: b };
  });
  let seasonOverride = null;
  const month = ctx.month || BRISBANE_MONTH;
  const inSeason = () => (seasonOverride != null ? seasonOverride : WL.seasonMonths.includes(month()));
  const swoops = createSwoops({ territories: nesters, rng: R, inSeason });
  const meals = createMeals({ rng: R });
  const possums = H.possumTrees.map((t, i) => newPossum(i, t, H.treesNear(t.x, t.z, 34).filter(o => o.kind !== 'palm' && o.kind !== 'royalPalm' && o.kind !== 'pandanus'), R));
  // ---- drawing
  const flocks = {};
  const MAXN = { magpie: 48, crow: 16, currawong: 12, ibis: WL.ibisMax, gull: 16, possum: 32 };
  // (phones: the ibises cast no shadow - one draw less in the sun's pass, and they're small)
  // (2026-10-24, the bird budget gate: no ibis shadow on any preset - a 2k-vertex bird posed twice more in the sun's pass)
  for (const k of Object.keys(MAXN)) flocks[k] = new Flock(scene, k, MAXN[k], { shadow: k !== 'ibis' });
  const ibisLod = NO_IBIS ? null : createIbisLOD({ spots: H.ibises, scene, nearFlock: flocks.ibis, tier: IBIS, groundY, perchesFor: s => perchesNear(s.x, s.z), birds, R });
  // the loot in a thief's bill, and the branch under a possum (one instanced draw each)
  // (the loot: one small instanced mesh a food kind, src/foodgeo.js's shared model and material - not disposed here)
  const lootMeshes = {};
  for (const k of FOOD_KINDS) {
    const m = new THREE.InstancedMesh(foodGeo(k), FOOD_MAT, 4);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.count = 0; m.name = 'wildlife_loot_' + k; m.castShadow = false;
    scene.add(m); lootMeshes[k] = m;
  }
  const lootN = {};
  const lootAt = new Map();   // (bird -> where its loot was drawn: tests, __game.wildlife)
  const branchMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.08, 1, 5).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95, flatShading: true }), 32);
  branchMesh.frustumCulled = false; branchMesh.count = 0; branchMesh.castShadow = true; branchMesh.name = 'wildlife_branch'; scene.add(branchMesh);
  const audio = createWildlifeAudio(ctx.sfx);
  const sound = NO_SOUND ? () => false : (name, x, y, z, g) => audio.play(name, x, y, z, g);
  // your food and the bin chickens after it (src/wildlife/food.js)
  const food = NO_FOOD ? null : createFood({ ctx, scene, W, H, birds, sound, R, groundY, ok: (x, z) => standOk(W, x, z), spot: (x, z, r) => spotNear(W, x, z, r, R, true, 10),
    tier: LITE ? 'lite' : TOUCH ? 'touch' : 'desktop', touch: TOUCH });

  // ---- targets: the player and passers-by, as the swoop director sees them
  const pKey = new WeakMap(); let pk = 0;
  const keyOf = p => { let k = pKey.get(p); if (!k) { k = 'p' + (++pk); pKey.set(p, k); } return k; };
  const byKey = new Map();
  const pHuman = () => ctx.pHuman?.();
  const hourNow = () => ((ctx.hour?.() ?? 12) % 24 + 24) % 24;
  const PT = { key: 'player', kind: 'player', x: 0, z: 0, head: 0, vx: 0, vz: 0, heading: 0, ok: false };
  function playerTarget() {
    const ph = pHuman(), h = hourNow();
    const onFoot = !player.driving;
    // (field by field: no object a frame)
    PT.x = player.x; PT.z = player.z; PT.head = (player.y ?? groundY(player.x, player.z)) + 1.75;
    PT.vx = player.riding ? Math.sin(player.heading) * (player.riding.v || 0) : player.vx || 0;
    PT.vz = player.riding ? Math.cos(player.heading) * (player.riding.v || 0) : player.vz || 0; PT.heading = player.heading || 0;
    PT.ok = onFoot && player.hp > 0 && !(player.down > 0) && h >= WL.swoopHours[0] && h < WL.swoopHours[1] && !ctx.missionBusy?.() && !ctx.paused?.();
    PT.helmet = !!ctx.helmetOn?.(); PT.waving = !!(ph && WAVING.has(ph.moveName)); PT.running = (player.riding ? player.riding.v || 0 : player.speed || 0) > 4.5;
    PT.dodging = (player.dodgeT || 0) > 0;
    return PT;
  }
  const okPed = p => p && p.h && !(p.down > 0) && !p.ctrl && !p.explicit && p.mode !== 'sit' && !ctx.held?.(p) && p.h.root?.visible !== false;
  function pedTarget(p, out = {}) {
    out.key = keyOf(p); out.kind = 'ped'; out.ref = p; out.x = p.x; out.z = p.z; out.head = groundY(p.x, p.z) + 1.7;
    const hd = p.h?.root?.rotation?.y ?? p.heading ?? 0; out.heading = hd; out.vx = Math.sin(hd) * (p.v ?? 1); out.vz = Math.cos(hd) * (p.v ?? 1);
    out.ok = okPed(p); out.helmet = false; out.waving = false; out.running = (p.scared || 0) > 0; out.dodging = false;
    return out;
  }
  let walkers = [], walkT = 0;
  function refreshWalkers() {
    walkers = [];
    const peds = ctx.peds?.list || [];
    const near = nesters.filter(t => Math.hypot(t.x - player.x, t.z - player.z) < SW.pedNear + t.r + SW.leave);
    if (!near.length) return;
    for (const p of peds) {
      if (Math.abs(p.x - player.x) > SW.pedNear || Math.abs(p.z - player.z) > SW.pedNear) continue;
      if (!near.some(t => Math.hypot(t.x - p.x, t.z - p.z) < t.r + SW.leave)) continue;
      const tg = pedTarget(p); byKey.set(tg.key, p); walkers.push(tg);
    }
  }
  const swoopWorld = {
    get player() { return PT; }, get walkers() { return walkers; },
    find: key => { if (key === 'player') return PT; const p = byKey.get(key); return p ? pedTarget(p) : null; },
  };

  // ---- speaking (only people with a recorded 'moments' voice speak: walking about never renders a voice live)
  const R_ = () => ctx.Reactions;
  const voiceOf = o => R_()?.voiceOf?.(o) || null;
  const canSpeak = o => !!R_()?.ready && (R_()?.voices?.moments || []).includes(voiceOf(o)) && !ctx.quiet?.();
  function say(o, bank, opts = {}) {
    if (!canSpeak(o)) return null;
    return R_().say?.(bank, { voice: voiceOf(o), follow: () => ({ x: o.x, z: o.z }), speaker: o.h, key: 'wildlife:' + bank, prio: PRIO.chatter,
      name: opts.name || 'Passer-by', delay: opts.delay }) || null;
  }
  function caption(o, text) {
    if (ctx.quiet?.()) return;
    Speech.show({ key: 'wildlife:' + keyOf(o), name: '', text, secs: 2.8, prio: PRIO.chatter, anchor: () => ({ x: o.x, y: groundY(o.x, o.z) + 2.1, z: o.z }) });
  }
  const once = new Set();
  const hint = (k, text, secs = 3) => { if (once.has(k)) return; once.add(k); ctx.toast?.(text, secs); };

  // ---- swoop events -> the game
  const stats = { swoops: 0, hits: 0, misses: 0, aborts: 0, pedSwoops: 0, runs: 0, ms: 0, msAvg: 0, steps: 0 };
  function onSwoop(e) {
    const b = e.t.bird, g = e.target, isP = g.kind === 'player', p = g.ref;
    switch (e.type) {
      case 'warn':
        stats.runs++;
        sound('warn', b.x, b.y, b.z); sound('carol', b.x, b.y, b.z, 0.8);
        if (isP) hint('swoop', 'Magpie! Swooping season - keep moving, wave your arms (F), or wear a helmet (H on a scooter).', 4);
        break;
      case 'launch': sound('flap', b.x, b.y, b.z); break;
      case 'dive': sound('whoosh', g.x, g.head, g.z, 0.9); if (!isP) stats.pedSwoops++; stats.swoops++; break;
      case 'hit': case 'miss': {
        stats[e.type === 'hit' ? 'hits' : 'misses']++;
        sound('clack', g.x, g.head, g.z);
        if (isP) {
          if (e.type === 'hit') {
            ctx.hurtPlayer?.(e.dmg, e.x, e.z);
            pHuman()?.move?.('HitHead', { mask: 'upper' });
            ctx.shake?.(0.25);
            ctx.toast?.(`Swooped! -${e.dmg}`, 1.2);
          } else ctx.shake?.(0.06);
        } else if (p?.h) {
          if (e.pass === 0) { p.h.move?.('HitHead', { mask: 'upper' }); if (!ctx.onEvent?.('magpie_swoop', { target: p, x: p.x, z: p.z })) say(p, 'moment_magpie'); }
          else { p.h.gesture?.('hands_up'); }
          if (e.pass > 0 || e.type === 'hit') p.scared = Math.max(p.scared || 0, 3 + R() * 2);      // (they run for it)
        }
        break;
      }
      case 'abort':
        stats.aborts++;
        sound('warn', b.x, b.y, b.z, 0.6);
        if (isP) hint('abort', g.helmet ? 'The magpie pulled out - it doesn\'t fancy the helmet.' : 'Arms going like a windmill: the magpie pulled out.', 2.5);
        break;
    }
  }
  // ---- meals -> the game
  const eaterOf = new Map();
  let eaters = [], eatT = 0;
  function refreshEaters() {
    eaters = []; eaterOf.clear();
    const push = (o, sitting) => {
      if (!o?.h?.rigged || o.ctrl || o.down > 0 || ctx.held?.(o)) return;   // (rigged: a rig or the GPU crowd - h.glb would give a crowd person a rig: src/people.js)
      if (Math.abs(o.x - player.x) > 50 || Math.abs(o.z - player.z) > 50) return;
      const k = keyOf(o); eaterOf.set(k, o);
      eaters.push({ key: k, x: o.x, z: o.z, heading: o.h.root.rotation.y, sitting, ok: true, ref: o });
    };
    for (const o of ctx.locals?.list || []) if (o.pose === 'sit') push(o, true);
    for (const p of ctx.peds?.list || []) if (p.mode === 'sit' || p.mode === 'hold') push(p, p.mode === 'sit');
  }
  const groundOk = (x, z) => standOk(W, x, z);
  const spot = (x, z, r) => spotNear(W, x, z, r, R, true, 10);
  const mealWorld = {
    get eaters() { return eaters; }, birds, get player() { return PT; }, get day() { const h = hourNow(); return h >= WL.mealHours[0] && h < WL.mealHours[1]; },
    groundY, ok: groundOk, spot, southBank: (x, z) => W.inSouthBank?.(x, z),
    find: key => { const o = eaterOf.get(key); if (!o || !o.h || o.down > 0 || o.ctrl || !(o.pose === 'sit' || o.mode === 'sit' || o.mode === 'hold')) return null; return { key, x: o.x, z: o.z, heading: o.h.root.rotation.y, ok: true, ref: o }; },
  };
  function onMeal(e) {
    const m = e.meal, o = m.eater?.ref || eaterOf.get(m.key);
    switch (e.type) {
      case 'meal': o?.h?.prop?.(m.kind, true); break;
      case 'approach': if (e.bird.species === 'ibis') { sound('honk', e.bird.x, e.bird.y + 0.6, e.bird.z, 0.5); if (o) ctx.onEvent?.('ibis_eyeing', { victim: o, x: o.x, z: o.z }); } break;
      case 'snatch': {
        const b = e.bird;
        o?.h?.prop?.(m.kind, false);
        sound('flap', b.x, b.y, b.z); sound(BIRD[b.species].call === 'carol' ? 'warn' : BIRD[b.species].call, b.x, b.y + 0.5, b.z, 0.8);
        if (o?.h) {
          o.h.gesture?.('fist_shake');
          if (b.species === 'ibis' && ctx.onEvent?.('ibis_theft', { victim: o, x: o.x, z: o.z })) { /* their mate answers: src/sequences.js bin_chicken_theft_01 */ }
          else if (b.species === 'ibis') {
            if (!say(o, 'moment_ibis', { name: 'Bench' })) caption(o, 'Oi! That\'s my sanga, ya bin chicken!');
            const by = (ctx.peds?.list || []).filter(p => okPed(p) && p !== o && Math.hypot(p.x - o.x, p.z - o.z) < 16 && canSpeak(p))
              .sort((a, c) => Math.hypot(a.x - o.x, a.z - o.z) - Math.hypot(c.x - o.x, c.z - o.z))[0];
            if (by) { by.h.gesture?.('laugh'); say(by, 'moment_ibis_laugh', { delay: 1.6 }); }
          } else { const L = THIEF_LINES[b.species] || THIEF_LINES.crow; caption(o, L[Math.floor(R() * L.length)]); }
        }
        stats.thefts = (stats.thefts || 0) + 1;
        break;
      }
      case 'over': if (m.why !== 'stolen') o?.h?.prop?.(m.kind, false); break;
    }
  }

  // ---- update
  const threats = [], pedThreats = [];
  const frustum = new THREE.Frustum(), _pv = new THREE.Matrix4(), _sph = new THREE.Sphere(new THREE.Vector3(), 0.9), _sph2 = new THREE.Sphere(new THREE.Vector3(), 4);
  const inView = (x, y, z) => { _sph2.center.set(x, y + 0.35, z); return frustum.intersectsSphere(_sph2); };
  let frame = 0, cursor = 0, flushSnd = 3;
  const beatOut = new Array(WL.wingbeatMax).fill(null), beatDist = new Float64Array(WL.wingbeatMax);   // (the wingbeat voices: no allocation per frame)
  const birdWorld = { groundY, spot: (x, z, r) => spot(x, z, r), ok: (x, z) => groundOk(x, z), threats, hour: 12, R };
  const farWorld = { ...birdWorld, threats: [] };
  const midWorld = { ...birdWorld, threats: [] };      // (60-160 m: only you count, passers-by are too far to matter)
  const possumWorld = { hour: 12, groundY, ok: (x, z) => groundOk(x, z), player: { x: 0, z: 0, onFoot: true } };
  const TP = { key: 'player', x: 0, z: 0, speed: 0 };
  let slowAcc = 0;
  let lastPX = player.x, lastPZ = player.z;
  function update(dt) {
    const a0 = performance.now();
    dt = Math.min(dt, 0.1);
    const hour = hourNow();
    playerTarget();
    // you jumped (a teleport, a fault's goto, a respawn): every bird drops what it was up to round where you were (a
    // thief's sneak at an eater who is gone now) - stepBird guards it too
    if (Math.abs(player.x - lastPX) + Math.abs(player.z - lastPZ) > WL.jump) { for (const b of birds) if (b.task && b.mode !== 'carry' && b.mode !== 'eatloot') dropTask(b); ibisLod?.reset(); stats.jumps = (stats.jumps || 0) + 1; }
    lastPX = player.x; lastPZ = player.z;
    // swoops (the nests near the player run every frame; the director is cheap)
    if ((walkT -= dt) <= 0) { walkT = 0.3; byKey.clear(); refreshWalkers(); }
    for (const e of swoops.step(dt, swoopWorld)) onSwoop(e);
    // who flushes birds: you (on foot, on a Lime, or in a car going past), and passers-by right next to one
    threats.length = 0;
    const pspeed = player.driving ? Math.abs(player.driving.v || 0) : player.riding ? player.riding.v || 0 : player.speed || 0;
    TP.x = player.x; TP.z = player.z; TP.speed = pspeed; threats.push(TP);
    birdWorld.hour = hour; farWorld.hour = hour; midWorld.hour = hour; possumWorld.hour = hour;
    midWorld.threats[0] = TP;
    slowAcc += dt;
    const slow = slowAcc >= WL.slowStep;
    if (slow) slowAcc = 0;
    let np = 0;
    for (const p of ctx.peds?.list || []) {
      if (Math.abs(p.x - player.x) > 60 || Math.abs(p.z - player.z) > 60 || p.down > 0) continue;
      const th = pedThreats[np] || (pedThreats[np] = { x: 0, z: 0, speed: 1.2, ped: true, key: '' });
      th.x = p.x; th.z = p.z; th.key = keyOf(p); threats.push(th);
      if (++np >= 60) break;
    }
    // the view (last frame's camera): birds out of it beyond WL.blind are paused, cost nothing and make no sound
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(_pv);
    frame++;
    PERCH.budget = 2; flushSnd = Math.min(3, flushSnd + dt * 6);   // (per frame: 2 tree searches; take-off sounds: 3 at once, ~6 a second)
    ibisLod?.update(dt, player, inView);      // (bin chickens coming near get a brain, going away give it back)
    let steps = 0;
    const nB = birds.length, c0 = cursor;
    for (let ii = 0; ii < nB; ii++) {
      const bi = (c0 + ii) % nB, b = birds[bi];
      const d = Math.abs(b.x - player.x) + Math.abs(b.z - player.z);
      // beyond range: nothing at all (a flight under way is flown on, a few at most)
      if (d > WL.near) { b.seen = false; if (b.fl) { stepBird(b, dt, farWorld); b.stepped = frame; } continue; }
      const dx = b.x - player.x, dz = b.z - player.z, de = Math.sqrt(dx * dx + dz * dz);
      _sph.center.set(b.x, b.y + 0.35, b.z); b.seen = frustum.intersectsSphere(_sph);
      const busy = !!b.fl || !!b.task || b.landT > 0 || b.mode === 'carry' || b.mode === 'eatloot';
      if (!busy && !b.seen && de > WL.blind) { b.acc = 0; continue; }                     // (off-screen: paused)
      const T = WL.tiers; let iv = 0;
      if (!busy) for (let k = 0; k < T.length; k++) if (de < T[k][0]) { iv = T[k][1]; break; } else iv = T[T.length - 1][1];
      b.acc = (b.acc || 0) + dt;
      if (b.acc < iv) continue;
      if (steps >= WL.steps && !b.fl) { if (steps === WL.steps) { cursor = bi; steps++; } continue; }   // (over budget: next frame, from here)
      if (steps < WL.steps) steps++;
      stepBird(b, Math.min(b.acc, 0.5), de < 80 ? birdWorld : midWorld); b.acc = 0;
      b.stepped = frame;
      if (!b.events.length) continue;
      const loud = de < WL.hear && (b.seen || de < WL.blind);                             // (no sound for far / unseen birds)
      for (const ev of b.events) {
        if (!loud) continue;
        if (ev === 'land') { if (d < 40) { sound('land', b.x, b.y, b.z, 0.8); if (R() < 0.7) { sound('grunt', b.x, b.y + 0.5, b.z, 0.5); b.gapeT = 0.6; } } continue; }
        if (ev === 'flush') {
          // (an ibis taking off: loud whooshing beats, and as often as not a croak of protest - the bill opens with it)
          // (a mob going up at once: the nearest few are heard - the take-off budget refills ~6 a second)
          if (flushSnd >= 1) { flushSnd--; if (b.species === 'ibis') { sound('takeoff', b.x, b.y, b.z, 0.9); if (R() < 0.5 && flushSnd >= 1) { flushSnd--; sound('honk', b.x, b.y + 0.6, b.z); b.gapeT = 0.9; } } else sound('flap', b.x, b.y, b.z, 0.7); }
          if (b.species === 'gull' && R() < 0.4) sound('squawk', b.x, b.y + 0.5, b.z);
        }
        else { sound(ev, b.x, b.y + (b.mode === 'perch' ? 0 : 0.4), b.z, 0.8); if (b.species === 'ibis') b.gapeT = 0.9; }   // (the croak with its bill open)
      }
    }
    // flying ibises: slow deep "whump" wingbeats on each downstroke, the nearest three within 25 m of the camera
    camera.getWorldPosition(camPos);
    const nb = nearestFlying(birds, camPos.x, camPos.z, WL.wingbeatR, beatOut, beatDist);
    for (let k = 0; k < nb; k++) { const b = beatOut[k]; if (b.beatOn !== frame - 1) b.wing.beat = b.wing.phase; b.beatOn = frame; if (wingbeatNow(b) && (b.seen || beatDist[k] < 100)) { sound('wingbeat', b.x, b.y, b.z); stats.wingbeats = (stats.wingbeats || 0) + 1; } }
    // bin chickens squabbling: two at the same bin - a croak, a bill clack, wings up, and one hops off (twice a second)
    if (slow) for (const b of birds) {
      if (b.species !== 'ibis' || b.act !== 'bin' || b.mode !== 'forage' || !b.home.bin || (b.sqT = (b.sqT || 0) - WL.slowStep) > 0) continue;
      if (!b.seen || Math.abs(b.x - player.x) + Math.abs(b.z - player.z) > WL.hear) continue;   // (only where you'd see and hear it)
      for (const o of birds) {
        if (o === b || o.species !== 'ibis' || o.mode !== 'forage' || o.home.bin !== b.home.bin || Math.abs(o.x - b.x) + Math.abs(o.z - b.z) > 1.6) continue;
        b.sqT = 15 + R() * 20; o.sqT = 8;
        b.gapeT = 1; o.gapeT = 0.8; b.act = 'stretch'; b.t = 1.2;
        sound('grunt', b.x, b.y + 0.5, b.z); sound('clack', b.x, b.y + 0.55, b.z, 0.5); sound('flap', o.x, o.y, o.z, 0.6);
        const s = spot(o.x, o.z, 3); if (s) fly(o, { x: s.x, y: groundY(s.x, s.z), z: s.z }, 'forage', 1.4);
        stats.squabbles = (stats.squabbles || 0) + 1;
        break;
      }
    }
    // the nesting magpies carol from their branches now and then (a morning chorus)
    for (const t of swoops.territories) if (t.state === 'perched' && R() < dt / ((hour > 5 && hour < 9) ? 20 : 70) && hour > 4.8 && hour < 19) sound('carol', t.bird.x, t.bird.y, t.bird.z);
    // lunch
    if ((eatT -= dt) <= 0) { eatT = 1; refreshEaters(); }
    for (const e of meals.step(dt, mealWorld)) onMeal(e);
    // your food and the bin chickens after it
    food?.update(dt);
    // possums
    for (const p of possums) {
      const d = Math.abs(p.tree.x - player.x) + Math.abs(p.tree.z - player.z);
      const pw = possumWorld; pw.player.x = player.x; pw.player.z = player.z; pw.player.onFoot = !player.driving;
      if (d > WL.near) { if (slow) stepPossum(p, WL.slowStep, pw); continue; }
      stepPossum(p, dt, pw);
      for (const ev of p.events) if (ev === 'hiss') { sound('hiss', p.x, p.y + 0.3, p.z); if (d < 12) hint('possum', 'A possum hisses at you. Fair enough - it\'s their tree.', 2.5); }
    }
    draw();
    const ms = performance.now() - a0;
    stats.ms = ms; stats.msAvg = stats.msAvg * 0.97 + ms * 0.03; stats.steps++;
  }

  // ---- drawing
  const A = [0, 0, 0, 0], B = [0, 0, 0, 0], C = [0, 0, 0, 0];
  const camPos = new THREE.Vector3();
  let branchN = 0;
  const _bt = new THREE.Vector3(), _bd = new THREE.Vector3(), _bu = new THREE.Vector3(), _bx = new THREE.Vector3(), _bm = new THREE.Matrix4(), _bq = new THREE.Quaternion();
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _c = new THREE.Color();
  function pushBird(b) {
    const F = flocks[b.species]; if (!F) return;
    const w = b.wing, h = b.head || { pitch: 0, yaw: 0, roll: 0 };
    const flying = !!b.fl || b.mode === 'fly' || b.mode === 'carry';
    A[0] = w.flap; A[1] = w.outer; A[2] = w.open; A[3] = w.tail;
    B[0] = flying ? (FLY[b.species]?.neck ?? 0) * (b.flare ? 0.6 : 1) : h.pitch; B[1] = flying ? 0 : h.yaw; B[2] = flying ? 0 : b.legSwing || 0; B[3] = w.legs || 0;
    // (the ibis: its ankle bend and head thrust, src/wildlife/rig.js; in the air the legs trail straight, the neck out)
    C[0] = flying ? 0 : h.roll; C[1] = w.sweep || 0; C[2] = flying ? 0 : b.knee || 0; C[3] = packHead(flying ? FLY[b.species]?.thrust || 0 : b.thrust || 0, b.gape || 0);
    const pitch = (w.pitch || 0) + (flying ? 0 : b.bodyPitch || 0);
    F.pushIf(b.stepped === frame || !!b.fl || b.landT > 0 || !!b.sk, b.id, b.x, b.y + (b.bob || 0), b.z, b.heading, pitch, w.bank || 0, 1, A, B, C);
    const LM = b.loot && (lootMeshes[b.loot] || lootMeshes.sandwich), li = LM ? lootN[LM.name] || 0 : 0;
    if (LM && li < 4) {
      // in the bill: the tip posed as the shader poses the head (rig.js ibisBillTip), then the body's turn and place
      _e.set(pitch, b.heading, w.bank || 0, 'YXZ'); _q.setFromEuler(_e);
      if (b.species === 'ibis') ibisBillTip(B[0], B[1], C[0], flying ? FLY.ibis?.thrust || 0 : b.thrust || 0, _bt, _bd);
      else { _bt.set(0, 0.26, 0.3); _bd.set(0, -0.3, 1).normalize(); }
      _bt.applyQuaternion(_q); _bd.applyQuaternion(_q);
      _bt.x += b.x; _bt.y += b.y + (b.bob || 0); _bt.z += b.z;
      // the food's +Z along the bill, its +Y as near up as that allows; its middle in the bill, a little back from the tip
      _bx.crossVectors(_bu.set(0, 1, 0), _bd); if (_bx.lengthSq() < 1e-6) _bx.set(1, 0, 0); _bx.normalize();
      _bu.crossVectors(_bd, _bx);
      _bm.makeBasis(_bx, _bu, _bd); _bq.setFromRotationMatrix(_bm);
      _p.copy(_bt).addScaledVector(_bd, -0.03).addScaledVector(_bu, -0.035 * LOOT_SCALE);
      _s.setScalar(LOOT_SCALE); _m.compose(_p, _bq, _s); _s.setScalar(1);
      LM.setMatrixAt(li, _m); lootN[LM.name] = li + 1;
      const at = lootAt.get(b) || { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, kind: '' };
      at.x = _p.x; at.y = _p.y; at.z = _p.z; at.tx = _bt.x; at.ty = _bt.y; at.tz = _bt.z; at.kind = b.loot; at.f = frame; lootAt.set(b, at);
    }
  }
  function draw() {
    for (const k in flocks) flocks[k].begin();
    for (const k in lootN) lootN[k] = 0; branchN = 0;
    if (lootAt.size) for (const b of lootAt.keys()) if (!b.loot) lootAt.delete(b);
    camera.getWorldPosition(camPos);
    const D = WL.draw, D2 = D * D;
    const night = ctx.night?.() ?? 0;
    const I2 = WL.ibisDraw * WL.ibisDraw;
    // (only the ones in view: an out-of-view bird costs no matrix write)
    for (const b of birds) { if (!b.seen) continue; const dx = b.x - player.x, dz = b.z - player.z, d2 = dx * dx + dz * dz; if (d2 < (b.species === 'ibis' ? I2 : D2)) pushBird(b); }
    for (const t of nesters) { const b = t.bird, dx = b.x - player.x, dz = b.z - player.z; if (dx * dx + dz * dz < D2) { b.head = b.head || { pitch: 0, yaw: 0, roll: 0 }; b.stepped = frame; pushBird(b); } }
    const PD2 = 110 * 110;
    for (const p of possums) {
      if (!p.visible) continue;
      const dx = p.x - player.x, dz = p.z - player.z; if (dx * dx + dz * dz > PD2) continue;
      const q = p.pose;
      // eyeshine: at night, when it's looking your way
      let eyes = 0;
      if (night > 0.3) {
        const hx = Math.sin(p.heading + q.headYaw), hz = Math.cos(p.heading + q.headYaw), cx = camPos.x - p.x, cz = camPos.z - p.z, cd = Math.hypot(cx, cz) || 1;
        const f = (hx * cx + hz * cz) / cd;
        eyes = night * Math.max(0, Math.min(1, (f - 0.2) / 0.6)) * (cd < 60 ? 1 : 0.5);
      }
      A[0] = 0; A[1] = 0; A[2] = 0; A[3] = -q.tail;
      B[0] = q.headPitch; B[1] = q.headYaw; B[2] = q.legs; B[3] = q.rear * -0.9;
      C[0] = q.headRoll || 0; C[1] = 0; C[2] = -q.curl; C[3] = eyes;
      flocks.possum.pushIf(true, p.id ?? 0, p.x, p.y, p.z, p.heading, p.pitch, 0, 1, A, B, C);
      if ((p.mode === 'branch' || p.mode === 'sleep' || (p.mode === 'hiss' && p.prev === 'branch')) && branchN < 32) {
        const T = treeInfo(p.tree.kind), a = Math.atan2(p.z - p.tree.z, p.x - p.tree.x), len = trunkR(p.tree.kind, T.branch) + 1.6;
        _p.set(p.tree.x + Math.cos(a) * len / 2, p.y - 0.03, p.tree.z + Math.sin(a) * len / 2);
        _e.set(-0.12, Math.atan2(Math.cos(a), Math.sin(a)), 0, 'YXZ'); _q.setFromEuler(_e); _s.set(1, 1, len); _m.compose(_p, _q, _s); _s.set(1, 1, 1);
        branchMesh.setMatrixAt(branchN++, _m);
      }
    }
    for (const k in flocks) flocks[k].end();
    // (empty: hidden, so three.js doesn't bind and draw zero instances every frame - main + shadow passes)
    for (const k in lootMeshes) { const m = lootMeshes[k], n = lootN[m.name] || 0; m.count = n; m.visible = n > 0; if (n) m.instanceMatrix.needsUpdate = true; }
    branchMesh.count = branchN; branchMesh.visible = branchN > 0; if (branchN) branchMesh.instanceMatrix.needsUpdate = true;
  }

  // ---- debug
  const nearestNest = () => nesters.slice().sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))[0];
  const api = {
    /** the stolen food drawn this frame (in view): [{ kind, x, y, z (its middle), tx, ty, tz (the bill tip) }] (tests) */
    get loot() { return [...lootAt.values()].filter(l => l.f === frame); },
    update, birds, possums, nesters, habitat: H, swoops, meals, flocks, stats, audio, food,
    /** the loading warm-up (main.js warmShaders, lite: three compiles only what's visible): the flocks shown for it */
    warm(on) { for (const k in flocks) flocks[k].mesh.visible = on || flocks[k].n > 0; for (const k in lootMeshes) lootMeshes[k].visible = on || lootMeshes[k].count > 0; branchMesh.visible = on || branchMesh.count > 0; ibisLod?.warm(on); food?.warm?.(on); },
    ibis: ibisLod,   // (audio.carol: the recorded carol's state)
    get season() { return inSeason(); }, set season(v) { seasonOverride = v; },
    buildMs: 0,
    counts() {
      const c = {}; for (const b of birds) c[b.species] = (c[b.species] || 0) + 1;
      c.ibis = ibisLod ? ibisLod.N : 0; c.ibisNear = ibisLod ? ibisLod.stats.near : 0;
      c.nestingMagpies = nesters.length; c.possums = possums.length; return c;
    },
    stats2() {
      const vis = {}; for (const k in flocks) vis[k] = flocks[k].n;
      return { counts: api.counts(), drawn: vis, possumsOut: possums.filter(p => p.visible).length, season: inSeason(), swoop: { ...stats }, meals: { ...meals.stats, active: meals.meals.length }, ms: +stats.msAvg.toFixed(3) };
    },
    nests: () => swoops.debug(),
    /** where nest i is (a spot on the lawn 8 m from the tree) for __game.teleport */
    goNest(i = 0) { const t = nesters[i]; if (!t) return null; const s = spotNear(W, t.x, t.z, 10, R, true, 30) || t; return { x: s.x, z: s.z, park: t.park }; },
    /** the nearest nest has a go at the player now */
    swoopMe() { playerTarget(); if (!PT.ok) return { ok: false, why: 'player not swoopable now (car / night / down / mission)' }; const t = swoops.force(PT, swoopWorld); return t ? { ok: true, nest: t.id, park: t.park, dist: Math.round(Math.hypot(t.x - player.x, t.z - player.z)) } : null; },
    /** the nearest passer-by in a nest's patch gets swooped */
    swoopPed() {
      const t = nearestNest(); if (!t) return null;
      const p = (ctx.peds?.list || []).filter(okPed).sort((a, b) => Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z))[0];
      if (!p || Math.hypot(p.x - t.x, p.z - t.z) > t.r) return { ok: false, why: 'nobody in the patch' };
      const tg = pedTarget(p); byKey.set(tg.key, p); swoops.force(tg, swoopWorld); return { ok: true, nest: t.id };
    },
    /** lunch for the nearest sitter (or standing person) near the player, and a bird after it */
    lunch() {
      refreshEaters();
      const e = eaters.slice().sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))[0];
      if (!e) return { ok: false, why: 'nobody sitting or standing about within 50 m' };
      const m = meals.force(e, mealWorld); onMeal({ type: 'meal', meal: m });
      return { ok: true, who: e.key, sitting: e.sitting, kind: m.kind, dist: Math.round(Math.hypot(e.x - player.x, e.z - player.z)) };
    },
  };
  // ---- the runtime switch (src/features.js, main.js: __game.features.set('wildlife', false)): everything made here
  // leaves the scene and its GPU resources go - the flocks (the ibis LOD's mid flock first: it shares the near one's
  // geometry), the loot and branch meshes, your food; people's lunch props are put away; the shared hand-prop table
  // stays (a bounded set). update() / draw() are never called again: main.js drops it and makes a new one with ctx.
  api.ctx = ctx;
  api.dispose = () => {
    if (api.disposed) return;
    api.disposed = true;
    food?.dispose();
    for (const m of meals.meals || []) (m.eater?.ref || eaterOf.get(m.key))?.h?.prop?.(m.kind, false);
    ibisLod?.dispose?.();
    for (const k in flocks) flocks[k].dispose();
    for (const k in lootMeshes) { const m = lootMeshes[k]; scene.remove(m); m.dispose?.(); }   // (the food model and material are shared)
    for (const m of [branchMesh]) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); m.dispose?.(); }
    birds.length = 0; possums.length = 0; walkers = []; eaters = []; eaterOf.clear(); byKey.clear();
  };
  api.buildMs = +(performance.now() - t0).toFixed(1);
  return api;
}
