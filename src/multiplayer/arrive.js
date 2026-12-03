// The others' bodies come and go without popping (the owner, 2026-11-08: "when people respawn they literally come out of
// the blue suddenly boom i see them appearing"). What famous games do, and what this does on every screen alike, from what
// the room already sends - no protocol change:
//   - a respawn (or any teleport): the body dissolves where it was (OUT), then dissolves in where it now is (IN)
//   - a body made (a join, someone coming into range, a body the cap gave back): it dissolves in
//   - the spawn's grace (PF.safe, src/sim/fights.js): a slow shimmer between GHOST_LO and GHOST_HI, as GTA Online draws a
//     protected player - the shield on the name tag says why (src/multiplayer/fights.js tagPrefix)
//   - a leaver: dissolves out where they stood (online.js leavers)
// The drawing is src/people.js Human.setFade (rig and GPU crowd). This file is only the clock: plain numbers, no THREE.
//   const A = arriveNew(); arriveMade(A, t); arriveGo(A, t, x, y, z, heading, pose); a = arriveStep(A, t, safe)
//   A.ph: 0 shown, 1 going (drawn frozen at A.x/y/z/h in A.pose), 2 coming in
export const ARRIVE = Object.freeze({
  outS: 0.45,       // s: the old body dissolving where it fell or stood
  outMaxS: 1.6,     // s: at most this long gone, waiting for the drawing to reach the new place (on 4G the protection's word comes ~0.4 s before the drawn jump)
  riseS: 0.35,      // s: the quickest a body goes from unseen to whole (the grace ended early by an attack: no pop from the shimmer)
  inS: 0.8,         // s: the new one coming in
  leaveS: 0.7,      // s: a leaver going
  jumpM: 12,        // m (|dx| + |dz|): a move this big between two samples is a teleport - a 4G catch-up is a few m (online.js BODY_SNAP 3)
  jumpV: 30,        // m/s: and more than this between them (samples a second apart, far off: a jet ski's 20 m is no teleport)
  downJumpM: 3,     // m: from lying down (killed, busted), any teleport is the respawn - one near the spawn moves less than jumpM
  freshS: 1.5,      // s after a body is made: the protection a join brings is under its own fade-in, not a second go
  ghostLo: 0.45, ghostHi: 0.8, ghostHz: 1.2,   // the spawn's grace: a slow shimmer, starting at the top
});

export function arriveNew() { return { ph: 0, t0: 0, x: 0, y: 0, z: 0, h: 0, pose: 'walk', safe: false, safeT0: 0, born: -1e9, last: 1, lastT: 0 }; }

const smooth = k => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));

/** a body was just made for them: it comes in */
export function arriveMade(A, t) { A.ph = 2; A.t0 = t; A.born = t; A.last = 0; A.lastT = t; }

/** they teleported (or the room says they respawned): the drawn body goes from x, y, z, heading in its pose, then comes in.
 *  Already going: nothing. Coming in: it starts coming in again where it now is (a second jump in the middle of a fade). */
export function arriveGo(A, t, x, y, z, heading, pose) {
  if (A.ph === 1) return false;
  if (A.ph === 2) { A.t0 = t; return false; }
  A.ph = 1; A.t0 = t; A.x = x; A.y = y; A.z = z; A.h = heading; A.pose = pose === 'down' || pose === 'ride' ? pose : 'walk';
  return true;
}

/** is a move between two samples a teleport? d: |dx| + |dz| m; gap: s between them; wasDown: lying down in the first */
export function isJump(d, wasDown, gap = 0) { return d > Math.max(wasDown ? ARRIVE.downJumpM : ARRIVE.jumpM, ARRIVE.jumpV * (gap > 0 ? gap : 0)); }

/** the protection's edge: true the moment it starts on a body that has been shown a while (a respawn near where they
 *  fell: no jump to tell it by). Keeps A.safe and the shimmer's clock. */
export function safeEdge(A, t, safe) {
  const rose = safe && !A.safe;
  if (rose) A.safeT0 = t;
  A.safe = !!safe;
  return rose && A.ph === 0 && t - A.born > ARRIVE.freshS;
}

/** -> how much of the body is drawn now (0..1); moves the phases on. ready: the drawing has reached the new place (going
 *  waits for it, outMaxS at most - online.js: the render time past the jump's sample, or the body up and moved) */
export function arriveStep(A, t, safe, ready = true) {
  let a = 1;
  if (A.ph === 1) {
    const k = (t - A.t0) / ARRIVE.outS;
    if (k >= 1 && (ready || t - A.t0 >= ARRIVE.outMaxS)) { A.ph = 2; A.t0 = t; a = 0; } else a = k >= 1 ? 0 : 1 - smooth(k);
  } else if (A.ph === 2) {
    const k = (t - A.t0) / ARRIVE.inS;
    if (k >= 1) A.ph = 0; else a = smooth(k);
  }
  if (safe && A.ph !== 1) {
    const g = ARRIVE.ghostLo + (ARRIVE.ghostHi - ARRIVE.ghostLo) * (0.5 + 0.5 * Math.cos(2 * Math.PI * ARRIVE.ghostHz * (t - A.safeT0)));
    if (g < a) a = g;
  }
  if (a > A.last) { const cap = A.last + Math.max(0, t - A.lastT) / ARRIVE.riseS; if (a > cap) a = cap; }   // (rising: never a pop)
  A.last = a; A.lastT = t;
  return a;
}

/** a leaver's share still drawn, t0 when they left, f0 how much was drawn then (coming in, shimmering) -> 0..1 (0: let it go) */
export function leaveAlpha(t, t0, f0 = 1) { return f0 * (1 - smooth((t - t0) / ARRIVE.leaveS)); }
