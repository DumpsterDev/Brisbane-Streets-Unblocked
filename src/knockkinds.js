// The knockable street furniture's kinds (2026-10-27: out of src/knock.js, which re-exports them, so the online room
// and the bake tools can read them without three). src/sim/knockrules.js applies them; src/knock.js draws the rest.
const KMH = 1 / 3.6;

// cls, mat (sound + particles), loss (fraction of a 1.5 t car's speed lost; heavier vehicles lose 1.5/mass of it),
// carKmh (min car speed, default 12), busKmh (min heavy-vehicle speed, default 5), busOnly (cars just stop),
// mass (kg, loose bodies), dmg (ctx.damageVehicle amount at ~50 km/h, 1.5 t car; swat.js cars have 100 hp: smoke < 55,
// fire < 25, dead at 0, so ~10 street lights at 50 km/h start it smoking), reach (m, collider attach radius)
export const KINDS = {
  street_light:      { cls: 'topple', mat: 'metal', loss: 0.25, carKmh: 15, mass: 180, dmg: 5, lamp: true, head: 'glass' },
  park_light:        { cls: 'topple', mat: 'metal', loss: 0.15, mass: 90, dmg: 3, lamp: true, head: 'glass' },
  kgs_light:         { cls: 'topple', mat: 'metal', loss: 0.3, carKmh: 15, mass: 260, dmg: 6, lamp: true, head: 'glass' },
  mall_light:        { cls: 'topple', mat: 'metal', loss: 0.3, carKmh: 15, mass: 260, dmg: 6, lamp: true, head: 'glass' },
  signal_pole:       { cls: 'topple', mat: 'metal', loss: 0.35, carKmh: 20, mass: 250, dmg: 7, signal: true },
  mast_arm_pole:     { cls: 'topple', mat: 'metal', loss: 0.5, carKmh: 40, mass: 600, dmg: 12, signal: true },
  bus_stop_sign:     { cls: 'topple', mat: 'metal', loss: 0.08, mass: 35, dmg: 3 },     // yellow J pole
  bus_stop_blade:    { cls: 'topple', mat: 'metal', loss: 0.1, mass: 60, dmg: 3 },      // CBD stop blade
  sign_speed40:      { cls: 'topple', mat: 'metal', loss: 0.06, mass: 20, dmg: 2 },
  sign_nostopping:   { cls: 'topple', mat: 'metal', loss: 0.06, mass: 18, dmg: 2 },
  street_blade:      { cls: 'topple', mat: 'metal', loss: 0.07, mass: 25, dmg: 2 },
  parking_meter:     { cls: 'topple', mat: 'metal', loss: 0.12, mass: 70, dmg: 5 },
  flagpole:          { cls: 'topple', mat: 'metal', loss: 0.04, mass: 15, dmg: 1 },
  beach_umbrella:    { cls: 'topple', mat: 'metal', loss: 0.04, mass: 20, dmg: 1 },
  bollard:           { cls: 'topple', mat: 'metal', loss: 0.3, busOnly: true, mass: 120, dmg: 4 },     // light steel: stops cars
  tree_thin:         { cls: 'topple', mat: 'tree', loss: 0.3, carKmh: 25, mass: 300, dmg: 6 },
  // (Phase 2: a car at 75 km/h+ takes a regular street tree down too - half its speed and a lot of damage)
  tree_small:        { cls: 'topple', mat: 'tree', loss: 0.5, carKmh: 75, mass: 700, dmg: 14 },
  bin:               { cls: 'loose', mat: 'steelbin', loss: 0.02, mass: 55, dmg: 1 },
  bin_recycle:       { cls: 'loose', mat: 'steelbin', loss: 0.02, mass: 55, dmg: 1 },
  wheelie_bin_waste:   { cls: 'loose', mat: 'plastic', loss: 0.015, carKmh: 4, mass: 14, dmg: 0.5, proc: true, r: 0.36 },
  wheelie_bin_recycle: { cls: 'loose', mat: 'plastic', loss: 0.015, carKmh: 4, mass: 14, dmg: 0.5, proc: true, r: 0.36 },
  wheelie_bin_green:   { cls: 'loose', mat: 'plastic', loss: 0.015, carKmh: 4, mass: 14, dmg: 0.5, proc: true, r: 0.36 },
  bench:             { cls: 'loose', mat: 'wood', loss: 0.06, mass: 70, dmg: 3, reach: 1.2 },
  bike_rack:         { cls: 'loose', mat: 'metal', loss: 0.05, mass: 60, dmg: 2, reach: 1.6 },
  sandwich_board:    { cls: 'loose', mat: 'wood', loss: 0.01, carKmh: 4, mass: 8, dmg: 0, proc: true, r: 0.35 },
  cafe_chair:        { cls: 'loose', mat: 'metal', loss: 0.01, carKmh: 4, mass: 5, dmg: 0, proc: true, r: 0.3 },
  cafe_table:        { cls: 'loose', mat: 'metal', loss: 0.02, carKmh: 4, mass: 12, dmg: 0, proc: true, r: 0.38 },
  road_cone:         { cls: 'loose', mat: 'plastic', loss: 0.005, carKmh: 3, mass: 3, dmg: 0, proc: true, r: 0.2 },
  scooter:           { cls: 'loose', mat: 'plastic', loss: 0.02, mass: 25, dmg: 1 },                  // parked Lime (main.js)
  drinking_fountain: { cls: 'bubbler', mat: 'metal', loss: 0.1, mass: 80, dmg: 4 },
  bus_shelter:       { cls: 'shelter', mat: 'glass', carKmh: 25, busKmh: 10, reach: 3.2 },
  bus_shelter_grey:  { cls: 'shelter', mat: 'glass', carKmh: 25, busKmh: 10, reach: 3.2 },
};
// the same thresholds in m/s on each kind (read directly in the per-frame probe)
for (const k in KINDS) { const K = KINDS[k]; K.vHeavy = (K.busKmh ?? 5) * KMH; K.vCar = K.busOnly ? Infinity : (K.carKmh ?? 12) * KMH; }
