// The Water Police launch (src/ferry/police.js), built in code (the river craft's builder: src/river/models.js Geo):
// an ~11 m aluminium patrol boat in the Queensland Water Police style - a dark deep-V hull with a grey rubbing collar,
// the blue-and-white chequered (Sillitoe) band along each side under the word POLICE, a white hardtop on pillars over
// the helm console (its fascia lettered POLICE too), a raked windscreen, the red / blue light bar, a searchlight on the
// roof, a radar dome and whip aerial, bow rails and the stern's push-pit rails, twin black outboards. Generic: the word
// only, no crest or force logo.
//
// The police jet ski (2026-10-18) is in the same draw: the game's own jet ski hull (src/water/jetski.js makeJetskiMesh,
// the one the player rides) in white, the blue-and-white check along its sides under POLICE, a short mast at the stern
// with its red / blue lamps (lit as the launch's are) - near and far versions too (variants 2 and 3).
//
// Every launch is one instance of ONE draw (InstancedMesh): near and far versions in the same geometry (an instance
// shows only its own: the other collapses in the vertex shader), the crew's stand-ins in it (hidden when the game's own
// officers stand there: src/ferry/policecrew.js), the lamps lit per instance (iData: red lit, blue lit - the police
// cars' 7 Hz alternation, src/vehicle-lights.js beaconPhase) and glowing (emissive; their glow flares are the cars'
// own: vehicle-lights beaconSource). The searchlight's lens glows after dark (uNight). No shadow draw.
//
//   const M = createLaunchMeshes(scene, cap)   M.begin(); M.push(x, y, z, yaw, pitch, roll, far, red, blue, hideCrew); M.end()
//                                               (far: false / true a launch near / far; or a variant - VAR.ski / VAR.skiFar)
//   CREW_SPOTS     where the helm and the two officers on deck stand (the stand-ins and the real ones agree)
//   LAMPS          the light bar's lenses (local), for the glow flares;  SEARCHLIGHT  the lamp's lens (local)
//   launchTris()   triangles (near, far)
import * as THREE from '../../vendor/three/three.module.js';
import { Geo, stations } from '../river/models.js';
import { makeJetskiMesh } from '../water/jetski.js';

export const LAUNCH = Object.freeze({ len: 11, wid: 3.6, deckY: 1.0 });
// (local: +z the bow, +x the left (port); y = 0 the waterline; f: facing (rad, 0 = the bow))
export const CREW_SPOTS = Object.freeze([
  { role: 'helm', x: 0.42, y: 1.0, z: 0.05, f: 0 },        // at the console under the hardtop
  { role: 'gun', x: -0.75, y: 1.0, z: -3.3, f: 0 },        // the aft deck
  { role: 'gun', x: 0.25, y: 1.0, z: 2.9, f: 0 },          // the foredeck
]);
export const LAMPS = Object.freeze([[0.45, 2.56, 0.55, 1], [-0.45, 2.56, 0.55, 0]]);   // x, y, z, isRed
export const SEARCHLIGHT = Object.freeze({ x: -0.75, y: 2.6, z: 1.45 });
// the police jet ski: its size, the rider's seat (astride: the river jet skiers' and the player's own), the mast's lamps
export const VAR = Object.freeze({ near: 0, far: 1, ski: 2, skiFar: 3 });
export const SKI = Object.freeze({ len: 3.4, wid: 1.2 });
export const SKI_SEAT = Object.freeze({ role: 'rider', x: 0, y: 0.78, z: -0.32, f: 0, ski: true });   // (as the river's riders: forward enough to reach the bars)
export const SKI_LAMPS = Object.freeze([[0.11, 1.36, -1.3, 1], [-0.11, 1.36, -1.3, 0]]);
const K = { plain: 0, red: 1, blue: 2, lens: 3, nav: 4 };   // (aMisc.y: what glows)

const COL = {
  hull: 0x262b32, bottom: 0x1a1d22, collar: 0x4a4f55, deck: 0x6e757b, white: 0xf2f3f1, navy: 0x15244a, blue: 0x1f45a6,
  chk: 0xf4f6f8, glass: 0x1f2b33, black: 0x121315, steel: 0xb8bec4, grey: 0x8a9096, red: 0xff2a1a, blueL: 0x1f4dff,
  lens: 0xfff4d8, dome: 0xe9ebec, cowl: 0x17181a, uniform: 0x1d2b4d, pants: 0x151b2c, skin: 0xc68a62, cap: 0x1d2b4d,
};
// a 5 x 7 pixel font for the one word
const FONT = {
  P: ['1111.', '1...1', '1...1', '1111.', '1....', '1....', '1....'],
  O: ['.111.', '1...1', '1...1', '1...1', '1...1', '1...1', '.111.'],
  L: ['1....', '1....', '1....', '1....', '1....', '1....', '11111'],
  I: ['11111', '..1..', '..1..', '..1..', '..1..', '..1..', '11111'],
  C: ['.1111', '1....', '1....', '1....', '1....', '1....', '.1111'],
  E: ['11111', '1....', '1....', '1111.', '1....', '1....', '11111'],
};
// the word on a vertical side (x = sx * X, facing out), centred at (zc, yc), letter height h
function word(g, text, sx, X, zc, yc, h, hex) {
  const px = h / 7, w = text.length * 6 * px - px;
  for (let i = 0; i < text.length; i++) {
    const F = FONT[text[i]]; if (!F) continue;
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
      if (F[r][c] !== '1') continue;
      // reading left to right from outside: on the port side (sx 1) +z is to the reader's right... (bow-ward reads on)
      const u = -w / 2 + (i * 6 + c) * px, z0 = zc + (sx > 0 ? -u - px : u), z1 = z0 + px, y1 = yc + h / 2 - r * px, y0 = y1 - px, x = sx * X;
      g.quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], hex);
    }
  }
}
function standIn(g, s, gun) {
  const { x, y, z } = s;
  g.who = 1;
  g.bar([x + 0.1, y, z], [x + 0.1, y + 0.84, z], 0.14, 0.16, COL.pants); g.bar([x - 0.1, y, z], [x - 0.1, y + 0.84, z], 0.14, 0.16, COL.pants);
  g.bar([x, y + 0.82, z], [x, y + 1.44, z + 0.03], 0.38, 0.23, COL.uniform);
  g.box(x, y + 1.57, z + 0.03, 0.18, 0.22, 0.2, COL.skin);
  g.box(x, y + 1.7, z + 0.03, 0.21, 0.07, 0.23, COL.cap); g.box(x, y + 1.67, z + 0.17, 0.19, 0.02, 0.1, COL.cap);
  if (gun) { g.bar([x + 0.2, y + 1.37, z], [x + 0.06, y + 1.38, z + 0.5], 0.08, 0.08, COL.uniform); g.bar([x - 0.2, y + 1.37, z], [x - 0.02, y + 1.38, z + 0.5], 0.08, 0.08, COL.uniform); g.box(x + 0.02, y + 1.42, z + 0.58, 0.04, 0.1, 0.18, COL.black); }
  else { g.bar([x + 0.22, y + 1.37, z], [x + 0.2, y + 1.0, z + 0.3], 0.08, 0.08, COL.uniform); g.bar([x - 0.22, y + 1.37, z], [x - 0.2, y + 1.0, z + 0.3], 0.08, 0.08, COL.uniform); }
  g.who = 0;
}
const V_SEC = [[1, 1], [0.98, 0.62], [0.72, 0.28], [0, 0]];
function near(g) {
  const L = LAUNCH, h = L.len / 2, B = L.wid / 2;
  const shape = u => (u < 0.58 ? 1 : 1 - Math.pow((u - 0.58) / 0.42, 1.5) * 0.92), sheer = u => 1.0 + (u > 0.6 ? (u - 0.6) * 0.55 : 0), keel = u => -0.55 + (u > 0.75 ? (u - 0.75) * 1.7 : 0);
  const st = stations(12, -h + 0.1, h, B, shape, sheer, keel);
  g.part();
  g.hull(st, V_SEC, k => [k === 0 ? COL.hull : k === 1 ? COL.hull : COL.bottom, 0], { deck: COL.deck, transom: COL.hull });
  // the rubbing collar along the sheer, the chequered band, the word
  const bAt = z => B * shape((z + h - 0.1) / (L.len - 0.1)), sAt = z => sheer((z + h - 0.1) / (L.len - 0.1));
  for (const sd of [1, -1]) {
    for (let z = -h + 0.2; z < h - 0.9; z += 0.5) g.bar([sd * (bAt(z) + 0.05), sAt(z) - 0.02, z], [sd * (bAt(z + 0.5) + 0.05), sAt(z + 0.5) - 0.02, z + 0.5], 0.16, 0.16, COL.collar, false);
    for (let i = 0; i < 32; i++) {
      const z0 = -4.9 + i * 0.19, z1 = z0 + 0.19, x = sd * (B * 0.985 + 0.012);
      for (let r = 0; r < 2; r++) { const y0 = 0.3 + r * 0.17, c = (i + r) % 2 ? COL.blue : COL.chk; g.quad([x, y0, z0], [x, y0, z1], [x, y0 + 0.17, z1], [x, y0 + 0.17, z0], c); }
    }
    word(g, 'POLICE', sd, B * 0.985 + 0.013, -1.9, 0.79, 0.3, COL.white);
  }
  // the hardtop on its pillars, its fascia (POLICE), the windscreen, the console
  for (const [x, z] of [[1.22, -1.55], [-1.22, -1.55], [1.15, 1.35], [-1.15, 1.35]]) g.bar([x, 1.0, z], [x, 2.35, z + (z > 0 ? 0.15 : 0)], 0.07, 0.07, COL.white);
  g.box(0, 2.42, 0.05, 2.75, 0.12, 3.75, COL.white);
  for (const sd of [1, -1]) { g.box(sd * 1.38, 2.27, 0.05, 0.02, 0.22, 3.6, COL.navy); word(g, 'POLICE', sd, 1.395, 0.05, 2.27, 0.17, COL.white); }
  g.quad([1.15, 1.25, 1.4], [-1.15, 1.25, 1.4], [-1.12, 2.3, 1.55], [1.12, 2.3, 1.55], COL.glass);
  g.bar([1.15, 1.25, 1.4], [1.12, 2.3, 1.55], 0.05, 0.05, COL.black); g.bar([-1.15, 1.25, 1.4], [-1.12, 2.3, 1.55], 0.05, 0.05, COL.black);
  g.box(0, 1.15, 1.42, 2.3, 0.3, 0.06, COL.white);                                      // the screen's base
  g.box(0.42, 1.48, 0.75, 0.8, 0.95, 0.5, COL.white); g.box(0.42, 1.98, 0.85, 0.7, 0.06, 0.32, COL.black);   // the console
  g.box(-0.6, 1.25, -0.7, 0.9, 0.5, 0.6, COL.grey);                                      // the leaning post / seat box
  // the light bar (red to port, blue to starboard), the searchlight, radar, aerial, nav lights
  g.box(0, 2.53, 0.55, 1.5, 0.1, 0.3, COL.black);
  g.part(K.red); g.box(0.45, 2.6, 0.55, 0.62, 0.13, 0.26, COL.red);
  g.part(K.blue); g.box(-0.45, 2.6, 0.55, 0.62, 0.13, 0.26, COL.blueL);
  g.part(); g.bar([SEARCHLIGHT.x, 2.48, SEARCHLIGHT.z - 0.25], [SEARCHLIGHT.x, 2.62, SEARCHLIGHT.z - 0.1], 0.08, 0.08, COL.black);
  g.box(SEARCHLIGHT.x, SEARCHLIGHT.y, SEARCHLIGHT.z - 0.1, 0.28, 0.24, 0.3, COL.black);
  g.part(K.lens); g.box(SEARCHLIGHT.x, SEARCHLIGHT.y, SEARCHLIGHT.z + 0.06, 0.22, 0.19, 0.03, COL.lens);
  g.part(); g.bar([0, 2.48, -1.25], [0, 2.75, -1.25], 0.12, 0.12, COL.grey); g.box(0, 2.85, -1.25, 0.6, 0.2, 0.6, COL.dome);
  g.bar([-1.0, 2.48, -1.5], [-1.0, 4.3, -1.5], 0.03, 0.03, COL.black);
  g.part(K.nav); g.box(1.38, 2.42, 1.75, 0.06, 0.06, 0.1, 0xff2020); g.box(-1.38, 2.42, 1.75, 0.06, 0.06, 0.1, 0x20ff40); g.box(0, 4.35, -1.5, 0.06, 0.06, 0.06, 0xffffff);
  g.part();
  // rails: the bow, the push-pit astern
  for (const sd of [1, -1]) {
    g.bar([sd * 1.55, 1.75, 1.6], [sd * 0.25, 1.95, 5.2], 0.035, 0.035, COL.steel, false);
    for (const z of [2.3, 3.6, 4.6]) g.bar([sd * bAt(z) * 0.9, 1.0 + (z > 3 ? 0.2 : 0.05), z], [sd * bAt(z) * 0.9, 1.75 + (z > 3 ? 0.2 : 0.05), z], 0.03, 0.03, COL.steel, false);
    g.bar([sd * 1.6, 1.85, -5.25], [sd * 1.6, 1.85, -3.6], 0.035, 0.035, COL.steel, false);
    for (const z of [-5.25, -4.4, -3.6]) g.bar([sd * 1.6, 1.0, z], [sd * 1.6, 1.85, z], 0.035, 0.035, COL.steel, false);
  }
  g.bar([1.6, 1.85, -5.25], [-1.6, 1.85, -5.25], 0.035, 0.035, COL.steel, false);
  // twin outboards on the transom
  for (const sd of [0.6, -0.6]) {
    g.box(sd, 1.35, -5.75, 0.52, 0.8, 0.62, COL.cowl); g.box(sd, 1.57, -5.76, 0.5, 0.06, 0.6, COL.grey);
    g.bar([sd, 0.95, -5.8], [sd, -0.55, -5.82], 0.14, 0.24, COL.cowl); g.box(sd, -0.55, -5.86, 0.18, 0.14, 0.36, COL.cowl);
  }
  // the stand-ins: the helm and the two on deck
  for (const s of CREW_SPOTS) standIn(g, s, s.role === 'gun');
}
function far(g) {
  const L = LAUNCH, h = L.len / 2, B = L.wid / 2;
  const st = stations(5, -h + 0.1, h, B, u => (u < 0.55 ? 1 : 1 - (u - 0.55) / 0.45 * 0.9), u => 1.0 + u * 0.15, u => -0.5 + (u > 0.7 ? (u - 0.7) * 1.4 : 0));
  g.part();
  g.hull(st, [[1, 1], [0.95, 0.45], [0, 0]], k => [k === 0 ? COL.hull : COL.bottom, 0], { deck: COL.deck, transom: COL.hull });
  for (const sd of [1, -1]) g.quad([sd * (B + 0.01), 0.3, -4.9], [sd * (B + 0.01), 0.3, 1.0], [sd * (B + 0.01), 0.64, 1.0], [sd * (B + 0.01), 0.64, -4.9], 0x8da0cf);   // (the check, as a blue-white blur)
  g.box(0, 1.7, 0.05, 2.6, 1.4, 3.5, COL.white); g.box(0, 2.42, 0.05, 2.75, 0.12, 3.75, COL.white);
  g.part(K.red); g.box(0.45, 2.6, 0.55, 0.62, 0.13, 0.26, COL.red);
  g.part(K.blue); g.box(-0.45, 2.6, 0.55, 0.62, 0.13, 0.26, COL.blueL);
  g.part(); g.box(0, 1.35, -5.75, 1.6, 0.8, 0.6, COL.cowl);
}
// the police jet ski: the game's hull in white, the check and the word along each side, the stern mast and its lamps
function ski(g) {
  const grp = makeJetskiMesh(COL.white), mesh = grp.children[0], geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const P = geo.attributes.position.array, C0 = geo.attributes.color.array, Cl = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 9) for (let k = 0; k < 9; k++) Cl[i + k] = C0[i + (k % 3)];
  g.part();
  g.raw(P, Cl, (r, gg, b) => [K.plain, r, gg, b]);
  geo.dispose(); mesh.geometry.dispose();
  // the check: two rows of blue and white squares along each side, the word above it
  for (const sd of [1, -1]) {
    const X = 0.565 * sd;
    for (let i = 0; i < 9; i++) for (let r = 0; r < 2; r++) {
      const z0 = -1.15 + i * 0.2, y0 = 0.16 + r * 0.1, hex = (i + r) % 2 ? COL.chk : COL.blue;
      g.quad([X, y0, z0], [X, y0, z0 + 0.2], [X, y0 + 0.1, z0 + 0.2], [X, y0 + 0.1, z0], hex);
    }
    word(g, 'POLICE', sd, 0.555, -0.25, 0.43, 0.11, COL.navy);
  }
  // the mast at the stern and its light bar
  g.bar([0, 0.5, -1.38], [0, 1.28, -1.3], 0.03, 0.03, COL.black);
  g.box(0, 1.3, -1.3, 0.36, 0.05, 0.1, COL.black);
  g.part(K.red); g.box(0.11, 1.36, -1.3, 0.14, 0.08, 0.09, COL.red);
  g.part(K.blue); g.box(-0.11, 1.36, -1.3, 0.14, 0.08, 0.09, COL.blueL);
  g.part();
}
function skiFar(g) {
  const st = stations(4, -1.6, 1.75, 0.55, u => (u < 0.6 ? 1 : 1 - (u - 0.6) / 0.4 * 0.85), u => 0.5 + u * 0.05, () => -0.2);
  g.part();
  g.hull(st, [[1, 1], [0.9, 0.4], [0, 0]], k => [k === 0 ? COL.white : COL.grey, 0], { deck: COL.white, transom: COL.white });
  for (const sd of [1, -1]) g.quad([sd * 0.56, 0.16, -1.15], [sd * 0.56, 0.16, 0.65], [sd * 0.56, 0.36, 0.65], [sd * 0.56, 0.36, -1.15], 0x8da0cf);   // (the check, a blue-white blur)
  g.box(0, 0.66, -0.55, 0.42, 0.16, 1.1, COL.black);
  g.part(K.red); g.box(0.11, 1.36, -1.3, 0.16, 0.1, 0.1, COL.red);
  g.part(K.blue); g.box(-0.11, 1.36, -1.3, 0.16, 0.1, 0.1, COL.blueL);
  g.part(); g.box(0, 0.9, -1.33, 0.05, 0.8, 0.05, COL.black);
}
function build() {
  const g = new Geo();
  g.variant(VAR.near); near(g); const nNear = g.p.length / 9;
  g.variant(VAR.far); far(g); const nFar = g.p.length / 9 - nNear;
  g.variant(VAR.ski); ski(g); const nSki = g.p.length / 9 - nNear - nFar;
  g.variant(VAR.skiFar); skiFar(g); const nSkiFar = g.p.length / 9 - nNear - nFar - nSki;
  const geo = g.geometry();
  geo.userData.tris = { near: nNear, far: nFar, ski: nSki, skiFar: nSkiFar };
  return geo;
}

// ---------------------------------------------------------------------------------------------- the material
const VS = /* glsl */`
attribute vec3 aMisc;
attribute vec4 iData;
uniform float uNight;
varying float vGlow;
`;
const VS_POS = /* glsl */`
if (abs(aMisc.x - iData.x) > 0.5 || (aMisc.z > 0.5 && iData.w > 0.5)) transformed = vec3(0.0);   // (the other LOD; the stand-ins, when real officers stand there)
{
  float k = aMisc.y;
  vGlow = k < 0.5 ? 0.0 : k < 1.5 ? iData.y * 3.0 : k < 2.5 ? iData.z * 3.0 : k < 3.5 ? uNight * 4.0 : 0.4 + uNight * 2.0;
}
`;
const VS_COL = /* glsl */`
#ifdef USE_COLOR
if (aMisc.y > 0.5 && aMisc.y < 2.5 && vGlow < 0.01) vColor.rgb *= 0.18;    // (a lens not lit: dark)
#endif
`;
const FS = /* glsl */`
varying float vGlow;
`;
const FS_EM = /* glsl */`
#ifdef USE_COLOR
totalEmissiveRadiance += vColor.rgb * vGlow;
#endif
`;
let _mat = null;
export function launchMaterial() {
  if (_mat) return _mat;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.5, metalness: 0.15, side: THREE.DoubleSide, name: 'water_police' });
  const uNight = { value: 0 };
  m.userData.uNight = uNight;
  m.onBeforeCompile = sh => {
    sh.uniforms.uNight = uNight;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + VS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VS_POS)
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + VS_COL);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + FS)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + FS_EM);
  };
  m.customProgramCacheKey = () => 'water-police-1';
  return (_mat = m);
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
/** every launch in one instanced draw */
export function createLaunchMeshes(scene, cap = 4) {
  const geo = build(), tris = geo.userData.tris;
  const iData = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iData', iData);
  const im = new THREE.InstancedMesh(geo, launchMaterial(), cap);
  im.name = 'water_police'; im.count = 0; im.visible = false; im.castShadow = false; im.receiveShadow = false;
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.matrixAutoUpdate = false; im.matrixWorldAutoUpdate = false;
  im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  scene?.add(im);
  let n = 0, x0 = 0, x1 = 0, z0 = 0, z1 = 0;
  return {
    mesh: im, tris,
    set night(v) { im.material.userData.uNight.value = v; },
    begin() { n = 0; },
    push(x, y, z, yaw, pitch, roll, isFar, red, blue, hideCrew) {
      if (n >= cap) return -1;
      const i = n++;
      _e.set(pitch, yaw, roll, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m);
      const D = iData.array; D[i * 4] = typeof isFar === 'number' ? isFar : isFar ? 1 : 0; D[i * 4 + 1] = red ? 1 : 0; D[i * 4 + 2] = blue ? 1 : 0; D[i * 4 + 3] = hideCrew ? 1 : 0;
      if (i === 0) { x0 = x1 = x; z0 = z1 = z; } else { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      return i;
    },
    end() {
      im.count = n; im.visible = n > 0;
      if (!n) return;
      im.instanceMatrix.needsUpdate = true; iData.needsUpdate = true;
      for (const a of [im.instanceMatrix, iData]) { a.clearUpdateRanges?.(); a.addUpdateRange?.(0, n * a.itemSize); }
      im.boundingSphere.center.set((x0 + x1) / 2, 0, (z0 + z1) / 2); im.boundingSphere.radius = Math.hypot(x1 - x0, z1 - z0) / 2 + 9;
    },
    get count() { return n; },
  };
}
/** triangles: { near, far, ski, skiFar } */
export function launchTris() { const g = build(), t = g.userData.tris; g.dispose(); return t; }
