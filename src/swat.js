// Four and five stars: the Queensland Police Service throws everything at you. (1-2 stars: QPS hands only, 3: QPS
// Glocks drawn; both in src/crime.js.)
//   4 stars: SERT. 5 stars: SERT + POLAIR 2 with a marksman in the open door.
//   POLAIR 2 (Bell 429) arrives from the north-west within ~10 s and drops into an 85 m attack orbit at 75-160 m AGL
//     (clockwise, a guidance vector field, so it rolls onto the circle tangentially). A SERT marksman sits in the open
//     right-hand cabin door, feet on the skid, leaning out over his carbine to track you, and fires 3-5 round bursts
//     from its muzzle after a PA warning (the shared hit model: spread, a damage budget, dangerous but survivable).
//     Searchlight + soft beam at night, a pulsing "spotted" ring by day, loud rotor slap (distance, air
//     absorption, doppler, pan). While it can see you the wanted level cannot decay; awnings on the footpath,
//     the Queen St Mall, elevated decks (Riverside Expressway) and bridge undersides break its line of sight.
//   SERT (Special Emergency Response Team) roll in 1-2 black Lenco BearCats, block you, and 4-6 operators
//     deploy on the cold side of the truck, bound between covered positions, shout QPS-style commands,
//     telegraph with an aim laser, then fire controlled 2-3 round bursts (hitscan, line of sight, tracers,
//     muzzle flash, sparks/dust, synthesized report + echo). Fair: range / movement / vehicle accuracy falloff
//     and a squad-wide damage budget so a burst can always be escaped. In a car the rounds hit the car
//     (smoke -> fire -> dead engine, bail out). Punch them (4 hits each). On foot, close in or stand still and
//     they put you on the deck (bust), unless you fight or dodge out of the grab.
//   Break line of sight for 15 s: at 5 stars with the chopper and the SERT -> 4 stars, POLAIR returns to Archerfield
//     (SERT stay); at 4 stars with the SERT -> 3 stars and the BearCats drive off. Dropping below a level for any
//     reason: the same withdrawal. The SERT go looking where POLAIR / SERT / QPS last saw you: crime.js's shared police
//     contact (sightings, close hearing, 000 reports), which POLAIR and SERT sightings feed through crime.spotted.
// Wiring: SWAT_PATCH.md. Works without assets/polair.glb, the SERT_* rig parts and sert_bearcat (procedural stand-ins).
import * as THREE from '../vendor/three/three.module.js';
import { Human as DefaultHuman, LOD } from './people.js';
import { A as ASSETS, makeVehicleFromAsset, markShared } from './assets.js';
import { CAR_PROFILE, driveVehicle, inVehicleBox } from './busjack.js';
import { driverLights } from './vehicle-light-state.js';
const SERT_LIGHTS = Object.freeze({ who: 'sert' });   // (driverLights options: one object, no garbage per frame)
import { registerVehicle } from './vehicle-lights.js';
import { sweptContact, boxContact, footprintInto } from './vehicle-contact.js';
import { makePolair, makeBearcat, carbineModel, canonicalizeCarbine, sertKit, camoBody, camoMaterial, armRig, solveArm, findBone, COL,
  rotateBoneWorld, heliDoorGeometry, qpsMaterial } from './swat_models.js';
import { createParticles, createBeams, createSearchlight, createSwatAudio } from './swat_fx.js';
import { Ragdolls } from './ragdoll.js';
import { GETUP } from './combat.js';
import { fxLight, fxLightsShow, fxLightsShown, fxLightsAllowed, fxLightStats } from './fxlights.js';
import { sight, SIGHT as VIEW } from './sight.js';   // (what the player can see: BearCats and operators come and go out of it)
import { varyText } from './variety.js';   // (the repeated radio / PA lines: their recorded versions)
import { chaserGroup, putChaser } from './sim/chasers.js';   // (the foot chase: the officers and the lads part from the SERT before they touch)

// ------------------------------------------------------------------ tuning (research-backed where it can be)
export const POLAIR = Object.freeze({
  callsign: 'POLAIR 2',
  orbitR: 140,                 // m: 55 kn at ~30 deg bank -> v^2 / (g tan 30) = 117-169 m (the search orbit geometry;
  orbitV: 28,                  // m/s (55 kn)                   at five stars it flies the attack orbit below instead)
  altMin: 250, altMax: 340,    // m AGL: 800-1,100 ft search orbit; kept 45 m over the local towers (arrival and climb-out
  clearance: 45,               //   heights too)
  attackR: 85,                 // m: five stars, the door gunner's orbit (tighter: the bank is capped at maxBank)
  attackAlt: Object.freeze([75, 160]), attackClearance: 30,   // m AGL, 30 m over the towers within 120 m
  cruise: 72,                  // m/s (140 kn; Bell 429 cruise ~150 kn)
  decel: 4.5,                  // m/s^2 planned deceleration into the orbit (a firm flare)
  converge: 2.5,               // guidance-field gain: settles onto the circle with a ~R / (2.5 v) = 2 s time constant
  accelMax: 10,                // m/s^2 horizontal (a 45 deg bank's worth; the orbit needs ~5.6)
  spawnDist: 680,              // m: ~9.5 s out
  arrive: Object.freeze([-Math.SQRT1_2, -Math.SQRT1_2]),   // comes in from the north-west (x east, z south)
  home: Object.freeze([-0.13, 0.99]),                       // leaves for Archerfield (11.4 km, bearing ~188 deg)
  rotorRad: 395 / 60 * Math.PI * 2,                         // 395 rpm main rotor
  tailRad: 2400 / 60 * Math.PI * 2,                         // tail rotor (estimate)
  beamHalf: 0.058,             // rad (~3.3 deg half angle; A800 4-13.3 deg full beam)
  maxBank: 0.6, seeRange: 950,
});
export const SERT = Object.freeze({
  delay: Object.freeze([8, 12]),    // s from 5 stars to the first BearCat on the road
  secondTruck: 0.6,                 // chance of a second BearCat
  crew: Object.freeze([4, 2]),      // operators per truck -> 4-6 on scene
  truckMaxV: 22,                    // m/s (~80 km/h in the CBD)
  standoff: Object.freeze([13, 22]),
  telegraph: 1.1, reacquire: 0.55,  // s of visible aiming before the first / next burst
  burst: Object.freeze([2, 3]), rof: 0.11, cool: Object.freeze([1.0, 1.8]), gap: Object.freeze([0.5, 0.9]),
  range: 75, hp: 4,
  dmg: Object.freeze([6, 9]), carDmg: Object.freeze([3, 6]),
  budgetRate: 9, budgetCap: 14,     // the whole squad takes at most 9 hp/s off you on foot (14 in one go): a burst can be escaped
  fireSlots: 2,                     // operators allowed in a burst at the same time
  hideTime: 15,                     // s out of sight of POLAIR and the SERT to drop to 4 stars
  arrestDist: 1.35, closeArrest: 6, grab: 0.5,
});
export const BEARCAT_PROFILE = Object.freeze({
  ...CAR_PROFILE, kind: 'armoured',
  maxV: 25, maxReverse: 5, accel: 3.6, accelCurve: 1.6, reverseBrake: 7, brake: 9, brakeRamp: 0,
  reverseAccel: 2.4, coast: 1.2, handbrake: 6, handbrakeGrip: 1.2,
  wheelbase: 3.33, maxSteer: 0.55, steerFade: 0.3, steerFadeV: 45, steerRate: 3.6,
  rollMode: 'physical', roll: 0.01, maxRoll: 0.05, rollRate: 3, pitch: 0.004, maxPitch: 0.03,
  bounce: 0.05, crashV: 5, probes: Object.freeze([-0.4, -0.2, 0, 0.2, 0.4]), mass: 9.5, hitKeep: 0.95,
});

// ------------------------------------------------------------------ lines (subtitles; tools/voices/lines_swat.json mirrors this)
// Wording: "drop the knife" and "doesn't have to be this way" are on the record (AAP 2026 / Guardian 2024); the
// rest is typical Australian police phrasing, not an official QPS script. Radio terms (POI, white/black side)
// follow the 2022 POLAIR audio.
export const LINES = [
  { id: 'sert_dont_move', role: 'sert', who: 'QPS SERT', text: "Police! Don't move!", tags: '[shouting] [commanding]' },
  { id: 'sert_hands', role: 'sert', who: 'QPS SERT', text: 'Show me your hands!', tags: '[shouting]' },
  { id: 'sert_ground', role: 'sert', who: 'QPS SERT', text: 'Get down on the ground, now!', tags: '[shouting] [urgent]' },
  { id: 'sert_stay_down', role: 'sert', who: 'QPS SERT', text: 'Stay down! Stay down!', tags: '[shouting]' },
  { id: 'sert_drop_it', role: 'sert', who: 'QPS SERT', text: 'Drop the weapon! Drop it!', tags: '[shouting] [urgent]' },
  { id: 'sert_driver', role: 'sert', who: 'QPS SERT', text: 'Driver! Hands out the window, now!', tags: '[shouting] [commanding]' },
  { id: 'sert_engine', role: 'sert', who: 'QPS SERT', text: 'Turn the engine off! Do it now!', tags: '[shouting]' },
  { id: 'sert_moving', role: 'sert', who: 'QPS SERT', text: 'Moving!', tags: '[short] [loud]' },
  { id: 'sert_covering', role: 'sert', who: 'QPS SERT', text: 'Covering!', tags: '[short] [loud]' },
  { id: 'sert_fighting', role: 'sert', who: 'QPS SERT', text: "He's fighting! Take him down!", tags: '[shouting] [strained]' },
  { id: 'sert_stop_police', role: 'sert', who: 'QPS SERT', text: 'Stop! Police! Stop right there!', tags: '[shouting] [running]' },
  { id: 'polair_stop_vehicle', role: 'polair_pa', who: 'POLAIR', text: 'Stop the vehicle and get out with your hands up!', tags: '[loudspeaker] [firm]' },
  { id: 'polair_foot', role: 'polair_pa', who: 'POLAIR', text: 'Police helicopter. Stop where you are and get down on the ground!', tags: '[loudspeaker] [firm]' },
  { id: 'polair_see_you', role: 'polair_pa', who: 'POLAIR', text: 'We can see you. There is nowhere to go.', tags: '[loudspeaker] [calm]' },
  { id: 'polair_gunner', role: 'polair_pa', who: 'POLAIR', text: 'Armed offender! Gunner, you are cleared to fire!', tags: '[loudspeaker] [urgent]' },   // the door gunner's warning
  { id: 'neg_hands_up', role: 'negotiator', who: 'BearCat PA', text: 'This is the Queensland Police Service. Come out with your hands up.', tags: '[loudspeaker] [calm] [steady]' },
  { id: 'neg_this_way', role: 'negotiator', who: 'BearCat PA', text: "It doesn't have to be this way, mate. Show us your hands.", tags: '[loudspeaker] [calm]' },
  { id: 'radio_sert_up', role: 'radio', who: 'Police radio', text: 'All units, SERT activated. POLAIR 2 is overhead the city.', tags: '[radio] [clipped]' },
  { id: 'radio_eyes_vehicle', role: 'radio', who: 'Police radio', text: 'POLAIR 2, eyes on the vehicle. Ground units hold back, POLAIR has it.', tags: '[radio] [clipped]' },
  { id: 'radio_eyes_foot', role: 'radio', who: 'Police radio', text: "POLAIR 2, eyes on POI 1. He's on foot.", tags: '[radio] [clipped]' },
  { id: 'radio_bearcat', role: 'radio', who: 'Police radio', text: 'BearCat on scene. SERT deploying.', tags: '[radio] [clipped]' },
  { id: 'radio_lost', role: 'radio', who: 'Police radio', text: 'POLAIR 2, we have lost visual on the POI. Ground units, set up a perimeter.', tags: '[radio] [clipped] [frustrated]' },
  { id: 'radio_stand_down', role: 'radio', who: 'Police radio', text: 'All units, SERT stand down. POLAIR 2 returning to Archerfield.', tags: '[radio] [clipped]' },
  // the ladder split SERT (4 stars) from POLAIR (5 stars)
  { id: 'radio_sert_only', role: 'radio', who: 'Police radio', text: 'All units, SERT activated. BearCat en route to the POI.', tags: '[radio] [clipped]' },
  { id: 'radio_polair_up', role: 'radio', who: 'Police radio', text: 'POLAIR 2 is overhead the city with a SERT marksman on board.', tags: '[radio] [clipped]' },
  { id: 'radio_sert_lost', role: 'radio', who: 'Police radio', text: 'SERT have lost the POI. All units, SERT stand down.', tags: '[radio] [clipped] [frustrated]' },
  { id: 'radio_sert_down', role: 'radio', who: 'Police radio', text: 'All units, SERT stand down.', tags: '[radio] [clipped]' },
  { id: 'radio_polair_home', role: 'radio', who: 'Police radio', text: 'POLAIR 2 returning to Archerfield.', tags: '[radio] [clipped]' },
];
export const LINE_ROLES = {
  sert: { desc: 'QPS SERT operator: loud, clipped command voice, broad Queensland accent, slightly muffled by a balaclava', gender: 'male' },
  polair_pa: { desc: 'QPS POLAIR tactical flight officer on the helicopter loudspeaker: flat, firm, heavily amplified', gender: 'male' },
  negotiator: { desc: 'QPS negotiator on the BearCat loudspeaker: calm, steady, firm, Queensland accent', gender: 'male' },
  radio: { desc: 'police radio dispatcher, broad Aussie, clipped', gender: 'female' },
};
const L = Object.fromEntries(LINES.map(l => [l.id, `${l.who}: "${l.text}"`]));
const SAY = Object.freeze({   // pre-built choices (no array literal per call)
  arrest: ['sert_ground', 'sert_hands', 'sert_dont_move'], carStop: ['sert_driver', 'sert_engine'],
  footStop: ['sert_dont_move', 'sert_hands', 'sert_stop_police', 'sert_drop_it'], pa: ['polair_see_you', 'polair_foot'], neg: ['neg_this_way', 'neg_hands_up'],
});

// ------------------------------------------------------------------ helpers
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrap = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
// Math.hypot is a builtin call that returns a boxed double; sqrt inlines (these run every frame for every operator)
const hyp = (x, z) => Math.sqrt(x * x + z * z);
const hyp3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
// Chance that one round hits. d = range (m).
export function hitChance(d, st) {
  if (st.driving) {
    let p = 0.78 - Math.max(0, d - 12) * 0.009;
    if (st.carSpeed > 8) p *= 0.6;
    if (st.carSpeed > 16) p *= 0.75;
    return clamp(p, 0.1, 0.8);
  }
  let p = 0.5 * Math.max(0.18, 1 - Math.max(0, d - 8) / 55);
  if (st.speed > 5) p *= 0.5; else if (st.speed > 2) p *= 0.72;
  if (st.dodging) p *= 0.25;
  return clamp(p, 0.03, 0.55);
}
// Lyapunov guidance vector field (Lawrence et al. 2008, with a convergence gain): from any point it converges onto
// the CLOCKWISE circle of radius R around (cx, cz) (map view, north up: target on the right), arriving tangentially.
// |out| = the scheduled speed: cruise far out, slowing at POLAIR.decel to the orbit speed on the circle. Returns r.
export function orbitField(px, pz, cx, cz, R, out) {
  const dx = px - cx, dz = pz - cz, r = hyp(dx, dz) + 1e-6;
  const V = POLAIR.orbitV + Math.min(POLAIR.cruise - POLAIR.orbitV, Math.sqrt(2 * POLAIR.decel * Math.max(0, r - R - 10)));
  const a = POLAIR.converge * (r * r - R * R), b = 2 * r * R, k = V / (r * hyp(a, b));
  out.x = k * (-a * dx - b * dz);          // radial part pulls onto the circle, (-dz, dx) runs clockwise round it
  out.z = k * (-a * dz + b * dx);
  return r;
}
const ACCESSORIES = ['Hair_Short', 'Hair_Long', 'Hair_Bun', 'Hair_Messy', 'HairF_Short', 'HairF_Long', 'HairF_Bun', 'HairF_Messy',
  'Beard', 'Hood', 'Cap', 'Backpack', 'Guitar', 'Bottle'];
const PART = { Skin: 0, Shirt: 1, Sleeves: 2, Pants: 3, Lower: 4, Shoes: 5 };
// SERT_* rig parts (tools/make_human.py) shown per look. Both looks are photographed on SERT, often mixed in a team.
const KIT_SHOW = {
  multicam: ['SERT_Balaclava', 'SERT_Helmet', 'SERT_NVGMount', 'SERT_Glasses', 'SERT_Vest', 'SERT_Belt', 'SERT_Holster', 'SERT_KneePads', 'SERT_Gloves', 'SERT_ChestPatchTan', 'SERT_ShoulderPatchSub'],
  dark: ['SERT_Balaclava', 'SERT_Helmet', 'SERT_Goggles', 'SERT_HelmetBadge', 'SERT_Vest', 'SERT_Belt', 'SERT_Holster', 'SERT_KneePads', 'SERT_Gloves', 'SERT_ChestPatchBlack', 'SERT_ShoulderPatch'],
  mixed: ['SERT_Balaclava', 'SERT_Helmet', 'SERT_NVGMount', 'SERT_Glasses', 'SERT_Vest', 'SERT_Belt', 'SERT_Holster', 'SERT_KneePads', 'SERT_Gloves', 'SERT_ChestPatchBlack', 'SERT_ShoulderPatchSub'],
};
// per-material colours (research hex); 'camo' = MultiCam shader, 'clear' = clear goggle lens
const KIT_COL = {
  multicam: { SERT_Cover: 'camo', SERT_Hard: 0x17181a, SERT_Carrier: COL.coyote, SERT_Pouch: 0x7a5b39, SERT_Glove: COL.coyote, SERT_Pad: COL.kneeTan,
    SERT_Lens: 0x1e2226, SERT_Holster: COL.tan, SERT_Belt: COL.coyote },
  dark: { SERT_Cover: COL.helmetBlack, SERT_Hard: 0x17181a, SERT_Carrier: COL.black, SERT_Pouch: COL.black, SERT_Glove: COL.black, SERT_Pad: COL.black,
    SERT_Lens: 'clear', SERT_Holster: COL.black, SERT_Belt: COL.black },
  mixed: { SERT_Cover: 'camo', SERT_Hard: 0x17181a, SERT_Carrier: COL.black, SERT_Pouch: COL.black, SERT_Glove: COL.black, SERT_Pad: COL.black,
    SERT_Lens: 0x1e2226, SERT_Holster: COL.black, SERT_Belt: COL.black },
};
const kitMatCache = new Map();
function kitMat(src, key) {
  const k = src.name + '|' + key;
  let m = kitMatCache.get(k);
  if (!m) {
    if (key === 'camo') m = camoMaterial(src);
    else if (key === 'clear') { m = src.clone(); m.color?.set(0xd8e2e8); m.transparent = true; m.opacity = 0.3; m.depthWrite = false; if ('roughness' in m) m.roughness = 0.05; }
    else { m = src.clone(); m.map = null; m.color?.set(key); }
    kitMatCache.set(k, m);
  }
  return m;
}
const RIFLE_CLIPS = ['RifleIdle', 'Aim', 'AimWalk', 'RifleRun'];
const gripChecked = new WeakMap();    // clip object -> the carbine grip from human.glb puts the bore forward in 'Aim'

const UNDER_BRIDGE = new Set([3, 4, 5, 9, 11, 13]);

// ------------------------------------------------------------------ manager
// ctx: { scene, camera, player, world {col, W, RN}, sfx, subtitle, toast, cam, hurtPlayer, crime (getter),
//        radio?, Human?, makeVehicleMesh?, night?() 0..1, routeTo?(fx,fz,tx,tz) -> [[x,z]...], traffic? (getter),
//        renderer? (drawing-buffer size + compileAsync), coverAt?(x,z), loadGLB?(url) -> gltf|null, viewport?() -> {w,h},
//        shake?(v), drawTarget?() -> the render target the scene is drawn into now (null: the screen), shadersBusy?() }
export function createSwat(ctx) {
  const { scene, player } = ctx;
  const HumanC = ctx.Human || DefaultHuman;
  const W = () => ctx.world?.W || ctx.W || null;
  const col = () => ctx.world?.col;
  const gy = (x, z) => { const w = W(); return w?.groundY ? w.groundY(x, z) : ctx.groundY ? ctx.groundY(x, z) : 0; };
  const walkable = (x, z) => { const w = W(); return w?.walkable ? w.walkable(x, z) : ctx.walkable ? ctx.walkable(x, z) : true; };
  const night = () => clamp(ctx.night?.() ?? 0, 0, 1);
  const crimeS = () => ctx.crime?.S || null;

  const S = {
    active: false, air: false, t: 0, heli: null, trucks: [], officers: [],   // active: SERT (4+ stars); air: POLAIR 2 (5 stars)
    sertT: -1, trucksQueued: 0, hiddenT: 0, heliSees: false, sertSees: false, sertSeesNow: false, lastSeenX: player.x, lastSeenZ: player.z,
    budget: SERT.budgetCap, carBudget: 30, fireSlots: SERT.fireSlots, burstGap: 0, subT: 0, shoutT: 0, bound: 0, boundT: 3.5,
    engaged: false, deployedOnce: false, cars: new Map(), sirenLevel: 0, flashT: 0, stillT: 0, handsOn: false, handsOnNow: false, arrestNow: false, arrestShout: false,
    lastPX: player.x, lastPZ: player.z, maxH: 120, hgrid: null, lightsReady: false, dtNow: 0, trucksSpawned: 0,
    stats: { shots: 0, hits: 0, carHits: 0, dmg: 0, telegraphMin: Infinity, firstAimMin: Infinity, lastAimStart: 0, busts: 0,
      pHit: 0,                                                        // sum of each round's hit chance (the model, before the budget)
      gunnerShots: 0, gunnerBursts: 0, gunnerWarnT: -1, gunnerFirstT: -1 },   // POLAIR door gunner (S.t of his PA warning / first round)
    lastSeenSeq: -1,                                                  // the crime.js contact last taken as "where to look"
  };
  const fx = { particles: createParticles(scene), beams: createBeams(scene), light: createSearchlight(scene), audio: createSwatAudio(ctx.sfx) };
  let muzzle = null;          // PointLight (<= 2 lights in total with the searchlight)
  // The two lights go into the scene NOW, while the game is being built, and never change visibility after that. three.js
  // keys every lit material's shader on the scene's light count, so the start screen's shader warm-up (main.js
  // warmShaders) has to see them. They used to go in at 2 stars, which is the E press of nearly every carjack or bus
  // hijack (theft takes you straight to 2 stars): every lit material in view (~72 programs) then recompiled on the next
  // frame, a 3-4 s freeze (compileAsync didn't help: the very next render waits for the same programs). At intensity 0
  // they cost ~0.1 ms of GPU a frame (A/B: within noise), the same as they always did once you'd had 2 stars.
  function addLights() {
    if (S.lightsReady) return;
    S.lightsReady = true;
    fx.light.ensureAdded();
    muzzle = new THREE.PointLight(0xffc27a, 0, 16, 2); muzzle.name = 'sert_muzzle_light'; muzzle.castShadow = false;
    scene.add(muzzle);
    fxLight(fx.light.spot); fxLight(muzzle);   // (counted only while one of the effect lights is lit: src/fxlights.js)
  }
  addLights();
  // 2 stars (and SERT / POLAIR coming): fetch assets/polair.glb, so POLAIR arrives as the real model
  function prewarm() {
    addLights();
    if (!polairAsset) loadPolair();
    warmPrograms();
  }
  // The first 4 / 5 stars of a session built the SERT's and POLAIR's shader programs on the frame they were first drawn
  // - the POLAIR livery, the SERT body (MultiCam / navy), the face cover / helmet's MultiCam, the goggle lens, the tan
  // carbine, the ground ring: 0.5-1.1 s frames on a phone-emulated page (tools/perf/phone_run.mjs waterchase / police4,
  // 2026-10-17; the phones' start-up warm-up compiles only what is in the scene, src/main.js warmShaders LITE). Now, from
  // 2 stars (prewarm: 4 stars is always a few steps away), on idle time: one stand-in of each look - the POLAIR model,
  // SERT operators in each kit (dark with goggles / goggles up, MultiCam with glasses and a tan carbine, MultiCam with a
  // coyote carrier), the door gunner's door, the searchlight beam / ring, particles and tracers - compiled one drawable a
  // slice with renderer.compileAsync against the live scene's lights (KHR_parallel_shader_compile: the driver builds
  // them off the main thread), their programs finished one a slice, each stand-in drawn once into one pixel, then the
  // operators let go. Only the programs stay (each stand-in's own body material is kept, undisposed, or three.js would
  // release its program with it - a material object each) - plus what their first draw put on the GPU early: the
  // POLAIR textures and the SERT kit's shared geometry, which the first 4 stars would upload anyway.
  // (?swatwarm=0 switches it off, for A/B.)
  const warm = { state: 0, ms: 0, slices: 0, objects: 0, programs: 0, built: 0, finished: 0, textures: 0, draws: 0, keep: [], inflight: false };   // state 0 not yet, 1 running, 2 done; ms: main-thread time; inflight: a build in the GPU process
  async function warmPrograms() {
    const R = ctx.renderer, cam = ctx.camera;
    if (warm.state || !R?.compileAsync || !R.info?.programs || !cam || typeof window === 'undefined') return;
    if (/[?&]swatwarm=0\b/.test(window.location?.search || '')) return;   // (?swatwarm=0: off, for A/B - tools/perf/phone_run.mjs)
    warm.state = 1;
    const idle1 = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 400 }) : setTimeout(r, 40)));
    // (and not while src/shaderwatch.js has programs of its own in the GPU process: finishing one queued behind another's
    //  build waits for both - a 2-3 s main-thread stall on a desktop page when the two overlapped; up to 20 s, then on)
    const idle = async () => { const t0 = performance.now(); do await idle1(); while (ctx.shadersBusy?.() && performance.now() - t0 < 20000); };
    const list = [], used = new Set();   // used: the programs the stand-ins draw with (new, or built at loading and never finished)
    const holder = { traverse(f) { for (let i = 0; i < list.length; i++) f(list[i]); }, traverseVisible() {} };
    const variants = new Set();
    // one drawable at a time (one new program at most each): the driver's part of a program build blocked a frame for
    // 200-300 ms when a whole operator's set was built at once
    const compile = async (...objs) => {
      const each = [];
      for (const root of objs) root?.traverse(o => {
        if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite) || !o.material) return;
        const m = o.material, k = (Array.isArray(m) ? m.map(x => x.uuid).join() : m.uuid) + (o.isSkinnedMesh ? 's' : '') + (o.isInstancedMesh ? 'i' : '');
        if (!variants.has(k)) { variants.add(k); each.push(o); }
      });
      for (const o of each) {
        await idle();
        list.length = 0; list.push(o);
        const t = performance.now(), n0 = R.info.programs.length;
        const mats = Array.isArray(o.material) ? o.material : [o.material], rt = R.getRenderTarget(), ps = [];
        // the lighting set-up in use now, and - where the effect lights can be counted (not on Lite: src/fxlights.js)
        // - the other one too: a SERT muzzle flash or the POLAIR searchlight switches every lit material to it
        for (const other of fxLightsAllowed() ? [false, true] : [false]) {
          const was = fxLightsShown();
          if (other) { fxLightsShow(!was); fxLightStats.switches--; }
          try { R.setRenderTarget(ctx.drawTarget?.() ?? null); ps.push(R.compileAsync(holder, cam, scene)); }   // (the target the scene is drawn into now: night glow's or the screen)
          catch { /* a stand-in that can't compile: drawn (and built) as before */ }
          finally { R.setRenderTarget(rt); if (other) { fxLightsShow(was); fxLightStats.switches--; } }
          for (const m of mats) { const q = R.properties.get(m)?.currentProgram; if (q) used.add(q); }
        }
        warm.ms += performance.now() - t; warm.slices++; warm.objects++; list.length = 0;
        warm.built += R.info.programs.length - n0;
        warm.inflight = true;
        try { for (const p of ps) await p.catch(() => {}); } finally { warm.inflight = false; }
      }
    };
    // one stand-in drawn into the bottom-left pixel right after a frame the game drew (requestAnimationFrame runs the game's
    // loop first): on its own layer, the camera and the lights given that layer too (the same lights, so the same
    // programs), culling off, no clear, no shadow pass; everything put back before the next frame
    const drawnKinds = new Set();   // (one mesh per material and kind is enough for the driver's pipeline: ~40 draws, not ~130)
    const drawOnce = (root, per = 1) => new Promise(done => {
      const meshes = []; root.traverse(o => {
        if (!(o.isMesh || o.isPoints) || !o.material || !o.visible) return;
        const m = o.material, k = (Array.isArray(m) ? m.map(x => x.uuid).join() : m.uuid) + (o.isSkinnedMesh ? 's' : '');
        if (!drawnKinds.has(k)) { drawnKinds.add(k); meshes.push(o); }
      });
      const sceneLights = []; scene.traverse(o => { if (o.isLight) sceneLights.push(o); });   // (all of them, shown or not: the same count as the game's frame)
      const tmp = new THREE.Group(); tmp.name = 'swat_warm_draw';
      let i = 0, seen = R.info.render.frame;
      warm.inflight = true;   // (src/shaderwatch.js holds off meanwhile: its finishing would wait on these draws' GPU work)
      const step = () => {
        if (!warm.state || !scene || i >= meshes.length || S.heli?.inner === root) { warm.inflight = false; done(); return; }   // (POLAIR up meanwhile: drawn for real)
        if (R.info.render.frame === seen || document.hidden || ctx.shadersBusy?.()) { seen = R.info.render.frame; requestAnimationFrame(step); return; }   // (the game skipped this frame / src/shaderwatch.js is building)
        const t = performance.now(), chunk = meshes.slice(i, i + per); i += per;
        const saved = [], lights = [], cm = cam.layers.mask, sc = R.getScissorTest(), ac = R.autoClear, su = R.shadowMap.autoUpdate, rt = R.getRenderTarget();
        const home = root.parent;   // (the POLAIR model's: its glTF scene)
        scene.add(tmp); tmp.add(root);
        for (const o of chunk) { saved.push([o, o.layers.mask, o.frustumCulled]); o.layers.set(31); o.frustumCulled = false; }
        for (const o of sceneLights) { lights.push([o, o.layers.mask]); o.layers.enable(31); }
        try {
          cam.layers.set(31); R.autoClear = false; R.shadowMap.autoUpdate = false;
          R.setRenderTarget(ctx.drawTarget?.() ?? null);   // (night glow on: into its target, the programs it draws with there)
          R.setScissorTest(true); R.setScissor(0, 0, 1, 1);
          R.render(scene, cam);
        } catch { /* drawn (and set up) on first sight instead */ }
        finally {
          cam.layers.mask = cm; R.setRenderTarget(rt); R.setScissorTest(sc); R.autoClear = ac; R.shadowMap.autoUpdate = su;
          for (const [o, m, f] of saved) { o.layers.mask = m; o.frustumCulled = f; }
          for (const [o, m] of lights) o.layers.mask = m;
          tmp.remove(root); scene.remove(tmp); if (home) home.add(root);
        }
        warm.draws++; warm.ms += performance.now() - t;
        seen = R.info.render.frame;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const people = [];
    try {
      if (!polairAsset) await loadPolair();
      await compile(polairAsset || makePolair());
      // (and its textures on the GPU now: the livery's first upload was most of a ~160-180 ms GPU frame when POLAIR
      //  first came into view - it is coming within the minute, so the upload only moves earlier, it doesn't add one)
      if (polairAsset && R.initTexture) {
        const tex = new Set();
        polairAsset.traverse(o => { if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) for (const k in m) if (m[k]?.isTexture) tex.add(m[k]); });
        for (const t of tex) { await idle(); try { R.initTexture(t); warm.textures++; } catch { /* uploaded on first draw instead */ } }
      }
      await compile(fx.light.cone, fx.light.ring, fx.particles.points, fx.beams.mesh, new THREE.Mesh(heliDoorGeometry(), qpsMaterial()));
      const LOOKS = [['dark', { sertEyes: 'goggles' }], ['dark', { sertEyes: HAS_GOGGLES_UP() ? 'goggles-up' : 'goggles' }],
        ['multicam', { sertFace: 'camo', sertCarrier: 'multicam', sertEyes: 'glasses', sertCarbine: 'tan' }], ['multicam', { sertFace: COL.olive, sertCarrier: 'coyote', sertEyes: 'none' }]];
      for (const [variant, over] of LOOKS) {
        await idle();
        const t = performance.now();
        const h = new HumanC({ ...sertLook(variant), ...over }, 1, true);   // (as spawnOfficer dresses one)
        people.push(h);
        if (!h.glb?.sertVariant) outfit(h, variant);
        if (!rifleRig(h, variant)) { const g = makeGun(h, variant); if (g) h.body.add(g); }
        warm.ms += performance.now() - t;
        await compile(h.root);
      }
      // finish their programs (three.js reads a program's uniforms on its first draw, and ANGLE completes the program
      // then: 50-200 ms each on a phone-emulated page, even for one compiled at loading) - one a slice, on idle time
      warm.programs = used.size;
      for (const q of used) {
        await idle();
        const t = performance.now();
        try { q.getUniforms(); q.getAttributes(); warm.finished++; } catch { /* lost / gone */ }
        warm.ms += performance.now() - t;
      }

      // then each stand-in drawn once, a mesh a frame, into one pixel: the GPU's own first-draw work (the driver's
      // pipeline for each program and state, the geometry and texture uploads) was the rest of the hitch - 120-220 ms
      // GPU frames when POLAIR and the first operators came into view, after their programs were built
      if (polairAsset && S.heli?.inner !== polairAsset) await drawOnce(polairAsset);   // (not when POLAIR is up already)
      for (const h of people) await drawOnce(h.root);
    } catch (err) { console.warn('SERT / POLAIR shader warm-up', err); }
    finally {
      warm.inflight = false;
      for (const h of people) {
        for (const m of h.glb?.owned?.materials || []) { markShared(m); warm.keep.push(m); }   // (its program stays with it)
        h.dispose?.();
      }
      warm.state = 2;
    }
  }

  // ---------------------------------------------------------------- lines
  // (the most-repeated of these - the SERT / POLAIR radio, POLAIR's PA, "Police! Don't move!" - come round in recorded
  //  versions: src/variety.js varyText picks this time's words; the subtitle path voices them)
  function say(key, secs = 3, force = false, text = null) {
    if (!force && S.subT > 0) return false;
    text ||= L[key] && varyText(L[key]); if (!text) return false;
    ctx.subtitle?.(text, secs);
    S.subT = Math.max(2.6, secs * 0.8);
    return true;
  }
  function radio(key) {
    const text = L[key] && varyText(L[key]); if (!text) return;
    ctx.radio?.scannerEvent?.(text);
    say(key, 4, true, text);
  }
  // tiny timer queue (no setTimeout: it freezes with the game when paused)
  const timers = [];
  function later(fn, sec) { timers.push({ fn, t: sec }); }

  // ---------------------------------------------------------------- world queries
  // tallest building per 50 m cell (for the orbit altitude) + global max (to stop LOS rays early)
  function buildHeightGrid() {
    const c = col(); if (!c) return;
    const G = new Map(); let mx = 20;
    const add = o => {
      if (!(o.h > 3) || o.h > 600) return;
      for (let i = Math.floor(o.x0 / 50); i <= Math.floor(o.x1 / 50); i++) for (let j = Math.floor(o.z0 / 50); j <= Math.floor(o.z1 / 50); j++) {
        const k = i * 100003 + j; if ((G.get(k) || 0) < o.h) G.set(k, o.h);
      }
      if (o.h > mx) mx = o.h;
    };
    for (const b of c.boxes || []) add(b);
    for (const p of c.polys || []) add(p);
    S.hgrid = G; S.maxH = Math.min(420, mx);
  }
  function tallestNear(x, z, r) {
    if (!S.hgrid) return 0;
    let m = 0;
    for (let i = Math.floor((x - r) / 50); i <= Math.floor((x + r) / 50); i++) for (let j = Math.floor((z - r) / 50); j <= Math.floor((z + r) / 50); j++) {
      const h = S.hgrid.get(i * 100003 + j); if (h > m) m = h;
    }
    return m;
  }
  // cover index: elevated decks (Riverside Expressway etc.) and bridge outlines, 25 m cells
  let coverIdx = null;
  function ringsOf(poly) {
    if (!Array.isArray(poly) || !poly.length) return [];
    if (Array.isArray(poly[0]) && Array.isArray(poly[0][0])) return [poly[0]];     // [outer, holes...]
    if (Array.isArray(poly[0]) && typeof poly[0][0] === 'number') return [poly];   // a single ring
    return [];
  }
  function buildCoverIndex() {
    const w = W(); coverIdx = new Map();
    if (!w) return;
    const put = (ring, kind) => {
      if (ring.length < 3) return;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
      const e = { ring, kind, x0, x1, z0, z1 };
      for (let i = Math.floor(x0 / 25); i <= Math.floor(x1 / 25); i++) for (let j = Math.floor(z0 / 25); j <= Math.floor(z1 / 25); j++) {
        const k = i * 100003 + j; let a = coverIdx.get(k); if (!a) coverIdx.set(k, a = []); a.push(e);
      }
    };
    for (const p of w.roadBridges || []) for (const r of ringsOf(p)) put(r, 'deck');
    for (const b of w.bridges || []) for (const r of ringsOf(b.poly || b)) put(r, 'bridge');
  }
  const inRing = (ring, x, z) => {
    let ins = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const zi = ring[i][1], zj = ring[j][1];
      if ((zi > z) !== (zj > z) && x < (ring[j][0] - ring[i][0]) * (z - zi) / (zj - zi) + ring[i][0]) ins = !ins;
    }
    return ins;
  };
  // awning: a building face within reach of a footpath / plaza point
  const AWN = { x: 0, z: 0, hit: false };
  const awnVisit = o => {
    if (AWN.hit || o.t === 1 || !(o.h > 7)) return;
    const x = AWN.x, z = AWN.z, R = 1.9;
    if (o.t === 0) {
      if ((o.x1 - o.x0) * (o.z1 - o.z0) < 30) return;   // parked cars, kiosks, props
      const dx = Math.max(o.x0 - x, 0, x - o.x1), dz = Math.max(o.z0 - z, 0, z - o.z1);
      if (dx * dx + dz * dz < R * R) AWN.hit = true;
      return;
    }
    if (x < o.x0 - R || x > o.x1 + R || z < o.z0 - R || z > o.z1 + R) return;
    for (let e = 0; e < o.n; e++) {
      let t = ((x - o.xs[e]) * o.ex[e] + (z - o.zs[e]) * o.ez[e]) * o.il2[e]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = o.xs[e] + o.ex[e] * t - x, qz = o.zs[e] + o.ez[e] * t - z;
      if (qx * qx + qz * qz < R * R) { AWN.hit = true; return; }
    }
  };
  // 'mall' | 'deck' | 'bridge' | 'awning' | null. Surface codes (src/osm/data.js): 1 water, 2 road, 3 footpath, 4 plaza,
  // 5 grass, 7 bridge deck, 8 busway, 9 sand, 11 path, 12 Queen St Mall, 13 garden. The raster is the ground level: an
  // elevated road deck (the Riverside Expressway) is never walkable, so under its outline you are always beneath it; a
  // river bridge's deck IS the walkable code 7, so only footpaths / riverwalks inside its outline (under an abutment) count.
  function coverAt(x, z) {
    if (ctx.coverAt) return ctx.coverAt(x, z) || null;
    const w = W();
    if (w?.inMall?.(x, z)) return 'mall';
    if (!coverIdx) buildCoverIndex();
    const a = coverIdx.get(Math.floor(x / 25) * 100003 + Math.floor(z / 25));
    if (a) for (let i = 0; i < a.length; i++) {
      const e = a[i];
      if (x < e.x0 || x > e.x1 || z < e.z0 || z > e.z1 || !inRing(e.ring, x, z)) continue;
      const code = w?.surfaceAt ? w.surfaceAt(x, z) : 3;
      if (e.kind === 'deck') { if (code !== 7 && code !== 1) return 'deck'; continue; }   // on a river bridge's own deck: open sky
      if (UNDER_BRIDGE.has(code)) return 'bridge';                                        // the riverwalk under an abutment
    }
    const code = w?.surfaceAt ? w.surfaceAt(x, z) : 3;
    if (code !== 3) return null;                   // shop awnings run along the footpaths (not roads, plazas, parks, paths)
    const c = col(); if (!c) return null;
    AWN.x = x; AWN.z = z; AWN.hit = false;
    c.near(x, z, 2.2, awnVisit);
    return AWN.hit ? 'awning' : null;
  }
  // ground-level line of sight (buildings + BearCat hulls)
  function clearLine(x0, y0, z0, x1, y1, z1, skipTruck = null) {
    const c = col();
    if (c) {
      const d = hyp(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(d / 1.5));
      for (let i = 1; i < n; i++) {
        const t = i / n;
        if (c.pointBlocked(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t)) return false;
      }
    }
    for (let k = 0; k < S.trucks.length; k++) {
      const T = S.trucks[k]; if (T === skipTruck) continue;
      if (Math.min(y0, y1) < 2.6 && segHitsBox(x0, z0, x1, z1, T, 0)) return false;
    }
    return true;
  }
  const CL = { t0: 0, t1: 1 };
  function clipLB(p, q) {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > CL.t1) return false; if (r > CL.t0) CL.t0 = r; } else { if (r < CL.t0) return false; if (r < CL.t1) CL.t1 = r; }
    return true;
  }
  // does segment (x0,z0)-(x1,z1) cross the truck's footprint (Liang-Barsky in truck space)?
  function segHitsBox(x0, z0, x1, z1, T, pad) {
    const s = Math.sin(T.heading), c = Math.cos(T.heading);
    const lz0 = (x0 - T.x) * s + (z0 - T.z) * c, lx0 = (x0 - T.x) * c - (z0 - T.z) * s;
    const lz1 = (x1 - T.x) * s + (z1 - T.z) * c, lx1 = (x1 - T.x) * c - (z1 - T.z) * s;
    const hl = T.len / 2 + pad, hw = T.wid / 2 + pad;
    CL.t0 = 0; CL.t1 = 1;
    return clipLB(-(lx1 - lx0), lx0 + hw) && clipLB(lx1 - lx0, hw - lx0) && clipLB(-(lz1 - lz0), lz0 + hl) && clipLB(lz1 - lz0, hl - lz0);
  }
  // push a circle out of the BearCat footprints. sideways = a moving truck shoves you aside instead of carrying you along.
  function pushOutOfTrucks(p, r, sideways = false) {
    for (let k = 0; k < S.trucks.length; k++) {
      const T = S.trucks[k], s = Math.sin(T.heading), c = Math.cos(T.heading);
      const rx = p.x - T.x, rz = p.z - T.z, lz = rx * s + rz * c, lx = rx * c - rz * s;
      const hl = T.len / 2 + r, hw = T.wid / 2 + r;
      if (Math.abs(lz) >= hl || Math.abs(lx) >= hw) continue;
      const ox = hw - Math.abs(lx), oz = hl - Math.abs(lz);
      if (ox < oz || (sideways && Math.abs(T.v) > 0.5)) { const d = Math.sign(lx || 1) * ox; p.x += c * d; p.z -= s * d; }
      else { const d = Math.sign(lz || 1) * oz; p.x += s * d; p.z += c * d; }
    }
  }
  function playerEye(out) {
    out.x = player.x; out.z = player.z;
    out.y = player.driving ? (Number.isFinite(player.driving.y) ? player.driving.y : gy(player.x, player.z)) + 1.35 : (player.y || gy(player.x, player.z)) + (player.down > 0 ? 0.4 : 1.55);   // (driving.y: up on a deck)
    return out;
  }
  const EYE = { x: 0, y: 0, z: 0 };

  // ---------------------------------------------------------------- POLAIR
  const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _t = new THREE.Vector3();
  const F1 = { x: 0, z: 0 }, F2 = { x: 0, z: 0 };
  let polairAsset = null, polairLoading = null;
  function loadPolair() { return (polairLoading ||= loadPolairNow()); }   // (one load; the shader warm-up waits on it too)
  async function loadPolairNow() {
    try {
      let gltf = null;
      if (ctx.loadGLB) gltf = await ctx.loadGLB('assets/polair.glb');
      else if (typeof window !== 'undefined') {
        const { gltfLoader } = await import('./gltf.js');
        gltf = await new Promise(res => gltfLoader().load('assets/polair.glb', res, undefined, () => res(null)));
      }
      const root = gltf?.scene?.getObjectByName('polair') || null;
      if (root && root.getObjectByName('rotor_main')) {
        root.traverse(o => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
        polairAsset = root;
        if (S.heli?.procedural) swapHeliModel(S.heli, root);
      }
    } catch { /* keep the procedural model */ }
  }
  function attachHeliModel(H, model) {
    H.inner = model; H.inner.rotation.set(0, Math.PI, 0); H.inner.position.set(0, 0, 0);   // model nose -Z -> game heading +Z
    H.group.add(model);
    H.rotorMain = model.getObjectByName('rotor_main'); H.rotorTail = model.getObjectByName('rotor_tail');
    H.searchNode = model.getObjectByName('searchlight'); H.flir = model.getObjectByName('flir');
    H.tailAxis = H.rotorTail?.userData?.spinAxis || 'x';
    H.procedural = !!model.userData.procedural;
  }
  // Another player's POLAIR (online: the wanted player's game relays its heli, NPC kind 'heli' - src/main.js
  // registerOnlineNpcs; src/multiplayer/npcs.js draws it with this). A clone of this screen's model: the geometry and
  // materials are the model's (the GLB once loaded, else one procedural POLAIR made once and kept), nothing of its own
  // to free; its rotors turn as drawn (remoteHeliSpin).
  let heliTemplate = null;
  function remoteHeli() {
    if (!polairAsset) loadPolair();
    const src = polairAsset || (heliTemplate ||= makePolair());
    const group = new THREE.Group(); group.name = 'polair_remote'; group.rotation.order = 'YXZ'; group.userData.drawn = 'polair';
    const inner = src.clone(true); inner.rotation.set(0, Math.PI, 0); inner.position.set(0, 0, 0); group.add(inner);   // (model nose -Z -> game heading +Z, as attachHeliModel)
    group.userData.rotorMain = inner.getObjectByName('rotor_main'); group.userData.rotorTail = inner.getObjectByName('rotor_tail');
    group.userData.tailAxis = group.userData.rotorTail?.userData?.spinAxis || 'x'; group.userData.spin = 0;
    return group;
  }
  function remoteHeliSpin(group, dt) {
    const u = group.userData; u.spin = (u.spin + dt * POLAIR.rotorRad) % (Math.PI * 2); u.tail = ((u.tail || 0) + dt * POLAIR.tailRad) % (Math.PI * 2);
    if (u.rotorMain) u.rotorMain.rotation.y = u.spin;
    if (u.rotorTail) u.rotorTail.rotation[u.tailAxis === 'z' ? 'z' : u.tailAxis === 'y' ? 'y' : 'x'] = u.tail;
  }
  function swapHeliModel(H, model) { if (H.inner) H.group.remove(H.inner); attachHeliModel(H, model); }
  function spawnHeli() {
    const group = new THREE.Group(); group.name = 'polair_heli'; group.rotation.order = 'YXZ'; group.userData.drawn = 'polair';   // (drawn: src/multiplayer/drawn.js modelOf - the online contract's check)
    const H = { group, state: 'arrive', x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, az: 0, heading: 0, bank: 0, pitch: 0, r: 0,
      cx: player.x, cz: player.z, cvx: 0, cvz: 0, alt: POLAIR.altMin, altT: 0, los: false, losT: 99, losCheck: 0, seenOnce: false, paT: 8,
      rotorA: 0, tailA: 0, fade: 0, searchT: 0, beamX: player.x, beamZ: player.z, procedural: true, t: 0,
      // the door gunner's state, declared here rather than added later: every heli keeps one hidden class, so updateHeli
      // stays monomorphic (lazily added fields left it boxing ~1.6 KB of doubles a frame after a few pursuits)
      gunT: 3, gunWarned: false, gunBurst: 0, gunner: undefined,
      inner: null, rotorMain: null, rotorTail: null, searchNode: null, flir: null, tailAxis: 'x' };
    attachHeliModel(H, polairAsset || makePolair());
    let a = POLAIR.arrive;
    const alt = POLAIR.altMin + 40;
    // from the north-west - unless that bit of sky is in view (src/sight.js: ~700 m off it is a dot on a phone, a blip
    // on a desktop's clearer air): then the nearest bearing round from it that is out of the camera's view
    if (sight.ready) {
      const a0 = Math.atan2(a[1], a[0]), y = gy(player.x, player.z) + alt;
      for (let k = 0; k < 12; k++) {
        const ang = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 6, cx = Math.cos(ang), cz = Math.sin(ang);
        if (!sight.inView(player.x + cx * POLAIR.spawnDist, y, player.z + cz * POLAIR.spawnDist, 10, VIEW.margin)) { a = [cx, cz]; break; }
      }
    }
    H.x = player.x + a[0] * POLAIR.spawnDist; H.z = player.z + a[1] * POLAIR.spawnDist; H.y = gy(player.x, player.z) + alt;
    const d = hyp(player.x - H.x, player.z - H.z) || 1;
    H.vx = (player.x - H.x) / d * POLAIR.cruise; H.vz = (player.z - H.z) / d * POLAIR.cruise;
    H.heading = Math.atan2(H.vx, H.vz);
    scene.add(group);
    S.heli = H;
    if (!polairAsset) loadPolair();
    return H;
  }
  function heliSeesPlayer(H) {
    playerEye(EYE);
    const dx = H.x - EYE.x, dy = H.y - EYE.y, dz = H.z - EYE.z, horiz = hyp(dx, dz), Ld = hyp(horiz, dy);
    if (Ld > POLAIR.seeRange) return false;
    const elev = Math.atan2(dy, horiz);
    if (elev > 0.3 && coverAt(EYE.x, EYE.z)) return false;
    const c = col(); if (!c) return true;
    const n = Math.max(1, Math.ceil(Ld / 2.5));
    for (let i = 1; i < n; i++) {
      const t = i / n, y = EYE.y + dy * t;
      if (y > S.maxH + 1) break;
      if (c.pointBlocked(EYE.x + dx * t, y, EYE.z + dz * t)) return false;
    }
    return true;
  }
  function updateHeli(H, dt) {
    H.t += dt;
    // --- orbit centre: the player while seen (leading a car), else the last known position
    const seen = H.losT < 3;
    let tx = seen ? player.x : S.lastSeenX, tz = seen ? player.z : S.lastSeenZ;
    if (seen && player.driving) { tx += Math.sin(player.heading) * player.driving.v * 1.6; tz += Math.cos(player.heading) * player.driving.v * 1.6; }
    const pcx = H.cx, pcz = H.cz, kc = Math.min(1, dt * 0.9);
    H.cx += (tx - H.cx) * kc; H.cz += (tz - H.cz) * kc;
    const inv = 1 / Math.max(1e-3, dt);
    H.cvx += ((H.cx - pcx) * inv - H.cvx) * Math.min(1, dt * 4); H.cvz += ((H.cz - pcz) * inv - H.cvz) * Math.min(1, dt * 4);
    // --- altitude: 45 m over the tallest tower within 250 m of the orbit, 250-340 m AGL
    // at five stars (S.air) it drops into a low attack orbit so the door gunner can shoot: 30 m over the local
    // towers, 75-160 m AGL, 85 m radius (POLAIR.attack*). Otherwise the normal 250-340 m search orbit.
    const gun = S.air && H.state !== 'leave';
    H.altT -= dt;
    if (H.altT <= 0) {
      H.altT = 2;
      H.alt = gun ? clamp(tallestNear(H.cx, H.cz, 120) + POLAIR.attackClearance, POLAIR.attackAlt[0], POLAIR.attackAlt[1])
        : clamp(Math.max(POLAIR.altMin, tallestNear(H.cx, H.cz, 250) + POLAIR.clearance), POLAIR.altMin, POLAIR.altMax);
    }
    const ground = gy(H.cx, H.cz);
    let dvx, dvz, ffx = 0, ffz = 0, altT = ground + H.alt;
    const R = gun ? POLAIR.attackR : POLAIR.orbitR;
    if (H.state === 'leave') { // back to Archerfield, climbing out
      dvx = POLAIR.home[0] * POLAIR.cruise; dvz = POLAIR.home[1] * POLAIR.cruise; altT = ground + POLAIR.altMax + 60;
    } else {
      // guidance field + the drift of the centre; feed-forward = the field's change along the current velocity
      H.r = orbitField(H.x, H.z, H.cx, H.cz, R, F1);
      const e = 0.05;
      orbitField(H.x + H.vx * e, H.z + H.vz * e, H.cx, H.cz, R, F2);
      ffx = (F2.x - F1.x) / e; ffz = (F2.z - F1.z) / e;
      dvx = F1.x + H.cvx; dvz = F1.z + H.cvz;
      if (H.state === 'arrive' && Math.abs(H.r - R) < 25) H.state = 'orbit';
    }
    // --- velocity controller (limited horizontal accel), vertical separately
    let ax = (dvx - H.vx) * 1.2 + ffx, az = (dvz - H.vz) * 1.2 + ffz;
    const am = hyp(ax, az);
    if (am > POLAIR.accelMax) { ax *= POLAIR.accelMax / am; az *= POLAIR.accelMax / am; }
    H.ax = ax; H.az = az;
    H.vx += ax * dt; H.vz += az * dt;
    const vyT = clamp((altT - H.y) * 0.35, gun ? -12 : -6, 6);   // drops faster into the attack orbit
    H.vy += (vyT - H.vy) * Math.min(1, dt * 1.5);
    H.x += H.vx * dt; H.y += H.vy * dt; H.z += H.vz * dt;
    // --- attitude: nose along the track, coordinated bank from the lateral acceleration, nose-down with speed
    const sp = hyp(H.vx, H.vz);
    if (sp > 2) H.heading = wrap(H.heading + clamp(wrap(Math.atan2(H.vx, H.vz) - H.heading) * 2.5, -0.8, 0.8) * dt);
    const s = Math.sin(H.heading), c = Math.cos(H.heading);
    const aRight = -ax * c + az * s, aFwd = ax * s + az * c;            // right of the nose = (-cos h, sin h)
    const bankT = clamp(Math.atan2(aRight, 9.81), -POLAIR.maxBank, POLAIR.maxBank);   // + = right wing down
    H.bank += (bankT - H.bank) * Math.min(1, dt * 2);
    const pitchT = clamp(0.03 + sp / 77 * 0.08 + aFwd * 0.035, -0.25, 0.3);
    H.pitch += (pitchT - H.pitch) * Math.min(1, dt * 2);
    H.group.position.set(H.x, H.y, H.z);
    H.group.rotation.set(H.pitch, H.heading, H.bank);
    // --- rotors
    H.rotorA = (H.rotorA + POLAIR.rotorRad * dt) % (Math.PI * 2);
    H.tailA = (H.tailA + POLAIR.tailRad * dt) % (Math.PI * 2);
    if (H.rotorMain) H.rotorMain.rotation.y = H.rotorA;
    if (H.rotorTail) H.rotorTail.rotation[H.tailAxis === 'z' ? 'z' : H.tailAxis === 'y' ? 'y' : 'x'] = H.tailA;
    H.group.updateMatrixWorld(true);
    // --- line of sight (10 Hz)
    H.losCheck -= dt;
    if (H.losCheck <= 0) { H.losCheck = 0.1; H.los = H.state !== 'leave' && player.hp > 0 && heliSeesPlayer(H); }
    if (H.los) { H.losT = 0; S.lastSeenX = player.x; S.lastSeenZ = player.z; } else H.losT += dt;
    const dist = hyp(H.x - player.x, H.z - player.z);
    if (H.los && !H.seenOnce && H.state !== 'leave' && dist < 350) {   // the PA call once it is overhead
      H.seenOnce = true;
      fx.audio.paSquelch();
      say(player.driving ? 'polair_stop_vehicle' : 'polair_foot', 3.5, true);
      const drv = !!player.driving;
      later(() => radio(drv ? 'radio_eyes_vehicle' : 'radio_eyes_foot'), 4);
    }
    if (H.los && H.seenOnce) { H.paT -= dt; if (H.paT <= 0) { H.paT = rnd(18, 28); fx.audio.paSquelch(); say(player.driving ? 'polair_stop_vehicle' : pick(SAY.pa), 3.2); } }
    // --- door gunner (five stars only): a SERT marksman in the open right-hand cabin door tracks you over his carbine;
    // once settled in the attack orbit with eyes on you, bursts of 3-5 rounds from its muzzle every few seconds, with a
    // warning over the PA before the first one. (No asset rig: the rounds leave the doorway.)
    const Gn = gun ? heliGunner(H) : H.gunner;
    if (Gn) poseGunner(Gn, dt, gun);
    if (gun && H.state === 'orbit' && H.los && player.hp > 0 && !crimeS()?.busted) {
      H.gunT = (H.gunT ?? 3) - dt;
      if (!H.gunWarned) { H.gunWarned = true; H.gunT = 3; fx.audio.paSquelch(); say('polair_gunner', 2.8, true); S.stats.gunnerWarnT = S.t; }
      else if (H.gunT <= 0 && (!Gn || Gn.onTarget)) {
        if (!(H.gunBurst > 0)) { H.gunBurst = 3 + Math.floor(Math.random() * 3); S.stats.gunnerBursts++; }
        if (Gn) { Gn.gun.updateWorldMatrix(true, false); Gn.gun.localToWorld(GMZ.copy(Gn.muzzle)); Gn.kick = 1; }
        else { const side = Math.sin(H.heading), cside = Math.cos(H.heading); GMZ.set(H.x - cside * 1.3, H.y + 1.2, H.z + side * 1.3); }
        shootFrom(GMZ.x, GMZ.y, GMZ.z, GUNNER_SHOT);
        S.stats.gunnerShots++; if (S.stats.gunnerFirstT < 0) S.stats.gunnerFirstT = S.t;
        H.gunBurst--;
        H.gunT = H.gunBurst > 0 ? 0.16 : rnd(2.4, 3.8);
      }
    }
    // --- searchlight / FLIR / day marker
    const n = night();
    let bx, bz;
    if (H.losT < 3) { bx = player.x; bz = player.z; }
    else { H.searchT += dt; bx = S.lastSeenX + Math.sin(H.searchT * 0.7) * 18; bz = S.lastSeenZ + Math.cos(H.searchT * 0.45) * 14; }
    const kb = Math.min(1, dt * (H.losT < 3 ? 6 : 1.5));
    H.beamX += (bx - H.beamX) * kb; H.beamZ += (bz - H.beamZ) * kb;
    const by = gy(H.beamX, H.beamZ) + (H.losT < 3 ? 1.0 : 0);
    if (H.searchNode) H.searchNode.getWorldPosition(_v); else _v.set(H.x, H.y - 1.8, H.z);
    const beamOn = n > 0.2 && H.state !== 'leave' && dist < 700;
    fx.light.aim(_v.x, _v.y, _v.z, H.beamX, by, H.beamZ, POLAIR.beamHalf, beamOn ? 6 * n : 0, beamOn ? 0.16 * n : 0);
    if (H.searchNode) { _t.set(H.beamX, by, H.beamZ); H.searchNode.lookAt(_v2.copy(_v).multiplyScalar(2).sub(_t)); }   // lamp -Z at the spot
    if (H.flir) { H.flir.getWorldPosition(_v2); _t.set(player.x, EYE.y, player.z); H.flir.lookAt(_v.copy(_v2).multiplyScalar(2).sub(_t)); }
    fx.light.marker(player.x, gy(player.x, player.z), player.z, H.los && n < 0.35 ? 1 - n / 0.35 : 0, S.t);
    // --- rotor audio (fades in/out with the aircraft)
    H.fade = Math.min(1, H.fade + dt * 0.6);
    if (ctx.sfx?.heliRotor) ctx.sfx.heliRotor(H, H.fade);   // positional rotor (src/audio.js: distance, Doppler, HRTF)
    else fx.audio.rotorUpdate(H.x, H.y, H.z, H.vx, H.vy, H.vz, player.x, player.y || 0, player.z, ctx.cam?.yaw || 0, H.fade);
    if (H.state === 'leave' && dist > 1500 && (dist > 2600 || !sight.inView(H.x, H.y, H.z, 10, VIEW.margin))) { removeHeli(); return false; }   // (out of view)
    return true;
  }
  function removeHeli() {
    if (!S.heli) return;
    scene.remove(S.heli.group);
    S.heli.gunner?.h?.dispose?.();                               // (the door gunner's body goes with the heli)
    S.heli = null;
    fx.light.off();
    fx.audio.rotorStop(); ctx.sfx?.heliRotor?.(null);
  }
  // ---------------------------------------------------------------- POLAIR door gunner
  // A SERT marksman (dark kit, the human.glb carbine in his hands) sitting in the open right-hand cabin door, feet on the
  // skid: 'Sit' drives hips and legs, 'Aim' the spine, arms and head (clips filtered per bone), then spine and chest turn
  // so the bore points at you (he leans out over the rifle). Parented to the heli group, so he banks and pitches with it.
  const DOOR = Object.freeze({ x: -0.95, y: 0.15, z: 0.8 });   // his feet (Human root) in heli-group space: nose +Z, right -X
  const GUNNER_SHOT = Object.freeze({ acc: 1.8, dmg: Object.freeze([5, 9]), carDmg: Object.freeze([4, 8]) });
  const GMZ = new THREE.Vector3(), _ga = new THREE.Vector3(), _gb = new THREE.Vector3(), _gq = new THREE.Quaternion(), _gq2 = new THREE.Quaternion();
  let gunnerClips = null;
  function heliGunner(H) {
    if (H.gunner !== undefined) return H.gunner;
    H.gunner = null;
    let h = null;
    try {
      h = new HumanC(sertLook('dark'), 1, false);
      const AC = h.glb?.actions, R = AC?.Sit && AC?.Aim ? rifleRig(h, 'dark') : null;
      if (!R) { h.dispose?.(); return null; }
      if (h.blob) h.root.remove(h.blob);
      if (!gunnerClips) {
        const UPPER = /^(spine|chest|neck|head|upperarm|forearm|hand)/;
        const part = (clip, upper, name) => new THREE.AnimationClip(name, clip.duration, clip.tracks.filter(t => UPPER.test(t.name) === upper));
        gunnerClips = { legs: part(AC.Sit.getClip(), false, 'GunnerSit'), arms: part(AC.Aim.getClip(), true, 'GunnerAim') };
      }
      h.glb.mixer.clipAction(gunnerClips.legs).play();
      h.glb.mixer.clipAction(gunnerClips.arms).play();
      h.root.position.set(DOOR.x, DOOR.y, DOOR.z); h.root.rotation.set(0, -Math.PI / 2, 0);
      h.root.traverse(m => { if (m.isMesh) m.castShadow = false; });
      H.group.add(h.root);
      const door = new THREE.Mesh(heliDoorGeometry(), qpsMaterial()); door.name = 'polair_open_door'; door.castShadow = false;
      H.group.add(door);
      const rig = h.glb.root;
      H.gunner = { h, gun: R.gun, muzzle: R.pts.muzzle, spine: findBone(rig, 'spine'), chest: findBone(rig, 'chest'), door, kick: 0, onTarget: false, err: Math.PI };
      if (!H.gunner.spine || !H.gunner.chest) { H.group.remove(door); h.dispose?.(); H.gunner = null; }
    } catch (err) { console.warn('POLAIR door gunner unavailable', err); if (h) { h.root.parent?.remove(h.root); h.dispose?.(); } H.gunner = null; }
    return H.gunner;
  }
  function poseGunner(Gn, dt, on) {
    Gn.h.root.visible = on; Gn.door.visible = on; Gn.onTarget = false;
    if (!on) return;
    Gn.h.glb.mixer.update(dt);
    Gn.h.root.updateMatrixWorld(true);
    targetPoint(TGT);
    // two passes: the bulk at spine + chest (he can lean out ~80 deg, not fold in half), then the residual at the chest
    for (let pass = 0; pass < 2; pass++) {
      _ga.set(0, 0, 1).transformDirection(Gn.gun.matrixWorld);                     // bore now
      Gn.gun.localToWorld(GMZ.copy(Gn.muzzle));
      _gb.copy(TGT).sub(GMZ).normalize();                                          // bore wanted
      _gq.setFromUnitVectors(_ga, _gb);
      const ang = 2 * Math.acos(Math.min(1, Math.abs(_gq.w))), lim = Math.min(1, 1.45 / Math.max(1e-6, ang));
      if (pass === 1) Gn.err = ang;
      if (pass === 0) {
        _gq2.identity().slerp(_gq, 0.5 * lim);
        rotateBoneWorld(Gn.spine, _gq2); Gn.spine.updateMatrixWorld(true);
        rotateBoneWorld(Gn.chest, _gq2); Gn.chest.updateMatrixWorld(true);
      } else if (ang > 0.002) {
        _gq2.identity().slerp(_gq, lim);
        rotateBoneWorld(Gn.chest, _gq2); Gn.chest.updateMatrixWorld(true);
      }
    }
    // recoil: the muzzle climbs a little per round and settles
    Gn.kick *= Math.exp(-dt * 12);
    if (Gn.kick > 0.01) {
      _ga.set(1, 0, 0).transformDirection(Gn.gun.matrixWorld);
      rotateBoneWorld(Gn.chest, _gq.setFromAxisAngle(_ga, -0.1 * Gn.kick)); Gn.chest.updateMatrixWorld(true);
    }
    Gn.onTarget = Gn.err < 0.15;
  }

  // ---------------------------------------------------------------- BearCats
  function truckMesh(k) {
    let m = null;
    const type = k > 0 && ASSETS.vehicles?.sert_bearcat_marked ? 'sert_bearcat_marked' : 'sert_bearcat';
    try { if (ASSETS.vehicles?.[type]) m = (ctx.makeVehicleMesh || makeVehicleFromAsset)(type, COL.bcBody); } catch { m = null; }
    if (!m) m = makeBearcat();
    registerVehicle(m, type);                       // its lamps and light bar (src/vehicle-lights.js; a no-op if already)
    const red = [], blue = [];
    for (const b of m.userData.beacons || []) { const c = b.material?.color; (c && c.r >= c.b ? red : blue).push(b); }
    return { mesh: m, red, blue, type: m.userData.procedural ? 'sert_bearcat' : type };
  }
  // ---------------------------------------------------------------- BearCats have bodies too
  // (the user: "police vehles overlap".) After every BearCat has moved, none ends the frame inside another BearCat, a
  // QPS car, a traffic car or a parked / abandoned car; your car is contacts()'s (swept, below). Two BearCats share the
  // push. The traffic (on its lanes) and a parked car (a static collider) stay put and the BearCat takes all of it; a
  // QPS car gives way to the 9 t truck and takes all of it (crime.js carContacts does the same from its side). The
  // speed into the contact goes. The box test is vehicle-contact.js's, as crime.js uses for the QPS cars.
  const TA = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, TB = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
  const ofx = o => (o.heading == null ? o.dx : Math.sin(o.heading)), ofz = o => (o.heading == null ? o.dz : Math.cos(o.heading));
  // share: how much of the separation the BearCat takes (1 all, 0.5 half, 0 none: o is moved out of its way)
  function truckBump(T, o, share) {
    if (!o || o === T || !o.len || !o.wid || Math.abs(o.x - T.x) > 14 || Math.abs(o.z - T.z) > 14 || Math.abs((o.y || 0) - (T.y || 0)) > 2) return false;
    const c = boxContact(footprintInto(TA, T), footprintInto(TB, o));
    if (!c) return false;
    const k = c.depth + 0.01, nx = c.nx, nz = c.nz;                 // (from T towards o)
    if (share > 0) { T.x -= nx * k * share; T.z -= nz * k * share; if (T.mesh) { T.mesh.position.x = T.x; T.mesh.position.z = T.z; } }
    if (share < 1) { o.x += nx * k * (1 - share); o.z += nz * k * (1 - share); if (o.mesh) { o.mesh.position.x = o.x; o.mesh.position.z = o.z; } }
    const tfx = Math.sin(T.heading), tfz = Math.cos(T.heading), fxo = ofx(o), fzo = ofz(o), ov = o.v || 0;
    const closing = (tfx * T.v - fxo * ov) * nx + (tfz * T.v - fzo * ov) * nz;
    if (closing > 0) {
      if (share > 0) T.v -= closing * (share < 1 ? 0.55 : 0.9) * (nx * tfx + nz * tfz);
      if (share < 1) o.v = ov + closing * (share > 0 ? 0.55 : 0.9) * (nx * fxo + nz * fzo);
      if (closing > 5 && hyp(T.x - player.x, T.z - player.z) < 60) ctx.sfx?.crash?.();
    }
    return true;
  }
  // a QPS car the BearCat would shove into a traffic car or a parked car (crime.js has just put it clear of them)
  function jammed(u, cars, parked) {
    footprintInto(TA, u);
    const hit = o => o !== u && !!o.len && Math.abs(o.x - u.x) < 12 && Math.abs(o.z - u.z) < 12 && !!boxContact(TA, footprintInto(TB, o));
    return cars.some(hit) || parked.some(hit);
  }
  function truckContacts() {
    const cs = crimeS(), units = cs?.units || [], parked = cs?.abandoned || [], cars = ctx.traffic?.cars || [];
    for (let pass = 0; pass < 2; pass++) {             // (a second pass settles a truck pushed into a third body)
      for (let i = 0; i < S.trucks.length; i++) {
        const T = S.trucks[i];
        for (let j = i + 1; j < S.trucks.length; j++) truckBump(T, S.trucks[j], 0.5);
        for (let k = 0; k < cars.length; k++) truckBump(T, cars[k], 1);
        for (let k = 0; k < parked.length; k++) truckBump(T, parked[k], 1);
        for (let k = 0; k < units.length; k++) {
          const u = units[k], ux = u.x, uz = u.z, uv = u.v;
          if (!truckBump(T, u, 0) || !jammed(u, cars, parked)) continue;
          // no room behind it: it stays where it was and the BearCat takes the push instead
          u.x = ux; u.z = uz; u.v = uv; if (u.mesh) { u.mesh.position.x = ux; u.mesh.position.z = uz; }
          truckBump(T, u, 1);
        }
      }
    }
  }
  /** is a BearCat's footprint at (x, z, heading) clear of every vehicle (by pad metres)? (spawns, un-wedging) */
  function clearSpot(x, z, heading, pad = 1.2, skip = null) {
    TA.x = x; TA.z = z; TA.fx = Math.sin(heading); TA.fz = Math.cos(heading); TA.hl = 3.35 + pad; TA.hw = 1.75 + pad;
    const hit = o => !!o && o !== skip && !!o.len && Math.abs(o.x - x) < 25 && Math.abs(o.z - z) < 25 && !!boxContact(TA, footprintInto(TB, o));
    const cs = crimeS();
    return !((ctx.traffic?.cars || []).some(hit) || S.trucks.some(hit) || (cs?.units || []).some(hit) || (cs?.abandoned || []).some(hit) || hit(player.driving));
  }
  // out of the player's sight (src/sight.js: behind the camera, outside its view, behind a building) or past VIEW.far
  const truckHidden = (x, z) => !sight.ready || !sight.seen(x, null, z, { r: 3.5 });
  function spawnTruck(crew) {
    const RN = ctx.world?.RN;
    let x, z, heading, sp = null, any = null;
    // out of sight, and not on top of a car (a lane point with the traffic on it: another). With the camera known every
    // point nearer than VIEW.far must be hidden (it used to be a building test for points nearer than 90 m on a 90-180 m
    // ring - none - so a BearCat could appear in the street ahead); nowhere hidden right now: null, tried again shortly
    const hide = sight.ready ? VIEW.far : 0;
    if (RN?.randomLaneNear) for (let k = 0; k < 10 && !sp; k++) {
      const kk = Math.min(k, 3), c = RN.randomLaneNear(player.x, player.z, 90 - kk * 10, 180 + kk * 60, Math.random, false, hide || (k < 2 ? 90 : 0));
      if (!c) continue;
      any = any || c;
      if (clearSpot(c.x, c.z, Math.atan2(c.dirx, c.dirz))) sp = c;
    }
    sp = sp || any;
    if (!sp && hide && RN?.randomLaneNear) return null;
    if (sp) { x = sp.x; z = sp.z; heading = Math.atan2(sp.dirx, sp.dirz); }
    else {
      // no lane graph: the nearest road ~150 m out in a random direction; a few tries for one the truck can drive on
      // (a point off the walkable network, e.g. under a deck, would leave it stuck there) and preferably a through
      // street: a 3 m wide BearCat put down in a CBD laneway (Burnett Lane) can shuffle between its walls for good
      const w = W();
      let a = 0, r = null, any = null;
      for (let k = 0; k < 12; k++) {
        a = Math.random() * Math.PI * 2;
        const q = w?.nearestRoad?.(player.x + Math.cos(a) * 150, player.z + Math.sin(a) * 150, 400);
        if (!q) { if (k >= 7) break; continue; }
        if (!walkable(q.x, q.z)) continue;
        any = any || q;
        if (!MINOR.has(q.road?.hw) && !q.road?.svc) { r = q; break; }
      }
      r = r || any;
      x = r ? r.x : player.x + Math.cos(a) * 150; z = r ? r.z : player.z + Math.sin(a) * 150;
      heading = Math.atan2(player.x - x, player.z - z);
      if (r) { const s = (r.dirx * (player.x - x) + r.dirz * (player.z - z)) < 0 ? -1 : 1; heading = Math.atan2(r.dirx * s, r.dirz * s); }   // along the street
    }
    const { mesh, red, blue, type } = truckMesh(S.trucksSpawned++);
    mesh.position.set(x, 0, z); mesh.rotation.y = heading;
    scene.add(mesh);
    const T = { mesh, red, blue, type, x, z, heading, v: 8, steer: 0, len: mesh.userData.len || 6.45, wid: mesh.userData.wid || 2.4,
      profile: BEARCAT_PROFILE, maxV: SERT.truckMaxV, path: [], pi: 0, repath: Math.random() * 0.4, stuckT: 0, trafficT: 0, gear: 1, gearT: 0, backOff: false, stucks: 0, wedgedT: 0, ax: x, az: z,
      state: 'drive', crew, out: [], farT: 0, phase: Math.random() * 7, deployed: false, recallT: 0, blockT: 0, sees: false, paT: rnd(14, 20),
      obs: [0, 1, 2].map(() => ({ x, z, r: 1.3, kind: 'sert' })) };
    S.trucks.push(T);
    return T;
  }
  const lanePt = {};
  const drivEnv = { col: null, walkable: null, groundY: null, sfx: null, shake: null };
  function truckAhead(T) {     // the other BearCat parked in front of us (d between centres, else Infinity)
    const fx0 = Math.sin(T.heading), fz0 = Math.cos(T.heading);
    let best = Infinity;
    for (let i = 0; i < S.trucks.length; i++) {
      const U = S.trucks[i]; if (U === T) continue;
      const rx = U.x - T.x, rz = U.z - T.z, along = rx * fx0 + rz * fz0, side = Math.abs(rx * fz0 - rz * fx0);
      if (along > 0 && along < 20 && side < 3.2 && along < best) best = along;
    }
    return best;
  }
  function trafficAhead(T) {   // a traffic car in the lane ahead, closer than 14 m? (d, else Infinity)
    const cars = ctx.traffic?.cars; if (!cars) return Infinity;
    const fx0 = Math.sin(T.heading), fz0 = Math.cos(T.heading);
    let best = Infinity;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], rx = c.x - T.x, rz = c.z - T.z;
      if (rx * rx + rz * rz > 196) continue;
      const along = rx * fx0 + rz * fz0, side = Math.abs(rx * fz0 - rz * fx0);
      if (along > 0 && side < 2.2 && along < best) best = along;
    }
    return best;
  }
  function truckAI(T, dt) {
    const RN = ctx.world?.RN;
    drivEnv.col = col(); drivEnv.walkable = walkable; drivEnv.groundY = gy; drivEnv.sfx = null;
    const d = hyp(player.x - T.x, player.z - T.z);
    const see = d < 90 && clearLine(T.x, 1.8, T.z, player.x, (player.y || 0) + 1.2, player.z, T);
    let gx = player.x, gz = player.z, want = T.maxV;
    if (T.state === 'leave') {
      const np = RN?.nearestLanePoint?.(T.x + Math.sin(T.heading) * 12, T.z + Math.cos(T.heading) * 12, 40, lanePt);
      if (np) { gx = np.x + np.dirx * 10; gz = np.z + np.dirz * 10; } else { gx = T.x + Math.sin(T.heading) * 30; gz = T.z + Math.cos(T.heading) * 30; }
      want = 13;
      // the suspect on foot in the way: ease past with a lane's width to spare
      const fx0 = Math.sin(T.heading), fz0 = Math.cos(T.heading), rx = player.x - T.x, rz = player.z - T.z;
      const along = rx * fx0 + rz * fz0, side = rx * -fz0 + rz * fx0;               // side > 0: the player is on our right
      if (!player.driving && along > -2 && along < 16 && Math.abs(side) < 3.5) {
        const off = side > 0 ? -3.8 : 3.8;
        gx = T.x + fx0 * 14 - fz0 * off; gz = T.z + fz0 * 14 + fx0 * off; want = 4;
      }
      if (d > 170 && T.out.length === 0 && (d > 450 || truckHidden(T.x, T.z))) { scene.remove(T.mesh); return false; }   // (gone once out of sight)
    } else if (T.state === 'deployed' || T.state === 'recall') {
      want = 0;
      if (T.state === 'deployed') {
        T.paT -= dt;
        if (T.paT <= 0 && d < 80) { T.paT = rnd(22, 32); fx.audio.paSquelch(); say(pick(SAY.neg), 3.5); }
        const far = d > 85 || (player.driving && d > 55 && Math.abs(player.driving.v) > 6);
        T.farT = far ? T.farT + dt : Math.max(0, T.farT - dt);
        if (T.farT > 5) recallCrew(T);
      } else {
        T.recallT += dt;
        if (T.out.length === 0 || T.recallT > 14) {
          for (const o of T.out) o.truck = null;     // stragglers keep going on foot
          T.out.length = 0; T.state = S.active ? 'drive' : 'leave'; T.deployed = false; T.farT = 0;
          if (S.active) T.crew = 2;                  // the crew are back aboard: they can deploy again
        }
      }
    } else { // drive
      if (see && d < 70) {
        const lead = player.driving ? 0.7 : 0;
        gx = player.x + Math.sin(player.heading) * (player.speed || 0) * lead; gz = player.z + Math.cos(player.heading) * (player.speed || 0) * lead;
        const stopAt = player.driving ? 16 : 24;
        want = Math.min(want, Math.max(0, (d - stopAt) * 0.9));
        // roadblock: the suspect is coming straight at us
        if (player.driving) {
          const cv = player.driving.v, cfx = Math.sin(player.driving.heading), cfz = Math.cos(player.driving.heading);
          const closing = cv * ((T.x - player.x) * cfx + (T.z - player.z) * cfz) / (d || 1);
          if (closing > 6 && d < 50) { want = 0; T.blockT += dt; } else T.blockT = Math.max(0, T.blockT - dt);
        }
        T.path.length = 0;
      } else {
        T.repath -= dt;
        if (T.repath <= 0 || T.pi >= T.path.length) {
          routeTruck(T, RN);
          // skip only the route points we are on top of, or just passed (close and behind); never jump ahead down the
          // route (a truck facing the wrong way would otherwise aim for a far point straight through the buildings)
          while (T.pi < T.path.length - 1) {
            const p = T.path[T.pi], d = hyp(p[0] - T.x, p[1] - T.z);
            const ahead = (p[0] - T.x) * Math.sin(T.heading) + (p[1] - T.z) * Math.cos(T.heading);
            if (d > 6 && !(ahead < 0 && d < 14)) break;
            T.pi++;
          }
        }
        while (T.pi < T.path.length - 1 && hyp(T.path[T.pi][0] - T.x, T.path[T.pi][1] - T.z) < 7) T.pi++;
        const n = T.path[Math.min(T.pi, T.path.length - 1)];
        if (n) { gx = n[0]; gz = n[1]; }
        // the end of the route (the street nearest where they last had you): pull up there (then deploy, below)
        if (n && T.pi >= T.path.length - 1) want = Math.min(want, Math.max(0, hyp(n[0] - T.x, n[1] - T.z) * 0.8 - 1));
        const nn = T.path[T.pi + 2];
        if (nn && n) { const a1 = Math.atan2(n[0] - T.x, n[1] - T.z), a2 = Math.atan2(nn[0] - n[0], nn[1] - n[1]); if (Math.abs(wrap(a2 - a1)) > 0.5) want = Math.min(want, 8); }
      }
      // never drive onto the suspect, even round a blind corner, and pull up behind the other BearCat
      const stopAt = player.driving ? 16 : 24;
      if (d < 45) want = Math.min(want, Math.max(0, (d - stopAt) * 0.9));
      const mate = truckAhead(T);
      if (mate < 20) want = Math.min(want, Math.max(0, (mate - (T.len + 3)) * 0.8));
      // lights and sirens, but a 9 t truck still slows for the car in front (for 4 s; then it noses through)
      const ahead = trafficAhead(T);
      if (ahead < 10 && T.trafficT < 2) { T.trafficT += dt; want = Math.min(want, Math.max(0, ahead - 6) * 0.8); }
      else if (ahead < 10) want = Math.min(want, 5);                       // on the horn: nose through at walking pace
      else T.trafficT = Math.max(0, T.trafficT - dt);
      // deploy: a suspect on foot / in a stopped car in sight, right on top of them round a blind corner (the stop
      // above), behind the other BearCat, or pulled up at the end of the route - where they last had you - to search
      const slowCar = !player.driving || Math.abs(player.driving.v) < 4;
      const end = !see && T.path.length ? T.path[T.path.length - 1] : null;
      const arrived = !!end && T.pi >= T.path.length - 1 && hyp(end[0] - T.x, end[1] - T.z) < 15;
      if (Math.abs(T.v) < 0.8 && T.crew > 0 && (((see || d < 40 || mate < 20) && d < 55 && slowCar) || arrived)) deploy(T);
    }
    // gears: forward, or a reversing leg of a K-turn when the goal is well behind at low speed, or to back off
    // whatever we ran into. Steering sense flips in reverse (the nose swings toward the goal either way).
    const dh = wrap(Math.atan2(gx - T.x, gz - T.z) - T.heading);
    if (want > 3.5) want = Math.max(3.5, Math.min(want, 20 - Math.abs(dh) * 8.5));   // slow right down to turn hard
    T.gearT -= dt;
    if (T.gear > 0) {
      const stuck = T.stuckT > 1.2;
      if (want > 3 && ((Math.abs(dh) > 2.0 && Math.abs(T.v) < 4) || stuck)) {
        T.gear = -1; T.gearT = 1.8; T.stuckT = 0; T.backOff = stuck;          // backing off an obstacle: the full 1.8 s
        if (stuck && ++T.stucks % 3 === 0) T.repath = 0;                      // nosed into the same wall again: re-plan
      }
    } else if (T.gearT <= 0 || (!T.backOff && Math.abs(dh) < 0.9) || T.stuckT > 1.0) { T.gear = 1; T.gearT = 0; T.stuckT = 0; }
    const fwd = T.gear > 0;
    const tin = { throttle: fwd && T.v < want, brake: !fwd || T.v > want + 1.5, steerIn: clamp(dh * 2.2, -1, 1) * (fwd ? 1 : -1), handbrake: false };
    driveVehicle(dt, T, tin, drivEnv);
    // lamps (src/vehicle-light-state.js): headlights on, brake / reversing lamps; the light bar flashes on the job
    // (driving in - with the siren, src/audio.js - deployed, recalling the crew) and goes dark heading home ('leave')
    const lt = driverLights(T, tin, dt, SERT_LIGHTS);
    if (lt) { lt.beacon = T.state !== 'leave'; lt.head = T.state === 'leave' ? 'auto' : true; }
    if (Math.abs(T.v) < 1 && (want > 3 || !fwd)) T.stuckT += dt; else T.stuckT = Math.max(0, T.stuckT - dt);
    // wedged for good (a laneway, a kerb between two walls)? Out of the suspect's sight, put it back on the route.
    // Wedged = no progress: still within 8 m of where it was for 7 s while it means to drive. (It used to be "slower
    // than 1.5 m/s", which a truck shuffling back and forth in failed K-turns never stays for long.)
    if (T.state !== 'drive' || want <= 3 || hyp(T.x - T.ax, T.z - T.az) > 8) { T.ax = T.x; T.az = T.z; T.wedgedT = 0; }
    else T.wedgedT += dt;
    if (T.wedgedT > 7 && d > 50 && !see && T.path.length > 1 && truckHidden(T.x, T.z)) {
      // the next route point it can stand on (the ones just ahead can be inside the wall it is stuck on)
      let k = Math.min(T.pi + 1, T.path.length - 1);
      while (k < T.path.length - 1 && !walkable(T.path[k][0], T.path[k][1])) k++;
      const n = T.path[k], m = T.path[Math.min(k + 1, T.path.length - 1)];
      if (walkable(n[0], n[1]) && truckHidden(n[0], n[1]) && clearSpot(n[0], n[1], m !== n ? Math.atan2(m[0] - n[0], m[1] - n[1]) : T.heading, 0.3, T)) {   // (not onto a car, nor into view)
        T.x = n[0]; T.z = n[1]; T.heading = m !== n ? Math.atan2(m[0] - n[0], m[1] - n[1]) : T.heading;
        T.v = 4; T.gear = 1; T.stuckT = 0; T.wedgedT = 0; T.ax = T.x; T.az = T.z; T.previousPose = null; T.pi = k;
      }
    }
    // red/blue light bar, grille and rear flashers: src/vehicle-lights.js flashes them from the light state set above
    T.sees = see;
    return true;
  }
  function normPath(r, tx, tz) {
    if (!Array.isArray(r) || !r.length) return [[tx, tz]];
    return r.map(p => (Array.isArray(p) ? p : [p.x, p.z]));
  }
  // Plan to the street nearest the suspect (on foot they may be in a plaza or an arcade): crime.js's pursuit graph
  // first (ctx.routeTo), the lane graph if that finds nothing (a disconnected laneway), else straight at it.
  const RR = {}, MINOR = new Set(['service', 'living_street', 'busway', 'motorway', 'motorway_link']);
  const OFFS = [[0, 0], [25, 0], [-25, 0], [0, 25], [0, -25], [18, 18], [-18, 18], [18, -18], [-18, -18]];
  // a through street near the suspect: not the laneway / service drive / busway that happens to be closest
  function streetNear(x, z, out) {
    const w = W(); if (!w?.nearestRoad) return null;
    let best = Infinity, bx = 0, bz = 0, any = null;
    for (let k = 0; k < OFFS.length; k++) {
      const r = w.nearestRoad(x + OFFS[k][0], z + OFFS[k][1], 60, true, RR);
      if (!r) continue;
      const d = hyp(r.x - x, r.z - z);
      if (!any) any = { x: r.x, z: r.z };
      if (!MINOR.has(r.road?.hw) && !r.road?.svc && d < best) { best = d; bx = r.x; bz = r.z; }
    }
    if (best < Infinity) { out.x = bx; out.z = bz; return out; }
    return any ? Object.assign(out, any) : null;
  }
  const GOAL = { x: 0, z: 0 };
  function routeTruck(T, RN) {
    let tx = S.lastSeenX, tz = S.lastSeenZ;      // where POLAIR / SERT / QPS last had eyes on you (= you, while they do)
    if (!player.driving && streetNear(tx, tz, GOAL)) { tx = GOAL.x; tz = GOAL.z; }
    let path = ctx.routeTo ? normPath(ctx.routeTo(T.x, T.z, tx, tz), tx, tz) : null;
    if ((!path || path.length < 2) && RN?.routeCar) path = normPath(RN.routeCar(T.x, T.z, tx, tz), tx, tz);
    T.path = path && path.length ? path : [[tx, tz]]; T.pi = 0; T.repath = 2.2 + Math.random() * 0.8;
  }
  function deploy(T) {
    if (T.deployed) return;
    T.deployed = true; T.state = 'deployed'; T.farT = 0;
    const n = T.crew; T.crew = 0;
    const fx0 = Math.sin(T.heading), fz0 = Math.cos(T.heading), rx = -fz0, rz = fx0;   // truck forward, truck right (-cos h, sin h)
    // cold side = the side facing away from the player
    const side = ((player.x - T.x) * rx + (player.z - T.z) * rz) > 0 ? -1 : 1;
    for (let i = 0; i < n; i++) {
      let x, z;
      if (i < 2) { x = T.x - fx0 * (T.len / 2 + 0.8) + rx * (i ? 0.5 : -0.5); z = T.z - fz0 * (T.len / 2 + 0.8) + rz * (i ? 0.5 : -0.5); }  // rear barn doors
      else { const f = i % 2 ? 0.6 : -0.9; x = T.x + rx * side * (T.wid / 2 + 0.8) + fx0 * f; z = T.z + rz * side * (T.wid / 2 + 0.8) + fz0 * f; }      // side doors, cold side
      const o = spawnOfficer(x, z, Math.atan2(player.x - x, player.z - z), T, S.officers.length);
      o.state = 'exit'; o.exitT = 0.5 + i * 0.25;
      o.exitDX = i < 2 ? -fx0 : rx * side; o.exitDZ = i < 2 ? -fz0 : rz * side;
      T.out.push(o);
    }
    if (!S.deployedOnce) { S.deployedOnce = true; radio('radio_bearcat'); later(() => { fx.audio.paSquelch(); say('neg_hands_up', 4, true); }, 3.5); }
  }
  function recallCrew(T) {
    if (T.state !== 'deployed') return;
    T.state = 'recall'; T.recallT = 0;
    for (const o of T.out) if (o.down <= 0) o.state = 'board';
  }

  // ---------------------------------------------------------------- SERT operators
  // look for people.js Human -> assets.js makePerson (look.sert: the SERT_* kit from human.glb, carbine in the right hand).
  // The variety follows the photos: olive / coyote / MultiCam face covers, coyote or MultiCam carriers, dark wraparound
  // glasses (MultiCam) or goggles on the black helmet (dark), a third of MultiCam rifles painted.
  const SKIN = [0xe0ac86, 0xc68a62, 0xf1c7a5, 0x8d5a3b, 0xd7a07a];
  const HAS_GOGGLES_UP = () => !!ASSETS.human?.scene?.getObjectByName?.('SERT_GogglesUp');
  function sertLook(variant) {
    const dark = variant !== 'multicam';
    const face = dark ? 0x141416 : Math.random() < 0.6 ? COL.olive : Math.random() < 0.6 ? COL.coyote : 'camo';
    const cloth = dark ? COL.navy : COL.mcTan;
    return { sert: true, sertVariant: variant, female: false,
      sertSkin: pick(SKIN), sertFace: face,
      sertCarrier: dark ? 'black' : Math.random() < 0.7 ? 'coyote' : 'multicam',
      sertEyes: dark ? (Math.random() < 0.6 && HAS_GOGGLES_UP() ? 'goggles-up' : 'goggles') : (Math.random() < 0.85 ? 'glasses' : 'none'),
      sertCarbine: (variant === 'mixed' || (variant === 'multicam' && Math.random() < 0.35)) ? 'tan' : true,
      // plain-look fallbacks (box-man / a human.glb without the kit)
      skin: face === 'camo' ? COL.mcKhaki : face, hair: 0x1d1510, shirt: cloth, longSleeve: true, sleeve: cloth, pants: cloth,
      shoes: dark ? COL.black : COL.coyote, hairStyle: 'short' };
  }
  // Dress a Human as SERT when assets.js did not (it does via makeSertPerson when human.glb has the kit). With the SERT_*
  // rig parts: show the variant's parts, recolour per material, MultiCam on the uniform / helmet cover. Without them: the
  // procedural kit parented to the bones.
  function outfit(h, variant) {
    const rig = h.glb?.root;
    let hasSertParts = false;
    if (rig) rig.traverse(o => { if (/^SERT_/.test(o.name)) hasSertParts = true; });
    if (!rig || !hasSertParts) { sertKit(h, variant); if (rig) { hideAccessories(rig); camoUniform(rig, variant); } return false; }
    hideAccessories(rig);
    const show = KIT_SHOW[variant] || KIT_SHOW.multicam, cols = KIT_COL[variant] || KIT_COL.multicam;
    const face = variant === 'multicam' ? (Math.random() < 0.6 ? COL.olive : Math.random() < 0.6 ? COL.coyote : 'camo') : 0x141416;
    const tops = [];   // SERT_Vest (a Group of per-material primitives), SERT_Balaclava (one mesh), ... under the Armature
    rig.traverse(o => { if (/^SERT_/.test(o.name) && !/^SERT_/.test(o.parent?.name || '')) tops.push(o); });
    for (const top of tops) {
      top.visible = show.includes(top.name);
      if (!top.visible) continue;
      top.traverse(m => {
        if (!m.isMesh || !m.material) return;
        m.visible = true; m.castShadow = true; m.frustumCulled = false;
        const src = m.material, key = src.name === 'SERT_Face' ? face : cols[src.name];
        if (key !== undefined) m.material = kitMat(src, key);
      });
    }
    camoUniform(rig, variant);
    return true;
  }
  function hideAccessories(rig) {
    for (const name of ACCESSORIES) { const o = rig.getObjectByName(name); if (o) o.visible = false; }
  }
  function camoUniform(rig, variant) {
    let body = null;
    rig.traverse(o => { if (!body && o.isSkinnedMesh && o.visible && o.material?.userData?.partColors) body = o; });
    if (!body) return;
    const pc = body.material.userData.partColors.value;
    if (variant === 'multicam') { for (const k of [PART.Shirt, PART.Sleeves, PART.Pants, PART.Lower]) pc[k].setRGB(1, 1, 1); camoBody(body.material); }
    else for (const k of [PART.Shirt, PART.Sleeves, PART.Pants, PART.Lower]) pc[k].setHex(COL.navy);
    pc[PART.Shoes].setHex(variant === 'multicam' ? COL.coyote : COL.black);
  }
  // Carbine from human.glb riding the right hand with the grip offset in its extras + the rifle clips. null if the
  // asset has no such thing, or its grip does not put the bore forward in 'Aim' (then: procedural carbine + IK).
  // assets.js makeSertPerson already put it in the hand (h.glb.carbine); otherwise it is still loose in the rig.
  function rifleRig(h, variant) {
    const rig = h.glb?.root, AC = h.glb?.actions;
    if (!rig || !AC || RIFLE_CLIPS.some(n => !AC[n])) return null;
    const gun = h.glb.carbine || rig.getObjectByName('sert_carbine'), u = gun?.userData;
    if (!gun || !Array.isArray(u?.sert_grip_pos) || !Array.isArray(u?.sert_grip_quat)) return null;
    if (!h.glb.carbine) {
      const bone = rig.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(u.sert_grip_bone || 'hand.R')) || findBone(rig, 'handR');
      if (!bone) return null;
      bone.add(gun);
      gun.position.fromArray(u.sert_grip_pos); gun.quaternion.fromArray(u.sert_grip_quat); gun.scale.set(1, 1, 1); gun.visible = true;
      gun.traverse(m => {
        if (!m.isMesh) return;
        m.visible = true; m.castShadow = true;
        if (m.material?.name === 'Rifle_Finish' && (variant === 'mixed' || (variant === 'multicam' && Math.random() < 0.35))) m.material = kitMat(m.material, COL.gunTan);
      });
    }
    const clip = AC.Aim.getClip();
    let ok = gripChecked.get(clip);
    if (ok === undefined) {   // once per asset: pose 'Aim' and check the bore (carbine +Z) points along the body (+Z)
      const a = AC.Aim; a.reset().play(); h.glb.mixer.update(0); h.root.updateMatrixWorld(true);
      _v.set(0, 0, 1).transformDirection(gun.matrixWorld); _v2.set(0, 0, 1).transformDirection(h.root.matrixWorld);
      ok = _v.dot(_v2) > 0.85 && Math.abs(_v.y) < 0.4;
      a.stop(); gripChecked.set(clip, ok);
    }
    if (!ok) { rig.add(gun); gun.visible = false; return null; }
    const muzzle = Array.isArray(u.sert_muzzle) ? new THREE.Vector3().fromArray(u.sert_muzzle) : new THREE.Vector3(0, 0.11, 0.52);
    return { gun, pts: { muzzle, laser: new THREE.Vector3(-0.03, muzzle.y + 0.019, Math.max(0.2, muzzle.z - 0.075)) } };
  }
  function makeGun(h, variant) {
    let src = h.glb?.root?.getObjectByName('sert_carbine') || null;
    if (src) src.parent?.remove(src);
    else if (ASSETS.human?.scene?.getObjectByName?.('sert_carbine')) src = ASSETS.human.scene.getObjectByName('sert_carbine').clone(true);
    if (src) { src.visible = true; const g = canonicalizeCarbine(src); if (g) return g; }
    return carbineModel({ tan: variant === 'mixed' || (variant === 'multicam' && Math.random() < 0.35), smoke: Math.random() < 0.3 });
  }
  function spawnOfficer(x, z, heading, T, idx) {
    const variant = Math.random() < 0.6 ? 'multicam' : Math.random() < 0.75 ? 'dark' : 'mixed';
    const h = new HumanC(sertLook(variant), rnd(0.98, 1.04), true);
    h.setPos(x, gy(x, z), z, heading);
    const assetParts = h.glb?.sertVariant ? true : outfit(h, variant);   // makeSertPerson dressed him already
    const rig = h.glb?.root;
    const R = rifleRig(h, variant);
    let gun, mount = null, pts;
    if (R) { gun = R.gun; pts = R.pts; }
    else {
      gun = makeGun(h, variant); pts = gun.userData.pts;
      mount = new THREE.Group(); mount.name = 'sert_gun_mount'; mount.rotation.order = 'YXZ'; mount.add(gun);
      h.body.add(mount);
    }
    const o = { h, gun, mount, pts, rifle: !!R, armR: !R && rig ? armRig(rig, 'R') : null, armL: !R && rig ? armRig(rig, 'L') : null,
      chest: rig ? findBone(rig, 'chest') : null, clip: null, acc: 0,
      x, z, heading, hp: SERT.hp, down: 0, stagger: 0, state: 'fight', truck: T, idx, variant, assetParts,
      los: false, losT: Math.random() * 0.2, noLosT: 99, aim: 0, aimT: 0, firstAim: true, burst: 0, shotT: 0, cool: rnd(0.3, 0.9),
      stuck: 0, side: 1, speed: 0, mx: 0, mz: 1, slotT: 0, slotX: x, slotZ: z, exitT: 0, exitDX: 0, exitDZ: 0, elev: 0, kx: 0, kz: 0, grabT: 0,
      ob: { x, z, r: 0.35, kind: 'sert_officer' } };
    _p.x = x; _p.z = z; col()?.resolve(_p, 0.35); pushOutOfTrucks(_p, 0.4); o.x = _p.x; o.z = _p.z;
    h.setPos(o.x, gy(o.x, o.z), o.z, heading);
    h.root.userData.sertOfficer = true;
    scene.add(h.root);
    S.officers.push(o);
    return o;
  }
  const _p = { x: 0, z: 0 };
  function stepTowards(o, tx, tz, speed, dt) {
    const dx = tx - o.x, dz = tz - o.z, d = hyp(dx, dz);
    if (d < 0.05 || speed <= 0) return 0;
    let mx = dx / d, mz = dz / d;
    if (o.stuck > 0) { o.stuck -= dt; const nx = mx * 0.3 + mz * o.side, nz = mz * 0.3 - mx * o.side; mx = nx; mz = nz; }
    // (the SERT are in the chasers' list (src/sim/chasers.js, below) so the lads and the street officers part from them
    //  before they meet; they do not ask for the push themselves - their own slots and apart() keep them: with it their
    //  moves between slots wobbled, 0.25-0.37 m/s of jitter and 0.66-0.76 s of lag on the other screen against the
    //  0.16 / 0.53 of their pass - the two-client check, 2026-11-03)
    const step = Math.min(d, speed * dt), ox = o.x, oz = o.z;
    _p.x = o.x + mx * step; _p.z = o.z + mz * step;
    col()?.resolve(_p, 0.35);
    pushOutOfTrucks(_p, 0.4);
    if (!walkable(_p.x, _p.z)) { _p.x = ox; _p.z = oz; }
    const moved = hyp(_p.x - ox, _p.z - oz);
    if (moved < step * 0.3 && o.stuck <= 0) { o.stuck = 0.8; o.side = Math.random() < 0.5 ? 1 : -1; }
    if (moved > 1e-4) { o.mx = (_p.x - ox) / moved; o.mz = (_p.z - oz) / moved; }
    o.x = _p.x; o.z = _p.z;
    return moved / Math.max(1e-3, dt);
  }
  // A position to fight from: at the standoff range, spread around the player on the truck's side, with a clear line
  // to the player, preferring a spot tucked against something solid (a building corner, the BearCat) on one flank.
  const SPREAD = [-0.35, 0.35, -0.85, 0.85, -1.25, 1.25];
  function slotFor(o) {
    const ref = o.truck || S.trucks[0];
    const base = ref ? Math.atan2(ref.x - player.x, ref.z - player.z) : Math.atan2(o.x - player.x, o.z - player.z);
    const r0 = player.driving ? 12 : SERT.standoff[0] + (o.idx % 3) * 3;
    const c = col(), py = (player.y || 0) + 1.2;
    let best = -Infinity, bx = o.x, bz = o.z;
    for (let k = 0; k < 7; k++) {
      const a = base + SPREAD[o.idx % 6] + (k ? (k % 2 ? 0.28 : -0.28) * Math.ceil(k / 2) : 0), r = r0 + (k % 3 === 2 ? 3 : 0);
      const x = player.x + Math.sin(a) * r, z = player.z + Math.cos(a) * r;
      if (!walkable(x, z) || (c && c.pointBlocked(x, 1, z))) continue;
      _p.x = x; _p.z = z; pushOutOfTrucks(_p, 0.5); if (Math.abs(_p.x - x) + Math.abs(_p.z - z) > 1e-3) continue;
      if (!clearLine(x, 1.45, z, player.x, py, player.z)) continue;
      // cover: solid 1 m to either flank (perpendicular to the line to the player)
      const ux = (player.x - x) / r, uz = (player.z - z) / r;
      let cover = 0;
      for (let sgn = -1; sgn <= 1; sgn += 2) {
        const qx = x - uz * sgn * 1.1, qz = z + ux * sgn * 1.1;
        if ((c && c.pointBlocked(qx, 1, qz)) || truckAt(qx, qz)) cover = 1;
      }
      const score = cover * 3 - k * 0.35 - hyp(x - o.x, z - o.z) * 0.02;
      if (score > best) { best = score; bx = x; bz = z; }
    }
    o.slotX = bx; o.slotZ = bz;
  }
  function truckAt(x, z) {
    for (let k = 0; k < S.trucks.length; k++) if (inVehicleBox(S.trucks[k], x, z, 0.2)) return true;
    return false;
  }
  function turnTo(o, target, dt, rate = 7) { o.heading = wrap(o.heading + clamp(wrap(target - o.heading), -rate * dt, rate * dt)); }
  // procedural carbine: mount between low-ready and shouldered, both hands IK'd onto it
  const POLE_R = new THREE.Vector3(), POLE_L = new THREE.Vector3(), _bq = new THREE.Quaternion();
  const GRIP_R = new THREE.Vector3(-0.03, -0.03, -0.06), GRIP_L = new THREE.Vector3(0.035, -0.06, -0.02);
  function poseGun(o) {
    const a = o.aim, m = o.mount;
    m.position.set(-0.1 - a * 0.015, 1.34 + a * 0.13, 0.12 - a * 0.05);
    m.rotation.set(0.62 * (1 - a) - o.elev * a, 0.42 * (1 - a) + 0.03 * a, 0);
    m.visible = o.down <= 0;
    if (o.down > 0) return;
    if (o.armR && o.armL) {
      o.h.root.updateMatrixWorld(true);
      o.h.body.getWorldQuaternion(_bq);
      POLE_R.set(-0.55, -0.8, -0.25).applyQuaternion(_bq); POLE_L.set(0.35, -0.9, 0.1).applyQuaternion(_bq);
      _t.copy(o.pts.grip).add(GRIP_R); o.gun.localToWorld(_t); solveArm(o.armR, _t, POLE_R);
      _t.copy(o.pts.support).add(GRIP_L); o.gun.localToWorld(_t); solveArm(o.armL, _t, POLE_L);
    } else if (o.h.arms) { // box-man fallback
      const A = o.h.arms;
      A[0].sh.rotation.set(-1.15 - a * 0.3, 0, 0.1); A[0].el.rotation.x = -0.6;
      A[1].sh.rotation.set(-1.25 - a * 0.2, 0, -0.55); A[1].el.rotation.x = -0.3;
    }
  }
  // human.glb rifle clips: RifleIdle (low ready), Aim, AimWalk, RifleRun; Down when knocked down
  const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _ax = new THREE.Vector3();
  function animateRifle(o, dt, speed) {
    const h = o.h, AC = h.glb.actions;
    let clip;
    if (o.down > 0) clip = 'Down';
    else if (o.getupT > 0 && AC.GetUp) clip = 'GetUp';             // (up off the ground: src/combat.js GETUP)
    else if (speed > 3.6) clip = 'RifleRun';
    else if (o.aim > 0.5) clip = speed > 0.3 ? 'AimWalk' : 'Aim';
    else clip = speed > 0.3 ? 'AimWalk' : 'RifleIdle';
    if (!AC[clip]) clip = 'RifleIdle';
    if (clip !== o.clip) {
      const next = AC[clip];
      next.reset().setEffectiveWeight(1).play();
      if (o.clip && AC[o.clip]) next.crossFadeFrom(AC[o.clip], clip === 'Down' ? 0.12 : 0.2, false);
      if (clip === 'GetUp') { next.setLoop(THREE.LoopOnce); next.clampWhenFinished = true; next.time = GETUP.from; next.timeScale = GETUP.speed; }
      o.clip = clip;
    }
    if (clip === 'AimWalk') AC.AimWalk.timeScale = clamp(speed / 1.45, 0.5, 1.6);
    if (clip === 'RifleRun') AC.RifleRun.timeScale = Math.max(0.7, speed / 5.6);
    h.hurtT = Math.max(0, (h.hurtT || 0) - dt);
    h.body.rotation.set(-Math.min(0.3, h.hurtT), 0, 0);            // flinch when punched
    o.acc += dt;
    const far = Math.abs(h.root.position.x - LOD.x) + Math.abs(h.root.position.z - LOD.z) > 70;
    if (far && o.acc < 0.1) return;
    h.glb.mixer.update(o.acc); o.acc = 0;
    aimChest(o);
  }
  // Shouldered: turn the chest so the bore points right at you (up / down, and the yaw the feet haven't caught up with
  // yet; at most ~40 deg), weighted by how far the rifle is up. TGT is this frame's target (updateOfficer). The double
  // maths stays in this one small function with no number arguments (it runs for every operator every frame).
  function aimChest(o) {
    const c = o.chest, w = o.down > 0 ? 0 : clamp(o.aim * 1.5 - 0.3, 0, 1);
    if (!c || !c.parent || !(w > 0.01)) return;
    o.h.root.updateMatrixWorld(true);
    _ax.set(0, 0, 1).transformDirection(o.gun.matrixWorld);            // the bore now
    o.gun.localToWorld(MZ.copy(o.pts.muzzle));
    _v2.copy(TGT).sub(MZ).normalize();                                 // the bore wanted
    _qa.setFromUnitVectors(_ax, _v2);                                  // (w >= 0)
    const half = Math.acos(Math.min(1, _qa.w)), s0 = Math.sqrt(Math.max(0, 1 - _qa.w * _qa.w));
    const part = w * Math.min(1, 0.35 / Math.max(1e-6, half)) * half; // half of the applied angle
    const k = s0 > 1e-6 ? Math.sin(part) / s0 : 0;
    _qb.set(_qa.x * k, _qa.y * k, _qa.z * k, Math.cos(part));          // the same axis, a fraction of the angle
    rotateBoneWorld(c, _qb);
  }
  const MZ = new THREE.Vector3(), LZ = new THREE.Vector3();
  function targetPoint(out) {
    if (player.driving) { out.set(player.driving.x, gy(player.driving.x, player.driving.z) + 1.0, player.driving.z); return out; }
    out.set(player.x, (player.y || gy(player.x, player.z)) + (player.down > 0 ? 0.35 : 1.25), player.z);
    return out;
  }
  const TGT = new THREE.Vector3();
  function updateOfficer(o, dt) {
    const cs = crimeS();
    const alive = S.active && player.hp > 0 && !(cs && cs.busted);
    const d = hyp(player.x - o.x, player.z - o.z);
    let speed = 0, wantFace = null;
    o.kx *= Math.exp(-6 * dt); o.kz *= Math.exp(-6 * dt);
    if (Math.abs(o.kx) + Math.abs(o.kz) > 0.05) { _p.x = o.x + o.kx * dt; _p.z = o.z + o.kz * dt; col()?.resolve(_p, 0.35); if (walkable(_p.x, _p.z)) { o.x = _p.x; o.z = _p.z; } }
    if (o.down > 0) {
      o.down -= dt; o.aim = 0; o.aimT = 0; o.grabT = 0; o.h.root.visible = true;
      if (o.burst > 0) { o.burst = 0; S.fireSlots++; }
      o.h.setPos(o.x, gy(o.x, o.z), o.z, o.heading);
      if (o.rifle) animateRifle(o, dt, 0); else { o.h.update(dt, 0, 'down'); poseGun(o); }
      if (o.down <= 0) {
        o.hp = Math.max(2, o.hp);
        // up off the ground with the GetUp clip (src/combat.js GETUP: ~1 s), not straight up out of the lying pose
        o.getupT = (1.9 - GETUP.from) / GETUP.speed; o.upAge = 0;
        if (!o.rifle && o.h.glb && !o.h.rag) { const up = o.h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }); if (!up.played) o.getupT = 0; }
      }
      return true;
    }
    if (o.getupT > 0) {
      o.getupT -= dt; o.upAge += dt; o.aim = 0; o.aimT = 0; o.grabT = 0;
      o.h.setPos(o.x, gy(o.x, o.z), o.z, o.heading);
      if (o.rifle) animateRifle(o, dt, 0); else { o.h.update(dt, 0, GETUP.clipT(o.upAge) < 1.2 ? 'down' : 'walk'); poseGun(o); }
      return true;
    }
    // line of sight (staggered ~5 Hz)
    o.losT -= dt;
    if (o.losT <= 0) {
      o.losT = 0.16 + Math.random() * 0.08;
      targetPoint(TGT);
      o.los = alive && d < 90 && clearLine(o.x, 1.45, o.z, TGT.x, TGT.y, TGT.z);
    }
    if (o.los) { o.noLosT = 0; if (d < 80) S.sertSeesNow = true; } else o.noLosT += dt;
    if (o.noLosT > 2.5) o.firstAim = true;
    o.stagger = Math.max(0, o.stagger - dt);
    let canShoot = false, arresting = false;
    if (o.state === 'exit') {
      o.exitT -= dt; speed = stepTowards(o, o.x + o.exitDX * 3, o.z + o.exitDZ * 3, 2.6, dt);
      if (o.exitT <= 0) { o.state = 'fight'; slotFor(o); }
      wantFace = Math.atan2(o.exitDX, o.exitDZ);
    } else if (o.state === 'board' || !alive) {
      const T = o.truck;
      if (T && S.trucks.includes(T)) {
        const bx = T.x - Math.sin(T.heading) * (T.len / 2 + 0.6), bz = T.z - Math.cos(T.heading) * (T.len / 2 + 0.6);
        speed = stepTowards(o, bx, bz, 5.2, dt);
        if (hyp(bx - o.x, bz - o.z) < 1.2) { removeOfficer(o); return false; }
      } else { // walk off
        speed = stepTowards(o, o.x + (o.x - player.x), o.z + (o.z - player.z), 2.2, dt);
        if (d > 70 && (d > 140 || !sight.ready || !sight.seen(o.x, null, o.z, { r: 1, far: 140 }))) { removeOfficer(o); return false; }   // (out of sight)
      }
      if (speed > 0.3) wantFace = Math.atan2(o.mx, o.mz);
    } else { // fight
      // (hands-on only at your level: not you up on a deck over them - map fault f0025 - they hold their slots and shoot)
      const onFoot = !player.driving && Math.abs((player.y || 0) - gy(o.x, o.z)) < 1.2;
      const compliant = onFoot && (player.down > 0 || S.stillT > 1.0);
      arresting = onFoot && (o.los || d < 3) && (d < SERT.closeArrest || (compliant && d < 25));
      if (arresting) {
        // hands-on: close in and cuff. The grab takes SERT.grab s in reach; a dodge or a punch breaks it.
        speed = d > SERT.arrestDist ? stepTowards(o, player.x, player.z, d > 5 ? 3.4 : 2.2, dt) : 0;
        wantFace = Math.atan2(player.x - o.x, player.z - o.z);
        S.arrestNow = true;
        if ((S.shoutT <= 0 || !S.arrestShout) && say(player.down > 0 ? 'sert_stay_down' : pick(SAY.arrest), 2.4, S.subT < 1.2)) { S.shoutT = rnd(3, 4.5); S.arrestShout = true; }
        if (d < 3) S.handsOnNow = true;
        const inReach = d < SERT.arrestDist + 0.15 && o.stagger <= 0 && !((player.dodgeT || 0) > 0);
        o.grabT = inReach ? o.grabT + dt : Math.max(0, o.grabT - dt * 2);
        // no instant arrest: up close they drive a rifle butt into you; you're cuffed once your health hits zero
        if (o.grabT >= (player.down > 0 ? 0.25 : SERT.grab) && cs && !cs.busted) { o.grabT = -0.9; o.h.punch?.(1); ctx.hurtPlayer?.(player.down > 0 ? 9 : 15, o.x, o.z, 'knockoff', 'police'); }
      } else {
        o.grabT = 0;
        o.slotT -= dt;
        if (o.slotT <= 0) { o.slotT = rnd(1.5, 2.5); slotFor(o); }
        const mover = (o.idx % 2) === S.bound;
        let tx = o.slotX, tz = o.slotZ;
        if (!o.los && o.noLosT > 0.6) { tx = S.lastSeenX; tz = S.lastSeenZ; }
        const far = hyp(tx - o.x, tz - o.z);
        const shouldMove = far > 1.5 && (mover || !o.los || d > SERT.range || d < SERT.closeArrest);
        if (shouldMove) {
          const tactical = o.los && d < 40;                     // advance at a walk behind the rifle, run otherwise
          speed = stepTowards(o, tx, tz, o.stagger > 0 ? 0.6 : tactical ? 1.7 : 5.3, dt);
          if (!tactical) o.aim = Math.max(0, o.aim - dt * 3);
        }
        canShoot = o.los && d < SERT.range && o.stagger <= 0 && !S.handsOn && !(player.driving && (ctx.damage ? ctx.damage.hpOf(player.driving.mesh) : S.cars.get(player.driving.mesh)?.hp) <= 0);
        if (o.los) wantFace = Math.atan2(player.x - o.x, player.z - o.z);
        else if (speed > 0.3) wantFace = Math.atan2(tx - o.x, tz - o.z);
      }
    }
    if (wantFace != null) turnTo(o, wantFace, dt, canShoot || arresting ? 8 : 6);
    // aiming + controlled bursts (telegraphed)
    const aimUp = (canShoot || arresting) && speed < 2.5;
    o.aim = clamp(o.aim + (aimUp ? dt * 4 : -dt * 3), 0, 1);
    targetPoint(TGT);
    o.elev = Math.atan2(TGT.y - (gy(o.x, o.z) + 1.5), Math.max(1, d));
    if (canShoot && o.aim > 0.9) {
      if (o.aimT === 0) S.stats.lastAimStart = S.t;
      o.aimT += dt;
      if (!S.engaged) { S.engaged = true; say(player.driving ? pick(SAY.carStop) : pick(SAY.footStop), 2.6, true); S.shoutT = rnd(6, 9); }
      const need = o.firstAim ? SERT.telegraph : SERT.reacquire;
      if (o.burst === 0 && o.cool <= 0 && o.aimT >= need && S.fireSlots > 0 && S.burstGap <= 0) {
        S.burstGap = rnd(SERT.gap[0], SERT.gap[1]);   // controlled fire: one new burst per ~0.7 s, squad-wide
        o.burst = SERT.burst[0] + Math.floor(Math.random() * (SERT.burst[1] - SERT.burst[0] + 1));
        if (o.firstAim) S.stats.firstAimMin = Math.min(S.stats.firstAimMin, o.aimT);
        o.shotT = 0; S.fireSlots--; o.firstAim = false;
        S.stats.telegraphMin = Math.min(S.stats.telegraphMin, o.aimT);
      }
    } else o.aimT = Math.max(0, o.aimT - dt * 2);
    o.cool -= dt;
    // pose: body, rifle, arms (before firing, so the muzzle is where the rifle is drawn)
    o.speed = speed;
    o.h.root.visible = true;                       // main.js cullPeople() re-hides off-screen people every frame
    o.h.setPos(o.x, gy(o.x, o.z), o.z, o.heading);
    if (o.rifle) animateRifle(o, dt, speed); else { o.h.update(dt, speed, 'walk'); poseGun(o); }
    o.h.root.updateMatrixWorld(true);
    if (o.burst > 0) {
      if (!canShoot || o.aim < 0.8) { o.burst = 0; S.fireSlots++; o.cool = 0.6; }
      else {
        o.shotT -= dt;
        if (o.shotT <= 0) {
          o.shotT = SERT.rof; o.burst--;
          fire(o, d);
          if (o.burst === 0) { S.fireSlots++; o.cool = rnd(SERT.cool[0], SERT.cool[1]); o.aimT = 0; }   // settle the sights again: the next burst is telegraphed too
        }
      }
    }
    // aim laser (telegraph): full at night, faint by day
    if (o.aim > 0.6 && (canShoot || arresting)) {
      LZ.copy(o.pts.laser); o.gun.localToWorld(LZ);
      const k = 0.18 + 0.82 * night();
      fx.beams.laser(LZ, TGT, k);
      fx.particles.dot(TGT, k);
    }
    return true;
  }
  function removeOfficer(o) {
    o.h.dispose ? o.h.dispose() : scene.remove(o.h.root);       // (gone for good: Human.dispose)
    if (o.burst > 0) { o.burst = 0; S.fireSlots++; }
    const i = S.officers.indexOf(o); if (i >= 0) S.officers.splice(i, 1);
    if (o.truck) { const j = o.truck.out.indexOf(o); if (j >= 0) o.truck.out.splice(j, 1); }
  }

  // ---------------------------------------------------------------- firing (hitscan)
  const IMP = new THREE.Vector3(), DIR = new THREE.Vector3(), PERP = new THREE.Vector3();
  const HC = { driving: false, carSpeed: 0, speed: 0, dodging: false };
  function fire(o, d) {
    MZ.copy(o.pts.muzzle); o.gun.localToWorld(MZ);
    shootFrom(MZ.x, MZ.y, MZ.z);
  }
  // One round from any police gun in the world: SERT carbines, QPS Glocks (src/crime.js) and the POLAIR door gunner.
  // Same hit model, shared damage budget (so a crowd of shooters can't shred you in one frame), tracer, flash, impact.
  // opts: acc (x hit chance), dmg / carDmg [min, max]. Returns true on a hit.
  function shootFrom(x, y, z, opts = null) {
    if (MZ.x !== x || MZ.y !== y || MZ.z !== z) MZ.set(x, y, z);
    targetPoint(TGT);
    const car = player.driving;
    HC.driving = !!car; HC.carSpeed = car ? Math.abs(car.v) : 0; HC.speed = player.speed || 0; HC.dodging = (player.dodgeT || 0) > 0;
    const d = hyp3(x - player.x, y - TGT.y, z - player.z);   // real 3D range (matters for the helicopter)
    const p = hitChance(d, HC) * (opts?.acc ?? 1);
    S.stats.pHit += p;
    const dr = opts?.dmg || SERT.dmg, cr = opts?.carDmg || SERT.carDmg;
    let hit = Math.random() < p, dmg = 0;
    if (hit && car) { dmg = rnd(cr[0], cr[1]); if (S.carBudget < dmg) hit = false; else S.carBudget -= dmg; }
    else if (hit) { dmg = rnd(dr[0], dr[1]); if (S.budget < dmg) hit = false; else S.budget -= dmg; }
    const o = { x, z };   // knockback / sound origin
    DIR.copy(TGT).sub(MZ); const dist = DIR.length(); DIR.divideScalar(dist || 1);
    let endX, endY, endZ, kind;
    if (hit) {
      const j = car ? 0.6 : 0.15;
      endX = TGT.x + rnd(-j, j); endY = TGT.y + rnd(-j, j) * 0.6; endZ = TGT.z + rnd(-j, j);
      kind = car ? 'car' : 'body';
      // something in the way after all (a pillar, the truck)? then it is a miss and the budget comes back
      if (!clearLine(MZ.x, MZ.y, MZ.z, endX, endY, endZ)) { hit = false; if (car) S.carBudget += dmg; else S.budget += dmg; }
    }
    if (!hit) {
      PERP.set(-DIR.z, 0, DIR.x).normalize().multiplyScalar((Math.random() < 0.5 ? -1 : 1) * rnd(car ? 1.4 : 0.6, car ? 3 : 2.2));
      const ax = TGT.x + PERP.x, ay = TGT.y + rnd(-0.9, 1.3), az = TGT.z + PERP.z;
      DIR.set(ax - MZ.x, ay - MZ.y, az - MZ.z).normalize();
      kind = march(MZ, DIR, Math.min(150, dist * 2 + 20), IMP);
      endX = IMP.x; endY = IMP.y; endZ = IMP.z;
      // near miss: supersonic crack
      const cx = player.x - MZ.x, cy = TGT.y - MZ.y, cz = player.z - MZ.z;
      const tt = clamp(cx * DIR.x + cy * DIR.y + cz * DIR.z, 0, hyp3(endX - MZ.x, endY - MZ.y, endZ - MZ.z));
      const md = hyp3(MZ.x + DIR.x * tt - player.x, MZ.y + DIR.y * tt - TGT.y, MZ.z + DIR.z * tt - player.z);
      if (md < 3 && !car) fx.audio.snap(1 - md / 3);
    }
    // effects
    S.stats.shots++;
    fx.particles.emit(MZ.x, MZ.y, MZ.z, 0, 0, 0, 0.05, rnd(0.45, 0.7), 0.25, 3.5, 2.6, 1.3, 1, 1);
    fx.particles.emit(MZ.x + DIR.x * 0.2, MZ.y + DIR.y * 0.2, MZ.z + DIR.z * 0.2, DIR.x * 2, 0.4, DIR.z * 2, 0.5, 0.15, 0.55, 0.55, 0.55, 0.55, 0.25, 0, -0.3, 1.5);
    if (muzzle) { muzzle.position.copy(MZ); muzzle.intensity = 40; S.flashT = 0.06; }
    fx.beams.tracer(MZ.x, MZ.y, MZ.z, endX, endY, endZ);
    if (ctx.sfx?.gunshot) ctx.sfx.gunshot(MZ.x, MZ.y, MZ.z); else fx.audio.shot(hyp(o.x - player.x, o.z - player.z));   // positional (src/audio.js)
    impactFX(endX, endY, endZ, kind, DIR);
    if (hit && car) { S.stats.carHits++; damageCar(car, dmg); fx.audio.metal(0); }
    else if (hit) {
      S.stats.hits++; S.stats.dmg += dmg;
      const knock = player.riding && Math.random() < 0.35 ? 'knockoff' : undefined;
      ctx.hurtPlayer?.(dmg, o.x, o.z, knock, 'police');
    }
    return hit;
  }
  // march a ray until it hits a building or the ground; returns 'wall' | 'ground' | 'air' (point in out)
  function march(from, dir, maxD, out) {
    const c = col(), step = 0.8;
    let x = from.x, y = from.y, z = from.z;
    for (let s = step; s <= maxD; s += step) {
      const nx = from.x + dir.x * s, ny = from.y + dir.y * s, nz = from.z + dir.z * s, g = gy(nx, nz);
      if (ny <= g) { out.set(nx, g + 0.02, nz); return 'ground'; }
      if (c && c.pointBlocked(nx, ny, nz)) { out.set(x, y, z); return 'wall'; }
      x = nx; y = ny; z = nz;
    }
    out.set(x, y, z);
    return 'air';
  }
  function impactFX(x, y, z, kind, dir) {
    const P = fx.particles;
    if (kind === 'wall' || kind === 'car') {
      for (let k = 0; k < 6; k++) P.emit(x, y, z, -dir.x * rnd(2, 6) + rnd(-3, 3), rnd(1, 5), -dir.z * rnd(2, 6) + rnd(-3, 3), rnd(0.18, 0.4), 0.07, 0.03, 2.8, 1.8, 0.7, 1, 1, 9.8, 0.5);
      P.emit(x, y, z, -dir.x, 0.6, -dir.z, 0.7, 0.2, 0.9, 0.5, 0.48, 0.44, 0.45, 0, -0.2, 1.2);
      if (kind === 'wall' && Math.random() < 0.3) fx.audio.ricochet(hyp(x - player.x, z - player.z));
    } else if (kind === 'ground') {
      for (let k = 0; k < 3; k++) P.emit(x, y + 0.05, z, rnd(-1.2, 1.2), rnd(1.5, 3.5), rnd(-1.2, 1.2), rnd(0.6, 1.0), 0.25, 1.1, 0.55, 0.52, 0.47, 0.55, 0, 3, 1.2);
      for (let k = 0; k < 3; k++) P.emit(x, y + 0.05, z, rnd(-3, 3), rnd(2, 4), rnd(-3, 3), 0.25, 0.05, 0.02, 2.2, 1.6, 0.8, 1, 1, 9.8, 0.3);
      fx.audio.thud(hyp(x - player.x, z - player.z));
    } else if (kind === 'body') {
      for (let k = 0; k < 3; k++) P.emit(x, y, z, dir.x * 1.5 + rnd(-0.6, 0.6), rnd(0, 1), dir.z * 1.5 + rnd(-0.6, 0.6), 0.28, 0.12, 0.4, 0.28, 0.02, 0.02, 0.7, 0, 4, 1);
    }
  }

  // ---------------------------------------------------------------- the player's car under fire
  const DEAD = new WeakMap();
  function deadProfile(p) {
    const base = p || CAR_PROFILE;
    if (base.dead) return base;
    let d = DEAD.get(base);
    if (!d) { d = Object.freeze({ ...base, maxV: 0.8, maxReverse: 0.5, accel: 0.6, reverseAccel: 0.4, dead: true }); DEAD.set(base, d); }
    return d;
  }
  // (in the game the car's health, smoke, fire and the explosion are src/vehicle-damage.js's, shared with the crashes:
  //  ctx.damage. Without it - the Node harnesses - this module keeps its own: smoke < 55, fire < 25, dead engine at 0.)
  function carState(mesh) { if (ctx.damage) return ctx.damage.state(mesh); let c = S.cars.get(mesh); if (!c) S.cars.set(mesh, c = { hp: 100, burn: 0, warned: false, dead: false, emitT: 0, hurtT: 0 }); return c; }
  function damageCar(car, dmg) {
    if (!car?.mesh) return;
    if (ctx.damage) { ctx.damage.hit(car, dmg, null, null, 0, 0, 'gunfire'); return; }
    const c = carState(car.mesh);
    c.hp = Math.max(0, c.hp - dmg);
    if (c.hp < 25 && !c.warned) { c.warned = true; ctx.subtitle?.("Your car's on fire! Get out before it goes up!", 3, false); }
    if (c.hp <= 0 && !c.dead) { c.dead = true; car.profile = deadProfile(car.profile); ctx.toast?.("Engine's cooked. Bail out! (E)", 3); }
  }
  const carFx = (c, mesh) => {
    if (!mesh.parent && !(player.driving?.mesh === mesh)) { S.cars.delete(mesh); return; }
    if (c.hp >= 55) return;
    c.emitT -= S.dtNow;
    if (c.emitT > 0) return;
    const burning = c.hp < 25;
    c.emitT = burning ? 0.05 : 0.14 + c.hp / 400;
    const h = mesh.rotation.y, len = mesh.userData?.len || 4.6;
    const x = mesh.position.x + Math.sin(h) * len * 0.34, z = mesh.position.z + Math.cos(h) * len * 0.34, y = mesh.position.y + 1.05;
    const shade = burning ? 0.09 : 0.35;
    fx.particles.emit(x + rnd(-0.3, 0.3), y, z + rnd(-0.3, 0.3), rnd(-0.3, 0.3) + 0.4, rnd(1.2, 2), rnd(-0.3, 0.3), rnd(1.8, 2.8), 0.5, rnd(2.2, 3.2), shade, shade, shade * 1.05, burning ? 0.55 : 0.4, 0, -0.25, 0.3);
    if (burning) for (let k = 0; k < 2; k++) fx.particles.emit(x + rnd(-0.45, 0.45), y - 0.1, z + rnd(-0.45, 0.45), rnd(-0.2, 0.2), rnd(1.5, 2.6), rnd(-0.2, 0.2), rnd(0.35, 0.6), rnd(0.45, 0.7), 0.15, 2.6, 1.1, 0.25, 0.9, 1, -0.6, 0.5);
  };
  function updateCars(dt) {
    if (ctx.damage) return;                                         // (src/vehicle-damage.js draws and burns them)
    S.dtNow = dt;
    S.cars.forEach(carFx);
    const car = player.driving;
    if (!car) return;
    const c = S.cars.get(car.mesh);
    if (!c) return;
    if (c.dead && !car.profile?.dead) car.profile = deadProfile(car.profile);   // re-entered a dead car
    if (c.hp < 25) { c.hurtT += dt; if (c.hurtT >= 0.5) { c.hurtT = 0; ctx.hurtPlayer?.(3, car.x, car.z, undefined, 'police'); } }
  }

  // ---------------------------------------------------------------- contact: trucks vs the player / car / officers
  function contacts() {
    if (ctx.onlineActive?.() && player.driving) return;   // (online: nothing local moves the room's car; on foot a truck's shove and an officer's bump reach the room as a nudge)
    const car = player.driving;
    for (let k = 0; k < S.trucks.length; k++) {
      const T = S.trucks[k];
      if (car) {
        const pp = car.previousPose, reach = (car.len + T.len) / 2 + 1 + (pp ? hyp(car.x - pp.x, car.z - pp.z) : 0);
        if (Math.abs(car.x - T.x) > reach || Math.abs(car.z - T.z) > reach) continue;   // broad phase (no allocation)
        if (Math.abs((car.y || 0) - (T.y || 0)) > 2) continue;                          // you're up on a deck (src/osm/decks.js)
        const hit = sweptContact(car, T);
        if (hit) {
          car.x = hit.x - hit.nx * (hit.depth + 0.02) * 0.95; car.z = hit.z - hit.nz * (hit.depth + 0.02) * 0.95; car.heading = hit.heading;
          T.x += hit.nx * (hit.depth + 0.02) * 0.05; T.z += hit.nz * (hit.depth + 0.02) * 0.05;
          const closing = (Math.sin(car.heading) * car.v - Math.sin(T.heading) * T.v) * hit.nx + (Math.cos(car.heading) * car.v - Math.cos(T.heading) * T.v) * hit.nz;
          if (closing > 0) {
            car.v -= closing * 1.1 * (hit.nx * Math.sin(car.heading) + hit.nz * Math.cos(car.heading));
            if (closing > 5) { ctx.sfx?.crash?.(); ctx.shake?.(Math.min(1, closing / 15)); damageCar(car, closing * 1.2); ctx.crime?.crime?.('ram', 0.6); }
          }
          car.previousPose = { x: car.x, z: car.z, heading: car.heading };
          if (car.mesh) { car.mesh.position.x = car.x; car.mesh.position.z = car.z; car.mesh.rotation.y = car.heading; }
          player.x = car.x; player.z = car.z;
        }
      } else if (!player.riding) {
        _p.x = player.x; _p.z = player.z; pushOutOfTrucks(_p, 0.35, true); player.x = _p.x; player.z = _p.z;
      }
    }
    // officers: run over / shoved by the car, bumped by the player
    for (let i = 0; i < S.officers.length; i++) {
      const o = S.officers[i];
      if (car) {
        if (o.down > 0 || !inVehicleBox(car, o.x, o.z, 0.35)) continue;
        if (Math.abs(car.v) > 3.5) {
          o.hp = Math.max(0, o.hp - 2); o.h.hurtT = 0.5;
          // src/ragdoll.js: thrown by the car's momentum (and the car loses m/M of its speed); canned fall as a fallback
          if (!Ragdolls.hit(o.h, o, { car, player: true })) {
            o.down = 1.4;                                   // (was 6, then 3.5: everybody gets up quicker now)
            const fx0 = Math.sin(car.heading), fz0 = Math.cos(car.heading);
            o.kx = fx0 * Math.abs(car.v) * 0.6; o.kz = fz0 * Math.abs(car.v) * 0.6;
            car.v *= 0.8;
          }
          ctx.sfx?.hurt?.(); ctx.crime?.crime?.('ram', 1);
          say('sert_fighting', 2.2, true);
        } else {
          const s = Math.sin(car.heading), c = Math.cos(car.heading), rx = o.x - car.x, rz = o.z - car.z;
          const side = Math.sign(rx * c - rz * s || 1);
          o.x += c * side * 0.25; o.z -= s * side * 0.25;
        }
      } else if (o.down <= 0) {
        const dx = o.x - player.x, dz = o.z - player.z, dd = hyp(dx, dz);
        if (dd < 0.75 && dd > 1e-3) { const push = (0.75 - dd) * 0.5; o.x += dx / dd * push; o.z += dz / dd * push; player.x -= dx / dd * push; player.z -= dz / dd * push; }
      }
    }
  }

  // ---------------------------------------------------------------- activation / wanted level
  // 4 stars: the SERT (activate / deactivate). 5 stars: POLAIR 2 on top of them (activateAir / deactivateAir).
  function activate(quiet = false) {
    S.active = true; S.hiddenT = 0; S.engaged = false;
    S.lastSeenX = player.x; S.lastSeenZ = player.z;      // the job comes in with the POI's position
    prewarm();
    let live = 0;
    for (const T of S.trucks) {
      if (T.state === 'leave') { T.state = 'drive'; T.crew = Math.max(T.crew, 2); }   // turn round and come back
      live++;
    }
    if (!live) { S.sertT = rnd(SERT.delay[0], SERT.delay[1]); S.trucksQueued = Math.random() < SERT.secondTruck ? 2 : 1; }
    for (const o of S.officers) if (o.state === 'board') o.state = 'fight';
    if (!quiet) radio('radio_sert_only');
  }
  function activateAir(quiet = false) {
    S.air = true; S.hiddenT = 0;
    prewarm();
    if (!S.hgrid) buildHeightGrid();
    if (!S.heli) spawnHeli();
    else if (S.heli.state === 'leave') { S.heli.state = 'arrive'; S.heli.seenOnce = false; }
    if (!quiet) radio('radio_polair_up');
  }
  function deactivate(lost, quiet = false) {
    S.active = false; S.engaged = false; S.hiddenT = 0;
    for (const T of S.trucks) { if (T.state === 'deployed') recallCrew(T); else if (T.state === 'drive') T.state = 'leave'; }
    for (const o of S.officers) if (o.down <= 0) o.state = 'board';
    S.sertT = -1; S.trucksQueued = 0;
    if (!quiet) radio(lost ? 'radio_sert_lost' : 'radio_sert_down');
  }
  function deactivateAir(lost, quiet = false) {
    S.air = false; S.hiddenT = 0;
    if (S.heli) S.heli.state = 'leave';
    if (!quiet) radio(lost ? 'radio_lost' : 'radio_polair_home');
  }
  // out of sight for SERT.hideTime: five stars -> four (POLAIR goes home, the SERT stay), four -> three (SERT stand down)
  function dropStar() {
    const cs = crimeS(); if (!cs) return;
    if (S.air) { cs.wanted = 4; cs.heat = Math.min(cs.heat, 3.5); ctx.toast?.('POLAIR lost you  ★★★★', 3); deactivateAir(true); }
    else { cs.wanted = 3; cs.heat = Math.min(cs.heat, 2.5); ctx.toast?.('SERT lost you  ★★★', 3); deactivate(true); }
    S.hiddenT = 0;
  }
  // Are we "on station" (so hiding counts)? POLAIR orbiting or has seen you, or SERT have been on the ground.
  const onStation = () => (S.air && S.heli && (S.heli.state === 'orbit' || S.heli.seenOnce)) || S.deployedOnce;

  // ---------------------------------------------------------------- HUD chip + minimap
  let chip = null, chipText = '', chipT = 0;
  function hud(dt) {
    chipT -= dt; if (chipT > 0) return; chipT = 0.1;
    if (typeof document === 'undefined') return;
    if (!chip) {
      const host = document.getElementById('hud'); if (!host) return;
      chip = document.createElement('div'); chip.id = 'swatChip';
      chip.style.cssText = 'position:absolute;top:104px;left:50%;transform:translateX(-50%);padding:3px 10px;border-radius:4px;font:700 13px/1.25 system-ui,Segoe UI,Arial,sans-serif;letter-spacing:1px;color:#fff;background:rgba(8,12,28,.72);white-space:nowrap;display:none';
      const stars = document.getElementById('stars'); stars ? stars.after(chip) : host.appendChild(chip);
    }
    let text = '', color = '#fff';
    if (S.active) {
      const H = S.air ? S.heli : null, who = H ? POLAIR.callsign : 'SERT', n = S.officers.length;
      if (H && H.state === 'arrive' && !H.los) { text = `${POLAIR.callsign} INBOUND`; color = '#ffd24a'; }
      else if (S.heliSees || S.sertSees) { text = `● ${who} · EYES ON YOU`; color = '#ff5a4a'; }
      else if (onStation()) { text = `${who} · SEARCHING · lose them ${Math.max(0, Math.ceil(SERT.hideTime - S.hiddenT))}s`; color = '#ffd24a'; }
      else { text = 'SERT ACTIVATED'; color = '#ffd24a'; }
      if (n) text += H ? ` · SERT ×${n}` : ` · ×${n} ON THE GROUND`;
      else if (S.trucks.some(T => T.state === 'drive')) text += ' · BEARKAT EN ROUTE';
    }
    if (text !== chipText) { chipText = text; chip.textContent = text; chip.style.display = text ? '' : 'none'; chip.style.color = color; }
  }
  // Draw in the minimap's world space (metres relative to the player, already scaled), like main.js's dot().
  function drawMap(g, px, pz, time = S.t) {
    if (!S.heli && !S.trucks.length && !S.officers.length) return;
    g.save();
    for (const T of S.trucks) {
      g.save(); g.translate(T.x - px, T.z - pz); g.rotate(-T.heading);
      g.fillStyle = '#16171a'; g.fillRect(-T.wid / 2 - 0.6, -T.len / 2 - 0.6, T.wid + 1.2, T.len + 1.2);
      g.strokeStyle = Math.floor(time * 4) % 2 ? '#2050ff' : '#ff2020'; g.lineWidth = 1.2; g.strokeRect(-T.wid / 2 - 0.6, -T.len / 2 - 0.6, T.wid + 1.2, T.len + 1.2);
      g.restore();
    }
    for (const o of S.officers) {
      g.beginPath(); g.arc(o.x - px, o.z - pz, 2.1, 0, 7);
      g.fillStyle = o.down > 0 ? '#777' : '#23252a'; g.fill();
      g.strokeStyle = o.aim > 0.6 && o.los ? '#ff3b30' : '#e6e6e6'; g.lineWidth = 0.8; g.stroke();
    }
    const H = S.heli;
    if (H) {
      let dx = H.x - px, dz = H.z - pz; const d = hyp(dx, dz), lim = 74;
      if (d > lim) { dx *= lim / d; dz *= lim / d; }
      if (S.heliSees) { g.beginPath(); g.arc(0, 0, 7 + Math.sin(time * 6) * 1.5, 0, 7); g.strokeStyle = 'rgba(255,60,40,0.85)'; g.lineWidth = 1.4; g.stroke(); }
      g.save(); g.translate(dx, dz);
      g.beginPath(); g.arc(0, 0, 4.4, 0, 7); g.fillStyle = '#0f2a5f'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
      g.rotate(time * 9); g.strokeStyle = '#fff'; g.lineWidth = 0.9; g.beginPath(); g.moveTo(-6.5, 0); g.lineTo(6.5, 0); g.moveTo(0, -6.5); g.lineTo(0, 6.5); g.stroke();
      g.restore();
    }
    g.restore();
  }

  // ---------------------------------------------------------------- per frame
  const VP = { w: 1280, h: 720 }, _db = new THREE.Vector2();
  function viewport() {
    if (ctx.viewport) return ctx.viewport();
    if (ctx.renderer?.getDrawingBufferSize) { ctx.renderer.getDrawingBufferSize(_db); VP.w = _db.x; VP.h = _db.y; }
    else if (typeof innerWidth !== 'undefined') { VP.w = innerWidth; VP.h = innerHeight; }
    return VP;
  }
  function update(dt) {
    S.t += dt;
    for (let i = timers.length - 1; i >= 0; i--) { const tm = timers[i]; tm.t -= dt; if (tm.t <= 0) { timers.splice(i, 1); tm.fn(); } }
    S.subT -= dt; S.shoutT -= dt; S.burstGap -= dt;
    fx.beams.begin(dt);
    // respawn / teleport: tidy up instantly
    const jump = hyp(player.x - S.lastPX, player.z - S.lastPZ);
    S.lastPX = player.x; S.lastPZ = player.z;
    if (jump > 150 && (S.heli || S.trucks.length || S.officers.length)) reset();
    const cs = crimeS();
    if (cs && cs.wanted >= 2 && !polairAsset && !polairLoading) prewarm();
    // the ladder: SERT from 4 stars, POLAIR 2 at 5 (1-3 stars are src/crime.js)
    const wantSert = !!cs && cs.wanted >= 4 && !cs.busted && player.hp > 0, wantAir = wantSert && cs.wanted >= 5;
    if (wantAir && !S.air && !S.active) { activate(true); activateAir(true); radio('radio_sert_up'); }
    else if (!wantSert && S.active && S.air) { deactivateAir(false, true); deactivate(false, true); radio('radio_stand_down'); }
    if (wantSert && !S.active) activate();
    else if (!wantSert && S.active) deactivate(false);
    if (wantAir && !S.air) activateAir();
    else if (!wantAir && S.air) deactivateAir(false);
    // stillness (compliance) for arrests
    S.stillT = !player.driving && (player.speed || 0) < 0.8 ? S.stillT + dt : 0;
    S.budget = Math.min(SERT.budgetCap, S.budget + SERT.budgetRate * dt);
    S.carBudget = Math.min(30, S.carBudget + 14 * dt);
    // bounding overwatch: halves swap every 3.5 s
    S.boundT -= dt;
    if (S.boundT <= 0) { S.boundT = 3.5; S.bound ^= 1; if (S.active && S.engaged && S.officers.length > 1 && Math.random() < 0.3) say(Math.random() < 0.5 ? 'sert_moving' : 'sert_covering', 1.2); }
    // BearCats en route
    if (S.active && S.sertT >= 0) {
      S.sertT -= dt;
      if (S.sertT < 0 && S.trucksQueued > 0) {
        if (!spawnTruck(S.trucks.length ? SERT.crew[1] : SERT.crew[0])) S.sertT = 0.5;   // (nowhere out of sight just now)
        else {
          S.trucksQueued--;
          if (S.trucksQueued > 0) S.sertT = rnd(4, 7);
        }
      }
    }
    // POLAIR
    if (S.heli) updateHeli(S.heli, dt);
    S.heliSees = !!(S.heli && S.heli.los && S.heli.state !== 'leave');
    // BearCats + operators
    for (let i = S.trucks.length - 1; i >= 0; i--) if (!S.trucks[i].blown && !truckAI(S.trucks[i], dt)) S.trucks.splice(i, 1);   // (blown: a burnt shell where it stood: src/rpg/blowup.js)
    truckContacts();                                   // no BearCat ends the frame inside another vehicle
    S.sertSeesNow = false; S.handsOnNow = false; S.arrestNow = false;
    for (let i = S.officers.length - 1; i >= 0; i--) if (i < S.officers.length) updateOfficer(S.officers[i], dt);
    { const cg = chaserGroup(S); cg.length = 0; for (let i = 0; i < S.officers.length; i++) { const o = S.officers[i]; if (o.down <= 0 && !o.h?.rag) putChaser(cg, o, o.x, o.z, o.mx * (o.speed || 0), o.mz * (o.speed || 0)); } }   // (src/sim/chasers.js)
    S.handsOn = S.handsOnNow;
    if (!S.arrestNow) S.arrestShout = false;   // the next arrest attempt starts with a command
    for (let i = 0; i < S.trucks.length; i++) { const T = S.trucks[i]; if (T.sees && hyp(T.x - player.x, T.z - player.z) < 60) S.sertSeesNow = true; }
    S.sertSees = S.active && S.sertSeesNow;
    contacts();
    updateCars(dt);
    // POLAIR / SERT eyes on you go on the QPS radio: crime.js's shared contact, where units and officers head
    if (S.heliSees) ctx.crime?.spotted?.('polair'); else if (S.sertSees) ctx.crime?.spotted?.('sert');
    // escape: out of POLAIR's and the SERT's sight long enough -> down a star (the clock runs once they are on station).
    // QPS sightings, hearing and 000 reports (crime.js contact) don't stop the clock, but they tell the SERT where to
    // look (a crime.js without the contact: a QPS unit / officer with eyes on you does).
    if (S.active) {
      if (S.heliSees || S.sertSees) { S.hiddenT = 0; if (!S.heliSees) { S.lastSeenX = player.x; S.lastSeenZ = player.z; } }
      else {
        const c = cs?.contact;
        if (c) { if (c.seq !== S.lastSeenSeq) { S.lastSeenSeq = c.seq; S.lastSeenX = c.x; S.lastSeenZ = c.z; } }
        else if (cs?.seen) { S.lastSeenX = player.x; S.lastSeenZ = player.z; }
        if (onStation()) S.hiddenT += dt;
      }
      if (S.hiddenT > SERT.hideTime) dropStar();
    }
    // effects
    if (muzzle) { S.flashT -= dt; muzzle.intensity = S.flashT > 0 ? 40 * (S.flashT / 0.06) : 0; }
    const vp = viewport();
    fx.particles.update(dt, ctx.camera, vp.h);
    fx.beams.end(vp.w / 2, vp.h / 2);
    // siren level for sfx.update (BearCats run lights and sirens)
    let near = 1e9;
    for (let i = 0; i < S.trucks.length; i++) { const T = S.trucks[i]; if (T.state !== 'leave') near = Math.min(near, hyp(T.x - player.x, T.z - player.z)); }
    S.sirenLevel = S.trucks.length ? Math.max(0, 1 - near / 180) : 0;
    hud(dt);
  }
  // AI traffic brakes for the trucks and for operators standing in the road (pooled obstacle objects)
  function obstacles(list) {
    for (let i = 0; i < S.trucks.length; i++) {
      const T = S.trucks[i];
      const fx0 = Math.sin(T.heading), fz0 = Math.cos(T.heading);
      for (let j = 0; j < 3; j++) { const k = (j - 1) * 0.32, ob = T.obs[j]; ob.x = T.x + fx0 * T.len * k; ob.z = T.z + fz0 * T.len * k; ob.r = T.wid / 2 + 0.1; list.push(ob); }
    }
    for (let i = 0; i < S.officers.length; i++) { const o = S.officers[i]; o.ob.x = o.x; o.ob.z = o.z; list.push(o.ob); }
  }
  // main.js punch(): SERT take 4 hits each; returns true if one was hit
  function punch(px, pz, fx0, fz0) {
    let hit = false;
    for (const o of S.officers) {
      if (o.down > 0) continue;
      const dx = o.x - px, dz = o.z - pz, d = hyp(dx, dz);
      if (d < 1.9 && (dx * fx0 + dz * fz0) / (d || 1) > 0.35) {
        hit = true; o.hp--; o.h.hurtT = 0.4; o.stagger = 0.55; o.aimT = 0; o.firstAim = true; o.grabT = 0;
        if (o.burst > 0) { o.burst = 0; S.fireSlots++; o.cool = 0.8; }
        o.kx = dx / (d || 1) * 3; o.kz = dz / (d || 1) * 3;
        if (o.hp <= 0) { o.down = 1.5; say('sert_fighting', 2.2, true); }   // (a knockout: down 1.5 s; was 6, then 3.5)
        ctx.crime?.crime?.('assault police', 1.2);
      }
    }
    return hit;
  }
  // crime.js: while this is true the wanted level must not decay
  function pinsWanted() { return S.active && (S.heliSees || S.sertSees); }
  function reset() {
    if (S.heli) removeHeli();
    for (const T of S.trucks) scene.remove(T.mesh);
    for (const o of S.officers) o.h.dispose ? o.h.dispose() : scene.remove(o.h.root);
    S.trucks.length = 0; S.officers.length = 0;
    S.active = false; S.air = false; S.sertT = -1; S.trucksQueued = 0; S.hiddenT = 0; S.fireSlots = SERT.fireSlots; S.engaged = false; S.deployedOnce = false;
    S.handsOn = false; S.trucksSpawned = 0;
    fx.particles.clear(); fx.beams.clear(); fx.light.off();
    if (muzzle) muzzle.intensity = 0;
    timers.length = 0;
  }
  return {
    S, fx, update, obstacles, punch, pinsWanted, drawMap, reset, removeHeli, coverAt, hitChance, damageVehicle: damageCar, shootFrom,
    get active() { return S.active; }, get heli() { return S.heli; }, get trucks() { return S.trucks; }, get officers() { return S.officers; },
    get sirenLevel() { return S.sirenLevel; },
    get lights() { return [fx.light.spot, muzzle].filter(Boolean); },
    warm, warmPrograms,                // (the SERT / POLAIR shader warm-up from 2 stars: stats, and tools/perf can run it)
    remoteHeli, remoteHeliSpin,        // (another player's POLAIR, online: src/multiplayer/npcs.js)
    debug: { spawnHeli, spawnTruck, spawnOfficer, deploy, heliSeesPlayer, clearLine, damageCar, carState, fire, slotFor, prewarm, activate, activateAir, heliGunner,
      buildHeightGrid, tallestNear, truckContacts, clearSpot },
  };
}
