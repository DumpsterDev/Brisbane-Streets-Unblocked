// Common brushtail possums in the park trees (src/wildlife/habitat.js possumTrees), pure (no three.js).
// By day they're asleep in a hollow (not drawn) - a few doze curled up on a branch where you can see them. From dusk
// (each one its own time, 17:45-19:30) they come out onto a branch, look about, climb down head first, potter about
// under the tree (sniffing, sitting up), scurry across to the next tree and up it, and are back in by dawn. At night
// their eyes shine in your light (iC.w eyeshine, from the renderer). Come too close and one rears up and hisses, then
// bolts for the nearest trunk and up it.
//   newPossum(id, tree, trees, R) ; stepPossum(p, dt, world) ; world: { hour, groundY, player {x, z, speed}, ok(x, z) }
// p.visible says whether to draw it; p.x/y/z, p.heading, p.pitch (+ nose down: -PI/2 climbing up), p.pose for the rig.
import { treeInfo, trunkR } from './habitat.js';

export const POSSUM = {
  out: [17.75, 19.5],          // h: when each one comes out
  back: [4.6, 5.6],            // h: back in the hollow by
  daySleepers: 0.15,           // share asleep on a branch in the open by day
  hiss: 3.2, hissUp: 2.0,      // m: too close on the ground / under its branch
  run: 2.6, walk: 0.55, climb: 0.85,
  crossR: 32,                  // m: trees it'll scurry across to
};
const TAU = Math.PI * 2;
const rr = (R, a, b) => a + R() * (b - a);
const wrap = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const ease = (c, w, k, dt) => c + (w - c) * (1 - Math.exp(-k * dt));
const inWindow = (h, a, b) => (a <= b ? h >= a && h < b : h >= a || h < b);

export function newPossum(id, tree, trees = [], R = Math.random) {
  const p = { id, tree, home: tree, trees, x: tree.x, y: 0, z: tree.z, heading: 0, pitch: 0, roll: 0, mode: 'den', t: 0, visible: false,
    out: rr(R, ...POSSUM.out), back: rr(R, ...POSSUM.back), sleeper: R() < POSSUM.daySleepers, a: R() * TAU, legPhase: 0, v: 0,
    pose: { headPitch: 0, headYaw: 0, headRoll: 0, legs: 0, tail: 0.2, curl: 0.4, eyes: 0, rear: 0 }, hissT: 0, events: [], R, tx: 0, tz: 0 };
  return p;
}
function trunkPos(p, tree, y, out = p, gy = 0) {
  const r = trunkR(tree.kind, y - gy) + 0.1;
  out.x = tree.x + Math.cos(p.a) * r; out.z = tree.z + Math.sin(p.a) * r; out.y = y;
  return out;
}
function branchPos(p, tree) {
  const T = treeInfo(tree.kind), r = trunkR(tree.kind, T.branch) + 0.8;
  return { x: tree.x + Math.cos(p.a) * r, z: tree.z + Math.sin(p.a) * r, y: T.branch };
}

/** -> true when it's awake (out of the hollow) at hour h */
export function possumOut(p, h) { return inWindow(h, p.out, p.back); }

export function stepPossum(p, dt, world) {
  const R = p.R, h = world.hour, P = world.player, gy = world.groundY(p.tree.x, p.tree.z);
  p.events.length = 0;
  const awake = possumOut(p, h);
  p.t -= dt; p.hissT -= dt;
  const pose = p.pose;
  const dP = Math.hypot(P.x - p.x, P.z - p.z);
  // ---- too close: rear up and hiss (on the ground: then bolt for a tree)
  if (awake && p.hissT <= 0 && (p.mode === 'ground' || p.mode === 'cross' || p.mode === 'branch') && P.onFoot !== false) {
    const lim = p.mode === 'branch' ? POSSUM.hissUp : POSSUM.hiss;
    const dd = p.mode === 'branch' ? Math.hypot(dP, p.y - gy - 1.6) : dP;
    if (dd < lim) { p.prev = p.mode; p.mode = 'hiss'; p.t = 1.1; p.hissT = 7; p.events.push('hiss'); }
  }
  switch (p.mode) {
    case 'den': {
      p.visible = false;
      if (awake) {                                       // out onto a branch
        p.a = R() * TAU; Object.assign(p, branchPos(p, p.tree)); p.y += gy; p.mode = 'branch'; p.t = rr(R, 6, 20); p.visible = true;
        p.heading = Math.atan2(p.x - p.tree.x, p.z - p.tree.z); p.pitch = 0;
      } else if (p.sleeper) {
        p.a = p.a || 1; Object.assign(p, branchPos(p, p.tree)); p.y += gy; p.mode = 'sleep'; p.visible = true;
        p.heading = Math.atan2(p.x - p.tree.x, p.z - p.tree.z) + 1.2; p.pitch = 0;
      }
      break;
    }
    case 'sleep': {                                      // curled up on a branch, tail round, head tucked
      p.visible = true;
      pose.headPitch = ease(pose.headPitch, 0.9, 3, dt); pose.headYaw = ease(pose.headYaw, 0.9, 3, dt); pose.curl = ease(pose.curl, 1.4, 3, dt);
      pose.tail = ease(pose.tail, 0.6, 3, dt); pose.legs = 0; pose.rear = 0;
      if (awake) { p.mode = 'branch'; p.t = rr(R, 4, 12); }
      break;
    }
    case 'branch': {
      p.visible = true;
      if ((p.lookT = (p.lookT ?? 0) - dt) <= 0) { p.lookT = rr(R, 0.6, 2.2); p.lookYaw = (R() - 0.5) * 2.2; p.lookPitch = (R() - 0.3) * 0.7; }
      pose.headYaw = ease(pose.headYaw, p.lookYaw ?? 0, 6, dt); pose.headPitch = ease(pose.headPitch, p.lookPitch ?? 0, 6, dt);
      pose.tail = ease(pose.tail, 0.9, 3, dt); pose.curl = ease(pose.curl, 0.9, 3, dt); pose.legs = 0; pose.rear = ease(pose.rear, 0, 4, dt);
      if (!awake) { p.mode = 'den'; break; }
      if (p.t <= 0) {
        // down the side of the trunk that has good ground at its foot (never into a wall, the water or the road)
        const r0 = trunkR(p.tree.kind, 0) + 0.35;
        let a = null;
        for (let k = 0; k < 8 && a == null; k++) { const aa = p.a + k * 0.8; if (world.ok(p.tree.x + Math.cos(aa) * r0, p.tree.z + Math.sin(aa) * r0)) a = aa; }
        if (a != null && R() < 0.7) { p.a = a; p.mode = 'climbDown'; trunkPos(p, p.tree, p.y, p, gy); p.heading = Math.atan2(p.x - p.tree.x, p.z - p.tree.z); }
        else p.t = rr(R, 5, 14);
      }
      break;
    }
    case 'climbDown': case 'climbUp': {
      const up = p.mode === 'climbUp', top = gy + treeInfo(p.tree.kind).branch;
      p.y += (up ? 1 : -1) * POSSUM.climb * (p.flee ? 1.8 : 1) * dt;
      p.a += dt * 0.25;                                 // (spiralling round the trunk a little)
      trunkPos(p, p.tree, p.y, p, gy);
      p.heading = up ? Math.atan2(p.tree.x - p.x, p.tree.z - p.z) : Math.atan2(p.x - p.tree.x, p.z - p.tree.z);
      p.pitch = ease(p.pitch, up ? -Math.PI / 2 * 0.92 : Math.PI / 2 * 0.92, 10, dt);
      p.legPhase += dt * 3.2; pose.legs = Math.sin(p.legPhase * TAU) * 0.7; pose.headPitch = up ? -0.3 : 0.4; pose.headYaw = 0;
      pose.tail = up ? -0.2 : 0.4; pose.curl = 0.2; pose.rear = 0;
      if (up && p.y >= top) {
        p.flee = false;
        Object.assign(p, branchPos(p, p.tree)); p.y += gy; p.pitch = 0; p.heading = Math.atan2(p.x - p.tree.x, p.z - p.tree.z);
        p.mode = awake ? 'branch' : 'den'; p.t = rr(R, 8, 22);
      } else if (!up && p.y <= gy + 0.02) {
        p.y = gy; p.pitch = 0; p.mode = 'ground'; p.t = rr(R, 10, 26); p.tx = p.x; p.tz = p.z;
        p.x = p.tree.x + Math.cos(p.a) * (trunkR(p.tree.kind, 0) + 0.35); p.z = p.tree.z + Math.sin(p.a) * (trunkR(p.tree.kind, 0) + 0.35);
      }
      break;
    }
    case 'ground': {                                     // pottering about under the tree
      if (!awake) { toTree(p, p.tree, false); break; }
      const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz);
      if (d < 0.15) {
        if ((p.pauseT = (p.pauseT ?? 0) - dt) <= 0) {
          p.pauseT = rr(R, 1, 3.5);
          p.sitUp = R() < 0.35;                          // sits up on its haunches, sniffing
          const a = R() * TAU, r = rr(R, 1, 6), x = p.tree.x + Math.cos(a) * r, z = p.tree.z + Math.sin(a) * r;
          if (world.ok(x, z)) { p.tx = x; p.tz = z; }
        }
        p.v = ease(p.v, 0, 8, dt);
      } else { p.sitUp = false; p.heading = turn(p.heading, Math.atan2(dx, dz), 5, dt); p.v = ease(p.v, Math.min(POSSUM.walk, d), 5, dt); }
      p.x += Math.sin(p.heading) * p.v * dt; p.z += Math.cos(p.heading) * p.v * dt; p.y = world.groundY(p.x, p.z);
      p.legPhase += dt * p.v * 3.5; pose.legs = Math.sin(p.legPhase * TAU) * Math.min(0.6, p.v * 1.2);
      pose.rear = ease(pose.rear, p.sitUp ? 1 : 0, 5, dt);
      pose.headPitch = ease(pose.headPitch, p.sitUp ? -0.5 : 0.35 + Math.sin(performance_now() * 0.006 + p.id) * 0.15, 6, dt);
      pose.headYaw = ease(pose.headYaw, p.sitUp ? Math.sin(performance_now() * 0.002 + p.id) * 0.7 : 0, 4, dt);
      pose.tail = ease(pose.tail, 0.15, 4, dt); pose.curl = ease(pose.curl, 0.3, 4, dt);
      p.pitch = ease(p.pitch, -0.5 * pose.rear, 6, dt);
      if (p.t <= 0) {
        const others = p.trees.filter(t => t !== p.tree && Math.hypot(t.x - p.tree.x, t.z - p.tree.z) < POSSUM.crossR && clearLine(world, p.x, p.z, t.x, t.z, trunkR(t.kind, 0) + 0.2));
        if (others.length && R() < 0.4) { p.tree = others[Math.floor(R() * others.length)]; p.mode = 'cross'; }
        else toTree(p, p.tree, false);
      }
      break;
    }
    case 'cross': case 'flee': {                         // scurrying to a tree, then up it
      const tr = p.tree, r = trunkR(tr.kind, 0) + 0.12;
      const ax = tr.x + Math.cos(p.a) * r, az = tr.z + Math.sin(p.a) * r;
      const dx = ax - p.x, dz = az - p.z, d = Math.hypot(dx, dz);
      p.heading = turn(p.heading, Math.atan2(dx, dz), 8, dt);
      p.v = ease(p.v, POSSUM.run * (p.mode === 'flee' ? 1.25 : 1), 6, dt);
      const s = Math.min(d, p.v * dt);
      p.x += Math.sin(p.heading) * s; p.z += Math.cos(p.heading) * s; p.y = world.groundY(p.x, p.z);
      p.legPhase += dt * 4.2; pose.legs = Math.sin(p.legPhase * TAU) * 0.8; pose.rear = 0; pose.tail = -0.1; pose.curl = 0.1;
      pose.headPitch = 0.1; pose.headYaw = 0; p.pitch = Math.sin(p.legPhase * TAU) * 0.08;
      if (d < 0.2) { p.a = Math.atan2(p.z - tr.z, p.x - tr.x); p.flee = p.mode === 'flee'; p.mode = 'climbUp'; p.y = world.groundY(p.x, p.z); }
      break;
    }
    case 'hiss': {                                       // rear up at you, hissing
      p.heading = turn(p.heading, Math.atan2(P.x - p.x, P.z - p.z), 6, dt);
      if (p.prev !== 'branch') { pose.rear = ease(pose.rear, 1, 10, dt); p.pitch = ease(p.pitch, -0.6, 10, dt); }
      pose.headPitch = ease(pose.headPitch, -0.35, 10, dt); pose.headYaw = 0; pose.tail = ease(pose.tail, 0.8, 8, dt); pose.curl = 1.2;
      if (p.t <= 0) {
        if (p.prev === 'branch') { p.mode = 'branch'; p.t = rr(R, 3, 8); }
        else { p.pitch = 0; pose.rear = 0; toTree(p, nearestTree(p, world), true); }
      }
      break;
    }
  }
  return p;
}
const performance_now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
function turn(h, want, rate, dt) { const d = wrap(want - h); return wrap(h + Math.max(-rate * dt, Math.min(rate * dt, d))); }
function nearestTree(p, world) {
  let best = p.tree, bd = Hyp(p, p.tree);
  for (const t of p.trees) { const d = Hyp(p, t); if (d < bd && clearLine(world, p.x, p.z, t.x, t.z, trunkR(t.kind, 0) + 0.2)) { bd = d; best = t; } }
  return best;
}
/** good ground all the way from a to b (stopping `stop` m short of b: the trunk) */
export function clearLine(world, ax, az, bx, bz, stop = 0) {
  const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 0.7);
  for (let i = 1; i < n; i++) {
    const s = i / n; if (L * (1 - s) < stop) break;
    if (!world.ok(ax + (bx - ax) * s, az + (bz - az) * s)) return false;
  }
  return true;
}
const Hyp = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function toTree(p, tree, flee) {
  p.tree = tree; p.a = Math.atan2(p.z - tree.z, p.x - tree.x);
  p.mode = flee ? 'flee' : 'cross';
}
