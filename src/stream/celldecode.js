// The baked cell decoder, with no three.js in it, so it runs in a Web Worker (src/stream/cellworker.js) as well as on
// the main thread (the fallback): fetch -> the .glb's chunks -> EXT_meshopt_compression buffer views decoded ->
// accessors as tightly packed typed arrays -> int16 grid positions back to float32 world metres (tools/bake/lib/glb.mjs
// quantizePositions) -> plain data: { prims: [{ x (mesh extras), attrs: { name: { array, itemSize, normalized } },
// index, min, max, bytes }], slices }. src/stream/cellglb.js wraps the arrays in BufferGeometries (cheap).
// slices: the knockable props' own slices of positions / uvs (src/stream/knockbind.js), taken here too, so nothing
// per vertex is left for the main thread.

/** url's .gz copy: '.gz' on the PATH, the query (?v=<build>: src/cachebust.js) kept - c.glb?v=B -> c.glb.gz?v=B */
export function gzUrl(url) {
  try { const u = new URL(url); u.pathname += '.gz'; return u.href; }
  catch { const q = url.search(/[?#]/); return q < 0 ? url + '.gz' : url.slice(0, q) + '.gz' + url.slice(q); }   // (a relative url)
}
/** a cell that is not the size its manifest says: another release's file (a deploy while this tab was open) */
export const MISMATCH = 'release mismatch';

/** bytes of url (its .gz copy when gz: the public build, tools/build_release.mjs), unpacked. expect: the manifest's byte
 *  count for the file; anything else is another release's cell (Error name 'ReleaseMismatch', never drawn) */
export async function fetchBytes(url, gz, signal, expect = 0, digest = '') {
  const get = async u => { const r = await fetch(u, { signal }); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); };
  const check = async buf => {
    if (expect && buf.byteLength !== expect) throw Object.assign(new Error(`${MISMATCH}: ${url} is ${buf.byteLength} bytes, the manifest says ${expect}`), { name: 'ReleaseMismatch' });
    if (digest) {
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
      if (hash !== digest) throw Object.assign(new Error(`${MISMATCH}: ${url} content changed`), { name: 'ReleaseMismatch' });
    }
    return buf;
  };
  if (gz && typeof DecompressionStream === 'function') {
    let buf = null;
    try {
      const raw = new Uint8Array(await get(gzUrl(url)));
      if (raw[0] === 0x67 && raw[1] === 0x6c) buf = raw.buffer;                // 'gl'TF: the host unpacked it already
      else if (raw[0] === 0x1f && raw[1] === 0x8b) buf = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    } catch (e) { if (signal?.aborted) throw e; /* the plain file below */ }
    if (buf) return check(buf);
  }
  return check(await get(url));
}

const CT = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const NAME = { POSITION: 'position', NORMAL: 'normal', TEXCOORD_0: 'uv', COLOR_0: 'color' };
export const attrName = gl => NAME[gl] || (/^_ALOOK[A-E]$/.test(gl) ? 'aLook' + gl.slice(6) : gl.startsWith('_') ? gl.slice(1).toLowerCase() : gl);

/** GLB bytes -> { json, bin } */
export function readGlb(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  let off = 12, json = null, bin = null;
  while (off < dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off + 8, len)));
    else if (type === 0x004e4942) bin = new Uint8Array(buf, off + 8, len);
    off += 8 + len;
  }
  if (!json) throw new Error('glb without JSON');
  return { json, bin };
}

function viewBytes(json, bin, D) {
  const out = [];
  for (const v of json.bufferViews || []) {
    const m = v.extensions?.EXT_meshopt_compression;
    if (m) {
      const src = new Uint8Array(bin.buffer, bin.byteOffset + (m.byteOffset || 0), m.byteLength);
      const dst = new Uint8Array(m.count * m.byteStride);
      D.decodeGltfBuffer(dst, m.count, m.byteStride, src, m.mode, m.filter || 'NONE');
      out.push({ bytes: dst, stride: m.byteStride });
    } else if (json.buffers?.[v.buffer]?.extensions?.EXT_meshopt_compression?.fallback) out.push(null);
    else out.push({ bytes: new Uint8Array(bin.buffer, bin.byteOffset + (v.byteOffset || 0), v.byteLength), stride: v.byteStride || 0 });
  }
  return out;
}
function accessorArray(json, views, i) {
  const a = json.accessors[i], T = CT[a.componentType], k = NC[a.type], view = views[a.bufferView];
  if (!view) throw new Error(`accessor ${i}: no data`);
  const esz = T.BYTES_PER_ELEMENT * k, stride = view.stride || esz, off = a.byteOffset || 0;
  const out = new T(a.count * k);
  if (stride === esz && (view.bytes.byteOffset + off) % T.BYTES_PER_ELEMENT === 0) out.set(new T(view.bytes.buffer, view.bytes.byteOffset + off, a.count * k));
  else {
    const src = new Uint8Array(view.bytes.buffer, view.bytes.byteOffset, view.bytes.byteLength), dst = new Uint8Array(out.buffer);
    for (let n = 0; n < a.count; n++) dst.set(src.subarray(off + n * stride, off + n * stride + esz), n * esz);
  }
  return { array: out, itemSize: k, normalized: !!a.normalized, min: a.min, max: a.max };
}

/**
 * @param buf    the .glb
 * @param D      MeshoptDecoder (ready)
 * @param knock  optional flat [prim, start, count, x, y, z, ...]: slices to take (int16 mm from (x, y, z) when they fit,
 *               else float32; uvs int16 1/4096ths when they fit, else float32 - src/knock.js keepBatchSlices' form)
 */
export function decodeCell(buf, D, knock = null) {
  const { json, bin } = readGlb(buf);
  const views = viewBytes(json, bin, D);
  const TS = new Map();
  for (const n of json.nodes || []) if (n.mesh !== undefined) TS.set(n.mesh, { t: n.translation || [0, 0, 0], s: n.scale || [1, 1, 1] });
  const prims = [];
  (json.meshes || []).forEach((mesh, mi) => {
    const x = mesh.extras || {}, T = TS.get(mi) || { t: [0, 0, 0], s: [1, 1, 1] };
    for (const p of mesh.primitives) {
      const attrs = {}; let bytes = 0, min = null, max = null, index = null;
      for (const [gl, idx] of Object.entries(p.attributes)) {
        const A = accessorArray(json, views, idx);
        if (gl === 'POSITION') {
          const q = A.array, ident = q instanceof Float32Array && T.s.every(v => v === 1) && T.t.every(v => v === 0);
          const f = ident ? q : new Float32Array(q.length);
          if (!ident) for (let i = 0; i < q.length; i += 3) { f[i] = q[i] * T.s[0] + T.t[0]; f[i + 1] = q[i + 1] * T.s[1] + T.t[1]; f[i + 2] = q[i + 2] * T.s[2] + T.t[2]; }
          A.array = f; A.normalized = false;
          if (A.min && A.max) { min = A.min.map((v, c) => v * T.s[c] + T.t[c]); max = A.max.map((v, c) => v * T.s[c] + T.t[c]); }
        }
        attrs[attrName(gl)] = { array: A.array, itemSize: A.itemSize, normalized: A.normalized };
        bytes += A.array.byteLength;
      }
      if (p.indices !== undefined) { index = accessorArray(json, views, p.indices).array; bytes += index.byteLength; }
      prims.push({ x, attrs, index, min, max, bytes });
    }
  });
  let slices = null;
  if (knock && knock.length) {
    slices = [];
    for (let k = 0; k < knock.length; k += 6) {
      const pr = prims[knock[k]], start = knock[k + 1], n = knock[k + 2], ox = knock[k + 3], oy = knock[k + 4], oz = knock[k + 5];
      const P = pr?.attrs.position?.array;
      if (!P || (start + n) * 3 > P.length) { slices.push(null); continue; }
      const o3 = start * 3, q = new Int16Array(n * 3); let fits = true;
      for (let i = 0; i < n * 3; i++) {
        const c = i % 3, v = Math.round((P[o3 + i] - (c === 0 ? ox : c === 1 ? oy : oz)) * 1000);
        if (v < -32767 || v > 32767) { fits = false; break; }
        q[i] = v;
      }
      const s = fits ? { pq: q } : { pf: P.slice(o3, o3 + n * 3) };
      const U = pr.attrs.uv?.array;
      if (U) {
        const f = U.slice(start * 2, (start + n) * 2);
        let small = true; for (let i = 0; i < f.length; i++) if (!(f[i] < 7.9 && f[i] > -7.9)) { small = false; break; }
        s.uvs = small ? Int16Array.from(f, v => Math.round(v * 4096)) : f;
      }
      slices.push(s);
    }
  }
  return { prims, slices, extras: json.asset?.extras || {} };
}

/** the typed arrays' buffers in a decoded cell (to transfer, not copy, out of a worker) */
export function transferList(out) {
  const l = new Set();
  for (const p of out.prims) { for (const a of Object.values(p.attrs)) l.add(a.array.buffer); if (p.index) l.add(p.index.buffer); }
  for (const s of out.slices || []) if (s) for (const v of [s.pq, s.pf, s.uvs]) if (v) l.add(v.buffer);
  return [...l];
}
