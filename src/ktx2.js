// GPU-compressed textures (KTX2 / Basis Universal). One shared THREE.KTX2Loader for the whole game: the models' textures
// (KHR_texture_basisu, tools/compress_models.mjs) and the standalone photo textures (tools/compress_textures.mjs).
// A KTX2 file is transcoded in a Web Worker (vendor/addons/libs/basis/basis_transcoder.{js,wasm}, three.js r186) to
// whatever the GPU reads compressed: ASTC 4x4 or ETC2 on an iPhone / Android phone, BC7 / DXT on a desktop. In GPU memory
// that is 1 byte a texel (UASTC -> ASTC / BC7 / ETC2 RGBA) or 0.5 (ETC1S -> ETC2 RGB / DXT1) instead of 4 for an RGBA
// image: the textures that closed the iPhone tab (2026-10-07) now take a quarter or less. A GPU with none of those
// formats gets RGBA32 from the transcoder (as big as before, still correct).
// The renderer must be known before a texture is transcoded (the target format): src/main.js calls setKTX2Renderer
// right after making it. Pages that never do (the review tools) are covered by a probe: a throwaway WebGL2 context
// answers the same extension questions.
// ?noktx2: the standalone photo textures load their JPEGs as before (to compare). The models carry only KTX2.
import { KTX2Loader } from '../vendor/addons/loaders/KTX2Loader.js';
import { Texture } from '../vendor/three/three.module.js';
import { TOUCH, LITE, DETAIL } from './device.js';
import { CONFIG } from './config.js';

let loader = null, renderer = null;
export const KTX2_OFF = typeof location !== 'undefined' && /[?&]noktx2\b/.test(location.search || '');

/** The game's WebGLRenderer: the transcode target follows its compressed-texture extensions. */
export function setKTX2Renderer(r) {
  renderer = r;
  if (loader) loader.detectSupport(r);
}

// (no renderer yet: ask a throwaway WebGL2 context the same questions, then let it go)
function probe() {
  const c = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const gl = c?.getContext('webgl2') || c?.getContext('webgl');
  const has = n => !!gl?.getExtension(n);
  const fake = { extensions: { has, get: n => gl?.getExtension(n) } };
  try { loader.detectSupport(fake); } finally { gl?.getExtension('WEBGL_lose_context')?.loseContext(); }
}

// Headless (Node: the tools/test_*.mjs suites load the real .glb files) there are no workers to transcode with: a KTX2
// texture becomes an empty placeholder, as a PNG one did there before (no image decoder in Node either).
const HEADLESS = typeof window === 'undefined' && typeof process !== 'undefined' && !!process.versions?.node;
const headlessLoader = { load(url, onLoad) { const t = new Texture(); t.userData.ktx2 = true; onLoad?.(t); return t; }, loadAsync: async () => new Texture() };

/** The shared KTX2Loader (null in a browser without workers / WebAssembly: no KTX2 then; a placeholder one headless). */
export function ktx2Loader() {
  if (loader) return loader;
  if (HEADLESS) return headlessLoader;
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return null;
  loader = new KTX2Loader();
  // (each worker holds its own transcoder: one on a phone, two on a desktop)
  loader.setWorkerLimit(TOUCH || LITE ? 1 : 2);
  if (renderer) loader.detectSupport(renderer); else probe();
  if (CONFIG.public) useStaticWorker(loader);
  return loader;
}

// The public build's CSP has no 'unsafe-eval', and KTX2Loader's blob: worker inherits it - but the transcoder
// (Emscripten embind) needs new Function(). So there the worker is a real file, ktx2_worker.js (written by
// tools/release/make_ktx2_worker.mjs, the same body KTX2Loader.init() puts in its blob), whose own response carries a CSP
// allowing eval in that worker only (tools/release/_headers). Same messages as KTX2Loader.init(); everything else as is.
function useStaticWorker(l) {
  const base = new URL('../vendor/addons/libs/basis/', import.meta.url);
  l.init = function () {
    if (!this.transcoderPending) {
      this.transcoderPending = fetch(new URL('basis_transcoder.wasm', base)).then(r => {
        if (!r.ok) throw new Error('KTX2 transcoder: HTTP ' + r.status);
        return r.arrayBuffer();
      }).then(bin => {
        this.transcoderBinary = bin;
        this.workerPool.setWorkerCreator(() => {
          const worker = new Worker(new URL('ktx2_worker.js', base));
          const transcoderBinary = this.transcoderBinary.slice(0);
          worker.postMessage({ type: 'init', config: this.workerConfig, transcoderBinary }, [transcoderBinary]);
          return worker;
        });
      });
    }
    return this.transcoderPending;
  };
}

// ---------------------------------------------------------------- standalone textures (tools/compress_textures.mjs)
// <folder>/ktx2/manifest.json lists every KTX2 file written for the JPEGs in <folder>: <name>.ktx2 (as shipped),
// <name>.1k.ktx2 (longest side 1024: phones) and <name>.512.ktx2 (512: Lite / iPhone). The tier follows DEVICE.photoTex.
export const TEX_TIER = DETAIL.photoTex <= 512 ? '.512' : DETAIL.photoTex <= 1024 ? '.1k' : '';
const manifests = new Map();
function manifest(dirUrl) {
  if (!manifests.has(dirUrl)) {
    manifests.set(dirUrl, KTX2_OFF || typeof fetch !== 'function' ? Promise.resolve(null)
      : fetch(dirUrl + 'ktx2/manifest.json').then(r => (r.ok ? r.json() : null))
        .then(m => (m ? { files: new Set(m.files), desktopJpeg: new Set(m.desktopJpeg || []) } : null)).catch(() => null));
  }
  return manifests.get(dirUrl);
}
/** The KTX2 file for `file` (a JPEG in `dirUrl`) at this device's tier, or null (no manifest / not encoded / ?noktx2). */
export async function ktx2UrlFor(dirUrl, file) {
  const man = await manifest(dirUrl), set = man?.files;
  if (!set || !ktx2Loader()) return null;
  const base = file.replace(/\.(jpe?g|png)$/i, '');
  if (!TEX_TIER && man.desktopJpeg.has(base)) return null;   // (desktop: the JPEG is a third of the UASTC download)
  for (const t of [TEX_TIER, '']) if (set.has(base + t + '.ktx2')) return dirUrl + 'ktx2/' + base + t + '.ktx2';
  return null;
}
/** Load `file` from `dirUrl` as a KTX2 CompressedTexture; null when there is none or it fails (load the image then). */
export async function loadKTX2For(dirUrl, file) {
  const url = await ktx2UrlFor(dirUrl, file);
  if (!url) return null;
  try { return await ktx2Loader().loadAsync(url); } catch (e) { console.warn('[ktx2] ' + url + ' failed, using the image', e); return null; }
}
/** Turn a plain THREE.Texture (already on materials) into the compressed one in place: the materials keep their texture.
 *  The KTX2 files of flipY textures are stored upside down (tools/compress_textures.mjs), so flipY goes off here. */
export function adoptCompressed(t, ct) {
  t.dispose();                                          // (three allocates immutable storage: the old size must go)
  t.image = ct.image; t.mipmaps = ct.mipmaps; t.format = ct.format; t.type = ct.type;
  t.isCompressedTexture = true; t.generateMipmaps = false; t.flipY = false;
  t.minFilter = ct.mipmaps.length > 1 ? t.minFilter : ct.minFilter;
  t.userData.ktx2 = true;
  t.needsUpdate = true;
  return t;
}
