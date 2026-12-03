// The birds in an online room (builder B3, 2026-10-29; docs/online/SHARED_WORLD.md 4.2). The owner, after the first
// two-device playtest: "the birds ... I see it in one player but not the other". Online, every screen draws the SAME
// birds - the room's canonical habitat (src/sim/wildsched.js buildWildPlan: desktop density, the room's seed) - where
// the shared schedule has them at the room's tick: same ids, same places, same activity. A phone draws a ranked subset
// beyond the near ring (35 m), never different birds. What each bird looks like doing it (the legs, the head, the
// wings, the calls) is cosmetic and local (src/wildlife/birds.js posePresent).
// Flushing: this screen checks only its OWN player against the birds near it; when it would flush one it flushes the
// bird's group here at once and sends FLUSH (src/multiplayer/wild.js); everyone else applies the room's echo from its
// tick, so a mob that went up 150 ms ago on A goes up 150 ms in on B, and lands on the same perches.
// The wildlife's events (sync-wild, 2026-10-30: ambient:wildlife_events - src/sim/wildevents.js), the same on every screen:
//   swoops     each territory's nesting magpie on its branch; a run on a passer-by is the room's schedule (the walker
//              nearest the nest when its window's run begins), a run on a player is that player's game's (it decides for
//              its own player as solo's swoop.js does - in the patch, the notice roll, the rests - and sends SWOOP). Every
//              screen draws the same passes from the run's tick at where it draws the target; the peck (or the miss) is the
//              target's game's alone (a give-up after a helmet / waving arms goes out as a SWOOP with fewer passes)
//   lunch      a meal window on each bench sitter's seat (people.js seatKey) and the bird that comes for it - flown in,
//              sneaking up, eyeing it off, the snatch, the getaway - all from the room's seed and clock; a player who
//              walks up on the thief sends a FLUSH of its id and it is off on every screen, the meal saved
//   your food  src/wildlife/food.js as solo, on the room's own bin chickens: the ones that come for your food are taken off
//              the schedule by your game (its brains, solo's stepBird) and relayed to the others (NPC kind bird: where,
//              flying or not, the wind-up and the lunge, the loot in the bill), who draw them in place of their copy; let go,
//              each is walked or flown back onto the schedule's place before the relay stops. SNATCH: the grab's noise
//   possums    a possum per canonical possum tree on the room's clock (asleep by day, a few curled on a branch in the open;
//              out at dusk on a night of 40 s segments by hash); the hiss at a player too close is a pose, never a move
import * as THREE from '../../vendor/three/three.module.js';
import { Flock, packHead, ibisBillTip } from './rig.js';
import { newBird, posePresent, stepBird, fly, BIRD } from './birds.js';
import { createWildlifeAudio } from './sounds.js';
import { FLY, nearestFlying, wingbeatNow } from './flight.js';
import { swoopOutcome, SW } from './swoop.js';
import { createFood } from './food.js';
import { standOk, spotNear } from './habitat.js';
import { TOUCH, LITE } from '../device.js';
import { foodGeo, FOOD_KINDS, FOOD_MAT } from '../foodgeo.js';
import { Speech, PRIO } from '../speech.js';
import { SPECIES, ACT, ACT_NAME, WS, speciesInfo } from '../sim/wildsched.js';
import { possumPlanSteps, possumAt, POS, nestPerch, swoopShape, reshape, swoopAt, walkerSwoopIn, swoopSeason, SWP, mealIn, theftPlan, thiefAt, seatHash, MEALS } from '../sim/wildevents.js';
import { worldHours } from '../sim/walkers.js';

const TAU = Math.PI * 2;
const CATCH_UP = 0.25;   // s: the time constant a late flush's jump is eased out over (about 0.6 s to a centimetre)
const wrap = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const smooth = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const WAVING = new Set(['Jab', 'Cross', 'Hook', 'Uppercut', 'Punch', 'Block', 'HandsUp', 'Wave', 'Wave~M', 'Kick', 'Shove', 'FistShake']);
const THIEF_LINES = { gull: ['Oi! Get lost, ya bloody seagull!', 'My chips! Mate, that was my chips!'], magpie: ['Hey! That magpie just took my lunch!', 'Oi! Give it back, ya cheeky magpie!'], crow: ['Oi! Bloody crow!', 'That crow just mugged me!'], currawong: ['Oi! Give that back!', 'Cheeky so-and-so!'] };
/** the relay record of a bird another game runs (NPC kind bird): anim = 0x80 | act (0 still, 1 walking, 2 flying) | pose << 2
 *  (1 the wind-up, 2 the lunge) | loot << 4 (FOOD_KINDS index + 1); state | flags << 8 = its canonical id */
export const BIRD_NET = Object.freeze({ act: ['still', 'walk', 'fly'], pose: ['', 'windup', 'lunge'] });
export const birdAnim = (act, pose, loot) => 0x80 | (act & 3) | ((pose & 3) << 2) | ((loot & 7) << 4);
const LOOT_SCALE = 0.7;

/** ctx: as createWildlife's, plus wild (src/multiplayer/wild.js: plan, sched, tickF(), flushGroup(g, x, z), fraction, swoop),
 *  people() (the shared walkers: src/multiplayer/walkers.js), remotes() (online.remotes), npcEach(kind, fn) (the relay) */
export function createOnlineWildlife(ctx, WL, IBIS) {
  const { scene, camera, player, groundY, wild, W } = ctx;
  const t0 = performance.now();
  const plan = wild.plan, sched = wild.sched, N = plan.N, seed = plan.seed >>> 0;
  const frac = wild.fraction;
  // ---- one bird object each (made once: nothing is allocated a frame)
  const birds = new Array(N);
  for (let i = 0; i < N; i++) {
    const b = newBird(i, SPECIES[plan.SPEC[i]], { x: plan.HX[i], z: plan.HZ[i] }, [], Math.random);
    b.y = groundY(b.x, b.z); b.drawn = false; b.seen = false; b.wasFly = false; b.stepped = 0; b.ox = 0; b.oy = 0; b.oz = 0;
    birds[i] = b;
  }
  const flocks = {};
  const MAXN = { magpie: 48, crow: 16, currawong: 12, ibis: IBIS.max, gull: 16, possum: 32 };
  for (const k of Object.keys(MAXN)) flocks[k] = new Flock(scene, k, MAXN[k], { shadow: k !== 'ibis' });
  const audio = createWildlifeAudio(ctx.sfx);
  const NO_SOUND = typeof location !== 'undefined' && /[?&]wlsound=0(&|$)/.test(location.search || '');
  const NO_FOOD = typeof location !== 'undefined' && /[?&]wlfood=0(&|$)/.test(location.search || '');
  const sound = NO_SOUND ? () => false : (name, x, y, z, g) => audio.play(name, x, y, z, g);
  const stats = { ms: 0, msAvg: 0, steps: 0, evaluated: 0, drawn: 0, flushesSent: 0, flushesLocal: 0, skippedRank: 0, runs: 0, myRuns: 0, hits: 0, meals: 0, thefts: 0, shoos: 0, brains: 0, relayed: 0, snatchSent: 0 };
  // ---- per frame
  const S = { x: 0, z: 0, h: 0, arc: 0, act: 0, sub: '', dx: 0, dz: 0, fl: 0, yaw: 0, ep: 0 };
  const idx = [], drawnList = [];
  let candX = 1e9, candZ = 1e9, candT = 0, frame = 0, flushSnd = 3;
  const frustum = new THREE.Frustum(), _pv = new THREE.Matrix4(), _sph = new THREE.Sphere(new THREE.Vector3(), 0.9);
  const camPos = new THREE.Vector3();
  const beatOut = new Array(WL.wingbeatMax).fill(null), beatDist = new Float64Array(WL.wingbeatMax);
  const sentAt = new Map();   // group -> the tick this screen last flushed it (one a group per WS.flushGap: the room's rule too)
  const A = [0, 0, 0, 0], B = [0, 0, 0, 0], C = [0, 0, 0, 0];
  // the loot in a bird's bill (one small instanced mesh a food kind, src/foodgeo.js's shared model and material) and the
  // branch under a possum: as solo (src/wildlife/index.js), hidden while empty
  const lootMeshes = {}, lootN = {};
  for (const k of FOOD_KINDS) {
    const m = new THREE.InstancedMesh(foodGeo(k), FOOD_MAT, 4);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.count = 0; m.visible = false; m.name = 'wildlife_loot_' + k; m.castShadow = false;
    scene.add(m); lootMeshes[k] = m;
  }
  const branchMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.08, 1, 5).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95, flatShading: true }), 32);
  branchMesh.frustumCulled = false; branchMesh.count = 0; branchMesh.visible = false; branchMesh.castShadow = true; branchMesh.name = 'wildlife_branch'; scene.add(branchMesh);
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
  const _bt = new THREE.Vector3(), _bd = new THREE.Vector3(), _bu = new THREE.Vector3(), _bx = new THREE.Vector3(), _bm = new THREE.Matrix4(), _bq = new THREE.Quaternion();
  let branchN = 0;
  function pushBird(b, id = b.id) {
    const F = flocks[b.species]; if (!F) return false;
    const w = b.wing, h = b.head, flying = !!b.fl || b.mode === 'fly' || b.mode === 'carry';
    A[0] = w.flap; A[1] = w.outer; A[2] = w.open; A[3] = w.tail;
    B[0] = flying ? (FLY[b.species]?.neck ?? 0) * (b.flare ? 0.6 : 1) : h.pitch; B[1] = flying ? 0 : h.yaw; B[2] = flying ? 0 : b.legSwing || 0; B[3] = w.legs || 0;
    C[0] = flying ? 0 : h.roll; C[1] = w.sweep || 0; C[2] = flying ? 0 : b.knee || 0; C[3] = packHead(flying ? FLY[b.species]?.thrust || 0 : b.thrust || 0, b.gape || 0);
    const pitch = (w.pitch || 0) + (flying ? 0 : b.bodyPitch || 0);
    const ok = F.pushIf(true, id, b.x, b.y + (b.bob || 0), b.z, b.heading, pitch, w.bank || 0, 1, A, B, C);
    const LM = b.loot && (lootMeshes[b.loot] || lootMeshes.sandwich), li = LM ? lootN[LM.name] || 0 : 0;
    if (LM && li < 4) {
      // in the bill: the tip posed as the shader poses the head (rig.js ibisBillTip), then the body's turn and place
      _e.set(pitch, b.heading, w.bank || 0, 'YXZ'); _q.setFromEuler(_e);
      if (b.species === 'ibis') ibisBillTip(B[0], B[1], C[0], flying ? FLY.ibis?.thrust || 0 : b.thrust || 0, _bt, _bd);
      else { _bt.set(0, 0.26, 0.3); _bd.set(0, -0.3, 1).normalize(); }
      _bt.applyQuaternion(_q); _bd.applyQuaternion(_q);
      _bt.x += b.x; _bt.y += b.y + (b.bob || 0); _bt.z += b.z;
      _bx.crossVectors(_bu.set(0, 1, 0), _bd); if (_bx.lengthSq() < 1e-6) _bx.set(1, 0, 0); _bx.normalize();
      _bu.crossVectors(_bd, _bx);
      _bm.makeBasis(_bx, _bu, _bd); _bq.setFromRotationMatrix(_bm);
      _p.copy(_bt).addScaledVector(_bd, -0.03).addScaledVector(_bu, -0.035 * LOOT_SCALE);
      _s.setScalar(LOOT_SCALE); _m.compose(_p, _bq, _s); _s.setScalar(1);
      LM.setMatrixAt(li, _m); lootN[LM.name] = li + 1;
    }
    return ok;
  }
  const hourAt = tick => ((worldHours(tick) % 24) + 24) % 24;
  const myId = () => (typeof wild.myId === 'number' ? wild.myId : 0);
  const people = () => ctx.people?.() || null;
  const remotes = () => ctx.remotes?.() || null;
  const dropOff = b => { b.ox = b.oy = b.oz = 0; };

  // ================================================================ your food and the bin chickens after it (food.js)
  // (H.ibises: the colonies the food sits by - the canonical plan's bin chicken groups and their kinds)
  const H = { ibises: [] };
  for (let g = 0; g < plan.G; g++) { const why = plan.GWHY?.[g]; if (!why) continue; const i = plan.G0[g]; H.ibises.push({ x: plan.HX[i], z: plan.HZ[i], colony: g, why }); }
  const food = NO_FOOD ? null : createFood({ ctx, scene, W, H, birds, sound, R: Math.random, groundY, ok: (x, z) => standOk(W, x, z), spot: (x, z, r) => spotNear(W, x, z, r, Math.random, true, 10),
    tier: LITE ? 'lite' : TOUCH ? 'touch' : 'desktop', touch: !!TOUCH });
  // the birds this game runs (your food's harassers, its thief) - off the schedule, relayed - and the others' relayed ones
  const brains = new Set(), relayList = [], relayedNow = [];
  const brainWorld = { groundY, spot: (x, z, r) => spotNear(W, x, z, r, Math.random, true, 10), ok: (x, z) => standOk(W, x, z), threats: [], hour: 12, R: Math.random };
  const busyBrain = b => !!b.task || !!b.loot || !!b.fl || b.mode === 'fly' || b.mode === 'carry' || b.mode === 'eatloot' || b.mode === 'goto' || b.mode === 'hold' || !!b.sk;
  let stolenSeen = food ? food.stats.stolen : 0;
  /** a brain's frame: solo's stepBird while it is on the job; then back onto the schedule's place (walked under 3 m, else
   *  flown, eased in), and given back */
  function stepBrain(b, dt, tick) {
    const i = b.id;
    if (!b.ret && busyBrain(b)) { brainWorld.hour = hourAt(tick); stepBird(b, Math.min(dt, 0.1), brainWorld); if (b.mode !== 'fly' && b.mode !== 'carry') b.y = groundY(b.x, b.z); return; }
    sched.at(i, tick, S);
    const sy = groundY(S.x, S.z) + S.h + S.arc;
    if (!b.ret) {
      const d = Math.hypot(S.x - b.x, S.z - b.z), flyBack = d > 3 || S.act === ACT.fly || S.act === ACT.perch;
      b.ret = { t0: tick, x0: b.x, y0: b.y, z0: b.z, d, fly: flyBack, dur: Math.max(12, Math.ceil(d / (flyBack ? 6 : 0.9) * 30) + (flyBack ? 20 : 0)) };
      b.task = null; b.sk = null; b.pose = null; b.mode = flyBack ? 'fly' : 'forage'; if (!flyBack) b.fl = null;
    }
    const R = b.ret, u = Math.min(1, (tick - R.t0) / R.dur), k = smooth(u);
    const px = b.x, pz = b.z;
    b.x = R.x0 + (S.x - R.x0) * k; b.z = R.z0 + (S.z - R.z0) * k; b.y = R.y0 + (sy - R.y0) * k + (R.fly ? Math.min(3, 0.6 + R.d * 0.25) * 4 * u * (1 - u) : 0);
    const mv = Math.hypot(b.x - px, b.z - pz);
    if (mv > 1e-4) b.heading = Math.atan2(b.x - px, b.z - pz);
    posePresent(b, dt, R.fly ? ACT.fly : ACT.walk, 'look', R.fly ? 0 : mv / Math.max(1e-3, dt), u);
    if (u >= 1) { brains.delete(b); b.ret = null; b.brain = false; b.mode = ACT_NAME[S.act]; b.fl = null; b.loot = false; dropOff(b); }
  }
  /** the relay record of one of mine (main.js registerOnlineNpcs: kind bird) */
  function relayPose(b, o) {
    o.x = b.x; o.z = b.z; o.y = b.y + (b.bob || 0); o.heading = b.heading;
    const fly = !!b.fl || b.mode === 'fly' || b.mode === 'carry' || !!(b.ret && b.ret.fly);
    const act = fly ? 2 : (b.v || 0) > 0.05 ? 1 : 0, pose = b.pose === 'windup' ? 1 : b.pose === 'lunge' ? 2 : 0;
    o.anim = birdAnim(act, pose, b.loot ? FOOD_KINDS.indexOf(b.loot) + 1 : 0);
    o.speed = fly ? FLY[b.species]?.v || 7 : b.v || 0;
    o.state = b.id & 255; o.flags = (b.id >> 8) & 255;
    return true;
  }
  // the others' relayed birds: drawn in place of this screen's copy, while their records come
  const RELAY_FRESH = 0.6, RELAY_EASE = 8;   // (1/s: how fast a relayed bird is eased onto its records' curve)   // s: a bird whose records stopped this long ago is the schedule's again (eased in from there)
  function takeRelayed() {
    relayedNow.length = 0;
    const me = myId();
    ctx.npcEach?.('bird', (e, age) => {
      if (e.owner === me || age > RELAY_FRESH || !e.n) return;
      const i = (e.state | (e.flags << 8)) >>> 0; if (i >= N) return;
      const b = birds[i]; if (brains.has(b)) return;   // (mine: this screen runs it)
      b.relayE = e; b.relayF = frame; b.taken = true; relayedNow.push(b);
    });
  }
  function drawRelayed(b, dt) {
    const e = b.relayE, an = e.pa | 0, act = an & 3, pose = (an >> 2) & 3, loot = (an >> 4) & 7;
    const px = b.x, pz = b.z;
    // (carried on by the relay's own velocity and eased onto its curve, as npcs.js draws a relayed body: a bin chicken's
    //  hops and lunges at 5 records a second read as a speed wobble drawn straight off the samples)
    if (b.rsF !== frame - 1 || Math.abs(b.rsx - e.px) + Math.abs(b.rsz - e.pz) > 4) { b.rsx = e.px; b.rsz = e.pz; }
    else { const k = 1 - Math.exp(-RELAY_EASE * dt), qx = b.rsx + (e.vx || 0) * dt, qz = b.rsz + (e.vz || 0) * dt; b.rsx = qx + (e.px - qx) * k; b.rsz = qz + (e.pz - qz) * k; }
    b.rsF = frame;
    b.x = b.rsx; b.y = e.py; b.z = b.rsz; b.heading = e.ph;
    b.loot = loot ? FOOD_KINDS[loot - 1] : false;
    b.mode = act === 2 ? 'fly' : 'forage'; b.relayAct = BIRD_NET.act[act] || 'still'; b.relayPose = BIRD_NET.pose[pose] || '';
    posePresent(b, dt, act === 2 ? ACT.fly : act === 1 ? ACT.walk : ACT.forage, pose ? 'look' : 'peck', act === 1 ? Math.hypot(b.x - px, b.z - pz) / Math.max(1e-3, dt) : 0, 0.5);
    if (pose) { const h = b.head, up = pose === 1; h.pitch = up ? -0.55 : 0.75; b.actThrust = up ? -0.07 : 0.26; b.wing.open = up ? 0.42 : 0.85; }
    b.drawn = true; b.stepped = frame; dropOff(b);
    drawnList.push(b); pushBird(b);
  }

  // ================================================================ the nesting magpies and their swoops
  const NT = plan.territories.length;
  const nests = [];
  for (let t = 0; t < NT; t++) {
    const P = nestPerch(seed, plan, t), bird = newBird(N + t, 'magpie', { x: P.x, z: P.z }, [], Math.random);
    bird.swooper = true; bird.y = groundY(plan.territories[t].x, plan.territories[t].z) + P.h; bird.x = P.x; bird.z = P.z; bird.heading = P.heading;
    nests.push({ t, x: P.x, z: P.z, y: bird.y, tx: plan.territories[t].x, tz: plan.territories[t].z, heading: P.heading, bird, runKey: '', ph: '', pass: -1, mid: false, rolled: false, memUntil: -1, drawn: false, phase: 'perch', target: '' });
  }
  const NEST_Y = { x: 0, y: 0, z: 0 };
  let playerRestUntil = -1, scanT = 0;
  const wRuns = new Map(), cands = [], WT = {}, TG = { x: 0, z: 0, head: 0, hd: 0 }, SO = {};
  /** the room's passer-by run of nest n in window k (its walker found at its tick, the passes cut where they wander out) */
  function walkerRun(n, k, tick) {
    const key = n.t * 1e7 + k;
    if (wRuns.has(key)) return wRuns.get(key);
    const w = walkerSwoopIn(seed, n.t, k);
    let r = null;
    if (w && swoopSeason(n.t) && hourAt(w.tick) >= SWP.hours[0] && hourAt(w.tick) < SWP.hours[1]) {
      const pp = people(), S2 = pp?.schedule;
      if (tick < w.tick - 30) return null;               // (not yet: looked up again as it comes)
      if (!S2) return null;
      const L = []; S2.near(n.tx, n.tz, SWP.r, w.tick, L);
      let best = null, bd = Infinity;
      for (const q of L) { if (q.state !== 0 || q.end <= w.tick + SWP.maxLen) continue; const d = (q.x - n.tx) ** 2 + (q.z - n.tz) ** 2; if (d < bd || (d === bd && q.id < best.id)) { bd = d; best = q; } }
      if (best) {
        const id = best.id, x = best.x, z = best.z;
        NEST_Y.x = n.x; NEST_Y.y = n.y; NEST_Y.z = n.z;
        const s = swoopShape(seed, n.t, w.tick, w.passes, x, z, NEST_Y, -1);
        // (a passer-by walking on out of the patch: no more passes than the ones it starts while they are in it)
        let p = s.passes; for (let j = 0; j < s.passes; j++) { const q = S2.evalId(id, s.tD[j], WT); if (!q || (q.x - n.tx) ** 2 + (q.z - n.tz) ** 2 > (SWP.r + SWP.leave) ** 2) { p = j; break; } }
        if (p > 0) { if (p < s.passes) { s.passes = p; reshape(seed, s); } r = { terr: n.t, tick: w.tick, passes: s.passes, from: -1, walker: id, x, z, shape: s }; }
      }
    }
    wRuns.set(key, r); if (wRuns.size > 512) wRuns.delete(wRuns.keys().next().value);
    return r;
  }
  const shapeOf = (n, r) => { if (!r.shape) { NEST_Y.x = n.x; NEST_Y.y = n.y; NEST_Y.z = n.z; r.shape = swoopShape(seed, n.t, r.tick, r.passes, r.x, r.z, NEST_Y, r.from); } return r.shape; };
  const byStart = (a, b) => a.tick - b.tick || a.from - b.from;
  /** the run nest n is in at tick (or null): its runs in start order, each ignored while an earlier one (or its rest) holds it */
  function runAt(n, tick) {
    cands.length = 0;
    for (const r of wild.swoop?.runs.get(n.t) || []) cands.push(r);
    const k1 = Math.floor(tick / SWP.win), k0 = Math.floor((tick - SWP.maxLen - SWP.rest[1]) / SWP.win);
    for (let k = k0; k <= k1; k++) { const r = walkerRun(n, k, tick); if (r) cands.push(r); }
    if (cands.length > 1) cands.sort(byStart);
    let endPrev = -Infinity, cur = null, restEnd = -Infinity;
    for (const r of cands) { if (r.tick > tick) break; if (r.tick < endPrev) continue; const s = shapeOf(n, r); endPrev = s.restEnd; restEnd = s.restEnd; cur = tick < s.end ? r : null; }
    n.restEnd = restEnd;
    return cur;
  }
  /** can this screen's player's run start on nest n now: no run, no rest, and none of the room's due before one would be over */
  function nestFree(n, tick) {
    if (runAt(n, tick) || n.restEnd > tick) return false;
    const k0 = Math.floor(tick / SWP.win), k1 = Math.floor((tick + SWP.maxLen + SWP.rest[1]) / SWP.win);
    for (let k = k0; k <= k1; k++) { const w = walkerSwoopIn(seed, n.t, k); if (w && w.tick >= tick - SWP.maxLen && w.tick <= tick + SWP.maxLen + SWP.rest[1]) return false; }
    return true;
  }
  const PT = { kind: 'player', helmet: false, waving: false, running: false, dodging: false };
  function playerOk(tick) {
    const h = hourAt(tick);
    return !player.driving && player.hp > 0 && !(player.down > 0) && h >= SWP.hours[0] && h < SWP.hours[1] && !ctx.missionBusy?.() && !ctx.paused?.();
  }
  /** where the run's target is drawn on this screen now -> TG (false: nowhere to aim at) */
  function targetOf(r, tick, n) {
    // (the way it dives: from its nest towards where the target was when the run began - the same on every screen; their
    //  heading as each screen draws it wobbles, and 9 m behind them a hundredth of a radian is 9 cm a frame)
    TG.hd = r.hd ?? (r.hd = Math.atan2(r.x - n.x, r.z - n.z));
    if (r.walker) {
      const q = people()?.schedule?.evalId(r.walker, tick, WT);
      if (q) { TG.x = q.x; TG.z = q.z; r.lx = q.x; r.lz = q.z; } else { TG.x = r.lx ?? r.x; TG.z = r.lz ?? r.z; }
      TG.head = groundY(TG.x, TG.z) + 1.7; return true;
    }
    if (r.from === myId()) { TG.x = player.x; TG.z = player.z; TG.head = (player.y ?? groundY(player.x, player.z)) + 1.75; return true; }
    const rm = remotes()?.get(r.from);
    if (rm && rm.px === rm.px) { TG.x = rm.px; TG.z = rm.pz; TG.head = (rm.py === rm.py ? rm.py : groundY(rm.px, rm.pz)) + 1.75; return true; }
    TG.x = r.x; TG.z = r.z; TG.head = groundY(r.x, r.z) + 1.75; return true;
  }
  const bodyOfWalker = id => { for (const p of ctx.peds?.list || []) if (p.shared === id && p.h) return p; return null; };
  function stepNest(n, dt, tick) {
    const b = n.bird, dx0 = n.x - player.x, dz0 = n.z - player.z;
    if (dx0 * dx0 + dz0 * dz0 > WL.draw * WL.draw) { n.drawn = false; n.run = null; n.runKey = ''; return; }   // (far: nothing looked up - a run under way is drawn from its tick when you come)
    const r = runAt(n, tick);
    n.run = r;
    NEST_Y.x = n.x; NEST_Y.y = n.y; NEST_Y.z = n.z;
    const px = b.x, py = b.y, pz = b.z;
    let phase = 'perch';
    if (r) {
      targetOf(r, tick, n);
      // (where it aims: the target eased (0.3 s) - each screen draws another player's body with its own small wobble, and the
      //  whole pass rides on that point; eased alike on every screen, a standing target is the same point on all of them)
      if (r.sx === undefined || Math.abs(r.sx - TG.x) + Math.abs(r.sz - TG.z) > 6) { r.sx = TG.x; r.sz = TG.z; }
      else { const k = 1 - Math.exp(-dt / 0.3); r.sx += (TG.x - r.sx) * k; r.sz += (TG.z - r.sz) * k; }
      TG.x = r.sx; TG.z = r.sz;
      const s = shapeOf(n, r); swoopAt(s, NEST_Y, tick, TG, SO);
      b.x = SO.x; b.y = SO.y; b.z = SO.z; phase = SO.phase;
      const key = r.tick + ':' + r.from, mine = r.from === myId() && !r.walker;
      if (n.runKey !== key) { n.runKey = key; n.pass = -1; n.mid = false; n.ph = ''; stats.runs++; sound('warn', n.x, n.y, n.z); sound('carol', n.x, n.y, n.z, 0.8); if (mine) { stats.myRuns++; ctx.toast?.('Magpie! Swooping season - keep moving, wave your arms (F), or wear a helmet (H on a scooter).', 4); } }
      if (phase === 'runup' && n.ph === 'watch') sound('flap', b.x, b.y, b.z);
      if (phase === 'dive' && SO.pass !== n.pass) { n.pass = SO.pass; n.mid = false; sound('whoosh', TG.x, TG.head, TG.z, 0.9); }
      if (phase === 'dive' && !n.mid && SO.u >= 0.5) {
        n.mid = true;
        sound('clack', TG.x, TG.head, TG.z);
        if (mine) {
          // the peck is the target's own game's: solo's odds with this player's helmet, waving arms, running, a dodge
          const ph = ctx.pHuman?.();
          PT.helmet = !!ctx.helmetOn?.(); PT.waving = !!(ph && WAVING.has(ph.moveName)); PT.running = (player.riding ? player.riding.v || 0 : player.speed || 0) > 4.5; PT.dodging = (player.dodgeT || 0) > 0;
          const out = swoopOutcome(PT, Math.random);
          if (out === 'hit') { const dmg = Math.round(SW.dmg[0] + Math.random() * (SW.dmg[1] - SW.dmg[0])); stats.hits++; ctx.hurtPlayer?.(dmg, b.x, b.z); ph?.move?.('HitHead', { mask: 'upper' }); ctx.shake?.(0.25); ctx.toast?.(`Swooped! -${dmg}`, 1.2); }
          else { ctx.shake?.(0.06); if (out === 'abort') ctx.toast?.(PT.helmet ? 'The magpie pulled out - it doesn\'t fancy the helmet.' : 'Arms going like a windmill: the magpie pulled out.', 2.5); }
          if (out === 'abort' && Math.random() < 0.5 && SO.pass + 1 < r.passes) wild.swoop.giveUp(n.t, r.tick, SO.pass + 1, player.x, player.z);
        } else if (r.walker) {
          // (a passer-by ducks the first time, flails after - on every screen at the pass's tick; their line within earshot)
          const p = bodyOfWalker(r.walker);
          if (p?.h) { if (SO.pass === 0) { p.h.move?.('HitHead', { mask: 'upper' }); if (Math.hypot(p.x - player.x, p.z - player.z) < 30) ctx.Reactions?.say?.('moment_magpie', { person: p, follow: () => ({ x: p.x, z: p.z }), speaker: p.h, key: 'swoop:' + key, name: 'Passer-by' }); } else p.h.gesture?.('hands_up'); }
        }
      }
      // (a run on me while I leave the patch: it gives up after this dive - the others are told before it ends)
      if (mine && phase === 'dive' && SO.u < 0.8 && Math.hypot(player.x - n.tx, player.z - n.tz) > SWP.r + SWP.leave && SO.pass + 1 < r.passes) wild.swoop.giveUp(n.t, r.tick, SO.pass + 1, player.x, player.z);
      if (mine && tick >= s.end - 2) { n.memUntil = tick + 30 * (SW.forgetPlayer[0] + Math.random() * (SW.forgetPlayer[1] - SW.forgetPlayer[0])); playerRestUntil = tick + 30 * SW.playerRest; }
    } else { b.x = n.x; b.y = n.y; b.z = n.z; n.runKey = ''; }
    n.ph = phase; n.phase = phase; n.target = r ? (r.walker ? 'walker' : r.from === myId() ? 'me' : 'player') : '';
    // the look of it: the dive's swept wings, a flight's flapping, sat on the branch looking about
    const vx = b.x - px, vy = b.y - py, vz = b.z - pz, vh = Math.hypot(vx, vz);
    if (phase === 'watch' && r) b.heading = Math.atan2(TG.x - b.x, TG.z - b.z);
    else if (phase !== 'perch' && vh > 1e-4) b.heading = Math.atan2(vx, vz);
    else if (phase === 'perch') b.heading = n.heading;
    if (phase === 'perch' || phase === 'watch') posePresent(b, dt, ACT.perch, 'look', 0, 0);
    else {
      posePresent(b, dt, ACT.fly, 'look', 0, phase === 'return' ? 0.5 + SO.u * 0.5 : 0.3);
      const w = b.wing;
      if (phase === 'dive') { const u = SO.u; w.open = 1; w.flap = u < 0.5 ? 0.35 : 0.1 + 0.8 * Math.sin(u * 40); w.outer = u < 0.5 ? -0.5 : 0.3 * Math.sin(u * 40 - 0.7); w.sweep = u < 0.5 ? 0.55 : 0.05; w.pitch = -Math.atan2(vy, Math.max(1e-4, vh)) * 0.8; w.bank = 0; w.legs = 1.2; w.tail = 0; }
    }
    b.mode = phase === 'perch' || phase === 'watch' ? 'perch' : 'fly';
    n.drawn = true; b.drawn = true; b.stepped = frame;
    pushBird(b);
  }
  /** this screen's player in a patch: the notice roll once on the way in, solo's rests and memory (swoop.js), then SWOOP */
  function scanNests(tick) {
    if (!wild.swoop || !playerOk(tick)) return;
    for (const n of nests) {
      const d = Math.hypot(player.x - n.tx, player.z - n.tz);
      if (d > SWP.r + SWP.leave) { n.rolled = false; continue; }
      if (d > SWP.r || n.rolled) continue;
      n.rolled = true;
      if (n.memUntil > tick || playerRestUntil > tick || !swoopSeason(n.t) || !nestFree(n, tick)) continue;
      if (Math.random() >= SW.notice) continue;
      startRun(n, tick);
    }
  }
  function startRun(n, tick) {
    let passes = SWP.passes[0] + Math.floor(Math.random() * (SWP.passes[1] - SWP.passes[0] + 1));
    if (ctx.helmetOn?.()) passes = Math.min(passes, SWP.passesHelmet);
    wild.swoop.start(n.t, passes, player.x, player.z);
    return n;
  }

  // ================================================================ lunch on the benches and its thieves
  const meals = new Map();   // key -> { m, T (the theft or null), o (the sitter), bird, prop, said }
  let mealScan = 0, thiefSlot = 0;
  const perchesNear = (x, z) => {
    const L = sched.near(x, z, 45, []), out = [], seen = new Set();
    for (const i of L) for (let k = 0; k < plan.NPN[i]; k++) { const q = i * WS.NP + k, key = Math.round(plan.PX[q] * 10) * 100003 + Math.round(plan.PZ[q] * 10); if (seen.has(key)) continue; seen.add(key); out.push({ x: plan.PX[q], z: plan.PZ[q], h: plan.PH[q] }); }
    return out;
  };
  /** a sitter's seat as every screen has it: the bench's spot, the way it faces (people.js seatPose without the body's size) */
  function seatOf(o) {
    const b = o.bench, X = o.flip ? -1 : 1, ry = o.flip ? b.ry + Math.PI : b.ry;
    return { x: b.x + Math.cos(b.ry) * o.lx * X, z: b.z - Math.sin(b.ry) * o.lx * X, hd: ry };
  }
  function scanMeals(tick) {
    const k1 = Math.floor(tick / MEALS.win);
    const seen = new Set();
    for (const o of ctx.locals?.list || []) {
      if (o.pose !== 'sit' || !o.seatKey || !o.bench || o.busker || !o.h) continue;
      if (Math.abs(o.x - player.x) > 60 || Math.abs(o.z - player.z) > 60) continue;
      const sh = o.seatHash ?? (o.seatHash = seatHash(o.seatKey));
      for (let k = k1 - 1; k <= k1; k++) {
        const key = sh + ':' + k;
        let a = meals.get(key);
        if (!a) {
          const m = mealIn(seed, sh, k);
          if (!m || tick >= m.t1 + 30 * 40) continue;
          const seat = seatOf(o), T = theftPlan(seed, m, seat, W, perchesNear(seat.x, seat.z));
          if (tick >= Math.max(m.t1, T ? T.end : 0) || tick < m.t0 - 60) continue;
          a = { key, m, T, o, bird: T ? newBird(N + NT + (thiefSlot++ % 64), T.species, { x: T.S.x, z: T.S.z }, [], Math.random) : null, prop: false, said: false, snatched: false, approached: false };
          meals.set(key, a); stats.meals++;
        }
        a.o = o; seen.add(key);
      }
    }
    for (const [key, a] of meals) if (!seen.has(key) || tick >= Math.max(a.m.t1, a.T ? a.T.end : 0)) endMeal(key, a);
  }
  function endMeal(key, a) { if (a.prop) { a.o?.h?.prop?.(a.m.kind, false); a.prop = false; } meals.delete(key); }
  const TH = {};
  function stepMeal(a, dt, tick) {
    const m = a.m, T = a.T, o = a.o;
    const shoo = T ? wild.swoop?.shoos.get(T.id) ?? Infinity : Infinity;
    const stolen = !!T && tick >= T.tS && !(shoo < T.tS);
    // the sitter's lunch in their hand from its start till it is eaten - or taken
    const want = tick >= m.t0 && tick < m.t1 && !stolen;
    if (want !== a.prop && o?.h) { o.h.prop?.(m.kind, want); a.prop = want; }
    if (!T) return;
    thiefAt(T, tick, shoo, TH);
    const b = a.bird;
    if (!TH.vis) { b.drawn = false; return; }
    const dP = Math.hypot(TH.x - player.x, TH.z - player.z);
    // you walking up on it: off it goes (a FLUSH of its id, to everyone), the meal saved
    if (!TH.shooed && (TH.act === 'walk' || TH.act === 'hold') && dP < MEALS.shoo && player.hp > 0 && !player.driving) { if (wild.swoop?.shoo(T.id, player.x, player.z)) { stats.shoos++; sound('flap', TH.x, groundY(TH.x, TH.z), TH.z); } }
    if (!a.approached && tick >= T.tL && b.species === 'ibis') { a.approached = true; sound('honk', TH.x, groundY(TH.x, TH.z) + 0.6, TH.z, 0.5); }
    if (stolen && !a.snatched) {
      a.snatched = true; stats.thefts++;
      sound('flap', T.at.x, groundY(T.at.x, T.at.z), T.at.z); sound(BIRD[b.species].call === 'carol' ? 'warn' : BIRD[b.species].call, T.at.x, groundY(T.at.x, T.at.z) + 0.5, T.at.z, 0.8);
      if (o?.h && Math.hypot(o.x - player.x, o.z - player.z) < 30) {
        o.h.gesture?.('fist_shake');
        const said = b.species === 'ibis' && ctx.Reactions?.say?.('moment_ibis', { person: o, follow: () => ({ x: o.x, z: o.z }), speaker: o.h, key: 'lunch:' + a.key, name: 'Bench' });
        if (!said && !ctx.quiet?.()) { const L = b.species === 'ibis' ? ['Oi! That\'s my sanga, ya bin chicken!'] : THIEF_LINES[b.species] || THIEF_LINES.crow; Speech.show({ key: 'wildlife:lunch:' + a.key, name: '', text: L[T.k % L.length], secs: 2.8, prio: PRIO.chatter, anchor: () => ({ x: o.x, y: groundY(o.x, o.z) + 2.1, z: o.z }) }); }
      }
    }
    const px = b.x, pz = b.z;
    b.x = TH.x; b.z = TH.z; b.y = groundY(TH.x, TH.z) + TH.h; b.loot = TH.loot ? m.kind : false;
    if (TH.dx * TH.dx + TH.dz * TH.dz > 1e-6) { const want2 = Math.atan2(TH.dx, TH.dz), turn = wrap(want2 - b.heading); b.heading = TH.act === 'fly' ? want2 : wrap(b.heading + Math.max(-4 * dt, Math.min(4 * dt, turn))); }
    const act = TH.act === 'fly' ? ACT.fly : TH.act === 'walk' ? ACT.walk : ACT.forage;
    posePresent(b, dt, act, TH.act === 'eat' ? 'peck' : 'look', act === ACT.walk ? Math.hypot(b.x - px, b.z - pz) / Math.max(1e-3, dt) : 0, TH.u);
    b.mode = TH.act === 'fly' ? 'fly' : TH.act; b.drawn = true; b.stepped = frame; a.state = TH.shooed ? 'shooed' : TH.act;
    const dx = b.x - player.x, dz = b.z - player.z;
    if (dx * dx + dz * dz < WL.draw * WL.draw) pushBird(b);
  }

  // ================================================================ possums
  let PP = null;   // the room's possums (built a slice a frame: possumPlanSteps)
  const ppSteps = possumPlanSteps(W, seed), possums = [], PO = {};
  function stepPossums(dt, tick) {
    if (!PP) { const t1 = performance.now(); for (;;) { const r = ppSteps.next(); if (r.done) { PP = r.value; for (let i = 0; i < PP.N; i++) possums.push({ id: i, vis: false, x: 0, y: 0, z: 0, heading: 0, pitch: 0, mode: 'den', pose: { headPitch: 0, headYaw: 0, legs: 0, tail: 0.2, curl: 0.4, rear: 0 }, legPhase: 0, hissT: 0 }); break; } if (performance.now() - t1 > 2) return; } }
    const night = ctx.night?.() ?? 0, D2 = 110 * 110, rem = remotes();
    for (let i = 0; i < PP.N; i++) {
      const p = possums[i];
      const ddx = PP.TX[i] - player.x, ddz = PP.TZ[i] - player.z;
      if (ddx * ddx + ddz * ddz > D2) { p.vis = false; continue; }
      possumAt(seed, PP, i, tick, PO);
      p.vis = PO.vis; if (!p.vis) continue;
      const mv = Math.hypot(PO.x - p.x, PO.z - p.z);
      p.x = PO.x; p.z = PO.z; p.y = groundY(PO.mode === 'ground' || PO.mode === 'cross' ? PO.x : PO.tree < 0 ? PP.TX[i] : PP.trees[PO.tree].x, PO.mode === 'ground' || PO.mode === 'cross' ? PO.z : PO.tree < 0 ? PP.TZ[i] : PP.trees[PO.tree].z) + PO.h;
      p.heading = PO.heading; p.pitch = PO.pitch; p.mode = PO.mode; p.tree = PO.tree; p.treeX = PO.tree < 0 ? PP.TX[i] : PP.trees[PO.tree].x; p.treeZ = PO.tree < 0 ? PP.TZ[i] : PP.trees[PO.tree].z;
      // the look of it (cosmetic): curled asleep; looking about on the branch; legs going; rearing at a player too close
      const q = p.pose, k = 1 - Math.exp(-6 * dt);
      let close = Infinity;
      if (p.mode !== 'sleep') { close = Math.hypot(player.x - p.x, player.z - p.z); if (rem) for (const r of rem.values()) if (r.px === r.px) close = Math.min(close, Math.hypot(r.px - p.x, r.pz - p.z)); }
      const hiss = p.mode !== 'sleep' && (p.mode === 'branch' ? close < POS.hissUp : (p.mode === 'ground' || p.mode === 'cross') && close < POS.hiss);
      if (hiss && p.hissT <= 0) { p.hissT = 7; sound('hiss', p.x, p.y + 0.3, p.z); }
      p.hissT -= dt;
      p.legPhase += dt * mv / Math.max(1e-3, dt) * 3.5;
      const wantRear = hiss ? 1 : 0;
      q.rear += (wantRear - q.rear) * k;
      if (p.mode === 'sleep') { q.headPitch += (0.9 - q.headPitch) * k; q.headYaw += (0.9 - q.headYaw) * k; q.curl += (1.4 - q.curl) * k; q.tail += (0.6 - q.tail) * k; q.legs = 0; }
      else if (p.mode === 'branch') { q.headYaw += (Math.sin(tick / 40 + i) * 0.8 - q.headYaw) * k; q.headPitch += (-0.1 - q.headPitch) * k; q.curl += (0.9 - q.curl) * k; q.tail += (0.9 - q.tail) * k; q.legs = 0; }
      else { q.legs = Math.sin(p.legPhase * TAU) * Math.min(0.8, mv / Math.max(1e-3, dt) * 1.2); q.headPitch += ((p.mode === 'ground' ? 0.35 : 0.1) - q.headPitch) * k; q.headYaw += (0 - q.headYaw) * k; q.curl += (0.3 - q.curl) * k; q.tail += (0.15 - q.tail) * k; }
      if (hiss) { p.heading = Math.atan2(player.x - p.x, player.z - p.z); q.headPitch = -0.35; q.curl = 1.2; }
      // eyeshine at night, when it's looking your way
      let eyes = 0;
      if (night > 0.3) { const hx = Math.sin(p.heading + q.headYaw), hz = Math.cos(p.heading + q.headYaw), cx = camPos.x - p.x, cz = camPos.z - p.z, cd = Math.hypot(cx, cz) || 1; eyes = night * Math.max(0, Math.min(1, ((hx * cx + hz * cz) / cd - 0.2) / 0.6)) * (cd < 60 ? 1 : 0.5); }
      A[0] = 0; A[1] = 0; A[2] = 0; A[3] = -q.tail;
      B[0] = q.headPitch; B[1] = q.headYaw; B[2] = q.legs; B[3] = q.rear * -0.9;
      C[0] = 0; C[1] = 0; C[2] = -q.curl; C[3] = eyes;
      flocks.possum.pushIf(true, i, p.x, p.y, p.z, p.heading, p.pitch - (hiss && p.mode !== 'branch' ? 0.6 * q.rear : 0), 0, 1, A, B, C);
      if ((p.mode === 'branch' || p.mode === 'sleep') && branchN < 32) {
        const a = Math.atan2(p.z - p.treeZ, p.x - p.treeX), len = Math.hypot(p.x - p.treeX, p.z - p.treeZ) + 0.25;
        _p.set(p.treeX + Math.cos(a) * len / 2, p.y - 0.03, p.treeZ + Math.sin(a) * len / 2);
        _e.set(-0.12, Math.atan2(Math.cos(a), Math.sin(a)), 0, 'YXZ'); _q.setFromEuler(_e); _s.set(1, 1, len); _m.compose(_p, _q, _s); _s.set(1, 1, 1);
        branchMesh.setMatrixAt(branchN++, _m);
      }
    }
  }
  // (another player's food grabbed near here: the grab's noise - the bird itself comes by the relay)
  if (wild.swoop) wild.swoop.onSnatch = (bird, x, z) => { if (Math.hypot(x - player.x, z - player.z) < WL.hear) { const y = groundY(x, z); sound('snatch', x, y + 1, z, 1); sound('takeoff', x, y, z, 0.9); } };

  // (online the game steps on the room's 30 Hz ticks, but the screen draws at its own rate: the birds are a function of the
  //  room's clock, so they are evaluated where they are drawn - in present(), once a displayed frame, at the clock's now;
  //  update() only banks the steps' time. Stepped, a 60 Hz screen drew them moving every other frame. A phone's 30 frames
  //  a second evaluate them as often as before)
  let owed = 0, foodDt = 0;
  function update(dt) { owed += dt; foodDt += dt; }
  function present() { const dt = owed; owed = 0; step(dt); }
  let lastTF = NaN;
  function step(dt) {
    const a0 = performance.now();
    frame++;
    const tick = wild.tickF(); stats.tick = tick;
    // (this frame's own time, from the room's clock: present() runs every displayed frame, but the banked step time is 0 on
    //  a frame with no 30 Hz step - what is integrated (your food's birds, a relayed one eased onto its curve, the poses)
    //  moved every other frame on a 60 Hz screen)
    //  (the room's own birds keep the banked step time, as they were checked: tools/test_mp_wild_twin.mjs moves the clock itself)
    const sdt = Math.min(dt, 0.1);
    dt = lastTF === lastTF ? Math.max(0, Math.min(0.1, (tick - lastTF) / 30)) : sdt; lastTF = tick;
    const px = player.x, pz = player.z;
    // your food and the bin chickens after it (food.js runs on the room's own birds: the ones it recruits become brains)
    if (food) { food.update(dt); foodDt = 0; for (const b of birds) { if (!b.brain && (b.task?.snatch || b.loot)) { b.brain = true; brains.add(b); dropOff(b); if (b.fl && !(b.fl.t >= 0)) { const d = b.dest; b.fl = null; fly(b, d || { x: b.x, y: groundY(b.x, b.z), z: b.z }, b.task?.after || 'goto'); } } } }   // (recruited in the schedule's flight: a real flight of its own from here)
    if (food && food.stats.stolen !== stolenSeen) { stolenSeen = food.stats.stolen; for (const b of brains) if (b.loot) { wild.swoop?.snatch(b.id, b.x, b.z); stats.snatchSent++; break; } }
    // the birds whose homes are near you (their homes don't move: looked up again only when you have)
    candT -= sdt;
    if (candT <= 0 || Math.abs(px - candX) + Math.abs(pz - candZ) > 12) { sched.near(px, pz, WL.draw, idx); candX = px; candZ = pz; candT = 1; }
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(_pv);
    camera.getWorldPosition(camPos);
    for (const k in flocks) flocks[k].begin();
    for (const k in lootN) lootN[k] = 0; branchN = 0;
    flushSnd = Math.min(3, flushSnd + sdt * 6);
    const speed = player.driving ? Math.abs(player.driving.v || 0) : player.riding ? player.riding.v || 0 : player.speed || 0;
    const D2 = WL.draw * WL.draw, I2 = WL.ibisDraw * WL.ibisDraw, NEAR2 = WS.near * WS.near;
    drawnList.length = 0;
    let ev = 0;
    // the others' relayed birds (their food's harassers): this frame's records, then drawn in place of the schedule
    takeRelayed();
    for (const b of relayedNow) drawRelayed(b, dt);
    // mine: run here, relayed
    relayList.length = 0;
    for (const b of brains) { stepBrain(b, dt, tick); if (!brains.has(b)) continue; relayList.push(b); const dx = b.x - px, dz = b.z - pz; if (dx * dx + dz * dz < I2) { b.drawn = true; b.stepped = frame; drawnList.push(b); pushBird(b); } }
    stats.brains = brains.size; stats.relayed = relayedNow.length;
    // (another player's flush reaches this screen half a round trip after its tick: its birds are already that far into
    //  the flight and jumped there - 2.6 m in one frame on the two-client check. Drawn from where they were, the
    //  difference eased out over CATCH_UP s: the same flight, the same perches, no jump)
    const late = wild.late, easeK = Math.exp(-sdt / CATCH_UP);
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k], b = birds[i];
      if (b.brain || b.relayF === frame) continue;
      if (b.taken) { b.taken = false; b.relayE = null; sched.at(i, tick, S); const y = groundY(S.x, S.z) + S.h + S.arc; b.ox = b.x - S.x; b.oy = b.y - y; b.oz = b.z - S.z; b.loot = false; }   // (its relay stopped: eased back onto the schedule from where it was drawn)
      sched.at(i, tick, S); ev++;
      const dx = S.x - px, dz = S.z - pz, dd = dx * dx + dz * dz;
      // your own flush: only this screen's player (the others' screens send theirs)
      if (!S.ep && (S.act === ACT.forage || S.act === ACT.walk) && dd < 36 && player.hp > 0) {
        const r = sched.flushDist(i, speed), d = Math.sqrt(dd);
        if (d < r && (speed > 0.4 || d < r * 0.5)) {
          const g = plan.GROUP[i], last = sentAt.get(g);
          if (last === undefined || tick - last >= WS.flushGap) { sentAt.set(g, tick); if (wild.flushGroup(g, px, pz)) stats.flushesSent++; stats.flushesLocal++; sched.at(i, tick, S); }
        }
      }
      b.drawn = false;
      if (dd > (b.species === 'ibis' ? I2 : D2)) continue;
      if (dd > NEAR2 && plan.RANK[i] >= frac) { stats.skippedRank++; continue; }
      const y = groundY(S.x, S.z) + S.h + S.arc;
      _sph.center.set(S.x, y + 0.35, S.z); b.seen = frustum.intersectsSphere(_sph);
      if (!b.seen && dd > WL.blind * WL.blind) { b.x = S.x; b.y = y; b.z = S.z; b.ox = b.oy = b.oz = 0; continue; }
      // the heading: along the leg while it moves, a hashed look direction while it stands (eased: cosmetic)
      const moving = S.act === ACT.walk || S.act === ACT.fly;
      const want = moving && (S.dx * S.dx + S.dz * S.dz) > 1e-4 ? Math.atan2(S.dx, S.dz) : S.yaw * TAU;
      const turn = wrap(want - b.heading), rate = (S.act === ACT.fly ? 6 : 3) * sdt;
      b.heading = wrap(b.heading + Math.max(-rate, Math.min(rate, turn)));
      if (late && late.size && late.has(plan.GROUP[i]) && b.stepped === frame - 1) { b.ox = b.x - S.x; b.oy = b.y - y; b.oz = b.z - S.z; }   // (drawn last frame: from there)
      if (b.ox || b.oy || b.oz) { b.ox *= easeK; b.oy *= easeK; b.oz *= easeK; if (Math.abs(b.ox) + Math.abs(b.oy) + Math.abs(b.oz) < 0.005) b.ox = b.oy = b.oz = 0; }
      b.x = S.x + b.ox; b.y = y + b.oy; b.z = S.z + b.oz; b.act = S.sub; b.mode = ACT_NAME[S.act];
      posePresent(b, sdt, S.act, S.sub, S.act === ACT.walk ? speciesInfo(plan.SPEC[i]).walk : 0, S.fl);
      if (b.events.length && b.seen && dd < WL.hear * WL.hear) for (const e of b.events) {
        if (e === 'flush') { if (flushSnd >= 1) { flushSnd--; sound(b.species === 'ibis' ? 'takeoff' : 'flap', b.x, b.y, b.z, 0.8); } }
        else if (e === 'land') sound('land', b.x, b.y, b.z, 0.7);
      }
      b.drawn = true; b.stepped = frame; drawnList.push(b);
      pushBird(b);
    }
    if (late && late.size) late.clear();
    // the nesting magpies (their swoops), the lunch thieves, the possums
    if ((scanT -= dt) <= 0) { scanT = 0.3; scanNests(Math.floor(tick)); }
    for (const n of nests) stepNest(n, dt, tick);
    if ((mealScan -= dt) <= 0) { mealScan = 0.5; scanMeals(tick); }
    for (const a of meals.values()) stepMeal(a, dt, tick);
    stepPossums(dt, tick);
    for (const k in flocks) flocks[k].end();
    for (const k in lootMeshes) { const m = lootMeshes[k], n = lootN[m.name] || 0; m.count = n; m.visible = n > 0; if (n) m.instanceMatrix.needsUpdate = true; }
    branchMesh.count = branchN; branchMesh.visible = branchN > 0; if (branchN) branchMesh.instanceMatrix.needsUpdate = true;
    // flying ibises' wingbeats (the nearest within 25 m of the camera)
    const nb = nearestFlying(drawnList, camPos.x, camPos.z, WL.wingbeatR, beatOut, beatDist);
    for (let k = 0; k < nb; k++) { const b = beatOut[k]; if (b.beatOn !== frame - 1) b.wing.beat = b.wing.phase; b.beatOn = frame; if (wingbeatNow(b) && b.seen) sound('wingbeat', b.x, b.y, b.z); }
    sched.prune(Math.floor(tick)); wild.swoop?.prune(Math.floor(tick));
    stats.evaluated = ev; stats.drawn = drawnList.length;
    const ms = performance.now() - a0;
    stats.ms = ms; stats.msAvg = stats.msAvg * 0.97 + ms * 0.03; stats.steps++;
  }
  const api = {
    online: true, update, present, birds, flocks, stats, audio, plan, sched, food, meals, brains,
    get possums() { return possums; }, get possumPlan() { return PP; }, get frame() { return frame; },
    /** the nearest nest a run of this screen's player could start on now (or null) */
    freeNest() { const tick = Math.floor(wild.tickF()); return nests.filter(n => nestFree(n, tick)).sort((a, b) => Math.hypot(a.tx - player.x, a.tz - player.z) - Math.hypot(b.tx - player.x, b.tz - player.z))[0] || null; },
    /** sitter o's meal in window k and its thief, as every screen plans it (or null) */
    theftFor(o, k) { if (!o?.seatKey || !o.bench) return null; const m = mealIn(seed, o.seatHash ?? (o.seatHash = seatHash(o.seatKey)), k); if (!m) return null; const seat = seatOf(o); return { m, T: theftPlan(seed, m, seat, W, perchesNear(seat.x, seat.z)), seat }; },
    nesters: nests, habitat: { territories: plan.territories },
    /** the birds this game runs and relays (NPC kind bird: main.js registerOnlineNpcs) and their records */
    get relayBirds() { return relayList; }, relayPose,
    get season() { return swoopSeason(SWP.offSeason); }, set season(v) { /* (the room's: Brisbane's real months) */ },
    nests: () => nests.map(n => ({ id: n.t, x: Math.round(n.tx), z: Math.round(n.tz), park: plan.territories[n.t].park, state: n.phase, target: n.target, active: swoopSeason(n.t) })),
    /** where nest i is (a spot on the lawn 8 m from the tree) for __game.teleport */
    goNest(i = 0) { const n = nests[i]; if (!n) return null; const s = spotNear(W, n.tx, n.tz, 10, Math.random, true, 30) || { x: n.tx, z: n.tz }; return { x: s.x, z: s.z, park: plan.territories[i].park }; },
    /** the nearest free nest has a go at the player now (SWOOP: everyone sees it) */
    swoopMe() {
      const tick = Math.floor(wild.tickF());
      if (!wild.swoop) return { ok: false, why: 'no shared wild world' };
      if (!playerOk(tick)) return { ok: false, why: 'player not swoopable now (car / down / mission / the hour)' };
      const free = nests.filter(n => nestFree(n, tick)).sort((a, b) => Math.hypot(a.tx - player.x, a.tz - player.z) - Math.hypot(b.tx - player.x, b.tz - player.z))[0];
      if (!free) return { ok: false, why: 'every nest is busy or resting' };
      startRun(free, tick);
      return { ok: true, nest: free.t, park: plan.territories[free.t].park, dist: Math.round(Math.hypot(free.tx - player.x, free.tz - player.z)) };
    },
    /** lunch: the room's meals on the benches near you now (none is made up: it is the room's schedule) */
    lunch() { const L = [...meals.values()].map(a => ({ key: a.key, kind: a.m.kind, thief: a.T?.species || null, state: a.state || '', at: Math.round(Math.hypot(a.o.x - player.x, a.o.z - player.z)) })); return L.length ? { ok: true, meals: L } : { ok: false, why: 'nobody on the benches near you is having lunch at the room\'s tick' }; },
    warm(on) { for (const k in flocks) flocks[k].mesh.visible = on || flocks[k].n > 0; for (const k in lootMeshes) lootMeshes[k].visible = on || lootMeshes[k].count > 0; branchMesh.visible = on || branchMesh.count > 0; food?.warm?.(on); },
    counts() { const c = {}; for (const b of birds) c[b.species] = (c[b.species] || 0) + 1; c.nestingMagpies = nests.length; c.possums = PP ? PP.N : 0; return c; },
    stats2() { const vis = {}; for (const k in flocks) vis[k] = flocks[k].n; return { online: true, counts: api.counts(), drawn: vis, ms: +stats.msAvg.toFixed(3), evaluated: stats.evaluated, flushesSent: stats.flushesSent, fp: plan.fp, possumFp: PP?.fp ?? null, runs: stats.runs, meals: meals.size, brains: brains.size, relayed: stats.relayed }; },
    buildMs: 0, ctx,
  };
  api.dispose = () => {
    if (api.disposed) return;
    api.disposed = true;
    food?.dispose();
    for (const [key, a] of meals) endMeal(key, a);
    if (wild.swoop && wild.swoop.onSnatch) wild.swoop.onSnatch = null;
    for (const k in flocks) flocks[k].dispose();
    for (const k in lootMeshes) { const m = lootMeshes[k]; scene.remove(m); m.dispose?.(); }   // (the food model and material are shared)
    scene.remove(branchMesh); branchMesh.geometry.dispose(); branchMesh.material.dispose(); branchMesh.dispose?.();
    birds.length = 0; idx.length = 0; drawnList.length = 0; brains.clear(); relayList.length = 0; relayedNow.length = 0; possums.length = 0;
  };
  api.buildMs = +(performance.now() - t0).toFixed(1);
  return api;
}
// (BIRD: the species table, for the debug panel's labels)
export { BIRD };
