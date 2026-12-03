// The vehicle catalogue: which model every game vehicle type is drawn with, in one place.
//
// src/assets.js loads the files named here and resolves each type to the first source that loaded (A.fleet).
// makeVehicleFromAsset(type) builds from that entry, and tools/asset-review.html lists the same entries, so the
// review page shows exactly the models the live fleet draws. When no source has loaded, src/vehicles.js draws its
// procedural box model instead. This file has no three.js import, so Node tests and tools can read it.
//
// Sources, in order of preference for each type:
//   cars: [names]    assets/cars/<name>.glb: the Sketchfab imports (tools/import_cars.py; credits in
//                    assets/cars/CREDITS.md). A type with several names picks one at random for each vehicle.
//   reference: name  assets/qps-reference/<name>.glb: the photo-reference QPS builds (tools/make_qps_reference.py).
//                    They load only when a type falls back to them, or for the review tools (loadAssets({ all: true })).
//   scania: name     assets/<name>.glb: BusLab's Scania L94UB, with its door animation.
//   baked: node      a node of assets/vehicles.glb (tools/make_vehicles.py). recolour: 'glider' paints the bus body
//                    CityGlider blue.
// paint: the body colour for every vehicle of the type (or of that source): a fixed livery colour. Without it, the
//        colour the caller passes is used (traffic picks one per car). Liveries, badges, lamps and glass keep their
//        baked colours either way.
// lazy:  the type is rare (5 stars), so its cars load after the game has started. Until they arrive, the next
//        source is used.
// footprint: false  nothing collides with this type, so its model need not be centred on its footprint.
//
// Police: the fleet's QPS cars are the Sketchfab Camry and RAV4 with the QPS livery and light bar
// (tools/import_cars.py 'qps_camry' / 'qps_rav4'). They were built after the photo-reference models and reuse their
// livery (assets/qps-reference/qps_livery.png), and assets/cars/CREDITS.md lists them as the game's police cars.
// The photo-reference builds are their fallback and stay available by name ('qps_camry', 'qps_rav4').
// To put the photo-reference builds on the street instead, move { reference: ... } first in police / police_suv.
// police: true  a QPS vehicle: only police drive it (src/crime.js: a carjacked QPS car's driver is an officer, not a
//               civilian) and it never goes into the civilian traffic mix (src/osm/traffic.js). isPoliceType() below.
export const VEHICLE_TYPES = {
  // AI traffic (src/osm/traffic.js), stealable
  sedan: { label: 'Sedan', sources: [{ cars: ['model3', 'seal', 'camry'] }, { baked: 'sedan' }] },
  hatch: { label: 'Hatch', sources: [{ cars: ['dolphin'] }, { baked: 'hatch' }] },
  suv: { label: 'SUV', sources: [{ cars: ['rav4', 'modely', 'atto3'] }, { baked: 'suv' }] },
  // (hilux_workmate: the single-cab chassis HiLux with an alloy tray, the tradie's ute, from the same model as hilux)
  // (modelPaint: per-model colour odds, null = the traffic colour; tradie WorkMates are nearly all fleet white; the dual
  //  cabs wear their makers' real ute colours - mostly white, then silvers, greys, black, blue, bronze, the HiLux's red and
  //  the Ranger's Sedona orange; src/assets.js UTE_FITOUTS adds a tonneau cover, toolbox or ladder rack to some)
  // (modelOdds: how often each model is picked, default 1 each: the single-cab WorkMate tray 70 % of utes, the dual-cab
  //  HiLux and Ranger 15 % each; src/vehicle-roles.js has the utes' share of the traffic)
  // (f0002, 2026-10-04: the user wants most utes to be the WorkMate tray - ~70 % of utes - and not all white: white is
  //  still the commonest, then silver, black, red, blue, grey and a dark green)
  ute: { label: 'Ute', sources: [{ cars: ['hilux', 'hilux_workmate', 'ranger'], modelPaint: { hilux_workmate: [0xffffff, 0xffffff, 0xffffff, 0xf2f2f2, 0xb7babd, 0x151517, 0x151517, 0x9a1a1c, 0x9a1a1c, 0x1f3f74, 0x5b5e62, 0x2c4a32],
    hilux: [0xf4f4f2, 0xf4f4f2, 0xf4f4f2, 0xb7babd, 0x5b5e62, 0x151517, 0x1f3f74, 0x7a5c3e, 0x8e1b1e, null],
    ranger: [0xf2f2f0, 0xf2f2f0, 0xaaaeb2, 0x4c5055, 0x6e7275, 0x141416, 0x1d4f9a, 0xb4521c, 0x7c6a54, null] }, modelOdds: { hilux: 1.5, ranger: 1.5, hilux_workmate: 7 } }, { baked: 'ute' }] },
  van: { label: 'Van', sources: [{ cars: ['hiace'] }, { baked: 'van' }] },
  taxi: { label: 'Black & White cab', paint: 0x111111, sources: [{ cars: ['taxi_camry'] }, { baked: 'taxi' }] },
  // QPS: traffic's patrol car, crime.js pursuit units, main.js's response car
  police: { label: 'QPS sedan', police: true, paint: 0xffffff, sources: [{ cars: ['qps_camry'] }, { reference: 'qps_camry' }, { baked: 'police' }] },
  police_suv: { label: 'QPS SUV', police: true, paint: 0xffffff, sources: [{ cars: ['qps_rav4'] }, { reference: 'qps_rav4' }, { baked: 'police_suv' }] },
  // swat.js at 5 stars (the Sketchfab BearCat is satin black; the vehicles.glb fallback takes swat.js's colour)
  sert_bearcat: { label: 'SERT armoured truck', police: true, lazy: true, sources: [{ cars: ['bearcat'], paint: 0x111111 }, { baked: 'sert_bearcat' }] },
  sert_bearcat_marked: { label: 'SERT armoured truck, marked', police: true, lazy: true, sources: [{ cars: ['bearcat'], paint: 0x111111 }, { baked: 'sert_bearcat_marked' }] },
  // buses (traffic, busjack.js, the Route 199 mission), ferries, scooters
  bus: { label: 'Brisbane bus', sources: [{ scania: 'scania_bus' }, { baked: 'bus' }] },
  glider: { label: 'CityGlider', sources: [{ scania: 'scania_bus' }, { baked: 'bus', recolour: 'glider' }] },
  citycat: { label: 'CityCat ferry', footprint: false, sources: [{ baked: 'citycat' }] },   // on the river: nothing collides with it
  scooter: { label: 'Share scooter', sources: [{ baked: 'scooter' }] },
  // the photo-reference QPS builds by name (review tools, missions); the fleet does not use them
  qps_camry: { label: 'QPS sedan, photo-reference build', police: true, reference: true, sources: [{ reference: 'qps_camry' }] },
  qps_rav4: { label: 'QPS SUV, photo-reference build', police: true, reference: true, sources: [{ reference: 'qps_rav4' }] },
};

/** One of a resolved type's models (resolveVehicle(...).models), weighted by its source's modelOdds; u: uniform 0..1. */
export function pickModel(models, odds, u) {
  if (!odds) return models[Math.min(models.length - 1, Math.floor(u * models.length))];
  let tot = 0; for (const m of models) tot += odds[m] ?? 1;
  let k = u * tot;
  for (const m of models) { k -= odds[m] ?? 1; if (k < 0) return m; }
  return models[models.length - 1];
}

/** A QPS vehicle type (catalogue `police: true`; any other type naming the police too, e.g. a mission's 'police_*'). */
export const isPoliceType = type => !!VEHICLE_TYPES[type]?.police || /^(police|qps)(_|$)/.test(String(type || ''));

export const sourceKind = s => (s.cars ? 'cars' : s.reference ? 'reference' : s.scania ? 'scania' : 'baked');
export const sourceNames = s => s.cars || [s.reference || s.scania || s.baked];
/** Key of one model in MODELS: 'cars/model3', 'reference/qps_camry', 'vehicles/sedan', 'scania_bus'. */
export function modelKey(kind, name) {
  return kind === 'scania' ? name : (kind === 'baked' ? 'vehicles' : kind) + '/' + name;
}
/** The file a model comes from (a vehicles.glb node as 'assets/vehicles.glb#node'). */
export function modelFile(kind, name) {
  return kind === 'cars' ? `assets/cars/${name}.glb` : kind === 'reference' ? `assets/qps-reference/${name}.glb`
    : kind === 'scania' ? `assets/${name}.glb` : `assets/vehicles.glb#${name}`;
}
/** Every model name of one source kind the catalogue can ask for; lazy: true / false keeps only those types. */
export function catalogModels(kind, lazy) {
  const out = new Set();
  for (const t of Object.values(VEHICLE_TYPES)) {
    if (lazy !== undefined && !!t.lazy !== lazy) continue;
    for (const s of t.sources) if (sourceKind(s) === kind) for (const n of sourceNames(s)) out.add(n);
  }
  return [...out];
}

/**
 * The model a type is drawn with, given what has loaded: the first source with at least one loaded model.
 * have(kind, name) -> bool. A type outside the catalogue falls back to the vehicles.glb node of the same name.
 * Returns { type, label, kind, models, paint, recolour, first, files } or null (procedural fallback).
 * first = the catalogue's preferred source is the one in use (false: running on a fallback).
 */
export function resolveVehicle(type, have) {
  const spec = VEHICLE_TYPES[type];
  const sources = spec ? spec.sources : [{ baked: type }];
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i], kind = sourceKind(s), models = sourceNames(s).filter(n => have(kind, n));
    if (!models.length) continue;
    const paint = s.paint ?? spec?.paint ?? null;
    return { type, label: spec?.label || type, kind, models, paint, modelPaint: s.modelPaint || null, modelOdds: s.modelOdds || null, recolour: s.recolour || null, first: i === 0,
      files: models.map(n => modelFile(kind, n)) };
  }
  return null;
}

// Measured contract for every model file above, checked against the GLBs by tools/test_vehicle_catalog.mjs
// (run it with --write after re-exporting a model, and review the diff).
//   len x wid  the collision footprint (m): mesh.userData.len / wid, which vehicle-contact.js, busjack.js, crime.js
//              and traffic.js use, centred on the model's origin (the test checks that the drawn body is too, for
//              every type's first choice). Sketchfab cars: bumper to bumper, and the widest point below the mirrors.
//              vehicles.glb and the Scania: the bounding box. Photo-reference builds: the published dimensions.
//   height     top of the model (m). The model faces +Z with its wheels on y = 0.
//   wheels     the wheel pivots the game spins and steers (assets.js animateVehicleWheels): suffix -> [x, y, z, radius].
//   tris       LODs: [near, far] triangles. Near is the full model; far is the one-draw distant body that
//              main.js swaps in beyond ~72 m (0 = no far LOD).
// <models:generated>
export const MODELS = {
  'cars/model3': { len: 4.696, wid: 1.85, height: 1.265, wheels: { fl: [-0.791, 0.332, 1.56, 0.332], fr: [0.791, 0.332, 1.56, 0.332], rl: [-0.791, 0.338, -1.3, 0.338], rr: [0.791, 0.338, -1.3, 0.338] }, tris: [47623, 8725] },
  'cars/seal': { len: 4.801, wid: 1.87, height: 1.488, wheels: { fl: [-0.804, 0.347, 1.571, 0.347], fr: [0.804, 0.347, 1.56, 0.347], rl: [-0.806, 0.347, -1.46, 0.347], rr: [0.806, 0.347, -1.465, 0.347] }, tris: [45123, 5795] },
  'cars/camry': { len: 4.886, wid: 1.846, height: 1.471, wheels: { fl: [-0.811, 0.33, 1.471, 0.33], fr: [0.811, 0.33, 1.451, 0.33], rl: [-0.8, 0.33, -1.358, 0.33], rr: [0.8, 0.33, -1.365, 0.33] }, tris: [46661, 5840] },
  'vehicles/sedan': { len: 4.777, wid: 1.976, height: 1.451, wheels: { fl: [0.772, 0.335, 1.405, 0.336], fr: [-0.772, 0.335, 1.405, 0.336], rl: [0.772, 0.335, -1.42, 0.336], rr: [-0.772, 0.335, -1.42, 0.336] }, tris: [12292, 11808] },
  'cars/dolphin': { len: 4.293, wid: 1.985, height: 1.667, wheels: { fl: [-0.803, 0.316, 1.412, 0.316], fr: [0.803, 0.316, 1.406, 0.316], rl: [-0.835, 0.316, -1.388, 0.316], rr: [0.835, 0.316, -1.393, 0.316] }, tris: [45123, 7515] },
  'vehicles/hatch': { len: 4.027, wid: 1.946, height: 1.486, wheels: { fl: [0.757, 0.315, 1.18, 0.315], fr: [-0.757, 0.315, 1.18, 0.315], rl: [0.757, 0.315, -1.42, 0.315], rr: [-0.757, 0.315, -1.42, 0.315] }, tris: [12312, 11880] },
  'cars/rav4': { len: 4.659, wid: 1.914, height: 1.495, wheels: { fl: [-0.823, 0.381, 1.41, 0.381], fr: [0.823, 0.381, 1.41, 0.381], rl: [-0.823, 0.381, -1.348, 0.381], rr: [0.823, 0.381, -1.348, 0.381] }, tris: [45124, 9031] },
  'cars/modely': { len: 4.761, wid: 1.87, height: 1.454, wheels: { fl: [-0.775, 0.356, 1.465, 0.356], fr: [0.775, 0.356, 1.464, 0.356], rl: [-0.773, 0.356, -1.426, 0.356], rr: [0.773, 0.356, -1.427, 0.356] }, tris: [47624, 9288] },
  'cars/atto3': { len: 4.46, wid: 1.883, height: 1.44, wheels: { fl: [-0.798, 0.347, 1.356, 0.347], fr: [0.798, 0.347, 1.351, 0.347], rl: [-0.799, 0.347, -1.365, 0.347], rr: [0.799, 0.347, -1.367, 0.347] }, tris: [45124, 5182] },
  'vehicles/suv': { len: 4.827, wid: 2.088, height: 1.804, wheels: { fl: [0.808, 0.365, 1.45, 0.365], fr: [-0.808, 0.365, 1.45, 0.365], rl: [0.808, 0.365, -1.35, 0.365], rr: [-0.808, 0.365, -1.35, 0.365] }, tris: [12500, 12040] },
  'cars/hilux': { len: 5.405, wid: 1.967, height: 1.672, wheels: { fl: [-0.8, 0.382, 1.669, 0.382], fr: [0.8, 0.381, 1.669, 0.381], rl: [-0.799, 0.381, -1.452, 0.381], rr: [0.799, 0.381, -1.452, 0.381] }, tris: [52225, 5673] },
  'cars/hilux_workmate': { len: 5.406, wid: 1.951, height: 1.84, wheels: { fl: [-0.8, 0.382, 1.696, 0.382], fr: [0.8, 0.381, 1.696, 0.381], rl: [-0.799, 0.381, -1.425, 0.381], rr: [0.799, 0.381, -1.425, 0.381] }, tris: [47352, 6243] },
  'cars/ranger': { len: 5.533, wid: 1.973, height: 1.784, wheels: { fl: [-0.821, 0.408, 1.814, 0.408], fr: [0.821, 0.411, 1.818, 0.411], rl: [-0.816, 0.407, -1.48, 0.407], rr: [0.816, 0.407, -1.48, 0.407] }, tris: [65428, 7388] },
  'vehicles/ute': { len: 5.416, wid: 2.094, height: 1.86, wheels: { fl: [0.793, 0.39, 1.72, 0.391], fr: [-0.793, 0.39, 1.72, 0.391], rl: [0.793, 0.39, -1.365, 0.391], rr: [-0.793, 0.39, -1.365, 0.391] }, tris: [13512, 13160] },
  'cars/hiace': { len: 4.732, wid: 1.843, height: 1.69, wheels: { fl: [-0.765, 0.38, 1.262, 0.38], fr: [0.765, 0.38, 1.262, 0.38], rl: [-0.754, 0.38, -1.281, 0.38], rr: [0.754, 0.38, -1.281, 0.38] }, tris: [11992, 3640] },
  'vehicles/van': { len: 5.246, wid: 2.099, height: 2.3, wheels: { fl: [0.837, 0.34, 1.7, 0.341], fr: [-0.837, 0.34, 1.7, 0.341], rl: [0.837, 0.34, -1.51, 0.341], rr: [-0.837, 0.34, -1.51, 0.341] }, tris: [12472, 12040] },
  'cars/taxi_camry': { len: 4.886, wid: 1.846, height: 1.661, wheels: { fl: [-0.811, 0.33, 1.471, 0.33], fr: [0.811, 0.33, 1.451, 0.33], rl: [-0.8, 0.33, -1.358, 0.33], rr: [0.8, 0.33, -1.365, 0.33] }, tris: [46685, 6237] },
  'vehicles/taxi': { len: 4.777, wid: 1.976, height: 1.665, wheels: { fl: [0.772, 0.335, 1.405, 0.336], fr: [-0.772, 0.335, 1.405, 0.336], rl: [0.772, 0.335, -1.42, 0.336], rr: [-0.772, 0.335, -1.42, 0.336] }, tris: [12768, 12092] },
  'cars/qps_camry': { len: 4.886, wid: 1.846, height: 1.611, wheels: { fl: [-0.811, 0.33, 1.471, 0.33], fr: [0.811, 0.33, 1.451, 0.33], rl: [-0.8, 0.33, -1.358, 0.33], rr: [0.8, 0.33, -1.365, 0.33] }, tris: [46745, 6177] },
  'reference/qps_camry': { len: 4.885, wid: 1.84, height: 1.835, wheels: { fl: [0.783, 0.326, 1.457, 0.327], fr: [-0.783, 0.326, 1.457, 0.327], rl: [0.783, 0.326, -1.367, 0.327], rr: [-0.783, 0.326, -1.367, 0.327] }, tris: [21728, 18866] },
  'vehicles/police': { len: 4.777, wid: 1.976, height: 1.555, wheels: { fl: [0.772, 0.335, 1.405, 0.336], fr: [-0.772, 0.335, 1.405, 0.336], rl: [0.772, 0.335, -1.42, 0.336], rr: [-0.772, 0.335, -1.42, 0.336] }, tris: [14050, 12158] },
  'cars/qps_rav4': { len: 4.659, wid: 1.914, height: 1.635, wheels: { fl: [-0.823, 0.381, 1.41, 0.381], fr: [0.823, 0.381, 1.41, 0.381], rl: [-0.823, 0.381, -1.348, 0.381], rr: [0.823, 0.381, -1.348, 0.381] }, tris: [45208, 9098] },
  'reference/qps_rav4': { len: 4.6, wid: 1.855, height: 2.074, wheels: { fl: [0.785, 0.351, 1.39, 0.351], fr: [-0.785, 0.351, 1.39, 0.351], rl: [0.785, 0.351, -1.3, 0.351], rr: [-0.785, 0.351, -1.3, 0.351] }, tris: [25660, 22786] },
  'vehicles/police_suv': { len: 4.827, wid: 2.088, height: 1.852, wheels: { fl: [0.808, 0.365, 1.45, 0.365], fr: [-0.808, 0.365, 1.45, 0.365], rl: [0.808, 0.365, -1.35, 0.365], rr: [-0.808, 0.365, -1.35, 0.365] }, tris: [13748, 12144] },
  'cars/bearcat': { len: 6.455, wid: 3.452, height: 2.432, wheels: { fl: [-1.224, 0.502, 1.904, 0.512], fr: [1.224, 0.507, 1.904, 0.512], rl: [-1.224, 0.507, -1.355, 0.512], rr: [1.224, 0.502, -1.355, 0.512] }, tris: [23169, 3635] },
  'vehicles/sert_bearcat': { len: 6.68, wid: 3.04, height: 3.36, wheels: { fl: [1.004, 0.522, 2.505, 0.522], fr: [-1.004, 0.522, 2.505, 0.522], rl: [1.004, 0.522, -0.595, 0.522], rr: [-1.004, 0.522, -0.595, 0.522] }, tris: [13790, 13370] },
  'vehicles/sert_bearcat_marked': { len: 6.68, wid: 3.04, height: 3.36, wheels: { fl: [1.004, 0.522, 2.505, 0.522], fr: [-1.004, 0.522, 2.505, 0.522], rl: [1.004, 0.522, -0.595, 0.522], rr: [-1.004, 0.522, -0.595, 0.522] }, tris: [14362, 13942] },
  scania_bus: { len: 11.184, wid: 2.567, height: 3.035, wheels: {}, tris: [15664, 0] },
  'vehicles/bus': { len: 12.745, wid: 2.58, height: 3.211, wheels: { fl: [1.052, 0.48, 3.6, 0.48], fr: [-1.052, 0.48, 3.6, 0.48], rl: [1.052, 0.48, -2.95, 0.48], rr: [-1.052, 0.48, -2.95, 0.48] }, tris: [7432, 6890] },
  'vehicles/citycat': { len: 25.45, wid: 6.7, height: 6.865, wheels: {}, tris: [4770, 4566] },
  'vehicles/scooter': { len: 1.116, wid: 0.58, height: 1.236, wheels: {}, tris: [1676, 1474] },
};
// </models:generated>
