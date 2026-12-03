// Sitting on a bicycle / e-bike: hips on the saddle, hands on the grips, feet on the pedals - and, stopped, off the
// saddle a little with one foot down on the ground. For the AI riders (the delivery riders' e-bikes, src/delivery.js;
// the street kids' fat e-bikes, src/streetlife/riders.js) and you on a taken e-bike (main.js).
//
// The baked 'Ride' clip is the Lime rider's: standing on the deck. On a bike it stood the rider up on the pedals, the
// hips ~15 cm over the saddle, and the hands at one fixed place - on the bars only for a body of scale 1; a short
// rider's hung below and behind them, a tall one's reached over them (the owner's "not riding the bicycle very well",
// 2026-10-19). Every bike rider is now posed with two-bone IK on top of the clip, once per pose of the rig (the pose
// budget, src/people.js POSE: Human.afterPose runs straight after the mixer), from where the saddle, grips and pedals
// are on that bike, pedalling while moving (the cranks turn in the bike's own vertex shader: crankMaterial below, no
// extra draw) and, stopped, a foot down. The GPU crowd (src/crowd, beyond ~40 m) still draws the baked Ride clip on
// level cranks: there the 15 cm doesn't show. Each bike is sized to its rider (k = 1 within 0.8-1.15 of body scale).
//
// Frames: a bike is built facing +z, +x its rider's left, origin on the ground (the tyre contact). The rider's root is
// at fit.off on the bike (its 'seat' point: delivery SEAT_Y, kids EBIKE.seatY) and their body group shares the bike's
// lean, so a bike point q is at k * (q - off) in the body group (k: the bike's scale / the body's), and at that / the
// build's scale (the rig root's, src/people.js _shape) in rig space.
import * as THREE from '../vendor/three/three.module.js';

const ANK = 0.085;                                    // the ankle above the sole (rest pose)
const BALL = 0.12;                                    // the ball of the foot ahead of the ankle
const GRIP = { d: 0.068, n: 0.03, pitch: 0.5 };       // grip centre from the wrist; the open hand hooked over the bar (src/limeride.js GRIP_OPEN)

// Where things are on each bike (bike frame, metres, at the bike's scale 1) and how the rider sits on it. hip: the hips
// bone (the pelvis, ~8 cm over the sit bones) riding / stopped; pitch: the torso's forward lean riding / stopped;
// bb: the bottom bracket (crank axle) [y, z], crank: the crank length, pedalX: the pedals' centres out from the middle,
// pedalTop: their top face over the spindle (the left crank points forward at crank angle 0); grip: the left grip
// centre (the right: x mirrored); foot: where the foot that goes down stands, relative to the tyre contact, upright in the world (x: - = the right side); lean: how far
// the bike tips toward that foot when stopped (+ = its top to the right).
export const BIKE_FITS = {
  // the delivery e-bike (src/delivery.js bikeGeo): saddle top 0.94 at z -0.12 (a body of scale 1's saddle height:
  // the leg just short of straight at the bottom of the stroke), grips +-0.345 / 1.275 / 0.545, bottom bracket 0.23 up.
  // Stopped: as the kids sit (the owner's rule, map fault f0040): still on the saddle, slid to the right, the bike tipped
  // onto the right foot. (Forward off the saddle standing over the frame, as it was, read as a rider hovering beside it.)
  delivery: {
    off: [0, 0.24, 0], hip: [0, 1.02, -0.15], hipStop: [-0.06, 0.99, -0.14], pitch: 0.42, pitchStop: 0.3,
    bb: [0.23, 0.04], crank: 0.18, pedalX: 0.13, pedalTop: 0.007, grip: [0.345, 1.275, 0.545], foot: [-0.4, 0.0], lean: 0.24,
  },
  // the kids' fat e-bike (src/streetlife/vehicles.js buildEbike): low saddle (top 0.93 at z -0.22), high top tube,
  // grips +-0.3 / 1.365 / 0.478, bottom bracket 0.30 up. Stopped: still on the saddle, slid to the right, the bike tipped
  // onto the right foot (the top tube is too high to stand over).
  kid: {
    off: [0, 0.30, 0], hip: [0, 1.015, -0.23], hipStop: [-0.06, 0.985, -0.22], pitch: 0.5, pitchStop: 0.35,
    bb: [0.30, 0.04], crank: 0.18, pedalX: 0.13, pedalTop: 0.002, grip: [0.3, 1.365, 0.478], foot: [-0.4, 0.0], lean: 0.24,
  },
};

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const BN = ['hips', 'spine', 'chest', 'neck', 'head', 'upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
const SIDES = ['L', 'R'];
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _q4 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _fm = new THREE.Matrix4(), _fc = new THREE.Vector3(), _e = new THREE.Euler();
function frameQ(q, a, b) { _fc.crossVectors(a, b); _fm.makeBasis(a, b, _fc); return q.setFromRotationMatrix(_fm); }

// the IK of one rig (kept on it: a rig handed to someone else by the crowd's pool keeps working - same skeleton)
class SeatIK {
  constructor(G) {
    this.ok = false;
    const b = this.b = {};
    for (const n of BN) { const o = G.root.getObjectByName(n); if (!o || !o.isBone) return; b[n] = o; }
    let sk = null; G.root.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
    if (!sk) return;
    const rq = {}, rp = {}, p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4();
    sk.bones.forEach((bone, i) => { m.copy(sk.boneInverses[i]).invert().decompose(p, q, s); rq[bone.name] = q.clone(); rp[bone.name] = p.clone(); });
    for (const n of BN) if (!rq[n]) return;
    this.len = { thigh: rp.thighL.distanceTo(rp.shinL), shin: rp.shinL.distanceTo(rp.footL), upper: rp.upperarmL.distanceTo(rp.forearmL), fore: rp.forearmL.distanceTo(rp.handL) };
    // K = frame(a0, b0)^-1 * rest: a segment posed with axis a and bend side b is frame(a, b) * K (as src/limeride.js)
    const K = (n, a0, b0) => frameQ(new THREE.Quaternion(), a0, b0).invert().multiply(rq[n]);
    const Yof = n => new THREE.Vector3(0, 1, 0).applyQuaternion(rq[n]);
    const down = new THREE.Vector3(0, -1, 0), fwd = new THREE.Vector3(0, 0, 1), back = new THREE.Vector3(0, 0, -1), up = new THREE.Vector3(0, 1, 0);
    this.K = {};
    for (const sd of SIDES) {
      this.K['thigh' + sd] = K('thigh' + sd, down, fwd);
      this.K['shin' + sd] = K('shin' + sd, down, fwd);
      this.K['foot' + sd] = K('foot' + sd, fwd, up);
      const ax = Yof('upperarm' + sd);
      this.K['upperarm' + sd] = K('upperarm' + sd, ax, back);
      this.K['forearm' + sd] = K('forearm' + sd, ax, back);
      const palm = new THREE.Vector3(sd === 'L' ? ax.y : -ax.y, -Math.abs(ax.x), 0).normalize();
      this.K['hand' + sd] = K('hand' + sd, Yof('hand' + sd), palm);
    }
    this.Qh = new THREE.Quaternion(); this.Ph = new THREE.Vector3(); this.Qs = new THREE.Quaternion(); this.Ps = new THREE.Vector3();
    this.Qc = new THREE.Quaternion(); this.Pc = new THREE.Vector3();
    this.tq = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
    this.jt = new THREE.Vector3(); this.el = new THREE.Vector3(); this.wr = new THREE.Vector3(); this.fd = new THREE.Vector3(); this.pn = new THREE.Vector3(); this.pole = new THREE.Vector3();
    this.hipP = new THREE.Vector3();
    this.foot = [{ p: new THREE.Vector3(), f: new THREE.Vector3(), n: new THREE.Vector3() }, { p: new THREE.Vector3(), f: new THREE.Vector3(), n: new THREE.Vector3() }];
    this.hand = [{ g: new THREE.Vector3(), ax: new THREE.Vector3(1, 0, 0) }, { g: new THREE.Vector3(), ax: new THREE.Vector3(1, 0, 0) }];
    this.miss = 0; this.err = { footL: 0, footR: 0, handL: 0, handR: 0 }; this.pitch = [0, 0];
    this.ok = true;
  }
  solve2(A, T, l1, l2, pole, K1, K2, q1, q2, mid) {
    _v1.subVectors(T, A);
    let d = _v1.length();
    const u = _v2.copy(_v1).multiplyScalar(1 / Math.max(d, 1e-6));
    const d0 = d;
    d = clamp(d, Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.9995);
    this.miss = d0 - d;
    const p = _v3.copy(pole).addScaledVector(u, -pole.dot(u));
    if (p.lengthSq() < 1e-8) p.set(0, 0, 1).addScaledVector(u, -u.z);
    p.normalize();
    const ca = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
    mid.copy(A).addScaledVector(u, ca * l1).addScaledVector(p, sa * l1);
    const a1 = _v4.subVectors(mid, A).normalize();
    const b1 = _v1.copy(p).addScaledVector(a1, -p.dot(a1)).normalize();
    frameQ(q1, a1, b1).multiply(K1);
    const a2 = _v4.copy(A).addScaledVector(u, d).sub(mid).normalize();
    const b2 = _v1.copy(p).addScaledVector(a2, -p.dot(a2)).normalize();
    frameQ(q2, a2, b2).multiply(K2);
  }
  leg(i) {
    const sd = SIDES[i], F = this.foot[i], b = this.b, K = this.K, th = b['thigh' + sd], sh = b['shin' + sd], ft = b['foot' + sd], [qT, qS, qF] = this.tq;
    const hip = this.jt.copy(th.position).applyQuaternion(this.Qh).add(this.Ph);
    const pole = this.pole.copy(F.f).addScaledVector(F.n, 0.15);
    pole.x += i ? -0.12 : 0.12;                                                  // (knees a touch out)
    this.solve2(hip, F.p, this.len.thigh, this.len.shin, pole, K['thigh' + sd], K['shin' + sd], qT, qS, this.el);
    this.err['foot' + sd] = this.miss;
    frameQ(qF, F.f, F.n).multiply(K['foot' + sd]);
    th.quaternion.copy(_q1.copy(this.Qh).invert().multiply(qT));
    sh.quaternion.copy(_q1.copy(qT).invert().multiply(qS));
    ft.quaternion.copy(_q1.copy(qS).invert().multiply(qF));
  }
  handFrame(H, dir) {
    const fd = this.fd.copy(dir).addScaledVector(H.ax, -dir.dot(H.ax)).normalize();
    fd.applyQuaternion(_q4.setFromAxisAngle(H.ax, GRIP.pitch));
    const pn = this.pn.crossVectors(H.ax, fd).normalize();
    if (pn.y > 0) pn.negate();
    this.wr.copy(H.g).addScaledVector(fd, -GRIP.d).addScaledVector(pn, -GRIP.n);
  }
  arm(i) {
    const sd = SIDES[i], H = this.hand[i], b = this.b, K = this.K, ua = b['upperarm' + sd], fa = b['forearm' + sd], hd = b['hand' + sd], [qU, qF, qH] = this.tq;
    const sh = this.jt.copy(ua.position).applyQuaternion(this.Qc).add(this.Pc);
    const pole = this.pole.set(sd === 'L' ? 0.62 : -0.62, -0.38, -0.68);        // elbows out, down and back
    this.handFrame(H, _v4.subVectors(H.g, sh));
    this.solve2(sh, this.wr, this.len.upper, this.len.fore, pole, K['upperarm' + sd], K['forearm' + sd], qU, qF, this.el);
    this.handFrame(H, _v4.subVectors(this.wr, this.el));
    this.solve2(sh, this.wr, this.len.upper, this.len.fore, pole, K['upperarm' + sd], K['forearm' + sd], qU, qF, this.el);
    this.err['hand' + sd] = this.miss;
    frameQ(qH, this.fd, this.pn).multiply(K['hand' + sd]);
    const l3 = _q1.copy(qF).invert().multiply(qH);                               // the wrist twist shared with the forearm
    const half = _q2.set(0, l3.y, 0, l3.w).normalize();
    _qi.identity().slerp(half, 0.5);
    qF.multiply(_qi);
    l3.premultiply(_q3.copy(_qi).invert());
    ua.quaternion.copy(_q2.copy(this.Qc).invert().multiply(qU));
    fa.quaternion.copy(_q2.copy(qU).invert().multiply(qF));
    hd.quaternion.copy(l3);
  }
  // the ankle over pedal i (0 left, 1 right) at crank angle a (the left crank's; the right is half a turn on), rig
  // space, into out: the ball of the foot on the pedal. The foot pitches toes-down through the bottom of the stroke
  // (ankling: ~23 deg at the bottom, the heel a touch down over the top), the ankle with it; its pitch in this.pitch[i]
  pedal(out, i, S, rs, a = S.crank) {
    const fit = S.fit, L = fit.crank, ca = a + (i ? Math.PI : 0), sa = Math.sin(ca);
    const ph = this.pitch[i] = fit.throttle ? 0.06 : 0.15 + 0.25 * sa, cp = Math.cos(ph), sp = Math.sin(ph);   // (a throttle bike: the foot rests flat, toes a touch down)
    return this.toRig(out, i ? -fit.pedalX : fit.pedalX, fit.bb[0] - L * sa + fit.pedalTop + ANK * cp + BALL * sp, fit.bb[1] + L * Math.cos(ca) + ANK * sp - BALL * cp, S, rs);
  }
  // bike point (x, y, z) (bike frame) -> rig space, into out
  toRig(out, x, y, z, S, rs) {
    const o = S.fit.off, k = S.k;
    return out.set(k * (x - o[0]) / rs.x, k * (y - o[1]) / rs.y, k * (z - o[2]) / rs.z);
  }
  pose(h, S) {
    const b = this.b, fit = S.fit, rs = h._glb.root.scale;
    const w = sstep(S.stop), sway = 0.006 * Math.sin(S.t * 1.3) + 0.003 * Math.sin(S.t * 3.1 + 1);
    // hips: on the saddle riding, forward / to the side and down when stopped
    const H0 = fit.hip, H1 = fit.hipStop;
    // a wheelie (src/wheelie.js; S.wheelie 0..1, S.wheelieA the bike's pitch up): the hips slide back on the saddle and
    // the torso sits up - the grips' reach below then straightens the arms; the head tips forward to keep the road in view
    const wl = S.wheelie || 0, wa = S.wheelieA || 0;
    this.toRig(this.hipP, H0[0] + (H1[0] - H0[0]) * w + sway, H0[1] + (H1[1] - H0[1]) * w, H0[2] + (H1[2] - H0[2]) * w - 0.07 * wl, S, rs);
    const pitch = fit.pitch + (fit.pitchStop - fit.pitch) * w - 0.3 * wl;
    const lean = S.lean || 0;
    // a body too small for the bike (its scale clamped, src/delivery.js fitBike) reaches the pedals by sitting lower:
    // the hips come down until each pedal at the bottom of its stroke is within ~96% of the leg's length (the same all
    // the way round: the hips don't bob; the thigh joints 4 cm below and 10 cm out from the hips bone, as at rest)
    {
      const reach = (this.len.thigh + this.len.shin) * 0.96;
      let drop = 0;
      for (let i = 0; i < 2; i++) {
        this.pedal(_v1, i, S, rs, i ? -Math.PI / 2 : Math.PI / 2);         // (each foot at the bottom of its stroke)
        const dx = _v1.x - (this.hipP.x + (i ? -0.1 : 0.1)), dz = _v1.z - this.hipP.z, dy = this.hipP.y - 0.04 - _v1.y;
        const need = reach * reach - dx * dx - dz * dz;
        if (need > 0 && dy > Math.sqrt(need)) drop = Math.max(drop, dy - Math.sqrt(need));
      }
      this.hipP.y -= drop * (1 - w);
    }
    // the torso stays nearer upright than the bike leans (in a turn a little; stopped on one foot, mostly)
    const roll = -lean * (0.25 + 0.45 * w);
    b.hips.position.copy(this.hipP);
    // the grips (rig space); a body with short arms for the bike leans further forward until its hands reach them
    const gp = fit.grip;
    this.toRig(this.hand[0].g, gp[0], gp[1], gp[2], S, rs);
    this.toRig(this.hand[1].g, -gp[0], gp[1], gp[2], S, rs);
    const armR = (this.len.upper + this.len.fore) * 0.97 + GRIP.d;
    let p = pitch;
    for (let it = 0; it < 5; it++) {
      this.torso(p, roll, sway);
      const sh = this.jt.copy(b.upperarmL.position).applyQuaternion(this.Qc).add(this.Pc);
      const over = sh.distanceTo(this.hand[0].g) - armR;
      if (over <= 0.005 || p > pitch + 0.45) break;
      p += Math.min(0.15, over * 1.6);
    }
    // head up, eyes on the road (against the torso's pitch and roll)
    const tilt = lean + roll;                                                    // (the chest's roll in the world)
    b.neck.quaternion.setFromEuler(_e.set(-0.42 * p + 0.05 + 0.45 * wa, 0, -0.4 * tilt, 'XYZ'));
    b.head.quaternion.setFromEuler(_e.set(-0.5 * p + 0.08 + 0.4 * wa, 0.04 * Math.sin(S.t * 0.4), -0.45 * tilt, 'XYZ'));
    // feet: on the pedals (ball of the foot on it, toes a touch out); stopped, the right foot down on the ground
    for (let i = 0; i < 2; i++) {
      const F = this.foot[i], out = i ? -1 : 1;
      this.pedal(F.p, i, S, rs);
      F.f.set(out * 0.1, -Math.sin(this.pitch[i]), Math.cos(this.pitch[i])).normalize();
      F.n.set(0, Math.cos(this.pitch[i]), Math.sin(this.pitch[i]));
      if (i === 1 && w > 0) {
        // where it stands (upright in the world, beside the bike) -> bike frame: undo the bike's lean
        const fx = fit.foot[0], fz = fit.foot[1], c = Math.cos(lean), s = Math.sin(lean);
        const gx = fx * c + ANK * s, gy = -fx * s + ANK * c;
        this.toRig(_v1, gx, gy, fz, S, rs);
        const lift = 0.08 * Math.sin(Math.PI * w);                               // (stepped off the pedal, not slid)
        F.p.lerp(_v1, w); F.p.y += lift;
        F.n.set(s, c, 0).lerp(_v2.set(0, 1, 0), 1 - w).normalize();
        F.f.set(-0.15, 0, 1).normalize();
      }
      F.f.addScaledVector(F.n, -F.f.dot(F.n)).normalize();
      this.leg(i);
    }
    // hands on the grips
    for (let i = 0; i < 2; i++) { this.hand[i].ax.set(1, 0, 0); this.arm(i); }
  }
  // hips, spine and chest pitched forward by `pitch` in all (most of it at the hips), rolled by `roll`; the chest's
  // frame (rig space) for the arms after
  torso(pitch, roll, sway) {
    const b = this.b;
    b.hips.quaternion.setFromEuler(_e.set(pitch * 0.55, 0, roll * 0.5, 'XYZ'));
    b.spine.quaternion.setFromEuler(_e.set(pitch * 0.27, 0, roll * 0.3 + sway * 2, 'XYZ'));
    b.chest.quaternion.setFromEuler(_e.set(pitch * 0.18, 0, roll * 0.2, 'XYZ'));
    const Qh = this.Qh.copy(b.hips.quaternion), Ph = this.Ph.copy(b.hips.position);
    const Qs = this.Qs.copy(Qh).multiply(b.spine.quaternion), Ps = this.Ps.copy(b.spine.position).applyQuaternion(Qh).add(Ph);
    this.Qc.copy(Qs).multiply(b.chest.quaternion); this.Pc.copy(b.chest.position).applyQuaternion(Qs).add(Ps);
  }
}

/** the afterPose hook (src/people.js Human.afterPose): poses a seated rider (h.seat, pose 'ride') on the rig just posed */
export function seatPose(h) {
  const S = h.seat, G = h._glb;
  if (!S || !G || h._pose !== 'ride' || h.rag) return;
  let ik = G._seatIK;
  if (ik === undefined) { ik = new SeatIK(G); G._seatIK = ik = ik.ok ? ik : null; }
  if (ik) { ik.pose(h, S); S.err = ik.err; S.posed = S.crank; }
}

/** a seat state for a rider (kept by its owner, updated each frame: stop 0..1, lean, t) on a bike of fit `fit` */
// (posed: the crank angle the feet were last posed at - between poses of a rig on a reduced pose rate the bike's cranks
//  are drawn there, so they never run ahead of the feet)
export function seatState(fit) { return { fit, k: 1, lean: 0, stop: 0, t: Math.random() * 10, crank: 0, posed: 0, err: null, wheelie: 0, wheelieA: 0 }; }

/**
 * Sit h on a bike this frame (call before h.update(dt, 0, 'ride')): S its seat state, k the bike's scale / the body's,
 * lean the bike's lean, v its speed (stopped below ~0.5 m/s: a foot goes down), dt the frame time.
 */
export function seatOn(h, S, k, lean, v, dt) {
  h.seat = S; h.afterPose = seatPose;
  S.k = k; S.lean = lean; S.t += dt;
  const want = v < 0.45 ? 1 : 0;
  S.stop = want > S.stop ? Math.min(1, S.stop + dt * 1.8) : Math.max(0, S.stop - dt * 3);
  // pedalling (pedal-assist e-bikes: you pedal for the motor to help) at ~70 rpm at 20 km/h; the cranks turn with it
  // (crankMaterial). Drawn by the GPU crowd (no rig: the Ride clip's level feet), the cranks stay level.
  // A throttle e-bike (the modelled delivery and kids' bikes, src/ebike_models.js fit.throttle) is not pedalled: the
  // cranks ease to level and stay there, the feet resting on them (2026-10-25, the owner: "don't make me pedal").
  if (!h._glb) S.crank = S.posed = 0;
  else if (S.fit && S.fit.throttle) { const level = Math.round(S.crank / (Math.PI * 2)) * Math.PI * 2; S.crank += (level - S.crank) * Math.min(1, dt * 6); }
  else if (v > 1 && S.stop < 0.5) { S.crank += Math.min(v, 9) * dt * 1.25; if (S.crank > 100) S.crank -= Math.PI * 20; }
}

// ---------------------------------------------------------------- turning cranks
// The cranks and pedals are part of each bike's one mesh (no extra draw): its geometry marks them (attribute 'crank':
// 1 = the crank arms and chainring, turning about the bottom bracket; 2 = a pedal, carried round level) and the vertex
// shader turns them by the crank angle - a uniform per material (uCrank: the delivery bikes each have their own
// material, sharing one program) or per instance (aCrank: the street kids' instanced fleet). Every geometry drawn with
// a patched material has the 'crank' attribute (zeros where nothing turns), so it never reads a stale default.
/** mark the parts of a merged bike geometry's sources: parts[i] gets crank = marks[i] (0 elsewhere) */
export function markCranks(parts, marks) {
  for (let i = 0; i < parts.length; i++) {
    const g = parts[i], n = g.attributes.position.count, m = marks.get(i) || 0;
    g.setAttribute('crank', new THREE.BufferAttribute(new Float32Array(n).fill(m), 1));
  }
  return parts;
}
/** a geometry with nothing that turns (a kickstand drawn with a crank material) */
export function noCranks(g) { if (!g.attributes.crank) g.setAttribute('crank', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1)); return g; }
/** patch material `mat` (in place) to turn the marked cranks about the bottom bracket (bbY, bbZ), crank length L.
 *  instanced: the angle from the per-instance attribute aCrank, else from mat.userData.uCrank.value. The bike's
 *  numbers are uniforms, so the delivery bikes and the kids' bikes you take share one program (the warm-up builds it:
 *  delivery.js warm). */
export function crankMaterial(mat, bbY, bbZ, L, instanced = false) {
  const u = mat.userData.uCrank = { value: 0 }, bb = { value: new THREE.Vector3(bbY, bbZ, L) };
  mat.onBeforeCompile = sh => {
    if (!instanced) sh.uniforms.uCrank = u;
    sh.uniforms.uCrankBB = bb;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float crank;
uniform vec3 uCrankBB;
${instanced ? 'attribute float aCrank;' : 'uniform float uCrank;'}
vec3 crankRot(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
float crankA = ${instanced ? 'aCrank' : 'uCrank'};
if (crank > 0.5 && crank < 1.5) objectNormal = crankRot(objectNormal, crankA);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
if (crank > 0.5) {
  vec3 bb = vec3(0.0, uCrankBB.x, uCrankBB.y);
  if (crank < 1.5) transformed = bb + crankRot(transformed - bb, crankA);
  else { vec3 sp = vec3(transformed.x, bb.y, bb.z + (transformed.x > 0.0 ? uCrankBB.z : -uCrankBB.z)); transformed += bb + crankRot(sp - bb, crankA) - sp; }
}`);
  };
  mat.customProgramCacheKey = () => (instanced ? 'crankI' : 'crank');
  return mat;
}
// ---------------------------------------------------------------- the modelled e-bikes (src/ebike_models.js)
// One mesh, one material each; the 'crank' marks also carry 3 = the front wheel and 4 = the rear wheel, turned about
// their axles by the wheel angle (uWheel, or aWheel per instance: radians rolled, = distance / wheelR). The atlas alpha
// is the paint mask: 1 where the frame takes the bike's colour (material.color, or the instance colour), 0.5 on the
// rest (drawn as the atlas has it), 0 where the spoke discs are see-through (discarded). Back faces are darkened: the
// decimated shells have gaps, and an inside-out tube read as a bright hole.
/** patch `mat` (a MeshStandardMaterial with the model's maps, in place) for a modelled e-bike M (EBIKE_MODELS[kind]) */
export function bikeMaterial(mat, M, instanced = false) {
  crankMaterial(mat, M.bb[0], M.bb[1], M.crank, instanced);
  const u = mat.userData.uWheel = { value: 0 }, ax = { value: new THREE.Vector4(M.wheelR, M.frontZ, M.wheelR, M.rearZ) };
  const crankCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = sh => {
    crankCompile(sh);
    if (!instanced) sh.uniforms.uWheel = u;
    sh.uniforms.uWheelAx = ax;
    sh.vertexShader = sh.vertexShader
      .replace('vec3 crankRot(vec3 p, float a)', `uniform vec4 uWheelAx;
${instanced ? 'attribute float aWheel;' : 'uniform float uWheel;'}
vec3 crankRot(vec3 p, float a)`)
      .replace('if (crank > 0.5 && crank < 1.5) objectNormal = crankRot(objectNormal, crankA);', `if ((crank > 0.5 && crank < 1.5) || crank > 2.5) objectNormal = crankRot(objectNormal, crank > 2.5 ? ${instanced ? 'aWheel' : 'uWheel'} : crankA);`)
      .replace('if (crank > 0.5) {\n  vec3 bb', `if (crank > 2.5) {
  vec3 axle = crank < 3.5 ? vec3(0.0, uWheelAx.x, uWheelAx.y) : vec3(0.0, uWheelAx.z, uWheelAx.w);
  transformed = axle + crankRot(transformed - axle, ${instanced ? 'aWheel' : 'uWheel'});
} else if (crank > 0.5) {
  vec3 bb`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <map_fragment>', `float paintMask = 0.0;
#ifdef USE_MAP
vec4 bikeTexel = texture2D(map, vMapUv);
if (bikeTexel.a < 0.25) discard;
paintMask = clamp((bikeTexel.a - 0.5) * 2.0, 0.0, 1.0);
diffuseColor.rgb = mix(bikeTexel.rgb, diffuseColor.rgb * bikeTexel.rgb, paintMask);
#endif
if (!gl_FrontFacing) diffuseColor.rgb *= 0.3;`)
      .replace('#include <color_fragment>', `#if defined(USE_COLOR_ALPHA) || defined(USE_COLOR)
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vColor.rgb, paintMask);
#endif`);
  };
  mat.customProgramCacheKey = () => (instanced ? 'bikeI' : 'bike');
  return mat;
}
/** a material for a modelled e-bike: its maps, the paint colour `hex` - or, instanced, the instance colour (three.js only
 *  gives the fragment shader vColor with vertexColors on, so the instanced geometry carries a white 'color' attribute) */
export function makeBikeMaterial(model, hex = 0xffffff, instanced = false) {
  const m = new THREE.MeshStandardMaterial({ color: hex, map: model.maps.map, roughnessMap: model.maps.roughnessMap, metalnessMap: model.maps.metalnessMap,
    roughness: 1, metalness: 1, side: THREE.DoubleSide, vertexColors: instanced });
  if (!model.maps.roughnessMap) { m.roughness = 0.55; m.metalness = 0.25; }
  return bikeMaterial(m, model.M, instanced);
}
/** the bike's lean with the stopped rider's weight on the foot down (fit.lean when fully stopped) */
export function stopLean(S, lean) { return lean + (S.fit.lean || 0) * sstep(S.stop); }
/** off the bike (walking, falling, on a Lime): the rig is the clip's again */
export function unseat(h) { if (h.seat) h.seat = null; }
