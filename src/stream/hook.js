// The streamed city's four hooks into the city build (src/osm/index.js, each marked [stream]):
//   const SX = await streamCity()                 which mode this visit is in (src/stream/mode.js); fetches the manifest
//   const B = SX.batcher(new Batcher())           baked: a Batcher that drops what it's given (the bake has it)
//   SX.flush(B, scene, M, noShadow)               live: B.flush as before; bake: the flushed meshes recorded
//   await SX.finish(world, scene)                 baked: the streamer made, the live ground meshes let go, the knockable
//                                                 props bound, world.focus feeding it; bake: the page hands over and stops
// Live (?baked=0, and on a desktop whenever the bake is missing or fails to load) nothing changes at all.
// The manifest: up to 3 tries in ~10 s (each with a timeout, backoff between). A phone (TOUCH / LITE) whose manifest still
// fails does NOT build the city live (the full live city is the memory-heavy path the phone bake exists to avoid: an
// iPhone can be closed for it): it stops with "Couldn't load the city" and Retry (the boot supervisor, index.html).
// ?baked=0 still forces live anywhere.
import { WANT, TIER, FORCED, BASE, manifestUrl } from './mode.js';
import { TOUCH, LITE } from '../device.js';
import { bust } from '../cachebust.js';
import { CONFIG } from '../config.js';
import { load as loadGraphics } from '../graphics.js';
import { GD_WANT, loadGameData } from './gamedata.js';
import { retry, fetchRetry } from '../fetchretry.js';
import { budget } from '../budget.js';

// the release build stamps the city sources' hash (tools/bake/lib/fingerprint.mjs) it shipped bakes for: a manifest
// made from other sources (a stale or mixed deploy) is refused like a missing one. (No meta - the dev server: unchecked.)
const WORLD_SRC = (typeof document !== 'undefined' && document.querySelector('meta[name="world"]')?.content) || '';
export const MANIFEST_TRIES = [{ timeout: 3000, wait: 0 }, { timeout: 3500, wait: 700 }, { timeout: 4000, wait: 1500 }];

/** the tier's manifest, checked; retried (timeout + backoff); throws the last error */
export async function fetchManifest(url = manifestUrl(), { tries = MANIFEST_TRIES, tier = TIER, src = WORLD_SRC, fetchImpl = globalThis.fetch } = {}) {
  let last = null;
  for (let n = 0; n < tries.length; n++) {
    const t = tries[n];
    if (t.wait) await new Promise(r => setTimeout(r, t.wait));
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ac?.abort(), t.timeout);
    try {
      const r = await fetchImpl(bust(url), { cache: n ? 'reload' : 'no-cache', signal: ac?.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let man; try { man = await r.json(); } catch { throw new Error('malformed manifest (not JSON)'); }
      if (!man || !(man.version === 1 || man.version === 2) || man.tier !== tier || !Array.isArray(man.cells)) throw new Error(`manifest ${man?.tier} v${man?.version}: not the ${tier} bake`);
      if (src && man.sources !== src) throw new Error(`stale manifest (city sources ${man.sources}, this release ${src})`);
      if (CONFIG.public) {
        const urls = [...man.cells.map(c => c.url), ...(man.struct || []).map(c => c.url), man.hlod?.url].filter(Boolean);
        if (urls.some(url => !/^[a-f0-9]{64}$/.test(man.digests?.[url] || ''))) throw new Error('manifest missing content fingerprints; reload the release');
      }
      return man;
    } catch (e) {
      last = ac?.signal.aborted ? new Error(`timed out after ${t.timeout / 1000} s`) : e;
      console.warn(`[stream] manifest try ${n + 1}/${tries.length}: ${last.message}`);
      // (a manifest from other city sources, asked for twice - the second time past the HTTP cache: this page is an old
      //  copy of the game, or the release is half out. No third try: the boot supervisor reloads onto the live build)
      if (n >= 1 && /^stale manifest/.test(last.message)) break;
    } finally { clearTimeout(timer); }
  }
  throw last;
}

class DropBatcher {                                  // (baked: the geometry is in the bake; the gameplay side effects of
  constructor() { this.map = new Map(); this.dropped = 0; this.drop = true; }   //  building it - colliders, knock records - already happened)
  // (drop: builders may skip making a piece's geometry at all - its random draws still taken: src/osm/decor.js leafy)
  add() { this.dropped++; }
  flush() {}
}

function dropArray() { this.array = null; }

export async function streamCity() {
  let mode = WANT === 'baked' ? 'baked' : WANT === 'bake' ? 'bake' : 'live';
  let manifest = null;
  if (mode === 'baked') {
    try { manifest = await fetchManifest(); }
    catch (e) {
      if (TOUCH || LITE) {
        // a phone: never the live city by itself. Said on the title screen with Retry (index.html's boot supervisor)
        const err = new Error(`the ${TIER} city manifest did not load (${e.message})`);
        globalThis.__boot?.fail('loading the city', err, { kind: 'city' });
        throw err;
      }
      (FORCED ? console.warn : console.info)(`[stream] no baked city for ${TIER} (${e.message}): building it live`);
      mode = 'live'; manifest = null;
    }
  }
  // the baked gameplay data (?gamedata=baked, src/stream/gamedata.js): the city build reads it in place of the builders it
  // covers. Missing or stale: a public phone build stops with the city's load error (never the live builders by itself -
  // the memory peak this file exists to remove); elsewhere the builders run live, said in the console.
  let gameData = null;
  if (mode === 'baked' && GD_WANT) {
    try { gameData = await retry(() => loadGameData(BASE + manifest.tier + '/', manifest, u => fetch(bust(u))), { label: 'the gameplay data' }); }   // (a dropped connection gets two more tries: 60 phone loads a week ended at "gameplay data did not load (Load failed)")
    catch (e) {
      if ((TOUCH || LITE) && CONFIG.public) { const err = new Error(`the ${TIER} gameplay data did not load (${e.message})`); globalThis.__boot?.fail('loading the city', err, { kind: 'city' }); throw err; }
      console.warn(`[gamedata] ${e.message}: building the gameplay data live`);
    }
  }
  const SX = {
    mode, manifest, tier: TIER, flushed: null, pieces: null, streamer: null, gameData,
    batcher(B) { return mode === 'baked' ? (SX.drop = new DropBatcher()) : B; },
    flush(B, scene, M, noShadow) {
      if (mode !== 'bake') return B.flush(scene, M, noShadow);
      // the bake: each merged mesh in flush order (src/kit.js Batcher.flush adds one per chunk, in map order, before
      // wrapping the far-culled ones in LODs) and the vertex count of every piece merged into it
      const pieces = [];
      for (const list of B.map.values()) pieces.push(list.map(g => g.attributes.position.count));
      const added = [], own = Object.prototype.hasOwnProperty.call(scene, 'add'), add0 = scene.add;
      scene.add = function (...objs) { for (const o of objs) added.push(o); return add0.apply(this, objs); };
      try { B.flush(scene, M, noShadow); } finally { if (own) scene.add = add0; else delete scene.add; }
      if (added.length !== pieces.length) throw new Error(`bake: ${added.length} meshes flushed for ${pieces.length} batches`);
      SX.flushed = added; SX.pieces = pieces;
    },
    async finish(world, scene, renderer = null) {
      if (mode === 'bake') {
        const { installBakeApi } = await import('./bakecap.js');
        // the photo textures (the HLOD's colours are sampled from them): the build waits at most 8 s for them
        const { materialsReady } = await import('../kit.js');
        await Promise.race([materialsReady(), new Promise(r => setTimeout(r, 120000))]);
        const cap = world._gameDataCapture;           // (src/osm/index.js: the gameplay data, src/stream/gamedata.js)
        const gamedata = cap ? cap.bytes() : null;
        installBakeApi({ flushed: SX.flushed, pieces: SX.pieces, ground: scene.getObjectByName('ground'), M: world.M, scene, gamedata });
        console.info('[bake] city captured: window.__bake');
        await new Promise(() => {});                      // (the bake tool takes it from here; the game never starts)
      }
      if (mode !== 'baked') return;
      const t0 = performance.now();
      try { await startBaked(SX, world, scene, renderer); }
      catch (e) {
        // too late to build the static city live without a reload: say so loudly (?baked=0 is the way back)
        console.error('[stream] the baked city failed to start', e);
        throw e;
      }
      world.timings.stream = Math.round(performance.now() - t0);
    },
  };
  return SX;
}

async function startBaked(SX, world, scene, renderer) {
  const { CityStreamer, PROFILES } = await import('./streamer.js');
  const { bindKnock } = await import('./knockbind.js');
  const { KNOCK } = await import('../knock.js');
  const { streamMaterials } = await import('./vmat.js');
  const man = SX.manifest, base = BASE + man.tier + '/';
  // a bake made from an older city (src/osm changed since: re-run tools/bake/bake_world.mjs): it still draws, but what
  // you see may not match what you bump into. Said loudly; ?baked=0 builds it live.
  const fp = man.fingerprint || {}, adds = SX.drop?.dropped ?? 0;
  // (a few pieces either way is another JS engine's maths - WebKit builds ~0.06% of the pieces differently from the
  //  Chrome that baked: 'drift', said quietly; more than 0.5% is a city that changed)
  const off = (a, b) => (a == null ? 0 : Math.abs(a - b) / Math.max(1, a));
  // (on the baked gameplay data no pieces are built to drop - world.gameData: src/osm/index.js - so only the props count)
  const d = Math.max(world.gameData ? 0 : off(fp.adds, adds), off(fp.knockRecs, KNOCK.recs.length));
  SX.drift = d > 0; SX.stale = d > 0.005;
  if (SX.drift && !SX.stale) console.info(`[stream] ${man.tier}: the live build differs from the bake by ${(d * 100).toFixed(2)}% (another JS engine's maths): fine`);
  if (SX.stale) console.warn(`[stream] the ${man.tier} bake is stale: ${fp.adds} pieces / ${fp.knockRecs} knockable props baked, the live build made ${adds} / ${KNOCK.recs.length} - re-run tools/bake/bake_world.mjs`);
  // the live ground meshes: their materials (the decals' polygon offsets, the vertex-coloured walls) are what the baked
  // ground draws with; their geometry goes (the bake has it)
  // the backdrop skyline (src/osm/buildings.js) is in the bake's struct layer too (manifest.backdrop): its live copy goes
  if (man.backdrop) { const bd = scene.getObjectByName('osm-backdrop-buildings'); if (bd) { bd.traverse(o => o.geometry?.dispose()); scene.remove(bd); } if (world.buildings?.backdrop) world.buildings.backdrop = null; }   // (and the world's reference to it: ~18 MB of vertices kept alive for nothing on phones, 2026-10-18)
  const ground = scene.getObjectByName('ground'), gmat = new Map();
  if (ground) for (const m of [...ground.children]) { if (!m.isMesh) continue; gmat.set(m.userData.groundKey, m.material); m.geometry.dispose(); ground.remove(m); }
  // (the ground's own material map - src/osm/ground.js attachGround: the same objects; the only source on the baked
  //  gameplay data, which makes no local ground meshes)
  for (const [k, m] of Object.entries(world.G?.materials || {})) if (!gmat.has(k)) gmat.set(k, m);
  const own = streamMaterials();                      // (V: / S: - the bake's merged colours and shadow proxies: src/stream/vmat.js)
  const material = ref => {
    const v = own(ref); if (v) return v;
    const [k, key] = [ref.slice(0, 1), ref.slice(2)];
    const m = k === 'G' ? gmat.get(key) : world.M[key];
    if (!m) throw new Error(`[stream] no material for ${ref}`);
    return m;
  };
  const q = /[?&]stream=(\w+)/.exec(location.search)?.[1];
  const preset = /[?&]preset=(low|medium|high|ultra)\b/.exec(location.search)?.[1] || loadGraphics(undefined, globalThis, { touch: TOUCH, lite: LITE }).preset;
  const desktopProfile = preset === 'low' ? 'desktopLow' : preset === 'medium' ? 'desktopMedium' : 'desktop';
  const profile = PROFILES[q] || PROFILES[LITE ? 'lite' : TOUCH ? 'touch' : desktopProfile];
  const S = new CityStreamer({ manifest: man, base, scene, material, profile, renderer });
  SX.streamer = S; S.stale = !!SX.stale; S.drift = !!SX.drift;
  // (the memory budget, src/budget.js: when a model is refused on the total, the cells kept hidden behind the camera go
  //  first - twice the shortfall and a little more, since a cell's byte count is not the budget's estimate of it)
  S.scope.defer(budget.onPressure(needMB => S.shed(needMB * 2 + 8)));
  // the knockable props' ranges, then the persistent layers, then the cells around the spawn
  if (man.knock) {
    const k = bindKnock(KNOCK, S, await fetchRetry(bust(base + man.knock.json)).then(r => { if (!r.ok) throw new Error(`knock.json: HTTP ${r.status}`); return r.json(); }));
    console.info(`[stream] knockable props: ${k.bound} bound to baked cells (${k.missed} not matched), ${k.slots} slot meshes`);
    if (k.missed) console.warn(`[stream] ${k.missed} knockable props did not match the bake (stale bake?): they stay standing`);
  }
  await S.loadPersistent();
  // City Hall and King George V: their shadow casters as one shadow-only proxy each (the clock hands still cast)
  const still = o => /^Clock|Flag/i.test(o.name) || /^Clock/i.test(o.parent?.name || '') || /flag/i.test(o.material?.name || '');
  for (const n of ['CityHall', 'KingGeorgeV']) S.mergeStaticByMaterial(scene.getObjectByName(n), still);
  for (const n of ['CityHall', 'KingGeorgeV']) S.proxyShadowsOf(scene.getObjectByName(n), o => /^Clock|Flag/i.test(o.name) || /^Clock/i.test(o.parent?.name || '') || /flag/i.test(o.material?.name || ''));
  // (their vertex copies go once uploaded, as the rest of the static city's do: they are the asset's own meshes, used
  //  once - src/main.js freeStaticGeometry leaves the asset cache's models alone, so it kept these ~7 MB. 2026-10-19)
  if (!/[?&]keepgeo\b/.test(location.search)) for (const n of ['CityHall', 'KingGeorgeV']) scene.getObjectByName(n)?.traverse(o => {
    if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || o.isBatchedMesh) return;
    const g = o.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); if (!g.boundingBox) g.computeBoundingBox();
    for (const at of Object.values(g.attributes)) if (at.array && !at.isInterleavedBufferAttribute) at.onUpload(dropArray);
    if (g.index?.array) g.index.onUpload(dropArray);
  });
  await S.prime(world.spawn.x, world.spawn.z);
  S.warm(world.spawn.x, world.spawn.z);              // (every streamed material's programs built on the loading screen)
  // world.focus(x, z) is called every frame with the camera (src/main.js): the streamer rides on it
  const focus0 = world.focus;
  world.focus = (x, z, force = false) => { S.focus(x, z, force); focus0(x, z, force); };
  world.stream = S;
  if (typeof window !== 'undefined') window.__stream = S;   // (debug: __stream.info(), tools/bake/*.mjs)
  const i = S.info();
  console.info(`[stream] ${man.tier}: ${i.live}/${i.cells} cells resident (${i.residentMB} MB) + struct ${i.structMB} MB + far ${i.hlodMB} MB; ${SX.drop?.dropped || 0} live pieces dropped`);
}
