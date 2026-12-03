// Thin adapter over the real-Brisbane world W (src/osm/data.js). The old axis-aligned grid (XST/ZST/INTERSECTIONS,
// CITY, MALL, VIC_BRIDGE, SOUTHBANK, STORY, EXPRESSWAY...) is gone: everything here answers from OpenStreetMap data.
// main.js calls setWorld(W) once after loadWorld(); modules that only need ground height / walkability
// (people.js, crime.js, busjack via main.js) import from here so they don't need W threaded through.
// North is -z, x = east, metres, origin = Brisbane City Hall.

let W = null;
let RN = null;
export function setWorld(w, rn = null) { W = w; RN = rn; }
export function setRoadNet(rn) { RN = rn; }
export function getWorld() { return W; }

export const FOOT_Y = 0.12;
export function groundY(x, z) { return W ? W.groundY(x, z) : FOOT_Y; }
export function walkable(x, z) { return W ? W.walkable(x, z) : true; }
export function surfaceAt(x, z) { return W ? W.surfaceAt(x, z) : 0; }
export function inMall(x, z) { return W ? W.inMall(x, z) : false; }
export function inSouthBank(x, z) { return W ? W.inSouthBank(x, z) : false; }
export function onBridge(x, z) { return W ? W.onBridge(x, z) : false; }
export const onVicBridge = onBridge;          // any walkable bridge deck (Victoria, Kurilpa, Goodwill...)
export function isRoad(x, z) { return W ? W.isRoad(x, z) : false; }
export function inLagoon(x, z) { return W ? W.inLagoon(x, z) : false; }
/** water to the crowd (the river, ponds, the Streets Beach lagoon, the fountain: src/osm/data.js isWater) */
export function isWater(x, z) { return W ? (W.isWater ? W.isWater(x, z) : W.surfaceAt(x, z) === 1 || W.surfaceAt(x, z) === 10) : false; }

// The car road whose carriageway contains (x,z), else null. Always truthy with a .name on a carriageway
// (unnamed service lanes answer { name: 'road' }), so old `if (roadAt(x, z))` callers keep working.
const UNNAMED = Object.freeze({ name: 'road' });
export function roadAt(x, z) {
  if (!W || !W.isRoad(x, z)) return null;
  const r = W.roadAt(x, z);
  return r && r.name ? r : UNNAMED;
}
export function placeName(x, z) { return W ? W.placeName(x, z) : 'Brisbane CBD'; }
export function zoneAt(x, z) { return W ? W.zoneAt(x, z) : { cap: 12 / 3.6, name: 'FOOTPATH · 12 km/h (QLD rules)', cls: 'path' }; }

// Legacy one-phase signal plan, kept for any remaining caller that has no junction id.
// Real junctions: RN.signalState(j, group, t) / RN.walkState(j, group, t) (src/osm/roadnet.js).
export const CYCLE = 40;
export function signal(t) {
  const c = ((t % CYCLE) + CYCLE) % CYCLE;
  let x = 'R', z = 'R';
  if (c < 16) x = 'G'; else if (c < 19) x = 'A';
  else if (c >= 20 && c < 36) z = 'G'; else if (c >= 36 && c < 39) z = 'A';
  const walkX = c >= 20 && c < 29 ? 'G' : c >= 20 && c < 35 ? 'F' : 'R';
  const walkZ = c < 9 ? 'G' : c < 15 ? 'F' : 'R';
  return { x, z, walkX, walkZ, c };
}
/** Nearest signalised junction to (x,z) within maxD, or null: {j, d}. */
export function nearestJunction(x, z, maxD = 30) {
  if (!RN || !RN.junctions) return null;
  let best = null, bd = maxD;
  for (const j of RN.junctions) { const d = Math.hypot(j.x - x, j.z - z); if (d < bd) { bd = d; best = j; } }
  return best ? { j: best, d: bd } : null;
}
