// The RPG: one rocket launcher in the whole room (2026-11-05, the owner: "add one Rpg/bazooka that players can use and fire
// at people ... make the explosion strong and smoky for a while ... if someone get killed it get dropped and others can pick
// it and fire"). Online only: the room is what makes there be exactly one (src/sim/netkinds.js prop:rpg, effect:rpg_blast -
// the solo game has no room to keep one, and the owner asked for it online). This file is the rules and the wire, shared by
// the room (server/rpg.mjs) and the browser (src/rpg/client.js, src/rpg/fx.js, src/rpg/model.js). No three.js.
//
// ---- THE WHOLE LIST (written before building, the owner's rule of 2026-11-05)
// LOOKED UP (2026-11-05, the owner: never make up how it looks or works): the RPG-7 as the pattern for a generic launcher, no maker's name
//   or mark. en.wikipedia.org/wiki/RPG-7: a 40 mm steel tube 950 mm long, the middle wrapped in wood against the heat, the end flared, the
//   warhead's nose out of the front; a gunpowder booster throws the round out at about 115 m/s, its rocket motor lights about 10 m on and
//   burns to about 500 m, about 295 m/s at most; fins behind; self-destructs at about 920 m; a cloud of light grey-blue smoke at the launch
//   gives the shooter away. Photographs (Bing image search: museum launchers, the HowStuffWorks labelled diagram, firing pictures):
//   dark steel, not green; reddish wood; two grips under the middle, the trigger on the front one; a long trumpet at the rear; the optical
//   sight on the left; the warhead a long olive ogive, thin at the nose; a huge ball of white-grey smoke and dust behind the firer, several
//   metres across. Firing coverage (gizmodo.com, Vickers Tactical's slow motion: "like a rocket launch, only turned horizontal"; funker530:
//   the back-blast throws up everything small on the ground). A hit on a car: a hole, the car not flipped (the MythBusters write-up).
// ESTIMATED, no source found or a choice for the game: the launcher's thicknesses beyond the tube's bore and the warhead's 85-93 mm; the blast's
//   numbers (BLAST_R, the damage, DOWN_R, what it does to a car: real ones make a hole, the owner asked for thrown cars and a strong
//   blast); the column's size and how long it hangs (a warhead this size clears in seconds, the owner asked for "smoky for a while"); the
//   colours of the fireball; the sounds; rockets and the 3 s reload (a limit for fun: trained crews fire about 6 a minute); the motor's burn as
//   a constant push between the sources' 115 m/s and 295 m/s over its 500 m; the gravity (full, no lift from the fins).
// PARTS: a dark steel launch tube with a long flared rear, a wooden heat guard, two grips, sights on the left and on top, the warhead sticking
//   out of the front; a rocket (warhead, body, fins) with its exhaust flame once its motor lights; a wooden crate it rests on at its start,
//   with a pale beam of light over it so it can be seen coming. What moves: the tube on a shoulder (Aim, the rifle clip every body
//   already has), recoil on a shot, the rocket.
// STATES (ST): HOME resting at its start, anyone may take it; HELD on a player's shoulder; LOOSE lying where its holder fell,
//   anyone may take it. HOME -> HELD (E within pickR); HELD -> LOOSE (the holder dies, is busted, or drops it); HELD -> HOME (the holder
//   leaves for good, sits on it for idleS, or dies somewhere nobody could reach it); LOOSE -> HELD (picked up); LOOSE -> HOME (nobody took it for looseS). It can't be lost.
// HOW A PLAYER USES IT: E takes it, on the shoulder at once; left mouse / 1 (phone: the FIRE button) fires where the
//   crosshair is; 2 (phone: DROP) puts it down; a car, a bike or the water puts it away (no firing from there), out again on
//   foot. ROCKETS: no count (the owner, 2026-11-05), RELOAD 3 s.
// THE ROCKET: leaves from the shoulder at a real speed (115 m/s; its motor lights 10 m on, up to 295 m/s by 500 m, gone at 920 m: 3.9 s) along
//   one path every screen computes from (origin, aim, room tick). Hits the map's colliders, the ground, a deck, the river, a car, a player;
//   a vehicle a player's game runs (SOLID), a boat; a city train or a river craft by the shooter's word (the room doesn't run them: OP.stop), checked against its path and the tracks or the river. Trains
//   alone take no harm. Else it goes off at the end of its flight. A rocket passes through the people the rules protect.
// THE ROOM DECIDES: what a client sends is "fire, this way"; the origin, the path, the hit, who is hurt, by how much, are the
//   room's. Reload and ammunition are the room's count. Refused: not the holder, reloading, in a car / on a bike / aboard /
//   swimming / down / dead, passive, in a no-fight zone. A hit is never a client's word: a HIT_PLAYER naming this blow is refused.
// THE BLAST: BLAST_R m, the damage falling with distance (splashHp), a wall between the blast and a body stops it (two lines,
//   chest and head), a direct hit is a knock-out; within DOWN_R m you go down. Spawn grace, passive, a no-fight zone, a block and
//   riding a train protects (aboard a boat: see THE BOATS). Sat in a car: seatShare of it. Credit: DOWNED (how: rpg) to the whole room, the
//   winner takes the loser's cash as any knock-out; your own rocket hurts you too, with no credit. Cars: every car in reach goes up (the owner, 2026-11-05): a hit or a near one
//   a wreck at once, the rest on fire and up a moment later, pushed by distance and weight, tossed on every screen from the distance alone. Traffic (buses and cabs too), parked
//   cars and players' cars alike, at most carsMax a blast, and never refused for the room's taken-car ceiling. A rocket has a proximity fuse for a car. Knockable props go over.
//   A BODY IS THROWN (2026-11-06, THROW below): up and away, every screen and the room along one path, walls stopping it, a survivor up where they landed, the dead after the flight. In a car: the car takes the
//   shove and you stay in it, unless you died in it or it went up: then you're blown out of it. On a bike or the back of one: thrown off it. Swimming: out of the water and back in, swimming again. Aboard a train or a CityCat: out of it, as above.
// THE BOATS (2026-11-06, the owner: "anything even when the metro flying it should blow up or city cat or kittycat whatever"): the room's CityCats and KittyCats burn. A hit, or a blast within carWreckR of the hull: up in a
//   moment; further off, within blastR, on a car's fuse. It goes up: a second BLAST at the hull (flag boat), the hull charred and listing on every screen, flames for BOAT_BURNT.fireS then smoke, its sign and lamps out, nobody boards
//   (FERRIES' burnt flag: a late joiner sees it as old as it is). Players aboard: at least BOAT_BURNT.hurt, more by the distance, and thrown over the side into the river (THROWN); its passengers go too, a few seen in the water on each
//   screen near it (the same ones). It drifts to a stop and lies there BOAT_BURNT.s, then is towed back out of sight to a free berth of its line on the timetable. The others go round it, or skip its berth (src/ferry/ai.js, as for any boat in the way).
// THE METRO IN THE AIR: hit or blasted hovering, it goes up there and falls burning under gravity (server/rpg.mjs metroFalls: the room's y on the record, so the same fall on every screen), its driver and riders thrown clear at that
//   height and hurt (metroHurt); where it lands, a blast - or on the river a splash, and it sinks. A blast under it counts its height at blastUp: fire rises (15.5 m up a blast on the road still reaches it). Its two rear sections are solid to a rocket too (metroTail).
// WHAT EVERYONE SEES: FIRED: the launcher's flash, the back-blast, the rocket and its smoke trail. BLAST: the flash, the
//   fireball, debris, the shake and the heavy boom by distance (arriving at the speed of sound), a scorch mark, and a big smoke
//   column that hangs and drifts on the room's wind for smokeS. All pooled, one draw call, positions a pure function of (the
//   blast, its seed, the room's clock): the same column on every screen, and a late joiner sees it as old as it really is.
// NPCs: a blast scares the walkers on every screen and knocks flat the ones in it, run by one game (BLAST's actor: the
//   nearest player within relay reach, its walkers detached as any hit's); crackheads, eshays and police are hit by the game that
//   runs them. A shot is a crime for the shooter (wanted, the police come). Near a raised RPG the street backs off and says so.
// THE MAP: an icon on the minimap (held at the edge when far) and the big map, always: at its start, on the ground, on whoever
//   holds it. HUD: rockets left and the reload, for the holder. Late join / reconnect: STATE, the blasts still smoking, the
//   rockets in the air. A holder's dropout: 25 s of grace, theirs if they come back; a room restart: home.
// NIGHT AND WEATHER: the smoke is lit by the sky's day / night value, the flash and the fire light the street at night.
// PHONES: fewer particles from the same list (a phone draws a ranked subset of the same column), far away fewer still, past
//   farR only the sound; the tube has a 3-tier model. Bandwidth: one-offs only, 5 Hz of aim for the one holder to those near.
// NOT IN (and why): no hole in a wall; the back-blast is a show, it hurts nobody; those aboard a city train are out of it; a boat's hull has no holes, it only burns.
//
import { MSG, qAngle, dqAngle } from './net.js';
import { footWalkable, FOOT } from './foot.js';

const KIND = MSG.RPG;
// The switch (the owner, 2026-11-06: the main line ships without the RPG, "just leave it", until they say). false: the game never makes it (src/main.js makeRpg: no crate, beam, map icon, HUD,
// voices or fetch of src/rpg/client.js) and the room ignores it (server/rpg.mjs: no state, no message, nothing to a joiner). To turn it on: this, and the two kinds in src/sim/netkinds.js back
// to online / room with a fresh two-client pass (tools/test_mp_kinds_browser.mjs --kinds prop:rpg,effect:rpg_blast --record: the try line's record has effect:rpg_blast's, not prop:rpg's), then a voice export (tools/export_voices.py reads this too).
export const RPG_ON = true;
export const ST = Object.freeze({ home: 0, held: 1, loose: 2, rearm: 3 });
export const RPG = Object.freeze({
  home: Object.freeze({ x: 27.8, z: -30.5, heading: 0.86 }),   // out the front of City Hall, in King George Square, at the foot of the steps, just off the middle (the middle is the first mission giver's no-fight ring) (the owner, 2026-11-06: "put the rpg in front of the city hall"; was Queens Gardens). tools/test_mp_rpg.mjs pins it clear on the real map
  rockets: 255, reloadS: 3, looseS: 90, idleS: 240,   // (rockets: no count, the owner, 2026-11-05: 255 on the wire means that; the 3 s reload is what limits it)
  pickR: 2.6, pickUp: 2.2,           // m round it you can take it, up or down
  v0: 115, vMax: 295, motorAt: 10, burnTo: 500, rangeM: 920, gravity: 9.8,   // m/s out of the tube, at most; m: where its motor lights, where it burns out, where it destroys itself; m/s/s (en.wikipedia.org/wiki/RPG-7)
  blastR: 12, downR: 6, killR: 4.5, directR: 0.6, hpMax: 120, hpPow: 1.4,   // m: the damage's reach, knocked flat inside, dead inside (the owner, 2026-11-05: hit by it or right in it, you die), a body this near the path is hit; hp just past killR's falloff, its power
  seatShare: 0.6,                    // of the blast reaches you in a car
  armS: 0.2,                         // s before the rocket can hit its own shooter (they stand behind its first metres)
  carPower: 26, carsMax: 12,         // m/s at the centre for a 1.5 t car; cars a blast may pull out of the traffic and the bays (the owner, 2026-11-05: any car hit or close to it must go up; a street's worth)
  carsOver: 16,                      // cars past the room's taken-car ceiling a blast may still take, wrecks on their way out; past that the oldest wreck goes
  carFuse: 0.55,                     // m: a rocket this near a car's box goes off (a proximity fuse: aimed at a car, it must not slip past the roof or a wing)
  carWreckR: 8,                      // m: wrecked at once, the blast with it; past that (to blastR) on fire, and up on a short fuse the further off the longer
  carFuseMinS: 1.2, carFuseMaxS: 4.2,   // s
  metroTail: 13.1, metroHurt: 40, blastUp: 0.62,   // m of the Metro behind its front section (src/metro/unlock.js FRONT_MID: the record's body is the front section); hp it takes off those aboard falling out of the sky; a hovering Metro's height over a blast counts this much
  knockR: 10,                        // m: knockable props go over (bins, signs, lamp posts, benches: src/knock.js)
  smokeS: 70, scorchS: 180,          // s: a column lasts, a scorch mark lasts (the room keeps a blast this long for a late joiner)
  farR: 1400,                        // m: past this only the sound
  aimHz: 5, aimNear: 150,            // the holder's aim: a second, m (who is told)
  actorR: 150,                       // m: a game runs the walkers within this of itself (the relay's reach: server/security.mjs NPC_FROM)
});
export const REFUSE = Object.freeze(['', 'not yours', 'reloading', 'empty', 'busy', 'no fighting here', 'passive', 'too far', 'taken', 'not ready', 'too many']);
export const REFUSED = Object.freeze({ holder: 1, reload: 2, empty: 3, busy: 4, zone: 5, passive: 6, far: 7, taken: 8, wait: 9, rate: 10 });
export const OP = Object.freeze({ pick: 1, drop: 2, fire: 3, aim: 4, tryAt: 5, stop: 6, state: 10, fired: 11, blast: 12, refused: 13, aimDown: 14, thrown: 15, overSide: 16 });
export const BF = Object.freeze({ player: 1, car: 2, wall: 4, ground: 8, water: 16, air: 32, boat: 64 });   // what the blast went off on (BLAST flags)

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------------------------------------------------------------- the path
/** the unit vector of an aim (yaw 0 = +z, as a body's heading; pitch up) */
export function aimDir(yaw, pitch, out = {}) {
  const c = Math.cos(pitch);
  out.x = Math.sin(yaw) * c; out.y = Math.sin(pitch); out.z = Math.cos(yaw) * c;
  return out;
}
/** where the tube's mouth is on a body at (x, y, z) aiming so: on the right shoulder, 0.75 m ahead */
export function muzzleOf(x, y, z, yaw, pitch, out = {}) {
  const c = Math.cos(pitch), fx = Math.sin(yaw), fz = Math.cos(yaw);
  out.x = x + fx * c * 0.75 - fz * 0.16; out.y = y + 1.5 + Math.sin(pitch) * 0.75; out.z = z + fz * c * 0.75 + fx * 0.16;   // (facing +z, the right hand is -x)
  return out;
}
// the motor's push, constant from the tube to burn-out, and how long that takes: between the sources' numbers
const PUSH = (RPG.vMax * RPG.vMax - RPG.v0 * RPG.v0) / (2 * RPG.burnTo), BURN_S = (RPG.vMax - RPG.v0) / PUSH;
/** how fast at t s (m/s) */
export const rocketSpeed = t => (t < BURN_S ? RPG.v0 + PUSH * t : RPG.vMax);
/** how far along its path at t s (m) */
export const rocketDist = t => (t < BURN_S ? RPG.v0 * t + 0.5 * PUSH * t * t : RPG.burnTo + RPG.vMax * (t - BURN_S));
/** when it has come d m along its path (s) */
export const rocketTimeAt = d => (d < RPG.burnTo ? (Math.sqrt(RPG.v0 * RPG.v0 + 2 * PUSH * d) - RPG.v0) / PUSH : BURN_S + (d - RPG.burnTo) / RPG.vMax);
/** its whole flight (s): it destroys itself at rangeM */
export const ROCKET_LIFE_S = rocketTimeAt(RPG.rangeM);
/** the rocket t s after it left (x, y, z) along (dx, dy, dz) - one path for the room and every screen */
export function rocketAt(s, t, out = {}) {
  const d = rocketDist(t);
  out.x = s.x + s.dx * d; out.y = s.y + s.dy * d - 0.5 * RPG.gravity * t * t; out.z = s.z + s.dz * d;
  return out;
}
/** its nose along the path at t: pitch (the drop tips it) */
export function rocketPitch(s, t) {
  const v = rocketSpeed(t);
  return Math.atan2(s.dy * v - RPG.gravity * t, Math.hypot(s.dx, s.dz) * v);
}
/** the pitch that takes a rocket from the mouth to a point L m away (level) and `up` m higher: the drop allowed for */
export const pitchTo = (up, L) => { const t = rocketTimeAt(L); return Math.atan2(up + 0.5 * RPG.gravity * t * t, Math.max(0.4, L)); };
/** the first thing on the world from a to b, sampled every 15 cm (a railing, a thin wall: as src/sim/pvp.js lineBlocked) -> { f (0..1), kind: BF.* } in out, or null.
 *  world: { groundY(x, z), openWater(x, z), col, decks, waterY } (server/world.mjs - or a screen's own) */
export function sweepWorld(world, ax, ay, az, bx, by, bz, out = {}, step = 0.15) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.hypot(dx, dy, dz);
  const n = Math.max(1, Math.ceil(len / step)), col = world.col, decks = world.decks, waterY = world.waterY ?? -1.8;
  for (let i = 1; i <= n; i++) {
    const f = i / n, x = ax + dx * f, y = ay + dy * f, z = az + dz * f;
    if (col && col.pointBlocked(x, y, z)) { out.f = (i - 1) / n; out.kind = BF.wall; return out; }
    if (decks && decks.inSlab && decks.inSlab(x, y, z)) { out.f = (i - 1) / n; out.kind = BF.ground; return out; }
    if (world.openWater && world.openWater(x, z)) { if (y <= waterY) { out.f = f; out.kind = BF.water; return out; } continue; }
    if (y <= world.groundY(x, z) + 0.03) { out.f = f; out.kind = BF.ground; return out; }
  }
  return null;
}
/** the nearest approach of the segment a -> b to a standing body (feet at (x, y, z)) -> the fraction 0..1 when it comes
 *  within RPG.directR of the body and at a height a body has, else -1 */
export function segHitsBody(ax, ay, az, bx, by, bz, x, y, z) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const f = L2 > 1e-9 ? clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1) : 0;
  const px = ax + dx * f, pz = az + dz * f, py = ay + (by - ay) * f, ox = px - x, oz = pz - z;
  if (ox * ox + oz * oz > RPG.directR * RPG.directR) return -1;
  return py >= y - 0.1 && py <= y + 1.95 ? f : -1;
}
/** the fraction of a -> b within r of an upright thing at (x, z), from y0 to y1, -1 when none: what the others' games run and the room only hears of (src/sim/rpg.js SOLID) */
export function segHitsRound(ax, ay, az, bx, by, bz, x, z, y0, y1, r) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz, f = L2 > 1e-9 ? clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1) : 0, ox = ax + dx * f - x, oz = az + dz * f - z, y = ay + (by - ay) * f;
  return ox * ox + oz * oz <= r * r && y >= y0 && y <= y1 ? f : -1;
}
/** the vehicles a player's game runs, as the room hears of them (src/sim/net.js NPC.kinds): a rocket stops on them. [radius, below their y, above it]: from the models */
export const SOLID = Object.freeze({ unit: [2.6, 0.2, 1.9], truck: [3.8, 0.2, 3.2], heli: [6.5, 1.5, 4.5], lime: [1, 0.2, 1.9], ebike: [1, 0.2, 1.9], rider: [1, 0.2, 1.9], jetski: [1.7, 0.6, 1.6], launch: [5.5, 0.6, 3.2] });
/** the fraction of a -> b inside a car's box (centre (x, z), heading, len, wid, from its floor y0 up h m), -1 when none */
export function segHitsCar(ax, ay, az, bx, by, bz, x, z, heading, len, wid, y0, h) {
  const fx = Math.sin(heading), fz = Math.cos(heading), hl = len / 2, hw = wid / 2;
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
  for (let i = 0; i <= n; i++) {
    const f = i / n, px = ax + (bx - ax) * f - x, pz = az + (bz - az) * f - z, py = ay + (by - ay) * f;
    if (py < y0 || py > y0 + h) continue;
    const u = px * fx + pz * fz, v = pz * fx - px * fz;
    if (u >= -hl && u <= hl && v >= -hw && v <= hw) return f;
  }
  return -1;
}

// ---------------------------------------------------------------- the blast
const LETHAL = 100000;
/** the health a blast takes at d m (a wall aside): right in it, all of it */
export function splashHp(d) {
  if (!(d < RPG.blastR)) return 0;
  if (d < RPG.killR) return LETHAL;
  return RPG.hpMax * Math.pow(1 - Math.max(0, d) / RPG.blastR, RPG.hpPow);
}
/** what it does to a car at d m: the push a 1.5 t car gets (m/s), the damage level (3 on fire, 4 a wreck) */
export function carPushAt(d, mass = 1.5) { return d < RPG.blastR ? RPG.carPower * (1 - Math.max(0, d) / RPG.blastR) / Math.sqrt(Math.max(0.5, mass) / 1.5) : 0; }
export function carLevelAt(d) { return d < RPG.carWreckR ? 4 : d < RPG.blastR ? 3 : 0; }
/** a car on fire from a blast at d m: how long till it goes up (s). A pure function of d: every car's the room's own */
export function carFuseAt(d) { return RPG.carFuseMinS + (RPG.carFuseMaxS - RPG.carFuseMinS) * clamp((d - RPG.carWreckR) / Math.max(0.01, RPG.blastR - RPG.carWreckR), 0, 1); }
// ---------------------------------------------------------------- the throw (2026-11-06, the owner: "when someone blow you you should get blown up and fly far away like explosion"; "anything dynamic with the rpg all players has to see it")
// A body the blast reaches is thrown up and away from it. The room works it out once: throwOf (from the blast's place and seed and the body's place) is how it leaves,
// throwPath flies that against the room's own walls, ground and decks into a list of legs, the room carries the body along them tick by tick (server/rpg.mjs) and sends them
// (THROWN) to every screen. A screen doesn't fly it again, it plays the legs: throwAt is one pure function of the time since the throw, so every screen and the room agree where the body is and where it lands.
// The first leg's speed is throwOf's; a screen's ragdoll takes the tumble from throwOf too (the same seed), and starts from where that screen draws the body (the difference eases out in the first moments).
// NUMBERS (flat ground, watched on tools/perf/rpg_throw_two.mjs): vMax 12 m/s at 50 degrees: 15-20 m and 4-6 m up, about 2 s in the air, right in it; about 9 m at the kill radius's edge; a stumble at 10 m; none past that.
export const THROW = Object.freeze({
  reachR: RPG.blastR, vMax: 12, pow: 0.75, vMin: 3,  // m: the reach; m/s right in it (x 0.9-1.1 by the seed), the falloff's power; slower than vMin: no throw, only the hurt
  elev: 0.87, elevBy: 0.2, elevSeed: 0.2, turnSeed: 0.3,   // rad: up from level, more with the blast under you and less with it over you; what the seed adds or takes
  gravity: 9.81, bounce: 0.3, keep: 0.6, slideA: 6.5, bounceMin: 2.2, wallKeep: 0.8, wallBack: 0.25,   // on the ground: the bounce's share of the fall, what's kept along the ground; the slide's slowing (m/s/s), slower than bounceMin no bounce; off a wall
  r: 0.3, height: 1.7, head: 1.9,   // m: the body against the walls, the ceiling over it
  maxS: 5, legs: 14,      // s at most; legs at most (the wire's)
});
const hash01 = (seed, id, k) => { let h = Math.imul((seed ^ Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)) | 0, 0xcc9e2d51); h ^= h >>> 15; h = Math.imul(h, 0x1b873593); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
/** how a blast at (bx, by, bz) throws a body with feet at (x, y, z). A pure function of the blast and the body: speed 0 past its reach. id: the body's (or any number): no two thrown alike by one blast */
export function throwOf(bx, by, bz, x, y, z, seed, id, out = {}) {
  const dx = x - bx, dz = z - bz, dy = y + 1 - by, dh = Math.hypot(dx, dz), d = Math.hypot(dh, dy), T = THROW;
  const k = clamp(1 - d / T.reachR, 0, 1), v = k > 0 ? T.vMax * Math.pow(k, T.pow) * (0.9 + 0.2 * hash01(seed, id, 0)) : 0;
  const a = (dh > 0.25 ? Math.atan2(dx, dz) : hash01(seed, id, 1) * 6.283185) + (hash01(seed, id, 2) - 0.5) * T.turnSeed;
  const el = T.elev + clamp(dy / (d + 0.5), -1, 1) * T.elevBy + (hash01(seed, id, 3) - 0.5) * T.elevSeed, c = Math.cos(el), fx = Math.sin(a), fz = Math.cos(a);
  out.speed = v; out.vx = fx * c * v; out.vy = Math.sin(el) * v; out.vz = fz * c * v;
  const spin = (3 + 4 * hash01(seed, id, 4)) * (0.35 + 0.65 * k);   // rad/s: end over end, top first, away from the blast, with some off-axis
  out.wx = fz * spin + (hash01(seed, id, 5) - 0.5) * 2; out.wy = (hash01(seed, id, 6) - 0.5) * 3; out.wz = -fx * spin + (hash01(seed, id, 7) - 0.5) * 2;
  return out;
}
const _thr = { x: 0, z: 0 };
const floorAt = (world, x, z, y) => { const lv = world.levelY ? world.levelY(x, z, y) : NaN, g = lv === lv ? lv : world.groundY(x, z), dk = world.decks ? world.decks.topBelow(x, z, y + 0.6) : -Infinity; return dk > g ? dk : g; };
const overRiver = (world, x, z, y) => !!(world.openWater && world.openWater(x, z)) && !(world.decks && world.decks.topBelow(x, z, y + 0.6) > -Infinity);
/** a body may pass here: ground it could stand on, the river, a deck under it - a building's raster, the edge of the map: no */
const mayPass = (world, x, z, y) => overRiver(world, x, z, y) || (!!world.decks && world.decks.topBelow(x, z, y + 0.6) > -Infinity) || footWalkable(world, x, z, y);
/** the flight from feet at (x, y, z) leaving at (vx, vy, vz), against the world (groundY, levelY, openWater, walkable, surfaceAt, col, decks, waterY: server/world.mjs): walls stop it and turn it,
 *  the ground bounces it and slides it to a stop, a ceiling stops it going up, the river takes it. road: the deck it starts on. -> { n, t, x, y, z, vx, vy, vz, a, end, wet }: leg i starts at t[i] there at that
 *  speed; a[i] 0 is flying, otherwise sliding at that slowing, y going straight to the next leg's. The last leg is where it stops. Never ends inside a wall or under the floor. */
export function throwPath(world, x0, y0, z0, vx0, vy0, vz0, road = null, out = {}) {
  const T = THROW, P = out, G = T.gravity, DT = 1 / 60, col = world.col, decks = world.decks, waterY = world.waterY ?? -1.8;
  P.n = 0; P.t = []; P.x = []; P.y = []; P.z = []; P.vx = []; P.vy = []; P.vz = []; P.a = []; P.end = 0; P.wet = false;
  let x = x0, y = y0, z = z0, vx = vx0, vy = vy0, vz = vz0, t = 0, lt = 0, lx = x, ly = y, lz = z, lvx = vx, lvy = vy, lvz = vz, la = 0, air = true, bounces = 0, full = false;
  if (overRiver(world, x, z, y) && y < waterY) ly = y = waterY;   // (a swimmer: thrown from the surface)
  const open = a => {
    if (P.n >= T.legs - 1) { full = true; return; }
    const i = P.n++; P.t[i] = t; P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz; P.a[i] = a;
    lt = t; lx = x; ly = y; lz = z; lvx = vx; lvy = vy; lvz = vz; la = a;
  };
  open(0);
  while (t < T.maxS && !full) {
    t += DT;
    const tau = t - lt; let nx, ny, nz;
    if (air) { nx = lx + lvx * tau; nz = lz + lvz * tau; ny = ly + lvy * tau - 0.5 * G * tau * tau; vy = lvy - G * tau; }
    else {
      const sp = Math.hypot(lvx, lvz) || 1e-6, u = Math.min(tau, sp / la), s = sp * u - 0.5 * la * u * u, cur = sp - la * u;
      nx = lx + lvx / sp * s; nz = lz + lvz / sp * s; ny = y; vx = lvx / sp * cur; vz = lvz / sp * cur; vy = 0;
    }
    // the walls: pushed out of them and turned; ground nobody could stand on is a wall too (past the river's edge it's the river's)
    _thr.x = nx; _thr.z = nz;
    const hit = col ? col.resolve(_thr, T.r, ny, T.height, road) : false;
    let wall = false;
    if (hit) {
      const ox = _thr.x - nx, oz = _thr.z - nz, l = Math.hypot(ox, oz);
      if (l > 1e-6) { const ux = ox / l, uz = oz / l, vn = vx * ux + vz * uz; if (vn < 0) { vx -= (1 + T.wallBack) * vn * ux; vz -= (1 + T.wallBack) * vn * uz; vx *= T.wallKeep; vz *= T.wallKeep; wall = true; } }
      nx = _thr.x; nz = _thr.z;
    }
    if (!mayPass(world, nx, nz, ny)) {
      if (mayPass(world, x, nz, ny)) { nx = x; vx *= -T.wallBack; } else if (mayPass(world, nx, z, ny)) { nz = z; vz *= -T.wallBack; } else { nx = x; nz = z; vx *= -T.wallBack; vz *= -T.wallBack; }
      wall = true;
    }
    const wet = overRiver(world, nx, nz, ny), floor = wet ? -Infinity : floorAt(world, nx, nz, Math.max(ny, y));
    if (air && wet && ny <= waterY && vy < 0) { x = nx; z = nz; y = waterY; P.wet = true; break; }
    if (air) {
      if (ny <= floor && floor - y > 1) { vx *= -T.wallBack; vz *= -T.wallBack; y = Math.max(ny, floorAt(world, x, z, y)); open(0); continue; }   // (a step higher than a body flies into: a wall)
      if (ny <= floor) {
        x = nx; z = nz; y = floor;
        if (-vy > T.bounceMin && bounces < 3) { bounces++; vy = -vy * T.bounce; vx *= T.keep; vz *= T.keep; open(0); continue; }
        vy = 0; air = false; bounces = 3;
        if (Math.hypot(vx, vz) < 0.3) break;
        open(T.slideA); continue;
      }
      x = nx; y = ny; z = nz;
      if (vy > 0 && col && (col.pointBlocked(x, y + T.head, z) || (decks && decks.inSlab && decks.inSlab(x, y + T.head, z)))) { vy = 0; open(0); continue; }   // (a roof, the underside of a deck)
      if (wall) open(0);
      if (road && decks && decks.topBelow(x, z, y + 0.6) < y - 1.5) road = null;   // (well off the deck it left)
    } else {
      if (floor < y - 0.5) { x = nx; z = nz; air = true; open(0); continue; }   // (over an edge)
      if (floor > y + 0.6) { nx = x; nz = z; vx *= -T.wallBack; vz *= -T.wallBack; wall = true; }
      else y = floor;
      x = nx; z = nz;
      if (Math.hypot(vx, vz) < 0.25) break;
      if (wall || tau > 0.2) open(T.slideA);
    }
  }
  if (!P.wet && col) { _thr.x = x; _thr.z = z; if (col.resolve(_thr, FOOT.r, y, T.height, road) && mayPass(world, _thr.x, _thr.z, y)) { x = _thr.x; z = _thr.z; } }   // (never left against the inside of a wall)
  if (!P.wet && air) y = floorAt(world, x, z, y);   // (out of time in the air, or out of legs: on the floor there)
  const i = P.n++; P.t[i] = t; P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = 0; P.vy[i] = 0; P.vz[i] = 0; P.a[i] = 0; P.end = t;
  return P;
}
/** the body on a path at t s after the throw -> out { x, y, z, vx, vy, vz, air, done }. Nothing made: called every tick and frame */
export function throwAt(P, t, out) {
  const last = P.n - 1;
  if (!(t < P.end) || last <= 0) { out.x = P.x[last]; out.y = P.y[last]; out.z = P.z[last]; out.vx = out.vy = out.vz = 0; out.air = false; out.done = true; return out; }
  let i = last - 1; while (i > 0 && t < P.t[i]) i--;
  const tau = Math.max(0, t - P.t[i]), a = P.a[i], vx = P.vx[i], vz = P.vz[i];
  out.done = false;
  if (!a) { out.air = true; out.x = P.x[i] + vx * tau; out.z = P.z[i] + vz * tau; out.y = P.y[i] + P.vy[i] * tau - 0.5 * THROW.gravity * tau * tau; out.vx = vx; out.vz = vz; out.vy = P.vy[i] - THROW.gravity * tau; return out; }
  const sp = Math.hypot(vx, vz) || 1e-6, u = Math.min(tau, sp / a), s = sp * u - 0.5 * a * u * u, cur = sp - a * u, f = (P.t[i + 1] - P.t[i]) > 1e-6 ? Math.min(1, tau / (P.t[i + 1] - P.t[i])) : 1;
  out.air = false; out.x = P.x[i] + vx / sp * s; out.z = P.z[i] + vz / sp * s; out.y = P.y[i] + (P.y[i + 1] - P.y[i]) * f; out.vx = vx / sp * cur; out.vz = vz / sp * cur; out.vy = 0;
  return out;
}

/** a spot the launcher may lie on: not in the water, on ground someone can walk, not inside a wall. world: server/world.mjs.
 *  False puts it back at its start (the holder died in the river, a shop's wall, up on something) */
export function dropSpotOk(world, x, y, z) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  if (world.openWater && world.openWater(x, z)) return false;
  if (world.inLagoon && world.inLagoon(x, z)) return false;
  const g = world.groundY(x, z);
  const onDeck = !!(world.decks && world.decks.support && y > g + 0.8 && Math.abs(world.decks.support(x, z, y, g) - y) < 1.2);
  if (y < g - 1.2 || (y > g + 2.5 && !onDeck)) return false;
  if (!onDeck && world.walkable && !world.walkable(x, z)) return false;
  return !(world.col && (world.col.pointBlocked(x, y + 0.5, z) || world.col.pointBlocked(x, y + 1.2, z)));
}
/** the wind over the city: a pure function of the room's seed (the same on every screen, no state): m/s */
export function windOf(seed, out = {}) {
  const s = (seed >>> 0) * 2.3283064365386963e-10, a = s * 6.283185;
  out.x = Math.sin(a) * 1.05; out.z = Math.cos(a) * 1.05;
  return out;
}

// ---------------------------------------------------------------- the wire (MSG.RPG)
const up = (w, op) => w.reset().u8_(KIND).u8_(op);
export const encodeRpgPick = w => up(w, OP.pick).bytes();
export const encodeRpgDrop = w => up(w, OP.drop).bytes();
export const encodeRpgTry = w => up(w, OP.tryAt).bytes();
/** FIRE: the shot's number on this screen (its refusal says which) and the aim. Nothing else: the room has the rest */
export const encodeRpgFire = (w, shot, yaw, pitch) => up(w, OP.fire).u8_(shot & 255).u16(qAngle(yaw)).i16(Math.round(clamp(pitch, -1.5, 1.5) * 10000)).bytes();
/** my rocket met a city train (the room doesn't run them: every screen computes the same ones): it goes off here, if this is near its path and a track - server/rpg.mjs */
export const encodeRpgStop = (w, shot, x, y, z) => up(w, OP.stop).u8_(shot & 255).f32(x).f32(y).f32(z).bytes();
export const encodeRpgAim = (w, yaw, pitch) => up(w, OP.aim).u16(qAngle(yaw)).i8(Math.round(clamp(pitch, -1.2, 1.2) * 100)).bytes();
/** the rest of a message up (the op read here) -> { op, shot, yaw, pitch } */
export function decodeRpgUp(r) {
  const op = r.u8_(), m = { op, shot: 0, yaw: 0, pitch: 0, x: 0, y: 0, z: 0 };
  if (op === OP.fire) { m.shot = r.u8_(); m.yaw = dqAngle(r.u16()); m.pitch = r.i16() / 10000; }
  else if (op === OP.aim) { m.yaw = dqAngle(r.u16()); m.pitch = r.i8() / 100; }
  else if (op === OP.stop) { m.shot = r.u8_(); m.x = r.f32(); m.y = r.f32(); m.z = r.f32(); }
  return m;
}
/** STATE: where the one launcher is. left: seconds till its next change by itself (LOOSE, REARM). ready: till the holder's next shot */
export function encodeRpgState(w, s) {
  return w.reset().u8_(KIND).u8_(OP.state).u8_(s.st).u16(s.holder | 0).u8_(s.ammo | 0).f32(s.x).f32(s.y).f32(s.z).u16(Math.round(clamp(s.left || 0, 0, 6000) * 10)).u8_(Math.round(clamp(s.ready || 0, 0, 25) * 10)).u16(s.seq & 0xffff).bytes();
}
export const encodeRpgFired = (w, s) => w.reset().u8_(KIND).u8_(OP.fired).u8_(s.id & 255).u8_(s.shot & 255).u16(s.by | 0).u32(s.tick).f32(s.x).f32(s.y).f32(s.z).u16(qAngle(s.yaw)).i16(Math.round(s.pitch * 10000)).bytes();
export const encodeRpgBlast = (w, b) => w.reset().u8_(KIND).u8_(OP.blast).u8_(b.id & 255).u16(b.by | 0).u16(b.actor | 0).u32(b.tick).f32(b.x).f32(b.y).f32(b.z).u8_(b.flags & 255).u16(b.seed & 0xffff).bytes();
export const encodeRpgRefused = (w, why, shot = 0) => w.reset().u8_(KIND).u8_(OP.refused).u8_(why & 255).u8_(shot & 255).bytes();
export const encodeRpgAimDown = (w, id, yaw, pitch) => w.reset().u8_(KIND).u8_(OP.aimDown).u16(id).u16(qAngle(yaw)).i8(Math.round(clamp(pitch, -1.2, 1.2) * 100)).bytes();
/** THROWN: a body the blast threw, its path (throwPath), the blast it came from (x, y, z, seed: the tumble) and whether it's dead. To everyone, once: a late joiner has only the snapshots */
export function encodeRpgThrown(w, m) {
  const P = m.path, q = v => Math.round(clamp(v, -327, 327) * 100);
  w.reset().u8_(KIND).u8_(OP.thrown).u16(m.id).f32(m.bx).f32(m.by).f32(m.bz).u16(m.seed & 0xffff).u8_((m.fatal ? 1 : 0) | (P.wet ? 2 : 0)).u8_(P.n);
  for (let i = 0; i < P.n; i++) w.u16(Math.round(P.t[i] * 1000)).f32(P.x[i]).f32(P.y[i]).f32(P.z[i]).i16(q(P.vx[i])).i16(q(P.vy[i])).i16(q(P.vz[i])).u8_(Math.round(P.a[i] * 10));
  return w.bytes();
}
/** OVER_SIDE (to the one player): your boat went up, you are over the side from here (x, y, z) at (vx, vz) */
export const encodeRpgOverSide = (w, x, y, z, vx, vz) => w.reset().u8_(KIND).u8_(OP.overSide).f32(x).f32(y).f32(z).f32(vx).f32(vz).bytes();
/** the rest of a message down (the kind read already) -> an object with op */
export function decodeRpgDown(r) {
  const op = r.u8_();
  if (op === OP.state) { const st = r.u8_(), holder = r.u16(), ammo = r.u8_(), x = r.f32(), y = r.f32(), z = r.f32(), left = r.u16() / 10, ready = r.u8_() / 10, seq = r.u16(); return { op, st, holder, ammo, x, y, z, left, ready, seq }; }
  if (op === OP.fired) { const id = r.u8_(), shot = r.u8_(), by = r.u16(), tick = r.u32(), x = r.f32(), y = r.f32(), z = r.f32(), yaw = dqAngle(r.u16()), pitch = r.i16() / 10000; return { op, id, shot, by, tick, x, y, z, yaw, pitch }; }
  if (op === OP.blast) { const id = r.u8_(), by = r.u16(), actor = r.u16(), tick = r.u32(), x = r.f32(), y = r.f32(), z = r.f32(), flags = r.u8_(), seed = r.u16(); return { op, id, by, actor, tick, x, y, z, flags, seed }; }
  if (op === OP.refused) { const why = r.u8_(), shot = r.u8_(); return { op, why, shot }; }
  if (op === OP.aimDown) { const id = r.u16(), yaw = dqAngle(r.u16()), pitch = r.i8() / 100; return { op, id, yaw, pitch }; }
  if (op === OP.thrown) {
    const id = r.u16(), bx = r.f32(), by = r.f32(), bz = r.f32(), seed = r.u16(), fl = r.u8_(), n = r.u8_(), path = { n, t: [], x: [], y: [], z: [], vx: [], vy: [], vz: [], a: [], end: 0, wet: !!(fl & 2) };
    for (let i = 0; i < n; i++) { path.t[i] = r.u16() / 1000; path.x[i] = r.f32(); path.y[i] = r.f32(); path.z[i] = r.f32(); path.vx[i] = r.i16() / 100; path.vy[i] = r.i16() / 100; path.vz[i] = r.i16() / 100; path.a[i] = r.u8_() / 10; }
    path.end = n ? path.t[n - 1] : 0;
    return { op, id, bx, by, bz, seed, fatal: !!(fl & 1), path };
  }
  if (op === OP.overSide) { const x = r.f32(), y = r.f32(), z = r.f32(), vx = r.f32(), vz = r.f32(); return { op, x, y, z, vx, vz }; }
  return { op };
}
