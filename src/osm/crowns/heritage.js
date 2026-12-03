// Heritage roofs and ornaments for the city's classical and Gothic buildings (looks in data/looks/heritage.json):
// the Customs House's copper dome, Parliament House's square mansard dome, the Treasury's corner cupolas, cathedral
// towers and spires, nave and hipped roofs, pediments. From Commons photos of each building (see heritage.json).
//   extras: { name: (api, spec) => void }   (src/osm/crowns/index.js; api from buildings.js crownApi)
// Positions are world metres (x east, z south); angles in degrees; heights absolute (the building's base is 0).
const TAU = Math.PI * 2, rad = d => d * Math.PI / 180;

// a vertical triangle with its normal along out (stri only flips triangles that face down; a vertical one keeps its
// winding, so order the corners to face out)
function vtri(api, A, a, b, c, out, us) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
  if (nx * out[0] + nz * out[1] < 0) api.stri(A, ...a, ...c, ...b, us);
  else api.stri(A, ...a, ...b, ...c, us);
}
// a wall from a to b facing away from (cx, cz)
function wallOut(api, A, ax, az, bx, bz, y0, y1, cx, cz, u0 = 0, u1 = 1, v0 = 0, v1 = 1) {
  const nx = -(bz - az), nz = bx - ax, mx = (ax + bx) / 2 - cx, mz = (az + bz) / 2 - cz;
  if (nx * mx + nz * mz < 0) api.wall(A, bx, bz, ax, az, y0, y1, u1, u0, v0, v1);
  else api.wall(A, ax, az, bx, bz, y0, y1, u0, u1, v0, v1);
}
const ringPts = (cx, cz, r, n, rot) => Array.from({ length: n }, (_, i) => { const a = rot + TAU * i / n; return [cx + Math.cos(a) * r, cz + Math.sin(a) * r]; });
// a prism: n-sided ring of walls (a drum, a column, a turret) from y0 to y1, outward
function drum(api, A, cx, cz, r, y0, y1, n = 16, rot = 0) {
  const P = ringPts(cx, cz, r, n, rot);
  for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; wallOut(api, A, a[0], a[1], b[0], b[1], y0, y1, cx, cz); }
}
// a lathe from a profile [[r, y], ...] bottom to top (sloped / curved parts; r may reach 0 at the top)
function lathe(api, A, cx, cz, prof, n = 24, rot = 0) {
  const rings = prof.map(([r, y]) => ringPts(cx, cz, r, n, rot).map(p => [p[0], y, p[1]]));
  for (let k = 0; k < prof.length - 1; k++) {
    const P = rings[k], Q = rings[k + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (prof[k][0] > 1e-4) api.stri(A, ...P[i], ...P[j], ...Q[j]);
      if (prof[k + 1][0] > 1e-4) api.stri(A, ...P[i], ...Q[j], ...Q[i]);
    }
  }
}
// a flat annulus (a cornice ledge, a gallery floor) at y, r0..r1
function annulus(api, A, cx, cz, r0, r1, y, n = 24, s = 1) {
  const I = ringPts(cx, cz, r0, n, 0), O = ringPts(cx, cz, r1, n, 0);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; api.hquad(A, I[i][0], I[i][1], I[j][0], I[j][1], O[j][0], O[j][1], O[i][0], O[i][1], y, s, 1); }
}

// dome { cx, cz, r, y, drum = 0, rise, sides = 32, rot = 0, key = 'verdigris', drumKey = 'sandstone', lantern: { r, h } }
// a dome on a drum with a cornice, a lantern and a finial (sides: 4 and rot 45 = a square mansard dome: Parliament)
function dome(api, x) {
  const A = api.key(x.key || 'verdigris'), D = api.key(x.drumKey || 'sandstone');
  const n = x.sides || 32, rot = rad(x.rot || 0), sq = n <= 8 ? 1 / Math.cos(Math.PI / n) : 1;   // (polygon radius to its corners)
  const r = x.r * sq, y0 = x.y, yd = y0 + (x.drum || 0), rise = x.rise ?? x.r;
  if (x.drum) {
    drum(api, D, x.cx, x.cz, r * 1.04, y0, yd, n, rot);
    lathe(api, D, x.cx, x.cz, [[r * 1.16, yd], [r * 1.16, yd + 0.001], [r * 1.02, yd + 0.45]], n, rot);   // the cornice ledge
    annulus(api, D, x.cx, x.cz, r * 1.04, r * 1.16, yd, n, -1);
  }
  const b = yd + (x.drum ? 0.45 : 0), prof = [];
  for (let k = 0; k <= 10; k++) { const t = k / 10 * Math.PI / 2; prof.push([r * Math.cos(t), b + rise * Math.sin(t)]); }
  if (x.lantern) prof[prof.length - 1][0] = Math.min(x.lantern.r * sq, r * 0.2);   // open at the top for the lantern
  lathe(api, A, x.cx, x.cz, prof, n, rot);
  if (x.lantern) {
    const L = x.lantern, yl = b + rise * 0.98, lr = L.r * sq;
    drum(api, D, x.cx, x.cz, lr, yl, yl + L.h, n <= 8 ? n : 8, rot);
    lathe(api, A, x.cx, x.cz, [[lr * 1.15, yl + L.h], [lr * 0.2, yl + L.h + lr * 0.9], [0.06, yl + L.h + lr * 0.9 + 1.2], [0, yl + L.h + lr * 0.9 + 1.25]], n <= 8 ? n : 8, rot);
  } else lathe(api, A, x.cx, x.cz, [[0.12, b + rise], [0, b + rise + 1.2]], 6);   // a finial
}
// spire { cx, cz, w, y, h, sides = 8, rot = 22.5, key = 'slate' } a tapering spire to a point (+ a small finial)
function spire(api, x) {
  const A = api.key(x.key || 'slate'), n = x.sides || 8, rot = rad(x.rot ?? 22.5), r = x.w / 2 / Math.cos(Math.PI / n);
  lathe(api, A, x.cx, x.cz, [[r, x.y], [r * 0.08, x.y + x.h * 0.97], [0, x.y + x.h]], n, rot);
  if (x.ledge !== false) annulus(api, A, x.cx, x.cz, 0, r * 1.02, x.y, n, -1);
}
// tower { cx, cz, w, d = w, heading, y0 = 0, y1, look = true, key } a square tower: with look its faces are the
// building's own facade (Gothic lancets, sash windows), else a plain material; a cap on top
function tower(api, x) {
  const A = x.look !== false ? api.lookAcc(x.y1) : api.key(x.key || 'sandstone');
  const h = rad(x.heading || 0), dx = Math.sin(h), dz = Math.cos(h), px = dz, pz = -dx, hw = x.w / 2, hd = (x.d || x.w) / 2, y0 = x.y0 || 0;
  const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x.cx + dx * hd * a + px * hw * b, x.cz + dz * hd * a + pz * hw * b]);
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = C[i], b = C[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    wallOut(api, A, a[0], a[1], b[0], b[1], y0, x.y1, x.cx, x.cz, api.U(s), api.U(s + L), api.V(y0), api.V(x.y1));
    s += L;
  }
  api.hquad(api.key(x.capKey || x.key || 'sandstone'), C[0][0], C[0][1], C[1][0], C[1][1], C[2][0], C[2][1], C[3][0], C[3][1], x.y1, 1, 1);
}
// gable { cx, cz, len, wid, heading, y, rise, key = 'slate', endKey } a pitched roof along heading with gable ends.
// endKey 'look': the gable ends in the building's own wall colour, as a plain screen above y (no windows): the same
// material and draw call as its walls (St Luke's red brick: the city has no brick key, and brickRed fell back to dark)
function gable(api, x) {
  const look = x.endKey === 'look';
  const A = api.key(x.key || 'slate'), E = look ? api.lookAcc(x.y - 0.01) : api.key(x.endKey || x.key || 'slate');
  const h = rad(x.heading || 0), dx = Math.sin(h), dz = Math.cos(h), px = dz, pz = -dx, L = x.len / 2, W = x.wid / 2, y = x.y, yr = x.y + x.rise;
  const P = (a, b, yy) => [x.cx + dx * L * a + px * W * b, yy, x.cz + dz * L * a + pz * W * b];
  const e00 = P(-1, -1, y), e01 = P(-1, 1, y), e10 = P(1, -1, y), e11 = P(1, 1, y), r0 = P(-1, 0, yr), r1 = P(1, 0, yr);
  api.stri(A, ...e00, ...e10, ...r1); api.stri(A, ...e00, ...r1, ...r0);
  api.stri(A, ...e01, ...r0, ...r1); api.stri(A, ...e01, ...r1, ...e11);
  vtri(api, E, e00, e01, r0, [-dx, -dz], look ? 1 : undefined); vtri(api, E, e10, e11, r1, [dx, dz], look ? 1 : undefined);   // (the look's UVs are metres)
}
// hip { cx, cz, len, wid, heading, y, rise, key = 'paleRoof' } a hipped roof: four slopes to a ridge (or a point)
function hip(api, x) {
  const A = api.key(x.key || 'paleRoof');
  const h = rad(x.heading || 0), dx = Math.sin(h), dz = Math.cos(h), px = dz, pz = -dx, L = x.len / 2, W = x.wid / 2;
  const rl = Math.max(0, L - W), y = x.y, yr = x.y + x.rise;
  const P = (a, b, yy) => [x.cx + dx * a + px * b, yy, x.cz + dz * a + pz * b];
  const e00 = P(-L, -W, y), e01 = P(-L, W, y), e10 = P(L, -W, y), e11 = P(L, W, y), r0 = P(-rl, 0, yr), r1 = P(rl, 0, yr);
  api.stri(A, ...e00, ...e10, ...r1); api.stri(A, ...e00, ...r1, ...r0);
  api.stri(A, ...e01, ...r0, ...r1); api.stri(A, ...e01, ...r1, ...e11);
  api.stri(A, ...e00, ...r0, ...e01); api.stri(A, ...e10, ...e11, ...r1);
}
// pediment { ax, az, bx, bz, y, rise, key = 'sandstone', out } a triangular gable on a facade edge a-b (out: which
// way it faces, [ox, oz]), with a thin sloped coping
function pediment(api, x) {
  const A = api.key(x.key || 'sandstone'), mx = (x.ax + x.bx) / 2, mz = (x.az + x.bz) / 2;
  const a = [x.ax, x.y, x.az], b = [x.bx, x.y, x.bz], c = [mx, x.y + x.rise, mz];
  vtri(api, A, a, b, c, x.out);
  const o = x.out, t = 0.6;           // the back face, t behind
  const a2 = [x.ax - o[0] * t, x.y, x.az - o[1] * t], b2 = [x.bx - o[0] * t, x.y, x.bz - o[1] * t], c2 = [mx - o[0] * t, x.y + x.rise, mz - o[1] * t];
  vtri(api, A, a2, b2, c2, [-o[0], -o[1]]);
  api.stri(A, ...a, ...c, ...c2); api.stri(A, ...a, ...c2, ...a2); api.stri(A, ...b, ...b2, ...c2); api.stri(A, ...b, ...c2, ...c);
}
// cupolas { at: [[x, z], ...], r, y, drum, rise, key, drumKey } small domes (the Treasury's corner pavilions)
function cupolas(api, x) {
  for (const [cx, cz] of x.at) dome(api, { cx, cz, r: x.r, y: x.y, drum: x.drum ?? 1.2, rise: x.rise ?? x.r, sides: x.sides || 16, key: x.key || 'zinc', drumKey: x.drumKey || 'sandstone' });
}

// colonnade { ax, az, bx, bz, out: [ox, oz], depth = 2.6, n, r = 0.45, y0 = 0, y1, key = 'sandstone', plinth = 0.8,
//   beam = 1.4, pediment: rise } a portico or columned verandah in front of a facade edge a-b: n round columns
//   (fluted look from 12 sides) on a plinth, `depth` m out from the wall, a beam (entablature) on top running back to the
//   wall as a roof slab, and an optional pediment over it (Customs House's Corinthian portico, the GPO's columned bays)
function colonnade(api, x) {
  const A = api.key(x.key || 'sandstone');
  const ax = x.ax, az = x.az, bx = x.bx, bz = x.bz, L = Math.hypot(bx - ax, bz - az);
  if (L < 1) return;
  const ux = (bx - ax) / L, uz = (bz - az) / L, ox = x.out[0], oz = x.out[1], d = x.depth ?? 2.6;
  const r = x.r ?? 0.45, y0 = x.y0 || 0, y1 = x.y1, pl = x.plinth ?? 0.8, beam = x.beam ?? 1.4;
  const n = Math.max(2, x.n || Math.round(L / 3.2) + 1);
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1), cx = ax + ux * L * t + ox * d, cz = az + uz * L * t + oz * d;
    api.obox(A, cx, cz, ux, uz, r * 1.35, r * 1.35, y0, y0 + pl, 1, false);              // square base
    drum(api, A, cx, cz, r, y0 + pl, y1 - 0.5, 12);                                      // shaft
    api.obox(A, cx, cz, ux, uz, r * 1.3, r * 1.3, y1 - 0.5, y1, 1, false);                // capital
  }
  // the beam along the column line and the roof slab back to the wall
  const mx = (ax + bx) / 2 + ox * d, mz = (az + bz) / 2 + oz * d, hl = L / 2 + r * 1.4;
  api.obox(A, mx, mz, ux, uz, hl, r * 1.5, y1, y1 + beam, 1, true);
  const sx = (ax + bx) / 2 + ox * d / 2, sz = (az + bz) / 2 + oz * d / 2;
  api.obox(A, sx, sz, ux, uz, hl, d / 2 + r * 1.5, y1 + beam - 0.35, y1 + beam, 1, true);
  if (x.pediment) {
    const e = r * 1.4, p0x = ax - ux * e + ox * (d + r * 1.5), p0z = az - uz * e + oz * (d + r * 1.5);
    const p1x = bx + ux * e + ox * (d + r * 1.5), p1z = bz + uz * e + oz * (d + r * 1.5);
    pediment(api, { ax: p0x, az: p0z, bx: p1x, bz: p1z, y: y1 + beam, rise: x.pediment, key: x.key || 'sandstone', out: [ox, oz] });
  }
}
// palisade { pts: [[x, z], ...], h = 1.8, gap = 0.16, y0 = 0, key = 'black', postEvery = 3 } an iron palisade fence:
// thin square bars with a top and bottom rail and stouter posts (the fences round Customs House and the old churches)
function palisade(api, x) {
  const A = api.key(x.key || 'black'), h = x.h ?? 1.8, y0 = x.y0 || 0, gap = x.gap ?? 0.16, pe = x.postEvery ?? 3;
  for (let k = 0; k < x.pts.length - 1; k++) {
    const [ax, az] = x.pts[k], [bx, bz] = x.pts[k + 1], L = Math.hypot(bx - ax, bz - az);
    if (L < 0.1) continue;
    const ux = (bx - ax) / L, uz = (bz - az) / L;
    for (const yy of [y0 + 0.12, y0 + h - 0.15]) api.obox(A, (ax + bx) / 2, (az + bz) / 2, ux, uz, L / 2, 0.025, yy, yy + 0.05, 1, true);
    for (let s = 0; s <= L; s += gap) api.obox(A, ax + ux * s, az + uz * s, ux, uz, 0.012, 0.012, y0, y0 + h, 1, false);
    for (let s = 0; s <= L; s += pe) api.obox(A, ax + ux * s, az + uz * s, ux, uz, 0.06, 0.06, y0, y0 + h + 0.12, 1, false);
  }
}

// verandah { ax, az, bx, bz, out: [ox, oz], depth = 2.6, tiers = 2, floor = 3.9, key = 'white', lace = key, roofKey = 'steel' }
// a Brisbane pub or terrace verandah along a facade edge a-b: slim posts every ~2.6 m, a balcony floor and balustrade
// on each upper tier, a lace frieze under every tier, and a corrugated-iron skillion over the top (the Transcontinental,
// the Stock Exchange Hotel, Harris Terrace). Ground tier posts stand on the footpath at `depth` from the wall.
function verandah(api, x) {
  const A = api.key(x.key || 'white'), Lc = api.key(x.lace || x.key || 'white'), Rf = api.key(x.roofKey || 'steel');
  const ax = x.ax, az = x.az, bx = x.bx, bz = x.bz, L = Math.hypot(bx - ax, bz - az);
  if (L < 2) return;
  const ux = (bx - ax) / L, uz = (bz - az) / L, ox = x.out[0], oz = x.out[1], d = x.depth ?? 2.6;
  const tiers = x.tiers ?? 2, fl = x.floor ?? 3.9, n = Math.max(2, Math.round(L / 2.6) + 1);
  const mx = (ax + bx) / 2, mz = (az + bz) / 2;
  for (let t = 0; t < tiers; t++) {
    const y0 = t * fl, y1 = (t + 1) * fl;
    for (let i = 0; i < n; i++) {                                                           // posts
      const s = i / (n - 1) * L, px = ax + ux * s + ox * (d - 0.1), pz = az + uz * s + oz * (d - 0.1);
      api.obox(A, px, pz, ux, uz, 0.07, 0.07, y0, y1, 1, false);
    }
    const ex = mx + ox * (d - 0.1), ez = mz + oz * (d - 0.1);
    api.obox(Lc, ex, ez, ux, uz, L / 2, 0.03, y1 - 0.5, y1 - 0.12, 1, true);                    // lace frieze under the tier
    // the shadowed ceiling under the floor or roof above: from the street it is what makes a verandah read as deep
    api.obox(api.key('darkGrey'), mx + ox * d / 2, mz + oz * d / 2, ux, uz, L / 2, d / 2, y1 - 0.26, y1 - 0.2, 1, true);
    if (t > 0) {
      const fx = mx + ox * d / 2, fz = mz + oz * d / 2;
      api.obox(A, fx, fz, ux, uz, L / 2, d / 2, y0 - 0.2, y0, 1, true);                       // balcony floor
      api.obox(Lc, ex, ez, ux, uz, L / 2, 0.03, y0 + 0.08, y0 + 0.95, 1, true);                // balustrade (lace panels)
      api.obox(A, ex, ez, ux, uz, L / 2, 0.06, y0 + 0.95, y0 + 1.05, 1, true);                 // hand rail
    }
  }
  // corrugated-iron skillion over the top tier, falling from the wall to the post line
  const yt = tiers * fl, w0 = [ax, yt + 0.7, az], w1 = [bx, yt + 0.7, bz];
  const e0 = [ax + ox * (d + 0.2), yt, az + oz * (d + 0.2)], e1 = [bx + ox * (d + 0.2), yt, bz + oz * (d + 0.2)];
  api.stri(Rf, ...w0, ...w1, ...e1); api.stri(Rf, ...w0, ...e1, ...e0);
}

export default {
  crowns: {},
  extras: { dome, spire, tower, gable, hip, pediment, cupolas, colonnade, palisade, verandah },
};
