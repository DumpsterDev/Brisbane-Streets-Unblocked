// The eshay kit on the rigged people (assets/human.glb via people.js Human), built at runtime: no GLB changes.
//   dressKit(h, look)  one SkinnedMesh on the person's own skeleton and material (the cloth shader, part 'Other' with
//                      baked vertex colours; gold on the shiny 'Eyes' part), so the whole kit is ONE extra draw call:
//                        a mullet (short on top, shaved sides, long at the back, maybe a rat tail and bleached tips),
//                        a cap worn high and tilted back or a bucket hat, a gold chain, a bum bag crossbody high on
//                        the chest with its strap over the left shoulder, and long socks (over the trackie cuffs);
//                      plus the TN-style runners: a second small skinned mesh over the shoes (one geometry for
//                      everyone), painted per colourway (gradient upper, dark wavy side "fingers", air unit, sole)
//   knifeFor(h)        a small folding knife in the right hand (hidden until it comes out)
// Everything is modelled in the body's rest pose (metres, y up, +z = front, +x = the character's left), fitted to the
// real body: the head, torso and legs are measured once from the body's own triangles (radius maps round each axis).
// No logos anywhere: the look, not the brands.
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { PARTS } from './assets.js';

const P_OTHER = PARTS.indexOf('Other'), P_SHINY = PARTS.indexOf('Eyes'), P_SHOE = PARTS.indexOf('Shoes');
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const _c = new THREE.Color(), _e = new THREE.Color();
let EYE_LIN = null;   // the shiny part's own colour (people's eye whites, 0xf2efe8): shiny vertex colours are divided by it
const lin = (hex, k = 1) => { _c.set(hex); return [_c.r * k, _c.g * k, _c.b * k]; };
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// ------------------------------------------------------------------ radius maps of the body (rest pose)
// rows of height, bins of angle round a vertical axis at (cx, cz): the furthest body vertex in each cell
class RMap {
  constructor(y0, dy, rows, bins, cx, cz) { Object.assign(this, { y0, dy, rows, bins, cx, cz }); this.r = new Float32Array(rows * bins).fill(-1); }
  add(x, y, z) {
    const row = Math.round((y - this.y0) / this.dy); if (row < 0 || row >= this.rows) return;
    const dx = x - this.cx, dz = z - this.cz, a = Math.atan2(dx, dz);
    const bin = Math.floor(((a / TAU) + 1) % 1 * this.bins) % this.bins, i = row * this.bins + bin, r = Math.hypot(dx, dz);
    if (r > this.r[i]) this.r[i] = r;
  }
  finish() {
    const { rows, bins, r } = this, rowOK = new Array(rows).fill(false);
    for (let j = 0; j < rows; j++) {
      const o = j * bins, have = [];
      for (let b = 0; b < bins; b++) if (r[o + b] >= 0) have.push(b);
      if (!have.length) continue;
      rowOK[j] = true;
      for (let b = 0; b < bins; b++) {                         // empty cells: between the nearest filled ones either side
        if (r[o + b] >= 0) continue;
        let lo = b, hi = b, dl = 0, dh = 0;
        do { lo = (lo + bins - 1) % bins; dl++; } while (r[o + lo] < 0 && dl < bins);
        do { hi = (hi + 1) % bins; dh++; } while (r[o + hi] < 0 && dh < bins);
        r[o + b] = r[o + lo] + (r[o + hi] - r[o + lo]) * dl / (dl + dh);
      }
      const s = r.slice(o, o + bins);                           // smooth round the ring (vertex spacing is uneven)
      for (let b = 0; b < bins; b++) r[o + b] = 0.25 * s[(b + bins - 1) % bins] + 0.5 * s[b] + 0.25 * s[(b + 1) % bins];
    }
    for (let j = 0; j < rows; j++) {                           // empty rows: the nearest filled row
      if (rowOK[j]) continue;
      let k = 1; while (k < rows && !(j - k >= 0 && rowOK[j - k]) && !(j + k < rows && rowOK[j + k])) k++;
      const src = j - k >= 0 && rowOK[j - k] ? j - k : j + k;
      if (src >= 0 && src < rows) r.copyWithin(j * bins, src * bins, src * bins + bins);
    }
    return this;
  }
  at(y, a) {
    const fy = clamp((y - this.y0) / this.dy, 0, this.rows - 1), j0 = Math.floor(fy), j1 = Math.min(this.rows - 1, j0 + 1), ty = fy - j0;
    const fb = (((a / TAU) % 1) + 1) % 1 * this.bins - 0.5, b0 = (Math.floor(fb) + this.bins) % this.bins, b1 = (b0 + 1) % this.bins, tb = fb - Math.floor(fb);
    const g = (j, b) => Math.max(0, this.r[j * this.bins + b]);
    return lerp(lerp(g(j0, b0), g(j0, b1), tb), lerp(g(j1, b0), g(j1, b1), tb), ty);
  }
}
const mapCache = new WeakMap();
// The body's own triangles are cut at every row of each map (every 5 mm along the cut), so rows between sparse vertex
// rings (the shins between 0.2 and 0.3 m) are as solid as the rest.
function bodyMaps(body) {
  const g = body.geometry;
  let M = mapCache.get(g);
  if (M) return M;
  const P = g.attributes.position, part = g.attributes.aPart, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const names = body.skeleton.bones.map(b => b.name);
  const arm = new Set(['upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR'].map(n => names.indexOf(n)));
  const legL = new Set(['thighL', 'shinL', 'footL'].map(n => names.indexOf(n))), legR = new Set(['thighR', 'shinR', 'footR'].map(n => names.indexOf(n)));
  const head = new RMap(1.40, 0.01, 41, 48, 0, -0.02), torso = new RMap(1.10, 0.01, 43, 48, 0, 0);
  const legs = { L: new RMap(0.0, 0.02, 26, 24, 0.1, -0.004), R: new RMap(0.0, 0.02, 26, 24, -0.1, -0.004) };
  let top = 0;
  const w = (i, set) => { let s = 0; for (let k = 0; k < 4; k++) if (set.has(SI.getComponent(i, k))) s += SW.getComponent(i, k); return s; };
  const cut = (Mp, i) => {                                       // triangle i..i+2 through each of the map's rows
    const y0 = P.getY(i), y1 = P.getY(i + 1), y2 = P.getY(i + 2), lo = Math.min(y0, y1, y2), hi = Math.max(y0, y1, y2);
    for (let row = Math.max(0, Math.ceil((lo - Mp.y0) / Mp.dy)); row <= Math.min(Mp.rows - 1, Math.floor((hi - Mp.y0) / Mp.dy)); row++) {
      const y = Mp.y0 + row * Mp.dy, pts = [];
      for (const [a, b] of [[i, i + 1], [i + 1, i + 2], [i + 2, i]]) {
        const ya = P.getY(a), yb = P.getY(b);
        if (ya === yb || (ya - y) * (yb - y) > 0) continue;
        const t = (y - ya) / (yb - ya);
        pts.push([P.getX(a) + (P.getX(b) - P.getX(a)) * t, P.getZ(a) + (P.getZ(b) - P.getZ(a)) * t]);
      }
      if (pts.length < 2) continue;
      const [p, q] = pts, n = Math.min(40, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.005) + 1);
      for (let k = 0; k <= n; k++) Mp.add(p[0] + (q[0] - p[0]) * k / n, y, p[1] + (q[1] - p[1]) * k / n);
    }
  };
  for (let i = 0; i + 2 < P.count; i += 3) {
    const ymax = Math.max(P.getY(i), P.getY(i + 1), P.getY(i + 2)), ymin = Math.min(P.getY(i), P.getY(i + 1), P.getY(i + 2));
    if (ymax > 1.1 && w(i, arm) < 0.35) {
      if (ymax > 1.40) cut(head, i);
      if (ymin < 1.52) cut(torso, i);
      for (let k = 0; k < 3; k++) if (Math.abs(P.getX(i + k)) < 0.05) top = Math.max(top, P.getY(i + k));
    }
    const pt = part ? part.getX(i) : 0;
    if (ymin < 0.52 && (pt === 3 || pt === 4 || pt === 5 || pt === 0)) { if (w(i, legL) > 0.5) cut(legs.L, i); else if (w(i, legR) > 0.5) cut(legs.R, i); }
  }
  M = { head: head.finish(), torso: torso.finish(), legs: { L: legs.L.finish(), R: legs.R.finish() }, top: top || 1.745 };
  mapCache.set(g, M);
  return M;
}

// ------------------------------------------------------------------ geometry building
// A piece: indexed arrays (pos, col, part, bones) -> BufferGeometry with the attributes the cloth material and the
// skeleton need (position, normal, color, aPart, skinIndex, skinWeight), normals facing out (checked against a hint).
class Piece {
  constructor() { this.pos = []; this.col = []; this.part = []; this.si = []; this.sw = []; this.idx = []; this.n = 0; }
  v(p, c, part, bones) {
    this.pos.push(p[0], p[1], p[2]);
    const shiny = part === P_SHINY;
    this.col.push(shiny ? c[0] / EYE_LIN[0] : c[0], shiny ? c[1] / EYE_LIN[1] : c[1], shiny ? c[2] / EYE_LIN[2] : c[2]);
    this.part.push(part);
    for (let k = 0; k < 4; k++) { const b = bones[k]; this.si.push(b ? b[0] : 0); this.sw.push(b ? b[1] : 0); }
    return this.n++;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  /** nu x nv grid of vertices fn(u, v) -> [pos, col, part, bones]; closed: u wraps */
  grid(nu, nv, closed, fn) {
    const cols = closed ? nu : nu + 1, base = this.n;
    for (let j = 0; j <= nv; j++) for (let i = 0; i < cols; i++) { const [p, c, part, bones] = fn(i / nu, j / nv, i, j); this.v(p, c, part, bones); }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * cols + i, b = base + j * cols + (closed ? (i + 1) % cols : i + 1), c = a + cols, d = b + cols;
      this.tri(a, b, d); this.tri(a, d, c);
    }
    return this;
  }
  /** -> non-indexed geometry, normals flipped to agree with out(x, y, z) -> [nx, ny, nz] on average */
  geometry(out) {
    let g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    if (out) {
      const N = g.attributes.normal, Pp = g.attributes.position;
      let s = 0;
      for (let i = 0; i < Pp.count; i++) { const o = out(Pp.getX(i), Pp.getY(i), Pp.getZ(i)); s += N.getX(i) * o[0] + N.getY(i) * o[1] + N.getZ(i) * o[2]; }
      if (s < 0) { const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; } g.computeVertexNormals(); }
    }
    g = g.toNonIndexed();
    return g;
  }
}
const fromAxis = (cx, cz) => (x, y, z) => [x - cx, 0, z - cz];

// ------------------------------------------------------------------ the pieces
// y where the hair on top stops, round the head (a = 0 front, +pi/2 the left side): a mullet has shaved sides
function hairLine(a, mullet) {
  const f = Math.max(0, Math.cos(a)), b = Math.max(0, -Math.cos(a));
  return mullet ? 1.676 + 0.03 * f * f - 0.03 * b * b : 1.605 + 0.097 * f * f - 0.02 * b * b;
}
function hairTop(K, look, M, B) {
  const H = M.head, top = M.top, hair = lin(look.hair), tip = lin(0xe8d49e), piece = new Piece();
  piece.grid(40, 12, true, (u, v) => {                         // rings up the head; the crown closes flat, not in a point
    const a = u * TAU, yl = hairLine(a, look.mullet);
    const y = Math.min(yl + (top - yl) * Math.sin(v * Math.PI / 2), top - 0.002);
    const thick = 0.010 + 0.006 * v + 0.004 * Math.max(0, Math.cos(a)) * (1 - v);
    const r = v < 1 ? H.at(y, a) + thick : 0;
    const col = look.bleach ? mix3(hair, tip, 0.85 * smooth(0.45, 1, v)) : mix3(hair, lin(look.hair, 1.25), 0.3 * v);
    return [[Math.sin(a) * r, v < 1 ? y + thick * v * v * 0.8 : top + thick * 0.9, H.cz + Math.cos(a) * r], col, P_OTHER, [[B.head, 1]]];
  });
  K.push(piece.geometry(fromAxis(0, H.cz)));
}
function mullet(K, look, M, B) {
  const H = M.head, hair = lin(look.hair), piece = new Piece();
  const occ = a => Math.max(H.at(1.60, a), H.at(1.62, a), H.at(1.64, a));
  let bottom = 0;
  piece.grid(16, 12, false, (u, v) => {
    const half = lerp(1.2, 0.78, v), a = Math.PI + (u * 2 - 1) * half;
    const yEnd = 1.462 + 0.011 * Math.sin(u * 23.0) + 0.02 * Math.abs(u * 2 - 1);
    const y = lerp(1.66, yEnd, v), rh = H.at(Math.max(y, 1.44), a);
    let r = y >= 1.60 ? Math.max(rh, occ(a)) + 0.016 : lerp(occ(a) + 0.016, rh + 0.018, smooth(1.60, 1.47, y));
    r = Math.max(r, rh + 0.012);
    if (v === 1 && Math.abs(u - 0.5) < 0.04) bottom = H.cz - r;
    const wHead = clamp((y - 1.47) / 0.09, 0.5, 1);
    return [[Math.sin(a) * r, y, H.cz + Math.cos(a) * r], mix3(hair, lin(look.hair, 0.8), 0.4 * v), P_OTHER, [[B.head, wHead], [B.neck, 1 - wHead]]];
  });
  K.push(piece.geometry(fromAxis(0, H.cz)));
  return bottom || -0.086;
}
function tube(piece, pts, radius, sides, colAt, part, bonesAt, closed = false) {
  const n = pts.length, T = new THREE.Vector3(), N = new THREE.Vector3(), Bn = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), base = piece.n;
  const cols = sides;
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[closed ? (i + n - 1) % n : Math.max(0, i - 1)], b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    T.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    N.copy(Math.abs(T.y) > 0.9 ? new THREE.Vector3(0, 0, 1) : up).cross(T).normalize(); Bn.crossVectors(T, N);
    const r = radius(i / (n - 1));
    for (let s = 0; s < sides; s++) {
      const t = s / sides * TAU, cx = Math.cos(t) * r, cy = Math.sin(t) * r;
      piece.v([p[0] + N.x * cx + Bn.x * cy, p[1] + N.y * cx + Bn.y * cy, p[2] + N.z * cx + Bn.z * cy], colAt(i, s), part, bonesAt(i, p));
    }
  }
  const rings = closed ? n : n - 1;
  for (let i = 0; i < rings; i++) for (let s = 0; s < sides; s++) {
    const a = base + i * cols + s, b = base + i * cols + (s + 1) % sides, c = base + ((i + 1) % n) * cols + s, d = base + ((i + 1) % n) * cols + (s + 1) % sides;
    piece.tri(a, b, d); piece.tri(a, d, c);
  }
}
function ratTail(K, look, M, B, z0) {
  const piece = new Piece(), hair = lin(look.hair, 0.9), pts = [];
  for (let i = 0; i <= 7; i++) { const t = i / 7; pts.push([0.004 * Math.sin(t * 5), lerp(1.47, 1.368, t), lerp(z0 - 0.004, -0.113, Math.pow(t, 0.7))]); }
  tube(piece, pts, t => lerp(0.0085, 0.0032, t), 6, () => hair, P_OTHER, (i, p) => { const w = clamp((p[1] - 1.40) / 0.07, 0, 1); return [[B.neck, w], [B.chest, 1 - w]]; });
  K.push(piece.geometry(null));
}
// a cap worn high on the head and tilted back (the brim up), maybe a little to one side
function cap(K, look, M, B) {
  const piece = new Piece(), col = lin(look.capCol), dark = lin(look.capCol, 0.55), under = mix3(lin(look.capCol, 0.5), lin(0x3b4a3a), 0.4);
  // fitted to this head (the photo-skinned MakeHuman heads are smaller than the first bodies'): the band ring just above
  // the brow, snug, unless the look wants it perched high
  const H = M.head, yb = Math.min(M.top - 0.072, 1.672) + (look.capHigh ? 0.022 : 0);
  const front = H.at(yb, 0), back = H.at(yb, Math.PI), sideR = (H.at(yb, Math.PI / 2) + H.at(yb, -Math.PI / 2)) / 2;
  const rx = sideR + 0.011, rz = (front + back) / 2 + 0.011, zc = H.cz + (front - back) / 2, hC = M.top - yb + 0.016, head = [[B.head, 1]];
  const m = new THREE.Matrix4().makeRotationY(look.capYaw || 0).multiply(new THREE.Matrix4().makeRotationX(-(look.capTilt ?? 0.24)));
  m.setPosition(0, yb, zc);
  const P = (x, y, z) => { const v = new THREE.Vector3(x, y, z).applyMatrix4(m); return [v.x, v.y, v.z]; };
  const crown = new Piece();
  crown.grid(28, 7, true, (u, v) => {
    const a = u * TAU, ph = v * Math.PI / 2, k = Math.cos(ph);
    const seam = Math.abs(Math.sin(a * 3)) < 0.06 && v > 0.1 ? 0.8 : 1;           // six panels
    return [P(Math.sin(a) * rx * k, hC * Math.sin(ph) * (1 - 0.1 * Math.max(0, -Math.cos(a))), Math.cos(a) * rz * k), v > 0.97 ? dark : col.map(c => c * seam), P_OTHER, head];
  });
  K.push(crown.geometry((x, y, z) => { const c = new THREE.Vector3(0, 0.03, 0).applyMatrix4(m); return [x - c.x, y - c.y, z - c.z]; }));
  // brim: top and underside, the edges curving down a touch
  const A = 0.95, L = a => 0.072 * Math.pow(Math.cos(a / A * Math.PI / 2), 0.5) + 0.012;
  for (const side of [1, -1]) {
    const b = new Piece();
    b.grid(18, 1, false, (u, v) => {
      const a = (u * 2 - 1) * A, ex = Math.sin(a) * rx, ez = Math.cos(a) * rz;
      const out = v * L(a), nx = Math.sin(a), nz = Math.cos(a);
      const y = (side > 0 ? 0.004 : 0) - 0.013 * Math.pow(a / A, 2) * v + 0.002 * v;
      return [P(ex + nx * out * 1.05, y, ez + nz * out), side > 0 ? col : under, P_OTHER, head];
    });
    K.push(b.geometry(() => { const up = new THREE.Vector3(0, side, 0).transformDirection(m); return [up.x, up.y, up.z]; }));
  }
  void piece;
}
function bucket(K, look, M, B) {
  const prof = [[0.100, 1.684], [0.150, 1.640], [0.157, 1.643], [0.157, 1.650], [0.104, 1.696], [0.097, 1.768], [0.090, 1.806], [0.05, 1.818], [0.0, 1.820]];
  const lathe = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r * 1.03, y + 0.012)), 24);
  lathe.scale(1, 1, 1.08); lathe.translate(0, 0, -0.018);
  const P = lathe.attributes.position, piece = new Piece(), col = lin(look.bucketCol), band = lin(look.bucketCol, 0.6);
  for (let i = 0; i < P.count; i++) { const y = P.getY(i); piece.v([P.getX(i), y, P.getZ(i)], y > 1.702 && y < 1.724 ? band : col, P_OTHER, [[B.head, 1]]); }
  const ix = lathe.index.array; for (let i = 0; i < ix.length; i += 3) piece.tri(ix[i], ix[i + 1], ix[i + 2]);
  K.push(piece.geometry(fromAxis(0, -0.018)));
}
// inside the body (the radius maps as star-shaped hulls round their axes)
const inMap = (Mp, x, y, z) => {
  if (y < Mp.y0 || y > Mp.y0 + (Mp.rows - 1) * Mp.dy) return false;
  const dx = x - Mp.cx, dz = z - Mp.cz;
  return Math.hypot(dx, dz) <= Mp.at(y, Math.atan2(dx, dz));
};
const inBody = (M, x, y, z) => inMap(M.head, x, y, z) || inMap(M.torso, x, y, z);
// the neck: its narrowest ring between the shoulders and the jaw, and that ring's centre
function neckOf(M) {
  if (M.neck) return M.neck;
  let best = 1e9, ny = 1.5;
  for (let y = 1.44; y <= 1.62; y += 0.005) {
    let s = 0; for (let k = 0; k < 24; k++) s += M.head.at(y, k / 24 * TAU);
    if (s < best) { best = s; ny = y; }
  }
  let sx = 0, sz = 0;
  for (let k = 0; k < 24; k++) { const a = k / 24 * TAU, r = M.head.at(ny, a); sx += Math.sin(a) * r; sz += M.head.cz + Math.cos(a) * r; }
  M.neck = { y: ny, cx: sx / 24, cz: sz / 24 };
  return M.neck;
}
// where a chain hung at horizontal distance d from the neck axis (angle a) comes to rest: the first body point below
// the neck going down -> [x, y, z] of the surface and the surface normal in the (out, up) plane
function drape(M, N, a, d) {
  const s = Math.sin(a), c = Math.cos(a);
  const yAt = dd => { for (let y = N.y; y >= 1.2; y -= 0.0015) if (inBody(M, N.cx + s * dd, y, N.cz + c * dd)) return y; return 1.2; };
  const y = yAt(d), slope = (yAt(d + 0.004) - yAt(d - 0.004)) / 0.008;      // dy/dd: ~0 on the shoulders, steep down the chest
  const n = Math.hypot(slope, 1), out = -slope / n, up = 1 / n;
  return { x: N.cx + s * d, y, z: N.cz + c * d, out, up, s, c };
}
function chain(K, look, M, B) {
  const piece = new Piece(), gold = lin(0xd9aa3c), bright = lin(0xf6d46a), pts = [], N = neckOf(M);
  const R = 56, rn = [];
  for (let i = 0; i < R; i++) {                                  // the neck ring round its own centre
    const a = i / R * TAU, s = Math.sin(a), c = Math.cos(a);
    let r = 0.02; while (r < 0.15 && inBody(M, N.cx + s * r, N.y, N.cz + c * r)) r += 0.001;
    rn.push(r);
  }
  for (let i = 0; i < R; i++) {                                  // round the neck at the back, dropping onto the chest in front
    const a = i / R * TAU, f = (1 + Math.cos(a)) / 2;
    const d = (rn[(i + R - 1) % R] + 2 * rn[i] + rn[(i + 1) % R]) / 4 + 0.012 + 0.05 * Math.pow(f, 2.2);
    const D = drape(M, N, a, d), o = 0.0062;
    pts.push([D.x + D.s * D.out * o, D.y + D.up * o, D.z + D.c * D.out * o]);
  }
  tube(piece, pts, () => 0.0048, 6, i => (i % 2 ? gold : bright), P_SHINY, (i, p) => { const w = clamp((p[1] - 1.44) / 0.05, 0, 1) * 0.35; return [[B.chest, 1 - w], [B.neck, w]]; }, true);
  K.push(piece.geometry(null));
}
// periodic Catmull-Rom through (angle, y) control points round the torso
function loopY(ctrl, a) {
  const n = ctrl.length, t = (((a / TAU) % 1) + 1) % 1 * 360;
  let i = n - 1; for (let k = 0; k < n; k++) if (ctrl[k][0] <= t) i = k;
  const p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p0 = ctrl[(i + n - 1) % n], p3 = ctrl[(i + 2) % n];
  const span = ((p2[0] - p1[0]) + 360) % 360 || 360, s = (((t - p1[0]) + 360) % 360) / span;
  const s2 = s * s, s3 = s2 * s;
  return 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * s + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * s2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * s3);
}
const STRAP = [[0, 1.300], [40, 1.36], [80, 1.455], [130, 1.43], [180, 1.345], [230, 1.265], [270, 1.215], [320, 1.25]];
function bumbag(K, look, M, B) {
  const T = M.torso, chest = [[B.chest, 1]];
  const bag = lin(look.bumbag), strapC = lin(look.bumbag === 0xe9e9e9 ? 0x2b2d30 : 0x121212), zip = lin(0xa8acb2), pocket = lin(look.bumbag, 0.78);
  // strap: a flat band round the chest, over the left shoulder, under the right arm
  // one radius per step round the loop, the same for both edges: the outermost body point near it (neighbouring angles
  // and the band's height), smoothed along the loop, so the uneven shoulder rings can't saw the band's edge
  const NS = 64, rr = [];
  for (let i = 0; i < NS; i++) {
    const a = i / NS * TAU, y = loopY(STRAP, a);
    let r = 0;
    for (let da = -0.13; da <= 0.131; da += 0.065) for (let dy = -0.02; dy <= 0.0201; dy += 0.01) r = Math.max(r, T.at(y + dy, a + da));
    rr.push(r);
  }
  const rs = rr.map((_, i) => { let t = 0; for (let k = -2; k <= 2; k++) t += rr[(i + k + NS) % NS]; return t / 5; });
  const s = new Piece();
  s.grid(NS, 1, true, (u, v, i) => {
    const a = u * TAU, y = loopY(STRAP, a) + (v - 0.5) * 0.032, r = rs[i % NS] + 0.0045;
    return [[Math.sin(a) * r, y, T.cz + Math.cos(a) * r], strapC, P_OTHER, chest];
  });
  K.push(s.geometry(fromAxis(0, T.cz)));
  // the bag: a rounded, slightly banana-shaped box high on the chest, tilted with the strap
  const w = 0.20, h = 0.092, d = 0.052, zf = T.at(1.30, 0) + T.cz;
  const m = new THREE.Matrix4().makeRotationZ(0.3).setPosition(0.005, 1.30, zf + d / 2 + 0.004);
  const box = (bw, bh, bd, ox, oy, oz, col, round = 0) => {
    const g = new THREE.BoxGeometry(bw, bh, bd, round ? 4 : 1, round ? 2 : 1, round ? 2 : 1), P = g.attributes.position, piece = new Piece();
    for (let i = 0; i < P.count; i++) {
      let x = P.getX(i), y = P.getY(i), z = P.getZ(i);
      if (round) { const nx = x / (bw / 2), ny = y / (bh / 2); y *= 1 - 0.22 * nx ** 4; z *= (1 - 0.35 * nx ** 4) * (1 - 0.25 * Math.max(0, ny) ** 2); y -= 0.012 * nx * nx; }
      const v = new THREE.Vector3(x + ox, y + oy, z + oz).applyMatrix4(m);
      piece.v([v.x, v.y, v.z], col, P_OTHER, chest);
    }
    const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) piece.tri(ix[i], ix[i + 1], ix[i + 2]);
    const c = new THREE.Vector3(ox, oy, oz).applyMatrix4(m);
    K.push(piece.geometry((x, y, z) => [x - c.x, y - c.y, z - c.z]));
  };
  box(w, h, d, 0, 0, 0, bag, true);
  box(w * 0.86, 0.006, 0.006, 0, h / 2 - 0.02, d / 2 - 0.006, zip);
  box(w * 0.5, h * 0.42, 0.012, 0.012, -0.018, d / 2 - 0.002, pocket);
}
function socks(K, look, M, B, side) {
  const Lm = M.legs[side], shin = B['shin' + side], piece = new Piece(), col = lin(look.sockCol), rib = lin(look.sockCol, 0.82);
  const y0 = 0.095, y1 = look.sockH ?? 0.3, over = look.cut === 'long' ? 0.008 : 0.0035, rows = Math.max(4, Math.round((y1 - y0) / 0.02));
  piece.grid(20, rows, true, (u, v) => {
    const a = u * TAU, y = lerp(y0, y1, v), bunch = look.cut === 'long' ? 0.005 * smooth(0.8, 1, v) : 0;
    const r = Lm.at(y, a) + over + bunch;
    return [[Lm.cx + Math.sin(a) * r, y, Lm.cz + Math.cos(a) * r], v > 0.86 ? rib : col, P_OTHER, [[shin, 1]]];
  });
  K.push(piece.geometry(fromAxis(Lm.cx, Lm.cz)));
}
// TN-style runners: the body's own shoe triangles lifted 1.2 mm off the shoe (one geometry for every lad), side-projected
// onto a small painted texture per colourway: the gradient upper, the dark wavy "fingers" up the sides, the midsole with
// a clear air window at the heel, the outsole. A second skinned mesh on the same bones as the shoe (one draw call).
const tnGeoCache = new WeakMap(), TN_MAT = new Map();
function tnGeometry(body) {
  const g = body.geometry;
  let geo = tnGeoCache.get(g);
  if (geo !== undefined) return geo;
  const P = g.attributes.position, N = g.attributes.normal, part = g.attributes.aPart, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  if (!part || !N) { tnGeoCache.set(g, null); return null; }
  const pos = [], nor = [], uv = [], si = [], sw = [];
  for (let i = 0; i + 2 < P.count; i += 3) {
    if (part.getX(i) !== P_SHOE) continue;
    for (let k = 0; k < 3; k++) {
      const j = i + k, x = P.getX(j), y = P.getY(j), z = P.getZ(j), nx = N.getX(j), ny = N.getY(j), nz = N.getZ(j);
      const o = 0.0022 + 0.0065 * clamp(1 - y / 0.04, 0, 1);    // a chunkier shell, fattest at the sole (the air unit)
      pos.push(x + nx * o, y + ny * o, z + nz * o); nor.push(nx, ny, nz);
      uv.push(clamp((z + 0.06) / 0.235, 0, 1), clamp(y / 0.13, 0, 1));
      for (let q = 0; q < 4; q++) { si.push(SI.getComponent(j, q)); sw.push(SW.getComponent(j, q)); }
    }
  }
  geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  geo.computeBoundingSphere();
  tnGeoCache.set(g, geo);
  return geo;
}
function tnMaterial(look) {
  const key = look.tn.join(',');
  let m = TN_MAT.get(key);
  if (m) return m;
  const [c0, c1, sole, fin] = look.tn.map(h => '#' + h.toString(16).padStart(6, '0'));
  let map = null;
  if (typeof document !== 'undefined') {
    const W = 128, H = 64, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d'), Y = v => (1 - v) * H;                       // v = 0 at the sole (the texture is flipped)
    const gr = x.createLinearGradient(0, Y(0.25), 0, Y(0.85)); gr.addColorStop(0, c0); gr.addColorStop(1, c1);
    x.fillStyle = gr; x.fillRect(0, 0, W, H);
    x.strokeStyle = fin; x.lineWidth = 4.5; x.lineCap = 'round';           // the fingers, curling up towards the laces
    for (let k = 0; k < 5; k++) {
      const u = 0.1 + k * 0.14;
      x.beginPath(); x.moveTo(u * W, Y(0.22)); x.quadraticCurveTo((u - 0.04) * W, Y(0.5), (u + 0.1) * W, Y(0.78)); x.stroke();
    }
    x.fillStyle = sole; x.fillRect(0, Y(0.2), W, H - Y(0.2));                // midsole + outsole
    x.fillStyle = 'rgba(255,255,255,0.18)'; x.fillRect(0, Y(0.2), W, 2);
    x.fillStyle = 'rgba(205,225,245,0.85)';                                  // the clear air unit at the heel
    x.beginPath(); x.ellipse(0.16 * W, Y(0.12), 0.1 * W, 0.045 * H, 0, 0, TAU); x.fill();
    map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  }
  m = new THREE.MeshStandardMaterial({ map, color: map ? 0xffffff : look.tn[0], roughness: 0.55, metalness: 0.05 });
  TN_MAT.set(key, m);
  return m;
}
function tnMesh(h, body, look) {
  let mesh = h.__eshTN;
  if (!look.tn) { if (mesh) mesh.visible = false; return null; }
  if (!mesh) {
    const geo = tnGeometry(body); if (!geo) return null;
    mesh = new THREE.SkinnedMesh(geo, tnMaterial(look));
    mesh.name = 'eshay_tns'; mesh.frustumCulled = false; mesh.castShadow = false;
    mesh.position.copy(body.position); mesh.quaternion.copy(body.quaternion); mesh.scale.copy(body.scale);
    body.parent.add(mesh);
    mesh.bind(body.skeleton, body.bindMatrix);
    h.__eshTN = mesh;
  }
  mesh.material = tnMaterial(look); mesh.visible = true;
  bindTo(mesh, body);                                              // (kept from a rig he had before: on this one now)
  return mesh;
}
/** a kit mesh on this rig's body: under the same parent, bound to its skeleton (a no-op when it already is) */
function bindTo(mesh, body) {
  if (mesh.parent !== body.parent) {
    mesh.parent?.remove(mesh);
    mesh.position.copy(body.position); mesh.quaternion.copy(body.quaternion); mesh.scale.copy(body.scale);
    body.parent.add(mesh);
  }
  if (mesh.skeleton !== body.skeleton) mesh.bind(body.skeleton, body.bindMatrix);
}

// ------------------------------------------------------------------ dressing a lad
function bodyOf(h) { return h?.glb?.cloth?.bodies?.[0] || h?.glb?.root?.getObjectByName('BodyMerged') || null; }
const HIDE = ['Hair_Short', 'Hair_Long', 'Hair_Bun', 'Hair_Messy', 'Cap', 'Hood', 'Backpack', 'Guitar', 'Bottle'];
/** Put the eshay kit on Human h for look (call again after h.dress(look): it replaces the old kit). -> the kit mesh */
export function dressKit(h, look) {
  const body = bodyOf(h);
  if (!body || !body.skeleton || !body.material?.userData?.cloth) return null;
  if (!EYE_LIN) EYE_LIN = lin(0xf2efe8);
  const root = h.glb.root;
  for (const n of HIDE) { const o = root.getObjectByName(n); if (o) o.visible = false; }   // (the kit has its own hair)
  // the shared 'Other' colour is white for eshays: the kit's vertex colours are its real colours
  body.material.userData.partColors.value[P_OTHER].setRGB(1, 1, 1);
  const bones = body.skeleton.bones, bi = n => Math.max(0, bones.findIndex(b => b.name === n));
  const B = { head: bi('head'), neck: bi('neck'), chest: bi('chest'), shinL: bi('shinL'), shinR: bi('shinR') };
  const M = bodyMaps(body), K = [];
  hairTop(K, look, M, B);
  if (look.mullet) { const z0 = mullet(K, look, M, B); if (look.ratTail) ratTail(K, look, M, B, z0); }
  if (look.headwear === 'cap') cap(K, look, M, B);
  else if (look.headwear === 'bucket') bucket(K, look, M, B);
  if (look.chain) chain(K, look, M, B);
  if (look.bumbag != null) bumbag(K, look, M, B);
  socks(K, look, M, B, 'L'); socks(K, look, M, B, 'R');
  tnMesh(h, body, look);
  const geo = mergeGeometries(K, false);
  for (const g of K) g.dispose();
  geo.computeBoundingSphere();
  // drawn with the body's material, so it needs the body's colour format (RGBA in the rigs): another format is another
  // shader variant, and three.js would swap the material's program at every eshay, every frame (clothes.js colourLike)
  const want = body.geometry.attributes.color?.itemSize, have = geo.attributes.color?.itemSize;
  if (want && have && want !== have) {
    const n = geo.attributes.position.count, src = geo.attributes.color.array, c = new Float32Array(n * want).fill(1);
    for (let i = 0; i < n; i++) for (let k = 0; k < Math.min(want, have); k++) c[i * want + k] = src[i * have + k];
    geo.setAttribute('color', new THREE.Float32BufferAttribute(c, want));
  }
  let mesh = h.__eshKit;
  h._owned?.delete?.(mesh?.geometry); h.own?.(geo);               // (his own: people.js Human.dispose frees it with him)
  if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; mesh.material = body.material; bindTo(mesh, body); }
  else {
    mesh = new THREE.SkinnedMesh(geo, body.material);
    mesh.name = 'eshay_kit'; mesh.frustumCulled = false; mesh.castShadow = false;
    mesh.position.copy(body.position); mesh.quaternion.copy(body.quaternion); mesh.scale.copy(body.scale);
    body.parent.add(mesh);
    mesh.bind(body.skeleton, body.bindMatrix);
    h.__eshKit = mesh;
  }
  mesh.visible = true;
  h.__kitLook = look;
  return mesh;
}

/** h's rig was put away (people.js Human.sleep): its kit meshes went with it (the kit geometry is his own: freed),
 *  so dressKit / knifeFor build them again on the new rig */
export function forgetKit(h) { delete h.__eshKit; delete h.__eshTN; delete h.__knife; delete h.__kitLook; }

/**
 * The GPU crowd (src/crowd, people.js Human.onCrowd): a lad drawn by the crowd mid-distance or far off (going = true)
 * hands his rig to the pool of spare rigs - someone else gets it, re-dressed - so his kit comes off it first and stays
 * with him; a rig back on him (going = false: a spare one re-dressed for his look) gets the same kit back, bound to its
 * skeleton - no rebuild (a kit is ~5-9 ms to build) unless his look changed while he was in the crowd (a recycled pack).
 * In the crowd he is drawn as the crowd draws anyone (his clothes' colours; no cap, mullet, chain or TNs at that range).
 */
export function crowdKit(h, going) {
  if (going) {
    for (const m of [h.__eshKit, h.__eshTN, h.__knife]) m?.parent?.remove(m);
    return;
  }
  const body = bodyOf(h);
  if (!body || !body.skeleton || !body.material?.userData?.cloth) return;
  if (!h.__eshKit || h.__kitLook !== h.look) { dressKit(h, h.look); const k = knifeFor(h); if (k && !k.parent) attachKnife(h, k); if (k) k.visible = false; return; }
  const root = h.glb.root;
  for (const n of HIDE) { const o = root.getObjectByName(n); if (o) o.visible = false; }   // (dressKit's set-up, without building it)
  body.material.userData.partColors.value[P_OTHER].setRGB(1, 1, 1);
  h.__eshKit.material = body.material; bindTo(h.__eshKit, body); h.__eshKit.visible = true;
  if (h.__eshTN) { bindTo(h.__eshTN, body); h.__eshTN.visible = !!h.look?.tn; }
  if (h.__knife) attachKnife(h, h.__knife);
}
/** his look as the GPU crowd should draw it (src/crowd: Human.crowdLook): the kit's cap or bucket hat as the crowd's own
 *  cap / bucket hat, so the swap to his rig at ~36 m doesn't put a hat on him (the rest - mullet, chain, bum bag, socks -
 *  is too small to see out there) */
export function crowdLookOf(look) {
  const L = { ...look };
  if (look.headwear === 'cap' && look.capCol != null) { L.hat = look.capCol; L.hatType = 'cap'; }
  else if (look.headwear === 'bucket' && look.bucketCol != null) { L.hat = look.bucketCol; L.hatType = 'bucket'; }
  return L;
}
function attachKnife(h, k) {
  const hand = h.glb?.root?.getObjectByName('handR');
  if (hand && k.parent !== hand) { k.parent?.remove(k); hand.add(k); }
}

// ------------------------------------------------------------------ the knife
let knifeGeo = null, knifeMat = null;
function knifeGeometry() {
  if (knifeGeo) return knifeGeo;
  // grip frame: x = out of the palm, y = up (the spine), z = forward along the blade; origin = the middle of the grip
  const parts = [];
  const add = (g, hex) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.deleteAttribute('uv'); parts.push(g.index ? g.toNonIndexed() : g); };
  add(new THREE.BoxGeometry(0.017, 0.024, 0.1).translate(0, 0, 0.004), 0x1b1b1b);          // handle
  add(new THREE.BoxGeometry(0.019, 0.03, 0.007).translate(0, 0.001, 0.057), 0x6d7075);      // bolster
  const blade = new THREE.BufferGeometry(), t = 0.002, z0 = 0.06, z1 = 0.172;
  const v = [
    [-t, 0.011, z0], [t, 0.011, z0], [-t * 0.3, -0.013, z0], [t * 0.3, -0.013, z0],        // spine and edge at the bolster
    [-t, 0.01, z1 - 0.03], [t, 0.01, z1 - 0.03], [-t * 0.3, -0.008, z1 - 0.036], [t * 0.3, -0.008, z1 - 0.036],
    [0, 0.006, z1],                                                                              // the point
  ];
  const f = [[0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [4, 6, 8], [5, 8, 7], [4, 8, 5], [6, 7, 8], [0, 1, 3], [0, 3, 2]];
  const pos = []; for (const tri of f) for (const k of tri) pos.push(...v[k]);
  blade.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  blade.computeVertexNormals();
  add(blade, 0xe4e8ec);
  knifeGeo = mergeGeometries(parts.map(g => { if (!g.attributes.normal) g.computeVertexNormals(); return g; }), false);
  return knifeGeo;
}
// Where the knife sits in the hand bone's frame (shared by every lad: one rig). The grip point is the SERT pistol's
// (src/swat_models.js: 72 mm along the fingers, 27 mm out of the palm: inside the fist); the blade is turned so that
// at the stab's full reach (the Punch clip, or a Stab clip once the rig has one) it points straight ahead and a touch
// down, spine up. Measured once from the clip on the first lad, before anything else animates him.
let GRIP = null;
function gripFor(h, body, hand, bi) {
  if (GRIP) return GRIP;
  const m = new THREE.Matrix4().copy(body.skeleton.boneInverses[bi]).invert(), q = new THREE.Quaternion();
  m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  const fin = new THREE.Vector3(0, 1, 0).applyQuaternion(q), palm = new THREE.Vector3(0, 0, 1).cross(fin).normalize().applyQuaternion(q.clone().invert());
  const pos = new THREE.Vector3(0, 0.072, 0).addScaledVector(palm, 0.027);
  const act = h.glb.actions.Stab || h.glb.actions.Punch, mixer = h.glb.mixer, root = h.glb.root;
  let quat = null;
  if (act) {
    const dur = act.getClip().duration, inv = new THREE.Matrix4(), rel = new THREE.Matrix4();
    let best = -Infinity, bq = null;
    mixer.stopAllAction(); act.reset().play();
    for (let i = 0; i <= 30; i++) {
      act.time = dur * i / 30; mixer.update(0); root.updateMatrixWorld(true);
      rel.copy(inv.copy(root.matrixWorld).invert()).multiply(hand.matrixWorld);          // the hand in the rig's frame
      const z = rel.elements[14];
      if (z > best) { best = z; bq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(rel)); }
    }
    act.stop(); h.cur = null; h.oneShot = null;                  // (people.js: restart the base clip on the next update)
    const fwd = new THREE.Vector3(0, -0.12, 1).normalize(), up = new THREE.Vector3(0, 1, 0).addScaledVector(fwd, -fwd.y).normalize();
    const Qk = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, fwd), up, fwd));
    if (bq) quat = bq.invert().multiply(Qk);
  }
  if (!quat) {                                                   // no clip: the pistol's grip frame (blade along the fingers)
    const d0 = new THREE.Vector3(0, 1, 0), g0 = new THREE.Vector3().crossVectors(d0, palm), r = 20 * Math.PI / 180;
    const F = d0.clone().multiplyScalar(Math.cos(r)).addScaledVector(g0, Math.sin(r)), U = g0.clone().multiplyScalar(Math.cos(r)).addScaledVector(d0, -Math.sin(r));
    quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(palm, U, F));
  }
  return (GRIP = { pos, quat });
}
/** a folding knife in h's right hand, blade forward at the stab (hidden until it comes out) */
export function knifeFor(h) {
  if (h.__knife !== undefined) return h.__knife;
  const body = bodyOf(h), hand = h?.glb?.root?.getObjectByName('handR');
  if (!body || !hand) return (h.__knife = null);
  const i = body.skeleton.bones.indexOf(hand); if (i < 0) return (h.__knife = null);
  const G = gripFor(h, body, hand, i);
  knifeMat ||= new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.25, side: THREE.DoubleSide });   // (a bright blade reads at a distance)
  const k = new THREE.Mesh(knifeGeometry(), knifeMat);
  k.name = 'eshay_knife'; k.castShadow = false; k.visible = false;
  k.position.copy(G.pos); k.quaternion.copy(G.quat);
  hand.add(k);
  return (h.__knife = k);
}
