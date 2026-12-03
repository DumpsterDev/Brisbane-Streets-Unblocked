// Resolves mission location specs against the real-Brisbane world (src/osm/data.js `W`). PURE (Node + browser).
// Only needs W.surfaceAt, W.meta (lat0/lon0/kx/kz) and optionally W.place / W.pointsOf / W.nearestRoad, so it keeps
// working while data.js is still being extended.
//
// A spec is tried field by field until one gives a point, then snapped onto suitable ground:
//   { place: 'Grand Central Hotel',           // W.place(nameSubstring)
//     point: 'busstop', name: /Stop 19/,      // W.pointsOf(kind) (optionally filtered by name regex), nearest to `near`
//     near: [x, z] | 'giver',                 // anchor for `point` searches (default: the place/latlon/xz result or the giver)
//     latlon: [-27.4661, 153.0260],           // real-world fallback via W.meta
//     xz: [245, -300],                        // last-resort world metres
//     offset: [dx, dz],                       // added to a place/point result (not to latlon/xz fallbacks), before snapping
//     snap: 'foot' | 'road' | 'grass' | 'any',// ground to land on (default 'foot'); 'road' = a car carriageway cell (code 2)
//     clear: 0,                               // metres of snap-type ground needed all around (kick fields, lawns)
//     avoid: 'tree', avoidR: 6,               // keep this far from OSM points of that kind (clear lawns)
//     maxSnap: 40,                            // search radius for snapping
//     label: 'The Grand Thirst Hotel · Ann St' }
// -> { ok, x, z, label, src, code }

export const SNAP_CODES = {
  foot: [3, 4, 5, 11, 12, 13],
  road: [2],
  grass: [5, 13],
  lawn: [5],
  path: [11, 3, 4],
  any: [3, 4, 5, 7, 9, 11, 12, 13],
};

export function latLonToXZ(W, lat, lon) {
  if (W.latLonToXZ) return W.latLonToXZ(lat, lon);
  const m = W.meta;
  return [(lon - m.lon0) * m.kx, -(lat - m.lat0) * m.kz];
}

function okCode(W, x, z, codes) { return codes.includes(W.surfaceAt(x, z)); }

/** True if every sample within radius r (step ~2 m) is one of `codes`. */
export function clearDisc(W, x, z, r, codes) {
  if (!okCode(W, x, z, codes)) return false;
  if (r <= 0) return true;
  for (let rr = 2; rr <= r; rr += 2) {
    const n = Math.max(8, Math.round(rr * 1.6));
    for (let k = 0; k < n; k++) { const a = k / n * Math.PI * 2; if (!okCode(W, x + Math.cos(a) * rr, z + Math.sin(a) * rr, codes)) return false; }
  }
  return true;
}

function farFrom(pts, x, z, r) { if (!pts || !r) return true; for (const p of pts) if (Math.abs(p.x - x) < r && Math.abs(p.z - z) < r && Math.hypot(p.x - x, p.z - z) < r) return false; return true; }

/** Nearest cell centre (spiral search, 1 m steps) meeting the ground/clearance rules. -> {x, z} | null */
export function snapTo(W, x, z, { codes = SNAP_CODES.foot, clear = 0, maxR = 40, avoidPts = null, avoidR = 0 } = {}) {
  const good = (px, pz) => clearDisc(W, px, pz, clear, codes) && farFrom(avoidPts, px, pz, avoidR);
  if (good(x, z)) return { x, z };
  const cx = Math.floor(x), cz = Math.floor(z);
  for (let r = 1; r <= maxR; r++) {
    let bd = Infinity, bx = 0, bz = 0;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const px = cx + dx + 0.5, pz = cz + dz + 0.5;
      const d = (px - x) * (px - x) + (pz - z) * (pz - z);
      if (d >= bd || !good(px, pz)) continue;
      bd = d; bx = px; bz = pz;
    }
    if (bd < Infinity) return { x: bx, z: bz };
  }
  return null;
}

function nameOf(p) { return p.name || ''; }

/** Resolve one spec. ctx: {giver: {x,z}} for 'giver'-anchored searches. */
export function resolveSpec(W, spec, ctx = {}) {
  if (!spec) return { ok: false, x: 0, z: 0, label: '', src: 'none' };
  const tries = [];
  let x = null, z = null, src = '', placeName = '';
  const anchor = () => {
    if (Array.isArray(spec.near)) return spec.near;
    if (spec.near === 'giver' && ctx.giver) return [ctx.giver.x, ctx.giver.z];
    if (x !== null) return [x, z];
    if (ctx.giver) return [ctx.giver.x, ctx.giver.z];
    return [0, 0];
  };
  if (spec.place && W.place) {
    const p = W.place(spec.place);
    if (p) { x = p.x; z = p.z; src = 'place'; placeName = p.name; }
    tries.push('place');
  }
  if (x === null && spec.latlon) { [x, z] = latLonToXZ(W, spec.latlon[0], spec.latlon[1]); src = 'latlon'; }
  if (x === null && spec.xz) { [x, z] = spec.xz; src = 'xz'; }
  if (spec.point && W.pointsOf) {
    const [ax, az] = anchor();
    let best = null, bd = spec.pointR || 400;
    for (const p of W.pointsOf(spec.point)) {
      if (spec.name && !spec.name.test(nameOf(p))) continue;
      const d = Math.hypot(p.x - ax, p.z - az);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) { x = best.x; z = best.z; src = 'point:' + spec.point; placeName = nameOf(best) || placeName; }
  }
  if (x === null) return { ok: false, x: 0, z: 0, label: spec.label || '', src: 'unresolved' };
  // offsets are relative to a named anchor (place / point); the xz / latlon fallbacks are already the final spot
  if (spec.offset && (src === 'place' || src.startsWith('point'))) { x += spec.offset[0]; z += spec.offset[1]; }
  const snap = spec.snap || 'foot';
  const codes = SNAP_CODES[snap] || SNAP_CODES.foot;
  let s = null;
  if (snap === 'road' && W.nearestRoad) {
    const r = W.nearestRoad(x, z, spec.maxSnap || 40, true);
    if (r && okCode(W, r.x, r.z, codes)) {
      // Sit in the lane on the same side as the original point (a bus stop is on the kerb next to its lane).
      // Left-hand traffic: a vehicle in that lane travels so the lane is on the LEFT of the centreline, so the
      // reported travel direction flips with the side. Left normal of (dx, dz) (x east, z south) is (dz, -dx).
      const nx = r.dirz, nz = -r.dirx;
      const side = ((x - r.x) * nx + (z - r.z) * nz) >= 0 ? 1 : -1;
      const ow = (r.road && r.road.oneway) || 0;                  // one-way: travel follows the way, kerb lane nearest the point
      const tdir = ow ? ow : side;
      s = { x: r.x, z: r.z, dirx: r.dirx * tdir, dirz: r.dirz * tdir, road: r.road && r.road.name };
      if (spec.lane !== 0) {
        const w = (r.road && r.road.w) || 7, off = (spec.lane ?? 0.25) * w;
        const lx = r.x + nx * off * side, lz = r.z + nz * off * side;
        if (okCode(W, lx, lz, codes)) { s.x = lx; s.z = lz; }
      }
    }
  }
  if (!s) {
    const avoidPts = spec.avoid && W.pointsOf ? W.pointsOf(spec.avoid) : null;
    s = snapTo(W, x, z, { codes, clear: spec.clear || 0, maxR: spec.maxSnap || 40, avoidPts, avoidR: spec.avoidR || 0 });
  }
  if (!s) return { ok: false, x, z, label: spec.label || placeName, src: src + ' (no ' + snap + ' ground)' };
  const out = { ok: true, x: +s.x.toFixed(2), z: +s.z.toFixed(2), label: spec.label || placeName, src, code: W.surfaceAt(s.x, s.z), place: placeName };
  if (s.dirx !== undefined) { out.dirx = s.dirx; out.dirz = s.dirz; out.road = s.road; }
  if (W.placeName) out.area = W.placeName(out.x, out.z);
  return out;
}

/** Resolve all `where` specs of a mission (giver first, so others can anchor on it). */
export function resolveWhere(W, def) {
  const out = {};
  const w = def.where || {};
  if (w.giver) out.giver = resolveSpec(W, w.giver);
  for (const [k, spec] of Object.entries(w)) if (k !== 'giver') out[k] = resolveSpec(W, spec, { giver: out.giver });
  return out;
}

/**
 * Deterministic scatter of n points on `codes` ground inside a disc (for items, trees, ibises...).
 * rng: () => [0,1). minSep: spacing between points. avoidPts/avoidR: keep clear of e.g. OSM trees.
 */
export function scatter(W, cx, cz, r, n, rng, { codes = SNAP_CODES.foot, minSep = 6, clear = 0, avoidPts = null, avoidR = 0, rMin = 0, tries = 400 } = {}) {
  const out = [];
  for (let k = 0; k < tries && out.length < n; k++) {
    const a = rng() * Math.PI * 2, rr = rMin + Math.sqrt(rng()) * (r - rMin);
    const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
    if (!clearDisc(W, x, z, clear, codes)) continue;
    if (!farFrom(avoidPts, x, z, avoidR)) continue;
    if (out.some(p => Math.hypot(p.x - x, p.z - z) < minSep)) continue;
    out.push({ x: +x.toFixed(2), z: +z.toFixed(2) });
  }
  return out;
}

/** Points of a kind within r of (x, z), nearest first (optionally only on `codes` ground). */
export function pointsNear(W, kind, x, z, r, codes = null) {
  if (!W.pointsOf) return [];
  const out = [];
  for (const p of W.pointsOf(kind)) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d <= r && (!codes || codes.includes(W.surfaceAt(p.x, p.z)))) out.push({ p, d });
  }
  out.sort((a, b) => a.d - b.d);
  return out.map(o => o.p);
}

/**
 * The most open direction around (x, z): the unit vector (of 16) whose ray stays on `codes` ground the longest
 * (up to maxD m). -> {dx, dz, free, x, z} with (x, z) = the point `d` metres out along it.
 */
export function openDirection(W, x, z, d = 2.5, codes = SNAP_CODES.foot, maxD = 12) {
  let best = { dx: 1, dz: 0, free: -1, x: x + d, z };
  for (let k = 0; k < 16; k++) {
    const a = k / 16 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let free = 0;
    for (let s = 1; s <= maxD; s += 1) { if (!codes.includes(W.surfaceAt(x + dx * s, z + dz * s))) break; free = s; }
    if (free > best.free) best = { dx, dz, free, x: x + dx * d, z: z + dz * d };
  }
  return best;
}

/** Walk-safe straight-line check: fraction of samples along a→b that are walkable (for sanity tests). */
export function lineWalkable(W, ax, az, bx, bz, codes = SNAP_CODES.any, step = 2) {
  const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / step));
  let ok = 0;
  for (let i = 0; i <= n; i++) { const t = i / n; if (codes.includes(W.surfaceAt(ax + (bx - ax) * t, az + (bz - az) * t))) ok++; }
  return ok / (n + 1);
}
