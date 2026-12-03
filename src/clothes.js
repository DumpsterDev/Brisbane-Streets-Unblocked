// Brisbane clothing for the rigged people (assets/human.glb, cloned by assets.js makePerson).
//   crowdLook(ctx, rng)  a Brisbane CBD / South Bank weekday crowd, by place and hour: office workers in short or
//                        rolled sleeves with lanyards, tradies in hi-vis with reflective tape, uni students, school kids
//                        in the afternoon, tourists, Streets Beach swimmers, joggers, a few footy / A-League / BBL fans
//   dressPerson(P, look) the body shader (one program for every civilian, see CLOTH_*_GLSL) + uniforms for the look,
//                        accessories (hair, cap, backpack...) and runtime hats / skirts that share the person's material
//   wardrobe             the player's outfits (C cycles them): team jerseys that evoke the colours and pattern of each
//                        kit with the team name and a number on the back. No crests, logos or sponsor marks.
// Garment patterns are evaluated in the body's rest pose (vRest), so they stay on the cloth while it animates; the
// only texture is one small shared print atlas (textures.js jerseyPrintAtlas) for jersey names / numbers.
import * as THREE from '../vendor/three/three.module.js';
import { A, PARTS, bodySkinMap, bodyShape, pickSkin, hairFor, colourHair, isHairPart, markShared } from './assets.js';
import { jerseyPrintAtlas } from './textures.js';
import { CHARACTER_SURFACE_GLSL } from './character-surface.js';

import { TEAMS, crowdLook } from './crowdlook.js';
export { TEAMS, crowdLook };

// ------------------------------------------------------------------ print atlas (lazy, shared)
let ATLAS = null;
function atlas() {
  if (ATLAS) return ATLAS;
  if (typeof document === 'undefined') return (ATLAS = { tex: null, rect: {} });
  const cells = [];
  for (const k in TEAMS) cells.push({ key: k, w: 200, h: 256, name: TEAMS[k].word, num: TEAMS[k].num });
  for (const k in TEAMS) if (TEAMS[k].front) cells.push({ key: k + ':front', w: 200, h: 100, text: TEAMS[k].front });
  for (const k in TEAMS) if (TEAMS[k].tee) cells.push({ key: k + ':tee', w: 200, h: 90, text: TEAMS[k].tee });   // fan tees: a word on the chest
  try { ATLAS = jerseyPrintAtlas(cells, 1024, 1024); markShared(ATLAS.tex); } catch (e) { ATLAS = { tex: null, rect: {} }; }   // (headless tests: no 2D canvas)
  return ATLAS;
}

// ------------------------------------------------------------------ the body shader
// Codes shared by applyLook() and the GLSL below.
const TOP_PAT = { stripes: 1, pinstripe: 2, gingham: 3, plaid: 4, floral: 5, hawaiian: 6, print: 7, raglan: 8, hivis: 9, teamtee: 17, band: 20, courier: 21, apron: 22 };
// Retro-reflective tape (tradies' tape, the delivery riders' jacket bands) lights up in headlights at night: one value
// shared by every cloth material (src/delivery.js sets it from the night level each frame; 0 by day).
const TAPE_GLOW = { value: 0 };
export function setTapeGlow(v) { TAPE_GLOW.value = v; }
const SLEEVES = { none: 1, short: 2, rolled: 3, long: 4 };
const NECK = { crew: 1, collar: 2, v: 3, singlet: 4, bikini: 5, swimsuit: 6, bare: 7 };   // (bare: no top at all)
const CUT = { long: 0, knee: 1, short: 2, mid: 3, briefs: 4, skirt: 5 };
const BOT_PAT = { boardies: 1, panel: 2, denim: 3, check: 4, split: 5 };
const HAT_BAND = { bucket: [1.69, 1.712, 0.35], wide: [1.70, 1.726, 0.55], broad: [1.70, 1.722, 0.45] };

const CLOTH_VERT_COMMON = `
attribute float aPart;
uniform vec4 uBoneIdx;
varying float vPart;
varying vec3 vRest;
varying vec2 vLimb;`;
const CLOTH_VERT_BEGIN = `
vPart = aPart; vRest = position; vLimb = vec2(0.0);
#ifdef USE_SKINNING
vLimb.x = dot(skinWeight, step(vec4(uBoneIdx.x - 0.5), skinIndex) * step(skinIndex, vec4(uBoneIdx.y + 0.5)));
vLimb.y = dot(skinWeight, step(vec4(uBoneIdx.z - 0.5), skinIndex) * step(skinIndex, vec4(uBoneIdx.w + 0.5)));
#endif`;
// Rest-pose landmarks (metres, y up, +z = front, +x = the character's left; tools/make_human.py): shirt/pants split
// 1.005, knee 0.5, shoe top 0.115, shoulder joint (±0.172, 1.42) with the A-pose arm along (0.743, -0.669), eyes
// y 1.626..1.636, head top 1.744. vLimb.x = arm bone weight, vLimb.y = leg bone weight.
const CLOTH_FRAG_COMMON = CHARACTER_SURFACE_GLSL + `
uniform vec3 partColors[${PARTS.length}];
uniform vec4 uTop, uBot, uFace, uHat, uPrintB, uPrintF, uGrime;
uniform vec3 uC2, uC3, uB2, uSock, uShoe2, uLan, uInk, uInk2, uLens, uSkinT;
uniform vec2 uFist;
uniform float uBare;   // the player's feet (src/weapons.js): 1 the left foot bare, 2 the right, 3 both; 4 the feet are meshes (the shoe part not drawn)
uniform sampler2D uPrintMap;
uniform float uSurfaceDetail;
uniform float uTapeGlow;
varying float vPart;
varying vec3 vRest;
varying vec2 vLimb;
float clBand(float x, float a, float b, float w) { w = max(w, 1e-5); return clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0); }
float clPI(float x, float d) { return floor(x) * d + min(fract(x), d); }
float clStripe(float x, float d, float w) { w = max(w, 1e-4); return clamp((clPI(x + 0.5 * w, d) - clPI(x - 0.5 * w, d)) / w, 0.0, 1.0); }
float clHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float clNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(clHash(i), clHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(clHash(i + vec3(0.0, 1.0, 0.0)), clHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(clHash(i + vec3(0.0, 0.0, 1.0)), clHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(clHash(i + vec3(0.0, 1.0, 1.0)), clHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float clSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }`;
const CLOTH_FRAG_MAIN = `
vec3 clP = vRest;
int clPart = int(vPart + 0.5);
vec3 clSkin = partColors[0];
vec3 clCol = partColors[clPart];
float clTex = clPart == 0 ? 1.0 : 0.0;   // 1 where a photo-textured body (USE_MAP) shows its skin texture
float clAx = abs(clP.x);
bool clArm = vLimb.x > 0.5, clLeg = vLimb.y > 0.5, clFront = clP.z > 0.0;
float clAt = dot(vec2(clAx - 0.172, clP.y - 1.42), vec2(0.7431, -0.6691));     // along the A-pose arm from the shoulder
// a hand closed on a weapon (the player, src/weapons.js: uFist x right, y left): its straight fingers are not drawn, the fist
// mesh on the hand bone shows instead (the wrist at 0.550 along the arm; the fingers from 0.085 past it)
if (clArm && clAt > 0.635 && (clP.x < 0.0 ? uFist.x : uFist.y) > 0.5) discard;
float clAng = atan(clP.x, clP.z);                                               // around the torso, 0 = front
float clAngL = atan(clAx - 0.1, clP.z);                                         // around a leg, +pi/2 = outside
float clWy = fwidth(clP.y), clWx = fwidth(clP.x), clWt = fwidth(clAt);
float clWa = min(fwidth(clAng), 0.6), clWl = min(fwidth(clAngL), 0.6);
float clFar = smoothstep(0.004, 0.011, clWy);                                   // fine print fades with distance
int clTp = int(uTop.x + 0.5), clSl = int(uTop.y + 0.5), clNk = int(uTop.z + 0.5), clTf = int(uTop.w + 0.5);
int clBp = int(uBot.x + 0.5), clCt = int(uBot.y + 0.5), clBf = int(uBot.w + 0.5);
bool clDressLow = clPart == 3 && (clTf & 32) != 0;
float clRough = clPart == 0 ? 0.56 : ((clPart == 6 || clPart == 7) ? 0.24 : 0.88);
float clGlow = 0.0;                                                             // reflective tape here (lit at night)
// jersey prints (fetched unconditionally: no texture derivatives inside branches)
vec2 clQb = vec2(0.5 - clP.x / 0.27, (clP.y - 1.085) / 0.345);
vec2 clQf = vec2(0.5 + clP.x / 0.15, (clP.y - 1.262) / 0.075);
vec4 clTb = texture2D(uPrintMap, uPrintB.xy + clamp(clQb, 0.0, 1.0) * uPrintB.zw);
vec4 clTfr = texture2D(uPrintMap, uPrintF.xy + clamp(clQf, 0.0, 1.0) * uPrintF.zw);
if (clPart == 0) clCol = mix(clCol, csSkin(clCol, clP), uSurfaceDetail);
if (clPart == 1 || clPart == 2 || clDressLow) {
  // ---------------------------------------------------------------- tops (Shirt = torso + upper arm, Sleeves = forearm)
  bool bare = false;
  float sy = clArm ? 1.42 - clAt * 0.6691 : clP.y;           // runs across the sleeve on arms
  if (clPart == 1 && clArm) {
    if (clSl == 1) bare = true;
    else if (clSl == 2) bare = clAt > 0.14;
    else if (clSl == 3) bare = clAt > 0.262;
  }
  if (clPart == 2 && clSl != 4) bare = true;                  // forearms: bare unless long-sleeved
  if (clNk == 7 && (clPart == 1 || clPart == 2)) bare = true;   // no top (the crackheads: f0022)
  if (clDressLow && clLeg && (clBf & 16) != 0 && clP.y < uFace.y) bare = true;   // bare legs below the dress hem mesh
  if (clPart == 1 && !clArm) {
    if (clNk == 4) {                                        // singlet / tank: scoop neck, deep armholes
      float ny = clFront ? 1.352 + 20.0 * clAx * clAx : 1.405 + 14.0 * clAx * clAx;
      bare = (clP.y > ny && clAx < 0.078) || (clAx > 0.104 && clP.y > 1.285);
    } else if (clNk == 5) {                                 // bikini top: band + halter straps
      bool bnd = clP.y > 1.232 && clP.y < 1.300;
      bool strap = clFront && clP.y >= 1.300 && abs(clAx - 0.052 + (clP.y - 1.30) * 0.1) < 0.007;
      bool back = !clFront && clP.y >= 1.300 && clP.y < 1.47 && abs(clAx - 0.03) < 0.006 && clP.y > 1.44;
      bare = !(bnd || strap || back);
    } else if (clNk == 6) {                                 // one-piece swimsuit: scoop neck, racer back
      float ny = clFront ? 1.30 + 18.0 * clAx * clAx : 1.33 + 10.0 * clAx * clAx;
      bare = (clP.y > ny && clAx < 0.08) || (clAx > 0.098 && clP.y > 1.27);
    } else if (clNk == 3) bare = clFront && clP.y > 1.37 && clAx < (clP.y - 1.37) * 0.62;   // v-neck
  }
  if (bare) { clCol = clSkin; clRough = 0.62; clTex = 1.0; }
  else {
    vec3 c = clCol;
    if (clTp == 1) c = mix(c, uC2, clStripe(sy / 0.05, 0.42, clWy / 0.05));                       // stripes
    else if (clTp == 2) {                                                                        // pinstripe
      float u = clArm ? clAt / 0.011 : clAng * 11.5, w = clArm ? clWt / 0.011 : clWa * 11.5;
      c = mix(c, uC2, 0.75 * clStripe(u, 0.2, w));
    } else if (clTp == 3) {                                                                      // gingham
      float u = clArm ? clAt / 0.03 : clAng * 4.46, w = clArm ? clWt / 0.03 : clWa * 4.46;
      c = mix(c, uC2, 0.5 * clStripe(sy / 0.03, 0.5, clWy / 0.03) + 0.5 * clStripe(u, 0.5, w));
    } else if (clTp == 4) {                                                                      // plaid / flannel
      float u = clArm ? clAt / 0.07 : clAng * 1.9, w = clArm ? clWt / 0.07 : clWa * 1.9;
      float h = clStripe(sy / 0.07, 0.45, clWy / 0.07), v = clStripe(u, 0.45, w);
      c = mix(c, uC2, clamp(0.55 * h + 0.55 * v - 0.2 * h * v, 0.0, 1.0));
      c = mix(c, uC3, 0.8 * max(clStripe(sy / 0.07 + 0.3, 0.07, clWy / 0.07), clStripe(u + 0.3, 0.07, w)));
    } else if (clTp == 5 || clTp == 6) {                                                         // floral / Hawaiian
      vec3 q = clP * (clTp == 6 ? 9.0 : 16.0);
      float n = clNoise(q) * 0.65 + clNoise(q * 2.3 + 7.1) * 0.35, leaf = clNoise(q * 0.8 + 3.3);
      vec3 pat = mix(c, uC3, smoothstep(0.60, 0.64, leaf) * 0.9);
      pat = mix(pat, uC2, smoothstep(0.58, 0.62, n));
      pat = mix(pat, mix(uC2, vec3(1.0), 0.5), smoothstep(0.73, 0.76, n));
      c = mix(pat, mix(c, uC2, 0.3), clFar);
    } else if (clTp == 7) {                                                                      // tee with a sunset print
      float r = length(vec2(clP.x, clP.y - 1.285));
      if (clPart == 1 && clFront && !clArm && r < 0.06) {
        c = mix(uC2, uC3, smoothstep(1.30, 1.24, clP.y));
        c = mix(c, clCol, clStripe((1.285 - clP.y) / 0.018, 0.3, clWy / 0.018) * step(clP.y, 1.285));
      }
    } else if (clTp == 8) { if (clArm || clPart == 2) c = uC2; }                                  // raglan colour block
    else if (clTp == 9) {                                                                        // hi-vis, navy lower
      if ((clTf & 4) != 0 && ((clPart == 1 && !clArm && clP.y < 1.215) || clPart == 2 || clDressLow)) c = uC2;
    } else if (clTp == 21) {                                                                     // a delivery rider's hi-vis rain jacket
      // two reflective bands round the chest and back, one round each upper arm and forearm, braces over the shoulders
      // on some, charcoal side panels and sleeve undersides on some (uC2), a dark zip down the front
      if ((clTf & 2048) != 0) {
        if (clPart == 1 && !clArm) c = mix(c, uC2, clBand(abs(abs(clAng) - 1.5708), 0.0, 0.3, clWa) * step(clP.y, 1.36));
        if (clArm || clPart == 2) {
          float au = abs(atan(clP.z, dot(vec2(clAx - 0.172, clP.y - 1.42), vec2(0.6691, 0.7431))));   // 0 = the top of the arm
          c = mix(c, uC2, clBand(au, 2.1, 3.3, min(fwidth(au), 0.6)));
        }
      }
      float rt = 0.0;
      if (clPart == 1 && !clArm) {
        rt = max(clBand(clP.y, 1.095, 1.137, clWy), clBand(clP.y, 1.228, 1.27, clWy));
        if ((clTf & 1024) != 0 && clP.y > 1.27) rt = max(rt, clBand(clAx, 0.056, 0.094, clWx));
        if (clFront) c = mix(c, c * 0.45, clBand(clAx, -1.0, 0.0045, clWx) * step(1.02, clP.y));
        c *= 1.0 - 0.18 * clBand(clP.y, -1.0, 1.03, clWy);                                         // the hem's elastic
      }
      if (clPart == 1 && clArm) rt = clBand(clAt, 0.16, 0.2, clWt);
      if (clPart == 2) rt = clBand(clAt, 0.37, 0.41, clWt);
      c = mix(c, vec3(0.72, 0.74, 0.75), rt);
      clRough = mix(clRough, 0.3, rt);
      clGlow = max(clGlow, rt);
    } else if (clTp == 20) {                                                                     // polo with a band across the chest (and the sleeves)
      c = mix(c, uC2, clBand(sy, 1.252, 1.300, clWy));
      c = mix(c, uC3, clBand(sy, 1.300, 1.311, clWy));
    } else if (clTp == 22) {                                                                     // a bib apron (uC2): front panel, neck strap, waist ties
      if (clPart == 1 && !clArm) {
        float bib = clFront ? clBand(clAx, -1.0, clP.y > 1.2 ? 0.085 : 0.15, clWx) * clBand(clP.y, -1.0, 1.335, clWy) : 0.0;
        float strap = clBand(abs(clAx - 0.07 - (clP.y - 1.335) * 0.25), 0.0, 0.008, clWx) * step(1.335, clP.y);
        float ties = clFront ? 0.0 : clBand(clP.y, 1.05, 1.07, clWy);
        c = mix(c, uC2, max(max(bib, strap), ties));
      }
    } else if (clTp >= 10) {                                                                     // team jerseys
      clRough = 0.6;
      float side = abs(abs(clAng) - 1.5708);
      if (clTp == 10 || clTp == 16) {                       // Broncos: gold V / Dolphins: white V edged gold
        if (clPart == 1 && !clArm && clFront) {
          float d = clP.y - (1.235 + 1.25 * clAx);
          c = mix(c, uC2, clBand(d, -0.028, 0.028, clWy));
          c = mix(c, uC3, clBand(abs(d), 0.028, 0.037, clWy));
        }
      } else if (clTp == 11) {                              // Maroons: gold side stripes
        if (clPart == 1 && !clArm) c = mix(c, uC2, clBand(side, 0.0, 0.13, clWa) * step(clP.y, 1.40));
      } else if (clTp == 12) {                              // Lions: maroon over blue, gold chevron
        if (clPart == 1 && !clArm) {
          float by = clFront ? 1.165 + 0.75 * clAx : 1.075;     // (the back stays maroon under the number)
          c = mix(c, uC2, clBand(clP.y, 0.0, by - 0.013, clWy));
          c = mix(c, uC3, clBand(clP.y, by - 0.013, by + 0.013, clWy));
        }
      } else if (clTp == 13) {                              // Reds: navy side panels, white piping
        if (clPart == 1 && !clArm) { c = mix(c, uC2, clBand(side, 0.0, 0.26, clWa)); c = mix(c, uC3, clBand(side, 0.26, 0.31, clWa)); }
      } else if (clTp == 14) {                              // Roar: black yoke, white piping
        if (clPart == 1) {
          float yk = clArm ? 1.0 - smoothstep(0.06, 0.07, clAt) : clBand(clP.y, 1.40, 2.0, clWy);
          c = mix(c, uC2, yk);
          if (!clArm) c = mix(c, uC3, clBand(clP.y, 1.386, 1.40, clWy));
        }
      } else if (clTp == 15) {                              // Heat: dark teal sides, a gold streak across the front
        if (clPart == 1 && !clArm) {
          c = mix(c, uC2, clBand(side, 0.0, 0.3, clWa));
          if (clFront) c = mix(c, uC3, clBand(clP.y - 0.55 * clP.x, 1.08, 1.11, clWy));
        }
      }
      if (clTp == 17 && (clTf & 128) != 0 && clPart == 1 && !clArm) {                           // a fan tee's chest band: gold, edged blue
        c = mix(c, uC2, clBand(clP.y, 1.219, 1.281, clWy));
        c = mix(c, uC3, clBand(clP.y, 1.229, 1.271, clWy));
      }
      if (clPart == 1 && clArm && clSl == 2) c = mix(c, uC2, clBand(clAt, 0.112, 0.14, clWt));   // cuffs
      if (clPart == 1 && !clArm) c = mix(c, uC2, clBand(clP.y, clFront ? 1.428 : 1.458, 2.0, clWy)); // collar
      if (clNk == 3 && clPart == 1 && clFront && !clArm) c = mix(c, uC2, clBand(clAx - (clP.y - 1.37) * 0.62, 0.0, 0.012, clWx));
      // name + number on the back, a word on the chest (atlas: r = fill, g = outline)
      if (uPrintB.z > 0.0 && clPart == 1 && !clArm && clP.z < -0.02 && clQb.x > 0.0 && clQb.x < 1.0 && clQb.y > 0.0 && clQb.y < 1.0) { c = mix(c, uInk2, clTb.g); c = mix(c, uInk, clTb.r); }
      if (uPrintF.z > 0.0 && clPart == 1 && !clArm && clP.z > 0.02 && clQf.x > 0.0 && clQf.x < 1.0 && clQf.y > 0.0 && clQf.y < 1.0) { c = mix(c, uInk2, clTfr.g); c = mix(c, uInk, clTfr.r); }
    }
    // ---- construction details
    if ((clTf & 64) != 0) {                                                                       // tracksuit top: two stripes down the sleeves, a zip, a piped collar
      if (clArm) {
        float au = abs(atan(clP.z, dot(vec2(clAx - 0.172, clP.y - 1.42), vec2(0.6691, 0.7431))));   // 0 = the top / outside of the arm
        float wa = min(fwidth(au), 0.6);
        c = mix(c, uC2, clBand(au, 0.10, 0.36, wa) * (1.0 - clBand(au, 0.20, 0.26, wa)));
      } else if (clPart == 1 && clFront) {
        c = mix(c, vec3(0.72), clBand(clAx, -1.0, 0.0035, clWx) * step(1.0, clP.y));
        c = mix(c, uC2, clBand(clP.y, 1.418, 1.432, clWy));
      }
    }
    if (clPart == 1 && !clArm && clTp < 10) {
      float ny = clFront ? 1.438 : 1.468;
      if (clNk == 1) c *= 1.0 - 0.1 * clBand(clP.y, ny, 2.0, clWy);                               // crew rib
      if (clNk == 2) c *= 1.0 - 0.28 * clBand(clP.y, ny - 0.005, ny, clWy);                       // collar edge
    }
    if ((clTf & 16) != 0 && clPart == 1 && !clArm && clFront && clP.y > 1.02) {                    // button placket
      c *= 1.0 - 0.1 * clBand(clAx, 0.0, 0.0045, clWx);
      float by = (fract((1.435 - clP.y) / 0.068) - 0.5) * 0.068;
      if (clP.y < 1.44 && length(vec2(clP.x, by)) < 0.0042) c = mix(c, vec3(0.93), 0.75 * (1.0 - clFar));
    }
    if ((clTf & 8) != 0 && clPart == 1 && !clArm && clFront && clP.y > 1.17) {                     // suit jacket: shirt + tie in the V
      float v = (clP.y - 1.17) * 0.3;
      if (clAx < v) { c = uC2; if (clAx < 0.0105 + (clP.y > 1.415 ? 0.004 : 0.0)) c = uC3; }
      else c *= 1.0 - 0.3 * clBand(clAx, v, v + 0.011, clWx);
    }
    if ((clTf & 2) != 0 && !clDressLow) {                                                          // reflective tape
      float tape = 0.0;
      if (clPart == 1 && !clArm) tape = max(clBand(clP.y, 1.215, 1.263, clWy), clP.y > 1.263 ? clBand(clAx, 0.052, 0.1, clWx) : 0.0);
      if (clPart == 1 && clArm && clSl == 4) tape = clBand(clAt, 0.19, 0.24, clWt);
      if (clPart == 2) tape = clBand(clAt, 0.43, 0.48, clWt);
      c = mix(c, vec3(0.72, 0.74, 0.75), tape);
      clRough = mix(clRough, 0.32, tape);
      clGlow = max(clGlow, tape);
    }
    if ((clTf & 1) != 0 && clPart == 1 && !clArm) {                                               // lanyard + ID card
      float s = clFront ? clSeg(vec2(clAx, clP.y), vec2(0.064, 1.47), vec2(0.014, 1.25)) : (clP.y > 1.452 && clP.y < 1.467 && clAx < 0.086 ? 0.0 : 1.0);
      c = mix(c, uLan, 1.0 - smoothstep(0.0058, 0.0068, s));
      if (clFront && clAx < 0.027 && clP.y > 1.165 && clP.y < 1.246) {
        c = clP.y > 1.227 ? uLan : vec3(0.93);
        if (clP.y > 1.18 && clP.y < 1.212 && clP.x > -0.021 && clP.x < -0.004) c = vec3(0.55, 0.5, 0.47);
      }
    }
    clCol = mix(c, csFabric(c, clP, clArm ? 1.0 : 0.0, clAt, 1.0 - clFar, false), uSurfaceDetail);
  }
} else if (clPart == 3 || clPart == 4) {
  // ---------------------------------------------------------------- bottoms (Pants = hips + thighs, Lower = shins)
  vec3 c = clCol;
  if ((clTf & 8) != 0 && clPart == 3 && clP.y > 0.915) c = partColors[1];                       // the jacket over the hips
  else {
    bool bare = false;
    if (clPart == 3 && clLeg) {
      if (clCt == 2) bare = clP.y < 0.715;
      else if (clCt == 3) bare = clP.y < 0.625;
    }
    if (clPart == 3 && clCt == 4) bare = clP.y < 0.885 - max(0.0, 0.085 - clAx) * 1.1;          // swim briefs
    if (clPart == 3 && clLeg && (clBf & 16) != 0 && clP.y < uFace.y) bare = true;                // bare legs below the skirt mesh
    if (bare) { c = clSkin; clRough = 0.62; clTex = 1.0; }
    else if (clPart == 3 || clCt == 0) {
      if (clBp == 1) {                                                                            // boardies print
        vec3 q = clP * 11.0;
        float n = clNoise(q) * 0.6 + clNoise(q * 2.1 + 5.3) * 0.4;
        vec3 pat = mix(c, uB2, smoothstep(0.56, 0.60, n));
        pat = mix(pat, mix(uB2, vec3(1.0), 0.55), smoothstep(0.71, 0.74, n));
        c = mix(pat, mix(c, uB2, 0.3), clFar);
      } else if (clBp == 2) c = mix(c, uB2, clBand(clAngL, 0.9, 2.3, clWl));                    // side panels
      else if (clBp == 3) {                                                                       // denim
        c *= 0.9 + 0.2 * clNoise(vec3(clP.x * 90.0, clP.y * 7.0, clP.z * 90.0));
        c = mix(c, c * 1.3, clBand(clAngL, 1.5, 1.56, clWl) * (1.0 - clFar));
      } else if (clBp == 4) c = mix(c, uB2, 0.5 * clStripe(clP.y / 0.03, 0.5, clWy / 0.03) + 0.5 * clStripe(clAngL * 4.0, 0.5, clWl * 4.0));
      else if (clBp == 5) c = mix(c, uB2, 1.0 - smoothstep(-clWx, clWx, clP.x));                    // split: each leg its own colour
      if ((clBf & 32) != 0) c = mix(c, uB2, clBand(clAngL, 1.38, 1.76, clWl) * (1.0 - clBand(clAngL, 1.52, 1.62, clWl)));   // trackies: two stripes
      else if ((clBf & 4) != 0) c = mix(c, uB2, clBand(clAngL, 1.40, 1.74, clWl));               // side stripe
      c = mix(c, csFabric(c, clP, 0.0, 0.0, 1.0 - clFar, true), uSurfaceDetail);
    }
    if (clPart == 4 && uBare > 3.5 && clP.y < 0.125) discard;                                  // (the player: the shoes' ankle collars go too; the foot mesh's ankle fills in)
    // bare shins: the photo skin, except the photo body's shoes' ankle collars (below uFace.w: no skin texture of their own)
    if (clPart == 4 && clCt >= 1) { c = clSkin; clRough = 0.62; clTex = smoothstep(uFace.w, uFace.w + 0.006, clP.y); }
    if (clPart == 4 && clCt >= 1 && uBot.z > 0.0) { float k = clBand(clP.y, 0.0, uBot.z, clWy); c = mix(c, uSock, k); clTex *= 1.0 - k; }      // socks
    if (clPart == 4 && clCt >= 1 && (clBf & 2) != 0) { float k = clBand(clP.y, 0.0, 0.19, clWy); c = mix(c, partColors[5], k); clTex *= 1.0 - k; } // boots
  }
  clCol = c;
} else if (clPart == 5) {
  // ---------------------------------------------------------------- shoes
  if ((clBf & 1) != 0) {                                                                          // thongs over bare feet
    vec2 f = vec2(clAx - 0.103, clP.z);
    float s = min(clSeg(f, vec2(-0.012, 0.128), vec2(0.036, 0.058)), clSeg(f, vec2(-0.012, 0.128), vec2(-0.040, 0.062)));
    if (clP.y < 0.021) clCol = uShoe2;
    else if (s < 0.0095 && clP.y < 0.08) clCol = uShoe2 * 0.9;
  } else {
    if ((clBf & 8) != 0) clCol = mix(clCol, uShoe2, clBand(clP.y, -1.0, 0.026, clWy));            // sneaker soles
    if ((clBf & 2) != 0) clCol *= 1.0 - 0.55 * clBand(clP.y, -1.0, 0.016, clWy);                  // boot soles
  }
  if (uBare > 3.5) discard;                                                                       // (4: the player: real feet + thongs are meshes, src/weapons.js)
  if (uBare > 0.5) {                                                                              // a thong / shoe thrown off this foot
    int bareSide = int(uBare + 0.5);
    if (((bareSide & 1) != 0 && clP.x > 0.0) || ((bareSide & 2) != 0 && clP.x <= 0.0)) { clCol = clSkin; clRough = 0.62; }
  }
} else if (clPart == 10) {
  // ---------------------------------------------------------------- runtime hats: a darker band round the crown
  clCol *= 1.0 - uHat.z * clBand(clP.y, uHat.x, uHat.y, clWy);
  clRough = 0.82;
}
if (clPart == 0 && (clTf & 768) != 0) {
  // ---------------------------------------------------------------- a rain jacket's high collar zipped up the neck; gloves
  float ct = mix(1.545, 1.512, smoothstep(-0.02, 0.04, clP.z));                 // the collar's top: up under the jaw
  if ((clTf & 256) != 0 && !clArm && clP.y > 1.40 && clP.y < ct && clAx < 0.105) {
    clCol = partColors[1] * (1.0 - 0.16 * clBand(clP.y, ct - 0.012, 2.0, clWy)); clTex = 0.0; clRough = 0.8;
  }
  if ((clTf & 512) != 0 && clArm) { clCol = vec3(0.03, 0.03, 0.032); clTex = 0.0; clRough = 0.62; }
}
if (uFace.x > 0.5 && (clPart == 0 || (clPart >= 6 && clPart <= 8)) && clP.y > 1.59 && clP.y < 1.67 && clP.z > -0.045) {
  // ---------------------------------------------------------------- sunnies
  int clFF = int(uFace.z + 0.5);
  bool clWrap = (clFF & 1) != 0;                                                // wraparound shield: one lens across both eyes
  float r = clWrap ? pow(pow(clAx / 0.066, 4.0) + pow(abs(clP.y - 1.638) / 0.0150, 4.0), 0.25)
                   : length(vec2((clAx - 0.031) / 0.0265, (clP.y - 1.634) / 0.0168));
  float wr = clWy / (clWrap ? 0.0150 : 0.0168) + 0.03;
  float lens = clP.z > 0.03 ? 1.0 - smoothstep(1.0 - wr, 1.0 + wr, r) : 0.0;
  float rim = clP.z > 0.03 ? clBand(r, 0.9, 1.15, wr) : 0.0;
  float bridge = clWrap ? 0.0 : clBand(clAx, -1.0, 0.009, clWx) * clBand(clP.y, 1.638, 1.646, clWy) * step(0.05, clP.z);
  float temple = step(0.064, clAx) * clBand(clP.y, 1.637, 1.646, clWy) * step(-0.035, clP.z);
  clCol = mix(clCol, uLens, lens);
  clCol = mix(clCol, (clFF & 2) != 0 ? vec3(0.9) : uLens * 0.35, max(max(rim, bridge), temple));
  clRough = mix(clRough, 0.1, max(lens, rim));
  clTex *= 1.0 - max(max(lens, rim), max(bridge, temple));
}
if ((int(uFace.z + 0.5) & 4) != 0 && clPart == 0 && clP.z > 0.07 && clP.y > 1.562 && clP.y < 1.598) {
  // ---------------------------------------------------------------- a thin mo over the top lip, ends drooping
  float my = 1.583 - 0.010 * (clAx / 0.025) * (clAx / 0.025);
  float mo = clBand(clP.y, my - 0.0032, my + 0.0032, clWy) * (1.0 - smoothstep(0.022, 0.027, clAx));
  mo *= 0.72 + 0.28 * clNoise(vec3(clP.x * 900.0, clP.y * 300.0, 1.0));
  clCol = mix(clCol, partColors[8] * 0.7, mo * 0.9);
  clTex *= 1.0 - mo * 0.9;
}
#ifdef USE_MAP
// photo-textured bodies (the MakeHuman people): bare skin shows the texture, the outfit is painted over the rest
diffuseColor.rgb = mix(vColor.rgb * clCol, diffuseColor.rgb * uSkinT, clTex);   // (uSkinT: the person's tone on the photo skin)
#else
diffuseColor.rgb *= clCol;
#endif
if (uGrime.x > 0.0) {
  // ---------------------------------------------------------------- living rough (look.grime / sores / tattoo / ribs: the crackheads, f0022)
  // grime in blotches, worst on the feet, shins, hands and forearms; a sallow cast on the skin; ribs showing on a bare
  // chest; scabs and sores; faded home-made tattoos on the arms and chest; dark sunken eyes. Clothes get the same grime.
  float gn = clNoise(clP * 7.0) * 0.55 + clNoise(clP * 19.0 + 3.1) * 0.3 + clNoise(clP * 53.0 + 7.7) * 0.15;
  float low = 1.0 - smoothstep(0.15, 0.75, clP.y), hand = clArm ? smoothstep(0.28, 0.6, clAt) : 0.0;
  float dirt = clamp(smoothstep(0.36, 0.66, gn) * 0.9 + 0.55 * max(low, hand), 0.0, 1.0) * uGrime.x;
  vec3 grime = vec3(0.26, 0.2, 0.14);
  vec3 g = diffuseColor.rgb;
  if (clTex > 0.0) {
    vec3 c = g * mix(vec3(1.0), vec3(0.93, 0.92, 0.74), 0.6 * uGrime.x);                  // sallow
    c = mix(c, c * grime * 1.9, dirt * 0.8);
    if (uGrime.w > 0.0 && clPart == 1 && !clArm && clP.y > 1.10 && clP.y < 1.34) {          // ribs: shadowed grooves down the chest and sides
      float r = 0.5 + 0.5 * cos((clP.y - 1.10 + 0.12 * clAx) / 0.036 * 6.2832);         // (curving down to the sides)
      c *= 1.0 - uGrime.w * 0.15 * smoothstep(0.7, 1.0, r) * smoothstep(0.045, 0.1, clAx) * (clFront ? 1.0 : 0.4);
    }
    if (uGrime.y > 0.0) {                                                                  // scabs and sores
      float sn = clNoise(clP * 75.0 + 1.7) * clNoise(clP * 9.0 + 4.4) * 1.6, sore = smoothstep(0.80, 0.84, sn) * uGrime.y;
      c = mix(c, c * vec3(0.9, 0.62, 0.55), smoothstep(0.66, 0.80, sn) * uGrime.y * 0.6);    // red round them
      c = mix(c, vec3(0.36, 0.09, 0.06), sore * 0.9);
    }
    if (uGrime.z > 0.0 && (clArm || clPart == 2 || (clPart == 1 && clP.y > 1.18))) {     // faded tattoos in patches
      float tpatch = smoothstep(0.52, 0.6, clNoise(clP * 5.0 + 9.3));
      float tn = clNoise(vec3(clP.x * 34.0, clP.y * 13.0, clP.z * 34.0) + 4.2), tw = fwidth(tn) + 0.02;
      float ink = (1.0 - smoothstep(0.0, tw * 1.6, abs(tn - 0.5))) * tpatch * uGrime.z;
      c = mix(c, vec3(0.13, 0.19, 0.22), ink * 0.8);
    }
    if (clPart == 0 && clP.z > 0.05 && clP.y > 1.600 && clP.y < 1.664) {                    // dark, sunken eyes
      float e = (1.0 - smoothstep(0.0, 0.03, abs(clP.y - 1.627))) * (1.0 - smoothstep(0.045, 0.065, clAx));
      c *= 1.0 - 0.5 * e * uGrime.x;
    }
    g = mix(g, c, clTex);
  }
  diffuseColor.rgb = mix(g, g * grime * 2.0, dirt * 0.55 * (1.0 - clTex));               // filthy clothes
}`;

// Bones for vLimb (arm / leg weights). Contiguous in human.glb; recomputed from names in case the rig changes.
const BONE_IDX = new THREE.Vector4(5, 10, 11, 16);
let boneIdxDone = false;
function boneIdx(skeleton) {
  if (boneIdxDone || !skeleton) return;
  boneIdxDone = true;
  const n = skeleton.bones.map(b => b.name), at = s => n.indexOf(s);
  const arms = ['upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR'].map(at), legs = ['thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'].map(at);
  const span = a => (a.every(i => i >= 0) && Math.max(...a) - Math.min(...a) === a.length - 1) ? [Math.min(...a), Math.max(...a)] : null;
  const sa = span(arms), sl = span(legs);
  if (sa && sl) BONE_IDX.set(sa[0], sa[1], sl[0], sl[1]);
}

/** One per person (uniforms only); every civilian shares the 'cloth-v1' program and the print atlas. */
export function clothMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0, vertexColors: true });
  const U = {
    partColors: { value: PARTS.map(() => new THREE.Color(1, 1, 1)) },
    uTop: { value: new THREE.Vector4() }, uBot: { value: new THREE.Vector4() }, uFace: { value: new THREE.Vector4() }, uHat: { value: new THREE.Vector4() },
    uPrintB: { value: new THREE.Vector4() }, uPrintF: { value: new THREE.Vector4() }, uGrime: { value: new THREE.Vector4() },
    uC2: { value: new THREE.Color() }, uC3: { value: new THREE.Color() }, uB2: { value: new THREE.Color() }, uSock: { value: new THREE.Color() },
    uShoe2: { value: new THREE.Color() }, uLan: { value: new THREE.Color() }, uInk: { value: new THREE.Color() }, uInk2: { value: new THREE.Color() },
    uLens: { value: new THREE.Color() }, uSkinT: { value: new THREE.Color(1, 1, 1) },
    uSurfaceDetail: { value: 1 }, uTapeGlow: TAPE_GLOW, uBare: { value: 0 }, uFist: { value: new THREE.Vector2() },
    uPrintMap: { value: atlas().tex }, uBoneIdx: { value: BONE_IDX },
  };
  m.userData.partColors = U.partColors;   // (limeride.js / swat.js read the skin colour from here)
  m.userData.cloth = U;
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + CLOTH_VERT_COMMON)
      .replace('#include <begin_vertex>', '#include <begin_vertex>' + CLOTH_VERT_BEGIN);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>' + CLOTH_FRAG_COMMON)
      .replace('#include <color_fragment>', '#include <color_fragment>' + CLOTH_FRAG_MAIN)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clRough;')
      // the tape sends headlights back the way they came: brightest face-on to the camera
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(0.86, 0.88, 0.9) * (clGlow * uTapeGlow * (0.25 + 0.75 * max(dot(normal, normalize(vViewPosition)), 0.0)));');
  };
  m.customProgramCacheKey = () => 'cloth-surface-v3';
  return m;
}

// ------------------------------------------------------------------ look -> uniforms
const C = new THREE.Color();
const hexOr = (v, d) => (v === undefined || v === null || v === false ? d : v === true ? d : v);
/** Resolved garment description for a look (legacy fields: shorts, dress, longSleeve, sleeve, hivis, jersey, thongs, lanyard). */
function garment(look) {
  const team = TEAMS[look.team] || (look.jersey ? TEAMS.maroons : null);
  const dress = !!look.dress;
  const skirt = !!look.skirt && !dress;
  let sleeves = look.sleeves || (look.longSleeve ? 'long' : team ? team.sleeves : null);
  if (look.longSleeve) sleeves = 'long';
  const cut = look.cut || (look.shorts ? 'knee' : dress || skirt ? 'skirt' : 'long');
  let neck = look.neck || (team ? team.neck : null);
  if (sleeves === 'long' && (neck === 'singlet' || neck === 'bikini' || neck === 'swimsuit')) neck = 'crew';   // (a legacy longSleeve override)
  return { team, dress, skirt, sleeves, cut, neck };
}
export function applyLook(mat, look) {
  const U = mat.userData.cloth; if (!U) return;
  const G = garment(look), T = G.team;
  const pc = U.partColors.value, set = (name, c) => pc[PARTS.indexOf(name)].set(c);
  const skin = look.skin ?? 0xe0ac86;
  const shirt = T ? T.c : (look.jacket ?? look.shirt ?? 0xffffff);
  const pants = look.pants ?? 0x2b2b2b;
  const bareFore = !(G.sleeves === 'long');
  set('Skin', skin); set('Shirt', shirt);
  set('Sleeves', bareFore ? skin : (look.twoTone ?? look.sleeve ?? shirt));
  set('Pants', G.dress ? shirt : pants);
  set('Lower', G.cut === 'long' ? pants : skin);
  set('Shoes', look.thongs ? skin : (look.shoes ?? 0x222222));
  set('Eyes', look.eyeWhite ?? 0xf2efe8); set('Iris', look.iris ?? 0x3a2a1a); set('Brows', look.hair ?? 0x2a1d14);
  set('Lips', C.set(skin).multiplyScalar(0.72).getHex()); set('Other', look.hat ?? 0x888888);
  // top
  let flags = 0;
  if (look.lanyard) flags |= 1;
  if (look.hivis && look.tape !== false) flags |= 2;
  if (look.hivis && look.twoTone) flags |= 4;
  if (look.jacket) flags |= 8;
  if (look.placket) flags |= 16;
  if (look.trackTop) flags |= 64;
  if (look.chestBand) flags |= 128;
  if (G.dress) flags |= 32;
  // (look.courier: a delivery rider's hi-vis rain jacket - src/delivery.js; hiCollar, gloves, braces, panel: its options)
  if (look.hiCollar) flags |= 256;
  if (look.gloves) flags |= 512;
  if (look.braces) flags |= 1024;
  if (look.courier && look.panel != null) flags |= 2048;
  const tee = !!(T && look.teamTee);                // a fan tee: team colours, contrast rib and cuffs, the team's word on the chest
  const tp = tee ? TOP_PAT.teamtee : T ? T.pat : look.courier ? TOP_PAT.courier : look.hivis ? TOP_PAT.hivis : (TOP_PAT[look.pat] || 0);
  U.uTop.value.set(tp, SLEEVES[G.sleeves] || 0, NECK[G.neck] || 0, flags);
  U.uC2.value.set(T ? T.c2 : look.courier ? (look.panel ?? shirt) : look.jacket ? (look.shirt ?? 0xffffff) : look.hivis ? (look.twoTone ?? 0x1f2a44) : (look.shirt2 ?? 0xffffff));
  U.uC3.value.set(T ? T.c3 : look.jacket ? (look.tie ?? 0x7a1f3d) : (look.shirt3 ?? look.shirt2 ?? 0x2a2a2a));
  U.uLan.value.set(hexOr(look.lanyard, 0x1b4f9c));
  U.uGrime.value.set(look.grime || 0, look.sores || 0, look.tattoo || 0, look.ribs || 0);
  // prints
  const R = atlas().rect;
  const rb = T && !tee && R[look.team || 'maroons'];
  const rf = tee ? R[(look.team || 'maroons') + ':tee'] : T && T.front && R[(look.team || 'maroons') + ':front'];
  // (look.noPrint: the team's colours and pattern with no word or number on it - the player's Lions tee, f0020)
  if (rb && !look.noPrint) U.uPrintB.value.fromArray(rb); else U.uPrintB.value.set(0, 0, 0, 0);
  if (rf && !look.noPrint) U.uPrintF.value.fromArray(rf); else U.uPrintF.value.set(0, 0, 0, 0);
  U.uInk.value.set(T ? T.ink : 0xffffff); U.uInk2.value.set(T ? T.ink2 : 0x000000);
  // bottom
  let bf = 0;
  if (look.thongs) bf |= 1;
  if (look.boots) bf |= 2;
  if (look.stripe) bf |= 4;
  if (look.trackStripes) bf |= 32;
  if (look.sneakers) bf |= 8;
  if (G.dress || G.skirt) bf |= 16;                  // the skirt mesh is up: bare legs under it (people.js clears it when seated)
  const cut = G.skirt && look.skirtLen === 'mini' ? CUT.short : (CUT[G.cut] ?? 0);   // (seated: bare thighs below a mini)
  U.uBot.value.set(BOT_PAT[look.lpat] || 0, cut, look.socks ? (look.sockH ?? 0.2) : 0, bf);
  U.uB2.value.set(look.pants2 ?? 0xffffff);
  U.uSock.value.set(hexOr(look.socks, 0xffffff));
  U.uShoe2.value.set(look.thongs ? (look.thongCol ?? 0x1f4e79) : hexOr(look.sneakers, 0xf2f2f2));
  // face / hat
  // w: the top of the MakeHuman bodies' shoe meshes (m, rest pose); the leg skin starts there
  U.uFace.value.set(look.sunnies ? 1 : 0, look.skirtLen === 'mini' ? 0.70 : 0.565, (look.sunWrap ? 1 : 0) | (look.sunFrame === 'white' ? 2 : 0) | (look.mo ? 4 : 0), look.female ? 0.243 : 0.222);   // y: the skirt mesh's hem height
  U.uLens.value.set(hexOr(look.sunnies, 0x0d0f12));
  const hb = look.hat != null && HAT_BAND[look.hatType];
  if (hb && look.hatBand !== false) U.uHat.value.set(hb[0], hb[1], hb[2], 0); else U.uHat.value.set(0, 0, 0, 0);
}

// ------------------------------------------------------------------ runtime hats and skirts (skinned, shared geometry)
// They are SkinnedMeshes on the person's own skeleton and material (aPart 'Other' for hats, 'Pants' for skirts), so a hat
// or skirt costs one draw call and no new material. Geometry is in the body's rest-pose space (see CLOTH_FRAG_COMMON).
const GEO = {};
function skinGeo(g, part, weights) {
  const n = g.attributes.position.count, P = g.attributes.position;
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { const w = weights(P.getX(i), P.getY(i), P.getZ(i)); for (let k = 0; k < 4; k++) { si[i * 4 + k] = w[k * 2] || 0; sw[i * 4 + k] = w[k * 2 + 1] || 0; } }
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(n).fill(PARTS.indexOf(part)), 1));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  g.computeBoundingSphere();
  return g;
}
// (r, y) profiles, bottom -> top along the surface so the lathe faces outwards: brim underside, edge, brim top, crown, top
const HAT_PROFILE = {
  bucket: [[0.100, 1.684], [0.150, 1.640], [0.157, 1.643], [0.157, 1.650], [0.104, 1.696], [0.097, 1.768], [0.090, 1.806], [0.05, 1.818], [0.0, 1.820]],
  wide:   [[0.100, 1.688], [0.228, 1.656], [0.234, 1.660], [0.232, 1.666], [0.106, 1.698], [0.100, 1.770], [0.094, 1.822], [0.06, 1.834], [0.0, 1.836]],
  broad:  [[0.100, 1.688], [0.190, 1.645], [0.196, 1.648], [0.194, 1.655], [0.105, 1.698], [0.100, 1.765], [0.094, 1.810], [0.06, 1.822], [0.0, 1.824]],
};
function hatGeo(type, headIdx) {
  const k = 'hat:' + type;
  if (!GEO[k]) {
    const g = new THREE.LatheGeometry(HAT_PROFILE[type].map(([r, y]) => new THREE.Vector2(r, y)), 20);
    g.scale(1, 1, 1.08); g.translate(0, 0, -0.018);
    GEO[k] = markShared(skinGeo(g.toNonIndexed(), 'Other', () => [headIdx, 1]));
  }
  return GEO[k];
}
// Skirt / dress hem: elliptical rings (y, rx, rz, cz) from the waist to the hem; the lower rings follow the thighs a little.
const SKIRT_RINGS = {
  knee: [[1.03, 0.128, 0.087, -0.008], [0.95, 0.166, 0.102, -0.012], [0.86, 0.198, 0.12, -0.012], [0.76, 0.21, 0.138, -0.004], [0.66, 0.218, 0.158, 0.0], [0.555, 0.226, 0.182, 0.004]],
  mini: [[1.03, 0.128, 0.087, -0.008], [0.95, 0.166, 0.102, -0.012], [0.86, 0.198, 0.122, -0.012], [0.78, 0.208, 0.14, -0.004], [0.70, 0.214, 0.156, 0.0]],
};
function skirtGeo(len, idx) {
  const k = 'skirt:' + len;
  if (!GEO[k]) {
    const rings = SKIRT_RINGS[len], S = 22, pos = [], ix = [];
    for (const [y, rx, rz, cz] of rings) for (let s = 0; s <= S; s++) { const a = s / S * Math.PI * 2; pos.push(Math.sin(a) * rx, y, cz + Math.cos(a) * rz); }
    for (let r = 0; r < rings.length - 1; r++) for (let s = 0; s < S; s++) {
      const a = r * (S + 1) + s, b = a + S + 1;
      ix.push(a, b, a + 1, a + 1, b, b + 1);                   // counter-clockwise seen from outside
    }
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(ix); g.computeVertexNormals();
    g = g.toNonIndexed();
    GEO[k] = markShared(skinGeo(g, 'Pants', (x, y) => {
      const k2 = Math.min(0.45, Math.max(0, (0.9 - y) / 0.34 * 0.45));
      if (k2 <= 0) return [idx.hips, 1];
      const s = Math.max(-1, Math.min(1, x / 0.2)), mid = 0.3 * (1 - Math.abs(s));
      const wl = k2 * (Math.max(0, s) + mid), wr = k2 * (Math.max(0, -s) + mid);
      return [idx.hips, 1 - wl - wr, idx.thighL, wl, idx.thighR, wr];
    }));
  }
  return GEO[k];
}
/** The runtime garments' shared (skinned) geometries for a skeleton of the rig - the hats and the skirt hems - by name:
 *  { hat_bucket, hat_wide, hat_broad, skirt_knee, skirt_mini }. tools/bake_crowd.mjs bakes them into the far crowd's mesh. */
export function garmentGeometries(skeleton) {
  const bones = skeleton.bones, bi = n => Math.max(0, bones.findIndex(b => b.name === n));
  const idx = { hips: bi('hips'), thighL: bi('thighL'), thighR: bi('thighR') };
  return { hat_bucket: hatGeo('bucket', bi('head')), hat_wide: hatGeo('wide', bi('head')), hat_broad: hatGeo('broad', bi('head')),
    skirt_knee: skirtGeo('knee', idx), skirt_mini: skirtGeo('mini', idx) };
}
// A garment drawn with the body's material must have the body's colour format (RGBA in the rigs): a different format
// is a different shader variant, and three.js would swap the material's program at every hat and skirt, every frame
// (tools/perf/programs.js). Alpha 1: no visible change. One converted copy per garment geometry (they're shared).
const asBodyColour = new WeakMap();
function colourLike(body, geo) {
  const want = body.geometry.attributes.color?.itemSize, have = geo.attributes.color?.itemSize;
  if (!want || !have || want === have) return geo;
  let g = asBodyColour.get(geo)?.[want];
  if (!g) {
    g = geo.clone();                                   // (attributes are copied; garments are a few hundred vertices)
    const n = geo.attributes.position.count, src = geo.attributes.color, c = new Float32Array(n * want).fill(1);
    for (let i = 0; i < n; i++) for (let k = 0; k < Math.min(want, have); k++) c[i * want + k] = src.array[i * have + k];
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, want));
    asBodyColour.set(geo, { ...asBodyColour.get(geo), [want]: markShared(g) });
  }
  return g;
}
function bindExtra(body, geo, name, shadows) {
  const m = new THREE.SkinnedMesh(colourLike(body, geo), body.material);
  m.name = name; m.frustumCulled = false; m.castShadow = shadows;
  m.position.copy(body.position); m.quaternion.copy(body.quaternion); m.scale.copy(body.scale);
  body.parent.add(m);
  m.bind(body.skeleton, body.bindMatrix);
  return m;
}

// A delivery rider's insulated bag: a box on the back in the bind pose (the body faces +Z, its back is at z -0.03..-0.07;
// the rig's Backpack spans y 1.0-1.5), rigid on the chest with a little spine, in its own plain material (the cloth
// shader's parts would colour it like a hat).
const bagMats = new Map();
function bagMat(hex) {
  let m = bagMats.get(hex);
  if (!m) bagMats.set(hex, m = markShared(new THREE.MeshStandardMaterial({ color: hex, roughness: 0.62, metalness: 0.02 })));
  return m;
}
function bagGeo(chestIdx, spineIdx) {
  const k = 'bag';
  if (!GEO[k]) {
    const g = new THREE.BoxGeometry(0.40, 0.44, 0.32, 1, 1, 1);
    // (on the shoulder blades: the MakeHuman bodies' backs are at z -0.03 (lumbar) .. -0.073 (shoulder blades); at
    //  -0.295 the bag stood 5-9 cm off them)
    g.translate(0, 1.24, -0.238);
    const lid = new THREE.BoxGeometry(0.41, 0.03, 0.33); lid.translate(0, 1.47, -0.238);     // (the lid's lip)
    // UVs as the bag art is laid out (src/delivery.js bagTexture): the sides show the face art (v 0.125..1), the top,
    // the base and the lid's lip the plain strip under it
    const bagUV = (geo, plain) => {
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const f = Math.floor(i / 6);                                                            // +x -x +y -y +z -z
        if (plain || f === 2 || f === 3) uv.setXY(i, 0.3 + uv.getX(i) * 0.4, 0.02 + uv.getY(i) * 0.08);
        else uv.setXY(i, uv.getX(i), 0.125 + uv.getY(i) * 0.875);
      }
      return geo;
    };
    const merged = mergeGeos([bagUV(g.toNonIndexed(), false), bagUV(lid.toNonIndexed(), true)]);
    // (its lower half follows the spine more than the chest: bent over the bars, a chest-rigid bag swung its base ~16 cm
    //  off the rider's back)
    GEO[k] = markShared(skinGeo(merged, 'Other', (x, y) => { const c = Math.min(1, Math.max(0.15, (y - 1.02) / 0.42)); return [chestIdx, c, spineIdx, 1 - c]; }));
  }
  return GEO[k];
}
function mergeGeos(list) {
  const pos = [], nor = [], uv = [], hasUV = list.every(g => g.attributes.uv);
  for (const g of list) { pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); if (hasUV) uv.push(...g.attributes.uv.array); }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); m.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  if (hasUV) m.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));   // (a textured bag: src/delivery.js look.bagMat)
  return m;
}
function bindProp(body, geo, mat, name, shadows) {
  const m = new THREE.SkinnedMesh(geo, mat);
  m.name = name; m.frustumCulled = false; m.castShadow = shadows;
  m.position.copy(body.position); m.quaternion.copy(body.quaternion); m.scale.copy(body.scale);
  body.parent.add(m);
  m.bind(body.skeleton, body.bindMatrix);
  return m;
}

// ------------------------------------------------------------------ dressing a person
const ACCESSORIES = ['Hair_Short', 'Hair_Long', 'Hair_Bun', 'Hair_Messy', 'HairF_Short', 'HairF_Long', 'HairF_Bun', 'HairF_Messy',
  'Beard', 'Hood', 'Cap', 'Backpack', 'Guitar', 'Bottle'];
const accCache = new Map();
function accMat(src, color) {
  const k = src.name + ':' + color;
  let m = accCache.get(k);
  if (!m) { m = src.clone(); m.color = new THREE.Color(color); accCache.set(k, markShared(m)); }
  return m;
}
/**
 * Dress a person built by assets.js makePerson (P = {root, mixer, actions}) for `look`: the visible body gets this
 * person's cloth material, accessories are shown / recoloured, hats and skirts are added or removed. Safe to call
 * again with a new look (people are re-dressed when the crowd recycles them); SERT looks are left alone.
 * Returns the state object kept on the Human (P.cloth).
 */
export function dressPerson(P, look, shadows = true) {
  const H = A.human; if (!H || !P || look.sert || P.sertVariant) return null;
  const root = P.root;
  const S = P.cloth || (P.cloth = { mat: null, hat: null, skirt: null, bag: null, bodies: [root.getObjectByName('BodyMerged'), root.getObjectByName('BodyFMerged')] });
  const female = !!(look.female && H.hasF);
  const [bm, bf] = S.bodies, body = female && bf ? bf : bm, other = body === bm ? bf : bm;
  if (!body) return null;
  if (!S.mat) S.mat = clothMaterial();
  // the MakeHuman people: the body shape for the look's build, and the photo skin for their background and age
  S.base = S.base || new Map();
  if (!S.base.has(body)) S.base.set(body, body.geometry);
  const geo = bodyShape(female, look.build) || S.base.get(body);
  if (body.geometry !== geo) body.geometry = geo;
  const skin = pickSkin(look), skinMap = skin ? skin.map : bodySkinMap(body);
  if (S.mat.map !== skinMap) { S.mat.map = skinMap; S.mat.needsUpdate = true; }
  boneIdx(body.skeleton);
  if (other) other.visible = false;
  body.visible = true; body.material = S.mat; body.castShadow = shadows;
  applyLook(S.mat, look);
  // the photo skin, tinted to the person's tone; the plain skin (shoe collars) is that skin's average in the same tone
  const CU = S.mat.userData.cloth;
  if (skin) { CU.uSkinT.value.copy(skin.tint); CU.partColors.value[0].setRGB(skin.avg[0] * skin.tint.r, skin.avg[1] * skin.tint.g, skin.avg[2] * skin.tint.b); }
  else CU.uSkinT.value.setRGB(1, 1, 1);
  // rig accessories (hair / cap / beard / hood / backpack / guitar / bottle)
  const hatType = look.hat != null ? (HAT_PROFILE[look.hatType] ? look.hatType : 'cap') : null;
  const want = new Set();
  if (look.hood) want.add('Hood');
  else {
    let hs = look.hairStyle;
    if (hatType && hatType !== 'cap' && hs === 'bun') hs = 'long';          // no bun through a hat crown
    want.add(look.messy ? 'Hair_Messy' : { short: 'Hair_Short', long: 'Hair_Long', bun: 'Hair_Bun' }[hs] || 'Hair_Short');
    if (hatType === 'cap') want.add('Cap');
  }
  if (look.beard) want.add('Beard');
  if (look.backpack) want.add('Backpack');
  if (look.guitar) want.add('Guitar');
  if (look.bottle) want.add('Bottle');
  for (const n of [...want]) { const f = hairFor(root, n, female); if (f !== n) { want.delete(n); want.add(f); } }
  for (const name of ACCESSORIES) {
    const o = root.getObjectByName(name);
    if (!o) continue;
    o.visible = want.has(name);
    if (!o.visible) continue;
    const color = name.startsWith('Hair') || name === 'Beard' ? look.hair : name === 'Hood' ? look.hood : name === 'Cap' ? look.hat : name === 'Backpack' ? look.backpack : null;
    // (hair and beards: one material per style, the colour on the geometry - assets.js colourHair)
    o.traverse(m => { if (m.isMesh) { if (color != null) { if (isHairPart(name)) colourHair(m, color); else m.material = accMat(m.material, color); } m.castShadow = shadows; } });
  }
  // runtime hat
  const bones = body.skeleton.bones, bi = n => Math.max(0, bones.findIndex(b => b.name === n));
  if (S.hat && (S.hat.userData.type !== hatType || S.hat.parent !== body.parent || S.hat.skeleton !== body.skeleton)) { S.hat.parent?.remove(S.hat); S.hat = null; }
  if (hatType && hatType !== 'cap') {
    if (!S.hat) { S.hat = bindExtra(body, hatGeo(hatType, bi('head')), 'cloth_hat', shadows); S.hat.userData.type = hatType; }
    S.hat.visible = true;
  }
  // a delivery rider's insulated bag (look.deliveryBag: its colour)
  if (S.bag && (S.bag.parent !== body.parent || S.bag.skeleton !== body.skeleton)) { S.bag.parent?.remove(S.bag); S.bag = null; }
  // (look.bagMat: the bag's own material - the delivery riders' quilted bags with reflective strips, src/delivery.js)
  if (look.deliveryBag != null) {
    const bm = look.bagMat || bagMat(look.deliveryBag);
    if (!S.bag) S.bag = bindProp(body, bagGeo(bi('chest'), bi('spine')), bm, 'cloth_bag', shadows);
    S.bag.material = bm; S.bag.visible = true;
  } else if (S.bag) S.bag.visible = false;
  // skirt / dress hem (women's bodies only; the painted thighs stand in while sitting)
  const G = garment(look), len = (G.dress || G.skirt) ? (look.skirtLen === 'mini' ? 'mini' : 'knee') : null;
  if (S.skirt && (S.skirt.userData.len !== len || S.skirt.parent !== body.parent || S.skirt.skeleton !== body.skeleton)) { S.skirt.parent?.remove(S.skirt); S.skirt = null; }
  if (len) {
    if (!S.skirt) { S.skirt = bindExtra(body, skirtGeo(len, { hips: bi('hips'), thighL: bi('thighL'), thighR: bi('thighR') }), 'cloth_skirt', shadows); S.skirt.userData.len = len; }
    S.skirt.visible = true;
  }
  return S;
}

// ------------------------------------------------------------------ the same look for the GPU crowd (src/crowd)
// What a mid-distance / far-off person drawn by src/crowd/render.js wears: the colours dressPerson / applyLook give the
// rig (sRGB 0xRRGGBB, in src/crowd/format.js PARTS order), which pieces show (bits of format.js GROUPS: the body by sex,
// the hair, hats, hood, pack and skirt dressPerson would show) and the garment codes the crowd shader cuts sleeves,
// necklines and hems with: sleeves (0-7) | neck << 3 | cut << 6 | flags << 9 (1 hi-vis two-tone, 2 jacket over the hips,
// 4 bare legs under a skirt / dress, 8 boots, 16 thongs, 32 a mini's hem). Patterns are folded into their mean colour.
const _cc = new THREE.Color();
const srgb = (v, d = 0x888888) => (v === undefined || v === null || v === false ? d : v === true ? d : v);
export function crowdLookParams(look, groups) {
  const G = garment(look), T = G.team;
  const female = !!(look.female && A.human?.hasF);
  const skinHex = look.skin ?? 0xe0ac86;
  const sk = pickSkin(look);
  const skin = sk ? _cc.setRGB(sk.avg[0] * sk.tint.r, sk.avg[1] * sk.tint.g, sk.avg[2] * sk.tint.b).getHex() : skinHex;
  const shirt = T ? T.c : (look.jacket ?? look.shirt ?? 0xffffff);
  const tee = !!(T && look.teamTee);
  const tp = tee ? TOP_PAT.teamtee : T ? T.pat : look.courier ? TOP_PAT.courier : look.hivis ? TOP_PAT.hivis : (TOP_PAT[look.pat] || 0);
  const c2 = T ? T.c2 : look.courier ? (look.panel ?? shirt) : look.jacket ? (look.shirt ?? 0xffffff) : look.hivis ? (look.twoTone ?? 0x1f2a44) : (look.shirt2 ?? 0xffffff);
  // a patterned top reads as a mix of its colours from a distance
  const mix = (a, b, k) => { const x = new THREE.Color(a), y = new THREE.Color(b); return x.lerp(y, k).getHex(); };
  const top = tp >= 1 && tp <= 7 && !look.jacket ? mix(shirt, c2, tp === 7 ? 0.1 : tp === 2 ? 0.25 : 0.4) : shirt;
  const pants = look.pants ?? 0x2b2b2b;
  const bareFore = !(G.sleeves === 'long');
  const sleeve = bareFore ? skin : (look.twoTone ?? look.sleeve ?? shirt);
  const pantsC = G.dress ? shirt : pants;
  const lower = G.cut === 'long' ? pants : skin;
  const shoes = look.thongs ? skin : (look.shoes ?? 0x222222);
  const colours = [skin, top, c2, sleeve, pantsC, lower, shoes, look.eyeWhite ?? 0xf2efe8, look.iris ?? 0x3a2a1a, srgb(look.hair, 0x2a1d14),
    _cc.set(skinHex).multiplyScalar(0.72).getHex(), srgb(look.hat, 0x888888), srgb(look.hood, 0x404850), srgb(look.backpack, 0x333333)];
  // ([skin, shirt, c2, sleeves, pants, lower, shoes, eyes, iris, hair, lips, hat, hood, pack]: render.js packs what it uses)
  let flags = 0;
  if (look.hivis && look.twoTone) flags |= 1;
  if (look.jacket) flags |= 2;
  if (G.dress || G.skirt) flags |= 4;
  if (look.boots) flags |= 8;
  if (look.thongs) flags |= 16;
  if (look.skirtLen === 'mini') flags |= 32;
  const cut = G.skirt && look.skirtLen === 'mini' ? CUT.short : (CUT[G.cut] ?? 0);
  const codes = (SLEEVES[G.sleeves] || 0) | ((NECK[G.neck] || 0) << 3) | (cut << 6) | (flags << 9);
  // the pieces (as dressPerson shows them)
  let mask = 0;
  const on = name => { const i = groups[name]; if (i !== undefined) mask |= 1 << i; };
  on(female ? 'body_f' : 'body_m');
  const hatType = look.hat != null ? (HAT_PROFILE[look.hatType] ? look.hatType : 'cap') : null;
  const sx = female ? '_f' : '_m';
  if (look.hood) on('hood');
  else {
    let hs = look.hairStyle;
    if (hatType && hatType !== 'cap' && hs === 'bun') hs = 'long';
    on('hair_' + (look.messy ? 'messy' : { short: 'short', long: 'long', bun: 'bun' }[hs] || 'short') + sx);
    if (hatType === 'cap') on('cap');
  }
  if (hatType && hatType !== 'cap') on('hat_' + hatType);
  if (look.beard) on('beard');
  if (look.backpack) on('backpack');
  if (G.dress || G.skirt) on(look.skirtLen === 'mini' ? 'skirt_mini' : 'skirt_knee');
  return { colours, codes, mask, female };
}

// ------------------------------------------------------------------ a hat off a head (src/moments.js: the wind takes it)
const looseMats = new Map(), looseGeos = new Map();   // (shared: a blown-off hat is dropped without a dispose, src/moments.js)
const looseGeo = (k, make) => { let g = looseGeos.get(k); if (!g) looseGeos.set(k, g = markShared(make())); return g; };
/** a hat on its own, the shape and colour of the one this look wears, centred on its base (null: no hat) */
export function looseHat(look) {
  const type = look?.hat != null ? (HAT_PROFILE[look.hatType] ? look.hatType : 'cap') : null;
  if (!type) return null;
  let mat = looseMats.get(look.hat);
  if (!mat) looseMats.set(look.hat, mat = markShared(new THREE.MeshStandardMaterial({ color: look.hat, roughness: 0.8, side: THREE.DoubleSide })));
  const g = new THREE.Group();
  if (type === 'cap') {
    const dome = new THREE.Mesh(looseGeo('dome', () => new THREE.SphereGeometry(0.1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)), mat);
    dome.scale.set(1.05, 0.75, 1.15);
    const peak = new THREE.Mesh(looseGeo('peak', () => new THREE.CylinderGeometry(0.1, 0.1, 0.008, 16, 1, false, -Math.PI / 2, Math.PI)), mat);
    peak.scale.set(1, 1, 0.8); peak.position.set(0, 0.004, 0.1);
    g.add(dome, peak);
  } else {
    const prof = HAT_PROFILE[type], base = prof[0][1];
    const lathe = looseGeo('lathe:' + type, () => new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y - base)), 20));
    g.add(new THREE.Mesh(lathe, mat));
  }
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.userData.type = type;
  return g;
}
/** hide (or show again) the hat a dressed person wears: the rig's Cap or the runtime hat (P: the Human's glb) */
export function hatOff(P, off) {
  if (!P?.root) return;
  if (P.cloth?.hat) P.cloth.hat.visible = !off;
  const cap = P.root.getObjectByName('Cap');
  if (cap && off && cap.visible) { cap.visible = false; cap.userData.hatOff = true; }
  else if (cap && !off && cap.userData.hatOff) { cap.visible = true; cap.userData.hatOff = false; }
}

// ------------------------------------------------------------------ the crackheads (main.js Crackhead)
// Shirtless, filthy and wired, every one of them (map fault f0022): no top (neck 'bare'), ribs showing on a thin frame,
// grime worst on the feet, hands and shins (look.grime), scabs and sores (sores), faded home-made tattoos on three in
// four (tattoo), dark sunken bloodshot eyes, matted hair and mostly a scraggly beard, grubby trackies or shorts,
// thongs or wrecked runners. rng: () => [0, 1).
export { crackheadLook } from './crowdlook.js';   // (in src/crowdlook.js since 2026-11-09: the train's crackhead is the same man - src/rail/crackhead.js)

// ------------------------------------------------------------------ player wardrobe
const PLAYER_BASE = { skin: 0xe0ac86, hair: 0x3b2616, hairStyle: 'short', iris: 0x3a2a1a };
const kit = (team, extra = {}) => ({ ...PLAYER_BASE, team, shirt: TEAMS[team].c, pants: 0x1a1a1a, cut: 'knee', shoes: 0xf2f2f2, sneakers: 0xf7f7f7, socks: 0xffffff, sockH: 0.14, ...extra });
export const OUTFITS = [
  { id: 'default', name: 'Maroon tee & shorts', look: { ...PLAYER_BASE, shirt: 0x7a1f3d, pants: 0x1a1a1a, shorts: true, shoes: 0xf4f4f4 } },
  { id: 'broncos', name: 'Stallions jersey (maroon & gold)', team: 'broncos', look: kit('broncos') },
  { id: 'maroons', name: 'Queenslander Origin jersey', team: 'maroons', look: kit('maroons') },
  { id: 'lions', name: 'Bin Chooks guernsey', team: 'lions', look: kit('lions', { pants: 0xffffff }) },
  { id: 'reds', name: 'Fire Ants rugby jersey', team: 'reds', look: kit('reds', { pants: 0x0d1f3c }) },
  { id: 'roar', name: 'Cyclones soccer kit', team: 'roar', look: kit('roar', { pants: 0x151515, socks: 0xf26b1d, sockH: 0.3 }) },
  { id: 'heat', name: 'Swelter cricket shirt', team: 'heat', look: kit('heat', { pants: 0x0b5963, cut: 'long' }) },
  { id: 'dolphins', name: 'Pelicans jersey', team: 'dolphins', look: kit('dolphins', { pants: 0x3d5a80, lpat: 'denim' }) },
  { id: 'tradie', name: 'Hi-vis tradie', look: { ...PLAYER_BASE, hivis: true, shirt: 0xff6a13, twoTone: 0x1f2a44, tape: true, neck: 'collar', placket: true, sleeves: 'long', pants: 0x1f2a44, cut: 'knee', boots: true, shoes: 0x8b5a2b, socks: 0x3a3a3a, sockH: 0.25, sunnies: true } },
  { id: 'office', name: 'CBD office (rolled sleeves)', look: { ...PLAYER_BASE, shirt: 0xdce8f5, neck: 'collar', placket: true, sleeves: 'rolled', lanyard: 0x7a1f3d, pants: 0x2b3445, shoes: 0x3b2616 } },
  // (the one you start in, every game: map fault f0020. The Lions colours - maroon, blue collar and cuffs, a gold band
  //  across the chest - and no word, crest or logo on it)
  { id: 'lionstee', name: 'Bin Chooks-colours tee & shorts', team: 'lions', look: kit('lions', { teamTee: true, noPrint: true, chestBand: true, neck: 'crew', sleeves: 'short', pants: 0x2b3445 }) },
  { id: 'broncostee', name: 'Stallions tee & shorts', team: 'broncos', look: kit('broncos', { teamTee: true, neck: 'crew', sleeves: 'short', pants: 0x1a1a1a }) },
  { id: 'beach', name: 'Streets Beach (boardies & thongs)', look: { ...PLAYER_BASE, shirt: 0xffffff, neck: 'singlet', sleeves: 'none', pants: 0x1f4e79, cut: 'knee', lpat: 'boardies', pants2: 0xf2c14e, thongs: true, thongCol: 0x1f4e79, sunnies: true } },
];
const KEY = 'brisvegas.outfit';
// Every game starts in the Lions-colours tee (map fault f0020: "make me always start wearing the Lions shirt"); C still
// changes it for the session (the choice is saved under KEY, but no longer read at start)
export const START_OUTFIT = 'lionstee';
let current = Math.max(0, OUTFITS.findIndex(o => o.id === START_OUTFIT));
/** The player's outfit look (a fresh copy). The player always wears thongs (2026-10-24, the owner: they are the
 *  throwable footwear, src/weapons.js), whatever the outfit: no socks, boots or runners. */
export function playerLook() {
  const L = OUTFITS[current].look;
  return { ...L, thongs: true, thongCol: L.thongCol ?? 0x1f4e79, boots: false, sneakers: undefined, socks: undefined, sockH: 0 };
}
export function currentOutfit() { return OUTFITS[current]; }
/** Any outfit's look as the player wears it (playerLook's rules), without changing the player's: another player online
 *  in their outfit (src/multiplayer/feel.js - the room passes only the id). -> null for an unknown id */
export function outfitLook(id) {
  const O = OUTFITS.find(o => o.id === id); if (!O) return null;
  const L = O.look;
  return { ...L, thongs: true, thongCol: L.thongCol ?? 0x1f4e79, boots: false, sneakers: undefined, socks: undefined, sockH: 0 };
}
/** every outfit id (the save validates against them: src/savegame.js known.outfitIds) */
export const OUTFIT_IDS = Object.freeze(OUTFITS.map(o => o.id));
/** the save listens here (src/saveflow.js): called with the outfit id after every change the player makes */
export const outfitHooks = { changed: null };
/** Continue puts the saved outfit back, quietly (no panel, no legacy key write). -> the outfit, or null for an unknown id */
export function applyOutfit(human, id) {
  const i = OUTFITS.findIndex(o => o.id === id); if (i < 0) return null;
  current = i;
  if (human && human.dress) human.dress(playerLook());
  return OUTFITS[current];
}

let panel = null, panelT = 0;
function showPanel() {
  if (typeof document === 'undefined') return;
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'wardrobe';
    Object.assign(panel.style, { position: 'fixed', right: '18px', top: '50%', transform: 'translateY(-50%)', zIndex: 30, padding: '10px 12px 8px',
      background: 'rgba(12,14,18,0.78)', color: '#fff', font: '13px/1.35 "Segoe UI", Arial, sans-serif', borderRadius: '8px', minWidth: '250px',
      boxShadow: '0 4px 18px rgba(0,0,0,0.35)', pointerEvents: 'none', transition: 'opacity 0.25s' });
    (document.getElementById('stage') || document.body).appendChild(panel);   // (#stage: turns with the game on a phone held upright)
  }
  const hex = c => '#' + c.toString(16).padStart(6, '0');
  const sw = o => { const T = TEAMS[o.team]; const cs = T ? [T.c, T.c2, T.c3] : [o.look.shirt, o.look.twoTone ?? o.look.shirt2 ?? o.look.pants, o.look.pants]; return cs.map(c => `<span style="display:inline-block;width:10px;height:14px;background:${hex(c)};margin-right:1px;border-radius:2px"></span>`).join(''); };
  panel.innerHTML = '<div style="font-weight:700;letter-spacing:.08em;font-size:11px;opacity:.75;margin-bottom:6px">WARDROBE</div>' +
    OUTFITS.map((o, i) => `<div style="padding:2px 6px;border-radius:4px;${i === current ? 'background:rgba(255,255,255,0.18);font-weight:700' : 'opacity:.72'}">${sw(o)} <span style="margin-left:6px">${o.name}</span></div>`).join('') +
    '<div style="font-size:11px;opacity:.6;margin-top:6px">C next · Shift+C back · saved</div>';
  panel.style.opacity = '1';
  clearTimeout(panelT);
  panelT = setTimeout(() => { if (panel) panel.style.opacity = '0'; }, 3200);
}
/** Next / previous outfit on the player's Human (re-dressed in place: works on foot, on a Lime, anywhere). */
export function cycleOutfit(human, dir = 1) {
  current = (current + (dir < 0 ? OUTFITS.length - 1 : 1)) % OUTFITS.length;
  try { localStorage.setItem(KEY, OUTFITS[current].id); } catch { /* storage blocked */ }
  if (human && human.dress) human.dress(playerLook());
  try { outfitHooks.changed?.(OUTFITS[current].id); } catch { /* the save's business */ }
  showPanel();
  return OUTFITS[current];
}
/** Pick an outfit by id (debug / tests). */
export function setOutfit(human, id) {
  const i = OUTFITS.findIndex(o => o.id === id); if (i < 0) return null;
  current = (i + OUTFITS.length - 1) % OUTFITS.length;
  return cycleOutfit(human, 1);
}
