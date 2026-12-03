// Builds the playable real-Brisbane city (CBD + South Bank) from OpenStreetMap data and returns the `world` object
// main.js drives. Integration owner. Order matters:
//   materials -> ground (needs textured M) -> road network (uses the ground's bridge decks) -> decor (needs RN signal
//   heads; tells buildings which OSM outlines it models itself) -> buildings -> instanced props -> City Hall glb ->
//   one Batcher flush.
import * as THREE from '../../vendor/three/three.module.js';
import { makeMaterials, materialsReady, Batcher } from '../kit.js';
import { Collision } from '../physics.js';
import { instanceProps } from '../propinst.js';
import { A } from '../assets.js';
import * as P from '../props.js';
import { buildGround, densifyStoryBridge, groundData, groundFromData } from './ground.js';
import { buildSurfEdge } from './surfedge.js';
import { buildLandmarks } from './landmarks.js';
import { buildRoadNet, roadNetData, roadNetFromData } from './roadnet.js';
import { buildDecor, makeLensUpdater, setupBusStopLenses, isBusLens, decorData, decorFromData, DecorGrid, railClearTest } from './decor.js';
import { buildBuildings, buildingMaterials } from './buildings.js';
import { loadLooks } from './looks.js';
import { buildExtras, extrasScene } from './extras.js';
import { buildDecks, attachDecks, decksData } from './decks.js';
import { buildBoundary, fenceData, fenceFromData } from './boundary.js';
import { pointInRing, cityHallSolid, valleyInPlay } from './data.js';
import { veloRampFloors } from './veloramp.js';
import { cityHallModelPolys } from './cityhall_solid.js';
import { KING_GEORGE_SQUARE as KGS } from '../blocks/king_george_square.js';
import { planPhase6A, buildPhase6A, phase6aData, phase6aGeometry, phase6aFromData } from './phase6a.js';
import { KitBatch } from './shopkit.js';
import { KNOCK, KnockRec, KINDS as KNOCK_KINDS } from '../knock.js';
import { CollisionPoly } from '../physics.js';
import { streamCity } from '../stream/hook.js';
import { GameDataReader, GameDataWriter, surfDelta } from '../stream/gamedata.js';   // (the baked gameplay data: src/stream/gamedata.js)
import { externalsOf } from '../stream/gamegraph.js';
import { LITE } from '../device.js';                  // (iPhones: a breather before the heaviest phases, below)   // [stream] the offline-baked, streamed static city (src/stream/hook.js)

const now = () => performance.now();
// OSM way id -> name, for heritage buildings the extract leaves unnamed (see data/reference/08b_anzac_square_309)
const NAME_FIX = { 26253134: 'Central Station' };
// Yield so the Start button can repaint its progress text. A hidden tab throttles timers hard (up to 1/min), so there we
// yield through a MessageChannel instead (not throttled).
const frameYield = () => new Promise(r => {
  if (typeof document !== 'undefined' && !document.hidden) requestAnimationFrame(() => setTimeout(r, 0));
  else { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); }
});

/**
 * @param scene THREE.Scene, @param renderer WebGLRenderer, @param W world from loadWorld()
 * @param opts { progress(label) } called before each phase (the Start button shows it)
 * @returns world { M, col, B, W, RN, G, decor, spawns, updaters, update(t, dt), lensSets, propGlow, extraObjects,
 *   wheelRim, cityHall, cityHallSlot, spawn {x, z, heading}, lagoonRing, landmarks, buskers, clockHands, timings, stats }
 */
export async function buildOSMCity(scene, renderer, W, opts = {}) {
  const progress = opts.progress || (() => {});
  const timings = {};
  let t = now();
  const lap = k => { const n = now(); timings[k] = Math.round(n - t); t = n; };
  // (iPhones, 2026-10-18: breathe = ms of real idle first - Safari's collector took the previous phases' leftovers only
  //  after ~1 s idle, never inside the build; without it they piled up into the load's memory peak. src/main.js loadStep)
  const phase = async (label, breathe = 0) => {
    progress(label); await frameYield();
    if (LITE && breathe > 0) for (let w = 0; w < breathe; w += 100) await new Promise(r => setTimeout(r, 100));
    t = now();
  };

  await phase('Painting the pavers…');
  const M = makeMaterials(renderer);
  // Wait for the photo textures (avoids pop-in). Capped: a hidden tab defers image decode until it is shown, and the
  // images swap into the same texture objects whenever they arrive, so building on without them is safe.
  await Promise.race([materialsReady(), new Promise(r => setTimeout(r, 8000))]);
  lap('materials');
  const SX = await streamCity();                    // [stream] live / baked / bake (src/stream/mode.js)
  const B = SX.batcher(new Batcher());              // [stream] (baked: the merged geometry comes from the bake)
  const col = new Collision();
  P.LAMPS.length = 0;
  P.PLACE.fn = null;

  await phase('Laying the streets…');
  densifyStoryBridge(W);                            // the Story Bridge deck follows its real 30 m profile (ground.js)
  // [gamedata] the builders the baked gameplay data covers are not run (src/stream/gamedata.js): their results and side
  // effects come from the file, read against this W. The bake captures them here (cap).
  const GD = SX.gameData ? new GameDataReader(SX.gameData, W) : null;
  SX.gameData = null;                               // (the bytes: read once)
  const cap = SX.mode === 'bake' ? new GameDataWriter(externalsOf(W)) : null;
  const surf0 = cap ? W.surf.slice() : null;
  // (adds: the merged pieces a builder hands the Batcher - the baked city's fingerprint counts them: src/stream/hook.js)
  const adds = () => { let n = 0; if (B.map) for (const l of B.map.values()) n += l.length; return n; }, a0 = cap ? adds() : 0;
  const gD = GD && GD.has('ground') ? GD.take('ground') : null;
  const G = gD ? groundFromData(gD, W, scene, M) : buildGround(W, scene, M, B);
  if (gD && SX.drop) SX.drop.dropped += gD.adds;
  if (cap) cap.add('ground', { ...groundData(G, W, surfDelta(surf0, W.surf)), adds: adds() - a0 });
  W.openWater = G.openWater;                        // the river where no deck is drawn (src/ragdoll.js: falling in off a bridge)
  W.onDrawnDeck = G.onDrawnDeck;                    // (a swimmer climbs out onto the bank, never up onto a deck)
  // Story Bridge trusses and piers, the river bridges (landmarks.js): merged geometry only (the bake has it)
  const lmD = GD && GD.has('landmarks') ? GD.take('landmarks') : null, a1 = cap ? adds() : 0;
  if (lmD) { if (SX.drop) SX.drop.dropped += lmD.adds; } else buildLandmarks(W, M, B, G);
  if (cap) cap.add('landmarks', { adds: adds() - a1 });
  lap('ground');

  await phase('Timing the traffic lights…', 1000);
  const rD = GD && GD.has('roadnet') ? GD.take('roadnet') : null;
  const RN = rD ? roadNetFromData(rD, W, G) : buildRoadNet(W, { ground: G });
  if (cap) cap.add('roadnet', roadNetData(RN));
  lap('roadnet');

  await phase('Planting trees and street furniture…', 1000);
  // [gamedata] 'city': decor -> buildings -> extras -> Phase 6A -> props -> City Hall -> decks -> the fence, as one section
  // (decor's api - used by Phase 6A as it builds - closes over decor's whole build; the collision world, the knockable
  // props and the lamps are shared by all of them): taken whole from the data, or built live and captured at the end
  const cD = GD && GD.has('city') ? GD.take('city', { classes: CITY_CLASSES }) : null;
  const surfR = cap ? W.surf.slice() : null, a2 = cap ? adds() : 0;
  if (cap) KitBatch.capture = true;                 // (Phase 6A's merged pieces: phase6aData)
  let placements = {};
  const place = A.props ? (name, x, y, z, ry, meta) => { (placements[name] ||= []).push({ x, y, z, ry, meta }); } : null;
  // buildings OpenStreetMap doesn't have yet (Queen's Wharf ...): fetched here so decor keeps the street furniture out
  // of their footprints (they are not in the surface raster); added to W.buildings below
  const extraB = await fetch(new URL('../../data/extra_buildings.json', import.meta.url)).then(r => (r.ok ? r.json() : null)).catch(() => null);
  W._extraFootprints = ((extraB && extraB.buildings) || []).map(b => b.poly).filter(Boolean);
  if (cD) cityStateFromData(cD, W, col, 'pre');     // (the collision world, the knockable props, the lamps; the raster as the builders left it)
  // (the line's clearance, data/overrides/rail_clear.json - tools/rail/build_rail.mjs: no tree's crown in a train, 2026-11-08: decor's plant)
  if (!cD) { const rc = await fetch(new URL('../../data/overrides/rail_clear.json', import.meta.url)).then(r => (r.ok ? r.json() : null)).catch(() => null); if (rc?.segs) W._railClear = railClearTest(rc.segs); }
  const D = cD ? decorFromData(cD.decor, W, scene, M) : buildDecor(W, RN, scene, M, B, col, place);
  if (cD) placements = cD.placements;
  lap('decor');

  // OSM gaps checked against the Street View references: outlines that are unnamed in the data but are heritage
  // landmarks (buildings.js styles them from the name).
  // Untagged heights default to 12 m in build_world.py, which turns tiny huts (kiosks, lift and service sheds in the
  // parks) into brick towers: under 60 m2 -> one storey, under 150 m2 -> two.
  for (const b of W.buildings) {
    const fix = NAME_FIX[b.id]; if (fix && !b.name) b.name = fix;
    if (b.h === 12 && !b.levels && !b.part && b.poly && b.poly[0]) {
      const r = b.poly[0]; let a = 0;
      for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
      a = Math.abs(a) / 2;
      if (a < 60) b.h = 4; else if (a < 150) b.h = 7.5;
    }
  }

  await phase('Raising the towers…', 1000);
  const looks = cD ? {} : await loadLooks();        // curated per-building facades (data/looks)
  // buildings OpenStreetMap doesn't have yet (Queen's Wharf ...): hand-made footprints with their own looks (extraB above)
  if (extraB) for (const b of extraB.buildings || []) { W.buildings.push(b); if (b.look) looks[b.id] = b.look; else if (b.lookOf && looks[b.lookOf]) looks[b.id] = looks[b.lookOf]; }   // (lookOf: a piece of a map building takes its look - tools/stations/make_data.py's over a tunnel mouth)
  const shopPlan = cD ? null : await planPhase6A(W);   // Phase 6A: the real shops on their walls (src/osm/shops.js)
  if (cD) buildingMaterials(M);                    // (buildBuildings' changes to the shared materials)
  const heroF = cD ? [] : await Promise.all((valleyInPlay(W) ? ['grey_block', 'queen_mall_west', 'valley_mall', 'queen_mall_east', 'king_george_square', 'stations', 'eagle_st', 'queens_wharf', 'skytower', 'brisbane_quarter', 'north_queen', 'soleil', 'infinity', 'central_plaza', 'felix', 'george_111', 'north_quarter', 'abian', 'admiralty', 'annexe', 'george_41', 'george_239', 'state_law', 'grosvenor', 'upper_house', 'adelaide_215', 'emirates'] : ['grey_block', 'queen_mall_west', 'queen_mall_east', 'king_george_square', 'stations', 'eagle_st', 'queens_wharf', 'skytower', 'brisbane_quarter', 'north_queen', 'soleil', 'infinity', 'central_plaza', 'felix', 'george_111', 'north_quarter', 'abian', 'admiralty', 'annexe', 'george_41', 'george_239', 'state_law', 'grosvenor', 'upper_house', 'adelaide_215', 'emirates']).map(n => fetch(new URL(`../../data/overrides/${n}.json`, import.meta.url)).then(r => (r.ok ? r.json() : null)).catch(() => null)));   // (buildings with their own detailed model: src/greyblock.js, docs/BLOCK_WORKFLOW.md)
  const heroAll = Object.assign({}, ...heroF.map(f => f?.hero || {})), heroSolids = heroF.flatMap(f => f?.solids || []);
  const BL = cD ? { ...cD.buildings, backdrop: null } : buildBuildings(W, scene, M, B, col, { hide: D.hideBuildings, looks, shops: shopPlan, hero: heroAll, heroSolids });
  lap('buildings');

  // landmarks no builder covers (Shrine of Remembrance + Eternal Flame, Anzac Square checkerboard): src/osm/extras.js
  const X = cD ? { ...cD.extras, ...extrasScene(scene, cD.extras.scene) } : buildExtras(W, scene, M, B, col);
  // Phase 6A (src/osm/phase6a.js): shop names and street dressing, the markets, the empty areas' fills. Before the
  // instanced props: the fills' benches, bins and bike racks go in with decor's (placements).
  const P6 = cD ? phase6aFromData(cD.phase6a, { scene, M, dumps: GD.take('shopgeo') }) : buildPhase6A({ W, scene, M, col, decor: D.api, trees: D._debug?.trees || [], BL, plan: shopPlan, placements });
  // (the live build's planting only, src/osm/ground.js elevDeckLow: decor's AND the Phase 6A fills' street trees -
  //  map faults f0050/f0051, a fill palm and fig planted under the Riverside Expressway, crowns through its deck)
  delete W._elevDeckLow; delete W._railClear;
  if (cap) KitBatch.capture = false;
  lap('extras');

  await phase('Lighting the signals…');
  let lensSets = [], propGlow = [], propStream = () => {}, propStreams = [];
  if (A.props) {
    const res = instanceProps(scene, A.props, placements);   // streamed around the camera (see propinst.js)
    lensSets = res.lensSets; propGlow = res.glowMats; propStream = res.update; propStreams = res.streams || [];
    propGlow.push(...setupBusStopLenses(lensSets));        // every stop's real name + the shelter posters (lit at night)
  }
  const updaters = [...(G.updaters || []), ...(D.updaters || []), ...X.updaters, ...(P6?.updaters || [])];
  const signalLenses = lensSets.filter(L => !isBusLens(L));
  if (signalLenses.length) updaters.push(makeLensUpdater(signalLenses, RN));
  lap('props');

  // ---------------------------------------------------------------- Brisbane City Hall (Blender model) + King George V
  const clockHands = [], nightGlow = [];
  let hallPlaced = null;                            // (the model, once scene.add has taken it out of A.cityhall)
  const ch = W.cityhall, CH = D.cityHall || { x: ch.x, z: ch.z, ry: Math.atan2(ch.facing[0], ch.facing[1]), facing: ch.facing };
  if (A.cityhall) {
    const hall = hallPlaced = A.cityhall.getObjectByName('CityHall') || A.cityhall;
    hall.position.set(CH.x, 0.12, CH.z); hall.rotation.set(0, CH.ry, 0);
    scene.add(hall);
    hall.updateMatrixWorld(true);
    // Floodlit at night like the real one: warm light on the sandstone, lit windows and glowing clock dials.
    // main.js sets emissiveIntensity = lit * k (k below); the emissive follows each material's own texture.
    const GLOW = { Sandstone: [0xffc27a, 0.42], SandstoneDark: [0xffb866, 0.3], Render: [0xffc98a, 0.32], Granite: [0xffd2a0, 0.18],
      WindowGlass: [0xffd9a0, 0.7], ClockFace: [0xfff4dc, 1.1], CopperDome: [0x9fe0c0, 0.12], Copper: [0x9fe0c0, 0.12] };
    const seen = new Set();
    hall.traverse(o => {
      const m = o.isMesh && o.material, gl = m && GLOW[m.name];
      if (!gl || seen.has(m)) return;
      seen.add(m);
      m.emissive.setHex(gl[0]); if (m.map) m.emissiveMap = m.map; m.emissiveIntensity = 0; m.needsUpdate = true;
      nightGlow.push({ mat: m, k: gl[1] });
    });
    for (const face of ['N', 'E', 'S', 'W']) {
      const h = hall.getObjectByName('ClockHour_' + face), m = hall.getObjectByName('ClockMin_' + face);
      if (h && m) clockHands.push({ h, m, h0: h.rotation.z, m0: m.rotation.z });
    }
    const kg = A.cityhall.getObjectByName('KingGeorgeV');
    if (kg && CH.kgv) {
      kg.position.set(CH.kgv.x, 0.135, CH.kgv.z); kg.rotation.set(0, CH.kgv.ry, 0);
      // the bronze lions at their real spots, either side of the doors (tools/blocks/king_george_square: the block has their plinths)
      for (const [i, nm] of ['KGV_Lion_L', 'KGV_Lion_R'].entries()) { const l = kg.getObjectByName(nm); if (l) { l.position.x = KGS.lions[i].dx; l.position.z = KGS.lions[i].dz; } }
      // the Petrie Tableau's horse and rider, on its plinth (tools/blocks/king_george_square): the bronze statue's mesh again, smaller. One more draw call, no more memory.
      { let done = false;
        kg.traverse(o => { if (done || !o.isMesh || !/Bronze/.test(o.material?.name || '')) return; let p = o; while (p && p.name !== 'KingGeorgeV_Statue') p = p.parent; if (!p) return; done = true;
          const wrap = new THREE.Group(); wrap.name = 'PetrieHorse'; const c = o.clone(); o.parent.updateMatrix(); c.applyMatrix4(o.parent.matrix); wrap.add(c);    // (a compressed mesh has its scale on its node: keep it)
          // (its granite plinth's top is where it stands: the bronze also holds the plinth's plaques, lower down, which go inside the block's plinth)
          const g = o.parent.children.find(q => q.isMesh && /Granite/.test(q.material?.name || '')), bg = new THREE.Box3().setFromBufferAttribute(g.geometry.attributes.position).applyMatrix4(o.parent.matrix);
          wrap.updateMatrixWorld(true); const bb = new THREE.Box3().setFromObject(c), k = 0.62, cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
          c.position.x -= cx; c.position.z -= cz;
          wrap.scale.setScalar(k); wrap.position.set(KGS.petrie[0], 0.135 + KGS.petrie[2] - bg.max.y * k, KGS.petrie[1]); wrap.rotation.set(0, CH.kgv.ry + 1.57, 0);
          scene.add(wrap); }); }
      scene.add(kg);
      if (!cD) addChildColliders(col, kg);              // (the baked gameplay data has the collision world whole)
    }
  }
  // King George Square's block near (src/greyblock.js): its plinths stand in for the statues' granite; its rooms loaded: the model's bronze doors and its steps and plinth at the portico go, so you can see and walk in
  const kgsPlinths = [], kgsDoors = [];
  if (hallPlaced) {
    hallPlaced.traverse(o => { if (!o.isMesh) return; let p = o; while (p && !/^CityHall_Portico/.test(p.name)) p = p.parent; if (p && /Bronze|Granite/.test(o.material?.name || '')) kgsDoors.push(o); });
    A.cityhall.traverse?.(o => { if (o.isMesh && /KGV_|KingGeorge/.test(o.parent?.name || o.name) && /Granite/.test(o.material?.name || '')) kgsPlinths.push(o); });
    scene.getObjectByName('KingGeorgeV')?.traverse(o => { if (o.isMesh && /Granite/.test(o.material?.name || '') && !kgsPlinths.includes(o)) kgsPlinths.push(o); });
  }
  const kgsSwap = (outside, rooms) => { for (const o of kgsPlinths) o.visible = !outside; for (const o of kgsDoors) o.visible = !rooms; };
  // Solid building to its walls, except the portico (steps + colonnade; the model has no interior): data.js
  // cityHallSolid, the same outline the raster paints (map fault f0021: a 6 m band along the whole front let you into
  // the wings beside the portico)
  if (ch.poly && ch.facing && !cD) {
    const CS = cityHallSolid(ch);
    if (CS) { const o = col.addPoly(CS.ring, 92); if (o) o.cityHall = 1; }
    // ... and the model's own walls where they stand outside that outline (up to 1.4 m at its west end and along the
    // sides: you stood against the outline with your body in the wall and the camera saw inside - the City Hall report,
    // 2026-10-06), the columns and the bronze gates: solid as drawn
    // (map faults f0059 / f0060: this looked the model up under A.cityhall, which scene.add above had already emptied -
    //  no strips at all in the game, the model's walls stood up to 1.7 m outside the collider)
    if (CS && hallPlaced) {
      const hall = hallPlaced;
      for (const p of cityHallModelPolys(hall, CS, ch, pointInRing)) { const o = col.addPoly(p, 92); if (o) o.cityHall = 1; }
    }
  }

  // ---------------------------------------------------------------- flush the merged static geometry
  await phase('Merging the city…', 1000);
  const noShadow = new Set(['contact', 'line', 'yellowLine', 'redLane', 'greenLane', 'signs', 'grass', 'paver', 'kerb', 'kerbStone', 'asphalt', 'mall',
    'sand', 'lampGlow', 'frond', 'tactile', 'tactileYellow', 'dc_kgs', 'dc_grate', 'lagoon', 'mulch', 'clayPaver', 'aggregate', 'kgs']);
  SX.flush(B, scene, M, noShadow);                  // [stream] (live: B.flush(scene, M, noShadow) as before)
  lap('flush');

  // ---------------------------------------------------------------- ground patches: King George Square paving sits at 0.135
  const patches = [];
  let lagoonRing = null;
  for (const p of D.groundPatches || []) {
    if (!p.ring || p.ring.length < 3) continue;
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of p.ring) { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], z); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], z); }
    if (p.water) { lagoonRing = { ring: p.ring, bb, y: p.y, mask: p.mask || null }; continue; }
    patches.push({ ring: p.ring, bb, y: p.y });
  }
  if (patches.length && !W._groundYBase) {
    const base = W._groundYBase = W.groundY;
    W.groundY = (x, z) => {
      for (let i = 0; i < patches.length; i++) {
        const p = patches[i], b = p.bb;
        if (x > b[0] && x < b[2] && z > b[1] && z < b[3] && pointInRing(p.ring, x, z)) {
          const c = W.surfaceAt(x, z);
          if (c !== 6 && c !== 1) return p.y;
        }
      }
      return base(x, z);
    };
  }
  // Streets Beach lagoon (drawn by decor over the lawn): a 0.5 m cell mask when decor flood-filled it, else its ring
  const inLagoonRing = (x, z) => {
    if (!lagoonRing) return false;
    const b = lagoonRing.bb;
    if (!(x > b[0] && x < b[2] && z > b[1] && z < b[3])) return false;
    const Mk = lagoonRing.mask;
    if (Mk) { const i = Math.floor((x - Mk.x0) / Mk.cell), j = Math.floor((z - Mk.z0) / Mk.cell); return i >= 0 && j >= 0 && i < Mk.w && j < Mk.h && Mk.data[i + j * Mk.w] === 1; }
    return pointInRing(lagoonRing.ring, x, z);
  };
  // ...and it's water to the crowd (src/osm/data.js isWater: no footpath, spot or seat approach in it; src/osm/peds.js)
  if (lagoonRing) W.addWater?.('Streets Beach lagoon', inLagoonRing, lagoonRing.bb);

  // ---------------------------------------------------------------- spawn: King George Square, facing City Hall's steps
  const fx = ch.facing[0], fz = ch.facing[1];
  const sd = (ch.depth || 80) / 2 + 14;
  const spawn = { x: ch.x + fx * sd, z: ch.z + fz * sd, heading: Math.atan2(-fx, -fz) };
  { const s = W.snapWalkable(spawn.x, spawn.z, 12, {}); if (s) { spawn.x = s.x; spawn.z = s.z; } }

  // ---------------------------------------------------------------- Queen St Mall buskers (between the kiosks)
  const buskers = [];
  for (const line of W.mallLines || []) {
    if (!line || line.length < 2) continue;
    const cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const L = cum[cum.length - 1];
    for (const [f, side] of [[0.37, 1], [0.62, -1]]) {
      const s = L * f; let i = 0; while (i < line.length - 2 && cum[i + 1] < s) i++;
      const a = line[i], b = line[i + 1], l = (cum[i + 1] - cum[i]) || 1, u = (s - cum[i]) / l;
      const dx = (b[0] - a[0]) / l, dz = (b[1] - a[1]) / l, nx = dz * side, nz = -dx * side;
      let x = a[0] + (b[0] - a[0]) * u + nx * 6, z = a[1] + (b[1] - a[1]) * u + nz * 6;
      const p = { x, z }; col.resolve(p, 0.6); x = p.x; z = p.z;
      if (W.walkable(x, z)) buskers.push({ x, z, ry: Math.atan2(-nx, -nz) });
    }
  }

  // drivable bridges + elevated decks (src/osm/decks.js): deck colliders, and the flat decks painted into the raster as
  // road. Last, so nothing above placed its props or picked its spots on the repainted cells.
  const surfB = cap ? W.surf.slice() : null;
  if (cD) cityStateFromData(cD, W, col, 'decks');   // (the cells the decks painted)
  const decks = cD ? attachDecks({ ...cD.decks, riverBridges: W.riverBridges || null }) : buildDecks(W, G, col);
  lap('decks');
  // the construction fence round the edge of play (src/osm/boundary.js; W.boundary plans it): colliders + instanced art
  // (planned again first if the decks just opened or painted cells along the edge: src/osm/boundary_plan.js refresh)
  W.boundary?.refresh?.();
  const fence = cD ? fenceFromData(cD.fence, scene) : buildBoundary({ W, G, DK: decks, col, scene });
  if (cD) cityStateFromData(cD, W, col, 'post');
  // the Veloway ramp's walking floors (src/osm/veloramp.js, map fault f0056): set after the fence is planned and built (it
  // skips its panels across the ramp itself), on the live and the baked city alike
  if (decks && decks.nSeg) W.setFloors?.('veloRamp', veloRampFloors());
  updaters.push(t => fence.update(t));
  nightGlow.push(fence.nightGlow);
  lap('boundary');

  const world = {
    M, col, B, W, RN, G, decor: D, buildings: BL, decks, boundary: fence,
    spawns: D.spawns, updaters, lensSets, propGlow, propStreams, extraObjects: D.extraObjects, wheelRim: D.wheelRim,
    phase6a: P6, markets: P6?.markets || null,
    cityHall: CH, cityHallSlot: { x: CH.x, z: CH.z }, spawn, clockHands, nightGlow, kgsSwap, landmarks: [...(D.landmarks || []), ...X.landmarks], buskers,
    eternalFlame: X.flame,
    lagoonRing, inLagoonRing, timings,
    stats: { ground: G.stats, decor: D.stats, buildings: BL.stats, roadnet: RN.stats },
    update(t, dt) { for (let i = 0; i < updaters.length; i++) updaters[i](t, dt); },
    /** Call every frame with the camera (or player) position: streams the instanced props around it. */
    focus(x, z, force = false) { propStream(x, z, force); P6?.focus(x, z); fence.focus(x, z, force); },
  };
  if (cD && SX.drop) SX.drop.dropped += cD.adds;
  if (cap) {
    cap.add('city', {
      adds: adds() - a2, placements, decor: decorData(D), buildings: { count: BL.count, stats: BL.stats, shopSpill: BL.shopSpill, blankWalls: BL.blankWalls },
      extras: { landmarks: X.landmarks, flame: X.flame, scene: X.scene || null }, phase6a: phase6aData(P6), decks: decksData(decks), fence: fenceData(fence),
      state: cityState(W, col, surfR, surfB),
    }, { classes: CITY_CLASSES, skip: citySkip });
    cap.add('shopgeo', phase6aGeometry(P6) || {});   // (Phase 6A's merged pieces on their own: let go once uploaded)
  }
  // [gamedata] 'surfedge': the drawn kerb's line inside the 1 m raster (src/osm/surfedge.js) - last, once every builder has
  // painted the raster and placed what it placed on the raw cells: from here on road / footpath and the 12 cm step follow
  // the kerb as it is drawn, not the raster's staircase (the queries only; nothing the builders made changes)
  const seD = GD && GD.has('surfedge') ? GD.take('surfedge') : null;
  const SE = seD ? seD.edge : G.kerbs ? buildSurfEdge(W, G.kerbs) : null;
  G.kerbs = null;                                   // (the kerb pieces: only for this)
  if (cap && SE) cap.add('surfedge', { edge: { n: SE.n, bits: SE.bits, rank: SE.rank, nrm: SE.nrm, d: SE.d, code: SE.code, stats: SE.stats } });
  W.setSurfEdge(SE);
  lap('surfedge');
  if (cap) world._gameDataCapture = cap;            // (the bake: src/stream/hook.js writes it out)
  if (GD) world.gameData = { from: GD.taken };        // (which builders the data stood in for)
  await SX.finish(world, scene, renderer);                    // [stream] (baked: the streamer rides on world.focus)
  world.focus(spawn.x, spawn.z, true);
  return world;
}

// Oriented box colliders for the direct children of a placed glb group (statue plinth, lions).
function addChildColliders(col, grp) {
  const keepP = grp.position.clone(), keepR = grp.rotation.y;
  grp.position.set(0, 0, 0); grp.rotation.set(0, 0, 0); grp.updateMatrixWorld(true);
  const boxes = [];
  const bb = new THREE.Box3();
  const list = grp.children.length ? grp.children : [grp];
  for (const c of list) {
    bb.setFromObject(c);
    if (bb.isEmpty()) continue;
    const sx = bb.max.x - bb.min.x, sz = bb.max.z - bb.min.z, sy = bb.max.y - bb.min.y;
    if (sy < 0.5 || sx * sz < 0.1) continue;
    boxes.push([bb.min.x, bb.max.x, bb.min.z, bb.max.z, bb.max.y]);
  }
  grp.position.copy(keepP); grp.rotation.set(0, keepR, 0); grp.updateMatrixWorld(true);
  const c = Math.cos(keepR), s = Math.sin(keepR);
  const tr = (x, z) => [keepP.x + x * c + z * s, keepP.z - x * s + z * c];
  for (const [x0, x1, z0, z1, h] of boxes) col.addPoly([tr(x0, z0), tr(x1, z0), tr(x1, z1), tr(x0, z1)], h + 0.2);
}

// ------------------------------------------------------------------ [gamedata] the 'city' section's shared state
const CITY_CLASSES = { DecorGrid, KnockRec, CollisionPoly };
// (not data: a knockable prop's vertex ranges point at the live build's merged meshes - the baked city binds them from
//  knock.json - and its kind's entry in knock.js KINDS, which the phone has)
const citySkip = (path, v) => { const k = path[path.length - 1]; return (k === 'ranges' && Array.isArray(v)) || (k === 'K' && path.includes('recs')); };
/** the bake: what decor .. the fence left in the shared state - the collision world, the knockable props (the registry),
 *  the lamps, the raster cells they painted (before the decks / by the decks), the W fields they set */
function cityState(W, col, surfR, surfB) {
  const { cell, grid, boxes, circles, polys, _stamp } = col;
  return {
    col: { cell, grid, boxes, circles, polys, _stamp },
    knock: { recs: KNOCK.recs, version: KNOCK.version }, lamps: P.LAMPS.slice(),
    surfPre: surfDelta(surfR, surfB), surfDecks: surfDelta(surfB, W.surf),
    w: { _controlLines: W._controlLines, _deckClosures: W._deckClosures },
  };
}
/** the phone: that state back - 'pre' at decor's place in the build, 'decks' at the decks' */
function cityStateFromData(cD, W, col, at) {
  const st = cD.state, S = W.surf;
  if (at === 'pre') {
    Object.assign(col, st.col);
    KNOCK.recs = st.knock.recs; KNOCK.version = st.knock.version;
    for (const r of KNOCK.recs) { if (!r.ranges) r.ranges = []; r.K = KNOCK_KINDS[r.k]; }
    P.LAMPS.push(...st.lamps);
    for (let i = 0; i < st.surfPre.idx.length; i++) S[st.surfPre.idx[i]] = st.surfPre.val[i];
  } else if (at === 'decks') for (let i = 0; i < st.surfDecks.idx.length; i++) S[st.surfDecks.idx[i]] = st.surfDecks.val[i];
  else for (const [k, v] of Object.entries(st.w)) if (v !== undefined) W[k] = v;   // ('post': as the fence left them)
}
