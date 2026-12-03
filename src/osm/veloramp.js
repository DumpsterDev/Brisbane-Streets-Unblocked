// The Veloway 1 ramp (map fault f0056, 2026-10-24): a shared path / bike ramp from the west edge of the Pacific
// Motorway's deck (way 157480205, ~2.5 m up where it comes down to Lower River Tce) down onto the South Bank side, as
// the real Veloway's ramps do: a concrete deck between retaining walls with a steel railing each side, bollards at
// the head (no cars), landing on the footpath by the north-south path at x ~634, clear of Lower River Tce.
//
// The deck system grades only car roads, so this is its own structure:
//   src/osm/ground.js buildElevated   draws it (veloRampMesh) and leaves the motorway barrier open where it joins
//                                     (the two 2.77 m barrier pieces whose outside is on the ramp: K = 2);
//   src/osm/decks.js buildDecks       its colliders (side walls + railings, the bollards);
//   src/osm/boundary.js               no Kangaroo Point fence panel across it;
//   src/osm/index.js                  its walking floors (W.setFloors 'veloRamp', src/osm/data.js floorY: bilinear);
//   src/main.js                       on foot, off its top onto the motorway deck (the deck takes you).
//
// Two floors along +x: the head (x HEAD..X1) lies in the motorway deck's own plane (fitted on its surface: within 2 cm),
// so the deck and the ramp meet without a step along the slanted deck edge; the slope (X0..HEAD) runs down at ~1:10
// to the footpath, its cross-fall (the deck's) fading to level at the foot. Heights are the drawn deck's (+0.03).
import { FOOT_Y } from './data.js';

export const VELO_RAMP = Object.freeze({
  way: 157480205,
  X0: 636.5, HEAD: 661.0, X1: 665.4,           // foot, head (top of the slope), the head's far side (under the deck)
  ZN: 1478.2, ZS: 1482.85,                     // north / south sides (4.65 m wide: the two barrier pieces)
  EN: [662.12, 1478.2], ES: [665.26, 1482.85], // where the sides meet the deck's outer edge
  // the deck plane y = a + b x + c z (fitted to DK.topBelow over the joint, 2026-10-24)
  plane: [98.54495, -0.0357122, -0.0488648],
  rail: 1.2, wall: 0.25, curb: 0.1,
  bollards: [[661.7, 1479.75], [661.7, 1481.3]],
});

const R = VELO_RAMP;
export const veloDeckY = (x, z) => R.plane[0] + R.plane[1] * x + R.plane[2] * z;

/** the walking floors (src/osm/data.js setFloors): the head first (earlier floors win) */
export function veloRampFloors() {
  const hv = (R.ZS - R.ZN) / 2, cz = (R.ZN + R.ZS) / 2, D = veloDeckY;
  return [
    { cx: (R.HEAD + R.X1) / 2, cz, ux: 1, uz: 0, hu: (R.X1 - R.HEAD) / 2, hv, q: [D(R.HEAD, R.ZN), D(R.X1, R.ZN), D(R.HEAD, R.ZS), D(R.X1, R.ZS)] },
    { cx: (R.X0 + R.HEAD) / 2, cz, ux: 1, uz: 0, hu: (R.HEAD - R.X0) / 2, hv, q: [FOOT_Y, D(R.HEAD, R.ZN), FOOT_Y, D(R.HEAD, R.ZS)] },
  ];
}

/** the ramp's top at (x, side z) along one side (ZN or ZS), x from X0 to that side's deck edge */
export function veloSideY(x, z) {
  if (x >= R.HEAD) return veloDeckY(x, z);
  return FOOT_Y + (veloDeckY(R.HEAD, z) - FOOT_Y) * (x - R.X0) / (R.HEAD - R.X0);
}

/** is (x, z) on the ramp's footprint (pad m round it), as far as its rectangle goes */
export function onVeloRamp(x, z, pad = 0) {
  return x > R.X0 - pad && x < R.X1 + pad && z > R.ZN - pad && z < R.ZS + pad;
}
