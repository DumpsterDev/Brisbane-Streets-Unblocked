// World streaming (docs/PERF_ROADMAP.md steps 5-7): which way the static city gets onto the GPU this visit.
//   live   the city is built and merged on the device and every piece stays resident (as it always was)
//   baked  the city's gameplay data is still built here (collision, road graph, spawns, knockable props ... everything
//          main.js reads), but its static render geometry comes from the offline bake (tools/bake/bake_world.mjs:
//          assets/world/<tier>/), streamed around the camera in cells with a far HLOD ring (src/stream/streamer.js)
//   bake   (tools only) the live build, captured for the bake: the page stops right after the city is built
// URL: ?baked=1 forces baked (if this tier has a bake), ?baked=0 forces live, ?bake=1 is the bake capture.
// Default: baked on every device when the tier's manifest loads (desktops since the desktop parity pass, 2026-10-10:
// the d100 bake - tools/perf/results/desktop-2026-10-10.md); a desktop whose manifest fails builds the city live.
import { TOUCH, LITE, DETAIL } from '../device.js';

const q = typeof location !== 'undefined' ? location.search || '' : '';
const flag = n => { const m = new RegExp(`[?&]${n}=([01])\\b`).exec(q); return m ? m[1] === '1' : null; };

/** the bake tier this device's build matches: decor and ground plant by DETAIL.foliage (src/device.js), so a bake is only
 *  valid for the foliage level it was made at (the knockable props are matched by their order) */
export const TIER = `d${Math.round(DETAIL.foliage * 100)}`;
const PHONE_DEFAULT = true;    // (verified 2026-10-08: tools/bake/compare_shots.mjs, tools/test_stream.mjs, tools/bake/drive_probe.mjs)
const DESKTOP_DEFAULT = true;  // (verified 2026-10-10: tools/perf/desktop_bench.mjs, tools/bake/compare_shots.mjs at desktop view)
export const WANT = flag('bake') ? 'bake' : flag('baked') === true ? 'baked' : flag('baked') === false ? 'live' : (TOUCH || LITE) ? (PHONE_DEFAULT ? 'baked' : 'live') : DESKTOP_DEFAULT ? 'baked' : 'live';
export const FORCED = flag('baked') !== null || flag('bake') !== null;
export const BASE = 'assets/world/';
// (written out in full: tools/build_release.mjs finds the bakes it ships by this pattern, then every file a manifest names)
export const manifestUrl = (tier = TIER) => `assets/world/${tier}/manifest.json`;
