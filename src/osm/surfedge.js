// The kerb line inside the 1 m surface raster (W.surf): sub-cell edges, so the gameplay ground follows the drawn kerb.
//
// The raster is 1 m cells, so a diagonal kerb was a staircase in everything that reads it - road or footpath (isRoad,
// walkable, the crowd and the traffic), the ground height (the 12 cm kerb step, the cars' street level: busjack GY) -
// while the kerb drawn by src/osm/ground.js (the planar partition's exact wall pieces) is a straight line. The player felt
// phantom bumps and steps a cell away from the kerb; the F6 dev view showed red mismatches all along.
//
// Each raster cell a kerb crosses (or that lies wholly on the wrong side of one, within REACH m) gets ONE line: the kerb
// piece nearest the cell centre, as a half-plane in cell-local coordinates, and the code on each side of it. A lookup
// stays O(1): a bit per cell says "this cell has an edge" (the same Uint32 words a rank table counts, so the entry is
// found without a search), then one dot product picks the side. Every other cell is the raster as before.
//
// Made at the END of the city build (src/osm/index.js), after every builder has painted the raster and placed what it
// placed on the raw cells: the builders' results (routes, spawns, props, the fence) are unchanged; only the runtime
// queries see the refined edge. The bake captures it as the gameplay data's 'surfedge' section (src/stream/gamedata.js);
// a phone reads it and never runs this build.
//
// E = { n, bits: Uint32Array (1 bit per raster cell), rank: Uint32Array (set bits before each block of RB words),
//       nrm: Int8Array 2n (the unit normal x 127, pointing to the 'pos' side), d: Int16Array n (mm, from the cell centre),
//       code: Uint8Array n (pos code | neg code << 4), stats }   - 5 bytes a cell, + 1 bit a raster cell
// (the normal in 8 bits: its direction is good to ~0.5 degree, under 4 mm anywhere in the cell)
// W.surfaceAt(x, z) inside an edge cell: s = n.(p - centre) - d; s >= 0 -> pos code (the road), else neg (the footpath).
// Lookup cost: a bit test everywhere; in an edge cell a popcount over at most RB words and one dot product.

export const REACH = 1.0;                 // m: cells whose centre is within this of a kerb piece are looked at
export const RB = 8;                      // words (of 32 cells) per rank block
const ROADK = new Uint8Array(16); ROADK[2] = 1; ROADK[8] = 1;                       // road, busway (level 0)
const FOOTK = new Uint8Array(16); for (const c of [3, 4, 5, 9, 11, 12, 13]) FOOTK[c] = 1;   // the land at 0.12 people walk on
// building, deck: 0.12 too, but not the kerb's to change - such a cell only gets the road on the kerb's road side (the 1 m
// raster runs a building's or a deck's cells up to a metre past its drawn edge); its own side stays as it is
const KEEPK = new Uint8Array(16); KEEPK[6] = 1; KEEPK[7] = 1;
const NQ = 127;

function grow(a, T) { const b = new T(a.length * 2); b.set(a); return b; }
export function popcount32(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
/** the entry index of raster cell i (its bit must be set) */
export function edgeIndex(E, i) {
  const bits = E.bits, w = i >>> 5;
  let k = E.rank[(w / RB) | 0];
  for (let j = w - (w % RB); j < w; j++) k += popcount32(bits[j]);
  return k + popcount32(bits[w] & ((1 << (i & 31)) - 1));
}

/**
 * kerbs: Float64Array / array of [x0, z0, x1, z1, nx, nz] per drawn kerb piece (n: towards the road), from buildGround.
 * W: the world after the whole city build (its raster as the builders left it). -> E (above)
 */
export function buildSurfEdge(W, kerbs, why = null) {
  const S = W.S || W.meta.surface, SX0 = S.x0, SZ0 = S.z0, SW = S.w, SH = S.h, surf = W.surf, N = SW * SH;
  const PB = W.bbox, RBm = W.riverBridges || null;
  const stats = { pieces: 0, candidates: 0, entries: 0, noRoad: 0, noFoot: 0, agree: 0, otherCode: 0 };
  // 1. every cell within REACH of a piece -> the nearest piece; and the bits of pieces inside each cell (clipped to it)
  // (cell -> slot: an open-addressing table, keys + 1; the slots: best distance, piece, first crossing)
  let cap = 1 << 20, sh = 12, keys = new Int32Array(cap), vals = new Int32Array(cap);
  const slotOf = (k) => {
    let h = Math.imul(k, 0x9e3779b1) >>> sh;
    for (;;) { const q = keys[h]; if (q === 0) return -1 - h; if (q === k + 1) return vals[h]; h = (h + 1) & (cap - 1); }
  };
  const rehash = () => {
    const ok = keys, ov = vals; cap *= 2; sh--; keys = new Int32Array(cap); vals = new Int32Array(cap);
    for (let h = 0; h < ok.length; h++) if (ok[h]) { const r = slotOf(ok[h] - 1); keys[-1 - r] = ok[h]; vals[-1 - r] = ov[h]; }
  };
  let bestD = new Float32Array(1 << 18), bestP = new Int32Array(1 << 18), head = new Int32Array(1 << 18), cellOf = new Int32Array(1 << 18), ns = 0;
  let cr = new Float64Array(1 << 20), crNext = new Int32Array(1 << 18), crP = new Int32Array(1 << 18), nc = 0;   // crossings: ax, az, bx, bz
  const nP = (kerbs.length / 6) | 0, kn = new Float64Array(nP * 2);   // (the pieces' unit normals)
  for (let p = 0; p < nP; p++) { const a = kerbs[p * 6 + 4], b = kerbs[p * 6 + 5], l = Math.sqrt(a * a + b * b) || 1; kn[p * 2] = a / l; kn[p * 2 + 1] = b / l; }
  for (let p = 0; p < nP; p++) {
    const x0 = kerbs[p * 6], z0 = kerbs[p * 6 + 1], x1 = kerbs[p * 6 + 2], z1 = kerbs[p * 6 + 3];
    if (Math.max(x0, x1) < PB.x0 - 2 || Math.min(x0, x1) > PB.x1 + 2 || Math.max(z0, z1) < PB.z0 - 2 || Math.min(z0, z1) > PB.z1 + 2) continue;
    stats.pieces++;
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1e-12;
    const ja = Math.max(0, Math.floor(Math.min(z0, z1) - REACH) - SZ0), jb = Math.min(SH - 1, Math.floor(Math.max(z0, z1) + REACH) - SZ0);
    for (let j = ja; j <= jb; j++) {
      // (this row's cells: the piece's x where its z is within REACH of the row's centre line, widened by REACH)
      const cz0 = SZ0 + j + 0.5;
      let ta = 0, tb = 1;
      if (Math.abs(dz) > 1e-9) { ta = (cz0 - REACH - z0) / dz; tb = (cz0 + REACH - z0) / dz; if (ta > tb) { const q = ta; ta = tb; tb = q; } ta = ta < 0 ? 0 : ta; tb = tb > 1 ? 1 : tb; if (ta > tb) continue; }
      const xa = x0 + dx * ta, xb = x0 + dx * tb;
      const ia = Math.max(0, Math.floor(Math.min(xa, xb) - REACH) - SX0), ib = Math.min(SW - 1, Math.floor(Math.max(xa, xb) + REACH) - SX0);
      for (let i = ia; i <= ib; i++) {
      const cx = SX0 + i + 0.5, cz = cz0;
      let t = ((cx - x0) * dx + (cz - z0) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x0 + dx * t - cx, ez = z0 + dz * t - cz, d = Math.sqrt(ex * ex + ez * ez);
      if (d > REACH) continue;
      const k = j * SW + i;
      let s = slotOf(k);
      if (s < 0) {
        if (ns === bestD.length) { bestD = grow(bestD, Float32Array); bestP = grow(bestP, Int32Array); head = grow(head, Int32Array); cellOf = grow(cellOf, Int32Array); }
        keys[-1 - s] = k + 1; vals[-1 - s] = ns; s = ns++; bestD[s] = Infinity; head[s] = -1; cellOf[s] = k;
        if (ns * 2 > cap) rehash();
      }
      if (d < bestD[s]) { bestD[s] = d; bestP[s] = p; }
      // the piece clipped to the cell square (Liang-Barsky)
      if (d > 0.7072) continue;
      let u0 = 0, u1 = 1;
      if (Math.abs(dx) > 1e-12) { let ra = (cx - 0.5 - x0) / dx, rb = (cx + 0.5 - x0) / dx; if (ra > rb) { const w = ra; ra = rb; rb = w; } if (ra > u0) u0 = ra; if (rb < u1) u1 = rb; }
      else if (x0 < cx - 0.5 || x0 > cx + 0.5) continue;
      if (Math.abs(dz) > 1e-12) { let ra = (cz - 0.5 - z0) / dz, rb = (cz + 0.5 - z0) / dz; if (ra > rb) { const w = ra; ra = rb; rb = w; } if (ra > u0) u0 = ra; if (rb < u1) u1 = rb; }
      else if (z0 < cz - 0.5 || z0 > cz + 0.5) continue;
      if ((u1 - u0) * Math.sqrt(L2) < 1e-3) continue;
      if (nc === crP.length) { cr = grow(cr, Float64Array); crNext = grow(crNext, Int32Array); crP = grow(crP, Int32Array); }
      cr[nc * 4] = x0 + dx * u0; cr[nc * 4 + 1] = z0 + dz * u0; cr[nc * 4 + 2] = x0 + dx * u1; cr[nc * 4 + 3] = z0 + dz * u1;
      crP[nc] = p; crNext[nc] = head[s]; head[s] = nc; nc++;
      }
    }
  }
  keys = vals = null;
  stats.candidates = ns; stats.crossings = nc;
  // 2. per cell: the line, the codes on its two sides, and whether it changes any of the cell's answers
  // (in cell order: the entries' order is the bits' order)
  const order = new Float64Array(ns); for (let s = 0; s < ns; s++) order[s] = cellOf[s] * 4194304 + s;   // (cell x 2^22 + slot: exact in a double)
  order.sort();
  const cells = new Int32Array(ns), slots = new Int32Array(ns);
  for (let q = 0; q < ns; q++) { const s = order[q] % 4194304; slots[q] = s; cells[q] = cellOf[s]; }
  const outCell = new Int32Array(cells.length), outN = new Int8Array(cells.length * 2), outD = new Int16Array(cells.length), outCode = new Uint8Array(cells.length);
  let n = 0;
  const raw = (x, z) => {
    const i = Math.floor(x) - SX0, j = Math.floor(z) - SZ0;
    return i >= 0 && i < SW && j >= 0 && j < SH ? surf[j * SW + i] : 0;
  };
  const STEPS = [0.5, 0.8, 1.1, 1.5, 2.0, 2.6];
  const ends = [];
  for (let q = 0; q < ns; q++) {
    const k = cells[q], c0 = surf[k];
    if (!ROADK[c0] && !FOOTK[c0] && !KEEPK[c0]) continue;
    const sl = slots[q], i = k % SW, j = (k / SW) | 0, cx = SX0 + i + 0.5, cz = SZ0 + j + 0.5;
    // the line: the kerb's chord across the cell (a curve's pieces, or the one piece), else the nearest piece's line
    const p = bestP[sl];
    let nx = kn[p * 2], nz = kn[p * 2 + 1], lx = kerbs[p * 6], lz = kerbs[p * 6 + 1];
    if (head[sl] >= 0) {
      let best = -1, bl = 0;
      for (let c = head[sl]; c >= 0; c = crNext[c]) { const ex = cr[c * 4 + 2] - cr[c * 4], ez = cr[c * 4 + 3] - cr[c * 4 + 1], l = Math.sqrt(ex * ex + ez * ez); if (l > bl) { bl = l; best = c; } }
      const mp = crP[best], mx = kn[mp * 2], mz = kn[mp * 2 + 1];
      ends.length = 0;
      for (let c = head[sl]; c >= 0; c = crNext[c]) {
        const r = crP[c]; if (kn[r * 2] * mx + kn[r * 2 + 1] * mz < 0.5) continue;   // (another kerb: the far side of a narrow median)
        // (and only the same kerb line: not a jog in it, a build-out's kerb parallel to it)
        const ox = cr[best * 4], oz = cr[best * 4 + 1];
        if (Math.abs((cr[c * 4] - ox) * mx + (cr[c * 4 + 1] - oz) * mz) > 0.2 || Math.abs((cr[c * 4 + 2] - ox) * mx + (cr[c * 4 + 3] - oz) * mz) > 0.2) continue;
        ends.push(cr[c * 4], cr[c * 4 + 1], cr[c * 4 + 2], cr[c * 4 + 3]);
      }
      let ax = cr[best * 4], az = cr[best * 4 + 1], bx = cr[best * 4 + 2], bz = cr[best * 4 + 3], dd = bl * bl;
      for (let u = 0; u < ends.length; u += 2) for (let v = u + 2; v < ends.length; v += 2) {
        const ex = ends[u] - ends[v], ez = ends[u + 1] - ends[v + 1], e2 = ex * ex + ez * ez;
        if (e2 > dd) { dd = e2; ax = ends[u]; az = ends[u + 1]; bx = ends[v]; bz = ends[v + 1]; }
      }
      const cl = Math.sqrt(dd);
      if (cl > 0.05) { nx = (bz - az) / cl; nz = -(bx - ax) / cl; if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; } lx = ax; lz = az; }
      else { nx = mx; nz = mz; lx = cr[best * 4]; lz = cr[best * 4 + 1]; }
      stats.chord = (stats.chord || 0) + 1;
    }
    // d: the line's offset from the cell centre (s = n.(p - centre) - d; s >= 0 on the road side)
    const d = nx * (lx - cx) + nz * (lz - cz);
    if (Math.abs(d) > 30) continue;
    const qx = cx + nx * d, qz = cz + nz * d;                 // (the centre's foot on the line)
    // the codes either side: the raster's own a little way out from the kerb (past the staircase)
    // (the cell keeps its own code on its own side)
    let road = ROADK[c0] ? c0 : 0, foot = ROADK[c0] ? 0 : c0;
    // does the line change any answer in the cell? (its extremes over the square: the corners)
    const h = 0.5 * (Math.abs(nx) + Math.abs(nz)), sMin = -h - d, sMax = h - d;
    if (ROADK[c0] ? sMin >= 0 : sMax < 0) { stats.agree++; if (why) why.set(k, 'agree'); continue; }
    // the other side's code: the raster's own a little way out from the kerb (past the staircase)
    for (let s = 0; s < STEPS.length && !road; s++) { const c = raw(qx + nx * STEPS[s], qz + nz * STEPS[s]); if (ROADK[c]) road = c; }
    for (let s = 0; s < STEPS.length && !foot; s++) { const c = raw(qx - nx * STEPS[s], qz - nz * STEPS[s]); if (FOOTK[c]) foot = c; }
    // (no footpath in the raster on the kerb's far side, but a building or deck right there: that, at 0.12 like the kerb top)
    if (!foot) { const c = raw(qx - nx * 0.5, qz - nz * 0.5); if (KEEPK[c]) foot = c; }
    if (!road) { stats.noRoad++; if (why) why.set(k, 'noRoad'); continue; }
    if (!foot) { stats.noFoot++; if (why) why.set(k, 'noFoot'); continue; }
    if (RBm !== null && RBm.maskAt(cx, cz)) continue;          // (a river bridge's raised span: its deck decides there)
    outCell[n] = k;
    outN[n * 2] = Math.round(nx * NQ); outN[n * 2 + 1] = Math.round(nz * NQ); outD[n] = Math.round(d * 1000);
    outCode[n] = road | (foot << 4);
    n++;
  }
  // 3. the bit per cell and the rank blocks
  const NW = (N + 31) >>> 5, bits = new Uint32Array(NW), rank = new Uint32Array(Math.ceil(NW / RB) + 1);
  for (let e = 0; e < n; e++) { const k = outCell[e]; bits[k >>> 5] |= 1 << (k & 31); }
  let acc = 0;
  for (let w = 0; w < NW; w++) { if (w % RB === 0) rank[w / RB] = acc; acc += popcount32(bits[w]); }
  rank[rank.length - 1] = acc;
  stats.entries = n;
  stats.bytes = bits.byteLength + rank.byteLength + n * 5;
  return { n, bits, rank, nrm: outN.slice(0, n * 2), d: outD.slice(0, n), code: outCode.slice(0, n), stats };
}
