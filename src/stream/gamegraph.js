// The gameplay-data bake's container (docs/OPTIMIZATION.md phase 2): a graph of plain data - objects, arrays, Map, Set,
// typed arrays, shared and cyclic references, and instances of registered classes - written once by the bake and read
// back on a phone as the same graph, without running the city build.
//   encode(roots, { classes, skip }) -> ArrayBuffer      (the bake: roots = { name: value })
//   decode(buffer, { classes })      -> roots            (the phone)
//   stats(buffer)                    -> { headerBytes, blobBytes, entries, ids, kinds }
// Layout: 'BSGG' magic, u32 version, u32 header bytes, the header (JSON, UTF-8), padding to 8, then the blobs (8-byte
// aligned). Typed arrays normally view that buffer. compact=true copies only the typed data that survives decoding
// into one smaller backing store, so a tiny surviving view cannot pin the JSON header and temporary columns in RAM.
// The header stays small (a phone parses it - JSON.parse of a big header would bring back the churn this removes): the
// bulk goes into blobs.
//   - every object, array, Map, Set and typed array has an id; a reference to it anywhere is { r: id }, so shared and
//     cyclic references come back as the same object
//   - an array of >= 4 objects of one kind (plain, or one registered class) is a table: one column per key, rows that
//     lack a key skip it (each row's own key order is kept). A column of numbers is one blob; of references one Int32
//     blob of ids; of number lists, coordinate lists or typed arrays (not seen before) one blob + offsets
//   - an array of numbers is a blob; an array of number tuples of one width ([[x, z], ...]) is a blob, its rows ids too
//   - numbers JSON can't hold (NaN, +-Infinity, -0) are tagged
// A function, a symbol or a THREE object can't be written: encode throws with the path to it, unless skip(path, value)
// says to leave that field (or array element: written as null) out.
// External objects (ext: a Map object -> key, e.g. externalsOf(W)): data the phone already has - W is built there from the
// same OSM data - written as { x: key } and read back as the phone's own object (decode's ext: key -> object), so a road
// referenced by the road net is the very road in W.roads, not a copy.
export const VERSION = 2;
const MAGIC = 0x47475342;   // 'BSGG' little-endian
const TYPED = { Float64Array, Float32Array, Int32Array, Uint32Array, Int16Array, Uint16Array, Int8Array, Uint8Array, Uint8ClampedArray };
const isThree = v => !!(v.isObject3D || v.isMaterial || v.isTexture || v.isBufferGeometry || v.isBufferAttribute);
const plainNum = x => typeof x === 'number' && Number.isFinite(x) && !Object.is(x, -0);
const isInt32 = x => Number.isInteger(x) && x >= -2147483648 && x <= 2147483647;
const isNumList = a => Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype && a.every(plainNum);

/** -> ArrayBuffer. classes: { Name: constructor } (instances written as that class, their own fields as data) */
export function encode(roots, { classes = {}, skip = null, where = null, ext = null, onIds = null } = {}) {   // (onIds(map object -> id): every object written, for references from a later file)   // (where: a Map that gets, per path pattern, how many entries and header bytes - finding what bloats the header)
  const ctorName = new Map(Object.entries(classes).map(([n, c]) => [c, n]));
  const ids = new Map(), entries = [];
  let nextId = 0, blobBytes = 0;
  const blobs = [];
  const blob = ta => {
    const off = blobBytes; blobs.push([off, ta]);
    blobBytes += ta.byteLength; blobBytes = (blobBytes + 7) & ~7;
    return { t: ta.constructor.name, o: off, n: ta.length };
  };
  const packNums = vals => (vals.every(isInt32) ? Int32Array.from(vals) : Float64Array.from(vals));
  const num = x => (Number.isNaN(x) ? { f: 'NaN' } : x === Infinity ? { f: 'Inf' } : x === -Infinity ? { f: '-Inf' } : Object.is(x, -0) ? { f: '-0' } : x);
  const fail = (path, why) => { throw new Error(`gamegraph: can't write ${path.join('.') || '(root)'}: ${why}`); };
  const skipped = (path, v) => !!(skip && skip(path, v));
  // (and the rows of an external list of lists - a road's points [[x, z], ...]: { x: the list's key, j: the row })
  const extRow = new Map();
  if (ext) for (const [o, k] of ext) if (Array.isArray(o)) for (let j = 0; j < o.length; j++) { const e = o[j]; if (Array.isArray(e) && !ext.has(e) && !extRow.has(e)) extRow.set(e, [k, j]); }
  const isExt = v => ext !== null && (ext.has(v) || extRow.has(v));
  const fresh = v => v !== null && typeof v === 'object' && !ids.has(v) && !isExt(v);
  const kindOf = v => {
    const p = Object.getPrototypeOf(v);
    if (p === Object.prototype || p === null) return '';
    const n = ctorName.get(p.constructor); return n === undefined ? null : n;
  };
  // (a prepass: every array that can be a table claims its objects, so an object reached first through some other path -
  //  a grid cell's list, a field - is still written as a row of its table, not on its own)
  const owner = new Map(), done = new Set();
  const tableLike = arr => {
    if (arr.length < 4) return false;
    const k0 = arr[0] && typeof arr[0] === 'object' && !Array.isArray(arr[0]) && !ArrayBuffer.isView(arr[0]) && !(arr[0] instanceof Map) && !(arr[0] instanceof Set) && !isThree(arr[0]) ? kindOf(arr[0]) : null;
    if (k0 === null) return false;
    const seen = new Set();
    for (const o of arr) { if (!o || typeof o !== 'object' || isExt(o) || Array.isArray(o) || ArrayBuffer.isView(o) || o instanceof Map || o instanceof Set || isThree(o) || kindOf(o) !== k0 || seen.has(o)) return false; seen.add(o); }
    return true;
  };
  {
    const stack = Object.values(roots).filter(v => v && typeof v === 'object'), visited = new Set();
    while (stack.length) {
      const v = stack.pop();
      if (visited.has(v) || isThree(v) || ArrayBuffer.isView(v) || isExt(v)) continue;
      visited.add(v);
      if (Array.isArray(v)) { if (tableLike(v)) for (const o of v) if (!owner.has(o)) owner.set(o, v); for (const e of v) if (e && typeof e === 'object') stack.push(e); }
      else if (v instanceof Map) for (const [a, b] of v) { if (a && typeof a === 'object') stack.push(a); if (b && typeof b === 'object') stack.push(b); }
      else if (v instanceof Set) for (const a of v) { if (a && typeof a === 'object') stack.push(a); }
      else if (kindOf(v) !== null) for (const k of Object.keys(v)) { const x = v[k]; if (x && typeof x === 'object' && !skipped([k], x)) stack.push(x); }
    }
  }
  // a value -> its encoding (primitives inline, everything else a reference to a node)
  const val = (v, path) => {
    if (v === null) return null;
    switch (typeof v) {
      case 'number': return num(v);
      case 'string': case 'boolean': return v;
      case 'undefined': return { u: 1 };
      case 'function': case 'symbol': case 'bigint': return fail(path, typeof v);
    }
    if (isExt(v)) { if (ext.has(v)) return { x: ext.get(v) }; const [k, j] = extRow.get(v); return { x: k, j }; }
    if (ids.has(v)) return { r: ids.get(v) };
    if (isThree(v)) return fail(path, 'a three.js object');
    const own = owner.get(v);
    if (own && !done.has(own) && !ids.has(own)) { val(own, [...path, '<its table>']); if (ids.has(v)) return { r: ids.get(v) }; }
    const id = nextId++; ids.set(v, id);
    const e = { i: id, k: '?' }; entries.push(e);
    Object.assign(e, node(v, path, id));
    if (where) { const k = path.map(x => (typeof x === 'number' || /^d+$/.test(x) ? '#' : x)).join('.') + ' :' + e.k; const w = where.get(k) || { n: 0, bytes: 0 }; w.n++; w.bytes += JSON.stringify(e).length; where.set(k, w); }
    return { r: id };
  };
  const fieldsOf = (o, path) => Object.keys(o).filter(k => !skipped([...path, k], o[k]));
  const node = (v, path) => {
    if (ArrayBuffer.isView(v)) { if (!TYPED[v.constructor.name]) fail(path, v.constructor.name); return { k: 'T', ...blob(v) }; }
    if (v instanceof ArrayBuffer) fail(path, 'a bare ArrayBuffer');
    if (Array.isArray(v)) {
      if (v.length >= 4 && v.every(plainNum)) return { k: 'N', ...blob(packNums(v)) };
      const t = tuples(v, path) || table(v, path); if (t) return t;
      const enc = v.map((e, i) => (skipped([...path, i], e) ? null : val(e, [...path, i])));
      if (enc.length >= 4 && enc.every(e => e === null || (e && typeof e === 'object' && e.r !== undefined))) return { k: 'I', ...blob(Int32Array.from(enc, e => (e === null ? -1 : e.r))) };   // (references only)
      return { k: 'A', v: enc };
    }
    if (v instanceof Map) {
      const ks = [...v.keys()];
      // number or string keys, >= 4 entries: keys in one blob / list, values as a column (references, numbers, lists...)
      if (ks.length >= 4 && (ks.every(plainNum) || ks.every(k => typeof k === 'string'))) {
        const vs = [...v.values()].map((x, i) => (skipped([...path, String(ks[i])], x) ? null : x));
        return { k: 'MP', kn: ks.every(plainNum) ? blob(packNums(ks)) : null, ks: ks.every(plainNum) ? null : ks, col: column(vs, vs.map((_, i) => i), '<value>', path) };
      }
      return { k: 'M', v: [...v].map(([a, b], i) => [val(a, [...path, '<key ' + i + '>']), skipped([...path, String(a)], b) ? null : val(b, [...path, String(a)])]) };
    }
    if (v instanceof Set) return { k: 'S', v: [...v].map((e, i) => val(e, [...path, '<' + i + '>'])) };
    const kind = kindOf(v);
    if (kind === null) fail(path, `an instance of ${Object.getPrototypeOf(v).constructor?.name || '?'} (not a registered class)`);
    const out = {};
    for (const k of fieldsOf(v, path)) out[k] = val(v[k], [...path, k]);
    return kind ? { k: 'C', c: kind, v: out } : { k: 'O', v: out };
  };
  // [[x, z], [x, z], ...]: rows of one width -> one blob; each row gets an id (a row may be pointed at)
  const tuples = (arr, path) => {
    if (arr.length < 4 || !Array.isArray(arr[0])) return null;
    const w = arr[0].length; if (!(w >= 1 && w <= 16)) return null;
    for (const r of arr) if (!Array.isArray(r) || r.length !== w || ids.has(r) || isExt(r) || !r.every(plainNum)) return null;
    if (new Set(arr).size !== arr.length) return null;              // (the same row twice: an ordinary array)
    const b = nextId; for (const r of arr) ids.set(r, nextId++);
    return { k: 'P', b, n: arr.length, w, d: blob(packNums(arr.flat())) };
  };
  // an array of objects of one kind -> a table
  const table = (arr, path) => {
    if (arr.length < 4) return null;
    const first = arr[0];
    if (!fresh(first) || Array.isArray(first) || ArrayBuffer.isView(first) || first instanceof Map || first instanceof Set) return null;
    const kind = kindOf(first);
    if (kind === null || isThree(first)) return null;
    const seen = new Set();
    for (const o of arr) {
      if (!fresh(o) || Array.isArray(o) || ArrayBuffer.isView(o) || o instanceof Map || o instanceof Set || isThree(o) || kindOf(o) !== kind || seen.has(o)) return null;
      seen.add(o);
    }
    done.add(arr);
    const b = nextId; for (const o of arr) ids.set(o, nextId++);
    // key orders (signatures) and, per key, the rows that have it
    const sigs = [], sigOf = new Map(), rowSig = new Int32Array(arr.length), keyRows = new Map();
    arr.forEach((o, r) => {
      const ks = fieldsOf(o, [...path, r]), s = ks.join('\u0001');
      let si = sigOf.get(s); if (si === undefined) { si = sigs.length; sigOf.set(s, si); sigs.push(ks); }
      rowSig[r] = si;
      for (const k of ks) { let l = keyRows.get(k); if (!l) keyRows.set(k, l = []); l.push(r); }
    });
    const cols = {};
    for (const [k, rows] of keyRows) cols[k] = column(rows.map(r => arr[r][k]), rows, k, path);
    return { k: 'D', c: kind, b, n: arr.length, sigs, rs: sigs.length > 1 ? blob(rowSig) : null, cols };
  };
  const column = (vals, rows, key, path) => {
    if (vals.every(plainNum)) return { n: blob(packNums(vals)) };
    // strings (with null / undefined / booleans): each distinct value once, an Int32 index per row
    if (vals.every(x => x === null || x === undefined || typeof x === 'string' || typeof x === 'boolean') && vals.some(x => typeof x === 'string')) {
      const uniq = [], at = new Map();
      const idx = Int32Array.from(vals, x => (x === null ? -1 : x === undefined ? -2 : x === true ? -3 : x === false ? -4 : (at.has(x) ? at.get(x) : (at.set(x, uniq.length), uniq.push(x), uniq.length - 1))));
      return { s: uniq, si: blob(idx) };
    }
    // number lists not seen before -> one blob + offsets (rows of the list get ids: one may be shared later)
    if (vals.every(v => isNumList(v) && fresh(v)) && new Set(vals).size === vals.length) {
      const off = new Int32Array(vals.length + 1); let n = 0;
      vals.forEach((v, i) => { off[i] = n; n += v.length; }); off[vals.length] = n;
      const b = nextId; for (const v of vals) ids.set(v, nextId++);
      return { q: blob(packNums(vals.flat())), off: blob(off), b };
    }
    // typed arrays of one type, not seen before -> one blob + offsets (each comes back a view)
    const T = vals[0] && ArrayBuffer.isView(vals[0]) ? vals[0].constructor : null;
    if (T && TYPED[T.name] && vals.every(v => v && v.constructor === T && fresh(v)) && new Set(vals).size === vals.length) {
      let n = 0; const off = new Int32Array(vals.length + 1);
      vals.forEach((v, i) => { off[i] = n; n += v.length; }); off[vals.length] = n;
      const all = new T(n); vals.forEach((v, i) => all.set(v, off[i]));
      const b = nextId; for (const v of vals) ids.set(v, nextId++);
      return { t: blob(all), off: blob(off), b };
    }
    // coordinate lists not seen before ([[x, z], ...] per row, one tuple width) -> blob + offsets, every tuple an id
    if (vals.every(v => Array.isArray(v) && fresh(v) && v.length && v.every(t => Array.isArray(t) && fresh(t) && t.every(plainNum)))) {
      const w = vals[0][0].length;
      if (vals.every(v => v.every(t => t.length === w)) && new Set(vals).size === vals.length && new Set(vals.flat()).size === vals.reduce((s, v) => s + v.length, 0)) {
        const off = new Int32Array(vals.length + 1); let n = 0;
        vals.forEach((v, i) => { off[i] = n; n += v.length; }); off[vals.length] = n;
        const b = nextId; for (const v of vals) ids.set(v, nextId++);
        const tb = nextId; for (const v of vals) for (const t of v) ids.set(t, nextId++);
        return { p: blob(packNums(vals.flat(2))), off: blob(off), w, b, tb };
      }
    }
    const plainList = v => Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype && fresh(v);
    // lists of rings ([[[x, z], ...], ...] per row: polygons with holes) -> one blob, two offset levels; every ring and tuple an id
    if (vals.every(v => plainList(v) && v.every(r => plainList(r) && r.length && r.every(t => plainList(t) && t.every(plainNum))))) {
      const w = vals.find(v => v.length)?.[0]?.[0]?.length;
      const rings = vals.flat(), tups = rings.flat();
      if (w && tups.every(t => t.length === w) && new Set(vals).size === vals.length && new Set(rings).size === rings.length && new Set(tups).size === tups.length) {
        const offR = new Int32Array(vals.length + 1), offT = new Int32Array(rings.length + 1); let nr = 0, nt = 0;
        vals.forEach((v, i) => { offR[i] = nr; nr += v.length; }); offR[vals.length] = nr;
        rings.forEach((r, i) => { offT[i] = nt; nt += r.length; }); offT[rings.length] = nt;
        const b = nextId; for (const v of vals) ids.set(v, nextId++);
        const rb = nextId; for (const r of rings) ids.set(r, nextId++);
        const tb = nextId; for (const t of tups) ids.set(t, nextId++);
        return { pp: blob(packNums(tups.flat())), offR: blob(offR), offT: blob(offT), w, b, rb, tb };
      }
    }
    // lists of primitives (numbers mixed with strings / null / booleans) -> one JSON list + offsets
    if (vals.every(v => plainList(v) && v.every(e => e === null || typeof e === 'number' || typeof e === 'string' || typeof e === 'boolean')) && new Set(vals).size === vals.length) {
      const off = new Int32Array(vals.length + 1); let n = 0;
      vals.forEach((v, i) => { off[i] = n; n += v.length; }); off[vals.length] = n;
      const b = nextId; for (const v of vals) ids.set(v, nextId++);
      return { qv: vals.flat().map(e => (typeof e === 'number' ? num(e) : e)), off: blob(off), b };
    }
    // lists of references (each list not seen before) -> one Int32 blob of ids + offsets
    if (vals.every(v => plainList(v) && !owner.has(v) && v.every(e => e === null || (e && typeof e === 'object' && !isExt(e))))
        && vals.some(v => v.length) && new Set(vals).size === vals.length) {
      const off = new Int32Array(vals.length + 1); let n = 0;
      vals.forEach((v, i) => { off[i] = n; n += v.length; }); off[vals.length] = n;
      const b = nextId; for (const v of vals) { ids.set(v, nextId++); done.add(v); }
      // (their objects, all new and of one kind: one table for all of them - not an entry each)
      // (an object in two lists - a collider two props share - is one row: the table is of the distinct ones)
      const listSet = new Set(vals), flat = [...new Set(vals.flat().filter(e => e !== null))];
      if (flat.length >= 4 && flat.every(e => fresh(e) && (!owner.has(e) || listSet.has(owner.get(e)))) && tableLike(flat)) val(flat, [...path, key, '<rows>']);
      const idsOut = new Int32Array(n); let j = 0;
      vals.forEach((v, i) => { for (const e of v) { const r = e === null || skipped([...path, rows[i], key], e) ? null : val(e, [...path, rows[i], key, '[]']); idsOut[j++] = r === null ? -1 : r.r; } });
      return { l: blob(idsOut), off: blob(off), b };
    }
    // objects of one kind (plain, or one registered class), each new and in no other table: one table of them first, so
    // the column is references, not an entry per object
    {
      const objs = vals.filter((v, i) => v !== null && v !== undefined && !skipped([...path, rows[i], key], v));
      if (objs.length >= 4 && objs.length === new Set(objs).size && objs.every(o => typeof o === 'object' && !owner.has(o)) && tableLike(objs) && objs.every(fresh)) val(objs, [...path, key, '<objects>']);
    }
    const enc = vals.map((v, i) => (skipped([...path, rows[i], key], v) ? null : val(v, [...path, rows[i], key])));
    // references / nulls only -> an Int32 blob of ids (-1 null)
    if (enc.every(e => e === null || (e && typeof e === 'object' && e.r !== undefined))) return { r: blob(Int32Array.from(enc, e => (e === null ? -1 : e.r))) };
    return { v: enc };
  };
  const top = {};
  for (const [name, v] of Object.entries(roots)) top[name] = val(v, [name]);
  const header = new TextEncoder().encode(JSON.stringify({ v: VERSION, ids: nextId, roots: top, entries }));
  const hpad = (12 + header.length + 7) & ~7;
  const buf = new ArrayBuffer(hpad + blobBytes), dv = new DataView(buf);
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, VERSION, true); dv.setUint32(8, header.length, true);
  new Uint8Array(buf, 12, header.length).set(header);
  for (const [off, ta] of blobs) new Uint8Array(buf, hpad + off, ta.byteLength).set(new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength));
  if (onIds) onIds(ids);
  return buf;
}

/** what is in an encoded buffer: header and blob bytes, entries by kind */
export function stats(buf) {
  const dv = new DataView(buf), hl = dv.getUint32(8, true);
  const H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, hl))), kinds = {};
  for (const e of H.entries) kinds[e.k] = (kinds[e.k] || 0) + 1;
  return { headerBytes: hl, blobBytes: buf.byteLength - ((12 + hl + 7) & ~7), entries: H.entries.length, ids: H.ids, kinds };
}

/** ArrayBuffer -> the roots, as encoded */
export function decode(buf, { classes = {}, ext = null, onObjects = null, compact = false, onStorage = null } = {}) {   // (onObjects(array id -> object): the same ids encode's onIds saw)
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error('gamegraph: not a gamedata file');
  if (dv.getUint32(4, true) !== VERSION) throw new Error(`gamegraph: version ${dv.getUint32(4, true)}, this game reads ${VERSION}`);
  const hl = dv.getUint32(8, true), hpad = (12 + hl + 7) & ~7;
  const H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, hl)));
  const out = new Array(H.ids);
  const typed = d => { const C = TYPED[d.t]; return new C(buf, hpad + d.o, d.n); };
  // Plain-number arrays and table columns are copied into JS objects below. Only T entries and typed-list columns
  // retain views on this input buffer. Pack those into a separate arena once; transient columns still read in place.
  const retained = new Map();
  let keptBytes = 0;
  const keep = d => {
    if (!d || retained.has(d)) return;
    const C = TYPED[d.t];
    retained.set(d, keptBytes);
    keptBytes = Math.ceil((keptBytes + d.n * C.BYTES_PER_ELEMENT) / 8) * 8;
  };
  for (const e of H.entries) {
    if (e.k === 'T') keep(e);
    if (e.k === 'MP') keep(e.col.t);
    if (e.k === 'D') for (const c of Object.values(e.cols)) keep(c.t);
  }
  // Avoid copying a large nearly-all-typed section just to discard a few header bytes (shop geometry, for example).
  const arena = compact && retained.size && buf.byteLength - keptBytes >= 65536 ? new ArrayBuffer(keptBytes) : null;
  const kept = d => {
    if (!arena) return typed(d);
    const C = TYPED[d.t], a = new C(arena, retained.get(d), d.n);
    a.set(typed(d));
    return a;
  };
  onStorage?.({ inputBytes: buf.byteLength, retainedBytes: retained.size ? (arena?.byteLength ?? buf.byteLength) : 0,
    typedBytes: keptBytes, compacted: !!arena });
  const make = c => { if (!c) return {}; const C = classes[c]; if (!C) throw new Error(`gamegraph: class ${c} not registered`); return Object.create(C.prototype); };
  // pass 1: every object (rows of tables and tuples too), so references wire up in any order. Entries are in id order:
  // an entry's own id comes first, then the ids its rows reserved.
  let id = 0;
  const own = new Array(H.entries.length);
  const reserveCol = c => {
    if (c.q) { const d = typed(c.q), off = typed(c.off); for (let i = 0; i + 1 < off.length; i++) out[c.b + i] = Array.from(d.subarray(off[i], off[i + 1])); }
    else if (c.pp) {
      const d = typed(c.pp), offR = typed(c.offR), offT = typed(c.offT), w = c.w;
      let ri = 0, ti = 0;
      for (let i = 0; i + 1 < offR.length; i++) {
        const list = new Array(offR[i + 1] - offR[i]);
        for (let j = 0; j < list.length; j++, ri++) {
          const ring = new Array(offT[ri + 1] - offT[ri]);
          for (let q = 0; q < ring.length; q++, ti++) { const t = new Array(w); for (let z = 0; z < w; z++) t[z] = d[ti * w + z]; ring[q] = t; out[c.tb + ti] = t; }
          list[j] = ring; out[c.rb + ri] = ring;
        }
        out[c.b + i] = list;
      }
    }
    else if (c.qv) { const off = typed(c.off); for (let i = 0; i + 1 < off.length; i++) out[c.b + i] = c.qv.slice(off[i], off[i + 1]).map(x => (x !== null && typeof x === 'object' ? (x.f === 'NaN' ? NaN : x.f === 'Inf' ? Infinity : x.f === '-Inf' ? -Infinity : -0) : x)); }
    else if (c.l) { const off = typed(c.off); for (let i = 0; i + 1 < off.length; i++) out[c.b + i] = new Array(off[i + 1] - off[i]); }
    else if (c.t) { const d = kept(c.t), off = typed(c.off); for (let i = 0; i + 1 < off.length; i++) out[c.b + i] = d.subarray(off[i], off[i + 1]); }
    else if (c.p) {
      const d = typed(c.p), off = typed(c.off), w = c.w;
      let t = c.tb;
      for (let i = 0; i + 1 < off.length; i++) {
        const list = new Array(off[i + 1] - off[i]);
        for (let j = 0; j < list.length; j++) { const row = new Array(w); const s = (off[i] + j) * w; for (let q = 0; q < w; q++) row[q] = d[s + q]; list[j] = row; out[t++] = row; }
        out[c.b + i] = list;
      }
    }
  };
  for (let i = 0; i < H.entries.length; i++) {
    const e = H.entries[i];
    id = own[i] = e.i;
    switch (e.k) {
      case 'T': out[id] = kept(e); break;
      case 'N': out[id] = Array.from(typed(e)); break;
      case 'I': out[id] = new Array(e.n); break;
      case 'A': out[id] = new Array(e.v.length); break;
      case 'M': case 'MP': out[id] = new Map(); if (e.k === 'MP' && e.col.b !== undefined) reserveCol(e.col); break;
      case 'S': out[id] = new Set(); break;
      case 'O': out[id] = {}; break;
      case 'C': out[id] = make(e.c); break;
      case 'P': {
        const d = typed(e.d), w = e.w, arr = new Array(e.n);
        for (let r = 0; r < e.n; r++) { const row = new Array(w); for (let q = 0; q < w; q++) row[q] = d[r * w + q]; arr[r] = row; out[e.b + r] = row; }
        out[id] = arr; break;
      }
      case 'D': {
        const arr = new Array(e.n);
        for (let r = 0; r < e.n; r++) arr[r] = out[e.b + r] = make(e.c);
        out[id] = arr;
        for (const c of Object.values(e.cols)) {
          if (c.b !== undefined) reserveCol(c);
        }
        break;
      }
      default: throw new Error('gamegraph: bad entry ' + e.k);
    }
  }
  const val = v => {
    if (v === null || typeof v !== 'object') return v;
    if (v.r !== undefined) return out[v.r];
    if (v.x !== undefined) { const o = ext ? ext.get(v.x) : undefined; if (o === undefined) throw new Error(`gamegraph: external ${v.x} not given`); return v.j === undefined ? o : o[v.j]; }
    if (v.u) return undefined;
    if (v.f) return v.f === 'NaN' ? NaN : v.f === 'Inf' ? Infinity : v.f === '-Inf' ? -Infinity : -0;
    throw new Error('gamegraph: bad value');
  };
  const fillList = c => { const d = typed(c.l), off = typed(c.off); for (let i = 0; i + 1 < off.length; i++) { const a = out[c.b + i]; for (let j = off[i]; j < off[i + 1]; j++) a[j - off[i]] = d[j] < 0 ? null : out[d[j]]; } };
  // pass 2: fill them
  for (let i = 0; i < H.entries.length; i++) {
    const e = H.entries[i], o = out[own[i]];
    switch (e.k) {
      case 'A': for (let j = 0; j < e.v.length; j++) o[j] = val(e.v[j]); break;
      case 'I': { const d = typed(e); for (let j = 0; j < d.length; j++) o[j] = d[j] < 0 ? null : out[d[j]]; break; }
      case 'M': for (const [a, b] of e.v) o.set(val(a), val(b)); break;
      case 'MP': {
        const keys = e.kn ? typed(e.kn) : e.ks, c = e.col, n = keys.length;
        if (c.l) fillList(c);
        const d = c.n ? typed(c.n) : c.r ? typed(c.r) : c.si ? typed(c.si) : null;
        for (let j = 0; j < n; j++) o.set(keys[j], c.n ? d[j] : c.r ? (d[j] < 0 ? null : out[d[j]]) : c.si ? (d[j] >= 0 ? c.s[d[j]] : d[j] === -1 ? null : d[j] === -2 ? undefined : d[j] === -3) : c.v ? val(c.v[j]) : out[c.b + j]);
        break;
      }
      case 'S': for (const x of e.v) o.add(val(x)); break;
      case 'O': case 'C': for (const k in e.v) o[k] = val(e.v[k]); break;
      case 'D': {
        for (const c of Object.values(e.cols)) if (c.l) fillList(c);
        const rs = e.rs ? typed(e.rs) : null, cur = {}, colData = {};
        for (const [k, c] of Object.entries(e.cols)) {
          cur[k] = 0;
          colData[k] = c.n ? typed(c.n) : c.r ? typed(c.r) : c.si ? typed(c.si) : c.v ? c.v : null;
        }
        for (let r = 0; r < e.n; r++) {
          const row = o[r], keys = e.sigs[rs ? rs[r] : 0];
          for (const k of keys) {
            const c = e.cols[k], j = cur[k]++;
            if (c.n) row[k] = colData[k][j];
            else if (c.r) { const x = colData[k][j]; row[k] = x < 0 ? null : out[x]; }
            else if (c.si) { const x = colData[k][j]; row[k] = x >= 0 ? c.s[x] : x === -1 ? null : x === -2 ? undefined : x === -3; }
            else if (c.v) row[k] = val(c.v[j]);
            else row[k] = out[c.b + j];                       // (q / t / p: the reserved list)
          }
        }
        break;
      }
    }
  }
  const roots = {};
  for (const [k, v] of Object.entries(H.roots)) roots[k] = val(v);
  if (onObjects) onObjects(out);
  return roots;
}

/**
 * The objects of W a phone builds itself (src/osm/data.js buildWorld, from the same OSM data): every element of each
 * top-level array of W and each element's own object / array fields, keyed by path ('roads/12', 'roads/12/pts').
 * -> [key, object] pairs; encode takes new Map(pairs.map(([k, o]) => [o, k])), decode new Map(pairs).
 */
export function externalsOf(W) {
  const out = [], seen = new Set();
  const add = (k, o) => { if (o && typeof o === 'object' && !seen.has(o)) { seen.add(o); out.push([k, o]); } };
  for (const key of Object.keys(W)) {
    const A = W[key];
    if (!Array.isArray(A)) continue;
    for (let i = 0; i < A.length; i++) {
      const e = A[i]; if (!e || typeof e !== 'object') continue;
      add(key + '/' + i, e);
      if (!Array.isArray(e)) for (const f of Object.keys(e)) { const v = e[f]; if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) add(key + '/' + i + '/' + f, v); }
    }
  }
  return out;
}
