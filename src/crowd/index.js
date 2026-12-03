// The three-level crowd (phones; ?crowd=0 / 1 forces it either way):
//   NEAR (~0-40 m from the camera, with hysteresis - src/crowd/lod.js): the person's own rig, exactly as without the
//        crowd (src/people.js Human: skeleton, mixer, cloth shader, gestures, the phone at the ear, the glance)
//   MID  (~40-120 m): no rig - the GPU crowd's mid mesh, posed in the vertex shader from the rig's own baked clips
//        (src/crowd/render.js, tools/bake_crowd.mjs); everyone in it is one draw
//   FAR  (~120 m+): the same with the far mesh (~a third of the triangles), one more draw
// Anyone who matters stays NEAR wherever they are (lod.js rigBusy / pedImportant, or the owner's own test): fighting,
// down or ragdolled, getting up, wading, talking, a persistent / mission NPC, sitting down or standing up, scared near
// you, in a gesture or on the phone - and anyone something asked for the rig of (people.js glb getter) for a few seconds.
// The owners keep everything else: positions, paths, the simulation LOD (src/osm/peds.js, src/simlod.js), visibility
// (root.visible: their show lines and main.js cullPeople's frustum test). This only changes how each one is drawn.
// Moving between levels: a rig handed over goes to a pool of spare rigs (src/crowd/pool.js), the next person coming near
// takes it re-dressed - posed on the clip at the point the crowd had reached, so the swap at ~40 m keeps the stride; a
// new rig is built only when the pool is empty (one a frame, within the rig budget: src/population.js).
// Everyone's blob shadow - rig or crowd - is one instanced draw too.
//   const crowd = createCrowd({ scene, asset, allowRig })
//   crowd.source(name, list(), { human(e), important(e, d) })   (peds, locals...)
//   crowd.present(dt, camera)   once a frame, after main.js cullPeople, before the render
//   crowd.stats() / crowd.pool / crowd.setOn(false)
import { Human, freeRig, crowdClipDur } from '../people.js';
import { A } from '../assets.js';
import { crowdLookParams } from '../clothes.js';
import { createCrowdRenderer, loadCrowdAsset, FADE_STEPS, FADE_UNIT, FADE_LOD } from './render.js';
import { createRigPool } from './pool.js';
import { NEAR, MID, FAR, CROWDLOD, lodState, crowdTier, rigBusy, pedImportant } from './lod.js';
import { GROUP, BONES, CLIPS } from './format.js';
export { pedImportant, CROWDLOD };

/** the bake (assets/crowd), if it fits the rig that loaded (H: src/assets.js A.human): the same bones in the same order,
 *  every baked clip there with the same length -> { desc, bin } or null (then the crowd is off: everyone has a rig) */
export async function crowdAssetFor(H, url) {
  if (!H?.scene || !H.clips) return null;
  const asset = await loadCrowdAsset(url);
  if (!asset) return null;
  const body = H.scene.getObjectByName('BodyMerged');
  const bones = body?.skeleton?.bones?.map(b => b.name) || [];
  if (bones.join() !== BONES.join() || (asset.desc.bones || []).join() !== BONES.join()) return null;
  for (const [name, c] of Object.entries(asset.desc.anim?.clips || {})) if (!H.clips[name] || Math.abs(H.clips[name].duration - c.dur) > 1e-3) return null;
  if (Object.keys(CLIPS).some(n => !asset.desc.anim?.clips?.[n])) return null;
  return asset;
}

const SKIRTS = (1 << GROUP.skirt_knee) | (1 << GROUP.skirt_mini);
const lookScale = look => (look.height ?? 1) * (look.thin ? 0.97 : 1) * (look.female && A.human?.hasF ? 0.95 : 1);
// per frame: rigs handed to the pool, taken from it, built new (spread: a crowd stepping into the ring at once doesn't
// make one long frame)
const PER_FRAME = { toCrowd: 6, fromPool: 4, build: 1 };

export function createCrowd({ scene, asset, allowRig = () => true, spare = 4, o = CROWDLOD }) {
  const R = createCrowdRenderer({ asset });
  scene.add(R.group);
  const pool = createRigPool({ free: freeRig });
  const sources = [];
  const looks = new WeakMap();                  // look object -> its packed instance colours / mask / codes
  let clock = 0, on = true;
  const st = { forced: 0, forcedBy: {}, built: 0, toCrowd: 0, fromPool: 0, held: 0, near: 0, mid: 0, far: 0, waiting: 0 };
  Human.crowdOn = true;
  // something asked a crowd person for the rig (the glb getter): one at once, and kept NEAR a while
  Human.crowdWake = h => {
    if (!h.crowd) return;
    const s = h._cl || (h._cl = lodState(MID));
    if (!h.fromCrowd(pool, true)) return;
    s.tier = NEAR; s.t = 0; s.hold = clock + 3;
    st.forced++;
    if (st.forced <= 40) {                       // (where from: the first few, for tuning - __game.crowd.stats().forcedBy)
      const line = (new Error().stack || '').split('\n').find(l => /\.js/.test(l) && !/people\.js|crowd\/index\.js/.test(l)) || '?';
      const k = (/([\w./-]+\.js):(\d+)/.exec(line) || [])[0] || line.trim().slice(0, 60);
      st.forcedBy[k] = (st.forcedBy[k] || 0) + 1;
    }
  };
  function params(look) {
    let P = looks.get(look);
    if (!P) {
      const L = crowdLookParams(look, GROUP), c = L.colours;
      // [skin, shirt, c2, sleeves | pants, lower, shoes, hair | hat, hood, pack, -]: render.js iCol0-2
      P = { mask: L.mask, codes: L.codes, c: [c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[9], c[11], c[12], c[13], 0] };
      looks.set(look, P);
    }
    return P;
  }
  function draw(h, lod) {
    // (h.crowdLook: the owner's own crowd version of the look, when its rig wears more than the look says - an eshay's
    //  cap is his kit's: src/eshay_kit.js crowdLookOf)
    const C = h.crowd, P = params(h.crowdLook || h.look), p = h.root.position, s = h.body.scale.y || 1, rs = h._rs || [1, 1, 1];
    let mask = P.mask, codes = P.codes;
    if (C.clip === 'Sit') { mask &= ~SKIRTS; codes &= ~(4 << 9); }       // (seated: the skirt is the painted lap, as the rig)
    const fd = h.fade < 1;
    if (fd) mask += Math.round((1 - h.fade) * FADE_STEPS) * FADE_UNIT;   // (fading: the share not drawn, above the pieces' bits - render.js FADE_SHIFT; in the fading people's own draw)
    const fB = C.wB > 0 && C.clipB ? R.frame(C.clipB, C.phaseB) : 0;
    R.add((lod === FAR ? 1 : 0) + (fd ? FADE_LOD : 0), p.x, p.y, p.z, h.root.rotation.y, s * rs[0], s * rs[1], s * rs[2], mask, R.frame(C.clip, C.phase), fB, C.wB, codes, P.c);
  }
  const extras = [];                             // others' people, drawn in this draw with no Human behind them (src/rail/riders.js: the people on the trains): fn(api, dt, camera) in present
  const want = [], order = [];                   // crowd people who should have their rig: [h, d, important] triples; their order, nearest first
  let trimT = 1;
  const api = {
    renderer: R, pool, o,
    get on() { return on; },
    /** a list of people to draw (name: stats; list(): the entities; human(e): their Human; important(e, d): stays NEAR) */
    source(name, list, opts = {}) { sources.push({ name, list, human: opts.human || (e => e.h), important: opts.important || null, allowNear: opts.allowNear || null, on: true }); return api; },   // (allowNear(e, d, h): false keeps someone near in the crowd - a source's own cap on its rigs, src/multiplayer/perf.js; the solo sources have none)
    /** add (remove): a function called in present that draws people of its own with person() */
    extra(fn, remove = false) { const i = extras.indexOf(fn); if (remove) { if (i >= 0) extras.splice(i, 1); } else if (i < 0) extras.push(fn); },
    /** one person of an extra's: lod 0 mid / 1 far; a look (its height and build as Human._shape); a clip and its phase; coming from another clip (clipB at phaseB, weight wB) */
    person(lod, x, y, z, heading, look, clip, phase, clipB = null, phaseB = 0, wB = 0) {
      const P = params(look);
      let mask = P.mask, codes = P.codes;
      if (clip === 'Sit') { mask &= ~SKIRTS; codes &= ~(4 << 9); }
      const s = lookScale(look), b = look.thin ? 0.9 : look.build === 'slim' ? 0.94 : look.build === 'heavy' ? (look.female ? 1.1 : 1.13) : 1, d = look.thin ? 0.9 : look.build === 'slim' ? 0.95 : look.build === 'heavy' ? (look.female ? 1.13 : 1.16) : 1;
      R.add(lod, x, y, z, heading, s * b, s, s * d, mask, R.frame(clip, phase), wB > 0 && clipB ? R.frame(clipB, phaseB) : 0, wB > 0 && clipB ? wB : 0, codes, P.c);
    },
    /** one source's people all on their rigs (false) or the crowd's again (true): A/B per kind (tools/perf variants) */
    sourceOn(name, v) { for (const S of sources) if (S.name === name) S.on = !!v; },
    /** once a frame after the culling (root.visible is final), before the render */
    present(dt, camera) {
      clock += dt;
      const cx = camera.position.x, cz = camera.position.z;
      R.begin();
      want.length = 0;
      let toC = PER_FRAME.toCrowd, near = 0, mid = 0, far = 0;
      for (const S of sources) {
        let L; try { L = S.list(); } catch { L = null; }
        if (!L) continue;
        for (const e of L) {
          const h = S.human(e);
          if (!h || h.disposed || h.asleep || !h.root) continue;
          const s = h._cl || (h._cl = lodState(h.crowd ? MID : NEAR));
          const p = h.root.position, dx = p.x - cx, dz = p.z - cz, d = Math.sqrt(dx * dx + dz * dz);
          const imp = !on || !S.on || s.hold > clock || rigBusy(h) || (S.important ? S.important(e, d, h) : false);
          let tier = crowdTier(s, d, dt, o, imp);
          if (tier === NEAR && S.allowNear && !imp && !S.allowNear(e, d, h)) { s.tier = tier = d > o.farIn ? FAR : MID; s.t = 0; }   // (past the source's own cap: drawn by the crowd however near)
          if (tier === NEAR) { if (h.crowd) want.push(h, d, imp); }
          else if (!h.crowd && toC > 0 && h.toCrowd(pool)) toC--;
          if (h.blob) {
            if (h.blob.visible) h.blob.visible = false;                    // (everyone's blob: one instanced draw)
            if (h.root.visible && !(h.fade < 0.3)) R.blob(p.x, p.y + h.blob.position.y, p.z);   // (a rider's root is up at the seat: the blob's own offset; none under a body mostly faded - src/people.js setFade)
          } else if (h.crowd && h.root.visible && !(h.fade < 0.3)) R.blob(p.x, p.y + 0.02, p.z);   // (a shadow-casting rig - an eshay - drawn by the crowd: a blob)
          if (!h.root.visible) continue;
          if (h.crowd) { draw(h, tier); if (tier === FAR) far++; else mid++; }
          else near++;
        }
      }
      for (const fn of extras) fn(api, dt, camera.position);
      // rigs back on, nearest first: spares from the pool, then (pool empty) a new one a frame within the rig budget
      let fromP = PER_FRAME.fromPool, build = PER_FRAME.build, waiting = 0;
      order.length = 0;
      for (let i = 0; i < want.length; i += 3) order.push(i);
      order.sort((a, b) => want[a + 1] - want[b + 1]);
      for (const i of order) {
        const h = want[i], imp = want[i + 2];
        // (costly: the owner's hook builds something on the rig - an eshay's kit, ~5-9 ms - so it counts as a build: one
        //  a frame, a spare rig from the pool if there is one)
        const costly = !!h.crowdCost?.();
        if (!costly && fromP > 0 && pool.size && h.fromCrowd(pool, false)) { fromP--; st.fromPool++; continue; }
        if (build > 0 && (imp || (costly && pool.has(h.shadows)) || allowRig())) {
          if (h.fromCrowd(pool, true)) { build--; st.built++; continue; }
        }
        waiting++;
      }
      // (spares go one a second past spare: rigs freed and built again at every turn of a street - or a teleport -
      //  are garbage a phone's JS engine is slow to collect; the rig budget can always take spares back, src/population.js)
      if ((trimT -= dt) <= 0) { trimT = 1; pool.trim(spare); }
      R.end();
      st.near = near; st.mid = mid; st.far = far; st.waiting = waiting;
    },
    warm(v) { R.warm(v); },
    /** off: everyone gets their rig back over the next frames (A/B); on again: the crowd takes them as before */
    setOn(v) { on = !!v; },
    stats() {
      return { on, near: st.near, mid: st.mid, far: st.far, waiting: st.waiting, inCrowd: Human.crowdN, rigs: Human.live, pool: pool.size,
        draws: { mid: R.stats.mid, far: R.stats.far, blobs: R.stats.blobs }, toCrowd: Human.toCrowdN, fromCrowd: Human.fromCrowdN,
        built: st.built, fromPool: st.fromPool, forced: st.forced, forcedBy: { ...st.forcedBy }, poolStats: { ...pool.stats } };
    },
    dispose() { Human.crowdWake = null; Human.crowdOn = false; pool.clear(); R.dispose(); },
  };
  return api;
}
export { crowdClipDur };
