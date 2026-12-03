// Open water, shared (2026-10-27: out of src/osm/ground.js, which uses it): the river wherever no deck is drawn over it -
// where someone knocked off a bridge falls in (src/ragdoll.js), where you can jump or walk in (src/water/index.js), and
// what the walkable raster refuses over the river (src/osm/data.js walkable). Pure (no three): the online room builds
// the same function from the sim pack (server/world.mjs), so a jump off a bridge lands in the same water online as solo.
// The 1 m raster runs a deck's cells up to a metre past its railing (and src/osm/decks.js paints the flat decks over the
// river as road), so next to a deck the drawn rings decide: in the river's polygon and on no drawn deck = water.
import { pointInPolyHoles, ringBBox } from './data.js';

export class PolyIndex {
  constructor(polys, cell = 50) {
    this.cell = cell; this.polys = []; this.bb = []; this.grid = new Map();
    for (const p of polys || []) {
      if (!p || !p[0] || p[0].length < 3) continue;
      const bb = ringBBox(p[0]), i = this.polys.length;
      this.polys.push(p); this.bb.push(bb);
      for (let cx = Math.floor(bb[0] / cell); cx <= Math.floor(bb[2] / cell); cx++) for (let cz = Math.floor(bb[1] / cell); cz <= Math.floor(bb[3] / cell); cz++) {
        const k = cx * 100003 + cz; let a = this.grid.get(k); if (!a) this.grid.set(k, a = []); a.push(i);
      }
    }
  }
  find(x, z) {
    const a = this.grid.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (!a) return -1;
    for (const i of a) { const b = this.bb[i]; if (x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && pointInPolyHoles(this.polys[i], x, z)) return i; }
    return -1;
  }
  has(x, z) { return this.find(x, z) >= 0; }
}

/** -> { openWater(x, z), onDrawnDeck(x, z) } from W (its raster, bbox, water polygons) and the ground build's drawn decks */
export function makeOpenWater(W, pedKept, flatRings) {
  const PB = W.bbox, inPlay = (x, z) => x >= PB.x0 && x < PB.x1 && z >= PB.z0 && z < PB.z1;
  const surfAt = (x, z) => (inPlay(x, z) ? W.surfaceAt(x, z) : -1);
  const waterIdx = new PolyIndex(W.water, 60);
  const deckIdx = new PolyIndex((pedKept || []).concat((flatRings || []).filter(r => r && r.length > 2).map(r => [r])), 40);
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
  const openWater = (x, z) => {
    const c = surfAt(x, z);
    if (c === 1) return !deckIdx.has(x, z);
    if (c !== 7 && c !== 2 && c !== 8) return false;
    let nearRiver = false;                       // (cheap first: only a deck cell beside the river can be over it)
    for (let i = 0; i < 8 && !nearRiver; i++) nearRiver = surfAt(x + NB[i][0] * 1.5, z + NB[i][1] * 1.5) === 1 || surfAt(x + NB[i][0] * 3, z + NB[i][1] * 3) === 1;
    return nearRiver && waterIdx.has(x, z) && !deckIdx.has(x, z);
  };
  return { openWater, onDrawnDeck: (x, z) => deckIdx.has(x, z) };
}
