// Crown and extra builders for civic landmarks and hand-added buildings (src/osm/crowns/index.js, data/looks/README.md).
//   crowns: { name: (api, spec) => bool }   return true if it covered the roof (no rooftop plant boxes)
//   extras: { name: (api, spec) => void }   extra geometry for one building (sky decks, exoskeletons, domes...)

// arcdeck { cx, cz, r, w, a0, a1, y, t, key }: a curved slab (the Star Brisbane Sky Deck) centred on (cx, cz), radius r
// to the middle of its width w, from angle a0 to a1 (degrees, x axis = 0, towards +z = 90), top at y, t thick.
function arcdeck(api, x) {
  const A = api.key(x.key || 'crownWhite');
  const r0 = x.r - x.w / 2, r1 = x.r + x.w / 2, y1 = x.y, y0 = x.y - (x.t || 3);
  const n = Math.max(8, Math.round(Math.abs(x.a1 - x.a0) / 5));
  const P = (a, r) => [x.cx + Math.cos(a) * r, x.cz + Math.sin(a) * r];
  for (let i = 0; i < n; i++) {
    const ta = (x.a0 + (x.a1 - x.a0) * i / n) * Math.PI / 180, tb = (x.a0 + (x.a1 - x.a0) * (i + 1) / n) * Math.PI / 180;
    const ia = P(ta, r0), ib = P(tb, r0), oa = P(ta, r1), ob = P(tb, r1);
    api.hquad(A, ia[0], ia[1], ib[0], ib[1], ob[0], ob[1], oa[0], oa[1], y1, 1, 1);        // top
    api.hquad(A, ia[0], ia[1], ib[0], ib[1], ob[0], ob[1], oa[0], oa[1], y0, -1, 1);       // soffit
    api.wall(A, ob[0], ob[1], oa[0], oa[1], y0, y1, 0, 1, y0, y1);                          // outer edge (faces out)
    api.wall(A, ia[0], ia[1], ib[0], ib[1], y0, y1, 0, 1, y0, y1);                          // inner edge
  }
  for (const t of [x.a0, x.a1]) {                                                           // end caps, both ways
    const a = t * Math.PI / 180, i = P(a, r0), o = P(a, r1);
    api.wall(A, i[0], i[1], o[0], o[1], y0, y1, 0, 1, y0, y1);
    api.wall(A, o[0], o[1], i[0], i[1], y0, y1, 0, 1, y0, y1);
  }
  // a glass balustrade along the outer edge
  const G = api.key('crownGlass');
  for (let i = 0; i < n; i++) {
    const ta = (x.a0 + (x.a1 - x.a0) * i / n) * Math.PI / 180, tb = (x.a0 + (x.a1 - x.a0) * (i + 1) / n) * Math.PI / 180;
    const oa = P(ta, r1 - 0.2), ob = P(tb, r1 - 0.2);
    api.wall(G, ob[0], ob[1], oa[0], oa[1], y1, y1 + 1.2, 0, 1, y1, y1 + 1.2);
  }
}

export default {
  crowns: {},
  extras: { arcdeck },
};
