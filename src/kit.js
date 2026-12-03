import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import * as T from './textures.js';
import { lookMaterial } from './osm/looks.js';

export const rnd = (a, b) => a + Math.random() * (b - a);
/** three.js draws a transparent double-sided material twice (back faces, then front), flagging the material for a full
 *  shader-program re-check both times, every frame (tools/perf/programs.js found 94 such objects re-checked ~700 times a
 *  frame). For the flat or thin see-through parts this game has (glass, decals, contact shading, beams) the order buys
 *  nothing: draw them once. New materials say forceSinglePass themselves; this catches what models load with. */
export function singlePass(root) {
  let n = 0;
  root.traverse(o => { const ms = o.material; if (!ms) return; for (const m of Array.isArray(ms) ? ms : [ms]) if (m.transparent && m.side === 2 && !m.forceSinglePass) { m.forceSinglePass = true; n++; } });
  return n;
}
export const pick = a => a[Math.floor(Math.random() * a.length)];
// Models that carry parts they mostly don't show - a person's rig (both bodies, every hair style, cap, hood, beard,
// backpack, guitar, bottle: ~14 of 20 meshes hidden), a vehicle (its far / near LOD meshes, fit-outs, beacons): three.js
// updated every part's world matrix every frame anyway (and inverted each skinned mesh's bind matrix). shownOnlyMatrices
// makes the object's update walk only what is shown; a part shown again is updated on that frame's walk, before it's
// drawn. Otherwise exactly three.js's Object3D.updateMatrixWorld (a child with an update of its own still gets it).
const O3_UPDATE = THREE.Object3D.prototype.updateMatrixWorld;
function updateShown(o, force) {
  if (o.matrixAutoUpdate) o.updateMatrix();
  if (o.matrixWorldNeedsUpdate || force) {
    if (o.matrixWorldAutoUpdate === true) {
      if (o.parent === null) o.matrixWorld.copy(o.matrix);
      else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
    }
    o.matrixWorldNeedsUpdate = false;
    force = true;
  }
  const ch = o.children;
  for (let i = 0, l = ch.length; i < l; i++) {
    const c = ch[i];
    if (!c.visible) continue;
    if (c.updateMatrixWorld === O3_UPDATE || c.updateMatrixWorld === updateShownMatrixWorld) updateShown(c, force);
    else c.updateMatrixWorld(force);
  }
}
function updateShownMatrixWorld(force) { updateShown(this, force); }
/** obj (and everything under it) gets its world matrices updated for the shown parts only */
export function shownOnlyMatrices(obj) { if (obj) obj.updateMatrixWorld = updateShownMatrixWorld; return obj; }

// Deterministic RNG so the city is the same every visit.
let seed = 1988; // Expo 88
export function srand(s) { seed = s; }
export function sr(a = 0, b = 1) {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return a + (seed / 4294967296) * (b - a);
}
export const spick = a => a[Math.floor(sr() * a.length)];

// ---------- geometry helpers ----------
export function box(w, h, d, x = 0, y = 0, z = 0, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
export function boxMM(x0, x1, y0, y1, z0, z1) {
  return box(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
}
export function cyl(rt, rb, h, x, y, z, seg = 8) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y + h / 2, z);
  return g;
}
export function sphere(r, x, y, z, detail = 1) {
  const g = new THREE.IcosahedronGeometry(r, detail);
  g.translate(x, y, z);
  return g;
}
// A box stretched between two points (for truss members, rails, cables).
const _up = new THREE.Vector3(0, 1, 0);
export function beam(a, b, t = 0.4, t2 = t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const g = new THREE.BoxGeometry(t, t2, len);
  const m = new THREE.Matrix4();
  const mid = A.clone().add(B).multiplyScalar(0.5);
  const dir = B.clone().sub(A).normalize();
  const up = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : _up;
  m.lookAt(A, B, up);
  m.setPosition(mid);
  g.applyMatrix4(m);
  return g;
}
// Planar world-space UVs so tiling textures line up across everything.
export function worldUV(g, su = 4, sv = su, ou = 0, ov = 0) {
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
    let u, v;
    if (Math.abs(ny) > 0.7) { u = p.getX(i) / su; v = -p.getZ(i) / sv; }
    else if (Math.abs(nx) > Math.abs(nz)) { u = -Math.sign(nx) * p.getZ(i) / su; v = p.getY(i) / sv; }
    else { u = Math.sign(nz) * p.getX(i) / su; v = p.getY(i) / sv; }
    uv.setXY(i, u + ou, v + ov);
  }
  uv.needsUpdate = true;
  return g;
}
// Plane (facing +normal) with explicit UV rectangle - used for signs from atlases.
export function signPlane(w, h, uvr, x, y, z, ry = 0) {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.attributes.uv;
  const [u0, v0, u1, v1] = uvr;
  uv.setXY(0, u0, v1); uv.setXY(1, u1, v1); uv.setXY(2, u0, v0); uv.setXY(3, u1, v0);
  g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}

// Alpha-tested foliage thins out with distance: each mip level averages leaf alpha with the transparent gaps, so far
// crowns drop below the alphaTest cut, lose their leaf cards and show only their solid cores (green balls). Scale the
// alpha up with the sampled mip level (w x h = the map's size in px) so coverage holds at any distance.
export function keepAlphaCoverage(mat, w, h, k = 0.3) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', `#ifdef USE_MAP
  { vec2 q_ = vMapUv * vec2(${w.toFixed(1)}, ${h.toFixed(1)}), a_ = dFdx(q_), b_ = dFdy(q_);
    diffuseColor.a *= 1.0 + ${k.toFixed(2)} * max(0.0, 0.5 * log2(max(dot(a_, a_), dot(b_, b_)))); }
#endif
#include <alphatest_fragment>`);
  };
  mat.customProgramCacheKey = () => `alphaCov${w}x${h}k${k}`;
  return mat;
}

// ---------- materials ----------
// Ground, kerb, stone, brick and roof keys are CC0 photo PBR sets (textures.js PHOTO, assets/textures/CREDITS.md),
// recoloured to data/REFERENCE.md. Every such material has userData.tileM = real metres per texture repeat:
//   builders call worldUV(geometry, M[key].userData.tileM) so the texture has its true size and tiles seamlessly.
// Textures stream in after makeMaterials() returns (a flat placeholder colour shows until then);
// await materialsReady() before the first frame to avoid pop-in.
export function makeMaterials(renderer) {
  const lam = (color, o = {}) => new THREE.MeshLambertMaterial({ color, ...o });
  const fac = T.makeFacades();
  const aniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  for (const k in fac) fac[k].map.anisotropy = aniso;
  // Linear-space colour multiplier that turns a set's baked mean colour into `hex` (so one photo set serves several keys).
  const tint = (hex, base) => {
    const a = new THREE.Color(hex), b = new THREE.Color(base);
    return new THREE.Color(a.r / b.r, a.g / b.g, a.b / b.b);
  };
  // Photo PBR material. `o.color` (hex) retints the set; `o.tileM` overrides the repeat size; `o.surf` = surfaceDetail options.
  const pbr = (key, o = {}) => {
    const s = T.photoSet(key, aniso), P = T.PHOTO[key];
    const m = new THREE.MeshStandardMaterial({
      map: s.map, normalMap: s.normalMap, roughnessMap: s.roughnessMap, roughness: 1, metalness: 0,
      color: o.color ? tint(o.color, P.mean) : 0xffffff,
    });
    if (o.normalScale) m.normalScale.setScalar(o.normalScale);
    m.userData.tileM = o.tileM ?? s.tileM;
    m.userData.photo = key;
    T.surfaceDetail(m, o.surf || {});
    return m;
  };
  const tactile = (base, stud, hi) => { // 0.8 m pad, 5 x 5 truncated domes
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    g.fillStyle = base; g.fillRect(0, 0, 64, 64);
    for (let y = 8; y < 64; y += 16) for (let x = 8; x < 64; x += 16) { g.fillStyle = stud; g.beginPath(); g.arc(x + 1, y + 1, 5, 0, 7); g.fill(); g.fillStyle = hi; g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    const m = lam(0xffffff, { map: t, normalMap: T.normalFromHeight(c, 3) }); m.userData.tileM = 0.8;
    return m;
  };
  const M = {
    // Brisbane asphalt: medium grey fine aggregate, crack-sealed and patched (wear mask), polished darker wheel paths come from macro noise.
    // Retinted lighter and warmer than the set's #646260: under ACES and the blue sky light that rendered sunlit roads at
    // ~L65 charcoal-blue, where the Street View references at the same spots read L110-180 light grey (data/reference).
    asphalt: pbr('asphalt', { color: '#a69f92', surf: { period: 60, amt: 0.16, amt2: 0.08, roughVar: 0.25, wear: 0.9, wearPeriod: 40 } }),
    // CBD footpath: light speckled granite pavers, 600 x 300 stretcher bond.
    paver: pbr('paver', { surf: { period: 45, amt: 0.1, amt2: 0.06, roughVar: 0.2 } }),
    // Queen Street Mall: blue-grey granite 600 x 900 slabs.
    mall: pbr('mall', { surf: { period: 45, amt: 0.08, amt2: 0.05, roughVar: 0.15 } }),
    // Lawn: mown couch; the macro tint makes drier, yellower patches.
    grass: pbr('grass', { normalScale: 0.8, surf: { period: 35, amt: 0.18, amt2: 0.1, tint: [1.15, 1.04, 0.7], tintAmt: 0.35, roughVar: 0.1 } }),
    sand: pbr('sand', { surf: { period: 30, amt: 0.1, amt2: 0.06 } }),
    // Cliff / riverbank rock (Kangaroo Point rhyolite look). Rock is scale-ambiguous: 3 m per repeat.
    rock: pbr('rock', { surf: { period: 25, amt: 0.2, amt2: 0.1, roughVar: 0.1 } }),
    // Kerb faces: plain light-grey concrete (see kerbStone for the heritage tuff blocks).
    kerb: pbr('concrete', { color: '#b8b5ad', surf: { period: 30, amt: 0.12, amt2: 0.06 } }),
    contact: (() => { // baked ambient occlusion: dark at the wall, fading out across the footpath
      const c = document.createElement('canvas'); c.width = 4; c.height = 64; const g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 0, 64); gr.addColorStop(0, '#fff'); gr.addColorStop(0.35, '#777'); gr.addColorStop(1, '#000');
      g.fillStyle = gr; g.fillRect(0, 0, 4, 64);
      const t = new THREE.CanvasTexture(c);
      return new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: t, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
    })(),
    // TGSI pads. In the CBD they are charcoal on light granite (REFERENCE.md top-10 #1); yellow is the exception.
    tactile: tactile('#3c3f44', '#2a2c30', '#4a4e54'),
    tactileYellow: tactile('#e5b81e', '#c99b10', '#f7d44a'),
    concrete: pbr('concrete', { surf: { period: 30, amt: 0.12, amt2: 0.06 } }),
    darkConcrete: pbr('concrete', { color: '#8d8a84', surf: { period: 30, amt: 0.14, amt2: 0.07 } }),
    // Paint: white lines, amber no-stopping line on the gutter lip, red-oxide bus lanes, green bike lanes (REFERENCE.md).
    line: lam(0xf0f0ea),
    yellowLine: lam(0xe0a93a),
    redLane: lam(0x8c4a3e),
    greenLane: lam(0x58925f),
    shop: (() => { const t = T.shopfrontTex(); return lam(0xffffff, { map: t, emissiveMap: t, emissive: 0xffe0b0, emissiveIntensity: 0 }); })(),
    // Flat CBD roofs: grey gravel ballast / membrane.
    roof: pbr('gravel', { surf: { period: 40, amt: 0.18, amt2: 0.08 } }),
    plant: lam(0xa9aaa6),
    // Heritage sandstone (City Hall / Queen St honey-buff), a darker weathered base course, and pale grey-cream (Treasury).
    sandstone: pbr('sandstone', { surf: { period: 80, amt: 0.1, amt2: 0.05 } }),
    sandstoneDark: pbr('sandstone', { color: '#b09c7c', surf: { period: 80, amt: 0.12, amt2: 0.06 } }),
    whiteStone: pbr('sandstone', { color: '#e3dccd', surf: { period: 80, amt: 0.08, amt2: 0.04 } }),
    steel: lam(0x7a8288),
    black: lam(0x1b1d20),
    darkGrey: lam(0x3a3d42),
    white: lam(0xf3f3f1),
    awning: lam(0xdedad2),
    awningTop: lam(0x6e7176),
    signs: (() => { const t = T.signAtlas(); return lam(0xffffff, { map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0 }); })(),
    fig: lam(0x2d5527),
    tree: lam(0x4d7d35),
    tree2: lam(0x3f6d2f),
    jacaranda: lam(0x8e72cf),
    bottle: lam(0x5a8a3c),
    bougain: lam(0xd33f8f),
    trunk: lam(0x6b5a48),
    figTrunk: lam(0x7b7266),
    palmTrunk: lam(0x8c7c63),
    frond: lam(0xffffff, { map: T.frondTex(), alphaTest: 0.5, side: THREE.DoubleSide }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9fc3d0, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.2, depthWrite: false }),
    bronze: lam(0x6c5332),
    fabric: lam(0xfbfbf6, { side: THREE.DoubleSide }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xd0d4d8, roughness: 0.25, metalness: 1 }),
    brickRed: pbr('brick', { surf: { period: 60, amt: 0.12, amt2: 0.05 } }),
    timber: lam(0x8a5e3b),
    lagoon: new THREE.MeshStandardMaterial({ color: 0x5fb3a6, roughness: 0.06, metalness: 0.1, transparent: true, opacity: 0.9 }), // Streets Beach: milky turquoise
    pole: lam(0x6f7479),
    lampGlow: lam(0xfff3d0, { emissive: 0x6b6450 }),
    red: lam(0xc8302a),
    yellow: lam(0xf2c418),
    blue: lam(0x1d4f9c),
    busBlue: lam(0x12398a),
    orange: lam(0xe2791f),
    // ---- new keys (materials owner) ----
    mulch: pbr('mulch', { surf: { period: 20, amt: 0.15, amt2: 0.08 } }),                 // garden beds: red-brown bark mulch
    clayPaver: pbr('claypaver', { surf: { period: 40, amt: 0.1, amt2: 0.06 } }),          // South Bank / Ann St red-brown clay pavers (herringbone)
    aggregate: pbr('aggregate', { surf: { period: 35, amt: 0.1, amt2: 0.06 } }),          // exposed-aggregate concrete paths (South Bank, park paths)
    kerbStone: pbr('sandstone', { color: '#8a7a72', surf: { period: 12, amt: 0.22, amt2: 0.1 } }), // heritage Brisbane-tuff kerb blocks (Edward/Adelaide/Ann/Creek St)
    kgs: pbr('mall', { color: '#b3b5b6', tileM: 2.4, surf: { period: 50, amt: 0.08, amt2: 0.05 } }), // King George Square: big light-grey granite slabs
  };
  for (const k of ['tree', 'tree2', 'fig', 'jacaranda', 'bougain', 'bottle']) {
    M['leaf_' + k] = keepAlphaCoverage(new THREE.MeshLambertMaterial({ map: T.leafTex(k), alphaTest: 0.45, side: THREE.DoubleSide }), 256, 256);
  }
  keepAlphaCoverage(M.frond, 128, 256);
  // Facades keep the procedural window generator (emissive windows at night). Added realism: a photo detail map on the
  // wall pixels (sandstone blocks / concrete grain), per-building tint and dirt via world-space macro noise, street-level grime.
  const REP = [T.TILE_W / 3, T.TILE_H / 3]; // detail maps cover ~3 m
  const FACADE_SURF = {
    sandstone: { detail: T.detailTex('stone', aniso), detailAmt: 0.9, grime: 0.18, period: 160, amt: 0.14, amt2: 0.05, tint: [1.02, 0.97, 0.9], tintAmt: 0.5 },
    brick: { detail: T.detailTex('grain', aniso), detailAmt: 0.5, grime: 0.15, period: 160, amt: 0.14, amt2: 0.05 },
    concrete: { detail: T.detailTex('grain', aniso), detailAmt: 0.8, grime: 0.16, period: 160, amt: 0.14, amt2: 0.06, tint: [1.04, 1.0, 0.92], tintAmt: 0.6 },
    podium: { detail: T.detailTex('grain', aniso), detailAmt: 0.8, grime: 0.16, period: 160, amt: 0.14, amt2: 0.06, tint: [0.95, 0.98, 1.04], tintAmt: 0.6 },
    apartment: { detail: T.detailTex('grain', aniso), detailAmt: 0.5, grime: 0.12, period: 160, amt: 0.1, amt2: 0.04 },
  };
  for (const k in fac) {
    const glassy = k.startsWith('glass');
    M['f_' + k] = new THREE.MeshStandardMaterial({ map: fac[k].map, emissiveMap: fac[k].emi, emissive: 0xffe0b4, emissiveIntensity: 0,   // (lit rooms: warm, not white)
      roughnessMap: fac[k].rm, metalnessMap: fac[k].rm, roughness: 1, metalness: glassy ? 0.9 : 0.6, normalMap: fac[k].nrm, envMapIntensity: glassy ? 1.2 : 0.8 });
    // glass towers: only a subtle per-building brightness shift (reflections do the rest)
    const sOpt = FACADE_SURF[k] || { period: 200, amt: 0.08, amt2: 0, roughVar: 0.1 };
    T.surfaceDetail(M['f_' + k], { ...sOpt, detailRep: REP });
  }
  // per-building facades (src/osm/looks.js): one material, the look rides on the vertices
  M.f_look = lookMaterial();
  // tower crowns (buildings.js emitCrownX): opaque reflective glass for sloped glass tops, and white / light metal
  M.crownGlass = new THREE.MeshStandardMaterial({ color: 0x7e9db0, roughness: 0.07, metalness: 0.88, envMapIntensity: 1.2 });
  M.crownWhite = new THREE.MeshStandardMaterial({ color: 0xeceeee, roughness: 0.45, metalness: 0.15 });
  M.crownMetal = new THREE.MeshStandardMaterial({ color: 0xaeb5ba, roughness: 0.3, metalness: 0.85 });
  M.copper = new THREE.MeshStandardMaterial({ color: 0xc0632b, roughness: 0.42, metalness: 0.55 });     // Aurora's crown blades
  // landmark structures (src/osm/landmarks.js): the Story Bridge's grey steel and its cream concrete piers
  M.bridgeSteel = new THREE.MeshStandardMaterial({ color: 0x7a8288, roughness: 0.5, metalness: 0.5 });
  M.pierConcrete = new THREE.MeshStandardMaterial({ color: 0xcdc6b6, roughness: 0.9, metalness: 0 });
  // heritage buildings (src/osm/crowns/heritage.js, landmarks.js): domes, spires, roofs, columns
  M.sandstone = new THREE.MeshStandardMaterial({ color: 0xd2bd93, roughness: 0.88, metalness: 0 });      // Helidon sandstone
  M.verdigris = new THREE.MeshStandardMaterial({ color: 0x6c9c87, roughness: 0.6, metalness: 0.25 });   // Customs House's copper dome
  M.zinc = new THREE.MeshStandardMaterial({ color: 0x5a6168, roughness: 0.55, metalness: 0.45 });       // Parliament's mansards
  M.slate = new THREE.MeshStandardMaterial({ color: 0x3e4449, roughness: 0.7, metalness: 0.1 });        // cathedral roofs, spires
  M.terracotta = new THREE.MeshStandardMaterial({ color: 0xa4583d, roughness: 0.8, metalness: 0 });     // St John's nave tiles
  M.paleRoof = new THREE.MeshStandardMaterial({ color: 0xb9bdbc, roughness: 0.5, metalness: 0.35 });    // corrugated iron, painted pale
  M.render = new THREE.MeshStandardMaterial({ color: 0xd9d4c8, roughness: 0.9, metalness: 0 });         // the Old Windmill's render
  M.timberRed = new THREE.MeshStandardMaterial({ color: 0x7a3a2a, roughness: 0.75, metalness: 0 });     // its gallery
  M.creamRender = new THREE.MeshStandardMaterial({ color: 0xe4dccb, roughness: 0.85, metalness: 0 });   // the William Jolly Bridge
  M.signalRed = new THREE.MeshStandardMaterial({ color: 0xb02a25, roughness: 0.5, metalness: 0.2 });     // the Maritime Museum lighthouse's lantern
  return M;
}
// Resolves when every photo texture has loaded (or fallen back). Call after makeMaterials(); never rejects.
export function materialsReady() { return T.texturesReady(); }

// ---------- batching: merge by material and 200 m chunk ----------
const CHUNK_M = 200;
// camera distance (to the chunk centre, so the nearest culled piece is ~140 m closer) past which a batch is not drawn
const FAR_CULL = { small: 400, dc_leaves: 1000, dc_atlas: 1000 };
// every distance-culled decoration chunk, so the graphics preset can draw them nearer or further (src/graphics.js decor)
export const decorLods = [];
let decorScale = 1;
/** decoration detail: 1 = the distances above, 0.6 = drawn out to 60% of them */
export function setDecorDetail(f) {
  decorScale = f;
  for (const l of decorLods) l.levels[1].distance = l.userData.cut * f;
}
export class Batcher {
  constructor() { this.map = new Map(); }
  add(key, g) {
    if (!g.attributes.uv) {
      const n = g.attributes.position.count;
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    }
    const ng = g.index ? g.toNonIndexed() : g;
    // keep position / normal / uv, plus the per-building facade look (osm/looks.js aLook*) on f_look geometry
    for (const k of Object.keys(ng.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && !k.startsWith('aLook')) ng.deleteAttribute(k);
    ng.computeBoundingSphere();
    const c = ng.boundingSphere.center;
    const ck = key + '|' + Math.floor(c.x / 200) + ',' + Math.floor(c.z / 200);
    let a = this.map.get(ck);
    if (!a) this.map.set(ck, a = []);
    a.push(ng);
  }
  flush(parent, M, noShadow = new Set()) {
    const far = [];
    for (const [ck, list] of this.map) {
      // 'key~ns': same material, but a separate batch that casts no shadow and is dropped beyond FAR_CULL.small
      // (small stuff such as garden shrubs, 2-3 px tall at that range)
      const [key, flag] = ck.split('|')[0].split('~');
      const geo = mergeGeometries(list, false);
      list.length = 0;                      // (the pieces are copied into the batch: let them go now, chunk by chunk, not
                                            //  all at the end: on a phone the merge was the memory peak of the whole load)
      const mat = M[key];
      if (!mat) throw new Error('missing material ' + key);
      const mesh = new THREE.Mesh(geo, mat);
      const ns = flag === 'ns' || noShadow.has(key) || mat.transparent;
      mesh.castShadow = !ns;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      parent.add(mesh);
      const cut = flag === 'ns' ? FAR_CULL.small : FAR_CULL[key];
      if (cut) { const [cx, cz] = ck.split('|')[1].split(',').map(Number); far.push([mesh, (cx + 0.5) * CHUNK_M, (cz + 0.5) * CHUNK_M, cut]); }
    }
    this.map.clear();
    // Distance-cull whole chunks of small detail: every batch used to draw out to the 5 km far plane (all the trees and
    // shrubs of South Bank from the spawn). A LOD at the chunk centre with an empty far level; the mesh keeps an identity
    // world matrix. Done after the plain parent.add() calls so knock.js (which wraps flush and parent.add) still sees
    // one mesh per batch in order; the LOD goes in through the prototype add, the mesh moves under it.
    for (const [mesh, x, z, cut] of far) {
      const lod = new THREE.LOD();
      lod.position.set(x, 0, z); lod.updateMatrix(); lod.matrixAutoUpdate = false;
      THREE.Object3D.prototype.add.call(parent, lod);
      // (hysteresis: once cut it comes back 6% nearer, so a chunk on the line doesn't flicker as you walk; stage 8)
      const none = new THREE.Object3D(); none.matrixAutoUpdate = false;   // (the empty far level: nothing to compose each frame)
      lod.addLevel(mesh, 0); lod.addLevel(none, cut * decorScale, 0.06);
      lod.userData.cut = cut; decorLods.push(lod);
      mesh.position.set(-x, 0, -z); mesh.updateMatrix();
      lod.updateMatrixWorld(true);
    }
  }
}
