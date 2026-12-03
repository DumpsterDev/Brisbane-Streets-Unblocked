// Procedural stand-ins for the 5-star response (used until / unless the Blender assets exist), plus the
// helpers that fit whatever carbine and rig we get:
//   makePolair()          QPS POLAIR Bell 429 GlobalRanger, SEQ livery (white front, gloss black nose + window band,
//                          dark metallic royal blue aft, blue/white chequer band ~60 deg, POLICE / POLAIR QUEENSLAND titles).
//                          Same node contract as assets/polair.glb: root "polair" (nose toward -Z, Y up, metres) with
//                          polair_body, rotor_main (spins about +Y), rotor_tail (port side, spins about local X),
//                          searchlight (beam = local -Z), flir, skids.
//   makeBearcat()         Lenco BearCat G3 (F-550, 4-door) in satin black, unmarked like the Brisbane truck; front of the
//                          truck is +Z like every other game vehicle. userData {len, wid, beacons}.
//   carbineModel()        M4-pattern carbine in a canonical frame: butt plate at the origin, bore along +Z, +Y up.
//   canonicalizeCarbine() puts any carbine mesh (e.g. "sert_carbine" from human.glb) into that same frame.
//   sertKit(human, v)     helmet / plate carrier / belt / holster / knee pads skinned-by-parenting to the rig bones.
//   armRig() + solveArm() two-bone IK so both hands sit on the rifle whatever the base animation is doing.
// Sources and colours: QPS SERT + POLAIR research specs (see SWAT_PATCH.md, "Realism notes").
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';

const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

// ------------------------------------------------------------------ colours (research hex, sRGB)
export const COL = {
  // POLAIR (Bell 429, SEQ scheme)
  polBlue: 0x0f2a5f, polWhite: 0xf0efec, polBlack: 0x111318, polGlass: 0x1a1c20, polText: 0x121416,
  turret: 0x16171a, blade: 0x3b3e42, bladeTip: 0xf2c200, hub: 0xd6d6d2, skid: 0x2a2c2f,
  // BearCat G3
  bcBody: 0x16171a, bcMesh: 0x2a2c2f, bcGlass: 0x3a4a50, bcStud: 0xededed, red: 0xff2020, blue: 0x2050ff, amber: 0xff9f00,
  alloy: 0xb9bdc1, tyre: 0x141414, rim: 0x1e1f21, plateWhite: 0xffffff, plateMaroon: 0x7b1e33,
  // SERT kit
  navy: 0x1f2638, black: 0x17181a, helmetBlack: 0x1c1d20, emblemGrey: 0x8e949b, coyote: 0x81613c, tan: 0xa08e6a,
  kneeTan: 0xa0906a, patchTan: 0xc9b98f, patchDark: 0x2a2620, olive: 0x4a5240, taser: 0xf2c500,
  mcCream: 0xd9cfb6, mcTan: 0xa89c7c, mcKhaki: 0x7d7458, mcOlive: 0x5d5a43, mcBrown: 0x6b5a45, mcBranch: 0x3f3c2e,
  gun: 0x1a1a1a, gunTan: 0xa08e6a, smokeMag: 0x5a5c5e, gunMetal: 0x262626,
};

// ------------------------------------------------------------------ geometry helpers (vertex coloured, mergeable)
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
// Normalise a geometry to non-indexed {position, normal, color, aCamo} so everything merges.
function prep(g, hex, camo = 0) {
  const n = g.index ? g.toNonIndexed() : g;
  if (n !== g) g.dispose();
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
  if (!n.attributes.normal) n.computeVertexNormals();
  _c.set(hex);
  const cnt = n.attributes.position.count, a = new Float32Array(cnt * 3), m = new Float32Array(cnt).fill(camo);
  for (let i = 0; i < a.length; i += 3) { a[i] = _c.r; a[i + 1] = _c.g; a[i + 2] = _c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  n.setAttribute('aCamo', new THREE.BufferAttribute(m, 1));
  n.clearGroups();
  return n;
}
function xf(g, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _m4.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ')), _s.set(sx, sy, sz));
  return g.applyMatrix4(_m4);
}
const box = (w, h, d, x, y, z, hex, rx = 0, ry = 0, rz = 0, camo = 0) => xf(prep(new THREE.BoxGeometry(w, h, d), hex, camo), x, y, z, rx, ry, rz);
// cylinder along Z
const cylZ = (r0, r1, len, seg, x, y, z, hex, camo = 0) => xf(prep(new THREE.CylinderGeometry(r1, r0, len, seg).rotateX(Math.PI / 2), hex, camo), x, y, z);
// cylinder along X
const cylX = (r, len, seg, x, y, z, hex) => xf(prep(new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2), hex), x, y, z);
const cylY = (r0, r1, h, seg, x, y, z, hex) => xf(prep(new THREE.CylinderGeometry(r0, r1, h, seg), hex), x, y, z);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
// tube between two points
function tube(ax, ay, az, bx, by, bz, r, hex, seg = 8) {
  _a.set(ax, ay, az); _b.set(bx, by, bz);
  const len = _a.distanceTo(_b);
  const g = prep(new THREE.CylinderGeometry(r, r, len, seg), hex);
  _q.setFromUnitVectors(_up, _b.clone().sub(_a).normalize());
  _m4.compose(_p.copy(_a).add(_b).multiplyScalar(0.5), _q, _s.set(1, 1, 1));
  return g.applyMatrix4(_m4);
}
function merge(list) { const g = mergeGeometries(list, false); for (const x of list) x.dispose(); return g; }
export function triCount(obj) {
  let n = 0;
  obj.traverse(o => { if (o.isMesh && o.geometry) { const g = o.geometry; n += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
  return Math.round(n);
}

// ------------------------------------------------------------------ MultiCam approximation (GLSL)
// MultiCam is proprietary: this is a soft-edged six-colour noise camo in the research palette
// (cream / light tan base / khaki / olive-green / brown / dark-brown branches), evaluated in object space so the
// pattern sticks to the cloth. Colours are converted to linear here.
const lin = hex => { _c.set(hex); return `vec3(${_c.r.toFixed(4)}, ${_c.g.toFixed(4)}, ${_c.b.toFixed(4)})`; };
export const CAMO_GLSL = `
float sertH3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float sertN3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sertH3(i), sertH3(i + vec3(1.0, 0.0, 0.0)), f.x), mix(sertH3(i + vec3(0.0, 1.0, 0.0)), sertH3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(sertH3(i + vec3(0.0, 0.0, 1.0)), sertH3(i + vec3(1.0, 0.0, 1.0)), f.x), mix(sertH3(i + vec3(0.0, 1.0, 1.0)), sertH3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
vec3 sertCamo(vec3 p) {
  vec3 q = p * vec3(7.0, 4.2, 7.0);
  float a = sertN3(q) * 0.62 + sertN3(q * 2.3 + 3.1) * 0.38;
  float b = sertN3(p * vec3(10.0, 5.5, 10.0) + 7.3) * 0.65 + sertN3(p * 21.0 + 1.7) * 0.35;
  float br = abs(sertN3(p * vec3(15.0, 8.0, 15.0) + 11.0) - 0.5);
  vec3 c = ${lin(COL.mcTan)};
  c = mix(c, ${lin(COL.mcKhaki)}, smoothstep(0.47, 0.36, a));
  c = mix(c, ${lin(COL.mcCream)}, smoothstep(0.62, 0.72, a) * 0.8);
  vec3 blot = mix(${lin(COL.mcOlive)}, ${lin(COL.mcBrown)}, step(0.5, sertN3(p * 4.0 + 5.0)));
  c = mix(c, blot, smoothstep(0.58, 0.64, b));
  c = mix(c, ${lin(COL.mcBranch)}, smoothstep(0.03, 0.012, br) * step(a, 0.62) * 0.9);
  return c;
}`;
// Kit material: vertex colours, and camo wherever the aCamo attribute is 1 (object-space pattern).
let kitMatCache = null;
export function kitMaterial() {
  if (kitMatCache) return kitMatCache;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.02 });
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aCamo;\nvarying float vCamo;\nvarying vec3 vCamoP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamo = aCamo; vCamoP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vCamo;\nvarying vec3 vCamoP;\n' + CAMO_GLSL)
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vCamo > 0.5) diffuseColor.rgb *= sertCamo(vCamoP * 1.3);');
  };
  m.customProgramCacheKey = () => 'sert-kit-camo-v1';
  return (kitMatCache = m);
}
// Put MultiCam on the rigged body's shirt / sleeves / trousers (parts 1-4 of assets.js's per-part material).
export function camoBody(material) {
  if (!material || material.userData.sertCamo) return false;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (sh, r) => {
    prev?.call(material, sh, r);
    if (!/vPart/.test(sh.fragmentShader)) return;          // not the per-part material we know: keep flat colours
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamoP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;\n' + CAMO_GLSL)
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vPart > 0.5 && vPart < 4.5) diffuseColor.rgb *= sertCamo(vCamoP);');
  };
  const key = material.customProgramCacheKey?.() || '';
  material.customProgramCacheKey = () => key + '|sert-camo';
  material.userData.sertCamo = true;
  material.needsUpdate = true;
  return true;
}
// A MultiCam copy of any standard material (the SERT_Cover helmet cover, a face cover, a painted carbine).
// Object-space pattern, so it sticks to the skinned mesh. One shader program for all of them.
export function camoMaterial(src, scale = 1.3) {
  const m = src.clone();
  m.map = null; m.color?.set(0xffffff);
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamoP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;\n' + CAMO_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.rgb *= sertCamo(vCamoP * ${scale.toFixed(2)});`);
  };
  m.customProgramCacheKey = () => 'sert-camo-std-' + scale.toFixed(2);
  m.userData.sertCamo = true;
  return m;
}

// ------------------------------------------------------------------ canvas decals (browser only)
function canvasTex(w, h, draw) {
  if (!HAS_DOM) return null;
  try {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); if (!g) return null;
    draw(g, w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  } catch { return null; }
}
// A quad with UVs = sub-rectangle [u0,v0,u1,v1] of an atlas.
function decalQuad(w, h, uv) {
  const g = new THREE.PlaneGeometry(w, h);
  const a = g.attributes.uv;
  for (let i = 0; i < a.count; i++) a.setXY(i, uv[0] + a.getX(i) * (uv[2] - uv[0]), uv[1] + a.getY(i) * (uv[3] - uv[1]));
  return g;
}
function stripForDecal(g) { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k); return n; }

// ------------------------------------------------------------------ carbine (canonical frame)
// M4-pattern: Magpul CTR-style stock, free-float rail, red dot, weapon light, visible laser module, vertical grip.
// Canonical frame: butt plate at z = 0, bore along +Z, +Y up, character's right = -X. 0.86 m overall.
export const CARBINE_PTS = {
  L: 0.86,
  grip: new THREE.Vector3(0, -0.095, 0.345),      // right hand (pistol grip)
  support: new THREE.Vector3(0, -0.075, 0.62),    // left hand (vertical grip / handguard)
  muzzle: new THREE.Vector3(0, 0.03, 0.86),
  laser: new THREE.Vector3(0, 0.088, 0.757),
};
const carbineCache = new Map();
export function carbineGeometry(tan = false, smoke = false) {
  const key = (tan ? 't' : 'b') + (smoke ? 's' : 'b');
  if (carbineCache.has(key)) return carbineCache.get(key);
  const K = tan ? COL.gunTan : COL.gun, M = COL.gunMetal, MAG = smoke ? COL.smokeMag : COL.gun, P = [];
  P.push(box(0.042, 0.1, 0.19, 0, -0.037, 0.095, K));           // stock
  P.push(box(0.03, 0.028, 0.13, 0, 0.018, 0.115, K));           // cheek riser
  P.push(cylZ(0.016, 0.016, 0.16, 10, 0, 0.0, 0.225, M));       // buffer tube
  P.push(box(0.034, 0.068, 0.18, 0, -0.018, 0.39, K));          // lower receiver
  P.push(box(0.032, 0.05, 0.18, 0, 0.036, 0.39, K));            // upper receiver
  P.push(box(0.03, 0.105, 0.042, 0, -0.095, 0.345, K, 0.35));    // pistol grip
  P.push(box(0.008, 0.012, 0.07, 0, -0.062, 0.395, M));         // trigger guard
  P.push(box(0.024, 0.11, 0.066, 0, -0.1, 0.44, MAG));          // magazine
  P.push(box(0.024, 0.075, 0.064, 0, -0.18, 0.452, MAG, -0.25));
  P.push(box(0.046, 0.052, 0.28, 0, 0.03, 0.62, K));            // free-float rail
  P.push(box(0.022, 0.012, 0.44, 0, 0.065, 0.53, M));           // top rail
  P.push(cylZ(0.009, 0.009, 0.06, 8, 0, 0.03, 0.79, M));        // barrel
  P.push(cylZ(0.012, 0.012, 0.05, 8, 0, 0.03, 0.835, M));       // flash hider
  P.push(box(0.02, 0.03, 0.04, 0, 0.08, 0.40, M));              // optic mount
  P.push(cylZ(0.018, 0.018, 0.065, 12, 0, 0.1, 0.40, COL.gun)); // red dot
  P.push(cylZ(0.013, 0.013, 0.1, 10, -0.032, 0.03, 0.70, COL.gun)); // weapon light (right side)
  P.push(box(0.034, 0.03, 0.085, 0, 0.088, 0.71, tan ? COL.gunTan : COL.gun)); // laser module
  P.push(box(0.024, 0.085, 0.03, 0, -0.04, 0.62, K));           // vertical grip
  const g = merge(P);
  carbineCache.set(key, g);
  return g;
}
let gunMatCache = null;
export function carbineModel(opts = {}) {
  gunMatCache ||= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
  const g = new THREE.Group(); g.name = 'sert_carbine_canon';
  const m = new THREE.Mesh(carbineGeometry(!!opts.tan, !!opts.smoke), gunMatCache);
  m.castShadow = true; g.add(m);
  g.userData.pts = CARBINE_PTS;
  return g;
}

// Fit an arbitrary carbine object into the canonical frame. Longest bbox axis = bore; the muzzle is the thin end;
// "up" is the side of the bore line with less stuff (magazine + grip hang further below than the optic sits above).
// A child named /muzzle/ overrides the bore direction. Returns a Group (canonical) or null.
const _v = new THREE.Vector3(), _inv = new THREE.Matrix4(), _mm = new THREE.Matrix4();
export function canonicalizeCarbine(obj) {
  if (!obj) return null;
  obj.updateMatrixWorld(true);
  _inv.copy(obj.matrixWorld).invert();
  const pts = [];
  obj.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    _mm.multiplyMatrices(_inv, o.matrixWorld);
    const p = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(p.count / 4000));
    for (let i = 0; i < p.count; i += step) { _v.fromBufferAttribute(p, i).applyMatrix4(_mm); pts.push(_v.x, _v.y, _v.z); }
  });
  if (pts.length < 9) return null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], pts[i + k]); mx[k] = Math.max(mx[k], pts[i + k]); }
  const ext = [0, 1, 2].map(k => mx[k] - mn[k]);
  const A = ext.indexOf(Math.max(...ext));
  const others = [0, 1, 2].filter(k => k !== A);
  const V = ext[others[0]] >= ext[others[1]] ? others[0] : others[1];
  const Lat = others[0] === V ? others[1] : others[0];
  const L = ext[A];
  // extent along V in the two end slices
  const slice = (lo) => {
    let a = Infinity, b = -Infinity, sum = 0, n = 0;
    for (let i = 0; i < pts.length; i += 3) {
      const t = (pts[i + A] - mn[A]) / (L || 1);
      if (lo ? t < 0.12 : t > 0.88) { const y = pts[i + V]; a = Math.min(a, y); b = Math.max(b, y); sum += y; n++; }
    }
    return { ext: b - a, mid: (a + b) / 2, n };
  };
  const low = slice(true), high = slice(false);
  let muzzleHigh = high.ext <= low.ext;
  const muzzleNode = obj.getObjectByProperty && (() => { let f = null; obj.traverse(o => { if (!f && /muzzle/i.test(o.name)) f = o; }); return f; })();
  if (muzzleNode) { muzzleNode.getWorldPosition(_v).applyMatrix4(_inv); muzzleHigh = _v.getComponent(A) > (mn[A] + mx[A]) / 2; }
  const bore = (muzzleHigh ? high : low).mid;
  const upPos = (mx[V] - bore) < (bore - mn[V]);   // less material above the bore => +V is up
  // basis: canonical Z = bore dir, Y = up, X = Y x Z
  const Z = new THREE.Vector3().setComponent(A, muzzleHigh ? 1 : -1);
  const Y = new THREE.Vector3().setComponent(V, upPos ? 1 : -1);
  const X = new THREE.Vector3().crossVectors(Y, Z);
  // rotation R maps canonical -> object; we need object -> canonical = R^T
  const R = new THREE.Matrix4().makeBasis(X, Y, Z);
  const toCanon = R.clone().transpose();
  const butt = new THREE.Vector3().setComponent(A, muzzleHigh ? mn[A] : mx[A]).setComponent(V, bore).setComponent(Lat, (mn[Lat] + mx[Lat]) / 2);
  const inner = new THREE.Group();
  inner.add(obj);
  obj.position.set(0, 0, 0); obj.quaternion.identity(); obj.scale.set(1, 1, 1);
  // obj was baked relative to itself above; apply: canon = toCanon * (p - butt)
  const T = new THREE.Matrix4().makeTranslation(-butt.x, -butt.y, -butt.z);
  inner.matrixAutoUpdate = false;
  inner.matrix.multiplyMatrices(toCanon, T);
  const g = new THREE.Group(); g.name = 'sert_carbine_canon';
  g.add(inner);
  const k = L / CARBINE_PTS.L;
  g.userData.pts = { L, grip: CARBINE_PTS.grip.clone().multiplyScalar(k), support: CARBINE_PTS.support.clone().multiplyScalar(k), muzzle: new THREE.Vector3(0, 0, L), laser: new THREE.Vector3(0, 0.06 * k, L * 0.88) };
  g.userData.fromAsset = true;
  obj.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
  return g;
}

// ------------------------------------------------------------------ SERT kit (fallback when SERT_* rig parts are missing)
// Built in rig space (human.glb rest pose: faces +Z, head bone y 1.56, eyes y 1.63, chest 1.22, hips 0.95) and
// re-parented to the bones with Object3D.attach, so it follows every animation.
const kitCache = new Map();
function kitGeometries(variant) {
  if (kitCache.has(variant)) return kitCache.get(variant);
  const dark = variant !== 'multicam', camoHelmet = variant !== 'dark';   // 'mixed' = black kit + MultiCam helmet
  const carrierCol = dark ? COL.black : COL.coyote, pouch = dark ? COL.black : COL.coyote;
  const helmet = [
    // high-cut shell with a MultiCam cover (or black), NVG shroud, side rails, electronic ear cups
    xf(prep(new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), camoHelmet ? 0xffffff : COL.helmetBlack, camoHelmet ? 1 : 0), 0, 1.648, -0.008, 0, 0, 0, 0.118, 0.152, 0.142),
    box(0.05, 0.042, 0.022, 0, 1.745, 0.128, COL.black, -0.35),
    box(0.012, 0.022, 0.13, 0.118, 1.69, -0.01, dark ? COL.black : COL.coyote),
    box(0.012, 0.022, 0.13, -0.118, 1.69, -0.01, dark ? COL.black : COL.coyote),
    cylX(0.043, 0.045, 14, 0.104, 1.612, -0.004, 0x222222),
    cylX(0.043, 0.045, 14, -0.104, 1.612, -0.004, 0x222222),
    box(0.02, 0.1, 0.02, 0.1, 1.66, -0.004, 0x222222), box(0.02, 0.1, 0.02, -0.1, 1.66, -0.004, 0x222222),
    // wraparound ballistic glasses (dark lens)
    xf(prep(new THREE.CylinderGeometry(0.098, 0.098, 0.034, 16, 1, true, -0.85, 1.7), 0x1b1f24), 0, 1.636, -0.014),
  ];
  if (!camoHelmet) helmet.push(box(0.035, 0.035, 0.006, 0, 1.73, 0.142, COL.emblemGrey, -0.5));   // grey QPS emblem on the front
  const vest = [
    box(0.3, 0.33, 0.055, 0, 1.30, 0.128, carrierCol),              // front plate bag
    box(0.3, 0.35, 0.05, 0, 1.30, -0.125, carrierCol),              // back plate bag
    box(0.06, 0.2, 0.24, 0.165, 1.22, 0, carrierCol), box(0.06, 0.2, 0.24, -0.165, 1.22, 0, carrierCol),   // cummerbund
    box(0.065, 0.03, 0.25, 0.085, 1.47, 0, carrierCol), box(0.065, 0.03, 0.25, -0.085, 1.47, 0, carrierCol), // shoulder straps
    box(0.07, 0.1, 0.045, -0.08, 1.2, 0.178, pouch), box(0.07, 0.1, 0.045, 0, 1.2, 0.178, pouch), box(0.07, 0.1, 0.045, 0.08, 1.2, 0.178, pouch), // mag pouches
    box(0.1, 0.065, 0.03, 0, 1.325, 0.171, pouch),                   // admin pouch
    box(0.034, 0.12, 0.03, 0.128, 1.255, 0.176, COL.taser, 0, 0, -0.3), // yellow Taser, front left
    box(0.05, 0.1, 0.035, 0.1, 1.42, 0.163, COL.black),               // radio on the left strap
    box(0.018, 0.12, 0.018, 0.1, 1.5, 0.163, COL.black),
  ];
  if (dark) vest.push(box(0.05, 0.02, 0.004, -0.085, 1.48, 0.128, 0xdfe3e8));  // white-on-black ID number block
  const belt = [box(0.36, 0.05, 0.245, 0, 0.99, 0, dark ? COL.black : COL.coyote), box(0.08, 0.08, 0.05, 0.13, 0.97, 0.1, pouch)];
  const holster = [box(0.06, 0.2, 0.07, -0.172, 0.74, 0.01, dark ? COL.black : COL.coyote), box(0.03, 0.075, 0.035, -0.172, 0.865, 0.02, COL.gun),
    box(0.14, 0.03, 0.15, -0.12, 0.66, 0.0, dark ? COL.black : COL.coyote)];
  const kneeL = [box(0.1, 0.11, 0.045, 0.1, 0.5, 0.07, dark ? COL.black : COL.kneeTan)];
  const kneeR = [box(0.1, 0.11, 0.045, -0.1, 0.5, 0.07, dark ? COL.black : COL.kneeTan)];
  const out = { helmet: merge(helmet), vest: merge(vest), belt: merge(belt), holster: merge(holster), kneeL: merge(kneeL), kneeR: merge(kneeR) };
  kitCache.set(variant, out);
  return out;
}
let patchCache = null;
function patchMaterials() {
  if (patchCache) return patchCache;
  const mk = (bg, fg, border) => canvasTex(256, 80, (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (border) { g.strokeStyle = fg; g.lineWidth = 6; g.strokeRect(5, 5, w - 10, h - 10); }
    g.fillStyle = fg; g.font = 'bold 54px Arial, Helvetica, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('POLICE', w / 2, h / 2 + 2);
  });
  const tan = mk('#c9b98f', '#2a2620', true), blk = mk('#1a1b1e', '#b8bcc2', false);
  patchCache = {
    multicam: new THREE.MeshStandardMaterial({ color: tan ? 0xffffff : COL.patchTan, map: tan, roughness: 0.9 }),
    dark: new THREE.MeshStandardMaterial({ color: blk ? 0xffffff : 0x1a1b1e, map: blk, roughness: 0.9 }),
  };
  return patchCache;
}
const BONES = {
  head: ['head'], chest: ['chest', 'spine'], spine: ['spine'], hips: ['hips'], thighR: ['thighR', 'thigh.R', 'thigh_R'],
  shinL: ['shinL', 'shin.L', 'shin_L'], shinR: ['shinR', 'shin.R', 'shin_R'],
  upR: ['upperarmR', 'upperarm.R', 'upperarm_R'], foreR: ['forearmR', 'forearm.R', 'forearm_R'], handR: ['handR', 'hand.R', 'hand_R'],
  upL: ['upperarmL', 'upperarm.L', 'upperarm_L'], foreL: ['forearmL', 'forearm.L', 'forearm_L'], handL: ['handL', 'hand.L', 'hand_L'],
};
export function findBone(root, key) {
  for (const n of BONES[key] || [key]) { const o = root.getObjectByName(n); if (o) return o; }
  return null;
}
// Attach the fallback kit. human: people.js Human (GLB rig in human.glb.root, or the box-man fallback).
// Must run before the first animation update (bones in rest pose). Returns the created meshes.
export function sertKit(human, variant) {
  const out = [];
  const K = kitGeometries(variant === 'dark' ? 'dark' : variant === 'mixed' ? 'mixed' : 'multicam');
  const mat = kitMaterial();
  const P = patchMaterials();
  const patchMat = variant === 'dark' ? P.dark : P.multicam;
  const patchGeo = xf(new THREE.PlaneGeometry(0.17, 0.055), 0, 1.405, 0.1565);
  if (human.glb) {
    const rig = human.glb.root;
    human.root.updateMatrixWorld(true);
    const put = (geo, boneKey, material = mat) => {
      const bone = findBone(rig, boneKey) || rig;
      const m = new THREE.Mesh(geo, material);
      m.castShadow = true; m.frustumCulled = false;
      human.body.add(m); m.updateMatrixWorld(true);
      bone.attach(m);
      out.push(m); return m;
    };
    put(K.helmet, 'head'); put(K.vest, 'chest'); put(patchGeo, 'chest', patchMat); put(K.belt, 'hips');
    put(K.holster, 'thighR'); put(K.kneeL, 'shinL'); put(K.kneeR, 'shinR');
  } else if (human.torso && human.head) {
    // box-man fallback (people.js procedural): its torso group sits at hips (0.92) and the head at +0.66
    const add = (geo, parent, oy, material = mat) => { const m = new THREE.Mesh(geo, material); m.position.y = -oy; m.castShadow = true; parent.add(m); out.push(m); };
    add(K.helmet, human.head, 1.58 - 0.04); add(K.vest, human.torso, 0.92); add(patchGeo, human.torso, 0.92, patchMat); add(K.belt, human.torso, 0.92);
  }
  return out;
}

// ------------------------------------------------------------------ two-bone IK (arms onto the rifle)
export function armRig(rigRoot, side) {
  const up = findBone(rigRoot, side === 'R' ? 'upR' : 'upL'), fore = findBone(rigRoot, side === 'R' ? 'foreR' : 'foreL'), hand = findBone(rigRoot, side === 'R' ? 'handR' : 'handL');
  if (!up || !fore || !hand || !up.parent) return null;
  return { up, fore, hand, restUp: fore.position.clone().normalize(), restFore: hand.position.clone().normalize() };
}
const _S = new THREE.Vector3(), _E2 = new THREE.Vector3(), _F = new THREE.Vector3(), _u = new THREE.Vector3(), _w = new THREE.Vector3(), _d = new THREE.Vector3(), _cur = new THREE.Vector3();
const _qw = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _qd = new THREE.Quaternion();
function aimBone(bone, rest, worldDir) {
  bone.getWorldQuaternion(_qw);
  _cur.copy(rest).applyQuaternion(_qw);
  _qd.setFromUnitVectors(_cur, worldDir);
  _qw.premultiply(_qd);
  bone.parent.getWorldQuaternion(_qp).invert();
  bone.quaternion.copy(_qp.multiply(_qw));
  bone.updateMatrixWorld(true);
}
// target: world position for the wrist; pole: world direction the elbow should bend towards. Allocation-free.
export function solveArm(arm, target, pole, weight = 1) {
  const { up, fore, hand } = arm;
  up.getWorldPosition(_S); fore.getWorldPosition(_F); hand.getWorldPosition(_E2);
  const a = _S.distanceTo(_F), b = _F.distanceTo(_E2);
  if (a < 1e-4 || b < 1e-4) return;
  _d.copy(target).sub(_S);
  let dist = _d.length();
  if (dist < 1e-4) return;
  _u.copy(_d).divideScalar(dist);
  dist = Math.min(a + b - 1e-3, Math.max(Math.abs(a - b) + 1e-3, dist));
  const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist))), sinA = Math.sqrt(1 - cosA * cosA);
  _w.copy(pole).addScaledVector(_u, -pole.dot(_u));
  if (_w.lengthSq() < 1e-8) _w.set(0, -1, 0).addScaledVector(_u, _u.y);
  _w.normalize();
  // elbow
  _E2.copy(_S).addScaledVector(_u, a * cosA).addScaledVector(_w, a * sinA);
  _d.copy(_E2).sub(_S).normalize();
  if (weight < 1) { up.getWorldQuaternion(_qw); _cur.copy(arm.restUp).applyQuaternion(_qw); _d.lerp(_cur, 1 - weight).normalize(); }
  aimBone(up, arm.restUp, _d);
  fore.getWorldPosition(_F);
  _d.copy(target).sub(_F);
  if (_d.lengthSq() < 1e-8) return;
  _d.normalize();
  if (weight < 1) { fore.getWorldQuaternion(_qw); _cur.copy(arm.restFore).applyQuaternion(_qw); _d.lerp(_cur, 1 - weight).normalize(); }
  aimBone(fore, arm.restFore, _d);
}

// ------------------------------------------------------------------ POLAIR Bell 429 (fallback model)
// Model frame: nose toward -Z, y = 0 at the skid bottoms, main rotor mast at z = 0 (4.4 m behind the nose tip).
// s = metres behind the nose tip, z = s - MAST_S.
export const POLAIR_DIMS = { length: 11.68, rotorD: 10.97, tailD: 1.65, hubY: 3.23, finTop: 4.04, mastS: 4.4 };
const MAST_S = POLAIR_DIMS.mastS;
// fuselage stations: s, half width, belly y, top y
const ST = [
  [0.0, 0.05, 0.9, 0.97], [0.12, 0.28, 0.78, 1.14], [0.35, 0.47, 0.64, 1.38], [0.7, 0.62, 0.54, 1.66], [1.1, 0.73, 0.48, 1.98],
  [1.5, 0.79, 0.45, 2.28], [2.0, 0.815, 0.43, 2.55], [2.6, 0.815, 0.43, 2.72], [3.4, 0.815, 0.43, 2.8], [4.4, 0.815, 0.43, 2.8],
  [5.0, 0.81, 0.45, 2.79], [5.6, 0.78, 0.52, 2.76], [6.1, 0.7, 0.68, 2.7], [6.6, 0.6, 0.9, 2.6], [7.1, 0.46, 1.25, 2.45], [7.5, 0.34, 1.6, 2.33],
];
function section(s) {
  if (s <= ST[0][0]) return ST[0];
  for (let i = 1; i < ST.length; i++) if (s <= ST[i][0]) {
    const a = ST[i - 1], b = ST[i], t = (s - a[0]) / (b[0] - a[0]);
    return [s, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
  }
  return ST[ST.length - 1];
}
const SE = 2.8; // superellipse exponent: boxy but rounded cabin
function surfaceX(s, y) {
  const [, hw, y0, y1] = section(s), cy = (y0 + y1) / 2, hh = (y1 - y0) / 2;
  const t = Math.min(0.999, Math.abs((y - cy) / hh));
  return hw * Math.pow(1 - Math.pow(t, SE), 1 / SE);
}
// chequer band centre line in (s, y): from the belly under the mast up and back over the cowling (~57 deg)
const BAND = { s0: 4.35, y0: 0.45, s1: 5.85, y1: 2.85 };
const bandS = y => BAND.s0 + (y - BAND.y0) * (BAND.s1 - BAND.s0) / (BAND.y1 - BAND.y0);
function liveryColor(s, y) {
  if (s > bandS(y)) return COL.polBlue;
  const winBot = s < 1.5 ? 0.93 + s * 0.35 : 1.46, winTop = 2.3;
  if (s < 1.75 && y > winBot) return COL.polBlack;                  // gloss black nose + windscreen
  if (s < 5.25 && y > winBot && y < winTop) return COL.polBlack;    // cabin window band
  return COL.polWhite;
}
function fuselageGeometry() {
  const seg = 28, stations = [];
  for (let s = 0; s <= 7.5 + 1e-6; s += s < 1.5 ? 0.12 : 0.25) stations.push(Math.min(7.5, s));
  const pos = [], col = [], idx = [];
  for (const s of stations) {
    const [, hw, y0, y1] = section(s), cy = (y0 + y1) / 2, hh = (y1 - y0) / 2;
    for (let j = 0; j < seg; j++) {
      const th = j / seg * Math.PI * 2, c = Math.cos(th), sn = Math.sin(th);
      const x = hw * Math.sign(c) * Math.pow(Math.abs(c), 2 / SE), y = cy + hh * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / SE);
      pos.push(x, y, s - MAST_S);
      _c.set(liveryColor(s, y)); col.push(_c.r, _c.g, _c.b);
    }
  }
  const ns = stations.length;
  for (let i = 0; i < ns - 1; i++) for (let j = 0; j < seg; j++) {
    const a = i * seg + j, b = i * seg + (j + 1) % seg, c2 = (i + 1) * seg + j, d = (i + 1) * seg + (j + 1) % seg;
    idx.push(a, c2, b, b, c2, d);
  }
  // caps
  const capN = pos.length / 3; { const [, , y0, y1] = section(0); pos.push(0, (y0 + y1) / 2, -MAST_S); _c.set(COL.polBlack); col.push(_c.r, _c.g, _c.b); }
  for (let j = 0; j < seg; j++) idx.push(capN, j, (j + 1) % seg);
  const capT = pos.length / 3; { const [, , y0, y1] = section(7.5); pos.push(0, (y0 + y1) / 2, 7.5 - MAST_S); _c.set(COL.polBlue); col.push(_c.r, _c.g, _c.b); }
  for (let j = 0; j < seg; j++) { const base = (ns - 1) * seg; idx.push(capT, base + (j + 1) % seg, base + j); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.toNonIndexed(); g.dispose();
  n.setAttribute('aCamo', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count), 1));
  return n;
}
// Blue/white chequer squares (0.26 m, 3 deep) laid on both sides of the fuselage along the band.
function chequerGeometry() {
  const pos = [], col = [];
  const dS = BAND.s1 - BAND.s0, dY = BAND.y1 - BAND.y0, Lb = Math.hypot(dS, dY), ux = dS / Lb, uy = dY / Lb, px = uy, py = -ux;
  const SQ = 0.26, nU = Math.floor(Lb / SQ), rows = 3;
  const cW = new THREE.Color(COL.polWhite), cB = new THREE.Color(COL.polBlue);
  for (const side of [-1, 1]) for (let i = 0; i < nU; i++) for (let k = 0; k < rows; k++) {
    const corners = [];
    for (const [du, dw] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const u = (i + du) * SQ + (Lb - nU * SQ) / 2, w = (k + dw - rows / 2) * SQ;
      const s = BAND.s0 + ux * u + px * w, y = BAND.y0 + uy * u + py * w;
      const [, , y0, y1] = section(s);
      const yy = Math.min(y1 - 0.02, Math.max(y0 + 0.02, y));
      corners.push([side * (surfaceX(s, yy) + 0.006), yy, s - MAST_S]);
    }
    const c = (i + k) % 2 ? cW : cB;
    const tri = side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    for (const t of tri) { pos.push(...corners[t]); col.push(c.r, c.g, c.b); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  g.setAttribute('aCamo', new THREE.BufferAttribute(new Float32Array(pos.length / 3), 1));
  return g;
}
function finGeometry() {
  const sh = new THREE.Shape();
  // (s, y) profile of the swept upper + lower fin, extruded 0.08 m across
  sh.moveTo(10.25, 2.05); sh.lineTo(10.95, 3.95); sh.lineTo(11.45, 4.04); sh.lineTo(11.68, 3.9); sh.lineTo(11.4, 2.1);
  sh.lineTo(11.3, 1.4); sh.lineTo(11.05, 1.35); sh.lineTo(10.85, 1.95); sh.lineTo(10.25, 2.05);
  const g = new THREE.ExtrudeGeometry(sh, { depth: 0.08, bevelEnabled: false });
  g.rotateY(-Math.PI / 2); g.translate(0.04, 0, -MAST_S);
  return prep(g, COL.polBlue);
}
let polairMats = null;
function polairMaterials() {
  if (polairMats) return polairMats;
  const body = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.35 });
  const blade = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 });
  const disc = new THREE.MeshBasicMaterial({ color: 0x1c1e22, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  const atlas = canvasTex(1024, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const txt = (s, x, y, size, color, weight = 'bold') => { g.fillStyle = color; g.font = `${weight} ${size}px Arial, Helvetica, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y); };
    txt('POLICE', 256, 64, 110, '#f5f5f2');                                      // row 0 (0..128): POLICE, white
    txt('POLAIR', 256, 176, 120, '#121416', '900'); txt('QUEENSLAND', 256, 236, 42, '#121416'); // rows 128..256
    txt('POLAIR 2', 768, 64, 96, '#121416');                                     // right col row 0
    txt('VH-XPZ', 768, 192, 96, '#f5f5f2');                                      // right col row 1 (made-up rego)
    // stylised QPS badge: navy disc, silver star, crown (the real crest is not reproduced)
    g.fillStyle = '#1b2a57'; g.beginPath(); g.arc(128, 384, 110, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#d8dde2'; g.beginPath();
    for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2 - Math.PI / 2, r = k % 2 ? 60 : 100; g.lineTo(128 + Math.cos(a) * r, 384 + Math.sin(a) * r); }
    g.fill(); g.fillStyle = '#c8102e'; g.fillRect(108, 300, 40, 26);
  });
  const decal = atlas ? new THREE.MeshStandardMaterial({ map: atlas, transparent: true, alphaTest: 0.35, roughness: 0.3, metalness: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }) : null;
  const lens = new THREE.MeshBasicMaterial({ color: 0xf4f6ff });
  return (polairMats = { body, blade, disc, decal, lens });
}
export function makePolair() {
  const M = polairMaterials();
  const root = new THREE.Group(); root.name = 'polair';
  // body: fuselage, cowling, boom, fin, stabiliser + endplates, exhausts, chequer squares
  const parts = [fuselageGeometry(), chequerGeometry(), finGeometry()];
  const cow = [[3.0, 0.3, 2.74, 2.84], [3.6, 0.55, 2.7, 3.06], [6.0, 0.55, 2.7, 3.0], [6.9, 0.3, 2.6, 2.76]];
  for (let i = 0; i < cow.length - 1; i++) {
    const a = cow[i], b = cow[i + 1], s = (a[0] + b[0]) / 2, len = b[0] - a[0];
    parts.push(box((a[1] + b[1]), (a[3] - a[2] + b[3] - b[2]) / 2, len, 0, (a[2] + a[3] + b[2] + b[3]) / 4, s - MAST_S, liveryColor(s, 2.95)));
  }
  parts.push(cylY(0.12, 0.14, 0.3, 12, 0, 3.08, 0, COL.hub));                                   // mast
  const boom = prep(new THREE.CylinderGeometry(0.17, 0.3, 4.0, 14).rotateX(Math.PI / 2), COL.polBlue); xf(boom, 0, 2.1, 9.3 - MAST_S); parts.push(boom);
  parts.push(box(2.8, 0.05, 0.5, 0, 2.0, 9.75 - MAST_S, COL.polBlue));                          // horizontal stabiliser
  parts.push(box(0.04, 0.5, 0.45, 1.4, 2.0, 9.75 - MAST_S, COL.polBlue), box(0.04, 0.5, 0.45, -1.4, 2.0, 9.75 - MAST_S, COL.polBlue));
  for (const sx of [-1, 1]) parts.push(cylX(0.17, 0.12, 12, sx * 0.6, 2.55, 6.4 - MAST_S, 0x2b2b2e));   // exhausts
  parts.push(box(0.05, 0.3, 0.05, 0, 2.95, 1.35 - MAST_S, COL.skid), box(0.05, 0.25, 0.05, 0, 0.6, 0.3 - MAST_S, COL.skid)); // wire cutters
  const body = new THREE.Mesh(merge(parts), M.body); body.name = 'polair_body';
  root.add(body);
  // skids + crosstubes
  const sk = [];
  for (const sx of [-1, 1]) {
    sk.push(cylZ(0.045, 0.045, 4.4, 8, sx * 1.25, 0.045, 4.2 - MAST_S, COL.skid));
    sk.push(tube(sx * 1.25, 0.045, 2.0 - MAST_S, sx * 1.25, 0.28, 1.72 - MAST_S, 0.045, COL.skid));
    for (const s of [2.4, 5.2]) { sk.push(tube(sx * 1.25, 0.05, s - MAST_S, sx * 0.95, 0.4, s - MAST_S, 0.05, COL.skid)); sk.push(tube(sx * 0.95, 0.4, s - MAST_S, 0, 0.47, s - MAST_S, 0.05, COL.skid)); }
  }
  const skids = new THREE.Mesh(merge(sk), M.body); skids.name = 'skids'; root.add(skids);
  // FLIR ball under the chin
  const flir = new THREE.Group(); flir.name = 'flir'; flir.position.set(0, 0.5, 0.6 - MAST_S);
  flir.add(new THREE.Mesh(merge([xf(prep(new THREE.SphereGeometry(0.175, 14, 10), COL.turret)), cylY(0.11, 0.11, 0.12, 12, 0, 0.17, 0, COL.turret),
    box(0.16, 0.11, 0.05, 0, 0, -0.16, 0x2c3e55)]), M.body));
  root.add(flir);
  // searchlight in a U mount under the rear belly; the lamp looks down local -Z
  const sl = new THREE.Group(); sl.name = 'searchlight'; sl.position.set(0, 1.2, 7.45 - MAST_S);
  sl.add(new THREE.Mesh(merge([cylZ(0.125, 0.14, 0.45, 14, 0, 0, 0.02, COL.turret), box(0.03, 0.2, 0.08, 0.16, 0.08, 0, COL.turret), box(0.03, 0.2, 0.08, -0.16, 0.08, 0, COL.turret)]), M.body));
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.115, 16), M.lens); lens.position.z = -0.21; lens.rotation.y = Math.PI; lens.name = 'searchlight_lens';
  sl.add(lens); root.add(sl);
  // main rotor: 4 dark grey blades with yellow tips, light grey hub, faint blur disc
  const rm = new THREE.Group(); rm.name = 'rotor_main'; rm.position.set(0, POLAIR_DIMS.hubY, 0);
  const bl = [cylY(0.26, 0.26, 0.2, 14, 0, 0, 0, COL.hub), cylY(0.08, 0.08, 0.35, 8, 0, 0.2, 0, COL.hub)];
  const R = POLAIR_DIMS.rotorD / 2;
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2;
    const g1 = box(R - 0.55, 0.035, 0.3, (R - 0.55) / 2 + 0.2, 0, 0, COL.blade); g1.rotateY(a);
    const g2 = box(0.35, 0.036, 0.3, R - 0.175, 0, 0, COL.bladeTip); g2.rotateY(a);
    bl.push(g1, g2);
  }
  rm.add(new THREE.Mesh(merge(bl), M.blade));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 40).rotateX(-Math.PI / 2), M.disc); disc.name = 'rotor_disc'; disc.renderOrder = 3;
  rm.add(disc);
  root.add(rm);
  // tail rotor: 2x2 blades in an uneven X on the port (left) side of the fin; spins about local X
  const rt = new THREE.Group(); rt.name = 'rotor_tail'; rt.position.set(-0.28, 2.05, 10.85 - MAST_S);
  const tb = [cylX(0.07, 0.12, 10, 0, 0, 0, COL.hub)];
  const tr = POLAIR_DIMS.tailD / 2;
  for (const a of [0, Math.PI / 2 + 0.35]) {
    const g = box(0.025, tr * 2, 0.12, 0, 0, 0, COL.blade); g.rotateX(a); tb.push(g);
    const t1 = box(0.026, 0.1, 0.121, 0, tr - 0.08, 0, 0xf0f0f0); t1.rotateX(a); tb.push(t1);
    const t2 = box(0.026, 0.1, 0.121, 0, -tr + 0.08, 0, 0xf0f0f0); t2.rotateX(a); tb.push(t2);
  }
  rt.add(new THREE.Mesh(merge(tb), M.blade));
  root.add(rt);
  // titles (canvas decals, browser only)
  if (M.decal) {
    const D = [];
    const dS = BAND.s1 - BAND.s0, dY = BAND.y1 - BAND.y0, ang = Math.atan2(dY, dS);
    const put = (g, s, y, side, rotInPlane) => {
      g.rotateZ(side > 0 ? rotInPlane : -rotInPlane);
      g.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
      g.translate(side * (surfaceX(s, y) + 0.012), y, s - MAST_S);
      D.push(stripForDecal(g));
    };
    for (const side of [-1, 1]) {
      // POLICE along the rear edge of the band, reading downward (on the blue)
      const u = 1.6, w = 0.39 + 0.17, s = BAND.s0 + (dS / Math.hypot(dS, dY)) * u + (dY / Math.hypot(dS, dY)) * w, y = BAND.y0 + (dY / Math.hypot(dS, dY)) * u - (dS / Math.hypot(dS, dY)) * w;
      put(decalQuad(1.1, 0.26, [0, 0.75, 0.5, 1]), s, y, side, side > 0 ? -(Math.PI - ang) : Math.PI - ang);
      put(decalQuad(0.92, 0.4, [0, 0.5, 0.5, 0.75]), 4.35, 2.52, side, 0);          // POLAIR / QUEENSLAND
      put(decalQuad(0.3, 0.3, [0, 0, 0.25, 0.5]), 3.6, 2.52, side, 0);               // badge
      put(decalQuad(0.7, 0.14, [0.5, 0.75, 1, 1]), 4.4, 1.0, side, 0);               // callsign
    }
    for (const side of [-1, 1]) { const g = decalQuad(0.75, 0.19, [0.5, 0.5, 1, 0.75]); g.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2); g.translate(side * 0.255, 2.1, 9.0 - MAST_S); D.push(stripForDecal(g)); }
    const dm = new THREE.Mesh(mergeGeometries(D), M.decal); dm.name = 'polair_titles'; dm.renderOrder = 1;
    root.add(dm);
  }
  root.userData.procedural = true;
  root.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  return root;
}

// ------------------------------------------------------------------ Lenco BearCat G3 (fallback model)
// 6.45 x 2.4 x 2.85 m (roof kit), wheelbase 3.33, 335/80R20 tyres (1.04 m), satin black, unmarked (Brisbane truck).
export const BEARCAT_DIMS = { len: 6.45, wid: 2.4, height: 2.85, wheelbase: 3.33, tyreD: 1.04, tyreW: 0.335 };
let bcMats = null;
function bearcatMaterials() {
  if (bcMats) return bcMats;
  const plate = canvasTex(256, 96, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.strokeStyle = '#7b1e33'; g.lineWidth = 5; g.strokeRect(4, 4, w - 8, h - 8);
    g.fillStyle = '#7b1e33'; g.font = 'bold 54px Arial, Helvetica, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('123 ABC', w / 2, h / 2 + 8);
    g.font = 'bold 13px Arial'; g.fillText('QUEENSLAND', w / 2, 16);
  });
  bcMats = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3 }),
    lamp: new THREE.MeshBasicMaterial({ vertexColors: true }),
    plate: new THREE.MeshStandardMaterial({ color: 0xffffff, map: plate, roughness: 0.5 }),
    red: new THREE.MeshBasicMaterial({ color: COL.red }), blue: new THREE.MeshBasicMaterial({ color: COL.blue }),
  };
  bcMats.red.toneMapped = false; bcMats.blue.toneMapped = false;
  return bcMats;
}
export function makeBearcat() {
  const M = bearcatMaterials();
  const g = new THREE.Group(); g.name = 'sert_bearcat';
  const B = COL.bcBody, P = [];
  // armoured body: side profile (z forward, y up) extruded across the width
  const sh = new THREE.Shape();
  const prof = [[-3.2, 0.64], [-3.22, 2.62], [-3.12, 2.72], [1.05, 2.72], [1.2, 2.66], [1.62, 1.74], [1.72, 1.62], [3.0, 1.46], [3.18, 1.3], [3.22, 0.78], [3.02, 0.64]];
  sh.moveTo(prof[0][0], prof[0][1]); for (let i = 1; i < prof.length; i++) sh.lineTo(prof[i][0], prof[i][1]); sh.lineTo(prof[0][0], prof[0][1]);
  const hull = new THREE.ExtrudeGeometry(sh, { depth: 2.36, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1 });
  hull.rotateY(-Math.PI / 2); hull.translate(1.18, 0, 0);
  P.push(prep(hull, B));
  // windscreen: split two-pane armoured glass + centre post + fold-down mesh guard hinges (white studs)
  const wsAng = Math.atan2(1.2 - 1.62, 2.66 - 1.74); // lean back
  for (const sx of [-1, 1]) P.push(box(1.0, 0.92, 0.03, sx * 0.54, 2.2, 1.43, COL.bcGlass, wsAng));
  P.push(box(0.08, 0.95, 0.05, 0, 2.2, 1.44, B, wsAng));
  for (const sx of [-1, -0.5, 0.5, 1]) P.push(box(0.04, 0.04, 0.04, sx * 1.02, 2.66, 1.2, COL.bcStud));
  // side windows (mesh-screened) and gun ports, 5 a side
  for (const sx of [-1, 1]) {
    for (const z of [0.55, -0.4]) { P.push(box(0.03, 0.46, 0.52, sx * 1.19, 2.12, z, COL.bcGlass)); P.push(box(0.035, 0.5, 0.56, sx * 1.192, 2.12, z, COL.bcMesh)); }
    P.push(box(0.03, 0.4, 0.5, sx * 1.19, 2.14, -1.55, COL.bcGlass));
    for (const z of [0.55, -0.4, -1.2, -1.95, -2.7]) P.push(box(0.03, 0.12, 0.12, sx * 1.195, 1.6, z, 0x0c0c0c));
    for (const z of [1.02, 0.05, -0.92]) P.push(box(0.02, 1.9, 0.02, sx * 1.19, 1.62, z, 0x0e0e0f));   // door seams
    P.push(box(0.05, 0.03, 0.2, sx * 1.2, 1.78, 0.75, 0x0e0e0f), box(0.05, 0.03, 0.2, sx * 1.2, 1.78, -0.2, 0x0e0e0f)); // handles
    // mirrors
    P.push(box(0.35, 0.04, 0.04, sx * 1.33, 2.02, 1.35, B), box(0.06, 0.32, 0.2, sx * 1.52, 2.0, 1.35, B));
    // fender flares over the wheels, mudflaps, running step
    for (const z of [2.0, -1.33]) { P.push(box(0.16, 0.1, 1.25, sx * 1.22, 1.12, z, 0x111112)); P.push(box(0.3, 0.45, 0.02, sx * 1.02, 0.42, z - 0.62, 0x0a0a0a)); }
    P.push(box(0.22, 0.05, 1.1, sx * 1.25, 0.62, 0.3, COL.alloy));
    // whip aerials
    P.push(cylY(0.008, 0.012, 1.3, 5, sx * 0.95, 3.37, -2.9, 0x0e0e0e));
  }
  // wheels: black two-piece multi-bolt rims on run-flat 335/80R20
  const R = BEARCAT_DIMS.tyreD / 2;
  for (const sx of [-1, 1]) for (const z of [2.0, -1.33]) {
    P.push(cylX(R, BEARCAT_DIMS.tyreW, 20, sx * 1.02, R, z, COL.tyre));
    P.push(cylX(0.3, BEARCAT_DIMS.tyreW + 0.02, 14, sx * 1.02, R, z, COL.rim));
    P.push(cylX(0.1, BEARCAT_DIMS.tyreW + 0.05, 8, sx * 1.02, R, z, 0x333333));
  }
  // front: push bar / bumper, grille with LENCO badge, bash plate
  P.push(box(2.3, 0.3, 0.25, 0, 0.74, 3.3, 0x0e0e0f), box(0.1, 0.55, 0.1, 0.55, 1.0, 3.4, 0x0e0e0f), box(0.1, 0.55, 0.1, -0.55, 1.0, 3.4, 0x0e0e0f));
  P.push(box(1.25, 0.42, 0.03, 0, 1.08, 3.215, 0x0b0b0c), box(0.26, 0.06, 0.01, 0, 1.2, 3.233, 0xeeeeee));
  // roof: rails and rack, rotating turret with the tall round-topped armoured hatch standing upright
  for (const sx of [-1, 1]) P.push(box(0.05, 0.06, 3.4, sx * 1.02, 2.78, -1.1, 0x111112));
  for (const z of [-2.6, -1.1, 0.4]) P.push(box(2.04, 0.04, 0.05, 0, 2.8, z, 0x111112));
  P.push(cylY(0.5, 0.52, 0.16, 20, 0, 2.8, -1.95, B));
  P.push(box(0.66, 0.72, 0.05, 0, 3.24, -1.55, B));
  P.push(xf(prep(new THREE.CylinderGeometry(0.33, 0.33, 0.05, 16, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2), B), 0, 3.6, -1.55));
  P.push(box(0.14, 0.06, 0.06, 0, 3.35, -1.52, COL.bcGlass));      // vision block
  P.push(box(1.95, 0.1, 0.26, 0, 2.77, 0.98, 0x101012));            // light bar base
  // rear: barn doors with small barred windows, ladder, folding alloy step, LEFT HAND DRIVE sticker
  P.push(box(0.03, 1.95, 0.02, 0, 1.65, -3.235, 0x0b0b0c));
  for (const sx of [-1, 1]) { P.push(box(0.34, 0.26, 0.02, sx * 0.55, 2.2, -3.235, COL.bcGlass)); for (let k = -1; k <= 1; k++) P.push(box(0.012, 0.26, 0.025, sx * 0.55 + k * 0.1, 2.2, -3.24, COL.bcMesh)); }
  P.push(box(0.04, 1.9, 0.04, -0.72, 1.65, -3.27, 0x2a2a2a), box(0.04, 1.9, 0.04, -0.98, 1.65, -3.27, 0x2a2a2a));
  for (let k = 0; k < 6; k++) P.push(box(0.26, 0.03, 0.03, -0.85, 0.85 + k * 0.32, -3.27, 0x2a2a2a));
  P.push(box(1.5, 0.06, 0.36, 0, 0.55, -3.42, COL.alloy), box(0.5, 0.04, 0.005, 0, 0.585, -3.61, 0xdfe3e8));
  const body = new THREE.Mesh(merge(P), M.body); body.castShadow = true; body.receiveShadow = true; body.name = 'bearcat_body';
  g.add(body);
  // static lamps: headlights, tail lamps (amber over red), 5 amber cab markers
  const L = [];
  for (const sx of [-1, 1]) {
    L.push(cylZ(0.11, 0.11, 0.04, 14, sx * 0.86, 1.15, 3.215, 0xfff6d8));
    L.push(box(0.2, 0.1, 0.03, sx * 1.02, 1.2, -3.23, COL.amber), box(0.2, 0.14, 0.03, sx * 1.02, 1.06, -3.23, 0xc4161c));
    L.push(box(0.05, 0.05, 0.05, sx * 1.21, 1.9, 1.6, COL.amber));
  }
  for (let k = -2; k <= 2; k++) L.push(box(0.07, 0.05, 0.05, k * 0.28, 2.745, 1.16, COL.amber));
  L.push(box(0.2, 0.05, 0.04, 0, 2.7, -3.24, 0xc4161c));   // centre brake light
  L.push(box(0.2, 0.12, 0.04, 0.28, 2.6, -3.24, 0xfffbe8)); // rear flood
  g.add(new THREE.Mesh(merge(L), M.lamp));
  // beacons (flash): light bar halves, grille flashers, rear roof flashers. Red on the left (+X), blue on the right.
  const beacons = [];
  const bea = (mat, name, geos) => { const m = new THREE.Mesh(merge(geos), mat); m.name = name; g.add(m); beacons.push(m); };
  bea(M.red, 'beacon_red', [box(0.9, 0.08, 0.2, 0.47, 2.84, 0.98, COL.red), box(0.12, 0.07, 0.03, 0.35, 0.98, 3.225, COL.red), box(0.16, 0.1, 0.1, 0.8, 2.78, -3.12, COL.red)]);
  bea(M.blue, 'beacon_blue', [box(0.9, 0.08, 0.2, -0.47, 2.84, 0.98, COL.blue), box(0.12, 0.07, 0.03, -0.35, 0.98, 3.225, COL.blue), box(0.16, 0.1, 0.1, -0.8, 2.78, -3.12, COL.blue)]);
  // Queensland plates (made-up number)
  const pg = new THREE.PlaneGeometry(0.37, 0.14);
  const pf = new THREE.Mesh(pg, M.plate); pf.position.set(0, 0.74, 3.43); g.add(pf);
  const pr = new THREE.Mesh(pg, M.plate); pr.position.set(0, 0.86, -3.245); pr.rotation.y = Math.PI; g.add(pr);
  g.userData = { len: BEARCAT_DIMS.len, wid: BEARCAT_DIMS.wid, beacons, procedural: true };
  return g;
}

// ------------------------------------------------------------------ QPS general duties: Glock, duty belt, hands on the gun
// All procedural, riding the existing human.glb rig (tools/make_human.py and the asset are not touched):
//   pistolGeometry()      Glock 22-pattern pistol: black polymer frame and 22 deg grip, nitride slide, square trigger guard.
//                         Frame = make_human.py's carbine grip convention: origin at the centre of the grip where the right
//                         hand holds it, +Z the bore, +Y the top of the slide, +X the gun's left side.
//   qpsDutyKit(human)     a black duty belt fitted to that body's waist (measured from its rest-pose vertices, male or
//                         female), a right-hip holster with a retention hood, mag pouch, cuff case and radio, all on the hips
//                         bone, and the pistol seated in the holster. Returns the handles src/crime.js draws and aims with,
//                         or null (box-man fallback).
//   gunToHand() / holsterGun()  move the pistol between the right-hand bone (grip offset) and the holster.
//   orientHand()          turn a hand bone so its fingers and palm face given world directions (after solveArm()).
//   rotateBoneWorld()     apply a world-space rotation to a bone (upper-body twist, aim corrections).
export const PISTOL = Object.freeze({
  bore: 0.062,                 // bore axis over the grip centre (m)
  muzzleZ: 0.146,              // crown of the barrel
  gripD: 0.072, gripN: 0.027,  // grip centre from the wrist: along the fingers / out of the palm (make_human.py GRIP_D / GRIP_N)
  rake: 20 * Math.PI / 180,    // the fingers run this far under the bore (make_human.py GRIP_ANG)
});
export const PISTOL_MUZZLE = new THREE.Vector3(0, PISTOL.bore, PISTOL.muzzleZ);
let pistolGeo = null, qpsMat = null;
export function qpsMaterial() {
  return (qpsMat ||= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
}
export function pistolGeometry() {
  if (pistolGeo) return pistolGeo;
  const POLY = 0x1a1b1d, SLIDE = 0x2b2d30, DARK = 0x060606, RAKE = 22 * Math.PI / 180, P = [];
  P.push(box(0.0254, 0.033, 0.186, 0, 0.0635, 0.048, SLIDE));             // slide, z -0.045 .. 0.141
  P.push(box(0.0256, 0.012, 0.035, 0, 0.074, 0.05, 0x222427));           // ejection port
  P.push(cylZ(0.0058, 0.0058, 0.006, 10, 0, PISTOL.bore, 0.142, DARK));   // barrel crown
  P.push(box(0.027, 0.018, 0.108, 0, 0.039, 0.07, POLY));                 // dust cover + accessory rail
  P.push(box(0.013, 0.007, 0.062, 0, 0.0075, 0.043, POLY));               // trigger guard, square Glock front
  P.push(box(0.013, 0.03, 0.009, 0, 0.02, 0.0695, POLY));
  P.push(box(0.006, 0.02, 0.006, 0, 0.022, 0.037, DARK));                 // trigger
  P.push(box(0.03, 0.112, 0.05, 0, -0.005, -0.005, POLY, RAKE));          // grip, raked back
  P.push(box(0.031, 0.014, 0.03, 0, 0.043, -0.024, POLY));                // beavertail
  P.push(box(0.033, 0.011, 0.054, 0, -0.063, -0.028, POLY, RAKE));        // magazine floor plate
  P.push(box(0.004, 0.007, 0.008, 0, 0.0835, 0.13, DARK));                // front sight
  P.push(box(0.006, 0.007, 0.008, 0.0065, 0.0835, -0.032, DARK), box(0.006, 0.007, 0.008, -0.0065, 0.0835, -0.032, DARK)); // rear sight
  return (pistolGeo = merge(P));
}
// The body's waist (and right-thigh bulge) from its rest-pose vertices, once per body geometry (male / female).
const waistCache = new Map();
function waistOf(geo) {
  let W = waistCache.get(geo);
  if (W) return W;
  const N = 32, r = new Float32Array(N), p = geo.attributes.position;
  let thigh = 0.14;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (x < -0.3 || x > 0.3 || z < -0.25 || z > 0.25) continue;     // not the hands
    if (y > 0.94 && y < 1.03) {
      const k = Math.min(N - 1, Math.floor((Math.atan2(x, z) + Math.PI) / (Math.PI * 2) * N)), rr = Math.sqrt(x * x + z * z);
      if (rr > r[k]) r[k] = rr;
    }
    if (y > 0.82 && y < 0.97 && -x > thigh) thigh = -x;
  }
  let any = false;
  for (let k = 0; k < N; k++) if (r[k] > 0) any = true;
  if (!any) r.fill(0.13);
  const out = new Float32Array(N);
  for (let k = 0; k < N; k++) {                 // empty bins: linear between the filled neighbours
    if (r[k] > 0) { out[k] = r[k]; continue; }
    let a = 1, b = 1;
    while (r[(k - a + N) % N] <= 0) a++;
    while (r[(k + b) % N] <= 0) b++;
    out[k] = (r[(k - a + N) % N] * b + r[(k + b) % N] * a) / (a + b);
  }
  W = { r: out, N, thigh };
  waistCache.set(geo, W);
  return W;
}
// waist radius at compass angle a (atan2(x, z): 0 = the front, +pi/2 = the body's left)
function waistR(W, a) {
  const f = (a + Math.PI) / (Math.PI * 2) * W.N - 0.5, k = Math.floor(f), t = f - k;
  return W.r[((k % W.N) + W.N) % W.N] * (1 - t) + W.r[(((k + 1) % W.N) + W.N) % W.N] * t;
}
const BELT = { y0: 0.955, y1: 1.007, gap: 0.006, t: 0.009 };
function beltRing(W) {
  const M = 48, pos = [], idx = [];
  for (let j = 0; j <= M; j++) {
    const a = -Math.PI + j / M * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    const ri = waistR(W, a) + BELT.gap, ro = ri + BELT.t;
    pos.push(s * ro, BELT.y0, c * ro, s * ro, BELT.y1, c * ro, s * ri, BELT.y1, c * ri, s * ri, BELT.y0, c * ri);
  }
  for (let j = 0; j < M; j++) {
    const a = j * 4, b = a + 4;
    idx.push(a, b, a + 1, a + 1, b, b + 1);               // outer face
    idx.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);   // top edge
    idx.push(a + 3, b + 3, a, a, b + 3, b);               // bottom edge
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return prep(g, 0x101113);
}
// a box on the belt's outer face at compass angle a, facing out
function onBelt(W, a, y, w, h, d, hex, out = 0) {
  const R = waistR(W, a) + BELT.gap + BELT.t + d / 2 + out;
  return box(w, h, d, Math.sin(a) * R, y, Math.cos(a) * R, hex, 0, a);
}
// The hand bone's rest frame -> a basis for orientHand: fingers = bone +Y, palm normal = down-and-in in the A-pose.
function handCal(ibm, side) {
  const m = new THREE.Matrix4().copy(ibm).invert(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.decompose(p, q, s);
  const fin = new THREE.Vector3(0, 1, 0).applyQuaternion(q), Z = new THREE.Vector3(0, 0, 1);
  const palm = (side === 'R' ? Z.clone().cross(fin) : fin.clone().cross(Z)).normalize().applyQuaternion(q.clone().invert());
  const f = new THREE.Vector3(0, 1, 0), c = new THREE.Vector3().crossVectors(f, palm);
  return { palm, BlT: new THREE.Matrix4().makeBasis(f, palm, c).transpose() };
}
const kitBaseCache = new Map();
function kitBase(body, hips, handR, handL) {
  const sk = body.skeleton, geo = body.geometry;
  let K = kitBaseCache.get(geo);
  if (K) return K;
  const ib = b => { const i = sk.bones.indexOf(b); return i >= 0 ? sk.boneInverses[i] : null; };
  const ibH = ib(hips), ibR = ib(handR), ibL = ib(handL);
  if (!ibH || !ibR || !ibL) return null;
  const W = waistOf(geo);
  // pistol in the holster (rig space): muzzle down, slide top forward, grip sticking out backward over the belt
  const HW = 0.047;
  const beltOut = waistR(W, -Math.PI / 2) + BELT.gap + BELT.t, inner = Math.max(beltOut, W.thigh + 0.012);
  const Ox = -(inner + HW / 2 + 0.002), Oy = 1.02, Oz = -0.068;
  const HOL = 0x121315, HOOD = 0x0d0e0f, POUCH = 0x141517;
  const P = [beltRing(W)];
  P.push(box(HW, 0.142, 0.094, Ox, 0.937, Oz + 0.047, HOL));                     // holster body (slide + trigger guard)
  P.push(box(HW - 0.008, 0.02, 0.07, Ox, 0.858, Oz + 0.052, HOL));               // tapered toe
  P.push(box(HW + 0.004, 0.045, 0.05, Ox, 1.0275, Oz + 0.064, HOOD));            // retention hood over the rear of the slide
  P.push(box(inner - beltOut + 0.006, 0.05, 0.05, -(beltOut + inner) / 2, 0.981, Oz + 0.05, HOL));   // belt loop / spacer
  P.push(onBelt(W, 0, 0.981, 0.05, 0.034, 0.006, 0x3a3c3f));                     // buckle
  P.push(onBelt(W, 0.5, 0.972, 0.024, 0.072, 0.03, POUCH), onBelt(W, 0.74, 0.972, 0.024, 0.072, 0.03, POUCH));   // double mag pouch
  P.push(onBelt(W, -2.45, 0.978, 0.05, 0.058, 0.034, POUCH));                    // cuff case
  P.push(onBelt(W, 1.9, 0.998, 0.055, 0.11, 0.032, 0x0b0b0c));                   // radio
  { const a = 1.82, R = waistR(W, a) + BELT.gap + BELT.t + 0.022; P.push(box(0.008, 0.1, 0.008, Math.sin(a) * R, 1.1, Math.cos(a) * R, 0x0b0b0c)); }
  const beltGeo = merge(P);
  const holster = ibH.clone().multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0)).setPosition(Ox, Oy, Oz));
  // pistol in the right hand (hand-bone space): the same grip frame as the SERT carbine
  const calR = handCal(ibR, 'R'), calL = handCal(ibL, 'L');
  const d0 = new THREE.Vector3(0, 1, 0), n0 = calR.palm, g0 = new THREE.Vector3().crossVectors(d0, n0);
  const cs = Math.cos(PISTOL.rake), sn = Math.sin(PISTOL.rake);
  const Fh = d0.clone().multiplyScalar(cs).addScaledVector(g0, sn), Uh = g0.clone().multiplyScalar(cs).addScaledVector(d0, -sn);
  const grip = new THREE.Matrix4().makeBasis(n0, Uh, Fh).setPosition(d0.clone().multiplyScalar(PISTOL.gripD).addScaledVector(n0, PISTOL.gripN));
  K = { beltGeo, beltMat: ibH.clone(), holster, grip, calR, calL };
  kitBaseCache.set(geo, K);
  return K;
}
export function qpsDutyKit(human) {
  const rig = human?.glb?.root;
  if (!rig) return null;
  let body = null;
  rig.traverse(o => { if (!body && o.isSkinnedMesh && o.visible && o.skeleton && /Merged$/.test(o.name)) body = o; });
  const hips = findBone(rig, 'hips'), handR = findBone(rig, 'handR'), handL = findBone(rig, 'handL');
  const armR = armRig(rig, 'R'), armL = armRig(rig, 'L');
  if (!body || !hips || !handR || !handL || !armR || !armL) return null;
  const K = kitBase(body, hips, handR, handL);
  if (!K) return null;
  const mat = qpsMaterial();
  const belt = new THREE.Mesh(K.beltGeo, mat); belt.name = 'qps_duty_belt'; belt.castShadow = false;
  K.beltMat.decompose(belt.position, belt.quaternion, belt.scale);
  hips.add(belt);
  const gun = new THREE.Mesh(pistolGeometry(), mat); gun.name = 'qps_pistol'; gun.castShadow = false;
  const kit = { belt, gun, hips, handR, handL, K, armR, armL, spine: findBone(rig, 'spine'), chest: findBone(rig, 'chest') };
  holsterGun(kit);
  return kit;
}
// POLAIR's open right-hand cabin door, in the heli group's frame (nose +Z, right -X, skid bottoms y 0; the same for
// assets/polair.glb and makePolair()): the dark doorway over the cabin-window band and the door slid back along the hull.
let doorGeo = null;
export function heliDoorGeometry() {
  return (doorGeo ||= merge([
    box(0.03, 1.02, 1.36, -0.818, 1.45, 0.82, 0x08090b),         // doorway (cabin interior in shadow)
    box(0.02, 0.05, 1.36, -0.83, 0.94, 0.82, 0x2a2c2f),          // sill
    box(0.035, 1.18, 1.3, -0.868, 1.43, -0.52, COL.polWhite),    // sliding door, slid aft
    box(0.037, 0.55, 1.0, -0.869, 1.55, -0.52, COL.polGlass),    // its window
    box(0.05, 0.03, 1.5, -0.86, 2.06, 0.1, 0x2a2c2f),            // top rail
  ]));
}
export function holsterGun(kit) { kit.K.holster.decompose(kit.gun.position, kit.gun.quaternion, kit.gun.scale); kit.hips.add(kit.gun); }
export function gunToHand(kit) { kit.K.grip.decompose(kit.gun.position, kit.gun.quaternion, kit.gun.scale); kit.handR.add(kit.gun); }
const _hf = new THREE.Vector3(), _hp = new THREE.Vector3(), _hc = new THREE.Vector3(), _hm = new THREE.Matrix4();
const _hq = new THREE.Quaternion(), _hq2 = new THREE.Quaternion(), _hq3 = new THREE.Quaternion();
// cal: kit.K.calR / calL. finger, palm: world directions; w blends from the animated hand. Allocation-free.
export function orientHand(arm, cal, finger, palm, w = 1) {
  if (!(w > 0)) return;
  _hf.copy(finger).normalize();
  const k = palm.dot(_hf);
  _hp.copy(palm).addScaledVector(_hf, -k);
  if (_hp.lengthSq() < 1e-8) return;
  _hp.normalize();
  _hc.crossVectors(_hf, _hp);
  _hq.setFromRotationMatrix(_hm.makeBasis(_hf, _hp, _hc).multiply(cal.BlT));
  const hand = arm.hand;
  if (w < 1) { hand.getWorldQuaternion(_hq2); _hq.copy(_hq2.slerp(_hq, w)); }
  hand.parent.getWorldQuaternion(_hq3).invert();
  hand.quaternion.copy(_hq3).multiply(_hq);
  hand.updateMatrixWorld(true);
}
// world-space rotation q applied to a bone (about its own origin); call bone.updateMatrixWorld(true) after the last one
export function rotateBoneWorld(bone, q) {
  bone.parent.getWorldQuaternion(_hq3);
  bone.quaternion.premultiply(_hq3).premultiply(q).premultiply(_hq3.invert());
}
