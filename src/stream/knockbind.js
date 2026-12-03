// Knockable props (src/knock.js) in the baked, streamed city.
// Live, decor's Batcher is tapped (KNOCK.tapBatcher): each knockable prop's batched geometry becomes a vertex range of a
// merged chunk mesh, and knock hides a knocked prop by collapsing that range. Baked, the Batcher drops its geometry, so
// the ranges come from the bake instead (knock.json: for each prop, which cell primitive and which vertices).
// Every primitive holding a knockable prop gets ONE persistent mesh (a slot) for the whole visit: its geometry is the
// real one while the cell is resident and a 'dormant' stand-in (same vertex count, no data) while it is not, so the
// prop's record never points at a disposed mesh. When the cell comes back, props knocked meanwhile are hidden again.
// The prop's own slice of positions / uvs (what knock.js builds a fallen prop from once the cell's copies are gone:
// KnockRuntime.keepBatchSlices on a phone) is taken from the cell the first time it arrives, and kept. A prop knocked
// down in a cell that was never resident (a police car far from the camera) falls with no stand-in drawn.
import * as THREE from '../../vendor/three/three.module.js';

/** a geometry with n vertices' worth of position attribute but no data (src/knock.js writable() fills one on demand) */
function dormant(n) {
  const g = new THREE.BufferGeometry();
  const a = new THREE.BufferAttribute(new Float32Array(3), 3);
  a.count = n; a.array = null;
  g.setAttribute('position', a);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
  return g;
}

/** one range of a prop: knock.js reads r.mesh / start / count / pq | pf / uvs */
class Range {
  constructor(mesh, start, count, cell) { this.mesh = mesh; this.start = start; this.count = count; this.cell = cell; this._pq = null; this._pf = null; this._uvs = null; }
  get pq() { return this._pq || (this._pf ? null : (this._zero ||= new Int16Array(this.count * 3))); }
  set pq(v) { this._pq = v; }
  get pf() { return this._pf; }
  set pf(v) { this._pf = v; }
  get uvs() { return this._uvs; }
  set uvs(v) { this._uvs = v; }
  get known() { return !!(this._pq || this._pf); }
}

/** the prop's slice of a freshly arrived cell's arrays (src/knock.js keepBatchSlices: int16 mm from the prop's point
 *  when it fits, else float32; uvs int16 1/4096ths when they fit, else float32) */
function takeSlice(rec, r) {
  const A = r.mesh.geometry.attributes, P = A.position?.array;
  if (!P) return false;
  const n = r.count, o3 = r.start * 3, q = new Int16Array(n * 3);
  let fits = true;
  for (let i = 0; i < n * 3; i++) {
    const c = i % 3, v = Math.round((P[o3 + i] - (c === 0 ? rec.x : c === 1 ? rec.y : rec.z)) * 1000);
    if (v < -32767 || v > 32767) { fits = false; break; }
    q[i] = v;
  }
  if (fits) r.pq = q; else r.pf = P.slice(o3, o3 + n * 3);
  const U = A.uv?.array;
  if (U) {
    const f = U.slice(r.start * 2, (r.start + n) * 2);
    let small = true; for (let i = 0; i < f.length; i++) if (f[i] >= 7.9 || f[i] <= -7.9) { small = false; break; }
    r.uvs = small ? Int16Array.from(f, v => Math.round(v * 4096)) : f;
  }
  return true;
}

/**
 * @param KNOCK  src/knock.js KNOCK (the registry decor filled while the city was built)
 * @param S      CityStreamer
 * @param data   knock.json: { recs: [[recIndex, k, x, z, [cell, prim, start, count, cell, prim, start, count, ...]], ...] }
 * -> { bound, missed, slots }
 */
export function bindKnock(KNOCK, S, data) {
  // the tags decor's tapped Batcher left pending (it dropped the geometry, so they never resolve) hold every knockable
  // prop's geometry: let them go
  KNOCK._tags?.clear?.(); KNOCK._tagCount = 0;
  for (const rec of KNOCK.recs) { rec.pendingTags = 0; if (rec.ranges.length) rec.ranges = []; }
  const slot = (ci, pi) => {
    const key = ci + ':' + pi;
    let m = S.knockSlots.get(key);
    if (!m) {
      const P = S.man.cells[ci].prims[pi];                      // [ref, cs, ro, cut, verts]
      m = new THREE.Mesh(dormant(P[4]), S.material(P[0]));
      m.castShadow = !!P[1]; m.receiveShadow = true; m.renderOrder = P[2] | 0; m.matrixAutoUpdate = false;
      m.userData.knockSlot = key; m.userData.prim = pi; m.userData.dormant = () => dormant(P[4]);
      S.knockSlots.set(key, m);
    }
    return m;
  };
  S.knockSlotPrim = r => r.mesh.userData.prim;
  const byCell = new Map();                                     // cell -> [rec, ...]
  // the bake's record i is normally this build's record i; when they differ (the city built by another JS engine:
  // WebKit's maths makes a few props differently from the Chrome that baked it, which shifts every index after them)
  // the record is found by its kind and position instead
  const at = new Map(), key = (k, x, z) => k + '|' + Math.round(x * 20) + '|' + Math.round(z * 20);
  const near = (k, x, z) => {
    if (!at.size) for (const r of KNOCK.recs) { const kk = key(r.k, r.x, r.z); const l = at.get(kk); if (l) l.push(r); else at.set(kk, [r]); }
    const i = Math.round(x * 20), j = Math.round(z * 20);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const r of at.get(k + '|' + (i + di) + '|' + (j + dj)) || []) {
      if (!used.has(r) && Math.abs(r.x - x) <= 0.02 && Math.abs(r.z - z) <= 0.02) return r;
    }
    return null;
  };
  const used = new Set();
  let bound = 0, missed = 0, moved = 0;
  for (const [ri, k, x, z, flat] of data.recs) {
    let rec = KNOCK.recs[ri];
    if (!rec || used.has(rec) || rec.k !== k || Math.abs(rec.x - x) > 0.02 || Math.abs(rec.z - z) > 0.02) { rec = near(k, x, z); if (rec) moved++; }
    if (!rec) { missed++; continue; }
    used.add(rec);
    const ranges = [];
    for (let i = 0; i < flat.length; i += 4) ranges.push(new Range(slot(flat[i], flat[i + 1]), flat[i + 2], flat[i + 3], flat[i]));
    rec.ranges = ranges; rec.brokenTags = false;
    for (const ci of new Set(ranges.map(r => r.cell))) { const l = byCell.get(ci); if (l) l.push(rec); else byCell.set(ci, [rec]); }
    bound++;
  }
  KNOCK.version++;
  const stats = { bound, missed, moved, slots: S.knockSlots.size, slices: 0, rehidden: 0 };
  // every range of a cell, in a fixed order: the cell worker takes their slices while it decodes the cell
  // (src/stream/celldecode.js), so their arrival costs the main thread nothing per vertex
  const reqRanges = new Map(), reqFlat = new Map();
  for (const [ci, recs] of byCell) {
    const list = [], flat = [];
    for (const rec of recs) for (const r of rec.ranges) if (r.cell === ci) {
      list.push(r);
      flat.push(S.knockSlotPrim(r), r.start, r.count, rec.x, rec.y, rec.z);
    }
    reqRanges.set(ci, list); reqFlat.set(ci, flat);
  }
  S.knockReq = ci => reqFlat.get(ci) || null;
  // a cell arriving (nothing has drawn it yet): the props' slices kept (the first time), and the props knocked down
  // meanwhile hidden again (src/knock.js _hide: every vertex of the range onto the first)
  S.onLive.push(c => {
    const recs = byCell.get(c.i); if (!recs) return;
    const list = reqRanges.get(c.i), sl = c.slices;
    if (sl && sl.length === list.length) {
      for (let i = 0; i < list.length; i++) { const r = list[i], v = sl[i]; if (r.known || !v) continue; if (v.pq) r.pq = v.pq; else r.pf = v.pf; if (v.uvs) r.uvs = v.uvs; stats.slices++; }
    }
    for (const rec of recs) for (const r of rec.ranges) {
      if (r.cell !== c.i) continue;
      if (!r.known && takeSlice(rec, r)) stats.slices++;          // (no worker slices: from the arrays, here)
      if (!rec.savedPos) continue;
      const a = r.mesh.geometry.attributes.position, arr = a.array;
      if (!arr) continue;
      const s3 = r.start * 3, n3 = r.count * 3, x0 = arr[s3], y0 = arr[s3 + 1], z0 = arr[s3 + 2];
      for (let i = 3; i < n3; i += 3) { arr[s3 + i] = x0; arr[s3 + i + 1] = y0; arr[s3 + i + 2] = z0; }
      a.needsUpdate = true; stats.rehidden++;
    }
  });
  // dormant slots that knock wrote a temporary array into (a prop knocked in a cell that isn't resident): only scratch -
  // nothing draws a dormant slot - so it goes (the record keeps its saved positions)
  let tick = 0;
  S.onTick = () => {
    if (++tick % 60) return;
    for (const m of S.knockSlots.values()) if (!m.parent) { const a = m.geometry.attributes.position; if (a.array) a.array = null; }
  };
  S.knockStats = stats;
  return stats;
}
