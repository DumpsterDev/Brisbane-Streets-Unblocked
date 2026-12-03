// The streamed city (docs/PERF_ROADMAP.md steps 6-7; docs/RESEARCH_OPEN_WORLD_MOBILE.md "World streaming, HLOD and
// memory architecture"). Three layers, all from the offline bake (tools/bake/bake_world.mjs, assets/world/<tier>/):
//   struct  building walls, roofs, crowns, bridges, heritage stone: the skyline, lit windows at night. Resident for the
//           whole visit (big blocks, the game's own materials), loaded before Play.
//   near    everything else (ground, road paint, kerbs, trees, street furniture) in square cells (manifest.cell m):
//           streamed around the camera - predicted ahead by the velocity x lookAhead s, loaded inside loadR, dropped
//           past unloadR after minResident s (hysteresis), a byte budget per device tier, at most maxFetch downloads,
//           one cell decoded and one attached (GPU upload) per frame.
//   hlod    one simplified, vertex-coloured mesh per cell (one BatchedMesh, one draw call): drawn wherever the near cell
//           is not, so the far ring is never empty and a cell's arrival is a swap, not a pop-in.
// Materials and textures are shared between cells: a cell holds references (ResourceRegistry), never disposes them;
// its geometries are its own and are disposed when it goes. Knockable props (src/knock.js) keep a persistent slot mesh
// per primitive (src/stream/knockbind.js): its geometry is swapped in and out, and a knocked prop stays down across
// an unload / reload.
import * as THREE from '../../vendor/three/three.module.js';
import { ResourceScope, abortError } from '../memory/lifetime.js';
import { cellLoader, buildCell, decoderReady } from './cellglb.js';
import { ResourceRegistry, disposeMaterial } from './registry.js';
import { decorLods } from '../kit.js';
import { GpuBatch, stableIndirect } from './gpubatch.js';
import { stubIndex } from './hlod.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';

// Per device tier. loadR / unloadR: metres from the camera (and from the predicted point) to a cell's square.
// Preload distance (research doc): v_max x (T_net + T_decode + T_upload) x S. A car at ~25 m/s (90 km/h, the CBD's
// fastest roads) with ~1.5 s p95 readiness and S = 1.75 is ~66 m of lead beyond what must already be drawn; the
// lookahead (3 s ahead of a 25 m/s car = 75 m) plus loadR - (what you can see in detail) covers it.
export const PROFILES = {
  lite: { loadR: 250, unloadR: 340, budgetMB: 110, maxFetch: 3, lookAhead: 3, minResident: 5, retainMB: 60 },   // (retainMB: below)
  touch: { loadR: 340, unloadR: 440, budgetMB: 190, maxFetch: 4, lookAhead: 3, minResident: 5 },
  desktopLow: { loadR: 300, unloadR: 420, budgetMB: 220, maxFetch: 3, lookAhead: 3, minResident: 5 },
  desktopMedium: { loadR: 440, unloadR: 580, budgetMB: 380, maxFetch: 4, lookAhead: 3, minResident: 5 },
  desktop: { loadR: 700, unloadR: 860, budgetMB: 700, maxFetch: 6, lookAhead: 3, minResident: 5 },
  tiny: { loadR: 60, unloadR: 120, budgetMB: 60, maxFetch: 3, lookAhead: 3, minResident: 2 },   // (?stream=tiny: the far ring from 60 m - for checking how it looks)
  all: { loadR: Infinity, unloadR: Infinity, budgetMB: Infinity, maxFetch: 6, lookAhead: 0, minResident: 0 },
};

const NONE = 0, FETCH = 1, READY = 2, LIVE = 3;
const isShadow = ref => typeof ref === 'string' && ref.startsWith('S:');

// The bake's shadow-only proxies (tools/bake/lib/merge.mjs: S:* primitives, positions only, in 64 m tiles) hang under
// roots that are hidden except while three.js renders the sun's shadow map: renderer.shadowMap.render is wrapped once,
// the first time a scene holding one renders (scene.onBeforeRender hands us the renderer). The main pass never sees them.
const SHADOW_ROOTS = new Set();
const HOOKED = new WeakSet();
function hookShadowPass(renderer) {
  const sm = renderer?.shadowMap;
  if (!sm || HOOKED.has(sm)) return;
  HOOKED.add(sm);
  const render0 = sm.render;
  sm.render = function () {
    for (const g of SHADOW_ROOTS) g.visible = true;
    try { return render0.apply(this, arguments); } finally { for (const g of SHADOW_ROOTS) g.visible = false; }
  };
}
function dropArray() { this.array = null; }                // (src/phonemem.js: the CPU copy goes once the GPU has it)
// ?batchstruct=0: the struct layer as plain meshes per block (as before the draw-call pass), for A/B checks
const BATCH_STRUCT = !(typeof location !== 'undefined' && /[?&]batchstruct=0\b/.test(location.search));
// ?batchcells=0: the near cells as plain meshes (one per material per cell) instead of the GPU batches (src/stream/gpubatch.js)
const BATCH_CELLS = !(typeof location !== 'undefined' && /[?&]batchcells=0\b/.test(location.search));
const KEEPGEO = typeof location !== 'undefined' && /[?&]keepgeo/.test(location.search);   // (?keepgeo: keep them, as src/main.js does)
const freeAfterUpload = g => { if (KEEPGEO) return; for (const a of Object.values(g.attributes)) a.onUpload(dropArray); g.index?.onUpload(dropArray); };

export class CityStreamer {
  /**
   * @param o.manifest  assets/world/<tier>/manifest.json
   * @param o.base      the manifest's folder URL (ends with '/')
   * @param o.scene     THREE.Scene
   * @param o.material  ref ('M:asphalt', 'G:ground_ovA') -> the game's material
   * @param o.profile   PROFILES entry (or overrides)
   */
  constructor({ manifest, base, scene, material, profile = PROFILES.touch, renderer = null }) {
    this.scope = new ResourceScope('city-streamer');
    this.man = manifest; this.base = base; this.scene = scene; this.P = { ...profile };
    this.reg = new ResourceRegistry();
    this.material = ref => this.reg.pin(ref, material(ref));
    this.root = new THREE.Group(); this.root.name = 'stream-cells'; this.root.matrixAutoUpdate = false;
    this.structRoot = new THREE.Group(); this.structRoot.name = 'stream-struct'; this.structRoot.matrixAutoUpdate = false;
    // the shadow proxies (cells' and struct's): drawn in the shadow pass only
    this.shadowRoot = new THREE.Group(); this.shadowRoot.name = 'stream-shadow'; this.shadowRoot.matrixAutoUpdate = false; this.shadowRoot.visible = false;
    scene.add(this.root, this.structRoot, this.shadowRoot);
    SHADOW_ROOTS.add(this.shadowRoot);
    const obr = scene.onBeforeRender;
    const beforeRender = function (renderer) { hookShadowPass(renderer); return obr.apply(this, arguments); };
    scene.onBeforeRender = beforeRender;
    this.scope.defer(() => { if (scene.onBeforeRender === beforeRender) scene.onBeforeRender = obr; });
    this.batches = [];                                          // struct: one BatchedMesh per material (+ fog info)
    // near cells: one GPU-only batch per material (+ render order, attribute set) shared by every resident cell
    // (src/stream/gpubatch.js); the knockable props' primitives, shadow casters and the proxies stay meshes of their own
    const gl = renderer?.getContext?.();
    this.gl = BATCH_CELLS && typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? gl : null;
    this.cellBatches = new Map();
    this.batchRoot = new THREE.Group(); this.batchRoot.name = 'stream-batches'; this.batchRoot.matrixAutoUpdate = false;
    this.root.add(this.batchRoot);
    this.cells = manifest.cells.map((m, i) => ({
      i, m, b: m.b, cx: (m.b[0] + m.b[3]) / 2, cz: (m.b[2] + m.b[5]) / 2, state: NONE, group: null, parsed: null, abort: null,
      lastWant: -1e9, liveAt: 0, bytes: m.gpu, slots: null, cutMeshes: null, fails: 0, want: false, prio: 0,
    }));
    this.decodeQ = []; this.attachQ = []; this.fetching = 0;
    this.pos = { x: 0, z: 0 }; this.vel = { x: 0, z: 0 }; this.pred = { x: 0, z: 0 }; this.lastFocus = null;
    this.resident = 0; this.peak = 0; this.loads = 0; this.unloads = 0; this.lastPlan = -1e9;
    this.cutScale = new CutScale();
    this.scope.defer(() => { const i = decorLods.indexOf(this.cutScale.s); if (i >= 0) decorLods.splice(i, 1); });
    this.hlod = null; this.knockSlots = new Map();            // 'cell:prim' -> persistent THREE.Mesh (src/stream/knockbind.js)
    this.onLive = []; this.onDrop = [];                         // (cell, group) callbacks: knockbind re-applies knocked props
    this.stats = { fetchMs: [], decodeMs: [], attachMs: [], attachFrames: 0, budgetDrops: 0, errors: 0 };
    // fetch + decode off the main thread (src/stream/cellworker.js); knockReq (src/stream/knockbind.js): the knockable
    // props' slices the worker takes from the cell too
    this.loader = this.scope.own(cellLoader({ limitBytes: (this.P.maxFetch >= 6 ? 128 : 48) * 1048576 }));
    // (bytes: the manifest's size for the file - src/stream/cellglb.js refuses a cell of another release; that release
    //  change is said once, with Reload: index.html's boot supervisor)
    this.load = (url, signal, c = null, bytes = c?.m?.bytes || 0) => this.loader.load(this.base + url, signal, c && this.knockReq ? this.knockReq(c.i) : null, bytes, this.man.digests?.[url] || '', Math.ceil(bytes + 2 * (c?.m?.gpu || this.man.struct?.find(s => s.url === url)?.gpu || (this.man.hlod?.url === url ? this.man.hlod.gpu : bytes * 4)))).catch(err => {
      if (err?.name === 'ReleaseMismatch') { this.stats.mismatch = (this.stats.mismatch || 0) + 1; globalThis.__boot?.releaseChanged?.(err.message); }
      throw err;
    });
  }

  // ------------------------------------------------------------------ the persistent layers
  /** struct blocks + the HLOD: everything that stays for the whole visit (before Play) */
  async loadPersistent(hlodMaterial = null) {
    await decoderReady();
    const loose = [];                                           // struct primitives for the batches
    const buildStruct = async s => {
      const raw = await this.load(s.url, this.scope.signal, null, s.bytes);
      if (this.scope.closed) throw abortError();
      const cell = buildCell(raw);
      const g = new THREE.Group(); g.name = 'struct_' + s.url.replace(/\W+/g, '_'); g.matrixAutoUpdate = false;
      for (const p of cell.prims) {
        if (isShadow(p.ref)) this._shadowMesh(p, this.shadowRoot);
        else if (BATCH_STRUCT && !(p.cut > 0)) loose.push(p);
        else g.add(this._mesh(p));
      }
      if (g.children.length) this.structRoot.add(g);
      this.structBytes = (this.structBytes || 0) + cell.prims.reduce((a, p) => a + p.bytes, 0);
    };
    const structs = this.man.struct || [];
    for (let i = 0; i < structs.length; i += 2) await Promise.all(structs.slice(i, i + 2).map(buildStruct));
    if (loose.length) this._batchStruct(loose);
    if (this.man.hlod) {
      const { buildHlod } = await import('./hlod.js');
      const raw = await this.load(this.man.hlod.url, this.scope.signal, null, this.man.hlod.bytes);
      if (this.scope.closed) throw abortError();
      this.hlod = buildHlod(buildCell(raw), this.cells.length, hlodMaterial);
      this.hlod.mesh.name = 'stream-hlod';
      this.scene.add(this.hlod.mesh);
    }
  }

  /** The struct layer as ONE BatchedMesh per material (and render order / shadow casting / attribute set): every
   *  block's tiles of that material in it, culled tile by tile, drawn with one multi-draw (tools/perf/results/
   *  phone-drawcalls-2026-10-08.md: ~8 blocks x ~13 materials were ~100 draws from King George Square). Static: the
   *  vertex copies go once uploaded (the index stays: the BatchedMesh reads its type every frame). */
  _batchStruct(prims) {
    const groups = new Map();
    for (const p of prims) {
      const sig = Object.entries(p.geometry.attributes).map(([n, a]) => `${n}${a.itemSize}${a.array.constructor.name}${a.normalized ? 'n' : ''}`).sort().join(',') + (p.geometry.index ? '|i' : '');
      const key = `${p.ref}|${p.ro}|${p.cs ? 1 : 0}|${sig}`;
      let l = groups.get(key); if (!l) groups.set(key, l = []);
      l.push(p);
    }
    for (const list of groups.values()) {
      const p0 = list[0];
      let nv = 0, ni = 0;
      for (const p of list) { nv += p.geometry.attributes.position.count; ni += p.geometry.index ? p.geometry.index.count : 0; }
      const B = stableIndirect(new THREE.BatchedMesh(list.length, nv, Math.max(ni, 3), this.material(p0.ref)));   // (its draw list re-uploaded only when it changes)
      B.name = 'struct:' + p0.ref;
      B.castShadow = p0.cs; B.receiveShadow = true; B.renderOrder = p0.ro;
      const inst = [];
      for (const p of list) {
        const gid = B.addGeometry(p.geometry), id = B.addInstance(gid);
        const s = p.geometry.boundingSphere;
        inst.push({ id, x: s.center.x, z: s.center.z, r: s.radius, out: false });
        p.geometry.dispose();                                  // (copied into the batch)
      }
      B.computeBoundingBox(); B.computeBoundingSphere();
      if (!KEEPGEO) { for (const a of Object.values(B.geometry.attributes)) a.onUpload(dropArray); B.geometry.index?.onUpload(stubIndex); }   // (the index too, as a stub with its element size: ~5 MB, 2026-10-19)
      this.structRoot.add(B);
      this.batches.push({ mesh: B, inst, ref: p0.ref, n: list.length });
    }
  }
  /** A static model's still meshes merged by material (City Hall: its body, portico, dome and tower are separate
   *  meshes sharing ~10 materials - 17 draws, ~10 after). In the model's own frame; `keep(o)`: meshes left alone (the
   *  clock hands turn). Materials are shared, not copied: the night floodlighting still finds them. -> meshes saved */
  mergeStaticByMaterial(root, keep = () => false) {
    if (!root) return 0;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), groups = new Map();
    root.traverse(o => {
      if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh || keep(o) || Array.isArray(o.material) || o.morphTargetInfluences) return;
      for (let p = o; p && p !== root.parent; p = p.parent) if (!p.visible) return;
      const g = o.geometry; if (!g.attributes.position?.array) return;
      const sig = Object.entries(g.attributes).map(([n, a]) => `${n}${a.itemSize}${a.array.constructor.name}${a.normalized}`).sort().join(',') + (g.index ? '|i' : '') + Object.keys(g.morphAttributes || {}).join(',');
      const k = o.material.uuid + '|' + o.castShadow + '|' + o.receiveShadow + '|' + o.renderOrder + '|' + sig;
      let l = groups.get(k); if (!l) groups.set(k, l = []);
      l.push(o);
    });
    let saved = 0;
    const m4 = new THREE.Matrix4();
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const geos = list.map(o => o.geometry.clone().applyMatrix4(m4.multiplyMatrices(inv, o.matrixWorld)));
      const g = mergeGeometries(geos, false);
      for (const x of geos) x.dispose();
      if (!g) continue;
      const o0 = list[0], m = new THREE.Mesh(g, o0.material);
      m.name = o0.name + '+' + (list.length - 1); m.castShadow = o0.castShadow; m.receiveShadow = o0.receiveShadow; m.renderOrder = o0.renderOrder;
      m.matrixAutoUpdate = false;
      root.add(m); m.updateMatrixWorld(true);
      for (const o of list) { o.parent.remove(o); o.geometry.dispose(); }
      saved += list.length - 1;
    }
    return saved;
  }
  /** A static model's shadow casters (City Hall: 13 shadow draws) as one shadow-only proxy in the shadow root: the
   *  opaque, still meshes' positions merged in world space; they stop casting themselves. `keep(o)`: meshes left as
   *  they are (moving parts: the clock hands). -> how many meshes it stands for. */
  proxyShadowsOf(root, keep = () => false) {
    if (!root) return 0;
    root.updateMatrixWorld(true);
    const parts = [];
    root.traverse(o => {
      if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh || !o.castShadow || keep(o)) return;
      const m = o.material;
      if (!m || Array.isArray(m) || m.transparent || m.alphaTest > 0 || m.alphaMap || m.shadowSide != null || o.customDepthMaterial) return;
      for (let p = o; p && p !== root.parent; p = p.parent) if (!p.visible) return;
      const P = o.geometry.attributes.position;
      if (!P?.array) return;
      parts.push(o);
    });
    if (parts.length < 2) return 0;
    const bySide = new Map();                                   // (one proxy per side: the depth pass culls by it)
    for (const o of parts) { const sd = o.material.side; let l = bySide.get(sd); if (!l) bySide.set(sd, l = []); l.push(o); }
    for (const [sd, list] of bySide) this._proxyOf(list, sd === THREE.DoubleSide ? 'S:d' : sd === THREE.BackSide ? 'S:b' : 'S:f', root.name);
    return parts.length;
  }
  _proxyOf(parts, ref, name) {
    let nv = 0, ni = 0;
    for (const o of parts) { nv += o.geometry.attributes.position.count; ni += o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count; }
    const pos = new Float32Array(nv * 3), idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni), v = new THREE.Vector3();
    let v0 = 0, i0 = 0;
    for (const o of parts) {
      const P = o.geometry.attributes.position, I = o.geometry.index;
      for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); pos[(v0 + i) * 3] = v.x; pos[(v0 + i) * 3 + 1] = v.y; pos[(v0 + i) * 3 + 2] = v.z; }
      if (I) for (let i = 0; i < I.count; i++) idx[i0 + i] = v0 + I.getX(i); else for (let i = 0; i < P.count; i++) idx[i0 + i] = v0 + i;
      v0 += P.count; i0 += I ? I.count : P.count;
      o.castShadow = false;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const m = this._shadowMesh({ geometry: g, ref }, this.shadowRoot);
    m.name = 'shadow:' + (name || 'model');
  }
  /** the near cells' batch for primitive p (made on first use) */
  _cellBatch(p) {
    const g = p.geometry, sig = Object.entries(g.attributes).map(([n, a]) => `${n}${a.itemSize}${a.array.constructor.name}${a.normalized ? 'n' : ''}`).sort().join(',');
    const key = `${p.ref}|${p.ro}|${sig}`;
    let b = this.cellBatches.get(key);
    if (!b) {
      const nv = g.attributes.position.count, ni = g.index.count;
      b = new GpuBatch(this.gl, this.material(p.ref), { verts: Math.max(16384, nv * 6), indices: Math.max(32768, ni * 6), instances: 32 });
      b.name = 'cells:' + p.ref; b.renderOrder = p.ro; b.castShadow = false; b.receiveShadow = true;
      this.cellBatches.set(key, b);
      this.batchRoot.add(b);
    }
    return b;
  }
  _shadowMesh(p, parent) {
    const m = new THREE.Mesh(p.geometry, this.material(p.ref));
    m.castShadow = true; m.receiveShadow = false; m.matrixAutoUpdate = false;
    freeAfterUpload(p.geometry);
    parent.add(m);
    return m;
  }

  /** load the spawn ring in bounded batches, releasing decoded results before fetching the next batch */
  async prime(x, z) {
    this.pos.x = this.pred.x = x; this.pos.z = this.pred.z = z;
    this._plan(performance.now(), true, false);
    const want = this.cells.filter(c => c.want);
    for (let i = 0; i < want.length; i += this.P.maxFetch) {
      if (this.scope.closed) throw abortError();
      await Promise.all(want.slice(i, i + this.P.maxFetch).map(c => this._fetch(c)));
      while (this.decodeQ.length) this._decodeOne();
      while (this.attachQ.length) this._attachOne(performance.now());
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  /** a speck of every material (with and without shadows) any cell draws with, at (x, z), for the loading screen's
   *  shader warm-up (src/main.js warmShaders): a cell arriving later draws with programs already built, no hitch.
   *  Gone after the first frames of play. */
  warm(x, z, y = 1) {
    if (this.scope.closed) return 0;
    this._clearWarm();
    const g = new THREE.Group(); g.name = 'stream-warm';
    const geo = new THREE.BoxGeometry(0.001, 0.001, 0.001), seen = new Set();
    for (const c of this.man.cells) for (const [ref, cs] of c.prims) {
      if (isShadow(ref)) continue;                             // (drawn with three.js's depth material, built anyway)
      const k = ref + '|' + cs; if (seen.has(k)) continue; seen.add(k);
      const m = new THREE.Mesh(geo, this.material(ref)); m.castShadow = !!cs; m.receiveShadow = true; m.frustumCulled = false;
      g.add(m);
    }
    // (and each material's batched variant: the near cells draw through GPU batches - another program per material)
    if (this.gl) for (const ref of new Set(this.man.cells.flatMap(c => c.prims.filter(p => !p[1] && !isShadow(p[0])).map(p => p[0])))) {
      const b = new THREE.BatchedMesh(1, 24, 36, this.material(ref)); b.addInstance(b.addGeometry(geo)); b.frustumCulled = false; b.perObjectFrustumCulled = false;
      g.add(b);
    }
    g.position.set(x, y, z);
    this.scene.add(g);
    this._warm = { g, geo, n: 0 };
    return seen.size;
  }
  _clearWarm() { const w = this._warm; if (!w) return; this.scene.remove(w.g); for (const o of w.g.children) if (o.isBatchedMesh) o.dispose(); w.geo.dispose(); this._warm = null; }
  _unwarm() { if (this._warm && ++this._warm.n >= 90) this._clearWarm(); }

  // ------------------------------------------------------------------ per frame
  /** every frame with the camera's x, z (src/osm/index.js world.focus); force: a teleport (no velocity, plan now) */
  focus(x, z, force = false) {
    if (this.scope.closed) return;
    const now = performance.now();
    const L = this.lastFocus;
    if (force || !L) { this.vel.x = this.vel.z = 0; }
    else {
      const dt = (now - L.t) / 1000;
      if (dt > 0.001 && dt < 0.5) {
        const k = Math.min(1, dt * 4);                        // (smoothed over ~0.25 s)
        this.vel.x += ((x - L.x) / dt - this.vel.x) * k; this.vel.z += ((z - L.z) / dt - this.vel.z) * k;
        const sp = Math.hypot(this.vel.x, this.vel.z);
        if (sp > 60) { this.vel.x *= 60 / sp; this.vel.z *= 60 / sp; }   // (a camera cut, not a car)
      }
    }
    this.lastFocus = { x, z, t: now };
    this.pos.x = x; this.pos.z = z;
    // (faster than ~90 km/h the prediction reaches further - up to twice as far - so a boosted car at 250 km/h still
    //  finds its cells loaded: at 70 m/s with 3 s the nearest missing cell came within ~105 m on the iPhone tier)
    const sp = Math.hypot(this.vel.x, this.vel.z), la = this.P.lookAhead * Math.min(2, 1 + Math.max(0, sp - 25) / 45);
    this.pred.x = x + this.vel.x * la; this.pred.z = z + this.vel.z * la;
    if (force || now - this.lastPlan > 120) this._plan(now, force);
    this._pump(now, force);
    this.cutScale.apply(this, x, z);
    this.fogCull(now, x, z);
    this.onTick?.();
    if (this._warm) this._unwarm();
  }

  /** The static city wholly inside the fog is not drawn (src/main.js farCull does the same for the live city's
   *  meshes, on phones: fog 800 m): struct meshes by their bounding sphere, far-ring cells by their square. Four times a
   *  second, 10 m of hysteresis. */
  fogCull(now, x, z) {
    if (now - (this._fogT || 0) < 250) return;
    this._fogT = now;
    const fog = this.scene.fog, lim = fog && fog.isFog ? fog.far : Infinity;
    if (!(lim < 1e6)) return;
    let hidden = 0;
    for (const b of this.batches) for (const e of b.inst) {
      const near = Math.hypot(e.x - x, e.z - z) - e.r;
      const out = e.out ? near > lim : near > lim + 10;
      if (out !== e.out) { e.out = out; b.mesh.setVisibleAt(e.id, !out); }
      if (out) hidden++;
    }
    this.structRoot.traverse(o => {
      if (!o.isMesh || o.isBatchedMesh) return;
      const b = o.geometry.boundingSphere; if (!b) return;
      const near = Math.hypot(b.center.x - x, b.center.z - z) - b.radius;
      const out = o.userData.fogOut ? near > lim : near > lim + 10;
      if (out !== !!o.userData.fogOut) { o.userData.fogOut = out; o.visible = !out; }
      if (out) hidden++;
    });
    if (this.hlod) for (const c of this.cells) { const d = this._d(c, x, z); this.hlod.fog(c.i, this.hlod.fogged(c.i) ? d > lim : d > lim + 10); if (this.hlod.fogged(c.i)) hidden++; }
    this.fogHidden = hidden;
  }

  /** squared distance from (x, z) to cell c's square */
  _d(c, x, z) {
    const dx = Math.max(c.b[0] - x, 0, x - c.b[3]), dz = Math.max(c.b[2] - z, 0, z - c.b[5]);
    return Math.hypot(dx, dz);
  }
  _plan(now, force, startFetches = true) {
    this.lastPlan = now;
    const { loadR, unloadR, minResident } = this.P;
    const p = this.pos, f = this.pred, sp = Math.hypot(this.vel.x, this.vel.z);
    const fx = sp > 1 ? this.vel.x / sp : 0, fz = sp > 1 ? this.vel.z / sp : 0;
    for (const c of this.cells) {
      const d = Math.min(this._d(c, p.x, p.z), this._d(c, f.x, f.z));
      c.dist = d;
      c.want = d <= loadR;
      if (c.want || (c.state === LIVE && d <= unloadR)) c.lastWant = now;
      // priority: nearer first; ahead of a moving camera before behind it (research doc: distance + forward)
      const ahead = (c.cx - p.x) * fx + (c.cz - p.z) * fz;
      c.prio = d - (ahead > 0 ? Math.min(ahead, 120) * 0.35 : 0);
    }
    // unload: past unloadR and not wanted for minResident s (hysteresis: no load / unload / load at a boundary)
    for (const c of this.cells) {
      if (c.state === NONE || c.want) continue;
      if (c.state === FETCH || c.state === READY) { if (c.dist > unloadR) this._cancel(c); continue; }
      if (c.dist > unloadR && now - c.lastWant > minResident * 1000) { if (this.P.retainMB > 0) { if (!c.dormant) this._hide(c); } else this._drop(c); }
    }
    // retained cells (P.retainMB, 2026-10-18): a cell left behind is hidden - the far ring drawn in its place - but its
    // data stays on the GPU up to retainMB, the farthest let go first. Coming back costs no fetch, decode or upload: on a
    // phone every re-decoded and re-uploaded cell also grew Safari's page memory, which it didn't give back.
    if (this.P.retainMB > 0) {
      let held = 0; const dorm = [];
      for (const c of this.cells) if (c.state === LIVE && c.dormant) { held += c.bytes; dorm.push(c); }
      if (held > this.P.retainMB * 1048576) { dorm.sort((a, b) => b.dist - a.dist); for (const c of dorm) { if (held <= this.P.retainMB * 1048576) break; held -= c.bytes; this._drop(c); this.stats.retainDrops = (this.stats.retainDrops || 0) + 1; } }
      for (const c of this.cells) if (c.dormant && c.state === LIVE && c.want) this._wake(c);
    }
    // byte budget: over it, the farthest unwanted resident cells go first, then the farthest wanted beyond loadR / 2
    if (this.resident > this.P.budgetMB * 1048576) {
      const live = this.cells.filter(c => c.state === LIVE && !c.want).sort((a, b) => b.dist - a.dist);
      for (const c of live) { if (this.resident <= this.P.budgetMB * 1048576) break; this._drop(c); this.stats.budgetDrops++; }
      if (this.resident > this.P.budgetMB * 1048576) {
        const far = this.cells.filter(c => c.state === LIVE && c.dist > this.P.loadR / 2).sort((a, b) => b.dist - a.dist);
        for (const c of far) { if (this.resident <= this.P.budgetMB * 1048576) break; this._drop(c); c.lastWant = now; this.stats.budgetDrops++; }
      }
    }
    if (!startFetches) return; // prime owns batch admission; planning must not start an extra set of downloads
    // fetch the wanted cells, best first, while the budget allows
    const todo = this.cells.filter(c => c.want && c.state === NONE && !(c.fails > 2 && now - c.failAt < 30000)).sort((a, b) => a.prio - b.prio);
    const cap = force ? this.P.maxFetch + 2 : this.P.maxFetch;
    for (const c of todo) {
      if (this.fetching + this.decodeQ.length + this.attachQ.length >= cap) break;
      if (this.resident + c.bytes > this.P.budgetMB * 1048576 && c.dist > this.P.loadR / 2) break;
      this._fetch(c);
    }
  }
  _fetch(c) {
    if (c.state !== NONE) return c.pending;
    c.state = FETCH; this.fetching++;
    // each request has its own token: a cancelled request that settles later (its abort rejection, or bytes that were
    // already on the way) finds a newer token and leaves the cell alone - it must not reset or fail a newer fetch
    const tok = c.tok = (c.tok || 0) + 1;
    const ac = c.abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t0 = performance.now();
    return (c.pending = this.load(c.m.url, ac?.signal, c).then(data => {
      this.fetching--;
      if (c.tok !== tok || c.state !== FETCH) return;           // (cancelled, or superseded by a newer request)
      c.abort = null; c.pending = null;
      this.stats.fetchMs.push(performance.now() - t0); if (this.stats.fetchMs.length > 200) this.stats.fetchMs.shift();
      c.buf = data; this.decodeQ.push(c);
    }, err => {
      this.fetching--;
      if (c.tok !== tok || c.state !== FETCH) return;           // (an abort we asked for, or a superseded request)
      c.abort = null; c.pending = null; c.state = NONE; c.fails++; c.failAt = performance.now(); this.stats.errors++;
      console.warn('[stream] cell', c.m.url, err?.message || err);
    }));
  }
  _cancel(c) {
    if (c.state === FETCH) { c.tok = (c.tok || 0) + 1; c.state = NONE; c.abort?.abort(); c.abort = null; c.pending = null; }
    else if (c.state === READY) { this._disposeParsed(c); c.state = NONE; }
    const i = this.decodeQ.indexOf(c); if (i >= 0) this.decodeQ.splice(i, 1);
    const j = this.attachQ.indexOf(c); if (j >= 0) this.attachQ.splice(j, 1);
    c.buf = null;
  }
  _pump(now, force) {
    // one decode and one attach per frame (two of each right after a teleport, when the screen is already a cut)
    const n = force ? 2 : 1;
    for (let k = 0; k < n && this.decodeQ.length; k++) this._decodeOne();
    for (let k = 0; k < n && this.attachQ.length; k++) this._attachOne(now);
  }
  _decodeOne() {
    this.decodeQ.sort((a, b) => a.prio - b.prio);
    const c = this.decodeQ.shift();
    if (c.state !== FETCH || !c.buf) return;
    const t0 = performance.now();
    try { c.parsed = buildCell(c.buf); } catch (e) { console.warn('[stream] decode', c.m.url, e); c.state = NONE; c.fails++; c.failAt = performance.now(); c.buf = null; this.stats.errors++; return; }
    c.buf = null;
    this.stats.decodeMs.push(performance.now() - t0); if (this.stats.decodeMs.length > 200) this.stats.decodeMs.shift();
    c.state = READY;
    this.resident += c.bytes;
    this.attachQ.push(c);
  }
  _mesh(p) {
    const mat = this.material(p.ref);
    const m = new THREE.Mesh(p.geometry, mat);
    m.castShadow = p.cs; m.receiveShadow = true; m.renderOrder = p.ro;
    m.matrixAutoUpdate = false;
    freeAfterUpload(p.geometry);
    return m;
  }
  _attachOne(now) {
    this.attachQ.sort((a, b) => a.prio - b.prio);
    const c = this.attachQ.shift();
    if (c.state !== READY) return;
    const tA = performance.now();
    const g = new THREE.Group(); g.name = `cell_${c.m.i}_${c.m.j}`; g.matrixAutoUpdate = false;
    const cut = [];
    let sg = null;
    c.parsed.prims.forEach((p, k) => {
      if (isShadow(p.ref)) {
        if (!sg) { sg = new THREE.Group(); sg.name = `shadow_${c.m.i}_${c.m.j}`; sg.matrixAutoUpdate = false; }
        this._shadowMesh(p, sg);
        this.reg.acquire(p.ref, () => this.material(p.ref));
        return;
      }
      let m;
      const slot = this.knockSlots.get(c.i + ':' + k);
      if (!slot && this.gl && !p.cs && p.geometry.index) {
        const b = this._cellBatch(p), { gid, iid } = b.addPiece(p.geometry);
        p.geometry.dispose();                                  // (it is on the GPU, in the batch: nothing kept here)
        (c.batched ||= []).push({ b, gid, iid });
        this.reg.acquire(p.ref, () => b.material);
        if (p.cut > 0) cut.push({ userData: { cut: p.cut }, _v: true, get visible() { return this._v; }, set visible(v) { if (v !== this._v) { this._v = v; b.setVisibleAt(iid, v); } } });
        return;
      }
      if (slot) { slot.geometry = p.geometry; slot.castShadow = p.cs; slot.renderOrder = p.ro; freeAfterUpload(p.geometry); m = slot; }
      else m = this._mesh(p);
      this.reg.acquire(p.ref, () => m.material);
      if (p.cut > 0) { m.userData.cut = p.cut; cut.push(m); }
      g.add(m);
    });
    c.refs = c.parsed.prims.map(p => p.ref);
    const slices = c.parsed.slices;
    c.parsed = null;
    c.group = g; c.sgroup = sg; c.cutMeshes = cut; c.state = LIVE; c.liveAt = now; this.loads++;
    this.root.add(g);
    if (sg) this.shadowRoot.add(sg);
    this.cutScale.cell(c, this.pos.x, this.pos.z);
    c.slices = slices;
    for (const f of this.onLive) f(c, g);
    c.slices = null;
    this.hlod?.show(c.i, false);                               // (the same frame: a swap, never a gap)
    if (this.resident > this.peak) this.peak = this.resident;
    this.stats.attachFrames++;
    this.stats.attachMs.push(performance.now() - tA); if (this.stats.attachMs.length > 200) this.stats.attachMs.shift();
  }
  _disposeParsed(c) {
    if (c.parsed) for (const p of c.parsed.prims) p.geometry.dispose();
    if (c.state === READY) this.resident -= c.bytes;
    c.parsed = null;
  }
  /** a retained cell out of sight (P.retainMB): hidden, its far-ring piece shown; nothing freed (_wake undoes it) */
  _hide(c) {
    if (c.state !== LIVE || c.dormant) return;
    c.dormant = true; c.group.visible = false; if (c.sgroup) c.sgroup.visible = false;
    if (c.batched) for (const e of c.batched) e.b.setVisibleAt(e.iid, false);
    this.hlod?.show(c.i, true);
    this.stats.hides = (this.stats.hides || 0) + 1;
  }
  /** Give back cells kept hidden behind the camera (P.retainMB), the farthest first, until about needMB of them are gone
   *  (src/budget.js onPressure, wired in src/stream/hook.js): they are kept only to save a download and an upload if you
   *  turn back, and nobody is looking at them - a station or a block coming into range needs the room more. Their space
   *  in the GPU batches is free for the next cells. -> MB let go (the cells' own byte counts) */
  shed(needMB = Infinity) {
    if (!(needMB > 0)) return 0;
    const dorm = this.cells.filter(c => c.state === LIVE && c.dormant && !c.want).sort((a, b) => b.dist - a.dist);
    let freed = 0;
    for (const c of dorm) {
      if (freed >= needMB * 1048576) break;
      freed += c.bytes; this._drop(c);
      this.stats.shedDrops = (this.stats.shedDrops || 0) + 1;
    }
    return freed / 1048576;
  }
  _wake(c) {
    if (c.state !== LIVE || !c.dormant) return;
    c.dormant = false; c.group.visible = true; if (c.sgroup) c.sgroup.visible = true;
    if (c.batched) for (const e of c.batched) e.b.setVisibleAt(e.iid, true);
    for (const m of c.cutMeshes || []) if (m._v !== undefined) { const v = m._v; m._v = !v; m.visible = v; }   // (a batched cut piece: its own visibility again)
    this.cutScale.cell(c, this.pos.x, this.pos.z);
    this.hlod?.show(c.i, false);                               // (the same frame: a swap, never a gap)
    this.stats.wakes = (this.stats.wakes || 0) + 1;
  }
  _drop(c) {
    if (c.state !== LIVE) { this._cancel(c); return; }
    c.dormant = false;
    this.hlod?.show(c.i, true);
    for (const f of this.onDrop) f(c, c.group);
    this.root.remove(c.group);
    for (const m of [...c.group.children]) {
      m.geometry.dispose();
      if (m.userData.knockSlot) { m.geometry = m.userData.dormant(); c.group.remove(m); }   // (knockbind: no data, same vertex count)
    }
    if (c.sgroup) { this.shadowRoot.remove(c.sgroup); for (const m of c.sgroup.children) m.geometry.dispose(); }
    if (c.batched) { for (const e of c.batched) e.b.deleteGeometry(e.gid); c.batched = null; }
    for (const r of c.refs || []) this.reg.release(r);
    c.group = null; c.sgroup = null; c.cutMeshes = null; c.refs = null; c.state = NONE;
    this.resident -= c.bytes; this.unloads++;
  }

  // ------------------------------------------------------------------ queries
  /** resolves once nothing the camera wants is missing (screenshots, tests) */
  async settle(timeoutMs = 20000) {
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      if (this.cells.every(c => !c.want || c.state === LIVE) && !this.decodeQ.length && !this.attachQ.length) return true;
      await new Promise(r => setTimeout(r, 50));
      if (typeof document !== 'undefined' && document.hidden) this.focus(this.pos.x, this.pos.z);
    }
    return false;
  }
  info() {
    const q = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]); };
    const live = this.cells.filter(c => c.state === LIVE).length;
    return {
      cells: this.cells.length, live, fetching: this.fetching, decodeQ: this.decodeQ.length, attachQ: this.attachQ.length,
      residentMB: +(this.resident / 1048576).toFixed(1), peakMB: +(this.peak / 1048576).toFixed(1), structMB: +((this.structBytes || 0) / 1048576).toFixed(1),
      hlodMB: this.hlod ? +(this.hlod.bytes / 1048576).toFixed(1) : 0, budgetMB: this.P.budgetMB, loadR: this.P.loadR, unloadR: this.P.unloadR,
      loads: this.loads, unloads: this.unloads, fetchP95: q(this.stats.fetchMs), decodeP95: q(this.stats.decodeMs), attachP95: q(this.stats.attachMs), errors: this.stats.errors, mismatch: this.stats.mismatch || 0,
      fogHidden: this.fogHidden || 0, workers: this.loader.workers, workerDecodeP95: q(this.loader.stats.workerMs), mainDecodes: this.loader.stats.main,
      loadingMemory: this.loader.memory, budgetDrops: this.stats.budgetDrops, registry: this.reg.stats(), structBatches: this.batches.length,
      cellBatches: this.cellBatches.size, cellBatchMB: +[...this.cellBatches.values()].reduce((a, b) => a + b.gpuBytes / 1048576, 0).toFixed(1), stale: !!this.stale, knock: this.knockStats || null, speed: +Math.hypot(this.vel.x, this.vel.z).toFixed(1),
    };
  }
  dispose() {
    if (this.scope.closed) return;
    this.scope.close();
    this._clearWarm();
    for (const c of this.cells) { if (c.state === LIVE) this._drop(c); else this._cancel(c); }
    this.scene.remove(this.root, this.structRoot, this.shadowRoot);
    SHADOW_ROOTS.delete(this.shadowRoot);
    this.structRoot.traverse(o => { if (o.isBatchedMesh) o.dispose(); else o.geometry?.dispose(); });
    this.shadowRoot.traverse(o => o.geometry?.dispose());
    if (this.hlod) { this.scene.remove(this.hlod.mesh); this.hlod.dispose(); }
    for (const b of this.cellBatches.values()) b.dispose();
    this.cellBatches.clear();
  }
}

// The batched decoration's draw distances (src/kit.js FAR_CULL: shrubs 400 m, leaves and the atlas 1000 m from the
// chunk centre) scale with the graphics preset (kit.js setDecorDetail -> decorLods). A sentinel in decorLods reads that
// scale; each streamed primitive with a cut is shown / hidden from its cell's centre, with the same 6% hysteresis.
class CutScale {
  constructor() {
    this.s = { levels: [{ object: null, distance: 0 }, { object: null, distance: 1000 }], userData: { cut: 1000 } };
    decorLods.push(this.s);
    this.t = 0;
  }
  get f() { return this.s.levels[1].distance / 1000; }
  cell(c, x, z) {
    if (!c.cutMeshes?.length) return;
    const d = Math.hypot(c.cx - x, c.cz - z), f = this.f;
    for (const m of c.cutMeshes) {
      const lim = m.userData.cut * f;
      m.visible = m.visible ? d <= lim : d < lim * 0.94;
    }
  }
  apply(S, x, z) {
    if (++this.t % 8) return;                                   // (every 8th frame: they move by metres, not per frame)
    for (const c of S.cells) if (c.state === LIVE && !c.dormant) this.cell(c, x, z);   // (a retained, hidden cell: when it wakes)
    S.hlod?.cuts(S.cells, x, z, this.f);
  }
}

export { disposeMaterial };
