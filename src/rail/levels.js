// The stations' walking levels, once for the whole game: static data (src/rail/stationdata.js, generated with the models), the same on every screen and in the online room (server/rail.mjs).
import { createLevels } from '../sim/levels.js';
import { STATION_MODELS } from './stationdata.js';
import { RAIL_BEDS } from './beds.js';

export const STATION_LEVELS = createLevels();
for (const [key, M] of Object.entries(STATION_MODELS)) {
  STATION_LEVELS.set(key, M.levels.map(l => ({ cx: l[0], cz: l[1], ux: l[2], uz: l[3], hu: l[4], hv: l[5], y0: l[6], y1: l[7] })));
}
// (and the track beds at the raised stations: tools/rail/build_rail_room.mjs - someone off the platform's edge lands on the ballast)
STATION_LEVELS.set('beds', RAIL_BEDS.map(l => ({ cx: l[0], cz: l[1], ux: l[2], uz: l[3], hu: l[4], hv: l[5], y0: l[6], y1: l[7] })));

// The river is one plane under the whole map at y -1.8 (src/osm/ground.js riverPlane): the ground hides it everywhere but the river. Roma St's subway goes below it, so
// from inside the station's box it would show as brown water across the subway and the stairwells: inside that box the plane is hidden (main.js, once a frame).
const _R = STATION_MODELS.roma_street;
export function overSubway(x, z) {
  if (!_R?.frame || !_R.rect) return false;
  const dx = x - _R.frame.A[0], dz = z - _R.frame.A[1];
  const s = dx * _R.frame.U[0] + dz * _R.frame.U[1], t = dx * _R.frame.N[0] + dz * _R.frame.N[1];
  return s > _R.rect.s0 && s < _R.rect.s1 && t > _R.rect.t0 && t < _R.rect.t1;
}
