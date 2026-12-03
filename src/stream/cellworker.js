// A module Web Worker for the streamed city (src/stream/cellglb.js makes 1-2 of them): fetches a baked cell, decodes it
// (src/stream/celldecode.js: meshopt WebAssembly, GLB accessors, positions back to float32, the knockable props' slices)
// and transfers the typed arrays back - the main thread never decodes a cell, so a cell arriving costs a frame nothing
// but wrapping arrays in BufferGeometries and the GPU upload.
//   in:  { id, url (absolute, ?v=<build>), gz, knock, bytes }   |   { cancel: id }
//   out: { id, ok: true, out, ms }            |   { id, ok: false, err, aborted, mismatch }
// (Relative imports only: a worker has no import map. The page's CSP covers it: worker-src 'self', 'wasm-unsafe-eval'.)
import { MeshoptDecoder } from '../../vendor/addons/libs/meshopt_decoder.module.js';
import { fetchBytes, decodeCell, transferList } from './celldecode.js';

const running = new Map();
self.onmessage = async e => {
  const m = e.data;
  if (m.cancel !== undefined) { running.get(m.cancel)?.abort(); return; }
  const ac = new AbortController();
  running.set(m.id, ac);
  try {
    await MeshoptDecoder.ready;
    const buf = await fetchBytes(m.url, m.gz, ac.signal, m.bytes || 0, m.digest || '');
    const t0 = performance.now();
    const out = decodeCell(buf, MeshoptDecoder, m.knock);
    self.postMessage({ id: m.id, ok: true, out, ms: performance.now() - t0 }, transferList(out));
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, err: String(err?.message || err), aborted: ac.signal.aborted, mismatch: err?.name === 'ReleaseMismatch' });
  } finally { running.delete(m.id); }
};
self.postMessage({ ready: true });
