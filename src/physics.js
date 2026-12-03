// Static collision world: axis-aligned boxes (props, parked cars), circles (poles, trees, bins) and
// polygon prisms (OSM building footprints, added by src/osm/buildings.js).
//
//   addBox(x0, x1, z0, z1, h = 100, y0 = -10)   -> box   {t: 0}
//   addCircle(x, z, r, h = 100)                 -> circle {t: 1}
//   addPoly(ring[[x,z],...], h = 100, y0 = -10) -> poly  {t: 2}  (solid prism, any winding, open or closed ring)
//   remove(o), near(x, z, r, fn), resolve(pos, r, y = 0, ht = 1.7, deck = null) -> bool, pointBlocked(x, y, z) -> bool
//
// Heights: an object spans y0 .. h (y0 defaults to -10, circles have none). resolve() skips objects whose top h is below
// the mover's base y, or whose bottom y0 is above the mover's top y + ht.
// Decks (src/osm/decks.js): a mover up on an elevated deck passes deck = that deck's road and then only meets deck
// colliders (o.deck: piers, cars parked up there) and the barriers of the deck it is on (o.bar === deck), so a ramp
// merging into the expressway is not stopped by the expressway's barrier. At street level (deck = null) a barrier only
// counts where its deck is low (o.lowBar: the ramp feet), and o.upper colliders (a low deck drawn across a street it
// should clear) don't count at all.
//
// Objects are bucketed into a uniform grid (numeric cell keys, `cell` metres). A polygon is only
// registered in the cells it really overlaps, and keeps flat per-edge arrays (edge list) with
// precomputed outward normals. resolve() and pointBlocked() are allocation-free (they run every
// frame for the player, cars and the camera).
const OFF = 32768, SPAN = 65536;
const EPS = 1e-9;
// Dev: open the game with ?coltag and every collider remembers the file:line that added it (o.src), so a collision
// audit (tools/audit_collision.js) can say which code put an invisible wall where. Off otherwise (no stack walks).
const TAG = typeof location !== 'undefined' && /[?&]coltag\b/.test(location.search);
const tag = o => {
  if (TAG) o.src = new Error().stack.split('\n').slice(3, 5).map(l => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\//, '')).join(' < ');
  return o;
};

export class Collision {
  constructor(cell = 16) {
    this.cell = cell;
    this.grid = new Map();   // key -> object[]
    this.boxes = [];
    this.circles = [];
    this.polys = [];
    this._stamp = 0;
  }
  _key(i, j) { return (i + OFF) * SPAN + (j + OFF); }
  _cells(x0, z0, x1, z1, fn) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c), i1 = Math.floor(x1 / c); i <= i1; i++)
      for (let j = Math.floor(z0 / c), j1 = Math.floor(z1 / c); j <= j1; j++) fn(this._key(i, j));
  }
  _put(k, o) { let a = this.grid.get(k); if (!a) this.grid.set(k, a = []); a.push(o); }

  addBox(x0, x1, z0, z1, h = 100, y0 = -10) {
    const b = { t: 0, x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), h, y0, _s: 0 };
    this.boxes.push(b);
    this._cells(b.x0, b.z0, b.x1, b.z1, k => this._put(k, b));
    return tag(b);
  }
  addCircle(x, z, r, h = 100) {
    const o = { t: 1, x, z, r, h, _s: 0 };
    this.circles.push(o);
    this._cells(x - r, z - r, x + r, z + r, k => this._put(k, o));
    return tag(o);
  }
  // Solid vertical prism over a footprint ring. Returns null for degenerate rings.
  addPoly(ring, h = 100, y0 = -10) {
    const pts = [];
    for (const p of ring) {
      const x = +p[0], z = +p[1];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const q = pts[pts.length - 1];
      if (q && Math.abs(q[0] - x) < 1e-6 && Math.abs(q[1] - z) < 1e-6) continue;
      pts.push([x, z]);
    }
    while (pts.length > 1 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-6 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-6) pts.pop();
    const n = pts.length;
    if (n < 3) return null;
    let area = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    if (Math.abs(area) < 1e-6) return null;
    if (area > 0) pts.reverse();          // clockwise in (x, z): outward normal of edge a->b is (-dz, dx)
    // (one array per polygon, 2026-10-18: its corners, edges, normals and 1 / length^2 one after another - seven small typed
    //  arrays each were most of the collision world's memory on a phone; the same numbers. Read them with PX..PIL below)
    const d = new Float64Array(7 * n);
    const xs = d.subarray(0, n), zs = d.subarray(n, 2 * n), ex = d.subarray(2 * n, 3 * n), ez = d.subarray(3 * n, 4 * n);
    const nx = d.subarray(4 * n, 5 * n), nz = d.subarray(5 * n, 6 * n), il2 = d.subarray(6 * n, 7 * n);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = pts[i][0], z = pts[i][1];
      xs[i] = x; zs[i] = z;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    for (let i = 0; i < n; i++) {
      const k = i + 1 === n ? 0 : i + 1;
      const dx = xs[k] - xs[i], dz = zs[k] - zs[i], l2 = dx * dx + dz * dz, l = Math.sqrt(l2);
      ex[i] = dx; ez[i] = dz; il2[i] = l2 > EPS ? 1 / l2 : 0;
      nx[i] = l > EPS ? -dz / l : 0; nz[i] = l > EPS ? dx / l : 0;
    }
    const o = new Poly(n, d, x0, x1, z0, z1, h, y0);
    const keys = [];
    // register only in cells the polygon overlaps (edge crosses the cell, a vertex in it, or the cell centre inside)
    const c = this.cell;
    const i0 = Math.floor(x0 / c), i1 = Math.floor(x1 / c), j0 = Math.floor(z0 / c), j1 = Math.floor(z1 / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const cx0 = i * c, cz0 = j * c, cx1 = cx0 + c, cz1 = cz0 + c;
      let hit = (i1 - i0 < 2 && j1 - j0 < 2) || polyInside(o, cx0 + c / 2, cz0 + c / 2);
      for (let e = 0; e < n && !hit; e++) hit = segRect(xs[e], zs[e], ex[e], ez[e], cx0, cz0, cx1, cz1);
      if (hit) { const k = this._key(i, j); this._put(k, o); keys.push(k); }
    }
    o._keys = Float64Array.from(keys);
    this.polys.push(o);
    return tag(o);
  }
  remove(o) {
    if (!o) return;
    const drop = k => { const a = this.grid.get(k); if (a) { const i = a.indexOf(o); if (i >= 0) a.splice(i, 1); } };
    if (o.t === 2) for (const k of o._keys) drop(k);
    else if (o.t === 0) this._cells(o.x0, o.z0, o.x1, o.z1, drop);
    else this._cells(o.x - o.r, o.z - o.r, o.x + o.r, o.z + o.r, drop);
    const list = o.t === 0 ? this.boxes : o.t === 1 ? this.circles : this.polys;
    const i = list.indexOf(o);
    if (i >= 0) list.splice(i, 1);
  }
  near(x, z, r, fn) {
    const s = ++this._stamp, c = this.cell;
    for (let i = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c); i <= i1; i++)
      for (let j = Math.floor((z - r) / c), j1 = Math.floor((z + r) / c); j <= j1; j++) {
        const a = this.grid.get(this._key(i, j));
        if (a) for (let k = 0; k < a.length; k++) { const o = a[k]; if (o._s !== s) { o._s = s; fn(o); } }
      }
  }
  // Push a circle (pos.x, pos.z, r) out of every obstacle. Returns true if anything was hit.
  // y = the mover's base height, ht = its height; deck = the road of the elevated deck it is on (null: the street).
  resolve(pos, r, y = 0, ht = 1.7, deck = null) {
    let hit = false;
    const s = ++this._stamp, c = this.cell, m = r + 1;
    const i0 = Math.floor((pos.x - m) / c), i1 = Math.floor((pos.x + m) / c);
    const j0 = Math.floor((pos.z - m) / c), j1 = Math.floor((pos.z + m) / c);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const a = this.grid.get(this._key(i, j));
      if (!a) continue;
      for (let k = 0; k < a.length; k++) {
        const o = a[k];
        if (o._s === s) continue;
        o._s = s;
        if (y > o.h || y + ht < (o.y0 === undefined || o.y0 < -5 ? -1 : o.y0)) continue;   // (the default bottom: nothing that stands on the street reaches a station's subway)
        if (deck ? !o.deck || (o.bar && o.bar !== deck) : o.upper || (o.bar && !o.lowBar)) continue;
        if (o.t === 2) { if (resolvePoly(o, pos, r)) hit = true; }
        else if (o.t === 0) {
          const cx = Math.max(o.x0, Math.min(pos.x, o.x1));
          const cz = Math.max(o.z0, Math.min(pos.z, o.z1));
          const dx = pos.x - cx, dz = pos.z - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 < r * r) {
            hit = true;
            if (d2 > 1e-8) {
              const d = Math.sqrt(d2);
              pos.x = cx + dx / d * r; pos.z = cz + dz / d * r;
            } else { // centre inside the box: push out the nearest side
              const l = pos.x - o.x0, rr = o.x1 - pos.x, t = pos.z - o.z0, b = o.z1 - pos.z;
              const mn = Math.min(l, rr, t, b);
              if (mn === l) pos.x = o.x0 - r; else if (mn === rr) pos.x = o.x1 + r;
              else if (mn === t) pos.z = o.z0 - r; else pos.z = o.z1 + r;
            }
          }
        } else {
          const dx = pos.x - o.x, dz = pos.z - o.z, rr = r + o.r;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr && d2 > 1e-8) {
            const d = Math.sqrt(d2);
            pos.x = o.x + dx / d * rr; pos.z = o.z + dz / d * rr;
            hit = true;
          }
        }
      }
    }
    return hit;
  }
  // Is the point inside a box or a polygon prism (circles are ignored, as before)?
  pointBlocked(x, y, z) {
    const c = this.cell;
    const a = this.grid.get(this._key(Math.floor(x / c), Math.floor(z / c)));
    if (!a) return false;
    for (let k = 0; k < a.length; k++) {
      const o = a[k];
      if (o.t === 1 || y >= o.h || y <= (o.y0 === undefined || o.y0 < -5 ? -1 : o.y0)) continue;
      if (o.t === 0) { if (x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1) return true; }
      else if (x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1 && polyInside(o, x, z)) return true;
    }
    return false;
  }
}

// A registered polygon: o.d holds n corners' x, then z, edge dx, dz, outward normal x, z, 1 / edge length^2 (offsets
// PX.. PIL x n). o.xs .. o.il2 still work (views made on first use, for the tools and the odd caller).
export const PX = 0, PZ = 1, PEX = 2, PEZ = 3, PNX = 4, PNZ = 5, PIL = 6;
class Poly {
  constructor(n, d, x0, x1, z0, z1, h, y0) { this.t = 2; this.n = n; this.d = d; this.x0 = x0; this.x1 = x1; this.z0 = z0; this.z1 = z1; this.h = h; this.y0 = y0; this._s = 0; this._keys = null; }
  _v(k) { return this.d.subarray(k * this.n, (k + 1) * this.n); }
  get xs() { return this._v(PX); } get zs() { return this._v(PZ); } get ex() { return this._v(PEX); } get ez() { return this._v(PEZ); }
  get nx() { return this._v(PNX); } get nz() { return this._v(PNZ); } get il2() { return this._v(PIL); }
}
// ray-cast point-in-polygon on a registered poly
function polyInside(o, x, z) {
  const d = o.d, n = o.n;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const zi = d[n + i], zj = d[n + j], xi = d[i], xj = d[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
// does segment (ax,az)+(dx,dz)*t, t in [0,1] touch the rectangle?  (Liang-Barsky)
function segRect(ax, az, dx, dz, x0, z0, x1, z1) {
  const lim = { t0: 0, t1: 1 };
  return clip(-dx, ax - x0, lim) && clip(dx, x1 - ax, lim) && clip(-dz, az - z0, lim) && clip(dz, z1 - az, lim);
}
function clip(p, q, lim) {
  if (Math.abs(p) < EPS) return q >= 0;
  const t = q / p;
  if (p < 0) { if (t > lim.t1) return false; if (t > lim.t0) lim.t0 = t; }
  else { if (t < lim.t0) return false; if (t < lim.t1) lim.t1 = t; }
  return true;
}
// Circle vs polygon: push the centre out along the nearest edge (or corner) direction.
// A centre inside the polygon (ray cast) is moved to the nearest boundary point and then r beyond it.
// Iterates so a circle wedged into a concave corner clears both edges.
function resolvePoly(o, pos, r) {
  if (pos.x < o.x0 - r || pos.x > o.x1 + r || pos.z < o.z0 - r || pos.z > o.z1 + r) return false;
  const D = o.d, n = o.n, r2 = r * r, oz = n, oex = 2 * n, oez = 3 * n, oil = 6 * n;
  let hit = false;
  for (let iter = 0; iter < 4; iter++) {
    const px = pos.x, pz = pos.z;
    let best = Infinity, bx = 0, bz = 0, be = 0;
    for (let e = 0; e < n; e++) {
      const xe = D[e], ze = D[oz + e], dxe = D[oex + e], dze = D[oez + e];
      let t = ((px - xe) * dxe + (pz - ze) * dze) * D[oil + e];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = xe + dxe * t, qz = ze + dze * t;
      const d2 = (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
      if (d2 < best) { best = d2; bx = qx; bz = qz; be = e; }
    }
    const inside = px > o.x0 && px < o.x1 && pz > o.z0 && pz < o.z1 && polyInside(o, px, pz);
    if (!inside && best >= r2) break;
    hit = true;
    const d = Math.sqrt(best);
    let ux, uz;
    if (d > 1e-6) { ux = (px - bx) / d; uz = (pz - bz) / d; if (inside) { ux = -ux; uz = -uz; } }
    else { ux = D[4 * n + be]; uz = D[5 * n + be]; }
    pos.x = bx + ux * (r + 1e-4); pos.z = bz + uz * (r + 1e-4);
  }
  return hit;
}
export { Poly as CollisionPoly };          // (the baked gameplay data's class registry: src/stream/gamedata.js)
