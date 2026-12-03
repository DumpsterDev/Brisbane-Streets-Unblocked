// The player's weapon poses (src/weapons.js): real clips from the character build (tools/weapon_clips.py, in
// assets/human.glb with the punches), not bones placed by hand. The hands were solved onto the handle when the clips
// were made (the right at the grip point, the left a hand's width below it for the swing), and the held mesh is
// parented to the right hand bone at the grip frame the build wrote into the clip table (moves._weaponGrip), so the
// weapon is in the fist on every frame of every clip.
//
// Which clips: the weapon's table entry (src/weapons_core.js WEAPONS[id].clips: idle / walk the carry, use the move,
// hold / impact / release its timing), so a new weapon brings its own clip names.
//
//   carry   e.g. the bat: BatIdle (rested on the right shoulder) standing, BatWalk (low by the side) on the move -
//           held, looping, upper-body masked over the legs' own gait; no carry clips: the idle's own hanging hand
//   use     the move, e.g. BatSwing: load over the right shoulder (the left hand joins), a level two-handed sweep
//           through the front (impact at MOVES.BatSwing.impact), the body unwinding into the follow-through; Throw:
//           cocked back high, the left arm out at the target, let go at MOVES.Throw.release
//   hold    the button held: the move is played with hold: true, so people.js parks it at MOVES[clip].hold (the
//           wind-up pose) until h.release() when the button goes (s.charging false); a tap plays straight through
//
// No allocations: one scratch vector; nothing runs when no weapon is out.
import * as THREE from '../vendor/three/three.module.js';
import { A } from './assets.js';
import { WEAPONS } from './weapons_core.js';
import { moveInfo } from './people.js';

const _v = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const GRIP_DEFAULT = 0.06;   // mesh origin below the grip point, up the weapon's +Y (WEAPONS[id].gripAt)
const WALK_ON = 0.5, WALK_OFF = 0.3;                                         // m/s: BatWalk above, BatIdle below (hysteresis)

/** the grip frame (hand.R bone space, glTF axes) the build wrote, or null on an old human.glb */
export function weaponGrip() { return A.human?.moves?._weaponGrip || null; }

/**
 * -> { step(h, dt, s), hand, attach(h, mesh, kind), detach(mesh), active }: s = { carry: a WEAPONS id | null,
 * act: 'swing'|'throw'|null, actKind: the weapon of the move, actClip: its clip, actSeq: a count of starts, charging:
 * the button still held, actT, speed };
 * hand = { ok, x, y, z, left } (the grip point in the world, left: the left hand is on the handle too). step returns
 * true while a clip of ours is still playing out.
 */
export function makeWeaponPose() {
  const hand = { ok: false, x: 0, y: 0, z: 0, left: false };
  let carryClip = null, walking = false, seq = 0, actClip = null, held = false, bone = null, boneRoot = null;
  function handBone(h) {
    if (boneRoot !== h.root || !bone) { boneRoot = h.root; bone = h.root.getObjectByName('handR') || null; }
    return bone;
  }
  function attach(h, mesh, kind) {
    const g = weaponGrip(), b = handBone(h);
    if (!g || !b) { mesh.visible = false; return false; }
    if (mesh.parent !== b) { mesh.parent?.remove(mesh); b.add(mesh); }
    mesh.quaternion.fromArray(g.quat);
    const R = WEAPONS[kind]?.gripRot;   // (a thong: held by the heel, the sole out along the fingers, not up the thumb like a handle)
    if (R) { _e.set(R[0], R[1], R[2]); mesh.quaternion.multiply(_q.setFromEuler(_e)); }
    mesh.position.fromArray(g.pos).add(_v.set(0, -(WEAPONS[kind]?.gripAt ?? GRIP_DEFAULT), 0).applyQuaternion(mesh.quaternion));
    mesh.scale.set(1, 1, 1);
    mesh.visible = true;
    return true;
  }
  function detach(mesh) { mesh.visible = false; mesh.parent?.remove(mesh); }
  function play(h, name, o) { return h.move ? h.move(name, o).played : false; }
  function step(h, dt, s) {
    const have = !!h?.move && !!h.glb;
    const C = have && s.carry ? WEAPONS[s.carry]?.clips : null;
    const wantCarry = C && C.idle ? s.carry : null;
    const sp = s.speed || 0;
    if (wantCarry) walking = walking ? sp > WALK_OFF : sp > WALK_ON;
    const want = wantCarry ? (walking && C.walk ? C.walk : C.idle) : null;
    let name = have ? h.moveName : null;
    // a move: started once per start (s.actSeq: the combo's next swing is a new start of its own clip), held at its
    // wind-up while the button is down, then left to play out (the clip table has its impact / release)
    if (have && s.act && s.actSeq !== seq) {
      seq = s.actSeq; actClip = s.actClip || WEAPONS[s.actKind]?.clips?.use || (s.act === 'swing' ? 'BatSwing' : 'Throw'); held = !!s.charging;
      if (play(h, actClip, { hold: held, mask: sp > 0.4 ? 'upper' : 'full', xf: 0.08, fin: 0.05, fout: 0.12 })) name = actClip;   // (the carry below must not take it straight back)
    } else if (!s.act) { seq = s.actSeq; actClip = null; held = false; }
    const inAct = !!actClip && name === actClip;
    if (held && inAct) {
      if (!s.charging) { held = false; if (h.release) h.release(); if (h._lay && s.actT > h._lay.t) h._lay.t = Math.min(s.actT, h._lay.s.dur); }   // let go: the strike / throw from the held pose, the clip's clock on the logic's (it was a frame or two behind: the impact landed early)
      else if (sp > 0.4 && h._lay && h._lay.maskName === 'full') {    // walked off while holding: the legs get their gait back
        play(h, actClip, { hold: true, from: moveInfo(actClip)?.hold || 0, mask: 'upper', xf: 0.1, fin: 0.05, fout: 0.12 });
      }
    }
    if (have && !inAct) {
      if (want && name !== want) play(h, want, { hold: true, mask: 'upper', fin: 0.18, fout: 0.2, xf: 0.15, speed: want === C.walk ? Math.max(0.6, Math.min(1.6, sp / 1.1)) : 1 });
      else if (!want && name === carryClip && h.release) h.release();   // (let go: it plays out and fades to the base)
      if (want && name === want && want === C.walk) { const L = h._lay; if (L) L.speed = Math.max(0.6, Math.min(1.6, sp / 1.1)); }
    }
    carryClip = want;
    // the grip point in the world (the throw leaves from here)
    const g = weaponGrip(), b = have ? handBone(h) : null;
    if (b && g && (s.carry || s.act)) {
      b.getWorldQuaternion(_q); b.getWorldPosition(_p);
      _v.fromArray(g.pos).applyQuaternion(_q).add(_p);
      hand.ok = true; hand.x = _v.x; hand.y = _v.y; hand.z = _v.z;
      hand.left = inAct && !!WEAPONS[s.actKind]?.melee && h.moveTime > 0.05;
    } else { hand.ok = false; hand.left = false; }
    return !!(want || inAct || (name && name === carryClip));
  }
  return { step, hand, attach, detach, get active() { return !!(carryClip || actClip); } };
}

