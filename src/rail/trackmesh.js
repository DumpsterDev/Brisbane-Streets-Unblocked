// The city trains' static corridor as geometry (stage 1, 2026-11-01; the contract is src/rail/README.md section 7 B).
// Pure: no three.js, no DOM - the runtime corridor (src/rail/corridor.js), the stations (src/rail/stations.js) and, at
// stage 2, the city bake all draw from these. Every generator fills a builder (or makes its own) and hands back flat
// typed arrays { positions (Float32 xyz), normals (Int8 xyz, normalised), uvs (Float32 uv), colors (Uint8 rgb,
// normalised), indices (Uint32) } for one vertex-coloured material whose map is bedTexture() below.
//
//   trackGeometry(T, s0, s1, opts)        ballast bed (the concrete sleepers ~0.65 m apart are painted into the bed's
//                                         texture: no triangles), two rails (three on the dual gauge), at the rail top y
//   structureGeometry(T, s0, s1, kind, o) embankment retaining walls / viaduct and bridge decks with their piers
//   structureColliders(T, s0, s1, o)      the solids a walker meets: embankment sides (where they are over a walker's
//                                         head), piers -> [{ ring, h, y0 }] (src/physics.js addPoly)
//   mastGeometry(T, s0, s1, o)            OHLE: a mast every MAST m (on s multiples, so chunks agree) on its footing, its
//                                         cantilever (bracket, stay, registration arm), the contact wire and (opts.catenary,
//                                         the line tracks) the messenger sagging between the masts on its droppers
//   platformGeometry(face, o)             a platform face's decks: paving (paver bands, a guidance strip), the white
//                                         coping and the yellow tactile strip along the track edge, the walls down
//   portalGeometry(structure, o)          a headwall with a dark recess facing `yaw` (out of the hidden span); the
//                                         Convention Centre's ('covered') are framed openings in its wall
//   portalColliders(structure, o)         the headwall's footprint (the opening too: nobody walks into a tunnel)
//   crossingGeometry / signalGeometry / archGeometry / enclosureGeometry (a baked canopy boxed in: corridor.js)
//   gantryGeometry(g, o)                  a yard's lattice portal: two square lattice masts outside the outer tracks, a
//                                         box-truss boom across them, a drop tube and registration arm over each track
//                                         (Roma St's throats: corridor.js plans where), gantryColliders(g) their feet
// Conventions (README section 1): x east, z south, y up; left of travel = (dz, -dx); a track's y is its rail top.

export const SLEEPER = 0.65;          // m between concrete sleeper centres (the bed texture repeats once per sleeper)
export const MAST = 50;               // m between OHLE masts
export const PIER = 32;               // m between viaduct / bridge piers
export const GROUND = 0.12;           // the game's footpath level (src/osm/data.js FOOT_Y): the city is flat
export const FOOT = -0.3;             // walls and piers go this far down (under roads, footpaths and the bed)
export const WATER_FOOT = -2.6;       // ... and into the river (WATER_Y -1.8)
export const RAIL = { w: 0.07, h: 0.13 };
export const BED = { top: -0.14, half: 1.5, foot: 2.0, raisedFoot: 1.9 };          // relative to the rail top
export const DECK = { top: -0.3, half: 2.4, depth: 1.0, girder: 0.55, parapet: 0.35 };
export const EMB = { half: 3.0, top: -0.3, colliderMin: 1.2 };                  // colliders only where over 1.2 m high
export const PLAT = { coping: 0.3, tactile: 0.5 };

// the texture (bedTexture): u 0..0.5 the bed with a sleeper across each repeat, 0.5..0.75 plain ballast, 0.75..1 white
export const UV = Object.freeze({ white: [0.875, 0.5], ballast: 0.625, bed0: 0.0, bed1: 0.5 });
export const TEX = Object.freeze({ w: 256, h: 64 });

const c = hex => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
export const COL = Object.freeze({
  tex: c(0xffffff), ballast: c(0x7a736a), cess: c(0x6d675f), railTop: c(0xc9c7c1), railSide: c(0x6e4b36),
  wall: c(0xa9a59c), deck: c(0xb3afa6), deckUnder: c(0x8f8b83), girder: c(0x7f868c), pier: c(0xa4a097),
  fascia: c(0xbdb9b0), soffit: c(0x8a8780),
  mast: c(0xa9afb2), mastDark: c(0x6f7578), footing: c(0x9d9a93), wire: c(0x2b2b2b), headwall: c(0x8c887f), dark: c(0x070707), reveal: c(0x3a3835),
  crossing: c(0x4b4a47), signal: c(0x1e1f21), red: c(0xd02020), arch: c(0xc9cdd0), hanger: c(0xb4b9bd),
  pave: c(0xa7a49d), coping: c(0xe6e4dc), tactile: c(0xe8c21b), grass: c(0x6c8a46), kerb: c(0x9b978e),
});
/** the planted mound over a tunnel's mouth at grade in a plaza (corridor.js passes it): m behind the headwall, sloping
 *  from its coping down to the ground - so a portal reads as the line diving under the ground, not a box standing there */
export const MOUND = Object.freeze({ len: 22, step: 4, hold: 17 });   // (hold: m level over the throat first - the line model's bore under it, src/rail/throat.js)

// ------------------------------------------------------------------------------------------------ the builder
/** white: the uv of a white texel in the material's map (the corridor's bed texture by default) */
export function createBuilder(white = UV.white) {
  const P = [], N = [], U = [], C = [], I = [];
  let nv = 0;
  const B = {
    white,
    get verts() { return nv; },
    get tris() { return I.length / 3; },
    vert(x, y, z, nx, ny, nz, u, v, col) { P.push(x, y, z); N.push(nx, ny, nz); U.push(u, v); C.push(col[0], col[1], col[2]); return nv++; },
    /** a triangle a b c, wound so its face looks along (hx, hy, hz) */
    tri(a, b, c3, hx, hy, hz) {
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
      const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az, vx = P[c3 * 3] - ax, vy = P[c3 * 3 + 1] - ay, vz = P[c3 * 3 + 2] - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * hx + ny * hy + nz * hz < 0) I.push(a, c3, b); else I.push(a, b, c3);
    },
    /** a flat quad (corners in order round it) facing hint h [x, y, z]; uvs: [[u, v] x 4] or null (the white texel) */
    quad(a, b, c3, d, h, col, uvs = null) {
      let nx = (b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]);
      let ny = (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]);
      let nz = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
      if (nx * h[0] + ny * h[1] + nz * h[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny /= L; nz /= L;
      const W = B.white, q = [a, b, c3, d], ids = [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) { const p = q[k], t = uvs ? uvs[k] : W; ids[k] = B.vert(p[0], p[1], p[2], nx, ny, nz, t[0], t[1], col); }
      B.tri(ids[0], ids[1], ids[2], nx, ny, nz); B.tri(ids[0], ids[2], ids[3], nx, ny, nz);
    },
    /** an oriented box: centre (cx, cz), along the unit (ax, az) half-length hl, across half-width hw, y0..y1.
     *  faces: a string of the faces to draw (t top, b bottom, f front +along, k back, l left, r right) */
    box(cx, cz, ax, az, hl, hw, y0, y1, col, faces = 'tflkr') {
      const lx = az, lz = -ax;                                  // (left of the along direction)
      const pt = (u, v, y) => [cx + ax * u + lx * v, y, cz + az * u + lz * v];
      const A = pt(hl, hw, y0), Bq = pt(hl, -hw, y0), Cq = pt(-hl, -hw, y0), D = pt(-hl, hw, y0);
      const E = pt(hl, hw, y1), F = pt(hl, -hw, y1), G = pt(-hl, -hw, y1), H = pt(-hl, hw, y1);
      if (faces.includes('t')) B.quad(E, F, G, H, [0, 1, 0], col);
      if (faces.includes('b')) B.quad(A, Bq, Cq, D, [0, -1, 0], col);
      if (faces.includes('f')) B.quad(A, Bq, F, E, [ax, 0, az], col);
      if (faces.includes('k')) B.quad(D, Cq, G, H, [-ax, 0, -az], col);
      if (faces.includes('l')) B.quad(A, D, H, E, [lx, 0, lz], col);
      if (faces.includes('r')) B.quad(Bq, Cq, G, F, [-lx, 0, -lz], col);
    },
    /** a box between two points (a beam, a rib, a hanger): section w x h, its "up" kept vertical */
    beam(x0, y0, z0, x1, y1, z1, w, h, col) {
      const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz);
      let lx = 1, lz = 0; if (L > 1e-6) { lx = dz / L; lz = -dx / L; }
      const hw = w / 2, hh = h / 2;
      const p = (x, y, z, v, u) => [x + lx * v, y + u, z + lz * v];
      const a0 = p(x0, y0, z0, hw, hh), b0 = p(x0, y0, z0, -hw, hh), c0 = p(x0, y0, z0, -hw, -hh), d0 = p(x0, y0, z0, hw, -hh);
      const a1 = p(x1, y1, z1, hw, hh), b1 = p(x1, y1, z1, -hw, hh), c1 = p(x1, y1, z1, -hw, -hh), d1 = p(x1, y1, z1, hw, -hh);
      B.quad(a0, a1, b1, b0, [0, 1, 0], col); B.quad(d0, d1, c1, c0, [0, -1, 0], col);
      B.quad(a0, a1, d1, d0, [lx, 0, lz], col); B.quad(b0, b1, c1, c0, [-lx, 0, -lz], col);
    },
    geometry() {
      const n = new Int8Array(N.length);
      for (let i = 0; i < N.length; i++) n[i] = Math.round(N[i] * 127);
      return { positions: Float32Array.from(P), normals: n, uvs: Float32Array.from(U), colors: Uint8Array.from(C), indices: Uint32Array.from(I) };
    },
  };
  return B;
}
export const trisOf = g => (g ? g.indices.length / 3 : 0);
/** one geometry from several (index offsets added) */
export function mergeGeometry(list) {
  let nv = 0, ni = 0;
  for (const g of list) if (g) { nv += g.positions.length / 3; ni += g.indices.length; }
  const out = { positions: new Float32Array(nv * 3), normals: new Int8Array(nv * 3), uvs: new Float32Array(nv * 2), colors: new Uint8Array(nv * 3), indices: new Uint32Array(ni) };
  let v = 0, i = 0;
  for (const g of list) {
    if (!g) continue;
    const n = g.positions.length / 3;
    out.positions.set(g.positions, v * 3); out.normals.set(g.normals, v * 3); out.uvs.set(g.uvs, v * 2); out.colors.set(g.colors, v * 3);
    for (let k = 0; k < g.indices.length; k++) out.indices[i + k] = g.indices[k] + v;
    v += n; i += g.indices.length;
  }
  return out;
}
/** a stable hash of a geometry (determinism tests) */
export function geometryHash(g) {
  let h = 2166136261 >>> 0;
  const mix = v => { h ^= v; h = Math.imul(h, 16777619) >>> 0; };
  for (const a of [g.positions, g.uvs]) for (let i = 0; i < a.length; i++) mix(Math.round(a[i] * 1000) | 0);
  for (const a of [g.normals, g.colors, g.indices]) for (let i = 0; i < a.length; i++) mix(a[i] | 0);
  return h.toString(16);
}

/** the bed / ballast / white texture as RGBA bytes (TEX.w x TEX.h; v repeats once per sleeper; row 0 is v = 0): the
 *  blue-grey ballast of the photos (Roma St, South Brisbane: stones, brown with brake dust between the rails), a light
 *  concrete sleeper with its rail pads and the dark fastening clips each side of each rail */
export function bedTexture(w = TEX.w, h = TEX.h) {
  const px = new Uint8Array(w * h * 4);
  let seed = 12345; const R = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // (stones: a cell noise, 3 px cells, wrapping in v so the repeat has no seam)
  const cw = Math.ceil(w / 3), ch = Math.ceil(h / 3), cells = new Float32Array(cw * ch);
  for (let i = 0; i < cells.length; i++) cells[i] = R();
  const bedW = w / 2, mpp = 3 / bedW, s0 = Math.round(h * 0.33), s1 = s0 + Math.round(h * 0.34);   // (a sleeper ~0.22 m of the 0.65 m repeat)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4; let r, g, b;
    if (x >= w * 0.75) { r = g = b = 255; }
    else {
      const cell = cells[(Math.floor(y / 3) % ch) * cw + Math.floor(x / 3)], n = (R() - 0.5) * 26 + (cell - 0.5) * 70;
      r = 116 + n; g = 113 + n * 0.98; b = 108 + n * 0.95;                // (blue-grey stones, speckled)
      if (cell > 0.86) { r += 22; g += 20; b += 16; }                     // (a few pale stones)
      if (x < bedW) {
        const u = (x + 0.5) * mpp - 1.5;                                  // (m across the bed top, -1.5..1.5)
        const au = Math.abs(u), inner = au < 0.53;
        if (inner || Math.abs(au - 0.57) < 0.12) { r = r * 0.9 + 14; g = g * 0.86 + 6; b = b * 0.8; }   // (brake dust, rust brown between the rails)
        if (au < 1.05 && y >= s0 && y < s1) {                             // the concrete sleeper
          const edge = y === s0 || y === s1 - 1, end = au > 0.98;
          const t = edge ? 0.78 : end ? 0.86 : 1, sp = (R() - 0.5) * 10;
          r = 178 * t + sp; g = 175 * t + sp; b = 167 * t + sp;
          if (Math.abs(au - 0.57) < 0.075) { r = g = b = 46; }             // (the rail pad under the rail)
          else if (Math.abs(au - 0.57) < 0.13 && y > s0 + 3 && y < s1 - 4) { r = 58; g = 60; b = 64; }   // (the clips, both sides)
        } else if (Math.abs(au - 0.57) < 0.05 && (y < s0 || y >= s1)) { r *= 0.55; g *= 0.52; b *= 0.5; }   // (the rail's shadow)
      }
    }
    px[k] = Math.max(0, Math.min(255, r)); px[k + 1] = Math.max(0, Math.min(255, g)); px[k + 2] = Math.max(0, Math.min(255, b)); px[k + 3] = 255;
  }
  return px;
}

// ------------------------------------------------------------------------------------------------ paths
/** a track's structure per vertex: the RLE `structure` of a line track decoded, else from its height ('grade' when the
 *  rail is within 1.2 m of the ground, 'viaduct' over it: the extras' raised stretches beside the line, see corridor.js) */
export function structureKinds(T) {
  if (T._kinds) return T._kinds;
  const n = T.n, k = new Array(n);
  if (Array.isArray(T.structure)) {
    const r = T.structure;
    for (let q = 0; q < r.length; q++) { const e = q + 1 < r.length ? r[q + 1][0] : n; for (let i = r[q][0]; i < e; i++) k[i] = r[q][1]; }
  } else for (let i = 0; i < n; i++) k[i] = T.y[i] - GROUND > 1.2 ? 'viaduct' : 'grade';
  for (let i = 0; i < n; i++) if (T.hid[i]) k[i] = '';
  return (T._kinds = k);
}
const raised = k => k === 'embankment' || k === 'viaduct' || k === 'bridge';
const deckKind = k => k === 'viaduct' || k === 'bridge';
/** the vertex range [i0, i1] of T between s0 and s1 (snapped to vertices) */
export function vertexRange(T, s0, s1) {
  const S = T.S, n = T.n;
  let i0 = 0; while (i0 < n - 1 && S[i0] < s0 - 1e-6) i0++;
  let i1 = n - 1; while (i1 > 0 && S[i1] > s1 + 1e-6) i1--;
  return [i0, i1];
}
/** runs [a, b] of drawn segments (both ends in view) inside [i0, i1], split where `same(i, i + 1)` is false */
function runs(T, i0, i1, same) {
  // (a run's class is its first vertex's; the segment where the class changes ends the run, the next starts on its far vertex)
  const out = []; let a = -1;
  for (let i = i0; i < i1; i++) {
    const ok = !T.hid[i] && !T.hid[i + 1];
    if (!ok) { if (a >= 0 && i > a) out.push([a, i]); a = -1; continue; }
    if (a < 0) a = i;
    if (same && i + 1 < i1 && !same(i, i + 1)) { out.push([a, i + 1]); a = i + 1; }
  }
  if (a >= 0 && i1 > a) out.push([a, i1]);
  return out;
}
/** keypoints of [a, b]: a greedy chord fit (lateral / vertical deviation <= tol, segments <= maxLen) */
function decimate(T, a, b, tol, maxLen) {
  const keys = [a]; let k = a;
  while (k < b) {
    let best = k + 1;
    for (let j = k + 2; j <= b; j++) {
      if (T.S[j] - T.S[k] > maxLen) break;
      const ax = T.x[k], az = T.z[k], ay = T.y[k], dx = T.x[j] - ax, dz = T.z[j] - az, dy = T.y[j] - ay, L2 = dx * dx + dz * dz || 1e-9;
      let ok = true;
      for (let m = k + 1; m < j && ok; m++) {
        const t = ((T.x[m] - ax) * dx + (T.z[m] - az) * dz) / L2;
        const ex = ax + dx * t - T.x[m], ez = az + dz * t - T.z[m], ey = ay + dy * t - T.y[m];
        if (ex * ex + ez * ez > tol * tol || Math.abs(ey) > tol * 0.7) ok = false;
      }
      if (!ok) break;
      best = j;
    }
    keys.push(best); k = best;
  }
  return keys;
}
/** frames at the keypoints: position, rail top, left of travel (miter), s */
function frames(T, keys) {
  const F = new Array(keys.length);
  for (let q = 0; q < keys.length; q++) {
    const i = keys[q], p = keys[q - 1] ?? null, nx = keys[q + 1] ?? null;
    let tx = 0, tz = 0;
    if (p !== null) { const dx = T.x[i] - T.x[p], dz = T.z[i] - T.z[p], L = Math.hypot(dx, dz) || 1; tx += dx / L; tz += dz / L; }
    if (nx !== null) { const dx = T.x[nx] - T.x[i], dz = T.z[nx] - T.z[i], L = Math.hypot(dx, dz) || 1; tx += dx / L; tz += dz / L; }
    if (p === null && nx === null) {           // (a single point: the track's own direction there)
      const j = Math.min(T.n - 1, i + 1), h = Math.max(0, j - 1); tx = T.x[j] - T.x[h]; tz = T.z[j] - T.z[h];
    }
    const L = Math.hypot(tx, tz) || 1; tx /= L; tz /= L;
    F[q] = { i, x: T.x[i], y: T.y[i], z: T.z[i], lx: tz, lz: -tx, tx, tz, s: T.S[i] };
  }
  return F;
}
/** the point s m along T (straight between vertices): { x, y, z, tx, tz, lx, lz, i } */
export function pointAt(T, s, out = {}) {
  const n = T.n; let i;
  if (T.step) i = Math.max(0, Math.min(n - 2, Math.floor(s / T.step)));
  else { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T.S[m] <= s) lo = m; else hi = m; } i = lo; }
  const j = i + 1, L = T.S[j] - T.S[i] || 1, t = (s - T.S[i]) / L;
  const dx = T.x[j] - T.x[i], dz = T.z[j] - T.z[i], H = Math.hypot(dx, dz) || 1;
  out.x = T.x[i] + dx * t; out.z = T.z[i] + dz * t; out.y = T.y[i] + (T.y[j] - T.y[i]) * t;
  out.tx = dx / H; out.tz = dz / H; out.lx = out.tz; out.lz = -out.tx; out.i = t < 0.5 ? i : j;
  return out;
}

/**
 * Sweep a cross-section along the frames F: edges [{ d0, h0, d1, h1, col, hint: [hd, hh], uv: 'white'|'bed'|'ballast' }]
 * (d: m left of travel, h: m over the rail top; h0 / h1 may be functions of the frame for ground-relative points).
 * Vertices are shared along the path (two per frame per edge), so a smooth curve costs no extra.
 */
function sweep(B, F, edges) {
  const val = (v, f) => (typeof v === 'function' ? v(f) : v);
  for (const e of edges) {
    const base = B.verts, hd = e.hint[0], hh = e.hint[1];
    for (const f of F) {
      const d0 = val(e.d0, f), d1 = val(e.d1, f), h0 = val(e.h0, f), h1 = val(e.h1, f);
      // the edge's normal in the section plane (d, h): perpendicular to it, on the hint's side
      let nd = -(h1 - h0), nh = d1 - d0; const L = Math.hypot(nd, nh) || 1; nd /= L; nh /= L;
      if (nd * hd + nh * hh < 0) { nd = -nd; nh = -nh; }
      if (nd === 0 && nh === 0) { nd = hd; nh = hh; }
      const nx = f.lx * nd, nz = f.lz * nd;
      let u0, u1, v;
      if (e.uv === 'bed') { u0 = UV.bed0 + (d0 + BED.half) / (2 * BED.half) * (UV.bed1 - UV.bed0); u1 = UV.bed0 + (d1 + BED.half) / (2 * BED.half) * (UV.bed1 - UV.bed0); v = f.s / SLEEPER; }
      else if (e.uv === 'ballast') { const j = 0.045 * Math.sin(f.s * 0.37); u0 = UV.ballast - 0.045 + j; u1 = UV.ballast + 0.045 + j; v = f.s / SLEEPER; }   // (across the shoulder too: one column of texels read as a zigzag where two shoulders meet. The sway: this texture repeats once a sleeper, so at a fixed u the same stone lines up into streaks)
      else { u0 = u1 = UV.white[0]; v = UV.white[1]; }
      B.vert(f.x + f.lx * d0, f.y + h0, f.z + f.lz * d0, nx, nh, nz, u0, v, e.col);
      B.vert(f.x + f.lx * d1, f.y + h1, f.z + f.lz * d1, nx, nh, nz, u1, v, e.col);
    }
    // (the winding from the hint: up / out of the section, in world terms at this frame)
    for (let q = 0; q + 1 < F.length; q++) {
      const a0 = base + q * 2, a1 = a0 + 1, b0 = a0 + 2, b1 = a0 + 3, f = F[q];
      const hx = f.lx * hd, hz = f.lz * hd;
      B.tri(a0, b0, b1, hx, hh, hz); B.tri(a0, b1, a1, hx, hh, hz);
    }
  }
}
const groundRel = (dy = 0, g = GROUND) => f => g + dy - f.y;
const footRel = (foot = FOOT) => f => foot - f.y;

/** the rail centres (m left of the track centre) for a gauge: 1067 narrow, 1435 standard, '1067;1435' three rails */
export function railOffsets(gauge = '1067') {
  const n = (1.067 + RAIL.w) / 2, s = (1.435 + RAIL.w) / 2;
  if (gauge === '1435') return [-s, s];
  if (String(gauge).includes('1435') && String(gauge).includes('1067')) return [n, -n, n - 2 * s];   // (the common rail on the left)
  return [-n, n];
}

// ------------------------------------------------------------------------------------------------ the track
/**
 * The ballast bed and the rails of T between s0 and s1, only where T is in view.
 * opts: { gauge, kinds (per vertex, structureKinds), tol 0.03, maxSeg 12, into (a builder), rails: true, bedOnly }
 */
export function trackGeometry(T, s0, s1, opts = {}) {
  const B = opts.into || createBuilder(), kinds = opts.kinds || structureKinds(T);
  const [i0, i1] = vertexRange(T, s0, s1);
  const cls = i => (raised(kinds[i]) ? 1 : 0);
  for (const [a, b] of runs(T, i0, i1, (i, j) => cls(i) === cls(j))) {
    if (opts.far) {                    // (the Merivale far mesh: a plain bed strip just under the near one, no rails)
      sweep(B, frames(T, decimate(T, a, b, 0.06, 40)), [{ d0: -1.35, h0: BED.top - 0.06, d1: 1.35, h1: BED.top - 0.06, col: COL.tex, hint: [0, 1], uv: 'bed' }]);
      continue;
    }
    const F = frames(T, decimate(T, a, b, opts.tol ?? 0.03, opts.maxSeg ?? 12));
    const up = cls(a) === 1, foot = up ? BED.raisedFoot : BED.foot, fh = up ? DECK.top : groundRel(-0.02);
    const edges = [
      { d0: -BED.half, h0: BED.top, d1: BED.half, h1: BED.top, col: COL.tex, hint: [0, 1], uv: 'bed' },
      { d0: BED.half, h0: BED.top, d1: foot, h1: fh, col: COL.tex, hint: [1, 1], uv: 'ballast' },
      { d0: -BED.half, h0: BED.top, d1: -foot, h1: fh, col: COL.tex, hint: [-1, 1], uv: 'ballast' },
    ];
    if (opts.rails !== false) for (const r of railOffsets(opts.gauge ?? T.gauge)) {
      const w = RAIL.w / 2, b0 = -RAIL.h;
      edges.push({ d0: r - w, h0: 0, d1: r + w, h1: 0, col: COL.railTop, hint: [0, 1] });
      edges.push({ d0: r + w, h0: 0, d1: r + w, h1: b0, col: COL.railSide, hint: [1, 0] });
      edges.push({ d0: r - w, h0: 0, d1: r - w, h1: b0, col: COL.railSide, hint: [-1, 0] });
    }
    sweep(B, F, edges);
  }
  return opts.into ? B : B.geometry();
}

/** a tapered prism (its four sides): centre (cx, cz), along (ax, az), half sizes at the foot (hl0, hw0) and the top (hl1, hw1) */
function taper(B, cx, cz, ax, az, hl0, hw0, hl1, hw1, y0, y1, col) {
  const lx = az, lz = -ax, pt = (u, v, y) => [cx + ax * u + lx * v, y, cz + az * u + lz * v];
  const a0 = pt(hl0, hw0, y0), b0 = pt(hl0, -hw0, y0), c0 = pt(-hl0, -hw0, y0), d0 = pt(-hl0, hw0, y0);
  const a1 = pt(hl1, hw1, y1), b1 = pt(hl1, -hw1, y1), c1 = pt(-hl1, -hw1, y1), d1 = pt(-hl1, hw1, y1);
  B.quad(a0, b0, b1, a1, [ax, 0, az], col); B.quad(d0, c0, c1, d1, [-ax, 0, -az], col);
  B.quad(a0, d0, d1, a1, [lx, 0, lz], col); B.quad(b0, c0, c1, b1, [-lx, 0, -lz], col);
}

/**
 * The structure under T between s0 and s1: kind 'embankment' | 'viaduct' | 'bridge' | 'all' (each stretch its own).
 * opts: { kinds, openL / openR (Float32Array per vertex: > 0 where another track is beside on that side - the value is
 *   half the gap to it: the deck / bank stops there, edge to edge with the neighbour's, and has no wall or parapet),
 *   avoid(x, z, s) (true: no pier here - a road, a path under the line), pierFoot(x, z) (FOOT, or WATER_FOOT in the
 *   river), far (the Merivale far mesh: a plain deck inset 0.15 m inside the near one, so the near chunk's covers it),
 *   tol, maxSeg, into, noPiers [[s0, s1]] (the arch span), piers (an array that collects { x, z, tx, tz, hl, hw, y0, y1 }) }
 */
export function structureGeometry(T, s0, s1, kind = 'all', opts = {}) {
  const B = opts.into || createBuilder(), kinds = opts.kinds || structureKinds(T), far = !!opts.far;
  const openL = opts.openL || null, openR = opts.openR || null;
  const oLat = i => !!(openL && openL[i] > 0), oRat = i => !!(openR && openR[i] > 0);
  const [i0, i1] = vertexRange(T, s0, s1);
  const want = i => raised(kinds[i]) && (kind === 'all' || kinds[i] === kind || (kind === 'viaduct' && deckKind(kinds[i])));
  const same = (i, j) => want(i) === want(j) && kinds[i] === kinds[j] && oLat(i) === oLat(j) && oRat(i) === oRat(j);
  const ins = far ? 0.15 : 0;
  // (the half width on each side: the default, or edge to edge with a neighbour beside)
  const wide = (def, arr) => f => (arr && arr[f.i] > 0 ? Math.min(def, arr[f.i]) : def) - ins;
  for (const [a, b] of runs(T, i0, i1, same)) {
    if (!want(a)) continue;
    const k = kinds[a], F = frames(T, decimate(T, a, b, far ? 0.06 : (opts.tol ?? 0.03), far ? 40 : (opts.maxSeg ?? 12)));
    const oL = oLat(a), oR = oRat(a);
    if (k === 'embankment') {
      const wl = wide(EMB.half, openL), wr = wide(EMB.half, openR), top = EMB.top - ins;
      const mr = f => -wr(f);
      const edges = [{ d0: mr, h0: top, d1: wl, h1: top, col: COL.tex, hint: [0, 1], uv: 'ballast' }];
      if (!oL) edges.push({ d0: wl, h0: top, d1: wl, h1: footRel(), col: COL.wall, hint: [1, 0] });
      if (!oR) edges.push({ d0: mr, h0: top, d1: mr, h1: footRel(), col: COL.wall, hint: [-1, 0] });
      sweep(B, F, edges);
      // the end walls where the embankment really ends (next to a deck, or the hidden span): never at a chunk cut
      for (const [q, dir] of [[0, -1], [F.length - 1, 1]]) {
        const i = F[q].i, nb = i + dir;
        if (nb < 0 || nb >= T.n) continue;
        if (kinds[nb] === 'embankment' && !T.hid[nb]) continue;
        const f = F[q], L = (d, h) => [f.x + f.lx * d, f.y + h, f.z + f.lz * d];
        B.quad(L(wl(f), top), L(mr(f), top), L(mr(f), FOOT - f.y), L(wl(f), FOOT - f.y), [f.tx * dir, 0, f.tz * dir], COL.wall);
      }
    } else {
      const wl = wide(DECK.half, openL), wr = wide(DECK.half, openR), mr = f => -wr(f);
      const top = DECK.top - ins, bot = DECK.top - DECK.depth + ins, girder = k === 'bridge' && !far;
      // the viaduct as the Merivale's approaches really are (STATIONS.md 7, the photos): a concrete box girder with a pale
      // fascia, cantilevered wings and raking webs down to a narrower soffit; the far mesh and the short street bridges
      // keep the plain slab
      const box = !far && k === 'viaduct', W1 = DECK.half - 0.85, W2 = DECK.half - 1.35, hF = top - 0.42, hW = top - 0.58;
      const bl = box && !oL ? W2 : wl, br = box && !oR ? (f => -W2) : mr;
      const edges = [
        { d0: mr, h0: top, d1: wl, h1: top, col: COL.tex, hint: [0, 1], uv: 'ballast' },
        { d0: br, h0: bot, d1: bl, h1: bot, col: COL.deckUnder, hint: [0, -1] },
      ];
      if (box) {
        for (const [sg, open] of [[1, oL], [-1, oR]]) {
          if (open) continue;
          edges.push({ d0: sg * DECK.half, h0: top, d1: sg * DECK.half, h1: hF, col: COL.fascia, hint: [sg, 0] });
          edges.push({ d0: sg * DECK.half, h0: hF, d1: sg * W1, h1: hW, col: COL.soffit, hint: [0, -1] });
          edges.push({ d0: sg * W1, h0: hW, d1: sg * W2, h1: bot, col: COL.deck, hint: [sg, -0.4] });
        }
      } else {
        if (!oL) edges.push({ d0: wl, h0: top, d1: wl, h1: bot, col: COL.deck, hint: [1, 0] });
        if (!oR) edges.push({ d0: mr, h0: top, d1: mr, h1: bot, col: COL.deck, hint: [-1, 0] });
      }
      if (!far) for (const [sg, open] of [[1, oL], [-1, oR]]) {
        if (open) continue;
        const outer = sg * DECK.half, inner = sg * (DECK.half - 0.25), h = girder ? DECK.girder : DECK.parapet, col = girder ? COL.girder : COL.deck;
        edges.push({ d0: outer, h0: top, d1: outer, h1: h, col, hint: [sg, 0] });
        edges.push({ d0: outer, h0: h, d1: inner, h1: h, col, hint: [0, 1] });
        edges.push({ d0: inner, h0: h, d1: inner, h1: top, col, hint: [-sg, 0] });
      }
      sweep(B, F, edges);
    }
  }
  // piers (viaduct and bridge stretches, every PIER m on s multiples)
  const P = { x: 0, y: 0, z: 0, tx: 0, tz: 0, lx: 0, lz: 0, i: 0 };
  for (let s = Math.ceil(T.S[i0] / PIER) * PIER; s <= T.S[i1]; s += PIER) {
    pointAt(T, s, P);
    const i = P.i;
    if (T.hid[i] || !deckKind(kinds[i]) || (kind !== 'all' && kind !== 'viaduct' && kinds[i] !== kind)) continue;
    if (opts.noPiers && opts.noPiers.some(r => s >= r[0] && s <= r[1])) continue;
    const hl = (far ? 0.7 : 0.8), hw = (far ? 1.55 : 1.7);
    const y1 = P.y + DECK.top - DECK.depth + (far ? 0.15 : 0);
    const foot = opts.pierFoot ? opts.pierFoot(P.x, P.z) : FOOT;
    if (y1 - foot < 1.5) continue;
    if (opts.avoid) {
      let hit = false;
      for (const [u, v] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) if (opts.avoid(P.x + P.tx * hl * u * 1.3 + P.lx * hw * v * 1.2, P.z + P.tz * hl * u * 1.3 + P.lz * hw * v * 1.2, s)) { hit = true; break; }
      if (hit) continue;
    }
    // (a wall pier, tapering up from a wider foot: the Merivale's "massive tapered wall piers")
    const bh = Math.min(1.35, 1 + (y1 - foot) * 0.025);
    taper(B, P.x, P.z, P.tx, P.tz, hl * 1.12, hw * bh, hl, hw, foot, y1, COL.pier);
    if (opts.piers) opts.piers.push({ x: P.x, z: P.z, tx: P.tx, tz: P.tz, hl: hl * 1.12, hw: hw * bh, y0: foot, y1 });
  }
  return opts.into ? B : B.geometry();
}

/** the collision solids of T's structures between s0 and s1: embankment sides where the bank is over a walker's head
 *  (pieces of <= 24 m) and the piers -> [{ ring: [[x, z]...], h (top), y0 }] */
export function structureColliders(T, s0, s1, opts = {}) {
  const kinds = opts.kinds || structureKinds(T), out = [];
  const [i0, i1] = vertexRange(T, s0, s1);
  const tall = i => kinds[i] === 'embankment' && T.y[i] - GROUND > EMB.colliderMin;
  for (const [a, b] of runs(T, i0, i1, (i, j) => tall(i) === tall(j))) {
    if (!tall(a)) continue;
    const F = frames(T, decimate(T, a, b, 0.1, 24));
    for (let q = 0; q + 1 < F.length; q++) {
      const f0 = F[q], f1 = F[q + 1], w = EMB.half;
      out.push({ ring: [[f0.x + f0.lx * w, f0.z + f0.lz * w], [f1.x + f1.lx * w, f1.z + f1.lz * w], [f1.x - f1.lx * w, f1.z - f1.lz * w], [f0.x - f0.lx * w, f0.z - f0.lz * w]],
        h: Math.min(f0.y, f1.y) + EMB.top - 0.05, y0: FOOT - 1, kind: 'embankment' });
    }
  }
  const piers = [];
  structureGeometry(T, s0, s1, 'viaduct', { ...opts, into: createBuilder(), piers });
  for (const p of piers) {
    const r = [];
    for (const [u, v] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) r.push([p.x + p.tx * p.hl * u + p.tz * p.hw * v, p.z + p.tz * p.hl * u - p.tx * p.hw * v]);
    out.push({ ring: r, h: p.y1, y0: p.y0 - 1, kind: 'pier' });
  }
  return out;
}

/**
 * OHLE: a mast every MAST m (s multiples), on the left of travel (the outside, for the line tracks' left-hand running)
 * unless another track is beside there (openL: then the right; both: none), as the photos show it: a galvanised mast on
 * a concrete footing, its cantilever (an inclined bracket and the horizontal stay over the track), the contact wire
 * 5.25 m over the rail and - opts.catenary - the messenger wire above it, sagging between the masts (6.5 m at a mast,
 * 5.95 m half way), hung on droppers every 6.25 m. opts: { kinds, openL, openR, into, wire: true, catenary: false }
 */
export const OHLE = Object.freeze({ contact: 5.25, msgMast: 6.5, msgMid: 5.95, dropper: 6.25 });
export function mastGeometry(T, s0, s1, opts = {}) {
  const B = opts.into || createBuilder(), kinds = opts.kinds || structureKinds(T);
  const [i0, i1] = vertexRange(T, s0, s1);
  const P = { x: 0, y: 0, z: 0, tx: 0, tz: 0, lx: 0, lz: 0, i: 0 };
  const msgH = s => { const t = ((s % MAST) + MAST) % MAST / MAST; return OHLE.msgMid + (OHLE.msgMast - OHLE.msgMid) * (2 * t - 1) * (2 * t - 1); };
  for (let s = Math.ceil(T.S[i0] / MAST) * MAST; s <= T.S[i1]; s += MAST) {
    pointAt(T, s, P);
    const i = P.i; if (T.hid[i] || T.hid[Math.min(T.n - 1, i + 1)] || T.hid[Math.max(0, i - 1)]) continue;
    const oL = opts.openL ? opts.openL[i] > 0 : false, oR = opts.openR ? opts.openR[i] > 0 : false;
    if (oL && oR) continue;
    const sg = oL ? -1 : 1, d = 2.25 * sg, base = raised(kinds[i]) ? P.y + DECK.top : GROUND;
    const mx = P.x + P.lx * d, mz = P.z + P.lz * d, ox = P.x - P.lx * 0.3 * sg, oz = P.z - P.lz * 0.3 * sg;
    B.box(mx, mz, P.tx, P.tz, 0.28, 0.28, base - 0.05, base + 0.35, COL.footing, 'tflkr');
    B.box(mx, mz, P.tx, P.tz, 0.12, 0.09, base + 0.35, P.y + 6.9, COL.mast, 'tflkr');
    B.beam(mx, P.y + 6.75, mz, ox, P.y + 6.7, oz, 0.06, 0.06, COL.mast);                 // (the stay)
    B.beam(mx, P.y + 5.55, mz, ox, P.y + OHLE.msgMast, oz, 0.08, 0.08, COL.mast);       // (the bracket)
    const rx = P.x + P.lx * 0.9 * sg, rz = P.z + P.lz * 0.9 * sg;
    B.beam(rx, P.y + 5.95, rz, P.x, P.y + OHLE.contact + 0.04, P.z, 0.04, 0.04, COL.mastDark);   // (the registration arm)
  }
  if (opts.wire !== false) for (const [a, b] of runs(T, i0, i1)) {
    const F = frames(T, decimate(T, a, b, 0.08, 20));
    sweep(B, F, [
      { d0: -0.02, h0: OHLE.contact, d1: 0.02, h1: OHLE.contact, col: COL.wire, hint: [0, -1] },
      { d0: 0, h0: OHLE.contact, d1: 0, h1: OHLE.contact + 0.04, col: COL.wire, hint: [1, 0] },
    ]);
    if (!opts.catenary) continue;
    // the messenger: frames every dropper spacing (on s multiples, so the chunks agree), and the droppers
    const Fm = [], sa = T.S[a], sb = T.S[b];
    const fr = s => { const q = pointAt(T, s, {}); return { i: q.i, x: q.x, y: q.y, z: q.z, lx: q.lx, lz: q.lz, tx: q.tx, tz: q.tz, s }; };
    Fm.push(fr(sa));
    for (let s = Math.ceil((sa + 1e-6) / OHLE.dropper) * OHLE.dropper; s < sb - 1e-6; s += OHLE.dropper) Fm.push(fr(s));
    Fm.push(fr(sb));
    if (Fm.length < 2) continue;
    sweep(B, Fm, [
      { d0: -0.02, h0: f => msgH(f.s), d1: 0.02, h1: f => msgH(f.s), col: COL.wire, hint: [0, 1] },
      { d0: 0, h0: f => msgH(f.s) - 0.035, d1: 0, h1: f => msgH(f.s), col: COL.wire, hint: [1, 0] },
    ]);
    for (const f of Fm) {
      const m = ((f.s % MAST) + MAST) % MAST;
      if (m < 1 || m > MAST - 1 || Math.abs(f.s - Math.round(f.s / OHLE.dropper) * OHLE.dropper) > 1e-3) continue;
      const y0 = f.y + OHLE.contact + 0.04, y1 = f.y + msgH(f.s);
      const q0 = [f.x - f.lx * 0.012, y0, f.z - f.lz * 0.012], q1 = [f.x + f.lx * 0.012, y0, f.z + f.lz * 0.012], q2 = [f.x + f.lx * 0.012, y1, f.z + f.lz * 0.012], q3 = [f.x - f.lx * 0.012, y1, f.z - f.lz * 0.012];
      B.quad(q0, q1, q2, q3, [f.tx, 0, f.tz], COL.wire); B.quad(q0, q1, q2, q3, [-f.tx, 0, -f.tz], COL.wire);
    }
  }
  return opts.into ? B : B.geometry();
}

/**
 * A lattice portal gantry (reference.md, Roma St Platform 9: "lattice OHLE portals"): g { x, z (on the gantry's line), lx,
 * lz (across the tracks, unit), d0, d1 (the masts' offsets along it), base (their feet), boom (the boom's underside),
 * drops: [{ d, y (that track's rail top) }] }. The masts are 0.6 m square: four angles laced on each face; the boom a
 * 0.9 m deep, 0.7 m wide box truss (four chords, verticals and diagonals both sides, its underside laced too); over each
 * track a drop tube down to the registration arm at the contact wire. opts: { into, small (phones: a plain mast and boom,
 * the boom's underside still laced - what you see from below) }. Galvanised grey, as the masts.
 */
export const GANTRY = Object.freeze({ mast: 0.3, boomD: 0.9, boomW: 0.35, panel: 1.6, lace: 0.65 });
export function gantryGeometry(g, opts = {}) {
  const B = opts.into || createBuilder(), small = !!opts.small, col = COL.mast, dark = COL.mastDark;
  const cx = g.lx, cz = g.lz, tx = cz, tz = -cx;                   // (across; along the tracks)
  const at = (d, a, y) => [g.x + cx * d + tx * a, y, g.z + cz * d + tz * a];
  // a flat bar from p to q lying in the face whose outward normal is n (w wide), seen from that side (and the other: both)
  const bar = (p, q, n, w, both) => {
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    let wx = n[1] * dz - n[2] * dy, wy = n[2] * dx - n[0] * dz, wz = n[0] * dy - n[1] * dx; const L = Math.hypot(wx, wy, wz) || 1; wx *= w / 2 / L; wy *= w / 2 / L; wz *= w / 2 / L;
    const a = [p[0] - wx, p[1] - wy, p[2] - wz], b = [q[0] - wx, q[1] - wy, q[2] - wz], c2 = [q[0] + wx, q[1] + wy, q[2] + wz], d2 = [p[0] + wx, p[1] + wy, p[2] + wz];
    B.quad(a, b, c2, d2, n, col); if (both) B.quad(a, b, c2, d2, [-n[0], -n[1], -n[2]], col);
  };
  const top = g.boom + GANTRY.boomD + 0.15, m = GANTRY.mast;
  for (const d of [g.d0, g.d1]) {
    const [px, , pz] = at(d, 0, 0);
    B.box(px, pz, tx, tz, m + 0.2, m + 0.2, g.base - 0.05, g.base + 0.3, COL.footing, 'tflkr');        // (the footing)
    if (small) { B.box(px, pz, tx, tz, m, m, g.base + 0.3, top, col, 'tflkr'); continue; }
    for (const [a, e] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) { const [qx, , qz] = at(d + e * (m - 0.03), a * (m - 0.03), 0); B.box(qx, qz, tx, tz, 0.035, 0.035, g.base + 0.3, top, col, 'flkr'); }
    // the lacing: a zig-zag on each face (n: the face's outward normal), a bar every GANTRY.lace m
    for (const [fa, fd] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = [tx * fa + cx * fd, 0, tz * fa + cz * fd];
      for (let y = g.base + 0.3, k = 0; y + GANTRY.lace <= top + 1e-6; y += GANTRY.lace, k++) {
        const s = k % 2 ? 1 : -1, o = m + 0.004;
        const p = fa ? at(d - s * (m - 0.05), fa * o, y) : at(d + fd * o, -s * (m - 0.05), y);
        const q = fa ? at(d + s * (m - 0.05), fa * o, y + GANTRY.lace) : at(d + fd * o, s * (m - 0.05), y + GANTRY.lace);
        bar(p, q, n, 0.05, false);
      }
    }
  }
  // the boom: from mast to mast, its underside at g.boom
  const b0 = g.boom, b1 = g.boom + GANTRY.boomD, w = GANTRY.boomW, e0 = g.d0 - m, e1 = g.d1 + m;
  if (small) { const [mx, , mz] = at((g.d0 + g.d1) / 2, 0, 0); B.box(mx, mz, cx, cz, (e1 - e0) / 2, w * 0.8, b0 + 0.15, b1 - 0.15, col, 'tbflkr'); }
  else for (const [a, y] of [[-1, b0], [1, b0], [-1, b1], [1, b1]]) B.beam(...at(e0, a * w, y), ...at(e1, a * w, y), 0.07, 0.07, col);
  const n = Math.max(2, Math.round((e1 - e0) / GANTRY.panel));
  for (let k = 0; k < n; k++) {
    const d = e0 + (e1 - e0) * k / n, dn = e0 + (e1 - e0) * (k + 1) / n, s = k % 2;
    // underneath (what you look up at): the zig-zag between the bottom chords
    bar(at(d, s ? -w : w, b0 - 0.035), at(dn, s ? w : -w, b0 - 0.035), [0, -1, 0], 0.06, false);
    if (small) continue;
    for (const a of [-1, 1]) {                                     // (the two sides: verticals and diagonals)
      const nn = [tx * a, 0, tz * a];
      bar(at(d, a * (w + 0.004), b0), at(d, a * (w + 0.004), b1), nn, 0.06, true);
      bar(at(d, a * (w + 0.004), s ? b0 : b1), at(dn, a * (w + 0.004), s ? b1 : b0), nn, 0.05, true);
    }
  }
  // over each track: the drop tube and its registration arm at the contact wire
  for (const t of g.drops || []) {
    const cy = t.y + OHLE.contact, [x0, , z0] = at(t.d + 0.25, 0, 0);
    B.box(x0, z0, tx, tz, 0.04, 0.04, cy + 0.25, b0, dark, small ? 'fk' : 'flkr');
    B.beam(...at(t.d + 0.25, 0, cy + 0.32), ...at(t.d, 0, cy + 0.04), 0.035, 0.035, dark);
  }
  return opts.into ? B : B.geometry();
}
/** the gantry's mast feet as solids -> [{ ring, h, y0 }] */
export function gantryColliders(g) {
  const cx = g.lx, cz = g.lz, tx = cz, tz = -cx, m = GANTRY.mast + 0.2;
  return [g.d0, g.d1].map(d => {
    const x = g.x + cx * d, z = g.z + cz * d, P = (a, e) => [x + cx * e + tx * a, z + cz * e + tz * a];
    return { ring: [P(-m, -m), P(-m, m), P(m, m), P(m, -m)], h: g.boom + GANTRY.boomD, y0: g.base - 1, kind: 'gantry' };
  });
}

/** a level crossing's panel (a footway or a service road over the rails at grade): w m wide around s */
export function crossingGeometry(T, s, w = 3, opts = {}) {
  const B = opts.into || createBuilder(), P = pointAt(T, s, {}), hl = w / 2;
  if (!T.hid[P.i]) B.box(P.x, P.z, P.tx, P.tz, hl, 1.75, P.y - 0.2, P.y - 0.015, COL.crossing, 'tflkr');
  return opts.into ? B : B.geometry();
}
/** a lineside signal: a post 2.6 m left of the track and its head */
export function signalGeometry(T, s, opts = {}) {
  const B = opts.into || createBuilder(), P = pointAt(T, s, {}), sg = opts.side === 'R' ? -1 : 1;
  if (T.hid[P.i]) return opts.into ? B : B.geometry();
  const x = P.x + P.lx * 2.6 * sg, z = P.z + P.lz * 2.6 * sg, base = P.y < 1.2 ? GROUND : P.y + DECK.top;
  B.box(x, z, P.tx, P.tz, 0.08, 0.08, base, P.y + 4.2, COL.mast, 'flkr');
  B.box(x, z, P.tx, P.tz, 0.12, 0.22, P.y + 4.2, P.y + 5.0, COL.signal, 'tflkr');
  B.box(x - P.tx * 0.13, z - P.tz * 0.13, P.tx, P.tz, 0.02, 0.09, P.y + 4.75, P.y + 4.9, COL.red, 'k');   // (the lamp, facing the trains coming)
  return opts.into ? B : B.geometry();
}

/**
 * The tied arch over the river span [s0, s1] of T, on the side `side` (+1 left): its rib a parabola `rise` m over the
 * deck, the deck hung on inclined hangers that cross. Light grey (STATIONS.md 7). opts: { into, d (m off the centre) }
 */
export function archGeometry(T, s0, s1, side = 1, rise = 22, opts = {}) {
  const B = opts.into || createBuilder(), n = opts.n ?? 12, d = (opts.d ?? 2.95) * side, P = {}, Q = {};
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const s = s0 + (s1 - s0) * k / n, t = k / n; pointAt(T, s, P);
    pts.push([P.x + P.lx * d, P.y + DECK.top + rise * 4 * t * (1 - t), P.z + P.lz * d, P.y + DECK.top]);
  }
  if (opts.rib) for (const p of pts) opts.rib.push(p);                 // (the rib's points: the wind bracing between two)
  for (let k = 0; k < n; k++) { const a = pts[k], b = pts[k + 1]; B.beam(a[0], a[1], a[2], b[0], b[1], b[2], 1.0, 1.4, COL.arch); }
  // hangers: from the rib down to the deck edge, alternately leaning forward and back (the criss-cross); opts.ribbons:
  // as flat bars seen from both sides (half the triangles of a beam: a denser net for the same budget)
  const per = opts.hangers ?? 1;
  for (let k = 1; k < n; k++) for (let h = 0; h < per; h++) {
    const kk = k + (h - (per - 1) / 2) / per, a = pts[k], ra = per > 1 ? rise * 4 * (kk / n) * (1 - kk / n) : null;
    const sa = s0 + (s1 - s0) * kk / n; if (ra !== null) pointAt(T, sa, P);
    const ax = ra !== null ? P.x + P.lx * d : a[0], az = ra !== null ? P.z + P.lz * d : a[2], ay = ra !== null ? P.y + DECK.top + ra : a[1];
    for (const lean of [-1, 1]) {
      const sb = s0 + (s1 - s0) * (kk + lean * 0.6) / n; pointAt(T, sb, Q);
      const bx = Q.x + Q.lx * d, bz = Q.z + Q.lz * d, by = Q.y + DECK.top;
      if (opts.ribbons) {
        const ox = Q.lz * 0.05, oz = -Q.lx * 0.05;                     // (along the track: the bar lies in the rib's plane)
        const q0 = [ax + ox, ay - 0.6, az + oz], q1 = [bx + ox, by, bz + oz], q2 = [bx - ox, by, bz - oz], q3 = [ax - ox, ay - 0.6, az - oz];
        B.quad(q0, q1, q2, q3, [Q.lx, 0, Q.lz], COL.hanger); B.quad(q0, q1, q2, q3, [-Q.lx, 0, -Q.lz], COL.hanger);
      } else B.beam(ax, ay - 0.6, az, bx, by, bz, 0.08, 0.08, COL.hanger);
    }
  }
  return opts.into ? B : B.geometry();
}
/**
 * What the Merivale far mesh shows where the near chunks don't (outside play: the river span, its viaducts): the rail
 * tops, and on a desktop (opts.small false) the parapet on the deck's open side, the contact wire and a mast every MAST
 * m with its bracket - the stretch you ride over in the chase view. opts: { into, small, kinds, openL, openR, keep(x, z) }
 */
export function farDetailGeometry(T, s0, s1, opts = {}) {
  const B = opts.into || createBuilder(), small = !!opts.small, kinds = opts.kinds || structureKinds(T), keep = opts.keep || (() => true);
  const [i0, i1] = vertexRange(T, s0, s1);
  const open = (arr, i) => !!(arr && arr[i] > 0);
  const same = (i, j) => keep(T.x[i], T.z[i]) === keep(T.x[j], T.z[j]) && open(opts.openL, i) === open(opts.openL, j) && open(opts.openR, i) === open(opts.openR, j);
  for (const [a, b] of runs(T, i0, i1, same)) {
    if (!keep(T.x[a], T.z[a])) continue;
    const F = frames(T, decimate(T, a, b, small ? 0.08 : 0.05, small ? 60 : 40));
    const edges = [];
    for (const r of railOffsets(T.gauge)) edges.push({ d0: r - 0.04, h0: 0.005, d1: r + 0.04, h1: 0.005, col: COL.railTop, hint: [0, 1] });
    if (!small) {
      edges.push({ d0: -0.025, h0: OHLE.contact, d1: 0.025, h1: OHLE.contact, col: COL.wire, hint: [0, -1] });
      const up = raised(kinds[a]);
      for (const [sg, o] of [[1, open(opts.openL, a)], [-1, open(opts.openR, a)]]) {
        if (o || !up) continue;
        const pd = sg * (DECK.half - 0.08);
        edges.push({ d0: pd, h0: DECK.top, d1: pd, h1: DECK.top + 1.1, col: COL.deck, hint: [sg, 0] });
        edges.push({ d0: pd, h0: DECK.top + 1.1, d1: pd - sg * 0.2, h1: DECK.top + 1.1, col: COL.fascia, hint: [0, 1] });
        edges.push({ d0: pd - sg * 0.2, h0: DECK.top + 1.1, d1: pd - sg * 0.2, h1: DECK.top, col: COL.deck, hint: [-sg, 0] });
      }
    }
    sweep(B, F, edges);
  }
  if (small) return opts.into ? B : B.geometry();
  const P = { x: 0, y: 0, z: 0, tx: 0, tz: 0, lx: 0, lz: 0, i: 0 };
  for (let s = Math.ceil(T.S[i0] / MAST) * MAST; s <= T.S[i1]; s += MAST) {
    pointAt(T, s, P);
    const i = P.i; if (T.hid[i] || !keep(P.x, P.z)) continue;
    const oL = open(opts.openL, i), oR = open(opts.openR, i); if (oL && oR) continue;
    const sg = oL ? -1 : 1, d = (DECK.half - 0.3) * sg, base = raised(kinds[i]) ? P.y + DECK.top : GROUND;
    const mx = P.x + P.lx * d, mz = P.z + P.lz * d;
    B.box(mx, mz, P.tx, P.tz, 0.13, 0.1, base, P.y + 6.9, COL.mast, 'tflkr');
    B.beam(mx, P.y + 6.7, mz, P.x - P.lx * 0.3 * sg, P.y + 6.65, P.z - P.lz * 0.3 * sg, 0.07, 0.07, COL.mast);
    B.beam(P.x + P.lx * 0.9 * sg, P.y + 6.65, P.z + P.lz * 0.9 * sg, P.x, P.y + OHLE.contact + 0.04, P.z, 0.04, 0.04, COL.mastDark);
  }
  return opts.into ? B : B.geometry();
}
/** the tie girders of the river span (desktop far mesh): a deep edge girder on the deck's open side, under the hangers */
export function tieGirderGeometry(T, s0, s1, side = 1, opts = {}) {
  const B = opts.into || createBuilder(), [i0, i1] = vertexRange(T, s0, s1), F = frames(T, decimate(T, i0, i1, 0.05, 30)), d = (opts.d ?? 2.95) * side;
  sweep(B, F, [
    { d0: d + side * 0.45, h0: DECK.top - 0.9, d1: d + side * 0.45, h1: DECK.top + 1.0, col: COL.arch, hint: [side, 0] },
    { d0: d + side * 0.45, h0: DECK.top + 1.0, d1: d - side * 0.45, h1: DECK.top + 1.0, col: COL.arch, hint: [0, 1] },
    { d0: d - side * 0.45, h0: DECK.top + 1.0, d1: d - side * 0.45, h1: DECK.top - 0.1, col: COL.arch, hint: [-side, 0] },
    { d0: d + side * 0.45, h0: DECK.top - 0.9, d1: d - side * 0.45, h1: DECK.top - 0.9, col: COL.girder, hint: [0, -1] },
  ]);
  return opts.into ? B : B.geometry();
}

// ------------------------------------------------------------------------------------------------ platforms
/**
 * A platform face: each deck rectangle (README section 2: { cx, cz, ux, uz, hu, hv, y0, y1 }) as paving on a solid
 * body down to the ground, with the white coping and the yellow tactile strip along its track edge.
 * opts: { trackSide: [+1 | -1 per deck: the v side the track is on; v axis = (-uz, ux)], pave, coping, tactile, wall,
 *   foot, into, topUV (the [u, v] of the texel the walking surface uses: the stations' night-lit floor),
 *   bands: { every, width, col } (darker paver bands across the paving, at u multiples from the deck's end),
 *   guide: { at, width, col } (a tactile guidance strip along the face, `at` m in from the track edge) }
 */
export function platformGeometry(face, opts = {}) {
  const B = opts.into || createBuilder(), foot = opts.foot ?? FOOT;
  const pave = opts.pave || COL.pave, cop = opts.coping || COL.coping, tac = opts.tactile || COL.tactile, wall = opts.wall || COL.wall;
  const tu = opts.topUV ? [opts.topUV, opts.topUV, opts.topUV, opts.topUV] : null;
  (face.decks || []).forEach((D, k) => {
    const sg = (opts.trackSide && opts.trackSide[k]) || 1, vx = -D.uz, vz = D.ux;
    const y = D.y0 === D.y1 ? D.y0 : null;
    const P = (u, v, h) => [D.cx + D.ux * u + vx * v, h, D.cz + D.uz * u + vz * v];
    const yAt = u => (y !== null ? y : D.y0 + (D.y1 - D.y0) * (u + D.hu) / (2 * D.hu));
    const e = sg * D.hv, e1 = sg * (D.hv - PLAT.coping), e2 = sg * (D.hv - PLAT.coping - PLAT.tactile), far = -sg * D.hv;
    const strip = (v0, v1, col, u0 = -D.hu, u1 = D.hu, dy = 0) => B.quad(P(u0, v0, yAt(u0) + dy), P(u1, v0, yAt(u1) + dy), P(u1, v1, yAt(u1) + dy), P(u0, v1, yAt(u0) + dy), [0, 1, 0], col, tu);
    strip(e, e1, cop); strip(e1, e2, tac); strip(e2, far, pave);
    if (opts.bands) {
      const { every, width, col } = opts.bands;
      for (let u = -D.hu + every / 2; u + width / 2 < D.hu; u += every) strip(e2, far, col, u - width / 2, u + width / 2, 0.004);
    }
    if (opts.guide && Math.abs(far - e) > opts.guide.at + 1) {
      const { at, width, col } = opts.guide, g0 = e - sg * at, g1 = g0 - sg * width;
      strip(g0, g1, col, -D.hu, D.hu, 0.004);
    }
    // the walls: the track edge (from the coping down), the far side and the ends
    B.quad(P(-D.hu, e, yAt(-D.hu)), P(D.hu, e, yAt(D.hu)), P(D.hu, e, foot), P(-D.hu, e, foot), [vx * sg, 0, vz * sg], wall);
    B.quad(P(-D.hu, far, yAt(-D.hu)), P(D.hu, far, yAt(D.hu)), P(D.hu, far, foot), P(-D.hu, far, foot), [-vx * sg, 0, -vz * sg], wall);
    B.quad(P(D.hu, e, yAt(D.hu)), P(D.hu, far, yAt(D.hu)), P(D.hu, far, foot), P(D.hu, e, foot), [D.ux, 0, D.uz], wall);
    B.quad(P(-D.hu, e, yAt(-D.hu)), P(-D.hu, far, yAt(-D.hu)), P(-D.hu, far, foot), P(-D.hu, e, foot), [-D.ux, 0, -D.uz], wall);
    if (opts.lip) B.quad(P(-D.hu, e, yAt(-D.hu) - 0.02), P(D.hu, e, yAt(D.hu) - 0.02), P(D.hu, e + sg * 0.004, yAt(D.hu) - 0.22), P(-D.hu, e + sg * 0.004, yAt(-D.hu) - 0.22), [vx * sg, 0, vz * sg], opts.lip);
  });
  return opts.into ? B : B.geometry();
}
/** a platform face's solids: each deck a prism from under the ground to just under its top (so a walker on the floor
 *  is never stopped, and one on the street or the track can't walk into the platform) */
export function platformColliders(face) {
  return (face.decks || []).map(D => {
    const vx = -D.uz, vz = D.ux, P = (u, v) => [D.cx + D.ux * u + vx * v, D.cz + D.uz * u + vz * v];
    return { ring: [P(-D.hu, -D.hv), P(D.hu, -D.hv), P(D.hu, D.hv), P(-D.hu, D.hv)], h: Math.min(D.y0, D.y1) - 0.03, y0: FOOT - 1, kind: 'platform' };
  });
}

// ------------------------------------------------------------------------------------------------ portals
/** the frame of a portal structure: centre, out (facing out of the hidden span), lateral axis, the tracks' spread */
export function portalFrame(st) {
  const ox = Math.sin(st.yaw), oz = Math.cos(st.yaw), lx = oz, lz = -ox;
  let d0 = Infinity, d1 = -Infinity, y = -Infinity;
  for (const t of st.tracks || [{ x: st.x, z: st.z, y: st.y }]) {
    const d = (t.x - st.x) * lx + (t.z - st.z) * lz; if (d < d0) d0 = d; if (d > d1) d1 = d; if (t.y > y) y = t.y;
  }
  if (!(y > -1e9)) y = st.y;
  const covered = st.kind === 'covered';
  const o0 = d0 - 2.3, o1 = d1 + 2.3;                              // (the opening: a train's half width and some)
  const w0 = o0 - (covered ? 0.7 : 3.5), w1 = o1 + (covered ? 0.7 : 3.5);
  return { ox, oz, lx, lz, d0, d1, o0, o1, w0, w1, y, top: y + (covered ? 5.6 : 7.0), oTop: y + 5.0, oBot: y - 0.35, depth: covered ? 0.6 : 1.2, covered };
}
/**
 * A portal: a headwall (tunnel / under: with wing returns) or a framed opening (covered: in the building's wall),
 * its front on the mouth plane facing out of the hidden span, a dark recess where the trains go in.
 */
export function portalGeometry(st, opts = {}) {
  const B = opts.into || createBuilder(), F = portalFrame(st), foot = opts.foot ?? FOOT;
  const { ox, oz, lx, lz } = F, cx = st.x, cz = st.z;
  // (u: m out of the hidden span from the mouth plane; v: m along the lateral axis)
  const P = (u, v, y) => [cx + ox * u + lx * v, y, cz + oz * u + lz * v];
  const out = [ox, 0, oz], back = [-ox, 0, -oz], col = F.covered ? COL.wall : COL.headwall;
  const u0 = 0.02, u1 = -F.depth, rec = -0.45;
  // (opts.faceless: the line model has this mouth - its face and its throat, src/rail/throat.js: only the mound behind is drawn here)
  if (opts.faceless) { if (opts.mound && !F.covered) moundGeometry(B, P, F, foot, col); return opts.into ? B : B.geometry(); }
  // the front face round the opening: left and right piers, the lintel, the sill under an elevated opening
  B.quad(P(u0, F.w0, foot), P(u0, F.o0, foot), P(u0, F.o0, F.top), P(u0, F.w0, F.top), out, col);
  B.quad(P(u0, F.o1, foot), P(u0, F.w1, foot), P(u0, F.w1, F.top), P(u0, F.o1, F.top), out, col);
  B.quad(P(u0, F.o0, F.oTop), P(u0, F.o1, F.oTop), P(u0, F.o1, F.top), P(u0, F.o0, F.top), out, col);
  if (F.oBot > foot + 0.05) B.quad(P(u0, F.o0, foot), P(u0, F.o1, foot), P(u0, F.o1, F.oBot), P(u0, F.o0, F.oBot), out, col);
  // the recess: its reveals and the dark back
  B.quad(P(u0, F.o0, F.oBot), P(rec, F.o0, F.oBot), P(rec, F.o0, F.oTop), P(u0, F.o0, F.oTop), [lx, 0, lz], COL.reveal);
  B.quad(P(u0, F.o1, F.oBot), P(rec, F.o1, F.oBot), P(rec, F.o1, F.oTop), P(u0, F.o1, F.oTop), [-lx, 0, -lz], COL.reveal);
  B.quad(P(u0, F.o0, F.oTop), P(rec, F.o0, F.oTop), P(rec, F.o1, F.oTop), P(u0, F.o1, F.oTop), [0, -1, 0], COL.reveal);
  B.quad(P(rec, F.o0, F.oBot), P(rec, F.o1, F.oBot), P(rec, F.o1, F.oTop), P(rec, F.o0, F.oTop), out, COL.dark);
  // the block: top, back, ends
  B.quad(P(u0, F.w0, F.top), P(u0, F.w1, F.top), P(u1, F.w1, F.top), P(u1, F.w0, F.top), [0, 1, 0], col);
  B.quad(P(u1, F.w0, foot), P(u1, F.w1, foot), P(u1, F.w1, F.top), P(u1, F.w0, F.top), back, col);
  B.quad(P(u0, F.w0, foot), P(u1, F.w0, foot), P(u1, F.w0, F.top), P(u0, F.w0, F.top), [-lx, 0, -lz], col);
  B.quad(P(u0, F.w1, foot), P(u1, F.w1, foot), P(u1, F.w1, F.top), P(u0, F.w1, F.top), [lx, 0, lz], col);
  if (opts.mound && !F.covered) moundGeometry(B, P, F, foot, col);
  if (!F.covered) {
    // a coping along the top, and the wing walls' returns stepping down to the bank
    B.box(cx + ox * (u0 + u1) / 2 + lx * (F.w0 + F.w1) / 2, cz + oz * (u0 + u1) / 2 + lz * (F.w0 + F.w1) / 2, lx, lz, (F.w1 - F.w0) / 2 + 0.15, F.depth / 2 + 0.15, F.top, F.top + 0.3, COL.wall, 'tflkr');
    for (const v of [F.w0, F.w1]) {
      const sg = v === F.w0 ? -1 : 1, wx = cx + lx * (v - sg * 0.3) + ox * 2.0, wz = cz + lz * (v - sg * 0.3) + oz * 2.0;
      B.box(wx, wz, ox, oz, 2.0, 0.3, foot, Math.max(F.y + 1.0, (F.top + foot) / 2), col, 'tflkr');
    }
  }
  return opts.into ? B : B.geometry();
}
/** the planted mound behind a tunnel's headwall (portalGeometry) */
function moundGeometry(B, P, F, foot, col) {
  const ox = F.ox, oz = F.oz, lx = F.lx, lz = F.lz, back = [-ox, 0, -oz], u1 = -F.depth;
    // behind the headwall: the mound - a planted slope from the coping down to the ground, low retaining walls each side
    const L = MOUND.len, uh = -MOUND.hold, ub = uh - L, g = GROUND + 0.05, t = F.top + 0.3;
    B.quad(P(u1, F.w0, t), P(u1, F.w1, t), P(uh, F.w1, t), P(uh, F.w0, t), [0, 1, 0], COL.grass);
    B.quad(P(uh, F.w0, t), P(uh, F.w1, t), P(ub, F.w1, g), P(ub, F.w0, g), [0, 1, 0], COL.grass);
    for (const [v, sg] of [[F.w0, -1], [F.w1, 1]]) {
      B.quad(P(u1, v, foot), P(uh, v, foot), P(uh, v, t + 0.05), P(u1, v, t + 0.05), [lx * sg, 0, lz * sg], col);
      const a = P(uh, v, foot), b = P(ub, v, foot), cc = P(ub, v, g + 0.35), d = P(uh, v, t + 0.05);
      B.quad(a, b, cc, d, [lx * sg, 0, lz * sg], col);
      B.quad(P(u1, v, t + 0.05), P(uh, v, t + 0.05), P(uh, v - sg * 0.35, t + 0.05), P(u1, v - sg * 0.35, t + 0.05), [0, 1, 0], COL.kerb);
      B.quad(P(uh, v, t + 0.05), P(ub, v, g + 0.35), P(ub, v - sg * 0.35, g + 0.35), P(uh, v - sg * 0.35, t + 0.05), [0, 1, 0], COL.kerb);
    }
    B.quad(P(ub, F.w0, foot), P(ub, F.w1, foot), P(ub, F.w1, g), P(ub, F.w0, g), back, COL.kerb);
}
/** the headwall's footprint (the opening included: nobody walks into the tunnel) -> [{ ring, h, y0 }] */
export function portalColliders(st, opts = {}) {
  const F = portalFrame(st), P = (u, v) => [st.x + F.ox * u + F.lx * v, st.z + F.oz * u + F.lz * v];
  const out = [{ ring: [P(0, F.w0), P(0, F.w1), P(-F.depth - 0.4, F.w1), P(-F.depth - 0.4, F.w0)], h: F.top, y0: FOOT - 1, kind: 'portal' }];
  // the mound: stepped solids under its slope (each step the slope's height at its far end)
  if (opts.mound && !F.covered) for (let u = -F.depth; u > -MOUND.hold - MOUND.len + 0.01; u -= MOUND.step) {
    const u2 = Math.max(-MOUND.hold - MOUND.len, u - MOUND.step), h = u2 >= -MOUND.hold ? F.top + 0.3 : GROUND + (F.top + 0.3 - GROUND) * (1 - (-MOUND.hold - u2) / MOUND.len);
    if (h - GROUND < 0.3) continue;
    out.push({ ring: [P(u, F.w0), P(u, F.w1), P(u2, F.w1), P(u2, F.w0)], h, y0: FOOT - 1, kind: 'portal' });
  }
  if (!F.covered) for (const v of [F.w0, F.w1]) {
    const sg = v === F.w0 ? -1 : 1, a = v - sg * 0.6, b = v;
    out.push({ ring: [P(0, a), P(0, b), P(4.0, b), P(4.0, a)], h: Math.max(F.y + 1.0, (F.top + FOOT) / 2), y0: FOOT - 1, kind: 'portal' });
  }
  return out;
}

/** a baked canopy boxed in (README section 2 conflicts: a street-level roof the raised platform now sits on): the
 *  outline as a retaining wall from the ground up to `top`, with its cap */
export function enclosureGeometry(ring, top, opts = {}) {
  const B = opts.into || createBuilder(), foot = opts.foot ?? FOOT, col = opts.col || COL.wall;
  const n = ring.length; let cx = 0, cz = 0, A = 0;
  for (let i = 0; i < n; i++) { cx += ring[i][0]; cz += ring[i][1]; const j = (i + 1) % n; A += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1]; }
  cx /= n; cz /= n; const ccw = A > 0;                                   // (in x / z: the winding decides "outward")
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n], ex = b[0] - a[0], ez = b[1] - a[1];
    const nx = ccw ? ez : -ez, nz = ccw ? -ex : ex;                      // (outward of the edge)
    B.quad([a[0], foot, a[1]], [b[0], foot, b[1]], [b[0], top, b[1]], [a[0], top, a[1]], [nx, 0, nz], col);
  }
  // the cap: a fan from the first vertex (the canopies are near-convex strips; the cap sits under the deck anyway)
  for (let i = 1; i + 1 < n; i++) {
    const k0 = B.vert(ring[0][0], top, ring[0][1], 0, 1, 0, UV.white[0], UV.white[1], col);
    const k1 = B.vert(ring[i][0], top, ring[i][1], 0, 1, 0, UV.white[0], UV.white[1], col);
    const k2 = B.vert(ring[i + 1][0], top, ring[i + 1][1], 0, 1, 0, UV.white[0], UV.white[1], col);
    B.tri(k0, k1, k2, 0, 1, 0);
  }
  return opts.into ? B : B.geometry();
}
