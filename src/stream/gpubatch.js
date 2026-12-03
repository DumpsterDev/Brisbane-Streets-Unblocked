// A THREE.BatchedMesh whose vertex and index data live ONLY on the GPU (tools/perf/results/phone-drawcalls-2026-10-08.md).
// The streamed city's near cells come and go; drawn as one mesh per material per cell they were ~16 draws a cell.
// One batch per material instead draws every resident cell's piece of that material in ONE multi-draw (each piece
// still frustum-culled on its own). Stock BatchedMesh keeps a CPU copy of everything it holds (it writes new pieces
// into big typed arrays and uploads ranges of them): on an iPhone that is the resident city twice. This one writes a
// piece straight into its WebGL buffers (bufferSubData through the COPY_WRITE_BUFFER binding point: no vertex array
// object or element binding three.js tracks is touched) and keeps nothing but where each piece is:
//   - the attributes are THREE.GLBufferAttributes over buffers made here (three.js binds them, never uploads them)
//   - space is handed out first-fit from a free list (a cell leaving frees its ranges for the next to arrive)
//   - out of space, the buffers grow (x2) on the GPU (copyBufferSubData), never through the CPU
// Everything else (per-piece culling, the indirect / matrix textures, the multi-draw, the batching shaders) is three.js's
// own BatchedMesh. WebGL2 only (the game is WebGL2-only).
import * as THREE from '../../vendor/three/three.module.js';

const GLTYPE = new Map([[Float32Array, 0x1406], [Int16Array, 0x1402], [Uint16Array, 0x1403], [Int8Array, 0x1400], [Uint8Array, 0x1401], [Uint32Array, 0x1405], [Int32Array, 0x1404]]);
const COPY_READ = 0x8f36, COPY_WRITE = 0x8f37, DYNAMIC_DRAW = 0x88e8;

/** first fit in a free list of [start, count] (sorted by start) -> start, or -1 */
function take(free, n) {
  for (let i = 0; i < free.length; i++) {
    const f = free[i];
    if (f[1] >= n) { const s = f[0]; f[0] += n; f[1] -= n; if (!f[1]) free.splice(i, 1); return s; }
  }
  return -1;
}
/** give [s, s + n) back to the free list, merged with its neighbours */
function give(free, s, n) {
  if (!(n > 0)) return;
  let i = 0; while (i < free.length && free[i][0] < s) i++;
  free.splice(i, 0, [s, n]);
  if (i + 1 < free.length && free[i][0] + free[i][1] === free[i + 1][0]) { free[i][1] += free[i + 1][1]; free.splice(i + 1, 1); }
  if (i > 0 && free[i - 1][0] + free[i - 1][1] === free[i][0]) { free[i - 1][1] += free[i][1]; free.splice(i, 1); }
}

/** three.js's BatchedMesh re-uploads its draw list (the indirect texture) on every draw, even when the same pieces are
 *  drawn as last time: ~20 batches x every frame on a phone (2026-10-18: ~15 MB/min of GPU uploads standing still, and
 *  Safari's page process grows with what it uploads). Wrapped here: when the list it just built is the one already on
 *  the GPU, the texture's version is put back and nothing goes up. The draw is exactly the same. -> mesh */
export function stableIndirect(mesh) {
  if (typeof location !== 'undefined' && /[?&]stableind=0/.test(location.search)) return mesh;   // (?stableind=0: three's own, to compare)
  const draw = mesh.onBeforeRender;
  let tex = null, prev = null, prevN = -1;
  mesh.onBeforeRender = function (...a) {
    const t = this._indirectTexture;
    if (!t) return draw.apply(this, a);
    const v = t.version, sv = t.source.version;
    draw.apply(this, a);
    if (t.version === v) return;                               // (three skipped it: nothing changed)
    const arr = t.image.data, n = this._multiDrawCount;
    if (t === tex && n === prevN && prev && prev.length >= n) {
      let same = true;
      for (let i = 0; i < n; i++) if (prev[i] !== arr[i]) { same = false; break; }
      if (same) { t.version = v; t.source.version = sv; return; }
    }
    if (t !== tex || !prev || prev.length < arr.length) { tex = t; prev = new arr.constructor(arr.length); }
    prev.set(arr.subarray(0, n)); prevN = n;
  };
  return mesh;
}

export class GpuBatch extends THREE.BatchedMesh {
  /** gl: the renderer's WebGL2 context. Sizes are starting capacities (they grow). */
  constructor(gl, material, { verts = 32768, indices = 65536, instances = 32 } = {}) {
    super(instances, verts, indices, material);
    this.isGpuBatch = true;
    stableIndirect(this);
    this.gl = gl;
    this._vFree = [[0, verts]]; this._iFree = [[0, indices]];
    this._desc = null;                                        // attribute name -> { ctor, itemSize, normalized, buf }
    this._ibuf = null;
    this._grows = 0;
    this.gpuBytes = 0;
    this.frustumCulled = false;                               // (each piece is culled on its own; the whole has no bounds kept)
    this.sortObjects = false;                                 // (opaque: no order needed, and no sort on the CPU each frame)
  }
  _buffer(bytes, element = false) {
    const gl = this.gl, b = gl.createBuffer();
    if (element) {
      // (WebGL2 types a buffer by its first binding: one first bound to a COPY_* point is 'other' and can never be an
      //  index buffer. So an index buffer is born on ELEMENT_ARRAY_BUFFER - with no vertex array object bound, and the
      //  default one's element binding put back as it was: three.js's cached state stays true)
      const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
      gl.bindVertexArray(null);
      const prev = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes, DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, prev);
      gl.bindVertexArray(vao);
      return b;
    }
    gl.bindBuffer(COPY_WRITE, b); gl.bufferData(COPY_WRITE, bytes, DYNAMIC_DRAW); gl.bindBuffer(COPY_WRITE, null);
    return b;
  }
  _attr(name, d, count) {
    const a = new THREE.GLBufferAttribute(d.buf, GLTYPE.get(d.ctor), d.itemSize, d.ctor.BYTES_PER_ELEMENT, count, d.normalized);
    return a;
  }
  _index(count) {
    const a = new THREE.GLBufferAttribute(this._ibuf, 0x1405, 1, 4, count);
    a.array = { BYTES_PER_ELEMENT: 4, length: count };        // (BatchedMesh reads the index's element size from its array)
    return a;
  }
  _initializeGeometry(reference) {
    if (this._geometryInitialized) return;
    const geo = this.geometry, n = this._maxVertexCount;
    this._desc = {};
    for (const [name, a] of Object.entries(reference.attributes)) {
      const ctor = a.array.constructor;
      if (!GLTYPE.has(ctor)) throw new Error(`GpuBatch: ${name} is a ${ctor.name}`);
      const d = { ctor, itemSize: a.itemSize, normalized: !!a.normalized, buf: this._buffer(n * a.itemSize * ctor.BYTES_PER_ELEMENT) };
      this._desc[name] = d;
      this.gpuBytes += n * a.itemSize * ctor.BYTES_PER_ELEMENT;
      geo.setAttribute(name, this._attr(name, d, n));
    }
    if (!reference.index) throw new Error('GpuBatch: indexed geometry only');
    this._ibuf = this._buffer(this._maxIndexCount * 4, true);
    this.gpuBytes += this._maxIndexCount * 4;
    geo.setIndex(this._index(this._maxIndexCount));
    this._geometryInitialized = true;
  }
  /** can geometry g go in this batch? (same attributes, types, sizes) */
  fits(g) {
    if (!this._desc) return true;
    const names = Object.keys(g.attributes);
    if (names.length !== Object.keys(this._desc).length || !g.index) return false;
    for (const n of names) { const d = this._desc[n], a = g.attributes[n]; if (!d || d.ctor !== a.array.constructor || d.itemSize !== a.itemSize || d.normalized !== !!a.normalized) return false; }
    return true;
  }
  _validateGeometry(g) { if (!this.fits(g)) throw new Error('GpuBatch: geometry does not match the batch'); }
  /** grow the vertex (or index) buffers to hold at least `need` more, on the GPU */
  _grow(kind, need) {
    const gl = this.gl;
    if (kind === 'v') {
      const old = this._maxVertexCount, n = Math.max(old * 2, old + need * 2);
      for (const [name, d] of Object.entries(this._desc)) {
        const es = d.itemSize * d.ctor.BYTES_PER_ELEMENT, nb = this._buffer(n * es);
        gl.bindBuffer(COPY_READ, d.buf); gl.bindBuffer(COPY_WRITE, nb);
        gl.copyBufferSubData(COPY_READ, COPY_WRITE, 0, 0, old * es);
        gl.bindBuffer(COPY_READ, null); gl.bindBuffer(COPY_WRITE, null);
        gl.deleteBuffer(d.buf); d.buf = nb;
        this.geometry.setAttribute(name, this._attr(name, d, n));
        this.gpuBytes += (n - old) * es;
      }
      give(this._vFree, old, n - old);
      this._maxVertexCount = n;
    } else {
      const old = this._maxIndexCount, n = Math.max(old * 2, old + need * 2), nb = this._buffer(n * 4, true);
      gl.bindBuffer(COPY_READ, this._ibuf); gl.bindBuffer(COPY_WRITE, nb);
      gl.copyBufferSubData(COPY_READ, COPY_WRITE, 0, 0, old * 4);
      gl.bindBuffer(COPY_READ, null); gl.bindBuffer(COPY_WRITE, null);
      gl.deleteBuffer(this._ibuf); this._ibuf = nb;
      this.geometry.setIndex(this._index(n));
      this.gpuBytes += (n - old) * 4;
      give(this._iFree, old, n - old);
      this._maxIndexCount = n;
    }
    this._grows++;
  }
  addGeometry(g) {
    this._initializeGeometry(g);
    this._validateGeometry(g);
    const nv = g.attributes.position.count, ni = g.index.count;
    let vs = take(this._vFree, nv); if (vs < 0) { this._grow('v', nv); vs = take(this._vFree, nv); }
    let is = take(this._iFree, ni); if (is < 0) { this._grow('i', ni); is = take(this._iFree, ni); }
    const info = { vertexStart: vs, vertexCount: nv, reservedVertexCount: nv, indexStart: is, indexCount: ni, reservedIndexCount: ni,
      start: is, count: ni, boundingBox: null, boundingSphere: null, active: true };
    let id;
    if (this._availableGeometryIds.length) { this._availableGeometryIds.sort((a, b) => a - b); id = this._availableGeometryIds.shift(); this._geometryInfo[id] = info; }
    else { id = this._geometryCount++; this._geometryInfo.push(info); }
    this.setGeometryAt(id, g);
    return id;
  }
  setGeometryAt(id, g) {
    const info = this._geometryInfo[id], gl = this.gl;
    if (g.attributes.position.count > info.reservedVertexCount || g.index.count > info.reservedIndexCount) throw new Error('GpuBatch: piece larger than its space');
    for (const [name, d] of Object.entries(this._desc)) {
      const a = g.attributes[name], es = d.itemSize * d.ctor.BYTES_PER_ELEMENT;
      if (!a.array) throw new Error(`GpuBatch: ${name} has no data`);
      gl.bindBuffer(COPY_WRITE, d.buf);
      gl.bufferSubData(COPY_WRITE, info.vertexStart * es, a.array, 0, a.count * a.itemSize);
    }
    const src = g.index.array, n = g.index.count, idx = new Uint32Array(n), v0 = info.vertexStart;
    for (let i = 0; i < n; i++) idx[i] = src[i] + v0;
    gl.bindBuffer(COPY_WRITE, this._ibuf);
    gl.bufferSubData(COPY_WRITE, info.indexStart * 4, idx);
    gl.bindBuffer(COPY_WRITE, null);
    info.vertexCount = g.attributes.position.count; info.indexCount = n; info.start = info.indexStart; info.count = n;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingSphere) g.computeBoundingSphere();
    info.boundingBox = g.boundingBox.clone(); info.boundingSphere = g.boundingSphere.clone();
    this._visibilityChanged = true;
    return id;
  }
  deleteGeometry(id) {
    const info = this._geometryInfo[id];
    if (!info || !info.active) return this;
    give(this._vFree, info.vertexStart, info.reservedVertexCount);
    give(this._iFree, info.indexStart, info.reservedIndexCount);
    super.deleteGeometry(id);
    return this;
  }
  /** one more piece, shown: -> instance id (grows the instance tables when full) */
  addPiece(g) {
    const gid = this.addGeometry(g);
    if (this._instanceInfo.length >= this.maxInstanceCount && !this._availableInstanceIds.length) this.setInstanceCount(this.maxInstanceCount * 2);
    return { gid, iid: this.addInstance(gid) };
  }
  optimize() { return this; }                                  // (nothing to compact: freed space is reused in place)
  setGeometrySize() { throw new Error('GpuBatch grows by itself'); }
  raycast() {}                                                 // (no CPU copy to test against: the city's colliders are the physics')
  dispose() {
    const gl = this.gl;
    if (this._desc) for (const d of Object.values(this._desc)) gl.deleteBuffer(d.buf);
    if (this._ibuf) gl.deleteBuffer(this._ibuf);
    this._desc = null; this._ibuf = null;
    // (three.js forgets the GLBufferAttributes with the geometry; its own textures go with super.dispose)
    super.dispose();
    return this;
  }
  stats() {
    let used = 0; for (const f of this._vFree) used += f[1];
    return { pieces: this._geometryInfo.filter(g => g.active).length, verts: this._maxVertexCount, freeVerts: used, indices: this._maxIndexCount, grows: this._grows, MB: +(this.gpuBytes / 1048576).toFixed(1) };
  }
}
