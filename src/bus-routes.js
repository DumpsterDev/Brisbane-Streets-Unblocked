// Brisbane bus routes for the buses in the traffic, and the streets they run on. No three.js (Node tests read it).
//
// Each traffic bus gets a route (route number, the destination it shows, a Brisbane Transport fleet number) when it is
// put on the road, and keeps it until the traffic recycles it (a different bus). Which end of the route it shows comes
// from the way it is heading when it appears: a bus heading out of the CBD towards West End shows WEST END.
//
// The bus network: OSM has no route relations here, so the streets buses run on are the ones with real stops on them
// (src/osm/roadnet.js snaps the BCC / TransLink stops onto kerb lanes) plus the busways. Buses spawn only on it and
// keep to it at junctions; they leave it only where it has no way on (and come back at the first chance).
//
// Destination display: src/bus-signs.js setBusDisplay (vehicle art) paints a bus's LED destination display and fleet
// numbers; src/assets.js registers it as busDisplay.hook, and applyRoute() calls it with the route. The route also lives
// on mesh.userData.busRoute (the hijack HUD and the police radio read it there).

// ends: [terminus, terminus]; dir: a compass bearing per end (game frame: +x east, -z north) - which way the bus goes
// to get there from the CBD. 'City' ends point back at the CBD centre (inbound).
export const ROUTES = [
  { num: '60', glider: true, via: 'CityGlider', ends: ['West End', 'Teneriffe'], dir: [[-0.6, 0.8], [0.7, -0.7]], w: 3 },
  { num: '61', glider: true, via: 'CityGlider', ends: ['Ashgrove', 'Stones Corner'], dir: [[-0.9, -0.4], [0.6, 0.8]], w: 3 },
  { num: '199', ends: ['West End', 'Teneriffe'], via: 'New Farm', dir: [[-0.6, 0.8], [0.7, -0.7]], w: 4 },
  { num: '412', ends: ['UQ Lakes', 'City'], via: 'Toowong', dir: [[-0.8, 0.6], null], w: 2 },
  { num: '330', ends: ['Bracken Ridge', 'City'], via: 'Chermside', dir: [[0.1, -1], null], w: 1 },
  { num: '333', ends: ['Chermside', 'City'], via: 'Busway', dir: [[0.1, -1], null], w: 2 },
  { num: '111', ends: ['Eight Mile Plains', 'City'], via: 'Busway', dir: [[0.5, 0.85], null], w: 2 },
  { num: '385', ends: ['The Gap', 'City'], via: 'Paddington', dir: [[-1, -0.1], null], w: 2 },
  { num: '66', ends: ['RBWH', 'UQ Lakes'], via: 'Busway', dir: [[0.2, -1], [-0.8, 0.6]], w: 1 },
];
export const busDisplay = { hook: null };            // (mesh, route) => paints the sign (src/bus-signs.js setBusDisplay)

/**
 * A route for a bus: glider = a CityGlider (60 / 61 only), ordinary buses never get those. (x, z, dx, dz): where it is
 * and the way it faces, to pick the end it shows; centre = the CBD centre (inbound 'City'). R: rng.
 * -> { num, dest, via, sign ('60 WEST END'), fleet ('BT 1234'), glider }
 */
export function pickRoute(glider, x, z, dx, dz, centre, R = Math.random) {
  const list = ROUTES.filter(r => !!r.glider === !!glider);
  let tot = 0; for (const r of list) tot += r.w;
  let k = R() * tot, r = list[0];
  for (const q of list) { k -= q.w; if (k <= 0) { r = q; break; } }
  // which end: the one its heading points at (a 'City' end: the CBD centre from here)
  let best = 0, bd = -Infinity;
  for (let i = 0; i < 2; i++) {
    let v = r.dir[i];
    if (!v) { const cx = (centre?.x ?? 0) - x, cz = (centre?.z ?? 0) - z, l = Math.hypot(cx, cz) || 1; v = [cx / l, cz / l]; }
    const d = v[0] * dx + v[1] * dz;
    if (d > bd) { bd = d; best = i; }
  }
  const dest = r.ends[best];
  return { num: r.num, dest, via: r.via || '', sign: `${r.num} ${dest.toUpperCase()}`, fleet: 'BT ' + (1000 + Math.floor(R() * 1900)), glider: !!r.glider };
}
/** Puts the route on the bus: mesh.userData.busRoute, and its destination sign when the art has one (busDisplay). */
export function applyRoute(mesh, route) {
  if (!mesh?.userData) return route;
  mesh.userData.busRoute = route;
  // ---- HOOK: the destination display of src/assets.js (vehicle art), set by main.js when that API exists
  try { busDisplay.hook?.(mesh, route); } catch (err) { console.warn('bus display', err); }
  return route;
}

/**
 * The bus network on the lane graph: 1 for a lane a bus route runs on - a busway, or a street (by name) with a stop on
 * any of its lanes - and for a junction turn from one such lane to another. E: RN.edges. -> Uint8Array(E.length)
 */
export function busNetwork(E) {
  const named = new Set(), roads = new Set();
  for (const e of E) if (e.kind === 0 && e.stops && e.stops.length) { roads.add(e.road); if (e.road?.name) named.add(e.road.name); }
  const net = new Uint8Array(E.length);
  for (const e of E) if (e.kind === 0 && e.busOk && (e.bus || roads.has(e.road) || (e.road?.name && named.has(e.road.name)))) net[e.i] = 1;
  for (const e of E) if (e.kind === 1 && e.busOk && net[e.a] && net[e.b]) net[e.i] = 1;
  return net;
}
