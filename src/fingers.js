// Finger bones (2026-10-24): two a finger, five fingers a hand, from MakeHuman's own finger weights
// (tools/mh_stage1.py -> tools/make_human.py). Only the NEAR rigs have them:
// - at load (foldFingers, src/assets.js prepHuman) every mesh of the rig is folded back onto the 17-bone skeleton the
//   game always had (the finger weights summed into the hand) and the finger bones leave the scene graph, so every
//   clone, the pool, the GPU crowd bake and the far people cost exactly what they did. Each body geometry keeps a
//   twin that shares every vertex buffer and differs only in its skin attributes (the finger layout).
// - a few slots (FINGER_SLOTS) hold 20 finger bones and a 37-bone Skeleton each, made once. A rig within a few metres
//   of the camera (fingerLOD, checked 4 times a second from its pose) takes a slot: its body meshes swap to the twin
//   geometry and the slot's skeleton; leaving, to the crowd, asleep or disposed, it gives them back.
// - the curl (Human.grip -> setGrip) eases toward its target and writes the 10 finger quaternions of a hand only while
//   it moves; no clip keys the fingers, so a settled hand costs nothing a frame. No allocation after the slots exist.
import * as THREE from '../vendor/three/three.module.js';
import { LITE, TOUCH } from './device.js';
import { BONES } from './crowd/format.js';
import { markShared } from './assets.js';   // (a cycle, used only after load)

export const FINGERS = Object.freeze(['thumb', 'index', 'middle', 'ring', 'pinky']);
const SIDES = ['L', 'R'];
/** the 20 finger bones (three.js names: Blender's 'f_index1.L' without the dot), in the near skeleton's order 17.. */
export const FINGER_BONES = Object.freeze(SIDES.flatMap(s => FINGERS.flatMap(f => [`f_${f}1${s}`, `f_${f}2${s}`])));
const NB = BONES.length, NF = FINGER_BONES.length;
const HAND = { L: BONES.indexOf('handL'), R: BONES.indexOf('handR') };
/** slots by device; a rig takes one within IN metres (Manhattan, from the camera), gives it back beyond OUT */
export const FINGER_LOD = Object.freeze(LITE ? { slots: 4, in: 7, out: 10 } : TOUCH ? { slots: 5, in: 8, out: 11 } : { slots: 10, in: 12, out: 16 });
const CHECK = 0.25;            // s between LOD checks a rig
const EASE = 16;               // 1/s: the curl's approach

// Curl angles (rad) at amount 1. Fingers index..pinky: [knuckle, middle+end joint]; thumb: [curl at the base,
// opposition (across the palm) at the base, curl of the end].
const STYLES = {
  relaxed: { f: [[0.20, 0.26], [0.26, 0.32], [0.32, 0.38], [0.38, 0.44]], t: [0.10, 0.05, 0.15] },
  fist:    { f: [[1.55, 2.05], [1.60, 2.10], [1.60, 2.10], [1.55, 2.05]], t: [0.60, 0.95, 1.05] },
  // round a ~35 mm handle (bat, bars, wheel, helm): the handle sits between the palm and the folded second segments
  bat:     { f: [[0.75, 1.60], [0.80, 1.65], [0.85, 1.65], [0.85, 1.65]], t: [0.35, 1.00, 0.45] },
  // something small held (a phone, a pie, a thong, a boomerang): a looser wrap
  hold:    { f: [[1.00, 1.50], [1.05, 1.55], [1.10, 1.60], [1.15, 1.65]], t: [0.45, 0.95, 0.60] },
  // a gun's grip: the bat wrap, the index along the frame on the trigger
  trigger: { f: [[0.35, 0.45], [0.80, 1.65], [0.85, 1.65], [0.85, 1.65]], t: [0.35, 1.00, 0.45] },
  // pointing: the index out, the rest in a fist
  point:   { f: [[0.00, 0.05], [1.50, 1.80], [1.50, 1.80], [1.45, 1.75]], t: [0.50, 0.90, 0.90] },
  // thumbs up: a fist, the thumb straight
  thumb:   { f: [[1.45, 1.75], [1.50, 1.80], [1.50, 1.80], [1.45, 1.75]], t: [-0.10, -0.20, 0.00] },
  // flat (a wave, a clap)
  open:    { f: [[0.05, 0.08], [0.06, 0.08], [0.08, 0.10], [0.10, 0.12]], t: [0.02, 0.00, 0.05] },
};
export const GRIP_STYLES = Object.freeze(Object.keys(STYLES));
/** (tools: tuning the styles live in tools/view_people.html) */
export const _tune = { STYLES, RIG: null };

// ------------------------------------------------------------------ load: fold onto 17 bones, keep the finger twin
const RIG = { ok: false, rest: [], parent: [], inv: [], axisC: [], axisO: [] };
const TWIN = new WeakMap();    // folded body geometry -> its finger twin
const BASE = new WeakMap();    // twin -> folded geometry
const FINGER_SIDE = FINGER_BONES.map(n => n[n.length - 1]);

/** prepHuman, before the bodies merge: -> true when the rig had finger bones (now folded away) */
export function foldFingers(scene) {
  const fb = FINGER_BONES.map(n => scene.getObjectByName(n));
  if (fb.some(b => !b)) return false;
  const meshes = [];
  scene.traverse(o => { if (o.isSkinnedMesh && o.skeleton) meshes.push(o); });
  for (const o of meshes) {
    const sk = o.skeleton, names = sk.bones.map(b => b.name);
    const at = BONES.map(n => names.indexOf(n));
    if (at.some(i => i < 0)) continue;
    const fat = FINGER_BONES.map(n => names.indexOf(n));
    if (!RIG.ok && fat.every(i => i >= 0)) {
      RIG.inv = [...at, ...fat].map(i => sk.boneInverses[i].clone());
      RIG.ok = true;
    }
    // per joint of this skin: its index in the 17 (folded) and in the 37 (near) layout
    const to17 = names.map(n => { const b = BONES.indexOf(n); if (b >= 0) return b; const f = FINGER_BONES.indexOf(n); return f >= 0 ? HAND[FINGER_SIDE[f]] : 0; });
    const to37 = names.map(n => { const b = BONES.indexOf(n); if (b >= 0) return b; const f = FINGER_BONES.indexOf(n); return f >= 0 ? NB + f : 0; });
    const g = o.geometry, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
    if (SI && SW) {
      const n = SI.count, si17 = new Uint16Array(n * 4), sw17 = new Float32Array(n * 4), si37 = new Uint16Array(n * 4), sw37 = new Float32Array(n * 4);
      for (let v = 0; v < n; v++) {
        let k = 0;
        for (let c = 0; c < 4; c++) {
          const j = SI.getComponent(v, c), w = SW.getComponent(v, c);
          si37[v * 4 + c] = to37[j] ?? 0; sw37[v * 4 + c] = w;
          if (!(w > 0)) continue;
          const b = to17[j] ?? 0;
          let s = 0; while (s < k && si17[v * 4 + s] !== b) s++;
          if (s === k) { si17[v * 4 + k] = b; k++; }
          sw17[v * 4 + s] += w;
        }
      }
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si17, 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw17, 4));
      g.setAttribute('skinIndex2', new THREE.Uint16BufferAttribute(si37, 4));
      g.setAttribute('skinWeight2', new THREE.Float32BufferAttribute(sw37, 4));
    }
    o.bind(new THREE.Skeleton(at.map(i => sk.bones[i]), at.map(i => sk.boneInverses[i].clone())), o.bindMatrix);
  }
  // the finger bones' rest pose (parent: a hand = -1 / -2, else the finger bone before), then out of the graph
  RIG.rest = fb.map(b => ({ p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() }));
  RIG.parent = fb.map((b, i) => (i % 2 ? i - 1 : -1));
  for (let i = 0; i < NF; i += 2) fb[i].parent?.remove(fb[i]);
  restAxes();
  _tune.RIG = RIG;
  return RIG.ok;
}

/** prepHuman, after the merges: the twins of the body geometries; skinIndex2 / skinWeight2 dropped from everything */
export function finishFingers(scene, bodyGeos) {
  for (const g of bodyGeos) {
    if (!g || !g.attributes.skinIndex2 || TWIN.has(g)) continue;
    const t = new THREE.BufferGeometry();
    for (const k in g.attributes) {
      if (k === 'skinIndex2' || k === 'skinWeight2') continue;
      t.setAttribute(k, k === 'skinIndex' ? g.attributes.skinIndex2 : k === 'skinWeight' ? g.attributes.skinWeight2 : g.attributes[k]);
    }
    if (g.index) t.setIndex(g.index);
    for (const gr of g.groups) t.addGroup(gr.start, gr.count, gr.materialIndex);
    t.boundingBox = g.boundingBox; t.boundingSphere = g.boundingSphere; t.name = g.name + '~fingers';
    g.deleteAttribute('skinIndex2'); g.deleteAttribute('skinWeight2');
    TWIN.set(g, t); BASE.set(t, g);
    markShared(t);
  }
  scene.traverse(o => { if (o.geometry?.attributes?.skinIndex2) { o.geometry.deleteAttribute('skinIndex2'); o.geometry.deleteAttribute('skinWeight2'); } });
}
export const hasFingers = () => RIG.ok;

// the curl axes, in each finger bone's own frame, from the rest pose (bind space: y up, +x the character's left)
function restAxes() {
  const W = RIG.inv.map(m => new THREE.Matrix4().copy(m).invert());
  const pos = W.map(m => new THREE.Vector3().setFromMatrixPosition(m));
  const rot = W.map(m => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m)));
  const fi = (s, f, i) => NB + FINGER_BONES.indexOf(`f_${f}${i}${s}`);
  for (const s of SIDES) {
    const hand = pos[HAND[s]], dHand = pos[fi(s, 'middle', 1)].clone().sub(hand).normalize();
    const k = pos[fi(s, 'pinky', 1)].clone().sub(pos[fi(s, 'index', 1)]).normalize();
    const n = new THREE.Vector3().crossVectors(dHand, k).normalize();          // the palm's normal...
    if (n.x * (s === 'L' ? -1 : 1) < 0) n.negate();                           // ...facing in, toward the body (A-pose)
    for (const f of FINGERS) {
      for (const i of [1, 2]) {
        const b = fi(s, f, i), a = pos[fi(s, f, 2)].clone().sub(pos[fi(s, f, 1)]).normalize();
        // + angle: the tip toward the palm (the thumb: toward the little finger's knuckle, across the palm)
        const to = f === 'thumb' ? pos[fi(s, 'pinky', 1)].clone().sub(pos[fi(s, 'thumb', 2)]).normalize() : n;
        const c = new THREE.Vector3().crossVectors(a, to).normalize();
        const inv = rot[b].clone().invert();
        RIG.axisC[b - NB] = c.applyQuaternion(inv);
        RIG.axisO[b - NB] = dHand.clone().multiplyScalar(s === 'L' ? -1 : 1).applyQuaternion(inv);   // + angle: across the palm
      }
    }
  }
}

// ------------------------------------------------------------------ slots (made once, on first use)
let SLOTS = null;
function slots() {
  if (SLOTS) return SLOTS;
  SLOTS = [];
  for (let k = 0; k < FINGER_LOD.slots; k++) {
    const fb = FINGER_BONES.map(n => { const b = new THREE.Bone(); b.name = n; return b; });
    for (let i = 1; i < NF; i += 2) fb[i - 1].add(fb[i]);
    const bones = new Array(NB + NF);
    for (let i = 0; i < NB; i++) bones[i] = fb[0];                           // (placeholders until a rig takes it)
    for (let i = 0; i < NF; i++) bones[NB + i] = fb[i];
    const sk = new THREE.Skeleton(bones, RIG.inv.map(m => m.clone()));
    sk.computeBoneTexture(); markShared(sk.boneTexture);   // (the slot's, reused by every rig that holds it: never one person's)
    SLOTS.push({ fb, sk, h: null, base: null, d: 0, bodies: [null, null], geos: [null, null] });
  }
  return SLOTS;
}

function state(h) {
  return h._fgs || (h._fgs = { slot: null, t: Math.random() * CHECK, at: 0, hands: SIDES.map(() => ({ cur: new Float32Array(11), tgt: Float32Array.from(target('relaxed', 1)), moving: true, man: null, manA: 1, auto: null, autoA: -1 })) });
}
const _tg = new Float32Array(11);
function target(style, amount) {
  const S = STYLES[style] || STYLES.relaxed;
  for (let f = 0; f < 4; f++) { _tg[f * 2] = S.f[f][0] * amount; _tg[f * 2 + 1] = S.f[f][1] * amount; }
  _tg[8] = S.t[0] * amount; _tg[9] = S.t[1] * amount; _tg[10] = S.t[2] * amount;
  return _tg;
}

/** Human.grip: hand 'L' | 'R', amount 0 (open) .. 1, style (GRIP_STYLES: relaxed fist bat hold trigger point thumb open);
 *  amount null: let go (the automatic grip again). Kept while the rig has no
 *  finger bones (far): it shows the moment it comes near. */
export function setGrip(h, hand, amount = 1, style = 'relaxed') {
  if (!RIG.ok) return;
  const H = state(h).hands[hand === 'L' ? 0 : 1];
  if (amount == null) { H.man = null; h._fgs.at = 0; return; }        // (back to the automatic grip, next pose)
  H.man = STYLES[style] ? style : 'relaxed'; H.manA = Math.max(0, Math.min(1, +amount || 0));
  aim(H, H.man, H.manA);
}
function aim(H, style, a) {
  const t = target(style, a);
  for (let i = 0; i < 11; i++) if (H.tgt[i] !== t[i]) { H.tgt[i] = t[i]; H.moving = true; }
}

// ------------------------------------------------------------------ the automatic grip (near rigs, 10 times a second)
// What the hands are doing, read from what the rig already knows (no hooks in the systems that pose it): the clip
// playing (fights, gestures, the busker's strum), a prop in the right hand (phone, food), a seat with bars (bikes, Limes,
// e-bikes, jet skis: h.seat / pose 'ride' / h.handsOn), a ragdoll or someone knocked down (limp). Anything a system sets
// with h.grip() wins until it lets go (h.grip(hand, null)): weapons, the officers' pistols.
const AUTO_DT = 0.1;
const FIST_CLIPS = new Set(['Punch', 'Jab', 'Cross', 'Hook', 'Uppercut', 'Windup', 'Block', 'Slip', 'GuardIdle', 'GuardStepF', 'GuardStepB',
  'GuardStepL', 'GuardStepR', 'SquareUp', 'FistShake', 'Kick', 'Taunt', 'Stab']);
const OPEN_CLIPS = new Set(['Wave', 'Clap', 'HandsUp', 'Beckon', 'Dismiss', 'Shrug', 'Facepalm', 'Shove', 'Laugh']);
const LIMP_A = 0.45;
function autoGrip(h, s) {   // -> style; amount in _autoA
  _autoA = 1;
  if (h.rag || h._pose === 'down') { _autoA = LIMP_A; return 'relaxed'; }
  let n = h.moveName || (h.oneShot && h.oneShot.getClip().name) || h.cur || '';
  let main = 1;                                          // the clip's working hand: the right, the left when mirrored
  if (n.endsWith('~M')) { n = n.slice(0, -2); main = 0; }
  if (FIST_CLIPS.has(n)) return 'fist';
  if (OPEN_CLIPS.has(n)) return 'open';
  if (n === 'Point') return s === main ? 'point' : 'relaxed';
  if (n === 'ThumbsUp') return s === main ? 'thumb' : 'relaxed';
  if (n === 'Strum') return s === 1 ? 'hold' : 'bat';    // (the pick; the neck of the guitar)
  if (s === 1 && (h.phoneOn || h.phoneW > 0.3 || h.carryOn)) return 'hold';
  if (h.handsOn === 'bars' || h.seat || h._pose === 'ride') return 'bat';
  if (h._pose === 'guard') return 'fist';
  return 'relaxed';
}
let _autoA = 1;
function autoStep(h, F) {
  for (let s = 0; s < 2; s++) {
    const H = F.hands[s];
    if (H.man) continue;
    const st = autoGrip(h, s);
    if (st !== H.auto || _autoA !== H.autoA) { H.auto = st; H.autoA = _autoA; aim(H, st, _autoA); }
  }
}
/** -> { style-free angles } (tests): the hand's current and target curl */
export function gripState(h, hand) { const H = h._fgs?.hands[hand === 'L' ? 0 : 1]; return H ? { cur: [...H.cur], tgt: [...H.tgt], moving: H.moving, near: !!h._fgs.slot } : null; }

// ------------------------------------------------------------------ per pose (src/people.js _poseNow)
/** dt: time since the last pose; d: Manhattan metres from the camera */
export function fingerStep(h, dt, d) {
  if (!RIG.ok) return;
  if (!h._fgs && d >= FINGER_LOD.in && !h.fingersFirst) return;   // (far and never near: no state at all)
  const F = h._fgs || state(h);
  if ((F.t -= dt) <= 0) { F.t = CHECK; lod(h, F, d); }
  const S = F.slot;
  if (!S) return;
  if ((F.at -= dt) <= 0) { F.at = AUTO_DT; autoStep(h, F); }
  // a re-dress may have put the folded geometry back: the twin again (a pointer check)
  for (let b = 0; b < 2; b++) { const m = S.bodies[b]; if (m) { const t = TWIN.get(m.geometry); if (t) { m.geometry = t; } } }
  const k = 1 - Math.exp(-EASE * Math.min(dt, 0.1));
  for (let s = 0; s < 2; s++) {
    const H = F.hands[s];
    if (!H.moving) continue;
    let left = 0;
    for (let i = 0; i < 11; i++) { const e = H.tgt[i] - H.cur[i]; if (Math.abs(e) < 2e-3) H.cur[i] = H.tgt[i]; else { H.cur[i] += e * k; left++; } }
    write(S, s, H.cur);
    if (!left) H.moving = false;
  }
}
const _q = new THREE.Quaternion();
function write(S, s, cur) {
  const o = s * 10;   // FINGER_BONES: side-major, finger, segment
  for (let f = 0; f < 5; f++) {
    for (let i = 0; i < 2; i++) {
      const j = o + f * 2 + i, b = S.fb[j], R = RIG.rest[j];
      b.quaternion.copy(R.q);
      if (f === 0) {   // thumb: base = curl + opposition, end = curl
        if (i === 0) { b.quaternion.multiply(_q.setFromAxisAngle(RIG.axisO[j], cur[9])); b.quaternion.multiply(_q.setFromAxisAngle(RIG.axisC[j], cur[8])); }
        else b.quaternion.multiply(_q.setFromAxisAngle(RIG.axisC[j], cur[10]));
      } else b.quaternion.multiply(_q.setFromAxisAngle(RIG.axisC[j], cur[(f - 1) * 2 + i]));
    }
  }
}

function lod(h, F, d) {
  const G = h._glb;
  if (h.fingersFirst) d = Math.min(d, 0) - 100;   // (the player: always one, whoever else is close)
  // (h.noFingers: a body of its own with no finger weights or twin - src/calorieguy.js: the slot's skeleton isn't his)
  const want = !!G && !G.sertVariant && !h.look?.sert && !h.noFingers && h.onScreen !== false && d < (F.slot ? FINGER_LOD.out : FINGER_LOD.in);
  if (!want) { if (F.slot) fingersOff(h); return; }
  if (F.slot) { F.slot.d = d; return; }
  const L = slots();
  let S = L.find(x => !x.h);
  if (!S) {   // all taken: the farthest holder gives way to someone clearly nearer (the player, coming close)
    let far = null; for (const x of L) if (!far || x.d > far.d) far = x;
    if (!far || far.d < d + 3) return;
    fingersOff(far.h);
    S = far;
  }
  take(h, F, S, d);
}
function take(h, F, S, d) {
  const root = h._glb.root;
  const bodies = [root.getObjectByName('BodyMerged'), root.getObjectByName('BodyFMerged')];
  const base = bodies[0]?.skeleton || bodies[1]?.skeleton;
  if (!base || base.bones.length !== NB) return;
  for (let i = 0; i < NB; i++) S.sk.bones[i] = base.bones[i];
  for (let i = 0; i < NF; i += 2) {
    base.bones[HAND[FINGER_SIDE[i]]].add(S.fb[i]);
  }
  for (let i = 0; i < NF; i++) { const R = RIG.rest[i]; S.fb[i].position.copy(R.p); S.fb[i].quaternion.copy(R.q); S.fb[i].scale.copy(R.s); }
  for (let b = 0; b < 2; b++) {
    const m = bodies[b]; S.bodies[b] = null;
    if (!m || m.skeleton !== base) continue;
    m.skeleton = S.sk;
    const t = TWIN.get(m.geometry); if (t) m.geometry = t;
    S.bodies[b] = m;
  }
  S.h = h; S.base = base; S.d = d; F.slot = S;
  for (const H of F.hands) H.moving = true;
  FingerStats.taken++;
}
/** a rig gives its finger slot back (leaving for the crowd, asleep, disposed, or just far): its meshes as they were */
export function fingersOff(h) {
  const F = h?._fgs, S = F?.slot;
  if (!S) return;
  const root = h._glb?.root;
  // everything on the rig bound to the slot's skeleton (the bodies, a hand prop bound while near) -> the rig's own
  const back = o => { if (o.isSkinnedMesh && o.skeleton === S.sk) { o.skeleton = S.base; const g = BASE.get(o.geometry); if (g) o.geometry = g; } };
  if (root) root.traverse(back);
  for (const m of S.bodies) if (m) back(m);
  for (let i = 0; i < NF; i += 2) S.fb[i].parent?.remove(S.fb[i]);
  for (let i = 0; i < NB; i++) S.sk.bones[i] = S.fb[0];
  S.h = null; S.base = null; S.bodies[0] = S.bodies[1] = null;
  F.slot = null;
  for (const H of F.hands) { H.cur.fill(0); H.moving = true; }
  FingerStats.released++;
}
/** (tests / tools) */
export const FingerStats = { taken: 0, released: 0, get held() { return SLOTS ? SLOTS.filter(s => s.h).length : 0; }, get slots() { return FINGER_LOD.slots; } };
