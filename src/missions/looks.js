// Random looks for mission extras, in the same format as people.js Human looks. PURE (seeded by the mission rng).
// Same Brisbane crowd as the streets (src/crowdlook.js, pure: no three.js): office shirts and lanyards, hi-vis, boardies and thongs,
// sundresses, a few footy jerseys; ctx = { hour, mall, southBank, beach } (default: a weekday lunchtime in the CBD).
import { crowdLook } from '../crowdlook.js';

export function randomLook(rng, ctx = { hour: 12.5 }) {
  const L = crowdLook(ctx, rng);
  L.guitar = false; L.bottle = false;
  return L;
}
/** The strung-out look the game uses for its crackheads (for the busker's bucket bandits). */
export function dodgyLook(rng) {
  const pick = a => a[Math.floor(rng() * a.length)];
  const shirtless = rng() < 0.3, skin = pick([0xe8b894, 0xd7a07a, 0xb07a55, 0x8a5a3b, 0xf0caa8]);
  return {
    skin, hair: pick([0x2a1d14, 0x5a4030, 0x8a6a40, 0x777777]), thin: true, messy: true, beard: rng() < 0.6,
    shirt: shirtless ? skin : pick([0x3b3b3b, 0x5a5a5a, 0x1d2a3a, 0x4a3b2a, 0x6a1b1b]), longSleeve: !shirtless, sleeve: shirtless ? skin : undefined,
    pants: pick([0x2a2a2a, 0x1c2e5c, 0x6b6b6b, 0x333a2a]), thongs: rng() < 0.6, shoes: 0x2a2a2a,
    hood: !shirtless && rng() < 0.5 ? pick([0x3b3b3b, 0x5a5a5a, 0x1d2a3a]) : null,
  };
}
