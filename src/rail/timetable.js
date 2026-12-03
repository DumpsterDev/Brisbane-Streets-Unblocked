// The city trains' timetable (stage 1, 2026-10-28): the services on the four line tracks of src/rail/net.js, as a pure
// simulation like src/ferry/ai.js (no three.js: tools/test_rail.mjs runs two hours of service in about a second).
//
//   const svc = createService(net, { now0, hour0, clockRate, minute, seed })
//   svc.trips                       the trips on the line or due soon (pooled objects; see TRIP below)
//   svc.step(dt, ext) -> events     advance the service dt sim seconds; events: [{ kind, trip, stop }] (pooled, reused
//                                   every step: read them before the next step). ext (optional): { hour } the game hour now
//   svc.board(station, n, out)      the next n trains at a station: [{ trip, platform, to, in (s to its arrival, 0 once it stands here), hour (game hour it comes in; once in, when it leaves), dep (s), here }]
//   svc.brake(trip, decel, hold)    an emergency stop (the hazard module): brakes at decel (1.3 m/s^2), stands `hold` s,
//                                   then pulls away; the delay it costs is the trip's offset D from then on
//   svc.release(trip)               end a hold early (the track is clear)
//   svc.advance(trip)               the rider's skip: the trip jumps to its next stop if the block ahead is clear -> bool
//   svc.setHour(h)                  the game clock jumped (the N key, a save loaded): trips not yet started are re-planned
//   svc.posAt(trip, t)              where the schedule puts a trip at time t (s, v, k, dwelling) - pure, for tools
//   svc.profiles                    per track: the speed profile (the grid s, v, the running time T) and the stops
//
// Online (opts.room = { hourOf(t), shownHour(t) }, 2026-11-04): every screen computes the same trains from the room's world
// seconds, so nothing is sent (vehicle:city_train in src/sim/netkinds.js). What a trip does is a pure function of its slot:
// its id is its slot's key (trackKey), never a running count; its delay D is worked out when it is planned, from the trip
// ahead (delayBehind: the least shift that keeps TT.sep), so a screen that joins later gets the same D; the period comes from
// hourOf(t) of the slot's own time; nothing brakes, holds or skips (svc.brake / advance refuse: one player's screen can't
// stop everybody's train). svc.step(dt) is called with the clock's own difference (src/rail/index.js).
//
// How a train moves. Each track has one speed profile for a train that calls at every stop: the OSM speed limits (held
// until the whole train has passed a slower stretch), accelerating at 0.85 m/s^2 and braking at 1.0 m/s^2 into each
// stop mark (TRAINS.md 1.2: the NGR's are not published; these are the estimates). A trip is that profile shifted in
// time: it enters the track's start (beyond the world, in a portal's hidden span) at t0 and dwells at each stop, so its
// position is analytic (s(t): a binary search and a quadratic) and a train no one can see costs nothing. Its offset D
// (seconds late) changes only when something holds it: an emergency stop, or the block ahead (a train less than SEP m
// ahead on its track: the follower stops short of it, or stands at the platform) - then it brakes, stands and pulls
// away integrated step by step, and rejoins the profile with a larger D.
//
// The timetable (the real one: src/rail/realtable.js), on the game's clock: a train the table has at 10:32
// stands at its reference station when the game clock reads 10:32. Every time shown is worked out from where the train
// really is. The game clock runs ten times faster than the trains (a game minute every 6 s; the trains run at their real
// speeds, or Roma St - South Brisbane would take 18 s), so two things can't both be real: the times are real at the
// reference station only, and only about 1 real train in 3 to 5 runs (tools/rail/bake_gtfs_table.py) or they couldn't fit on
// the track. AM peak 06:30-09:00, PM peak 15:30-18:30, evening from 19:00, no trains in the small hours. Dwell: 25 s at South Bank and South Brisbane, 40 s at Roma Street and Central, 30 s at Fortitude
// Valley; x1.5 in the peaks.
import { pathAt, speedAt } from './net.js';
import { DOORT } from './doors.js';
import { minuteAt, cycleAt, CYCLE_S } from '../sim/clock.js';
import { TABLES, NAMES, ROUTES } from './realtable.js';

export const TT = Object.freeze({
  accel: 0.85,          // m/s^2 pulling away (NGR est.)
  brake: 1.0,           // m/s^2 service braking (NGR est.)
  emergency: 1.3,       // m/s^2 emergency braking
  sep: 400,             // m front to front: the least gap between two trains on one track
  clockRate: 1 / 360,   // game hours per sim second (src/main.js: a game minute every 6 s)
  lookahead: 1800,      // s ahead the trips are planned (the boards show them)
  roomLookahead: 900,   // s, online: fewer planned at once, so the pool never runs out (a slot dropped for want of a trip would be a train on one screen only)
  roomPool: 72,         // the trips an online service keeps (tools/test_rail_online.mjs: never all in use)
  roomKeyStep: 15,      // s: the pattern minutes are whole quarters of a minute, so a slot's time / this is a whole number
  dwell: Object.freeze({ roma_street: 40, central: 40, south_brisbane: 25, south_bank: 25, fortitude_valley: 30 }),
  peakDwell: 1.5,
  doorsOpenAfter: DOORT.open,  // s after stopping the doors start to open (the whole sequence: src/rail/doors.js)
  doorsMove: DOORT.move,       // s the doors take to open or close
  doorsWarn: DOORT.warn,       // s before departure: the bells and "stand clear of the doors"
  doorsClose: DOORT.close,     // s before departure the doors start to close
  estopHold: 15,        // s a train stands after an emergency stop
  maxTrips: 48,
  turnStand: 30,        // s a train that turns back in a platform stands as its new self, doors open, before it goes (it has stood there as the one it was until then)
  turnMin: 20,          // s at least, as the one it was
});

// the services, by the minute past the pattern hour they leave the reference station (TRAINS.md 5.2 measured, 5.3)
const S_OFF = [[2, 'Varsity Lakes', 'Domestic Airport'], [5, 'Cannon Hill', 'Northgate'], [7, 'Beenleigh', 'Ferny Grove'], [20, 'Cleveland', 'Shorncliffe'],
  [32, 'Varsity Lakes', 'Domestic Airport'], [35, 'Cannon Hill', 'Northgate'], [37, 'Beenleigh', 'Ferny Grove'], [50, 'Cleveland', 'Shorncliffe']];
const S_PM = Array.from({ length: 16 }, (_, k) => [2 + k * 3.75, ['Beenleigh', 'Varsity Lakes', 'Cleveland', 'Cannon Hill'][k % 4], ['Ferny Grove', 'Domestic Airport', 'Shorncliffe', 'Northgate'][k % 4]]);
const S_EVE = [[7, 'Beenleigh', 'Ferny Grove'], [20, 'Cleveland', 'Shorncliffe'], [37, 'Beenleigh', 'Ferny Grove'], [50, 'Cleveland', 'Shorncliffe']];
const N_OFF = [[2, 'Shorncliffe', 'Cleveland'], [15, 'Ferny Grove', 'Beenleigh'], [17, 'Northgate', 'Cannon Hill'], [20, 'Domestic Airport', 'Varsity Lakes'],
  [32, 'Shorncliffe', 'Cleveland'], [45, 'Ferny Grove', 'Beenleigh'], [47, 'Northgate', 'Cannon Hill'], [50, 'Domestic Airport', 'Varsity Lakes']];
const N_AM = [[0, 'Ferny Grove', 'Beenleigh'], [5, 'Domestic Airport', 'Varsity Lakes'], [15, 'Ferny Grove', 'Beenleigh'], [17, 'Shorncliffe', 'Cleveland'],
  [20, 'Domestic Airport', 'Varsity Lakes'], [24, 'Bowen Hills', 'Cleveland'], [30, 'Ferny Grove', 'Beenleigh'], [32, 'Shorncliffe', 'Cleveland'],
  [35, 'Domestic Airport', 'Varsity Lakes'], [40, 'Bowen Hills', 'Cleveland'], [45, 'Ferny Grove', 'Beenleigh'], [47, 'Shorncliffe', 'Cleveland'], [50, 'Domestic Airport', 'Varsity Lakes']];
const N_EVE = [[2, 'Shorncliffe', 'Cleveland'], [15, 'Ferny Grove', 'Beenleigh'], [32, 'Shorncliffe', 'Cleveland'], [45, 'Ferny Grove', 'Beenleigh']];
const E_OFF = [[3, 'Caboolture', 'Ipswich'], [18, 'Kippa-Ring', 'Springfield Central'], [33, 'Caboolture', 'Ipswich'], [48, 'Kippa-Ring', 'Springfield Central']];
const E_AM = [[3, 'Caboolture', 'Ipswich'], [8, 'Kippa-Ring', 'Springfield Central'], [10.5, 'Bowen Hills', 'Ipswich'], [18, 'Nambour', 'Ipswich'], [23, 'Kippa-Ring', 'Springfield Central'],
  [25.5, 'Bowen Hills', 'Ipswich'], [33, 'Caboolture', 'Ipswich'], [38, 'Kippa-Ring', 'Springfield Central'], [40.5, 'Bowen Hills', 'Ipswich'], [48, 'Caboolture', 'Rosewood'],
  [53, 'Kippa-Ring', 'Springfield Central'], [55.5, 'Bowen Hills', 'Ipswich']];
const W_OFF = [[1, 'Ipswich', 'Caboolture'], [16, 'Springfield Central', 'Kippa-Ring'], [31, 'Ipswich', 'Caboolture'], [46, 'Springfield Central', 'Kippa-Ring']];
const W_PM = [[1, 'Ipswich', 'Caboolture'], [6, 'Springfield Central', 'Kippa-Ring'], [8.5, 'Ipswich', 'Bowen Hills'], [16, 'Rosewood', 'Nambour'], [21, 'Springfield Central', 'Kippa-Ring'],
  [23.5, 'Ipswich', 'Bowen Hills'], [31, 'Ipswich', 'Caboolture'], [36, 'Springfield Central', 'Kippa-Ring'], [38.5, 'Ipswich', 'Bowen Hills'], [46, 'Rosewood', 'Caboolture'],
  [51, 'Springfield Central', 'Kippa-Ring'], [53.5, 'Ipswich', 'Bowen Hills']];
// per track: the reference station the minutes count at, the service hours (game clock; past midnight as 24+), the periods
export const PATTERNS = Object.freeze({
  'xr-s': { ref: 'roma_street', first: 4.1, last: 24.12, base: S_OFF, periods: [{ id: 'am', from: 6.5, to: 9, list: S_OFF, peak: true }, { id: 'pm', from: 15.5, to: 18.5, list: S_PM, peak: true }, { id: 'evening', from: 19, to: 24.5, list: S_EVE }] },
  'xr-n': { ref: 'south_bank', first: 4.4, last: 24.25, base: N_OFF, periods: [{ id: 'am', from: 6.5, to: 9, list: N_AM, peak: true }, { id: 'pm', from: 15.5, to: 18.5, list: N_OFF, peak: true }, { id: 'evening', from: 19, to: 24.5, list: N_EVE }] },
  'w-e': { ref: 'roma_street', first: 4.0, last: 24.75, base: E_OFF, periods: [{ id: 'am', from: 6.5, to: 9, list: E_AM, peak: true }, { id: 'pm', from: 15.5, to: 18.5, list: E_OFF, peak: true }, { id: 'evening', from: 19, to: 25, list: E_OFF }] },
  'w-w': { ref: 'roma_street', first: 4.0, last: 24.75, base: W_OFF, periods: [{ id: 'am', from: 6.5, to: 9, list: W_OFF, peak: true }, { id: 'pm', from: 15.5, to: 18.5, list: W_PM, peak: true }, { id: 'evening', from: 19, to: 25, list: W_OFF }] },
});
// ---- the day's table of a track: [[game minute of the day at the reference station, to, from, peak]]. Baked once from the
// real timetable (src/rail/realtable.js, tools/rail/bake_gtfs_table.py): one weekday table, one weekend table, the same on every screen.
const _tables = new Map();
export function tableOf(id, weekend) {
  const k = id + (weekend ? '/e' : '/d'); let t = _tables.get(k);
  if (!t) { t = (TABLES[id]?.[weekend ? 'e' : 'd'] || []).map(r => [r[0], NAMES[r[1]], NAMES[r[2]], !!r[3], ROUTES[r[4]], r[5] ?? -1]); _tables.set(k, t); }
  return t;
}
/** a row's times on its route, from the moment the clock reads its minute: when it comes on, and what it does at each stop. tauOf(minute): s of the service clock (null: not today).
 *  row: [minute, to, from, peak, route, the minute the train that takes over from this one leaves (a train that turns back in the platform)]. The train that takes over stands TT.turnStand s as itself
 *  before it goes; the one before it stands until then, so one train stands there the whole time. -> into out (arr, dep, dwell Float64Arrays; t0, end), false if the day has no such minute */
export function rowTimes(P, row, tauOf, out) {
  const T = P.T, n = P.stops.length, tau = tauOf(row[0]);
  if (tau === null) return false;
  let dw = 0;
  for (let k = 0; k < n; k++) { out.dwell[k] = (TT.dwell[P.stops[k].station] ?? 30) * (row[3] ? TT.peakDwell : 1); }
  if (T.startTurn) out.dwell[0] = TT.turnStand;
  let pre = 0; for (let k = 0; k < P.kRef; k++) pre += out.dwell[k];
  out.t0 = T.startTurn ? tau - TT.turnStand : tau - (P.kRef >= 0 ? P.stops[P.kRef].tRun : 0) - pre;
  let acc = 0;
  for (let k = 0; k < n; k++) { out.arr[k] = out.t0 + P.stops[k].tRun + acc; if (T.endTurn && k === n - 1 && row[5] >= 0) { const go = tauOf(row[5]); if (go !== null) out.dwell[k] = Math.max(TT.turnMin, go - TT.turnStand - out.arr[k]); } acc += out.dwell[k]; out.dep[k] = out.arr[k] + out.dwell[k]; }
  out.end = T.endTurn ? out.dep[n - 1] : out.t0 + P.tRun + acc;
  return true;
}
// the train on a service: about 60 % New Gen Rattlers, the rest the older 3-car pairs (TRAINS.md 1.1); the Gold Coast
// (Varsity Lakes / Domestic Airport) services are always the new trains
const KINDS = ['ngr', 'ngr', 'ngr', 'smu', 'ngr', 'imu', 'ngr', 'smu', 'ngr', 'smu'];

// ------------------------------------------------------------------ the speed profile of one track
/** -> { T, g (grid s), v (m/s at each grid point), t (running time from the start to each grid point, stops excluded),
 *  a (acceleration over each grid segment), stops: [{ ...stop, gi (grid index), tRun }] } */
export function trackProfile(T, cars, opts = {}) {
  const accel = opts.accel ?? TT.accel, brake = opts.brake ?? TT.brake;
  const Ltrain = cars.reduce((a, c) => a + c.len, 0);
  const marks = T.stops.map(s => s.s), sFrom = T.s0 ?? 0, sTo = T.len;
  const gs = [];
  { let k = 0; const sorted = marks.slice().sort((a, b) => a - b), put = v => { if (v >= sFrom - 1e-6 && v <= sTo + 1e-6) gs.push(v); };
    if (T.S[0] < sFrom - 1e-6 && !sorted.some(m => Math.abs(m - sFrom) <= 1e-6)) gs.push(sFrom);
    for (let i = 0; i < T.n; i++) { while (k < sorted.length && sorted[k] < T.S[i] - 1e-6) { put(sorted[k]); k++; } if (k < sorted.length && Math.abs(sorted[k] - T.S[i]) <= 1e-6) k++; put(T.S[i]); }
    while (k < sorted.length) put(sorted[k++]);
    if (gs[gs.length - 1] < sTo - 1e-6) gs.push(sTo); }
  const n = gs.length, g = Float64Array.from(gs), cap = new Float64Array(n), v = new Float64Array(n);
  const isStop = new Uint8Array(n);
  for (const m of marks) { let lo = 0, hi = n - 1; while (hi - lo > 1) { const md = (lo + hi) >> 1; if (g[md] <= m) lo = md; else hi = md; } isStop[Math.abs(g[lo] - m) < 1e-6 ? lo : hi] = 1; }
  for (let i = 0; i < n; i++) cap[i] = speedAt(T, g[i]);
  // the limit holds until the whole train is past it (the rear clears the slower stretch before it speeds up)
  const capT = new Float64Array(n);
  { let j0 = 0; for (let i = 0; i < n; i++) { while (g[j0] < g[i] - Ltrain) j0++; let m = Infinity; for (let j = j0; j <= i; j++) if (cap[j] < m) m = cap[j]; capT[i] = m; } }
  v[0] = isStop[0] ? 0 : capT[0];
  for (let i = 1; i < n; i++) { const ds = g[i] - g[i - 1]; v[i] = isStop[i] ? 0 : Math.min(capT[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * accel * ds)); if (isStop[i - 1] && !isStop[i]) v[i] = Math.min(capT[i], Math.sqrt(2 * accel * ds)); }
  for (let i = n - 2; i >= 0; i--) { const ds = g[i + 1] - g[i]; if (!isStop[i]) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * brake * ds)); }
  const t = new Float64Array(n), a = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const ds = g[i] - g[i - 1], vm = v[i - 1] + v[i];
    t[i] = t[i - 1] + (vm > 1e-9 ? 2 * ds / vm : 0);
    a[i - 1] = ds > 0 ? (v[i] * v[i] - v[i - 1] * v[i - 1]) / (2 * ds) : 0;
  }
  const stops = T.stops.map(st => { let lo = 0, hi = n - 1; while (hi - lo > 1) { const md = (lo + hi) >> 1; if (g[md] <= st.s) lo = md; else hi = md; } const gi = Math.abs(g[lo] - st.s) < 1e-6 ? lo : hi; return { ...st, T, gi, tRun: t[gi] }; });
  // only the points where the acceleration changes are kept: between them the motion is the same formula, and there are many routes
  const keep = [0]; for (let i = 1; i < n - 1; i++) if (Math.abs(a[i] - a[i - 1]) > 1e-9 || isStop[i]) keep.push(i); keep.push(n - 1);
  const m = keep.length, G = new Float64Array(m), V = new Float64Array(m), TT_ = new Float64Array(m), A = new Float64Array(m), C = new Float32Array(m);
  keep.forEach((i, q) => { G[q] = g[i]; V[q] = v[i]; TT_[q] = t[i]; A[q] = a[i]; C[q] = capT[i]; });
  const kRef = stops.findIndex(s => s.station === T.ref);
  return { T, n: m, g: G, v: V, t: TT_, a: A, cap: C, stops, kRef, len: T.len, tRun: t[n - 1], Ltrain };
}
/** the profile's s and v after `tau` s of running from the start (tau in [0, tRun]) -> into out { s, v, gi } */
function profileAt(P, tau, out) {
  const n = P.n, t = P.t;
  if (tau <= 0) { out.s = P.g[0] + P.v[0] * tau; out.v = P.v[0]; out.gi = 0; return out; }
  if (tau >= t[n - 1]) { out.s = P.g[n - 1] + P.v[n - 1] * (tau - t[n - 1]); out.v = P.v[n - 1]; out.gi = n - 1; return out; }
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= tau) lo = m; else hi = m; }
  const u = tau - t[lo], a = P.a[lo], v0 = P.v[lo];
  let s = v0 * u + 0.5 * a * u * u; const ds = P.g[lo + 1] - P.g[lo];
  if (s > ds) s = ds; if (s < 0) s = 0;
  out.s = P.g[lo] + s; out.v = Math.max(0, v0 + a * u); out.gi = lo;
  return out;
}
/** the running time at which the profile reaches s */
function tauOf(P, s) {
  const g = P.g, n = P.n;
  if (s <= g[0]) return 0; if (s >= g[n - 1]) return P.t[n - 1];
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g[m] <= s) lo = m; else hi = m; }
  const d = s - g[lo], a = P.a[lo], v0 = P.v[lo];
  let u;
  if (Math.abs(a) < 1e-9) u = v0 > 1e-9 ? d / v0 : 0;
  else { const disc = v0 * v0 + 2 * a * d; u = (-v0 + Math.sqrt(Math.max(0, disc))) / a; }
  return P.t[lo] + Math.max(0, Math.min(P.t[lo + 1] - P.t[lo], u));
}

// ------------------------------------------------------------------ the service
const hash = n => { let x = (n | 0) ^ 0x9e3779b9; x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const wrapH = h => ((h % 24) + 24) % 24;
/** a slot's key online: the same trip has the same 13-bit id on every screen (src/sim/rail.js: the id a rider's record carries) */
export const trackKey = (tau, trackIndex) => ((Math.round(tau / TT.roomKeyStep) * 4 + trackIndex) & 0x1fff) || 4;
// the four lists of the table, by where a train comes from or goes in the Valley (each list is clear of itself by the baker's gap, so a slot's key is one train)
export const FAMILIES = Object.freeze(['xr-s', 'xr-n', 'w-e', 'w-w']);
const PLACE = { roma_street: 'Roma Street', central: 'Central', south_brisbane: 'South Brisbane', south_bank: 'South Bank', fortitude_valley: 'Fortitude Valley' };

export function createService(net, opts = {}) {
  const clockRate = opts.clockRate ?? TT.clockRate, seed = opts.seed ?? 1, room = opts.room || null;
  const cars = net.ngr.cars;
  // the game clock: solo, minutes since the game's day 0, kept to the game's own every step; online, the room's, a pure function of its time
  let now = opts.now0 ?? 0, refMin = (opts.day0 ?? 0) * 1440 + (opts.hour0 ?? 10.5) * 60, hourT = now, dowRef = opts.dow0 ?? 1, dowDay = opts.day0 ?? 0;
  const minAt = t => refMin + (t - hourT) * clockRate * 60;
  const hourAt = room ? t => wrapH(room.shownHour(t)) : t => wrapH(minAt(t) / 60);                     // (online: the hour a board shows is this screen's sky)
  const dayOf = room ? t => Math.floor(t / CYCLE_S) : t => Math.floor(minAt(t) / 1440);
  // weekday or weekend: solo the game's own weekday; online the room's day count, so every screen has the same table
  const weekendOf = room ? d => ((d % 7) + 7) % 7 >= 5 : d => { const w = ((dowRef + d - dowDay) % 7 + 7) % 7; return w === 0 || w === 6; };
  // when the game clock reads this minute of that day -> s of the service clock | null (online: outside the room's short day)
  const tauAt = room
    ? (d, m) => { const c = cycleAt(m); return Math.abs(minuteAt(c) - m) < 1e-6 ? d * CYCLE_S + c : null; }
    : (d, m) => hourT + (d * 1440 + m - refMin) / (clockRate * 60);
  const profiles = {};
  for (const T of net.routes) profiles[T.id] = trackProfile(T, cars, opts);
  const maxRun = Math.max(...net.routes.map(T => profiles[T.id].tRun));
  // ---- trips: a fixed pool (no allocation in step)
  const pool = [];
  for (let i = 0; i < (opts.maxTrips ?? (room ? TT.roomPool : TT.maxTrips)); i++) pool.push({
    live: false, id: 0, T: null, P: null, line: '', dir: '', to: '', from: '', kind: 'ngr', peak: false, hour: 12, initial: false,
    t0: 0, end: 0, D: 0, dwell: new Float64Array(8), arr: new Float64Array(8), dep: new Float64Array(8), nStops: 0,
    state: 'wait', s: 0, v: 0, k: 0, atStop: -1, dwellT: 0, doors: 0, doorSide: '', drawn: false, hidden: true, started: false,
    hold: 0, holdFor: 0, decel: 0, estop: false, blocked: false, leader: null, follower: null, plannedDep: 0, lastS: 0, arrived: -1 });
  const trips = [];                                          // the live ones
  const events = [], evPool = []; for (let i = 0; i < 160; i++) evPool.push({ kind: '', trip: null, stop: null });
  let evN = 0, nextId = 1;
  const emit = (kind, trip, stop) => { if (evN >= evPool.length) return; const e = evPool[evN++]; e.kind = kind; e.trip = trip; e.stop = stop || null; events.push(e); };
  const stats = { poolOut: 0, maxD: 0 };
  // (online: what delayBehind needs of the trip ahead, kept past its going - the two latest slots of a track)
  function shadowTrip() { return { live: false, id: 0, T: null, P: null, t0: 0, end: 0, D: 0, dwell: new Float64Array(8), arr: new Float64Array(8), dep: new Float64Array(8), nStops: 0 }; }
  // ---- planning: per track, the next pattern slot to look at
  const plan = [];
  FAMILIES.forEach((fam, index) => plan.push({ fam, day: 0, i: 0, index }));   // (a family's rows are one list by time, whichever route each takes; its index goes in a trip's key)
  function setup(tr, P, row, tauOf, key = 0) {
    const T = P.T;
    rowTimes(P, row, tauOf, tr);
    const t0 = tr.t0;
    tr.live = true; tr.id = room ? key : nextId++; tr.T = T; tr.P = P; tr.line = T.line; tr.dir = T.dir; tr.to = row[1]; tr.from = row[2]; tr.peak = row[3]; tr.hour = (row[0] / 60) % 24;   // (the station people's mix by the hour: src/rail/passengers.js)
    tr.kind = /Varsity Lakes|Helensvale|Domestic Airport/.test(row[1] + row[2]) ? 'ngr' : KINDS[Math.floor(hash(tr.id * 7919 + seed) * KINDS.length)];
    tr.nStops = P.stops.length;
    tr.D = 0; tr.state = 'wait'; tr.s = P.g[0]; tr.v = P.v[0]; tr.k = 0; tr.atStop = -1; tr.dwellT = 0;
    tr.doors = 0; tr.doorSide = ''; tr.drawn = false; tr.hidden = true; tr.started = false; tr.initial = t0 < now; tr.hold = 0; tr.holdFor = 0;
    tr.estop = false; tr.blocked = false; tr.leader = null; tr.follower = null; tr.plannedDep = P.kRef >= 0 ? tr.dep[P.kRef] : t0; tr.lastS = tr.s; tr.arrived = -1;
    return tr;
  }
  const byT0 = (a, b) => a.t0 - b.t0;
  function relink() {
    trips.sort(byT0);
    for (const T of net.routes) { let prev = null; for (const tr of trips) if (tr.T === T) { tr.leader = prev; tr.follower = null; if (prev) prev.follower = tr; prev = tr; } }
  }
  function planAhead(until) {
    let added = false;
    for (const Pl of plan) {
      for (let guard = 0; guard < 400; guard++) {
        const list = tableOf(Pl.fam, weekendOf(Pl.day));
        if (Pl.i >= list.length) { Pl.day++; Pl.i = 0; continue; }
        const row = list[Pl.i], day = Pl.day, tau = tauAt(day, row[0]), P = profiles[row[4]];  // this slot: when the game clock reads its minute, it stands at the reference station
        if (tau === null) { Pl.i++; continue; }                               // (online: a minute outside the room's short day)
        tauOfDay = m => tauAt(day, m);
        rowTimes(P, row, tauOfDay, _rt);
        if (_rt.t0 > until) break;                                            // (not yet: when it comes on its track)
        Pl.i++;
        if (_rt.t0 + P.tRun + 900 < now) continue;
        let tr = null; for (const p of pool) if (!p.live) { tr = p; break; }
        if (!tr) { if (room) { stats.poolOut++; continue; } Pl.i--; break; }
        trips.push(setup(tr, P, row, tauOfDay, room ? trackKey(tau, Pl.index) : 0)); added = true;
      }
    }
    if (added) relink();
  }
  let tauOfDay = null;
  const _rt = { dwell: new Float64Array(8), arr: new Float64Array(8), dep: new Float64Array(8), t0: 0, end: 0 };
  function rewind(t) {
    for (const Pl of plan) {
      Pl.day = dayOf(t) - 1; Pl.i = 0;                                        // (from the day before: its trains past midnight are in its table)
      for (let guard = 0; guard < 2000; guard++) {
        const list = tableOf(Pl.fam, weekendOf(Pl.day));
        if (Pl.i >= list.length) { Pl.day++; Pl.i = 0; continue; }
        const tau = tauAt(Pl.day, list[Pl.i][0]);
        if (tau !== null && tau >= t) break;
        Pl.i++;
      }
    }
  }
  // ---- where the schedule (with the trip's delay D) puts a trip at time t -> out { s, v, k (next stop), dwelling, dwellT }
  const _p = { s: 0, v: 0, gi: 0 };
  function posAt(tr, t, out = {}) {
    const P = tr.P, tt = t - tr.D;
    out.k = tr.nStops; out.dwelling = -1; out.dwellT = 0;
    for (let k = 0; k < tr.nStops; k++) {
      if (tt < tr.arr[k]) { out.k = k; break; }
      if (tt <= tr.dep[k]) { out.k = k; out.dwelling = k; out.dwellT = tt - tr.arr[k]; out.s = P.stops[k].s; out.v = 0; return out; }
    }
    let pre = 0; for (let k = 0; k < out.k; k++) pre += tr.dwell[k];
    profileAt(P, tt - tr.t0 - pre, _p);
    out.s = _p.s; out.v = _p.v;
    return out;
  }
  // the delay that puts the schedule at s now (a trip rejoining it after standing)
  function rejoin(tr, s, t) {
    const P = tr.P; let k = 0; while (k < tr.nStops && P.stops[k].s < s - 0.01) k++;
    let pre = 0; for (let j = 0; j < k; j++) pre += tr.dwell[j];
    tr.D = t - tr.t0 - pre - tauOf(P, s);
  }
  function doorsAt(tr, dwellT, k) {
    const dw = tr.dwell[k], o = TT.doorsOpenAfter, m = TT.doorsMove, c0 = dw - TT.doorsClose;
    if (dwellT < o) return 0;
    if (dwellT < o + m) return (dwellT - o) / m;
    if (dwellT < c0) return 1;
    if (dwellT < c0 + m) return 1 - (dwellT - c0) / m;
    return 0;
  }
  // the most it may run at with d m left to stand short of the train ahead (planned on 85 % of its braking: a margin)
  // (implicit in the step: after running this step at it, it can still stand in what is left)
  const MA_K = 0.85 * TT.brake;
  let stepDt = 0.05;
  const maSpeed = d => (d > 0 ? -MA_K * stepDt + Math.sqrt(MA_K * MA_K * stepDt * stepDt + 2 * MA_K * d) : 0);
  // the signals (solo: online nothing is ever held): the nearest train ahead on any route that shares the rail with this one, as if it were on this one's route. The rows are baked
  // clear of each other (tools/rail/bake_table.mjs), so this only matters behind a train that has stopped for someone on the track, or a rider's skip
  const _lead = { s: 0, v: 0, live: true, trip: null };
  // (2026-11-08, online the same as solo: the table keeps every train >= sep behind the one ahead - tools/rail/scan_signals.mjs - so the
  //  signals act only behind a train off its timetable: stopped for someone on the track, held, following, or skipped on by a rider)
  const offTable = U => !!U && (U.state !== 'run' || U.blocked || Math.abs(U.D) > 0.01);
  function leaderOf(tr) {
    let best = Infinity;
    for (let q = 0; q < trips.length; q++) {
      const U = trips[q]; if (U === tr || !U.started || !U.live) continue;
      const L = net.sharedOf(tr.T, U.T);
      for (let j = 0; j < L.length; j += 3) {
        const front = U.s - L[j + 2], rear = front - tr.P.Ltrain;       // (U in tr's coordinates)
        if (front > tr.s && rear <= L[j + 1] && front >= L[j] && front < best) { best = front; _lead.trip = U; }
      }
    }
    if (best === Infinity) return null;
    _lead.s = best;
    return _lead;
  }
  const _q = { s: 0, v: 0, k: 0, dwelling: -1, dwellT: 0 };
  const _pt = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false }, _pr = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, i: 0, hidden: false, draw: false };
  // ---- one step
  function step(dt, ext) {
    events.length = 0; evN = 0; stepDt = dt;
    if (!room && ext && typeof ext.hour === 'number') {
      if (typeof ext.dow === 'number') { dowRef = ext.dow; dowDay = typeof ext.day === 'number' ? ext.day : dayOf(now); }
      const e = wrapH(ext.hour - hourAt(now) + 12) - 12;
      if (Math.abs(e) > 0.05) setHour(ext.hour, now, ext.day, ext.keep);   // (a jump: the N key, a save)
      else { refMin = minAt(now) + e * 60; hourT = now; }               // (kept exactly to the game's clock)
    }
    now += dt;
    planAhead(now + (room ? TT.roomLookahead : TT.lookahead));
    let removed = false;
    for (let q = trips.length - 1; q >= 0; q--) {
      const tr = trips[q];
      if (!tr.live) { trips.splice(q, 1); removed = true; continue; }    // (let go this step: a turnback's first self, below)
      if (!tr.started) {
        if (now - tr.D < tr.t0) continue;
        tr.started = true; tr.state = 'run'; posAt(tr, now, _q); tr.s = tr.lastS = _q.s; emit('spawn', tr);   // (where it is already: the signals read each other's places)
        // (a train that turns back: the one it was is let go as this one starts standing - 2026-11-08, both were drawn for a step, nose to tail in one place)
        if (tr.T.startTurn) { const b = tr.P.stops[0]; for (const U of trips) if (U !== tr && U.live && U.started && U.T.endTurn && U.atStop === U.nStops - 1) { const a = U.P.stops[U.atStop]; if (a.station === b.station && a.platform === b.platform) { U.live = false; emit('retire', U); } } }
      }
      const prevStop = tr.atStop, L = leaderOf(tr);
      if (tr.state === 'run') {
        posAt(tr, now, _q);
        if (_q.dwelling >= 0) {
          // at a platform: the departure waits while the block ahead is occupied (the doors stay shut)
          if (!room && tr.dwell[_q.dwelling] - _q.dwellT < 0.5 && L && offTable(L.trip) && L.s - _q.s < TT.sep + 30) { tr.D += dt; posAt(tr, now, _q); if (!tr.blocked) { tr.blocked = true; emit('held', tr); } }
          else tr.blocked = false;
        } else if (!room && L && offTable(L.trip) && (_q.s > L.s - TT.sep - 2 || _q.v > maSpeed(L.s - TT.sep - 2 - _q.s) + 0.2)) {
          // the timetable would take it closer than sep to the train ahead (a short headway behind a long dwell, or a
          // late leader): the signal holds it back - it runs on its movement authority until the schedule is clear again
          tr.state = 'follow'; tr.s = tr.lastS; emit('held', tr);
        }
        if (tr.state === 'run') { tr.s = _q.s; tr.v = _q.v; tr.k = _q.k; tr.atStop = _q.dwelling; tr.dwellT = _q.dwellT; tr.doors = _q.dwelling >= 0 ? doorsAt(tr, _q.dwellT, _q.dwelling) : 0; }
      }
      if (tr.state === 'brake') {                                     // an emergency stop
        tr.v = Math.max(0, tr.v - tr.decel * dt); tr.s += tr.v * dt; tr.doors = 0; tr.atStop = -1;
        if (tr.v <= 0) { tr.state = 'hold'; tr.hold = tr.holdFor; emit('stopped', tr); }
      } else if (tr.state === 'hold') {
        tr.hold -= dt;
        if (tr.hold <= 0) { tr.state = 'follow'; tr.estop = false; emit('resume', tr); }
      } else if (tr.state === 'follow') {
        // integrated: as fast as the schedule's speed here (it still slows for its next stop) and the movement authority
        // (stand sep short of the train ahead) allow, accelerating / braking at the train's rates
        const lim = L ? L.s - TT.sep - 2 : Infinity, d = lim - tr.s, vA = maSpeed(d);
        // (the profile's speed where it will be after this step: it keeps to the profile's own braking for its stops)
        const vS = profileAt(tr.P, tauOf(tr.P, tr.s + tr.v * dt), _p).v;
        let vT = vS < vA ? vS : vA, dec = TT.brake;
        const need = d > 0.01 ? tr.v * tr.v / (2 * d) : Infinity;
        if (tr.v > 0.05 && need >= 0.8 * TT.brake) { vT = 0; dec = Math.min(TT.emergency, need); }    // stand at the limit: an even stop
        if (tr.v > vT) tr.v = Math.max(vT, tr.v - dec * dt);
        else tr.v = Math.min(vT, tr.v + TT.accel * dt);
        if (vT === 0 && tr.v < 0.05) tr.v = 0;
        tr.s += tr.v * dt; if (tr.s > lim) tr.s = Math.max(tr.lastS, lim);
        tr.doors = 0; tr.atStop = -1;
        const st = tr.k < tr.nStops ? tr.P.stops[tr.k] : null, vS2 = profileAt(tr.P, tauOf(tr.P, tr.s), _p).v;
        if (st && st.s - tr.s < 0.03 && tr.v < 0.3) { tr.s = st.s; tr.v = 0; tr.state = 'run'; rejoin(tr, st.s, now); }       // it reached its stop
        else if (maSpeed(lim - tr.s) > vS2 + 0.5 && Math.abs(tr.v - vS2) < 0.02 && tr.v > 0.2) { tr.state = 'run'; rejoin(tr, tr.s, now); }  // back on the schedule
        if (tr.state === 'run') { posAt(tr, now, _q); tr.s = Math.max(tr.lastS, _q.s); tr.v = _q.v; tr.k = _q.k; tr.atStop = _q.dwelling; tr.dwellT = _q.dwellT; tr.doors = 0; }
      }
      if (tr.s < tr.lastS) tr.s = tr.lastS;                          // (never backwards)
      tr.lastS = tr.s;
      // what happened this step
      // (arrived: the stop its last arrive was for - the skip, advance(), puts a trip at its next stop between two steps,
      //  and that arrival is told too: the PA's "This is ...", the hiss, the platform people)
      // (one that has turned back has been standing here: it doesn't arrive, its doors just open again. One that's about to is still standing: it doesn't leave)
      if (tr.atStop >= 0 && (prevStop < 0 || tr.arrived !== tr.atStop)) { tr.arrived = tr.atStop; tr.doorSide = tr.P.stops[tr.atStop].side; if (!(tr.T.startTurn && tr.atStop === 0)) emit('arrive', tr, tr.P.stops[tr.atStop]); }
      else if (tr.atStop < 0) tr.arrived = -1;
      if (tr.atStop >= 0) {
        const k = tr.atStop, dT = tr.dwellT, dw = tr.dwell[k], st = tr.P.stops[k], a = TT.doorsOpenAfter, w = dw - TT.doorsWarn, c = dw - TT.doorsClose, r = DOORT.release, l = dw - DOORT.lock;
        if (dT >= r && dT - dt < r) emit('doors-release', tr, st);
        if (dT >= a && dT - dt < a) emit('doors-open', tr, st);
        if (dT >= w && dT - dt < w) emit('doors-warn', tr, st);
        if (dT >= c && dT - dt < c) emit('doors-close', tr, st);
        if (dT >= l && dT - dt < l) emit('doors-locked', tr, st);
      }
      if (prevStop >= 0 && tr.atStop < 0 && !(tr.T.endTurn && prevStop === tr.nStops - 1)) emit('depart', tr, tr.P.stops[prevStop]);
      const pa = pathAt(tr.T, tr.s, _pt);
      // drawn while any of it is, not only its nose: 146 m of train went all at once as the nose passed a tunnel's throat, 38 m out of South Bank with nearly all of it at the platform (the owner, 2026-11-07: "it just moves a little bit and then disappears"). The cars in the mouth are clipped there (src/rail/fleet.js)
      let draw = pa.draw;
      for (let k = 0, b = tr.s; !draw && k < cars.length; k++) { b -= cars[k].len; if (b < 0) break; draw = pathAt(tr.T, b, _pr).draw; }
      if (draw !== tr.drawn) { tr.drawn = draw; emit(draw ? 'show' : 'hide', tr); }
      tr.hidden = pa.hidden;
      if (tr.s >= tr.T.len - 0.01 || (tr.state === 'run' && now - tr.D > tr.end)) {
        tr.live = false; emit('retire', tr); trips.splice(q, 1); removed = true;
      }
    }
    if (removed) relink();
    return events;
  }
  function setHour(h, t = now, day = undefined, keep = null) {
    if (room) return;
    refMin = (day ?? dayOf(t)) * 1440 + h * 60; hourT = t;
    // the trips are planned again for the new hour - the ones under way too (2026-11-08: they ran on from the old hour among the new
    // hour's, which the table had never seen together: after the N key a train drove into one standing at Roma St P6), all but the one
    // `keep` holds on to (the train you ride: retired, you'd be left in the air)
    for (let q = trips.length - 1; q >= 0; q--) {
      const tr = trips[q];
      if (keep && tr.started && keep(tr)) continue;
      if (tr.started) emit('retire', tr);
      tr.live = false; trips.splice(q, 1);
    }
    rewind(t);
    relink();
    planAhead(t + TT.lookahead);
  }
  function board(station, n = 4, out = []) {
    out.length = 0;
    for (const tr of trips) {
      const P = tr.P;
      for (let k = 0; k < tr.nStops; k++) {
        if (P.stops[k].station !== station || tr.to === PLACE[station]) continue;   // (a train that ends here isn't one you can catch: the real screens don't list it)
        const dep = tr.dep[k] + tr.D;
        if (dep < now || (tr.started && (tr.k > k || (tr.k === k && tr.atStop < 0 && tr.s > P.stops[k].s + 1)))) continue;
        // the time on the board: when it comes in; once it stands here, when it leaves. Never one already gone by (a train held short of the platform: now)
        // (one that turns back in the platform: it doesn't come in, it stands there and leaves: the time it leaves)
        const here = tr.started && tr.atStop === k, turns = k === 0 && tr.T.startTurn, arr = turns ? dep : Math.max(tr.arr[k] + tr.D, now);
        out.push({ trip: tr, platform: P.stops[k].platform, to: tr.to, in: here ? 0 : arr - now, hour: hourAt(here ? dep : arr), dep: dep - now, here, stop: P.stops[k] });
      }
    }
    out.sort((a, b) => a.in - b.in);
    if (out.length > n) out.length = n;
    return out;
  }
  function brake(tr, decel = TT.emergency, hold = TT.estopHold) {
    if (room || !tr || !tr.live || !tr.started || tr.v < 0.05 || (tr.state !== 'run' && tr.state !== 'accel')) return false;
    tr.state = 'brake'; tr.decel = decel; tr.estop = true; tr.holdFor = hold; tr.atStop = -1; emit('estop', tr);
    return true;
  }
  function release(tr) { if (tr && tr.state === 'hold') { tr.hold = 0; return true; } return false; }
  function advance(tr) {
    if (room || !tr || !tr.live || !tr.started || tr.state !== 'run') return false;
    const k = tr.atStop >= 0 ? tr.atStop + 1 : tr.k;
    if (k >= tr.nStops) return false;
    const L = leaderOf(tr);
    if (L && L.s - tr.P.stops[k].s < TT.sep + 50) return false;      // the block ahead is not clear
    tr.D = now - tr.arr[k];                                            // it is arriving at stop k now
    posAt(tr, now, _q); tr.s = tr.lastS = _q.s; tr.v = 0; tr.k = _q.k; tr.atStop = _q.dwelling; tr.dwellT = _q.dwellT; tr.doors = 0;
    return true;
  }
  /** online, the clock jumped (a restarted room): everything planned again from t, as a screen that has just joined */
  function resync(t) {
    if (!room) return;
    for (const tr of trips) tr.live = false;
    trips.length = 0; events.length = 0; evN = 0; now = t;
    rewind(now - maxRun - 1200);
    planAhead(now + TT.roomLookahead);
  }
  if (room) resync(now);
  else { rewind(now - maxRun - 1200); planAhead(now + TT.lookahead); }
  return {
    trips, events, profiles, step, board, brake, release, advance, setHour, posAt, hourAt, resync, leaderOf, room: !!room,
    get now() { return now; },
    stats: () => { let run = 0, drawn = 0; for (const t of trips) { if (t.started) run++; if (t.drawn) drawn++; } return { trips: trips.length, running: run, drawn, poolOut: stats.poolOut, maxD: stats.maxD }; },
  };
}
