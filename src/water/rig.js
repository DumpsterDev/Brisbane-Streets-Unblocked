// Procedural poses for the player in the water and on a jet ski (src/water/*): the rig has no swim clips, so each frame
// the bones are set from limb directions in the body's own frame (standing: +y up the spine, +z the way the chest faces,
// +x the body's left), after the clip mixer has run (Human.update), so nothing else fights them.
//
//   const R = new WaterRig(human);           // R.ok false: the box-man fallback (no glb): poses are skipped
//   R.pose(P)                                // P: see POSE below (one plain object, reused)
//   R.release()                              // back to the bind pose once, when leaving the water (the clips take over)
//   freestyle(P, t, k), tread(P, t), climb(P, k), jetski(P, steer, k), thrash(P, t), floatDead(P, t): fill P
//   P.arm[i].hand = a world point (THREE.Vector3) or null: that hand ON it - a two-bone IK from the shoulder as the
//   trunk has just been posed (the elbow bent toward the arm's pole), over the arm's directions: the paddle's shaft, the
//   oar's handle, the handlebars (src/river/crew.js, src/ferry/policecrew.js, src/water/index.js)
//
// A limb segment posed along a with its bend side b is frameQ(a, b) * K, K = frameQ(a0, b0)^-1 * bind (as the Lime
// rider's IK, src/limeride.js). Rig space = the Armature's (the hips' parent: identity in assets/human.glb).
import * as THREE from '../../vendor/three/three.module.js';

const NAMES = ['hips', 'spine', 'chest', 'neck', 'head', 'upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
const _fm = new THREE.Matrix4(), _fc = new THREE.Vector3();
function frameQ(q, a, b) { _fc.crossVectors(a, b); _fm.makeBasis(a, b, _fc); return q.setFromRotationMatrix(_fm); }
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler();
// (scratch for pose / _limb: no objects made per pose - the river's people are posed with it every frame too)
const _c = new THREE.Vector3(), _d = new THREE.Vector3(), _f = new THREE.Vector3(), _g = new THREE.Vector3(), _q3 = new THREE.Quaternion();
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const _ikS = new THREE.Vector3(), _ikV = new THREE.Vector3(), _ikN = new THREE.Vector3(), _ikP = new THREE.Vector3(), _ikE = new THREE.Vector3(), _ikQ = new THREE.Quaternion(), _ikQ2 = new THREE.Quaternion();

/** a fresh pose object: directions in the body frame (they need not be unit length) */
export function newPose() {
  return {
    tilt: 0, roll: 0, yaw: 0,          // the whole body about the hips: pitch forward (+: face down), roll (+: to its left), yaw
    hipY: 0.95,                         // hips height over the root
    spine: V(0, 0, 0), chest: V(0, 0, 0), neck: V(0, 0, 0), head: V(0, 0, 0),   // extra bends (euler x, y, z), radians
    arm: [{ up: V(0.74, -0.67, 0), lo: V(0.74, -0.67, 0), pole: V(0, 0, -1), hand: null }, { up: V(-0.74, -0.67, 0), lo: V(-0.74, -0.67, 0), pole: V(0, 0, -1), hand: null }],
    leg: [{ up: V(0, -1, 0), lo: V(0, -1, 0), pole: V(0, 0, 1), toe: 0 }, { up: V(0, -1, 0), lo: V(0, -1, 0), pole: V(0, 0, 1), toe: 0 }],
  };
}

export class WaterRig {
  constructor(h) {
    this.ok = false;
    const root = h?.glb?.root; if (!root) return;
    const b = this.b = {};
    for (const n of NAMES) { const o = root.getObjectByName(n); if (!o || !o.isBone) return; b[n] = o; }
    let sk = null; root.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
    if (!sk) return;
    const rq = this.rq = {}, rp = {}, p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4();
    sk.bones.forEach((bone, i) => { m.copy(sk.boneInverses[i]).invert().decompose(p, q, s); rq[bone.name] = q.clone(); rp[bone.name] = p.clone(); });
    for (const n of NAMES) if (!rq[n]) return;
    // bind locals (to put the rig back) and the segment frames
    this.lq = {}; this.lp = {};
    for (const n of NAMES) { this.lq[n] = b[n].quaternion.clone(); this.lp[n] = b[n].position.clone(); }
    const par = n => b[n].parent?.name;
    for (const n of NAMES) {
      const pn = par(n);
      this.lq[n] = pn && rq[pn] ? rq[pn].clone().invert().multiply(rq[n]) : rq[n].clone();
    }
    this.hipBind = rp.hips.clone();
    this.K = {};
    const Y = n => V(0, 1, 0).applyQuaternion(rq[n]);
    const ortho = (v, a) => v.clone().addScaledVector(a, -v.dot(a)).normalize();
    for (const sd of ['L', 'R']) {
      for (const n of ['upperarm', 'forearm']) { const a0 = Y(n + sd); this.K[n + sd] = frameQ(new THREE.Quaternion(), a0, ortho(V(0, 0, -1), a0)).invert().multiply(rq[n + sd]); }
      for (const n of ['thigh', 'shin']) { const a0 = Y(n + sd); this.K[n + sd] = frameQ(new THREE.Quaternion(), a0, ortho(V(0, 0, 1), a0)).invert().multiply(rq[n + sd]); }
      const f0 = Y('foot' + sd); this.K['foot' + sd] = frameQ(new THREE.Quaternion(), f0, ortho(V(0, 1, 0), f0)).invert().multiply(rq['foot' + sd]);
    }
    this.Qh = new THREE.Quaternion(); this.Qs = new THREE.Quaternion(); this.Qc = new THREE.Quaternion(); this.Qd = new THREE.Quaternion();
    this.Qu = new THREE.Quaternion(); this.Ql = new THREE.Quaternion(); this.Qf = new THREE.Quaternion();
    this.ok = true; this.dirty = false;
  }
  /** pose the bones (rig space, then each bone's local) from P */
  pose(P) {
    if (!this.ok) return;
    const b = this.b, rq = this.rq, lq = this.lq;
    this.dirty = true;
    // the trunk: hips (tilt / roll / yaw about the hips), spine, chest, neck, head = bind locals with extra bends
    _e.set(P.tilt, P.yaw, P.roll, 'YXZ');
    const Qh = this.Qh.setFromEuler(_e).multiply(rq.hips);
    b.hips.quaternion.copy(Qh);
    b.hips.position.set(this.hipBind.x, P.hipY, this.hipBind.z);
    const Qs = this._bend('spine', P.spine, Qh, this.Qs);
    const Qc = this._bend('chest', P.chest, Qs, this.Qc);
    this._bend('neck', P.neck, Qc, _q2);
    _e.set(P.head.x, P.head.y, P.head.z); b.head.quaternion.copy(lq.head).multiply(_q1.setFromEuler(_e));
    // the body frame the limbs are given in: the chest's rotation from its bind (arms), the hips' (legs)
    const Dc = this.Qd.copy(Qc).multiply(_q1.copy(rq.chest).invert());
    for (let i = 0; i < 2; i++) {
      const L = P.arm[i], sd = i ? 'R' : 'L';
      this._limb(sd, 'upperarm', 'forearm', 'hand', L.hand ? this._ik(sd, L, Dc) : L, Dc, Qc, false);
    }
    const Dh = _q2.copy(Qh).multiply(_q1.copy(rq.hips).invert());
    const Dh2 = _q3.copy(Dh);
    for (let i = 0; i < 2; i++) this._limb(i ? 'R' : 'L', 'thigh', 'shin', 'foot', P.leg[i], Dh2, Qh, true);
  }
  _bend(n, v, Qp, out) { const b = this.b; _e.set(v.x, v.y, v.z); b[n].quaternion.copy(this.lq[n]).multiply(_q1.setFromEuler(_e)); return out.copy(Qp).multiply(b[n].quaternion); }
  _limb(sd, nu, nl, ne, L, D, Qp, leg) {
    const b = this.b, K = this.K, lq = this.lq;
    const au = _a.copy(L.up).normalize().applyQuaternion(D);
    const pole = _b.copy(L.pole).applyQuaternion(D);
    const bu = _c.copy(pole).addScaledVector(au, -pole.dot(au));
    if (bu.lengthSq() < 1e-6) bu.set(0, 0, 1).addScaledVector(au, -au.z);
    bu.normalize();
    const Qu = frameQ(this.Qu, au, bu).multiply(K[nu + sd]);
    const al = _d.copy(L.lo).normalize().applyQuaternion(D);
    const bl = pole.addScaledVector(al, -pole.dot(al));
    if (bl.lengthSq() < 1e-6) bl.copy(bu);
    bl.normalize();
    const Ql = frameQ(this.Ql, al, bl).multiply(K[nl + sd]);
    b[nu + sd].quaternion.copy(_q1.copy(Qp).invert().multiply(Qu));
    b[nl + sd].quaternion.copy(_q1.copy(Qu).invert().multiply(Ql));
    if (leg) {
      // the foot: toes along the shin (pointed) .. flat (toe 0 = bind, 1 = pointed)
      const f = _f.copy(al).multiplyScalar(L.toe).addScaledVector(bl, 1 - L.toe).normalize();
      const fb = _g.copy(al).multiplyScalar(-1).addScaledVector(f, al.dot(f)).normalize();
      const Qf = frameQ(this.Qf, f, fb.lengthSq() > 1e-6 ? fb : bl).multiply(K['foot' + sd]);
      b['foot' + sd].quaternion.copy(_q1.copy(Ql).invert().multiply(Qf));
    } else b[ne + sd].quaternion.copy(lq[ne + sd]);
  }
  /** arm `sd` reaching world point L.hand: the shoulder where the trunk now puts it, the elbow out toward L.pole; the
   *  upper arm and forearm directions back in the body frame (D: the chest's rotation from bind, rig space) */
  _ik(sd, L, D) {
    const b = this.b, up = b['upperarm' + sd], fo = b['forearm' + sd], ha = b['hand' + sd], arm = b.hips.parent;
    up.updateWorldMatrix(true, false);
    const S = _ikS.setFromMatrixPosition(up.matrixWorld), sc = _ikV.setFromMatrixScale(up.matrixWorld);
    const s = (sc.x + sc.y + sc.z) / 3, la = fo.position.length() * s, lb = ha.position.length() * s * 1.12;   // (1.12: the grip is in the palm, past the wrist)
    const Qa = arm ? arm.getWorldQuaternion(_ikQ) : _ikQ.identity();
    const n = _ikN.copy(L.hand).sub(S);
    let d = n.length();
    if (d < 1e-4) { n.set(0, -1, 0); d = 1e-4; } else n.divideScalar(d);
    d = Math.max(Math.abs(la - lb) + 1e-3, Math.min((la + lb) * 0.999, d));
    // the bend: the pole (body frame -> rig -> world) square to the reach
    const p = _ikP.copy(L.pole).applyQuaternion(D).applyQuaternion(Qa);
    p.addScaledVector(n, -p.dot(n));
    if (p.lengthSq() < 1e-8) p.set(0, -1, 0).addScaledVector(n, -n.y);
    p.normalize();
    const ca = Math.max(-1, Math.min(1, (la * la + d * d - lb * lb) / (2 * la * d))), sa = Math.sqrt(1 - ca * ca);
    const E = _ikE.copy(S).addScaledVector(n, la * ca).addScaledVector(p, la * sa);
    const inv = _ikQ2.copy(Qa).multiply(D).invert();
    const O = this._ikOut || (this._ikOut = { up: new THREE.Vector3(), lo: new THREE.Vector3(), pole: new THREE.Vector3() });
    O.up.copy(E).sub(S).applyQuaternion(inv);
    O.lo.copy(S).addScaledVector(n, d).sub(E).applyQuaternion(inv);
    O.pole.copy(L.pole);
    return O;
  }
  /** the bind pose back, once (bones a clip has no track for would otherwise keep the last water pose) */
  release() {
    if (!this.ok || !this.dirty) return;
    for (const n of NAMES) this.b[n].quaternion.copy(this.lq[n]);
    this.b.hips.position.copy(this.hipBind);
    this.dirty = false;
  }
}

// ------------------------------------------------------------------ the poses
const TAU = Math.PI * 2;
const set = (v, x, y, z) => v.set(x, y, z);
function trunk(P, tilt, hipY) {
  P.tilt = tilt; P.roll = 0; P.yaw = 0; P.hipY = hipY;
  set(P.spine, 0, 0, 0); set(P.chest, 0, 0, 0); set(P.neck, 0, 0, 0); set(P.head, 0, 0, 0);
}
/** front crawl: c the stroke count so far (cycles of both arms; the caller paces it), k 0..1 effort; face down */
export function freestyle(P, c, k = 1) {
  const ph = c * TAU;
  trunk(P, 1.36, 0.95);
  P.roll = Math.sin(ph) * 0.38;                        // the body rolls onto each side as that arm pulls
  set(P.head, -0.55 + 0.1 * Math.sin(ph), Math.max(0, Math.sin(ph + 0.6)) * 0.9, 0);   // chin up, a breath every other stroke
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, A = P.arm[i];
    let a = ((ph + (i ? Math.PI : 0)) % TAU + TAU) % TAU;   // 0 overhead (forward), PI along the body
    // pull (under the body, 0..PI) takes 60% of the cycle, the recovery over the back 40%
    const u = a / TAU, phi = u < 0.6 ? (u / 0.6) * Math.PI : Math.PI + ((u - 0.6) / 0.4) * Math.PI;
    if (phi <= Math.PI) {
      set(A.up, sx * 0.22, Math.cos(phi), Math.sin(phi) * 1.05);
      set(A.lo, sx * 0.1, Math.cos(phi + 0.45), Math.sin(phi + 0.45) * 1.1);   // the forearm a touch ahead: the catch
      set(A.pole, sx * 0.6, 0, -1);
    } else {
      set(A.up, sx * 0.55, Math.cos(phi), Math.sin(phi) * 0.9);                // out over the back, elbow high
      set(A.lo, sx * 0.25, Math.cos(phi) * 0.4 + 0.5, 0.6);                    // the hand hangs down to the water
      set(A.pole, sx * 0.4, 0.2, -1);
    }
  }
  for (let i = 0; i < 2; i++) {
    const L = P.leg[i], s = Math.sin(ph * 2 + (i ? Math.PI : 0));
    set(L.up, (i ? -1 : 1) * 0.06, -1, 0.16 * s);
    set(L.lo, (i ? -1 : 1) * 0.04, -1, 0.16 * s - 0.22 - 0.12 * Math.max(0, -s));
    set(L.pole, 0, 0, 1); L.toe = 0.9;
  }
}
/** treading water: upright, sculling hands, an eggbeater kick */
export function tread(P, t) {
  const w = t * 3.2;
  trunk(P, 0.12 + 0.04 * Math.sin(w), 0.95);
  set(P.head, -0.08, 0, 0);
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, A = P.arm[i], s = Math.sin(w + (i ? 0.4 : 0));
    set(A.up, sx * 0.75, -0.5, 0.42);
    set(A.lo, sx * (0.35 + 0.45 * s), -0.15, 0.85 - 0.3 * Math.abs(s));
    set(A.pole, sx * 0.3, -0.2, -1);
  }
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, L = P.leg[i], c = Math.cos(w * 1.2 + (i ? Math.PI : 0)), s = Math.sin(w * 1.2 + (i ? Math.PI : 0));
    set(L.up, sx * 0.3, -0.75, 0.55);
    set(L.lo, sx * (0.25 + 0.35 * c), -0.95, -0.05 + 0.3 * s);
    set(L.pole, sx * 0.4, 0, 1); L.toe = 0.5;
  }
}
/** climbing out up a bank: k 0..1 (reach up, pull, knee up, stand) */
export function climb(P, k) {
  const pull = Math.min(1, k / 0.55), knee = Math.max(0, (k - 0.45) / 0.55);
  trunk(P, 0.15 + 0.55 * Math.sin(Math.PI * Math.min(1, k * 1.1)), 0.95);
  set(P.head, -0.25 * (1 - knee), 0, 0);
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, A = P.arm[i];
    set(A.up, sx * 0.25, 1 - 1.6 * pull, 0.55 + 0.2 * pull);
    set(A.lo, sx * 0.1, 1 - 2.0 * pull, 0.6);
    set(A.pole, sx * 0.3, 0, -1);
  }
  for (let i = 0; i < 2; i++) {
    const L = P.leg[i], up = i === 0 ? knee : Math.max(0, knee - 0.25) / 0.75;
    set(L.up, (i ? -1 : 1) * 0.08, -1 + 1.1 * Math.sin(Math.PI * up), 0.9 * Math.sin(Math.PI * up));
    set(L.lo, (i ? -1 : 1) * 0.05, -1, -0.1);
    set(L.pole, 0, 0, 1); L.toe = 0.3;
  }
}
/** astride a jet ski: steer -1..1 (+ = left), k: crouch 0..1 (speed); bob: the hull's pitch already on the root */
export function jetski(P, steer, k) {
  trunk(P, 0.28 + 0.12 * k, 0.95);
  P.roll = steer * 0.18; P.yaw = steer * 0.12;
  set(P.head, -0.2 - 0.1 * k, steer * 0.25, 0);
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, A = P.arm[i], reach = 1 + steer * sx * 0.25;   // the inside arm bends, the outside one reaches
    set(A.up, sx * 0.32, -0.5, 0.75 * reach);
    set(A.lo, -sx * 0.18, -0.15, 1);
    set(A.pole, sx * 0.9, -0.3, -0.5);
  }
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, L = P.leg[i];
    set(L.up, sx * 0.42, -0.32, 0.85);
    set(L.lo, sx * 0.12, -1, -0.32);
    set(L.pole, sx * 0.3, 0, 1); L.toe = 0.15;
  }
}
/** taken by a shark: flailing, thrown about (t: clock) */
export function thrash(P, t) {
  const w = t * 9;
  trunk(P, 0.35 + 0.3 * Math.sin(w * 0.7), 0.95);
  P.roll = Math.sin(w * 0.9) * 0.6;
  set(P.head, -0.5, Math.sin(w * 1.3) * 0.5, 0);
  for (let i = 0; i < 2; i++) {
    const sx = i ? -1 : 1, A = P.arm[i], s = Math.sin(w + i * 2.1), c = Math.cos(w * 1.1 + i);
    set(A.up, sx * (0.5 + 0.4 * c), 0.6 * s, 0.6);
    set(A.lo, sx * 0.3, 0.8 * c, 0.7);
    set(A.pole, sx * 0.4, 0, -1);
  }
  for (let i = 0; i < 2; i++) {
    const L = P.leg[i], s = Math.sin(w * 1.4 + i * Math.PI);
    set(L.up, (i ? -1 : 1) * 0.2, -0.8, 0.4 * s);
    set(L.lo, (i ? -1 : 1) * 0.1, -1, -0.4);
    set(L.pole, 0, 0, 1); L.toe = 0.5;
  }
}
/** face down, arms out, still (out of it) */
export function floatDead(P, t) {
  trunk(P, 1.45, 0.95);
  P.roll = Math.sin(t * 0.8) * 0.05;
  set(P.head, 0.1, 0.3, 0);
  for (let i = 0; i < 2; i++) { const sx = i ? -1 : 1, A = P.arm[i]; set(A.up, sx * 0.9, 0.45, 0.25); set(A.lo, sx * 0.8, 0.5, 0.45); set(A.pole, 0, 0, -1); }
  for (let i = 0; i < 2; i++) { const L = P.leg[i]; set(L.up, (i ? -1 : 1) * 0.25, -1, 0.1); set(L.lo, (i ? -1 : 1) * 0.25, -1, -0.2); set(L.pole, 0, 0, 1); L.toe = 0.8; }
}
