// Brisbane City Hall solid as drawn (the City Hall report, 2026-10-06: "I could go inside"). src/osm/data.js
// cityHallSolid() makes the OSM outline solid (the portico open only in front of the bronze gates); the Blender model
// (assets/cityhall.glb) stands up to 1.4 m outside that outline in places (its west end, the plinth, the sides), and its
// columns and gates stand in the open portico. This turns what the model has at body height (0.25 - 2.4 m over the ground)
// outside the solid outline into collider strips: the model's own footprint, in the facade frame, in CELL m rows.
//
//   const polys = cityHallModelPolys(hall, CS, ch)   // hall: the placed CityHall group (matrixWorld up to date)
//   for (const p of polys) col.addPoly(p, 92)
// Steps (the granite in the open portico) stay walkable.

const CELL = 0.4, Y0 = 0.25, Y1 = 2.4, STEP = 0.18;

/** -> [[[x, z] x4] ...] collider quads for the model's body-height surfaces outside CS's solid outline */
export function cityHallModelPolys(hall, CS, ch, pointInRing) {
  const fx = ch.facing[0], fz = ch.facing[1], ux = -fz, uz = fx;
  const cells = new Map();                 // row (d) -> Set of columns (u)
  const P = [0, 0, 0], A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0];
  const xf = (m, attr, i, out) => {
    const x = attr.getX(i), y = attr.getY(i), z = attr.getZ(i), e = m.elements;
    out[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; out[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; out[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  };
  const solid = (x, z) => pointInRing(CS.ring, x, z) && !CS.open(x, z);
  hall.updateMatrixWorld(true);
  hall.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const g = o.geometry, pos = g.attributes.position, I = g.index, m = o.matrixWorld;
    const steps = /granite/i.test(o.material?.name || '');            // (granite: the plinth and the portico steps)
    const n = I ? I.count / 3 : pos.count / 3;
    for (let t = 0; t < n; t++) {
      xf(m, pos, I ? I.getX(3 * t) : 3 * t, A); xf(m, pos, I ? I.getX(3 * t + 1) : 3 * t + 1, B); xf(m, pos, I ? I.getX(3 * t + 2) : 3 * t + 2, C);
      if (Math.max(A[1], B[1], C[1]) < Y0 || Math.min(A[1], B[1], C[1]) > Y1) continue;
      const e = Math.max(Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]), Math.hypot(C[0] - A[0], C[1] - A[1], C[2] - A[2]), Math.hypot(C[0] - B[0], C[1] - B[1], C[2] - B[2]));
      const k = Math.max(1, Math.ceil(e / STEP));
      for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
        const a = i / k, b = j / k, c = 1 - a - b;
        P[0] = A[0] * c + B[0] * a + C[0] * b; P[1] = A[1] * c + B[1] * a + C[1] * b; P[2] = A[2] * c + B[2] * a + C[2] * b;
        if (P[1] < Y0 || P[1] > Y1 || solid(P[0], P[2])) continue;
        if (steps && CS.open(P[0], P[2])) continue;                  // (the steps up to the gates: walkable)
        if (CS.doorGap?.(P[0], P[2])) continue;                      // (the three doors stand open: tools/blocks/king_george_square)
        const d = (P[0] - ch.x) * fx + (P[2] - ch.z) * fz, u = (P[0] - ch.x) * ux + (P[2] - ch.z) * uz;
        const r = Math.floor(d / CELL), q = Math.floor(u / CELL);
        let s = cells.get(r); if (!s) cells.set(r, s = new Set()); s.add(q);
      }
    }
  });
  // rows of cells -> runs along u -> quads (world space)
  const W = (d, u) => [ch.x + fx * d + ux * u, ch.z + fz * d + uz * u];
  const polys = [];
  for (const [r, s] of cells) {
    const qs = [...s].sort((a, b) => a - b);
    for (let i = 0; i < qs.length;) {
      let j = i; while (j + 1 < qs.length && qs[j + 1] === qs[j] + 1) j++;
      const d0 = r * CELL, d1 = d0 + CELL, u0 = qs[i] * CELL, u1 = (qs[j] + 1) * CELL;
      polys.push([W(d0, u0), W(d1, u0), W(d1, u1), W(d0, u1)]);
      i = j + 1;
    }
  }
  return polys;
}
