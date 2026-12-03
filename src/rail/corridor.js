// The city trains' corridor at run time (stage 1, 2026-11-01; the contract is src/rail/README.md section 7 B): the track
// beds, rails, embankments, viaducts and street spans, the OHLE, the portals, the signals and the level crossings of the
// in-view track, drawn from src/rail/trackmesh.js by area - no re-bake, nothing in the city's fingerprinted files.
//
//   const cor = createCorridor({ scene, W, world, net, scope, phone, lite, budget })
//   cor.update(px, pz)      from the frame loop (the chunks check the distance every 500 ms; cheap otherwise)
//   cor.stats               { chunks, live, tris, draws, colliders, portals, far: { tris, visible }, merges }
//   cor.dispose()           everything: the meshes, the material and texture, the colliders, the area systems
//
// How it is drawn.
// - The corridor is cut into 256 m chunks (a fixed grid); each is an areaSystem (src/areas.js, budgetMB 1) made when you
//   come within inR of it and let go past outR. A chunk is its geometry (typed arrays, made in one go: a few ms) and its
//   colliders (src/physics.js addPoly: the embankment sides, the piers, the portal headwalls, the boxed-in canopies).
// - Every live chunk is merged into ONE mesh (one material: vertex colours over the bed texture, whose sleepers are
//   painted, not modelled): the corridor is 1 draw call wherever you are - at Roma Street too, where three or four
//   chunks are in view (README section 6: "corridor chunk 1"). The merge is redone only when a chunk comes or goes.
// - The Merivale Bridge (tied arch, light grey) and its viaducts from the Milton Rd tunnel to South Brisbane are one
//   far mesh (1 draw, <= 2k triangles), shown within 600 m (phones) / 1200 m (desktop). Inside play it lies 0.15 m
//   inside the near chunks' decks and piers (the same pier marks), so the near detail covers it without z-fighting.
// - Nothing is drawn over a hidden span (tunnels, under the Convention Centre, under Vulture St, outside the world):
//   the track stops at the portal's mouth plane, where its headwall's dark recess takes over (the fleet clips the cars
//   there, README section 3).
// The conflicts (network.json `conflicts`): the baked street-level canopies under South Brisbane's and South Bank's
// raised platforms are boxed in at run time - a retaining wall round each canopy's own outline up to just under the
// track (5.3 m over the street: the canopy's slab is at 4.55-5.0), with its solid - never edited in the bake. The
// level crossings (the Roma St throat's emergency paths, the yard road) get a crossing panel between the rails.
import { STATION_MODELS } from './stationdata.js';
import * as THREE from '../../vendor/three/three.module.js';
import { areaSystem } from '../areas.js';
import { nearestTrack, isRail } from './net.js';
import * as TM from './trackmesh.js';
/** a mouth the line model draws (tools/rail/portal_plan.mjs takes the same: src/rail/throat.js modelledPortals) */
const modelled = st => st.kind === 'tunnel' || st.kind === 'under' || st.kind === 'covered';

export const CHUNK = 256;
export const ORIGIN = Object.freeze([-1024, -1024]);
export const CHUNK_R = Object.freeze({ phone: { inR: 320, outR: 430 }, desktop: { inR: 420, outR: 540 } });
export const FAR_R = Object.freeze({ phone: 600, desktop: 1200 });
const CANOPY_TOP = 5.3;            // m: the boxed-in canopies' top (their slab 4.55-5.0, the rail at 5.72 over them)
// the yard gantries (Roma St's throats, reference.md: lattice OHLE portals): a line across every `every` m along the
// reference tracks within r of the station (the ones with the most tracks kept, `apart` m between two), where at least `min` tracks in view cross the line across it at grade, no wider than
// `span`, the masts' feet clear of platforms, roads, buildings, water and every track's danger strip
export const YARD = Object.freeze({ station: 'roma_street', refs: ['xr-n', 'w-w'], every: 25, apart: 42, r: 430, reach: 34, min: 3, span: 60, clear: 2.7, boom: 7.35 });
const RIVER_SPAN = /Merivale Bridge \(river span\)/;
const OPENINGS = Object.values(STATION_MODELS).flatMap(M => M.openings || []);
const inO = (O, x, z) => { const dx = x - O.cx, dz = z - O.cz; return Math.abs(dx * O.ux + dz * O.uz) <= O.hu && Math.abs(dz * O.ux - dx * O.uz) <= O.hv; };
/** does a solid's ring touch the opening's rectangle? (its edges, sampled: both are small and straight) */
const ringHits = (r, O) => { for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5); for (let k = 0; k <= n; k++) if (inO(O, a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)) return true; } return false; };
/** ... or stand wholly inside the solid (the island's bank: bigger than the stair through it) */
const ringHolds = (r, O) => { let k = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > O.cz) !== (b[1] > O.cz) && O.cx < (b[0] - a[0]) * (O.cz - a[1]) / (b[1] - a[1]) + a[0]) k = !k; } return k; };
const inCentralHall = (x, z) => { const dx = x - 322.1, dz = z + 385.58, s = dx * -0.7585084 + dz * 0.6516633, t = dx * 0.6516633 + dz * 0.7585084; return s > -2 && s < 168 && t > -60 && t < 6; };

const keyOf = (x, z) => `${Math.floor((x - ORIGIN[0]) / CHUNK)},${Math.floor((z - ORIGIN[1]) / CHUNK)}`;
const rectOf = key => { const [a, b] = key.split(',').map(Number); return [ORIGIN[0] + a * CHUNK, ORIGIN[1] + b * CHUNK, ORIGIN[0] + (a + 1) * CHUNK, ORIGIN[1] + (b + 1) * CHUNK]; };
const rectDist = (r, x, z) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - z, 0, z - r[3]));

/** sRGB bytes -> linear bytes (vertex colours are linear in three.js) */
const LIN = (() => { const t = new Uint8Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; t[i] = Math.round(255 * (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))); } return t; })();
/** a trackmesh geometry as a three.js BufferGeometry (the CPU copies dropped once uploaded) */
export function toBufferGeometry(g, keepCPU = false) {
  const geo = new THREE.BufferGeometry(), nv = g.positions.length / 3;
  const col = new Uint8Array(g.colors.length); for (let i = 0; i < col.length; i++) col[i] = LIN[g.colors[i]];
  const drop = function () { if (!keepCPU) this.array = null; };
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3, true).onUpload(drop));
  geo.setAttribute('uv', new THREE.BufferAttribute(g.uvs, 2).onUpload(drop));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3, true).onUpload(drop));
  geo.setIndex(new THREE.BufferAttribute(nv < 65536 ? Uint16Array.from(g.indices) : g.indices, 1));
  geo.computeBoundingSphere(); geo.computeBoundingBox();
  geo.getAttribute('position').onUpload(drop); geo.index.onUpload(drop);
  return geo;
}
/** the bed / ballast texture (trackmesh bedTexture: the sleepers painted across the bed) */
export function bedTexture() {
  const t = new THREE.DataTexture(TM.bedTexture(), TM.TEX.w, TM.TEX.h, THREE.RGBAFormat);
  t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

/** the extras' structure per vertex: at grade near the ground, else the line track's beside it (the interstate track
 *  on the line's embankment and bridges), else a viaduct (piers, open under: never a bank across a street) */
function kindsOf(net, T) {
  if (T._kinds) return T._kinds;
  if (net.tracks.includes(T)) {
    // (a station's passage under the tracks: no bank drawn across it. The model's walls close the sides)
    let k = TM.structureKinds(T);
    for (const O of OPENINGS) if (O.top < 4) for (let i = 0; i < T.n; i++) {
      if (k[i] !== 'embankment' || !inO({ ...O, hu: O.hu + 6, hv: O.hv + 6 }, T.x[i], T.z[i])) continue;
      if (k === TM.structureKinds(T)) k = k.slice();
      k[i] = 'viaduct';
    }
    return (T._kinds = k);
  }
  const k = new Array(T.n), q = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  for (let i = 0; i < T.n; i++) {
    if (T.hid[i]) { k[i] = ''; continue; }
    if (T.y[i] - TM.GROUND < 1.0) { k[i] = 'grade'; continue; }
    const hit = nearestTrack(net, T.x[i], T.z[i], 14, q, { lines: true, visible: true });
    const lk = hit ? TM.structureKinds(q.T)[Math.min(q.T.n - 1, Math.round(q.s / q.T.step))] : '';
    k[i] = lk === 'embankment' || lk === 'viaduct' || lk === 'bridge' ? lk : 'viaduct';
  }
  return (T._kinds = k);
}
/** per vertex, half the gap to a track in view beside T on its left / right (0: none within ~5 m) */
function sidesOf(net, T, i0, i1, cache) {
  let c = cache.get(T);
  if (!c) cache.set(T, c = { L: new Float32Array(T.n).fill(-1), R: new Float32Array(T.n).fill(-1) });
  const q = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false };
  for (let i = i0; i <= i1; i++) {
    if (c.L[i] >= 0) continue;
    const j = Math.min(T.n - 1, i + 1), h = Math.max(0, j - 1), dx = T.x[j] - T.x[h], dz = T.z[j] - T.z[h], L = Math.hypot(dx, dz) || 1;
    const lx = dz / L, lz = -dx / L;
    for (const [arr, sg] of [[c.L, 1], [c.R, -1]]) {
      const px = T.x[i] + lx * 2.7 * sg, pz = T.z[i] + lz * 2.7 * sg;
      const hit = nearestTrack(net, px, pz, 2.4, q, { visible: true });
      arr[i] = hit && q.T !== T && Math.abs(q.y - T.y[i]) < 1.0 ? Math.hypot(q.x - T.x[i], q.z - T.z[i]) / 2 - 0.01 : 0;
    }
  }
  return c;
}
/** the Merivale stretch of a line track: the visible run holding its river span, from the platform before it to the
 *  platform after it (or the run's end) -> { lo, hi, river: [s0, s1] } or null */
function merivaleOf(T) {
  const c = (T.constraints || []).find(k => RIVER_SPAN.test(k.why || ''));
  if (!c) return null;
  const i = Math.round((c.s0 + c.s1) / 2 / T.step);
  let a = i, b = i; while (a > 0 && !T.hid[a - 1]) a--; while (b < T.n - 1 && !T.hid[b + 1]) b++;
  let lo = T.S[a], hi = T.S[b];
  for (const st of T.stops) { if (st.sB < c.s0 && st.sB > lo) lo = st.sB; if (st.sA > c.s1 && st.sA < hi) hi = st.sA; }
  return { lo, hi, river: [c.s0, c.s1] };
}

export function createCorridor({ scene, W, world, net, scope = null, phone = false, lite = false, budget = null, now, everyMs = 500 } = {}) {
  if (!net) throw new Error('rail corridor: no net');
  const col = world?.col || null;
  const meta = W?.meta || {}, play = meta.play || [-Infinity, -Infinity, Infinity, Infinity];
  const inPlay = (x, z) => x >= play[0] && x < play[2] && z >= play[1] && z < play[3];
  const R = phone || lite ? CHUNK_R.phone : CHUNK_R.desktop, farR = phone || lite ? FAR_R.phone : FAR_R.desktop;
  const isRoad = (x, z) => !!W?.isRoad?.(x, z);
  const isWater = (x, z) => !!W?.isWater?.(x, z);
  const sideCache = new Map();
  const stats = { chunks: 0, live: 0, tris: 0, verts: 0, draws: 0, colliders: 0, portals: 0, crossings: 0, signals: 0, canopies: 0, merges: 0, far: { tris: 0, visible: false }, made: 0, freed: 0 };

  // ---- the material (shared by the chunks and the far mesh)
  const tex = bedTexture();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: tex });
  mat.name = 'rail_corridor';
  const group = new THREE.Group(); group.name = 'rail_corridor';
  scene?.add(group);
  let mesh = null;

  // ---- the far stretches (the Merivale) and what the chunks leave to them
  const far = [];
  for (const T of net.tracks) { const m = merivaleOf(T); if (m) far.push({ T, ...m }); }
  const farOnly = (T, s, x, z) => { for (const f of far) if (f.T === T && s >= f.lo - 1e-6 && s <= f.hi + 1e-6 && !inPlay(x, z)) return true; return false; };
  // crossings under the line: a pier never stands in one (a road, a footway, the busway)
  const crossAt = T => { const cs = (T.crossings || []).filter(c => !c.hidden); return s => cs.some(c => Math.abs(c.s - s) < (c.w || 3) / 2 + 2.5); };
  const avoidFor = T => { const cr = crossAt(T); return (x, z, s) => isRoad(x, z) || cr(s); };

  // ---- the chunk index: per chunk, the runs of each track's drawn segments whose middle lies in it
  const index = new Map();
  const slot = key => { let c = index.get(key); if (!c) index.set(key, c = { key, runs: [], portals: [], crossings: [], signals: [], canopies: [], gantries: [] }); return c; };
  for (const T of net.all) {
    let cur = null;
    for (let i = 0; i + 1 < T.n; i++) {
      if (T.hid[i] || T.hid[i + 1]) { cur = null; continue; }
      const mx = (T.x[i] + T.x[i + 1]) / 2, mz = (T.z[i] + T.z[i + 1]) / 2;
      if (farOnly(T, (T.S[i] + T.S[i + 1]) / 2, mx, mz)) { cur = null; continue; }
      const key = keyOf(mx, mz);
      if (cur && cur.key === key && cur.i1 === i) { cur.i1 = i + 1; continue; }
      cur = { key, T, i0: i, i1: i + 1 }; slot(key).runs.push(cur);
    }
  }
  // the portals: every structure (the far one at the Milton Rd tunnel goes with the far mesh), and the drawn-only
  // tracks' own portals in play where no structure stands
  const farPortal = st => (st.tracks || []).some(t => far.some(f => f.T.id === t.track && (Math.abs(t.s - f.lo) < 6 || Math.abs(t.s - f.hi) < 6) && !inPlay(t.x, t.z)));
  const portals = [];
  for (const st of net.structures) portals.push({ st, far: farPortal(st) });
  for (const T of net.extras) for (const p of T.portals || []) {
    if (!p.inPlay || p.kind === 'edge' || p.mouth !== undefined) continue;   // (a mouth of the line model's: a structure, above)
    if (net.structures.some(st => Math.hypot(st.x - p.x, st.z - p.z) < 20)) continue;
    const yaw = p.enter ? p.yaw + Math.PI : p.yaw;
    portals.push({ st: { kind: p.kind, name: p.name || T.name || T.id, x: p.x, z: p.z, y: p.y, yaw, tracks: [{ track: T.id, s: p.s, enter: p.enter, x: p.x, z: p.z, y: p.y }], inPlay: true, extra: true }, far: false });
  }
  for (const P of portals) if (!P.far) slot(keyOf(P.st.x, P.st.z)).portals.push(P.st);
  for (const c of net.conflicts) {
    if (c.kind === 'road-level-crossing' || c.kind === 'path-level-crossing') {
      const T = net.track(c.track); if (!T) continue;
      const p = TM.pointAt(T, c.s, {}); if (T.hid[p.i]) continue;
      slot(keyOf(p.x, p.z)).crossings.push({ T, s: c.s, w: c.kind === 'road-level-crossing' ? 5 : 3 });
    } else if (c.kind === 'canopy-under-raised-platform') {
      const b = (W?.buildings || []).find(q => q.id === c.building);
      const ring = b?.poly?.[0];
      if (!ring || ring.length < 3) continue;
      let cx = 0, cz = 0; for (const q of ring) { cx += q[0]; cz += q[1]; } cx /= ring.length; cz /= ring.length;
      slot(keyOf(cx, cz)).canopies.push({ ring: ring.map(q => [q[0], q[1]]), id: c.building, station: c.station, top: Math.min(CANOPY_TOP, (c.platformY ?? 6.77) - 1.4) });
    }
  }
  for (const sg of net.signals) {
    const T = net.track(sg.track); if (!T) continue;
    const p = TM.pointAt(T, sg.s, {}); if (T.hid[p.i]) continue;
    slot(keyOf(p.x, p.z)).signals.push({ T, s: sg.s, dir: sg.direction === 'backward' ? -1 : 1 });
  }
  // the yard's portal gantries (YARD), each in the chunk of its middle
  const gantries = planGantries();
  for (const g of gantries) slot(keyOf(g.x + g.lx * (g.d0 + g.d1) / 2, g.z + g.lz * (g.d0 + g.d1) / 2)).gantries.push(g);
  stats.gantries = gantries.length;
  function planGantries() {
    const cands = [], st = net.station(YARD.station);
    if (!st) return [];
    const q = { T: null, s: 0, d: 0, x: 0, y: 0, z: 0, hidden: false }, P = {};
    const decks = []; for (const s2 of net.stations) for (const f of s2.platforms) for (const D of f.decks || []) decks.push(D);
    const onDeck = (x, z, pad) => decks.some(D => { const dx = x - D.cx, dz = z - D.cz; return Math.abs(dx * D.ux + dz * D.uz) <= D.hu + pad && Math.abs(dz * D.ux - dx * D.uz) <= D.hv + pad; });
    const footOk = (x, z) => inPlay(x, z) && !onDeck(x, z, 0.8) && !isRoad(x, z) && !isWater(x, z) && !isRail(net, x, z, 0.9) && (W?.surfaceAt ? W.surfaceAt(x, z) !== 6 : true);
    for (const R of YARD.refs.map(id => net.track(id)).filter(Boolean)) for (let s = Math.ceil(R.S[0] / YARD.every) * YARD.every; s < R.len; s += YARD.every) {
      TM.pointAt(R, s, P);
      if (R.hid[P.i] || P.y > 1 || Math.hypot(P.x - st.x, P.z - st.z) > YARD.r || !inPlay(P.x, P.z)) continue;
      const hits = []; let bad = false;
      for (let d = -YARD.reach; d <= YARD.reach && !bad; d += 0.5) {
        if (!nearestTrack(net, P.x + P.lx * d, P.z + P.lz * d, 0.5, q, { visible: true })) continue;
        if (q.hidden || q.y > 1) { bad = true; break; }
        const dd = (q.x - P.x) * P.lx + (q.z - P.z) * P.lz;
        if (!hits.some(h => h.T === q.T || Math.abs(h.d - dd) < 2)) hits.push({ T: q.T, d: dd, y: q.y });
      }
      if (bad || hits.length < YARD.min) continue;
      // (over a platform: the station's canopies are its roof there, no gantry)
      let lo = Infinity, hi = -Infinity; for (const h of hits) { lo = Math.min(lo, h.d); hi = Math.max(hi, h.d); }
      let over = false; for (let d = lo; d <= hi && !over; d += 1) over = onDeck(P.x + P.lx * d, P.z + P.lz * d, 0.3);
      if (over) continue;
      // the masts: clear of the outer tracks, pushed out (up to 3 m) off anything they can't stand on
      let d0 = lo - YARD.clear, d1 = hi + YARD.clear;
      for (let k = 0; k < 7 && !footOk(P.x + P.lx * d0, P.z + P.lz * d0); k++) d0 -= 0.5;
      for (let k = 0; k < 7 && !footOk(P.x + P.lx * d1, P.z + P.lz * d1); k++) d1 += 0.5;
      if (!footOk(P.x + P.lx * d0, P.z + P.lz * d0) || !footOk(P.x + P.lx * d1, P.z + P.lz * d1) || d1 - d0 > YARD.span) continue;
      let ry = 0; for (const h of hits) ry = Math.max(ry, h.y);
      cands.push({ x: P.x, z: P.z, lx: P.lx, lz: P.lz, d0, d1, base: TM.GROUND, boom: ry + YARD.boom, drops: hits.map(h => ({ d: h.d, y: h.y })).sort((a, b) => a.d - b.d) });
    }
    // (the widest first; none within `apart` of one kept - the two reference tracks find the same lines)
    const mid = g => [g.x + g.lx * (g.d0 + g.d1) / 2, g.z + g.lz * (g.d0 + g.d1) / 2], out = [];
    cands.sort((a, b) => b.drops.length - a.drops.length || a.x - b.x || a.z - b.z);
    for (const g of cands) { const m = mid(g); if (!out.some(o => { const n = mid(o); return Math.hypot(n[0] - m[0], n[1] - m[1]) < YARD.apart; })) out.push(g); }
    return out;
  }
  stats.chunks = index.size;
  stats.portals = portals.length;
  for (const C of index.values()) { stats.crossings += C.crossings.length; stats.signals += C.signals.length; stats.canopies += C.canopies.length; }

  // ---- making a chunk: a generator stepped by update() a few ms a frame (one track run per step), so a chunk coming
  // into range never makes a long frame (README section 6: no frame over 100 ms on a phone)
  function* buildChunk(C) {
    const B = TM.createBuilder(), cols = [];
    for (const r of C.runs) {
      const T = r.T, kinds = kindsOf(net, T), s0 = T.S[r.i0], s1 = T.S[r.i1];
      const sd = sidesOf(net, T, Math.max(0, r.i0 - 1), Math.min(T.n - 1, r.i1 + 1), sideCache);
      const o = { into: B, kinds, gauge: T.gauge, openL: sd.L, openR: sd.R, noPiers: far.filter(f => f.T === T).map(f => f.river), avoid: avoidFor(T), pierFoot: (x, z) => (isWater(x, z) ? TM.WATER_FOOT : TM.FOOT) };
      TM.trackGeometry(T, s0, s1, o);
      TM.structureGeometry(T, s0, s1, 'all', o);
      // (Central's model hangs its wires from the deck: no masts through its platforms)
      if (T.electrified !== 'no' && T.electrified !== '' && T.gauge !== '1435' && !inCentralHall(T.x[r.i0], T.z[r.i0]) && !inCentralHall(T.x[r.i1], T.z[r.i1])) TM.mastGeometry(T, s0, s1, { ...o, catenary: net.tracks.includes(T) });
      for (const c of TM.structureColliders(T, s0, s1, o)) cols.push(c);
      yield;
    }
    // (the line model has every modelled mouth's face and throat - src/rail/throat.js: here only the mound and the solids)
    for (const st of C.portals) { const mound = moundFor(st); TM.portalGeometry(st, { into: B, mound, faceless: modelled(st) }); for (const c of TM.portalColliders(st, { mound })) cols.push(c); }
    for (const x of C.crossings) TM.crossingGeometry(x.T, x.s, x.w, { into: B });
    for (const s of C.signals) TM.signalGeometry(s.T, s.s, { into: B, dir: s.dir });
    for (const g of C.gantries) { TM.gantryGeometry(g, { into: B, small: phone || lite }); for (const c of TM.gantryColliders(g)) cols.push(c); }
    for (const c of C.canopies) { TM.enclosureGeometry(c.ring, c.top, { into: B }); cols.push({ ring: c.ring, h: c.top, y0: TM.FOOT - 1, kind: 'canopy' }); }
    // (a passage at street level through a raised platform's walls: South Brisbane's, tools/stations/south_brisbane.py. What's over it stays solid)
    for (const c of cols) if (c.ring) for (const O of OPENINGS) if (ringHits(c.ring, O) || ringHolds(c.ring, O)) c.y0 = Math.max(c.y0 ?? -10, O.top);
    return { geo: B.geometry(), cols };
  }
  // a tunnel mouth at grade in play gets its mound (TM.MOUND) where the ground behind it is open: no road, building or track
  function moundFor(st) {
    if (st.kind !== 'tunnel' || !st.inPlay || st.extra || !(st.y < 1)) return false;
    const F = TM.portalFrame(st);
    for (let u = -F.depth - 1; u > -TM.MOUND.hold - TM.MOUND.len; u -= 2) for (let v = F.w0; v <= F.w1; v += 2) {
      const x = st.x + F.ox * u + F.lx * v, z = st.z + F.oz * u + F.lz * v;
      if (isRoad(x, z) || isWater(x, z) || (W?.surfaceAt && W.surfaceAt(x, z) === 6)) return false;
    }
    return true;
  }
  const runAll = it => { for (;;) { const r = it.next(); if (r.done) return r.value; } };
  const queue = [];                       // [{ it, resolve, reject, signal }]: the chunks being made, oldest first
  const STEP_MS = phone || lite ? 3 : 4;
  function pump(budgetMs) {
    const t0 = performance.now();
    while (queue.length) {
      const job = queue[0];
      if (job.signal?.aborted) { queue.shift(); job.reject(Object.assign(new Error('rail chunk cancelled'), { name: 'AbortError' })); continue; }
      let r; try { r = job.it.next(); } catch (err) { queue.shift(); job.reject(err); continue; }
      if (r.done) { queue.shift(); job.resolve(r.value); }
      if (budgetMs !== Infinity && performance.now() - t0 > budgetMs) break;
    }
  }
  let dirty = false;
  const areas = [];
  for (const C of index.values()) {
    const rect = rectOf(C.key);
    const area = areaSystem({
      name: 'rail', inR: R.inR, outR: R.outR, budgetMB: 1, everyMs, ...(now ? { now } : {}),
      dist: (x, z) => rectDist(rect, x, z),
      create: ({ signal }) => new Promise((resolve, reject) => queue.push({ it: buildChunk(C), resolve, reject, signal })).then(({ geo, cols }) => {
        const live = [];
        if (col) for (const c of cols) live.push(col.addPoly(c.ring, c.h, c.y0));
        stats.made++; dirty = true;
        return { key: C.key, geo, cols: live, tris: TM.trisOf(geo),
          dispose() { if (col) for (const o of live) col.remove(o); live.length = 0; stats.freed++; dirty = true; } };
      }),
    });
    areas.push(area);
  }

  // ---- the merged mesh of the live chunks
  function remerge() {
    dirty = false;
    const geos = [];
    let ncol = 0, tris = 0;
    for (const a of areas) { const c = a.get(); if (c) { geos.push(c.geo); ncol += c.cols.length; tris += c.tris; } }
    if (mesh) { group.remove(mesh); mesh.geometry.dispose(); mesh = null; }
    stats.live = geos.length; stats.colliders = ncol; stats.tris = tris;
    if (geos.length) {
      const g = TM.mergeGeometry(geos);
      stats.verts = g.positions.length / 3;
      mesh = new THREE.Mesh(toBufferGeometry(g), mat);
      mesh.name = 'rail_corridor_near'; mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    } else stats.verts = 0;
    stats.merges++;
  }

  // ---- the far mesh: the Merivale viaducts and the tied arch (made through the same queue, a stretch a step)
  let farMesh = null; const farPts = [];
  for (const f of far) { const P = {}; for (let s = f.lo; s <= f.hi; s += 50) { TM.pointAt(f.T, s, P); farPts.push(P.x, P.z); } }
  // (README section 6: the far mesh <= 2k triangles on a phone, x2 on a desktop - there it is also the bridge you ride over
  //  in the chase view: the rails, the parapets, the contact wire and its masts outside play, a finer rib with a denser
  //  criss-cross of hangers, the tie girders and the wind bracing between the two ribs)
  const farSmall = phone || lite;
  function* buildFar() {
    const B = TM.createBuilder(), ribs = [];
    for (const f of far) {
      const T = f.T, kinds = kindsOf(net, T), [i0, i1] = TM.vertexRange(T, f.lo, f.hi);
      const sd = sidesOf(net, T, i0, i1, sideCache);
      yield;
      const o = { into: B, kinds, far: true, openL: sd.L, openR: sd.R, noPiers: [f.river], avoid: avoidFor(T), pierFoot: (x, z) => (isWater(x, z) ? TM.WATER_FOOT : TM.FOOT) };
      TM.trackGeometry(T, f.lo, f.hi, o);
      TM.structureGeometry(T, f.lo, f.hi, 'all', o);
      const rib = [];
      if (!STATION_MODELS.line) TM.archGeometry(T, f.river[0], f.river[1], 1, 22, { into: B, n: farSmall ? 10 : 16, ribbons: true, hangers: farSmall ? 1 : 2, rib });
      ribs.push(rib);
      TM.farDetailGeometry(T, f.lo, f.hi, { into: B, small: farSmall, kinds, openL: sd.L, openR: sd.R, keep: (x, z) => !inPlay(x, z) });
      if (!farSmall && !STATION_MODELS.line) TM.tieGirderGeometry(T, f.river[0], f.river[1], 1, { into: B });
      yield;
    }
    // the wind bracing across the top between the two ribs (their crowns lean together over the tracks)
    if (!farSmall && ribs.length === 2 && ribs[0].length === ribs[1].length) {
      const [a, b] = ribs, n = a.length - 1;
      for (let k = 3; k <= n - 3; k += 3) {
        const p = a[k], q = b[n - k] && Math.hypot(b[n - k][0] - p[0], b[n - k][2] - p[2]) < Math.hypot(b[k][0] - p[0], b[k][2] - p[2]) ? b[n - k] : b[k];
        B.beam(p[0], p[1] - 0.2, p[2], q[0], q[1] - 0.2, q[2], 0.45, 0.5, TM.COL.arch);
      }
    }
    for (const P of portals) if (P.far) TM.portalGeometry(P.st, { into: B, faceless: modelled(P.st) });
    return B.geometry();
  }
  let farJob = null;
  function farReady(g) {
    if (disposed) return;
    stats.far.tris = TM.trisOf(g);
    farMesh = new THREE.Mesh(toBufferGeometry(g), mat);
    farMesh.name = 'rail_merivale_far'; farMesh.matrixAutoUpdate = false; farMesh.visible = false; farMesh.castShadow = false;
    group.add(farMesh);
  }
  const farDist = (x, z) => { let d = Infinity; for (let i = 0; i < farPts.length; i += 2) { const e = Math.hypot(farPts[i] - x, farPts[i + 1] - z); if (e < d) d = e; } return d; };

  const farAbort = new AbortController();
  const reporter = () => ({ roots: [group] });
  if (budget?.register) budget.register('rail_corridor', reporter);
  let disposed = false;
  const api = {
    update(px, pz) {
      if (disposed) return;
      for (let i = 0; i < areas.length; i++) areas[i].update(px, pz);
      if (far.length && !farJob && farDist(px, pz) < farR + 200) {
        farJob = new Promise((resolve, reject) => queue.push({ it: buildFar(), resolve, reject, signal: farAbort.signal })).then(farReady, () => {});
      }
      if (queue.length) pump(STEP_MS);
      if (dirty && !queue.length) remerge();
      if (farMesh) { const v = farDist(px, pz) < farR; farMesh.visible = v; stats.far.visible = v; }
      stats.draws = (mesh ? 1 : 0) + (farMesh && farMesh.visible ? 1 : 0);
    },
    /** finish every chunk being made now (tests, a teleport's loading screen) */
    flush() { pump(Infinity); if (dirty) remerge(); },
    /** the far mesh's geometry made now (tests) */
    farGeometry: () => (far.length ? runAll(buildFar()) : null),
    get pending() { return queue.length; },
    stats,
    roots: () => [group],
    /** the live chunks (tests and tools): [{ key, geo, cols, tris }] */
    liveChunks: () => areas.map(a => a.get()).filter(Boolean),
    /** a chunk's geometry made now, without making it live (tests: determinism and budgets) */
    chunkGeometry: key => { const C = index.get(key); return C ? runAll(buildChunk(C)) : null; },
    chunkKeys: () => [...index.keys()],
    portals: () => portals.map(p => p.st),
    dispose() {
      if (disposed) return; disposed = true;
      farAbort.abort();
      for (const a of areas) a.dispose();
      pump(Infinity);                     // (cancelled jobs settle: their area systems release what they made)
      if (mesh) { group.remove(mesh); mesh.geometry.dispose(); mesh = null; }
      if (farMesh) { group.remove(farMesh); farMesh.geometry.dispose(); farMesh = null; }
      mat.dispose(); tex.dispose();
      scene?.remove(group);
      budget?.unregister?.('rail_corridor');
      stats.live = 0; stats.draws = 0; stats.colliders = 0;
    },
  };
  scope?.defer?.(() => api.dispose());
  return api;
}
