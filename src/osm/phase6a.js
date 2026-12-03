// Phase 6A wiring (src/osm/index.js calls these): shops, markets, empty-area fills.
//   before buildings:  const plan = await planPhase6A(W)        -> pass { shops: plan } to buildBuildings
//   after buildings:   const P6 = buildPhase6A({ W, scene, M, col, decor: D.api, trees, BL, plan, placements })
//                      (before the instanced props: the fills' benches, bins and bike racks go through `placements`)
//   P6: { group, markets, updaters, stats, focus(x, z) }
// ?shops=0 turns all of it off (and puts the 8-row shopfront atlas back): the A/B for tools/perf.
import * as THREE from '../../vendor/three/three.module.js';
import { SHOPS_ON, loadShops, planShops, buildShops } from './shops.js';
import { buildMarkets, reserveMarketSigns, marketsLayout, marketsFromData } from './markets.js';
import { buildFills } from './fill.js';
import { kitReset, kitMaterial, kitState, kitRestore, KitBatch } from './shopkit.js';

export const PHASE6A_ON = SHOPS_ON;

export async function planPhase6A(W) {
  if (!SHOPS_ON) return null;
  const data = await loadShops();
  return data ? planShops(W, data) : planShops(W, { pois: [] });
}

export function buildPhase6A({ W, scene, M, col, decor, trees, BL, plan, placements }) {
  if (!SHOPS_ON || !plan) return null;
  const t0 = performance.now();
  kitReset();
  const marketSigns = reserveMarketSigns();
  const SH = buildShops({ W, plan, col, decor, spill: BL.shopSpill });
  const mat = kitMaterial();
  const MK = buildMarkets({ W, col, decor, signs: marketSigns, mat });
  const FL = buildFills({ W, col, decor, spill: BL.shopSpill, blank: BL.blankWalls, shops: SH, markets: MK, placements, trees });
  const group = new THREE.Group(); group.name = 'phase6a';
  SH.batch.flush(group, mat, { name: 'shops' });
  FL.batch.flush(group, mat, { name: 'fills' });
  // coffee carts and food trucks: out from 7 am to 9 pm
  const trucks = new THREE.Group(); trucks.name = 'phase6a-trucks';
  FL.trucks.flush(trucks, mat, { name: 'trucks' });
  const stats = { ms: Math.round(performance.now() - t0), shops: { placed: SH.placed, signs: SH.signs, ...SH.stats }, plan: { pois: plan.pois, snapped: plan.placed, dropped: plan.dropped },
    markets: MK.stats, fills: FL.stats, tris: SH.batch.tris + FL.batch.tris + FL.trucks.tris };
  const out = phase6aRuntime({ scene, M, mat, group, trucks, MK, stats, shops: SH, fills: FL, plan });
  // (the bake: src/stream/gamedata.js phase6aData)
  if (KitBatch.capture) out._data = { kit: kitState(), marketSigns, dumps: { shops: SH.batch.dumped || [], fills: FL.batch.dumped || [], trucks: FL.trucks.dumped || [] } };
  return out;
}
/** the world.phase6a object around its parts (buildPhase6A, phase6aFromData): the group in the scene, the night glow,
 *  the trucks' hours, the markets' clock */
function phase6aRuntime({ scene, M, mat, group, trucks, MK, stats, shops, fills, plan }) {
  group.add(trucks);
  for (const m of MK.list) if (m.group) group.add(m.group);
  scene.add(group);
  group.updateMatrixWorld(true);
  // (none of it ever moves - only shown and hidden: its groups' matrices stay as composed, so src/main.js
  //  freeStaticGeometry counts the meshes static and drops their vertex copies once uploaded, ~10 MB. 2026-10-19)
  group.traverse(o => { if (o.matrixAutoUpdate) { o.updateMatrix(); o.matrixAutoUpdate = false; } });
  let hourFn = null;
  const updaters = [
    () => {                                                          // signs, ATM screens, hatches and bulbs glow after dark
      const lit = M.lampGlow ? Math.max(0, Math.min(1, M.lampGlow.emissiveIntensity - 0.2)) : 0;
      mat.emissiveIntensity = 0.04 + lit * 0.95;
      if (hourFn) { const h = hourFn(); trucks.visible = h >= 7 && h < 21; }
    },
    (t, dt) => MK.update(t, dt),
  ];
  return {
    group, markets: MK, updaters, stats, shops, fills, plan, mat,
    focus(x, z) { MK.focus(x, z); },
    /** main.js: { scene, col, peds, Human, crowdLook, crowdCtx, gameMinutes() } */
    attach(env) { hourFn = () => (env.gameMinutes() / 60) % 24; MK.attach(env); },
  };
}

/** the bake's side (src/stream/gamedata.js): Phase 6A as data - the atlas's signs, the merged shop / fill / truck pieces,
 *  where the markets went, and what the game reads (the shop plan, the dressing's items) */
export function phase6aData(P6) {
  if (!P6) return null;
  const sh = P6.shops, fl = P6.fills, pl = P6.plan;
  const { dumps, ...rest } = P6._data;            // (the merged pieces: their own section, phase6aGeometry - its buffer goes once they're on the GPU)
  return { ...rest, markets: marketsLayout(P6.markets), stats: P6.stats,
    shops: { signs: sh.signs, stats: sh.stats, items: sh.items, placed: sh.placed },
    fills: { items: fl.items, stats: fl.stats, before: fl.before },
    plan: { list: pl.list, placed: pl.placed, dropped: pl.dropped, frontEdges: pl.frontEdges, pois: pl.pois } };
}
/** the merged shop / fill / truck pieces (a section of their own: src/osm/index.js) */
export function phase6aGeometry(P6) { return P6 ? P6._data.dumps : null; }
/** the phone's side: the same group, materials, markets and updaters from that data (dumps: phase6aGeometry's) */
export function phase6aFromData(d, { scene, M, dumps }) {
  if (!d) return null;
  kitReset(); kitRestore(d.kit);
  const mat = kitMaterial();
  const MK = marketsFromData(d.markets, { signs: d.marketSigns, mat });
  const group = new THREE.Group(); group.name = 'phase6a';
  KitBatch.fromDump(dumps.shops, group, mat, { name: 'shops' });
  KitBatch.fromDump(dumps.fills, group, mat, { name: 'fills' });
  const trucks = new THREE.Group(); trucks.name = 'phase6a-trucks';
  KitBatch.fromDump(dumps.trucks, trucks, mat, { name: 'trucks' });
  return phase6aRuntime({ scene, M, mat, group, trucks, MK, stats: d.stats, shops: d.shops, fills: d.fills, plan: d.plan });
}
