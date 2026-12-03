// Extension point for tower crowns and extra geometry on individual buildings (see data/looks/README.md).
// buildings.js calls CROWNS[look.crown.type](api, spec) for a crown type it doesn't build itself, and
// EXTRAS[x.type](api, x) for every entry of look.extras. Each area keeps its own file so builders never collide.
import east from './east.js';
import west from './west.js';
import civic from './civic.js';
import heritage from './heritage.js';

export const CROWNS = { ...east.crowns, ...west.crowns, ...civic.crowns, ...heritage.crowns };
export const EXTRAS = { ...east.extras, ...west.extras, ...civic.extras, ...heritage.extras };
