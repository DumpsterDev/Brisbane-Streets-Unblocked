// Vehicle lights, drawn: every vehicle's lamps from its light state (mesh.userData.lights, src/vehicle-light-state.js).
//
// Cheap by construction:
//   - lamp flares: ONE instanced draw for every lamp in town (head, tail, brake, indicators, reversing lamps, light
//     bars, taxi roof signs, bus destination displays): camera-facing glows, bright from the side the lamp faces,
//     additive, bloomed at night. Positions come from each model's own lamps (anchors: the glow map of a Sketchfab car,
//     the lamp parts of a vehicles.glb model, the Scania's measured lamps, a box guess for the procedural stand-ins).
//   - headlight beams on the road at night: ONE instanced draw (a cone of light on the tarmac ahead of each car, a long
//     bright one for yours); the light bars wash the road red and blue: ONE more.
//   - the lamps on the car body itself: a Sketchfab car's glow map is split front / rear and left / right in its
//     shader (src/assets.js realCarMaterial), and each car uses the material variant of its state (head on / off,
//     tail / brake / off per side): a handful of shared programs, no extra draw calls. Light bars: their own meshes,
//     lit or dark.
//   - no THREE lights at all (a real light changes every lit material's shader).
// Vehicles are found through registerVehicle(mesh) (src/vehicles.js makeVehicleMesh calls it for every vehicle made).
import * as THREE from '../vendor/three/three.module.js';
import { A, setRealCarLamps, setBakedLamps } from './assets.js';
import { lightsOf } from './vehicle-light-state.js';
import { cpuGeometry } from './phonemem.js';

export { lightsOf } from './vehicle-light-state.js';

// ------------------------------------------------------------------ registry
const REG = new Set();
/** every vehicle mesh made (makeVehicleMesh); dropped once it has been out of the scene for a while */
export function registerVehicle(mesh, type) {
  if (!mesh?.userData) return mesh;
  if (type && !mesh.userData.vtype) mesh.userData.vtype = type;
  lightsOf(mesh);
  REG.add(mesh);
  return mesh;
}
export const registeredVehicles = () => REG;

// ------------------------------------------------------------------ where the lamps are (per model, in its frame: +Z front, +X left, y up)
const ANCH = new Map();
const V = (x, y, z) => ({ x, y, z });
const mirror = p => V(-p.x, p.y, p.z);
/** a box guess: lamps at the corners of a len x wid body (the procedural stand-ins, and any lamp not found) */
function boxGuess(len = 4.6, wid = 1.85, h = 1.5) {
  const hy = Math.min(1.05, Math.max(0.6, h * 0.36 + 0.14)), ty = Math.min(1.15, hy + 0.06);
  return { head: [V(wid / 2 - 0.34, hy, len / 2 - 0.06), V(-(wid / 2 - 0.34), hy, len / 2 - 0.06)],
    tail: [V(wid / 2 - 0.2, ty, -len / 2 + 0.06), V(-(wid / 2 - 0.2), ty, -len / 2 + 0.06)] };
}
let _cv = null;
function readPixels(img, size) {
  try {
    if (!img || !(img.width > 0)) return null;
    _cv ||= typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : document.createElement('canvas');
    _cv.width = size; _cv.height = size;
    const g = _cv.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, size, size); g.drawImage(img, 0, 0, size, size);
    return g.getImageData(0, 0, size, size).data;
  } catch { return null; }
}
/** a Sketchfab car (tools/import_cars.py): its glowing texels (glow map) on the body, front / rear, left / right */
function carAnchors(t, u) {
  const g = cpuGeometry(t?.body);           // (an iPhone keeps the model's vertices on the GPU only: a copy read back)
  if (!g) return boxGuess(u.len, u.wid, u.height);
  if (g === t.body || !g.boundingBox) g.computeBoundingBox();
  const bb = g.boundingBox, P = g.attributes.position, UV = g.attributes.uv;
  const guess = boxGuess(bb.max.z - bb.min.z, (u.wid || bb.max.x - bb.min.x), bb.max.y - bb.min.y);
  const S = 256, px = UV ? readPixels(t.emissiveMap?.userData?.glowImage || t.emissiveMap?.image, S) : null;   // (KTX2 glow map: its PNG copy, src/assets.js glowPreview)
  const out = { head: guess.head.slice(), tail: guess.tail.slice(), rev: null, sign: null };
  if (!px) return out;
  const zc = (bb.min.z + bb.max.z) / 2, zf = zc + (bb.max.z - zc) * 0.45, zr = zc - (zc - bb.min.z) * 0.45, yTop = bb.min.y + (bb.max.y - bb.min.y) * 0.8;
  const acc = {}; const add = (k, x, y, z, w) => { const a = acc[k] || (acc[k] = [0, 0, 0, 0, 0]); a[0] += x * w; a[1] += y * w; a[2] += z * w; a[3] += w; a[4]++; };
  const tails = { L: [], R: [] };      // rear red glow per side: the tail lamps are its top cluster (see below)
  for (let i = 0; i < P.count; i++) {
    let uu = UV.getX(i), vv = UV.getY(i); uu -= Math.floor(uu); vv -= Math.floor(vv);
    const o = (Math.min(S - 1, (vv * S) | 0) * S + Math.min(S - 1, (uu * S) | 0)) * 4, r = px[o], gg = px[o + 1], b = px[o + 2];
    const lum = Math.max(r, gg, b) / 255;
    if (lum < 0.45) continue;                            // (lamps bake bright; dim reflectors and glow-map fog don't count)
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), red = r > 90 && r > 1.8 * gg && r > 1.6 * b;
    if (y > yTop) { if (!red) add('sign', x, y, z, lum); continue; }   // (a taxi's roof sign)
    const L = x > 0 ? 'L' : 'R';
    if (z > zf && !red) add('h' + L, x, y, z, lum);
    else if (z < zr && red) { if (Math.abs(x) > 0.25) tails[L].push(x, y, z); }   // (not a centre high-mount stop lamp)
    else if (z < zr && lum > 0.55) add('r' + L, x, y, z, lum);
  }
  // a car's red glow at the back is its tail lamps and often bumper reflectors lower down (the Model Y: more vertices in
  // the reflectors than the lamps): the lamps are the top 0.3 m of it on each side
  for (const L of ['L', 'R']) {
    const T = tails[L]; let ymax = -Infinity;
    for (let i = 1; i < T.length; i += 3) if (T[i] > ymax) ymax = T[i];
    for (let i = 0; i < T.length; i += 3) if (T[i + 1] >= ymax - 0.3) add('t' + L, T[i], T[i + 1], T[i + 2], 1);
  }
  const c = k => { const a = acc[k]; return a && a[4] >= 3 ? V(a[0] / a[3], a[1] / a[3], a[2] / a[3]) : null; };
  const hL = c('hL'), hR = c('hR'), tL = c('tL'), tR = c('tR');
  // the lamps sit on the body's skin: out to the nose / tail of the car where the glow is
  if (hL || hR) { const a = hL || mirror(hR), b = hR || mirror(hL); out.head = [V(a.x, a.y, Math.max(a.z, bb.max.z - 0.25)), V(b.x, b.y, Math.max(b.z, bb.max.z - 0.25))]; }
  if (tL || tR) { const a = tL || mirror(tR), b = tR || mirror(tL); out.tail = [V(a.x, a.y, Math.min(a.z, bb.min.z + 0.25)), V(b.x, b.y, Math.min(b.z, bb.min.z + 0.25))]; }
  const rL = c('rL'), rR = c('rR');
  if (rL || rR) { const a = rL || mirror(rR), b = rR || mirror(rL); out.rev = [a, b]; }
  const sg = c('sign'); if (sg) out.sign = sg;
  return out;
}
/** BusLab's Scania L94UB (makeScania: faces +Z, doors on +X): lamps measured on the model */
function scaniaAnchors(u) {
  const len = u.len || 11.18, wid = u.wid || 2.57, h = u.height || 3.03;
  return { head: [V(wid / 2 - 0.36, 0.72, len / 2 + 0.02), V(-(wid / 2 - 0.36), 0.72, len / 2 + 0.02)],
    tail: [V(wid / 2 - 0.1, 1.02, -len / 2 - 0.02), V(-(wid / 2 - 0.1), 1.02, -len / 2 - 0.02)],
    sign: V(0, h - 0.3, len / 2 + 0.03), bus: true };
}
/** The Brisbane Metro (src/metro/model.js): its lamps on its sections - the head lamps in the front section's frame (f 'h':
 *  mesh.userData.headFrame), the tail lamps in the rear's (f 't': tailFrame), so they stay on the bus as it bends */
function metroAnchors(u) {
  const A = u.metro.anchors, zt = A.tail + 0.04 - A.joints[1];
  const H = (x, y, z) => Object.assign(V(x, y, z), { f: 'h' }), T = (x, y, z) => Object.assign(V(x, y, z), { f: 't' });
  return { head: [H(0.93, 0.6, A.nose - 0.12), H(-0.93, 0.6, A.nose - 0.12)], tail: [T(1.05, 1.0, zt), T(-1.05, 1.0, zt)], sign: null, bus: true };
}
/** a vehicles.glb / photo-reference model: its lamp parts by name (HeadLight, TailLight, Indicator, DestSign, TaxiSign) */
function bakedAnchors(T, u) {
  const out = boxGuess(u.len, u.wid, u.height);
  if (!T?.parts?.lamp?.length) return out;
  const acc = {}; const add = (k, x, y, z) => { const a = acc[k] || (acc[k] = [0, 0, 0, 0]); a[0] += x; a[1] += y; a[2] += z; a[3]++; };
  for (const g of T.parts.lamp) {
    const n = g.userData?.name || '', P = g.attributes.position;
    for (let i = 0; i < P.count; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i), L = x > 0 ? 'L' : 'R';
      if (n === 'HeadLight' && z > 0) add('h' + L, x, y, z);
      else if (n === 'TailLight' && z < 0) add('t' + L, x, y, z);
      else if (n === 'DestSign' || n === 'TaxiSign') add('sign', x, y, z);
    }
  }
  const c = k => { const a = acc[k]; return a && a[3] ? V(a[0] / a[3], a[1] / a[3], a[2] / a[3]) : null; };
  const hL = c('hL'), hR = c('hR'), tL = c('tL'), tR = c('tR');
  if (hL || hR) out.head = [hL || mirror(hR), hR || mirror(hL)];
  if (tL || tR) out.tail = [tL || mirror(tR), tR || mirror(tL)];
  out.sign = c('sign');
  return out;
}
function finish(a, u) {
  const sgn = p => (p.x >= 0 ? 1 : -1), wid = u.wid || 1.85;
  const f = (q, p) => { if (p.f) q.f = p.f; return q; };   // (a Metro's section frame goes with the lamp)
  const out = (p, dx) => f(V(sgn(p) * Math.min(wid / 2 - 0.06, Math.abs(p.x) + dx), p.y, p.z), p);
  a.indF = a.head.map(p => out(p, a.bus ? 0.06 : 0.14));
  a.indR = a.tail.map(p => f(V(p.x, p.y + (a.bus ? 0.32 : 0.06), p.z), p));
  a.rev ||= a.tail.map(p => f(V(sgn(p) * Math.max(0.2, Math.abs(p.x) - (a.bus ? 0.05 : 0.2)), p.y - (a.bus ? 0.28 : 0.06), p.z), p));
  a.len = u.len || 4.6; a.wid = wid;
  return a;
}
/** the lamp anchors of a vehicle mesh (cached per model) */
export function anchorsOf(mesh) {
  const u = mesh.userData, v = u.vehicle;
  const key = v ? v.key : 'proc:' + (u.vtype || '') + ':' + (u.len || 0).toFixed(2);
  let a = ANCH.get(key);
  if (a) return a;
  a = v?.kind === 'cars' ? carAnchors(A.realCars[v.model], u) : v?.kind === 'scania' ? scaniaAnchors(u) : v?.kind === 'metro' && u.metro ? metroAnchors(u)
    : v ? bakedAnchors(A.vehicles?.[v.model], u) : boxGuess(u.len, u.wid, u.height);
  a = finish(a, u);
  ANCH.set(key, a);
  return a;
}

// ------------------------------------------------------------------ the flares (one instanced draw)
const MAX_FLARES = 1600;
function flareMesh() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const mk = n => { const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLARES * n), n); a.setUsage(THREE.DynamicDrawUsage); return a; };
  g.setAttribute('iPos', mk(4)); g.setAttribute('iCol', mk(4)); g.setAttribute('iDir', mk(3));
  g.instanceCount = 0;
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec4 iPos; attribute vec4 iCol; attribute vec3 iDir;
      varying vec3 vCol; varying vec2 vQ;
      void main() {
        vQ = position.xy;
        vec3 toCam = normalize(cameraPosition - iPos.xyz);
        float f = 1.0;
        if (iCol.a > 0.5) { f = clamp(dot(toCam, iDir) * 0.95 + 0.28, 0.0, 1.0); f *= f; }   // a lamp shines the way it faces
        vCol = iCol.rgb * f;
        vec4 mv = viewMatrix * vec4(iPos.xyz, 1.0);
        float d = max(0.5, -mv.z);
        mv.xyz += normalize(-mv.xyz) * min(0.45, 0.12 + d * 0.01);   // pulled toward you: the car's own body never hides it
        mv.xy += position.xy * max(iPos.w, d * 0.0035);              // (at least ~2 px wide far off)
        gl_Position = projectionMatrix * mv;
        if (f < 0.002) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vCol; varying vec2 vQ;
      void main() {
        float r2 = dot(vQ, vQ);
        if (r2 > 1.0) discard;
        float k = exp(-r2 * 22.0) * 1.7 + exp(-r2 * 5.0) * 0.33 * (1.0 - r2);
        gl_FragColor = vec4(vCol * k, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.name = 'vehicleFlares';
  return mesh;
}
// ------------------------------------------------------------------ beams and light-bar washes on the road (instanced decals)
// (data textures, no canvas: the same in Node tests)
function dataTexture(W, H, alpha) {
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = Math.round(Math.min(1, Math.max(0, alpha((x + 0.5) / W, y / (H - 1)))) * 255);
  }
  const t = new THREE.DataTexture(d, W, H, THREE.RGBAFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
// A headlight beam on the tarmac, worked out per pixel (no texture: nothing to go boxy): two overlapping elliptical
// lobes, one from each lamp, that rise from just ahead of the bumper, are brightest a few metres out, widen and fade
// with distance; the kerb-side (left) lamp reaches a touch wider, like a dipped beam. Per instance iBeam = (cut, len,
// wid, lamp spacing) in metres: the pool fades out before `cut` (the back of the car in front, a building).
// One instanced draw for every beam in town. (src/vehicle-lights.js tests: BEAM_GLSL, beamLevel)
export const BEAM_SHAPE = {
  rise: 2.2,        // m ahead of the bumper the pool reaches full strength (no hard line at the bumper)
  reach: 0.32,      // forward falloff exp(-z^2 / (reach * len^2))
  spread0: 0.45, spread: 0.13,   // a lobe's half-width: spread0 + spread * z (m)
  stopSoft: 1.6,    // m: how softly it ends before the car ahead
  fade: [70, 130],  // m from the camera: fading out (BEAM_RANGE)
};
/** the beam's brightness at (x lateral +left, z forward from the bumper) in a len x wid pool, lamps sep apart, cut at
 *  `cut` (JS twin of the shader, for tests) */
export function beamLevel(x, z, len, wid, sep, cut = Infinity) {
  const S = BEAM_SHAPE, ss = (a, b, t) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
  if (z < 0 || z > len || Math.abs(x) > wid / 2) return 0;
  const fwd = ss(0, S.rise, z) * Math.exp(-z * z / (S.reach * len * len)) * (1 - ss(0.82 * len, len, z));
  const sp = S.spread0 + S.spread * z, h = sep / 2;
  const aL = (x - h - 0.03 * z) / (sp * 1.1), aR = (x + h + 0.012 * z) / sp;
  const lobes = Math.exp(-aL * aL * 1.3) * 1.08 + Math.exp(-aR * aR * 1.3);
  let k = 1 - Math.exp(-1.3 * lobes * fwd);
  if (Number.isFinite(cut)) k *= 1 - ss(cut - S.stopSoft, cut, z);
  k *= 1 - ss(0.8, 1, Math.abs(x) / (wid / 2));
  return k;
}
function beamMesh(max) {
  const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5);   // local z 0..1: ahead of the bumper
  const at = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); at.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iBeam', at);
  const S = BEAM_SHAPE;
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: true,
    vertexShader: `
      attribute vec4 iBeam;
      varying vec2 vM; varying vec4 vB; varying vec3 vCol; varying vec3 vW;
      void main() {
        vB = iBeam; vM = vec2(position.x * iBeam.z, position.z * iBeam.y);
        vec4 wp = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        wp = instanceMatrix * wp;
      #endif
        wp = modelMatrix * wp;
      #ifdef USE_INSTANCING_COLOR
        vCol = instanceColor;
      #else
        vCol = vec3(1.0);
      #endif
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      varying vec2 vM; varying vec4 vB; varying vec3 vCol; varying vec3 vW;
      void main() {
        float z = vM.y, L = vB.y, h = vB.w * 0.5;
        float fwd = smoothstep(0.0, ${S.rise.toFixed(2)}, z) * exp(-z * z / (${S.reach.toFixed(3)} * L * L)) * (1.0 - smoothstep(0.82 * L, L, z));
        float sp = ${S.spread0.toFixed(3)} + ${S.spread.toFixed(3)} * z;
        float aL = (vM.x - h - 0.03 * z) / (sp * 1.1), aR = (vM.x + h + 0.012 * z) / sp;
        float lobes = exp(-aL * aL * 1.3) * 1.08 + exp(-aR * aR * 1.3);
        float k = 1.0 - exp(-1.3 * lobes * fwd);
        k *= 1.0 - smoothstep(vB.x - ${S.stopSoft.toFixed(2)}, vB.x, z);
        k *= 1.0 - smoothstep(0.8, 1.0, abs(vM.x) / (vB.z * 0.5));
        k *= 1.0 - smoothstep(${S.fade[0].toFixed(1)}, ${S.fade[1].toFixed(1)}, distance(vW, cameraPosition));
        if (k < 0.002) discard;
        gl_FragColor = vec4(vCol * k, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const im = new THREE.InstancedMesh(geo, m, max);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
  im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = false; im.renderOrder = 3; im.name = 'headlightBeams';
  return im;
}
// a soft round wash (a light bar's red / blue on the road)
const poolTexture = () => dataTexture(64, 64, (u, v) => { const r = Math.hypot(u - 0.5, v - 0.5) * 2; return r >= 1 ? 0 : Math.pow(1 - r, 1.6); });
function decalMesh(tex, geo, max, name) {
  const m = new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: true });
  const im = new THREE.InstancedMesh(geo, m, max);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
  im.count = 0; im.frustumCulled = false; im.castShadow = false; im.receiveShadow = false; im.renderOrder = 3; im.name = name;
  return im;
}

// ------------------------------------------------------------------ the manager
// colours (linear, before the intensity)
const C_HEAD = [1, 0.93, 0.8], C_TAIL = [1, 0.04, 0.025], C_IND = [1, 0.42, 0.02], C_REV = [0.95, 0.95, 1], C_RED = [1, 0.06, 0.05], C_BLUE = [0.08, 0.22, 1], C_CAB = [1, 0.97, 0.9];
// How bright (k: [by day, at night]) and how big (size: flare radius m, [day, night]) each lamp is drawn; between the
// two by how dark it is. Night values sit just over the bloom threshold: a lamp glows, it doesn't flood the view.
export const LAMP = {
  head: { k: [0.3, 1.45], size: [0.22, 0.4] },     // running lights by day, dipped beams at night
  tail: { k: [0, 0.85], size: [0.2, 0.32] },
  brake: { k: [1.5, 1.65], size: [0.3, 0.34] },
  ind: { k: [1.4, 1.7], size: [0.24, 0.3] },
  rev: { k: [0.8, 1.15], size: [0.2, 0.28] },
  beacon: { k: [1.4, 2.0], size: [0.45, 0.6] },
  cab: { k: [0, 0.55], size: [0.2, 0.3] },         // a taxi's roof sign
  beam: { k: 0.24, mine: 0.5 },                    // headlight beams on the road (yours: the long bright one)
};
const lv = (a, t) => a[0] + (a[1] - a[0]) * Math.min(1, Math.max(0, t));
/** a light bar's red / blue phase (0 red lit, 1 blue) at time t for an id: the cars' beacons() timing (7 Hz) */
export const beaconPhase = (t, id) => Math.floor((t + (id % 7) * 0.091) * 7) % 2;
export const BLINK_HZ = 1.45;                          // indicators: ~87 flashes a minute (ADR 13: 60-120)
export const FLARE_RANGE = 280, BEAM_RANGE = 130;      // m from the camera
const MAX_BEAMS = 260, MAX_OBST = 400;
/** how strongly the headlight pools show on the road: nothing by day, a hint at dusk, full at night (dark 0..1, lit =
 *  the night lights' fade) */
export function beamLevel_(dark, lit = dark) {
  const t = Math.min(1, Math.max(0, (dark - 0.15) / 0.6)), s = t * t * (3 - 2 * t);
  return Math.min(1, Math.max(0, lit)) * s;
}
/**
 * opts: { scene, camera, player? (player.driving: the long beam) }
 * update(dt, time, { dark, lit }) once per drawn frame after the vehicles have moved: dark 0 (day) .. 1 (night),
 * lit = the night lights' fade (main.js updateDayNight).
 */
export function createVehicleLights(opts = {}) {
  const { scene, camera } = opts;
  const flares = flareMesh();
  const beams = beamMesh(MAX_BEAMS);
  const washes = decalMesh(poolTexture(), new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), 64, 'beaconWash');
  scene?.add(flares); scene?.add(beams); scene?.add(washes);
  const FA = flares.geometry.attributes, P4 = FA.iPos.array, C4 = FA.iCol.array, D3 = FA.iDir.array;
  const st = { n: 0, beams: 0, washes: 0, obst: 0, vehicles: 0, dark: 0, lit: 0, time: 0, busInterior: null, trim: true, beamsOn: false, skipped: 0 };
  const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Color(), _bm = new THREE.Matrix4(), _o = new THREE.Matrix4();
  const _cam = new THREE.Vector3();

  function flare(x, y, z, size, c, k, dx, dy, dz, directional = true) {
    const n = st.n; if (n >= MAX_FLARES || k <= 0.001) return;
    P4[n * 4] = x; P4[n * 4 + 1] = y; P4[n * 4 + 2] = z; P4[n * 4 + 3] = size;
    C4[n * 4] = c[0] * k; C4[n * 4 + 1] = c[1] * k; C4[n * 4 + 2] = c[2] * k; C4[n * 4 + 3] = directional ? 1 : 0;
    D3[n * 3] = dx; D3[n * 3 + 1] = dy; D3[n * 3 + 2] = dz;
    st.n = n + 1;
  }
  // a lamp at anchor p of the vehicle whose world matrix is _m, facing its +Z (s = +1) or -Z (s = -1)
  function lamp(p, s, size, c, k) {
    const F = p.f ? (p.f === 't' ? _tf : _hf) : null;
    _v.set(p.x, p.y, p.z).applyMatrix4(F ? _mf.multiplyMatrices(_m, F.matrix) : _m);
    flare(_v.x, _v.y, _v.z, size, c, k, _f.x * s, _f.y * s, _f.z * s);
  }
  let _hf = null, _tf = null; const _mf = new THREE.Matrix4();
  function worldMatrix(mesh) {
    _hf = mesh.userData.headFrame || null; _tf = mesh.userData.tailFrame || null;
    mesh.updateMatrix();
    if (mesh.parent && mesh.parent !== scene && !mesh.parent.isScene) _m.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix);
    else _m.copy(mesh.matrix);
    _f.set(_m.elements[8], _m.elements[9], _m.elements[10]).normalize();      // its +Z (forward) in the world
  }
  const shown = mesh => { for (let o = mesh; o; o = o.parent) { if (!o.visible) return false; if (o.isScene) return true; } return false; };
  // the body's own lamps (a Sketchfab car's glow map, split front / rear, left / right: src/assets.js)
  function bodyLamps(mesh, L) {
    const u = mesh.userData;
    if (u.vehicle?.kind !== 'cars' && !u.lampMesh) return;   // (a Sketchfab car's glow map, or a vehicles.glb model's lenses)
    const B = L.broken, all = B.all;
    const head = L.head === false ? 0 : L.head === true ? 2 : 1;
    const fl = all || B.head || B.headL ? 0 : head, fr = all || B.head || B.headR ? 0 : head;
    const tail = L.brake ? 2 : L.tail === false ? 0 : 1;
    const rl = all || B.tail || B.tailL ? 0 : tail, rr = all || B.tail || B.tailR ? 0 : tail;
    const k = fl * 1000 + fr * 100 + rl * 10 + rr;           // (a number: no string built per car per frame)
    if (u.lampK === k) return;
    u.lampK = k;
    const key = '' + fl + fr + rl + rr;                        // (lampKey: also set by src/vehicle-damage.js for a burnt shell)
    if (u.lampKey !== key) { u.lampKey = key; if (u.lampMesh) setBakedLamps(mesh, key); else setRealCarLamps(mesh, key); }
  }
  // the light bar: lit (flashing red / blue) or dark (the lenses unlit)
  function beacons(mesh, L, time, near, dayK) {
    const bc = mesh.userData.beacons;
    if (!bc || !bc.length) return false;
    const on = L.beacon && !L.broken.beacon && !L.broken.all;
    const ph = Math.floor((time + (mesh.id % 7) * 0.091) * 7) % 2;
    let red = null, blue = null;
    for (let i = 0; i < bc.length; i++) {
      const b = bc[i]; if (!b?.material?.color) continue;
      const ud = b.userData;
      if (!ud.litColor) { ud.litColor = b.material.color.clone(); ud.isRed = ud.litColor.r >= ud.litColor.b; ud.darkColor = ud.litColor.clone().multiplyScalar(0.16); }
      const lit = on && (ud.isRed ? ph === 0 : ph === 1);
      b.visible = true;
      b.material.color.copy(lit ? ud.litColor : ud.darkColor);
      if (lit && near) { if (ud.isRed) red ||= b; else blue ||= b; }
    }
    if (on && near) {
      for (const b of [red, blue]) {
        if (!b) continue;
        const g = b.geometry; if (!g.boundingSphere) g.computeBoundingSphere();
        b.updateMatrix();
        _v.copy(g.boundingSphere.center).applyMatrix4(b.matrix).applyMatrix4(_m);
        flare(_v.x, _v.y, _v.z, lv(LAMP.beacon.size, st.dark), b.userData.isRed ? C_RED : C_BLUE, lv(LAMP.beacon.k, st.dark) * dayK, 0, 1, 0, false);
      }
    }
    return on;
  }
  function wash(mesh, red) {
    if (st.washes >= washes.count_max) return;
    const i = st.washes++;
    _o.makeScale(11, 1, 11); _o.setPosition(0, 0.07, 0);
    washes.setMatrixAt(i, _bm.multiplyMatrices(_m, _o));
    const k = 0.3 * st.lit;
    washes.setColorAt(i, _c.setRGB(red ? k : k * 0.08, red ? k * 0.05 : k * 0.25, red ? k * 0.04 : k));
  }
  // a beam is queued while the vehicles are gone through (its matrix and colour written now), and finished once every
  // nearby vehicle is known: it stops short of the back of the car in front and of a building (cutBeams)
  const BQ = new Float32Array(MAX_BEAMS * 8);       // per beam: bumper x, z, forward x, z, len, wid, sep, self index
  const OB = new Float32Array(MAX_OBST * 6);        // per nearby vehicle: x, z, forward x, z, half length, half width
  function obstacle(a) {
    if (st.obst >= MAX_OBST) return -1;
    const j = st.obst++, o = j * 6;
    OB[o] = _m.elements[12]; OB[o + 1] = _m.elements[14]; OB[o + 2] = _f.x; OB[o + 3] = _f.z; OB[o + 4] = a.len / 2; OB[o + 5] = a.wid / 2;
    return j;
  }
  function beam(mesh, a, mine, self, level) {
    if (st.beams >= MAX_BEAMS) return;
    const i = st.beams++, len = mine ? 32 : 16, wid = mine ? 10 : 7;
    _o.makeScale(wid, 1, len); _o.setPosition(0, 0.06, a.len / 2 + 0.15);
    beams.setMatrixAt(i, _bm.multiplyMatrices(_m, _o));
    const k = level * (mine ? LAMP.beam.mine : LAMP.beam.k);
    beams.setColorAt(i, _c.setRGB(k, k * 0.93, k * 0.8));
    const q = i * 8, fl = Math.hypot(_f.x, _f.z) || 1, fx = _f.x / fl, fz = _f.z / fl, off = a.len / 2 + 0.15;
    BQ[q] = _m.elements[12] + fx * off; BQ[q + 1] = _m.elements[14] + fz * off; BQ[q + 2] = fx; BQ[q + 3] = fz;
    BQ[q + 4] = len; BQ[q + 5] = wid; BQ[q + 6] = Math.max(0.6, Math.abs(a.head[0].x - a.head[1].x)); BQ[q + 7] = self;
  }
  /** each queued beam's cut: the nearest vehicle in its path (the back of it), or a building (opts.surfaceAt code 6) */
  function cutBeams() {
    const IB = beams.geometry.attributes.iBeam, ib = IB.array, surf = opts.surfaceAt;
    for (let i = 0; i < st.beams; i++) {
      const q = i * 8, bx = BQ[q], bz = BQ[q + 1], fx = BQ[q + 2], fz = BQ[q + 3], len = BQ[q + 4], wid = BQ[q + 5], self = BQ[q + 7];
      let cut = len + 2;
      for (let j = 0; j < st.obst; j++) {
        if (j === self) continue;
        const o = j * 6, rx = OB[o] - bx, rz = OB[o + 1] - bz;
        const ahead = rx * fx + rz * fz; if (ahead < -3 || ahead > cut + 4) continue;
        const ox = OB[o + 2], oz = OB[o + 3], cosA = Math.abs(ox * fx + oz * fz), sinA = Math.abs(ox * fz - oz * fx);
        const along = cosA * OB[o + 4] + sinA * OB[o + 5], across = sinA * OB[o + 4] + cosA * OB[o + 5];
        const lat = Math.abs(rx * fz - rz * fx);
        if (lat > across + 0.45 + 0.08 * Math.max(0, ahead)) continue;   // (beside the pool, not in it)
        cut = Math.min(cut, Math.max(0, ahead - along + 0.2));
      }
      if (surf) for (let z = 1.5; z < cut; z += 1.5) {           // the pool ends at a wall: never lights a building
        const c = surf(bx + fx * z, bz + fz * z);
        if (c === 6) { cut = Math.max(0, z - 1.5); break; }
      }
      ib[i * 4] = cut; ib[i * 4 + 1] = len; ib[i * 4 + 2] = wid; ib[i * 4 + 3] = BQ[q + 6];
    }
    IB.clearUpdateRanges(); IB.addUpdateRange(0, st.beams * 4); IB.needsUpdate = true;
  }

  // nothing lit and nothing to stop a beam: the parked cars by day (lightsOff), most of every frame's vehicles on a
  // phone's street - no world matrix, anchors or obstacle for them (st.trim: on; __game.vlights.trim = false for A/B)
  const unlit = (mesh, L) => !st.beamsOn && !(L.head === true || L.head === 'auto' || L.brake || L.reverse || L.tail === true || (L.tail === 'auto' && st.dark > 0.15)
    || L.left || L.right || L.hazard || L.beacon || (L.sign !== false && mesh.userData.vtype === 'taxi' && st.dark > 0.2) || mesh.userData.beacons?.length);
  function vehicle(mesh, time, blink, mine) {
    const L = mesh.userData.lights;
    bodyLamps(mesh, L);
    if (st.trim && mesh !== mine && unlit(mesh, L)) { st.skipped++; return; }
    // (out of flare range - most of the parked and moving cars - nothing below needs the world matrix: for a vehicle
    //  straight in the scene its position says so without composing one)
    const top = !mesh.parent || mesh.parent === scene || mesh.parent.isScene;
    if (top) {
      const px = mesh.position.x - _cam.x, pz = mesh.position.z - _cam.z;
      if (px * px + pz * pz >= FLARE_RANGE * FLARE_RANGE) { beacons(mesh, L, time, false, 1); return; }
    }
    worldMatrix(mesh);
    const dx = _m.elements[12] - _cam.x, dz = _m.elements[14] - _cam.z, d2 = dx * dx + dz * dz;
    const near = d2 < FLARE_RANGE * FLARE_RANGE;
    const dayK = 1;
    const bar = beacons(mesh, L, time, near, dayK);
    if (!near) return;
    st.vehicles++;
    const a = anchorsOf(mesh), dark = st.dark, B = L.broken, dead = B.all;
    const self = d2 < (BEAM_RANGE + 40) * (BEAM_RANGE + 40) ? obstacle(a) : -1;   // (what a beam stops at: cutBeams)
    if (dead) return;
    // headlights: dipped at night, running lights by day
    const head = L.head === true || (L.head === 'auto');
    if (head) {
      const night = L.head === true ? Math.max(dark, 0.6) : dark;
      const k = lv(LAMP.head.k, night), size = lv(LAMP.head.size, night) + (a.bus ? 0.05 : 0);
      if (!B.head && !B.headL) lamp(a.head[0], 1, size, C_HEAD, k);
      if (!B.head && !B.headR) lamp(a.head[1], 1, size, C_HEAD, k);
      // the pool on the road: only as it gets dark (by day / at dusk it's lost in the daylight); one lamp out, half of it
      const bl = beamLevel_(dark, st.lit) * (B.head || (B.headL && B.headR) ? (mine ? 0.35 : 0) : B.headL || B.headR ? 0.6 : 1);
      if (bl > 0.01 && d2 < BEAM_RANGE * BEAM_RANGE) beam(mesh, a, mine, self, bl);
    }
    // tail / brake lights
    const tailOn = L.tail === true || (L.tail === 'auto' && dark > 0.15);
    const tk = L.brake ? lv(LAMP.brake.k, dark) : tailOn ? lv(LAMP.tail.k, Math.max(dark, L.tail === true ? 0.6 : 0)) : 0;
    if (tk > 0) {
      const size = lv(L.brake ? LAMP.brake.size : LAMP.tail.size, dark);
      if (!B.tail && !B.tailL) lamp(a.tail[0], -1, size, C_TAIL, tk);
      if (!B.tail && !B.tailR) lamp(a.tail[1], -1, size, C_TAIL, tk);
    }
    if (L.reverse) { for (const p of a.rev) lamp(p, -1, lv(LAMP.rev.size, dark), C_REV, lv(LAMP.rev.k, dark)); }
    // indicators (and hazards): front and rear on that side, blinking
    if (blink) {
      const ik = lv(LAMP.ind.k, dark), isz = lv(LAMP.ind.size, dark);
      const left = (L.left || L.hazard) && !B.left, right = (L.right || L.hazard) && !B.right;
      if (left) { lamp(a.indF[0], 1, isz, C_IND, ik); lamp(a.indR[0], -1, isz, C_IND, ik); }
      if (right) { lamp(a.indF[1], 1, isz, C_IND, ik); lamp(a.indR[1], -1, isz, C_IND, ik); }
    }
    // a taxi's roof sign at night, while it's for hire (a bus's destination display glows by itself: src/bus-signs.js)
    if (a.sign && mesh.userData.vtype === 'taxi' && L.sign !== false && dark > 0.2) {
      _v.set(a.sign.x, a.sign.y, a.sign.z).applyMatrix4(_m);
      flare(_v.x, _v.y, _v.z, lv(LAMP.cab.size, dark), C_CAB, lv(LAMP.cab.k, dark), 0, 1, 0, false);
    }
    if (bar && st.lit > 0.05 && d2 < 90 * 90) wash(mesh, Math.floor((time + (mesh.id % 7) * 0.091) * 7) % 2 === 0);
  }

  // the Scania's saloon lights after dark (its interior material is shared by every bus)
  function busInterior(lit) {
    if (st.busInterior === null) {
      st.busInterior = [];
      A.scania?.scene?.traverse(o => {
        if (!o.isMesh) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!/interior/i.test(m.name || '') || m.transparent || st.busInterior.includes(m)) continue;
          m.emissiveMap = m.map; m.emissive?.setRGB(1, 0.94, 0.82); m.emissiveIntensity = 0; m.needsUpdate = true;
          st.busInterior.push(m);
        }
      });
    }
    for (const m of st.busInterior) m.emissiveIntensity = lit * 0.75;
  }

  // bicycle-sized lamps (a Lime scooter, an e-bike: not vehicle meshes of their own): a white lamp on the stem, a red one
  // at the back, queued for this frame (main.js: your ride, the delivery riders)
  // (f0006: a Lime's lamps are not an e-bike's - the tail lens sits low on the rear fender, 0.15 m up and 0.585 m back
  //  (assets/vehicles.glb scooter TailLight), the head lamp on the stem at 0.98 m, 0.3 m forward. The e-bike numbers put
  //  the Lime's red glow in mid-air half a metre behind it.) kind 'scooter' | 'bike'; s: the vehicle's scale.
  const BIKE_LAMPS = { bike: [0.55, 1.05, 0.7, 0.5], scooter: [0.31, 0.98, 0.6, 0.15] };
  // light bars that aren't vehicle meshes of their own (src/ferry/police.js: the Water Police launches, drawn
  // instanced): a source fn(lamp) called each update, lamp(x, y, z, isRed) for each lens lit this frame - the same glow
  // as a police car's bar (beacons above)
  const barSources = [];
  function beaconSource(fn) { if (!barSources.includes(fn)) barSources.push(fn); }
  const barLamp = (x, y, z, isRed) => {
    const dx = x - _cam.x, dz = z - _cam.z; if (dx * dx + dz * dz > FLARE_RANGE * FLARE_RANGE) return;
    flare(x, y, z, lv(LAMP.beacon.size, st.dark), isRed ? C_RED : C_BLUE, lv(LAMP.beacon.k, st.dark), 0, 1, 0, false);
  };   // head fwd, head up, tail back, tail up (m)
  const bikes = [];
  function bike(x, y, z, heading, kind = 'bike', s = 1) { bikes.push(x, y, z, heading, kind === 'scooter' ? 1 : 0, s || 1); }
  function bikeLamps() {
    const dark = st.dark;
    for (let i = 0; i < bikes.length; i += 6) {
      const x = bikes[i], y = bikes[i + 1], z = bikes[i + 2], fx = Math.sin(bikes[i + 3]), fz = Math.cos(bikes[i + 3]);
      const L = bikes[i + 4] ? BIKE_LAMPS.scooter : BIKE_LAMPS.bike, s = bikes[i + 5];
      const dx = x - _cam.x, dz = z - _cam.z; if (dx * dx + dz * dz > FLARE_RANGE * FLARE_RANGE) continue;
      flare(x + fx * L[0] * s, y + L[1] * s, z + fz * L[0] * s, lv(LAMP.head.size, dark) * 0.5 * s, C_HEAD, lv(LAMP.head.k, dark) * 0.8, fx, 0, fz);
      flare(x - fx * L[2] * s, y + L[3] * s, z - fz * L[2] * s, lv(LAMP.tail.size, dark) * (bikes[i + 4] ? 0.32 : 0.5) * s, C_TAIL, Math.max(0.5, lv(LAMP.tail.k, dark)), -fx, 0, -fz);
    }
    bikes.length = 0;
  }
  function update(dt, time, light = {}) {
    st.dark = light.dark ?? 0; st.lit = light.lit ?? st.dark; st.time = time;
    st.n = 0; st.beams = 0; st.washes = 0; st.vehicles = 0; st.obst = 0; st.skipped = 0;
    st.beamsOn = beamLevel_(st.dark, st.lit) > 0.01;          // (a beam anywhere: every vehicle near is something it may stop at)
    if (camera) _cam.copy(camera.position);
    const blink = (time * BLINK_HZ) % 1 < 0.5;
    const mine = opts.player?.driving?.mesh || null;
    for (const mesh of REG) {
      if (!mesh.parent) { mesh.userData._gone = (mesh.userData._gone || 0) + 1; if (mesh.userData._gone > 900) REG.delete(mesh); continue; }
      mesh.userData._gone = 0;
      if (!shown(mesh)) continue;
      vehicle(mesh, time, blink, mesh === mine);
    }
    bikeLamps();
    for (let i = 0; i < barSources.length; i++) barSources[i](barLamp);
    if (st.beams) cutBeams();
    busInterior(st.lit);
    const g = flares.geometry;
    g.instanceCount = st.n;
    for (const k of ['iPos', 'iCol', 'iDir']) { const at = g.attributes[k]; at.clearUpdateRanges(); at.addUpdateRange(0, st.n * at.itemSize); at.needsUpdate = true; }
    flares.visible = st.n > 0;
    beams.count = st.beams; beams.visible = st.beams > 0;
    if (st.beams) { beams.instanceMatrix.needsUpdate = true; beams.instanceColor.needsUpdate = true; }
    washes.count = st.washes; washes.visible = st.washes > 0;
    if (st.washes) { washes.instanceMatrix.needsUpdate = true; washes.instanceColor.needsUpdate = true; }
  }
  /** (warmShaders, before it compiles anything: the Scania saloon's emissive map goes on now - added on the first frame
   *  of play it changed the shared interior material's program, a ~150 ms compile right after Play, 2026-10-10) */
  //  ... and every registered vehicle's lamp anchors, worked out now (per model, cached): on the first frame of play
  //  they were 60 ms of the 170-200 ms task right after Play on desktop (tools/perf/play_hitch.mjs --window)
  function prepare() {
    busInterior(st.lit);
    for (const mesh of REG) { try { anchorsOf(mesh); } catch { /* worked out when first drawn instead */ } }
  }
  /** (warmShaders: draw everything once so the programs compile behind the start screen) */
  function warm(on) { flares.visible = beams.visible = washes.visible = !!on; if (on) { beams.count = Math.max(1, beams.count); washes.count = Math.max(1, washes.count); } }
  washes.count_max = 64; beams.count_max = MAX_BEAMS;
  return {
    update, warm, prepare, bike, beaconSource, flares, beams, washes,
    get stats() { return { flares: st.n, beams: st.beams, washes: st.washes, vehicles: st.vehicles, skipped: st.skipped, registered: REG.size, dark: st.dark }; },
    /** skip the vehicles with nothing lit (default on; false: every one in range composed, as before - A/B) */
    get trim() { return st.trim; }, set trim(v) { st.trim = !!v; },
    /** debug: the flares of one vehicle mesh right now ([{x, y, z, size, r, g, b}]) */
    debugFlares() { const out = []; for (let i = 0; i < st.n; i++) out.push({ x: P4[i * 4], y: P4[i * 4 + 1], z: P4[i * 4 + 2], size: P4[i * 4 + 3], r: C4[i * 4], g: C4[i * 4 + 1], b: C4[i * 4 + 2] }); return out; },
  };
}
