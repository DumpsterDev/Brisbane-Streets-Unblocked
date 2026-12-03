// Loads baked world cells (tools/bake/bake_world.mjs): plain .glb files whose buffer views are EXT_meshopt_compression
// encoded, one primitive per mesh, mesh extras naming the game material. No GLTFLoader (no glTF materials, textures or
// scene graph made just to be thrown away).
//   const L = cellLoader(); const data = await L.load(url, signal, knock); const cell = buildCell(data)
//     -> { prims: [{ ref, cs, ro, cut, x, geometry, bytes }], slices }
// The fetch and the decode (src/stream/celldecode.js) run in Web Workers (src/stream/cellworker.js): a cell is ~1-2 MB
// of meshopt data, 20-100 ms of decoding on a phone CPU - a dropped frame or several if done here. Where a module
// worker can't start (an old browser, a blocked worker), the same decoder runs here instead.
import * as THREE from '../../vendor/three/three.module.js';
import { MeshoptDecoder } from '../../vendor/addons/libs/meshopt_decoder.module.js';
import { CONFIG } from '../config.js';
import { fetchBytes, decodeCell } from './celldecode.js';
import { bust } from '../cachebust.js';
import { BoundedTaskQueue } from '../memory/queue.js';

export const decoderReady = () => MeshoptDecoder.ready;

// The public build ships <file>.glb.gz next to each .glb (tools/build_release.mjs, listed in assets/gz.json) because
// the host does not compress model/gltf-binary; unpacked with DecompressionStream. Same rule as src/gltf.js.
let gzList = null;
function gzSet() {
  if (!gzList) {
    gzList = CONFIG.public && typeof fetch === 'function' && typeof DecompressionStream === 'function'   // (only the public build has gz.json)
      ? fetch('assets/gz.json').then(r => (r.ok ? r.json() : [])).then(a => new Set(Array.isArray(a) ? a : [])).catch(() => new Set())
      : Promise.resolve(new Set());
  }
  return gzList;
}
const hasGz = async url => (await gzSet()).has(url.replace(/^\.?\//, ''));

/** the loader: workers (count) when they start, else the main thread. -> { load(url, signal, knock), workers, stats } */
export function cellLoader({ count = 2, limitBytes = 48 * 1048576 } = {}) {
  const queue = new BoundedTaskQueue({ concurrency: count, maxQueued: 256, limitBytes });
  const pool = [], waiting = new Map(), mainJobs = new Set();
  let disposed = false;
  let next = 0, ids = 0, broken = typeof Worker === 'undefined' || /[?&]streamworker=0\b/.test(globalThis.location?.search || '');
  const stats = { worker: 0, main: 0, workerMs: [] };
  const fail = () => {                                          // (a worker that can't run: everything here from now on)
    if (broken) return; broken = true;
    console.warn('[stream] cell worker unavailable: decoding on the main thread');
    for (const w of pool) w.terminate();
    pool.length = 0;
    for (const [, j] of waiting) j.retry();
    waiting.clear();
  };
  if (!broken) {
    try {
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('./cellworker.js', import.meta.url), { type: 'module', name: 'stream-cells' });
        w.onmessage = e => {
          const m = e.data; if (m.ready) return;
          const j = waiting.get(m.id); if (!j) return;
          waiting.delete(m.id);
          if (m.ok) { stats.worker++; stats.workerMs.push(m.ms); if (stats.workerMs.length > 200) stats.workerMs.shift(); j.resolve(m.out); }
          else { const err = new Error(m.err); if (m.aborted) err.name = 'AbortError'; else if (m.mismatch) err.name = 'ReleaseMismatch'; j.reject(err); }
        };
        w.onerror = ev => { ev.preventDefault?.(); fail(); };
        pool.push(w);
      }
    } catch { fail(); }
  }
  const onMain = async (url, gz, signal, knock, bytes, digest) => {
    if (disposed) throw Object.assign(new Error('loader disposed'), { name: 'AbortError' });
    const ac = new AbortController(), cancel = () => ac.abort();
    mainJobs.add(ac);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await MeshoptDecoder.ready;
      if (signal?.aborted) ac.abort();
      if (ac.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const buf = await fetchBytes(url, gz, ac.signal, bytes, digest);
      stats.main++;
      return decodeCell(buf, MeshoptDecoder, knock);
    } finally { signal?.removeEventListener('abort', cancel); mainJobs.delete(ac); }
  };
  // url: the cell's path; bytes: its size in the manifest (a cell of another size is another release's: refused)
  // The worker has no window.fetch wrapper (src/cachebust.js): the URL it gets is versioned here (?v=<build>), and its
  // .gz copy keeps that query (src/stream/celldecode.js gzUrl), so a cell is never served from an older release's cache
  async function perform(url, signal = null, knock = null, bytes = 0, digest = '') {
    const abs = bust(new URL(url, globalThis.location?.href || 'http://x/').href), gz = await hasGz(url);
    if (disposed || signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (broken || !pool.length) return onMain(abs, gz, signal, knock, bytes, digest);
    return new Promise((resolve, reject) => {
      const id = ++ids, w = pool[next++ % pool.length];
      // A settled request must release its signal listener too: that closure retains the Promise (and its decoded
      // result). Dispose/failure/cancellation all settle through the same cleanup, including postMessage errors.
      const cleanup = () => { waiting.delete(id); signal?.removeEventListener('abort', cancel); };
      let cancelled = false;
      const done = value => { cleanup(); if (cancelled) reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); else resolve(value); };
      const failed = error => { cleanup(); reject(error); };
      const cancel = () => {
        if (!waiting.has(id)) return;
        try { w.postMessage({ cancel: id }); } catch { /* worker already stopped */ }
        cancelled = true;
        signal?.removeEventListener('abort', cancel);
        // Keep the job and its reservation until the worker acknowledges or is terminated.
      };
      waiting.set(id, { resolve: done, reject: failed,
        retry: () => { cleanup(); onMain(abs, gz, signal, knock, bytes, digest).then(done, failed); } });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      try { w.postMessage({ id, url: abs, gz, knock, bytes, digest }); } catch (e) { failed(e); }
    });
  }
  const load = (url, signal = null, knock = null, bytes = 0, digest = '', workspaceBytes = Math.max(1048576, bytes * 8)) =>
    queue.run(activeSignal => perform(url, activeSignal, knock, bytes, digest), { bytes: workspaceBytes, signal });
  return { load, stats, get memory() { return queue.stats(); }, get pending() { return waiting.size + mainJobs.size; }, get workers() { return broken ? 0 : pool.length; }, dispose() {
    disposed = broken = true; queue.close();
    for (const ac of mainJobs) ac.abort();
    for (const w of pool) w.terminate(); pool.length = 0;
    for (const j of waiting.values()) j.reject(Object.assign(new Error('loader disposed'), { name: 'AbortError' }));
    waiting.clear();
  } };
}

/** decoded cell data (celldecode.js) -> BufferGeometries (bounds from the accessor bounds: nothing per vertex here) */
export function buildCell(data) {
  const prims = data.prims.map(p => {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(p.attrs)) g.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
    if (p.index) g.setIndex(new THREE.BufferAttribute(p.index, 1));
    if (p.min && p.max) {
      g.boundingBox = new THREE.Box3(new THREE.Vector3().fromArray(p.min), new THREE.Vector3().fromArray(p.max));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    } else { g.computeBoundingBox(); g.computeBoundingSphere(); }
    const x = p.x || {};
    return { ref: x.ref, cs: !!x.cs, ro: x.ro | 0, cut: +x.cut || 0, x, geometry: g, bytes: p.bytes };
  });
  return { prims, slices: data.slices || null, extras: data.extras || {} };
}

/** a cell's .glb bytes -> buildCell(), decoded right here (tools, tests) */
export function parseCell(buf) { return buildCell(decodeCell(buf, MeshoptDecoder)); }
