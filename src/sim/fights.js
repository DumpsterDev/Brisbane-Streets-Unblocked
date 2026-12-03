// The rules of a fight between players online (2026-10-28, the fights stream of the online-ready pass; the audit's H1,
// H2b, H11, H12): shared by the room (server/fights.mjs, the referee) and the browser (src/multiplayer/fights.js, which
// only mirrors them for the screen - the room decides). No dependencies, no three.js: the server imports it as it is.
//   - no-fight zones: every mission giver's spot (King George Square, where everyone spawns, was one until 2026-11-02:
//     the owner wanted fights there - the spawn's grace below covers a fresh arrival)
//   - knocked out by a player: the winner takes the loser's cash (LOOT - the loser's game hands it over, the room passes it
//     to the one it credited with the knock-out, never a figure from the winner's game)
//   - spawn protection: FIGHT.spawnSafe s after a (re)spawn nobody can hurt you - it ends the moment you attack
//   - a knock-down is the room's: the body is held down DOWN_HOLD s, and nobody lands a blow on it for DOWN_LOCK s
//   - a fight lock: hurt by a player or landing a blow on one, FIGHT.lock s with no Return to City Hall (no free heal)
//     and no switch to passive
//   - passive: a player who opts out can't hit players and can't be hit by them (switching on: out of a fight, at most
//     once in FIGHT.passiveGap s)
//   - held weapons: a cricket bat blow needs the bat in your hand; a thrown blow needs a throw the room saw, from your
//     hand, of that weapon, still in the air, on a path that reaches the victim
//   - one health count, the room's: the hurts your own game deals you (its NPCs, a fall, a car) go up (LIFE) and the room
//     tells you its count (HEALTH); a car that hits you names its driver, who gets the blame
//   - your own police can push the car you drive: the push rides in the input at the wheel (vx/vz/kx/nx/nz - see
//     encodeCarPush), budgeted by the room and only while you are wanted (no speed from it)
// Message ids 80-83 (src/sim/net.js MSG: HEALTH, LIFE, PVP_STATE, LANDED).

export const FIGHT = Object.freeze({
  spawnSafe: 9,            // s after a (re)spawn no player can hurt you (ends when you attack)
  npcSafe: 75,             // s after an online (re)spawn your own crackheads / eshays leave you alone (ends when you attack)
  holdMax: 60,             // s a chat line, the map or the menu held open keeps your own NPCs off (then they may start)
  lock: 15,                // s of fight lock after you hurt a player or a player hurt you
  downHold: 0.7,           // s the room keeps a knocked-down body down (the browser's own: 0.8-1.0, then the get-up)
  downLock: 1.8,           // s no blow lands on someone the room knocked down (down + the get-up)
  dmgBurst: 40,            // hp of blows one attacker may land at once (no one-frame knock-outs: four haymakers are 114)
  dmgPerS: 30,             // ... refilled this much a second (a fast jab combo is ~25 a second)
  throwLife: 3.2,          // s a throw the room saw may still land (a thong's flight is ~2 s, the boomerang's loop 2.1)
  throwHits: Object.freeze({ thong: 1, shoe: 1, boomerang: 2 }),   // players one throw may hit (the boomerang: out and back)
  healMax: 20,             // hp one heal (food: a kebab, a delivery bag) may give
  healGap: 8,              // s between heals
  passiveGap: 20,          // s between switching passive on
  lifePerS: 12, lifeBurst: 24,     // LIFE messages a second / at once
  stateBurst: 10, statePerS: 5,    // PVP_STATE (passive, the weapon in hand) messages at once / a second
  runoverR: 4,             // m past the car's half-length a run-over is believed
  runoverV: 2.5,           // m/s a car must be doing to run someone over
  bustedRespawn: 120,      // s after a bust a RESPAWN is a bail (in a fight lock too)
});

// ---------------------------------------------------------------- the no-fight zones
// King George Square (src/osm data's place polygon, 6 m out all round: the footpaths in front of City Hall too) and the
// mission givers (src/missions/*: where.giver as src/missions/locate.js resolveWhere puts them on the real map;
// tools/test_mp_fights_rules.mjs checks this table against the missions every run - a giver that moves fails it).
export const SPAWN_ZONE = Object.freeze({ name: 'King George Square', poly: Object.freeze([[-9.8, -56.8], [24, -85.7], [95.5, -2.1], [61.7, 26.8]]) });
export const GIVER_R = 5;    // m round a mission giver (12 until 2026-11-02: the first job's giver stands 6 m from the spawn, so the square was still closed to fights)
export const FIRST_GIVER_R = 2.5;   // m round the first job's giver only: 6.1 m from the spawn, a 5 m circle took in a quarter of the spawn spots, where the attacker's screen dropped the target with no word (AUDIT_2026-11-02 section 2.3); the room keeps fresh bodies outside it too (server/room.mjs freshBody)
export const GIVER_ZONES = Object.freeze([
  ['schooner', 248.5, -299.5], ['origin', 622.0, 506.0], ['afl', -488.9, -601.2], ['magpie', 504.5, 617.5], ['ibis', 61.0, 183.3],
  ['pie', 291.0, -21.7], ['riverfire', -249.0, 719.2], ['storm', -49.5, -346.5], ['bus', 18.2, 52.4], ['jacaranda', 538.5, 940.5],
  ['busker', 171.0, 83.3], ['crew', 351.5, -199.4], ['first', 33.9, -26.4, FIRST_GIVER_R], ['busrace', -435.5, 23.5],
].map(([id, x, z, r]) => Object.freeze({ id, x, z, r: r || GIVER_R })));
function inQuad(P, x, z) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const xi = P[i][0], zi = P[i][1], xj = P[j][0], zj = P[j][1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** the no-fight zone at (x, z): 'spawn' (King George Square), a giver's mission id, or '' */
export const SPAWN_ZONE_ON = false;   // (2026-11-02, the owner: "make people allow to fight each other" - the square is open)
export function noFightAt(x, z) {
  if (!(x === x) || !(z === z)) return '';
  if (SPAWN_ZONE_ON && inQuad(SPAWN_ZONE.poly, x, z)) return 'spawn';
  for (let i = 0; i < GIVER_ZONES.length; i++) { const g = GIVER_ZONES[i], dx = x - g.x, dz = z - g.z; if (dx * dx + dz * dz <= g.r * g.r) return g.id; }
  return '';
}

// ---------------------------------------------------------------- a throw's path (the room checks a thrown blow against it)
/** could a throw of `kind` from (ox, oz) heading h (sin, cos: the screen's convention) reach (x, z)? The thong / shoe
 *  fly straight on at ~13 m/s and drop (a lane 3 m either side, out to `reach`); the boomerang loops out 15 m and back,
 *  curving 5 m to the thrower's right and back on the left, bending home to them (a box round that loop) */
export function throwReaches(kind, ox, oz, h, x, z, reach = 25) {
  const fx = Math.sin(h), fz = Math.cos(h), dx = x - ox, dz = z - oz;
  const along = dx * fx + dz * fz, side = dx * fz - dz * fx;   // (side > 0: the thrower's right)
  if (kind === 'boomerang') return along >= -9 && along <= 18 && Math.abs(side) <= 9.5;
  return along >= -1 && along <= reach && Math.abs(side) <= 3 + along * 0.08;
}

// ---------------------------------------------------------------- your police pushing your car (H12, first step)
// A unit's ram (src/crime.js bump -> vehicle-physics hitDriven) changes the car you drive on your screen; the change rides
// in that tick's input at the wheel, in the bytes on-foot ticks use for knocks and nudges (src/sim/net.js encodeInput):
//   vx: the forward speed (0.1 m/s), vz: the sideways slide (0.1 m/s), kx: the spin (0.1 rad/s), nx / nz: the shove (cm)
// Both ends apply it with applyCarPush, before that tick's drive step (the room also budgets it: CAR_PUSH).
export const CAR_PUSH = Object.freeze({ dv: 6, dvs: 6, dyaw: 2.5, dpos: 0.5, perS: 12, yawPerS: 4, posPerS: 1.2, gain: 1.0, slideMax: 9 });
const q01 = (v, m) => Math.max(-m, Math.min(m, Math.round((v || 0) * 10) / 10)), qcm = (v, m) => Math.max(-m, Math.min(m, Math.round((v || 0) * 100) / 100));
/** the change a push made to a car (before / after: { x, z, v, vs, yawV }) -> the quantised push, as the wire carries it
 *  (out filled and returned; all zero: nothing worth sending) */
export function carPushOf(before, after, out = {}) {
  out.dv = q01(after.v - before.v, CAR_PUSH.dv); out.dvs = q01((after.vs || 0) - (before.vs || 0), CAR_PUSH.dvs);
  out.dyaw = q01((after.yawV || 0) - (before.yawV || 0), CAR_PUSH.dyaw);
  out.dx = qcm(after.x - before.x, CAR_PUSH.dpos); out.dz = qcm(after.z - before.z, CAR_PUSH.dpos);
  return out;
}
export const carPushEmpty = p => !(p.dv || p.dvs || p.dyaw || p.dx || p.dz);
/** a push on a car (both ends: the same arithmetic). No speed from it: the forward speed never ends up more than
 *  CAR_PUSH.gain m/s faster than it was; the slide is held to slideMax */
export function applyCarPush(car, p) {
  const v0 = car.v || 0;
  let v = v0 + (p.dv || 0);
  if (Math.abs(v) > Math.abs(v0) + CAR_PUSH.gain) v = Math.sign(v) * (Math.abs(v0) + CAR_PUSH.gain);
  car.v = v;
  car.vs = Math.max(-CAR_PUSH.slideMax, Math.min(CAR_PUSH.slideMax, (car.vs || 0) + (p.dvs || 0)));
  car.yawV = (car.yawV || 0) + (p.dyaw || 0);
  car.x += p.dx || 0; car.z += p.dz || 0;
}
/** the push in an input tick at the wheel (src/sim/net.js decodeInput's fields) -> out */
export function carPushFromInput(i, out = {}) { out.dv = i.vx || 0; out.dvs = i.vz || 0; out.dyaw = i.kx || 0; out.dx = i.nx || 0; out.dz = i.nz || 0; return out; }

// ---------------------------------------------------------------- the messages (ids 80-83, src/sim/net.js MSG)
/** HEALTH flags: out (knocked out / dead in the room), protected (the spawn's grace), passive, in a no-fight zone, in a fight lock */
export const PF = Object.freeze({ dead: 1, safe: 2, passive: 4, zone: 8, lock: 16 });
/** LIFE kinds (client -> room) and the causes of a hurt */
export const LIFE = Object.freeze({ hurt: 1, heal: 2 });
export const HURT_BY = Object.freeze({ other: 0, npc: 1, car: 2, police: 3, fall: 4 });
/** LANDED results (room -> the attacker): it landed, or why it didn't (only the ones a screen should say), or a run-over */
export const LANDED = Object.freeze({ hit: 0, zone: 1, safe: 2, passive: 3, down: 4, runover: 5, miss: 6, wall: 7, busy: 8, out: 9, rate: 10 });   // (6-10, 2026-11-03: every refusal answered - out of reach where the room had them, a wall between, you can't swing from there (a bike, the ground, no bat / no throw), they can't be hit now (a car, a boat, out), too many blows at once; an older client counts an unknown code as a refusal and says nothing, as before - AUDIT_2026-11-02 section 2.4)
const ID_HEALTH = 80, ID_LIFE = 81, ID_STATE = 82, ID_LANDED = 83;   // (= MSG.HEALTH .. MSG.LANDED: kept here too, so this file has no imports)
/** HEALTH: room -> you: your health in the room (0.1 steps), flags (PF), the protection and the fight lock left (s), the
 *  last LIFE of yours it applied (its sequence) */
export function encodeHealth(w, { hp, flags, safeS = 0, lockS = 0, ack = 0 }) { return w.reset().u8_(ID_HEALTH).u16(Math.max(0, Math.min(65535, Math.round((hp || 0) * 10)))).u8_(flags & 255).u8_(Math.max(0, Math.min(255, Math.ceil(safeS || 0)))).u8_(Math.max(0, Math.min(255, Math.ceil(lockS || 0)))).u16(ack & 0xffff).bytes(); }
export function decodeHealth(r) { return { hp: r.u16() / 10, flags: r.u8_(), safeS: r.u8_(), lockS: r.u8_(), ack: r.u16() }; }
/** LIFE: you -> room: a hurt your own game dealt you (cause HURT_BY; veh: the room's car that hit you) or a heal (food) */
export const LIFE_FLAG = Object.freeze({ fatal: 1 });   // (a hurt's trailing flags byte, 2026-11-03: fatal - the screen's count hit 0 on it; an older room reads no byte off the end, an older client sends none - AUDIT_2026-11-02 section 7.3)
export function encodeLife(w, { seq, kind, amount, cause = 0, veh = 0, flags = 0 }) { return w.reset().u8_(ID_LIFE).u16(seq & 0xffff).u8_(kind & 255).u16(Math.max(0, Math.min(65535, Math.round((amount || 0) * 10)))).u8_(cause & 255).u16(veh & 0xffff).u8_(flags & 255).bytes(); }
export function decodeLife(r) { return { seq: r.u16(), kind: r.u8_(), amount: r.u16() / 10, cause: r.u8_(), veh: r.u16(), flags: r.left ? r.u8_() : 0 }; }
/** PVP_STATE up: what = 1 passive (value 0/1), 2 the weapon in my hand (value: src/sim/pvp.js BLOWS index, 0 none);
 *  down: a player's state - flags (PF.passive, PF.safe), the weapon in their hand */
export const STATE_WHAT = Object.freeze({ passive: 1, held: 2, gear: 3 });
/** gear (STATE_WHAT.gear, the parity fixes 2026-10-29 - the playtest audit): what the others should see of you that was each
 *  screen's own - the Lime helmet (H), squared up between blows (src/combat.js fightMode: the guard stance), a wheelie
 *  (src/wheelie.js), food in your hand (src/foodgeo.js FOOD_KINDS index + 1, bits 3-5). An older room ignores the 'what';
 *  an older client reads no gear byte off the end of a PVP_STATE */
export const GEAR = Object.freeze({ helmet: 1, stance: 2, wheelie: 4, carryShift: 3, carryMask: 7, all: 63 });
export const GEAR_FOOD = Object.freeze(['chips', 'pie', 'snag', 'sandwich', 'kebab']);   // (= src/foodgeo.js FOOD_KINDS: this file has no imports)
/** -> the gear byte */
export function gearByte(helmet, stance, wheelie, food) { const k = food ? GEAR_FOOD.indexOf(food) + 1 : 0; return (helmet ? GEAR.helmet : 0) | (stance ? GEAR.stance : 0) | (wheelie ? GEAR.wheelie : 0) | ((k & GEAR.carryMask) << GEAR.carryShift); }
/** the food a gear byte says is in the hand, or '' */
export const gearFood = g => GEAR_FOOD[((g >> GEAR.carryShift) & GEAR.carryMask) - 1] || '';
export function encodeStateUp(w, what, value) { return w.reset().u8_(ID_STATE).u8_(what & 255).u8_(value & 255).bytes(); }
export function decodeStateUp(r) { return { what: r.u8_(), value: r.u8_() }; }
export function encodeStateDown(w, id, flags, held, gear = 0) { return w.reset().u8_(ID_STATE).u16(id).u8_(flags & 255).u8_(held & 255).u8_(gear & GEAR.all).bytes(); }
export function decodeStateDown(r) { return { id: r.u16(), flags: r.u8_(), held: r.u8_(), gear: r.left ? r.u8_() & GEAR.all : 0 }; }
/** LANDED: room -> the attacker (or a driver): the target, the blow (BLOWS index; 0 for a car), the result (LANDED), the damage, DMG flags */
export function encodeLanded(w, { target, blow = 0, result = 0, amount = 0, flags = 0 }) { return w.reset().u8_(ID_LANDED).u16(target).u8_(blow & 255).u8_(result & 255).u16(Math.max(0, Math.min(65535, Math.round((amount || 0) * 10)))).u8_(flags & 255).bytes(); }
export function decodeLanded(r) { return { target: r.u16(), blow: r.u8_(), result: r.u8_(), amount: r.u16() / 10, flags: r.u8_() }; }
/** LOOT (84): the winner takes the loser's cash. Up (the loser's game, knocked out by a player): the cash it handed over;
 *  down (room -> the winner): who from, how much. Cents on the wire, at most LOOT_MAX dollars */
export const ID_LOOT = 84, LOOT_MAX = 1e6, LOOT_WINDOW = 20;   // (LOOT_WINDOW: s after the knock-out the room takes the loser's word)
const cents = a => Math.max(0, Math.min(LOOT_MAX * 100, Math.round((a || 0) * 100)));
export function encodeLootUp(w, amount) { return w.reset().u8_(ID_LOOT).u32(cents(amount)).bytes(); }
export function decodeLootUp(r) { return { amount: r.u32() / 100 }; }
export function encodeLootDown(w, from, amount) { return w.reset().u8_(ID_LOOT).u16(from).u32(cents(amount)).bytes(); }
export function decodeLootDown(r) { return { from: r.u16(), amount: r.u32() / 100 }; }
