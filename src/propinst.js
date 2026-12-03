// Instanced street furniture from assets/props.glb: one draw call per prop x material for the whole city.
// The real OSM city has thousands of props (1600+ street lights and signal poles alone), so instances are STREAMED:
// every InstancedMesh holds only the instances within `radius(propName)` of the camera focus (update(x, z) re-packs
// them when the focus has moved ~12 m). Draw calls stay the same; triangles and shadow-map work drop ~10x.
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { TOUCH, LITE } from './device.js';
import { vStandard } from './stream/vmat.js';

// Phones: a prop's plain-colour parts (no textures, no glow, opaque: the poles' grey, the boxes' black, the steel) are
// one InstancedMesh with the colour, roughness and metalness on the vertices (src/stream/vmat.js V:std) - a signal pole
// was 11 draws (and 6 more in the shadow pass), it is 7 (tools/perf/results/phone-drawcalls-2026-10-08.md).
// ?propmerge=0 / 1 forces it either way; the desktop draws each part as before.
const PROP_MERGE = (() => { const q = typeof location !== 'undefined' && /[?&]propmerge=([01])\b/.exec(location.search); return q ? q[1] === '1' : (TOUCH || LITE); })();
const plainStd = m => m && m.isMeshStandardMaterial && !m.isMeshPhysicalMaterial && !m.transparent && !(m.alphaTest > 0) && !m.map && !m.normalMap && !m.bumpMap
  && !m.roughnessMap && !m.metalnessMap && !m.emissiveMap && !m.alphaMap && !m.aoMap && !m.lightMap && !m.envMap && !m.displacementMap && !m.flatShading
  && !(m.emissive && m.emissive.getHex()) && m.vertexColors !== true && !m.polygonOffset && m.visible !== false && m.fog !== false && m.toneMapped !== false
  && m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile && !DECAL.test(m.name || '');
/** parts [{ mat, g }] -> the same, with the plain-colour parts of each side folded into one vertex-coloured part */
const VSTD = new Map();
// the merged lenses' material (k lenses): white x the instance's colour for the lens this vertex belongs to - what each
// lens's own MeshBasicMaterial x instanceColor drew
const LENSMAT = new Map();
function lensMaterial(k) {
  let m = LENSMAT.get(k);
  if (m) return m;
  m = new THREE.MeshBasicMaterial({ color: 0xffffff });
  m.name = 'lenses' + k;
  const decl = Array.from({ length: k }, (_, j) => `attribute vec3 lc${j};`).join('\n');
  let pick = `lc${k - 1}`;
  for (let j = k - 2; j >= 0; j--) pick = `(lensK < ${j}.5 ? lc${j} : ${pick})`;
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute float lensK;\n${decl}\nvarying vec3 vLens;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n\tvLens = ${pick};`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLens;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vLens, opacity );');
  };
  m.customProgramCacheKey = () => 'lenses' + k;
  LENSMAT.set(k, m);
  return m;
}
function mergeParts(parts) {
  const bySide = new Map(), out = [];
  for (const p of parts) {
    if (!plainStd(p.mat)) { out.push(p); continue; }
    let l = bySide.get(p.mat.side); if (!l) bySide.set(p.mat.side, l = []);
    l.push(p);
  }
  for (const [side, list] of bySide) {
    if (list.length < 2) { out.push(...list); continue; }
    const gs = list.map(({ mat, g }) => {
      const c = g.clone(), n = c.attributes.position.count, col = new Float32Array(n * 3), rmi = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        col[i * 3] = mat.color.r; col[i * 3 + 1] = mat.color.g; col[i * 3 + 2] = mat.color.b;
        rmi[i * 3] = mat.roughness; rmi[i * 3 + 1] = mat.metalness; rmi[i * 3 + 2] = mat.envMapIntensity ?? 1;
      }
      c.setAttribute('color', new THREE.BufferAttribute(col, 3)); c.setAttribute('rmi', new THREE.BufferAttribute(rmi, 3));
      return c;
    });
    if (!VSTD.has(side)) { const m = vStandard(); m.side = side; VSTD.set(side, m); }
    out.push({ mat: VSTD.get(side), g: mergeGeometries(gs), merged: list.length });
  }
  return out;
}

// Per-instance "lens" children: signal lamps (coloured by decor.makeLensUpdater) and the bus stop name band / shelter
// poster (decor.setupBusStopLenses gives each instance its own atlas cell through the instance colour).
const LENS = /^(lamp_[RAG]|ped_[RG]|stopname|adpanel)/;
// Flat ground decals (tactile indicators): no shadow casting, pulled in front of the footpath.
const DECAL = /Decal/;

export function prepProps(gltf) {
  const T = {};
  for (const node of gltf.scene.children) {
    node.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    const byMat = new Map(), lenses = [];
    node.traverse(o => {
      if (!o.isMesh) return;
      const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      const m = LENS.exec(o.name);
      if (m) { lenses.push({ key: m[1], g, mat }); return; }
      if (DECAL.test(mat.name || '')) { mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -4; }
      if (!byMat.has(mat)) byMat.set(mat, []);
      byMat.get(mat).push(g);
    });
    const parts = [...byMat].map(([mat, gs]) => ({ mat, g: mergeGeometries(gs) }));
    // lenses of the same colour merge too (a pole has one of each); the glb material (srcMat) keeps its textures
    const lk = new Map();
    for (const l of lenses) { if (!lk.has(l.key)) lk.set(l.key, []); lk.get(l.key).push(l); }
    T[node.name] = { parts, lenses: [...lk].map(([key, ls]) => ({ key, g: mergeGeometries(ls.map(l => l.g)), srcMat: ls[0].mat })) };
  }
  return T;
}

// Default streaming radius (m) per prop: tall things are seen from further away.
const TALL = /signal_pole|mast_arm|street_light/;
export const defaultPropRadius = name => (TALL.test(name) ? 330 : /bus_shelter|bus_stop/.test(name) ? 240 : /^tgsi_/.test(name) ? 110 : 170);

// placements: { propName: [{x, y, z, ry, meta}] }
// opts.radius(name) -> m (Infinity = never streamed). Returns { lensSets, glowMats, update(x, z, force) }.
// lensSets[i].im is a proxy with setColorAt(i, color) + instanceColor.needsUpdate (original placement indices),
// so colour writers (decor.makeLensUpdater) keep working while the real InstancedMesh holds a packed subset.
export function instanceProps(scene, props, placements, opts = {}) {
  const radiusOf = opts.radius || defaultPropRadius;
  const q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), m = new THREE.Matrix4();
  const lensSets = [], glowMats = new Set(), streams = [];
  const OFF = new THREE.Color(0x151515);
  for (const name in placements) {
    const P = props[name], list = placements[name];
    if (!P || !list.length) continue;
    const n = list.length;
    const full = new Float32Array(n * 16), xs = new Float32Array(n), zs = new Float32Array(n);
    list.forEach((o, i) => { m.compose(p.set(o.x, o.y, o.z), q.setFromAxisAngle(Y, o.ry), one); m.toArray(full, i * 16); xs[i] = o.x; zs[i] = o.z; });
    const R = radiusOf(name);
    const S = { name, n, full, xs, zs, R, idx: new Int32Array(n), count: n, meshes: [], lenses: [], lx: Infinity, lz: Infinity, geoR: 0 };
    for (let i = 0; i < n; i++) S.idx[i] = i;
    const mk = (g, mat) => {
      const im = new THREE.InstancedMesh(g, mat, n);
      im.instanceMatrix.array.set(full);
      if (Number.isFinite(R)) im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (!g.boundingSphere) g.computeBoundingSphere();
      S.geoR = Math.max(S.geoR, g.boundingSphere.radius + g.boundingSphere.center.length());
      im.computeBoundingSphere();
      scene.add(im);
      return im;
    };
    for (const part of PROP_MERGE ? (P.mergedParts ||= mergeParts(P.parts)) : P.parts) {
      const im = mk(part.g, part.mat);
      im.castShadow = !part.mat.transparent && !DECAL.test(part.mat.name || ''); im.receiveShadow = true;
      if (part.mat.emissive && part.mat.emissive.getHex()) glowMats.add(part.mat);
      S.meshes.push(im);
    }
    // phones: a signal's lamps and walk / don't-walk men (up to 5 lens sets, each its own draw) as ONE instanced draw:
    // one colour attribute per lens per instance, each lens's vertices pick theirs (lensMaterial below)
    const lampLenses = PROP_MERGE ? P.lenses.filter(L => /^(lamp_|ped_)/.test(L.key)) : [];
    if (lampLenses.length >= 2 && lampLenses.length <= 6) {
      const k = lampLenses.length;
      const geo = mergeGeometries(lampLenses.map((L, j) => { const c = L.g.clone(); c.setAttribute('lensK', new THREE.BufferAttribute(new Float32Array(c.attributes.position.count).fill(j), 1)); return c; }));
      const im = mk(geo, lensMaterial(k));
      const attrs = lampLenses.map((_, j) => {
        const a = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3); a.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < n; i++) { a.array[i * 3] = OFF.r; a.array[i * 3 + 1] = OFF.g; a.array[i * 3 + 2] = OFF.b; }
        geo.setAttribute('lc' + j, a);
        return a;
      });
      lampLenses.forEach((L, j) => {
        const cols = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { cols[i * 3] = OFF.r; cols[i * 3 + 1] = OFF.g; cols[i * 3 + 2] = OFF.b; }
        const repack = () => {
          const a = attrs[j].array, idx = S.idx;
          for (let q = 0; q < S.count; q++) { const t = idx[q] * 3; a[q * 3] = cols[t]; a[q * 3 + 1] = cols[t + 1]; a[q * 3 + 2] = cols[t + 2]; }
          attrs[j].needsUpdate = true;
        };
        S.lenses.push({ im, cols, repack });
        const proxy = {
          isProxy: true, count: n, mesh: im,
          setColorAt(i, c) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; },
          instanceColor: { set needsUpdate(v) { if (v) repack(); }, get needsUpdate() { return false; } },
        };
        lensSets.push({ key: L.key, prop: name, im: proxy, metas: list.map(o => o.meta || {}), srcMat: L.srcMat || null });
      });
      S.meshes.push(im);
    }
    for (const L of P.lenses) {
      if (lampLenses.length >= 2 && lampLenses.length <= 6 && lampLenses.includes(L)) continue;
      const im = mk(L.g, new THREE.MeshBasicMaterial({ color: 0xffffff }));
      for (let i = 0; i < n; i++) im.setColorAt(i, OFF);
      const cols = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { cols[i * 3] = OFF.r; cols[i * 3 + 1] = OFF.g; cols[i * 3 + 2] = OFF.b; }
      const lens = { im, cols };
      const repack = () => {
        const a = im.instanceColor.array, idx = S.idx;
        for (let k = 0; k < S.count; k++) { const j = idx[k] * 3; a[k * 3] = cols[j]; a[k * 3 + 1] = cols[j + 1]; a[k * 3 + 2] = cols[j + 2]; }
        im.instanceColor.needsUpdate = true;
      };
      lens.repack = repack;
      const proxy = {
        isProxy: true, count: n, mesh: im,
        setColorAt(i, c) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; },
        instanceColor: { set needsUpdate(v) { if (v) repack(); }, get needsUpdate() { return false; } },
      };
      S.lenses.push(lens);
      S.meshes.push(im);
      lensSets.push({ key: L.key, prop: name, im: proxy, metas: list.map(o => o.meta || {}), srcMat: L.srcMat || null });
    }
    streams.push(S);
  }
  const sphere = new THREE.Vector3();
  function update(x, z, force = false) {
    for (const S of streams) {
      if (!Number.isFinite(S.R)) continue;
      if (!force && Math.abs(x - S.lx) < 12 && Math.abs(z - S.lz) < 12) continue;
      S.lx = x; S.lz = z;
      const R2 = S.R * S.R, idx = S.idx, xs = S.xs, zs = S.zs;
      let c = 0, y = 0;
      for (let i = 0; i < S.n; i++) { const dx = xs[i] - x, dz = zs[i] - z; if (dx * dx + dz * dz < R2) idx[c++] = i; }
      S.count = c;
      if (c) y = S.full[idx[0] * 16 + 13];
      for (const im of S.meshes) {
        const a = im.instanceMatrix.array, f = S.full;
        for (let k = 0; k < c; k++) { const s = idx[k] * 16, d = k * 16; for (let e = 0; e < 16; e++) a[d + e] = f[s + e]; }
        im.count = c;
        im.instanceMatrix.needsUpdate = true;
        im.visible = c > 0;
        if (!im.boundingSphere) im.boundingSphere = new THREE.Sphere();
        im.boundingSphere.center.copy(sphere.set(x, y, z));
        im.boundingSphere.radius = S.R + S.geoR;
      }
      for (const L of S.lenses) L.repack();
    }
  }
  return { lensSets, glowMats: [...glowMats], update, streams };
}
