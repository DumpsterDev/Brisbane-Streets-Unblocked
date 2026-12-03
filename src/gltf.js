// One place that makes the game's GLTFLoader. The .glb models are Meshopt-compressed (EXT_meshopt_compression,
// tools/compress_models.sh: 68 MB -> 35 MB, pixel-checked against the originals in assets/_original/), so every
// loader needs the decoder (vendor/addons/libs/meshopt_decoder.module.js, three.js r186, ~29 KB, WebAssembly).
// Compression also stores positions / normals / UVs as normalized integers. The game merges meshes (vehicle batching,
// mergeGeometries) and that needs every attribute in the same form, so each loaded scene is turned back into plain
// float attributes the moment it arrives: small downloads, and the rest of the game sees what it always saw.
import { GLTFLoader } from '../vendor/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from '../vendor/addons/libs/meshopt_decoder.module.js';
import { BufferAttribute } from '../vendor/three/three.module.js';
import { CONFIG } from './config.js';
import { TOUCH, LITE, IN_APP_BROWSER } from './device.js';
import { load as loadGraphics, modelTextureTier } from './graphics.js';
import { ktx2Loader } from './ktx2.js';
// Textures: the models' textures are KTX2 (KHR_texture_basisu, tools/compress_models.mjs: UASTC for the car atlases,
// ORM / normal maps and anything with alpha; ETC1S for plain colour), transcoded by the shared KTX2Loader (src/ktx2.js).

/** a normalized-integer attribute -> the same values as Float32 (getX/Y/Z/W apply the normalization) */
function toFloat(a) {
  if (a.isInterleavedBufferAttribute || !(a.array instanceof Float32Array) || a.normalized) {
    const n = a.count, k = a.itemSize, out = new Float32Array(n * k);
    for (let i = 0; i < n; i++) {
      out[i * k] = a.getX(i);
      if (k > 1) out[i * k + 1] = a.getY(i);
      if (k > 2) out[i * k + 2] = a.getZ(i);
      if (k > 3) out[i * k + 3] = a.getW(i);
    }
    const f = new BufferAttribute(out, k, false);
    f.name = a.name;
    return f;
  }
  return a;
}

const FLOAT_ATTRS = ['position', 'normal', 'uv', 'uv1', 'uv2', 'tangent', 'color'];

export function dequantizeScene(root) {
  root?.traverse(o => {
    const g = o.geometry;
    if (!g) return;
    for (const name of FLOAT_ATTRS) {
      const a = g.attributes[name];
      if (a && (a.normalized || a.isInterleavedBufferAttribute || !(a.array instanceof Float32Array))) g.setAttribute(name, toFloat(a));
    }
    for (const list of Object.values(g.morphAttributes || {})) {
      for (let i = 0; i < list.length; i++) list[i] = toFloat(list[i]);
    }
  });
  return root;
}

// The public build ships a gzipped copy of each model (<file>.glb.gz, listed in assets/gz.json: tools/build_release.mjs)
// because Cloudflare Pages does not compress .glb. Unpacked here with DecompressionStream; anything missing or failing
// (only the public build has gz.json; an old browser has no DecompressionStream) loads the plain .glb as before.
let gzList = null;
function gzSet() {
  if (!gzList) {
    gzList = CONFIG.public && typeof fetch === 'function' && typeof DecompressionStream === 'function' && typeof location !== 'undefined'
      ? fetch('assets/gz.json').then(r => (r.ok ? r.json() : [])).then(a => new Set(a)).catch(() => new Set())
      : Promise.resolve(new Set());
  }
  return gzList;
}
async function fetchGz(url) {
  const buf = new Uint8Array(await (await fetch(url + '.gz').then(r => { if (!r.ok) throw new Error(r.status); return r; })).arrayBuffer());
  if (buf[0] === 0x67 && buf[1] === 0x6c) return buf.buffer;          // 'gl'TF: the host already unpacked it
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('not gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// Phone tiers: tools/compress_models.sh writes <name>.1k.glb (textures capped at 1024 px) and <name>.512.glb (512 px)
// next to every model. A phone or tablet (src/device.js TOUCH) loads the 1k file, Lite (iOS, or a phone whose last
// load died) the 512 one: the models' 2048 px atlases (cars, bus, people) decode to ~530 MB of bitmaps on an iPhone,
// which is what closed the tab. A tier file that is missing (404) falls back to the full model, so a model with no
// tiers (a review build, ?human=v2) still loads. Performance/Balanced desktop uses 1k; Quality uses full-size.
const textureDevice = { touch: TOUCH, lite: LITE, inApp: IN_APP_BROWSER };
const texturePreset = /[?&]preset=(low|medium|high|ultra)\b/.exec(globalThis.location?.search || '')?.[1]
  || loadGraphics(undefined, globalThis, textureDevice).preset;
// Node's asset-contract tools inspect the canonical geometry with stubbed images; no desktop GPU budget there.
const MODEL_TIER = typeof window === 'undefined' && typeof process !== 'undefined' && process.versions?.node
  ? '' : modelTextureTier({ ...textureDevice, preset: texturePreset });
export function tierUrl(url) {
  const tier = MODEL_TIER;
  if (!tier || typeof url !== 'string' || /\.(1k|512)\.glb(?=$|[?#])/i.test(url)) return url;
  return url.replace(/\.glb(?=$|[?#])/i, `.${tier}.glb`);
}

class GameGLTFLoader extends GLTFLoader {
  load(url, onLoad, onProgress, onError) {
    const tier = tierUrl(url);
    if (tier === url) return this.loadFile(url, onLoad, onProgress, onError);
    this.loadFile(tier, onLoad, onProgress, () => this.loadFile(url, onLoad, onProgress, onError));
  }

  // one file, gz copy first where the public build has one (the tier file's own entry in gz.json)
  loadFile(url, onLoad, onProgress, onError) {
    gzSet().then(set => {
      if (!set.has(url.replace(/^\.?\//, ''))) return super.load(url, onLoad, onProgress, onError);
      fetchGz(url).then(buf => this.parse(buf, url.slice(0, url.lastIndexOf('/') + 1), onLoad, onError))
        .catch(() => super.load(url, onLoad, onProgress, onError));
    }).catch(e => { if (onError) onError(e); else console.warn('gltf load', url, e?.message || e); });   // (a loader that throws - a relative URL under Node in the tests - is an error, never an unhandled rejection)
  }

  parse(data, path, onLoad, onError) {
    return super.parse(data, path, gltf => {
      try { if (!this.keepQuantized) for (const s of gltf.scenes || [gltf.scene]) dequantizeScene(s); } catch (e) { onError?.(e); return; }
      onLoad(gltf);
    }, onError);
  }
}

/** keepQuantized: the model is drawn as it is and never merged (the city blocks and stations, src/greyblock.js): its attributes stay the normalized
 *  integers they are in the file, about half the bytes of plain floats on the GPU, and the same numbers in the shader */
export function gltfLoader({ keepQuantized = false } = {}) {
  const l = new GameGLTFLoader();
  l.keepQuantized = keepQuantized;
  l.setMeshoptDecoder(MeshoptDecoder);
  const k = ktx2Loader();
  if (k) l.setKTX2Loader(k);
  return l;
}
export { MeshoptDecoder };
