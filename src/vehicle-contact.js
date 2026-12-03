// Vehicle footprints in metres. SAT returns the shortest separating direction A -> B.
// len / wid are each model's real body (assets.js: mesh bounds without the mirrors). The box's corners stand 0.2-0.4 m
// clear of a real car's rounded corners, so a corner-first touch stopped that far short (the offset corner 23 cm, a
// 45-degree car 12-32 cm, a parked car hit corner first 29 cm: tools/test_contact.mjs). A vehicle with a fitted outline
// (assets.js vehicleOutline: the convex outline of its drawn body below 55 % of its height, 8-24 points within 1.5 cm of
// it, in its own frame: x = its left (+X), z = forward; a flat [x0, z0, x1, z1, ...] array, with .hl / .hw the box it was
// fitted in) meets other vehicles with that outline instead: v.outline, else v.mesh.userData.outline. Its box stays the
// broad phase (and the shape for anyone who pads it, e.g. busriders.js).
const outlineOf = v => v.outline || v.mesh?.userData?.outline || null;
export function footprint(v) {
  return footprintInto({ x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1, poly: null }, v);
}
export function footprintInto(o, v) {
  o.x = v.x; o.z = v.z;
  o.fx = v.heading == null ? v.dx : Math.sin(v.heading); o.fz = v.heading == null ? v.dz : Math.cos(v.heading);
  o.hl = v.len / 2; o.hw = v.wid / 2;
  // (the outline counts only while hl / hw are its model's box (outline.hl / hw, assets.js): a vehicle given another
  //  size, a caller that pads the box (busriders.js, a test's "touching" margin) or builds one by hand gets the box)
  o.poly = outlineOf(v);
  return o;
}
export const fitted = f => !!f.poly && f.poly.hl === f.hl && f.poly.hw === f.hw;
/** the footprint's outline in world space (fitted outline, else the box's 4 corners) -> out (flat [x0, z0, x1, z1, ...]),
 *  returns the point count */
export function footprintPoints(f, out) {
  if (fitted(f)) {
    const P = f.poly;
    const n = P.length >> 1;                               // (flat [x0, z0, x1, z1, ...])
    for (let i = 0; i < n; i++) { const a = P[2 * i], b = P[2 * i + 1]; out[2 * i] = f.x + f.fz * a + f.fx * b; out[2 * i + 1] = f.z - f.fx * a + f.fz * b; }
    return n;
  }
  for (let k = 0; k < 4; k++) {
    const side = k === 1 || k === 2 ? 1 : -1, end = k >= 2 ? 1 : -1;
    out[2 * k] = f.x + f.fz * f.hw * side + f.fx * f.hl * end; out[2 * k + 1] = f.z - f.fx * f.hw * side + f.fz * f.hl * end;
  }
  return 4;
}
export function footprintRing(v) {
  const b = footprint(v), pts = new Array(Math.max(8, b.poly ? b.poly.length : 8)), n = footprintPoints(b, pts);
  const ring = [];
  for (let i = 0; i < n; i++) ring.push([pts[2 * i], pts[2 * i + 1]]);
  return ring;
}

// The static collider of a vehicle at rest (parked, abandoned, a mission car, a settled wreck): its real footprint
// as a prism (physics.js addPoly) from 0.5 m below its level (v.y, e.g. up a deck ramp) to `top` above it. People,
// the driven car's probes and the camera then meet the body that is drawn, at any heading. An axis-aligned box only
// fits at 0 / 90 / 180 / 270 degrees. Returns the collider (col.remove() it when the car leaves), or null.
export function addVehicleCollider(col, v, top = 1.5) {
  if (!col || typeof col.addPoly !== 'function') return null;
  const y = Number.isFinite(v.y) ? v.y : 0;
  const box = col.addPoly(footprintRing(v), y + top, y - 0.5);
  if (box && v.onDeck) box.deck = 1;
  return box;
}

// AI traffic (osm/traffic.js) brakes for obstacle circles { x, z, r }. A vehicle at rest becomes a row of circles
// along its axis, 3/4 of its width apart, radius half its width + 0.1 m. Their union covers the footprint except the
// corner tips (up to 0.3 m on a car, 0.45 m on a bus), which traffic's 0.5 m lateral and 1.5 m gap margins absorb,
// and it reaches at most 0.1 m past the body. (A single r = 1.2 m circle at the centre let a lane beside a diagonal
// car, or the back half of a parked 12 m bus, drive straight through the body.) Appends to list; returns it.
export function footprintObstacles(v, kind, list = []) {
  const fx = v.heading == null ? v.dx : Math.sin(v.heading), fz = v.heading == null ? v.dz : Math.cos(v.heading);
  const hw = v.wid / 2, span = Math.max(0, v.len / 2 - hw), r = hw + 0.1;
  const n = span > 0 ? Math.ceil(2 * span / (1.5 * hw)) + 1 : 1;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? -span + 2 * span * i / (n - 1) : 0;
    list.push({ x: v.x + fx * t, z: v.z + fz * t, r, kind });
  }
  return list;
}
// Allocation-free except for the result (a new { depth, nx, nz } only when the boxes overlap). With a fitted outline on
// either side (footprintInto) the boxes, grown by OUT_PAD (an outline may stand up to 1.5 cm outside its box), are the
// broad phase and the outlines decide (polyContact).
const OUT_PAD = 0.04;
export function boxContact(a, b) {
  const poly = fitted(a) || fitted(b), pad = poly ? OUT_PAD : 0;
  const dx = b.x - a.x, dz = b.z - a.z;
  let depth = Infinity, nx = 0, nz = 0;
  for (let k = 0; k < 4; k++) {
    const x = k === 0 ? a.fx : k === 1 ? a.fz : k === 2 ? b.fx : b.fz;
    const z = k === 0 ? a.fz : k === 1 ? -a.fx : k === 2 ? b.fz : -b.fx;
    const ra = (a.hl + pad) * Math.abs(a.fx * x + a.fz * z) + (a.hw + pad) * Math.abs(a.fz * x - a.fx * z);
    const rb = (b.hl + pad) * Math.abs(b.fx * x + b.fz * z) + (b.hw + pad) * Math.abs(b.fz * x - b.fx * z);
    const d = dx * x + dz * z, overlap = ra + rb - Math.abs(d);
    if (overlap <= 0) return null;
    if (overlap < depth) { depth = overlap; const sign = d < 0 ? -1 : 1; nx = x * sign; nz = z * sign; }
  }
  if (poly) return polyContact(a, b);
  return { depth, nx, nz };
}
// SAT on two convex outlines (every edge normal of both): the least overlap and its direction a -> b; ref: whose edge
// that axis is ('a' / 'b': the face the other one's corner runs into, vehicle-physics.js contactPoint)
const PA = new Float64Array(64), PB = new Float64Array(64);
export function polyContact(a, b) {
  const na = footprintPoints(a, PA), nb = footprintPoints(b, PB);
  let depth = Infinity, nx = 0, nz = 0, ref = 'a';
  for (let s = 0; s < 2; s++) {
    const P = s ? PB : PA, n = s ? nb : na;
    for (let i = 0; i < n; i++) {
      const j = i + 1 < n ? i + 1 : 0, ex = P[2 * j] - P[2 * i], ez = P[2 * j + 1] - P[2 * i + 1], l = Math.sqrt(ex * ex + ez * ez);
      if (l < 1e-6) continue;
      const x = ez / l, z = -ex / l;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < na; k++) { const d = PA[2 * k] * x + PA[2 * k + 1] * z; if (d < a0) a0 = d; if (d > a1) a1 = d; }
      for (let k = 0; k < nb; k++) { const d = PB[2 * k] * x + PB[2 * k + 1] * z; if (d < b0) b0 = d; if (d > b1) b1 = d; }
      const overlap = (a1 < b1 ? a1 : b1) - (a0 > b0 ? a0 : b0);
      if (overlap <= 0) return null;
      if (overlap < depth) { depth = overlap; const sign = (b0 + b1) - (a0 + a1) < 0 ? -1 : 1; nx = x * sign; nz = z * sign; ref = s ? 'b' : 'a'; }
    }
  }
  return { depth, nx, nz, ref };
}

// Test the entire driven movement, including turns, so a low frame rate cannot skip a car.
const _pose = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1, poly: null }, _target = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1, poly: null };
export function sweptContact(v, other) {
  const from = v.previousPose || v;
  let turn = v.heading - from.heading;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  const travel = Math.hypot(v.x - from.x, v.z - from.z) + Math.abs(turn) * v.len / 2;
  // broad phase: nothing to sweep against unless the other box is within reach of the move
  const reach = (Math.hypot(v.len, v.wid) + Math.hypot(other.len, other.wid)) / 2 + travel + 0.1;
  if (Math.abs(other.x - v.x) > reach || Math.abs(other.z - v.z) > reach) return null;
  const steps = Math.max(1, Math.ceil(travel / 0.18));
  const target = footprintInto(_target, other);
  _pose.poly = outlineOf(v);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; let contact = poseAt(v, from, turn, t, target);
    if (!contact) continue;
    // first touch between the last clear step and this one (bisection, 7 halvings: within 1.5 mm of an 18 cm step), so
    // the car is placed where the bodies meet, not up to a step into the other and pushed back out along the normal
    if (i > 0) {
      let lo = (i - 1) / steps, hi = t;
      for (let k = 0; k < 7; k++) { const m = (lo + hi) / 2, c = poseAt(v, from, turn, m, target); if (c) { hi = m; contact = c; } else lo = m; }
    }
    return contact;
  }
  return null;
}
function poseAt(v, from, turn, t, target) {
  const h = from.heading + turn * t;
  _pose.x = from.x + (v.x - from.x) * t; _pose.z = from.z + (v.z - from.z) * t;
  _pose.fx = Math.sin(h); _pose.fz = Math.cos(h); _pose.hl = v.len / 2; _pose.hw = v.wid / 2;
  const contact = boxContact(_pose, target);
  if (contact) { contact.x = _pose.x; contact.z = _pose.z; contact.heading = h; contact.t = t; }
  return contact;
}

// ---------------------------------------------------------------- fitted outlines (assets.js vehicleOutline)
/** convex hull of [x, z] points (counter-clockwise in x, z) */
export function convexHull(pts) {
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  up.pop(); lo.pop();
  return lo.concat(up);
}
/** distance from (x, z) to a convex polygon's boundary (+ outside, - inside) */
export function polyEdgeDist(x, z, poly) {
  let best = Infinity, inside = true;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / l2));
    best = Math.min(best, Math.hypot(a[0] + ex * t - x, a[1] + ez * t - z));
    if (ex * (z - a[1]) - ez * (x - a[0]) < 0) inside = false;
  }
  return inside ? -best : best;
}
/** a convex hull cut down to few points that still contain it: the edge whose removal (its neighbours extended to
 *  meet) pokes out least goes first, down to `min` points, then on only while the outline stays within `tol` m of the
 *  hull (8 points stood 10-16 cm clear of a car's corners; 12-24 hold 1.5 cm). -> { poly, err } */
export function fitOutline(hull, tol = 0.015, min = 8, max = 24) {
  let P = hull.slice(), err = 0;
  const cross = (ax, az, bx, bz) => ax * bz - az * bx;
  for (;;) {
    const n = P.length;
    if (n <= 3) break;
    let best = -1, bestH = Infinity, bestPt = null;
    for (let i = 0; i < n; i++) {
      const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n], d = P[(i + 2) % n];
      const rx = b[0] - a[0], rz = b[1] - a[1], sx = c[0] - d[0], sz = c[1] - d[1], den = cross(rx, rz, sx, sz);
      if (Math.abs(den) < 1e-12) continue;
      const t = cross(c[0] - a[0], c[1] - a[1], sx, sz) / den;
      if (t < 1) continue;                                       // (the neighbours meet behind it: not convex that way)
      const Xx = a[0] + rx * t, Xz = a[1] + rz * t, bc = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1e-9;
      const h = Math.abs(cross(c[0] - b[0], c[1] - b[1], Xx - b[0], Xz - b[1])) / bc;   // how far X stands off the edge
      if (h < bestH) { bestH = h; best = i; bestPt = [Xx, Xz]; }
    }
    if (best < 0) break;
    if (n <= max) {
      const e = Math.max(err, polyEdgeDist(bestPt[0], bestPt[1], hull));
      if (n <= min || e > tol) break;
    }
    // (in place, the same order as building a new list: point `best` becomes the new corner, its next one goes - a new
    //  list every step was ~180 MB of the phones' loading garbage across the car models, 2026-10-18)
    const j = (best + 1) % n;
    P[best] = bestPt; P.splice(j, 1);
    for (const [x, z] of P) err = Math.max(err, polyEdgeDist(x, z, hull));
  }
  return { poly: P, err };
}
