// Traffic control on the street approaches (Phase 6B street review, 2026-10-04): where the holding lines and the Give Way /
// Stop signs go, and the stop lines of signalised approaches that have no signalised crossing mapped across them.
//
//   import { controlLines } from './regsigns.js';
//   const L = controlLines(W);      // cached on W; shared by ground.js (paint) and decor.js (signs)
//   -> [{ kind: 'giveway' | 'stop' | 'signal', x, z, dx, dz, full, w, road, junction: [x, z] }]
//      (x, z) = centre of the line on the road's centreline, (dx, dz) = travel of the traffic it holds, full = it spans
//      the whole carriageway (one-way) else the half left of the centreline (left-hand traffic)
//
// Australian practice (AS 1742.2 / MUTCD Qld): a STOP sign has a solid holding line, a GIVE WAY sign a broken one, both
// at the edge of the road being entered; signalised approaches have a solid stop line ~1.5 m before the pedestrian
// crossing (src/osm/ground.js draws those behind each mapped signalised crossing) or at the kerb line of the cross street.
// OSM gives highway=give_way / stop / traffic_signals as nodes (data.js points k 'giveway' / 'stop' / 'signal'); the
// approach they control is the way they sit on, towards the nearest junction.
import { CAR_TYPES } from './data.js';

const MINOR_OK = new Set(['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified',
  'living_street', 'service', 'trunk', 'trunk_link', 'busway', 'road']);
const RANK = { trunk: 9, trunk_link: 8, primary: 8, primary_link: 7, secondary: 7, secondary_link: 6, tertiary: 6, tertiary_link: 5,
  residential: 4, unclassified: 4, living_street: 3, service: 2, busway: 5, road: 3 };

export function controlLines(W) {
  if (W._controlLines) return W._controlLines;
  const out = [];
  // the street graph: car ways at ground level, node -> [road, index] refs and degree
  const refs = new Map(), deg = new Map();
  for (const r of W.roads) {
    if (!r.play || !CAR_TYPES.has(r.hw) || r.area || (r.bridge && r.layer >= 1) || (r.layer || 0) < 0 || !r.nodes || r.nodes.length !== r.pts.length) continue;
    const n = r.nodes.length;
    for (let i = 0; i < n; i++) {
      const id = r.nodes[i];
      deg.set(id, (deg.get(id) || 0) + (i > 0) + (i < n - 1));
      let a = refs.get(id); if (!a) refs.set(id, a = []); a.push(r, i);
    }
  }
  const isJ = id => (deg.get(id) || 0) >= 3;
  // walk along road r from index i in direction dir up to maxD metres; -> {id, x, z, d} of the first junction node or null
  const toJunction = (r, i, dir, maxD) => {
    let d = 0;
    for (let k = i + dir; k >= 0 && k < r.pts.length; k += dir) {
      d += Math.hypot(r.pts[k][0] - r.pts[k - dir][0], r.pts[k][1] - r.pts[k - dir][1]);
      if (d > maxD) return null;
      if (isJ(r.nodes[k])) return { id: r.nodes[k], k, x: r.pts[k][0], z: r.pts[k][1], d };
    }
    return null;
  };
  // the widest other road at junction node id (not r): its half-width is how far the holding line sits back
  const crossHalf = (id, r) => {
    const a = refs.get(id) || [];
    let h = 0;
    for (let k = 0; k < a.length; k += 2) if (a[k] !== r) h = Math.max(h, a[k].w / 2);
    return h || 3;
  };
  // a point dist metres from index i of r along direction dir (towards higher index for +1)
  const along = (r, i, dir, dist) => {
    let k = i, left = dist;
    while (k + dir >= 0 && k + dir < r.pts.length) {
      const a = r.pts[k], b = r.pts[k + dir], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L >= left) { const t = left / (L || 1); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (b[0] - a[0]) / (L || 1), (b[1] - a[1]) / (L || 1)]; }
      left -= L; k += dir;
    }
    const a = r.pts[Math.max(0, k - dir)] || r.pts[k], b = r.pts[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [b[0], b[1], (b[0] - a[0]) / L * dir * dir, (b[1] - a[1]) / L];
  };
  // signalised crossings ground.js already puts stop lines behind
  const sigX = (W.crossings || []).filter(c => c.sig);
  const crossedBySig = (x0, z0, x1, z1) => sigX.some(c => {
    const mx = (c.a[0] + c.b[0]) / 2, mz = (c.a[1] + c.b[1]) / 2;
    if (Math.abs(mx - x0) > 45 || Math.abs(mz - z0) > 45) return false;
    return segHit(x0, z0, x1, z1, c.a[0], c.a[1], c.b[0], c.b[1]);
  });
  const seen = new Set();
  // one line on approach (r, from index i heading dir towards junction J), set back `back` m from the junction centre
  const addLine = (kind, r, J, dir, back) => {
    const ow = r.oneway || 0;
    if ((ow === 1 && dir === -1) || (ow === -1 && dir === 1)) return;            // traffic can't approach this way
    const key = r.id + ':' + J.id + ':' + dir;
    if (seen.has(key)) return; seen.add(key);
    const p = along(r, J.k, -dir, back);                                           // back from the junction, against travel
    if (!p) return;
    const dx = -p[2], dz = -p[3];                                                  // walking back gave the reverse direction
    out.push({ kind, x: +p[0].toFixed(2), z: +p[1].toFixed(2), dx: +dx.toFixed(4), dz: +dz.toFixed(4), full: !!ow, w: r.w, road: r.id, name: r.name || '', junction: [J.x, J.z] });
  };
  const play = W.playable || W.inPlay;
  // ---- give way / stop nodes
  for (const kind of ['giveway', 'stop']) for (const p of W.pointsOf(kind)) {
    if (!play(p.x, p.z)) continue;
    const a = refs.get(p.id); if (!a) continue;
    if (isJ(p.id)) {
      // tagged on the junction node itself: the minor arm(s) give way
      let lo = 99;
      for (let k = 0; k < a.length; k += 2) lo = Math.min(lo, RANK[a[k].hw] || 3);
      for (let k = 0; k < a.length; k += 2) {
        const r = a[k], i = a[k + 1];
        if ((RANK[r.hw] || 3) !== lo || !MINOR_OK.has(r.hw)) continue;
        const J = { id: p.id, k: i, x: r.pts[i][0], z: r.pts[i][1] };
        for (const dir of [1, -1]) if (i - dir >= 0 && i - dir < r.pts.length) addLine(kind, r, J, dir, crossHalf(p.id, r) + 1.2);
      }
      continue;
    }
    for (let k = 0; k < a.length; k += 2) {
      const r = a[k], i = a[k + 1];
      if (!MINOR_OK.has(r.hw)) continue;
      const f = toJunction(r, i, 1, 35), b = toJunction(r, i, -1, 35);
      const pick = f && b ? (f.d <= b.d ? [f, 1] : [b, -1]) : f ? [f, 1] : b ? [b, -1] : null;
      if (!pick) continue;
      const [J, dir] = pick;
      // the node marks the holding line; one drawn inside the junction (closer than the cross street's kerb) moves out
      addLine(kind, r, J, dir, Math.max(J.d, crossHalf(J.id, r) + 1.2));
    }
  }
  // ---- signalised approaches with no signalised crossing across them
  const sigNodes = W.pointsOf('signal').filter(p => play(p.x, p.z) && p.c !== 'pedestrian_crossing');
  const done = new Set();
  for (const p of sigNodes) {
    const a = refs.get(p.id); if (!a) continue;
    const arms = [];
    if (isJ(p.id)) {
      for (let k = 0; k < a.length; k += 2) { const r = a[k], i = a[k + 1]; for (const dir of [1, -1]) if (i - dir >= 0 && i - dir < r.pts.length) arms.push([r, { id: p.id, k: i, x: r.pts[i][0], z: r.pts[i][1], d: 0 }, dir]); }
    } else for (let k = 0; k < a.length; k += 2) {
      const r = a[k], i = a[k + 1];
      const f = toJunction(r, i, 1, 30), b = toJunction(r, i, -1, 30);
      const pick = f && b ? (f.d <= b.d ? [f, 1] : [b, -1]) : f ? [f, 1] : b ? [b, -1] : null;
      if (pick) arms.push([r, pick[0], pick[1]]);
    }
    for (const [r, J, dir] of arms) {
      if (!MINOR_OK.has(r.hw) || r.hw === 'service') continue;
      const key = r.id + ':' + J.id + ':' + dir;
      if (done.has(key)) continue; done.add(key);
      const back = Math.max(J.d || 0, crossHalf(J.id, r) + 2.0);
      const q = along(r, J.k, -dir, back + 22);
      // a signalised crossing on this arm near the junction already has its stop line (ground.js crossings)
      if (q && crossedBySig(J.x, J.z, q[0], q[1])) continue;
      addLine('signal', r, J, dir, back);
    }
  }
  W._controlLines = out;
  return out;
}

function segHit(ax, az, bx, bz, cx, cz, dx, dz) {
  const d = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / d, u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
