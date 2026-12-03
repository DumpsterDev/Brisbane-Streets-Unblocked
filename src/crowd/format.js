// The baked crowd (tools/bake_crowd.mjs -> assets/crowd/crowd.json + crowd.bin): what the bake and the runtime
// (src/crowd/render.js) agree on. Pure data, no three.js.
//   GROUPS  the mesh's pieces: both bodies and every hair style, hat, hood, pack and skirt the rigs can wear. An instance
//           shows a piece when its bit is set in the instance's mask (the body by sex, the rest by the look: lookMask)
//   PARTS   the colour slots an instance carries (lookColours): every vertex picks one
//   CLIPS   the animation clips baked into the bone texture, sampled `n` times over the clip (plus a copy of the first
//           sample at the end, so a looping clip's last frame blends into its first without wrapping)
export const FORMAT = 1;
export const GROUPS = Object.freeze([
  'body_m', 'body_f',
  'hair_short_m', 'hair_long_m', 'hair_bun_m', 'hair_messy_m',
  'hair_short_f', 'hair_long_f', 'hair_bun_f', 'hair_messy_f',
  'beard', 'hood', 'cap', 'backpack', 'hat_bucket', 'hat_wide', 'hat_broad', 'skirt_knee', 'skirt_mini',
]);
export const GROUP = Object.freeze(Object.fromEntries(GROUPS.map((g, i) => [g, i])));
// the rig's mesh (assets/human.glb, src/assets.js ACCESSORIES) behind each group, and the colour slot its vertices take
// (null: the body's own per-vertex part, src/assets.js PARTS)
export const GROUP_SOURCE = Object.freeze({
  body_m: ['BodyMerged', null], body_f: ['BodyFMerged', null],
  hair_short_m: ['Hair_Short', 'hair'], hair_long_m: ['Hair_Long', 'hair'], hair_bun_m: ['Hair_Bun', 'hair'], hair_messy_m: ['Hair_Messy', 'hair'],
  hair_short_f: ['HairF_Short', 'hair'], hair_long_f: ['HairF_Long', 'hair'], hair_bun_f: ['HairF_Bun', 'hair'], hair_messy_f: ['HairF_Messy', 'hair'],
  beard: ['Beard', 'hair'], hood: ['Hood', 'hood'], cap: ['Cap', 'hat'], backpack: ['Backpack', 'pack'],
  hat_bucket: ['@hat_bucket', 'hat'], hat_wide: ['@hat_wide', 'hat'], hat_broad: ['@hat_broad', 'hat'],   // (@: src/clothes.js garmentGeometries)
  skirt_knee: ['@skirt_knee', 'pants'], skirt_mini: ['@skirt_mini', 'pants'],
});
// colour slots: 0-10 are src/assets.js PARTS (Skin Shirt Sleeves Pants Lower Shoes Eyes Iris Brows Lips Other); then the
// accessories' own colours
export const PARTS = Object.freeze(['skin', 'shirt', 'sleeves', 'pants', 'lower', 'shoes', 'eyes', 'iris', 'hair', 'lips', 'hat', 'hood', 'pack']);
export const PART = Object.freeze(Object.fromEntries(PARTS.map((p, i) => [p, i])));
// (Ride: the street riders on their Limes / e-bikes and the delivery riders - src/streetlife/riders.js, src/delivery.js -
//  pose on it with no IK, so the baked clip is exactly their pose)
export const CLIPS = Object.freeze({ Walk: 30, Run: 20, Idle: 40, Sit: 16, Ride: 8 });
// the bones, in the rig's skeleton order (src/people.js BONES): the bake checks the rig still has exactly these
export const BONES = Object.freeze(['hips', 'spine', 'chest', 'neck', 'head', 'upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR']);
export const ASSET = 'assets/crowd/crowd.json';
