// How each person is drawn (src/crowd/index.js): NEAR - their own rig (src/people.js, exactly as before the crowd);
// MID - the GPU crowd's mid mesh; FAR - its far mesh. By distance from the camera (m), with hysteresis: a NEAR person
// goes to the crowd only past `nearOut` and after `dwell` s near (no flicker at the line), comes back inside `nearIn` at
// once; MID / FAR swap at `farIn` / `farOut`. Important people are NEAR whatever the distance (see important()).
// Pure functions on a small state object kept on the Human (h._cl); tools/test_crowd.mjs tests them.
export const NEAR = 0, MID = 1, FAR = 2;
export const TIER_NAMES = ['near', 'mid', 'far'];
export const CROWDLOD = Object.freeze({ nearIn: 36, nearOut: 44, farIn: 125, farOut: 112, dwell: 1.0 });

/** the per-person state (tier: what it should be drawn as now; t: s in it; hold: a clock time to stay NEAR until) */
export function lodState(tier = NEAR) { return { tier, t: 0, hold: 0 }; }

/** s: lodState; d: m from the camera; dt: s since the last call; important: NEAR whatever d -> the tier */
export function crowdTier(s, d, dt, o = CROWDLOD, important = false) {
  s.t += dt;
  let want;
  if (important) want = NEAR;
  else if (s.tier === NEAR) want = d > o.nearOut ? (d > o.farIn ? FAR : MID) : NEAR;
  else if (s.tier === MID) want = d < o.nearIn ? NEAR : d > o.farIn ? FAR : MID;
  else want = d < o.nearIn ? NEAR : d < o.farOut ? MID : FAR;
  if (want === s.tier) return s.tier;
  if (want === NEAR) { s.tier = NEAR; s.t = 0; }                      // nearer: at once
  else if (s.tier === NEAR) { if (s.t >= o.dwell) { s.tier = want; s.t = 0; } }   // into the crowd: after `dwell` near
  else { s.tier = want; s.t = 0; }                                    // mid <-> far: the same mesh family, free
  return s.tier;
}

/** a person whose rig is doing something the crowd can't draw: a ragdoll, a layered clip (a gesture, a punch), a
 *  one-shot, the phone at the ear, a hit-stop, a bump, a windup, a SERT kit, any pose but walking / standing / sitting /
 *  riding (the baked Ride clip: the street and delivery riders on their Limes and e-bikes) */
export function rigBusy(h) {
  return !!(h.rag || h._lay || h.oneShot || h.phoneOn || h.phoneW > 0 || h.freezeT > 0 || h._bmp || h.windup > 0 || h.look?.sert
    || (h._pose && h._pose !== 'walk' && h._pose !== 'sit' && h._pose !== 'ride'));
}
/** a walker (src/osm/peds.js) who matters: fighting (p.ctrl), down or getting up, wading, talking, a persistent or
 *  mission NPC, sitting down / standing up, or scared and running near you (`d` m from the camera) */
export function pedImportant(p, d) {
  return !!(p.ctrl || p.down > 0 || p.upT > 0 || p.wade || p.talk || p.npcIdentity?.persistent
    || (p.sit && p.sit.phase !== 'seated' && p.sit.phase !== 'stood') || (p.scared > 0 && d < 60));
}
