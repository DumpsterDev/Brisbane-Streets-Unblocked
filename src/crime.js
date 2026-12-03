// Car theft, driving, wanted level and Queensland Police pursuit.
import * as THREE from '../vendor/three/three.module.js';
import * as LY from './layout.js';
import { Human } from './people.js';
import { disposeVehicle } from './assets.js';
import { rnd, pick } from './kit.js';
import { vehicleProfile, driveVehicle, isBus, busHorn, obbOverlap, vehicleBox, inVehicleBox, CAR_PROFILE } from './busjack.js';
import { pursuitTop, pursuitProfile, pursuitRouteLimit, pursuitBaseV } from './vehicle-physics.js';
import { sweptContact, footprintObstacles, addVehicleCollider, boxContact, footprintInto } from './vehicle-contact.js';
import { CAR_TYPES } from './osm/data.js';
import { isPoliceType } from './vehicle-catalog.js';
import { driverLights, lightsOf, lightsOff, lightsOn } from './vehicle-light-state.js';
import { driverLook, DRIVER_LINES } from './vehicle-roles.js';
import { driveCamYaw, lookInput } from './drivecam.js';
import { createDriftFx } from './drift.js';   // your car's tyre marks, smoke, burnouts and the squeal's level
import { sight, SIGHT as VIEW } from './sight.js';   // (what the player can see: units and officers come and go out of it)
const UNIT_LIGHTS = Object.freeze({ who: 'police' });   // (driverLights options for the units: one object, no garbage per frame)
import { Ragdolls, upAndFlee } from './ragdoll.js';
import { GETUP } from './combat.js';
import { Reactions } from './reactions.js';
import { varyText } from './variety.js';
import { StreetLines } from './streetlines.js';
import { qpsDutyKit, gunToHand, holsterGun, orientHand, rotateBoneWorld, solveArm, PISTOL, PISTOL_MUZZLE } from './swat_models.js';
import { chaserGroup, putChaser, avoidChasers } from './sim/chasers.js';   // (the foot chase: the officers and the eshays part before they touch)

const MAX_V = 24;          // ~86 km/h flat out in a stolen car
const WHEELBASE = 2.8;

// Police routing runs on the real Brisbane streets. Units on a job ignore one-way restrictions (lights and sirens),
// so they route over an undirected graph of the OSM car roads (ground level; busways allowed), keeping to the left
// half of two-way streets. RN.randomLaneNear() finds a lane to appear on, out of sight.
const POLICE_SKIP_SVC = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access']);
// A stretch the game's cars can't physically drive: >= 6 m of the segment inside a building footprint (surface code 6,
// e.g. Burnett Lane's covered sections, the busway tunnel under the Queen St podium). A route through one ends with the
// unit / BearCat shuffling against a wall, so those 17-odd segments are left out of the police graph.
function underBuilding(W, a, b) {
  if (typeof W.surfaceAt !== 'function') return false;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (let s = 1.5, run = 0; s < L; s += 3) {
    const t = s / L;
    if (W.surfaceAt(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) === 6) { if (++run >= 2) return true; } else run = 0;
  }
  return false;
}
function buildPoliceGraph(W) {
  const idx = new Map(), X = [], Z = [], adj = [];
  const node = (id, p) => { let i = idx.get(id); if (i === undefined) { i = X.length; idx.set(id, i); X.push(p[0]); Z.push(p[1]); adj.push([]); } return i; };
  for (const r of W.roads) {
    if (!CAR_TYPES.has(r.hw) || (r.bridge && r.layer >= 1) || POLICE_SKIP_SVC.has(r.svc) || /^motorway/.test(r.hw) || !r.nodes) continue;
    const off = r.oneway ? 0 : Math.min(3.2, (r.w || 7) / 4);
    for (let i = 1; i < r.pts.length; i++) {
      if (underBuilding(W, r.pts[i - 1], r.pts[i])) continue;
      const a = node(r.nodes[i - 1], r.pts[i - 1]), b = node(r.nodes[i], r.pts[i]);
      if (a === b) continue;
      const L = Math.hypot(X[b] - X[a], Z[b] - Z[a]);
      adj[a].push({ to: b, L, off }); adj[b].push({ to: a, L, off });
    }
  }
  // the largest connected piece of the network, plus a 40 m grid of its nodes: routes snap onto it when the nearest
  // road isn't part of it (King George Square's living street sits on a car park roof; isolated lanes/driveways)
  const n = X.length, comp = new Int32Array(n).fill(-1);
  let main = -1, mainSize = 0;
  for (let s = 0, c = 0; s < n; s++, c++) {
    if (comp[s] >= 0) { c--; continue; }
    const st = [s]; comp[s] = c; let sz = 0;
    while (st.length) { const v = st.pop(); sz++; for (const e of adj[v]) if (comp[e.to] < 0) { comp[e.to] = c; st.push(e.to); } }
    if (sz > mainSize) { mainSize = sz; main = c; }
  }
  const CELL = 40, grid = new Map();
  for (let i = 0; i < n; i++) if (comp[i] === main) { const k = Math.floor(X[i] / CELL) + ',' + Math.floor(Z[i] / CELL); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); }
  return { idx, X, Z, adj, n, comp, main, grid, CELL };
}
function nearestMainNode(G, x, z, maxD = 300) {
  const cx = Math.floor(x / G.CELL), cz = Math.floor(z / G.CELL);
  let bi = -1, bd = maxD;
  for (let r = 0; r * G.CELL <= maxD + G.CELL; r++) {
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      if (Math.max(Math.abs(i - cx), Math.abs(j - cz)) !== r) continue;
      const a = G.grid.get(i + ',' + j); if (!a) continue;
      for (const v of a) { const d = Math.hypot(G.X[v] - x, G.Z[v] - z); if (d < bd) { bd = d; bi = v; } }
    }
    if (bi >= 0 && bd < r * G.CELL) break;   // nothing in a further ring can be closer
  }
  return bi;
}
function policeRoute(G, W, fx, fz, tx, tz) {
  // start / goal on the nearest street segment: both of its end nodes are seeds (cost = distance along the segment)
  const near = (x, z) => {
    const r = W.nearestRoad(x, z, 150);
    if (r && r.road.nodes) {
      const out = { px: r.x, pz: r.z, ends: [] };
      for (const k of [r.seg, r.seg + 1]) {
        const i = G.idx.get(r.road.nodes[k]);
        if (i !== undefined && G.comp[i] === G.main) out.ends.push({ i, d: Math.hypot(G.X[i] - r.x, G.Z[i] - r.z) });
      }
      if (out.ends.length) return out;
    }
    const i = nearestMainNode(G, x, z);   // not on the main network: snap to its nearest node
    return i < 0 ? null : { px: G.X[i], pz: G.Z[i], ends: [{ i, d: 0 }] };
  };
  const S0 = near(fx, fz), T0 = near(tx, tz);
  if (!S0 || !T0) return [[tx, tz]];
  const n = G.n, g = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
  const heap = [];   // [f, node] binary heap
  const push = (f, v) => { heap.push([f, v]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top[1]; };
  const start = new Set();
  for (const e of S0.ends) { g[e.i] = e.d; start.add(e.i); push(e.d + Math.hypot(G.X[e.i] - tx, G.Z[e.i] - tz), e.i); }
  const goalCost = new Map(T0.ends.map(e => [e.i, e.d]));
  let t = -1, best = Infinity, it = 0;
  while (heap.length && it++ < 40000) {
    const v = pop();
    if (closed[v]) continue;
    closed[v] = 1;
    if (g[v] >= best) break;
    if (goalCost.has(v) && g[v] + goalCost.get(v) < best) { best = g[v] + goalCost.get(v); t = v; }
    for (const e of G.adj[v]) {
      const ng = g[v] + e.L;
      if (ng < g[e.to]) { g[e.to] = ng; prev[e.to] = v; push(ng + Math.hypot(G.X[e.to] - tx, G.Z[e.to] - tz), e.to); }
    }
  }
  if (t < 0) return [[tx, tz]];
  const chain = [];
  for (let v = t; v >= 0 && chain.length < 4000; v = prev[v]) { chain.push(v); if (start.has(v) && prev[v] < 0) break; }
  chain.reverse();
  // keep left on two-way streets: offset each node by the average left normal of its path segments
  const out = [[S0.px, S0.pz]];
  const offOf = (a, b) => { for (const e of G.adj[a]) if (e.to === b) return e.off; return 0; };
  for (let k = 0; k < chain.length; k++) {
    const v = chain[k]; let lx = 0, lz = 0, c = 0;
    for (const [a, b] of [[chain[k - 1], v], [v, chain[k + 1]]]) {
      if (a === undefined || b === undefined) continue;
      const dx = G.X[b] - G.X[a], dz = G.Z[b] - G.Z[a], l = Math.hypot(dx, dz) || 1, o = offOf(a, b);
      lx += dz / l * o; lz += -dx / l * o; c++;
    }
    out.push([G.X[v] + (c ? lx / c : 0), G.Z[v] + (c ? lz / c : 0)]);
  }
  out.push([T0.px, T0.pz], [tx, tz]);
  return out;
}

// ---------------------------------------------------------------- what the police know
// Nothing on the QPS side reads player.x / player.z to decide where to go (the true position only despawns far units,
// keeps officers from being run over by their own logic and the like). They act on one shared CONTACT,
// S.contact = { x, z, vx, vz, t, conf, by, car, seq }: where somebody last actually SAW you (a unit or an officer with
// line of sight; src/swat.js reports SERT and POLAIR sightings through crime.spotted), or HEARD you (footsteps or an
// engine a few metres away on the same level; a crash, a scream or a horn within earshot: noise()), or where a crime
// was REPORTED (crime(): the immediate 000 call; later calls from witnesses: witnessReport()). vx/vz is the velocity the
// observer saw (0 for hearing and reports), t is game time (ctx.time()), seq counts updates. Units and officers that see
// you chase you and keep the contact fresh; the radio hands everybody else the contact - never your live position - so
// they drive to it projected a few seconds along its velocity, search the likely ways out of that spot, then wider.
// Sight is an eye-height segment tested against the buildings (world.col) AND the deck slabs (world.decks.inSlab,
// src/osm/decks.js): the street under the Riverside Expressway and a car up on the deck can't see each other through it.
// The wanted level decays only while nobody has seen or heard you (and POLAIR / SERT don't pin it: swat.pinsWanted).
const SIGHT = Object.freeze({ unitCar: 160, unitFoot: 110, officer: 60 });   // m: a unit spots a car / a person on foot; an officer on foot
const OFFICER_GONE = 120;   // m: an officer (or a carjacked driver) whose time is up goes once out of sight, or this far off
const EYE_UNIT = 1.25, EYE_OFFICER = 1.6;                                   // observer eye height over its base (m)
const LOOK_DT = Object.freeze([0.12, 0.2]);                                 // s between one observer's sight checks (staggered)
const LEAD = 4, LEAD_MAX = 60;                                              // a lost contact is projected <= 4 s / 60 m along its velocity
const LEVEL = 3;                                                            // m of height between you and them = another level: no hearing
const NOISE = Object.freeze({ crash: 70, ram: 70, ped: 45, 'bus theft': 45, theft: 30, assault: 20, 'assault police': 8, horn: 45 });   // m
const SEARCH_R = 90, SEARCH_R_MAX = 360;                                    // m of road out from the contact: the first ring of exits, the widest
const hpush = (h, it) => { h.push(it); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } };
const hpop = h => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } } return top; };
// The likely ways out of (cx, cz): walk the police street graph out to R metres of road from the nearest node; every
// street that leaves that ring is an exit, taken at its first node past the ring (a junction, where a searcher can
// look down the cross streets, rather than mid-block). Returned [x, z, score], the way the contact was heading first.
function searchExits(G, cx, cz, vx, vz, R) {
  const s = nearestMainNode(G, cx, cz, 200), out = [];
  if (s < 0) return out;
  const g = new Map([[s, 0]]), heap = [[0, s]], done = new Set(), cand = [];
  while (heap.length && done.size < 4000) {
    const [gv, v] = hpop(heap);
    if (done.has(v)) continue;
    done.add(v);
    for (const e of G.adj[v]) {
      const ng = gv + e.L;
      if (ng >= R) cand.push(v, e.to, gv, e.L);
      else if (ng < (g.get(e.to) ?? Infinity)) { g.set(e.to, ng); hpush(heap, [ng, e.to]); }
    }
  }
  const vl = Math.hypot(vx, vz);
  for (let i = 0; i < cand.length; i += 4) {
    const w = cand[i + 1];
    if ((g.get(w) ?? Infinity) < R) continue;                 // reached inside the ring another way: not a way out
    const x = G.X[w], z = G.Z[w];
    if (out.some(p => Math.hypot(p[0] - x, p[1] - z) < 20)) continue;
    const dl = Math.hypot(x - cx, z - cz) || 1;
    out.push([x, z, vl > 1 ? ((x - cx) * vx + (z - cz) * vz) / (dl * vl) : 0]);
  }
  return out.sort((a, b) => b[2] - a[2]);
}
export function createCrime(ctx) {
  const { scene, player, world, sfx, subtitle, toast, makeVehicleMesh, hurtPlayer, keys, cam } = ctx;
  const RN = world.RN, W = world.W;
  const lanePt = {};
  const PG = buildPoliceGraph(W);
  // drifts and burnouts (src/drift.js): pools sized by ctx.driftTier ('desktop' | 'touch' | 'lite'), two draws at most
  const drift = createDriftFx(scene, { tier: ctx.driftTier, night: ctx.night });
  const S = { wanted: 0, heat: 0, evadeT: 0, units: [], officers: [], abandoned: [], busted: false, lastCrime: 0, pedHits: 0, sirenLevel: 0, drivingWarned: false,
    grabber: null, bustWhy: null, seen: false, seenT: -99,   // grabber: the officer holding you (1-2 stars); seen: a QPS unit / officer has eyes on you
    contact: null, contactSeq: 0, perceivedT: -99,            // what the police know (see "what the police know" above)
    reports: [], incidents: [],                               // 000 calls on their way in (witnessReport); crimes already escalated
    visual: false, lastPerceivedT: -99, lostT: -99, radioT: -99 };   // radio chatter: eyes on / lost visual
  const starsEl = typeof document !== 'undefined' ? document.getElementById('stars') : null;   // (null in the Node tests)

  // ---------------------------------------------------------------- the contact: what the police know
  const now = () => ctx.time();
  const baseOf = (x, z, y) => (Number.isFinite(y) ? y : LY.groundY(x, z));
  const suspectBase = () => (player.driving ? baseOf(player.driving.x, player.driving.z, player.driving.y) : baseOf(player.x, player.z, player.y));
  const suspectEye = () => suspectBase() + (player.driving ? 1.2 : player.down > 0 ? 0.4 : 1.5);
  // People on foot here (officers, a carjacked driver) have a level too (map fault f0025, 2026-10-06): o.deck / o.y /
  // o.deckRoad when they got out of a car up on a deck (the expressway, an overpass), else the street. Nobody touches,
  // grabs, cuffs or shoves you across levels (TOUCH m apart), and officers on the street under a deck you're on don't
  // run to the spot below you.
  const TOUCH = 1.2;
  const oBase = o => (o.deck && Number.isFinite(o.y) ? o.y : LY.groundY(o.x, o.z));
  const canReach = o => Math.abs(oBase(o) - suspectBase()) < TOUCH;
  // after a move on a deck: stand on its surface (src/osm/decks.js support: the deck you're on, or within a step);
  // no floor there (its open edge) -> back to (ox, oz); walked down a ramp onto the street -> on the street again
  function deckStep(o, ox, oz) {
    const DK = world.decks;
    if (!o.deck || !DK) return true;
    const y = DK.support(o.x, o.z, o.y, LY.groundY(o.x, o.z), o.deckRoad || null);
    if (!(y === y)) { o.x = ox; o.z = oz; return false; }
    o.y = y;
    if (DK.hit >= 0) o.deckRoad = DK.segRoad(DK.hit); else { o.deck = false; o.deckRoad = null; }
    return true;
  }
  // eye-height line of sight: buildings and props (world.col) and the deck slabs (world.decks.inSlab), sampled finely
  // enough in height that a steep line can't step over a 1.2 m slab
  function sightLine(x0, y0, z0, x1, y1, z1) {
    const col = world.col, DK = world.decks, slab = DK && typeof DK.inSlab === 'function';
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, n = Math.max(1, Math.ceil(Math.max(Math.hypot(dx, dz) / 1.5, Math.abs(dy) / 0.8)));
    for (let i = 1; i < n; i++) {
      const t = i / n, x = x0 + dx * t, y = y0 + dy * t, z = z0 + dz * t;
      if (col.pointBlocked(x, y, z) || (slab && DK.inSlab(x, y, z))) return false;
    }
    return true;
  }
  // newer news replaces older; at the same moment a surer source wins (a sighting's velocity over a sound)
  function setContact(x, z, vx, vz, by, conf, t, car) {
    let c = S.contact;
    if (c && (t < c.t || (t === c.t && conf < c.conf))) return false;
    if (!c) c = S.contact = { x: 0, z: 0, vx: 0, vz: 0, t: 0, conf: 0, by: '', car: false, seq: 0 };
    c.x = x; c.z = z; c.vx = vx; c.vz = vz; c.t = t; c.conf = conf; c.by = by; c.car = car; c.seq = ++S.contactSeq;
    return true;
  }
  // a police observer has eyes on you right now: where you are and the way you're going. by: 'unit' | 'officer' here,
  // 'sert' | 'polair' from src/swat.js.
  function spotted(by = 'unit', conf = 1) {
    const t = now(), car = player.driving;
    setContact(player.x, player.z, car ? Math.sin(car.heading) * car.v : player.vx || 0, car ? Math.cos(car.heading) * car.v : player.vz || 0, by, conf, t, !!car);
    S.perceivedT = t;
    if (by === 'unit' || by === 'officer') S.seenT = t;
  }
  function heardAt(t = now()) {   // close enough to hear you: where, not which way
    setContact(player.x, player.z, 0, 0, 'heard', 0.6, t, !!player.driving);
    S.perceivedT = t;
  }
  // how far away you can be heard (m): an engine (louder with speed), running / walking footsteps, standing still
  function hearRadius() {
    const car = player.driving;
    if (car) return Math.min(30, 8 + Math.abs(car.v) * 1.1);
    if (player.down > 0) return 1.5;
    return player.speed > 3.6 ? 10 : player.speed > 1.2 ? 5 : 2.5;
  }
  const sameLevel = y => Math.abs(y - suspectBase()) < LEVEL;
  // a loud event at (x, z) (a crash, a scream, a horn): any unit or officer within r metres hears where it was
  function noise(x, z, r) {
    if (!(r > 0) || S.wanted <= 0) return false;
    let heard = false;
    for (const u of S.units) if (!u.leaving && Math.hypot(u.x - x, u.z - z) < r) { heard = true; break; }
    if (!heard) for (const o of S.officers) if (o.officer && o.down <= 0 && !o.leaving && Math.hypot(o.x - x, o.z - z) < r) { heard = true; break; }
    if (heard) { const t = now(); setContact(x, z, 0, 0, 'noise', 0.6, t, !!player.driving); S.perceivedT = t; }
    return heard;
  }
  // units hear an engine / footsteps right beside them (officers on foot hear in officerFight)
  function hearSuspect() {
    const r = hearRadius() * 0.6;
    for (const u of S.units) {
      if (u.leaving || u.sees || Math.hypot(u.x - player.x, u.z - player.z) >= r || !sameLevel(baseOf(u.x, u.z, u.y))) continue;
      heardAt(); return;
    }
  }
  // the radio: units call it when they lose you, and when somebody has eyes on you again
  const RADIO_EYES = ['Police radio: "Eyes on the offender again. Units converge."', 'Police radio: "Got him again. All units close in."'];
  function radioLine(l, t) { S.radioT = t; subtitle(l, 3, !!player.driving); ctx.radio?.scannerEvent(l); }
  function radioChatter(seen, t) {
    if (seen) {
      S.lastPerceivedT = t;
      // "again": only after they had lost you for a while (not the first sighting, not a flicker at a corner)
      if (!S.visual) { S.visual = true; if (S.lostT > -99 && t - S.lostT > 8 && t - S.radioT > 8 && S.units.length) radioLine(pick(RADIO_EYES), t); }
    } else if (S.visual && t - S.lastPerceivedT > 2.5) {
      S.visual = false; S.lostT = t;
      const c = S.contact;
      if (c && t - S.radioT > 8 && S.units.length) radioLine(`Police radio: "Lost visual. Last seen near ${LY.placeName(c.x, c.z)}."`, t);
    }
  }

  // ---------------------------------------------------------------- wanted level
  // (every offence counts, from the first second: the new-player grace, src/newplayer.js, holds back only what starts on
  //  a newcomer unprovoked - crackheads, eshay taunts, an AI's scuffle, a robbery - never the police. It used to swallow
  //  the player's own crimes for the first 3 minutes of a first session: someone who tested straight away saw no police
  //  at all - "police not working well", 2026-10-10, tools/perf/police_probe.mjs)
  // (what the first call and the officers say for some offences: a stolen kebab isn't a stolen car - 2026-10-26)
  const FIRST_CALL = {
    kebab_theft: ['Police radio: "All units, theft from a kebab shop on Albert Street. Offender on foot."', 'Police radio: "Units respond, a shop owner is chasing a kebab thief through the city."'],
    rail_trespass: ['Police radio: "All units, a person on the railway tracks near the station. Trains are being held."', 'Police radio: "Units respond, trespasser on the rail corridor. Offender on foot."'],   // (src/rail/hazard.js)
    fare_evasion: ['Police radio: "Units respond, fare evasion at the station gates. Offender on foot."'],   // (src/rail/ride.js: over the gates)
  };
  const ON_FOOT = { kebab_theft: ['QPS: "Stop! Drop the kebab!"', 'QPS: "Police! Put the kebab down!"', 'QPS: "You stole a kebab? Seriously? Stop!"'] };
  function crime(kind, severity = 1) {
    if (S.raceMode) return;   // (the Bus Grand Prix: no crime, whatever gets hit - src/busrace.js quiet())
    const before = S.wanted, t = now();
    S.kind = kind; S.kindT = t;
    S.heat += severity;
    S.wanted = Math.min(5, Math.max(S.wanted, Math.ceil(S.heat)));
    S.evadeT = 0;
    // the immediate report (000 / the officer on the receiving end): dispatch knows where it happened, just now. Later
    // witness calls about the same incident are not a second penalty (witnessReport).
    logIncident(player.x, player.z, t, kind);
    setContact(player.x, player.z, 0, 0, 'report', 0.7, t, !!player.driving);
    noise(player.x, player.z, NOISE[kind] || 20);
    if (S.wanted > before) {
      toast(`WANTED ${'★'.repeat(S.wanted)}`, 2);
      // you only hear the police band through a car's radio/scanner; on foot it's just the subtitle
      if (before === 0) { const l = FIRST_CALL[kind] ? pick(FIRST_CALL[kind]) : varyText(pick(['Police radio: "All units, stolen vehicle in the CBD."', 'Police radio: "Units respond, offender last seen in the city."'])); subtitle(l, 3.5, !!player.driving); ctx.radio?.scannerEvent(l); }   // (varyText: src/variety.js, its recorded versions too)
    }
  }
  function logIncident(x, z, t, kind) {
    const L = S.incidents;
    while (L.length && (t - L[0].t > 150 || L.length > 40)) L.shift();
    L.push({ x, z, t, kind });
  }
  function clearWanted(msg) {
    S.wanted = 0; S.heat = 0; S.evadeT = 0; S.grabber = null; S.bustWhy = null;
    S.contact = null; S.visual = false; S.perceivedT = -99; S.lostT = -99;   // the police forget where you were
    for (const u of S.units) u.leaving = true;
    for (const o of S.officers) o.leaving = true;
    if (msg) toast(msg, 2.5);
  }

  // ---------------------------------------------------------------- 000 calls from witnesses (src/cityai.js)
  // crime.witnessReport({ x, z, kind, by, t? }): a bystander rings triple-zero about something they saw at (x, z). The
  // call reaches QPS 15-40 s later in GAME time (counted down in update(dt), so it waits while the game is paused).
  // When it arrives:
  //   - a crime crime.js already escalated at about the same place and time (crime(): within 50 m and 30 s) is the SAME
  //     incident: no second penalty, even if you have since lost the cops or been busted; while you're wanted the call
  //     can still refresh the police contact, if it is newer than what they have
  //   - anything else: not wanted -> 1 star (a low level, whatever the kind); already wanted -> the level is renewed
  //     (the evade clock restarts) but never raised
  //   - the police get a contact at the REPORTED spot, dated when the witness saw it (t, default: the time of the call):
  //     never your live position. Units go there and search; hide and it still decays like any other wanted level
  // Several witnesses about one thing (a pending call within 30 m and 20 s) are one call. kind: free text for the radio
  // ('assault', 'theft', 'crash', 'near_miss' ...); by: the caller's name (optional). Returns true when a new call was
  // queued, false for a duplicate or a bad position.
  const REPORT_DELAY = Object.freeze([15, 40]);
  const REPORT_WHAT = { ped: 'a pedestrian hit', near_miss: 'dangerous driving', assault: 'an assault', theft: 'a car theft', crash: 'a crash', 'bus theft': 'a hijacked bus' };
  function witnessReport(r) {
    if (S.raceMode) return;
    const x = Number(r?.x), z = Number(r?.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    const t = Number.isFinite(r.t) ? Math.min(r.t, now()) : now();
    for (const p of S.reports) if (Math.hypot(p.x - x, p.z - z) < 30 && Math.abs(p.t - t) < 20) return false;
    S.reports.push({ x, z, t, kind: String(r.kind || 'disturbance'), by: r.by == null ? null : String(r.by), due: rnd(REPORT_DELAY[0], REPORT_DELAY[1]) });
    return true;
  }
  function updateReports(dt) {
    for (let i = S.reports.length - 1; i >= 0; i--) {
      const r = S.reports[i];
      r.due -= dt;
      if (r.due <= 0) { S.reports.splice(i, 1); deliverReport(r); }
    }
  }
  function deliverReport(r) {
    if (S.busted || player.hp <= 0) return;
    const same = S.incidents.some(c => Math.hypot(c.x - r.x, c.z - r.z) < 50 && Math.abs(c.t - r.t) < 30);
    if (same) { if (S.wanted > 0) setContact(r.x, r.z, 0, 0, 'witness', 0.4, r.t, false); return; }
    logIncident(r.x, r.z, r.t, r.kind);                   // more calls about this one are the same incident
    const before = S.wanted;
    S.wanted = Math.max(S.wanted, 1); S.heat = Math.max(S.heat, 1); S.evadeT = 0;
    setContact(r.x, r.z, 0, 0, 'witness', 0.4, r.t, false);
    if (before === 0) {
      toast('WANTED ★', 2);
      const what = REPORT_WHAT[r.kind] || (/^[aeiou]/i.test(r.kind) ? 'an ' : 'a ') + r.kind.replace(/_/g, ' ');
      const l = `Police radio: "Units, a caller reports ${what} near ${LY.placeName(r.x, r.z)}."`;
      subtitle(l, 3.5, !!player.driving); ctx.radio?.scannerEvent(l);
    }
  }

  // ---------------------------------------------------------------- stealing & driving
  // (only at your level: not a car on the street under the deck you're standing on, nor one up on a deck over you)
  const offLevel = c => Math.abs((Number.isFinite(c.y) ? c.y : LY.groundY(c.x, c.z)) - (player.y || 0)) > 2;
  function nearestCar(maxD = 3.4) {
    let best = null, bd = maxD;
    for (const c of ctx.traffic.cars) {
      if (offLevel(c)) continue;
      const d = Math.hypot(c.x - player.x, c.z - player.z) - c.len / 2 + 1;
      if (d < bd) { bd = d; best = { c, from: 'traffic' }; }
    }
    // the expressway / motorway traffic up on the decks (src/osm/traffic.js flows: x, z, y kept by _flowPlace); you can
    // only get at one from the same deck (map fault f0024: they were scenery you couldn't touch or take)
    for (const f of ctx.traffic.flows || []) {
      if (!Number.isFinite(f.x) || offLevel(f)) continue;
      const d = Math.hypot(f.x - player.x, f.z - player.z) - f.len / 2 + 1;
      if (d < bd && f.v < 6) { bd = d; best = { c: f, from: 'flow' }; }
    }
    for (const u of S.units) {
      if (offLevel(u)) continue;
      const d = Math.hypot(u.x - player.x, u.z - player.z) - 1.5;
      if (d < bd && u.v < 3) { bd = d; best = { c: u, from: 'police' }; }
    }
    for (const a of S.abandoned) {
      if (offLevel(a) || a.wrecked || a.mesh?.userData?.burnt) continue;   // (on its roof / a burnt-out shell: src/vehicle-damage.js)
      const d = Math.hypot(a.x - player.x, a.z - player.z) - a.len / 2 + 1;
      if (d < bd) { bd = d; best = { c: a, from: 'abandoned' }; }
    }
    return best;
  }
  function canEnter() { return !player.driving && !player.riding && player.down <= 0 && !ctx.onlineActive?.() && !!nearestCar(); }   // (online: the room's cars, through online.js)
  // (opts.pick + opts.quiet: the content director, src/content/director.js - a given traffic car becomes the player's
  //  with nobody thrown out and no theft: a staged scene's car, never reachable in normal play)
  function enterCar(opts = {}) {
    if (player.driving) return false;    // another request must not orphan the current vehicle and its resources
    const n = opts.pick ? { c: opts.pick, from: 'traffic' } : nearestCar(); if (!n) return false;
    const c = n.c;
    let car;
    if (n.from === 'traffic') {
      ctx.traffic.cars.splice(ctx.traffic.cars.indexOf(c), 1);
      const cop = isPoliceType(c.type);       // (police / police_suv / ...: src/vehicle-catalog.js)
      car = { mesh: c.mesh, len: c.len, wid: c.wid, type: c.type, x: c.x, z: c.z, heading: Math.atan2(c.dx, c.dz), v: c.v * 0.3, steer: 0, police: cop };
      if (opts.quiet) { /* staged: no driver, no crime */ }
      else if (isBus(c.type) && ctx.busjack) ctx.busjack.onJack(c, car);   // passengers + driver out, wanted +2, police radio
      else if (cop) { ejectOfficer(c); crime('theft', 3); }           // a QPS car is driven by an officer, never a civilian
      else { ejectDriver(c, c.driver); crime('theft', 1.2); }           // (the cabbie, the tradie, the courier: src/vehicle-roles.js)
      if (cop) subtitle('You nicked a QPS car. They are NOT happy.', 3);
      if (c.route) car.route = c.route;                               // (a bus keeps its route: busjack.js HUD / radio)
    } else if (n.from === 'flow') {
      // a car up on the expressway: out of the flows, the driver out onto the deck beside it, and it's yours at that level
      ctx.traffic.takeFlow(c);
      const wid = c.wid || c.mesh.userData?.wid || 1.9;
      car = { mesh: c.mesh, len: c.len, wid, type: c.type, x: c.x, z: c.z, heading: Math.atan2(c.dx, c.dz), v: c.v * 0.3, steer: 0, police: false,
        y: c.y, onDeck: true, deckRoad: null };
      c.mesh.rotation.set(0, car.heading, 0);
      ejectDriver({ x: c.x, z: c.z, dx: c.dx, dz: c.dz, y: c.y }, 'civilian');
      crime('theft', 1.2);
    } else if (n.from === 'police') {
      S.units.splice(S.units.indexOf(c), 1);
      car = { mesh: c.mesh, len: c.len, wid: c.wid, type: c.type || 'police', x: c.x, z: c.z, heading: c.heading, v: 0, steer: 0, police: true };
      // a unit whose crew is still aboard: they bail out of both front doors and come for you (no QPS car is ever driven
      // off with nobody at the wheel, nor left with its officers vanished)
      if (!c.officersOut) { c.officersOut = true; for (const s of [-1, 1]) { const o = spawnOfficer(c.x + Math.cos(c.heading) * s * 1.6, c.z - Math.sin(c.heading) * s * 1.6, c); o.aware = true; o.tx = player.x; o.tz = player.z; } }
      crime('theft', 3);
    } else {
      S.abandoned.splice(S.abandoned.indexOf(c), 1);
      world.col.remove(c.box);
      car = { mesh: c.mesh, len: c.len, wid: c.wid, type: c.type, x: c.x, z: c.z, heading: c.heading, v: 0, steer: 0, police: c.police };
    }
    lightsOn(car.mesh, 'player');                                     // engine on (a parked car's lamps were off)
    const lt = lightsOf(car.mesh); if (lt) { lt.beacon = false; lt.sign = car.type === 'taxi' ? false : lt.sign; }
    car.police = !!car.police; car.sirenOn = false;                   // a QPS car: lights and siren on Y / SIREN (toggleSiren), off to start
    car.sirenHintT = car.police && !opts.quiet ? 2.1 : 0;            // its hint once the WANTED toast has had its 2 s (updateDriving)
    // the level it's at (a deck: busjack.js driveVehicle carries on from there instead of dropping it to the street)
    if (n.from !== 'flow' && Number.isFinite(c.y)) { car.y = c.y; car.onDeck = !!c.onDeck; car.deckRoad = c.deckRoad || null; }
    car.profile = vehicleProfile(car.type, car.mesh?.userData?.model);   // per model (src/vehicle-physics.js); bus/glider: BUS_PROFILE
    player.driving = car;
    player.vx = player.vz = 0;
    ctx.pHuman.root.visible = false;
    sfx.coin();
    return true;
  }
  /** the online mode (src/multiplayer/online.js): at the wheel of one of the room's cars - the game's driving from here */
  function takeWheel(car) {
    if (player.driving) return false;
    car.police = car.type === 'police'; car.sirenOn = false; car.sirenHintT = car.police ? 1.2 : 0;   // (a QPS car online too: lights and siren on Y / SIREN - it was never told it was one, the owner 2026-11-04)
    if (car.mesh) { lightsOn(car.mesh, 'player'); const lt = lightsOf(car.mesh); if (lt) lt.beacon = false; }
    player.driving = car; player.vx = player.vz = 0; ctx.pHuman.root.visible = false; sfx.coin();
    return true;
  }
  /** ... and out again (the room says where you stand: the next snapshot) */
  function leaveWheel() {
    const car = player.driving; if (!car) return false;
    player.driving = null; car.sirenOn = false; car.sirenHintT = 0;
    player.vy = 0; player.deckRoad = null; player.vx = player.vz = 0; player.speed = 0;
    ctx.pHuman.root.visible = true;
    if (car.mesh) lightsOff(car.mesh, 'abandoned');
    return true;
  }
  // role: who was driving (src/vehicle-roles.js: 'cabbie', 'tradie', 'courier', 'civilian'): dressed for it, and says so
  function ejectDriver(c, role = 'civilian') {
    const side = c.dz, sideZ = -c.dx; // driver's door is on the right (RHD): right of heading = (-dz, dx)
    const h = new Human(driverLook(role) || undefined, undefined, false);
    const d = { h, x: c.x - side * 1.6, z: c.z - sideZ * 1.6, t: 7, dirx: -side, dirz: -sideZ };
    // up on a deck (c.y: a car off the expressway): out onto the deck at its height, and away back down the lane (not
    // sideways over the barrier into thin air)
    if (Number.isFinite(c.y) && c.y - LY.groundY(c.x, c.z) > 1.2) { d.y = c.y; d.deck = true; d.dirx = -c.dx; d.dirz = -c.dz; d.x = c.x - side * 1.3; d.z = c.z - sideZ * 1.3; }
    h.setPos(d.x, d.y ?? LY.groundY(d.x, d.z), d.z);
    scene.add(h.root);
    S.officers.push({ ...d, civilian: true, role });
    subtitle(pick(DRIVER_LINES[role] || ['Driver: "Oi! That\'s my car, ya mongrel!"', 'Driver: "Get out of my car! Someone call the cops!"', 'Driver: "Are you serious?! That\'s a lease!"']), 3, true, null, { female: !!h.look?.female, age: h.look?.age });   // (their voice follows their body)
  }
  // The driver of a QPS car you take out of traffic is an officer in uniform (duty belt, Glock), out of the driver's door
  // and onto you at once. (It used to be ejectDriver's civilian - a random member of the public, "That's my car!" - and
  // the city AI treated them as a carjacked motorist.)
  function ejectOfficer(c) {
    const side = c.dz, sideZ = -c.dx;     // driver's door on the right (RHD), as ejectDriver
    const x = c.x - side * 1.6, z = c.z - sideZ * 1.6;
    const o = spawnOfficer(x, z);
    o.aware = true; o.tx = player.x; o.tz = player.z; o.heading = Math.atan2(player.x - x, player.z - z);
    subtitle(pick(['QPS: "Oi! Get out of the police car!"', 'QPS: "Step away from the vehicle! Now!"', 'QPS: "That\'s a police vehicle, mate! Out!"']), 3, true, o);
    return o;
  }
  // Where you can get out: the driver's side (right), else the left, else behind or in front - the first spot with a
  // floor at the car's level and room to stand. Up on a deck (a bridge, the motorway, an overpass: busjack.js
  // driveVehicle car.onDeck) that floor is the deck: you get out onto it and walk (main.js player.deckRoad). It used to
  // refuse outright anywhere off the street ("Not up here, mate"), which left you stuck in the car on the bridges.
  const _ex = { x: 0, z: 0 };
  function exitSpot(car) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), rx = -fz, rz = fx;
    const sz = (car.profile?.seatZ || 0) * car.len;   // bus: out by the cab
    const DK = world.decks, deck = car.onDeck ? car.deckRoad || null : null, cy = Number.isFinite(car.y) ? car.y : LY.groundY(car.x, car.z);
    const side = car.wid / 2 + 0.6, end = car.len / 2 + 0.6;
    for (const [a, b] of [[side, sz], [-side, sz], [0, -end], [0, end]]) {
      const x = car.x + rx * a + fx * b, z = car.z + rz * a + fz * b;
      let y = LY.groundY(x, z), road = null;
      if (DK && deck) {                              // on a deck: its surface, or the street at the foot of a ramp
        y = DK.support(x, z, cy, y, deck);
        if (!(y === y)) continue;
        road = DK.hit >= 0 ? DK.segRoad(DK.hit) : null;
        if (!road && !LY.walkable(x, z)) continue;
      } else if (!LY.walkable(x, z)) continue;
      if (world.col.pointBlocked(x, y + 0.5, z) || world.col.pointBlocked(x, y + 1.2, z)) continue;
      _ex.x = x; _ex.z = z;
      world.col.resolve(_ex, 0.25, y, 1.7, road);
      if (Math.abs(_ex.x - x) + Math.abs(_ex.z - z) > 0.3) continue;   // a barrier / wall right there
      return { x: _ex.x, z: _ex.z, y, road };
    }
    return null;
  }
  // force: thrown out whatever (a car that is going up: src/vehicle-damage.js)
  function exitCar(force = false) {
    const car = player.driving; if (!car) return false;
    if (S.raceMode && !force) { subtitle('Not mid-race. The flag first.', 1.4); return true; }   // (the Bus Grand Prix, the owner: no getting out of the bus)
    if (Math.abs(car.v) > 3 && !force) { subtitle('Slow down before you jump out.', 1.5); return true; }
    let at = exitSpot(car);
    if (!at && car.onDeck && !force) { subtitle('No room to get out here. Pull over somewhere.', 1.8); return true; }
    if (!at) {                                       // (in the street, boxed in: out on the right as ever; walls push you clear)
      const s = car.wid / 2 + 0.6, sz = (car.profile?.seatZ || 0) * car.len, up = car.onDeck && Number.isFinite(car.y);
      at = { x: car.x - Math.cos(car.heading) * s + Math.sin(car.heading) * sz, z: car.z + Math.sin(car.heading) * s + Math.cos(car.heading) * sz, y: up ? car.y : LY.groundY(car.x, car.z), road: up ? car.deckRoad || null : null };
    }
    player.driving = null;
    car.sirenOn = false; car.sirenHintT = 0;                         // (the siren with you: src/audio.js lets its voice go)
    player.x = at.x; player.z = at.z; player.y = at.y; player.vy = 0; player.deckRoad = at.road;
    if (car.online && (car.lift || 0) > 1.2) { player.y = car.y + 0.5; player.vy = 2; player.grounded = false; player.deckRoad = null; }   // (blown out of the Metro in the air: down from up there, as the room has it - server/rpg.mjs metroFalls)
    player.heading = car.heading;
    ctx.pHuman.root.visible = true;
    if (car.online) {   // (online: the room's car - it stays the room's and solid there, no footprint of our own; the room is told you're out, at any speed: audit C5 - it kept you at the wheel and steered with your walking keys)
      player.vx = player.vz = 0; player.speed = 0;
      lightsOff(car.mesh, 'abandoned');
      ctx.onlineForceExit?.();
      return true;
    }
    const a = { ...car, box: addVehicleCollider(world.col, car), t: 0 };   // its own footprint, at its level (a ramp; a deck)
    S.abandoned.push(a);
    lightsOff(car.mesh, 'abandoned');                                 // engine off: lamps off
    return true;
  }
  // Y / the SIREN button: a stolen QPS car's lights and siren on / off (anything else: no). It is only noise and light:
  // the car is still stolen, the wanted level and the chase go on exactly as before (nothing reads car.sirenOn but the
  // light bar here in updateDriving and the siren voice in src/audio.js). -> the new state, or null (not a police car).
  function toggleSiren(on) {
    const car = player.driving;
    if (!car?.police || car.mesh?.userData?.burnt) return null;
    car.sirenOn = on === undefined ? !car.sirenOn : !!on;
    car.sirenHintT = 0;
    const lt = lightsOf(car.mesh); if (lt) lt.beacon = car.sirenOn && !lt.broken.all;
    return car.sirenOn;
  }
  const tmp = { x: 0, z: 0 };   // still used by updateOfficers()
  // Physics come from car.profile (busjack.js). No profile (QPS units) = CAR_PROFILE = the old constants exactly.
  // (one env for every car this module drives; onImpact: walls / poles / buildings -> dents, sparks, crash damage in
  //  src/vehicle-damage.js)
  // (wet: the player's own car this step - it may run off the bank into the open river, where src/water/index.js sinks
  //  it and you swim out; the units never do)
  const driveEnv = { get col() { return ctx.onlineCol?.() || world.col; }, walkable: (x, z) => LY.walkable(x, z) || (driveEnv.wet && !!ctx.water?.carCanEnter(x, z)), groundY: LY.groundY, sfx, shake: ctx.shake, get decks() { return world.decks; } /* (online too: the room's world has the decks from the pack) */,   // (online: the room's own walls, no decks yet)
    onImpact: (car, dv, x, z, nx, nz, into, sp) => ctx.damage?.wall(car, dv, x, z, nx, nz, into, sp), wet: false };
  function driveCar(dt, car, input) {
    return driveVehicle(dt, car, input, driveEnv);
  }
  function updateDriving(dt, hold = false) {   // (hold: online through a dropout - the pedals and the wheel let go, the car rolls to a stop where the room will have it: src/multiplayer/online.js holding)
    const car = player.driving;
    const input = {
      throttle: !hold && (keys.KeyW || keys.ArrowUp), brake: !hold && (keys.KeyS || keys.ArrowDown),
      steerIn: hold ? 0 : (keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0), handbrake: !hold && !!(keys.Space || keys.ShiftLeft || keys.ShiftRight),   // (Shift: the handbrake too - a drift, in any car)
      feel: true,   // your car only: brake turn-in, handbrake slides (busjack.js FEEL)
    };
    const ON = !!ctx.onlineActive?.();       // (online: the room's car - the Metro's hover the room's too (its y on the record: src/multiplayer/online.js, server/metro.mjs), no knocking the room's parked cars loose, no water; the burnout is the shared sim's, src/sim/burnout.js)
    ctx.busjack?.hoverPre?.(car);                     // (the Metro hovering: driven at the road's level, the lift put back after - online as the room steps it, protocol 11)
    if (!ON && !(car.lift > 1)) ctx.busjack?.crash?.preDrive(car, dt);   // a parked / abandoned car in the way at speed is knocked loose, not a wall
    if (ON) ctx.onlineKnock?.(car, dt);      // (online: street lights, signs, bins, thin trees knocked over before the step, as the room does - src/sim/knockrules.js)
    const din = drift.pre(dt, car, input);   // (a burnout: held in place with the pedals off, its wheels spinning - online too: the room runs the same)
    driveEnv.wet = !ON; try { driveCar(dt, car, din); } finally { driveEnv.wet = false; }
    const skid = drift.post(dt, car, input);   // (its creep / wiggle / launch, the tyre marks and smoke; the squeal's level)
    ctx.busjack?.hoverPost?.(dt, car);
    // your lamps (src/vehicle-light-state.js): brake lights on S / the handbrake, reversing lamps, indicators on Z / X
    // (main.js sets car.indPress) or by themselves while the wheel is held over at a turning speed
    const press = car.indPress; car.indPress = null;
    const plt = driverLights(car, input, dt, { who: 'player', auto: true, manual: press ? { left: press === 'L', right: press === 'R' } : null });
    // a stolen QPS car's lights and siren (toggleSiren): the light bar flashes off the same beacon flag as the units'
    // (src/vehicle-lights.js), src/audio.js gives the siren a voice while car.sirenOn. A burnt-out shell has neither.
    if (car.sirenOn && (!car.police || plt?.broken.all || car.mesh?.userData?.burnt)) car.sirenOn = false;
    if (plt) plt.beacon = !!car.sirenOn;
    if (car.sirenHintT > 0 && (car.sirenHintT -= dt) <= 0) toast(ctx.sirenHint || 'Y: lights and siren', 3);
    player.x = car.x; player.z = car.z; player.heading = car.heading; player.speed = Math.abs(car.v);
    player.y = Number.isFinite(car.y) ? car.y : LY.groundY(car.x, car.z);   // car.y: up on a deck (busjack.js driveVehicle)
    // run people over: contact once a body (~0.22 m round) touches the car's box. Up on a deck (car.elevated) nobody
    // in the street below can be touched.
    const PED_R = 0.22, sh = Math.sin(car.heading), ch = Math.cos(car.heading), hl = car.len / 2, hw = car.wid / 2;
    for (const p of ctx.peds.list) {
      if (p.down > 0 || car.elevated) continue;
      const rx = p.x - car.x, rz = p.z - car.z;
      const lz = rx * sh + rz * ch, lx = rx * ch - rz * sh;
      const qz = lz - Math.max(-hl, Math.min(hl, lz)), qx = lx - Math.max(-hw, Math.min(hw, lx)), dq = Math.hypot(qx, qz);
      if (dq < PED_R) {
        // src/ragdoll.js: momentum from the car (mass, speed, where on the car) -> stagger / bonnet wrap / thrown
        // the person you hit cries out in their own voice, from their own few lines (src/reactions.js); the people who
        // saw it shout from src/ragdoll.js panic. (It was one of two lines, the same two clips every time.)
        const follow = () => ({ x: p.x, z: p.z }), who = { person: p, follow, speaker: p.h, key: p.h, female: p.h?.look?.female };
        if (Math.abs(car.v) > 2.5) {
          if (!ctx.peds.hit?.(p, { car, player: true }, 1.4)) p.down = 1.4;   // (was 6 s, then 3.5: everybody gets up quicker now)
          sfx.hurt(); ctx.peds.scare(p.x, p.z, 25); S.pedHits++; crime('ped', 0.8);
          // (src/streetlines.js crash: clipped slowly they're outraged, hit hard they cry out; a bystander helps, one rings 000)
          if (!StreetLines.crash(p, { vehicle: 'car', speed: Math.abs(car.v), byPlayer: true, down: true }).impact && !Reactions.say('hit_pain', who))
            subtitle(pick(['Pedestrian: "AAARGH!"', 'Someone screams: "He\'s running people over!"']), 2, true, null, { female: !!p.h?.look?.female, age: p.h?.look?.age });
        } else if (Math.abs(car.v) > 1.2 && ctx.peds.hit?.(p, { car, player: true })) {
          sfx.hurt();
          if (!StreetLines.crash(p, { vehicle: 'car', speed: Math.abs(car.v), byPlayer: true, down: false }).impact && !Reactions.say('near_miss', who))
            subtitle('Pedestrian: "Oi! You nearly ran me over!"', 2, true, null, { female: !!p.h?.look?.female, age: p.h?.look?.age });
        }
        else {   // nudged: the person steps clear of the bumper by the overlap (was a 0.5 m jump along world x)
          let ux = 0, uz = 0;
          if (dq > 1e-4) { ux = qx / dq; uz = qz / dq; } else if (hw - Math.abs(lx) < hl - Math.abs(lz)) ux = Math.sign(lx) || 1; else uz = Math.sign(lz) || 1;
          const k = PED_R - dq + 0.01;
          p.x += (ux * ch + uz * sh) * k; p.z += (uz * ch - ux * sh) * k;
        }
      }
    }
    for (const c of ctx.crackheads) {
      if (c.state === 'gone' || c.state === 'down' || car.elevated) continue;
      if (inVehicleBox(car, c.x, c.z, isBus(car.type) ? 0.4 : PED_R) && Math.abs(car.v) > 3) {   // (cars used a 2.4 m circle)
        c.hit(100, car.x, car.z, false); crime('ped', 0.5);
        if (c.state === 'down') Ragdolls.hit(c.h, c, { car, player: true, key: 't', state: 'down', onUp: upAndFlee });
      }
    }
    // QPS officers on foot (not the carjacked driver legging it): same ragdoll as anyone else
    for (const o of S.officers) {
      if (o.civilian || o.down > 0 || car.elevated || Math.abs(car.v) < 2.5 || !inVehicleBox(car, o.x, o.z, PED_R)) continue;
      if (Ragdolls.hit(o.h, o, { car, player: true })) { sfx.hurt(); crime('assault police', 1.5); }
    }
    // the Metro's middle and rear sections (src/busjack.js metroSections): people, crackheads and officers meet them too
    const secs = car.type === 'metro' ? ctx.busjack?.metroSections?.(car) : null;
    if (secs) for (let k = 0; k < secs.length; k++) {
      const sv = secs[k];
      vehiclePeople(sv, true);
      for (const o of S.officers) {
        if (o.civilian || o.down > 0 || car.elevated || Math.abs(car.v) < 2.5 || !inVehicleBox(sv, o.x, o.z, PED_R)) continue;
        if (Ragdolls.hit(o.h, o, { car, player: true })) { sfx.hurt(); crime('assault police', 1.5); }
      }
    }
    // shunting police cars is a crime too (online: the units here are local - the room's car meets none of them)
    for (const u of S.units) {
      if (ctx.onlineActive?.()) break;
      if (Math.abs((u.y || 0) - (car.y || 0)) > 2) continue;   // one of you is up on a deck
      const d = Math.hypot(u.x - car.x, u.z - car.z);
      const heavy = (car.profile?.mass || 0) > 5;   // stolen bus
      const contact = sweptContact(car, u);
      if (contact && ctx.busjack?.crash) {      // momentum, spin and damage both ways (src/vehicle-physics.js hitDriven)
        if (ctx.busjack.crash.hitDriven(car, car.profile, u, contact) > 6 && (S.ramT ?? 0) <= 0) { crime('ram', 0.6); S.ramT = 2; }
        continue;
      }
      if (contact) {
        const { nx, nz, depth } = contact;
        const share = heavy ? 0.15 : 0.5;
        car.x = contact.x - nx * (depth + 0.01) * share;
        car.z = contact.z - nz * (depth + 0.01) * share;
        car.heading = contact.heading;
        u.x += nx * (depth + 0.01) * (1 - share); u.z += nz * (depth + 0.01) * (1 - share);
        car.previousPose = { x: car.x, z: car.z, heading: car.heading };
        if (Math.abs(car.v - u.v) > 6) { sfx.crash(); ctx.shake(0.5); if (Math.abs(car.v) > Math.abs(u.v) + 3 && (S.ramT ?? 0) <= 0) { crime('ram', 0.6); S.ramT = 2; } }
        const closing = (Math.sin(car.heading) * car.v - Math.sin(u.heading) * u.v) * nx
          + (Math.cos(car.heading) * car.v - Math.cos(u.heading) * u.v) * nz;
        if (closing > 0) {
          car.v -= closing * (heavy ? 0.15 : 0.55) * (nx * Math.sin(car.heading) + nz * Math.cos(car.heading));
          u.v += closing * (heavy ? 0.85 : 0.55) * (nx * Math.sin(u.heading) + nz * Math.cos(u.heading));
        }
      }
    }
    // parked / abandoned / mission cars stay put: the same box contact as the police cars, all of the push on you
    for (const a of S.abandoned) {
      if (Math.abs(a.x - car.x) > 20 || Math.abs(a.z - car.z) > 20 || Math.abs((a.y || 0) - (car.y || 0)) > 2) continue;
      const c = sweptContact(car, a);
      if (c) {
        const v0 = car.v;
        car.x = c.x - c.nx * (c.depth + 0.01); car.z = c.z - c.nz * (c.depth + 0.01); car.heading = c.heading;
        car.v = car.profile?.arcade ? -Math.sign(v0) * Math.min(Math.abs(v0) * 0.1, 1.5) : v0 * -0.2;   // (no big bounce back)
        if (Math.abs(v0) > 4) ctx.damage?.impact(car, Math.abs(v0 - car.v), c.x + c.nx * car.len / 2, c.z + c.nz * car.len / 2, c.nx, c.nz, 'vehicle');
        car.previousPose = { x: car.x, z: car.z, heading: car.heading };
      }
    }
    if (keys.KeyH && !S.hornT) { if (isBus(car.type)) { S.hornT = 0.7; busHorn(sfx); } else { S.hornT = 0.5; sfx.horn(car.x, car.z, false); } noise(car.x, car.z, NOISE.horn); }
    S.hornT = Math.max(0, (S.hornT || 0) - dt);
    S.ramT = Math.max(0, (S.ramT || 0) - dt);
    // tyres: a squeal while it slides sideways, the handbrake drags it, it brakes hard or spins its wheels (src/drift.js
    // eases the level; src/audio.js skid -> src/skidsynth.js, burn: a burnout's rough scrub under it). It stops calling
    // when the level's gone (the squeal's own tail fades it out).
    const sp = Math.abs(car.v), DS = drift.state(car);
    if (skid > 0.02) sfx.skid?.(skid, DS ? DS.burnK : 0, DS ? DS.pitch : 0.5, true);   // (true: a car - the recorded tyres)
    // the camera: free look, held while you look (and 2.5 s after), then back behind the car; Q held looks behind
    // (src/drivecam.js; the arrow keys turn it like the mouse does)
    if (keys.ArrowLeft || keys.ArrowRight) lookInput(cam);
    driveCamYaw(cam, car.heading, sp, dt, !!keys.KeyQ);
  }

  // ---------------------------------------------------------------- police units
  // where a unit may come and go: out of the player's sight (src/sight.js - behind the camera, outside its view or
  // behind a building) or further off than VIEW.far. (It used to be a building test for points nearer than 110 m on a
  // 110-230 m ring - none - so a QPS car could appear in the road ahead: the iPhone report of 2026-10-09.)
  const unitHidden = (x, z, y = null) => !sight.ready || !sight.seen(x, y, z, { r: 3 });
  const bodyHidden = (x, z, y = null) => !sight.ready || !sight.seen(x, y, z, { r: 1, far: OFFICER_GONE });
  // Where a unit appears (police response pass, 2026-10-10 - tools/perf/police_probe.mjs): a few candidate points on real
  // lanes in rings round you (70-180 m first, out to ~540 m), each out of your sight (src/sight.js through
  // RN.randomLaneNear: out of the camera's view or behind a building within SIGHT.far), and then the one with the
  // SHORTEST DRIVE to you along the police graph - a unit round the corner, not one across the river or 500 m down a
  // one-way grid (a straight-line ring said nothing about how long the drive was). Beyond SIGHT.far a point counts as
  // hidden only if you couldn't see it at any distance either (a desktop sees 3.4 km down a clear street, and a car
  // appearing 300 m down it is a pop-in too); if every candidate is in plain view that far off, the nearest drive of
  // those (small and far - the old rule) rather than no police at all. Nowhere at all (no lane found): null, tried again
  // shortly (update). o.x / o.z: where it's going (default you).
  const SPAWN_RINGS = [[70, 180], [70, 240], [90, 300], [110, 380], [140, 460], [170, 540]];
  // A route ends with the leg from the road point nearest the target to the target itself. For someone on foot well off
  // the road (the Mall, a riverwalk, a park) that leg is no road at all: the unit drove off the carriageway at the
  // building line and K-turned there for a minute (tools/perf/police_probe.mjs, Eagle St, 2026-10-10). Longer than
  // `max` m: the route stops at the kerb and the officers get out and run the rest (unitAI onFootReach).
  const OFFROAD_LEG = 25;
  function offRoadLeg(path, max) {
    const n = path.length;
    if (n > 2 && Math.hypot(path[n - 1][0] - path[n - 2][0], path[n - 1][1] - path[n - 2][1]) > max) path.pop();
    return path;
  }
  const routeLen = (p, x, z) => { let L = p.length ? Math.hypot(p[0][0] - x, p[0][1] - z) : Infinity; for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return L; };
  function spawnUnit(o = {}) {
    const tx = o.x ?? player.x, tz = o.z ?? player.z;
    let sp = null, path = null;
    if (sight.ready) {
      const hidden = [], open = [];
      for (let k = 0; k < SPAWN_RINGS.length && hidden.length < 4; k++) for (let i = 0; i < 3; i++) {
        const p = RN.randomLaneNear(tx, tz, SPAWN_RINGS[k][0], SPAWN_RINGS[k][1], Math.random, false, VIEW.far);
        if (!p) continue;
        const d = Math.hypot(p.x - sight.x, p.z - sight.z);
        // (within SIGHT.far the lane wrapper has already made sure it's out of sight)
        if (d < VIEW.far || !sight.seen(p.x, null, p.z, { r: 3, far: 1e5 })) hidden.push(p); else open.push(p);
      }
      const pool = hidden.length ? hidden : open;
      if (!pool.length) return null;
      pool.sort((a, b) => Math.hypot(a.x - tx, a.z - tz) - Math.hypot(b.x - tx, b.z - tz));
      let best = Infinity;
      for (const p of pool.slice(0, 4)) {                // (four routes at most: a spawn is one A* each)
        const r = policeRoute(PG, W, p.x, p.z, tx, tz), L = routeLen(r, p.x, p.z);
        if (L < best) { best = L; sp = p; path = r; }
      }
      S.lastSpawn = { d: Math.round(Math.hypot(sp.x - tx, sp.z - tz)), route: Math.round(best), hidden: hidden.length > 0, cands: hidden.length + open.length };
    } else for (let k = 0; k < 4 && !sp; k++) sp = RN.randomLaneNear(tx, tz, 110 - k * 15, 230 + k * 60, Math.random, false, k < 2 ? 110 : 0);
    let x, z, heading;
    if (sp) {
      x = sp.x; z = sp.z; heading = Math.atan2(sp.dirx, sp.dirz);
      // facing the way its drive starts, when that's no more than a turn off its lane (not a U-turn in the road)
      const q = path && path.find(n => Math.hypot(n[0] - x, n[1] - z) > 8);
      if (q) { const h = Math.atan2(q[0] - x, q[1] - z); let dh = h - heading; while (dh > Math.PI) dh -= 6.283; while (dh < -Math.PI) dh += 6.283; if (Math.abs(dh) < 1.2) heading = h; }
    } else {
      const r = W.nearestRoad(tx + 120, tz, 400);
      x = r ? r.x : tx + 120; z = r ? r.z : tz; heading = Math.atan2(tx - x, tz - z);
    }
    const type = ctx.hasPoliceSuv && Math.random() < (S.suvOdds ?? 0.4) ? 'police_suv' : 'police';   // (S.suvOdds: the two-client check's setup asks for SUVs - src/dev/netdump.js wanted2suv)
    const mesh = makeVehicleMesh(type, 0xffffff);
    mesh.position.set(x, 0, z); mesh.rotation.y = heading;
    scene.add(mesh);
    const u = newUnit(mesh, type, x, z, heading, 6);
    if (path && path.length > 1) { u.path = path; u.pi = 0; u.repath = 2.2 + Math.random() * 0.8; if (!player.driving) offRoadLeg(u.path, OFFROAD_LEG); }   // (the drive it was picked for)
    return u;
  }
  // ---------------------------------------------------------------- Triple Zero (P / the 000 button: main.js call000)
  // You ring the police: a unit is dispatched like any other (out of sight, the shortest drive: spawnUnit) after a short
  // dispatch delay, drives to you with the lights and siren on, pulls up at the kerb nearest you and stays on the job a
  // while, then drives off and goes once out of sight. It used to be a car put down 7 m from you after 16 s - in plain
  // view, standing still - that vanished 22 s later wherever you were looking, and a second call within 2 minutes got
  // "already on the way" with nothing coming. Nowhere to appear just now: tried again every half second. If you're
  // wanted (or become it) it is simply one of the pursuit units. -> the call: { t, arrived, done, unit, mesh, why }
  const CALL = Object.freeze({ dispatch: [2, 4], stay: 25, arriveD: 35, giveUp: 150 });
  function call000(why = 'help') {
    if (S.call && !S.call.done) return S.call;
    const c = S.call = { t: 0, delay: rnd(CALL.dispatch[0], CALL.dispatch[1]), retryT: 0, arrived: false, arrivedT: null, done: false, unit: null, why, tries: 0,
      get mesh() { return this.unit?.mesh || null; } };
    return c;
  }
  function updateCall(dt) {
    const c = S.call;
    if (!c || c.done) return;
    c.t += dt;
    if (c.unit && (c.unit.leaving || !S.units.includes(c.unit))) { c.done = true; return; }   // (called off: clearWanted, a bust, a respawn)
    if (c.unit && !c.unit.responder) { c.done = true; return; }                                // (joined a pursuit: see unitAI)
    if (!c.unit) {
      if (c.t < c.delay || (c.retryT -= dt) > 0) return;
      const u = spawnUnit();
      c.tries++;
      if (!u) { c.retryT = 0.5; if (c.t > CALL.giveUp) c.done = true; return; }
      u.responder = c; c.unit = u; u.mode = 'respond'; u.gx = player.x; u.gz = player.z;
      offRoadLeg(u.path, 0);                                     // (to the kerb nearest you: unitAI)
    }
  }
  function newUnit(mesh, type, x, z, heading, v) {
    const u = { mesh, type, x, z, heading, v, steer: 0, len: mesh.userData.len || 4.8, wid: mesh.userData.wid || 1.9,
      path: [], pi: 0, repath: Math.random() * 0.5, stuckT: 0, revT: 0, stucks: 0, officersOut: false, maxV: pursuitBaseV(S.wanted), _paced: pursuitBaseV(S.wanted), leaving: false, closeT: 0,
      // perception + search (see "what the police know"): sees = its own line of sight; mode 'pursue' (eyes on you) |
      // 'respond' (driving to the radio contact) | 'search' (the likely exits around it); gx/gz = where it's heading
      lookT: 0, sees: false, mode: 'respond', seq: -1, gx: x, gz: z, sp: [], spi: 0, sR: SEARCH_R, scx: x, scz: z, svx: 0, svz: 0 };
    S.units.push(u);
    return u;
  }
  /**
   * Police near trouble: the traffic's patrol car (src/osm/traffic.js _patrol, within 300 m of a wanted suspect) joins
   * in. It leaves the traffic as a pursuit unit with its own officers aboard - lights and siren on, routed like any unit -
   * instead of a fresh unit appearing out of nowhere. -> true when taken on (no more units needed: false).
   */
  function adoptUnit(c) {
    if (!c || S.wanted <= 0 || S.busted || !isPoliceType(c.type)) return false;
    let active = 0;
    for (const u of S.units) if (!u.leaving) active++;
    if (active >= Math.min(4, S.wanted)) return false;
    const tc = ctx.traffic?.cars, i = tc ? tc.indexOf(c) : -1;
    if (i < 0) return false;
    tc.splice(i, 1);
    const u = newUnit(c.mesh, c.type, c.x, c.z, Math.atan2(c.dx, c.dz), c.v);
    if (Number.isFinite(c.y)) u.y = c.y;
    u.repath = 0; u.adopted = true;
    S.spawnT = Math.max(S.spawnT ?? 0, 6);
    return true;
  }
  // a unit's own eyes: a line from its driver's eye height to you, SIGHT.unitCar / unitFoot metres. Spotting you takes a
  // staggered check (a few a second: a reaction time); once it has you it re-checks every frame, so the moment the line
  // breaks it stops reporting where you are (it never "sees" you a beat round the corner).
  function unitLook(u, d, dt) {
    u.lookT -= dt;
    if (u.sees || u.lookT <= 0) {
      u.lookT = LOOK_DT[0] + Math.random() * (LOOK_DT[1] - LOOK_DT[0]);
      u.sees = !u.leaving && player.hp > 0 && d < (player.driving ? SIGHT.unitCar : SIGHT.unitFoot) &&
        sightLine(u.x, baseOf(u.x, u.z, u.y) + EYE_UNIT, u.z, player.x, suspectEye(), player.z);
    }
    if (u.leaving) u.sees = false;
    if (u.sees) spotted('unit');
    return u.sees;
  }
  // Where a unit goes when it can't see you: the radio contact, projected along the velocity it was seen with; there,
  // with nothing in sight, the likely ways out (searchExits: heading-first, spread over the units), then wider rings.
  function unitGoal(u, sees) {
    if (sees) { u.mode = 'pursue'; u.gx = player.x; u.gz = player.z; return; }
    const c = S.contact;
    if (!c) { if (u.mode !== 'search') startSearch(u, u.x, u.z, 0, 0); }        // no report at all: look round here
    else if (u.seq !== c.seq) {                                                  // news on the radio (or it just lost you)
      u.seq = c.seq; u.mode = 'respond';
      let px = c.vx * LEAD, pz = c.vz * LEAD;
      const pl = Math.hypot(px, pz); if (pl > LEAD_MAX) { px *= LEAD_MAX / pl; pz *= LEAD_MAX / pl; }
      const ox = u.gx, oz = u.gz;
      u.gx = c.x + px; u.gz = c.z + pz;
      if (Math.hypot(u.gx - ox, u.gz - oz) > 40) u.repath = Math.min(u.repath, Math.random() * 0.3);   // re-plan soon (staggered)
    }
    const dg = Math.hypot(u.gx - u.x, u.gz - u.z);
    // there: a car suspect's trail goes cold at once; for one on foot the officers get out first (see below)
    if (u.mode === 'respond' && c && dg < 20 && (c.car || u.officersOut || u.revT > 0)) startSearch(u, c.x, c.z, c.vx, c.vz);
    else if (u.mode === 'search' && dg < 10) nextSearchPoint(u);           // (at the junction: it has looked down the streets)
  }
  function startSearch(u, cx, cz, vx, vz) {
    u.mode = 'search'; u.scx = cx; u.scz = cz; u.svx = vx; u.svz = vz; u.sR = SEARCH_R;
    u.sp = searchExits(PG, cx, cz, vx, vz, u.sR); u.spi = 0;
    nextSearchPoint(u);
  }
  function nextSearchPoint(u) {
    for (let ring = 0; ring < 4; ring++) {
      while (u.spi < u.sp.length) {                 // the best exit no other searching unit is already heading for
        const p = u.sp[u.spi++];
        if (S.units.some(v => v !== u && !v.leaving && v.mode === 'search' && Math.hypot(v.gx - p[0], v.gz - p[1]) < 30)) continue;
        u.gx = p[0]; u.gz = p[1]; u.repath = Math.min(u.repath, Math.random() * 0.3);
        return;
      }
      u.sR = u.sR >= SEARCH_R_MAX ? SEARCH_R : u.sR * 2;   // a wider ring (then round again)
      u.sp = searchExits(PG, u.scx, u.scz, u.svx, u.svz, u.sR); u.spi = 0;
    }
    const np = RN.nearestLanePoint?.(u.x + Math.sin(u.heading) * 40, u.z + Math.cos(u.heading) * 40, 80, lanePt);   // nowhere left: cruise on
    u.gx = np ? np.x : u.x + Math.sin(u.heading) * 60; u.gz = np ? np.z : u.z + Math.cos(u.heading) * 60;
  }
  // ---------------------------------------------------------------- police cars and officers have bodies
  // (the user, playing: police cars "always go inside each other", and so did the officers chasing him.) A unit brakes
  // to stop short of the body in front (another unit, the traffic, a BearCat, a parked car), goes round one that isn't
  // moving, and after every unit has moved no unit overlaps anything (carContacts). People: bodyContacts.
  const FA = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 }, FB = { x: 0, z: 0, fx: 0, fz: 1, hl: 1, hw: 1 };
  const PASS_LAT = 3.2;                               // m: pulling out to go round a car that won't move (about a lane)
  const vfx = v => v.heading == null ? v.dx : Math.sin(v.heading), vfz = v => v.heading == null ? v.dz : Math.cos(v.heading);
  /** every car a unit can meet: the units, the traffic, the BearCats, the parked / abandoned cars */
  function eachCar(fn) {
    for (let i = 0; i < S.units.length; i++) fn(S.units[i]);
    const tc = ctx.traffic?.cars; if (tc) for (let i = 0; i < tc.length; i++) fn(tc[i]);
    const tr = ctx.swat?.trucks; if (tr) for (let i = 0; i < tr.length; i++) fn(tr[i]);
    for (let i = 0; i < S.abandoned.length; i++) fn(S.abandoned[i]);
  }
  /** free road in front of unit u to the nearest body in its way (m, Infinity: clear); lat shifts the corridor sideways
   *  (+ = to its right): going round something, it checks the lane it's pulling into. dir: the corridor's direction
   *  ({fx, fz}; default the unit's heading), e.g. the passing line while it's still angled across the road */
  let gapWho = null;                                  // (what gapAhead found in the way)
  function gapAhead(u, lat = 0, dir = null) {
    const fx = dir ? dir.fx : Math.sin(u.heading), fz = dir ? dir.fz : Math.cos(u.heading), reach = 8 + Math.abs(u.v) * 1.8, box = reach + 10;
    let best = Infinity;
    gapWho = null;
    eachCar(o => {
      if (o === u || !o.len || Math.abs((o.y || 0) - (u.y || 0)) > 2) return;
      const rx = o.x - u.x, rz = o.z - u.z;
      if (rx > box || rx < -box || rz > box || rz < -box) return;
      const along = rx * fx + rz * fz, side = rx * fz - rz * fx - lat;
      if (along <= 0) return;
      const ofx = vfx(o), ofz = vfz(o), c = Math.abs(ofx * fx + ofz * fz), s = Math.abs(ofx * fz - ofz * fx);
      const wid = o.wid || 1.9, halfAlong = o.len / 2 * c + wid / 2 * s, halfSide = o.len / 2 * s + wid / 2 * c;   // its box, seen from ours
      if (Math.abs(side) > u.wid / 2 + halfSide + 0.3) return;
      const gap = along - u.len / 2 - halfAlong;
      if (gap < reach && gap < best) { best = gap; gapWho = o; }
    });
    return best;
  }
  /** the nearest person (crowd, crackhead, eshay) in the unit's path within braking reach: the gap to them (m), or Infinity */
  function peopleAhead(u) {
    const fx = Math.sin(u.heading), fz = Math.cos(u.heading), reach = 6 + Math.abs(u.v) * 1.6, half = u.wid / 2 + 0.5;
    if (u.v < 0.5) return Infinity;
    let best = Infinity;
    const test = (x, z) => {
      const rx = x - u.x, rz = z - u.z;
      if (rx > reach + 4 || rx < -reach - 4 || rz > reach + 4 || rz < -reach - 4) return;
      const along = rx * fx + rz * fz, side = rx * fz - rz * fx;
      if (along <= 0 || side > half || side < -half) return;
      const g = along - u.len / 2;
      if (g < reach && g < best) best = g;
    };
    const list = ctx.peds?.list || [];
    for (let i = 0; i < list.length; i++) { const p = list[i]; if (!(p.down > 0) && !p.h?.rag) test(p.x, p.z); }
    for (const c of ctx.crackheads || []) if (c.state !== 'gone' && c.state !== 'down') test(c.x, c.z);
    return best;
  }
  // A police car (a unit, a SERT BearCat) meets people as any car does (map fault f0028: they drove through the crowd as if
  // nobody was there): faster than a walk, whoever it touches is knocked down (src/ragdoll.js via peds.hit: wrap, throw,
  // stagger), cries out and the bystanders react (src/streetlines.js crash); at a crawl they're nudged out of the way.
  // Not the street under a deck it's on (v.elevated), nor you (the player's hits are main.js / traffic's own).
  const PEOPLE_R = 0.22;
  function vehiclePeople(v, mine = false) {   // (mine: a section of YOUR Metro - your crime, your hits)
    if (!v || v.elevated || !v.len || !Number.isFinite(v.x)) return;
    const sp = Math.abs(v.v || 0), h = Number.isFinite(v.heading) ? v.heading : 0, sh = Math.sin(h), ch = Math.cos(h), hl = v.len / 2, hw = v.wid / 2;
    const list = ctx.peds?.list || [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.down > 0 || p.h?.rag || Math.abs(p.x - v.x) > hl + 2 || Math.abs(p.z - v.z) > hl + 2) continue;
      const rx = p.x - v.x, rz = p.z - v.z, lz = rx * sh + rz * ch, lx = rx * ch - rz * sh;
      const qz = lz - Math.max(-hl, Math.min(hl, lz)), qx = lx - Math.max(-hw, Math.min(hw, lx)), dq = Math.hypot(qx, qz);
      if (dq >= PEOPLE_R) continue;
      if (sp > 2.5) {
        if (!ctx.peds.hit?.(p, mine ? { car: v, player: true } : { car: v }, 1.4)) p.down = 1.4;
        ctx.peds.scare?.(p.x, p.z, 25);
        if (mine) { sfx.hurt(); S.pedHits++; crime('ped', 0.8); } else S.copPedHits = (S.copPedHits || 0) + 1;
        StreetLines.crash(p, { vehicle: 'car', speed: sp, byPlayer: mine, down: true });
      } else {
        let ux = 0, uz = 0;
        if (dq > 1e-4) { ux = qx / dq; uz = qz / dq; } else if (hw - Math.abs(lx) < hl - Math.abs(lz)) ux = Math.sign(lx) || 1; else uz = Math.sign(lz) || 1;
        const k = PEOPLE_R - dq + 0.01;
        p.x += (ux * ch + uz * sh) * k; p.z += (uz * ch - ux * sh) * k;
      }
    }
    for (const c of ctx.crackheads || []) {
      if (c.state === 'gone' || c.state === 'down' || sp <= 3 || !inVehicleBox(v, c.x, c.z, PEOPLE_R)) continue;
      c.hit(100, v.x, v.z, false); if (mine) crime('ped', 0.5);
      if (c.state === 'down') Ragdolls.hit(c.h, c, mine ? { car: v, player: true, key: 't', state: 'down', onUp: upAndFlee } : { car: v, key: 't', state: 'down', onUp: upAndFlee });
    }
  }
  const roadA = {}, roadB = {};
  /** stuck behind something that doesn't move: the side to go round it on (+1 right / -1 left of the unit, 0: none).
   *  The side towards the road's centre line first (the kerb side only if that's all there is), on the carriageway, not
   *  into a building, with a clear lane ahead. */
  function passSide(u) {
    const fx = Math.sin(u.heading), fz = Math.cos(u.heading);
    const rc = W.nearestRoad?.(u.x, u.z, 20, true, roadA);
    const toC = rc ? Math.sign((rc.x - u.x) * fz - (rc.z - u.z) * fx) : 0;
    for (const sg of toC < 0 ? [-1, 1] : [1, -1]) {
      const px = u.x + fx * 6 + fz * sg * PASS_LAT, pz = u.z + fz * 6 - fx * sg * PASS_LAT;
      if (world.col.pointBlocked(px, 1, pz)) continue;
      const rr = W.nearestRoad?.(px, pz, 12, true, roadB);
      if (W.nearestRoad && (!rr || rr.dist > (rr.half ?? 5) + 0.5)) continue;       // off the carriageway
      if (gapAhead(u, sg * PASS_LAT) > 6) return sg;
    }
    return 0;
  }
  /** after all the units have moved: two units share the push; the traffic (on its lanes), a BearCat and a parked car
   *  stay put and the unit takes all of it. The speed into the contact goes (as your car's does, updateDriving). */
  function carContacts() {
    const U = S.units;
    for (let i = 0; i < U.length; i++) {
      const u = U[i];
      for (let j = i + 1; j < U.length; j++) bump(u, U[j], 0.5);
      const tc = ctx.traffic?.cars; if (tc) for (let k = 0; k < tc.length; k++) bump(u, tc[k], 1);
      const tr = ctx.swat?.trucks; if (tr) for (let k = 0; k < tr.length; k++) bump(u, tr[k], 1);
      for (let k = 0; k < S.abandoned.length; k++) bump(u, S.abandoned[k], 1);
      // your car: updateDriving has already settled your own move against the units; a unit that then drives into you
      // backs off (it was its move)
      if (player.driving) {
        bump(u, player.driving, 1);
        const ms = player.driving.type === 'metro' ? ctx.busjack?.metroSections?.(player.driving) : null;   // (its sections behind)
        if (ms) for (let k = 0; k < ms.length; k++) bump(u, ms[k], 1);
      }
    }
  }
  function bump(u, o, share) {
    if (!o.len || !o.wid || Math.abs(o.x - u.x) > 12 || Math.abs(o.z - u.z) > 12 || Math.abs((o.y || 0) - (u.y || 0)) > 2) return;
    const c = boxContact(footprintInto(FA, u), footprintInto(FB, o));
    if (!c) return;
    // hard hits (src/vehicle-physics.js): a unit ramming the traffic knocks the car out of it; ramming YOUR car shoves
    // it, spins it and damages both (gentle contacts below: the unit just backs off)
    const XC = ctx.busjack?.crash;
    if (XC && share === 1 && o.dx !== undefined && o.heading === undefined && XC.ramTraffic(u, o, c)) return;
    if (XC && o === player.driving && (Math.sin(u.heading) * u.v - Math.sin(o.heading) * o.v) * c.nx + (Math.cos(u.heading) * u.v - Math.cos(o.heading) * o.v) * c.nz > 3) {
      const ram = () => XC.hitDriven(o, o.profile, u, { x: o.x, z: o.z, heading: o.heading, depth: c.depth, nx: -c.nx, nz: -c.nz }, 0.5);
      if (ctx.onlineActive?.() && ctx.onlineCarPush) ctx.onlineCarPush(o, ram); else ram();   // (online: the room's car - the push goes to the room with the input, src/multiplayer/fights.js; the audit's H12)
      if (u.mesh) { u.mesh.position.x = u.x; u.mesh.position.z = u.z; }
      return;
    }
    const k = c.depth + 0.01, nx = c.nx, nz = c.nz;                 // (from u towards o)
    u.x -= nx * k * share; u.z -= nz * k * share;
    if (u.mesh) { u.mesh.position.x = u.x; u.mesh.position.z = u.z; }
    if (share < 1) { o.x += nx * k * (1 - share); o.z += nz * k * (1 - share); if (o.mesh) { o.mesh.position.x = o.x; o.mesh.position.z = o.z; } }
    const ufx = Math.sin(u.heading), ufz = Math.cos(u.heading), ofx = vfx(o), ofz = vfz(o), ov = o.v || 0;
    const closing = (ufx * u.v - ofx * ov) * nx + (ufz * u.v - ofz * ov) * nz;
    if (closing <= 0) return;
    u.v -= closing * (share < 1 ? 0.55 : 0.9) * (nx * ufx + nz * ufz);
    if (share < 1) o.v += closing * 0.55 * (nx * ofx + nz * ofz);
    if (closing > 5 && Math.hypot(u.x - player.x, u.z - player.z) < 60) sfx.crash();
  }
  // a unit out of the chase (wrecked: src/vehicle-damage.js): the officers get out (if still aboard), the car slides on
  // as a wreck (src/vehicle-physics.js) and ends up an abandoned car / burnt shell; its light bar goes dark
  function wreckUnit(u, i) {
    S.units.splice(i, 1);
    if (!u.officersOut && !ctx.damage?.state(u.mesh)?.burnt) {
      u.officersOut = true;
      for (const s of [-1, 1]) { const o = spawnOfficer(u.x + Math.cos(u.heading) * s * 1.8, u.z - Math.sin(u.heading) * s * 1.8, u); o.down = 1.2; }
    }
    const lt = lightsOf(u.mesh); if (lt) { lt.beacon = false; lt.hazard = !ctx.damage?.state(u.mesh)?.burning; }
    const XC = ctx.busjack?.crash;
    if (XC) XC.toWreck(u, 'unit');
    else S.abandoned.push({ mesh: u.mesh, len: u.len, wid: u.wid, type: u.type, x: u.x, z: u.z, y: u.y, heading: u.heading, v: 0, steer: 0, police: true, box: addVehicleCollider(world.col, u), t: 0 });
  }
  // people have bodies too: the officers (and a carjacked driver) keep BODY_R x 2 apart, from each other and the SERT,
  // stay 0.6 m off you (they grab at 0.8-1 m), and are pushed out of every car: the units, the traffic, the BearCats,
  // yours. Walls win: world.col.resolve after the pushes. (The SERT move after this, in swat.update: a frame behind.)
  const BODY_R = 0.35, OFF_PLAYER = 0.6;
  function pushOutOfCar(p, v, r) {
    if (!v?.len || Math.abs((v.y || 0) - LY.groundY(p.x, p.z)) > 2.5) return;
    const fx = vfx(v), fz = vfz(v), rx = p.x - v.x, rz = p.z - v.z;
    const lz = rx * fx + rz * fz, lx = rx * fz - rz * fx, hl = v.len / 2 + r, hw = (v.wid || 1.9) / 2 + r;
    if (lz >= hl || lz <= -hl || lx >= hw || lx <= -hw) return;
    const ox = hw - Math.abs(lx), oz = hl - Math.abs(lz);
    if (ox < oz) { const d = (lx < 0 ? -1 : 1) * ox; p.x += fz * d; p.z -= fx * d; }
    else { const d = (lz < 0 ? -1 : 1) * oz; p.x += fx * d; p.z += fz * d; }
  }
  function apart(a, b) {
    if (a === b || b.down > 0 || b.h?.rag) return;
    const dx = b.x - a.x, dz = b.z - a.z, d2 = dx * dx + dz * dz, min = BODY_R * 2;
    if (d2 >= min * min) return;
    const d = Math.sqrt(d2), nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0, k = (min - d) / 2;
    a.x -= nx * k; a.z -= nz * k; b.x += nx * k; b.z += nz * k;
  }
  function bodyContacts() {
    const A = S.officers, B = ctx.swat?.officers || [], tc = ctx.traffic?.cars || [], tr = ctx.swat?.trucks || [];
    const up = o => !(o.down > 0) && !o.h?.rag;
    for (let pass = 0; pass < 8; pass++) {             // (relaxation passes: a crowd heading for one spot settles in a frame)
      for (let i = 0; i < A.length; i++) {
        const o = A[i];
        if (!up(o)) continue;
        if (!player.driving && player.down <= 0 && player.hp > 0) {
          const dx = o.x - player.x, dz = o.z - player.z, d = Math.hypot(dx, dz);
          if (d < OFF_PLAYER && canReach(o)) { const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0; o.x = player.x + nx * OFF_PLAYER; o.z = player.z + nz * OFF_PLAYER; }
        }
        for (let j = i + 1; j < A.length; j++) apart(o, A[j]);
        for (let j = 0; j < B.length; j++) apart(o, B[j]);
      }
    }
    for (let i = 0; i < A.length; i++) {
      const o = A[i];
      if (!up(o)) continue;
      for (let j = 0; j < S.units.length; j++) pushOutOfCar(o, S.units[j], BODY_R);
      for (let j = 0; j < tc.length; j++) { const c = tc[j]; if (Math.abs(c.x - o.x) < 8 && Math.abs(c.z - o.z) < 8) pushOutOfCar(o, c, BODY_R); }
      for (let j = 0; j < tr.length; j++) pushOutOfCar(o, tr[j], BODY_R);
      if (player.driving) pushOutOfCar(o, player.driving, BODY_R);
      tmp.x = o.x; tmp.z = o.z;
      if (o.deck) world.col.resolve(tmp, BODY_R, o.y, 1.7, o.deckRoad || null); else world.col.resolve(tmp, BODY_R);
      o.x = tmp.x; o.z = tmp.z;
      o.h.setPos(o.x, oBase(o), o.z, o.heading);
    }
    for (let i = 0; i < B.length; i++) {
      const s = B[i];
      if (s.down > 0 || s.h?.rag) continue;
      for (let j = i + 1; j < B.length; j++) apart(s, B[j]);
      for (let j = 0; j < S.units.length; j++) pushOutOfCar(s, S.units[j], BODY_R);
      tmp.x = s.x; tmp.z = s.z; world.col.resolve(tmp, BODY_R); s.x = tmp.x; s.z = tmp.z;
    }
    // and you, on foot, don't walk through a police car (it's not in the static colliders: it moves)
    if (!player.driving && !player.riding && player.down <= 0) {
      const px = player.x, pz = player.z;
      for (let j = 0; j < S.units.length; j++) pushOutOfCar(player, S.units[j], 0.3);   // (online too: the push rides with the input as a nudge - src/multiplayer/online.js beforeStep)
      if (player.x !== px || player.z !== pz) {             // (never out of the car and into a wall)
        tmp.x = player.x; tmp.z = player.z; world.col.resolve(tmp, 0.25, player.y); player.x = tmp.x; player.z = tmp.z;
        ctx.pHuman?.setPos(player.x, player.y, player.z, player.heading);
      }
    }
  }
  // A unit's pace (src/vehicle-physics.js PURSUIT): its top speed for the stars, and from 3 stars a catch-up boost while
  // it is well behind you and out of your view (behind the camera, round a building) - it turns up in your mirrors
  // instead of falling hopelessly behind a faster car, and drops back to its base speed once you can see it.
  const _top = { maxV: 0, boost: 0 };
  function unitPace(u, d, dt) {
    if (u._paced !== undefined && u.maxV !== u._paced) return;    // (its top speed set by something else: a harness, a mission)
    if (u.leaving) { u.maxV = u._paced = pursuitBaseV(S.wanted); u.boost = 0; u.profile = undefined; return; }
    u.viewT = (u.viewT || 0) - dt;
    if (u.viewT <= 0) {                                          // (a few times a second: the occlusion test walks the raster)
      u.viewT = 0.25 + (S.units.indexOf(u) % 4) * 0.025;            // (staggered per unit; no Math.random: the harnesses are seeded)
      const cx = Number.isFinite(cam?.x) ? cam.x : player.x, cz = Number.isFinite(cam?.z) ? cam.z : player.z;
      const vx = u.x - cx, vz = u.z - cz, dl = Math.hypot(vx, vz) || 1, yaw = Number.isFinite(cam?.yaw) ? cam.yaw : player.heading;
      const facing = (vx * Math.sin(yaw) + vz * Math.cos(yaw)) / dl;
      u.inView = dl < 220 && (dl < 12 || facing > 0.68) && !RN.occluded?.(cx, cz, u.x, u.z);
    }
    const pv = player.driving ? Math.abs(player.driving.v) : 0;
    pursuitTop(S.wanted, d, !!u.inView || u.mode === 'search', pv, _top);   // (searching blind: no boost)
    u.maxV = u._paced = _top.maxV; u.boost = _top.boost;
    u.profile = S.wanted >= 3 ? pursuitProfile(CAR_PROFILE, S.wanted, u.boost) : undefined;
  }
  function unitAI(u, dt) {
    const tx = player.x, tz = player.z;
    const d = Math.hypot(tx - u.x, tz - u.z);   // the true distance: despawning and pulling up only, never where to go
    // a Triple Zero responder (call000): you're the caller, not a suspect - until you're wanted, when it's a pursuit unit
    if (u.responder && (S.wanted > 0 || u.leaving)) u.responder = null;
    const sees = u.responder ? false : unitLook(u, d, dt);
    unitPace(u, d, dt);                         // top speed by stars, the catch-up boost out of your view, its profile
    let gx, gz, want = u.maxV;
    if (u.leaving) { // follow the lane ahead and vanish when far
      const np = RN.nearestLanePoint(u.x + Math.sin(u.heading) * 12, u.z + Math.cos(u.heading) * 12, 40, lanePt);
      if (np) { gx = np.x + np.dirx * 10; gz = np.z + np.dirz * 10; }
      else { gx = u.x + Math.sin(u.heading) * 30; gz = u.z + Math.cos(u.heading) * 30; }
      want = 12;
      if (d > 160 && (d > 450 || unitHidden(u.x, u.z, u.y))) { disposeVehicle(u.mesh); return false; }   // (gone for good, out of sight: its beacons freed)
    } else if (sees && (d < 38 || (player.driving && d < 70))) { // direct pursuit: eyes on you and close
      const lead = player.driving ? 0.6 : 0;
      gx = tx + Math.sin(player.heading) * player.speed * lead; gz = tz + Math.cos(player.heading) * player.speed * lead;
      if (!player.driving) want = Math.min(want, Math.max(0, (d - 7) * 1.2)); // pull up next to a suspect on foot
      else want = Math.min(want, Math.abs(player.driving.v) + Math.max(0, (d - 6) * 0.9)); // close in, then match speed
      u.path.length = 0; u.mode = 'pursue';
    } else {
      // A* along real lanes to what it knows (you while it sees you, else the contact / a search point); re-plan every
      // ~2.5 s, or soon after the goal jumps (staggered per unit so two units rarely plan in the same frame)
      if (u.responder) { u.mode = 'respond'; u.gx = tx; u.gz = tz; }        // (to the caller, wherever you've walked to)
      else unitGoal(u, sees);
      u.repath -= dt;
      const end = u.path.length ? u.path[u.path.length - 1] : null;
      if (u.repath <= 0 || u.pi >= u.path.length || ((sees || u.responder) && end && Math.hypot(end[0] - u.gx, end[1] - u.gz) > 40)) {
        u.path = policeRoute(PG, W, u.x, u.z, u.gx, u.gz); u.pi = 0; u.repath = 2.2 + Math.random() * 0.8;
        offRoadLeg(u.path, u.responder ? 0 : (sees ? !player.driving : !!S.contact && !S.contact.car) ? OFFROAD_LEG : Infinity);
      }
      while (u.pi < u.path.length - 1 && Math.hypot(u.path[u.pi][0] - u.x, u.path[u.pi][1] - u.z) < 7) u.pi++;
      const n = u.path[Math.min(u.pi, u.path.length - 1)];
      gx = n[0]; gz = n[1];
      let k = u.pi + 1;
      while (k < u.path.length - 1 && Math.hypot(u.path[k][0] - n[0], u.path[k][1] - n[1]) < 6) k++;
      const nn = u.path[k];
      // end of the road nearest a suspect on foot (e.g. in the middle of King George Square): pull up there. Searching,
      // it cruises at a looking pace instead.
      const footGoal = u.responder ? true : sees ? !player.driving : !!S.contact && !S.contact.car;
      if (u.mode === 'search') want = Math.min(want, 11);
      else if (footGoal && u.pi >= u.path.length - 1) want = Math.min(want, Math.max(0, Math.hypot(n[0] - u.x, n[1] - u.z) * 0.8 - 1));
      // slow for corners. From 3 stars every bend of the route within braking distance caps the speed, faster round them
      // at more stars (src/vehicle-physics.js pursuitRouteLimit / pursuitCornerV); 1-2 stars: as it always was
      if (nn && S.wanted >= 3) want = Math.min(want, pursuitRouteLimit(u.path, Math.min(u.pi, u.path.length - 1), u.x, u.z, Math.abs(u.v), S.wanted));
      else if (nn && Math.hypot(n[0] - u.x, n[1] - u.z) < 30) {
        const a1 = Math.atan2(n[0] - u.x, n[1] - u.z), a2 = Math.atan2(nn[0] - n[0], nn[1] - n[1]);
        let turn = Math.abs(a2 - a1); if (turn > Math.PI) turn = 6.283 - turn;
        if (turn > 0.45) want = Math.min(want, Math.max(6, 12 - turn * 4));
      }
      // on top of the last point of the route: hold the wheel straight and pull up (steering for a point it is about to
      // pass flips the car round into the kerb / the building line)
      if (!nn && Math.hypot(n[0] - u.x, n[1] - u.z) < 6) { gx = u.x + Math.sin(u.heading) * 10; gz = u.z + Math.cos(u.heading) * 10; if (u.mode !== 'search') want = 0; }
    }
    // bodies in the way (the traffic, another unit, a BearCat, a parked car): brake to stop short of the one in front.
    // One that hasn't moved for 1.5 s: pull out to the side with room (not into a building) and go round it; boxed in
    // on both sides, back off a little and look again.
    // (passing: along a line PASS_LAT to the side of where it was, parallel to its lane, until the car is well behind)
    const L = u.passT > 0 ? u.pl : null, hx = Math.sin(u.heading), hz = Math.cos(u.heading);
    const routeWant = want, gap = L ? gapAhead(u, (L.x - u.x) * L.fz - (L.z - u.z) * L.fx, L) : gapAhead(u), blocker = gapWho;
    if (gap < Infinity) want = Math.min(want, Math.max(0, Math.sqrt(2 * 4 * Math.max(0, gap - 2)) - 0.5));
    // people on the road ahead (map fault f0028): a unit not in a hot pursuit brakes for them; flat out after you at 3+
    // stars it leans on the siren and they had better jump (it hits them: vehiclePeople)
    if (!(S.wanted >= 3 && u.mode === 'pursue')) { const pg = peopleAhead(u); if (pg < Infinity) want = Math.min(want, Math.max(0, Math.sqrt(2 * 5 * Math.max(0, pg - 1.5)))); }
    u.gapLim = want < routeWant - 0.01;                // (braking for the car in front: brake as soon as it's over, see below)
    u.blockT = routeWant > 4 && want < 2 && Math.abs(u.v) < 1.5 ? (u.blockT || 0) + dt : Math.max(0, (u.blockT || 0) - dt * 2);
    if (u.blockT > 1.5 && !L && !(u.revT > 0)) {
      u.blockT = 0;
      const side = passSide(u);
      if (side) {
        u.passT = 8;
        u.pl = { x: u.x + hz * side * PASS_LAT, z: u.z - hx * side * PASS_LAT, fx: hx, fz: hz, who: blocker };
        if (gap < 5) u.revT = Math.min(2, (5 - gap) / 2.5 + 0.3);  // a car needs ~5 m to swing out a lane: back off first
      } else u.revT = 1.2;                                           // boxed in: back off and look again
    }
    if (L) {
      u.passT -= dt;
      const t = (u.x - L.x) * L.fx + (u.z - L.z) * L.fz, off = (u.x - L.x) * L.fz - (u.z - L.z) * L.fx;
      const look = Math.abs(off) > 1 ? 5 : 10;                        // a sharper line out, then straight along it
      gx = L.x + L.fx * (t + look); gz = L.z + L.fz * (t + look);
      want = Math.min(want, 9);
      const o = L.who;
      if (o && (o.x - u.x) * L.fx + (o.z - u.z) * L.fz < -(u.len + (o.len || 4.6)) / 2 - 3) u.passT = 0;   // well past it
    }
    let dh = Math.atan2(gx - u.x, gz - u.z) - u.heading; while (dh > Math.PI) dh -= 6.283; while (dh < -Math.PI) dh += 6.283;
    // stuck (nosed into a wall, a turn too tight): back off for 1.4 s, then drive on - a K-turn. (A timed leg: it used to
    // reverse only while stuckT > 1.2, and reversing at > 1 m/s bled stuckT back under 1.2, so a stuck car flicked
    // between reverse and forward for as long as it was stuck.)
    if (u.revT > 0) u.revT -= dt;
    else if (Math.abs(u.v) < 1 && want > 3) { u.stuckT += dt; if (u.stuckT > 1.2) { u.revT = 1.4; u.stuckT = 0; u.stucks++; } }
    else u.stuckT = Math.max(0, u.stuckT - dt);
    const reverse = u.revT > 0;
    // the nose swings toward the goal either way: the steering sense flips once when the car goes backwards (as the
    // BearCats do). It used to flip twice while backing off - for v < 0 and again for the reverse leg - which swung
    // the nose AWAY from the goal, so a unit nosed into a building line never got turned round.
    const s0 = Math.max(-1, Math.min(1, dh * 2.2)), steerIn = reverse || u.v < 0 ? -s0 : s0;
    const uin = { throttle: !reverse && u.v < want, brake: reverse || u.v > want + (u.gapLim ? 0.2 : 2), steerIn, handbrake: false };
    driveCar(dt, u, uin);
    // lights & siren: the light bar flashes while the unit is on the job (src/audio.js plays its siren on the same terms:
    // not leaving), off once it is called off; headlights on, brake lights, reversing lamps (src/vehicle-lights.js)
    const lt = driverLights(u, uin, dt, UNIT_LIGHTS);
    if (lt) { lt.beacon = !u.leaving; lt.head = u.leaving ? 'auto' : true; }
    // boxing in a stolen car: the officers get out and come for you (a car that close is seen, or at least heard)
    if (player.driving && d < 9 && Math.abs(player.driving.v) < 2.2 && (sees || d < 6)) u.closeT += dt; else u.closeT = Math.max(0, u.closeT - dt * 0.5);
    // officers bail out for a suspect on foot they can see (close, or as near as the roads go / stuck: they run the
    // rest), once they've boxed your car in, or where a suspect on foot was last seen (they search on foot)
    const last = u.path.length ? u.path[u.path.length - 1] : null;
    const roadEnds = !!last && u.pi >= u.path.length - 1 && Math.hypot(last[0] - u.x, last[1] - u.z) < 12;
    const c = S.contact;
    // (not for a suspect up on a deck over the unit, or down on the street under it: they'd only stand under you, f0025)
    // (where the roads end short of a suspect on foot - the Mall, a park, the river walk - they run the rest: up to 160 m;
    //  it was 60, and a unit at a road end 110 m from the Mall sat there for good, 2026-10-10)
    const onFootReach = sameLevel(baseOf(u.x, u.z, u.y)) && (sees ? !player.driving && (d < 16 || ((roadEnds || u.stuckT > 0.8) && d < 90))
      : u.mode === 'respond' && !!c && !c.car && (roadEnds || u.stuckT > 0.8) && Math.hypot(u.gx - u.x, u.gz - u.z) < 160);
    if (u.responder) { responderDuty(u, d, dt, roadEnds); return true; }   // (the caller's police: no officers out for you)
    // (the second officer out of his own door 0.3-0.8 s after the first: they bailed out in pairs on one frame -
    //  AUDIT_2026-11-02 section 6.1)
    if (u.secondAt && now() >= u.secondAt) { u.secondAt = 0; const s = u.secondSide; spawnOfficer(u.x + Math.cos(u.heading) * s * 1.6, u.z - Math.sin(u.heading) * s * 1.6, u); }
    if (!u.officersOut && Math.abs(u.v) < 1.5 && !u.leaving && (onFootReach || u.closeT > 1.5)) {
      u.officersOut = true;
      { const s = Math.random() < 0.5 ? -1 : 1; spawnOfficer(u.x + Math.cos(u.heading) * s * 1.6, u.z - Math.sin(u.heading) * s * 1.6, u); u.secondAt = now() + OFFICER.secondOut[0] + Math.random() * (OFFICER.secondOut[1] - OFFICER.secondOut[0]); u.secondSide = -s; }
      subtitle(!sees && !(u.closeT > 1.5) ? pick(['QPS: "Check the laneways. He went on foot."', 'QPS: "Spread out. He can\'t be far."'])
        : player.driving ? pick(['QPS: "Out of the car! Now!"', 'QPS: "Hands where I can see them! Out!"']) : ON_FOOT[S.kind] && now() - S.kindT < 150 && Math.random() < 0.7 ? pick(ON_FOOT[S.kind]) : pick(['QPS: "Police! Stay where you are!"', 'QPS: "Get on the ground! Now!"', 'QPS: "Stop! Police!"']), 2.5, true, u);
    }
    return true;
  }
  // a responder there: pulled up near you (or as near as the roads go) -> on the job CALL.stay s with the lights going,
  // then it drives off (leaving: gone once out of sight). Walk well away (60 m further) and it leaves too.
  function responderDuty(u, d, dt, roadEnds) {
    const c = u.responder;
    if (!c.arrived && Math.abs(u.v) < 1 && (d < CALL.arriveD || roadEnds)) {   // (roadEnds: as near as the roads go)
      c.arrived = true; c.arrivedT = now(); c.stay = CALL.stay; c.arrivedD = d;
      ctx.onCallArrived?.(u, c);                                   // (main.js: "Righto, what's going on here?", crackheads scatter)
    }
    // (walked well away from where it pulled up - 60 m further than you were - and it goes too; the nearest kerb the
    //  police can drive to may itself be 120 m off: the Eagle St riverwalk, 2026-10-10)
    if (c.arrived && ((c.stay -= dt) <= 0 || d > c.arrivedD + 60)) { u.leaving = true; u.responder = null; c.done = true; }
  }
  // ---------------------------------------------------------------- officers on foot
  // The ladder (the user's call, GTA-style):
  //   1-2 stars  hands only: fists up in close, strikes (the Punch clip), a grab that ends in a takedown, a dive at a
  //              runner, cuffs once you're on the ground and hurt. No firearms: every officer's Glock stays holstered.
  //   3+ stars   the Glock comes out (reach, pull, rock, both hands meet, extend) into a two-handed isosceles stance at eye
  //              line, upper body twisted and both arms IK'd onto the gun, aimed at you (or your car); a warning, then
  //              2-round bursts from the muzzle through src/swat.js shootFrom (shared hit model and damage budget) with a
  //              recoil kick per round; low ready when they lose sight of you; their parked car is cover when it's
  //              between you. Up close, or with you on the deck, they holster and go hands-on. 4 stars: SERT, 5: POLAIR.
  // You're arrested only when police damage takes your health to 0 (main.js hurtPlayer -> bust): cuffing does exactly that.
  const OFFICER_LOOK = () => ({ skin: pick([0xf1c7a5, 0xe0ac86, 0xc68a62, 0x8d5a3b]), hair: pick([0x2a1d14, 0x3b2616, 0x6b4a2b]), shirt: 0x1d2b4d, longSleeve: false,
    pants: 0x151b2c, shoes: 0x0e0e0e, hat: 0x1d2b4d, hairStyle: 'short', backpack: null, female: Math.random() < 0.35 });
  const CUFF_HP = 40;                                              // cuffed once you're down with this much health or less
  // each officer his own (set once when he gets out: AUDIT_2026-11-02 section 6 - the officers ran "like one body"): his
  // pace (x the run speeds), his acceleration (m/s^2: no more 6.2 m/s on the first step), his reaction before he goes
  // for you (s), his first strike / tackle cooldown (s), and how long he takes to stand down when it's over (s); the
  // squad: the second of a pair approaches at +-45-70 degrees off the first's line, tightening as he closes, and is out
  // of the car a beat after him; a gap between any two of the squad's strikes, grabs and tackles
  const OFFICER = Object.freeze({ pace: [0.87, 1.13], accel: [5, 9], react: [0.15, 0.9], cd0: [0.3, 1.2], standDown: [0.5, 4], secondOut: [0.3, 0.8], spread: [45, 70], spreadTo: 8, swingGap: [0.45, 0.9], brake: 14, backToCar: 2.6, wayEase: 0.12, turn: 6, runFace: [1.5, 2.1] });   // (wayEase: s, his way of running eased; turn: rad/s; runFace: m/s, past the second he faces his way, under the first you - apart, so a pace between them doesn't flick his facing)
  const PISTOL_SHOT = { acc: 0.7, dmg: [5, 8], carDmg: [3, 6] };  // moderate: about 1 round in 3 hits a walker at 11 m
  function spawnOfficer(x, z, unit = null) {
    const h = new Human(OFFICER_LOOK(), rnd(0.98, 1.05), true);
    // out of a unit up on a deck: onto the deck beside it (its height and way), not the street under it
    const onDeck = !!unit && (unit.onDeck || unit.elevated) && Number.isFinite(unit.y) && unit.y - LY.groundY(x, z) > TOUCH;
    h.setPos(x, onDeck ? unit.y : LY.groundY(x, z), z);
    const kit = qpsDutyKit(h);            // duty belt, right-hip holster and the Glock (src/swat_models.js); null on the box-man
    scene.add(h.root);
    // they head for you if their unit had eyes on you, else for the radio contact (tx, tz: where they're going)
    const c = S.contact, knows = !!unit?.sees, tx = knows ? player.x : c ? c.x : x, tz = knows ? player.z : c ? c.z : z;
    const tn0 = now(), nth = unit ? (unit.outN = (unit.outN || 0) + 1) : S.officers.length + 1;   // (his number in his pair: the second comes in from the side)
    const o = { h, x, z, heading: Math.atan2(tx - x, tz - z), down: 0, officer: true, t: 60, unit, kit,
      g: kit ? { st: 'holstered', t: 0, inHand: false, wR: 0, wL: 0, back: 1, aimW: 0, recoil: 0, twist: 0, mode: 'low',
        fp: new THREE.Vector3(), fq: new THREE.Quaternion(), sp: new THREE.Vector3(), sq: new THREE.Quaternion() } : null,
      hands: true, wantGun: false, aiming: false, fire: false, cover: false, mode: null, guardW: 0, gripW: 0, bendW: 0, lean: 0,
      cd: tn0 + rnd(OFFICER.cd0[0], OFFICER.cd0[1]), tackleT: 0, tackleCd: tn0 + rnd(OFFICER.cd0[0], OFFICER.cd0[1]), tdx: 0, tdz: 0, grabT: 0, cuffT: 0, warned: false, shots: 0, aimT: 0, mvx: 0, mvz: 0,
      pace: rnd(OFFICER.pace[0], OFFICER.pace[1]), accel: rnd(OFFICER.accel[0], OFFICER.accel[1]), vel: 0, reactT: rnd(OFFICER.react[0], OFFICER.react[1]),
      spread: nth % 2 === 0 ? (Math.random() < 0.5 ? -1 : 1) * rnd(OFFICER.spread[0], OFFICER.spread[1]) * Math.PI / 180 : 0, standT: -1, back: false,   // (his traits: OFFICER above)
      lookT: 0, sees: false, aware: knows, tx, tz, cseq: c ? c.seq : -1, searchT: 0 };   // perception: see officerLook / officerTarget
    if (onDeck) { o.deck = true; o.y = unit.y; o.deckRoad = unit.deckRoad || null; deckStep(o, unit.x, unit.z); }   // (no deck there: at the car)
    S.officers.push(o);
    return o;
  }
  // an officer's eyes (SIGHT.officer metres; staggered to spot you, every frame while he has you) and ears (hearRadius,
  // same level)
  function officerLook(o, d, dt) {
    o.lookT -= dt;
    if (o.sees || o.lookT <= 0) {
      o.lookT = LOOK_DT[0] + Math.random() * (LOOK_DT[1] - LOOK_DT[0]);
      o.sees = player.hp > 0 && d < SIGHT.officer && sightLine(o.x, oBase(o) + EYE_OFFICER, o.z, player.x, suspectEye(), player.z);
    }
    const heard = !o.sees && player.hp > 0 && d < hearRadius() && sameLevel(oBase(o));
    if (o.sees) spotted('officer'); else if (heard) heardAt();
    o.aware = o.sees || heard;
    return o.sees;
  }
  // where an officer is going: you while they see or hear you; else the radio contact; there, with nobody about, a new
  // spot round the corners within ~14 m of it every few seconds
  function officerTarget(o, dt) {
    if (o.aware) { o.tx = player.x; o.tz = player.z; o.searchT = rnd(1, 2); return; }
    const c = S.contact;
    if (c && o.cseq !== c.seq) { o.cseq = c.seq; o.tx = c.x; o.tz = c.z; o.searchT = rnd(1.5, 2.5); return; }
    o.searchT -= dt;
    if (o.searchT > 0 || (Math.hypot(o.tx - o.x, o.tz - o.z) > 1.5 && o.searchT > -5)) return;   // not there yet (or stuck for 5 s)
    o.searchT = rnd(2.5, 4);
    const cx = c ? c.x : o.x, cz = c ? c.z : o.z;
    for (let k = 0; k < 6; k++) {
      const a = Math.random() * Math.PI * 2, r = rnd(5, 14), x = cx + Math.sin(a) * r, z = cz + Math.cos(a) * r;
      if (LY.walkable(x, z) && !world.col.pointBlocked(x, 1, z)) { o.tx = x; o.tz = z; return; }
    }
  }
  const wrapA = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
  const OFFICER_GAIT = [2.7, 2.3];                 // (people.js h.gaitRun: at 3 m/s they jog, not speed-walk)
  function updateOfficers(dt) {
    for (let i = S.officers.length - 1; i >= 0; i--) {
      const o = S.officers[i];
      o.t -= dt;
      let speed = 0;
      // the legs go by how far they really went last step (after bodyContacts kept them off you and each other),
      // smoothed: an officer held 0.6 m off you doesn't run on the spot, and a pace that jumps doesn't flick the gait
      if (dt > 0 && o.lx !== undefined) { const v = Math.min(12, Math.hypot(o.x - o.lx, o.z - o.lz) / dt); o.av += (v - o.av) * (1 - Math.exp(-dt / (v > o.av ? 0.03 : 0.1))); }
      else o.av = 0;
      o.lx = o.x; o.lz = o.z;
      if (o.civilian) { // carjacked driver legging it
        const ox = o.x, oz = o.z;
        o.x += o.dirx * 4.5 * dt; o.z += o.dirz * 4.5 * dt; speed = 4.5;
        if (!deckStep(o, ox, oz)) speed = 0;                           // (up on a deck: along it, never off its edge)
        o.heading = Math.atan2(o.dirx, o.dirz);
      } else if (o.down > 0) {
        o.down -= dt; o.tackleT = 0; o.mode = null; o.wantGun = false; o.aiming = false; o.fire = false; o.sees = o.aware = false;   // (o.lean eases off below)
        if (S.grabber === o) S.grabber = null;
        if (o.g) { if (o.g.inHand) holsterGun(o.kit); o.g.inHand = false; o.g.st = 'holstered'; o.g.wR = o.g.wL = 0; }   // not left in a flailing hand
        o.h.update(dt, 0, 'down'); o.h.setPos(o.x, oBase(o), o.z, o.heading);
        o.lean = (o.lean || 0) * Math.exp(-dt * 9);                    // (out of a dive: the lean eases off, no one-frame snap)
        if (o.lean > 0.01 && !o.h.rag) o.h.body.rotation.x = o.lean;
        o.upT = 0.3;                                                   // (getting up: see the turn below)
        // up off the ground with the GetUp clip (src/combat.js GETUP), not straight up out of the lying pose (a ragdoll
        // gets them up itself)
        if (o.down <= 0 && o.h.glb && !o.h.rag) { const up = o.h.move('GetUp', { mask: 'full', fin: 0.1, from: GETUP.from, speed: GETUP.speed }); if (up.played) { o.getupT = up.dur; o.upAge = 0; } }
        continue;
      } else if (o.getupT > 0) {                                       // (getting up: on the ground, sitting up, on their feet)
        o.getupT -= dt; o.upAge += dt; o.upT = 0.3; o.tackleT = 0; o.mode = null; o.aiming = false; o.fire = false;
        o.h.update(dt, 0, GETUP.clipT(o.upAge) < 1.2 ? 'down' : 'walk'); o.h.setPos(o.x, oBase(o), o.z, o.heading);
        continue;
      } else {
        const dx = player.x - o.x, dz = player.z - o.z, d = Math.hypot(dx, dz);
        const off = o.leaving || S.busted || S.wanted === 0 || (player.driving && d > 45);
        if (off) {
          // (stood down: gone in a few seconds - kept while you're talking to him, src/coptalk.js, and a while longer
          // when you're right there and he isn't off after a bust, so you can have a word)
          // one at a time: each after his own moment (OFFICER.standDown), then walking back to his car (AUDIT_2026-11-02
          // section 6.5: they stood down together)
          const tn = now();
          if (o.standT < 0) o.standT = tn + rnd(OFFICER.standDown[0], OFFICER.standDown[1]);
          o.back = tn >= o.standT;
          o.t = o.chat > 0 ? Math.max(Math.min(o.t, 15), 2) : Math.min(o.t, S.busted || d > 20 ? 3 : 15);   // (gone - once out of sight - on the same clock as before: his moment and the walk back fit inside it)
          o.wantGun = false; o.aiming = false; o.mode = null; o.tackleT = 0;
          if (S.grabber === o) S.grabber = null;
          const u = o.unit;
          if (o.back && u && !(o.chat > 0) && Math.abs((u.y || 0) - oBase(o)) < 2.5) {
            const du = Math.hypot(u.x - o.x, u.z - o.z);
            if (du > 2.6 && du < 80) speed = stepTo(o, u.x, u.z, OFFICER.backToCar, dt); else o.vel = 0;
          } else o.vel = 0;
        } else {
          o.standT = -1; o.back = false;
        }
        if (off) { /* (stood down above) */ } else if (!canReach(o)) {
          // you're up on a deck over them (or they're up there and you're under it): no way to you from here (map fault
          // f0025: officers on the street ran to the spot under you and grabbed, struck and cuffed you through the
          // expressway). They stay put, keep an eye on you, and stand down after a while; nobody touches you across levels.
          o.wantGun = false; o.aiming = false; o.fire = false; o.mode = null; o.tackleT = 0; o.cuffT = 0;
          if (S.grabber === o) S.grabber = null;
          officerLook(o, d, dt);
          o.t = Math.min(o.t, 25);
        } else { o.t = Math.max(o.t, 20); speed = officerFight(o, d, dx, dz, dt); }
        // face you when they know where you are (or the way they're running, or the spot they're checking); aiming,
        // the upper body twists the rest of the way onto you
        const fx = off || o.aware ? dx : o.tx - o.x, fz = off || o.aware ? dz : o.tz - o.z;
        // he faces the way his body is really going (the owner, 2026-11-05: "running but facing the side"). Measured from where he went, whatever moved him: the
        // step's own speed missed pushes and lunges, and the legs jog from 2.7 m/s while the facing only followed from 3.6, so he could jog sideways looking at you.
        // Squared up to fight (guard footwork), or aiming, he keeps his eyes on you.
        const wx = o.x - (o.wx ?? o.x), wz = o.z - (o.wz ?? o.z), wl = Math.hypot(wx, wz); o.wx = o.x; o.wz = o.z;
        if (wl > 1e-3 && wl < 3 && dt > 0) {
          const k = 1 - Math.exp(-dt / OFFICER.wayEase), ax = (o.wdx || 0) + (wx / wl - (o.wdx || 0)) * k, az = (o.wdz || 0) + (wz / wl - (o.wdz || 0)) * k, al = Math.hypot(ax, az);
          if (al > 1e-3) { o.wdx = ax / al; o.wdz = az / al; }
        }
        const real = wl < 3 && dt > 0 ? wl / dt : 0;
        o.wsp = (o.wsp || 0) + (real - (o.wsp || 0)) * (1 - Math.exp(-dt / OFFICER.wayEase));
        o.runFace = o.wsp > (o.runFace ? OFFICER.runFace[0] : OFFICER.runFace[1]);
        const want = ((o.runFace && !o.gp && !o.aiming) || (o.back && o.wsp > 0.5)) && (o.wdx || o.wdz) ? Math.atan2(o.wdx, o.wdz) : Math.abs(fx) + Math.abs(fz) > 0.3 ? Math.atan2(fx, fz) : o.heading;
        o.upT = Math.max(0, (o.upT || 0) - dt);
        // just up off the ground they turn slowly while the lying pose blends into standing (a whole lying body swung
        // round in a frame throws the feet ~30 cm)
        const turn = (o.aiming ? 3.5 : OFFICER.turn) * dt * (o.upT > 0 ? 0.15 : 1), dh = wrapA(want - o.heading);
        o.heading = wrapA(o.heading + (dh > turn ? turn : dh < -turn ? -turn : dh));
      }
      o.h.setPos(o.x, oBase(o), o.z, o.heading);
      o.h.gaitRun ||= OFFICER_GAIT;
      o.gp = o.mode === 'guard' && (o.gp ? o.av < 2.8 : o.av < 2.0);      // fists up in close: fighting-stance footwork
      o.h.update(dt, o.av, o.gp ? 'guard' : 'walk');
      if (!o.civilian) { poseOfficer(o, dt, o.av); if (o.fire) officerShot(o); }
      // (gone for good once their time is up - out of sight: an officer stood down, or a carjacked driver still running,
      //  in full view stays until you look away or they're far off; Human.dispose)
      if (o.t <= 0 && bodyHidden(o.x, o.z, o.y)) { o.h.dispose(); if (S.grabber === o) S.grabber = null; S.officers.splice(i, 1); }
    }
    // held by an officer (1-2 stars): no further than arm's length until the takedown, or until you break free
    const gr = S.grabber;
    if (gr && !canReach(gr)) S.grabber = null;                         // (not across levels)
    else if (gr && !player.driving && player.down <= 0) {
      const lx = player.x - gr.x, lz = player.z - gr.z, l = Math.hypot(lx, lz);
      if (l > 0.8) {
        player.x = gr.x + lx / l * 0.8; player.z = gr.z + lz / l * 0.8; player.vx *= 0.3; player.vz *= 0.3;
        tmp.x = player.x; tmp.z = player.z; world.col.resolve(tmp, 0.25, player.y); player.x = tmp.x; player.z = tmp.z;   // (not through a wall)
        ctx.pHuman?.setPos(player.x, player.y, player.z, player.heading);
      }
    }
  }
  function officerFight(o, d, dx, dz, dt) {
    const tn = ctx.time(), car = player.driving;
    const see = officerLook(o, d, dt);                 // eyes on you (o.aware: seen or heard)
    officerTarget(o, dt);                              // o.tx / o.tz: you if aware, else the radio contact or a search spot
    // guns from 3 stars; in close (or with you on the deck) they holster and go hands-on, with hysteresis
    if (S.wanted < 3) o.hands = true;
    else if (car) o.hands = false;
    else if (o.hands) { if (d > 4.5 && player.down <= 0 && S.grabber !== o) o.hands = false; }
    else if (d < 1.7 || (player.down > 0 && d < 5)) o.hands = true;
    o.wantGun = !o.hands && !!o.g;
    return o.hands ? handsOn(o, d, dx, dz, dt, see, tn) : gunfight(o, d, see, tn, dt);
  }
  // run / walk towards (tx, tz), sliding along walls; remembers the direction (to face it at a run)
  // (his own pace and acceleration (OFFICER): he gets up to speed, never 6.2 m/s on the first step; and pushed off
  //  the others' paths - the lads', the SERT's, his mates' - before they meet: src/sim/chasers.js)
  const _av = { x: 0, z: 0 };
  function stepTo(o, tx, tz, sp, dt) {
    const ddx = tx - o.x, ddz = tz - o.z, dd = Math.hypot(ddx, ddz);
    if (dd < 1e-3 || sp <= 0 || dt <= 0) { o.vel = 0; return 0; }
    const want = sp * (o.pace || 1), v0 = o.vel || 0;
    const v = o.vel = want > v0 ? Math.min(want, v0 + (o.accel || 7) * dt) : Math.max(want, v0 - OFFICER.brake * dt);
    let ux = ddx / dd, uz = ddz / dd;
    if (avoidChasers(o, o.x, o.z, o.mvx * (o.av || 0), o.mvz * (o.av || 0), _av)) { ux += _av.x * 0.9; uz += _av.z * 0.9; const l = Math.hypot(ux, uz) || 1; ux /= l; uz /= l; }
    const st = Math.min(dd, v * dt), ox = o.x, oz = o.z;
    tmp.x = o.x + ux * st; tmp.z = o.z + uz * st;
    if (o.deck) world.col.resolve(tmp, 0.35, o.y, 1.7, o.deckRoad || null);   // (up on a deck: its barriers and what's on it)
    else world.col.resolve(tmp, 0.35);
    if (!o.deck && LY.surfaceAt(tmp.x, tmp.z) === 1 && LY.surfaceAt(ox, oz) !== 1) return 0;   // (never off a deck or a bank into the river)
    o.x = tmp.x; o.z = tmp.z;
    if (!deckStep(o, ox, oz)) return 0;
    const mv = Math.hypot(o.x - ox, o.z - oz);
    // his way: what he really made of the step, eased. A step mostly taken back and against the last one is a wedge (two
    // walls, a car and a wall): he stands, rather than shake on the spot with his facing thrown back and forth
    if (mv > 1e-4) {
      const nx = (o.x - ox) / mv, nz = (o.z - oz) / mv;
      if (mv < st * 0.5 && nx * o.mvx + nz * o.mvz < -0.3) { o.x = ox; o.z = oz; return 0; }
      if (!o.mvx && !o.mvz) { o.mvx = nx; o.mvz = nz; }
      else { const k = 1 - Math.exp(-dt / OFFICER.wayEase), ax = o.mvx + (nx - o.mvx) * k, az = o.mvz + (nz - o.mvz) * k, l = Math.hypot(ax, az); if (l > 1e-3) { o.mvx = ax / l; o.mvz = az / l; } else { o.mvx = nx; o.mvz = nz; } }
    }
    return mv / dt;    // (how fast he really went: a man pressed against a wall is not running)
  }
  // 1-2 stars (and up close at 3+): hands only. They move on o.tx / o.tz (you when they see or hear you, else the
  // contact); strikes, grabs and cuffs need you within arm's reach, which they always hear.
  function handsOn(o, d, dx, dz, dt, see, tn) {
    const car = player.driving, free = !o.g || o.g.st === 'holstered', dT = Math.hypot(o.tx - o.x, o.tz - o.z);
    o.aiming = false; o.cover = false;
    // a committed dive at a runner: straight and fast. A dodge (Ctrl) makes it miss, and a miss leaves him sprawled.
    if (o.tackleT > 0) {
      o.tackleT -= dt; o.mode = 'tackle';
      stepTo(o, o.x + o.tdx, o.z + o.tdz, 9.5, dt);
      if (!car && player.down <= 0 && !(player.dodgeT > 0) && Math.hypot(player.x - o.x, player.z - o.z) < 1.05) {
        o.tackleT = 0; o.down = 0.8;
        hurtPlayer(8, o.x, o.z, 'knockoff', 'police');
        player.down = Math.max(player.down, 1.2);                     // (tackled: 1.2 s on the deck, was 1.5)
        subtitle(pick(['QPS: "Get down! Stay down!"', 'QPS: "On the ground! Now!"']), 1.8, true, o);
      } else if (o.tackleT <= 0) o.down = 1.1;
      return 9.5;
    }
    let speed = 0;
    if (car) {   // drag you out of a stopped car
      o.mode = null;
      if (dT > 1.8) speed = stepTo(o, o.tx, o.tz, dT > 5 ? 6.2 : 3, dt);
      if (o.aware && free && d < 2.8 && Math.abs(car.v) < 1 && tn >= o.cd && player.hp > 0) {
        o.h.punch(1); exitCar(); hurtPlayer(10, o.x, o.z, 'knockoff', 'police');
        subtitle('QPS: "Out of the car! Get out!"', 2, true, o); o.cd = tn + 1.5;
      }
      return speed;
    }
    const down = player.down > 0;
    if (!o.aware) { if (dT > 1) speed = stepTo(o, o.tx, o.tz, dT > 12 ? 6.2 : 3, dt); o.mode = null; return speed; }   // running to the contact / searching
    if (o.reactT > 0) { o.reactT -= dt; o.mode = null; o.vel = 0; return 0; }   // (clocked you: a beat before he goes - his reaction)
    if (S.grabber !== o && d > (down ? 0.8 : 1.0)) {
      // the second of a pair comes in from the side (OFFICER.spread), the angle closing as he does; the first straight at you
      const th = o.spread * Math.min(1, Math.max(0, (d - 1.5) / OFFICER.spreadTo));
      let ax = player.x, az = player.z;
      if (th && d > 2.2) { const r = Math.min(5, d * 0.5), c = Math.cos(th), sn = Math.sin(th), vx = -dx / d, vz = -dz / d; ax += (vx * c - vz * sn) * r; az += (vx * sn + vz * c) * r; }
      speed = stepTo(o, ax, az, d > 5 ? 6.2 : d > 2.2 ? 3.4 : 1.6, dt);
    }
    if (!free || player.hp <= 0) { o.mode = null; return speed; }     // still putting the Glock away
    // you're on the ground: cuffs if you're hurt enough, else he keeps you down
    const squad = tn >= (S.swingAt || 0);                              // (a gap between any two of the squad's blows, grabs and tackles - as a pack of eshays has)
    const swung = () => { S.swingAt = tn + rnd(OFFICER.swingGap[0], OFFICER.swingGap[1]); };
    if (down) {
      o.mode = d < 1.6 ? 'cuff' : null;
      if (d > 1.4) return speed;
      if (player.hp <= CUFF_HP) {
        if (o.cuffT === 0) subtitle(pick(['QPS: "Hands behind your back!"', 'QPS: "Stop resisting! You\'re under arrest!"']), 2, true, o);
        o.cuffT += dt;
        player.down = Math.max(player.down, 0.3);                     // pinned while the cuffs go on
        if (o.cuffT > 1.4) { o.cuffT = 0; S.bustWhy = 'Cuffed on the footpath by the QPS.'; hurtPlayer(player.hp + 1, o.x, o.z, undefined, 'police'); }
      } else if (tn >= o.cd && squad) { o.h.punch(1); hurtPlayer(rnd(5, 8), o.x, o.z, undefined, 'police'); o.cd = tn + rnd(1.0, 1.4); swung(); }
      return speed;
    }
    o.cuffT = 0;
    // holding you: hang on, then the takedown (a dodge or a punch breaks the grip)
    if (S.grabber === o) {
      o.mode = 'grab'; o.grabT += dt;
      if (player.dodgeT > 0 || d > 1.9) { S.grabber = null; o.cd = tn + 1.2; subtitle('You twist out of the officer\'s grip.', 1.6, false); return 0; }
      if (o.grabT > 1.1 && tn >= (S.swingAt || 0)) {              // (the takedown: in the squad's rhythm too)
        S.swingAt = tn + rnd(OFFICER.swingGap[0], OFFICER.swingGap[1]);
        S.grabber = null; o.cd = tn + 0.8; o.h.punch(0);
        hurtPlayer(6, o.x, o.z, 'knockoff', 'police');
        subtitle('QPS: "Down! Get down on the ground!"', 1.8, true, o);
      }
      return 0;
    }
    // fists up in close; a strike or a grab in reach; a dive at a runner
    o.mode = d < 3.4 ? 'guard' : null;
    const away = player.vx * dx + player.vz * dz;                     // > 0: running away from this officer
    if (see && player.speed > 3.6 && away > 0 && d > 1.2 && d < 2.5 && tn >= o.tackleCd && squad) {
      const lx = player.x + player.vx * 0.25 - o.x, lz = player.z + player.vz * 0.25 - o.z, ll = Math.hypot(lx, lz) || 1;
      o.tackleT = 0.4; o.tackleCd = tn + rnd(3, 4.5); o.tdx = lx / ll; o.tdz = lz / ll; o.mvx = o.tdx; o.mvz = o.tdz; swung();
      subtitle(pick(['QPS: "Stop! Police!"', 'QPS: "Get down!"']), 1.4, true, o);
      return 9.5;
    }
    if (d < 1.45 && tn >= o.cd && squad) {
      swung();
      if (!S.grabber && player.speed < 3 && Math.random() < 0.45) {
        S.grabber = o; o.grabT = 0; o.mode = 'grab';
        subtitle(pick(['QPS: "Got him! Stop resisting!"', 'QPS: "Police! You\'re not going anywhere!"']), 1.6, true, o);
      } else { o.h.punch(1); hurtPlayer(rnd(6, 9), o.x, o.z, undefined, 'police'); o.cd = tn + rnd(0.9, 1.3); }
    }
    return speed;
  }
  // 3+ stars: the Glock
  function gunfight(o, d, see, tn, dt) {
    const G = o.g, u = o.unit;
    let speed = 0, tx = o.tx, tz = o.tz, keep = see ? 11 : 2;        // you (seen / heard), else the contact or a search spot
    o.cover = false; o.mode = null;
    // cover: their own parked car between them and you; they shoot over the bonnet
    if (u && !u.leaving && Math.abs(u.v) < 1 && see && d > 7 && d < 40 && S.units.includes(u)) {
      const ux = player.x - u.x, uz = player.z - u.z, ul = Math.hypot(ux, uz) || 1, off = u.wid / 2 + 0.85;
      const cx = u.x - ux / ul * off, cz = u.z - uz / ul * off;
      if (Math.hypot(cx - o.x, cz - o.z) < 14 && LY.walkable(cx, cz) && !world.col.pointBlocked(cx, 1, cz)) { tx = cx; tz = cz; keep = 0.3; o.cover = true; }
    }
    if (o.reactT > 0) { o.reactT -= dt; o.vel = 0; return 0; }           // (a beat before he goes: his reaction)
    if (see && !o.cover && o.spread && d > 6) { const vx = (o.x - player.x) / d, vz = (o.z - player.z) / d, c = Math.cos(o.spread * 0.5), sn = Math.sin(o.spread * 0.5); tx = player.x + (vx * c - vz * sn) * keep; tz = player.z + (vx * sn + vz * c) * keep; keep = 0.5; }   // (the second of a pair: his own line on you, not on top of the first's)
    const dd = Math.hypot(tx - o.x, tz - o.z);
    if (dd > keep) speed = stepTo(o, tx, tz, dd > 5 ? 6.2 : 3, dt);
    o.aiming = see && d < 34 && speed < 3.2;
    if (!o.aiming || player.hp <= 0) return speed;                    // low ready
    // a warning first, then 2-round bursts once the sights have settled on you
    if (!o.warned) {
      o.warned = true; o.aimT = tn + 1.0;
      if (tn >= (S.warnT || 0)) {             // one officer shouts at a time
        S.warnT = tn + 2.4;
        subtitle(pick(player.driving ? ['QPS: "Police! Out of the car, now!"', 'QPS: "Driver! Show me your hands!"']
          : ['QPS: "Police! Get on the ground!"', 'QPS: "Drop it! Drop it now!"', 'QPS: "Police! Don\'t move!"']), 1.8, true, o);
      }
    }
    if (tn < o.aimT || tn < o.cd || (G && (G.st !== 'up' || G.aimW < 0.85))) return speed;
    o.fire = true; o.shots++;
    o.cd = o.shots % 2 ? tn + 0.3 : tn + rnd(1.3, 2.4);
    return speed;
  }
  // the round leaves the Glock's muzzle (after this frame's pose), with a recoil kick
  const MZ = new THREE.Vector3();
  function officerShot(o) {
    o.fire = false;
    if (o.g?.inHand) { o.kit.gun.updateWorldMatrix(true, false); o.kit.gun.localToWorld(MZ.copy(PISTOL_MUZZLE)); o.g.recoil = 1; }
    else { const dx = player.x - o.x, dz = player.z - o.z, d = Math.hypot(dx, dz) || 1; MZ.set(o.x + dx / d * 0.45, oBase(o) + 1.4, o.z + dz / d * 0.45); }
    ctx.swat?.shootFrom?.(MZ.x, MZ.y, MZ.z, PISTOL_SHOT);
  }

  // ---------------------------------------------------------------- the officer's body: Glock draw / aim / holster, fists
  // Gun frames are {grip-centre position, orientation (+Z bore, +Y slide top)} in world space. Rig keys are in the body's
  // own frame (feet at the origin, facing +Z, left +X: the human.glb rest pose), turned by the upper-body twist.
  const RIGKEY = { ret: [-0.15, 1.16, 0.13, 0], meet: [-0.045, 1.25, 0.27, 0], low: [-0.04, 1.17, 0.4, -0.7], run: [-0.16, 1.1, 0.17, -0.55] };
  const DRAW_K = ['holster', 'clear', 'ret', 'meet', 'up'], DRAW_T = [0.2, 0.36, 0.5, 0.62, 0.8];     // after the reach: pull, rock, meet, extend
  const HOLS_K = ['start', 'meet', 'ret', 'clear', 'holster'], HOLS_T = [0, 0.18, 0.32, 0.46, 0.58], HOLS_END = 0.74;   // then let go
  // fists up at the chin, lead (left) hand a little further out: wrist, fingers (up and forward), palm (in and back)
  const GUARD = [[-0.12, 1.4, 0.25, 0.22, 0.72, 0.65, 0.55, 0, -0.85], [0.12, 1.43, 0.31, -0.22, 0.72, 0.65, -0.55, 0, -0.85]];
  const UPV = new THREE.Vector3(0, 1, 0), XV = new THREE.Vector3(1, 0, 0);
  const _T = new THREE.Vector3(), _B = new THREE.Vector3(), _X = new THREE.Vector3(), _U = new THREE.Vector3(), _F = new THREE.Vector3(), _A = new THREE.Vector3(), _R = new THREE.Vector3();
  const _P = new THREE.Vector3(), _Q = new THREE.Quaternion(), _Q2 = new THREE.Quaternion(), _BQ = new THREE.Quaternion(), _M = new THREE.Matrix4(), _S3 = new THREE.Vector3();
  const _fin = new THREE.Vector3(), _palm = new THREE.Vector3(), _wr = new THREE.Vector3(), _pole = new THREE.Vector3();
  const _kp0 = new THREE.Vector3(), _kp1 = new THREE.Vector3(), _kq0 = new THREE.Quaternion(), _kq1 = new THREE.Quaternion();
  const smooth01 = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const COSR = Math.cos(PISTOL.rake), SINR = Math.sin(PISTOL.rake), C45 = Math.SQRT1_2;
  function aimPoint(out, o = null) {   // your chest, or the middle of your car; an officer who can't see you: the spot he's checking
    if (o && !o.aware && Number.isFinite(o.tx)) return out.set(o.tx, LY.groundY(o.tx, o.tz) + 1.25, o.tz);
    const car = player.driving;
    if (car) return out.set(car.x, (Number.isFinite(car.y) ? car.y : LY.groundY(car.x, car.z)) + 0.95, car.z);
    return out.set(player.x, (player.y || LY.groundY(player.x, player.z)) + (player.down > 0 ? 0.3 : 1.25), player.z);
  }
  function rigPoint(h, e, x, y, z, out) {        // body-space point, turned by the twist e, in world space
    const c = Math.cos(e), s = Math.sin(e);
    return h.body.localToWorld(out.set(x * c + z * s, y, z * c - x * s));
  }
  function rigDir(e, x, y, z, out) {             // body-space direction, turned by the twist e, in world space (_BQ)
    const c = Math.cos(e), s = Math.sin(e);
    return out.set(x * c + z * s, y, z * c - x * s).applyQuaternion(_BQ);
  }
  function aimFrame(o, e, P, Q) {                // two-handed isosceles: bore at eye line, arms out, pointed at _T
    const h = o.h;
    rigPoint(h, e, -0.025, 1.585, 0.48, _B);
    _F.copy(_T).sub(_B);
    const L = _F.length();
    if (L < 0.3) rigDir(e, 0, 0, 1, _F); else _F.divideScalar(L);
    _U.copy(UPV).addScaledVector(_F, -_F.y).normalize();
    _X.crossVectors(_U, _F);
    P.copy(_B).addScaledVector(_U, -PISTOL.bore * h.body.scale.y);
    Q.setFromRotationMatrix(_M.makeBasis(_X, _U, _F));
  }
  function frameOf(o, name, e, P, Q) {
    const G = o.g, K = o.kit, h = o.h;
    if (name === 'start') { P.copy(G.sp); Q.copy(G.sq); return; }
    if (name === 'holster' || name === 'clear') {
      _M.multiplyMatrices(K.hips.matrixWorld, K.K.holster).decompose(P, Q, _S3);
      if (name === 'clear') P.y += 0.17 * h.body.scale.y;            // straight up out of the holster, muzzle still down
      return;
    }
    if (name === 'up') name = G.mode;
    if (name === 'aim') { aimFrame(o, e, P, Q); return; }
    const k = RIGKEY[name];
    rigPoint(h, e, k[0], k[1], k[2], P);
    Q.setFromAxisAngle(UPV, o.heading + e).multiply(_Q2.setFromAxisAngle(XV, -k[3]));
  }
  function pathFrame(o, keys, times, t, e, P, Q) {
    let i = 0;
    while (i < times.length - 2 && t >= times[i + 1]) i++;
    const u = smooth01((t - times[i]) / (times[i + 1] - times[i]));
    frameOf(o, keys[i], e, _kp0, _kq0); frameOf(o, keys[i + 1], e, _kp1, _kq1);
    P.lerpVectors(_kp0, _kp1, u); Q.slerpQuaternions(_kq0, _kq1, u);
  }
  function poseOfficer(o, dt, speed) {
    const K = o.kit, h = o.h, G = o.g;
    if (!K || h.rag) return;
    // ---- pistol state: holstered -> draw -> up (aim / low ready / run) -> holster -> holstered
    if (o.wantGun) {
      if (G.st === 'holstered') { G.st = 'draw'; G.t = 0; }
      else if (G.st === 'holster') { if (G.inHand) G.st = 'up'; else { G.st = 'draw'; G.t = 0; } }
    } else if (G.st === 'up' || (G.st === 'draw' && G.inHand)) { G.st = 'holster'; G.t = 0; G.sp.copy(G.fp); G.sq.copy(G.fq); }
    else if (G.st === 'draw') G.st = 'holstered';                      // still reaching for it: the hand just goes back
    G.t += dt;
    G.recoil *= Math.exp(-dt * 16);
    G.mode = speed > 3.2 ? 'run' : o.aiming ? 'aim' : 'low';
    G.aimW = G.st === 'up' && G.mode === 'aim' ? Math.min(1, G.aimW + dt * 3.5) : 0;
    if (G.st === 'draw' && G.t >= DRAW_T[0] && !G.inHand) { gunToHand(K); G.inHand = true; h.grip?.('R', 1, 'trigger'); h.grip?.('L', 1, 'bat'); }   // (fingers: src/fingers.js)
    if (G.st === 'holster' && G.t >= HOLS_T[4] && G.inHand) { holsterGun(K); G.inHand = false; h.grip?.('R', null); h.grip?.('L', null); }
    if (G.st === 'draw' && G.t >= DRAW_T[4]) G.st = 'up';
    if (G.st === 'holster' && G.t >= HOLS_END) G.st = 'holstered';
    o.lean += ((o.mode === 'tackle' && G.st === 'holstered' ? 1.15 : 0) - o.lean) * Math.min(1, dt * 12);
    if (h.acc !== 0) return;                   // the mixer skipped this frame (far away): the bones keep the last pose
    if (o.lean > 0.01) h.body.rotation.x = o.lean;                     // the dive pivots on the feet
    h.root.updateMatrixWorld(true);
    h.body.getWorldQuaternion(_BQ);
    aimPoint(_T, o);
    if (G.st === 'holstered') {
      G.twist = 0;
      if (G.wR > 0.01) {                       // an aborted reach: the hand drifts back off the holstered grip
        G.wR = Math.max(0, G.wR - dt * 6);
        frameOf(o, 'holster', 0, G.fp, G.fq);
        handsOnGun(o, G.fp, G.fq, G.wR, 0);
      }
      poseHands(o, dt);
      return;
    }
    o.guardW = o.gripW = o.bendW = 0;
    // upper-body twist onto the target (the feet turn slower); none at a run
    let e = wrapA(Math.atan2(_T.x - o.x, _T.z - o.z) - o.heading);
    e = G.mode === 'run' ? 0 : e < -1.1 ? -1.1 : e > 1.1 ? 1.1 : e;
    G.twist += (e - G.twist) * Math.min(1, dt * 10);
    e = G.twist;
    if (Math.abs(e) > 0.005 && K.spine && K.chest) {
      _Q.setFromAxisAngle(UPV, e * 0.5);
      rotateBoneWorld(K.spine, _Q); K.spine.updateMatrixWorld(true);
      rotateBoneWorld(K.chest, _Q); K.chest.updateMatrixWorld(true);
    }
    let wR = 1, wL;
    if (G.st === 'draw') {
      if (G.t < DRAW_T[0]) { frameOf(o, 'holster', e, G.fp, G.fq); wR = smooth01(G.t / DRAW_T[0]); }   // reach for the grip
      else pathFrame(o, DRAW_K, DRAW_T, G.t, e, G.fp, G.fq);
      wL = smooth01((G.t - 0.5) / 0.16);                              // the support hand meets the gun in front
      G.back = 1 - smooth01((G.t - 0.3) / 0.25);
    } else if (G.st === 'holster') {
      if (G.t < HOLS_T[4]) pathFrame(o, HOLS_K, HOLS_T, G.t, e, G.fp, G.fq);
      else { frameOf(o, 'holster', e, G.fp, G.fq); wR = 1 - smooth01((G.t - HOLS_T[4]) / (HOLS_END - HOLS_T[4])); }
      wL = Math.min(G.wL, 1 - smooth01((G.t - 0.04) / 0.16));
      G.back = smooth01((G.t - 0.28) / 0.2);
    } else {                                   // up: follow the aim / low-ready / run frame
      frameOf(o, 'up', e, _kp0, _kq0);
      const k = 1 - Math.exp(-dt * 14);
      G.fp.lerp(_kp0, k); G.fq.slerp(_kq0, k);
      wL = G.wL + ((G.mode === 'run' ? 0 : 1) - G.wL) * Math.min(1, dt * 8);
      G.back = Math.max(0, G.back - dt * 4);
    }
    G.wR = wR; G.wL = wL;
    // recoil on top: muzzle flip about the grip, and the gun back into the hands
    _P.copy(G.fp); _Q.copy(G.fq);
    if (G.recoil > 0.01) { _Q.multiply(_Q2.setFromAxisAngle(XV, -0.3 * G.recoil)); _P.add(_A.set(0, 0, -0.035 * G.recoil).applyQuaternion(G.fq)); }
    handsOnGun(o, _P, _Q, wR, wL, e);
  }
  // both hands onto a gun frame: right hand in the pistol grip (the SERT carbine grip of make_human.py), support hand
  // heel on the left panel under the strong thumb, fingers wrapped over the strong hand's
  function handsOnGun(o, P, Q, wR, wL, e = 0) {
    const K = o.kit, s = o.h.body.scale.y, back = o.g.back;
    _X.set(1, 0, 0).applyQuaternion(Q); _U.set(0, 1, 0).applyQuaternion(Q); _F.set(0, 0, 1).applyQuaternion(Q);
    if (wR > 0.001) {
      _fin.copy(_F).multiplyScalar(COSR).addScaledVector(_U, -SINR);
      _wr.copy(P).addScaledVector(_fin, -PISTOL.gripD * s).addScaledVector(_X, -PISTOL.gripN * s);
      rigDir(e, -0.6, -0.75 + 0.75 * back, -0.25 - 0.8 * back, _pole).normalize();   // elbow out and down; back at the holster
      solveArm(K.armR, _wr, _pole, wR);
      orientHand(K.armR, K.K.calR, _fin, _X, wR);
    }
    if (wL > 0.001) {
      _fin.copy(_F).multiplyScalar(C45).addScaledVector(_U, -C45);
      _wr.copy(P).addScaledVector(_fin, -0.06 * s).addScaledVector(_X, 0.05 * s).addScaledVector(_U, -0.018 * s);
      rigDir(e, 0.6, -0.75, -0.25, _pole).normalize();
      solveArm(K.armL, _wr, _pole, wL);
      orientHand(K.armL, K.K.calL, _fin, _palm.copy(_X).negate(), wL);
    }
  }
  // hands-only poses on top of the clip: fists up (guard), both hands on your shoulders (grab), bent over you (cuffs),
  // arms out in a dive (tackle). A Punch / Hurt one-shot owns the arms while it plays.
  function poseHands(o, dt) {
    const K = o.kit, h = o.h, s = h.body.scale.y;
    const m = h.oneShot ? null : o.mode;
    if (h.oneShot) o.guardW = o.gripW = 0;
    const kk = Math.min(1, dt * 10);
    o.guardW += ((m === 'guard' ? 1 : 0) - o.guardW) * kk;
    o.gripW += ((m === 'grab' ? 1 : 0) - o.gripW) * kk;
    o.bendW += ((m === 'cuff' ? 1 : 0) - o.bendW) * Math.min(1, dt * 6);
    if (o.bendW > 0.01 && K.spine && K.chest) {  // bent over you, pitched forward about the body's left
      rigDir(0, 1, 0, 0, _A);
      _Q.setFromAxisAngle(_A, 0.5 * o.bendW);
      rotateBoneWorld(K.spine, _Q); K.spine.updateMatrixWorld(true);
      rotateBoneWorld(K.chest, _Q); K.chest.updateMatrixWorld(true);
    }
    for (let side = 0; side < 2; side++) {
      const arm = side ? K.armL : K.armR, cal = side ? K.K.calL : K.K.calR, sg = side ? 1 : -1;
      if (o.guardW > 0.01) {
        const g = GUARD[side];
        rigPoint(h, 0, g[0], g[1], g[2], _wr); rigDir(0, g[3], g[4], g[5], _fin); rigDir(0, g[6], g[7], g[8], _palm);
        rigDir(0, sg * 0.35, -1, 0, _pole).normalize();                  // elbows down, tucked
        solveArm(arm, _wr, _pole, o.guardW); orientHand(arm, cal, _fin, _palm, o.guardW);
      }
      if (o.gripW > 0.01 || o.bendW > 0.01) {    // on your shoulders / on your back
        const w = Math.max(o.gripW, o.bendW), grab = o.gripW >= o.bendW;
        rigDir(0, 0, 0, 1, _F); rigDir(0, -1, 0, 0, _R);                // his forward and right
        _wr.set(player.x, (player.y || 0) + (grab ? 1.3 : 0.28), player.z).addScaledVector(_R, -sg * (grab ? 0.16 : 0.12)).addScaledVector(_F, grab ? -0.08 : 0);
        if (grab) { _fin.copy(_F); _palm.copy(_R).multiplyScalar(sg); }
        else { _fin.copy(_F).multiplyScalar(0.6).y = -0.8; _palm.set(0, -1, 0); }
        rigDir(0, sg * 0.6, -0.8, 0, _pole).normalize();
        solveArm(arm, _wr, _pole, w); orientHand(arm, cal, _fin, _palm, w);
      }
      if (o.lean > 0.05) {                       // the dive: arms out in front
        rigPoint(h, 0, sg * 0.17, 1.36, 0.52, _wr); rigDir(0, 0, 0, 1, _fin); rigDir(0, 0, -1, 0, _palm);
        rigDir(0, sg * 0.4, -0.6, 0, _pole).normalize();
        const w = Math.min(1, o.lean);
        solveArm(arm, _wr, _pole, w); orientHand(arm, cal, _fin, _palm, w);
      }
    }
  }
  function punchOfficers(px, pz, fx, fz) {
    let hit = false;
    for (const o of S.officers) {
      if (!o.officer || o.down > 0 || !canReach(o)) continue;
      const dx = o.x - px, dz = o.z - pz, d = Math.hypot(dx, dz);
      if (d < 1.9 && (dx * fx + dz * fz) / (d || 1) > 0.35) { o.down = 1.2; o.h.hurtT = 0.4; hit = true; crime('assault police', 1.2); }   // (down 1.2 s; was 4, then 2.2)
    }
    return hit;
  }

  // ---------------------------------------------------------------- busted
  // Only called once your health hits 0 while wanted (main.js hurtPlayer): the cops have to take you down first.
  function bust(why) {
    if (S.busted) return;
    S.busted = true;
    if (S.bustWhy) { why = S.bustWhy; S.bustWhy = null; }   // e.g. cuffed on the ground (handsOn)
    const fine = Math.min(player.money, 50 + S.wanted * 60);
    player.money -= fine;
    if (player.driving) { const car = player.driving; if (ctx.onlineActive?.()) { ctx.onlineExit?.(); leaveWheel(); } else { player.driving = null; disposeVehicle(car.mesh); ctx.pHuman.root.visible = true; } }   // (online: the room's car stays the room's)
    ctx.showOverlay('BUSTED', `${why} You spent the arvo at the Roma Street watch house and copped a $${fine.toFixed(0)} fine.`, 'Get released (City Hall)', () => {
      S.busted = false;
      clearWanted();
      ctx.respawn('Released on bail. Back out the front of City Hall.');
    });
  }

  // ---------------------------------------------------------------- per-frame
  function update(dt) {
    const tn = ctx.time();
    updateReports(dt);                                 // 000 calls on their way in (game time)
    updateCall(dt);                                    // your own Triple Zero call (call000)
    drift.update(dt, player.driving);                  // tyre marks / smoke fading (and a burnout ended when you get out)
    let nearest = 1e9;   // the nearest cop, for the siren volume only (a plain loop: this runs every frame)
    for (let i = 0; i < S.units.length; i++) { const u = S.units[i]; if (!u.leaving) nearest = Math.min(nearest, Math.hypot(u.x - player.x, u.z - player.z)); }
    for (let i = 0; i < S.officers.length; i++) { const o = S.officers[i]; if (o.officer) nearest = Math.min(nearest, Math.hypot(o.x - player.x, o.z - player.z)); }
    if (S.wanted > 0) {
      // losing them: nobody on the QPS side has seen or heard you for a moment. Units and officers look (line of sight
      // from eye height, decks included) in unitAI / officerFight and hear you close by; POLAIR / SERT report through
      // swat.js. Standing in the open doesn't shake them (somebody sees you); hiding, or getting away down another
      // street, does - being near a cop who can't see or hear you no longer counts.
      hearSuspect();
      let seen = tn - S.perceivedT < 0.25;
      S.seen = tn - S.seenT < 0.5;   // a QPS unit / officer has a line of sight on you (src/swat.js: where SERT go looking)
      if (!seen && ctx.swat?.pinsWanted?.()) seen = true;   // POLAIR / SERT have eyes on you (src/swat.js)
      // Getting away takes getting away (police response pass, 2026-10-10): while all the police have is the report
      // (nobody has seen or heard you yet), a unit is still on its way to it and you're still at the scene (within 60 m,
      // for up to 45 s), the clock doesn't run - standing where you did it while the first car is coming is not "losing
      // the cops". It used to: 1 star cleared ~19 s after the crime with the units still 120-150 m off, so the police
      // seemed never to come (tools/perf/police_probe.mjs). Once they've had eyes on you, as before.
      const c0 = S.contact;
      const hold = !!c0 && (c0.by === 'report' || c0.by === 'witness') && tn - c0.t < 45 && Math.hypot(player.x - c0.x, player.z - c0.z) < 60 &&
        S.units.some(u => !u.leaving && u.mode === 'respond');
      if (!seen) { if (!hold) S.evadeT += dt; } else S.evadeT = Math.max(0, S.evadeT - dt * 2);
      radioChatter(seen, tn);
      if (S.evadeT > 14 + S.wanted * 5) clearWanted('You lost the cops');
      const want = Math.min(4, S.wanted);
      let active = 0;
      for (let i = 0; i < S.units.length; i++) if (!S.units[i].leaving) active++;
      S.spawnT = (S.spawnT ?? 3) - dt;
      if (active < want && S.spawnT <= 0) S.spawnT = spawnUnit() ? 6 : 0.5;   // (null: nowhere out of sight just now)
    }
    for (let i = S.units.length - 1; i >= 0; i--) if (!unitAI(S.units[i], dt)) S.units.splice(i, 1);
    for (let i = 0; i < S.units.length; i++) vehiclePeople(S.units[i]);                 // (f0028: people are in the way)
    const sert = ctx.swat?.S?.trucks || ctx.swat?.trucks;
    if (sert) for (let i = 0; i < sert.length; i++) vehiclePeople(sert[i]);
    // a unit wrecked in a crash (src/vehicle-damage.js, under 20 hp): the crew bails out, the car slides to a stop and
    // stays there (an abandoned wreck; if it is burning it goes up a few seconds later). Another unit comes instead.
    if (ctx.damage) for (let i = S.units.length - 1; i >= 0; i--) { const u = S.units[i]; if (ctx.damage.hpOf(u.mesh) < 20) wreckUnit(u, i); }
    // no unit ends the frame inside another car: three passes, as one pushed off a car can land in the next (or be
    // shoved into it by another unit); each pass halves what the last one left
    for (let pass = 0; pass < 3; pass++) carContacts();
    // abandoned cars get towed once you're well away
    for (let i = S.abandoned.length - 1; i >= 0; i--) {
      const a = S.abandoned[i]; a.t += dt;
      if (!a.dark && a.mesh) { a.dark = true; lightsOff(a.mesh, 'abandoned'); }   // (parked: a mission car, a settled wreck - no lamps)
      if (a.t > 60 && Math.hypot(a.x - player.x, a.z - player.z) > 90) { disposeVehicle(a.mesh); world.col.remove(a.box); S.abandoned.splice(i, 1); }
    }
    updateOfficers(dt);
    bodyContacts();                                    // nor an officer inside another officer, a car, or you
    { const cg = chaserGroup(S); cg.length = 0; for (let i = 0; i < S.officers.length; i++) { const o = S.officers[i]; if (o.officer && !(o.down > 0) && !o.back) putChaser(cg, o, o.x, o.z, o.mvx * (o.av || 0), o.mvz * (o.av || 0)); } }   // (src/sim/chasers.js: the lads part from them before they touch)
    S.sirenLevel = S.units.length ? Math.max(0, 1 - nearest / 180) : 0;
    if (starsEl) starsEl.textContent = S.wanted ? '★'.repeat(S.wanted) + '☆'.repeat(5 - S.wanted) : '';
  }
  // obstacles for AI traffic: the player's car and police cars
  function obstacles(list) {
    if (player.driving) list[0].r = player.driving.wid / 2 + 0.3;
    // (up on a deck, y: the level they're at - src/osm/traffic.js meets them only at it, and its deck flows brake for them)
    for (const u of S.units) list.push(u.elevated && Number.isFinite(u.y) ? { x: u.x, z: u.z, r: 1.2, kind: 'police', y: u.y } : { x: u.x, z: u.z, r: 1.2, kind: 'police' });
    for (const a of S.abandoned) {
      const n0 = list.length;
      footprintObstacles(a, 'parked', list);   // a row of circles along the body (was one 1.2 m circle)
      // a parked Metro: its body is the front section; the middle and rear sections are in the traffic's way too
      const ms = a.type === 'metro' ? ctx.busjack?.metroSections?.(a) : null;
      if (ms) for (let k = 0; k < ms.length; k++) footprintObstacles(ms[k], 'parked', list);
      if (a.onDeck && Number.isFinite(a.y)) for (let i = n0; i < list.length; i++) list[i].y = a.y;
    }
  }
  // The street officers' two-handed isosceles pistol stance (aimFrame + handsOnGun above), for another system's officer
  // (src/ferry/policecrew.js: the Water Police on their launches). o: { h (Human), kit (qpsDutyKit, the Glock in the
  // hand), heading (the body's facing) }; aimed at (tx, ty, tz) with weight w; recoil 0..1 (a round's kick). After the
  // body's mixer has run this frame. Nothing here touches the street officers (their own state is o.g, untouched).
  // -> true when posed
  const _SP = new THREE.Vector3(), _SQ = new THREE.Quaternion();
  function pistolStance(o, tx, ty, tz, w = 1, recoil = 0) {
    const K = o.kit, h = o.h;
    if (!K || !h?.body || h.rag || !K.armR || !K.armL) return false;
    o.g ||= { back: 0, wR: 0, wL: 0 };
    h.root.updateMatrixWorld(true);
    h.body.getWorldQuaternion(_BQ);
    _T.set(tx, ty, tz);
    let e = wrapA(Math.atan2(tx - h.root.position.x, tz - h.root.position.z) - o.heading);
    e = e < -1.1 ? -1.1 : e > 1.1 ? 1.1 : e;
    if (Math.abs(e) > 0.005 && K.spine && K.chest) {
      _Q.setFromAxisAngle(UPV, e * 0.5 * w);
      rotateBoneWorld(K.spine, _Q); K.spine.updateMatrixWorld(true);
      rotateBoneWorld(K.chest, _Q); K.chest.updateMatrixWorld(true);
    }
    aimFrame(o, e, _SP, _SQ);
    if (recoil > 0.01) { _SQ.multiply(_Q2.setFromAxisAngle(XV, -0.3 * recoil)); _SP.add(_A.set(0, 0, -0.035 * recoil).applyQuaternion(_SQ)); }
    o.g.back = 0;
    handsOnGun(o, _SP, _SQ, w, w, e);
    return true;
  }
  /** the race: no stars, no police, no radio - on for the Bus Grand Prix, off after (src/busrace.js) */
  function raceMode(on) { S.raceMode = !!on; if (on) clearWanted(); }
  return { S, drift, crime, clearWanted, raceMode, canEnter, enterCar, exitCar, takeWheel, leaveWheel, updateDriving, update, punchOfficers, obstacles, bust, nearestCar, officerLook: OFFICER_LOOK,
    ejectDriver, ejectOfficer,                                         // online: the driver of one of the room's traffic cars you took - its officer, for the patrol car (src/multiplayer/online.js onCarjack)
    toggleSiren,                                                       // Y / the SIREN button in a stolen QPS car (main.js, src/touch.js)
    pistolStance,                                                     // the street officers' Glock stance, for the Water Police
    adoptUnit,                                                         // the traffic's patrol car joins a pursuit (src/osm/traffic.js)
    route: (fx, fz, tx, tz) => policeRoute(PG, W, fx, fz, tx, tz),    // SERT BearCats (src/swat.js)
    spotted,                                                           // src/swat.js: SERT / POLAIR have eyes on you
    noise,                                                             // noise(x, z, radius): a loud event police within radius hear
    witnessReport,                                                     // a bystander's 000 call (src/cityai.js), see above
    call000,                                                           // your own Triple Zero call (main.js P / the 000 button)
    get call() { return S.call && !S.call.done ? S.call : null; },    // the call being answered (null: none)
    get contact() { return S.contact; },                              // what the police know (null: nothing)
    debug: { spawnOfficer, spawnUnit, sightLine, hearRadius, peopleAhead, vehiclePeople, canReach,          // __game.crime.debug.spawnOfficer(x, z)
      searchExits: (x, z, vx = 0, vz = 0, R = SEARCH_R) => searchExits(PG, x, z, vx, vz, R) } };
}
