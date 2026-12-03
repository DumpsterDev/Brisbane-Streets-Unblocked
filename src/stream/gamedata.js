// The baked gameplay data (docs/OPTIMIZATION.md section 4, phase 2): what the city build makes for the game - not its
// render geometry, which src/stream/* already bakes - captured by the bake (tools/bake/bake_world.mjs) as
// assets/world/<tier>/gamedata.bin (src/stream/gamegraph.js), so a phone loads it instead of running src/osm's builders.
// Builder by builder: each one the bake covers has a "...Data" capture and a "...FromData" attach in its own module
// (src/osm/ground.js groundData / groundFromData ...); src/osm/index.js takes the data when it is there and builds live
// when it is not. The road to "phones never run src/osm" (docs/OPTIMIZATION.md section 6, phase 2).
//   ?gamedata=baked   use it (with the baked city: ?baked=1 or a phone's default)
//   ?gamedata=live    don't: the builders run on the device (the escape hatch)
//   neither           lite (iPhones, src/device.js LITE) uses it, everything else builds live (2026-10-19: the equality
//                     gate 0 mismatches, lite's load and play memory ~70 MB lower, load ~4 s shorter)
// The bake side: a GameDataWriter (src/osm/index.js adds each builder's section; src/stream/hook.js writes it); the phone side:
// loadGameData(...) fetches
// and checks the file (schema, the manifest's size), a GameDataReader reads it section by section against the phone's own W
// (the roads, buildings, points ... are the phone's objects: src/stream/gamegraph.js externals).
import { encode, decode, externalsOf } from './gamegraph.js';
import { LITE } from '../device.js';
import { hash32 } from './hash32.js';
import { CONFIG } from '../config.js';

/** bump when a captured root's shape changes: a phone refuses a file of another schema */
export const SCHEMA = 2;   // (2: one section per builder)
const q = typeof location !== 'undefined' ? location.search || '' : '';
export const GD_WANT = /[?&]gamedata=baked\b/.test(q) || (LITE && !/[?&]gamedata=live\b/.test(q));
const COMPACT = !/[?&]gdcompact=0\b/.test(q);   // diagnostic A/B; identical on-disk format and gameplay values

/** the raster cells that differ between two copies of W.surf -> { idx: Int32Array, val: Uint8Array } */
export function surfDelta(before, after) {
  let n = 0;
  for (let i = 0; i < after.length; i++) if (before[i] !== after[i]) n++;
  const idx = new Int32Array(n), val = new Uint8Array(n);
  for (let i = 0, k = 0; i < after.length; i++) if (before[i] !== after[i]) { idx[k] = i; val[k++] = after[i]; }
  return { idx, val };
}

// The file: 'BSGD', u32 schema, u32 section count, then per section u32 name length, the name (UTF-8), u32 byte length,
// the section (a src/stream/gamegraph.js buffer), 8-byte aligned. One section per builder, written right after that
// builder ran (its data as it was then - a later builder may change it again, on the phone too), in build order.
// A section's references to W (as it was before the builders) and to the objects of the sections before it are written
// as keys (gamegraph externals), so the phone wires them to its own objects - the same graph, not copies.
const MAGIC = 0x44475342;   // 'BSGD'

/** the bake: sections in build order -> the file. ext0: externalsOf(W) where a phone starts reading (src/osm/index.js:
 *  after buildWorld, before the builders) */
export class GameDataWriter {
  constructor(ext0) { this.ext = new Map(ext0.map(([k, o]) => [o, k])); this.sections = []; }
  /** one builder's data, written now (later changes to these objects are not in it) */
  add(name, roots, { classes = {}, skip = null } = {}) {
    const ext = this.ext;
    const buf = encode(roots, { ext, classes, skip, onIds: ids => { for (const [o, id] of ids) if (!ext.has(o)) ext.set(o, name + '#' + id); } });
    this.sections.push([name, buf]);
  }
  bytes() {
    const te = new TextEncoder(), names = this.sections.map(([n]) => te.encode(n));
    let n = 12; this.sections.forEach(([, b], i) => { n += 4 + names[i].length + 4; n = (n + 7) & ~7; n += b.byteLength; n = (n + 7) & ~7; });
    const out = new ArrayBuffer(n), dv = new DataView(out), u8 = new Uint8Array(out);
    dv.setUint32(0, MAGIC, true); dv.setUint32(4, SCHEMA, true); dv.setUint32(8, this.sections.length, true);
    let o = 12;
    this.sections.forEach(([, b], i) => {
      dv.setUint32(o, names[i].length, true); u8.set(names[i], o + 4); o += 4 + names[i].length;
      dv.setUint32(o, b.byteLength, true); o += 4; o = (o + 7) & ~7;
      u8.set(new Uint8Array(b), o); o += b.byteLength; o = (o + 7) & ~7;
    });
    return out;
  }
}

// The public build ships a gzipped copy of each part (<part>.gz, tools/build_release.mjs): Cloudflare Pages does not compress .bin, and an iPhone
// downloaded 37 MB of these raw, the biggest thing on the way to the title screen (10 MB gzipped). Same rule as the models' .glb.gz: anything
// wrong with the copy, or a browser without DecompressionStream, loads the plain file.
async function gzPart(url, fetchImpl) {
  if (!CONFIG.public || typeof DecompressionStream !== 'function') return null;
  try {
    const r = await fetchImpl(url + '.gz');
    if (!r.ok) return null;
    const raw = new Uint8Array(await r.arrayBuffer());
    if (raw[0] !== 0x1f || raw[1] !== 0x8b) return r.headers?.get?.('content-encoding') ? raw : null;   // (a host that unpacked it on the way: the manifest's size and hash below still decide)
    return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } catch { return null; }
}

/** a phone: fetch the tier's gameplay data (manifest.gamedata) -> ArrayBuffer; throws when it is missing or not whole.
 *  The file is shipped in parts (gamedata.0.bin, gamedata.1.bin ...: Cloudflare Pages takes no file over 25 MiB), each
 *  named in the manifest with its size and hash32 (src/stream/hash32.js). They are fetched one after another into one
 *  buffer of the whole size - only one part's response is held beside it at a time - and each is checked: a part
 *  missing, short or not the bake's is the same error as a missing file. (manifest.gamedata.url: a one-file bake.) */
export async function loadGameData(base, man, fetchImpl = globalThis.fetch) {
  const g = man && man.gamedata;
  if (!g) throw new Error('this bake has no gameplay data (re-run tools/bake/bake_world.mjs)');
  if (g.schema !== SCHEMA) throw new Error(`gameplay data schema ${g.schema}, this game reads ${SCHEMA} (stale bake)`);
  if (Array.isArray(g.parts)) {
    const total = g.parts.reduce((s, p) => s + p.bytes, 0);
    if (g.bytes != null && total !== g.bytes) throw new Error(`gameplay data: the parts add up to ${total} bytes, the manifest says ${g.bytes}`);
    const out = new Uint8Array(total); let o = 0;
    for (const p of g.parts) {
      let b = await gzPart(base + p.url, fetchImpl);
      if (!b || b.byteLength !== p.bytes) {
        const r = await fetchImpl(base + p.url);
        if (!r.ok) throw new Error(`${p.url}: HTTP ${r.status}`);
        b = new Uint8Array(await r.arrayBuffer());
      }
      if (b.byteLength !== p.bytes) throw new Error(`${p.url}: ${b.byteLength} bytes, the manifest says ${p.bytes}`);
      if (p.hash && hash32(b) !== p.hash) throw new Error(`${p.url}: not the bake's contents (hash ${hash32(b)}, the manifest says ${p.hash})`);
      out.set(b, o); o += b.byteLength;
    }
    return out.buffer;
  }
  const r = await fetchImpl(base + g.url);
  if (!r.ok) throw new Error(`${g.url}: HTTP ${r.status}`);
  const buf = await r.arrayBuffer();
  if (g.bytes && buf.byteLength !== g.bytes) throw new Error(`${g.url}: ${buf.byteLength} bytes, the manifest says ${g.bytes}`);
  return buf;
}

/** a phone: the file read section by section, in build order, against its own W (built from the same OSM data) */
export class GameDataReader {
  constructor(buf, W, { compact = COMPACT } = {}) {
    const dv = new DataView(buf), td = new TextDecoder();
    if (dv.getUint32(0, true) !== MAGIC) throw new Error('not a gameplay data file');
    if (dv.getUint32(4, true) !== SCHEMA) throw new Error(`gameplay data schema ${dv.getUint32(4, true)}, this game reads ${SCHEMA} (stale bake)`);
    this.at = new Map(); this.order = []; this.compact = compact;
    this.storage = { inputBytes: 0, retainedBytes: 0, typedBytes: 0 };
    let o = 12;
    for (let i = 0, n = dv.getUint32(8, true); i < n; i++) {
      const nl = dv.getUint32(o, true), name = td.decode(new Uint8Array(buf, o + 4, nl)); o += 4 + nl;
      const len = dv.getUint32(o, true); o += 4; o = (o + 7) & ~7;
      this.at.set(name, [o, len]); this.order.push(name); o += len; o = (o + 7) & ~7;
    }
    this.buf = buf;                                   // (each section is cut out when it's read, the whole let go after the last)
    this.ext = new Map(externalsOf(W)); this.next = 0;
  }
  has(name) { return this.at.has(name); }
  get names() { return this.order.slice(); }
  /** the sections read so far (the builders the data stood in for) */
  get taken() { return this.order.slice(0, this.next); }
  /** the section's roots (sections must be taken in the order they were written: a later one refers to the earlier ones) */
  take(name, { classes = {} } = {}) {
    const i = this.order.indexOf(name);
    if (i < 0) return null;
    if (i !== this.next) throw new Error(`gameplay data: '${name}' read out of order (next is '${this.order[this.next]}')`);
    this.next++;
    const ext = this.ext, [o, len] = this.at.get(name), buf = this.buf.slice(o, o + len);
    this.at.set(name, null);
    if (this.next === this.order.length) { this.buf = null; }
    const roots = decode(buf, { ext, classes, compact: this.compact,
      onStorage: s => { for (const k of ['inputBytes', 'retainedBytes', 'typedBytes']) this.storage[k] += s[k]; },
      onObjects: out => { for (let id = 0; id < out.length; id++) { const o = out[id]; if (o !== null && typeof o === 'object') ext.set(name + '#' + id, o); } } });
    if (this.next === this.order.length) this.ext = null;   // (the keys: not needed once the last section is read)
    return roots;
  }
}
