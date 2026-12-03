// The city's night light on every lit surface, with no lights: one top-down light map (src/night/lightmap.js: the street
// lamps' pools, the shops' spill, the floodlights, the bridges) read once per pixel by every material three.js builds in
// from its own lit shaders (Lambert, Phong, Standard, Physical, Toon): the ground, the walls, the props, the cars and the
// people. It is one fetch and a few sums, only after dark. No extra draw call, no extra program, no light in the scene.
//
// How it reaches every material without touching each one - the bake's merged materials (src/stream/vmat.js), the road
// sets (src/textures.js), the cars (src/assets.js), the people, whatever a later feature adds - is this module's trick:
//   - the three.js shader chunks are edited once, here, before anything compiles;
//   - the shared uniforms get into each program through Material.prototype's onBeforeCompile, made an accessor that wraps
//     whatever a material sets. toString() of the wrapper gives the wrapped function's source, so three.js's default
//     program key is what it always was and no program is built twice.
// A ShaderMaterial (the sky, the water's foam, the crowd's own shaders) is left alone. Importing this file installs it.
//   setNightLight({ map, camera, box, k })     the map, the camera, the world box, how strongly it shows
import * as THREE from '../../vendor/three/three.module.js';

export const NIGHT_UNIFORMS = {
  uNightMap: { value: null },
  uNightCam: { value: new THREE.Matrix4() },      // the camera's world matrix (the camera's own: three.js keeps it current)
  uNightBox: { value: new THREE.Vector4(0, 0, 1, 1) },   // x0, z0, 1 / width, 1 / depth
  uNightK: { value: 0 },                          // 0 all day: the fetch is skipped
};

// Written in 'indirect diffuse' so it follows the surface's own colour and its metalness (mirror glass stays dark).
// The map keeps the square root of the light (precision in the dark, where the eye is); alpha is how far up a wall the
// light climbs: a street lamp's pool stops at the awnings, a floodlight goes up the tower. Ground under a floodlight
// mostly isn't lit by it (it points at the wall); a ceiling (an awning, a deck's underside) gets the street's bounce.
const NIGHT_PARS = /* glsl */`
uniform sampler2D uNightMap; uniform mat4 uNightCam; uniform vec4 uNightBox; uniform float uNightK;
`;
const NIGHT_MAIN = /* glsl */`
if (uNightK > 0.002) {
  vec3 nP = (uNightCam * vec4(geometryPosition, 1.0)).xyz;
  vec2 nUv = (nP.xz - uNightBox.xy) * uNightBox.zw;
  // (explicit mip levels: a sample inside this branch with implicit derivatives makes Direct3D's shader compiler rewrite
  //  the branch, which is slow on every program that first draws in play)
  float nLod = 0.5 * log2(max(dot(geometryPosition, geometryPosition) / 600000.0, 1.0));
  vec4 nM = textureLod(uNightMap, nUv, nLod);
  vec3 nB = textureLod(uNightMap, nUv, nLod + 5.0).rgb;   // (a small mip: the light bouncing round the street, so a lit block has no black gaps)
  float nA = nM.a, nH = 6.0 + nA * nA * 210.0;
  float nUp = dot(vec3(uNightCam[0].y, uNightCam[1].y, uNightCam[2].y), geometryNormal);
  float nS = nUp > 0.0 ? mix(0.8, 1.0 - 0.9 * nA, nUp) : mix(0.8, 0.35, -nUp);
  float nF = (1.0 - smoothstep(nH * 0.28, nH, nP.y)) * (nA > 0.02 ? mix(1.0, 0.62, clamp(nP.y / nH, 0.0, 1.0)) : 1.0);
  vec3 nI = nM.rgb * nM.rgb * 3.2 * nS * nF;
  float nLow = 1.0 - smoothstep(8.0, 34.0, nP.y);
  vec3 nJ = nI + nB * nB * 1.3 * nLow;
  // a soft ceiling: however many lamps and shops overlap, a street stays a street at night and doesn't go to daylight (a
  // floodlit wall is let through: that is what floodlights do)
  nJ /= 1.0 + 2.5 * dot(nJ, vec3(0.3, 0.6, 0.1)) * (1.0 - nA);
  // you can always see where you are going: near the camera nothing is darker than this (a dark park, a plaza with no lamps)
  float nFill = 0.13 * (1.0 - smoothstep(9.0, 62.0, length(nP.xz - uNightCam[3].xz))) * nLow;
  nJ += vec3(1.0, 0.93, 0.84) * max(nFill - dot(nJ, vec3(0.3, 0.6, 0.1)), 0.0);
  reflectedLight.indirectDiffuse += (nJ * material.diffuseColor + nI * nA * nA * 0.32) * uNightK;
}
`;

let installed = false;
export function installNightPatch(enabled = true) {
  if (installed || !enabled) return;
  installed = true;
  const C = THREE.ShaderChunk;
  C.lights_pars_begin = NIGHT_PARS + C.lights_pars_begin;
  C.lights_fragment_end = NIGHT_MAIN + C.lights_fragment_end;
  const P = THREE.Material.prototype, base = P.onBeforeCompile;
  const WRAPS = new WeakMap();
  const wrap = fn => {
    let w = WRAPS.get(fn);
    if (!w) {
      w = function (sh, renderer) {
        fn.call(this, sh, renderer);
        // (no `this`: called from inside another material's wrapper, `const prev = m.onBeforeCompile; m.onBeforeCompile = sh => { prev(sh); ... }`; the outer call does it)
        if (this && !this.isShaderMaterial && sh.uniforms) Object.assign(sh.uniforms, NIGHT_UNIFORMS);
      };
      w.__own = fn;
      w.toString = () => fn.toString();   // (three.js's default program key: as if there were no wrapper)
      WRAPS.set(fn, w);
    }
    return w;
  };
  Object.defineProperty(P, 'onBeforeCompile', {
    configurable: true,
    get() { return wrap(this.__nightObc || base); },
    set(fn) { this.__nightObc = (fn && fn.__own) || fn; },
  });
}

export function setNightLight({ map, camera, box, k }) {
  const U = NIGHT_UNIFORMS;
  if (map !== undefined) U.uNightMap.value = map;
  if (camera) U.uNightCam.value = camera.matrixWorld;
  if (box) U.uNightBox.value.set(box.x0, box.z0, 1 / (box.x1 - box.x0), 1 / (box.z1 - box.z0));
  if (k !== undefined) U.uNightK.value = k;
}

installNightPatch();
