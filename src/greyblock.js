// The Grey St block, Tribune St to Vulture St (the owner, 2026-11-05): the real facades of one city block, modelled in
// Blender from the map's footprints and what the street really looks like (tools/grey_block/README.md).
// An area system (docs/OPTIMIZATION.md rule 2): loaded when you come within inR, every byte freed past outR. Three materials,
// three draw calls, no shadows of its own: the baked city's plain copy of these buildings, pulled back inside this model and
// still colliding on the map's footprints (data/overrides/grey_block.json), is the far view and casts the shadow. It holds no
// state and nothing moves, so it is the same on every screen online: no kind to register (netkinds NOT_WORLD).
import * as THREE from '../vendor/three/three.module.js';
import { areaSystem } from './areas.js';
import { gltfLoader } from './gltf.js';
import { LITE, TOUCH } from './device.js';

// the block in its street frame: s along Grey St from Tribune St toward Vulture St, t across it (+ south-west)
const A = [-47.3, 1323.2], U = [0.5354380379, 0.8445745127], N = [-0.8445745127, 0.5354380379];
const RECT = { s0: 0, s1: 220, t0: -60, t1: 62 };
export const GREY_BLOCK_R = { inR: 300, outR: 400 };
export const BLOCK_ROOMS_R = { inR: 70, outR: 100 };    // (a block's rooms: only when you could walk into one)

const distTo = (cfg) => (x, z) => {
  const dx = x - cfg.A[0], dz = z - cfg.A[1];
  const s = dx * cfg.U[0] + dz * cfg.U[1], t = dx * cfg.N[0] + dz * cfg.N[1];
  const ds = Math.max(cfg.rect.s0 - s, 0, s - cfg.rect.s1), dt = Math.max(cfg.rect.t0 - t, 0, t - cfg.rect.t1);
  return Math.hypot(ds, dt);
};
/** metres from (x, z) to the block's rectangle */
export const greyBlockDist = distTo({ A, U, N, rect: RECT });

const loadUrl = url => signal => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(Object.assign(new Error('block cancelled'), { name: 'AbortError' })); return; }
  gltfLoader({ keepQuantized: true }).load(url, resolve, undefined, reject);
});

function dropArray() { this.bytesPerElement = this.array?.BYTES_PER_ELEMENT; this.array = null; }
/** a block never changes and nothing reads its vertices: the GPU's copy is the only one, once it has it (a lost context reloads the page: src/main.js) */
function freeAfterUpload(g) {
  if (!g.boundingSphere) g.computeBoundingSphere();
  if (!g.boundingBox) g.computeBoundingBox();
  for (const a of Object.values(g.attributes)) (a.isInterleavedBufferAttribute ? a.data : a).onUpload(dropArray);
  g.index?.onUpload(dropArray);
}

/** free every buffer and texture a loaded scene holds */
function freeScene(root) {
  const textures = new Set(), materials = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    o.geometry?.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      materials.add(m);
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'lightMap']) if (m[k]) textures.add(m[k]);
    }
  });
  for (const t of textures) { t.source?.data?.close?.(); t.dispose(); }
  for (const m of materials) m.dispose();
}

// Model loads, a few at a time and the nearest first (the audit of 2026-11-10, F9; the memory contract's "no unbounded
// burst of loads"). Twenty blocks are inside their radius at the spawn on a phone, and every one used to start on the same
// tick after Play: nineteen downloads, Meshopt and KTX2 decodes and texture uploads side by side, on the device whose tab
// dies for memory in its first minute (each decode's workspace is garbage Safari collects late), and 114 MB of budget
// tickets held at once. Now a block waits its turn WITHOUT a ticket (areaSystem's `ready`): at most LOADS.max are between
// their download and the end of their warm-up, and of those waiting the nearest go first - the room you are walking
// into before a tower 700 m away. The far view of a waiting block is the baked city's plain copy, as before it loads.
export const LOADS = { max: (LITE || TOUCH) ? 2 : 4, running: 0, peak: 0, started: 0, expired: 0, want: new Map(), turns: new Set() };
const WANT_FRESH_MS = 1600;      // (an area asks every 500 ms while in range: one that stopped asking has left)
const TURN_MAX_MS = 60000;
/** this block's turn to load, or null (not yet). d: its distance, t: now (ms). Asked on every check while it is in range and
 *  unloaded (areaSystem's `ready`); the turn is given back when its creation has really settled - a block that left
 *  mid-download keeps its turn until that download is over, so nothing new starts beside work that is still running */
function loadTurn(key, d, t) {
  let w = LOADS.want.get(key);
  if (!w || t - w.t > WANT_FRESH_MS) LOADS.want.set(key, w = { d, t, since: t }); else { w.d = d; w.t = t; }
  // (a download that never answers must not hold the queue for good - the loader has no timeout of its own: a turn older
  //  than TURN_MAX_MS is taken back, and that one load, if it ever ends, is on its own)
  for (const h of LOADS.turns) if (t - h.at > TURN_MAX_MS) { h.release(); LOADS.expired++; }
  if (LOADS.running >= LOADS.max) return null;
  let nearer = 0;
  for (const [k, o] of LOADS.want) { if (t - o.t > WANT_FRESH_MS) { LOADS.want.delete(k); continue; } if (k !== key && (o.d < d || (o.d === d && o.since < w.since))) nearer++; }
  if (nearer >= LOADS.max - LOADS.running) return null;
  LOADS.want.delete(key); LOADS.running++; LOADS.started++; LOADS.peak = Math.max(LOADS.peak, LOADS.running);
  const turn = { at: t, held: true, release() { if (turn.held) { turn.held = false; LOADS.turns.delete(turn); LOADS.running = Math.max(0, LOADS.running - 1); } } };
  LOADS.turns.add(turn);
  return turn;
}

const BAKED_LIGHT_K = 4;     // (tools/blocks/valley_mall/build_interiors.py LIGHT_K: the lightmap holds light / K)
const breather = (ms = 30) => new Promise(r => setTimeout(r, ms));

/** the work that would otherwise land in one frame when it first draws: one texture at a time, the programs compiled off the frame
 *  (for the screen and for the post-processing target, each its own program). No frame over 100 ms: docs/OPTIMIZATION.md rule 2 */
async function warm(root, renderer, camera, scene, targets, signal) {
  if (!renderer?.compileAsync) return;
  // (King George Sq loads on the title screen, before the sky's environment map: compiled now, every one of its materials got a program no frame ever drew, and the real one on its first frame)
  for (let i = 0; i < 400 && scene && !scene.environment; i++) { if (signal?.aborted) return; await breather(50); }
  const textures = new Set();
  root.traverse(o => { if (o.isMesh) for (const k of ['map', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'lightMap']) if (o.material[k]) textures.add(o.material[k]); });
  for (const t of textures) {
    if (signal?.aborted) return;
    renderer.initTexture?.(t);
    await breather();
  }
  for (const target of [null, ...(targets?.() || [])]) {
    if (signal?.aborted) return;
    const was = renderer.getRenderTarget?.() ?? null;
    let p;
    try { renderer.setRenderTarget?.(target); p = renderer.compileAsync(root, camera, scene); } finally { renderer.setRenderTarget?.(was); }
    await p;
    await breather();
  }
}

/** A tower group's windows from far off (docs/SKYLINE.md, passes 4 and 6). Drawn whole, a lit room read as a bright speckle at
 *  1-1.5 km, and a cell's lit rooms, repeating every 15 m across a face and 49 m up it, as a diagonal lattice (Skytower from
 *  Kangaroo Point, 745 m: floors 3 px). The city's flats fade by how big a floor is on screen (src/night LAMP_TO, LIT_TO nFar);
 *  so do these, by the screen size of a 3.2 m floor (the groups' floors are 3.0-3.4 m, offices 3.8): to 0.72 as a floor gets
 *  under 5 to 2 px. The cell's own rooms stop repeating as a floor gets under 13 to 4 px: 4 in 10 of them go dark, the rest
 *  half as bright again, floor by floor and 7 m by 7 m by a hash of where they are; under 2 px they give way to a
 *  coarser mip of the cell, lit by the same hash, like the city's far tenancies. Only where the glow map has windows (lit next
 *  to dark): an even glow, a lit crown or an LED wall, stays whole (the first try cut the Star's drum and 1 William St's crown
 *  into blocks, seen from the Goodwill Bridge). */
const FAR_GLOW = /* glsl */`#ifdef USE_EMISSIVEMAP
  vec3 bW = transpose(mat3(viewMatrix)) * -vViewPosition + cameraPosition;      // (world position)
  float bFl = fwidth(bW.y) / 3.2;                                               // (a floor's share of one pixel)
  vec3 bP = vec3(floor(bW.y / 3.2), floor(bW.xz / 7.0));
  bP = fract(bP * vec3(0.1031, 0.1030, 0.0973)); bP += dot(bP, bP.yzx + 33.33);
  float bH = fract((bP.x + bP.y) * bP.z);
  vec3 bS = texture2D(emissiveMap, vEmissiveMapUv).rgb, bB = texture2D(emissiveMap, vEmissiveMapUv, 3.0).rgb;
  vec3 bL2 = textureLod(emissiveMap, vEmissiveMapUv, 2.0).rgb, bL4 = textureLod(emissiveMap, vEmissiveMapUv, 4.0).rgb;   // (fixed mips, whatever the distance: a lit room still stands apart at 2, a cell is its average at 4)
  float bM = dot(bL4, vec3(0.333));
  float bG = smoothstep(0.15, 0.5, abs(dot(bL2 - bL4, vec3(0.333))) / (bM + 0.02)) * (1.0 - smoothstep(0.18, 0.3, bM));   // (windows: rooms lit and dark side by side, sparse. An even or dense glow - a lit crown's stripes, an LED wall's dots, a lit podium - keeps its light whole. Measured a mip down, so a lit room's rim isn't left as a ring)
  vec3 bGl = mix(bS * mix(1.0, step(0.38, bH) * 1.5, smoothstep(0.08, 0.25, bFl) * bG), bB * mix(1.0, 0.2 + 2.4 * bH * bH, bG), smoothstep(0.45, 0.95, bFl));
  totalEmissiveRadiance *= bGl * mix(1.0, 0.72, smoothstep(0.2, 0.45, bFl));
#endif`;
function dimFar(m) {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (sh, r) {
    prev?.call(this, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', FAR_GLOW);
  };
  m.customProgramCacheKey = () => 'blockFarDim8';
}

/** one model of a block: { update(x, z), dispose(), get(), stats } */
export function createCityBlock({ name, dist, radii, budgetMB, load, constantGlow = 0, farDim = false, scene, world, budget = null, now = undefined, renderer = null, camera = null, targets = null }) {
  let failed = 0;
  const glows = world?.nightGlow;
  const key = {};                       // (this block, in the shared queue of loads above)
  const area = areaSystem({
    name, ...radii, budgetMB, dist, ...(now ? { now } : {}),
    ready: (d, t) => (failed >= 2 ? null : loadTurn(key, d, t)),     // (a missing file: don't ask the network every half a second)
    create: ({ signal }) => build(signal),
    release: s => s.dispose(),
  });
  async function build(signal) {
    {
      let gltf;
      try { gltf = await load(signal); } catch (err) { if (err?.name !== 'AbortError') failed++; throw err; }
      const root = gltf.scene;
      if (signal?.aborted) { freeScene(root); return null; }
      let glow = null;
      root.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = false; o.receiveShadow = true;
        o.matrixAutoUpdate = false; o.updateMatrix();
        freeAfterUpload(o.geometry);
        let m = o.material;
        if (/^(VMI|QEI)_(Opaque|Glow)/.test(m.name)) {    // (a real interior, docs/valley_mall/INTERIORS.md: surface x baked light, no scene lights. The light is on the second UVs, carried in the emissive slot: tools/blocks/valley_mall/build_interiors.py)
          const lit = /Opaque/.test(m.name);
          const b = new THREE.MeshBasicMaterial({ name: m.name, map: m.map, lightMap: lit ? m.emissiveMap : null, lightMapIntensity: lit ? BAKED_LIGHT_K * Math.PI : 1, toneMapped: lit, side: THREE.DoubleSide });
          if (lit && b.lightMap) b.lightMap.channel = 1;
          m.dispose(); o.material = b;
          return;
        }
        if (/Cutout/.test(m.name)) { m.alphaTest = 0.5; m.transparent = false; m.depthWrite = true; m.side = /^KG_/.test(m.name) ? THREE.FrontSide : THREE.DoubleSide; }   // (KG_: each quad is there twice, wound each way, so a leaf's back isn't lit as if facing the ground)   // (GLTFLoader leaves a BLEND material without depth writes: walls drawn later would paint over letters and rails)
        else if (/Glass/.test(m.name)) { m.transparent = true; m.depthWrite = false; m.side = THREE.DoubleSide; m.opacity = 0.3; o.renderOrder = 2; }
        else { m.transparent = false; m.alphaTest = 0; if (m.map) m.map.anisotropy = 8; glow = m; }
        if (farDim && glow === m) dimFar(m);       // (a tower group seen from a kilometre: its lit rooms as dim as the city's, src/night LAMP_TO)
      });
      root.name = name;
      root.updateMatrixWorld(true);
      if (constantGlow) root.traverse(o => { if (o.isMesh) o.receiveShadow = false; });   // (indoors: the street's sun casts no shadows here. Before the warm-up: it's part of the program)
      try { await warm(root, renderer, camera, scene, targets, signal); }
      catch (err) { freeScene(root); throw err; }
      if (signal?.aborted) { freeScene(root); return null; }
      if (glow && constantGlow) glow.emissiveIntensity = constantGlow;    // (a room is lit from inside, day and night)
      else if (glow && glows) { glow.emissiveIntensity = (world.nightLit || 0) * 0.8; glows.push({ mat: glow, k: 0.8 }); }   // (lit as it comes in, if it's dark: main.js only writes these when the light changes)
      scene.add(root);
      const reporter = () => ({ roots: [root] });
      budget?.register?.(name, reporter);
      return { root, dispose() {
        scene.remove(root);
        if (glows) { const i = glows.findIndex(g => g.mat === glow); if (i >= 0) glows.splice(i, 1); }
        budget?.unregister?.(name);
        freeScene(root);
      } };
    }
  }
  return { update: (x, z) => area.update(x, z), get: () => area.get(), dispose: () => { LOADS.want.delete(key); area.dispose(); }, get stats() { return area.stats; } };
}

/** the Grey St block */
export function createGreyBlock({ load = loadUrl('assets/grey_block.glb'), ...deps }) {
  return createCityBlock({ name: 'grey_block', dist: greyBlockDist, radii: GREY_BLOCK_R, budgetMB: 8, load, ...deps });
}

/** a block with rooms (src/blocks/*.js, docs/BLOCK_WORKFLOW.md): its outside near, its rooms nearer, its walkable floors set once */
export function createRoomBlock(cfg, deps) {
  const dist = distTo(cfg);
  deps.world?.W?.setFloors?.(`rooms_${cfg.name}`, cfg.floors || []);
  const outside = createCityBlock({ name: cfg.name, dist, radii: cfg.radii || GREY_BLOCK_R, budgetMB: 6, load: loadUrl(cfg.url), farDim: !!cfg.farDim, ...deps });
  const rooms = cfg.roomsUrl ? createCityBlock({ name: `${cfg.name}_rooms`, dist, radii: BLOCK_ROOMS_R, budgetMB: 8, load: loadUrl(cfg.roomsUrl), constantGlow: 1, ...deps }) : null;   // (a block whose every room has baked light has only interiorsUrl)
  const inside = cfg.interiorsUrl ? createCityBlock({ name: `${cfg.name}_interiors`, dist, radii: BLOCK_ROOMS_R, budgetMB: 8, load: loadUrl(cfg.interiorsUrl), constantGlow: 1, ...deps }) : null;     // (the real interiors: docs/valley_mall/INTERIORS.md)
  return { update(x, z) { outside.update(x, z); rooms?.update(x, z); inside?.update(x, z); }, dispose() { outside.dispose(); rooms?.dispose(); inside?.dispose(); }, get stats() { return { outside: outside.stats, rooms: rooms?.stats, inside: inside?.stats }; }, parts: () => [outside, rooms, inside].filter(Boolean).map(a => a.get?.()?.root).filter(Boolean),
    liveOutside: () => !!outside.get?.(), liveRooms: () => !!(inside || rooms)?.get?.() };
}
