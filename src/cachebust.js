// Every release's assets are fetched fresh. The public build stamps index.html with <meta name="build" content="...">
// (tools/build_release.mjs); here every same-origin request for assets/ or data/ gets ?v=<build> added - through
// fetch() (three.js's FileLoader, the KTX2 manifests, the world cells' manifest...) and three.js's default loading
// manager (images, textures) - so a phone can never mix a new release's code with model files it saved from an older
// one. (2026-10-08: an iPhone kept drawing police cars black from a day-old cached qps model after the livery fix
// shipped - the old Cache-Control allowed a day plus a week of stale-while-revalidate.) No meta (the dev server): off.
// Workers have their own fetch (this wrapper is the page's only): a URL handed to a worker is bust()ed first - the
// streamed city's cells (src/stream/cellglb.js; their .gz copy keeps the query: src/stream/celldecode.js gzUrl).
// Cloudflare Pages ignores the query: ?v= picks the browser-cache entry, the host always serves its current files.
// A tab still open on an older release therefore gets the NEW file under its old ?v= - the streamed cells are checked
// against their manifest's byte counts and refused when they differ (index.html's boot supervisor offers Reload).
//
// 2026-11-10, by CONTENT where the build knows it (the audit, F3): ?v=<build> made every release a full download again
// for every returning player - 62 MB on an iPhone - though most releases change a handful of files. The build now
// writes src/assethash.js: for every file under assets/ and data/ (the recorded voice clips left out, below) the first
// 12 hex digits of its SHA-256. A file the map names gets ?v=<its hash>; anything else keeps ?v=<build>.
//   - A file that did not change keeps its URL across releases: the browser's copy is reused (a cheap 304 once its
//     10 minutes are up) instead of downloaded again.
//   - A file that changed has another hash, so another URL: the page can never be handed the older release's copy.
//     That is the 2026-10-08 bug's whole mechanism, and it needs the hash to be the same for different bytes.
//   - The map is a module of the release's own code (no-cache: checked on every visit), so the code and the hashes it
//     asks with are always the same release's. A page that is itself an old copy is index.html's business (the boot
//     supervisor's version check), as before.
//   - A tab left open across a deploy stores the new file under the old release's URL, as it always has. Only a page
//     whose own build names that same old hash could reuse it: a release that puts the old bytes back, loaded in that
//     same browser within the entry's 10 minutes - the case ?v=<build> has on a rollback too. The streamed cells are
//     checked against their manifest's digest either way.
//   The voice clips (assets/voices/cache/) stay on ?v=<build>: their file names are the speech cache's request keys,
//   not hashes of the audio, and they are served immutable for a year - a line recorded again under the same key must
//   get a new URL. They are fetched one at a time when spoken, so they were never the 62 MB.
import * as THREE from '../vendor/three/three.module.js';
import { ASSET_HASH } from './assethash.js';

export const BUILD = (typeof document !== 'undefined' && document.querySelector('meta[name="build"]')?.content) || '';
const ASSET = /^(?:\.\/|\/)?(?:assets|data)\//;

/** url (string) -> the same url with ?v=<build> when it is one of this site's assets / data files */
export function bust(url) {
  if (!BUILD || typeof url !== 'string' || /[?&]v=/.test(url)) return url;
  let path = url;
  if (/^[a-z]+:/i.test(url)) {
    if (typeof location === 'undefined' || !url.startsWith(location.origin + '/')) return url;   // (blob:, data:, other sites)
    path = url.slice(location.origin.length);
  }
  if (!ASSET.test(path)) return url;
  const hash = url.indexOf('#'), base = hash < 0 ? url : url.slice(0, hash), tail = hash < 0 ? '' : url.slice(hash);
  return base + (base.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(versionOf(path)) + tail;
}

/** the version a site path is asked for with: its content hash when the build recorded one, else the build id.
 *  path: 'assets/x.glb', './assets/x.glb' or '/assets/x.glb', a query or fragment ignored */
export function versionOf(path, map = ASSET_HASH, build = BUILD) {
  if (!map) return build;
  let key = String(path).replace(/[?#].*$/, '').replace(/^(?:\.\/|\/)/, '');
  if (key.includes('%')) { try { key = decodeURI(key); } catch { /* as it is */ } }
  const h = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  return typeof h === 'string' && h ? h : build;
}

if (BUILD && typeof window !== 'undefined' && !window.__cacheBust) {
  window.__cacheBust = true;
  const f = window.fetch.bind(window);
  window.fetch = (input, init) => f(typeof input === 'string' ? bust(input) : input instanceof URL ? new URL(bust(input.href)) : input, init);
  THREE.DefaultLoadingManager.setURLModifier(bust);
}
