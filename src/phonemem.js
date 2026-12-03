// Phones and tablets (src/device.js TOUCH): the textures that load at desktop size are halved in place before the GPU
// gets them. iOS Safari kills a tab at roughly 1-1.5 GB (WebGL textures and buffers included), and this game's car
// atlases alone were 16 x 2048 px (~21 MB each with mips). Called by src/main.js once the city is built, again when
// the late car models arrive (assets.js A.lateLoad), and at Play.
//   images (car / bus / prop atlases, photos)  -> at most 1024 px on the long side
//   canvases (sign and shop atlases, painted once)  -> at most 2048 px on the long side (sign text stays legible)
// Data, render-target, cube, video and compressed textures are left alone, and so is anything already that small.

import { BufferGeometry as THREE_BG } from '../vendor/three/three.module.js';

const done = new WeakSet();
const MB = n => n / 1048576;

function shrink(img, max) {
  const w = img.naturalWidth || img.videoWidth || img.width || 0, h = img.naturalHeight || img.videoHeight || img.height || 0;
  if (!w || !h || Math.max(w, h) <= max) return null;
  const k = max / Math.max(w, h), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext('2d');
  if (!g) return null;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, saved: (w * h - c.width * c.height) * 4 * 1.33 };
}

function visitTexture(t, stats, opt) {
  if (!t?.isTexture || t.isDataTexture || t.isCubeTexture || t.isVideoTexture || t.isCompressedTexture || t.isRenderTargetTexture || t.isDepthTexture) return;
  const src = t.source || t;
  if (done.has(src)) return;
  done.add(src);
  const img = t.image;
  if (!img || img.data) return;              // (a data texture by another name)
  const isCanvas = (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) || (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas);
  const isImage = (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) || (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement);
  if (!isCanvas && !isImage) return;
  if (isImage && typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement && !img.complete) { done.delete(src); return; }   // (not loaded yet: next pass)
  const w = img.naturalWidth || img.width || 0, h = img.naturalHeight || img.height || 0;
  if (Math.max(w, h) <= (isCanvas ? opt.maxCanvas : opt.maxImage)) return;
  queue.push([t, isCanvas ? opt.maxCanvas : opt.maxImage]);
  stats.queued++;
}
// The shrinking itself (a canvas draw of a 2048 px image, then the new upload: 10-40 ms each on a phone) goes through a
// queue: all at once while the city loads, a few milliseconds' worth at a time in play (a dozen late car atlases at
// once was a 600 ms freeze, two seconds into the first walk).
const queue = [];
let timer = 0, totals = { n: 0, saved: 0 };
function drain(budgetMs) {
  timer = 0;
  const t0 = performance.now();
  while (queue.length && performance.now() - t0 < budgetMs) {
    const [t, max] = queue.shift();
    try {
      const r = shrink(t.image, max);
      if (!r) continue;
      t.dispose();                           // (any GPU copy was allocated at the old size: three keeps storage otherwise)
      t.image = r.canvas;
      t.needsUpdate = true;
      totals.n++; totals.saved += r.saved;
    } catch { /* a tainted or detached image: leave it */ }
  }
  if (queue.length && !timer) timer = setTimeout(() => drain(budgetMs), 60);
}

function collect(x, out, depth = 0) {
  if (!x || depth > 4) return;
  if (x.isObject3D) { out.push(x); return; }
  if (typeof x === 'object' && !ArrayBuffer.isView(x)) for (const v of Object.values(x)) if (v && typeof v === 'object') collect(v, out, depth + 1);
}

/** roots: Object3Ds, or plain objects holding them (the asset cache); opt.budgetMs: how long this call may shrink for
 *  (the rest follows in slices of the same length). -> { queued, n shrunk now, savedMB now, waiting } */
export function phoneTextures(roots, opt = {}) {
  const o = { maxImage: 1024, maxCanvas: 2048, budgetMs: 6, ...opt };
  const stats = { queued: 0 };
  const objs = [];
  for (const r of [].concat(roots)) collect(r, objs);
  for (const root of objs) root.traverse?.(obj => {
    for (const m of [].concat(obj.material || [])) {
      if (!m) continue;
      for (const k in m) { const v = m[k]; if (v && v.isTexture) visitTexture(v, stats, o); }
      if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) visitTexture(u.value, stats, o);
    }
  });
  const before = totals.n, savedBefore = totals.saved;
  if (queue.length) drain(o.budgetMs);
  return { queued: stats.queued, n: totals.n - before, savedMB: Math.round(MB(totals.saved - savedBefore)), waiting: queue.length };
}

// ---------------------------------------------------------------- model geometry kept on the GPU only (iPhones)
// The vehicle models' geometries (every car of a model draws the same ones) keep their vertex arrays in JS after upload
// for the few things that read them: a dent clones the body (src/vehicle-damage.js), the lamp finder walks its
// vertices once per model (src/vehicle-lights.js). On an iPhone the arrays go once the GPU has them (gpuOnly), and
// those readers ask cpuGeometry(g) for a copy instead: the arrays as they are, or read back from the GPU buffers
// (WebGL2 getBufferSubData; a dent is rare and a read-back of one body is a millisecond or two). The index stays in JS
// (WebGL2 can't read an element-array buffer back), so do the bounds. setGpuReadback(renderer) once at start.
let GL = null;
export function setGpuReadback(renderer) { GL = renderer?.getContext?.() || null; }
function captureAndDrop() {   // (a BufferAttribute's onUpload: three has just bound and filled its buffer)
  const gl = GL, a = this.array;
  if (gl && a) { this.__gl = { buf: gl.getParameter(gl.ARRAY_BUFFER_BINDING), Ctor: a.constructor, n: a.length, gl }; }
  this.array = null;
}
/** drop g's vertex arrays (not its index) once uploaded; bounds first. -> g */
export function gpuOnly(g) {
  if (!g?.attributes || !GL || g.userData?.gpuOnly) return g;
  if (g.morphAttributes && Object.keys(g.morphAttributes).length) return g;
  if (!g.boundingBox) g.computeBoundingBox();
  if (!g.boundingSphere) g.computeBoundingSphere();
  for (const a of Object.values(g.attributes)) if (a.array && !a.isInterleavedBufferAttribute && a.onUploadCallback !== captureAndDrop && a.onUploadCallback !== dropArray) a.onUpload(captureAndDrop);
  g.userData.gpuOnly = true;
  return g;
}
/** a geometry with every vertex array in JS: g itself when it still has them, else a copy read back from the GPU
 *  (null when that can't be done: not uploaded yet with its arrays gone, a lost context) */
export function cpuGeometry(g) {
  if (!g?.attributes) return null;
  const attrs = Object.entries(g.attributes);
  if (attrs.every(([, a]) => a.array || a.data?.array)) return g;
  const out = new THREE_BG();
  for (const [k, a] of attrs) {
    let arr = a.array;
    if (!arr) {
      const s = a.__gl; if (!s || !s.buf) return null;
      arr = new s.Ctor(s.n);
      try { const gl = s.gl; gl.bindBuffer(gl.COPY_READ_BUFFER, s.buf); gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, arr); gl.bindBuffer(gl.COPY_READ_BUFFER, null); }
      catch { return null; }
    } else arr = arr.slice();
    out.setAttribute(k, new a.constructor(arr, a.itemSize, a.normalized));
  }
  if (g.index) { if (!g.index.array) return null; out.setIndex(new g.index.constructor(g.index.array.slice(), 1)); }
  for (const gr of g.groups) out.addGroup(gr.start, gr.count, gr.materialIndex);
  out.boundingBox = g.boundingBox?.clone() || null; out.boundingSphere = g.boundingSphere?.clone() || null;
  out.userData = { ...g.userData, gpuOnly: false, readBack: true };
  return out;
}

// ---------------------------------------------------------------- uploaded texture data (iPhones)
// A KTX2 texture keeps its transcoded mip levels in JS after the GPU has them (three.js would read them again only to
// upload again), and a canvas texture keeps its canvas. On an iPhone, once a texture is on the GPU at its current
// version, the copy goes:
//   compressed (KTX2: the models', the photo sets)   every mip level's data -> an empty array (sizes kept)
//   canvas, opted in (t.userData.freeCanvas: painted once by its maker, never redrawn, never cloned later)
//                                                    the canvas -> a 1 px stand-in; original GPU dimensions retained for accounting
// Uploaded again later (a version bump, a dispose, a clone with other sampler settings) it would come up blank instead
// of crashing - which is why canvases only go when their maker says so. A lost WebGL context reloads the page on a
// phone anyway (src/main.js). Returns { textures, MB } freed this pass.
const EMPTY = new Uint8Array(0);
const STUB = { w: 0, c: null };
function stubCanvas() {
  if (!STUB.c && typeof document !== 'undefined') { STUB.c = document.createElement('canvas'); STUB.c.width = STUB.c.height = 1; }
  return STUB.c;
}
export function freeUploadedTextures(renderer, roots, { compressed = true } = {}) {
  const props = renderer?.properties;
  if (!props) return { textures: 0, MB: 0 };
  let n = 0, bytes = 0;
  const seen = new Set();
  const visit = t => {
    if (!t?.isTexture || seen.has(t) || t.userData?.cpuFreed) return;
    seen.add(t);
    const p = props.get(t);
    if (!p.__webglTexture || p.__version !== t.version) return;          // (not on the GPU yet, or an upload pending)
    if (compressed && t.isCompressedTexture && t.mipmaps?.length && !t.isDataTexture) {
      let b = 0; for (const m of t.mipmaps) b += m?.data?.byteLength || 0;
      if (!b) return;
      t.mipmaps = t.mipmaps.map(m => ({ width: m.width, height: m.height, data: EMPTY }));
      t.userData.cpuFreed = true; n++; bytes += b;
      return;
    }
    const im = t.image;
    if (t.userData?.freeCanvas && im && typeof im.getContext === 'function' && im.width > 1) {
      bytes += im.width * im.height * 4;
      const s = stubCanvas(); if (!s) return;
      t.userData.uploadedSize = { width: im.width, height: im.height };
      t.source.data = s; t.userData.cpuFreed = true; n++;
      // Dropping the JS reference alone leaves the large native canvas backing store until Blink/WebKit collects it.
      // The maker opted this canvas in as never read/redrawn again; resizing releases that storage immediately.
      // texImage2D already copied its pixels: neither the GPU texture nor its version changes.
      im.width = im.height = 1;
    }
  };
  const objs = [];
  for (const r of [].concat(roots)) collect(r, objs);
  for (const root of objs) root.traverse?.(obj => {
    for (const m of [].concat(obj.material || [])) {
      if (!m) continue;
      for (const k in m) { const v = m[k]; if (v && v.isTexture) visit(v); }
      if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) visit(u.value);
    }
  });
  return { textures: n, MB: Math.round(MB(bytes)) };
}

// ---------------------------------------------------------------- geometry
// The city's static meshes (merged decoration chunks, the ground, buildings, the backdrop skyline) keep a copy of every
// vertex in JS memory after the GPU has its own: ~580 MB on the phone budget, most of the JS heap. On a phone the copy
// is dropped once three.js has uploaded it (BufferAttribute.onUpload), after the bounds are worked out (culling needs
// them). Kept: anything that moves (matrixAutoUpdate), skinned and instanced meshes, the asset cache's models (cars and
// people are cloned from them), and the positions of the chunks knockable props live in (src/knock.js hides a prop by
// writing its vertices; its normals and uvs it keeps a slice of first: keepBatchSlices). A lost WebGL context can't be
// rebuilt from these meshes afterwards: a phone that loses it reloads the page instead (src/main.js).
function dropArray() { this.array = null; }
export function freeStaticGeometry(scene, { keepPosition = new Set(), skip = () => false } = {}) {
  const dynamic = new Set(), cand = new Map();
  scene.traverse(o => {
    if (!o.geometry) return;
    let moving = o.matrixAutoUpdate || o.isSkinnedMesh || o.isInstancedMesh || o.geometry.isInstancedBufferGeometry || !o.isMesh || skip(o);   // (instanced geometry: its instance data changes, and it may be remade - the GPU crowd)
    for (let p = o.parent; p && !moving; p = p.parent) if (p.matrixAutoUpdate && p !== scene && !p.isLOD) moving = true;
    if (moving) dynamic.add(o.geometry);
    else { const l = cand.get(o.geometry); if (l) l.push(o); else cand.set(o.geometry, [o]); }
  });
  let bytes = 0, n = 0;
  for (const [g, users] of cand) {
    if (dynamic.has(g) || g.userData?.gpuOnly || g.morphAttributes && Object.keys(g.morphAttributes).length) continue;   // (gpuOnly: read back on demand, above)
    if (!g.boundingSphere) g.computeBoundingSphere();
    if (!g.boundingBox) g.computeBoundingBox();
    const keepPos = users.some(u => keepPosition.has(u));
    for (const [name, a] of Object.entries(g.attributes)) {
      if ((keepPos && name === 'position') || !a.array || a.isInterleavedBufferAttribute || a.onUploadCallback === dropArray) continue;
      bytes += a.array.byteLength; a.onUpload(dropArray);
    }
    if (g.index?.array && !keepPos && g.index.onUploadCallback !== dropArray) { bytes += g.index.array.byteLength; g.index.onUpload(dropArray); }
    n++;
  }
  return { geometries: n, MB: Math.round(MB(bytes)) };
}

/** Upload every static mesh now (at loading), so freeStaticGeometry's copies go at once instead of chunk by chunk as
 *  you walk (decoration chunks past their LOD distance are never drawn until you're near). One draw of everything,
 *  culling and LODs off, scissored to one pixel, shadows not re-rendered; then all put back. */
export function uploadStatic(renderer, scene, camera, lods = []) {
  const saved = [];
  for (const l of lods) {
    if (!l.isLOD) continue;
    saved.push([l, l.autoUpdate, l.levels.map(v => v.object.visible)]);
    l.autoUpdate = false;
    l.levels.forEach((v, i) => { v.object.visible = i === 0; });
  }
  // (every mesh with a copy still waiting to go: culling off, it and any hidden parent shown, for this one draw)
  const pending = o => o.geometry && Object.values(o.geometry.attributes).some(a => a.array && a.onUploadCallback === dropArray);
  const want = []; scene.traverse(o => { if (pending(o)) want.push(o); });
  const culled = [], hidden = [];
  for (const o of want) if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
  for (const o of want) for (let p = o; p && p !== scene; p = p.parent) if (!p.visible) { hidden.push(p); p.visible = true; }   // (and every hidden parent)
  const sm = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  const sc = renderer.getScissorTest();
  renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
  try { renderer.render(scene, camera); } finally {
    renderer.setScissorTest(sc);
    renderer.shadowMap.autoUpdate = sm;
    for (const o of culled) o.frustumCulled = true;
    for (const o of hidden) o.visible = false;
    for (const [l, au, vis] of saved) { l.autoUpdate = au; l.levels.forEach((v, i) => { v.object.visible = vis[i]; }); }
  }
  return { meshes: culled.length, shown: hidden.length };
}

/** uploadStatic in batches, a pause between them (lite / iPhones, 2026-10-18). One draw of everything at once was the
 *  load's highest memory point in Safari's engine: the page's process grew ~0.5 GB while that one task ran (every
 *  texture's pixels and every buffer on their way to the GPU process at the same time; WebKit lets them go only when
 *  the task ends), and it was where most iPhone tabs died ("Filling the streets with traffic" / "Parking the CityCats").
 *  First the scene without the static meshes (people, vehicles, boats: their programs and textures), then the static
 *  meshes `batch` at a time; each pass is the same scissored one-pixel draw as uploadStatic. -> { meshes, passes } */
export async function uploadStaticChunked(renderer, scene, camera, lods = [], { batch = 80, batchMB = 0, pause = () => new Promise(r => setTimeout(r, 40)), onPass = null } = {}) {
  const pending = o => o.geometry && Object.values(o.geometry.attributes).some(a => a.array && a.onUploadCallback === dropArray);
  const want = []; scene.traverse(o => { if (pending(o)) want.push(o); });
  const draw = shown => {
    const saved = [];
    for (const l of lods) {
      if (!l.isLOD) continue;
      saved.push([l, l.autoUpdate, l.levels.map(v => v.object.visible)]);
      l.autoUpdate = false;
      l.levels.forEach((v, i) => { v.object.visible = i === 0; });
    }
    const off = [], culled = [], hidden = [];
    for (const o of want) if (!shown.has(o) && o.visible) { off.push(o); o.visible = false; }   // (not this pass)
    for (const o of shown) if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
    for (const o of shown) for (let p = o; p && p !== scene; p = p.parent) if (!p.visible) { hidden.push(p); p.visible = true; }
    const sm = renderer.shadowMap.autoUpdate, sc = renderer.getScissorTest();
    renderer.shadowMap.autoUpdate = false;
    renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
    try { renderer.render(scene, camera); } finally {
      renderer.setScissorTest(sc);
      renderer.shadowMap.autoUpdate = sm;
      for (const o of culled) o.frustumCulled = true;
      for (const o of hidden) o.visible = false;
      for (const o of off) o.visible = true;
      for (const [l, au, vis] of saved) { l.autoUpdate = au; l.levels.forEach((v, i) => { v.object.visible = vis[i]; }); }
    }
  };
  let passes = 0;
  draw(new Set()); passes++; onPass?.(passes); await pause();
  // (batchMB: passes cut by the vertex bytes they upload rather than by mesh count)
  const groups = [];
  if (batchMB > 0) {
    const cap = batchMB * 1048576; let cur = [], bytes = 0;
    for (const o of want) {
      const b = Object.values(o.geometry.attributes).reduce((s, a) => s + (a.array ? a.array.byteLength : 0), 0) + (o.geometry.index?.array?.byteLength || 0);
      if (cur.length && bytes + b > cap) { groups.push(cur); cur = []; bytes = 0; }
      cur.push(o); bytes += b;
    }
    if (cur.length) groups.push(cur);
  } else for (let i = 0; i < want.length; i += batch) groups.push(want.slice(i, i + batch));
  for (const g of groups) { draw(new Set(g)); passes++; onPass?.(passes); await pause(); }
  return { meshes: want.length, passes };
}
