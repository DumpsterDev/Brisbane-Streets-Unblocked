// Overpasses: road bridges over another street, raised so the street really passes under them.
//
//   import { planOverpasses } from './overpass.js';
//   const OP = planOverpasses(W);
//   OP.raised: Map(road id -> Float32Array deck height per point), OP.ways: Set of those roads,
//   OP.deckSeg(road, i) -> is segment i (pts[i] .. pts[i + 1]) a deck (else it is the plain street, at 0),
//   OP.heightAt(road, x, z), OP.deckOver(x, z) (the highest raised deck over a point, 0 if none), OP.solid(road) (an
//   approach that isn't a bridge in OSM: an embankment, solid to the ground), OP.blocksAt(x, z) (no walking across
//   there at street level: an embankment or a deck without head room), OP.crossings, OP.structures, OP.skipped.
//   overpassesOf(W) plans once per world (ground.js, decks.js and roadnet.js share the plan).
//
// OSM maps an overpass (Turbot St over Roma St, Grey St over Montague Rd, the busways over Countess, Ernest and Glenelg
// Sts) as the bridge span only. The real approaches climb because the street under them runs in a cutting or the
// ground falls away; the game's ground is flat, and ground.js drew these bridges flat, across the street under them.
// Here each becomes a structure:
//   - its core: the bridge ways that cross a street-level road, grown through the ways OSM marks as raised (layer >= 1,
//     not motorway / trunk, which ground.js elevates on its own, and not river bridges, which stay flat decks);
//   - its anchors: the core's nodes where street-level roads meet it (height 0);
//   - ramps: where a crossing is too close to an anchor to clear a bus, the plain continuation of the same street at
//     that anchor (one road, or a busway's two carriageways splitting) joins the structure, and the ramp runs down it
//     from the core at the structure's grade; beyond the ramp foot that way stays the street, at 0.
// Heights: min(PLATEAU, grade x distance to the nearest anchor) on the core, falling away from the core at the same
// grade on the ramps. The grade is the least that gives every crossing HMIN (a bus under the deck), within GMAX. A
// crossing that still gets less than HCAR stays a junction (roadnet.js flatCrossings), and a structure where no car
// road under it gets HCAR stays flat (the William Jolly Bridge's north end over Coronation Dr: 6 m from North Quay).
import { CAR_TYPES } from './data.js';

const ELEV_HW = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
export const PLATEAU = 5.5;   // m deck top over the streets it crosses (soffit 4.3 m)
export const HMIN = 4.6;      // m over any street it crosses, if the grade allows (a bus under a 1.2 m deck)
export const HCAR = 3.4;      // m below this over a car road the crossing stays a junction
const GMIN = 0.06, GMAX = 0.12, GMAX_BUS = 0.08;
const EXT_WAY = 420, EXT_TOTAL = 900;   // m: longest plain way a ramp may take over, and in all per structure
const WATER = new Set([1, 10]);        // surface codes: river, lagoon

const hyp = (x, z) => Math.sqrt(x * x + z * z);
export const overpassesOf = W => W._overpasses || (W._overpasses = planOverpasses(W));
const lenOf = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; };

export function planOverpasses(W) {
  const car = r => r && CAR_TYPES.has(r.hw) && !r.area && r.pts && r.pts.length >= 2 && r.nodes && r.nodes.length === r.pts.length;
  // over the river for a third of its length or more: a river bridge (Victoria, William Jolly): it stays a flat deck
  const riverMemo = new Map();
  const overRiver = r => {
    let v = riverMemo.get(r);
    if (v === undefined) {
      let n = 0, w = 0;
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i], L = hyp(b[0] - a[0], b[1] - a[1]);
        for (let s = 1; s < L; s += 2) { n++; if (WATER.has(W.surfaceAt(a[0] + (b[0] - a[0]) * s / L, a[1] + (b[1] - a[1]) * s / L))) w++; }
      }
      v = n > 0 && w / n >= 0.3; riverMemo.set(r, v);
    }
    return v;
  };
  const core = r => car(r) && r.layer >= 1 && r.hw !== 'service' && !ELEV_HW.has(r.hw) && !overRiver(r);
  const bridge = r => core(r) && r.bridge;
  const street = r => car(r) && !(r.bridge && r.layer >= 1) && !(r.layer < 0);
  // what holds a structure down to 0 where it meets it: a road traffic uses that is drawn at street level, a street or a
  // bridge left flat (the William Jolly Bridge's river span under Grey St's approach). Not unnamed driveways, nor the
  // car-park ramps OSM hangs off the Turbot St flyover (they end under the deck), nor the motorway decks.
  const anchorRoad = r => car(r) && !ELEV_HW.has(r.hw) && !(r.layer < 0) && !((r.hw === 'service' || r.hw === 'living_street') && !r.name) &&
    (street(r) || !structOf.has(r));
  const at = new Map();                                  // node id -> car roads through it
  for (const r of W.roads) if (car(r)) for (const id of r.nodes) { let a = at.get(id); if (!a) at.set(id, a = []); if (!a.includes(r)) a.push(r); }
  // bus stops keep their road at street level (the platforms and shelters are on the ground: the Roma Street and South
  // Bank busway stations sit on OSM's raised busway)
  const stops = (W.points || []).filter(p => p.k === 'busstop');
  const SG = new Map();
  for (const p of stops) { const k = Math.floor(p.x / 20) * 100003 + Math.floor(p.z / 20); let l = SG.get(k); if (!l) SG.set(k, l = []); l.push(p); }
  const nearStop = (x, z, R = 14) => {
    for (let i = Math.floor((x - R) / 20); i <= Math.floor((x + R) / 20); i++) for (let j = Math.floor((z - R) / 20); j <= Math.floor((z + R) / 20); j++)
      for (const p of SG.get(i * 100003 + j) || []) if ((p.x - x) ** 2 + (p.z - z) ** 2 < R * R) return true;
    return false;
  };

  // ---------------------------------------------------------------- crossings: bridge segment x street segment, no shared node
  const C = 40, grid = new Map();
  const cellsOf = (a, b, fn) => {
    for (let x = Math.floor(Math.min(a[0], b[0]) / C); x <= Math.floor(Math.max(a[0], b[0]) / C); x++)
      for (let z = Math.floor(Math.min(a[1], b[1]) / C); z <= Math.floor(Math.max(a[1], b[1]) / C); z++) fn(x * 100003 + z);
  };
  for (const g of W.roads) {
    if (!street(g)) continue;
    for (let k = 1; k < g.pts.length; k++) cellsOf(g.pts[k - 1], g.pts[k], key => { let l = grid.get(key); if (!l) grid.set(key, l = []); l.push([g, k - 1]); });
  }
  const crossings = [];
  for (const b of W.roads) {
    if (!b.play || !bridge(b)) continue;
    const bn = new Set(b.nodes), seen = new Set();
    for (let i = 1; i < b.pts.length; i++) {
      const a = b.pts[i - 1], c = b.pts[i];
      cellsOf(a, c, key => {
        for (const [g, k] of grid.get(key) || []) {
          const tag = g.id + ':' + k; if (seen.has(tag + ':' + i)) continue; seen.add(tag + ':' + i);
          if (g.nodes.some(id => bn.has(id))) continue;
          const p = g.pts[k], q = g.pts[k + 1];
          const d1x = c[0] - a[0], d1z = c[1] - a[1], d2x = q[0] - p[0], d2z = q[1] - p[1], den = d1x * d2z - d1z * d2x;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((p[0] - a[0]) * d2z - (p[1] - a[1]) * d2x) / den, u = ((p[0] - a[0]) * d1z - (p[1] - a[1]) * d1x) / den;
          if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
          crossings.push({ b, seg: i - 1, t, x: a[0] + d1x * t, z: a[1] + d1z * t, under: g, h: 0 });
        }
      });
    }
  }

  // ---------------------------------------------------------------- structures: bridges grown through OSM-raised ways
  const structOf = new Map(), structures = [];
  for (const cr of crossings) {
    if (structOf.has(cr.b)) continue;
    const S = { core: new Set([cr.b]), ext: new Set(), crossings: [], bus: false }, st = [cr.b];
    structures.push(S); structOf.set(cr.b, S);
    while (st.length) {
      const r = st.pop();
      for (const id of r.nodes) for (const q of at.get(id) || []) {
        if (structOf.has(q) || !core(q)) continue;
        S.core.add(q); structOf.set(q, S); st.push(q);
      }
    }
  }
  for (const cr of crossings) structOf.get(cr.b).crossings.push(cr);
  for (const S of structures) S.bus = [...S.core].every(r => r.hw === 'busway');

  // distances over the points of a structure's ways, from sources (Dijkstra; structures are small)
  const graphOf = S => {
    const ways = [...S.core, ...S.ext], idx = new Map(), P = [], adj = [];
    const node = (id, p) => { let i = idx.get(id); if (i === undefined) { i = P.length; idx.set(id, i); P.push(p); adj.push([]); } return i; };
    for (const r of ways) for (let i = 0; i < r.pts.length; i++) {
      const a = node(r.nodes[i], r.pts[i]);
      if (i) { const b = idx.get(r.nodes[i - 1]), l = Math.max(0.3, hyp(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1])); adj[a].push([b, l]); adj[b].push([a, l]); }
    }
    const run = seeds => {
      const dist = new Float64Array(P.length).fill(Infinity), src = new Array(P.length).fill(null), heap = [];
      for (const [i, tag] of seeds) { dist[i] = 0; src[i] = tag; heap.push([0, i]); }
      while (heap.length) {
        let m = 0; for (let k = 1; k < heap.length; k++) if (heap[k][0] < heap[m][0]) m = k;
        const [d, i] = heap[m]; heap[m] = heap[heap.length - 1]; heap.pop();
        if (d > dist[i]) continue;
        for (const [j, l] of adj[i]) if (d + l < dist[j]) { dist[j] = d + l; src[j] = src[i]; heap.push([d + l, j]); }
      }
      return { dist, src };
    };
    const all = new Set(ways);
    const anchors = [];
    for (const [id, i] of idx) if ((at.get(id) || []).some(q => !all.has(q) && anchorRoad(q)) || nearStop(P[i][0], P[i][1])) anchors.push([i, id]);
    const A = run(anchors);
    const coreSeeds = [];
    for (const r of S.core) for (const id of r.nodes) coreSeeds.push([idx.get(id), id]);
    const K = run(coreSeeds);
    // at a point of a way: [distance to the nearest anchor, that anchor's node id]
    const near = (r, seg, t) => {
      const ia = idx.get(r.nodes[seg]), ib = idx.get(r.nodes[seg + 1]);
      const L = hyp(r.pts[seg + 1][0] - r.pts[seg][0], r.pts[seg + 1][1] - r.pts[seg][1]);
      const da = A.dist[ia] + t * L, db = A.dist[ib] + (1 - t) * L;
      return da <= db ? [da, A.src[ia]] : [db, A.src[ib]];
    };
    return { idx, A, K, anchors, near, ways };
  };
  // the plain continuation of the street at an anchor: every road there not in the structure is a street-level way of
  // the same name as a structure way there (one road, or a busway's two carriageways splitting)
  const merge = (S, T) => {                             // T joins S (two overpasses on one street, a ramp apart)
    for (const r of T.core) { S.core.add(r); structOf.set(r, S); }
    for (const r of T.ext) { S.ext.add(r); structOf.set(r, S); }
    for (const cr of T.crossings) S.crossings.push(cr);
    S.bus = S.bus && T.bus; T.merged = S;
  };
  const extend = (S, anchorId, budget) => {
    const roads = (at.get(anchorId) || []).filter(q => anchorRoad(q) || S.core.has(q) || S.ext.has(q));
    const inS = roads.filter(q => S.core.has(q) || S.ext.has(q)), out = roads.filter(q => !S.core.has(q) && !S.ext.has(q));
    if (!out.length || out.length > 2 || !inS.length) return 0;
    const names = new Set(inS.map(q => q.name).filter(Boolean));
    if (!out.every(q => street(q) && q.name && names.has(q.name))) return 0;
    const other = out.map(q => structOf.get(q)).find(T => T && T !== S && !T.merged);
    if (other) { merge(S, other); return 1; }
    if (out.some(q => structOf.has(q))) return 0;
    let used = 0;
    for (const q of out) {
      const l = lenOf(q.pts);
      if (l > EXT_WAY || used + l > budget) return 0;
      used += l;
    }
    for (const q of out) { S.ext.add(q); structOf.set(q, S); }
    return used;
  };

  const raised = new Map(), deck = new Map(), skipped = [];
  for (const S of structures) {
    if (S.merged) continue;
    const gmax = S.bus ? GMAX_BUS : GMAX;
    let G = graphOf(S), spent = 0;
    for (let guard = 0; guard < 16; guard++) {
      const short = S.crossings.filter(cr => gmax * G.near(cr.b, cr.seg, cr.t)[0] < HMIN);
      if (!short.length) break;
      let grew = 0;
      for (const id of new Set(short.map(cr => G.near(cr.b, cr.seg, cr.t)[1]))) grew += extend(S, id, EXT_TOTAL - spent - grew);
      if (!grew) break;
      spent += grew;
      G = graphOf(S);
    }
    let g = GMIN;
    for (const cr of S.crossings) g = Math.max(g, HMIN / Math.max(1, G.near(cr.b, cr.seg, cr.t)[0]));
    g = Math.min(g, gmax);
    for (const cr of S.crossings) cr.h = Math.min(PLATEAU, g * G.near(cr.b, cr.seg, cr.t)[0]);
    const carUnder = S.crossings.filter(cr => cr.under.hw !== 'service');
    const best = carUnder.length ? Math.max(...carUnder.map(cr => cr.h)) : 0;
    if (best < HCAR) {                                    // no street under it (driveways don't count) would clear a car
      skipped.push({ S, why: `${best.toFixed(1)} m at best` });
      for (const r of [...S.core, ...S.ext]) structOf.delete(r);
      continue;
    }
    S.g = g;
    // a continuation that joins two parts of the structure at both its ends (the busway between the Ernest and Glenelg
    // St bridges) stays up with them; the others ramp down from the core at the grade
    const inAt = id => (at.get(id) || []).filter(q => S.core.has(q) || S.ext.has(q)).length;
    const span = r => S.ext.has(r) && inAt(r.nodes[0]) > 1 && inAt(r.nodes[r.nodes.length - 1]) > 1;
    const hOf = (i, sp) => Math.max(0, Math.min(PLATEAU, g * G.A.dist[i], sp ? PLATEAU : PLATEAU - g * G.K.dist[i]));
    for (const r of G.ways) {
      const h = new Float32Array(r.pts.length), sp = span(r);
      for (let i = 0; i < r.pts.length; i++) h[i] = hOf(G.idx.get(r.nodes[i]), sp);
      const dk = new Uint8Array(r.pts.length - 1);
      let any = false;
      for (let i = 0; i + 1 < r.pts.length; i++) if (Math.max(h[i], h[i + 1]) > 0.05) { dk[i] = 1; any = true; }
      if (!any) { S.ext.delete(r); structOf.delete(r); continue; }   // a continuation the ramp never reached
      raised.set(r.id, h); deck.set(r.id, dk);
    }
    // Heights are per point and drawn straight between points, so a crossing in the middle of a long segment (Turbot St
    // over Roma St: 57 m, 5.5 m at one end, 0 at the other) sits lower than the graded profile. Lift the segment's ends
    // until the deck there is as high as planned, each no higher than the grade allows from its nearest anchor.
    for (const cr of S.crossings) {
      const h = raised.get(cr.b.id); if (!h) continue;
      const i = cr.seg, t = cr.t, ia = G.idx.get(cr.b.nodes[i]), ib = G.idx.get(cr.b.nodes[i + 1]);
      const la = g * G.A.dist[ia], lb = g * G.A.dist[ib];
      const lin = () => (1 - t) * h[i] + t * h[i + 1];
      const want = cr.h;
      if (lin() < want - 0.01) {
        const d = want - lin();
        h[i] = Math.min(la, Math.max(h[i], h[i] + d)); h[i + 1] = Math.min(lb, Math.max(h[i + 1], h[i + 1] + d));
        let rest = want - lin();
        if (rest > 0.01 && h[i] < la && t < 1) h[i] = Math.min(la, h[i] + rest / (1 - t));
        rest = want - lin();
        if (rest > 0.01 && h[i + 1] < lb && t > 0) h[i + 1] = Math.min(lb, h[i + 1] + rest / t);
      }
      cr.h = lin();
    }
    // a lifted node is shared with the way before / after it (Turbot St: the plateau way ends where the 57 m way to
    // Albert St starts): that way's height there follows, or the deck stepped 0.5 m at the node (map fault f0083)
    for (const r of G.ways) {
      const h = raised.get(r.id); if (!h) continue;
      for (const i of [0, r.pts.length - 1]) {
        const id = r.nodes[i];
        for (const q of G.ways) {
          if (q === r) continue;
          const qh = raised.get(q.id), qi = q.nodes.indexOf(id); if (!qh || qi < 0) continue;
          if (qh[qi] < h[i] - 0.01) qh[qi] = h[i];
        }
      }
    }
  }

  const kept = structures.filter(S => S.g !== undefined && !S.merged);
  return attachOverpass({ raised, deck, crossings: crossings.filter(cr => raised.has(cr.b.id)), structures: kept, skipped }, W);
}

/**
 * The overpass plan's queries over its data: the one code path for the live plan (planOverpasses ends here) and the
 * baked gameplay data. D: { raised: Map way id -> Float32Array point heights, deck: Map way id -> Uint8Array deck
 * segments, crossings, structures, skipped }. The raised ways and the deck grid are worked out here (from W.roads).
 */
export function attachOverpass(D, W) {
  const { raised, deck, crossings, structures, skipped } = D;
  // deck height of a raised way at (x, z): projection onto its centreline, linear between its points (roadnet deckAt)
  const heightAt = (r, x, z) => {
    const h = raised.get(r.id);
    if (!h) return undefined;
    let best = Infinity, bi = 0, bt = 0;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = a[0] + dx * t - x, ez = a[1] + dz * t - z, d2 = ex * ex + ez * ez;
      if (d2 < best) { best = d2; bi = i - 1; bt = t; }
    }
    return h[bi] + (h[bi + 1] - h[bi]) * bt;
  };
  const deckSeg = (r, i) => { const d = deck.get(r.id); return !!(d && d[i]); };
  const ways = new Set();
  for (const r of W.roads) if (raised.has(r.id)) ways.add(r);
  const solid = r => ways.has(r) && !r.bridge;
  // the highest raised deck over (x, z): within a way's ribbon (carriageway + 0.9 m), on a deck segment
  const DG = new Map(), DC = 25;
  for (const r of ways) for (let i = 1; i < r.pts.length; i++) {
    if (!deckSeg(r, i - 1)) continue;
    const a = r.pts[i - 1], b = r.pts[i], m = r.w / 2 + 1;
    for (let x = Math.floor((Math.min(a[0], b[0]) - m) / DC); x <= Math.floor((Math.max(a[0], b[0]) + m) / DC); x++)
      for (let z = Math.floor((Math.min(a[1], b[1]) - m) / DC); z <= Math.floor((Math.max(a[1], b[1]) + m) / DC); z++) {
        const k = x * 100003 + z; let l = DG.get(k); if (!l) DG.set(k, l = []); l.push([r, i - 1]);
      }
  }
  const deckOver = (x, z) => {
    let top = 0;
    for (const [r, i] of DG.get(Math.floor(x / DC) * 100003 + Math.floor(z / DC)) || []) {
      const a = r.pts[i], b = r.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = a[0] + dx * t - x, ez = a[1] + dz * t - z, half = r.w / 2 + 0.9;
      if (ex * ex + ez * ez > half * half) continue;
      const h = raised.get(r.id), y = h[i] + (h[i + 1] - h[i]) * t;
      if (y > top) top = y;
    }
    return top;
  };
  // can a person walk across (x, z) at street level? Not through an embankment, nor under a deck lower than head room
  const blocksAt = (x, z) => {
    for (const [r, i] of DG.get(Math.floor(x / DC) * 100003 + Math.floor(z / DC)) || []) {
      const a = r.pts[i], b = r.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
      let t = L2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = a[0] + dx * t - x, ez = a[1] + dz * t - z, half = r.w / 2 + 0.9;
      if (ex * ex + ez * ez > half * half) continue;
      const h = raised.get(r.id), y = h[i] + (h[i + 1] - h[i]) * t;
      if (y > 0.5 && (solid(r) || y < 3.7)) return true;
    }
    return false;
  };
  return { raised, deck, ways, heightAt, deckSeg, solid, deckOver, blocksAt, crossings, structures, skipped };
}
