// Water queries for the player's swimming, the sharks and the jet skis (src/water/*). Pure: no three.js, so the tests
// (tools/test_water.mjs) run them on the real map in Node.
//
//   const Q = createWaterQuery(W, { inLagoonRing, openWater, standable, blocked });
//   Q.kindAt(x, z)      -> 'river' | 'lagoon' | 'pond' | 'fountain' | null
//   Q.surfaceY(kind)    -> the water surface height there (river -1.8, the Streets Beach sheet 0.145, ponds 0.0)
//   Q.depthAt(x, z, k)  -> how deep it is (the river: deep everywhere; the lagoon and ponds: shelving from the edge)
//   Q.swimmable(x, z)   -> { kind, y } where it's deep enough to swim (else null: wading, or dry)
//   Q.bankDist(x, z, R) -> metres to the nearest ground that isn't river (R if none within R): sharks keep to the
//                          middle, CityCats too
//   Q.climbOut(x, z, r) -> { x, z, y } the nearest spot within r m you can climb out onto (dry, standable, room), or null
//   Q.climbOutOver(x, z, r) -> the same over a railing / fence / seawall lip (only the spot itself needs room)
//   Q.nearestExit(x, z, R)  -> the nearest dry standable spot within R m (the hold-E / Space "haul me out" fallback)
//
// Surface codes (src/osm/data.js): 1 river, 10 lagoon / pond / pool; the Streets Beach lagoon and the King George Square
// fountain are drawn by decor over other ground and registered with W.addWater (W.isWater sees them).
export const RIVER_Y = -1.8;                 // src/osm/data.js WATER_Y (the river plane, src/osm/ground.js riverPlane)
export const POND_Y = 0.0;                   // src/osm/ground.js LAG_WATER_Y (raster ponds / pools)
export const LAGOON_Y = 0.145;               // src/osm/decor.js: the Streets Beach sheet at FOOT + 0.025
export const SWIM_DEPTH = 1.15;              // deeper than this you swim; shallower you wade (main.js)

export function createWaterQuery(W, o = {}) {
  const inRing = o.inLagoonRing || (() => false);
  // the river where no deck is drawn over it (src/osm/ground.js openWater: the raster runs bridge cells a metre past
  // their railings); without it, the raster's river
  const open = (x, z) => (W.openWater ? !!W.openWater(x, z) : W.surfaceAt(x, z) === 1);
  // ...and under a bridge that spans it (a drawn deck with the river on both sides of it): you can swim and ride under
  // the bridges. Per 1 m cell, cached (only deck / road cells over the water are ever asked).
  const under = new Map();
  const DIRS = [[1, 0], [0, 1], [0.7071, 0.7071], [0.7071, -0.7071]];
  const RB = W.riverBridges || null;
  function underDeck(x, z) {
    // under a river bridge's raised span (src/osm/riverbridges.js): all river, whatever the raster paints there (the
    // Goodwill Bridge's shade canopies are path / roof cells)
    if (RB && RB.maskAt(x, z) && RB.inBand(x, z, 0.5)) return true;
    const c = W.surfaceAt(x, z);
    if (c !== 7 && c !== 2 && c !== 8) return false;
    const ix = Math.floor(x), iz = Math.floor(z), key = ix * 65536 + iz;
    let v = under.get(key);
    if (v !== undefined) return v;
    v = false;
    if (!W.onDrawnDeck || W.onDrawnDeck(ix + 0.5, iz + 0.5)) {
      const end = (dx, dz) => {
        for (let d = 1.5; d <= 45; d += 1.5) {
          const px = ix + 0.5 + dx * d, pz = iz + 0.5 + dz * d, k = W.surfaceAt(px, pz);
          if (k === 1) return true;
          if (k !== 7 && k !== 2 && k !== 8) return false;
        }
        return false;
      };
      for (const [dx, dz] of DIRS) if (end(dx, dz) && end(-dx, -dz)) { v = true; break; }
    }
    under.set(key, v);
    return v;
  }
  const river = (x, z) => open(x, z) || underDeck(x, z);
  const standable = o.standable || ((x, z) => W.walkable(x, z) && !W.isWater(x, z));
  const blocked = o.blocked || (() => false);
  function kindAt(x, z) {
    if (river(x, z)) return 'river';
    if (inRing(x, z)) return 'lagoon';
    const c = W.surfaceAt(x, z);
    if (c === 10) return 'pond';
    if (c === 1) return null;                // (a deck's raster over the river: you're on the bridge)
    if (W.isWater && W.isWater(x, z)) return 'fountain';
    return null;
  }
  function surfaceY(kind) {
    return kind === 'river' ? RIVER_Y : kind === 'lagoon' ? LAGOON_Y : kind === 'pond' ? POND_Y : kind === 'fountain' ? W.FOOT_Y + 0.44 : -99;
  }
  // distance (m) to the edge of the water of this kind, sampled on 8 rays (cheap: <= 8 * steps reads)
  function edgeDist(x, z, kind, R = 6, step = 0.75) {
    for (let d = step; d <= R + 1e-6; d += step) {
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4;
        if (kindAt(x + Math.cos(a) * d, z + Math.sin(a) * d) !== kind) return d;
      }
    }
    return R;
  }
  function depthAt(x, z, kind = kindAt(x, z)) {
    if (kind === 'river') return 6;
    if (kind === 'lagoon') return Math.min(1.7, 0.35 + edgeDist(x, z, kind, 4, 0.5) * 0.4);   // the beach shelves in
    if (kind === 'pond') return Math.max(0, POND_Y - W.groundY(x, z));
    if (kind === 'fountain') return 0.3;
    return 0;
  }
  const _sw = { kind: null, y: 0, depth: 0 };
  function swimmable(x, z) {
    const kind = kindAt(x, z);
    if (!kind || kind === 'fountain') return null;
    const depth = depthAt(x, z, kind);
    if (depth < SWIM_DEPTH) return null;
    _sw.kind = kind; _sw.y = surfaceY(kind); _sw.depth = depth;
    return _sw;
  }
  function bankDist(x, z, R = 40) {
    for (let d = 2; d <= R; d += 2) {
      for (let k = 0; k < 12; k++) {
        const a = k * Math.PI / 6, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
        if (W.surfaceAt(px, pz) !== 1) return d;
      }
    }
    return R;
  }
  // somewhere to climb out onto: dry ground you may stand on, nothing solid at knee or chest height, and ground a
  // step further in too (not a sliver of raster at the very edge of a wall)
  const _c = { x: 0, z: 0, y: 0, d: 0 };
  function climbOut(x, z, r = 2.4, hx = 0, hz = 0) {
    let best = null, bs = Infinity;
    for (let d = 0.6; d <= r + 1e-6; d += 0.3) {
      for (let k = 0; k < 24; k++) {
        const a = k * Math.PI / 12, ux = Math.cos(a), uz = Math.sin(a), px = x + ux * d, pz = z + uz * d;
        if (kindAt(px, pz) || !standable(px, pz) || !standable(px + ux * 0.5, pz + uz * 0.5)) continue;
        const gy = W.groundY(px, pz);
        if (blocked(px, gy + 0.5, pz) || blocked(px, gy + 1.3, pz)) continue;
        const score = d - 0.4 * (ux * hx + uz * hz);   // (the way you're facing a little preferred)
        if (score < bs) { bs = score; best = { x: px, z: pz, y: gy, d }; }
      }
      if (best && d > best.d + 0.6) break;
    }
    if (!best) return null;
    _c.x = best.x; _c.z = best.z; _c.y = best.y; _c.d = best.d;
    return _c;
  }
  // (f0019) the same, relaxed: a railing, a chain fence or a seawall's lip between you and the spot is climbed over -
  // only the spot itself must have room for a body (nothing solid at waist height) and dry standable ground past it
  const _w = { x: 0, z: 0, y: 0, d: 0 };
  function climbOutOver(x, z, r = 4.5, hx = 0, hz = 0) {
    let best = null, bs = Infinity;
    for (let d = 0.6; d <= r + 1e-6; d += 0.3) {
      for (let k = 0; k < 32; k++) {
        const a = k * Math.PI / 16, ux = Math.cos(a), uz = Math.sin(a), px = x + ux * d, pz = z + uz * d;
        if (kindAt(px, pz) || !standable(px, pz) || !standable(px + ux * 0.4, pz + uz * 0.4)) continue;
        const gy = W.groundY(px, pz);
        if (blocked(px, gy + 1.0, pz) || blocked(px, gy + 1.6, pz)) continue;
        const score = d - 0.4 * (ux * hx + uz * hz);
        if (score < bs) { bs = score; best = { x: px, z: pz, y: gy, d }; }
      }
      if (best && d > best.d + 0.6) break;
    }
    if (!best) return null;
    _w.x = best.x; _w.z = best.z; _w.y = best.y; _w.d = best.d;
    return _w;
  }
  // (f0019) the nearest dry spot anywhere within R m (rings 1.5 m apart, 48 rays): the "get me out" fallback
  const _n = { x: 0, z: 0, y: 0, d: 0 };
  function nearestExit(x, z, R = 400) {
    for (let d = 1.5; d <= R; d += 1.5) {
      const n = Math.max(24, Math.min(160, Math.round(d * 2)));
      let best = null, bs = Infinity;
      for (let k = 0; k < n; k++) {
        const a = k * 2 * Math.PI / n, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
        if (kindAt(px, pz) || !standable(px, pz) || (W.playable && !W.playable(px, pz))) continue;   // (in the play area: not scenery-only banks)
        const gy = W.groundY(px, pz);
        if (blocked(px, gy + 1.0, pz) || blocked(px, gy + 1.6, pz)) continue;
        // a step further out is dry too (not a sliver), and ground you can get away from (not a walled-in island)
        const ux = Math.cos(a), uz = Math.sin(a);
        if (!standable(px + ux * 0.6, pz + uz * 0.6) || kindAt(px + ux * 0.6, pz + uz * 0.6)) continue;
        const sc = Math.abs(gy - RIVER_Y);
        if (sc < bs) { bs = sc; best = { x: px, z: pz, y: gy }; }
      }
      if (best) { _n.x = best.x; _n.z = best.z; _n.y = best.y; _n.d = d; return _n; }
    }
    return null;
  }
  return { kindAt, surfaceY, depthAt, swimmable, edgeDist, bankDist, climbOut, climbOutOver, nearestExit, river, underDeck };
}

/** sharks prefer the dark: 0 midday .. 1 night (dusk and dawn already well up). hour in 0..24 */
export function murk(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 19 || h < 5) return 1;
  if (h >= 17) return 0.55 + 0.45 * (h - 17) / 2;      // dusk
  if (h < 7) return 1 - 0.45 * (h - 5) / 2;            // dawn
  return 0.25;                                          // broad day: still possible, rarer
}
