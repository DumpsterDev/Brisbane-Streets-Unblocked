// Who sits (or stands) where in each river craft (src/river/*), in the craft's frame (+z the bow, +x its left, y = 0 at
// the waterline). One table for the three users, so they always agree:
//   src/river/models.js  the instanced stand-in figures (far away, and whoever has no rig)
//   src/river/crew.js    the game's own people (src/people.js Human) put in those places near you, posed for the job
//   src/river/traffic.js how many are aboard (knocked overboard: where they go in)
// Pure: no three.js.
//
//   x, z      where; y the hips' height (seated) or the deck (pose 'helm': standing on it)
//   f         which way they face: 0 the bow, 1 the stern (a rower)
//   pose      kayak | sup | row | cox | tiller | fish | helm | sit | jetski | tube | stand (on deck: the helm's idle) |
//             party (on deck, dancing / leaning on the rail)
//   side      a rower's oar: 1 out to the left (+x), -1 to the right
//   pivot     what they hold moves about this (the kayak paddle's centre; the oar's pin; the rod's butt)
//   tint      which of the craft's two crew colours their stand-in wears: 0 the first look, 1 the second
const rowers = (n, z0) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const z = z0 - i * 1.32, sd = i % 2 ? 1 : -1;
    out.push({ x: 0, y: 0.1, z, f: 1, pose: 'row', side: sd, pivot: [sd * 0.82, 0.32, z - 0.05], tint: 1 });
  }
  return out;
};
const R8 = rowers(8, 4.75), R4 = rowers(4, 2.0);
// a party boat's deck: people about on it (two looks between them)
const PARTY = [[-1.2, -3.6], [1.1, -3.2], [-0.4, -1.8], [1.3, -1.0], [-1.4, 0.2], [0.5, 0.8], [-0.8, 2.1], [1.2, 2.6]]
  .map(([x, z], i) => ({ x, y: 1.0, z, f: i % 3 === 0 ? 1 : 0, pose: 'party', tint: i % 2 }));
const CRUISE = [[-2.0, -6.0], [2.0, -5.2], [-1.6, -2.0], [1.8, 0.5], [-2.1, 3.0], [1.9, 5.5]]
  .map(([x, z], i) => ({ x, y: 3.25, z, f: 0, pose: 'stand', tint: i % 2 }));
export const SEATS = Object.freeze({
  paddle: [
    [{ x: 0, y: 0.04, z: -0.2, f: 0, pose: 'kayak', pivot: [0, 0.48, 0.12], tint: 0 }],                                  // kayak
    [{ x: 0, y: 0.04, z: 0.85, f: 0, pose: 'kayak', pivot: [0, 0.48, 1.17], tint: 0 },
      { x: 0, y: 0.04, z: -0.95, f: 0, pose: 'kayak', pivot: [0, 0.48, -0.63], tint: 1 }],                               // double kayak
    [{ x: 0, y: 0.115, z: -0.05, f: 0, pose: 'sup', pivot: [0.22, 1.32, 0.22], tint: 0 }],                               // paddleboard
  ],
  boat: [
    [...R8, { x: 0, y: 0.02, z: -6.95, f: 0, pose: 'cox', tint: 0 }],                                                   // the eight + cox
    [{ x: 0.18, y: 0.28, z: -1.28, f: 0, pose: 'tiller', tint: 0 }],                                                    // tinny
    [{ x: 0.18, y: 0.28, z: -1.28, f: 0, pose: 'tiller', tint: 0 },
      { x: -0.1, y: 0.28, z: 1.0, f: 0, pose: 'fish', pivot: [-0.3, 0.55, 1.25], tint: 1 }],                             // tinny, a mate fishing
    [{ x: 0.45, y: 0.3, z: -0.25, f: 0, pose: 'helm', tint: 0 }, { x: -0.45, y: 0.62, z: -0.78, f: 0, pose: 'sit', tint: 1 }],   // runabout
    [{ x: 0.6, y: 2.21, z: 0.05, f: 0, pose: 'helm', tint: 0 }, { x: -0.7, y: 1.25, z: -3.3, f: 0, pose: 'sit', tint: 1 },
      { x: 0.6, y: 1.25, z: -3.3, f: 1, pose: 'sit', tint: 1 }],                                                          // cruiser
    [],                                                                                                                   // yacht (on its mooring)
    [],                                                                                                                   // tug (in its wheelhouse)
    [{ x: 0, y: 0.78, z: -0.32, f: 0, pose: 'jetski', tint: 0 }],   // (forward on the saddle: the hands reach the bars)                                                       // jet ski
    [{ x: 0, y: 0.42, z: -0.15, f: 0, pose: 'tube', tint: 0 }],                                                         // the towed tube
    R4,                                                                                                                   // a coxless four
    [{ x: 0.7, y: 0.95, z: -3.4, f: 0, pose: 'sit', tint: 0 }, { x: -0.8, y: 0.95, z: -2.3, f: 0, pose: 'sit', tint: 1 }],     // a yacht under sail
    [{ x: 0.45, y: 0.38, z: -0.75, f: 0, pose: 'sit', tint: 0 }],                                                       // a sailing dinghy
    PARTY,                                                                                                                // a party boat
    [{ x: 0.6, y: 1.0, z: 3.2, f: 0, pose: 'stand', tint: 0 }, { x: -1.1, y: 1.45, z: -3.6, f: 1, pose: 'sit', tint: 1 }],     // a houseboat
    CRUISE,                                                                                                               // the river cruise boat
    [{ x: 0.4, y: 2.6, z: 4.3, f: 0, pose: 'helm', tint: 0 }, { x: -1.2, y: 1.2, z: -5.0, f: 1, pose: 'stand', tint: 1 },
      { x: 1.1, y: 1.2, z: -6.2, f: 0, pose: 'stand', tint: 0 }, { x: -1.0, y: 1.2, z: -7.0, f: 0, pose: 'stand', tint: 1 }],   // the heritage boat
    [{ x: 0.3, y: 0.85, z: 0.0, f: 0, pose: 'helm', tint: 0 }, { x: -0.5, y: 0.85, z: -0.9, f: 0, pose: 'stand', tint: 0 }],   // the rescue boat
  ],
});
/** the seats of a craft (its group and variant) */
export const seatsOf = (group, variant) => SEATS[group]?.[variant] || [];
export const ROPE = 12;   // m: a towed tube's rope (src/river/traffic.js keeps it taut, models.js draws it)
