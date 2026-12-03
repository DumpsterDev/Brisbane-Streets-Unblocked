// Food-delivery riders on e-bikes, riding the real kerb lanes of the Brisbane lane graph (src/osm/roadnet.js).
//   - about 7 riders live 60-200 m from the player; they spawn out of sight (RN.randomLaneNear) and are recycled past
//     ~230 m. They follow the lane edges (kerb lane, ~0.8 m off the kerb), 6-8 m/s, stop at red lights, slow behind
//     cars, other riders and people in the way, and ding the bell at you.
//   - the look: the three liveries Brisbane's food-delivery riders actually wear (LIVERIES; the user's reference
//     photos, 2026-10-05) - the colours, patterns and cut of each app's kit with NO name, wordmark, logo or mascot:
//       lime   (Uber Eats style, 50%) lime hi-vis rain jacket with grey reflective bands (some hooded, some gloved),
//              dark helmet, a big square lime backpack bag with grey reflective stripes, a dark fat-tyre or city e-bike
//       yellow (HungryPanda / foodpanda style, 30%) yellow hi-vis jacket, reflective bands and braces, charcoal side
//              panels; grey helmet; a white step-through e-bike with a black band on the down tube and a big yellow
//              box on the rear rack, a black-and-yellow chequered band round it and black straps
//       orange (DiDi style, 20%) orange hi-vis jacket with reflective bands, dark helmet, an orange square backpack bag
//              with a white reflective stripe, a dark e-bike
//     The bands (jacket and bag) shine in headlights at night (src/clothes.js setTapeGlow, the bags' emissive strips).
//     Dark pants, dark runners, a phone clipped to the bars, a front light at night; a Human rider in the 'ride' pose.
//   - E within ~2.4 m pulls the rider off (crime 'theft', 1 star). The rider falls, gets up and chases you on foot,
//     shouting. You ride off on the same riding system as the Lime (player.riding): the bike carries the scooter fields
//     (root, x, z, ry, fallen, battery, lean, v) plus ebike: true. No Lime fare, no geofence, no speed limit
//     (ebikeDrive: ~76 km/h flat out). Park it (stop + E) and it stays yours for 5 minutes. T opens the food bag
//     (eat the order, +20 health, once per bag; only the yellow box on the rack has one).
//   - a street-life kid's e-bike works the same once taken (adoptKidBike, from src/streetlife/riders.js takeBike).
//   - cars (traffic, your stolen car, QPS) that hit a rider knock them off: they fly, land, get up, grab their bike
//     and carry on.
// createDelivery(ctx) -> { update, interact, prompt, hud, zone, wet, place, dismount, riders, bikes, ... }
import * as THREE from '../vendor/three/three.module.js';
import { mergeGeometries } from '../vendor/addons/utils/BufferGeometryUtils.js';
import { Human, randomLook } from './people.js';
import { rnd, pick } from './kit.js';
import { GETUP } from './combat.js';
import { setTapeGlow } from './clothes.js';
import { ebikeGeometry, EBIKE, KID_FRAMES } from './streetlife/vehicles.js';
import { riderOf, riderLine } from './characters2026.js';
import { sight } from './sight.js';
import { BIKE_FITS, seatState, seatOn, stopLean, unseat, markCranks, noCranks, crankMaterial, makeBikeMaterial } from './bikeseat.js';
import { ebikeModel, onEbikeModel, loadEbikeModels } from './ebike_models.js';

const TARGET = 7;                         // riders on the road around the player
const SPAWN_MIN = 60, SPAWN_MAX = 200, SPAWN_VIS = 150, DESPAWN = 230;
const SHOW = 150;                         // riders / bikes further than this are hidden (and not animated)
const STEAL_R = 2.4, PARK_LIFE = 300;
const KERB_GAP = 0.8;                     // riders keep ~0.8 m off the kerb
const SEAT_Y = 0.24;                      // rider root height above the ground (feet on the pedals; same as the Lime deck)
const TURN_W = { S: 3, L: 1.5, R: 0.9, U: 0.02 };
// (HUD labels only: no speed cap anywhere - 2026-10-05, the user: "no speed limit on any bikes please")
const ZONE_ROAD = Object.freeze({ cap: Infinity, name: 'ROAD · stolen e-bike, no speed limiter', cls: 'road' });
const ZONE_FOOT = Object.freeze({ cap: Infinity, name: 'FOOTPATH · mind the pedestrians', cls: 'path' });
const ZONE_MALL = Object.freeze({ cap: Infinity, name: 'QUEEN ST MALL · no geofence on this one', cls: 'slow' });
// The drive of every e-bike the player rides (a delivery rider's, a kid's: main.js updatePlayer). No speed limit: a
// hub motor whose pull fades with speed against rolling resistance and drag, ~76 km/h flat out (0-44 km/h ~4 s);
// 6 m/s² brakes; steering quick at walking pace and held to ~0.85 g of grip at speed. Wall and pedestrian hits still
// throw you off (main.js).
const EBIKE_DRIVE = { acc: 4.0, vTop: 28, roll: 0.2, drag: 0.0035, brake: 6, coast: 0.3, aLat: 8.5 };
/** one step of an e-bike sc ({v, lean}) under fwd (+1 throttle / -1 brake) and str (+1 right): sets sc.v and
 *  sc.lean, returns the yaw rate (rad/s, + = left). cap: 0 with a flat battery / in the water, else Infinity. */
function ebikeDrive(sc, fwd, str, dt, cap = Infinity) {
  const D = EBIKE_DRIVE;
  let v = sc.v, a = 0;
  if (fwd > 0 && cap > 0.3) a += D.acc * Math.max(0, 1 - (v / D.vTop) ** 2);
  if (v > 0) a -= D.roll + D.drag * v * v + (fwd < 0 ? D.brake : 0) + (fwd === 0 ? D.coast : 0);
  v = Math.max(0, v + a * dt);
  if (v > cap) v = Math.max(cap, v - 3.5 * dt);
  sc.v = v;
  const steer = -str;
  const turnRate = Math.min((1.9 - Math.min(1, v / 7) * 0.8) * Math.min(1, 0.35 + v / 2.5), D.aLat / Math.max(0.5, v));
  const lean = -steer * Math.min(0.55, Math.atan(turnRate * v / 9.8));
  sc.lean += (lean - sc.lean) * Math.min(1, dt * 6);
  return steer * turnRate;
}

// The three liveries (w: how many in 100). Colours, patterns and cut only: no name, wordmark, logo, mascot or text
// anywhere (the user's rule), on the jacket, the bag or the bike.
//   jacket / panel: the jacket's hi-vis colour and its charcoal side panels (null: none); braces: reflective braces
//   over the shoulders; hood / gloves: the share of riders with the hood up under the helmet / in black gloves
//   bag: the bag art (bagTexture) - body, edge piping, reflective strips [y, h] on the 128 px face art (y 0..112),
//   chequer: a two-row black-and-body chequered band from that y; straps: black straps down the faces
//   rack: the box rides on the bike's rear rack (else the bag is a backpack); fat: the share on fat-tyre e-bikes;
//   frame: the bike's colour (null: a dark one), band: a black band round the down tube
const LIVERIES = [
  { id: 'lime', w: 50, jacket: 0xc8f000, panel: null, braces: false, hood: 0.35, gloves: 0.45,
    helmets: [0x1a1b1e, 0x26292d, 0x3c4045, 0x5d6268],
    bag: { body: '#b8e000', edge: '#141414', strips: [[16, 12], [36, 6]], strip: '#9da3a8' },
    rack: false, fat: 0.6, frame: null, band: false },
  { id: 'yellow', w: 30, jacket: 0xffdc00, panel: 0x2e3135, braces: true, hood: 0, gloves: 0.25,
    helmets: [0x8b8f94, 0x9ca0a5, 0x74787d],
    bag: { body: '#ffd800', edge: '#141414', strips: [[8, 5]], strip: '#a7acb0', chequer: 50, straps: true },
    rack: true, fat: 1, frame: 0xe7e8e9, band: true },
  { id: 'orange', w: 20, jacket: 0xff7a00, panel: null, braces: false, hood: 0.15, gloves: 0.3,
    helmets: [0x141414, 0x222428, 0x33363b],
    bag: { body: '#ff7400', edge: '#2a2a2a', strips: [[22, 9]], strip: '#e4e6e8' },
    rack: false, fat: 0.5, frame: null, band: false },
];
const pickLivery = () => { let r = Math.random() * LIVERIES.reduce((a, L) => a + L.w, 0); for (let i = 0; i < LIVERIES.length; i++) if ((r -= LIVERIES[i].w) <= 0) return i; return 0; };
const FRAMES = [0x1b1c1e, 0x2b2e33, 0x3a3e44, 0x1f2b4a];          // dark city e-bikes
const FAT_FRAMES = [0x161616, 0x161616, 0x1e1f22, 0x2b2e33, 0x3a3f2e];
const FEEDS = ['a Guzman y Gomez burrito', 'a pad see ew', 'a Maccas large Big Mac meal', "Nando's quarter chook and chips", 'a Vietnamese banh mi'];

const L_STEAL = ["Oi! That's me bike! Me customer's pad thai's in there!", "Oi! Give it back, ya grub!", "Mate! I'm on a delivery!", "Are you serious?! That's me bike!"];
const L_CHASE = ['Get back here!', "Oi! I'm on the clock, mate!", "That order's already late!", "Come back with me bike, ya grub!", "I've got a four point nine rating!"];
const L_YANK = ["Give it 'ere!", 'Off! Get off me bike!'];
const L_RECLAIM = ["Righto. That's mine, thanks.", 'Ha! Got it back.'];
const L_GIVEUP = ["Unbelievable. I'm reportin' this to support.", "That's me whole shift gone...", 'Enjoy the pad thai, ya mongrel!'];
const L_KNOCKED = ["Oi! Watch where you're goin'!", "I'm on a delivery, ya muppet!", 'Are you blind?!'];
const L_BELL = ['Coming through!', "Oi, move!", 'On ya left, mate!'];
// (a rider who is one of the 2026 newcomers - src/characters2026.js riderOf - says their own lines and these, in their
// own accented voice: riderLine)
const L_KIND = { steal: L_STEAL, chase: L_CHASE, yank: L_YANK, reclaim: L_RECLAIM, giveup: L_GIVEUP, knocked: L_KNOCKED, bell: L_BELL };

// ------------------------------------------------------------------ models
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const ONE = V3(1, 1, 1), UPV = V3(0, 1, 0);
function colored(geo, hex) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function put(parts, geo, hex, x, y, z, rx = 0, ry = 0, rz = 0) {
  geo.applyMatrix4(new THREE.Matrix4().compose(V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), ONE));
  parts.push(colored(geo, hex));
}
function tube(parts, a, b, r, hex, seg = 6) {
  const A = V3(...a), B = V3(...b), d = B.clone().sub(A), len = d.length();
  const geo = new THREE.CylinderGeometry(r, r, len, seg, 1);
  geo.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(UPV, d.normalize()), ONE));
  parts.push(colored(geo, hex));
}
// Bike, facing +z, origin on the ground under the rider's root: wheels r 0.34 (wheelbase 1.09), cranks level under the
// 'ride' clip's feet (left forward), riser bars at the clip's hands, rack over the rear wheel.
const WHEEL_R = 0.34, AX_R = -0.41, AX_F = 0.68, BB = [0, 0.23, 0.04];
// the modelled bikes (assets/ebikes/*.glb, src/ebike_models.js) replace these builds once loaded: a bike made from a
// model carries it as b.model (its numbers: wheel radius for the wheelie pivot and the rolling, lamp, rack)
const wheelRof = b => (b.kid ? EBIKE.wheelR : b.model ? b.model.M.wheelR : WHEEL_R);
const kidModelMats = new Map();
function kidModelMat(model, hex) {
  let m = kidModelMats.get(hex);
  if (!m) kidModelMats.set(hex, m = makeBikeMaterial(model, hex));
  return m;
}
// the riders' fit on the modelled bikes: the fits are swapped in place when a model arrives (every seat state holds
// the fit object, so the riders already on a bike follow)
for (const k of ['delivery', 'kid']) onEbikeModel(k, (kind, model) => Object.assign(BIKE_FITS[kind], model.M.fit));
const bikeGeos = new Map();
function bikeGeo(frame, fat = false, rack = !fat, band = false) {
  const key = frame + (fat ? ':fat' : '') + (rack ? ':rack' : '') + (band ? ':band' : '');
  let g = bikeGeos.get(key); if (g) return g;
  const P = [], BLK = 0x151515, DARK = 0x232427, ALU = 0x2c2e31, GREY = 0x8e949b;
  for (const z of [AX_R, AX_F]) {
    if (fat) {                            // 4-inch fat tyres on wide black rims (the same 0.34 m wheel)
      const tyre = new THREE.TorusGeometry(WHEEL_R - 0.072, 0.07, 8, 26); tyre.scale(1.2, 1, 1); tyre.rotateY(Math.PI / 2); tyre.translate(0, WHEEL_R, z); P.push(colored(tyre, 0x121212));
      const rim = new THREE.CylinderGeometry(WHEEL_R - 0.13, WHEEL_R - 0.13, 0.085, 18, 1, true); rim.rotateZ(Math.PI / 2); rim.translate(0, WHEEL_R, z); P.push(colored(rim, 0x2a2c30));
      for (let k = 0; k < 6; k++) { const s = new THREE.BoxGeometry(0.006, 0.4, 0.006); s.rotateX(k * Math.PI / 6); s.translate(0, WHEEL_R, z); P.push(colored(s, 0x55595e)); }
      continue;
    }
    const tyre = new THREE.TorusGeometry(0.305, 0.037, 6, 24); tyre.rotateY(Math.PI / 2); tyre.translate(0, WHEEL_R, z); P.push(colored(tyre, BLK));
    const rim = new THREE.TorusGeometry(0.266, 0.013, 4, 24); rim.rotateY(Math.PI / 2); rim.translate(0, WHEEL_R, z); P.push(colored(rim, 0x3b3e42));
    for (let k = 0; k < 6; k++) { const s = new THREE.BoxGeometry(0.005, 0.52, 0.005); s.rotateX(k * Math.PI / 6); s.translate(0, WHEEL_R, z); P.push(colored(s, GREY)); }
  }
  put(P, new THREE.CylinderGeometry(0.085, 0.085, 0.085, 14), DARK, 0, WHEEL_R, AX_R, 0, 0, Math.PI / 2);   // rear hub motor
  put(P, new THREE.CylinderGeometry(0.03, 0.03, 0.1, 8), GREY, 0, WHEEL_R, AX_F, 0, 0, Math.PI / 2);
  // step-through frame: curved down tube with the battery, seat tube, stays
  const HT0 = [0, 0.7, 0.6], HT1 = [0, 0.93, 0.55], DT1 = [0, 0.4, 0.34];
  tube(P, HT0, HT1, 0.028, frame, 8);
  tube(P, HT0, DT1, 0.03, frame, 8); tube(P, DT1, BB, 0.03, frame, 8);
  {  // battery pack riding on top of the upper down tube, with its charge LEDs
    const d = V3(0, HT0[1] - DT1[1], HT0[2] - DT1[2]).normalize(), n = V3(0, d.z, -d.y);   // n: up and back off the tube
    const m = V3(0, (HT0[1] + DT1[1]) / 2, (HT0[2] + DT1[2]) / 2).addScaledVector(n, 0.062);
    const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), d);
    const bat = new THREE.BoxGeometry(0.095, 0.085, 0.34); bat.applyMatrix4(new THREE.Matrix4().compose(m, q, ONE)); P.push(colored(bat, 0x1e1f22));
    const led = new THREE.BoxGeometry(0.1, 0.012, 0.05); led.applyMatrix4(new THREE.Matrix4().compose(m.clone().addScaledVector(n, 0.04).addScaledVector(d, -0.1), q, ONE)); P.push(colored(led, 0x2fe06a));
  }
  if (band) {                               // a black band round the lower down tube (where the maker's lettering would be: none)
    const a = V3(...DT1), b = V3(...BB), u = a.clone().lerp(b, 0.12), w = a.clone().lerp(b, 0.88);
    tube(P, [u.x, u.y, u.z], [w.x, w.y, w.z], 0.036, 0x121212, 10);
    tube(P, HT0, [0, 0.5, 0.44], 0.034, 0x121212, 10);
  }
  tube(P, BB, [0, 0.86, -0.08], 0.026, frame, 8);                                             // seat tube
  // (the saddle at a rider's height - the leg just short of straight at the bottom of the pedal stroke, src/bikeseat.js;
  //  it was 8 cm higher, for riders standing on the pedals)
  tube(P, [0, 0.86, -0.08], [0, 0.88, -0.1], 0.016, ALU);                                      // seat post
  put(P, new THREE.BoxGeometry(0.15, 0.06, 0.25), 0x1a1a1a, 0, 0.91, -0.12, 0.06);            // saddle
  const sx = fat ? 0.085 : 0.055;          // (a fat bike's stays and fork clear its tyres)
  for (const x of [-sx, sx]) {
    tube(P, [x * 0.5, 0.24, 0.02], [x, WHEEL_R, AX_R], fat ? 0.02 : 0.014, frame);           // chain stays
    tube(P, [x * 0.4, 0.8, -0.075], [x, WHEEL_R, AX_R], fat ? 0.018 : 0.013, frame);         // seat stays
    tube(P, [x, 0.7, 0.6], [x, WHEEL_R, AX_F], fat ? 0.024 : 0.016, frame);                  // fork legs
    if (rack) {
      const rx = fat ? x * 1.45 : x * 1.3;
      tube(P, [rx, 0.7, -0.24], [rx, WHEEL_R, AX_R], 0.009, BLK);                            // rack struts
      tube(P, [rx, 0.7, -0.66], [rx, WHEEL_R, AX_R], 0.009, BLK);
    }
  }
  if (fat) {                                // mudguards over the fat tyres
    put(P, new THREE.BoxGeometry(0.15, 0.016, 0.42), BLK, 0, WHEEL_R + 0.33, AX_R + 0.02);
    put(P, new THREE.BoxGeometry(0.15, 0.016, 0.3), BLK, 0, WHEEL_R + 0.33, AX_F - 0.02);
  }
  if (rack) {                               // rear rack (on a city bike it doubles as the mudguard) + tail light
    put(P, new THREE.BoxGeometry(fat ? 0.26 : 0.2, 0.018, 0.46), BLK, 0, 0.705, -0.45);
    put(P, new THREE.BoxGeometry(0.1, 0.05, 0.025), 0xc01010, 0, 0.66, -0.69);
  } else put(P, new THREE.BoxGeometry(0.06, 0.035, 0.02), 0xc01010, 0, WHEEL_R + 0.31, AX_R - 0.2);
  // riser stem, swept bars and grips (grips at the 'ride' clip's hands: +/-0.33, 1.28, 0.55)
  tube(P, HT1, [0, 1.2, 0.6], 0.02, ALU);
  tube(P, [-0.17, 1.22, 0.6], [0.17, 1.22, 0.6], 0.014, ALU);
  for (const s of [-1, 1]) {
    tube(P, [s * 0.17, 1.22, 0.6], [s * 0.3, 1.27, 0.55], 0.014, ALU);
    tube(P, [s * 0.29, 1.27, 0.555], [s * 0.4, 1.28, 0.54], 0.02, BLK);
  }
  put(P, new THREE.BoxGeometry(0.07, 0.05, 0.05), BLK, 0, 1.08, 0.64);                          // head light housing
  put(P, new THREE.BoxGeometry(0.07, 0.03, 0.05), 0x0c0c0c, -0.12, 1.24, 0.6);                 // display
  // the phone in its clamp on the bars (the order's map on it), screen up and back toward the rider
  put(P, new THREE.BoxGeometry(0.085, 0.012, 0.15), 0x0d0d0d, 0.12, 1.265, 0.62, -0.55);
  put(P, new THREE.BoxGeometry(0.07, 0.004, 0.13), 0x4f86b8, 0.12, 1.272, 0.616, -0.55);
  put(P, new THREE.BoxGeometry(0.02, 0.03, 0.02), 0x0d0d0d, 0.12, 1.24, 0.6);
  // cranks level (left forward, right back) with pedals, chainring on the drive (right, -x) side; they turn as the rider
  // pedals (src/bikeseat.js crankMaterial: marked 1 = turns about the bottom bracket, 2 = a pedal, carried round level)
  const c0 = P.length;
  tube(P, [0.075, 0.23, 0.04], [0.075, 0.23, 0.22], 0.012, ALU);
  tube(P, [-0.075, 0.23, 0.04], [-0.075, 0.23, -0.14], 0.012, ALU);
  put(P, new THREE.BoxGeometry(0.1, 0.022, 0.07), BLK, 0.13, 0.226, 0.22);
  put(P, new THREE.BoxGeometry(0.1, 0.022, 0.07), BLK, -0.13, 0.226, -0.14);
  put(P, new THREE.CylinderGeometry(0.095, 0.095, 0.01, 16), 0x55595e, -0.055, 0.23, 0.04, 0, 0, Math.PI / 2);
  tube(P, [-0.055, 0.3, 0.04], [-0.055, 0.4, AX_R], 0.006, 0x333333, 4);                     // chain (top run)
  tube(P, [-0.055, 0.16, 0.04], [-0.055, 0.28, AX_R], 0.006, 0x333333, 4);
  markCranks(P, new Map([[c0, 1], [c0 + 1, 1], [c0 + 2, 2], [c0 + 3, 2], [c0 + 4, 1]]));
  g = mergeGeometries(P, false);
  g.computeBoundingSphere();
  bikeGeos.set(key, g);
  return g;
}
let bikeMat = null, lightMat = null, lightGeo = null, standGeo = null, boxGeo = null, helmetGeo = null;
const bagMats = [], helmetMats = new Map();
// a kid's e-bike you've taken (adoptKidBike): the street-life fleet's geometry, its frame colour on the material. One
// material per frame colour, made with the others at load: the same program as bikeMat (no shader compile on the E).
const kidMats = new Map();
function kidMat(hex) {
  let m = kidMats.get(hex);
  if (!m) kidMats.set(hex, m = crankMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25, color: hex }), EBIKE_BB[0], EBIKE_BB[1], 0.18));
  return m;
}
// the bottom brackets (crank axles: y, z) of the delivery bikes and the kids' (src/streetlife/vehicles.js buildEbike)
const BIKE_BB = [BB[1], BB[2]], EBIKE_BB = [0.30, 0.04];
// each bike's own frame material (its cranks' angle is a uniform; one program for them all: src/bikeseat.js)
const frameMat = (base, bb) => crankMaterial(base.clone(), bb[0], bb[1], 0.18);
// The bag art, 128 px: the faces use canvas y 0..112 (top of the face at y 0), y 112..128 is the plain strip the lid
// and base show. Returns the colour map and the reflective strips' mask (the emissive map: they shine at night).
// No logo, name, mascot or label panel on any of them.
function bagTexture(B) {
  if (typeof document === 'undefined') return { map: null, emissiveMap: null };   // (headless tests: no 2D canvas)
  const mk =() => { const c = document.createElement('canvas'); c.width = c.height = 128; return c; };
  const c = mk(), g = c.getContext('2d'), m = mk(), gm = m.getContext('2d');
  g.fillStyle = B.body; g.fillRect(0, 0, 128, 128);
  gm.fillStyle = '#000'; gm.fillRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, 6, 128, 4);                           // the lid's overlap
  if (B.chequer != null) {                                                               // two rows of 8 black squares
    const y0 = B.chequer, s = 16;
    g.fillStyle = '#111'; g.fillRect(0, y0 - 3, 128, 3); g.fillRect(0, y0 + 2 * s, 128, 3);
    for (let r = 0; r < 2; r++) for (let k = 0; k < 8; k++) if ((r + k) % 2 === 0) g.fillRect(k * s, y0 + r * s, s, s);
  }
  for (const [y, h] of B.strips) {                                                       // reflective strips
    g.fillStyle = B.strip; g.fillRect(0, y, 128, h);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(0, y, 128, 1);
    gm.fillStyle = '#fff'; gm.fillRect(0, y, 128, h);
  }
  if (B.straps) {                                                                        // black webbing straps, buckles
    g.fillStyle = '#121212'; g.fillRect(22, 0, 9, 112); g.fillRect(97, 0, 9, 112);
    g.fillStyle = '#2c2c2c'; g.fillRect(20, 92, 13, 9); g.fillRect(95, 92, 13, 9);
  }
  g.strokeStyle = B.edge; g.lineWidth = 4; g.strokeRect(2, 2, 124, 108);                // piping on every edge
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, 11, 128, 2);                            // zip line
  const tex = cv => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
  const em = tex(m); em.colorSpace = THREE.NoColorSpace;
  return { map: tex(c), emissiveMap: em };
}
function initShared() {
  if (bikeMat) return;
  bikeMat = crankMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }), BIKE_BB[0], BIKE_BB[1], 0.18);
  lightMat = new THREE.MeshBasicMaterial({ color: 0xfff3cf });
  lightGeo = new THREE.CircleGeometry(0.028, 12);
  for (const c of KID_FRAMES) kidMat(c);
  for (const V of LIVERIES) {
    const T = bagTexture(V.bag);
    bagMats.push(new THREE.MeshStandardMaterial({ map: T.map, emissiveMap: T.emissiveMap, emissive: 0xdfe3e6, emissiveIntensity: 0, roughness: 0.8 }));
  }
  const sp = []; tube(sp, [0.05, 0.2, -0.08], [0.17, 0.012, -0.2], 0.012, 0x222222); standGeo = noCranks(sp[0]);
  // insulated cube bag: sides show the face art (canvas y 0..112), lid / base the plain strip below it
  const bagUV = geo => {
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const f = Math.floor(i / 4);                                                            // +x -x +y -y +z -z
      if (f === 2 || f === 3) uv.setXY(i, 0.3 + uv.getX(i) * 0.4, 0.02 + uv.getY(i) * 0.08);
      else uv.setXY(i, uv.getX(i), 0.125 + uv.getY(i) * 0.875);
    }
    return geo;
  };
  boxGeo = bagUV(new THREE.BoxGeometry(0.46, 0.44, 0.42));                                    // the big box on a rack
  // (worn on the back, the bag is the rider's own skinned garment: src/clothes.js look.deliveryBag / look.bagMat)
  // helmet: dome + short peak, origin at the head bone (placed per rider in rest pose)
  const dome = new THREE.SphereGeometry(0.138, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.56); dome.scale(1.0, 0.92, 1.16);
  const peak = new THREE.BoxGeometry(0.2, 0.014, 0.06); peak.rotateX(0.25); peak.translate(0, 0.005, 0.16);
  helmetGeo = mergeGeometries([dome.toNonIndexed(), peak.toNonIndexed()], false);
}
function helmetMat(hex) {
  let m = helmetMats.get(hex);
  if (!m) helmetMats.set(hex, m = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.32, metalness: 0.1 }));
  return m;
}
const HELMET_UP = 0.095, HELMET_FWD = 0.012;
function attachHelmet(h, hex) {
  if (!h.glb) return null;
  let head = null;
  h.glb.root.traverse(o => { if (!head && o.isBone && /^head$/i.test(o.name)) head = o; });
  if (!head) return null;
  // the clone is still in its rest pose (upright, facing +z at the origin): put the helmet above the skull there and
  // keep that transform in the head bone's space, so it follows every clip (riding, falling, running)
  h.root.position.set(0, 0, 0); h.root.rotation.set(0, 0, 0); h.root.updateMatrixWorld(true);
  const bs = h.body.scale.x, hp = head.getWorldPosition(V3(0, 0, 0));
  const want = hp.add(V3(0, HELMET_UP * bs, HELMET_FWD * bs));
  const inv = head.matrixWorld.clone().invert();
  const m = new THREE.Mesh(helmetGeo, helmetMat(hex));
  m.position.copy(want.applyMatrix4(inv));
  m.quaternion.copy(head.getWorldQuaternion(new THREE.Quaternion()).invert());
  m.scale.setScalar(bs / head.getWorldScale(V3(0, 0, 0)).x * (h.look?.hood ? 1.14 : 1));   // (over a hood: a size up, or the hood pokes through)
  m.castShadow = false;
  head.add(m);
  return m;
}
function makeBike(li = pickLivery(), o = null) {
  initShared();
  const V = LIVERIES[li], fat = o ? !!o.fat : Math.random() < V.fat, rack = V.rack || !fat;
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const pal = fat ? FAT_FRAMES : FRAMES, fi = o ? Math.min(pal.length - 1, o.fi | 0) : Math.floor(Math.random() * pal.length);   // (o: another screen's rider's bike, as its owner told - src/multiplayer/npcs.js 'rider')
  const hex = V.frame ?? pal[fi], model = ebikeModel('delivery');
  const frame = model ? new THREE.Mesh(model.geo, makeBikeMaterial(model, hex)) : new THREE.Mesh(bikeGeo(hex, fat, rack, V.band), frameMat(bikeMat, BIKE_BB)); body.add(frame);
  // (the box on the rack: the yellow livery's; the other two wear the bag on their back - src/clothes.js look.deliveryBag)
  const bag = new THREE.Mesh(boxGeo, bagMats[li]); bag.position.set(0, (model ? model.M.rackTop : 0.714) + 0.22, model ? -0.42 : -0.47); bag.visible = V.rack; body.add(bag);
  const stand = new THREE.Mesh(standGeo, bikeMat); body.add(stand);
  const headlight = new THREE.Mesh(lightGeo, lightMat); if (model) headlight.position.set(...model.M.lamp); else headlight.position.set(0, 1.08, 0.666); body.add(headlight);
  root.userData = { body, stand, headlight, frame, bag, drawn: 'ebike_delivery' };   // (drawn: src/multiplayer/drawn.js modelOf)
  return { root, x: 0, z: 0, ry: 0, fallen: false, battery: Math.floor(rnd(45, 100)), lean: 0, v: 0, ebike: true, brand: li, livery: V.id, fat, fi, rackBag: V.rack, model, hex,
    order: V.rack ? pick(FEEDS) : null, rider: null, owner: null, stolen: false, parked: false, parkT: 0, vx: 0, vz: 0, spin: 0, side: 1, gone: false, vis: true, crank: 0, wheel: 0 };
}
// a Brisbane delivery rider in livery li (LIVERIES): the livery's hi-vis rain jacket zipped to the collar (src/clothes.js
// pattern 'courier': reflective bands, braces / side panels as the livery has them, some with the hood up under the
// helmet, some in black gloves), long dark pants, dark runners; the bag on their back unless it rides on the rack.
// No team colours, no name, no logo.
// who: one of the 2026 newcomers on the bike (src/characters2026.js riderOf): their gender, age, skin family, voice and
// persona under the same livery
function riderLook(li = pickLivery(), who = null) {
  const V = LIVERIES[li];
  const L = randomLook();
  if (who) {
    if (L.female !== who.female) { L.female = who.female; L.hairStyle = who.female ? pick(['bun', 'long', 'short']) : 'short'; }
    if (who.female) L.beard = false;
    L.age = who.age;
    if (who.skinGroup != null) { L.skinGroup = who.skinGroup; L.skin = who.skin; L.hair = who.hair; L.iris = who.iris; }
    L.archetype = who.persona; L.persona = who.persona; L.personality = who.persona; L.voiceId = who.voice; L.background = who.background;
  }
  L.hat = null; L.hood = null; L.dress = false; L.skirt = false; L.backpack = null; L.guitar = false; L.bottle = false; L.lanyard = false; L.thongs = false;
  L.deliveryBag = null; L.team = null; L.jersey = false; L.teamTee = false; L.jacket = null; L.placket = false; L.pat = null; L.sunnies = Math.random() < 0.12;
  L.trackTop = false; L.chestBand = false; L.twoTone = null;
  if (L.hairStyle === 'long' && Math.random() < 0.6) L.hairStyle = 'bun';
  L.livery = V.id;
  L.hivis = true; L.courier = true; L.tape = false;           // (the courier pattern draws its own bands)
  L.shirt = V.jacket; L.sleeve = V.jacket; L.panel = V.panel; L.braces = V.braces;
  L.neck = 'collar'; L.sleeves = 'long'; L.longSleeve = true; L.hiCollar = true;
  if (Math.random() < V.hood) L.hood = V.jacket;
  L.gloves = Math.random() < V.gloves;
  L.pants = pick([0x141414, 0x1b1d22, 0x23262c, 0x2a2d33, 0x1d2433]); L.cut = 'long'; L.shorts = false;
  L.trackStripes = false; L.pants2 = 0x8a8f96; L.lpat = null;
  L.shoes = pick([0x111111, 0x1c1c1c, 0x2a2a2a, 0x3a3a3a]); L.sneakers = 0x2a2a2a;
  if (!V.rack) L.deliveryBag = parseInt(V.bag.body.slice(1), 16);   // (newRider gives it the livery's bag material)
  return L;
}
// the reflective strips at night: the jackets' bands (every cloth material) and the bags' strips
let nightGlow = -1;
function setNight(v) {
  const g = Math.max(0, Math.min(1, (v - 0.25) / 0.5));
  if (Math.abs(g - nightGlow) < 0.01) return;
  nightGlow = g;
  setTapeGlow(g * 0.9);
  for (const m of bagMats) m.emissiveIntensity = g * 0.55;
}
// a rider of livery li on their bike, posed for a still (tools/view_people.html 'riders'): { h, bike, look }
function riderModel(li = pickLivery()) {
  initShared();
  const look = riderLook(li);
  if (look.deliveryBag != null) look.bagMat = bagMats[li];
  const h = new Human(look, 1.0, true);
  attachHelmet(h, pick(LIVERIES[li].helmets));
  const b = makeBike(li);
  return { h, bike: b.root, look, b };
}

export { riderLook, riderModel, setNight, LIVERIES, SEAT_Y, ebikeDrive, EBIKE_DRIVE, kidMat };   // (tests: tools/test_people.mjs; tools/view_people.html)

// A kid's e-bike you've taken off them (src/streetlife/riders.js takeBike -> info {color, scale, x, z, ry, v, fallen}):
// from here on it's one of these bikes - stolen, yours to ride, park (it stays 5 minutes) and ride again.
function kidBike(info) {
  initShared();
  const s = info.scale || 1;
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const hex = KID_FRAMES.includes(info.color) ? info.color : KID_FRAMES[0], model = ebikeModel('kid');
  // (a modelled kid's bike: one material per frame colour, as kidMat; its own uniforms are per material, and one taken
  //  bike at a time is enough - the fleet draws the kids' own)
  const frame = model ? new THREE.Mesh(model.geo, kidModelMat(model, hex)) : new THREE.Mesh(ebikeGeometry(), frameMat(kidMat(hex), EBIKE_BB)); frame.scale.setScalar(s); body.add(frame);
  const bag = new THREE.Object3D();                                     // (no bag on a kid's bike)
  const stand = new THREE.Mesh(standGeo, bikeMat); stand.scale.setScalar(s); body.add(stand);
  const headlight = new THREE.Mesh(lightGeo, lightMat); if (model) headlight.position.set(model.M.lamp[0] * s, model.M.lamp[1] * s, model.M.lamp[2] * s); else headlight.position.set(0, 1.1 * s, 0.585 * s); body.add(headlight);
  root.userData = { body, stand, headlight, frame, bag, drawn: 'kid_ebike' };   // (drawn: src/multiplayer/drawn.js modelOf)
  return { root, x: info.x, z: info.z, ry: info.ry, fallen: !!info.fallen, battery: Math.floor(rnd(50, 100)), lean: 0, v: 0, ebike: true, kid: true, model, hex,
    s, seatY: EBIKE.seatY * s, brand: -1, livery: 'kid', fat: true, rackBag: false, order: null, rider: null, owner: null, stolen: !info.gift, gift: !!info.gift, parked: false, parkT: 0,
    vx: 0, vz: 0, spin: 0, side: 1, gone: false, vis: true, crank: 0, wheel: 0 };
}
/** another screen's street rider's kid e-bike (src/streetlife/riders.js, relayed as kind rider): the kids' bike in frame
 *  colour KID_FRAMES[ci], sized s (root stamped 'kid_ebike'); its materials are shared per colour (nothing to free but
 *  the fallback's own frame material - dropRelayKidBike) */
export function relayKidBike(ci, s = 1) { const b = kidBike({ color: KID_FRAMES[Math.max(0, Math.min(KID_FRAMES.length - 1, ci | 0))], scale: s, x: 0, z: 0, ry: 0, gift: true }); b.seatY = EBIKE.seatY * s; return b; }
export function dropRelayKidBike(b) { b.root.parent?.remove(b.root); if (!b.model) b.root.userData.frame.material.dispose(); }

// ------------------------------------------------------------------ online: another screen's riders (2026-10-30, sync-world)
// A rider is run by the game whose player owns the area (the room's OWNERS: ctx.owns) and relayed to the others as NPC
// kind rider (src/multiplayer/npcs.js): the record's state byte says the bike - RIDER_BIKE 'delivery' in its low 2 bits,
// the livery in bits 2-3, a fat-tyre frame in bit 4, the frame colour in bits 5-7 - and its look (NPC_LOOK) the body;
// the helmet's colour rides in the look (helmetHex). The others draw that body on the same bike: these make it.
/** the state byte of rider r for the relay */
export function riderNetState(r) { const b = r.bike || r.ownBike; return (2 | ((r.li & 3) << 2) | (b && b.fat ? 16 : 0) | (((b ? b.fi | 0 : 0) & 7) << 5)) & 255; }
/** another screen's rider's bike from its state byte -> the bike (root stamped 'ebike_delivery') */
export function relayBike(state) { const li = Math.min(LIVERIES.length - 1, (state >> 2) & 3); return makeBike(li, { fat: !!(state & 16), fi: (state >> 5) & 7 }); }
/** let a relayed bike go (its own frame material: the program stays) */
export function dropRelayBike(b) { b.root.parent?.remove(b.root); b.root.userData.frame.material.dispose(); }
/** a relayed rider's look as its owner dressed it: the livery's bag material (not on the wire) -> a look to build */
export function relayRiderLook(look, state) {
  initShared();
  if (!look || look.deliveryBag == null) return look;
  return { ...look, bagMat: bagMats[Math.min(LIVERIES.length - 1, (state >> 2) & 3)] };
}
/** a relayed rider's helmet, in its owner's colour (look.helmetHex) -> the helmet mesh, or null */
export function relayHelmet(h) { return h.look && h.look.helmetHex != null && h.glb ? attachHelmet(h, h.look.helmetHex) : null; }
/** sit a relayed rider on its bike this frame (before h.update(dt, 0, 'ride')) and put the bike under them (x, y, z: the
 *  record's root, on the saddle) */
export function seatRelayRider(h, b, S, v, dt, x, y, z, ry) {
  const s = Math.min(1.15, Math.max(0.8, h.body.scale.y || 1));
  if (b.s !== s) { b.s = s; b.root.userData.body.scale.setScalar(s); }
  seatOn(h, S, s / (h.body.scale.y || 1), 0, v, dt);
  b.root.position.set(x, y - SEAT_Y * s, z); b.root.rotation.set(0, ry, 0);
  b.root.userData.frame.material.userData.uCrank.value = S.posed || 0;
}
/** a relayed rider's seat state */
export const relaySeat = () => seatState(BIKE_FITS.delivery);

// A delivery bike a player rides, as the others draw it (online: the rider's own bike record, NPC kind 'ebike' -
// src/main.js registerOnlineNpcs, src/multiplayer/npcs.js makeCar). The others drew every e-bike a player rode as the
// kids' procedural frame (the online contract's two-client check, 2026-10-30): a stolen delivery bike is now the
// delivery model in its livery and frame colour. The record's state byte: bit 0 the delivery model, bits 1-2 the livery
// (+1; 0 none: a kid's delivery-model bike), bits 3-7 the frame colour (BIKE_PAL). Everything drawn is shared (the
// model's geometry, one material per colour, the bag and stand meshes' geometry): nothing of its own to free.
const BIKE_PAL = [...new Set([0x1a1a1a, ...FRAMES, ...FAT_FRAMES, 0xe7e8e9, ...KID_FRAMES])];
/** the record's state byte for the bike b a player rides (0: not a delivery-model bike - drawn as the kids' frame) */
export function bikeState(b) {
  if (!b || b.root?.userData?.drawn !== 'ebike_delivery') return 0;
  const li = b.brand >= 0 && b.brand < LIVERIES.length ? b.brand + 1 : 0, c = Math.max(0, BIKE_PAL.indexOf(b.hex));
  return 1 | (li << 1) | ((c & 31) << 3);
}
const remoteMats = new Map();
let remoteProcMat = null;
/** the delivery bike for a record's state byte (bikeState): a Group like makeBike's, stamped 'ebike_delivery' */
export function remoteDeliveryBike(state) {
  initShared();
  const li = ((state >> 1) & 3) - 1, V = li >= 0 && li < LIVERIES.length ? LIVERIES[li] : null, hex = BIKE_PAL[(state >> 3) & 31] ?? BIKE_PAL[0], model = ebikeModel('delivery');
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  let mat = null;
  if (model) { const k = hex; mat = remoteMats.get(k); if (!mat) remoteMats.set(k, mat = makeBikeMaterial(model, hex)); }
  const frame = model ? new THREE.Mesh(model.geo, mat) : new THREE.Mesh(bikeGeo(hex, true, !!V?.rack, !!V?.band), remoteProcMat || (remoteProcMat = frameMat(bikeMat, BIKE_BB))); body.add(frame);
  if (V && V.rack) { const bag = new THREE.Mesh(boxGeo, bagMats[li]); bag.position.set(0, (model ? model.M.rackTop : 0.714) + 0.22, model ? -0.42 : -0.47); body.add(bag); }
  const headlight = new THREE.Mesh(lightGeo, lightMat); if (model) headlight.position.set(...model.M.lamp); else headlight.position.set(0, 1.08, 0.666); body.add(headlight);
  root.userData = { body, frame, headlight, drawn: 'ebike_delivery' };   // (drawn: src/multiplayer/drawn.js modelOf)
  return root;
}

// ------------------------------------------------------------------ module
export function createDelivery(ctx) {
  const { scene, camera, player, W, RN, sfx } = ctx;
  const E = RN.edges;
  const riders = [], bikes = [], spare = [];
  const stats = { spawned: 0, recycled: 0, stolen: 0, knocked: 0, reclaimed: 0, eaten: 0 };
  let spawnT = 0, frameT = 0;
  initShared();
  // the modelled bikes (src/ebike_models.js): bikes made before a model arrived swap their frame for it
  loadEbikeModels();
  for (const kind of ['delivery', 'kid']) onEbikeModel(kind, (k, model) => {
    for (const b of bikes) {
      if (b.model || (kind === 'kid') !== !!b.kid) continue;
      const u = b.root.userData, s = b.s || 1;
      u.frame.geometry = model.geo; u.frame.material = b.kid ? kidModelMat(model, b.hex) : makeBikeMaterial(model, b.hex ?? 0x1a1a1a);
      u.headlight.position.set(model.M.lamp[0] * s, model.M.lamp[1] * s, model.M.lamp[2] * s);
      if (!b.kid) u.bag.position.set(0, model.M.rackTop + 0.22, -0.42);
      b.model = model;
    }
  });
  // the shared rig budget (src/population.js): riders on the road and the spare bodies waiting for a new one; a spare
  // body (nobody on it) is the first thing to go when the budget is short, and no new body is made over budget
  const POP = ctx.population || null;
  POP?.register?.('delivery', {
    count: () => riders.reduce((n, r) => n + (r.h.crowd ? 0 : 1), 0) + spare.reduce((n, r) => n + (r.h.crowd ? 0 : 1), 0),   // (drawn by the GPU crowd: no rig)
    entries: () => spare.slice(1).map(r => ({ d: 1e6, prio: 0, release: () => { const i = spare.indexOf(r); if (i < 0) return false; spare.splice(i, 1); r.h.dispose(); return true; } })),
  });

  // ---------------------------------------------------------------- helpers
  const okEdge = e => e && e.kind === 0 && e.car && !(e.road && /^motorway/.test(e.road.hw || ''));
  const kerbOf = e => {
    if (e.kind === 0) return e.link ? Math.max(0, e.link.w / 2 - e.off - KERB_GAP) : 0.6;
    return 0.6;
  };
  const kerbAt = (e, s) => {
    if (e.kind === 0) return kerbOf(e);
    const a = E[e.a], b = E[e.b], t = e.len > 0 ? Math.min(1, s / e.len) : 1;
    return (a ? kerbOf(a) : 0.6) * (1 - t) + (b ? kerbOf(b) : 0.6) * t;
  };
  const SMP = { x: 0, z: 0, dx: 0, dz: 1 };
  function sample(e, s) {
    const P = e.pts, C = e.cum; let i = 0;
    while (i < P.length - 2 && C[i + 1] < s) i++;
    const a = P[i], b = P[i + 1], l = (C[i + 1] - C[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - C[i]) / l));
    SMP.x = a[0] + (b[0] - a[0]) * t; SMP.z = a[1] + (b[1] - a[1]) * t; SMP.dx = (b[0] - a[0]) / l; SMP.dz = (b[1] - a[1]) / l;
    return SMP;
  }
  const dist = (o) => Math.hypot(o.x - player.x, o.z - player.z);
  /** what rider r says for `kind` (steal, chase, yank, reclaim, giveup, knocked, bell) -> [text, emotion?, intensity?, delivery?] */
  function lineOf(r, kind) { return r.who ? riderLine(r.who.persona, kind, L_KIND[kind]) : [pick(L_KIND[kind])]; }
  // ln: a kind, or a line from lineOf. One of the newcomers says it in their own voice with the line's direction (the
  // clips python -m ai.tools.record_riders recorded for exactly that voice / emotion / delivery / text)
  function say(r, ln, secs = 3.2) {
    if (dist(r) > 28) return;
    const [text, emotion, intensity, delivery] = typeof ln === 'string' ? lineOf(r, ln) : ln;
    const who = r.who ? `${r.who.name} (delivery rider)` : 'Delivery rider';
    ctx.subtitle(`${who}: "${text}"`, secs, false, { x: r.x, z: r.z });
    sfx.say(text, { pitch: r.female ? rnd(1.05, 1.2) : rnd(0.85, 1.05), rate: 1.15, female: r.female, x: r.x, z: r.z,
      ...(r.who ? { voice: r.who.voice, who: r.who.name, emotion, intensity, delivery: delivery || '' } : {}) });
  }
  function bell(r) {
    if (!sfx.ctx) return;
    if (sfx.bikeBell) { sfx.bikeBell(r.x, r.z); return; }   // positional (src/audio.js)
    const v = sfx._vol(dist(r)) * 0.22; if (v < 0.01) return;
    const t = sfx.t;
    for (const dt of [0, 0.16]) { sfx.tone(1870, 'sine', 0.45, v, t + dt); sfx.tone(2980, 'sine', 0.25, v * 0.3, t + dt); }
  }
  // camera frustum for culling (people are skinned: frustumCulled is off on their meshes)
  const FR = new THREE.Frustum(), PV = new THREE.Matrix4(), SPH = new THREE.Sphere(V3(0, 0, 0), 1.7);
  const inView = (x, y, z) => { SPH.center.set(x, y + 0.8, z); return FR.intersectsSphere(SPH); };

  // ---------------------------------------------------------------- riders
  function newRider() {
    let r = spare.pop();
    if (!r && POP?.allow && !POP.allow('delivery', 1)) return null;     // (over the rig budget: no new body now)
    if (!r) {
      const who = riderOf(), li = pickLivery(), look = riderLook(li, who);
      if (look.deliveryBag != null) look.bagMat = bagMats[li];                                   // (the bag on their back)
      // (phones, the GPU crowd - src/crowd: the body starts in it, no rig until the rider is near; the helmet goes on each
      //  rig they get - a spare rig from the crowd's pool, someone else's before - and comes off when it goes back)
      const h = new Human(look, 1.0, false, ctx.crowd ? { crowd: true } : null);
      const blob = h.blob || h.root.children.find(o => o.isMesh) || null;
      const hex = pick(LIVERIES[li].helmets);
      r = { h, blob, li, who, female: !!look.female, helmetHex: hex, helmet: h._glb ? attachHelmet(h, hex) : null, ob: { x: 0, z: 0, r: 0.45, kind: 'rider', rider: null } };
      // (in the crowd: the helmet a cap of its colour - the same dark dome from afar - and the insulated bag on the back the
      //  crowd's backpack in the bag's colour; without them both appeared at the swap to the rig, ~36 m)
      h.crowdLook = { ...look, hat: hex, hatType: 'cap', hood: null, backpack: look.deliveryBag ?? look.backpack ?? null };
      h.onCrowd = (hh, going) => {
        if (going) { r.helmet?.parent?.remove(r.helmet); r.helmet = null; return; }
        // (attachHelmet measures the head in the rest pose at the origin: the root's place is put back after)
        // (a spare rig keeps the last pose it was in: back to the rest pose first, as a new one is)
        // (the heading only, not the quaternion: copied back, three.js rebuilt a heading past 90 deg as (PI, PI - ry, PI),
        //  and Human.setPos writes rotation.y alone - the body sat turned PI - 2 ry off the bike, arms out to one side; 2026-10-25)
        const p = hh.root.position.clone(), ry = hh.root.rotation.y;
        hh._glb?.root?.getObjectByName('BodyMerged')?.skeleton?.pose();
        r.helmet = attachHelmet(hh, r.helmetHex);
        hh.root.position.copy(p); hh.root.rotation.set(0, ry, 0);
      };
      r.ob.rider = r;
      scene.add(h.root);
    }
    Object.assign(r, { state: 'ride', bike: null, ownBike: null, e: -1, s: 0, v: 0, cruise: rnd(6, 8), lat: 0, x: 0, z: 0, y: 0, ry: 0, lean: 0,
      next: null, bellT: 0, lineT: 0, stuckT: 0, t: 0, chaseT: 0, fy: 0, fvx: 0, fvy: 0, fvz: 0, spin: 0, tumble: 0, speed: 0,
      passT: 0, blockT: 0, afterLine: null, jx: 0, jz: 0, je: null, js: 0, vis: false, gone: false, sq: 0, stuck: 0, side: 1 });
    r.h.root.visible = false;
    riders.push(r);
    return r;
  }
  function freeRider(r) {
    r.gone = true; r.h.root.visible = false;
    const i = riders.indexOf(r); if (i >= 0) riders.splice(i, 1);
    if (r.bike && r.bike.rider === r) r.bike.rider = null;
    r.bike = null; r.ownBike = null;
    spare.push(r);
  }
  function addBike(li) { const b = makeBike(li); scene.add(b.root); bikes.push(b); b.root.visible = false; return b; }   // (li: the rider's livery)
  // each bike sized to its rider (a short rider's smaller, a tall one's bigger - as the street kids' are, src/streetlife/
  // riders.js vehicleScale), so the saddle, grips and pedals sit where their body reaches (src/bikeseat.js); seatY: where
  // the rider's root goes on it (main.js too, when it's yours)
  function fitBike(b, r) {
    const s = Math.min(1.15, Math.max(0.8, r.h.body.scale.y || 1));   // (the kids' bikes' range too)
    b.s = s; b.seatY = SEAT_Y * s; b.root.userData.body.scale.setScalar(s);
  }
  function freeBike(b) {
    b.gone = true; scene.remove(b.root);
    b.root.userData.frame.material.dispose();          // (its own: frameMat; the program stays - bikeMat holds it)
    const i = bikes.indexOf(b); if (i >= 0) bikes.splice(i, 1);
  }
  /** Put rider r (with a bike) on a kerb lane 60-200 m from the player, out of sight. */
  function spawnOnLane(r, minD = SPAWN_MIN, maxD = SPAWN_MAX, visMin = SPAWN_VIS) {
    for (let t = 0; t < 8; t++) {
      const sp = RN.randomLaneNear(player.x, player.z, minD, maxD, Math.random, false, visMin);
      if (!sp || !okEdge(sp.edge)) continue;
      let e = sp.edge, s = sp.s;
      if (e.lane !== 0) { const k0 = e.link.lanes[e.dir][0]; s = s * k0.len / (e.len || 1); e = k0; }
      if (e.len < 8) continue;
      const p = sample(e, s);
      // (the kerb lane's point, not the one tested: still out of sight there - src/sight.js)
      if (visMin && Math.hypot(p.x - player.x, p.z - player.z) < visMin && sight.seen(p.x, null, p.z, { r: 1.5, far: visMin })) continue;
      if (riders.some(o => o !== r && o.state === 'ride' && Math.abs(o.x - p.x) < 12 && Math.abs(o.z - p.z) < 12)) continue;
      const T = ctx.traffic;
      if (T && T.cars.some(c => Math.abs(c.x - p.x) < 6 && Math.abs(c.z - p.z) < 6)) continue;
      putOnEdge(r, e, s, kerbOf(e));
      r.v = r.cruise * 0.8;
      return true;
    }
    return false;
  }
  function putOnEdge(r, e, s, lat) {
    r.e = e.i; r.s = s; r.lat = lat; r.next = null;
    const p = sample(e, s);
    r.x = p.x + p.dz * lat; r.z = p.z - p.dx * lat; r.ry = Math.atan2(p.dx, p.dz);
  }
  // (online: the riders of an area are its owner's - the room's OWNERS - and relayed to the others; ctx.owns(x, z))
  const mine = (x, z) => !ctx.owns || ctx.owns(x, z);
  function spawnRider() {
    const r = newRider(); if (!r) return null;
    const b = addBike(r.li);
    r.bike = b; b.rider = r; b.owner = r; fitBike(b, r);
    if (!spawnOnLane(r) || !mine(r.x, r.z)) { freeRider(r); freeBike(b); return null; }
    stats.spawned++;
    syncBike(r);
    return r;
  }
  // next edge at the end of e: weighted random turn (straight on mostly), onto car lanes only
  function nextEdge(e) {
    const outs = e.out; if (!outs || !outs.length) return null;
    let tot = 0; const cand = [];
    for (const i of outs) {
      const t = E[i]; if (!t) continue;
      const dest = t.kind === 1 ? E[t.b] : t;
      if (!okEdge(dest)) continue;
      const w = t.kind === 1 ? (TURN_W[t.cls] ?? 1) : 1;
      cand.push(t, w); tot += w;
    }
    if (!cand.length) return null;
    let u = Math.random() * tot;
    for (let k = 0; k < cand.length; k += 2) { u -= cand[k + 1]; if (u <= 0) return cand[k]; }
    return cand[cand.length - 2];
  }
  // keep to the kerb lane: a lane edge that isn't lane 0 hands over to lane 0 of the same carriageway
  function enterEdge(r, n, s) {
    if (n.kind === 0 && n.lane !== 0 && n.link && n.link.lanes[n.dir]) {
      const k0 = n.link.lanes[n.dir][0];
      r.lat -= (k0.off - n.off);                  // same world position, measured from the kerb lane's centre line
      s = s * k0.len / (n.len || 1); n = k0;
    }
    r.e = n.i; r.s = s; r.next = null;
  }
  function uTurn(r, e) {
    const L = e.link, back = L && L.lanes[-e.dir] && L.lanes[-e.dir][0];
    if (!back || !okEdge(back)) return false;
    const p0 = sample(e, e.len), px = p0.x + p0.dz * r.lat, pz = p0.z - p0.dx * r.lat;
    const q = sample(back, 0);
    r.e = back.i; r.s = 0; r.next = null;
    r.lat = (px - q.x) * q.dz - (pz - q.z) * q.dx;       // continuous position; it eases back to the kerb
    return true;
  }
  // ---------------------------------------------------------------- vehicles (for following and knock-offs)
  const VEH = [];   // flat list: x, z, dx, dz, len, wid, v, byPlayer
  function gatherVehicles() {
    VEH.length = 0;
    const T = ctx.traffic;
    if (T) for (const c of T.cars) if (c.e >= 0) VEH.push(c.x, c.z, c.dx, c.dz, c.len, c.wid, c.v, 0);
    const P = player.driving;
    if (P) VEH.push(P.x, P.z, Math.sin(P.heading), Math.cos(P.heading), P.len || 4.6, P.wid || 1.9, P.v || 0, 1);
    const C = ctx.crime;
    if (C && C.S) for (const u of C.S.units) VEH.push(u.x, u.z, Math.sin(u.heading), Math.cos(u.heading), u.len || 4.8, u.wid || 1.9, u.v || 0, 0);
    const S = ctx.swat;
    const trucks = S && (S.trucks || (S.S && S.S.trucks));
    if (trucks) for (const t of trucks) if (Number.isFinite(t.x) && Number.isFinite(t.heading)) VEH.push(t.x, t.z, Math.sin(t.heading), Math.cos(t.heading), t.len || 5.8, t.wid || 2.4, t.v || 0, 0);
  }

  // ---------------------------------------------------------------- riding along the lanes
  function ride(r, dt, time) {
    let e = E[r.e];
    if (!e) { r.state = 'walkoff'; return; }
    const hx = Math.sin(r.ry), hz = Math.cos(r.ry);
    let vt = r.cruise, blockedByPlayer = false, needBell = false;
    // corners: ease off into turns
    if (e.kind === 1 && (e.cls === 'L' || e.cls === 'R' || e.cls === 'U')) vt = Math.min(vt, 4.2);
    if (e.len - r.s < 14) {
      if (!r.next) r.next = nextEdge(e) || -1;
      const n = r.next;
      if (n !== -1 && n.kind === 1 && n.cls !== 'S') vt = Math.min(vt, 4.2 + (e.len - r.s) * 0.35);
    }
    // red / amber lights at the stop line of this lane (too close to stop on the amber: keep going)
    if (e.sig && r.s < e.sig.s) {
      const d = e.sig.s - r.s - 0.8;
      if (d < 30) {
        const st = RN.signalState(e.sig.j, e.sig.g, time);
        if (st === 'R' || (st === 'A' && d > r.v * r.v / 6 + 0.5)) vt = Math.min(vt, Math.sqrt(2 * 3.2 * Math.max(0, d)));
      }
    }
    // vehicles ahead in our path (same way: follow; crossing close in front: stop)
    for (let k = 0; k < VEH.length; k += 8) {
      const rx = VEH[k] - r.x, rz = VEH[k + 1] - r.z;
      if (rx > 22 || rx < -22 || rz > 22 || rz < -22) continue;
      const fwd = rx * hx + rz * hz; if (fwd <= 0) continue;
      const len = VEH[k + 4], wid = VEH[k + 5], same = VEH[k + 2] * hx + VEH[k + 3] * hz;
      // distance from the rider's line to the vehicle's footprint (its half extents across our heading)
      const lat = Math.abs(rx * hz - rz * hx), half = Math.abs(same) * wid / 2 + Math.sqrt(Math.max(0, 1 - same * same)) * len / 2;
      if (lat > half + 0.6) continue;
      const reach = Math.abs(same) * len / 2 + Math.sqrt(Math.max(0, 1 - same * same)) * wid / 2;
      const gap = fwd - reach - 0.9;
      const lead = same > 0.5 ? Math.max(0, VEH[k + 6]) : 0;
      vt = Math.min(vt, Math.max(0, lead + (gap - 1.2 - r.v * 0.5) * 0.9));
    }
    // other riders ahead
    for (const o of riders) {
      if (o === r || (o.state !== 'ride' && o.state !== 'join')) continue;
      const rx = o.x - r.x, rz = o.z - r.z;
      if (rx > 14 || rx < -14 || rz > 14 || rz < -14) continue;
      const fwd = rx * hx + rz * hz; if (fwd <= 0) continue;
      if (Math.abs(rx * hz - rz * hx) > 1.1) continue;
      vt = Math.min(vt, Math.max(0, o.v * 0.95 + (fwd - 3) * 0.8));
    }
    // the player in the way: slow, ding the bell, then go round
    {
      const rx = player.x - r.x, rz = player.z - r.z;
      if (Math.abs(rx) < 14 && Math.abs(rz) < 14 && !player.driving) {
        const fwd = rx * hx + rz * hz, lat = rx * hz - rz * hx;   // lat > 0: the player is on our left
        if (fwd > 0 && fwd < 12 && Math.abs(lat) < 1.4 && (player.riding || W.isRoad(player.x, player.z))) {
          blockedByPlayer = true; needBell = fwd < 10;
          vt = Math.min(vt, Math.max(0, (fwd - 2.2) * 0.8));
        }
      }
    }
    // people on the road in front
    const peds = ctx.peds;
    if (peds) for (const p of peds.list) {
      if (p.down > 0) continue;
      const rx = p.x - r.x, rz = p.z - r.z;
      if (rx > 9 || rx < -9 || rz > 9 || rz < -9) continue;
      const fwd = rx * hx + rz * hz;
      if (fwd <= 0 || fwd > 8 || Math.abs(rx * hz - rz * hx) > 0.9 || !W.isRoad(p.x, p.z)) continue;
      vt = Math.min(vt, Math.max(0, (fwd - 1.8) * 0.9)); needBell = true;
    }
    if (blockedByPlayer && r.v < 1) r.blockT += dt; else if (!blockedByPlayer) r.blockT = Math.max(0, r.blockT - dt);
    if (r.blockT > 1.6) { r.passT = 3; r.blockT = 0; }        // swing out round the player
    r.bellT -= dt;
    if (needBell && r.bellT <= 0 && dist(r) < 30) { bell(r); r.bellT = rnd(2.5, 4); if (blockedByPlayer && Math.random() < 0.35) say(r, 'bell', 2); }
    if (r.passT > 0) { r.passT -= dt; vt = Math.max(vt, blockedByPlayer ? 2 : vt); }
    // speed
    const dv = vt - r.v;
    r.v += dv > 0 ? Math.min(dv, 1.7 * dt) : Math.max(dv, -5.5 * dt);
    if (r.v < 0) r.v = 0;
    r.stuckT = r.v < 0.2 ? r.stuckT + dt : 0;
    // advance along the lane graph
    r.s += r.v * dt;
    let guard = 0;
    while (r.s > e.len && guard++ < 6) {
      let n = r.next && r.next !== -1 ? r.next : nextEdge(e);
      if (!n) { if (!uTurn(r, e)) { r.s = e.len; r.v = 0; break; } e = E[r.e]; continue; }
      enterEdge(r, n, r.s - e.len);
      e = E[r.e];
    }
    // position: lane centre + keep-left offset (eases between lanes / after a hand-over)
    let target = Math.max(0, kerbAt(e, r.s) - r.sq);
    if (r.passT > 0) target -= 1.7;                            // pass the player on their right
    r.lat += (target - r.lat) * Math.min(1, dt * 1.6);
    const p = sample(e, Math.min(r.s, e.len));
    const x = p.x + p.dz * r.lat, z = p.z - p.dx * r.lat;
    // the raster says we're up on the kerb (lane wider in OSM than on the ground): tuck in towards the lane centre
    const c = W.surfaceAt(x, z);
    if (c !== 2 && c !== 8 && c !== 7) r.sq = Math.min(2, r.sq + dt * 1.5); else r.sq = Math.max(0, r.sq - dt * 0.25);
    // heading and lean from the yaw rate (tan(lean) = v * yaw rate / g)
    const th = Math.atan2(x - r.x, z - r.z), moved = Math.hypot(x - r.x, z - r.z);
    const want = moved > 0.02 ? th : Math.atan2(p.dx, p.dz);
    let dh = want - r.ry; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
    const turn = dh * Math.min(1, dt * 8);
    r.ry += turn;
    const yawRate = dt > 0 ? turn / dt : 0;
    const lean = Math.max(-0.4, Math.min(0.4, Math.atan(-yawRate * r.v / 9.8)));
    r.lean += (lean - r.lean) * Math.min(1, dt * 5);
    r.x = x; r.z = z;
  }
  // ride straight from the kerb / footpath onto the nearest kerb lane (after getting the bike back)
  const LP = {};
  function startJoin(r) {
    const lp = RN.nearestLanePoint(r.x, r.z, 45, LP, e => okEdge(e) && e.lane === 0);
    if (!lp) { r.state = 'walkoff'; if (r.bike) { r.bike.rider = null; r.bike.parked = true; r.bike.parkT = 60; r.bike = null; } return; }
    r.state = 'join'; r.jx = lp.x; r.jz = lp.z; r.je = lp.edge; r.js = lp.s; r.t = 0;
  }
  function join(r, dt) {
    const dx = r.jx - r.x, dz = r.jz - r.z, d = Math.hypot(dx, dz);
    r.t += dt;
    if (d < 0.8 || r.t > 12) {
      const e = r.je, p = sample(e, r.js);
      r.e = e.i; r.s = r.js; r.next = null;
      r.lat = (r.x - p.x) * p.dz - (r.z - p.z) * p.dx;
      r.state = 'ride'; r.v = Math.min(r.v, 3);
      return;
    }
    r.v = Math.min(3, r.v + 1.5 * dt);
    const st = Math.min(d, r.v * dt), nx = r.x + dx / d * st, nz = r.z + dz / d * st;
    const q = { x: nx, z: nz }; ctx.col.resolve(q, 0.4);
    if (ctx.walkable(q.x, q.z) || W.isRoad?.(q.x, q.z)) { r.x = q.x; r.z = q.z; }   // (the lane they're joining is road)
    let dh = Math.atan2(dx, dz) - r.ry; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
    r.ry += dh * Math.min(1, dt * 5); r.lean *= Math.pow(0.1, dt);
  }
  // ---------------------------------------------------------------- on foot
  // (road: they may step out onto the road too - a rider going back to the bike a car knocked into the lane; the
  //  footpaths alone left them stood facing it at the kerb until they gave up, 2026-10-13)
  function walkTo(r, tx, tz, speed, dt, road = false) {
    let dx = tx - r.x, dz = tz - r.z; const d = Math.hypot(dx, dz);
    if (d < 0.05) { r.speed = 0; return; }
    dx /= d; dz /= d;
    if (r.stuck > 0) { r.stuck -= dt; const s = r.side; const ax = dx * 0.3 + dz * s, az = dz * 0.3 - dx * s; dx = ax; dz = az; }
    const step = Math.min(d, speed * dt), ox = r.x, oz = r.z;
    const q = { x: r.x + dx * step, z: r.z + dz * step };
    ctx.col.resolve(q, 0.35);
    if (!ctx.walkable(q.x, q.z) && !(road && W.isRoad?.(q.x, q.z))) { q.x = ox; q.z = oz; }
    const moved = Math.hypot(q.x - ox, q.z - oz);
    if (moved < step * 0.3 && !(r.stuck > 0)) { r.stuck = 0.9; r.side = Math.random() < 0.5 ? 1 : -1; }
    r.x = q.x; r.z = q.z; r.speed = moved / Math.max(dt, 1e-4);
    let dh = Math.atan2(dx, dz) - r.ry; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
    r.ry += dh * Math.min(1, dt * 8);
  }
  // knocked off (by a car) or pulled off (by you): fly, tumble, slide, lie there
  function throwRider(r, vx, vz, vy) {
    r.state = 'fall'; r.fvx = vx; r.fvz = vz; r.fvy = vy; r.fy = 0.3; r.spin = rnd(5, 9) * (Math.random() < 0.5 ? -1 : 1); r.tumble = 0;
    r.t = rnd(0.8, 1.2); r.v = 0; r.speed = 0; r.lean = 0;   // (s lying there once they stop sliding; was 1.6-2.4)
  }
  function fall(r, dt) {
    r.fvy -= 13 * dt; r.fy += r.fvy * dt;
    const air = r.fy > 0.02;
    if (!air) {
      r.fy = 0;
      if (r.fvy < -3) r.fvy = -r.fvy * 0.25; else r.fvy = 0;
      const k = Math.pow(0.03, dt); r.fvx *= k; r.fvz *= k;
      r.tumble *= Math.pow(0.001, dt);
    } else r.tumble += r.spin * dt;
    const q = { x: r.x + r.fvx * dt, z: r.z + r.fvz * dt };
    ctx.col.resolve(q, 0.35);
    if (ctx.walkable(q.x, q.z)) { r.x = q.x; r.z = q.z; } else { r.fvx *= -0.3; r.fvz *= -0.3; }
    if (!air && Math.hypot(r.fvx, r.fvz) < 0.4) { r.state = 'down'; r.fvx = r.fvz = 0; r.tumble = 0; }
  }
  function slideBike(b, dt) {
    const sp = Math.hypot(b.vx, b.vz);
    if (sp < 0.05 && Math.abs(b.spin) < 0.05) { b.vx = b.vz = 0; b.spin = 0; return; }
    const q = { x: b.x + b.vx * dt, z: b.z + b.vz * dt };
    ctx.col.resolve(q, 0.4);
    if (ctx.walkable(q.x, q.z)) { b.x = q.x; b.z = q.z; } else { b.vx *= -0.3; b.vz *= -0.3; }
    b.ry += b.spin * dt;
    const k = Math.pow(0.08, dt); b.vx *= k; b.vz *= k; b.spin *= k;
  }

  // ---------------------------------------------------------------- stealing / riding (player)
  function mount(b) {
    player.riding = b; player.rideT = 0; player.fare = 0;
    b.parked = false; b.parkT = 0; b.fallen = false; b.vx = b.vz = b.spin = 0; b.lean = 0; b.rider = null;
    player.x = b.x; player.z = b.z; player.heading = b.ry;
    b.root.visible = true;
    place(b);
  }
  function steal(r) {
    const b = r.bike;
    if (!b) return false;
    const wasV = r.state === 'ride' ? r.v : 0;
    // yanked off sideways, away from you
    const ax = r.x - player.x, az = r.z - player.z, l = Math.hypot(ax, az) || 1;
    throwRider(r, ax / l * 2.4 + Math.sin(r.ry) * wasV * 0.5, az / l * 2.4 + Math.cos(r.ry) * wasV * 0.5, 2.2);
    r.bike = null; r.ownBike = b; r.chaseT = 0; r.afterLine = null;
    b.stolen = true; b.owner = r;
    mount(b);
    b.v = Math.min(wasV, 4) * 0.5;
    stats.stolen++;
    sfx.punch?.(); ctx.shake?.(0.2);
    ctx.crime?.crime('theft', 1);
    say(r, 'steal', 3.6);
    ctx.toast?.('Stolen e-bike!  T — open the food bag  ·  stop + E — park it', 3.5);
    return true;
  }
  function grabFallen(b) {           // a knocked-down rider's bike lying on the road
    const r = b.rider;
    if (r) { r.bike = null; r.ownBike = b; r.chaseT = 0; if (r.state === 'reclaim') r.state = 'chase'; }
    b.stolen = true; b.owner = r || null; b.rider = null;
    mount(b); b.v = 0;
    stats.stolen++;
    ctx.crime?.crime('theft', 1);
    if (r) say(r, 'steal', 3.6);
    ctx.toast?.('Stolen e-bike!  T — open the food bag  ·  stop + E — park it', 3.5);
  }
  // a kid's delivery-style e-bike (the other model: the E-Bike Crew rides both, 2026-10-25): the delivery bike without a
  // bag or a livery, in the kid's frame colour; seated as a delivery bike is (b.kid false: BIKE_FITS.delivery)
  function kidDeliveryBike(info) {
    const b = makeBike(LIVERIES.findIndex(V => !V.rack) >= 0 ? LIVERIES.findIndex(V => !V.rack) : 0);
    const hex = KID_FRAMES.includes(info.color) ? info.color : KID_FRAMES[0];
    if (b.model) b.root.userData.frame.material = makeBikeMaterial(b.model, hex);
    b.root.userData.bag.visible = false;
    Object.assign(b, { x: info.x, z: info.z, ry: info.ry, fallen: !!info.fallen, hex, brand: -1, livery: 'kid', rackBag: false, order: null,
      stolen: !info.gift, gift: !!info.gift, kidModel: 'delivery' });
    return b;
  }
  // main.js warmShaders: a taken bike (yours: it casts its own shadow) is a plain shadow-casting mesh, whose shadow-depth
  // program compileAsync doesn't build - the first E built it mid-game. warm(true) puts one at your feet for the
  // warm-up's rendered frames (colour and depth programs both), warm(false) takes it away.
  // ... and a rider's bag worn on the back is the same material SKINNED (src/clothes.js 'cloth_bag'): another program,
  // built the first time a rider came near - a 200 ms frame mid-drive on desktop (tools/perf/hitch_bench.mjs --progs,
  // 2026-10-10). A one-bone skinned speck in each bag material stands in for it during the warm-up.
  let warmBike = null, warmBag = null;
  function warm(on) {
    if (on) {
      if (!warmBike) warmBike = kidBike({ color: KID_FRAMES[0], scale: 1, x: player.x, z: player.z, ry: 0 });
      warmBike.x = player.x + 1.5; warmBike.z = player.z; warmBike.parked = true;
      scene.add(warmBike.root); warmBike.root.visible = true; place(warmBike);
      warmBike.root.userData.frame.castShadow = true;
      if (!warmBag && bagMats.length) {
        warmBag = new THREE.Group(); warmBag.name = 'warm_bags';
        const g = new THREE.BoxGeometry(0.01, 0.01, 0.01), n = g.attributes.position.count;
        g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
        g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 ? 0 : 1)), 4));
        for (const m of new Set(bagMats)) {
          const bone = new THREE.Bone(), sk = new THREE.SkinnedMesh(g, m);
          sk.add(bone); sk.bind(new THREE.Skeleton([bone])); sk.frustumCulled = false; sk.castShadow = true;
          warmBag.add(sk);
        }
      }
      if (warmBag) { warmBag.position.set(player.x, (player.y || 0) + 1, player.z); scene.add(warmBag); }
    } else { if (warmBike) scene.remove(warmBike.root); if (warmBag) scene.remove(warmBag); }
  }
  /** take a kid's e-bike (info from streetLife.takeBike) and ride off on it */
  function adoptKidBike(info) {
    const b = info.model === 'delivery' ? kidDeliveryBike(info) : kidBike(info);
    scene.add(b.root); bikes.push(b);
    mount(b);
    b.v = Math.min(info.v || 0, 4) * 0.5;
    stats.kidBikes = (stats.kidBikes || 0) + 1;
    if (info.gift) ctx.toast?.("The crew's spare e-bike  ·  stop + E — park it", 3.5);   // (lent, not taken: src/missions/m_crew.js)
    else {
      stats.stolen++;
      ctx.crime?.crime('theft', 1);
      sfx.punch?.(); ctx.shake?.(0.15);
      ctx.toast?.("Took the kid's e-bike!  No speed limiter  ·  stop + E — park it", 3.5);
    }
    return b;
  }
  function nearestRider(maxD) {
    let best = null, bd = maxD;
    for (const r of riders) {
      if (!r.bike || (r.state !== 'ride' && r.state !== 'join')) continue;
      const d = dist(r); if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  // bikes you can take without a rider on them: parked / crashed stolen ones, and a knocked-off rider's
  function nearestLoose(maxD) {
    let best = null, bd = maxD;
    for (const b of bikes) {
      if (b === player.riding || b.gone) continue;
      const loose = b.parked || (b.stolen && !b.rider) || (b.rider && b.rider.bike !== b) || (b.rider && b.rider.state !== 'ride' && b.rider.state !== 'join');
      if (!loose) continue;
      const d = Math.hypot(b.x - player.x, b.z - player.z); if (d < bd) { bd = d; best = b; }
    }
    return best;
  }
  function interact() {
    if (player.down > 0 || player.driving) return false;
    const cur = player.riding;
    if (cur && cur.ebike) {
      if (cur.v > 1.5) { ctx.subtitle('Slow down to get off the e-bike.', 1.6); return true; }
      ctx.dismount(false);
      player.x += Math.cos(player.heading) * 0.7; player.z -= Math.sin(player.heading) * 0.7;
      return true;
    }
    if (cur) return false;                        // a Lime: main.js handles it
    const r = nearestRider(STEAL_R);
    if (r) return steal(r);
    const b = nearestLoose(2.3);
    if (b) {
      if (b.stolen) {                               // yours already: ride it again, free
        const lifted = b.fallen; mount(b);
        ctx.subtitle(lifted ? 'You pick the e-bike up and hop back on.' : 'Back on the stolen e-bike.', 1.8);
      } else grabFallen(b);
      return true;
    }
    return false;
  }
  function openBag() {
    let b = player.riding && player.riding.ebike ? player.riding : null;
    if (!b && !player.riding && !player.driving) b = nearestStolen(2.4);
    if (!b) return false;
    if (b === player.riding && b.v > 1.5) { ctx.subtitle('Stop first — you can\'t open the bag at speed.', 1.6); return true; }
    if (b.kid) return false;                                    // (a kid's e-bike: no food bag on it)
    if (b.rackBag === false) { ctx.toast?.("No bag on this one - the rider had it on their back.", 2.5); return true; }
    if (b.order) {
      const feed = b.order; b.order = null; stats.eaten++;
      player.hp = Math.min(100, player.hp + 20);
      sfx.coin?.();
      ctx.toast?.(`You unzip the bag and demolish the order: ${feed}.\n+20 health`, 3.5);
      ctx.subtitle('(Somewhere, a customer\'s app says "Your order is on its way".)', 3, false);
    } else ctx.toast?.("The bag's empty. Just a soggy receipt and a sachet of hot sauce.", 2.5);
    return true;
  }
  function nearestStolen(maxD) {
    let best = null, bd = maxD;
    for (const b of bikes) {
      if (!b.stolen || b.rider || b === player.riding || b.gone) continue;
      const d = Math.hypot(b.x - player.x, b.z - player.z); if (d < bd) { bd = d; best = b; }
    }
    return best;
  }
  addEventListener('keydown', e => {
    if (e.code !== 'KeyT' || e.repeat || !(ctx.isPlaying ? ctx.isPlaying() : true)) return;
    openBag();
  });
  function prompt() {
    const cur = player.riding;
    const bagT = b => b.rackBag === false ? '' : `   ·   T — ${b.order ? 'raid the food bag' : 'check the bag'}`;
    if (cur && cur.ebike) return cur.v > 1.5 ? '' : `E — park the e-bike${bagT(cur)}`;
    if (cur || player.driving || player.down > 0) return '';
    if (nearestRider(STEAL_R)) return "E — steal the delivery rider's e-bike";
    const b = nearestLoose(2.3);
    if (b) {
      if (b.stolen) return `E — ${b.fallen ? 'pick up' : 'ride'} the stolen e-bike${bagT(b)}`;
      return "E — steal the delivery rider's e-bike";
    }
    return '';
  }
  function hud(b) {
    return { brand: b.gift ? "the crew's e-bike" : b.kid || b.kidModel ? "kid's e-bike (stolen)" : 'stolen e-bike', help: 'W go · S brake · A/D steer · Q bell · Space wheelie', help2: `🔋 ${Math.round(b.battery)}%${b.rackBag === false ? '' : ' · T bag'} · E park (stopped)` };
  }
  function zone(x, z) {
    const c = W.surfaceAt(x, z);
    if (c === 12) return ZONE_MALL;
    if (c === 2 || c === 8 || c === 7) return ZONE_ROAD;
    return ZONE_FOOT;
  }
  const wet = (x, z) => { const c = W.surfaceAt(x, z); return c === 1 || c === 10 || !!(ctx.inLagoon && ctx.inLagoon(x, z)); };
  // main.js dismount(): player.riding is already cleared
  function dismount(b, crash) {
    const v = b.v;
    if (youSeat.h) { unseat(youSeat.h); youSeat.delivery.stop = youSeat.kid.stop = 0; }   // (a Lime next: its own IK)
    b.v = 0; b.lean = 0; b.parked = true; b.parkT = PARK_LIFE; b.fallen = !!crash;
    if (crash) {
      b.vx = Math.sin(b.ry) * v * 0.6; b.vz = Math.cos(b.ry) * v * 0.6; b.spin = rnd(-2, 2) * Math.min(1, v / 4);
      sfx.crash?.();
      ctx.subtitle('You came off the stolen e-bike!', 2);
    } else ctx.subtitle('You park the e-bike. It\'s yours for 5 minutes — E to ride it again.', 2.6);
    place(b);
  }
  // ---------------------------------------------------------------- mesh placement (also used by main.js while you ride)
  let nightV = 0;
  function place(b) {
    const u = b.root.userData;
    b.root.position.set(b.x, ctx.groundY(b.x, b.z), b.z);
    b.root.rotation.set(0, b.ry, 0);
    const standing = b.parked && !b.fallen && b !== player.riding;
    if (b.fallen) { u.body.rotation.set(0, 0, 1.22 * b.side); u.body.position.set(-0.05 * b.side, 0.08, 0); }
    else { u.body.rotation.set(0, 0, standing ? -0.09 : b.lean); u.body.position.set(0, 0, 0); }
    u.stand.visible = standing;
    u.frame.material.userData.uCrank.value = b.crank || 0;
    if (u.frame.material.userData.uWheel) u.frame.material.userData.uWheel.value = b.wheel || 0;
    u.headlight.visible = nightV > 0.35 && !b.fallen && !b.parked;
    const shadow = !b.rider || b.rider.bike !== b;                 // ridden by an AI rider: its blob does the shadow
    u.frame.castShadow = shadow; u.bag.castShadow = shadow;
  }
  // you on a taken e-bike (main.js updatePlayer, after it has placed the bike and put your root on the seat; before
  // h.update): seated as the riders are (src/bikeseat.js), a foot down when stopped. -> the lean for your body
  const youSeat = { delivery: seatState(BIKE_FITS.delivery), kid: seatState(BIKE_FITS.kid) };
  // wheelie: the bike's pitch up (rad, src/wheelie.js), about the rear axle; lw 0..1 how far you lean back for it.
  // main.js pitches your body group by the same angle after h.update (h.body.rotation.x = -wheelie).
  function seat(h, b, dt, wheelie = 0, lw = 0) {
    const S = b.kid ? youSeat.kid : youSeat.delivery;
    youSeat.h = h;
    seatOn(h, S, (b.s || 1) / (h.body.scale.y || 1), b.lean || 0, Math.abs(b.v || 0), dt);
    const lean = S.lean = stopLean(S, b.lean || 0);
    S.wheelie = lw; S.wheelieA = wheelie;
    // (you're posed every frame - the camera's on you - so this frame's pose puts your feet at S.crank)
    b.crank = S.crank; b.root.userData.frame.material.userData.uCrank.value = S.crank;
    // the wheels roll with you (the modelled bike's vertex shader turns them; main.js places the bike before this)
    b.wheel = (b.wheel || 0) + Math.abs(b.v || 0) * dt / (wheelRof(b) * (b.s || 1)); if (b.wheel > 100) b.wheel -= Math.PI * 30;
    if (b.root.userData.frame.material.userData.uWheel) b.root.userData.frame.material.userData.uWheel.value = b.wheel;
    const body = b.root.userData.body;
    if (!b.fallen) body.rotation.z = lean;
    // (the bike tips about its tyres, your body about the seat: the root goes with the lean)
    const sy = b.seatY ?? SEAT_Y, ox = -Math.sin(lean) * sy;
    let lx = ox, ly = sy * Math.cos(lean), lz = 0;            // (the seat point, bike frame, after the lean)
    if (wheelie > 0 && !b.fallen) {
      // about the rear axle (pivot py, pz): the bike's body and the seat point both turn about it (rotation x = -wheelie)
      const s = b.s || 1, py = wheelRof(b) * s, pz = (b.kid ? EBIKE.rearZ : AX_R) * s, c = Math.cos(wheelie), sn = Math.sin(wheelie);
      body.rotation.x = -wheelie;
      body.position.set(0, py - (py * c + pz * sn), pz - (-py * sn + pz * c));
      const qy = ly - py, qz = lz - pz;
      ly = py + qy * c + qz * sn; lz = pz - qy * sn + qz * c;
    } else if (!b.fallen) { body.rotation.x = 0; body.position.set(0, 0, 0); }
    h.root.position.x += Math.cos(b.ry) * lx + Math.sin(b.ry) * lz; h.root.position.z += -Math.sin(b.ry) * lx + Math.cos(b.ry) * lz; h.root.position.y += ly - sy;
    return lean;
  }
  function syncBike(r) {
    const b = r.bike; if (!b) return;
    b.x = r.x; b.z = r.z; b.ry = r.ry; b.lean = r.lean; b.v = r.v; b.fallen = false;
  }
  // ---------------------------------------------------------------- vehicle hits
  function checkHits(r) {
    const onBike = r.state === 'ride' || r.state === 'join';
    for (let k = 0; k < VEH.length; k += 8) {
      const rx = r.x - VEH[k], rz = r.z - VEH[k + 1];
      if (rx > 9 || rx < -9 || rz > 9 || rz < -9) continue;
      const dx = VEH[k + 2], dz = VEH[k + 3], v = VEH[k + 6];
      if (Math.abs(v) < 2.2) continue;
      const lz = rx * dx + rz * dz, lx = rx * dz - rz * dx;
      if (Math.abs(lz) > VEH[k + 4] / 2 + (onBike ? 0.5 : 0.3) || Math.abs(lx) > VEH[k + 5] / 2 + 0.3) continue;
      // hit: along the car's travel, plus sideways away from its centre line
      const sgn = Math.sign(lx) || 1, sp = Math.abs(v);
      const side = Math.min(3, sp * 0.3);
      throwRider(r, dx * sp * 0.75 * Math.sign(v) + dz * sgn * side, dz * sp * 0.75 * Math.sign(v) - dx * sgn * side, 2 + Math.min(4, sp * 0.3));
      r.afterLine = lineOf(r, 'knocked');
      const b = r.bike;
      if (b && onBike) {
        r.bike = null; r.ownBike = b;
        b.fallen = true; b.rider = r; b.side = sgn;
        b.vx = dx * sp * 0.55 * Math.sign(v); b.vz = dz * sp * 0.55 * Math.sign(v); b.spin = rnd(-4, 4);
      }
      stats.knocked++;
      const d = dist(r);
      if (d < 45) { sfx.crash?.(r.x, r.z); if (d < 15) ctx.shake?.(0.25); }   // from the rider's spot (src/audio.js)
      if (VEH[k + 7]) ctx.crime?.crime('ped', 0.8);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- per-frame
  function update(dt, time, obstacles) {
    frameT += dt;
    nightV = ctx.night ? ctx.night() : 0;
    setNight(nightV);                   // reflective bands shine at night
    camera.updateMatrixWorld();
    FR.setFromProjectionMatrix(PV.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    gatherVehicles();
    // keep ~7 riders on the road around the player; recycle far ones
    spawnT -= dt;
    if (spawnT <= 0) {
      spawnT = 0.5;
      let riding = 0;
      for (const r of riders.slice()) {
        const d = dist(r);
        if (r.state === 'ride') {
          if (d > DESPAWN || (r.stuckT > 25 && !r.vis)) { if (spawnOnLane(r)) { stats.recycled++; r.stuckT = 0; syncBike(r); } }
          // (online, in an area another player owns: theirs - their relay is drawn here; this one goes once out of
          //  sight, or after 2 s in view: never drawn twice for long)
          if (!mine(r.x, r.z)) { r.notMine = (r.notMine || 0) + 0.5; if (!r.vis || r.notMine > 2) { const b = r.bike; freeRider(r); if (b && !b.stolen && b !== player.riding) freeBike(b); stats.handed = (stats.handed || 0) + 1; continue; } }
          else r.notMine = 0;
          riding++;
        } else if (r.state === 'join') riding++;
        else if (r.state === 'walkoff' && (d > 110 || (!r.vis && d > 45))) freeRider(r);
        else if ((r.state === 'down' || r.state === 'reclaim' || r.state === 'chase') && d > 170) {
          const ob = r.ownBike;
          if (ob && !ob.stolen && !ob.gone) freeBike(ob);
          freeRider(r);
        }
      }
      if (riding < TARGET) spawnRider();
    }
    // riders
    for (let i = riders.length - 1; i >= 0; i--) {
      const r = riders[i];
      const d = dist(r);
      let pose = 'ride', speed = 0;
      switch (r.state) {
        case 'ride': ride(r, dt, time); syncBike(r); break;
        case 'join': join(r, dt); syncBike(r); break;
        case 'fall': fall(r, dt); pose = 'down'; break;
        case 'down':
          pose = 'down'; r.t -= dt;
          if (r.t <= 0) {                     // up with the GetUp clip (src/combat.js GETUP), not straight up out of lying flat
            const up = r.h.glb && !r.h.rag ? r.h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }) : null;
            r.state = 'getup'; r.t = up?.played ? Math.max(0.7, up.dur) : 0.7; r.upAge = 0;
          }
          break;
        case 'getup': {
          r.upAge = (r.upAge || 0) + dt;
          pose = r.h.glb && GETUP.clipT(r.upAge) < 1.2 ? 'down' : 'walk'; r.t -= dt;
          if (r.t <= 0) {
            const b = r.ownBike;
            if (b && !b.gone && (b.stolen || b === player.riding)) { r.state = 'chase'; r.chaseT = 0; r.lineT = 0; }
            else if (b && !b.gone) { r.state = 'reclaim'; r.chaseT = 0; if (r.afterLine) { say(r, r.afterLine); r.afterLine = null; } }
            else r.state = 'walkoff';
          }
          break;
        }
        case 'chase': {
          pose = 'walk';
          const b = r.ownBike;
          r.chaseT += dt; r.lineT -= dt;
          if (!b || b.gone || (!b.stolen && b.rider !== r)) { r.state = 'walkoff'; break; }
          const onIt = player.riding === b;
          const tx = onIt ? player.x : b.x, tz = onIt ? player.z : b.z;
          const dt2 = Math.hypot(tx - r.x, tz - r.z);
          if (dt2 > 1.1) walkTo(r, tx, tz, 5.3, dt); else r.speed = 0;
          speed = r.speed;
          if (r.lineT <= 0) { say(r, 'chase', 2.6); r.lineT = rnd(4, 6.5); }
          if (onIt) {
            if (dt2 < 1.3 && b.v < 2.5 && player.down <= 0) {    // caught you dawdling: yanks you off
              r.h.punch?.(); say(r, 'yank', 2);
              ctx.hurtPlayer(4, r.x, r.z, 'knockoff');          // main.js dismount -> the bike lies there, parked
              r.lineT = rnd(3, 5);
            }
          } else if (dt2 < 1.4) { reclaim(r, b); break; }       // got to the parked / dropped bike first
          if (r.chaseT > 35 || dt2 > 75) { r.state = 'walkoff'; say(r, 'giveup', 3); if (b.owner === r) b.owner = null; }
          break;
        }
        case 'reclaim': {                          // walk back to the bike a car knocked you off
          pose = 'walk';
          const b = r.ownBike;
          if (!b || b.gone || b.stolen) { r.state = b && b.stolen && !b.gone ? 'chase' : 'walkoff'; r.chaseT = 0; break; }
          const dd = Math.hypot(b.x - r.x, b.z - r.z);
          // (getting nowhere for 1.5 s - a bollard, a parked car between them - and it's within reach of a step or two:
          //  they get on, rather than standing there looking at it)
          if (dd < (r.bestD ?? Infinity) - 0.1) { r.bestD = dd; r.noGain = 0; } else r.noGain = (r.noGain || 0) + dt;
          if (dd > 1.0 && !(r.noGain > 1.5 && dd < 4)) { walkTo(r, b.x, b.z, 1.8, dt, true); speed = r.speed; }
          else { r.bestD = undefined; r.noGain = 0; reclaim(r, b); }
          r.chaseT += dt; if (r.chaseT > 40) { r.state = 'walkoff'; }
          break;
        }
        case 'walkoff': {
          pose = 'walk';
          const ax = r.x - player.x, az = r.z - player.z, l = Math.hypot(ax, az) || 1;
          walkTo(r, r.x + ax / l * 10, r.z + az / l * 10, 1.5, dt); speed = r.speed;
          break;
        }
      }
      if (riders[i] !== r) continue;                // freed
      // you on foot walking into a rider on the bike: you're kept out of them (as a Lime rider does, src/streetlife/riders.js
      // playerContact; map fault f0073: you walked straight through a rider and their bike)
      if ((r.state === 'ride' || r.state === 'join') && !player.driving && !player.riding && !(player.down > 0)) {
        const dx = r.x - player.x, dz = r.z - player.z, hx = Math.sin(r.ry || 0), hz = Math.cos(r.ry || 0);
        const fwd = dx * hx + dz * hz;                                   // along the bike (a 1.7 m x 0.6 m capsule)
        const ax = dx - hx * Math.max(-0.85, Math.min(0.85, fwd)), az = dz - hz * Math.max(-0.85, Math.min(0.85, fwd));
        const d2 = ax * ax + az * az, R = 0.6;
        if (d2 < R * R && d2 > 1e-6) {
          const d = Math.sqrt(d2), k = (R - d) / d;
          player.x -= ax * k; player.z -= az * k;
          if (r.v > 0.5) r.v = Math.min(r.v, 0.5);
        }
      }
      // cars hitting riders (on the bike or on foot on the road)
      if (r.state === 'ride' || r.state === 'join' || ((r.state === 'chase' || r.state === 'reclaim' || r.state === 'walkoff') && W.isRoad(r.x, r.z))) checkHits(r);
      // traffic brakes for riders ahead of it
      if (obstacles && (r.state === 'ride' || r.state === 'join' || ((r.state === 'chase' || r.state === 'walkoff' || r.state === 'reclaim' || r.state === 'down') && W.isRoad(r.x, r.z)))) {
        r.ob.x = r.x; r.ob.z = r.z; r.ob.r = r.state === 'ride' || r.state === 'join' ? 0.45 : 0.35;
        obstacles.push(r.ob);
      }
      // show / animate
      const gy = ctx.groundY(r.x, r.z);
      const vis = d < SHOW && inView(r.x, gy, r.z);
      r.vis = vis;
      r.h.root.visible = vis;
      r.h.culled = !vis && d < SHOW && !r.h.rag;   // (hidden only because it is off the camera: src/multiplayer/drawn.js bodyShown - online the others draw it)
      r.pose = pose; r.poseV = speed;
      // hidden: not posed, but the body kept where the rider is (the root used to stay where it was last drawn - a rider
      // who rode on out of view and was then seen again had a root metres from where he really was, which the pop-in
      // probe read as him popping up in plain view; the crowd's LOD and anything else reading the root need it right too)
      if (!vis) { if (!r.h.rag) r.h.root.position.set(r.x, gy + (r.state === 'ride' || r.state === 'join' ? SEAT_Y : 0), r.z); continue; }
      drawRider(r, gy, dt, speed, pose);
    }
    // bikes: slide / park timers / culling / placement
    for (let i = bikes.length - 1; i >= 0; i--) {
      const b = bikes[i];
      if (b === player.riding) { b.root.visible = true; continue; }     // main.js places it
      const ridden = b.rider && b.rider.bike === b;
      if (!ridden) slideBike(b, dt);
      if (b.v) { b.wheel = (b.wheel || 0) + Math.abs(b.v) * dt / (wheelRof(b) * (b.s || 1)); if (b.wheel > 100) b.wheel -= Math.PI * 30; }   // (the wheels roll)
      if (b.parked && b.stolen) {
        b.parkT -= dt;
        // (gone once nobody can see it go: src/sight.js - it used to be "or over 60 m off", in plain view)
        if (b.parkT <= 0 && (!b.vis || (dist(b) > 60 && !sight.seen(b.x, null, b.z, { r: 1, far: SHOW })))) { if (b.owner && b.owner.ownBike === b) b.owner.ownBike = null; freeBike(b); continue; }
      }
      // orphans: nobody rides, owns or parked it (a rider freed far away) -> gone once out of sight
      if (!ridden && !b.stolen && !b.parked && (!b.rider || b.rider.gone) && !b.vis) { freeBike(b); continue; }
      const d = dist(b);
      b.vis = d < SHOW && inView(b.x, 0, b.z);
      b.root.visible = b.vis;
      if (b.vis) place(b);
      else b.root.position.set(b.x, ctx.groundY(b.x, b.z), b.z);      // (hidden: kept where it is, as the riders)
    }
  }
  /** a rider shown this frame: on the bike (leaning) or on foot, posed (dt: the time since their last pose) */
  function drawRider(r, gy, dt, speed, pose) {
    {
      // (the bag: on the back of a lime / orange rider all the time - their skinned garment; the yellow box stays on the bike's rack)
      const onBike = r.state === 'ride' || r.state === 'join';
      if (onBike) {
        // seated: on the saddle, hands on the grips, feet on the pedals; stopped, a foot down (src/bikeseat.js), the
        // bike tipped a little onto it
        const b = r.bike, bs = b?.s || 1, sy = SEAT_Y * bs;
        const S = r.seat || (r.seat = seatState(BIKE_FITS.delivery));
        seatOn(r.h, S, bs / (r.h.body.scale.y || 1), r.lean, r.v, dt);   // (joining the lane from the kerb: off from a foot down)
        const lean = S.lean = stopLean(S, r.lean);
        if (b && b.rider === r) b.lean = lean;
        // the bike leans about its tyre contact, the rider's body about their own root (sy up): shift the root
        // with the lean so hands and feet stay on the bars and pedals
        const ox = -Math.sin(lean) * sy;
        r.h.setPos(r.x + Math.cos(r.ry) * ox, gy + sy * Math.cos(lean), r.z - Math.sin(r.ry) * ox, r.ry);
        r.h.update(dt, 0, 'ride');
        if (b && b.rider === r) b.crank = S.posed;                 // (the cranks where the feet were just posed: bikes are placed after)
        r.h.body.rotation.z = lean;
        if (r.blob) { r.blob.position.y = -sy + 0.02; r.blob.scale.set(0.75, 1, 1.9); }
      } else {
        unseat(r.h);
        r.h.setPos(r.x, gy + (r.state === 'fall' ? r.fy : 0), r.z, r.ry);
        r.h.update(dt, speed, pose);
        if (r.state === 'fall' && r.fy > 0.02) { r.h.body.rotation.x = r.tumble; r.h.body.position.y = 0.35; }
        else r.h.body.position.y = 0;
        if (r.blob) { r.blob.position.y = 0.02; r.blob.scale.set(1, 1, 1); }
      }
    }
  }
  /**
   * Once a displayed frame, after the camera moved (main.js presentFrame). update() culls the riders and bikes against
   * the camera as it was before this frame's move, so anyone it left hidden who is in view now - the look-behind key or
   * the camera snapping back behind the car (src/drivecam.js) turns the whole view at once - was a frame late: there
   * the next frame out of nowhere. They're shown now, where they are (posed with no time passing).
   */
  function present() {
    camera.updateMatrixWorld();
    FR.setFromProjectionMatrix(PV.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const r of riders) {
      if (r.vis || r.gone || !r.pose || dist(r) >= SHOW) continue;
      const gy = ctx.groundY(r.x, r.z);
      if (!inView(r.x, gy, r.z)) continue;
      r.vis = true; r.h.root.visible = true;
      drawRider(r, gy, 0, r.poseV || 0, r.pose);
    }
    for (const b of bikes) {
      if (b.vis || b.gone || b === player.riding || dist(b) >= SHOW || !inView(b.x, 0, b.z)) continue;
      b.vis = true; b.root.visible = true; place(b);
    }
  }
  function reclaim(r, b) {
    b.stolen = false; b.parked = false; b.parkT = 0; b.fallen = false; b.vx = b.vz = b.spin = 0;
    b.rider = r; b.owner = r; r.bike = b; r.ownBike = null;
    r.x = b.x; r.z = b.z; r.ry = b.ry; r.v = 0; r.lean = 0;
    stats.reclaimed++;
    if (r.afterLine) { say(r, r.afterLine); r.afterLine = null; } else say(r, 'reclaim', 2.4);
    startJoin(r);
  }

  // initial riders
  for (let k = 0; k < TARGET; k++) spawnRider();

  // debug: a rider on the nearest kerb lane just ahead of the player, riding towards / past them
  function debugSpawnNear(ahead = 25) {
    const r = newRider(); if (!r) return null;
    const b = addBike(r.li); r.bike = b; b.rider = r; b.owner = r; fitBike(b, r);
    const lp = RN.nearestLanePoint(player.x, player.z, 80, {}, e => okEdge(e) && e.lane === 0);
    if (!lp) { freeRider(r); freeBike(b); return null; }
    const e = lp.edge, s = Math.max(0, lp.s - ahead);
    putOnEdge(r, e, s, kerbOf(e)); r.v = r.cruise * 0.8; syncBike(r);
    return r;
  }
  return {
    /** a rocket: this rider's bike is gone (a fire where it was: src/rpg/blowup.js); they get up and walk off */
    blowBike(r) { const b = r.ownBike || r.bike; if (b) { if (r.ownBike === b) r.ownBike = null; if (r.bike === b) r.bike = null; if (!b.gone) freeBike(b); } },
    /** a bike no one is on (parked, stolen and left, or just got off) -> gone */
    blowParked(b) { if (!b.gone && b !== player.riding) { if (b.rider && b.rider.bike === b) b.rider.bike = null; if (b.rider && b.rider.ownBike === b) b.rider.ownBike = null; freeBike(b); } },
    riders, bikes, stats, throwRider, update, present, interact, prompt, hud, zone, wet, place, dismount, openBag, mount,
    debugSpawnNear, steal, adoptKidBike, drive: ebikeDrive, warm, seat,
    get count() { return riders.filter(r => r.state === 'ride' || r.state === 'join').length; },
  };
}
