// The bin chickens in three levels, like the people (src/crowd: NEAR rigs, the GPU crowd, far nothing), 2026-10-23 -
// the owner: "the birds must have NO measurable effect ... be smart with resources, we'll add more things in the future".
//   NEAR (within ~22 m of you, out past ~28 m after a second; a small pool: lite 8, touch 14, desktop 32): a full
//        brain - the bird object of src/wildlife/birds.js with its walk, probing, the bill, sounds, flushing, your food
//        (src/wildlife/theft.js createSnatch), drawn in the ibis flock as before. Anyone busy (flying, on a task, with
//        loot) stays NEAR wherever it is.
//   MID  (in view, out to the device's draw distance): no brain and no JS - a second instanced draw of the same vertex
//        data posed by the shader's own loop (src/wildlife/rig.js WL_CYCLE: probing the ground, looking about) from a
//        time and a per-bird seed; each one written once, when the set in view changes; no shadow, no sound.
//   FAR  (beyond it, or out of view): not drawn; a few floats in typed arrays.
// Every planned bird is data (x, z, y, heading, seed, tier) in typed arrays; only the NEAR pool has bird objects, reused
// as birds come and go (re-seeded on the loop's phase both ways, so the hand-over doesn't pop). The levels are looked
// at a slice of the birds a frame (everyone about twice a second).
//   const L = createIbisLOD({ spots, scene, nearFlock, tier, groundY, perchesFor, birds })
//   L.update(dt, player, inView(x, y, z))   once a frame (before the birds are stepped): brains in / out of `birds`
//   L.N, L.stats, L.mid (the MID flock), L.positions() (tests), L.warm(on)
import { newBird } from './birds.js';
import { groundPose } from './flight.js';
import { Flock } from './rig.js';

export const IBLOD = { nearIn: 22, nearOut: 28, dwell: 1.0, slice: 15, rate: 0.11 };
const PROBE = [0.04, 0.48];           // (the loop's probing part, as the shader's: fract(t * rate + seed))

export function createIbisLOD({ spots, scene, nearFlock, tier, groundY, perchesFor, birds, R = Math.random, idBase = 100000 }) {
  const N = spots.length;
  const X = new Float32Array(N), Z = new Float32Array(N), Y = new Float32Array(N), HD = new Float32Array(N), SEED = new Float32Array(N);
  const TIER = new Uint8Array(N).fill(2), BR = new Int16Array(N).fill(-1);
  for (let i = 0; i < N; i++) { X[i] = spots[i].x; Z[i] = spots[i].z; Y[i] = groundY(X[i], Z[i]); HD[i] = R() * Math.PI * 2; SEED[i] = R(); }
  const brains = new Array(tier.near).fill(null), free = [];
  let made = 0, time = 0, cursor = 0, midDirty = true;
  const mid = new Flock(scene, 'ibis', tier.mid, { shadow: false, cycle: true, share: nearFlock });
  mid.mesh.name = 'wildlife_ibis_mid';
  const A = [0, 0, 0, 0], Z4 = [0, 0, 0, 0];
  const stats = { near: 0, mid: 0, far: N, acquired: 0, released: 0, made: 0, full: 0 };
  const phaseOf = i => { const p = (time * IBLOD.rate + SEED[i]) % 1; return p < 0 ? p + 1 : p; };

  function acquire(i) {
    let slot = -1;
    for (let k = 0; k < brains.length; k++) if (!brains[k]) { slot = k; break; }
    if (slot < 0) { stats.full++; return false; }
    const s = spots[i];
    let b = free.pop();
    if (!b) { b = newBird(idBase + i, 'ibis', s, () => [], R); made++; stats.made = made; }
    // the brain takes over where the loop is: the same spot, heading and pose
    b.id = idBase + i; b.planned = i; b.x = X[i]; b.z = Z[i]; b.y = Y[i]; b.heading = HD[i];
    b.home.x = s.x; b.home.z = s.z; b.home.bin = s.bin || null; b.home.colony = s.colony; b.home.why = s.why;
    b.perches = null; b.perchFn = () => perchesFor(s);
    b.mode = 'forage'; b.task = null; b.loot = false; b.fl = null; b.dest = null; b.landT = 0; b.v = 0; b.events.length = 0; b.pose = null;
    groundPose(b); b.legSwing = 0; b.knee = 0; b.bob = 0; b.wk = 0; b.stepPh = 0; b.gape = 0; b.gapeT = 0; b.acc = 0; b.sqT = 5; b.farSince = -1;
    const ph = phaseOf(i), probing = ph >= PROBE[0] && ph < PROBE[1];
    b.act = probing ? 'peck' : 'look'; b.t = probing ? (PROBE[1] - ph) / IBLOD.rate : 1 + R() * 2;
    b.head.pitch = probing ? 1.12 : 0.12; b.head.roll = 0; b.head.yaw = probing ? 0 : 0.45 * Math.sin(time * 0.55 + SEED[i] * 13);
    b.lookYaw = b.head.yaw; b.lookRoll = 0; b.lookT = 1; b.actThrust = probing ? 0.13 : 0; b.thrust = b.actThrust; b.bodyPitch = 0; b.actPitch = probing ? 0.2 : 0.06;
    b.callT = 20 + R() * 60;
    brains[slot] = b; BR[i] = slot;
    if (TIER[i] === 1) midDirty = true;
    TIER[i] = 0; birds.push(b); stats.acquired++;
    return true;
  }
  function release(i, inView, d) {
    const slot = BR[i], b = brains[slot];
    X[i] = b.x; Z[i] = b.z; Y[i] = b.y; HD[i] = b.heading;
    // back on the loop at the matching part of it (probing if it was probing)
    const want = b.act === 'peck' ? 0.2 : 0.7, p = (want - time * IBLOD.rate) % 1;
    SEED[i] = p < 0 ? p + 1 : p;
    const k = birds.indexOf(b); if (k >= 0) { birds[k] = birds[birds.length - 1]; birds.pop(); }
    brains[slot] = null; BR[i] = -1; free.push(b);
    TIER[i] = d < tier.draw && inView ? 1 : 2; if (TIER[i] === 1) midDirty = true;
    stats.released++;
  }
  function rebuildMid() {
    midDirty = false;
    mid.begin();
    let n = 0;
    for (let i = 0; i < N && n < tier.mid; i++) {
      if (TIER[i] !== 1) continue;
      A[0] = SEED[i];
      mid.pushIf(true, i, X[i], Y[i], Z[i], HD[i], 0, 0, 1, A, Z4, Z4); n++;
    }
    mid.end();
  }
  function update(dt, player, inView) {
    time += dt; mid.uTime.value = time;
    // a slice of the birds a frame: everyone about every IBLOD.slice frames
    const K = Math.max(1, Math.ceil(N / IBLOD.slice));
    for (let s = 0; s < K && N; s++) {
      const i = cursor; cursor = (cursor + 1) % N;
      if (BR[i] >= 0) {
        const b = brains[BR[i]], d = Math.hypot(b.x - player.x, b.z - player.z);
        const busy = !!b.fl || !!b.task || !!b.loot || b.mode === 'carry' || b.mode === 'eatloot' || b.landT > 0;
        if (d > IBLOD.nearOut && !busy) { if (b.farSince < 0) b.farSince = time; else if (time - b.farSince >= IBLOD.dwell) release(i, inView(b.x, b.y, b.z), d); }
        else b.farSince = -1;
        continue;
      }
      const d = Math.hypot(X[i] - player.x, Z[i] - player.z);
      if (d < IBLOD.nearIn && acquire(i)) continue;
      const want = d < tier.draw && inView(X[i], Y[i], Z[i]) ? 1 : 2;
      if (want !== TIER[i]) { TIER[i] = want; midDirty = true; }
    }
    if (midDirty) rebuildMid();
    stats.near = 0; for (let k = 0; k < brains.length; k++) if (brains[k]) stats.near++;
    stats.mid = mid.n; stats.far = N - stats.near - stats.mid;
  }
  /** a teleport: every brain let go now (the levels sort themselves out over the next half second) */
  function reset(player, inView) {
    for (let i = 0; i < N; i++) if (BR[i] >= 0 && !brains[BR[i]].fl) release(i, false, 1e9);
    midDirty = true;
  }
  return {
    N, update, reset, stats, mid, brains,
    get time() { return time; },
    /** (tests / debug) every planned bird where it is now */
    positions() { const out = []; for (let i = 0; i < N; i++) { const b = BR[i] >= 0 ? brains[BR[i]] : null; out.push({ i, x: b ? b.x : X[i], z: b ? b.z : Z[i], tier: TIER[i] }); } return out; },
    tierOf: i => TIER[i],
    warm(on) { mid.mesh.visible = on || mid.n > 0; },
    dispose() { mid.dispose(); brains.fill(null); free.length = 0; },
  };
}
