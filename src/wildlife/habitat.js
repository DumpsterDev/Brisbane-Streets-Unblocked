// Where the animals live, from the OSM world (pure: W from src/osm/data.js, the decor's tree list). Deterministic.
//   planHabitat(W, { trees, bins, ibisSpots, seed }) -> {
//     territories   magpie nests: a park tree with open lawn round it (the swooping patches), a handful, far apart
//     magpies       ground spots for the foraging magpies (the nesting pair's mate, plus lawn birds)
//     crows         Torresian crows: plazas, the Mall, King George Square (by the bins)
//     currawongs    pied currawongs: park trees
//     gulls         silver gulls: South Bank by the water (the lagoon, the river walk)
//     ibises        the bin chickens, in little mobs (2026-10-23: many more of them): main.js's spots (bins by the crowd's
//                   loitering spots) each with a mate or two, plus colonies at the public BBQs, the plaza / Mall bins,
//                   King George Square, South Bank, the park benches on the lawns and the riverside paths; each bird
//                   knows the bin it raids (home.bin). ibisScale (phones: fewer) scales the mobs and the colonies.
//     possumTrees   brushtail possums' trees: in bush / park / garden cover, never a lone street tree
//   }
// Every ground spot is on dry, walkable, non-road ground in the play area (never water, buildings or carriageway).
export const HAB = {
  green: new Set([5, 13]),                  // grass, garden (src/osm/data.js CODES)
  soft: new Set([3, 4, 5, 9, 11, 12, 13]),  // ground a bird may stand on: footpath, plaza, grass, sand, path, mall, garden
  territories: 8, territorySep: 150,        // magpie nests (each one a swooping patch)
  cityParks: /Anzac Square|King George Square|Wickham Park|Queens? Gardens|Roma Street Parkland|Albert Park|Post Office Square/i,
  terrGreen: 0.45,                          // share of lawn / garden within 12 m of the nest tree
  magpiesExtra: 9, magpieSep: 70,
  crows: 8, crowSep: 110,
  currawongs: 6, currawongSep: 120,
  gulls: 10, gullSep: 18,
  possums: 22, possumSep: 28, possumGreen: 0.55,
  ibisColonySep: 30, ibisMob: [2, 5], ibisMates: [0, 2], ibisBinR: 6,
  ibisQuota: { place: 99, bbq: 10, mall: 6, southbank: 8, plaza: 6, river: 6, park: 5, lawn: 2 },   // (colonies of each kind, desktop)
  ibisPlaces: [['King George Square', 3], ['Queen Street Mall', 4], ['South Bank Parklands', 3], ['Streets Beach', 1], ['Roma Street Parkland', 2], ['Anzac Square', 1], ['Post Office Square', 1], ['Wickham Park', 1], ['City Botanic Gardens', 2]],
  nestKinds: new Set(['fig', 'raintree', 'plane', 'narrow', 'tree', 'street', 'jacaranda', 'conifer', 'figSmall', 'mallTree']),
  possumKinds: new Set(['fig', 'raintree', 'conifer', 'jacaranda', 'figSmall', 'tree', 'street', 'plane', 'narrow', 'mallTree']),
};
// how high a bird perches / a possum sits in each kind of tree (m above the ground) and how thick the trunk is (m)
export const TREE = {
  fig: { perch: 8.5, branch: 4.2, trunk: 0.9, r0: 1.2, r1: 0.78, h: 4.3 }, figSmall: { perch: 5.5, branch: 3.2, trunk: 0.55, r0: 0.7, r1: 0.45, h: 2.6 },
  raintree: { perch: 7, branch: 3.8, trunk: 0.45, r0: 0.4, r1: 0.29, h: 4 }, plane: { perch: 7.5, branch: 4, trunk: 0.3, r0: 0.2, r1: 0.13, h: 4.5 },
  narrow: { perch: 7, branch: 3.6, trunk: 0.28, r0: 0.15, r1: 0.1, h: 2.6 }, jacaranda: { perch: 5, branch: 2.8, trunk: 0.25, r0: 0.28, r1: 0.18, h: 2.6 },
  conifer: { perch: 7, branch: 3.5, trunk: 0.3, r0: 0.34, r1: 0.16, h: 9 }, mallTree: { perch: 6, branch: 3.2, trunk: 0.28, r0: 0.24, r1: 0.14, h: 4.5 },
  palm: { perch: 9, branch: 8, trunk: 0.25, r0: 0.25, r1: 0.2, h: 9 }, royalPalm: { perch: 14, branch: 13, trunk: 0.3, r0: 0.36, r1: 0.28, h: 13 },
  pandanus: { perch: 3.5, branch: 2.5, trunk: 0.15, r0: 0.15, r1: 0.12, h: 2.5 }, bottle: { perch: 5.5, branch: 4.5, trunk: 1.1, r0: 1.2, r1: 0.4, h: 4.5 },
  default: { perch: 6, branch: 3.4, trunk: 0.28, r0: 0.2, r1: 0.14, h: 3.4 },
};
/** the trunk's radius at height y above its foot (decor.js draws them as tapered cylinders) */
export function trunkR(kind, y) { const T = TREE[kind] || TREE.default, k = Math.max(0, Math.min(1, y / T.h)); return T.r0 + (T.r1 - T.r0) * k; }
export const treeInfo = kind => TREE[kind] || TREE.default;

export function rng32(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** share of green cover (grass / garden) in a disc of radius r round (x, z) (a ring sample) */
export function greenShare(W, x, z, r) {
  let g = 0, n = 0;
  for (const k of [0.35, 0.7, 1]) for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2 + k;
    n++; if (HAB.green.has(W.surfaceAt(x + Math.cos(a) * r * k, z + Math.sin(a) * r * k))) g++;
  }
  return g / n;
}
/** dry, walkable, off the road, in play, not under anything: a place an animal can stand */
export function standOk(W, x, z) {
  if (!(W.playable ? W.playable(x, z) : W.inPlay(x, z))) return false;
  const c = W.surfaceAt(x, z);
  if (!HAB.soft.has(c)) return false;
  if (W.isWater?.(x, z)) return false;
  return true;
}
/** a stand-ok spot near (x, z) within r (a few deterministic tries, prefer green) or null */
export function spotNear(W, x, z, r, R, preferGreen = true, tries = 18) {
  let fallback = null;
  for (let i = 0; i < tries; i++) {
    const a = R() * Math.PI * 2, d = Math.sqrt(R()) * r, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
    if (!standOk(W, px, pz)) continue;
    if (!preferGreen || HAB.green.has(W.surfaceAt(px, pz))) return { x: px, z: pz };
    fallback = fallback || { x: px, z: pz };
  }
  return fallback;
}
function pickSpread(cands, n, sep, score = c => c.score ?? 0) {
  const out = [];
  for (const c of [...cands].sort((a, b) => score(b) - score(a))) {
    if (out.length >= n) break;
    if (out.some(o => Math.hypot(o.x - c.x, o.z - c.z) < sep)) continue;
    out.push(c);
  }
  return out;
}

export function planHabitat(W, { trees = [], bins = [], ibisSpots = [], seed = 20261004, ibisScale = 1 } = {}) {
  const R = rng32(seed);
  const T = trees.map(t => (Array.isArray(t) ? { x: t[0], z: t[1], kind: t[2] } : t))
    .filter(t => (W.playable ? W.playable(t.x, t.z) : W.inPlay(t.x, t.z)) && W.surfaceAt(t.x, t.z) !== 1 && W.surfaceAt(t.x, t.z) !== 6);
  const parkOf = (x, z) => { const a = W.areaAt?.(x, z); return a && a.park ? a.label : null; };
  // ---- magpie territories: a nest tree in a park with lawn round it, far apart; named parks first
  const terrC = [];
  for (const t of T) {
    if (!HAB.nestKinds.has(t.kind) || W.isRoad(t.x, t.z)) continue;
    const g = greenShare(W, t.x, t.z, 12);
    if (g < HAB.terrGreen) continue;
    const park = parkOf(t.x, t.z);
    terrC.push({ x: t.x, z: t.z, kind: t.kind, park, score: g + (park ? 0.5 : 0) + (HAB.cityParks.test(park || '') ? 0.6 : 0) + R() * 0.15 });
  }
  // (at most two nests a park: the Botanic Gardens would otherwise take them all)
  const perPark = new Map();
  const territories = pickSpread(terrC, 64, HAB.territorySep).filter(t => {
    const k = (t.park || '').replace(/^.*, /, '');
    const n = perPark.get(k) || 0; if (t.park && n >= 2) return false;
    perPark.set(k, n + 1); return true;
  }).slice(0, HAB.territories).map((t, i) => ({ id: i, ...t, r: 26 }));
  // ---- foraging magpies: the mate on the lawn by each nest, and lawn birds elsewhere
  const magpies = [];
  for (const t of territories) { const s = spotNear(W, t.x, t.z, 14, R); if (s) magpies.push({ ...s, home: t.id }); }
  const lawnC = [];
  for (const t of T) {
    if (W.isRoad(t.x, t.z)) continue;
    const g = greenShare(W, t.x, t.z, 10);
    if (g < 0.5) continue;
    const s = spotNear(W, t.x, t.z, 10, R); if (s) lawnC.push({ ...s, score: g + R() * 0.3 });
  }
  for (const s of pickSpread(lawnC.filter(c => !territories.some(t => Math.hypot(t.x - c.x, t.z - c.z) < 40)), HAB.magpiesExtra, HAB.magpieSep)) magpies.push({ x: s.x, z: s.z, home: -1 });
  // ---- crows: by bins on paved public places (plazas, the Mall, wide footpaths)
  const crowC = [];
  for (const b of bins) {
    const c = W.surfaceAt(b.x, b.z);
    if (!(c === 4 || c === 12 || c === 3) || !standOk(W, b.x, b.z)) continue;
    const s = spotNear(W, b.x, b.z, 4, R, false); if (s) crowC.push({ ...s, score: (c === 4 || c === 12 ? 1 : 0) + R() });
  }
  const crows = pickSpread(crowC, HAB.crows, HAB.crowSep);
  // ---- currawongs: park trees (a lawn spot under them), away from the magpie nests
  const curC = lawnC.filter(c => territories.every(t => Math.hypot(t.x - c.x, t.z - c.z) > 60));
  const currawongs = pickSpread(curC.map(c => ({ ...c, score: R() })), HAB.currawongs, HAB.currawongSep);
  // ---- gulls: South Bank near the water (the lagoon, the river walk): a scan on a 5 m grid
  const gullC = [], GULL_RINGS = [6, 12, 18];   // (one array, not one per grid cell: no load-time garbage)
  const bb = W.bbox || { x0: -2000, z0: -2000, x1: 2000, z1: 2000 };
  for (let x = bb.x0; x < bb.x1; x += 5) for (let z = bb.z0; z < bb.z1; z += 5) {
    if (!W.inSouthBank?.(x, z) || !standOk(W, x, z)) continue;
    let wet = false;
    for (let i = 0; i < 8 && !wet; i++) { const a = i / 8 * Math.PI * 2; for (const d of GULL_RINGS) if (W.isWater(x + Math.cos(a) * d, z + Math.sin(a) * d)) { wet = true; break; } }
    if (wet) gullC.push({ x: x + (R() - 0.5) * 3, z: z + (R() - 0.5) * 3, score: R() });
  }
  const gulls = pickSpread(gullC.filter(c => standOk(W, c.x, c.z)), HAB.gulls, HAB.gullSep);
  // ---- possums: trees in bush / park / garden cover
  const posC = [];
  for (const t of T) {
    if (!HAB.possumKinds.has(t.kind) || W.isRoad(t.x, t.z)) continue;
    const g = greenShare(W, t.x, t.z, 8);
    if (g < HAB.possumGreen) continue;
    posC.push({ x: t.x, z: t.z, kind: t.kind, park: parkOf(t.x, t.z), score: g + (parkOf(t.x, t.z) ? 0.4 : 0) + R() * 0.3 });
  }
  const possumTrees = pickSpread(posC, HAB.possums, HAB.possumSep);
  // every tree near a spot (for perching on the way, and for possums to run between)
  const treeGrid = new Map();
  const key = (x, z) => Math.floor(x / 40) + ',' + Math.floor(z / 40);
  for (const t of T) { const k = key(t.x, t.z); let l = treeGrid.get(k); if (!l) treeGrid.set(k, l = []); l.push(t); }
  function treesNear(x, z, r) {
    const out = [];
    for (let i = Math.floor((x - r) / 40); i <= Math.floor((x + r) / 40); i++) for (let j = Math.floor((z - r) / 40); j <= Math.floor((z + r) / 40); j++) {
      for (const t of treeGrid.get(i + ',' + j) || []) if (Math.hypot(t.x - x, t.z - z) <= r) out.push(t);
    }
    return out;
  }
  const ibises = planIbises(W, { ibisSpots, bins, lawn: lawnC, scale: ibisScale, R: rng32(seed + 77) });
  return { territories, magpies, crows, currawongs, gulls, ibises, possumTrees, treesNear, trees: T };
}

/** how many bin chickens a device gets: scale (the mobs and colonies, planIbises), max (drawn at once), draw (m) */
export function ibisTier({ touch = false, lite = false } = {}) {
  // (draw: m; past it an ibis is a few pixels - phones stop drawing them sooner)
  // (near: the brains, at most; mid: the shader-posed flock in view - src/wildlife/ibis_lod.js; max: both)
  return lite ? { scale: 0.5, near: 6, mid: 8, max: 14, draw: 40 } : touch ? { scale: 0.75, near: 14, mid: 24, max: 38, draw: 75 } : { scale: 1, near: 16, mid: 40, max: 56, draw: 80 };
}
/** the bin chickens: mobs round main.js's spots and colonies where Brisbane's ibises really hang about (point lookups
 *  only: bins, BBQs, benches, the named places - no grid scans). -> [{ x, z, colony, bin: {x, z} | null }] */
export function planIbises(W, { ibisSpots = [], bins = [], lawn = [], scale = 1, R = rng32(20261023) } = {}) {
  const out = [];
  const okBins = bins.filter(b => (W.playable ? W.playable(b.x, b.z) : W.inPlay(b.x, b.z)) && !W.isRoad(b.x, b.z));
  const binNear = (x, z) => { let best = null, bd = HAB.ibisBinR; for (const b of okBins) { const d = Math.hypot(b.x - x, b.z - z); if (d < bd) { bd = d; best = { x: b.x, z: b.z }; } } return best; };
  const k = Math.max(0.2, Math.min(1.5, scale));
  const mob = (cx, cz, n, colony, why = 'spot') => {
    const bin = binNear(cx, cz);
    for (let i = 0, tries = 0; i < n && tries < n * 6; tries++) {
      const s = i === 0 && standOk(W, cx, cz) ? { x: cx, z: cz } : spotNear(W, cx, cz, 2.5 + i * 0.8, R, false, 8);
      if (!s || out.some(o => Math.hypot(o.x - s.x, o.z - s.z) < 0.7)) continue;
      out.push({ x: s.x, z: s.z, colony, bin, why }); i++;
    }
  };
  // main.js's spots, each with a mate or two
  let col = 0;
  for (const s of ibisSpots) {
    if (!standOk(W, s.x, s.z)) continue;
    const [a, b] = HAB.ibisMates, extra = Math.round((a + R() * (b - a + 1) - 0.5) * k);
    mob(s.x, s.z, 1 + Math.max(0, extra), col++);
  }
  // colonies: the public BBQs (the snags), plaza / Mall bins, South Bank, park benches on the lawns, the riverside paths
  const cands = [];
  const add = (x, z, score, why) => { if (standOk(W, x, z) || spotNear(W, x, z, 3, R, false, 6)) cands.push({ x, z, score: score + R() * 0.4, why }); };
  for (const p of W.pointsOf ? W.pointsOf('bbq') : []) add(p.x, p.z, 2.2, 'bbq');
  for (const b of okBins) {
    const c = W.surfaceAt(b.x, b.z), sb = !!W.inSouthBank?.(b.x, b.z);
    if (c === 4 || c === 12 || sb) add(b.x, b.z, (c === 12 ? 2.3 : 1.2) + (sb ? 0.6 : 0), sb ? 'southbank' : c === 12 ? 'mall' : 'plaza');
  }
  const wetNear = (x, z) => { for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; if (W.isWater?.(x + Math.cos(a) * 14, z + Math.sin(a) * 14)) return true; } return false; };
  for (const p of W.pointsOf ? W.pointsOf('bench') : []) {
    if (!(W.playable ? W.playable(p.x, p.z) : W.inPlay(p.x, p.z))) continue;
    const c = W.surfaceAt(p.x, p.z);
    if (c === 11 && wetNear(p.x, p.z)) add(p.x, p.z, 1.1, 'river');
    else if (HAB.green.has(c) || greenShare(W, p.x, p.z, 6) > 0.5) add(p.x, p.z, 0.9, 'park');
  }
  for (const c of lawn.slice(0, 400)) cands.push({ x: c.x, z: c.z, score: 0.5 + R() * 0.3, why: 'lawn' });
  for (const [name, n] of HAB.ibisPlaces) {
    const p = W.place?.(name); if (!p) continue;
    // (the Mall is long and narrow: its mobs spread along it, on the Mall itself)
    const mall = /Mall/.test(name) && W.inMall;
    for (let i = 0; i < n; i++) {
      let s = null;
      if (mall) for (let t = 0; t < 40 && !s; t++) { const a = R() * Math.PI * 2, d = R() * 160, x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d; if (W.inMall(x, z) && standOk(W, x, z)) s = { x, z }; }
      else s = spotNear(W, p.x, p.z, 25, R, false, 24);
      if (s) cands.push({ x: s.x, z: s.z, score: 3 + R(), why: 'place' });
    }
  }
  const taken = out.map(o => ({ x: o.x, z: o.z }));
  const picked = [], quota = {};
  for (const c of cands.sort((a, b) => b.score - a.score)) {
    const q = HAB.ibisQuota[c.why] ?? 4;
    if ((quota[c.why] = (quota[c.why] || 0)) >= (c.why === 'place' ? q : Math.max(1, Math.round(q * k)))) continue;
    if (c.why === 'place' && R() > 0.35 + 0.65 * k) continue;     // (phones: fewer of the named squares' extra mobs)
    const sep = c.why === 'place' ? 14 : HAB.ibisColonySep;      // (the named squares get a few mobs each)
    if (picked.some(o => Math.hypot(o.x - c.x, o.z - c.z) < sep) || taken.some(o => Math.hypot(o.x - c.x, o.z - c.z) < 10)) continue;
    picked.push(c); quota[c.why]++;
  }
  for (const c of picked) {
    const [a, b] = HAB.ibisMob, n = Math.max(1, Math.round((a + R() * (b - a)) * (0.55 + 0.45 * k)));
    const s = standOk(W, c.x, c.z) ? c : spotNear(W, c.x, c.z, 3, R, false, 8);
    if (s) mob(s.x, s.z, n, col++, c.why);
  }
  return out;
}
