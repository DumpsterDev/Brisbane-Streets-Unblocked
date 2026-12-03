// The Bus Grand Prix (the owner, 2026-10-28 / 2026-10-31): you at the wheel of a Brisbane bus against a pack of AI buses
// round the CBD streets - a two-abreast start grid, a countdown, positions, three laps and a flag. Solo only for now
// (the owner: "not for online"): src/sim/netkinds.js event:bus_race is 'local' by that decision; a room-run race comes
// later.
//
// The course: the road graph pathed through RACE.ANCHORS (Dijkstra over W.roads, one-way respected; build/route_probe.mjs
// lists the roads for a set of anchors) - a 2.9 km lap: Adelaide, Edward, Alice and George Streets, round by North Quay,
// William and Elizabeth Streets, nine corners - resampled every 6 m with a RACING LINE (racingLine) and a corner radius
// per point (finishCourse). Every bus (the AI and yours) drives the shared vehicle model (src/sim/drive.js driveVehicle)
// on RACE_PROFILE - a bus with a sports car's engine and brakes (the owner, 2026-10-31: "fast as a sport car"). Bus on
// bus is resolved here: three circles along each bus, pushed apart, SLIPPERY at speed (the owner: the hits must not
// kill a speeding bus's momentum), a mere rub in a slow corner crowd.
//
// The suspension (the owner, 2026-10-31, third go: "there IS suspension, but so soft and so late it's not rigid - the
// whole body moves like jelly, real physics, so it looks funny"): the driving physics are a bus's; the BODY sits on
// springs far too soft for it, lightly damped, so it answers late and keeps rocking. Weight transfer (brake: nose down,
// throttle: nose up, corner: lean out and slide sideways on the springs), the road (a patch, a gutter, a join every
// few dozen metres: a jolt, harder at speed), a hit (a kick), all into one pitch / roll / heave spring-damper per bus,
// applied after the drive model's own pose, pivoting on the wheels that stay down (suspensionStep). The pack's
// liveries: one texture, each bus's own hue (uHue rotates the saturated pixels only - the yellow and blue bands turn,
// white and glass stay) and its own route number and destination on the signs.
//
// The AI (the owner: "smart, challenging, they know the path"): the course carries a RACING LINE - an elastic band
// pulled straight through the street's usable width (out, in, out through every corner) - and every bus runs it with
// a small offset of its own, reads the line's bends ahead (a corner speed planner: the tyres' speed for each bend and
// the braking to reach it), and only leaves the line to pass a slower bus on the freer side.
//
// Phones: ten AI buses, not twenty (LITE / TOUCH: ctx.phone); the Scania tiers and its far version do the rest.
import * as THREE from '../vendor/three/three.module.js';
import { makeVehicleFromAsset, disposeVehicle } from './assets.js';
import { setBusDisplay } from './bus-signs.js';
import { driveVehicle, BUS_PROFILE, poseVehicle } from './busjack.js';
import { createRaceCam } from './racecam.js';   // the broadcast camera director (?director=1 on the try link, F9 in the race)
import { addVehicleCollider } from './vehicle-contact.js';   // (the parked cars' colliders, put back after the race)

export const RACE = Object.freeze({
  // the City to South Bank grand prix (the owner, 2026-10-31: "a race around the city going to South Bank, more lefts and
  // rights"): King George Square, Adelaide / Edward / Queen / Alice Streets, up onto the Riverside Expressway and off at
  // Turbot, George and Roma Streets, over the William Jolly Bridge, Grey / Peel / Merivale / Ernest / Vulture / Tribune /
  // Little Stanley Streets round South Bank, the finish at Stanley Place by the Cultural Centre. The road graph is pathed
  // through these anchors (one-way respected; the William Jolly's eastbound side and the Captain Cook's exits are outside
  // the play area, so the race can't come back: a point-to-point, about 8 km)
  // the CBD Grand Prix (2026-10-31, fourth cut): a 2.9 km lap of the city streets, three times - Adelaide Street past
  // City Hall, right into Edward Street, right into Alice Street along the gardens, right up George Street, left into
  // Adelaide and round by North Quay, William and Elizabeth Streets and George Street back to the line: nine corners a
  // lap. No motorway ramps or bridge decks: the first cut (City Hall to South Bank over the expressway and the William
  // Jolly) jammed the pack in the one-lane ramps. (The third cut's anchor at [120, 560] pathed 140 m up William Street's
  // dead end and back - a hairpin in a stub: build/route_probe.mjs before changing these)
  ANCHORS: [[-40, 90], [144, -57], [300, -30], [450, 520], [-60, 300], [-40, 90]],
  LAPS: 3,
  DRIVE: /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|living_street)$/,
  START: [-419, 32], FINISH: [705, 1506],           // (the first version's expressway-only course: kept for buildDeckCourse)
  ROAD: /Riverside Expressway|Pacific Motorway/,
  N_PC: 20, N_PHONE: 10,                            // AI buses (+ you)
  LANE_W: 3.4, GRID_GAP: 15, GRID_MIN_S: 30, GRID_COL: 2.05,   // the grid: two abreast (the owner), rows this far apart, each column this far off the centre line
  LINE_STEP: 6, LINE_ITERS: 500,                     // the racing line: the course resampled this often, the elastic band pulled this many times
  FINISH_MARGIN: 45,                                // the finish this far before the course's last point
  DECK_Y: 8.4,                                      // the expressway's level deck (9 m): the grid waits for it, not the ramp
  COUNT: 3,                                         // 3, 2, 1, GO
  OFF_COURSE_S: 30, OUT_OF_BUS_S: 25,               // far off the course / out of the bus for this long: the mission fails
  MAX_V: 45,                                        // RACE_PROFILE.maxV (160 km/h)
  CLEAR_M: 14,                                      // the corridor cleared of props and trees: this far from the road's edge
  REC_HZ: 15, REPLAY_FAR_M: 300, SHANE: [-438, 22], // the replay: recorded this often; the flag's button stays until you are this far from the line; "Last race replay" near Shane
});
// the pack's route numbers and where they say they're going (Translink-looking numbers, parody destinations)
const PACK = [
  ['199', 'WEST END'], ['60', 'CITYGLIDER'], ['61', 'CITYGLIDER'], ['66', 'UQ LAKES'], ['111', 'EIGHT MILE PLAINS'],
  ['130', 'ALGESTER'], ['140', 'BROWNS PLAINS'], ['150', 'BROWNS PLAINS'], ['196', 'NEW FARM'], ['385', 'THE GAP'],
  ['412', 'UQ LAKES'], ['330', 'BRACKEN RIDGE'], ['333', 'CHERMSIDE'], ['345', 'ASPLEY'], ['375', 'CHERMSIDE'],
  ['222', 'CARINDALE'], ['29', 'TENERIFFE'], ['100', 'FOREST LAKE'], ['120', 'GARDEN CITY'], ['180', 'GARDEN CITY'],
  ['192', 'WEST END'], ['393', 'TOOWONG'], ['470', 'WESTLAKE'], ['P129', 'PACIFIC MWY'],
];
const VIAS = ['GRAND PRIX', 'NOT IN SERVICE', 'EXPRESS', 'SORRY FULL', 'HOLD ON', 'NO STOPS', 'via STORY BRIDGE', 'LIMITED STOPS'];
// a bus with an electric car's launch (the owner, 2026-10-31: "acceleration as fast as the Tesla" - CAR_PROFILE's 7.5 m/s^2
// off the line, linear fade) but a bus's weight and tyres (the owner: the fourth cut's 7 t, 15 m/s^2 bus was "so light,
// flying"): 150 km/h, brakes that bite, a bus's steering pace. The drive model's own body roll / pitch left tiny: the
// suspension rig below does the body
export const RACE_PROFILE = Object.freeze({ ...BUS_PROFILE, maxV: 45, accel: 15, accelCurve: 1.0, brake: 19, brakeRamp: 7, coast: 0.6,   // (the owner, sixth cut: "accelerate faster, and a good brake" - 0-100 in ~2.5 s, stops from 100 in ~2 s)
  latAcc: 16, maxSteer: 0.55, steerFade: 0.3, steerFadeV: 60, steerRate: 5, slipGrip: 13, yawDamp: 3.2, mass: 12,   // (a racing game's tyres: grip to lean on, a slide that comes back)
  roll: 0.002, maxRoll: 0.012, pitch: 0.0008, maxPitch: 0.006, camDist: 10.5, camHeight: 3 });
// the body on springs far too soft for a bus: the spring (per second squared: ~0.8 Hz, a bus body's own is ~1.5) and the
// damping (a quarter of critical: it answers late and rocks three or four times), how much pitch a m/s^2 of braking or
// throttle gives (rad), how much roll a m/s^2 sideways gives, the caps, a hit's kick, the road's bumps, the sideways
// slide of the body as it rolls
const SUSP = Object.freeze({   // (the owner, sixth cut: "50% less wobbly - the tyres on the ground, the body moves a little, like a real car")
  k: 26, c: 2.3, pitchA: 0.006, pitchMax: 0.09, rollA: 0.011, rollMax: 0.12, heaveK: 30, heaveC: 2.8,
  kickPitch: 0.05, kickRoll: 0.07, kickHeave: 0.12,
  bumpEvery: 30, bumpHeave: 0.3, bumpPitch: 0.17, bumpRoll: 0.24,   // a patch, a gutter, a join every so many metres (randomised), the jolt it gives at speed
  sway: 0.45,                                                       // the body slides sideways on the springs as it rolls (m per rad)
});
const _p = new THREE.Vector3(), _c = new THREE.Vector3();
// the AI pack rides the racing line on RAILS, the way racing games run their packs: a speed model (the engine's launch,
// the brakes, the corner speeds read off the line's radii, a following distance, a pass when blocked) and a lateral
// position eased toward the line plus its offsets, clamped to the road - never off it, never spun, never stalled. The
// drive model is yours alone. AI_GRIP: the sideways g the pack corners at (yours is RACE_PROFILE.latAcc)
const AI_GRIP = 12.5, AI_BRAKE = 17, AI_SHARP = 9.5;

// ---------------------------------------------------------------- the jelly shader (shared program, per-bus uniforms)
const JELLY_VERT = `
uniform vec4 uJelly;   // x: sideways bend (m at the ends), y: squash (+ = taller), z: lean with height (m at the roof), w: wobble amplitude (m)
uniform float uPhase;  // the wobble's phase
uniform vec4 uDims;    // x: the body's centre along its length, y: half its length, z: its floor (y), w: its height
vec3 jelly(vec3 p) {
  float u = clamp((p.x - uDims.x) / max(uDims.y, 0.1), -1.2, 1.2);
  float h = clamp((p.y - uDims.z) / max(uDims.w, 0.1), 0.0, 1.0);
  p.z += uJelly.x * (u * u - 0.33) + uJelly.z * h + uJelly.w * sin(u * 5.5 + uPhase) * (0.35 + 0.65 * h);
  p.y = uDims.z + (p.y - uDims.z) * (1.0 + uJelly.y * (0.45 + 0.55 * h)) + uJelly.w * 0.35 * sin(u * 4.0 + uPhase * 1.3) * h;
  return p;
}`;
const HUE_FRAG = `
uniform float uHue;    // radians: how far round the colour wheel this bus's livery turns (its saturated pixels only)
vec3 hueTurn(vec3 c, float a) {
  const vec3 k = vec3(0.57735);
  float cs = cos(a), sn = sin(a);
  return c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
}`;
function jellyMaterial(src, own, tint) {
  const m = src.clone();
  m.name = src.name;
  const uJelly = { value: new THREE.Vector4() }, uPhase = { value: 0 }, uDims = { value: new THREE.Vector4(0, 5.5, 0, 3) }, uHue = { value: 0 };
  const prev = src.onBeforeCompile;   // (the Scania glass pass has one: the see-through test)
  m.onBeforeCompile = sh => {
    if (prev) prev(sh);
    sh.uniforms.uJelly = uJelly; sh.uniforms.uPhase = uPhase; sh.uniforms.uDims = uDims; sh.uniforms.uHue = uHue;
    if (tint) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>' + HUE_FRAG)
        .replace('#include <map_fragment>', '#include <map_fragment>\n{ float mx = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)), mn = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)); float sat = mx > 0.001 ? (mx - mn) / mx : 0.0; if (sat > 0.3 && mx > 0.2) diffuseColor.rgb = clamp(hueTurn(diffuseColor.rgb, uHue), 0.0, 1.0); }');
    }
  };
  const key = (src.customProgramCacheKey ? src.customProgramCacheKey() : src.type) + (tint ? '-race-hue-v2' : '-race-v2');
  m.customProgramCacheKey = () => key;
  m.userData.jelly = { uJelly, uPhase, uDims, uHue };
  own.push(m);
  return m;
}
/** The bus's Scania materials (near, glass, interior, far) replaced by its own jelly copies; -> the uniform sets */
function jellyfy(mesh, hue) {
  const own = mesh.userData.owned || (mesh.userData.owned = []), copies = new Map(), sets = [];
  let dims = null;
  mesh.traverse(o => {
    if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
    const src = o.material; if (!/Scania/i.test(src.name || '')) return;
    if (!dims && o.geometry && !/_glass$|^far_/.test(o.name) && !/interior/i.test(src.name)) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox; dims = [(b.min.x + b.max.x) / 2, (b.max.x - b.min.x) / 2, b.min.y, b.max.y - b.min.y];
    }
    let m = copies.get(src);
    if (!m) { m = jellyMaterial(src, own, !/interior/i.test(src.name)); copies.set(src, m); sets.push(m.userData.jelly); }
    o.material = m;
  });
  for (const s of sets) { if (dims) s.uDims.value.set(dims[0], dims[1], dims[2], dims[3]); s.uHue.value = hue; }
  return sets;
}

export function createBusRace(ctx) {
  // ctx: { scene, camera, traffic, world, player, crime, crowd, phone, sfx, toast, teleport(x, z, heading) }
  const { scene, player } = ctx;
  const S = { resetLog: [],
    active: false, phase: 'idle',    // idle | grid | count | race | done
    course: null, buses: [], me: null, sets: new Map(),   // car record -> its jelly uniform sets
    t: 0, count: 0, total: 0, pos: 0, finished: 0, order: [], result: null,
    offT: 0, outT: 0, hidden: null, crowdWas: null, goT: 0,
    contacts: new Map(), directorOn: false, fovWas: 0,
  };
  const env = {
    get col() { return ctx.world?.col; }, walkable: (x, z) => !ctx.world?.LY || ctx.world.LY.walkable(x, z),
    groundY: (x, z) => ctx.world?.LY?.groundY?.(x, z) ?? ctx.groundY?.(x, z) ?? 0, get decks() { return ctx.world?.decks; }, sfx: null,
  };

  // ---------------------------------------------------------------- the camera director (src/racecam.js)
  const director = createRaceCam({ world: ctx.world, race: { course: () => S.course, sample: (s, h) => sample(s, h), project: (x, z, h) => project(x, z, h), lapS: b => lapS(b), get buses() { return S.buses; }, get me() { return S.me; }, get active() { return S.active; }, contacts: S.contacts } });
  function setDirector(on) {
    on = !!on && S.active;
    if (on === S.directorOn) return;
    S.directorOn = on;
    if (on) { S.fovWas = ctx.camera?.fov || 0; director.begin(); ctx.setCamera?.((camera, dt) => director.frame(camera, dt)); ctx.toast?.('Auto camera on · F9 for the driving camera', 2.5); }
    else { ctx.setCamera?.(null); if (ctx.camera && S.fovWas) { ctx.camera.fov = S.fovWas; ctx.camera.updateProjectionMatrix(); } if (S.active) ctx.toast?.('Driving camera · F9 for the auto camera', 2); }
  }
  if (typeof addEventListener === 'function') addEventListener('keydown', e => { if (e.code === 'F9' && !e.repeat && S.active) { e.preventDefault(); setDirector(!S.directorOn); } });

  // ---------------------------------------------------------------- the course
  // height of a course point: the ground, or an elevated way's deck from the flow graph (the same heights the deck
  // surface uses: roadnet.js deckAt)
  function wayY(way, x, z) {
    const gy = ctx.groundY ? ctx.groundY(x, z) : 0;
    if (!(way.layer > 0 || way.bridge)) return gy;
    const F = ctx.traffic?.RN?.flow; if (!F) return gy;
    let best = null, bd = 400, bt = 0, bi = 0;
    for (const e of F.edges) {
      if (!e.road || e.road.id !== way.id || !e.ys) continue;
      const P = e.pts;
      for (let i = 0; i < P.length - 1; i++) {
        const a = P[i], b = P[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez || 1e-6;
        let t = ((x - a[0]) * ex + (z - a[1]) * ez) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a[0] + ex * t - x, pz = a[1] + ez * t - z, d2 = px * px + pz * pz;
        if (d2 < bd) { bd = d2; best = e; bt = t; bi = i; }
      }
    }
    if (!best) return gy + (way.layer || 1) * 4.5;
    return best.ys[bi] + (best.ys[bi + 1] - best.ys[bi]) * bt;
  }
  function buildStreetCourse(anchors) {
    const W = ctx.W; if (!W?.roads) return null;
    const ways = W.roads.filter(r => r.play && RACE.DRIVE.test(r.hw) && !r.area && r.nodes && r.pts && r.nodes.length === r.pts.length && r.pts.length >= 2);
    const adj = new Map(), pos = new Map();
    const add = (a, b, w, i0, i1, len) => { let l = adj.get(a); if (!l) adj.set(a, l = []); l.push({ to: b, w, i0, i1, len }); };
    for (const r of ways) for (let i = 0; i < r.nodes.length - 1; i++) {
      const a = r.nodes[i], b = r.nodes[i + 1], len = Math.hypot(r.pts[i + 1][0] - r.pts[i][0], r.pts[i + 1][1] - r.pts[i][1]);
      pos.set(a, r.pts[i]); pos.set(b, r.pts[i + 1]);
      add(a, b, r, i, i + 1, len); if (!r.oneway) add(b, a, r, i + 1, i, len);
    }
    const nearest = (x, z) => { let best = null, bd = 1e18; for (const [id, p] of pos) { const d = (p[0] - x) * (p[0] - x) + (p[1] - z) * (p[1] - z); if (d < bd) { bd = d; best = id; } } return best; };
    const dijkstra = (src, dst) => {
      const dist = new Map([[src, 0]]), prev = new Map(), done = new Set(); const open = [[0, src]];
      while (open.length) {
        let k = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[k][0]) k = i;
        const [d, u] = open[k]; open[k] = open[open.length - 1]; open.pop();
        if (done.has(u)) continue; done.add(u); if (u === dst) break;
        for (const e of adj.get(u) || []) { const nd = d + e.len; if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { u, e }); open.push([nd, e.to]); } }
      }
      if (!dist.has(dst)) return null;
      const path = []; let u = dst; while (u !== src) { const p = prev.get(u); path.push(p.e); u = p.u; } return path.reverse();
    };
    const pts = [], ys = [], nls = [], wides = [];
    const wideOf = w => !/_link$|^motorway$|^trunk$/.test(w.hw) && !(w.layer > 0 || w.bridge);   // (the whole street for the race: parking lanes and all)
    for (let k = 0; k < anchors.length - 1; k++) {
      const path = dijkstra(nearest(anchors[k][0], anchors[k][1]), nearest(anchors[k + 1][0], anchors[k + 1][1]));
      if (!path) { console.warn('bus race: no road from', anchors[k], 'to', anchors[k + 1]); return null; }
      for (const e of path) {
        const w = e.w, nl = Math.max(1, Math.min(5, w.lanes || 2)), wide = wideOf(w);
        if (!pts.length) { const p = w.pts[e.i0]; pts.push(p); ys.push(wayY(w, p[0], p[1])); nls.push(nl); wides.push(wide); }
        const p = w.pts[e.i1]; pts.push(p); ys.push(wayY(w, p[0], p[1])); nls.push(nl); wides.push(wide);
      }
    }
    if (pts.length < 10) return null;
    // the course polyline: points closer than 2 m merged (junction stubs), then the arc lengths
    const P = [pts[0]], Y = [ys[0]], N = [nls[0]], WD = [wides[0]];
    for (let i = 1; i < pts.length; i++) { const q = P[P.length - 1]; if (Math.hypot(pts[i][0] - q[0], pts[i][1] - q[1]) < 2) { N[N.length - 1] = Math.min(N[N.length - 1], nls[i]); WD[WD.length - 1] = WD[WD.length - 1] && wides[i]; continue; } P.push(pts[i]); Y.push(ys[i]); N.push(nls[i]); WD.push(wides[i]); }
    const loop = Math.hypot(P[P.length - 1][0] - P[0][0], P[P.length - 1][1] - P[0][1]) < 40;
    if (loop) { P.push(P[0]); Y.push(Y[0]); N.push(N[0]); WD.push(WD[0]); }
    return finishCourse(P, Y, N, WD, loop);
  }
  /** the course polyline resampled every LINE_STEP m (the road's nodes are 2 m to 100 m apart), with the arc lengths and
   *  the racing line, -> the course record */
  function finishCourse(P0, Y0, N0, WD0, loop) {
    const P = [], Y = [], N = [], WD = [];
    for (let i = 0; i < P0.length - 1; i++) {
      const a = P0[i], b = P0[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.round(l / RACE.LINE_STEP));
      const nl = Math.min(N0[i], N0[i + 1]), wide = WD0[i] && WD0[i + 1];
      for (let j = 0; j < k; j++) { const t = j / k; P.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); Y.push(Y0[i] + (Y0[i + 1] - Y0[i]) * t); N.push(j ? nl : N0[i]); WD.push(j ? wide : WD0[i]); }
    }
    P.push(P0[P0.length - 1]); Y.push(Y0[Y0.length - 1]); N.push(N0[N0.length - 1]); WD.push(WD0[WD0.length - 1]);
    const cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const len = cum[cum.length - 1], laps = loop ? RACE.LAPS : 1;
    const line = racingLine(P, N, WD, loop);
    // the bend at each point of the line (the turn between the chords in and out, over their mean length) as a radius,
    // floored at the bus's own lock (6 m wheelbase at 0.55 rad: ~10 m); Infinity on a straight. Fixed to the course, so
    // every bus brakes for the same corner at the same place (a planner chording from the bus's own position saw the
    // corner jump about as it moved)
    const n = P.length, m = loop ? n - 1 : n, rad = new Float64Array(n).fill(Infinity);
    const lp = i => { const k = loop ? ((i % m) + m) % m : Math.max(0, Math.min(n - 1, i)); const a = P[k], b = P[Math.min(n - 1, k + 1)], c = P[Math.max(0, k - 1)]; let dx = b[0] - c[0], dz = b[1] - c[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; return [a[0] - dz * line[k], a[1] + dx * line[k]]; };
    for (let i = loop ? 0 : 1; i < (loop ? m : n - 1); i++) {
      const a = lp(i - 1), b = lp(i), c = lp(i + 1), h0 = Math.atan2(b[0] - a[0], b[1] - a[1]), h1 = Math.atan2(c[0] - b[0], c[1] - b[1]);
      let t = h1 - h0; while (t > Math.PI) t -= 2 * Math.PI; while (t < -Math.PI) t += 2 * Math.PI;
      const step = (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])) / 2, ang = Math.abs(t);
      if (ang > 0.01) rad[i] = Math.max(10, step / ang);
    }
    if (loop) rad[n - 1] = rad[0];
    return { pts: P, ys: Y, nls: N, wides: WD, cum, len, loop, laps, line, rad, finish: laps * len - (loop ? 0 : RACE.FINISH_MARGIN), street: true };
  }
  /** the racing line: a lateral offset per course point (+ = left of travel), an elastic band pulled straight inside the
   *  street's usable width - it goes out before a corner, clips the inside, runs out again - the line the AI drives and
   *  reads its corner speeds from */
  function racingLine(P, N, WD, loop) {
    const n = P.length, m = loop ? n - 1 : n, lat = new Float64Array(n), nx = new Float64Array(n), nz = new Float64Array(n), lim = new Float64Array(n);
    const at = i => P[loop ? ((i % m) + m) % m : Math.max(0, Math.min(n - 1, i))];
    for (let i = 0; i < n; i++) {
      const a = at(i - 1), b = at(i + 1); let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      nx[i] = -tz; nz[i] = tx; lim[i] = Math.max(0, halfW(N[i], WD[i]) - 1.35);
    }
    const qx = i => { const k = loop ? ((i % m) + m) % m : Math.max(0, Math.min(n - 1, i)); return P[k][0] + nx[k] * lat[k]; };
    const qz = i => { const k = loop ? ((i % m) + m) % m : Math.max(0, Math.min(n - 1, i)); return P[k][1] + nz[k] * lat[k]; };
    for (let it = 0; it < RACE.LINE_ITERS; it++) {
      for (let i = loop ? 0 : 1; i < (loop ? m : n - 1); i++) {
        const mx = (qx(i - 1) + qx(i + 1)) / 2, mz = (qz(i - 1) + qz(i + 1)) / 2;   // where the straight between the neighbours crosses this point's normal
        const want = (mx - P[i][0]) * nx[i] + (mz - P[i][1]) * nz[i];
        lat[i] = Math.max(-lim[i], Math.min(lim[i], lat[i] + (want - lat[i]) * 0.6));
      }
    }
    if (loop) lat[n - 1] = lat[0];
    return lat;
  }
  function buildCourse() { return buildStreetCourse(RACE.ANCHORS) || buildDeckCourse(); }
  function buildDeckCourse() {
    const F = ctx.traffic?.RN?.flow; if (!F || !F.edges?.length) return null;
    const E = F.edges, ok = e => e.kind === 0 && e.road && RACE.ROAD.test(e.road.name || '');
    const mid = e => Math.floor((e.nl || 1) / 2);
    let best = null, bd = 1e9;
    for (const e of E) {
      if (!ok(e) || (e.lane || 0) !== mid(e)) continue;
      const p = e.pts[0], d = Math.hypot(p[0] - RACE.START[0], p[1] - RACE.START[1]);
      if (d < bd) { bd = d; best = e; }
    }
    if (!best || bd > 120) return null;
    const pts = [], ys = [], nls = [], seen = new Set();
    let cur = best, total = 0;
    while (cur && !seen.has(cur.i) && total < 2600) {
      seen.add(cur.i);
      for (let i = 0; i < cur.pts.length; i++) {
        if (i === 0 && pts.length) continue;
        pts.push(cur.pts[i]); nls.push(cur.nl || 3);
        ys.push(cur.ys ? cur.ys[i] : cur.y0 + (cur.y1 - cur.y0) * ((cur.cum?.[i] || 0) / (cur.len || 1)));
      }
      total += cur.len;
      const last = cur.pts[cur.pts.length - 1];
      if (Math.hypot(last[0] - RACE.FINISH[0], last[1] - RACE.FINISH[1]) < 60) break;
      // the next lane edge: straight on, or through a junction connector (kind 1, no road name) to the lane beyond it
      let nxt = null, via = null, score = -1e9;
      const consider = (e, v) => {
        if (!ok(e) || seen.has(e.i)) return;
        const q = e.pts[e.pts.length - 1];
        const sc = -Math.hypot(q[0] - RACE.FINISH[0], q[1] - RACE.FINISH[1]) - 25 * Math.abs((e.lane || 0) - mid(e)) - (v ? 1 : 0);
        if (sc > score) { score = sc; nxt = e; via = v; }
      };
      for (const j of cur.out) {
        const e = E[j];
        if (e.kind === 0) consider(e, null);
        else if (!seen.has(e.i)) for (const k of e.out) consider(E[k], e);
      }
      if (via) {   // the connector's own points, then on
        seen.add(via.i);
        for (let i = 1; i < via.pts.length; i++) { pts.push(via.pts[i]); nls.push(via.nl || cur.nl || 3); ys.push(via.ys ? via.ys[i] : via.y0 + (via.y1 - via.y0) * ((via.cum?.[i] || 0) / (via.len || 1))); }
        total += via.len;
      }
      cur = nxt;
    }
    if (pts.length < 4 || total < 600) return null;
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, ys, nls, cum, len: cum[cum.length - 1], finish: cum[cum.length - 1] - RACE.FINISH_MARGIN };
  }
  const _o = { x: 0, z: 0, y: 0, dx: 0, dz: 1, nl: 3, wide: false, seg: 0, lat: 0, lx: 0, lz: 0 };
  /** the course at arc length s -> { x, z, y, dx, dz, nl, wide, seg, lat (the racing line's offset), lx, lz (the line's point) } (one shared object) */
  function sample(s, hint = 0) {
    const C = S.course, P = C.pts, K = C.cum, n = P.length;
    s = C.loop ? ((s % C.len) + C.len) % C.len : Math.max(0, Math.min(C.len, s));
    let i = hint < n - 1 ? hint : 0; if (K[i] > s) i = 0;
    while (i < n - 2 && K[i + 1] < s) i++;
    const a = P[i], b = P[i + 1], l = (K[i + 1] - K[i]) || 1e-6, t = Math.max(0, Math.min(1, (s - K[i]) / l));
    _o.x = a[0] + (b[0] - a[0]) * t; _o.z = a[1] + (b[1] - a[1]) * t; _o.y = C.ys[i] + (C.ys[i + 1] - C.ys[i]) * t;
    _o.dx = (b[0] - a[0]) / l; _o.dz = (b[1] - a[1]) / l; _o.nl = Math.min(C.nls[i], C.nls[i + 1]); _o.wide = !!(C.wides && C.wides[i] && C.wides[i + 1]); _o.seg = i;
    _o.lat = C.line ? C.line[i] + (C.line[i + 1] - C.line[i]) * t : 0; _o.lx = _o.x - _o.dz * _o.lat; _o.lz = _o.z + _o.dx * _o.lat;
    return _o;
  }
  const _q = { s: 0, d: 0, seg: 0 };
  /** where (x, z) is along the course -> { s, d (sideways, + = left of travel), seg }; hint: the last segment */
  function project(x, z, hint = 0) {
    const C = S.course, P = C.pts, K = C.cum, n = P.length;
    let bi = 0, bt = 0, bd = 1e18;
    const scan = (i0, i1) => {
      for (let i = Math.max(0, i0); i < Math.min(n - 1, i1); i++) {
        const a = P[i], b = P[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez || 1e-6;
        let t = ((x - a[0]) * ex + (z - a[1]) * ez) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a[0] + ex * t - x, pz = a[1] + ez * t - z, d2 = px * px + pz * pz;
        if (d2 < bd) { bd = d2; bi = i; bt = t; }
      }
    };
    scan(hint - 6, hint + 8);
    if (C.loop && (hint < 6 || hint > n - 9)) { scan(0, 8); scan(n - 9, n); }
    if (bd > 30 * 30) { bd = 1e18; scan(0, n); }   // (far from the hint: the whole course)
    const a = P[bi], b = P[bi + 1], l = (K[bi + 1] - K[bi]) || 1e-6, dx = (b[0] - a[0]) / l, dz = (b[1] - a[1]) / l;
    const cx = a[0] + (b[0] - a[0]) * bt, cz = a[1] + (b[1] - a[1]) * bt;
    _q.s = K[bi] + l * bt; _q.d = -(x - cx) * dz + (z - cz) * dx; _q.seg = bi;   // (left of travel: the normal (-dz, dx))
    return _q;
  }
  /** a bus's progress from its projection: on a loop the lap counted at the seam; b.s = laps done x the lap + where it is */
  function progress(b, pr) {
    const C = S.course;
    if (!C.loop) { b.s = pr.s; return; }
    if (b.sl != null) { const d = pr.s - b.sl; if (d < -C.len * 0.5) b.lap = (b.lap || 0) + 1; else if (d > C.len * 0.5) b.lap = Math.max(0, (b.lap || 0) - 1); }
    b.sl = pr.s; b.s = (b.lap || 0) * C.len + pr.s;
  }
  const lapS = b => (S.course?.loop ? ((b.s % S.course.len) + S.course.len) % S.course.len : b.s);
  const halfW = (nl, wide = false) => wide ? Math.max(2.4, (Math.max(nl, 3) * RACE.LANE_W) / 2 - 1.1) : Math.max(0.3, (nl * RACE.LANE_W) / 2 - 1.6);   // how far from the centre line a bus may run: a city street the whole road, a ramp or a deck its lanes only

  // ---------------------------------------------------------------- the buses
  function spawnBus(i, s, lat, isMe) {
    const mesh = makeVehicleFromAsset('bus', 0xf4f4f4); if (!mesh) return null;
    const q = sample(s), nx = -q.dz, nz = q.dx, x = q.x + nx * lat, z = q.z + nz * lat, heading = Math.atan2(q.dx, q.dz);
    mesh.position.set(x, q.y, z); mesh.rotation.y = heading; scene.add(mesh);
    const route = PACK[(i * 7 + (isMe ? 3 : 0)) % PACK.length], hue = isMe ? 0 : ((i * 2.399) % (Math.PI * 2));   // (the golden angle: 20 distinct liveries)
    setBusDisplay(mesh, { num: route[0], dest: isMe ? 'YOU' : route[1], via: VIAS[i % VIAS.length], fleet: 'GP ' + String(100 + i) });
    const car = {
      mesh, type: 'bus', len: mesh.userData.len || 11.2, wid: mesh.userData.wid || 2.57, profile: RACE_PROFILE,
      x, z, y: q.y, heading, v: 0, vs: 0, steer: 0, slope: 0, onDeck: true, deckRoad: null, police: false, t: 0, raceSmoke: true,   // (raceSmoke: tyre marks and smoke when it slides - src/drift.js via src/sim/burnout.js canBurn)
      s, sl: s, lap: 0, seg: q.seg, lat, finished: false, finishT: 0, place: 0, me: !!isMe, num: route[0],
      // the AI: its lane (eased), its offset from the racing line (its own small one + the pass it is making), its pace and nerve (a spread: the pack strings out, the quick ones are quick), its reaction at GO
      ai: isMe ? null : { lat, base: ((i * 7) % 5 - 2) * 0.3, off: 0, offE: 0, speedK: 1.0 + (i % 5) * 0.03 + ((i * 37) % 11) * 0.004, nerve: 1.0 + ((i * 53) % 10) * 0.015, react: 0.1 + (i % 10) * 0.12, changeT: 3 + (i % 4) * 0.5, gapK: 0.5 + ((i * 17) % 7) * 0.04, stuckT: 0, revT: 0 },
      jelly: { pitch: 0, pitchV: 0, roll: 0, rollV: 0, heave: 0, heaveV: 0, vPrev: 0, hPrev: heading, bumpS: s + 12 },
    };
    if (!isMe) car.maxV = RACE_PROFILE.maxV * car.ai.speedK;
    S.sets.set(car, jellyfy(mesh, hue));
    return car;
  }
  /** where the grid starts: the first point past GRID_MIN_S where the deck is up at its level height and three lanes wide */
  function gridStart() {
    const C = S.course, n = C.pts.length;
    if (C.street) return RACE.GRID_MIN_S;
    const flat = i => { for (let j = i; j < n && C.cum[j] < C.cum[i] + 130; j++) if (Math.abs(C.ys[j] - C.ys[i]) > 0.7 || C.nls[j] < 3) return false; return true; };
    for (let i = 0; i < n - 1; i++) if (C.cum[i] >= RACE.GRID_MIN_S && C.ys[i] >= RACE.DECK_Y && flat(i)) return C.cum[i] + 4;
    return RACE.GRID_MIN_S;
  }
  function spawnPack(n) {
    // two abreast, every row straight and square to the road, GRID_GAP apart (a bus is 11 m: 4 m of air between rows);
    // the AI fills the grid from the front, you start at the back row
    const s0 = gridStart(), cols = [-RACE.GRID_COL, RACE.GRID_COL], per = cols.length;
    let row = 0, k = 1, i = 0;
    const rowsTotal = Math.ceil((n + 1) / per);
    while (i < n) {
      const s = s0 + (rowsTotal - 1 - row) * RACE.GRID_GAP;
      if (!(row === 0 && k === 0)) { const b = spawnBus(i, s, cols[k], false); if (b) { S.buses.push(b); i++; } }
      if (++k === per) { k = 0; row++; }
    }
    S.me = spawnBus(n, s0, cols[0], true);
  }
  function takeTheWheel() {
    const me = S.me; if (!me) return false;
    if (player.driving) ctx.crime?.exitCar?.();
    if (ctx.teleport) ctx.teleport(me.x, me.z, me.heading);
    const ok = ctx.crime?.takeWheel?.(me);
    if (ok) { me.maxV = undefined; me.profile = RACE_PROFILE; me.hudBrand = 'BUS GRAND PRIX · your bus'; me.route = { sign: me.num + ' GRAND PRIX' }; camBehind(); }
    return !!ok;
  }
  /** the camera straight behind your bus (a look angle held from before, a phone's thumb on the look pad: dropped) */
  function camBehind() {
    const c = ctx.cam, me = S.me; if (!c || !me) return;
    c.yaw = me.heading; c.lastHeading = me.heading; c.lookIdle = Infinity; c.behindHeld = false; c.snap = true;
    c.x = me.x - Math.sin(me.heading) * 10; c.z = me.z - Math.cos(me.heading) * 10; c.y = (me.y || 0) + 3.5;
  }
  // the city stood down for the race: the street traffic and the deck flows hidden (main.js skips their update), the
  // GPU crowd off, nobody wanted; put back at the end
  function quiet(on) {
    const T = ctx.traffic;
    if (on) {
      S.hidden = [];
      for (const c of T?.cars || []) if (c.mesh && c.mesh.visible) { c.mesh.visible = false; S.hidden.push(c.mesh); }
      for (const f of T?.flows || []) if (f.mesh && f.mesh.visible) { f.mesh.visible = false; S.hidden.push(f.mesh); }
      // the parked cars (traffic.visual, main.js): hidden, their colliders out (a race down a street of parked cars is not a race)
      S.parked = [];
      for (const p of T?.visual || []) { if (p.mesh && p.mesh.visible) { p.mesh.visible = false; S.hidden.push(p.mesh); } if (p.box) { ctx.world?.col?.remove?.(p.box); p.box = null; S.parked.push(p); } }
      ctx.crime?.raceMode?.(true);   // (no crime for the race: no stars, no police, no radio calls, whatever gets hit)
      // the corridor cleared (the owner: "the whole path clear, no collisions; remove all the trees - they block the view"):
      // every knockable prop within RACE.CLEAR_M of the course, trees and all, hidden with its colliders out (src/knock.js)
      try { S.cleared = zoneClear(); } catch (e) { console.warn('bus race: zoneClear', e); }
      if (ctx.crowd?.setOn) { S.crowdWas = ctx.crowd.on !== false; ctx.crowd.setOn(false); }
      // the people near you: parked far away for the race (main.js skips their update), put back after
      S.pedsAway = [];
      for (const p of ctx.peds?.list || []) { S.pedsAway.push([p, p.x, p.z]); p.x = 1e5 + S.pedsAway.length * 3; p.z = 1e5; if (p.h?.root) p.h.root.visible = false; }
      ctx.crime?.clearWanted?.();
    } else {
      for (const m of S.hidden || []) m.visible = true;
      S.hidden = null;
      const col = ctx.world?.col;
      for (const p of S.parked || []) if (col && !p.box) p.box = addVehicleCollider(col, { x: p.x, z: p.z, heading: p.ry, len: p.len, wid: p.wid, outline: p.mesh?.userData?.outline });
      S.parked = null;
      ctx.crime?.raceMode?.(false);
      try { zoneRestore(); } catch (e) { console.warn('bus race: zoneRestore', e); }
      for (const [p, x, z] of S.pedsAway || []) { p.x = x; p.z = z; if (p.h?.root) p.h.root.visible = true; }
      S.pedsAway = null;
      if (ctx.crowd?.setOn && S.crowdWas !== null) { ctx.crowd.setOn(S.crowdWas !== false); S.crowdWas = null; }
    }
  }

  // ---------------------------------------------------------------- the AI
  const _in = { throttle: false, brake: false, steerIn: 0, handbrake: false, feel: false };
  function aheadOf(b, band = 2.3, range = 60) {
    let best = null, bg = range;
    for (const o of S.buses) { if (o === b) continue; const g = o.s - b.s; if (g > 0.5 && g < bg && Math.abs(o.lat - b.lat) < band) { bg = g; best = o; } }
    if (S.me && S.me !== b) { const g = S.me.s - b.s; if (g > 0.5 && g < bg && Math.abs(S.me.lat - b.lat) < band) { bg = g; best = S.me; } }
    return best ? { o: best, gap: bg - (best.len + b.len) / 2 } : null;
  }
  // ---------------------------------------------------------------- the corridor cleared (the owner: "the whole path clear, no
  // collisions; remove all the trees - they block the view"): every knockable prop (src/knock.js KNOCK records: trees,
  // bollards, signs, bins, poles, the lot) within CLEAR_M of the road's edge hidden with its colliders out - no stand-in,
  // no physics, nothing in the way - and back as it was after the race. Done from here, on the knock system's own
  // primitives (_hide / _unhide / respawn): src/knock.js is part of the city bake's fingerprint and stays untouched.
  // A prop whose cell streams in during the race is hidden as it binds (zoneTick, from update()); a cell streamed out
  // and back gets its prop hidden again
  function zoneClear() {
    const K = ctx.knock; if (!K || !K.recs) return 0;
    zoneRestore();
    const Z = S.zone = { hidden: [], pending: [] };
    for (const rec of K.recs) { if (rec.down || !inCorridor(rec.x, rec.z)) continue; if (rec.bound) zoneHide(rec); else Z.pending.push(rec); }
    return Z.hidden.length;
  }
  function zoneHide(rec) {
    const K = ctx.knock;
    for (const slot of rec.slots || []) if (slot.live) { K.ctx?.col?.remove?.(slot.o); slot.live = false; slot.owner = rec; }
    K._hide(rec); K._lightsOff?.(rec);
    rec.down = true; rec.frozen = true; rec.standin = null; rec.zoneDown = true; rec.zoneStream = rec.stream || null;
    S.zone.hidden.push(rec);
  }
  function zoneTick() {
    const Z = S.zone, K = ctx.knock; if (!Z || !K) return;
    for (let i = Z.pending.length - 1; i >= 0; i--) { const rec = Z.pending[i]; if (!rec.bound) continue; Z.pending[i] = Z.pending[Z.pending.length - 1]; Z.pending.length--; if (!rec.down) zoneHide(rec); }
    for (const rec of Z.hidden) if (rec.zoneDown && rec.bound === 'stream' && rec.stream && rec.stream !== rec.zoneStream) {   // (its cell came back: hide it in the new buffer)
      rec.zoneStream = rec.stream;
      try { K._hide(rec); } catch { /* a buffer not ready yet: next tick */ }
    }
  }
  function zoneRestore() {
    const Z = S.zone, K = ctx.knock; if (!Z || !K) return;
    S.zone = null;
    for (const rec of Z.hidden) if (rec.zoneDown) { rec.zoneDown = false; try { K.respawn(rec); } catch (e) { console.warn('bus race: a prop back', rec.kind, e); } }
  }
  /** inside the race corridor: within CLEAR_M of the road's edge anywhere along the course (a 50 m grid of the course's
   *  points first, the exact projection only near it) */
  function inCorridor(x, z) {
    const C = S.course; if (!C) return false;
    if (!C.gridKeys) { C.gridKeys = new Set(); for (const p of C.pts) C.gridKeys.add(((p[0] / 50) | 0) + ',' + ((p[1] / 50) | 0)); }
    const gx = (x / 50) | 0, gz = (z / 50) | 0; let near = false;
    for (let i = -1; i <= 1 && !near; i++) for (let j = -1; j <= 1; j++) if (C.gridKeys.has((gx + i) + ',' + (gz + j))) { near = true; break; }
    if (!near) return false;
    const pr = project(x, z, 0), q = sample(pr.s, pr.seg);
    return Math.abs(pr.d) <= halfW(q.nl, q.wide) + RACE.CLEAR_M;
  }
  /** a sharp bend (radius 12 m or less) within 18 m of this course point? */
  function nearCorner(seg) {
    const C = S.course, R = C.rad; if (!R) return false;
    const n = C.pts.length, k = Math.ceil(18 / RACE.LINE_STEP);
    for (let i = seg - k; i <= seg + k; i++) { const j = C.loop ? (((i % (n - 1)) + n - 1) % (n - 1)) : Math.max(0, Math.min(n - 1, i)); if (R[j] <= 12) return true; }
    return false;
  }
  function behindOf(b, range = 15) {
    for (const o of S.buses) if (o !== b && b.s - o.s > 0 && b.s - o.s < range && Math.abs(o.lat - b.lat) < 2.8) return o;
    if (S.me && S.me !== b && b.s - S.me.s > 0 && b.s - S.me.s < range && Math.abs(S.me.lat - b.lat) < 2.8) return S.me;
    return null;
  }
  /** a bus alongside (overlapping along the course within a length): how far to steer away from it (m, signed), 0 if none */
  function alongside(b) {
    let push = 0;
    const look = o => { if (o === b || Math.abs(o.s - b.s) > b.len * 0.9) return; const d = o.lat - b.lat; if (Math.abs(d) < 3.3) push += (d > 0 ? -1 : 1) * (3.3 - Math.abs(d)); };
    for (const o of S.buses) look(o);
    if (S.me) look(S.me);
    return Math.max(-2.5, Math.min(2.5, push));
  }
  function laneFree(b, lat) {
    for (const o of S.buses) if (o !== b && Math.abs(o.lat - lat) < 2.4 && Math.abs(o.s - b.s) < b.len + 6) return false;
    if (S.me && S.me !== b && Math.abs(S.me.lat - lat) < 2.4 && Math.abs(S.me.s - b.s) < b.len + 6) return false;
    return true;
  }
  const _d = { x: 0, z: 0 };
  function driveAI(b, dt) {
    const A = b.ai, P = RACE_PROFILE, C = S.course;
    // on the grid, and past the flag: stopped (a finished bus rolls to a halt)
    const racing = S.phase === 'race' && !b.finished && S.t - S.goT >= A.react;
    const home = S.phase !== 'grid' && S.phase !== 'count' && b.finished;   // (past the flag: it cruises on round the lap, out of the way, until the race is over)
    const here = sample(b.s, b.seg), hw = halfW(here.nl, here.wide), hereH = Math.atan2(here.dx, here.dz), lineL = here.lat + A.base;
    // ---- the speed: the line's bends ahead, the one in front, a pass, a light rubber band to you
    let vt = racing ? cornerSpeed(b) : home ? Math.min(12, cornerSpeed(b)) : 0;
    if (racing && S.me && !S.me.finished) { const lead = b.s - S.me.s; if (lead > 400) vt *= 0.8; else if (lead > 150) vt *= 0.9; else if (lead < -160) vt *= 1.06; }   // (a racing game's catch-up: the pack never runs clean away from you, never waits either)
    const ah = aheadOf(b, 2.6, 70);
    A.changeT -= dt;
    if (racing && A.changeT <= 0) {
      A.changeT = 0.4 + Math.random() * 0.4;
      if (ah && ((ah.gap < 6 + b.v * 0.55 && ah.o.v < b.v + 2.5) || (ah.o.v < 1.5 && ah.gap < 22))) {   // blocked (or a stopped bus ahead): round it on the freer side
        const rel = ah.o.lat - lineL, edge = hw - 0.4, opts = [];
        for (const side of (rel > 0 ? [-3.3, 3.3] : [3.3, -3.3])) { const l = Math.max(-edge, Math.min(edge, lineL + side)); if (Math.abs(l - ah.o.lat) >= 2.7 && laneFree(b, l)) opts.push(l - lineL); }
        if (opts.length) A.off = opts[0];
      } else if (!ah || ah.gap > 20 || ah.o.v > b.v + 1) A.off = 0;   // (the pass made, or no one to pass: back to the line)
    }
    if (ah && (racing || home)) {   // a following distance, eased: never a wall of brake lights; in the launch only a bus right on the one ahead waits
      const launch = S.t - S.goT < 6, wantGap = (launch ? 1.5 : 3) + b.v * A.gapK * (A.off !== 0 ? 0.35 : 1);
      const vFollow = Math.max(0, ah.o.v + (ah.gap - wantGap) * 1.2 + (ah.o.accel > 0 ? ah.o.accel * 0.6 : 0));
      if (ah.gap < wantGap + 6 && vFollow < vt) vt = vFollow;
      if (b.v < 3 && A.off !== 0 && ah.gap > 1.2) vt = Math.max(vt, 4);   // (creeping out round a stopped bus)
    }
    const accel = (racing || home) && vt > b.v ? P.accel * (1 - Math.pow(Math.max(0, b.v) / (b.maxV || P.maxV), P.accelCurve)) : 0;
    const dv = vt - b.v;
    b.accel = dv > 0 ? Math.min(accel, dv / Math.max(dt, 1e-3)) : Math.max(-AI_BRAKE, dv / Math.max(dt, 1e-3));
    b.v = Math.max(0, Math.min(b.maxV || P.maxV, b.v + b.accel * dt));
    // ---- the lateral: the line (its own offset, the pass, room from a bus alongside), eased, at a rate the speed allows, inside the road
    A.offE += (A.off - A.offE) * Math.min(1, dt * 2.0);
    const look = Math.max(6, Math.min(24, 4 + b.v * 0.45)), tg = sample(b.s + look, b.seg), ew = halfW(tg.nl, tg.wide) - 0.4;
    const tight = nearCorner(tg.seg);
    const latT = Math.max(-ew, Math.min(ew, tg.lat + (tight ? 0 : A.base + A.offE + alongside(b))));
    const maxLat = (0.6 + 0.22 * b.v) * dt, want = (latT - A.lat) * Math.min(1, dt * 2.5);
    A.lat += Math.max(-maxLat, Math.min(maxLat, want));
    A.lat = Math.max(-(hw - 0.3), Math.min(hw - 0.3, A.lat));
    // ---- along: the distance, the lap; the place on the road from it
    const s0 = b.s; b.s += b.v * dt;
    b.lap = C.loop ? Math.floor(b.s / C.len) : 0;
    const q = sample(b.s, b.seg); b.seg = q.seg; b.lat = A.lat;
    const nx = q.x - q.dz * A.lat, nz = q.z + q.dx * A.lat;
    _d.x = nx - b.x; _d.z = nz - b.z;
    const moved = Math.hypot(_d.x, _d.z);
    let wantH = moved > 0.02 ? Math.atan2(_d.x, _d.z) : Math.atan2(q.dx, q.dz);
    let dh = wantH - b.heading; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    const maxTurn = (1.2 + 0.08 * b.v) * dt;   // (rad per frame: the nose follows the path, never snaps at a vertex)
    const turn = Math.max(-maxTurn, Math.min(maxTurn, dh * Math.min(1, dt * 8)));
    b.heading += turn;
    b.x = nx; b.z = nz; b.y = q.y; b.vs = 0; b.slope = 0; b.onDeck = true;
    b.steer = Math.max(-P.maxSteer, Math.min(P.maxSteer, dt > 0 ? Math.atan((turn / dt) * P.wheelbase / Math.max(3, b.v)) : 0));
    b.t = (b.t || 0) + dt;
    // the mesh: the plain pose (the wheels turn and steer; its own small lean), the suspension rig after (update())
    poseVehicle(b, P, dt, b.y, 0);
  }
  /** after the contacts moved a rail bus sideways: its lateral taken from where it is now (a shove sticks), inside the road */
  function railSync(b) {
    const A = b.ai, C = S.course, pr = project(b.x, b.z, b.seg), here = sample(pr.s, pr.seg), hw = halfW(here.nl, here.wide);
    A.lat = Math.max(-(hw - 0.3), Math.min(hw - 0.3, pr.d));
    let d = pr.s - lapS(b); if (C.loop) { if (d > C.len / 2) d -= C.len; else if (d < -C.len / 2) d += C.len; }
    if (Math.abs(d) < 6) b.s += d;   // (a shove along the road sticks too; the lap stays)
  }

  /** a bus put back on the course (off the road, or stuck): a few metres on from where it left, in its lane, rolling */
  function resetBus(b, s, why = '') {
    if (S.resetLog.length < 400) S.resetLog.push([Math.round(lapS(b)), why, Math.round(b.lat), Math.round(b.v)]);   // (where and why: the pace probes read it)
    for (let k = 0; k < 5; k++) { const q = sample(Math.max(0, s)), l = q.lat + (b.ai?.base || 0); if (laneFree(b, l) && !S.buses.some(o => o !== b && Math.abs(o.s - s) < b.len + 4 && Math.abs(o.lat - l) < 3)) break; s += 13; }   // (a free slot on the line: not into the bus already there)
    const q = sample(Math.max(0, s)), lat = Math.max(-halfW(q.nl, q.wide) + 0.5, Math.min(halfW(q.nl, q.wide) - 0.5, b.ai ? q.lat + b.ai.base : 0));
    b.x = q.x - q.dz * lat; b.z = q.z + q.dx * lat; b.y = q.y; b.heading = Math.atan2(q.dx, q.dz); b.v = 4; b.vs = 0; b.steer = 0;
    b.s = s; b.sl = lapS({ s }); b.lap = S.course.loop ? Math.floor(s / S.course.len) : 0; b.seg = q.seg; b.lat = lat;
    if (b.ai) { b.ai.stuckT = 0; b.ai.revT = 0; b.ai.offT = 0; b.ai.wrongT = 0; b.ai.crawlT = 0; b.ai.lat = lat; b.ai.off = b.ai.offE = 0; b.ai.resets = (b.ai.resets || 0) + 1; }
    const j = b.jelly; if (j) { j.pitch = j.roll = j.heave = 0; j.pitchV = j.rollV = 0; j.heaveV = 0.6; j.vPrev = 4; j.hPrev = b.heading; j.bumpS = s + 12; }
    if (b.mesh) { b.mesh.position.set(b.x, b.y, b.z); b.mesh.rotation.set(0, b.heading, 0); }
    S.resets = (S.resets || 0) + 1;
  }

  /** the speed allowed now by the racing line ahead: for each 8 m out to 170 m, the bend the line turns through there
   *  gives a radius and the speed the tyres hold (sqrt(grip * R)), and the braking distance to it gives what is allowed
   *  here. The line (not the centre) is what the bus drives, and it rounds a junction's right angle off into an arc */
  function cornerSpeed(b) {
    const P = b.profile || RACE_PROFILE, grip = b.ai ? AI_GRIP * b.ai.nerve : (P.latAcc || 13) * 0.82, brake = b.ai ? AI_BRAKE : (P.brake || 16) * 0.7;   // (you: a margin under the tyres' limit - over it the bus slides wide)
    let vt = b.maxV || RACE.MAX_V;
    const C = S.course, R = C.rad; if (!R) return vt;
    const K = C.cum, n = C.pts.length, s0 = lapS(b);
    // the course's points out to 170 m: each bend's speed, braked for from here (6 m: the brakes' pressure builds over
    // a sixth of a second); a bend under the bus (up to 6 m behind its projection) is the speed now
    for (let k = 0, i = b.seg; k < n; k++, i++) {
      if (C.loop && i >= n - 1) i = 0;
      else if (i >= n) break;
      let d = K[i] - s0; if (C.loop && d < -C.len / 2) d += C.len;
      if (d > 170) break; if (d < -6) continue;
      const r = R[i]; if (r === Infinity) continue;
      const vc = Math.min(Math.sqrt(grip * r), r <= 12 ? (b.ai ? AI_SHARP : 9) : 99), allowed = Math.sqrt(vc * vc + 2 * brake * Math.max(0, d - (b.ai ? 4 : 14)));   // (a city right angle: ~35 km/h whatever the tyres say; you: 14 m early - the brakes' pressure builds over a quarter second, and a late bus slides straight on)
      if (allowed < vt) vt = allowed;
    }
    return Math.max(5, vt);
  }
  // ---------------------------------------------------------------- bus on bus
  const _cx = new Float64Array(3), _cz = new Float64Array(3);
  function circles(b, out) { const fx = Math.sin(b.heading), fz = Math.cos(b.heading); for (let k = 0; k < 3; k++) { const o = (k - 1) * b.len * 0.31; out[0][k] = b.x + fx * o; out[1][k] = b.z + fz * o; } }
  const _ca = [new Float64Array(3), new Float64Array(3)], _cb = [new Float64Array(3), new Float64Array(3)];
  function contact(a, b) {
    if (Math.abs(a.x - b.x) > 14 || Math.abs(a.z - b.z) > 14 || Math.abs((a.y || 0) - (b.y || 0)) > 2.5) return;
    circles(a, _ca); circles(b, _cb);
    const r = (a.wid + b.wid) / 2 + 0.05;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const dx = _cb[0][j] - _ca[0][i], dz = _cb[1][j] - _ca[1][i], d2 = dx * dx + dz * dz;
      if (d2 >= r * r || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), nx = dx / d, nz = dz / d, pen = r - d;
      const wa = a.me ? 0.45 : 0.5, wb = 1 - wa;   // (your bus gives a little less: the pack moves round you)
      a.x -= nx * pen * wa; a.z -= nz * pen * wa; b.x += nx * pen * wb; b.z += nz * pen * wb;
      // the closing speed along the normal, mostly killed with a small bounce, each bus's forward / sideways share
      const afx = Math.sin(a.heading), afz = Math.cos(a.heading), bfx = Math.sin(b.heading), bfz = Math.cos(b.heading);
      const va = a.v * (afx * nx + afz * nz) - a.vs * (afz * nx - afx * nz), vb = b.v * (bfx * nx + bfz * nz) - b.vs * (bfz * nx - bfx * nz);
      const rel = va - vb; if (rel <= 0) continue;
      // slippery: a third of the closing speed goes, mostly into a sideways slide (vs) rather than off the speed (v) -
      // a speeding bus keeps its momentum and squirts past
      const J = rel * 0.35;
      const fa = afx * nx + afz * nz, fb = bfx * nx + bfz * nz;   // how square-on each bus hit (1 = head-on, 0 = a side rub)
      // the sideways share: full at speed (the squirt past), little in a slow corner crowd (a shove there put buses off the road)
      const vmx = Math.max(Math.abs(a.v), Math.abs(b.v)), sk = vmx < 12 ? 0.08 : 0.25 + 0.55 * Math.min(1, vmx / 18);   // (a slow corner scrum is a rub: no sideways launch - at speed, the squirt past)
      a.v -= J * fa * Math.abs(fa) * 0.5; a.vs = Math.max(-5, Math.min(5, a.vs + J * (afz * nx - afx * nz) * sk));
      b.v += J * fb * Math.abs(fb) * 0.5; b.vs = Math.max(-5, Math.min(5, b.vs - J * (bfz * nx - bfx * nz) * sk));
      kick(a, J, afz * nx - afx * nz); kick(b, J, -(bfz * nx - bfx * nz));
      if (J > 1.5) { S.contacts.set(a, S.t); S.contacts.set(b, S.t); }   // (the director: a crash worth a shot)
      if ((a.me || b.me) && J > 1.5) { ctx.shake?.(Math.min(0.5, J * 0.06)); const me = a.me ? a : b; me.kickT = 1; me.kickP = (Math.random() - 0.5) * 0.03; me.kickR = (a.me ? 1 : -1) * (afz * nx - afx * nz) * 0.03 * Math.min(1, J / 4); }
      return;
    }
  }
  function kick(b, J, side) {
    const j = b.jelly, k = Math.min(1, J / 8);
    j.rollV += side * SUSP.kickRoll * k * 10; j.pitchV += (Math.random() - 0.5) * SUSP.kickPitch * k * 10; j.heaveV += SUSP.kickHeave * k * 6;
  }
  // ---------------------------------------------------------------- the body on soft springs
  // After the drive model posed the mesh (position, heading, its own tiny pitch / roll): the body on its too-soft,
  // too-slow suspension. Braking (accel < 0) pitches the nose down about the FRONT wheels' contact, throttle pitches it
  // up about the back wheels, lateral g rolls it onto the outside wheels and slides it sideways on the springs; the
  // road's bumps (every few dozen metres, harder at speed) and a hit kick the springs. Lightly damped: it answers late,
  // overshoots and rocks back three or four times. Visual only: the car record is untouched.
  function suspensionStep(b, dt) {
    const j = b.jelly, P = b.profile || RACE_PROFILE, m = b.mesh; if (!m || dt <= 0) return;
    const accel = (b.v - j.vPrev) / dt; j.vPrev = b.v;
    let dh = b.heading - j.hPrev; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI; j.hPrev = b.heading;
    const aLat = b.v * (dh / dt);                      // sideways acceleration from the real turn rate (m/s^2, + = turning left)
    const pitchT = Math.max(-SUSP.pitchMax, Math.min(SUSP.pitchMax, -accel * SUSP.pitchA));   // + = nose down (braking)
    const rollT = Math.max(-SUSP.rollMax, Math.min(SUSP.rollMax, aLat * SUSP.rollA));          // the body leans out of the turn
    // the road: a patch, a gutter, a join - a jolt into the springs, harder at speed, never the same twice
    if (b.s > j.bumpS && b.v > 3) {
      const k = Math.min(1, b.v / 14) * (0.5 + Math.random());
      j.heaveV += SUSP.bumpHeave * k; j.pitchV += (Math.random() - 0.5) * SUSP.bumpPitch * k; j.rollV += (Math.random() - 0.5) * SUSP.bumpRoll * k;
      j.bumpS = b.s + SUSP.bumpEvery * (0.4 + Math.random() * 1.2);
    } else if (b.s < j.bumpS - 200) j.bumpS = b.s + 12;   // (put back on the course behind where it was)
    const steps = Math.max(1, Math.ceil(dt / (1 / 90))), h = dt / steps;
    for (let i = 0; i < steps; i++) {
      j.pitchV += (SUSP.k * (pitchT - j.pitch) - SUSP.c * j.pitchV) * h; j.pitch += j.pitchV * h;
      j.rollV += (SUSP.k * (rollT - j.roll) - SUSP.c * j.rollV) * h; j.roll += j.rollV * h;
      j.heaveV += (-SUSP.heaveK * j.heave - SUSP.heaveC * j.heaveV) * h; j.heave += j.heaveV * h;
    }
    // apply to the BODY: pitched about the wheels that stay down (the body's low end stays at the road, the other end
    // rises), rolled onto the outside wheels, squatting / lifting on its heave, sliding out as it rolls. The wheels are
    // put back where the plain pose had them (the owner: the whole bus hopping was "flying"): a wheel's position in the
    // moved body = inverse(body) * plain * its rest spot
    const a = P.wheelbase / 2, w = b.wid / 2, th = j.pitch, ph = j.roll;
    const lift = a * Math.abs(Math.sin(th)) + w * Math.abs(Math.sin(ph)) + Math.max(-0.12, Math.min(0.35, j.heave));
    const back = (th > 0 ? 1 : -1) * a * (1 - Math.cos(th));   // the body shifts toward the pivot end
    const fx = Math.sin(b.heading), fz = Math.cos(b.heading), sway = ph * SUSP.sway;
    const wheels = m.userData.wheels;
    if (wheels && wheels.length) { m.updateMatrix(); _mPlain.copy(m.matrix); }
    m.rotation.x += th; m.rotation.z += ph;
    m.position.x += fx * back + fz * sway; m.position.z += fz * back - fx * sway; m.position.y += lift;
    if (wheels && wheels.length) {
      m.updateMatrix(); _mInv.copy(m.matrix).invert(); _mInv.multiply(_mPlain);
      for (const wh of wheels) { const pv = wh.pivot; if (!pv) continue; if (!wh.rest) wh.rest = pv.position.clone(); pv.position.copy(wh.rest).applyMatrix4(_mInv); }
    }
  }
  const _mPlain = new THREE.Matrix4(), _mInv = new THREE.Matrix4();
  const jellyStep = suspensionStep;

  // ---------------------------------------------------------------- the recording and the replay
  // Every bus (you last) REC_HZ times a second: x, y, z, heading, the body's pitch and roll, the speed - a Float32Array
  // per frame (21 buses: ~600 B; a 7 minute race ~4 MB). The contacts worth a shot as events. At the flag the buses stay
  // (not disposed) and a button offers the replay for REPLAY_OFFER_S: the whole race again, the camera director cutting
  // between its cameras like a broadcast (the owner: "like a Formula One"), no HUD at all (the clip class), tap or Esc
  // to leave. The city stays stood down until the replay is done or the offer lapses
  function record(dt) {
    const R = S.rec; if (!R) return;
    R.acc += dt; if (R.acc < 1 / RACE.REC_HZ) return; R.acc = 0;
    const all = S.buses, n = all.length + 1, f = new Float32Array(n * 7);
    const put = (b, i) => { const o = i * 7, j = b.jelly; f[o] = b.x; f[o + 1] = b.y || 0; f[o + 2] = b.z; f[o + 3] = b.heading; f[o + 4] = j ? j.pitch : 0; f[o + 5] = j ? j.roll : 0; f[o + 6] = b.v; };
    for (let i = 0; i < all.length; i++) put(all[i], i);
    if (S.me) put(S.me, all.length);
    R.frames.push(f); R.times.push(S.t);
    for (const [b, t] of S.contacts) if (t > R.lastHit) { R.events.push([t, b === S.me ? all.length : all.indexOf(b)]); }
    R.lastHit = S.t;
  }
  // ---- the saved replay: the recording packed (one Float32Array of frames, the times, the events, the route numbers)
  // and - on a PC only (the owner) - kept in this browser's IndexedDB (bs-race / last): the last race survives a reload;
  // a phone keeps it for the session
  const DB_NAME = 'bs-race', DB_STORE = 'replays';
  function packRec(R) {
    const n = S.buses.length + 1, stride = n * 7, F = new Float32Array(R.frames.length * stride);
    for (let i = 0; i < R.frames.length; i++) F.set(R.frames[i], i * stride);
    return { v: 1, n, stride, hz: RACE.REC_HZ, frames: F, times: Float32Array.from(R.times), events: R.events.slice(), nums: [...S.buses.map(b => b.num), S.me?.num || ''], at: Date.now(), result: S.result || null, len: R.times.length ? R.times[R.times.length - 1] - R.times[0] : 0 };
  }
  const idb = (() => {
    let dbp = null;
    const open = () => dbp ||= new Promise((res, rej) => {
      if (typeof indexedDB === 'undefined') { rej(new Error('no IndexedDB')); return; }
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(DB_STORE)) rq.result.createObjectStore(DB_STORE); };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); rq.onblocked = () => rej(new Error('blocked'));
    });
    const run = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const tx = db.transaction(DB_STORE, mode), rq = fn(tx.objectStore(DB_STORE)); tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error); }); };
    return {
      async put(rec) { try { await run('readwrite', st => st.put(rec, 'last')); return true; } catch (e) { console.warn('bus race: replay not saved', e?.message || e); return false; } },
      async get() { try { return await run('readonly', st => st.get('last')); } catch { return null; } },
    };
  })();
  // ---- the buttons: "Watch the replay" after the flag (it stays until you are REPLAY_FAR_M from the line), "Last race
  // replay" near Shane at race control whenever a saved one exists, "Leave" during the film
  function button(id, text, bottom, onClick) {
    if (typeof document === 'undefined') return null;
    document.getElementById(id)?.remove();
    const el = document.createElement('button'); el.id = id; el.type = 'button'; el.textContent = text;
    el.style.cssText = `position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + ${bottom}px);transform:translateX(-50%);z-index:40;font:700 15px/1 system-ui,sans-serif;color:#111;background:#ffd166;border:0;border-radius:999px;padding:12px 20px;box-shadow:0 6px 24px rgba(0,0,0,.4);cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent`;
    el.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onClick(); });
    document.body.appendChild(el); return el;
  }
  function replayOffer() { S.offerEl = button('raceReplayBtn', '▶  Watch the replay', 92, () => replay(S.saved)); }
  function replayDropButton() { if (S.offerEl) { S.offerEl.remove(); S.offerEl = null; } }
  function replayDrop() { S.offer = false; replayDropButton(); }
  function shaneButton(on) {
    if (on && !S.shaneEl) S.shaneEl = button('raceReplayLast', '▶  Last race replay', 92, () => { if (S.saved) replay(S.saved); });
    else if (!on && S.shaneEl) { S.shaneEl.remove(); S.shaneEl = null; }
  }
  /** near Shane with a saved race (this session's, or the last one in this browser): the button; away: not */
  function shaneTick(dt) {
    S.shaneT = (S.shaneT || 0) - dt; if (S.shaneT > 0) return; S.shaneT = 0.7;
    if (S.rp || S.active || typeof document === 'undefined' || !ctx.trySite) { shaneButton(false); return; }
    const near = Math.hypot(player.x - RACE.SHANE[0], player.z - RACE.SHANE[1]) < 32;
    if (!near) { shaneButton(false); return; }
    if (!S.saved && !S.loading && !ctx.phone && ctx.trySite) { S.loading = true; idb.get().then(r => { S.loading = false; if (r && r.v === 1 && r.frames && r.frames.length) S.saved = r; }).catch(() => { S.loading = false; }); }
    shaneButton(!!S.saved && !S.offer);
  }
  // ---- the film: fresh ghost buses (their own liveries and route numbers), the city stood down as in the race, the
  // director cutting between its cameras, no HUD, a Leave button (and Esc). Tapping the screen does nothing (on a
  // phone the first tap used to end it before it began)
  function replay(saved) {
    const R = saved || S.saved; if (!R || !R.frames || R.frames.length < R.stride * 2 || S.rp) return false;
    if (!S.course) { S.course = buildCourse(); if (!S.course) return false; }
    replayDropButton(); shaneButton(false);
    quiet(true);
    if (S.me?.mesh) { S.meWasVisible = S.me.mesh.visible; S.me.mesh.visible = false; }
    const ghosts = [];
    for (let i = 0; i < R.n; i++) {
      const me = i === R.n - 1, num = R.nums?.[i] || '', mesh = makeVehicleFromAsset('bus', 0xf4f4f4);
      if (mesh) { setBusDisplay(mesh, { num, dest: me ? 'YOU' : (PACK.find(p => p[0] === num)?.[1] || 'GRAND PRIX'), via: VIAS[i % VIAS.length], fleet: 'GP ' + String(100 + i) }); jellyfy(mesh, me ? 0 : ((i * 2.399) % (Math.PI * 2))); mesh.visible = false; scene.add(mesh); }
      ghosts.push({ mesh, x: 0, z: 0, y: 0, heading: 0, v: 0, vs: 0, s: 0, lat: 0, seg: 0, num, me, finished: false, len: 11.2, wid: 2.57 });
    }
    const meG = ghosts[ghosts.length - 1], pack = ghosts.slice(0, -1), contacts = new Map();
    const view = { broadcast: true, course: () => S.course, sample: (s, h) => sample(s, h), project: (x, z, h) => project(x, z, h), lapS: b => lapS(b), get buses() { return pack; }, get me() { return meG; }, get active() { return true; }, contacts };   // (broadcast: the whole pack's race, not yours)
    const D = createRaceCam({ world: ctx.world, race: view });
    S.rp = { R, ghosts, pack, meG, D, t: R.times[0], i: 0, ev: 0, contacts, fov: ctx.camera?.fov || 0 };
    D.begin();
    ctx.setCamera?.((camera, dt) => D.frame(camera, dt));
    if (typeof document !== 'undefined') {
      document.documentElement.classList.add('clip');   // (no HUD at all: the clip look, src/clipmode.js)
      const onKey = e => { if (e.code === 'Escape') { e.preventDefault(); replayStop(); } };
      addEventListener('keydown', onKey); S.rp.onKey = onKey;
      S.rp.leaveEl = button('raceReplayLeave', '✕  Leave the replay', 18, () => replayStop());
      if (S.rp.leaveEl) { S.rp.leaveEl.style.zIndex = '41'; S.rp.leaveEl.style.background = 'rgba(20,22,28,.78)'; S.rp.leaveEl.style.color = '#fff'; S.rp.leaveEl.style.fontSize = '13px'; }
    }
    return true;
  }
  function replayStep(dt) {
    const P = S.rp, R = P.R, T = R.times, F = R.frames, st = R.stride, n = T.length;
    P.t += P.fixedDt ?? dt;   // (fixedDt: a film made frame by frame - build/record_replay.mjs - steps the replay by exactly one frame, whatever real time the screenshot took)
    while (P.i < n - 2 && T[P.i + 1] <= P.t) P.i++;
    if (P.t >= T[n - 1] + 2.5) { replayStop(); return; }
    const ia = P.i * st, ib = Math.min(n - 1, P.i + 1) * st, ta = T[P.i], tb = T[Math.min(n - 1, P.i + 1)], k = tb > ta ? Math.max(0, Math.min(1, (P.t - ta) / (tb - ta))) : 0;
    const pose = (g, i) => {
      const o = i * 7; if (ia + o + 6 >= F.length) return;
      const A = (j) => F[ia + o + j], B = (j) => F[ib + o + j];
      let dh = B(3) - A(3); while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      g.x = A(0) + (B(0) - A(0)) * k; g.y = A(1) + (B(1) - A(1)) * k; g.z = A(2) + (B(2) - A(2)) * k; g.heading = A(3) + dh * k; g.v = A(6) + (B(6) - A(6)) * k;
      const pr = project(g.x, g.z, g.seg); g.seg = pr.seg; g.lat = pr.d; g.s = pr.s;
      const m = g.mesh; if (!m) return;
      m.position.set(g.x, g.y + 0.02, g.z); m.rotation.order = 'YXZ'; m.rotation.set(A(4) + (B(4) - A(4)) * k, g.heading, A(5) + (B(5) - A(5)) * k);
      m.visible = true;
    };
    for (let i = 0; i < P.ghosts.length; i++) pose(P.ghosts[i], i);
    while (P.ev < R.events.length && R.events[P.ev][0] <= P.t) { const [, bi] = R.events[P.ev++]; const g = P.ghosts[bi]; if (g) P.contacts.set(g, P.t); }
  }
  function replayStop() {
    const P = S.rp; if (!P) return;
    S.rp = null;
    ctx.setCamera?.(null);
    if (ctx.camera && P.fov) { ctx.camera.fov = P.fov; ctx.camera.updateProjectionMatrix(); }
    if (typeof document !== 'undefined') { document.documentElement.classList.remove('clip'); if (P.onKey) removeEventListener('keydown', P.onKey); P.leaveEl?.remove(); }
    for (const g of P.ghosts) if (g.mesh) { scene.remove(g.mesh); disposeVehicle(g.mesh); }
    if (S.me?.mesh) S.me.mesh.visible = S.meWasVisible !== false;
    quiet(false);
    if (S.offer) replayOffer();   // (watch it again: the button comes back until you drive off)
  }

  // ---------------------------------------------------------------- pick your bus (the owner: "let the player pick what bus
  // they want to race with, PC and phone - scroll and show the bus and its number")
  // On the grid, before the countdown: the camera sits beside one bus at a time, its route number and destination on a
  // card at the bottom; ◀ ▶ (a swipe on a phone, the arrow keys or A / D on a PC) walk the grid, RACE THIS BUS (Enter)
  // takes it: the chosen bus and yours swap grid slots and bodies, then you are at its wheel and the countdown starts
  const _pc = new THREE.Vector3();
  function pickList() { return [S.me, ...S.buses]; }
  function pickOpen() {
    S.pickI = 0; S.pickEase = 0;
    ctx.setCamera?.((camera, dt) => pickCam(camera, dt));
    if (typeof document === 'undefined') return;
    pickClose();
    const el = document.createElement('div'); el.id = 'racePick';
    el.style.cssText = 'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 22px);transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:10px;font:600 14px/1.2 system-ui,sans-serif;color:#fff;user-select:none;-webkit-user-select:none;touch-action:none';
    const btn = (t, w) => `<button type="button" data-k="${w}" style="width:56px;height:56px;border:0;border-radius:50%;background:rgba(20,22,28,.78);color:#fff;font:700 24px/1 system-ui;box-shadow:0 6px 24px rgba(0,0,0,.4);cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent">${t}</button>`;
    el.innerHTML = `${btn('◀', 'prev')}<div data-k="card" style="min-width:210px;text-align:center;background:rgba(20,22,28,.78);border-radius:16px;padding:10px 16px;box-shadow:0 6px 24px rgba(0,0,0,.4)"><div data-k="num" style="font:800 34px/1 system-ui;color:#ffd166;letter-spacing:.02em"></div><div data-k="dest" style="margin-top:4px;opacity:.9"></div><div data-k="n" style="margin-top:4px;font-size:11px;opacity:.6;letter-spacing:.1em"></div><button type="button" data-k="go" style="margin-top:10px;border:0;border-radius:999px;background:#ffd166;color:#111;font:700 14px/1 system-ui;padding:11px 18px;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent">RACE THIS BUS</button></div>${btn('▶', 'next')}`;
    el.addEventListener('click', e => { const k = e.target?.dataset?.k; if (k === 'prev') pickMove(-1); else if (k === 'next') pickMove(1); else if (k === 'go') pickConfirm(); });
    let sx = null; el.addEventListener('pointerdown', e => { sx = e.clientX; }); el.addEventListener('pointerup', e => { if (sx != null && Math.abs(e.clientX - sx) > 40) pickMove(e.clientX < sx ? 1 : -1); sx = null; });
    const onKey = e => { if (S.phase !== 'pick') return; if (e.code === 'ArrowLeft' || e.code === 'KeyA') { e.preventDefault(); pickMove(-1); } else if (e.code === 'ArrowRight' || e.code === 'KeyD') { e.preventDefault(); pickMove(1); } else if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); pickConfirm(); } };
    addEventListener('keydown', onKey); S.pickKey = onKey;
    document.body.appendChild(el); S.pickEl = el;
    pickShow();
  }
  function pickClose() {
    if (S.pickEl) { S.pickEl.remove(); S.pickEl = null; }
    if (S.pickKey) { removeEventListener('keydown', S.pickKey); S.pickKey = null; }
  }
  function pickMove(d) { const L = pickList(); S.pickI = ((S.pickI + d) % L.length + L.length) % L.length; S.pickEase = 0; ctx.sfx?.click?.(); pickShow(); }
  function pickShow() {
    const el = S.pickEl; if (!el) return;
    const L = pickList(), b = L[S.pickI]; if (!b) return;
    const route = PACK.find(p => p[0] === b.num);
    el.querySelector('[data-k=num]').textContent = 'Route ' + b.num;
    el.querySelector('[data-k=dest]').textContent = route ? route[1] : 'GRAND PRIX';
    el.querySelector('[data-k=n]').textContent = `BUS ${S.pickI + 1} OF ${L.length}` + (b === S.me ? ' · YOURS' : '');
  }
  function pickCam(camera, dt) {
    const b = pickList()[S.pickI]; if (!b || !camera) return null;
    const fx = Math.sin(b.heading), fz = Math.cos(b.heading), rx = fz, rz = -fx;
    _pc.set(b.x - fx * 7 + rx * 7.5, (b.y || 0) + 3.4, b.z - fz * 7 + rz * 7.5);
    S.pickEase = Math.min(1, (S.pickEase || 0) + dt * 2.5);
    if (S.pickEase >= 1 || !S.pickFrom) camera.position.copy(_pc); else camera.position.lerpVectors(S.pickFrom, _pc, S.pickEase);
    if (S.pickEase >= 1) S.pickFrom = camera.position.clone();
    camera.lookAt(b.x, (b.y || 0) + 1.6, b.z);
    return { x: b.x, y: b.y || 0, z: b.z };
  }
  function pickTick() { const b = pickList()[S.pickI]; if (b && b.mesh) { b.mesh.position.set(b.x, b.y || 0, b.z); b.mesh.rotation.set(0, b.heading, 0); } }
  /** the chosen bus becomes yours: the two swap grid slots and bodies (the body carries the livery and the signs) */
  function pickConfirm() {
    if (S.phase !== 'pick') return false;
    const me = S.me, c = pickList()[S.pickI];
    if (c && c !== me) {
      for (const k of ['mesh', 'x', 'z', 'y', 'heading', 's', 'sl', 'lap', 'seg', 'lat', 'num']) { const t = me[k]; me[k] = c[k]; c[k] = t; }
      const sm = S.sets.get(me), sc = S.sets.get(c); S.sets.set(me, sc); S.sets.set(c, sm);
      if (c.ai) { c.ai.lat = c.lat; c.ai.offE = c.ai.off = 0; }
      const rm = PACK.find(p => p[0] === me.num), rc = PACK.find(p => p[0] === c.num);
      if (me.mesh) setBusDisplay(me.mesh, { num: me.num, dest: 'YOU', via: 'GRAND PRIX', fleet: 'GP 100' });
      if (c.mesh) setBusDisplay(c.mesh, { num: c.num, dest: rc ? rc[1] : 'GRAND PRIX', via: VIAS[S.pickI % VIAS.length], fleet: 'GP ' + String(100 + S.pickI) });
      void rm;
    }
    pickClose();
    ctx.setCamera?.(null); S.pickFrom = null;
    if (!takeTheWheel()) { end(); return false; }
    S.phase = 'grid'; S.t = 0;
    ctx.sfx?.coin?.();
    return true;
  }

  // ---------------------------------------------------------------- the track on the road
  // a ribbon down the course's middle (the owner: "no way to see the racing road"): green where the road is open, amber
  // into a bend, red through a sharp corner (the radius the AI brakes for), a little above the road, see-through; a
  // chequered line across the road at the flag. Built per race, gone with it
  function buildTrack() {
    const C = S.course; if (!C || !scene) return;
    const n = C.pts.length, pos = new Float32Array(n * 2 * 3), col = new Float32Array(n * 2 * 3), idx = [];
    const HW = 0.9, c0 = [0.25, 0.95, 0.4], c1 = [1.0, 0.72, 0.15], c2 = [1.0, 0.25, 0.2];
    for (let i = 0; i < n; i++) {
      const p = C.pts[i], a = C.pts[Math.max(0, i - 1)], b = C.pts[Math.min(n - 1, i + 1)];
      let dx = b[0] - a[0], dz = b[1] - a[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const y = C.ys[i] + 0.07, nx = -dz, nz = dx;
      // the colour: the tightest bend within 30 m ahead (so the red starts where the braking does)
      let r = Infinity; for (let k = i; k < Math.min(n, i + 6); k++) r = Math.min(r, C.rad ? C.rad[k] : Infinity);
      const c = r <= 12 ? c2 : r <= 40 ? c1 : c0;
      for (let side = 0; side < 2; side++) {
        const o = (i * 2 + side) * 3, sgn = side ? 1 : -1;
        pos[o] = p[0] + nx * HW * sgn; pos[o + 1] = y; pos[o + 2] = p[1] + nz * HW * sgn;
        col[o] = c[0]; col[o + 1] = c[1]; col[o + 2] = c[2];
      }
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 2; mesh.frustumCulled = false; mesh.name = 'race-track';
    scene.add(mesh);
    // the flag line: a 2 m chequered strip across the road at the start / finish
    const q = sample(0.5), hw = halfW(q.nl, q.wide) + 1.2;
    const cv = typeof document !== 'undefined' ? document.createElement('canvas') : null; let tex = null;
    if (cv) { cv.width = 16; cv.height = 4; const x = cv.getContext('2d'); for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) { x.fillStyle = (i + j) % 2 ? '#111' : '#f4f4f4'; x.fillRect(i, j, 1, 1); } tex = new THREE.CanvasTexture(cv); tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; }
    const fg = new THREE.PlaneGeometry(hw * 2, 2), fm = new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : 0xdddddd, transparent: true, opacity: 0.9, depthWrite: false });
    const flag = new THREE.Mesh(fg, fm); flag.rotation.set(-Math.PI / 2, 0, 0); flag.rotation.order = 'YXZ'; flag.rotation.y = Math.atan2(q.dx, q.dz);
    flag.position.set(q.x, q.y + 0.08, q.z); flag.renderOrder = 3; scene.add(flag);
    S.track = [mesh, flag];
  }
  function dropTrack() {
    for (const m of S.track || []) { scene.remove(m); m.geometry?.dispose?.(); if (m.material?.map) m.material.map.dispose(); m.material?.dispose?.(); }
    S.track = null;
  }

  // ---------------------------------------------------------------- the standings (a racing game's leaderboard)
  // top five and you, the route numbers as the buses' names, the gap to the leader (m, or s at the leader's pace),
  // an arrow for a place gained or lost since the last update; after the flag the final order holds for a while
  const HUD = { el: null, t: 0, last: new Map(), hold: 0 };
  function hudEnsure() {
    if (HUD.el || typeof document === 'undefined') return HUD.el;
    const el = document.createElement('div'); el.id = 'racehud';
    // top centre, out of the way of the road ahead and the phone's pads (the owner): small, see-through, the top three and you
    el.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 6px);transform:translateX(-50%);z-index:30;min-width:150px;font:600 12px/1.2 system-ui,sans-serif;color:#fff;background:rgba(6,8,12,.34);border-radius:9px;padding:4px 9px 5px;pointer-events:none;text-shadow:0 1px 2px rgba(0,0,0,.7);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px)';
    document.body.appendChild(el); HUD.el = el; return el;
  }
  function hudRemove() { if (HUD.el) { HUD.el.remove(); HUD.el = null; } HUD.last.clear(); }
  function standings() {
    const all = [...S.buses]; if (S.me) all.push(S.me);
    all.sort((a, b) => (a.finished && b.finished) ? a.place - b.place : a.finished ? -1 : b.finished ? 1 : b.s - a.s);
    return all;
  }
  function hudUpdate(dt) {
    const el = hudEnsure(); if (!el) return;
    HUD.t -= dt; if (HUD.t > 0) return; HUD.t = 0.5;
    const order = standings(), lead = order[0], leadV = Math.max(8, lead?.v || 0);
    const rows = [], top = order.slice(0, 3), mePos = S.me ? order.indexOf(S.me) : -1;
    if (S.me && mePos >= 3) top.push(S.me);
    const row = (b, i) => {
      const pos = i + 1, was = HUD.last.get(b), arrow = was == null || was === pos ? '' : was > pos ? '<span style="color:#9fe38b">▲</span>' : '<span style="color:#ff8a7a">▼</span>';
      const gap = b === lead ? '' : b.finished ? `+${(b.finishT - lead.finishT).toFixed(1)}s` : lead.s - b.s < leadV * 2 ? `+${Math.max(0, lead.s - b.s).toFixed(0)}m` : `+${((lead.s - b.s) / leadV).toFixed(1)}s`;
      return `<div style="display:flex;gap:5px;align-items:baseline;padding:1px 0;${b.me ? 'color:#ffd166' : ''}"><span style="width:16px;text-align:right;opacity:.8">${pos}</span><span style="width:11px;font-size:10px">${arrow}</span><span style="flex:1;font-variant-numeric:tabular-nums">${b.me ? 'YOU' : b.num}</span><span style="opacity:.75;font-weight:500;font-variant-numeric:tabular-nums">${gap}</span></div>`;
    };
    for (let i = 0; i < top.length; i++) { const b = top[i]; rows.push(row(b, b === S.me && mePos >= 0 ? mePos : i)); }
    const C = S.course, lapNow = C.loop ? Math.min(C.laps, Math.floor((S.me?.s || 0) / C.len) + 1) : 1;
    const title = S.phase === 'count' ? 'GRID' : S.phase === 'done' ? 'RESULT' : C.loop ? `LAP ${lapNow}/${C.laps}` : `${Math.max(0, C.finish - (S.me?.s || 0)).toFixed(0)} m`;
    el.innerHTML = `<div style="display:flex;justify-content:space-between;gap:10px;opacity:.7;font-size:9.5px;letter-spacing:.1em;margin-bottom:2px"><span>GRAND PRIX</span><span>${title}</span></div>${rows.join('')}`;
    for (let i = 0; i < order.length; i++) HUD.last.set(order[i], i + 1);
  }

  // ---------------------------------------------------------------- the race
  function begin() {
    if (S.active) end();
    if (S.rp) replayStop(); else if (S.offer) replayDrop();
    shaneButton(false);
    S.course = buildCourse();
    if (!S.course) return false;
    quiet(true);
    S.buses.length = 0; S.sets.clear(); S.order.length = 0; S.finished = 0; S.result = null; S.offT = S.outT = 0; S.goT = 0; S.resetLog.length = 0; S.resets = 0; S.meResets = 0;
    buildTrack();
    spawnPack(ctx.phone ? RACE.N_PHONE : RACE.N_PC);
    S.total = S.buses.length + 1;
    S.active = true; S.phase = 'pick'; S.t = 0; S.count = RACE.COUNT + 1; S.pos = S.total; S.contacts.clear();
    pickOpen();
    S.rec = { frames: [], times: [], events: [], acc: 0, lastHit: -1 };
    if (ctx.directorWanted) { try { setDirector(true); } catch (e) { console.warn('bus race director', e); } }
    return true;
  }
  function placeOf(b) { return b.finished ? b.place : 1 + S.buses.filter(o => o !== b && (o.finished || o.s > b.s)).length + (b.me ? 0 : (S.me && (S.me.finished || S.me.s > b.s) ? 1 : 0)); }
  function cross(b) {
    if (b.finished) return;
    b.finished = true; b.place = ++S.finished; b.finishT = S.t; S.order.push(b);
    if (b.me) { S.result = { place: b.place, of: S.total, time: S.t - S.goT }; ctx.sfx?.coin?.(); }
  }
  function update(dt) {
    if (S.rp) { replayStep(dt); return; }
    if (!S.active) {
      if (S.offer && S.course) { const q = sample(0); if (Math.hypot(player.x - q.x, player.z - q.z) > RACE.REPLAY_FAR_M) replayDrop(); }   // (driven off from the line: Shane keeps the last race)
      shaneTick(dt);
      return;
    }
    if (S.phase === 'pick') { pickTick(dt); return; }
    S.t += dt;
    const me = S.me;
    // you: where you are on the course; your bus kept on the shared drive model by crime.js (player.driving === me)
    const driving = player.driving === me;
    if (me) { const pr = project(me.x, me.z, me.seg); progress(me, pr); me.seg = pr.seg; me.lat = pr.d; }
    if (S.phase === 'grid') { S.phase = 'count'; S.t = 0; }
    if (S.phase === 'count') {
      if (me) { me.v = Math.min(me.v, 0.5); me.vs = 0; }   // held at the line
      const c = RACE.COUNT - Math.floor(S.t);
      if (c !== S.count) { S.count = c; ctx.sfx?.click?.(); }
      if (S.t >= RACE.COUNT) { S.phase = 'race'; S.goT = S.t; ctx.sfx?.coin?.(); camBehind(); }
    }
    if (S.phase !== 'done' && ctx.crime?.S?.wanted) ctx.crime.clearWanted?.();   // (a race: no stars, no police, whatever gets hit)
    for (const b of S.buses) driveAI(b, dt);
    if (S.zone && ((S.frame = (S.frame || 0) + 1) & 31) === 0) zoneTick();
    hudUpdate(dt);
    // bus on bus (the AI among themselves, and against you)
    for (let i = 0; i < S.buses.length; i++) { const a = S.buses[i]; for (let k = i + 1; k < S.buses.length; k++) contact(a, S.buses[k]); if (me && driving) contact(a, me); }
    for (const b of S.buses) railSync(b);
    for (const b of S.buses) { jellyStep(b, dt); if (S.phase === 'race' && !b.finished && b.s >= S.course.finish) cross(b); }
    record(dt);
    if (me) {
      jellyStep(me, dt);
      if ((S.phase === 'race' || S.phase === 'done') && !me.finished && me.s >= S.course.finish) cross(me);   // (after the pack is home too: your flag still counts while the job waits for you)
      S.pos = placeOf(me);
      // off the expressway (down a ramp, over the edge) or out of the bus: counted for the mission
      const here = sample(me.s, me.seg), mhw = halfW(here.nl, here.wide), offCourse = Math.abs(me.lat) > mhw + 60 || Math.abs((me.y ?? 0) - here.y) > 8;   // (a side street for a while is fine; blocks away from the course is not)
      S.offT = offCourse && S.phase === 'race' && !me.finished ? S.offT + dt : 0;
      // a racing game's reset for you too: off the road for a while (shoved onto the square, wedged against a tree with
      // the wheels spinning), or driving without getting anywhere - back on the line, rolling, the camera behind you
      if ((S.phase === 'race' || S.phase === 'done') && !me.finished && driving) {   // (after the pack is home too: the job gives you a while to get to the flag)
        const offRoad = Math.abs(me.lat) > mhw + (nearCorner(me.seg) ? 8 : 4.5);
        S.meOffT = offRoad ? (S.meOffT || 0) + dt : 0;
        S.meNoProgT = me.v > 2 && Math.abs(me.s - (S.meLastS ?? me.s)) < 0.3 * dt * 30 ? (S.meNoProgT || 0) + dt : 0; S.meLastS = me.s;
        if (S.meOffT > 4 || S.meNoProgT > 4) { resetBus(me, me.s, 'me'); camBehind(); ctx.toast?.('Back on the course', 1.6); S.meOffT = S.meNoProgT = 0; S.meResets = (S.meResets || 0) + 1; }   // (the owner: back where you lost it, not ahead of anyone)
      }
      S.outT = !driving && S.phase !== 'done' ? S.outT + dt : 0;
    }
    // over when everyone is home, when you are and the stragglers have had 6 s, or when the whole AI pack is home and you are not (the job then gives you a while: m_race.js)
    const aiHome = S.buses.length && S.buses.every(b => b.finished);
    if (S.phase === 'race' && (S.finished >= S.total || (me?.finished && S.t - me.finishT > 6) || aiHome)) S.phase = 'done';
  }
  /** the race over: the AI buses rolled off and disposed, the city back; your bus stays yours (an abandoned bus when you get out) */
  function end() {
    if (!S.active && !S.buses.length) return;
    hudRemove();
    pickClose();
    setDirector(false);
    S.active = false; S.phase = 'idle';
    // a race worth a replay (a minute or more recorded): packed, saved in this browser, the button up
    if (S.rec && S.rec.frames.length > RACE.REC_HZ * 60) { S.saved = packRec(S.rec); if (!ctx.phone && ctx.trySite) idb.put(S.saved); if (typeof document !== 'undefined') { S.offer = true; replayOffer(); } }
    for (const b of S.buses) { if (b.mesh) { scene.remove(b.mesh); disposeVehicle(b.mesh); } }
    S.buses.length = 0;
    S.sets.clear();
    quiet(false);
    dropTrack();
    S.me = null; S.rec = null;
  }
  return {
    begin, update, end,
    get active() { return S.active; }, get phase() { return S.phase; }, get buses() { return S.buses; }, get me() { return S.me; },
    get state() { const lead = S.buses.reduce((a, b) => (!a || b.s > a.s ? b : a), null); return { phase: S.phase, count: S.count, pos: S.pos, total: S.total, t: S.t, goT: S.goT, finished: !!S.me?.finished, result: S.result, offT: S.offT, outT: S.outT, hitT: S.me ? (S.contacts.get(S.me) ?? -1) : -1, resets: S.meResets || 0, leadNum: lead?.num || '', leadGap: lead && S.me ? lead.s - S.me.s : 0, speed: S.me?.v || 0, left: S.course && S.me ? Math.max(0, S.course.finish - S.me.s) : 0, len: S.course ? S.course.finish : 0, lap: S.me && S.course?.loop ? Math.floor(S.me.s / S.course.len) + 1 : 1, laps: S.course?.laps || 1 } },
    course: () => S.course, sample, project, RACE, _S: S, _corner: cornerSpeed, pickMove, pickConfirm, get pickIndex() { return S.pickI; }, replay: () => replay(S.saved), replayStop, get replayOffered() { return !!S.offer; }, get replaying() { return !!S.rp; }, get replaySaved() { return !!S.saved; }, director, setDirector, get directorOn() { return S.directorOn; }, get directorWanted() { return !!ctx.directorWanted; },
  };
}
export { poseVehicle as _poseVehicle };
