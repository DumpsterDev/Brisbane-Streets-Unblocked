import * as THREE from '../vendor/three/three.module.js';
import { groundY, walkable, inMall, inSouthBank, getWorld, isWater } from './layout.js';
import { rnd, shownOnlyMatrices } from './kit.js';
import { A, makePerson, markShared, isShared } from './assets.js';
import { foodGeo, FOOD_KINDS, FOOD_MAT } from './foodgeo.js';
import { crowdLook, dressPerson } from './clothes.js';
import { SIMLOD, ACTIVE, simState, tier as simTier, maxOwed } from './simlod.js';
import { setGrip, fingerStep, fingersOff } from './fingers.js';
const NET_ONESHOT = new Set(['Punch', 'Stab', 'Windup', 'Kick', 'Shove']);   // (play1 one-shots the NPC relay tells the others of: src/sim/net.js NPC_MOVES)

export const LOD = { x: 0, z: 0 };
// The pose budget (performance stage seven): how often a person's skeleton is posed - the mixer, the arm and phone
// touches. Everything before it in updateGLB (the gait choice, one-shots, hurt / windup / freeze timers) runs on every
// update, so no game event waits for a pose; only how often the bones are moved changes. On screen within 30 m (Manhattan,
// from the camera): every update. On screen 30-70 m: ~30 Hz. Beyond 70 m: 10 Hz (as before). Off screen (main.js
// cullPeople sets h.onScreen): 5 Hz, and posed at once when they come back into view or start a ragdoll (catchUpPose).
// Each person's clock starts at a different point, so the reduced updates spread over frames instead of bunching.
export const POSE = Object.freeze({ near: 30, mid: 70, midDt: 1 / 30, farDt: 0.1, offDt: 0.2 });
/** seconds between poses for a person at Manhattan distance d from the camera (onScreen: false = culled) */
export function poseInterval(d, onScreen) {
  if (onScreen === false) return POSE.offDt;
  return d > POSE.mid ? POSE.farDt : d > POSE.near ? POSE.midDt : 0;
}

const UNIT = new THREE.BoxGeometry(1, 1, 1);
const SPH = new THREE.SphereGeometry(0.5, 12, 8);
const matCache = new Map();
export function mat(c) {
  let m = matCache.get(c);
  if (!m) matCache.set(c, m = markShared(new THREE.MeshLambertMaterial({ color: c })));
  return m;
}
let CAST = true;
const BLOB_GEO = new THREE.CircleGeometry(0.42, 14).rotateX(-Math.PI / 2);
const BLOB_MAT = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
markShared(UNIT, SPH, BLOB_GEO, BLOB_MAT);           // (every person's: Human.dispose never frees them)
// Human.setFade's mesh walk: a mesh not yet on a fade copy gets one - its material cloned with its shader hook (the
// clone's userData is the original's object itself: Material.copy would JSON-copy it, uniforms and textures and all),
// drawn with hashed alpha (three.js USE_ALPHAHASH: a dissolve, no sorting, depth kept). _fadeL: the person's list of them
let _fadeL = null;
// a mesh's fade, kept beside it - not in its userData, which Object3D.copy / clone JSON-copies (a material there writes
// out its textures: seconds of a frozen page): { fadeC (the copy), fadeO (its own material), fadeSh (its castShadow) }
import { FADES, fadeRec } from './fades.js';   // (the records live in src/fades.js: no three.js on the way to them)
export { fadeRec };
const fx = o => { let u = FADES.get(o); if (!u) FADES.set(o, u = { fadeC: undefined, fadeO: undefined, fadeSh: undefined }); return u; };
/** what the fade keeps of a mesh ({} when it isn't fading): src/multiplayer/perf.js, the tests */
/** one mesh back on its own material and shadow, its fade copy disposed (someone dressed it anew meanwhile: theirs stays) */
function unfadeOne(o) {
  const u = FADES.get(o);
  if (!u || !u.fadeC) return;
  if (o.material === u.fadeC) o.material = u.fadeO;
  if (u.fadeSh !== undefined) o.castShadow = u.fadeSh;
  try { u.fadeC.dispose(); } catch { /* */ }
  FADES.delete(o);
}
function underRoot(o, root) { for (let p = o; p; p = p.parent) if (p === root) return true; return false; }
function fadeMesh(o) {
  if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
  const u = fx(o);
  if (u.fadeC && o.material === u.fadeC) return;
  if (u.fadeC) { try { u.fadeC.dispose(); } catch { /* */ } } else _fadeL.push(o);   // (dressed anew mid-fade: a copy of the new one)
  const m = o.material, ud = m.userData;
  let c;
  m.userData = {};
  try { c = m.clone(); } finally { m.userData = ud; }
  c.userData = ud; c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey;
  c.alphaHash = true; c.fadeBase = m.opacity;
  u.fadeO = m; u.fadeC = c; if (u.fadeSh === undefined) u.fadeSh = o.castShadow;
  o.material = c;
}
function part(parent, color, sx, sy, sz, x, y, z, geo = UNIT) {
  const m = new THREE.Mesh(geo, mat(color));
  m.scale.set(sx, sy, sz); m.position.set(x, y, z);
  m.castShadow = CAST;
  parent.add(m);
  return m;
}

// A Brisbane weekday crowd member (src/clothes.js crowdLook): ctx = { hour, southBank, beach, mall }, see crowdCtx().
export function randomLook(ctx) {
  return crowdLook(ctx || { hour: 12.5 });
}
// Where a person stands, for crowdLook: South Bank, near Streets Beach, in the Queen St Mall; hour = game hour.
let BEACH = undefined;
export function crowdCtx(x, z, hour = 12.5) {
  if (BEACH === undefined) {
    const W = getWorld();
    const sb = W && (W.areas?.find(a => a.name === 'Streets Beach' && a.kind === 'tourism=attraction') || W.place?.('Streets Beach'));
    BEACH = W ? (sb ? { x: sb.x, z: sb.z } : null) : undefined;
  }
  const beach = !!BEACH && Math.abs(x - BEACH.x) < 75 && Math.abs(z - BEACH.z) < 75;
  return { hour, southBank: beach || inSouthBank(x, z), beach, mall: inMall(x, z), mix: true };   // (mix: the crowd's 30% - src/crowdlook.js intl)
}

// ------------------------------------------------------------------ body language + fighting clips (tools/make_human.py)
// h.gesture(word): the AI brain's words -> clips. They play over whatever the legs are doing: the upper body (spine
// partly, chest, neck, head, arms), just the head for nods, the whole body for step_back / square_up when standing.
export const GESTURES = {
  wave: 'Wave', point: 'Point', shrug: 'Shrug', hands_up: 'HandsUp', shake_head: 'ShakeHead', step_back: 'StepBack',
  nod: 'Nod', laugh: 'Laugh', facepalm: 'Facepalm', arms_crossed: 'ArmsCrossed', thumbs_up: 'ThumbsUp', beckon: 'Beckon',
  fist_shake: 'FistShake', dismiss: 'Dismiss', square_up: 'SquareUp', clap: 'Clap',
};
const GESTURE_MASK = { ShakeHead: 'head', Nod: 'head', StepBack: 'full', SquareUp: 'full' };
// Clip timing in seconds (tools/make_human.py MOVES; the GLB carries it as the Armature node's extras "moves", this
// copy is for the box-man fallback): dur; impact = when a strike lands; hold / loop = a holdable pose (and the section
// that loops while held); evade (Slip) / absorb (Block) windows; root = root motion the owner applies (Stagger is
// driven back, GetUp stands up ahead of where the hips lay).
export const MOVES_FALLBACK = {
  ArmsCrossed: { dur: 2.9, hold: 0.45, loop: [0.45, 2.45] }, Beckon: { dur: 1.6 }, Block: { absorb: 0.07, dur: 0.5, hold: 0.25 },
  Clap: { dur: 1.5 }, Cross: { dur: 0.6, impact: 0.2 }, Dismiss: { dur: 1.1 }, Down: { dur: 3, loop: [0, 3] }, Facepalm: { dur: 1.9 },
  FistShake: { dur: 1.5 }, GetUp: { dur: 1.9, root: { ease: 'ss', fwd: 0.35, t0: 0.85, t1: 1.75 } }, GuardIdle: { dur: 1, loop: [0, 1] },
  GuardStepB: { dur: 0.5, loop: [0, 0.5] }, GuardStepF: { dur: 0.5, loop: [0, 0.5] }, GuardStepL: { dur: 0.5, loop: [0, 0.5] },
  GuardStepR: { dur: 0.5, loop: [0, 0.5] }, HandsUp: { dur: 1.9 }, HitBody: { dur: 0.7667 }, HitHead: { dur: 0.5667 },
  Hook: { dur: 0.6333, impact: 0.2 }, Hurt: { dur: 0.4 }, Idle: { dur: 2, loop: [0, 2] }, Jab: { dur: 0.5, impact: 0.133 },
  Kick: { dur: 0.8667, impact: 0.333 }, Laugh: { dur: 1.9333 }, Nod: { dur: 1 }, Point: { dur: 1.7 }, Punch: { dur: 0.6, impact: 0.167 },
  ShakeHead: { dur: 1.2 }, Shove: { dur: 0.7333, impact: 0.267 }, Shrug: { dur: 1.4 }, Slip: { dur: 0.5667, evade: [0.04, 0.34] },
  SquareUp: { dur: 1.7667, hold: 0.6, loop: [0.6, 1.2] }, Stab: { dur: 0.6, impact: 0.233 },
  Stagger: { dur: 1.2, root: { back: 0.9, ease: 'out2', t0: 0, t1: 0.95 } }, StepBack: { dur: 1.3 }, Taunt: { dur: 1.6 },
  ThumbsUp: { dur: 1.4 }, Uppercut: { dur: 0.7333, impact: 0.3 }, Walk: { dur: 1, loop: [0, 1] }, Wave: { dur: 1.2 },
  Windup: { dur: 0.4, hold: 0.4 },
  BatIdle: { dur: 2, hold: 0, loop: [0.01, 2] }, BatWalk: { dur: 1, hold: 0, loop: [0.01, 1] }, BatSwing: { dur: 0.8333, hold: 0.2333, impact: 0.3667 }, BatSwing2: { dur: 0.7, hold: 0.1667, impact: 0.3 }, BatSwing3: { dur: 0.8333, hold: 0.2, impact: 0.4 }, Throw: { dur: 0.6333, hold: 0.1667, release: 0.3333 },
};
/** Timing of clip `name` (see MOVES_FALLBACK): from the loaded human.glb when it has the table. */
export function moveInfo(name) { if (name && name.endsWith('~M')) name = name.slice(0, -2); return (A.human?.moves || MOVES_FALLBACK)[name] || MOVES_FALLBACK[name] || null; }

// Layered clips: sampled straight from the clip's tracks (no per-person mixer actions) and blended over the mixer's
// pose bone by bone with a mask and a fade; interrupting one layer with another cross-fades from a snapshot of the
// pose on screen, so nothing pops.
const BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
const NB = BONES.length, BI = Object.fromEntries(BONES.map((n, i) => [n, i])), LEG0 = BI.thighL;
const MASKS = {
  full: new Float32Array(NB).fill(1),
  upper: Float32Array.from(BONES, n => n === 'spine' ? 0.6 : n === 'chest' || n === 'neck' || n === 'head' || /arm|hand/.test(n) ? 1 : 0),
  head: Float32Array.from(BONES, n => n === 'neck' || n === 'head' ? 1 : 0),
};
const SAMPLERS = new Map();
// 'Clip~M': the clip mirrored left <-> right (the shoo: the free left hand waves while the right holds the food) -
// the L/R bones swapped, each rotation flipped across the body's mid-plane (Blender-symmetric rolls: x, -y, -z, w)
const MIRROR_I = BONES.map(n => BI[/L$/.test(n) ? n.slice(0, -1) + 'R' : /R$/.test(n) ? n.slice(0, -1) + 'L' : n]);
function sampler(name) {
  const clips = A.human?.clips;
  if (!clips) return null;
  const mir = name.endsWith('~M'), base = mir ? name.slice(0, -2) : name;
  let s = SAMPLERS.get(name);
  if (s && s.clip === clips[base]) return s;
  const clip = clips[base];
  if (!clip) return null;
  s = { clip, dur: clip.duration, q: [], p: null };
  for (const tr of clip.tracks) {
    const k = tr.name.lastIndexOf('.'), i0 = BI[tr.name.slice(0, k)], prop = tr.name.slice(k + 1);
    if (i0 === undefined) continue;
    const i = mir ? MIRROR_I[i0] : i0;
    if (prop === 'quaternion') s.q.push({ i, f: tr.createInterpolant(), m: mir });
    else if (prop === 'position' && i === 0) s.p = tr.createInterpolant();
  }
  SAMPLERS.set(name, s);
  return s;
}
const mirQ = q => q.set(q.x, -q.y, -q.z, q.w);
// the swat (move opts.swat = amplitude, 0..1): an angry flapping chop of the arm on top of the clip - the upper arm
// pitches about the body's sideways axis, the elbow and wrist whip after it (the mirrored ~M clips: the left arm)
const _sq = new THREE.Quaternion(), _sq2 = new THREE.Quaternion(), _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sm = new THREE.Matrix4();
const SWAT = { hz: 3.4, arm: 0.75, bias: -0.35, elbow: 0.65, wrist: 0.6, lag: 0.9 };
function swatArm(root, B, L) {
  const left = L.name.endsWith('~M'), ua = B[left ? 5 : 8], fa = B[left ? 6 : 9], hd = B[left ? 7 : 10];
  const s = L.swat * L.w, ph = L.age * SWAT.hz * 2 * Math.PI;
  // upper arm: about the body's sideways axis, in its parent's frame (last frame's matrices: the chest barely moves)
  const par = ua.parent;
  if (par) {
    _sq.setFromRotationMatrix(_sm.extractRotation(par.matrixWorld)).invert();
    _sq2.setFromRotationMatrix(_sm.extractRotation(root.matrixWorld));
    _sa.set(1, 0, 0).applyQuaternion(_sq2).applyQuaternion(_sq).normalize();
    ua.quaternion.premultiply(_sq.setFromAxisAngle(_sa, s * (SWAT.bias + SWAT.arm * Math.sin(ph))));
  }
  // elbow + wrist: about the elbow's hinge (the upper arm's bone axis x the forearm's), lagging: the whip
  _sa.set(0, 1, 0); _sb.set(0, 1, 0).applyQuaternion(fa.quaternion);
  _sa.cross(_sb); if (_sa.lengthSq() < 1e-4) _sa.set(1, 0, 0); _sa.normalize();
  const e = s * SWAT.elbow * Math.sin(ph - SWAT.lag);
  fa.quaternion.premultiply(_sq.setFromAxisAngle(_sa, e));
  _sb.set(1, 0, 0);
  hd.quaternion.multiply(_sq.setFromAxisAngle(_sb, s * SWAT.wrist * Math.sin(ph - 2 * SWAT.lag)));
}
const _lq = new THREE.Quaternion(), _lq2 = new THREE.Quaternion(), _lv = new THREE.Vector3();
// gait choice (m/s, smoothed speed): [up, down] thresholds - start moving above move[0], stop below move[1]; start
// running above run[0], back to walking below run[1] (h.gaitRun overrides it: a chaser jogs where you'd walk);
// dwell: seconds before another gait change
const GAIT = { move: [0.32, 0.18], run: [4.2, 3.4], dwell: 0.3 };
// The player walks at 1.65 m/s and sprints at 7.4 m/s. Hysteresis keeps the
// transition stable during acceleration and braking; ordinary walking stays on Walk.
export const PLAYER_GAIT = Object.freeze([2.7, 2.3]);
const LOCO = new Set(['Idle', 'Twitch', 'Walk', 'Run', 'GuardIdle', 'GuardStepF', 'GuardStepB', 'GuardStepL', 'GuardStepR']);
const STRIDE = new Set(['Walk', 'Run', 'GuardStepF', 'GuardStepB', 'GuardStepL', 'GuardStepR']);   // (left foot down at 0)
// loops a crowd starts at a random point of (so people who start walking or stop on the same frame - the whole crowd
// on the first one - aren't in step, or breathing in unison)
const DESYNC = new Set(['Idle', 'Twitch', 'Walk', 'Run', 'GuardIdle', 'Strum']);
// h.lookYaw (rad, + = to their left): the head and neck turn that way over the pose (a glance at the traffic, a passer-by)
const LOOK = { neck: 0.4, head: 0.6, rate: 4, max: 1.1 };
// h.bump() (src/bodies.js contact reactions): the torso on a damped spring - stiffness k (1/s^2: ~1.2 Hz), damping c
// (1/s: zeta ~0.55, one small overshoot), integrated in sub-steps of sub s; kick / twist: rad/s per unit of bump
// strength; max / maxYaw: the most it leans / twists (rad)
export const BUMP = { k: 60, c: 8.5, sub: 1 / 60, kick: 2.6, twist: 7, max: 0.32, maxYaw: 0.45 };
const BUMP_AX = [['p', 'pv'], ['r', 'rv'], ['y', 'yv']];
const smooth01 = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
// culling bounds from the shared geometry's bind pose, generously padded (a lying, reaching or kicking body stays
// inside): three otherwise works a skinned mesh's sphere out once per new person by skinning every vertex on the
// CPU, 5-20 ms each - a crowd stepping into range at once was a 70 ms frame (tools/perf/hitch_bench.mjs)
function padBounds(root) {
  root.traverse(o => {
    if (!o.isSkinnedMesh || o.boundingSphere) return;
    const g = o.geometry; if (!g.boundingSphere) g.computeBoundingSphere();
    o.boundingSphere = g.boundingSphere.clone(); o.boundingSphere.radius = Math.max(o.boundingSphere.radius * 2, 2);
  });
}

export class Human {
  // height: body scale (default: look.height from the crowd generator, else 0.94-1.06)
  // opts.crowd: start drawn by the GPU crowd (src/crowd: no rig is built until the person comes near or is needed -
  // see toCrowd / fromCrowd); only with the rigged asset loaded and the crowd on (Human.crowdOn)
  constructor(look = randomLook(), height, shadows = true, opts = null) {
    height = height ?? look.height ?? rnd(0.94, 1.06);
    this.look = look;
    this.height = height; this.shadows = shadows;
    this.punchT = 0; this.hurtT = 0; this.windup = 0; this.twitch = 0;
    if (A.human && opts?.crowd && Human.crowdOn && !look.sert) {
      Human.made++; Human.crowdN++;
      this._glb = null;
      this.root = new THREE.Group();
      this.body = new THREE.Group();
      this.root.add(this.body);
      this._shape(look, height);
      if (!shadows) { const b = new THREE.Mesh(BLOB_GEO, BLOB_MAT); b.position.y = 0.02; b.renderOrder = 1; this.root.add(b); this.blob = b; }
      this.cur = null; this.acc = Math.random() * POSE.offDt; this.oneShot = null; this.hurtSeen = 0;
      this.legFix = 0; this.idleRate = 0.82 + Math.random() * 0.36; this.lookYaw = 0; this._lookA = 0;
      this.crowd = crowdState(Math.random() < 0.5 ? 'Walk' : 'Idle', Math.random());
      return;
    }
    Human.live++; Human.made++;                  // (resident bodies: src/population.js counts them; dispose() lets one go)
    if (A.human) {
      const P = makePerson(look, shadows);
      this.glb = P;
      this.root = new THREE.Group();
      this.body = new THREE.Group();
      this.root.add(this.body);
      this.body.add(P.root);
      dressPerson(P, look, shadows);          // Queensland clothes: body shader, hats, skirts (src/clothes.js)
      padBounds(P.root);                      // (culling bounds without skinning every vertex on the CPU)
      shownOnlyMatrices(P.root.getObjectByName('BodyMerged')?.parent);   // (the accessories not worn: no per-frame matrices, kit.js)
      this._shape(look, height);
      if (!shadows) { const b = new THREE.Mesh(BLOB_GEO, BLOB_MAT); b.position.y = 0.02; b.renderOrder = 1; this.root.add(b); this.blob = b; }
      this.cur = null; this.acc = Math.random() * POSE.offDt; this.oneShot = null; this.hurtSeen = 0;   // (acc: a staggered start)
      this.legFix = 0;                        // sitting: thigh pitch (rad) that puts the feet on the ground, see addLocals
      this.idleRate = 0.82 + Math.random() * 0.36;   // everyone breathes and shifts their weight at their own pace
      this.lookYaw = 0; this._lookA = 0;      // a glance (LOOK): wanted, and where the head is now
      return;
    }
    CAST = shadows;
    this.root = new THREE.Group();
    if (!shadows) { const b = new THREE.Mesh(BLOB_GEO, BLOB_MAT); b.position.y = 0.02; b.renderOrder = 1; this.root.add(b); this.blob = b; }
    this.body = new THREE.Group();
    this.root.add(this.body);
    const L = look, s = height, thin = L.thin ? 0.82 : 1;
    this.body.scale.setScalar(s);
    const hipY = 0.92;
    this.hips = new THREE.Group(); this.hips.position.y = hipY; this.body.add(this.hips);
    this.torso = new THREE.Group(); this.hips.add(this.torso);
    part(this.torso, L.pants, 0.34 * thin, 0.16, 0.22, 0, 0.02, 0);
    part(this.torso, L.shirt, 0.4 * thin, 0.56, 0.23, 0, 0.36, 0);
    if (L.dress) part(this.torso, L.shirt, 0.44, 0.36, 0.28, 0, -0.1, 0);
    if (L.hivis) { part(this.torso, 0xc0c0c0, 0.41, 0.04, 0.24, 0, 0.3, 0); part(this.torso, 0xc0c0c0, 0.41, 0.04, 0.24, 0, 0.44, 0); }
    if (L.lanyard) part(this.torso, 0x1b4f9c, 0.08, 0.1, 0.02, 0, 0.36, 0.125);
    if (L.jersey) { part(this.torso, 0xf2c418, 0.41, 0.05, 0.24, 0, 0.5, 0); part(this.torso, 0xf2c418, 0.02, 0.2, 0.2, 0.2 * thin, 0.4, 0); part(this.torso, 0xf2c418, 0.02, 0.2, 0.2, -0.2 * thin, 0.4, 0); }
    if (L.backpack) part(this.torso, L.backpack, 0.3, 0.38, 0.14, 0, 0.36, -0.18);
    // neck & head
    this.head = new THREE.Group(); this.head.position.y = 0.66; this.torso.add(this.head);
    part(this.head, L.skin, 0.1, 0.1, 0.1, 0, 0.02, 0);
    part(this.head, L.skin, 0.21, 0.25, 0.23, 0, 0.17, 0.01, UNIT);
    part(this.head, 0x111111, 0.035, 0.03, 0.01, 0.05, 0.2, 0.125); part(this.head, 0x111111, 0.035, 0.03, 0.01, -0.05, 0.2, 0.125);
    part(this.head, L.skin, 0.04, 0.05, 0.04, 0, 0.15, 0.135);
    if (L.hood) { part(this.head, L.hood, 0.27, 0.3, 0.29, 0, 0.19, -0.02); part(this.head, 0x2a2622, 0.19, 0.2, 0.02, 0, 0.16, 0.128); }
    else {
      const hs = L.hairStyle || 'short';
      part(this.head, L.hair, 0.23, 0.08, 0.25, 0, 0.3, 0);
      part(this.head, L.hair, 0.23, hs === 'long' ? 0.36 : 0.18, 0.06, 0, hs === 'long' ? 0.12 : 0.22, -0.11);
      if (hs === 'bun') part(this.head, L.hair, 0.1, 0.1, 0.1, 0, 0.3, -0.13, SPH);
      if (L.messy) for (let k = 0; k < 5; k++) part(this.head, L.hair, 0.07, 0.07, 0.07, rnd(-0.1, 0.1), rnd(0.32, 0.37), rnd(-0.1, 0.1));
      if (L.hat) { part(this.head, L.hat, 0.24, 0.09, 0.26, 0, 0.33, 0); part(this.head, L.hat, 0.22, 0.02, 0.14, 0, 0.29, 0.17); }
    }
    if (L.beard) part(this.head, L.hair, 0.2, 0.1, 0.05, 0, 0.08, 0.11);
    // arms
    this.arms = [];
    for (const side of [-1, 1]) {
      const sh = new THREE.Group(); sh.position.set(side * 0.24 * thin, 0.6, 0); this.torso.add(sh);
      part(sh, L.sleeve ?? L.shirt, 0.1, 0.3, 0.11, 0, -0.14, 0);
      const el = new THREE.Group(); el.position.y = -0.3; sh.add(el);
      part(el, L.longSleeve ? (L.sleeve ?? L.shirt) : L.skin, 0.085, 0.28, 0.09, 0, -0.13, 0);
      part(el, L.skin, 0.08, 0.09, 0.09, 0, -0.3, 0);
      this.arms.push({ sh, el });
    }
    // legs
    this.legs = [];
    for (const side of [-1, 1]) {
      const hp = new THREE.Group(); hp.position.set(side * 0.1, 0, 0); this.hips.add(hp);
      part(hp, L.pants, 0.15, 0.46, 0.16, 0, -0.22, 0);
      const kn = new THREE.Group(); kn.position.y = -0.45; hp.add(kn);
      part(kn, L.shorts || L.dress ? L.skin : L.pants, 0.12, 0.42, 0.13, 0, -0.21, 0);
      if (L.shorts) part(hp, L.pants, 0.16, 0.24, 0.17, 0, -0.1, 0);
      part(kn, L.thongs ? L.skin : L.shoes, 0.12, 0.07, 0.26, 0, -0.44, 0.05);
      if (L.thongs) part(kn, 0x2a6fd6, 0.13, 0.02, 0.27, 0, -0.475, 0.05);
      this.legs.push({ hp, kn });
    }
    CAST = true;
    this.phase = Math.random() * 6;
    this.punchT = 0; this.hurtT = 0; this.downT = 0;
    this.twitch = 0;
    this.pose = 'walk';
  }
  /** A resource made for this person alone (a fallback prop's geometry, a one-off material): dispose() frees it too.
   *  Shared ones (src/assets.js markShared) are never freed. -> the resource */
  own(res) { if (res && !isShared(res)) (this._owned || (this._owned = new Set())).add(res); return res; }
  /**
   * Let this body go for good (a far 2026 character, a closed market's stallholder, a released roamer): out of the
   * scene, its mixer stopped and uncached, and only what this person owns freed - their body / cloth material
   * (makePerson's partMaterial or the SERT body's, dressPerson's cloth material), every skeleton of theirs (its bone
   * texture: one GPU texture a drawn rig), anything registered with own(). The rig's geometries, the hair / accessory /
   * garment caches, the print atlas, the photo skins, the blob and the box-man parts are shared (src/assets.js
   * markShared) and stay. Afterwards update / move / gesture are no-ops; a new Human is made to bring them back.
   */
  dispose() {
    if (this.disposed) return;
    this.root.parent?.remove(this.root);
    // a ragdoll still has the bones (src/ragdoll.js): out of the scene now, freed the moment it lets go
    if (this.rag) { this._disposeWhenFree = true; return; }
    this.disposed = true;
    if (this.asleep) { this.asleep = false; Human.asleep--; }   // (asleep: its rig is gone already)
    else if (this.crowd) { this.crowd = null; Human.crowdN--; }   // (drawn by the crowd: no rig of its own)
    else Human.live--;
    this._freeRig(this._glb, this.root);
    this.rag = null;
  }
  /** the rigged person's scene graph and mixer (src/assets.js makePerson). Someone drawn by the GPU crowd has none: asking
   *  for it brings one back at once (Human.crowdWake, src/crowd/index.js), so anything that reaches for the bones - a
   *  ragdoll, a fight, a hat in the wind - gets a real rig. This file reads _glb where it only looks. */
  get glb() { if (this.crowd && Human.crowdWake && !this.disposed) Human.crowdWake(this); return this._glb; }
  set glb(v) { this._glb = v; }
  /** a person of the rigged asset (a rig, or drawn by the crowd for now) rather than the box-man fallback */
  get rigged() { return !!(this._glb || this.crowd); }
  /**
   * Put the body away but keep the person (memory: someone far off who will be wanted again - an eshay pack's lad, a
   * seated local): the rig (its scene graph, mixer and actions, its skeleton's bone texture, its own materials and
   * anything registered with own()) is freed and Human.live counts one less, but this Human - root, position, look and
   * whatever its owner keeps on it - stays, hidden. Meanwhile update / move / gesture / prop do nothing, and dress()
   * only notes the new look. wake() builds the rig again from this.look (a few ms: owners wake one at a time).
   * onSleep(h) / onWake(h): the owner's hooks (its own meshes on the rig: src/eshay_kit.js). -> true when it slept
   */
  sleep() {
    if (this.crowd && !this.rag && !this.disposed && !this.asleep) {          // (drawn by the crowd: nothing to free)
      this.crowd = null; Human.crowdN--;
      this.asleep = true; this.root.visible = false; this.onScreen = false; Human.asleep++;
      return true;
    }
    if (!this._glb || this.rag || this.disposed || this.asleep || this._glb.sertVariant || this.look?.sert) return false;
    try { this.onSleep?.(this); } catch (err) { console.warn('sleep hook', err); }
    const G = this._glb;
    this.body.remove(G.root);
    this._freeRig(G, G.root);
    this.asleep = true; this.root.visible = false; this.onScreen = false;
    Human.live--; Human.asleep++;
    return true;
  }
  /** the body back (see sleep) -> true when it woke. intoCrowd (with the GPU crowd on): back drawn by the crowd, no rig
   *  built - the crowd gives him one if he comes near (fromCrowd: the owner's onCrowd hook dresses it, not onWake) */
  wake(intoCrowd = false) {
    if (!this.asleep || this.disposed || !A.human) return false;
    if (intoCrowd && Human.crowdOn && !this.look?.sert) {
      this.asleep = false; Human.asleep--; Human.woken++;
      this.crowd = crowdState('Idle', Math.random()); Human.crowdN++;
      this._clearRigState();
      return true;
    }
    const P = makePerson(this.look, this.shadows);
    if (!P) return false;
    this.asleep = false; Human.live++; Human.asleep--; Human.woken++;
    this.glb = P;
    this.body.add(P.root);
    dressPerson(P, this.look, this.shadows);
    padBounds(P.root);
    shownOnlyMatrices(P.root.getObjectByName('BodyMerged')?.parent);
    this._shape(this.look, this.look.height ?? this.height);
    this._clearRigState();
    this.acc = Math.random() * POSE.offDt;
    try { this.onWake?.(this); } catch (err) { console.warn('wake hook', err); }
    if (this.fade < 1) this.setFade(this.fade);
    return true;
  }
  /** everything this person keeps about the rig it wore (bones looked up, blends under way): forgotten with the rig */
  _clearRigState() {
    this.cur = null; this.oneShot = null; this._lay = null; this._xf = null; this._dirty = 0; this._bases = null; this._baseT = 9;
    this._bones = undefined; this._bmp = null; this._bmpB = null; this._bmpSave = null; this._lookB = null; this._lookSave = null;
    this._armB = null; this._armSave = null; this._legBones = null; this._legSave = null; this._handBindQ = null; this._props = null;
    this._st = null; this._ls = undefined; this.phoneW = 0; this.carryW = 0; this.freezeT = 0; this._lk = undefined; this._gpx = undefined; this._gpz = undefined;
  }
  // ------------------------------------------------------------------ the GPU crowd (src/crowd)
  // Someone mid-distance or far off can be drawn by the GPU crowd instead of their rig: toCrowd(pool) hands the rig
  // (scene graph, mixer, skeleton, cloth material: everything makePerson / dressPerson made) to a pool of spare rigs and
  // keeps the person - root, place, look, and the clip they were on and how far through it (this.crowd). The owner goes
  // on calling update(): it keeps the gait (the same choice, hysteresis, pacing and cross-fades as updateGLB, on the
  // crowd's clock) instead of posing bones. fromCrowd(pool) puts a rig back on - a spare one re-dressed for this look,
  // else a new one - posed on the clip at the point the crowd had reached, so walking toward someone nothing jumps.
  // Anything that asks for h.glb meanwhile gets a rig at once (the glb getter). Human.live counts rigs resident (in use or
  // spare), so a person in the crowd is not one; Human.crowdN counts them.
  /** -> true when the rig went to the pool (false: this person can't be in the crowd now - see the conditions) */
  toCrowd(pool) {
    const G = this._glb;
    // (_owned: meshes made for this person alone, on the rig - unless the owner's onCrowd hook takes them off and puts
    //  them back: src/eshay_kit.js crowdKit)
    if (!G || !pool || this.crowd || this.rag || this.disposed || this.asleep || G.sertVariant || this.look?.sert || (this._owned && !this.onCrowd)
      || this._lay || this.oneShot || this.phoneOn || this.phoneW > 0 || this.carryOn || this.carryW > 0 || this.freezeT > 0 || this._bmp || this.windup > 0) return false;
    const pose = this._pose || 'walk';
    if (pose !== 'walk' && pose !== 'sit' && pose !== 'ride') return false;
    const cur = this.cur, a = cur && G.actions?.[cur];
    const clip = cur === 'Walk' || cur === 'Run' || cur === 'Sit' || cur === 'Ride' ? cur : 'Idle';
    let phase = a ? a.time / a.getClip().duration : Math.random();
    phase -= Math.floor(phase);
    this._fadeOff();   // (the rig goes to the pool for someone else: on its own materials; the crowd carries this.fade on)
    try { this.onCrowd?.(this, true); } catch (err) { console.warn('crowd hook', err); }
    fingersOff(this);
    this.body.remove(G.root);
    try { G.mixer.stopAllAction(); } catch { /* (a half-made rig) */ }
    if (this._props) for (const k in this._props) { const m = this._props[k]; if (m) m.parent?.remove(m); }
    G._shadows = this.shadows;
    const ls = this._ls;
    this._glb = null;
    this._clearRigState();
    this.crowd = crowdState(clip, phase, ls ?? this._speed ?? 0);
    Human.crowdN++; Human.toCrowdN++;
    pool.put(G);
    return true;
  }
  /** a rig back on (a spare from the pool, else a new one when build) -> true when it has one now */
  fromCrowd(pool, build = true) {
    if (!this.crowd || this.disposed || this.asleep || !A.human) return false;
    let G = pool ? pool.take(this.shadows) : null;
    if (!G) {
      if (!build) return false;
      G = makePerson(this.look, this.shadows);
      if (!G) return false;
      Human.live++; Human.built++;
    }
    const C = this.crowd;
    this.crowd = null; Human.crowdN--; Human.fromCrowdN++;
    this._glb = G;
    this.body.add(G.root);
    dressPerson(G, this.look, this.shadows);
    padBounds(G.root);
    shownOnlyMatrices(G.root.getObjectByName('BodyMerged')?.parent);
    this._shape(this.look, this.look.height ?? this.height);
    this._clearRigState();
    this._resume = { clip: C.clip, phase: C.phase };
    this._ls = C.ls;
    try { this.onCrowd?.(this, false); } catch (err) { console.warn('crowd hook', err); }
    // posed now, on the crowd's clip where it had got to (the owner's next update carries on from there)
    if (!this.rag) { this.acc = 0; this.updateGLB(0, this._speed ?? 0, this._pose ?? 'walk'); this.acc = 0; this._poseNow(); }
    if (this.fade < 1) this.setFade(this.fade);   // (mid-fade: the rig drawn faded on its first frame - not whole for one, the audit 2026-11-08)
    return true;
  }
  // the gait while in the crowd (update's stand-in): updateGLB's choice of Idle / Walk / Run / Sit and its pacing
  _crowdStep(dt, speed, pose) {
    const C = this.crowd;
    const rev = speed < 0 && pose === 'walk';
    if (speed < 0) speed = -speed;
    this._speed = speed; this._pose = pose;
    const ls = C.ls = !(C.ls >= 0) || !(dt > 0) ? speed : C.ls + (speed - C.ls) * (1 - Math.exp(-dt / (speed > C.ls ? 0.04 : 0.12)));
    let clip;
    if (pose === 'sit') clip = 'Sit';
    else if (pose === 'ride') clip = 'Ride';    // (on a Lime / an e-bike: src/streetlife/riders.js, src/delivery.js)
    else if (pose === 'walk' || pose === 'guard') {
      const R = this.gaitRun || GAIT.run, moving = C.clip === 'Walk' || C.clip === 'Run' ? ls > GAIT.move[1] : ls > GAIT.move[0];
      clip = !moving ? 'Idle' : (C.clip === 'Run' ? ls > R[1] : ls > R[0]) ? 'Run' : 'Walk';
    } else clip = 'Idle';                       // (down, riding, busking: src/crowd/index.js gives them their rig back)
    C.t += dt;
    if (clip !== C.clip && C.t < GAIT.dwell && LOCO.has(clip) && LOCO.has(C.clip) && this._gaitNear(ls)) clip = C.clip;
    if (clip !== C.clip) {
      C.clipB = C.clip; C.phaseB = C.phase; C.tsB = C.ts; C.wB = 1;
      C.phase = STRIDE.has(clip) && STRIDE.has(C.clip) ? C.phase : DESYNC.has(clip) ? Math.random() : 0;
      C.clip = clip; C.t = 0;
    }
    const bsc = (this.body.scale.y || 1) * (this._rs?.[2] || 1);
    let ts = 1;
    if (clip === 'Walk') ts = (rev ? -1 : 1) * Math.min(2.4, Math.max(0.3, ls / (1.08 * bsc)));
    else if (clip === 'Idle') ts = this.idleRate || 1;
    else if (clip === 'Run') ts = Math.min(1.9, Math.max(0.7, ls / (3.96 * bsc)));
    C.ts = ts;
    C.phase = wrap01(C.phase + dt * ts / crowdClipDur(clip));
    if (C.wB > 0) {
      C.phaseB = wrap01(C.phaseB + dt * C.tsB / crowdClipDur(C.clipB));
      C.wB = Math.max(0, C.wB - dt / 0.22);
    }
  }
  // ------------------------------------------------------------------ fading in and out (the others' bodies online)
  // The owner, 2026-11-08: a respawned or arriving player "literally come out of the blue suddenly boom". setFade(a) draws
  // a share a (0..1) of this person, as a dissolve: in the GPU crowd the instance carries it and the crowd's shader drops
  // the rest of its pixels (src/crowd/index.js draw, src/crowd/render.js); on a rig each mesh draws through a hashed-alpha
  // copy of its material (made once a fade, the original never touched - shared hair and accessory materials stay
  // everyone else's), and casts no shadow while it is mostly gone. setFade(1) puts the originals back; so does the rig
  // leaving this person (toCrowd, sleep, dispose: _fadeOff first). Changing the value allocates nothing.
  setFade(a) {
    a = a >= 0.999 ? 1 : a > 0 ? a : 0;
    this.fade = a;
    if (a === 1) { if (this._fadeL) this._fadeOff(); return; }
    const G = this._glb; if (!G || this.disposed) return;   // (in the crowd: its draw reads this.fade)
    // (the walk over the rig - bones and all - when the rig is new to the fade, then every 20th call for a prop or a
    //  helmet put on meanwhile; between, only the copies' opacity)
    if (!this._fadeL || this._fadeG !== G || ++this._fadeN >= 8) {
      _fadeL = this._fadeL || (this._fadeL = []); this._fadeG = G; this._fadeN = 0;
      G.root.traverse(fadeMesh); _fadeL = null;
    }
    const L = this._fadeL, sh = a > 0.3;   // (0.3: under the grace's shimmer (0.45-0.8) - its shadow stays, no blinking)
    for (let i = L.length - 1; i >= 0; i--) {
      const o = L[i], u = fx(o), c = u.fadeC;
      if (!c) continue;
      if (!underRoot(o, G.root)) { unfadeOne(o); L[i] = L[L.length - 1]; L.length--; continue; }   // (off the rig - a held weapon back in its pool for another player: on its own material again)
      if (o.material !== c) { _fadeL = L; fadeMesh(o); _fadeL = null; }   // (dressed anew: a copy of what it wears now)
      u.fadeC.opacity = u.fadeC.fadeBase * a;
      o.castShadow = sh && u.fadeSh;   // (no shadow of a body mostly not there)
    }
  }
  /** the fade's material copies given back, every mesh on its own material and shadow again */
  _fadeOff() {
    const L = this._fadeL; this._fadeL = null; if (!L) return;
    for (let i = 0; i < L.length; i++) unfadeOne(L[i]);
  }
  /** what dispose() and sleep() free of a rig: its mixer, skeletons (bone textures), own materials and own() resources */
  _freeRig(G, scope) {
    this._fadeOff();
    fingersOff(this);
    const mats = new Set(this._owned ? [...this._owned].filter(r => r.isMaterial) : []);
    const other = this._owned ? [...this._owned].filter(r => !r.isMaterial) : [];
    if (G) {
      try { G.mixer.stopAllAction(); G.mixer.uncacheRoot(G.root); } catch { /* (a half-made rig) */ }
      for (const m of G.owned?.materials || []) mats.add(m);
      if (G.cloth?.mat) mats.add(G.cloth.mat);
    }
    const skels = new Set();
    scope.traverse(o => { if (o.isSkinnedMesh && o.skeleton) skels.add(o.skeleton); });
    for (const sk of skels) sk.dispose();                       // (its bone texture; the bones are this person's own)
    for (const m of mats) if (!isShared(m)) m.dispose();
    for (const r of other) if (!isShared(r)) r.dispose?.();
    if (G) { G.actions = null; G.mixer = null; G.cloth = null; G.owned = null; }
    this.glb = null; this._owned = null; this._props = null; this._bones = null; this._bmpB = null; this._lookB = null; this._armB = null;
    this._legBones = null; this._legSave = null; this._lay = null; this._xf = null; this._bases = null; this.oneShot = null;
  }
  setPos(x, y, z, heading) {
    if (this.rag) return;            // a vehicle ragdoll (src/ragdoll.js) is driving the whole body
    this.root.position.set(x, y, z);
    if (heading !== undefined) this.root.rotation.y = heading;
  }
  // body scale: height, women's frame, build (slim / heavy; thin = the strung-out crackhead look)
  _shape(look, h) {
    this.body.scale.setScalar(h * (look.thin ? 0.97 : 1) * (look.female && A.human?.hasF ? 0.95 : 1));
    // the build: the rig's root scale (kept as _rs too: the GPU crowd scales by it)
    const r = this._rs || (this._rs = [1, 1, 1]);
    if (look.thin) { r[0] = 0.9; r[1] = 1; r[2] = 0.9; }
    else if (look.build === 'slim') { r[0] = 0.94; r[1] = 1; r[2] = 0.95; }
    else if (look.build === 'heavy') { r[0] = look.female ? 1.1 : 1.13; r[1] = 1; r[2] = look.female ? 1.13 : 1.16; }
    else { r[0] = 1; r[1] = 1; r[2] = 1; }
    if (this._glb) this._glb.root.scale.set(r[0], r[1], r[2]);
  }
  /** Re-dress in place with a new look (crowd recycling, the player's wardrobe): same rig, mixer and skeleton, so
   *  ragdolls, the Lime rider IK and attachments keep working. GLB people only; SERT officers keep their kit. */
  dress(look) {
    if (this.asleep && look && !look.sert && !this.disposed) { this.look = look; return true; }   // (worn when it wakes)
    if (this.crowd && look && !look.sert && !this.disposed) { this.look = look; this._shape(look, look.height ?? this.height); return true; }   // (the crowd draws it next frame)
    if (!this._glb || this._glb.sertVariant || !look || look.sert || this.look?.sert) return false;
    const fd = this._fadeL ? this.fade : 1; if (fd < 1) this._fadeOff();   // (dressed on its own materials: clothes.js accMat copies what a mesh wears into a SHARED cache - a fade copy there was a see-through cap for everyone. The audit, 2026-11-08)
    if (!dressPerson(this._glb, look, this.shadows)) { if (fd < 1) this.setFade(fd); return false; }
    if (fd < 1) this.setFade(fd);
    this.look = look;
    this._shape(look, look.height ?? this.height);
    return true;
  }
  /** Curl a hand's fingers: hand 'L' | 'R', amount 0 (open) .. 1, style 'relaxed' (the default every hand starts in)
   *  | 'fist' | 'bat' (round a handle) | 'hold' (a small thing) | 'trigger' | 'point' | 'thumb' | 'open'. Held until
   *  h.grip(hand, null), which hands back to the automatic grip (clip, prop, seat, ragdoll: src/fingers.js autoGrip). Eased (~0.15 s); only the near rigs have finger bones (src/fingers.js), the
   *  rest keep the grip and show it when they come near. */
  grip(hand, amount = 1, style = 'relaxed') { setGrip(this, hand, amount, style); }
  /** Sitting scale (seat placement): the body's world scale. */
  get sitScale() { return this.body.scale.y; }
  // speed in m/s (negative: stepping backwards, the walk played in reverse); pose: walk | ride | sit | down | idle | busk |
  // guard (fighting stance; step-drag footwork when moving, direction from h.guardDir (rad, 0 = forward, +PI/2 = to their
  // left) or else from how the root moved)
  update(dt, speed, pose = 'walk') {
    if (this.rag || this.disposed || this.asleep) return;   // src/ragdoll.js poses root, bones and limbs itself (disposed: gone; asleep: no rig)
    if (this.crowd) return this._crowdStep(dt, speed, pose);   // (drawn by the GPU crowd: its clock, no bones)
    this._rev = speed < 0 && pose === 'walk';
    if (speed < 0) speed = -speed;
    this._speed = speed; this._pose = pose;
    if (this._glb) return this.updateGLB(dt, speed, pose);
    if (pose === 'guard') pose = 'walk';                          // (the box-man has no stance)
    const A = this.arms, Lg = this.legs;
    this.body.rotation.set(0, 0, 0);
    this.body.position.set(0, 0, 0);
    this.torso.rotation.set(0, 0, 0);
    this.head.rotation.set(0, 0, 0);
    if (pose === 'down') {
      this.body.rotation.x = -Math.PI / 2; this.body.position.set(0, 0.15, -0.9);
      A[0].sh.rotation.set(-2.6, 0, 0.3); A[1].sh.rotation.set(-0.3, 0, -0.5);
      A[0].el.rotation.x = -0.4; A[1].el.rotation.x = -0.6;
      Lg[0].hp.rotation.x = 0.1; Lg[1].hp.rotation.x = -0.5; Lg[1].kn.rotation.x = 0.9; Lg[0].kn.rotation.x = 0.1;
      return;
    }
    if (pose === 'sit') {
      Lg.forEach(l => { l.hp.rotation.x = -1.5; l.kn.rotation.x = 1.45; });
      this.body.position.y = -0.45;
      A.forEach(a => { a.sh.rotation.set(-0.3, 0, 0); a.el.rotation.x = -0.6; });
      this.head.rotation.x = Math.sin(this.phase += dt * 0.5) * 0.08;
      return;
    }
    if (pose === 'ride') {
      Lg[0].hp.rotation.x = -0.15; Lg[1].hp.rotation.x = 0.25; Lg[0].kn.rotation.x = 0.25; Lg[1].kn.rotation.x = 0.1;
      A.forEach((a, i) => { a.sh.rotation.set(-1.0, 0, i ? -0.25 : 0.25); a.el.rotation.x = -0.35; });
      this.torso.rotation.x = 0.12;
      this.body.position.z = -0.05;
      return;
    }
    const run = Math.min(1, Math.max(0, (speed - 3.6) / 3));
    const amt = Math.min(1, speed / 1.6);
    this.phase += dt * (Math.min(speed, 3.4) * 2.5 + Math.max(0, speed - 3.4) * 1.2 + 0.0001);
    const p = this.phase;
    const sw = (0.55 + run * 0.35) * amt;
    Lg[0].hp.rotation.x = Math.sin(p) * sw;
    Lg[1].hp.rotation.x = -Math.sin(p) * sw;
    Lg[0].kn.rotation.x = Math.max(0, -Math.cos(p)) * (0.7 + run * 0.8) * amt;
    Lg[1].kn.rotation.x = Math.max(0, Math.cos(p)) * (0.7 + run * 0.8) * amt;
    A[0].sh.rotation.x = -Math.sin(p) * (0.45 + run * 0.5) * amt;
    A[1].sh.rotation.x = Math.sin(p) * (0.45 + run * 0.5) * amt;
    A[0].el.rotation.x = -0.25 - run * 1.1; A[1].el.rotation.x = -0.25 - run * 1.1;
    A[0].sh.rotation.z = 0.06; A[1].sh.rotation.z = -0.06;
    this.body.position.y = Math.abs(Math.sin(p)) * 0.05 * amt;
    this.torso.rotation.x = run * 0.25;
    if (speed < 0.1) { // idle breathing
      this.torso.rotation.x = Math.sin(performance.now() * 0.002 + this.phase) * 0.02;
    }
    if (this.twitch > 0) { // erratic, agitated body language
      this.head.rotation.set(rnd(-0.3, 0.3) * this.twitch, rnd(-0.5, 0.5) * this.twitch, rnd(-0.2, 0.2) * this.twitch);
      this.torso.rotation.x += 0.3;
      this.torso.rotation.z = Math.sin(performance.now() * 0.013) * 0.12;
      if (speed < 0.5) { A[1].sh.rotation.set(-0.8 + Math.sin(performance.now() * 0.03) * 0.2, 0, -0.9); A[1].el.rotation.x = -1.8; }
    }
    if (this.punchT > 0) {
      const k = Math.sin(Math.min(1, this.punchT / 0.3) * Math.PI);
      const arm = A[this.punchArm ?? 1];
      arm.sh.rotation.set(-1.6 * k - 0.2, 0, 0);
      arm.el.rotation.x = -1.2 * (1 - k);
      this.torso.rotation.y = (this.punchArm ? -0.35 : 0.35) * k;
      this.punchT = Math.max(0, this.punchT - dt);
    }
    if (this.windup > 0) { // telegraphed swing
      A[1].sh.rotation.set(-0.5, 0, -1.2); A[1].el.rotation.x = -1.8; this.torso.rotation.y = 0.5;
    }
    if (this.hurtT > 0) { this.torso.rotation.x -= this.hurtT * 1.5; this.hurtT = Math.max(0, this.hurtT - dt); }
  }
  punch(arm) {
    if (this.disposed) return;
    this.punchT = 0.3; this.punchArm = arm ?? (this.punchArm ? 0 : 1);
    if (this.glb) this.play1('Punch');
    else { this.netMoveN = ((this.netMoveN || 0) + 1) & 15; this.netMove = 'Punch'; }   // (online: the others see the swing - src/sim/net.js NPC_MOVES; a rig's goes through play1)
  }
  // (NET_ONESHOT: the one-shots the others are told of - the relay sends the latest (src/sim/net.js NPC_MOVES): an eshay's
  //  stab and his windup went through here and never reached the wire, so the other players saw no arm move -
  //  AUDIT_2026-11-02 section 6.7)
  play1(name) {
    if (NET_ONESHOT.has(name)) { this.netMoveN = ((this.netMoveN || 0) + 1) & 15; this.netMove = name; }
    const a = this.glb.actions[name]; if (!a) return;
    if (this.oneShot && this.oneShot !== a) this.oneShot.fadeOut(0.08);
    a.reset(); a.setEffectiveWeight(1); a.fadeIn(0.06); a.play();
    this.oneShot = a; this.oneShotT = a.getClip().duration;
  }
  /** Body language: one of the AI brain's words (GESTURES: wave point shrug hands_up shake_head step_back nod laugh
   *  facepalm arms_crossed thumbs_up beckon fist_shake dismiss square_up clap). Plays over whatever the legs are doing;
   *  opts.hold = seconds to hold a holdable pose (arms_crossed, square_up). Returns true when it plays. */
  gesture(word, opts = {}) {
    const clip = GESTURES[word];
    if (!clip || !this.glb || this.rag || this._pose === 'down' || !sampler(clip)) return false;
    let mask = GESTURE_MASK[clip] || 'upper';
    if (mask === 'full' && (this._speed > 0.3 || (this._pose && this._pose !== 'walk' && this._pose !== 'guard'))) mask = 'upper';
    return this._play(clip, { mask, fin: 0.2, fout: 0.3, hold: opts.hold, speed: opts.speed, xf: 0.2 });
  }
  /** A fighting / reaction clip (Jab Cross Hook Uppercut Punch Kick Shove Stab Windup Block Slip HitHead HitBody
   *  Stagger GetUp Taunt, or any gesture clip) layered over the base loop. opts: speed (time scale), mask ('full',
   *  'upper', 'head'; default whole body standing still, upper body on the move), hold (true: hold a holdable clip
   *  (Block, Windup, SquareUp, ArmsCrossed) until release(); a number: seconds), from (start time, clip seconds),
   *  xf (cross-fade when it interrupts another clip). Returns { name, dur, impact } in seconds at that speed (impact:
   *  when the blow lands, null for non-strikes) - the timing comes from the clip table, so it is there for the
   *  box-man fallback too (which just throws its punch). */
  move(name, opts = {}) {
    this.netMoveN = ((this.netMoveN || 0) + 1) & 15; this.netMove = name;   // (each one-shot counted: online, the relay sends the latest - src/sim/net.js NPC_MOVES)
    const info = moveInfo(name), sp = opts.speed > 0 ? opts.speed : 1, from = opts.from || 0;
    const out = { name, dur: Math.max(0, ((info?.dur ?? 0.5) - from) / sp),
      impact: info?.impact != null ? Math.max(0, (info.impact - from) / sp) : null, played: false };
    if (!this.glb) { if (out.impact != null && !this.disposed) this.punch(); return out; }
    if (!this.rag) out.played = this._play(name, { ...opts, speed: sp });
    return out;
  }
  /** Let go of a held clip (it plays out and fades back to the base). */
  release() { if (this._lay) this._lay.released = true; }
  /** Fade the current layered clip out now. */
  stopMove(fade = 0.15) { const L = this._lay; if (L && L.stopAt < 0) { L.stopAt = L.age; L.stopFade = Math.max(0.01, fade); } }
  /** The layered clip playing now (name), or null; moveTime: how far into it (clip seconds). */
  get moveName() { return this._lay ? this._lay.name : null; }
  get moveTime() { return this._lay ? this._lay.t : 0; }
  /** After something else posed the bones (a ragdoll): restart the base so the mixer rewrites every bone. */
  resync() {
    if (!this._glb) return;
    this._glb.mixer.stopAllAction();
    this.cur = null; this.oneShot = null; this._lay = null; this._xf = null; this._dirty = 0;
  }
  _play(name, o) {
    const s = sampler(name);
    if (!s || !this._bonesOk()) return false;
    const info = moveInfo(name) || {};
    const m = o.mask && o.mask !== 'auto' ? o.mask : (this._speed > 0.4 ? 'upper' : 'full');
    const L = { s, name, t: Math.min(Math.max(0, o.from || 0), s.dur), speed: o.speed > 0 ? o.speed : 1, mask: MASKS[m] || MASKS.full,
      maskName: m, rootMo: !!info.root, fin: o.fin ?? 0.07, fout: o.fout ?? 0.14, age: 0, w: 0, hold: 0, holdAt: null, loop: null,
      holding: false, released: false, stopAt: -1, stopFade: 0.15, swat: o.swat > 0 ? Math.min(1, o.swat) : 0 };
    if ((info.hold != null || o.holdAt != null) && (o.hold === true || o.hold > 0)) {   // (holdAt: a looping clip held at a pose of its own - the RPG's Aim, src/rpg/client.js)
      L.hold = o.hold === true ? Infinity : o.hold; L.holdAt = o.holdAt ?? info.hold;
      if (info.loop && info.loop[0] > 0) L.loop = info.loop;
    }
    const cur = this._lay;
    if (cur && cur.w > 0.02) { this._snap(o.xf ?? 0.1); L.fin = 0; }    // interrupting: blend from the pose on screen
    this._lay = L;
    return true;
  }
  _bonesOk() {
    if (this._bones === undefined) {
      const r = this._glb.root, B = BONES.map(n => r.getObjectByName(n));
      this._bones = B.every(Boolean) ? B : null;
    }
    return !!this._bones;
  }
  _snap(dur) {
    const B = this._bones, X = this._xfBuf || (this._xfBuf = { q: new Float32Array(NB * 4), p: new Float32Array(3), t: 0, dur: 0 });
    for (let i = 0; i < NB; i++) B[i].quaternion.toArray(X.q, i * 4);
    B[0].position.toArray(X.p);
    X.t = 0; X.dur = Math.max(0.01, dur); this._xf = X;
  }
  // layer clock: runs every frame (also when the mixer is skipped for distance), so timing stays right
  _layClock(dt) {
    const L = this._lay;
    this._dtL = dt;
    if (this._xf) { this._xf.t += dt; if (this._xf.t >= this._xf.dur) this._xf = null; }
    if (!L) return;
    L.age += dt;
    if (L.holding) {
      if (L.released || (L.hold -= dt) <= 0) { L.holding = false; L.released = true; }
      else if (L.loop) { L.t += dt * L.speed; const a = L.loop[0], b = L.loop[1]; if (L.t >= b) L.t = a + (L.t - a) % (b - a); }
    } else {
      L.t += dt * L.speed;
      if (L.holdAt != null && !L.released && L.t >= L.holdAt) { L.t = L.holdAt; L.holding = true; }
    }
    let w = L.fin > 0 ? Math.min(1, L.age / L.fin) : 1;
    if (!L.holding && (L.holdAt == null || L.released)) w = Math.min(w, (L.s.dur - L.t) / L.speed / L.fout);   // (not into a hold)
    if (L.stopAt >= 0) w = Math.min(w, 1 - (L.age - L.stopAt) / L.stopFade);
    L.w = smooth01(w);
    if ((!L.holding && L.t >= L.s.dur) || (L.stopAt >= 0 && L.age - L.stopAt >= L.stopFade)) this._lay = null;
  }
  // after the mixer: the layer over its pose (masked, weighted), then the cross-fade from a snapshot
  _post() {
    const L = this._lay, X = this._xf;
    if (!L && !X && !(this._dirty > 0)) return;
    if (!this._bonesOk()) return;
    const B = this._bones, st = this._st || (this._st = { base: new Float32Array(NB * 4), out: new Float32Array(NB * 4), bp: new Float32Array(3), op: new Float32Array(3) });
    // a bone the mixer did not rewrite this frame (its track is constant) still holds what we wrote: back to its value
    for (let i = 0; i < NB; i++) {
      const q = B[i].quaternion, k = i * 4;
      if (this._dirty > 0 && q.x === st.out[k] && q.y === st.out[k + 1] && q.z === st.out[k + 2] && q.w === st.out[k + 3]) q.fromArray(st.base, k);
      q.toArray(st.base, k);
    }
    const hp = B[0].position;
    if (this._dirty > 0 && hp.x === st.op[0] && hp.y === st.op[1] && hp.z === st.op[2]) hp.fromArray(st.bp);
    hp.toArray(st.bp);
    // a whole-body clip on a body that is travelling (a lunge, a swing thrown on the run, a windup while closing in):
    // the legs keep the base's stride instead of standing planted and gliding (clips that carry their own root
    // motion - Stagger, GetUp - keep their own feet)
    const lkT = L && L.maskName === 'full' && !L.rootMo && this._pose !== 'down' ? 1 - smooth01(((this._ls || 0) - 0.45) / 0.6) : 1;
    const lk = this._lk = this._lk === undefined ? lkT : this._lk + (lkT - this._lk) * Math.min(1, (this._dtL || 0) / 0.1);
    if (L && L.w > 0) {
      const t = Math.min(L.t, L.s.dur), M = L.mask;
      for (const tr of L.s.q) if (M[tr.i] > 0) B[tr.i].quaternion.slerp(tr.m ? mirQ(_lq.fromArray(tr.f.evaluate(t))) : _lq.fromArray(tr.f.evaluate(t)), L.w * M[tr.i] * (tr.i >= LEG0 ? lk : tr.i === 0 ? 0.5 + 0.5 * lk : 1));
      if (L.s.p && M[0] > 0) hp.lerp(_lv.fromArray(L.s.p.evaluate(t)), L.w * M[0] * lk);
      if (L.swat > 0) swatArm(this.root, B, L);
    }
    if (X) {
      const k = smooth01(X.t / X.dur);
      for (let i = 0; i < NB; i++) { _lq2.fromArray(X.q, i * 4).slerp(B[i].quaternion, k); B[i].quaternion.copy(_lq2); }
      hp.set(X.p[0] + (hp.x - X.p[0]) * k, X.p[1] + (hp.y - X.p[1]) * k, X.p[2] + (hp.z - X.p[2]) * k);
    }
    for (let i = 0; i < NB; i++) B[i].quaternion.toArray(st.out, i * 4);
    hp.toArray(st.op);
    this._dirty = L || X ? 3 : this._dirty - 1;
  }
  // the smoothed speed is close to a gait threshold (where a wobble could flick it back): only then does a change wait
  _gaitNear(ls) {
    const R = this.gaitRun || GAIT.run;
    return Math.abs(ls - GAIT.move[0]) < 0.35 || Math.abs(ls - GAIT.move[1]) < 0.35 || Math.abs(ls - R[0]) < 0.6 || Math.abs(ls - R[1]) < 0.6;
  }
  // fighting stance: GuardIdle standing, the step-drag loop for the way they are moving (with a little hysteresis)
  _guardBase(speed) {
    const cur = this.cur, R = this.gaitRun || GAIT.run;
    if (cur === 'Run' ? speed > R[1] : speed > R[0]) return 'Run';
    if (cur === 'GuardIdle' ? speed < GAIT.move[1] : speed < GAIT.move[0]) return 'GuardIdle';
    let a = this.guardDir;
    if (!Number.isFinite(a)) {
      const p = this.root.position, h = this.root.rotation.y, vx = p.x - (this._gpx ?? p.x), vz = p.z - (this._gpz ?? p.z);
      this._gpx = p.x; this._gpz = p.z;
      if (vx * vx + vz * vz > 1e-8) this._gdir = Math.atan2(vx * Math.cos(h) - vz * Math.sin(h), vx * Math.sin(h) + vz * Math.cos(h));
      a = this._gdir ?? 0;
    }
    const f = Math.cos(a), l = Math.sin(a);
    let best = 'GuardStepF', bv = -9;
    let comp = 1;
    for (const [n, v] of [['GuardStepF', f], ['GuardStepB', -f], ['GuardStepL', l], ['GuardStepR', -l]]) {
      const s = v + (cur === n ? 0.25 : 0);
      if (s > bv) { bv = s; best = n; comp = v; }
    }
    this._gcomp = Math.max(0.3, comp);          // (the step clip is paced by the speed along its own axis)
    return best;
  }
  updateGLB(dt, speed, pose) {
    const AC = this._glb.actions;
    if (this.freezeT > 0) { this.freezeT -= dt; return; }         // hit-stop: the pose holds for a beat
    this._layClock(dt);
    // the speed that picks and paces the gait, smoothed (quick to pick up, ~0.12 s to ease off): a pace that wobbles, or
    // a body shoved a little every frame, doesn't make the legs flicker between clips
    const ls = this._ls = this._ls === undefined || !(dt > 0) ? speed : this._ls + (speed - this._ls) * (1 - Math.exp(-dt / (speed > this._ls ? 0.04 : 0.12)));
    this.body.rotation.set(0, 0, 0);
    let base;
    if (pose === 'down') base = 'Down';
    else if (pose === 'sit') base = 'Sit';
    else if (pose === 'ride') base = 'Ride';
    else if (pose === 'busk') base = 'Strum';
    else if (pose === 'guard') base = this._guardBase(ls);
    else {                                                        // (with hysteresis: see GAIT)
      const cur = this.cur, R = this.gaitRun || GAIT.run, moving = cur === 'Walk' || cur === 'Run' ? ls > GAIT.move[1] : ls > GAIT.move[0];
      base = !moving ? (this.twitch ? (this.twitchClip || 'Twitch') : 'Idle') : (cur === 'Run' ? ls > R[1] : ls > R[0]) ? 'Run' : 'Walk';
    }
    if (!AC[base]) base = 'Idle';
    // a gait change that comes straight after another waits a moment (no flicker); between walking and running clips
    // the new one starts at the same point of the stride, so the feet carry on instead of popping
    this._baseT = (this._baseT ?? 9) + dt;
    if (base !== this.cur && this._baseT < GAIT.dwell && LOCO.has(base) && LOCO.has(this.cur) && this._gaitNear(ls)) base = this.cur;
    if (base !== this.cur) {
      const next = AC[base], prev = this.cur && AC[this.cur];
      next.reset().setEffectiveWeight(1).play();
      if (prev && STRIDE.has(base) && STRIDE.has(this.cur)) next.time = (Math.abs(prev.time / prev.getClip().duration) % 1) * next.getClip().duration;
      else if (DESYNC.has(base)) next.time = Math.random() * next.getClip().duration;
      if (this._resume) {                                        // (back from the GPU crowd: where its clip had got to)
        if (this._resume.clip === base) next.time = this._resume.phase * next.getClip().duration;
        this._resume = null;
      }
      if (prev) next.crossFadeFrom(prev, pose === 'down' ? 0.12 : 0.22, false);
      const B = this._bases || (this._bases = new Set());
      B.add(next); if (prev) B.add(prev);
      this.cur = base; this._baseT = 0;
    }
    // paced by how fast each clip's planted foot really travels (measured: Walk 1.04, Run 3.96, GuardStep 0.77 m/s at
    // timeScale 1, for a body of scale 1) so the feet hold the ground (Walk a touch slower: a brisk walker's cadence)
    const bsc = (this.body.scale.y || 1) * (this._glb.root.scale.z || 1);   // (a slim / heavy build's stride is shorter / longer)
    // (a step or two backwards - shuffling back from the kerb - is the walk in reverse)
    if (base === 'Walk') AC.Walk.timeScale = (this._rev ? -1 : 1) * Math.min(2.4, Math.max(0.3, ls / (1.08 * bsc)));
    if (base === 'Idle') AC.Idle.timeScale = this.idleRate || 1;
    if (base === 'Run') AC.Run.timeScale = Math.min(1.9, Math.max(0.7, ls / (3.96 * bsc)));   // (1.9: your 7.4 m/s sprint, feet planted)
    if (base.startsWith('GuardStep')) AC[base].timeScale = Math.min(2.6, Math.max(0.5, ls * (this._gcomp ?? 1) / (0.77 * bsc)));
    // one-shots: windup (held), hurt, punch (a layered reaction already shows the hit: no generic flinch on top)
    if (this.windup > 0 && this.oneShot !== AC.Windup && pose === 'walk') this.play1('Windup');
    if (this.hurtT > 0.3 && this.hurtSeen <= 0 && pose !== 'down' && !this._lay) { this.play1('Hurt'); this.hurtSeen = 0.4; }
    this.hurtSeen -= dt; this.hurtT = Math.max(0, this.hurtT - dt); this.punchT = Math.max(0, this.punchT - dt);
    if (this.oneShot) {
      this.oneShotT -= dt;
      const hold = this.oneShot === AC.Windup && this.windup > 0;
      if (this.oneShotT <= 0.1 && !hold) { this.oneShot.fadeOut(0.12); this.oneShot = null; }
    }
    // under a one-shot the base loops lean out to 8%, and back in after it, over 0.1 s: through .weight, so their own
    // cross-fades carry on (setEffectiveWeight would cancel them) and the total never dips toward the rest pose
    const bsT = this.oneShot ? 0.08 : 1;
    this._bs = this._bs === undefined ? bsT : this._bs + Math.max(-dt * 10, Math.min(dt * 10, bsT - this._bs));
    const BS = this._bases || (this._bases = new Set());
    BS.add(AC[base]);
    for (const a of BS) { a.weight = this._bs; if (a !== AC[base] && !a.isRunning()) BS.delete(a); }
    const cl = this._glb.cloth;
    if (cl && cl.skirt) {                                         // seated / riding: the painted thighs are the skirt on the lap
      const show = pose !== 'sit' && pose !== 'ride';
      if (cl.skirt.visible !== show) { cl.skirt.visible = show; const u = cl.mat.userData.cloth.uBot.value; u.w = show ? (u.w | 16) : (u.w & ~16); }
    }
    // the pose, on its budget (POSE above)
    this.acc += dt;
    const d = Math.abs(this.root.position.x - LOD.x) + Math.abs(this.root.position.z - LOD.z);
    if (this.acc < poseInterval(d, this.onScreen)) return;
    this._poseNow();
  }
  /** move the bones for the time gathered since the last pose (the mixer, then the sitting legs, look and phone arm) */
  _poseNow() {
    if (this._bmpSave?.on) this._bumpRestore();          // (a bump's torso lean, before the mixer poses this frame)
    if (this._armSave) this._armRestore();               // (the phone arm, before the mixer poses this frame)
    if (this._lookSave?.on) this._lookRestore();         // (and the glance)
    if (this._legSave?.on) this._legRestore();           // (and the seated legs' fix)
    const adv = this.acc;
    this._glb.mixer.update(adv); this.acc = 0;
    { const e = this.root.matrixWorld.elements; fingerStep(this, adv, Math.abs(e[12] - LOD.x) + Math.abs(e[14] - LOD.z)); }   // (near rigs only: src/fingers.js; world: the player's root rides a parent)
    if (this._pose === 'sit' && this.legFix) this._fixLegs(this.legFix);
    this._post();
    if (this.afterPose) this.afterPose(this);        // (a pose on top of the clip: a rider seated on a bike, src/bikeseat.js)
    if (this.weaponPose) this.weaponPose(this, adv);  // (the player's weapon carry / swing / throw, src/weapon_pose.js)
    this._phoneStep(adv);
    this._carryStep(adv);
    this._lookStep(adv);
    if (this._bmp) this._bumpStep(adv);
  }
  /** Bumped by another body (src/bodies.js): (nx, nz) the way this one is pushed (world, unit), k its strength (0..1:
   *  a brush 0.3, a walk-in 0.5, a jog-in 0.85), (cx, cz) where it touched (world; null: square on), (tx, tz) the drag
   *  along the contact (world, a share of the push: someone passing takes the shoulder with them). The torso leans the
   *  way it's pushed and twists the touched shoulder away, then springs back - a damped spring on the spine and chest
   *  over whatever the clip is doing (walking, standing, a gesture), no clip of its own: ~0.6 s to settle. */
  bump(nx, nz, k = 0.4, cx = null, cz = null, tx = 0, tz = 0) {
    if (!this.glb || this.rag || !(k > 0)) return;
    const B = this._bmp || (this._bmp = { p: 0, pv: 0, r: 0, rv: 0, y: 0, yv: 0 });
    const h = this.root.rotation.y, s = Math.sin(h), c = Math.cos(h);
    const fwd = nx * s + nz * c, left = nx * c - nz * s;            // pushed forwards (+) / to its left (+)
    B.pv += fwd * k * BUMP.kick; B.rv -= left * k * BUMP.kick;       // (+ pitch: chest forwards; + roll: tips to its right)
    if (cx != null) {
      const rx = cx - this.root.position.x, rz = cz - this.root.position.z, px = nx + tx, pz = nz + tz;
      B.yv += Math.max(-1, Math.min(1, (rz * px - rx * pz) / 0.25)) * k * BUMP.twist;   // (the touched shoulder goes with the push)
    }
  }
  // the bump spring (BUMP): integrated over the time since the last pose, written over the clip after the mixer and undone
  // before the next mixer update (as the glance), so nothing compounds
  _bumpStep(dt) {
    const B = this._bmp;
    for (let t = Math.min(dt, 0.25); t > 1e-6; t -= BUMP.sub) {
      const d = Math.min(t, BUMP.sub);
      for (const [x, v] of BUMP_AX) { B[v] += (-BUMP.k * B[x] - BUMP.c * B[v]) * d; B[x] += B[v] * d; }
      B.p = Math.max(-BUMP.max, Math.min(BUMP.max, B.p)); B.r = Math.max(-BUMP.max, Math.min(BUMP.max, B.r)); B.y = Math.max(-BUMP.maxYaw, Math.min(BUMP.maxYaw, B.y));
    }
    if (Math.abs(B.p) + Math.abs(B.r) + Math.abs(B.y) + Math.abs(B.pv) + Math.abs(B.rv) + Math.abs(B.yv) < 2e-3) { this._bmp = null; return; }
    if (this._pose === 'down' || this._pose === 'sit') return;
    const BN = this._bmpB || (this._bmpB = ['spine', 'chest'].map(n => this._glb.root.getObjectByName(n)));
    if (!BN[0] || !BN[1]) return;
    const S = this._bmpSave || (this._bmpSave = [new THREE.Quaternion(), new THREE.Quaternion()]);
    S[0].copy(BN[0].quaternion); S[1].copy(BN[1].quaternion); S.on = true;
    const h = this.root.rotation.y, s = Math.sin(h), c = Math.cos(h);
    _v2.set(c, 0, -s);                     // the body's left (+X): pitch about it
    _v3.set(s, 0, c);                      // its forward: roll about it
    _v1.set(0, 1, 0);
    for (let i = 0; i < 2; i++) {
      const b = BN[i], f = i ? 0.55 : 0.45;
      b.updateWorldMatrix(true, false);
      _q4.setFromAxisAngle(_v2, B.p * f); _q1.setFromAxisAngle(_v3, B.r * f); _q4.multiply(_q1); _q1.setFromAxisAngle(_v1, B.y * f); _q4.multiply(_q1);
      const world = b.getWorldQuaternion(_q1).premultiply(_q4);
      b.quaternion.copy(b.parent.getWorldQuaternion(_q2).invert().multiply(world));
    }
  }
  _bumpRestore() {
    const S = this._bmpSave, B = this._bmpB;
    if (B?.[0]) B[0].quaternion.copy(S[0]);
    if (B?.[1]) B[1].quaternion.copy(S[1]);
    S.on = false;
  }
  /** the bump spring's state now (tests): { pitch, roll, yaw } rad, or null when settled */
  get bumpPose() { const B = this._bmp; return B ? { pitch: B.p, roll: B.r, yaw: B.y } : null; }
  // the glance (h.lookYaw): neck and head turned about the body's up axis, eased in and out; written over the clip after
  // the mixer and undone before the next mixer update (as the phone arm), so nothing compounds
  _lookStep(dt) {
    const want = Math.max(-LOOK.max, Math.min(LOOK.max, this.lookYaw || 0)), a0 = this._lookA || 0;
    const rate = this.lookRate || LOOK.rate;   // (lookRate: a body that darts its eyes about - the train's crackhead, src/rail/peopledraw.js)
    const a = this._lookA = a0 + (want - a0) * Math.min(1, dt * rate);
    const pw = this._lookP = (this._lookP || 0) + ((this.lookPitch || 0) - (this._lookP || 0)) * Math.min(1, dt * rate);   // (a bowed head: reading a phone)
    if ((Math.abs(a) < 0.005 && Math.abs(pw) < 0.005) || this._lay || this._pose === 'down') return;
    const B = this._lookB || (this._lookB = ['neck', 'head'].map(n => this._glb.root.getObjectByName(n)));
    if (!B[0] || !B[1]) return;
    const S = this._lookSave || (this._lookSave = [new THREE.Quaternion(), new THREE.Quaternion()]);
    S[0].copy(B[0].quaternion); S[1].copy(B[1].quaternion); S.on = true;
    this.root.updateWorldMatrix(false, false);
    this.root.getWorldQuaternion(_q3); _v1.set(0, 1, 0).applyQuaternion(_q3);   // the body's up axis
    for (let i = 0; i < 2; i++) {
      const b = B[i];
      b.updateWorldMatrix(true, false);
      _q4.setFromAxisAngle(_v1, a * (i ? LOOK.head : LOOK.neck));
      const world = b.getWorldQuaternion(_q1).premultiply(_q4);
      if (pw) { _v2.set(1, 0, 0).applyQuaternion(_q3); _q4.setFromAxisAngle(_v2, pw * (i ? 0.6 : 0.4)); world.premultiply(_q4); }   // (the body's left-right axis)
      b.quaternion.copy(b.parent.getWorldQuaternion(_q2).invert().multiply(world));
    }
  }
  _lookRestore() {
    const S = this._lookSave, B = this._lookB;
    if (B?.[0]) B[0].quaternion.copy(S[0]);
    if (B?.[1]) B[1].quaternion.copy(S[1]);
    S.on = false;
  }
  /** a person who was posed rarely (off screen, far) is about to be seen, or to become a ragdoll: pose them now */
  catchUpPose() { if (this._glb && !this.rag && this.acc > 0 && !(this.freezeT > 0)) this._poseNow(); }
  /** on the phone (src/overheard.js): a phone in the right hand, raised to the ear while it's on, put away after */
  phone(on) { this.phoneOn = !!on && !!(on ? this.glb : this._glb); this.phoneMode = 'ear'; }   // (on: a rig back if the crowd had them)
  /** filming (src/calorieguy.js, the fans round Calories Guy): the phone held up upright at arm's length in front of
   *  the face, the same arm as phone() */
  film(on) { this.phoneOn = !!on && !!(on ? this.glb : this._glb); this.phoneMode = on ? 'film' : 'ear'; }
  /** looking at it (src/rail/peopledraw.js, the people on the trains and platforms): the phone low in front of the chest, the same arm as phone() (whoever owns the person bows the head: lookPitch) */
  phoneRead(on) { this.phoneOn = !!on && !!(on ? this.glb : this._glb); this.phoneMode = on ? 'read' : 'ear'; }
  /** a hand on the rail overhead (standing on a train): the same arm, no phone */
  holdOn(on) { this.phoneOn = !!on && !!(on ? this.glb : this._glb); this.phoneMode = on ? 'hold' : 'ear'; }
  _phoneStep(dt) {
    const want = this.phoneOn ? 1 : 0, w0 = this.phoneW || 0;
    if (!want && !w0) return;
    this.phoneW = want > w0 ? Math.min(1, w0 + dt * 3) : want < w0 ? Math.max(0, w0 - dt * 3) : w0;
    this.prop('phone', this.phoneW > 0.05 && this.phoneMode !== 'hold');
    if (this.phoneW > 0) this._phoneArm(this.phoneW);
  }
  /** something in the right hand, held like the rig's Bottle (HAND_PROPS: 'phone', 'sandwich'), shown or put away ->
   *  its mesh (null without the rigged body) */
  prop(name, on = true) {
    const P = this._props || (this._props = {});
    if (P[name] === undefined) {
      if (!on) return null;
      const body = this.glb?.cloth?.bodies?.find(b => b?.visible) || this.glb?.root.getObjectByName('BodyMerged');
      if (!body?.skeleton || !HAND_PROPS[name]) return (P[name] = null);
      const m = new THREE.SkinnedMesh(handPropGeo(name, body.skeleton), HAND_PROPS[name].mat);
      m.name = 'prop_' + name; m.frustumCulled = false; m.castShadow = false;
      m.position.copy(body.position); m.quaternion.copy(body.quaternion); m.scale.copy(body.scale);
      body.parent.add(m); m.bind(body.skeleton, body.bindMatrix);
      P[name] = m;
    }
    if (P[name]) P[name].visible = !!on;
    if (HAND_PROPS[name]?.carry) this.carryOn = P[name] && on ? name : this.carryOn === name ? null : this.carryOn;
    return P[name];
  }
  // Hand to ear: two-bone IK from the shoulder to the wrist (elbow down and out), then the hand turned so the phone's
  // long side runs from the ear to the mouth, screen to the cheek. Written over the clip's arm after the mixer and
  // undone before the next mixer update (_armRestore), so nothing compounds; w blends it in and out.
  _phoneArm(w) {
    const r = this._glb.root;
    const B = this._armB || (this._armB = ['upperarmR', 'forearmR', 'handR', 'head', 'upperarmL'].map(n => r.getObjectByName(n)));
    const [ua, fa, hand, head, ul] = B;
    if (!ua || !fa || !hand || !head || !ul) return;
    const S = this._armSave || (this._armSave = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]);
    S[0].copy(ua.quaternion); S[1].copy(fa.quaternion); S[2].copy(hand.quaternion); S.on = true;
    ua.updateWorldMatrix(true, true);
    const sh = ua.getWorldPosition(_v1), el = fa.getWorldPosition(_v2), wr = hand.getWorldPosition(_v3);
    const L1 = sh.distanceTo(el), L2 = el.distanceTo(wr);
    const right = _v4.copy(sh).sub(ul.getWorldPosition(_v5)).normalize();          // (from the left shoulder to the right)
    const up = _v6.set(0, 1, 0), fwd = _v7.crossVectors(up, right).normalize();   // (facing +Z with right at -X)
    // the phone flat to the side of the head: its long side from the ear down to the mouth, and the hand wrapped across
    // it (the grip runs along the phone's width, as with the Bottle), so the wrist sits below and behind the ear
    const film = this.phoneMode === 'film', sc = this._sc();
    let along, handDir, T;
    if (this.phoneMode === 'read') {
      // reading it: held in front of the chest, a little to the middle, its face tipped up to the eyes; the wrist below and towards the elbow
      const at = head.getWorldPosition(_v8).addScaledVector(up, -0.3 * sc).addScaledVector(fwd, 0.26 * sc).addScaledVector(right, 0.03 * sc);
      along = _v14.copy(up).multiplyScalar(0.62).addScaledVector(fwd, 0.78).normalize();
      handDir = _v9.copy(right).negate();
      T = _v10.copy(at).addScaledVector(handDir, -0.09 * sc);
    } else if (this.phoneMode === 'hold') {
      // a hand on the rail: up over the shoulder, out a little to the side
      const at = head.getWorldPosition(_v8).addScaledVector(up, 0.27 * sc).addScaledVector(right, 0.2 * sc).addScaledVector(fwd, 0.08 * sc);
      along = _v14.copy(fwd);
      handDir = _v9.copy(up);
      T = _v10.copy(at).addScaledVector(handDir, -0.1 * sc);
    } else if (film) {
      // filming: the phone upright (its long side up) a forearm's length in front of the face and a little to the
      // right, the fingers across its back towards the middle; the wrist 0.1 m to the right of it
      const at = head.getWorldPosition(_v8).addScaledVector(up, 0.03 * sc).addScaledVector(fwd, 0.36 * sc).addScaledVector(right, 0.04 * sc);
      along = _v14.copy(up);
      handDir = _v9.copy(right).negate();
      T = _v10.copy(at).addScaledVector(handDir, -0.1 * sc);
    } else {
      const ear = head.getWorldPosition(_v8).addScaledVector(up, 0.045 * sc).addScaledVector(right, 0.085 * sc).addScaledVector(fwd, -0.01 * sc);
      along = _v14.copy(up).multiplyScalar(-0.7).addScaledVector(fwd, 0.7).normalize();
      handDir = _v9.copy(up).multiplyScalar(0.7).addScaledVector(fwd, 0.7).normalize();        // (across the phone)
      T = _v10.copy(ear).addScaledVector(right, 0.012 * sc).addScaledVector(handDir, -0.1 * sc);
    }
    // two bones: where the elbow goes
    const d = Math.min(Math.max(sh.distanceTo(T), 1e-4), (L1 + L2) * 0.995), toT = _v11.copy(T).sub(sh).normalize();
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d), hgt = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const pole = this.phoneMode === 'read' ? _v12.copy(up).multiplyScalar(-1).addScaledVector(right, 0.5).addScaledVector(fwd, -0.3)   // (the elbow at the side)
      : this.phoneMode === 'hold' ? _v12.copy(right).multiplyScalar(1).addScaledVector(up, -0.2)                                  // (out to the side)
      : film ? _v12.copy(up).multiplyScalar(-1).addScaledVector(right, 0.8)                   // (elbow down and out)
      : _v12.copy(up).multiplyScalar(-1).addScaledVector(right, 0.35).addScaledVector(fwd, 0.7);   // (elbow down and forward)
    pole.addScaledVector(toT, -pole.dot(toT)).normalize();
    const elbow = _v13.copy(sh).addScaledVector(toT, a).addScaledVector(pole, hgt);
    aimBone(ua, el.clone().sub(sh), elbow.clone().sub(sh), w);
    ua.updateWorldMatrix(false, true);
    const el2 = fa.getWorldPosition(_v2), wr2 = hand.getWorldPosition(_v3);
    aimBone(fa, wr2.clone().sub(el2), T.clone().sub(el2), w);
    fa.updateWorldMatrix(false, true);
    // the hand: its bind-pose finger direction -> handDir, the bind +Z (the phone's long side) -> ear to mouth
    const bindQ = this._handBindQ || (this._handBindQ = handBindQuat(this._glb));
    if (!bindQ) return;
    const R = basisToQuat(HAND_BIND_DIR, HAND_BIND_Z, handDir, along);
    _q1.copy(R).multiply(bindQ);                                                     // the hand's world rotation
    _q2.copy(hand.parent.getWorldQuaternion(_q3)).invert().multiply(_q1);
    hand.quaternion.slerp(_q2, w);
  }
  /** carrying food (a HAND_PROPS .carry prop shown): the forearm bent up, the hand palm up in front of the chest */
  _carryStep(dt) {
    const want = this.carryOn && !this.phoneOn ? 1 : 0, w0 = this.carryW || 0;
    if (!want && !w0) return;
    this.carryW = want > w0 ? Math.min(1, w0 + dt * 4) : want < w0 ? Math.max(0, w0 - dt * 4) : w0;
    if (this.carryW > 0 && !(this.phoneW > 0)) this._carryArm(this.carryW);
  }
  _carryArm(w) {
    const r = this._glb.root;
    const B = this._armB || (this._armB = ['upperarmR', 'forearmR', 'handR', 'head', 'upperarmL'].map(n => r.getObjectByName(n)));
    const [ua, fa, hand, , ul] = B;
    if (!ua || !fa || !hand || !ul) return;
    const S = this._armSave || (this._armSave = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]);
    S[0].copy(ua.quaternion); S[1].copy(fa.quaternion); S[2].copy(hand.quaternion); S.on = true;
    ua.updateWorldMatrix(true, true);
    const sc = this._sc();
    const sh = ua.getWorldPosition(_v1), el = fa.getWorldPosition(_v2), wr = hand.getWorldPosition(_v3);
    const L1 = sh.distanceTo(el), L2 = el.distanceTo(wr);
    const right = _v4.copy(sh).sub(ul.getWorldPosition(_v5)).normalize();
    const up = _v6.set(0, 1, 0), fwd = _v7.crossVectors(up, right).normalize();
    // the wrist: chest height, a forearm in front of the body, a little in toward the middle; the hand points forward
    const T = _v10.copy(sh).addScaledVector(up, -0.26 * sc).addScaledVector(fwd, 0.24 * sc).addScaledVector(right, -0.06 * sc);
    const handDir = _v9.copy(fwd).addScaledVector(right, -0.25).normalize();
    const d = Math.min(Math.max(sh.distanceTo(T), 1e-4), (L1 + L2) * 0.995), toT = _v11.copy(T).sub(sh).normalize();
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d), hgt = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const pole = _v12.copy(up).multiplyScalar(-1).addScaledVector(right, 0.4).addScaledVector(fwd, -0.3);   // (elbow down, by the side)
    pole.addScaledVector(toT, -pole.dot(toT)).normalize();
    const elbow = _v13.copy(sh).addScaledVector(toT, a).addScaledVector(pole, hgt);
    aimBone(ua, _v8.copy(el).sub(sh), _v14.copy(elbow).sub(sh), w);
    ua.updateWorldMatrix(false, true);
    const el2 = fa.getWorldPosition(_v2), wr2 = hand.getWorldPosition(_v3);
    aimBone(fa, _v8.copy(wr2).sub(el2), _v14.copy(T).sub(el2), w);
    fa.updateWorldMatrix(false, true);
    // palm up: the bind fingers -> handDir, the bind +Z (thumb side) -> out to the right, so the palm faces the sky
    const bindQ = this._handBindQ || (this._handBindQ = handBindQuat(this._glb));
    if (!bindQ) return;
    const R = basisToQuatTo(_q4, HAND_BIND_DIR, HAND_BIND_Z, handDir, right);
    _q1.copy(R).multiply(bindQ);
    _q2.copy(hand.parent.getWorldQuaternion(_q3)).invert().multiply(_q1);
    hand.quaternion.slerp(_q2, w);
  }
  _armRestore() {
    const S = this._armSave, B = this._armB;
    if (!S?.on || !B) return;
    B[0].quaternion.copy(S[0]); B[1].quaternion.copy(S[1]); B[2].quaternion.copy(S[2]); S.on = false;
  }
  _sc() { return (this.body.scale.y || 1) * (this._glb.root.scale.y || 1); }
  // Seat height != the Sit clip's: pitch both thighs about the hip (knees down for a higher seat, up for a lower one) and
  // counter-rotate the feet, after the mixer has posed the clip. The mixer only writes a bone when its value changes
  // (the Sit clip's legs are constant), so keep the clip's rotation and re-derive from it instead of compounding.
  // Written over the clip after the mixer and undone before the next mixer update (_legRestore), like the phone arm and
  // the glance. (It used to tell a fresh mixer pose from its own last write by comparing quaternions; with the gesture
  // layers playing over a seated body that went wrong, and each gesture tipped the thighs a little further - Calories
  // Guy, src/calorieguy.js, had his feet at his chin after ~40 s of talking.)
  _fixLegs(a) {
    const B = this._legBones || (this._legBones = ['thighL', 'thighR', 'footL', 'footR'].map(n => this._glb.root.getObjectByName(n)));
    const S = this._legSave || (this._legSave = { on: false, q: B.map(() => new THREE.Quaternion()) });
    for (let i = 0; i < 4; i++) {
      const b = B[i]; if (!b) continue;
      S.q[i].copy(b.quaternion);
      b.quaternion.premultiply(_qFix.setFromAxisAngle(_AX, i < 2 ? a : -a));
    }
    S.on = true;
  }
  _legRestore() {
    const S = this._legSave, B = this._legBones;
    if (B) for (let i = 0; i < 4; i++) if (B[i]) B[i].quaternion.copy(S.q[i]);
    S.on = false;
  }
}
Human.live = 0;    // rigs resident (src/population.js): worn, or spare in the crowd's pool (src/crowd/pool.js)
Human.made = 0;    // every body ever made (tests)
Human.asleep = 0;  // people whose rig is put away (Human.sleep): not counted in live
Human.woken = 0;   // rigs built again by wake() (tests, the soak)
Human.crowdOn = false;   // the GPU crowd is on (src/crowd/index.js): new Human(.., { crowd: true }) starts without a rig
Human.crowdN = 0;        // people drawn by the crowd now (no rig of their own)
Human.toCrowdN = 0; Human.fromCrowdN = 0; Human.built = 0;   // (counters: rigs handed to / taken from the crowd, rigs built for it)
Human.crowdWake = null;  // (h) -> a rig back on h at once (the glb getter; src/crowd/index.js sets it)
/** a crowd person's state: the clip, how far through it (0..1), the clip it's fading from (clipB, phaseB, weight wB) */
function crowdState(clip, phase, ls = 0) { return { clip, phase, clipB: null, phaseB: 0, tsB: 1, wB: 0, ts: 1, ls, t: 9 }; }
const wrap01 = x => x - Math.floor(x);
const CROWD_DUR = { Walk: 1, Run: 2 / 3, Idle: 2, Sit: 2 };
/** a crowd clip's length (s): the loaded rig's own */
export function crowdClipDur(clip) { return A.human?.clips?.[clip]?.duration || CROWD_DUR[clip] || 1; }
/** let a spare rig go (src/crowd/pool.js): what Human.dispose frees of a rig, without a person */
export function freeRig(G) {
  if (!G) return;
  try { G.mixer?.stopAllAction(); G.mixer?.uncacheRoot(G.root); } catch { /* (a half-made rig) */ }
  const mats = new Set(G.owned?.materials || []);
  if (G.cloth?.mat) mats.add(G.cloth.mat);
  const skels = new Set();
  G.root?.traverse(o => { if (o.isSkinnedMesh && o.skeleton) skels.add(o.skeleton); });
  for (const sk of skels) sk.dispose();
  for (const m of mats) if (!isShared(m)) m.dispose();
  G.actions = null; G.mixer = null; G.cloth = null; G.owned = null;
  Human.live--;
}
const _qFix = new THREE.Quaternion(), _AX = new THREE.Vector3(1, 0, 0);
// ---- the phone (Human.phone): a slab in the right hand, held like the rig's Bottle (along +Z at the grip, 0.1 m down
// the hand from the wrist), skinned to the hand bone in the bind pose
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(),
  _v6 = new THREE.Vector3(), _v7 = new THREE.Vector3(), _v8 = new THREE.Vector3(), _v9 = new THREE.Vector3(), _v10 = new THREE.Vector3(),
  _v11 = new THREE.Vector3(), _v12 = new THREE.Vector3(), _v13 = new THREE.Vector3(), _v14 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion();
const HAND_BIND_DIR = new THREE.Vector3(-0.743, -0.669, 0).normalize(), HAND_BIND_Z = new THREE.Vector3(0, 0, 1);
// size: [across the grip (down the hand), along the grip (+Z, the Bottle's axis), thickness]; at: down the hand from the
// wrist; out: off the palm
// food (src/foodgeo.js): a real model (geo), carried on the upturned palm in front of the chest (carry: Human._carryArm)
export const HAND_PROPS = {
  phone: { size: [0.066, 0.138, 0.009], at: 0.1, out: -0.012, mat: new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.35, metalness: 0.35 }) },
};
for (const k of FOOD_KINDS) HAND_PROPS[k] = { geo: k, carry: true, at: 0.075, out: -0.022, mat: FOOD_MAT };
for (const k in HAND_PROPS) markShared(HAND_PROPS[k].mat);
const PROP_GEO = {};
function handPropGeo(name, skeleton) {
  if (PROP_GEO[name]) return PROP_GEO[name];
  const P = HAND_PROPS[name], hi = Math.max(0, skeleton.bones.findIndex(b => b.name === 'handR'));
  const hp = new THREE.Vector3().setFromMatrixPosition(skeleton.boneInverses[hi].clone().invert());
  const across = new THREE.Vector3().crossVectors(HAND_BIND_DIR, HAND_BIND_Z).normalize();
  let g, M;
  if (P.geo) {   // (the food's +Y off the palm, its +Z down the fingers, its base on the palm)
    g = foodGeo(P.geo).clone();
    M = new THREE.Matrix4().makeBasis(HAND_BIND_Z.clone().negate(), across.clone().negate(), HAND_BIND_DIR);
  } else {
    g = new THREE.BoxGeometry(...P.size);
    M = new THREE.Matrix4().makeBasis(HAND_BIND_DIR, HAND_BIND_Z, across);
  }
  M.setPosition(hp.clone().addScaledVector(HAND_BIND_DIR, P.at).addScaledVector(across, P.out));
  g.applyMatrix4(M);
  const n = g.attributes.position.count;
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => i % 4 ? 0 : hi), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => i % 4 ? 0 : 1), 4));
  return (PROP_GEO[name] = markShared(g));
}
function handBindQuat(glb) {
  const body = glb.root.getObjectByName('BodyMerged');
  const sk = body?.skeleton; if (!sk) return null;
  const hi = sk.bones.findIndex(b => b.name === 'handR'); if (hi < 0) return null;
  return new THREE.Quaternion().setFromRotationMatrix(sk.boneInverses[hi].clone().invert());
}
// the rotation taking the pair (a1, b1) to (a2, b2) (b orthogonalised against a)
function basisToQuat(a1, b1, a2, b2) {
  const x1 = a1.clone().normalize(), y1 = b1.clone().addScaledVector(x1, -b1.dot(x1)).normalize(), z1 = new THREE.Vector3().crossVectors(x1, y1);
  const x2 = a2.clone().normalize(), y2 = b2.clone().addScaledVector(x2, -b2.dot(x2)).normalize(), z2 = new THREE.Vector3().crossVectors(x2, y2);
  const m1 = new THREE.Matrix4().makeBasis(x1, y1, z1), m2 = new THREE.Matrix4().makeBasis(x2, y2, z2);
  return new THREE.Quaternion().setFromRotationMatrix(m2.multiply(m1.transpose()));
}
// basisToQuat without allocating (out: a Quaternion; not _q1-_q3)
const _bx1 = new THREE.Vector3(), _by1 = new THREE.Vector3(), _bz1 = new THREE.Vector3(), _bx2 = new THREE.Vector3(), _by2 = new THREE.Vector3(),
  _bz2 = new THREE.Vector3(), _bm1 = new THREE.Matrix4(), _bm2 = new THREE.Matrix4();
function basisToQuatTo(out, a1, b1, a2, b2) {
  _bx1.copy(a1).normalize(); _by1.copy(b1).addScaledVector(_bx1, -b1.dot(_bx1)).normalize(); _bz1.crossVectors(_bx1, _by1);
  _bx2.copy(a2).normalize(); _by2.copy(b2).addScaledVector(_bx2, -b2.dot(_bx2)).normalize(); _bz2.crossVectors(_bx2, _by2);
  _bm1.makeBasis(_bx1, _by1, _bz1); _bm2.makeBasis(_bx2, _by2, _bz2);
  return out.setFromRotationMatrix(_bm2.multiply(_bm1.transpose()));
}
// turn a bone (in world terms) so the direction `from` points along `to`, blended by w
function aimBone(bone, from, to, w) {
  if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
  _q4.setFromUnitVectors(from.normalize(), to.normalize());
  const world = bone.getWorldQuaternion(_q1).premultiply(_q4);
  const local = bone.parent.getWorldQuaternion(_q2).invert().multiply(world);
  bone.quaternion.slerp(local, w);
}

// Pedestrians on the real footway graph live in src/osm/peds.js (same list/spawn/update/scare API).
export { Pedestrians } from './osm/peds.js';

// ------------------------------------------------------------------ seated people & buskers (static, idle)
// Seats come from decor (world.spawns.benches): { x, z, ry, kind?, h?, fe?, len?, both? }. ry turns the seat's local +Z
// to its open side: props.glb 'bench' and the bus shelters are modelled facing +Z (tools/make_props.py: front = -Y in
// Blender = +Z in three.js), and so is the Sit clip (tools/make_human.py: the character faces -Y = +Z), so a sitter's
// heading IS the seat's ry. (Adding PI here was the "everyone sits facing the backrest" bug.)
// Seat kinds, in the seat's own frame (metres): h = seat top above the ground, fe = front edge (local z), bk = backrest /
// back wall (local z; null = backless), xs = sitting spots along local x (null: spread along b.len).
export const SEATS = {
  bench:   { h: 0.46, fe: 0.25, bk: -0.2, xs: [-0.45, 0.45] },                    // build_bench: slat tops 0.452-0.468, back slats z -0.18..-0.22
  shelter: { h: 0.477, fe: -0.18, bk: -0.58, xs: [-1.55, -0.85, -0.15] },         // build_bus_shelter: slat bench x -2.0..0.3, glass z -0.6
  chair:   { h: 0.465, fe: 0.21, bk: -0.2, xs: [0] },                              // knock.js cafe_chair
  ledge:   { h: 0.46, fe: 0.45, bk: null, xs: null },                              // granite / corten ledges (b.h, b.fe, b.len)
};
// The Sit clip at scale 1, measured on assets/human.glb (skinned vertices, root at the origin facing +Z): the underside
// of the buttocks and thighs is flat at 0.428-0.44 m from 0.12 m behind the root to 0.22 m ahead of it (the knees start
// at 0.3), the lower back is 0.21 m behind the root, the soles at 0 and the ankles 0.44 m ahead of the hip joints.
export const SIT = { h: 0.427, hF: 0.422, edge: 0.2, back: 0.217, backF: 0.206, reach: 0.44 };   // (hF, backF: the women's body)
function hash32(x, z, salt) { let k = (Math.round(x * 7.1) * 73856093) ^ (Math.round(z * 7.3) * 19349663) ^ (salt * 83492791); k = Math.imul(k ^ (k >>> 13), 1274126177); return ((k ^ (k >>> 16)) >>> 0) / 4294967296; }
/** the sitting spots of seat b (decor's world.spawns.benches entry): [{ lx, flip }] along its local x; both sides of a
 *  two-sided seat. A ledge has one to three spread along it (deterministic per seat). */
export function seatSpots(b) {
  const S = SEATS[b.kind] || SEATS.bench;
  let xs = S.xs;
  if (!xs) {                                                   // ledges: 1-3 people spread along it
    const half = Math.max(0, (b.len ?? 2) / 2 - 0.45), m = Math.min(3, 1 + Math.floor(hash32(b.x, b.z, 2) * Math.min(3, half / 0.9 + 1)));
    xs = [];
    for (let i = 0; i < m; i++) xs.push(-half + (m === 1 ? half : (2 * half * i) / (m - 1)) + (hash32(b.x, b.z, 5 + i) - 0.5) * 0.4);
  }
  const out = xs.map(lx => ({ lx, flip: false }));
  if (b.both) for (const lx of xs) out.push({ lx, flip: true });
  return out;
}
/** a stable id for one sitting spot (src/npc/destinations.js reservations) */
export function seatKey(b, lx, flip) { return `seat:${Math.round(b.x * 10)}:${Math.round(b.z * 10)}:${Math.round(lx * 100)}:${flip ? 1 : 0}`; }
/**
 * Where someone with look `look` (body sitScale, glb: a GLB rig) sits on spot (lx, flip) of seat b, so the bottom is on
 * the seat top and the feet on the ground: { x, y, z, heading, legFix } (y absolute: ground + lift), plus approach
 * { x, z }: the spot on the ground in front of the seat they walk to and stand up at.
 */
export function seatPose(b, lx, flip, look = {}, sitScale = 1, glb = true) {
  const S = SEATS[b.kind] || SEATS.bench;
  const sh = b.h ?? S.h, fe = b.fe ?? S.fe;
  const sitH = look.female ? SIT.hF : SIT.h, back = look.female ? SIT.backF : SIT.back;
  const s = glb ? sitScale : 1;
  const ry = flip ? b.ry + Math.PI : b.ry;
  const lift = sh - sitH * s;                                 // + : the clip's feet would float above the ground, - : sink
  // what's left: a little into the slats, the rest by pitching the thighs (people.js _fixLegs)
  const sink = lift > 0 ? Math.min(lift * 0.4, 0.012) : 0;
  const fix = glb ? Math.max(-0.25, Math.min(0.2, (lift - sink) / (SIT.reach * s))) : 0;
  let z = fe - SIT.edge * s;                                  // backless: thighs supported up to the front edge
  if (S.bk != null) z = Math.min(fe - 0.12 * s, S.bk + back * s + 0.015);       // backrest: lean back against it
  const X = flip ? -1 : 1;
  const px = b.x + Math.cos(b.ry) * lx * X + Math.sin(ry) * z, pz = b.z - Math.sin(b.ry) * lx * X + Math.cos(ry) * z;
  const gy = groundY(b.x, b.z);
  // the approach: on the ground in front of the front edge, a step out (further for a shelter's deep bench); never in
  // the water (a bench facing the Streets Beach lagoon: src/npc/destinations.js then offers nobody that seat)
  const ax0 = b.x + Math.cos(b.ry) * lx * X + Math.sin(ry) * (fe + 0.55), az0 = b.z - Math.sin(b.ry) * lx * X + Math.cos(ry) * (fe + 0.55);
  let approach = { x: ax0, z: az0 };
  for (const extra of [0, 0.3, 0.6]) {
    const ax = ax0 + Math.sin(ry) * extra, az = az0 + Math.cos(ry) * extra;
    if (walkable(ax, az) && !isWater(ax, az)) { approach = { x: ax, z: az }; break; }
  }
  return glb ? { x: px, y: gy + lift - sink, z: pz, heading: ry, legFix: fix, approach }
    : { x: px, y: gy + sh + 0.02, z: pz, heading: ry, legFix: 0, approach };
}
/** online, the hour the bench sitters are dressed for (one look per seat for the whole room, whatever the time) */
export const SHARED_SIT_HOUR = 12.5;
export function addLocals(scene, spawns, buskers = [], opts = {}) {
  const out = [];
  const hour = opts.hour ?? 12.5;
  const benches = spawns.benches || [];
  // share of seats left empty, spread over the whole city (a sitter is ~2-3 draw calls): ~CAP people on 1-2 per seat
  const CAP = opts.max ?? 120;
  const EMPTY = opts.empty ?? Math.max(0.5, 1 - CAP / (benches.length * 1.3 + 1));
  let n = 0;
  /** a sitter's look for seat (b, S, lx): crowdLook from R (Math.random in solo; online the room's stream for the seat) */
  const sitterLook = (b, S, hr, R) => {
    const look = crowdLook(crowdCtx(b.x, b.z, hr), R);
    look.guitar = false; look.bottle = false;
    if (S.bk != null) look.backpack = null;                    // (it would go through the backrest: bags come off to sit)
    const sh = b.h ?? S.h;
    // an adult's legs reach the ground from the seat: size them to it within a normal height range (kids keep theirs)
    const sitH = look.female ? SIT.hF : SIT.h;
    if (look.kind !== 'school') look.height = Math.min(1.08, Math.max(0.96, sh / sitH / (look.female ? 0.95 : 1)));
    return look;
  };
  /** put sitter o's body on its seat (its look's height decides where the bottom and the feet go) */
  const seatBody = o => {
    const h = o.h, b = o.bench;
    const pose = seatPose(b, o.lx, o.flip, h.look, h.rigged ? h.sitScale : 1, h.rigged);
    if (h.rigged) h.legFix = pose.legFix;                          // bottom on the seat top; legFix brings the feet down
    h.setPos(pose.x, pose.y, pose.z, pose.heading);
    o.x = pose.x; o.z = pose.z;
  };
  const seatOne = (b, S, lx, flip) => {
    const look = sitterLook(b, S, hour, Math.random);
    const h = new Human(look, undefined, false, opts.crowd ? { crowd: true } : null);   // (opts.crowd: drawn by the GPU crowd until near, src/crowd)
    h.bx = b.x; h.bz = b.z; h.seat = b;
    h.root.userData.sitter = h;                                 // (debug / tests: find sitters in the scene)
    const o = { h, pose: 'sit', x: 0, z: 0, seatKey: seatKey(b, lx, flip), bench: b, lx, flip, S };
    seatBody(o);
    scene.add(h.root); out.push(o);
    n++;
  };
  for (const b of benches) {
    if (n >= CAP) break;
    // deterministic thinning: the same seats are taken every visit
    if (hash32(b.x, b.z, 1) < EMPTY) continue;
    const S = SEATS[b.kind] || SEATS.bench;
    const xs = seatSpots(b).filter(s => !s.flip).map(s => s.lx);
    // one person, sometimes two (never side by side on the same spot)
    const r = hash32(b.x, b.z, 3), first = Math.floor(r * xs.length) % xs.length;
    const count = xs.length > 1 && hash32(b.x, b.z, 4) < (S === SEATS.shelter ? 0.45 : 0.22) ? 2 : 1;
    for (let i = 0; i < count && n < CAP; i++) {
      const lx = xs[(first + i * Math.max(1, Math.floor(xs.length / 2))) % xs.length];
      seatOne(b, S, lx, b.both && hash32(b.x + lx, b.z, 6) < 0.5);
    }
  }
  for (const bk of buskers) { // Queen St Mall buskers
    const look = crowdLook({ hour, mall: true, arch: 'casual', mix: true });
    Object.assign(look, { hat: 0x333333, hatType: 'cap', guitar: true, dress: false, skirt: false, backpack: null, lanyard: false, archetype: 'local' });
    if (look.female && look.cut === 'briefs') look.cut = 'short';
    const h = new Human(look);
    h.setPos(bk.x, groundY(bk.x, bk.z), bk.z, bk.ry ?? Math.PI / 2);
    if (h.glb) { scene.add(h.root); out.push({ h, pose: 'busk', x: bk.x, z: bk.z }); continue; }
    const guitar = new THREE.Mesh(h.own(new THREE.BoxGeometry(0.35, 0.9, 0.1)), mat(0x8a4b22));
    guitar.position.set(0, 1.0, 0.2); guitar.rotation.z = 0.9; h.root.add(guitar);
    const kase = new THREE.Mesh(h.own(new THREE.BoxGeometry(1, 0.1, 0.4)), mat(0x222222)); kase.position.set(0, 0.05, 1); h.root.add(kase);
    scene.add(h.root); out.push({ h, pose: 'busk', x: bk.x, z: bk.z });
  }
  // Memory (iPhones: opts.sleep): a sitter well past the show line has his body put away (Human.sleep: the rig freed,
  // the person and his seat kept) and built again on the way back in, one a step, before he can be seen (SLEEP_AT /
  // WAKE_AT: Chebyshev metres from you; the show line is 140). Buskers and anyone src/combat.js has keep theirs.
  // (opts.show: the show line, Chebyshev m - 140; further with the GPU crowd, where a far sitter costs next to nothing)
  const SLEEP = !!opts.sleep, SLEEP_AT = 175, WAKE_AT = 160, SHOW = opts.show ?? 140, SIMON = !!opts.simLod;
  const stats = { slept: 0, woken: 0 };
  // Online (the shared world, sync-world 2026-10-30): the people on the benches are the room's - each sitter dressed from
  // the room's seed and their seat (R(seatKey): a stream of the seed), at the hour SHARED_SIT_HOUR, so two players see the
  // same person on the same seat. Which seats are taken was already the same (a hash of the bench: the thinning above).
  // share(R) re-dresses them all once (null: nothing - solo keeps the looks it was built with).
  let sharedR = null, dressAt = 0;
  const DRESS_PER_STEP = 6;   // (a re-dress is a material swap on a rig: a few a step, not 120 in one frame)
  function share(Rof) {
    if (!Rof || Rof === sharedR) return false;
    sharedR = Rof; dressAt = 0; stats.shared = 0;
    return true;
  }
  function dressShared() {
    for (let k = 0; k < DRESS_PER_STEP && dressAt < out.length; dressAt++) {
      const o = out[dressAt];
      if (o.pose !== 'sit' || o.busker || !o.bench || !o.S) continue;
      k++;
      const look = sitterLook(o.bench, o.S, SHARED_SIT_HOUR, sharedR(o.seatKey));
      if (o.h.dress(look)) { if (o.h.asleep) o.reseat = true; else if (!o.ctrl && !o.h.rag) seatBody(o); stats.shared++; }   // (asleep: put on the seat when the body is built again)
    }
  }
  return {
    list: out,
    stats,
    share,
    update(dt, player) {
      let woke = false;
      if (sharedR && dressAt < out.length) dressShared();
      for (const o of out) {
        if (o.ctrl) continue;                                     // src/combat.js has them (up and fighting / shoving)
        const cd = player ? Math.max(Math.abs(o.x - player.x), Math.abs(o.z - player.z)) : 0;
        if (SLEEP && o.pose === 'sit' && !o.busker) {
          if (o.h.asleep) {
            if (cd > WAKE_AT || woke) continue;                   // (one rig built a step)
            woke = true; if (!o.h.wake()) continue; stats.woken++;
            if (o.reseat) { o.reseat = false; seatBody(o); }
          } else if (cd > SLEEP_AT && !o.h.rag && o.h.sleep()) { stats.slept++; continue; }
        }
        // LOD: only people near the camera are shown and animated
        const far = cd > SHOW;
        o.h.root.visible = !far;
        if (far) continue;
        // (opts.simLod, phones: a sitter further off is updated in batches - src/simlod.js, the walkers' rates - its
        //  time carried to the next one; near, in a fight or on a rig doing something, every step)
        let udt = dt;
        if (SIMON && o.pose === 'sit') {
          const s = o.sim || (o.sim = simState()), seen = o.h.onScreen;
          const t = simTier(s, cd, dt, SIMLOD.ped, { important: !!o.h.rag, seen: seen === true || seen === false ? seen : undefined });
          if (t !== ACTIVE) {
            o.owed = (o.owed || 0) + dt;
            if (o.owed < maxOwed(t, SIMLOD.ped, seen) - 1e-9) continue;
            udt = o.owed; o.owed = 0;
          } else if (o.owed) { udt += o.owed; o.owed = 0; }
        }
        if (o.pose === 'sit') o.h.update(udt, 0, 'sit');
        else if (o.h.rigged) o.h.update(dt, 0, 'busk');
        else { o.h.update(dt, 0, 'walk'); o.h.arms[1].sh.rotation.x = -0.9 + Math.sin(performance.now() * 0.02) * 0.15; o.h.arms[0].sh.rotation.set(-1.1, 0, 0.6); }
      }
    },
  };
}

// ------------------------------------------------------------------ Australian white ibis ("bin chicken")
export class Ibises {
  constructor(scene, spots) {
    this.list = [];
    const white = mat(0xf2f0ea), black = mat(0x151515), grey = mat(0x3a3a3a);
    for (const s of spots) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(SPH, white); body.scale.set(0.34, 0.3, 0.55); body.position.y = 0.55; g.add(body);
      const tail = new THREE.Mesh(SPH, black); tail.scale.set(0.2, 0.12, 0.25); tail.position.set(0, 0.55, -0.3); g.add(tail);
      const neck = new THREE.Group(); neck.position.set(0, 0.62, 0.2); g.add(neck);
      const nk = new THREE.Mesh(UNIT, black); nk.scale.set(0.06, 0.32, 0.06); nk.position.y = 0.15; neck.add(nk);
      const head = new THREE.Mesh(SPH, black); head.scale.set(0.1, 0.1, 0.13); head.position.y = 0.32; neck.add(head);
      const beak = new THREE.Group(); beak.position.set(0, 0.32, 0.05); neck.add(beak);
      for (let k = 0; k < 3; k++) { const b = new THREE.Mesh(UNIT, black); b.scale.set(0.03, 0.03, 0.12); b.position.set(0, -k * 0.04, 0.06 + k * 0.1); b.rotation.x = k * 0.3; beak.add(b); }
      for (const sx of [-0.08, 0.08]) { const leg = new THREE.Mesh(UNIT, grey); leg.scale.set(0.03, 0.4, 0.03); leg.position.set(sx, 0.2, 0); g.add(leg); }
      // shadows only near the camera (update): nine shadow draws a bird, and past 30 m it's a smudge of a few texels.
      // The beak's three slivers never cast (thinner than a shadow-map texel). tools/perf/results/stage4-shadows.md
      const casters = []; g.traverse(o => { if (o.isMesh && o.parent !== beak) casters.push(o); });
      g.position.set(s.x, groundY(s.x, s.z), s.z);
      scene.add(g);
      this.list.push({ g, neck, casters, shadow: null, home: { ...s }, x: s.x, z: s.z, y: 0, vy: 0, heading: Math.random() * 6, t: Math.random() * 5, fly: 0, tx: s.x, tz: s.z });
    }
  }
  update(dt, player, sfx) {
    for (const b of this.list) {
      const d = Math.hypot(b.x - player.x, b.z - player.z);
      const far = d > 110;
      b.g.visible = !far;
      if (far) continue;
      const shadow = d < 30;
      if (b.shadow !== shadow) { b.shadow = shadow; for (const m of b.casters) m.castShadow = shadow; }
      if (d < 3.2 && b.fly <= 0 && player.speed > 0.5) {
        b.fly = 2.2; b.vy = 4; b.heading = Math.atan2(b.x - player.x, b.z - player.z);
        if (d < 30) sfx?.ibis();
      }
      if (b.fly > 0) {
        b.fly -= dt;
        b.x += Math.sin(b.heading) * 5 * dt; b.z += Math.cos(b.heading) * 5 * dt;
        b.y = Math.max(0, b.y + b.vy * dt); b.vy -= 3.5 * dt;
        b.neck.rotation.x = 0.4;
        b.g.rotation.z = Math.sin(performance.now() * 0.03) * 0.3;
        if (b.fly <= 0) { b.y = 0; b.g.rotation.z = 0; }
      } else {
        b.t -= dt;
        if (b.t < 0) { b.t = rnd(1, 4); b.tx = b.home.x + rnd(-4, 4); b.tz = b.home.z + rnd(-4, 4); }
        const dx = b.tx - b.x, dz = b.tz - b.z, dd = Math.hypot(dx, dz);
        if (dd > 0.3) { b.heading = Math.atan2(dx, dz); b.x += dx / dd * 0.6 * dt; b.z += dz / dd * 0.6 * dt; b.neck.rotation.x = 0.2; }
        else b.neck.rotation.x = 0.9 + Math.sin(performance.now() * 0.008 + b.home.x) * 0.5; // pecking at rubbish
      }
      if (!walkable(b.x, b.z)) { b.x = b.home.x; b.z = b.home.z; }
      b.g.position.set(b.x, groundY(b.x, b.z) + b.y, b.z);
      b.g.rotation.y = b.heading;
    }
  }
}
